import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DEFAULT_LIGHTING_CONFIG, SceneLighting } from '../scene/lighting';
import { getPresetPose } from '../scene/camera';

describe('Phase 5: SceneLighting & Camera Presets', () => {
  it('updates exposure/lights/shadows and adds/removes custom point lights', () => {
    const scene = new THREE.Scene();
    const lighting = new SceneLighting(scene, DEFAULT_LIGHTING_CONFIG);

    expect(lighting.key.castShadow).toBe(true);
    expect(lighting.floorPlane.visible).toBe(true);

    lighting.applyConfig({
      ...DEFAULT_LIGHTING_CONFIG,
      shadows: false,
      keyIntensity: 2.1,
      skyColor: '#ff0000',
    });
    expect(lighting.key.castShadow).toBe(false);
    expect(lighting.floorPlane.visible).toBe(false);
    expect(lighting.key.intensity).toBe(2.1);
    expect(lighting.hemi.color.getHexString()).toBe('ff0000');

    const added = lighting.addCustomLight({ color: '#00ff00', intensity: 2 });
    expect(lighting.getCustomLightCount()).toBe(1);
    lighting.updateCustomLight({ ...added, intensity: 3.5 });
    expect(lighting.removeCustomLight(added.id)).toBe(true);
    expect(lighting.getCustomLightCount()).toBe(0);

    lighting.dispose();
  });

  it('provides distinct head, upper, and full camera presets', () => {
    const head = getPresetPose('head');
    const upper = getPresetPose('upper');
    const full = getPresetPose('full');

    expect(head.pos[2]).toBeLessThan(upper.pos[2]);
    expect(upper.pos[2]).toBeLessThan(full.pos[2]);
    expect(head.target[1]).toBeGreaterThan(upper.target[1]);
    expect(upper.target[1]).toBeGreaterThan(full.target[1]);
  });
});
