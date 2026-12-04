import type { RawFaceSample } from './math';
import type { HandDetectionInput, PoseLandmarkPoint, PoseModelComplexity } from './poseMath';
import type {
  ConnectionPair,
  FaceConnectionSets,
  WorkerInMessage,
  WorkerOutMessage,
} from './tracking.worker';

export interface WorkerFrameResult {
  timestamp: number;
  faceSample?: RawFaceSample;
  faceLandmarks?: { x: number; y: number }[];
  poseLandmarks?: PoseLandmarkPoint[];
  poseWorldLandmarks?: PoseLandmarkPoint[];
  handDetections?: HandDetectionInput[];
  faceMs: number;
  poseMs: number;
  handMs: number;
}

export class WorkerTrackerClient {
  private worker: Worker | null = null;
  private inFlight = false;
  private lastVideoTime = -1;
  private observedVideo: HTMLVideoElement | null = null;
  private rvfcHandle = 0;
  private latestPresentedFrames = -1;
  private lastProcessedPresentedFrames = -1;
  private latestVideoTimestampMs = 0;
  private lastSentTimestampMs = 0;
  private connections: FaceConnectionSets | null = null;
  private handConnections: ConnectionPair[] | null = null;
  private latestResult: WorkerFrameResult | null = null;
  private hasNewResult = false;
  private pendingFaceResolve: ((c: FaceConnectionSets) => void) | null = null;
  private pendingFaceReject: ((err: Error) => void) | null = null;
  private pendingPoseResolve: (() => void) | null = null;
  private pendingPoseReject: ((err: Error) => void) | null = null;
  private pendingHandResolve: ((c: ConnectionPair[]) => void) | null = null;
  private pendingHandReject: ((err: Error) => void) | null = null;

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
      } else if (msg.type === 'hand-ready') {
        this.handConnections = msg.connections;
        this.pendingHandResolve?.(msg.connections);
        this.pendingHandResolve = null;
        this.pendingHandReject = null;
      } else if (msg.type === 'error') {
        const err = new Error(msg.message);
        this.pendingFaceReject?.(err);
        this.pendingPoseReject?.(err);
        this.pendingHandReject?.(err);
        this.pendingFaceResolve = null;
        this.pendingFaceReject = null;
        this.pendingPoseResolve = null;
        this.pendingPoseReject = null;
        this.pendingHandResolve = null;
        this.pendingHandReject = null;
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
      this.pendingHandReject?.(err);
      this.pendingFaceResolve = null;
      this.pendingFaceReject = null;
      this.pendingPoseResolve = null;
      this.pendingPoseReject = null;
      this.pendingHandResolve = null;
      this.pendingHandReject = null;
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

  initHand(): Promise<ConnectionPair[]> {
    const worker = this.ensureWorker();
    if (this.handConnections) return Promise.resolve(this.handConnections);
    return new Promise((resolve, reject) => {
      this.pendingHandResolve = resolve;
      this.pendingHandReject = reject;
      worker.postMessage({ type: 'init-hand' } satisfies WorkerInMessage);
    });
  }

  disposeHand(): void {
    this.handConnections = null;
    this.worker?.postMessage({ type: 'dispose-hand' } satisfies WorkerInMessage);
  }

  private stopVideoFrameWatch(): void {
    if (
      this.observedVideo &&
      this.rvfcHandle &&
      typeof this.observedVideo.cancelVideoFrameCallback === 'function'
    ) {
      this.observedVideo.cancelVideoFrameCallback(this.rvfcHandle);
    }
    this.observedVideo = null;
    this.rvfcHandle = 0;
    this.latestPresentedFrames = -1;
    this.lastProcessedPresentedFrames = -1;
    this.latestVideoTimestampMs = 0;
  }

  private ensureVideoFrameWatch(video: HTMLVideoElement): boolean {
    if (typeof video.requestVideoFrameCallback !== 'function') {
      return false;
    }
    if (this.observedVideo === video) return true;

    this.stopVideoFrameWatch();
    this.observedVideo = video;

    const onVideoFrame = (now: number, metadata: VideoFrameCallbackMetadata) => {
      if (this.observedVideo !== video) return;
      this.latestPresentedFrames = metadata.presentedFrames;
      this.latestVideoTimestampMs = metadata.presentationTime > 0 ? metadata.presentationTime : now;
      this.rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
    };
    this.rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
    return true;
  }

  pump(video: HTMLVideoElement, nowMs: number, runPose: boolean, runHand = false): void {
    if (!this.worker || this.inFlight || video.readyState < 2) return;

    let frameTimestampMs = nowMs;
    if (this.ensureVideoFrameWatch(video)) {
      if (
        this.latestPresentedFrames < 0 ||
        this.latestPresentedFrames === this.lastProcessedPresentedFrames
      ) {
        return;
      }
      this.lastProcessedPresentedFrames = this.latestPresentedFrames;
      frameTimestampMs = this.latestVideoTimestampMs > 0 ? this.latestVideoTimestampMs : nowMs;
    } else {
      if (video.currentTime === this.lastVideoTime) return;
      this.lastVideoTime = video.currentTime;
    }

    const safeTimestamp = Math.max(this.lastSentTimestampMs + 0.001, frameTimestampMs);
    this.lastSentTimestampMs = safeTimestamp;
    this.inFlight = true;

    createImageBitmap(video)
      .then((bitmap) => {
        if (!this.worker) {
          bitmap.close();
          this.inFlight = false;
          return;
        }
        this.worker.postMessage(
          { type: 'frame', bitmap, timestamp: safeTimestamp, runPose, runHand } satisfies WorkerInMessage,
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
    this.stopVideoFrameWatch();
    this.inFlight = false;
    this.lastVideoTime = -1;
    this.hasNewResult = false;
    this.latestResult = null;
  }

  dispose(): void {
    this.resetState();
    this.lastSentTimestampMs = 0;
    if (this.worker) {
      this.worker.postMessage({ type: 'dispose' } satisfies WorkerInMessage);
      this.worker.terminate();
      this.worker = null;
    }
    this.connections = null;
    this.handConnections = null;
  }
}
