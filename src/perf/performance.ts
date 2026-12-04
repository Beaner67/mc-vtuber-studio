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
  handMs: number;
  handInferMs: number;
  fpsCost: number;
  renderMs: number;
}

export class PerfMonitor {
  private frames = 0;
  private lastReport = 0;
  private frameAcc = 0;
  private faceAcc = 0;
  private poseAcc = 0;
  private handAcc = 0;
  private handInferCount = 0;
  private renderAcc = 0;
  private baselineFps = 0;
  private lastSample: PerfSample = {
    fps: 0,
    frameMs: 0,
    faceMs: 0,
    poseMs: 0,
    handMs: 0,
    handInferMs: 0,
    fpsCost: 0,
    renderMs: 0,
  };

  resetBaseline(): void {
    this.baselineFps = 0;
  }

  record(
    nowMs: number,
    frameMs: number,
    faceMs: number,
    poseMs: number,
    renderMs: number,
    handMs = 0,
    handTrackingActive = false,
    trackingActive = false,
  ): PerfSample | null {
    if (this.lastReport === 0) this.lastReport = nowMs;
    this.frames++;
    this.frameAcc += frameMs;
    this.faceAcc += faceMs;
    this.poseAcc += poseMs;
    this.handAcc += handMs;
    if (handMs > 0) this.handInferCount++;
    this.renderAcc += renderMs;

    const elapsed = nowMs - this.lastReport;
    if (elapsed >= 500) {
      const n = Math.max(1, this.frames);
      const fps = Math.round((this.frames * 1000) / elapsed);
      const avgFaceMs = this.faceAcc / n;
      const avgPoseMs = this.poseAcc / n;
      const avgHandMs = this.handAcc / n;
      const handInferMs = this.handInferCount > 0 ? this.handAcc / this.handInferCount : 0;

      if (trackingActive && !handTrackingActive && fps > 0) {
        this.baselineFps = this.baselineFps > 0 ? this.baselineFps * 0.7 + fps * 0.3 : fps;
      }

      let fpsCost = 0;
      if (handTrackingActive) {
        if (this.baselineFps > 0) {
          fpsCost = Math.max(0, Math.round(this.baselineFps - fps));
        } else if (avgHandMs > 0) {
          // Estimate throughput FPS cost from added hand inference load when no baseline was captured yet
          const totalWorkerMs = avgFaceMs + avgPoseMs + avgHandMs;
          const baseWorkerMs = avgFaceMs + avgPoseMs;
          const cap = Math.max(fps, 60);
          const baseCap = Math.min(cap, 1000 / Math.max(1000 / cap, baseWorkerMs));
          const withHandCap = Math.min(cap, 1000 / Math.max(1000 / cap, totalWorkerMs));
          fpsCost = Math.max(0, Math.round(baseCap - withHandCap));
        }
      }

      this.lastSample = {
        fps,
        frameMs: this.frameAcc / n,
        faceMs: avgFaceMs,
        poseMs: avgPoseMs,
        handMs: avgHandMs,
        handInferMs,
        fpsCost,
        renderMs: this.renderAcc / n,
      };
      this.frames = 0;
      this.frameAcc = 0;
      this.faceAcc = 0;
      this.poseAcc = 0;
      this.handAcc = 0;
      this.handInferCount = 0;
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
