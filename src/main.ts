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
import {
  ArmPoseSolver,
  type ArmPoseConfig,
  type ArmRigOutput,
  type HandDetectionInput,
  type PoseLandmarkPoint,
} from './tracking/poseMath';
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
  SETTINGS_STORAGE_KEY,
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
import {
  ObsClient,
  type ObsAppearancePayload,
  type ObsPoseMessage,
  type ObsSkinKind,
  type ServerConfig,
} from './obs/obsClient';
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

const hasLocalSavedState = (() => {
  try {
    return Boolean(localStorage.getItem(SETTINGS_STORAGE_KEY));
  } catch {
    return false;
  }
})();
let currentSkin: ParsedSkin = createPlaceholderSkin();
let currentSkinKind: ObsSkinKind = 'placeholder';
let skinDataUrl: string | null = initialSaved.skinDataUrl ?? null;
let serverSkinDataUrl: string | null = initialSaved.skinDataUrl ?? null;
let activeFaces: FaceSet = initialSaved.faces ? cloneFaceSet(initialSaved.faces) : guessStarterFaces(currentSkin);
let facesCustomized = Boolean(initialSaved.faces);
let hasRemoteAppearance = false;
let startupSkinPromise: Promise<void> = Promise.resolve();
let overlayApplyQueue: Promise<void> = Promise.resolve();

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
let targetFacePose: ProcessedFacePose = { ...NEUTRAL_POSE };
let latestFacePose: ProcessedFacePose = { ...NEUTRAL_POSE };
let lastFaceTimestampMs = 0;
let latestPoseLandmarks: PoseLandmarkPoint[] | undefined;
let latestPoseWorldLandmarks: PoseLandmarkPoint[] | undefined;
let latestHandDetections: HandDetectionInput[] | undefined;
let lastBlinkLeft = false;
let lastBlinkRight = false;
let trackingNote = 'Tracking off';
let persistTimer = 0;
let appearanceTimer = 0;

let obsClient: ObsClient | null = null;
let obsAuthKey: string | undefined;
let obsRequireKeys = false;
let connectedOverlays = 0;

const ROOM_KEYS_STORAGE_KEY = 'mc-vtuber:room-keys:v1';

interface StoredRoomKeys {
  ownerKey: string;
  viewKey: string | null;
}

function loadRoomKeys(): StoredRoomKeys | null {
  try {
    const raw = localStorage.getItem(ROOM_KEYS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRoomKeys>;
    if (typeof parsed.ownerKey === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(parsed.ownerKey)) {
      return {
        ownerKey: parsed.ownerKey,
        viewKey:
          typeof parsed.viewKey === 'string' && /^[0-9a-f]{32}$/.test(parsed.viewKey)
            ? parsed.viewKey
            : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveRoomKeys(keys: StoredRoomKeys): void {
  try {
    localStorage.setItem(ROOM_KEYS_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // Ignore storage errors
  }
}

function clearRoomKeys(): void {
  try {
    localStorage.removeItem(ROOM_KEYS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

function parseHashParam(name: string): string | null {
  try {
    const raw = window.location.hash.replace(/^#/, '');
    if (!raw) return null;
    return new URLSearchParams(raw).get(name);
  } catch {
    return null;
  }
}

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

function collectAppearancePayload(): ObsAppearancePayload {
  return {
    skinDataUrl: currentSkinKind === 'custom' ? serverSkinDataUrl : null,
    skinKind: currentSkinKind,
    skinLabel: currentSkin.label,
    armMode: modelConfig.armMode,
    detectedSlim: currentSkin.detectedSlim,
    faces: cloneFaceSet(activeFaces),
    facesCustomized,
    updatedAt: Date.now(),
  };
}

function pushAppearanceNow(): void {
  window.clearTimeout(appearanceTimer);
  if (obsClient && !isOverlayMode) {
    void obsClient.pushAppearance(collectAppearancePayload());
  }
}

function scheduleAppearancePush(): void {
  window.clearTimeout(appearanceTimer);
  appearanceTimer = window.setTimeout(() => {
    if (obsClient && !isOverlayMode) {
      void obsClient.pushAppearance(collectAppearancePayload());
    }
  }, 40);
}

function syncCurrentFaceOverlay(): void {
  const showOverlay = facesCustomized || currentSkin.hdScale === 1;
  model.setFace8x8(activeFaces.normal, showOverlay);
}

function enqueueOverlayTask(fn: () => Promise<void>): void {
  overlayApplyQueue = overlayApplyQueue.then(fn).catch(() => {});
}

async function applyRemoteAppearance(appearance: ObsAppearancePayload): Promise<void> {
  hasRemoteAppearance = true;
  remoteFaceGrid = null;

  const nextKind: ObsSkinKind =
    appearance.skinKind === 'custom' && appearance.skinDataUrl
      ? 'custom'
      : appearance.skinKind === 'placeholder'
        ? 'placeholder'
        : 'default';

  if (nextKind === 'custom' && appearance.skinDataUrl) {
    const sameSkin =
      currentSkinKind === 'custom' &&
      serverSkinDataUrl === appearance.skinDataUrl &&
      currentSkin.detectedSlim === Boolean(appearance.detectedSlim) &&
      currentSkin.label === (appearance.skinLabel || 'Saved Skin');
    if (!sameSkin) {
      try {
        currentSkin = await loadSkinFromDataUrl(
          appearance.skinDataUrl,
          appearance.skinLabel || 'Saved Skin',
          appearance.detectedSlim,
        );
        currentSkinKind = 'custom';
        serverSkinDataUrl = appearance.skinDataUrl;
        skinDataUrl = skinToDataUrl(currentSkin);
        model.setSkin(currentSkin);
      } catch {
        currentSkin = createPlaceholderSkin();
        currentSkinKind = 'placeholder';
        serverSkinDataUrl = null;
        skinDataUrl = null;
        model.setSkin(currentSkin);
      }
    }
  } else if (nextKind === 'default') {
    if (currentSkinKind !== 'default') {
      try {
        currentSkin = await loadDefaultSkin();
        currentSkinKind = 'default';
      } catch {
        currentSkin = createPlaceholderSkin();
        currentSkinKind = 'placeholder';
      }
      serverSkinDataUrl = null;
      skinDataUrl = null;
      model.setSkin(currentSkin);
    }
  } else if (currentSkinKind !== 'placeholder') {
    currentSkin = createPlaceholderSkin();
    currentSkinKind = 'placeholder';
    serverSkinDataUrl = null;
    skinDataUrl = null;
    model.setSkin(currentSkin);
  }

  if (
    appearance.armMode === 'auto' ||
    appearance.armMode === 'classic' ||
    appearance.armMode === 'slim'
  ) {
    if (modelConfig.armMode !== appearance.armMode) {
      modelConfig = { ...modelConfig, armMode: appearance.armMode };
      model.updateConfig(modelConfig);
    }
  }

  if (appearance.faces) {
    activeFaces = cloneFaceSet(appearance.faces);
    facesCustomized = Boolean(appearance.facesCustomized);
  } else {
    activeFaces = guessStarterFaces(currentSkin);
    facesCustomized = false;
  }
  syncCurrentFaceOverlay();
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
  currentSkinKind = isDefault ? 'default' : 'custom';
  skinDataUrl = isDefault ? null : skinToDataUrl(next);
  serverSkinDataUrl = isDefault ? null : skinToDataUrl(next, Infinity);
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
  syncCurrentFaceOverlay();
  updateStatusPill();
  if (!silent) {
    pushAppearanceNow();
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
  const preserveAppearanceFromRemote = fromRemote && hasRemoteAppearance;
  const savedArmMode = modelConfig.armMode;

  modelType = imported.modelType === 'vrm' && vrmModel ? 'vrm' : 'minecraft';
  model.root.visible = modelType === 'minecraft';
  if (vrmModel) vrmModel.root.visible = modelType === 'vrm';
  modelConfig = {
    ...imported.model,
    armMode: preserveAppearanceFromRemote ? savedArmMode : imported.model.armMode,
  };
  trackingConfig = { ...imported.tracking };
  mouthConfig = { ...imported.mouth };
  armConfig = { ...imported.arms };
  bgConfig = { ...imported.background };
  lightingConfig = { ...imported.lighting };
  customLights = imported.customLights.map((l) => ({ ...l }));
  cameraConfig = { ...imported.camera };
  perfConfig = { ...imported.performance };

  if (!preserveAppearanceFromRemote) {
    if (imported.skinDataUrl) {
      if (currentSkinKind !== 'custom' || imported.skinDataUrl !== serverSkinDataUrl) {
        try {
          currentSkin = await loadSkinFromDataUrl(imported.skinDataUrl, imported.skinLabel ?? 'Saved Skin');
          currentSkinKind = 'custom';
          serverSkinDataUrl = imported.skinDataUrl;
          skinDataUrl = imported.skinDataUrl;
          model.setSkin(currentSkin);
        } catch {
          currentSkin = createPlaceholderSkin();
          currentSkinKind = 'placeholder';
          serverSkinDataUrl = null;
          skinDataUrl = null;
          model.setSkin(currentSkin);
        }
      }
    } else if (currentSkinKind !== 'default') {
      try {
        currentSkin = await loadDefaultSkin();
        currentSkinKind = 'default';
      } catch {
        currentSkin = createPlaceholderSkin();
        currentSkinKind = 'placeholder';
      }
      serverSkinDataUrl = null;
      skinDataUrl = null;
      model.setSkin(currentSkin);
    }
  }

  model.updateConfig(modelConfig);

  if (!preserveAppearanceFromRemote) {
    if (imported.faces) {
      activeFaces = cloneFaceSet(imported.faces);
      facesCustomized = true;
      if (!fromRemote) saveFacesToStorage(activeFaces);
    } else {
      activeFaces = guessStarterFaces(currentSkin);
      facesCustomized = false;
      if (!fromRemote) clearStoredFaces();
    }
    syncCurrentFaceOverlay();
    if (!fromRemote) faceEditor.render();
  }

  lighting.clearCustomLights();
  for (const spec of customLights) {
    lighting.addCustomLight(spec);
  }
  applyShadowSettings();
  applyRenderScale();
  ui.setPerfVisible(!isOverlayMode && perfConfig.showReadout);
  if (!isOverlayMode) {
    syncPreviewVisibility();
    if (webcam.isActive() && workerTracker) {
      if (armConfig.enabled && armConfig.handTracking) {
        void workerTracker
          .initHand()
          .then((conns) => preview.setHandConnections(conns))
          .catch(() => {});
      } else {
        latestHandDetections = undefined;
        workerTracker.disposeHand();
      }
    }
  }

  applyCameraPreset(camera, controls, cameraConfig.preset);
  applyCameraSettings(camera, controls, cameraConfig);
  if (isOverlayMode) controls.enabled = false;

  if ((bgConfig.type === 'image' || bgConfig.type === 'video') && !bgConfig.url) {
    if (fromRemote) {
      if (obsRequireKeys && obsAuthKey) {
        const bg = await ObsClient.fetchServerBackground(obsAuthKey);
        if (bg) bgController.setFile(bg.file);
      } else {
        bgController.setMediaUrl(`/api/background?v=${Date.now()}`, bgConfig.type);
      }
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
    pushAppearanceNow();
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
      targetFacePose = { ...NEUTRAL_POSE };
      latestFacePose = { ...NEUTRAL_POSE };
      lastFaceTimestampMs = 0;
      latestPoseLandmarks = undefined;
      latestPoseWorldLandmarks = undefined;
      latestHandDetections = undefined;
      perfMonitor.resetBaseline();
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
        if (armConfig.handTracking) {
          const handConns = await workerTracker.initHand();
          preview.setHandConnections(handConns);
        }
      }
      preview.setConnections(connections);
      workerTracker.resetState();
      pipeline.reset();
      armSolver.reset();
      targetFacePose = { ...NEUTRAL_POSE };
      latestFacePose = { ...NEUTRAL_POSE };
      lastFaceTimestampMs = 0;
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
    scheduleAppearancePush();
    scheduleSave();
  },
  onGuessFromSkin: () => {
    activeFaces = guessStarterFaces(currentSkin);
    facesCustomized = false;
    saveFacesToStorage(activeFaces);
    pushAppearanceNow();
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
        const armModeChanged = next.armMode !== modelConfig.armMode;
        modelConfig = next;
        model.updateConfig(modelConfig);
        vrmModel?.setScale(modelConfig.scale);
        updateStatusPill();
        if (armModeChanged) pushAppearanceNow();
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
        const handEnabledNow = next.enabled && next.handTracking && (!armConfig.handTracking || !armConfig.enabled);
        armConfig = next;
        if (webcam.isActive() && next.enabled && (modelChanged || enabledNow)) {
          void workerTracker?.initPose(next.poseModel).catch((err) => {
            ui.showToast(err instanceof Error ? err.message : 'Failed to load pose model.', true);
          });
        }
        if (webcam.isActive() && handEnabledNow && workerTracker) {
          void workerTracker
            .initHand()
            .then((conns) => preview.setHandConnections(conns))
            .catch((err) => {
              ui.showToast(err instanceof Error ? err.message : 'Failed to load hand model.', true);
            });
        }
        if (!next.enabled) {
          latestPoseLandmarks = undefined;
          latestPoseWorldLandmarks = undefined;
        }
        if (!next.enabled || !next.handTracking) {
          latestHandDetections = undefined;
          workerTracker?.disposeHand();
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
      onCreateObsLink: async () => {
        try {
          const keys = await ObsClient.createRoom();
          saveRoomKeys({ ownerKey: keys.ownerKey, viewKey: keys.viewKey });
          const overlayUrl = `${window.location.origin}/overlay#key=${keys.viewKey}`;
          studioGui?.setObsRoomState({ requireKeys: true, hasRoom: true, overlayUrl });
          connectControlObsClient?.(keys.ownerKey, true);
          void navigator.clipboard?.writeText(overlayUrl).then(
            () => ui.showToast('Created & copied OBS link'),
            () => ui.showToast('Created OBS link'),
          );
        } catch (err) {
          ui.showToast(err instanceof Error ? err.message : 'Failed to create OBS link.', true);
        }
      },
      onCopyOverlayUrl: (url) => {
        void navigator.clipboard?.writeText(url).then(
          () => ui.showToast('Copied OBS link'),
          () => ui.showToast(`OBS link: ${url}`),
        );
      },
      onResetObsLink: async () => {
        const keys = loadRoomKeys();
        if (!keys?.ownerKey) {
          ui.showToast('Create an OBS link first', true);
          return;
        }
        try {
          const { viewKey } = await ObsClient.resetViewKey(keys.ownerKey);
          saveRoomKeys({ ownerKey: keys.ownerKey, viewKey });
          const overlayUrl = `${window.location.origin}/overlay#key=${viewKey}`;
          studioGui?.setObsRoomState({ requireKeys: true, hasRoom: true, overlayUrl });
          void navigator.clipboard?.writeText(overlayUrl).then(
            () => ui.showToast('Reset & copied OBS link — old links disconnected'),
            () => ui.showToast('Reset OBS link — old links disconnected'),
          );
        } catch (err) {
          ui.showToast(err instanceof Error ? err.message : 'Failed to reset OBS link.', true);
        }
      },
      onCopyOwnerBackupLink: () => {
        const keys = loadRoomKeys();
        if (!keys?.ownerKey) {
          ui.showToast('Create an OBS link first', true);
          return;
        }
        const backupUrl = `${window.location.origin}/#owner=${keys.ownerKey}`;
        void navigator.clipboard?.writeText(backupUrl).then(
          () => ui.showToast('Copied owner backup link (keep private)'),
          () => ui.showToast('Failed to copy owner backup link.', true),
        );
      },
    });

let connectControlObsClient: ((ownerKey?: string, pushLocalBg?: boolean) => void) | null = null;

if (isOverlayMode) {
  ui.setUiHidden(true);
  controls.enabled = false;

  enqueueOverlayTask(async () => {
    const cfg = await ObsClient.fetchConfig();
    obsRequireKeys = Boolean(cfg?.requireKeys);

    let viewKey: string | undefined;
    if (obsRequireKeys) {
      const hashKey = parseHashParam('key');
      if (!hashKey || !/^[0-9a-f]{32}$/.test(hashKey)) {
        ui.showToast('Missing or invalid OBS link key', true);
        try {
          applySkin(await loadDefaultSkin(), false, true, true);
        } catch {
          // Keep procedural fallback
        }
        return;
      }
      viewKey = hashKey;
      obsAuthKey = hashKey;
    }

    obsClient = new ObsClient(
      'overlay',
      {
        onOpen: (isReconnect) => {
          if (isReconnect) {
            void ObsClient.fetchServerAppearance(obsAuthKey).then((appearance) => {
              if (appearance) enqueueOverlayTask(() => applyRemoteAppearance(appearance));
            });
          }
        },
        onAuthRejected: () => {
          ui.showToast('OBS link was reset or is invalid', true);
        },
        onRemoteState: (state) => {
          enqueueOverlayTask(() => applyImportedState(state, true));
        },
        onRemoteAppearance: (appearance) => {
          enqueueOverlayTask(() => applyRemoteAppearance(appearance));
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
          if (obsRequireKeys && obsAuthKey) {
            void ObsClient.fetchServerBackground(obsAuthKey).then((bg) => {
              if (bg) {
                bgController.setFile(bg.file);
                bgController.applyConfig(bgConfig);
              }
            });
          } else {
            bgController.setMediaUrl(`/api/background?v=${version}`, kind);
            bgController.applyConfig(bgConfig);
          }
        },
        onBackgroundCleared: () => {
          bgController.dispose();
          bgController.applyConfig(bgConfig);
        },
      },
      obsRequireKeys ? { key: viewKey, requireKeys: true } : undefined,
    );
    obsClient.connect();

    const [remoteState, remoteAppearance] = await Promise.all([
      ObsClient.fetchServerState(obsAuthKey),
      ObsClient.fetchServerAppearance(obsAuthKey),
    ]);
    if (remoteAppearance) {
      await applyRemoteAppearance(remoteAppearance);
    }
    if (remoteState) {
      await applyImportedState(remoteState, true);
    } else if (!remoteAppearance) {
      try {
        applySkin(await loadDefaultSkin(), false, true, true);
      } catch {
        // Keep procedural fallback
      }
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

  // Check for owner backup key in URL fragment (#owner=...) and scrub from address bar
  let restoredFromOwnerBackup = false;
  const ownerFromHash = parseHashParam('owner');
  if (ownerFromHash && /^[A-Za-z0-9_-]{32,128}$/.test(ownerFromHash)) {
    const existing = loadRoomKeys();
    saveRoomKeys({
      ownerKey: ownerFromHash,
      viewKey: existing?.ownerKey === ownerFromHash ? existing.viewKey : null,
    });
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    restoredFromOwnerBackup = true;
  }

  const serverConfigPromise: Promise<ServerConfig | null> = ObsClient.fetchConfig();

  // Restore saved custom skin (or load built-in default PNG skin) & IndexedDB background media on startup
  const needsServerSkinFallback =
    (!hasLocalSavedState ||
      (Boolean(initialSaved.skinLabel) &&
        initialSaved.skinLabel !== 'Default' &&
        initialSaved.skinLabel !== 'Placeholder')) &&
    !initialSaved.skinDataUrl;

  startupSkinPromise = (async () => {
    const cfg = await serverConfigPromise;
    const savedKeys = cfg?.requireKeys ? loadRoomKeys() : null;

    if (cfg?.requireKeys && restoredFromOwnerBackup && savedKeys) {
      obsRequireKeys = true;
      obsAuthKey = savedKeys.ownerKey;
      const [remoteApp, remoteState] = await Promise.all([
        ObsClient.fetchServerAppearance(savedKeys.ownerKey),
        ObsClient.fetchServerState(savedKeys.ownerKey),
      ]);
      if (remoteApp) {
        await applyRemoteAppearance(remoteApp);
        faceEditor.render();
      }
      if (remoteState) {
        await applyImportedState(remoteState, true);
        studioGui?.syncAll(collectCurrentState());
        saveStateToStorage(collectCurrentState());
        updateStatusPill();
      }
      if (remoteApp || remoteState) return;
    }

    if (initialSaved.skinDataUrl) {
      try {
        const restored = await loadSkinFromDataUrl(
          initialSaved.skinDataUrl,
          initialSaved.skinLabel ?? 'Saved Skin',
        );
        applySkin(restored, true, false, true);
        return;
      } catch {
        // Fall through to default skin
      }
    } else if (needsServerSkinFallback && (!cfg?.requireKeys || savedKeys)) {
      const serverApp = await ObsClient.fetchServerAppearance(savedKeys?.ownerKey);
      if (serverApp && serverApp.skinKind === 'custom' && serverApp.skinDataUrl) {
        await applyRemoteAppearance(serverApp);
        faceEditor.render();
        updateStatusPill();
        saveStateToStorage(collectCurrentState());
        return;
      }
    }
    try {
      applySkin(await loadDefaultSkin(), Boolean(initialSaved.faces), true, true);
    } catch {
      // Keep procedural fallback
    }
  })();

  void (async () => {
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

  const isLocalHost = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  let probeAttempts = 0;

  connectControlObsClient = (ownerKey?: string, pushLocalBg = false): void => {
    obsClient?.dispose();
    obsAuthKey = ownerKey;
    obsClient = new ObsClient(
      'control',
      {
        onOpen: (isReconnect) => {
          if (!isReconnect) return;
          void startupSkinPromise.then(() => {
            pushAppearanceNow();
            void obsClient?.pushState(collectCurrentState());
          });
        },
        onAuthRejected: () => {
          clearRoomKeys();
          obsClient?.dispose();
          obsClient = null;
          obsAuthKey = undefined;
          studioGui?.setObsRoomState({ requireKeys: true, hasRoom: false, overlayUrl: '' });
          ui.showToast('Room key invalid — click Create OBS link for a new room', true);
        },
        onOverlayCount: (count) => {
          connectedOverlays = count;
          studioGui?.setOverlayCount(count);
          if (count > 0) {
            void startupSkinPromise.then(() => {
              pushAppearanceNow();
              void obsClient?.pushState(collectCurrentState());
            });
          }
        },
      },
      ownerKey ? { key: ownerKey, requireKeys: true } : undefined,
    );
    obsClient.connect();
    void startupSkinPromise.then(async () => {
      pushAppearanceNow();
      await obsClient?.pushState(collectCurrentState());
      if (pushLocalBg && (bgConfig.type === 'image' || bgConfig.type === 'video') && !bgConfig.url) {
        const media = await loadBackgroundBlob().catch(() => null);
        if (media) {
          const file = new File([media.blob], media.name, { type: media.blob.type });
          await obsClient?.pushBackgroundFile(file, media.kind);
        }
      }
    });
  };

  const applyServerConfig = (cfg: ServerConfig): void => {
    obsRequireKeys = cfg.requireKeys;
    if (!cfg.requireKeys) {
      studioGui?.setObsRoomState({
        requireKeys: false,
        hasRoom: true,
        overlayUrl: `${window.location.origin}/overlay`,
      });
      connectControlObsClient?.(undefined);
      return;
    }

    const keys = loadRoomKeys();
    if (!keys) {
      studioGui?.setObsRoomState({ requireKeys: true, hasRoom: false, overlayUrl: '' });
      return;
    }

    const overlayUrl = keys.viewKey
      ? `${window.location.origin}/overlay#key=${keys.viewKey}`
      : 'Click Reset link to generate OBS link';
    studioGui?.setObsRoomState({ requireKeys: true, hasRoom: true, overlayUrl });
    if (!restoredFromOwnerBackup) {
      connectControlObsClient?.(keys.ownerKey);
    } else {
      // Wait for backup state/appearance restore before connecting WS
      void startupSkinPromise.then(() => {
        connectControlObsClient?.(keys.ownerKey);
      });
    }
  };

  const probeObsServer = (firstCfgPromise?: Promise<ServerConfig | null>): void => {
    const p = firstCfgPromise ?? ObsClient.fetchConfig();
    void p.then((cfg) => {
      if (cfg) {
        applyServerConfig(cfg);
        return;
      }
      if (isLocalHost && probeAttempts < 5) {
        probeAttempts++;
        window.setTimeout(() => probeObsServer(), 1500);
      }
    });
  };
  probeObsServer(serverConfigPromise);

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
  let handMs = 0;
  let faceAvail = false;

  if (webcam.isActive() && workerTracker) {
    camFrameCounter++;
    const frameInterval = Math.max(1, perfConfig.armEveryNFrames);
    const runPose = armConfig.enabled && camFrameCounter % frameInterval === 0;
    const runHand = armConfig.enabled && armConfig.handTracking && camFrameCounter % frameInterval === 0;
    workerTracker.pump(webcamVideo, now, runPose, runHand);

    const res = workerTracker.consumeResult();
    if (res) {
      faceMs = res.faceMs;
      poseMs = res.poseMs;
      handMs = res.handMs ?? 0;
      if (res.poseLandmarks !== undefined) latestPoseLandmarks = res.poseLandmarks;
      if (res.poseWorldLandmarks !== undefined) latestPoseWorldLandmarks = res.poseWorldLandmarks;
      if (res.handDetections !== undefined) {
        latestHandDetections = armConfig.handTracking ? res.handDetections : undefined;
      }

      if (res.faceSample) {
        latestRawSample = res.faceSample;
        preview.draw(
          res.faceLandmarks,
          trackingConfig.previewOverlay,
          latestPoseLandmarks,
          res.timestamp,
          armConfig.enabled && armConfig.handTracking ? latestHandDetections : undefined,
        );

        const sampleDtSec =
          lastFaceTimestampMs > 0 && res.timestamp > lastFaceTimestampMs
            ? Math.max(1e-3, Math.min(0.1, (res.timestamp - lastFaceTimestampMs) / 1000))
            : Math.max(1e-3, Math.min(0.1, 1 / Math.max(1, perfConfig.cameraFps)));
        lastFaceTimestampMs = res.timestamp;

        const { pose, status } = pipeline.step(res.faceSample, sampleDtSec, trackingConfig);
        targetFacePose = pose;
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

    const poseAlpha = 1 - Math.exp(-30 * dt);
    latestFacePose = {
      headYaw: latestFacePose.headYaw + (targetFacePose.headYaw - latestFacePose.headYaw) * poseAlpha,
      headPitch: latestFacePose.headPitch + (targetFacePose.headPitch - latestFacePose.headPitch) * poseAlpha,
      headRoll: latestFacePose.headRoll + (targetFacePose.headRoll - latestFacePose.headRoll) * poseAlpha,
      bodyYaw: latestFacePose.bodyYaw + (targetFacePose.bodyYaw - latestFacePose.bodyYaw) * poseAlpha,
      bodyPitch: latestFacePose.bodyPitch + (targetFacePose.bodyPitch - latestFacePose.bodyPitch) * poseAlpha,
      bodyRoll: latestFacePose.bodyRoll + (targetFacePose.bodyRoll - latestFacePose.bodyRoll) * poseAlpha,
      leanX: latestFacePose.leanX + (targetFacePose.leanX - latestFacePose.leanX) * poseAlpha,
      leanY: latestFacePose.leanY + (targetFacePose.leanY - latestFacePose.leanY) * poseAlpha,
      leanZ: latestFacePose.leanZ + (targetFacePose.leanZ - latestFacePose.leanZ) * poseAlpha,
      blinkLeft: targetFacePose.blinkLeft,
      blinkRight: targetFacePose.blinkRight,
    };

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
    armConfig.enabled && armConfig.handTracking && webcam.isActive() ? latestHandDetections : undefined,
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

  const handActive = armConfig.enabled && armConfig.handTracking && webcam.isActive();
  const sample = perfMonitor.record(now, totalMs, faceMs, poseMs, renderMs, handMs, handActive, webcam.isActive());
  if (sample && perfConfig.showReadout) {
    ui.updatePerfReadout(sample, webcam.isActive(), handActive);
  }
}
animate();
