/**
 * Tactile subtle UI sound effects (glass micro-clicks) via Web Audio API.
 * Mirrors preference to localStorage (`cgs.sfx` and `tng.sfx`) so the embedded
 * unified3d iframe (`viewer3d.js` / `uisound.js`) stays in sync.
 */

export type UiCue =
  | 'scale'
  | 'select'
  | 'popover-open'
  | 'popover-close'
  | 'ray'
  | 'toggle-on'
  | 'toggle-off'
  | 'click';

const STORAGE_KEY = 'cgs.sfx';
const PORTAL_KEY = 'tng.sfx';
const RATE_LIMIT_MS = 95;

class UiSoundEngine {
  private ctx: AudioContext | null = null;
  private enabled: boolean;
  private lastPlayedAt = -1e9;
  private listeners = new Set<(enabled: boolean) => void>();

  constructor() {
    this.enabled = this.readInitialState();
    this.syncPortalKey();
  }

  private readInitialState(): boolean {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('sfx') === 'off') return false;
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'off') return false;
      if (saved === 'on') return true;
    } catch {
      // ignore storage errors
    }
    return true;
  }

  private syncPortalKey(): void {
    try {
      const val = this.enabled ? 'on' : 'off';
      localStorage.setItem(STORAGE_KEY, val);
      localStorage.setItem(PORTAL_KEY, val);
    } catch {
      // ignore storage errors
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // will resume on next user gesture
      });
    }
    return this.ctx;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  subscribe(fn: (enabled: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setEnabled(next: boolean): void {
    if (this.enabled === next) return;
    if (!next) {
      this.playInternal('toggle-off', true);
    }
    this.enabled = next;
    this.syncPortalKey();
    if (next) {
      this.playInternal('toggle-on', true);
    }
    for (const fn of this.listeners) fn(this.enabled);
  }

  toggle(): boolean {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  play(cue: UiCue): void {
    if (!this.enabled) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    this.playInternal(cue, false);
  }

  private playInternal(cue: UiCue, bypassRateLimit: boolean): void {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!bypassRateLimit && nowMs - this.lastPlayedAt < RATE_LIMIT_MS) return;
    this.lastPlayedAt = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running') return;

    const t = ctx.currentTime;
    const tone = (
      freqStart: number,
      freqEnd: number,
      dur: number,
      gainPeak: number,
      type: OscillatorType = 'sine',
      delay = 0,
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, t + delay);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t + delay + dur);
      }
      gain.gain.setValueAtTime(0.0001, t + delay);
      gain.gain.linearRampToValueAtTime(gainPeak, t + delay + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t + delay);
      osc.stop(t + delay + dur + 0.01);
    };

    switch (cue) {
      case 'scale':
        tone(520, 740, 0.045, 0.055, 'triangle', 0);
        tone(1040, 980, 0.032, 0.025, 'sine', 0.014);
        break;
      case 'select':
        tone(680, 560, 0.028, 0.04, 'sine', 0);
        break;
      case 'popover-open':
        tone(440, 660, 0.042, 0.042, 'sine', 0);
        break;
      case 'popover-close':
        tone(600, 390, 0.036, 0.036, 'sine', 0);
        break;
      case 'ray':
        tone(820, 1280, 0.055, 0.042, 'sine', 0);
        tone(1640, 1180, 0.04, 0.02, 'triangle', 0.018);
        break;
      case 'toggle-on':
        tone(540, 820, 0.04, 0.048, 'sine', 0);
        break;
      case 'toggle-off':
        tone(720, 460, 0.038, 0.042, 'sine', 0);
        break;
      case 'click':
      default:
        tone(760, 620, 0.022, 0.032, 'sine', 0);
        break;
    }
  }
}

export const uisfx = new UiSoundEngine();
