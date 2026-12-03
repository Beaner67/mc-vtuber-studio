import type { ParsedSkin } from '../skin/skinLoader';
import { sampleSkinRGBA } from '../model/skinMapping';
import type { FaceExpressionState, MouthState } from '../tracking/mouth';

export type FaceGrid = string[]; // 64 hex strings (#rrggbb), row-major 8x8
export type FaceSet = Record<FaceExpressionState, FaceGrid>;

const STORAGE_KEY = 'mc-vtuber:faces:v1';

function toHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  if (Number.isNaN(n) || clean.length !== 6) return [240, 196, 160];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function darkenHex(hex: string, factor = 0.72): string {
  const [r, g, b] = hexToRgb(hex);
  return toHex(r * factor, g * factor, b * factor);
}

function colorDist(a: string, b: string): number {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2);
}

export function extractBaseFace8x8(skin: ParsedSkin): FaceGrid {
  const s = skin.hdScale;
  const grid: string[] = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      // Sample center of each canonical face pixel (x=8..15, y=8..15)
      const sx = (8 + x) * s + Math.floor(s * 0.5);
      const sy = (8 + y) * s + Math.floor(s * 0.5);
      const c = sampleSkinRGBA(skin.pixels, skin.width, skin.height, sx, sy);
      grid.push(c.a < 16 ? '#101010' : toHex(c.r, c.g, c.b));
    }
  }
  return grid;
}

/**
 * Generates starter 8x8 faces for normal, eyes closed, talking, and loud
 * by analyzing the skin's base 8x8 face region.
 */
export function guessStarterFaces(skin: ParsedSkin): FaceSet {
  const normal = extractBaseFace8x8(skin);
  const closed = [...normal];
  const talking = [...normal];
  const loud = [...normal];

  // Estimate skin tone from nose/cheek bridge (avoids hair bangs on row y=2..3)
  const skinSample = normal[4 * 8 + 3];
  const lashColor = darkenHex(skinSample, 0.65);

  // Detect eye rows in y=3..5 by looking for contrast against skinSample on left/right eye columns
  const eyeCols = [1, 2, 5, 6];
  const eyeRows: number[] = [];
  for (let y = 3; y <= 5; y++) {
    let diffSum = 0;
    for (const x of eyeCols) {
      diffSum += colorDist(normal[y * 8 + x], skinSample);
    }
    if (diffSum > 90) eyeRows.push(y);
  }
  const activeEyeRows = eyeRows.length > 0 ? eyeRows.slice(0, 2) : [3, 4];
  const bottomEyeRow = activeEyeRows[activeEyeRows.length - 1];

  for (const y of activeEyeRows) {
    const lidCol = y === bottomEyeRow ? lashColor : skinSample;
    for (const x of eyeCols) {
      closed[y * 8 + x] = lidCol;
    }
  }

  // Talking & Loud mouths around x=3..4 (and 2..5 for loud), y=5..7
  talking[6 * 8 + 3] = '#3a1816';
  talking[6 * 8 + 4] = '#3a1816';

  loud[5 * 8 + 3] = '#2c100f';
  loud[5 * 8 + 4] = '#2c100f';
  loud[6 * 8 + 2] = '#3a1816';
  loud[6 * 8 + 3] = '#991b1b';
  loud[6 * 8 + 4] = '#991b1b';
  loud[6 * 8 + 5] = '#3a1816';
  loud[7 * 8 + 3] = '#581c1c';
  loud[7 * 8 + 4] = '#581c1c';

  return { normal, closed, talking, loud };
}

/**
 * Composites active mouth state + individual left/right eye closure into a single 8x8 grid.
 * Note: x=0..3 is character's right eye, x=4..7 is character's left eye.
 */
export function composeFace8x8(
  faces: FaceSet,
  mouthState: MouthState,
  blinkLeft: boolean,
  blinkRight: boolean,
): FaceGrid {
  const out = [...faces[mouthState]];
  if (!blinkLeft && !blinkRight) return out;

  const closed = faces.closed;
  if (blinkLeft && blinkRight && mouthState === 'normal') {
    return [...closed];
  }

  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 8; x++) {
      if ((x < 4 && blinkRight) || (x >= 4 && blinkLeft)) {
        out[y * 8 + x] = closed[y * 8 + x];
      }
    }
  }
  return out;
}

export function cloneFaceSet(faces: FaceSet): FaceSet {
  return {
    normal: [...faces.normal],
    closed: [...faces.closed],
    talking: [...faces.talking],
    loud: [...faces.loud],
  };
}

export function saveFacesToStorage(faces: FaceSet): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(faces));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadFacesFromStorage(): FaceSet | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FaceSet>;
    const valid = (arr: unknown): arr is FaceGrid =>
      Array.isArray(arr) && arr.length === 64 && arr.every((c) => typeof c === 'string');
    if (valid(parsed.normal) && valid(parsed.closed) && valid(parsed.talking) && valid(parsed.loud)) {
      return {
        normal: [...parsed.normal],
        closed: [...parsed.closed],
        talking: [...parsed.talking],
        loud: [...parsed.loud],
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearStoredFaces(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}
