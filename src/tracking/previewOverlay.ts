import { FaceLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { PreviewOverlayMode, PreviewSize } from './math';

interface Connection {
  start: number;
  end: number;
}

export class PreviewOverlay {
  private wrap: HTMLElement;
  private video: HTMLVideoElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  constructor(wrap: HTMLElement, video: HTMLVideoElement, canvas: HTMLCanvasElement) {
    this.wrap = wrap;
    this.video = video;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  setState(active: boolean, size: PreviewSize, mirror: boolean): void {
    this.wrap.hidden = !active || size === 'hidden';
    this.wrap.dataset.size = size;
    this.wrap.classList.toggle('mirrored', mirror);
  }

  draw(
    landmarks: NormalizedLandmark[] | undefined,
    mode: PreviewOverlayMode,
    poseLandmarks?: { x: number; y: number; visibility?: number }[],
  ): void {
    const w = this.video.videoWidth || 320;
    const h = this.video.videoHeight || 240;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    this.ctx.clearRect(0, 0, w, h);
    if (mode === 'off') return;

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

    if (!landmarks || landmarks.length === 0) return;

    if (mode === 'points') {
      this.ctx.fillStyle = '#2dd4bf';
      for (let i = 0; i < landmarks.length; i++) {
        const pt = landmarks[i];
        this.ctx.fillRect(pt.x * w - 1, pt.y * h - 1, 2, 2);
      }
      return;
    }

    if (mode === 'mesh') {
      this.drawConnections(landmarks, FaceLandmarker.FACE_LANDMARKS_TESSELATION, w, h, 'rgba(45, 212, 191, 0.32)', 0.75);
      this.drawConnections(landmarks, FaceLandmarker.FACE_LANDMARKS_CONTOURS, w, h, '#2dd4bf', 1.3);
      return;
    }

    // outline
    this.drawConnections(landmarks, FaceLandmarker.FACE_LANDMARKS_FACE_OVAL, w, h, '#2dd4bf', 1.6);
    this.drawConnections(landmarks, FaceLandmarker.FACE_LANDMARKS_LEFT_EYE, w, h, '#38bdf8', 1.4);
    this.drawConnections(landmarks, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE, w, h, '#38bdf8', 1.4);
    this.drawConnections(landmarks, FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW, w, h, '#94a3b8', 1.2);
    this.drawConnections(landmarks, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW, w, h, '#94a3b8', 1.2);
    this.drawConnections(landmarks, FaceLandmarker.FACE_LANDMARKS_LIPS, w, h, '#f472b6', 1.3);
  }

  private drawConnections(
    landmarks: NormalizedLandmark[],
    conns: Connection[],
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
