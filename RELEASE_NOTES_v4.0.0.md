# Abucay Guardian v4.0.0 — Release Notes

**Release Date:** 2026-11-30  
**Tag:** `v4.0.0`  
**Android Package:** `com.abucay.guardian` (`versionCode: 9`, `versionName: 4.0.0`)

---

## ✨ What's New in v4.0.0

### 1. Offline Survival Tools Screen
Accessible from **Home → Quick Actions → Survival Tools** and works **100% offline**:
- **Automated Morse Code & Strobe Flashlight:** Broadcasts standard `··· --- ···` (**SOS**) or **Rapid Strobe** automatically using the rear LED flash, with an optional full-screen high-contrast red/white emergency flash overlay to conserve energy.
- **High-Frequency Acoustic Rescue Whistle (3,000–4,000 Hz):** Native Android `AudioTrack` synthesizer (`3,200 Hz`, `3,500 Hz`, `3,800 Hz`, and `Dual Warble 3.4k + 3.8k Hz`) that automatically boosts media volume to maximum and loops continuously so you don't lose your voice shouting.
- **Offline Compass & Barometric Altimeter:** Uses the magnetometer (and true/magnetic heading fusion when available) for a live compass rose, paired with a barometric altimeter (`hPa`, estimated ASL, and **Set Zero (Ground)** relative climb tracker) for flash floods and storm surges.

### 2. Instant Reload & Pull-to-Refresh
- **Family Tracker:** Added a top-left **Reload** chip and bottom **Reload Family Members** button to immediately refresh member locations, statuses, and battery/charging levels.
- **Family Hub:** Added a header **Reload** button, pull-to-refresh on the member list, and live green lightning (`⚡`) charging indicators.

---

## 🐛 Bug Fixes
- **Force-Stop Dwell Recovery & Departure Hysteresis:** Restores own `dwell_arrived_at` from Supabase on cold start before the first location upsert, requires `5` consecutive outside readings over `>= 25s` (ignoring fixes `> 35m`) before clearing Home/Place dwell, and waits for `familyLoaded` before evaluating peer homes.
- **Consistent Online / Active Status Across Tabs:** Kept the shared `'family-broadcast'` Realtime channel active when leaving Family Hub, refreshed Family Tracker on tab focus (supporting `focusUserId` from **Locate**), preserved freshest live broadcast timestamps, and aligned `NetInfo` / `hasLocation` checks.
- **R8 Release Build Fix:** Replaced `expo-av` with native `AudioTrack` synthesis for clean Android R8 release builds.

---

## 📲 Installation & Setup (Android APK)

1. Download `app-release.apk` (`v4.0.0`, `versionCode 9`) from this Git release.
2. Open the APK on your Android device:
   - If prompted **"Install unknown apps"**, allow your file manager/browser in Settings.
   - If **Google Play Protect** shows a warning (for sideloaded builds), tap **More details → Install anyway**.
3. Open **Abucay Guardian**, sign in with your account, and grant **Always Location** and **Notifications** permissions.
