export type FaceDir = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

export interface PartUVBox {
  u: number;
  v: number;
  w: number;
  h: number;
  d: number;
  mirrorX?: boolean;
  /** Row offset from top of part (in canonical 64px units), for split arms. */
  rowStart?: number;
  /** Row height (in canonical 64px units), defaults to h. */
  rowCount?: number;
  hasTopCap?: boolean;
  hasBottomCap?: boolean;
}

export interface RGBAColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * Maps a voxel coordinate (ix, iy, iz) on a given face to canonical 64px-grid skin coordinates.
 * Grid orientation:
 *   ix: 0..gridW-1 (-X character right -> +X character left)
 *   iy: 0..gridH-1 (-Y bottom -> +Y top)
 *   iz: 0..gridD-1 (-Z back -> +Z front)
 *   res: sub-pixels per canonical Minecraft pixel (1 for 64x64, 2 for 128x128, etc.)
 */
export function getSkinPixelCoord(
  box: PartUVBox,
  face: FaceDir,
  ix: number,
  iy: number,
  iz: number,
  res: number,
): [number, number] {
  const rowStart = box.rowStart ?? 0;
  const rowCount = box.rowCount ?? box.h;
  const gridW = box.w * res;
  const gridH = rowCount * res;
  const gridD = box.d * res;

  // Apply X mirroring across YZ plane for legacy 64x32 left arm/leg
  const mx = box.mirrorX ? gridW - 1 - ix : ix;
  let actualFace = face;
  if (box.mirrorX) {
    if (face === 'left') actualFace = 'right';
    else if (face === 'right') actualFace = 'left';
  }

  const uPx = box.u * res;
  const vPx = box.v * res;
  const rowOffsetPx = rowStart * res;
  const wPx = gridW;
  const dPx = gridD;

  // Row from top of this sub-slice
  const pyFromSliceTop = gridH - 1 - iy;

  switch (actualFace) {
    case 'front':
      return [uPx + dPx + mx, vPx + dPx + rowOffsetPx + pyFromSliceTop];
    case 'back':
      return [uPx + dPx + wPx + dPx + (gridW - 1 - mx), vPx + dPx + rowOffsetPx + pyFromSliceTop];
    case 'right':
      return [uPx + iz, vPx + dPx + rowOffsetPx + pyFromSliceTop];
    case 'left':
      return [uPx + dPx + wPx + (gridD - 1 - iz), vPx + dPx + rowOffsetPx + pyFromSliceTop];
    case 'top':
      if (box.hasTopCap === false) {
        // Sample adjacent row on front/back/sides for a clean inner elbow seam
        if (iz === gridD - 1) return [uPx + dPx + mx, vPx + dPx + rowOffsetPx];
        if (iz === 0) return [uPx + dPx + wPx + dPx + (gridW - 1 - mx), vPx + dPx + rowOffsetPx];
        if (mx === 0) return [uPx + iz, vPx + dPx + rowOffsetPx];
        if (mx === gridW - 1) return [uPx + dPx + wPx + (gridD - 1 - iz), vPx + dPx + rowOffsetPx];
        return [uPx + dPx + mx, vPx + dPx + rowOffsetPx];
      }
      return [uPx + dPx + mx, vPx + iz];
    case 'bottom':
      if (box.hasBottomCap === false) {
        const bottomEdgeY = vPx + dPx + rowOffsetPx + gridH - 1;
        if (iz === gridD - 1) return [uPx + dPx + mx, bottomEdgeY];
        if (iz === 0) return [uPx + dPx + wPx + dPx + (gridW - 1 - mx), bottomEdgeY];
        if (mx === 0) return [uPx + iz, bottomEdgeY];
        if (mx === gridW - 1) return [uPx + dPx + wPx + (gridD - 1 - iz), bottomEdgeY];
        return [uPx + dPx + mx, bottomEdgeY];
      }
      return [uPx + dPx + wPx + mx, vPx + (gridD - 1 - iz)];
  }
}

export function sampleSkinRGBA(
  pixels: Uint8ClampedArray,
  texWidth: number,
  texHeight: number,
  px: number,
  py: number,
  sampleScale = 1,
): RGBAColor {
  const sx = Math.min(texWidth - 1, Math.max(0, Math.floor(px * sampleScale)));
  const sy = Math.min(texHeight - 1, Math.max(0, Math.floor(py * sampleScale)));
  const idx = (sy * texWidth + sx) * 4;
  return {
    r: pixels[idx],
    g: pixels[idx + 1],
    b: pixels[idx + 2],
    a: pixels[idx + 3],
  };
}

export function getSkinPartLayout(slim: boolean, isLegacy64x32: boolean, elbowRow: number) {
  const armW = slim ? 3 : 4;
  const clampedElbow = Math.max(1, Math.min(11, Math.round(elbowRow)));
  const forearmH = 12 - clampedElbow;

  return {
    armW,
    elbowRow: clampedElbow,
    head: { u: 0, v: 0, w: 8, h: 8, d: 8 } satisfies PartUVBox,
    hat: { u: 32, v: 0, w: 8, h: 8, d: 8 } satisfies PartUVBox,
    torso: { u: 16, v: 16, w: 8, h: 12, d: 4 } satisfies PartUVBox,
    jacket: { u: 16, v: 32, w: 8, h: 12, d: 4 } satisfies PartUVBox,
    rightUpperArm: {
      u: 40,
      v: 16,
      w: armW,
      h: 12,
      d: 4,
      rowStart: 0,
      rowCount: clampedElbow,
      hasTopCap: true,
      hasBottomCap: false,
    } satisfies PartUVBox,
    rightForearm: {
      u: 40,
      v: 16,
      w: armW,
      h: 12,
      d: 4,
      rowStart: clampedElbow,
      rowCount: forearmH,
      hasTopCap: false,
      hasBottomCap: true,
    } satisfies PartUVBox,
    rightUpperSleeve: {
      u: 40,
      v: 32,
      w: armW,
      h: 12,
      d: 4,
      rowStart: 0,
      rowCount: clampedElbow,
      hasTopCap: true,
      hasBottomCap: false,
    } satisfies PartUVBox,
    rightForeSleeve: {
      u: 40,
      v: 32,
      w: armW,
      h: 12,
      d: 4,
      rowStart: clampedElbow,
      rowCount: forearmH,
      hasTopCap: false,
      hasBottomCap: true,
    } satisfies PartUVBox,
    leftUpperArm: {
      u: isLegacy64x32 ? 40 : 32,
      v: isLegacy64x32 ? 16 : 48,
      w: armW,
      h: 12,
      d: 4,
      mirrorX: isLegacy64x32,
      rowStart: 0,
      rowCount: clampedElbow,
      hasTopCap: true,
      hasBottomCap: false,
    } satisfies PartUVBox,
    leftForearm: {
      u: isLegacy64x32 ? 40 : 32,
      v: isLegacy64x32 ? 16 : 48,
      w: armW,
      h: 12,
      d: 4,
      mirrorX: isLegacy64x32,
      rowStart: clampedElbow,
      rowCount: forearmH,
      hasTopCap: false,
      hasBottomCap: true,
    } satisfies PartUVBox,
    leftUpperSleeve: {
      u: 48,
      v: 48,
      w: armW,
      h: 12,
      d: 4,
      rowStart: 0,
      rowCount: clampedElbow,
      hasTopCap: true,
      hasBottomCap: false,
    } satisfies PartUVBox,
    leftForeSleeve: {
      u: 48,
      v: 48,
      w: armW,
      h: 12,
      d: 4,
      rowStart: clampedElbow,
      rowCount: forearmH,
      hasTopCap: false,
      hasBottomCap: true,
    } satisfies PartUVBox,
    rightLeg: { u: 0, v: 16, w: 4, h: 12, d: 4 } satisfies PartUVBox,
    rightPants: { u: 0, v: 32, w: 4, h: 12, d: 4 } satisfies PartUVBox,
    leftLeg: {
      u: isLegacy64x32 ? 0 : 16,
      v: isLegacy64x32 ? 16 : 48,
      w: 4,
      h: 12,
      d: 4,
      mirrorX: isLegacy64x32,
    } satisfies PartUVBox,
    leftPants: { u: 0, v: 48, w: 4, h: 12, d: 4 } satisfies PartUVBox,
  };
}
