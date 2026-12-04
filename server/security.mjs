import crypto from 'node:crypto';

export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const MAX_STATE_BYTES = 1 * 1024 * 1024;
export const MAX_APPEARANCE_JSON_BYTES = 4 * 1024 * 1024;
export const MAX_SKIN_PNG_BYTES = 2 * 1024 * 1024;
export const MAX_SKIN_WIDTH = 1024;
export const MAX_BACKGROUND_BYTES = 15 * 1024 * 1024;
export const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
export const MAX_POSE_BYTES = 16 * 1024;

export function generateOwnerKey() {
  return crypto.randomBytes(32).toString('base64url');
}

export function generateViewKey() {
  return crypto.randomBytes(16).toString('hex');
}

export function generateRoomId() {
  return crypto.randomBytes(16).toString('hex');
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function constantTimeHashEquals(aHex, bHex) {
  if (typeof aHex !== 'string' || typeof bHex !== 'string') return false;
  if (!/^[0-9a-f]{64}$/i.test(aHex) || !/^[0-9a-f]{64}$/i.test(bHex)) return false;
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function isValidOwnerKeyFormat(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(key);
}

export function isValidViewKeyFormat(key) {
  return typeof key === 'string' && /^[0-9a-f]{32}$/.test(key);
}

export function extractBearerToken(authHeader) {
  if (typeof authHeader !== 'string') return null;
  const m = authHeader.match(/^Bearer\s+([^\s]+)$/i);
  return m ? m[1] : null;
}

export function extractHostname(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return '';
  const raw = hostHeader.trim().toLowerCase();
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end >= 0 ? raw.slice(0, end + 1) : raw;
  }
  return raw.split(':')[0] ?? '';
}

export function isLocalHostname(hostHeader) {
  const hostOnly = extractHostname(hostHeader);
  return hostOnly === 'localhost' || hostOnly === '127.0.0.1' || hostOnly === '[::1]';
}

export function isLocalhostOrigin(origin, hostHeader) {
  if (origin) {
    try {
      const u = new URL(origin);
      return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    } catch {
      return false;
    }
  }
  return isLocalHostname(hostHeader);
}

export function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

const PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
  'via',
  'cf-connecting-ip',
  'true-client-ip',
];

export function hasProxyHeaders(headers) {
  if (!headers) return false;
  return PROXY_HEADERS.some((h) => Boolean(headers[h]));
}

export function isDirectLocalhostRequest(req, forceRequireKeys = false) {
  if (forceRequireKeys) return false;
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return false;
  if (hasProxyHeaders(req.headers)) return false;
  if (!isLocalHostname(req.headers?.host)) return false;
  return true;
}

export function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  const proto = String(req.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return proto === 'https';
}

export function getClientIp(req) {
  const xff = req.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  const cf = req.headers?.['cf-connecting-ip'] || req.headers?.['true-client-ip'];
  if (typeof cf === 'string' && cf.trim()) {
    return cf.trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function isValidFaceSet(faces) {
  if (!isPlainObject(faces)) return false;
  return ['normal', 'closed', 'talking', 'loud'].every(
    (k) =>
      Array.isArray(faces[k]) &&
      faces[k].length === 64 &&
      faces[k].every((c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)),
  );
}

export function validatePngSkinBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24 || buf.length > MAX_SKIN_PNG_BYTES) {
    return { ok: false, error: 'Invalid skin PNG byte length' };
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    return { ok: false, error: 'Skin must be a valid PNG file' };
  }
  const chunkType = buf.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') {
    return { ok: false, error: 'Missing PNG IHDR header' };
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (
    width < 64 ||
    width > MAX_SKIN_WIDTH ||
    width % 64 !== 0 ||
    (height !== width && height * 2 !== width)
  ) {
    return {
      ok: false,
      error: `Invalid skin dimensions ${width}x${height}. Must be 64..${MAX_SKIN_WIDTH} multiple of 64 (1:1 or 2:1).`,
    };
  }
  return { ok: true, width, height };
}

export function validateAppearancePayload(parsed) {
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Invalid appearance payload' };
  }
  if (parsed.faces !== undefined && !isValidFaceSet(parsed.faces)) {
    return { ok: false, error: 'Invalid faces grid' };
  }
  if (parsed.armMode !== undefined && !['auto', 'classic', 'slim'].includes(parsed.armMode)) {
    return { ok: false, error: 'Invalid armMode' };
  }
  if (parsed.skinLabel !== undefined && (typeof parsed.skinLabel !== 'string' || parsed.skinLabel.length > 80)) {
    return { ok: false, error: 'Invalid skinLabel' };
  }
  const skinKind = parsed.skinKind ?? (parsed.skinDataUrl ? 'custom' : 'default');
  if (!['default', 'placeholder', 'custom'].includes(skinKind)) {
    return { ok: false, error: 'Invalid skinKind' };
  }
  if (skinKind === 'custom') {
    if (typeof parsed.skinDataUrl !== 'string') {
      return { ok: false, error: 'Custom skin requires PNG data URL' };
    }
    const prefix = 'data:image/png;base64,';
    if (!parsed.skinDataUrl.startsWith(prefix)) {
      return { ok: false, error: 'Skin must be a PNG data URL' };
    }
    const b64 = parsed.skinDataUrl.slice(prefix.length);
    if (!b64 || b64.length > Math.ceil((MAX_SKIN_PNG_BYTES * 4) / 3) + 16 || !/^[A-Za-z0-9+/=]+$/.test(b64)) {
      return { ok: false, error: 'Malformed base64 PNG data' };
    }
    const pngBuf = Buffer.from(b64, 'base64');
    const check = validatePngSkinBytes(pngBuf);
    if (!check.ok) return check;
  } else if (parsed.skinDataUrl !== undefined && parsed.skinDataUrl !== null) {
    return { ok: false, error: 'Unexpected skinDataUrl for non-custom skin' };
  }
  return { ok: true };
}

export function validateBackgroundBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > MAX_BACKGROUND_BYTES) {
    return { ok: false, error: 'Background file size out of range (max 15 MB)' };
  }
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC)) return { ok: true };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ok: true };
  if (buf.length >= 6) {
    const g = buf.subarray(0, 6).toString('ascii');
    if (g === 'GIF87a' || g === 'GIF89a') return { ok: true };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ok: true };
  }
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { ok: true };
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { ok: true };
  }
  return { ok: false, error: 'Unsupported background file format' };
}

export class RateLimiter {
  constructor() {
    this.buckets = new Map();
    this.lastSweep = Date.now();
  }

  isLimited(key, limit, now = Date.now()) {
    const entry = this.buckets.get(key);
    if (!entry || now >= entry.resetAt) return { limited: false, retryAfterSec: 0 };
    if (entry.count >= limit) {
      return {
        limited: true,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      };
    }
    return { limited: false, retryAfterSec: 0 };
  }

  consume(key, limit, windowMs = 60_000, now = Date.now()) {
    if (now - this.lastSweep > 60_000) {
      for (const [k, entry] of this.buckets) {
        if (now >= entry.resetAt) this.buckets.delete(k);
      }
      this.lastSweep = now;
    }

    let entry = this.buckets.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, entry);
    }
    entry.count++;
    if (entry.count > limit) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }
}
