import * as THREE from 'three';

export interface CustomLightSpec {
  id: string;
  color: string;
  intensity: number;
  x: number;
  y: number;
  z: number;
}

export interface LightingConfig {
  exposure: number;
  ambientIntensity: number;
  ambientColor: string;
  hemiIntensity: number;
  skyColor: string;
  groundColor: string;
  keyIntensity: number;
  keyColor: string;
  fillIntensity: number;
  fillColor: string;
  rimIntensity: number;
  rimColor: string;
  shadows: boolean;
  floorShadow: boolean;
}

export const DEFAULT_LIGHTING_CONFIG: LightingConfig = {
  exposure: 1.0,
  ambientIntensity: 0.25,
  ambientColor: '#ffffff',
  hemiIntensity: 0.85,
  skyColor: '#ffffff',
  groundColor: '#334155',
  keyIntensity: 1.3,
  keyColor: '#ffffff',
  fillIntensity: 0.45,
  fillColor: '#cbd5e1',
  rimIntensity: 0.5,
  rimColor: '#93c5fd',
  shadows: true,
  floorShadow: true,
};

export class SceneLighting {
  readonly ambient: THREE.AmbientLight;
  readonly hemi: THREE.HemisphereLight;
  readonly key: THREE.DirectionalLight;
  readonly fill: THREE.DirectionalLight;
  readonly rim: THREE.DirectionalLight;
  readonly floorPlane: THREE.Mesh;

  private scene: THREE.Scene;
  private customLights = new Map<string, THREE.PointLight>();
  private nextLightNum = 1;

  constructor(scene: THREE.Scene, cfg: LightingConfig = DEFAULT_LIGHTING_CONFIG) {
    this.scene = scene;

    this.ambient = new THREE.AmbientLight(cfg.ambientColor, cfg.ambientIntensity);
    this.hemi = new THREE.HemisphereLight(cfg.skyColor, cfg.groundColor, cfg.hemiIntensity);

    this.key = new THREE.DirectionalLight(cfg.keyColor, cfg.keyIntensity);
    this.key.position.set(2.5, 4.2, 3.0);
    this.key.shadow.mapSize.set(1024, 1024);
    this.key.shadow.camera.near = 0.5;
    this.key.shadow.camera.far = 15;
    this.key.shadow.camera.left = -2.5;
    this.key.shadow.camera.right = 2.5;
    this.key.shadow.camera.top = 3;
    this.key.shadow.camera.bottom = -1;
    this.key.shadow.bias = -0.0005;

    this.fill = new THREE.DirectionalLight(cfg.fillColor, cfg.fillIntensity);
    this.fill.position.set(-2.5, 2.0, 2.5);

    this.rim = new THREE.DirectionalLight(cfg.rimColor, cfg.rimIntensity);
    this.rim.position.set(-2.5, 2.5, -3.0);

    const floorGeo = new THREE.PlaneGeometry(10, 10);
    const floorMat = new THREE.ShadowMaterial({ opacity: 0.35 });
    this.floorPlane = new THREE.Mesh(floorGeo, floorMat);
    this.floorPlane.rotation.x = -Math.PI / 2;
    this.floorPlane.position.y = 0;
    this.floorPlane.receiveShadow = true;

    scene.add(this.ambient, this.hemi, this.key, this.fill, this.rim, this.floorPlane);
    this.applyConfig(cfg);
  }

  applyConfig(cfg: LightingConfig, renderer?: THREE.WebGLRenderer): void {
    if (renderer) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = cfg.exposure;
      renderer.shadowMap.enabled = cfg.shadows;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    this.ambient.intensity = cfg.ambientIntensity;
    this.ambient.color.set(cfg.ambientColor);

    this.hemi.intensity = cfg.hemiIntensity;
    this.hemi.color.set(cfg.skyColor);
    this.hemi.groundColor.set(cfg.groundColor);

    this.key.intensity = cfg.keyIntensity;
    this.key.color.set(cfg.keyColor);
    this.key.castShadow = cfg.shadows;

    this.fill.intensity = cfg.fillIntensity;
    this.fill.color.set(cfg.fillColor);

    this.rim.intensity = cfg.rimIntensity;
    this.rim.color.set(cfg.rimColor);

    this.floorPlane.visible = cfg.shadows && cfg.floorShadow;
  }

  setShadowQuality(mapSize: 512 | 1024 | 2048): void {
    if (this.key.shadow.mapSize.x === mapSize) return;
    this.key.shadow.mapSize.set(mapSize, mapSize);
    this.key.shadow.map?.dispose();
    this.key.shadow.map = null;
  }

  addCustomLight(spec?: Partial<CustomLightSpec>): CustomLightSpec {
    const id = spec?.id ?? `light-${this.nextLightNum++}`;
    const full: CustomLightSpec = {
      id,
      color: spec?.color ?? '#fde68a',
      intensity: spec?.intensity ?? 1.2,
      x: spec?.x ?? 1.5,
      y: spec?.y ?? 2.2,
      z: spec?.z ?? 1.5,
    };

    const light = new THREE.PointLight(full.color, full.intensity, 12);
    light.position.set(full.x, full.y, full.z);
    this.customLights.set(id, light);
    this.scene.add(light);
    return full;
  }

  updateCustomLight(spec: CustomLightSpec): void {
    const light = this.customLights.get(spec.id);
    if (!light) return;
    light.color.set(spec.color);
    light.intensity = spec.intensity;
    light.position.set(spec.x, spec.y, spec.z);
  }

  removeCustomLight(id: string): boolean {
    const light = this.customLights.get(id);
    if (!light) return false;
    this.scene.remove(light);
    light.dispose();
    this.customLights.delete(id);
    return true;
  }

  getCustomLightCount(): number {
    return this.customLights.size;
  }

  clearCustomLights(): void {
    for (const id of Array.from(this.customLights.keys())) {
      this.removeCustomLight(id);
    }
  }

  dispose(): void {
    this.clearCustomLights();
    this.floorPlane.geometry.dispose();
    (this.floorPlane.material as THREE.Material).dispose();
  }
}
