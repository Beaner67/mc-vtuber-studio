import defaultSkinUrl from '../assets/default-skin.png';

export interface ParsedSkin {
  canvas: HTMLCanvasElement;
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  isLegacy64x32: boolean;
  hdScale: number;
  detectedSlim: boolean;
  label: string;
}

export function validateSkinDimensions(width: number, height: number): {
  isLegacy64x32: boolean;
  hdScale: number;
} {
  if (width < 64 || width % 64 !== 0 || (height !== width && height * 2 !== width)) {
    throw new Error(
      `Unsupported skin dimensions ${width}x${height}. Expected 64x64, 64x32, or an HD multiple (e.g. 128x128).`,
    );
  }
  return {
    isLegacy64x32: height * 2 === width,
    hdScale: width / 64,
  };
}

/**
 * Classic skins fill columns x=54..55 across y=20..31 (right arm inner/back).
 * Slim (3px) skins leave those two columns transparent.
 */
export function detectSlimFromPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): boolean {
  if (height * 2 === width) return false;
  const s = width / 64;
  const xStart = 54 * s;
  const xEnd = 56 * s;
  const yStart = 20 * s;
  const yEnd = 32 * s;

  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const alpha = pixels[(y * width + x) * 4 + 3];
      if (alpha >= 128) return false;
    }
  }
  return true;
}

export function stripOpaqueLegacyHat(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): boolean {
  if (height * 2 !== width) return false;
  const xStart = width / 2; // canonical x=32..63
  const yEnd = height / 2;  // canonical y=0..15

  for (let y = 0; y < yEnd; y++) {
    for (let x = xStart; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < 255) {
        return false; // Skin already has transparency in hat region
      }
    }
  }

  for (let y = 0; y < yEnd; y++) {
    for (let x = xStart; x < width; x++) {
      pixels[(y * width + x) * 4 + 3] = 0;
    }
  }
  return true;
}

export function skinFromCanvas(
  canvas: HTMLCanvasElement,
  label: string,
  slimOverride?: boolean,
): ParsedSkin {
  const { isLegacy64x32, hdScale } = validateSkinDimensions(canvas.width, canvas.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Unable to read 2D canvas context for skin.');
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (isLegacy64x32 && stripOpaqueLegacyHat(imgData.data, canvas.width, canvas.height)) {
    ctx.putImageData(imgData, 0, 0);
  }
  const pixels = imgData.data;
  const detectedSlim = slimOverride ?? detectSlimFromPixels(pixels, canvas.width, canvas.height);

  return {
    canvas,
    pixels,
    width: canvas.width,
    height: canvas.height,
    isLegacy64x32,
    hdScale,
    detectedSlim,
    label,
  };
}

export function createPlaceholderSkin(): ParsedSkin {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  const rect = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };

  // Head base
  rect(0, 0, 32, 16, '#f0c4a0');
  rect(8, 0, 8, 8, '#3b2820');   // hair top
  rect(24, 8, 8, 8, '#3b2820');  // hair back
  rect(0, 8, 8, 4, '#3b2820');   // right hair
  rect(16, 8, 8, 4, '#3b2820');  // left hair
  rect(8, 8, 8, 2, '#3b2820');   // bangs
  rect(9, 12, 1, 1, '#ffffff');  // eyes
  rect(10, 12, 1, 1, '#2563eb');
  rect(13, 12, 1, 1, '#2563eb');
  rect(14, 12, 1, 1, '#ffffff');
  rect(11, 13, 2, 1, '#d89b74');
  rect(11, 14, 2, 1, '#9c5243');

  // Hat / hair outer layer (for 3D & flat outer layer preview)
  rect(40, 0, 8, 8, '#4a3228');  // hat top
  rect(40, 8, 8, 2, '#4a3228');  // front fringe
  rect(40, 10, 1, 2, '#4a3228');
  rect(47, 10, 1, 2, '#4a3228');
  rect(32, 8, 8, 3, '#4a3228');
  rect(48, 8, 8, 3, '#4a3228');
  rect(56, 8, 8, 4, '#4a3228');

  // Torso (teal hoodie)
  rect(16, 16, 24, 16, '#0f766e');
  rect(20, 20, 8, 12, '#14b8a6');
  rect(22, 20, 4, 2, '#f0c4a0');
  // Jacket outer layer (collar + zip trim)
  rect(20, 36, 2, 12, '#0d9488');
  rect(26, 36, 2, 12, '#0d9488');
  rect(21, 36, 6, 1, '#99f6e4');

  // Right arm (classic 4px)
  rect(40, 16, 16, 16, '#0f766e');
  rect(44, 28, 4, 4, '#f0c4a0');
  rect(48, 28, 4, 4, '#f0c4a0');
  rect(40, 28, 4, 4, '#f0c4a0');
  rect(52, 28, 4, 4, '#f0c4a0');
  rect(48, 16, 4, 4, '#f0c4a0');
  // Right sleeve cuff (outer layer)
  rect(40, 42, 16, 2, '#99f6e4');

  // Left arm (classic 4px)
  rect(32, 48, 16, 16, '#0f766e');
  rect(36, 60, 4, 4, '#f0c4a0');
  rect(40, 60, 4, 4, '#f0c4a0');
  rect(32, 60, 4, 4, '#f0c4a0');
  rect(44, 60, 4, 4, '#f0c4a0');
  rect(40, 48, 4, 4, '#f0c4a0');
  // Left sleeve cuff (outer layer)
  rect(48, 58, 16, 2, '#99f6e4');

  // Legs (slate pants + shoes)
  rect(0, 16, 16, 16, '#1e293b');
  rect(0, 29, 16, 3, '#334155');
  rect(8, 16, 4, 4, '#0f172a');
  rect(16, 48, 16, 16, '#1e293b');
  rect(16, 61, 16, 3, '#334155');
  rect(24, 48, 4, 4, '#0f172a');

  return skinFromCanvas(canvas, 'Placeholder', false);
}

async function imageToCanvas(img: HTMLImageElement): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  return canvas;
}

export async function loadSkinFromFile(file: File): Promise<ParsedSkin> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Could not decode image: ${file.name}`));
      el.src = url;
    });
    const canvas = await imageToCanvas(img);
    return skinFromCanvas(canvas, file.name.replace(/\.[^.]+$/, ''));
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function fetchImageCanvas(url: string): Promise<HTMLCanvasElement> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(`Failed to fetch skin image from ${url}`));
    el.src = url;
  });
  return imageToCanvas(img);
}

export async function loadDefaultSkin(): Promise<ParsedSkin> {
  const canvas = await fetchImageCanvas(defaultSkinUrl);
  return skinFromCanvas(canvas, 'Default');
}

export async function loadSkinFromDataUrl(
  dataUrl: string,
  label: string,
  slimOverride?: boolean,
): Promise<ParsedSkin> {
  const canvas = await fetchImageCanvas(dataUrl);
  return skinFromCanvas(canvas, label, slimOverride);
}

export function skinToDataUrl(skin: ParsedSkin, maxWidth = 256): string | null {
  try {
    if (skin.width > maxWidth) return null;
    return skin.canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export async function loadSkinFromUsername(rawUsername: string): Promise<ParsedSkin> {
  const username = rawUsername.trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(username)) {
    throw new Error('Enter a valid Minecraft username (1-16 letters, numbers, or underscores).');
  }

  let skinUrl: string | null = null;
  let apiSlim: boolean | undefined;
  let resolvedName = username;

  try {
    const res = await fetch(`https://playerdb.co/api/player/minecraft/${encodeURIComponent(username)}`);
    if (res.ok) {
      const data = (await res.json()) as {
        code?: string;
        data?: {
          player?: {
            username?: string;
            skin_texture?: string;
            properties?: { name: string; value: string }[];
          };
        };
      };
      const player = data?.data?.player;
      if (player?.skin_texture) {
        skinUrl = player.skin_texture;
        resolvedName = player.username ?? username;
        const texProp = player.properties?.find((p) => p.name === 'textures');
        if (texProp) {
          try {
            const decoded = JSON.parse(atob(texProp.value)) as {
              textures?: { SKIN?: { metadata?: { model?: string } } };
            };
            const model = decoded.textures?.SKIN?.metadata?.model;
            if (model === 'slim') apiSlim = true;
            else if (decoded.textures?.SKIN) apiSlim = false;
          } catch {
            // Fall back to pixel-based slim detection
          }
        }
      }
    }
  } catch {
    // Fall back to minotar below
  }

  if (!skinUrl) {
    skinUrl = `https://minotar.net/skin/${encodeURIComponent(username)}`;
  }

  const canvas = await fetchImageCanvas(skinUrl);
  return skinFromCanvas(canvas, resolvedName, apiSlim);
}
