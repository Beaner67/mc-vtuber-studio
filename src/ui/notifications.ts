export class UiOverlay {
  private statusEl = document.getElementById('status-pill') as HTMLElement;
  private previewEl = document.getElementById('preview-wrap') as HTMLElement;
  private toastEl = document.getElementById('toast') as HTMLElement;
  private dropEl = document.getElementById('drop-overlay') as HTMLElement;
  private toastTimer = 0;
  private previewShouldShow = false;
  private uiHidden = false;

  setStatus(text: string): void {
    this.statusEl.textContent = text;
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

  setUiHidden(hidden: boolean): void {
    this.uiHidden = hidden;
    this.statusEl.hidden = hidden;
    this.previewEl.hidden = hidden || !this.previewShouldShow;
  }
}
