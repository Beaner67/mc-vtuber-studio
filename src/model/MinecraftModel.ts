import * as THREE from 'three';
import type { ParsedSkin } from '../skin/skinLoader';
import { getSkinPartLayout, type PartUVBox } from './skinMapping';
import {
  buildInnerVoxelGeometry,
  buildOuterFlatGeometry,
  buildOuterVoxelGeometry,
  PIXEL_UNIT,
} from './voxelBuilder';

export type ArmMode = 'auto' | 'classic' | 'slim';
export type OuterLayerMode = '3d' | 'flat';
export type ShadingMode = 'lit' | 'unlit';

export interface ModelConfig {
  armMode: ArmMode;
  outerLayer: OuterLayerMode;
  outerDepth: number;
  shading: ShadingMode;
  roughness: number;
  voxelSize: number;
  scale: number;
  showLegs: boolean;
  elbowRow: number;
  elbowBendDeg: number;
}

export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  armMode: 'auto',
  outerLayer: '3d',
  outerDepth: 0.5,
  shading: 'lit',
  roughness: 0.75,
  voxelSize: 1.0,
  scale: 1.0,
  showLegs: true,
  elbowRow: 6,
  elbowBendDeg: 0,
};

export class MinecraftModel {
  readonly root = new THREE.Group();

  private skin: ParsedSkin;
  private config: ModelConfig;

  private bodyPivot = new THREE.Group();
  private headPivot = new THREE.Group();
  private rightArmPivot = new THREE.Group();
  private rightForearmPivot = new THREE.Group();
  private leftArmPivot = new THREE.Group();
  private leftForearmPivot = new THREE.Group();
  private legsGroup = new THREE.Group();

  private skinTexture: THREE.Texture | null = null;
  private innerLitMat: THREE.MeshStandardMaterial;
  private innerUnlitMat: THREE.MeshBasicMaterial;
  private flatLitMat: THREE.MeshStandardMaterial;
  private flatUnlitMat: THREE.MeshBasicMaterial;

  constructor(skin: ParsedSkin, config: ModelConfig) {
    this.skin = skin;
    this.config = { ...config };

    this.innerLitMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: this.config.roughness,
      metalness: 0.05,
    });
    this.innerUnlitMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
    });

    this.flatLitMat = new THREE.MeshStandardMaterial({
      transparent: true,
      alphaTest: 0.05,
      side: THREE.DoubleSide,
      roughness: this.config.roughness,
      metalness: 0.05,
    });
    this.flatUnlitMat = new THREE.MeshBasicMaterial({
      transparent: true,
      alphaTest: 0.05,
      side: THREE.DoubleSide,
    });

    this.syncTexture();
    this.rebuildGeometry();
    this.applyTransformOnly();
  }

  isSlimEffective(): boolean {
    if (this.config.armMode === 'slim') return true;
    if (this.config.armMode === 'classic') return false;
    return this.skin.detectedSlim;
  }

  setSkin(skin: ParsedSkin): void {
    this.skin = skin;
    this.syncTexture();
    this.rebuildGeometry();
    this.applyTransformOnly();
  }

  updateConfig(next: ModelConfig): { rebuilt: boolean } {
    const prev = this.config;
    this.config = { ...next };

    const needsRebuild =
      prev.armMode !== next.armMode ||
      prev.outerLayer !== next.outerLayer ||
      prev.outerDepth !== next.outerDepth ||
      prev.voxelSize !== next.voxelSize ||
      prev.elbowRow !== next.elbowRow;

    if (prev.roughness !== next.roughness) {
      this.innerLitMat.roughness = next.roughness;
      this.flatLitMat.roughness = next.roughness;
    }

    if (needsRebuild) {
      this.rebuildGeometry();
    } else if (prev.shading !== next.shading) {
      this.applyMaterialMode();
    }

    this.applyTransformOnly();
    return { rebuilt: needsRebuild };
  }

  private syncTexture(): void {
    const prev = this.skinTexture;
    const tex = new THREE.Texture(this.skin.canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.skinTexture = tex;

    this.flatLitMat.map = tex;
    this.flatLitMat.needsUpdate = true;
    this.flatUnlitMat.map = tex;
    this.flatUnlitMat.needsUpdate = true;
    prev?.dispose();
  }

  private getInnerMat(): THREE.Material {
    return this.config.shading === 'lit' ? this.innerLitMat : this.innerUnlitMat;
  }

  private getFlatMat(): THREE.Material {
    return this.config.shading === 'lit' ? this.flatLitMat : this.flatUnlitMat;
  }

  private applyMaterialMode(): void {
    const innerMat = this.getInnerMat();
    const flatMat = this.getFlatMat();
    this.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.material = obj.userData.isFlatOuter ? flatMat : innerMat;
    });
  }

  private applyTransformOnly(): void {
    this.root.scale.setScalar(this.config.scale);
    this.legsGroup.visible = this.config.showLegs;
    // Lower torso gently when legs are hidden so upper body stays framed nicely
    this.bodyPivot.position.y = this.config.showLegs ? 12 * PIXEL_UNIT : 6 * PIXEL_UNIT;

    const bendRad = -(this.config.elbowBendDeg * Math.PI) / 180;
    this.rightForearmPivot.rotation.x = bendRad;
    this.leftForearmPivot.rotation.x = bendRad;
  }

  private createPartGroup(innerBox: PartUVBox, outerBox: PartUVBox | null): THREE.Group {
    const group = new THREE.Group();
    const innerGeo = buildInnerVoxelGeometry(this.skin, innerBox, this.config.voxelSize);
    const innerMesh = new THREE.Mesh(innerGeo, this.getInnerMat());
    group.add(innerMesh);

    if (outerBox && !this.skin.isLegacy64x32) {
      if (this.config.outerLayer === '3d') {
        const outerGeo = buildOuterVoxelGeometry(
          this.skin,
          outerBox,
          this.config.voxelSize,
          this.config.outerDepth,
        );
        if (outerGeo.getAttribute('position').count > 0) {
          group.add(new THREE.Mesh(outerGeo, this.getInnerMat()));
        } else {
          outerGeo.dispose();
        }
      } else {
        const outerGeo = buildOuterFlatGeometry(outerBox, 64, this.config.outerDepth);
        const flatMesh = new THREE.Mesh(outerGeo, this.getFlatMat());
        flatMesh.userData.isFlatOuter = true;
        group.add(flatMesh);
      }
    } else if (outerBox && this.skin.isLegacy64x32 && innerBox.u === 0 && innerBox.v === 0) {
      // Legacy 64x32 skins DO have a Hat layer at (32, 0)
      if (this.config.outerLayer === '3d') {
        const hatGeo = buildOuterVoxelGeometry(
          this.skin,
          outerBox,
          this.config.voxelSize,
          this.config.outerDepth,
        );
        if (hatGeo.getAttribute('position').count > 0) {
          group.add(new THREE.Mesh(hatGeo, this.getInnerMat()));
        } else {
          hatGeo.dispose();
        }
      } else {
        const hatGeo = buildOuterFlatGeometry(outerBox, 32, this.config.outerDepth);
        const flatMesh = new THREE.Mesh(hatGeo, this.getFlatMat());
        flatMesh.userData.isFlatOuter = true;
        group.add(flatMesh);
      }
    }

    return group;
  }

  private clearChildGeometries(): void {
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
      }
    });
    this.root.clear();
    this.bodyPivot.clear();
    this.headPivot.clear();
    this.rightArmPivot.clear();
    this.rightForearmPivot.clear();
    this.leftArmPivot.clear();
    this.leftForearmPivot.clear();
    this.legsGroup.clear();
  }

  private rebuildGeometry(): void {
    this.clearChildGeometries();

    const slim = this.isSlimEffective();
    const parts = getSkinPartLayout(slim, this.skin.isLegacy64x32, this.config.elbowRow);
    const armX = (4 + parts.armW * 0.5) * PIXEL_UNIT;
    const upperH = parts.elbowRow;
    const foreH = 12 - parts.elbowRow;

    this.root.add(this.bodyPivot);

    // Torso
    const torso = this.createPartGroup(parts.torso, parts.jacket);
    torso.position.set(0, 6 * PIXEL_UNIT, 0);
    this.bodyPivot.add(torso);

    // Head
    this.headPivot.position.set(0, 12 * PIXEL_UNIT, 0);
    const head = this.createPartGroup(parts.head, parts.hat);
    head.position.set(0, 4 * PIXEL_UNIT, 0);
    this.headPivot.add(head);
    this.bodyPivot.add(this.headPivot);

    // Right arm (-X side)
    this.rightArmPivot.position.set(-armX, 11 * PIXEL_UNIT, 0);
    const rightUpper = this.createPartGroup(parts.rightUpperArm, parts.rightUpperSleeve);
    rightUpper.position.set(0, (1 - upperH * 0.5) * PIXEL_UNIT, 0);
    this.rightArmPivot.add(rightUpper);

    this.rightForearmPivot.position.set(0, (1 - upperH) * PIXEL_UNIT, 0);
    const rightFore = this.createPartGroup(parts.rightForearm, parts.rightForeSleeve);
    rightFore.position.set(0, -(foreH * 0.5) * PIXEL_UNIT, 0);
    this.rightForearmPivot.add(rightFore);
    this.rightArmPivot.add(this.rightForearmPivot);
    this.bodyPivot.add(this.rightArmPivot);

    // Left arm (+X side)
    this.leftArmPivot.position.set(armX, 11 * PIXEL_UNIT, 0);
    const leftUpper = this.createPartGroup(parts.leftUpperArm, parts.leftUpperSleeve);
    leftUpper.position.set(0, (1 - upperH * 0.5) * PIXEL_UNIT, 0);
    this.leftArmPivot.add(leftUpper);

    this.leftForearmPivot.position.set(0, (1 - upperH) * PIXEL_UNIT, 0);
    const leftFore = this.createPartGroup(parts.leftForearm, parts.leftForeSleeve);
    leftFore.position.set(0, -(foreH * 0.5) * PIXEL_UNIT, 0);
    this.leftForearmPivot.add(leftFore);
    this.leftArmPivot.add(this.leftForearmPivot);
    this.bodyPivot.add(this.leftArmPivot);

    // Legs
    const rightLeg = this.createPartGroup(parts.rightLeg, parts.rightPants);
    rightLeg.position.set(-2 * PIXEL_UNIT, 6 * PIXEL_UNIT, 0);
    const leftLeg = this.createPartGroup(parts.leftLeg, parts.leftPants);
    leftLeg.position.set(2 * PIXEL_UNIT, 6 * PIXEL_UNIT, 0);
    this.legsGroup.add(rightLeg, leftLeg);
    this.root.add(this.legsGroup);
  }

  dispose(): void {
    this.clearChildGeometries();
    this.skinTexture?.dispose();
    this.innerLitMat.dispose();
    this.innerUnlitMat.dispose();
    this.flatLitMat.dispose();
    this.flatUnlitMat.dispose();
  }
}
