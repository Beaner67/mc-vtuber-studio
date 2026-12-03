import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createPlaceholderSkin,
  loadSkinFromFile,
  loadSkinFromUsername,
  type ParsedSkin,
} from './skin/skinLoader';
import { DEFAULT_MODEL_CONFIG, MinecraftModel, type ModelConfig } from './model/MinecraftModel';
import {
  DEFAULT_TRACKING_CONFIG,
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
import { DEFAULT_MOUTH_CONFIG, MouthTracker, type MouthConfig } from './tracking/mouth';
import { ArmPoseSolver, DEFAULT_ARM_CONFIG, type ArmPoseConfig } from './tracking/poseMath';
import { PoseTracker, type PoseDetectionOutput } from './tracking/poseTracker';
import {
  BackgroundController,
  DEFAULT_BACKGROUND_CONFIG,
  type BackgroundConfig,
} from './scene/background';
import { DEFAULT_LIGHTING_CONFIG, SceneLighting, type LightingConfig } from './scene/lighting';
import {
  applyCameraPreset,
  applyCameraSettings,
  DEFAULT_CAMERA_CONFIG,
  type CameraConfig,
} from './scene/camera';
import {
  cloneFaceSet,
  composeFace8x8,
  guessStarterFaces,
  loadFacesFromStorage,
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
const previewWrap = document.getElementById('preview-wrap') as HTMLElement;
const webcamVideo = document.getElementById('webcam-video') as HTMLVideoElement;
const previewCanvas = document.getElementById('preview-overlay') as HTMLCanvasElement;

const ui = new UiOverlay();
const preview = new PreviewOverlay(previewWrap, webcamVideo, previewCanvas);
const bgController = new BackgroundController(bgLayer);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setClearColor(0x000000, 0);

const scene = new THREE.Scene();

let modelConfig: ModelConfig = { ...DEFAULT_MODEL_CONFIG };
let trackingConfig: TrackingConfig = { ...DEFAULT_TRACKING_CONFIG };
let mouthConfig: MouthConfig = { ...DEFAULT_MOUTH_CONFIG };
let armConfig: ArmPoseConfig = { ...DEFAULT_ARM_CONFIG };
let bgConfig: BackgroundConfig = { ...DEFAULT_BACKGROUND_CONFIG };
let lightingConfig: LightingConfig = { ...DEFAULT_LIGHTING_CONFIG };
let cameraConfig: CameraConfig = { ...DEFAULT_CAMERA_CONFIG };

const camera = new THREE.PerspectiveCamera(cameraConfig.fov, window.innerWidth / window.innerHeight, 0.1, 100);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
applyCameraPreset(camera, controls, cameraConfig.preset);
applyCameraSettings(camera, controls, cameraConfig);

const lighting = new SceneLighting(scene, lightingConfig);
lighting.applyConfig(lightingConfig, renderer);
bgController.applyConfig(bgConfig);

let currentSkin: ParsedSkin = createPlaceholderSkin();
let activeFaces: FaceSet = loadFacesFromStorage() ?? guessStarterFaces(currentSkin);
let facesCustomized = loadFacesFromStorage() !== null;

const model = new MinecraftModel(currentSkin, modelConfig);
model.setFace8x8(activeFaces.normal, facesCustomized || currentSkin.hdScale === 1);
model.setShadowsEnabled(lightingConfig.shadows);
scene.add(model.root);

const faceTracker = new FaceTracker();
const poseTracker = new PoseTracker();
const pipeline = new TrackingPipeline();
const mic = new MicManager();
const mouthTracker = new MouthTracker();
const armSolver = new ArmPoseSolver();

let latestRawSample: RawFaceSample | null = null;
let latestFacePose: ProcessedFacePose = { ...NEUTRAL_POSE };
let latestPoseOutput: PoseDetectionOutput | null = null;
let lastBlinkLeft = false;
let lastBlinkRight = false;
let trackingNote = 'Tracking off';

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

function applySkin(next: ParsedSkin): void {
  currentSkin = next;
  model.setSkin(next);
  activeFaces = guessStarterFaces(next);
  facesCustomized = false;
  saveFacesToStorage(activeFaces);
  faceEditor.render();
  updateStatusPill();
  ui.showToast(`Loaded ${next.label} (${model.isSlimEffective() ? 'slim' : 'classic'})`);
}

function handleBackgroundFile(file: File): void {
  const kind = bgController.setFile(file);
  bgConfig = { ...bgConfig, type: kind };
  bgController.applyConfig(bgConfig);
  studioGui.setBackgroundType(kind);
  ui.showToast(`Loaded background ${kind}`);
}

async function handleDroppedOrSelectedFile(file: File, forceBackground = false): Promise<void> {
  if (forceBackground || file.type.startsWith('video/') || /\.(mp4|webm|mov|ogg|jpg|jpeg|webp|gif)$/i.test(file.name)) {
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
    // Ignore permission errors before first capture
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
  },
  onGuessFromSkin: () => {
    activeFaces = guessStarterFaces(currentSkin);
    facesCustomized = false;
    saveFacesToStorage(activeFaces);
    ui.showToast('Reset starter faces from skin');
  },
});

const studioGui = createStudioGui(
  modelConfig,
  trackingConfig,
  mouthConfig,
  armConfig,
  bgConfig,
  lightingConfig,
  cameraConfig,
  {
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
      applySkin(createPlaceholderSkin());
    },
    onModelConfigChange: (next) => {
      modelConfig = next;
      model.updateConfig(modelConfig);
      updateStatusPill();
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
        await webcam.start(trackingConfig.cameraId);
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
    },
    onBgConfigChange: (next) => {
      bgConfig = next;
      bgController.applyConfig(bgConfig);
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
      ui.showToast(`Loaded background ${kind} URL`);
    },
    onLightingConfigChange: (next) => {
      lightingConfig = next;
      lighting.applyConfig(lightingConfig, renderer);
      model.setShadowsEnabled(lightingConfig.shadows);
    },
    onAddLight: () => lighting.addCustomLight(),
    onUpdateLight: (spec) => lighting.updateCustomLight(spec),
    onRemoveLight: (id) => lighting.removeCustomLight(id),
    onCameraConfigChange: (next, presetChanged) => {
      cameraConfig = next;
      if (presetChanged) applyCameraPreset(camera, controls, next.preset);
      applyCameraSettings(camera, controls, next);
    },
  },
);

updateStatusPill();
void refreshDevices();
navigator.mediaDevices?.addEventListener('devicechange', () => {
  void refreshDevices();
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void handleDroppedOrSelectedFile(file, false);
  fileInput.value = '';
});

bgFileInput.addEventListener('change', () => {
  const file = bgFileInput.files?.[0];
  if (file) handleBackgroundFile(file);
  bgFileInput.value = '';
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
  if (file) void handleDroppedOrSelectedFile(file, false);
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
let lastFaceStatus: string = 'ok';

function animate(now = performance.now()): void {
  requestAnimationFrame(animate);
  const dt = Math.max(1e-3, Math.min(0.1, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  let faceAvail = false;
  if (webcam.isActive()) {
    const faceOut = faceTracker.detect(webcamVideo, now);
    const poseOut = armConfig.enabled ? poseTracker.detect(webcamVideo, now) : null;
    if (poseOut) latestPoseOutput = poseOut;

    if (faceOut) {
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

  controls.update();
  renderer.render(scene, camera);
}
animate();
