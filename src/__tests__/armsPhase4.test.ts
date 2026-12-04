import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ArmPoseSolver,
  DEFAULT_ARM_CONFIG,
  estimateElbow,
  matchHandsToSubject,
  solveHandOrientationAndFingers,
  createNeutralFingerAngles,
  type HandDetectionInput,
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

  it('defaults handTracking to false, matches hands when mirrored/unmirrored, estimates missing elbows, and falls back to pose then idle', () => {
    expect(DEFAULT_ARM_CONFIG.handTracking).toBe(false);

    // Helper: create a 21-point hand extending UP (-Y in MediaPipe) with palm facing camera (-Z)
    const makeHand = (
      handedness: 'Left' | 'Right',
      normWristX: number,
      normWristY: number,
      curled = false,
    ): HandDetectionInput => {
      const n: PoseLandmarkPoint[] = Array.from({ length: 21 }, (_, idx) => ({
        x: normWristX + (idx % 5) * 0.01,
        y: normWristY - Math.floor(idx / 4) * 0.02,
        z: 0,
      }));
      n[0] = { x: normWristX, y: normWristY, z: 0 };

      // World landmarks in meters: wrist at origin, fingers UP (-y), palm facing camera (-z)
      // When facing camera with palm toward camera and fingers up:
      // Left hand thumb is toward center (-x), Right hand thumb is toward center (+x).
      const w: PoseLandmarkPoint[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
      w[0] = { x: 0, y: 0, z: 0 };
      const thumbSign = handedness === 'Left' ? -1 : 1;
      // Palm MCPs
      w[1] = { x: thumbSign * 0.02, y: -0.02, z: -0.01 };
      w[2] = { x: thumbSign * 0.04, y: -0.05, z: -0.01 };
      w[3] = { x: thumbSign * 0.05, y: -0.075, z: -0.01 };
      w[4] = { x: thumbSign * 0.06, y: -0.095, z: -0.01 };

      const fingerXs = [thumbSign * 0.03, thumbSign * 0.01, -thumbSign * 0.01, -thumbSign * 0.03];
      for (let f = 0; f < 4; f++) {
        const base = 5 + f * 4;
        const fx = fingerXs[f];
        w[base] = { x: fx, y: -0.08, z: 0 };
        if (!curled) {
          w[base + 1] = { x: fx, y: -0.11, z: 0 };
          w[base + 2] = { x: fx, y: -0.135, z: 0 };
          w[base + 3] = { x: fx, y: -0.155, z: 0 };
        } else {
          // Curled inward toward camera (-z in MediaPipe when palm faces camera) then down
          w[base + 1] = { x: fx, y: -0.085, z: -0.03 };
          w[base + 2] = { x: fx, y: -0.055, z: -0.04 };
          w[base + 3] = { x: fx, y: -0.04, z: -0.02 };
        }
      }

      return { landmarks: n, worldLandmarks: w, handedness, score: 0.95 };
    };

    const pose = makeBaseLandmarks();
    // Subject right wrist (16) at x=-0.2, y=0.2; subject left wrist (15) at x=+0.2, y=0.2
    const rightHand = makeHand('Right', -0.2, -0.35);
    const leftHand = makeHand('Left', 0.2, 0.2);

    const matched = matchHandsToSubject([rightHand, leftHand], pose, 0.5);
    expect(matched.right?.handedness).toBe('Right');
    expect(matched.left?.handedness).toBe('Left');

    const solver = new ArmPoseSolver();
    const cfg = { ...DEFAULT_ARM_CONFIG, handTracking: true, armSmoothing: 0 };

    // Hide subject right elbow (14) while subject right hand IS visible -> estimates elbow & tracks!
    pose[14].visibility = 0.1;
    pose[16].visibility = 0.1;
    // In mirror=true, subject right hand drives avatar LEFT arm
    let out = solver.step(pose, pose, 0.05, true, 0, cfg, [rightHand]);
    for (let i = 0; i < 15; i++) out = solver.step(pose, pose, 0.05, true, 0, cfg, [rightHand]);
    expect(out.leftTracked).toBe(true);
    expect(out.leftHandTracked).toBe(true);
    expect(out.rightTracked).toBe(true); // pose tracking still runs on avatar right (subject left)
    expect(out.rightHandTracked).toBe(false);

    // Check mirrored=false puts subject right hand on avatar RIGHT arm
    solver.reset();
    for (let i = 0; i < 15; i++) out = solver.step(pose, pose, 0.05, false, 0, cfg, [rightHand]);
    expect(out.rightTracked).toBe(true);
    expect(out.rightHandTracked).toBe(true);
    expect(out.leftHandTracked).toBe(false);

    // Check hand disappears -> falls back to pose (when pose elbow/wrist visible), then idle (when invisible)
    pose[14].visibility = 1;
    pose[16].visibility = 1;
    for (let i = 0; i < 15; i++) out = solver.step(pose, pose, 0.05, false, 0, cfg, []);
    expect(out.rightTracked).toBe(true);
    expect(out.rightHandTracked).toBe(false);

    pose[14].visibility = 0.1;
    for (let i = 0; i < 30; i++) out = solver.step(pose, pose, 0.05, false, 0, cfg, []);
    expect(out.rightTracked).toBe(false);
    expect(out.rightHandTracked).toBe(false);

    // Check estimateElbow distance invariant & finger curl difference (open vs curled)
    const est = estimateElbow({ x: 0.2, y: -0.4, z: 0 }, { x: 0.2, y: -0.2, z: -0.3 }, true, 0.28, 0.24);
    expect(Math.hypot(est.x - 0.2, est.y + 0.4, est.z)).toBeCloseTo(0.28, 3);

    // Hand-only tracking even without any pose landmarks keeps tracking that arm
    solver.reset();
    const handOnlyOut = solver.step(undefined, undefined, 0.05, true, 0, cfg, [makeHand('Right', 0.3, 0.4, false)]);
    expect(handOnlyOut.leftTracked).toBe(true);
    expect(handOnlyOut.leftHandTracked).toBe(true);

    const openFingers = createNeutralFingerAngles();
    const curledFingers = createNeutralFingerAngles();
    const qOut = new THREE.Quaternion();
    solveHandOrientationAndFingers(makeHand('Left', 0.5, 0.5, false).worldLandmarks, true, false, 1, qOut, openFingers);
    solveHandOrientationAndFingers(makeHand('Left', 0.5, 0.5, true).worldLandmarks, true, false, 1, qOut, curledFingers);
    expect(curledFingers.index[1]).toBeGreaterThan(openFingers.index[1] + 0.4);
    expect(curledFingers.middle[2]).toBeGreaterThan(openFingers.middle[2] + 0.4);

    // Also verify mirrored Right hand (driving avatar left) curls fingers positively
    const rightOpen = createNeutralFingerAngles();
    const rightCurled = createNeutralFingerAngles();
    solveHandOrientationAndFingers(makeHand('Right', 0.3, 0.5, false).worldLandmarks, true, true, 1, qOut, rightOpen);
    solveHandOrientationAndFingers(makeHand('Right', 0.3, 0.5, true).worldLandmarks, true, true, 1, qOut, rightCurled);
    expect(rightCurled.index[1]).toBeGreaterThan(rightOpen.index[1] + 0.4);
    expect(rightCurled.ring[2]).toBeGreaterThan(rightOpen.ring[2] + 0.4);
  });
});
