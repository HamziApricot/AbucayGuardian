import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { DeviceEventEmitter } from 'react-native';
import { supabase } from '../lib/supabase';
import { calculateDistanceMeters } from './RoutingService';
import { getSavedUserHome, normalizeZoneRadius, type DwellSubject, type FamilyHomeMarker } from './HomeService';
import {
  getAllCirclePlaces,
  type PlaceCategory,
  type SavedPlace,
} from './PlaceService';
import {
  sendFamilyActivityPushNotification,
  scheduleLocalFamilyActivityNotification,
} from './EmergencyNotificationService';
import { getPairedFamilyUserIds } from './SilentSOSService';
import { formatFromAgo } from '../utils/tracking';

export const FAMILY_MEMBER_ACTIVITY_EVENT = 'onFamilyMemberActivity';
export const OWN_ACTIVITY_UPDATED_EVENT = 'onOwnActivityUpdated';

const STORAGE_OWN_ACTIVITY_STATE = '@abucay_own_activity_state_v1';
const STORAGE_MEMBER_ACTIVITY_MAP = '@abucay_member_activity_map_v1';
const STORAGE_PLACE_DWELL_MAP = '@abucay_place_dwell_map_v1';
const STORAGE_ACTIVITY_QUEUE_KEY = '@abucay_activity_offline_queue_v1';

type PlaceDwellEntry = { placeId: string; label: string; category: PlaceCategory; arrivedAtMs: number };
let placeDwellSyncQueue: Promise<{
  dwellMap: Record<string, PlaceDwellEntry>;
  recentLeftMap: Record<string, { label: string; category: PlaceCategory; leftAtMs: number }>;
}> = Promise.resolve({ dwellMap: {}, recentLeftMap: {} });
const placeOutsideStreakMap: Record<string, number> = {};
const MAX_QUEUED_ACTIVITIES = 25;
const QUEUED_ACTIVITY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const PLACE_ARRIVE_RADIUS_M = 85;
const PLACE_LEAVE_RADIUS_M = 135;
const WALKING_MIN_MS = 0.7; // ~2.5 km/h
const TRANSPORT_MIN_MS = 3.8; // ~13.7 km/h
const MOVEMENT_CONFIRM_SAMPLES = 2;
const MOVEMENT_PUSH_COOLDOWN_MS = 4 * 60 * 1000;
const PLACE_PUSH_COOLDOWN_MS = 90 * 1000;
const ARRIVED_BANNER_WINDOW_MS = 3 * 60 * 1000;
const LEFT_BANNER_WINDOW_MS = 15 * 60 * 1000;

export type MovementMode = 'stationary' | 'walking' | 'transport';
export type MemberBadgeKind =
  | 'sos'
  | 'home'
  | 'school'
  | 'work'
  | 'hospital'
  | 'church'
  | 'place'
  | 'transport'
  | 'walking'
  | 'left'
  | 'active'
  | 'offline';

export type MemberStatusKind =
  | 'sos'
  | 'arrived_place'
  | 'at_place'
  | 'left_place'
  | 'transport'
  | 'walking'
  | 'active'
  | 'offline';

export interface MemberActivitySnapshot {
  userId: string;
  memberName?: string;
  kind: 'place' | 'movement';
  eventType?: 'arrived' | 'left';
  placeId?: string;
  placeLabel?: string;
  placeCategory?: PlaceCategory;
  movementMode?: MovementMode;
  speedKmh?: number;
  timestampMs: number;
  lat?: number;
  lng?: number;
}

export interface MemberComputedStatus {
  kind: MemberStatusKind;
  label: string;
  subLabel?: string;
  badgeKind: MemberBadgeKind;
  badgeColor: string;
  ioniconName: string;
  speedKmh?: number;
  placeLabel?: string;
  placeCategory?: PlaceCategory;
  arrivedAtMs?: number | null;
}

interface OwnActivityPersistedState {
  userId: string;
  initialized: boolean;
  activePlaceId: string | null;
  activePlaceLabel: string | null;
  activePlaceCategory: PlaceCategory | null;
  arrivedAtMs: number | null;
  lastLeftPlaceId: string | null;
  lastLeftPlaceLabel: string | null;
  lastLeftPlaceCategory: PlaceCategory | null;
  lastLeftAtMs: number | null;
  placeCooldownByKey: Record<string, number>;
  movementMode: MovementMode;
  candidateMovementMode: MovementMode;
  candidateMovementCount: number;
  lastMovementPushByMode: Record<string, number>;
  recentSamples?: MotionSample[];
}

interface TrackedZone {
  id: string;
  label: string;
  category: PlaceCategory;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  color: string;
}

interface QueuedActivityItem {
  id: string;
  userId: string;
  senderName: string;
  snapshot: MemberActivitySnapshot;
  pushTitle: string;
  pushBody: string;
  queuedAtMs: number;
}

let evalQueue: Promise<void> = Promise.resolve();
let isFlushingActivityQueue = false;

function getCategoryStyle(category: PlaceCategory): {
  badgeKind: MemberBadgeKind;
  color: string;
  icon: string;
  emoji: string;
} {
  switch (category) {
    case 'home':
      return { badgeKind: 'home', color: '#4F46E5', icon: 'home', emoji: '🏠' };
    case 'school':
      return { badgeKind: 'school', color: '#7C3AED', icon: 'school', emoji: '🎓' };
    case 'work':
      return { badgeKind: 'work', color: '#0284C7', icon: 'briefcase', emoji: '💼' };
    case 'hospital':
      return { badgeKind: 'hospital', color: '#DC2626', icon: 'medkit', emoji: '🏥' };
    case 'church':
      return { badgeKind: 'church', color: '#0D9488', icon: 'business', emoji: '⛪' };
    default:
      return { badgeKind: 'place', color: '#D97706', icon: 'bookmark', emoji: '📍' };
  }
}

export function classifyMovementSpeed(speedMs?: number | null): {
  mode: MovementMode;
  speedKmh: number;
} {
  const s = typeof speedMs === 'number' && Number.isFinite(speedMs) && speedMs >= 0 ? speedMs : 0;
  const speedKmh = Math.round(s * 3.6);
  if (s >= TRANSPORT_MIN_MS) {
    return { mode: 'transport', speedKmh: Math.max(speedKmh, 14) };
  }
  if (s >= WALKING_MIN_MS) {
    return { mode: 'walking', speedKmh: Math.max(speedKmh, 3) };
  }
  return { mode: 'stationary', speedKmh: 0 };
}

export interface MotionSample {
  lat: number;
  lng: number;
  speedMs: number;
  accuracyM: number;
  timestampMs: number;
}

const WALKING_DERIVED_MIN_MS = 0.45; // ~1.6 km/h (captures slow/casual walking)
const TRANSPORT_DERIVED_MIN_MS = 3.6; // ~13.0 km/h (tricycle, jeepney, car)
const MOVEMENT_HOLD_GRACE_MS = 30_000; // Keep walking/transit active during 30s traffic stops
const MAX_MOTION_SAMPLES = 6;
const MOTION_WINDOW_MS = 14_000;

// In-memory sliding window for both self and family peers
const peerMotionSamplesMap: Record<string, MotionSample[]> = {};
const peerLastMovingModeMap: Record<
  string,
  { mode: 'walking' | 'transport'; speedKmh: number; confirmedAtMs: number }
> = {};

/**
 * Computes movement mode & speed by fusing hardware Doppler speed with
 * accuracy-compensated GPS displacement over a sliding time window.
 */
export function resolveFusedMovement(
  userId: string,
  sample: MotionSample,
  previousSamples?: MotionSample[]
): {
  mode: MovementMode;
  speedKmh: number;
  updatedSamples: MotionSample[];
} {
  const history = [...(previousSamples ?? peerMotionSamplesMap[userId] ?? [])];

  // Append sample only if timestamp advanced
  const last = history[history.length - 1];
  if (!last || sample.timestampMs > last.timestampMs) {
    history.push(sample);
  } else if (last) {
    history[history.length - 1] = sample;
  }

  // Keep samples inside the rolling 14s window
  const cutoff = sample.timestampMs - MOTION_WINDOW_MS;
  const windowed = history
    .filter((s) => s.timestampMs >= cutoff)
    .slice(-MAX_MOTION_SAMPLES);
  peerMotionSamplesMap[userId] = windowed;

  // 1. Hardware Doppler speed (when valid and reliable)
  const accValid = !Number.isFinite(sample.accuracyM) || sample.accuracyM <= 45;
  const dopplerMs =
    accValid && Number.isFinite(sample.speedMs) && sample.speedMs > 0
      ? sample.speedMs
      : 0;

  // 2. Derived displacement speed across oldest -> newest sample in window
  let derivedMs = 0;
  if (windowed.length >= 2) {
    const first = windowed[0];
    const dtSec = (sample.timestampMs - first.timestampMs) / 1000;
    if (dtSec >= 1.5) {
      const rawDist = calculateDistanceMeters(first.lat, first.lng, sample.lat, sample.lng);
      // Subtract accuracy noise floor so stationary GPS drift doesn't trigger false movement
      const noiseFloor = Math.min(18, Math.max(3.5, ((first.accuracyM || 8) + (sample.accuracyM || 8)) * 0.35));
      const netDist = Math.max(0, rawDist - noiseFloor);
      derivedMs = netDist / dtSec;
    }
  }

  const effectiveMs = Math.max(dopplerMs, derivedMs);
  const rawKmh = Math.round(effectiveMs * 3.6);

  if (effectiveMs >= TRANSPORT_DERIVED_MIN_MS) {
    const speedKmh = Math.max(rawKmh, 14);
    peerLastMovingModeMap[userId] = {
      mode: 'transport',
      speedKmh,
      confirmedAtMs: sample.timestampMs,
    };
    return { mode: 'transport', speedKmh, updatedSamples: windowed };
  }

  if (effectiveMs >= WALKING_DERIVED_MIN_MS) {
    const speedKmh = Math.max(rawKmh, 2);
    peerLastMovingModeMap[userId] = {
      mode: 'walking',
      speedKmh,
      confirmedAtMs: sample.timestampMs,
    };
    return { mode: 'walking', speedKmh, updatedSamples: windowed };
  }

  // 3. Grace hold: if recently confirmed walking/transport (e.g. red light or slow crowd),
  // hold the mode for up to 30s before flipping back to stationary
  const held = peerLastMovingModeMap[userId];
  if (held && sample.timestampMs - held.confirmedAtMs <= MOVEMENT_HOLD_GRACE_MS) {
    return {
      mode: held.mode,
      speedKmh: held.speedKmh,
      updatedSamples: windowed,
    };
  }

  return { mode: 'stationary', speedKmh: 0, updatedSamples: windowed };
}

export function formatAtPlaceDuration(
  placeLabel: string,
  sinceMs: number,
  nowMs: number = Date.now()
): string {
  const diffMs = Math.max(0, nowMs - sinceMs);
  const totalMins = Math.floor(diffMs / 60_000);
  if (totalMins < 1) return `At ${placeLabel} • <1m`;
  if (totalMins < 60) {
    return `At ${placeLabel} for ${totalMins}m`;
  }
  const totalHours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (totalHours < 24) {
    return remMins > 0
      ? `At ${placeLabel} for ${totalHours}h ${remMins}m`
      : `At ${placeLabel} for ${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  return `At ${placeLabel} for ${days}d`;
}

function formatAgoCompact(sinceMs: number, nowMs: number = Date.now()): string {
  const diffMin = Math.max(0, Math.floor((nowMs - sinceMs) / 60_000));
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.floor(diffMin / 60);
  return `${hrs}h ago`;
}

async function resolveOwnDisplayName(userId: string, provided?: string | null): Promise<string> {
  if (provided && provided.trim()) return provided.trim();
  try {
    const raw = await AsyncStorage.getItem('@abucay_cached_user_profile');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.name && String(parsed.name).trim()) {
        return String(parsed.name).trim();
      }
    }
  } catch {}
  try {
    const { data } = await supabase.from('users').select('name').eq('id', userId).single();
    if (data?.name && String(data.name).trim()) {
      return String(data.name).trim();
    }
  } catch {}
  return 'Family Member';
}

async function enqueueOfflineActivity(item: QueuedActivityItem): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_ACTIVITY_QUEUE_KEY);
    const list: QueuedActivityItem[] = raw ? JSON.parse(raw) : [];
    const safeList = Array.isArray(list) ? list : [];
    const next = [...safeList, item].slice(-MAX_QUEUED_ACTIVITIES);
    await AsyncStorage.setItem(STORAGE_ACTIVITY_QUEUE_KEY, JSON.stringify(next));
  } catch {}
}

async function sendActivityOverNetwork(item: {
  userId: string;
  senderName: string;
  snapshot: MemberActivitySnapshot;
  pushTitle: string;
  pushBody: string;
}): Promise<boolean> {
  const { userId, senderName, snapshot, pushTitle, pushBody } = item;

  let broadcastOk = false;
  try {
    const res = await supabase.channel('family-broadcast').send({
      type: 'broadcast',
      event: 'member_activity',
      payload: {
        user_id: userId,
        member_name: senderName,
        kind: snapshot.kind,
        event_type: snapshot.eventType,
        place_id: snapshot.placeId,
        place_label: snapshot.placeLabel,
        place_category: snapshot.placeCategory,
        movement_mode: snapshot.movementMode,
        speed_kmh: snapshot.speedKmh,
        lat: snapshot.lat,
        lng: snapshot.lng,
        title: pushTitle,
        body: pushBody,
        timestamp: new Date(snapshot.timestampMs).toISOString(),
      },
    });
    broadcastOk = res === 'ok';
  } catch {
    broadcastOk = false;
  }

  let pushOk = false;
  try {
    const targetIds = await getPairedFamilyUserIds(userId);
    if (targetIds.length === 0) {
      pushOk = true;
    } else {
      pushOk = await sendFamilyActivityPushNotification({
        targetUserIds: targetIds,
        title: pushTitle,
        body: pushBody,
        data: {
          userId,
          memberName: senderName,
          kind: snapshot.kind,
          eventType: snapshot.eventType,
          placeLabel: snapshot.placeLabel,
          placeCategory: snapshot.placeCategory,
          movementMode: snapshot.movementMode,
          speedKmh: snapshot.speedKmh,
          lat: snapshot.lat,
          lng: snapshot.lng,
        },
      });
    }
  } catch {
    pushOk = false;
  }

  return pushOk && broadcastOk;
}

async function dispatchMemberActivityEvent(params: {
  userId: string;
  senderName: string;
  snapshot: MemberActivitySnapshot;
  pushTitle: string;
  pushBody: string;
}): Promise<void> {
  const { userId, senderName, snapshot, pushTitle, pushBody } = params;

  try {
    const existingMap = await getMemberActivityMap();
    existingMap[userId] = snapshot;
    await AsyncStorage.setItem(STORAGE_MEMBER_ACTIVITY_MAP, JSON.stringify(existingMap)).catch(() => {});
    DeviceEventEmitter.emit(OWN_ACTIVITY_UPDATED_EVENT, snapshot);
  } catch {}

  const net = await NetInfo.fetch().catch(() => null);
  const online = net ? Boolean(net.isConnected && net.isInternetReachable !== false) : true;
  if (!online) {
    await enqueueOfflineActivity({
      id: `${userId}-${snapshot.timestampMs}-${Math.random().toString(36).slice(2, 7)}`,
      userId,
      senderName,
      snapshot,
      pushTitle,
      pushBody,
      queuedAtMs: Date.now(),
    });
    return;
  }

  const delivered = await sendActivityOverNetwork({
    userId,
    senderName,
    snapshot,
    pushTitle,
    pushBody,
  });

  if (!delivered) {
    await enqueueOfflineActivity({
      id: `${userId}-${snapshot.timestampMs}-${Math.random().toString(36).slice(2, 7)}`,
      userId,
      senderName,
      snapshot,
      pushTitle,
      pushBody,
      queuedAtMs: Date.now(),
    });
  }
}

/**
 * Flushes any queued arrival/departure/movement push notifications recorded while offline
 * once the device restores an active internet connection.
 */
export async function flushPendingActivityQueue(userIdFilter?: string | null): Promise<number> {
  if (isFlushingActivityQueue) return 0;
  isFlushingActivityQueue = true;

  try {
    const net = await NetInfo.fetch().catch(() => null);
    const online = net ? Boolean(net.isConnected && net.isInternetReachable !== false) : false;
    if (!online) return 0;

    const raw = await AsyncStorage.getItem(STORAGE_ACTIVITY_QUEUE_KEY);
    if (!raw) return 0;
    const queue: QueuedActivityItem[] = JSON.parse(raw);
    if (!Array.isArray(queue) || queue.length === 0) return 0;

    const now = Date.now();
    const stillPending: QueuedActivityItem[] = [];
    let sentCount = 0;

    for (const item of queue) {
      if (!item || now - (item.queuedAtMs || 0) > QUEUED_ACTIVITY_MAX_AGE_MS) continue;
      if (userIdFilter && item.userId !== userIdFilter) {
        stillPending.push(item);
        continue;
      }

      const delayedMs = now - (item.snapshot?.timestampMs || item.queuedAtMs || now);
      const timeNote =
        delayedMs > 60_000
          ? ` (Recorded at ${new Date(item.snapshot?.timestampMs || item.queuedAtMs).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })})`
          : '';

      const ok = await sendActivityOverNetwork({
        userId: item.userId,
        senderName: item.senderName,
        snapshot: item.snapshot,
        pushTitle: item.pushTitle,
        pushBody: `${item.pushBody}${timeNote}`,
      });

      if (ok) {
        sentCount += 1;
      } else {
        stillPending.push(item);
      }
    }

    if (stillPending.length === 0) {
      await AsyncStorage.removeItem(STORAGE_ACTIVITY_QUEUE_KEY).catch(() => {});
    } else {
      await AsyncStorage.setItem(STORAGE_ACTIVITY_QUEUE_KEY, JSON.stringify(stillPending)).catch(() => {});
    }
    return sentCount;
  } catch {
    return 0;
  } finally {
    isFlushingActivityQueue = false;
  }
}

/**
 * When THIS user reconnects after being offline, compares cached family locations against
 * freshly synced family locations and notifies locally if any member arrived/left a place
 * or is now walking / in transportation.
 */
export async function notifyPeerActivitiesOnReconnect(params: {
  currentUserId: string;
  previousMembers: any[];
  freshMembers: any[];
  homes: FamilyHomeMarker[];
  ownPlaces: SavedPlace[];
}): Promise<void> {
  const { currentUserId, previousMembers, freshMembers, homes, ownPlaces } = params;
  if (!currentUserId || !Array.isArray(freshMembers) || freshMembers.length === 0) return;

  const allPlaces = await getAllCirclePlaces(currentUserId).catch(() => ownPlaces);
  const nowMs = Date.now();
  const existingActMap = await getMemberActivityMap();
  let mapUpdated = false;

  const findMatchedZone = (uid: string, lat?: number, lng?: number): TrackedZone | null => {
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      return null;
    }
    const zones: TrackedZone[] = [];
    const matchedHome = homes.find((h) => h.userId === uid);
    if (matchedHome) {
      zones.push({
        id: `home:${matchedHome.userId}`,
        label: matchedHome.isSelf ? 'Home' : matchedHome.label.replace(/^'s\s+/, ' '),
        category: 'home',
        latitude: matchedHome.latitude,
        longitude: matchedHome.longitude,
        radiusMeters: normalizeZoneRadius(matchedHome.radiusMeters, PLACE_ARRIVE_RADIUS_M),
        color: '#4F46E5',
      });
    }
    for (const p of allPlaces) {
      zones.push({
        id: p.id,
        label: p.label,
        category: p.category,
        latitude: p.latitude,
        longitude: p.longitude,
        radiusMeters: normalizeZoneRadius(p.radiusMeters, PLACE_ARRIVE_RADIUS_M),
        color: p.color,
      });
    }

    let best: TrackedZone | null = null;
    let bestDist = Infinity;
    for (const z of zones) {
      const d = calculateDistanceMeters(lat, lng, z.latitude, z.longitude);
      if (d <= z.radiusMeters && d < bestDist) {
        bestDist = d;
        best = z;
      }
    }
    return best;
  };

  for (const fresh of freshMembers) {
    const uid = fresh?.member_user_id;
    if (!uid || uid === currentUserId) continue;

    const prev = previousMembers.find(
      (p) => (p?.member_user_id && p.member_user_id === uid) || p?.id === fresh.id
    );
    const freshTs = fresh?.updated_at ? Date.parse(fresh.updated_at) : 0;
    const prevTs = prev?.updated_at ? Date.parse(prev.updated_at) : 0;

    // Only fire catch-up notifications for genuinely newer updates received while offline
    if (prev && freshTs > 0 && prevTs > 0 && freshTs <= prevTs) continue;
    if (freshTs > 0 && nowMs - freshTs > 2 * 60 * 60 * 1000) continue;

    const name = (fresh.name || prev?.name || 'Family Member').trim();
    const firstName = name.split(/\s+/)[0] || name;

    const prevZone = findMatchedZone(uid, Number(prev?.lat), Number(prev?.lng));
    const nextZone = findMatchedZone(uid, Number(fresh?.lat), Number(fresh?.lng));
    const { mode: movementMode, speedKmh } = classifyMovementSpeed(fresh?.speed);

    if (nextZone && (!prevZone || prevZone.id !== nextZone.id)) {
      const catStyle = getCategoryStyle(nextZone.category);
      const snap: MemberActivitySnapshot = {
        userId: uid,
        memberName: name,
        kind: 'place',
        eventType: 'arrived',
        placeId: nextZone.id,
        placeLabel: nextZone.label,
        placeCategory: nextZone.category,
        timestampMs: freshTs || nowMs,
        lat: fresh.lat,
        lng: fresh.lng,
      };
      existingActMap[uid] = snap;
      mapUpdated = true;
      DeviceEventEmitter.emit(OWN_ACTIVITY_UPDATED_EVENT, snap);
      await scheduleLocalFamilyActivityNotification({
        title: `${catStyle.emoji} ${firstName} arrived at ${nextZone.label}`,
        body: `${name} arrived at ${nextZone.label} while you were offline.`,
        data: { userId: uid, kind: 'place', eventType: 'arrived', placeLabel: nextZone.label },
      });
    } else if (prevZone && !nextZone) {
      const snap: MemberActivitySnapshot = {
        userId: uid,
        memberName: name,
        kind: 'place',
        eventType: 'left',
        placeId: prevZone.id,
        placeLabel: prevZone.label,
        placeCategory: prevZone.category,
        timestampMs: freshTs || nowMs,
        lat: fresh.lat,
        lng: fresh.lng,
      };
      existingActMap[uid] = snap;
      mapUpdated = true;
      DeviceEventEmitter.emit(OWN_ACTIVITY_UPDATED_EVENT, snap);
      await scheduleLocalFamilyActivityNotification({
        title: `🚶 ${firstName} left ${prevZone.label}`,
        body: `${name} left ${prevZone.label}${movementMode !== 'stationary' ? ` (${movementMode === 'transport' ? `Transport • ${speedKmh} km/h` : `Walking • ${speedKmh} km/h`})` : ''}.`,
        data: { userId: uid, kind: 'place', eventType: 'left', placeLabel: prevZone.label },
      });
    } else if (movementMode === 'walking' || movementMode === 'transport') {
      const isTransport = movementMode === 'transport';
      const snap: MemberActivitySnapshot = {
        userId: uid,
        memberName: name,
        kind: 'movement',
        movementMode,
        speedKmh,
        timestampMs: freshTs || nowMs,
        lat: fresh.lat,
        lng: fresh.lng,
      };
      existingActMap[uid] = snap;
      mapUpdated = true;
      DeviceEventEmitter.emit(OWN_ACTIVITY_UPDATED_EVENT, snap);
      await scheduleLocalFamilyActivityNotification({
        title: isTransport ? `🚗 ${firstName} is in transportation` : `🚶 ${firstName} is walking`,
        body: `${name} is moving at ${speedKmh} km/h.`,
        data: { userId: uid, kind: 'movement', movementMode, speedKmh },
      });
    }
  }

  if (mapUpdated) {
    await AsyncStorage.setItem(STORAGE_MEMBER_ACTIVITY_MAP, JSON.stringify(existingActMap)).catch(() => {});
  }
}

/**
 * Evaluates current user's GPS point against saved Home/School/Work/Places and speed
 * to detect arrivals, departures, walking, and transportation transitions, firing push notifications
 * and real-time map status broadcasts cleanly with anti-jitter hysteresis & cooldowns.
 */
export function evaluateOwnActivityAndNotify(params: {
  userId: string;
  senderName?: string | null;
  lat: number;
  lng: number;
  speedMs?: number | null;
  accuracyM?: number | null;
}): Promise<void> {
  evalQueue = evalQueue
    .catch(() => {})
    .then(() => runOwnActivityEvaluation(params));
  return evalQueue;
}

async function runOwnActivityEvaluation(params: {
  userId: string;
  senderName?: string | null;
  lat: number;
  lng: number;
  speedMs?: number | null;
  accuracyM?: number | null;
}): Promise<void> {
  const { userId, lat, lng, speedMs, accuracyM } = params;
  if (!userId || !Number.isFinite(lat) || !Number.isFinite(lng)) return;

  const nowMs = Date.now();
  let state: OwnActivityPersistedState = {
    userId,
    initialized: false,
    activePlaceId: null,
    activePlaceLabel: null,
    activePlaceCategory: null,
    arrivedAtMs: null,
    lastLeftPlaceId: null,
    lastLeftPlaceLabel: null,
    lastLeftPlaceCategory: null,
    lastLeftAtMs: null,
    placeCooldownByKey: {},
    movementMode: 'stationary',
    candidateMovementMode: 'stationary',
    candidateMovementCount: 0,
    lastMovementPushByMode: {},
  };

  try {
    const raw = await AsyncStorage.getItem(STORAGE_OWN_ACTIVITY_STATE);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.userId === userId) {
        state = { ...state, ...parsed };
      }
    }
  } catch {}

  // Gather user's tracked zones (Home + Saved Places)
  const zones: TrackedZone[] = [];
  const home = await getSavedUserHome(userId).catch(() => null);
  if (home) {
    zones.push({
      id: `home:${userId}`,
      label: 'Home',
      category: 'home',
      latitude: home.latitude,
      longitude: home.longitude,
      radiusMeters: normalizeZoneRadius(home.radiusMeters, PLACE_ARRIVE_RADIUS_M),
      color: '#4F46E5',
    });
  }
  const places = await getAllCirclePlaces(userId).catch(() => []);
  for (const p of places) {
    if (p.category === 'home' && p.userId === userId) continue;
    zones.push({
      id: p.id,
      label: p.label,
      category: p.category,
      latitude: p.latitude,
      longitude: p.longitude,
      radiusMeters: normalizeZoneRadius(p.radiusMeters, PLACE_ARRIVE_RADIUS_M),
      color: p.color,
    });
  }

  let matchedInsideZone: TrackedZone | null = null;
  let nearestDist = Infinity;
  for (const z of zones) {
    const d = calculateDistanceMeters(lat, lng, z.latitude, z.longitude);
    if (d <= z.radiusMeters && d < nearestDist) {
      nearestDist = d;
      matchedInsideZone = z;
    }
  }

  const activeZoneObj = state.activePlaceId
    ? zones.find((z) => z.id === state.activePlaceId) || null
    : null;
  const distToActiveZone = activeZoneObj
    ? calculateDistanceMeters(lat, lng, activeZoneObj.latitude, activeZoneObj.longitude)
    : Infinity;
  const activeLeaveRadius = activeZoneObj
    ? Math.max(PLACE_LEAVE_RADIUS_M, activeZoneObj.radiusMeters + 45)
    : PLACE_LEAVE_RADIUS_M;

  const senderName = await resolveOwnDisplayName(userId, params.senderName);
  const firstName = senderName.trim().split(/\s+/)[0] || senderName;

  // 1. Place Arrival & Departure Transitions
  if (!state.initialized) {
    state.initialized = true;
    if (matchedInsideZone) {
      state.activePlaceId = matchedInsideZone.id;
      state.activePlaceLabel = matchedInsideZone.label;
      state.activePlaceCategory = matchedInsideZone.category;
      state.arrivedAtMs = state.arrivedAtMs ?? nowMs;
    }
  } else {
    // Check departure from current active place (requires exceeding LEAVE hysteresis radius)
    if (state.activePlaceId && activeZoneObj && distToActiveZone > activeLeaveRadius) {
      const departedLabel = state.activePlaceLabel || activeZoneObj?.label || 'Home';
      const departedCategory: PlaceCategory = state.activePlaceCategory || activeZoneObj?.category || 'other';
      const departedId = state.activePlaceId;

      state.activePlaceId = null;
      state.activePlaceLabel = null;
      state.activePlaceCategory = null;
      state.arrivedAtMs = null;
      state.lastLeftPlaceId = departedId;
      state.lastLeftPlaceLabel = departedLabel;
      state.lastLeftPlaceCategory = departedCategory;
      state.lastLeftAtMs = nowMs;

      const coolKey = `left:${departedId}`;
      const lastSent = state.placeCooldownByKey[coolKey] || 0;
      if (nowMs - lastSent >= PLACE_PUSH_COOLDOWN_MS) {
        state.placeCooldownByKey[coolKey] = nowMs;
        await dispatchMemberActivityEvent({
          userId,
          senderName,
          snapshot: {
            userId,
            memberName: senderName,
            kind: 'place',
            eventType: 'left',
            placeId: departedId,
            placeLabel: departedLabel,
            placeCategory: departedCategory,
            timestampMs: nowMs,
            lat,
            lng,
          },
          pushTitle: `🚶 ${firstName} left ${departedLabel}`,
          pushBody: `${senderName} just left ${departedLabel}. Tap to check live movement.`,
        });
      }
    }

    // Check arrival into a zone
    if (matchedInsideZone && state.activePlaceId !== matchedInsideZone.id) {
      state.activePlaceId = matchedInsideZone.id;
      state.activePlaceLabel = matchedInsideZone.label;
      state.activePlaceCategory = matchedInsideZone.category;
      state.arrivedAtMs = nowMs;

      const catStyle = getCategoryStyle(matchedInsideZone.category);
      const coolKey = `arrived:${matchedInsideZone.id}`;
      const lastSent = state.placeCooldownByKey[coolKey] || 0;
      if (nowMs - lastSent >= PLACE_PUSH_COOLDOWN_MS) {
        state.placeCooldownByKey[coolKey] = nowMs;
        await dispatchMemberActivityEvent({
          userId,
          senderName,
          snapshot: {
            userId,
            memberName: senderName,
            kind: 'place',
            eventType: 'arrived',
            placeId: matchedInsideZone.id,
            placeLabel: matchedInsideZone.label,
            placeCategory: matchedInsideZone.category,
            timestampMs: nowMs,
            lat,
            lng,
          },
          pushTitle: `${catStyle.emoji} ${firstName} arrived at ${matchedInsideZone.label}`,
          pushBody: `${senderName} has safely arrived at ${matchedInsideZone.label}.`,
        });
      }
    }
  }

  // 2. Speed / Movement Mode Detection (Walking vs Transportation)
  const accValid = typeof accuracyM !== 'number' || !Number.isFinite(accuracyM) || accuracyM <= 65;
  if (accValid) {
    const { mode: sampledMode, speedKmh, updatedSamples } = resolveFusedMovement(
      userId,
      {
        lat,
        lng,
        speedMs: typeof speedMs === 'number' && speedMs > 0 ? speedMs : 0,
        accuracyM: typeof accuracyM === 'number' ? accuracyM : 8,
        timestampMs: nowMs,
      },
      state.recentSamples
    );
    state.recentSamples = updatedSamples;
    if (sampledMode === state.candidateMovementMode) {
      state.candidateMovementCount += 1;
    } else {
      state.candidateMovementMode = sampledMode;
      state.candidateMovementCount = 1;
    }

    if (
      state.candidateMovementCount >= MOVEMENT_CONFIRM_SAMPLES &&
      sampledMode !== state.movementMode
    ) {
      state.movementMode = sampledMode;
      if (sampledMode === 'walking' || sampledMode === 'transport') {
        const lastModeSent = state.lastMovementPushByMode[sampledMode] || 0;
        if (nowMs - lastModeSent >= MOVEMENT_PUSH_COOLDOWN_MS) {
          state.lastMovementPushByMode[sampledMode] = nowMs;
          const isTransport = sampledMode === 'transport';
          await dispatchMemberActivityEvent({
            userId,
            senderName,
            snapshot: {
              userId,
              memberName: senderName,
              kind: 'movement',
              movementMode: sampledMode,
              speedKmh,
              timestampMs: nowMs,
              lat,
              lng,
            },
            pushTitle: isTransport
              ? `🚗 ${firstName} is in transportation`
              : `🚶 ${firstName} is walking`,
            pushBody: isTransport
              ? `${senderName} is traveling by vehicle (${speedKmh} km/h).`
              : `${senderName} is walking (${speedKmh} km/h).`,
          });
        }
      }
    }
  }

  await AsyncStorage.setItem(STORAGE_OWN_ACTIVITY_STATE, JSON.stringify(state)).catch(() => {});
}

export async function getMemberActivityMap(): Promise<Record<string, MemberActivitySnapshot>> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_MEMBER_ACTIVITY_MAP);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

export async function recordIncomingMemberActivity(
  payload: any
): Promise<Record<string, MemberActivitySnapshot>> {
  const map = await getMemberActivityMap();
  if (!payload?.user_id) return map;

  const snap: MemberActivitySnapshot = {
    userId: payload.user_id,
    memberName: payload.member_name,
    kind: payload.kind === 'place' ? 'place' : 'movement',
    eventType: payload.event_type,
    placeId: payload.place_id,
    placeLabel: payload.place_label,
    placeCategory: payload.place_category,
    movementMode: payload.movement_mode,
    speedKmh: typeof payload.speed_kmh === 'number' ? payload.speed_kmh : undefined,
    timestampMs: payload.timestamp ? Date.parse(payload.timestamp) || Date.now() : Date.now(),
    lat: payload.lat,
    lng: payload.lng,
  };
  map[payload.user_id] = snap;
  await AsyncStorage.setItem(STORAGE_MEMBER_ACTIVITY_MAP, JSON.stringify(map)).catch(() => {});
  return map;
}

/**
 * Reads the user's true persisted arrival timestamp (including offline arrivals).
 */
export async function getOwnActiveDwellState(userId: string): Promise<{
  placeId: string;
  label: string;
  category: PlaceCategory;
  arrivedAtMs: number;
} | null> {
  if (!userId) return null;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_OWN_ACTIVITY_STATE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OwnActivityPersistedState;
    if (
      parsed?.userId === userId &&
      parsed.activePlaceId &&
      parsed.activePlaceLabel &&
      typeof parsed.arrivedAtMs === 'number' &&
      Number.isFinite(parsed.arrivedAtMs)
    ) {
      return {
        placeId: parsed.activePlaceId,
        label: parsed.activePlaceLabel,
        category: parsed.activePlaceCategory || 'other',
        arrivedAtMs: parsed.arrivedAtMs,
      };
    }
  } catch {}
  return null;
}

/**
 * Tracks arrival dwell timestamps across all tracked Homes & Saved Places for all family members.
 * Serializes writes, protects persisted dwell entries before homes finish loading,
 * ignores coarse GPS fixes (>55m), and requires 2 consecutive outside checks before clearing.
 */
export function syncAllPlaceDwellMap(
  subjects: DwellSubject[],
  homes: FamilyHomeMarker[],
  ownPlaces: SavedPlace[],
  currentUserId?: string | null,
  options?: { homesReady?: boolean }
): Promise<{
  dwellMap: Record<string, PlaceDwellEntry>;
  recentLeftMap: Record<string, { label: string; category: PlaceCategory; leftAtMs: number }>;
}> {
  const run = async () => {
    let storedDwell: Record<string, PlaceDwellEntry> = {};
    try {
      const raw = await AsyncStorage.getItem(STORAGE_PLACE_DWELL_MAP);
      if (raw) storedDwell = JSON.parse(raw) || {};
    } catch {}

    // Never wipe persisted dwell timers before all family homes finish loading
    if (options?.homesReady === false) {
      const preserved: Record<string, PlaceDwellEntry> = {};
      for (const s of subjects) {
        if (storedDwell[s.key]) {
          preserved[s.key] = storedDwell[s.key];
        }
      }
      return { dwellMap: preserved, recentLeftMap: {} };
    }

    const allPlaces = currentUserId
      ? await getAllCirclePlaces(currentUserId).catch(() => ownPlaces)
      : ownPlaces;

    const nowMs = Date.now();
    const nextDwell: Record<string, PlaceDwellEntry> = {};
    const recentLeftMap: Record<string, { label: string; category: PlaceCategory; leftAtMs: number }> = {};

    for (const s of subjects) {
      if (!Number.isFinite(s.latitude) || !Number.isFinite(s.longitude)) continue;

      // Candidate zones: member's Home + ALL shared Circle Places added by any member
      const memberZones: TrackedZone[] = [];
      const matchedHome = homes.find((h) => (s.isSelf ? h.isSelf : h.userId === s.userId));
      if (matchedHome) {
        memberZones.push({
          id: `home:${matchedHome.userId}`,
          label: matchedHome.isSelf ? 'Home' : matchedHome.label.replace(/^'s\s+/, ' '),
          category: 'home',
          latitude: matchedHome.latitude,
          longitude: matchedHome.longitude,
          radiusMeters: normalizeZoneRadius(matchedHome.radiusMeters, PLACE_ARRIVE_RADIUS_M),
          color: '#4F46E5',
        });
      }
      for (const p of allPlaces) {
        if (p.category === 'home' && p.userId === s.userId) continue;
        memberZones.push({
          id: p.id,
          label: p.label,
          category: p.category,
          latitude: p.latitude,
          longitude: p.longitude,
          radiusMeters: normalizeZoneRadius(p.radiusMeters, PLACE_ARRIVE_RADIUS_M),
          color: p.color,
        });
      }

      let hit: TrackedZone | null = null;
      let bestD = Infinity;
      const prev = storedDwell[s.key];
      for (const z of memberZones) {
        const dist = calculateDistanceMeters(s.latitude, s.longitude, z.latitude, z.longitude);
        const limit =
          prev && prev.placeId === z.id
            ? Math.max(PLACE_LEAVE_RADIUS_M, z.radiusMeters + 45)
            : z.radiusMeters;
        if (dist <= limit && dist < bestD) {
          bestD = dist;
          hit = z;
        }
      }

      if (hit) {
        placeOutsideStreakMap[s.key] = 0;

        // Adopt the member's authoritative arrival timestamp if they were offline in this Place
        const validAuthArrival =
          typeof s.authoritativeArrivedAtMs === 'number' &&
          Number.isFinite(s.authoritativeArrivedAtMs) &&
          s.authoritativeArrivedAtMs <= nowMs &&
          nowMs - s.authoritativeArrivedAtMs <= 48 * 3600_000
            ? s.authoritativeArrivedAtMs
            : null;

        let resolvedArrivedAtMs = nowMs;
        if (prev && prev.placeId === hit.id) {
          resolvedArrivedAtMs =
            validAuthArrival && validAuthArrival < prev.arrivedAtMs
              ? validAuthArrival
              : prev.arrivedAtMs;
        } else if (validAuthArrival) {
          resolvedArrivedAtMs = validAuthArrival;
        }

        nextDwell[s.key] = {
          placeId: hit.id,
          label: hit.label,
          category: hit.category,
          arrivedAtMs: resolvedArrivedAtMs,
        };
      } else if (prev) {
        // Ignore coarse cold-start GPS fixes (>55m) and require 2 consecutive outside checks
        const isCoarseFix = typeof s.accuracy === 'number' && s.accuracy > 55;
        if (isCoarseFix) {
          nextDwell[s.key] = prev;
          continue;
        }

        const streak = (placeOutsideStreakMap[s.key] || 0) + 1;
        placeOutsideStreakMap[s.key] = streak;
        if (streak < 2) {
          nextDwell[s.key] = prev;
        } else {
          delete placeOutsideStreakMap[s.key];
          recentLeftMap[s.key] = {
            label: prev.label,
            category: prev.category,
            leftAtMs: nowMs,
          };
        }
      }
    }

    await AsyncStorage.setItem(STORAGE_PLACE_DWELL_MAP, JSON.stringify(nextDwell)).catch(() => {});
    return { dwellMap: nextDwell, recentLeftMap };
  };

  placeDwellSyncQueue = placeDwellSyncQueue.then(run, run);
  return placeDwellSyncQueue;
}

/**
 * Computes the complete live status, label, badge icon, and accent color for a family member
 * shown across avatar pins, floating map dialogues, member list cards, and action sheets.
 */
export function getMemberLiveActivityStatus(params: {
  userId?: string;
  latitude?: number;
  longitude?: number;
  accuracyM?: number | null;
  isSOS?: boolean;
  isOnline: boolean;
  updatedAt?: string | null;
  speedMs?: number | null;
  homeSinceMs?: number | null;
  placeDwell?: { placeId: string; label: string; category: PlaceCategory; arrivedAtMs: number } | null;
  recentActivity?: MemberActivitySnapshot | null;
  nowMs?: number;
}): MemberComputedStatus {
  const {
    userId,
    latitude,
    longitude,
    accuracyM,
    isSOS,
    isOnline,
    updatedAt,
    speedMs,
    homeSinceMs,
    placeDwell,
    recentActivity,
    nowMs = Date.now(),
  } = params;

  if (isSOS) {
    return {
      kind: 'sos',
      label: 'IN DANGER',
      subLabel: 'Emergency SOS Active',
      badgeKind: 'sos',
      badgeColor: '#DC2626',
      ioniconName: 'warning',
    };
  }

  // 1. At Home or At a Saved Place (School, Work, Hospital, etc.)
  const activePlaceCategory: PlaceCategory | null = placeDwell
    ? placeDwell.category
    : homeSinceMs
    ? 'home'
    : null;
  const activePlaceLabel = placeDwell
    ? placeDwell.label
    : homeSinceMs
    ? 'Home'
    : null;
  const activeArrivedMs = placeDwell?.arrivedAtMs ?? homeSinceMs ?? null;

  if (activePlaceCategory && activePlaceLabel && activeArrivedMs) {
    const catStyle = getCategoryStyle(activePlaceCategory);
    const justArrived =
      recentActivity?.kind === 'place' &&
      recentActivity.eventType === 'arrived' &&
      nowMs - recentActivity.timestampMs <= ARRIVED_BANNER_WINDOW_MS;

    return {
      kind: justArrived ? 'arrived_place' : 'at_place',
      label: justArrived
        ? `Arrived at ${activePlaceLabel}`
        : formatAtPlaceDuration(activePlaceLabel, activeArrivedMs, nowMs),
      subLabel: justArrived ? 'Just arrived' : undefined,
      badgeKind: catStyle.badgeKind,
      badgeColor: catStyle.color,
      ioniconName: catStyle.icon,
      placeLabel: activePlaceLabel,
      placeCategory: activePlaceCategory,
      arrivedAtMs: activeArrivedMs,
    };
  }

  // 2. Fused Movement / Speed Detection (Doppler + GPS displacement + recent movement hold)
  const parsedUpdatedMs = updatedAt ? Date.parse(updatedAt) || nowMs : nowMs;
  const fused =
    userId && typeof latitude === 'number' && typeof longitude === 'number'
      ? resolveFusedMovement(userId, {
          lat: latitude,
          lng: longitude,
          speedMs: typeof speedMs === 'number' && speedMs > 0 ? speedMs : 0,
          accuracyM: typeof accuracyM === 'number' ? accuracyM : 10,
          timestampMs: parsedUpdatedMs,
        })
      : classifyMovementSpeed(speedMs);

  let mode = fused.mode;
  let speedKmh = fused.speedKmh;

  // Fallback to recent movement broadcast if within 45s and speed sensor reported 0
  if (
    mode === 'stationary' &&
    isOnline &&
    recentActivity?.kind === 'movement' &&
    (recentActivity.movementMode === 'walking' || recentActivity.movementMode === 'transport') &&
    nowMs - recentActivity.timestampMs <= 45_000
  ) {
    mode = recentActivity.movementMode;
    speedKmh = recentActivity.speedKmh ?? (mode === 'transport' ? 18 : 4);
  }

  const recentLeftNote =
    recentActivity?.kind === 'place' &&
    recentActivity.eventType === 'left' &&
    recentActivity.placeLabel &&
    nowMs - recentActivity.timestampMs <= LEFT_BANNER_WINDOW_MS
      ? `Left ${recentActivity.placeLabel} ${formatAgoCompact(recentActivity.timestampMs, nowMs)}`
      : undefined;

  if (mode === 'transport') {
    return {
      kind: 'transport',
      label: `Transportation • ${speedKmh} km/h`,
      subLabel: recentLeftNote,
      badgeKind: 'transport',
      badgeColor: '#2563EB',
      ioniconName: 'car-sport',
      speedKmh,
    };
  }

  if (mode === 'walking') {
    return {
      kind: 'walking',
      label: `Walking • ${speedKmh} km/h`,
      subLabel: recentLeftNote,
      badgeKind: 'walking',
      badgeColor: '#059669',
      ioniconName: 'walk',
      speedKmh,
    };
  }

  // 3. Recent Departure from Home / School / Work
  if (recentLeftNote && recentActivity?.placeLabel) {
    return {
      kind: 'left_place',
      label: recentLeftNote,
      badgeKind: 'left',
      badgeColor: '#D97706',
      ioniconName: 'exit-outline',
      placeLabel: recentActivity.placeLabel,
      placeCategory: recentActivity.placeCategory,
    };
  }

  // 4. Active / Online vs Offline
  if (isOnline) {
    return {
      kind: 'active',
      label: 'Stationary • Active',
      badgeKind: 'active',
      badgeColor: '#16A34A',
      ioniconName: 'checkmark-circle',
    };
  }

  return {
    kind: 'offline',
    label: `Offline • ${formatFromAgo(updatedAt)}`,
    badgeKind: 'offline',
    badgeColor: '#64748B',
    ioniconName: 'cloud-offline',
  };
}
