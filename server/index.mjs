import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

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

export function isLocalhostOrigin(origin, hostHeader) {
  if (origin) {
    try {
      const u = new URL(origin);
      return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    } catch {
      return false;
    }
  }
  if (!hostHeader) return false;
  const hostOnly = hostHeader.split(':')[0]?.toLowerCase() ?? '';
  return hostOnly === 'localhost' || hostOnly === '127.0.0.1' || hostOnly === '[::1]' || hostHeader.startsWith('[::1]');
}

export function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createObsServer(options = {}) {
  const port = options.port ?? 8417;
  const distDir = options.distDir ?? path.join(ROOT_DIR, 'dist');
  const dataDir = options.dataDir ?? path.join(__dirname, 'data');

  fs.mkdirSync(dataDir, { recursive: true });
  const stateFile = path.join(dataDir, 'state.json');
  const bgFile = path.join(dataDir, 'background.bin');
  const bgMetaFile = path.join(dataDir, 'background-meta.json');

  let cachedState = null;
  if (fs.existsSync(stateFile)) {
    try {
      cachedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    } catch {
      cachedState = null;
    }
  }

  let cachedPose = null;
  let bgVersion = 1;

  const controls = new Set();
  const overlays = new Set();

  function broadcastOverlayCount() {
    const msg = JSON.stringify({ type: 'overlay-count', count: overlays.size });
    for (const ws of controls) {
      if (ws.readyState === WebSocket.OPEN) ws.send(msg);
    }
  }

  function broadcastToOverlays(rawStr) {
    for (const ws of overlays) {
      if (ws.readyState === WebSocket.OPEN) ws.send(rawStr);
    }
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const pathname = reqUrl.pathname;

    // Enforce localhost-only access for API writes
    const isWrite = req.method !== 'GET' && req.method !== 'HEAD';
    if (isWrite) {
      const origin = req.headers.origin;
      const host = req.headers.host;
      if (!isLocalhostOrigin(origin, host) || !isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Forbidden: localhost origins only' }));
        return;
      }
    }

    if (pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, mode: 'local-server', overlayCount: overlays.size }));
      return;
    }

    if (pathname === '/api/state') {
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ state: cachedState }));
        return;
      }
      if (req.method === 'POST') {
        try {
          const buf = await readBody(req, 4 * 1024 * 1024);
          const parsed = JSON.parse(buf.toString('utf8'));
          cachedState = parsed;
          fs.writeFileSync(stateFile, JSON.stringify(parsed));
          broadcastToOverlays(JSON.stringify({ type: 'state', state: parsed }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Bad JSON' }));
        }
        return;
      }
    }

    if (pathname === '/api/background') {
      if (req.method === 'GET') {
        if (!fs.existsSync(bgFile) || !fs.existsSync(bgMetaFile)) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'No stored background' }));
          return;
        }
        const meta = JSON.parse(fs.readFileSync(bgMetaFile, 'utf8'));
        res.writeHead(200, {
          'Content-Type': meta.contentType || 'application/octet-stream',
          'X-Bg-Kind': meta.kind || 'image',
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(bgFile).pipe(res);
        return;
      }

      if (req.method === 'POST') {
        try {
          const buf = await readBody(req, 50 * 1024 * 1024);
          const contentType = req.headers['content-type'] || 'application/octet-stream';
          const kindHeader = req.headers['x-bg-kind'];
          const kind = kindHeader === 'video' || String(contentType).startsWith('video/') ? 'video' : 'image';
          fs.writeFileSync(bgFile, buf);
          fs.writeFileSync(bgMetaFile, JSON.stringify({ contentType, kind }));
          bgVersion++;
          broadcastToOverlays(JSON.stringify({ type: 'background-updated', version: bgVersion, kind }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, version: bgVersion, kind }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Upload failed' }));
        }
        return;
      }

      if (req.method === 'DELETE') {
        if (fs.existsSync(bgFile)) fs.unlinkSync(bgFile);
        if (fs.existsSync(bgMetaFile)) fs.unlinkSync(bgMetaFile);
        bgVersion++;
        broadcastToOverlays(JSON.stringify({ type: 'background-cleared', version: bgVersion }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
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

    const fileToServe = fs.existsSync(resolved) && fs.statSync(resolved).isFile()
      ? resolved
      : path.join(distDir, 'index.html');

    if (!fs.existsSync(fileToServe)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Build not found. Run "npm run build" first.');
      return;
    }

    const ext = path.extname(fileToServe).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(fileToServe).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (reqUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }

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

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const role = reqUrl.searchParams.get('role') === 'control' ? 'control' : 'overlay';

    if (role === 'control') {
      controls.add(ws);
      ws.send(JSON.stringify({ type: 'overlay-count', count: overlays.size }));
    } else {
      overlays.add(ws);
      broadcastOverlayCount();
      if (cachedState) {
        ws.send(JSON.stringify({ type: 'state', state: cachedState }));
      }
      if (cachedPose) {
        ws.send(cachedPose);
      }
    }

    ws.on('message', (data) => {
      if (role !== 'control') return;
      const str = data.toString();
      try {
        const msg = JSON.parse(str);
        if (msg.type === 'pose') {
          cachedPose = str;
          broadcastToOverlays(str);
        } else if (msg.type === 'state' && msg.state) {
          cachedState = msg.state;
          fs.writeFileSync(stateFile, JSON.stringify(msg.state));
          broadcastToOverlays(str);
        }
      } catch {
        // Ignore malformed messages
      }
    });

    ws.on('close', () => {
      if (role === 'control') {
        controls.delete(ws);
      } else {
        overlays.delete(ws);
        broadcastOverlayCount();
      }
    });
  });

  return {
    server,
    wss,
    start: () =>
      new Promise((resolve) => {
        server.listen(port, '127.0.0.1', () => {
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        for (const ws of [...controls, ...overlays]) ws.close();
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
    console.log(`MC VTuber OBS server running at http://localhost:${actualPort}`);
    console.log(`OBS Browser Source URL:      http://localhost:${actualPort}/overlay`);
  });
}
