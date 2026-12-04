import * as THREE from 'three';
import type { VRM, VRMExpressionPresetName } from '@pixiv/three-vrm';
import type { ProcessedFacePose } from '../tracking/math';
import type { ArmRigOutput, FingerJointAngles } from '../tracking/poseMath';
import type { MouthStepResult } from '../tracking/mouth';

export type ModelType = 'minecraft' | 'vrm';

const Q_REST_LEFT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
const Q_REST_LEFT_INV = Q_REST_LEFT.clone().invert();
const Q_REST_RIGHT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
const Q_REST_RIGHT_INV = Q_REST_RIGHT.clone().invert();

/**
 * Converts Minecraft downward (-Y) bone quaternions into VRM normalized T-pose (+X left, -X right) quaternions.
 */
export function mapArmQuatsToVrm(
  upperDownQuat: THREE.Quaternion,
  foreDownLocalQuat: THREE.Quaternion,
  isLeft: boolean,
  outUpper: THREE.Quaternion,
  outLower: THREE.Quaternion,
): void {
  const rest = isLeft ? Q_REST_LEFT : Q_REST_RIGHT;
  const restInv = isLeft ? Q_REST_LEFT_INV : Q_REST_RIGHT_INV;
  outUpper.copy(upperDownQuat).multiply(rest);
  outLower.copy(restInv).multiply(foreDownLocalQuat).multiply(rest);
}

/**
 * Converts a downward-arm local wrist quaternion into a VRM normalized hand bone quaternion.
 */
export function mapHandQuatToVrm(
  handDownLocalQuat: THREE.Quaternion,
  isLeft: boolean,
  outHand: THREE.Quaternion,
): void {
  const rest = isLeft ? Q_REST_LEFT : Q_REST_RIGHT;
  const restInv = isLeft ? Q_REST_LEFT_INV : Q_REST_RIGHT_INV;
  outHand.copy(restInv).multiply(handDownLocalQuat).multiply(rest);
}

export type VrmFingerChain = [THREE.Object3D | null, THREE.Object3D | null, THREE.Object3D | null];

export interface VrmFingerSet {
  thumb: VrmFingerChain;
  index: VrmFingerChain;
  middle: VrmFingerChain;
  ring: VrmFingerChain;
  little: VrmFingerChain;
}

export function applyVrmFingerAngles(
  bones: VrmFingerSet,
  angles: FingerJointAngles | undefined,
  isLeft: boolean,
): void {
  const curlSign = isLeft ? -1 : 1;
  const splaySign = isLeft ? -1 : 1;
  const oppSign = isLeft ? 1 : -1;

  const setChain = (chain: VrmFingerChain, vals: [number, number, number, number] | undefined, isThumb: boolean) => {
    const [b0, b1, b2] = chain;
    if (!vals) {
      b0?.rotation.set(0, 0, 0);
      b1?.rotation.set(0, 0, 0);
      b2?.rotation.set(0, 0, 0);
      return;
    }
    if (b0) {
      b0.rotation.set(0, (isThumb ? oppSign : splaySign) * vals[0], curlSign * vals[1], 'YXZ');
    }
    if (b1) b1.rotation.set(0, 0, curlSign * vals[2], 'YXZ');
    if (b2) b2.rotation.set(0, 0, curlSign * vals[3], 'YXZ');
  };

  setChain(bones.thumb, angles?.thumb, true);
  setChain(bones.index, angles?.index, false);
  setChain(bones.middle, angles?.middle, false);
  setChain(bones.ring, angles?.ring, false);
  setChain(bones.little, angles?.little, false);
}

export interface VrmCapabilities {
  unsupported: string[];
}

export class VrmModel {
  readonly root: THREE.Group;
  readonly label: string;
  readonly capabilities: VrmCapabilities;

  private vrm: VRM;
  private deepDisposeFn: (obj: THREE.Object3D) => void;
  private headBone: THREE.Object3D | null;
  private neckBone: THREE.Object3D | null;
  private spineBone: THREE.Object3D | null;
  private leftUpperArm: THREE.Object3D | null;
  private leftLowerArm: THREE.Object3D | null;
  private leftHandBone: THREE.Object3D | null;
  private rightUpperArm: THREE.Object3D | null;
  private rightLowerArm: THREE.Object3D | null;
  private rightHandBone: THREE.Object3D | null;
  private leftFingerBones: VrmFingerSet;
  private rightFingerBones: VrmFingerSet;

  private blinkLeftExpr: string | null = null;
  private blinkRightExpr: string | null = null;
  private mouthAaExpr: string | null = null;
  private mouthOhExpr: string | null = null;

  private blinkLVal = 0;
  private blinkRVal = 0;
  private mouthVal = 0;
  private tmpUpper = new THREE.Quaternion();
  private tmpLower = new THREE.Quaternion();
  private tmpHand = new THREE.Quaternion();

  private constructor(vrm: VRM, label: string, deepDisposeFn: (obj: THREE.Object3D) => void) {
    this.vrm = vrm;
    this.label = label;
    this.deepDisposeFn = deepDisposeFn;
    this.root = new THREE.Group();
    this.root.add(vrm.scene);

    const box = new THREE.Box3().setFromObject(vrm.scene);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    if (size.y > 0.01) {
      const scale = 1.95 / size.y;
      vrm.scene.scale.setScalar(scale);
      vrm.scene.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    }

    const h = vrm.humanoid;
    this.headBone = h?.getNormalizedBoneNode('head') ?? null;
    this.neckBone = h?.getNormalizedBoneNode('neck') ?? null;
    this.spineBone = h?.getNormalizedBoneNode('upperChest') ?? h?.getNormalizedBoneNode('chest') ?? h?.getNormalizedBoneNode('spine') ?? null;
    this.leftUpperArm = h?.getNormalizedBoneNode('leftUpperArm') ?? null;
    this.leftLowerArm = h?.getNormalizedBoneNode('leftLowerArm') ?? null;
    this.leftHandBone = h?.getNormalizedBoneNode('leftHand') ?? null;
    this.rightUpperArm = h?.getNormalizedBoneNode('rightUpperArm') ?? null;
    this.rightLowerArm = h?.getNormalizedBoneNode('rightLowerArm') ?? null;
    this.rightHandBone = h?.getNormalizedBoneNode('rightHand') ?? null;

    this.leftFingerBones = {
      thumb: [
        h?.getNormalizedBoneNode('leftThumbMetacarpal') ?? null,
        h?.getNormalizedBoneNode('leftThumbProximal') ?? null,
        h?.getNormalizedBoneNode('leftThumbDistal') ?? null,
      ],
      index: [
        h?.getNormalizedBoneNode('leftIndexProximal') ?? null,
        h?.getNormalizedBoneNode('leftIndexIntermediate') ?? null,
        h?.getNormalizedBoneNode('leftIndexDistal') ?? null,
      ],
      middle: [
        h?.getNormalizedBoneNode('leftMiddleProximal') ?? null,
        h?.getNormalizedBoneNode('leftMiddleIntermediate') ?? null,
        h?.getNormalizedBoneNode('leftMiddleDistal') ?? null,
      ],
      ring: [
        h?.getNormalizedBoneNode('leftRingProximal') ?? null,
        h?.getNormalizedBoneNode('leftRingIntermediate') ?? null,
        h?.getNormalizedBoneNode('leftRingDistal') ?? null,
      ],
      little: [
        h?.getNormalizedBoneNode('leftLittleProximal') ?? null,
        h?.getNormalizedBoneNode('leftLittleIntermediate') ?? null,
        h?.getNormalizedBoneNode('leftLittleDistal') ?? null,
      ],
    };

    this.rightFingerBones = {
      thumb: [
        h?.getNormalizedBoneNode('rightThumbMetacarpal') ?? null,
        h?.getNormalizedBoneNode('rightThumbProximal') ?? null,
        h?.getNormalizedBoneNode('rightThumbDistal') ?? null,
      ],
      index: [
        h?.getNormalizedBoneNode('rightIndexProximal') ?? null,
        h?.getNormalizedBoneNode('rightIndexIntermediate') ?? null,
        h?.getNormalizedBoneNode('rightIndexDistal') ?? null,
      ],
      middle: [
        h?.getNormalizedBoneNode('rightMiddleProximal') ?? null,
        h?.getNormalizedBoneNode('rightMiddleIntermediate') ?? null,
        h?.getNormalizedBoneNode('rightMiddleDistal') ?? null,
      ],
      ring: [
        h?.getNormalizedBoneNode('rightRingProximal') ?? null,
        h?.getNormalizedBoneNode('rightRingIntermediate') ?? null,
        h?.getNormalizedBoneNode('rightRingDistal') ?? null,
      ],
      little: [
        h?.getNormalizedBoneNode('rightLittleProximal') ?? null,
        h?.getNormalizedBoneNode('rightLittleIntermediate') ?? null,
        h?.getNormalizedBoneNode('rightLittleDistal') ?? null,
      ],
    };

    const em = vrm.expressionManager;
    const hasExpr = (name: string) => Boolean(em?.getExpression(name));

    if (hasExpr('blinkLeft') && hasExpr('blinkRight')) {
      this.blinkLeftExpr = 'blinkLeft';
      this.blinkRightExpr = 'blinkRight';
    } else if (hasExpr('blink')) {
      this.blinkLeftExpr = 'blink';
      this.blinkRightExpr = 'blink';
    }

    if (hasExpr('aa')) this.mouthAaExpr = 'aa';
    else if (hasExpr('oh')) this.mouthAaExpr = 'oh';
    if (hasExpr('oh')) this.mouthOhExpr = 'oh';

    const unsupported: string[] = [];
    if (!this.headBone) unsupported.push('Head bone');
    if (!this.leftUpperArm || !this.rightUpperArm) unsupported.push('Arm bones');
    if (!this.blinkLeftExpr) unsupported.push('Blink expression');
    if (!this.mouthAaExpr) unsupported.push('Mouth expression (aa/oh)');
    this.capabilities = { unsupported };
  }

  static async loadFromFile(file: File): Promise<VrmModel> {
    const [{ GLTFLoader }, { VRMLoaderPlugin, VRMUtils }] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('@pixiv/three-vrm'),
    ]);

    const url = URL.createObjectURL(file);
    try {
      const loader = new GLTFLoader();
      loader.register((parser) => new VRMLoaderPlugin(parser));
      const gltf = await loader.loadAsync(url);
      const vrm = gltf.userData.vrm as VRM | undefined;
      if (!vrm) {
        throw new Error('Selected file does not contain valid VRM data.');
      }
      VRMUtils.removeUnnecessaryVertices(gltf.scene);
      VRMUtils.combineSkeletons(gltf.scene);
      VRMUtils.rotateVRM0(vrm);
      return new VrmModel(vrm, file.name.replace(/\.[^.]+$/, ''), VRMUtils.deepDispose);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  setScale(scale: number): void {
    this.root.scale.setScalar(scale);
  }

  setShadowsEnabled(enabled: boolean): void {
    this.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = enabled;
        obj.receiveShadow = enabled;
      }
    });
  }

  applyFrame(
    face: ProcessedFacePose,
    arms: ArmRigOutput,
    mouth: MouthStepResult,
    dtSec: number,
  ): void {
    const dt = Math.max(1e-3, Math.min(0.1, dtSec));

    if (this.headBone) {
      this.headBone.rotation.set(
        face.headPitch * 0.75 + arms.talkBobPitch * 0.35,
        face.headYaw * 0.75,
        face.headRoll * 0.75,
        'YXZ',
      );
    }
    if (this.neckBone) {
      this.neckBone.rotation.set(face.headPitch * 0.25, face.headYaw * 0.25, face.headRoll * 0.25, 'YXZ');
    }
    if (this.spineBone) {
      this.spineBone.rotation.set(
        face.bodyPitch + arms.idleBreathPitch + arms.talkBobPitch * 0.4,
        face.bodyYaw,
        face.bodyRoll,
        'YXZ',
      );
    }

    this.root.position.set(face.leanX, arms.idleBreathY + arms.talkBobY + face.leanY, face.leanZ);

    if (this.leftUpperArm && this.leftLowerArm) {
      mapArmQuatsToVrm(arms.leftUpperQuat, arms.leftForeQuat, true, this.tmpUpper, this.tmpLower);
      this.leftUpperArm.quaternion.copy(this.tmpUpper);
      this.leftLowerArm.quaternion.copy(this.tmpLower);
    }
    if (this.leftHandBone) {
      if (arms.leftHandQuat) {
        mapHandQuatToVrm(arms.leftHandQuat, true, this.tmpHand);
        this.leftHandBone.quaternion.copy(this.tmpHand);
      } else {
        this.leftHandBone.quaternion.identity();
      }
    }
    applyVrmFingerAngles(this.leftFingerBones, arms.leftFingers, true);

    if (this.rightUpperArm && this.rightLowerArm) {
      mapArmQuatsToVrm(arms.rightUpperQuat, arms.rightForeQuat, false, this.tmpUpper, this.tmpLower);
      this.rightUpperArm.quaternion.copy(this.tmpUpper);
      this.rightLowerArm.quaternion.copy(this.tmpLower);
    }
    if (this.rightHandBone) {
      if (arms.rightHandQuat) {
        mapHandQuatToVrm(arms.rightHandQuat, false, this.tmpHand);
        this.rightHandBone.quaternion.copy(this.tmpHand);
      } else {
        this.rightHandBone.quaternion.identity();
      }
    }
    applyVrmFingerAngles(this.rightFingerBones, arms.rightFingers, false);

    const em = this.vrm.expressionManager;
    if (em) {
      const rate = 1 - Math.exp(-22 * dt);
      const targetL = face.blinkLeft ? 1 : 0;
      const targetR = face.blinkRight ? 1 : 0;
      this.blinkLVal += (targetL - this.blinkLVal) * rate;
      this.blinkRVal += (targetR - this.blinkRVal) * rate;

      if (this.blinkLeftExpr && this.blinkRightExpr) {
        if (this.blinkLeftExpr === this.blinkRightExpr) {
          em.setValue(this.blinkLeftExpr as VRMExpressionPresetName, (this.blinkLVal + this.blinkRVal) * 0.5);
        } else {
          em.setValue(this.blinkLeftExpr as VRMExpressionPresetName, this.blinkLVal);
          em.setValue(this.blinkRightExpr as VRMExpressionPresetName, this.blinkRVal);
        }
      }

      const targetMouth =
        mouth.mouthState === 'loud'
          ? Math.max(0.75, mouth.level)
          : mouth.mouthState === 'talking'
            ? Math.max(0.35, mouth.level)
            : 0;
      this.mouthVal += (targetMouth - this.mouthVal) * rate;
      if (this.mouthAaExpr) {
        em.setValue(this.mouthAaExpr as VRMExpressionPresetName, this.mouthVal);
      }
      if (this.mouthOhExpr && this.mouthOhExpr !== this.mouthAaExpr) {
        em.setValue(
          this.mouthOhExpr as VRMExpressionPresetName,
          mouth.mouthState === 'loud' ? this.mouthVal * 0.35 : 0,
        );
      }
    }

    this.vrm.update(dt);
  }

  resetPose(): void {
    this.headBone?.rotation.set(0, 0, 0);
    this.neckBone?.rotation.set(0, 0, 0);
    this.spineBone?.rotation.set(0, 0, 0);
    this.leftHandBone?.quaternion.identity();
    this.rightHandBone?.quaternion.identity();
    applyVrmFingerAngles(this.leftFingerBones, undefined, true);
    applyVrmFingerAngles(this.rightFingerBones, undefined, false);
    this.root.position.set(0, 0, 0);
    this.vrm.expressionManager?.resetValues();
  }

  dispose(): void {
    this.deepDisposeFn(this.vrm.scene);
    this.root.clear();
  }
}
