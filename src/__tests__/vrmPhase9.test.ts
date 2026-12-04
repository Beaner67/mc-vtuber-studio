import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applyVrmFingerAngles, mapArmQuatsToVrm, mapHandQuatToVrm, type VrmFingerSet } from '../model/VrmModel';
import { createNeutralFingerAngles } from '../tracking/poseMath';

describe('Phase 9: Custom VRM Arm Mapping', () => {
  it('maps downward-rest identity arms to VRM T-pose downward hanging arms', () => {
    const outUpper = new THREE.Quaternion();
    const outLower = new THREE.Quaternion();
    const id = new THREE.Quaternion();

    // Left arm in VRM T-pose starts along +X; rotating by outUpper should point straight down (-Y)
    mapArmQuatsToVrm(id, id, true, outUpper, outLower);
    const leftDir = new THREE.Vector3(1, 0, 0).applyQuaternion(outUpper);
    expect(leftDir.y).toBeCloseTo(-1, 5);
    expect(Math.abs(leftDir.x)).toBeLessThan(1e-5);

    // Right arm in VRM T-pose starts along -X; rotating by outUpper should point straight down (-Y)
    mapArmQuatsToVrm(id, id, false, outUpper, outLower);
    const rightDir = new THREE.Vector3(-1, 0, 0).applyQuaternion(outUpper);
    expect(rightDir.y).toBeCloseTo(-1, 5);
    expect(Math.abs(rightDir.x)).toBeLessThan(1e-5);
  });

  it('maps forward Minecraft elbow bend (-90 deg X) into forward VRM forearm bend (+Z)', () => {
    const outUpper = new THREE.Quaternion();
    const outLower = new THREE.Quaternion();
    const upperDown = new THREE.Quaternion();
    const foreForward = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);

    mapArmQuatsToVrm(upperDown, foreForward, true, outUpper, outLower);
    const worldFore = new THREE.Vector3(1, 0, 0).applyQuaternion(outLower).applyQuaternion(outUpper);
    expect(worldFore.z).toBeCloseTo(1, 5);
    expect(Math.abs(worldFore.y)).toBeLessThan(1e-5);
  });

  it('maps wrist rotation and curls VRM left and right finger bones inward toward the palm (-Y)', () => {
    const outUpper = new THREE.Quaternion();
    const outLower = new THREE.Quaternion();
    const outHand = new THREE.Quaternion();
    const id = new THREE.Quaternion();
    const wristForward = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);

    mapArmQuatsToVrm(id, id, true, outUpper, outLower);
    mapHandQuatToVrm(wristForward, true, outHand);
    const handForward = new THREE.Vector3(1, 0, 0)
      .applyQuaternion(outHand)
      .applyQuaternion(outLower)
      .applyQuaternion(outUpper);
    expect(handForward.z).toBeCloseTo(1, 5);

    const makeBones = (): VrmFingerSet => ({
      thumb: [new THREE.Object3D(), new THREE.Object3D(), new THREE.Object3D()],
      index: [new THREE.Object3D(), new THREE.Object3D(), new THREE.Object3D()],
      middle: [new THREE.Object3D(), new THREE.Object3D(), new THREE.Object3D()],
      ring: [new THREE.Object3D(), new THREE.Object3D(), new THREE.Object3D()],
      little: [new THREE.Object3D(), new THREE.Object3D(), new THREE.Object3D()],
    });

    const angles = createNeutralFingerAngles();
    angles.index = [0, Math.PI / 2, 0, 0];
    angles.thumb = [0.5, 0.4, 0.3, 0.2];

    const leftBones = makeBones();
    applyVrmFingerAngles(leftBones, angles, true);
    const leftIndexTip = new THREE.Vector3(1, 0, 0).applyQuaternion(leftBones.index[0]!.quaternion);
    expect(leftIndexTip.y).toBeCloseTo(-1, 5);

    const rightBones = makeBones();
    applyVrmFingerAngles(rightBones, angles, false);
    const rightIndexTip = new THREE.Vector3(-1, 0, 0).applyQuaternion(rightBones.index[0]!.quaternion);
    expect(rightIndexTip.y).toBeCloseTo(-1, 5);
  });
});
