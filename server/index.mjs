import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  constantTimeHashEquals,
  extractBearerToken,
  generateOwnerKey,
  generateRoomId,
  generateViewKey,
  getClientIp,
  isDirectLocalhostRequest,
  isLocalhostOrigin,
  isLoopbackAddress,
  isPlainObject,
  isSecureRequest,
  isValidOwnerKeyFormat,
  isValidViewKeyFormat,
  MAX_APPEARANCE_JSON_BYTES,
  MAX_BACKGROUND_BYTES,
  MAX_POSE_BYTES,
  MAX_STATE_BYTES,
  MAX_WS_PAYLOAD_BYTES,
  RateLimiter,
  sha256Hex,
  validateAppearancePayload,
  validateBackgroundBytes,
} from './security.mjs';

export { isLocalhostOrigin, isLoopbackAddress } from './security.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function safeReadJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

export function createObsServer(options = {}) {
  const envDeployed = Boolean(
    process.env.DEPLOY_ROOMS === '1' ||
      process.env.REQUIRE_KEYS === '1' ||
      process.env.RAILWAY_ENVIRONMENT ||
      process.env.RAILWAY_PROJECT_ID,
  );
  const port = options.port ?? Number(process.env.PORT || 8417);
  const host = options.host ?? process.env.HOST ?? (envDeployed ? '0.0.0.0' : '127.0.0.1');
  const forceRequireKeys = options.requireKeys ?? envDeployed;
  const requireHttps = options.requireHttps ?? true;
  const distDir = options.distDir ?? path.join(ROOT_DIR, 'dist');
  const dataDir = options.dataDir ?? process.env.DATA_DIR ?? path.join(__dirname, 'data');
  const roomsDir = path.join(dataDir, 'rooms');

  const maxRooms = options.maxRooms ?? Number(process.env.MAX_ROOMS || 500);
  const maxControlsPerRoom = options.maxControlsPerRoom ?? 2;
  const maxOverlaysPerRoom = options.maxOverlaysPerRoom ?? 8;
  const limits = {
    createRoomPerMin: 5,
    authFailPerMin: 20,
    writePerMin: 60,
    heavyWritePerMin: 10,
    readPerMin: 120,
    wsMsgPerSec: 90,
    ...(options.rateLimits ?? {}),
  };

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(roomsDir, { recursive: true });

  const rateLimiter = new RateLimiter();

  function initRoomState(roomId, dir, auth = null) {
    fs.mkdirSync(dir, { recursive: true });
    return {
      roomId,
      dir,
      stateFile: path.join(dir, 'state.json'),
      appearanceFile: path.join(dir, 'appearance.json'),
      bgFile: path.join(dir, 'background.bin'),
      bgMetaFile: path.join(dir, 'background-meta.json'),
      authFile: path.join(dir, 'auth.json'),
      ownerKeyHash: auth?.ownerKeyHash ?? null,
      viewKeyHash: auth?.viewKeyHash ?? null,
      createdAt: auth?.createdAt ?? Date.now(),
      lastActiveAt: auth?.updatedAt ?? Date.now(),
      cachedState: safeReadJson(path.join(dir, 'state.json')),
      cachedAppearance: safeReadJson(path.join(dir, 'appearance.json')),
      cachedPose: null,
      bgVersion: 1,
      controls: new Set(),
      overlays: new Set(),
    };
  }

  const localRoom = initRoomState('local', dataDir);
  const roomsById = new Map();
  const ownerHashToRoom = new Map();
  const viewHashToRoom = new Map();

  for (const entry of fs.readdirSync(roomsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f]{16,64}$/.test(entry.name)) continue;
    const dir = path.join(roomsDir, entry.name);
    const auth = safeReadJson(path.join(dir, 'auth.json'));
    if (!auth || typeof auth.ownerKeyHash !== 'string' || typeof auth.viewKeyHash !== 'string') {
      continue;
    }
    const room = initRoomState(entry.name, dir, auth);
    roomsById.set(entry.name, room);
    ownerHashToRoom.set(auth.ownerKeyHash, room);
    viewHashToRoom.set(auth.viewKeyHash, room);
  }

  function broadcastOverlayCount(room) {
    const msg = JSON.stringify({ type: 'overlay-count', count: room.overlays.size });
    for (const ws of room.controls) {
      if (ws.readyState === WebSocket.OPEN) ws.send(msg);
    }
  }

  function broadcastToOverlays(room, rawStr) {
    for (const ws of room.overlays) {
      if (ws.readyState === WebSocket.OPEN) ws.send(rawStr);
    }
  }

  function setRoomState(room, next) {
    room.cachedState = next;
    room.lastActiveAt = Date.now();
    fs.writeFileSync(room.stateFile, JSON.stringify(next));
    broadcastToOverlays(room, JSON.stringify({ type: 'state', state: next }));
  }

  function setRoomAppearance(room, next) {
    room.cachedAppearance = next;
    room.cachedPose = null;
    room.lastActiveAt = Date.now();
    fs.writeFileSync(room.appearanceFile, JSON.stringify(next));
    broadcastToOverlays(room, JSON.stringify({ type: 'appearance', appearance: next }));
  }

  function pruneInactiveRooms() {
    const cutoff = Date.now() - DEFAULT_ROOM_TTL_MS;
    for (const [id, room] of roomsById) {
      if (room.controls.size === 0 && room.overlays.size === 0 && room.lastActiveAt < cutoff) {
        roomsById.delete(id);
        if (room.ownerKeyHash) ownerHashToRoom.delete(room.ownerKeyHash);
        if (room.viewKeyHash) viewHashToRoom.delete(room.viewKeyHash);
        fs.rmSync(room.dir, { recursive: true, force: true });
      }
    }
  }

  function resolveKeyToken(token) {
    if (!token) return null;
    if (isValidOwnerKeyFormat(token)) {
      const hash = sha256Hex(token);
      const room = ownerHashToRoom.get(hash);
      if (room && constantTimeHashEquals(hash, room.ownerKeyHash)) {
        return { room, role: 'owner' };
      }
    }
    if (isValidViewKeyFormat(token)) {
      const hash = sha256Hex(token);
      const room = viewHashToRoom.get(hash);
      if (room && constantTimeHashEquals(hash, room.viewKeyHash)) {
        return { room, role: 'view' };
      }
    }
    return null;
  }

  function authenticateHttp(req, allowedRoles, ip) {
    const preBlock = rateLimiter.isLimited(`authfail:${ip}`, limits.authFailPerMin);
    if (preBlock.limited) {
      return { status: 429, error: 'Too many authentication failures', retryAfter: preBlock.retryAfterSec };
    }
    const token = extractBearerToken(req.headers.authorization);
    const resolved = resolveKeyToken(token);
    if (!resolved) {
      const rl = rateLimiter.consume(`authfail:${ip}`, limits.authFailPerMin, 60_000);
      if (!rl.allowed) {
        return { status: 429, error: 'Too many authentication failures', retryAfter: rl.retryAfterSec };
      }
      return { status: 401, error: 'Unauthorized: valid key required' };
    }
    if (!allowedRoles.includes(resolved.role)) {
      const rl = rateLimiter.consume(`authfail:${ip}`, limits.authFailPerMin, 60_000);
      if (!rl.allowed) {
        return { status: 429, error: 'Too many forbidden requests', retryAfter: rl.retryAfterSec };
      }
      return { status: 403, error: 'Forbidden: owner key required' };
    }
    resolved.room.lastActiveAt = Date.now();
    return { room: resolved.room, role: resolved.role };
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const pathname = reqUrl.pathname;
    const ip = getClientIp(req);
    const directLocal = isDirectLocalhostRequest(req, forceRequireKeys);
    const requireKeys = !directLocal;

    if (pathname === '/api/health') {
      if (requireKeys) {
        sendJson(res, 200, { ok: true, mode: 'room-server' });
      } else {
        sendJson(res, 200, { ok: true, mode: 'local-server', overlayCount: localRoom.overlays.size });
      }
      return;
    }

    if (requireKeys && requireHttps && !isSecureRequest(req)) {
      sendJson(res, 426, { error: 'HTTPS required' });
      return;
    }

    if (pathname === '/api/config' && req.method === 'GET') {
      sendJson(res, 200, {
        mode: requireKeys ? 'room' : 'localhost',
        requireKeys,
      });
      return;
    }

    // Room creation (available in keyed mode)
    if (pathname === '/api/rooms' && req.method === 'POST') {
      const rl = rateLimiter.consume(`create-room:${ip}`, limits.createRoomPerMin, 60_000);
      if (!rl.allowed) {
        sendJson(
          res,
          429,
          { error: 'Too many rooms created; try again shortly' },
          { 'Retry-After': String(rl.retryAfterSec) },
        );
        return;
      }

      if (roomsById.size >= maxRooms) {
        pruneInactiveRooms();
      }
      if (roomsById.size >= maxRooms) {
        sendJson(res, 503, { error: 'Room capacity reached' });
        return;
      }

      const roomId = generateRoomId();
      const ownerKey = generateOwnerKey();
      const viewKey = generateViewKey();
      const ownerKeyHash = sha256Hex(ownerKey);
      const viewKeyHash = sha256Hex(viewKey);
      const now = Date.now();

      const roomDir = path.join(roomsDir, roomId);
      fs.mkdirSync(roomDir, { recursive: true });
      fs.writeFileSync(
        path.join(roomDir, 'auth.json'),
        JSON.stringify({ ownerKeyHash, viewKeyHash, createdAt: now, updatedAt: now }),
      );

      const room = initRoomState(roomId, roomDir, {
        ownerKeyHash,
        viewKeyHash,
        createdAt: now,
        updatedAt: now,
      });
      roomsById.set(roomId, room);
      ownerHashToRoom.set(ownerKeyHash, room);
      viewHashToRoom.set(viewKeyHash, room);

      sendJson(res, 201, { ownerKey, viewKey });
      return;
    }

    // Enforce localhost-only access for keyless writes
    const isWrite = req.method !== 'GET' && req.method !== 'HEAD';
    if (!requireKeys && isWrite) {
      if (!isLocalhostOrigin(req.headers.origin, req.headers.host) || !isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: 'Forbidden: localhost origins only' });
        return;
      }
    }

    if (pathname === '/api/room/reset-view-key' && req.method === 'POST') {
      const auth = authenticateHttp(req, ['owner'], ip);
      if ('error' in auth) {
        sendJson(
          res,
          auth.status,
          { error: auth.error },
          auth.retryAfter ? { 'Retry-After': String(auth.retryAfter) } : {},
        );
        return;
      }
      const rl = rateLimiter.consume(`heavy:${ip}:${auth.room.roomId}`, limits.heavyWritePerMin, 60_000);
      if (!rl.allowed) {
        sendJson(
          res,
          429,
          { error: 'Rate limit exceeded' },
          { 'Retry-After': String(rl.retryAfterSec) },
        );
        return;
      }

      const newViewKey = generateViewKey();
      const newViewHash = sha256Hex(newViewKey);
      if (auth.room.viewKeyHash) viewHashToRoom.delete(auth.room.viewKeyHash);
      auth.room.viewKeyHash = newViewHash;
      viewHashToRoom.set(newViewHash, auth.room);
      fs.writeFileSync(
        auth.room.authFile,
        JSON.stringify({
          ownerKeyHash: auth.room.ownerKeyHash,
          viewKeyHash: newViewHash,
          createdAt: auth.room.createdAt,
          updatedAt: Date.now(),
        }),
      );

      for (const ws of [...auth.room.overlays]) {
        ws.close(4001, 'View key revoked');
      }
      auth.room.overlays.clear();
      broadcastOverlayCount(auth.room);

      sendJson(res, 200, { viewKey: newViewKey });
      return;
    }

    if (pathname === '/api/state' || pathname === '/api/appearance' || pathname === '/api/background') {
      let targetRoom = localRoom;
      if (requireKeys) {
        const allowed = isWrite ? ['owner'] : ['owner', 'view'];
        const auth = authenticateHttp(req, allowed, ip);
        if ('error' in auth) {
          sendJson(
            res,
            auth.status,
            { error: auth.error },
            auth.retryAfter ? { 'Retry-After': String(auth.retryAfter) } : {},
          );
          return;
        }
        targetRoom = auth.room;
      }

      if (pathname === '/api/state') {
        if (req.method === 'GET') {
          if (requireKeys) {
            const rl = rateLimiter.consume(`read:${ip}`, limits.readPerMin, 60_000);
            if (!rl.allowed) {
              sendJson(res, 429, { error: 'Rate limit exceeded' }, { 'Retry-After': String(rl.retryAfterSec) });
              return;
            }
          }
          sendJson(res, 200, { state: targetRoom.cachedState });
          return;
        }
        if (req.method === 'POST') {
          if (requireKeys) {
            const rl = rateLimiter.consume(`write:${ip}:${targetRoom.roomId}`, limits.writePerMin, 60_000);
            if (!rl.allowed) {
              sendJson(res, 429, { error: 'Rate limit exceeded' }, { 'Retry-After': String(rl.retryAfterSec) });
              return;
            }
          }
          try {
            const buf = await readBody(req, MAX_STATE_BYTES);
            const parsed = JSON.parse(buf.toString('utf8'));
            if (!isPlainObject(parsed)) {
              sendJson(res, 400, { error: 'Invalid state object' });
              return;
            }
            setRoomState(targetRoom, parsed);
            sendJson(res, 200, { ok: true });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad JSON' });
          }
          return;
        }
      }

      if (pathname === '/api/appearance') {
        if (req.method === 'GET') {
          if (requireKeys) {
            const rl = rateLimiter.consume(`read:${ip}`, limits.readPerMin, 60_000);
            if (!rl.allowed) {
              sendJson(res, 429, { error: 'Rate limit exceeded' }, { 'Retry-After': String(rl.retryAfterSec) });
              return;
            }
          }
          sendJson(res, 200, { appearance: targetRoom.cachedAppearance });
          return;
        }
        if (req.method === 'POST') {
          if (requireKeys) {
            const rl = rateLimiter.consume(`write:${ip}:${targetRoom.roomId}`, limits.writePerMin, 60_000);
            if (!rl.allowed) {
              sendJson(res, 429, { error: 'Rate limit exceeded' }, { 'Retry-After': String(rl.retryAfterSec) });
              return;
            }
          }
          try {
            const buf = await readBody(req, MAX_APPEARANCE_JSON_BYTES);
            const parsed = JSON.parse(buf.toString('utf8'));
            const check = validateAppearancePayload(parsed);
            if (!check.ok) {
              sendJson(res, 400, { error: check.error });
              return;
            }
            setRoomAppearance(targetRoom, parsed);
            sendJson(res, 200, { ok: true });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad JSON' });
          }
          return;
        }
      }

      if (pathname === '/api/background') {
        if (req.method === 'GET') {
          if (requireKeys) {
            const rl = rateLimiter.consume(`read:${ip}`, limits.readPerMin, 60_000);
            if (!rl.allowed) {
              sendJson(res, 429, { error: 'Rate limit exceeded' }, { 'Retry-After': String(rl.retryAfterSec) });
              return;
            }
          }
          if (!fs.existsSync(targetRoom.bgFile) || !fs.existsSync(targetRoom.bgMetaFile)) {
            sendJson(res, 404, { error: 'No stored background' });
            return;
          }
          const meta = JSON.parse(fs.readFileSync(targetRoom.bgMetaFile, 'utf8'));
          res.writeHead(200, {
            'Content-Type': meta.contentType || 'application/octet-stream',
            'X-Bg-Kind': meta.kind || 'image',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
          });
          fs.createReadStream(targetRoom.bgFile).pipe(res);
          return;
        }

        if (req.method === 'POST') {
          if (requireKeys) {
            const rl = rateLimiter.consume(`heavy:${ip}:${targetRoom.roomId}`, limits.heavyWritePerMin, 60_000);
            if (!rl.allowed) {
              sendJson(res, 429, { error: 'Rate limit exceeded' }, { 'Retry-After': String(rl.retryAfterSec) });
              return;
            }
          }
          try {
            const buf = await readBody(req, MAX_BACKGROUND_BYTES);
            if (requireKeys) {
              const bgCheck = validateBackgroundBytes(buf);
              if (!bgCheck.ok) {
                sendJson(res, 400, { error: bgCheck.error });
                return;
              }
            }
            const contentType = req.headers['content-type'] || 'application/octet-stream';
            const kindHeader = req.headers['x-bg-kind'];
            const kind = kindHeader === 'video' || String(contentType).startsWith('video/') ? 'video' : 'image';
            fs.writeFileSync(targetRoom.bgFile, buf);
            fs.writeFileSync(targetRoom.bgMetaFile, JSON.stringify({ contentType, kind }));
            targetRoom.bgVersion++;
            targetRoom.lastActiveAt = Date.now();
            broadcastToOverlays(
              targetRoom,
              JSON.stringify({ type: 'background-updated', version: targetRoom.bgVersion, kind }),
            );
            sendJson(res, 200, { ok: true, version: targetRoom.bgVersion, kind });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : 'Upload failed' });
          }
          return;
        }

        if (req.method === 'DELETE') {
          if (requireKeys) {
            const rl = rateLimiter.consume(`write:${ip}:${targetRoom.roomId}`, limits.writePerMin, 60_000);
            if (!rl.allowed) {
              sendJson(res, 429, { error: 'Rate limit exceeded' }, { 'Retry-After': String(rl.retryAfterSec) });
              return;
            }
          }
          if (fs.existsSync(targetRoom.bgFile)) fs.unlinkSync(targetRoom.bgFile);
          if (fs.existsSync(targetRoom.bgMetaFile)) fs.unlinkSync(targetRoom.bgMetaFile);
          targetRoom.bgVersion++;
          targetRoom.lastActiveAt = Date.now();
          broadcastToOverlays(
            targetRoom,
            JSON.stringify({ type: 'background-cleared', version: targetRoom.bgVersion }),
          );
          sendJson(res, 200, { ok: true });
          return;
        }
      }
    }

    // Serve built SPA static files & /overlay route
    const targetRel = pathname === '/' || pathname === '/overlay' ? 'index.html' : pathname.replace(/^\/+/, '');
    const resolved = path.resolve(distDir, targetRel);
    if (!resolved.startsWith(path.resolve(distDir))) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const fileToServe =
      fs.existsSync(resolved) && fs.statSync(resolved).isFile()
        ? resolved
        : path.join(distDir, 'index.html');

    if (!fs.existsSync(fileToServe)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Build not found. Run "npm run build" first.');
      return;
    }

    const ext = path.extname(fileToServe).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(fileToServe).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (reqUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    const directLocal = isDirectLocalhostRequest(req, forceRequireKeys);
    const requireKeys = !directLocal;
    const ip = getClientIp(req);

    if (requireKeys) {
      if (requireHttps && !isSecureRequest(req)) {
        socket.write('HTTP/1.1 426 Upgrade Required\r\n\r\n');
        socket.destroy();
        return;
      }
    } else {
      const origin = req.headers.origin;
      if (origin && !isLocalhostOrigin(origin, req.headers.host)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, {
        requireKeys,
        roleHint: reqUrl.searchParams.get('role'),
        ip,
      });
    });
  });

  wss.on('connection', (ws, _req, meta = { requireKeys: false, roleHint: 'overlay', ip: '127.0.0.1' }) => {
    let room = null;
    let role = null;
    let authTimer = null;
    const wsId = generateRoomId();

    const attachToRoom = (targetRoom, targetRole) => {
      if (targetRole === 'control') {
        if (targetRoom.controls.size >= maxControlsPerRoom) {
          ws.close(4029, 'Too many control connections');
          return false;
        }
        room = targetRoom;
        role = 'control';
        room.controls.add(ws);
        room.lastActiveAt = Date.now();
        if (meta.requireKeys) {
          ws.send(JSON.stringify({ type: 'auth-ok', role: 'control' }));
        }
        ws.send(JSON.stringify({ type: 'overlay-count', count: room.overlays.size }));
        return true;
      }

      if (targetRoom.overlays.size >= maxOverlaysPerRoom) {
        ws.close(4029, 'Too many overlay connections');
        return false;
      }
      room = targetRoom;
      role = 'overlay';
      room.overlays.add(ws);
      room.lastActiveAt = Date.now();
      if (meta.requireKeys) {
        ws.send(JSON.stringify({ type: 'auth-ok', role: 'overlay' }));
      }
      broadcastOverlayCount(room);
      if (room.cachedState) {
        ws.send(JSON.stringify({ type: 'state', state: room.cachedState }));
      }
      if (room.cachedAppearance) {
        ws.send(JSON.stringify({ type: 'appearance', appearance: room.cachedAppearance }));
      }
      if (room.cachedPose) {
        ws.send(room.cachedPose);
      }
      return true;
    };

    if (!meta.requireKeys) {
      const targetRole = meta.roleHint === 'control' ? 'control' : 'overlay';
      attachToRoom(localRoom, targetRole);
    } else {
      authTimer = setTimeout(() => {
        if (!room) ws.close(4001, 'Auth timeout');
      }, 5000);
    }

    ws.on('message', (data) => {
      const str = data.toString();

      if (!room) {
        // First message must be auth in keyed mode
        if (rateLimiter.isLimited(`authfail:${meta.ip}`, limits.authFailPerMin).limited) {
          ws.close(4029, 'Too many authentication failures');
          return;
        }
        try {
          const msg = JSON.parse(str);
          if (!isPlainObject(msg) || msg.type !== 'auth' || typeof msg.key !== 'string') {
            ws.close(4003, 'Forbidden');
            return;
          }
          const desiredRole = msg.role === 'control' ? 'control' : 'overlay';
          const resolved = resolveKeyToken(msg.key);
          const requiredRole = desiredRole === 'control' ? 'owner' : 'view';
          if (!resolved || resolved.role !== requiredRole) {
            rateLimiter.consume(`authfail:${meta.ip}`, limits.authFailPerMin, 60_000);
            ws.close(4003, 'Forbidden');
            return;
          }
          if (authTimer) {
            clearTimeout(authTimer);
            authTimer = null;
          }
          attachToRoom(resolved.room, desiredRole);
        } catch {
          ws.close(4003, 'Forbidden');
        }
        return;
      }

      if (role !== 'control') {
        if (meta.requireKeys) {
          ws.close(4003, 'Forbidden: read-only overlay');
        }
        return;
      }

      const wsRl = rateLimiter.consume(`ws:${wsId}`, limits.wsMsgPerSec, 1000);
      if (!wsRl.allowed) return;

      try {
        const msg = JSON.parse(str);
        if (!isPlainObject(msg)) return;
        if (msg.type === 'pose') {
          if (Buffer.byteLength(str, 'utf8') > MAX_POSE_BYTES) return;
          room.cachedPose = str;
          room.lastActiveAt = Date.now();
          broadcastToOverlays(room, str);
        } else if (msg.type === 'state' && isPlainObject(msg.state)) {
          setRoomState(room, msg.state);
        } else if (msg.type === 'appearance' && validateAppearancePayload(msg.appearance).ok) {
          setRoomAppearance(room, msg.appearance);
        }
      } catch {
        // Ignore malformed messages
      }
    });

    ws.on('close', () => {
      if (authTimer) {
        clearTimeout(authTimer);
        authTimer = null;
      }
      if (!room) return;
      if (role === 'control') {
        room.controls.delete(ws);
      } else if (role === 'overlay') {
        room.overlays.delete(ws);
        broadcastOverlayCount(room);
      }
    });
  });

  return {
    server,
    wss,
    start: () =>
      new Promise((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        for (const ws of [...localRoom.controls, ...localRoom.overlays]) ws.close();
        for (const room of roomsById.values()) {
          for (const ws of [...room.controls, ...room.overlays]) ws.close();
        }
        wss.close(() => {
          server.close(() => resolve());
        });
      }),
  };
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntry) {
  const port = Number(process.env.PORT || 8417);
  const obs = createObsServer({ port });
  obs.start().then((actualPort) => {
    const mode = process.env.DEPLOY_ROOMS === '1' || process.env.RAILWAY_ENVIRONMENT ? 'room-keys' : 'localhost';
    console.log(`MC VTuber OBS server running on port ${actualPort} (mode: ${mode})`);
    if (mode === 'localhost') {
      console.log(`OBS Browser Source URL:      http://localhost:${actualPort}/overlay`);
    }
  });
}
