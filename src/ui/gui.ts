import GUI, { type Controller } from 'lil-gui';
import type { ArmMode, ModelConfig, OuterLayerMode, ShadingMode } from '../model/MinecraftModel';
import type { PreviewOverlayMode, PreviewSize, TrackingConfig } from '../tracking/math';
import type { MouthConfig, MouthSource } from '../tracking/mouth';
import type { ArmPoseConfig, PoseModelComplexity } from '../tracking/poseMath';
import type { CameraDeviceOption } from '../tracking/webcam';
import type { AudioDeviceOption } from '../audio/mic';

export interface GuiCallbacks {
  onUploadClick: () => void;
  onLoadUsername: (username: string) => Promise<void>;
  onResetPlaceholder: () => void;
  onModelConfigChange: (config: ModelConfig) => void;
  onToggleWebcam: () => Promise<void>;
  onCameraChange: (deviceId: string) => Promise<void>;
  onCalibrate: () => void;
  onResetCalibration: () => void;
  onTrackingConfigChange: (config: TrackingConfig) => void;
  onToggleMic: () => Promise<void>;
  onMouthConfigChange: (config: MouthConfig) => void;
  onOpenFaceEditor: () => void;
  onArmConfigChange: (config: ArmPoseConfig) => void;
}

export function createStudioGui(
  initialModel: ModelConfig,
  initialTracking: TrackingConfig,
  initialMouth: MouthConfig,
  initialArms: ArmPoseConfig,
  callbacks: GuiCallbacks,
) {
  const gui = new GUI({ title: 'Minecraft VTuber', width: 290 });
  const state = {
    username: '',
    uploadSkin: () => callbacks.onUploadClick(),
    loadUsername: () => {
      void callbacks.onLoadUsername(state.username);
    },
    resetPlaceholder: () => callbacks.onResetPlaceholder(),
    toggleWebcam: () => {
      void callbacks.onToggleWebcam();
    },
    calibrate: () => callbacks.onCalibrate(),
    resetCalibration: () => callbacks.onResetCalibration(),
    toggleMic: () => {
      void callbacks.onToggleMic();
    },
    openFaceEditor: () => callbacks.onOpenFaceEditor(),
    ...initialModel,
    ...initialTracking,
    ...initialMouth,
    ...initialArms,
  };

  const emitModel = () => {
    callbacks.onModelConfigChange({
      armMode: state.armMode as ArmMode,
      outerLayer: state.outerLayer as OuterLayerMode,
      outerDepth: state.outerDepth,
      shading: state.shading as ShadingMode,
      roughness: state.roughness,
      voxelSize: state.voxelSize,
      scale: state.scale,
      showLegs: state.showLegs,
      elbowRow: state.elbowRow,
      elbowBendDeg: state.elbowBendDeg,
    });
  };

  const emitTracking = () => {
    callbacks.onTrackingConfigChange({
      cameraId: state.cameraId,
      previewOverlay: state.previewOverlay as PreviewOverlayMode,
      previewSize: state.previewSize as PreviewSize,
      mirror: state.mirror,
      sensitivity: state.sensitivity,
      smoothing: state.smoothing,
      maxTurnSpeedDeg: state.maxTurnSpeedDeg,
      invertNod: state.invertNod,
      bodyFollow: state.bodyFollow,
      leanAmount: state.leanAmount,
      blinkThreshold: state.blinkThreshold,
      allowWinks: state.allowWinks,
      recenterOnLost: state.recenterOnLost,
      recenterDelaySec: state.recenterDelaySec,
    });
  };

  const emitMouth = () => {
    callbacks.onMouthConfigChange({
      micId: state.micId,
      micBoost: state.micBoost,
      noiseSuppression: state.noiseSuppression,
      mouthSource: state.mouthSource as MouthSource,
      mouthHoldMs: state.mouthHoldMs,
      talkingThreshold: state.talkingThreshold,
      loudThreshold: state.loudThreshold,
    });
  };

  const emitArms = () => {
    callbacks.onArmConfigChange({
      enabled: state.enabled,
      poseModel: state.poseModel as PoseModelComplexity,
      depthAmount: state.depthAmount,
      armSmoothing: state.armSmoothing,
      visibilityThreshold: state.visibilityThreshold,
      handTwist: state.handTwist,
      breathing: state.breathing,
      armSway: state.armSway,
      talkingBob: state.talkingBob,
      restingElbowDeg: state.restingElbowDeg,
    });
  };

  // Phase 1: Skin & Model
  const skinFolder = gui.addFolder('Skin');
  skinFolder.add(state, 'uploadSkin').name('Upload Skin (.png)');
  skinFolder.add(state, 'username').name('Username');
  skinFolder.add(state, 'loadUsername').name('Load Username');
  skinFolder.add(state, 'armMode', ['auto', 'classic', 'slim']).name('Arm Model').onChange(emitModel);
  skinFolder.add(state, 'resetPlaceholder').name('Placeholder Skin');

  const modelFolder = gui.addFolder('Model');
  modelFolder.add(state, 'outerLayer', ['3d', 'flat']).name('Outer Layer').onChange(emitModel);
  modelFolder.add(state, 'outerDepth', 0.1, 1.5, 0.05).name('Outer Depth').onChange(emitModel);
  modelFolder.add(state, 'shading', ['lit', 'unlit']).name('Shading').onChange(emitModel);
  modelFolder.add(state, 'roughness', 0, 1, 0.05).name('Roughness').onChange(emitModel);
  modelFolder.add(state, 'voxelSize', 0.5, 1.0, 0.05).name('Voxel Size').onChange(emitModel);
  modelFolder.add(state, 'scale', 0.5, 2.0, 0.05).name('Scale').onChange(emitModel);
  modelFolder.add(state, 'showLegs').name('Show Legs').onChange(emitModel);
  modelFolder.close();

  const elbowFolder = gui.addFolder('Elbows');
  elbowFolder.add(state, 'elbowRow', 1, 11, 1).name('Joint Row').onChange(emitModel);
  elbowFolder.add(state, 'elbowBendDeg', 0, 120, 1).name('Test Bend (°)').onChange(emitModel);
  elbowFolder.close();

  // Phase 2: Face Tracking
  const trackingFolder = gui.addFolder('Webcam & Preview');
  const webcamBtn = trackingFolder.add(state, 'toggleWebcam').name('Start Webcam');
  let cameraCtrl: Controller = trackingFolder
    .add(state, 'cameraId', { Default: '' })
    .name('Camera')
    .onChange((val: string) => {
      emitTracking();
      void callbacks.onCameraChange(val);
    });
  trackingFolder
    .add(state, 'previewOverlay', ['outline', 'mesh', 'points', 'off'])
    .name('Preview Overlay')
    .onChange(emitTracking);
  trackingFolder
    .add(state, 'previewSize', ['small', 'medium', 'large', 'hidden'])
    .name('Preview Size')
    .onChange(emitTracking);
  trackingFolder.add(state, 'calibrate').name('Calibrate (C)');
  trackingFolder.add(state, 'resetCalibration').name('Reset Calibration');

  const headFolder = gui.addFolder('Head & Body');
  headFolder.add(state, 'mirror').name('Mirror').onChange(emitTracking);
  headFolder.add(state, 'sensitivity', 0.2, 2.5, 0.05).name('Sensitivity').onChange(emitTracking);
  headFolder.add(state, 'smoothing', 0, 0.95, 0.05).name('Smoothing').onChange(emitTracking);
  headFolder.add(state, 'maxTurnSpeedDeg', 60, 720, 15).name('Max Turn (°/s)').onChange(emitTracking);
  headFolder.add(state, 'invertNod').name('Invert Nod').onChange(emitTracking);
  headFolder.add(state, 'bodyFollow', 0, 1, 0.05).name('Body Follow').onChange(emitTracking);
  headFolder.add(state, 'leanAmount', 0, 1.5, 0.05).name('Lean Amount').onChange(emitTracking);
  headFolder.close();

  const blinkFolder = gui.addFolder('Blinks & Face Lost');
  blinkFolder.add(state, 'blinkThreshold', 0.2, 0.85, 0.05).name('Blink Threshold').onChange(emitTracking);
  blinkFolder.add(state, 'allowWinks').name('Individual Blinking').onChange(emitTracking);
  blinkFolder.add(state, 'recenterOnLost').name('Re-centre Lost').onChange(emitTracking);
  blinkFolder.add(state, 'recenterDelaySec', 0.5, 10, 0.5).name('Lost Delay (s)').onChange(emitTracking);
  blinkFolder.close();

  // Phase 3: Mouth & Faces
  const mouthFolder = gui.addFolder('Mouth & Faces');
  const micBtn = mouthFolder.add(state, 'toggleMic').name('Start Mic');
  let micCtrl: Controller = mouthFolder
    .add(state, 'micId', { Default: '' })
    .name('Microphone')
    .onChange(emitMouth);
  mouthFolder.add(state, 'mouthSource', ['either', 'mic', 'face', 'both']).name('Source').onChange(emitMouth);
  mouthFolder.add(state, 'micBoost', 0.5, 8.0, 0.1).name('Mic Boost').onChange(emitMouth);
  mouthFolder.add(state, 'noiseSuppression').name('Noise Suppress').onChange(emitMouth);
  mouthFolder.add(state, 'talkingThreshold', 0.05, 0.6, 0.02).name('Talking Thresh').onChange(emitMouth);
  mouthFolder.add(state, 'loudThreshold', 0.2, 0.95, 0.02).name('Loud Thresh').onChange(emitMouth);
  mouthFolder.add(state, 'mouthHoldMs', 0, 600, 20).name('Hold Time (ms)').onChange(emitMouth);
  mouthFolder.add(state, 'openFaceEditor').name('Edit 8×8 Faces...');
  mouthFolder.close();

  // Phase 4: Arms & Idle Animation
  const armsFolder = gui.addFolder('Arms & Pose');
  armsFolder.add(state, 'enabled').name('Track Arms').onChange(emitArms);
  armsFolder.add(state, 'poseModel', ['lite', 'full']).name('Pose Model').onChange(emitArms);
  armsFolder.add(state, 'depthAmount', 0, 2.0, 0.05).name('Depth Amount').onChange(emitArms);
  armsFolder.add(state, 'armSmoothing', 0, 0.95, 0.05).name('Arm Smoothing').onChange(emitArms);
  armsFolder.add(state, 'visibilityThreshold', 0, 0.9, 0.05).name('Visibility Thresh').onChange(emitArms);
  armsFolder.add(state, 'handTwist', 0, 1.5, 0.05).name('Hand Twist').onChange(emitArms);

  const idleFolder = gui.addFolder('Idle Animation');
  idleFolder.add(state, 'breathing', 0, 1, 0.05).name('Breathing').onChange(emitArms);
  idleFolder.add(state, 'armSway', 0, 1, 0.05).name('Arm Sway').onChange(emitArms);
  idleFolder.add(state, 'talkingBob', 0, 1, 0.05).name('Talking Bob').onChange(emitArms);
  idleFolder.add(state, 'restingElbowDeg', 0, 60, 1).name('Resting Elbow (°)').onChange(emitArms);

  const buildDeviceMap = (devices: { deviceId: string; label: string }[]) => {
    const opts: Record<string, string> = { Default: '' };
    for (const d of devices) {
      let key = d.label;
      let n = 2;
      while (key in opts) key = `${d.label} (${n++})`;
      opts[key] = d.deviceId;
    }
    return opts;
  };

  return {
    gui,
    setWebcamButtonLabel(running: boolean) {
      webcamBtn.name(running ? 'Stop Webcam' : 'Start Webcam');
    },
    setMicButtonLabel(running: boolean) {
      micBtn.name(running ? 'Stop Mic' : 'Start Mic');
    },
    setCameraOptions(devices: CameraDeviceOption[]) {
      cameraCtrl = cameraCtrl.options(buildDeviceMap(devices));
      cameraCtrl.updateDisplay();
    },
    setMicOptions(devices: AudioDeviceOption[]) {
      micCtrl = micCtrl.options(buildDeviceMap(devices));
      micCtrl.updateDisplay();
    },
  };
}
