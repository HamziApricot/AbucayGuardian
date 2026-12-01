import AsyncStorage from '@react-native-async-storage/async-storage';
import { DeviceEventEmitter } from 'react-native';
import { supabase } from '../lib/supabase';
import { saveUserHome, normalizeZoneRadius, AT_HOME_RADIUS_METERS } from './HomeService';

export const PLACES_UPDATED_EVENT = 'ABUCAY_SAVED_PLACES_UPDATED';
export const DEFAULT_PLACE_RADIUS_METERS = AT_HOME_RADIUS_METERS;
const STORAGE_SAVED_PLACES_PREFIX = '@abucay_saved_places_v1_';
const STORAGE_PEER_PLACES_PREFIX = '@abucay_peer_places_v1_';

export type PlaceCategory = 'school' | 'work' | 'home' | 'hospital' | 'church' | 'other';

export interface SavedPlace {
  id: string;
  userId: string;
  ownerName?: string;
  category: PlaceCategory;
  label: string;
  address: string;
  latitude: number;
  longitude: number;
  radiusMeters?: number;
  color: string;
  updatedAt: string;
}

export interface PlacePreset {
  category: PlaceCategory;
  title: string;
  subtitle: string;
  icon: string;
  color: string;
  defaultLabel: string;
}

export const PLACE_PRESETS: PlacePreset[] = [
  {
    category: 'school',
    title: 'School',
    subtitle: 'Campus, college, or daycare',
    icon: 'school',
    color: '#7C3AED',
    defaultLabel: 'School',
  },
  {
    category: 'work',
    title: 'Work',
    subtitle: 'Office, shop, or workplace',
    icon: 'briefcase',
    color: '#0284C7',
    defaultLabel: 'Work',
  },
  {
    category: 'home',
    title: 'Home',
    subtitle: 'Updates your shared Home pin',
    icon: 'home',
    color: '#4F46E5',
    defaultLabel: 'My Home',
  },
  {
    category: 'hospital',
    title: 'Clinic / Hospital',
    subtitle: 'Medical or family health hub',
    icon: 'medkit',
    color: '#DC2626',
    defaultLabel: 'Hospital',
  },
  {
    category: 'church',
    title: 'Church / Hub',
    subtitle: 'Parish, hall, or meeting point',
    icon: 'business',
    color: '#0D9488',
    defaultLabel: 'Meeting Hub',
  },
  {
    category: 'other',
    title: 'Custom Place',
    subtitle: 'Gym, relative house, or favorite spot',
    icon: 'bookmark',
    color: '#D97706',
    defaultLabel: 'Saved Place',
  },
];

export function getPresetForCategory(category: PlaceCategory): PlacePreset {
  return PLACE_PRESETS.find((p) => p.category === category) || PLACE_PRESETS[PLACE_PRESETS.length - 1];
}

function isValidPlaceCoord(lat: unknown, lng: unknown): boolean {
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

export async function getSavedPlaces(userId: string): Promise<SavedPlace[]> {
  if (!userId) return [];
  const key = `${STORAGE_SAVED_PLACES_PREFIX}${userId}`;
  try {
    const raw = await AsyncStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (p: any) =>
            p &&
            typeof p.id === 'string' &&
            isValidPlaceCoord(p.latitude, p.longitude)
        );
      }
    }
  } catch {}

  try {
    const { data } = await supabase.auth.getUser();
    const metaPlaces = data?.user?.user_metadata?.saved_places;
    if (Array.isArray(metaPlaces) && metaPlaces.length > 0) {
      const valid = metaPlaces.filter(
        (p: any) => p && typeof p.id === 'string' && isValidPlaceCoord(p.latitude, p.longitude)
      );
      if (valid.length > 0) {
        await AsyncStorage.setItem(key, JSON.stringify(valid)).catch(() => {});
        return valid;
      }
    }
  } catch {}

  return [];
}

export async function saveUserPlace(params: {
  id?: string;
  userId: string;
  ownerName: string;
  category: PlaceCategory;
  label: string;
  address: string;
  latitude: number;
  longitude: number;
  radiusMeters?: number;
}): Promise<SavedPlace | null> {
  if (!params.userId || !isValidPlaceCoord(params.latitude, params.longitude)) {
    return null;
  }

  const preset = getPresetForCategory(params.category);
  const trimmedLabel = (params.label || preset.defaultLabel).trim().slice(0, 28) || preset.defaultLabel;
  const cleanAddress = (params.address || `${params.latitude.toFixed(5)}, ${params.longitude.toFixed(5)}`).trim();
  const radiusMeters = normalizeZoneRadius(params.radiusMeters, DEFAULT_PLACE_RADIUS_METERS);
  const updatedAt = new Date().toISOString();

  // Keep Home places unified with HomeService so family sharing & At-Home dwell badges stay synced
  if (params.category === 'home') {
    await saveUserHome({
      userId: params.userId,
      ownerName: params.ownerName,
      latitude: params.latitude,
      longitude: params.longitude,
      address: cleanAddress,
      label: trimmedLabel,
      radiusMeters,
    });
    const syntheticHomePlace: SavedPlace = {
      id: `home-${params.userId}`,
      userId: params.userId,
      category: 'home',
      label: trimmedLabel,
      address: cleanAddress,
      latitude: params.latitude,
      longitude: params.longitude,
      radiusMeters,
      color: preset.color,
      updatedAt,
    };
    DeviceEventEmitter.emit(PLACES_UPDATED_EVENT, syntheticHomePlace);
    return syntheticHomePlace;
  }

  const place: SavedPlace = {
    id: params.id || `place_${params.category}_${Date.now()}`,
    userId: params.userId,
    ownerName: params.ownerName || 'Family Member',
    category: params.category,
    label: trimmedLabel,
    address: cleanAddress,
    latitude: params.latitude,
    longitude: params.longitude,
    radiusMeters,
    color: preset.color,
    updatedAt,
  };

  // Persist to shared Supabase table so offline/closed family apps fetch it on open
  try {
    const { error } = await supabase
      .from('family_places')
      .upsert(
        {
          id: place.id,
          user_id: place.userId,
          owner_name: place.ownerName,
          category: place.category,
          label: place.label,
          address: place.address,
          latitude: place.latitude,
          longitude: place.longitude,
          radius_meters: place.radiusMeters,
          color: place.color,
          updated_at: place.updatedAt,
        },
        { onConflict: 'id' }
      );

    if (error) {
      const latestOwn = await getSavedPlaces(params.userId);
      await supabase
        .from('users')
        .update({ saved_places: [place, ...latestOwn.filter((p) => p.id !== place.id)] })
        .eq('id', params.userId);
    }
  } catch {}

  const existing = await getSavedPlaces(params.userId);
  const updatedList = [place, ...existing.filter((p) => p.id !== place.id)];

  await AsyncStorage.setItem(
    `${STORAGE_SAVED_PLACES_PREFIX}${params.userId}`,
    JSON.stringify(updatedList)
  ).catch(() => {});

  try {
    await supabase.auth.updateUser({
      data: { saved_places: updatedList },
    });
  } catch {}

  supabase
    .channel('family-broadcast')
    .send({
      type: 'broadcast',
      event: 'places_updated',
      payload: {
        user_id: params.userId,
        places: updatedList,
      },
    })
    .catch(() => {});

  DeviceEventEmitter.emit(PLACES_UPDATED_EVENT, updatedList);
  return place;
}

export async function cachePeerSavedPlaces(
  currentUserId: string,
  peerUserId: string,
  places: SavedPlace[]
): Promise<void> {
  if (!currentUserId || !peerUserId || !Array.isArray(places)) return;
  try {
    const key = `${STORAGE_PEER_PLACES_PREFIX}${currentUserId}`;
    const raw = await AsyncStorage.getItem(key);
    const map: Record<string, SavedPlace[]> = raw ? JSON.parse(raw) : {};
    map[peerUserId] = places.filter((p) => p && isValidPlaceCoord(p.latitude, p.longitude));
    await AsyncStorage.setItem(key, JSON.stringify(map));
  } catch {}
}

export async function getCachedPeerSavedPlaces(currentUserId: string): Promise<SavedPlace[]> {
  if (!currentUserId) return [];
  try {
    const raw = await AsyncStorage.getItem(`${STORAGE_PEER_PLACES_PREFIX}${currentUserId}`);
    if (!raw) return [];
    const map = JSON.parse(raw) as Record<string, SavedPlace[]>;
    return Object.values(map).flat().filter((p) => p && isValidPlaceCoord(p.latitude, p.longitude));
  } catch {
    return [];
  }
}

export async function deleteUserPlace(userId: string, placeId: string): Promise<SavedPlace[]> {
  if (!userId || !placeId) return [];
  const existing = await getSavedPlaces(userId);
  const updatedList = existing.filter((p) => p.id !== placeId);

  supabase.from('family_places').delete().eq('id', placeId).then(() => {}, () => {});

  await AsyncStorage.setItem(
    `${STORAGE_SAVED_PLACES_PREFIX}${userId}`,
    JSON.stringify(updatedList)
  ).catch(() => {});

  try {
    await supabase.auth.updateUser({
      data: { saved_places: updatedList },
    });
  } catch {}

  supabase
    .channel('family-broadcast')
    .send({
      type: 'broadcast',
      event: 'places_updated',
      payload: {
        user_id: userId,
        places: updatedList,
      },
    })
    .catch(() => {});

  DeviceEventEmitter.emit(PLACES_UPDATED_EVENT, updatedList);
  return updatedList;
}

/**
 * Loads the current user's places AND all family members' shared places
 * from Supabase + local peer cache.
 */
export async function getAllCirclePlaces(
  currentUserId: string,
  peerUserIds: string[] = []
): Promise<SavedPlace[]> {
  if (!currentUserId) return [];

  const ownPlaces = await getSavedPlaces(currentUserId);
  const cachedPeerPlaces = await getCachedPeerSavedPlaces(currentUserId);

  let resolvedPeerIds = peerUserIds.filter((id) => Boolean(id && id !== currentUserId));
  if (resolvedPeerIds.length === 0) {
    try {
      const { data: links } = await supabase
        .from('family_members')
        .select('user_id, member_user_id')
        .or(`user_id.eq.${currentUserId},member_user_id.eq.${currentUserId}`);

      resolvedPeerIds = Array.from(
        new Set(
          (links || [])
            .flatMap((r: any) => [r.user_id, r.member_user_id])
            .filter((id: any): id is string => Boolean(id && id !== currentUserId))
        )
      );
    } catch {}
  }

  const allIds = Array.from(new Set([currentUserId, ...resolvedPeerIds]));
  let remotePlaces: SavedPlace[] = [];
  try {
    const { data, error } = await supabase
      .from('family_places')
      .select('*')
      .in('user_id', allIds);

    if (!error && Array.isArray(data)) {
      remotePlaces = data
        .filter((row: any) => isValidPlaceCoord(Number(row.latitude), Number(row.longitude)))
        .map((row: any) => ({
          id: String(row.id),
          userId: String(row.user_id),
          ownerName: row.owner_name || 'Family Member',
          category: (row.category as PlaceCategory) || 'other',
          label: row.label || 'Saved Place',
          address: row.address || '',
          latitude: Number(row.latitude),
          longitude: Number(row.longitude),
          radiusMeters: normalizeZoneRadius(row.radius_meters, DEFAULT_PLACE_RADIUS_METERS),
          color: row.color || getPresetForCategory(row.category || 'other').color,
          updatedAt: row.updated_at || new Date().toISOString(),
        }));

      const byPeer: Record<string, SavedPlace[]> = {};
      for (const p of remotePlaces) {
        if (p.userId !== currentUserId) {
          byPeer[p.userId] = [...(byPeer[p.userId] || []), p];
        }
      }
      for (const [peerId, list] of Object.entries(byPeer)) {
        await cachePeerSavedPlaces(currentUserId, peerId, list);
      }
    } else {
      // Fallback: read users.saved_places JSONB
      const { data: userRows } = await supabase
        .from('users')
        .select('id, saved_places')
        .in('id', allIds);

      for (const u of (userRows as any[]) || []) {
        if (Array.isArray(u.saved_places)) {
          for (const p of u.saved_places) {
            if (isValidPlaceCoord(Number(p.latitude), Number(p.longitude))) {
              remotePlaces.push({
                ...p,
                userId: u.id,
                radiusMeters: normalizeZoneRadius(p.radiusMeters, DEFAULT_PLACE_RADIUS_METERS),
              });
            }
          }
        }
      }
    }
  } catch {}

  const mergedMap = new Map<string, SavedPlace>();
  for (const p of [...cachedPeerPlaces, ...ownPlaces, ...remotePlaces]) {
    const existing = mergedMap.get(p.id);
    if (!existing || Date.parse(p.updatedAt) >= Date.parse(existing.updatedAt)) {
      mergedMap.set(p.id, p);
    }
  }

  return Array.from(mergedMap.values());
}
