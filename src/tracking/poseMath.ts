import * as THREE from 'three';

export type PoseModelComplexity = 'lite' | 'full';

export interface ArmPoseConfig {
  enabled: boolean;
  poseModel: PoseModelComplexity;
  depthAmount: number;
  armSmoothing: number;
  visibilityThreshold: number;
  handTwist: number;
  breathing: number;
  armSway: number;
  talkingBob: number;
  restingElbowDeg: number;
}

export const DEFAULT_ARM_CONFIG: ArmPoseConfig = {
  enabled: true,
  poseModel: 'lite',
  depthAmount: 1.0,
  armSmoothing: 0.5,
  visibilityThreshold: 0.5,
  handTwist: 1.0,
  breathing: 0.5,
  armSway: 0.5,
  talkingBob: 0.5,
  restingElbowDeg: 8,
};

export interface PoseLandmarkPoint {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface ArmRigOutput {
  leftUpperQuat: THREE.Quaternion;
  leftForeQuat: THREE.Quaternion;
  rightUpperQuat: THREE.Quaternion;
  rightForeQuat: THREE.Quaternion;
  idleBreathY: number;
  idleBreathPitch: number;
  talkBobY: number;
  talkBobPitch: number;
  leftTracked: boolean;
  rightTracked: boolean;
}

const V_DOWN = new THREE.Vector3(0, -1, 0);
const tmpUpperDir = new THREE.Vector3();
const tmpForeDir = new THREE.Vector3();
const tmpHandSpan = new THREE.Vector3();
const tmpX = new THREE.Vector3();
const tmpY = new THREE.Vector3();
const tmpZ = new THREE.Vector3();
const tmpMat = new THREE.Matrix4();
const tmpQuat = new THREE.Quaternion();
const tmpUpperInv = new THREE.Quaternion();

function toThreeVec(
  a: PoseLandmarkPoint,
  b: PoseLandmarkPoint,
  mirror: boolean,
  depthAmount: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const mirrorSign = mirror ? -1 : 1;
  out.set((b.x - a.x) * mirrorSign, -(b.y - a.y), -(b.z - a.z) * depthAmount);
  if (out.lengthSq() < 1e-8) {
    out.copy(V_DOWN);
  } else {
    out.normalize();
  }
  return out;
}

/**
 * Builds an orthonormal basis quaternion where local -Y aligns with `boneDir`
 * and local +X aligns as closely as possible with `refX`.
 */
function buildBoneQuat(boneDir: THREE.Vector3, refX: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  tmpY.copy(boneDir).negate().normalize(); // +Y local = -boneDir
  tmpZ.crossVectors(refX, tmpY);
  if (tmpZ.lengthSq() < 1e-6) {
    // Fallback perpendicular reference if refX is parallel to boneDir
    tmpX.set(0, 0, 1);
    tmpZ.crossVectors(tmpX, tmpY);
    if (tmpZ.lengthSq() < 1e-6) {
      tmpX.set(1, 0, 0);
      tmpZ.crossVectors(tmpX, tmpY);
    }
  }
  tmpZ.normalize();
  tmpX.crossVectors(tmpY, tmpZ).normalize();
  tmpMat.makeBasis(tmpX, tmpY, tmpZ);
  return out.setFromRotationMatrix(tmpMat);
}

function solveSingleArm(
  shoulder: PoseLandmarkPoint,
  elbow: PoseLandmarkPoint,
  wrist: PoseLandmarkPoint,
  pinky: PoseLandmarkPoint | undefined,
  index: PoseLandmarkPoint | undefined,
  avatarIsLeft: boolean,
  mirror: boolean,
  depthAmount: number,
  handTwist: number,
  outUpper: THREE.Quaternion,
  outForeLocal: THREE.Quaternion,
): void {
  toThreeVec(shoulder, elbow, mirror, depthAmount, tmpUpperDir);
  toThreeVec(elbow, wrist, mirror, depthAmount, tmpForeDir);

  // Reference lateral axis (+X local) uses elbow-bend normal when bent, else outward shoulder X
  const outwardSign = avatarIsLeft ? 1 : -1;
  const bendCross = new THREE.Vector3().crossVectors(tmpUpperDir, tmpForeDir);
  const refUpperX = new THREE.Vector3(outwardSign, 0, 0);
  if (bendCross.lengthSq() > 0.08) {
    // Align bend plane so elbow bends naturally forward (-X rotation)
    bendCross.normalize();
    if (bendCross.dot(refUpperX) < 0 && tmpUpperDir.y < 0.2) {
      // Keep positive outward alignment unless arm is inverted
      refUpperX.lerp(bendCross, 0.5).normalize();
    } else {
      refUpperX.lerp(bendCross, 0.7).normalize();
    }
  }

  buildBoneQuat(tmpUpperDir, refUpperX, outUpper);

  // Hand-rotation twist around forearm longitudinal axis
  const upperLocalX = new THREE.Vector3(1, 0, 0).applyQuaternion(outUpper);
  const foreRefX = upperLocalX.clone();

  if (pinky && index && handTwist > 0.01) {
    toThreeVec(pinky, index, mirror, depthAmount, tmpHandSpan);
    // Project hand span onto plane orthogonal to forearm
    const dot = tmpHandSpan.dot(tmpForeDir);
    tmpHandSpan.addScaledVector(tmpForeDir, -dot);
    if (tmpHandSpan.lengthSq() > 0.04) {
      tmpHandSpan.normalize();
      // Align polarity for left vs right hand when un-twisted
      if (tmpHandSpan.dot(upperLocalX) < 0 && handTwist < 0.5) {
        tmpHandSpan.negate();
      }
      const twistMix = Math.min(1, handTwist);
      foreRefX.lerp(tmpHandSpan, twistMix).normalize();
    }
  }

  buildBoneQuat(tmpForeDir, foreRefX, tmpQuat);
  tmpUpperInv.copy(outUpper).invert();
  outForeLocal.copy(tmpUpperInv).multiply(tmpQuat);
}

export class ArmPoseSolver {
  private leftUpper = new THREE.Quaternion();
  private leftFore = new THREE.Quaternion();
  private rightUpper = new THREE.Quaternion();
  private rightFore = new THREE.Quaternion();
  private leftBlend = 0;
  private rightBlend = 0;
  private elapsed = 0;

  private targetLeftUpper = new THREE.Quaternion();
  private targetLeftFore = new THREE.Quaternion();
  private targetRightUpper = new THREE.Quaternion();
  private targetRightFore = new THREE.Quaternion();
  private idleLeftUpper = new THREE.Quaternion();
  private idleLeftFore = new THREE.Quaternion();
  private idleRightUpper = new THREE.Quaternion();
  private idleRightFore = new THREE.Quaternion();
  private idleEuler = new THREE.Euler();

  reset(): void {
    this.leftUpper.identity();
    this.leftFore.identity();
    this.rightUpper.identity();
    this.rightFore.identity();
    this.leftBlend = 0;
    this.rightBlend = 0;
  }

  step(
    worldLandmarks: PoseLandmarkPoint[] | undefined,
    normLandmarks: PoseLandmarkPoint[] | undefined,
    dtSec: number,
    mirror: boolean,
    talkingLevel: number,
    cfg: ArmPoseConfig,
  ): ArmRigOutput {
    const dt = Math.max(1e-3, Math.min(0.1, dtSec));
    this.elapsed += dt;

    // Idle animation curves (breathing, sway, resting elbow bend, talking bob)
    const breathWave = Math.sin(this.elapsed * 1.8);
    const swayA = Math.sin(this.elapsed * 1.35) * 0.06 * cfg.armSway;
    const swayZ = (0.04 + Math.cos(this.elapsed * 1.1) * 0.015) * cfg.armSway;
    const restElbowRad = -((cfg.restingElbowDeg * Math.PI) / 180);

    this.idleEuler.set(swayA, 0, swayZ, 'YXZ');
    this.idleLeftUpper.setFromEuler(this.idleEuler);
    this.idleEuler.set(-swayA, 0, -swayZ, 'YXZ');
    this.idleRightUpper.setFromEuler(this.idleEuler);

    this.idleEuler.set(restElbowRad, 0, 0, 'YXZ');
    this.idleLeftFore.setFromEuler(this.idleEuler);
    this.idleRightFore.setFromEuler(this.idleEuler);

    let leftVisible = false;
    let rightVisible = false;

    if (cfg.enabled && worldLandmarks && worldLandmarks.length >= 21) {
      const vis = (idx: number): number => {
        const nVis = normLandmarks?.[idx]?.visibility;
        const wVis = worldLandmarks[idx]?.visibility;
        return nVis ?? wVis ?? 1;
      };

      // In mirror mode, subject's right arm (12,14,16) drives avatar's +X (left) arm, and vice versa
      const thresh = cfg.visibilityThreshold;
      const subjLeftOk = vis(11) >= thresh && vis(13) >= thresh && vis(15) >= thresh;
      const subjRightOk = vis(12) >= thresh && vis(14) >= thresh && vis(16) >= thresh;

      leftVisible = mirror ? subjRightOk : subjLeftOk;
      rightVisible = mirror ? subjLeftOk : subjRightOk;

      if (leftVisible) {
        const s = mirror ? worldLandmarks[12] : worldLandmarks[11];
        const e = mirror ? worldLandmarks[14] : worldLandmarks[13];
        const w = mirror ? worldLandmarks[16] : worldLandmarks[15];
        const p = mirror ? worldLandmarks[18] : worldLandmarks[17];
        const ix = mirror ? worldLandmarks[20] : worldLandmarks[19];
        solveSingleArm(
          s,
          e,
          w,
          vis(mirror ? 18 : 17) >= thresh * 0.6 ? p : undefined,
          vis(mirror ? 20 : 19) >= thresh * 0.6 ? ix : undefined,
          true,
          mirror,
          cfg.depthAmount,
          cfg.handTwist,
          this.targetLeftUpper,
          this.targetLeftFore,
        );
      }

      if (rightVisible) {
        const s = mirror ? worldLandmarks[11] : worldLandmarks[12];
        const e = mirror ? worldLandmarks[13] : worldLandmarks[14];
        const w = mirror ? worldLandmarks[15] : worldLandmarks[16];
        const p = mirror ? worldLandmarks[17] : worldLandmarks[18];
        const ix = mirror ? worldLandmarks[19] : worldLandmarks[20];
        solveSingleArm(
          s,
          e,
          w,
          vis(mirror ? 17 : 18) >= thresh * 0.6 ? p : undefined,
          vis(mirror ? 19 : 20) >= thresh * 0.6 ? ix : undefined,
          false,
          mirror,
          cfg.depthAmount,
          cfg.handTwist,
          this.targetRightUpper,
          this.targetRightFore,
        );
      }
    }

    // Ease smoothly between tracked pose and idle when out of frame
    const blendSpeed = 5.0 * dt;
    this.leftBlend = leftVisible
      ? Math.min(1, this.leftBlend + blendSpeed * 1.5)
      : Math.max(0, this.leftBlend - blendSpeed);
    this.rightBlend = rightVisible
      ? Math.min(1, this.rightBlend + blendSpeed * 1.5)
      : Math.max(0, this.rightBlend - blendSpeed);

    const desiredLU = this.idleLeftUpper.clone().slerp(this.targetLeftUpper, this.leftBlend);
    const desiredLF = this.idleLeftFore.clone().slerp(this.targetLeftFore, this.leftBlend);
    const desiredRU = this.idleRightUpper.clone().slerp(this.targetRightUpper, this.rightBlend);
    const desiredRF = this.idleRightFore.clone().slerp(this.targetRightFore, this.rightBlend);

    // Apply smoothing
    const smoothRate = cfg.armSmoothing <= 0.01 ? 1 : 1 - Math.exp(-(22 - cfg.armSmoothing * 18) * dt);
    this.leftUpper.slerp(desiredLU, smoothRate);
    this.leftFore.slerp(desiredLF, smoothRate);
    this.rightUpper.slerp(desiredRU, smoothRate);
    this.rightFore.slerp(desiredRF, smoothRate);

    const talkIntensity = Math.min(1, Math.max(0, talkingLevel));
    const talkWave = Math.sin(this.elapsed * 12.0) * talkIntensity * cfg.talkingBob;

    return {
      leftUpperQuat: this.leftUpper,
      leftForeQuat: this.leftFore,
      rightUpperQuat: this.rightUpper,
      rightForeQuat: this.rightFore,
      idleBreathY: breathWave * 0.012 * cfg.breathing,
      idleBreathPitch: breathWave * 0.02 * cfg.breathing,
      talkBobY: Math.abs(talkWave) * 0.018,
      talkBobPitch: talkWave * 0.035,
      leftTracked: leftVisible,
      rightTracked: rightVisible,
    };
  }
}
