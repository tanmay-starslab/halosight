import { castSightlineRay } from '../api/client';
import { store } from '../state/store';
import type { IonSpectrum, SpectralBand, StudioState } from '../types';
import { uisfx } from '../utils/uisfx';

function formatCompactR(r: number): string {
  if (r >= 1000) {
    const k = r / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return String(r);
}

function logSliderToR(val: number): number {
  // val in [0..1000] -> R in [300..150000]
  const minLog = Math.log10(300);
  const maxLog = Math.log10(150000);
  const r = Math.pow(10, minLog + (val / 1000) * (maxLog - minLog));
  if (r < 1000) return Math.round(r / 50) * 50;
  if (r < 10000) return Math.round(r / 250) * 250;
  return Math.round(r / 1000) * 1000;
}

function rToLogSlider(r: number): number {
  const minLog = Math.log10(300);
  const maxLog = Math.log10(150000);
  const clamped = Math.max(300, Math.min(150000, r));
  return Math.round(((Math.log10(clamped) - minLog) / (maxLog - minLog)) * 1000);
}

export class SpectraPane {
  readonly el: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private canvasWrap!: HTMLElement;
  private hoverReadout!: HTMLElement;

  private spectra: IonSpectrum[] = [];
  private viewMode: 'spectra' | 'detectability' = 'spectra';
  private sourceBadgeEl!: HTMLElement;
  private telemetryPillEl!: HTMLElement;
  private controlsBtn!: HTMLButtonElement;
  private controlsPopover!: HTMLElement;
  private controlsOpen = false;
  private abortCtrl: AbortController | null = null;
  private hoverVel: number | null = null;
  private hoverIonIdx: number | null = null;
  private pendingFrame = 0;

  // Slider refs
  private rUvInput!: HTMLInputElement;
  private rEuvInput!: HTMLInputElement;
  private rXrayInput!: HTMLInputElement;
  private snrInput!: HTMLInputElement;
  private velInput!: HTMLInputElement;
  private impactInput!: HTMLInputElement;
  private azInput!: HTMLInputElement;
  private incInput!: HTMLInputElement;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'spectra-root';
    this.render();
    this.syncControls(store.get());
    void this.castRay();

    store.subscribe((state, changed) => {
      this.syncControls(state);
      if (
        changed.has('activeObject') ||
        changed.has('engineMode') ||
        changed.has('ray') ||
        changed.has('spectraControls')
      ) {
        if (
          changed.has('spectraControls') &&
          !changed.has('ray') &&
          !changed.has('activeObject') &&
          !changed.has('engineMode')
        ) {
          // Always re-cast so R / S/N / velWindow update from Rust or synthesizer
          this.scheduleCast();
        } else {
          this.scheduleCast();
        }
      }
      if (changed.has('theme')) {
        this.draw();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="spectra-toolbar">
        <div class="spectra-toolbar-row">
          <div class="spectra-title-group">
            <div class="segmented" role="group" aria-label="Spectra view mode">
              <button class="segmented-btn active" data-view="spectra">Spectra</button>
              <button class="segmented-btn" data-view="detectability">Detectability</button>
            </div>
            <div class="segmented" role="group" aria-label="Spectral band filter">
              <button class="segmented-btn" data-band="ALL">All 16</button>
              <button class="segmented-btn" data-band="UV">UV</button>
              <button class="segmented-btn" data-band="EUV">EUV</button>
              <button class="segmented-btn" data-band="X-ray">X-ray</button>
            </div>

            <div class="spectra-popover-anchor">
              <button
                type="button"
                class="spectra-telemetry-pill"
                data-action="toggle-controls"
                aria-expanded="false"
                title="Instrument &amp; Sightline Ray Controls"
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                  <path d="M2 4h12M2 8h12M2 12h12"/>
                  <circle cx="5.5" cy="4" r="1.4" fill="currentColor"/>
                  <circle cx="10.5" cy="8" r="1.4" fill="currentColor"/>
                  <circle cx="6.5" cy="12" r="1.4" fill="currentColor"/>
                </svg>
                <span class="mono" data-slot="telemetry-pill">R 18k · S/N 25 · b 69 kpc</span>
                <span class="spectra-pill-caret" aria-hidden="true">▾</span>
              </button>

              <div class="spectra-controls-popover" data-slot="controls-popover" aria-hidden="true">
                <div class="spectra-popover-head">
                  <div>
                    <div class="spectra-popover-title">Instrument &amp; Sightline Ray</div>
                    <div class="spectra-popover-sub mono" data-slot="source-badge">Hosted Atlas · HF SSD</div>
                  </div>
                  <button type="button" class="icon-btn-flat" data-action="close-controls" title="Close (Esc)" aria-label="Close controls">×</button>
                </div>

                <div class="spectra-popover-section">
                  <div class="field-group-label">Spectrograph</div>
                  <div class="spectra-sliders-grid">
                    <label class="slider-control">
                      <span class="slider-header"><span>R (UV)</span><span class="slider-val mono" data-val="rUV">18,000</span></span>
                      <input type="range" class="studio-range" min="0" max="1000" data-slider="rUV" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>R (EUV)</span><span class="slider-val mono" data-val="rEUV">6,000</span></span>
                      <input type="range" class="studio-range" min="0" max="1000" data-slider="rEUV" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>R (X-ray)</span><span class="slider-val mono" data-val="rXray">2,500</span></span>
                      <input type="range" class="studio-range" min="0" max="1000" data-slider="rXray" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>S/N</span><span class="slider-val mono" data-val="snr">25</span></span>
                      <input type="range" class="studio-range" min="2" max="100" step="1" data-slider="snr" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>Vel Window</span><span class="slider-val mono" data-val="velWindow">±600 km/s</span></span>
                      <input type="range" class="studio-range" min="200" max="1500" step="50" data-slider="velWindow" />
                    </label>
                  </div>
                </div>

                <div class="spectra-popover-section">
                  <div class="field-group-label">Sightline Ray</div>
                  <div class="spectra-sliders-grid">
                    <label class="slider-control">
                      <span class="slider-header"><span>Impact b</span><span class="slider-val mono" data-val="impactB">44.8 kpc</span></span>
                      <input type="range" class="studio-range" min="0" max="92" step="1" data-slider="impactB" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>Azimuth φ</span><span class="slider-val mono" data-val="azimuth">38°</span></span>
                      <input type="range" class="studio-range" min="0" max="360" step="1" data-slider="azimuth" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>Inclination θ</span><span class="slider-val mono" data-val="inclination">64°</span></span>
                      <input type="range" class="studio-range" min="5" max="175" step="1" data-slider="inclination" />
                    </label>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="spectra-actions-group">
            <button class="toggle-chip" data-toggle="intrinsic" title="Intrinsic unconvolved profile">
              <span class="swatch" style="background:#a1a1aa;"></span>Intrinsic
            </button>
            <button class="toggle-chip" data-toggle="noise" title="Simulated Gaussian photon noise">
              <span class="swatch" style="background:#71717a;"></span>Noise
            </button>
            <button class="toggle-chip" data-toggle="voigt" title="LSF-convolved Voigt fit">
              <span class="swatch" style="background:#d9a441;"></span>Voigt
            </button>
            <button class="mini-pill-btn" data-action="cast-now" title="Cast sightline ray (Space)">↻ Cast</button>
          </div>
        </div>
      </div>

      <div class="spectra-canvas-wrap" data-slot="canvas-wrap">
        <canvas class="spectra-canvas" data-slot="canvas"></canvas>
        <div class="glass-pill spectra-hover-readout mono" data-slot="hover-readout"></div>
      </div>
    `;

    this.canvasWrap = this.el.querySelector('[data-slot="canvas-wrap"]')!;
    this.canvas = this.el.querySelector('[data-slot="canvas"]')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.hoverReadout = this.el.querySelector('[data-slot="hover-readout"]')!;
    this.sourceBadgeEl = this.el.querySelector('[data-slot="source-badge"]')!;
    this.telemetryPillEl = this.el.querySelector('[data-slot="telemetry-pill"]')!;
    this.controlsBtn = this.el.querySelector('[data-action="toggle-controls"]')!;
    this.controlsPopover = this.el.querySelector('[data-slot="controls-popover"]')!;

    this.rUvInput = this.el.querySelector('[data-slider="rUV"]')!;
    this.rEuvInput = this.el.querySelector('[data-slider="rEUV"]')!;
    this.rXrayInput = this.el.querySelector('[data-slider="rXray"]')!;
    this.snrInput = this.el.querySelector('[data-slider="snr"]')!;
    this.velInput = this.el.querySelector('[data-slider="velWindow"]')!;
    this.impactInput = this.el.querySelector('[data-slider="impactB"]')!;
    this.azInput = this.el.querySelector('[data-slider="azimuth"]')!;
    this.incInput = this.el.querySelector('[data-slider="inclination"]')!;

    this.bindEvents();
  }

  private setControlsOpen(open: boolean): void {
    if (this.controlsOpen === open) return;
    this.controlsOpen = open;
    this.controlsPopover.classList.toggle('open', open);
    this.controlsPopover.setAttribute('aria-hidden', String(!open));
    this.controlsBtn.classList.toggle('active', open);
    this.controlsBtn.setAttribute('aria-expanded', String(open));
    uisfx.play(open ? 'popover-open' : 'popover-close');
  }

  private bindEvents(): void {
    this.rUvInput.addEventListener('input', () => {
      store.updateSpectraControls({ rUV: logSliderToR(Number(this.rUvInput.value)) });
    });
    this.rEuvInput.addEventListener('input', () => {
      store.updateSpectraControls({ rEUV: logSliderToR(Number(this.rEuvInput.value)) });
    });
    this.rXrayInput.addEventListener('input', () => {
      store.updateSpectraControls({ rXray: logSliderToR(Number(this.rXrayInput.value)) });
    });
    this.snrInput.addEventListener('input', () => {
      store.updateSpectraControls({ snr: Number(this.snrInput.value) });
    });
    this.velInput.addEventListener('input', () => {
      store.updateSpectraControls({ velWindow: Number(this.velInput.value) });
    });
    this.impactInput.addEventListener('input', () => {
      store.updateRay({ impactB: Number(this.impactInput.value) / 100 });
    });
    this.azInput.addEventListener('input', () => {
      store.updateRay({ azimuthDeg: Number(this.azInput.value) });
    });
    this.incInput.addEventListener('input', () => {
      store.updateRay({ inclinationDeg: Number(this.incInput.value) });
    });

    this.controlsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setControlsOpen(!this.controlsOpen);
    });
    this.el.querySelector('[data-action="close-controls"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setControlsOpen(false);
    });
    this.controlsPopover.addEventListener('click', (e) => e.stopPropagation());
    window.addEventListener('click', () => {
      if (this.controlsOpen) this.setControlsOpen(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.controlsOpen) {
        this.setControlsOpen(false);
      }
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.view === 'detectability' ? 'detectability' : 'spectra';
        if (nextMode !== this.viewMode) uisfx.play('select');
        this.viewMode = nextMode;
        this.el.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => {
          b.classList.toggle('active', b.dataset.view === this.viewMode);
        });
        this.draw();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-band]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('select');
        store.updateSpectraControls({ bandFilter: btn.dataset.band as 'ALL' | SpectralBand });
      });
    });

    this.el.querySelector('[data-toggle="intrinsic"]')?.addEventListener('click', () => {
      const next = !store.get().spectraControls.showIntrinsic;
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      store.updateSpectraControls({ showIntrinsic: next });
    });
    this.el.querySelector('[data-toggle="noise"]')?.addEventListener('click', () => {
      const next = !store.get().spectraControls.showNoise;
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      store.updateSpectraControls({ showNoise: next });
    });
    this.el.querySelector('[data-toggle="voigt"]')?.addEventListener('click', () => {
      const next = !store.get().spectraControls.showVoigtFit;
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      store.updateSpectraControls({ showVoigtFit: next });
    });
    this.el.querySelector('[data-action="cast-now"]')?.addEventListener('click', () => {
      uisfx.play('ray');
      void this.castRay();
    });

    // Crosshair hover interaction
    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const visible = this.getVisibleSpectra();
      if (visible.length === 0) return;

      const cols = visible.length <= 4 ? 1 : visible.length <= 8 ? 2 : 4;
      const rows = Math.ceil(visible.length / cols);
      const pad = { top: 10, right: 10, bottom: 24, left: 32 };
      const cellW = (rect.width - pad.left - pad.right) / cols;
      const cellH = (rect.height - pad.top - pad.bottom) / rows;

      const c = Math.floor((x - pad.left) / cellW);
      const r = Math.floor((y - pad.top) / cellH);
      const idx = r * cols + c;

      if (c >= 0 && c < cols && r >= 0 && r < rows && idx < visible.length) {
        const localX = (x - pad.left - c * cellW - 8) / Math.max(1, cellW - 16);
        const vWin = store.get().spectraControls.velWindow;
        this.hoverVel = Math.max(-vWin, Math.min(vWin, (localX * 2 - 1) * vWin));
        this.hoverIonIdx = idx;

        const spec = visible[idx];
        const pix = Math.max(
          0,
          Math.min(spec.velocity.length - 1, Math.round(((this.hoverVel + vWin) / (2 * vWin)) * (spec.velocity.length - 1))),
        );
        const flux = spec.voigtFit[pix] ?? 1;
        this.hoverReadout.textContent = `${spec.label}  v=${this.hoverVel >= 0 ? '+' : ''}${this.hoverVel.toFixed(0)} km/s  F=${flux.toFixed(3)}  logN=${spec.logNTotal.toFixed(2)}  EW=${spec.ewMilliA.toFixed(0)} mÅ`;
        this.hoverReadout.classList.add('visible');
        this.draw();
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.hoverVel = null;
      this.hoverIonIdx = null;
      this.hoverReadout.classList.remove('visible');
      this.draw();
    });
  }

  private syncControls(state: StudioState): void {
    const c = state.spectraControls;
    const r = state.ray;
    const physB = r.impactB * (state.activeObject.boxSize * 0.5);

    this.rUvInput.value = String(rToLogSlider(c.rUV));
    this.rEuvInput.value = String(rToLogSlider(c.rEUV));
    this.rXrayInput.value = String(rToLogSlider(c.rXray));
    this.snrInput.value = String(c.snr);
    this.velInput.value = String(c.velWindow);
    this.impactInput.value = String(Math.round(r.impactB * 100));
    this.azInput.value = String(Math.round(r.azimuthDeg));
    this.incInput.value = String(Math.round(r.inclinationDeg));

    const setVal = (key: string, txt: string) => {
      const node = this.el.querySelector(`[data-val="${key}"]`);
      if (node) node.textContent = txt;
    };

    const bStr = `${physB >= 10 ? physB.toFixed(0) : physB.toFixed(1)} ${state.activeObject.unit}`;
    setVal('rUV', c.rUV.toLocaleString());
    setVal('rEUV', c.rEUV.toLocaleString());
    setVal('rXray', c.rXray.toLocaleString());
    setVal('snr', String(c.snr));
    setVal('velWindow', `±${c.velWindow} km/s`);
    setVal('impactB', `${physB >= 10 ? physB.toFixed(1) : physB.toFixed(2)} ${state.activeObject.unit}`);
    setVal('azimuth', `${Math.round(r.azimuthDeg)}°`);
    setVal('inclination', `${Math.round(r.inclinationDeg)}°`);

    if (this.telemetryPillEl) {
      const rActive =
        c.bandFilter === 'EUV' ? c.rEUV : c.bandFilter === 'X-ray' ? c.rXray : c.rUV;
      this.telemetryPillEl.textContent = `R ${formatCompactR(rActive)} · S/N ${c.snr} · b ${bStr}`;
    }

    this.el.querySelectorAll<HTMLButtonElement>('[data-band]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.band === c.bandFilter);
    });

    const isLocal = Boolean(state.activeObject.hdf5Path) || state.activeObject.id.startsWith('native-');
    if (this.sourceBadgeEl) {
      this.sourceBadgeEl.textContent = isLocal ? 'Live Rust SALSA + CLOUDY' : 'Hosted Atlas · HF SSD';
    }

    this.el.querySelector('[data-toggle="intrinsic"]')?.classList.toggle('active', c.showIntrinsic);
    this.el.querySelector('[data-toggle="noise"]')?.classList.toggle('active', c.showNoise);
    this.el.querySelector('[data-toggle="voigt"]')?.classList.toggle('active', c.showVoigtFit);
  }

  private scheduleCast(): void {
    if (this.pendingFrame) cancelAnimationFrame(this.pendingFrame);
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = 0;
      void this.castRay();
    });
  }

  async castRay(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    const st = store.get();
    try {
      const res = await castSightlineRay({
        engineMode: st.engineMode,
        object: st.activeObject,
        ray: st.ray,
        controls: st.spectraControls,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      this.spectra = res.spectra;
      store.updateTelemetry({ rayLatencyMs: res.latencyMs });
      this.draw();
    } catch {
      // aborted
    }
  }

  exportCsv(): void {
    const visible = this.getVisibleSpectra();
    if (visible.length === 0) return;
    const rows: string[] = ['ion_id,band,wavelength_A,velocity_kms,flux_intrinsic,flux_noisy,flux_voigt_fit,logN_total,ew_mA'];
    for (const s of visible) {
      for (let i = 0; i < s.velocity.length; i++) {
        rows.push(
          `${s.ionId},${s.band},${s.wavelengthA.toFixed(3)},${s.velocity[i].toFixed(2)},${(s.intrinsic[i] ?? 1).toFixed(5)},${(s.noisy[i] ?? 1).toFixed(5)},${(s.voigtFit[i] ?? 1).toFixed(5)},${s.logNTotal.toFixed(3)},${s.ewMilliA.toFixed(2)}`,
        );
      }
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeId = store.get().activeObject.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    a.href = url;
    a.download = `cosmic-gas-studio_spectra_${safeId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private getVisibleSpectra(): IonSpectrum[] {
    const filter = store.get().spectraControls.bandFilter;
    if (filter === 'ALL') return this.spectra;
    return this.spectra.filter((s) => s.band === filter);
  }

  resize(): void {
    const w = this.canvasWrap.clientWidth;
    const h = this.canvasWrap.clientHeight;
    if (w <= 0 || h <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  draw(): void {
    const w = this.canvasWrap.clientWidth;
    const h = this.canvasWrap.clientHeight;
    if (w <= 0 || h <= 0) return;

    const ctx = this.ctx;
    const st = store.get();
    const isLight = st.theme === 'light';
    const c = st.spectraControls;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = isLight ? '#efefec' : '#080809';
    ctx.fillRect(0, 0, w, h);

    const visible = this.getVisibleSpectra();
    if (visible.length === 0) return;

    if (this.viewMode === 'detectability') {
      this.drawDetectability(ctx, w, h, visible, isLight);
      return;
    }

    const cols = visible.length <= 4 ? 1 : visible.length <= 8 ? 2 : w < 520 ? 2 : 4;
    const rows = Math.ceil(visible.length / cols);

    const pad = { top: 10, right: 10, bottom: 24, left: 32 };
    const cellW = (w - pad.left - pad.right) / cols;
    const cellH = (h - pad.top - pad.bottom) / rows;
    const vWin = c.velWindow;

    const bgPanel = isLight ? '#ffffff' : '#131315';
    const borderCol = isLight ? 'rgba(24,24,27,0.09)' : 'rgba(255,255,255,0.075)';
    const gridCol = isLight ? 'rgba(24,24,27,0.06)' : 'rgba(255,255,255,0.055)';
    const textPrimary = isLight ? '#18181b' : '#f2f2f3';
    const textMuted = isLight ? '#71717a' : '#71717a';

    const bandColor = (band: SpectralBand): string =>
      band === 'UV' ? '#a1a1aa' : band === 'EUV' ? '#d4d4d8' : '#d9a441';

    for (let idx = 0; idx < visible.length; idx++) {
      const spec = visible[idx];
      const col = idx % cols;
      const row = Math.floor(idx / cols);

      const x0 = pad.left + col * cellW + 4;
      const y0 = pad.top + row * cellH + 4;
      const pw = cellW - 8;
      const ph = cellH - 8;
      if (pw < 20 || ph < 20) continue;

      // Panel card background
      ctx.fillStyle = bgPanel;
      ctx.strokeStyle = this.hoverIonIdx === idx ? 'rgba(217,164,65,0.55)' : borderCol;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x0, y0, pw, ph, 6);
      ctx.fill();
      ctx.stroke();

      const plotX = x0 + 6;
      const plotY = y0 + 18;
      const plotW = pw - 12;
      const plotH = ph - 24;
      if (plotW <= 4 || plotH <= 4) continue;

      const mapX = (v: number) => plotX + ((v + vWin) / (2 * vWin)) * plotW;
      const mapY = (f: number) => plotY + (1 - Math.max(-0.08, Math.min(1.18, f)) / 1.18) * plotH;

      // Continuum (F=1.0) & Zero-velocity (v=0) reference lines
      ctx.strokeStyle = gridCol;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const y1 = mapY(1.0);
      const y0Line = mapY(0.0);
      const xZero = mapX(0);
      ctx.moveTo(plotX, y1);
      ctx.lineTo(plotX + plotW, y1);
      ctx.moveTo(plotX, y0Line);
      ctx.lineTo(plotX + plotW, y0Line);
      ctx.moveTo(xZero, plotY);
      ctx.lineTo(xZero, plotY + plotH);
      ctx.stroke();

      // 1) Noisy spectrum (stepped histogram)
      if (c.showNoise && spec.noisy.length > 1) {
        ctx.strokeStyle = isLight ? 'rgba(82, 82, 91, 0.50)' : 'rgba(161, 161, 170, 0.38)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const px = mapX(spec.velocity[i]);
          const py = mapY(spec.noisy[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 2) Intrinsic unconvolved profile
      if (c.showIntrinsic && spec.intrinsic.length > 1) {
        ctx.strokeStyle = isLight ? 'rgba(39, 39, 42, 0.65)' : 'rgba(228, 228, 231, 0.68)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const px = mapX(spec.velocity[i]);
          const py = mapY(spec.intrinsic[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 3) Voigt Fit (LSF-convolved)
      if (c.showVoigtFit && spec.voigtFit.length > 1) {
        ctx.strokeStyle = isLight ? '#b88420' : '#d9a441';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const px = mapX(spec.velocity[i]);
          const py = mapY(spec.voigtFit[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // Synchronized velocity crosshair across all panels
      if (this.hoverVel !== null) {
        const hx = mapX(this.hoverVel);
        ctx.strokeStyle = 'rgba(217, 164, 65, 0.60)';
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(hx, plotY);
        ctx.lineTo(hx, plotY + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Ion label + band dot + non-overlapping log N readout
      ctx.fillStyle = bandColor(spec.band);
      ctx.beginPath();
      ctx.arc(x0 + 9, y0 + 10.5, 2.3, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = '500 9.5px "JetBrains Mono", monospace';
      const fullLogN = `logN ${spec.logNTotal.toFixed(1)}`;
      const shortLogN = spec.logNTotal.toFixed(1);
      const useFullLogN = pw >= 158;
      const rightLabel = useFullLogN ? fullLogN : shortLogN;
      const rightW = ctx.measureText(rightLabel).width;

      ctx.fillStyle = textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(rightLabel, x0 + pw - 6, y0 + 13.5);

      const leftX = x0 + 15;
      const gap = 6;
      const maxLeftW = Math.max(20, pw - 15 - 6 - rightW - gap);

      ctx.font = '600 10px Inter, sans-serif';
      let leftLabel = spec.label;
      if (ctx.measureText(leftLabel).width > maxLeftW) {
        // Trim decimal wavelength first (e.g. "FeXVII 15.01" -> "FeXVII 15")
        const trimmed = leftLabel.replace(/\.\d+$/, '');
        leftLabel = trimmed;
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(leftX, y0 + 1, maxLeftW, 16);
      ctx.clip();
      ctx.fillStyle = textPrimary;
      ctx.textAlign = 'left';
      ctx.fillText(leftLabel, leftX, y0 + 13.5);
      ctx.restore();

      // Leftmost column flux ticks
      if (col === 0) {
        ctx.font = '500 9px "JetBrains Mono", monospace';
        ctx.fillStyle = textMuted;
        ctx.textAlign = 'right';
        ctx.fillText('1.0', x0 - 4, y1 + 3);
        ctx.fillText('0.0', x0 - 4, y0Line + 3);
      }

      // Bottom row velocity ticks
      if (row === rows - 1) {
        ctx.font = '500 9px "JetBrains Mono", monospace';
        ctx.fillStyle = textMuted;
        ctx.textAlign = 'center';
        ctx.fillText(`-${vWin}`, plotX + 12, y0 + ph + 13);
        ctx.fillText('0 km/s', xZero, y0 + ph + 13);
        ctx.fillText(`+${vWin}`, plotX + plotW - 12, y0 + ph + 13);
      }
    }
  }

  private drawDetectability(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    visible: IonSpectrum[],
    isLight: boolean,
  ): void {
    const st = store.get();
    const c = st.spectraControls;
    const pad = { top: 28, right: 20, bottom: 36, left: 78 };
    const plotW = Math.max(40, w - pad.left - pad.right);
    const plotH = Math.max(40, h - pad.top - pad.bottom);

    const textPrimary = isLight ? '#18181b' : '#f2f2f3';
    const textMuted = '#71717a';
    const gridCol = isLight ? 'rgba(24,24,27,0.08)' : 'rgba(255,255,255,0.08)';

    // Compute detection significance N_sigma = EW_mA / sigma_EW_mA for each ion
    const rows = visible.map((spec) => {
      const rInst = spec.band === 'UV' ? c.rUV : spec.band === 'EUV' ? c.rEUV : c.rXray;
      // Resolution element dlambda [mA] = (lambda_A / R) * 1000; 1-sigma EW ~ 1.5 * dlambda / SNR
      const dLambdaMa = (spec.wavelengthA / Math.max(100, rInst)) * 1000;
      const sigmaEwMa = Math.max(0.5, (1.5 * dLambdaMa) / Math.max(1, c.snr));
      const nSigma = Math.min(30, spec.ewMilliA / sigmaEwMa);
      return { spec, nSigma, sigmaEwMa };
    });

    const maxSig = Math.max(10, ...rows.map((r) => r.nSigma));
    const mapX = (s: number) => pad.left + (Math.min(maxSig, s) / maxSig) * plotW;

    ctx.font = '600 11px Inter, sans-serif';
    ctx.fillStyle = textPrimary;
    ctx.textAlign = 'left';
    ctx.fillText(
      `Detection Significance (Nσ) · R_UV=${c.rUV.toLocaleString()} · R_EUV=${c.rEUV.toLocaleString()} · R_X=${c.rXray.toLocaleString()} · S/N=${c.snr}`,
      pad.left,
      16,
    );

    // 3-sigma and 5-sigma threshold lines
    for (const [thresh, col, lbl] of [
      [3, 'rgba(217,164,65,0.55)', '3σ'],
      [5, 'rgba(56,189,248,0.65)', '5σ'],
    ] as const) {
      const tx = mapX(thresh);
      ctx.strokeStyle = col;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(tx, pad.top);
      ctx.lineTo(tx, pad.top + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = col;
      ctx.textAlign = 'center';
      ctx.fillText(lbl, tx, pad.top + plotH + 14);
    }

    const rowH = plotH / rows.length;
    const barH = Math.max(6, Math.min(18, rowH * 0.62));
    for (let i = 0; i < rows.length; i++) {
      const { spec, nSigma } = rows[i];
      const cy = pad.top + (i + 0.5) * rowH;

      ctx.strokeStyle = gridCol;
      ctx.beginPath();
      ctx.moveTo(pad.left, cy + rowH * 0.5);
      ctx.lineTo(pad.left + plotW, cy + rowH * 0.5);
      ctx.stroke();

      ctx.font = '600 10px Inter, sans-serif';
      ctx.fillStyle = textPrimary;
      ctx.textAlign = 'right';
      ctx.fillText(spec.label, pad.left - 8, cy + 3.5);

      const barW = Math.max(2, mapX(nSigma) - pad.left);
      ctx.fillStyle = nSigma >= 5 ? '#38bdf8' : nSigma >= 3 ? '#d9a441' : 'rgba(161,161,170,0.35)';
      ctx.beginPath();
      ctx.roundRect(pad.left, cy - barH / 2, barW, barH, 3);
      ctx.fill();

      ctx.font = '500 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'left';
      ctx.fillText(`${nSigma.toFixed(1)}σ · EW ${spec.ewMilliA.toFixed(0)} mÅ`, pad.left + barW + 6, cy + 3.5);
    }
  }
}
