# Abucay Guardian v3.0.0 — Release Notes

**Release Date:** 2026-11-29  
**Tag:** `v3.0.0`  
**Android Package:** `com.abucay.guardian` (`versionCode: 6`, `versionName: 3.0.0`)

---

## ✨ What's New in v3.0.0

### 1. Life360-Style Places, Arrival/Departure & Movement Alerts
- **Mandatory Home Setup (New & Existing Users):** Every user without a configured Home is prompted on startup to set their Home using **"This Is My Home"** (live GPS + reverse-geocoded address) or **"Search Address"**. Saved Homes sync across all members of the family circle.
- **Customizable Zone Radius (Home, School & Any Place):** Customize the geofence radius (`30m`–`1000m`, with `50m`, `85m`, `150m`, `300m`, `500m` quick presets and `±25m` fine-tuning) for Home, School, Work, and every saved place—dynamically updating both the map zone circle and arrival/departure alerts.
- **"Add" Place Menu & Interactive Map Pin Picker:** Tap the new **Add** button on the Family Tracker to pin **School**, **Work**, **Home**, **Clinic / Hospital**, **Church / Hub**, or **Custom Places** using address search, current GPS, or an interactive **Locate on Map** crosshair pin-dropper.
- **Place Arrival & Departure Push Notifications:** Sends non-alarm family push notifications and live map status updates whenever a member arrives at or leaves **Home**, **School**, **Work**, or any saved place (`85m` arrival / `135m` departure hysteresis).
- **Walking & Transportation Speed Detection:** Automatically classifies **Walking** (`>= 2.5 km/h`) and **Transportation** (`>= 14 km/h`), sending push notifications to family members and displaying live movement statuses (`Walking • XX km/h`, `Transportation • XX km/h`).
- **Premium Status Icon Badges on Every Avatar:** Native `3x` circular vector badges render on the top-left of every member's avatar pin (`home`, `school`, `work`, `hospital`, `transport` car, `walking` figure, `left` exit, `active` check, `offline`, and `sos`), paired with floating map status dialogues and bottom-sheet status pills.

### 2. Map & Tracking Upgrades
- **Life360-Style Map Layer Picker:** Frosted **Layers** button opening a **Map Type** sheet with **Auto** (3D street zoomed out, high-resolution Google Satellite Hybrid zoomed in), **Liberty** (3D vector streets), and **Satellite** (`1.0` opacity down to `z=20`).
- **SOS "Are You Safe & Okay?" Check-In Dialogue:** Automatically prompts the member whose SOS is active on **Home** and **Tracker**; confirming **"Yes, I'm Safe & Okay"** clears the SOS event, removes red danger zones and `IN DANGER` labels across all family devices, and sends an All-Clear update.
- **Smooth Map-Locked `3x` Native Avatar Markers & Compass Beams:** Direct `Style.addImage` bitmap injection ensures all member avatars load immediately on map open and stay locked 1:1 during pan, zoom, tilt, and rotation.

---

## 🐛 Bug Fixes
- **Home & SOS Resolution Persist Across Reinstalls:** Fixed Home locations disappearing after reinstalling and prevented previously confirmed **"I'm Safe"** SOS popups from reappearing on reinstall by persisting both in Supabase Auth `user_metadata` and inserting terminal `'resolved'` SOS records cleanly alongside the database RLS `UPDATE` policy fix.
- **Offline Members Persisted Indefinitely:** Fixed an issue where offline or timed-out Supabase queries (~60s socket timeout) cleared cached family members and coordinates; cached members and last known locations now remain visible offline.
- **Avatar Markers Always On Top:** Anchored safety POIs (`school`, `police`, `hospital`, `fire_station`, `evacuation`), Homes, Saved Places, and Compass beams strictly below `family-pins-layer` so member avatars always render on top.
- **MapLibre v11 & Crash Fixes:** Fixed `DownloadMapImageTask` `AsyncTask #2` `NullPointerException`, `GeoJSONSource` `hitbox` `ViewPadding` (`NoSuchKeyException`), Frame-0 `ViewAnnotation.refresh()` crashes, and concurrent bitmap write races.

---

## 📲 Installation & Setup (Android APK)

1. Download `app-release.apk` (`v3.0.0`, `versionCode 6`) from this release.
2. Open the APK file on your Android device.
   - If prompted **"Install unknown apps"**, allow your browser or file manager in Settings.
   - If **Google Play Protect** shows a warning (because this APK is sideloaded outside Google Play), tap **More details → Install anyway** (or temporarily disable Play Protect scanning under **Play Store → Profile → Play Protect → Settings**).
3. Launch **Abucay Guardian**, sign in, and complete your **Home** setup + recommended **Always Allow Location** and **Notifications** permissions for 24/7 family protection.
