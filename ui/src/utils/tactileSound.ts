/**
 * Optional WebAudio tactile micro-click utility for the Tactile Elevated Design System.
 *
 * Off by default (`false`). Mirrors preference with `uisfx` / `localStorage` (`cgs.sfx`)
 * and synthesizes crisp, ultra-short filtered impulse clicks when enabled.
 */

import { uisfx, type UiCue } from './uisfx';

export type TactileCue = 'click' | 'tick' | 'tab' | 'toggle-on' | 'toggle-off' | 'pin';

class TactileSoundController {
  private ctx: AudioContext | null = null;
  private lastImpulseMs = -1e9;
  private readonly minIntervalMs = 45;

  isEnabled(): boolean {
    return uisfx.isEnabled();
  }

  setEnabled(next: boolean): void {
    uisfx.setEnabled(next);
  }

  toggle(): boolean {
    return uisfx.toggle();
  }

  subscribe(fn: (enabled: boolean) => void): () => void {
    return uisfx.subscribe(fn);
  }

  play(cue: TactileCue = 'click'): void {
    if (!this.isEnabled()) return;
    if (typeof document !== 'undefined' && document.hidden) return;

    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastImpulseMs < this.minIntervalMs) return;
    this.lastImpulseMs = nowMs;

    const playedCustom = this.playMicroImpulse(cue);
    if (!playedCustom) {
      const mapped: UiCue =
        cue === 'toggle-on'
          ? 'toggle-on'
          : cue === 'toggle-off'
            ? 'toggle-off'
            : cue === 'tab' || cue === 'pin'
              ? 'select'
              : 'click';
      uisfx.play(mapped);
    }
  }

  playClick(): void {
    this.play('click');
  }

  playTab(): void {
    this.play('tab');
  }

  playToggle(on: boolean): void {
    this.play(on ? 'toggle-on' : 'toggle-off');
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
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx.state === 'running' ? this.ctx : null;
  }

  private playMicroImpulse(cue: TactileCue): boolean {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    try {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      let f0 = 920;
      let f1 = 520;
      let dur = 0.018;
      let peak = 0.026;

      switch (cue) {
        case 'tick':
          f0 = 1120;
          f1 = 760;
          dur = 0.014;
          peak = 0.02;
          break;
        case 'tab':
          f0 = 680;
          f1 = 880;
          dur = 0.024;
          peak = 0.028;
          break;
        case 'toggle-on':
          f0 = 620;
          f1 = 960;
          dur = 0.028;
          peak = 0.032;
          break;
        case 'toggle-off':
          f0 = 780;
          f1 = 480;
          dur = 0.026;
          peak = 0.028;
          break;
        case 'pin':
          f0 = 840;
          f1 = 1180;
          dur = 0.03;
          peak = 0.03;
          break;
        case 'click':
        default:
          break;
      }

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f0, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(80, f1), t + dur);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2400, t);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(peak, t + 0.0025);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      osc.onended = () => {
        try {
          osc.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          // already disconnected
        }
      };
      osc.start(t);
      osc.stop(t + dur + 0.008);
      return true;
    } catch {
      return false;
    }
  }
}

export const tactileSound = new TactileSoundController();
