# AbucayGuardian v4.8.0 — Release Notes

**Release Date:** November 30, 2026
**Android versionCode:** 11
**Min SDK:** Android 8.0+ · iOS 15+

---

## 🛠️ Bug Fixes & Stability

### ⏱️ Complete Cold-Start & Dwell Duration Persistence Fix
Resolved the remaining race conditions, schema/RLS gaps, and radius mismatches that caused dwell durations (`"At Home for ..."`, `"At School for ..."`, `"At Plaza for ..."`) and `"Since ..."` clock times to reset to `<1m` or advance on app reopen:

- **Pre-hydrated dwell maps on mount** — `FamilyTrackerScreen` now loads `@abucay_home_dwell_v1`, `@abucay_place_dwell_map_v1`, and `getOwnActiveDwellState(user.id)` immediately on mount so the first render uses persisted arrival timestamps instead of `{}`.
- **Own server dwell tracking (`ownServerDwell`)** — `startTracking`, `fetchFamilyLocations`, `requestAndTrack`, and the 20-second stationary heartbeat now sync `user.id`'s server `dwell_arrived_at` (and `place_events` fallback) into React state, even when the circle has 0 peers.
- **Background & initial-fix ordering** — `Location.getCurrentPositionAsync`, `watchPositionAsync`, the 20s stationary heartbeat, and `BackgroundLocationTask` all `await evaluateOwnActivityAndNotify(...)` before upserting to `tracker`, ensuring `dwell_*` columns are populated for School, Plaza, and custom places while stationary or backgrounded.
- **Entry radius & hysteresis alignment** — Added `+ Math.min(accuracy, 25)` entry tolerance in `runOwnActivityEvaluation`, `syncAllPlaceDwellMap`, and `syncHomeDwellMap` (and `+ 35m` in `computeArrivedAtFromHistory`) so indoor GPS accuracy no longer prevents `tracker.dwell_*` writes.
- **Fallback zone matching & label/ID resilience** — `enrichedMembers3D` now reconstructs `matchedZone` from `rawMember.dwell_*` if a peer is in the hysteresis margin or an unsynced custom place, and matches `serverDwellPlaceId` by ID, case-insensitive label, or `'home'` category.
- **5-minute device clock-skew tolerance** — `restoreOwnDwellFromServer`, `syncAllPlaceDwellMap`, `syncHomeDwellMap`, and `enrichedMembers3D` now tolerate up to 5 minutes of ahead-of-clock skew (clamped to `now`) so valid `tracker.dwell_arrived_at` timestamps are never discarded.
- **Safe Realtime & broadcast merging** — `trackerSub` and `family-broadcast` handlers only clear `dwell_*` when both `dwell_place_id === null` and `dwell_arrived_at === null`, preventing older clients or background packets from wiping active dwell state.

### 🏠 Cross-Member Home Status & Unfrozen Map Pills
- **Cross-member Home detection** — Members visiting another member's Home display `"At <Name>'s Home for ..."`.
- **Sticky GPS exit hysteresis** — `zoneArrivalClockRef` requires `> baseRadius + 45m` and 2 consecutive outside readings before clearing an active zone.
- **Map marker duration updates** — Fixed `FamilyMapNative3D`'s 30s `nowMs` interval (`[members]` → `[]`) and added a 30s `nowMs` repaint cycle in `FamilyMapExpo` (`AnimatedFamilyMarker`).

---

## 📋 Files Changed

| File | Changes |
|------|---------|
| `src/screens/FamilyTrackerScreen.tsx` | Pre-hydrated dwell maps, `ownServerDwell` state, `evaluateOwnActivityAndNotify` before initial/heartbeat/watch syncs, `place_events` & `location_history` queries for all circle users including self, `matchedZone` server fallback, safe Realtime/broadcast merge, sticky hysteresis |
| `src/services/ActivityTelemetryService.ts` | Multi-source `resolveHistoricalArrivalMs` (`location_history` + `tracker` + `place_events`), entry accuracy buffer, 5-minute clock-skew tolerance, multi-home `syncAllPlaceDwellMap` |
| `src/services/HomeService.ts` | Entry accuracy buffer, 5-minute clock-skew tolerance, `placeId` passed to `resolveHistoricalArrivalMs` |
| `src/services/BackgroundLocationTask.ts` | `await evaluateOwnActivityAndNotify` and include `dwell_*` payload in background `tracker` upsert and `family-broadcast` |
| `src/components/FamilyMapNative3D.tsx` | Fixed 30 s `nowMs` interval dependency array (`[]`) |
| `src/components/FamilyMapExpo.tsx` | Added 30 s `nowMs` interval and `tracksViewChanges` repaint in `AnimatedFamilyMarker` |
| `package.json` | Version bumped to `4.8.0` |
| `app.json` | Version `4.8.0`, `versionCode` `11` |

---

## ✅ Verification

- `npx tsc --noEmit` exits with code `0`.
