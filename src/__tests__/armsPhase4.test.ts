import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ArmPoseSolver,
  DEFAULT_ARM_CONFIG,
  type PoseLandmarkPoint,
} from '../tracking/poseMath';

function makeBaseLandmarks(): PoseLandmarkPoint[] {
  const arr: PoseLandmarkPoint[] = Array.from({ length: 21 }, () => ({
    x: 0,
    y: 0,
    z: 0,
    visibility: 1,
  }));
  // Subject left (11,13,15) at x = +0.2, hanging straight down (+Y in MediaPipe image space)
  arr[11] = { x: 0.2, y: -0.4, z: 0, visibility: 1 };
  arr[13] = { x: 0.2, y: -0.1, z: 0, visibility: 1 };
  arr[15] = { x: 0.2, y: 0.2, z: 0, visibility: 1 };
  arr[17] = { x: 0.2, y: 0.25, z: -0.05, visibility: 1 };
  arr[19] = { x: 0.2, y: 0.25, z: 0.05, visibility: 1 };

  // Subject right (12,14,16) at x = -0.2, hanging straight down
  arr[12] = { x: -0.2, y: -0.4, z: 0, visibility: 1 };
  arr[14] = { x: -0.2, y: -0.1, z: 0, visibility: 1 };
  arr[16] = { x: -0.2, y: 0.2, z: 0, visibility: 1 };
  arr[18] = { x: -0.2, y: 0.25, z: -0.05, visibility: 1 };
  arr[20] = { x: -0.2, y: 0.25, z: 0.05, visibility: 1 };
  return arr;
}

describe('Phase 4: ArmPoseSolver', () => {
  it('raises, bends, and twists arms accurately in both mirrored and unmirrored modes', () => {
    const solver = new ArmPoseSolver();
    const cfg = { ...DEFAULT_ARM_CONFIG, armSmoothing: 0 };

    // Subject raises RIGHT arm (12->14) straight out to subject's right (x < 0) and bends forearm forward (z < 0)
    const lm = makeBaseLandmarks();
    lm[14] = { x: -0.5, y: -0.4, z: 0, visibility: 1 };     // upper arm out to -X
    lm[16] = { x: -0.5, y: -0.4, z: -0.3, visibility: 1 };  // forearm forward toward camera (-Z -> +Z)
    lm[18] = { x: -0.5, y: -0.45, z: -0.35, visibility: 1 };
    lm[20] = { x: -0.5, y: -0.35, z: -0.35, visibility: 1 };

    // Mirrored: subject's right arm drives avatar's +X (left) arm outward (+X) and forearm forward (+Z)
    let out = solver.step(lm, lm, 0.05, true, 0, cfg);
    for (let i = 0; i < 20; i++) out = solver.step(lm, lm, 0.05, true, 0, cfg);

    expect(out.leftTracked).toBe(true);
    const upperDirMirrored = new THREE.Vector3(0, -1, 0).applyQuaternion(out.leftUpperQuat);
    expect(upperDirMirrored.x).toBeGreaterThan(0.8);

    const foreWorldMirrored = new THREE.Vector3(0, -1, 0)
      .applyQuaternion(out.leftForeQuat)
      .applyQuaternion(out.leftUpperQuat);
    expect(foreWorldMirrored.z).toBeGreaterThan(0.8);

    // Non-mirrored: subject's right arm drives avatar's -X (right) arm outward (-X)
    solver.reset();
    for (let i = 0; i < 20; i++) out = solver.step(lm, lm, 0.05, false, 0, cfg);
    expect(out.rightTracked).toBe(true);
    const upperDirUnmirrored = new THREE.Vector3(0, -1, 0).applyQuaternion(out.rightUpperQuat);
    expect(upperDirUnmirrored.x).toBeLessThan(-0.8);

    // Rotating hand (pinky/index) twists the forearm quaternion
    const foreBeforeTwist = out.rightForeQuat.clone();
    lm[18] = { x: -0.58, y: -0.4, z: -0.35, visibility: 1 };
    lm[20] = { x: -0.42, y: -0.4, z: -0.35, visibility: 1 };
    for (let i = 0; i < 10; i++) out = solver.step(lm, lm, 0.05, false, 0, cfg);
    expect(out.rightForeQuat.angleTo(foreBeforeTwist)).toBeGreaterThan(0.3);
  });

  it('eases arms back to idle resting elbow bend when visibility drops below threshold', () => {
    const solver = new ArmPoseSolver();
    const cfg = { ...DEFAULT_ARM_CONFIG, armSmoothing: 0, visibilityThreshold: 0.6, restingElbowDeg: 20 };

    const lm = makeBaseLandmarks();
    lm[14] = { x: -0.5, y: -0.4, z: 0, visibility: 1 }; // raised arm
    for (let i = 0; i < 15; i++) solver.step(lm, lm, 0.05, true, 0, cfg);

    // Drop visibility below threshold -> eases back to resting downward arm + 20° elbow bend
    lm[14].visibility = 0.2;
    let out = solver.step(lm, lm, 0.05, true, 0, cfg);
    for (let i = 0; i < 30; i++) out = solver.step(lm, lm, 0.05, true, 0, cfg);

    expect(out.leftTracked).toBe(false);
    const upperDir = new THREE.Vector3(0, -1, 0).applyQuaternion(out.leftUpperQuat);
    expect(upperDir.y).toBeLessThan(-0.9);
  });

  it('produces idle breathing, arm sway, and talking bob when enabled', () => {
    const solver = new ArmPoseSolver();
    const out1 = solver.step(undefined, undefined, 0.2, true, 0.8, DEFAULT_ARM_CONFIG);
    const out2 = solver.step(undefined, undefined, 0.5, true, 0.8, DEFAULT_ARM_CONFIG);

    expect(out1.idleBreathY).not.toBe(out2.idleBreathY);
    expect(out1.talkBobY).toBeGreaterThan(0);
  });
});
