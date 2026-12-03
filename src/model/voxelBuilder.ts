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
const MAX_VOXEL_RES = 4; // Cap voxel subdivision at 256x256 equivalent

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

export function mergeVoxelGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const g of geos) {
    const pos = g.getAttribute('position');
    const idx = g.getIndex();
    if (!pos || pos.count === 0) continue;
    totalVerts += pos.count;
    totalIdx += idx ? idx.count : pos.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIdx);

  let vOffset = 0;
  let iOffset = 0;

  for (const g of geos) {
    const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined;
    const norm = g.getAttribute('normal') as THREE.BufferAttribute | undefined;
    const col = g.getAttribute('color') as THREE.BufferAttribute | undefined;
    const idx = g.getIndex();
    if (!pos || pos.count === 0) continue;

    positions.set(pos.array as Float32Array, vOffset * 3);
    if (norm) normals.set(norm.array as Float32Array, vOffset * 3);
    if (col) colors.set(col.array as Float32Array, vOffset * 3);

    if (idx) {
      const arr = idx.array;
      for (let i = 0; i < arr.length; i++) {
        indices[iOffset + i] = arr[i] + vOffset;
      }
      iOffset += arr.length;
    } else {
      for (let i = 0; i < pos.count; i++) {
        indices[iOffset + i] = vOffset + i;
      }
      iOffset += pos.count;
    }
    vOffset += pos.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  out.setIndex(new THREE.BufferAttribute(indices, 1));
  out.computeBoundingSphere();
  return out;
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
  return c.a < 16 ? { r: 16, g: 16, b: 16, a: 255 } : c;
}

function sameRGB(a: RGBAColor, b: RGBAColor): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b;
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

  // When voxelSize == 1.0, merge adjacent same-color coplanar face runs per row!
  if (fullGrid) {
    const hw = gridW * 0.5 * step;
    const hh = gridH * 0.5 * step;
    const hd = gridD * 0.5 * step;

    // Front (+Z) & Back (-Z)
    for (const face of ['front', 'back'] as const) {
      const iz = face === 'front' ? gridD - 1 : 0;
      const z = face === 'front' ? hd : -hd;
      const n: [number, number, number] = face === 'front' ? [0, 0, 1] : [0, 0, -1];
      for (let iy = 0; iy < gridH; iy++) {
        const y0 = iy * step - hh;
        const y1 = y0 + step;
        let ix = 0;
        while (ix < gridW) {
          const c = sampleBoxFace(skin, box, face, ix, iy, iz, res, sampleScale);
          let end = ix + 1;
          while (end < gridW && sameRGB(c, sampleBoxFace(skin, box, face, end, iy, iz, res, sampleScale))) {
            end++;
          }
          const x0 = ix * step - hw;
          const x1 = end * step - hw;
          if (face === 'front') {
            pushQuad(buf, [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], n, c);
          } else {
            pushQuad(buf, [x1, y0, z], [x0, y0, z], [x0, y1, z], [x1, y1, z], n, c);
          }
          ix = end;
        }
      }
    }

    // Left (+X) & Right (-X)
    for (const face of ['left', 'right'] as const) {
      const ix = face === 'left' ? gridW - 1 : 0;
      const x = face === 'left' ? hw : -hw;
      const n: [number, number, number] = face === 'left' ? [1, 0, 0] : [-1, 0, 0];
      for (let iy = 0; iy < gridH; iy++) {
        const y0 = iy * step - hh;
        const y1 = y0 + step;
        let iz = 0;
        while (iz < gridD) {
          const c = sampleBoxFace(skin, box, face, ix, iy, iz, res, sampleScale);
          let end = iz + 1;
          while (end < gridD && sameRGB(c, sampleBoxFace(skin, box, face, ix, iy, end, res, sampleScale))) {
            end++;
          }
          const z0 = iz * step - hd;
          const z1 = end * step - hd;
          if (face === 'left') {
            pushQuad(buf, [x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1], n, c);
          } else {
            pushQuad(buf, [x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0], n, c);
          }
          iz = end;
        }
      }
    }

    // Top (+Y) & Bottom (-Y)
    for (const face of ['top', 'bottom'] as const) {
      const iy = face === 'top' ? gridH - 1 : 0;
      const y = face === 'top' ? hh : -hh;
      const n: [number, number, number] = face === 'top' ? [0, 1, 0] : [0, -1, 0];
      for (let iz = 0; iz < gridD; iz++) {
        const z0 = iz * step - hd;
        const z1 = z0 + step;
        let ix = 0;
        while (ix < gridW) {
          const c = sampleBoxFace(skin, box, face, ix, iy, iz, res, sampleScale);
          let end = ix + 1;
          while (end < gridW && sameRGB(c, sampleBoxFace(skin, box, face, end, iy, iz, res, sampleScale))) {
            end++;
          }
          const x0 = ix * step - hw;
          const x1 = end * step - hw;
          if (face === 'top') {
            pushQuad(buf, [x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], n, c);
          } else {
            pushQuad(buf, [x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], n, c);
          }
          ix = end;
        }
      }
    }

    return finalizeGeometry(buf);
  }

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

        pushFaceQuad(buf, 'front', cx, cy, cz, half, half, half, isFront ? sampleBoxFace(skin, box, 'front', ix, iy, iz, res, sampleScale) : fallbackColor);
        pushFaceQuad(buf, 'back', cx, cy, cz, half, half, half, isBack ? sampleBoxFace(skin, box, 'back', ix, iy, iz, res, sampleScale) : fallbackColor);
        pushFaceQuad(buf, 'left', cx, cy, cz, half, half, half, isLeft ? sampleBoxFace(skin, box, 'left', ix, iy, iz, res, sampleScale) : fallbackColor);
        pushFaceQuad(buf, 'right', cx, cy, cz, half, half, half, isRight ? sampleBoxFace(skin, box, 'right', ix, iy, iz, res, sampleScale) : fallbackColor);
        pushFaceQuad(buf, 'top', cx, cy, cz, half, half, half, isTop ? sampleBoxFace(skin, box, 'top', ix, iy, iz, res, sampleScale) : fallbackColor);
        pushFaceQuad(buf, 'bottom', cx, cy, cz, half, half, half, isBottom ? sampleBoxFace(skin, box, 'bottom', ix, iy, iz, res, sampleScale) : fallbackColor);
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
  const surfaceLift = 0.015 * PIXEL_UNIT + halfThick;
  const fullGrid = voxelSize >= 0.999;

  const buf: QuadBuildBuffers = { positions: [], normals: [], colors: [], indices: [] };

  const emitOuterFace = (
    uLen: number,
    vLen: number,
    sampleCell: (u: number, v: number) => RGBAColor,
    outDir: FaceDir,
    inDir: FaceDir,
    uNegDir: FaceDir,
    uPosDir: FaceDir,
    vNegDir: FaceDir,
    vPosDir: FaceDir,
    getCenterAndHalf: (u: number, v: number) => {
      cx: number; cy: number; cz: number; hx: number; hy: number; hz: number;
    },
  ) => {
    const grid: (RGBAColor | null)[] = new Array(uLen * vLen);
    for (let v = 0; v < vLen; v++) {
      for (let u = 0; u < uLen; u++) {
        const c = sampleCell(u, v);
        grid[v * uLen + u] = c.a >= 128 ? c : null;
      }
    }

    for (let v = 0; v < vLen; v++) {
      for (let u = 0; u < uLen; u++) {
        const c = grid[v * uLen + u];
        if (!c) continue;
        const { cx, cy, cz, hx, hy, hz } = getCenterAndHalf(u, v);

        if (!fullGrid) {
          for (const f of ALL_FACES) {
            pushFaceQuad(buf, f, cx, cy, cz, hx, hy, hz, c);
          }
          continue;
        }

        // Skip inward face pressed against solid body, and cull side walls shared with opaque neighbors
        pushFaceQuad(buf, outDir, cx, cy, cz, hx, hy, hz, c);
        if (u === 0 || !grid[v * uLen + (u - 1)]) pushFaceQuad(buf, uNegDir, cx, cy, cz, hx, hy, hz, c);
        if (u === uLen - 1 || !grid[v * uLen + (u + 1)]) pushFaceQuad(buf, uPosDir, cx, cy, cz, hx, hy, hz, c);
        if (v === 0 || !grid[(v - 1) * uLen + u]) pushFaceQuad(buf, vNegDir, cx, cy, cz, hx, hy, hz, c);
        if (v === vLen - 1 || !grid[(v + 1) * uLen + u]) pushFaceQuad(buf, vPosDir, cx, cy, cz, hx, hy, hz, c);
        void inDir;
      }
    }
  };

  // Front (+Z)
  emitOuterFace(
    gridW,
    gridH,
    (ix, iy) => {
      const [px, py] = getSkinPixelCoord(box, 'front', ix, iy, gridD - 1, res);
      return sampleSkinRGBA(skin.pixels, skin.width, skin.height, px, py, sampleScale);
    },
    'front', 'back', 'right', 'left', 'bottom', 'top',
    (ix, iy) => ({
      cx: (ix - gridW * 0.5 + 0.5) * step,
      cy: (iy - gridH * 0.5 + 0.5) * step,
      cz: gridD * 0.5 * step + surfaceLift,
      hx: tangentHalf,
      hy: tangentHalf,
      hz: halfThick,
    }),
  );

  // Back (-Z)
  emitOuterFace(
    gridW,
    gridH,
    (ix, iy) => {
      const [px, py] = getSkinPixelCoord(box, 'back', ix, iy, 0, res);
      return sampleSkinRGBA(skin.pixels, skin.width, skin.height, px, py, sampleScale);
    },
    'back', 'front', 'right', 'left', 'bottom', 'top',
    (ix, iy) => ({
      cx: (ix - gridW * 0.5 + 0.5) * step,
      cy: (iy - gridH * 0.5 + 0.5) * step,
      cz: -gridD * 0.5 * step - surfaceLift,
      hx: tangentHalf,
      hy: tangentHalf,
      hz: halfThick,
    }),
  );

  // Left (+X)
  emitOuterFace(
    gridD,
    gridH,
    (iz, iy) => {
      const [px, py] = getSkinPixelCoord(box, 'left', gridW - 1, iy, iz, res);
      return sampleSkinRGBA(skin.pixels, skin.width, skin.height, px, py, sampleScale);
    },
    'left', 'right', 'back', 'front', 'bottom', 'top',
    (iz, iy) => ({
      cx: gridW * 0.5 * step + surfaceLift,
      cy: (iy - gridH * 0.5 + 0.5) * step,
      cz: (iz - gridD * 0.5 + 0.5) * step,
      hx: halfThick,
      hy: tangentHalf,
      hz: tangentHalf,
    }),
  );

  // Right (-X)
  emitOuterFace(
    gridD,
    gridH,
    (iz, iy) => {
      const [px, py] = getSkinPixelCoord(box, 'right', 0, iy, iz, res);
      return sampleSkinRGBA(skin.pixels, skin.width, skin.height, px, py, sampleScale);
    },
    'right', 'left', 'back', 'front', 'bottom', 'top',
    (iz, iy) => ({
      cx: -gridW * 0.5 * step - surfaceLift,
      cy: (iy - gridH * 0.5 + 0.5) * step,
      cz: (iz - gridD * 0.5 + 0.5) * step,
      hx: halfThick,
      hy: tangentHalf,
      hz: tangentHalf,
    }),
  );

  // Top (+Y)
  if (box.hasTopCap !== false) {
    emitOuterFace(
      gridW,
      gridD,
      (ix, iz) => {
        const [px, py] = getSkinPixelCoord(box, 'top', ix, gridH - 1, iz, res);
        return sampleSkinRGBA(skin.pixels, skin.width, skin.height, px, py, sampleScale);
      },
      'top', 'bottom', 'right', 'left', 'back', 'front',
      (ix, iz) => ({
        cx: (ix - gridW * 0.5 + 0.5) * step,
        cy: gridH * 0.5 * step + surfaceLift,
        cz: (iz - gridD * 0.5 + 0.5) * step,
        hx: tangentHalf,
        hy: halfThick,
        hz: tangentHalf,
      }),
    );
  }

  // Bottom (-Y)
  if (box.hasBottomCap !== false) {
    emitOuterFace(
      gridW,
      gridD,
      (ix, iz) => {
        const [px, py] = getSkinPixelCoord(box, 'bottom', ix, 0, iz, res);
        return sampleSkinRGBA(skin.pixels, skin.width, skin.height, px, py, sampleScale);
      },
      'bottom', 'top', 'right', 'left', 'back', 'front',
      (ix, iz) => ({
        cx: (ix - gridW * 0.5 + 0.5) * step,
        cy: -gridH * 0.5 * step - surfaceLift,
        cz: (iz - gridD * 0.5 + 0.5) * step,
        hx: tangentHalf,
        hy: halfThick,
        hz: tangentHalf,
      }),
    );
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
    [u + d + w, v + d + rowStart, d, rowCount],
    [u, v + d + rowStart, d, rowCount],
    [u + d, v, w, box.hasTopCap === false ? 0 : d],
    [u + d + w, v, w, box.hasBottomCap === false ? 0 : d],
    [u + d, v + d + rowStart, w, rowCount],
    [u + d + w + d, v + d + rowStart, w, rowCount],
  ];

  const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute;
  const eps = 0.01;

  for (let i = 0; i < 6; i++) {
    const [fx, fy, fw, fh] = faces[i];
    const base = i * 4;
    if (fh === 0) {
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
