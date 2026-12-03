import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DEFAULT_MODEL_CONFIG } from '../model/MinecraftModel';
import { getSkinPartLayout } from '../model/skinMapping';
import {
  buildInnerVoxelGeometry,
  buildOuterVoxelGeometry,
  mergeVoxelGeometries,
} from '../model/voxelBuilder';
import { matrixToEulerYXZ } from '../tracking/tracking.worker';
import type { ParsedSkin } from '../skin/skinLoader';

function makeDummySkin(scale: number): ParsedSkin {
  const width = 64 * scale;
  const height = 64 * scale;
  const pixels = new Uint8ClampedArray(width * height * 4);
  // Make half of pixels opaque including outer layer
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 120;
    pixels[i + 1] = 160;
    pixels[i + 2] = 200;
    pixels[i + 3] = 255;
  }
  return {
    canvas: {} as HTMLCanvasElement,
    pixels,
    width,
    height,
    isLegacy64x32: false,
    hdScale: scale,
    detectedSlim: false,
    label: `dummy-${width}`,
  };
}

describe('Phase 8: Voxel Geometry Benchmark', () => {
  it('measures mesh count, triangle count, and build time', () => {
    for (const scale of [1, 2]) {
      const skin = makeDummySkin(scale);
      const layout = getSkinPartLayout(false, false, DEFAULT_MODEL_CONFIG.elbowRow);
      const pairs = [
        [layout.head, layout.hat],
        [layout.torso, layout.jacket],
        [layout.rightUpperArm, layout.rightUpperSleeve],
        [layout.rightForearm, layout.rightForeSleeve],
        [layout.leftUpperArm, layout.leftUpperSleeve],
        [layout.leftForearm, layout.leftForeSleeve],
        [layout.rightLeg, layout.rightPants],
        [layout.leftLeg, layout.leftPants],
      ] as const;

      const t0 = performance.now();
      let tris = 0;
      let geos = 0;
      for (const [inner, outer] of pairs) {
        const g1 = buildInnerVoxelGeometry(skin, inner, 1.0);
        const g2 = buildOuterVoxelGeometry(skin, outer, 1.0, 0.5);
        const merged = mergeVoxelGeometries([g1, g2]);
        tris += (merged.getIndex()?.count ?? 0) / 3;
        geos += 1;
        g1.dispose();
        g2.dispose();
        merged.dispose();
      }
      const ms = performance.now() - t0;
      console.log(`[VOXEL STATS scale=${scale} (${64 * scale}x${64 * scale})] geos=${geos}, tris=${tris}, buildMs=${ms.toFixed(2)}`);
      expect(tris).toBeGreaterThan(0);
    }
    expect(new THREE.Vector3().length()).toBe(0);
  });

  it('extracts YXZ Euler angles identically to THREE.Matrix4 + THREE.Euler', () => {
    const srcEuler = new THREE.Euler(0.27, -0.42, 0.18, 'YXZ');
    const mat = new THREE.Matrix4().makeRotationFromEuler(srcEuler);
    const out = matrixToEulerYXZ(mat.elements);

    expect(out.pitch).toBeCloseTo(srcEuler.x, 5);
    expect(out.yaw).toBeCloseTo(srcEuler.y, 5);
    expect(out.roll).toBeCloseTo(srcEuler.z, 5);
  });
});
