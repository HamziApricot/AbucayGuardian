import { useEffect, useRef, useState } from 'react';
import type { FamilyMember3D } from '../components/FamilyMap3D';
import { calculateDistanceMeters } from '../services/RoutingService';

const isValidLngLat = (lng: unknown, lat: unknown): lng is number =>
  typeof lng === 'number' &&
  typeof lat === 'number' &&
  Number.isFinite(lng) &&
  Number.isFinite(lat) &&
  Math.abs(lng) <= 180 &&
  Math.abs(lat) <= 90;

interface MemberTrackState {
  startLng: number;
  startLat: number;
  targetLng: number;
  targetLat: number;
  startMs: number;
  durationMs: number;
  lastFixReceivedMs: number;
  lastServerUpdatedMs: number;
}

/**
 * Continuously interpolates member coordinates across each GPS update interval
 * so avatars glide smoothly at 60fps without 420ms stop-and-go jerks.
 */
export function useAdaptiveMemberCoordinates(
  members: FamilyMember3D[]
): Record<string, [number, number]> {
  const [coords, setCoords] = useState<Record<string, [number, number]>>(() => {
    const initial: Record<string, [number, number]> = {};
    for (const m of members) {
      if (isValidLngLat(m.longitude, m.latitude)) {
        initial[m.id] = [m.longitude, m.latitude];
      }
    }
    return initial;
  });

  const currentPosRef = useRef<Record<string, [number, number]>>({});
  const tracksRef = useRef<Record<string, MemberTrackState>>({});
  const rafRef = useRef<number>(0);

  useEffect(() => {
    const now = Date.now();
    let needsImmediateFlush = false;
    let hasActiveGlides = false;

    for (const m of members) {
      if (!isValidLngLat(m.longitude, m.latitude)) continue;

      const serverTs = m.lastUpdated ? Date.parse(m.lastUpdated) || now : now;
      const existingPos = currentPosRef.current[m.id];
      const existingTrack = tracksRef.current[m.id];

      // First fix for this member: snap immediately
      if (!existingPos || !existingTrack) {
        currentPosRef.current[m.id] = [m.longitude, m.latitude];
        tracksRef.current[m.id] = {
          startLng: m.longitude,
          startLat: m.latitude,
          targetLng: m.longitude,
          targetLat: m.latitude,
          startMs: now,
          durationMs: 1800,
          lastFixReceivedMs: now,
          lastServerUpdatedMs: serverTs,
        };
        needsImmediateFlush = true;
        continue;
      }

      // Ignore stale out-of-order packets from slower HTTP polls
      if (serverTs + 1500 < existingTrack.lastServerUpdatedMs) {
        continue;
      }

      const distFromTarget = calculateDistanceMeters(
        existingTrack.targetLat,
        existingTrack.targetLng,
        m.latitude,
        m.longitude
      );

      // Ignore stationary GPS jitter within accuracy-scaled deadband when speed is near 0
      const deadbandMeters = (m.speed ?? 0) < 0.6
        ? Math.max(7, Math.min(18, (m.accuracy ?? 8) * 0.55))
        : 2.5;

      if (distFromTarget < deadbandMeters && (m.speed ?? 0) < 0.6) {
        existingTrack.lastServerUpdatedMs = Math.max(existingTrack.lastServerUpdatedMs, serverTs);
        continue;
      }

      // Teleport if distance > 2 km (e.g. cold boot jump or GPS recovery)
      if (distFromTarget > 2000) {
        currentPosRef.current[m.id] = [m.longitude, m.latitude];
        tracksRef.current[m.id] = {
          startLng: m.longitude,
          startLat: m.latitude,
          targetLng: m.longitude,
          targetLat: m.latitude,
          startMs: now,
          durationMs: 1800,
          lastFixReceivedMs: now,
          lastServerUpdatedMs: serverTs,
        };
        needsImmediateFlush = true;
        continue;
      }

      // Measure actual arrival interval to match glide speed to GPS cadence
      const intervalMs = now - existingTrack.lastFixReceivedMs;
      const adaptiveDuration = Math.min(3200, Math.max(1100, intervalMs > 200 ? intervalMs * 1.05 : 1900));

      // Blend start position from current visual position so consecutive fixes never pause
      tracksRef.current[m.id] = {
        startLng: existingPos[0],
        startLat: existingPos[1],
        targetLng: m.longitude,
        targetLat: m.latitude,
        startMs: now,
        durationMs: adaptiveDuration,
        lastFixReceivedMs: now,
        lastServerUpdatedMs: Math.max(existingTrack.lastServerUpdatedMs, serverTs),
      };
      hasActiveGlides = true;
    }

    if (needsImmediateFlush) {
      setCoords({ ...currentPosRef.current });
    }

    const activeIds = Object.keys(tracksRef.current);
    if (!hasActiveGlides && activeIds.every((id) => {
      const tr = tracksRef.current[id];
      return tr.startLng === tr.targetLng && tr.startLat === tr.targetLat;
    })) {
      return;
    }

    const step = () => {
      const tNow = Date.now();
      let anyRunning = false;

      for (const [id, tr] of Object.entries(tracksRef.current)) {
        if (tr.startLng === tr.targetLng && tr.startLat === tr.targetLat) continue;

        const rawT = Math.min(1, Math.max(0, (tNow - tr.startMs) / tr.durationMs));
        // Gentle velocity-preserving curve (avoids harsh start/stop jerks between 2s ticks)
        const eased = rawT * 0.85 + (rawT * rawT * (3 - 2 * rawT)) * 0.15;

        const nextLng = tr.startLng + (tr.targetLng - tr.startLng) * eased;
        const nextLat = tr.startLat + (tr.targetLat - tr.startLat) * eased;
        currentPosRef.current[id] = [nextLng, nextLat];

        if (rawT < 1) {
          anyRunning = true;
        } else {
          tr.startLng = tr.targetLng;
          tr.startLat = tr.targetLat;
        }
      }

      setCoords({ ...currentPosRef.current });

      if (anyRunning) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        rafRef.current = 0;
      }
    };

    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(step);
    }

    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [members]);

  return coords;
}
