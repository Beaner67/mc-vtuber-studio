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
  TrackingPipeline,
  type RawFaceSample,
  type TrackingConfig,
} from './tracking/math';
import { listVideoDevices, WebcamManager } from './tracking/webcam';
import { PreviewOverlay } from './tracking/previewOverlay';
import { FaceTracker } from './tracking/faceTracker';
import { listAudioDevices, MicManager } from './audio/mic';
import { DEFAULT_MOUTH_CONFIG, MouthTracker, type MouthConfig } from './tracking/mouth';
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
const fileInput = document.getElementById('skin-file-input') as HTMLInputElement;
const previewWrap = document.getElementById('preview-wrap') as HTMLElement;
const webcamVideo = document.getElementById('webcam-video') as HTMLVideoElement;
const previewCanvas = document.getElementById('preview-overlay') as HTMLCanvasElement;

const ui = new UiOverlay();
const preview = new PreviewOverlay(previewWrap, webcamVideo, previewCanvas);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#131923');

const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(0, 1.25, 3.3);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 1.0, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.update();

const hemiLight = new THREE.HemisphereLight(0xffffff, 0x334155, 1.0);
const keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
keyLight.position.set(2.5, 4, 3);
const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.5);
rimLight.position.set(-2.5, 2, -3);
scene.add(hemiLight, keyLight, rimLight);

let currentSkin: ParsedSkin = createPlaceholderSkin();
let modelConfig: ModelConfig = { ...DEFAULT_MODEL_CONFIG };
let trackingConfig: TrackingConfig = { ...DEFAULT_TRACKING_CONFIG };
let mouthConfig: MouthConfig = { ...DEFAULT_MOUTH_CONFIG };

let activeFaces: FaceSet = loadFacesFromStorage() ?? guessStarterFaces(currentSkin);
let facesCustomized = loadFacesFromStorage() !== null;

const model = new MinecraftModel(currentSkin, modelConfig);
model.setFace8x8(activeFaces.normal, facesCustomized || currentSkin.hdScale === 1);
scene.add(model.root);

const faceTracker = new FaceTracker();
const pipeline = new TrackingPipeline();
const mic = new MicManager();
const mouthTracker = new MouthTracker();

let latestRawSample: RawFaceSample | null = null;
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

async function handleFile(file: File): Promise<void> {
  try {
    const parsed = await loadSkinFromFile(file);
    applySkin(parsed);
  } catch (err) {
    ui.showToast(err instanceof Error ? err.message : 'Failed to load skin file.', true);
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

const studioGui = createStudioGui(modelConfig, trackingConfig, mouthConfig, {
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
      latestRawSample = null;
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
      trackingNote = 'Loading face model...';
      updateStatusPill();
      await faceTracker.init();
      pipeline.reset();
      syncPreviewVisibility();
      studioGui.setWebcamButtonLabel(true);
      trackingNote = 'Tracking active';
      updateStatusPill();
      ui.showToast('Face tracking active (press C to calibrate)');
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
});

updateStatusPill();
void refreshDevices();
navigator.mediaDevices?.addEventListener('devicechange', () => {
  void refreshDevices();
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void handleFile(file);
  fileInput.value = '';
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
  if (file) void handleFile(file);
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
    const detected = faceTracker.detect(webcamVideo, now);
    if (detected) {
      latestRawSample = detected.sample;
      preview.draw(detected.landmarks, trackingConfig.previewOverlay);

      const { pose, status } = pipeline.step(detected.sample, dt, trackingConfig);
      model.applyFacePose(pose);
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
