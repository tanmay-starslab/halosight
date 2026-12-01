/**
 * Tactile subtle UI sound effects (liquid-glass micro-clicks) via Web Audio API.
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
const RATE_LIMIT_MS = 85;
const MAX_ACTIVE_VOICES = 8;

class UiSoundEngine {
  private ctx: AudioContext | null = null;
  private resumePromise: Promise<void> | null = null;
  private activeVoices = 0;
  private enabled: boolean;
  private lastPlayedAt = -1e9;
  private listeners = new Set<(enabled: boolean) => void>();

  constructor() {
    this.enabled = this.readInitialState();
    this.syncPortalKey();
    this.bindLifecycle();
  }

  private readInitialState(): boolean {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('sfx') === 'off') return false;
      if (params.get('sfx') === 'on') return true;
      const saved = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(PORTAL_KEY);
      if (saved === 'off') return false;
      if (saved === 'on') return true;
    } catch {
      // ignore storage errors
    }
    // UI sounds are opt-in
    return false;
  }

  private bindLifecycle(): void {
    if (typeof window === 'undefined') return;
    const unlock = () => {
      if (this.enabled) {
        const ctx = this.ensureContext();
        if (ctx && ctx.state === 'suspended') {
          void this.resumeContext(ctx);
        }
      }
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);

    window.addEventListener('storage', (ev) => {
      if (ev.key !== STORAGE_KEY && ev.key !== PORTAL_KEY) return;
      if (ev.newValue !== 'on' && ev.newValue !== 'off') return;
      const next = ev.newValue === 'on';
      if (next !== this.enabled) {
        this.enabled = next;
        if (!next && this.ctx && this.ctx.state === 'running') {
          void this.ctx.suspend().catch(() => {});
        }
        for (const fn of this.listeners) fn(this.enabled);
      }
    });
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
    return this.ctx;
  }

  private resumeContext(ctx: AudioContext): Promise<void> {
    if (ctx.state === 'running') return Promise.resolve();
    if (!this.resumePromise) {
      this.resumePromise = ctx
        .resume()
        .catch(() => {
          // will resume on next user gesture
        })
        .finally(() => {
          this.resumePromise = null;
        });
    }
    return this.resumePromise;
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
    } else if (this.ctx && this.ctx.state !== 'closed') {
      const ctx = this.ctx;
      window.setTimeout(() => {
        if (!this.enabled && ctx.state === 'running') {
          void ctx.suspend().catch(() => {
            // ignore suspend errors
          });
        }
      }, 70);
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
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      void this.resumeContext(ctx).then(() => {
        if (ctx.state === 'running') {
          this.synthesize(ctx, cue);
        }
      });
      return;
    }

    if (ctx.state !== 'running') return;
    this.synthesize(ctx, cue);
  }

  private synthesize(ctx: AudioContext, cue: UiCue): void {
    const t = ctx.currentTime;
    const tone = (
      freqStart: number,
      freqEnd: number,
      dur: number,
      gainPeak: number,
      type: OscillatorType = 'sine',
      delay = 0,
    ) => {
      if (this.activeVoices >= MAX_ACTIVE_VOICES) return;
      this.activeVoices += 1;
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, t + delay);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t + delay + dur);
      }

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2800, t + delay);

      gain.gain.setValueAtTime(0.0001, t + delay);
      gain.gain.linearRampToValueAtTime(gainPeak, t + delay + 0.0035);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + dur);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      osc.onended = () => {
        this.activeVoices = Math.max(0, this.activeVoices - 1);
        try {
          osc.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          // already disconnected
        }
      };
      osc.start(t + delay);
      osc.stop(t + delay + dur + 0.012);
    };

    switch (cue) {
      case 'scale':
        tone(540, 760, 0.048, 0.052, 'triangle', 0);
        tone(1080, 1020, 0.034, 0.022, 'sine', 0.013);
        break;
      case 'select':
        tone(700, 580, 0.026, 0.038, 'sine', 0);
        break;
      case 'popover-open':
        tone(460, 680, 0.042, 0.04, 'sine', 0);
        break;
      case 'popover-close':
        tone(600, 400, 0.034, 0.034, 'sine', 0);
        break;
      case 'ray':
        tone(840, 1300, 0.054, 0.04, 'sine', 0);
        tone(1680, 1220, 0.038, 0.018, 'triangle', 0.016);
        break;
      case 'toggle-on':
        tone(560, 840, 0.04, 0.044, 'sine', 0);
        break;
      case 'toggle-off':
        tone(720, 460, 0.038, 0.038, 'sine', 0);
        break;
      case 'click':
      default:
        tone(780, 640, 0.02, 0.03, 'sine', 0);
        break;
    }
  }
}

export const uisfx = new UiSoundEngine();
