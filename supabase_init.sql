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

create or replace function public.checkin_status()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  today date := (now() at time zone 'Asia/Shanghai')::date;
begin
  if caller is null or coalesce(auth.jwt()->>'is_anonymous','false') = 'true' then
    raise insufficient_privilege;
  end if;
  return jsonb_build_object('already_signed', exists (
    select 1 from public.checkin_records where user_id = caller and checkin_date = today
  ));
end;
$$;

create or replace function public.submit_checkin(
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision,
  p_observed_at timestamptz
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

revoke all on function public.checkin_status() from public, anon, authenticated;
revoke all on function public.submit_checkin(double precision, double precision, double precision, timestamptz)
  from public, anon, authenticated;
grant execute on function public.checkin_status() to authenticated;
grant execute on function public.submit_checkin(double precision, double precision, double precision, timestamptz)
  to authenticated;

-- Invoker privileges preserve the same admin row policy as table reads.
create or replace function public.admin_checkin_page(
  p_from date, p_to date, p_name text, p_before_date date,
  p_before_time timestamptz, p_before_id uuid, p_limit int
)
returns table(id uuid, user_name text, checkin_date date, created_at timestamptz,
  location_name text)
language sql stable security invoker set search_path = '' as $$
  select r.id, r.user_name, r.checkin_date, r.created_at, r.location_name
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
