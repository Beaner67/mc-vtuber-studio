export type BackgroundType = 'color' | 'green' | 'transparent' | 'image' | 'video';
export type BackgroundFit = 'cover' | 'contain' | 'stretch' | 'tile';

export interface BackgroundConfig {
  type: BackgroundType;
  color: string;
  greenColor: string;
  url: string;
  fit: BackgroundFit;
  blurPx: number;
  darken: number;
}

export const DEFAULT_BACKGROUND_CONFIG: BackgroundConfig = {
  type: 'color',
  color: '#131923',
  greenColor: '#00b140',
  url: '',
  fit: 'cover',
  blurPx: 0,
  darken: 0,
};

export class BackgroundController {
  private layerEl: HTMLElement;
  private imgEl: HTMLImageElement;
  private videoEl: HTMLVideoElement;
  private objectUrl: string | null = null;
  private activeMediaKind: 'none' | 'image' | 'video' = 'none';

  constructor(layerEl: HTMLElement) {
    this.layerEl = layerEl;
    this.imgEl = document.createElement('img');
    this.imgEl.className = 'bg-media';
    this.imgEl.alt = '';
    this.imgEl.hidden = true;

    this.videoEl = document.createElement('video');
    this.videoEl.className = 'bg-media';
    this.videoEl.autoplay = true;
    this.videoEl.loop = true;
    this.videoEl.muted = true;
    this.videoEl.playsInline = true;
    this.videoEl.hidden = true;

    this.layerEl.append(this.imgEl, this.videoEl);
  }

  private clearObjectUrl(): void {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }

  private clearMedia(): void {
    this.imgEl.hidden = true;
    this.imgEl.removeAttribute('src');
    this.videoEl.pause();
    this.videoEl.hidden = true;
    this.videoEl.removeAttribute('src');
    this.videoEl.load();
    this.layerEl.style.backgroundImage = '';
    this.layerEl.style.backgroundRepeat = '';
    this.layerEl.style.backgroundSize = '';
    this.activeMediaKind = 'none';
    this.clearObjectUrl();
  }

  setFile(file: File): 'image' | 'video' {
    this.clearMedia();
    const url = URL.createObjectURL(file);
    this.objectUrl = url;
    const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov|ogg)$/i.test(file.name);
    if (isVideo) {
      this.activeMediaKind = 'video';
      this.videoEl.src = url;
      this.videoEl.hidden = false;
      void this.videoEl.play().catch(() => {});
      return 'video';
    }
    this.activeMediaKind = 'image';
    this.imgEl.src = url;
    this.imgEl.hidden = false;
    return 'image';
  }

  setMediaUrl(url: string, kind: 'image' | 'video'): void {
    this.clearMedia();
    if (!url.trim()) return;
    this.activeMediaKind = kind;
    if (kind === 'video') {
      this.videoEl.src = url.trim();
      this.videoEl.hidden = false;
      void this.videoEl.play().catch(() => {});
    } else {
      this.imgEl.src = url.trim();
      this.imgEl.hidden = false;
    }
  }

  applyConfig(cfg: BackgroundConfig): void {
    document.documentElement.classList.toggle('transparent-bg', cfg.type === 'transparent');

    if (cfg.type === 'transparent') {
      this.layerEl.style.backgroundColor = 'transparent';
      this.imgEl.hidden = true;
      this.videoEl.hidden = true;
      this.layerEl.style.backgroundImage = '';
      return;
    }

    if (cfg.type === 'green') {
      this.layerEl.style.backgroundColor = cfg.greenColor;
      this.imgEl.hidden = true;
      this.videoEl.hidden = true;
      this.layerEl.style.backgroundImage = '';
      return;
    }

    if (cfg.type === 'color') {
      this.layerEl.style.backgroundColor = cfg.color;
      this.imgEl.hidden = true;
      this.videoEl.hidden = true;
      this.layerEl.style.backgroundImage = '';
      return;
    }

    this.layerEl.style.backgroundColor = cfg.color;
    const filterCss = `blur(${cfg.blurPx}px) brightness(${Math.max(0.05, 1 - cfg.darken)})`;
    const objectFit = cfg.fit === 'stretch' ? 'fill' : cfg.fit === 'tile' ? 'none' : cfg.fit;

    if (cfg.type === 'image') {
      this.videoEl.hidden = true;
      if (this.activeMediaKind !== 'image' && cfg.url.trim()) {
        this.setMediaUrl(cfg.url, 'image');
      }
      const src = this.imgEl.getAttribute('src');
      if (cfg.fit === 'tile' && src) {
        this.imgEl.hidden = true;
        this.layerEl.style.backgroundImage = `url("${src}")`;
        this.layerEl.style.backgroundRepeat = 'repeat';
        this.layerEl.style.backgroundSize = 'auto';
        this.layerEl.style.filter = filterCss;
      } else {
        this.layerEl.style.backgroundImage = '';
        this.layerEl.style.filter = '';
        this.imgEl.hidden = !src;
        this.imgEl.style.objectFit = objectFit;
        this.imgEl.style.filter = filterCss;
      }
      return;
    }

    // video
    this.imgEl.hidden = true;
    this.layerEl.style.backgroundImage = '';
    this.layerEl.style.filter = '';
    if (this.activeMediaKind !== 'video' && cfg.url.trim()) {
      this.setMediaUrl(cfg.url, 'video');
    }
    this.videoEl.hidden = !this.videoEl.getAttribute('src');
    this.videoEl.style.objectFit = objectFit;
    this.videoEl.style.filter = filterCss;
  }

  dispose(): void {
    this.clearMedia();
  }
}
