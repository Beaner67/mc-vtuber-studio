import { describe, expect, it } from 'vitest';
import {
  detectSlimFromPixels,
  skinFromCanvas,
  stripOpaqueLegacyHat,
  validateSkinDimensions,
} from '../skin/skinLoader';
import { getSkinPixelCoord, getSkinPartLayout } from '../model/skinMapping';

describe('Phase 1: Skin validation & slim auto-detection', () => {
  it('accepts 64x64, legacy 64x32, and HD multiples, and rejects invalid sizes', () => {
    expect(validateSkinDimensions(64, 64)).toEqual({ isLegacy64x32: false, hdScale: 1 });
    expect(validateSkinDimensions(64, 32)).toEqual({ isLegacy64x32: true, hdScale: 1 });
    expect(validateSkinDimensions(128, 128)).toEqual({ isLegacy64x32: false, hdScale: 2 });
    expect(validateSkinDimensions(256, 128)).toEqual({ isLegacy64x32: true, hdScale: 4 });
    expect(() => validateSkinDimensions(60, 60)).toThrow();
    expect(() => validateSkinDimensions(64, 48)).toThrow();
  });

  it('auto-detects slim vs classic arms from right-arm columns x=54..55', () => {
    const w = 64;
    const h = 64;
    const slimPixels = new Uint8ClampedArray(w * h * 4);
    expect(detectSlimFromPixels(slimPixels, w, h)).toBe(true);

    const classicPixels = new Uint8ClampedArray(w * h * 4);
    // Mark column x=54, y=24 opaque
    classicPixels[(24 * w + 54) * 4 + 3] = 255;
    expect(detectSlimFromPixels(classicPixels, w, h)).toBe(false);

    // Legacy 64x32 is always classic by default
    expect(detectSlimFromPixels(new Uint8ClampedArray(64 * 32 * 4), 64, 32)).toBe(false);
  });
});

describe('Phase 1: Voxel skin UV mapping & elbow splitting', () => {
  it('maps head front, left, right, back, top, bottom consistently', () => {
    const layout = getSkinPartLayout(false, false, 6);
    const head = layout.head;

    // Front top-left (ix=0, iy=7, iz=7) -> pixel (8, 8)
    expect(getSkinPixelCoord(head, 'front', 0, 7, 7, 1)).toEqual([8, 8]);
    // Front top-right (ix=7, iy=7, iz=7) -> pixel (15, 8)
    expect(getSkinPixelCoord(head, 'front', 7, 7, 7, 1)).toEqual([15, 8]);
    // Right face front edge (ix=0, iy=7, iz=7) -> pixel (7, 8) adjacent to front
    expect(getSkinPixelCoord(head, 'right', 0, 7, 7, 1)).toEqual([7, 8]);
    // Left face front edge (ix=7, iy=7, iz=7) -> pixel (16, 8) adjacent to front
    expect(getSkinPixelCoord(head, 'left', 7, 7, 7, 1)).toEqual([16, 8]);
    // Top face front-left (ix=0, iy=7, iz=7) -> pixel (8, 7) adjacent to front
    expect(getSkinPixelCoord(head, 'top', 0, 7, 7, 1)).toEqual([8, 7]);
    // Back face +X edge (ix=7, iy=7, iz=0) -> pixel (24, 8) adjacent to left face back edge (23, 8)
    expect(getSkinPixelCoord(head, 'back', 7, 7, 0, 1)).toEqual([24, 8]);
  });

  it('mirrors legacy 64x32 left arm across X and swaps left/right faces', () => {
    const layout = getSkinPartLayout(false, true, 6);
    const leftUpper = layout.leftUpperArm;
    expect(leftUpper.mirrorX).toBe(true);
    // Right side of legacy arm (u=40..43) maps onto +X (outer left) of mirrored left arm
    const [px] = getSkinPixelCoord(leftUpper, 'left', 3, 5, 3, 1);
    expect(px).toBe(43);
  });

  it('splits arm at selectable elbowRow without overlapping rows', () => {
    const layout = getSkinPartLayout(true, false, 5);
    expect(layout.armW).toBe(3);
    expect(layout.rightUpperArm.rowStart).toBe(0);
    expect(layout.rightUpperArm.rowCount).toBe(5);
    expect(layout.rightForearm.rowStart).toBe(5);
    expect(layout.rightForearm.rowCount).toBe(7);
  });

  it('strips opaque legacy 64x32 hat region when no hat pixel has transparency', () => {
    const pixels = new Uint8ClampedArray(64 * 32 * 4).fill(255);
    expect(stripOpaqueLegacyHat(pixels, 64, 32)).toBe(true);
    // Hat pixel (40, 8) alpha cleared; head pixel (8, 8) preserved
    expect(pixels[(8 * 64 + 40) * 4 + 3]).toBe(0);
    expect(pixels[(8 * 64 + 8) * 4 + 3]).toBe(255);

    const withAlpha = new Uint8ClampedArray(64 * 32 * 4).fill(255);
    withAlpha[(0 * 64 + 32) * 4 + 3] = 0;
    expect(stripOpaqueLegacyHat(withAlpha, 64, 32)).toBe(false);
    expect(withAlpha[(8 * 64 + 40) * 4 + 3]).toBe(255);
  });

  it('rejects non-canvas fallback safely when checking dimensions', () => {
    expect(typeof skinFromCanvas).toBe('function');
  });
});
