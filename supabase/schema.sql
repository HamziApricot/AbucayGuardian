-- ============================================================
-- Abucay Guardian — Supabase Database Schema
-- Run this in your Supabase SQL Editor
-- ============================================================

-- Enable UUID extension
create extension if not exists "uuid-ossp";

-- ==================== USERS ====================
create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  phone text not null,
  avatar_url text,
  pairing_code text unique,
  push_token text,
  lat double precision,
  lng double precision,
  home_lat double precision,
  home_lng double precision,
  home_address text,
  home_label text,
  home_updated_at timestamptz,
  updated_at timestamptz default now()
);
alter table public.users add column if not exists push_token text;
alter table public.users add column if not exists home_lat double precision;
alter table public.users add column if not exists home_lng double precision;
alter table public.users add column if not exists home_address text;
alter table public.users add column if not exists home_label text;
alter table public.users add column if not exists home_radius_meters integer;
alter table public.users add column if not exists home_updated_at timestamptz;
alter table public.users enable row level security;
drop policy if exists "Users can view own profile" on public.users;
drop policy if exists "Users can view profiles" on public.users;
create policy "Users can view profiles" on public.users for select using (true);
drop policy if exists "Users can update own profile" on public.users;
create policy "Users can update own profile" on public.users for update using (auth.uid() = id);
drop policy if exists "Users can insert own profile" on public.users;
create policy "Users can insert own profile" on public.users for insert with check (auth.uid() = id);

-- ==================== FAMILY MEMBERS ====================
create table if not exists public.family_members (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  member_user_id uuid references auth.users(id) on delete set null,
  name text not null,
  phone text not null,
  relationship text not null default 'Family',
  avatar_url text,
  created_at timestamptz default now()
);
alter table public.family_members enable row level security;
drop policy if exists "Users can view own family members" on public.family_members;
create policy "Users can view own family members" on public.family_members for select using (auth.uid() = user_id or auth.uid() = member_user_id);
drop policy if exists "Users can insert family members" on public.family_members;
create policy "Users can insert family members" on public.family_members for insert with check (auth.uid() = user_id or auth.uid() = member_user_id);
drop policy if exists "Users can update family members" on public.family_members;
create policy "Users can update family members" on public.family_members for update using (auth.uid() = user_id or auth.uid() = member_user_id);
drop policy if exists "Users can delete family members" on public.family_members;
create policy "Users can delete family members" on public.family_members for delete using (auth.uid() = user_id or auth.uid() = member_user_id);

-- ==================== EMERGENCY PLANS ====================
create table if not exists public.emergency_plans (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  steps jsonb not null default '[]',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table public.emergency_plans enable row level security;
drop policy if exists "Users can manage own emergency plans" on public.emergency_plans;
create policy "Users can manage own emergency plans" on public.emergency_plans for all using (auth.uid() = user_id);

-- ==================== HOTLINES (Optional — app uses local fallback) ====================
create table if not exists public.hotlines (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  number text not null,
  category text not null,
  icon text default 'call',
  color text default '#F4720B',
  created_at timestamptz default now()
);
alter table public.hotlines enable row level security;
drop policy if exists "Hotlines are publicly readable" on public.hotlines;
create policy "Hotlines are publicly readable" on public.hotlines for select using (true);

-- ==================== PROCEDURES (Optional — app uses local fallback) ====================
create table if not exists public.procedures (
  id uuid primary key default uuid_generate_v4(),
  title text not null,
  category text not null,
  icon text default 'document-text',
  color text default '#2176AE',
  steps jsonb not null default '[]',
  created_at timestamptz default now()
);
alter table public.procedures enable row level security;
drop policy if exists "Procedures are publicly readable" on public.procedures;
create policy "Procedures are publicly readable" on public.procedures for select using (true);

-- ==================== SOS EVENTS ====================
create table if not exists public.sos_events (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  lat double precision,
  lng double precision,
  triggered_at timestamptz default now(),
  status text not null default 'active' check (status in ('active', 'cancelled', 'resolved'))
);
alter table public.sos_events enable row level security;
drop policy if exists "Users can insert own SOS events" on public.sos_events;
create policy "Users can insert own SOS events" on public.sos_events for insert with check (auth.uid() = user_id);
drop policy if exists "Users can update own SOS events" on public.sos_events;
create policy "Users can update own SOS events" on public.sos_events for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "Users can view own SOS events" on public.sos_events;
create policy "Users can view own SOS events" on public.sos_events for select using (auth.uid() = user_id);
drop policy if exists "Family can view SOS events" on public.sos_events;
create policy "Family can view SOS events" on public.sos_events for select using (true);

-- ==================== TRACKER ====================
create table if not exists public.tracker (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  lat double precision not null,
  lng double precision not null,
  speed double precision,
  accuracy double precision,
  battery double precision,
  heading double precision,
  updated_at timestamptz default now()
);
alter table public.tracker add column if not exists speed double precision;
alter table public.tracker add column if not exists accuracy double precision;
alter table public.tracker add column if not exists battery double precision;
alter table public.tracker add column if not exists heading double precision;
alter table public.tracker enable row level security;
drop policy if exists "Users can upsert own tracker" on public.tracker;
create policy "Users can upsert own tracker" on public.tracker for all using (auth.uid() = user_id);
drop policy if exists "Family can view tracker" on public.tracker;
create policy "Family can view tracker" on public.tracker for select using (true);

-- ==================== LOCATION HISTORY (Offline Buffer Sync) ====================
create table if not exists public.location_history (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  lat double precision not null,
  lng double precision not null,
  speed double precision,
  accuracy double precision,
  battery double precision,
  heading double precision,
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.location_history add column if not exists heading double precision;
alter table public.location_history enable row level security;
drop policy if exists "Users can insert own location history" on public.location_history;
create policy "Users can insert own location history" on public.location_history for insert with check (auth.uid() = user_id);
drop policy if exists "Family can view location history" on public.location_history;
create policy "Family can view location history" on public.location_history for select using (true);

-- ==================== REALTIME ====================
-- Enable realtime for SOS and Tracker (safe idempotency check)
do $$
begin
  if not exists (
    select 1 from pg_publication_tables 
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tracker'
  ) then
    alter publication supabase_realtime add table public.tracker;
  end if;

  if not exists (
    select 1 from pg_publication_tables 
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sos_events'
  ) then
    alter publication supabase_realtime add table public.sos_events;
  end if;

  if not exists (
    select 1 from pg_publication_tables 
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'users'
  ) then
    alter publication supabase_realtime add table public.users;
  end if;
end $$;

-- ==================== SAMPLE HOTLINES DATA ====================
insert into public.hotlines (name, number, category, icon, color) values
  ('911 Emergency', '911', 'Emergency', 'alert-circle', '#E63946'),
  ('Abucay MDRRMO', '(047) 123-4567', 'Disaster', 'shield', '#F4720B'),
  ('Abucay PNP Station', '(047) 234-5678', 'Police', 'shield-checkmark', '#2176AE'),
  ('Bureau of Fire Protection', '(047) 345-6789', 'Fire', 'flame', '#E63946'),
  ('Bataan General Hospital', '(047) 456-7890', 'Medical', 'medkit', '#2D9B5A'),
  ('Philippine Red Cross Bataan', '(047) 567-8901', 'Medical', 'heart', '#E63946'),
  ('DSWD Bataan', '(047) 678-9012', 'Social Services', 'people', '#2176AE'),
  ('Abucay Municipal Hall', '(047) 789-0123', 'Government', 'business', '#F4C430'),
  ('Coast Guard Bataan', '(047) 890-1234', 'Emergency', 'boat', '#2176AE'),
  ('NBI Bataan', '(047) 901-2345', 'Government', 'finger-print', '#0D1F4E')
on conflict do nothing;

-- ==================== EMERGENCY SMS DISPATCHES & WEBHOOKS ====================
-- Primary Cloud SMS queue: Webhooks can listen to INSERT events on this table
-- (e.g. Supabase Database Webhook -> TextBee API https://api.textbee.dev/api/v1/gateway/send-sms)
create table if not exists public.emergency_sms_dispatches (
  id uuid primary key default uuid_generate_v4(),
  sender_id uuid references auth.users(id) on delete set null,
  sender_name text not null,
  sender_phone text,
  recipient_phone text not null,
  recipient_name text,
  message text not null,
  alert_type text not null default 'sos' check (alert_type in ('sos', 'checkin', 'loud_ping', 'general')),
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'fallback_device')),
  provider text default 'textbee',
  error_message text,
  created_at timestamptz default now()
);
alter table public.emergency_sms_dispatches enable row level security;
drop policy if exists "Users can insert emergency sms dispatches" on public.emergency_sms_dispatches;
create policy "Users can insert emergency sms dispatches" on public.emergency_sms_dispatches for insert with check (true);
drop policy if exists "Users can view emergency sms dispatches" on public.emergency_sms_dispatches;
create policy "Users can view emergency sms dispatches" on public.emergency_sms_dispatches for select using (true);

-- ==================== SHARED CIRCLE PLACES & DWELL SYNC ====================
create table if not exists public.family_places (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  owner_name text,
  category text not null default 'other',
  label text not null,
  address text,
  latitude double precision not null,
  longitude double precision not null,
  radius_meters integer not null default 85,
  color text,
  updated_at timestamptz not null default now()
);

alter table public.family_places enable row level security;

drop policy if exists "Authenticated users can read family places" on public.family_places;
create policy "Authenticated users can read family places"
  on public.family_places for select to authenticated using (true);

drop policy if exists "Users manage their own places" on public.family_places;
create policy "Users manage their own places"
  on public.family_places for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

alter table public.tracker
  add column if not exists dwell_place_id text,
  add column if not exists dwell_place_label text,
  add column if not exists dwell_category text,
  add column if not exists dwell_arrived_at timestamptz,
  add column if not exists is_charging boolean not null default false,
  add column if not exists low_power_mode boolean not null default false;

-- ==================== LOCATION UPDATE RESEARCH LOGS ====================
-- Captures start_timestamp and end_timestamp on every location update interval for research analysis
create table if not exists public.location_update_logs (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null,
  start_timestamp timestamptz not null,
  end_timestamp timestamptz not null,
  processing_ms integer not null default 0,
  prev_updated_at timestamptz,
  new_updated_at timestamptz not null,
  interval_elapsed_ms integer,
  prev_lat double precision,
  prev_lng double precision,
  lat double precision not null,
  lng double precision not null,
  distance_moved_m double precision,
  accuracy double precision,
  speed double precision,
  created_at timestamptz not null default now()
);

create index if not exists idx_location_update_logs_user_end
  on public.location_update_logs (user_id, end_timestamp desc);

alter table public.location_update_logs enable row level security;

drop policy if exists "Users can insert own location update logs" on public.location_update_logs;
create policy "Users can insert own location update logs"
  on public.location_update_logs for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Authenticated users can read location update logs" on public.location_update_logs;
create policy "Authenticated users can read location update logs"
  on public.location_update_logs for select to authenticated
  using (auth.uid() = user_id);



