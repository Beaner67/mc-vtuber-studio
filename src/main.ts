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
import { createPhase1Gui } from './ui/gui';
import { UiOverlay } from './ui/notifications';

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const fileInput = document.getElementById('skin-file-input') as HTMLInputElement;
const ui = new UiOverlay();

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

// Basic 3-point lighting so lit/roughness vs unlit shading is clear
const hemiLight = new THREE.HemisphereLight(0xffffff, 0x334155, 1.0);
const keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
keyLight.position.set(2.5, 4, 3);
const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.5);
rimLight.position.set(-2.5, 2, -3);
scene.add(hemiLight, keyLight, rimLight);

let currentSkin: ParsedSkin = createPlaceholderSkin();
let config: ModelConfig = { ...DEFAULT_MODEL_CONFIG };
const model = new MinecraftModel(currentSkin, config);
scene.add(model.root);

function updateStatusPill(): void {
  const armLabel = model.isSlimEffective() ? 'slim' : 'classic';
  const format = currentSkin.isLegacy64x32
    ? '64x32'
    : `${currentSkin.width}x${currentSkin.height}`;
  ui.setStatus(`${currentSkin.label} (${format}, ${armLabel})`);
}

function applySkin(next: ParsedSkin): void {
  currentSkin = next;
  model.setSkin(next);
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

const { gui } = createPhase1Gui(config, {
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
  onConfigChange: (next) => {
    config = next;
    model.updateConfig(config);
    updateStatusPill();
  },
});

updateStatusPill();

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void handleFile(file);
  fileInput.value = '';
});

// Full-window drag-and-drop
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

// H hides/shows UI
let uiHidden = false;
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.key.toLowerCase() === 'h') {
    uiHidden = !uiHidden;
    ui.setUiHidden(uiHidden);
    if (uiHidden) {
      gui.hide();
      ui.showToast('UI hidden — press H to show');
    } else {
      gui.show();
    }
  }
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

function animate(): void {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();
