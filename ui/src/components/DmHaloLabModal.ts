import '../styles/dm-halo-lab-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { UI_SANS } from '../utils/typography';
export type DmSourcePresetId =
  | 'tng50_mw_nfw'
  | 'fire2_cored_dwarf'
  | 'sparc_hsb_spiral'
  | 'active'
  | 'sparc_ddo154'
  | 'sparc_ngc3198'
  | 'sparc_ngc2403'
  | 'sparc_ugc128'
  | 'sparc_ngc6503'
  | 'uploaded';

export type DmLabViewMode = 'overview' | 'rotcurve' | 'rar' | 'cuspcore';
export type DmDensitySubMode = 'density' | 'diagnostics';
export type DmModelSelectorId = 'best' | 'nfw' | 'einasto' | 'core_nfw' | 'burkert';

interface DecomposedCurvePoint {
  r_kpc: number;
  v_obs_kms: number;
  v_err_kms: number;
  v_gas_kms: number;
  v_disk_scaled_kms: number;
  v_bulge_scaled_kms: number;
  v_bar_kms: number;
  v_dm_inferred_kms: number;
  f_bar: number;
  f_dm: number;
  rho_dm_emp_msun_kpc3: number | null;
}

interface FitParamEstimate {
  name: string;
  symbol: string;
  unit: string;
  value: number;
  sigma: number;
}

interface DmModelFit {
  kind: string;
  id: 'nfw' | 'einasto' | 'core_nfw' | 'burkert';
  label: string;
  short_label: string;
  num_params: number;
  n_data: number;
  dof: number;
  chi2: number;
  chi2_red: number;
  aic: number;
  bic: number;
  delta_aic_vs_nfw: number;
  delta_bic_vs_nfw: number;
  is_bic_winner: boolean;
  evidence_vs_nfw: string;
  m200c_msun: number;
  log10_m200c: number;
  c200c: number;
  r200c_kpc: number;
  rs_kpc: number;
  r_core_kpc: number | null;
  n_core: number | null;
  alpha_einasto: number | null;
  v_max_kms: number;
  alpha_in: number;
  cusp_core_class: string;
  f_dm_re: number;
  c200_offset_dex: number;
  params: FitParamEstimate[];
  v_dm_at_data_kms: number[];
  v_tot_at_data_kms: number[];
  v_res_at_data_kms: number[];
  r_grid_kpc: number[];
  v_dm_grid_kms: number[];
  v_tot_grid_kms: number[];
  rho_dm_grid_msun_kpc3: number[];
}

interface RarDataPoint {
  r_kpc: number;
  g_bar_ms2: number;
  g_obs_ms2: number;
  g_rar_pred_ms2: number;
  log10_g_bar: number;
  log10_g_obs: number;
  log10_g_rar: number;
  residual_dex: number;
  sigma_log_g_obs: number;
}

interface SparcRarBin {
  log10_g_bar: number;
  log10_g_obs_med: number;
  scatter_dex: number;
}

interface RarCurvePoint {
  log10_g_bar: number;
  log10_g_rar: number;
  log10_g_rar_hi: number;
  log10_g_rar_lo: number;
}

interface RarResult {
  g_dagger_ms2: number;
  points: RarDataPoint[];
  mean_residual_dex: number;
  rms_residual_dex: number;
  sparc_binned: SparcRarBin[];
  mcgaugh16_curve: RarCurvePoint[];
}

interface RelationPoint {
  x: number;
  y: number;
  y_lo: number;
  y_hi: number;
}

interface DmHaloApiResponse {
  source: string;
  source_id: string;
  galaxy_name: string;
  redshift: number;
  upsilon_disk: number;
  upsilon_bulge: number;
  r_eff_kpc: number;
  m_star_msun: number;
  m_gas_msun: number;
  v_flat_kms: number;
  f_dm_re_best: number;
  best_model_id: string;
  best_model_label: string;
  best_alpha_in: number;
  best_cusp_core_class: string;
  best_delta_bic_vs_nfw: number;
  decomposed: DecomposedCurvePoint[];
  models: DmModelFit[];
  rar: RarResult;
  di_cintio14_curve: RelationPoint[];
  dutton_maccio14_curve: RelationPoint[];
  provenance: string;
  elapsed_ms: number;
  csv: string;
  apj_latex: string;
}

export interface DmHaloLabModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


function modelColor(id: string, isLight: boolean): string {
  switch (id) {
    case 'nfw':
      return isLight ? '#0284c7' : '#38bdf8';
    case 'einasto':
      return isLight ? '#7c3aed' : '#c084fc';
    case 'core_nfw':
      return isLight ? '#047857' : '#34d399';
    case 'burkert':
      return isLight ? '#c2410c' : '#fb923c';
    default:
      return isLight ? '#0f172a' : '#f8fafc';
  }
}

function modelDash(id: string): number[] {
  switch (id) {
    case 'nfw':
      return [];
    case 'einasto':
      return [6, 3];
    case 'core_nfw':
      return [];
    case 'burkert':
      return [2.5, 3];
    default:
      return [];
  }
}

function lerpColorHex(tRaw: number, isLight: boolean): string {
  const t = Math.max(0, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0));
  // Inner radius (warm amber/gold) -> outer radius (cool cyan/indigo)
  const a = isLight ? [194, 65, 12] : [251, 191, 36];
  const b = isLight ? [3, 105, 161] : [56, 189, 248];
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}

export class DmHaloLabModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: DmHaloLabModalOptions;

  private openState = false;
  private source: DmSourcePresetId = 'fire2_cored_dwarf';
  private viewMode: DmLabViewMode = 'overview';
  private densitySubMode: DmDensitySubMode = 'density';
  private activeModelId: DmModelSelectorId = 'best';
  private macroRMaxKpc: number | null = null;
  private upsilonDisk = 0.5;
  private upsilonBulge = 0.7;
  private uploadedTableText: string | null = null;
  private uploadedName = 'Uploaded SPARC Galaxy';

  private data: DmHaloApiResponse | null = null;
  private hoverRotIdx: number | null = null;
  private hoverRarIdx: number | null = null;

  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private mlDebounceTimer: number | null = null;

  private statusEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private sourceSelectEl!: HTMLSelectElement;
  private fileInputEl!: HTMLInputElement;
  private uDiskSliderEl!: HTMLInputElement;
  private uDiskValEl!: HTMLElement;
  private uBulgeSliderEl!: HTMLInputElement;
  private uBulgeValEl!: HTMLElement;

  private rotCanvasEl!: HTMLCanvasElement;
  private rotReadoutEl!: HTMLElement;
  private rotLegendEl!: HTMLElement;

  private rhoCanvasEl!: HTMLCanvasElement;
  private rhoReadoutEl!: HTMLElement;
  private rhoBadgeEl!: HTMLElement;
  private rhoTitleEl!: HTMLElement;

  private rarCanvasEl!: HTMLCanvasElement;
  private rarReadoutEl!: HTMLElement;

  private scoreTbodyEl!: HTMLElement;
  private scoreReadoutEl!: HTMLElement;
  private scoreFootEl!: HTMLElement;

  private rotPlotBox = { x: 54, y: 16, w: 200, h: 140, rMax: 20, vMax: 200 };
  private rarPlotBox = { x: 56, y: 16, w: 200, h: 140, xMin: -12.5, xMax: -8.3, yMin: -12.0, yMax: -8.3 };

  private unsubStore: (() => void) | null = null;
  private ro: ResizeObserver | null = null;

  constructor(opts: DmHaloLabModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'dm-halo-lab-modal';
    this.el.className = 'modal-backdrop dmh-backdrop';
    this.el.setAttribute('data-dm-halo-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.redrawAll();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="dmh-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-dm-halo-title"
        tabindex="-1"
        data-dmh-dialog
      >
        <div class="dmh-header">
          <div class="dmh-header-left">
            <span class="dmh-header-icon">${iconSvg('scatter', 15)}</span>
            <h2 id="cgs-dm-halo-title" class="dmh-title">Dark Matter Halo &amp; SPARC Lab</h2>
            <span class="dmh-status mono" data-slot="dmh-status" role="status" aria-live="polite">Ready</span>
          </div>

          <div class="dmh-header-controls">
            <select class="dmh-select" data-slot="dmh-source" aria-label="Galaxy halo preset or SPARC benchmark">
              <option value="fire2_cored_dwarf" selected>FIRE-2 Cored Dwarf</option>
              <option value="tng50_mw_nfw">TNG50 MW Cuspy NFW</option>
              <option value="sparc_hsb_spiral">SPARC HSB Spiral</option>
              <option value="active">Active Snapshot</option>
              <option value="sparc_ddo154">SPARC: DDO 154 (Dwarf)</option>
              <option value="sparc_ngc3198">SPARC: NGC 3198 (Spiral)</option>
              <option value="sparc_ngc2403">SPARC: NGC 2403 (Spiral)</option>
              <option value="sparc_ugc128">SPARC: UGC 128 (LSB)</option>
              <option value="sparc_ngc6503">SPARC: NGC 6503 (Spiral)</option>
            </select>

            <div class="dmh-seg-group" role="group" aria-label="Dark matter lab workspace view">
              <button type="button" class="dmh-seg-btn active" data-dmh-view="overview" aria-pressed="true">4-Panel</button>
              <button type="button" class="dmh-seg-btn" data-dmh-view="rotcurve" aria-pressed="false">Rot. Curve</button>
              <button type="button" class="dmh-seg-btn" data-dmh-view="rar" aria-pressed="false">RAR</button>
              <button type="button" class="dmh-seg-btn" data-dmh-view="cuspcore" aria-pressed="false">Cusp–Core</button>
            </div>

            <input type="file" accept=".dat,.txt,.csv" data-slot="dmh-file-input" hidden />
            <button type="button" class="dmh-action-btn dmh-action-secondary" data-dmh-upload data-tooltip="Upload a SPARC _rotmod.dat or CSV rotation curve">
              <span>SPARC File</span>
            </button>
            <button type="button" class="dmh-action-btn dmh-action-secondary" data-dmh-csv data-tooltip="Export halo model scorecard, rotation curve and RAR as CSV">
              <span>CSV</span>
            </button>
            <button type="button" class="dmh-action-btn" data-dmh-latex data-tooltip="Copy ApJ LaTeX deluxetable comparison to clipboard">
              <span>LaTeX</span>
            </button>
            <button type="button" class="icon-btn" data-dmh-close aria-label="Close Dark Matter Halo and SPARC Lab" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="dmh-control-strip">
          <div class="dmh-ml-controls" role="group" aria-label="Stellar mass-to-light ratio controls">
            <label class="dmh-slider-wrap" data-tooltip="3.6 micron stellar disk mass-to-light ratio (default 0.50 Msun/Lsun, Lelli+16)">
              <span class="dmh-slider-label">${formatMathHtml('$Υ_{\\mathrm{disk}}$')}</span>
              <input
                type="range"
                class="dmh-slider"
                data-slot="dmh-udisk-slider"
                min="0.10"
                max="1.20"
                step="0.05"
                value="0.50"
                aria-label="Disk stellar mass-to-light ratio"
              />
              <span class="dmh-slider-val mono" data-slot="dmh-udisk-val">0.50</span>
            </label>
            <label class="dmh-slider-wrap" data-tooltip="3.6 micron stellar bulge mass-to-light ratio (default 0.70 Msun/Lsun, Lelli+16)">
              <span class="dmh-slider-label">${formatMathHtml('$Υ_{\\mathrm{bulge}}$')}</span>
              <input
                type="range"
                class="dmh-slider"
                data-slot="dmh-ubulge-slider"
                min="0.10"
                max="1.40"
                step="0.05"
                value="0.70"
                aria-label="Bulge stellar mass-to-light ratio"
              />
              <span class="dmh-slider-val mono" data-slot="dmh-ubulge-val">0.70</span>
            </label>
          </div>

          <div class="dmh-kpi-strip" data-slot="dmh-kpi-strip"></div>
        </div>

        <div class="dmh-grid mode-overview" data-slot="dmh-grid">
          <!-- Panel 1: Rotation Curve Decomposition -->
          <section class="dmh-panel" data-dmh-panel="rotcurve" aria-label="Rotation Curve Mass-Model Decomposition">
            <div class="dmh-panel-head">
              <div class="dmh-panel-head-left">
                <span class="dmh-panel-title">${formatMathHtml('Rotation Curve $V(R)$')}</span>
                <div class="dmh-mini-seg" role="group" aria-label="Overlay DM halo model">
                  <button type="button" class="dmh-mini-btn active" data-dmh-model="best" aria-pressed="true">Best</button>
                  <button type="button" class="dmh-mini-btn" data-dmh-model="nfw" aria-pressed="false">NFW</button>
                  <button type="button" class="dmh-mini-btn" data-dmh-model="einasto" aria-pressed="false">Einasto</button>
                  <button type="button" class="dmh-mini-btn" data-dmh-model="core_nfw" aria-pressed="false">Core-NFW</button>
                  <button type="button" class="dmh-mini-btn" data-dmh-model="burkert" aria-pressed="false">Burkert</button>
                </div>
              </div>
              <span class="dmh-panel-readout mono" data-slot="dmh-rot-readout">Hover radius to inspect</span>
            </div>
            <div class="dmh-canvas-wrap">
              <canvas role="img" class="dmh-canvas" data-slot="dmh-rot-canvas" aria-label="Dm Halo Lab dmh rot plot"></canvas>
            </div>
            <div class="dmh-panel-foot" data-slot="dmh-rot-legend"></div>
          </section>

          <!-- Panel 2: DM Density Profile & Cusp-Core / c-M -->
          <section class="dmh-panel" data-dmh-panel="density" aria-label="Dark Matter Density Profile and Cusp-Core Diagnostic">
            <div class="dmh-panel-head">
              <div class="dmh-panel-head-left">
                <span class="dmh-panel-title" data-slot="dmh-rho-title">${formatMathHtml('DM Density Profile $\\rho_{\\mathrm{DM}}(r)$')}</span>
                <div class="dmh-mini-seg" role="group" aria-label="Density panel mode">
                  <button type="button" class="dmh-mini-btn active" data-dmh-rhomode="density" aria-pressed="true">${formatMathHtml('$\\rho_{\\mathrm{DM}}(r)$')}</button>
                  <button type="button" class="dmh-mini-btn" data-dmh-rhomode="diagnostics" aria-pressed="false">${formatMathHtml('$\\alpha_{\\mathrm{in}}$ & $c$–$M$')}</button>
                </div>
                <span class="dmh-cusp-badge" data-slot="dmh-rho-badge"></span>
              </div>
              <span class="dmh-panel-readout mono" data-slot="dmh-rho-readout">NFW vs Einasto vs Core-NFW vs Burkert</span>
            </div>
            <div class="dmh-canvas-wrap">
              <canvas role="img" class="dmh-canvas" data-slot="dmh-rho-canvas" aria-label="Dm Halo Lab dmh rho plot"></canvas>
            </div>
          </section>

          <!-- Panel 3: SPARC Radial Acceleration Relation (RAR) -->
          <section class="dmh-panel" data-dmh-panel="rar" aria-label="SPARC Radial Acceleration Relation">
            <div class="dmh-panel-head">
              <div class="dmh-panel-head-left">
                <span class="dmh-panel-title">${formatMathHtml('SPARC Radial Acceleration Relation ($g_{\\mathrm{obs}}$ vs $g_{\\mathrm{bar}}$)')}</span>
              </div>
              <span class="dmh-panel-readout mono" data-slot="dmh-rar-readout">McGaugh+16 empirical locus</span>
            </div>
            <div class="dmh-canvas-wrap">
              <canvas role="img" class="dmh-canvas" data-slot="dmh-rar-canvas" aria-label="Dm Halo Lab dmh rar plot"></canvas>
            </div>
          </section>

          <!-- Panel 4: Model Comparison Scorecard -->
          <section class="dmh-panel" data-dmh-panel="scorecard" aria-label="Dark Matter Halo Model Selection Scorecard">
            <div class="dmh-panel-head">
              <div class="dmh-panel-head-left">
                <span class="dmh-panel-title">${formatMathHtml('Model Comparison Scorecard ($\\chi^2_\\nu$, AIC, BIC)')}</span>
              </div>
              <span class="dmh-panel-readout mono" data-slot="dmh-score-readout">Click model row to highlight</span>
            </div>
            <div class="dmh-table-scroll">
              <table class="dmh-score-table">
                <thead>
                  <tr>
                    <th>Model</th>
                    <th>${formatMathHtml('$\\log_{10} M_{200c}$')}</th>
                    <th>${formatMathHtml('$c_{200c}$')}</th>
                    <th>${formatMathHtml('$r_c$ [kpc]')}</th>
                    <th>${formatMathHtml('$\\alpha_{\\mathrm{in}}$')}</th>
                    <th>${formatMathHtml('$f_{\\mathrm{DM}}(<R_e)$')}</th>
                    <th>${formatMathHtml('$\\chi^2_\\nu$')}</th>
                    <th>AIC</th>
                    <th>BIC</th>
                    <th>${formatMathHtml('$\\Delta\\mathrm{BIC}$')}</th>
                  </tr>
                </thead>
                <tbody data-slot="dmh-score-tbody"></tbody>
              </table>
            </div>
            <div class="dmh-score-foot" data-slot="dmh-score-foot"></div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="dmh-status"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="dmh-kpi-strip"]')!;
    this.gridEl = this.el.querySelector('[data-slot="dmh-grid"]')!;
    this.sourceSelectEl = this.el.querySelector('[data-slot="dmh-source"]')!;
    this.fileInputEl = this.el.querySelector('[data-slot="dmh-file-input"]')!;
    this.uDiskSliderEl = this.el.querySelector('[data-slot="dmh-udisk-slider"]')!;
    this.uDiskValEl = this.el.querySelector('[data-slot="dmh-udisk-val"]')!;
    this.uBulgeSliderEl = this.el.querySelector('[data-slot="dmh-ubulge-slider"]')!;
    this.uBulgeValEl = this.el.querySelector('[data-slot="dmh-ubulge-val"]')!;

    this.rotCanvasEl = this.el.querySelector('[data-slot="dmh-rot-canvas"]')!;
    this.rotReadoutEl = this.el.querySelector('[data-slot="dmh-rot-readout"]')!;
    this.rotLegendEl = this.el.querySelector('[data-slot="dmh-rot-legend"]')!;

    this.rhoCanvasEl = this.el.querySelector('[data-slot="dmh-rho-canvas"]')!;
    this.rhoReadoutEl = this.el.querySelector('[data-slot="dmh-rho-readout"]')!;
    this.rhoBadgeEl = this.el.querySelector('[data-slot="dmh-rho-badge"]')!;
    this.rhoTitleEl = this.el.querySelector('[data-slot="dmh-rho-title"]')!;

    this.rarCanvasEl = this.el.querySelector('[data-slot="dmh-rar-canvas"]')!;
    this.rarReadoutEl = this.el.querySelector('[data-slot="dmh-rar-readout"]')!;

    this.scoreTbodyEl = this.el.querySelector('[data-slot="dmh-score-tbody"]')!;
    this.scoreReadoutEl = this.el.querySelector('[data-slot="dmh-score-readout"]')!;
    this.scoreFootEl = this.el.querySelector('[data-slot="dmh-score-foot"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    this.el.querySelector('[data-dmh-close]')?.addEventListener('click', () => this.close());

    this.sourceSelectEl.addEventListener('change', () => {
      const val = this.sourceSelectEl.value as DmSourcePresetId;
      this.source = val;
      if (val !== 'uploaded') {
        this.uploadedTableText = null;
      }
      uisfx.play('click');
      void this.fetchAnalysis();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-dmh-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-dmh-view') as DmLabViewMode;
        if (!mode || mode === this.viewMode) return;
        this.viewMode = mode;
        if (mode === 'cuspcore') {
          this.densitySubMode = 'diagnostics';
        } else if (mode === 'overview') {
          this.densitySubMode = 'density';
        }
        uisfx.play('click');
        this.applyViewMode();
        this.redrawAll();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-dmh-model]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mid = btn.getAttribute('data-dmh-model') as DmModelSelectorId;
        if (!mid) return;
        this.activeModelId = mid;
        uisfx.play('click');
        this.syncModelButtons();
        this.renderScorecard();
        this.redrawAll();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-dmh-rhomode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sub = btn.getAttribute('data-dmh-rhomode') as DmDensitySubMode;
        if (!sub || sub === this.densitySubMode) return;
        this.densitySubMode = sub;
        uisfx.play('click');
        this.syncDensityButtons();
        this.drawDensityOrDiagnostics();
      });
    });

    const onMlSlide = () => {
      this.upsilonDisk = Number(this.uDiskSliderEl.value) || 0.5;
      this.upsilonBulge = Number(this.uBulgeSliderEl.value) || 0.7;
      this.uDiskValEl.textContent = this.upsilonDisk.toFixed(2);
      this.uBulgeValEl.textContent = this.upsilonBulge.toFixed(2);
      if (this.mlDebounceTimer !== null) {
        window.clearTimeout(this.mlDebounceTimer);
      }
      this.mlDebounceTimer = window.setTimeout(() => {
        this.mlDebounceTimer = null;
        void this.fetchAnalysis();
      }, 140);
    };
    this.uDiskSliderEl.addEventListener('input', onMlSlide);
    this.uBulgeSliderEl.addEventListener('input', onMlSlide);

    this.el.querySelector('[data-dmh-upload]')?.addEventListener('click', () => {
      this.fileInputEl.click();
    });

    this.fileInputEl.addEventListener('change', () => {
      const file = this.fileInputEl.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = typeof reader.result === 'string' ? reader.result : '';
        if (!text.trim()) return;
        this.uploadedTableText = text;
        this.uploadedName = file.name.replace(/\.(dat|csv|txt)$/i, '');
        this.source = 'uploaded';
        this.opts.onNotify?.('Loaded SPARC rotation curve', file.name);
        void this.fetchAnalysis();
      };
      reader.readAsText(file);
      this.fileInputEl.value = '';
    });

    this.el.querySelector('[data-dmh-csv]')?.addEventListener('click', () => this.exportCsv());
    this.el.querySelector('[data-dmh-latex]')?.addEventListener('click', () => void this.copyLatex());

    // Hover interactions on Rotation Curve canvas
    this.rotCanvasEl.addEventListener('mousemove', (e) => {
      if (!this.data || this.data.decomposed.length === 0) return;
      const rect = this.rotCanvasEl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const box = this.rotPlotBox;
      if (mx < box.x || mx > box.x + box.w) {
        if (this.hoverRotIdx !== null) {
          this.hoverRotIdx = null;
          this.drawRotationCurve();
        }
        return;
      }
      const rMouse = ((mx - box.x) / Math.max(1, box.w)) * box.rMax;
      let bestI = 0;
      let bestDist = Infinity;
      this.data.decomposed.forEach((p, idx) => {
        const d = Math.abs(p.r_kpc - rMouse);
        if (d < bestDist) {
          bestDist = d;
          bestI = idx;
        }
      });
      if (bestI !== this.hoverRotIdx) {
        this.hoverRotIdx = bestI;
        this.drawRotationCurve();
      }
    });

    this.rotCanvasEl.addEventListener('mouseleave', () => {
      if (this.hoverRotIdx !== null) {
        this.hoverRotIdx = null;
        this.drawRotationCurve();
      }
    });

    // Hover interactions on RAR canvas
    this.rarCanvasEl.addEventListener('mousemove', (e) => {
      if (!this.data || this.data.rar.points.length === 0) return;
      const rect = this.rarCanvasEl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const box = this.rarPlotBox;
      let bestI: number | null = null;
      let bestD2 = 22 * 22;
      this.data.rar.points.forEach((p, idx) => {
        const px = box.x + ((p.log10_g_bar - box.xMin) / (box.xMax - box.xMin)) * box.w;
        const py = box.y + (1 - (p.log10_g_obs - box.yMin) / (box.yMax - box.yMin)) * box.h;
        const d2 = (mx - px) * (mx - px) + (my - py) * (my - py);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestI = idx;
        }
      });
      if (bestI !== this.hoverRarIdx) {
        this.hoverRarIdx = bestI;
        this.drawRarPanel();
      }
    });

    this.rarCanvasEl.addEventListener('mouseleave', () => {
      if (this.hoverRarIdx !== null) {
        this.hoverRarIdx = null;
        this.drawRarPanel();
      }
    });

    const dialog = this.el.querySelector<HTMLElement>('[data-dmh-dialog]');
    if (dialog) {
      this.ro = new ResizeObserver(() => {
        if (this.openState) this.redrawAll();
      });
      this.ro.observe(dialog);
    }
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(preset?: DmSourcePresetId): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (preset) {
      this.source = preset;
      this.sourceSelectEl.value = preset;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.applyViewMode();
    void this.fetchAnalysis();
  }

  /** Apply recorded macro parameters (profile_model, r_max_kpc) and recompute. */
  public applyMacroParams(params: { profileModel?: string; rMaxKpc?: number }): void {
    if (typeof params.profileModel === 'string' && params.profileModel.trim()) {
      const norm = params.profileModel.trim().toLowerCase();
      const mapped: DmModelSelectorId =
        norm === 'nfw'
          ? 'nfw'
          : norm === 'einasto'
            ? 'einasto'
            : norm === 'core_nfw' || norm === 'cored' || norm === 'dc14'
              ? 'core_nfw'
              : norm === 'burkert'
                ? 'burkert'
                : 'best';
      this.activeModelId = mapped;
      this.syncModelButtons();
    }
    if (typeof params.rMaxKpc === 'number' && Number.isFinite(params.rMaxKpc) && params.rMaxKpc > 0) {
      this.macroRMaxKpc = params.rMaxKpc;
    }
    if (this.openState) {
      void this.fetchAnalysis();
    }
  }

  public close(opts?: { silent?: boolean }): void {
    if (this.mlDebounceTimer !== null) {
      window.clearTimeout(this.mlDebounceTimer);
      this.mlDebounceTimer = null;
    }
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (this.abortCtrl) {
      this.abortCtrl.abort();
      this.abortCtrl = null;
    }
    if (!opts?.silent) {
      uisfx.play('popover-close');
      this.opts.onClose?.();
    }
  }

  public destroy(): void {
    if (this.mlDebounceTimer !== null) {
      window.clearTimeout(this.mlDebounceTimer);
      this.mlDebounceTimer = null;
    }
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unsubStore?.();
    this.ro?.disconnect();
    this.abortCtrl?.abort();
  }

  private applyViewMode(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-dmh-view]').forEach((b) => {
      const active = b.getAttribute('data-dmh-view') === this.viewMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });

    this.gridEl.className = `dmh-grid mode-${this.viewMode}`;
    const pRot = this.el.querySelector<HTMLElement>('[data-dmh-panel="rotcurve"]')!;
    const pRho = this.el.querySelector<HTMLElement>('[data-dmh-panel="density"]')!;
    const pRar = this.el.querySelector<HTMLElement>('[data-dmh-panel="rar"]')!;
    const pScore = this.el.querySelector<HTMLElement>('[data-dmh-panel="scorecard"]')!;

    if (this.viewMode === 'overview') {
      pRot.hidden = false;
      pRho.hidden = false;
      pRar.hidden = false;
      pScore.hidden = false;
    } else if (this.viewMode === 'rotcurve') {
      pRot.hidden = false;
      pRho.hidden = true;
      pRar.hidden = true;
      pScore.hidden = false;
    } else if (this.viewMode === 'rar') {
      pRot.hidden = true;
      pRho.hidden = true;
      pRar.hidden = false;
      pScore.hidden = false;
    } else {
      pRot.hidden = true;
      pRho.hidden = false;
      pRar.hidden = true;
      pScore.hidden = false;
    }
    this.syncDensityButtons();
  }

  private syncModelButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-dmh-model]').forEach((b) => {
      const active = b.getAttribute('data-dmh-model') === this.activeModelId;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  }

  private syncDensityButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-dmh-rhomode]').forEach((b) => {
      const active = b.getAttribute('data-dmh-rhomode') === this.densitySubMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    this.rhoTitleEl.innerHTML =
      this.densitySubMode === 'density'
        ? formatMathHtml('DM Density Profile $\\rho_{\\mathrm{DM}}(r)$')
        : formatMathHtml('Cusp–Core $\\alpha_{\\mathrm{in}}$ & $c_{200c}$–$M_{200c}$');
  }

  private selectedModel(): DmModelFit | null {
    if (!this.data || this.data.models.length === 0) return null;
    if (this.activeModelId === 'best') {
      return this.data.models.find((m) => m.is_bic_winner) ?? this.data.models[0];
    }
    return this.data.models.find((m) => m.id === this.activeModelId) ?? this.data.models[0];
  }

  private async fetchAnalysis(): Promise<void> {
    const seq = ++this.reqSeq;
    if (this.abortCtrl) this.abortCtrl.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    this.statusEl.textContent = 'Fitting 4 DM profiles...';
    const payload: Record<string, unknown> = {
      source: this.source,
      upsilon_disk: this.upsilonDisk,
      upsilon_bulge: this.upsilonBulge,
      ...(this.macroRMaxKpc !== null ? { r_max_kpc: this.macroRMaxKpc } : {}),
    };
    if (this.source === 'uploaded' && this.uploadedTableText) {
      payload.sparc_table_text = this.uploadedTableText;
      payload.name = this.uploadedName;
    }

    try {
      const resp = await fetch(`${API_BASE}/api/dm-halos/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
        throw new Error(err.error || `HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as DmHaloApiResponse;
      if (seq !== this.reqSeq) return;
      this.data = json;
      this.statusEl.textContent = `${json.decomposed.length} pts\u2003${json.elapsed_ms.toFixed(1)} ms`;
      this.renderKpis();
      this.renderScorecard();
      this.renderRotLegend();
      this.redrawAll();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = 'Fit error';
      this.opts.onNotify?.('DM Halo fit failed', msg);
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d) return;
    const best = d.models.find((m) => m.is_bic_winner) ?? d.models[0];
    const cuspTone =
      d.best_cusp_core_class === 'Core'
        ? 'dmh-tone-core'
        : d.best_cusp_core_class === 'Shallow Core'
          ? 'dmh-tone-shallow'
          : 'dmh-tone-cusp';

    const deltaSign = d.best_delta_bic_vs_nfw <= 0 ? '' : '+';
    const deltaText =
      best.id === 'nfw'
        ? 'NFW Baseline'
        : `${deltaSign}${d.best_delta_bic_vs_nfw.toFixed(1)} vs NFW`;

    this.kpiStripEl.innerHTML = `
      <div class="dmh-kpi-card">
        <span class="dmh-kpi-label">BIC Winner</span>
        <span class="dmh-kpi-val">${escapeHtml(best.short_label)} (${escapeHtml(deltaText)})</span>
      </div>
      <div class="dmh-kpi-card">
        <span class="dmh-kpi-label">${formatMathHtml('Inner Slope $\\alpha_{\\mathrm{in}}$')}</span>
        <span class="dmh-kpi-val ${cuspTone}">${d.best_alpha_in.toFixed(2)} (${escapeHtml(d.best_cusp_core_class)})</span>
      </div>
      <div class="dmh-kpi-card">
        <span class="dmh-kpi-label">${formatMathHtml('$\\log_{10} M_{200c}$ / $c_{200c}$')}</span>
        <span class="dmh-kpi-val">${best.log10_m200c.toFixed(2)} / ${best.c200c.toFixed(1)}</span>
      </div>
      <div class="dmh-kpi-card">
        <span class="dmh-kpi-label">${formatMathHtml('$f_{\\mathrm{DM}}(<R_e)$')}</span>
        <span class="dmh-kpi-val">${(d.f_dm_re_best * 100).toFixed(1)}%</span>
      </div>
      <div class="dmh-kpi-card">
        <span class="dmh-kpi-label">RAR RMS Scatter</span>
        <span class="dmh-kpi-val">${d.rar.rms_residual_dex.toFixed(3)} dex</span>
      </div>
    `;

    this.rhoBadgeEl.className = `dmh-cusp-badge ${cuspTone}`;
    this.rhoBadgeEl.innerHTML = formatMathHtml(
      `$\\alpha_{\\mathrm{in}} = ${d.best_alpha_in.toFixed(2)}$ (${d.best_cusp_core_class})`,
    );
  }

  private renderRotLegend(): void {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const sel = this.selectedModel();
    const selColor = sel ? modelColor(sel.id, isLight) : isLight ? '#047857' : '#34d399';
    const items: Array<[string, string]> = [
      [isLight ? '#0f172a' : '#f8fafc', formatMathHtml('$V_{\\mathrm{obs}}$')],
      [selColor, formatMathHtml(`$V_{\\mathrm{tot}}$ (${sel?.short_label ?? 'Best'})`)],
      [isLight ? '#7c3aed' : '#a78bfa', formatMathHtml('$V_{\\mathrm{DM}}$')],
      [isLight ? '#b45309' : '#fbbf24', formatMathHtml('$V_{\\mathrm{disk}}$')],
      [isLight ? '#be123c' : '#fb7185', formatMathHtml('$V_{\\mathrm{bulge}}$')],
      [isLight ? '#0284c7' : '#38bdf8', formatMathHtml('$V_{\\mathrm{gas}}$')],
    ];
    this.rotLegendEl.innerHTML = items
      .map(
        ([col, label]) =>
          `<span class="dmh-legend-pill"><span class="dmh-swatch" style="background:${col}"></span>${label}</span>`,
      )
      .join('');
  }

  private renderScorecard(): void {
    const d = this.data;
    if (!d) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const sel = this.selectedModel();
    const best = d.models.find((m) => m.is_bic_winner) ?? d.models[0];

    this.scoreReadoutEl.textContent = `Winner: ${best.short_label} (${best.evidence_vs_nfw})`;

    this.scoreTbodyEl.innerHTML = d.models
      .map((m) => {
        const col = modelColor(m.id, isLight);
        const isSel = sel?.id === m.id;
        const rcStr = m.r_core_kpc != null ? m.r_core_kpc.toFixed(2) : '—';
        const dBicStr =
          m.id === 'nfw'
            ? '0.0'
            : `${m.delta_bic_vs_nfw > 0 ? '+' : ''}${m.delta_bic_vs_nfw.toFixed(1)}`;
        const dBicCls =
          m.delta_bic_vs_nfw <= -6.0
            ? 'dmh-bic-good'
            : m.delta_bic_vs_nfw >= 6.0
              ? 'dmh-bic-bad'
              : 'dmh-bic-mid';
        const winBadge = m.is_bic_winner
          ? '<span class="dmh-win-pill">BIC BEST</span>'
          : '';
        return `
          <tr class="dmh-score-row ${isSel ? 'selected' : ''} ${m.is_bic_winner ? 'winner' : ''}" data-dmh-row="${m.id}">
            <td>
              <span class="dmh-model-cell">
                <span class="dmh-swatch" style="background:${col}"></span>
                <strong>${escapeHtml(m.short_label)}</strong>
                ${winBadge}
              </span>
            </td>
            <td class="mono">${m.log10_m200c.toFixed(2)}</td>
            <td class="mono">${m.c200c.toFixed(1)}</td>
            <td class="mono">${rcStr}</td>
            <td class="mono">${m.alpha_in.toFixed(2)}</td>
            <td class="mono">${(m.f_dm_re * 100).toFixed(0)}%</td>
            <td class="mono">${m.chi2_red.toFixed(2)}</td>
            <td class="mono">${m.aic.toFixed(1)}</td>
            <td class="mono">${m.bic.toFixed(1)}</td>
            <td class="mono ${dBicCls}">${dBicStr}</td>
          </tr>
        `;
      })
      .join('');

    this.scoreTbodyEl.querySelectorAll<HTMLTableRowElement>('[data-dmh-row]').forEach((row) => {
      row.addEventListener('click', () => {
        const mid = row.getAttribute('data-dmh-row') as DmModelSelectorId;
        if (!mid) return;
        this.activeModelId = mid;
        uisfx.play('click');
        this.syncModelButtons();
        this.renderScorecard();
        this.renderRotLegend();
        this.redrawAll();
      });
    });

    // Bottom evidence summary + Dutton & Maccio c-M comparison
    const maxAbs = Math.max(
      12,
      ...d.models.map((m) => Math.abs(m.delta_bic_vs_nfw)),
    );
    const barsHtml = d.models
      .map((m) => {
        const pct = Math.min(100, (Math.abs(m.delta_bic_vs_nfw) / maxAbs) * 100);
        const col = modelColor(m.id, isLight);
        const dir =
          m.id === 'nfw'
            ? 'Baseline'
            : m.delta_bic_vs_nfw < 0
              ? `Preferred (${m.delta_bic_vs_nfw.toFixed(1)})`
              : `Disfavored (+${m.delta_bic_vs_nfw.toFixed(1)})`;
        return `
          <div class="dmh-bar-item" data-tooltip="${escapeHtml(m.label)}: ${escapeHtml(dir)}">
            <span class="dmh-bar-name">${escapeHtml(m.short_label)}</span>
            <div class="dmh-bar-track">
              <div class="dmh-bar-fill" style="width:${Math.max(4, pct).toFixed(1)}%;background:${col}"></div>
            </div>
            <span class="dmh-bar-val mono">${m.id === 'nfw' ? '0.0' : `${m.delta_bic_vs_nfw > 0 ? '+' : ''}${m.delta_bic_vs_nfw.toFixed(1)}`}</span>
          </div>
        `;
      })
      .join('');

    const dmOffset = best.c200_offset_dex;
    const dmOffsetStr = `${dmOffset >= 0 ? '+' : ''}${dmOffset.toFixed(2)} dex vs Dutton+14`;
    this.scoreFootEl.innerHTML = `
      <div class="dmh-bars-grid">${barsHtml}</div>
      <div class="dmh-score-meta mono">
        <span>${formatMathHtml(`$V_{\\mathrm{flat}} = ${d.v_flat_kms.toFixed(1)}$ km/s`)}</span>
        <span>${formatMathHtml(`$R_e = ${d.r_eff_kpc.toFixed(1)}$ kpc`)}</span>
        <span>${formatMathHtml(`$c_{200c}$ offset: ${dmOffsetStr}`)}</span>
      </div>
    `;
  }

  private sizeCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.floor(rect.width));
    const h = Math.max(90, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private redrawAll(): void {
    if (!this.openState) return;
    this.renderRotLegend();
    this.drawRotationCurve();
    this.drawDensityOrDiagnostics();
    this.drawRarPanel();
  }

  private drawRotationCurve(): void {
    const sized = this.sizeCanvas(this.rotCanvasEl);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';

    ctx.fillStyle = isLight ? '#fcfcf9' : '#0b0d14';
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || d.decomposed.length === 0) return;
    const sel = this.selectedModel() ?? d.models[0];

    const padL = 50;
    const padR = 14;
    const padT = 14;
    const padB = 34;
    const resGap = 6;
    const resH = Math.max(30, Math.floor((h - padT - padB) * 0.22));
    const mainH = Math.max(70, h - padT - padB - resH - resGap);
    const plotW = Math.max(80, w - padL - padR);

    const rMax = Math.max(...d.decomposed.map((p) => p.r_kpc)) * 1.08;
    const vMaxData = Math.max(
      ...d.decomposed.map((p) => p.v_obs_kms + p.v_err_kms),
      ...sel.v_tot_grid_kms,
    );
    const vMax = Math.ceil((vMaxData * 1.14) / 20) * 20;

    this.rotPlotBox = { x: padL, y: padT, w: plotW, h: mainH, rMax, vMax };

    const xOf = (r: number) => padL + (r / rMax) * plotW;
    const yOf = (v: number) => padT + (1 - v / vMax) * mainH;

    const gridCol = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)';
    const axisCol = isLight ? 'rgba(15, 23, 42, 0.35)' : 'rgba(148, 163, 184, 0.32)';
    const textCol = isLight ? '#334155' : '#cbd5e1';

    // Main gridlines
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    const nYTicks = 4;
    for (let i = 0; i <= nYTicks; i++) {
      const v = (vMax * i) / nYTicks;
      const y = yOf(v);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillStyle = textCol;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(v.toFixed(0), padL - 6, y);
    }

    const nXTicks = 5;
    for (let i = 0; i <= nXTicks; i++) {
      const r = (rMax * i) / nXTicks;
      const x = xOf(r);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + mainH);
      ctx.stroke();
    }

    // Effective radius R_e marker
    if (d.r_eff_kpc > 0 && d.r_eff_kpc < rMax) {
      const xRe = xOf(d.r_eff_kpc);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = isLight ? 'rgba(180, 83, 9, 0.45)' : 'rgba(251, 191, 36, 0.42)';
      ctx.beginPath();
      ctx.moveTo(xRe, padT);
      ctx.lineTo(xRe, padT + mainH);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, 'R_{e}', xRe + 4, padT + 10, {
        size: 10,
        color: isLight ? '#92400e' : '#fcd34d',
        align: 'left',
      });
    }

    const drawCurve = (xs: number[], ys: number[], color: string, width: number, dash: number[] = []) => {
      if (xs.length < 2) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      for (let i = 0; i < xs.length; i++) {
        const px = xOf(xs[i]);
        const py = yOf(Math.max(0, Math.min(vMax, ys[i])));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    };

    const rData = d.decomposed.map((p) => p.r_kpc);
    // Baryonic components
    drawCurve(rData, d.decomposed.map((p) => Math.abs(p.v_gas_kms)), isLight ? '#0284c7' : '#38bdf8', 1.6, [5, 3]);
    drawCurve(rData, d.decomposed.map((p) => p.v_disk_scaled_kms), isLight ? '#b45309' : '#fbbf24', 1.7, [3, 2]);
    if (d.decomposed.some((p) => p.v_bulge_scaled_kms > 1.0)) {
      drawCurve(rData, d.decomposed.map((p) => p.v_bulge_scaled_kms), isLight ? '#be123c' : '#fb7185', 1.5, [2, 2]);
    }

    // Selected DM component & Total fit curve
    drawCurve(sel.r_grid_kpc, sel.v_dm_grid_kms, isLight ? '#7c3aed' : '#a78bfa', 2.0, [6, 3]);
    drawCurve(sel.r_grid_kpc, sel.v_tot_grid_kms, modelColor(sel.id, isLight), 2.4, []);

    // Observed data points + error bars
    const ptCol = isLight ? '#0f172a' : '#f8fafc';
    d.decomposed.forEach((p, idx) => {
      const x = xOf(p.r_kpc);
      const y = yOf(p.v_obs_kms);
      const yLo = yOf(Math.max(0, p.v_obs_kms - p.v_err_kms));
      const yHi = yOf(Math.min(vMax, p.v_obs_kms + p.v_err_kms));
      const isHover = this.hoverRotIdx === idx;

      ctx.strokeStyle = isHover ? modelColor(sel.id, isLight) : isLight ? 'rgba(15,23,42,0.5)' : 'rgba(226,232,240,0.55)';
      ctx.lineWidth = isHover ? 1.8 : 1.1;
      ctx.beginPath();
      ctx.moveTo(x, yLo);
      ctx.lineTo(x, yHi);
      ctx.stroke();

      ctx.fillStyle = isHover ? modelColor(sel.id, isLight) : ptCol;
      ctx.beginPath();
      ctx.arc(x, y, isHover ? 4.4 : 2.9, 0, Math.PI * 2);
      ctx.fill();
    });

    // Main plot border
    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, mainH);

    // Lower residual strip
    const resTop = padT + mainH + resGap;
    const maxRes = Math.max(8, ...sel.v_res_at_data_kms.map((v) => Math.abs(v))) * 1.2;
    const yResOf = (rv: number) => resTop + 0.5 * resH - (rv / maxRes) * (0.44 * resH);

    ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.22)' : 'rgba(148,163,184,0.28)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, resTop + 0.5 * resH);
    ctx.lineTo(padL + plotW, resTop + 0.5 * resH);
    ctx.stroke();
    ctx.setLineDash([]);

    d.decomposed.forEach((p, idx) => {
      const rv = sel.v_res_at_data_kms[idx] ?? 0;
      const x = xOf(p.r_kpc);
      const y = yResOf(rv);
      ctx.fillStyle = modelColor(sel.id, isLight);
      ctx.beginPath();
      ctx.arc(x, y, this.hoverRotIdx === idx ? 3.5 : 2.2, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.strokeStyle = axisCol;
    ctx.strokeRect(padL, resTop, plotW, resH);

    // X ticks below residual strip
    ctx.fillStyle = textCol;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= nXTicks; i++) {
      const r = (rMax * i) / nXTicks;
      ctx.fillText(r >= 10 ? r.toFixed(0) : r.toFixed(1), xOf(r), resTop + resH + 4);
    }

    // Axis titles with publication math
    drawMathText(ctx, 'R [kpc]', padL + plotW * 0.5, h - 9, {
      size: 10.5,
      color: textCol,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + mainH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'V [km/s]', 0, 0, { size: 10.5, color: textCol, align: 'center' });
    ctx.restore();

    ctx.save();
    ctx.translate(14, resTop + resH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'ΔV', 0, 0, { size: 9.5, color: textCol, align: 'center' });
    ctx.restore();

    // Hover readout
    if (this.hoverRotIdx !== null && d.decomposed[this.hoverRotIdx]) {
      const p = d.decomposed[this.hoverRotIdx];
      const vMod = sel.v_tot_at_data_kms[this.hoverRotIdx] ?? 0;
      this.rotReadoutEl.innerHTML = formatMathHtml(
        `$R=${p.r_kpc.toFixed(2)}$ kpc\u2003$V_{\\mathrm{obs}}=${p.v_obs_kms.toFixed(1)}$\u2003Fit ${vMod.toFixed(1)}\u2003$f_{\\mathrm{DM}}=${(p.f_dm * 100).toFixed(0)}\\%$`,
      );
    } else {
      this.rotReadoutEl.innerHTML = formatMathHtml(
        `${sel.short_label}\u2003$\\chi^2_\\nu=${sel.chi2_red.toFixed(2)}$\u2003$V_{\\max}=${sel.v_max_kms.toFixed(0)}$ km/s`,
      );
    }
  }

  private drawDensityOrDiagnostics(): void {
    if (this.densitySubMode === 'diagnostics') {
      this.drawCuspCoreAndCmDiagnostics();
      return;
    }
    const sized = this.sizeCanvas(this.rhoCanvasEl);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';

    ctx.fillStyle = isLight ? '#fcfcf9' : '#0b0d14';
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || d.models.length === 0) return;

    const padL = 56;
    const padR = 14;
    const padT = 16;
    const padB = 34;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(70, h - padT - padB);

    const rGrid = d.models[0].r_grid_kpc;
    const logRMin = Math.log10(Math.max(0.08, rGrid[0]));
    const logRMax = Math.log10(Math.max(1.0, rGrid[rGrid.length - 1]));

    let logRhoMin = Infinity;
    let logRhoMax = -Infinity;
    for (const m of d.models) {
      for (const rho of m.rho_dm_grid_msun_kpc3) {
        if (rho > 1e2) {
          const lr = Math.log10(rho);
          if (lr < logRhoMin) logRhoMin = lr;
          if (lr > logRhoMax) logRhoMax = lr;
        }
      }
    }
    if (!Number.isFinite(logRhoMin) || !Number.isFinite(logRhoMax)) {
      logRhoMin = 4.5;
      logRhoMax = 9.0;
    }
    logRhoMin = Math.floor(logRhoMin - 0.3);
    logRhoMax = Math.ceil(logRhoMax + 0.3);

    const xOf = (lr: number) => padL + ((lr - logRMin) / Math.max(0.1, logRMax - logRMin)) * plotW;
    const yOf = (lrho: number) => padT + (1 - (lrho - logRhoMin) / Math.max(0.5, logRhoMax - logRhoMin)) * plotH;

    const gridCol = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)';
    const axisCol = isLight ? 'rgba(15, 23, 42, 0.35)' : 'rgba(148, 163, 184, 0.32)';
    const textCol = isLight ? '#334155' : '#cbd5e1';

    // Shaded 1-2% R_200c inner-slope measurement window
    const best = this.selectedModel() ?? d.models[0];
    const lr1 = Math.log10(Math.max(1e-3, 0.01 * best.r200c_kpc));
    const lr2 = Math.log10(Math.max(2e-3, 0.02 * best.r200c_kpc));
    if (lr2 > logRMin && lr1 < logRMax) {
      const x1 = Math.max(padL, xOf(lr1));
      const x2 = Math.min(padL + plotW, xOf(lr2));
      ctx.fillStyle = isLight ? 'rgba(16, 185, 129, 0.14)' : 'rgba(52, 211, 153, 0.15)';
      ctx.fillRect(x1, padT, Math.max(2, x2 - x1), plotH);
      drawMathText(ctx, '1–2% R_{200c}', (x1 + x2) * 0.5, padT + 10, {
        size: 9,
        color: isLight ? '#047857' : '#6ee7b7',
        align: 'center',
      });
    }

    // Gridlines
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (let yv = Math.ceil(logRhoMin); yv <= Math.floor(logRhoMax); yv += 1) {
      const y = yOf(yv);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillStyle = textCol;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(yv.toFixed(0), padL - 6, y);
    }

    for (let xv = Math.ceil(logRMin * 2) / 2; xv <= logRMax; xv += 0.5) {
      const x = xOf(xv);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = textCol;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(xv.toFixed(1), x, padT + plotH + 4);
    }

    // Empirical inferred DM density points
    for (const p of d.decomposed) {
      if (p.rho_dm_emp_msun_kpc3 && p.rho_dm_emp_msun_kpc3 > 1e2) {
        const lr = Math.log10(p.r_kpc);
        const lrho = Math.log10(p.rho_dm_emp_msun_kpc3);
        if (lr >= logRMin && lr <= logRMax && lrho >= logRhoMin && lrho <= logRhoMax) {
          ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.55)' : 'rgba(241, 245, 249, 0.58)';
          ctx.beginPath();
          ctx.arc(xOf(lr), yOf(lrho), 2.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // All 4 model density curves
    const sel = this.selectedModel();
    for (const m of d.models) {
      const isFocus = sel?.id === m.id;
      ctx.save();
      ctx.strokeStyle = modelColor(m.id, isLight);
      ctx.lineWidth = isFocus ? 2.6 : 1.5;
      ctx.globalAlpha = isFocus ? 1.0 : 0.72;
      ctx.setLineDash(modelDash(m.id));
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < m.r_grid_kpc.length; i++) {
        const rho = m.rho_dm_grid_msun_kpc3[i];
        if (rho <= 1e2) continue;
        const px = xOf(Math.log10(m.r_grid_kpc[i]));
        const py = yOf(Math.max(logRhoMin, Math.min(logRhoMax, Math.log10(rho))));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Compact legend top-right
    let ly = padT + 11;
    for (const m of d.models) {
      const col = modelColor(m.id, isLight);
      ctx.strokeStyle = col;
      ctx.lineWidth = sel?.id === m.id ? 2.4 : 1.6;
      ctx.setLineDash(modelDash(m.id));
      ctx.beginPath();
      ctx.moveTo(padL + plotW - 92, ly);
      ctx.lineTo(padL + plotW - 76, ly);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = textCol;
      ctx.font = `${sel?.id === m.id ? '600 ' : ''}9.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${m.short_label} (${m.alpha_in.toFixed(2)})`, padL + plotW - 72, ly);
      ly += 13;
    }

    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    drawMathText(ctx, 'log10(r / kpc)', padL + plotW * 0.5, h - 9, {
      size: 10.5,
      color: textCol,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log10 ρ_{DM} [M_{⊙} kpc^{-3}]', 0, 0, {
      size: 10,
      color: textCol,
      align: 'center',
    });
    ctx.restore();

    this.rhoReadoutEl.innerHTML = formatMathHtml(
      `$R_{200c}=${best.r200c_kpc.toFixed(0)}$ kpc\u2003$r_s=${best.rs_kpc.toFixed(1)}$ kpc`,
    );
  }

  private drawCuspCoreAndCmDiagnostics(): void {
    const sized = this.sizeCanvas(this.rhoCanvasEl);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';

    ctx.fillStyle = isLight ? '#fcfcf9' : '#0b0d14';
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d) return;
    const best = this.selectedModel() ?? d.models[0];

    const padT = 22;
    const padB = 34;
    const gap = 46;
    const padL = 46;
    const padR = 14;
    const halfW = Math.max(70, Math.floor((w - padL - padR - gap) * 0.5));
    const plotH = Math.max(60, h - padT - padB);
    const textCol = isLight ? '#334155' : '#cbd5e1';
    const axisCol = isLight ? 'rgba(15, 23, 42, 0.35)' : 'rgba(148, 163, 184, 0.32)';
    const gridCol = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)';

    // Left sub-plot: Di Cintio+14 alpha_in vs log10(M*/M200c)
    {
      const x0 = padL;
      const xMin = -5.0;
      const xMax = -1.0;
      const yMin = -1.5;
      const yMax = 0.1;
      const xOf = (x: number) => x0 + ((x - xMin) / (xMax - xMin)) * halfW;
      const yOf = (y: number) => padT + (1 - (y - yMin) / (yMax - yMin)) * plotH;

      ctx.strokeStyle = gridCol;
      for (const yv of [-1.2, -0.8, -0.4, 0.0]) {
        const y = yOf(yv);
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(x0 + halfW, y);
        ctx.stroke();
        ctx.fillStyle = textCol;
        ctx.font = `9.5px ${UI_SANS}`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(yv.toFixed(1), x0 - 4, y);
      }

      // Di Cintio+14 band
      ctx.fillStyle = isLight ? 'rgba(2, 132, 199, 0.14)' : 'rgba(56, 189, 248, 0.16)';
      ctx.beginPath();
      d.di_cintio14_curve.forEach((pt, i) => {
        const px = xOf(pt.x);
        const py = yOf(pt.y_hi);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = d.di_cintio14_curve.length - 1; i >= 0; i--) {
        const pt = d.di_cintio14_curve[i];
        ctx.lineTo(xOf(pt.x), yOf(pt.y_lo));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = isLight ? '#0284c7' : '#38bdf8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      d.di_cintio14_curve.forEach((pt, i) => {
        const px = xOf(pt.x);
        const py = yOf(pt.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      // Active galaxy point
      const logRatio = Math.max(xMin, Math.min(xMax, Math.log10(Math.max(1e-6, d.m_star_msun / best.m200c_msun))));
      const px = xOf(logRatio);
      const py = yOf(Math.max(yMin, Math.min(yMax, best.alpha_in)));
      ctx.fillStyle = modelColor(best.id, isLight);
      ctx.strokeStyle = isLight ? '#0f172a' : '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(px, py, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = axisCol;
      ctx.lineWidth = 1;
      ctx.strokeRect(x0, padT, halfW, plotH);

      for (const xv of [-5, -4, -3, -2, -1]) {
        ctx.fillStyle = textCol;
        ctx.font = `9.5px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(String(xv), xOf(xv), padT + plotH + 4);
      }
      drawMathText(ctx, 'Di Cintio+14 Feedback Core', x0 + halfW * 0.5, 10, {
        size: 10,
        color: textCol,
        align: 'center',
      });
      drawMathText(ctx, 'log10(M_{*} / M_{200c})', x0 + halfW * 0.5, h - 9, {
        size: 10,
        color: textCol,
        align: 'center',
      });
      ctx.save();
      ctx.translate(13, padT + plotH * 0.5);
      ctx.rotate(-Math.PI / 2);
      drawMathText(ctx, 'α_{in}', 0, 0, { size: 10, color: textCol, align: 'center' });
      ctx.restore();
    }

    // Right sub-plot: Dutton & Maccio (2014) c_200c vs log10(M_200c)
    {
      const x0 = padL + halfW + gap;
      const xMin = 9.0;
      const xMax = 13.5;
      const yMin = 0.4;
      const yMax = 1.6;
      const xOf = (x: number) => x0 + ((x - xMin) / (xMax - xMin)) * halfW;
      const yOf = (lc: number) => padT + (1 - (lc - yMin) / (yMax - yMin)) * plotH;

      ctx.strokeStyle = gridCol;
      for (const cv of [4, 8, 15, 30]) {
        const y = yOf(Math.log10(cv));
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(x0 + halfW, y);
        ctx.stroke();
        ctx.fillStyle = textCol;
        ctx.font = `9.5px ${UI_SANS}`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(cv), x0 - 4, y);
      }

      // Dutton+14 +-0.11 dex band
      ctx.fillStyle = isLight ? 'rgba(124, 58, 237, 0.14)' : 'rgba(192, 132, 252, 0.16)';
      ctx.beginPath();
      d.dutton_maccio14_curve.forEach((pt, i) => {
        const px = xOf(pt.x);
        const py = yOf(Math.log10(pt.y_hi));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = d.dutton_maccio14_curve.length - 1; i >= 0; i--) {
        const pt = d.dutton_maccio14_curve[i];
        ctx.lineTo(xOf(pt.x), yOf(Math.log10(pt.y_lo)));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = isLight ? '#7c3aed' : '#c084fc';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      d.dutton_maccio14_curve.forEach((pt, i) => {
        const px = xOf(pt.x);
        const py = yOf(Math.log10(pt.y));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      // Plot all 4 fitted models (highlight best)
      for (const m of d.models) {
        const lm = Math.max(xMin, Math.min(xMax, m.log10_m200c));
        const lc = Math.max(yMin, Math.min(yMax, Math.log10(Math.max(1.5, m.c200c))));
        ctx.fillStyle = modelColor(m.id, isLight);
        ctx.strokeStyle = m.id === best.id ? (isLight ? '#0f172a' : '#ffffff') : 'transparent';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(xOf(lm), yOf(lc), m.id === best.id ? 5.2 : 3.2, 0, Math.PI * 2);
        ctx.fill();
        if (m.id === best.id) ctx.stroke();
      }

      ctx.strokeStyle = axisCol;
      ctx.lineWidth = 1;
      ctx.strokeRect(x0, padT, halfW, plotH);

      for (const xv of [9, 10, 11, 12, 13]) {
        ctx.fillStyle = textCol;
        ctx.font = `9.5px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(String(xv), xOf(xv), padT + plotH + 4);
      }
      drawMathText(ctx, 'Dutton & Macciò (2014) c–M', x0 + halfW * 0.5, 10, {
        size: 10,
        color: textCol,
        align: 'center',
      });
      drawMathText(ctx, 'log10(M_{200c} / M_{⊙})', x0 + halfW * 0.5, h - 9, {
        size: 10,
        color: textCol,
        align: 'center',
      });
      ctx.save();
      ctx.translate(x0 - 26, padT + plotH * 0.5);
      ctx.rotate(-Math.PI / 2);
      drawMathText(ctx, 'c_{200c}', 0, 0, { size: 10, color: textCol, align: 'center' });
      ctx.restore();
    }

    this.rhoReadoutEl.textContent = `Di Cintio+14 & Dutton+14 (±0.11 dex)`;
  }

  private drawRarPanel(): void {
    const sized = this.sizeCanvas(this.rarCanvasEl);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';

    ctx.fillStyle = isLight ? '#fcfcf9' : '#0b0d14';
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d) return;
    const rar = d.rar;

    const padL = 54;
    const padR = 14;
    const padT = 12;
    const padB = 34;
    const resGap = 5;
    const resH = Math.max(28, Math.floor((h - padT - padB) * 0.22));
    const mainH = Math.max(70, h - padT - padB - resH - resGap);
    const plotW = Math.max(80, w - padL - padR);

    const xMin = -12.5;
    const xMax = -8.3;
    const yMin = -11.8;
    const yMax = -8.3;
    this.rarPlotBox = { x: padL, y: padT, w: plotW, h: mainH, xMin, xMax, yMin, yMax };

    const xOf = (x: number) => padL + ((x - xMin) / (xMax - xMin)) * plotW;
    const yOf = (y: number) => padT + (1 - (y - yMin) / (yMax - yMin)) * mainH;

    const gridCol = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)';
    const axisCol = isLight ? 'rgba(15, 23, 42, 0.35)' : 'rgba(148, 163, 184, 0.32)';
    const textCol = isLight ? '#334155' : '#cbd5e1';

    // Gridlines
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (let xv = -12; xv <= -9; xv++) {
      const x = xOf(xv);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + mainH);
      ctx.stroke();
    }
    for (let yv = -11; yv <= -9; yv++) {
      const y = yOf(yv);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillStyle = textCol;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(yv), padL - 6, y);
    }

    // 1:1 Newtonian line
    ctx.save();
    ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.55)' : 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(xOf(Math.max(xMin, yMin)), yOf(Math.max(xMin, yMin)));
    ctx.lineTo(xOf(Math.min(xMax, yMax)), yOf(Math.min(xMax, yMax)));
    ctx.stroke();
    ctx.restore();

    // SPARC +-0.13 dex empirical scatter band
    ctx.fillStyle = isLight ? 'rgba(16, 185, 129, 0.14)' : 'rgba(52, 211, 153, 0.15)';
    ctx.beginPath();
    rar.mcgaugh16_curve.forEach((pt, i) => {
      const px = xOf(pt.log10_g_bar);
      const py = yOf(Math.max(yMin, Math.min(yMax, pt.log10_g_rar_hi)));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    for (let i = rar.mcgaugh16_curve.length - 1; i >= 0; i--) {
      const pt = rar.mcgaugh16_curve[i];
      ctx.lineTo(xOf(pt.log10_g_bar), yOf(Math.max(yMin, Math.min(yMax, pt.log10_g_rar_lo))));
    }
    ctx.closePath();
    ctx.fill();

    // McGaugh+16 solid curve
    ctx.strokeStyle = isLight ? '#047857' : '#34d399';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    rar.mcgaugh16_curve.forEach((pt, i) => {
      const px = xOf(pt.log10_g_bar);
      const py = yOf(Math.max(yMin, Math.min(yMax, pt.log10_g_rar)));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // SPARC 175-galaxy binned medians (subtle open squares)
    ctx.strokeStyle = isLight ? 'rgba(4, 120, 87, 0.5)' : 'rgba(110, 231, 183, 0.55)';
    ctx.lineWidth = 1.1;
    for (const b of rar.sparc_binned) {
      const bx = xOf(b.log10_g_bar);
      const by = yOf(b.log10_g_obs_med);
      ctx.strokeRect(bx - 2.4, by - 2.4, 4.8, 4.8);
    }

    // Vertical g_dagger marker
    const xDag = xOf(Math.log10(rar.g_dagger_ms2));
    ctx.save();
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = isLight ? 'rgba(180, 83, 9, 0.45)' : 'rgba(251, 191, 36, 0.45)';
    ctx.beginPath();
    ctx.moveTo(xDag, padT);
    ctx.lineTo(xDag, padT + mainH);
    ctx.stroke();
    ctx.restore();
    drawMathText(ctx, 'g_{†}', xDag + 4, padT + 11, {
      size: 10,
      color: isLight ? '#92400e' : '#fcd34d',
      align: 'left',
    });

    // Galaxy RAR points colored by radius R (inner amber -> outer cyan)
    const rMin = Math.min(...rar.points.map((p) => p.r_kpc), 0.1);
    const rMax = Math.max(...rar.points.map((p) => p.r_kpc), 1.0);
    rar.points.forEach((p, idx) => {
      const t = (p.r_kpc - rMin) / Math.max(0.01, rMax - rMin);
      const px = xOf(Math.max(xMin, Math.min(xMax, p.log10_g_bar)));
      const py = yOf(Math.max(yMin, Math.min(yMax, p.log10_g_obs)));
      const isHover = this.hoverRarIdx === idx;
      ctx.fillStyle = lerpColorHex(t, isLight);
      ctx.strokeStyle = isLight ? '#0f172a' : '#0b0d14';
      ctx.lineWidth = isHover ? 1.8 : 0.9;
      ctx.beginPath();
      ctx.arc(px, py, isHover ? 4.8 : 3.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });

    // Legend top-left
    drawMathText(ctx, 'McGaugh+16 (±0.13 dex)', padL + 8, padT + 11, {
      size: 9.5,
      color: isLight ? '#047857' : '#6ee7b7',
      align: 'left',
    });
    drawMathText(ctx, '1:1 Newtonian', padL + plotW - 8, padT + mainH - 10, {
      size: 9.5,
      color: isLight ? '#64748b' : '#94a3b8',
      align: 'right',
    });

    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, mainH);

    // Lower residual strip: Delta log10(g_obs / g_RAR) [dex]
    const resTop = padT + mainH + resGap;
    const maxDex = Math.max(0.32, ...rar.points.map((p) => Math.abs(p.residual_dex))) * 1.18;
    const yResOf = (dex: number) => resTop + 0.5 * resH - (dex / maxDex) * (0.44 * resH);

    // +-0.13 dex band
    ctx.fillStyle = isLight ? 'rgba(16, 185, 129, 0.12)' : 'rgba(52, 211, 153, 0.12)';
    const yBandHi = yResOf(0.13);
    const yBandLo = yResOf(-0.13);
    ctx.fillRect(padL, yBandHi, plotW, yBandLo - yBandHi);

    ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.25)' : 'rgba(148, 163, 184, 0.3)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, resTop + 0.5 * resH);
    ctx.lineTo(padL + plotW, resTop + 0.5 * resH);
    ctx.stroke();
    ctx.setLineDash([]);

    rar.points.forEach((p, idx) => {
      const t = (p.r_kpc - rMin) / Math.max(0.01, rMax - rMin);
      const px = xOf(Math.max(xMin, Math.min(xMax, p.log10_g_bar)));
      const py = yResOf(p.residual_dex);
      ctx.fillStyle = lerpColorHex(t, isLight);
      ctx.beginPath();
      ctx.arc(px, py, this.hoverRarIdx === idx ? 3.8 : 2.4, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.strokeStyle = axisCol;
    ctx.strokeRect(padL, resTop, plotW, resH);

    // X ticks below residual strip
    ctx.fillStyle = textCol;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let xv = -12; xv <= -9; xv++) {
      ctx.fillText(String(xv), xOf(xv), resTop + resH + 4);
    }

    drawMathText(ctx, 'log10(g_{bar} / m s^{-2})', padL + plotW * 0.5, h - 9, {
      size: 10.5,
      color: textCol,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + mainH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log10(g_{obs} / m s^{-2})', 0, 0, {
      size: 10,
      color: textCol,
      align: 'center',
    });
    ctx.restore();

    ctx.save();
    ctx.translate(14, resTop + resH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Δ dex', 0, 0, { size: 9.5, color: textCol, align: 'center' });
    ctx.restore();

    if (this.hoverRarIdx !== null && rar.points[this.hoverRarIdx]) {
      const p = rar.points[this.hoverRarIdx];
      this.rarReadoutEl.textContent = `R=${p.r_kpc.toFixed(2)} kpc\u2003log g_bar=${p.log10_g_bar.toFixed(2)}\u2003Δ=${p.residual_dex >= 0 ? '+' : ''}${p.residual_dex.toFixed(3)} dex`;
    } else {
      this.rarReadoutEl.textContent = `RMS=${rar.rms_residual_dex.toFixed(3)} dex\u2003Mean=${rar.mean_residual_dex >= 0 ? '+' : ''}${rar.mean_residual_dex.toFixed(3)} dex`;
    }
  }

  private exportCsv(): void {
    if (!this.data?.csv) return;
    const blob = new Blob([this.data.csv], { type: 'text/csv;charset=utf-8' });
    const filename = `halosight_dm_halos_${this.data.source_id}.csv`;
    triggerBlobDownload(blob, filename);
    uisfx.play('select');
    this.opts.onNotify?.('Exported DM Halo CSV', filename);
  }

  private async copyLatex(): Promise<void> {
    if (!this.data?.apj_latex) return;
    try {
      await navigator.clipboard.writeText(this.data.apj_latex);
      uisfx.play('select');
      this.opts.onNotify?.('Copied ApJ LaTeX table', '4-model halo comparison ready to paste');
    } catch {
      const blob = new Blob([this.data.apj_latex], { type: 'text/plain;charset=utf-8' });
      const filename = `halosight_dm_halos_${this.data.source_id}.tex`;
      triggerBlobDownload(blob, filename);
      this.opts.onNotify?.('Downloaded ApJ LaTeX table', filename);
    }
  }
}
