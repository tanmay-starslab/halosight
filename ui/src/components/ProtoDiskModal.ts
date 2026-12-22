import '../styles/proto-disk-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { safeExp, safeFixed } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type ProtoDiskTabId = 'continuum' | 'kinematics' | 'snowlines' | 'drift';
export type ProtoDiskPresetId = 'hl_tau' | 'as_209' | 'hd_163296' | 'tw_hya' | 'elias_24';
export type AlmaBandId = 'band6' | 'band7';
export type KinematicsRightMode = 'channel' | 'residual';

interface PlanetSpec {
  label: string;
  radius_au: number;
  mass_mjup: number;
  azimuth_deg: number;
}

interface ProtoDiskPresetSpec {
  id: ProtoDiskPresetId;
  name: string;
  survey: string;
  m_star_msun: number;
  l_star_lsun: number;
  distance_pc: number;
  m_disk_msun: number;
  r_c_au: number;
  gamma_surf: number;
  temp_q: number;
  alpha_visc: number;
  inclination_deg: number;
  pa_deg: number;
  beam_fwhm_arcsec: number;
  fov_radius_au: number;
  default_channel_kms: number;
  planets: PlanetSpec[];
  summary: string;
  citation: string;
}

interface DiskRadialPoint {
  r_au: number;
  sigma_g0_cgs: number;
  sigma_g_cgs: number;
  sigma_dust_cgs: number;
  t_mid_k: number;
  cs_kms: number;
  v_kep_kms: number;
  h_au: number;
  h_over_r: number;
  toomre_q: number;
  eta_press: number;
  co_gas: number;
  co_solid: number;
  f_c_gas: number;
  f_o_gas: number;
  st_0p1mm: number;
  st_1mm: number;
  st_1cm: number;
  vr_0p1mm_ms: number;
  vr_1mm_ms: number;
  vr_1cm_ms: number;
  sigma_d_0p1mm: number;
  sigma_d_1mm: number;
  sigma_d_1cm: number;
  tau_nu: number;
  tb_k: number;
  intensity_mjy_beam: number;
}

interface SnowlineInfo {
  species: string;
  formula: string;
  t_cond_k: number;
  radius_au: number;
  radius_arcsec: number;
  co_gas_inside: number;
  co_gas_outside: number;
  co_solid_outside: number;
  role: string;
}

interface PlanetGapDiagnostic {
  label: string;
  radius_au: number;
  radius_arcsec: number;
  mass_mjup: number;
  azimuth_deg: number;
  h_over_r: number;
  kanagawa_k: number;
  gap_depth_ratio: number;
  gap_width_au: number;
  outer_ring_au: number;
  st_1mm_at_ring: number;
  v_kep_kms: number;
  thermal_mass_mjup: number;
  pinte_kink_dv_kms: number;
}

interface VelocityKinkProfilePoint {
  azimuth_deg: number;
  v_kep_los_kms: number;
  v_total_los_kms: number;
  dv_kink_kms: number;
}

interface ProtoDiskResult {
  preset_id: string;
  preset_name: string;
  survey: string;
  band_id: string;
  band_label: string;
  co_line_label: string;
  freq_ghz: number;
  wavelength_mm: number;
  m_star_msun: number;
  l_star_lsun: number;
  distance_pc: number;
  m_disk_msun: number;
  r_c_au: number;
  gamma_surf: number;
  temp_q: number;
  t_1au_k: number;
  sigma_c_cgs: number;
  alpha_visc: number;
  inclination_deg: number;
  pa_deg: number;
  beam_fwhm_arcsec: number;
  beam_fwhm_au: number;
  channel_vel_kms: number;
  grid_size: number;
  fov_radius_au: number;
  fov_radius_arcsec: number;
  total_flux_mjy: number;
  peak_intensity_mjy_beam: number;
  peak_tb_k: number;
  q_toomre_min: number;
  q_toomre_min_r_au: number;
  max_kink_dv_kms: number;
  v_los_max_kms: number;
  snowlines: SnowlineInfo[];
  planet_gaps: PlanetGapDiagnostic[];
  radial_profile: DiskRadialPoint[];
  kink_azimuth_profile: VelocityKinkProfilePoint[];
  continuum_map_mjy_beam: number[];
  co_moment1_kms: number[];
  co_kink_residual_kms: number[];
  co_channel_map: number[];
  elapsed_ms: number;
}

interface DiskObsBenchmark {
  disk_name: string;
  preset_id: string | null;
  survey: string;
  m_star_msun: number;
  l_star_lsun: number;
  distance_pc: number;
  inclination_deg: number;
  primary_gap_au: number;
  inferred_mp_mjup: number;
  r_co_snowline_au: number;
  f_1p3mm_mjy: number;
  citation: string;
}

interface ProtoDiskBenchmarksBundle {
  presets: ProtoDiskPresetSpec[];
  benchmarks: DiskObsBenchmark[];
}

export interface ProtoDiskModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
const MAX_ERROR_TEXT_LEN = 160;
const MAX_GRID_SIZE = 512;
const PROTO_DISK_TABS: ReadonlySet<ProtoDiskTabId> = new Set([
  'continuum',
  'kinematics',
  'snowlines',
  'drift',
]);
const ALMA_BANDS: ReadonlySet<AlmaBandId> = new Set(['band6', 'band7']);

type ProtoDiskSliderKey =
  | 'mstar'
  | 'lstar'
  | 'mdisk'
  | 'alpha'
  | 'mp'
  | 'rp'
  | 'inc'
  | 'beam'
  | 'vch';

const SLIDER_BOUNDS: Record<ProtoDiskSliderKey, readonly [number, number]> = {
  mstar: [0.20, 3.00],
  lstar: [0.10, 30.0],
  mdisk: [0.005, 0.250],
  alpha: [-4.00, -2.00],
  mp: [0.05, 5.00],
  rp: [8, 260],
  inc: [0, 74],
  beam: [0.015, 0.140],
  vch: [-5.50, 5.50],
};

function clampRange(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, val));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function truncateErrorText(raw: string, maxLen = MAX_ERROR_TEXT_LEN): string {
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      clean += raw[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      clean += ' ';
    }
  }
  const compact = clean.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1)}\u2026`;
}

function finiteMax(values: readonly number[], floor: number): number {
  let best = floor;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v) && v > best) best = v;
  }
  return best;
}

function isValidSynthPayload(value: unknown): value is ProtoDiskResult {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.preset_name === 'string' ||
    Array.isArray(value.radial_profile) ||
    Array.isArray(value.continuum_map_mjy_beam) ||
    typeof value.elapsed_ms === 'number'
  );
}

function isValidExportPayload(value: unknown): value is { filename: string; content: string } {
  return (
    isPlainRecord(value) &&
    typeof value.filename === 'string' &&
    value.filename.trim().length > 0 &&
    typeof value.content === 'string' &&
    value.content.length > 0
  );
}

function formatCoLineLabel(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) return '\u2014';
  return escapeHtml(raw).replace('12CO', '<sup>12</sup>CO');
}

function hasOwnPreset(id: string): id is ProtoDiskPresetId {
  return Object.prototype.hasOwnProperty.call(PRESET_LOCAL_DEFAULTS, id);
}

/** ALMA DSHARP warm gold-amber-inferno colormap (t in [0, 1]). */
function almaInfernoRgb(tRaw: number): [number, number, number] {
  const t = Number.isFinite(tRaw) ? Math.max(0, Math.min(1, tRaw)) : 0;
  const stops: Array<[number, number, number, number]> = [
    [0.0, 5, 5, 11],
    [0.18, 42, 12, 54],
    [0.38, 124, 29, 64],
    [0.58, 198, 69, 34],
    [0.78, 243, 148, 28],
    [0.92, 253, 214, 112],
    [1.0, 255, 250, 224],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i];
    const [t1, r1, g1, b1] = stops[i + 1];
    if (t <= t1) {
      const u = (t - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(r0 + u * (r1 - r0)),
        Math.round(g0 + u * (g1 - g0)),
        Math.round(b0 + u * (b1 - b0)),
      ];
    }
  }
  return [255, 250, 224];
}

/** Diverging blue-slate-red colormap for CO Moment-1 velocity & residual kink (u in [-1, 1]). */
function velocityDivergingRgb(uRaw: number): [number, number, number] {
  const u = Number.isFinite(uRaw) ? Math.max(-1, Math.min(1, uRaw)) : 0;
  const t = (u + 1) * 0.5;
  const stops: Array<[number, number, number, number]> = [
    [0.0, 14, 72, 178],
    [0.25, 56, 165, 232],
    [0.5, 240, 244, 249],
    [0.75, 238, 118, 72],
    [1.0, 178, 22, 42],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i];
    const [t1, r1, g1, b1] = stops[i + 1];
    if (t <= t1) {
      const f = (t - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(r0 + f * (r1 - r0)),
        Math.round(g0 + f * (g1 - g0)),
        Math.round(b0 + f * (b1 - b0)),
      ];
    }
  }
  return [178, 22, 42];
}

/** Cyan-gold iso-velocity channel map colormap (t in [0, 1]). */
function channelGlowRgb(tRaw: number): [number, number, number] {
  const t = Number.isFinite(tRaw) ? Math.max(0, Math.min(1, tRaw)) : 0;
  const stops: Array<[number, number, number, number]> = [
    [0.0, 7, 10, 18],
    [0.25, 12, 46, 86],
    [0.55, 20, 134, 178],
    [0.80, 120, 224, 212],
    [1.0, 252, 245, 198],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i];
    const [t1, r1, g1, b1] = stops[i + 1];
    if (t <= t1) {
      const f = (t - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(r0 + f * (r1 - r0)),
        Math.round(g0 + f * (g1 - g0)),
        Math.round(b0 + f * (b1 - b0)),
      ];
    }
  }
  return [252, 245, 198];
}

const PRESET_LOCAL_DEFAULTS: Record<
  ProtoDiskPresetId,
  {
    mStar: number;
    lStar: number;
    mDisk: number;
    mp: number;
    rp: number;
    logAlpha: number;
    inc: number;
    beam: number;
    vCh: number;
  }
> = {
  hl_tau: { mStar: 1.70, lStar: 6.60, mDisk: 0.105, mp: 0.35, rp: 13.2, logAlpha: -3.0, inc: 46.7, beam: 0.035, vCh: 1.80 },
  as_209: { mStar: 0.83, lStar: 1.41, mDisk: 0.045, mp: 0.32, rp: 99.0, logAlpha: -3.3, inc: 35.0, beam: 0.037, vCh: 1.20 },
  hd_163296: { mStar: 2.04, lStar: 17.0, mDisk: 0.140, mp: 2.00, rp: 215.0, logAlpha: -3.0, inc: 46.7, beam: 0.042, vCh: 1.45 },
  tw_hya: { mStar: 0.81, lStar: 0.34, mDisk: 0.052, mp: 0.22, rp: 25.0, logAlpha: -3.3, inc: 12.0, beam: 0.030, vCh: 0.55 },
  elias_24: { mStar: 0.78, lStar: 6.00, mDisk: 0.068, mp: 1.20, rp: 57.0, logAlpha: -3.0, inc: 29.0, beam: 0.037, vCh: 1.15 },
};

export class ProtoDiskModal {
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
  private openFlag = false;
  private activeTab: ProtoDiskTabId = 'continuum';

  private preset: ProtoDiskPresetId = 'hd_163296';
  private band: AlmaBandId = 'band6';
  private mStar = 2.04;
  private lStar = 17.0;
  private mDisk = 0.14;
  private primaryMp = 2.0;
  private primaryRp = 215.0;
  private logAlpha = -3.0;
  private inclination = 46.7;
  private beamFwhm = 0.042;
  private channelVel = 1.45;

  private showSnowlines = true;
  private showPlanetMarkers = true;
  private kinRightMode: KinematicsRightMode = 'channel';

  private data: ProtoDiskResult | null = null;
  private benchmarks: ProtoDiskBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private bandSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private gapTableBodyEl!: HTMLElement;
  private snowTableBodyEl!: HTMLElement;
  private benchTableBodyEl!: HTMLElement;

  private contCanvas!: HTMLCanvasElement;
  private radialSigmaCanvas!: HTMLCanvasElement;
  private coMom1Canvas!: HTMLCanvasElement;
  private coRightCanvas!: HTMLCanvasElement;
  private kinkCutCanvas!: HTMLCanvasElement;
  private snowCanvas!: HTMLCanvasElement;
  private toomreCanvas!: HTMLCanvasElement;
  private stokesCanvas!: HTMLCanvasElement;
  private driftCanvas!: HTMLCanvasElement;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private listenerAbort: AbortController | null = null;
  private unbindBackdrop: (() => void) | null = null;
  private renderRafId: number | null = null;
  private destroyed = false;
  private needsRefresh = false;
  private benchmarksUnavailable = false;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: ProtoDiskModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop pdisk-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.scheduleRedraw();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: ProtoDiskTabId): void {
    if (this.destroyed) return;
    if (tab && PROTO_DISK_TABS.has(tab)) this.activeTab = tab;
    if (this.openFlag) {
      this.syncTabButtons();
      this.scheduleRedraw();
      return;
    }
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    this._bindRovingTablists();
    if (this.needsRefresh || !this.data || !this.benchmarks) {
      this.needsRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      this.scheduleRedraw();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.cancelRenderRaf();
    this.cancelExport();
    if (!this.openFlag) return;
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.detachResizeObserver();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.openFlag = false;
    this._unbindRovingTablists();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelRenderRaf();
    this.cancelExport();
    this.cancelPendingRequests(true);
    this.detachResizeObserver();
    this.listenerAbort?.abort();
    this.listenerAbort = null;
    this.unbindBackdrop?.();
    this.unbindBackdrop = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  dispose(): void {
    this.destroy();
  }

  private cancelRenderRaf(): void {
    if (this.renderRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.renderRafId);
    }
    this.renderRafId = null;
  }

  private scheduleRedraw(): void {
    if (this.destroyed || !this.openFlag) return;
    this.cancelRenderRaf();
    if (typeof requestAnimationFrame !== 'function') {
      if (this.data) this.redrawActiveTab();
      return;
    }
    this.renderRafId = requestAnimationFrame(() => {
      this.renderRafId = null;
      if (!this.destroyed && this.openFlag && this.data) {
        this.redrawActiveTab();
      }
    });
  }

  private cancelExport(): void {
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadPending = this.fetchTimer !== null || this.abortCtrl !== null;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.reqSeq += 1;
    if (hadPending && markDirty) {
      this.needsRefresh = true;
    }
  }

  private attachResizeObserver(): void {
    if (this.destroyed || this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const mainEl = this.el.querySelector('.pdisk-main');
    if (!mainEl) return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.openFlag && this.data) this.scheduleRedraw();
    });
    this.resizeObserver.observe(mainEl);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="pdisk-card" role="dialog" aria-modal="true" aria-labelledby="pdisk-modal-title" tabindex="-1">
        <header class="pdisk-header">
          <div class="pdisk-header-left">
            <span class="pdisk-header-icon" aria-hidden="true">${iconSvg('radio-dish', 14)}</span>
            <h2 id="pdisk-modal-title" class="pdisk-title">Protoplanetary Disks &amp; ALMA DSHARP/MAPS</h2>
            <span class="pdisk-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="pdisk-header-controls">
            <label class="pdisk-select-wrap" data-tip-title="ALMA DSHARP / MAPS Disk Preset" data-tip="Switch between 5 iconic protoplanetary disks calibrated to ALMA DSHARP and MAPS observations.">
              <span class="pdisk-ctrl-label">Disk</span>
              <select class="pdisk-select" data-slot="preset-select" data-cursor="pointer" aria-label="Disk Preset">
                <option value="hd_163296">HD 163296 (Pinte+18 CO Kink)</option>
                <option value="hl_tau">HL Tau (3-Gap Multi-Ring)</option>
                <option value="as_209">AS 209 (DSHARP Nested Gaps)</option>
                <option value="tw_hya">TW Hya (Face-On Nearby Disk)</option>
                <option value="elias_24">Elias 24 (1.3 mm Giant Gap)</option>
              </select>
            </label>
            <label class="pdisk-select-wrap" data-tip-title="ALMA Observing Band" data-tip="Synthesize Band 6 (1.3 mm / 12CO 2-1) or Band 7 (870 um / 12CO 3-2) continuum and line kinematics.">
              <span class="pdisk-ctrl-label">ALMA</span>
              <select class="pdisk-select" data-slot="band-select" data-cursor="pointer" aria-label="ALMA Band">
                <option value="band6">Band 6 (1.3 mm, 230 GHz)</option>
                <option value="band7">Band 7 (870 µm, 346 GHz)</option>
              </select>
            </label>
            <button type="button" class="pdisk-btn" data-action="export-csv" data-cursor="pointer" data-tip-title="Export Radial Disk CSV" data-tip="Download RFC-4180 CSV table of 0.1-300 AU disk structure, snowline C/O, Stokes numbers, drift, and ALMA intensity.">CSV</button>
            <button type="button" class="pdisk-btn" data-action="export-latex" data-cursor="pointer" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* summary of planet gaps, Kanagawa+15 depths, snowlines, and Pinte+18 kinks.">ApJ TeX</button>
            <button type="button" class="pdisk-btn" data-action="export-bibtex" data-cursor="pointer" data-tip-title="Export ADS BibTeX" data-tip="Download verified ADS BibTeX references (Lynden-Bell & Pringle 1974, Chiang & Goldreich 1997, Oberg+11, Kanagawa+15, DSHARP, Pinte+18, MAPS).">BibTeX</button>
            <button type="button" class="pdisk-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Protoplanetary Disk">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="pdisk-tabs" role="tablist" aria-label="Protoplanetary Disk Studio Views">
          <button id="pdisk-tab-continuum" type="button" class="pdisk-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="pdisk-panel-continuum" data-tab="continuum" data-cursor="pointer">
            ${formatMathHtml('1. ALMA 1.3 mm Continuum Rings & Planet Gaps')}
          </button>
          <button id="pdisk-tab-kinematics" type="button" class="pdisk-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="pdisk-panel-kinematics" data-tab="kinematics" data-cursor="pointer">
            ${formatMathHtml('2. CO Keplerian Kinematics & Pinte+18 Velocity Kink')}
          </button>
          <button id="pdisk-tab-snowlines" type="button" class="pdisk-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="pdisk-panel-snowlines" data-tab="snowlines" data-cursor="pointer">
            ${formatMathHtml('3. Snowlines, C/O Ratio & Toomre $Q(r)$')}
          </button>
          <button id="pdisk-tab-drift" type="button" class="pdisk-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="pdisk-panel-drift" data-tab="drift" data-cursor="pointer">
            ${formatMathHtml('4. Dust Radial Drift, Stokes $\\mathrm{St}$ & DSHARP Benchmarks')}
          </button>
        </nav>

        <div class="pdisk-body">
          <aside class="pdisk-sidebar" aria-label="Disk, Planet and ALMA Controls">
            <div class="pdisk-section-head">Star &amp; Flared Disk</div>

            <div class="pdisk-slider-row">
              <div class="pdisk-slider-head">
                <span>${formatMathHtml('Stellar Mass $M_\\star$')}</span>
                <span class="mono" data-val="mstar">2.04 M☉</span>
              </div>
              <input type="range" data-slider="mstar" min="0.20" max="3.00" step="0.02" value="2.04" data-cursor="pointer" aria-label="Stellar mass in solar masses" />
            </div>

            <div class="pdisk-slider-row">
              <div class="pdisk-slider-head">
                <span>${formatMathHtml('Stellar Luminosity $L_\\star$')}</span>
                <span class="mono" data-val="lstar">17.0 L☉</span>
              </div>
              <input type="range" data-slider="lstar" min="0.10" max="30.0" step="0.10" value="17.0" data-cursor="pointer" aria-label="Stellar luminosity in solar luminosities" />
            </div>

            <div class="pdisk-slider-row">
              <div class="pdisk-slider-head">
                <span>${formatMathHtml('Disk Gas Mass $M_{\\rm disk}$')}</span>
                <span class="mono" data-val="mdisk">0.140 M☉</span>
              </div>
              <input type="range" data-slider="mdisk" min="0.005" max="0.250" step="0.005" value="0.140" data-cursor="pointer" aria-label="Disk gas mass in solar masses" />
            </div>

            <div class="pdisk-slider-row">
              <div class="pdisk-slider-head">
                <span>${formatMathHtml('Turbulence $\\log_{10}\\alpha$')}</span>
                <span class="mono" data-val="alpha">-3.00</span>
              </div>
              <input type="range" data-slider="alpha" min="-4.00" max="-2.00" step="0.05" value="-3.00" data-cursor="pointer" aria-label="Shakura-Sunyaev viscosity alpha" />
            </div>

            <div class="pdisk-section-head">Primary Planet Gap</div>

            <div class="pdisk-slider-row">
              <div class="pdisk-slider-head">
                <span>${formatMathHtml('Planet Mass $M_p$')}</span>
                <span class="mono" data-val="mp">2.00 <i>M</i><sub>Jup</sub></span>
              </div>
              <input type="range" data-slider="mp" min="0.05" max="5.00" step="0.05" value="2.00" data-cursor="pointer" aria-label="Primary planet mass in Jupiter masses" />
            </div>

            <div class="pdisk-slider-row">
              <div class="pdisk-slider-head">
                <span>${formatMathHtml('Orbit Radius $r_p$')}</span>
                <span class="mono" data-val="rp">215 AU</span>
              </div>
              <input type="range" data-slider="rp" min="8" max="260" step="1" value="215" data-cursor="pointer" aria-label="Primary planet radius in AU" />
            </div>

            <div class="pdisk-section-head">ALMA Projection &amp; CO Channel</div>

            <div class="pdisk-slider-row">
              <div class="pdisk-slider-head">
                <span>${formatMathHtml('Inclination $i$')}</span>
                <span class="mono" data-val="inc">46.7°</span>
              </div>
              <input type="range" data-slider="inc" min="0" max="74" step="0.5" value="46.7" data-cursor="pointer" aria-label="Disk inclination angle in degrees" />
            </div>

            <div class="pdisk-slider-row">
              <div class="pdisk-slider-head">
                <span>${formatMathHtml('ALMA Beam FWHM')}</span>
                <span class="mono" data-val="beam">0.042"</span>
              </div>
              <input type="range" data-slider="beam" min="0.015" max="0.140" step="0.002" value="0.042" data-cursor="pointer" aria-label="ALMA synthesized beam FWHM in arcsec" />
            </div>

            <div class="pdisk-slider-row">
              <div class="pdisk-slider-head">
                <span>${formatMathHtml('CO Channel $v_{\\rm ch}$')}</span>
                <span class="mono" data-val="vch">+1.45 km/s</span>
              </div>
              <input type="range" data-slider="vch" min="-5.50" max="5.50" step="0.05" value="1.45" data-cursor="pointer" aria-label="CO channel velocity in km per second" />
            </div>

            <div class="pdisk-section-head">Overlays</div>
            <div class="pdisk-toggles">
              <label class="pdisk-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="snowlines" checked />
                <span>Snowline Rings (H<sub>2</sub>O / CO<sub>2</sub> / CO)</span>
              </label>
              <label class="pdisk-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="planets" checked />
                <span>Planet Markers &amp; ALMA Beam</span>
              </label>
              <label class="pdisk-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="residual-mode" />
                <span>${formatMathHtml('Tab 2 Right: Residual $\\Delta v_{\\rm kink}$ Map')}</span>
              </label>
            </div>

            <div class="pdisk-physics-box">
              <div class="pdisk-physics-title">Disk &amp; Gap Equations</div>
              <div class="pdisk-physics-line">${formatMathHtml('Kanagawa+15: $\\Sigma_{\\rm gap}/\\Sigma_0 = (1 + 0.04 K)^{-1}$')}</div>
              <div class="pdisk-physics-line">${formatMathHtml('Stokes: $\\mathrm{St} = \\pi \\rho_s a / (2 \\Sigma_g)$')}</div>
              <div class="pdisk-physics-line">${formatMathHtml('Toomre: $Q(r) = c_s \\Omega_K / (\\pi G \\Sigma_g)$')}</div>
            </div>
          </aside>

          <main class="pdisk-main">
            <div class="pdisk-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: ALMA 1.3 mm Continuum Rings & Planet Gaps -->
            <section id="pdisk-panel-continuum" class="pdisk-panel active" role="tabpanel" aria-labelledby="pdisk-tab-continuum" aria-hidden="false" data-panel="continuum">
              <div class="pdisk-dual-grid">
                <div class="pdisk-canvas-card pdisk-canvas-tall">
                  <div class="pdisk-card-head">
                    <span class="pdisk-card-title" data-slot="cont-title">${formatMathHtml('Beam-Convolved ALMA Continuum $I_\\nu(x,y)$')}</span>
                    <span class="pdisk-card-meta mono" data-slot="cont-badge">FWHM 0.042"</span>
                  </div>
                  <div class="pdisk-canvas-wrap">
                    <canvas role="img" data-canvas="continuum" data-cursor="crosshair" aria-label="Proto Disk continuum plot"></canvas>
                  </div>
                </div>
                <div class="pdisk-canvas-card pdisk-canvas-tall">
                  <div class="pdisk-card-head">
                    <span class="pdisk-card-title">${formatMathHtml('Radial $\\Sigma_g(r)$, Trapped Dust $\\Sigma_d(r)$ & Continuum $I_\\nu(r)$')}</span>
                    <span class="pdisk-card-meta mono">0.1–300 AU</span>
                  </div>
                  <div class="pdisk-canvas-wrap">
                    <canvas role="img" data-canvas="radial-sigma" data-cursor="crosshair" aria-label="Proto Disk radial profile sigma plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="pdisk-table-card">
                <div class="pdisk-card-head">
                  <span class="pdisk-card-title">${formatMathHtml('Kanagawa+15 Planet-Carved Gaps & Outer Pressure-Bump Pebble Rings')}</span>
                  <span class="pdisk-card-meta mono" data-slot="gap-meta">DSHARP / MAPS</span>
                </div>
                <div class="pdisk-table-scroll">
                  <table class="pdisk-table">
                    <thead>
                      <tr>
                        <th>Planet / Gap</th>
                        <th>${formatMathHtml('$r_p$ (AU / ")')}</th>
                        <th>${formatMathHtml('$M_p$ ($M_{\\rm Jup}$)')}</th>
                        <th>${formatMathHtml('$H/r$')}</th>
                        <th>${formatMathHtml('Kanagawa $K$')}</th>
                        <th>${formatMathHtml('$\\Sigma_{\\rm gap}/\\Sigma_0$')}</th>
                        <th>${formatMathHtml('Outer Ring $r_{\\rm ring}$')}</th>
                        <th>${formatMathHtml('$\\mathrm{St}(1\\,\\mathrm{mm})$')}</th>
                        <th>${formatMathHtml('Kink $\\delta v$')}</th>
                      </tr>
                    </thead>
                    <tbody data-slot="gap-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 2: CO Keplerian Kinematics & Pinte+18 Velocity Kink -->
            <section id="pdisk-panel-kinematics" class="pdisk-panel" role="tabpanel" aria-labelledby="pdisk-tab-kinematics" aria-hidden="true" data-panel="kinematics">
              <div class="pdisk-dual-grid">
                <div class="pdisk-canvas-card pdisk-canvas-tall">
                  <div class="pdisk-card-head">
                    <span class="pdisk-card-title" data-slot="mom1-title">${formatMathHtml('Flared $^{12}\\mathrm{CO}$ Moment-1 Keplerian Velocity $v_{\\rm los}$')}</span>
                    <span class="pdisk-card-meta mono" data-slot="mom1-badge">km/s</span>
                  </div>
                  <div class="pdisk-canvas-wrap">
                    <canvas role="img" data-canvas="co-mom1" data-cursor="crosshair" aria-label="Proto Disk co mom1 plot"></canvas>
                  </div>
                </div>
                <div class="pdisk-canvas-card pdisk-canvas-tall">
                  <div class="pdisk-card-head">
                    <span class="pdisk-card-title" data-slot="co-right-title">${formatMathHtml('$^{12}\\mathrm{CO}$ Iso-Velocity Channel & Pinte+18 Velocity Kink')}</span>
                    <span class="pdisk-card-meta mono" data-slot="co-right-badge">v_ch</span>
                  </div>
                  <div class="pdisk-canvas-wrap">
                    <canvas role="img" data-canvas="co-right" data-cursor="crosshair" aria-label="Proto Disk co right plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="pdisk-canvas-card pdisk-canvas-compact">
                <div class="pdisk-card-head">
                  <span class="pdisk-card-title">${formatMathHtml('Azimuthal Velocity Cut at Primary Planet $r_p$ (Keplerian vs Pinte+18 Kink $\\delta v_{\\rm kink}$)')}</span>
                  <span class="pdisk-card-meta mono" data-slot="kink-cut-badge">Pinte+18</span>
                </div>
                <div class="pdisk-canvas-wrap">
                  <canvas role="img" data-canvas="kink-cut" data-cursor="crosshair" aria-label="Proto Disk kink cut plot"></canvas>
                </div>
              </div>
            </section>

            <!-- Tab 3: Snowlines, C/O Ratio & Toomre Q(r) -->
            <section id="pdisk-panel-snowlines" class="pdisk-panel" role="tabpanel" aria-labelledby="pdisk-tab-snowlines" aria-hidden="true" data-panel="snowlines">
              <div class="pdisk-dual-grid">
                <div class="pdisk-canvas-card pdisk-canvas-tall">
                  <div class="pdisk-card-head">
                    <span class="pdisk-card-title">${formatMathHtml('Chiang & Goldreich $T_{\\rm mid}(r)$ & Öberg+11 Gas vs Ice C/O Ratio')}</span>
                    <span class="pdisk-card-meta mono">H<sub>2</sub>O, CO<sub>2</sub>, CO, N<sub>2</sub></span>
                  </div>
                  <div class="pdisk-canvas-wrap">
                    <canvas role="img" data-canvas="snowlines" data-cursor="crosshair" aria-label="Proto Disk snowlines plot"></canvas>
                  </div>
                </div>
                <div class="pdisk-canvas-card pdisk-canvas-tall">
                  <div class="pdisk-card-head">
                    <span class="pdisk-card-title">${formatMathHtml('Toomre Gravitational Stability $Q(r)$ & Flaring Aspect Ratio $H(r)/r$')}</span>
                    <span class="pdisk-card-meta mono" data-slot="toomre-badge">Q_min</span>
                  </div>
                  <div class="pdisk-canvas-wrap">
                    <canvas role="img" data-canvas="toomre" data-cursor="crosshair" aria-label="Proto Disk toomre plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="pdisk-table-card">
                <div class="pdisk-card-head">
                  <span class="pdisk-card-title">${formatMathHtml('Exact Chemical Snowlines & Öberg+11 Volatile Inventory')}</span>
                  <span class="pdisk-card-meta mono">150 K, 70 K, 20 K, 14 K</span>
                </div>
                <div class="pdisk-table-scroll">
                  <table class="pdisk-table">
                    <thead>
                      <tr>
                        <th>Volatile Species</th>
                        <th>${formatMathHtml('$T_{\\rm cond}$ (K)')}</th>
                        <th>${formatMathHtml('$r_{\\rm snow}$ (AU)')}</th>
                        <th>${formatMathHtml('$r_{\\rm snow}$ (")')}</th>
                        <th>${formatMathHtml('Gas C/O (in → out)')}</th>
                        <th>${formatMathHtml('Solid Ice C/O')}</th>
                        <th>Planet-Formation Role</th>
                      </tr>
                    </thead>
                    <tbody data-slot="snow-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 4: Dust Radial Drift, Stokes St & DSHARP Benchmarks -->
            <section id="pdisk-panel-drift" class="pdisk-panel" role="tabpanel" aria-labelledby="pdisk-tab-drift" aria-hidden="true" data-panel="drift">
              <div class="pdisk-dual-grid">
                <div class="pdisk-canvas-card pdisk-canvas-tall">
                  <div class="pdisk-card-head">
                    <span class="pdisk-card-title">${formatMathHtml('Multi-Grain Epstein Stokes Number $\\mathrm{St}(a, r)$ (0.1 mm, 1 mm, 1 cm)')}</span>
                    <span class="pdisk-card-meta mono">St = 1 Drift Barrier</span>
                  </div>
                  <div class="pdisk-canvas-wrap">
                    <canvas role="img" data-canvas="stokes" data-cursor="crosshair" aria-label="Proto Disk stokes plot"></canvas>
                  </div>
                </div>
                <div class="pdisk-canvas-card pdisk-canvas-tall">
                  <div class="pdisk-card-head">
                    <span class="pdisk-card-title">${formatMathHtml('Weidenschilling Radial Drift $v_r(a, r)$ & Pressure-Bump Traps ($v_r = 0$)')}</span>
                    <span class="pdisk-card-meta mono">m/s (Outward > 0)</span>
                  </div>
                  <div class="pdisk-canvas-wrap">
                    <canvas role="img" data-canvas="drift" data-cursor="crosshair" aria-label="Proto Disk drift plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="pdisk-table-card">
                <div class="pdisk-card-head">
                  <span class="pdisk-card-title">Digitized ALMA DSHARP &amp; MAPS Observational Disk Benchmarks (Click Row to Load)</span>
                  <span class="pdisk-card-meta mono">Andrews+18, Oberg+21</span>
                </div>
                <div class="pdisk-table-scroll">
                  <table class="pdisk-table">
                    <thead>
                      <tr>
                        <th>Disk</th>
                        <th>Survey</th>
                        <th>${formatMathHtml('$M_\\star$ ($M_\\odot$)')}</th>
                        <th>${formatMathHtml('$L_\\star$ ($L_\\odot$)')}</th>
                        <th>d (pc)</th>
                        <th>${formatMathHtml('$i$ (°)')}</th>
                        <th>${formatMathHtml('Gap $r_p$ (AU)')}</th>
                        <th>${formatMathHtml('$M_p$ ($M_{\\rm Jup}$)')}</th>
                        <th>${formatMathHtml('$r_{\\rm CO}$ (AU)')}</th>
                        <th>${formatMathHtml('$F_{1.3\\,\\rm mm}$ (mJy)')}</th>
                        <th>Reference</th>
                      </tr>
                    </thead>
                    <tbody data-slot="bench-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.bandSelect = this.el.querySelector('[data-slot="band-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.gapTableBodyEl = this.el.querySelector('[data-slot="gap-table-body"]')!;
    this.snowTableBodyEl = this.el.querySelector('[data-slot="snow-table-body"]')!;
    this.benchTableBodyEl = this.el.querySelector('[data-slot="bench-table-body"]')!;

    this.contCanvas = this.el.querySelector('[data-canvas="continuum"]')!;
    this.radialSigmaCanvas = this.el.querySelector('[data-canvas="radial-sigma"]')!;
    this.coMom1Canvas = this.el.querySelector('[data-canvas="co-mom1"]')!;
    this.coRightCanvas = this.el.querySelector('[data-canvas="co-right"]')!;
    this.kinkCutCanvas = this.el.querySelector('[data-canvas="kink-cut"]')!;
    this.snowCanvas = this.el.querySelector('[data-canvas="snowlines"]')!;
    this.toomreCanvas = this.el.querySelector('[data-canvas="toomre"]')!;
    this.stokesCanvas = this.el.querySelector('[data-canvas="stokes"]')!;
    this.driftCanvas = this.el.querySelector('[data-canvas="drift"]')!;
  }

  private bindEvents(): void {
    this.listenerAbort?.abort();
    this.listenerAbort = new AbortController();
    const { signal } = this.listenerAbort;

    this.unbindBackdrop?.();
    this.unbindBackdrop = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close(), { signal });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as ProtoDiskTabId | undefined;
        if (!next || !PROTO_DISK_TABS.has(next) || next === this.activeTab) return;
        this.activeTab = next;
        uisfx.play('select');
        this.syncTabButtons();
        this.scheduleRedraw();
      }, { signal });
    });

    this.presetSelect?.addEventListener('change', () => {
      const next = this.presetSelect.value;
      if (hasOwnPreset(next)) {
        this.applyPreset(next);
      } else {
        this.presetSelect.value = this.preset;
      }
    }, { signal });

    this.bandSelect?.addEventListener('change', () => {
      const next = this.bandSelect.value as AlmaBandId;
      if (!ALMA_BANDS.has(next)) {
        this.bandSelect.value = this.band;
        return;
      }
      this.band = next;
      uisfx.play('select');
      this.scheduleFetch();
    }, { signal });

    const bindSlider = (
      name: ProtoDiskSliderKey,
      getVal: () => number,
      onChange: (val: number) => void,
    ) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${name}"]`);
      if (!input) return;
      input.addEventListener('input', () => {
        const rawStr = input.value.trim();
        const parsed = rawStr === '' ? NaN : Number(rawStr);
        if (!Number.isFinite(parsed)) {
          input.value = String(getVal());
          return;
        }
        const [min, max] = SLIDER_BOUNDS[name];
        const clamped = clampRange(parsed, min, max);
        if (clamped !== parsed) input.value = String(clamped);
        onChange(clamped);
        this.syncSliderLabels();
        this.scheduleFetch();
      }, { signal });
    };

    bindSlider('mstar', () => this.mStar, (v) => { this.mStar = v; });
    bindSlider('lstar', () => this.lStar, (v) => { this.lStar = v; });
    bindSlider('mdisk', () => this.mDisk, (v) => { this.mDisk = v; });
    bindSlider('alpha', () => this.logAlpha, (v) => { this.logAlpha = v; });
    bindSlider('mp', () => this.primaryMp, (v) => { this.primaryMp = v; });
    bindSlider('rp', () => this.primaryRp, (v) => { this.primaryRp = v; });
    bindSlider('inc', () => this.inclination, (v) => { this.inclination = v; });
    bindSlider('beam', () => this.beamFwhm, (v) => { this.beamFwhm = v; });
    bindSlider('vch', () => this.channelVel, (v) => { this.channelVel = v; });

    this.el.querySelector<HTMLInputElement>('[data-toggle="snowlines"]')?.addEventListener('change', (e) => {
      this.showSnowlines = (e.target as HTMLInputElement).checked;
      this.redrawActiveTab();
    }, { signal });
    this.el.querySelector<HTMLInputElement>('[data-toggle="planets"]')?.addEventListener('change', (e) => {
      this.showPlanetMarkers = (e.target as HTMLInputElement).checked;
      this.redrawActiveTab();
    }, { signal });
    this.el.querySelector<HTMLInputElement>('[data-toggle="residual-mode"]')?.addEventListener('change', (e) => {
      this.kinRightMode = (e.target as HTMLInputElement).checked ? 'residual' : 'channel';
      this.redrawActiveTab();
    }, { signal });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      void this.triggerExport('csv');
    }, { signal });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      void this.triggerExport('latex');
    }, { signal });
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => {
      void this.triggerExport('bibtex');
    }, { signal });

    const activateBenchRow = (target: EventTarget | null) => {
      const row = (target as HTMLElement | null)?.closest('tr[data-load-preset]') as HTMLElement | null;
      if (!row) return;
      const pid = row.dataset.loadPreset ?? '';
      if (hasOwnPreset(pid)) {
        this.applyPreset(pid);
        this.opts.onNotify?.('Loaded ALMA Disk Benchmark', pid.toUpperCase().replace('_', ' '));
      }
    };
    this.benchTableBodyEl?.addEventListener('click', (e) => {
      activateBenchRow(e.target);
    }, { signal });
    this.benchTableBodyEl?.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        const row = (e.target as HTMLElement | null)?.closest('tr[data-load-preset]');
        if (!row) return;
        e.preventDefault();
        activateBenchRow(row);
      }
    }, { signal });

    this.syncSliderInputs();
    this.syncSliderLabels();
  }

  private applyPreset(id: ProtoDiskPresetId): void {
    if (!hasOwnPreset(id)) return;
    const def = PRESET_LOCAL_DEFAULTS[id];
    this.preset = id;
    if (this.presetSelect) this.presetSelect.value = id;
    this.mStar = clampRange(def.mStar, ...SLIDER_BOUNDS.mstar);
    this.lStar = clampRange(def.lStar, ...SLIDER_BOUNDS.lstar);
    this.mDisk = clampRange(def.mDisk, ...SLIDER_BOUNDS.mdisk);
    this.primaryMp = clampRange(def.mp, ...SLIDER_BOUNDS.mp);
    this.primaryRp = clampRange(def.rp, ...SLIDER_BOUNDS.rp);
    this.logAlpha = clampRange(def.logAlpha, ...SLIDER_BOUNDS.alpha);
    this.inclination = clampRange(def.inc, ...SLIDER_BOUNDS.inc);
    this.beamFwhm = clampRange(def.beam, ...SLIDER_BOUNDS.beam);
    this.channelVel = clampRange(def.vCh, ...SLIDER_BOUNDS.vch);
    this.syncSliderInputs();
    this.syncSliderLabels();
    uisfx.play('select');
    this.scheduleFetch();
  }

  private syncSliderInputs(): void {
    const set = (name: string, val: number) => {
      const el = this.el?.querySelector<HTMLInputElement>(`[data-slider="${name}"]`);
      if (el && Number.isFinite(val)) el.value = String(val);
    };
    set('mstar', this.mStar);
    set('lstar', this.lStar);
    set('mdisk', this.mDisk);
    set('alpha', this.logAlpha);
    set('mp', this.primaryMp);
    set('rp', this.primaryRp);
    set('inc', this.inclination);
    set('beam', this.beamFwhm);
    set('vch', this.channelVel);
  }

  private syncSliderLabels(): void {
    const set = (key: string, txt: string) => {
      const el = this.el?.querySelector(`[data-val="${key}"]`);
      if (el) el.textContent = txt;
    };
    const setHtml = (key: string, html: string) => {
      const el = this.el?.querySelector(`[data-val="${key}"]`);
      if (el) el.innerHTML = html;
    };
    setHtml('mstar', `${safeFixed(this.mStar, 2)} M<sub>⊙</sub>`);
    setHtml('lstar', `${safeFixed(this.lStar, 1)} L<sub>⊙</sub>`);
    setHtml('mdisk', `${safeFixed(this.mDisk, 3)} M<sub>⊙</sub>`);
    set('alpha', `${safeFixed(this.logAlpha, 2)}`);
    setHtml('mp', `${safeFixed(this.primaryMp, 2)} <i>M</i><sub>Jup</sub>`);
    set('rp', Number.isFinite(this.primaryRp) ? `${Math.round(this.primaryRp)} AU` : '\u2014');
    set('inc', `${safeFixed(this.inclination, 1)}°`);
    set('beam', `${safeFixed(this.beamFwhm, 3)}"`);
    set('vch', Number.isFinite(this.channelVel) ? `${this.channelVel >= 0 ? '+' : ''}${this.channelVel.toFixed(2)} km/s` : '\u2014');
  }

  private syncTabButtons(): void {
    if (!this.el) return;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const isAct = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', isAct);
      panel.setAttribute('aria-hidden', String(!isAct));
    });
  }

  private buildRequestPayload(): Record<string, unknown> {
    const safeAlphaExp = clampRange(this.logAlpha, ...SLIDER_BOUNDS.alpha);
    const alphaVisc = Math.pow(10, safeAlphaExp);
    return {
      preset: hasOwnPreset(this.preset) ? this.preset : 'hd_163296',
      band: ALMA_BANDS.has(this.band) ? this.band : 'band6',
      m_star_msun: clampRange(this.mStar, ...SLIDER_BOUNDS.mstar),
      l_star_lsun: clampRange(this.lStar, ...SLIDER_BOUNDS.lstar),
      m_disk_msun: clampRange(this.mDisk, ...SLIDER_BOUNDS.mdisk),
      alpha_visc: Number.isFinite(alphaVisc) ? alphaVisc : 1e-3,
      primary_planet_mjup: clampRange(this.primaryMp, ...SLIDER_BOUNDS.mp),
      primary_planet_au: clampRange(this.primaryRp, ...SLIDER_BOUNDS.rp),
      inclination_deg: clampRange(this.inclination, ...SLIDER_BOUNDS.inc),
      beam_fwhm_arcsec: clampRange(this.beamFwhm, ...SLIDER_BOUNDS.beam),
      channel_vel_kms: clampRange(this.channelVel, ...SLIDER_BOUNDS.vch),
      grid_size: 96,
      n_radial: 140,
    };
  }

  private scheduleFetch(): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      if (!this.destroyed) void this.refreshAll(false);
    }, 65);
  }

  private renderColdSkeletons(): void {
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Synthesizing protoplanetary disk metrics',
        cards: [{ titleWidth: 44, lineWidths: [76, 58], compact: true }],
      })}</div>`;
    }
    if (this.gapTableBodyEl) {
      this.gapTableBodyEl.innerHTML = `<tr><td colspan="9">${renderSkeletonLines({
        label: 'Loading planet-carved gap table',
        widths: [84, 70, 76],
        compact: true,
      })}</td></tr>`;
    }
    if (this.snowTableBodyEl) {
      this.snowTableBodyEl.innerHTML = `<tr><td colspan="7">${renderSkeletonLines({
        label: 'Loading chemical snowline inventory',
        widths: [82, 68, 74],
        compact: true,
      })}</td></tr>`;
    }
    if (!this.benchmarks && this.benchTableBodyEl) {
      this.benchTableBodyEl.innerHTML = `<tr><td colspan="11">${renderSkeletonLines({
        label: 'Loading ALMA DSHARP and MAPS disk benchmarks',
        widths: [88, 74, 80],
        compact: true,
      })}</td></tr>`;
    }
  }

  private clearColdSkeletonsOnError(): void {
    if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
    if (this.gapTableBodyEl) this.gapTableBodyEl.innerHTML = '';
    if (this.snowTableBodyEl) this.snowTableBodyEl.innerHTML = '';
    if (!this.benchmarks && this.benchTableBodyEl) this.benchTableBodyEl.innerHTML = '';
  }

  private async refreshAll(loadBenchmarks: boolean): Promise<void> {
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    if (!this.data) {
      this.renderColdSkeletons();
    }
    if (this.statusEl) this.statusEl.textContent = 'Synthesizing ALMA disk…';

    try {
      const tasks: Promise<void>[] = [];
      tasks.push(
        fetch(`${API_BASE}/api/proto-disk/synthesize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(this.buildRequestPayload()),
        })
          .then(async (r) => {
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const json: unknown = await r.json();
            if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return;
            if (!isValidSynthPayload(json)) {
              throw new Error('Malformed protoplanetary disk response');
            }
            this.data = json;
          }),
      );

      if (loadBenchmarks || !this.benchmarks) {
        this.benchmarksUnavailable = false;
        tasks.push(
          fetch(`${API_BASE}/api/proto-disk/benchmarks`, { signal: ctrl.signal })
            .then(async (r) => {
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              const bench: unknown = await r.json();
              if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return;
              if (isPlainRecord(bench)) {
                this.benchmarks = bench as unknown as ProtoDiskBenchmarksBundle;
                this.benchmarksUnavailable = false;
              } else {
                this.benchmarksUnavailable = true;
              }
            })
            .catch(() => {
              if (!this.destroyed && !ctrl.signal.aborted && seq === this.reqSeq) {
                this.benchmarksUnavailable = true;
              }
            }),
        );
      }

      await Promise.all(tasks);
      if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return;

      if (this.data) {
        const namePart =
          typeof this.data.preset_name === 'string'
            ? truncateErrorText(this.data.preset_name.split('(')[0].trim(), 48)
            : this.preset;
        if (this.statusEl) {
          this.statusEl.textContent = `${namePart}, ${safeFixed(this.data.elapsed_ms, 1, '0.0')} ms`;
        }
        this.renderKpis(this.data);
        this.renderGapTable(this.data);
        this.renderSnowlineTable(this.data);
        this.renderBenchmarksTable();
        this.redrawActiveTab();
      }
    } catch (err) {
      if (
        this.destroyed ||
        ctrl.signal.aborted ||
        (err as { name?: string })?.name === 'AbortError' ||
        seq !== this.reqSeq
      ) {
        return;
      }
      const msg = truncateErrorText(err instanceof Error ? err.message : String(err));
      if (!this.data) {
        this.clearColdSkeletonsOnError();
      }
      if (this.statusEl) this.statusEl.textContent = `Error: ${msg}`;
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async triggerExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/proto-disk/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          params: this.buildRequestPayload(),
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload: unknown = await resp.json();
      if (this.destroyed || ctrl.signal.aborted) return;
      if (!isValidExportPayload(payload)) {
        throw new Error('Malformed export response');
      }
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : 'text/plain;charset=utf-8';
      downloadTextFile(payload.content, payload.filename, mime);
      uisfx.play('select');
      this.opts.onNotify?.(`Exported ${format.toUpperCase()}`, truncateErrorText(payload.filename, 80));
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError') return;
      const msg = truncateErrorText(err instanceof Error ? err.message : String(err));
      this.opts.onNotify?.('Export failed', msg);
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderKpis(d: ProtoDiskResult): void {
    if (!this.kpiStripEl) return;
    const snowlines = Array.isArray(d.snowlines) ? d.snowlines : [];
    const gaps = Array.isArray(d.planet_gaps) ? d.planet_gaps : [];
    const h2o = snowlines.find((s) => s?.formula === 'H2O');
    const co = snowlines.find((s) => s?.formula === 'CO');
    const g0 = gaps[0];
    const qStatus = !Number.isFinite(d.q_toomre_min)
      ? '\u2014'
      : d.q_toomre_min < 1.5
        ? 'GI Unstable'
        : d.q_toomre_min < 2.2
          ? 'Marginal GI'
          : 'Stable';
    const coLabelHtml = formatCoLineLabel(d.co_line_label);

    this.kpiStripEl.innerHTML = `
      <div class="pdisk-kpi">
        <span class="pdisk-kpi-label">H<sub>2</sub>O / CO Snowlines</span>
        <span class="pdisk-kpi-val mono">${h2o ? safeFixed(h2o.radius_au, 1) : '—'} / ${co ? safeFixed(co.radius_au, 0) : '—'} AU</span>
        <span class="pdisk-kpi-sub">${formatMathHtml('$T_{\\rm 1AU}$')} = ${safeFixed(d.t_1au_k, 0)} K</span>
      </div>
      <div class="pdisk-kpi">
        <span class="pdisk-kpi-label">${formatMathHtml('Kanagawa+15 $\\Sigma_{\\rm gap}/\\Sigma_0$')}</span>
        <span class="pdisk-kpi-val mono">${g0 ? safeFixed(g0.gap_depth_ratio, 3) : '—'}</span>
        <span class="pdisk-kpi-sub">${g0 ? formatMathHtml(`$K$ = ${safeFixed(g0.kanagawa_k, 0)}, $r_p$ = ${safeFixed(g0.radius_au, 0)} AU`) : '—'}</span>
      </div>
      <div class="pdisk-kpi">
        <span class="pdisk-kpi-label">${formatMathHtml('Pinte+18 CO Kink $\\delta v_{\\rm kink}$')}</span>
        <span class="pdisk-kpi-val mono">${safeFixed(d.max_kink_dv_kms, 3)} km/s</span>
        <span class="pdisk-kpi-sub">${coLabelHtml}</span>
      </div>
      <div class="pdisk-kpi">
        <span class="pdisk-kpi-label">${formatMathHtml('Toomre Stability $Q_{\\rm min}$')}</span>
        <span class="pdisk-kpi-val mono">${safeFixed(d.q_toomre_min, 2)}</span>
        <span class="pdisk-kpi-sub">${qStatus} at ${safeFixed(d.q_toomre_min_r_au, 0)} AU</span>
      </div>
      <div class="pdisk-kpi">
        <span class="pdisk-kpi-label">${formatMathHtml('ALMA Continuum Flux $F_\\nu$')}</span>
        <span class="pdisk-kpi-val mono">${safeFixed(d.total_flux_mjy, 0)} mJy</span>
        <span class="pdisk-kpi-sub">Peak ${safeFixed(d.peak_intensity_mjy_beam, 1)} mJy/bm, ${safeFixed(d.peak_tb_k, 0)} K</span>
      </div>
      <div class="pdisk-kpi">
        <span class="pdisk-kpi-label">${formatMathHtml('Ring Trap $\\mathrm{St}(1\\,\\mathrm{mm})$')}</span>
        <span class="pdisk-kpi-val mono">${g0 ? safeExp(g0.st_1mm_at_ring, 1) : '—'}</span>
        <span class="pdisk-kpi-sub">Beam ${safeFixed(d.beam_fwhm_arcsec, 3)}" (${safeFixed(d.beam_fwhm_au, 1)} AU)</span>
      </div>
    `;

    const contBadge = this.el?.querySelector('[data-slot="cont-badge"]');
    if (contBadge) {
      contBadge.textContent = `${safeFixed(d.wavelength_mm, 2)} mm, FWHM ${safeFixed(d.beam_fwhm_arcsec, 3)}" (${safeFixed(d.beam_fwhm_au, 1)} AU)`;
    }
    const mom1Badge = this.el?.querySelector('[data-slot="mom1-badge"]');
    if (mom1Badge) {
      mom1Badge.innerHTML = `${coLabelHtml}, ±${safeFixed(d.v_los_max_kms, 1)} km/s`;
    }
    const toomreBadge = this.el?.querySelector('[data-slot="toomre-badge"]');
    if (toomreBadge) {
      toomreBadge.innerHTML = `<i>Q</i><sub>min</sub> = ${safeFixed(d.q_toomre_min, 2)} at ${safeFixed(d.q_toomre_min_r_au, 0)} AU`;
    }
    const kinkCutBadge = this.el?.querySelector('[data-slot="kink-cut-badge"]');
    if (kinkCutBadge && g0) {
      kinkCutBadge.innerHTML = `<i>r</i><sub>p</sub> = ${safeFixed(g0.radius_au, 0)} AU, δ<i>v</i> = ${safeFixed(g0.pinte_kink_dv_kms, 3)} km/s`;
    }
  }

  private renderGapTable(d: ProtoDiskResult): void {
    if (!this.gapTableBodyEl) return;
    const gaps = Array.isArray(d.planet_gaps) ? d.planet_gaps : [];
    if (gaps.length === 0) {
      this.gapTableBodyEl.innerHTML = '<tr><td colspan="9">No planet gaps available.</td></tr>';
      return;
    }
    this.gapTableBodyEl.innerHTML = gaps
      .map(
        (g, idx) => `
      <tr class="${idx === 0 ? 'pdisk-row-highlight' : ''}">
        <td><strong>${escapeHtml(g.label ?? '')}</strong></td>
        <td class="mono">${safeFixed(g.radius_au, 1)} AU (${safeFixed(g.radius_arcsec, 2)}")</td>
        <td class="mono">${safeFixed(g.mass_mjup, 2)}</td>
        <td class="mono">${safeFixed(g.h_over_r, 4)}</td>
        <td class="mono">${safeFixed(g.kanagawa_k, 1)}</td>
        <td class="mono">${safeFixed(g.gap_depth_ratio, 3)}</td>
        <td class="mono">${safeFixed(g.outer_ring_au, 1)} AU</td>
        <td class="mono">${safeExp(g.st_1mm_at_ring, 2)}</td>
        <td class="mono">${safeFixed(g.pinte_kink_dv_kms, 3)} km/s</td>
      </tr>`,
      )
      .join('');
  }

  private renderSnowlineTable(d: ProtoDiskResult): void {
    if (!this.snowTableBodyEl) return;
    const snowlines = Array.isArray(d.snowlines) ? d.snowlines : [];
    if (snowlines.length === 0) {
      this.snowTableBodyEl.innerHTML = '<tr><td colspan="7">No snowline data available.</td></tr>';
      return;
    }
    const fmtFormula = (f: string) =>
      escapeHtml(f ?? '').replace(/(\d+)/g, '<sub>$1</sub>');
    this.snowTableBodyEl.innerHTML = snowlines
      .map(
        (s) => `
      <tr>
        <td><strong>${escapeHtml(s.species ?? '')} (${fmtFormula(s.formula)})</strong></td>
        <td class="mono">${safeFixed(s.t_cond_k, 0)} K</td>
        <td class="mono">${safeFixed(s.radius_au, 2)} AU</td>
        <td class="mono">${safeFixed(s.radius_arcsec, 3)}"</td>
        <td class="mono">${safeFixed(s.co_gas_inside, 2)} → ${safeFixed(s.co_gas_outside, 2)}</td>
        <td class="mono">${safeFixed(s.co_solid_outside, 2)}</td>
        <td>${escapeHtml(s.role ?? '')}</td>
      </tr>`,
      )
      .join('');
  }

  private renderBenchmarksTable(): void {
    if (!this.benchTableBodyEl) return;
    const rows = Array.isArray(this.benchmarks?.benchmarks) ? this.benchmarks.benchmarks : [];
    if (rows.length === 0) {
      if (this.benchmarks || this.benchmarksUnavailable) {
        this.benchTableBodyEl.innerHTML = '<tr><td colspan="11">Benchmarks unavailable.</td></tr>';
      }
      return;
    }
    this.benchTableBodyEl.innerHTML = rows
      .map((b) => {
        const pid = typeof b.preset_id === 'string' && hasOwnPreset(b.preset_id) ? b.preset_id : null;
        const isCurrent = pid === this.preset;
        const clickable = pid !== null;
        return `
        <tr class="${isCurrent ? 'pdisk-row-highlight' : ''} ${clickable ? 'pdisk-bench-click' : ''}" ${
          pid ? `data-load-preset="${escapeHtml(pid)}" data-cursor="pointer" tabindex="0" role="button" aria-pressed="${isCurrent}"` : ''
        }>
          <td><strong>${escapeHtml(b.disk_name ?? '')}</strong></td>
          <td>${escapeHtml(b.survey ?? '')}</td>
          <td class="mono">${safeFixed(b.m_star_msun, 2)}</td>
          <td class="mono">${safeFixed(b.l_star_lsun, 2)}</td>
          <td class="mono">${safeFixed(b.distance_pc, 1)}</td>
          <td class="mono">${safeFixed(b.inclination_deg, 1)}°</td>
          <td class="mono">${safeFixed(b.primary_gap_au, 1)}</td>
          <td class="mono">${safeFixed(b.inferred_mp_mjup, 2)}</td>
          <td class="mono">${safeFixed(b.r_co_snowline_au, 0)}</td>
          <td class="mono">${safeFixed(b.f_1p3mm_mjy, 0)}</td>
          <td>${escapeHtml(b.citation ?? '')}</td>
        </tr>`;
      })
      .join('');
  }

  private redrawActiveTab(): void {
    if (!this.data) return;
    if (this.activeTab === 'continuum') {
      this.drawAlmaContinuumMap(this.data);
      this.drawRadialSigmaPlot(this.data);
    } else if (this.activeTab === 'kinematics') {
      this.drawCoMoment1Map(this.data);
      this.drawCoRightMap(this.data);
      this.drawKinkAzimuthCut(this.data);
    } else if (this.activeTab === 'snowlines') {
      this.drawSnowlinesAndCoPlot(this.data);
      this.drawToomreAndFlaringPlot(this.data);
    } else if (this.activeTab === 'drift') {
      this.drawStokesPlot(this.data);
      this.drawRadialDriftPlot(this.data);
    }
  }

  /** Helper to render a 2D astronomical square map with axes, colorbar, beam ellipse, and planet markers. */
  private drawSkyMap(
    canvas: HTMLCanvasElement | null | undefined,
    d: ProtoDiskResult,
    grid: number[],
    mode: 'continuum' | 'moment1' | 'channel' | 'residual',
    cbarLabel: string,
  ): void {
    if (!canvas) return;
    const s = setupHiDpiCanvas(canvas);
    if (!s) return;
    const { ctx, w, h } = s;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    if (
      !Array.isArray(grid) ||
      !Number.isInteger(d.grid_size) ||
      d.grid_size < 1 ||
      d.grid_size > MAX_GRID_SIZE ||
      !Number.isFinite(d.fov_radius_au) ||
      d.fov_radius_au <= 0
    ) {
      return;
    }

    const padL = 52;
    const padR = 64;
    const padT = 16;
    const padB = 38;
    const availW = Math.max(120, w - padL - padR);
    const availH = Math.max(120, h - padT - padB);
    const boxSize = Math.min(availW, availH);
    const x0 = padL + Math.floor((availW - boxSize) * 0.5);
    const y0 = padT + Math.floor((availH - boxSize) * 0.5);

    const n = d.grid_size;
    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(n, n);

    let vmax = 1e-6;
    if (mode === 'continuum') {
      vmax = finiteMax(grid, 1e-6);
    } else if (mode === 'moment1') {
      vmax = Number.isFinite(d.v_los_max_kms) ? Math.max(0.5, d.v_los_max_kms) : 1.0;
    } else if (mode === 'residual') {
      let bestAbs = 0.05;
      for (let i = 0; i < grid.length; i++) {
        const v = grid[i];
        if (Number.isFinite(v) && Math.abs(v) > bestAbs) bestAbs = Math.abs(v);
      }
      vmax = bestAbs;
    } else {
      vmax = 1.0;
    }

    for (let i = 0; i < n * n; i++) {
      const raw = grid[i];
      const val = Number.isFinite(raw) ? raw : 0;
      let rgb: [number, number, number];
      if (mode === 'continuum') {
        // High-dynamic-range DSHARP asinh stretch so both inner core & outer dust rings pop vividly
        const norm = Math.asinh(22.0 * (val / vmax)) / Math.asinh(22.0);
        rgb = almaInfernoRgb(norm);
      } else if (mode === 'moment1' || mode === 'residual') {
        if (Math.abs(val) < 1e-4) {
          rgb = [10, 12, 18];
        } else {
          rgb = velocityDivergingRgb(val / vmax);
        }
      } else {
        rgb = channelGlowRgb(Math.pow(Math.max(0, val), 0.72));
      }
      img.data[i * 4] = rgb[0];
      img.data[i * 4 + 1] = rgb[1];
      img.data[i * 4 + 2] = rgb[2];
      img.data[i * 4 + 3] = 255;
    }
    octx.putImageData(img, 0, 0);

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, x0, y0, boxSize, boxSize);

    // Clip overlays inside the sky box
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, boxSize, boxSize);
    ctx.clip();

    const fovAu = d.fov_radius_au;
    const paDeg = Number.isFinite(d.pa_deg) ? d.pa_deg : 0;
    const incDeg = Number.isFinite(d.inclination_deg) ? d.inclination_deg : 0;
    const paRad = (paDeg * Math.PI) / 180;
    const cosPa = Math.cos(paRad);
    const sinPa = Math.sin(paRad);
    const cosI = Math.max(0.2, Math.cos((incDeg * Math.PI) / 180));

    const diskToPixel = (rAu: number, phiRad: number): [number, number] => {
      const u = rAu * Math.cos(phiRad);
      const vSky = rAu * Math.sin(phiRad) * cosI;
      const xEast = u * sinPa - vSky * cosPa;
      const yNorth = u * cosPa + vSky * sinPa;
      const px = x0 + (0.5 + xEast / (2 * fovAu)) * boxSize;
      const py = y0 + (0.5 - yNorth / (2 * fovAu)) * boxSize;
      return [px, py];
    };

    const snowlines = Array.isArray(d.snowlines) ? d.snowlines : [];
    const gaps = Array.isArray(d.planet_gaps) ? d.planet_gaps : [];

    // Optional snowline ellipses on continuum map
    if (mode === 'continuum' && this.showSnowlines) {
      const snowStyles: Record<string, string> = {
        H2O: 'rgba(56, 189, 248, 0.85)',
        CO2: 'rgba(167, 139, 250, 0.75)',
        CO: 'rgba(74, 222, 128, 0.80)',
      };
      for (const sn of snowlines) {
        if (!sn || !Number.isFinite(sn.radius_au)) continue;
        const col = snowStyles[sn.formula];
        if (!col || sn.radius_au > fovAu * 0.96 || sn.radius_au < fovAu * 0.03) continue;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        for (let k = 0; k <= 72; k++) {
          const phi = (k / 72) * Math.PI * 2;
          const [px, py] = diskToPixel(sn.radius_au, phi);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        const [lx, ly] = diskToPixel(sn.radius_au, Math.PI * 0.18);
        drawMathText(ctx, sn.formula.replace('2', '_{2}'), lx + 4, ly - 3, {
          color: col,
          size: 9.5,
          weight: '600',
          family: UI_SANS,
        });
      }
    }

    // Planet markers (especially highlighting the Pinte+18 kink location!)
    if (this.showPlanetMarkers) {
      gaps.forEach((g, idx) => {
        if (!g || !Number.isFinite(g.radius_au) || !Number.isFinite(g.azimuth_deg)) return;
        const [px, py] = diskToPixel(g.radius_au, (g.azimuth_deg * Math.PI) / 180);
        const col = idx === 0 ? '#fde047' : '#38bdf8';
        ctx.strokeStyle = col;
        ctx.lineWidth = idx === 0 ? 1.8 : 1.3;
        ctx.beginPath();
        ctx.arc(px, py, idx === 0 ? 6.5 : 4.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(px - 3, py);
        ctx.lineTo(px + 3, py);
        ctx.moveTo(px, py - 3);
        ctx.lineTo(px, py + 3);
        ctx.stroke();

        if (idx === 0) {
          const tag =
            mode === 'continuum'
              ? `M_{p}=${safeFixed(g.mass_mjup, 1)} M_{Jup}`
              : `Kink δv=${safeFixed(g.pinte_kink_dv_kms, 2)} km s^{-1}`;
          const flipLeft = px > x0 + boxSize * 0.54;
          const tx = flipLeft ? px - 9 : px + 9;
          const ty = py - 6;
          if (mode === 'moment1' || mode === 'residual') {
            ctx.fillStyle = 'rgba(9, 11, 16, 0.78)';
            const pillW = 104;
            const pillX = flipLeft ? tx - pillW - 4 : tx - 4;
            ctx.fillRect(pillX, ty - 11, pillW + 8, 15);
          }
          drawMathText(ctx, tag, tx, ty, {
            align: flipLeft ? 'right' : 'left',
            color: '#fef08a',
            size: 10,
            weight: '600',
            family: UI_SANS,
          });
        }
      });

      // Synthesized ALMA Beam ellipse (lower-left)
      const safeBeamAu = Number.isFinite(d.beam_fwhm_au) && d.beam_fwhm_au > 0 ? d.beam_fwhm_au : 0;
      const beamPx = Math.max(4, (safeBeamAu / (2 * fovAu)) * boxSize);
      const bx = x0 + 18 + beamPx * 0.5;
      const by = y0 + boxSize - 18 - beamPx * 0.5;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.beginPath();
      ctx.ellipse(bx, by, beamPx * 0.55, beamPx * 0.45, -0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#090b10';
      ctx.lineWidth = 1;
      ctx.stroke();
      drawMathText(ctx, `Beam ${safeFixed(d.beam_fwhm_arcsec, 3)}"`, bx + beamPx * 0.65 + 4, by + 3, {
        color: '#f8fafc',
        size: 9.5,
        weight: '500',
        family: UI_SANS,
      });

      // Physical AU scalebar (lower-right)
      const barAu = fovAu > 180 ? 100 : fovAu > 90 ? 50 : 25;
      const barPx = (barAu / (2 * fovAu)) * boxSize;
      const sx2 = x0 + boxSize - 14;
      const sx1 = sx2 - barPx;
      const sy = y0 + boxSize - 14;
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(sx1, sy);
      ctx.lineTo(sx2, sy);
      ctx.stroke();
      drawMathText(ctx, `${barAu} AU`, (sx1 + sx2) * 0.5, sy - 6, {
        align: 'center',
        color: '#f8fafc',
        size: 10,
        weight: '600',
        family: UI_SANS,
      });
    }

    ctx.restore();

    // Frame border & RA/Dec offset ticks (arcsec)
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, boxSize, boxSize);

    const fovArc = Number.isFinite(d.fov_radius_arcsec) ? d.fov_radius_arcsec : 0;
    const ticks = [-0.66, 0, 0.66];
    for (const frac of ticks) {
      const tx = x0 + (0.5 + frac * 0.5) * boxSize;
      const ty = y0 + (0.5 - frac * 0.5) * boxSize;
      const arcVal = frac * fovArc;
      const lblX = (-arcVal).toFixed(1) + '"';
      const lblY = arcVal.toFixed(1) + '"';
      drawMathText(ctx, lblX, tx, y0 + boxSize + 13, {
        align: 'center',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
      drawMathText(ctx, lblY, x0 - 6, ty + 3, {
        align: 'right',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }

    drawMathText(ctx, 'ΔRA [arcsec]', x0 + boxSize * 0.5, y0 + boxSize + 28, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });

    ctx.save();
    ctx.translate(x0 - 38, y0 + boxSize * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'ΔDec [arcsec]', 0, 0, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();

    // Vertical colorbar on right
    const cbX = x0 + boxSize + 10;
    const cbW = 10;
    for (let py = 0; py < boxSize; py++) {
      const frac = 1 - py / Math.max(1, boxSize - 1);
      let rgb: [number, number, number];
      if (mode === 'continuum') rgb = almaInfernoRgb(frac);
      else if (mode === 'channel') rgb = channelGlowRgb(frac);
      else rgb = velocityDivergingRgb(frac * 2 - 1);
      ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
      ctx.fillRect(cbX, y0 + py, cbW, 1.5);
    }
    ctx.strokeStyle = th.border;
    ctx.strokeRect(cbX, y0, cbW, boxSize);

    const topLbl =
      mode === 'continuum'
        ? vmax.toFixed(1)
        : mode === 'channel'
          ? '1.0'
          : `+${vmax.toFixed(1)}`;
    const botLbl =
      mode === 'continuum' || mode === 'channel' ? '0.0' : `-${vmax.toFixed(1)}`;
    drawMathText(ctx, topLbl, cbX + cbW + 4, y0 + 8, {
      color: th.textMuted,
      size: 9,
      family: UI_SANS,
    });
    drawMathText(ctx, botLbl, cbX + cbW + 4, y0 + boxSize - 1, {
      color: th.textMuted,
      size: 9,
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(cbX + cbW + 34, y0 + boxSize * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, cbarLabel, 0, 0, {
      align: 'center',
      color: th.textSec,
      size: 9.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();
  }

  private drawAlmaContinuumMap(d: ProtoDiskResult): void {
    this.drawSkyMap(
      this.contCanvas,
      d,
      d.continuum_map_mjy_beam,
      'continuum',
      'I_{ν} [mJy beam^{-1}]',
    );
  }

  private drawCoMoment1Map(d: ProtoDiskResult): void {
    this.drawSkyMap(this.coMom1Canvas, d, d.co_moment1_kms, 'moment1', 'v_los [km s^{-1}]');
  }

  private drawCoRightMap(d: ProtoDiskResult): void {
    const titleEl = this.el?.querySelector('[data-slot="co-right-title"]');
    const badgeEl = this.el?.querySelector('[data-slot="co-right-badge"]');
    if (this.kinRightMode === 'residual') {
      if (titleEl) {
        titleEl.innerHTML = formatMathHtml('Pinte+18 Residual Velocity Kink Map $\\Delta v = v_{\\rm los} - v_{\\rm Kep}$');
      }
      if (badgeEl) badgeEl.innerHTML = `δ<i>v</i><sub>max</sub> = ${safeFixed(d.max_kink_dv_kms, 3)} km/s`;
      this.drawSkyMap(
        this.coRightCanvas,
        d,
        d.co_kink_residual_kms,
        'residual',
        'Δv_{kink} [km s^{-1}]',
      );
    } else {
      if (titleEl) {
        titleEl.innerHTML = formatMathHtml('$^{12}\\mathrm{CO}$ Iso-Velocity Channel & Pinte+18 Velocity Kink');
      }
      if (badgeEl) {
        const vchText = Number.isFinite(d.channel_vel_kms)
          ? `${d.channel_vel_kms >= 0 ? '+' : ''}${d.channel_vel_kms.toFixed(2)}`
          : '\u2014';
        badgeEl.innerHTML = `<i>v</i><sub>ch</sub> = ${vchText} km/s`;
      }
      this.drawSkyMap(this.coRightCanvas, d, d.co_channel_map, 'channel', 'Normalized I_{CO}');
    }
  }

  /** Tab 1 Right: Radial Surface Density Sigma_g, Trapped Dust Sigma_d*100, and ALMA Intensity. */
  private drawRadialSigmaPlot(d: ProtoDiskResult): void {
    if (!this.radialSigmaCanvas) return;
    const s = setupHiDpiCanvas(this.radialSigmaCanvas);
    if (!s) return;
    const { ctx, w, h } = s;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 54;
    const padT = 26;
    const padB = 38;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const xMin = Math.log10(0.5);
    const xMax = Math.log10(300);
    const yMin = -2.5;
    const yMax = 3.6;

    const toX = (r: number) => padL + ((Math.log10(Math.max(0.5, r)) - xMin) / (xMax - xMin)) * pw;
    const toY = (logS: number) => padT + (1 - (logS - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rTick of [1, 3, 10, 30, 100, 300]) {
      const gx = toX(rTick);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      drawMathText(ctx, `${rTick}`, gx, padT + ph + 14, {
        align: 'center',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }
    for (const ly of [-2, -1, 0, 1, 2, 3]) {
      const gy = toY(ly);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `10^{${ly}}`, padL - 7, gy + 3, {
        align: 'right',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }

    // Shaded planet gap bands
    const gaps = Array.isArray(d.planet_gaps) ? d.planet_gaps : [];
    for (const g of gaps) {
      if (!g || !Number.isFinite(g.radius_au) || !Number.isFinite(g.gap_width_au)) continue;
      const gx1 = toX(Math.max(0.5, g.radius_au - 0.5 * g.gap_width_au));
      const gx2 = toX(Math.min(300, g.radius_au + 0.5 * g.gap_width_au));
      ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.08)' : 'rgba(251, 113, 133, 0.11)';
      ctx.fillRect(gx1, padT, Math.max(2, gx2 - gx1), ph);
    }

    const profile = Array.isArray(d.radial_profile) ? d.radial_profile : [];
    const pts = profile.filter((p) => p && Number.isFinite(p.r_au) && p.r_au >= 0.5);
    const drawCurve = (
      fn: (p: DiskRadialPoint) => number,
      color: string,
      width: number,
      dash: number[] = [],
    ) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        const raw = fn(p);
        if (!Number.isFinite(raw)) {
          started = false;
          continue;
        }
        const yv = Math.log10(Math.max(1e-6, raw));
        const px = toX(p.r_au);
        const py = Math.max(padT, Math.min(padT + ph, toY(yv)));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    // Unperturbed Sigma_0 (dashed), Gap-carved Sigma_g, Trapped Dust Sigma_d * 100
    drawCurve((p) => p.sigma_g0_cgs, th.slate, 1.3, [4, 4]);
    drawCurve((p) => p.sigma_g_cgs, th.cyan, 2.2);
    drawCurve((p) => p.sigma_dust_cgs * 100, th.accent, 2.2);

    // Secondary axis: ALMA Intensity I_nu(r) normalized to panel height
    let maxI = 1e-3;
    for (const p of pts) {
      if (Number.isFinite(p.intensity_mjy_beam) && p.intensity_mjy_beam > maxI) {
        maxI = p.intensity_mjy_beam;
      }
    }
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    let iStarted = false;
    pts.forEach((p) => {
      if (!Number.isFinite(p.intensity_mjy_beam)) {
        iStarted = false;
        return;
      }
      const px = toX(p.r_au);
      const py = padT + ph - (p.intensity_mjy_beam / maxI) * (ph * 0.78);
      if (!iStarted) {
        ctx.moveTo(px, py);
        iStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    // Right axis ticks for I_nu
    for (const f of [0, 0.5, 1.0]) {
      const py = padT + ph - f * (ph * 0.78);
      drawMathText(ctx, (f * maxI).toFixed(1), padL + pw + 6, py + 3, {
        color: th.rose,
        size: 9,
        family: UI_SANS,
      });
    }

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    // Axis labels
    drawMathText(ctx, 'Radius r [AU]', padL + pw * 0.5, h - 8, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Σ_{gas}, 100×Σ_{dust} [g cm^{-2}]', 0, 0, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();
    ctx.save();
    ctx.translate(w - 11, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'I_{ν} [mJy beam^{-1}]', 0, 0, {
      align: 'center',
      color: th.rose,
      size: 10,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();

    // Legend strip along top
    const legends: Array<[string, string]> = [
      ['Σ_{0}(r)', th.slate],
      ['Σ_{gas}(r)', th.cyan],
      ['100×Σ_{dust}(r) Traps', th.accent],
      ['ALMA I_{ν}(r)', th.rose],
    ];
    let lx = padL + 4;
    for (const [lbl, col] of legends) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, 9, 10, 3);
      const adv = drawMathText(ctx, lbl, lx + 14, 14, {
        color: th.textSec,
        size: 9.5,
        family: UI_SANS,
      });
      lx += adv + 24;
    }
  }

  /** Tab 2 Bottom: 1D Azimuthal Velocity Cut showing Pinte+18 localized velocity kink. */
  private drawKinkAzimuthCut(d: ProtoDiskResult): void {
    if (!this.kinkCutCanvas) return;
    const s = setupHiDpiCanvas(this.kinkCutCanvas);
    if (!s) return;
    const { ctx, w, h } = s;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const rawPts = Array.isArray(d.kink_azimuth_profile) ? d.kink_azimuth_profile : [];
    const pts = rawPts.filter(
      (p) =>
        p &&
        Number.isFinite(p.azimuth_deg) &&
        Number.isFinite(p.v_kep_los_kms) &&
        Number.isFinite(p.v_total_los_kms),
    );
    if (pts.length < 2) return;

    const padL = 58;
    const padR = 54;
    const padT = 22;
    const padB = 34;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    let bestV = 0.5;
    for (const p of pts) {
      bestV = Math.max(bestV, Math.abs(p.v_kep_los_kms), Math.abs(p.v_total_los_kms));
    }
    const vMax = bestV * 1.15;

    const toX = (az: number) => padL + ((az + 180) / 360) * pw;
    const toY = (v: number) => padT + (0.5 - v / (2 * vMax)) * ph;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const az of [-180, -90, 0, 90, 180]) {
      const gx = toX(az);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      drawMathText(ctx, `${az}°`, gx, padT + ph + 13, {
        align: 'center',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }
    for (const f of [-1, -0.5, 0, 0.5, 1]) {
      const v = f * vMax;
      const gy = toY(v);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `${v >= 0 ? '+' : ''}${v.toFixed(1)}`, padL - 7, gy + 3, {
        align: 'right',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }

    // Highlight kink residual fill between perturbed & Keplerian curves
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.16)' : 'rgba(251, 113, 133, 0.25)';
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = toX(p.azimuth_deg);
      const py = toY(p.v_total_los_kms);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    for (let i = pts.length - 1; i >= 0; i--) {
      ctx.lineTo(toX(pts[i].azimuth_deg), toY(pts[i].v_kep_los_kms));
    }
    ctx.closePath();
    ctx.fill();

    // Unperturbed Keplerian dashed
    ctx.strokeStyle = th.slate;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = toX(p.azimuth_deg);
      const py = toY(p.v_kep_los_kms);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Total perturbed v_los
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = toX(p.azimuth_deg);
      const py = toY(p.v_total_los_kms);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Planet azimuth vertical indicator
    const g0 = Array.isArray(d.planet_gaps) ? d.planet_gaps[0] : undefined;
    if (g0 && Number.isFinite(g0.azimuth_deg)) {
      const px = toX(g0.azimuth_deg);
      ctx.strokeStyle = th.accent;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      drawMathText(
        ctx,
        `Planet φ_{p}=${safeFixed(g0.azimuth_deg, 0)}° (δv=${safeFixed(g0.pinte_kink_dv_kms, 3)} km s^{-1})`,
        Math.min(padL + pw - 190, Math.max(padL + 6, px + 6)),
        padT + 14,
        { color: th.accent, size: 10, weight: '600', family: UI_SANS },
      );
    }

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Disk Azimuth φ [deg]', padL + pw * 0.5, h - 7, {
      align: 'center',
      color: th.textSec,
      size: 10,
      weight: '600',
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'v_los [km s^{-1}]', 0, 0, {
      align: 'center',
      color: th.textSec,
      size: 10,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();
  }

  /** Tab 3 Left: Midplane Temperature T_mid(r) + 4 Snowlines + Oberg+11 Gas/Ice C/O Ratio. */
  private drawSnowlinesAndCoPlot(d: ProtoDiskResult): void {
    if (!this.snowCanvas) return;
    const s = setupHiDpiCanvas(this.snowCanvas);
    if (!s) return;
    const { ctx, w, h } = s;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 54;
    const padR = 52;
    const padT = 26;
    const padB = 38;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const xMin = Math.log10(0.1);
    const xMax = Math.log10(300);
    const tLogMin = Math.log10(6);
    const tLogMax = Math.log10(1200);
    const coMin = 0.0;
    const coMax = 1.3;

    const toX = (r: number) => padL + ((Math.log10(Math.max(0.1, r)) - xMin) / (xMax - xMin)) * pw;
    const toYt = (tK: number) =>
      padT + (1 - (Math.log10(Math.max(6, tK)) - tLogMin) / (tLogMax - tLogMin)) * ph;
    const toYco = (co: number) => padT + (1 - (co - coMin) / (coMax - coMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rTick of [0.1, 1, 10, 100, 300]) {
      const gx = toX(rTick);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      drawMathText(ctx, `${rTick}`, gx, padT + ph + 14, {
        align: 'center',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }
    for (const tTick of [10, 20, 70, 150, 500]) {
      const gy = toYt(tTick);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `${tTick}`, padL - 7, gy + 3, {
        align: 'right',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }

    // Vertical snowline markers
    const snowCols = [th.cyan, th.violet, th.emerald, th.orange];
    const snowlines = Array.isArray(d.snowlines) ? d.snowlines : [];
    const profile = Array.isArray(d.radial_profile) ? d.radial_profile : [];
    snowlines.forEach((sn, idx) => {
      if (!sn || !Number.isFinite(sn.radius_au) || sn.radius_au < 0.1 || sn.radius_au > 300) return;
      const sx = toX(sn.radius_au);
      const col = snowCols[idx % snowCols.length];
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(sx, padT);
      ctx.lineTo(sx, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      const yLabel = padT + 12 + (idx % 2) * 14;
      const flipLeft = sx > padL + pw - 74;
      drawMathText(
        ctx,
        `${(sn.formula ?? '').replace('2', '_{2}')} ${safeFixed(sn.radius_au, 1)} AU`,
        flipLeft ? sx - 4 : sx + 3,
        yLabel,
        {
          align: flipLeft ? 'right' : 'left',
          color: col,
          size: 9.2,
          weight: '600',
          family: UI_SANS,
        },
      );
    });

    // T_mid(r) curve (left Y)
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let tStarted = false;
    profile.forEach((p) => {
      if (!p || !Number.isFinite(p.r_au) || !Number.isFinite(p.t_mid_k)) {
        tStarted = false;
        return;
      }
      const px = toX(p.r_au);
      const py = Math.max(padT, Math.min(padT + ph, toYt(p.t_mid_k)));
      if (!tStarted) {
        ctx.moveTo(px, py);
        tStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    // Oberg+11 Gas C/O & Solid Ice C/O (right Y)
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let gasStarted = false;
    profile.forEach((p) => {
      if (!p || !Number.isFinite(p.r_au) || !Number.isFinite(p.co_gas)) {
        gasStarted = false;
        return;
      }
      const px = toX(p.r_au);
      const py = Math.max(padT, Math.min(padT + ph, toYco(p.co_gas)));
      if (!gasStarted) {
        ctx.moveTo(px, py);
        gasStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 1.9;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    let solidStarted = false;
    profile.forEach((p) => {
      if (!p || !Number.isFinite(p.r_au) || !Number.isFinite(p.co_solid)) {
        solidStarted = false;
        return;
      }
      const px = toX(p.r_au);
      const py = Math.max(padT, Math.min(padT + ph, toYco(p.co_solid)));
      if (!solidStarted) {
        ctx.moveTo(px, py);
        solidStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Right Y ticks (C/O)
    for (const coTick of [0.2, 0.6, 1.0, 1.2]) {
      const gy = toYco(coTick);
      drawMathText(ctx, coTick.toFixed(1), padL + pw + 6, gy + 3, {
        color: th.accent,
        size: 9.5,
        family: UI_SANS,
      });
    }

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Radius r [AU]', padL + pw * 0.5, h - 8, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(14, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'T_{mid}(r) [K]', 0, 0, {
      align: 'center',
      color: th.rose,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();
    ctx.save();
    ctx.translate(w - 11, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Öberg+11 C/O Ratio', 0, 0, {
      align: 'center',
      color: th.accent,
      size: 10,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();

    // Legend
    const leg: Array<[string, string]> = [
      ['T_{mid}(r)', th.rose],
      ['Gas C/O', th.accent],
      ['Solid Ice C/O', th.cyan],
    ];
    let lx = padL + 4;
    for (const [lbl, col] of leg) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, 9, 10, 3);
      const adv = drawMathText(ctx, lbl, lx + 14, 14, { color: th.textSec, size: 9.5, family: UI_SANS });
      lx += adv + 24;
    }
  }

  /** Tab 3 Right: Toomre Stability Q(r) & Flared Scale-Height Aspect Ratio H(r)/r. */
  private drawToomreAndFlaringPlot(d: ProtoDiskResult): void {
    if (!this.toomreCanvas) return;
    const s = setupHiDpiCanvas(this.toomreCanvas);
    if (!s) return;
    const { ctx, w, h } = s;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 54;
    const padR = 52;
    const padT = 26;
    const padB = 38;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const xMin = Math.log10(0.1);
    const xMax = Math.log10(300);
    const qLogMin = -0.3;
    const qLogMax = 3.2;
    const hrMin = 0.0;
    const hrMax = 0.22;

    const toX = (r: number) => padL + ((Math.log10(Math.max(0.1, r)) - xMin) / (xMax - xMin)) * pw;
    const toYq = (q: number) =>
      padT + (1 - (Math.log10(Math.max(0.5, q)) - qLogMin) / (qLogMax - qLogMin)) * ph;
    const toYhr = (hr: number) => padT + (1 - (hr - hrMin) / (hrMax - hrMin)) * ph;

    // Gravitational instability shaded band Q <= 1.7
    const yGi = toYq(1.7);
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.10)' : 'rgba(251, 113, 133, 0.15)';
    ctx.fillRect(padL, yGi, pw, padT + ph - yGi);
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yGi);
    ctx.lineTo(padL + pw, yGi);
    ctx.stroke();
    ctx.setLineDash([]);
    drawMathText(ctx, 'GI Spiral Regime (Q < 1.7)', padL + 8, Math.min(padT + ph - 6, yGi + 14), {
      color: th.rose,
      size: 9.5,
      weight: '600',
      family: UI_SANS,
    });

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rTick of [0.1, 1, 10, 100, 300]) {
      const gx = toX(rTick);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      drawMathText(ctx, `${rTick}`, gx, padT + ph + 14, {
        align: 'center',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }
    for (const qTick of [1, 10, 100, 1000]) {
      const gy = toYq(qTick);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `${qTick}`, padL - 7, gy + 3, {
        align: 'right',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }

    // Toomre Q(r) curve
    const profile = Array.isArray(d.radial_profile) ? d.radial_profile : [];
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let qStarted = false;
    profile.forEach((p) => {
      if (!p || !Number.isFinite(p.r_au) || !Number.isFinite(p.toomre_q)) {
        qStarted = false;
        return;
      }
      const px = toX(p.r_au);
      const py = Math.max(padT, Math.min(padT + ph, toYq(p.toomre_q)));
      if (!qStarted) {
        ctx.moveTo(px, py);
        qStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    // H(r)/r flared aspect ratio curve (right axis)
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    let hrStarted = false;
    profile.forEach((p) => {
      if (!p || !Number.isFinite(p.r_au) || !Number.isFinite(p.h_over_r)) {
        hrStarted = false;
        return;
      }
      const px = toX(p.r_au);
      const py = Math.max(padT, Math.min(padT + ph, toYhr(p.h_over_r)));
      if (!hrStarted) {
        ctx.moveTo(px, py);
        hrStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    for (const hrTick of [0.05, 0.10, 0.15, 0.20]) {
      const gy = toYhr(hrTick);
      drawMathText(ctx, hrTick.toFixed(2), padL + pw + 6, gy + 3, {
        color: th.accent,
        size: 9.5,
        family: UI_SANS,
      });
    }

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Radius r [AU]', padL + pw * 0.5, h - 8, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Toomre Q(r)', 0, 0, {
      align: 'center',
      color: th.emerald,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();
    ctx.save();
    ctx.translate(w - 11, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Aspect Ratio H(r)/r', 0, 0, {
      align: 'center',
      color: th.accent,
      size: 10,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();

    const leg: Array<[string, string]> = [
      ['Toomre Q(r)', th.emerald],
      ['Flaring H(r)/r', th.accent],
    ];
    let lx = padL + 4;
    for (const [lbl, col] of leg) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, 9, 10, 3);
      const adv = drawMathText(ctx, lbl, lx + 14, 14, { color: th.textSec, size: 9.5, family: UI_SANS });
      lx += adv + 26;
    }
  }

  /** Tab 4 Left: Multi-Grain Epstein Stokes Number St(a, r) across 0.1 mm, 1 mm, 1 cm. */
  private drawStokesPlot(d: ProtoDiskResult): void {
    if (!this.stokesCanvas) return;
    const s = setupHiDpiCanvas(this.stokesCanvas);
    if (!s) return;
    const { ctx, w, h } = s;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 20;
    const padT = 26;
    const padB = 38;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const xMin = Math.log10(0.5);
    const xMax = Math.log10(300);
    const yMin = -4.5;
    const yMax = 2.0;

    const toX = (r: number) => padL + ((Math.log10(Math.max(0.5, r)) - xMin) / (xMax - xMin)) * pw;
    const toY = (st: number) =>
      padT + (1 - (Math.log10(Math.max(1e-5, st)) - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rTick of [1, 3, 10, 30, 100, 300]) {
      const gx = toX(rTick);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      drawMathText(ctx, `${rTick}`, gx, padT + ph + 14, {
        align: 'center',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }
    for (const ly of [-4, -3, -2, -1, 0, 1, 2]) {
      const gy = toY(Math.pow(10, ly));
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `10^{${ly}}`, padL - 7, gy + 3, {
        align: 'right',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }

    // St = 1 radial drift barrier
    const ySt1 = toY(1.0);
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, ySt1);
    ctx.lineTo(padL + pw, ySt1);
    ctx.stroke();
    ctx.setLineDash([]);
    drawMathText(ctx, 'St = 1 (Peak Radial Drift Barrier)', padL + 8, ySt1 - 6, {
      color: th.rose,
      size: 9.5,
      weight: '600',
      family: UI_SANS,
    });

    const profile = Array.isArray(d.radial_profile) ? d.radial_profile : [];
    const pts = profile.filter((p) => p && Number.isFinite(p.r_au) && p.r_au >= 0.5);
    const drawSt = (fn: (p: DiskRadialPoint) => number, col: string) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      let started = false;
      pts.forEach((p) => {
        const val = fn(p);
        if (!Number.isFinite(val)) {
          started = false;
          return;
        }
        const px = toX(p.r_au);
        const py = Math.max(padT, Math.min(padT + ph, toY(val)));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      });
      ctx.stroke();
    };

    drawSt((p) => p.st_0p1mm, th.cyan);
    drawSt((p) => p.st_1mm, th.accent);
    drawSt((p) => p.st_1cm, th.rose);

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Radius r [AU]', padL + pw * 0.5, h - 8, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(14, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Stokes Number St(a, r)', 0, 0, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();

    const leg: Array<[string, string]> = [
      ['a = 0.1 mm', th.cyan],
      ['a = 1 mm', th.accent],
      ['a = 1 cm', th.rose],
    ];
    let lx = padL + 4;
    for (const [lbl, col] of leg) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, 9, 10, 3);
      const adv = drawMathText(ctx, lbl, lx + 14, 14, { color: th.textSec, size: 9.5, family: UI_SANS });
      lx += adv + 24;
    }
  }

  /** Tab 4 Right: Weidenschilling Radial Drift Velocity v_r(a, r) highlighting pressure-bump traps. */
  private drawRadialDriftPlot(d: ProtoDiskResult): void {
    if (!this.driftCanvas) return;
    const s = setupHiDpiCanvas(this.driftCanvas);
    if (!s) return;
    const { ctx, w, h } = s;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 20;
    const padT = 26;
    const padB = 38;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const profile = Array.isArray(d.radial_profile) ? d.radial_profile : [];
    const pts = profile.filter((p) => p && Number.isFinite(p.r_au) && p.r_au >= 2.0 && p.r_au <= 290.0);
    const xMin = Math.log10(2.0);
    const xMax = Math.log10(290.0);

    let vAbsMax = 10.0;
    for (const p of pts) {
      if (Number.isFinite(p.vr_1mm_ms)) vAbsMax = Math.max(vAbsMax, Math.abs(p.vr_1mm_ms));
      if (Number.isFinite(p.vr_0p1mm_ms)) vAbsMax = Math.max(vAbsMax, Math.abs(p.vr_0p1mm_ms));
    }
    vAbsMax = Math.min(120, vAbsMax * 1.2);

    const toX = (r: number) => padL + ((Math.log10(Math.max(2.0, r)) - xMin) / (xMax - xMin)) * pw;
    const toY = (v: number) => {
      const clamped = Math.max(-vAbsMax, Math.min(vAbsMax, v));
      return padT + (0.5 - clamped / (2 * vAbsMax)) * ph;
    };

    // Outward drift / pressure-bump trap zone (v_r > 0)
    const yZero = toY(0);
    ctx.fillStyle = th.isLight ? 'rgba(21, 128, 61, 0.08)' : 'rgba(74, 222, 128, 0.10)';
    ctx.fillRect(padL, padT, pw, yZero - padT);

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rTick of [2, 5, 10, 25, 50, 100, 250]) {
      const gx = toX(rTick);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      drawMathText(ctx, `${rTick}`, gx, padT + ph + 14, {
        align: 'center',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }
    for (const f of [-1, -0.5, 0, 0.5, 1]) {
      const v = f * vAbsMax;
      const gy = toY(v);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `${v >= 0 ? '+' : ''}${v.toFixed(0)}`, padL - 7, gy + 3, {
        align: 'right',
        color: th.textMuted,
        size: 9.5,
        family: UI_SANS,
      });
    }

    // Zero drift line
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yZero);
    ctx.lineTo(padL + pw, yZero);
    ctx.stroke();
    ctx.setLineDash([]);
    drawMathText(ctx, 'Outward Drift -> Pebble Trap (dP/dr > 0)', padL + 8, padT + 14, {
      color: th.emerald,
      size: 9.5,
      weight: '600',
      family: UI_SANS,
    });

    const drawVr = (fn: (p: DiskRadialPoint) => number, col: string) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      let started = false;
      pts.forEach((p) => {
        const v = fn(p);
        if (!Number.isFinite(v)) {
          started = false;
          return;
        }
        const px = toX(p.r_au);
        const py = toY(v);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      });
      ctx.stroke();
    };

    drawVr((p) => p.vr_0p1mm_ms, th.cyan);
    drawVr((p) => p.vr_1mm_ms, th.accent);
    drawVr((p) => p.vr_1cm_ms, th.rose);

    // Mark outer trap ring positions
    const gaps = Array.isArray(d.planet_gaps) ? d.planet_gaps : [];
    for (const g of gaps) {
      if (!g || !Number.isFinite(g.outer_ring_au) || g.outer_ring_au < 2 || g.outer_ring_au > 290) continue;
      const rx = toX(g.outer_ring_au);
      ctx.fillStyle = th.emerald;
      ctx.beginPath();
      ctx.arc(rx, yZero, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Radius r [AU]', padL + pw * 0.5, h - 8, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(14, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Radial Drift v_{r} [m s^{-1}]', 0, 0, {
      align: 'center',
      color: th.textSec,
      size: 10.5,
      weight: '600',
      family: UI_SANS,
    });
    ctx.restore();

    const leg: Array<[string, string]> = [
      ['0.1 mm', th.cyan],
      ['1 mm', th.accent],
      ['1 cm', th.rose],
      ['Trap r_{ring}', th.emerald],
    ];
    let lx = padL + 4;
    for (const [lbl, col] of leg) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, 9, 10, 3);
      const adv = drawMathText(ctx, lbl, lx + 14, 14, { color: th.textSec, size: 9.5, family: UI_SANS });
      lx += adv + 20;
    }
  }

}
