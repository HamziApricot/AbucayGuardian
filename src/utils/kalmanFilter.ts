export interface FilteredCoordinate {
  lat: number;
  lng: number;
  speedMs: number;
  accuracy: number;
  timestampMs: number;
}

/**
 * 2D Kinematic Kalman Filter with Zero-Velocity Update (ZUPT)
 * Suppresses stationary GPS wander while preserving smooth trajectories during travel.
 */
export class GpsKalmanFilter2D {
  private lat = 0;
  private lng = 0;
  private vLat = 0;
  private vLng = 0;
  private variance = -1;
  private lastTimestampMs = 0;

  private readonly movingProcessNoiseMs2: number;

  constructor(movingProcessNoiseMs2: number = 1.1) {
    this.movingProcessNoiseMs2 = movingProcessNoiseMs2;
  }

  public reset(): void {
    this.variance = -1;
    this.vLat = 0;
    this.vLng = 0;
    this.lastTimestampMs = 0;
  }

  public process(
    rawLat: number,
    rawLng: number,
    accuracyMeters: number,
    timestampMs: number = Date.now(),
    hardwareSpeedMs?: number | null,
    isStationaryHint: boolean = false
  ): FilteredCoordinate {
    const clampedAcc = Math.max(4, Math.min(accuracyMeters || 15, 120));
    const measurementVariance = clampedAcc * clampedAcc;

    if (this.variance < 0 || this.lastTimestampMs <= 0) {
      this.lat = rawLat;
      this.lng = rawLng;
      this.vLat = 0;
      this.vLng = 0;
      this.variance = measurementVariance;
      this.lastTimestampMs = timestampMs;
      return {
        lat: rawLat,
        lng: rawLng,
        speedMs: Math.max(0, hardwareSpeedMs ?? 0),
        accuracy: clampedAcc,
        timestampMs,
      };
    }

    const dtSec = Math.max(0.2, (timestampMs - this.lastTimestampMs) / 1000);
    if (dtSec > 120) {
      this.reset();
      return this.process(rawLat, rawLng, accuracyMeters, timestampMs, hardwareSpeedMs, isStationaryHint);
    }

    // Zero-Velocity Update (ZUPT): do not project velocity forward when stationary
    if (isStationaryHint) {
      this.vLat = 0;
      this.vLng = 0;
    }

    const processNoise = isStationaryHint ? 0.08 : this.movingProcessNoiseMs2;
    const predictedLat = this.lat + this.vLat * dtSec;
    const predictedLng = this.lng + this.vLng * dtSec;
    this.variance += dtSec * dtSec * processNoise * processNoise;

    const k = this.variance / (this.variance + measurementVariance);
    const nextLat = predictedLat + k * (rawLat - predictedLat);
    const nextLng = predictedLng + k * (rawLng - predictedLng);

    const metersPerDegLat = 111_320;
    const metersPerDegLng = 111_320 * Math.max(0.1, Math.cos((nextLat * Math.PI) / 180));
    const stepDistM = Math.hypot(
      (nextLat - this.lat) * metersPerDegLat,
      (nextLng - this.lng) * metersPerDegLng
    );

    // Clamp velocity to 0 if movement is within GPS jitter floor or stationary
    const hasHardwareMotion = typeof hardwareSpeedMs === 'number' && hardwareSpeedMs >= 0.65;
    if (isStationaryHint || (!hasHardwareMotion && stepDistM < clampedAcc * 0.45)) {
      this.vLat = 0;
      this.vLng = 0;
    } else {
      const instVLat = (nextLat - this.lat) / dtSec;
      const instVLng = (nextLng - this.lng) / dtSec;
      this.vLat = this.vLat * 0.45 + instVLat * 0.55;
      this.vLng = this.vLng * 0.45 + instVLng * 0.55;
    }

    this.lat = nextLat;
    this.lng = nextLng;
    this.variance = (1 - k) * this.variance;
    this.lastTimestampMs = timestampMs;

    const kinematicSpeedMs = Math.hypot(
      this.vLat * metersPerDegLat,
      this.vLng * metersPerDegLng
    );

    const fusedSpeedMs =
      typeof hardwareSpeedMs === 'number' && Number.isFinite(hardwareSpeedMs) && hardwareSpeedMs > 0
        ? Math.max(hardwareSpeedMs, kinematicSpeedMs * 0.8)
        : kinematicSpeedMs;

    return {
      lat: nextLat,
      lng: nextLng,
      speedMs: isStationaryHint ? 0 : fusedSpeedMs,
      accuracy: Math.round(Math.sqrt(this.variance)),
      timestampMs,
    };
  }
}
