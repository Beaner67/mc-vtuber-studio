import { DEFAULT_MODEL_CONFIG, type ModelConfig } from '../model/MinecraftModel';
import type { ModelType } from '../model/VrmModel';
import { DEFAULT_TRACKING_CONFIG, type TrackingConfig } from '../tracking/math';
import { DEFAULT_MOUTH_CONFIG, type MouthConfig } from '../tracking/mouth';
import { DEFAULT_ARM_CONFIG, type ArmPoseConfig } from '../tracking/poseMath';
import { DEFAULT_BACKGROUND_CONFIG, type BackgroundConfig } from '../scene/background';
import {
  DEFAULT_LIGHTING_CONFIG,
  type CustomLightSpec,
  type LightingConfig,
} from '../scene/lighting';
import { DEFAULT_CAMERA_CONFIG, type CameraConfig } from '../scene/camera';
import { DEFAULT_PERF_CONFIG, type PerformanceConfig } from '../perf/performance';
import type { FaceSet } from '../faces/faceModel';

export const SETTINGS_STORAGE_KEY = 'mc-vtuber:settings:v1';

export interface SavedAppState {
  version: 1;
  modelType: ModelType;
  model: ModelConfig;
  tracking: TrackingConfig;
  mouth: MouthConfig;
  arms: ArmPoseConfig;
  background: BackgroundConfig;
  lighting: LightingConfig;
  customLights: CustomLightSpec[];
  camera: CameraConfig;
  performance: PerformanceConfig;
  faces?: FaceSet | null;
  skinDataUrl?: string | null;
  skinLabel?: string | null;
}

export function createDefaultState(): SavedAppState {
  return {
    version: 1,
    modelType: 'minecraft',
    model: { ...DEFAULT_MODEL_CONFIG },
    tracking: { ...DEFAULT_TRACKING_CONFIG },
    mouth: { ...DEFAULT_MOUTH_CONFIG },
    arms: { ...DEFAULT_ARM_CONFIG },
    background: { ...DEFAULT_BACKGROUND_CONFIG },
    lighting: { ...DEFAULT_LIGHTING_CONFIG },
    customLights: [],
    camera: { ...DEFAULT_CAMERA_CONFIG },
    performance: { ...DEFAULT_PERF_CONFIG },
    faces: null,
    skinDataUrl: null,
    skinLabel: null,
  };
}

export function mergeWithDefaults(raw: unknown): SavedAppState {
  const def = createDefaultState();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Partial<SavedAppState>;

  return {
    version: 1,
    modelType: obj.modelType === 'vrm' ? 'vrm' : 'minecraft',
    model: { ...def.model, ...(obj.model ?? {}) },
    tracking: { ...def.tracking, ...(obj.tracking ?? {}) },
    mouth: { ...def.mouth, ...(obj.mouth ?? {}) },
    arms: { ...def.arms, ...(obj.arms ?? {}) },
    background: { ...def.background, ...(obj.background ?? {}) },
    lighting: { ...def.lighting, ...(obj.lighting ?? {}) },
    customLights: Array.isArray(obj.customLights)
      ? obj.customLights.filter((l) => l && typeof l.id === 'string')
      : [],
    camera: { ...def.camera, ...(obj.camera ?? {}) },
    performance: { ...def.performance, ...(obj.performance ?? {}) },
    faces: obj.faces ?? null,
    skinDataUrl: typeof obj.skinDataUrl === 'string' ? obj.skinDataUrl : null,
    skinLabel: typeof obj.skinLabel === 'string' ? obj.skinLabel : null,
  };
}

export function saveStateToStorage(state: SavedAppState): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors (e.g. very large HD skin data URL)
    try {
      const compact = { ...state, skinDataUrl: null };
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // Ignore
    }
  }
}

export function loadStateFromStorage(): SavedAppState {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return createDefaultState();
    return mergeWithDefaults(JSON.parse(raw));
  } catch {
    return createDefaultState();
  }
}

export function clearStateStorage(): void {
  try {
    localStorage.removeItem(SETTINGS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function serializeSettings(state: SavedAppState): string {
  return JSON.stringify(state, null, 2);
}

export function parseImportedSettings(jsonText: string): SavedAppState {
  const parsed = JSON.parse(jsonText) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid settings JSON structure.');
  }
  return mergeWithDefaults(parsed);
}
