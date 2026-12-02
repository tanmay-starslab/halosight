import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { buildToolkitUrl } from '../state/workspaceRouter';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

export type ReboundIntegrator = 'whfast' | 'velocity_verlet';
export type ReboundPresetId =
  | 'exoplanet_resonant'
  | 'kozai_lidov_triple'
  | 'binary_smbh_disk'
  | 'solar_system_giants';

export interface ReboundToolkitParams {
  preset: ReboundPresetId;
  integrator: ReboundIntegrator;
  t_end: number;
  dt: number;
  n_samples: number;
  softening: number;
  perturber_inclination_deg: number;
  perturber_eccentricity: number;
  mass_ratio_scale: number;
  enable_megno: boolean;
}

interface ReboundPresetInfo {
  id: ReboundPresetId;
  name: string;
  regime: string;
  params: ReboundToolkitParams;
}

interface OrbitalElements {
  a: number;
  e: number;
  inc_deg: number;
  omega_deg: number;
  big_omega_deg: number;
  kozai_integral: number;
}

interface BodyTrajectory {
  name: string;
  color: string;
  mass: number;
  x: number[];
  y: number[];
  z: number[];
  final_elements: OrbitalElements | null;
  a_series: number[];
  e_series: number[];
  inc_deg_series: number[];
  omega_deg_series: number[];
  big_omega_deg_series: number[];
}

interface ReboundDiagnostics {
  total_steps: number;
  effective_dt: number;
  energy_initial: number;
  energy_final: number;
  max_rel_energy_error: number;
  rms_rel_energy_error: number;
  angmom_initial: number;
  angmom_final: number;
  max_rel_angmom_error: number;
  megno_final: number;
  megno_mean_final: number;
  chaos_regime: string;
  lyapunov_time: number | null;
  tracked_body_name: string;
  kozai_e_min: number;
  kozai_e_max: number;
  kozai_inc_min_deg: number;
  kozai_inc_max_deg: number;
}

interface ReboundExternalBridgeStatus {
  available: boolean;
  python_path: string | null;
  rebound_version: string | null;
  engine_mode: string;
  install_hint: string;
}

interface ReboundToolkitResponse {
  preset: ReboundPresetId;
  preset_label: string;
  integrator: ReboundIntegrator;
  integrator_label: string;
  length_unit: string;
  time_unit: string;
  mass_unit: string;
  t_end: number;
  dt: number;
  times: number[];
  rel_energy_error: number[];
  rel_angmom_error: number[];
  megno_series: number[];
  megno_mean_series: number[];
  bodies: BodyTrajectory[];
  diagnostics: ReboundDiagnostics;
  run_rebound_py: string;
  bibtex: string;
  presets: ReboundPresetInfo[];
  external_bridge?: ReboundExternalBridgeStatus;
  elapsed_ms: number;
}

export const DEFAULT_REBOUND_PARAMS: ReboundToolkitParams = {
  preset: 'exoplanet_resonant',
  integrator: 'whfast',
  t_end: 40.0,
  dt: 0.01,
  n_samples: 180,
  softening: 0.0,
  perturber_inclination_deg: 2.5,
  perturber_eccentricity: 0.05,
  mass_ratio_scale: 1.0,
  enable_megno: true,
};

export function formatSci(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return 'N/A';
  if (n === 0) return '0.00';
  const abs = Math.abs(n);
  const sign = n < 0 ? '\u2212' : '';
  if (abs >= 1e-2 && abs < 1e4) {
    return `${sign}${abs.toFixed(digits)}`;
  }
  const exp = Math.floor(Math.log10(abs));
  const mant = abs / Math.pow(10, exp);
  const expSign = exp < 0 ? `\u2212${Math.abs(exp)}` : `${exp}`;
  return `${sign}${mant.toFixed(digits)}e${expSign}`;
}

export function formatFinite(n: number | null | undefined, digits = 3): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 'N/A';
  return n < 0 ? `\u2212${Math.abs(n).toFixed(digits)}` : n.toFixed(digits);
}

export interface ReboundToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const UI_SANS =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";
const UI_MONO = "ui-monospace, 'SFMono-Regular', Menlo, Monaco, Consolas, monospace";

const STYLE_ID = 'rebound-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.rebound-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim, rgba(6, 7, 10, 0.68));
  padding: 18px;
}
.rebound-tk-backdrop.open {
  display: flex;
}
.rebound-tk-backdrop.popout {
  padding: 0;
  background: var(--bg-canvas, #090a0d);
}
.rebound-tk-card {
  width: min(1340px, 96vw);
  height: min(890px, 94vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface-solid, #111216);
  color: var(--text-primary, #f4f5f7);
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.18));
  border-radius: 14px;
  box-shadow: var(--shadow-modal, 0 28px 72px rgba(0, 0, 0, 0.8));
  overflow: hidden;
  font-family: var(--font-sans, ${UI_SANS});
}
.rebound-tk-backdrop.popout .rebound-tk-card {
  width: 100vw;
  height: 100vh;
  border-radius: 0;
  border: none;
}
.rebound-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  background: var(--bg-chrome, rgba(15, 16, 21, 0.96));
  flex-wrap: wrap;
}
.rebound-tk-header-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.rebound-tk-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-primary, #f4f5f7);
}
.rebound-tk-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.12));
  background: var(--bg-surface, rgba(255, 255, 255, 0.04));
  color: var(--text-secondary, #c0c6d2);
}
.rebound-tk-badge.local {
  border-color: rgba(16, 185, 129, 0.45);
  color: #34d399;
}
.rebound-tk-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.rebound-tk-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.14));
  background: var(--bg-surface, rgba(255, 255, 255, 0.04));
  color: var(--text-primary, #f4f5f7);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.rebound-tk-btn:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.09));
}
.rebound-tk-btn:focus-visible,
.rebound-tk-select:focus-visible,
.rebound-tk-range:focus-visible,
.rebound-tk-tab:focus-visible,
.rebound-tk-check:focus-visible {
  outline: 2px solid var(--accent-primary, #38bdf8);
  outline-offset: 2px;
}
.rebound-tk-body {
  display: grid;
  grid-template-columns: 310px 1fr;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
@media (max-width: 900px) {
  .rebound-tk-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
.rebound-tk-sidebar {
  padding: 14px;
  border-right: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.rebound-tk-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.rebound-tk-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary, #c0c6d2);
}
.rebound-tk-val {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11.5px;
  color: var(--text-primary, #f4f5f7);
}
.rebound-tk-select {
  height: 32px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.14));
  background: var(--bg-canvas, #0b0d12);
  color: var(--text-primary, #f4f5f7);
  font-size: 12px;
}
.rebound-tk-range {
  width: 100%;
  accent-color: var(--accent-primary, #38bdf8);
}
.rebound-tk-check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary, #c0c6d2);
}
.rebound-tk-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 12px 14px;
  gap: 10px;
  overflow-y: auto;
}
.rebound-tk-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}
.rebound-tk-kpi {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  background: var(--bg-surface, rgba(255, 255, 255, 0.03));
}
.rebound-tk-kpi-label {
  font-size: 11px;
  color: var(--text-muted, #9299a8);
}
.rebound-tk-kpi-value {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 13.5px;
  font-weight: 600;
  margin-top: 2px;
  color: var(--text-primary, #f4f5f7);
}
.rebound-tk-tablist {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  padding-bottom: 6px;
}
.rebound-tk-tab {
  padding: 5px 12px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary, #c0c6d2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.rebound-tk-tab[aria-selected="true"] {
  background: var(--bg-surface, rgba(56, 189, 248, 0.14));
  border-color: rgba(56, 189, 248, 0.35);
  color: var(--text-primary, #f4f5f7);
}
.rebound-tk-panel {
  display: none;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-height: 0;
}
.rebound-tk-panel.active {
  display: flex;
}
.rebound-tk-plots {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  min-height: 290px;
}
@media (max-width: 1000px) {
  .rebound-tk-plots {
    grid-template-columns: 1fr;
  }
}
.rebound-tk-plot-box {
  position: relative;
  border-radius: 9px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-canvas, #0d1017);
  min-height: 270px;
  overflow: hidden;
}
.rebound-tk-canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.rebound-tk-table-wrap {
  border-radius: 9px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  overflow-x: auto;
}
.rebound-tk-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.rebound-tk-table th,
.rebound-tk-table td {
  padding: 6px 10px;
  text-align: right;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.06));
  font-family: var(--font-mono, ${UI_MONO});
}
.rebound-tk-table th:first-child,
.rebound-tk-table td:first-child {
  text-align: left;
  font-family: var(--font-sans, ${UI_SANS});
}
.rebound-tk-table th {
  color: var(--text-muted, #9299a8);
  font-weight: 600;
}
.rebound-tk-pre {
  margin: 0;
  padding: 12px;
  border-radius: 9px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-canvas, #0c0e14);
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-primary, #f4f5f7);
  overflow: auto;
  max-height: 360px;
  white-space: pre;
}
.rebound-tk-status {
  font-size: 11.5px;
  color: var(--text-muted, #9299a8);
}
`;
  document.head.appendChild(style);
}

interface PlotTheme {
  panelBg: string;
  border: string;
  grid: string;
  text: string;
  textMuted: string;
  energy: string;
  angmom: string;
  megno: string;
  megnoRef: string;
}

function getPlotTheme(): PlotTheme {
  const isLight = store.get().theme === 'light';
  if (isLight) {
    return {
      panelBg: '#ffffff',
      border: 'rgba(17, 19, 24, 0.20)',
      grid: 'rgba(17, 19, 24, 0.09)',
      text: '#111318',
      textMuted: '#4b515e',
      energy: '#0369a1',
      angmom: '#047857',
      megno: '#be123c',
      megnoRef: '#b45309',
    };
  }
  return {
    panelBg: '#12151e',
    border: 'rgba(255, 255, 255, 0.16)',
    grid: 'rgba(255, 255, 255, 0.08)',
    text: '#eef1f6',
    textMuted: '#8892a4',
    energy: '#38bdf8',
    angmom: '#34d399',
    megno: '#fb7185',
    megnoRef: '#f59e0b',
  };
}

function prepCanvas(
  canvas: HTMLCanvasElement,
): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 12 || rect.height < 12) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pw = Math.round(rect.width * dpr);
  const ph = Math.round(rect.height * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: rect.width, h: rect.height };
}

function downloadText(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type ActiveTab = 'orbits' | 'conservation' | 'export';

export class ReboundToolkitModal {
  readonly el: HTMLElement;
  private openFlag = false;
  private popoutFlag = false;
  private previousFocus: HTMLElement | null = null;
  private params: ReboundToolkitParams = { ...DEFAULT_REBOUND_PARAMS };
  private data: ReboundToolkitResponse | null = null;
  private activeTab: ActiveTab = 'orbits';
  private fetchTimer: number | null = null;
  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  private orbitCanvas!: HTMLCanvasElement;
  private elemCanvas!: HTMLCanvasElement;
  private energyCanvas!: HTMLCanvasElement;
  private megnoCanvas!: HTMLCanvasElement;
  private statusEl!: HTMLElement;
  private engineBadgeEl!: HTMLElement;
  private kpiEl!: HTMLElement;
  private elemTableBody!: HTMLElement;
  private pyPre!: HTMLElement;
  private bibPre!: HTMLElement;

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && e.key === 'Escape' && this.openFlag && !this.popoutFlag) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(private opts: ReboundToolkitModalOptions = {}) {
    ensureStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop rebound-tk-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && changed.has('theme')) {
        this.drawAllPlots();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(options?: { popout?: boolean; presetId?: string }): void {
    if (options?.popout) {
      this.popoutFlag = true;
      this.el.classList.add('popout');
    }
    if (this.openFlag) return;
    this.previousFocus =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDown);
    }
    uisfx.play('popover-open');
    this.attachResizeObserver();
    if (options?.presetId) {
      this.applyPresetById(options.presetId);
    }
    this.el.querySelector<HTMLElement>('#rebound-preset-select')?.focus();
    void this.runSimulation();
  }

  close(opts?: { silent?: boolean }): void {
    if (!this.openFlag) return;
    this.openFlag = false;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown);
    }
    if (!opts?.silent) {
      uisfx.play('popover-close');
      this.opts.onClose?.();
    }
    if (this.previousFocus && document.contains(this.previousFocus)) {
      this.previousFocus.focus();
    }
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="rebound-tk-card" role="dialog" aria-modal="true" aria-labelledby="rebound-tk-heading">
        <header class="rebound-tk-header">
          <div class="rebound-tk-header-left">
            <h2 id="rebound-tk-heading" class="rebound-tk-title">REBOUND Symplectic N-Body Studio</h2>
            <span class="rebound-tk-badge" data-slot="engine">Native Rust Engine</span>
            <span class="rebound-tk-status" data-slot="status" aria-live="polite">Ready</span>
          </div>
          <div class="rebound-tk-actions">
            <button type="button" class="rebound-tk-btn" data-action="export-py">Export run_rebound.py</button>
            <button type="button" class="rebound-tk-btn" data-action="copy-bibtex">Copy BibTeX</button>
            <button type="button" class="rebound-tk-btn" data-action="popout">Pop Out</button>
            <button type="button" class="rebound-tk-btn" data-action="close" aria-label="Close REBOUND Studio">${iconSvg('close', 14)} Close</button>
          </div>
        </header>

        <div class="rebound-tk-body">
          <aside class="rebound-tk-sidebar" aria-label="N-Body Simulation Parameters">
            <div class="rebound-tk-field">
              <label for="rebound-preset-select" class="rebound-tk-label-row">Astrophysical System</label>
              <select id="rebound-preset-select" class="rebound-tk-select" data-ctrl="preset">
                <option value="exoplanet_resonant">Resonant Exoplanets (1:2:4)</option>
                <option value="kozai_lidov_triple">Hierarchical Triple (Kozai-Lidov)</option>
                <option value="binary_smbh_disk">Binary SMBH &amp; Circumbinary Disk</option>
                <option value="solar_system_giants">Outer Solar System Giants</option>
              </select>
            </div>

            <div class="rebound-tk-field">
              <label for="rebound-integrator-select" class="rebound-tk-label-row">Symplectic Integrator</label>
              <select id="rebound-integrator-select" class="rebound-tk-select" data-ctrl="integrator">
                <option value="whfast">WHFast (Wisdom-Holman Jacobi DKD)</option>
                <option value="velocity_verlet">Velocity-Verlet (Cartesian Leapfrog)</option>
              </select>
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-tend">Integration Span</label>
                <span class="rebound-tk-val" data-val="t_end">40.0</span>
              </div>
              <input id="rebound-tend" class="rebound-tk-range" type="range" min="10" max="500" step="5" value="40" data-ctrl="t_end" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-dt">Symplectic Timestep (dt)</label>
                <span class="rebound-tk-val" data-val="dt">0.010</span>
              </div>
              <input id="rebound-dt" class="rebound-tk-range" type="range" min="0.001" max="0.1" step="0.001" value="0.01" data-ctrl="dt" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-inc">Perturber Inclination (deg)</label>
                <span class="rebound-tk-val" data-val="perturber_inclination_deg">2.5</span>
              </div>
              <input id="rebound-inc" class="rebound-tk-range" type="range" min="0" max="150" step="0.01" value="2.5" data-ctrl="perturber_inclination_deg" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-ecc">Perturber Eccentricity</label>
                <span class="rebound-tk-val" data-val="perturber_eccentricity">0.05</span>
              </div>
              <input id="rebound-ecc" class="rebound-tk-range" type="range" min="0" max="0.75" step="0.001" value="0.05" data-ctrl="perturber_eccentricity" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-mass-scale">Companion Mass Scale</label>
                <span class="rebound-tk-val" data-val="mass_ratio_scale">1.00</span>
              </div>
              <input id="rebound-mass-scale" class="rebound-tk-range" type="range" min="0.2" max="5.0" step="0.1" value="1.0" data-ctrl="mass_ratio_scale" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-softening">Plummer Softening</label>
                <span class="rebound-tk-val" data-val="softening">0.000</span>
              </div>
              <input id="rebound-softening" class="rebound-tk-range" type="range" min="0" max="0.1" step="0.002" value="0" data-ctrl="softening" />
            </div>

            <label class="rebound-tk-check-row" for="rebound-megno-toggle">
              <input id="rebound-megno-toggle" class="rebound-tk-check" type="checkbox" checked data-ctrl="enable_megno" />
              <span>Integrate Variational MEGNO Chaos Indicator</span>
            </label>
          </aside>

          <section class="rebound-tk-main" aria-label="Simulation Diagnostics and Plots">
            <div class="rebound-tk-kpi-grid" data-slot="kpis"></div>

            <div class="rebound-tk-tablist" role="tablist" aria-label="REBOUND Studio Views">
              <button type="button" class="rebound-tk-tab" role="tab" id="rebound-tab-orbits" aria-selected="true" tabindex="0" aria-controls="rebound-panel-orbits" data-tab="orbits">Orbits &amp; Elements</button>
              <button type="button" class="rebound-tk-tab" role="tab" id="rebound-tab-conservation" aria-selected="false" tabindex="-1" aria-controls="rebound-panel-conservation" data-tab="conservation">Conservation &amp; MEGNO</button>
              <button type="button" class="rebound-tk-tab" role="tab" id="rebound-tab-export" aria-selected="false" tabindex="-1" aria-controls="rebound-panel-export" data-tab="export">Python &amp; BibTeX</button>
            </div>

            <div id="rebound-panel-orbits" class="rebound-tk-panel active" role="tabpanel" aria-labelledby="rebound-tab-orbits">
              <div class="rebound-tk-plots">
                <div class="rebound-tk-plot-box">
                  <canvas class="rebound-tk-canvas" data-canvas="orbit" aria-label="Orbital Plane Trajectory Plot"></canvas>
                </div>
                <div class="rebound-tk-plot-box">
                  <canvas class="rebound-tk-canvas" data-canvas="elements" aria-label="Eccentricity and Inclination Time Series"></canvas>
                </div>
              </div>
              <div class="rebound-tk-table-wrap">
                <table class="rebound-tk-table">
                  <thead>
                    <tr>
                      <th>Body</th>
                      <th>Mass</th>
                      <th>a</th>
                      <th>e</th>
                      <th>i (deg)</th>
                      <th>&omega; (deg)</th>
                      <th>&Omega; (deg)</th>
                      <th>Kozai H</th>
                    </tr>
                  </thead>
                  <tbody data-slot="elem-table"></tbody>
                </table>
              </div>
            </div>

            <div id="rebound-panel-conservation" class="rebound-tk-panel" role="tabpanel" aria-labelledby="rebound-tab-conservation">
              <div class="rebound-tk-plots">
                <div class="rebound-tk-plot-box">
                  <canvas class="rebound-tk-canvas" data-canvas="energy" aria-label="Relative Energy and Angular Momentum Conservation"></canvas>
                </div>
                <div class="rebound-tk-plot-box">
                  <canvas class="rebound-tk-canvas" data-canvas="megno" aria-label="MEGNO Chaos Indicator Time Series"></canvas>
                </div>
              </div>
            </div>

            <div id="rebound-panel-export" class="rebound-tk-panel" role="tabpanel" aria-labelledby="rebound-tab-export">
              <pre class="rebound-tk-pre" data-slot="py-preview"></pre>
              <pre class="rebound-tk-pre" data-slot="bib-preview"></pre>
            </div>
          </section>
        </div>
      </div>
    `;

    this.orbitCanvas = this.el.querySelector('[data-canvas="orbit"]')!;
    this.elemCanvas = this.el.querySelector('[data-canvas="elements"]')!;
    this.energyCanvas = this.el.querySelector('[data-canvas="energy"]')!;
    this.megnoCanvas = this.el.querySelector('[data-canvas="megno"]')!;
    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.engineBadgeEl = this.el.querySelector('[data-slot="engine"]')!;
    this.kpiEl = this.el.querySelector('[data-slot="kpis"]')!;
    this.elemTableBody = this.el.querySelector('[data-slot="elem-table"]')!;
    this.pyPre = this.el.querySelector('[data-slot="py-preview"]')!;
    this.bibPre = this.el.querySelector('[data-slot="bib-preview"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el && !this.popoutFlag) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="popout"]')?.addEventListener('click', () => {
      const url = new URL(buildToolkitUrl('rebound'));
      url.searchParams.delete('workflow');
      url.searchParams.delete('step');
      url.searchParams.delete('lab');
      const win = window.open(url.toString(), '_blank', 'noopener,noreferrer');
      if (win) win.opener = null;
    });

    this.el.querySelector('[data-action="export-py"]')?.addEventListener('click', () => {
      if (!this.data) return;
      downloadText('run_rebound.py', this.data.run_rebound_py);
      this.opts.onNotify?.('Exported run_rebound.py', 'REBOUND Python script downloaded');
    });

    this.el.querySelector('[data-action="copy-bibtex"]')?.addEventListener('click', () => {
      if (!this.data) return;
      void copyTextToClipboard(this.data.bibtex).then((ok) => {
        this.opts.onNotify?.(
          ok ? 'Copied BibTeX' : 'Copy unavailable',
          ok ? 'Rein & Liu (2012), Rein & Tamayo (2015)' : 'Clipboard access denied',
        );
      });
    });

    // Tab switching + WAI-ARIA Left/Right/Home/End keyboard navigation
    const tabButtons = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]'));
    tabButtons.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as ActiveTab;
        this.setActiveTab(next);
      });
      btn.addEventListener('keydown', (e) => {
        let nextIdx = -1;
        if (e.key === 'ArrowRight') {
          nextIdx = (idx + 1) % tabButtons.length;
        } else if (e.key === 'ArrowLeft') {
          nextIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
        } else if (e.key === 'Home') {
          nextIdx = 0;
        } else if (e.key === 'End') {
          nextIdx = tabButtons.length - 1;
        }
        if (nextIdx >= 0) {
          e.preventDefault();
          const target = tabButtons[nextIdx];
          this.setActiveTab(target.dataset.tab as ActiveTab, true);
        }
      });
    });

    // Preset selector
    const presetSel = this.el.querySelector<HTMLSelectElement>('[data-ctrl="preset"]');
    presetSel?.addEventListener('change', () => {
      this.applyPresetById(presetSel.value);
      this.scheduleRun();
    });

    // Integrator selector
    const intSel = this.el.querySelector<HTMLSelectElement>('[data-ctrl="integrator"]');
    intSel?.addEventListener('change', () => {
      this.params.integrator = intSel.value as ReboundIntegrator;
      this.scheduleRun();
    });

    // Sliders
    const numericCtrls: Array<keyof ReboundToolkitParams> = [
      't_end',
      'dt',
      'perturber_inclination_deg',
      'perturber_eccentricity',
      'mass_ratio_scale',
      'softening',
    ];
    for (const key of numericCtrls) {
      const input = this.el.querySelector<HTMLInputElement>(`[data-ctrl="${key}"]`);
      input?.addEventListener('input', () => {
        const v = Number(input.value);
        if (Number.isFinite(v)) {
          (this.params as unknown as Record<string, number>)[key] = v;
          this.syncControlReadouts();
          this.scheduleRun();
        }
      });
    }

    const megnoCheck = this.el.querySelector<HTMLInputElement>('[data-ctrl="enable_megno"]');
    megnoCheck?.addEventListener('change', () => {
      this.params.enable_megno = megnoCheck.checked;
      this.scheduleRun();
    });
  }

  private setActiveTab(tab: ActiveTab, focusTab = false): void {
    this.activeTab = tab;
    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      const isSelected = btn.dataset.tab === tab;
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      btn.setAttribute('tabindex', isSelected ? '0' : '-1');
      if (isSelected && focusTab) {
        btn.focus();
      }
    });
    const panels: Record<ActiveTab, string> = {
      orbits: '#rebound-panel-orbits',
      conservation: '#rebound-panel-conservation',
      export: '#rebound-panel-export',
    };
    (Object.keys(panels) as ActiveTab[]).forEach((k) => {
      this.el.querySelector(panels[k])?.classList.toggle('active', k === tab);
    });
    this.drawAllPlots();
  }

  private applyPresetById(id: string): void {
    const presetMap: Record<ReboundPresetId, Partial<ReboundToolkitParams>> = {
      exoplanet_resonant: {
        preset: 'exoplanet_resonant',
        integrator: 'whfast',
        t_end: 40,
        dt: 0.01,
        softening: 0.0,
        perturber_inclination_deg: 2.5,
        perturber_eccentricity: 0.05,
        mass_ratio_scale: 1.0,
      },
      kozai_lidov_triple: {
        preset: 'kozai_lidov_triple',
        integrator: 'whfast',
        t_end: 250,
        dt: 0.025,
        softening: 0.0,
        perturber_inclination_deg: 72.0,
        perturber_eccentricity: 0.2,
        mass_ratio_scale: 1.0,
      },
      binary_smbh_disk: {
        preset: 'binary_smbh_disk',
        integrator: 'velocity_verlet',
        t_end: 180,
        dt: 0.05,
        softening: 0.01,
        perturber_inclination_deg: 8.0,
        perturber_eccentricity: 0.25,
        mass_ratio_scale: 1.0,
      },
      solar_system_giants: {
        preset: 'solar_system_giants',
        integrator: 'whfast',
        t_end: 200,
        dt: 0.05,
        softening: 0.0,
        perturber_inclination_deg: 1.77,
        perturber_eccentricity: 0.056,
        mass_ratio_scale: 1.0,
      },
    };
    const patch = presetMap[id as ReboundPresetId];
    if (!patch) return;
    this.params = { ...this.params, ...patch };
    this.syncControlsFromParams();
  }

  private syncControlsFromParams(): void {
    const setVal = (ctrl: string, val: string) => {
      const el = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-ctrl="${ctrl}"]`);
      if (el) el.value = val;
    };
    setVal('preset', this.params.preset);
    setVal('integrator', this.params.integrator);
    setVal('t_end', String(this.params.t_end));
    setVal('dt', String(this.params.dt));
    setVal('perturber_inclination_deg', String(this.params.perturber_inclination_deg));
    setVal('perturber_eccentricity', String(this.params.perturber_eccentricity));
    setVal('mass_ratio_scale', String(this.params.mass_ratio_scale));
    setVal('softening', String(this.params.softening));
    const megnoCheck = this.el.querySelector<HTMLInputElement>('[data-ctrl="enable_megno"]');
    if (megnoCheck) megnoCheck.checked = this.params.enable_megno;
    this.syncControlReadouts();
  }

  private syncControlReadouts(): void {
    const unitT = this.data?.time_unit ?? (this.params.preset === 'binary_smbh_disk' ? 'kyr' : 'yr');
    const unitL = this.data?.length_unit ?? (this.params.preset === 'binary_smbh_disk' ? 'pc' : 'AU');
    const setText = (slot: string, text: string) => {
      const el = this.el.querySelector(`[data-val="${slot}"]`);
      if (el) el.textContent = text;
    };
    const incDigits = Math.abs(this.params.perturber_inclination_deg * 10 - Math.round(this.params.perturber_inclination_deg * 10)) > 1e-6 ? 2 : 1;
    const eccDigits = Math.abs(this.params.perturber_eccentricity * 100 - Math.round(this.params.perturber_eccentricity * 100)) > 1e-6 ? 3 : 2;
    setText('t_end', `${this.params.t_end.toFixed(1)} ${unitT}`);
    setText('dt', `${this.params.dt.toFixed(3)} ${unitT}`);
    setText('perturber_inclination_deg', `${this.params.perturber_inclination_deg.toFixed(incDigits)}\u00b0`);
    setText('perturber_eccentricity', this.params.perturber_eccentricity.toFixed(eccDigits));
    setText('mass_ratio_scale', `${this.params.mass_ratio_scale.toFixed(2)}x`);
    setText('softening', `${this.params.softening.toFixed(3)} ${unitL}`);
  }

  private scheduleRun(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.runSimulation();
    }, 110);
  }

  private async runSimulation(): Promise<void> {
    const seq = ++this.reqSeq;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.statusEl.textContent = 'Integrating...';

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/rebound/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.params),
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as ReboundToolkitResponse;
      if (seq !== this.reqSeq || !this.openFlag) return;
      this.data = json;
      this.updateDomFromResponse(json);
      this.drawAllPlots();
      this.statusEl.textContent = `Solved ${json.diagnostics.total_steps} steps in ${json.elapsed_ms.toFixed(1)} ms`;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || seq !== this.reqSeq) return;
      this.statusEl.textContent = 'Integration failed';
    }
  }

  private updateDomFromResponse(resp: ReboundToolkitResponse): void {
    const bridge = resp.external_bridge;
    if (bridge) {
      this.engineBadgeEl.textContent = bridge.engine_mode;
      this.engineBadgeEl.classList.toggle('local', bridge.available);
      this.engineBadgeEl.title = bridge.install_hint;
    }

    this.syncControlReadouts();

    const d = resp.diagnostics;
    const lyapText =
      d.lyapunov_time !== null && Number.isFinite(d.lyapunov_time)
        ? `${formatSci(d.lyapunov_time, 2)} ${escapeHtml(resp.time_unit)}`
        : 'Regular';

    this.kpiEl.innerHTML = `
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">Max |dE / E0|</div>
        <div class="rebound-tk-kpi-value">${escapeHtml(formatSci(d.max_rel_energy_error, 2))}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">Max |dL / L0|</div>
        <div class="rebound-tk-kpi-value">${escapeHtml(formatSci(d.max_rel_angmom_error, 2))}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">MEGNO &lt;Y&gt;</div>
        <div class="rebound-tk-kpi-value">${escapeHtml(formatFinite(d.megno_mean_final, 2))}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">Dynamical Regime</div>
        <div class="rebound-tk-kpi-value">${escapeHtml(d.chaos_regime)}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">Lyapunov Timescale</div>
        <div class="rebound-tk-kpi-value">${lyapText}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">Inner e Range</div>
        <div class="rebound-tk-kpi-value">${escapeHtml(formatFinite(d.kozai_e_min, 3))} to ${escapeHtml(formatFinite(d.kozai_e_max, 3))}</div>
      </div>
    `;

    this.elemTableBody.innerHTML = resp.bodies
      .map((b) => {
        const el = b.final_elements;
        return `<tr>
          <td><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(b.color)};margin-right:6px;"></span>${escapeHtml(b.name)}</td>
          <td>${escapeHtml(formatSci(b.mass, 2))}</td>
          <td>${el ? escapeHtml(formatFinite(el.a, 3)) : 'Central'}</td>
          <td>${el ? escapeHtml(formatFinite(el.e, 4)) : 'N/A'}</td>
          <td>${el ? escapeHtml(formatFinite(el.inc_deg, 2)) : 'N/A'}</td>
          <td>${el ? escapeHtml(formatFinite(el.omega_deg, 1)) : 'N/A'}</td>
          <td>${el ? escapeHtml(formatFinite(el.big_omega_deg, 1)) : 'N/A'}</td>
          <td>${el ? escapeHtml(formatFinite(el.kozai_integral, 3)) : 'N/A'}</td>
        </tr>`;
      })
      .join('');

    this.pyPre.textContent = resp.run_rebound_py;
    this.bibPre.textContent = resp.bibtex;
  }

  private attachResizeObserver(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => this.drawAllPlots());
    this.resizeObserver.observe(this.el);
  }

  private drawAllPlots(): void {
    if (!this.data) return;
    if (this.activeTab === 'orbits') {
      this.drawOrbitPlot(this.data);
      this.drawElementsPlot(this.data);
    } else if (this.activeTab === 'conservation') {
      this.drawEnergyPlot(this.data);
      this.drawMegnoPlot(this.data);
    }
  }

  private drawOrbitPlot(resp: ReboundToolkitResponse): void {
    const prep = prepCanvas(this.orbitCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    let maxR = 1.0;
    for (const b of resp.bodies) {
      for (let i = 0; i < b.x.length; i++) {
        const rx = Math.abs(b.x[i]);
        const ry = Math.abs(b.y[i]);
        if (Number.isFinite(rx) && rx > maxR) maxR = rx;
        if (Number.isFinite(ry) && ry > maxR) maxR = ry;
      }
    }
    maxR *= 1.15;

    const cx = w * 0.5;
    const cy = h * 0.52;
    const scale = Math.min(w - 64, h - 68) / (2 * maxR);

    // Coordinate crosshairs
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(24, cy);
    ctx.lineTo(w - 24, cy);
    ctx.moveTo(cx, 32);
    ctx.lineTo(cx, h - 24);
    ctx.stroke();

    // Draw orbital trails and final body positions
    for (const b of resp.bodies) {
      if (b.x.length < 2) continue;
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < b.x.length; i++) {
        const px = cx + b.x[i] * scale;
        const py = cy - b.y[i] * scale;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      const last = b.x.length - 1;
      const fx = cx + b.x[last] * scale;
      const fy = cy - b.y[last] * scale;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(fx, fy, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText(`Orbital Plane (x-y, ${resp.length_unit})`, 14, 20);
    ctx.fillStyle = theme.textMuted;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`Span \u00b1${maxR.toFixed(1)} ${resp.length_unit}`, w - 135, 20);
  }

  private drawElementsPlot(resp: ReboundToolkitResponse): void {
    const prep = prepCanvas(this.elemCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const tracked = resp.bodies.length > 1 ? resp.bodies[1] : null;
    if (!tracked || tracked.e_series.length < 2) return;

    const padL = 52;
    const padR = 50;
    const padT = 34;
    const padB = 34;
    const pw = Math.max(20, w - padL - padR);
    const ph = Math.max(20, h - padT - padB);

    const tMax = Math.max(resp.t_end, 1e-6);
    const eMax = Math.max(0.1, ...tracked.e_series) * 1.1;
    const iMax = Math.max(10, ...tracked.inc_deg_series) * 1.1;

    ctx.strokeStyle = theme.border;
    ctx.strokeRect(padL, padT, pw, ph);

    // Eccentricity curve (left axis)
    ctx.strokeStyle = theme.energy;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < tracked.e_series.length; i++) {
      const x = padL + (resp.times[i] / tMax) * pw;
      const y = padT + ph - (tracked.e_series[i] / eMax) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Inclination curve (right axis)
    ctx.strokeStyle = theme.megnoRef;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < tracked.inc_deg_series.length; i++) {
      const x = padL + (resp.times[i] / tMax) * pw;
      const y = padT + ph - (tracked.inc_deg_series[i] / iMax) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = theme.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText(`Secular Elements: ${tracked.name}`, padL, 20);
    ctx.fillStyle = theme.energy;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`e (max ${eMax.toFixed(2)})`, padL, h - 10);
    ctx.fillStyle = theme.megnoRef;
    ctx.fillText(`i deg (max ${iMax.toFixed(1)})`, padL + 130, h - 10);
    ctx.fillStyle = theme.textMuted;
    ctx.fillText(`Time (${resp.time_unit})`, w - padR - 72, h - 10);
  }

  private drawEnergyPlot(resp: ReboundToolkitResponse): void {
    const prep = prepCanvas(this.energyCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 20;
    const padT = 34;
    const padB = 34;
    const pw = Math.max(20, w - padL - padR);
    const ph = Math.max(20, h - padT - padB);

    const logE = resp.rel_energy_error.map((v) => Math.log10(Math.max(Math.abs(v), 1e-16)));
    const logL = resp.rel_angmom_error.map((v) => Math.log10(Math.max(Math.abs(v), 1e-16)));
    const yMin = -16;
    const yMax = -1;
    const tMax = Math.max(resp.t_end, 1e-6);

    ctx.strokeStyle = theme.border;
    ctx.strokeRect(padL, padT, pw, ph);

    const drawSeries = (arr: number[], color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const x = padL + (resp.times[i] / tMax) * pw;
        const clamped = Math.max(yMin, Math.min(yMax, arr[i]));
        const y = padT + ph - ((clamped - yMin) / (yMax - yMin)) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    drawSeries(logE, theme.energy);
    drawSeries(logL, theme.angmom);

    ctx.fillStyle = theme.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Symplectic Conservation (log\u2081\u2080 |\u0394E/E\u2080|, |\u0394L/L\u2080|)', padL, 20);
    ctx.fillStyle = theme.energy;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText('Energy |\u0394E/E\u2080|', padL, h - 10);
    ctx.fillStyle = theme.angmom;
    ctx.fillText('AngMom |\u0394L/L\u2080|', padL + 115, h - 10);
    ctx.fillStyle = theme.textMuted;
    ctx.fillText('-1', 28, padT + 10);
    ctx.fillText('-16', 22, padT + ph);
  }

  private drawMegnoPlot(resp: ReboundToolkitResponse): void {
    const prep = prepCanvas(this.megnoCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 52;
    const padR = 20;
    const padT = 34;
    const padB = 34;
    const pw = Math.max(20, w - padL - padR);
    const ph = Math.max(20, h - padT - padB);

    const vals = resp.megno_mean_series;
    const yMin = Math.min(0, ...vals);
    const yMax = Math.max(4, ...vals) * 1.1;
    const tMax = Math.max(resp.t_end, 1e-6);

    ctx.strokeStyle = theme.border;
    ctx.strokeRect(padL, padT, pw, ph);

    // Reference line <Y> = 2 (quasi-periodic regular threshold)
    const y2 = padT + ph - ((2.0 - yMin) / (yMax - yMin)) * ph;
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = theme.megnoRef;
    ctx.beginPath();
    ctx.moveTo(padL, y2);
    ctx.lineTo(padL + pw, y2);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = theme.megno;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < vals.length; i++) {
      const x = padL + (resp.times[i] / tMax) * pw;
      const y = padT + ph - ((vals[i] - yMin) / (yMax - yMin)) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = theme.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('MEGNO Chaos Indicator <Y(t)>', padL, 20);
    ctx.fillStyle = theme.megnoRef;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText('Regular limit <Y> = 2', padL, h - 10);
    ctx.fillStyle = theme.textMuted;
    ctx.fillText(`Time (${resp.time_unit})`, w - padR - 72, h - 10);
  }

  destroy(): void {
    this.close({ silent: true });
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown);
    }
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
