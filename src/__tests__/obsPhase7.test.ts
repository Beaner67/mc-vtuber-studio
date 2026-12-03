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
});
