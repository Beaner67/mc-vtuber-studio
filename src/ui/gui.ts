import GUI, { type Controller } from 'lil-gui';
import type { ArmMode, ModelConfig, OuterLayerMode, ShadingMode } from '../model/MinecraftModel';
import type { PreviewOverlayMode, PreviewSize, TrackingConfig } from '../tracking/math';
import type { CameraDeviceOption } from '../tracking/webcam';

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
}

export function createStudioGui(
  initialModel: ModelConfig,
  initialTracking: TrackingConfig,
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
    ...initialModel,
    ...initialTracking,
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

  const blinkFolder = gui.addFolder('Blinks & Face Lost');
  blinkFolder.add(state, 'blinkThreshold', 0.2, 0.85, 0.05).name('Blink Threshold').onChange(emitTracking);
  blinkFolder.add(state, 'allowWinks').name('Allow Winks').onChange(emitTracking);
  blinkFolder.add(state, 'recenterOnLost').name('Re-centre Lost').onChange(emitTracking);
  blinkFolder.add(state, 'recenterDelaySec', 0.5, 10, 0.5).name('Lost Delay (s)').onChange(emitTracking);

  return {
    gui,
    setWebcamButtonLabel(running: boolean) {
      webcamBtn.name(running ? 'Stop Webcam' : 'Start Webcam');
    },
    setCameraOptions(devices: CameraDeviceOption[]) {
      const opts: Record<string, string> = { Default: '' };
      for (const d of devices) {
        let key = d.label;
        let n = 2;
        while (key in opts) {
          key = `${d.label} (${n++})`;
        }
        opts[key] = d.deviceId;
      }
      cameraCtrl = cameraCtrl.options(opts);
      cameraCtrl.updateDisplay();
    },
  };
}
