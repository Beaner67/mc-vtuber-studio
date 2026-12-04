export interface RawFaceSample {
  yaw: number;
  pitch: number;
  roll: number;
  leanX: number;
  leanY: number;
  leanZ: number;
  blinkLeft: number;
  blinkRight: number;
  jawOpen: number;
  hasFace: boolean;
}

export type PreviewOverlayMode = 'outline' | 'mesh' | 'points' | 'off';
export type PreviewSize = 'small' | 'medium' | 'large' | 'hidden';

export interface TrackingConfig {
  cameraId: string;
  previewOverlay: PreviewOverlayMode;
  previewSize: PreviewSize;
  mirror: boolean;
  sensitivity: number;
  smoothing: number;
  maxTurnSpeedDeg: number;
  invertNod: boolean;
  bodyFollow: number;
  leanAmount: number;
  blinkThreshold: number;
  allowWinks: boolean;
  recenterOnLost: boolean;
  recenterDelaySec: number;
}

export const DEFAULT_TRACKING_CONFIG: TrackingConfig = {
  cameraId: '',
  previewOverlay: 'outline',
  previewSize: 'medium',
  mirror: true,
  sensitivity: 1.0,
  smoothing: 0.5,
  maxTurnSpeedDeg: 360,
  invertNod: false,
  bodyFollow: 0.35,
  leanAmount: 0.5,
  blinkThreshold: 0.45,
  allowWinks: true,
  recenterOnLost: true,
  recenterDelaySec: 2.5,
};

export interface ProcessedFacePose {
  headYaw: number;
  headPitch: number;
  headRoll: number;
  bodyYaw: number;
  bodyPitch: number;
  bodyRoll: number;
  leanX: number;
  leanY: number;
  leanZ: number;
  blinkLeft: boolean;
  blinkRight: boolean;
}

export const NEUTRAL_POSE: ProcessedFacePose = {
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  bodyYaw: 0,
  bodyPitch: 0,
  bodyRoll: 0,
  leanX: 0,
  leanY: 0,
  leanZ: 0,
  blinkLeft: false,
  blinkRight: false,
};

class LowPass {
  private y = 0;
  private ready = false;

  filter(x: number, alpha: number): number {
    if (!this.ready) {
      this.y = x;
      this.ready = true;
      return x;
    }
    this.y = alpha * x + (1 - alpha) * this.y;
    return this.y;
  }

  last(): number {
    return this.y;
  }

  reset(val = 0): void {
    this.y = val;
    this.ready = false;
  }
}

export class OneEuroFilter {
  private x = new LowPass();
  private dx = new LowPass();
  private minCutoff: number;
  private beta: number;

  constructor(minCutoff = 1.5, beta = 0.6) {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  setMinCutoff(cutoff: number): void {
    this.minCutoff = cutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * Math.max(0.05, cutoff));
    return 1 / (1 + tau / Math.max(1e-4, dt));
  }

  filter(value: number, dt: number): number {
    const rawDx = (value - this.x.last()) / Math.max(1e-4, dt);
    const edx = this.dx.filter(rawDx, this.alpha(1.0, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    return this.x.filter(value, this.alpha(cutoff, dt));
  }

  reset(val = 0): void {
    this.x.reset(val);
    this.dx.reset(0);
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) return target;
  return current + Math.sign(diff) * maxDelta;
}

const JUMP_RAD_THRESHOLD = 0.7; // ~40 degrees in a single frame

export class TrackingPipeline {
  private calYaw = 0;
  private calPitch = 0;
  private calRoll = 0;
  private calLeanX = 0;
  private calLeanY = 0;
  private calLeanZ = 0;
  private calBlinkL = 0;
  private calBlinkR = 0;

  private lastAccepted: RawFaceSample | null = null;
  private pendingSpikeCount = 0;
  private lostSeconds = 0;

  private yawFilter = new OneEuroFilter(2.0, 0.7);
  private pitchFilter = new OneEuroFilter(2.0, 0.7);
  private rollFilter = new OneEuroFilter(2.0, 0.7);
  private lxFilter = new OneEuroFilter(1.6, 0.4);
  private lyFilter = new OneEuroFilter(1.6, 0.4);
  private lzFilter = new OneEuroFilter(1.6, 0.4);

  private currentYaw = 0;
  private currentPitch = 0;
  private currentRoll = 0;
  private currentLeanX = 0;
  private currentLeanY = 0;
  private currentLeanZ = 0;
  private leftClosed = false;
  private rightClosed = false;

  calibrate(raw: RawFaceSample): boolean {
    if (!raw.hasFace) return false;
    this.calYaw = raw.yaw;
    this.calPitch = raw.pitch;
    this.calRoll = raw.roll;
    this.calLeanX = raw.leanX;
    this.calLeanY = raw.leanY;
    this.calLeanZ = raw.leanZ;
    this.calBlinkL = Math.min(0.35, raw.blinkLeft);
    this.calBlinkR = Math.min(0.35, raw.blinkRight);
    this.lastAccepted = { ...raw };
    this.pendingSpikeCount = 0;
    this.yawFilter.reset(0);
    this.pitchFilter.reset(0);
    this.rollFilter.reset(0);
    this.lxFilter.reset(0);
    this.lyFilter.reset(0);
    this.lzFilter.reset(0);
    return true;
  }

  resetCalibration(): void {
    this.calYaw = 0;
    this.calPitch = 0;
    this.calRoll = 0;
    this.calLeanX = 0;
    this.calLeanY = 0;
    this.calLeanZ = 0;
    this.calBlinkL = 0;
    this.calBlinkR = 0;
  }

  reset(): void {
    this.lastAccepted = null;
    this.pendingSpikeCount = 0;
    this.lostSeconds = 0;
    this.currentYaw = 0;
    this.currentPitch = 0;
    this.currentRoll = 0;
    this.currentLeanX = 0;
    this.currentLeanY = 0;
    this.currentLeanZ = 0;
    this.leftClosed = false;
    this.rightClosed = false;
    this.yawFilter.reset(0);
    this.pitchFilter.reset(0);
    this.rollFilter.reset(0);
    this.lxFilter.reset(0);
    this.lyFilter.reset(0);
    this.lzFilter.reset(0);
  }

  step(
    raw: RawFaceSample,
    dtSec: number,
    cfg: TrackingConfig,
  ): { pose: ProcessedFacePose; status: 'ok' | 'held' | 'recentering' | 'spike_ignored' } {
    const dt = Math.max(1e-3, Math.min(0.1, dtSec));

    if (!raw.hasFace) {
      this.lostSeconds += dt;
      this.pendingSpikeCount = 0;
      if (cfg.recenterOnLost && this.lostSeconds >= cfg.recenterDelaySec) {
        const ease = 1 - Math.exp(-3.5 * dt);
        this.currentYaw += (0 - this.currentYaw) * ease;
        this.currentPitch += (0 - this.currentPitch) * ease;
        this.currentRoll += (0 - this.currentRoll) * ease;
        this.currentLeanX += (0 - this.currentLeanX) * ease;
        this.currentLeanY += (0 - this.currentLeanY) * ease;
        this.currentLeanZ += (0 - this.currentLeanZ) * ease;
        this.leftClosed = false;
        this.rightClosed = false;
        return { pose: this.buildPose(cfg), status: 'recentering' };
      }
      return { pose: this.buildPose(cfg), status: 'held' };
    }

    this.lostSeconds = 0;

    // Ignore one-frame angular spikes relative to last accepted sample
    if (this.lastAccepted) {
      const jump = Math.max(
        Math.abs(raw.yaw - this.lastAccepted.yaw),
        Math.abs(raw.pitch - this.lastAccepted.pitch),
        Math.abs(raw.roll - this.lastAccepted.roll),
      );
      if (jump > JUMP_RAD_THRESHOLD && this.pendingSpikeCount < 1) {
        this.pendingSpikeCount++;
        return { pose: this.buildPose(cfg), status: 'spike_ignored' };
      }
    }
    this.pendingSpikeCount = 0;
    this.lastAccepted = { ...raw };

    // Map smoothing [0..1] -> OneEuro minCutoff (6 * 0.05^smoothing, ~1.34 Hz at 0.5)
    const cutoff = 6 * Math.pow(0.05, clamp(cfg.smoothing, 0, 1));
    this.yawFilter.setMinCutoff(cutoff);
    this.pitchFilter.setMinCutoff(cutoff);
    this.rollFilter.setMinCutoff(cutoff);
    this.lxFilter.setMinCutoff(cutoff * 0.8);
    this.lyFilter.setMinCutoff(cutoff * 0.8);
    this.lzFilter.setMinCutoff(cutoff * 0.8);

    const mirrorSign = cfg.mirror ? -1 : 1;
    const nodSign = cfg.invertNod ? -1 : 1;

    const targetYaw = clamp((raw.yaw - this.calYaw) * cfg.sensitivity * mirrorSign, -1.1, 1.1);
    const targetPitch = clamp((raw.pitch - this.calPitch) * cfg.sensitivity * nodSign, -0.85, 0.85);
    const targetRoll = clamp((raw.roll - this.calRoll) * cfg.sensitivity * mirrorSign, -0.75, 0.75);

    const targetLx = clamp((raw.leanX - this.calLeanX) * cfg.sensitivity * mirrorSign, -0.5, 0.5);
    const targetLy = clamp((raw.leanY - this.calLeanY) * cfg.sensitivity, -0.4, 0.4);
    const targetLz = clamp((raw.leanZ - this.calLeanZ) * cfg.sensitivity, -0.4, 0.4);

    const smoothYaw = cfg.smoothing <= 0.001 ? targetYaw : this.yawFilter.filter(targetYaw, dt);
    const smoothPitch = cfg.smoothing <= 0.001 ? targetPitch : this.pitchFilter.filter(targetPitch, dt);
    const smoothRoll = cfg.smoothing <= 0.001 ? targetRoll : this.rollFilter.filter(targetRoll, dt);

    const maxDelta = ((cfg.maxTurnSpeedDeg * Math.PI) / 180) * dt;
    this.currentYaw = moveToward(this.currentYaw, smoothYaw, maxDelta);
    this.currentPitch = moveToward(this.currentPitch, smoothPitch, maxDelta);
    this.currentRoll = moveToward(this.currentRoll, smoothRoll, maxDelta);

    this.currentLeanX = cfg.smoothing <= 0.001 ? targetLx : this.lxFilter.filter(targetLx, dt);
    this.currentLeanY = cfg.smoothing <= 0.001 ? targetLy : this.lyFilter.filter(targetLy, dt);
    this.currentLeanZ = cfg.smoothing <= 0.001 ? targetLz : this.lzFilter.filter(targetLz, dt);

    // Blinks & optional winks with hysteresis to prevent flutter
    const normL = clamp((raw.blinkLeft - this.calBlinkL) / Math.max(0.25, 1 - this.calBlinkL), 0, 1);
    const normR = clamp((raw.blinkRight - this.calBlinkR) / Math.max(0.25, 1 - this.calBlinkR), 0, 1);
    const eyeL = cfg.mirror ? normR : normL;
    const eyeR = cfg.mirror ? normL : normR;
    const openThresh = Math.max(0.05, cfg.blinkThreshold - 0.12);

    if (cfg.allowWinks) {
      this.leftClosed = this.leftClosed ? eyeL >= openThresh : eyeL >= cfg.blinkThreshold;
      this.rightClosed = this.rightClosed ? eyeR >= openThresh : eyeR >= cfg.blinkThreshold;
    } else {
      const avg = (eyeL + eyeR) * 0.5;
      const closed = this.leftClosed ? avg >= openThresh : avg >= cfg.blinkThreshold;
      this.leftClosed = closed;
      this.rightClosed = closed;
    }

    return { pose: this.buildPose(cfg), status: 'ok' };
  }

  private buildPose(cfg: TrackingConfig): ProcessedFacePose {
    const bf = clamp(cfg.bodyFollow, 0, 1);
    const headFrac = 1 - bf * 0.45;
    const la = clamp(cfg.leanAmount, 0, 1.5);

    return {
      headYaw: this.currentYaw * headFrac,
      headPitch: this.currentPitch * headFrac,
      headRoll: this.currentRoll * headFrac,
      bodyYaw: this.currentYaw * bf,
      bodyPitch: this.currentPitch * bf * 0.4 + this.currentLeanZ * 0.45 * la,
      bodyRoll: this.currentRoll * bf * 0.6 - this.currentLeanX * 0.35 * la,
      leanX: this.currentLeanX * 0.35 * la,
      leanY: this.currentLeanY * 0.15 * la,
      leanZ: this.currentLeanZ * 0.25 * la,
      blinkLeft: this.leftClosed,
      blinkRight: this.rightClosed,
    };
  }
}
