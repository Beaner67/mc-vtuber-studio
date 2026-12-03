import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createPlaceholderSkin,
  loadSkinFromDataUrl,
  loadSkinFromFile,
  loadSkinFromUsername,
  skinToDataUrl,
  type ParsedSkin,
} from './skin/skinLoader';
import { MinecraftModel, type ModelConfig } from './model/MinecraftModel';
import {
  NEUTRAL_POSE,
  TrackingPipeline,
  type ProcessedFacePose,
  type RawFaceSample,
  type TrackingConfig,
} from './tracking/math';
import { listVideoDevices, WebcamManager } from './tracking/webcam';
import { PreviewOverlay } from './tracking/previewOverlay';
import { FaceTracker } from './tracking/faceTracker';
import { listAudioDevices, MicManager } from './audio/mic';
import { MouthTracker, type MouthConfig } from './tracking/mouth';
import { ArmPoseSolver, type ArmPoseConfig } from './tracking/poseMath';
import { PoseTracker, type PoseDetectionOutput } from './tracking/poseTracker';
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
  type FaceSet,
} from './faces/faceModel';
import { FaceEditorModal } from './faces/faceEditor';
import { createStudioGui } from './ui/gui';
import { UiOverlay } from './ui/notifications';

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const bgLayer = document.getElementById('bg-layer') as HTMLElement;
const fileInput = document.getElementById('skin-file-input') as HTMLInputElement;
const bgFileInput = document.getElementById('bg-file-input') as HTMLInputElement;
const settingsFileInput = document.getElementById('settings-file-input') as HTMLInputElement;
const previewWrap = document.getElementById('preview-wrap') as HTMLElement;
const webcamVideo = document.getElementById('webcam-video') as HTMLVideoElement;
const previewCanvas = document.getElementById('preview-overlay') as HTMLCanvasElement;

const ui = new UiOverlay();
const preview = new PreviewOverlay(previewWrap, webcamVideo, previewCanvas);
const bgController = new BackgroundController(bgLayer);

const initialSaved = loadStateFromStorage();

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
}

bgController.applyConfig(bgConfig);

let currentSkin: ParsedSkin = createPlaceholderSkin();
let skinDataUrl: string | null = initialSaved.skinDataUrl ?? null;
let activeFaces: FaceSet = initialSaved.faces ? cloneFaceSet(initialSaved.faces) : guessStarterFaces(currentSkin);
let facesCustomized = Boolean(initialSaved.faces);

const model = new MinecraftModel(currentSkin, modelConfig);
model.setFace8x8(activeFaces.normal, facesCustomized || currentSkin.hdScale === 1);
scene.add(model.root);
applyShadowSettings();

const faceTracker = new FaceTracker();
const poseTracker = new PoseTracker();
const pipeline = new TrackingPipeline();
const mic = new MicManager();
const mouthTracker = new MouthTracker();
const armSolver = new ArmPoseSolver();
const perfMonitor = new PerfMonitor();

let latestRawSample: RawFaceSample | null = null;
let latestFacePose: ProcessedFacePose = { ...NEUTRAL_POSE };
let latestPoseOutput: PoseDetectionOutput | null = null;
let lastBlinkLeft = false;
let lastBlinkRight = false;
let trackingNote = 'Tracking off';
let persistTimer = 0;

function collectCurrentState(): SavedAppState {
  return {
    version: 1,
    model: { ...modelConfig },
    tracking: { ...trackingConfig },
    mouth: { ...mouthConfig },
    arms: { ...armConfig },
    background: { ...bgConfig },
    lighting: { ...lightingConfig },
    customLights: customLights.map((l) => ({ ...l })),
    camera: { ...cameraConfig },
    performance: { ...perfConfig },
    faces: cloneFaceSet(activeFaces),
    skinDataUrl,
    skinLabel: currentSkin.label,
  };
}

function scheduleSave(): void {
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    saveStateToStorage(collectCurrentState());
  }, 150);
}

function updateStatusPill(): void {
  const armLabel = model.isSlimEffective() ? 'slim' : 'classic';
  const format = currentSkin.isLegacy64x32
    ? '64x32'
    : `${currentSkin.width}x${currentSkin.height}`;
  ui.setStatus(`${currentSkin.label} (${format}, ${armLabel}) • ${trackingNote}`);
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

function applySkin(next: ParsedSkin, preserveFaces = false): void {
  currentSkin = next;
  skinDataUrl = skinToDataUrl(next);
  model.setSkin(next);
  if (!preserveFaces) {
    activeFaces = guessStarterFaces(next);
    facesCustomized = false;
    saveFacesToStorage(activeFaces);
    faceEditor.render();
  }
  updateStatusPill();
  scheduleSave();
  ui.showToast(`Loaded ${next.label} (${model.isSlimEffective() ? 'slim' : 'classic'})`);
}

function handleBackgroundFile(file: File): void {
  const kind = bgController.setFile(file);
  bgConfig = { ...bgConfig, type: kind, url: '' };
  bgController.applyConfig(bgConfig);
  studioGui.setBackgroundType(kind);
  void saveBackgroundBlob({ blob: file, kind, name: file.name }).catch(() => {});
  scheduleSave();
  ui.showToast(`Loaded background ${kind}`);
}

async function applyImportedState(imported: SavedAppState): Promise<void> {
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
    try {
      currentSkin = await loadSkinFromDataUrl(imported.skinDataUrl, imported.skinLabel ?? 'Imported Skin');
      skinDataUrl = imported.skinDataUrl;
    } catch {
      currentSkin = createPlaceholderSkin();
      skinDataUrl = null;
    }
  } else {
    currentSkin = createPlaceholderSkin();
    skinDataUrl = null;
  }

  model.setSkin(currentSkin);
  model.updateConfig(modelConfig);

  if (imported.faces) {
    activeFaces = cloneFaceSet(imported.faces);
    facesCustomized = true;
    saveFacesToStorage(activeFaces);
  } else {
    activeFaces = guessStarterFaces(currentSkin);
    facesCustomized = false;
    clearStoredFaces();
  }
  faceEditor.render();

  lighting.clearCustomLights();
  for (const spec of customLights) {
    lighting.addCustomLight(spec);
  }
  applyShadowSettings();
  applyRenderScale();
  ui.setPerfVisible(perfConfig.showReadout);
  syncPreviewVisibility();
  applyCameraPreset(camera, controls, cameraConfig.preset);
  applyCameraSettings(camera, controls, cameraConfig);

  if ((bgConfig.type === 'image' || bgConfig.type === 'video') && !bgConfig.url) {
    const stored = await loadBackgroundBlob().catch(() => null);
    if (stored) bgController.setFile(new File([stored.blob], stored.name, { type: stored.blob.type }));
  }
  bgController.applyConfig(bgConfig);

  studioGui.syncAll(collectCurrentState());
  updateStatusPill();
  saveStateToStorage(collectCurrentState());
}

async function handleDroppedOrSelectedFile(file: File): Promise<void> {
  if (file.name.toLowerCase().endsWith('.json') || file.type === 'application/json') {
    try {
      const imported = parseImportedSettings(await file.text());
      await applyImportedState(imported);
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
    studioGui.setCameraOptions(await listVideoDevices());
    studioGui.setMicOptions(await listAudioDevices());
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

const studioGui = createStudioGui(collectCurrentState(), {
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
  onResetPlaceholder: () => applySkin(createPlaceholderSkin()),
  onModelConfigChange: (next) => {
    modelConfig = next;
    model.updateConfig(modelConfig);
    updateStatusPill();
    scheduleSave();
  },
  onToggleWebcam: async () => {
    if (webcam.isActive()) {
      webcam.stop();
      pipeline.reset();
      armSolver.reset();
      latestRawSample = null;
      latestFacePose = { ...NEUTRAL_POSE };
      latestPoseOutput = null;
      lastBlinkLeft = false;
      lastBlinkRight = false;
      model.resetFacePose();
      preview.draw(undefined, 'off');
      syncPreviewVisibility();
      studioGui.setWebcamButtonLabel(false);
      trackingNote = 'Tracking off';
      updateStatusPill();
      return;
    }

    try {
      trackingNote = 'Starting camera...';
      updateStatusPill();
      const { width, height } = parseResolution(perfConfig.cameraResolution);
      await webcam.start(trackingConfig.cameraId, width, height, perfConfig.cameraFps);
      await refreshDevices();
      trackingNote = 'Loading models...';
      updateStatusPill();
      await Promise.all([
        faceTracker.init(),
        armConfig.enabled ? poseTracker.init(armConfig.poseModel) : Promise.resolve(),
      ]);
      pipeline.reset();
      armSolver.reset();
      syncPreviewVisibility();
      studioGui.setWebcamButtonLabel(true);
      trackingNote = 'Tracking active';
      updateStatusPill();
      ui.showToast('Face & pose tracking active (press C to calibrate)');
    } catch (err) {
      webcam.stop();
      syncPreviewVisibility();
      studioGui.setWebcamButtonLabel(false);
      trackingNote = 'Tracking off';
      updateStatusPill();
      ui.showToast(err instanceof Error ? err.message : 'Unable to start webcam tracking.', true);
    }
  },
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
      studioGui.setMicButtonLabel(false);
      ui.showToast('Microphone stopped');
      return;
    }
    try {
      await mic.start(mouthConfig.micId, mouthConfig.noiseSuppression);
      await refreshDevices();
      studioGui.setMicButtonLabel(true);
      ui.showToast('Microphone active');
    } catch (err) {
      mic.stop();
      studioGui.setMicButtonLabel(false);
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
      void poseTracker.init(next.poseModel).catch((err) => {
        ui.showToast(err instanceof Error ? err.message : 'Failed to load pose model.', true);
      });
    }
    if (!next.enabled) {
      latestPoseOutput = null;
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
    studioGui.setBackgroundType(kind);
    scheduleSave();
    ui.showToast(`Loaded background ${kind} URL`);
  },
  onLightingConfigChange: (next) => {
    lightingConfig = next;
    if (next.shadows && perfConfig.shadowQuality === 'off') {
      perfConfig = { ...perfConfig, shadowQuality: 'medium' };
      studioGui.syncAll(collectCurrentState());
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
    if (next.shadowQuality === 'off') {
      lightingConfig.shadows = false;
    } else {
      lightingConfig.shadows = true;
    }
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
    studioGui.syncAll(collectCurrentState());
    if (webcam.isActive()) {
      void webcam.reconfigure(320, 240, 24);
      if (armConfig.enabled) void poseTracker.init('lite');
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
    bgController.dispose();
    const def = createDefaultState();
    void applyImportedState(def).then(() => {
      ui.showToast('Reset all settings to defaults');
    });
  },
});

ui.setPerfVisible(perfConfig.showReadout);
updateStatusPill();
void refreshDevices();
navigator.mediaDevices?.addEventListener('devicechange', () => {
  void refreshDevices();
});

// Restore saved custom skin & IndexedDB background media asynchronously on startup
void (async () => {
  if (initialSaved.skinDataUrl) {
    try {
      const restored = await loadSkinFromDataUrl(
        initialSaved.skinDataUrl,
        initialSaved.skinLabel ?? 'Saved Skin',
      );
      applySkin(restored, true);
    } catch {
      // Keep placeholder
    }
  }
  if ((bgConfig.type === 'image' || bgConfig.type === 'video') && !bgConfig.url) {
    try {
      const media = await loadBackgroundBlob();
      if (media) {
        bgController.setFile(new File([media.blob], media.name, { type: media.blob.type }));
        bgController.applyConfig(bgConfig);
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

let uiHidden = false;
window.addEventListener('keydown', (e) => {
  const target = e.target;
  if (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && (target.type === 'text' || target.type === 'search' || target.type === 'number'))
  ) {
    return;
  }
  const key = e.key.toLowerCase();
  if (key === 'h') {
    uiHidden = !uiHidden;
    ui.setUiHidden(uiHidden);
    if (uiHidden) {
      studioGui.gui.hide();
      ui.showToast('UI hidden — press H to show');
    } else {
      studioGui.gui.show();
      ui.hideToast();
    }
  } else if (key === 'c') {
    calibratePose();
  }
});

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

  let faceMs = 0;
  let poseMs = 0;
  let faceAvail = false;

  if (webcam.isActive()) {
    const tf0 = performance.now();
    const faceOut = faceTracker.detect(webcamVideo, now);
    faceMs = performance.now() - tf0;

    if (faceOut) {
      camFrameCounter++;
      if (armConfig.enabled && camFrameCounter % Math.max(1, perfConfig.armEveryNFrames) === 0) {
        const tp0 = performance.now();
        const poseOut = poseTracker.detect(webcamVideo, now);
        poseMs = performance.now() - tp0;
        if (poseOut) latestPoseOutput = poseOut;
      }

      latestRawSample = faceOut.sample;
      preview.draw(faceOut.landmarks, trackingConfig.previewOverlay, latestPoseOutput?.landmarks);

      const { pose, status } = pipeline.step(faceOut.sample, dt, trackingConfig);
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
    armConfig.enabled && webcam.isActive() ? latestPoseOutput?.worldLandmarks : undefined,
    armConfig.enabled && webcam.isActive() ? latestPoseOutput?.landmarks : undefined,
    dt,
    trackingConfig.mirror,
    mouthRes.mouthState === 'normal' ? 0 : mouthRes.level,
    armConfig,
  );

  model.applyRigPose(latestFacePose, armOutput);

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
  model.setFace8x8(composedFace, showOverlay);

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
