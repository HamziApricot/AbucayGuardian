import { Pedometer, Accelerometer } from 'expo-sensors';
import { GpsKalmanFilter2D, type FilteredCoordinate } from '../utils/kalmanFilter';
import { calculateDistanceMeters } from './RoutingService';
import type { MovementMode } from './ActivityTelemetryService';

export interface SmartMotionOutput {
  coordinate: FilteredCoordinate;
  movementMode: MovementMode;
  speedKmh: number;
  isStationarySleep: boolean;
  stepsPerSecond: number;
  confidence: number;
}

const STATIONARY_REENTER_MS = 12_000; // Re-lock anchor 12s after stopping
const WALKING_EXIT_RADIUS_M = 12; // Must walk > 12m from anchor with step cadence
const DRIFT_EXIT_RADIUS_M = 28; // Or move > 28m with accurate GPS fix
const STEP_WINDOW_MS = 8_000;

export class SmartMotionEngine {
  private kalman = new GpsKalmanFilter2D(1.1);
  private pedometerSub: { remove: () => void } | null = null;
  private accelSub: { remove: () => void } | null = null;

  private stepTimestamps: number[] = [];
  private accelMagnitudes: number[] = [];
  private lastConfirmedMotionMs = 0;
  private stationaryAnchor: { lat: number; lng: number } | null = null;
  private isStationarySleep = true; // Start locked until real movement is detected
  private highSpeedStreak = 0;
  private currentMode: MovementMode = 'stationary';
  private currentSpeedKmh = 0;

  public async start(): Promise<void> {
    this.stop();
    this.isStationarySleep = true;

    try {
      const available = await Pedometer.isAvailableAsync();
      if (available) {
        const perm = await Pedometer.requestPermissionsAsync();
        if (perm.granted) {
          let prevSteps = 0;
          this.pedometerSub = Pedometer.watchStepCount((res) => {
            const delta = Math.max(0, res.steps - prevSteps);
            prevSteps = res.steps;
            if (delta > 0) {
              const now = Date.now();
              for (let i = 0; i < delta; i++) {
                this.stepTimestamps.push(now);
              }
              this.pruneSensors(now);
              // Only count as active walking once at least 4 steps occur within the window
              if (this.stepTimestamps.length >= 4) {
                this.lastConfirmedMotionMs = now;
              }
            }
          });
        }
      }
    } catch {}

    try {
      const accelAvailable = await Accelerometer.isAvailableAsync();
      if (accelAvailable) {
        Accelerometer.setUpdateInterval(250); // 4 Hz
        this.accelSub = Accelerometer.addListener(({ x, y, z }) => {
          const linearG = Math.abs(Math.hypot(x, y, z) - 1.0);
          this.accelMagnitudes.push(linearG);
          if (this.accelMagnitudes.length > 16) {
            this.accelMagnitudes.shift();
          }
          // Ignore single taps/pickups; require sustained vibration across recent samples
          if (this.getAccelMean() > 0.24) {
            this.lastConfirmedMotionMs = Date.now();
          }
        });
      }
    } catch {}
  }

  public stop(): void {
    this.pedometerSub?.remove();
    this.pedometerSub = null;
    this.accelSub?.remove();
    this.accelSub = null;
    this.stepTimestamps = [];
    this.accelMagnitudes = [];
    this.stationaryAnchor = null;
    this.isStationarySleep = true;
    this.highSpeedStreak = 0;
    this.kalman.reset();
  }

  private pruneSensors(nowMs: number): void {
    const cutoff = nowMs - STEP_WINDOW_MS;
    while (this.stepTimestamps.length > 0 && this.stepTimestamps[0] < cutoff) {
      this.stepTimestamps.shift();
    }
  }

  private getStepsPerSecond(nowMs: number): number {
    this.pruneSensors(nowMs);
    return this.stepTimestamps.length / (STEP_WINDOW_MS / 1000);
  }

  private getAccelMean(): number {
    if (this.accelMagnitudes.length < 4) return 0;
    return this.accelMagnitudes.reduce((sum, v) => sum + v, 0) / this.accelMagnitudes.length;
  }

  public ingestLocation(params: {
    lat: number;
    lng: number;
    accuracy: number;
    speedMs?: number | null;
    timestampMs?: number;
  }): SmartMotionOutput {
    const nowMs = params.timestampMs ?? Date.now();
    const rawAcc = params.accuracy || 12;
    const hwSpeed = typeof params.speedMs === 'number' && Number.isFinite(params.speedMs) && params.speedMs > 0
      ? params.speedMs
      : 0;

    // Seed initial stationary anchor on the very first valid GPS fix
    if (!this.stationaryAnchor) {
      this.stationaryAnchor = { lat: params.lat, lng: params.lng };
    }

    const stepsPerSec = this.getStepsPerSecond(nowMs);
    const hasWalkingSteps = stepsPerSec >= 0.65 && this.stepTimestamps.length >= 4;

    if (hwSpeed >= 2.6 && rawAcc <= 30) {
      this.highSpeedStreak += 1;
    } else {
      this.highSpeedStreak = 0;
    }
    const hasConfirmedVehicleSpeed = this.highSpeedStreak >= 2;

    const distFromAnchor = calculateDistanceMeters(
      this.stationaryAnchor.lat,
      this.stationaryAnchor.lng,
      params.lat,
      params.lng
    );

    // Require genuine physical displacement + sensor confirmation to break out of stationary lock
    const dynamicExitRadius = Math.max(DRIFT_EXIT_RADIUS_M, rawAcc * 1.4);
    const brokeOutOfAnchor =
      (hasWalkingSteps && distFromAnchor > WALKING_EXIT_RADIUS_M) ||
      hasConfirmedVehicleSpeed ||
      (rawAcc <= 25 && distFromAnchor > dynamicExitRadius);

    if (this.isStationarySleep) {
      if (brokeOutOfAnchor) {
        this.isStationarySleep = false;
        this.lastConfirmedMotionMs = nowMs;
      }
    } else {
      // Currently moving: check if user has stopped for >= 12 seconds
      const stillMoving =
        hasWalkingSteps ||
        hasConfirmedVehicleSpeed ||
        (hwSpeed >= 0.8 && rawAcc <= 25);

      if (stillMoving) {
        this.lastConfirmedMotionMs = nowMs;
      } else if (nowMs - this.lastConfirmedMotionMs >= STATIONARY_REENTER_MS) {
        this.isStationarySleep = true;
        this.stationaryAnchor = { lat: params.lat, lng: params.lng };
        this.kalman.reset();
      }
    }

    // While stationary, return the exact locked anchor so the map marker never jitters
    if (this.isStationarySleep && this.stationaryAnchor) {
      const locked = this.kalman.process(
        this.stationaryAnchor.lat,
        this.stationaryAnchor.lng,
        rawAcc,
        nowMs,
        0,
        true
      );
      this.currentMode = 'stationary';
      this.currentSpeedKmh = 0;
      return {
        coordinate: {
          ...locked,
          lat: this.stationaryAnchor.lat,
          lng: this.stationaryAnchor.lng,
          speedMs: 0,
        },
        movementMode: 'stationary',
        speedKmh: 0,
        isStationarySleep: true,
        stepsPerSecond: Number(stepsPerSec.toFixed(2)),
        confidence: 95,
      };
    }

    // Active movement: run Kalman filter normally
    const filtered = this.kalman.process(
      params.lat,
      params.lng,
      rawAcc,
      nowMs,
      hwSpeed,
      false
    );
    const speedKmh = Math.round(filtered.speedMs * 3.6);

    if ((filtered.speedMs >= 3.6 || hasConfirmedVehicleSpeed) && !hasWalkingSteps) {
      this.currentMode = 'transport';
      this.currentSpeedKmh = Math.max(speedKmh, 14);
    } else {
      this.currentMode = 'walking';
      this.currentSpeedKmh = Math.max(speedKmh, stepsPerSec >= 1.5 ? 5 : 3);
    }

    return {
      coordinate: filtered,
      movementMode: this.currentMode,
      speedKmh: this.currentSpeedKmh,
      isStationarySleep: false,
      stepsPerSecond: Number(stepsPerSec.toFixed(2)),
      confidence: hasWalkingSteps || hasConfirmedVehicleSpeed ? 90 : 75,
    };
  }
}

export const smartMotionEngine = new SmartMotionEngine();
