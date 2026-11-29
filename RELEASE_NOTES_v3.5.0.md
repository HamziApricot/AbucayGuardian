# Abucay Guardian v3.5.0 — Release Notes

**Release Date:** 2026-11-29  
**Tag:** `v3.5.0`  
**Android Package:** `com.abucay.guardian` (`versionCode: 8`, `versionName: 3.5.0`)

---

## ✨ What's New in v3.5.0

### 1. Shared Circle Places & Real-Time Arrival/Departure Popups
- **Circle-Wide Places Sync:** School, Work, Clinic/Hospital, Church/Hub, and Custom Places added by any family member now sync via `public.family_places` and appear on everyone's map with full arrival/departure tracking.
- **Floating Map Popup & Push Notifications:** Arriving at or leaving Home or any Circle Place triggers a floating in-map alert card (with **Locate** button and smooth slide/fade/scale animations) alongside local and remote push notifications—including reliable peer departure detection.
- **"Since: <time>" Arrival Timestamp:** Expanded member dialogues at Home or a Place now show the exact arrival clock time (e.g., `Since: 2:15 PM`) instead of generic stationary/battery metadata.

### 2. Multi-Signal Movement Detection & 60fps Avatar Gliding
- **Fused Walking & Transportation Detection:** Combines hardware Doppler speed with accuracy-compensated sliding-window GPS displacement (`14s` window) and a `30s` grace hold across red lights and brief stops so moving members stay accurately labeled (`Walking` / `Transportation`).
- **Continuous Adaptive Gliding:** Member avatars, ground halos, and compass beams now interpolate smoothly across the real GPS update cadence (`useAdaptiveMemberCoordinates`) without 420ms stop-and-go jerks or unnecessary marker bitmap re-rasterization.

### 3. Draggable 3-Mode Member Sheet & Extended Compass Range
- **Life360-Style Peek Sheet:** Selecting a family member opens their action menu to a compact peek state showing their header and **"Ask 'Are You Safe?'"** button; drag or tap the middle handle bar to expand **Navigate**, **Call**, **Offline SMS**, **Loud Ping**, and **SOS**, and swipe down to return to the exact peek height.
- **Extended Compass Indicator:** Enlarged the directional compass cone and dart (`184dp` canvas, `68dp` dart tip) across both native MapLibre and Expo Maps so heading indicators remain clearly visible past the avatar marker.

### 4. Expanded Family Relationships & Full Member Names
- **10 Relationship Statuses:** Added `Parent (Mom / Dad)`, `Spouse / Partner`, `Child (Son / Daughter)`, `Sibling (Brother / Sister)`, `Grandparent`, `Aunt / Uncle`, `Cousin`, `Relative`, `Guardian / Caregiver`, and `Household Member`.
- **Full-Name Member Cards:** Moved `Locate`, `Call`, and `Remove` action buttons to a bottom row in **Family Members** so long member names display completely without `...` truncation.

---

## 🐛 Bug Fixes
- **Dwell Timers & Offline Accumulation:** Fixed `<1m` timer freezes and cold-start resets by serializing `AsyncStorage` dwell writes, waiting for family homes to load (`homesLoaded`), ignoring coarse fixes (`> 55m`), requiring 2 consecutive outside checks, reconciling authoritative `dwell_arrived_at` timestamps across reconnects, and adding `extraData` to `<FlatList>`.
- **Cold-Start Map Pins & Smooth Callout Animations:** Synced native pin/compass/home/place bitmaps directly into the active MapLibre style on resolution with a `1.2s` watchdog, rendered ground halos for all active members, added zoom-gated status pill enter/exit animations (`>= 14.8` / `< 14.2`), and smoothed SOS/Place banner dismissals.
- **Charging State Stability:** Eliminated battery charging chip flicker using 2-sample unplug debouncing (`stabilizeOwnPowerState`), `livePeerPowerRef` preservation across 15s polls, tiered `tracker` upserts, and null-battery guards.
- **Cleaner Status Text:** Removed redundant `"Offline • timer running"`, `"Viewing (name) • Inactive"`, and duplicate `"Offline • from ..."` lines.

---

## 🗄️ Supabase SQL Migration Note
If upgrading an existing Supabase project, run the updated statements in `supabase/schema.sql` to add:
- `public.family_places` table and RLS policies
- `dwell_place_id`, `dwell_place_label`, `dwell_category`, `dwell_arrived_at`, `is_charging`, and `low_power_mode` columns on `public.tracker`

---

## 📲 Installation & Setup (Android APK)

1. Download `app-release.apk` (`v3.5.0`, `versionCode 8`) from this Git release.
2. Open the APK on your Android device:
   - If prompted **"Install unknown apps"**, allow your file manager/browser in Settings.
   - If **Google Play Protect** shows a warning (for sideloaded builds), tap **More details → Install anyway**.
3. Open **Abucay Guardian**, sign in with your account, and grant **Always Location** and **Notifications** permissions.
