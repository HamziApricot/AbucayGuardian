import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../lib/supabase';
import { getDeviceBatteryLevel, getDevicePowerState } from './batteryService';
import { reportLocationToCrashDetector } from './CrashDetectionService';
import { evaluateOwnActivityAndNotify, flushPendingActivityQueue, getOwnActiveDwellState } from './ActivityTelemetryService';
import { recordLocationUpdateInterval } from './LocationUpdateResearchService';

export const BACKGROUND_LOCATION_TASK = 'ABUCAY_BACKGROUND_LOCATION_TASK';
const USER_ID_KEY = 'ABUCAY_BACKGROUND_USER_ID';

/**
 * Safely probes whether ExpoTaskManager native module is actually compiled and linked
 * into the current binary. Avoids any eager imports or calls to `expo-task-manager`
 * when running in standard Expo Go or un-rebuilt development clients.
 */
export function isTaskManagerAvailable(): boolean {
  try {
    if (typeof requireOptionalNativeModule === 'function') {
      const mod = requireOptionalNativeModule('ExpoTaskManager');
      return mod !== null && mod !== undefined;
    }
    return false;
  } catch {
    return false;
  }
}

// Register headless background task only if native ExpoTaskManager exists in the binary
try {
  if (isTaskManagerAvailable()) {
    const TaskManager = require('expo-task-manager');
    TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }: any) => {
      if (error) {
        console.warn('[BackgroundLocationTask] Task error:', error);
        return;
      }

      if (data) {
        const { locations } = data as { locations: Location.LocationObject[] };
        if (locations && locations.length > 0) {
          const latest = locations[locations.length - 1];
          const { latitude, longitude } = latest.coords;
          const accuracy = Math.round(latest.coords.accuracy ?? 5);
          const speed = Math.max(0, latest.coords.speed ?? 0);
          const heading = latest.coords.heading ?? null;
          const nowIso = new Date().toISOString();

          reportLocationToCrashDetector(latitude, longitude, speed);

          try {
            const userId = await AsyncStorage.getItem(USER_ID_KEY);
            if (userId) {
              await evaluateOwnActivityAndNotify({
                userId,
                lat: latitude,
                lng: longitude,
                speedMs: speed,
                accuracyM: accuracy,
              }).catch(() => {});
              flushPendingActivityQueue(userId).catch(() => {});

              const ownDwell = await getOwnActiveDwellState(userId).catch(() => null);
              const dwellPayload = ownDwell
                ? {
                    dwell_place_id: ownDwell.placeId,
                    dwell_place_label: ownDwell.label,
                    dwell_category: ownDwell.category,
                    dwell_arrived_at: new Date(ownDwell.arrivedAtMs).toISOString(),
                  }
                : {};

              const powerInfo = await getDevicePowerState().catch(() => null);
              const battery = powerInfo?.level ?? (await getDeviceBatteryLevel().catch(() => null));
              const isCharging = powerInfo?.isCharging ?? false;
              const lowPowerMode = powerInfo?.lowPowerMode ?? false;

              const intervalStartMs = Date.now();
              // 1. Sync user's real-time position & dwell state to Supabase tracker table
              const { error: trackerErr } = await supabase.from('tracker').upsert({
                user_id: userId,
                lat: latitude,
                lng: longitude,
                accuracy,
                speed,
                battery,
                heading,
                is_charging: isCharging,
                low_power_mode: lowPowerMode,
                updated_at: nowIso,
                ...dwellPayload,
              }, { onConflict: 'user_id' });

              if (!trackerErr) {
                const intervalEndMs = Date.now();
                recordLocationUpdateInterval({
                  userId,
                  source: 'background_task',
                  startTimestampMs: intervalStartMs,
                  endTimestampMs: intervalEndMs,
                  newUpdatedAtIso: nowIso,
                  lat: latitude,
                  lng: longitude,
                  accuracy,
                  speed,
                }).catch(() => {});
              }

              // 2. Update users table with latest coordinates
              await supabase.from('users').update({
                lat: latitude,
                lng: longitude,
                updated_at: nowIso,
              }).eq('id', userId);

              // 3. Record breadcrumb trail into location_history
              try {
                await supabase.from('location_history').insert({
                  user_id: userId,
                  lat: latitude,
                  lng: longitude,
                  accuracy,
                  speed,
                  battery,
                  captured_at: nowIso,
                });
              } catch {}

              // 4. Peer-to-peer real-time broadcast so active family devices update instantly
              await supabase.channel('family-broadcast').send({
                type: 'broadcast',
                event: 'location_update',
                payload: {
                  user_id: userId,
                  lat: latitude,
                  lng: longitude,
                  accuracy,
                  speed,
                  battery,
                  is_charging: isCharging,
                  low_power_mode: lowPowerMode,
                  heading,
                  updated_at: nowIso,
                  ...dwellPayload,
                },
              }).catch(() => {});

              // 5. BACKGROUND FETCH: Fetch latest locations of all family members and cache locally!
              // This guarantees the device always knows where family members are, even while closed/minimized!
              try {
                const { data: familyMembers } = await supabase
                  .from('family_members')
                  .select('*, member:users!member_user_id(id, name, phone, avatar_url, lat, lng, updated_at)')
                  .eq('user_id', userId);

                let allMembers: any[] = (familyMembers as any[]) || [];
                try {
                  const { data: reverseMembers } = await supabase
                    .from('family_members')
                    .select('*, member:users!user_id(id, name, phone, avatar_url, lat, lng, updated_at)')
                    .eq('member_user_id', userId);
                  if (reverseMembers && reverseMembers.length > 0) {
                    reverseMembers.forEach((rm: any) => {
                      const exists = allMembers.some((m: any) => m.member_user_id === rm.user_id || m.user_id === rm.user_id);
                      if (!exists) {
                        allMembers.push({
                          ...rm,
                          member_user_id: rm.user_id,
                          name: rm.member?.name || rm.name,
                          phone: rm.member?.phone || rm.phone,
                          avatar_url: rm.member?.avatar_url || rm.avatar_url,
                        });
                      }
                    });
                  }
                } catch {}

                if (allMembers && allMembers.length > 0) {
                  const memberUserIds = allMembers.map((m: any) => m.member_user_id).filter(Boolean);
                  if (memberUserIds.length > 0) {
                    const { data: trackerRows, error: trackerErr } = await supabase
                      .from('tracker')
                      .select('*')
                      .in('user_id', memberUserIds);

                    let prevCached: any[] = [];
                    try {
                      const prevRaw = await AsyncStorage.getItem('@abucay_cached_family_members');
                      if (prevRaw) prevCached = JSON.parse(prevRaw) || [];
                    } catch {}

                    if (!trackerErr || prevCached.length === 0) {
                      const merged = allMembers.map((m: any) => {
                        const loc = trackerRows?.find((t: any) => t.user_id === m.member_user_id);
                        const userFallback = m.member;
                        const old = prevCached.find(
                          (c: any) => (m.member_user_id && c.member_user_id === m.member_user_id) || c.id === m.id
                        );
                        const rawBattery = loc?.battery ?? m.battery ?? old?.battery ?? null;
                        const normalizedBattery = rawBattery != null && rawBattery >= 0 ? (rawBattery > 1 ? rawBattery / 100 : rawBattery) : null;

                        return {
                          ...m,
                          name: m.member?.name || m.name || old?.name,
                          phone: m.member?.phone || m.phone || old?.phone,
                          lat: loc?.lat ?? userFallback?.lat ?? m.lat ?? old?.lat,
                          lng: loc?.lng ?? userFallback?.lng ?? m.lng ?? old?.lng,
                          accuracy: loc?.accuracy ?? old?.accuracy ?? 5,
                          speed: loc?.speed ?? old?.speed ?? 0,
                          battery: normalizedBattery,
                          heading: loc?.heading ?? old?.heading ?? null,
                          updated_at: loc?.updated_at || userFallback?.updated_at || m.updated_at || old?.updated_at,
                          avatar_url: m.member?.avatar_url || m.avatar_url || old?.avatar_url,
                        };
                      });

                      await AsyncStorage.setItem('@abucay_cached_family_members', JSON.stringify(merged));
                      console.log(`[BackgroundLocationTask] Background-cached ${merged.length} family locations`);
                    }
                  }
                }
              } catch (fErr) {
                console.warn('[BackgroundLocationTask] Background fetch family error:', fErr);
              }

              console.log('[BackgroundLocationTask] Synced background GPS point:', latitude, longitude);
            }
          } catch (e) {
            console.warn('[BackgroundLocationTask] Sync to Supabase failed:', e);
          }
        }
      }
    });
    console.log('[BackgroundLocationTask] Native background task registered');
  } else {
    console.log('[BackgroundLocationTask] ExpoTaskManager native module not linked in current runtime. Falling back to active foreground geolocation.');
  }
} catch (e) {
  console.warn('[BackgroundLocationTask] Task registration failed:', e);
}

/**
 * Starts continuous background location tracking with an Android Foreground Service notification
 * and iOS background location indicator, keeping the app alive even when backgrounded or locked.
 * If the current binary does not have native TaskManager linked, safely degrades without crashing.
 */
export async function startBackgroundLocationTracking(userId: string): Promise<boolean> {
  try {
    if (!userId) return false;

    // Save userId for the headless background task executor
    await AsyncStorage.setItem(USER_ID_KEY, userId);

    if (!isTaskManagerAvailable()) {
      console.log('[BackgroundLocation] Native ExpoTaskManager not present in this client build. Background location requires a development build (npx expo run:android). Standard live tracking remains active.');
      return false;
    }

    // 1. Request foreground permission
    const { status: fgStatus } = await Location.requestForegroundPermissionsAsync();
    if (fgStatus !== 'granted') {
      console.warn('[BackgroundLocation] Foreground permission denied');
      return false;
    }

    // 2. Request background permission
    const { status: bgStatus } = await Location.requestBackgroundPermissionsAsync();
    if (bgStatus !== 'granted') {
      console.warn('[BackgroundLocation] Background permission not granted');
    }

    // 3. Clean up any previous task instance so an orphan foreground notification never lingers
    const hasStarted = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    if (hasStarted) {
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
      console.log('[BackgroundLocation] Stopped previous task instance');
    }

    // 4. Start continuous location updates with Foreground Service on Android & indicator on iOS
    // Ensures OS never throttles or terminates background tracking when minimized or closed
    await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: 8000, // sample every 8s
      distanceInterval: 5, // or every 5 meters moved
      deferredUpdatesInterval: 8000,
      showsBackgroundLocationIndicator: true, // iOS active blue bar
      pausesUpdatesAutomatically: false,
      foregroundService: Platform.OS === 'android' ? {
        notificationTitle: '🛡️ Abucay Guardian • Live Protection Active',
        notificationBody: 'Sharing your real-time safety location with your family circle.',
        notificationColor: '#E63946',
      } : undefined,
    });

    console.log('[BackgroundLocation] Background tracking active with Foreground Service');
    return true;
  } catch (error) {
    console.warn('[BackgroundLocation] Failed to start background location:', error);
    return false;
  }
}

/**
 * Stops the background location tracking task and dismisses any lingering Android foreground service notification.
 */
export async function stopBackgroundLocationTracking(): Promise<void> {
  try {
    const hasStarted = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => false);
    if (hasStarted) {
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => {});
      console.log('[BackgroundLocation] Background tracking stopped');
    } else {
      // Force stop in case native service is lingering from a previous session
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => {});
    }
  } catch (e) {
    // Non-blocking cleanup
  }
}
