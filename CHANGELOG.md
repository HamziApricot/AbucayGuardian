# Changelog

All notable changes to **Abucay Guardian** are documented in this file.

## [4.0.0] - 2026-11-30

### Added
- **Offline Survival Tools Screen (`SurvivalToolsScreen.tsx`, `SurvivalToolsModule.kt`, `EmergencyAudioPackage.kt`, `AppNavigator.tsx`, `HomeScreen.tsx`)**:
  - **Automated Morse Code & Strobe Flashlight**: Broadcasts standard `··· --- ···` (SOS) or Rapid Strobe via the rear LED flash (`CameraManager.setTorchMode`), paired with an optional full-screen high-contrast alternating red/white emergency flash overlay.
  - **High-Frequency Acoustic Rescue Whistle (3,000–4,000 Hz)**: Native Android `AudioTrack` PCM synthesizer (`3,200 Hz`, `3,500 Hz`, `3,800 Hz`, and `Dual Warble 3.4k + 3.8k Hz`) with automatic max-volume boost and restore.
  - **Offline Compass & Barometric Altimeter**: Uses `Magnetometer` (plus `Location.watchHeadingAsync` when available) for true/magnetic heading and `Barometer` for pressure (`hPa`), estimated ASL altitude, and a **Set Zero (Ground)** relative elevation tracker for flash floods and storm surges.
- **Manual Reload & Pull-to-Refresh (`FamilyTrackerScreen.tsx`, `FamilyMembersScreen.tsx`)**:
  - Added a top-left **Reload** chip and bottom **Reload Family Members** button on the Family Tracker, plus header **Reload** button, pull-to-refresh, and live green lightning charging chips on Family Members.
- **Version Bump (`app.json`, `package.json`, `package-lock.json`, `android/app/build.gradle`, `AppUpdateService.ts`, `ProfileScreen.tsx`)**:
  - Updated app version to `4.0.0` and Android `versionCode` to `9`.

### Fixed
- **Force-Stop Dwell Recovery & Departure Hysteresis (`HomeService.ts`, `ActivityTelemetryService.ts`, `FamilyTrackerScreen.tsx`)**:
  - Added `restoreOwnDwellFromServer()` on cold start before the first location upsert, required `5` consecutive outside fixes over `>= 25s` (ignoring fixes `> 35m`) before clearing Home/Place dwell, gated `homesLoaded` on `familyLoaded`, and removed the `|| homes[0]` fallback.
- **Online/Active Status Sync Across Screens (`FamilyMembersScreen.tsx`, `FamilyTrackerScreen.tsx`)**:
  - Kept the shared `'family-broadcast'` Realtime channel alive on `FamilyMembersScreen` unmount, refreshed `FamilyTrackerScreen` on tab focus with `focusUserId` auto-focus, retained freshest `livePeerTimestampRef` timestamps, and aligned `hasLocation` / `NetInfo` checks.
- **Android R8 Release Build (`SurvivalToolsModule.kt`, `package.json`)**:
  - Replaced unused `expo-av` with native `AudioTrack` synthesis so `minifyReleaseWithR8` compiles cleanly.

---

## [3.5.0] - 2026-11-29

### Added
- **Shared Circle Places & Real-Time Arrival/Departure Popups (`PlaceService.ts`, `ActivityTelemetryService.ts`, `FamilyTrackerScreen.tsx`, `schema.sql`)**:
  - Added `getAllCirclePlaces` and `public.family_places` Supabase table so School, Work, Clinic/Hospital, Church/Hub, and Custom Places added by any member appear on all family members' maps and trigger arrival/departure tracking across the Circle.
  - Added floating in-map Place Alert popup banners (`placeAlertBanner`) with category icon, **Locate** action, smooth slide/fade/scale enter & exit animations, and local/remote push notifications (including peer departure catch-up via `recentLeftMap`).
- **Multi-Signal Movement Detection & Continuous 60fps Avatar Gliding (`ActivityTelemetryService.ts`, `smoothLocation.ts`, `FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`)**:
  - Added `resolveFusedMovement` fusing hardware Doppler speed, accuracy-compensated sliding-window GPS displacement (`14s` window), and a `30s` grace hold across brief traffic stops.
  - Created `useAdaptiveMemberCoordinates` in `src/utils/smoothLocation.ts` for continuous cadence-matched avatar gliding and stationary jitter suppression without bitmap re-rasterization on every coordinate tick.
- **Draggable 3-Mode Member Sheet (`FamilyTrackerScreen.tsx`, `FamilyActionSheet.tsx`)**:
  - Replaced binary collapse with a pixel-driven `PanResponder` 3-mode sheet (`expanded` / `peek` / `collapsed`) that opens to a compact `"Ask 'Are You Safe?'"` peek height on member selection and expands smoothly on drag/tap.
- **Arrival Clock Time & Extended Compass Range (`tracking.ts`, `MarkerBitmapModule.kt`, `MarkerVisuals.tsx`, `FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`)**:
  - Replaced `"Stationary • XX%"` in expanded Place/Home callouts with `"Since: <time>"` (`formatSinceClockTime`) showing the exact arrival clock time.
  - Extended compass beam range (`184dp` canvas, `88dp` outer cone, `68dp` dart tip) so heading indicators remain clearly visible past the avatar marker.
- **Expanded Family Relationship Options & Card Layout (`FamilyMembersScreen.tsx`)**:
  - Added `Parent (Mom / Dad)`, `Spouse / Partner`, `Child (Son / Daughter)`, `Sibling (Brother / Sister)`, `Grandparent`, `Aunt / Uncle`, `Cousin`, `Relative`, `Guardian / Caregiver`, and `Household Member`, and moved card action buttons (`Locate`, `Call`, `Remove`) to a bottom row so full member names display without ellipsis.
- **Version Bump (`app.json`, `package.json`, `package-lock.json`, `android/app/build.gradle`, `AppUpdateService.ts`, `ProfileScreen.tsx`)**:
  - Updated app version to `3.5.0` and Android `versionCode` to `8`.

### Fixed
- **Dwell Timer Freeze & Restart Reset (`HomeService.ts`, `ActivityTelemetryService.ts`, `FamilyTrackerScreen.tsx`)**:
  - Serialized `AsyncStorage` dwell writes (`dwellSyncQueue`, `placeDwellSyncQueue`), preserved dwell entries before `homesLoaded` completes, ignored coarse fixes (`> 55m`), required 2 consecutive outside readings, switched initial GPS fix to `Location.Accuracy.High`, stabilized the 10s `homeNowTick` interval, and added `extraData` to `<FlatList>`.
  - Reconciled authoritative `dwell_arrived_at` timestamps across offline/online transitions so offline minutes add up seamlessly.
- **Map Callout Snap, Cold-Start Pin Sync & Zoom-Gated Pills (`FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`, `FamilyTrackerScreen.tsx`)**:
  - Synced native `MarkerBitmapModule` bitmaps into the active MapLibre style via `ensureIconInActiveStyle` + `1.2s` watchdog, enabled ground halos for all active members, and removed forward `beforeId` references.
  - Added zoom-gated status pill enter/exit animations (`>= 14.8` / `< 14.2`), bitmap-refreshed `MemberCalloutAnnotation` morphing (`expandAnim`), and smooth exit animations before unmounting top alert banners.
- **Charging & Power State Flicker (`FamilyTrackerScreen.tsx`, `schema.sql`)**:
  - Added `livePeerPowerRef`, 2-sample unplug debouncing (`stabilizeOwnPowerState`), tiered `tracker` upsert fallbacks (`is_charging`, `low_power_mode`), and `batteryPct !== null` offline callout guards.
- **Clean Offline Labels (`ActivityTelemetryService.ts`, `FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`, `FamilyActionSheet.tsx`, `FamilyTrackerScreen.tsx`)**:
  - Removed redundant `"Offline • timer running"`, `"Viewing (name) • Inactive (...)"`, and duplicate `"Offline • from ..."` secondary lines.

---

## [3.0.1] - 2026-11-29

### Added
- **Offline-to-Online Activity Notification Catch-Up (`ActivityTelemetryService.ts`, `EmergencyNotificationService.ts`, `BackgroundLocationTask.ts`, `App.tsx`, `FamilyTrackerScreen.tsx`)**:
  - Queues arrival, departure, walking, and transportation push notifications recorded while offline (`@abucay_activity_offline_queue_v1`) and automatically delivers them with original timestamps once connectivity returns.
  - Compares pre-offline cached member positions against freshly synced coordinates on reconnection (`notifyPeerActivitiesOnReconnect`) so missed family member arrivals, departures, walking, and transportation updates still trigger notifications and live map status pills when coming back online.
- **Version Bump (`app.json`, `package.json`, `package-lock.json`, `android/app/build.gradle`, `AppUpdateService.ts`, `ProfileScreen.tsx`)**:
  - Updated app version to `3.0.1` and Android `versionCode` to `7`.

### Fixed
- **Home & SOS Safe State Persistence Across Reinstalls (`HomeService.ts`, `AuthContext.tsx`, `PlaceService.ts`, `SilentSOSService.ts`, `FamilyTrackerScreen.tsx`, `schema.sql`)**:
  - Recovered saved **Home** (`home_lat`, `home_lng`, `home_radius_meters`, `home_address`) and **Saved Places** from Supabase Auth `user_metadata` across app reinstalls.
  - Added `UPDATE` RLS policy for `sos_events` in `schema.sql`, persisted `sos_resolved_at_ms` in cloud `user_metadata`, and added terminal `'resolved'` record resolution so confirmed **"Yes, I'm Safe & Okay"** checks never resurrect past SOS alerts after reinstalling.

---

## [3.0.0] - 2026-11-29

### Added
- **Customizable Zone Radius for Home, School & All Places (`ZoneRadiusSelector.tsx`, `HomeService.ts`, `PlaceService.ts`, `HomeSetupModal.tsx`, `AddPlaceModal.tsx`, `ActivityTelemetryService.ts`, `FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`)**:
  - Added a radius picker (`30m`–`1000m` with `50m`, `85m`, `150m`, `300m`, `500m` presets and `±25m` steppers) when configuring Home, School, Work, or any Saved Place, dynamically scaling both the map zone circle and arrival/departure geofence alerts.
- **Mandatory Home Setup for All Users (`HomeService.ts`, `HomeSetupModal.tsx`, `AppNavigator.tsx`)**:
  - Prompts every user (both newly registered and existing accounts) who has not yet configured a Home location to set one via **"This Is My Home"** (current GPS) or **"Search Address"** before continuing.
- **Place Arrival / Departure & Movement Speed Push Notifications + Avatar Status Icons (`ActivityTelemetryService.ts`, `EmergencyNotificationService.ts`, `BackgroundLocationTask.ts`, `MarkerBitmapModule.kt`, `FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`, `FamilyActionSheet.tsx`, `FamilyTrackerScreen.tsx`)**:
  - Sends live family push notifications (`family_activity_alerts_v1` non-alarm channel) and real-time broadcasts whenever a member arrives at or leaves **Home**, **School**, **Work**, or any saved place (`85m` / `135m` hysteresis), and when transitioning into **Walking** (`>= 2.5 km/h`) or **Transportation** (`>= 14 km/h`) with confirmation & anti-spam cooldowns.
  - Displays live status dialogues on the map and bottom sheet cards (`Arrived at ...`, `At ... for ...`, `Left ...`, `Walking • XX km/h`, `Transportation • XX km/h`) paired with crisp circular vector status badges directly on top-left of every avatar pin (`home`, `school`, `work`, `hospital`, `transport` car, `walking` figure, `left` door exit, `active` check, `offline`, and `sos`).
- **"Add" Places Menu & Map Pin Picker (`PlaceService.ts`, `AddPlaceModal.tsx`, `FamilyTrackerScreen.tsx`, `FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`, `MarkerBitmapModule.kt`)**:
  - Added an **Add** button with icon on the Family Tracker opening a Life360-style menu to add **School**, **Work**, **Home**, **Clinic / Hospital**, **Church / Hub**, or **Custom Place**.
  - Supports **Address Search** (Nominatim + Photon), **Current GPS**, and interactive **Locate on Map** crosshair pin dropping with live reverse-geocoded addresses and custom native `3x` category pins.
- **SOS "Are You Safe & Okay?" Check-In Dialogue (`SOSSafeCheckInModal.tsx`, `HomeScreen.tsx`, `FamilyTrackerScreen.tsx`, `SOSScreen.tsx`, `SilentSOSService.ts`)**:
  - Automatically shows a confirmation dialogue popup on **Home** and **Tracker** for the member whose SOS is currently active asking **"Are you safe & okay?"**.
  - Tapping **"Yes, I'm Safe & Okay"** marks the SOS resolved, removes the map's red SOS danger zones and **`IN DANGER`** labels across all family devices, clears the active danger banner/card highlights, and sends an All-Clear update.
- **Life360-Style Map Layer Picker (`MapLayerPickerModal.tsx`, `FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`)**:
  - Replaced the map theme toggle with a frosted **Layers** icon button opening a Life360-inspired **Map Type** menu with **Auto** (street zoomed out, full-opacity Google Satellite Hybrid when zoomed in), **Liberty** (3D vector streets), and **Satellite** (full `1.0` opacity aerial imagery down to `z=20` with seamless overzooming).
- **Member "At Home" Marker Icon & Dwell Dialogue (`MarkerBitmapModule.kt`, `HomeService.ts`, `FamilyMapNative3D.tsx`, `FamilyActionSheet.tsx`, `FamilyTrackerScreen.tsx`)**:
  - Added an indigo circular House badge on member avatar markers and an `"At home for (minutes/hours)"` Life360 dialogue bubble when a member is within their set Home zone (`85m` / `125m` hysteresis), synced with persisted arrival dwell timestamps.
- **First-Time Home Setup Prompt & Shared Family Homes (`HomeService.ts`, `HomeSetupModal.tsx`, `AppNavigator.tsx`, `FamilyTrackerScreen.tsx`, `ProfileScreen.tsx`, `MarkerBitmapModule.kt`, `schema.sql`)**:
  - Prompts users on first app entry to set their Home via **"This Is My Home"** (current GPS + reverse geocoded address) or **"Search Address"** (Nominatim + Photon geocoding search).
  - Syncs every family member's Home across all members in the circle via Supabase `users` + real-time broadcast cache, rendering native `3x` House pins + `75m` Home safe zones with tap-to-navigate directions for every member's Home.

### Changed & Improved
- **Smooth Map-Locked Native Avatar Markers & Compass Beams (`FamilyMapNative3D.tsx`, `MarkerBitmapModule.kt`, `EmergencyAudioPackage.kt`)**:
  - Replaced `ViewAnnotation`-based avatar pins with MapLibre OpenGL `SymbolLayer` sprites (`family-compass-layer` and `family-pins-layer`) rendered natively at `3x` (`480 dpi`), keeping markers and compass cones locked 1:1 to the map during pan, zoom, tilt, and rotation with `420ms` eased coordinate gliding (`useSmoothMemberCoordinates`).
  - Added direct native bitmap injection into MapLibre's active `Style` (`Style.addImage` + `syncCachedIcons` on `onDidFinishLoadingStyle`), ensuring all family member avatars load and appear immediately on initial map open without needing to tap a member first.
- **Wide Fixed-Scale SOS Danger Area Circles (`FamilyMapNative3D.tsx`)**:
  - Added geodesic fixed-meter red SOS danger zones (`120m` outer zone and `45m` inner core via `createGeodesicCirclePolygon` and `sos-danger-areas` fill/stroke layers) anchored in real-world map meters rather than scaling with marker icons.
- **Default Compact Pin Pointer (`MarkerBitmapModule.kt`, `FamilyMapNative3D.tsx`)**:
  - Adjusted the bottom teardrop pointer height to a balanced `11dp` (`91dp` pin height with battery pill / `77dp` without) and aligned `MemberCalloutAnnotation` vertical offsets (`-86` / `-72`).
- **Version Bump (`app.json`, `package.json`, `package-lock.json`, `android/app/build.gradle`, `AppUpdateService.ts`, `ProfileScreen.tsx`)**:
  - Updated app version to `3.0.0` and Android `versionCode` to `6`.

### Fixed
- **Home & SOS Safe State Persistence Across Reinstalls (`HomeService.ts`, `AuthContext.tsx`, `PlaceService.ts`, `SilentSOSService.ts`, `FamilyTrackerScreen.tsx`, `schema.sql`)**:
  - Recovered saved **Home** (`home_lat`, `home_lng`, `home_radius_meters`, `home_address`) and **Saved Places** reliably from Supabase Auth `user_metadata` on fresh reinstalls even if optional columns were not yet added to `public.users`.
  - Fixed `sos_events` resolution getting ignored by RLS (`UPDATE` policy missing on live `sos_events`): added the `UPDATE` policy to `schema.sql`, persisted `sos_resolved_at_ms` in cloud `user_metadata`, and inserted a fallback `'resolved'` row + latest-per-user filtering so clicking **"Yes, I'm Safe & Okay"** permanently clears past SOS alerts across reinstalls and family devices.
- **Offline Family Members Disappearing After ~1 Minute (`FamilyTrackerScreen.tsx`, `HomeService.ts`)**:
  - Prevented failed/timed-out Supabase `family_members`, `tracker`, and `users` offline responses (`{ data: null, error }`) from wiping cached `@abucay_cached_family_members` and peer Home locations during periodic 15s polls; preserved last known GPS coordinates and telemetry indefinitely offline.
- **Avatar Markers Hidden Behind School / Police / Place Pins (`FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`)**:
  - Anchored safety POI layers (`beforeId="family-homes-layer"`), Home/Saved Place layers (`beforeId="family-compass-layer"`), and Compass beams (`beforeId="family-pins-layer"`) strictly beneath `family-pins-layer` (`symbol-z-order: 'source'`, Expo `zIndex >= 300`) so member avatar markers always render on top of School, Work, Police, Hospital, and Home pins.
- **Map Tracker Open Crash (`DownloadMapImageTask` `AsyncTask #2` NPE)**:
  - Bypassed MapLibre's `<Images>` / Fresco `AsyncTask` loader (`DownloadMapImageTask.doInBackground`) for member pins and compass beams by injecting bitmaps directly via `Style.addImage`, eliminating `NullPointerException: println needs a message`.
- **MapLibre v11 Prop & Annotation Crashes (`FamilyMapNative3D.tsx`)**:
  - Updated `GeoJSONSource` `hitbox` to v11 `ViewPadding` (`{ top, right, bottom, left }`) to fix `NoSuchKeyException: left`, handled `event.nativeEvent.features` with `stopPropagation()`, and moved all React hooks above early returns.
  - Initialized `internalSelectedId` to `null` so all family members show on first open, kept `MemberCalloutAnnotation` text-only, and deferred `ViewAnnotation.refresh()` until `styleLoadedTick > 0` and positive `onLayout` bounds.
- **Avatar Fetch Cancellation & Bitmap Concurrency (`FamilyMapNative3D.tsx`, `MarkerBitmapModule.kt`)**:
  - Separated `committedPinSigRef` and `inFlightPinSigRef` so live GPS updates no longer orphan in-flight avatar downloads, and added concurrent initials fallbacks.
  - Added per-key locking (`lockFor`), atomic PNG temp-file writes (`writeBitmapAtomically`), `ReadableType` map checks, zero-dimension bitmap guards before `BitmapShader`, and `data:` / `file://` / `content://` avatar URI support.

---

## [2.0.0] - 2026-11-28

### Added
- **Car Crash Detection (`CrashDetectionService.kt`, `CrashDetectionModule.kt`, `CrashDetectionService.ts`, `CrashCheckInModal.tsx`, `CrashDetectionSettingsModal.tsx`)**:
  - Added multi-sensor crash detection pipeline modeled on GPS speed gating (`≥ 40 km/h` / `25 mph` within 5s prior to impact), linear acceleration G-force (`≥ 4.0G`) + gyroscope rotational dynamics (`≥ 2.2 rad/s`), post-impact stationary verification, battery/power saver protection (`> 10%`), and an audible 30-second *"Are You Okay?"* check-in countdown that auto-escalates to family SOS + Push + Batch SMS if unanswered.
  - Added Car Crash Detection settings & live device readiness checklist (`Always` location, Physical Activity, battery/power status, hardware accel/gyro, network signal) plus a safe **"Test Crash Check-In Alert"** button under **Profile → Car Crash Detection**.
- **In-App Auto-Updater & Installer (`AppUpdaterModule.kt`, `AppUpdateService.ts`, `UpdatePromptModal.tsx`, `App.tsx`, `ProfileScreen.tsx`)**:
  - Automatically checks GitHub Releases (`releases/latest`) on startup and adds a manual **App Updates** check row in `ProfileScreen`.
  - Displays an update modal with version comparison, APK size, release notes preview, live download progress bar, automatic redirect/stream download into cached storage, *"Install unknown apps"* permission handling with auto-resume on return, and direct system APK installer launch via `FileProvider`.
- **`"SOS sent"` Toast Confirmation (`SilentSOSService.ts`, `App.tsx`, `SOSScreen.tsx`)**:
  - Added an `"SOS sent"` toast dialogue after SOS dispatch completes—shown in-app via `CustomToast` when active (`onSilentSOSSent` in `GlobalEmergencyWatcher` and `triggerSOS` on `SOSScreen`), and via Android `ToastAndroid` when Silent SOS triggers in the background or while minimized.

### Changed & Improved
- **Premium Avatar Map Markers & 3D Compass Indicator (`MarkerVisuals.tsx`, `FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`)**:
  - Upgraded the compass indicator (`HeadingBeamSvg` `136×136`) with a dual-layer radial FOV cone (wide outer peripheral beam + focused center ray), precision hairline orbit ring, and white-rimmed beveled 3D directional dart strictly outside the avatar bezel.
  - Upgraded profile markers (`AvatarPinHub`) to a triple-ring porcelain bezel (`56×56`), accent ring, crisp inner white portrait mat, translucent selection halo, elevated red SOS pulse beacon (`sosPulseRing`), top-right status/SOS alert badges, live battery capsule, and teardrop ground-anchored pointer (`PinPointerTipSvg`).
- **Updated Silent SOS Volume Sequence (`CovertSOSPreferences.kt`, `CovertSOSService.kt`, `MainActivity.kt`, `CovertVolumeAccessibilityService.kt`, `strings.xml`, `useCovertVolume.ts`, `DisguisedCalculator.tsx`, `PermissionsOnboardingScreen.tsx`)**:
  - Changed the covert hardware volume trigger sequence to **`UP → DOWN → UP → DOWN → UP → DOWN`** (6 alternating presses within a 5.0-second window).
- **Version Bump (`app.json`, `package.json`, `package-lock.json`, `android/app/build.gradle`)**:
  - Updated app version to `2.0.0` and Android `versionCode` to `4`.

### Fixed & Removed
- **Removed Shake-to-SOS Trigger (`useCovertShake.ts` removed, `App.tsx`, `SilentSOSService.ts`, `CovertSOSService.kt`, `CovertSOSPreferences.kt`, `CovertSOSModule.kt`, `CovertSOSDispatcher.kt`, `AndroidManifest.xml`, `DisguisedCalculator.tsx`, `ProfileScreen.tsx`)**:
  - Removed 3-spike accelerometer shake detection, settings toggles, and background accelerometer/WakeLock overhead to eliminate accidental SOS alerts caused by everyday phone movement or shaking.
- **Background Volume Broadcast Debouncing (`CovertSOSService.kt`)**:
  - Scoped `VOLUME_EVENT_DEBOUNCE_MS` by key direction (`keyCode == lastVolumeBroadcastKeyCode`) so simultaneous system stream updates remain deduplicated without dropping rapid alternating `UP`/`DOWN` presses.
- **Duplicate Update Row Cleanup (`ProfileScreen.tsx`)**:
  - Cleaned up `ProfileScreen` layout and synced `System Version` display dynamically with `getCurrentAppVersion()`.

---

## [1.0.1] - 2026-11-27

### Added
- **Native Emergency Overlay Popup (`EmergencyPopupManager.kt`)**: Added native Android overlay popup handling (`launchEmergencyPopupOverlay`, `dismissEmergencyPopupOverlay`, `consumePendingEmergencyAlert`) and background/minimized SOS alert synchronization in `App.tsx`, `index.js`, `MainActivity.kt`, and `EmergencyNotificationService.ts` so incoming SOS alerts surface reliably even when the app is minimized or launched from the background.
- **Shared Map Marker Visuals (`MarkerVisuals.tsx`)**: Added reusable `HeadingBeamSvg` (`108×108` radial-gradient FOV sector + white-outlined directional chevron) and `PinPointerTipSvg` components.
- **Native Permission Verification (`EmergencyAudioService.ts`, `PermissionsOnboardingScreen.tsx`)**: Added direct Android checks (`isOverlayPermissionGranted`, `isBatteryOptimizationIgnored`) during permissions onboarding.

### Changed & Improved
- **Emergency SOS Map Markers & Heading Indicators (`FamilyMapNative3D.tsx`, `FamilyMapExpo.tsx`)**:
  - Centered the directional heading cone and chevron around the avatar hub (`avatarAnchor`) strictly outside the `52×52` double-ring profile halo (`avatarFrame` + `avatarColorRing`) so indicators no longer overlap faces in profile photos.
  - Added a pulsing red emergency beacon (`sosPulseRing`) and top-right SOS alert badge (`sosMarkerBadge`) for members with an active SOS state.
  - Moved the live online status dot (`statusDot`) to the top-right corner of the avatar ring and stacked the live battery percentage pill cleanly above the bottom pin pointer tip (`bottomPinStack`) to eliminate overlap.
- **Faster 1-on-1 Batch Emergency SMS (`DirectSMSModule.kt`, `EmergencySMSService.ts`, `supabase/functions/send-emergency-sms/index.ts`)**:
  - Updated native SMS dispatch to deduplicate recipients and send individual 1-on-1 SMS messages asynchronously on a background executor (`smsExecutor`) instead of creating group MMS threads.
  - Updated the `send-emergency-sms` Supabase Edge Function to process recipient requests in parallel batches (`Promise.allSettled`).
- **Full-Screen Splash Screen Flow (`App.tsx`, `app.json`, `styles.xml`, `ic_launcher_background.xml`)**:
  - Integrated `expo-splash-screen` (`preventAutoHideAsync`) with image `onLoad` synchronization and updated native `splashscreen_icon.png` assets so startup transitions smoothly without clipped logos or blank cloud frames.
- **Version Sync (`app.json`, `package.json`, `android/app/build.gradle`)**:
  - Aligned app version to `1.0.1` and Android `versionCode` to `2` (`build.gradle` & `app.json`).

### Fixed
- **Silent SOS Sender Name Resolution (`AuthContext.tsx`, `SilentSOSService.ts`, `EmergencyNotificationService.ts`, `FamilyTrackerScreen.tsx`)**: Resolved actual member names (falling back to matched family location/profile metadata) instead of displaying generic `"Family Member"` labels on silent SOS alerts and incoming distress toasts.

---

## [1.0.0] - Initial Baseline (`v1.0.0`)
- Real-time 3D/Expo family location tracking, covert SOS triggers, background location tracking, direct emergency SMS, and NDRRMC-style emergency alert workflows.
