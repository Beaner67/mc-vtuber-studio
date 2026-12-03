export type MouthSource = 'mic' | 'face' | 'either' | 'both';
export type MouthState = 'normal' | 'talking' | 'loud';
export type FaceExpressionState = 'normal' | 'closed' | 'talking' | 'loud';

export interface MouthConfig {
  micId: string;
  micBoost: number;
  noiseSuppression: boolean;
  mouthSource: MouthSource;
  mouthHoldMs: number;
  talkingThreshold: number;
  loudThreshold: number;
}

export const DEFAULT_MOUTH_CONFIG: MouthConfig = {
  micId: '',
  micBoost: 2.5,
  noiseSuppression: true,
  mouthSource: 'either',
  mouthHoldMs: 160,
  talkingThreshold: 0.16,
  loudThreshold: 0.55,
};

export interface MouthStepInput {
  micAvailable: boolean;
  micLevel: number;
  faceAvailable: boolean;
  jawOpen: number;
}

export interface MouthStepResult {
  level: number;
  mouthState: MouthState;
  displayState: FaceExpressionState;
  activeSourceLabel: string;
}

function rank(state: MouthState): number {
  if (state === 'loud') return 2;
  if (state === 'talking') return 1;
  return 0;
}

export function resolveMouthLevel(
  input: MouthStepInput,
  source: MouthSource,
): { level: number; label: string } {
  const { micAvailable, micLevel, faceAvailable, jawOpen } = input;

  if (!micAvailable && !faceAvailable) {
    return { level: 0, label: 'off' };
  }

  if (source === 'mic') {
    if (micAvailable) return { level: micLevel, label: 'mic' };
    return { level: jawOpen, label: 'face (fallback)' };
  }

  if (source === 'face') {
    if (faceAvailable) return { level: jawOpen, label: 'face' };
    return { level: micLevel, label: 'mic (fallback)' };
  }

  if (source === 'both') {
    if (micAvailable && faceAvailable) {
      return { level: Math.min(micLevel, jawOpen), label: 'both' };
    }
    return micAvailable
      ? { level: micLevel, label: 'mic (fallback)' }
      : { level: jawOpen, label: 'face (fallback)' };
  }

  // 'either' (default)
  if (micAvailable && faceAvailable) {
    return { level: Math.max(micLevel, jawOpen), label: micLevel >= jawOpen ? 'mic' : 'face' };
  }
  return micAvailable ? { level: micLevel, label: 'mic' } : { level: jawOpen, label: 'face' };
}

export class MouthTracker {
  private currentState: MouthState = 'normal';
  private holdTimerMs = 0;

  reset(): void {
    this.currentState = 'normal';
    this.holdTimerMs = 0;
  }

  step(
    input: MouthStepInput,
    dtSec: number,
    cfg: MouthConfig,
    eyesClosed: boolean,
  ): MouthStepResult {
    const { level, label } = resolveMouthLevel(input, cfg.mouthSource);
    const loudT = Math.max(cfg.talkingThreshold + 0.05, cfg.loudThreshold);

    const rawState: MouthState =
      level >= loudT ? 'loud' : level >= cfg.talkingThreshold ? 'talking' : 'normal';

    if (rank(rawState) >= rank(this.currentState)) {
      this.currentState = rawState;
      this.holdTimerMs = rawState === 'normal' ? 0 : cfg.mouthHoldMs;
    } else {
      this.holdTimerMs -= dtSec * 1000;
      if (this.holdTimerMs <= 0) {
        this.currentState = rawState;
        this.holdTimerMs = rawState === 'normal' ? 0 : cfg.mouthHoldMs;
      }
    }

    const displayState: FaceExpressionState =
      eyesClosed && this.currentState === 'normal' ? 'closed' : this.currentState;

    return {
      level,
      mouthState: this.currentState,
      displayState,
      activeSourceLabel: label,
    };
  }
}
