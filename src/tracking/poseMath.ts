import * as THREE from 'three';

export type PoseModelComplexity = 'lite' | 'full';

export interface ArmPoseConfig {
  enabled: boolean;
  poseModel: PoseModelComplexity;
  handTracking: boolean;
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
  handTracking: false,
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

export interface HandDetectionInput {
  landmarks: PoseLandmarkPoint[];
  worldLandmarks: PoseLandmarkPoint[];
  handedness: 'Left' | 'Right';
  score?: number;
}

export interface FingerJointAngles {
  thumb: [number, number, number, number];
  index: [number, number, number, number];
  middle: [number, number, number, number];
  ring: [number, number, number, number];
  little: [number, number, number, number];
}

export function createNeutralFingerAngles(): FingerJointAngles {
  return {
    thumb: [0, 0, 0, 0],
    index: [0, 0, 0, 0],
    middle: [0, 0, 0, 0],
    ring: [0, 0, 0, 0],
    little: [0, 0, 0, 0],
  };
}

export interface ArmRigOutput {
  leftUpperQuat: THREE.Quaternion;
  leftForeQuat: THREE.Quaternion;
  leftHandQuat?: THREE.Quaternion;
  rightUpperQuat: THREE.Quaternion;
  rightForeQuat: THREE.Quaternion;
  rightHandQuat?: THREE.Quaternion;
  leftFingers?: FingerJointAngles;
  rightFingers?: FingerJointAngles;
  idleBreathY: number;
  idleBreathPitch: number;
  talkBobY: number;
  talkBobPitch: number;
  leftTracked: boolean;
  rightTracked: boolean;
  leftHandTracked?: boolean;
  rightHandTracked?: boolean;
}

const V_DOWN = new THREE.Vector3(0, -1, 0);
const tmpUpperDir = new THREE.Vector3();
const tmpForeDir = new THREE.Vector3();
const tmpHandDir = new THREE.Vector3();
const tmpHandSpan = new THREE.Vector3();
const tmpX = new THREE.Vector3();
const tmpY = new THREE.Vector3();
const tmpZ = new THREE.Vector3();
const tmpMat = new THREE.Matrix4();
const tmpQuat = new THREE.Quaternion();
const tmpUpperInv = new THREE.Quaternion();
const tmpForeWorld = new THREE.Quaternion();
const tmpForeWorldInv = new THREE.Quaternion();
const tmpHandWorld = new THREE.Quaternion();
const tmpIdQuat = new THREE.Quaternion();
const tmpBendCross = new THREE.Vector3();
const tmpRefUpperX = new THREE.Vector3();
const tmpUpperLocalX = new THREE.Vector3();
const tmpForeRefX = new THREE.Vector3();

function clampVal(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function dist2D(a: PoseLandmarkPoint, b: PoseLandmarkPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(a: PoseLandmarkPoint, b: PoseLandmarkPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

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
  tmpBendCross.crossVectors(tmpUpperDir, tmpForeDir);
  tmpRefUpperX.set(outwardSign, 0, 0);
  if (tmpBendCross.lengthSq() > 0.08) {
    // Align bend plane so elbow bends naturally forward (-X rotation)
    tmpBendCross.normalize();
    if (tmpBendCross.dot(tmpRefUpperX) < 0 && tmpUpperDir.y < 0.2) {
      // Keep positive outward alignment unless arm is inverted
      tmpRefUpperX.lerp(tmpBendCross, 0.5).normalize();
    } else {
      tmpRefUpperX.lerp(tmpBendCross, 0.7).normalize();
    }
  }

  buildBoneQuat(tmpUpperDir, tmpRefUpperX, outUpper);

  // Hand-rotation twist around forearm longitudinal axis
  tmpUpperLocalX.set(1, 0, 0).applyQuaternion(outUpper);
  tmpForeRefX.copy(tmpUpperLocalX);

  if (pinky && index && handTwist > 0.01) {
    toThreeVec(pinky, index, mirror, depthAmount, tmpHandSpan);
    // Project hand span onto plane orthogonal to forearm
    const dot = tmpHandSpan.dot(tmpForeDir);
    tmpHandSpan.addScaledVector(tmpForeDir, -dot);
    if (tmpHandSpan.lengthSq() > 0.04) {
      tmpHandSpan.normalize();
      // Align polarity for left vs right hand when un-twisted
      if (tmpHandSpan.dot(tmpUpperLocalX) < 0 && handTwist < 0.5) {
        tmpHandSpan.negate();
      }
      const twistMix = Math.min(1, handTwist);
      tmpForeRefX.lerp(tmpHandSpan, twistMix).normalize();
    }
  }

  buildBoneQuat(tmpForeDir, tmpForeRefX, tmpQuat);
  tmpUpperInv.copy(outUpper).invert();
  outForeLocal.copy(tmpUpperInv).multiply(tmpQuat);
}

/**
 * Matches up to two detected hands to the subject's anatomical Left and Right arms.
 * Prefers PoseLandmarker wrist proximity in normalized 2D image coordinates when visible,
 * falling back to MediaPipe handedness (and horizontal image position if needed).
 */
export function matchHandsToSubject(
  hands: HandDetectionInput[] | undefined,
  normPoseLandmarks: PoseLandmarkPoint[] | undefined,
  visibilityThreshold: number,
): { left?: HandDetectionInput; right?: HandDetectionInput } {
  if (!hands || hands.length === 0) return {};

  const valid = hands.filter((h) => h.landmarks.length >= 21 && h.worldLandmarks.length >= 21);
  if (valid.length === 0) return {};

  const wristThresh = Math.min(0.4, visibilityThreshold * 0.8);
  const poseLeft = normPoseLandmarks && normPoseLandmarks.length >= 17 ? normPoseLandmarks[15] : undefined;
  const poseRight = normPoseLandmarks && normPoseLandmarks.length >= 17 ? normPoseLandmarks[16] : undefined;
  const leftPoseOk = Boolean(poseLeft && (poseLeft.visibility ?? 1) >= wristThresh);
  const rightPoseOk = Boolean(poseRight && (poseRight.visibility ?? 1) >= wristThresh);

  let matchedLeft: HandDetectionInput | undefined;
  let matchedRight: HandDetectionInput | undefined;
  const remaining = new Set(valid);

  // 1. Optimal pairing when both pose wrists and 2 hands are visible
  if (valid.length >= 2 && leftPoseOk && rightPoseOk && poseLeft && poseRight) {
    const h0 = valid[0];
    const h1 = valid[1];
    const d0L = dist2D(h0.landmarks[0], poseLeft);
    const d0R = dist2D(h0.landmarks[0], poseRight);
    const d1L = dist2D(h1.landmarks[0], poseLeft);
    const d1R = dist2D(h1.landmarks[0], poseRight);
    if (d0L + d1R <= d0R + d1L) {
      if (d0L < 0.25) {
        matchedLeft = h0;
        remaining.delete(h0);
      }
      if (d1R < 0.25) {
        matchedRight = h1;
        remaining.delete(h1);
      }
    } else {
      if (d1L < 0.25) {
        matchedLeft = h1;
        remaining.delete(h1);
      }
      if (d0R < 0.25) {
        matchedRight = h0;
        remaining.delete(h0);
      }
    }
  } else if (leftPoseOk || rightPoseOk) {
    // Single visible pose wrist proximity check
    for (const h of [...remaining]) {
      const dL = leftPoseOk && poseLeft ? dist2D(h.landmarks[0], poseLeft) : Infinity;
      const dR = rightPoseOk && poseRight ? dist2D(h.landmarks[0], poseRight) : Infinity;
      if (dL < 0.2 && dL + 0.04 < dR && !matchedLeft) {
        matchedLeft = h;
        remaining.delete(h);
      } else if (dR < 0.2 && dR + 0.04 < dL && !matchedRight) {
        matchedRight = h;
        remaining.delete(h);
      }
    }
  }

  // 2. Fallback to MediaPipe handedness for unmatched hands (e.g. elbow/wrist out of frame)
  for (const h of [...remaining]) {
    if (h.handedness === 'Left' && !matchedLeft) {
      matchedLeft = h;
      remaining.delete(h);
    } else if (h.handedness === 'Right' && !matchedRight) {
      matchedRight = h;
      remaining.delete(h);
    }
  }

  // 3. If a second hand remains because both reported the same handedness, place by image X
  for (const h of remaining) {
    if (!matchedLeft && matchedRight) {
      // If remaining hand is farther right (+X in raw image) than matchedRight, swap or assign
      if (h.landmarks[0].x < matchedRight.landmarks[0].x) {
        matchedLeft = matchedRight;
        matchedRight = h;
      } else {
        matchedLeft = h;
      }
    } else if (!matchedRight && matchedLeft) {
      if (h.landmarks[0].x > matchedLeft.landmarks[0].x) {
        matchedRight = matchedLeft;
        matchedLeft = h;
      } else {
        matchedRight = h;
      }
    }
  }

  return { left: matchedLeft, right: matchedRight };
}

/**
 * Estimates a 3D elbow position in MediaPipe world coordinates when the wrist is known
 * (e.g. from HandLandmarker) but the elbow is occluded or out of frame.
 */
export function estimateElbow(
  shoulder: PoseLandmarkPoint,
  wrist: PoseLandmarkPoint,
  subjIsLeft: boolean,
  upperLen = 0.28,
  foreLen = 0.24,
): PoseLandmarkPoint {
  const dx = wrist.x - shoulder.x;
  const dy = wrist.y - shoulder.y;
  const dz = wrist.z - shoulder.z;
  const rawDist = Math.hypot(dx, dy, dz);
  const maxReach = upperLen + foreLen - 0.01;
  const d = clampVal(rawDist, 0.08, maxReach);

  let dirX = 0;
  let dirY = 1;
  let dirZ = 0;
  if (rawDist > 1e-5) {
    dirX = dx / rawDist;
    dirY = dy / rawDist;
    dirZ = dz / rawDist;
  }

  const cosA = clampVal((d * d + upperLen * upperLen - foreLen * foreLen) / (2 * d * upperLen), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  // Natural elbow pole in MediaPipe world space: down (+y), slightly outward, slightly back (+z)
  const poleRawX = subjIsLeft ? 0.35 : -0.35;
  const poleRawY = 1.0;
  const poleRawZ = 0.35;
  const dot = poleRawX * dirX + poleRawY * dirY + poleRawZ * dirZ;
  let px = poleRawX - dirX * dot;
  let py = poleRawY - dirY * dot;
  let pz = poleRawZ - dirZ * dot;
  let pLen = Math.hypot(px, py, pz);
  if (pLen < 1e-4) {
    px = subjIsLeft ? 1 : -1;
    py = 0;
    pz = 0.5;
    const dot2 = px * dirX + py * dirY + pz * dirZ;
    px -= dirX * dot2;
    py -= dirY * dot2;
    pz -= dirZ * dot2;
    pLen = Math.hypot(px, py, pz) || 1;
  }
  px /= pLen;
  py /= pLen;
  pz /= pLen;

  return {
    x: shoulder.x + dirX * (upperLen * cosA) + px * (upperLen * sinA),
    y: shoulder.y + dirY * (upperLen * cosA) + py * (upperLen * sinA),
    z: shoulder.z + dirZ * (upperLen * cosA) + pz * (upperLen * sinA),
    visibility: 1,
  };
}

/**
 * Computes hand orientation quaternion in the avatar's downward-arm world space
 * (local -Y = wrist->middleMCP, local +Z = pinkyMCP->indexMCP thumb side)
 * and derives anatomical finger curl/splay angles from 21 world landmarks.
 */
export function solveHandOrientationAndFingers(
  handWorld: PoseLandmarkPoint[],
  avatarIsLeft: boolean,
  mirror: boolean,
  depthAmount: number,
  outHandWorldQuat: THREE.Quaternion,
  outFingers: FingerJointAngles,
): void {
  toThreeVec(handWorld[0], handWorld[9], mirror, depthAmount, tmpHandDir);
  toThreeVec(handWorld[17], handWorld[5], mirror, depthAmount, tmpHandSpan);

  // Build orthonormal basis: local +Y = -handDir, local +Z aligned with pinky->index (thumb side)
  tmpY.copy(tmpHandDir).negate().normalize();
  tmpX.crossVectors(tmpY, tmpHandSpan);
  if (tmpX.lengthSq() < 1e-5) {
    tmpZ.set(0, 0, 1);
    tmpX.crossVectors(tmpY, tmpZ);
    if (tmpX.lengthSq() < 1e-5) {
      tmpZ.set(1, 0, 0);
      tmpX.crossVectors(tmpY, tmpZ);
    }
  }
  tmpX.normalize();
  tmpZ.crossVectors(tmpX, tmpY).normalize();
  tmpMat.makeBasis(tmpX, tmpY, tmpZ);
  outHandWorldQuat.setFromRotationMatrix(tmpMat);

  // Palm inward normal in Three.js avatar world space:
  // Avatar left palm faces -X (-tmpX), avatar right palm faces +X (+tmpX)
  const palmIn = avatarIsLeft ? tmpX.clone().negate() : tmpX.clone();
  const palmForward = tmpHandDir.clone(); // wrist -> middle MCP
  const thumbSide = tmpZ.clone();         // pinky -> index

  const vecBetween = (a: number, b: number, out: THREE.Vector3): THREE.Vector3 => {
    const mirrorSign = mirror ? -1 : 1;
    out.set(
      (handWorld[b].x - handWorld[a].x) * mirrorSign,
      -(handWorld[b].y - handWorld[a].y),
      -(handWorld[b].z - handWorld[a].z) * depthAmount,
    );
    if (out.lengthSq() < 1e-9) out.copy(palmForward);
    else out.normalize();
    return out;
  };

  const seg0 = new THREE.Vector3();
  const seg1 = new THREE.Vector3();
  const seg2 = new THREE.Vector3();
  const seg3 = new THREE.Vector3();

  const solveFinger = (
    mcpIdx: number,
    pipIdx: number,
    dipIdx: number,
    tipIdx: number,
  ): [number, number, number, number] => {
    vecBetween(0, mcpIdx, seg0);
    vecBetween(mcpIdx, pipIdx, seg1);
    vecBetween(pipIdx, dipIdx, seg2);
    vecBetween(dipIdx, tipIdx, seg3);

    // Proximal curl: angle of seg1 bending away from palm plane toward palmIn
    const inDot1 = seg1.dot(palmIn);
    const fwdDot1 = seg1.dot(seg0);
    const proxCurl = clampVal(Math.atan2(inDot1, fwdDot1), -0.2, 1.75);

    // Proximal splay: lateral deviation of proximal phalanx relative to its own metacarpal
    const lat0 = Math.atan2(seg0.dot(thumbSide), Math.max(0.15, seg0.dot(palmForward)));
    const lat1 = Math.atan2(seg1.dot(thumbSide), Math.max(0.15, seg1.dot(palmForward)));
    const splay = clampVal(lat1 - lat0, -0.35, 0.35);

    // Intermediate & distal bend angles (signed toward palm inward side)
    const jointAngle = (a: THREE.Vector3, b: THREE.Vector3, maxAngle: number): number => {
      const cosT = clampVal(a.dot(b), -1, 1);
      const ang = Math.acos(cosT);
      // Verify bend goes inward (toward palmIn) rather than hyperextension
      const bIn = b.dot(palmIn) - a.dot(palmIn) * cosT;
      return bIn < -0.15 ? 0 : clampVal(ang, 0, maxAngle);
    };

    const interCurl = jointAngle(seg1, seg2, 1.95);
    const distCurl = jointAngle(seg2, seg3, 1.6);
    return [splay, proxCurl, interCurl, distCurl];
  };

  outFingers.index = solveFinger(5, 6, 7, 8);
  outFingers.middle = solveFinger(9, 10, 11, 12);
  outFingers.ring = solveFinger(13, 14, 15, 16);
  outFingers.little = solveFinger(17, 18, 19, 20);

  // Thumb: CMC (1) -> MCP (2) -> IP (3) -> TIP (4)
  vecBetween(1, 2, seg0);
  vecBetween(2, 3, seg1);
  vecBetween(3, 4, seg2);
  const thumbAcross = clampVal(-seg0.dot(thumbSide) * 0.9 + seg0.dot(palmIn) * 0.5, -0.35, 1.1);
  const thumbMetaCurl = clampVal(seg0.dot(palmIn) * 0.9, -0.2, 0.9);
  const thumbProxCurl = clampVal(Math.acos(clampVal(seg0.dot(seg1), -1, 1)), 0, 1.25);
  const thumbDistCurl = clampVal(Math.acos(clampVal(seg1.dot(seg2), -1, 1)), 0, 1.35);
  outFingers.thumb = [thumbAcross, thumbMetaCurl, thumbProxCurl, thumbDistCurl];
}

export class ArmPoseSolver {
  private leftUpper = new THREE.Quaternion();
  private leftFore = new THREE.Quaternion();
  private leftHand = new THREE.Quaternion();
  private rightUpper = new THREE.Quaternion();
  private rightFore = new THREE.Quaternion();
  private rightHand = new THREE.Quaternion();
  private leftFingers = createNeutralFingerAngles();
  private rightFingers = createNeutralFingerAngles();
  private leftBlend = 0;
  private rightBlend = 0;
  private leftHandBlend = 0;
  private rightHandBlend = 0;
  private elapsed = 0;

  private targetLeftUpper = new THREE.Quaternion();
  private targetLeftFore = new THREE.Quaternion();
  private targetLeftHand = new THREE.Quaternion();
  private targetRightUpper = new THREE.Quaternion();
  private targetRightFore = new THREE.Quaternion();
  private targetRightHand = new THREE.Quaternion();
  private targetLeftFingers = createNeutralFingerAngles();
  private targetRightFingers = createNeutralFingerAngles();
  private neutralFingers = createNeutralFingerAngles();
  private idleLeftUpper = new THREE.Quaternion();
  private idleLeftFore = new THREE.Quaternion();
  private idleRightUpper = new THREE.Quaternion();
  private idleRightFore = new THREE.Quaternion();
  private desiredLU = new THREE.Quaternion();
  private desiredLF = new THREE.Quaternion();
  private desiredLH = new THREE.Quaternion();
  private desiredRU = new THREE.Quaternion();
  private desiredRF = new THREE.Quaternion();
  private desiredRH = new THREE.Quaternion();
  private idleEuler = new THREE.Euler();

  reset(): void {
    this.leftUpper.identity();
    this.leftFore.identity();
    this.leftHand.identity();
    this.rightUpper.identity();
    this.rightFore.identity();
    this.rightHand.identity();
    this.leftFingers = createNeutralFingerAngles();
    this.rightFingers = createNeutralFingerAngles();
    this.leftBlend = 0;
    this.rightBlend = 0;
    this.leftHandBlend = 0;
    this.rightHandBlend = 0;
  }

  private smoothFingerSet(
    current: FingerJointAngles,
    target: FingerJointAngles,
    blend: number,
    rate: number,
  ): void {
    const keys: (keyof FingerJointAngles)[] = ['thumb', 'index', 'middle', 'ring', 'little'];
    for (const k of keys) {
      const curArr = current[k];
      const tgtArr = target[k];
      for (let i = 0; i < 4; i++) {
        const desired = tgtArr[i] * blend;
        curArr[i] += (desired - curArr[i]) * rate;
      }
    }
  }

  step(
    worldLandmarks: PoseLandmarkPoint[] | undefined,
    normLandmarks: PoseLandmarkPoint[] | undefined,
    dtSec: number,
    mirror: boolean,
    talkingLevel: number,
    cfg: ArmPoseConfig,
    handDetections?: HandDetectionInput[],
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
    let leftHandVisible = false;
    let rightHandVisible = false;

    const hasPose = Boolean(worldLandmarks && worldLandmarks.length >= 21);
    const vis = (idx: number): number => {
      if (!hasPose || !worldLandmarks) return 0;
      const nVis = normLandmarks?.[idx]?.visibility;
      const wVis = worldLandmarks[idx]?.visibility;
      return nVis ?? wVis ?? 1;
    };

    const thresh = cfg.visibilityThreshold;
    const matchedHands = cfg.enabled && cfg.handTracking
      ? matchHandsToSubject(handDetections, normLandmarks, thresh)
      : {};

    // Compute normalized-image to world-meter scale when pose shoulders/arms are available
    let poseScale = 0;
    if (hasPose && worldLandmarks && normLandmarks && normLandmarks.length >= 17) {
      if (vis(11) >= 0.35 && vis(12) >= 0.35) {
        const nSpan = dist2D(normLandmarks[11], normLandmarks[12]);
        if (nSpan > 0.04) {
          poseScale = clampVal(dist3D(worldLandmarks[11], worldLandmarks[12]) / nSpan, 0.5, 3.2);
        }
      }
      if (!poseScale) {
        for (const [si, ei] of [[11, 13], [12, 14]] as const) {
          if (vis(si) >= 0.35 && vis(ei) >= 0.35) {
            const nLen = dist2D(normLandmarks[si], normLandmarks[ei]);
            if (nLen > 0.04) {
              poseScale = clampVal(dist3D(worldLandmarks[si], worldLandmarks[ei]) / nLen, 0.5, 3.2);
              break;
            }
          }
        }
      }
    }

    const solveSide = (
      avatarIsLeft: boolean,
      subjIsLeft: boolean,
      hand: HandDetectionInput | undefined,
      outUpper: THREE.Quaternion,
      outFore: THREE.Quaternion,
      outHand: THREE.Quaternion,
      outFingers: FingerJointAngles,
    ): { armTracked: boolean; handTracked: boolean } => {
      const sIdx = subjIsLeft ? 11 : 12;
      const eIdx = subjIsLeft ? 13 : 14;
      const wIdx = subjIsLeft ? 15 : 16;
      const pIdx = subjIsLeft ? 17 : 18;
      const iIdx = subjIsLeft ? 19 : 20;

      if (hand) {
        // Compute scale from pose if available, else estimate from hand palm size
        let scale = poseScale;
        if (!scale) {
          const hw = hand.worldLandmarks;
          const hn = hand.landmarks;
          const worldPalm = Math.max(dist3D(hw[0], hw[9]), dist3D(hw[5], hw[17]));
          const normPalm = Math.max(dist2D(hn[0], hn[9]), dist2D(hn[5], hn[17]));
          scale = normPalm > 0.01 ? clampVal(worldPalm / normPalm, 0.5, 3.2) : 1.4;
        }

        const shoulderOk = hasPose && normLandmarks && vis(sIdx) >= thresh;
        const elbowOk = shoulderOk && vis(eIdx) >= thresh;
        const wristOk = hasPose && normLandmarks && vis(wIdx) >= thresh * 0.65;

        const shoulderW: PoseLandmarkPoint = shoulderOk && worldLandmarks
          ? worldLandmarks[sIdx]
          : { x: subjIsLeft ? 0.18 : -0.18, y: -0.35, z: 0 };
        const shoulderN: PoseLandmarkPoint = shoulderOk && normLandmarks
          ? normLandmarks[sIdx]
          : { x: subjIsLeft ? 0.64 : 0.36, y: 0.72, z: 0 };

        let elbowW: PoseLandmarkPoint;
        let wristW: PoseLandmarkPoint;

        if (elbowOk && worldLandmarks && normLandmarks) {
          elbowW = worldLandmarks[eIdx];
          const dx = (hand.landmarks[0].x - normLandmarks[eIdx].x) * scale;
          const dy = (hand.landmarks[0].y - normLandmarks[eIdx].y) * scale;
          const foreLen = wristOk ? clampVal(dist3D(worldLandmarks[wIdx], elbowW), 0.18, 0.34) : 0.24;
          const dz = wristOk
            ? worldLandmarks[wIdx].z - elbowW.z
            : -Math.sqrt(Math.max(0, foreLen * foreLen - Math.min(dx * dx + dy * dy, foreLen * foreLen)));
          wristW = { x: elbowW.x + dx, y: elbowW.y + dy, z: elbowW.z + dz };
        } else {
          // Hand is visible, elbow is not: derive wrist in world coords and estimate elbow
          const dx = (hand.landmarks[0].x - shoulderN.x) * scale;
          const dy = (hand.landmarks[0].y - shoulderN.y) * scale;
          let dz: number;
          if (wristOk && worldLandmarks) {
            dz = worldLandmarks[wIdx].z - shoulderW.z;
          } else {
            const reach = 0.44;
            const r2 = dx * dx + dy * dy;
            dz = -Math.sqrt(Math.max(0.02, reach * reach - Math.min(r2, reach * reach * 0.92)));
          }
          wristW = { x: shoulderW.x + dx, y: shoulderW.y + dy, z: shoulderW.z + dz };
          elbowW = estimateElbow(shoulderW, wristW, subjIsLeft);
        }

        solveSingleArm(
          shoulderW,
          elbowW,
          wristW,
          hand.worldLandmarks[17],
          hand.worldLandmarks[5],
          avatarIsLeft,
          mirror,
          cfg.depthAmount,
          cfg.handTwist,
          outUpper,
          outFore,
        );

        solveHandOrientationAndFingers(
          hand.worldLandmarks,
          avatarIsLeft,
          mirror,
          cfg.depthAmount,
          tmpHandWorld,
          outFingers,
        );
        tmpForeWorld.copy(outUpper).multiply(outFore);
        tmpForeWorldInv.copy(tmpForeWorld).invert();
        outHand.copy(tmpForeWorldInv).multiply(tmpHandWorld);
        // Clamp extreme single-frame wrist twist/hyperextension (> 85 deg from forearm)
        const angle = 2 * Math.acos(clampVal(Math.abs(outHand.w), 0, 1));
        if (angle > 1.5) {
          outHand.slerp(tmpIdQuat, 1 - 1.5 / angle);
        }

        return { armTracked: true, handTracked: true };
      }

      // Hand not visible: fall back to PoseLandmarker arm tracking, then idle
      if (hasPose && worldLandmarks && vis(sIdx) >= thresh && vis(eIdx) >= thresh && vis(wIdx) >= thresh) {
        solveSingleArm(
          worldLandmarks[sIdx],
          worldLandmarks[eIdx],
          worldLandmarks[wIdx],
          vis(pIdx) >= thresh * 0.6 ? worldLandmarks[pIdx] : undefined,
          vis(iIdx) >= thresh * 0.6 ? worldLandmarks[iIdx] : undefined,
          avatarIsLeft,
          mirror,
          cfg.depthAmount,
          cfg.handTwist,
          outUpper,
          outFore,
        );
        return { armTracked: true, handTracked: false };
      }

      return { armTracked: false, handTracked: false };
    };

    if (cfg.enabled) {
      const leftSubjIsLeft = !mirror;
      const rightSubjIsLeft = mirror;
      const leftRes = solveSide(
        true,
        leftSubjIsLeft,
        leftSubjIsLeft ? matchedHands.left : matchedHands.right,
        this.targetLeftUpper,
        this.targetLeftFore,
        this.targetLeftHand,
        this.targetLeftFingers,
      );
      const rightRes = solveSide(
        false,
        rightSubjIsLeft,
        rightSubjIsLeft ? matchedHands.left : matchedHands.right,
        this.targetRightUpper,
        this.targetRightFore,
        this.targetRightHand,
        this.targetRightFingers,
      );
      leftVisible = leftRes.armTracked;
      leftHandVisible = leftRes.handTracked;
      rightVisible = rightRes.armTracked;
      rightHandVisible = rightRes.handTracked;
    }

    // Ease smoothly between tracked pose and idle when out of frame
    const blendSpeed = 5.0 * dt;
    this.leftBlend = leftVisible
      ? Math.min(1, this.leftBlend + blendSpeed * 1.5)
      : Math.max(0, this.leftBlend - blendSpeed);
    this.rightBlend = rightVisible
      ? Math.min(1, this.rightBlend + blendSpeed * 1.5)
      : Math.max(0, this.rightBlend - blendSpeed);
    this.leftHandBlend = leftHandVisible
      ? Math.min(1, this.leftHandBlend + blendSpeed * 2.0)
      : Math.max(0, this.leftHandBlend - blendSpeed * 1.4);
    this.rightHandBlend = rightHandVisible
      ? Math.min(1, this.rightHandBlend + blendSpeed * 2.0)
      : Math.max(0, this.rightHandBlend - blendSpeed * 1.4);

    this.desiredLU.copy(this.idleLeftUpper).slerp(this.targetLeftUpper, this.leftBlend);
    this.desiredLF.copy(this.idleLeftFore).slerp(this.targetLeftFore, this.leftBlend);
    this.desiredLH.copy(tmpIdQuat).slerp(this.targetLeftHand, this.leftHandBlend);
    this.desiredRU.copy(this.idleRightUpper).slerp(this.targetRightUpper, this.rightBlend);
    this.desiredRF.copy(this.idleRightFore).slerp(this.targetRightFore, this.rightBlend);
    this.desiredRH.copy(tmpIdQuat).slerp(this.targetRightHand, this.rightHandBlend);

    // Apply smoothing
    const smoothRate = cfg.armSmoothing <= 0.01 ? 1 : 1 - Math.exp(-(22 - cfg.armSmoothing * 18) * dt);
    this.leftUpper.slerp(this.desiredLU, smoothRate);
    this.leftFore.slerp(this.desiredLF, smoothRate);
    this.leftHand.slerp(this.desiredLH, smoothRate);
    this.rightUpper.slerp(this.desiredRU, smoothRate);
    this.rightFore.slerp(this.desiredRF, smoothRate);
    this.rightHand.slerp(this.desiredRH, smoothRate);

    this.smoothFingerSet(
      this.leftFingers,
      leftHandVisible ? this.targetLeftFingers : this.neutralFingers,
      this.leftHandBlend,
      smoothRate,
    );
    this.smoothFingerSet(
      this.rightFingers,
      rightHandVisible ? this.targetRightFingers : this.neutralFingers,
      this.rightHandBlend,
      smoothRate,
    );

    const talkIntensity = Math.min(1, Math.max(0, talkingLevel));
    const talkWave = Math.sin(this.elapsed * 12.0) * talkIntensity * cfg.talkingBob;

    return {
      leftUpperQuat: this.leftUpper,
      leftForeQuat: this.leftFore,
      leftHandQuat: this.leftHand,
      rightUpperQuat: this.rightUpper,
      rightForeQuat: this.rightFore,
      rightHandQuat: this.rightHand,
      leftFingers: this.leftFingers,
      rightFingers: this.rightFingers,
      idleBreathY: breathWave * 0.012 * cfg.breathing,
      idleBreathPitch: breathWave * 0.02 * cfg.breathing,
      talkBobY: Math.abs(talkWave) * 0.018,
      talkBobPitch: talkWave * 0.035,
      leftTracked: leftVisible,
      rightTracked: rightVisible,
      leftHandTracked: leftHandVisible,
      rightHandTracked: rightHandVisible,
    };
  }
}
