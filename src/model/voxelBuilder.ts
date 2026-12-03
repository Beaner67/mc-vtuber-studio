import * as THREE from 'three';
import type { ParsedSkin } from '../skin/skinLoader';
import {
  getSkinPixelCoord,
  sampleSkinRGBA,
  type FaceDir,
  type PartUVBox,
  type RGBAColor,
} from './skinMapping';

export const PIXEL_UNIT = 1 / 16; // 1 Minecraft pixel = 1/16 world units (2 units tall)
const MAX_VOXEL_RES = 4; // Cap voxel subdivision at 256x256 equivalent for instant rebuilds

interface QuadBuildBuffers {
  positions: number[];
  normals: number[];
  colors: number[];
  indices: number[];
}

const srgbScratch = new THREE.Color();

function pushQuad(
  buf: QuadBuildBuffers,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  n: [number, number, number],
  rgba: RGBAColor,
): void {
  const base = buf.positions.length / 3;
  // Convert PNG sRGB byte color into linear vertex color for Three.js shader pipeline
  srgbScratch.setRGB(rgba.r / 255, rgba.g / 255, rgba.b / 255, THREE.SRGBColorSpace);

  buf.positions.push(...p0, ...p1, ...p2, ...p3);
  buf.normals.push(...n, ...n, ...n, ...n);
  buf.colors.push(
    srgbScratch.r, srgbScratch.g, srgbScratch.b,
    srgbScratch.r, srgbScratch.g, srgbScratch.b,
    srgbScratch.r, srgbScratch.g, srgbScratch.b,
    srgbScratch.r, srgbScratch.g, srgbScratch.b,
  );
  buf.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function pushFaceQuad(
  buf: QuadBuildBuffers,
  face: FaceDir,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  color: RGBAColor,
): void {
  switch (face) {
    case 'front':
      pushQuad(
        buf,
        [cx - hx, cy - hy, cz + hz],
        [cx + hx, cy - hy, cz + hz],
        [cx + hx, cy + hy, cz + hz],
        [cx - hx, cy + hy, cz + hz],
        [0, 0, 1],
        color,
      );
      break;
    case 'back':
      pushQuad(
        buf,
        [cx + hx, cy - hy, cz - hz],
        [cx - hx, cy - hy, cz - hz],
        [cx - hx, cy + hy, cz - hz],
        [cx + hx, cy + hy, cz - hz],
        [0, 0, -1],
        color,
      );
      break;
    case 'left':
      pushQuad(
        buf,
        [cx + hx, cy - hy, cz + hz],
        [cx + hx, cy - hy, cz - hz],
        [cx + hx, cy + hy, cz - hz],
        [cx + hx, cy + hy, cz + hz],
        [1, 0, 0],
        color,
      );
      break;
    case 'right':
      pushQuad(
        buf,
        [cx - hx, cy - hy, cz - hz],
        [cx - hx, cy - hy, cz + hz],
        [cx - hx, cy + hy, cz + hz],
        [cx - hx, cy + hy, cz - hz],
        [-1, 0, 0],
        color,
      );
      break;
    case 'top':
      pushQuad(
        buf,
        [cx - hx, cy + hy, cz + hz],
        [cx + hx, cy + hy, cz + hz],
        [cx + hx, cy + hy, cz - hz],
        [cx - hx, cy + hy, cz - hz],
        [0, 1, 0],
        color,
      );
      break;
    case 'bottom':
      pushQuad(
        buf,
        [cx - hx, cy - hy, cz - hz],
        [cx + hx, cy - hy, cz - hz],
        [cx + hx, cy - hy, cz + hz],
        [cx - hx, cy - hy, cz + hz],
        [0, -1, 0],
        color,
      );
      break;
  }
}

function finalizeGeometry(buf: QuadBuildBuffers): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(buf.normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(buf.colors, 3));
  geo.setIndex(buf.indices);
  geo.computeBoundingSphere();
  return geo;
}

function getResolution(skin: ParsedSkin): { res: number; sampleScale: number } {
  const res = Math.min(MAX_VOXEL_RES, skin.hdScale);
  return { res, sampleScale: skin.hdScale / res };
}

function sampleBoxFace(
  skin: ParsedSkin,
  box: PartUVBox,
  face: FaceDir,
  ix: number,
  iy: number,
  iz: number,
  res: number,
  sampleScale: number,
): RGBAColor {
  const [px, py] = getSkinPixelCoord(box, face, ix, iy, iz, res);
  const c = sampleSkinRGBA(skin.pixels, skin.width, skin.height, px, py, sampleScale);
  // Base Minecraft layers render alpha=0 pixels as solid black
  return c.a < 16 ? { r: 16, g: 16, b: 16, a: 255 } : c;
}

export function buildInnerVoxelGeometry(
  skin: ParsedSkin,
  box: PartUVBox,
  voxelSize: number,
): THREE.BufferGeometry {
  const { res, sampleScale } = getResolution(skin);
  const rowCount = box.rowCount ?? box.h;
  const gridW = box.w * res;
  const gridH = rowCount * res;
  const gridD = box.d * res;

  const step = PIXEL_UNIT / res;
  const half = 0.5 * step * voxelSize;
  const fullGrid = voxelSize >= 0.999;

  const buf: QuadBuildBuffers = { positions: [], normals: [], colors: [], indices: [] };

  for (let iy = 0; iy < gridH; iy++) {
    const cy = (iy - gridH * 0.5 + 0.5) * step;
    for (let iz = 0; iz < gridD; iz++) {
      const cz = (iz - gridD * 0.5 + 0.5) * step;
      for (let ix = 0; ix < gridW; ix++) {
        const isFront = iz === gridD - 1;
        const isBack = iz === 0;
        const isLeft = ix === gridW - 1;
        const isRight = ix === 0;
        const isTop = iy === gridH - 1;
        const isBottom = iy === 0;

        if (!isFront && !isBack && !isLeft && !isRight && !isTop && !isBottom) continue;

        const cx = (ix - gridW * 0.5 + 0.5) * step;

        // Primary surface color (for internal faces when voxelSize < 1)
        const fallbackColor = sampleBoxFace(
          skin,
          box,
          isFront ? 'front' : isBack ? 'back' : isTop ? 'top' : isBottom ? 'bottom' : isLeft ? 'left' : 'right',
          ix,
          iy,
          iz,
          res,
          sampleScale,
        );

        if (isFront || !fullGrid) {
          const c = isFront ? sampleBoxFace(skin, box, 'front', ix, iy, iz, res, sampleScale) : fallbackColor;
          pushFaceQuad(buf, 'front', cx, cy, cz, half, half, half, c);
        }
        if (isBack || !fullGrid) {
          const c = isBack ? sampleBoxFace(skin, box, 'back', ix, iy, iz, res, sampleScale) : fallbackColor;
          pushFaceQuad(buf, 'back', cx, cy, cz, half, half, half, c);
        }
        if (isLeft || !fullGrid) {
          const c = isLeft ? sampleBoxFace(skin, box, 'left', ix, iy, iz, res, sampleScale) : fallbackColor;
          pushFaceQuad(buf, 'left', cx, cy, cz, half, half, half, c);
        }
        if (isRight || !fullGrid) {
          const c = isRight ? sampleBoxFace(skin, box, 'right', ix, iy, iz, res, sampleScale) : fallbackColor;
          pushFaceQuad(buf, 'right', cx, cy, cz, half, half, half, c);
        }
        if (isTop || !fullGrid) {
          const c = isTop ? sampleBoxFace(skin, box, 'top', ix, iy, iz, res, sampleScale) : fallbackColor;
          pushFaceQuad(buf, 'top', cx, cy, cz, half, half, half, c);
        }
        if (isBottom || !fullGrid) {
          const c = isBottom ? sampleBoxFace(skin, box, 'bottom', ix, iy, iz, res, sampleScale) : fallbackColor;
          pushFaceQuad(buf, 'bottom', cx, cy, cz, half, half, half, c);
        }
      }
    }
  }

  return finalizeGeometry(buf);
}

const ALL_FACES: FaceDir[] = ['front', 'back', 'left', 'right', 'top', 'bottom'];

export function buildOuterVoxelGeometry(
  skin: ParsedSkin,
  box: PartUVBox,
  voxelSize: number,
  outerDepth: number,
): THREE.BufferGeometry {
  const { res, sampleScale } = getResolution(skin);
  const rowCount = box.rowCount ?? box.h;
  const gridW = box.w * res;
  const gridH = rowCount * res;
  const gridD = box.d * res;

  const step = PIXEL_UNIT / res;
  const tangentHalf = 0.5 * step * voxelSize;
  const depthThickness = Math.max(0.05, outerDepth) * PIXEL_UNIT;
  const halfThick = 0.5 * depthThickness;
  // Tiny gap avoids z-fighting against inner layer
  const surfaceLift = 0.015 * PIXEL_UNIT + halfThick;

  const buf: QuadBuildBuffers = { positions: [], normals: [], colors: [], indices: [] };

  const emitVoxel = (
    cx: number,
    cy: number,
    cz: number,
    hx: number,
    hy: number,
    hz: number,
    c: RGBAColor,
  ) => {
    for (const f of ALL_FACES) {
      pushFaceQuad(buf, f, cx, cy, cz, hx, hy, hz, c);
    }
  };

  // Front & Back
  for (let iy = 0; iy < gridH; iy++) {
    const cy = (iy - gridH * 0.5 + 0.5) * step;
    for (let ix = 0; ix < gridW; ix++) {
      const cx = (ix - gridW * 0.5 + 0.5) * step;

      const [fpx, fpy] = getSkinPixelCoord(box, 'front', ix, iy, gridD - 1, res);
      const fc = sampleSkinRGBA(skin.pixels, skin.width, skin.height, fpx, fpy, sampleScale);
      if (fc.a >= 128) {
        emitVoxel(cx, cy, gridD * 0.5 * step + surfaceLift, tangentHalf, tangentHalf, halfThick, fc);
      }

      const [bpx, bpy] = getSkinPixelCoord(box, 'back', ix, iy, 0, res);
      const bc = sampleSkinRGBA(skin.pixels, skin.width, skin.height, bpx, bpy, sampleScale);
      if (bc.a >= 128) {
        emitVoxel(cx, cy, -gridD * 0.5 * step - surfaceLift, tangentHalf, tangentHalf, halfThick, bc);
      }
    }
  }

  // Left & Right
  for (let iy = 0; iy < gridH; iy++) {
    const cy = (iy - gridH * 0.5 + 0.5) * step;
    for (let iz = 0; iz < gridD; iz++) {
      const cz = (iz - gridD * 0.5 + 0.5) * step;

      const [lpx, lpy] = getSkinPixelCoord(box, 'left', gridW - 1, iy, iz, res);
      const lc = sampleSkinRGBA(skin.pixels, skin.width, skin.height, lpx, lpy, sampleScale);
      if (lc.a >= 128) {
        emitVoxel(gridW * 0.5 * step + surfaceLift, cy, cz, halfThick, tangentHalf, tangentHalf, lc);
      }

      const [rpx, rpy] = getSkinPixelCoord(box, 'right', 0, iy, iz, res);
      const rc = sampleSkinRGBA(skin.pixels, skin.width, skin.height, rpx, rpy, sampleScale);
      if (rc.a >= 128) {
        emitVoxel(-gridW * 0.5 * step - surfaceLift, cy, cz, halfThick, tangentHalf, tangentHalf, rc);
      }
    }
  }

  // Top & Bottom (skip internal elbow cut faces)
  for (let iz = 0; iz < gridD; iz++) {
    const cz = (iz - gridD * 0.5 + 0.5) * step;
    for (let ix = 0; ix < gridW; ix++) {
      const cx = (ix - gridW * 0.5 + 0.5) * step;

      if (box.hasTopCap !== false) {
        const [tpx, tpy] = getSkinPixelCoord(box, 'top', ix, gridH - 1, iz, res);
        const tc = sampleSkinRGBA(skin.pixels, skin.width, skin.height, tpx, tpy, sampleScale);
        if (tc.a >= 128) {
          emitVoxel(cx, gridH * 0.5 * step + surfaceLift, cz, tangentHalf, halfThick, tangentHalf, tc);
        }
      }

      if (box.hasBottomCap !== false) {
        const [dpx, dpy] = getSkinPixelCoord(box, 'bottom', ix, 0, iz, res);
        const dc = sampleSkinRGBA(skin.pixels, skin.width, skin.height, dpx, dpy, sampleScale);
        if (dc.a >= 128) {
          emitVoxel(cx, -gridH * 0.5 * step - surfaceLift, cz, tangentHalf, halfThick, tangentHalf, dc);
        }
      }
    }
  }

  return finalizeGeometry(buf);
}

/**
 * Flat textured shell for the outer layer when Outer Layer = 'flat'.
 */
export function buildOuterFlatGeometry(
  box: PartUVBox,
  texHeightCanonical: number,
  outerDepth: number,
): THREE.BoxGeometry {
  const rowStart = box.rowStart ?? 0;
  const rowCount = box.rowCount ?? box.h;
  const inflate = Math.max(0.05, outerDepth) * 2;

  const geo = new THREE.BoxGeometry(
    (box.w + inflate) * PIXEL_UNIT,
    (rowCount + inflate) * PIXEL_UNIT,
    (box.d + inflate) * PIXEL_UNIT,
  );

  const { u, v, w, d } = box;
  const faces: [number, number, number, number][] = [
    [u + d + w, v + d + rowStart, d, rowCount],          // +X (left)
    [u, v + d + rowStart, d, rowCount],                  // -X (right)
    [u + d, v, w, box.hasTopCap === false ? 0 : d],      // +Y (top)
    [u + d + w, v, w, box.hasBottomCap === false ? 0 : d], // -Y (bottom)
    [u + d, v + d + rowStart, w, rowCount],              // +Z (front)
    [u + d + w + d, v + d + rowStart, w, rowCount],      // -Z (back)
  ];

  const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute;
  const eps = 0.01;

  for (let i = 0; i < 6; i++) {
    const [fx, fy, fw, fh] = faces[i];
    const base = i * 4;
    if (fh === 0) {
      // Collapse unused internal elbow cap UVs to transparent pixel (0,0)
      uvAttr.setXY(base + 0, 0, 1);
      uvAttr.setXY(base + 1, 0, 1);
      uvAttr.setXY(base + 2, 0, 1);
      uvAttr.setXY(base + 3, 0, 1);
      continue;
    }
    const u0 = (fx + eps) / 64;
    const u1 = (fx + fw - eps) / 64;
    const v1 = 1 - (fy + eps) / texHeightCanonical;
    const v0 = 1 - (fy + fh - eps) / texHeightCanonical;

    uvAttr.setXY(base + 0, u0, v1);
    uvAttr.setXY(base + 1, u1, v1);
    uvAttr.setXY(base + 2, u0, v0);
    uvAttr.setXY(base + 3, u1, v0);
  }

  uvAttr.needsUpdate = true;
  return geo;
}
