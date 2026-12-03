export type CameraResolutionPreset = '320x240' | '640x480' | '1280x720';
export type ShadowQuality = 'off' | 'low' | 'medium' | 'high';

export interface PerformanceConfig {
  showReadout: boolean;
  cameraResolution: CameraResolutionPreset;
  cameraFps: number;
  armEveryNFrames: number;
  renderScale: number;
  fpsCap: number;
  shadowQuality: ShadowQuality;
}

export const DEFAULT_PERF_CONFIG: PerformanceConfig = {
  showReadout: true,
  cameraResolution: '640x480',
  cameraFps: 30,
  armEveryNFrames: 2,
  renderScale: 1.0,
  fpsCap: 0,
  shadowQuality: 'medium',
};

export function parseResolution(preset: CameraResolutionPreset): { width: number; height: number } {
  switch (preset) {
    case '320x240':
      return { width: 320, height: 240 };
    case '1280x720':
      return { width: 1280, height: 720 };
    case '640x480':
    default:
      return { width: 640, height: 480 };
  }
}

export function shadowQualityToMapSize(q: ShadowQuality): 512 | 1024 | 2048 | null {
  if (q === 'off') return null;
  if (q === 'low') return 512;
  if (q === 'high') return 2048;
  return 1024;
}

export interface PerfSample {
  fps: number;
  frameMs: number;
  faceMs: number;
  poseMs: number;
  renderMs: number;
}

export class PerfMonitor {
  private frames = 0;
  private lastReport = 0;
  private frameAcc = 0;
  private faceAcc = 0;
  private poseAcc = 0;
  private renderAcc = 0;
  private lastSample: PerfSample = { fps: 0, frameMs: 0, faceMs: 0, poseMs: 0, renderMs: 0 };

  record(nowMs: number, frameMs: number, faceMs: number, poseMs: number, renderMs: number): PerfSample | null {
    if (this.lastReport === 0) this.lastReport = nowMs;
    this.frames++;
    this.frameAcc += frameMs;
    this.faceAcc += faceMs;
    this.poseAcc += poseMs;
    this.renderAcc += renderMs;

    const elapsed = nowMs - this.lastReport;
    if (elapsed >= 500) {
      const n = Math.max(1, this.frames);
      this.lastSample = {
        fps: Math.round((this.frames * 1000) / elapsed),
        frameMs: this.frameAcc / n,
        faceMs: this.faceAcc / n,
        poseMs: this.poseAcc / n,
        renderMs: this.renderAcc / n,
      };
      this.frames = 0;
      this.frameAcc = 0;
      this.faceAcc = 0;
      this.poseAcc = 0;
      this.renderAcc = 0;
      this.lastReport = nowMs;
      return this.lastSample;
    }
    return null;
  }

  getLatest(): PerfSample {
    return this.lastSample;
  }
}
