export interface CameraDeviceOption {
  deviceId: string;
  label: string;
}

export async function listVideoDevices(): Promise<CameraDeviceOption[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'videoinput')
    .map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label || `Camera ${idx + 1}`,
    }));
}

export interface WebcamCallbacks {
  onStatus: (status: string) => void;
  onReconnected?: () => void;
  onError: (msg: string) => void;
}

export class WebcamManager {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement;
  private desiredDeviceId = '';
  private active = false;
  private reconnectTimer = 0;
  private callbacks: WebcamCallbacks;

  constructor(video: HTMLVideoElement, callbacks: WebcamCallbacks) {
    this.video = video;
    this.callbacks = callbacks;
  }

  isActive(): boolean {
    return this.active;
  }

  async start(deviceId = ''): Promise<void> {
    this.desiredDeviceId = deviceId;
    this.active = true;
    window.clearTimeout(this.reconnectTimer);
    await this.openStream(deviceId);
  }

  private async openStream(deviceId: string): Promise<void> {
    this.stopStreamOnly();

    const videoConstraint: MediaTrackConstraints = {
      width: { ideal: 640 },
      height: { ideal: 480 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' }),
    };

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
    } catch (err) {
      // If an exact deviceId vanished, fall back to default camera once
      if (deviceId) {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
          audio: false,
        });
      } else {
        throw err;
      }
    }

    if (!this.active) {
      for (const t of stream.getTracks()) t.stop();
      return;
    }

    this.stream = stream;
    this.video.srcObject = stream;
    await this.video.play();

    const track = stream.getVideoTracks()[0];
    if (track) {
      track.addEventListener('ended', () => {
        if (!this.active) return;
        this.callbacks.onStatus('Camera dropped — reconnecting...');
        this.scheduleReconnect();
      });
    }
  }

  private scheduleReconnect(): void {
    window.clearTimeout(this.reconnectTimer);
    if (!this.active) return;

    this.reconnectTimer = window.setTimeout(async () => {
      if (!this.active) return;
      try {
        await this.openStream(this.desiredDeviceId);
        this.callbacks.onReconnected?.();
      } catch {
        this.scheduleReconnect();
      }
    }, 1500);
  }

  async switchCamera(deviceId: string): Promise<void> {
    this.desiredDeviceId = deviceId;
    if (this.active) {
      await this.openStream(deviceId);
    }
  }

  private stopStreamOnly(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.video.srcObject = null;
  }

  stop(): void {
    this.active = false;
    window.clearTimeout(this.reconnectTimer);
    this.stopStreamOnly();
  }
}
