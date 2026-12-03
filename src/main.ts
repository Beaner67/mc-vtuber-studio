import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createPlaceholderSkin,
  loadDefaultSkin,
  loadSkinFromDataUrl,
  loadSkinFromFile,
  loadSkinFromUsername,
  skinToDataUrl,
  type ParsedSkin,
} from './skin/skinLoader';
import { MinecraftModel, type ModelConfig } from './model/MinecraftModel';
import type { ModelType, VrmModel } from './model/VrmModel';
import {
  NEUTRAL_POSE,
  TrackingPipeline,
  type ProcessedFacePose,
  type RawFaceSample,
  type TrackingConfig,
} from './tracking/math';
import { listVideoDevices, WebcamManager } from './tracking/webcam';
import { PreviewOverlay } from './tracking/previewOverlay';
import type { WorkerTrackerClient } from './tracking/workerTracker';
import { listAudioDevices, MicManager } from './audio/mic';
import { MouthTracker, type MouthConfig } from './tracking/mouth';
import { ArmPoseSolver, type ArmPoseConfig, type ArmRigOutput, type PoseLandmarkPoint } from './tracking/poseMath';
import { BackgroundController, type BackgroundConfig } from './scene/background';
import { SceneLighting, type CustomLightSpec, type LightingConfig } from './scene/lighting';
import { applyCameraPreset, applyCameraSettings, type CameraConfig } from './scene/camera';
import {
  parseResolution,
  PerfMonitor,
  shadowQualityToMapSize,
  type PerformanceConfig,
} from './perf/performance';
import { clearBackgroundBlob, loadBackgroundBlob, saveBackgroundBlob } from './storage/mediaDb';
import {
  clearStateStorage,
  createDefaultState,
  loadStateFromStorage,
  parseImportedSettings,
  saveStateToStorage,
  serializeSettings,
  type SavedAppState,
} from './storage/settingsStore';
import {
  clearStoredFaces,
  cloneFaceSet,
  composeFace8x8,
  guessStarterFaces,
  saveFacesToStorage,
  type FaceGrid,
  type FaceSet,
} from './faces/faceModel';
import { FaceEditorModal } from './faces/faceEditor';
import { ObsClient, type ObsPoseMessage } from './obs/obsClient';
import { createStudioGui } from './ui/gui';
import { UiOverlay } from './ui/notifications';

const isOverlayMode =
  window.location.pathname === '/overlay' ||
  new URLSearchParams(window.location.search).has('overlay');

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const bgLayer = document.getElementById('bg-layer') as HTMLElement;
const fileInput = document.getElementById('skin-file-input') as HTMLInputElement;
const vrmFileInput = document.getElementById('vrm-file-input') as HTMLInputElement;
const bgFileInput = document.getElementById('bg-file-input') as HTMLInputElement;
const settingsFileInput = document.getElementById('settings-file-input') as HTMLInputElement;
const previewWrap = document.getElementById('preview-wrap') as HTMLElement;
const webcamVideo = document.getElementById('webcam-video') as HTMLVideoElement;
const previewCanvas = document.getElementById('preview-overlay') as HTMLCanvasElement;

const ui = new UiOverlay();
const preview = new PreviewOverlay(previewWrap, webcamVideo, previewCanvas);
const bgController = new BackgroundController(bgLayer);

const initialSaved = loadStateFromStorage();

let modelType: ModelType = 'minecraft';
let vrmModel: VrmModel | null = null;
let modelConfig: ModelConfig = { ...initialSaved.model };
let trackingConfig: TrackingConfig = { ...initialSaved.tracking };
let mouthConfig: MouthConfig = { ...initialSaved.mouth };
let armConfig: ArmPoseConfig = { ...initialSaved.arms };
let bgConfig: BackgroundConfig = { ...initialSaved.background };
let lightingConfig: LightingConfig = { ...initialSaved.lighting };
let customLights: CustomLightSpec[] = initialSaved.customLights.map((l) => ({ ...l }));
let cameraConfig: CameraConfig = { ...initialSaved.camera };
let perfConfig: PerformanceConfig = { ...initialSaved.performance };

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setClearColor(0x000000, 0);

function applyRenderScale(): void {
  const dpr = Math.max(0.4, Math.min(2.0, (window.devicePixelRatio || 1) * perfConfig.renderScale));
  renderer.setPixelRatio(dpr);
}
applyRenderScale();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(cameraConfig.fov, window.innerWidth / window.innerHeight, 0.1, 100);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
applyCameraPreset(camera, controls, cameraConfig.preset);
applyCameraSettings(camera, controls, cameraConfig);

const lighting = new SceneLighting(scene, lightingConfig);
for (const spec of customLights) {
  lighting.addCustomLight(spec);
}

function applyShadowSettings(): void {
  const mapSize = shadowQualityToMapSize(perfConfig.shadowQuality);
  if (mapSize === null) {
    lightingConfig.shadows = false;
  } else {
    lighting.setShadowQuality(mapSize);
  }
  lighting.applyConfig(lightingConfig, renderer);
  model?.setShadowsEnabled(lightingConfig.shadows);
  vrmModel?.setShadowsEnabled(lightingConfig.shadows);
}

bgController.applyConfig(bgConfig);

let currentSkin: ParsedSkin = createPlaceholderSkin();
let skinDataUrl: string | null = initialSaved.skinDataUrl ?? null;
let activeFaces: FaceSet = initialSaved.faces ? cloneFaceSet(initialSaved.faces) : guessStarterFaces(currentSkin);
let facesCustomized = Boolean(initialSaved.faces);

const model = new MinecraftModel(currentSkin, modelConfig);
model.setFace8x8(activeFaces.normal, facesCustomized || currentSkin.hdScale === 1);
model.setShadowsEnabled(lightingConfig.shadows);
scene.add(model.root);
applyShadowSettings();

let workerTracker: WorkerTrackerClient | null = null;
const pipeline = new TrackingPipeline();
const mic = new MicManager();
const mouthTracker = new MouthTracker();
const armSolver = new ArmPoseSolver();
const perfMonitor = new PerfMonitor();

let latestRawSample: RawFaceSample | null = null;
let latestFacePose: ProcessedFacePose = { ...NEUTRAL_POSE };
let latestPoseLandmarks: PoseLandmarkPoint[] | undefined;
let latestPoseWorldLandmarks: PoseLandmarkPoint[] | undefined;
let lastBlinkLeft = false;
let lastBlinkRight = false;
let trackingNote = 'Tracking off';
let persistTimer = 0;

let obsClient: ObsClient | null = null;
let connectedOverlays = 0;

// Overlay mode cached pose objects
const remoteLeftUpper = new THREE.Quaternion();
const remoteLeftFore = new THREE.Quaternion();
const remoteRightUpper = new THREE.Quaternion();
const remoteRightFore = new THREE.Quaternion();
let remoteArmPose: ArmRigOutput = {
  leftUpperQuat: remoteLeftUpper,
  leftForeQuat: remoteLeftFore,
  rightUpperQuat: remoteRightUpper,
  rightForeQuat: remoteRightFore,
  idleBreathY: 0,
  idleBreathPitch: 0,
  talkBobY: 0,
  talkBobPitch: 0,
  leftTracked: false,
  rightTracked: false,
};
let remoteFacePose: ProcessedFacePose = { ...NEUTRAL_POSE };
let remoteFaceGrid: FaceGrid | null = null;
let remoteShowFaceOverlay = true;

function collectCurrentState(): SavedAppState {
  return {
    version: 1,
    modelType,
    model: { ...modelConfig },
    tracking: { ...trackingConfig },
    mouth: { ...mouthConfig },
    arms: { ...armConfig },
    background: { ...bgConfig },
    lighting: { ...lightingConfig },
    customLights: customLights.map((l) => ({ ...l })),
    camera: { ...cameraConfig },
    performance: { ...perfConfig },
    faces: facesCustomized ? cloneFaceSet(activeFaces) : null,
    skinDataUrl,
    skinLabel: currentSkin.label,
  };
}

function scheduleSave(): void {
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    const state = collectCurrentState();
    saveStateToStorage(state);
    if (obsClient && !isOverlayMode) {
      void obsClient.pushState(state);
    }
  }, 150);
}

function updateStatusPill(): void {
  if (modelType === 'vrm') {
    const label = vrmModel ? `${vrmModel.label} (VRM)` : 'No VRM loaded';
    ui.setStatus(`${label} • ${trackingNote}`);
    return;
  }
  const armLabel = model.isSlimEffective() ? 'slim' : 'classic';
  const format = currentSkin.isLegacy64x32
    ? '64x32'
    : `${currentSkin.width}x${currentSkin.height}`;
  ui.setStatus(`${currentSkin.label} (${format}, ${armLabel}) • ${trackingNote}`);
}

function setActiveModelType(nextType: ModelType): void {
  modelType = nextType;
  if (nextType === 'vrm') {
    model.root.visible = false;
    if (vrmModel) {
      vrmModel.root.visible = true;
    } else {
      ui.showToast('Drop or upload a .vrm file');
    }
  } else {
    if (vrmModel) vrmModel.root.visible = false;
    model.root.visible = true;
  }
  updateStatusPill();
  scheduleSave();
}

async function handleVrmFile(file: File): Promise<void> {
  try {
    ui.showToast(`Loading ${file.name}...`);
    const { VrmModel } = await import('./model/VrmModel');
    const nextVrm = await VrmModel.loadFromFile(file);
    if (vrmModel) {
      scene.remove(vrmModel.root);
      vrmModel.dispose();
    }
    vrmModel = nextVrm;
    vrmModel.setScale(modelConfig.scale);
    vrmModel.setShadowsEnabled(lightingConfig.shadows);
    scene.add(vrmModel.root);
    modelType = 'vrm';
    model.root.visible = false;
    vrmModel.root.visible = true;
    studioGui?.setModelType('vrm');
    updateStatusPill();
    if (vrmModel.capabilities.unsupported.length > 0) {
      ui.showToast(`Loaded ${vrmModel.label} (missing: ${vrmModel.capabilities.unsupported.join(', ')})`);
    } else {
      ui.showToast(`Loaded ${vrmModel.label} (VRM)`);
    }
  } catch (err) {
    ui.showToast(err instanceof Error ? err.message : 'Failed to load VRM model.', true);
  }
}

const webcam = new WebcamManager(webcamVideo, {
  onStatus: (msg) => {
    trackingNote = msg;
    updateStatusPill();
    ui.showToast(msg);
  },
  onReconnected: () => {
    trackingNote = 'Tracking active';
    updateStatusPill();
    ui.showToast('Camera reconnected');
  },
  onError: (msg) => {
    ui.showToast(msg, true);
  },
});

function syncPreviewVisibility(): void {
  preview.setState(webcam.isActive(), trackingConfig.previewSize, trackingConfig.mirror);
  ui.setPreviewVisible(webcam.isActive() && trackingConfig.previewSize !== 'hidden');
}

function applySkin(next: ParsedSkin, preserveFaces = false, isDefault = false, silent = false): void {
  currentSkin = next;
  skinDataUrl = isDefault ? null : skinToDataUrl(next);
  model.setSkin(next);
  modelType = 'minecraft';
  model.root.visible = true;
  if (vrmModel) vrmModel.root.visible = false;
  studioGui?.setModelType('minecraft');
  if (!preserveFaces) {
    activeFaces = guessStarterFaces(next);
    facesCustomized = false;
    clearStoredFaces();
    faceEditor.render();
  }
  updateStatusPill();
  if (!silent) {
    scheduleSave();
    ui.showToast(`Loaded ${next.label} (${model.isSlimEffective() ? 'slim' : 'classic'})`);
  }
}

function handleBackgroundFile(file: File): void {
  const kind = bgController.setFile(file);
  bgConfig = { ...bgConfig, type: kind, url: '' };
  bgController.applyConfig(bgConfig);
  studioGui?.setBackgroundType(kind);
  void saveBackgroundBlob({ blob: file, kind, name: file.name }).catch(() => {});
  if (obsClient && !isOverlayMode) {
    void obsClient.pushBackgroundFile(file, kind);
  }
  scheduleSave();
  ui.showToast(`Loaded background ${kind}`);
}

async function applyImportedState(imported: SavedAppState, fromRemote = false): Promise<void> {
  modelType = imported.modelType === 'vrm' && vrmModel ? 'vrm' : 'minecraft';
  model.root.visible = modelType === 'minecraft';
  if (vrmModel) vrmModel.root.visible = modelType === 'vrm';
  modelConfig = { ...imported.model };
  trackingConfig = { ...imported.tracking };
  mouthConfig = { ...imported.mouth };
  armConfig = { ...imported.arms };
  bgConfig = { ...imported.background };
  lightingConfig = { ...imported.lighting };
  customLights = imported.customLights.map((l) => ({ ...l }));
  cameraConfig = { ...imported.camera };
  perfConfig = { ...imported.performance };

  if (imported.skinDataUrl) {
    if (imported.skinDataUrl !== skinDataUrl) {
      try {
        currentSkin = await loadSkinFromDataUrl(imported.skinDataUrl, imported.skinLabel ?? 'Saved Skin');
        skinDataUrl = imported.skinDataUrl;
        model.setSkin(currentSkin);
      } catch {
        currentSkin = createPlaceholderSkin();
        skinDataUrl = null;
        model.setSkin(currentSkin);
      }
    }
  } else if (skinDataUrl !== null) {
    try {
      currentSkin = await loadDefaultSkin();
    } catch {
      currentSkin = createPlaceholderSkin();
    }
    skinDataUrl = null;
    model.setSkin(currentSkin);
  }

  model.updateConfig(modelConfig);

  if (imported.faces) {
    activeFaces = cloneFaceSet(imported.faces);
    facesCustomized = true;
    if (!fromRemote) saveFacesToStorage(activeFaces);
  } else {
    activeFaces = guessStarterFaces(currentSkin);
    facesCustomized = false;
    if (!fromRemote) clearStoredFaces();
  }
  if (!fromRemote) faceEditor.render();

  lighting.clearCustomLights();
  for (const spec of customLights) {
    lighting.addCustomLight(spec);
  }
  applyShadowSettings();
  applyRenderScale();
  ui.setPerfVisible(!isOverlayMode && perfConfig.showReadout);
  if (!isOverlayMode) syncPreviewVisibility();

  applyCameraPreset(camera, controls, cameraConfig.preset);
  applyCameraSettings(camera, controls, cameraConfig);
  if (isOverlayMode) controls.enabled = false;

  if ((bgConfig.type === 'image' || bgConfig.type === 'video') && !bgConfig.url) {
    if (fromRemote) {
      bgController.setMediaUrl(`/api/background?v=${Date.now()}`, bgConfig.type);
    } else {
      const stored = await loadBackgroundBlob().catch(() => null);
      if (stored) bgController.setFile(new File([stored.blob], stored.name, { type: stored.blob.type }));
    }
  }
  bgController.applyConfig(bgConfig);

  if (!fromRemote) {
    studioGui?.syncAll(collectCurrentState());
    updateStatusPill();
    saveStateToStorage(collectCurrentState());
  }
}

async function handleDroppedOrSelectedFile(file: File): Promise<void> {
  if (file.name.toLowerCase().endsWith('.vrm')) {
    await handleVrmFile(file);
    return;
  }

  if (file.name.toLowerCase().endsWith('.json') || file.type === 'application/json') {
    try {
      const imported = parseImportedSettings(await file.text());
      await applyImportedState(imported);
      if (obsClient && !isOverlayMode) void obsClient.pushState(collectCurrentState());
      ui.showToast('Imported settings');
    } catch (err) {
      ui.showToast(err instanceof Error ? err.message : 'Invalid settings JSON.', true);
    }
    return;
  }

  if (file.type.startsWith('video/') || /\.(mp4|webm|mov|ogg|jpg|jpeg|webp|gif)$/i.test(file.name)) {
    handleBackgroundFile(file);
    return;
  }

  try {
    const parsed = await loadSkinFromFile(file);
    applySkin(parsed);
  } catch (err) {
    if (file.type.startsWith('image/')) {
      handleBackgroundFile(file);
    } else {
      ui.showToast(err instanceof Error ? err.message : 'Failed to load file.', true);
    }
  }
}

async function refreshDevices(): Promise<void> {
  try {
    studioGui?.setCameraOptions(await listVideoDevices());
    studioGui?.setMicOptions(await listAudioDevices());
  } catch {
    // Ignore permission errors before capture
  }
}

function calibratePose(): void {
  if (!webcam.isActive() || !latestRawSample?.hasFace) {
    ui.showToast('Look at the camera to calibrate', true);
    return;
  }
  pipeline.calibrate(latestRawSample);
  ui.showToast('Calibrated neutral pose');
}

let uiHidden = false;
function toggleUiHidden(): void {
  uiHidden = !uiHidden;
  ui.setUiHidden(uiHidden);
  if (uiHidden) {
    studioGui?.gui.hide();
    ui.showToast('UI hidden — press H to show');
  } else {
    studioGui?.gui.show();
    ui.hideToast();
  }
}

let webcamToggling = false;
async function toggleWebcam(): Promise<void> {
  if (webcamToggling) return;
  webcamToggling = true;
  try {
    if (webcam.isActive()) {
      webcam.stop();
      workerTracker?.resetState();
      pipeline.reset();
      armSolver.reset();
      latestRawSample = null;
      latestFacePose = { ...NEUTRAL_POSE };
      latestPoseLandmarks = undefined;
      latestPoseWorldLandmarks = undefined;
      lastBlinkLeft = false;
      lastBlinkRight = false;
      model.resetFacePose();
      preview.draw(undefined, 'off');
      syncPreviewVisibility();
      studioGui?.setWebcamButtonLabel(false);
      ui.setWebcamState('off');
      trackingNote = 'Tracking off';
      updateStatusPill();
      return;
    }

    try {
      ui.setWebcamState('starting');
      trackingNote = 'Starting camera...';
      updateStatusPill();
      const { width, height } = parseResolution(perfConfig.cameraResolution);
      await webcam.start(trackingConfig.cameraId, width, height, perfConfig.cameraFps);
      await refreshDevices();
      trackingNote = 'Loading models (worker)...';
      updateStatusPill();
      if (!workerTracker) {
        const { WorkerTrackerClient } = await import('./tracking/workerTracker');
        workerTracker = new WorkerTrackerClient();
      }
      // Initialize sequentially so MediaPipe's global ModuleFactory loader does not race
      const connections = await workerTracker.initFace();
      if (armConfig.enabled) {
        await workerTracker.initPose(armConfig.poseModel);
      }
      preview.setConnections(connections);
      workerTracker.resetState();
      pipeline.reset();
      armSolver.reset();
      syncPreviewVisibility();
      studioGui?.setWebcamButtonLabel(true);
      ui.setWebcamState('on');
      trackingNote = 'Tracking active';
      updateStatusPill();
      ui.showToast('Face & pose tracking active (C calibrate • W stop)');
    } catch (err) {
      console.error('Webcam tracking init failed:', err);
      webcam.stop();
      syncPreviewVisibility();
      studioGui?.setWebcamButtonLabel(false);
      ui.setWebcamState('off');
      trackingNote = 'Tracking off';
      updateStatusPill();
      ui.showToast(err instanceof Error ? err.message : 'Unable to start webcam tracking.', true);
    }
  } finally {
    webcamToggling = false;
  }
}

const faceEditor = new FaceEditorModal({
  getFaces: () => cloneFaceSet(activeFaces),
  onChange: (next) => {
    activeFaces = next;
    facesCustomized = true;
    saveFacesToStorage(activeFaces);
    scheduleSave();
  },
  onGuessFromSkin: () => {
    activeFaces = guessStarterFaces(currentSkin);
    facesCustomized = false;
    saveFacesToStorage(activeFaces);
    scheduleSave();
    ui.showToast('Reset starter faces from skin');
  },
});

const studioGui = isOverlayMode
  ? null
  : createStudioGui(collectCurrentState(), {
      onModelTypeChange: (nextType) => setActiveModelType(nextType),
      onUploadVrmClick: () => vrmFileInput.click(),
      onUploadClick: () => fileInput.click(),
      onLoadUsername: async (username) => {
        try {
          ui.showToast(`Fetching skin for ${username.trim()}...`);
          const parsed = await loadSkinFromUsername(username);
          applySkin(parsed);
        } catch (err) {
          ui.showToast(err instanceof Error ? err.message : 'Failed to load username.', true);
        }
      },
      onResetPlaceholder: () => {
        void loadDefaultSkin().then((skin) => applySkin(skin, false, true)).catch(() => applySkin(createPlaceholderSkin(), false, true));
      },
      onModelConfigChange: (next) => {
        modelConfig = next;
        model.updateConfig(modelConfig);
        vrmModel?.setScale(modelConfig.scale);
        updateStatusPill();
        scheduleSave();
      },
      onToggleWebcam: toggleWebcam,
      onToggleUi: toggleUiHidden,
      onCameraChange: async (deviceId) => {
        if (!webcam.isActive()) return;
        try {
          await webcam.switchCamera(deviceId);
          ui.showToast('Switched camera');
        } catch (err) {
          ui.showToast(err instanceof Error ? err.message : 'Failed to switch camera.', true);
        }
      },
      onCalibrate: calibratePose,
      onResetCalibration: () => {
        pipeline.resetCalibration();
        ui.showToast('Calibration cleared');
      },
      onTrackingConfigChange: (next) => {
        trackingConfig = next;
        syncPreviewVisibility();
        scheduleSave();
      },
      onToggleMic: async () => {
        if (mic.isActive()) {
          mic.stop();
          mouthTracker.reset();
          studioGui?.setMicButtonLabel(false);
          ui.showToast('Microphone stopped');
          return;
        }
        try {
          await mic.start(mouthConfig.micId, mouthConfig.noiseSuppression);
          await refreshDevices();
          studioGui?.setMicButtonLabel(true);
          ui.showToast('Microphone active');
        } catch (err) {
          mic.stop();
          studioGui?.setMicButtonLabel(false);
          ui.showToast(err instanceof Error ? err.message : 'Microphone access denied.', true);
        }
      },
      onMouthConfigChange: (next) => {
        mouthConfig = next;
        void mic.reconfigure(next.micId, next.noiseSuppression).catch(() => {
          ui.showToast('Failed to switch microphone settings.', true);
        });
        scheduleSave();
      },
      onOpenFaceEditor: () => faceEditor.open(),
      onArmConfigChange: (next) => {
        const modelChanged = next.poseModel !== armConfig.poseModel;
        const enabledNow = next.enabled && !armConfig.enabled;
        armConfig = next;
        if (webcam.isActive() && next.enabled && (modelChanged || enabledNow)) {
          void workerTracker?.initPose(next.poseModel).catch((err) => {
            ui.showToast(err instanceof Error ? err.message : 'Failed to load pose model.', true);
          });
        }
        if (!next.enabled) {
          latestPoseLandmarks = undefined;
          latestPoseWorldLandmarks = undefined;
        }
        scheduleSave();
      },
      onBgConfigChange: (next) => {
        bgConfig = next;
        bgController.applyConfig(bgConfig);
        scheduleSave();
      },
      onUploadBgClick: () => bgFileInput.click(),
      onLoadBgUrl: (url, kind) => {
        if (!url.trim()) {
          ui.showToast('Enter a media URL first', true);
          return;
        }
        bgController.setMediaUrl(url, kind);
        bgConfig = { ...bgConfig, type: kind, url };
        bgController.applyConfig(bgConfig);
        studioGui?.setBackgroundType(kind);
        scheduleSave();
        ui.showToast(`Loaded background ${kind} URL`);
      },
      onLightingConfigChange: (next) => {
        lightingConfig = next;
        if (next.shadows && perfConfig.shadowQuality === 'off') {
          perfConfig = { ...perfConfig, shadowQuality: 'medium' };
          studioGui?.syncAll(collectCurrentState());
        }
        applyShadowSettings();
        scheduleSave();
      },
      onAddLight: () => {
        const spec = lighting.addCustomLight();
        customLights.push(spec);
        scheduleSave();
        return spec;
      },
      onUpdateLight: (spec) => {
        lighting.updateCustomLight(spec);
        const idx = customLights.findIndex((l) => l.id === spec.id);
        if (idx >= 0) customLights[idx] = { ...spec };
        scheduleSave();
      },
      onRemoveLight: (id) => {
        lighting.removeCustomLight(id);
        customLights = customLights.filter((l) => l.id !== id);
        scheduleSave();
      },
      onCameraConfigChange: (next, presetChanged) => {
        cameraConfig = next;
        if (presetChanged) applyCameraPreset(camera, controls, next.preset);
        applyCameraSettings(camera, controls, next);
        scheduleSave();
      },
      onPerfConfigChange: (next) => {
        const resChanged =
          next.cameraResolution !== perfConfig.cameraResolution || next.cameraFps !== perfConfig.cameraFps;
        perfConfig = next;
        ui.setPerfVisible(next.showReadout);
        applyRenderScale();
        lightingConfig.shadows = next.shadowQuality !== 'off';
        applyShadowSettings();
        if (resChanged && webcam.isActive()) {
          const { width, height } = parseResolution(next.cameraResolution);
          void webcam.reconfigure(width, height, next.cameraFps);
        }
        scheduleSave();
      },
      onFastPreset: () => {
        modelConfig = { ...modelConfig, outerLayer: 'flat' };
        armConfig = { ...armConfig, poseModel: 'lite' };
        perfConfig = {
          ...perfConfig,
          renderScale: 0.75,
          fpsCap: 30,
          shadowQuality: 'low',
          armEveryNFrames: 3,
          cameraResolution: '320x240',
          cameraFps: 24,
        };
        lightingConfig.shadows = true;
        model.updateConfig(modelConfig);
        applyShadowSettings();
        applyRenderScale();
        studioGui?.syncAll(collectCurrentState());
        if (webcam.isActive()) {
          void webcam.reconfigure(320, 240, 24);
          if (armConfig.enabled) void workerTracker?.initPose('lite');
        }
        scheduleSave();
        ui.showToast('Applied fast laptop preset');
      },
      onExportSettings: () => {
        const blob = new Blob([serializeSettings(collectCurrentState())], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'mc-vtuber-settings.json';
        a.click();
        URL.revokeObjectURL(url);
        ui.showToast('Exported settings JSON');
      },
      onImportSettingsClick: () => settingsFileInput.click(),
      onResetAll: () => {
        clearStateStorage();
        clearStoredFaces();
        void clearBackgroundBlob().catch(() => {});
        if (obsClient) void obsClient.clearServerBackground();
        if (vrmModel) {
          scene.remove(vrmModel.root);
          vrmModel.dispose();
          vrmModel = null;
        }
        modelType = 'minecraft';
        model.root.visible = true;
        bgController.dispose();
        const def = createDefaultState();
        void applyImportedState(def).then(() => {
          if (obsClient) void obsClient.pushState(collectCurrentState());
          ui.showToast('Reset all settings to defaults');
        });
      },
      onCopyOverlayUrl: (url) => {
        void navigator.clipboard?.writeText(url).then(
          () => ui.showToast('Copied overlay URL'),
          () => ui.showToast(`Overlay URL: ${url}`),
        );
      },
    });

if (isOverlayMode) {
  ui.setUiHidden(true);
  controls.enabled = false;
  obsClient = new ObsClient('overlay', {
    onRemoteState: (state) => {
      void applyImportedState(state, true);
    },
    onRemotePose: (msg: ObsPoseMessage) => {
      remoteFacePose = msg.face;
      remoteLeftUpper.fromArray(msg.arms.leftUpperQuat);
      remoteLeftFore.fromArray(msg.arms.leftForeQuat);
      remoteRightUpper.fromArray(msg.arms.rightUpperQuat);
      remoteRightFore.fromArray(msg.arms.rightForeQuat);
      remoteArmPose = {
        leftUpperQuat: remoteLeftUpper,
        leftForeQuat: remoteLeftFore,
        rightUpperQuat: remoteRightUpper,
        rightForeQuat: remoteRightFore,
        idleBreathY: msg.arms.idleBreathY,
        idleBreathPitch: msg.arms.idleBreathPitch,
        talkBobY: msg.arms.talkBobY,
        talkBobPitch: msg.arms.talkBobPitch,
        leftTracked: msg.arms.leftTracked,
        rightTracked: msg.arms.rightTracked,
      };
      remoteFaceGrid = msg.faceGrid;
      remoteShowFaceOverlay = msg.showFaceOverlay;
      if (msg.camPos && msg.camTarget) {
        camera.position.set(...msg.camPos);
        controls.target.set(...msg.camTarget);
        controls.update();
      }
    },
    onBackgroundUpdated: (version, kind) => {
      bgConfig = { ...bgConfig, type: kind };
      bgController.setMediaUrl(`/api/background?v=${version}`, kind);
      bgController.applyConfig(bgConfig);
    },
    onBackgroundCleared: () => {
      bgController.dispose();
      bgController.applyConfig(bgConfig);
    },
  });
  obsClient.connect();
  void ObsClient.fetchServerState().then((remote) => {
    if (remote) {
      void applyImportedState(remote, true);
    } else {
      void loadDefaultSkin().then((skin) => applySkin(skin, false, true, true)).catch(() => {});
    }
  });
} else {
  ui.setPerfVisible(perfConfig.showReadout);
  ui.onWebcamToggleClick(() => {
    void toggleWebcam();
  });
  updateStatusPill();
  void refreshDevices();
  navigator.mediaDevices?.addEventListener('devicechange', () => {
    void refreshDevices();
  });

  // Probe local OBS server; hide OBS section on static/hosted builds
  void ObsClient.probeServer().then((available) => {
    if (!available) return;
    const overlayUrl = `${window.location.origin}/overlay`;
    studioGui?.showObsSection(overlayUrl);
    obsClient = new ObsClient('control', {
      onOverlayCount: (count) => {
        connectedOverlays = count;
        studioGui?.setOverlayCount(count);
        if (count > 0) void obsClient?.pushState(collectCurrentState());
      },
    });
    obsClient.connect();
    void obsClient.pushState(collectCurrentState());
  });

  // Restore saved custom skin (or load built-in default PNG skin) & IndexedDB background media on startup
  void (async () => {
    if (initialSaved.skinDataUrl) {
      try {
        const restored = await loadSkinFromDataUrl(
          initialSaved.skinDataUrl,
          initialSaved.skinLabel ?? 'Saved Skin',
        );
        applySkin(restored, true, false, true);
      } catch {
        try {
          applySkin(await loadDefaultSkin(), Boolean(initialSaved.faces), true, true);
        } catch {
          // Keep procedural fallback
        }
      }
    } else {
      try {
        applySkin(await loadDefaultSkin(), Boolean(initialSaved.faces), true, true);
      } catch {
        // Keep procedural fallback
      }
    }
    if ((bgConfig.type === 'image' || bgConfig.type === 'video') && !bgConfig.url) {
      try {
        const media = await loadBackgroundBlob();
        if (media) {
          const file = new File([media.blob], media.name, { type: media.blob.type });
          bgController.setFile(file);
          bgController.applyConfig(bgConfig);
          const client = obsClient as ObsClient | null;
          if (client) void client.pushBackgroundFile(file, media.kind);
        }
      } catch {
        // Ignore IDB failure
      }
    }
  })();

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) void handleDroppedOrSelectedFile(file);
    fileInput.value = '';
  });

  vrmFileInput.addEventListener('change', () => {
    const file = vrmFileInput.files?.[0];
    if (file) void handleVrmFile(file);
    vrmFileInput.value = '';
  });

  bgFileInput.addEventListener('change', () => {
    const file = bgFileInput.files?.[0];
    if (file) handleBackgroundFile(file);
    bgFileInput.value = '';
  });

  settingsFileInput.addEventListener('change', () => {
    const file = settingsFileInput.files?.[0];
    if (file) void handleDroppedOrSelectedFile(file);
    settingsFileInput.value = '';
  });

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    ui.setDropVisible(true);
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) ui.setDropVisible(false);
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    ui.setDropVisible(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) void handleDroppedOrSelectedFile(file);
  });

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (document.getElementById('face-editor-dialog')?.hasAttribute('open')) return;
    const target = e.target;
    if (
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLInputElement &&
        !['checkbox', 'radio', 'range', 'button'].includes(target.type)) ||
      (target instanceof HTMLElement && target.isContentEditable)
    ) {
      return;
    }
    const key = e.key.toLowerCase();
    if (key === 'h') {
      e.preventDefault();
      toggleUiHidden();
    } else if (key === 'w') {
      e.preventDefault();
      void toggleWebcam();
    } else if (key === 'c') {
      e.preventDefault();
      calibratePose();
    }
  });
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

let lastFrameTime = performance.now();
let lastFaceStatus = 'ok';
let camFrameCounter = 0;

function animate(now = performance.now()): void {
  requestAnimationFrame(animate);

  if (perfConfig.fpsCap > 0 && now - lastFrameTime < 1000 / perfConfig.fpsCap - 1) {
    return;
  }

  const tStart = performance.now();
  const dt = Math.max(1e-3, Math.min(0.1, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  if (isOverlayMode) {
    model.applyRigPose(remoteFacePose, remoteArmPose);
    if (remoteFaceGrid) {
      model.setFace8x8(remoteFaceGrid, remoteShowFaceOverlay);
    }
    renderer.render(scene, camera);
    return;
  }

  let faceMs = 0;
  let poseMs = 0;
  let faceAvail = false;

  if (webcam.isActive() && workerTracker) {
    camFrameCounter++;
    const runPose = armConfig.enabled && camFrameCounter % Math.max(1, perfConfig.armEveryNFrames) === 0;
    workerTracker.pump(webcamVideo, now, runPose);

    const res = workerTracker.consumeResult();
    if (res) {
      faceMs = res.faceMs;
      poseMs = res.poseMs;
      if (res.poseLandmarks !== undefined) latestPoseLandmarks = res.poseLandmarks;
      if (res.poseWorldLandmarks !== undefined) latestPoseWorldLandmarks = res.poseWorldLandmarks;

      if (res.faceSample) {
        latestRawSample = res.faceSample;
        preview.draw(res.faceLandmarks, trackingConfig.previewOverlay, latestPoseLandmarks);

        const { pose, status } = pipeline.step(res.faceSample, dt, trackingConfig);
        latestFacePose = pose;
        lastBlinkLeft = pose.blinkLeft;
        lastBlinkRight = pose.blinkRight;

        if (status !== lastFaceStatus) {
          lastFaceStatus = status;
          if (status === 'held') {
            trackingNote = 'Face lost — holding';
            updateStatusPill();
          } else if (status === 'recentering') {
            trackingNote = 'Face lost — re-centring';
            updateStatusPill();
          } else if (status === 'ok') {
            trackingNote = 'Tracking active';
            updateStatusPill();
          }
        }
      }
    }
    faceAvail = Boolean(latestRawSample?.hasFace);
  }

  const micAvail = mic.isActive();
  const micLevel = micAvail ? mic.getLevel(mouthConfig.micBoost) : 0;
  const jawOpen = faceAvail && latestRawSample ? latestRawSample.jawOpen : 0;

  const mouthRes = mouthTracker.step(
    { micAvailable: micAvail, micLevel, faceAvailable: faceAvail, jawOpen },
    dt,
    mouthConfig,
    lastBlinkLeft && lastBlinkRight,
  );

  ui.updateMouthMeter(
    mouthRes.level,
    mouthConfig.talkingThreshold,
    mouthConfig.loudThreshold,
    mouthRes.displayState,
    mouthRes.activeSourceLabel,
  );

  const armOutput = armSolver.step(
    armConfig.enabled && webcam.isActive() ? latestPoseWorldLandmarks : undefined,
    armConfig.enabled && webcam.isActive() ? latestPoseLandmarks : undefined,
    dt,
    trackingConfig.mirror,
    mouthRes.mouthState === 'normal' ? 0 : mouthRes.level,
    armConfig,
  );

  const composedFace = composeFace8x8(
    activeFaces,
    mouthRes.mouthState,
    lastBlinkLeft,
    lastBlinkRight,
  );
  const showOverlay =
    facesCustomized ||
    currentSkin.hdScale === 1 ||
    mouthRes.mouthState !== 'normal' ||
    lastBlinkLeft ||
    lastBlinkRight;

  if (modelType === 'vrm' && vrmModel) {
    vrmModel.applyFrame(latestFacePose, armOutput, mouthRes, dt);
  } else {
    model.applyRigPose(latestFacePose, armOutput);
    model.setFace8x8(composedFace, showOverlay);
  }

  if (obsClient && connectedOverlays > 0) {
    obsClient.sendPose({
      type: 'pose',
      face: latestFacePose,
      arms: {
        leftUpperQuat: [armOutput.leftUpperQuat.x, armOutput.leftUpperQuat.y, armOutput.leftUpperQuat.z, armOutput.leftUpperQuat.w],
        leftForeQuat: [armOutput.leftForeQuat.x, armOutput.leftForeQuat.y, armOutput.leftForeQuat.z, armOutput.leftForeQuat.w],
        rightUpperQuat: [armOutput.rightUpperQuat.x, armOutput.rightUpperQuat.y, armOutput.rightUpperQuat.z, armOutput.rightUpperQuat.w],
        rightForeQuat: [armOutput.rightForeQuat.x, armOutput.rightForeQuat.y, armOutput.rightForeQuat.z, armOutput.rightForeQuat.w],
        idleBreathY: armOutput.idleBreathY,
        idleBreathPitch: armOutput.idleBreathPitch,
        talkBobY: armOutput.talkBobY,
        talkBobPitch: armOutput.talkBobPitch,
        leftTracked: armOutput.leftTracked,
        rightTracked: armOutput.rightTracked,
      },
      faceGrid: composedFace,
      showFaceOverlay: showOverlay,
      camPos: [camera.position.x, camera.position.y, camera.position.z],
      camTarget: [controls.target.x, controls.target.y, controls.target.z],
    });
  }

  const tr0 = performance.now();
  controls.update();
  renderer.render(scene, camera);
  const renderMs = performance.now() - tr0;
  const totalMs = performance.now() - tStart;

  const sample = perfMonitor.record(now, totalMs, faceMs, poseMs, renderMs);
  if (sample && perfConfig.showReadout) {
    ui.updatePerfReadout(sample, webcam.isActive());
  }
}
animate();
