import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createObsServer } from '../../server/index.mjs';

function makeMinimalPng(width: number, height: number): Buffer {
  // Minimal valid PNG header + IHDR chunk (sufficient for header & dimension validation)
  const buf = Buffer.alloc(29);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  return buf;
}

describe('Task 3: Private Room Keys, Validation, Rate Limits & Isolation', () => {
  it('stays keyless on direct localhost and requires keys + HTTPS behind a proxy/tunnel', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcvtuber-proxy-mode-'));
    const distDir = path.join(tmpDir, 'dist');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');

    const obs = createObsServer({ port: 0, distDir, dataDir });
    const port = await obs.start();

    try {
      // Direct localhost stays keyless
      const localCfg = await fetch(`http://127.0.0.1:${port}/api/config`);
      expect(localCfg.status).toBe(200);
      expect(await localCfg.json()).toEqual({ mode: 'localhost', requireKeys: false });

      const localState = await fetch(`http://127.0.0.1:${port}/api/state`);
      expect(localState.status).toBe(200);

      // Behind proxy/tunnel over plain HTTP -> fails closed (426 HTTPS required)
      const insecureProxy = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: {
          'X-Forwarded-For': '203.0.113.10',
          'X-Forwarded-Proto': 'http',
          Host: 'demo.ngrok-free.app',
        },
      });
      expect(insecureProxy.status).toBe(426);

      // Behind proxy/tunnel over HTTPS -> requires keys
      const proxyCfg = await fetch(`http://127.0.0.1:${port}/api/config`, {
        headers: {
          'X-Forwarded-For': '203.0.113.10',
          'X-Forwarded-Proto': 'https',
          Host: 'demo.ngrok-free.app',
        },
      });
      expect(proxyCfg.status).toBe(200);
      expect(await proxyCfg.json()).toEqual({ mode: 'room', requireKeys: true });

      const unauthed = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: {
          'X-Forwarded-For': '203.0.113.10',
          'X-Forwarded-Proto': 'https',
          Host: 'demo.ngrok-free.app',
        },
      });
      expect(unauthed.status).toBe(401);
    } finally {
      await obs.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('isolates rooms, enforces owner vs read-only view permissions, stores only hashes, and kicks old links on reset', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcvtuber-rooms-'));
    const distDir = path.join(tmpDir, 'dist');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');

    const realSkinB64 = fs
      .readFileSync(path.resolve(__dirname, '../assets/default-skin.png'))
      .toString('base64');
    const mkFace = (hex: string) => Array.from({ length: 64 }, () => hex);

    const obs = createObsServer({
      port: 0,
      distDir,
      dataDir,
      requireKeys: true,
      requireHttps: true,
      maxOverlaysPerRoom: 2,
    });
    const port = await obs.start();
    const httpsHeaders = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '198.51.100.5' };

    try {
      // Create Room A & Room B
      const rA = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST', headers: httpsHeaders });
      expect(rA.status).toBe(201);
      const roomA = (await rA.json()) as { ownerKey: string; viewKey: string };
      expect(roomA.viewKey).toMatch(/^[0-9a-f]{32}$/);
      expect(roomA.ownerKey.length).toBeGreaterThanOrEqual(32);

      const rB = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST', headers: httpsHeaders });
      expect(rB.status).toBe(201);
      const roomB = (await rB.json()) as { ownerKey: string; viewKey: string };

      // Verify only hashes are persisted on disk (never raw keys)
      const roomDirs = fs.readdirSync(path.join(dataDir, 'rooms'));
      expect(roomDirs.length).toBe(2);
      for (const dirName of roomDirs) {
        const authRaw = fs.readFileSync(path.join(dataDir, 'rooms', dirName, 'auth.json'), 'utf8');
        expect(authRaw).not.toContain(roomA.ownerKey);
        expect(authRaw).not.toContain(roomA.viewKey);
        expect(authRaw).not.toContain(roomB.ownerKey);
        expect(authRaw).not.toContain(roomB.viewKey);
      }

      // Owner A writes state, appearance, and background
      const postStateA = await fetch(`http://127.0.0.1:${port}/api/state`, {
        method: 'POST',
        headers: { ...httpsHeaders, 'Content-Type': 'application/json', Authorization: `Bearer ${roomA.ownerKey}` },
        body: JSON.stringify({ model: { voxelSize: 0.75 } }),
      });
      expect(postStateA.status).toBe(200);

      const postAppA = await fetch(`http://127.0.0.1:${port}/api/appearance`, {
        method: 'POST',
        headers: { ...httpsHeaders, 'Content-Type': 'application/json', Authorization: `Bearer ${roomA.ownerKey}` },
        body: JSON.stringify({
          skinDataUrl: `data:image/png;base64,${realSkinB64}`,
          skinKind: 'custom',
          skinLabel: 'RoomASkin',
          armMode: 'slim',
          detectedSlim: true,
          faces: {
            normal: mkFace('#123456'),
            closed: mkFace('#123456'),
            talking: mkFace('#123456'),
            loud: mkFace('#123456'),
          },
          facesCustomized: true,
          updatedAt: 100,
        }),
      });
      expect(postAppA.status).toBe(200);

      // View key A can read Room A, Room B cannot see Room A's data
      const viewGetStateA = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { ...httpsHeaders, Authorization: `Bearer ${roomA.viewKey}` },
      });
      expect(viewGetStateA.status).toBe(200);
      expect(((await viewGetStateA.json()) as any).state.model.voxelSize).toBe(0.75);

      const viewGetStateB = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { ...httpsHeaders, Authorization: `Bearer ${roomB.viewKey}` },
      });
      expect(viewGetStateB.status).toBe(200);
      expect(((await viewGetStateB.json()) as any).state).toBeNull();

      // View key is strictly read-only on HTTP writes & reset
      const viewWrite = await fetch(`http://127.0.0.1:${port}/api/state`, {
        method: 'POST',
        headers: { ...httpsHeaders, 'Content-Type': 'application/json', Authorization: `Bearer ${roomA.viewKey}` },
        body: JSON.stringify({ hacked: true }),
      });
      expect(viewWrite.status).toBe(403);

      const viewReset = await fetch(`http://127.0.0.1:${port}/api/room/reset-view-key`, {
        method: 'POST',
        headers: { ...httpsHeaders, Authorization: `Bearer ${roomA.viewKey}` },
      });
      expect(viewReset.status).toBe(403);

      // WebSocket auth via first message + read-only overlay check
      const overlayWs1 = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: httpsHeaders });
      await new Promise((r) => overlayWs1.once('open', r));
      const authed1 = new Promise<void>((resolve) => {
        overlayWs1.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === 'appearance' && m.appearance.skinLabel === 'RoomASkin') resolve();
        });
      });
      overlayWs1.send(JSON.stringify({ type: 'auth', role: 'overlay', key: roomA.viewKey }));
      await authed1;

      // Control WS using viewKey must be rejected (4003)
      const badControlWs = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: httpsHeaders });
      await new Promise((r) => badControlWs.once('open', r));
      const badCloseCode = new Promise<number>((resolve) => {
        badControlWs.once('close', (code) => resolve(code));
      });
      badControlWs.send(JSON.stringify({ type: 'auth', role: 'control', key: roomA.viewKey }));
      expect(await badCloseCode).toBe(4003);

      // Reset link -> immediately disconnects overlayWs1 with 4001 and invalidates old viewKey
      const kickedPromise = new Promise<number>((resolve) => {
        overlayWs1.once('close', (code) => resolve(code));
      });
      const resetRes = await fetch(`http://127.0.0.1:${port}/api/room/reset-view-key`, {
        method: 'POST',
        headers: { ...httpsHeaders, Authorization: `Bearer ${roomA.ownerKey}` },
      });
      expect(resetRes.status).toBe(200);
      const { viewKey: nextViewKey } = (await resetRes.json()) as { viewKey: string };
      expect(nextViewKey).toMatch(/^[0-9a-f]{32}$/);
      expect(nextViewKey).not.toBe(roomA.viewKey);
      expect(await kickedPromise).toBe(4001);

      // Old view key no longer works on HTTP or WS
      const oldViewGet = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { ...httpsHeaders, Authorization: `Bearer ${roomA.viewKey}` },
      });
      expect(oldViewGet.status).toBe(401);

      // New view key works immediately
      const newViewGet = await fetch(`http://127.0.0.1:${port}/api/appearance`, {
        headers: { ...httpsHeaders, Authorization: `Bearer ${nextViewKey}` },
      });
      expect(newViewGet.status).toBe(200);
      expect(((await newViewGet.json()) as any).appearance.skinLabel).toBe('RoomASkin');

      // Per-room overlay connection cap (maxOverlaysPerRoom: 2)
      const ov1 = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: httpsHeaders });
      const ov2 = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: httpsHeaders });
      await Promise.all([
        new Promise((r) => ov1.once('open', r)),
        new Promise((r) => ov2.once('open', r)),
      ]);
      const waitAuthOk = (ws: WebSocket) =>
        new Promise<void>((resolve) => {
          ws.on('message', (d) => {
            if (JSON.parse(d.toString()).type === 'auth-ok') resolve();
          });
        });
      ov1.send(JSON.stringify({ type: 'auth', role: 'overlay', key: nextViewKey }));
      ov2.send(JSON.stringify({ type: 'auth', role: 'overlay', key: nextViewKey }));
      await Promise.all([waitAuthOk(ov1), waitAuthOk(ov2)]);

      const ov3 = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: httpsHeaders });
      await new Promise((r) => ov3.once('open', r));
      const ov3Close = new Promise<number>((resolve) => ov3.once('close', (c) => resolve(c)));
      ov3.send(JSON.stringify({ type: 'auth', role: 'overlay', key: nextViewKey }));
      expect(await ov3Close).toBe(4029);

      // Read-only overlay WS sending mutation message gets disconnected (4003)
      const ov1MutateClose = new Promise<number>((resolve) => ov1.once('close', (c) => resolve(c)));
      ov1.send(JSON.stringify({ type: 'pose', face: { headYaw: 1 } }));
      expect(await ov1MutateClose).toBe(4003);

      ov2.close();
    } finally {
      await obs.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates skin PNGs, background files, room capacity, and rate limits', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcvtuber-limits-'));
    const distDir = path.join(tmpDir, 'dist');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');

    const obs = createObsServer({
      port: 0,
      distDir,
      dataDir,
      requireKeys: true,
      requireHttps: true,
      maxRooms: 2,
      rateLimits: {
        createRoomPerMin: 2,
        authFailPerMin: 3,
        writePerMin: 10,
      },
    });
    const port = await obs.start();
    const ip1 = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '198.51.100.1' };
    const ip2 = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '198.51.100.2' };

    try {
      const r1 = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST', headers: ip1 });
      const r2 = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST', headers: ip1 });
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);

      // Room creation rate limit on ip1
      const r3Rate = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST', headers: ip1 });
      expect(r3Rate.status).toBe(429);

      // Room capacity cap across different IPs (maxRooms = 2)
      const rCap = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST', headers: ip2 });
      expect(rCap.status).toBe(503);

      const { ownerKey } = (await r1.json()) as { ownerKey: string };

      // Reject bad skin PNG dimensions (e.g. 63x64)
      const badDimPng = makeMinimalPng(63, 64).toString('base64');
      const badDimRes = await fetch(`http://127.0.0.1:${port}/api/appearance`, {
        method: 'POST',
        headers: { ...ip1, 'Content-Type': 'application/json', Authorization: `Bearer ${ownerKey}` },
        body: JSON.stringify({
          skinKind: 'custom',
          skinDataUrl: `data:image/png;base64,${badDimPng}`,
        }),
      });
      expect(badDimRes.status).toBe(400);

      // Reject non-PNG disguised as skin
      const fakePng = Buffer.from('<svg></svg>').toString('base64');
      const fakePngRes = await fetch(`http://127.0.0.1:${port}/api/appearance`, {
        method: 'POST',
        headers: { ...ip1, 'Content-Type': 'application/json', Authorization: `Bearer ${ownerKey}` },
        body: JSON.stringify({
          skinKind: 'custom',
          skinDataUrl: `data:image/png;base64,${fakePng}`,
        }),
      });
      expect(fakePngRes.status).toBe(400);

      // Reject invalid background file bytes
      const badBg = await fetch(`http://127.0.0.1:${port}/api/background`, {
        method: 'POST',
        headers: { ...ip1, 'Content-Type': 'image/png', Authorization: `Bearer ${ownerKey}` },
        body: '<html>not an image</html>',
      });
      expect(badBg.status).toBe(400);

      // Accept valid PNG background
      const goodBg = await fetch(`http://127.0.0.1:${port}/api/background`, {
        method: 'POST',
        headers: { ...ip1, 'Content-Type': 'image/png', Authorization: `Bearer ${ownerKey}` },
        body: new Uint8Array(makeMinimalPng(64, 64)),
      });
      expect(goodBg.status).toBe(200);

      // Auth failure rate limit on ip2 (authFailPerMin = 3)
      for (let i = 0; i < 3; i++) {
        const failRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
          headers: { ...ip2, Authorization: 'Bearer 00000000000000000000000000000000' },
        });
        expect(failRes.status).toBe(401);
      }
      const blockedRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { ...ip2, Authorization: 'Bearer 00000000000000000000000000000000' },
      });
      expect(blockedRes.status).toBe(429);
    } finally {
      await obs.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
