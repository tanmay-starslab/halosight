// Hands-Free Head-Parallax & Hand-Gesture 3D Camera Controller for Cosmic Gas Studio.
// Uses One Euro adaptive low-pass filtering (ported from portals/cgm/js/headmath.js) over
// local webcam frames (100% on-device — no frame leaves the browser/Tauri webview).
// Drives Three.js OrbitControls smoothly with head tilt/parallax and hand-spread/pinch zoom,
// with clear permission/no-camera feedback and automatic cleanup on Stop / Esc / hide.

import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export interface OneEuroFilter {
  filter(x: number, tSec: number): number;
  reset(): void;
}

export function createOneEuro(opts: { minCutoff?: number; beta?: number; dCutoff?: number } = {}): OneEuroFilter {
  const minCutoff = opts.minCutoff ?? 1.0;
  const beta = opts.beta ?? 0.02;
  const dCutoff = opts.dCutoff ?? 1.0;
  let xPrev: number | null = null;
  let dxPrev = 0;
  let tPrev = 0;

  const alpha = (fc: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * fc * dt));

  return {
    filter(x: number, t: number): number {
      if (xPrev === null || !(t > tPrev)) {
        if (xPrev === null) {
          xPrev = x;
          tPrev = t;
        }
        return xPrev;
      }
      const dt = t - tPrev;
      const dx = (x - xPrev) / dt;
      const aD = alpha(dCutoff, dt);
      dxPrev = aD * dx + (1 - aD) * dxPrev;
      const a = alpha(minCutoff + beta * Math.abs(dxPrev), dt);
      xPrev = a * x + (1 - a) * xPrev;
      tPrev = t;
      return xPrev;
    },
    reset(): void {
      xPrev = null;
      dxPrev = 0;
      tPrev = 0;
    },
  };
}

function deadGain(v: number, dead: number, gain: number): number {
  return Math.abs(v) <= dead ? 0 : Math.sign(v) * (Math.abs(v) - dead) * gain;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export interface HandsFreeHost {
  container: HTMLElement;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  onStateChange: (active: boolean) => void;
  onRequestRender: () => void;
}

interface BaseCam {
  pos: THREE.Vector3;
  up: THREE.Vector3;
  target: THREE.Vector3;
}

export class HandsFreeController {
  private host: HandsFreeHost;
  private active = false;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private workCanvas: HTMLCanvasElement | null = null;
  private workCtx: CanvasRenderingContext2D | null = null;
  private prevLuma: Uint8ClampedArray | null = null;

  private pillEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private modeEl: HTMLElement | null = null;
  private dotEl: HTMLElement | null = null;
  private flashEl: HTMLElement | null = null;
  private flashTimer = 0;

  private rafId = 0;
  private lastSampleMs = 0;
  private sensitivity = 1.15;
  private invert = false;
  private showPreview = true;

  private baseCam: BaseCam | null = null;
  private refPos: { x: number; y: number; scale: number } | null = null;
  private calSamples: Array<{ x: number; y: number; scale: number }> = [];
  private calStartMs = 0;

  private filtX = createOneEuro({ minCutoff: 1.1, beta: 0.015 });
  private filtY = createOneEuro({ minCutoff: 1.1, beta: 0.015 });
  private filtS = createOneEuro({ minCutoff: 0.9, beta: 0.01 });

  private smoothYaw = 0;
  private smoothPitch = 0;
  private smoothZoom = 1;
  private lastActiveMs = 0;

  private cleanupFns: Array<() => void> = [];

  constructor(host: HandsFreeHost) {
    this.host = host;
  }

  isActive(): boolean {
    return this.active;
  }

  async toggle(): Promise<void> {
    if (this.active) {
      this.stop();
      return;
    }
    await this.start();
  }

  async start(): Promise<void> {
    if (this.active) return;
    this.clearFlash();

    if (!navigator.mediaDevices?.getUserMedia) {
      this.flash('Camera tracking unsupported in this environment');
      this.host.onStateChange(false);
      return;
    }

    this.active = true;
    this.host.onStateChange(true);
    this.mountPill('Starting camera…');

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: 320 },
          height: { ideal: 240 },
          frameRate: { ideal: 24, max: 30 },
        },
      });
    } catch (err) {
      const name = (err as { name?: string })?.name ?? '';
      const msg =
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Camera permission denied'
          : name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'No webcam detected'
            : 'Camera could not start';
      this.stop(msg);
      return;
    }

    if (!this.active || !this.stream) {
      this.releaseMedia();
      return;
    }

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = this.stream;
    video.className = 'hf-video';
    this.video = video;
    await video.play().catch(() => {});

    const camSlot = this.pillEl?.querySelector('.hf-cam');
    if (camSlot) {
      camSlot.innerHTML = '';
      camSlot.appendChild(video);
    }

    const wc = document.createElement('canvas');
    wc.width = 64;
    wc.height = 48;
    this.workCanvas = wc;
    this.workCtx = wc.getContext('2d', { willReadFrequently: true });
    this.prevLuma = null;

    this.rebase();
    this.refPos = null;
    this.calSamples = [];
    this.calStartMs = performance.now();
    this.lastActiveMs = performance.now();
    this.filtX.reset();
    this.filtY.reset();
    this.filtS.reset();

    this.setStatus('Calibrating — look at center…', false);

    // Watch Esc, visibility, and manual pointer drag (re-base on drag)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.active) {
        this.stop();
      }
    };
    const onVis = () => {
      if (document.hidden && this.active) this.stop();
    };
    const onDragEnd = () => {
      if (this.active) this.rebase();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('visibilitychange', onVis);
    this.host.controls.addEventListener('end', onDragEnd);
    this.cleanupFns.push(
      () => document.removeEventListener('keydown', onKey, true),
      () => document.removeEventListener('visibilitychange', onVis),
      () => this.host.controls.removeEventListener('end', onDragEnd),
    );

    const loop = (now: number) => {
      if (!this.active) return;
      this.rafId = requestAnimationFrame(loop);
      this.tick(now);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop(reason?: string): void {
    const wasActive = this.active;
    this.active = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns = [];
    this.releaseMedia();
    if (this.pillEl) {
      this.pillEl.remove();
      this.pillEl = null;
      this.statusEl = null;
      this.modeEl = null;
      this.dotEl = null;
    }
    this.baseCam = null;
    this.refPos = null;
    if (wasActive) {
      this.host.onStateChange(false);
    }
    if (reason) {
      this.flash(reason);
    }
  }

  dispose(): void {
    this.stop();
    this.clearFlash();
  }

  private releaseMedia(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video.remove();
      this.video = null;
    }
    this.workCanvas = null;
    this.workCtx = null;
    this.prevLuma = null;
  }

  private rebase(): void {
    this.baseCam = {
      pos: this.host.camera.position.clone(),
      up: this.host.camera.up.clone(),
      target: this.host.controls.target.clone(),
    };
    this.smoothYaw = 0;
    this.smoothPitch = 0;
    this.smoothZoom = 1;
  }

  private tick(now: number): void {
    if (!this.video || !this.workCtx || !this.workCanvas || this.video.videoWidth === 0) return;
    if (now - this.lastSampleMs < 40) return; // ~25 Hz tracker
    this.lastSampleMs = now;

    const w = this.workCanvas.width;
    const h = this.workCanvas.height;
    // Mirror horizontally so person's right = +x
    this.workCtx.save();
    this.workCtx.scale(-1, 1);
    this.workCtx.drawImage(this.video, -w, 0, w, h);
    this.workCtx.restore();

    const frame = this.workCtx.getImageData(0, 0, w, h).data;
    const nPix = w * h;
    const luma = new Uint8ClampedArray(nPix);

    // Estimate head/hand centroid & spread using skin-tone + foreground motion weighting
    let sumW = 0;
    let cx = 0;
    let cy = 0;
    let sumX2 = 0;
    let sumY2 = 0;
    let motionEnergy = 0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const o = idx * 4;
        const r = frame[o];
        const g = frame[o + 1];
        const b = frame[o + 2];
        const Y = (0.299 * r + 0.587 * g + 0.114 * b) | 0;
        luma[idx] = Y;

        // YCbCr skin/face/hand likelihood + motion difference
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        const isSkin = cr >= 133 && cr <= 178 && cb >= 77 && cb <= 130 && Y > 35;

        let diff = 0;
        if (this.prevLuma) {
          diff = Math.abs(Y - this.prevLuma[idx]);
          if (diff > 14) motionEnergy += diff;
        }

        // Center-biased weight so background edges don't pull the head centroid
        const nx = x / (w - 1) - 0.5;
        const ny = y / (h - 1) - 0.5;
        const centerPrior = Math.exp(-(nx * nx + ny * ny) * 3.2);
        const weight = (isSkin ? 2.4 : 0) * centerPrior + (diff > 16 ? diff * 0.045 : 0);

        if (weight > 0.05) {
          sumW += weight;
          cx += weight * (x / (w - 1));
          cy += weight * (y / (h - 1));
          sumX2 += weight * (x / (w - 1)) * (x / (w - 1));
          sumY2 += weight * (y / (h - 1)) * (y / (h - 1));
        }
      }
    }
    this.prevLuma = luma;

    if (sumW < 8) {
      if (now - this.lastActiveMs > 2000) {
        this.dotEl?.classList.add('idle');
        this.setStatus('No face or hand detected', false);
      }
      return;
    }

    this.lastActiveMs = now;
    this.dotEl?.classList.remove('idle');

    const mx = cx / sumW;
    const my = cy / sumW;
    const varX = Math.max(1e-4, sumX2 / sumW - mx * mx);
    const varY = Math.max(1e-4, sumY2 / sumW - my * my);
    const scale = Math.sqrt(varX + varY);

    const tSec = now / 1000;
    const fx = this.filtX.filter(mx, tSec);
    const fy = this.filtY.filter(my, tSec);
    const fs = this.filtS.filter(scale, tSec);

    if (!this.refPos) {
      this.calSamples.push({ x: fx, y: fy, scale: fs });
      if (now - this.calStartMs >= 650 && this.calSamples.length >= 4) {
        const len = this.calSamples.length;
        this.refPos = {
          x: this.calSamples.reduce((a, b) => a + b.x, 0) / len,
          y: this.calSamples.reduce((a, b) => a + b.y, 0) / len,
          scale: this.calSamples.reduce((a, b) => a + b.scale, 0) / len,
        };
        this.calSamples = [];
        this.rebase();
        this.setStatus('Head tilt orbits — lean or hand zooms', false);
      }
      return;
    }

    const isHandGesture = motionEnergy / nPix > 1.8;
    if (this.modeEl) {
      this.modeEl.textContent = isHandGesture ? 'Hand: Orbit/Zoom' : 'Head: Parallax';
    }

    const sign = this.invert ? -1 : 1;
    const dx = fx - this.refPos.x;
    const dy = fy - this.refPos.y;
    const ds = Math.log(Math.max(0.05, fs) / Math.max(0.05, this.refPos.scale));

    const targetYaw = clamp(sign * deadGain(dx, 0.015, 190 * this.sensitivity), -75, 75);
    const targetPitch = clamp(sign * deadGain(-dy, 0.015, 150 * this.sensitivity), -55, 55);
    const targetZoom = clamp(Math.exp(-deadGain(ds, 0.035, 1.35 * this.sensitivity)), 0.45, 2.2);

    const blend = 0.16;
    this.smoothYaw += (targetYaw - this.smoothYaw) * blend;
    this.smoothPitch += (targetPitch - this.smoothPitch) * blend;
    this.smoothZoom += (targetZoom - this.smoothZoom) * blend;

    this.applyPose(this.smoothYaw, this.smoothPitch, this.smoothZoom);
  }

  private applyPose(yawDeg: number, pitchDeg: number, zoom: number): void {
    if (!this.baseCam) return;
    const B = this.baseCam;
    const cam = this.host.camera;
    const controls = this.host.controls;
    const d2r = Math.PI / 180;

    const off = B.pos.clone().sub(B.target);
    const right = new THREE.Vector3().crossVectors(off.clone().negate(), B.up).normalize();
    const qy = new THREE.Quaternion().setFromAxisAngle(B.up, yawDeg * d2r);
    const qp = new THREE.Quaternion().setFromAxisAngle(right, -pitchDeg * d2r);
    const q = qy.multiply(qp);

    const dist = clamp(off.length() * zoom, controls.minDistance, controls.maxDistance);
    off.applyQuaternion(q).setLength(dist);
    cam.position.copy(B.target).add(off);
    cam.up.copy(B.up).applyQuaternion(q);
    cam.lookAt(B.target);
    cam.updateMatrixWorld();
    this.host.onRequestRender();
  }

  private mountPill(initialStatus: string): void {
    const pill = document.createElement('div');
    pill.className = 'hf-pill';
    pill.innerHTML = `
      <div class="hf-cam"></div>
      <div class="hf-info">
        <div class="hf-title-row">
          <span class="hf-dot"></span>
          <span class="hf-mode">Head &amp; Hand</span>
        </div>
        <div class="hf-status">${initialStatus}</div>
      </div>
      <div class="hf-actions">
        <button type="button" class="hf-mini-btn" data-hf-action="recal" title="Re-center neutral head/hand pose">◎</button>
        <button type="button" class="hf-mini-btn" data-hf-action="preview" title="Toggle camera preview">◉</button>
        <button type="button" class="hf-mini-btn" data-hf-action="close" title="Stop Hands-Free (Esc)">✕</button>
      </div>
    `;

    pill.querySelector('[data-hf-action="recal"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.refPos = null;
      this.calSamples = [];
      this.calStartMs = performance.now();
      this.rebase();
      this.setStatus('Re-calibrating neutral pose…', false);
    });

    pill.querySelector('[data-hf-action="preview"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.showPreview = !this.showPreview;
      const cam = pill.querySelector<HTMLElement>('.hf-cam');
      if (cam) cam.style.display = this.showPreview ? '' : 'none';
    });

    pill.querySelector('[data-hf-action="close"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.stop();
    });

    this.host.container.appendChild(pill);
    this.pillEl = pill;
    this.statusEl = pill.querySelector('.hf-status');
    this.modeEl = pill.querySelector('.hf-mode');
    this.dotEl = pill.querySelector('.hf-dot');
  }

  private setStatus(msg: string, isError: boolean): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = msg;
    this.statusEl.classList.toggle('error', isError);
  }

  private clearFlash(): void {
    if (this.flashTimer) {
      window.clearTimeout(this.flashTimer);
      this.flashTimer = 0;
    }
    if (this.flashEl) {
      this.flashEl.remove();
      this.flashEl = null;
    }
  }

  private flash(msg: string): void {
    this.clearFlash();
    const el = document.createElement('div');
    el.className = 'hf-pill hf-pill-flash';
    el.innerHTML = `
      <div class="hf-info">
        <div class="hf-title-row">
          <span class="hf-dot idle"></span>
          <span class="hf-mode">Hands-Free</span>
        </div>
        <div class="hf-status error">${msg}</div>
      </div>
    `;
    this.host.container.appendChild(el);
    this.flashEl = el;
    this.flashTimer = window.setTimeout(() => this.clearFlash(), 5000);
  }
}
