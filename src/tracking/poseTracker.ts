import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { PoseLandmarkPoint, PoseModelComplexity } from './poseMath';

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const MODEL_URLS: Record<PoseModelComplexity, string> = {
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
};

export interface PoseDetectionOutput {
  landmarks?: NormalizedLandmark[];
  worldLandmarks?: PoseLandmarkPoint[];
}

export class PoseTracker {
  private landmarker: PoseLandmarker | null = null;
  private activeComplexity: PoseModelComplexity | null = null;
  private initPromise: Promise<void> | null = null;
  private lastVideoTime = -1;

  async init(complexity: PoseModelComplexity): Promise<void> {
    if (this.landmarker && this.activeComplexity === complexity) return;
    if (this.initPromise && this.activeComplexity === complexity) return this.initPromise;

    this.dispose();
    this.activeComplexity = complexity;

    this.initPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(WASM_URL);
      const modelAssetPath = MODEL_URLS[complexity];
      try {
        this.landmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numPoses: 1,
        });
      } catch {
        this.landmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numPoses: 1,
        });
      }
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      this.activeComplexity = null;
      throw err;
    }
  }

  detect(video: HTMLVideoElement, nowMs: number): PoseDetectionOutput | null {
    if (!this.landmarker || video.readyState < 2) return null;
    if (video.currentTime === this.lastVideoTime) return null;
    this.lastVideoTime = video.currentTime;

    const res = this.landmarker.detectForVideo(video, nowMs);
    return {
      landmarks: res.landmarks?.[0],
      worldLandmarks: res.worldLandmarks?.[0],
    };
  }

  dispose(): void {
    this.landmarker?.close();
    this.landmarker = null;
    this.initPromise = null;
    this.activeComplexity = null;
    this.lastVideoTime = -1;
  }
}
