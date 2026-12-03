import type { SavedAppState } from '../storage/settingsStore';
import type { ProcessedFacePose } from '../tracking/math';
import type { FaceGrid } from '../faces/faceModel';

export interface SerializedArmPose {
  leftUpperQuat: [number, number, number, number];
  leftForeQuat: [number, number, number, number];
  rightUpperQuat: [number, number, number, number];
  rightForeQuat: [number, number, number, number];
  idleBreathY: number;
  idleBreathPitch: number;
  talkBobY: number;
  talkBobPitch: number;
  leftTracked: boolean;
  rightTracked: boolean;
}

export interface ObsPoseMessage {
  type: 'pose';
  face: ProcessedFacePose;
  arms: SerializedArmPose;
  faceGrid: FaceGrid;
  showFaceOverlay: boolean;
  camPos?: [number, number, number];
  camTarget?: [number, number, number];
}

export interface ObsCallbacks {
  onOverlayCount?: (count: number) => void;
  onRemoteState?: (state: SavedAppState) => void;
  onRemotePose?: (msg: ObsPoseMessage) => void;
  onBackgroundUpdated?: (version: number, kind: 'image' | 'video') => void;
  onBackgroundCleared?: () => void;
}

export class ObsClient {
  private ws: WebSocket | null = null;
  private role: 'control' | 'overlay';
  private callbacks: ObsCallbacks;
  private closed = false;
  private reconnectTimer = 0;

  constructor(role: 'control' | 'overlay', callbacks: ObsCallbacks) {
    this.role = role;
    this.callbacks = callbacks;
  }

  static async probeServer(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 1200);
      const res = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
      window.clearTimeout(timer);
      if (!res.ok) return false;
      const ct = res.headers.get('content-type') ?? '';
      if (!ct.includes('application/json')) return false;
      const data = (await res.json()) as { ok?: boolean };
      return Boolean(data?.ok);
    } catch {
      return false;
    }
  }

  connect(): void {
    this.closed = false;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws?role=${this.role}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(String(e.data));
        if (msg.type === 'overlay-count' && typeof msg.count === 'number') {
          this.callbacks.onOverlayCount?.(msg.count);
        } else if (msg.type === 'state' && msg.state) {
          this.callbacks.onRemoteState?.(msg.state as SavedAppState);
        } else if (msg.type === 'pose') {
          this.callbacks.onRemotePose?.(msg as ObsPoseMessage);
        } else if (msg.type === 'background-updated') {
          this.callbacks.onBackgroundUpdated?.(msg.version, msg.kind);
        } else if (msg.type === 'background-cleared') {
          this.callbacks.onBackgroundCleared?.();
        }
      } catch {
        // Ignore malformed WS message
      }
    };

    ws.onclose = () => {
      this.ws = null;
      if (!this.closed) {
        this.reconnectTimer = window.setTimeout(() => this.connect(), 1500);
      }
    };
  }

  sendPose(msg: ObsPoseMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  async pushState(state: SavedAppState): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'state', state }));
    }
    try {
      await fetch('/api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state),
      });
    } catch {
      // Ignore if server offline
    }
  }

  async pushBackgroundFile(file: File, kind: 'image' | 'video'): Promise<void> {
    try {
      await fetch('/api/background', {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Bg-Kind': kind,
        },
        body: file,
      });
    } catch {
      // Ignore
    }
  }

  async clearServerBackground(): Promise<void> {
    try {
      await fetch('/api/background', { method: 'DELETE' });
    } catch {
      // Ignore
    }
  }

  static async fetchServerState(): Promise<SavedAppState | null> {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (!res.ok) return null;
      const data = (await res.json()) as { state?: SavedAppState | null };
      return data.state ?? null;
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.closed = true;
    window.clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
  }
}
