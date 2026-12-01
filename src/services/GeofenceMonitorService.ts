import * as Location from 'expo-location';
import { supabase } from '../lib/supabase';
import { getAllCircleHomes, normalizeZoneRadius } from './HomeService';
import { getAllCirclePlaces } from './PlaceService';
import { evaluateOwnActivityAndNotify, flushPendingActivityQueue } from './ActivityTelemetryService';

export const CIRCLE_GEOFENCE_TASK = 'ABUCAY_CIRCLE_GEOFENCE_TASK';

// Register headless geofence task only if native ExpoTaskManager is available
try {
  const { requireOptionalNativeModule } = require('expo');
  const mod = requireOptionalNativeModule?.('ExpoTaskManager');
  if (mod) {
    const TaskManager = require('expo-task-manager');
    if (!TaskManager.isTaskDefined(CIRCLE_GEOFENCE_TASK)) {
      TaskManager.defineTask(CIRCLE_GEOFENCE_TASK, async ({ data, error }: any) => {
        if (error || !data?.region) return;
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const userId = sessionData?.session?.user?.id;
          if (!userId) return;

          const loc = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.High,
          }).catch(() => null);

          const lat = loc?.coords?.latitude ?? data.region.latitude;
          const lng = loc?.coords?.longitude ?? data.region.longitude;

          await evaluateOwnActivityAndNotify({
            userId,
            lat,
            lng,
            speedMs: loc?.coords?.speed ?? 0,
            accuracyM: loc?.coords?.accuracy ?? 15,
          });
          await flushPendingActivityQueue(userId);
        } catch {}
      });
    }
  }
} catch {}

/**
 * Syncs OS-level geofences for all Circle Homes & Places so Android/iOS wakes
 * the app via CIRCLE_GEOFENCE_TASK even when the user swiped the app closed.
 */
export async function syncCircleGeofences(userId: string): Promise<void> {
  if (!userId) return;
  try {
    const fg = await Location.getForegroundPermissionsAsync();
    const bg = await Location.getBackgroundPermissionsAsync();
    if (fg.status !== 'granted' || bg.status !== 'granted') return;

    // Verify native module is available before calling geofencing APIs
    const { requireOptionalNativeModule } = require('expo');
    const mod = requireOptionalNativeModule?.('ExpoTaskManager');
    if (!mod) return;

    const [homes, places] = await Promise.all([
      getAllCircleHomes(userId).catch(() => []),
      getAllCirclePlaces(userId).catch(() => []),
    ]);

    const regions: Location.LocationRegion[] = [];
    for (const h of homes) {
      regions.push({
        identifier: `home:${h.userId}`,
        latitude: h.latitude,
        longitude: h.longitude,
        radius: normalizeZoneRadius(h.radiusMeters, 85),
        notifyOnEnter: true,
        notifyOnExit: true,
      });
    }
    for (const p of places) {
      if (p.category === 'home' && p.userId === userId) continue;
      regions.push({
        identifier: p.id,
        latitude: p.latitude,
        longitude: p.longitude,
        radius: normalizeZoneRadius(p.radiusMeters, 85),
        notifyOnEnter: true,
        notifyOnExit: true,
      });
    }

    if (regions.length === 0) return;
    // Android supports up to 100 geofences; iOS supports up to 20
    await Location.startGeofencingAsync(CIRCLE_GEOFENCE_TASK, regions.slice(0, 20));
  } catch (e) {
    console.warn('[GeofenceMonitor] Sync warning:', e);
  }
}
