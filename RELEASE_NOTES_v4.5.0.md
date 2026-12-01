# AbucayGuardian v4.5.0 — Release Notes

**Release Date:** November 30, 2026
**Android versionCode:** 10
**Min SDK:** Android 8.0+ · iOS 15+

---

## 🛠️ Bug Fixes & Stability

### ⏱️ Dwell Duration Now Persists Correctly Across App Restarts
The duration shown for `"At Home for ..."`, `"At School for ..."`, etc. no longer resets to `<1m` when reopening the app. Multiple root causes were resolved:

- **Historical arrival recovery** — Added `resolveHistoricalArrivalMs` and `computeArrivedAtFromHistory` helpers that walk backward through `location_history` breadcrumbs to recover the true entry timestamp when no persisted `dwell_arrived_at` exists.
- **Race condition fixed** — `evaluateOwnActivityAndNotify` now runs and resolves (`await`ed) **before** `syncLocationToSupabaseAndFamily`, so `ownDwell` is always saved to AsyncStorage before it is written to `tracker`.
- **Stale closures eliminated** — `familyHomesRef` and `savedPlacesRef` refs mirror the state values so the long-lived `watchPositionAsync`, battery listener, and 20-second heartbeat closures never evaluate `insideAnyKnownZone` against empty `[]`.
- **Null-dwell guarded** — `syncLocationToSupabaseAndFamily` omits the entire `dwell_*` block (`dwellPayload = {}`) rather than writing `dwell_arrived_at: null` while still inside a zone or before dwell sync has initialized.
- **Empty-subjects guard** — `syncAllPlaceDwellMap` and `syncHomeDwellMap` now preserve the existing AsyncStorage dwell cache when `subjects` is empty, preventing a cold-start wipe that reset all durations.

### 🏠 Cross-Member Home Detection
- Members visiting **another family member's Home** now correctly display `"At <Name>'s Home for ..."` instead of `"At Home for ..."` or no status at all.
- `syncAllPlaceDwellMap` now includes **all Circle Homes** (not just the member's own Home) in the candidate zone list, using the correct per-member label.
- `enrichedMembers3D` distinguishes `isOwnHome` vs. another member's Home and routes the status into `effectivePlaceDwell` with the correct `"<Name>'s Home"` label.

### 🎯 GPS Jitter No Longer Resets Arrival Clock
- **Sticky exit hysteresis** added to `zoneArrivalClockRef` — a member stays locked inside a zone until their position is `> baseRadius + 45m` **and** 2 consecutive GPS samples confirm it, preventing indoor GPS drift from wiping `arrivedAtMs`.
- `enrichedMembers3D` now stores `{ lat, lng, baseRadius, outsideStrikes }` alongside `zoneId` and `arrivedAtMs` to support the hysteresis check without a second zone-lookup pass.

### 🔄 Realtime Dwell Columns Preserved
- The `trackerSub` Realtime `UPDATE` handler now patches `dwell_place_id`, `dwell_place_label`, `dwell_category`, and `dwell_arrived_at` from each incoming row, so live tracker updates no longer strip the active dwell state.
- `fetchFamilyLocations` now preserves in-memory `dwell_*` values when the database returns `null` (from a Tier-2 fallback upsert that omits dwell columns).

### 📍 `place_events` Integration
- `syncLocationToSupabaseAndFamily` now writes `'arrived'` and `'left'` rows to `public.place_events` on every zone transition via `lastSyncedDwellRef`, creating a permanent arrival/departure log in Postgres.
- `fetchFamilyLocations` now queries `public.place_events` and merges the latest open `'arrived'` event timestamp as a fallback for `dwell_arrived_at` when the `tracker` row has `null`.

### 📡 `location_history` Arrival Reconstruction
- `fetchFamilyLocations` now queries `location_history` for **all circle users** (`[user.id, ...memberUserIds]`, limit `× 80`) and stores rows per-user in `historyRowsByUser` state.
- `enrichedMembers3D` calls `computeArrivedAtFromHistory` before falling back to `homeNowTick`, recovering real entry timestamps even after a cold launch.

### 🕐 Duration Pill Unfreezes in Map Markers
- **`FamilyMapExpo.tsx`:** `AnimatedFamilyMarker` now runs a 30-second `setInterval` that updates `nowMs` and briefly re-enables `tracksViewChanges` (150 ms), causing the status pill bitmap to repaint and advance past `<1m`.
- **`FamilyMapNative3D.tsx`:** The 30-second `setNowMs` interval `useEffect` dependency array changed from `[members]` to `[]`, preventing frequent GPS member updates from cancelling the timer before it ever fires.

### 🔒 Supabase Schema Updates Required
> Run the following migration in your **Supabase SQL Editor**:

```sql
-- Add dwell + telemetry columns to tracker
ALTER TABLE public.tracker
  ADD COLUMN IF NOT EXISTS heading double precision NULL,
  ADD COLUMN IF NOT EXISTS is_charging boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS low_power_mode boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dwell_place_id text NULL,
  ADD COLUMN IF NOT EXISTS dwell_place_label text NULL,
  ADD COLUMN IF NOT EXISTS dwell_category text NULL,
  ADD COLUMN IF NOT EXISTS dwell_arrived_at timestamp with time zone NULL;

CREATE INDEX IF NOT EXISTS idx_location_history_user_captured
  ON public.location_history (user_id, captured_at DESC);

CREATE TABLE IF NOT EXISTS public.place_events (
  id uuid NOT NULL DEFAULT extensions.uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  place_id text NOT NULL,
  place_label text NOT NULL,
  place_category text NOT NULL DEFAULT 'other',
  event_type text NOT NULL CHECK (event_type IN ('arrived', 'left')),
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  occurred_at timestamp with time zone NOT NULL DEFAULT now(),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT place_events_pkey PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS idx_place_events_user_occurred
  ON public.place_events (user_id, occurred_at DESC);

ALTER TABLE public.location_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.place_events ENABLE ROW LEVEL SECURITY;

-- location_history RLS
CREATE POLICY "Users can insert own location_history"
  ON public.location_history FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Family members can read location_history"
  ON public.location_history FOR SELECT TO authenticated
  USING (
    auth.uid() = user_id
    OR EXISTS (
      SELECT 1 FROM public.family_members fm
      WHERE (fm.user_id = auth.uid() AND fm.member_user_id = location_history.user_id)
         OR (fm.member_user_id = auth.uid() AND fm.user_id = location_history.user_id)
    )
  );

-- place_events RLS
CREATE POLICY "Users can insert own place_events"
  ON public.place_events FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Family members can read place_events"
  ON public.place_events FOR SELECT TO authenticated
  USING (
    auth.uid() = user_id
    OR EXISTS (
      SELECT 1 FROM public.family_members fm
      WHERE (fm.user_id = auth.uid() AND fm.member_user_id = place_events.user_id)
         OR (fm.member_user_id = auth.uid() AND fm.user_id = place_events.user_id)
    )
  );
```

---

## 🗺️ Location Pipeline Improvements

### 2D Kinematic Kalman Filter (ZUPT)
- Zero-Velocity Update clamping stops indoor GPS bounce from computing false velocity vectors, preventing stationary pins from drifting on the map.

### SmartMotionEngine
- Anchored from first fix; requires genuine sensor evidence (pedometer steps or accelerometer `> 0.14 G`) to unlock from stationary.
- Stationary re-entry threshold reduced to 12 s.

### Background GPS
- `distanceInterval: 3 m`, `timeInterval: 3000 ms` in `watchPositionAsync` — minor indoor fluctuations no longer trigger DB syncs.
- Kalman filter integrated into the foreground GPS path.

### Global Activity Monitor
- `startGlobalFamilyActivityMonitor` uses a **module-level singleton** that tears down any stale channel before creating a new one with a unique timestamped topic, preventing duplicate Supabase Realtime subscriptions after hot reloads and React StrictMode double-mounts.

---

## 📋 Files Changed

| File | Changes |
|------|---------|
| `src/screens/FamilyTrackerScreen.tsx` | Race-condition fix, stale closures, `place_events` writes, sticky hysteresis, history reconstruction in `fetchFamilyLocations` |
| `src/services/ActivityTelemetryService.ts` | `resolveHistoricalArrivalMs`, singleton monitor, historical arrival seeding, multi-home `syncAllPlaceDwellMap` |
| `src/services/HomeService.ts` | Earliest-timestamp preservation, `resolveHistoricalArrivalMs` on new home entries |
| `src/components/FamilyMapExpo.tsx` | 30 s `nowMs` interval, `tracksViewChanges` repaint |
| `src/components/FamilyMapNative3D.tsx` | Clock `useEffect` dep `[members]` → `[]` |
| `src/utils/kalmanFilter.ts` | ZUPT clamping |
| `src/services/SmartMotionEngine.ts` | Anchored start, sensor-gated unlock |
| `package.json` | Version → `4.5.0` |
| `app.json` | Version → `4.5.0`, `versionCode` → `10` |

---

## ✅ Verification Checklist

- [ ] Supabase SQL migration executed successfully
- [ ] `dwell_arrived_at` persists in `public.tracker` after staying in a zone for 5+ minutes
- [ ] Duration shows correctly after force-close and reopen
- [ ] `"At <Name>'s Home for ..."` shown when visiting another member's Home
- [ ] Duration pill on map advances every 30 s and does not freeze at `<1m`
- [ ] No duplicate Supabase channel warnings after hot reload
- [ ] `npx tsc --noEmit` exits with code 0
