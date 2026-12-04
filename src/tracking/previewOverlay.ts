import { OneEuroFilter, type PreviewOverlayMode, type PreviewSize } from './math';
import type { HandDetectionInput } from './poseMath';
import type { ConnectionPair, FaceConnectionSets } from './tracking.worker';

const DEFAULT_HAND_CONNECTIONS: ConnectionPair[] = [
  { start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 4 },
  { start: 0, end: 5 }, { start: 5, end: 6 }, { start: 6, end: 7 }, { start: 7, end: 8 },
  { start: 5, end: 9 }, { start: 9, end: 10 }, { start: 10, end: 11 }, { start: 11, end: 12 },
  { start: 9, end: 13 }, { start: 13, end: 14 }, { start: 14, end: 15 }, { start: 15, end: 16 },
  { start: 13, end: 17 }, { start: 0, end: 17 }, { start: 17, end: 18 }, { start: 18, end: 19 }, { start: 19, end: 20 },
];

export class PreviewOverlay {
  private wrap: HTMLElement;
  private video: HTMLVideoElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private connections: FaceConnectionSets | null = null;
  private handConnections: ConnectionPair[] | null = null;
  private landmarkFilters: { x: OneEuroFilter; y: OneEuroFilter }[] = [];
  private smoothedLandmarks: { x: number; y: number }[] = [];
  private lastTimestampMs = 0;
  private filterReady = false;

  constructor(wrap: HTMLElement, video: HTMLVideoElement, canvas: HTMLCanvasElement) {
    this.wrap = wrap;
    this.video = video;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  setConnections(connections: FaceConnectionSets): void {
    this.connections = connections;
  }

  setHandConnections(connections: ConnectionPair[]): void {
    this.handConnections = connections;
  }

  resetLandmarkFilters(): void {
    if (!this.filterReady && this.lastTimestampMs === 0) return;
    for (let i = 0; i < this.landmarkFilters.length; i++) {
      this.landmarkFilters[i].x.reset(0);
      this.landmarkFilters[i].y.reset(0);
    }
    this.lastTimestampMs = 0;
    this.filterReady = false;
  }

  private smoothLandmarks(
    landmarks: { x: number; y: number }[],
    timestampMs?: number,
  ): { x: number; y: number }[] {
    const ts = timestampMs && timestampMs > 0 ? timestampMs : performance.now();
    const dtSec =
      this.lastTimestampMs > 0 && ts > this.lastTimestampMs
        ? Math.max(1e-3, Math.min(0.1, (ts - this.lastTimestampMs) / 1000))
        : 1 / 30;
    this.lastTimestampMs = ts;

    while (this.landmarkFilters.length < landmarks.length) {
      this.landmarkFilters.push({
        x: new OneEuroFilter(3.5, 6.0),
        y: new OneEuroFilter(3.5, 6.0),
      });
      this.smoothedLandmarks.push({ x: 0, y: 0 });
    }

    const firstAfterReset = !this.filterReady;
    for (let i = 0; i < landmarks.length; i++) {
      const pt = landmarks[i];
      const f = this.landmarkFilters[i];
      if (firstAfterReset) {
        f.x.reset(pt.x);
        f.y.reset(pt.y);
      }
      this.smoothedLandmarks[i].x = f.x.filter(pt.x, dtSec);
      this.smoothedLandmarks[i].y = f.y.filter(pt.y, dtSec);
    }
    this.filterReady = true;
    this.smoothedLandmarks.length = landmarks.length;
    return this.smoothedLandmarks;
  }

  setState(active: boolean, size: PreviewSize, mirror: boolean): void {
    this.wrap.hidden = !active || size === 'hidden';
    this.wrap.dataset.size = size;
    this.wrap.classList.toggle('mirrored', mirror);
    if (!active) this.resetLandmarkFilters();
  }

  draw(
    landmarks: { x: number; y: number }[] | undefined,
    mode: PreviewOverlayMode,
    poseLandmarks?: { x: number; y: number; visibility?: number }[],
    timestampMs?: number,
    handDetections?: HandDetectionInput[],
  ): void {
    const w = this.video.videoWidth || 320;
    const h = this.video.videoHeight || 240;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    if (!landmarks || landmarks.length === 0) {
      this.resetLandmarkFilters();
    }

    this.ctx.clearRect(0, 0, w, h);
    if (mode === 'off') {
      this.resetLandmarkFilters();
      return;
    }

    if (poseLandmarks && poseLandmarks.length >= 17) {
      const armPairs: [number, number][] = [
        [11, 12],
        [11, 13],
        [13, 15],
        [12, 14],
        [14, 16],
      ];
      this.ctx.strokeStyle = '#fbbf24';
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      for (const [ia, ib] of armPairs) {
        const a = poseLandmarks[ia];
        const b = poseLandmarks[ib];
        if (!a || !b || (a.visibility ?? 1) < 0.3 || (b.visibility ?? 1) < 0.3) continue;
        this.ctx.moveTo(a.x * w, a.y * h);
        this.ctx.lineTo(b.x * w, b.y * h);
      }
      this.ctx.stroke();
    }

    if (handDetections && handDetections.length > 0) {
      const conns = this.handConnections ?? DEFAULT_HAND_CONNECTIONS;
      for (const hand of handDetections) {
        const pts = hand.landmarks;
        if (!pts || pts.length < 21) continue;
        const lineColor = hand.handedness === 'Left' ? '#38bdf8' : '#f472b6';
        this.drawConnections(pts, conns, w, h, lineColor, 1.5);
        this.ctx.fillStyle = '#f8fafc';
        for (let i = 0; i < pts.length; i++) {
          const pt = pts[i];
          const size = i === 0 || i % 4 === 0 ? 4 : 3;
          const half = size * 0.5;
          this.ctx.fillRect(pt.x * w - half, pt.y * h - half, size, size);
        }
      }
    }

    if (!landmarks || landmarks.length === 0) return;

    const displayLandmarks = this.smoothLandmarks(landmarks, timestampMs);

    if (mode === 'points' || !this.connections) {
      this.ctx.fillStyle = '#2dd4bf';
      for (let i = 0; i < displayLandmarks.length; i++) {
        const pt = displayLandmarks[i];
        this.ctx.fillRect(pt.x * w - 1, pt.y * h - 1, 2, 2);
      }
      return;
    }

    if (mode === 'mesh') {
      this.drawConnections(displayLandmarks, this.connections.tesselation, w, h, 'rgba(45, 212, 191, 0.32)', 0.75);
      this.drawConnections(displayLandmarks, this.connections.oval, w, h, '#2dd4bf', 1.3);
      return;
    }

    // outline
    this.drawConnections(displayLandmarks, this.connections.oval, w, h, '#2dd4bf', 1.6);
    this.drawConnections(displayLandmarks, this.connections.leftEye, w, h, '#38bdf8', 1.4);
    this.drawConnections(displayLandmarks, this.connections.rightEye, w, h, '#38bdf8', 1.4);
    this.drawConnections(displayLandmarks, this.connections.leftBrow, w, h, '#94a3b8', 1.2);
    this.drawConnections(displayLandmarks, this.connections.rightBrow, w, h, '#94a3b8', 1.2);
    this.drawConnections(displayLandmarks, this.connections.lips, w, h, '#f472b6', 1.3);
  }

  private drawConnections(
    landmarks: { x: number; y: number }[],
    conns: ConnectionPair[],
    w: number,
    h: number,
    color: string,
    lineWidth: number,
  ): void {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = lineWidth;
    this.ctx.beginPath();
    for (let i = 0; i < conns.length; i++) {
      const a = landmarks[conns[i].start];
      const b = landmarks[conns[i].end];
      if (!a || !b) continue;
      this.ctx.moveTo(a.x * w, a.y * h);
      this.ctx.lineTo(b.x * w, b.y * h);
    }
    this.ctx.stroke();
  }
}
