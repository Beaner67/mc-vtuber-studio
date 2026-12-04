import GUI, { type Controller } from 'lil-gui';
import type { ArmMode, ModelConfig, OuterLayerMode, ShadingMode } from '../model/MinecraftModel';
import type { ModelType } from '../model/VrmModel';
import type { PreviewOverlayMode, PreviewSize, TrackingConfig } from '../tracking/math';
import type { MouthConfig, MouthSource } from '../tracking/mouth';
import type { ArmPoseConfig, PoseModelComplexity } from '../tracking/poseMath';
import type { BackgroundConfig, BackgroundFit, BackgroundType } from '../scene/background';
import type { CustomLightSpec, LightingConfig } from '../scene/lighting';
import type { CameraConfig, CameraPreset } from '../scene/camera';
import type { CameraResolutionPreset, PerformanceConfig, ShadowQuality } from '../perf/performance';
import type { SavedAppState } from '../storage/settingsStore';
import type { CameraDeviceOption } from '../tracking/webcam';
import type { AudioDeviceOption } from '../audio/mic';

export interface GuiCallbacks {
  onModelTypeChange: (type: ModelType) => void;
  onUploadVrmClick: () => void;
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
  onBgConfigChange: (config: BackgroundConfig) => void;
  onUploadBgClick: () => void;
  onLoadBgUrl: (url: string, kind: 'image' | 'video') => void;
  onLightingConfigChange: (config: LightingConfig) => void;
  onAddLight: () => CustomLightSpec;
  onUpdateLight: (spec: CustomLightSpec) => void;
  onRemoveLight: (id: string) => void;
  onCameraConfigChange: (config: CameraConfig, presetChanged: boolean) => void;
  onPerfConfigChange: (config: PerformanceConfig) => void;
  onFastPreset: () => void;
  onExportSettings: () => void;
  onImportSettingsClick: () => void;
  onResetAll: () => void;
  onCreateObsLink: () => Promise<void>;
  onCopyOverlayUrl: (url: string) => void;
  onResetObsLink: () => Promise<void>;
  onCopyOwnerBackupLink: () => void;
  onToggleUi: () => void;
}

export function createStudioGui(
  initial: SavedAppState,
  callbacks: GuiCallbacks,
) {
  const gui = new GUI({ title: 'Minecraft VTuber', width: 290 });
  const state = {
    modelType: initial.modelType,
    uploadVrm: () => callbacks.onUploadVrmClick(),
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
    uploadBg: () => callbacks.onUploadBgClick(),
    loadBgImageUrl: () => callbacks.onLoadBgUrl(state.url, 'image'),
    loadBgVideoUrl: () => callbacks.onLoadBgUrl(state.url, 'video'),
    addLight: () => {
      const spec = callbacks.onAddLight();
      addCustomLightFolder(spec);
    },
    fastPreset: () => callbacks.onFastPreset(),
    exportSettings: () => callbacks.onExportSettings(),
    importSettings: () => callbacks.onImportSettingsClick(),
    resetAll: () => callbacks.onResetAll(),
    overlayUrl: `${window.location.origin}/overlay`,
    createObsLink: () => {
      void callbacks.onCreateObsLink();
    },
    copyOverlayUrl: () => callbacks.onCopyOverlayUrl(state.overlayUrl),
    resetObsLink: () => {
      void callbacks.onResetObsLink();
    },
    copyOwnerBackupLink: () => callbacks.onCopyOwnerBackupLink(),
    toggleUi: () => callbacks.onToggleUi(),
    overlayCountText: '0 connected',
    ...initial.model,
    ...initial.tracking,
    ...initial.mouth,
    ...initial.arms,
    ...initial.background,
    ...initial.lighting,
    ...initial.camera,
    ...initial.performance,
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
      handTracking: state.handTracking,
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

  const emitBg = () => {
    callbacks.onBgConfigChange({
      type: state.type as BackgroundType,
      color: state.color,
      greenColor: state.greenColor,
      url: state.url,
      fit: state.fit as BackgroundFit,
      blurPx: state.blurPx,
      darken: state.darken,
    });
  };

  const emitLighting = () => {
    callbacks.onLightingConfigChange({
      exposure: state.exposure,
      ambientIntensity: state.ambientIntensity,
      ambientColor: state.ambientColor,
      hemiIntensity: state.hemiIntensity,
      skyColor: state.skyColor,
      groundColor: state.groundColor,
      keyIntensity: state.keyIntensity,
      keyColor: state.keyColor,
      fillIntensity: state.fillIntensity,
      fillColor: state.fillColor,
      rimIntensity: state.rimIntensity,
      rimColor: state.rimColor,
      shadows: state.shadows,
      floorShadow: state.floorShadow,
    });
  };

  const emitCamera = (presetChanged = false) => {
    callbacks.onCameraConfigChange(
      {
        preset: state.preset as CameraPreset,
        fov: state.fov,
        lockCamera: state.lockCamera,
      },
      presetChanged,
    );
  };

  const emitPerf = () => {
    callbacks.onPerfConfigChange({
      showReadout: state.showReadout,
      cameraResolution: state.cameraResolution as CameraResolutionPreset,
      cameraFps: Number(state.cameraFps),
      armEveryNFrames: state.armEveryNFrames,
      renderScale: state.renderScale,
      fpsCap: Number(state.fpsCap),
      shadowQuality: state.shadowQuality as ShadowQuality,
    });
  };

  gui.add(state, 'toggleUi').name('Hide UI (H)');

  // Phase 9: Model Type selector (Minecraft skin vs Custom VRM)
  const modelTypeCtrl = gui
    .add(state, 'modelType', { 'Minecraft skin': 'minecraft', 'Custom VRM': 'vrm' })
    .name('Model type')
    .onChange((val: ModelType) => {
      syncModelTypeVisibility(val);
      callbacks.onModelTypeChange(val);
    });
  const uploadVrmCtrl = gui.add(state, 'uploadVrm').name('Upload VRM (.vrm)');

  // Phase 1: Skin & Model
  const skinFolder = gui.addFolder('Skin');
  skinFolder.add(state, 'uploadSkin').name('Upload Skin (.png)');
  skinFolder.add(state, 'username').name('Username');
  skinFolder.add(state, 'loadUsername').name('Load Username');
  skinFolder.add(state, 'armMode', ['auto', 'classic', 'slim']).name('Arm Model').onChange(emitModel);
  skinFolder.add(state, 'resetPlaceholder').name('Default Skin');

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

  function syncModelTypeVisibility(type: ModelType) {
    if (type === 'vrm') {
      uploadVrmCtrl.show();
      skinFolder.hide();
      elbowFolder.hide();
    } else {
      uploadVrmCtrl.hide();
      skinFolder.show();
      elbowFolder.show();
    }
  }
  syncModelTypeVisibility(initial.modelType);

  // Phase 2: Face Tracking
  const trackingFolder = gui.addFolder('Webcam & Preview');
  const webcamBtn = trackingFolder.add(state, 'toggleWebcam').name('Start Webcam (W)');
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
  armsFolder.add(state, 'handTracking').name('Hand Tracking').onChange(emitArms);
  armsFolder.add(state, 'poseModel', ['lite', 'full']).name('Pose Model').onChange(emitArms);
  armsFolder.add(state, 'depthAmount', 0, 2.0, 0.05).name('Depth Amount').onChange(emitArms);
  armsFolder.add(state, 'armSmoothing', 0, 0.95, 0.05).name('Arm Smoothing').onChange(emitArms);
  armsFolder.add(state, 'visibilityThreshold', 0, 0.9, 0.05).name('Visibility Thresh').onChange(emitArms);
  armsFolder.add(state, 'handTwist', 0, 1.5, 0.05).name('Hand Twist').onChange(emitArms);
  armsFolder.close();

  const idleFolder = gui.addFolder('Idle Animation');
  idleFolder.add(state, 'breathing', 0, 1, 0.05).name('Breathing').onChange(emitArms);
  idleFolder.add(state, 'armSway', 0, 1, 0.05).name('Arm Sway').onChange(emitArms);
  idleFolder.add(state, 'talkingBob', 0, 1, 0.05).name('Talking Bob').onChange(emitArms);
  idleFolder.add(state, 'restingElbowDeg', 0, 60, 1).name('Resting Elbow (°)').onChange(emitArms);
  idleFolder.close();

  // Phase 5: Background, Lighting & Camera
  const bgFolder = gui.addFolder('Background');
  const bgTypeCtrl = bgFolder
    .add(state, 'type', ['color', 'green', 'transparent', 'image', 'video'])
    .name('Type')
    .onChange(emitBg);
  bgFolder.addColor(state, 'color').name('Colour').onChange(emitBg);
  bgFolder.addColor(state, 'greenColor').name('Green Screen').onChange(emitBg);
  bgFolder.add(state, 'uploadBg').name('Upload Image/Video');
  bgFolder.add(state, 'url').name('Media URL');
  bgFolder.add(state, 'loadBgImageUrl').name('Load Image URL');
  bgFolder.add(state, 'loadBgVideoUrl').name('Load Video URL');
  bgFolder.add(state, 'fit', ['cover', 'contain', 'stretch', 'tile']).name('Fit Mode').onChange(emitBg);
  bgFolder.add(state, 'blurPx', 0, 24, 1).name('Blur (px)').onChange(emitBg);
  bgFolder.add(state, 'darken', 0, 0.9, 0.05).name('Darken').onChange(emitBg);
  bgFolder.close();

  const lightFolder = gui.addFolder('Lighting & Shadows');
  lightFolder.add(state, 'exposure', 0.3, 2.5, 0.05).name('Exposure').onChange(emitLighting);
  lightFolder.add(state, 'ambientIntensity', 0, 2, 0.05).name('Ambient').onChange(emitLighting);
  lightFolder.addColor(state, 'ambientColor').name('Ambient Colour').onChange(emitLighting);
  lightFolder.add(state, 'hemiIntensity', 0, 2, 0.05).name('Hemi Intensity').onChange(emitLighting);
  lightFolder.addColor(state, 'skyColor').name('Sky Colour').onChange(emitLighting);
  lightFolder.addColor(state, 'groundColor').name('Ground Colour').onChange(emitLighting);
  lightFolder.add(state, 'keyIntensity', 0, 3, 0.05).name('Key Light').onChange(emitLighting);
  lightFolder.addColor(state, 'keyColor').name('Key Colour').onChange(emitLighting);
  lightFolder.add(state, 'fillIntensity', 0, 2, 0.05).name('Fill Light').onChange(emitLighting);
  lightFolder.addColor(state, 'fillColor').name('Fill Colour').onChange(emitLighting);
  lightFolder.add(state, 'rimIntensity', 0, 2, 0.05).name('Rim Light').onChange(emitLighting);
  lightFolder.addColor(state, 'rimColor').name('Rim Colour').onChange(emitLighting);
  lightFolder.add(state, 'shadows').name('Shadows').onChange(emitLighting);
  lightFolder.add(state, 'addLight').name('Add Custom Light');
  lightFolder.close();

  const customLightFolders: GUI[] = [];

  function addCustomLightFolder(spec: CustomLightSpec) {
    const f = lightFolder.addFolder(spec.id);
    customLightFolders.push(f);
    const lState = {
      ...spec,
      remove: () => {
        callbacks.onRemoveLight(spec.id);
        f.destroy();
      },
    };
    const update = () => callbacks.onUpdateLight({ ...lState });
    f.addColor(lState, 'color').name('Colour').onChange(update);
    f.add(lState, 'intensity', 0, 5, 0.1).name('Intensity').onChange(update);
    f.add(lState, 'x', -5, 5, 0.1).name('X').onChange(update);
    f.add(lState, 'y', -2, 6, 0.1).name('Y').onChange(update);
    f.add(lState, 'z', -5, 5, 0.1).name('Z').onChange(update);
    f.add(lState, 'remove').name('Remove Light');
  }

  for (const spec of initial.customLights) {
    addCustomLightFolder(spec);
  }

  const camFolder = gui.addFolder('Camera');
  camFolder
    .add(state, 'preset', ['head', 'upper', 'full'])
    .name('Preset')
    .onChange(() => emitCamera(true));
  camFolder.add(state, 'fov', 20, 75, 1).name('Field of View').onChange(() => emitCamera(false));
  camFolder.add(state, 'lockCamera').name('Lock Camera').onChange(() => emitCamera(false));
  camFolder.add(state, 'floorShadow').name('Floor Shadow').onChange(emitLighting);
  camFolder.close();

  // Phase 6: Performance & Saving
  const perfFolder = gui.addFolder('Performance');
  perfFolder.add(state, 'showReadout').name('Show FPS & Timing').onChange(emitPerf);
  perfFolder.add(state, 'fastPreset').name('Apply Fast Preset');
  perfFolder
    .add(state, 'cameraResolution', ['320x240', '640x480', '1280x720'])
    .name('Camera Resolution')
    .onChange(emitPerf);
  perfFolder.add(state, 'cameraFps', { '15 FPS': 15, '24 FPS': 24, '30 FPS': 30, '60 FPS': 60 }).name('Camera FPS').onChange(emitPerf);
  perfFolder.add(state, 'armEveryNFrames', 1, 6, 1).name('Arm Every N Frame').onChange(emitPerf);
  perfFolder.add(state, 'renderScale', 0.5, 2.0, 0.1).name('Render Scale').onChange(emitPerf);
  perfFolder.add(state, 'fpsCap', { Uncapped: 0, '24 FPS': 24, '30 FPS': 30, '60 FPS': 60 }).name('FPS Cap').onChange(emitPerf);
  perfFolder.add(state, 'shadowQuality', ['off', 'low', 'medium', 'high']).name('Shadow Quality').onChange(emitPerf);
  perfFolder.close();

  const saveFolder = gui.addFolder('Save & Load');
  saveFolder.add(state, 'exportSettings').name('Export Settings (.json)');
  saveFolder.add(state, 'importSettings').name('Import Settings (.json)');
  saveFolder.add(state, 'resetAll').name('Reset All Settings');
  saveFolder.close();

  // Phase 7 / Task 3: OBS Overlay (hidden automatically on hosted builds without server)
  const obsFolder = gui.addFolder('OBS Overlay');
  const createObsBtn = obsFolder.add(state, 'createObsLink').name('Create OBS link');
  const overlayUrlCtrl = obsFolder.add(state, 'overlayUrl').name('OBS link').disable();
  const copyObsBtn = obsFolder.add(state, 'copyOverlayUrl').name('Copy OBS link');
  const resetObsBtn = obsFolder.add(state, 'resetObsLink').name('Reset link');
  const copyOwnerBtn = obsFolder.add(state, 'copyOwnerBackupLink').name('Copy owner backup link');
  const overlayCountCtrl = obsFolder.add(state, 'overlayCountText').name('Overlays').disable();
  obsFolder.hide();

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
      webcamBtn.name(running ? 'Stop Webcam (W)' : 'Start Webcam (W)');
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
    setBackgroundType(nextType: BackgroundType) {
      state.type = nextType;
      bgTypeCtrl.updateDisplay();
    },
    setModelType(nextType: ModelType) {
      state.modelType = nextType;
      syncModelTypeVisibility(nextType);
      modelTypeCtrl.updateDisplay();
    },
    setObsRoomState(opts: { requireKeys: boolean; hasRoom: boolean; overlayUrl: string }) {
      state.overlayUrl = opts.overlayUrl;
      overlayUrlCtrl.updateDisplay();
      if (!opts.requireKeys) {
        createObsBtn.hide();
        overlayUrlCtrl.show();
        copyObsBtn.show();
        resetObsBtn.hide();
        copyOwnerBtn.hide();
        overlayCountCtrl.show();
      } else if (!opts.hasRoom) {
        createObsBtn.show();
        overlayUrlCtrl.hide();
        copyObsBtn.hide();
        resetObsBtn.hide();
        copyOwnerBtn.hide();
        overlayCountCtrl.hide();
      } else {
        createObsBtn.hide();
        overlayUrlCtrl.show();
        if (opts.overlayUrl.includes('#key=')) copyObsBtn.show();
        else copyObsBtn.hide();
        resetObsBtn.show();
        copyOwnerBtn.show();
        overlayCountCtrl.show();
      }
      obsFolder.show();
    },
    showObsSection(url: string) {
      this.setObsRoomState({ requireKeys: false, hasRoom: true, overlayUrl: url });
    },
    setOverlayCount(count: number) {
      state.overlayCountText = `${count} connected`;
      overlayCountCtrl.updateDisplay();
    },
    syncAll(saved: SavedAppState) {
      while (customLightFolders.length > 0) {
        customLightFolders.pop()?.destroy();
      }
      Object.assign(
        state,
        { modelType: saved.modelType },
        saved.model,
        saved.tracking,
        saved.mouth,
        saved.arms,
        saved.background,
        saved.lighting,
        saved.camera,
        saved.performance,
      );
      syncModelTypeVisibility(saved.modelType);
      for (const spec of saved.customLights) {
        addCustomLightFolder(spec);
      }
      for (const c of gui.controllersRecursive()) {
        c.updateDisplay();
      }
    },
  };
}
