import '../styles/starforge-gmc-modal.css';
import { downloadBlob } from '../utils/binaryExport';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { sanitizeExportFilename } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { fmtSci, safeFixed, safeRoundLocale, safeScaledFixed } from '../utils/safeFormat';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
export type StarforgeTabId = 'map' | 'imf' | 'npdf' | 'sfe';
export type StarforgeColormapId = 'inferno' | 'viridis' | 'cividis';

const STARFORGE_TAB_IDS = new Set<StarforgeTabId>(['map', 'imf', 'npdf', 'sfe']);
const STARFORGE_COLORMAPS = new Set<StarforgeColormapId>(['inferno', 'viridis', 'cividis']);
const STARFORGE_PRESET_IDS = new Set<string>([
  'm2e4_fiducial',
  'm2e4_no_jets',
  'm2e5_massive',
  'low_z_01zsun',
  'strong_b_magnetized',
]);
const EPOCH_MIN = 0.3;
const EPOCH_MAX = 2.2;
const EPOCH_DEFAULT = 1.25;

function finiteOr(raw: unknown, fallback = 0): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function clampFinite(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, raw));
}

function clampEpoch(raw: unknown, fallback = EPOCH_DEFAULT): number {
  return clampFinite(raw, EPOCH_MIN, EPOCH_MAX, fallback);
}

function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

interface StarforgeCloudPreset {
  id: string;
  label: string;
  short_label: string;
  description: string;
  reference: string;
  m_cloud_msun: number;
  r_cloud_pc: number;
  mass_res_msun: number;
  min_spatial_res_au: number;
  alpha_vir_initial: number;
  sigma_1d_kms: number;
  t_gas_k: number;
  t_dust_k: number;
  z_solar: number;
  b_field_ug: number;
  mu_magnetic: number;
  jets_enabled: boolean;
  radiation_enabled: boolean;
  winds_enabled: boolean;
  supernovae_enabled: boolean;
  sfe_final: number;
  imf_peak_msun: number;
  imf_sigma_dex: number;
  imf_high_slope: number;
  npdf_sigma_ln: number;
  npdf_powerlaw_alpha: number;
  t_ff_myr: number;
}

interface ScaleLadderTier {
  tier_id: string;
  label: string;
  spatial_range: string;
  mass_resolution: string;
  suites: string[];
  physics_focus: string;
  is_starforge: boolean;
}

interface StarforgeSchemaInspection {
  detected_code: string;
  is_starforge_schema: boolean;
  length_unit_label: string;
  mass_unit_label: string;
  velocity_unit_label: string;
  part_type0_resolved: string[];
  part_type5_resolved: string[];
  missing_optional_fields: string[];
  schema_completeness_pct: number;
  notes: string;
}

interface StarforgeSinkParticle {
  particle_id: number;
  x_pc: number;
  y_pc: number;
  z_pc: number;
  mass_msun: number;
  age_myr: number;
  stage: 'accreting_protostar' | 'main_sequence' | 'massive_o_star';
  proto_stellar_stage_code: number;
  luminosity_lsun: number;
  mdot_msun_yr: number;
  jet_active: boolean;
  jet_axis_2d: [number, number];
  jet_length_pc: number;
  jet_momentum_rate_msun_kms_myr: number;
  ionizing_q0_s1: number;
}

interface GmcColumnMap {
  grid_size: number;
  half_extent_pc: number;
  pixel_size_pc: number;
  pixel_size_au: number;
  log10_nh2_min: number;
  log10_nh2_max: number;
  mean_log10_nh2: number;
  mean_sigma_msun_pc2: number;
  log10_nh2_grid: number[];
}

interface ImfBin {
  log10_m_center: number;
  m_msun: number;
  count: number;
  dn_dlogm: number;
  pdf_sim: number;
  pdf_err: number;
  pdf_chabrier05: number;
  pdf_kroupa01: number;
}

interface ImfAnalysis {
  n_stars_total: number;
  m_stars_total_msun: number;
  m_peak_msun: number;
  m_median_msun: number;
  m_mean_msun: number;
  m_max_msun: number;
  high_mass_slope_gamma: number;
  ks_d_chabrier05: number;
  ks_p_chabrier05: number;
  chi2_red_chabrier05: number;
  ks_d_kroupa01: number;
  ks_p_kroupa01: number;
  chi2_red_kroupa01: number;
  bins: ImfBin[];
}

interface NpdfBin {
  log10_nh2_cm2: number;
  s_ln_sigma: number;
  pdf_sim: number;
  pdf_lognormal: number;
  pdf_powerlaw: number | null;
}

interface NpdfAnalysis {
  sigma_ln_sigma: number;
  mu_ln_sigma: number;
  powerlaw_alpha: number;
  transition_log10_nh2: number;
  dense_mass_fraction_1e22: number;
  inferred_mach_sonic: number;
  bins: NpdfBin[];
}

interface VirialStateSummary {
  alpha_vir: number;
  virial_regime: string;
  sigma_1d_kms: number;
  sigma_3d_kms: number;
  c_s_kms: number;
  v_alfven_kms: number;
  mach_sonic: number;
  mach_alfven: number;
  t_ff_myr: number;
  t_cross_myr: number;
  jeans_mass_msun: number;
  e_kin_erg: number;
  e_grav_abs_erg: number;
  e_mag_erg: number;
  e_th_erg: number;
  mean_nh2_cm3: number;
  mean_sigma_msun_pc2: number;
}

interface SfeTimePoint {
  t_over_tff: number;
  t_myr: number;
  sfe: number;
  sfe_per_tff: number;
  m_star_msun: number;
  n_stars: number;
  alpha_vir: number;
  p_dot_jet_msun_kms_myr: number;
  log10_q0_ionizing_s1: number;
  f_hii_ionized: number;
}

interface FeedbackChannel {
  id: string;
  label: string;
  active: boolean;
  momentum_rate_msun_kms_myr: number;
  cumulative_momentum_msun_kms: number;
  momentum_share_pct: number;
  energy_erg: number;
  physical_role: string;
}

interface FeedbackBudget {
  total_momentum_msun_kms: number;
  cloud_binding_momentum_msun_kms: number;
  dispersal_ratio: number;
  p_dot_jet_msun_kms_myr: number;
  total_q0_ionizing_s1: number;
  log10_q0_ionizing_s1: number;
  total_l_bol_lsun: number;
  f_hii_ionized: number;
  n_supernovae: number;
  channels: FeedbackChannel[];
}

interface StarforgeDataGuide {
  attribution_cc_by_4: string;
  license: string;
  docs_url: string;
  archives: string[];
  python_snippet: string;
  byo_hdf5_note: string;
  primary_citations: string[];
}

interface StarforgeAnalyzeResponse {
  preset: StarforgeCloudPreset;
  t_over_tff: number;
  t_myr: number;
  sfe_current: number;
  scale_ladder: ScaleLadderTier[];
  schema_inspection: StarforgeSchemaInspection;
  column_map: GmcColumnMap;
  sinks: StarforgeSinkParticle[];
  imf: ImfAnalysis;
  npdf: NpdfAnalysis;
  virial: VirialStateSummary;
  sfe_timeline: SfeTimePoint[];
  feedback: FeedbackBudget;
  data_guide: StarforgeDataGuide;
  provenance: string;
  elapsed_ms: number;
}

export interface StarforgeGmcModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

function sampleColormapRgb(tRaw: number, cmap: StarforgeColormapId): [number, number, number] {
  const t = Math.max(0, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0));
  const stops: Record<StarforgeColormapId, Array<[number, number, number]>> = {
    inferno: [
      [10, 7, 24],
      [66, 10, 104],
      [147, 38, 103],
      [221, 81, 58],
      [252, 165, 10],
      [252, 255, 164],
    ],
    viridis: [
      [68, 1, 84],
      [59, 82, 139],
      [33, 145, 140],
      [94, 201, 98],
      [253, 231, 37],
    ],
    cividis: [
      [0, 32, 77],
      [42, 63, 109],
      [102, 105, 112],
      [166, 156, 117],
      [255, 234, 70],
    ],
  };
  const pal = stops[cmap] ?? stops.inferno;
  const scaled = t * (pal.length - 1);
  const i0 = Math.min(pal.length - 2, Math.floor(scaled));
  const f = scaled - i0;
  const c0 = pal[i0];
  const c1 = pal[i0 + 1];
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * f),
    Math.round(c0[1] + (c1[1] - c0[1]) * f),
    Math.round(c0[2] + (c1[2] - c0[2]) * f),
  ];
}

async function copyText(text: string): Promise<boolean> {
  if (typeof text !== 'string' || text.length === 0) return false;
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export class StarforgeGmcModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: StarforgeGmcModalOptions;

  private openState = false;
  private destroyed = false;
  private activeTab: StarforgeTabId = 'map';
  private presetId = 'm2e4_fiducial';
  private tOverTff = EPOCH_DEFAULT;
  private showSinks = true;
  private showJets = true;
  private cmap: StarforgeColormapId = 'inferno';

  private data: StarforgeAnalyzeResponse | null = null;
  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private sliderTimer: number | null = null;
  private redrawRafId: number | null = null;
  private unbindBackdropGuard: (() => void) | null = null;

  private statusEl!: HTMLElement;
  private presetSelectEl!: HTMLSelectElement;
  private epochSliderEl!: HTMLInputElement;
  private epochValEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private cmapSelectEl!: HTMLSelectElement;

  private mapCanvasEl!: HTMLCanvasElement;
  private mapReadoutEl!: HTMLElement;
  private ladderEl!: HTMLElement;
  private schemaEl!: HTMLElement;

  private imfCanvasEl!: HTMLCanvasElement;
  private imfReadoutEl!: HTMLElement;
  private imfStatsEl!: HTMLElement;

  private npdfCanvasEl!: HTMLCanvasElement;
  private npdfReadoutEl!: HTMLElement;
  private virialCardEl!: HTMLElement;

  private sfeCanvasEl!: HTMLCanvasElement;
  private sfeReadoutEl!: HTMLElement;
  private feedbackBarsEl!: HTMLElement;
  private dataGuideEl!: HTMLElement;

  private mapDrawBox = { x: 48, y: 18, size: 280 };
  private unsubStore: (() => void) | null = null;
  private ro: ResizeObserver | null = null;

  constructor(opts: StarforgeGmcModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'starforge-gmc-modal';
    this.el.className = 'modal-backdrop sfg-backdrop';
    this.el.setAttribute('data-starforge-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openState) return;
      if (changed?.has('theme') || changed?.has('colorblindSafe')) {
        if (store.get().colorblindSafe) {
          this.cmap = 'cividis';
          if (this.cmapSelectEl) this.cmapSelectEl.value = 'cividis';
        }
        this.redrawActiveCanvas();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="sfg-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-starforge-title"
        tabindex="-1"
        data-sfg-dialog
      >
        <div class="sfg-header">
          <div class="sfg-header-left">
            <span class="sfg-header-icon">${iconSvg('star', 15)}</span>
            <h2 id="cgs-starforge-title" class="sfg-title">STARFORGE Sub-pc GMC &amp; Star Formation Lab</h2>
            <span class="sfg-tier-badge">10 AU – 20 pc</span>
            <span class="sfg-status mono" data-slot="sfg-status" role="status" aria-live="polite">Ready</span>
          </div>

          <div class="sfg-header-controls">
            <select class="sfg-select" data-slot="sfg-preset" aria-label="STARFORGE physical cloud preset">
              <option value="m2e4_fiducial" selected>M2e4 Fiducial Full Physics</option>
              <option value="m2e4_no_jets">M2e4 No-Jets (Ablation)</option>
              <option value="m2e5_massive">M2e5 Massive Cloud (R = 20 pc)</option>
              <option value="low_z_01zsun">Low-Z 0.1 Zsun Cloud</option>
              <option value="strong_b_magnetized">Strong-B Magnetized Cloud</option>
            </select>

            <label class="sfg-epoch-wrap" data-tooltip="Cloud evolutionary epoch in free-fall times">
              <span class="sfg-epoch-lbl">${formatMathHtml('$t/t_{\\rm ff}$')}</span>
              <input
                type="range"
                class="sfg-slider"
                data-slot="sfg-epoch"
                min="0.30"
                max="2.20"
                step="0.05"
                value="1.25"
                aria-label="Cloud evolutionary epoch t over t_ff"
              />
              <span class="sfg-epoch-val mono" data-slot="sfg-epoch-val">1.25</span>
            </label>

            <button type="button" class="sfg-btn sfg-btn-secondary" data-sfg-export="csv" data-tooltip="Download STARFORGE GMC diagnostics, IMF, N-PDF and SFE(t) as CSV">CSV</button>
            <button type="button" class="sfg-btn sfg-btn-secondary" data-sfg-export="latex" data-tooltip="Copy ApJ deluxetable* LaTeX summary to clipboard">LaTeX</button>
            <button type="button" class="sfg-btn" data-sfg-export="bibtex" data-tooltip="Copy Grudic+21/22 & Guszejnov+21/22 BibTeX with CC-BY 4.0 attribution">BibTeX</button>
            <button type="button" class="icon-btn" data-sfg-close aria-label="Close STARFORGE GMC Lab" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="sfg-kpi-strip" data-slot="sfg-kpi-strip"></div>

        <div class="sfg-tabs" role="tablist" aria-label="STARFORGE GMC Diagnostic Views">
          <button type="button" id="sfg-tab-map" class="sfg-tab active" role="tab" tabindex="0" aria-selected="true" aria-controls="sfg-pane-map" data-sfg-tab="map">
            ${formatMathHtml('1. GMC Column Map & Protostars (PartType5 + Jets)')}
          </button>
          <button type="button" id="sfg-tab-imf" class="sfg-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="sfg-pane-imf" data-sfg-tab="imf">
            ${formatMathHtml('2. Stellar IMF vs. Chabrier / Kroupa')}
          </button>
          <button type="button" id="sfg-tab-npdf" class="sfg-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="sfg-pane-npdf" data-sfg-tab="npdf">
            ${formatMathHtml('3. Column-Density $N$-PDF & Virial State ($\\alpha_{\\rm vir}$)')}
          </button>
          <button type="button" id="sfg-tab-sfe" class="sfg-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="sfg-pane-sfe" data-sfg-tab="sfe">
            ${formatMathHtml('4. $\\mathrm{SFE}(t)$, Feedback Budget & Data Access')}
          </button>
        </div>

        <div class="sfg-body">
          <!-- Tab 1: GMC Column Map & PartType5 Protostars + Jets -->
          <section id="sfg-pane-map" class="sfg-pane active" data-sfg-pane="map" role="tabpanel" aria-labelledby="sfg-tab-map" aria-hidden="false">
            <div class="sfg-split-main">
              <div class="sfg-panel sfg-panel-canvas">
                <div class="sfg-panel-head">
                  <div class="sfg-panel-head-left">
                    <span class="sfg-panel-title">${formatMathHtml('Projected Molecular Gas $\\log_{10} N_{\\rm H₂}$ & PartType5 Sinks')}</span>
                    <div class="sfg-inline-toggles">
                      <label class="sfg-check-pill">
                        <input type="checkbox" data-sfg-toggle="sinks" checked />
                        <span>PartType5 Sinks</span>
                      </label>
                      <label class="sfg-check-pill">
                        <input type="checkbox" data-sfg-toggle="jets" checked />
                        <span>Bipolar Jets</span>
                      </label>
                      <select class="sfg-mini-select" data-slot="sfg-cmap" aria-label="Column map colormap">
                        <option value="inferno" selected>Inferno</option>
                        <option value="viridis">Viridis</option>
                        <option value="cividis">Cividis (CVD)</option>
                      </select>
                    </div>
                  </div>
                  <span class="sfg-readout mono" data-slot="sfg-map-readout">Hover cloud map to inspect column &amp; nearest protostar</span>
                </div>
                <div class="sfg-canvas-wrap">
                  <canvas role="img" class="sfg-canvas" data-slot="sfg-map-canvas" aria-label="Starforge Gmc sfg 2D spatial map plot"></canvas>
                </div>
              </div>

              <div class="sfg-side-stack">
                <div class="sfg-panel sfg-panel-compact">
                  <div class="sfg-panel-head">
                    <span class="sfg-panel-title">Scale Ladder Placement</span>
                    <span class="sfg-pill-accent">Below ISM Disks</span>
                  </div>
                  <div class="sfg-ladder-list" data-slot="sfg-ladder"></div>
                </div>

                <div class="sfg-panel sfg-panel-compact">
                  <div class="sfg-panel-head">
                    <span class="sfg-panel-title">GIZMO / STARFORGE HDF5 Schema</span>
                    <span class="sfg-pill-ok">PartType0 + PartType5</span>
                  </div>
                  <div class="sfg-schema-box" data-slot="sfg-schema"></div>
                </div>
              </div>
            </div>
          </section>

          <!-- Tab 2: Stellar IMF vs Chabrier/Kroupa -->
          <section id="sfg-pane-imf" class="sfg-pane" data-sfg-pane="imf" role="tabpanel" aria-labelledby="sfg-tab-imf" aria-hidden="true">
            <div class="sfg-split-main">
              <div class="sfg-panel sfg-panel-canvas">
                <div class="sfg-panel-head">
                  <span class="sfg-panel-title">${formatMathHtml('Initial Mass Function $dN / d\\log_{10} M_\\star$ vs. Chabrier (2005) & Kroupa (2001)')}</span>
                  <span class="sfg-readout mono" data-slot="sfg-imf-readout">Normalized over [0.05, 100] M<sub>&odot;</sub></span>
                </div>
                <div class="sfg-canvas-wrap">
                  <canvas role="img" class="sfg-canvas" data-slot="sfg-imf-canvas" aria-label="Starforge Gmc sfg imf plot"></canvas>
                </div>
              </div>
              <div class="sfg-side-stack">
                <div class="sfg-panel sfg-panel-compact">
                  <div class="sfg-panel-head">
                    <span class="sfg-panel-title">IMF Goodness-of-Fit &amp; Cluster Census</span>
                    <span class="sfg-pill-accent">KS &amp; ${formatMathHtml('$\\chi^2_\\nu$')}</span>
                  </div>
                  <div class="sfg-stats-box" data-slot="sfg-imf-stats"></div>
                </div>
              </div>
            </div>
          </section>

          <!-- Tab 3: Column-Density N-PDF & Virial State -->
          <section id="sfg-pane-npdf" class="sfg-pane" data-sfg-pane="npdf" role="tabpanel" aria-labelledby="sfg-tab-npdf" aria-hidden="true">
            <div class="sfg-split-main">
              <div class="sfg-panel sfg-panel-canvas">
                <div class="sfg-panel-head">
                  <span class="sfg-panel-title">${formatMathHtml('Column-Density $N$-PDF: Log-Normal Core ($\\sigma_{\\ln\\Sigma}$) + Self-Gravity Tail ($N^{-\\alpha}$)')}</span>
                  <span class="sfg-readout mono" data-slot="sfg-npdf-readout">Log-normal turbulence + gravoturbulent collapse</span>
                </div>
                <div class="sfg-canvas-wrap">
                  <canvas role="img" class="sfg-canvas" data-slot="sfg-npdf-canvas" aria-label="Starforge Gmc sfg npdf plot"></canvas>
                </div>
              </div>
              <div class="sfg-side-stack">
                <div class="sfg-panel sfg-panel-compact">
                  <div class="sfg-panel-head">
                    <span class="sfg-panel-title">${formatMathHtml('Virial Equilibrium $\\alpha_{\\rm vir} = 5\\sigma_{1\\mathrm{D}}^2 R / (GM)$')}</span>
                    <span class="sfg-pill-accent">MHD &amp; Energy Balance</span>
                  </div>
                  <div class="sfg-stats-box" data-slot="sfg-virial-card"></div>
                </div>
              </div>
            </div>
          </section>

          <!-- Tab 4: SFE(t), Feedback Budget & Data Access -->
          <section id="sfg-pane-sfe" class="sfg-pane" data-sfg-pane="sfe" role="tabpanel" aria-labelledby="sfg-tab-sfe" aria-hidden="true">
            <div class="sfg-split-even">
              <div class="sfg-panel sfg-panel-sfe-col">
                <div class="sfg-panel-head">
                  <span class="sfg-panel-title">${formatMathHtml('Star Formation Efficiency $\\mathrm{SFE}(t)$ & Virial Evolution $\\alpha_{\\rm vir}(t)$')}</span>
                  <span class="sfg-readout mono" data-slot="sfg-sfe-readout">Cloud collapse to feedback dispersal</span>
                </div>
                <div class="sfg-canvas-wrap sfg-canvas-wrap-half">
                  <canvas role="img" class="sfg-canvas" data-slot="sfg-sfe-canvas" aria-label="Starforge Gmc sfg sfe plot"></canvas>
                </div>
                <div class="sfg-feedback-section" role="status" aria-live="polite">
                  <div class="sfg-subhead">${formatMathHtml('Feedback Momentum Injection Budget ($\\dot{P}_{\\rm jet}$, H II $Q_0$, Winds, SNe)')}</div>
                  <div class="sfg-feedback-bars" data-slot="sfg-feedback-bars" role="status" aria-live="polite"></div>
                </div>
              </div>

              <div class="sfg-panel sfg-panel-guide">
                <div class="sfg-panel-head">
                  <span class="sfg-panel-title">STARFORGE Public Release, starforge-tools &amp; Attribution</span>
                  <span class="sfg-pill-ok">CC-BY 4.0</span>
                </div>
                <div class="sfg-guide-body" data-slot="sfg-data-guide"></div>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="sfg-status"]')!;
    this.presetSelectEl = this.el.querySelector('[data-slot="sfg-preset"]')!;
    this.epochSliderEl = this.el.querySelector('[data-slot="sfg-epoch"]')!;
    this.epochValEl = this.el.querySelector('[data-slot="sfg-epoch-val"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="sfg-kpi-strip"]')!;
    this.cmapSelectEl = this.el.querySelector('[data-slot="sfg-cmap"]')!;

    this.mapCanvasEl = this.el.querySelector('[data-slot="sfg-map-canvas"]')!;
    this.mapReadoutEl = this.el.querySelector('[data-slot="sfg-map-readout"]')!;
    this.ladderEl = this.el.querySelector('[data-slot="sfg-ladder"]')!;
    this.schemaEl = this.el.querySelector('[data-slot="sfg-schema"]')!;

    this.imfCanvasEl = this.el.querySelector('[data-slot="sfg-imf-canvas"]')!;
    this.imfReadoutEl = this.el.querySelector('[data-slot="sfg-imf-readout"]')!;
    this.imfStatsEl = this.el.querySelector('[data-slot="sfg-imf-stats"]')!;

    this.npdfCanvasEl = this.el.querySelector('[data-slot="sfg-npdf-canvas"]')!;
    this.npdfReadoutEl = this.el.querySelector('[data-slot="sfg-npdf-readout"]')!;
    this.virialCardEl = this.el.querySelector('[data-slot="sfg-virial-card"]')!;

    this.sfeCanvasEl = this.el.querySelector('[data-slot="sfg-sfe-canvas"]')!;
    this.sfeReadoutEl = this.el.querySelector('[data-slot="sfg-sfe-readout"]')!;
    this.feedbackBarsEl = this.el.querySelector('[data-slot="sfg-feedback-bars"]')!;
    this.dataGuideEl = this.el.querySelector('[data-slot="sfg-data-guide"]')!;
  }

  private bindEvents(): void {
    this.unbindBackdropGuard = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-sfg-close]')?.addEventListener('click', () => this.close());

    this.presetSelectEl.addEventListener('change', () => {
      if (this.destroyed) return;
      const candidate = this.presetSelectEl.value;
      if (!STARFORGE_PRESET_IDS.has(candidate)) {
        this.presetSelectEl.value = this.presetId;
        return;
      }
      this.presetId = candidate;
      uisfx.play('click');
      void this.fetchAnalysis();
    });

    this.epochSliderEl.addEventListener('input', () => {
      if (this.destroyed) return;
      const rawStr = this.epochSliderEl.value.trim();
      const raw = Number(rawStr);
      if (!rawStr || !Number.isFinite(raw)) {
        this.epochSliderEl.value = this.tOverTff.toFixed(2);
        return;
      }
      const next = clampEpoch(raw, this.tOverTff);
      this.tOverTff = next;
      if (raw !== next) {
        this.epochSliderEl.value = next.toFixed(2);
      }
      this.epochValEl.textContent = this.tOverTff.toFixed(2);
      if (this.sliderTimer !== null) window.clearTimeout(this.sliderTimer);
      this.sliderTimer = window.setTimeout(() => {
        this.sliderTimer = null;
        if (this.destroyed || !this.openState) return;
        void this.fetchAnalysis();
      }, 90);
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-sfg-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.sfgTab as StarforgeTabId;
        if (STARFORGE_TAB_IDS.has(next)) {
          this.setActiveTab(next);
        }
      });
    });

    this.el.querySelector<HTMLInputElement>('[data-sfg-toggle="sinks"]')?.addEventListener('change', (e) => {
      if (this.destroyed) return;
      this.showSinks = (e.currentTarget as HTMLInputElement).checked;
      this.drawColumnMap();
    });

    this.el.querySelector<HTMLInputElement>('[data-sfg-toggle="jets"]')?.addEventListener('change', (e) => {
      if (this.destroyed) return;
      this.showJets = (e.currentTarget as HTMLInputElement).checked;
      this.drawColumnMap();
    });

    this.cmapSelectEl.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = this.cmapSelectEl.value as StarforgeColormapId;
      if (!STARFORGE_COLORMAPS.has(next)) {
        this.cmapSelectEl.value = this.cmap;
        return;
      }
      this.cmap = next;
      this.drawColumnMap();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-sfg-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fmt = btn.dataset.sfgExport as 'csv' | 'latex' | 'bibtex';
        if (fmt === 'csv' || fmt === 'latex' || fmt === 'bibtex') {
          void this.handleExport(fmt);
        }
      });
    });

    this.dataGuideEl.addEventListener('click', (e) => {
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
      if (!target.closest('[data-sfg-copy-snippet]')) return;
      const snippet = this.data?.data_guide?.python_snippet;
      if (typeof snippet !== 'string' || snippet.length === 0) return;
      void copyText(snippet).then((ok) => {
        if (this.destroyed || !this.openState) return;
        if (ok) {
          uisfx.play('select');
          this.opts.onNotify?.('Copied starforge-tools snippet', 'Ready to paste in terminal');
        } else {
          this.opts.onNotify?.('Copy failed', 'Clipboard unavailable');
        }
      });
    });

    this.mapCanvasEl.addEventListener('mousemove', (e) => this.handleMapHover(e));
    this.mapCanvasEl.addEventListener('mouseleave', () => {
      if (!this.data?.column_map) return;
      const sinkCount = Array.isArray(this.data.sinks) ? this.data.sinks.length : 0;
      this.mapReadoutEl.innerHTML = formatMathHtml(`Mean $\\log_{10} N_{\\rm H₂}$ = ${safeFixed(this.data.column_map.mean_log10_nh2, 2)} cm^-2, ${sinkCount} PartType5 sinks shown`);
    });
  }

  private scheduleRedraw(): void {
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.redrawRafId = requestAnimationFrame(() => {
        this.redrawRafId = null;
        if (this.destroyed || !this.openState) return;
        this.redrawActiveCanvas();
      });
    } else if (!this.destroyed && this.openState) {
      this.redrawActiveCanvas();
    }
  }

  setActiveTab(tab: StarforgeTabId): void {
    if (this.destroyed || !STARFORGE_TAB_IDS.has(tab)) return;
    this.activeTab = tab;
    uisfx.play('click');
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-sfg-tab]')), (b) => b.dataset.sfgTab === tab);
    this.el.querySelectorAll<HTMLElement>('[data-sfg-pane]').forEach((p) => {
      const active = p.dataset.sfgPane === tab;
      p.classList.toggle('active', active);
      p.setAttribute('aria-hidden', active ? 'false' : 'true');
    });
    this.scheduleRedraw();
  }

  open(initialPreset?: string): void {
    if (this.destroyed) return;
    if (initialPreset && STARFORGE_PRESET_IDS.has(initialPreset)) {
      this.presetId = initialPreset;
      this.presetSelectEl.value = initialPreset;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (store.get().colorblindSafe) {
      this.cmap = 'cividis';
      this.cmapSelectEl.value = 'cividis';
    }
    this.attachResizeObserver();
    uisfx.play('popover-open');
    void this.fetchAnalysis();
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  isOpen(): boolean {
    return this.openState;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._unbindRovingTablists();
    this.unbindBackdropGuard?.();
    this.unbindBackdropGuard = null;
    this.openState = false;
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }

  dispose(): void {
    this.destroy();
  }

  private cancelPendingRequests(): void {
    if (this.sliderTimer !== null) {
      window.clearTimeout(this.sliderTimer);
      this.sliderTimer = null;
    }
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
    if (this.abortCtrl) {
      this.abortCtrl.abort();
      this.abortCtrl = null;
    }
    if (this.exportAbortCtrl) {
      this.exportAbortCtrl.abort();
      this.exportAbortCtrl = null;
    }
    this.reqSeq += 1;
  }

  private attachResizeObserver(): void {
    if (this.ro || typeof ResizeObserver === 'undefined') return;
    const dialog = this.el.querySelector<HTMLElement>('[data-sfg-dialog]');
    if (!dialog) return;
    this.ro = new ResizeObserver(() => {
      if (this.openState && this.data) {
        this.redrawActiveCanvas();
      }
    });
    this.ro.observe(dialog);
  }

  private detachResizeObserver(): void {
    this.ro?.disconnect();
    this.ro = null;
  }

  private async fetchAnalysis(): Promise<void> {
    if (this.destroyed) return;
    if (this.abortCtrl) this.abortCtrl.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.statusEl.textContent = 'Computing...';
    this.statusEl.removeAttribute?.('data-state');

    try {
      const resp = await fetch(`${API_BASE}/api/starforge/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset_id: this.presetId,
          t_over_tff: clampEpoch(this.tOverTff),
          grid_size: 64,
        }),
        signal: ctrl.signal,
      });
      if (this.destroyed || !this.openState || ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const payload = (await resp.json()) as StarforgeAnalyzeResponse;
      if (this.destroyed || !this.openState || ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (!payload || typeof payload !== 'object') {
        throw new Error('Invalid STARFORGE response');
      }
      this.data = payload;
      this.statusEl.textContent = `${safeFixed(payload.elapsed_ms, 1, '0.0')} ms`;
      this.renderDataPanels();
      this.scheduleRedraw();
    } catch (err) {
      if (this.destroyed || !this.openState || ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError' || seq !== this.reqSeq) return;
      this.statusEl.textContent = 'Error';
      this.statusEl.setAttribute?.('data-state', 'error');
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('STARFORGE GMC request failed', msg);
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed || !this.openState) return;
    if (format !== 'csv' && format !== 'latex' && format !== 'bibtex') return;
    if (this.exportAbortCtrl) this.exportAbortCtrl.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/starforge/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset_id: this.presetId,
          t_over_tff: clampEpoch(this.tOverTff),
          format,
        }),
        signal: ctrl.signal,
      });
      if (this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as {
        filename?: string;
        csv?: string | null;
        apj_latex?: string | null;
        bibtex?: string | null;
      };
      if (this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!json || typeof json !== 'object') throw new Error('Invalid export payload');
      const safeName = sanitizeExportFilename(json.filename, `starforge_gmc.${format === 'csv' ? 'csv' : format === 'latex' ? 'tex' : 'bib'}`);
      if (format === 'csv' && typeof json.csv === 'string' && json.csv.length > 0) {
        downloadBlob(safeName, new Blob([json.csv], { type: 'text/csv;charset=utf-8' }));
        uisfx.play('select');
        this.opts.onNotify?.('Downloaded STARFORGE CSV', safeName);
      } else if (format === 'latex' && typeof json.apj_latex === 'string' && json.apj_latex.length > 0) {
        const ok = await copyText(json.apj_latex);
        if (this.destroyed || !this.openState || ctrl.signal.aborted) return;
        if (ok) {
          uisfx.play('select');
          this.opts.onNotify?.('Copied ApJ deluxetable* LaTeX', safeName);
        } else {
          this.opts.onNotify?.('Copy failed', 'Clipboard unavailable');
        }
      } else if (format === 'bibtex' && typeof json.bibtex === 'string' && json.bibtex.length > 0) {
        const ok = await copyText(json.bibtex);
        if (this.destroyed || !this.openState || ctrl.signal.aborted) return;
        if (ok) {
          uisfx.play('select');
          this.opts.onNotify?.('Copied STARFORGE BibTeX (CC-BY 4.0)', 'Grudic+21/22, Guszejnov+21/22');
        } else {
          this.opts.onNotify?.('Copy failed', 'Clipboard unavailable');
        }
      } else {
        throw new Error('Empty export payload');
      }
    } catch (err) {
      if (this.destroyed || !this.openState || ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('Export failed', msg);
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderDataPanels(): void {
    const d = this.data;
    if (!d || !d.preset || !d.virial || !d.imf || !d.npdf || !d.feedback || !d.column_map) return;

    // 1. KPI Strip
    const mCloudScaled = Number.isFinite(d.preset.m_cloud_msun) ? (d.preset.m_cloud_msun / 1e4).toFixed(1) : null;
    const kpis: Array<{ label: string; value: string; sub: string; tone?: string }> = [
      {
        label: formatMathHtml('Cloud Mass $M_{\\rm cloud}$'),
        value: mCloudScaled !== null ? formatMathHtml(`$${mCloudScaled}\\times 10^4\\,M_\\odot$`) : '—',
        sub: `${safeFixed(d.preset.r_cloud_pc, 0)} pc radius, ${safeFixed(d.preset.min_spatial_res_au, 0)} AU min`,
      },
      {
        label: formatMathHtml('Virial Param. $\\alpha_{\\rm vir}$'),
        value: safeFixed(d.virial.alpha_vir, 2),
        sub: formatMathHtml(`$\\sigma_{1\\mathrm{D}} = ${safeFixed(d.virial.sigma_1d_kms, 2)}$ km s$^{-1}$`),
        tone: Number.isFinite(d.virial.alpha_vir) && d.virial.alpha_vir > 2.4 ? 'warn' : 'ok',
      },
      {
        label: formatMathHtml('Star Form. Eff. $\\mathrm{SFE}(t)$'),
        value: `${safeScaledFixed(d.sfe_current, 100, 2)}%`,
        sub: `${safeRoundLocale(d.imf.n_stars_total)} sinks (${safeFixed(d.t_myr, 2)} Myr)`,
      },
      {
        label: formatMathHtml('IMF Peak $M_{\\rm peak}$'),
        value: formatMathHtml(`$${safeFixed(d.imf.m_peak_msun, 2)}\\,M_\\odot$`),
        sub: formatMathHtml(`Chabrier $D_{\\rm KS} = ${safeFixed(d.imf.ks_d_chabrier05, 3)}$`),
      },
      {
        label: formatMathHtml('$N$-PDF $\\sigma_{\\ln\\Sigma}$ / $\\alpha_{\\rm tail}$'),
        value: `${safeFixed(d.npdf.sigma_ln_sigma, 2)} / ${safeFixed(d.npdf.powerlaw_alpha, 2)}`,
        sub: formatMathHtml(`$f(>10^{22}) = ${safeScaledFixed(d.npdf.dense_mass_fraction_1e22, 100, 1)}\\%$`),
      },
      {
        label: formatMathHtml('Jet $\\dot{P}_{\\rm jet}$ / $\\log_{10} Q_0$'),
        value: d.preset.jets_enabled ? fmtSci(d.feedback.p_dot_jet_msun_kms_myr, 1) : 'OFF',
        sub: formatMathHtml(`$\\log_{10} Q_0 = ${safeFixed(d.feedback.log10_q0_ionizing_s1, 1)}$ s$^{-1}$`),
      },
    ];
    this.kpiStripEl.innerHTML = kpis
      .map(
        (k) => `
      <div class="sfg-kpi-card${k.tone ? ` tone-${k.tone}` : ''}">
        <div class="sfg-kpi-label">${k.label}</div>
        <div class="sfg-kpi-value mono">${k.value}</div>
        <div class="sfg-kpi-sub">${k.sub}</div>
      </div>`,
      )
      .join('');

    // 2. Scale Ladder
    const ladder = Array.isArray(d.scale_ladder) ? d.scale_ladder : [];
    this.ladderEl.innerHTML = ladder
      .map(
        (tier) => `
      <div class="sfg-ladder-row${tier.is_starforge ? ' is-active' : ''}">
        <div class="sfg-ladder-top">
          <span class="sfg-ladder-name">${escapeHtml(tier.label)}</span>
          <span class="sfg-ladder-range mono">${escapeHtml(tier.spatial_range)}</span>
        </div>
        <div class="sfg-ladder-meta">
          <span>${escapeHtml(Array.isArray(tier.suites) ? tier.suites.join(', ') : '')}</span>
          <span class="sfg-sep-bar" aria-hidden="true"></span>
          <span>${escapeHtml(tier.mass_resolution)}</span>
        </div>
      </div>`,
      )
      .join('');

    // 3. Schema Inspector
    const sc = d.schema_inspection;
    const pt0 = sc && Array.isArray(sc.part_type0_resolved) ? sc.part_type0_resolved : [];
    const pt5 = sc && Array.isArray(sc.part_type5_resolved) ? sc.part_type5_resolved : [];
    this.schemaEl.innerHTML = `
      <div class="sfg-schema-head">
        <span class="mono">${escapeHtml(sc?.detected_code ?? '')}</span>
        <span class="sfg-schema-pct mono">${safeFixed(sc?.schema_completeness_pct, 0)}% complete</span>
      </div>
      <div class="sfg-schema-units">
        <span>Length: ${escapeHtml(sc?.length_unit_label ?? '')}</span>
        <span>Mass: ${escapeHtml(sc?.mass_unit_label ?? '')}</span>
      </div>
      <div class="sfg-schema-cols">
        <div>
          <div class="sfg-schema-group-title">PartType0 (Molecular Gas)</div>
          <div class="sfg-chip-wrap">${pt0
            .map((f) => `<span class="sfg-field-chip mono">${escapeHtml(String(f).replace('PartType0/', ''))}</span>`)
            .join('')}</div>
        </div>
        <div>
          <div class="sfg-schema-group-title">PartType5 (Sinks / Protostars)</div>
          <div class="sfg-chip-wrap">${pt5
            .map((f) => `<span class="sfg-field-chip sfg-chip-sink mono">${escapeHtml(String(f).replace('PartType5/', ''))}</span>`)
            .join('')}</div>
        </div>
      </div>
    `;

    // 4. IMF Stats Scorecard
    const imf = d.imf;
    this.imfStatsEl.innerHTML = `
      <div class="sfg-preset-note">${escapeHtml(d.preset.description ?? '')}</div>
      <div class="sfg-kv-grid">
        <div class="sfg-kv"><span>Total Sink Stars (${formatMathHtml('$N_\\star$')})</span><strong class="mono">${safeRoundLocale(imf.n_stars_total)}</strong></div>
        <div class="sfg-kv"><span>Total Stellar Mass (${formatMathHtml('$M_\\star$')})</span><strong class="mono">${safeFixed(imf.m_stars_total_msun, 1)} M<sub>&odot;</sub></strong></div>
        <div class="sfg-kv"><span>IMF Peak Mass (${formatMathHtml('$M_{\\rm peak}$')})</span><strong class="mono">${safeFixed(imf.m_peak_msun, 2)} M<sub>&odot;</sub></strong></div>
        <div class="sfg-kv"><span>Median / Mean Mass</span><strong class="mono">${safeFixed(imf.m_median_msun, 2)} / ${safeFixed(imf.m_mean_msun, 2)} M<sub>&odot;</sub></strong></div>
        <div class="sfg-kv"><span>Most Massive O-Star (${formatMathHtml('$M_{\\max}$')})</span><strong class="mono">${safeFixed(imf.m_max_msun, 1)} M<sub>&odot;</sub></strong></div>
        <div class="sfg-kv"><span>High-Mass Slope (${formatMathHtml('$\\Gamma_{\\rm high}$')})</span><strong class="mono">${safeFixed(imf.high_mass_slope_gamma, 2)} (Salpeter = -1.35)</strong></div>
      </div>
      <table class="sfg-mini-table">
        <thead>
          <tr>
            <th>Reference IMF</th>
            <th>${formatMathHtml('$D_{\\rm KS}$')}</th>
            <th>${formatMathHtml('$p_{\\rm KS}$')}</th>
            <th>${formatMathHtml('$\\chi^2_\\nu$')}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Chabrier (2005)</td>
            <td class="mono">${safeFixed(imf.ks_d_chabrier05, 4)}</td>
            <td class="mono">${safeFixed(imf.ks_p_chabrier05, 3)}</td>
            <td class="mono">${safeFixed(imf.chi2_red_chabrier05, 2)}</td>
          </tr>
          <tr>
            <td>Kroupa (2001)</td>
            <td class="mono">${safeFixed(imf.ks_d_kroupa01, 4)}</td>
            <td class="mono">${safeFixed(imf.ks_p_kroupa01, 3)}</td>
            <td class="mono">${safeFixed(imf.chi2_red_kroupa01, 2)}</td>
          </tr>
        </tbody>
      </table>
      <div class="sfg-ref-foot">Calibrated preset source: ${escapeHtml(d.preset.reference ?? '')}</div>
    `;

    // 5. Virial & Energy Balance Card
    const v = d.virial;
    const eMax = Math.max(
      finiteOr(v.e_kin_erg),
      finiteOr(v.e_grav_abs_erg),
      finiteOr(v.e_mag_erg),
      finiteOr(v.e_th_erg),
      1.0,
    );
    const energyRows = [
      { label: formatMathHtml('Kinetic $E_{\\rm kin}$'), val: finiteOr(v.e_kin_erg), color: '#38bdf8' },
      { label: formatMathHtml('Gravitational $|E_{\\rm grav}|$'), val: finiteOr(v.e_grav_abs_erg), color: '#f59e0b' },
      { label: formatMathHtml('Magnetic $E_{\\rm mag}$'), val: finiteOr(v.e_mag_erg), color: '#a855f7' },
      { label: formatMathHtml('Thermal $E_{\\rm th}$'), val: finiteOr(v.e_th_erg), color: '#34d399' },
    ];
    this.virialCardEl.innerHTML = `
      <div class="sfg-regime-banner" role="status" aria-live="polite">${escapeHtml(v.virial_regime ?? '')}</div>
      <div class="sfg-kv-grid">
        <div class="sfg-kv"><span>${formatMathHtml('$\\alpha_{\\rm vir} = 5\\sigma_{1\\mathrm{D}}^2 R/(GM)$')}</span><strong class="mono">${safeFixed(v.alpha_vir, 3)}</strong></div>
        <div class="sfg-kv"><span>${formatMathHtml('$\\sigma_{1\\mathrm{D}}$ / $\\sigma_{3\\mathrm{D}}$')}</span><strong class="mono">${safeFixed(v.sigma_1d_kms, 2)} / ${safeFixed(v.sigma_3d_kms, 2)} km/s</strong></div>
        <div class="sfg-kv"><span>${formatMathHtml('Sonic Mach $M_s$ ($c_s$)')}</span><strong class="mono">${safeFixed(v.mach_sonic, 1)} (${safeFixed(v.c_s_kms, 2)} km/s)</strong></div>
        <div class="sfg-kv"><span>${formatMathHtml('Alfvén Mach $M_A$ ($v_A$)')}</span><strong class="mono">${safeFixed(v.mach_alfven, 2)} (${safeFixed(v.v_alfven_kms, 2)} km/s)</strong></div>
        <div class="sfg-kv"><span>${formatMathHtml('$t_{\\rm ff}$ / $t_{\\rm cross}$')}</span><strong class="mono">${safeFixed(v.t_ff_myr, 2)} / ${safeFixed(v.t_cross_myr, 2)} Myr</strong></div>
        <div class="sfg-kv"><span>${formatMathHtml('Jeans Mass $M_J$ / $\\bar{n}_{\\rm H₂}$')}</span><strong class="mono">${safeFixed(v.jeans_mass_msun, 1)} M<sub>&odot;</sub> / ${safeFixed(v.mean_nh2_cm3, 0)} cm<sup>&minus;3</sup></strong></div>
        <div class="sfg-kv"><span>${formatMathHtml('Turbulent Width $\\sigma_{\\ln\\Sigma}$')}</span><strong class="mono">${safeFixed(d.npdf.sigma_ln_sigma, 3)}</strong></div>
        <div class="sfg-kv"><span>${formatMathHtml('Power-Law Tail $\\alpha_{\\rm tail}$')}</span><strong class="mono">${safeFixed(d.npdf.powerlaw_alpha, 2)} (at log N = ${safeFixed(d.npdf.transition_log10_nh2, 2)})</strong></div>
      </div>
      <div class="sfg-energy-bars">
        <div class="sfg-subhead">Cloud Energy Partition (erg)</div>
        ${energyRows
          .map(
            (r) => `
          <div class="sfg-bar-row">
            <span class="sfg-bar-lbl">${r.label}</span>
            <div class="sfg-bar-track"><div class="sfg-bar-fill" style="width:${Math.max(4, Math.min(100, (100 * Math.max(0, r.val)) / eMax)).toFixed(1)}%;background:${r.color}"></div></div>
            <span class="sfg-bar-val mono">${fmtSci(r.val, 2)}</span>
          </div>`,
          )
          .join('')}
      </div>
    `;

    // 6. Feedback Budget Bars
    const fb = d.feedback;
    const fbChannels = Array.isArray(fb.channels) ? fb.channels : [];
    const chColors: Record<string, string> = {
      jets: '#38bdf8',
      hii: '#f59e0b',
      rad: '#ec4899',
      winds: '#a855f7',
      sne: '#ef4444',
    };
    this.feedbackBarsEl.innerHTML = `
      <div class="sfg-fb-summary">
        <span>Dispersal Ratio ${formatMathHtml('$P_{\\rm fb}/P_{\\rm bind}$')}: <strong class="mono">${safeFixed(fb.dispersal_ratio, 2)}</strong></span>
        <span class="sfg-sep-bar" aria-hidden="true"></span>
        <span>${formatMathHtml('$f_{\\rm HII}$')}: <strong class="mono">${safeScaledFixed(fb.f_hii_ionized, 100, 1)}%</strong></span>
        <span class="sfg-sep-bar" aria-hidden="true"></span>
        <span>SNe: <strong class="mono">${safeRoundLocale(fb.n_supernovae)}</strong></span>
      </div>
      ${fbChannels
        .map(
          (ch) => {
            const pct = clampFinite(ch.momentum_share_pct, 0, 100, 0);
            return `
        <div class="sfg-bar-row${ch.active ? '' : ' is-disabled'}" data-tooltip="${escapeHtml(ch.physical_role ?? '')}">
          <span class="sfg-bar-lbl">${escapeHtml(ch.label ?? '')}${ch.active ? '' : ' (Off)'}</span>
          <div class="sfg-bar-track"><div class="sfg-bar-fill" style="width:${Math.max(ch.active ? 3 : 0, pct).toFixed(1)}%;background:${chColors[ch.id] ?? '#94a3b8'}"></div></div>
          <span class="sfg-bar-val mono">${safeFixed(ch.momentum_share_pct, 1)}%</span>
        </div>`;
          },
        )
        .join('')}
    `;

    // 7. Data Access & CC-BY 4.0 Guide
    const g = d.data_guide;
    const docsHref = safeHttpUrl(g?.docs_url);
    const archives = g && Array.isArray(g.archives) ? g.archives : [];
    const citations = g && Array.isArray(g.primary_citations) ? g.primary_citations : [];
    this.dataGuideEl.innerHTML = `
      <div class="sfg-guide-card">
        <div class="sfg-guide-label">CC-BY 4.0 Attribution Requirement</div>
        <div class="sfg-guide-attr">${escapeHtml(g?.attribution_cc_by_4 ?? '')}</div>
        <div class="sfg-guide-text">${escapeHtml(g?.license ?? '')}</div>
      </div>

      <div class="sfg-guide-card">
        <div class="sfg-guide-label">Public Archives &amp; starforge-tools</div>
        <div class="sfg-guide-link-row">
          ${docsHref
            ? `<a href="${escapeHtml(docsHref)}" target="_blank" rel="noopener noreferrer" class="sfg-doc-link">starforge-tools Get Data Documentation ↗</a>`
            : '<span class="sfg-guide-text">starforge-tools documentation URL unavailable</span>'}
        </div>
        <ul class="sfg-guide-list">
          ${archives.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}
        </ul>
      </div>

      <div class="sfg-guide-card">
        <div class="sfg-guide-label-row">
          <span class="sfg-guide-label">Quick Fetch &amp; Local BYO HDF5 Workflow</span>
          <button type="button" class="sfg-copy-chip" data-sfg-copy-snippet>Copy Snippet</button>
        </div>
        <pre class="sfg-code-block mono">${escapeHtml(g?.python_snippet ?? '')}</pre>
        <div class="sfg-guide-text">${escapeHtml(g?.byo_hdf5_note ?? '')}</div>
      </div>

      <div class="sfg-guide-card">
        <div class="sfg-guide-label">Primary STARFORGE References</div>
        <ul class="sfg-guide-list">
          ${citations.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}
        </ul>
      </div>
    `;

    const sinkCount = Array.isArray(d.sinks) ? d.sinks.length : 0;
    this.mapReadoutEl.innerHTML = formatMathHtml(`Mean $\\log_{10} N_{\\rm H₂}$ = ${safeFixed(d.column_map.mean_log10_nh2, 2)} cm^-2, ${sinkCount} PartType5 sinks shown`);
  }

  private redrawActiveCanvas(): void {
    if (!this.data) return;
    if (this.activeTab === 'map') this.drawColumnMap();
    else if (this.activeTab === 'imf') this.drawImfChart();
    else if (this.activeTab === 'npdf') this.drawNpdfChart();
    else if (this.activeTab === 'sfe') this.drawSfeChart();
  }

  private setupCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    const rect = canvas.getBoundingClientRect();
    const rawW = Number.isFinite(rect.width) ? rect.width : 0;
    const rawH = Number.isFinite(rect.height) ? rect.height : 0;
    const w = Math.max(240, Math.floor(rawW));
    const h = Math.max(180, Math.floor(rawH));
    const rawDpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1;
    const dpr = Math.max(1, Math.min(rawDpr || 1, 2));
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private paletteColors() {
    const isLight = store.get().theme === 'light';
    return {
      isLight,
      bg: isLight ? '#fafaf6' : '#0b0e14',
      plotBg: isLight ? '#ffffff' : '#0f141d',
      grid: isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(148, 163, 184, 0.14)',
      axis: isLight ? 'rgba(15, 23, 42, 0.45)' : 'rgba(203, 213, 225, 0.40)',
      text: isLight ? '#0f172a' : '#e2e8f0',
      muted: isLight ? '#475569' : '#94a3b8',
      gold: isLight ? '#b45309' : '#f59e0b',
      cyan: isLight ? '#0369a1' : '#38bdf8',
      emerald: isLight ? '#047857' : '#34d399',
      violet: isLight ? '#7c3aed' : '#c084fc',
      rose: isLight ? '#be123c' : '#fb7185',
    };
  }

  private drawColumnMap(): void {
    const d = this.data;
    if (!d?.column_map || !d.preset) return;
    const setup = this.setupCanvas(this.mapCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const c = this.paletteColors();

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 76;
    const padT = 22;
    const padB = 46;
    const size = Math.max(120, Math.min(w - padL - padR, h - padT - padB));
    const ox = Math.floor(padL + (w - padL - padR - size) * 0.5);
    const oy = Math.floor(padT + (h - padT - padB - size) * 0.5);
    this.mapDrawBox = { x: ox, y: oy, size };

    const map = d.column_map;
    const nRaw = Math.floor(finiteOr(map.grid_size, 0));
    const n = Math.max(1, Math.min(512, nRaw));
    const grid = Array.isArray(map.log10_nh2_grid) ? map.log10_nh2_grid : [];
    const vmin = Math.max(19.5, finiteOr(map.log10_nh2_min, 19.5));
    const vmax = Math.max(vmin + 0.5, finiteOr(map.log10_nh2_max, vmin + 0.5));
    const halfPc = Math.max(1e-3, finiteOr(map.half_extent_pc, 10));
    const sinks = Array.isArray(d.sinks) ? d.sinks : [];

    // Render pixel buffer via offscreen canvas for sharp smooth blitting
    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (octx && nRaw >= 1) {
      const img = octx.createImageData(n, n);
      for (let iy = 0; iy < n; iy++) {
        for (let ix = 0; ix < n; ix++) {
          const val = finiteOr(grid[iy * n + ix], vmin);
          const t = (val - vmin) / (vmax - vmin);
          const [r, g, b] = sampleColormapRgb(t, this.cmap);
          const rowFlip = n - 1 - iy;
          const idx = (rowFlip * n + ix) * 4;
          img.data[idx] = r;
          img.data[idx + 1] = g;
          img.data[idx + 2] = b;
          img.data[idx + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, ox, oy, size, size);
    }

    // Coordinate mapping helper (pc -> canvas px)
    const toPxX = (xPc: number) => ox + ((xPc + halfPc) / (2 * halfPc)) * size;
    const toPxY = (yPc: number) => oy + ((halfPc - yPc) / (2 * halfPc)) * size;

    // Cloud radius R_cloud dashed circle
    const rCloudPc = finiteOr(d.preset.r_cloud_pc, 0);
    if (rCloudPc > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      const rPx = (rCloudPc / (2 * halfPc)) * size;
      ctx.beginPath();
      ctx.arc(ox + size * 0.5, oy + size * 0.5, rPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Bipolar Protostellar Jets
    if (this.showJets && d.preset.jets_enabled) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, size, size);
      ctx.clip();
      const jetSinks = sinks.filter((s) => s && s.jet_active).slice(0, 120);
      for (const s of jetSinks) {
        if (!Number.isFinite(s.x_pc) || !Number.isFinite(s.y_pc) || !Number.isFinite(s.jet_length_pc)) continue;
        if (!Array.isArray(s.jet_axis_2d) || !Number.isFinite(s.jet_axis_2d[0]) || !Number.isFinite(s.jet_axis_2d[1])) continue;
        const sx = toPxX(s.x_pc);
        const sy = toPxY(s.y_pc);
        const lenPx = (s.jet_length_pc / (2 * halfPc)) * size;
        const dx = s.jet_axis_2d[0] * lenPx;
        const dy = -s.jet_axis_2d[1] * lenPx;
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
        ctx.lineWidth = finiteOr(s.mass_msun, 0) >= 2.0 ? 1.6 : 1.0;
        ctx.beginPath();
        ctx.moveTo(sx - dx, sy - dy);
        ctx.lineTo(sx + dx, sy + dy);
        ctx.stroke();
      }
      ctx.restore();
    }

    // PartType5 Sink / Protostar Overlay
    if (this.showSinks) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, size, size);
      ctx.clip();
      // Draw low-mass first, massive O-stars on top
      const ordered = sinks.slice().reverse().slice(0, 350);
      for (const s of ordered) {
        if (!s || !Number.isFinite(s.x_pc) || !Number.isFinite(s.y_pc)) continue;
        const sx = toPxX(s.x_pc);
        const sy = toPxY(s.y_pc);
        if (s.stage === 'massive_o_star') {
          const mass = Math.max(1e-3, finiteOr(s.mass_msun, 8));
          const rad = Math.max(2, Math.min(7.5, 3.2 + Math.log10(mass) * 2.4));
          ctx.fillStyle = '#38bdf8';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(sx, sy, rad, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else if (s.stage === 'accreting_protostar') {
          ctx.fillStyle = '#facc15';
          ctx.beginPath();
          ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = 'rgba(248, 250, 252, 0.78)';
          ctx.beginPath();
          ctx.arc(sx, sy, 1.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // Frame & Axes (pc)
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, size, size);

    ctx.fillStyle = c.muted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    const ticks = [-1, -0.5, 0, 0.5, 1];
    for (const f of ticks) {
      const valPc = f * halfPc;
      const px = ox + (0.5 + 0.5 * f) * size;
      ctx.beginPath();
      ctx.moveTo(px, oy + size);
      ctx.lineTo(px, oy + size + 4);
      ctx.stroke();
      ctx.fillText(valPc.toFixed(1), px, oy + size + 16);

      const py = oy + (0.5 - 0.5 * f) * size;
      ctx.beginPath();
      ctx.moveTo(ox - 4, py);
      ctx.lineTo(ox, py);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(valPc.toFixed(1), ox - 7, py + 3.5);
      ctx.textAlign = 'center';
    }

    drawMathText(ctx, 'x [pc]', ox + size * 0.5, oy + size + 34, {
      color: c.text,
      size: 11,
      align: 'center',
    });
    ctx.save();
    ctx.translate(ox - 38, oy + size * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'y [pc]', 0, 0, {
      color: c.text,
      size: 11,
      align: 'center',
    });
    ctx.restore();

    // Scale Bar in pc + AU resolution badge inside top-left of map
    const barPc = rCloudPc >= 15 ? 5.0 : 2.0;
    const barPx = (barPc / (2 * halfPc)) * size;
    ctx.fillStyle = 'rgba(10, 14, 22, 0.72)';
    ctx.fillRect(ox + 10, oy + 10, Math.max(barPx + 18, 134), 34);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ox + 18, oy + 24);
    ctx.lineTo(ox + 18 + barPx, oy + 24);
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `${barPc.toFixed(0)} pc, min dx = ${safeFixed(d.preset.min_spatial_res_au, 0)} AU`,
      ox + 18,
      oy + 38,
    );

    // Legend pills bottom-left inside map
    ctx.fillStyle = 'rgba(10, 14, 22, 0.76)';
    ctx.fillRect(ox + 10, oy + size - 30, 286, 20);
    ctx.font = `9.5px ${UI_SANS}`;
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(ox + 20, oy + size - 20, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.fillText('O-Star (\u22658 M\u2609)', ox + 28, oy + size - 16.5);

    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(ox + 134, oy + size - 20, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.fillText('Protostar', ox + 142, oy + size - 16.5);

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ox + 200, oy + size - 20);
    ctx.lineTo(ox + 214, oy + size - 20);
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.fillText('Bipolar Jet', ox + 220, oy + size - 16.5);

    // Vertical Colorbar on right
    const cbX = ox + size + 14;
    const cbW = 12;
    for (let py = 0; py < size; py++) {
      const t = 1.0 - py / Math.max(1, size - 1);
      const [r, g, b] = sampleColormapRgb(t, this.cmap);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, oy + py, cbW, 1.5);
    }
    ctx.strokeStyle = c.axis;
    ctx.strokeRect(cbX, oy, cbW, size);
    ctx.fillStyle = c.muted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const val = vmax - frac * (vmax - vmin);
      ctx.fillText(val.toFixed(1), cbX + cbW + 5, oy + frac * size + 3.5);
    }
    ctx.save();
    ctx.translate(cbX + cbW + 42, oy + size * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10 N_H2 [cm^-2]', 0, 0, {
      color: c.text,
      size: 10.5,
      align: 'center',
    });
    ctx.restore();
  }

  private handleMapHover(e: MouseEvent): void {
    const d = this.data;
    if (!d?.column_map) return;
    const rect = this.mapCanvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const { x, y, size } = this.mapDrawBox;
    if (!Number.isFinite(size) || size <= 0) return;
    if (mx < x || mx > x + size || my < y || my > y + size) return;

    const map = d.column_map;
    const gridSize = Math.floor(finiteOr(map.grid_size, 0));
    const halfPc = finiteOr(map.half_extent_pc, 0);
    if (gridSize <= 0 || halfPc <= 0) return;
    const u = (mx - x) / size;
    const v = 1.0 - (my - y) / size;
    const xPc = (u * 2 - 1) * halfPc;
    const yPc = (v * 2 - 1) * halfPc;
    const ix = Math.min(gridSize - 1, Math.max(0, Math.floor(u * gridSize)));
    const iy = Math.min(gridSize - 1, Math.max(0, Math.floor(v * gridSize)));
    const grid = Array.isArray(map.log10_nh2_grid) ? map.log10_nh2_grid : [];
    const logNh2 = finiteOr(grid[iy * gridSize + ix], finiteOr(map.mean_log10_nh2, NaN));

    // Find nearest sink within 1.2 pc
    let best: StarforgeSinkParticle | null = null;
    let bestD2 = 1.44;
    const sinks = Array.isArray(d.sinks) ? d.sinks : [];
    for (const s of sinks) {
      if (!s || !Number.isFinite(s.x_pc) || !Number.isFinite(s.y_pc)) continue;
      const d2 = (s.x_pc - xPc) ** 2 + (s.y_pc - yPc) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = s;
      }
    }
    if (best) {
      const stageTxt = typeof best.stage === 'string' ? best.stage.replace(/_/g, ' ') : 'sink';
      this.mapReadoutEl.innerHTML = formatMathHtml(`(${xPc.toFixed(1)}, ${yPc.toFixed(1)}) pc, $\\log N_{\\rm H₂}$ = ${safeFixed(logNh2, 2)}, Sink #${safeRoundLocale(best.particle_id)}: ${safeFixed(best.mass_msun, 2)} $M_\\odot$ (${stageTxt})`);
    } else {
      this.mapReadoutEl.innerHTML = formatMathHtml(`(${xPc.toFixed(1)}, ${yPc.toFixed(1)}) pc, $\\log_{10} N_{\\rm H₂}$ = ${safeFixed(logNh2, 2)} cm^-2`);
    }
  }

  private drawImfChart(): void {
    const d = this.data;
    if (!d?.imf || !d.preset) return;
    const setup = this.setupCanvas(this.imfCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const c = this.paletteColors();

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 24;
    const padT = 26;
    const padB = 48;
    const pw = Math.max(1, w - padL - padR);
    const ph = Math.max(1, h - padT - padB);

    ctx.fillStyle = c.plotBg;
    ctx.fillRect(padL, padT, pw, ph);

    const xMin = Math.log10(0.05);
    const xMax = Math.log10(100.0);
    const yMin = -3.4;
    const yMax = 0.25;

    const toX = (lm: number) => padL + ((lm - xMin) / (xMax - xMin)) * pw;
    const toY = (lp: number) => padT + ((yMax - lp) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    const xTicks = [-1, 0, 1, 2];
    for (const xt of xTicks) {
      const px = toX(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
    }
    for (let yt = -3; yt <= 0; yt++) {
      const py = toY(yt);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
    }

    // Simulated IMF bars + Poisson error bars
    const bins = Array.isArray(d.imf.bins) ? d.imf.bins : [];
    const barW = Math.max(6, (pw / Math.max(1, bins.length)) * 0.72);
    for (const b of bins) {
      if (!b || !Number.isFinite(b.pdf_sim) || !Number.isFinite(b.log10_m_center) || b.pdf_sim <= 0) continue;
      const lp = Math.max(yMin, Math.log10(b.pdf_sim));
      const cx = toX(b.log10_m_center);
      const cy = toY(lp);
      ctx.fillStyle = c.isLight ? 'rgba(3, 105, 161, 0.20)' : 'rgba(56, 189, 248, 0.22)';
      ctx.strokeStyle = c.cyan;
      ctx.lineWidth = 1.25;
      ctx.fillRect(cx - barW * 0.5, cy, barW, padT + ph - cy);
      ctx.strokeRect(cx - barW * 0.5, cy, barW, padT + ph - cy);

      // Error bar
      const err = Math.max(0, finiteOr(b.pdf_err, 0));
      const hi = Math.log10(Math.max(1e-5, b.pdf_sim + err));
      const lo = Math.log10(Math.max(1e-5, b.pdf_sim - err));
      ctx.beginPath();
      ctx.moveTo(cx, toY(Math.min(yMax, hi)));
      ctx.lineTo(cx, toY(Math.max(yMin, lo)));
      ctx.stroke();
    }

    // Chabrier (2005) curve
    ctx.save();
    ctx.strokeStyle = c.gold;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let chabStarted = false;
    for (const b of bins) {
      if (!b || !Number.isFinite(b.log10_m_center) || !Number.isFinite(b.pdf_chabrier05)) continue;
      const px = toX(b.log10_m_center);
      const py = toY(Math.max(yMin, Math.log10(Math.max(1e-5, b.pdf_chabrier05))));
      if (!chabStarted) {
        ctx.moveTo(px, py);
        chabStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Kroupa (2001) dashed curve
    ctx.strokeStyle = c.violet;
    ctx.lineWidth = 2.0;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    let kroupaStarted = false;
    for (const b of bins) {
      if (!b || !Number.isFinite(b.log10_m_center) || !Number.isFinite(b.pdf_kroupa01)) continue;
      const px = toX(b.log10_m_center);
      const py = toY(Math.max(yMin, Math.log10(Math.max(1e-5, b.pdf_kroupa01))));
      if (!kroupaStarted) {
        ctx.moveTo(px, py);
        kroupaStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Peak mass vertical reference line (Chabrier 0.20 M☉)
    const chabPeakX = toX(Math.log10(0.2));
    ctx.save();
    ctx.strokeStyle = c.gold;
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(chabPeakX, padT);
    ctx.lineTo(chabPeakX, padT + ph);
    ctx.stroke();
    ctx.restore();

    // Axes & Labels
    ctx.strokeStyle = c.axis;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = c.muted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const lbl = xt === -1 ? '0.1' : xt === 0 ? '1' : xt === 1 ? '10' : '100';
      ctx.fillText(lbl, toX(xt), padT + ph + 16);
    }
    for (let yt = -3; yt <= 0; yt++) {
      drawMathText(ctx, `10^{${yt}}`, padL - 8, toY(yt) + 3.5, { align: 'right', size: 10, color: c.muted, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' });
    }

    drawMathText(ctx, 'Stellar Mass M_★ [M_⊙]', padL + pw * 0.5, padT + ph + 36, {
      color: c.text,
      size: 11.5,
      align: 'center',
    });
    ctx.save();
    ctx.translate(16, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Normalized IMF ξ(log_10 M_★)', 0, 0, {
      color: c.text,
      size: 11.5,
      align: 'center',
    });
    ctx.restore();

    // Legend top-right
    const lx = padL + pw - 210;
    const ly = padT + 14;
    ctx.fillStyle = c.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(15,20,29,0.90)';
    ctx.strokeStyle = c.grid;
    ctx.fillRect(lx, ly, 198, 66);
    ctx.strokeRect(lx, ly, 198, 66);

    ctx.fillStyle = c.cyan;
    ctx.fillRect(lx + 10, ly + 11, 14, 9);
    ctx.fillStyle = c.text;
    ctx.textAlign = 'left';
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.fillText(`STARFORGE (${d.preset.short_label})`, lx + 30, ly + 19);

    ctx.strokeStyle = c.gold;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(lx + 10, ly + 35);
    ctx.lineTo(lx + 24, ly + 35);
    ctx.stroke();
    ctx.fillText('Chabrier (2005) (Mc = 0.20)', lx + 30, ly + 38.5);

    ctx.save();
    ctx.strokeStyle = c.violet;
    ctx.lineWidth = 2.0;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(lx + 10, ly + 53);
    ctx.lineTo(lx + 24, ly + 53);
    ctx.stroke();
    ctx.restore();
    ctx.fillText('Kroupa (2001) Broken PL', lx + 30, ly + 56.5);

    this.imfReadoutEl.textContent = `M_peak = ${safeFixed(d.imf.m_peak_msun, 2)} M\u2609, Chabrier D_KS = ${safeFixed(d.imf.ks_d_chabrier05, 3)} (p = ${safeFixed(d.imf.ks_p_chabrier05, 3)})`;
  }

  private drawNpdfChart(): void {
    const d = this.data;
    if (!d?.npdf) return;
    const setup = this.setupCanvas(this.npdfCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const c = this.paletteColors();

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 24;
    const padT = 26;
    const padB = 48;
    const pw = Math.max(1, w - padL - padR);
    const ph = Math.max(1, h - padT - padB);

    ctx.fillStyle = c.plotBg;
    ctx.fillRect(padL, padT, pw, ph);

    const bins = Array.isArray(d.npdf.bins)
      ? d.npdf.bins.filter((b) => b && Number.isFinite(b.log10_nh2_cm2))
      : [];
    if (bins.length === 0) return;
    const xMin = Math.min(19.6, bins[0].log10_nh2_cm2 - 0.1);
    const xMaxRaw = Math.max(23.6, bins[bins.length - 1].log10_nh2_cm2 + 0.1);
    const xMax = xMaxRaw > xMin ? xMaxRaw : xMin + 1;
    const yMin = -3.8;
    const yMax = 0.4;

    const toX = (lg: number) => padL + ((lg - xMin) / (xMax - xMin)) * pw;
    const toY = (lp: number) => padT + ((yMax - lp) / (yMax - yMin)) * ph;

    // Shaded dense self-gravitating regime (N_H2 > 1e22 cm^-2)
    const denseX = toX(22.0);
    if (denseX < padL + pw) {
      ctx.fillStyle = c.isLight ? 'rgba(245, 158, 11, 0.08)' : 'rgba(245, 158, 11, 0.10)';
      ctx.fillRect(Math.max(padL, denseX), padT, padL + pw - Math.max(padL, denseX), ph);
    }

    // Grid
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    for (let xt = Math.ceil(xMin); xt <= Math.floor(xMax); xt++) {
      const px = toX(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
    }
    for (let yt = -3; yt <= 0; yt++) {
      const py = toY(yt);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
    }

    // Simulated N-PDF step curve
    ctx.strokeStyle = c.cyan;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let started = false;
    for (const b of bins) {
      if (!Number.isFinite(b.pdf_sim) || b.pdf_sim <= 1e-5) continue;
      const px = toX(b.log10_nh2_cm2);
      const py = toY(Math.max(yMin, Math.log10(b.pdf_sim)));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Fitted Log-Normal Core
    ctx.save();
    ctx.strokeStyle = c.emerald;
    ctx.lineWidth = 1.9;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    let lnStarted = false;
    for (const b of bins) {
      if (!Number.isFinite(b.pdf_lognormal)) continue;
      const px = toX(b.log10_nh2_cm2);
      const py = toY(Math.max(yMin, Math.log10(Math.max(1e-6, b.pdf_lognormal))));
      if (!lnStarted) {
        ctx.moveTo(px, py);
        lnStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Fitted Self-Gravitating Power-Law Tail
    ctx.strokeStyle = c.gold;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let plStarted = false;
    for (const b of bins) {
      if (b.pdf_powerlaw === null || !Number.isFinite(b.pdf_powerlaw) || b.pdf_powerlaw <= 1e-6) continue;
      const px = toX(b.log10_nh2_cm2);
      const py = toY(Math.max(yMin, Math.log10(b.pdf_powerlaw)));
      if (!plStarted) {
        ctx.moveTo(px, py);
        plStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Transition marker
    if (Number.isFinite(d.npdf.transition_log10_nh2)) {
      const tx = toX(d.npdf.transition_log10_nh2);
      ctx.save();
      ctx.strokeStyle = c.rose;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(tx, padT);
      ctx.lineTo(tx, padT + ph);
      ctx.stroke();
      ctx.restore();
    }

    // Axes
    ctx.strokeStyle = c.axis;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = c.muted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let xt = Math.ceil(xMin); xt <= Math.floor(xMax); xt++) {
      ctx.fillText(String(xt), toX(xt), padT + ph + 16);
    }
    for (let yt = -3; yt <= 0; yt++) {
      drawMathText(ctx, `10^{${yt}}`, padL - 8, toY(yt) + 3.5, { align: 'right', size: 10, color: c.muted, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' });
    }

    drawMathText(ctx, 'Molecular Column Density log_{10}(N_{H2} / cm^{-2})', padL + pw * 0.5, padT + ph + 36, {
      color: c.text,
      size: 11.5,
      align: 'center',
    });
    ctx.save();
    ctx.translate(16, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'p(log_10 N_H2)', 0, 0, {
      color: c.text,
      size: 11.5,
      align: 'center',
    });
    ctx.restore();

    // Legend top-left
    const lx = padL + 12;
    const ly = padT + 12;
    ctx.fillStyle = c.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(15,20,29,0.90)';
    ctx.strokeStyle = c.grid;
    ctx.fillRect(lx, ly, 214, 66);
    ctx.strokeRect(lx, ly, 214, 66);
    ctx.textAlign = 'left';
    ctx.font = `10.5px ${UI_SANS}`;

    ctx.strokeStyle = c.cyan;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(lx + 10, ly + 16);
    ctx.lineTo(lx + 26, ly + 16);
    ctx.stroke();
    ctx.fillStyle = c.text;
    ctx.fillText('Simulated GMC N-PDF', lx + 32, ly + 19.5);

    ctx.save();
    ctx.strokeStyle = c.emerald;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(lx + 10, ly + 35);
    ctx.lineTo(lx + 26, ly + 35);
    ctx.stroke();
    ctx.restore();
    drawMathText(ctx, `Log-Normal (σ_{ln} = ${safeFixed(d.npdf.sigma_ln_sigma, 2)})`, lx + 32, ly + 38.5, { align: 'left', size: 10, color: c.text });

    ctx.strokeStyle = c.gold;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(lx + 10, ly + 53);
    ctx.lineTo(lx + 26, ly + 53);
    ctx.stroke();
    drawMathText(ctx, `Power-Law Tail (α = ${safeFixed(d.npdf.powerlaw_alpha, 2)})`, lx + 32, ly + 56.5, { align: 'left', size: 10, color: c.text });

    this.npdfReadoutEl.innerHTML = formatMathHtml(`$\\sigma_{\\rm ln}$ = ${safeFixed(d.npdf.sigma_ln_sigma, 2)}, $\\alpha_{\\rm tail}$ = ${safeFixed(d.npdf.powerlaw_alpha, 2)}, $f(>10^{22})$ = ${safeScaledFixed(d.npdf.dense_mass_fraction_1e22, 100, 1)}%`);
  }

  private drawSfeChart(): void {
    const d = this.data;
    if (!d?.virial) return;
    const setup = this.setupCanvas(this.sfeCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const c = this.paletteColors();

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 54;
    const padR = 54;
    const padT = 22;
    const padB = 42;
    const pw = Math.max(1, w - padL - padR);
    const ph = Math.max(1, h - padT - padB);

    ctx.fillStyle = c.plotBg;
    ctx.fillRect(padL, padT, pw, ph);

    const tl = Array.isArray(d.sfe_timeline)
      ? d.sfe_timeline.filter(
          (pt) => pt && Number.isFinite(pt.t_over_tff) && Number.isFinite(pt.sfe) && Number.isFinite(pt.alpha_vir),
        )
      : [];
    if (tl.length < 2) return;
    const xMax = 2.4;
    let maxSfePct = 0;
    let maxAlpha = 0;
    for (const pt of tl) {
      const pct = pt.sfe * 100;
      if (pct > maxSfePct) maxSfePct = pct;
      if (pt.alpha_vir > maxAlpha) maxAlpha = pt.alpha_vir;
    }
    const sfeMaxPct = Math.max(10, Math.ceil(maxSfePct * 1.25));
    const alphaMax = Math.max(4.0, Math.ceil(maxAlpha * 1.15));

    const toX = (tf: number) => padL + (tf / xMax) * pw;
    const toYSfe = (pct: number) => padT + (1 - pct / sfeMaxPct) * ph;
    const toYAlpha = (a: number) => padT + (1 - a / alphaMax) * ph;

    // Grid
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const py = padT + (i / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
    }
    for (const xt of [0.5, 1.0, 1.5, 2.0]) {
      const px = toX(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
    }

    // Current epoch vertical cursor
    const tCur = clampEpoch(d.t_over_tff);
    const curX = toX(tCur);
    ctx.save();
    ctx.strokeStyle = c.rose;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(curX, padT);
    ctx.lineTo(curX, padT + ph);
    ctx.stroke();
    ctx.restore();

    // SFE(t) filled area + curve
    ctx.beginPath();
    tl.forEach((pt, i) => {
      const px = toX(pt.t_over_tff);
      const py = toYSfe(pt.sfe * 100);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = c.cyan;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // alpha_vir(t) curve on right axis
    ctx.save();
    ctx.strokeStyle = c.gold;
    ctx.lineWidth = 2.0;
    ctx.setLineDash([6, 3]);
    ctx.beginPath();
    tl.forEach((pt, i) => {
      const px = toX(pt.t_over_tff);
      const py = toYAlpha(pt.alpha_vir);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();

    // Active epoch dot on SFE
    if (Number.isFinite(d.sfe_current)) {
      ctx.fillStyle = c.cyan;
      ctx.strokeStyle = c.bg;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(curX, toYSfe(d.sfe_current * 100), 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Frame & labels
    ctx.strokeStyle = c.axis;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = c.muted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const xt of [0, 0.5, 1.0, 1.5, 2.0, 2.4]) {
      ctx.fillText(xt.toFixed(1), toX(xt), padT + ph + 15);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = c.cyan;
    for (let i = 0; i <= 4; i++) {
      const val = sfeMaxPct * (1 - i / 4);
      ctx.fillText(`${val.toFixed(0)}%`, padL - 6, padT + (i / 4) * ph + 3.5);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = c.gold;
    for (let i = 0; i <= 4; i++) {
      const val = alphaMax * (1 - i / 4);
      ctx.fillText(val.toFixed(1), padL + pw + 6, padT + (i / 4) * ph + 3.5);
    }

    drawMathText(ctx, 'Evolutionary Epoch t / t_ff', padL + pw * 0.5, padT + ph + 32, {
      color: c.text,
      size: 11,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'SFE(t) [%]', 0, 0, {
      color: c.cyan,
      size: 10.5,
      align: 'center',
    });
    ctx.restore();

    ctx.save();
    ctx.translate(w - 12, padT + ph * 0.5);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, 'α_vir(t)', 0, 0, {
      color: c.gold,
      size: 10.5,
      align: 'center',
    });
    ctx.restore();

    this.sfeReadoutEl.innerHTML = formatMathHtml(`$t = ${safeFixed(d.t_over_tff, 2)}\\,t_{\\rm ff}$ (${safeFixed(d.t_myr, 2)} Myr), SFE = ${safeScaledFixed(d.sfe_current, 100, 2)}%, $\\alpha_{\\rm vir}$ = ${safeFixed(d.virial.alpha_vir, 2)}`);
  }
}
