export class UiOverlay {
  private statusEl = document.getElementById('status-pill') as HTMLElement;
  private toastEl = document.getElementById('toast') as HTMLElement;
  private dropEl = document.getElementById('drop-overlay') as HTMLElement;
  private toastTimer = 0;

  setStatus(text: string): void {
    this.statusEl.textContent = text;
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

  setDropVisible(visible: boolean): void {
    this.dropEl.hidden = !visible;
  }

  setUiHidden(hidden: boolean): void {
    this.statusEl.hidden = hidden;
  }
}
