import AsyncStorage from '@react-native-async-storage/async-storage';
import { DeviceEventEmitter } from 'react-native';
import { supabase } from '../lib/supabase';
import { calculateDistanceMeters } from './RoutingService';

export type LocationUpdateSource =
  | 'initial_fix'
  | 'watch_position'
  | 'heartbeat_20s'
  | 'background_task'
  | 'manual_share';

export interface LocationUpdateResearchRecord {
  id: string;
  user_id: string;
  source: LocationUpdateSource;
  start_timestamp: string;
  end_timestamp: string;
  processing_ms: number;
  prev_updated_at: string | null;
  new_updated_at: string;
  interval_elapsed_ms: number | null;
  prev_lat: number | null;
  prev_lng: number | null;
  lat: number;
  lng: number;
  distance_moved_m: number | null;
  accuracy: number | null;
  speed: number | null;
}

export const LOCATION_UPDATE_RESEARCH_EVENT = 'ABUCAY_LOCATION_UPDATE_RESEARCH';
const STORAGE_RESEARCH_LOGS_KEY = '@abucay_location_update_research_logs_v1';
const MAX_LOCAL_RESEARCH_LOGS = 500;

let lastTrackedIntervalState: {
  userId: string;
  lat: number;
  lng: number;
  updatedAtMs: number;
  updatedAtIso: string;
} | null = null;

/**
 * Records the start and end timestamps of a location update interval that updated
 * the user's location timestamp, persisting to both local AsyncStorage and Supabase.
 */
export async function recordLocationUpdateInterval(params: {
  userId: string;
  source: LocationUpdateSource;
  startTimestampMs: number;
  endTimestampMs: number;
  newUpdatedAtIso: string;
  lat: number;
  lng: number;
  accuracy?: number | null;
  speed?: number | null;
}): Promise<LocationUpdateResearchRecord | null> {
  const {
    userId,
    source,
    startTimestampMs,
    endTimestampMs,
    newUpdatedAtIso,
    lat,
    lng,
    accuracy = null,
    speed = null,
  } = params;

  if (!userId || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const newUpdatedAtMs = Date.parse(newUpdatedAtIso) || endTimestampMs;
  const prev =
    lastTrackedIntervalState && lastTrackedIntervalState.userId === userId
      ? lastTrackedIntervalState
      : null;

  const distanceMovedM = prev
    ? Math.round(calculateDistanceMeters(prev.lat, prev.lng, lat, lng) * 100) / 100
    : null;
  const intervalElapsedMs = prev ? Math.max(0, newUpdatedAtMs - prev.updatedAtMs) : null;

  const record: LocationUpdateResearchRecord = {
    id: `${userId}_${endTimestampMs}_${Math.random().toString(36).slice(2, 8)}`,
    user_id: userId,
    source,
    start_timestamp: new Date(startTimestampMs).toISOString(),
    end_timestamp: new Date(endTimestampMs).toISOString(),
    processing_ms: Math.max(0, endTimestampMs - startTimestampMs),
    prev_updated_at: prev ? prev.updatedAtIso : null,
    new_updated_at: newUpdatedAtIso,
    interval_elapsed_ms: intervalElapsedMs,
    prev_lat: prev ? prev.lat : null,
    prev_lng: prev ? prev.lng : null,
    lat,
    lng,
    distance_moved_m: distanceMovedM,
    accuracy: typeof accuracy === 'number' && Number.isFinite(accuracy) ? accuracy : null,
    speed: typeof speed === 'number' && Number.isFinite(speed) ? speed : null,
  };

  lastTrackedIntervalState = {
    userId,
    lat,
    lng,
    updatedAtMs: newUpdatedAtMs,
    updatedAtIso: newUpdatedAtIso,
  };

  // Persist locally on the app
  try {
    const raw = await AsyncStorage.getItem(STORAGE_RESEARCH_LOGS_KEY);
    const existing: LocationUpdateResearchRecord[] = raw ? JSON.parse(raw) : [];
    const next = [record, ...(Array.isArray(existing) ? existing : [])].slice(0, MAX_LOCAL_RESEARCH_LOGS);
    await AsyncStorage.setItem(STORAGE_RESEARCH_LOGS_KEY, JSON.stringify(next));
  } catch {}

  DeviceEventEmitter.emit(LOCATION_UPDATE_RESEARCH_EVENT, record);

  // Persist to Supabase for research queries (non-blocking)
  try {
    await supabase.from('location_update_logs').insert({
      user_id: record.user_id,
      source: record.source,
      start_timestamp: record.start_timestamp,
      end_timestamp: record.end_timestamp,
      processing_ms: record.processing_ms,
      prev_updated_at: record.prev_updated_at,
      new_updated_at: record.new_updated_at,
      interval_elapsed_ms: record.interval_elapsed_ms,
      prev_lat: record.prev_lat,
      prev_lng: record.prev_lng,
      lat: record.lat,
      lng: record.lng,
      distance_moved_m: record.distance_moved_m,
      accuracy: record.accuracy,
      speed: record.speed,
    });
  } catch {}

  return record;
}

/**
 * Fetches locally stored location update interval records (newest first).
 */
export async function getLocalLocationUpdateLogs(
  limit: number = 100
): Promise<LocationUpdateResearchRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_RESEARCH_LOGS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * Fetches location update interval records from Supabase (falls back to local logs if offline/table missing).
 */
export async function fetchLocationUpdateResearchLogs(
  userId?: string,
  limit: number = 100
): Promise<LocationUpdateResearchRecord[]> {
  try {
    let query = supabase
      .from('location_update_logs')
      .select('*')
      .order('end_timestamp', { ascending: false })
      .limit(limit);

    if (userId) {
      query = query.eq('user_id', userId);
    }

    const { data, error } = await query;
    if (!error && Array.isArray(data) && data.length > 0) {
      return data as LocationUpdateResearchRecord[];
    }
  } catch {}

  return getLocalLocationUpdateLogs(limit);
}

/**
 * Clears locally cached research logs.
 */
export async function clearLocalLocationUpdateLogs(): Promise<void> {
  await AsyncStorage.removeItem(STORAGE_RESEARCH_LOGS_KEY).catch(() => {});
}
