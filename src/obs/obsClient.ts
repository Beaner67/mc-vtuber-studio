import type { ArmMode } from '../model/MinecraftModel';
import type { SavedAppState } from '../storage/settingsStore';
import type { ProcessedFacePose } from '../tracking/math';
import type { FaceGrid, FaceSet } from '../faces/faceModel';

export type ObsSkinKind = 'default' | 'placeholder' | 'custom';

export interface ObsAppearancePayload {
  skinDataUrl: string | null;
  skinKind: ObsSkinKind;
  skinLabel: string;
  armMode: ArmMode;
  detectedSlim: boolean;
  faces: FaceSet;
  facesCustomized: boolean;
  updatedAt: number;
}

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

export interface ServerConfig {
  mode: 'localhost' | 'room';
  requireKeys: boolean;
}

export interface RoomKeysResponse {
  ownerKey: string;
  viewKey: string;
}

export interface ObsClientAuth {
  key?: string;
  requireKeys?: boolean;
}

export interface ObsCallbacks {
  onOpen?: (isReconnect: boolean) => void;
  onAuthRejected?: (code: number, reason: string) => void;
  onOverlayCount?: (count: number) => void;
  onRemoteState?: (state: SavedAppState) => void;
  onRemoteAppearance?: (appearance: ObsAppearancePayload) => void;
  onRemotePose?: (msg: ObsPoseMessage) => void;
  onBackgroundUpdated?: (version: number, kind: 'image' | 'video') => void;
  onBackgroundCleared?: () => void;
}

export class ObsClient {
  private ws: WebSocket | null = null;
  private role: 'control' | 'overlay';
  private callbacks: ObsCallbacks;
  private authKey: string | undefined;
  private requireKeys: boolean;
  private authed = true;
  private closed = false;
  private hasOpened = false;
  private reconnectTimer = 0;
  private appearanceInFlight: Promise<void> | null = null;
  private pendingAppearance: ObsAppearancePayload | null = null;

  constructor(role: 'control' | 'overlay', callbacks: ObsCallbacks, auth?: ObsClientAuth) {
    this.role = role;
    this.callbacks = callbacks;
    this.authKey = auth?.key;
    this.requireKeys = Boolean(auth?.requireKeys);
    this.authed = !this.requireKeys;
  }

  private authHeaders(): Record<string, string> {
    return this.authKey ? { Authorization: `Bearer ${this.authKey}` } : {};
  }

  static async fetchConfig(): Promise<ServerConfig | null> {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 1500);
      const res = await fetch('/api/config', { signal: controller.signal, cache: 'no-store' });
      window.clearTimeout(timer);
      if (!res.ok) return null;
      const ct = res.headers.get('content-type') ?? '';
      if (!ct.includes('application/json')) return null;
      const data = (await res.json()) as Partial<ServerConfig>;
      if (data.mode !== 'localhost' && data.mode !== 'room') return null;
      return { mode: data.mode, requireKeys: Boolean(data.requireKeys) };
    } catch {
      return null;
    }
  }

  static async createRoom(): Promise<RoomKeysResponse> {
    const res = await fetch('/api/rooms', { method: 'POST', cache: 'no-store' });
    const data = (await res.json().catch(() => ({}))) as Partial<RoomKeysResponse> & { error?: string };
    if (!res.ok || !data.ownerKey || !data.viewKey) {
      throw new Error(data.error || `Failed to create OBS room (${res.status})`);
    }
    return { ownerKey: data.ownerKey, viewKey: data.viewKey };
  }

  static async resetViewKey(ownerKey: string): Promise<{ viewKey: string }> {
    const res = await fetch('/api/room/reset-view-key', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerKey}` },
      cache: 'no-store',
    });
    const data = (await res.json().catch(() => ({}))) as { viewKey?: string; error?: string };
    if (!res.ok || !data.viewKey) {
      throw new Error(data.error || `Failed to reset OBS link (${res.status})`);
    }
    return { viewKey: data.viewKey };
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
    this.authed = !this.requireKeys;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = this.requireKeys
      ? `${proto}//${window.location.host}/ws`
      : `${proto}//${window.location.host}/ws?role=${this.role}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.requireKeys) {
        ws.send(JSON.stringify({ type: 'auth', role: this.role, key: this.authKey ?? '' }));
        return;
      }
      const isReconnect = this.hasOpened;
      this.hasOpened = true;
      this.callbacks.onOpen?.(isReconnect);
    };

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(String(e.data));
        if (msg.type === 'auth-ok') {
          this.authed = true;
          const isReconnect = this.hasOpened;
          this.hasOpened = true;
          this.callbacks.onOpen?.(isReconnect);
        } else if (msg.type === 'overlay-count' && typeof msg.count === 'number') {
          this.callbacks.onOverlayCount?.(msg.count);
        } else if (msg.type === 'state' && msg.state) {
          this.callbacks.onRemoteState?.(msg.state as SavedAppState);
        } else if (msg.type === 'appearance' && msg.appearance) {
          this.callbacks.onRemoteAppearance?.(msg.appearance as ObsAppearancePayload);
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

    ws.onclose = (ev) => {
      this.ws = null;
      this.authed = !this.requireKeys;
      if (ev.code === 4001 || ev.code === 4003 || ev.code === 4029) {
        this.closed = true;
        this.callbacks.onAuthRejected?.(ev.code, ev.reason || 'Unauthorized');
        return;
      }
      if (!this.closed) {
        this.reconnectTimer = window.setTimeout(() => this.connect(), 1500);
      }
    };
  }

  sendPose(msg: ObsPoseMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authed) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  async pushState(state: SavedAppState): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authed) {
      this.ws.send(JSON.stringify({ type: 'state', state }));
    }
    try {
      const res = await fetch('/api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.authHeaders() },
        body: JSON.stringify(state),
      });
      if (res.status === 401 || res.status === 403) {
        this.callbacks.onAuthRejected?.(res.status, 'Unauthorized');
      }
    } catch {
      // Ignore if server offline
    }
  }

  async pushAppearance(appearance: ObsAppearancePayload): Promise<void> {
    this.pendingAppearance = appearance;
    if (this.appearanceInFlight) {
      return this.appearanceInFlight;
    }
    this.appearanceInFlight = (async () => {
      try {
        while (this.pendingAppearance) {
          const next = this.pendingAppearance;
          this.pendingAppearance = null;
          try {
            const res = await fetch('/api/appearance', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...this.authHeaders() },
              body: JSON.stringify(next),
            });
            if (res.status === 401 || res.status === 403) {
              this.callbacks.onAuthRejected?.(res.status, 'Unauthorized');
            }
          } catch {
            // Ignore if server offline
          }
        }
      } finally {
        this.appearanceInFlight = null;
      }
    })();
    return this.appearanceInFlight;
  }

  async pushBackgroundFile(file: File, kind: 'image' | 'video'): Promise<void> {
    try {
      const res = await fetch('/api/background', {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Bg-Kind': kind,
          ...this.authHeaders(),
        },
        body: file,
      });
      if (res.status === 401 || res.status === 403) {
        this.callbacks.onAuthRejected?.(res.status, 'Unauthorized');
      }
    } catch {
      // Ignore
    }
  }

  async clearServerBackground(): Promise<void> {
    try {
      const res = await fetch('/api/background', {
        method: 'DELETE',
        headers: { ...this.authHeaders() },
      });
      if (res.status === 401 || res.status === 403) {
        this.callbacks.onAuthRejected?.(res.status, 'Unauthorized');
      }
    } catch {
      // Ignore
    }
  }

  static async fetchServerState(authKey?: string): Promise<SavedAppState | null> {
    try {
      const res = await fetch('/api/state', {
        cache: 'no-store',
        headers: authKey ? { Authorization: `Bearer ${authKey}` } : {},
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { state?: SavedAppState | null };
      return data.state ?? null;
    } catch {
      return null;
    }
  }

  static async fetchServerAppearance(authKey?: string): Promise<ObsAppearancePayload | null> {
    try {
      const res = await fetch('/api/appearance', {
        cache: 'no-store',
        headers: authKey ? { Authorization: `Bearer ${authKey}` } : {},
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { appearance?: ObsAppearancePayload | null };
      return data.appearance ?? null;
    } catch {
      return null;
    }
  }

  static async fetchServerBackground(
    authKey?: string,
  ): Promise<{ file: File; kind: 'image' | 'video' } | null> {
    try {
      const res = await fetch('/api/background', {
        cache: 'no-store',
        headers: authKey ? { Authorization: `Bearer ${authKey}` } : {},
      });
      if (!res.ok) return null;
      const kind = res.headers.get('x-bg-kind') === 'video' ? 'video' : 'image';
      const ct = res.headers.get('content-type') || (kind === 'video' ? 'video/mp4' : 'image/png');
      const blob = await res.blob();
      return { file: new File([blob], 'background', { type: ct }), kind };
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
