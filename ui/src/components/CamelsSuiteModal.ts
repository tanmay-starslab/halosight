import '../styles/lss-bao-modal.css';
import '../styles/camels-suite-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
export type CamelsSetKind = '1P' | 'LH';
export type CamelsIonId = 'ovi' | 'mgii' | 'civ';

interface CamelsParamsResolved {
  omega_m: number;
  omega_b: number;
  h: number;
  sigma_8: number;
  s8_param: number;
  f_b_cosmic: number;
  a_sn1: number;
  a_sn2: number;
  a_agn1: number;
  a_agn2: number;
  log10_m_halo: number;
  z: number;
  set_kind: CamelsSetKind;
  r200c_kpc: number;
  p200c_kev_cm3: number;
}

interface CamelsRadialPoint {
  r_over_r200: number;
  r_kpc: number;
  f_b_over_fb_cosmic: number;
  p_th_kev_cm3: number;
  p_th_over_p200: number;
  fc_ovi: number;
  fc_mgii: number;
  fc_civ: number;
}

interface CamelsPkPoint {
  k_hmpc: number;
  pk_ratio: number;
}

interface CamelsSuiteSummary {
  f_b_at_025_r200: number;
  f_b_at_r200: number;
  f_b_at_2_r200: number;
  fc_ovi_r200: number;
  fc_mgii_r200: number;
  fc_civ_r200: number;
  p_th_05_r200_kev_cm3: number;
  pk_ratio_k1: number;
  pk_ratio_k5: number;
  pk_ratio_min: number;
  k_pk_min_hmpc: number;
}

interface CamelsSuitePrediction {
  suite: string;
  suite_id: 'illustris_tng' | 'simba' | 'astrid';
  suite_label: string;
  code_and_feedback: string;
  summary: CamelsSuiteSummary;
  radial_profile: CamelsRadialPoint[];
  pk_suppression: CamelsPkPoint[];
}

interface CamelsAnalyzeResult {
  params: CamelsParamsResolved;
  suites: CamelsSuitePrediction[];
  citation: string;
}

export interface CamelsSuiteModalOptions {
  onClose?: () => void;
  onNotify?: (msg: string, sub?: string) => void;
}

interface PlotSeries {
  label: string;
  color: string;
  points: { x: number; y: number }[];
}

export class CamelsSuiteModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openFlag = false;

  private setKind: CamelsSetKind = '1P';
  private activeIon: CamelsIonId = 'ovi';
  private omegaM = 0.30;
  private sigma8 = 0.80;
  private aSn1 = 1.0;
  private aSn2 = 1.0;
  private aAgn1 = 1.0;
  private aAgn2 = 1.0;
  private log10MHalo = 12.0;
  private z = 0.0;

  private data: CamelsAnalyzeResult | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private setSelect!: HTMLSelectElement;
  private tableBodyEl!: HTMLElement;
  private fbCanvas!: HTMLCanvasElement;
  private pkCanvas!: HTMLCanvasElement;
  private pthCanvas!: HTMLCanvasElement;
  private fcCanvas!: HTMLCanvasElement;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private previousFocus: HTMLElement | null = null;

  constructor(private opts: CamelsSuiteModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop lss-backdrop camels-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.renderTable();
        this.redrawAllPlots();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (!this.openFlag) {
      this.previousFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    const card = this.el.querySelector<HTMLElement>('.camels-card');
    if (card && this.resizeObserver) {
      this.resizeObserver.observe(card);
    }
    card?.focus();
    uisfx.play('popover-open');
    if (!this.data) {
      void this.runAnalysis();
    } else {
      this.renderTable();
      requestAnimationFrame(() => this.redrawAllPlots());
    }
  }

  private destroyed = false;
  private analyzeAbortController: AbortController | null = null;
  private exportAbortController: AbortController | null = null;

  private abortPendingRequests(): void {
    this.reqSeq += 1;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.analyzeAbortController?.abort();
    this.analyzeAbortController = null;
    this.exportAbortController?.abort();
    this.exportAbortController = null;
  }

  close(opts?: { silent?: boolean }): void {
    this.abortPendingRequests();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.resizeObserver?.disconnect();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    const prev = this.previousFocus;
    this.previousFocus = null;
    if (prev && prev.isConnected) {
      prev.focus();
    }
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.previousFocus = null;
    this.openFlag = false;
    this.el.remove();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="lss-card camels-card" role="dialog" aria-modal="true" aria-label="CAMELS Cosmological and Feedback Suite" tabindex="-1">
        <header class="lss-header">
          <div class="lss-header-left">
            <span class="lss-header-icon" aria-hidden="true">${iconSvg('compare', 14)}</span>
            <h2 class="lss-title">CAMELS Feedback Suite</h2>
            <span class="lss-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="lss-header-controls">
            <label class="lss-select-wrap">
              <span class="lss-ctrl-label">Set</span>
              <select class="lss-select" data-slot="set-select" aria-label="CAMELS Parameter Set">
                <option value="1P">1P Suite</option>
                <option value="LH">LH Suite</option>
              </select>
            </label>
            <button type="button" class="lss-btn" data-action="reset">Fiducial</button>
            <button type="button" class="lss-btn" data-action="export-csv">CSV</button>
            <button type="button" class="lss-btn" data-action="export-latex">ApJ TeX</button>
            <button type="button" class="lss-close-btn" data-action="close" aria-label="Close CAMELS Suite">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <div class="camels-body">
          <aside class="camels-controls" aria-label="Cosmology and Feedback Parameters">
            <div class="camels-legend">
              <span class="camels-swatch" data-suite="illustris_tng">IllustrisTNG</span>
              <span class="camels-swatch" data-suite="simba">SIMBA</span>
              <span class="camels-swatch" data-suite="astrid">Astrid</span>
            </div>

            <div class="camels-slider-group">
              <div class="camels-slider-row">
                <div class="camels-slider-head">
                  <label for="camels-om">Ω<sub>m</sub></label>
                  <span class="mono" data-val="omega_m">0.30</span>
                </div>
                <input id="camels-om" type="range" min="0.10" max="0.50" step="0.01" value="0.30" data-param="omega_m" />
              </div>

              <div class="camels-slider-row">
                <div class="camels-slider-head">
                  <label for="camels-s8">σ<sub>8</sub></label>
                  <span class="mono" data-val="sigma_8">0.80</span>
                </div>
                <input id="camels-s8" type="range" min="0.60" max="1.00" step="0.01" value="0.80" data-param="sigma_8" />
              </div>

              <div class="camels-slider-row">
                <div class="camels-slider-head">
                  <label for="camels-sn1"><i>A</i><sub>SN1</sub></label>
                  <span class="mono" data-val="a_sn1">1.00</span>
                </div>
                <input id="camels-sn1" type="range" min="0.25" max="4.00" step="0.05" value="1.00" data-param="a_sn1" />
              </div>

              <div class="camels-slider-row">
                <div class="camels-slider-head">
                  <label for="camels-sn2"><i>A</i><sub>SN2</sub></label>
                  <span class="mono" data-val="a_sn2">1.00</span>
                </div>
                <input id="camels-sn2" type="range" min="0.50" max="2.00" step="0.05" value="1.00" data-param="a_sn2" />
              </div>

              <div class="camels-slider-row">
                <div class="camels-slider-head">
                  <label for="camels-agn1"><i>A</i><sub>AGN1</sub></label>
                  <span class="mono" data-val="a_agn1">1.00</span>
                </div>
                <input id="camels-agn1" type="range" min="0.25" max="4.00" step="0.05" value="1.00" data-param="a_agn1" />
              </div>

              <div class="camels-slider-row">
                <div class="camels-slider-head">
                  <label for="camels-agn2"><i>A</i><sub>AGN2</sub></label>
                  <span class="mono" data-val="a_agn2">1.00</span>
                </div>
                <input id="camels-agn2" type="range" min="0.50" max="2.00" step="0.05" value="1.00" data-param="a_agn2" />
              </div>

              <div class="camels-slider-row">
                <div class="camels-slider-head">
                  <label for="camels-mhalo">log<sub>10</sub>(<i>M</i><sub>200c</sub> / <i>M</i><sub>⊙</sub>)</label>
                  <span class="mono" data-val="log10_m_halo">12.0</span>
                </div>
                <input id="camels-mhalo" type="range" min="10.5" max="14.5" step="0.1" value="12.0" data-param="log10_m_halo" />
              </div>

              <div class="camels-slider-row">
                <div class="camels-slider-head">
                  <label for="camels-z"><i>z</i></label>
                  <span class="mono" data-val="z">0.0</span>
                </div>
                <input id="camels-z" type="range" min="0.0" max="4.0" step="0.1" value="0.0" data-param="z" />
              </div>
            </div>
          </aside>

          <main class="camels-main">
            <div class="camels-plot-grid">
              <section class="camels-panel">
                <div class="camels-panel-head">
                  <span class="camels-panel-title">Baryon Retention <i>f</i><sub>b</sub>(<i>r</i>) / <i>f</i><sub>b,cos</sub></span>
                </div>
                <div class="camels-canvas-wrap">
                  <canvas role="img" data-slot="fb-canvas" aria-label="Camels Suite fb plot"></canvas>
                </div>
              </section>

              <section class="camels-panel">
                <div class="camels-panel-head">
                  <span class="camels-panel-title">Power Suppression <i>P</i>(<i>k</i>) / <i>P</i><sub>DMO</sub>(<i>k</i>)</span>
                </div>
                <div class="camels-canvas-wrap">
                  <canvas role="img" data-slot="pk-canvas" aria-label="Camels Suite pk plot"></canvas>
                </div>
              </section>

              <section class="camels-panel">
                <div class="camels-panel-head">
                  <span class="camels-panel-title">Thermal Pressure log<sub>10</sub> <i>P</i><sub>th</sub> (keV cm<sup>−3</sup>)</span>
                </div>
                <div class="camels-canvas-wrap">
                  <canvas role="img" data-slot="pth-canvas" aria-label="Camels Suite pth plot"></canvas>
                </div>
              </section>

              <section class="camels-panel">
                <div class="camels-panel-head">
                  <span class="camels-panel-title">Covering Fraction <i>f</i><sub>c</sub>(<i>r</i>)</span>
                  <div class="camels-ion-pills" role="group" aria-label="CGM Ion">
                    <button type="button" class="camels-ion-btn active" data-ion="ovi">O VI</button>
                    <button type="button" class="camels-ion-btn" data-ion="mgii">Mg II</button>
                    <button type="button" class="camels-ion-btn" data-ion="civ">C IV</button>
                  </div>
                </div>
                <div class="camels-canvas-wrap">
                  <canvas role="img" data-slot="fc-canvas" aria-label="Camels Suite fc plot"></canvas>
                </div>
              </section>
            </div>

            <div class="camels-table-wrap">
              <table class="camels-table">
                <thead>
                  <tr>
                    <th>Suite</th>
                    <th><i>f</i><sub>b</sub>(0.25 <i>R</i><sub>200c</sub>)</th>
                    <th><i>f</i><sub>b</sub>(<i>R</i><sub>200c</sub>)</th>
                    <th><i>f</i><sub>c</sub>(O VI)</th>
                    <th><i>f</i><sub>c</sub>(Mg II)</th>
                    <th><i>f</i><sub>c</sub>(C IV)</th>
                    <th><i>P</i> / <i>P</i><sub>DMO</sub> (<i>k</i> = 5)</th>
                  </tr>
                </thead>
                <tbody data-slot="table-body"></tbody>
              </table>
            </div>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]') as HTMLElement;
    this.setSelect = this.el.querySelector('[data-slot="set-select"]') as HTMLSelectElement;
    this.tableBodyEl = this.el.querySelector('[data-slot="table-body"]') as HTMLElement;
    this.fbCanvas = this.el.querySelector('[data-slot="fb-canvas"]') as HTMLCanvasElement;
    this.pkCanvas = this.el.querySelector('[data-slot="pk-canvas"]') as HTMLCanvasElement;
    this.pthCanvas = this.el.querySelector('[data-slot="pth-canvas"]') as HTMLCanvasElement;
    this.fcCanvas = this.el.querySelector('[data-slot="fc-canvas"]') as HTMLCanvasElement;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
        return;
      }
      const target = e.target as HTMLElement;
      const actionBtn = target.closest<HTMLElement>('[data-action]');
      if (actionBtn) {
        const action = actionBtn.dataset.action;
        if (action === 'close') this.close();
        else if (action === 'reset') this.resetFiducial();
        else if (action === 'export-csv') void this.exportData('csv');
        else if (action === 'export-latex') void this.exportData('latex');
        return;
      }

      const ionBtn = target.closest<HTMLButtonElement>('[data-ion]');
      if (ionBtn && ionBtn.dataset.ion) {
        this.activeIon = ionBtn.dataset.ion as CamelsIonId;
        this.el.querySelectorAll<HTMLButtonElement>('[data-ion]').forEach((b) => {
          b.classList.toggle('active', b.dataset.ion === this.activeIon);
        });
        this.redrawAllPlots();
      }
    });

    this.setSelect.addEventListener('change', () => {
      this.setKind = (this.setSelect.value === 'LH' ? 'LH' : '1P');
      this.scheduleAnalysis();
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-param]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.param;
        const val = parseFloat(input.value);
        if (!Number.isFinite(val)) return;
        if (key === 'omega_m') this.omegaM = val;
        else if (key === 'sigma_8') this.sigma8 = val;
        else if (key === 'a_sn1') this.aSn1 = val;
        else if (key === 'a_sn2') this.aSn2 = val;
        else if (key === 'a_agn1') this.aAgn1 = val;
        else if (key === 'a_agn2') this.aAgn2 = val;
        else if (key === 'log10_m_halo') this.log10MHalo = val;
        else if (key === 'z') this.z = val;
        this.syncSliderReadouts();
        this.scheduleAnalysis();
      });
    });

    const card = this.el.querySelector('.camels-card');
    if (card && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openFlag) this.redrawAllPlots();
      });
    }
  }

  private resetFiducial(): void {
    this.omegaM = 0.30;
    this.sigma8 = 0.80;
    this.aSn1 = 1.0;
    this.aSn2 = 1.0;
    this.aAgn1 = 1.0;
    this.aAgn2 = 1.0;
    this.log10MHalo = 12.0;
    this.z = 0.0;
    this.syncSliderInputs();
    this.syncSliderReadouts();
    this.scheduleAnalysis();
  }

  private syncSliderInputs(): void {
    const map: Record<string, number> = {
      omega_m: this.omegaM,
      sigma_8: this.sigma8,
      a_sn1: this.aSn1,
      a_sn2: this.aSn2,
      a_agn1: this.aAgn1,
      a_agn2: this.aAgn2,
      log10_m_halo: this.log10MHalo,
      z: this.z,
    };
    for (const [k, v] of Object.entries(map)) {
      const inp = this.el.querySelector<HTMLInputElement>(`input[data-param="${k}"]`);
      if (inp) inp.value = String(v);
    }
  }

  private syncSliderReadouts(): void {
    const setVal = (key: string, txt: string) => {
      const el = this.el.querySelector(`[data-val="${key}"]`);
      if (el) el.textContent = txt;
    };
    setVal('omega_m', this.omegaM.toFixed(2));
    setVal('sigma_8', this.sigma8.toFixed(2));
    setVal('a_sn1', this.aSn1.toFixed(2));
    setVal('a_sn2', this.aSn2.toFixed(2));
    setVal('a_agn1', this.aAgn1.toFixed(2));
    setVal('a_agn2', this.aAgn2.toFixed(2));
    setVal('log10_m_halo', this.log10MHalo.toFixed(1));
    setVal('z', this.z.toFixed(1));
  }

  private buildPayload() {
    return {
      omega_m: this.omegaM,
      sigma_8: this.sigma8,
      a_sn1: this.aSn1,
      a_sn2: this.aSn2,
      a_agn1: this.aAgn1,
      a_agn2: this.aAgn2,
      log10_m_halo: this.log10MHalo,
      z: this.z,
      set_kind: this.setKind,
      n_radial: 36,
      n_k: 48,
    };
  }

  private scheduleAnalysis(): void {
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.runAnalysis();
    }, 70);
  }

  private async runAnalysis(): Promise<void> {
    if (this.destroyed) return;
    this.analyzeAbortController?.abort();
    const controller = new AbortController();
    this.analyzeAbortController = controller;
    const seq = ++this.reqSeq;
    this.statusEl.textContent = 'Computing...';
    try {
      const resp = await fetch(`${API_BASE}/api/camels/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildPayload()),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const res = (await resp.json()) as CamelsAnalyzeResult;
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      this.data = res;
      this.statusEl.textContent = `R₂₀₀c = ${res.params.r200c_kpc.toFixed(0)} kpc`;
      this.renderTable();
      this.redrawAllPlots();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      this.statusEl.textContent = 'Offline';
      this.opts.onNotify?.('CAMELS analysis failed', String(err));
    } finally {
      if (this.analyzeAbortController === controller) {
        this.analyzeAbortController = null;
      }
    }
  }

  private async exportData(format: 'csv' | 'latex'): Promise<void> {
    if (this.destroyed) return;
    this.exportAbortController?.abort();
    const controller = new AbortController();
    this.exportAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/camels/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format, params: this.buildPayload() }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = (await resp.json()) as { filename: string; content: string };
      if (this.destroyed || controller.signal.aborted) return;
      const blob = new Blob([payload.content], { type: 'text/plain;charset=utf-8' });
      triggerBlobDownload(blob, payload.filename);
      this.opts.onNotify?.('Exported CAMELS table', payload.filename);
    } catch (err) {
      if (this.destroyed || controller.signal.aborted) return;
      this.opts.onNotify?.('CAMELS export failed', String(err));
    } finally {
      if (this.exportAbortController === controller) {
        this.exportAbortController = null;
      }
    }
  }

  private suiteColor(id: string, isLight: boolean): string {
    if (id === 'illustris_tng') return isLight ? '#1d4ed8' : '#60a5fa';
    if (id === 'simba') return isLight ? '#9a3412' : '#fb923c';
    return isLight ? '#047857' : '#34d399';
  }

  private renderTable(): void {
    if (!this.data) return;
    const isLight = store.get().theme === 'light';
    this.tableBodyEl.innerHTML = this.data.suites
      .map((s) => {
        const sm = s.summary;
        const col = this.suiteColor(s.suite_id, isLight);
        return `
          <tr>
            <td><span class="camels-dot" style="background:${col}"></span>${escapeHtml(s.suite_label)}</td>
            <td class="mono">${sm.f_b_at_025_r200.toFixed(3)}</td>
            <td class="mono">${sm.f_b_at_r200.toFixed(3)}</td>
            <td class="mono">${sm.fc_ovi_r200.toFixed(3)}</td>
            <td class="mono">${sm.fc_mgii_r200.toFixed(3)}</td>
            <td class="mono">${sm.fc_civ_r200.toFixed(3)}</td>
            <td class="mono">${sm.pk_ratio_k5.toFixed(3)}</td>
          </tr>
        `;
      })
      .join('');
  }

  private redrawAllPlots(): void {
    if (!this.data) return;
    const isLight = store.get().theme === 'light';

    const fbSeries: PlotSeries[] = this.data.suites.map((s) => ({
      label: s.suite_label,
      color: this.suiteColor(s.suite_id, isLight),
      points: s.radial_profile.map((p) => ({ x: p.r_over_r200, y: p.f_b_over_fb_cosmic })),
    }));
    this.drawLinePlot(this.fbCanvas, fbSeries, {
      xLabel: 'r / R₂₀₀c',
      xLog: true,
      xMin: 0.05,
      xMax: 2.5,
      yMin: 0.0,
      yMax: 1.1,
      refY: 1.0,
      isLight,
    });

    let pkMin = Infinity;
    let pkMax = -Infinity;
    const pkSeries: PlotSeries[] = this.data.suites.map((s) => ({
      label: s.suite_label,
      color: this.suiteColor(s.suite_id, isLight),
      points: s.pk_suppression.map((p) => {
        if (p.pk_ratio < pkMin) pkMin = p.pk_ratio;
        if (p.pk_ratio > pkMax) pkMax = p.pk_ratio;
        return { x: p.k_hmpc, y: p.pk_ratio };
      }),
    }));
    const pkYMin = Number.isFinite(pkMin)
      ? Math.max(0.15, Math.min(0.45, Math.floor((pkMin - 0.05) * 20) / 20))
      : 0.2;
    const pkYMax = Number.isFinite(pkMax)
      ? Math.max(1.15, Math.ceil((pkMax + 0.05) * 20) / 20)
      : 1.15;
    this.drawLinePlot(this.pkCanvas, pkSeries, {
      xLabel: 'k (h Mpc⁻¹)',
      xLog: true,
      xMin: 0.05,
      xMax: 20.0,
      yMin: pkYMin,
      yMax: pkYMax,
      refY: 1.0,
      isLight,
    });

    let pMin = Infinity;
    let pMax = -Infinity;
    const pthSeries: PlotSeries[] = this.data.suites.map((s) => ({
      label: s.suite_label,
      color: this.suiteColor(s.suite_id, isLight),
      points: s.radial_profile.map((p) => {
        const y = Math.log10(Math.max(p.p_th_kev_cm3, 1e-12));
        if (y < pMin) pMin = y;
        if (y > pMax) pMax = y;
        return { x: p.r_over_r200, y };
      }),
    }));
    this.drawLinePlot(this.pthCanvas, pthSeries, {
      xLabel: 'r / R₂₀₀c',
      xLog: true,
      xMin: 0.05,
      xMax: 2.5,
      yMin: Math.floor(pMin - 0.3),
      yMax: Math.ceil(pMax + 0.3),
      isLight,
    });

    const fcSeries: PlotSeries[] = this.data.suites.map((s) => ({
      label: s.suite_label,
      color: this.suiteColor(s.suite_id, isLight),
      points: s.radial_profile.map((p) => ({
        x: p.r_over_r200,
        y: this.activeIon === 'ovi' ? p.fc_ovi : this.activeIon === 'mgii' ? p.fc_mgii : p.fc_civ,
      })),
    }));
    this.drawLinePlot(this.fcCanvas, fcSeries, {
      xLabel: 'r / R₂₀₀c',
      xLog: true,
      xMin: 0.05,
      xMax: 2.5,
      yMin: 0.0,
      yMax: 1.0,
      isLight,
    });
  }

  private drawLinePlot(
    canvas: HTMLCanvasElement,
    series: PlotSeries[],
    cfg: {
      xLabel: string;
      xLog: boolean;
      xMin: number;
      xMax: number;
      yMin: number;
      yMax: number;
      refY?: number;
      isLight: boolean;
    },
  ): void {
    const parent = canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(220, Math.floor(rect.width));
    const h = Math.max(145, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bg = cfg.isLight ? '#fcfcf9' : '#0f1117';
    const grid = cfg.isLight ? 'rgba(17, 19, 24, 0.10)' : 'rgba(255, 255, 255, 0.09)';
    const axis = cfg.isLight ? 'rgba(17, 19, 24, 0.35)' : 'rgba(255, 255, 255, 0.28)';
    const text = cfg.isLight ? '#1f2937' : '#d1d5db';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 44;
    const padR = 12;
    const padT = 10;
    const padB = 28;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const mapX = (x: number) => {
      if (cfg.xLog) {
        const lx = Math.log10(Math.max(x, 1e-6));
        const l0 = Math.log10(cfg.xMin);
        const l1 = Math.log10(cfg.xMax);
        return padL + ((lx - l0) / (l1 - l0)) * pw;
      }
      return padL + ((x - cfg.xMin) / (cfg.xMax - cfg.xMin)) * pw;
    };
    const mapY = (y: number) => {
      const clamped = Math.max(cfg.yMin, Math.min(cfg.yMax, y));
      return padT + ph - ((clamped - cfg.yMin) / (cfg.yMax - cfg.yMin)) * ph;
    };

    // Grid & ticks
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = text;

    const yTicks = 4;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= yTicks; i++) {
      const yv = cfg.yMin + (i / yTicks) * (cfg.yMax - cfg.yMin);
      const py = mapY(yv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillText(yv.toFixed(1), padL - 5, py);
    }

    const xTickVals = cfg.xMax > 10 ? [0.1, 1, 10] : [0.1, 0.5, 1, 2];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const xv of xTickVals) {
      if (xv < cfg.xMin || xv > cfg.xMax) continue;
      const px = mapX(xv);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillText(String(xv), px, padT + ph + 4);
    }

    // Reference unity line
    if (cfg.refY !== undefined && cfg.refY >= cfg.yMin && cfg.refY <= cfg.yMax) {
      const ry = mapY(cfg.refY);
      ctx.save();
      ctx.strokeStyle = axis;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, ry);
      ctx.lineTo(padL + pw, ry);
      ctx.stroke();
      ctx.restore();
    }

    // Axes box
    ctx.strokeStyle = axis;
    ctx.strokeRect(padL, padT, pw, ph);

    // Curves
    for (const s of series) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      s.points.forEach((pt, idx) => {
        const px = mapX(pt.x);
        const py = mapY(pt.y);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // Axis labels
    ctx.fillStyle = text;
    ctx.font = '10px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(cfg.xLabel, padL + pw / 2, h - 2);
  }

  destroy(): void {
    this.destroyed = true;
    this.close({ silent: true });
    this.abortPendingRequests();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
