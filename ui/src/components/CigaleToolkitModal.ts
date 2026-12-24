import '../styles/cigale-toolkit-modal.css';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { fmtSciHtml as fmtSci } from '../utils/safeFormat';
import { ModalFocusTrap, getModalFocusableElements } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitCsv,
  exportToolkitJson,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
export { fmtSci };
export type CigalePresetId =
  | 'star_forming_spiral'
  | 'ulirg_starburst'
  | 'type1_quasar_host'
  | 'type2_obscured_agn'
  | 'highz_smg';

export type CigaleDustModelId = 'draine_li2014' | 'dale2014';
export type CigaleAgnModelId = 'skirtor2016' | 'fritz2006';

interface CigaleSedPoint {
  lambda_rest_um: number;
  lambda_obs_um: number;
  nu_rest_hz: number;
  nu_l_nu_stellar_int_lsun: number;
  nu_l_nu_stellar_att_lsun: number;
  nu_l_nu_dust_lsun: number;
  nu_l_nu_agn_lsun: number;
  nu_l_nu_radio_lsun: number;
  nu_l_nu_total_lsun: number;
  f_nu_total_mjy: number;
  attenuation_mag: number;
}

interface CigaleBandFlux {
  band: string;
  regime: string;
  lambda_obs_um: number;
  f_nu_mjy: number;
  ab_mag: number | null;
}

interface CigaleEnergySummary {
  l_stellar_int_lsun: number;
  l_stellar_att_lsun: number;
  l_abs_lsun: number;
  l_dust_lsun: number;
  energy_balance_rel_err: number;
  dust_reprocessed_fraction: number;
  l_agn_bol_lsun: number;
  l_agn_ir_lsun: number;
  l_ir_total_lsun: number;
  l_radio_1p4ghz_w_hz: number;
  m_dust_msun: number | null;
  luminosity_distance_mpc: number;
  ebv_mag: number;
}

interface CigaleResponse {
  preset_id: string;
  preset_label: string;
  engine_mode?: string;
  engine_used?: string;
  upstream_package?: string;
  upstream_version?: string;
  provenance_note?: string;
  upstream_result?: CigaleUpstreamResult;
  env_group?: string | null;
  dust_model: CigaleDustModelId;
  agn_model: CigaleAgnModelId;
  redshift: number;
  lambda_min_um: number;
  lambda_max_um: number;
  summary: CigaleEnergySummary;
  sed: CigaleSedPoint[];
  photometry: CigaleBandFlux[];
  pcigale_ini: string;
  bibtex: string;
}

interface CigaleEngineStatus {
  toolkit: string;
  native_engine: string;
  native_available: boolean;
  external_engine: string;
  external_available: boolean;
  external_binary: string | null;
  external_version: string | null;
  export_format: string;
  mode: string;
  env_group?: string | null;
}

interface CigaleUpstreamSedPoint {
  lambda_obs_um: number;
  f_nu_mjy?: number;
  nu_l_nu_total_lsun?: number;
}

interface CigaleUpstreamResult {
  ok: boolean;
  engine_mode: EngineProvenanceMode;
  package?: string;
  version?: string;
  summary?: Record<string, string | number | boolean>;
  sed?: CigaleUpstreamSedPoint[];
  photometry?: Array<{ band: string; f_nu_mjy: number }>;
  error?: string;
}

export interface CigaleUploadedSedPoint {
  lambdaRestUm: number;
  nuLnuLsun: number;
  nuLnuErrLsun: number | null;
  label?: string;
}

export interface CigaleLegendPlacement {
  label: string;
  color: string;
  x: number;
  y: number;
  swatchX: number;
}

const C_UM_S = 2.99792458e14;
const MPC_M = 3.085677581491367e22;
const L_SUN_W = 3.828e26;

/**
 * Convert user-uploaded photometry/SED rows into rest-frame `(lambdaRestUm, nuLnuLsun)` points
 * suitable for overlaying on the CIGALE SED plot.
 */
export function extractUploadedPhotometryPoints(
  dataset: UploadedToolkitDataset | null,
  redshift: number,
  luminosityDistanceMpc: number,
): CigaleUploadedSedPoint[] {
  if (!dataset || !Array.isArray(dataset.rows) || dataset.rows.length === 0) return [];
  const onePlusZ = Math.max(1.0 + (Number.isFinite(redshift) && redshift >= 0 ? redshift : 0), 1.0);
  const dlM = Number.isFinite(luminosityDistanceMpc) && luminosityDistanceMpc > 0
    ? luminosityDistanceMpc * MPC_M
    : 0;
  const areaOverLsun = dlM > 0 ? (4 * Math.PI * dlM * dlM) / L_SUN_W : 0;

  const points: CigaleUploadedSedPoint[] = [];
  for (const row of dataset.rows) {
    if (!row || typeof row !== 'object') continue;
    const lowerMap = new Map<string, unknown>();
    for (const [k, v] of Object.entries(row)) {
      lowerMap.set(k.trim().toLowerCase(), v);
    }
    const readNum = (...keys: string[]): number | null => {
      for (const k of keys) {
        const raw = lowerMap.get(k);
        if (raw === null || raw === undefined || raw === '') continue;
        const n = typeof raw === 'number' ? raw : Number(raw);
        if (Number.isFinite(n)) return n;
      }
      return null;
    };

    let lambdaRestUm = readNum('lambda_rest_um', 'wavelength_rest_um', 'rest_wavelength_um');
    let lambdaObsUm = readNum('lambda_obs_um', 'wavelength_um', 'lambda_um', 'wavelength');
    if (lambdaObsUm === null) {
      const lamNm = readNum('wavelength_nm', 'lambda_nm');
      if (lamNm !== null) lambdaObsUm = lamNm * 1e-3;
    }
    if (lambdaObsUm === null) {
      const lamA = readNum('wavelength_a', 'lambda_a', 'wavelength_angstrom');
      if (lamA !== null) lambdaObsUm = lamA * 1e-4;
    }
    if (lambdaRestUm === null && lambdaObsUm !== null && lambdaObsUm > 0) {
      lambdaRestUm = lambdaObsUm / onePlusZ;
    }
    if (lambdaObsUm === null && lambdaRestUm !== null && lambdaRestUm > 0) {
      lambdaObsUm = lambdaRestUm * onePlusZ;
    }
    if (lambdaRestUm === null || lambdaRestUm <= 0 || lambdaObsUm === null || lambdaObsUm <= 0) {
      continue;
    }

    let nuLnuLsun = readNum('nu_l_nu_lsun', 'nu_l_nu_total_lsun', 'nu_l_nu', 'nulnu_lsun');
    let nuLnuErrLsun = readNum('nu_l_nu_err_lsun', 'nu_l_nu_err', 'nulnu_err_lsun');
    if (nuLnuLsun === null) {
      const fnuMjy = readNum('f_nu_mjy', 'flux_mjy', 'fnu_mjy', 'flux', 'f_nu');
      if (fnuMjy !== null && fnuMjy > 0 && areaOverLsun > 0) {
        const nuObsHz = C_UM_S / lambdaObsUm;
        const nuFnuWm2 = nuObsHz * fnuMjy * 1e-29;
        nuLnuLsun = areaOverLsun * nuFnuWm2;
        const fnuErrMjy = readNum('f_nu_err_mjy', 'flux_err_mjy', 'fnu_err_mjy', 'flux_err', 'err', 'sigma');
        if (fnuErrMjy !== null && fnuErrMjy > 0) {
          nuLnuErrLsun = areaOverLsun * (nuObsHz * fnuErrMjy * 1e-29);
        }
      }
    }
    if (nuLnuLsun === null || !Number.isFinite(nuLnuLsun) || nuLnuLsun <= 0) continue;
    const rawBand = lowerMap.get('band') ?? lowerMap.get('filter');
    points.push({
      lambdaRestUm,
      nuLnuLsun,
      nuLnuErrLsun: nuLnuErrLsun !== null && Number.isFinite(nuLnuErrLsun) && nuLnuErrLsun > 0 ? nuLnuErrLsun : null,
      label: typeof rawBand === 'string' && rawBand.trim() ? rawBand.trim() : undefined,
    });
  }
  return points;
}

/**
 * Compute wrapped right-aligned multi-row legend positions strictly inside `[plotLeft, plotLeft + plotWidth]`.
 */
export function layoutCigaleLegend(
  items: readonly [string, string, boolean][],
  plotLeft: number,
  plotTop: number,
  plotWidth: number,
  measureWidth: (label: string) => number,
): CigaleLegendPlacement[] {
  const margin = 8;
  const swatchW = 8;
  const swatchGap = 4;
  const itemGap = 12;
  const rowHeight = 14;
  const minX = plotLeft + margin;
  const rightEdge = plotLeft + Math.max(plotWidth, margin * 2) - margin;

  const visible = items.filter(([, , show]) => show);
  const rows: Array<Array<{ label: string; color: string; tw: number; totalW: number }>> = [];
  let currentRow: Array<{ label: string; color: string; tw: number; totalW: number }> = [];
  let currentWidth = 0;
  const maxRowWidth = Math.max(rightEdge - minX, 40);

  for (const [label, color] of visible) {
    const tw = Math.max(0, measureWidth(label));
    const totalW = swatchW + swatchGap + tw;
    const needed = currentRow.length === 0 ? totalW : currentWidth + itemGap + totalW;
    if (currentRow.length > 0 && needed > maxRowWidth) {
      rows.push(currentRow);
      currentRow = [{ label, color, tw, totalW }];
      currentWidth = totalW;
    } else {
      currentRow.push({ label, color, tw, totalW });
      currentWidth = needed;
    }
  }
  if (currentRow.length > 0) rows.push(currentRow);

  const placements: CigaleLegendPlacement[] = [];
  rows.forEach((row, rowIdx) => {
    const rowWidth =
      row.reduce((acc, item) => acc + item.totalW, 0) + itemGap * Math.max(0, row.length - 1);
    let cursor = Math.max(minX, rightEdge - rowWidth);
    const y = plotTop + 14 + rowIdx * rowHeight;
    for (const item of row) {
      const swatchX = Math.max(minX, cursor);
      const labelRightX = Math.min(rightEdge, swatchX + swatchW + swatchGap + item.tw);
      placements.push({
        label: item.label,
        color: item.color,
        x: labelRightX,
        y,
        swatchX,
      });
      cursor = labelRightX + itemGap;
    }
  });
  return placements;
}

export interface CigaleToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

export interface CigaleParams {
  preset: CigalePresetId;
  redshift: number;
  log10Mstar: number;
  sfr: number;
  avMag: number;
  dustModel: CigaleDustModelId;
  qPah: number;
  uMin: number;
  alphaDale: number;
  agnModel: CigaleAgnModelId;
  fracAgn: number;
  viewingAngle: number;
  qIr: number;
  alphaSync: number;
  rAgnRadio: number;
}

export const PRESET_DEFAULTS: Record<CigalePresetId, CigaleParams> = {
  star_forming_spiral: {
    preset: 'star_forming_spiral',
    redshift: 0.05,
    log10Mstar: 10.6,
    sfr: 8.5,
    avMag: 1.15,
    dustModel: 'draine_li2014',
    qPah: 2.5,
    uMin: 4.0,
    alphaDale: 2.0,
    agnModel: 'skirtor2016',
    fracAgn: 0.05,
    viewingAngle: 65,
    qIr: 2.58,
    alphaSync: 0.8,
    rAgnRadio: 0,
  },
  ulirg_starburst: {
    preset: 'ulirg_starburst',
    redshift: 0.15,
    log10Mstar: 10.9,
    sfr: 220,
    avMag: 3.2,
    dustModel: 'draine_li2014',
    qPah: 1.77,
    uMin: 22.0,
    alphaDale: 1.5,
    agnModel: 'skirtor2016',
    fracAgn: 0.2,
    viewingAngle: 70,
    qIr: 2.48,
    alphaSync: 0.78,
    rAgnRadio: 0,
  },
  type1_quasar_host: {
    preset: 'type1_quasar_host',
    redshift: 0.5,
    log10Mstar: 11.1,
    sfr: 35,
    avMag: 0.9,
    dustModel: 'draine_li2014',
    qPah: 2.5,
    uMin: 10.0,
    alphaDale: 1.8,
    agnModel: 'skirtor2016',
    fracAgn: 0.65,
    viewingAngle: 20,
    qIr: 2.55,
    alphaSync: 0.75,
    rAgnRadio: 15,
  },
  type2_obscured_agn: {
    preset: 'type2_obscured_agn',
    redshift: 0.8,
    log10Mstar: 11.0,
    sfr: 45,
    avMag: 2.1,
    dustModel: 'draine_li2014',
    qPah: 1.12,
    uMin: 12.0,
    alphaDale: 1.75,
    agnModel: 'fritz2006',
    fracAgn: 0.5,
    viewingAngle: 75,
    qIr: 2.52,
    alphaSync: 0.82,
    rAgnRadio: 5,
  },
  highz_smg: {
    preset: 'highz_smg',
    redshift: 2.5,
    log10Mstar: 11.2,
    sfr: 450,
    avMag: 3.8,
    dustModel: 'dale2014',
    qPah: 1.77,
    uMin: 30.0,
    alphaDale: 1.45,
    agnModel: 'skirtor2016',
    fracAgn: 0.15,
    viewingAngle: 70,
    qIr: 2.4,
    alphaSync: 0.8,
    rAgnRadio: 0,
  },
};

interface CigalePlotPalette {
  bg: string;
  grid: string;
  border: string;
  text: string;
  textMuted: string;
  total: string;
  stellarInt: string;
  stellarAtt: string;
  dust: string;
  agn: string;
  radio: string;
  uploaded: string;
  upstream: string;
}

export function getPlotPalette(): CigalePlotPalette {
  const { theme, colorblindSafe } = store.get();
  const isLight = theme === 'light';
  if (colorblindSafe) {
    // Okabe-Ito colorblind-safe categorical palette
    return isLight
      ? {
          bg: '#fcfcf9',
          grid: 'rgba(17, 19, 24, 0.11)',
          border: 'rgba(17, 19, 24, 0.24)',
          text: '#111318',
          textMuted: '#4b515e',
          total: '#111318',
          stellarInt: '#64748b',
          stellarAtt: '#0072b2',
          dust: '#d55e00',
          agn: '#cc79a7',
          radio: '#009e73',
          uploaded: '#e69f00',
          upstream: '#56b4e9',
        }
      : {
          bg: '#0c0d12',
          grid: 'rgba(255, 255, 255, 0.09)',
          border: 'rgba(255, 255, 255, 0.22)',
          text: '#f4f5f7',
          textMuted: '#a1a8b8',
          total: '#f8fafc',
          stellarInt: '#94a3b8',
          stellarAtt: '#56b4e9',
          dust: '#e69f00',
          agn: '#cc79a7',
          radio: '#009e73',
          uploaded: '#f0e442',
          upstream: '#0072b2',
        };
  }
  if (isLight) {
    return {
      bg: '#fcfcf9',
      grid: 'rgba(17, 19, 24, 0.11)',
      border: 'rgba(17, 19, 24, 0.24)',
      text: '#111318',
      textMuted: '#4b515e',
      total: '#111318',
      stellarInt: '#64748b',
      stellarAtt: '#1d4ed8',
      dust: '#c2410c',
      agn: '#7e22ce',
      radio: '#047857',
      uploaded: '#dc2626',
      upstream: '#0891b2',
    };
  }
  return {
    bg: '#0c0d12',
    grid: 'rgba(255, 255, 255, 0.09)',
    border: 'rgba(255, 255, 255, 0.22)',
    text: '#f4f5f7',
    textMuted: '#a1a8b8',
    total: '#f8fafc',
    stellarInt: '#94a3b8',
    stellarAtt: '#60a5fa',
    dust: '#fb923c',
    agn: '#c084fc',
    radio: '#34d399',
    uploaded: '#facc15',
    upstream: '#22d3ee',
  };
}

function toSuperscript(n: number): string {
  const map: Record<string, string> = {
    '-': '⁻',
    '0': '⁰',
    '1': '¹',
    '2': '²',
    '3': '³',
    '4': '⁴',
    '5': '⁵',
    '6': '⁶',
    '7': '⁷',
    '8': '⁸',
    '9': '⁹',
  };
  return String(n)
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('');
}

export function fmtFluxMjy(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '--';
  if (val >= 100) return `${val.toFixed(1)} mJy`;
  if (val >= 1) return `${val.toFixed(2)} mJy`;
  if (val >= 1e-3) return `${(val * 1e3).toFixed(1)} μJy`;
  return `${val.toExponential(1)} mJy`;
}

export class CigaleToolkitModal {
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private openFlag = false;
  private params: CigaleParams = { ...PRESET_DEFAULTS.star_forming_spiral };
  private data: CigaleResponse | null = null;
  private engineStatus: CigaleEngineStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: CigaleUpstreamResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private installBusy = false;
  private fetchTimer: number | null = null;
  private reqSeq = 0;
  private upstreamSeq = 0;
  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private upstreamAbort: AbortController | null = null;

  private showTotal = true;
  private showStellarInt = true;
  private showStellarAtt = true;
  private showDust = true;
  private showAgn = true;
  private showRadio = true;

  private canvas!: HTMLCanvasElement;
  private statusEl!: HTMLElement;
  private engineEl!: HTMLElement;
  private kpiEl!: HTMLElement;
  private photBodyEl!: HTMLElement;
  private iniPreviewEl!: HTMLPreElement;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private activeTab: 'sed' | 'lab' = 'sed';
  private labView: LabView | null = null;
  private rovingTablistCleanups: Array<() => void> = [];
  private engineChecked = false;
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && this.openFlag && e.key === 'Escape') {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(private opts: CigaleToolkitModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop cigale-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && this.activeTab !== 'lab' && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.drawSed();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(): void {
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.openFlag = true;
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', this.handleKeyDown);
    if (this.canvas) {
      this.resizeObserver?.observe(this.canvas);
    }
    const dialog = this.el.querySelector<HTMLElement>('.cigale-card') ?? this.el;
    const firstFocusable = getModalFocusableElements(dialog)[0] ?? null;
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');
    if (!this.engineChecked) {
      void this.checkEngineStatus();
    }
    if (!this.data) {
      void this.runModel();
    } else {
      requestAnimationFrame(() => this.drawSed());
    }
    this.bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.setTab('lab');
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.reqSeq += 1;
    this.upstreamSeq += 1;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.runAbort?.abort();
    this.runAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
    this.upstreamAbort?.abort();
    this.upstreamAbort = null;
    document.removeEventListener('keydown', this.handleKeyDown);
    this.resizeObserver?.disconnect();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    this.unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close({ silent: true });
    document.removeEventListener('keydown', this.handleKeyDown);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.runAbort?.abort();
    this.runAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
    this.upstreamAbort?.abort();
    this.upstreamAbort = null;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.el.remove();
  }

  private renderShell(): void {
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-cigale-responsive-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-cigale-responsive-styles';
      style.textContent = `
        @media (max-width: 1024px) {
          .cigale-lower-grid { grid-template-columns: 1fr !important; }
        }
        @media (max-width: 900px) {
          .cigale-body { grid-template-columns: 1fr !important; overflow-y: auto; }
          .cigale-controls { max-height: 320px; border-right: none !important; border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2)); }
          .cigale-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `;
      document.head.appendChild(style);
    }
    this.el.innerHTML = `
      <div class="cigale-card" role="dialog" aria-modal="true" aria-label="CIGALE UV-to-Radio Energy-Balance SED" tabindex="-1">
        <header class="cigale-header">
          <div class="cigale-title-group">
            <span class="cigale-icon">${iconSvg('jwst-prism')}</span>
            <div>
              <h2>CIGALE UV-to-Radio SED</h2>
              <span class="cigale-subtitle">Boquien et al. (2019), Yang et al. (2022) — 0.1 μm to 1 m Energy Balance</span>
            </div>
          </div>
          <div class="cigale-header-actions">
            <span class="cigale-provenance-badge" data-role="provenance-pill" aria-live="polite" data-tooltip="Built-in analytical UV-to-radio SED preview; switches to Real Upstream when pcigale executes">Analytical Preview</span>
            <button type="button" class="cigale-btn" data-action="install-env" data-cursor="pointer" style="display:none;">Install pcigale</button>
            <button type="button" class="cigale-btn" data-action="run-upstream" data-cursor="pointer" style="display:none;">Run Upstream</button>
            <button type="button" class="cigale-btn cigale-btn-primary" data-action="download-ini" data-cursor="pointer">Export pcigale.ini</button>
            <button type="button" class="cigale-btn" data-action="export-json" data-cursor="pointer">Export JSON</button>
            <button type="button" class="cigale-btn" data-action="export-csv" data-cursor="pointer">Export CSV</button>
            <button type="button" class="cigale-btn" data-action="copy-bibtex" data-cursor="pointer">Copy BibTeX</button>
            <button type="button" class="cigale-close" data-action="close" data-cursor="pointer" aria-label="Close CIGALE">&times;</button>
          </div>
        </header>

        <div class="cigale-body">
          <aside class="cigale-controls" aria-label="SED Parameters">
            <div class="cigale-field">
              <label for="cigale-preset">Galaxy Preset</label>
              <select id="cigale-preset" data-param="preset" data-cursor="pointer">
                <option value="star_forming_spiral">Main-Sequence Spiral</option>
                <option value="ulirg_starburst">Dusty ULIRG Starburst</option>
                <option value="type1_quasar_host">Type 1 Quasar Host</option>
                <option value="type2_obscured_agn">Obscured Type 2 AGN</option>
                <option value="highz_smg">High-z Sub-mm Galaxy</option>
                <option value="custom" disabled hidden>Custom (Modified)</option>
              </select>
            </div>

            <div class="cigale-row-2">
              <div class="cigale-field">
                <label for="cigale-dust-model">Dust Template</label>
                <select id="cigale-dust-model" data-param="dustModel" data-cursor="pointer">
                  <option value="draine_li2014">Draine &amp; Li (dl2014)</option>
                  <option value="dale2014">Dale+14 (dale2014)</option>
                </select>
              </div>
              <div class="cigale-field">
                <label for="cigale-agn-model">AGN Torus</label>
                <select id="cigale-agn-model" data-param="agnModel" data-cursor="pointer">
                  <option value="skirtor2016">SKIRTOR (2016)</option>
                  <option value="fritz2006">Fritz (2006)</option>
                </select>
              </div>
            </div>

            <div class="cigale-slider-group">
              <div class="cigale-slider">
                <div class="cigale-slider-head">
                  <label for="cigale-z">Redshift <em>z</em></label>
                  <span data-val="redshift">0.05</span>
                </div>
                <input id="cigale-z" type="range" min="0.01" max="5.0" step="0.01" value="0.05" data-param="redshift" data-cursor="pointer" />
              </div>

              <div class="cigale-slider">
                <div class="cigale-slider-head">
                  <label for="cigale-mstar">log<sub>10</sub>(<em>M</em><sub>★</sub> / M<sub>☉</sub>)</label>
                  <span data-val="log10Mstar">10.60</span>
                </div>
                <input id="cigale-mstar" type="range" min="8.0" max="12.0" step="0.05" value="10.6" data-param="log10Mstar" data-cursor="pointer" />
              </div>

              <div class="cigale-slider">
                <div class="cigale-slider-head">
                  <label for="cigale-sfr">SFR (M<sub>☉</sub> yr<sup>&minus;1</sup>)</label>
                  <span data-val="sfr">8.5</span>
                </div>
                <input id="cigale-sfr" type="range" min="0.0" max="500" step="0.5" value="8.5" data-param="sfr" data-cursor="pointer" />
              </div>

              <div class="cigale-slider">
                <div class="cigale-slider-head">
                  <label for="cigale-av">Attenuation <em>A</em><sub>V</sub> (mag)</label>
                  <span data-val="avMag">1.15</span>
                </div>
                <input id="cigale-av" type="range" min="0.0" max="5.0" step="0.05" value="1.15" data-param="avMag" data-cursor="pointer" />
              </div>

              <div class="cigale-slider" data-dust-control="dl2014">
                <div class="cigale-slider-head">
                  <label for="cigale-umin">Radiation Field <em>U</em><sub>min</sub></label>
                  <span data-val="uMin">4.0</span>
                </div>
                <input id="cigale-umin" type="range" min="0.5" max="50" step="0.5" value="4.0" data-param="uMin" data-cursor="pointer" />
              </div>

              <div class="cigale-slider" data-dust-control="dale2014" hidden>
                <div class="cigale-slider-head">
                  <label for="cigale-alpha-dale">Dale+14 Slope <em>&alpha;</em></label>
                  <span data-val="alphaDale">2.00</span>
                </div>
                <input id="cigale-alpha-dale" type="range" min="0.5" max="4.0" step="0.05" value="2.0" data-param="alphaDale" data-cursor="pointer" />
              </div>

              <div class="cigale-slider">
                <div class="cigale-slider-head">
                  <label for="cigale-fagn">AGN Fraction <em>f</em><sub>AGN</sub></label>
                  <span data-val="fracAgn">0.05</span>
                </div>
                <input id="cigale-fagn" type="range" min="0.0" max="0.90" step="0.01" value="0.05" data-param="fracAgn" data-cursor="pointer" />
              </div>

              <div class="cigale-slider">
                <div class="cigale-slider-head">
                  <label for="cigale-angle">Viewing Angle <em>&theta;</em> (&deg;)</label>
                  <span data-val="viewingAngle">65&deg;</span>
                </div>
                <input id="cigale-angle" type="range" min="0" max="90" step="5" value="65" data-param="viewingAngle" data-cursor="pointer" />
              </div>

              <div class="cigale-slider">
                <div class="cigale-slider-head">
                  <label for="cigale-qir">FIR-Radio <em>q</em><sub>IR</sub></label>
                  <span data-val="qIr">2.58</span>
                </div>
                <input id="cigale-qir" type="range" min="1.5" max="3.4" step="0.02" value="2.58" data-param="qIr" data-cursor="pointer" />
              </div>

              <div class="cigale-slider">
                <div class="cigale-slider-head">
                  <label for="cigale-ragn">Radio-Loud <em>R</em><sub>AGN</sub></label>
                  <span data-val="rAgnRadio">0</span>
                </div>
                <input id="cigale-ragn" type="range" min="0" max="100" step="1" value="0" data-param="rAgnRadio" data-cursor="pointer" />
              </div>
            </div>

            <div class="cigale-layers" aria-label="SED Component Overlays">
              <label><input type="checkbox" data-layer="total" data-cursor="pointer" checked /> Total SED</label>
              <label><input type="checkbox" data-layer="stellarInt" data-cursor="pointer" checked /> Intrinsic Stellar</label>
              <label><input type="checkbox" data-layer="stellarAtt" data-cursor="pointer" checked /> Attenuated Stellar</label>
              <label><input type="checkbox" data-layer="dust" data-cursor="pointer" checked /> Dust IR</label>
              <label><input type="checkbox" data-layer="agn" data-cursor="pointer" checked /> AGN Torus</label>
              <label><input type="checkbox" data-layer="radio" data-cursor="pointer" checked /> Radio</label>
            </div>

            <div class="cigale-field">
              <label for="cigale-upload-input">User Photometry / SED (CSV / FITS / JSON)</label>
              <input id="cigale-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-input="upload-file" style="display:none;" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="cigale-btn" data-action="upload-file" data-cursor="pointer" style="flex:1;">Upload File</button>
                <button type="button" class="cigale-btn" data-action="clear-upload" data-cursor="pointer" style="display:none;">Clear</button>
              </div>
              <span class="cigale-subtitle" data-role="upload-status">No user photometry loaded</span>
            </div>
          </aside>

          <main class="cigale-stage">
            <div class="cigale-kpi-strip" data-role="kpi"></div>

            <div class="cigale-tabs" role="tablist" aria-label="CIGALE views">
              <button type="button" id="cigale-tab-sed" class="cigale-tab active" role="tab" tabindex="0" aria-selected="true" aria-controls="cigale-panel-sed" data-cigale-tab="sed" data-cursor="pointer">Energy-Balance SED</button>
              <button type="button" id="cigale-tab-lab" class="cigale-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="cigale-panel-lab" data-cigale-tab="lab" data-cursor="pointer" data-tooltip="Runs pcigale on your photometry table or parameters">Your data</button>
            </div>

            <div id="cigale-panel-sed" class="cigale-panel-wrap" role="tabpanel" aria-labelledby="cigale-tab-sed">
            <div class="cigale-plot-wrap">
              <canvas role="img" class="cigale-canvas" data-cursor="crosshair" aria-label="Decomposed UV-to-Radio SED"></canvas>
            </div>

            <div class="cigale-lower-grid">
              <section class="cigale-panel">
                <h3>Synthetic UV-to-Radio Photometry</h3>
                <div class="cigale-table-wrap">
                  <table class="cigale-table">
                    <thead>
                      <tr>
                        <th>Band</th>
                        <th>Regime</th>
                        <th>&lambda;<sub>obs</sub> (μm)</th>
                        <th><em>F</em><sub>&nu;</sub></th>
                        <th>AB mag</th>
                      </tr>
                    </thead>
                    <tbody data-role="phot-body"></tbody>
                  </table>
                </div>
              </section>

              <section class="cigale-panel">
                <div class="cigale-panel-head">
                  <h3>pcigale.ini Preview</h3>
                  <button type="button" class="cigale-btn cigale-btn-sm" data-action="copy-ini" data-cursor="pointer">Copy</button>
                </div>
                <pre class="cigale-ini-pre" data-role="ini-preview"></pre>
              </section>
            </div>
            </div>

            <div id="cigale-panel-lab" class="cigale-lab-pane" role="tabpanel" aria-labelledby="cigale-tab-lab" hidden></div>
          </main>
        </div>

        <footer class="cigale-footer">
          <span data-role="status">Ready</span>
          <span data-role="engine-status">Analytical Preview</span>
          <span>Strict energy balance: <em>L</em><sub>dust</sub> = <em>L</em><sub>abs</sub></span>
        </footer>
      </div>
    `;

    this.canvas = this.el.querySelector('.cigale-canvas') as HTMLCanvasElement;
    this.statusEl = this.el.querySelector('[data-role="status"]') as HTMLElement;
    this.engineEl = this.el.querySelector('[data-role="engine-status"]') as HTMLElement;
    this.kpiEl = this.el.querySelector('[data-role="kpi"]') as HTMLElement;
    this.photBodyEl = this.el.querySelector('[data-role="phot-body"]') as HTMLElement;
    this.iniPreviewEl = this.el.querySelector('[data-role="ini-preview"]') as HTMLPreElement;

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openFlag && this.activeTab !== 'lab' && this.data) {
          this.drawSed();
        }
      });
    }
  }

  private bindRovingTablists(): void {
    this.unbindRovingTablists();
    this.rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[data-cigale-tab]'));
      syncRovingTablistState(tabs, (b) => b.dataset.cigaleTab === this.activeTab);
      return bindRovingTablist(tl);
    });
  }

  private unbindRovingTablists(): void {
    for (const fn of this.rovingTablistCleanups) fn();
    this.rovingTablistCleanups = [];
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#cigale-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('cigale', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setTab('sed'),
      });
      void this.labView.load();
    }
    if (this.labView.el.parentElement !== host) {
      host.replaceChildren(this.labView.el);
    }
  }

  private disposeLabView(): void {
    this.labView?.destroy();
    this.labView = null;
  }

  private setTab(tab: 'sed' | 'lab'): void {
    this.activeTab = tab;
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-cigale-tab]'));
    tabs.forEach((b) => b.classList.toggle('active', b.dataset.cigaleTab === tab));
    syncRovingTablistState(tabs, (b) => b.dataset.cigaleTab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.cigale-card')?.classList.toggle('cigale-mode-lab', isLab);
    this.el.querySelector('.cigale-body')?.classList.toggle('cigale-body-lab', isLab);
    const pill = this.el.querySelector<HTMLElement>('[data-role="provenance-pill"]');
    if (pill) pill.hidden = isLab;
    const sedPanel = this.el.querySelector<HTMLElement>('#cigale-panel-sed');
    const labPanel = this.el.querySelector<HTMLElement>('#cigale-panel-lab');
    if (sedPanel) sedPanel.hidden = isLab;
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.data) {
      requestAnimationFrame(() => this.drawSed());
    }
  }

  private bindEvents(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-cigale-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.cigaleTab as 'sed' | 'lab' | undefined;
        if (tab) this.setTab(tab);
      });
    });

    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el) {
        this.close();
        return;
      }
      const btn = (ev.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'close') {
        this.close();
      } else if (action === 'download-ini' && this.data) {
        downloadTextFile(this.data.pcigale_ini, 'pcigale.ini');
        this.opts.onNotify?.('Exported pcigale.ini', this.data.preset_label);
      } else if (action === 'export-json' && this.data) {
        this.exportJson();
      } else if (action === 'export-csv' && this.data) {
        this.exportCsv();
      } else if (action === 'install-env') {
        void this.installPcigale();
      } else if (action === 'run-upstream') {
        void this.runUpstreamCheck();
      } else if (action === 'upload-file') {
        this.el.querySelector<HTMLInputElement>('[data-input="upload-file"]')?.click();
      } else if (action === 'clear-upload') {
        this.uploadedDataset = null;
        this.syncUploadUi();
        this.drawSed();
      } else if (action === 'copy-ini' && this.data) {
        void copyTextToClipboard(this.data.pcigale_ini).then((ok) => {
          this.opts.onNotify?.(
            ok ? 'Copied pcigale.ini' : 'Copy unavailable',
            ok ? 'Ready for pcigale run' : 'Clipboard access denied',
          );
        });
      } else if (action === 'copy-bibtex' && this.data) {
        void copyTextToClipboard(this.data.bibtex).then((ok) => {
          this.opts.onNotify?.(
            ok ? 'Copied BibTeX' : 'Copy unavailable',
            ok ? 'Boquien+19 & Yang+22' : 'Clipboard access denied',
          );
        });
      }
    });

    this.el.addEventListener('input', (ev) => {
      const target = ev.target as HTMLInputElement | HTMLSelectElement;
      const param = target.dataset.param as keyof CigaleParams | undefined;
      if (!param) return;

      if (param === 'preset') {
        if (target.value === 'custom') return;
        const presetId = target.value as CigalePresetId;
        if (!(presetId in PRESET_DEFAULTS)) return;
        this.params = { ...PRESET_DEFAULTS[presetId] };
        this.syncControls();
        this.scheduleRun();
        return;
      }

      if (param === 'dustModel') {
        this.params.dustModel = target.value as CigaleDustModelId;
        this.syncDustControlVisibility();
      } else if (param === 'agnModel') {
        this.params.agnModel = target.value as CigaleAgnModelId;
      } else {
        const num = Number(target.value);
        if (Number.isFinite(num)) {
          (this.params as unknown as Record<string, number>)[param] = num;
        }
      }
      this.syncPresetIndicator();
      this.syncValueReadouts();
      this.scheduleRun();
    });

    this.el.addEventListener('change', (ev) => {
      const target = ev.target as HTMLInputElement;
      if (target.dataset.input === 'upload-file') {
        const file = target.files?.[0];
        if (file) void this.handleUploadedFile(file);
        target.value = '';
        return;
      }
      const layer = target.dataset.layer;
      if (!layer) return;
      if (layer === 'total') this.showTotal = target.checked;
      else if (layer === 'stellarInt') this.showStellarInt = target.checked;
      else if (layer === 'stellarAtt') this.showStellarAtt = target.checked;
      else if (layer === 'dust') this.showDust = target.checked;
      else if (layer === 'agn') this.showAgn = target.checked;
      else if (layer === 'radio') this.showRadio = target.checked;
      this.drawSed();
    });
  }

  private syncControls(): void {
    const setInput = (param: string, val: string | number) => {
      const el = this.el.querySelector(`[data-param="${param}"]`) as
        | HTMLInputElement
        | HTMLSelectElement
        | null;
      if (el) el.value = String(val);
    };
    setInput('preset', this.params.preset);
    setInput('dustModel', this.params.dustModel);
    setInput('agnModel', this.params.agnModel);
    setInput('redshift', this.params.redshift);
    setInput('log10Mstar', this.params.log10Mstar);
    setInput('sfr', this.params.sfr);
    setInput('avMag', this.params.avMag);
    setInput('uMin', this.params.uMin);
    setInput('alphaDale', this.params.alphaDale);
    setInput('fracAgn', this.params.fracAgn);
    setInput('viewingAngle', this.params.viewingAngle);
    setInput('qIr', this.params.qIr);
    setInput('rAgnRadio', this.params.rAgnRadio);
    this.syncDustControlVisibility();
    this.syncPresetIndicator();
    this.syncValueReadouts();
  }

  private syncPresetIndicator(): void {
    const selectEl = this.el.querySelector<HTMLSelectElement>('#cigale-preset');
    if (!selectEl) return;
    const base = PRESET_DEFAULTS[this.params.preset];
    const matchesPreset =
      base !== undefined &&
      this.params.dustModel === base.dustModel &&
      this.params.agnModel === base.agnModel &&
      Math.abs(this.params.redshift - base.redshift) < 1e-6 &&
      Math.abs(this.params.log10Mstar - base.log10Mstar) < 1e-6 &&
      Math.abs(this.params.sfr - base.sfr) < 1e-6 &&
      Math.abs(this.params.avMag - base.avMag) < 1e-6 &&
      Math.abs(this.params.uMin - base.uMin) < 1e-6 &&
      Math.abs(this.params.alphaDale - base.alphaDale) < 1e-6 &&
      Math.abs(this.params.fracAgn - base.fracAgn) < 1e-6 &&
      Math.abs(this.params.viewingAngle - base.viewingAngle) < 1e-6 &&
      Math.abs(this.params.qIr - base.qIr) < 1e-6 &&
      Math.abs(this.params.rAgnRadio - base.rAgnRadio) < 1e-6;
    const customOpt = selectEl.querySelector<HTMLOptionElement>('option[value="custom"]');
    if (customOpt) {
      customOpt.hidden = matchesPreset;
    }
    selectEl.value = matchesPreset ? this.params.preset : 'custom';
  }

  private syncDustControlVisibility(): void {
    const isDale = this.params.dustModel === 'dale2014';
    const dlEl = this.el.querySelector('[data-dust-control="dl2014"]') as HTMLElement | null;
    const daleEl = this.el.querySelector('[data-dust-control="dale2014"]') as HTMLElement | null;
    if (dlEl) dlEl.hidden = isDale;
    if (daleEl) daleEl.hidden = !isDale;
  }

  private syncValueReadouts(): void {
    const setVal = (key: string, text: string) => {
      const el = this.el.querySelector(`[data-val="${key}"]`);
      if (el) el.textContent = text;
    };
    setVal('redshift', this.params.redshift.toFixed(2));
    setVal('log10Mstar', this.params.log10Mstar.toFixed(2));
    setVal('sfr', this.params.sfr.toFixed(1));
    setVal('avMag', this.params.avMag.toFixed(2));
    setVal('uMin', this.params.uMin.toFixed(1));
    setVal('alphaDale', this.params.alphaDale.toFixed(2));
    setVal('fracAgn', this.params.fracAgn.toFixed(2));
    setVal('viewingAngle', `${Math.round(this.params.viewingAngle)}°`);
    setVal('qIr', this.params.qIr.toFixed(2));
    setVal('rAgnRadio', `${Math.round(this.params.rAgnRadio)}`);
  }

  private scheduleRun(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.runModel();
    }, 80);
  }

  private async checkEngineStatus(): Promise<void> {
    this.statusAbort?.abort();
    const ctrl = new AbortController();
    this.statusAbort = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/cigale/status`, {
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted || !this.openFlag) return;
      if (!resp.ok) return;
      const status = (await resp.json()) as CigaleEngineStatus;
      if (ctrl.signal.aborted || !this.openFlag) return;
      this.engineChecked = true;
      this.engineStatus = status;
      this.renderEngineBadge();
    } catch (err) {
      if (ctrl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      if (!this.openFlag) return;
      this.renderEngineBadge();
    } finally {
      if (this.statusAbort === ctrl) {
        this.statusAbort = null;
      }
    }
  }

  private currentEnvGroup(): string | null {
    return this.engineStatus?.env_group ?? 'cigale';
  }

  private currentProvenance() {
    const hasUpstreamSed = Boolean(
      this.upstreamResult?.ok &&
        Array.isArray(this.upstreamResult.sed) &&
        this.upstreamResult.sed.length > 0,
    );
    return formatEngineProvenance({
      toolkitName: 'CIGALE',
      packageLabel: 'pcigale',
      envGroup: this.currentEnvGroup(),
      activeMode: this.activeEngineMode,
      upstreamInstalled: Boolean(this.engineStatus?.external_available),
      upstreamVersion: this.upstreamResult?.version ?? this.engineStatus?.external_version ?? null,
      upstreamPrefix: hasUpstreamSed ? 'Upstream' : 'Upstream Run (Preview SED)',
    });
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    this.engineEl.textContent = prov.badgeText;
    this.engineEl.dataset.tooltip = prov.tooltip;
    const pillEl = this.el.querySelector<HTMLElement>('[data-role="provenance-pill"]');
    if (pillEl) {
      const ver = this.upstreamResult?.version ?? this.engineStatus?.external_version ?? null;
      pillEl.textContent =
        this.activeEngineMode === 'upstream'
          ? `Real Upstream (pcigale${ver ? ` ${ver}` : ''})`
          : 'Analytical Preview';
      pillEl.dataset.tooltip = prov.tooltip;
    }
    const installBtn = this.el.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    const upstreamBtn = this.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private async handleUploadedFile(file: File): Promise<void> {
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.syncUploadUi();
      this.statusEl.textContent = `Loaded ${ds.summary}`;
      this.opts.onNotify?.('Loaded user photometry', ds.summary);
      if (this.data) this.drawSed();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Upload error: ${msg}`;
      this.opts.onNotify?.('Upload failed', msg);
    }
  }

  private syncUploadUi(): void {
    const st = this.el.querySelector<HTMLElement>('[data-role="upload-status"]');
    const clr = this.el.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (st) st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user photometry loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async installPcigale(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.el.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (btn) btn.disabled = true;
    const res = await triggerToolkitEnvInstall({
      envGroup: this.currentEnvGroup(),
      backendId: 'cigale',
      onProgress: (line) => {
        this.statusEl.textContent = `Installing pcigale: ${line.slice(0, 72)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.engineChecked = false;
      this.opts.onNotify?.('Installed pcigale', 'Re-probing environment...');
      await this.checkEngineStatus();
    } else {
      this.statusEl.textContent = `Install failed: ${res.error ?? 'Unknown error'}`;
      this.renderEngineBadge();
    }
  }

  private async runUpstreamCheck(): Promise<void> {
    this.upstreamAbort?.abort();
    const ctrl = new AbortController();
    this.upstreamAbort = ctrl;
    const seq = ++this.upstreamSeq;
    this.statusEl.textContent = 'Running upstream pcigale...';
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/cigale/upstream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          pcigale_ini: this.data?.pcigale_ini ?? '',
          redshift: this.params.redshift,
          uploaded_rows: this.uploadedDataset?.rows.slice(0, 250) ?? [],
        }),
      });
      if (seq !== this.upstreamSeq || ctrl.signal.aborted || !this.openFlag) return;
      const out = (await resp.json()) as CigaleUpstreamResult;
      if (seq !== this.upstreamSeq || ctrl.signal.aborted || !this.openFlag) return;
      if (resp.ok && out.ok && out.engine_mode === 'upstream') {
        this.upstreamResult = out;
        const hasUpstreamRun = Boolean(out.summary?.pcigale_run || (out.sed && out.sed.length > 0));
        this.activeEngineMode = hasUpstreamRun ? 'upstream' : 'analytical_preview';
        this.renderEngineBadge();
        if (this.data) this.drawSed();
        const sedNote = out.sed && out.sed.length > 0 ? ` (${out.sed.length} SED pts)` : '';
        this.statusEl.textContent = `Upstream pcigale v${out.version ?? ''}: ${String(out.summary?.pcigale_run ?? out.summary?.pcigale_check ?? 'OK')}${sedNote}`;
      } else {
        this.upstreamResult = null;
        this.activeEngineMode = 'analytical_preview';
        this.renderEngineBadge();
        this.statusEl.textContent = out.error ?? 'Upstream pcigale unavailable; Analytical Preview active';
      }
    } catch (err) {
      if (
        seq !== this.upstreamSeq ||
        ctrl.signal.aborted ||
        !this.openFlag ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }
      this.upstreamResult = null;
      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      this.statusEl.textContent = err instanceof Error ? err.message : 'Upstream pcigale request failed';
    } finally {
      if (this.upstreamAbort === ctrl) {
        this.upstreamAbort = null;
      }
    }
  }

  private exportJson(): void {
    if (!this.data) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `cigale_${this.params.preset}_z${this.params.redshift.toFixed(2)}.json`,
      {
        toolkit: 'cigale',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: this.currentEnvGroup(),
        upstream_version: this.upstreamResult?.version ?? this.engineStatus?.external_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.params,
      {
        analytical_preview: this.data,
        upstream: this.upstreamResult,
      },
    );
    this.opts.onNotify?.('Exported CIGALE JSON', prov.badgeText);
  }

  private exportCsv(): void {
    if (this.activeEngineMode === 'upstream' && this.upstreamResult?.sed?.length) {
      exportToolkitCsv(
        `cigale_${this.params.preset}_upstream_sed.csv`,
        ['lambda_obs_um', 'f_nu_mjy', 'nu_l_nu_total_lsun', 'source'],
        this.upstreamResult.sed.map((pt) => [
          pt.lambda_obs_um,
          pt.f_nu_mjy,
          pt.nu_l_nu_total_lsun ?? '',
          'upstream_pcigale',
        ]),
      );
      this.opts.onNotify?.(
        'Exported Upstream CIGALE SED CSV',
        `${this.upstreamResult.sed.length} wavelength points`,
      );
      return;
    }
    if (!this.data) return;
    exportToolkitCsv(
      `cigale_${this.params.preset}_sed.csv`,
      [
        'lambda_rest_um',
        'lambda_obs_um',
        'nu_l_nu_total_lsun',
        'nu_l_nu_stellar_int_lsun',
        'nu_l_nu_stellar_att_lsun',
        'nu_l_nu_dust_lsun',
        'nu_l_nu_agn_lsun',
        'nu_l_nu_radio_lsun',
        'f_nu_total_mjy',
        'attenuation_mag',
      ],
      this.data.sed.map((pt) => [
        pt.lambda_rest_um,
        pt.lambda_obs_um,
        pt.nu_l_nu_total_lsun,
        pt.nu_l_nu_stellar_int_lsun,
        pt.nu_l_nu_stellar_att_lsun,
        pt.nu_l_nu_dust_lsun,
        pt.nu_l_nu_agn_lsun,
        pt.nu_l_nu_radio_lsun,
        pt.f_nu_total_mjy,
        pt.attenuation_mag,
      ]),
    );
    this.opts.onNotify?.('Exported CIGALE SED CSV', `${this.data.sed.length} wavelength points`);
  }

  private renderColdSkeletons(): void {
    this.kpiEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
      label: 'Synthesizing CIGALE UV-to-radio energy-balance diagnostics',
      cards: [{ titleWidth: 44, lineWidths: [76, 58], compact: true }],
    })}</div>`;
    this.photBodyEl.innerHTML = `<tr><td colspan="5">${renderSkeletonLines({
      label: 'Synthesizing CIGALE panchromatic photometry table',
      widths: [62, 86, 74, 80],
      includeTitle: true,
    })}</td></tr>`;
  }

  private clearColdSkeletonsOnError(): void {
    this.kpiEl.innerHTML = '';
    this.photBodyEl.innerHTML = '';
  }

  private async runModel(): Promise<void> {
    this.runAbort?.abort();
    this.upstreamAbort?.abort();
    this.upstreamAbort = null;
    this.upstreamSeq += 1;
    const ctrl = new AbortController();
    this.runAbort = ctrl;
    const seq = ++this.reqSeq;
    if (!this.data) {
      this.renderColdSkeletons();
    }
    this.statusEl.textContent = 'Synthesizing panchromatic SED...';
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/cigale/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          preset: this.params.preset,
          redshift: this.params.redshift,
          log10_mstar_msun: this.params.log10Mstar,
          sfr_msun_yr: this.params.sfr,
          av_mag: this.params.avMag,
          dust_model: this.params.dustModel,
          q_pah: this.params.qPah,
          u_min: this.params.uMin,
          alpha_dale: this.params.alphaDale,
          agn_model: this.params.agnModel,
          frac_agn: this.params.fracAgn,
          viewing_angle_deg: this.params.viewingAngle,
          q_ir: this.params.qIr,
          alpha_sync: this.params.alphaSync,
          r_agn_radio: this.params.rAgnRadio,
          num_points: 360,
        }),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const payload = (await resp.json()) as CigaleResponse;
      if (seq !== this.reqSeq || ctrl.signal.aborted || !this.openFlag) return;
      this.data = payload;
      if (payload.engine_mode === 'upstream' && payload.upstream_result) {
        this.upstreamResult = payload.upstream_result;
        this.activeEngineMode = 'upstream';
      } else {
        this.upstreamResult = null;
        this.activeEngineMode = 'analytical_preview';
      }
      this.renderEngineBadge();
      this.renderResults();
      this.statusEl.textContent = `${payload.preset_label} (${payload.sed.length} grid points)`;
    } catch (err) {
      if (
        seq !== this.reqSeq ||
        ctrl.signal.aborted ||
        !this.openFlag ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : 'Request failed';
      if (!this.data) {
        this.clearColdSkeletonsOnError();
      }
      this.statusEl.textContent = `Error: ${msg}`;
    } finally {
      if (this.runAbort === ctrl) {
        this.runAbort = null;
      }
    }
  }

  private renderResults(): void {
    if (!this.data) return;
    const s = this.data.summary;
    const balPct = (s.energy_balance_rel_err * 100).toExponential(1);

    this.kpiEl.innerHTML = `
      <div class="cigale-kpi">
        <span class="cigale-kpi-label"><em>L</em><sub>abs</sub> (UV/Opt)</span>
        <span class="cigale-kpi-val">${fmtSci(s.l_abs_lsun)} L<sub>☉</sub></span>
      </div>
      <div class="cigale-kpi">
        <span class="cigale-kpi-label"><em>L</em><sub>dust</sub> (IR)</span>
        <span class="cigale-kpi-val">${fmtSci(s.l_dust_lsun)} L<sub>☉</sub></span>
      </div>
      <div class="cigale-kpi cigale-kpi-ok">
        <span class="cigale-kpi-label">|&Delta;<em>L</em>| / <em>L</em><sub>abs</sub></span>
        <span class="cigale-kpi-val">${escapeHtml(balPct)}%</span>
      </div>
      <div class="cigale-kpi">
        <span class="cigale-kpi-label"><em>M</em><sub>dust</sub></span>
        <span class="cigale-kpi-val">${s.m_dust_msun !== null && Number.isFinite(s.m_dust_msun) ? `${fmtSci(s.m_dust_msun)} M<sub>☉</sub>` : 'N/A (Dale+14)'}</span>
      </div>
      <div class="cigale-kpi">
        <span class="cigale-kpi-label"><em>L</em><sub>1.4 GHz</sub></span>
        <span class="cigale-kpi-val">${fmtSci(s.l_radio_1p4ghz_w_hz)} W Hz<sup>&minus;1</sup></span>
      </div>
      <div class="cigale-kpi">
        <span class="cigale-kpi-label"><em>D</em><sub>L</sub>(<em>z</em>)</span>
        <span class="cigale-kpi-val">${Number.isFinite(s.luminosity_distance_mpc) ? `${s.luminosity_distance_mpc.toFixed(0)} Mpc` : '--'}</span>
      </div>
    `;

    this.photBodyEl.innerHTML = this.data.photometry
      .map(
        (b) => `
          <tr>
            <td>${escapeHtml(b.band)}</td>
            <td>${escapeHtml(b.regime)}</td>
            <td>${b.lambda_obs_um >= 1000 ? b.lambda_obs_um.toExponential(1) : b.lambda_obs_um.toFixed(2)}</td>
            <td>${escapeHtml(fmtFluxMjy(b.f_nu_mjy))}</td>
            <td>${b.ab_mag !== null && Number.isFinite(b.ab_mag) ? b.ab_mag.toFixed(2) : '--'}</td>
          </tr>
        `,
      )
      .join('');

    this.iniPreviewEl.textContent = this.data.pcigale_ini;
    requestAnimationFrame(() => this.drawSed());
  }

  private drawSed(): void {
    if (this.activeTab === 'lab') return;
    if (!this.data || !this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width || 640));
    const h = Math.max(240, Math.floor(rect.height || 320));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pal = getPlotPalette();
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { left: 66, right: 20, top: 28, bottom: 44 };
    const pw = w - pad.left - pad.right;
    const ph = h - pad.top - pad.bottom;

    // X-axis: log10(lambda_rest_um) from -1 (0.1 um) to 6 (1 m)
    const xMin = -1.0;
    const xMax = 6.0;

    const uploadedPts = extractUploadedPhotometryPoints(
      this.uploadedDataset,
      this.data.redshift,
      this.data.summary.luminosity_distance_mpc,
    );
    const upstreamSed =
      this.upstreamResult?.ok && Array.isArray(this.upstreamResult.sed)
        ? this.upstreamResult.sed.filter(
            (pt) =>
              Number.isFinite(pt.lambda_obs_um) &&
              pt.lambda_obs_um > 0 &&
              typeof pt.nu_l_nu_total_lsun === 'number' &&
              Number.isFinite(pt.nu_l_nu_total_lsun) &&
              pt.nu_l_nu_total_lsun > 0,
          )
        : [];

    // Auto-scale Y-axis in log10(nu * L_nu / L_sun)
    let yPeak = 6.0;
    for (const pt of this.data.sed) {
      const m = Math.max(pt.nu_l_nu_total_lsun, pt.nu_l_nu_stellar_int_lsun);
      if (m > 0) {
        yPeak = Math.max(yPeak, Math.log10(m));
      }
    }
    for (const pt of uploadedPts) {
      if (pt.nuLnuLsun > 0) {
        yPeak = Math.max(yPeak, Math.log10(pt.nuLnuLsun));
      }
    }
    for (const pt of upstreamSed) {
      if ((pt.nu_l_nu_total_lsun ?? 0) > 0) {
        yPeak = Math.max(yPeak, Math.log10(pt.nu_l_nu_total_lsun!));
      }
    }
    const yMax = Math.ceil(yPeak + 0.5);
    const yMin = yMax - 9.0;

    const toX = (lamUm: number) => pad.left + ((Math.log10(lamUm) - xMin) / (xMax - xMin)) * pw;
    const toY = (nuLnu: number) => {
      const lv = Math.log10(Math.max(nuLnu, Math.pow(10, yMin - 1)));
      return pad.top + ((yMax - lv) / (yMax - yMin)) * ph;
    };

    // Gridlines
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;

    const xTicks: [number, string][] = [
      [-1, '0.1 μm'],
      [0, '1 μm'],
      [1, '10 μm'],
      [2, '100 μm'],
      [3, '1 mm'],
      [4, '1 cm'],
      [5, '10 cm'],
      [6, '1 m'],
    ];
    ctx.textAlign = 'center';
    for (const [lx, lbl] of xTicks) {
      const x = pad.left + ((lx - xMin) / (xMax - xMin)) * pw;
      ctx.beginPath();
      ctx.moveTo(x, pad.top);
      ctx.lineTo(x, pad.top + ph);
      ctx.stroke();
      ctx.fillText(lbl, x, pad.top + ph + 16);
    }

    ctx.textAlign = 'right';
    for (let ly = Math.ceil(yMin); ly <= yMax; ly += 1) {
      const y = pad.top + ((yMax - ly) / (yMax - yMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + pw, y);
      ctx.stroke();
      if (ly % 2 === 0 || yMax - yMin <= 6) {
        ctx.fillText(`10${toSuperscript(ly)}`, pad.left - 8, y + 4);
      }
    }

    // Regime band headers along top
    const regimes: [number, number, string][] = [
      [-1, -0.4, 'UV'],
      [-0.4, 0.0, 'Opt'],
      [0.0, 1.4, 'NIR/MIR'],
      [1.4, 3.0, 'FIR/Sub-mm'],
      [3.0, 6.0, 'Radio'],
    ];
    ctx.textAlign = 'center';
    ctx.fillStyle = pal.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    for (const [a, b, label] of regimes) {
      const mid = pad.left + (((a + b) * 0.5 - xMin) / (xMax - xMin)) * pw;
      ctx.fillText(label, mid, pad.top - 8);
    }

    // Clip plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, pw, ph);
    ctx.clip();

    const plotSeries = (
      getter: (p: CigaleSedPoint) => number,
      color: string,
      width: number,
      dash: number[] = [],
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const pt of this.data!.sed) {
        const val = getter(pt);
        if (val <= Math.pow(10, yMin - 0.5)) {
          started = false;
          continue;
        }
        const x = toX(pt.lambda_rest_um);
        const y = toY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    if (this.showStellarInt) {
      plotSeries((p) => p.nu_l_nu_stellar_int_lsun, pal.stellarInt, 1.4, [4, 4]);
    }
    if (this.showStellarAtt) {
      plotSeries((p) => p.nu_l_nu_stellar_att_lsun, pal.stellarAtt, 1.8);
    }
    if (this.showDust) {
      plotSeries((p) => p.nu_l_nu_dust_lsun, pal.dust, 1.8);
    }
    if (this.showAgn) {
      plotSeries((p) => p.nu_l_nu_agn_lsun, pal.agn, 1.8);
    }
    if (this.showRadio) {
      plotSeries((p) => p.nu_l_nu_radio_lsun, pal.radio, 1.8);
    }
    if (this.showTotal) {
      plotSeries((p) => p.nu_l_nu_total_lsun, pal.total, 2.4);
    }

    // Overlay upstream pcigale SED if present
    if (upstreamSed.length > 1) {
      const onePlusZ = Math.max(1.0 + this.data.redshift, 1.0);
      ctx.save();
      ctx.strokeStyle = pal.upstream;
      ctx.lineWidth = 2.0;
      ctx.setLineDash([6, 3]);
      ctx.beginPath();
      let started = false;
      for (const pt of upstreamSed) {
        const lamRest = pt.lambda_obs_um / onePlusZ;
        const val = pt.nu_l_nu_total_lsun!;
        if (val <= Math.pow(10, yMin - 0.5)) {
          started = false;
          continue;
        }
        const x = toX(lamRest);
        const y = toY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Overlay user-uploaded photometry markers (+ optional vertical error bars)
    if (uploadedPts.length > 0) {
      ctx.save();
      ctx.fillStyle = pal.uploaded;
      ctx.strokeStyle = pal.text;
      ctx.lineWidth = 1.25;
      for (const pt of uploadedPts) {
        const x = toX(pt.lambdaRestUm);
        const y = toY(pt.nuLnuLsun);
        if (pt.nuLnuErrLsun !== null && pt.nuLnuErrLsun > 0) {
          const yHi = toY(pt.nuLnuLsun + pt.nuLnuErrLsun);
          const yLo = toY(Math.max(pt.nuLnuLsun - pt.nuLnuErrLsun, Math.pow(10, yMin - 1)));
          ctx.beginPath();
          ctx.moveTo(x, yHi);
          ctx.lineTo(x, yLo);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();

    // Frame border
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, pw, ph);

    // Axis titles
    ctx.fillStyle = pal.text;
    ctx.font = `11.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Rest-Frame Wavelength λ', pad.left + pw * 0.5, h - 8);

    ctx.save();
    ctx.translate(16, pad.top + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('νLν (L☉)', 0, 0);
    ctx.restore();

    // Wrapped multi-row legend (top-right inside plot, never overflowing pad.left)
    const legendItems: [string, string, boolean][] = [
      ['Total', pal.total, this.showTotal],
      ['Stellar (int)', pal.stellarInt, this.showStellarInt],
      ['Stellar (att)', pal.stellarAtt, this.showStellarAtt],
      ['Dust IR', pal.dust, this.showDust],
      ['AGN Torus', pal.agn, this.showAgn],
      ['Radio', pal.radio, this.showRadio],
      ['Upstream pcigale', pal.upstream, upstreamSed.length > 1],
      ['User Data', pal.uploaded, uploadedPts.length > 0],
    ];
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'right';
    const placements = layoutCigaleLegend(
      legendItems,
      pad.left,
      pad.top,
      pw,
      (label) => ctx.measureText(label).width,
    );
    for (const item of placements) {
      ctx.fillStyle = pal.text;
      ctx.fillText(item.label, item.x, item.y);
      ctx.fillStyle = item.color;
      ctx.fillRect(item.swatchX, item.y - 6, 8, 3);
    }
  }
}
