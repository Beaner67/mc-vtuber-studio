import * as THREE from 'three';
import { FaceLandmarker, FilesetResolver, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { RawFaceSample } from './math';

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

const mat4 = new THREE.Matrix4();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');

function getBlendshape(categories: { categoryName: string; score: number }[], name: string): number {
  for (let i = 0; i < categories.length; i++) {
    if (categories[i].categoryName === name) return categories[i].score;
  }
  return 0;
}

export interface FaceDetectionOutput {
  sample: RawFaceSample;
  landmarks?: NormalizedLandmark[];
}

export class FaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private initPromise: Promise<void> | null = null;
  private lastVideoTime = -1;

  async init(): Promise<void> {
    if (this.landmarker) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(WASM_URL);
      try {
        this.landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
      } catch {
        // Fallback to CPU delegate if WebGL/GPU delegate is unavailable
        this.landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
      }
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  detect(video: HTMLVideoElement, nowMs: number): FaceDetectionOutput | null {
    if (!this.landmarker || video.readyState < 2) return null;
    if (video.currentTime === this.lastVideoTime) return null;
    this.lastVideoTime = video.currentTime;

    const result = this.landmarker.detectForVideo(video, nowMs);
    const landmarks = result.faceLandmarks?.[0];
    if (!landmarks || landmarks.length < 468) {
      return {
        sample: {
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
        },
      };
    }

    let yaw = 0;
    let pitch = 0;
    let roll = 0;
    const matrix = result.facialTransformationMatrixes?.[0]?.data;
    if (matrix && matrix.length === 16) {
      mat4.fromArray(matrix);
      euler.setFromRotationMatrix(mat4, 'YXZ');
      pitch = euler.x;
      yaw = euler.y;
      roll = euler.z;
    }

    // Use nose tip (1) and eye outer corners (33, 263) for normalized lean
    const nose = landmarks[1];
    const leftEye = landmarks[33];
    const rightEye = landmarks[263];
    const eyeSpan = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y);

    const cats = result.faceBlendshapes?.[0]?.categories ?? [];

    return {
      landmarks,
      sample: {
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
      },
    };
  }

  dispose(): void {
    this.landmarker?.close();
    this.landmarker = null;
    this.initPromise = null;
    this.lastVideoTime = -1;
  }
}
