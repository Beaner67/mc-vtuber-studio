import type { FaceExpressionState } from '../tracking/mouth';
import type { FaceSet } from './faceModel';

export interface FaceEditorCallbacks {
  getFaces: () => FaceSet;
  onChange: (next: FaceSet) => void;
  onGuessFromSkin: () => void;
}

const STATE_LABELS: { id: FaceExpressionState; label: string }[] = [
  { id: 'normal', label: 'Normal' },
  { id: 'closed', label: 'Eyes Closed' },
  { id: 'talking', label: 'Talking' },
  { id: 'loud', label: 'Loud' },
];

export class FaceEditorModal {
  private dialog: HTMLDialogElement;
  private gridEl: HTMLElement;
  private tabsEl: HTMLElement;
  private colorInput: HTMLInputElement;
  private paletteEl: HTMLElement;
  private eyedropperBtn: HTMLButtonElement;
  private activeState: FaceExpressionState = 'normal';
  private activeColor = '#3a1816';
  private eyedropper = false;
  private painting = false;
  private callbacks: FaceEditorCallbacks;

  constructor(callbacks: FaceEditorCallbacks) {
    this.callbacks = callbacks;
    this.dialog = document.getElementById('face-editor-dialog') as HTMLDialogElement;
    this.gridEl = document.getElementById('face-grid') as HTMLElement;
    this.tabsEl = document.getElementById('face-tabs') as HTMLElement;
    this.colorInput = document.getElementById('face-color-picker') as HTMLInputElement;
    this.paletteEl = document.getElementById('face-palette') as HTMLElement;
    this.eyedropperBtn = document.getElementById('face-eyedropper') as HTMLButtonElement;

    this.colorInput.value = this.activeColor;
    this.buildTabs();
    this.buildGrid();
    this.bindEvents();
  }

  private buildTabs(): void {
    this.tabsEl.replaceChildren();
    for (const s of STATE_LABELS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = s.label;
      btn.dataset.state = s.id;
      btn.className = s.id === this.activeState ? 'active' : '';
      btn.addEventListener('click', () => {
        this.activeState = s.id;
        this.render();
      });
      this.tabsEl.appendChild(btn);
    }
  }

  private buildGrid(): void {
    this.gridEl.replaceChildren();
    for (let i = 0; i < 64; i++) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'face-cell';
      cell.dataset.index = String(i);
      cell.ariaLabel = `Pixel ${i % 8}, ${Math.floor(i / 8)}`;
      cell.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (e.button === 2 || this.eyedropper) {
          this.pickAt(i);
          return;
        }
        this.painting = true;
        this.paintAt(i);
      });
      cell.addEventListener('pointerenter', () => {
        if (this.painting) this.paintAt(i);
      });
      cell.addEventListener('contextmenu', (e) => e.preventDefault());
      this.gridEl.appendChild(cell);
    }
    window.addEventListener('pointerup', () => {
      this.painting = false;
    });
  }

  private bindEvents(): void {
    this.colorInput.addEventListener('input', () => {
      this.activeColor = this.colorInput.value;
      this.eyedropper = false;
      this.eyedropperBtn.classList.remove('active');
    });

    this.eyedropperBtn.addEventListener('click', () => {
      this.eyedropper = !this.eyedropper;
      this.eyedropperBtn.classList.toggle('active', this.eyedropper);
    });

    document.getElementById('face-copy-normal')?.addEventListener('click', () => {
      const faces = this.callbacks.getFaces();
      faces[this.activeState] = [...faces.normal];
      this.callbacks.onChange(faces);
      this.render();
    });

    document.getElementById('face-guess-skin')?.addEventListener('click', () => {
      this.callbacks.onGuessFromSkin();
      this.render();
    });

    document.getElementById('face-editor-close')?.addEventListener('click', () => {
      this.dialog.close();
    });
  }

  private pickAt(index: number): void {
    const faces = this.callbacks.getFaces();
    this.activeColor = faces[this.activeState][index];
    this.colorInput.value = this.activeColor;
    this.eyedropper = false;
    this.eyedropperBtn.classList.remove('active');
  }

  private paintAt(index: number): void {
    const faces = this.callbacks.getFaces();
    if (faces[this.activeState][index] === this.activeColor) return;
    faces[this.activeState][index] = this.activeColor;
    this.callbacks.onChange(faces);
    const cell = this.gridEl.children[index] as HTMLElement | undefined;
    if (cell) cell.style.backgroundColor = this.activeColor;
  }

  open(): void {
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  render(): void {
    const faces = this.callbacks.getFaces();
    const grid = faces[this.activeState];

    for (const btn of Array.from(this.tabsEl.children)) {
      const el = btn as HTMLElement;
      el.classList.toggle('active', el.dataset.state === this.activeState);
    }

    for (let i = 0; i < 64; i++) {
      const cell = this.gridEl.children[i] as HTMLElement;
      cell.style.backgroundColor = grid[i];
    }

    // Build quick color swatches from normal face unique colors
    const unique = Array.from(new Set(faces.normal)).slice(0, 12);
    this.paletteEl.replaceChildren();
    for (const hex of unique) {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'palette-swatch';
      swatch.style.backgroundColor = hex;
      swatch.ariaLabel = `Select color ${hex}`;
      swatch.addEventListener('click', () => {
        this.activeColor = hex;
        this.colorInput.value = hex;
        this.eyedropper = false;
        this.eyedropperBtn.classList.remove('active');
      });
      this.paletteEl.appendChild(swatch);
    }
  }
}
