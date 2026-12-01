import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { DeviceEventEmitter } from 'react-native';
import { supabase } from '../lib/supabase';
import { calculateDistanceMeters } from './RoutingService';

export const HOME_UPDATED_EVENT = 'ABUCAY_HOME_UPDATED';
const STORAGE_MY_HOME_PREFIX = '@abucay_my_home_v1_';
const STORAGE_PROMPT_SEEN_PREFIX = '@abucay_home_prompt_seen_v1_';
const STORAGE_PEER_HOMES_PREFIX = '@abucay_peer_homes_v1_';
const STORAGE_HOME_DWELL_KEY = '@abucay_home_dwell_v1';

let dwellSyncQueue: Promise<Record<string, number>> = Promise.resolve({});
const outsideTrackerMap: Record<string, { count: number; firstOutsideMs: number }> = {};

const HOME_LEAVE_CONFIRM_SAMPLES = 5;
const HOME_LEAVE_MIN_DURATION_MS = 25_000;

export const AT_HOME_RADIUS_METERS = 85;
const LEFT_HOME_HYSTERESIS_METERS = 125;
export const MIN_ZONE_RADIUS_METERS = 30;
export const MAX_ZONE_RADIUS_METERS = 1000;

export function normalizeZoneRadius(radius?: unknown, fallback: number = AT_HOME_RADIUS_METERS): number {
  const num = typeof radius === 'number' ? radius : Number(radius);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.round(Math.min(MAX_ZONE_RADIUS_METERS, Math.max(MIN_ZONE_RADIUS_METERS, num)));
}

export interface HomeDwellEntry {
  arrivedAtMs: number;
  homeLat: number;
  homeLng: number;
}

export interface UserHome {
  userId: string;
  ownerName: string;
  latitude: number;
  longitude: number;
  address: string;
  label: string;
  radiusMeters?: number;
  updatedAt: string;
}

export interface FamilyHomeMarker {
  userId: string;
  ownerName: string;
  label: string;
  address?: string;
  latitude: number;
  longitude: number;
  radiusMeters?: number;
  isSelf?: boolean;
  color?: string;
}

export interface AddressSuggestion {
  id: string;
  title: string;
  subtitle: string;
  fullAddress: string;
  latitude: number;
  longitude: number;
}

function isValidLatLng(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    (Math.abs(lat) > 0.0001 || Math.abs(lng) > 0.0001)
  );
}

export function formatShortOwnerHomeLabel(ownerName: string, isSelf: boolean): string {
  if (isSelf) return 'My Home';
  const first = (ownerName || 'Family').trim().split(/\s+/)[0] || 'Family';
  return first.endsWith('s') ? `${first}' Home` : `${first}'s Home`;
}

export async function getSavedUserHome(userId: string): Promise<UserHome | null> {
  if (!userId) return null;
  try {
    const raw = await AsyncStorage.getItem(`${STORAGE_MY_HOME_PREFIX}${userId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as UserHome;
      if (isValidLatLng(parsed?.latitude, parsed?.longitude)) {
        return parsed;
      }
    }
  } catch {}

  let dbHome: UserHome | null = null;
  try {
    const { data: userData } = await supabase
      .from('users')
      .select('id, name, home_lat, home_lng, home_address, home_label, home_updated_at')
      .eq('id', userId)
      .single();

    if (userData && isValidLatLng(userData.home_lat, userData.home_lng)) {
      dbHome = {
        userId,
        ownerName: userData.name || 'Me',
        latitude: Number(userData.home_lat),
        longitude: Number(userData.home_lng),
        address: userData.home_address || 'Home Location',
        label: userData.home_label || 'My Home',
        radiusMeters: AT_HOME_RADIUS_METERS,
        updatedAt: userData.home_updated_at || new Date().toISOString(),
      };
    }
  } catch {}

  // Recover from Supabase Auth user_metadata across reinstalls (even if public.users lacked home columns)
  let metaHome: UserHome | null = null;
  try {
    const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    let authUser = sessionData?.session?.user ?? null;
    if (!authUser || !isValidLatLng(authUser?.user_metadata?.home_lat, authUser?.user_metadata?.home_lng)) {
      const { data: userRes } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
      if (userRes?.user) authUser = userRes.user;
    }
    const m = authUser?.user_metadata;
    if (authUser?.id === userId && m && isValidLatLng(Number(m.home_lat), Number(m.home_lng))) {
      metaHome = {
        userId,
        ownerName: m.name || m.full_name || dbHome?.ownerName || 'Me',
        latitude: Number(m.home_lat),
        longitude: Number(m.home_lng),
        address: m.home_address || 'Home Location',
        label: m.home_label || 'My Home',
        radiusMeters: normalizeZoneRadius(m.home_radius_meters, AT_HOME_RADIUS_METERS),
        updatedAt: m.home_updated_at || new Date().toISOString(),
      };
    }
  } catch {}

  let chosen: UserHome | null = null;
  if (dbHome && metaHome) {
    const dbTs = Date.parse(dbHome.updatedAt) || 0;
    const metaTs = Date.parse(metaHome.updatedAt) || 0;
    chosen = metaTs >= dbTs ? metaHome : { ...dbHome, radiusMeters: metaHome.radiusMeters ?? dbHome.radiusMeters };
  } else {
    chosen = metaHome || dbHome;
  }

  if (chosen) {
    await AsyncStorage.setItem(`${STORAGE_MY_HOME_PREFIX}${userId}`, JSON.stringify(chosen)).catch(() => {});
    if (metaHome && !dbHome) {
      supabase
        .from('users')
        .update({
          home_lat: chosen.latitude,
          home_lng: chosen.longitude,
          home_address: chosen.address,
          home_label: chosen.label,
          home_updated_at: chosen.updatedAt,
        })
        .eq('id', userId)
        .then(() => {}, () => {});
    }
    return chosen;
  }

  return null;
}

export async function shouldShowInitialHomePrompt(
  userId: string,
  profileHomeLat?: number | null,
  profileHomeLng?: number | null
): Promise<boolean> {
  if (!userId) return false;
  if (isValidLatLng(profileHomeLat, profileHomeLng)) return false;

  const existing = await getSavedUserHome(userId);
  if (existing) return false;

  // Always prompt any signed-in user (new or existing) who has not set a Home yet
  return true;
}

export async function markHomePromptSeen(userId: string): Promise<void> {
  if (!userId) return;
  try {
    await AsyncStorage.setItem(`${STORAGE_PROMPT_SEEN_PREFIX}${userId}`, 'true');
  } catch {}
}

export async function reverseGeocodeCoordinates(lat: number, lng: number): Promise<string> {
  try {
    const nativeResults = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lng });
    if (nativeResults && nativeResults.length > 0) {
      const g = nativeResults[0];
      const parts = [g.name, g.street, g.district || g.subregion, g.city, g.region]
        .filter((p): p is string => Boolean(p && p.trim()))
        .filter((val, idx, arr) => arr.indexOf(val) === idx);
      if (parts.length > 0) {
        return parts.slice(0, 4).join(', ');
      }
    }
  } catch {}

  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        lat
      )}&lon=${encodeURIComponent(lng)}`,
      { headers: { 'User-Agent': 'AbucayGuardian/2.3.0' } }
    );
    if (res.ok) {
      const data = await res.json();
      if (typeof data?.display_name === 'string' && data.display_name.trim()) {
        return data.display_name.split(',').slice(0, 4).join(',').trim();
      }
    }
  } catch {}

  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

export async function searchAddresses(
  query: string,
  biasCoords?: { latitude: number; longitude: number } | null
): Promise<AddressSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  // 1. Primary: Nominatim OpenStreetMap search
  try {
    const params = new URLSearchParams({
      q: trimmed,
      format: 'jsonv2',
      addressdetails: '1',
      limit: '7',
    });
    if (biasCoords && isValidLatLng(biasCoords.latitude, biasCoords.longitude)) {
      const d = 0.45;
      params.set(
        'viewbox',
        `${biasCoords.longitude - d},${biasCoords.latitude + d},${biasCoords.longitude + d},${biasCoords.latitude - d}`
      );
    }

    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: {
        'User-Agent': 'AbucayGuardian/2.3.0',
        'Accept-Language': 'en',
      },
    });
    if (res.ok) {
      const items = (await res.json()) as any[];
      if (Array.isArray(items) && items.length > 0) {
        return items
          .map((item, idx) => {
            const lat = Number(item.lat);
            const lng = Number(item.lon);
            if (!isValidLatLng(lat, lng)) return null;
            const display = String(item.display_name || '');
            const chunks = display.split(',').map((s) => s.trim()).filter(Boolean);
            return {
              id: String(item.place_id || `nom-${idx}`),
              title: chunks[0] || item.name || trimmed,
              subtitle: chunks.slice(1, 4).join(', '),
              fullAddress: chunks.slice(0, 4).join(', ') || display,
              latitude: lat,
              longitude: lng,
            } as AddressSuggestion;
          })
          .filter((x): x is AddressSuggestion => Boolean(x));
      }
    }
  } catch {}

  // 2. Fallback: Photon geocoder
  try {
    const bias =
      biasCoords && isValidLatLng(biasCoords.latitude, biasCoords.longitude)
        ? `&lat=${biasCoords.latitude}&lon=${biasCoords.longitude}`
        : '';
    const res = await fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(trimmed)}&limit=7${bias}`
    );
    if (res.ok) {
      const json = await res.json();
      const features = Array.isArray(json?.features) ? json.features : [];
      return features
        .map((f: any, idx: number) => {
          const coords = f?.geometry?.coordinates;
          if (!Array.isArray(coords) || coords.length < 2) return null;
          const lng = Number(coords[0]);
          const lat = Number(coords[1]);
          if (!isValidLatLng(lat, lng)) return null;
          const p = f?.properties || {};
          const title = p.name || p.street || trimmed;
          const subtitle = [p.city || p.town || p.county, p.state, p.country]
            .filter(Boolean)
            .join(', ');
          return {
            id: String(p.osm_id || `pho-${idx}`),
            title,
            subtitle,
            fullAddress: [title, subtitle].filter(Boolean).join(', '),
            latitude: lat,
            longitude: lng,
          } as AddressSuggestion;
        })
        .filter((x: any): x is AddressSuggestion => Boolean(x));
    }
  } catch {}

  return [];
}

export async function cachePeerFamilyHome(
  currentUserId: string,
  peerHome: UserHome
): Promise<void> {
  if (!currentUserId || !peerHome?.userId || !isValidLatLng(peerHome.latitude, peerHome.longitude)) {
    return;
  }
  try {
    const key = `${STORAGE_PEER_HOMES_PREFIX}${currentUserId}`;
    const raw = await AsyncStorage.getItem(key);
    const map: Record<string, UserHome> = raw ? JSON.parse(raw) : {};
    map[peerHome.userId] = peerHome;
    await AsyncStorage.setItem(key, JSON.stringify(map));
  } catch {}
}

async function getCachedPeerHomes(currentUserId: string): Promise<Record<string, UserHome>> {
  try {
    const raw = await AsyncStorage.getItem(`${STORAGE_PEER_HOMES_PREFIX}${currentUserId}`);
    return raw ? (JSON.parse(raw) as Record<string, UserHome>) : {};
  } catch {
    return {};
  }
}

export async function saveUserHome(params: {
  userId: string;
  ownerName: string;
  latitude: number;
  longitude: number;
  address: string;
  label?: string;
  radiusMeters?: number;
}): Promise<UserHome> {
  const updatedAt = new Date().toISOString();
  const radiusMeters = normalizeZoneRadius(params.radiusMeters, AT_HOME_RADIUS_METERS);
  const home: UserHome = {
    userId: params.userId,
    ownerName: params.ownerName || 'Family Member',
    latitude: params.latitude,
    longitude: params.longitude,
    address: params.address || `${params.latitude.toFixed(5)}, ${params.longitude.toFixed(5)}`,
    label: params.label || 'My Home',
    radiusMeters,
    updatedAt,
  };

  await AsyncStorage.setItem(`${STORAGE_MY_HOME_PREFIX}${params.userId}`, JSON.stringify(home)).catch(() => {});
  await markHomePromptSeen(params.userId);

  // Sync & await Supabase auth metadata (survives reinstalls even without custom DB columns)
  try {
    await supabase.auth.updateUser({
      data: {
        home_lat: home.latitude,
        home_lng: home.longitude,
        home_address: home.address,
        home_label: home.label,
        home_radius_meters: home.radiusMeters,
        home_updated_at: home.updatedAt,
      },
    });
  } catch (err) {
    console.warn('[HomeService] auth user_metadata home sync note:', err);
  }

  // Sync to public.users table so all family members fetch it reliably
  try {
    const { error } = await supabase
      .from('users')
      .update({
        home_lat: home.latitude,
        home_lng: home.longitude,
        home_address: home.address,
        home_label: home.label,
        home_updated_at: home.updatedAt,
      })
      .eq('id', params.userId);

    if (error) {
      console.warn('[HomeService] users home update note:', error.message);
    }
  } catch {}

  // Broadcast live to connected family members on both ends
  try {
    await supabase.channel('family-broadcast').send({
      type: 'broadcast',
      event: 'home_updated',
      payload: home,
    });
  } catch {}

  DeviceEventEmitter.emit(HOME_UPDATED_EVENT, home);
  return home;
}

/**
 * Resolves Home markers for the signed-in user AND every connected family member.
 * Reads from Supabase `users` columns (when present), local cache, and peer broadcast cache.
 */
export async function fetchFamilyHomes(
  currentUserId: string,
  currentUserName: string,
  familyPeers: Array<{ memberUserId?: string | null; name: string; color?: string }>
): Promise<FamilyHomeMarker[]> {
  if (!currentUserId) return [];

  const peerIds = familyPeers
    .map((p) => p.memberUserId)
    .filter((id): id is string => Boolean(id && id !== currentUserId));

  const myLocal = await getSavedUserHome(currentUserId);
  const peerCached = await getCachedPeerHomes(currentUserId);
  const cachedPeerIds = Object.keys(peerCached).filter((id) => Boolean(id && id !== currentUserId));
  const allUserIds = Array.from(new Set([currentUserId, ...peerIds, ...cachedPeerIds]));

  const remoteByUserId: Record<string, UserHome> = {};

  try {
    const { data, error } = await supabase
      .from('users')
      .select('id, name, home_lat, home_lng, home_address, home_label, home_updated_at')
      .in('id', allUserIds);

    if (!error && Array.isArray(data)) {
      for (const row of data as any[]) {
        if (!isValidLatLng(row?.home_lat, row?.home_lng)) continue;
        const isSelf = row.id === currentUserId;
        const remoteHome: UserHome = {
          userId: row.id,
          ownerName: row.name || (isSelf ? currentUserName : 'Family Member'),
          latitude: Number(row.home_lat),
          longitude: Number(row.home_lng),
          address: row.home_address || 'Home Location',
          label: formatShortOwnerHomeLabel(row.name || 'Family', isSelf),
          updatedAt: row.home_updated_at || new Date().toISOString(),
        };
        remoteByUserId[row.id] = remoteHome;
        if (!isSelf) {
          cachePeerFamilyHome(currentUserId, remoteHome).catch(() => {});
        }
      }
    }
  } catch {}

  const markers: FamilyHomeMarker[] = [];

  for (const uid of allUserIds) {
    const isSelf = uid === currentUserId;
    const peerInfo = familyPeers.find((p) => p.memberUserId === uid);
    const remote = remoteByUserId[uid];
    const cached = isSelf ? myLocal : peerCached[uid];

    let chosen: UserHome | null = null;
    if (remote && cached) {
      const rTs = Date.parse(remote.updatedAt) || 0;
      const cTs = Date.parse(cached.updatedAt) || 0;
      chosen = cTs > rTs ? cached : remote;
    } else {
      chosen = remote || cached || null;
    }

    if (!chosen || !isValidLatLng(chosen.latitude, chosen.longitude)) continue;

    const ownerName = isSelf
      ? currentUserName || chosen.ownerName || 'You'
      : peerInfo?.name || chosen.ownerName || 'Family Member';

    markers.push({
      userId: uid,
      ownerName,
      label: formatShortOwnerHomeLabel(ownerName, isSelf),
      address: chosen.address,
      latitude: chosen.latitude,
      longitude: chosen.longitude,
      radiusMeters: normalizeZoneRadius(chosen.radiusMeters ?? cached?.radiusMeters, AT_HOME_RADIUS_METERS),
      isSelf,
      color: isSelf ? '#4F46E5' : peerInfo?.color || '#0D9488',
    });
  }

  return markers;
}

/**
 * Formats how long a family member has been at their home (e.g., "At home for 18 mins",
 * "At home for 2 hrs 15 mins") cleanly like Life360.
 */
export function formatAtHomeDuration(sinceMs: number, nowMs: number = Date.now()): string {
  const diffMs = Math.max(0, nowMs - sinceMs);
  const totalMins = Math.floor(diffMs / 60_000);
  if (totalMins < 1) return 'At home for <1 min';
  if (totalMins < 60) {
    return totalMins === 1 ? 'At home for 1 min' : `At home for ${totalMins} mins`;
  }
  const totalHours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (totalHours < 24) {
    const hrLabel = totalHours === 1 ? '1 hr' : `${totalHours} hrs`;
    if (remMins === 0 || totalHours >= 10) {
      return `At home for ${hrLabel}`;
    }
    return `At home for ${hrLabel} ${remMins} min${remMins === 1 ? '' : 's'}`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  if (remHours === 0) {
    return `At home for ${days} day${days === 1 ? '' : 's'}`;
  }
  return `At home for ${days}d ${remHours}h`;
}

export interface DwellSubject {
  key: string;
  userId: string;
  latitude: number;
  longitude: number;
  accuracy?: number;
  lastUpdated?: string;
  isSelf?: boolean;
  /** Authoritative arrival timestamp synced from the member's own device */
  authoritativeArrivedAtMs?: number | null;
}

/**
 * Updates persisted dwell-time tracking for every family member near their set Home.
 * Preserves arrival timestamps across restarts, serializes writes, ignores coarse fixes (>55m),
 * and requires 2 consecutive outside checks before clearing once outside hysteresis.
 */
export function syncHomeDwellMap(
  subjects: DwellSubject[],
  homes: FamilyHomeMarker[],
  options?: { homesReady?: boolean }
): Promise<Record<string, number>> {
  const run = async (): Promise<Record<string, number>> => {
    let stored: Record<string, HomeDwellEntry> = {};
    try {
      const raw = await AsyncStorage.getItem(STORAGE_HOME_DWELL_KEY);
      if (raw) stored = JSON.parse(raw) || {};
    } catch {}

    // Never wipe persisted dwell timers before all family homes finish loading or when subjects are empty
    if (options?.homesReady === false || subjects.length === 0) {
      const preserved: Record<string, number> = {};
      for (const [k, entry] of Object.entries(stored)) {
        if (entry?.arrivedAtMs) {
          preserved[k] = entry.arrivedAtMs;
        }
      }
      return preserved;
    }

    const now = Date.now();
    let dirty = false;
    const result: Record<string, number> = {};

    for (const s of subjects) {
      if (!isValidLatLng(s.latitude, s.longitude)) continue;

      const matchedHome = homes.find((h) => (s.isSelf ? h.isSelf : h.userId === s.userId));
      if (!matchedHome || !isValidLatLng(matchedHome.latitude, matchedHome.longitude)) {
        // Keep existing dwell entry if peer's home hasn't resolved yet
        if (stored[s.key]?.arrivedAtMs) {
          result[s.key] = stored[s.key].arrivedAtMs;
        }
        continue;
      }

      const dist = calculateDistanceMeters(
        s.latitude,
        s.longitude,
        matchedHome.latitude,
        matchedHome.longitude
      );

      const existing = stored[s.key];
      const sameHome =
        existing &&
        calculateDistanceMeters(
          existing.homeLat,
          existing.homeLng,
          matchedHome.latitude,
          matchedHome.longitude
        ) <= 50;

      const homeRadius = normalizeZoneRadius(matchedHome.radiusMeters, AT_HOME_RADIUS_METERS);
      const accBufferM =
        typeof s.accuracy === 'number' && Number.isFinite(s.accuracy) && s.accuracy > 0
          ? Math.min(s.accuracy, 25)
          : 10;
      const leaveRadius = Math.max(LEFT_HOME_HYSTERESIS_METERS, homeRadius + 55);

      const validAuthArrival =
        typeof s.authoritativeArrivedAtMs === 'number' &&
        Number.isFinite(s.authoritativeArrivedAtMs) &&
        s.authoritativeArrivedAtMs <= now + 5 * 60_000 &&
        now - s.authoritativeArrivedAtMs <= 48 * 3600_000
          ? Math.min(s.authoritativeArrivedAtMs, now)
          : null;

      if (dist <= homeRadius + accBufferM || (sameHome && dist <= leaveRadius)) {
        delete outsideTrackerMap[s.key];
        if (sameHome && existing) {
          const earliest = Math.min(existing.arrivedAtMs, validAuthArrival ?? Infinity);
          if (earliest < existing.arrivedAtMs) {
            stored[s.key] = { ...existing, arrivedAtMs: earliest };
            dirty = true;
          }
          result[s.key] = earliest;
        } else {
          const parsedUpdated = s.lastUpdated ? Date.parse(s.lastUpdated) : NaN;
          const fallbackMs =
            Number.isFinite(parsedUpdated) && parsedUpdated <= now && now - parsedUpdated <= 24 * 3600_000
              ? parsedUpdated
              : now;
          let seededAt = validAuthArrival;
          if (!seededAt) {
            const { resolveHistoricalArrivalMs } = require('./ActivityTelemetryService');
            seededAt = await resolveHistoricalArrivalMs({
              userId: s.userId,
              zoneLat: matchedHome.latitude,
              zoneLng: matchedHome.longitude,
              leaveRadiusMeters: leaveRadius,
              fallbackMs,
              placeId: `home:${matchedHome.userId}`,
            });
          }
          stored[s.key] = {
            arrivedAtMs: seededAt ?? fallbackMs,
            homeLat: matchedHome.latitude,
            homeLng: matchedHome.longitude,
          };
          result[s.key] = seededAt ?? fallbackMs;
          dirty = true;
        }
      } else if (existing) {
        // Ignore indoor/noisy fixes (>35m accuracy) so stationary drift never resets timers
        const isNoisyFix = typeof s.accuracy === 'number' && s.accuracy > 35;
        if (isNoisyFix) {
          result[s.key] = existing.arrivedAtMs;
          continue;
        }

        const tracker = outsideTrackerMap[s.key] || { count: 0, firstOutsideMs: now };
        tracker.count += 1;
        outsideTrackerMap[s.key] = tracker;

        const outsideDurationMs = now - tracker.firstOutsideMs;
        if (
          tracker.count < HOME_LEAVE_CONFIRM_SAMPLES ||
          outsideDurationMs < HOME_LEAVE_MIN_DURATION_MS
        ) {
          result[s.key] = existing.arrivedAtMs;
        } else {
          delete stored[s.key];
          delete outsideTrackerMap[s.key];
          dirty = true;
        }
      }
    }

    if (dirty) {
      await AsyncStorage.setItem(STORAGE_HOME_DWELL_KEY, JSON.stringify(stored)).catch(() => {});
    }

    return result;
  };

  dwellSyncQueue = dwellSyncQueue.then(run, run);
  return dwellSyncQueue;
}

/**
 * Returns ALL homes belonging to this user AND every family circle member,
 * loading from cache first then refreshing from Supabase in the background.
 * Safe to call from background tasks and headless task managers.
 */
export async function getAllCircleHomes(currentUserId: string): Promise<UserHome[]> {
  if (!currentUserId) return [];
  const results: UserHome[] = [];

  const own = await getSavedUserHome(currentUserId).catch(() => null);
  if (own && isValidLatLng(own.latitude, own.longitude)) {
    results.push(own);
  }

  const peerMap = await getCachedPeerHomes(currentUserId);
  for (const h of Object.values(peerMap)) {
    if (h && isValidLatLng(h.latitude, h.longitude) && !results.some((r) => r.userId === h.userId)) {
      results.push(h);
    }
  }

  // Refresh from Supabase in case a peer added/updated their Home while this app was closed
  try {
    const { data: links } = await supabase
      .from('family_members')
      .select('user_id, member_user_id')
      .or(`user_id.eq.${currentUserId},member_user_id.eq.${currentUserId}`);

    const peerIds = Array.from(
      new Set(
        (links || [])
          .flatMap((r: any) => [r.user_id, r.member_user_id])
          .filter((id: any): id is string => Boolean(id && id !== currentUserId))
      )
    );

    if (peerIds.length > 0) {
      const { data: usersRows } = await supabase
        .from('users')
        .select('id, name, home_lat, home_lng, home_address, home_label, home_updated_at')
        .in('id', peerIds);

      for (const row of usersRows || []) {
        if (!isValidLatLng(row?.home_lat, row?.home_lng)) continue;
        const peerHome: UserHome = {
          userId: row.id,
          ownerName: row.name || 'Family Member',
          latitude: Number(row.home_lat),
          longitude: Number(row.home_lng),
          address: row.home_address || 'Home Location',
          label: formatShortOwnerHomeLabel(row.name || 'Family', false),
          updatedAt: row.home_updated_at || new Date().toISOString(),
        };
        await cachePeerFamilyHome(currentUserId, peerHome);
        const idx = results.findIndex((r) => r.userId === peerHome.userId);
        if (idx >= 0) results[idx] = peerHome;
        else results.push(peerHome);
      }
    }
  } catch {}

  return results;
}
