-- Run on a staging Supabase project before production.
-- Preserves historical rows; only new records are linked to a verified account.
begin;

create table if not exists public.checkin_settings (
  id int primary key check (id = 1),
  location_name text not null,
  target_lat double precision not null,
  target_lng double precision not null,
  radius_meters int not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.checkin_records (
  id uuid primary key default gen_random_uuid(),
  user_name text not null,
  checkin_date date not null,
  lat double precision,
  lng double precision,
  distance_meters int,
  accuracy_meters int,
  verify_method text not null default '定位校验',
  location_name text not null default '',
  user_address text not null default '',
  device text not null default '',
  created_at timestamptz not null default now()
);

alter table public.checkin_records add column if not exists user_id uuid;
create unique index if not exists idx_checkin_user_id_day
  on public.checkin_records (user_id, checkin_date);
create index if not exists idx_checkin_records_day_order
  on public.checkin_records (checkin_date desc, created_at desc, id desc);
drop index if exists public.idx_unique_user_daily_checkin;

-- The old default site was a placeholder; require explicit admin setup.
-- Retain any old settings row, but require an admin to re-save it once.
alter table public.checkin_settings add column if not exists confirmed boolean not null default false;
-- A legacy allowed_ips column can remain for migration compatibility.
-- It is not read by the app and cannot authorize a check-in.

alter table public.checkin_settings enable row level security;
alter table public.checkin_records enable row level security;
drop policy if exists "Allow admin read settings" on public.checkin_settings;
drop policy if exists "Allow public read settings" on public.checkin_settings;
drop policy if exists "Allow public insert checkin" on public.checkin_records;
drop policy if exists "Allow admin insert settings" on public.checkin_settings;
drop policy if exists "Allow admin update settings" on public.checkin_settings;
drop policy if exists "Allow admin delete settings" on public.checkin_settings;
drop policy if exists "Allow admin read records" on public.checkin_records;
drop policy if exists "Allow admin delete records" on public.checkin_records;

revoke all on public.checkin_settings, public.checkin_records from public, anon, authenticated;
grant usage on schema public to authenticated;
grant select, insert, update on public.checkin_settings to authenticated;
grant select, delete on public.checkin_records to authenticated;

create policy "Allow admin read settings" on public.checkin_settings
  for select to authenticated using ((select auth.jwt()->'app_metadata'->>'is_admin') = 'true');
create policy "Allow admin insert settings" on public.checkin_settings
  for insert to authenticated with check ((select auth.jwt()->'app_metadata'->>'is_admin') = 'true');
create policy "Allow admin update settings" on public.checkin_settings
  for update to authenticated using ((select auth.jwt()->'app_metadata'->>'is_admin') = 'true')
  with check ((select auth.jwt()->'app_metadata'->>'is_admin') = 'true');
create policy "Allow admin read records" on public.checkin_records
  for select to authenticated using ((select auth.jwt()->'app_metadata'->>'is_admin') = 'true');
create policy "Allow admin delete records" on public.checkin_records
  for delete to authenticated using ((select auth.jwt()->'app_metadata'->>'is_admin') = 'true');

-- Idempotent on rerun.
drop function if exists public.check_user_signed_today(text, date);

-- Device credential is per browser installation. Only the digest is stored.
create table if not exists public.checkin_device_owners (
  device_digest text primary key,
  user_id uuid not null references auth.users(id) on delete cascade
);
create table if not exists public.checkin_member_bindings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  device_digest text references public.checkin_device_owners(device_digest) on delete set null,
  pending_digest text,
  pending_until timestamptz,
  bound_at timestamptz
);
create table if not exists public.checkin_device_audit (
  id bigint generated always as identity primary key,
  member_id uuid not null,
  actor_id uuid not null,
  action text not null check (action = 'reset_device'),
  created_at timestamptz not null default now()
);
alter table public.checkin_device_owners enable row level security;
alter table public.checkin_member_bindings enable row level security;
alter table public.checkin_device_audit enable row level security;
revoke all on public.checkin_device_owners, public.checkin_member_bindings, public.checkin_device_audit
  from public, anon, authenticated;

create or replace function public.checkin_device_digest(p_token text)
returns text language sql immutable strict set search_path = '' as $$
  select case when p_token ~ '^[0-9a-f]{64}$'
    then encode(sha256(convert_to(p_token, 'UTF8')), 'hex') end;
$$;

create or replace function public.bind_checkin_device(p_device_token text, p_transfer_code text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  person uuid := auth.uid();
  digest text := public.checkin_device_digest(p_device_token);
  binding public.checkin_member_bindings%rowtype;
  owner_id uuid;
  code_digest text;
begin
  if person is null or coalesce(auth.jwt()->>'is_anonymous','false') = 'true'
    or coalesce(auth.jwt()->'app_metadata'->>'is_admin','false') = 'true'
    or coalesce(auth.jwt()->'app_metadata'->>'checkin_username','') = ''
    or coalesce(auth.jwt()->'app_metadata'->>'checkin_name','') = ''
  then raise insufficient_privilege; end if;
  if digest is null then return jsonb_build_object('status','invalid_device'); end if;
  insert into public.checkin_member_bindings(user_id) values (person) on conflict do nothing;
  select * into binding from public.checkin_member_bindings where user_id=person for update;
  if binding.device_digest = digest then return jsonb_build_object('status','bound'); end if;
  if binding.device_digest is not null then return jsonb_build_object('status','other_device'); end if;
  if binding.pending_digest is not null then
    if binding.pending_until <= now() then return jsonb_build_object('status','transfer_expired'); end if;
    if p_transfer_code ~ '^[0-9a-f]{32}$' then code_digest := encode(sha256(convert_to(p_transfer_code,'UTF8')),'hex'); end if;
    if code_digest is distinct from binding.pending_digest then
      return jsonb_build_object('status','transfer_required');
    end if;
  end if;
  insert into public.checkin_device_owners(device_digest,user_id) values (digest,person) on conflict do nothing;
  select user_id into owner_id from public.checkin_device_owners where device_digest=digest;
  if owner_id is distinct from person then return jsonb_build_object('status','device_taken'); end if;
  update public.checkin_member_bindings set device_digest=digest, pending_digest=null, pending_until=null, bound_at=now()
    where user_id=person;
  return jsonb_build_object('status','bound');
end;
$$;

create or replace function public.checkin_has_bound_device(p_device_token text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare matched uuid;
begin
  if auth.uid() is null or coalesce(auth.jwt()->>'is_anonymous','false') = 'true'
    or coalesce(auth.jwt()->'app_metadata'->>'is_admin','false') = 'true'
    or coalesce(auth.jwt()->'app_metadata'->>'checkin_username','') = ''
  then return false; end if;
  select user_id into matched from public.checkin_member_bindings
    where user_id=auth.uid() and device_digest=public.checkin_device_digest(p_device_token) for share;
  return matched is not null;
end;
$$;

create or replace function public.admin_checkin_members(p_after uuid default null)
returns table(id uuid, username text, display_name text, device_state text, bound_at timestamptz)
language sql security definer stable set search_path = '' as $$
  select u.id, u.raw_app_meta_data->>'checkin_username', u.raw_app_meta_data->>'checkin_name',
    case when b.device_digest is not null then 'bound' when b.pending_until > now() then 'pending'
         when b.pending_until is not null then 'expired' else 'unbound' end, b.bound_at
  from auth.users u left join public.checkin_member_bindings b on b.user_id=u.id
  where auth.uid() is not null and auth.jwt()->'app_metadata'->>'is_admin'='true'
    and coalesce(u.raw_app_meta_data->>'is_admin','false')<>'true'
    and u.raw_app_meta_data ? 'checkin_username'
    and exists(select 1 from auth.users actor where actor.id=auth.uid() and actor.raw_app_meta_data->>'is_admin'='true')
    and (p_after is null or u.id>p_after)
  order by u.id limit 100;
$$;

create or replace function public.admin_reset_checkin_device(p_member uuid, p_transfer_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare expiry timestamptz := now()+interval '30 minutes';
begin
  if auth.uid() is null or (auth.jwt()->'app_metadata'->>'is_admin') is distinct from 'true'
    or not exists(select 1 from auth.users actor where actor.id=auth.uid() and actor.raw_app_meta_data->>'is_admin'='true')
  then raise insufficient_privilege; end if;
  if p_transfer_code is null or p_transfer_code !~ '^[0-9a-f]{32}$'
     or not exists (select 1 from auth.users where id=p_member and raw_app_meta_data ? 'checkin_username'
                    and coalesce(raw_app_meta_data->>'is_admin','false')<>'true')
  then return jsonb_build_object('status','invalid_member'); end if;
  insert into public.checkin_member_bindings(user_id, pending_digest, pending_until)
    values (p_member,encode(sha256(convert_to(p_transfer_code,'UTF8')),'hex'),expiry)
  on conflict (user_id) do update set device_digest=null, bound_at=null,
    pending_digest=excluded.pending_digest,pending_until=excluded.pending_until;
  insert into public.checkin_device_audit(member_id,actor_id,action) values(p_member,auth.uid(),'reset_device');
  return jsonb_build_object('status','pending','expires_at',expiry);
end;
$$;

revoke all on function public.checkin_device_digest(text), public.checkin_has_bound_device(text),
 public.bind_checkin_device(text,text), public.admin_checkin_members(uuid), public.admin_reset_checkin_device(uuid,text)
 from public, anon, authenticated;
grant execute on function public.bind_checkin_device(text,text), public.admin_checkin_members(uuid),
 public.admin_reset_checkin_device(uuid,text) to authenticated;

-- Remove prior APIs that did not validate the device credential.
drop function if exists public.checkin_status();
drop function if exists public.submit_checkin(double precision,double precision,double precision,timestamptz);

create or replace function public.checkin_status(p_device_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  today date := (now() at time zone 'Asia/Shanghai')::date;
begin
  if caller is null or coalesce(auth.jwt()->>'is_anonymous','false') = 'true' then
    raise insufficient_privilege;
  end if;
  if not public.checkin_has_bound_device(p_device_token) then return jsonb_build_object('status','device_required'); end if;
  return jsonb_build_object('already_signed', exists (
    select 1 from public.checkin_records where user_id = caller and checkin_date = today
  ));
end;
$$;

create or replace function public.submit_checkin(
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision,
  p_observed_at timestamptz,
  p_device_token text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  seen_at timestamptz := now();
  today date := (seen_at at time zone 'Asia/Shanghai')::date;
  label text := left(btrim(coalesce(auth.jwt()->'app_metadata'->>'checkin_name', '')), 80);
  cfg public.checkin_settings%rowtype;
  arc double precision;
  distance double precision;
  inserted uuid;
begin
  if caller is null or coalesce(auth.jwt()->>'is_anonymous','false') = 'true' then
    raise insufficient_privilege;
  end if;
  if not public.checkin_has_bound_device(p_device_token) then return jsonb_build_object('status','device_required'); end if;
  if exists (select 1 from public.checkin_records where user_id = caller and checkin_date = today) then
    return jsonb_build_object('status', 'already_signed');
  end if;
  if label = '' then return jsonb_build_object('status', 'not_enrolled'); end if;
  select * into cfg from public.checkin_settings where id = 1 and confirmed;
  if not found or not (
    cfg.target_lat between -90 and 90 and cfg.target_lng between -180 and 180
    and cfg.radius_meters between 10 and 5000
  ) then return jsonb_build_object('status', 'not_configured'); end if;

  if p_lat is null or p_lng is null or p_accuracy is null or p_observed_at is null
    or not (p_lat between -90 and 90 and p_lng between -180 and 180
    and p_accuracy > 0 and p_accuracy <= least(100, cfg.radius_meters)
    and p_observed_at between seen_at - interval '60 seconds' and seen_at + interval '15 seconds')
  then return jsonb_build_object('status', 'position_uncertain'); end if;

  arc := power(sin(radians(p_lat - cfg.target_lat) / 2), 2)
       + cos(radians(cfg.target_lat)) * cos(radians(p_lat))
       * power(sin(radians(p_lng - cfg.target_lng) / 2), 2);
  distance := 12742000 * asin(sqrt(least(1.0, greatest(0.0, arc))));
  if distance - p_accuracy > cfg.radius_meters then
    return jsonb_build_object('status', 'outside');
  end if;
  if distance + p_accuracy > cfg.radius_meters then
    return jsonb_build_object('status', 'position_uncertain');
  end if;

  -- Deliberately do not persist the person's raw coordinates, address, or device.
  insert into public.checkin_records
    (user_id, user_name, checkin_date, location_name, created_at)
  values (caller, label, today, cfg.location_name, seen_at)
  on conflict (user_id, checkin_date) do nothing returning id into inserted;
  if inserted is null then return jsonb_build_object('status', 'already_signed'); end if;
  return jsonb_build_object('status', 'signed', 'location_name', cfg.location_name, 'created_at', seen_at);
end;
$$;

revoke all on function public.checkin_status(text) from public, anon, authenticated;
revoke all on function public.submit_checkin(double precision, double precision, double precision, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.checkin_status(text) to authenticated;
grant execute on function public.submit_checkin(double precision, double precision, double precision, timestamptz, text)
  to authenticated;

-- Invoker privileges preserve the same admin row policy as table reads.
-- Manual attendance corrections are kept separate from location-verified attendance.
alter table public.checkin_records add column if not exists adjustment_reason text not null default '';
create table if not exists public.checkin_manual_audit (
  id bigint generated always as identity primary key,
  record_id uuid not null unique,
  member_id uuid not null,
  actor_id uuid not null,
  checkin_date date not null,
  reason text not null,
  created_at timestamptz not null default now()
);
alter table public.checkin_manual_audit enable row level security;
-- No direct role privileges. Corrections and audit entries are created together by the RPC.
-- The audit entry deliberately survives a later delete of the displayed attendance record.
revoke all on public.checkin_manual_audit from public, anon, authenticated;

create or replace function public.admin_manual_checkin(p_member uuid, p_day date, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  today date := (now() at time zone 'Asia/Shanghai')::date;
  note text := regexp_replace(coalesce(p_reason,''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  member_name text;
  member_record uuid;
begin
  if actor is null or coalesce(auth.jwt()->>'is_anonymous','false') = 'true'
    or (auth.jwt()->'app_metadata'->>'is_admin') is distinct from 'true'
    or not exists (select 1 from auth.users a where a.id=actor and a.raw_app_meta_data->>'is_admin'='true')
  then raise insufficient_privilege; end if;
  if p_day is null or not isfinite(p_day) or p_day > today
  then return jsonb_build_object('status','invalid_date'); end if;
  if char_length(note) not between 3 and 200 or note ~ '[[:cntrl:]]'
  then return jsonb_build_object('status','invalid_reason'); end if;
  select btrim(u.raw_app_meta_data->>'checkin_name') into member_name
    from auth.users u where u.id=p_member
      and coalesce(u.raw_app_meta_data->>'is_admin','false')<>'true'
      and length(btrim(coalesce(u.raw_app_meta_data->>'checkin_username','')))>0
      and length(btrim(coalesce(u.raw_app_meta_data->>'checkin_name','')))>0
    for share;
  if not found then return jsonb_build_object('status','invalid_member'); end if;
  -- Do not infer that a historical same-name row belongs to this member.
  if exists (select 1 from public.checkin_records where checkin_date=p_day and user_id is null
             and lower(btrim(user_name))=lower(member_name))
  then return jsonb_build_object('status','legacy_review'); end if;
  insert into public.checkin_records(user_id,user_name,checkin_date,verify_method,adjustment_reason)
    values(p_member,member_name,p_day,'管理员补签',note)
    on conflict (user_id,checkin_date) do nothing returning id into member_record;
  if member_record is null then return jsonb_build_object('status','already_signed'); end if;
  insert into public.checkin_manual_audit(record_id,member_id,actor_id,checkin_date,reason)
    values(member_record,p_member,actor,p_day,note);
  return jsonb_build_object('status','added');
end;
$$;
revoke all on function public.admin_manual_checkin(uuid,date,text) from public, anon, authenticated;
grant execute on function public.admin_manual_checkin(uuid,date,text) to authenticated;

drop function if exists public.admin_checkin_page(date,date,text,date,timestamptz,uuid,int);
create or replace function public.admin_checkin_page(
  p_from date, p_to date, p_name text, p_before_date date,
  p_before_time timestamptz, p_before_id uuid, p_limit int
)
returns table(id uuid, user_name text, checkin_date date, created_at timestamptz,
  location_name text, verify_method text, adjustment_reason text)
language sql stable security invoker set search_path = '' as $$
  select r.id, r.user_name, r.checkin_date, r.created_at, r.location_name, r.verify_method, r.adjustment_reason
  from public.checkin_records r
  where (auth.jwt()->'app_metadata'->>'is_admin') = 'true'
    and (p_from is null or r.checkin_date >= p_from)
    and (p_to is null or r.checkin_date <= p_to)
    and (coalesce(p_name,'') = '' or strpos(lower(r.user_name), lower(p_name)) > 0)
    and (p_before_date is null or (r.checkin_date, r.created_at, r.id) <
      (p_before_date, p_before_time, p_before_id))
  order by r.checkin_date desc, r.created_at desc, r.id desc
  limit least(200, greatest(1, coalesce(p_limit, 200)));
$$;
revoke all on function public.admin_checkin_page(date,date,text,date,timestamptz,uuid,int)
  from public, anon, authenticated;
grant execute on function public.admin_checkin_page(date,date,text,date,timestamptz,uuid,int)
  to authenticated;

commit;
