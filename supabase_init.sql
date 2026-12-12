-- ====================================================================
-- Supabase 云数据库初始化脚本（已自动部署至项目 jgbibqsauduljgjibwuj）
-- ====================================================================

create table if not exists public.checkin_settings (
  id int primary key default 1 check (id = 1),
  location_name text not null default '北京市东城区天安门广场',
  target_lat double precision not null default 39.9042,
  target_lng double precision not null default 116.4074,
  radius_meters int not null default 200,
  allowed_ips text not null default '',
  updated_at timestamptz not null default now()
);

insert into public.checkin_settings (id, location_name, target_lat, target_lng, radius_meters)
values (1, '北京市东城区天安门广场（请在后台地图选定签到点）', 39.9042, 116.4074, 200)
on conflict (id) do nothing;

create table if not exists public.checkin_records (
  id uuid primary key default gen_random_uuid(),
  user_name text not null,
  checkin_date date not null default ((now() at time zone 'Asia/Shanghai')::date),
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

create unique index if not exists idx_unique_user_daily_checkin
  on public.checkin_records (lower(btrim(user_name)), checkin_date);

create index if not exists idx_checkin_records_created_at
  on public.checkin_records (created_at desc);

create or replace function public.check_user_signed_today(
  p_user_name text,
  p_checkin_date date
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rec record;
begin
  select created_at, location_name, user_address
    into v_rec
    from public.checkin_records
   where pg_catalog.lower(pg_catalog.btrim(user_name)) = pg_catalog.lower(pg_catalog.btrim(p_user_name))
     and checkin_date = p_checkin_date
   limit 1;

  if found then
    return pg_catalog.jsonb_build_object(
      'signed', true,
      'created_at', v_rec.created_at,
      'location_name', v_rec.location_name,
      'user_address', v_rec.user_address
    );
  else
    return pg_catalog.jsonb_build_object('signed', false);
  end if;
end;
$$;

revoke all on function public.check_user_signed_today(text, date) from public;
grant execute on function public.check_user_signed_today(text, date) to anon, authenticated;

grant usage on schema public to anon, authenticated;

revoke all on public.checkin_settings from anon, authenticated;
grant select on public.checkin_settings to anon, authenticated;
grant insert, update, delete on public.checkin_settings to authenticated;

revoke all on public.checkin_records from anon, authenticated;
grant insert on public.checkin_records to anon, authenticated;
grant select, delete on public.checkin_records to authenticated;

alter table public.checkin_settings enable row level security;
alter table public.checkin_records enable row level security;

drop policy if exists "Allow public read settings" on public.checkin_settings;
create policy "Allow public read settings"
  on public.checkin_settings for select
  to anon, authenticated
  using (true);

drop policy if exists "Allow admin insert settings" on public.checkin_settings;
create policy "Allow admin insert settings"
  on public.checkin_settings for insert
  to authenticated
  with check (coalesce((((select auth.jwt()) -> 'app_metadata' ->> 'is_admin')::boolean), false));

drop policy if exists "Allow admin update settings" on public.checkin_settings;
create policy "Allow admin update settings"
  on public.checkin_settings for update
  to authenticated
  using (coalesce((((select auth.jwt()) -> 'app_metadata' ->> 'is_admin')::boolean), false))
  with check (coalesce((((select auth.jwt()) -> 'app_metadata' ->> 'is_admin')::boolean), false));

drop policy if exists "Allow admin delete settings" on public.checkin_settings;
create policy "Allow admin delete settings"
  on public.checkin_settings for delete
  to authenticated
  using (coalesce((((select auth.jwt()) -> 'app_metadata' ->> 'is_admin')::boolean), false));

drop policy if exists "Allow public insert checkin" on public.checkin_records;
create policy "Allow public insert checkin"
  on public.checkin_records for insert
  to anon, authenticated
  with check (char_length(btrim(user_name)) > 0);

drop policy if exists "Allow admin read records" on public.checkin_records;
create policy "Allow admin read records"
  on public.checkin_records for select
  to authenticated
  using (coalesce((((select auth.jwt()) -> 'app_metadata' ->> 'is_admin')::boolean), false));

drop policy if exists "Allow admin delete records" on public.checkin_records;
create policy "Allow admin delete records"
  on public.checkin_records for delete
  to authenticated
  using (coalesce((((select auth.jwt()) -> 'app_metadata' ->> 'is_admin')::boolean), false));
