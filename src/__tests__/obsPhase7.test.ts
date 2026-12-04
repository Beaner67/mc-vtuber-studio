import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createObsServer, isLocalhostOrigin, isLoopbackAddress } from '../../server/index.mjs';

describe('Phase 7: OBS Local Server & Security', () => {
  it('allows only localhost/loopback origins and rejects external origins', () => {
    expect(isLocalhostOrigin('http://localhost:8417', 'localhost:8417')).toBe(true);
    expect(isLocalhostOrigin('http://127.0.0.1:5173', '127.0.0.1:5173')).toBe(true);
    expect(isLocalhostOrigin('http://[::1]:8417', '[::1]:8417')).toBe(true);
    expect(isLocalhostOrigin('https://evil.com', 'localhost:8417')).toBe(false);
    expect(isLocalhostOrigin('http://localhost.evil.com', 'localhost:8417')).toBe(false);
    expect(isLocalhostOrigin(undefined, 'evil.com')).toBe(false);

    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('192.168.1.50')).toBe(false);
  });

  it('stores state/background, rejects non-localhost writes, and broadcasts live poses over WS', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcvtuber-obs-'));
    const distDir = path.join(tmpDir, 'dist');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');

    const obs = createObsServer({ port: 0, distDir, dataDir });
    const port = await obs.start();

    try {
      // Health & /overlay route
      const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ ok: true, mode: 'local-server', overlayCount: 0 });

      const overlayRes = await fetch(`http://127.0.0.1:${port}/overlay`);
      expect(overlayRes.status).toBe(200);
      expect(await overlayRes.text()).toContain('OK');

      // Reject external Origin write
      const forbiddenRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' },
        body: JSON.stringify({ hack: true }),
      });
      expect(forbiddenRes.status).toBe(403);

      // Accept localhost write
      const stateRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}` },
        body: JSON.stringify({ model: { voxelSize: 0.9 } }),
      });
      expect(stateRes.status).toBe(200);

      // Store & retrieve background binary
      const bgPost = await fetch(`http://127.0.0.1:${port}/api/background`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Bg-Kind': 'image',
          Origin: `http://localhost:${port}`,
        },
        body: Buffer.from([1, 2, 3, 4]),
      });
      expect(bgPost.status).toBe(200);
      const bgGet = await fetch(`http://127.0.0.1:${port}/api/background`);
      expect(bgGet.status).toBe(200);
      expect(Buffer.from(await bgGet.arrayBuffer())).toEqual(Buffer.from([1, 2, 3, 4]));

      // Reject non-localhost WebSocket upgrade
      await expect(
        new Promise((resolve, reject) => {
          const badWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=overlay`, {
            headers: { Origin: 'https://attacker.example' },
          });
          badWs.on('open', () => resolve('opened'));
          badWs.on('error', (err) => reject(err));
        }),
      ).rejects.toThrow();

      // Connect control & overlay WS, verify overlay count and live pose broadcast
      const controlWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=control`, {
        headers: { Origin: `http://localhost:${port}` },
      });
      await new Promise((r) => controlWs.once('open', r));

      const overlayCountPromise = new Promise<number>((resolve) => {
        controlWs.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === 'overlay-count' && m.count === 1) resolve(m.count);
        });
      });

      const overlayWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=overlay`, {
        headers: { Origin: `http://localhost:${port}` },
      });

      const overlayReceivedState = new Promise<any>((resolve) => {
        overlayWs.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === 'state') resolve(m.state);
        });
      });

      const overlayReceivedPose = new Promise<any>((resolve) => {
        overlayWs.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === 'pose') resolve(m);
        });
      });

      await new Promise((r) => overlayWs.once('open', r));
      expect(await overlayCountPromise).toBe(1);
      expect(await overlayReceivedState).toEqual({ model: { voxelSize: 0.9 } });

      controlWs.send(JSON.stringify({ type: 'pose', face: { headYaw: 0.33 } }));
      expect((await overlayReceivedPose).face.headYaw).toBe(0.33);

      controlWs.close();
      overlayWs.close();
    } finally {
      await obs.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists skin, arm type, and painted faces across overlay reconnects and server restarts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcvtuber-obs-restart-'));
    const distDir = path.join(tmpDir, 'dist');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');

    const mkFace = (hex: string) => Array.from({ length: 64 }, () => hex);
    const realSkinB64 = fs
      .readFileSync(path.resolve(__dirname, '../assets/default-skin.png'))
      .toString('base64');
    const appearance1 = {
      skinDataUrl: `data:image/png;base64,${realSkinB64}`,
      skinKind: 'custom',
      skinLabel: 'Notch',
      armMode: 'slim',
      detectedSlim: true,
      faces: {
        normal: mkFace('#112233'),
        closed: mkFace('#223344'),
        talking: mkFace('#334455'),
        loud: mkFace('#445566'),
      },
      facesCustomized: true,
      updatedAt: 1000,
    };

    const obs1 = createObsServer({ port: 0, distDir, dataDir });
    const port1 = await obs1.start();

    try {
      // Connect overlay while open
      const overlay1 = new WebSocket(`ws://127.0.0.1:${port1}/ws?role=overlay`, {
        headers: { Origin: `http://localhost:${port1}` },
      });
      await new Promise((r) => overlay1.once('open', r));

      const livePush = new Promise<any>((resolve) => {
        overlay1.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === 'appearance') resolve(m.appearance);
        });
      });

      // Push skin + armMode + painted faces while OBS overlay is open
      const postRes = await fetch(`http://127.0.0.1:${port1}/api/appearance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port1}` },
        body: JSON.stringify(appearance1),
      });
      expect(postRes.status).toBe(200);
      expect(await livePush).toEqual(appearance1);

      // Update painted faces + armMode -> overlay receives immediate update
      const appearance2 = {
        ...appearance1,
        armMode: 'classic',
        faces: { ...appearance1.faces, normal: mkFace('#abcdef') },
        updatedAt: 2000,
      };
      const livePush2 = new Promise<any>((resolve) => {
        overlay1.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === 'appearance' && m.appearance.updatedAt === 2000) resolve(m.appearance);
        });
      });
      const postRes2 = await fetch(`http://127.0.0.1:${port1}/api/appearance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port1}` },
        body: JSON.stringify(appearance2),
      });
      expect(postRes2.status).toBe(200);
      expect(await livePush2).toEqual(appearance2);

      // Simulate overlay reconnect before server restart
      overlay1.close();
      const overlayReconnected = new WebSocket(`ws://127.0.0.1:${port1}/ws?role=overlay`, {
        headers: { Origin: `http://localhost:${port1}` },
      });
      const onReconnectMsg = new Promise<any>((resolve) => {
        overlayReconnected.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === 'appearance') resolve(m.appearance);
        });
      });
      expect(await onReconnectMsg).toEqual(appearance2);
      overlayReconnected.close();
    } finally {
      await obs1.close();
    }

    // Restart server against same dataDir and reconnect OBS overlay (with no control open)
    const obs2 = createObsServer({ port: 0, distDir, dataDir });
    const port2 = await obs2.start();
    try {
      const httpRes = await fetch(`http://127.0.0.1:${port2}/api/appearance`);
      expect(httpRes.status).toBe(200);
      const httpJson = (await httpRes.json()) as { appearance: any };
      expect(httpJson.appearance.skinLabel).toBe('Notch');
      expect(httpJson.appearance.armMode).toBe('classic');
      expect(httpJson.appearance.faces.normal[0]).toBe('#abcdef');

      const overlayAfterRestart = new WebSocket(`ws://127.0.0.1:${port2}/ws?role=overlay`, {
        headers: { Origin: `http://localhost:${port2}` },
      });
      const restartMsg = new Promise<any>((resolve) => {
        overlayAfterRestart.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === 'appearance') resolve(m.appearance);
        });
      });
      const received = await restartMsg;
      expect(received.skinLabel).toBe('Notch');
      expect(received.skinDataUrl).toBe(appearance1.skinDataUrl);
      expect(received.armMode).toBe('classic');
      expect(received.faces.normal[0]).toBe('#abcdef');
      overlayAfterRestart.close();
    } finally {
      await obs2.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
