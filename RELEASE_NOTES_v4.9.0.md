# AbucayGuardian v4.9.0 — Release Notes

**Release Date:** November 30, 2026
**Android versionCode:** 12
**Min SDK:** Android 8.0+ · iOS 15+

---

## ✨ What's New

### 📊 Location Update Interval Research Telemetry (`location_update_logs`)
Added end-to-end start and end timestamp tracking on every location update interval that updates `public.tracker` for research and latency analysis:

- **New `LocationUpdateResearchService.ts`** — Captures and persists each update interval to both local `AsyncStorage` (`@abucay_location_update_research_logs_v1`, up to 500 records) and Supabase (`public.location_update_logs`), plus emits `ABUCAY_LOCATION_UPDATE_RESEARCH`.
- **Per-interval metrics recorded:**
  - `start_timestamp` & `end_timestamp` (execution start and completion of the `tracker` timestamp update) and `processing_ms`
  - `prev_updated_at` & `new_updated_at` and `interval_elapsed_ms`
  - `prev_lat`, `prev_lng`, `lat`, `lng`, `distance_moved_m`, `accuracy`, `speed`, and `source` (`initial_fix`, `watch_position`, `heartbeat_20s`, `background_task`)
- **Query helpers** — `fetchLocationUpdateResearchLogs(userId?, limit?)` (Supabase with local fallback) and `getLocalLocationUpdateLogs(limit?)`.
- **Foreground & background instrumentation** — Wired into `syncLocationToSupabaseAndFamily` (`FamilyTrackerScreen.tsx`) and `BackgroundLocationTask.ts`.

### 🗄️ Supabase Schema Addition
Run the new `public.location_update_logs` block from `supabase/schema.sql` in your **Supabase SQL Editor**:

```sql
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
```

---

## 📋 Files Changed

| File | Changes |
|------|---------|
| `src/services/LocationUpdateResearchService.ts` | New research telemetry logger & query helpers |
| `src/screens/FamilyTrackerScreen.tsx` | Wired `recordLocationUpdateInterval` into `syncLocationToSupabaseAndFamily` (`initial_fix`, `watch_position`, `heartbeat_20s`) |
| `src/services/BackgroundLocationTask.ts` | Wired `recordLocationUpdateInterval` (`background_task`) around background `tracker` upsert |
| `supabase/schema.sql` | Added `public.location_update_logs` table, index, and RLS policies |
| `package.json` | Version bumped to `4.9.0` |
| `app.json` | Version `4.9.0`, `versionCode` `12` |
| `android/app/build.gradle` | `versionName "4.9.0"`, `versionCode 12` |
| `src/screens/ProfileScreen.tsx` | Updated fallback `appVersion` to `'4.9.0'` |

---

## ✅ Verification

- `npx tsc --noEmit` exits with code `0`.
