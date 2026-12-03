import type { RawFaceSample } from './math';
import type { PoseLandmarkPoint, PoseModelComplexity } from './poseMath';
import type {
  FaceConnectionSets,
  WorkerInMessage,
  WorkerOutMessage,
} from './tracking.worker';

export interface WorkerFrameResult {
  faceSample?: RawFaceSample;
  faceLandmarks?: { x: number; y: number }[];
  poseLandmarks?: PoseLandmarkPoint[];
  poseWorldLandmarks?: PoseLandmarkPoint[];
  faceMs: number;
  poseMs: number;
}

export class WorkerTrackerClient {
  private worker: Worker | null = null;
  private inFlight = false;
  private lastVideoTime = -1;
  private connections: FaceConnectionSets | null = null;
  private latestResult: WorkerFrameResult | null = null;
  private hasNewResult = false;
  private pendingFaceResolve: ((c: FaceConnectionSets) => void) | null = null;
  private pendingFaceReject: ((err: Error) => void) | null = null;
  private pendingPoseResolve: (() => void) | null = null;
  private pendingPoseReject: ((err: Error) => void) | null = null;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./tracking.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkerOutMessage>) => {
      const msg = e.data;
      if (msg.type === 'face-ready') {
        this.connections = msg.connections;
        this.pendingFaceResolve?.(msg.connections);
        this.pendingFaceResolve = null;
        this.pendingFaceReject = null;
      } else if (msg.type === 'pose-ready') {
        this.pendingPoseResolve?.();
        this.pendingPoseResolve = null;
        this.pendingPoseReject = null;
      } else if (msg.type === 'error') {
        const err = new Error(msg.message);
        this.pendingFaceReject?.(err);
        this.pendingPoseReject?.(err);
        this.pendingFaceResolve = null;
        this.pendingFaceReject = null;
        this.pendingPoseResolve = null;
        this.pendingPoseReject = null;
        this.inFlight = false;
      } else if (msg.type === 'result') {
        this.inFlight = false;
        this.latestResult = msg;
        this.hasNewResult = true;
      }
    };
    worker.onerror = (ev) => {
      const err = new Error(ev.message || 'Tracking worker crashed');
      this.pendingFaceReject?.(err);
      this.pendingPoseReject?.(err);
      this.pendingFaceResolve = null;
      this.pendingFaceReject = null;
      this.pendingPoseResolve = null;
      this.pendingPoseReject = null;
      this.inFlight = false;
    };
    this.worker = worker;
    return worker;
  }

  getConnections(): FaceConnectionSets | null {
    return this.connections;
  }

  initFace(): Promise<FaceConnectionSets> {
    const worker = this.ensureWorker();
    if (this.connections) return Promise.resolve(this.connections);
    return new Promise((resolve, reject) => {
      this.pendingFaceResolve = resolve;
      this.pendingFaceReject = reject;
      worker.postMessage({ type: 'init-face' } satisfies WorkerInMessage);
    });
  }

  initPose(complexity: PoseModelComplexity): Promise<void> {
    const worker = this.ensureWorker();
    return new Promise((resolve, reject) => {
      this.pendingPoseResolve = resolve;
      this.pendingPoseReject = reject;
      worker.postMessage({ type: 'init-pose', complexity } satisfies WorkerInMessage);
    });
  }

  pump(video: HTMLVideoElement, nowMs: number, runPose: boolean): void {
    if (!this.worker || this.inFlight || video.readyState < 2) return;
    if (video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = video.currentTime;
    this.inFlight = true;

    createImageBitmap(video)
      .then((bitmap) => {
        if (!this.worker) {
          bitmap.close();
          this.inFlight = false;
          return;
        }
        this.worker.postMessage(
          { type: 'frame', bitmap, timestamp: nowMs, runPose } satisfies WorkerInMessage,
          [bitmap],
        );
      })
      .catch(() => {
        this.inFlight = false;
      });
  }

  consumeResult(): WorkerFrameResult | null {
    if (!this.hasNewResult) return null;
    this.hasNewResult = false;
    return this.latestResult;
  }

  resetState(): void {
    this.inFlight = false;
    this.lastVideoTime = -1;
    this.hasNewResult = false;
    this.latestResult = null;
  }

  dispose(): void {
    this.resetState();
    if (this.worker) {
      this.worker.postMessage({ type: 'dispose' } satisfies WorkerInMessage);
      this.worker.terminate();
      this.worker = null;
    }
    this.connections = null;
  }
}
