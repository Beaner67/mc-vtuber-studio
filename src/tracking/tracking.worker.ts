import type {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
} from '@mediapipe/tasks-vision';
import type { RawFaceSample } from './math';
import type { HandDetectionInput, PoseLandmarkPoint, PoseModelComplexity } from './poseMath';

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const POSE_MODEL_URLS: Record<PoseModelComplexity, string> = {
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
};
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export interface ConnectionPair {
  start: number;
  end: number;
}

export interface FaceConnectionSets {
  oval: ConnectionPair[];
  leftEye: ConnectionPair[];
  rightEye: ConnectionPair[];
  leftBrow: ConnectionPair[];
  rightBrow: ConnectionPair[];
  lips: ConnectionPair[];
  tesselation: ConnectionPair[];
}

export type WorkerInMessage =
  | { type: 'init-face' }
  | { type: 'init-pose'; complexity: PoseModelComplexity }
  | { type: 'init-hand' }
  | { type: 'frame'; bitmap: ImageBitmap; timestamp: number; runPose: boolean; runHand: boolean }
  | { type: 'dispose-pose' }
  | { type: 'dispose-hand' }
  | { type: 'dispose' };

export type WorkerOutMessage =
  | { type: 'face-ready'; connections: FaceConnectionSets }
  | { type: 'pose-ready'; complexity: PoseModelComplexity }
  | { type: 'hand-ready'; connections: ConnectionPair[] }
  | { type: 'error'; message: string }
  | {
      type: 'result';
      timestamp: number;
      faceSample?: RawFaceSample;
      faceLandmarks?: { x: number; y: number }[];
      poseLandmarks?: PoseLandmarkPoint[];
      poseWorldLandmarks?: PoseLandmarkPoint[];
      handDetections?: HandDetectionInput[];
      faceMs: number;
      poseMs: number;
      handMs: number;
    };

let visionModulePromise: Promise<typeof import('@mediapipe/tasks-vision')> | null = null;
let filesetPromise: Promise<Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>> | null = null;
let cachedModuleFactory: unknown = null;
let faceLandmarker: FaceLandmarker | null = null;
let poseLandmarker: PoseLandmarker | null = null;
let poseComplexity: PoseModelComplexity | null = null;
let handLandmarker: HandLandmarker | null = null;
let initQueue: Promise<void> = Promise.resolve();

function enqueueInit(task: () => Promise<void>): void {
  initQueue = initQueue.then(task).catch(() => {});
}

function getVision() {
  if (!visionModulePromise) {
    visionModulePromise = import('@mediapipe/tasks-vision');
  }
  return visionModulePromise;
}

async function getFileset() {
  const vision = await getVision();
  if (!filesetPromise) {
    // Pass useModule=true so ES module workers load vision_wasm_module_internal.js
    filesetPromise = vision.FilesetResolver.forVisionTasks(WASM_URL, true);
  }
  const fileset = await filesetPromise;
  // MediaPipe clears self.ModuleFactory after each task creation, but ES module import() caches top-level execution.
  // Restore ModuleFactory before every createFromOptions call so GPU->CPU fallback and PoseLandmarker both succeed.
  if (!cachedModuleFactory) {
    const wasmMod = (await import(/* @vite-ignore */ fileset.wasmLoaderPath)) as { default?: unknown };
    cachedModuleFactory = wasmMod.default ?? (self as unknown as { ModuleFactory?: unknown }).ModuleFactory;
  }
  (self as unknown as { ModuleFactory: unknown }).ModuleFactory = cachedModuleFactory;
  return fileset;
}

export function matrixToEulerYXZ(m: ArrayLike<number>): { pitch: number; yaw: number; roll: number } {
  const m11 = m[0];
  const m21 = m[1];
  const m31 = m[2];
  const m22 = m[5];
  const m13 = m[8];
  const m23 = m[9];
  const m33 = m[10];

  const clamped = Math.max(-1, Math.min(1, m23));
  const pitch = Math.asin(-clamped);
  let yaw = 0;
  let roll = 0;
  if (Math.abs(m23) < 0.9999999) {
    yaw = Math.atan2(m13, m33);
    roll = Math.atan2(m21, m22);
  } else {
    yaw = Math.atan2(-m31, m11);
    roll = 0;
  }
  return { pitch, yaw, roll };
}

function getBlendshape(categories: { categoryName: string; score: number }[], name: string): number {
  for (let i = 0; i < categories.length; i++) {
    if (categories[i].categoryName === name) return categories[i].score;
  }
  return 0;
}

function post(msg: WorkerOutMessage): void {
  self.postMessage(msg);
}

async function initFace(): Promise<void> {
  try {
    const vision = await getVision();
    const fileset = await getFileset();
    if (!faceLandmarker) {
      try {
        faceLandmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
      } catch {
        await getFileset();
        faceLandmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
      }
    }
    post({
      type: 'face-ready',
      connections: {
        oval: vision.FaceLandmarker.FACE_LANDMARKS_FACE_OVAL,
        leftEye: vision.FaceLandmarker.FACE_LANDMARKS_LEFT_EYE,
        rightEye: vision.FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE,
        leftBrow: vision.FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW,
        rightBrow: vision.FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW,
        lips: vision.FaceLandmarker.FACE_LANDMARKS_LIPS,
        tesselation: vision.FaceLandmarker.FACE_LANDMARKS_TESSELATION,
      },
    });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : 'Face model init failed' });
  }
}

async function initPose(complexity: PoseModelComplexity): Promise<void> {
  try {
    if (poseLandmarker && poseComplexity === complexity) {
      post({ type: 'pose-ready', complexity });
      return;
    }
    poseLandmarker?.close();
    poseLandmarker = null;
    poseComplexity = complexity;

    const vision = await getVision();
    const fileset = await getFileset();
    const modelAssetPath = POSE_MODEL_URLS[complexity];

    try {
      poseLandmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
    } catch {
      await getFileset();
      poseLandmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
    }
    post({ type: 'pose-ready', complexity });
  } catch (err) {
    poseComplexity = null;
    post({ type: 'error', message: err instanceof Error ? err.message : 'Pose model init failed' });
  }
}

async function initHand(): Promise<void> {
  try {
    const vision = await getVision();
    if (!handLandmarker) {
      const fileset = await getFileset();
      try {
        handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numHands: 2,
        });
      } catch {
        await getFileset();
        handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numHands: 2,
        });
      }
    }
    post({ type: 'hand-ready', connections: vision.HandLandmarker.HAND_CONNECTIONS });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : 'Hand model init failed' });
  }
}

function handleFrame(bitmap: ImageBitmap, timestamp: number, runPose: boolean, runHand: boolean): void {
  try {
    let faceMs = 0;
    let poseMs = 0;
    let handMs = 0;
    let faceSample: RawFaceSample | undefined;
    let faceLandmarks: { x: number; y: number }[] | undefined;
    let poseLandmarks: PoseLandmarkPoint[] | undefined;
    let poseWorldLandmarks: PoseLandmarkPoint[] | undefined;
    let handDetections: HandDetectionInput[] | undefined;

    if (faceLandmarker) {
      const tf0 = performance.now();
      const res = faceLandmarker.detectForVideo(bitmap, timestamp);
      faceMs = performance.now() - tf0;

      const lms = res.faceLandmarks?.[0];
      if (!lms || lms.length < 468) {
        faceSample = {
          yaw: 0,
          pitch: 0,
          roll: 0,
          leanX: 0,
          leanY: 0,
          leanZ: 0,
          blinkLeft: 0,
          blinkRight: 0,
          jawOpen: 0,
          hasFace: false,
        };
      } else {
        faceLandmarks = lms.map((p) => ({ x: p.x, y: p.y }));
        const matrix = res.facialTransformationMatrixes?.[0]?.data;
        const { pitch, yaw, roll } =
          matrix && matrix.length === 16
            ? matrixToEulerYXZ(matrix)
            : { pitch: 0, yaw: 0, roll: 0 };

        const nose = lms[1];
        const leftEye = lms[33];
        const rightEye = lms[263];
        const eyeSpan = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y);
        const cats = res.faceBlendshapes?.[0]?.categories ?? [];

        faceSample = {
          yaw,
          pitch,
          roll,
          leanX: nose.x - 0.5,
          leanY: -(nose.y - 0.5),
          leanZ: eyeSpan - 0.14,
          blinkLeft: getBlendshape(cats, 'eyeBlinkLeft'),
          blinkRight: getBlendshape(cats, 'eyeBlinkRight'),
          jawOpen: Math.min(1, getBlendshape(cats, 'jawOpen') * 1.4),
          hasFace: true,
        };
      }
    }

    if (runPose && poseLandmarker) {
      const tp0 = performance.now();
      const pRes = poseLandmarker.detectForVideo(bitmap, timestamp);
      poseMs = performance.now() - tp0;
      poseLandmarks = pRes.landmarks?.[0]?.map((p) => ({
        x: p.x,
        y: p.y,
        z: p.z,
        visibility: p.visibility,
      }));
      poseWorldLandmarks = pRes.worldLandmarks?.[0];
    }

    if (runHand && handLandmarker) {
      const th0 = performance.now();
      const hRes = handLandmarker.detectForVideo(bitmap, timestamp);
      handMs = performance.now() - th0;
      const count = hRes.landmarks?.length ?? 0;
      handDetections = [];
      for (let i = 0; i < count; i++) {
        const lms = hRes.landmarks[i];
        const wlms = hRes.worldLandmarks?.[i];
        if (!lms || lms.length < 21 || !wlms || wlms.length < 21) continue;
        const cat = hRes.handedness?.[i]?.[0] ?? hRes.handednesses?.[i]?.[0];
        const handedness = cat?.categoryName === 'Left' ? 'Left' : 'Right';
        handDetections.push({
          landmarks: lms.map((p) => ({ x: p.x, y: p.y, z: p.z })),
          worldLandmarks: wlms.map((p) => ({ x: p.x, y: p.y, z: p.z })),
          handedness,
          score: cat?.score ?? 1,
        });
      }
    }

    post({
      type: 'result',
      timestamp,
      faceSample,
      faceLandmarks,
      poseLandmarks,
      poseWorldLandmarks,
      handDetections,
      faceMs,
      poseMs,
      handMs,
    });
  } finally {
    bitmap.close();
  }
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = (e: MessageEvent<WorkerInMessage>) => {
    const msg = e.data;
    if (msg.type === 'init-face') {
      enqueueInit(() => initFace());
    } else if (msg.type === 'init-pose') {
      enqueueInit(() => initPose(msg.complexity));
    } else if (msg.type === 'init-hand') {
      enqueueInit(() => initHand());
    } else if (msg.type === 'frame') {
      handleFrame(msg.bitmap, msg.timestamp, msg.runPose, msg.runHand);
    } else if (msg.type === 'dispose-pose') {
      poseLandmarker?.close();
      poseLandmarker = null;
      poseComplexity = null;
    } else if (msg.type === 'dispose-hand') {
      handLandmarker?.close();
      handLandmarker = null;
    } else if (msg.type === 'dispose') {
      faceLandmarker?.close();
      poseLandmarker?.close();
      handLandmarker?.close();
      faceLandmarker = null;
      poseLandmarker = null;
      handLandmarker = null;
      poseComplexity = null;
    }
  };
}
