// Wave 88A: Desktop Hands-Free Head & Hand Tracking Bridge, Smooth Damping & Calm Graphite Control Card.
// Bridges the Studio desktop shell (TopHeader / Viewport3D) cleanly to portals/shared/js/headctl.js
// inside the active 3D viewport iframe via postMessage, while providing:
//   - Smooth One-Euro + EMA damping utilities with dt clamping (zero orbit/zoom jitter or resume snap).
//   - Compact Calm Graphite floating control card (bottom-center above bottom badges, never overlapping top-right stage controls).
//   - Properly styled sensitivity slider with live --pc track fill (zero blue-fill bug).
//   - Graceful webcam/permission fallback messaging with Retry and Dismiss actions.
//   - Strict UI invariants: data-tooltip only (zero raw title=), zero dot separators, zero emojis.

import '../styles/hands-free-card.css';

export const HANDS_FREE_SENS_MIN = 0.25;
export const HANDS_FREE_SENS_MAX = 3.0;
export const HANDS_FREE_SENS_STEP = 0.05;
export const HANDS_FREE_SENS_DEFAULT = 1.0;

export type HandsFreeMode = 'orbit' | 'window';

export interface HandsFreeConfig {
  sensitivity: number;
  mode: HandsFreeMode;
  invert: boolean;
  hands: boolean;
  preview: boolean;
}

export interface HandsFreeBridgeState extends HandsFreeConfig {
  active: boolean;
  starting: boolean;
  ctrl: string;
  status: string;
  error: string | null;
}

export interface OneEuroOptions {
  minCutoff?: number;
  beta?: number;
  dCutoff?: number;
  maxDtSec?: number;
}

export interface OneEuroFilter {
  filter(value: number, timeSec: number): number;
  reset(): void;
}

export function createOneEuroFilter(opts: OneEuroOptions = {}): OneEuroFilter {
  const minCutoff = opts.minCutoff ?? 0.9;
  const beta = opts.beta ?? 0.012;
  const dCutoff = opts.dCutoff ?? 1.0;
  const maxDtSec = opts.maxDtSec ?? 0.05;

  let xPrev: number | null = null;
  let dxPrev = 0;
  let tPrev = 0;

  const alpha = (fc: number, dt: number): number => 1 / (1 + 1 / (2 * Math.PI * fc * dt));

  return {
    filter(value: number, timeSec: number): number {
      if (!Number.isFinite(value) || !Number.isFinite(timeSec)) return xPrev ?? 0;
      if (xPrev === null || !(timeSec > tPrev)) {
        if (xPrev === null) {
          xPrev = value;
          tPrev = timeSec;
        }
        return xPrev;
      }
      const rawDt = timeSec - tPrev;
      const dt = Math.min(maxDtSec, Math.max(1e-4, rawDt));
      const dx = (value - xPrev) / dt;
      const aD = alpha(dCutoff, dt);
      dxPrev = aD * dx + (1 - aD) * dxPrev;
      const a = alpha(minCutoff + beta * Math.abs(dxPrev), dt);
      xPrev = a * value + (1 - a) * xPrev;
      tPrev = timeSec;
      return xPrev;
    },
    reset(): void {
      xPrev = null;
      dxPrev = 0;
      tPrev = 0;
    },
  };
}

export interface EmaPose {
  yaw: number;
  pitch: number;
  zoom: number;
}

export interface EmaDamperOptions {
  tauSec?: number;
  snapThreshold?: number;
  maxDtSec?: number;
}

export interface EmaDamper {
  step(target: EmaPose, dtSec: number): { value: EmaPose; moved: boolean };
  reset(): void;
}

export function createEmaDamper(opts: EmaDamperOptions = {}): EmaDamper {
  const rawTau = opts.tauSec ?? 0.05;
  const tauSec = Number.isFinite(rawTau) ? Math.max(1e-4, rawTau) : 0.05;
  const snapThreshold = opts.snapThreshold ?? 0.02;
  const maxDtSec = opts.maxDtSec ?? 0.05;

  let current: EmaPose | null = null;

  return {
    step(target: EmaPose, dtSec: number): { value: EmaPose; moved: boolean } {
      if (
        !Number.isFinite(target.yaw) ||
        !Number.isFinite(target.pitch) ||
        !Number.isFinite(target.zoom)
      ) {
        return {
          value: current ? { ...current } : { yaw: 0, pitch: 0, zoom: 1 },
          moved: false,
        };
      }
      if (current === null) {
        current = { yaw: target.yaw, pitch: target.pitch, zoom: target.zoom };
        return { value: { ...current }, moved: true };
      }
      const dt = Math.min(maxDtSec, Math.max(0, Number.isFinite(dtSec) ? dtSec : 0));
      if (dt <= 0) {
        return { value: { ...current }, moved: false };
      }
      const a = 1 - Math.exp(-dt / tauSec);
      const next: EmaPose = { ...current };
      let moved = false;

      const dYaw = target.yaw - current.yaw;
      if (Math.abs(dYaw) > snapThreshold) {
        next.yaw = current.yaw + a * dYaw;
        moved = true;
      } else {
        next.yaw = target.yaw;
      }

      const dPitch = target.pitch - current.pitch;
      if (Math.abs(dPitch) > snapThreshold) {
        next.pitch = current.pitch + a * dPitch;
        moved = true;
      } else {
        next.pitch = target.pitch;
      }

      const zoomSnap = Math.max(1e-4, snapThreshold * 0.05);
      const dZoom = target.zoom - current.zoom;
      if (Math.abs(dZoom) > zoomSnap) {
        next.zoom = current.zoom + a * dZoom;
        moved = true;
      } else {
        next.zoom = target.zoom;
      }

      current = next;
      return { value: { ...current }, moved };
    },
    reset(): void {
      current = null;
    },
  };
}

export function clampSensitivity(raw: number): number {
  if (!Number.isFinite(raw)) return HANDS_FREE_SENS_DEFAULT;
  const clamped = Math.min(HANDS_FREE_SENS_MAX, Math.max(HANDS_FREE_SENS_MIN, raw));
  return Math.round(clamped * 100) / 100;
}

export function sensitivityToPercent(value: number): string {
  const s = clampSensitivity(value);
  const pct = ((s - HANDS_FREE_SENS_MIN) / (HANDS_FREE_SENS_MAX - HANDS_FREE_SENS_MIN)) * 100;
  return `${Math.min(100, Math.max(0, pct)).toFixed(2)}%`;
}

export function mapHandsFreeError(codeOrName: string | null | undefined): string {
  const raw = (codeOrName ?? '').trim();
  if (!raw) return 'Hands-Free could not start. Check camera connection and permissions.';
  const lower = raw.toLowerCase();
  if (lower.includes('notallowed') || lower.includes('securityerror') || lower.includes('permission denied')) {
    return 'Camera permission denied. Allow webcam access in system or browser settings to use Hands-Free.';
  }
  if (lower.includes('notfound') || lower.includes('overconstrained') || lower.includes('no camera') || lower.includes('no webcam')) {
    return 'No webcam detected. Connect a camera to enable Hands-Free head and hand tracking.';
  }
  if (lower.includes('unsupported') || lower.includes('unavailable in this browser')) {
    return 'Webcam tracking is unavailable in this environment. Use mouse drag or keyboard shortcuts to orbit.';
  }
  return raw;
}

export interface HandsFreeBridgeHost {
  postMessage: (msg: Record<string, unknown>) => void;
  onActiveChange?: (active: boolean) => void;
}

export interface IncomingHandsFreeMessage {
  active?: unknown;
  starting?: unknown;
  ctrl?: unknown;
  status?: unknown;
  error?: unknown;
  sensitivity?: unknown;
  mode?: unknown;
  invert?: unknown;
  hands?: unknown;
  preview?: unknown;
}

export class HandsFreeBridgeController {
  private host: HandsFreeBridgeHost;
  private state: HandsFreeBridgeState = {
    active: false,
    starting: false,
    ctrl: 'Head',
    status: '',
    error: null,
    sensitivity: HANDS_FREE_SENS_DEFAULT,
    mode: 'orbit',
    invert: false,
    hands: true,
    preview: true,
  };

  private cardEl: HTMLElement | null = null;
  private statusDotEl: HTMLElement | null = null;
  private ctrlLabelEl: HTMLElement | null = null;
  private statusLineEl: HTMLElement | null = null;
  private sliderEl: HTMLInputElement | null = null;
  private readoutEl: HTMLElement | null = null;
  private controlsBodyEl: HTMLElement | null = null;
  private fallbackBoxEl: HTMLElement | null = null;
  private fallbackMsgEl: HTMLElement | null = null;
  private stopBtnEl: HTMLButtonElement | null = null;
  private chipButtons = new Map<'window' | 'invert' | 'hands' | 'preview', HTMLButtonElement>();
  private listeners = new Set<(state: HandsFreeBridgeState) => void>();

  constructor(host: HandsFreeBridgeHost) {
    this.host = host;
  }

  getState(): HandsFreeBridgeState {
    return { ...this.state };
  }

  subscribe(fn: (state: HandsFreeBridgeState) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    const snap = this.getState();
    this.syncDom();
    for (const fn of this.listeners) {
      fn(snap);
    }
  }

  toggle(): void {
    this.state.error = null;
    if (!this.state.active && !this.state.starting) {
      this.state.starting = true;
      this.state.status = 'Starting camera...';
    }
    this.host.postMessage({ type: 'cgs-toggle-handsfree' });
    this.emit();
  }

  stop(): void {
    if (this.state.active || this.state.starting) {
      this.host.postMessage({ type: 'cgs-handsfree-stop' });
    }
    this.state.active = false;
    this.state.starting = false;
    this.state.error = null;
    this.state.status = '';
    this.host.onActiveChange?.(false);
    this.emit();
  }

  recenter(): void {
    this.host.postMessage({ type: 'cgs-handsfree-recenter' });
  }

  dismissError(): void {
    if (!this.state.error) return;
    this.state.error = null;
    this.state.status = '';
    this.emit();
  }

  updateConfig(partial: Partial<HandsFreeConfig>): void {
    const next: Partial<HandsFreeConfig> = {};
    if (typeof partial.sensitivity === 'number') {
      const clamped = clampSensitivity(partial.sensitivity);
      this.state.sensitivity = clamped;
      next.sensitivity = clamped;
    }
    if (partial.mode === 'orbit' || partial.mode === 'window') {
      this.state.mode = partial.mode;
      next.mode = partial.mode;
    }
    if (typeof partial.invert === 'boolean') {
      this.state.invert = partial.invert;
      next.invert = partial.invert;
    }
    if (typeof partial.hands === 'boolean') {
      this.state.hands = partial.hands;
      next.hands = partial.hands;
    }
    if (typeof partial.preview === 'boolean') {
      this.state.preview = partial.preview;
      next.preview = partial.preview;
    }
    if (Object.keys(next).length > 0) {
      this.host.postMessage({ type: 'cgs-handsfree-config', config: next });
      this.emit();
    }
  }

  handleIncomingState(msg: IncomingHandsFreeMessage): void {
    const prevActive = this.state.active;
    if (typeof msg.active === 'boolean') {
      this.state.active = msg.active;
    }
    if (typeof msg.starting === 'boolean') {
      this.state.starting = msg.starting;
    } else if (typeof msg.active === 'boolean') {
      this.state.starting = false;
    }
    if (typeof msg.ctrl === 'string' && msg.ctrl.trim().length > 0) {
      this.state.ctrl = msg.ctrl.trim();
    }
    if (typeof msg.status === 'string') {
      this.state.status = msg.status.trim();
    }
    if (typeof msg.error === 'string' && msg.error.trim().length > 0) {
      this.state.error = mapHandsFreeError(msg.error);
      this.state.active = false;
      this.state.starting = false;
    } else if (msg.error === null || this.state.active) {
      this.state.error = null;
    }
    if (typeof msg.sensitivity === 'number' && Number.isFinite(msg.sensitivity)) {
      this.state.sensitivity = clampSensitivity(msg.sensitivity);
    }
    if (msg.mode === 'orbit' || msg.mode === 'window') {
      this.state.mode = msg.mode;
    }
    if (typeof msg.invert === 'boolean') {
      this.state.invert = msg.invert;
    }
    if (typeof msg.hands === 'boolean') {
      this.state.hands = msg.hands;
    }
    if (typeof msg.preview === 'boolean') {
      this.state.preview = msg.preview;
    }

    if (this.state.active !== prevActive) {
      this.host.onActiveChange?.(this.state.active);
    }
    this.emit();
  }

  mount(container: HTMLElement): HTMLElement {
    if (this.cardEl) return this.cardEl;

    const card = document.createElement('section');
    card.className = 'cgs-hf-card';
    card.setAttribute('data-handsfree-card', '');
    card.setAttribute('aria-label', 'Hands-Free Controls');
    card.hidden = true;

    card.innerHTML = `
      <div class="cgs-hf-head">
        <div class="cgs-hf-title-group">
          <span class="cgs-hf-dot" data-hf-dot aria-hidden="true"></span>
          <span class="cgs-hf-title" data-hf-ctrl>Hands-Free</span>
          <span class="cgs-hf-status" data-hf-status></span>
        </div>
        <div class="cgs-hf-actions">
          <button
            type="button"
            class="cgs-hf-icon-btn"
            data-hf-recenter
            aria-label="Re-center neutral pose"
            data-tooltip="Re-center neutral head pose and camera"
          >
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
              <circle cx="8" cy="8" r="4"/>
              <path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2"/>
            </svg>
          </button>
          <button
            type="button"
            class="cgs-hf-icon-btn"
            data-hf-stop
            aria-label="Stop Hands-Free tracking"
            data-tooltip="Stop Hands-Free tracking (Esc)"
          >
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
              <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/>
            </svg>
          </button>
        </div>
      </div>

      <div class="cgs-hf-body" data-hf-body>
        <div class="cgs-hf-slider-row">
          <label class="cgs-hf-label" for="cgs-hf-sens-input">Sensitivity</label>
          <input
            id="cgs-hf-sens-input"
            class="cgs-hf-slider"
            type="range"
            min="${HANDS_FREE_SENS_MIN}"
            max="${HANDS_FREE_SENS_MAX}"
            step="${HANDS_FREE_SENS_STEP}"
            value="${this.state.sensitivity}"
            data-tooltip="Adjust head and hand motion gain"
          />
          <output class="cgs-hf-readout" data-hf-readout>${this.state.sensitivity.toFixed(1)}x</output>
        </div>

        <div class="cgs-hf-chips" role="group" aria-label="Hands-Free Options">
          <button type="button" class="cgs-hf-chip" data-hf-chip="window" aria-pressed="false" data-tooltip="Off-axis head-coupled perspective window">Window</button>
          <button type="button" class="cgs-hf-chip" data-hf-chip="invert" aria-pressed="false" data-tooltip="Invert horizontal and vertical motion direction">Invert</button>
          <button type="button" class="cgs-hf-chip" data-hf-chip="hands" aria-pressed="true" data-tooltip="Enable hand rotation and pinch-zoom gestures">Hands</button>
          <button type="button" class="cgs-hf-chip" data-hf-chip="preview" aria-pressed="true" data-tooltip="Show small on-device camera preview">Preview</button>
        </div>
      </div>

      <div class="cgs-hf-fallback" data-hf-fallback hidden>
        <p class="cgs-hf-fallback-msg" data-hf-fallback-msg></p>
        <div class="cgs-hf-fallback-actions">
          <button type="button" class="cgs-hf-btn" data-hf-retry data-tooltip="Retry camera initialization">Retry</button>
          <button type="button" class="cgs-hf-btn cgs-hf-btn-muted" data-hf-dismiss data-tooltip="Dismiss notice">Dismiss</button>
        </div>
      </div>
    `;

    this.cardEl = card;
    this.statusDotEl = card.querySelector<HTMLElement>('[data-hf-dot]');
    this.ctrlLabelEl = card.querySelector<HTMLElement>('[data-hf-ctrl]');
    this.statusLineEl = card.querySelector<HTMLElement>('[data-hf-status]');
    this.sliderEl = card.querySelector<HTMLInputElement>('#cgs-hf-sens-input');
    this.readoutEl = card.querySelector<HTMLElement>('[data-hf-readout]');
    this.controlsBodyEl = card.querySelector<HTMLElement>('[data-hf-body]');
    this.fallbackBoxEl = card.querySelector<HTMLElement>('[data-hf-fallback]');
    this.fallbackMsgEl = card.querySelector<HTMLElement>('[data-hf-fallback-msg]');

    const recenterBtn = card.querySelector<HTMLButtonElement>('[data-hf-recenter]');
    recenterBtn?.addEventListener('click', () => this.recenter());

    const stopBtn = card.querySelector<HTMLButtonElement>('[data-hf-stop]');
    this.stopBtnEl = stopBtn;
    stopBtn?.addEventListener('click', () => {
      if (this.state.active || this.state.starting) this.stop();
      else this.dismissError();
    });

    card.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      if (this.state.active || this.state.starting) this.stop();
      else this.dismissError();
    });

    const retryBtn = card.querySelector<HTMLButtonElement>('[data-hf-retry]');
    retryBtn?.addEventListener('click', () => this.toggle());

    const dismissBtn = card.querySelector<HTMLButtonElement>('[data-hf-dismiss]');
    dismissBtn?.addEventListener('click', () => this.dismissError());

    this.sliderEl?.addEventListener('input', () => {
      if (!this.sliderEl) return;
      const val = clampSensitivity(Number(this.sliderEl.value));
      this.updateConfig({ sensitivity: val });
    });

    for (const key of ['window', 'invert', 'hands', 'preview'] as const) {
      const btn = card.querySelector<HTMLButtonElement>(`[data-hf-chip="${key}"]`);
      if (!btn) continue;
      this.chipButtons.set(key, btn);
      btn.addEventListener('click', () => {
        if (key === 'window') {
          this.updateConfig({ mode: this.state.mode === 'window' ? 'orbit' : 'window' });
        } else if (key === 'invert') {
          this.updateConfig({ invert: !this.state.invert });
        } else if (key === 'hands') {
          this.updateConfig({ hands: !this.state.hands });
        } else if (key === 'preview') {
          this.updateConfig({ preview: !this.state.preview });
        }
      });
    }

    container.appendChild(card);
    this.syncDom();
    return card;
  }

  private syncDom(): void {
    if (!this.cardEl) return;
    const hasError = Boolean(this.state.error);
    const visible = this.state.active || this.state.starting || hasError;
    this.cardEl.hidden = !visible;
    this.cardEl.classList.toggle('is-error', hasError && !this.state.active);
    this.cardEl.classList.toggle('is-active', this.state.active);

    if (this.statusDotEl) {
      this.statusDotEl.classList.toggle('is-live', this.state.active && !this.state.starting);
      this.statusDotEl.classList.toggle('is-warn', hasError || this.state.starting);
    }

    if (this.ctrlLabelEl) {
      this.ctrlLabelEl.textContent = hasError && !this.state.active
        ? 'Camera unavailable'
        : this.state.starting
          ? 'Starting'
          : this.state.ctrl || 'Hands-Free';
    }

    if (this.statusLineEl) {
      this.statusLineEl.textContent = hasError && !this.state.active ? '' : this.state.status;
      this.statusLineEl.hidden = !this.statusLineEl.textContent;
    }

    if (this.sliderEl) {
      const valStr = String(this.state.sensitivity);
      if (this.sliderEl.value !== valStr) {
        this.sliderEl.value = valStr;
      }
      this.sliderEl.style.setProperty('--pc', sensitivityToPercent(this.state.sensitivity));
    }

    if (this.readoutEl) {
      this.readoutEl.textContent = `${this.state.sensitivity.toFixed(1)}x`;
    }

    if (this.controlsBodyEl) {
      this.controlsBodyEl.hidden = hasError && !this.state.active;
    }

    if (this.fallbackBoxEl && this.fallbackMsgEl) {
      const hideFallback = !hasError || this.state.active;
      if (
        visible &&
        hideFallback &&
        typeof document !== 'undefined' &&
        document.activeElement &&
        this.fallbackBoxEl.contains(document.activeElement)
      ) {
        this.stopBtnEl?.focus();
      }
      this.fallbackBoxEl.hidden = hideFallback;
      this.fallbackMsgEl.textContent = this.state.error ?? '';
    }

    const chipStates: Record<'window' | 'invert' | 'hands' | 'preview', boolean> = {
      window: this.state.mode === 'window',
      invert: this.state.invert,
      hands: this.state.hands,
      preview: this.state.preview,
    };
    for (const [key, active] of Object.entries(chipStates) as Array<['window' | 'invert' | 'hands' | 'preview', boolean]>) {
      const btn = this.chipButtons.get(key);
      if (!btn) continue;
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('is-on', active);
    }
  }

  dispose(): void {
    if (this.state.active || this.state.starting) {
      this.stop();
    }
    this.cardEl?.remove();
    this.cardEl = null;
    this.statusDotEl = null;
    this.ctrlLabelEl = null;
    this.statusLineEl = null;
    this.sliderEl = null;
    this.readoutEl = null;
    this.controlsBodyEl = null;
    this.fallbackBoxEl = null;
    this.fallbackMsgEl = null;
    this.stopBtnEl = null;
    this.chipButtons.clear();
    this.listeners.clear();
  }
}
