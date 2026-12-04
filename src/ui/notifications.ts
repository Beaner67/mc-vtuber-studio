import type { FaceExpressionState } from '../tracking/mouth';
import type { PerfSample } from '../perf/performance';

export class UiOverlay {
  private statusEl = document.getElementById('status-pill') as HTMLElement;
  private mouthMeterEl = document.getElementById('mouth-meter') as HTMLElement;
  private mouthStateEl = document.getElementById('mouth-state-label') as HTMLElement;
  private mouthSourceEl = document.getElementById('mouth-source-label') as HTMLElement;
  private mouthFillEl = document.getElementById('mouth-meter-fill') as HTMLElement;
  private mouthTalkMark = document.getElementById('mouth-mark-talk') as HTMLElement;
  private mouthLoudMark = document.getElementById('mouth-mark-loud') as HTMLElement;
  private perfEl = document.getElementById('perf-readout') as HTMLElement;
  private webcamBtnEl = document.getElementById('webcam-toggle-btn') as HTMLButtonElement;
  private webcamLabelEl = document.getElementById('webcam-toggle-label') as HTMLElement;
  private previewEl = document.getElementById('preview-wrap') as HTMLElement;
  private toastEl = document.getElementById('toast') as HTMLElement;
  private dropEl = document.getElementById('drop-overlay') as HTMLElement;
  private toastTimer = 0;
  private previewShouldShow = false;
  private perfShouldShow = true;
  private uiHidden = false;

  setStatus(text: string): void {
    this.statusEl.textContent = text;
  }

  updateMouthMeter(
    level: number,
    talkingThreshold: number,
    loudThreshold: number,
    displayState: FaceExpressionState,
    sourceLabel: string,
  ): void {
    this.mouthStateEl.textContent = displayState === 'closed' ? 'eyes closed' : displayState;
    this.mouthSourceEl.textContent = sourceLabel;
    this.mouthFillEl.style.width = `${Math.round(Math.max(0, Math.min(1, level)) * 100)}%`;
    this.mouthFillEl.dataset.state = displayState;
    this.mouthTalkMark.style.left = `${Math.round(talkingThreshold * 100)}%`;
    this.mouthLoudMark.style.left = `${Math.round(Math.max(talkingThreshold + 0.05, loudThreshold) * 100)}%`;
  }

  setPerfVisible(visible: boolean): void {
    this.perfShouldShow = visible;
    this.perfEl.hidden = this.uiHidden || !this.perfShouldShow;
  }

  updatePerfReadout(sample: PerfSample, trackingActive: boolean, handTrackingActive = false): void {
    if (trackingActive) {
      const handStr = handTrackingActive
        ? ` • hand ${sample.handMs.toFixed(1)} (-${sample.fpsCost} FPS)`
        : '';
      this.perfEl.textContent = `${sample.fps} FPS • ${sample.frameMs.toFixed(1)}ms (face ${sample.faceMs.toFixed(1)} • pose ${sample.poseMs.toFixed(1)}${handStr} • gpu ${sample.renderMs.toFixed(1)})`;
    } else {
      this.perfEl.textContent = `${sample.fps} FPS • ${sample.frameMs.toFixed(1)}ms (render ${sample.renderMs.toFixed(1)})`;
    }
  }

  setPreviewVisible(visible: boolean): void {
    this.previewShouldShow = visible;
    this.previewEl.hidden = this.uiHidden || !this.previewShouldShow;
  }

  showToast(message: string, isError = false): void {
    window.clearTimeout(this.toastTimer);
    this.toastEl.textContent = message;
    this.toastEl.dataset.kind = isError ? 'error' : 'info';
    this.toastEl.hidden = false;
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.hidden = true;
    }, 3200);
  }

  hideToast(): void {
    window.clearTimeout(this.toastTimer);
    this.toastEl.hidden = true;
  }

  setDropVisible(visible: boolean): void {
    this.dropEl.hidden = !visible;
  }

  onWebcamToggleClick(handler: () => void): void {
    this.webcamBtnEl.addEventListener('click', handler);
  }

  setWebcamState(state: 'off' | 'starting' | 'on'): void {
    this.webcamBtnEl.disabled = state === 'starting';
    this.webcamBtnEl.dataset.active = state === 'on' ? 'true' : 'false';
    this.webcamLabelEl.textContent =
      state === 'starting' ? 'Starting...' : state === 'on' ? 'Stop Webcam (W)' : 'Start Webcam (W)';
  }

  setUiHidden(hidden: boolean): void {
    this.uiHidden = hidden;
    this.statusEl.hidden = hidden;
    this.mouthMeterEl.hidden = hidden;
    this.perfEl.hidden = hidden || !this.perfShouldShow;
    this.webcamBtnEl.hidden = hidden;
    this.previewEl.hidden = hidden || !this.previewShouldShow;
  }
}
