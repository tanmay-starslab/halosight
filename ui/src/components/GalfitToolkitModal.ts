import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import {
  isValidImageDataDimensions,
  observeElementResize,
  prepareHiDpiCanvas,
} from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import { UI_SANS } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  McmcSimRealToolsBar,
  type EngineProvenanceMode,
  type UploadedDatasetInspection,
  type UpstreamRunResponse,
} from '../lib/mcmcSimRealTools';
import { openPopoutWindow } from '../lib/popoutWindow';
export interface GalfitToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

export interface GalfitSersicComponent {
  x0: number;
  y0: number;
  m_tot: number;
  r_e: number;
  n: number;
  q: number;
  pa_deg: number;
}

export interface GalfitExpDiskComponent {
  x0: number;
  y0: number;
  m_tot: number;
  r_s: number;
  q: number;
  pa_deg: number;
}

export interface GalfitModelSpec {
  sersic: GalfitSersicComponent;
  exp_disk: GalfitExpDiskComponent | null;
  sky_level: number;
  mag_zeropoint: number;
  psf_fwhm_px: number;
}

export interface GalfitUncertainties {
  x0: number;
  y0: number;
  m_tot: number;
  r_e: number;
  n: number;
  q: number;
  pa_deg: number;
  sky_level: number;
}

export interface GalfitFitStats {
  converged: boolean;
  iterations: number;
  chi2: number;
  dof: number;
  reduced_chi2: number;
  rms_residual: number;
  peak_residual_frac: number;
  bulge_to_total: number;
}

export interface StatmorphDiagnostics {
  centroid_x: number;
  centroid_y: number;
  r_petrosian_px: number;
  r_half_px: number;
  r20_px: number;
  r80_px: number;
  concentration_c: number;
  asymmetry_a: number;
  smoothness_s: number;
  gini: number;
  m20: number;
  s_g_m20: number;
  is_merger: boolean;
  morph_class: string;
  ellipticity_mom: number;
  pa_mom_deg: number;
}

export interface GalfitRadialPoint {
  r_px: number;
  data_flux: number;
  model_flux: number;
  residual_flux: number;
}

export interface GalfitToolkitResponse {
  preset_id: string;
  object_name: string;
  engine_mode?: string;
  engine_used?: string;
  upstream_package?: string;
  upstream_version?: string;
  compiled_galfit_binary_used?: boolean;
  provenance_note?: string;
  upstream_result?: Record<string, unknown>;
  env_group?: string | null;
  width: number;
  height: number;
  plate_scale_arcsec: number;
  mag_zeropoint: number;
  psf_fwhm_px: number;
  fitted_model: GalfitModelSpec;
  uncertainties: GalfitUncertainties;
  fit_stats: GalfitFitStats;
  statmorph: StatmorphDiagnostics;
  radial_profile: GalfitRadialPoint[];
  data_image: number[];
  model_image: number[];
  residual_image: number[];
  galfit_feedme: string;
  run_statmorph_py: string;
  bibtex: string;
}

export interface ExternalMorphologyBridgeStatus {
  engine_mode: 'dual_engine' | 'native_rust';
  native_engine: string;
  galfit_available: boolean;
  galfit_path: string | null;
  statmorph_available: boolean;
  python_path: string | null;
  install_hint: string;
}

type ExportTab = 'feedme' | 'statmorph' | 'bibtex';
type StretchMode = 'asinh' | 'log' | 'linear';

export const GALFIT_PRESETS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'exp_disk_n1', label: 'Exponential Disk (n = 1)' },
  { id: 'devaucouleurs_n4', label: 'de Vaucouleurs Elliptical (n = 4)' },
  { id: 'bulge_disk_spiral', label: 'Bulge + Disk Spiral' },
  { id: 'merger_asymmetric', label: 'Asymmetric Merger' },
  { id: 'jwst_compact_spheroid', label: 'JWST Compact Spheroid' },
];
const PRESETS = GALFIT_PRESETS;

let stylesInjected = false;
function ensureGalfitStyles(): void {
  if (stylesInjected || typeof document === 'undefined') return;
  stylesInjected = true;
  if (document.getElementById('cgs-galfit-toolkit-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-galfit-toolkit-styles';
  style.textContent = `
    .gf-backdrop {
      align-items: center;
      justify-content: center;
      padding: 14px;
      z-index: var(--z-modal, 200);
    }
    .gf-backdrop.gf-fullwindow {
      padding: 0;
      background: var(--bg-canvas, #0b0e14);
    }
    .gf-card {
      width: min(1320px, calc(100vw - 28px));
      height: min(820px, calc(var(--vh, 100vh) - 28px));
      max-height: calc(var(--vh, 100vh) - 28px);
      background: rgba(13, 17, 24, 0.98);
      border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.16));
      border-radius: 14px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.56);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary, #e6edf3);
    }
    .gf-backdrop.gf-fullwindow .gf-card {
      width: 100vw;
      height: var(--vh, 100vh);
      max-height: var(--vh, 100vh);
      border-radius: 0;
      border: none;
      box-shadow: none;
    }
    [data-theme='light'] .gf-card {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.18);
      color: #141821;
      box-shadow: 0 20px 56px rgba(17, 19, 24, 0.22);
    }
    .gf-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    [data-theme='light'] .gf-header {
      border-bottom-color: rgba(17, 19, 24, 0.12);
    }
    .gf-title-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .gf-icon-badge {
      width: 26px;
      height: 26px;
      border-radius: 7px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: rgba(56, 189, 248, 0.16);
      color: #38bdf8;
      flex-shrink: 0;
    }
    [data-theme='light'] .gf-icon-badge {
      background: rgba(2, 132, 199, 0.12);
      color: #0369a1;
    }
    .gf-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .gf-controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .gf-select, .gf-input-num {
      min-height: 28px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: inherit;
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 12px;
      font-family: inherit;
    }
    [data-theme='light'] .gf-select,
    [data-theme='light'] .gf-input-num {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.22);
      color: #141821;
    }
    .gf-field {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: var(--text-secondary, #9fb0c3);
    }
    [data-theme='light'] .gf-field {
      color: #465063;
    }
    .gf-btn {
      min-height: 28px;
      background: rgba(255, 255, 255, 0.08);
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: inherit;
      border-radius: 6px;
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .gf-btn:hover {
      background: rgba(255, 255, 255, 0.14);
    }
    [data-theme='light'] .gf-btn {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.22);
      color: #141821;
    }
    [data-theme='light'] .gf-btn:hover {
      background: #eef1f5;
    }
    .gf-btn-primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    .gf-btn-primary:hover {
      background: #075985;
      border-color: #075985;
    }
    [data-theme='light'] .gf-btn-primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    [data-theme='light'] .gf-btn-primary:hover {
      background: #075985;
      border-color: #075985;
    }
    .gf-body {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1.55fr) minmax(320px, 1fr);
      gap: 12px;
      padding: 12px 14px;
      overflow: auto;
    }
    .gf-body.gf-body-lab {
      display: none;
    }
    .gf-main-tabs {
      display: flex;
      gap: 6px;
      padding: 8px 14px 6px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }
    [data-theme='light'] .gf-main-tabs {
      border-bottom-color: rgba(17, 19, 24, 0.1);
    }
    .gf-lab-pane {
      flex: 1 1 auto;
      min-height: 0;
      padding: 12px 14px;
      overflow: auto;
    }
    .gf-lab-pane[hidden] {
      display: none;
    }
    @media (max-width: 960px) {
      .gf-body {
        grid-template-columns: 1fr;
      }
    }
    .gf-col {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .gf-panel {
      background: rgba(255, 255, 255, 0.03);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 10px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    [data-theme='light'] .gf-panel {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .gf-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .gf-panel-title {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-secondary, #9fb0c3);
    }
    [data-theme='light'] .gf-panel-title {
      color: #465063;
    }
    .gf-canvas-stage {
      position: relative;
    }
    .gf-plot-skeleton {
      position: absolute;
      inset: 6px;
      z-index: 2;
      display: flex;
      align-items: center;
      padding: 10px;
      border-radius: 6px;
      background: #080b10;
    }
    [data-theme='light'] .gf-plot-skeleton {
      background: #f5f7fa;
    }
    .gf-plot-skeleton[hidden],
    .gf-code-skeleton[hidden] {
      display: none;
    }
    .gf-metrics-skeleton {
      grid-column: 1 / -1;
    }
    .gf-canvas-triptych {
      width: 100%;
      height: 250px;
      display: block;
      border-radius: 6px;
      background: #080b10;
    }
    .gf-canvas-gm20 {
      width: 100%;
      height: 215px;
      display: block;
      border-radius: 6px;
      background: #080b10;
    }
    [data-theme='light'] .gf-canvas-gm20 {
      background: #f5f7fa;
    }
    .gf-metrics-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    .gf-metric {
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 7px;
      padding: 6px 8px;
    }
    [data-theme='light'] .gf-metric {
      background: #f4f6f9;
      border-color: rgba(17, 19, 24, 0.1);
    }
    .gf-metric-k {
      font-size: 11px;
      color: var(--text-secondary, #9fb0c3);
    }
    [data-theme='light'] .gf-metric-k {
      color: #465063;
    }
    .gf-metric-v {
      font-size: 13px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      margin-top: 2px;
    }
    .gf-tabs {
      display: flex;
      gap: 6px;
    }
    .gf-tab {
      min-height: 28px;
      min-width: 24px;
      background: transparent;
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: inherit;
      border-radius: 6px;
      padding: 3px 9px;
      font-size: 11px;
      cursor: pointer;
    }
    .gf-tab.active {
      background: rgba(56, 189, 248, 0.18);
      border-color: #38bdf8;
      color: #e0f2fe;
    }
    [data-theme='light'] .gf-tab {
      border-color: rgba(17, 19, 24, 0.18);
      color: #2c3442;
    }
    [data-theme='light'] .gf-tab.active {
      background: rgba(2, 132, 199, 0.14);
      border-color: #0284c7;
      color: #0c4a6e;
    }
    .gf-code {
      margin: 0;
      padding: 9px 10px;
      background: #0a0e14;
      color: #d7e3f0;
      border-radius: 7px;
      font-family: var(--font-mono);
      font-size: 11px;
      line-height: 1.45;
      overflow: auto;
      max-height: 230px;
      white-space: pre;
    }
    [data-theme='light'] .gf-code {
      background: #f1f5f9;
      color: #0f172a;
    }
    .gf-btn:focus-visible,
    .gf-tab:focus-visible,
    .gf-select:focus-visible,
    .gf-input-num:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    [data-theme='light'] .gf-btn:focus-visible,
    [data-theme='light'] .gf-tab:focus-visible,
    [data-theme='light'] .gf-select:focus-visible,
    [data-theme='light'] .gf-input-num:focus-visible {
      outline-color: #0284c7;
    }
    .gf-engine-pill {
      font-size: 11px;
      font-weight: 500;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid rgba(56, 189, 248, 0.35);
      background: rgba(56, 189, 248, 0.12);
      color: #bae6fd;
      white-space: nowrap;
    }
    [data-theme='light'] .gf-engine-pill {
      border-color: rgba(2, 132, 199, 0.35);
      background: rgba(2, 132, 199, 0.1);
      color: #0369a1;
    }
    .gf-status {
      font-size: 11px;
      color: var(--text-secondary, #9fb0c3);
    }
    [data-theme='light'] .gf-status {
      color: #465063;
    }
  `;
  document.head.appendChild(style);
}

function viridisColor(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  const r = Math.round(255 * Math.min(1, Math.max(0, 0.267 + x * (0.004 + x * (1.89 - 1.17 * x)))));
  const g = Math.round(255 * Math.min(1, Math.max(0, 0.004 + x * (1.41 - 0.50 * x))));
  const b = Math.round(255 * Math.min(1, Math.max(0, 0.329 + x * (1.44 - x * (2.67 - 1.04 * x)))));
  return [r, g, b];
}

function divergingColor(t: number): [number, number, number] {
  // t in [-1, 1]: blue (-1) -> neutral (0) -> red (+1)
  const x = Math.max(-1, Math.min(1, t));
  if (x < 0) {
    const u = -x;
    return [
      Math.round(235 * (1 - u) + 37 * u),
      Math.round(238 * (1 - u) + 99 * u),
      Math.round(244 * (1 - u) + 235 * u),
    ];
  }
  const u = x;
  return [
    Math.round(235 * (1 - u) + 220 * u),
    Math.round(238 * (1 - u) + 38 * u),
    Math.round(244 * (1 - u) + 38 * u),
  ];
}

export function stretchValue(v: number, vmin: number, vmax: number, mode: StretchMode): number {
  if (!Number.isFinite(v) || !Number.isFinite(vmin) || !Number.isFinite(vmax)) return 0;
  const lo = vmin <= vmax ? vmin : vmax;
  const hi = vmin <= vmax ? vmax : vmin;
  if (!(hi > lo)) return 0;
  const rawSpan = hi - lo;
  const norm = Number.isFinite(rawSpan)
    ? Math.max(0, Math.min(1, (v - lo) / rawSpan))
    : Math.max(0, Math.min(1, (v * 0.5 - lo * 0.5) / (hi * 0.5 - lo * 0.5)));
  if (mode === 'linear') return norm;
  if (mode === 'log') return Math.log10(1 + 999 * norm) / 3;
  return Math.asinh(25 * norm) / Math.asinh(25);
}

function fmtFinite(v: number, digits: number): string {
  return Number.isFinite(v) ? v.toFixed(digits) : '--';
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Decode an uploaded 2D FITS or 2D numeric CSV/TSV/TXT/DAT/ECSV cutout from base64
 * into a flat row-major pixel array suitable for `POST /api/toolkits/galfit/run`.
 */
export function decodeUploaded2dImage(
  upload: UploadedDatasetInspection | null,
): { image: number[]; width: number; height: number; filename: string } | null {
  if (!upload || !upload.contentBase64) return null;
  const filename = upload.filename || 'uploaded.fits';
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.')).toLowerCase() : '';
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64ToBytes(upload.contentBase64);
  } catch {
    return null;
  }

  if (ext === '.fits' || ext === '.fit') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;
    while (offset + 2880 <= bytes.length) {
      let bitpix = 0;
      let naxis = 0;
      let naxis1 = 0;
      let naxis2 = 0;
      let bscale = 1.0;
      let bzero = 0.0;
      let foundEnd = false;
      let headerBlocks = 0;
      while (offset + headerBlocks * 2880 + 2880 <= bytes.length) {
        const blockStart = offset + headerBlocks * 2880;
        headerBlocks += 1;
        for (let c = 0; c < 36; c++) {
          const cardStart = blockStart + c * 80;
          let card = '';
          for (let k = 0; k < 80; k++) card += String.fromCharCode(bytes[cardStart + k]);
          const key = card.slice(0, 8).trim();
          if (key === 'END') {
            foundEnd = true;
            break;
          }
          if (card[8] === '=' && card[9] === ' ') {
            const valStr = card.slice(10).split('/')[0].trim();
            const num = Number(valStr);
            if (Number.isFinite(num)) {
              if (key === 'BITPIX') bitpix = num;
              else if (key === 'NAXIS') naxis = num;
              else if (key === 'NAXIS1') naxis1 = num;
              else if (key === 'NAXIS2') naxis2 = num;
              else if (key === 'BSCALE') bscale = num;
              else if (key === 'BZERO') bzero = num;
            }
          }
        }
        if (foundEnd) break;
      }
      if (!foundEnd) break;
      const dataOffset = offset + headerBlocks * 2880;
      const bytesPerPix = Math.abs(bitpix) / 8;
      const npix = naxis === 2 && naxis1 >= 4 && naxis2 >= 4 ? naxis1 * naxis2 : 0;
      const dataBytes = npix * bytesPerPix;
      if (npix > 0 && naxis1 <= 256 && naxis2 <= 256 && dataOffset + dataBytes <= bytes.length) {
        const image = new Array<number>(npix);
        for (let i = 0; i < npix; i++) {
          const pos = dataOffset + i * bytesPerPix;
          let raw = 0;
          if (bitpix === 8) raw = view.getUint8(pos);
          else if (bitpix === 16) raw = view.getInt16(pos, false);
          else if (bitpix === 32) raw = view.getInt32(pos, false);
          else if (bitpix === -32) raw = view.getFloat32(pos, false);
          else if (bitpix === -64) raw = view.getFloat64(pos, false);
          else return null;
          const v = raw * bscale + bzero;
          image[i] = Number.isFinite(v) ? v : 0;
        }
        return { image, width: naxis1, height: naxis2, filename };
      }
      const paddedData = dataBytes > 0 ? Math.ceil(dataBytes / 2880) * 2880 : 0;
      offset = dataOffset + paddedData;
    }
    return null;
  }

  if (['.csv', '.tsv', '.txt', '.dat', '.ecsv'].includes(ext)) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const lines = text
      .split(/\r?\n/)
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0 && !ln.startsWith('#'));
    if (lines.length < 4) return null;
    const parseRow = (ln: string): number[] | null => {
      const parts = ln.includes('\t')
        ? ln.split('\t').map((s) => s.trim()).filter(Boolean)
        : ln.includes(',')
          ? ln.split(',').map((s) => s.trim()).filter(Boolean)
          : ln.split(/\s+/).filter(Boolean);
      if (parts.length < 4 || parts.length > 256) return null;
      const nums = parts.map((p) => Number(p));
      return nums.every((n) => Number.isFinite(n)) ? nums : null;
    };
    let start = 0;
    let first = parseRow(lines[0]);
    if (!first && lines.length > 1) {
      start = 1;
      first = parseRow(lines[1]);
    }
    if (!first) return null;
    const width = first.length;
    const rows: number[][] = [first];
    for (let i = start + 1; i < lines.length; i++) {
      const r = parseRow(lines[i]);
      if (!r || r.length !== width) return null;
      rows.push(r);
      if (rows.length > 256) return null;
    }
    if (rows.length < 4) return null;
    const image: number[] = [];
    for (const r of rows) {
      for (const v of r) image.push(v);
    }
    return { image, width, height: rows.length, filename };
  }

  return null;
}

export class GalfitToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      if (tl.hasAttribute('data-gf-main-tablist')) {
        const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[data-gf-main-tab]'));
        syncRovingTablistState(tabs, (b) => b.dataset.gfMainTab === this.mainTab);
      } else {
        const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[data-gf-tab]'));
        syncRovingTablistState(tabs, (b) => b.dataset.gfTab === this.exportTab);
      }
      return bindRovingTablist(tl);
    });
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: GalfitToolkitModalOptions;
  private isOpenFlag = false;
  private fullWindowMode = false;
  private fitAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;
  private fitRequestGen = 0;
  private previouslyFocused: HTMLElement | null = null;

  private presetId = 'exp_disk_n1';
  private includeExpDisk = false;
  private psfFwhmPx = 2.2;
  private snr = 80;
  private stretch: StretchMode = 'asinh';
  private mainTab: 'fit' | 'lab' = 'fit';
  private labView: LabView | null = null;
  private exportTab: ExportTab = 'feedme';
  private lastResult: GalfitToolkitResponse | null = null;
  private uploadedDataset: UploadedDatasetInspection | null = null;
  private uploadedImage: { image: number[]; width: number; height: number; filename: string } | null = null;
  private upstreamStatmorph: Record<string, unknown> | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private bridgeChecked = false;
  private resizeObserver: ResizeObserver | null = null;
  private realToolsBar: McmcSimRealToolsBar | null = null;
  private readonly handleKeyDown = (ev: KeyboardEvent): void => {
    if (!ev.defaultPrevented && ev.key === 'Escape' && this.isOpenFlag && !this.fullWindowMode) {
      consumeEscapeEvent(ev);
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(opts: GalfitToolkitModalOptions = {}) {
    this.opts = opts;
    ensureGalfitStyles();
    this.el = this.buildDom();
    this.bindEvents();
    this.resizeObserver = observeElementResize(
      this.el.querySelector('.gf-body') ?? this.el.querySelector('.gf-card') ?? this.el,
      () => {
        if (this.isOpenFlag && this.mainTab !== 'lab' && (this.lastResult || this.upstreamStatmorph)) {
          this.renderTriptych();
          this.renderGiniM20();
        }
      },
    );
  }

  public isOpen(): boolean {
    return this.isOpenFlag;
  }

  public setFullWindowMode(enabled: boolean): void {
    this.fullWindowMode = enabled;
    this.el.classList.toggle('gf-fullwindow', enabled);
  }

  public open(presetOverride?: string, fullWindow = false): void {
    ensureGalfitStyles();
    if (fullWindow) {
      this.fullWindowMode = true;
    }
    if (presetOverride && PRESETS.some((p) => p.id === presetOverride)) {
      this.presetId = presetOverride;
      this.includeExpDisk = presetOverride === 'bulge_disk_spiral';
      const presetSel = this.el.querySelector<HTMLSelectElement>('[data-gf-preset]');
      if (presetSel) presetSel.value = this.presetId;
      const twoCompChk = this.el.querySelector<HTMLInputElement>('[data-gf-twocomp]');
      if (twoCompChk) twoCompChk.checked = this.includeExpDisk;
    }
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.el.classList.toggle('gf-fullwindow', this.fullWindowMode);
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    this.el.style.display = 'flex';
    this.isOpenFlag = true;
    window.addEventListener('keydown', this.handleKeyDown);
    const dialog = this.el.querySelector<HTMLElement>('.gf-card') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    if (!this.bridgeChecked) {
      void this.probeExternalBridge();
    }
    void this.realToolsBar?.refreshEnvStatus();
    if (!this.lastResult || presetOverride) {
      void this.runFit();
    } else {
      this.renderAll();
    }
      this._bindRovingTablists();
    if (this.mainTab === 'lab') {
      this.setMainTab('lab');
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.isOpenFlag) return;
    this.isOpenFlag = false;
    this.fitRequestGen += 1;
    this.fitAbortController?.abort();
    this.fitAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.setColdLoading(false);
    window.removeEventListener('keydown', this.handleKeyDown);
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.style.display = 'none';
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    if (!opts?.silent) {
      this.opts.onClose?.();
    }
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close({ silent: true });
    window.removeEventListener('keydown', this.handleKeyDown);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.fitAbortController?.abort();
    this.fitAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    this.el.remove();
  }

  private buildDom(): HTMLElement {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop gf-backdrop';
    backdrop.style.display = 'none';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.setAttribute('aria-label', 'GALFIT / statmorph 2D Morphology');

    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop && !this.fullWindowMode) {
        this.close();
      }
    });

    const presetOptionsHtml = PRESETS.map(
      (p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`,
    ).join('');

    backdrop.innerHTML = `
      <div class="gf-card">
        <div class="gf-header">
          <div class="gf-title-wrap">
            <span class="gf-icon-badge" aria-hidden="true">${iconSvg('scatter', 15)}</span>
            <h2 class="gf-title">GALFIT / statmorph 2D Morphology</h2>
            <span class="gf-engine-pill" data-gf-engine>Analytical Preview</span>
            <span class="gf-status" data-gf-status role="status" aria-live="polite">Ready</span>
          </div>
          <div class="gf-controls">
            <label class="gf-field">
              <span>Preset</span>
              <select class="gf-select" data-gf-preset data-cursor="pointer">${presetOptionsHtml}</select>
            </label>
            <label class="gf-field" data-cursor="pointer">
              <input type="checkbox" data-gf-twocomp data-cursor="pointer" />
              <span>Bulge + Disk</span>
            </label>
            <label class="gf-field">
              <span>PSF (px)</span>
              <input type="number" class="gf-input-num" data-gf-psf min="0" max="10" step="0.2" value="2.2" style="width:56px" />
            </label>
            <label class="gf-field">
              <span>S/N</span>
              <input type="number" class="gf-input-num" data-gf-snr min="0" max="500" step="10" value="80" style="width:60px" />
            </label>
            <select class="gf-select" data-gf-stretch data-cursor="pointer" aria-label="Image stretch">
              <option value="asinh">asinh</option>
              <option value="log">log</option>
              <option value="linear">linear</option>
            </select>
            <button type="button" class="gf-btn gf-btn-primary" data-gf-run data-cursor="pointer">Run</button>
            <button type="button" class="gf-btn" data-gf-popout data-cursor="pointer" data-tooltip="Open full-window pop-out">Pop-out</button>
            <button type="button" class="gf-btn" data-gf-close data-cursor="pointer" aria-label="Close">Close</button>
          </div>
        </div>
        <div data-gf-realtools-slot></div>
        <div class="gf-main-tabs" role="tablist" aria-label="GALFIT views" data-gf-main-tablist>
          <button type="button" class="gf-tab active" id="gf-main-tab-fit" role="tab" aria-selected="true" aria-controls="gf-main-pane-fit" tabindex="0" data-gf-main-tab="fit" data-cursor="pointer">2D Fit &amp; Morphology</button>
          <button type="button" class="gf-tab" id="gf-main-tab-lab" role="tab" aria-selected="false" aria-controls="gf-main-pane-lab" tabindex="-1" data-gf-main-tab="lab" data-cursor="pointer" data-tooltip="Runs galfit or statmorph on your 2D image or parameters">Your data</button>
        </div>
        <div class="gf-body" id="gf-main-pane-fit" role="tabpanel" aria-labelledby="gf-main-tab-fit">
          <div class="gf-col">
            <div class="gf-panel">
              <div class="gf-panel-head">
                <span class="gf-panel-title">Data / Model / Residual (2D Cutout)</span>
                <span class="gf-status" data-gf-fit-badge></span>
              </div>
              <div class="gf-canvas-stage">
                <div class="gf-plot-skeleton" data-gf-triptych-skeleton hidden></div>
                <canvas role="img" class="gf-canvas-triptych" data-gf-triptych data-cursor="crosshair" aria-label="Galfit diagnostic plot"></canvas>
              </div>
            </div>
            <div class="gf-panel">
              <div class="gf-panel-head">
                <span class="gf-panel-title">Fitted Parametric &amp; statmorph Metrics</span>
              </div>
              <div class="gf-metrics-grid" data-gf-metrics></div>
            </div>
          </div>
          <div class="gf-col">
            <div class="gf-panel">
              <div class="gf-panel-head">
                <span class="gf-panel-title">Gini vs M<sub>20</sub> (Lotz+04/08)</span>
                <span class="gf-status" data-gf-morph-class></span>
              </div>
              <div class="gf-canvas-stage">
                <div class="gf-plot-skeleton" data-gf-gm20-skeleton hidden></div>
                <canvas role="img" class="gf-canvas-gm20" data-gf-gm20 data-cursor="crosshair" aria-label="Galfit diagnostic plot"></canvas>
              </div>
            </div>
            <div class="gf-panel" style="flex:1 1 auto;">
              <div class="gf-panel-head">
                <div class="gf-tabs" role="tablist" aria-label="Export deck format">
                  <button type="button" class="gf-tab active" id="gf-tab-feedme" role="tab" aria-selected="true" aria-controls="gf-export-tabpanel" tabindex="0" data-gf-tab="feedme" data-cursor="pointer">galfit.feedme</button>
                  <button type="button" class="gf-tab" id="gf-tab-statmorph" role="tab" aria-selected="false" aria-controls="gf-export-tabpanel" tabindex="-1" data-gf-tab="statmorph" data-cursor="pointer">run_statmorph.py</button>
                  <button type="button" class="gf-tab" id="gf-tab-bibtex" role="tab" aria-selected="false" aria-controls="gf-export-tabpanel" tabindex="-1" data-gf-tab="bibtex" data-cursor="pointer">BibTeX</button>
                </div>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="gf-btn" data-gf-copy data-cursor="pointer">Copy</button>
                  <button type="button" class="gf-btn" data-gf-download data-cursor="pointer">Download</button>
                </div>
              </div>
              <div class="gf-code-skeleton" data-gf-code-skeleton hidden></div>
              <pre class="gf-code" id="gf-export-tabpanel" role="tabpanel" aria-labelledby="gf-tab-feedme" data-gf-code></pre>
            </div>
          </div>
        </div>
        <div id="gf-main-pane-lab" class="gf-lab-pane" role="tabpanel" aria-labelledby="gf-main-tab-lab" hidden></div>
      </div>
    `;

    const rtSlot = backdrop.querySelector<HTMLElement>('[data-gf-realtools-slot]');
    if (rtSlot) {
      this.realToolsBar = new McmcSimRealToolsBar({
        toolkit: 'galfit',
        envGroup: 'sed',
        upstreamLabel: 'statmorph + photutils',
        acceptExtensions: ['.fits', '.fit', '.csv', '.tsv', '.txt', '.dat', '.ecsv'],
        uploadHint: 'FITS Image / CSV',
        extraNote: 'GALFIT binary is user-installed only (no redistribution grant); statmorph installs via sed env.',
        getParams: () => ({
          preset: this.presetId,
          include_exp_disk: this.includeExpDisk,
          psf_fwhm_px: this.psfFwhmPx,
          snr: this.snr,
          stretch: this.stretch,
          // statmorph measures the image on screen; an uploaded file wins over it.
          ...(this.lastResult && {
            inline_image: this.lastResult.data_image,
            width: this.lastResult.width,
            height: this.lastResult.height,
          }),
        }),
        getScriptExport: (upload) => {
          const script = this.buildStatmorphScript(upload);
          return script ? { filename: 'run_statmorph.py', content: script } : null;
        },
        getJsonExport: (_prov, upload, upstreamResult) => {
          const stem = upload?.filename
            ? upload.filename.replace(/\.[^.]+$/, '')
            : this.presetId;
          if (upstreamResult?.engine_mode === 'upstream' && upstreamResult.result) {
            return {
              filename: `galfit_statmorph_${stem}.json`,
              data: null,
            };
          }
          return this.lastResult
            ? { filename: `galfit_statmorph_${stem}.json`, data: this.lastResult }
            : null;
        },
        getCsvExport: (upload, upstreamResult) => {
          const stem = upload?.filename
            ? upload.filename.replace(/\.[^.]+$/, '')
            : this.presetId;
          if (upstreamResult?.engine_mode === 'upstream' && upstreamResult.result) {
            const ur = upstreamResult.result;
            const rows: Array<Array<string | number | boolean | null>> = [];
            const keys = [
              'filename',
              'source',
              'preset',
              'gini',
              'm20',
              'concentration',
              'asymmetry',
              'smoothness',
              's_g_m20',
              'is_merger',
              'morph_class',
              'sersic_n',
              'sersic_rhalf',
              'sersic_q',
              'sersic_pa_deg',
              'rpetro_circ',
              'rhalf_circ',
              'gain',
              'psf_fwhm_px',
              'flag',
            ];
            for (const k of keys) {
              if (ur[k] !== undefined && ur[k] !== null) {
                rows.push([k, ur[k] as string | number | boolean, 'upstream_statmorph']);
              }
            }
            return {
              filename: `galfit_statmorph_upstream_${stem}.csv`,
              headers: ['metric', 'value', 'source'],
              rows,
            };
          }
          if (!this.lastResult) return null;
          return {
            filename: `galfit_radial_profile_${stem}.csv`,
            headers: ['r_px', 'data_flux', 'model_flux', 'residual_flux'],
            rows: this.lastResult.radial_profile.map((pt) => [
              pt.r_px,
              pt.data_flux,
              pt.model_flux,
              pt.residual_flux,
            ]),
          };
        },
        onUploadChanged: (upload) => {
          this.handleUploadChanged(upload);
        },
        onUpstreamResult: (res) => {
          this.handleUpstreamResult(res);
        },
        onStatusChanged: (mode, label) => {
          this.activeEngineMode = mode;
          if (mode !== 'upstream') {
            this.upstreamStatmorph = null;
          }
          const pill = this.el?.querySelector<HTMLElement>('[data-gf-engine]');
          if (pill) {
            pill.textContent = label;
          }
        },
      });
      rtSlot.appendChild(this.realToolsBar.el);
    }

    return backdrop;
  }

  private bindEvents(): void {
    const root = this.el;

    const presetSel = root.querySelector<HTMLSelectElement>('[data-gf-preset]');
    const twoCompChk = root.querySelector<HTMLInputElement>('[data-gf-twocomp]');
    const psfInp = root.querySelector<HTMLInputElement>('[data-gf-psf]');
    const snrInp = root.querySelector<HTMLInputElement>('[data-gf-snr]');
    const stretchSel = root.querySelector<HTMLSelectElement>('[data-gf-stretch]');

    if (presetSel) {
      presetSel.value = this.presetId;
      presetSel.addEventListener('change', () => {
        this.presetId = presetSel.value;
        this.includeExpDisk = this.presetId === 'bulge_disk_spiral';
        if (twoCompChk) twoCompChk.checked = this.includeExpDisk;
        void this.runFit();
      });
    }
    if (twoCompChk) {
      twoCompChk.checked = this.includeExpDisk;
      twoCompChk.addEventListener('change', () => {
        this.includeExpDisk = twoCompChk.checked;
        void this.runFit();
      });
    }
    if (psfInp) {
      psfInp.addEventListener('change', () => {
        this.psfFwhmPx = Math.max(0, Math.min(10, Number(psfInp.value) || 0));
      });
    }
    if (snrInp) {
      snrInp.addEventListener('change', () => {
        this.snr = Math.max(0, Math.min(500, Number(snrInp.value) || 0));
      });
    }
    if (stretchSel) {
      stretchSel.addEventListener('change', () => {
        this.stretch = stretchSel.value as StretchMode;
        this.renderTriptych();
      });
    }

    root.querySelector<HTMLButtonElement>('[data-gf-run]')?.addEventListener('click', () => {
      void this.runFit();
    });

    root.querySelector<HTMLButtonElement>('[data-gf-popout]')?.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('toolkit', 'galfit');
      url.searchParams.set('preset', this.presetId);
      openPopoutWindow(url.toString());
    });

    root.querySelector<HTMLButtonElement>('[data-gf-close]')?.addEventListener('click', () => {
      this.close();
    });

    root.querySelectorAll<HTMLButtonElement>('[data-gf-main-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.gfMainTab as 'fit' | 'lab' | undefined;
        if (tab) this.setMainTab(tab);
      });
    });

    const exportTabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-gf-tab]'));
    exportTabs.forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.gfTab as ExportTab;
        if (!tab) return;
        this.exportTab = tab;
        syncRovingTablistState(exportTabs, (b) => b.dataset.gfTab === tab);
        const panel = root.querySelector<HTMLElement>('[data-gf-code]');
        if (panel && btn.id) {
          panel.setAttribute('aria-labelledby', btn.id);
        }
        this.renderExportCode();
      });
    });

    root.querySelector<HTMLButtonElement>('[data-gf-copy]')?.addEventListener('click', () => {
      const text = this.currentExportText();
      if (!text) return;
      const filename = this.currentExportFilename();
      void copyTextToClipboard(text).then((ok) => {
        this.opts.onNotify?.(
          ok ? 'Copied to clipboard' : 'Copy unavailable',
          ok ? filename : 'Clipboard access denied',
        );
      });
    });

    root.querySelector<HTMLButtonElement>('[data-gf-download]')?.addEventListener('click', () => {
      const text = this.currentExportText();
      if (!text) return;
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      triggerBlobDownload(blob, this.currentExportFilename());
    });
  }

  private buildStatmorphScript(upload: UploadedDatasetInspection | null): string {
    const base = this.lastResult?.run_statmorph_py ?? '';
    if (!base) return '';
    const fname = upload?.filename ?? this.uploadedDataset?.filename ?? null;
    if (!fname) return base;
    return base.replace(/['"][^'"]*_cutout\.fits['"]/, JSON.stringify(fname));
  }

  private handleUploadChanged(upload: UploadedDatasetInspection | null): void {
    this.uploadedDataset = upload;
    this.upstreamStatmorph = null;
    this.activeEngineMode = 'analytical_preview';
    if (!upload) {
      this.uploadedImage = null;
      if (this.isOpenFlag) {
        void this.runFit();
      }
      return;
    }
    this.uploadedImage = decodeUploaded2dImage(upload);
    if (this.isOpenFlag) {
      if (this.uploadedImage) {
        void this.runFit();
      } else {
        this.renderExportCode();
      }
    }
  }

  private handleUpstreamResult(res: UpstreamRunResponse): void {
    this.activeEngineMode = res.engine_mode;
    if (res.engine_mode !== 'upstream' || !res.result) {
      this.upstreamStatmorph = null;
      if (this.lastResult) this.renderAll();
      return;
    }
    const ur = res.result;
    this.upstreamStatmorph = ur;
    const asNum = (v: unknown, fallback: number): number =>
      typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    if (this.lastResult) {
      const prevSt = this.lastResult.statmorph;
      const gini = asNum(ur.gini, prevSt.gini);
      const m20 = asNum(ur.m20, prevSt.m20);
      const conc = asNum(ur.concentration, prevSt.concentration_c);
      const asym = asNum(ur.asymmetry, prevSt.asymmetry_a);
      const smooth = asNum(ur.smoothness, prevSt.smoothness_s);
      const sgm20 = asNum(ur.s_g_m20, gini + 0.14 * m20 - 0.33);
      const isMerger =
        typeof ur.is_merger === 'boolean' ? ur.is_merger : sgm20 > 0 || asym > 0.35;
      const morphClass =
        typeof ur.morph_class === 'string' && ur.morph_class.trim()
          ? ur.morph_class
          : prevSt.morph_class;
      this.lastResult = {
        ...this.lastResult,
        fitted_model: {
          ...this.lastResult.fitted_model,
          sersic: {
            ...this.lastResult.fitted_model.sersic,
            n: asNum(ur.sersic_n, this.lastResult.fitted_model.sersic.n),
            r_e: asNum(ur.sersic_rhalf, this.lastResult.fitted_model.sersic.r_e),
            q: asNum(ur.sersic_q, this.lastResult.fitted_model.sersic.q),
            pa_deg: asNum(ur.sersic_pa_deg, this.lastResult.fitted_model.sersic.pa_deg),
          },
        },
        statmorph: {
          ...prevSt,
          concentration_c: conc,
          asymmetry_a: asym,
          smoothness_s: smooth,
          gini,
          m20,
          s_g_m20: sgm20,
          is_merger: isMerger,
          morph_class: morphClass,
          r_petrosian_px: asNum(ur.rpetro_circ, prevSt.r_petrosian_px),
          r_half_px: asNum(ur.rhalf_circ, prevSt.r_half_px),
        },
      };
    }
    this.setStatus('Upstream statmorph complete');
    this.renderAll();
  }

  private currentExportText(): string {
    if (!this.lastResult) return '';
    if (this.exportTab === 'feedme') return this.lastResult.galfit_feedme;
    if (this.exportTab === 'statmorph') return this.buildStatmorphScript(this.uploadedDataset);
    return this.lastResult.bibtex;
  }

  private currentExportFilename(): string {
    if (this.exportTab === 'feedme') return 'galfit.feedme';
    if (this.exportTab === 'statmorph') return 'run_statmorph.py';
    return 'galfit_statmorph.bib';
  }

  private setStatus(msg: string): void {
    const el = this.el.querySelector<HTMLElement>('[data-gf-status]');
    if (el) el.textContent = msg;
  }

  private async probeExternalBridge(): Promise<void> {
    const pill = this.el.querySelector<HTMLElement>('[data-gf-engine]');
    if (!pill) return;
    this.statusAbortController?.abort();
    const controller = new AbortController();
    this.statusAbortController = controller;
    try {
      const res = await fetch(`${API_BASE}/api/toolkits/galfit/status`, {
        signal: controller.signal,
      });
      if (!res.ok || controller.signal.aborted || !this.isOpenFlag) return;
      const status = (await res.json()) as ExternalMorphologyBridgeStatus;
      if (controller.signal.aborted || !this.isOpenFlag) return;
      this.bridgeChecked = true;
      if (this.activeEngineMode === 'upstream') return;
      if (status.engine_mode === 'dual_engine') {
        const parts: string[] = [];
        if (status.galfit_available) parts.push('GALFIT');
        if (status.statmorph_available) parts.push('statmorph');
        setDetectedOnlyBadge(pill, parts.join(', '));
      } else {
        pill.textContent = 'Analytical Preview';
        pill.dataset.tooltip = status.install_hint;
      }
    } catch {
      // Offline / static preview or aborted: keep Native Rust default
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
    }
  }

  private setColdLoading(active: boolean): void {
    const triptychSkel = this.el.querySelector<HTMLElement>('[data-gf-triptych-skeleton]');
    if (triptychSkel) {
      if (active) {
        triptychSkel.hidden = false;
        triptychSkel.innerHTML = renderSkeletonCardStack({
          label: 'Fitting 2D GALFIT cutout and residual model',
          cards: [
            { titleWidth: 44, lineWidths: [92, 84, 74] },
            { titleWidth: 36, lineWidths: [68], compact: true },
          ],
        });
      } else {
        triptychSkel.hidden = true;
        triptychSkel.innerHTML = '';
      }
    }

    const gm20Skel = this.el.querySelector<HTMLElement>('[data-gf-gm20-skeleton]');
    if (gm20Skel) {
      if (active) {
        gm20Skel.hidden = false;
        gm20Skel.innerHTML = renderSkeletonCardStack({
          label: 'Computing Gini-M20 morphological diagnostics',
          cards: [{ titleWidth: 42, lineWidths: [86, 72], compact: true }],
        });
      } else {
        gm20Skel.hidden = true;
        gm20Skel.innerHTML = '';
      }
    }

    const metricsGrid = this.el.querySelector<HTMLElement>('[data-gf-metrics]');
    if (metricsGrid) {
      if (active) {
        metricsGrid.innerHTML = renderSkeletonCardStack({
          label: 'Computing GALFIT and statmorph metrics',
          className: 'gf-metrics-skeleton',
          cards: [{ titleWidth: 46, lineWidths: [84, 68], compact: true }],
        });
      } else if (metricsGrid.innerHTML.includes('cgs-skeleton-stack')) {
        metricsGrid.innerHTML = '';
      }
    }

    const codeSkel = this.el.querySelector<HTMLElement>('[data-gf-code-skeleton]');
    const codePre = this.el.querySelector<HTMLElement>('[data-gf-code]');
    if (codeSkel) {
      if (active) {
        codeSkel.hidden = false;
        codeSkel.innerHTML = renderSkeletonLines({
          label: 'Generating GALFIT feedme and statmorph export script',
          widths: [68, 90, 82, 64],
          includeTitle: true,
        });
      } else {
        codeSkel.hidden = true;
        codeSkel.innerHTML = '';
      }
    }
    if (codePre) {
      codePre.hidden = active;
    }
  }

  private async runFit(): Promise<void> {
    this.fitAbortController?.abort();
    const controller = new AbortController();
    this.fitAbortController = controller;
    const reqGen = ++this.fitRequestGen;
    this.setStatus('Fitting 2D model...');
    if (!this.lastResult && !this.upstreamStatmorph) {
      this.setColdLoading(true);
    }

    try {
      const payload = this.uploadedImage
        ? {
            image: this.uploadedImage.image,
            width: this.uploadedImage.width,
            height: this.uploadedImage.height,
            object_name: this.uploadedImage.filename,
            psf_fwhm_px: this.psfFwhmPx,
            snr: 0,
            include_exp_disk: this.includeExpDisk,
            max_iter: 40,
          }
        : {
            preset: this.presetId,
            width: 64,
            height: 64,
            psf_fwhm_px: this.psfFwhmPx,
            snr: this.snr,
            include_exp_disk: this.includeExpDisk,
            max_iter: 40,
          };
      const res = await fetch(`${API_BASE}/api/toolkits/galfit/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(payload),
      });
      if (reqGen !== this.fitRequestGen || !this.isOpenFlag) return;
      if (!res.ok) {
        const err = await res.text();
        throw new Error(err || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as GalfitToolkitResponse;
      if (reqGen !== this.fitRequestGen || !this.isOpenFlag) return;
      this.lastResult = data;
      if (data.engine_mode === 'upstream' && data.upstream_result) {
        this.handleUpstreamResult({
          engine_mode: 'upstream',
          upstream_available: true,
          env_group: data.env_group ?? 'sed',
          packages: [],
          warnings: [],
          result: data.upstream_result,
        });
      } else {
        this.activeEngineMode = 'analytical_preview';
        this.upstreamStatmorph = null;
      }
      this.setStatus(
        this.lastResult.fit_stats.converged
          ? `Converged (${this.lastResult.fit_stats.iterations} iter)`
          : `Stalled / max iter (${this.lastResult.fit_stats.iterations})`,
      );
      this.renderAll();
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError')
      ) {
        return;
      }
      if (reqGen !== this.fitRequestGen || !this.isOpenFlag) return;
      this.setColdLoading(false);
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Fit error: ${msg}`);
      this.opts.onNotify?.('GALFIT fit failed', msg);
    } finally {
      if (reqGen === this.fitRequestGen && this.fitAbortController === controller) {
        this.fitAbortController = null;
      }
    }
  }

  private renderAll(): void {
    this.setColdLoading(false);
    this.renderMetrics();
    this.renderTriptych();
    this.renderGiniM20();
    this.renderExportCode();
  }

  private renderMetrics(): void {
    const r = this.lastResult;
    const grid = this.el.querySelector<HTMLElement>('[data-gf-metrics]');
    const badge = this.el.querySelector<HTMLElement>('[data-gf-fit-badge]');
    const mClass = this.el.querySelector<HTMLElement>('[data-gf-morph-class]');
    if (!grid) return;

    if (!r && this.upstreamStatmorph) {
      const ur = this.upstreamStatmorph;
      const numVal = (v: unknown): number => (typeof v === 'number' ? v : Number.NaN);
      if (badge) {
        badge.textContent = `Upstream statmorph\u2003flag = ${String(ur.flag ?? 0)}`;
      }
      if (mClass && typeof ur.morph_class === 'string') {
        mClass.textContent = ur.morph_class;
      }
      const items: Array<{ k: string; v: string }> = [
        { k: 'Sérsic n (statmorph)', v: fmtFinite(numVal(ur.sersic_n), 2) },
        { k: 'R<sub>e</sub> (px)', v: fmtFinite(numVal(ur.sersic_rhalf), 2) },
        { k: 'Concentration C', v: fmtFinite(numVal(ur.concentration), 2) },
        { k: 'Asymmetry A', v: fmtFinite(numVal(ur.asymmetry), 3) },
        { k: 'Smoothness S', v: fmtFinite(numVal(ur.smoothness), 3) },
        { k: 'Gini G', v: fmtFinite(numVal(ur.gini), 3) },
        { k: 'M<sub>20</sub>', v: fmtFinite(numVal(ur.m20), 3) },
        { k: 'S(G, M<sub>20</sub>)', v: fmtFinite(numVal(ur.s_g_m20), 3) },
        { k: 'r<sub>P</sub> (px)', v: fmtFinite(numVal(ur.rpetro_circ), 1) },
      ];
      grid.innerHTML = items
        .map(
          (it) =>
            `<div class="gf-metric"><div class="gf-metric-k">${it.k}</div><div class="gf-metric-v">${escapeHtml(it.v)}</div></div>`,
        )
        .join('');
      return;
    }

    if (!r) return;

    const s = r.fitted_model.sersic;
    const d = r.fitted_model.exp_disk;
    const u = r.uncertainties;
    const st = r.statmorph;
    const fs = r.fit_stats;

    if (badge) {
      const modeTag = this.activeEngineMode === 'upstream' ? '\u2003Upstream statmorph' : '';
      badge.innerHTML = `χ²<sub>ν</sub> = ${fmtFinite(fs.reduced_chi2, 2)}\u2003B/T = ${fmtFinite(fs.bulge_to_total, 2)}${modeTag}`;
    }
    if (mClass) {
      mClass.textContent = st.morph_class;
    }

    const items: Array<{ k: string; v: string }> = [
      { k: 'Sérsic n', v: `${fmtFinite(s.n, 2)} ± ${fmtFinite(u.n, 2)}` },
      { k: 'R<sub>e</sub> (px)', v: `${fmtFinite(s.r_e, 2)} ± ${fmtFinite(u.r_e, 2)}` },
      { k: 'Axis Ratio q', v: `${fmtFinite(s.q, 2)} ± ${fmtFinite(u.q, 2)}` },
      { k: 'PA (°)', v: `${fmtFinite(s.pa_deg, 1)} ± ${fmtFinite(u.pa_deg, 1)}` },
      { k: 'm<sub>tot</sub> (AB)', v: `${fmtFinite(s.m_tot, 2)} ± ${fmtFinite(u.m_tot, 2)}` },
      { k: 'Concentration C', v: fmtFinite(st.concentration_c, 2) },
      { k: 'Asymmetry A', v: fmtFinite(st.asymmetry_a, 3) },
      { k: 'Smoothness S', v: fmtFinite(st.smoothness_s, 3) },
      { k: 'Gini G', v: fmtFinite(st.gini, 3) },
      { k: 'M<sub>20</sub>', v: fmtFinite(st.m20, 3) },
      { k: 'S(G, M<sub>20</sub>)', v: fmtFinite(st.s_g_m20, 3) },
      { k: 'r<sub>P</sub> (px)', v: fmtFinite(st.r_petrosian_px, 1) },
    ];
    if (d) {
      items.push(
        { k: 'Disk R<sub>s</sub> (px)', v: fmtFinite(d.r_s, 2) },
        { k: 'Disk m<sub>tot</sub> (AB)', v: fmtFinite(d.m_tot, 2) },
        { k: 'Disk q', v: fmtFinite(d.q, 2) },
        { k: 'Disk PA (°)', v: fmtFinite(d.pa_deg, 1) },
      );
    }

    grid.innerHTML = items
      .map(
        (it) =>
          `<div class="gf-metric"><div class="gf-metric-k">${it.k}</div><div class="gf-metric-v">${escapeHtml(it.v)}</div></div>`,
      )
      .join('');
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#gf-main-pane-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('galfit', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setMainTab('fit'),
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

  private setMainTab(tab: 'fit' | 'lab'): void {
    this.mainTab = tab;
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-gf-main-tab]'));
    tabs.forEach((b) => b.classList.toggle('active', b.dataset.gfMainTab === tab));
    syncRovingTablistState(tabs, (b) => b.dataset.gfMainTab === tab);
    const isLab = tab === 'lab';
    const body = this.el.querySelector<HTMLElement>('#gf-main-pane-fit');
    const labPane = this.el.querySelector<HTMLElement>('#gf-main-pane-lab');
    const rtSlot = this.el.querySelector<HTMLElement>('[data-gf-realtools-slot]');
    const enginePill = this.el.querySelector<HTMLElement>('[data-gf-engine]');
    if (body) {
      body.classList.toggle('gf-body-lab', isLab);
      body.hidden = isLab;
    }
    if (labPane) labPane.hidden = !isLab;
    if (rtSlot) rtSlot.hidden = isLab;
    if (enginePill) enginePill.hidden = isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.lastResult || this.upstreamStatmorph) {
      this.renderTriptych();
      this.renderGiniM20();
    }
  }

  private renderTriptych(): void {
    if (this.mainTab === 'lab') return;
    const r = this.lastResult;
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-gf-triptych]');
    if (!r || !canvas) return;

    const setup = prepareHiDpiCanvas(canvas, {
      minSize: 16,
      minW: 480,
      minH: 220,
      fallbackW: 720,
      fallbackH: 250,
    });
    if (!setup) return;
    const { ctx, w: cssW, h: cssH } = setup;

    ctx.fillStyle = '#080b10';
    ctx.fillRect(0, 0, cssW, cssH);

    if (!isValidImageDataDimensions(r.width, r.height)) return;

    const pad = 12;
    const topLabelH = 22;
    const panelSize = Math.floor(Math.min((cssW - pad * 4) / 3, cssH - topLabelH - pad));
    const startX = Math.floor((cssW - (panelSize * 3 + pad * 2)) * 0.5);
    const startY = topLabelH;

    const sky = r.fitted_model.sky_level;
    let vmax = 1e-6;
    for (let i = 0; i < r.data_image.length; i++) {
      const v = r.data_image[i] - sky;
      if (v > vmax) vmax = v;
    }
    let resMax = 1e-6;
    for (let i = 0; i < r.residual_image.length; i++) {
      const a = Math.abs(r.residual_image[i]);
      if (a > resMax) resMax = a;
    }

    const panels: Array<{ title: string; pixels: number[]; diverging: boolean }> = [
      { title: 'Data Cutout', pixels: r.data_image, diverging: false },
      { title: 'GALFIT Model', pixels: r.model_image, diverging: false },
      { title: 'Residual (Data - Model)', pixels: r.residual_image, diverging: true },
    ];

    const off = document.createElement('canvas');
    off.width = r.width;
    off.height = r.height;
    const offCtx = off.getContext('2d');
    if (!offCtx) return;

    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';

    panels.forEach((panel, idx) => {
      const px = startX + idx * (panelSize + pad);
      ctx.fillStyle = '#d7e3f0';
      ctx.fillText(panel.title, px + panelSize * 0.5, 15);

      const imgData = offCtx.createImageData(r.width, r.height);
      const buf = imgData.data;
      for (let y = 0; y < r.height; y++) {
        // Flip y so North (+y) is up
        const srcRow = (r.height - 1 - y) * r.width;
        const dstRow = y * r.width;
        for (let x = 0; x < r.width; x++) {
          const val = panel.pixels[srcRow + x];
          let rgb: [number, number, number];
          if (panel.diverging) {
            rgb = divergingColor(val / resMax);
          } else {
            const t = stretchValue(val - sky, 0, vmax, this.stretch);
            rgb = viridisColor(t);
          }
          const o = (dstRow + x) * 4;
          buf[o] = rgb[0];
          buf[o + 1] = rgb[1];
          buf[o + 2] = rgb[2];
          buf[o + 3] = 255;
        }
      }
      offCtx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, px, startY, panelSize, panelSize);

      // Subtle border
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, startY + 0.5, panelSize - 1, panelSize - 1);

      // Centroid crosshair on Data and Model panels
      if (!panel.diverging) {
        const cx = px + (r.fitted_model.sersic.x0 / Math.max(1, r.width - 1)) * panelSize;
        const cy = startY + (1 - r.fitted_model.sersic.y0 / Math.max(1, r.height - 1)) * panelSize;
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx - 5, cy);
        ctx.lineTo(cx + 5, cy);
        ctx.moveTo(cx, cy - 5);
        ctx.lineTo(cx, cy + 5);
        ctx.stroke();
      }
    });
  }

  private renderGiniM20(): void {
    if (this.mainTab === 'lab') return;
    const r = this.lastResult;
    const ur = this.upstreamStatmorph;
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-gf-gm20]');
    if ((!r && !ur) || !canvas) return;
    const activeM20 = r
      ? r.statmorph.m20
      : typeof ur?.m20 === 'number' && Number.isFinite(ur.m20)
        ? ur.m20
        : -2.0;
    const activeGini = r
      ? r.statmorph.gini
      : typeof ur?.gini === 'number' && Number.isFinite(ur.gini)
        ? ur.gini
        : 0.5;
    const activeIsMerger = r ? r.statmorph.is_merger : Boolean(ur?.is_merger);

    const isLight = store.get().theme === 'light';
    const setup = prepareHiDpiCanvas(canvas, {
      minSize: 16,
      minW: 300,
      minH: 190,
      fallbackW: 420,
      fallbackH: 215,
    });
    if (!setup) return;
    const { ctx, w: cssW, h: cssH } = setup;

    ctx.fillStyle = isLight ? '#f5f7fa' : '#080b10';
    ctx.fillRect(0, 0, cssW, cssH);

    const ml = 46;
    const mr = 14;
    const mt = 14;
    const mb = 32;
    const pw = cssW - ml - mr;
    const ph = cssH - mt - mb;

    // X: M20 from -0.6 (left) to -3.0 (right, standard Lotz+08 convention)
    const m20Left = -0.6;
    const m20Right = -3.0;
    const gMin = 0.3;
    const gMax = 0.82;

    const toX = (m20: number): number => ml + ((m20 - m20Left) / (m20Right - m20Left)) * pw;
    const toY = (g: number): number => mt + ((gMax - g) / (gMax - gMin)) * ph;

    // Grid
    ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.1)' : 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    for (const mTick of [-1.0, -1.5, -2.0, -2.5]) {
      const x = toX(mTick);
      ctx.beginPath();
      ctx.moveTo(x, mt);
      ctx.lineTo(x, mt + ph);
      ctx.stroke();
    }
    for (const gTick of [0.4, 0.5, 0.6, 0.7]) {
      const y = toY(gTick);
      ctx.beginPath();
      ctx.moveTo(ml, y);
      ctx.lineTo(ml + pw, y);
      ctx.stroke();
    }

    // Lotz+08 merger boundary: G = -0.14 * M20 + 0.33
    ctx.strokeStyle = '#f97316';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(toX(m20Left), toY(-0.14 * m20Left + 0.33));
    ctx.lineTo(toX(m20Right), toY(-0.14 * m20Right + 0.33));
    ctx.stroke();
    ctx.setLineDash([]);

    // E/S0 vs Disk boundary: G = 0.14 * M20 + 0.80 (Lotz+08)
    ctx.strokeStyle = isLight ? '#0369a1' : '#38bdf8';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(toX(-1.67), toY(0.14 * -1.67 + 0.80));
    ctx.lineTo(toX(m20Right), toY(0.14 * m20Right + 0.80));
    ctx.stroke();
    ctx.setLineDash([]);

    // Region labels (no raw LaTeX)
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillStyle = '#f97316';
    ctx.textAlign = 'left';
    ctx.fillText('Mergers', ml + 8, mt + 14);
    ctx.fillStyle = isLight ? '#0369a1' : '#38bdf8';
    ctx.textAlign = 'right';
    ctx.fillText('E / S0', ml + pw - 8, mt + 28);
    ctx.fillStyle = isLight ? '#475569' : '#94a3b8';
    ctx.fillText('Disk / Spiral', ml + pw - 8, mt + ph - 10);

    // Axes border
    ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.35)' : 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ml, mt, pw, ph);

    // Axis ticks & labels
    ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const mTick of [-1.0, -1.5, -2.0, -2.5]) {
      ctx.fillText(mTick.toFixed(1), toX(mTick), mt + ph + 13);
    }
    ctx.fillText('M₂₀', ml + pw * 0.5, cssH - 4);

    ctx.textAlign = 'right';
    for (const gTick of [0.4, 0.5, 0.6, 0.7]) {
      ctx.fillText(gTick.toFixed(1), ml - 6, toY(gTick) + 3);
    }
    ctx.save();
    ctx.translate(12, mt + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Gini (G)', 0, 0);
    ctx.restore();

    // Active galaxy point
    const gx = Math.max(ml + 4, Math.min(ml + pw - 4, toX(activeM20)));
    const gy = Math.max(mt + 4, Math.min(mt + ph - 4, toY(activeGini)));
    ctx.fillStyle = activeIsMerger ? '#ef4444' : '#22c55e';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(gx, gy, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  private renderExportCode(): void {
    const el = this.el.querySelector<HTMLElement>('[data-gf-code]');
    if (!el) return;
    el.textContent = this.currentExportText();
  }
}
