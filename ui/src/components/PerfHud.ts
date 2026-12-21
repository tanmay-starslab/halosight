import '../styles/ion-zoom-export-glass.css';
import '../styles/perf-hud.css';
import { formatCompactGpuRenderer } from '../lib/gpuRendererFormat';

export interface GpuTelemetryData {
  fps: number;
  frameMs: number;
  renderer: string;
}

type VisibilityListener = (visible: boolean) => void;

const MAX_RENDERER_LEN = 30;
const MAX_TOOLTIP_RENDERER_LEN = 256;
const MAX_RENDERER_INPUT_CHARS = 4096;
const IFRAME_TELEMETRY_TTL_MS = 2500;
const RAF_SAMPLE_WINDOW = 24;
const RAF_UPDATE_INTERVAL_MS = 220;

export function trimRendererString(raw: string): string {
  return formatCompactGpuRenderer(raw, MAX_RENDERER_LEN);
}

function sanitizeRendererLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  let prevSpace = false;
  const limit = Math.min(raw.length, MAX_RENDERER_INPUT_CHARS);
  for (let i = 0; i < limit; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      if (!prevSpace && cleaned.length > 0) {
        cleaned += ' ';
        prevSpace = true;
      }
      continue;
    }
    const ch = raw[i];
    if (ch === ' ' || ch === '\t') {
      if (!prevSpace && cleaned.length > 0) {
        cleaned += ' ';
        prevSpace = true;
      }
      continue;
    }
    if (cleaned.length + 1 >= MAX_TOOLTIP_RENDERER_LEN && code >= 0xd800 && code <= 0xdbff) {
      break;
    }
    cleaned += ch;
    prevSpace = false;
    if (cleaned.length >= MAX_TOOLTIP_RENDERER_LEN) break;
  }
  cleaned = cleaned.trim();
  if (cleaned.length > 0) {
    const lastCode = cleaned.charCodeAt(cleaned.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      cleaned = cleaned.slice(0, -1).trim();
    }
  }
  return cleaned;
}

function probeHostWebglRenderer(): string {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) return 'WebGL2';
    let renderer = '';
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      const unmasked = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      if (typeof unmasked === 'string' && unmasked.trim()) {
        renderer = unmasked.trim();
      }
    }
    if (!renderer) {
      const basic = gl.getParameter(gl.RENDERER);
      if (typeof basic === 'string' && basic.trim()) {
        renderer = basic.trim();
      }
    }
    const loseCtx = gl.getExtension('WEBGL_lose_context');
    if (loseCtx && typeof loseCtx.loseContext === 'function') {
      loseCtx.loseContext();
    }
    return renderer || 'WebGL2';
  } catch {
    return 'WebGL2';
  }
}

export class PerfHud {
  readonly el: HTMLElement;

  private fpsEl!: HTMLElement;
  private frameMsEl!: HTMLElement;
  private rendererEl!: HTMLElement;
  private rayEl!: HTMLElement;
  private voxEl!: HTMLElement;
  private memEl!: HTMLElement;
  private closeBtn: HTMLButtonElement | null = null;
  private readonly onCloseClick = (): void => {
    this.setVisible(false);
  };

  private visible = false;
  private fps = 60;
  private frameMs = 16.7;
  private rawRenderer = '';
  private rayLatencyMs = 0;
  private voxelizeLatencyMs = 0;
  private memoryMb = 0;

  private lastIframeUpdateMs = 0;
  private hostRendererProbed = false;

  private rafId: number | null = null;
  private rafLastTs = 0;
  private rafLastEmitTs = 0;
  private rafDeltas: number[] = [];
  private iframeExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  private visibilityListeners = new Set<VisibilityListener>();

  constructor() {
    this.el = document.createElement('aside');
    this.el.id = 'perf-hud';
    this.el.className = 'perf-hud';
    this.el.setAttribute('data-perf-hud', '');
    this.el.setAttribute('role', 'status');
    this.el.setAttribute('aria-label', 'GPU and FPS Performance Telemetry');
    this.el.setAttribute('aria-live', 'off');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.hidden = true;

    this.render();
    this.syncDisplay();
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="perf-hud-item perf-hud-fps mono" data-slot="perf-fps" data-tooltip="Frames per second">60 FPS</div>
      <span class="perf-hud-sep" aria-hidden="true"></span>
      <div class="perf-hud-item mono" data-slot="perf-framems" data-tooltip="Rolling frame time (ms)">16.7 ms</div>
      <span class="perf-hud-sep" aria-hidden="true"></span>
      <div class="perf-hud-item perf-hud-renderer mono" data-slot="perf-renderer" data-tooltip="Active WebGL2 Renderer">WebGL2</div>
      <span class="perf-hud-sep" aria-hidden="true"></span>
      <div class="perf-hud-item mono" data-slot="perf-ray" data-tooltip="Sightline ray-casting latency">Ray —</div>
      <span class="perf-hud-sep" aria-hidden="true"></span>
      <div class="perf-hud-item mono" data-slot="perf-vox" data-tooltip="Volume voxelization latency">Vox —</div>
      <span class="perf-hud-sep" aria-hidden="true"></span>
      <div class="perf-hud-item mono" data-slot="perf-mem" data-tooltip="Embedded Rust server RSS memory">Mem —</div>
      <button
        type="button"
        class="perf-hud-close"
        data-action="close-perf-hud"
        aria-label="Hide GPU/FPS Performance HUD"
        data-tooltip="Hide Performance HUD"
      >&times;</button>
    `;

    this.fpsEl = this.el.querySelector('[data-slot="perf-fps"]')!;
    this.frameMsEl = this.el.querySelector('[data-slot="perf-framems"]')!;
    this.rendererEl = this.el.querySelector('[data-slot="perf-renderer"]')!;
    this.rayEl = this.el.querySelector('[data-slot="perf-ray"]')!;
    this.voxEl = this.el.querySelector('[data-slot="perf-vox"]')!;
    this.memEl = this.el.querySelector('[data-slot="perf-mem"]')!;

    this.closeBtn = this.el.querySelector<HTMLButtonElement>('[data-action="close-perf-hud"]');
    this.closeBtn?.addEventListener('click', this.onCloseClick);
  }

  isVisible(): boolean {
    return this.visible;
  }

  toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  setVisible(visible: boolean): void {
    if (this.destroyed) return;
    const next = Boolean(visible);
    if (this.visible === next) return;
    this.visible = next;

    this.el.hidden = !next;
    this.el.classList.toggle('visible', next);
    this.el.setAttribute('aria-hidden', String(!next));

    if (next) {
      this.ensureRendererDetected();
      this.syncDisplay();
      const remaining = this.remainingIframeFreshMs();
      if (remaining > 0) {
        this.scheduleIframeExpiryCheck(remaining);
      } else {
        this.startFallbackRaf();
      }
    } else {
      this.clearIframeExpiryTimer();
      this.stopFallbackRaf();
    }

    for (const cb of this.visibilityListeners) {
      try {
        cb(this.visible);
      } catch {
        // isolate listener failures
      }
    }
  }

  updateGpuTelemetry(data: GpuTelemetryData): void {
    if (this.destroyed || !data || typeof data !== 'object') return;
    const hasFps = typeof data.fps === 'number' && Number.isFinite(data.fps) && data.fps >= 0;
    const hasFrameMs =
      typeof data.frameMs === 'number' && Number.isFinite(data.frameMs) && data.frameMs >= 0;

    let validFps: number | null = null;
    if (hasFps) {
      validFps = data.fps === 0 ? 0 : data.fps;
    } else if (hasFrameMs && data.frameMs > 0) {
      const derivedFps = 1000 / data.frameMs;
      if (Number.isFinite(derivedFps) && derivedFps >= 0) {
        validFps = derivedFps === 0 ? 0 : derivedFps;
      }
    }

    let validFrameMs: number | null = null;
    if (hasFrameMs) {
      validFrameMs = data.frameMs === 0 ? 0 : data.frameMs;
    } else if (hasFps) {
      if (data.fps > 0) {
        const derivedFrameMs = 1000 / data.fps;
        validFrameMs = Number.isFinite(derivedFrameMs) && derivedFrameMs >= 0 ? derivedFrameMs : Number.NaN;
      } else {
        validFrameMs = 0;
      }
    }

    if (validFps !== null) {
      this.fps = validFps;
    }
    if (validFrameMs !== null) {
      this.frameMs = validFrameMs;
    }
    const sanitizedRenderer = sanitizeRendererLabel(data.renderer);
    const hasRenderer = sanitizedRenderer.length > 0;
    if (hasRenderer) {
      this.rawRenderer = sanitizedRenderer;
      this.hostRendererProbed = true;
    }

    const hasTiming = hasFps || hasFrameMs;
    const now = performance.now();
    if (hasTiming && Number.isFinite(now)) {
      this.lastIframeUpdateMs = now;
      if (this.visible) {
        this.stopFallbackRaf();
        this.scheduleIframeExpiryCheck(IFRAME_TELEMETRY_TTL_MS);
        this.syncDisplay();
      }
      return;
    }

    if (hasRenderer && this.visible) {
      this.syncDisplay();
    }
  }

  updateMemoryMb(mb: number): void {
    if (this.destroyed) return;
    this.memoryMb = typeof mb === 'number' && Number.isFinite(mb) && mb > 0 ? mb : 0;
    if (this.visible) {
      this.syncDisplay();
    }
  }

  updateServerLatencies(rayMs: number, voxMs: number): void {
    if (this.destroyed) return;
    this.rayLatencyMs = typeof rayMs === 'number' && Number.isFinite(rayMs) && rayMs > 0 ? rayMs : 0;
    this.voxelizeLatencyMs = typeof voxMs === 'number' && Number.isFinite(voxMs) && voxMs > 0 ? voxMs : 0;
    if (this.visible) {
      this.syncDisplay();
    }
  }

  onVisibilityChange(cb: VisibilityListener): () => void {
    if (this.destroyed || typeof cb !== 'function') return () => {};
    this.visibilityListeners.add(cb);
    return () => {
      this.visibilityListeners.delete(cb);
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.visible = false;
    this.clearIframeExpiryTimer();
    this.stopFallbackRaf();
    this.closeBtn?.removeEventListener('click', this.onCloseClick);
    this.closeBtn = null;
    this.visibilityListeners.clear();
    this.el.remove();
  }

  private remainingIframeFreshMs(now = performance.now()): number {
    if (!Number.isFinite(now) || !Number.isFinite(this.lastIframeUpdateMs) || this.lastIframeUpdateMs <= 0) {
      return 0;
    }
    const elapsed = now - this.lastIframeUpdateMs;
    if (elapsed < 0) return 0;
    return elapsed < IFRAME_TELEMETRY_TTL_MS ? IFRAME_TELEMETRY_TTL_MS - elapsed : 0;
  }

  private clearIframeExpiryTimer(): void {
    if (this.iframeExpiryTimer !== null) {
      clearTimeout(this.iframeExpiryTimer);
      this.iframeExpiryTimer = null;
    }
  }

  private scheduleIframeExpiryCheck(delayMs: number): void {
    this.clearIframeExpiryTimer();
    if (this.destroyed || !this.visible) return;
    const safeDelay = Number.isFinite(delayMs)
      ? Math.min(IFRAME_TELEMETRY_TTL_MS, Math.max(10, Math.ceil(delayMs)))
      : IFRAME_TELEMETRY_TTL_MS;
    this.iframeExpiryTimer = setTimeout(() => {
      this.iframeExpiryTimer = null;
      if (this.destroyed || !this.visible) return;
      const remaining = this.remainingIframeFreshMs();
      if (remaining > 0) {
        this.scheduleIframeExpiryCheck(remaining);
      } else {
        this.startFallbackRaf();
      }
    }, safeDelay);
  }

  private ensureRendererDetected(): void {
    if (this.rawRenderer || this.hostRendererProbed) return;
    this.hostRendererProbed = true;
    this.rawRenderer = sanitizeRendererLabel(probeHostWebglRenderer()) || 'WebGL2';
  }

  private startFallbackRaf(): void {
    if (this.destroyed || this.rafId !== null) return;
    const initialRemaining = this.remainingIframeFreshMs();
    if (initialRemaining > 0) {
      this.scheduleIframeExpiryCheck(initialRemaining);
      return;
    }
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    this.rafLastTs = 0;
    this.rafLastEmitTs = 0;
    this.rafDeltas = [];

    const tick = (now: number) => {
      if (this.destroyed || !this.visible) {
        this.rafId = null;
        return;
      }

      if (typeof now === 'number' && Number.isFinite(now)) {
        const remaining = this.remainingIframeFreshMs(now);
        if (remaining > 0) {
          this.stopFallbackRaf();
          this.scheduleIframeExpiryCheck(remaining);
          return;
        }

        if (this.rafLastTs > 0) {
          const dt = now - this.rafLastTs;
          if (dt > 0.5 && dt < 2000) {
            this.rafDeltas.push(dt);
            if (this.rafDeltas.length > RAF_SAMPLE_WINDOW) {
              this.rafDeltas.shift();
            }
          }
        }
        this.rafLastTs = now;

        if (
          this.rafDeltas.length > 0 &&
          (this.rafLastEmitTs === 0 || now - this.rafLastEmitTs >= RAF_UPDATE_INTERVAL_MS)
        ) {
          const avgMs = this.rafDeltas.reduce((acc, v) => acc + v, 0) / this.rafDeltas.length;
          if (Number.isFinite(avgMs) && avgMs > 0) {
            const measuredFps = Math.min(240, 1000 / avgMs);
            if (Number.isFinite(measuredFps) && measuredFps >= 0) {
              this.frameMs = avgMs;
              this.fps = measuredFps;
              this.rafLastEmitTs = now;
              this.ensureRendererDetected();
              this.syncDisplay();
            }
          }
        }
      }

      if (this.destroyed || !this.visible || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        this.rafId = null;
        return;
      }
      this.rafId = window.requestAnimationFrame(tick);
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopFallbackRaf(): void {
    if (this.rafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(this.rafId);
      }
      this.rafId = null;
    }
    this.rafLastTs = 0;
    this.rafLastEmitTs = 0;
    this.rafDeltas = [];
  }

  private syncDisplay(): void {
    const roundedFps = Number.isFinite(this.fps) ? Math.max(0, Math.round(this.fps)) : 0;
    this.fpsEl.textContent = `${roundedFps} FPS`;
    this.fpsEl.classList.toggle('perf-fps-good', roundedFps >= 45);
    this.fpsEl.classList.toggle('perf-fps-warn', roundedFps >= 20 && roundedFps < 45);
    this.fpsEl.classList.toggle('perf-fps-low', roundedFps < 20);

    const frameText =
      Number.isFinite(this.frameMs) && this.frameMs >= 0
        ? this.frameMs >= 100
          ? `${Math.round(this.frameMs)} ms`
          : `${this.frameMs.toFixed(1)} ms`
        : '— ms';
    this.frameMsEl.textContent = frameText;

    const fullRenderer = sanitizeRendererLabel(this.rawRenderer) || 'WebGL2';
    this.rendererEl.textContent = trimRendererString(fullRenderer);
    this.rendererEl.setAttribute('data-tooltip', `WebGL2 Renderer: ${fullRenderer}`);

    this.rayEl.textContent =
      Number.isFinite(this.rayLatencyMs) && this.rayLatencyMs > 0
        ? `Ray ${this.rayLatencyMs.toFixed(1)} ms`
        : 'Ray —';
    this.voxEl.textContent =
      Number.isFinite(this.voxelizeLatencyMs) && this.voxelizeLatencyMs > 0
        ? `Vox ${this.voxelizeLatencyMs.toFixed(1)} ms`
        : 'Vox —';
    this.memEl.textContent =
      Number.isFinite(this.memoryMb) && this.memoryMb > 0
        ? `Mem ${Math.round(this.memoryMb)} MB`
        : 'Mem —';
  }
}
