import { NativeModules, Platform, DeviceEventEmitter, AppState, ToastAndroid } from 'react-native';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../lib/supabase';
import { getDeviceBatteryLevel } from './batteryService';
import { sendEmergencyPushNotification } from './EmergencyNotificationService';
import { sendEmergencySMSToFamily } from './EmergencySMSService';
import {
  queueSOSEvent,
  getSOSQueue,
  removeQueuedSOSEventsForUser,
  getLastKnownLocation,
  saveLastKnownLocation,
} from '../utils/cache';

export type CovertTriggerSource = 'calculator' | 'weather' | 'volume' | 'crash' | 'manual';

export interface CovertSettings {
  secretPin: string;
  volumePatternEnabled: boolean;
  weatherTapEnabled: boolean;
}

export interface ActiveSilentSOSStatus {
  active: boolean;
  source: CovertTriggerSource;
  triggeredAt: string;
  lat: number;
  lng: number;
}

export interface TriggerSilentSOSOptions {
  waitForRefinement?: boolean;
  crashTelemetry?: {
    lat?: number;
    lng?: number;
    speedKmh?: number;
    gForce?: number;
  };
}

export const DEFAULT_COVERT_SETTINGS: CovertSettings = {
  secretPin: '911911',
  volumePatternEnabled: true,
  weatherTapEnabled: true,
};

const STORAGE_KEY_SETTINGS = '@abucay_covert_sos_settings';
const STORAGE_KEY_ACTIVE_SOS = '@abucay_active_silent_sos_status';
const STORAGE_KEY_LAST_RESOLVED_AT = '@abucay_own_sos_last_resolved_at';
const CACHED_PROFILE_KEY = '@abucay_cached_user_profile';
const CACHED_FAMILY_KEY = '@abucay_cached_family_members';
const BACKGROUND_USER_ID_KEY = 'ABUCAY_BACKGROUND_USER_ID';
const OWN_SOS_CHANGED_EVENT = 'onOwnSOSChanged';
const ACTIVE_SOS_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const COOLDOWN_MS = 10_000; // 10-second cooldown lock to prevent accidental double-firing

let isDispatching = false;
let lastTriggerTime = 0;

const GENERIC_NAMES = new Set(['family member', 'a family member', 'family circle', 'citizen guardian', 'unknown']);

function pickRealName(...candidates: Array<string | null | undefined>): string | null {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const trimmed = c.trim();
      if (trimmed.length > 0 && !GENERIC_NAMES.has(trimmed.toLowerCase())) {
        return trimmed;
      }
    }
  }
  return null;
}

async function resolveSenderIdentity(
  user: any,
  cachedProfile: { id?: string; name?: string; phone?: string; avatar_url?: string } | null
): Promise<{ senderName: string; senderPhone?: string; senderAvatar: string | null }> {
  const profileRes = await withTimeout(
    Promise.resolve(
      supabase
        .from('users')
        .select('id, name, phone, avatar_url, pairing_code')
        .eq('id', user.id)
        .single()
    ),
    3000,
    { data: null } as any
  );

  const live = profileRes?.data;
  const senderPhone = (live?.phone || cachedProfile?.phone || user?.phone || '').trim() || undefined;
  const senderAvatar = live?.avatar_url || cachedProfile?.avatar_url || null;

  const resolvedName =
    pickRealName(
      live?.name,
      cachedProfile?.name,
      user?.user_metadata?.name,
      user?.user_metadata?.full_name,
      user?.user_metadata?.display_name
    ) ||
    senderPhone ||
    'Family Member';

  // Persist refreshed profile locally so future offline/headless triggers retain the real name
  if (live && live.name && live.name.trim()) {
    AsyncStorage.setItem(
      CACHED_PROFILE_KEY,
      JSON.stringify({ ...(cachedProfile || {}), ...live, id: live.id || user.id })
    ).catch(() => {});
  }

  return { senderName: resolvedName, senderPhone, senderAvatar };
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

/**
 * Mirrors covert SOS settings and auth state into Android SharedPreferences
 * and starts/updates the 24/7 CovertSOSService foreground monitor.
 */
export async function syncNativeCovertSOSState(
  userId?: string | null,
  overrideSettings?: CovertSettings
): Promise<boolean> {
  if (Platform.OS !== 'android' || !NativeModules?.CovertSOS?.syncSettings) {
    return false;
  }

  try {
    let resolvedUserId = userId;
    if (resolvedUserId === undefined) {
      const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      resolvedUserId = data?.session?.user?.id ?? null;
      if (!resolvedUserId) {
        resolvedUserId = await AsyncStorage.getItem(BACKGROUND_USER_ID_KEY).catch(() => null);
      }
    }

    const settings = overrideSettings ?? (await getCovertSettings());
    await NativeModules.CovertSOS.syncSettings(
      Boolean(resolvedUserId),
      resolvedUserId || null,
      Boolean(settings.volumePatternEnabled),
      Boolean(settings.weatherTapEnabled)
    );
    if (NativeModules?.CrashDetection?.syncCrashDetection) {
      const { getCrashDetectionEnabled } = require('./CrashDetectionService');
      const crashEnabled = await getCrashDetectionEnabled().catch(() => true);
      await NativeModules.CrashDetection.syncCrashDetection(
        Boolean(resolvedUserId) && Boolean(crashEnabled)
      ).catch(() => {});
    }
    return true;
  } catch (e) {
    console.warn('[SilentSOSService] Failed to sync native covert state:', e);
    return false;
  }
}

export async function isNativeCovertServiceRunning(): Promise<boolean> {
  if (Platform.OS !== 'android' || !NativeModules?.CovertSOS?.isServiceRunning) {
    return false;
  }
  try {
    return await NativeModules.CovertSOS.isServiceRunning();
  } catch {
    return false;
  }
}

export async function isCovertAccessibilityEnabled(): Promise<boolean> {
  if (Platform.OS !== 'android' || !NativeModules?.CovertSOS?.isAccessibilityServiceEnabled) {
    return false;
  }
  try {
    return await NativeModules.CovertSOS.isAccessibilityServiceEnabled();
  } catch {
    return false;
  }
}

export async function openCovertAccessibilitySettings(): Promise<boolean> {
  if (Platform.OS !== 'android' || !NativeModules?.CovertSOS?.openAccessibilitySettings) {
    return false;
  }
  try {
    return await NativeModules.CovertSOS.openAccessibilitySettings();
  } catch {
    return false;
  }
}

/**
 * Retrieves the user's covert SOS settings from persistent storage.
 */
export async function getCovertSettings(): Promise<CovertSettings> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY_SETTINGS);
    if (raw) {
      return { ...DEFAULT_COVERT_SETTINGS, ...JSON.parse(raw) };
    }
  } catch (e) {
    console.warn('[SilentSOSService] Failed to load covert settings:', e);
  }
  return DEFAULT_COVERT_SETTINGS;
}

/**
 * Saves updated covert SOS settings and updates the Android background service.
 */
export async function saveCovertSettings(settings: Partial<CovertSettings>): Promise<CovertSettings> {
  try {
    const current = await getCovertSettings();
    const updated = { ...current, ...settings };
    await AsyncStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(updated));
    await syncNativeCovertSOSState(undefined, updated);
    return updated;
  } catch (e) {
    console.warn('[SilentSOSService] Failed to save covert settings:', e);
    return DEFAULT_COVERT_SETTINGS;
  }
}

/**
 * Returns whether a silent SOS was dispatched and is currently active.
 */
export async function getActiveSilentSOSStatus(): Promise<ActiveSilentSOSStatus | null> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY_ACTIVE_SOS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.active) return parsed;
    }
  } catch {}
  return null;
}

export async function getLastOwnSOSResolvedAt(): Promise<number> {
  let localTs = 0;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY_LAST_RESOLVED_AT);
    const parsed = raw ? Number(raw) : 0;
    if (Number.isFinite(parsed)) localTs = parsed;
  } catch {}

  let metaTs = 0;
  try {
    const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    let authUser = sessionData?.session?.user ?? null;
    if (!authUser) {
      const { data: userRes } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
      authUser = userRes?.user ?? null;
    }
    const rawMeta = authUser?.user_metadata?.sos_resolved_at_ms;
    const parsedMeta = rawMeta ? Number(rawMeta) : 0;
    if (Number.isFinite(parsedMeta) && parsedMeta > 0) {
      metaTs = parsedMeta;
    }
  } catch {}

  const best = Math.max(localTs, metaTs);
  if (metaTs > localTs && best > 0) {
    AsyncStorage.setItem(STORAGE_KEY_LAST_RESOLVED_AT, String(best)).catch(() => {});
  }
  return best;
}

/**
 * Evaluates recent sos_events rows per user and returns ONLY users whose newest
 * non-expired event is still `'active'` (and newer than `lastOwnResolvedAt` for self).
 */
export function extractLatestActiveSOSEvents(
  rows: any[],
  currentUserId?: string | null,
  lastOwnResolvedAt: number = 0
): any[] {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const now = Date.now();
  const latestByUser = new Map<string, { evt: any; triggeredMs: number }>();

  for (const evt of rows) {
    if (!evt?.user_id || !evt?.triggered_at) continue;
    const triggeredMs = new Date(evt.triggered_at).getTime();
    if (!Number.isFinite(triggeredMs)) continue;
    if (now - triggeredMs > ACTIVE_SOS_MAX_AGE_MS) continue;

    const existing = latestByUser.get(evt.user_id);
    if (!existing || triggeredMs > existing.triggeredMs) {
      latestByUser.set(evt.user_id, { evt, triggeredMs });
    }
  }

  const activeRows: any[] = [];
  for (const [uid, { evt, triggeredMs }] of latestByUser.entries()) {
    if (evt.status !== 'active') continue;
    if (currentUserId && uid === currentUserId && lastOwnResolvedAt > 0 && triggeredMs <= lastOwnResolvedAt) {
      continue;
    }
    activeRows.push(evt);
  }
  return activeRows;
}

/**
 * Records that the current user activated an emergency SOS (manual, tracker, crash, or covert)
 * so Home and Tracker immediately prompt them to confirm when they are safe & okay.
 */
export async function recordOwnActiveSOS(
  userId: string,
  details: {
    source: CovertTriggerSource;
    triggeredAt?: string;
    lat?: number;
    lng?: number;
  }
): Promise<ActiveSilentSOSStatus> {
  const status: ActiveSilentSOSStatus = {
    active: true,
    source: details.source,
    triggeredAt: details.triggeredAt || new Date().toISOString(),
    lat: typeof details.lat === 'number' && Number.isFinite(details.lat) ? details.lat : 0,
    lng: typeof details.lng === 'number' && Number.isFinite(details.lng) ? details.lng : 0,
  };
  await AsyncStorage.setItem(STORAGE_KEY_ACTIVE_SOS, JSON.stringify(status)).catch(() => {});
  DeviceEventEmitter.emit(OWN_SOS_CHANGED_EVENT, { active: true, userId, status });
  return status;
}

/**
 * Returns the active SOS state triggered by the given user (checking both local cache/queue and Supabase).
 */
export async function getOwnActiveSOSStatus(
  userId?: string | null
): Promise<ActiveSilentSOSStatus | null> {
  let resolvedUserId = userId ?? null;
  if (!resolvedUserId) {
    const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    resolvedUserId = sessionData?.session?.user?.id ?? null;
  }
  if (!resolvedUserId) return null;

  const now = Date.now();
  const lastResolvedAt = await getLastOwnSOSResolvedAt();
  const localCached = await getActiveSilentSOSStatus();
  const validLocal =
    localCached &&
    now - new Date(localCached.triggeredAt || 0).getTime() <= ACTIVE_SOS_MAX_AGE_MS &&
    new Date(localCached.triggeredAt || 0).getTime() > lastResolvedAt
      ? localCached
      : null;

  // Check offline SOS queue for this user
  let queuedOwn: any = null;
  try {
    const queue = await getSOSQueue();
    queuedOwn = queue.find(
      (evt: any) =>
        evt?.user_id === resolvedUserId &&
        evt?.status === 'active' &&
        new Date(evt?.triggered_at || 0).getTime() > lastResolvedAt &&
        now - new Date(evt?.triggered_at || 0).getTime() <= ACTIVE_SOS_MAX_AGE_MS
    );
  } catch {}

  const cutoffIso = new Date(now - ACTIVE_SOS_MAX_AGE_MS).toISOString();
  const dbRes = await withTimeout(
    Promise.resolve(
      supabase
        .from('sos_events')
        .select('id, user_id, lat, lng, triggered_at, status')
        .eq('user_id', resolvedUserId)
        .gte('triggered_at', cutoffIso)
        .order('triggered_at', { ascending: false })
        .limit(15)
    ),
    2500,
    { data: null, error: { message: 'timeout' } } as any
  );

  if (!dbRes?.error && Array.isArray(dbRes?.data)) {
    const activeOwnRows = extractLatestActiveSOSEvents(dbRes.data, resolvedUserId, lastResolvedAt);
    const validServerRow = activeOwnRows[0];

    if (validServerRow) {
      const synced: ActiveSilentSOSStatus = {
        active: true,
        source: validLocal?.source ?? 'manual',
        triggeredAt: validServerRow.triggered_at || new Date().toISOString(),
        lat: typeof validServerRow.lat === 'number' ? validServerRow.lat : validLocal?.lat ?? 0,
        lng: typeof validServerRow.lng === 'number' ? validServerRow.lng : validLocal?.lng ?? 0,
      };
      AsyncStorage.setItem(STORAGE_KEY_ACTIVE_SOS, JSON.stringify(synced)).catch(() => {});
      return synced;
    }

    // Server cleanly says no active SOS row: keep only if queued offline or freshly recorded (< 15s)
    if (queuedOwn) {
      return {
        active: true,
        source: validLocal?.source ?? 'manual',
        triggeredAt: queuedOwn.triggered_at || new Date().toISOString(),
        lat: queuedOwn.lat || 0,
        lng: queuedOwn.lng || 0,
      };
    }

    if (validLocal) {
      const ageMs = now - new Date(validLocal.triggeredAt || 0).getTime();
      if (ageMs < 15_000) {
        return validLocal;
      }
      // Server was resolved (e.g. from another session): clean up stale local flag
      AsyncStorage.removeItem(STORAGE_KEY_ACTIVE_SOS).catch(() => {});
    }
    return null;
  }

  if (validLocal) return validLocal;
  if (queuedOwn) {
    return {
      active: true,
      source: 'manual',
      triggeredAt: queuedOwn.triggered_at || new Date().toISOString(),
      lat: queuedOwn.lat || 0,
      lng: queuedOwn.lng || 0,
    };
  }
  return null;
}

/**
 * Helper to fetch all paired family user IDs (both direct and reciprocal links),
 * falling back to locally cached family members when offline.
 */
export async function getPairedFamilyUserIds(userId: string): Promise<string[]> {
  const idSet = new Set<string>();

  // 1. Seed from local cache instantly (works offline & in locked background)
  try {
    const cachedRaw = await AsyncStorage.getItem(CACHED_FAMILY_KEY);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw);
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          const candidate = row?.member_user_id && row.member_user_id !== userId
            ? row.member_user_id
            : row?.user_id && row.user_id !== userId
            ? row.user_id
            : null;
          if (candidate) idSet.add(candidate);
        }
      }
    }
  } catch {}

  // 2. Refresh from Supabase in parallel with a short timeout
  const [directRes, reverseRes] = await Promise.all([
    withTimeout(
      Promise.resolve(
        supabase
          .from('family_members')
          .select('member_user_id')
          .eq('user_id', userId)
          .not('member_user_id', 'is', null)
      ),
      2500,
      { data: null } as any
    ),
    withTimeout(
      Promise.resolve(
        supabase
          .from('family_members')
          .select('user_id')
          .eq('member_user_id', userId)
      ),
      2500,
      { data: null } as any
    ),
  ]);

  if (Array.isArray(directRes?.data)) {
    directRes.data.forEach((row: any) => {
      if (row.member_user_id && row.member_user_id !== userId) {
        idSet.add(row.member_user_id);
      }
    });
  }
  if (Array.isArray(reverseRes?.data)) {
    reverseRes.data.forEach((row: any) => {
      if (row.user_id && row.user_id !== userId) {
        idSet.add(row.user_id);
      }
    });
  }

  return Array.from(idSet);
}

/**
 * Triggers a completely silent, stealth emergency SOS:
 * 1. ZERO audio playback, ZERO vibration (never calls Vibration.vibrate).
 * 2. Shows a discreet "SOS sent" toast notification once dispatched without blocking modals or sounds.
 * 3. Instant GPS fallback (cached location + timed lastKnown/live lock so background never hangs).
 * 4. Concurrently inserts active SOS event in Supabase sos_events, updates tracker/users, broadcasts over Realtime, and sends Push/SMS.
 * 5. Fails completely silently without showing any error dialog if offline or restricted.
 */
export async function triggerSilentSOS(
  triggerSource: CovertTriggerSource = 'manual',
  options?: TriggerSilentSOSOptions
): Promise<boolean> {
  const now = Date.now();
  if (isDispatching || now - lastTriggerTime < COOLDOWN_MS) {
    console.log(`[SilentSOSService] Skipped (${triggerSource}) - cooldown or already dispatching`);
    return false;
  }

  isDispatching = true;

  try {
    // Check if the specific trigger is disabled in user settings BEFORE consuming cooldown
    const settings = await getCovertSettings();
    if (triggerSource === 'volume' && !settings.volumePatternEnabled) return false;
    if (triggerSource === 'weather' && !settings.weatherTapEnabled) return false;

    // 1. Get current authenticated user (fast local session first, then cached profile fallback for offline)
    let user: any = null;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      user = sessionData?.session?.user ?? null;
    } catch {}

    if (!user) {
      const userRes = await withTimeout(
        supabase.auth.getUser(),
        2000,
        { data: { user: null } } as any
      );
      user = userRes?.data?.user ?? null;
    }

    let cachedProfile: { id?: string; name?: string; phone?: string; avatar_url?: string } | null = null;
    try {
      const rawProfile = await AsyncStorage.getItem(CACHED_PROFILE_KEY);
      if (rawProfile) {
        cachedProfile = JSON.parse(rawProfile);
      }
    } catch {}

    if (!user) {
      const fallbackUserId =
        cachedProfile?.id ||
        (await AsyncStorage.getItem(BACKGROUND_USER_ID_KEY).catch(() => null));
      if (fallbackUserId) {
        user = {
          id: fallbackUserId,
          phone: cachedProfile?.phone,
          user_metadata: { name: cachedProfile?.name },
        };
      }
    }

    if (!user) {
      console.warn('[SilentSOSService] Cannot dispatch: no authenticated user');
      return false;
    }

    // Passed validation checks -> record cooldown timestamp
    lastTriggerTime = now;
    console.log(`[SilentSOSService] Dispatching covert SOS via ${triggerSource} for user ${user.id}`);

    // 2. Fetch sender's identity, GPS, battery, and paired family IDs in parallel
    const identityPromise = resolveSenderIdentity(user, cachedProfile);

    // 3. Fast bounded GPS acquisition (prefers crash telemetry or cached fix so background never hangs)
    const gpsPromise = (async () => {
      let resolvedCoords: { latitude: number; longitude: number } = {
        latitude: options?.crashTelemetry?.lat ?? 14.7275,
        longitude: options?.crashTelemetry?.lng ?? 120.5378,
      };
      try {
        if (!options?.crashTelemetry?.lat || !options?.crashTelemetry?.lng) {
          const cached = await getLastKnownLocation();
          if (cached?.lat && cached?.lng) {
            resolvedCoords = { latitude: cached.lat, longitude: cached.lng };
          }
        }

        const lastKnown = await withTimeout(
          Location.getLastKnownPositionAsync(),
          1500,
          null as Location.LocationObject | null
        );
        if (lastKnown?.coords) {
          resolvedCoords = {
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
          };
          saveLastKnownLocation({ lat: resolvedCoords.latitude, lng: resolvedCoords.longitude }).catch(() => {});
        } else {
          const currentLoc = await withTimeout(
            Location.getCurrentPositionAsync({
              accuracy: Location.Accuracy.Balanced,
            }),
            2500,
            null as Location.LocationObject | null
          );
          if (currentLoc?.coords) {
            resolvedCoords = {
              latitude: currentLoc.coords.latitude,
              longitude: currentLoc.coords.longitude,
            };
            saveLastKnownLocation({ lat: resolvedCoords.latitude, lng: resolvedCoords.longitude }).catch(() => {});
          }
        }
      } catch {}
      return resolvedCoords;
    })();

    // 4. Device battery level + paired family IDs in parallel
    const batteryPromise = withTimeout(getDeviceBatteryLevel(), 1000, null as number | null);
    const familyPromise = getPairedFamilyUserIds(user.id);

    const [identity, coords, bat, targetFamilyUserIds] = await Promise.all([
      identityPromise,
      gpsPromise,
      batteryPromise,
      familyPromise,
    ]);

    const { senderName, senderPhone, senderAvatar } = identity;
    const batteryLevel: number | null = bat !== null && bat !== undefined && bat >= 0 ? bat : 0.8;
    const timestamp = new Date().toISOString();

    // Persist local active status for discreet verification inside hidden settings
    const activeStatus: ActiveSilentSOSStatus = {
      active: true,
      source: triggerSource,
      triggeredAt: timestamp,
      lat: coords.latitude,
      lng: coords.longitude,
    };
    await AsyncStorage.setItem(STORAGE_KEY_ACTIVE_SOS, JSON.stringify(activeStatus)).catch(() => {});
    DeviceEventEmitter.emit('onSilentSOSDispatched', activeStatus);
    DeviceEventEmitter.emit(OWN_SOS_CHANGED_EVENT, { active: true, userId: user.id, status: activeStatus });

    // 5. Record active SOS event, update live coords, broadcast Realtime, send Push & send Silent SMS in parallel
    const sosRow = {
      user_id: user.id,
      lat: coords.latitude,
      lng: coords.longitude,
      triggered_at: timestamp,
      status: 'active',
    };

    const insertSOSTask = async () => {
      try {
        const { error: sosError } = await supabase.from('sos_events').insert(sosRow);
        if (sosError) {
          console.warn('[SilentSOSService] sos_events insert failed, queuing offline:', sosError.message);
          await queueSOSEvent(sosRow);
        }
      } catch {
        await queueSOSEvent(sosRow).catch(() => {});
      }
    };

    const syncLocationTask = async () => {
      try {
        await Promise.allSettled([
          supabase.from('tracker').upsert(
            {
              user_id: user.id,
              lat: coords.latitude,
              lng: coords.longitude,
              battery: batteryLevel,
              updated_at: timestamp,
            },
            { onConflict: 'user_id' }
          ),
          supabase
            .from('users')
            .update({
              lat: coords.latitude,
              lng: coords.longitude,
              updated_at: timestamp,
            })
            .eq('id', user.id),
        ]);
      } catch {}
    };

    const isCrashEscalation = triggerSource === 'crash';
    const crashDetail =
      isCrashEscalation && options?.crashTelemetry
        ? ` (${Math.round(options.crashTelemetry.speedKmh || 0)} km/h, ${(options.crashTelemetry.gForce || 0).toFixed(1)}G)`
        : '';

    const broadcastTask = async () => {
      try {
        await supabase.channel('family-broadcast').send({
          type: 'broadcast',
          event: 'sos_alert',
          payload: {
            from_user_id: user.id,
            from_name: senderName,
            from_avatar: senderAvatar,
            from_phone: senderPhone || null,
            lat: coords.latitude,
            lng: coords.longitude,
            battery: batteryLevel,
            silent: !isCrashEscalation,
            crash_detected: isCrashEscalation,
            source: triggerSource,
            target_family_user_ids: targetFamilyUserIds,
            triggered_at: timestamp,
          },
        });
      } catch {}
    };

    const pushTask = async () => {
      if (targetFamilyUserIds.length === 0) return;
      try {
        await sendEmergencyPushNotification(
          targetFamilyUserIds,
          isCrashEscalation ? '🚗 CAR CRASH SOS ALERT!' : '🚨 SILENT SOS DISTRESS ALERT!',
          isCrashEscalation
            ? `URGENT: ${senderName} may have been in a vehicle crash${crashDetail} and did not respond to check-in! Tap to view location.`
            : `URGENT: ${senderName} triggered a covert emergency SOS! Tap to open live distress tracking map.`,
          'sos',
          senderName,
          coords.latitude,
          coords.longitude,
          batteryLevel
        );
      } catch {}
    };

    const smsTask = async () => {
      try {
        await sendEmergencySMSToFamily({
          senderName,
          senderPhone,
          senderId: user.id,
          lat: coords.latitude,
          lng: coords.longitude,
          battery: batteryLevel,
          alertType: 'sos',
          silent: !isCrashEscalation,
        });
      } catch {}
    };

    await Promise.allSettled([
      insertSOSTask(),
      syncLocationTask(),
      broadcastTask(),
      pushTask(),
      smsTask(),
    ]);

    DeviceEventEmitter.emit('onSilentSOSSent', activeStatus);
    if (Platform.OS === 'android' && AppState.currentState !== 'active') {
      ToastAndroid.show('SOS sent', ToastAndroid.SHORT);
    }

    // 6. Refine GPS coordinates 3 seconds later if initially low accuracy
    const runRefinement = async () => {
      try {
        const refined = await withTimeout(
          Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.High,
          }),
          4000,
          null as Location.LocationObject | null
        );
        if (refined?.coords) {
          saveLastKnownLocation({
            lat: refined.coords.latitude,
            lng: refined.coords.longitude,
          }).catch(() => {});

          await Promise.allSettled([
            supabase
              .from('sos_events')
              .update({
                lat: refined.coords.latitude,
                lng: refined.coords.longitude,
              })
              .eq('user_id', user.id)
              .eq('status', 'active'),
            supabase
              .from('tracker')
              .upsert(
                {
                  user_id: user.id,
                  lat: refined.coords.latitude,
                  lng: refined.coords.longitude,
                  updated_at: new Date().toISOString(),
                },
                { onConflict: 'user_id' }
              ),
          ]);
        }
      } catch {}
    };

    if (options?.waitForRefinement) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await runRefinement();
    } else {
      setTimeout(() => {
        runRefinement();
      }, 3000);
    }

    return true;
  } catch (err) {
    // Fail silently: Never throw, show an alert, or pop up any toast
    console.warn('[SilentSOSService] Unexpected error (suppressed for stealth):', err);
    return false;
  } finally {
    isDispatching = false;
  }
}

/**
 * Resolves active SOS for the current user (manual, tracker, crash, or covert),
 * clears red danger areas & "IN DANGER" badges on all devices, and sends All-Clear notifications.
 */
export async function resolveOwnActiveSOS(options?: {
  userId?: string | null;
  senderName?: string | null;
  lat?: number | null;
  lng?: number | null;
}): Promise<boolean> {
  try {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    await AsyncStorage.removeItem(STORAGE_KEY_ACTIVE_SOS).catch(() => {});
    await AsyncStorage.setItem(STORAGE_KEY_LAST_RESOLVED_AT, String(nowMs)).catch(() => {});

    let user: any = options?.userId ? { id: options.userId } : null;
    const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    if (sessionData?.session?.user) {
      user = sessionData.session.user;
    } else if (!user) {
      const { data: userData } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
      user = userData?.user ?? null;
    }
    if (!user?.id) {
      DeviceEventEmitter.emit(OWN_SOS_CHANGED_EVENT, { active: false, userId: null });
      return false;
    }

    await removeQueuedSOSEventsForUser(user.id).catch(() => {});
    // Broadcast locally immediately so Home and Tracker clear red zone & danger tags with 0ms delay
    DeviceEventEmitter.emit(OWN_SOS_CHANGED_EVENT, { active: false, userId: user.id });

    let cachedProfile: { id?: string; name?: string; phone?: string; avatar_url?: string } | null = null;
    try {
      const rawProfile = await AsyncStorage.getItem(CACHED_PROFILE_KEY);
      if (rawProfile) cachedProfile = JSON.parse(rawProfile);
    } catch {}

    const resolvedIdentity = await resolveSenderIdentity(user, cachedProfile);
    const senderName = pickRealName(options?.senderName, resolvedIdentity.senderName) || resolvedIdentity.senderName;

    // 1. Mark active database records resolved, persist cloud resolved timestamp, & guarantee resolved marker row if UPDATE RLS blocked
    const hasCoords = typeof options?.lat === 'number' && typeof options?.lng === 'number';
    const [updateRes] = await Promise.allSettled([
      supabase
        .from('sos_events')
        .update({ status: 'resolved' })
        .eq('user_id', user.id)
        .eq('status', 'active')
        .select('id'),
      supabase.auth.updateUser({
        data: { sos_resolved_at_ms: nowMs },
      }),
      supabase.from('tracker').upsert(
        {
          user_id: user.id,
          ...(hasCoords ? { lat: options!.lat, lng: options!.lng } : {}),
          updated_at: nowIso,
        },
        { onConflict: 'user_id' }
      ),
      supabase.from('users').update({ updated_at: nowIso }).eq('id', user.id),
    ]);

    const updatedCount =
      updateRes.status === 'fulfilled' &&
      !updateRes.value?.error &&
      Array.isArray(updateRes.value?.data)
        ? updateRes.value.data.length
        : 0;

    if (updatedCount === 0) {
      // Fallback for deployments where sos_events lacks an UPDATE RLS policy:
      // Insert a terminal 'resolved' row (INSERT is allowed) so reinstalls & family devices see SOS ended at nowIso
      await supabase
        .from('sos_events')
        .insert({
          user_id: user.id,
          lat: hasCoords ? options!.lat : null,
          lng: hasCoords ? options!.lng : null,
          triggered_at: nowIso,
          status: 'resolved',
        })
        .then(() => {}, () => {});
    }

    // 2. Broadcast resolution to family devices
    await supabase
      .channel('family-broadcast')
      .send({
        type: 'broadcast',
        event: 'sos_resolved',
        payload: {
          user_id: user.id,
          sender_name: senderName,
          resolved_at: nowIso,
        },
      })
      .catch(() => {});

    // 3. Notify family circle that danger is resolved
    const targetFamilyUserIds = await getPairedFamilyUserIds(user.id);
    if (targetFamilyUserIds.length > 0) {
      await sendEmergencyPushNotification(
        targetFamilyUserIds,
        '✅ All-Clear: Emergency Resolved',
        `${senderName} confirmed they are safe. The emergency SOS has been cleared.`,
        'sos',
        senderName
      ).catch(() => {});
    }

    return true;
  } catch (e) {
    console.warn('[SilentSOSService] Failed to resolve active SOS:', e);
    return false;
  }
}

/**
 * Resolves active silent SOS and sends an All-Clear notification to family members.
 */
export async function resolveSilentSOS(): Promise<boolean> {
  return resolveOwnActiveSOS();
}
