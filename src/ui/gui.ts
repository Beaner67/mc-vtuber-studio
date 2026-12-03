import GUI from 'lil-gui';
import type { ArmMode, ModelConfig, OuterLayerMode, ShadingMode } from '../model/MinecraftModel';

export interface Phase1GuiCallbacks {
  onUploadClick: () => void;
  onLoadUsername: (username: string) => Promise<void>;
  onResetPlaceholder: () => void;
  onConfigChange: (config: ModelConfig) => void;
}

export function createPhase1Gui(
  initialConfig: ModelConfig,
  callbacks: Phase1GuiCallbacks,
): { gui: GUI; syncConfig: (next: ModelConfig) => void } {
  const gui = new GUI({ title: 'Minecraft VTuber', width: 280 });
  const state = {
    username: '',
    uploadSkin: () => callbacks.onUploadClick(),
    loadUsername: () => {
      void callbacks.onLoadUsername(state.username);
    },
    resetPlaceholder: () => callbacks.onResetPlaceholder(),
    ...initialConfig,
  };

  const emitConfig = () => {
    callbacks.onConfigChange({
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

  const skinFolder = gui.addFolder('Skin');
  skinFolder.add(state, 'uploadSkin').name('Upload Skin (.png)');
  skinFolder.add(state, 'username').name('Username');
  skinFolder.add(state, 'loadUsername').name('Load Username');
  skinFolder.add(state, 'armMode', ['auto', 'classic', 'slim']).name('Arm Model').onChange(emitConfig);
  skinFolder.add(state, 'resetPlaceholder').name('Placeholder Skin');

  const modelFolder = gui.addFolder('Model');
  modelFolder.add(state, 'outerLayer', ['3d', 'flat']).name('Outer Layer').onChange(emitConfig);
  modelFolder.add(state, 'outerDepth', 0.1, 1.5, 0.05).name('Outer Depth').onChange(emitConfig);
  modelFolder.add(state, 'shading', ['lit', 'unlit']).name('Shading').onChange(emitConfig);
  modelFolder.add(state, 'roughness', 0, 1, 0.05).name('Roughness').onChange(emitConfig);
  modelFolder.add(state, 'voxelSize', 0.5, 1.0, 0.05).name('Voxel Size').onChange(emitConfig);
  modelFolder.add(state, 'scale', 0.5, 2.0, 0.05).name('Scale').onChange(emitConfig);
  modelFolder.add(state, 'showLegs').name('Show Legs').onChange(emitConfig);

  const elbowFolder = gui.addFolder('Elbows');
  elbowFolder.add(state, 'elbowRow', 1, 11, 1).name('Joint Row').onChange(emitConfig);
  elbowFolder.add(state, 'elbowBendDeg', 0, 120, 1).name('Test Bend (°)').onChange(emitConfig);

  const syncConfig = (next: ModelConfig) => {
    Object.assign(state, next);
    for (const c of gui.controllersRecursive()) {
      c.updateDisplay();
    }
  };

  return { gui, syncConfig };
}
