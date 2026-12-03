import type * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type CameraPreset = 'head' | 'upper' | 'full';

export interface CameraConfig {
  preset: CameraPreset;
  fov: number;
  lockCamera: boolean;
}

export const DEFAULT_CAMERA_CONFIG: CameraConfig = {
  preset: 'full',
  fov: 38,
  lockCamera: false,
};

export function getPresetPose(preset: CameraPreset): {
  pos: [number, number, number];
  target: [number, number, number];
} {
  switch (preset) {
    case 'head':
      return { pos: [0, 1.75, 1.35], target: [0, 1.72, 0] };
    case 'upper':
      return { pos: [0, 1.42, 2.15], target: [0, 1.32, 0] };
    case 'full':
    default:
      return { pos: [0, 1.25, 3.3], target: [0, 1.0, 0] };
  }
}

export function applyCameraPreset(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  preset: CameraPreset,
): void {
  const { pos, target } = getPresetPose(preset);
  camera.position.set(...pos);
  controls.target.set(...target);
  controls.update();
}

export function applyCameraSettings(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  cfg: CameraConfig,
): void {
  if (camera.fov !== cfg.fov) {
    camera.fov = cfg.fov;
    camera.updateProjectionMatrix();
  }
  controls.enabled = !cfg.lockCamera;
}
