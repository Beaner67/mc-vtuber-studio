# MC VTuber Studio

Browser-based 3D VTuber studio for Minecraft skins and custom `.vrm` avatars. Face, arm, and optional hand tracking run locally in a Web Worker using MediaPipe Tasks Vision, with a lightweight Node HTTP + WebSocket server for OBS Browser Source (`/overlay`).

## Features

- **Minecraft & VRM Avatars:** Supports `64x64`, legacy `64x32`, and HD Minecraft skins (auto, classic 4px, or slim 3px arms; 3D or flat outer layers), Minecraft username skin lookup, and `.vrm` models via `@pixiv/three-vrm`.
- **Local Tracking (Web Worker):**
  - Face orientation, lean, blink detection, and jaw open via MediaPipe `FaceLandmarker`.
  - Upper-body arm tracking via `PoseLandmarker` (`lite` / `full`) with smooth idle fallback.
  - Optional `HandLandmarker` (`numHands: 2`, off by default under **Arms & Pose > Hand Tracking**) for wrist position/rotation, elbow estimation when occluded, and VRM finger bones, with hand landmarks and FPS cost shown in the preview/readout.
- **Mouth Lip Sync & 8x8 Face Editor:** Driven by microphone volume, face jaw open, or both, with a 4-state (`Normal`, `Eyes Closed`, `Talking`, `Loud`) pixel editor.
- **Scene & Persistence:** Solid colour, green screen, transparent, image, or video backgrounds; configurable lights and shadows; camera presets; `localStorage`/`IndexedDB` auto-save; JSON settings export/import.
- **OBS Browser Source Relay:** Syncs skin, arm type, painted faces, background media, lighting, camera, and live pose to `/overlay`.

## Requirements

- **Node.js** `>= 22`
- Modern browser with WebGL (and webcam/mic access for live tracking)

## Quick Start

```bash
npm install
npm run dev
```

`npm run dev` starts both:
- Vite dev server at `http://localhost:5173`
- OBS relay server at `http://localhost:8417`

### Production Build & Scripts

```bash
npm run build   # Type-checks (tsc --noEmit) and builds dist/
npm start       # Runs server/index.mjs serving dist/, /api/*, and /ws
npm test        # Runs Vitest suite
```

On Windows, `start.bat` installs dependencies if missing, builds `dist/` if missing, opens `http://localhost:8417/`, and starts `node server/index.mjs`.

## Controls & Shortcuts

- **`W`**: Start or stop webcam tracking
- **`C`**: Calibrate neutral head pose
- **`H`**: Toggle HUD and settings panel visibility
- **Drag and drop** onto the viewport: Minecraft skin `.png`, `.vrm` model, image/video background, or exported `.json` settings

## OBS Overlay Setup

### Localhost (keyless)
Direct localhost access (`localhost`, `127.0.0.1`, `[::1]` without proxy/tunnel headers) runs keyless:
1. Open the **OBS Overlay** folder in the right-hand settings panel.
2. Copy the `/overlay` URL and add it as an OBS Browser Source.

### Behind a Proxy, Tunnel, or Hosted Deployment (keyed rooms)
Whenever requests arrive through a proxy/tunnel (`X-Forwarded-*`, `Forwarded`, `Via`, `CF-Connecting-IP`, non-localhost `Host`) or with `DEPLOY_ROOMS=1`, HTTPS/WSS and room keys are enforced automatically:
1. Open **OBS Overlay** and click **Create OBS link**.
2. The server generates an isolated room with a 256-bit `ownerKey` (stored in your browser's `localStorage`) and a read-only 16-byte (32-hex) `viewKey`.
3. Use **Copy OBS link** (`https://<host>/overlay#key=<viewKey>`) in OBS Browser Source.
4. Use **Reset link** at any time to issue a new `viewKey` and immediately disconnect anyone using the old link.
5. Use **Copy owner backup link** (`https://<host>/#owner=<ownerKey>`) to move control to another browser (`#owner=` is stripped from the address bar on load).

## Deploying on Railway

Because live pose relay and rooms use stateful WebSockets and disk persistence (`auth.json`, `state.json`, `appearance.json`, `background.bin`), host the server on a persistent Node platform such as **Railway** (pure static hosts like GitHub Pages or default Vercel functions cannot keep shared in-memory rooms and local disk across instances; Vercel can host the frontend alone in standalone local mode without `/overlay`).

1. Create a Railway service connected to this repository.
2. Attach a persistent **Volume** mounted at `/data`.
3. Set environment variables:
   - `DEPLOY_ROOMS=1`
   - `DATA_DIR=/data`
4. Use Railway defaults from `package.json`:
   - Build command: `npm run build`
   - Start command: `npm start`

### Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8417` | HTTP/WebSocket listen port |
| `HOST` | `127.0.0.1` local, `0.0.0.0` deployed | Bind address |
| `DATA_DIR` | `server/data` | Directory for persisted state, appearances, backgrounds, and rooms |
| `DEPLOY_ROOMS` | unset | Set to `1` to force keyed room mode and `0.0.0.0` binding |
| `REQUIRE_KEYS` | unset | Set to `1` to require room keys even on localhost |
| `MAX_ROOMS` | `500` | Maximum concurrent persisted rooms |

## Privacy & Security

- **Media stays local:** Webcam frames and microphone audio never leave the browser. Only numeric head/arm pose data, mouth/blink state, and 8x8 face colours are sent over `/ws`.
- **Key storage:** Only `SHA-256` hashes of `ownerKey` and `viewKey` are persisted on disk (`timingSafeEqual` verification). Keys sit in URL fragments (`#key=...`, `#owner=...`), `Authorization: Bearer` headers, and the first WebSocket `auth` message, and are never logged.
- **Server guards:** Validates skin PNG headers and dimensions (`64..1024`, multiple of 64, `1:1` or `2:1`), background file signatures, payload size caps, per-room connection limits, and per-IP/room rate limits.

## Project Structure

```text
server/
  index.mjs          HTTP static + API + WebSocket relay server
  security.mjs       Key generation/hashing, PNG/media validation, proxy checks, rate limiter
src/
  main.ts            Application entry, render loop, OBS client/overlay sync
  faces/             8x8 face model and pixel editor modal
  model/             Minecraft voxel avatar and VRM model adapters
  obs/               WebSocket/HTTP client for control and /overlay
  perf/              FPS and tracking cost monitor
  scene/             Camera presets, lighting, shadows, and background controller
  skin/              PNG skin loader, dimension validation, slim detection, username fetch
  storage/           localStorage settings and IndexedDB background media persistence
  tracking/          Web Worker MediaPipe face/pose/hand trackers, kinematics, preview overlay
  ui/                lil-gui settings panel and HUD overlays
  __tests__/         Vitest unit and server integration tests
```
