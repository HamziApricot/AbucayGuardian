# Abucay Guardian v3.0.1 — Release Notes

**Release Date:** 2026-11-29  
**Tag:** `v3.0.1`  
**Android Package:** `com.abucay.guardian` (`versionCode: 7`, `versionName: 3.0.1`)

---

## ✨ What's New in v3.0.1

### 1. Offline-to-Online Activity Notification Catch-Up
- **Queued Activity Push Delivery:** Place arrivals, departures (Home, School, Work, Saved Places), **Walking**, and **Transportation** alerts triggered while offline are queued locally (`@abucay_activity_offline_queue_v1`) and automatically flushed with original recorded timestamps as soon as your phone reconnects to mobile data or Wi-Fi (both in-app and in the background task).
- **Reconnect Catch-Up for Family Members:** When your device comes back online after being offline, the app compares pre-offline cached member positions with live coordinates and pushes missed family arrival/departure and movement notifications right away.

---

## 🐛 Bug Fixes
- **Home & Saved Places Persist Across Reinstalls:** Saved Home coordinates, custom radius, address, and Saved Places (`School`, `Work`, etc.) are awaited into Supabase Auth `user_metadata` and automatically restored upon reinstalling and signing back in—even before running optional table column updates.
- **Resolved SOS Alerts Stay Cleared Across Reinstalls:** Fixed an issue where tapping **"Yes, I'm Safe & Okay"** did not persist across app reinstalls due to a missing `UPDATE` RLS policy on `public.sos_events`. Now records `sos_resolved_at_ms` in cloud `user_metadata`, inserts a terminal `resolved` record when `UPDATE` is blocked, and includes the missing `UPDATE` policy in `supabase/schema.sql`.

---

## 📲 Installation & Setup (Android APK)

1. Download `app-release.apk` (`v3.0.1`, `versionCode 7`) from this Git release.
2. Open the APK on your Android device:
   - If prompted **"Install unknown apps"**, allow your file manager/browser in Settings.
   - If **Google Play Protect** shows a warning (for sideloaded builds), tap **More details → Install anyway** (or temporarily pause Play Protect scanning under **Play Store → Profile → Play Protect → Settings**).
3. Open **Abucay Guardian**, sign in with your account (saved Home & Places restore automatically; new/unset accounts are guided to set Home), and allow **Always Location** and **Notifications**.
