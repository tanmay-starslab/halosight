import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { isValidImageDataDimensions } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { getPlotTheme } from '../utils/plotTheme';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  McmcSimRealToolsBar,
  type EngineProvenanceMode,
  type UploadedDatasetInspection,
  type UpstreamRunResponse,
} from '../lib/mcmcSimRealTools';
export type EazySepTabId = 'eazy' | 'sextractor' | 'exports' | 'lab';
export type EazyPresetId =
  | 'jwst_highz_dropout'
  | 'cosmos_lbg_z3'
  | 'quiescent_balmer_z1_8'
  | 'dusty_starburst_z2_4'
  | 'local_starforming_z0_4';
export type SepViewMode = 'sub' | 'raw' | 'segmap';
export type ExportDocId = 'zphot_param' | 'default_sex' | 'run_sep_py' | 'bibtex';

interface EazyPzPoint {
  z: number;
  chi2: number;
  p_z: number;
  cdf: number;
}

interface EazyBandFit {
  band: string;
  lambda_um: number;
  flux_obs_ujy: number;
  flux_err_ujy: number;
  flux_model_ujy: number;
  residual_sigma: number;
}

interface EazyTemplateWeight {
  name: string;
  weight: number;
  fraction: number;
}

interface EazyResult {
  preset: string;
  z_true_ref: number | null;
  z_peak: number;
  z_med: number;
  z_16: number;
  z_84: number;
  odds: number;
  chi2_min: number;
  chi2_red: number;
  pz_integral: number;
  pz_curve: EazyPzPoint[];
  band_fits: EazyBandFit[];
  template_weights: EazyTemplateWeight[];
}

interface ExtractedSource {
  id: number;
  x: number;
  y: number;
  a_px: number;
  b_px: number;
  theta_deg: number;
  ellipticity: number;
  kron_radius: number;
  kron_a_px: number;
  kron_b_px: number;
  flux_auto: number;
  fluxerr_auto: number;
  mag_auto: number;
  half_light_radius_px: number;
  iso_area_px: number;
  peak_flux: number;
  peak_snr: number;
  deblended: boolean;
  flags: number;
}

interface SextractorResult {
  width: number;
  height: number;
  global_back: number;
  global_rms: number;
  mesh_nx: number;
  mesh_ny: number;
  mesh_back: number[];
  mesh_rms: number[];
  image: number[];
  background_2d: number[];
  sub_image: number[];
  segmap: number[];
  sources: ExtractedSource[];
  n_detected: number;
  n_deblended: number;
}

interface EngineCapability {
  name: string;
  available: boolean;
  binary_or_module: string;
  version_hint: string | null;
}

interface ExternalEngineProbe {
  native_rust_ready: boolean;
  eazy_cli: EngineCapability;
  eazy_py: EngineCapability;
  sextractor_cli: EngineCapability;
  sep_python: EngineCapability;
}

interface EngineExecutionInfo {
  requested_mode: string;
  active_engine: string;
  fallback_reason: string | null;
  probe: ExternalEngineProbe;
}

interface EazySextractorExports {
  zphot_param: string;
  default_sex: string;
  run_sep_py: string;
  bibtex: string;
}

interface EazySextractorResponse {
  engine?: EngineExecutionInfo;
  eazy: EazyResult;
  sextractor: SextractorResult;
  exports: EazySextractorExports;
}

export interface EazySextractorToolkitModalOptions {
  onNotify?: (msg: string, sub?: string) => void;
}

const EAZY_PRESETS: readonly { id: EazyPresetId; label: string }[] = [
  { id: 'jwst_highz_dropout', label: 'JWST Dropout (z = 8.5)' },
  { id: 'cosmos_lbg_z3', label: 'COSMOS LBG (z = 3.2)' },
  { id: 'quiescent_balmer_z1_8', label: 'Quiescent Balmer (z = 1.8)' },
  { id: 'dusty_starburst_z2_4', label: 'Dusty Starburst (z = 2.4)' },
  { id: 'local_starforming_z0_4', label: 'Local Disk (z = 0.4)' },
];function fmtNum(v: number, digits = 2): string {
  return Number.isFinite(v) ? v.toFixed(digits) : '--';
}

export function formatEazyEngineLabel(activeEngine: string): string {
  switch (activeEngine) {
    case 'native_rust':
      return 'Native Rust Core';
    case 'eazy_cli':
      return 'EAZY CLI';
    case 'eazy_py':
      return 'eazy-py';
    case 'sextractor_cli':
      return 'SExtractor CLI';
    case 'sep_python':
      return 'SEP (Python)';
    default:
      return activeEngine || 'Native Rust Core';
  }
}

export function parseFiniteInput(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallback;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function clampNum(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export interface UploadedPhotometryBand {
  band: string;
  lambda_um: number;
  flux_ujy: number;
  flux_err_ujy: number;
}

/**
 * Parse broadband photometry rows from an uploaded tabular catalog (CSV/TSV/DAT/ECSV/CAT).
 */
export function parseUploadedPhotometryBands(
  upload: UploadedDatasetInspection | null,
): UploadedPhotometryBand[] {
  if (!upload) return [];
  const ext = upload.filename.slice(upload.filename.lastIndexOf('.')).toLowerCase();
  if (ext === '.fits' || ext === '.fit') return [];

  let rows: string[][] = [];
  if (upload.contentBase64) {
    try {
      const text = atob(upload.contentBase64);
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('#'));
      if (lines.length >= 2) {
        const delim = lines[0].includes(',') ? ',' : lines[0].includes('\t') ? '\t' : null;
        rows = lines.map((ln) =>
          delim ? ln.split(delim).map((c) => c.trim()) : ln.split(/\s+/),
        );
      }
    } catch {
      rows = [];
    }
  }
  if (rows.length < 2 && upload.columns.length > 0 && upload.preview_rows.length > 0) {
    rows = [
      upload.columns,
      ...upload.preview_rows.map((r) => upload.columns.map((c) => String(r[c] ?? ''))),
    ];
  }
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const findCol = (cands: readonly string[]): number => {
    for (const c of cands) {
      const exact = headers.indexOf(c);
      if (exact >= 0) return exact;
    }
    for (let i = 0; i < headers.length; i++) {
      for (const c of cands) {
        if (headers[i].includes(c)) return i;
      }
    }
    return -1;
  };

  const bandCol = findCol(['band', 'filter', 'filter_name', 'name']);
  const lamCol = findCol(['lambda_um', 'wavelength_um', 'lambda', 'wavelength', 'lam_um', 'wave']);
  const fluxCol = findCol(['flux_ujy', 'fnu_ujy', 'flux', 'fnu', 'f_nu']);
  const errCol = findCol(['flux_err_ujy', 'flux_err', 'fnu_err', 'ferr', 'err', 'sigma']);
  if (lamCol < 0 || fluxCol < 0) return [];

  const out: UploadedPhotometryBand[] = [];
  for (let i = 1; i < rows.length && out.length < 64; i++) {
    const r = rows[i];
    if (Math.max(lamCol, fluxCol) >= r.length) continue;
    let lam = Number(r[lamCol]);
    const flux = Number(r[fluxCol]);
    if (!Number.isFinite(lam) || !Number.isFinite(flux) || lam <= 0) continue;
    if (lam > 100) lam *= 1e-4; // Angstroms -> microns
    const rawErr = errCol >= 0 && errCol < r.length ? Number(r[errCol]) : NaN;
    const err = Number.isFinite(rawErr) && rawErr > 0 ? rawErr : Math.max(Math.abs(flux) * 0.05, 1e-3);
    const bandName =
      bandCol >= 0 && bandCol < r.length && r[bandCol].trim().length > 0
        ? r[bandCol].trim()
        : `B${out.length + 1}`;
    out.push({ band: bandName, lambda_um: lam, flux_ujy: flux, flux_err_ujy: err });
  }
  return out;
}

/**
 * Linearly interpolate p(z) at an arbitrary redshift z along a sorted pz_curve.
 */
export function interpolatePzAt(pts: readonly EazyPzPoint[], z: number): number {
  if (!pts.length) return 0;
  if (z <= pts[0].z) return pts[0].p_z;
  if (z >= pts[pts.length - 1].z) return pts[pts.length - 1].p_z;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].z >= z) {
      const a = pts[i - 1];
      const b = pts[i];
      const span = b.z - a.z;
      const t = span > 1e-12 ? (z - a.z) / span : 0;
      return a.p_z + t * (b.p_z - a.p_z);
    }
  }
  return pts[pts.length - 1].p_z;
}

/**
 * Build the [z_16, z_84] 68% CI curve samples with interpolated endpoints so narrow CIs
 * falling strictly between two grid points are still shaded accurately.
 */
export function buildPzCiSegment(
  pts: readonly EazyPzPoint[],
  z16: number,
  z84: number,
): Array<{ z: number; p_z: number }> {
  if (!pts.length || !Number.isFinite(z16) || !Number.isFinite(z84)) return [];
  const lo = Math.max(pts[0].z, Math.min(z16, z84));
  const hi = Math.min(pts[pts.length - 1].z, Math.max(z16, z84));
  if (hi <= lo) return [];
  const seg: Array<{ z: number; p_z: number }> = [{ z: lo, p_z: interpolatePzAt(pts, lo) }];
  for (const pt of pts) {
    if (pt.z > lo && pt.z < hi) {
      seg.push({ z: pt.z, p_z: pt.p_z });
    }
  }
  seg.push({ z: hi, p_z: interpolatePzAt(pts, hi) });
  return seg;
}

/**
 * Return a wavelength-sorted copy of SED band fits for monotonic polyline rendering.
 */
export function sortBandFitsByWavelength<T extends { lambda_um: number }>(bands: readonly T[]): T[] {
  return [...bands].sort((a, b) => a.lambda_um - b.lambda_um);
}

function prepCanvas(
  canvas: HTMLCanvasElement,
): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 16 || rect.height < 16) return null;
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

export { ensureStyles as ensureEazySextractorStyles };

function ensureStyles(): void {
  if (document.getElementById('cgs-eazy-sep-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-eazy-sep-styles';
  style.textContent = `
.ezs-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  background: rgba(8, 10, 14, 0.72);
  backdrop-filter: blur(8px);
  display: none;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.ezs-backdrop.open { display: flex; }
.ezs-dialog {
  width: min(1120px, 96vw);
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-surface, #14171f);
  color: var(--text-primary, #eef1f6);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  border-radius: 12px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
  overflow: hidden;
  font-family: ${UI_SANS};
}
[data-theme='light'] .ezs-dialog {
  background: #ffffff;
  color: #111318;
  border-color: rgba(17, 19, 24, 0.18);
}
.ezs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
}
.ezs-title-wrap { display: flex; flex-direction: column; gap: 2px; }
.ezs-title { font-size: 15px; font-weight: 600; margin: 0; }
.ezs-subtitle { font-size: 12px; color: var(--text-secondary, #9ca3af); margin: 0; }
[data-theme='light'] .ezs-subtitle { color: #4b5563; }
.ezs-header-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ezs-engine-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  font-family: ${UI_MONO};
  background: rgba(56, 189, 248, 0.14);
  border: 1px solid rgba(56, 189, 248, 0.35);
  color: #bae6fd;
  white-space: nowrap;
}
[data-theme='light'] .ezs-engine-badge {
  background: #e0f2fe;
  border-color: #0369a1;
  color: #0c4a6e;
}
.ezs-engine-badge.is-fallback {
  background: rgba(245, 158, 11, 0.16);
  border-color: rgba(245, 158, 11, 0.45);
  color: #fde68a;
}
[data-theme='light'] .ezs-engine-badge.is-fallback {
  background: #fef3c7;
  border-color: #b45309;
  color: #78350f;
}
.ezs-engine-notice {
  margin: 0;
  padding: 8px 18px;
  font-size: 12px;
  line-height: 1.4;
  background: rgba(245, 158, 11, 0.14);
  border-bottom: 1px solid rgba(245, 158, 11, 0.35);
  color: #fde68a;
}
[data-theme='light'] .ezs-engine-notice {
  background: #fef3c7;
  border-bottom-color: rgba(180, 83, 9, 0.35);
  color: #78350f;
}
.ezs-engine-notice[hidden] { display: none; }
.ezs-tabs {
  display: flex;
  gap: 4px;
  background: rgba(255, 255, 255, 0.05);
  padding: 3px;
  border-radius: 8px;
}
[data-theme='light'] .ezs-tabs { background: rgba(17, 19, 24, 0.06); }
.ezs-tab {
  border: none;
  background: transparent;
  color: var(--text-secondary, #b7bfcc);
  font-size: 12px;
  font-weight: 500;
  padding: 6px 12px;
  min-height: 28px;
  min-width: 24px;
  border-radius: 6px;
  cursor: pointer;
}
[data-theme='light'] .ezs-tab { color: #374151; }
.ezs-tab.active {
  background: var(--accent-primary, #0277bd);
  color: #ffffff;
  font-weight: 600;
}
[data-theme='light'] .ezs-tab.active {
  background: #0369a1;
  color: #ffffff;
}
.ezs-close {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.16));
  background: transparent;
  color: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.ezs-close:hover { background: rgba(255, 255, 255, 0.08); }
[data-theme='light'] .ezs-close { border-color: rgba(17, 19, 24, 0.2); }
[data-theme='light'] .ezs-close:hover { background: rgba(17, 19, 24, 0.06); }
.ezs-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ezs-body[hidden] { display: none; }
.ezs-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.10));
}
[data-theme='light'] .ezs-controls {
  background: #f8f8f5;
  border-color: rgba(17, 19, 24, 0.12);
}
.ezs-field { display: flex; flex-direction: column; gap: 4px; font-size: 11px; }
.ezs-field label { color: var(--text-secondary, #b7bfcc); font-weight: 500; }
[data-theme='light'] .ezs-field label { color: #374151; }
.ezs-field select, .ezs-field input[type='number'] {
  min-height: 28px;
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.18));
  background: var(--bg-canvas, #0d1016);
  color: inherit;
  font-size: 12px;
  font-family: ${UI_MONO};
}
[data-theme='light'] .ezs-field select,
[data-theme='light'] .ezs-field input[type='number'] {
  background: #ffffff;
  border-color: rgba(17, 19, 24, 0.24);
  color: #111318;
}
.ezs-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  font-size: 12px;
  cursor: pointer;
}
.ezs-btn {
  min-height: 28px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.20));
  background: rgba(56, 189, 248, 0.16);
  color: #e0f2fe;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.ezs-btn:hover { background: rgba(56, 189, 248, 0.26); }
[data-theme='light'] .ezs-btn {
  background: #0369a1;
  color: #ffffff;
  border-color: #0369a1;
}
[data-theme='light'] .ezs-btn:hover { background: #075985; }
.ezs-btn-sec {
  background: transparent;
  color: inherit;
}
[data-theme='light'] .ezs-btn-sec {
  background: #ffffff;
  color: #111318;
  border-color: rgba(17, 19, 24, 0.24);
}
.ezs-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 10px;
}
.ezs-kpi-skeleton {
  grid-column: 1 / -1;
}
.ezs-kpi {
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.10));
}
[data-theme='light'] .ezs-kpi {
  background: #f8f8f5;
  border-color: rgba(17, 19, 24, 0.12);
}
.ezs-kpi-label { font-size: 11px; color: var(--text-secondary, #9ca3af); }
[data-theme='light'] .ezs-kpi-label { color: #4b5563; }
.ezs-kpi-val { font-size: 16px; font-weight: 600; font-family: ${UI_MONO}; margin-top: 2px; }
.ezs-plots-2col {
  display: grid;
  grid-template-columns: 1.3fr 1fr;
  gap: 14px;
}
@media (max-width: 860px) { .ezs-plots-2col { grid-template-columns: 1fr; } }
.ezs-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.10));
}
[data-theme='light'] .ezs-card {
  background: #ffffff;
  border-color: rgba(17, 19, 24, 0.14);
}
.ezs-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
}
.ezs-canvas {
  width: 100%;
  height: 280px;
  display: block;
  border-radius: 6px;
}
.ezs-canvas-sq {
  width: 100%;
  height: 360px;
  display: block;
  border-radius: 6px;
  cursor: crosshair;
}
.ezs-table-wrap {
  max-height: 360px;
  overflow: auto;
  border-radius: 6px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.10));
}
[data-theme='light'] .ezs-table-wrap { border-color: rgba(17, 19, 24, 0.14); }
.ezs-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
  font-family: ${UI_MONO};
}
.ezs-table th, .ezs-table td {
  padding: 6px 8px;
  text-align: right;
  border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
}
.ezs-table th {
  position: sticky;
  top: 0;
  background: var(--bg-surface, #181c26);
  color: var(--text-secondary, #b7bfcc);
  font-family: ${UI_SANS};
  font-weight: 600;
}
[data-theme='light'] .ezs-table th {
  background: #f3f4f6;
  color: #1f2937;
}
.ezs-table tr { cursor: pointer; }
.ezs-table tbody tr:hover { background: rgba(56, 189, 248, 0.10); }
.ezs-table tbody tr.selected { background: rgba(56, 189, 248, 0.22); }
[data-theme='light'] .ezs-table tbody tr.selected { background: rgba(3, 105, 161, 0.14); }
.ezs-code {
  margin: 0;
  padding: 12px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.28);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.10));
  font-family: ${UI_MONO};
  font-size: 11.5px;
  line-height: 1.5;
  overflow: auto;
  max-height: 360px;
  white-space: pre;
}
[data-theme='light'] .ezs-code {
  background: #f8f8f5;
  border-color: rgba(17, 19, 24, 0.14);
  color: #111318;
}
.ezs-status {
  font-size: 12px;
  color: var(--text-secondary, #9ca3af);
}
.ezs-status.error { color: #f87171; }
[data-theme='light'] .ezs-status.error { color: #b91c1c; }
`;
  document.head.appendChild(style);
}

export class EazySextractorToolkitModal {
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
  readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly onNotify?: (msg: string, sub?: string) => void;
  private activeTab: EazySepTabId = 'eazy';
  private labView: LabView | null = null;
  private activeExportDoc: ExportDocId = 'zphot_param';
  private sepViewMode: SepViewMode = 'sub';

  // EAZY parameters
  private preset: EazyPresetId = 'jwst_highz_dropout';
  private zMax = 15.0;
  private zStep = 0.05;
  private sysErr = 0.03;
  private applyPrior = false;

  // SExtractor/SEP parameters
  private detectThresh = 2.5;
  private minArea = 5;
  private backSize = 24;
  private deblendMincont = 0.005;
  private kronK = 2.5;

  private data: EazySextractorResponse | null = null;
  private loading = false;
  private errorMsg: string | null = null;
  private selectedSourceId: number | null = null;
  private hoveredPzIdx: number | null = null;
  private runAbortController: AbortController | null = null;
  private runGen = 0;

  // Real-tools / upload / upstream state
  private uploadedBands: UploadedPhotometryBand[] = [];
  private realToolsMode: EngineProvenanceMode = 'analytical_preview';
  private realToolsBadgeLabel: string | null = null;

  private bodyEl!: HTMLDivElement;
  private tabBtns = new Map<EazySepTabId, HTMLButtonElement>();
  private pzCanvas: HTMLCanvasElement | null = null;
  private sedCanvas: HTMLCanvasElement | null = null;
  private fieldCanvas: HTMLCanvasElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private realToolsBar: McmcSimRealToolsBar | null = null;
  private unsubStore: (() => void) | null = null;
  private readonly onWindowResize = (): void => {
    if (this.activeTab !== 'lab') this.redrawCanvases();
  };
  private previouslyFocused: HTMLElement | null = null;
  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && e.key === 'Escape' && this.isOpen()) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(opts: EazySextractorToolkitModalOptions = {}) {
    this.onNotify = opts.onNotify;
    ensureStyles();

    this.el = document.createElement('div');
    this.el.className = 'ezs-backdrop';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'EAZY Photo-z and SExtractor SEP');

    const dialog = document.createElement('div');
    dialog.className = 'ezs-dialog';
    dialog.innerHTML = `
      <div class="ezs-header">
        <div class="ezs-title-wrap">
          <h2 class="ezs-title">EAZY Photo-z &amp; SExtractor / SEP</h2>
          <p class="ezs-subtitle">Brammer+08 NNLS p(z) posterior\u2003Bertin &amp; Arnouts 1996 + Barbary 2016 2D extraction</p>
        </div>
        <div class="ezs-header-right">
          <span class="ezs-engine-badge" data-ezs-engine-badge aria-live="polite">Engine: Pending</span>
          <div class="ezs-tabs" role="tablist" aria-label="Toolkit views">
            <button type="button" id="ezs-tab-eazy" class="ezs-tab active" data-tab="eazy" data-cursor="pointer" role="tab" aria-selected="true" aria-controls="ezs-tabpanel" tabindex="0">EAZY Photo-z</button>
            <button type="button" id="ezs-tab-sextractor" class="ezs-tab" data-tab="sextractor" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="ezs-tabpanel" tabindex="-1">SExtractor / SEP</button>
            <button type="button" id="ezs-tab-exports" class="ezs-tab" data-tab="exports" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="ezs-tabpanel" tabindex="-1">Exports</button>
            <button type="button" id="ezs-tab-lab" class="ezs-tab" data-tab="lab" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="ezs-panel-lab" tabindex="-1" data-tooltip="Runs eazy and sep on your photometry or 2D FITS image">Your data</button>
          </div>
          <button type="button" class="ezs-close" data-cursor="pointer" aria-label="Close EAZY and SExtractor studio">${iconSvg('close', 14)}</button>
        </div>
      </div>
      <div class="ezs-engine-notice" data-ezs-fallback-banner role="status" hidden></div>
      <div data-ezs-realtools-slot></div>
      <div class="ezs-body" id="ezs-tabpanel" role="tabpanel" aria-labelledby="ezs-tab-eazy"></div>
      <div class="ezs-body" id="ezs-panel-lab" role="tabpanel" aria-labelledby="ezs-tab-lab" hidden></div>
    `;
    this.el.appendChild(dialog);
    this.bodyEl = dialog.querySelector('.ezs-body') as HTMLDivElement;
    const rtSlot = dialog.querySelector<HTMLElement>('[data-ezs-realtools-slot]');
    if (rtSlot) {
      this.realToolsBar = new McmcSimRealToolsBar({
        toolkit: 'eazy-sextractor',
        envGroup: 'sed',
        upstreamLabel: 'eazy + sep',
        acceptExtensions: ['.fits', '.fit', '.csv', '.tsv', '.txt', '.dat', '.ecsv', '.cat'],
        uploadHint: 'FITS / Catalog CSV',
        getParams: () => ({
          preset: this.preset,
          z_max: this.zMax,
          z_step: this.zStep,
          sys_err: this.sysErr,
          apply_prior: this.applyPrior,
          detect_thresh: this.detectThresh,
          min_area: this.minArea,
          back_size: this.backSize,
          deblend_mincont: this.deblendMincont,
          kron_k: this.kronK,
        }),
        getScriptExport: (upload) => {
          if (!this.data) return null;
          let content = this.data.exports.run_sep_py;
          if (upload?.filename) {
            const safePath = JSON.stringify(upload.filename);
            content = content.replace(
              'fits_path: str = "science.fits"',
              `fits_path: str = ${safePath}`,
            );
          }
          return { filename: 'run_sep.py', content };
        },
        getJsonExport: () =>
          this.data
            ? { filename: `eazy_sextractor_${this.preset}.json`, data: this.data }
            : null,
        getCsvExport: (upload, upstreamResult) => {
          const baseTag = upload?.filename
            ? upload.filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_')
            : this.preset;
          if (upstreamResult?.engine_mode === 'upstream' && upstreamResult.result) {
            const uRes = upstreamResult.result;
            if (Array.isArray(uRes.sources)) {
              const srcs = uRes.sources as Array<Record<string, unknown>>;
              return {
                filename: `sextractor_upstream_${baseTag}.csv`,
                headers: [
                  'id',
                  'x',
                  'y',
                  'a_px',
                  'b_px',
                  'ellipticity',
                  'kron_radius',
                  'flux_auto',
                  'mag_auto',
                  'half_light_radius_px',
                  'peak_snr',
                  'flags',
                ],
                rows: srcs.map((s, idx) => [
                  Number(s.id ?? idx + 1),
                  Number(s.x ?? 0),
                  Number(s.y ?? 0),
                  Number(s.a_px ?? s.a ?? 0),
                  Number(s.b_px ?? s.b ?? 0),
                  Number(s.ellipticity ?? 0),
                  Number(s.kron_radius ?? 0),
                  Number(s.flux_auto ?? s.flux ?? 0),
                  Number(s.mag_auto ?? 0),
                  Number(s.half_light_radius_px ?? 0),
                  Number(s.peak_snr ?? 0),
                  Number(s.flags ?? 0),
                ]),
              };
            }
            if (Array.isArray(uRes.band_fits)) {
              const fits = uRes.band_fits as Array<Record<string, unknown>>;
              return {
                filename: `eazy_upstream_${baseTag}.csv`,
                headers: ['band', 'lambda_um', 'flux_obs_ujy', 'flux_err_ujy', 'flux_model_ujy'],
                rows: fits.map((b) => [
                  String(b.band ?? ''),
                  Number(b.lambda_um ?? 0),
                  Number(b.flux_obs_ujy ?? 0),
                  Number(b.flux_err_ujy ?? 0),
                  Number(b.flux_model_ujy ?? 0),
                ]),
              };
            }
          }
          if (!this.data) return null;
          return {
            filename: `sextractor_sources_${baseTag}.csv`,
            headers: ['id', 'x', 'y', 'a_px', 'b_px', 'ellipticity', 'kron_radius', 'flux_auto', 'mag_auto', 'peak_snr', 'flags'],
            rows: this.data.sextractor.sources.map((s) => [
              s.id,
              s.x,
              s.y,
              s.a_px,
              s.b_px,
              s.ellipticity,
              s.kron_radius,
              s.flux_auto,
              s.mag_auto,
              s.peak_snr,
              s.flags,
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
          this.realToolsMode = mode;
          this.realToolsBadgeLabel = label;
          this.syncEngineProvenance();
        },
        onNotify: (msg, detail) => this.onNotify?.(msg, detail),
      });
      rtSlot.appendChild(this.realToolsBar.el);
    }

    dialog.querySelectorAll<HTMLButtonElement>('.ezs-tab').forEach((btn) => {
      const tab = btn.dataset.tab as EazySepTabId;
      this.tabBtns.set(tab, btn);
      btn.addEventListener('click', () => {
        this.setTab(tab);
      });
    });

    const closeBtn = dialog.querySelector('.ezs-close') as HTMLButtonElement;
    closeBtn.addEventListener('click', () => this.close());
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    window.addEventListener('resize', this.onWindowResize);
    window.addEventListener('keydown', this.onKeyDown);
    this.unsubStore = store.subscribe(() => {
      if (this.isOpen() && this.activeTab !== 'lab') this.redrawCanvases();
    });
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.isOpen() && this.activeTab !== 'lab') this.redrawCanvases();
      });
      this.resizeObserver.observe(dialog);
    }
  }

  isOpen(): boolean {
    return this.el.classList.contains('open');
  }

  open(initialTab?: EazySepTabId): void {
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (initialTab) this.activeTab = initialTab;
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    this.syncTabButtons();
    this.render();
    const dialog = this.el.querySelector<HTMLElement>('.ezs-dialog') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    if (!this.data && !this.loading) {
      void this.runPipeline();
    } else if (this.activeTab !== 'lab') {
      requestAnimationFrame(() => this.redrawCanvases());
    }
    void this.realToolsBar?.refreshEnvStatus();
      this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.setTab('lab');
    }
  }

  private abortPendingRun(): void {
    this.runGen += 1;
    if (this.runAbortController) {
      this.runAbortController.abort();
      this.runAbortController = null;
    }
    this.loading = false;
  }

  close(opts?: { silent?: boolean }): void {
    this.abortPendingRun();
    this.disposeLabView();
    this.realToolsBar?.cancelEnvRefresh();
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
  }

  destroy(): void {
    this.abortPendingRun();
    this.disposeLabView();
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    window.removeEventListener('resize', this.onWindowResize);
    window.removeEventListener('keydown', this.onKeyDown);
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    if (this.unsubStore) {
      this.unsubStore();
      this.unsubStore = null;
    }
    this.el.remove();
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#ezs-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('eazy-sextractor', {
        onNotify: this.onNotify,
        onOpenBuiltin: () => this.setTab('eazy'),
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

  private setTab(tab: EazySepTabId): void {
    this.activeTab = tab;
    this.syncTabButtons();
    const isLab = tab === 'lab';
    if (this.bodyEl) this.bodyEl.hidden = isLab;
    const labPanel = this.el.querySelector<HTMLElement>('#ezs-panel-lab');
    if (labPanel) labPanel.hidden = !isLab;
    const rtSlot = this.el.querySelector<HTMLElement>('[data-ezs-realtools-slot]');
    if (rtSlot) rtSlot.hidden = isLab;
    const badge = this.el.querySelector<HTMLElement>('[data-ezs-engine-badge]');
    if (badge) badge.hidden = isLab;
    const banner = this.el.querySelector<HTMLElement>('[data-ezs-fallback-banner]');
    if (banner && isLab) banner.hidden = true;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.render();
    requestAnimationFrame(() => this.redrawCanvases());
  }

  private syncTabButtons(): void {
    const tabs = Array.from(this.tabBtns.values());
    tabs.forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === this.activeTab));
    syncRovingTablistState(tabs, (btn) => btn.dataset.tab === this.activeTab);
    if (this.activeTab !== 'lab') {
      this.bodyEl?.setAttribute('aria-labelledby', `ezs-tab-${this.activeTab}`);
    }
  }

  private handleUploadChanged(upload: UploadedDatasetInspection | null): void {
    if (!upload) {
      this.uploadedBands = [];
      this.realToolsMode = 'analytical_preview';
      this.syncEngineProvenance();
      if (this.isOpen()) {
        void this.runPipeline();
      }
      return;
    }
    const parsedBands = parseUploadedPhotometryBands(upload);
    if (parsedBands.length >= 2) {
      this.uploadedBands = parsedBands;
      this.activeTab = 'eazy';
      this.syncTabButtons();
      void this.runPipeline();
    } else {
      this.uploadedBands = [];
    }
  }

  private handleUpstreamResult(res: UpstreamRunResponse): void {
    this.realToolsMode = res.engine_mode;
    const payload = res.result;

    if (res.engine_mode === 'upstream' && payload) {
      const mode = String(payload.mode ?? '');
      if (mode === 'sep_extract' || Array.isArray(payload.sources)) {
        const rawSources = Array.isArray(payload.sources)
          ? (payload.sources as Array<Record<string, unknown>>)
          : [];
        const mappedSources: ExtractedSource[] = rawSources.map((s, idx) => {
          const aPx = Number(s.a_px ?? s.a ?? 1.5);
          const bPx = Number(s.b_px ?? s.b ?? 1.2);
          const kronR = Number(s.kron_radius ?? 2.5);
          const kronA = Number(s.kron_a_px ?? this.kronK * kronR * aPx);
          const kronB = Number(s.kron_b_px ?? this.kronK * kronR * bPx);
          const fluxAuto = Number(s.flux_auto ?? s.flux ?? 0);
          return {
            id: Number(s.id ?? idx + 1),
            x: Number(s.x ?? 0),
            y: Number(s.y ?? 0),
            a_px: aPx,
            b_px: bPx,
            theta_deg: Number(s.theta_deg ?? 0),
            ellipticity: Number(s.ellipticity ?? Math.max(0, 1 - bPx / Math.max(aPx, 1e-6))),
            kron_radius: kronR,
            kron_a_px: kronA,
            kron_b_px: kronB,
            flux_auto: fluxAuto,
            fluxerr_auto: Number(s.fluxerr_auto ?? 0),
            mag_auto: Number(s.mag_auto ?? 28.08 - 2.5 * Math.log10(Math.max(fluxAuto, 1e-6))),
            half_light_radius_px: Number(s.half_light_radius_px ?? aPx),
            iso_area_px: Number(s.iso_area_px ?? 0),
            peak_flux: Number(s.peak ?? 0),
            peak_snr: Number(s.peak_snr ?? 0),
            deblended: Boolean(s.deblended ?? false),
            flags: Number(s.flags ?? 0),
          };
        });
        const w = Number(payload.preview_width ?? payload.width ?? (Array.isArray(payload.shape) ? payload.shape[1] : 96));
        const h = Number(payload.preview_height ?? payload.height ?? (Array.isArray(payload.shape) ? payload.shape[0] : 96));
        const previewSub = Array.isArray(payload.preview_sub_image)
          ? (payload.preview_sub_image as number[])
          : new Array(Math.max(0, w * h)).fill(0);
        const bw = Math.max(8, Number(payload.back_size ?? this.backSize));
        const prevData = this.data;
        const nextSep: SextractorResult = {
          width: w,
          height: h,
          global_back: Number(payload.global_back ?? 0),
          global_rms: Number(payload.global_rms ?? 1),
          mesh_nx: Math.max(1, Math.ceil(w / bw)),
          mesh_ny: Math.max(1, Math.ceil(h / bw)),
          mesh_back: [],
          mesh_rms: [],
          image: previewSub,
          background_2d: [],
          sub_image: previewSub,
          segmap: new Array(previewSub.length).fill(0),
          sources: mappedSources,
          n_detected: Number(payload.n_sources ?? mappedSources.length),
          n_deblended: Number(payload.n_deblended ?? mappedSources.filter((s) => s.deblended).length),
        };
        if (prevData) {
          this.data = {
            ...prevData,
            sextractor: nextSep,
            engine: prevData.engine
              ? {
                  ...prevData.engine,
                  requested_mode: 'upstream',
                  active_engine: 'sep_python',
                  fallback_reason: null,
                }
              : undefined,
          };
        }
        this.selectedSourceId = null;
        this.activeTab = 'sextractor';
        this.syncTabButtons();
        this.render();
        requestAnimationFrame(() => this.redrawCanvases());
        return;
      }

      if (mode === 'eazy_photoz' || typeof payload.z_peak === 'number') {
        const pzCurve = Array.isArray(payload.pz_curve)
          ? (payload.pz_curve as EazyPzPoint[])
          : [];
        const bandFits = Array.isArray(payload.band_fits)
          ? (payload.band_fits as Array<Record<string, unknown>>).map((b) => {
              const obs = Number(b.flux_obs_ujy ?? 0);
              const err = Math.max(Number(b.flux_err_ujy ?? 1), 1e-6);
              const mod = Number(b.flux_model_ujy ?? obs);
              return {
                band: String(b.band ?? ''),
                lambda_um: Number(b.lambda_um ?? 1),
                flux_obs_ujy: obs,
                flux_err_ujy: err,
                flux_model_ujy: mod,
                residual_sigma: (obs - mod) / err,
              };
            })
          : [];
        const prevData = this.data;
        if (prevData) {
          this.data = {
            ...prevData,
            eazy: {
              ...prevData.eazy,
              preset: String(payload.filename ?? 'uploaded_catalog'),
              z_true_ref: null,
              z_peak: Number(payload.z_peak ?? prevData.eazy.z_peak),
              z_med: Number(payload.z_med ?? prevData.eazy.z_med),
              z_16: Number(payload.z_16 ?? prevData.eazy.z_16),
              z_84: Number(payload.z_84 ?? prevData.eazy.z_84),
              odds: Number(payload.odds ?? prevData.eazy.odds),
              chi2_red: Number(payload.chi2_red ?? prevData.eazy.chi2_red),
              pz_integral: Number(payload.pz_integral ?? 1.0),
              pz_curve: pzCurve.length > 0 ? pzCurve : prevData.eazy.pz_curve,
              band_fits: bandFits.length > 0 ? bandFits : prevData.eazy.band_fits,
            },
            engine: prevData.engine
              ? {
                  ...prevData.engine,
                  requested_mode: 'upstream',
                  active_engine: 'eazy_py',
                  fallback_reason: null,
                }
              : undefined,
          };
        }
        this.activeTab = 'eazy';
        this.syncTabButtons();
        this.render();
        requestAnimationFrame(() => this.redrawCanvases());
        return;
      }
    }

    // Analytical preview fallback from worker with parsed photometry bands
    if (payload && Array.isArray(payload.bands) && payload.bands.length >= 2) {
      this.uploadedBands = (payload.bands as Array<Record<string, unknown>>).map((b, i) => ({
        band: String(b.band ?? `B${i + 1}`),
        lambda_um: Number(b.lambda_um ?? 1),
        flux_ujy: Number(b.flux_ujy ?? 0),
        flux_err_ujy: Math.max(Number(b.flux_err_ujy ?? 0.1), 1e-6),
      }));
      this.activeTab = 'eazy';
      this.syncTabButtons();
      void this.runPipeline();
      return;
    }

    this.syncEngineProvenance();
  }

  private async runPipeline(): Promise<void> {
    if (this.runAbortController) {
      this.runAbortController.abort();
    }
    const controller = new AbortController();
    this.runAbortController = controller;
    const gen = ++this.runGen;
    this.loading = true;
    this.errorMsg = null;
    this.render();
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/eazy-sextractor/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          eazy: {
            preset: this.uploadedBands.length >= 2 ? 'custom' : this.preset,
            bands: this.uploadedBands.length >= 2 ? this.uploadedBands : undefined,
            z_min: 0.0,
            z_max: this.zMax,
            z_step: this.zStep,
            sys_err: this.sysErr,
            apply_prior: this.applyPrior,
          },
          sextractor: {
            width: 96,
            height: 96,
            detect_thresh: this.detectThresh,
            min_area: this.minArea,
            back_size: this.backSize,
            back_filtersize: 3,
            deblend_mincont: this.deblendMincont,
            kron_k: this.kronK,
            kron_min_radius: 3.5,
            sky_rms: 1.1,
            noise_seed: 42,
          },
        }),
      });
      if (gen !== this.runGen || controller.signal.aborted) {
        return;
      }
      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${text.slice(0, 160)}`);
      }
      const parsed = (await resp.json()) as EazySextractorResponse;
      if (gen !== this.runGen || controller.signal.aborted) {
        return;
      }
      this.data = parsed;
      this.realToolsMode = 'analytical_preview';
      if (
        this.selectedSourceId !== null &&
        !this.data.sextractor.sources.some((s) => s.id === this.selectedSourceId)
      ) {
        this.selectedSourceId = null;
      }
    } catch (err) {
      if (
        gen !== this.runGen ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }
      this.errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      if (gen === this.runGen) {
        if (this.runAbortController === controller) {
          this.runAbortController = null;
        }
        this.loading = false;
        this.render();
        requestAnimationFrame(() => this.redrawCanvases());
      }
    }
  }

  private syncEngineProvenance(): void {
    const badge = this.el.querySelector<HTMLElement>('[data-ezs-engine-badge]');
    const banner = this.el.querySelector<HTMLElement>('[data-ezs-fallback-banner]');
    const engine = this.data?.engine;

    if (badge) {
      if (this.realToolsMode === 'upstream' && this.realToolsBadgeLabel) {
        badge.textContent = this.realToolsBadgeLabel;
        badge.dataset.engineActive = engine?.active_engine ?? 'upstream';
        badge.classList.remove('is-fallback');
        badge.removeAttribute('data-tooltip');
      } else if (engine) {
        const label =
          this.realToolsBadgeLabel && this.realToolsMode === 'analytical_preview'
            ? this.realToolsBadgeLabel
            : `Engine: ${formatEazyEngineLabel(engine.active_engine)}`;
        const reason = engine.fallback_reason?.trim() ?? '';
        const hasFallback = reason.length > 0;
        badge.textContent = hasFallback ? `${label} (fallback)` : label;
        badge.dataset.engineActive = engine.active_engine;
        badge.classList.toggle('is-fallback', hasFallback);
        if (hasFallback) {
          badge.dataset.tooltip = reason;
        } else {
          badge.removeAttribute('data-tooltip');
        }
      } else if (this.realToolsBadgeLabel) {
        badge.textContent = this.realToolsBadgeLabel;
        delete badge.dataset.engineActive;
        badge.classList.remove('is-fallback');
        badge.removeAttribute('data-tooltip');
      } else if (this.loading) {
        badge.textContent = 'Engine: Running...';
        delete badge.dataset.engineActive;
        badge.classList.remove('is-fallback');
        badge.removeAttribute('data-tooltip');
      } else {
        badge.textContent = 'Engine: Pending';
        delete badge.dataset.engineActive;
        badge.classList.remove('is-fallback');
        badge.removeAttribute('data-tooltip');
      }
    }

    if (banner) {
      const reason = engine?.fallback_reason?.trim();
      if (reason) {
        banner.textContent = `Engine fallback notice: ${reason}`;
        banner.hidden = false;
      } else {
        banner.textContent = '';
        banner.hidden = true;
      }
    }
  }

  private render(): void {
    if (this.activeTab === 'lab') {
      this.ensureLabViewMounted();
      return;
    }
    this.pzCanvas = null;
    this.sedCanvas = null;
    this.fieldCanvas = null;
    this.syncEngineProvenance();

    if (this.activeTab === 'eazy') {
      this.renderEazyTab();
    } else if (this.activeTab === 'sextractor') {
      this.renderSextractorTab();
    } else {
      this.renderExportsTab();
    }
  }

  private renderEazyTab(): void {
    const eazy = this.data?.eazy ?? null;
    const isColdLoading = this.loading && !eazy;
    const presetOpts = EAZY_PRESETS.map(
      (p) =>
        `<option value="${p.id}"${p.id === this.preset ? ' selected' : ''}>${escapeHtml(p.label)}</option>`,
    ).join('');

    const kpiHtml = isColdLoading
      ? renderSkeletonCardStack({
          label: 'Computing EAZY photometric redshift summary',
          className: 'ezs-kpi-skeleton',
          cards: [{ titleWidth: 46, lineWidths: [82, 64], compact: true }],
        })
      : `
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">z<sub>peak</sub></div>
          <div class="ezs-kpi-val">${eazy ? fmtNum(eazy.z_peak, 3) : '--'}</div>
        </div>
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">z<sub>med</sub></div>
          <div class="ezs-kpi-val">${eazy ? fmtNum(eazy.z_med, 3) : '--'}</div>
        </div>
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">68% CI [z<sub>16</sub>, z<sub>84</sub>]</div>
          <div class="ezs-kpi-val">${eazy ? `${fmtNum(eazy.z_16, 2)} .. ${fmtNum(eazy.z_84, 2)}` : '--'}</div>
        </div>
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">Odds</div>
          <div class="ezs-kpi-val">${eazy ? fmtNum(eazy.odds, 3) : '--'}</div>
        </div>
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">&chi;&sup2;<sub>red</sub></div>
          <div class="ezs-kpi-val">${eazy ? fmtNum(eazy.chi2_red, 2) : '--'}</div>
        </div>
      `;

    const pzBodyHtml = isColdLoading
      ? renderSkeletonCardStack({
          label: 'Computing EAZY redshift posterior p(z)',
          cards: [
            { titleWidth: 44, lineWidths: [90, 80, 72] },
            { titleWidth: 34, lineWidths: [68], compact: true },
          ],
        })
      : '<canvas role="img" class="ezs-canvas" id="ezs-pz-canvas" data-cursor="crosshair" aria-label="Eazy Sextractor ezs pz plot"></canvas>';

    const sedBodyHtml = isColdLoading
      ? renderSkeletonCardStack({
          label: 'Fitting broadband SED NNLS templates',
          cards: [
            { titleWidth: 42, lineWidths: [88, 78, 66] },
            { titleWidth: 36, lineWidths: [64], compact: true },
          ],
        })
      : '<canvas role="img" class="ezs-canvas" id="ezs-sed-canvas" data-cursor="crosshair" aria-label="Eazy Sextractor ezs SED plot"></canvas>';

    this.bodyEl.innerHTML = `
      <div class="ezs-controls">
        <div class="ezs-field">
          <label for="ezs-preset">Photometry Preset</label>
          <select id="ezs-preset" data-cursor="pointer">${presetOpts}</select>
        </div>
        <div class="ezs-field">
          <label for="ezs-zmax">z<sub>max</sub></label>
          <input id="ezs-zmax" type="number" min="2" max="15" step="0.5" value="${this.zMax}">
        </div>
        <div class="ezs-field">
          <label for="ezs-zstep">&Delta;z</label>
          <input id="ezs-zstep" type="number" min="0.01" max="0.2" step="0.01" value="${this.zStep}">
        </div>
        <div class="ezs-field">
          <label for="ezs-syserr">Template Sys Err</label>
          <input id="ezs-syserr" type="number" min="0" max="0.2" step="0.01" value="${this.sysErr}">
        </div>
        <label class="ezs-check" data-cursor="pointer">
          <input id="ezs-prior" type="checkbox" data-cursor="pointer"${this.applyPrior ? ' checked' : ''}>
          <span>Magnitude prior</span>
        </label>
        <button type="button" class="ezs-btn" id="ezs-run-btn" data-cursor="pointer">${this.loading ? 'Solving...' : 'Run EAZY'}</button>
      </div>
      ${this.errorMsg ? `<div class="ezs-status error" role="alert" aria-live="polite">${escapeHtml(this.errorMsg)}</div>` : ''}
      <div class="ezs-kpi-grid">${kpiHtml}</div>
      <div class="ezs-plots-2col">
        <div class="ezs-card">
          <div class="ezs-card-head">
            <span>Normalized Redshift Posterior p(z)</span>
            <span class="ezs-status" id="ezs-pz-hover">Hover curve to inspect</span>
          </div>
          ${pzBodyHtml}
        </div>
        <div class="ezs-card">
          <div class="ezs-card-head">
            <span>Best-Fit Broadband SED (f<sub>&nu;</sub> in &mu;Jy)</span>
            <span class="ezs-status">NNLS Template Combination</span>
          </div>
          ${sedBodyHtml}
        </div>
      </div>
    `;

    const presetEl = this.bodyEl.querySelector('#ezs-preset') as HTMLSelectElement;
    const zMaxEl = this.bodyEl.querySelector('#ezs-zmax') as HTMLInputElement;
    const zStepEl = this.bodyEl.querySelector('#ezs-zstep') as HTMLInputElement;
    const sysErrEl = this.bodyEl.querySelector('#ezs-syserr') as HTMLInputElement;
    const priorEl = this.bodyEl.querySelector('#ezs-prior') as HTMLInputElement;
    const runBtn = this.bodyEl.querySelector('#ezs-run-btn') as HTMLButtonElement;

    const syncEazyInputs = (): void => {
      this.zMax = clampNum(parseFiniteInput(zMaxEl.value, 15.0), 0.5, 15.0);
      this.zStep = clampNum(parseFiniteInput(zStepEl.value, 0.05), 0.01, 0.25);
      this.sysErr = clampNum(parseFiniteInput(sysErrEl.value, 0.03), 0.0, 0.5);
      this.applyPrior = priorEl.checked;
    };

    presetEl.addEventListener('change', () => {
      syncEazyInputs();
      this.preset = presetEl.value as EazyPresetId;
      this.uploadedBands = [];
      void this.runPipeline();
    });
    runBtn.addEventListener('click', () => {
      syncEazyInputs();
      void this.runPipeline();
    });

    this.pzCanvas = this.bodyEl.querySelector('#ezs-pz-canvas') as HTMLCanvasElement;
    this.sedCanvas = this.bodyEl.querySelector('#ezs-sed-canvas') as HTMLCanvasElement;

    if (this.pzCanvas) {
      this.pzCanvas.addEventListener('mousemove', (ev) => {
        if (!this.data?.eazy.pz_curve.length || !this.pzCanvas) return;
        const rect = this.pzCanvas.getBoundingClientRect();
        const padL = 48;
        const padR = 16;
        const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left - padL) / Math.max(1, rect.width - padL - padR)));
        const idx = Math.round(frac * (this.data.eazy.pz_curve.length - 1));
        this.hoveredPzIdx = idx;
        const pt = this.data.eazy.pz_curve[idx];
        const hoverEl = this.bodyEl.querySelector('#ezs-pz-hover');
        if (hoverEl && pt) {
          hoverEl.textContent = `z = ${pt.z.toFixed(2)}\u2003p(z) = ${pt.p_z.toFixed(3)}\u2003CDF = ${pt.cdf.toFixed(2)}`;
        }
        this.drawPzCanvas();
      });
      this.pzCanvas.addEventListener('mouseleave', () => {
        this.hoveredPzIdx = null;
        const hoverEl = this.bodyEl.querySelector('#ezs-pz-hover');
        if (hoverEl) {
          hoverEl.textContent = 'Hover curve to inspect';
        }
        this.drawPzCanvas();
      });
    }
  }

  private renderSextractorTab(): void {
    const sep = this.data?.sextractor ?? null;
    const isColdLoading = this.loading && !sep;
    const rows = (sep?.sources ?? [])
      .map(
        (s) => `
      <tr data-src-id="${s.id}" data-cursor="pointer" tabindex="0" aria-selected="${this.selectedSourceId === s.id ? 'true' : 'false'}" class="${this.selectedSourceId === s.id ? 'selected' : ''}">
        <td>${s.id}</td>
        <td>${fmtNum(s.x, 1)}, ${fmtNum(s.y, 1)}</td>
        <td>${fmtNum(s.flux_auto, 1)}</td>
        <td>${fmtNum(s.mag_auto, 2)}</td>
        <td>${fmtNum(s.kron_radius, 2)}</td>
        <td>${fmtNum(s.half_light_radius_px, 2)}</td>
        <td>${fmtNum(s.ellipticity, 2)}</td>
        <td>${fmtNum(s.peak_snr, 1)}</td>
        <td>${s.deblended ? 'Deblend' : s.flags === 0 ? 'Clean' : `F${s.flags}`}</td>
      </tr>`,
      )
      .join('');

    const sepKpiHtml = isColdLoading
      ? renderSkeletonCardStack({
          label: 'Computing SExtractor 2D field summary',
          className: 'ezs-kpi-skeleton',
          cards: [{ titleWidth: 46, lineWidths: [82, 64], compact: true }],
        })
      : `
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">Detected Sources</div>
          <div class="ezs-kpi-val">${sep ? sep.n_detected : '--'}</div>
        </div>
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">Deblended</div>
          <div class="ezs-kpi-val">${sep ? sep.n_deblended : '--'}</div>
        </div>
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">Global Sky Back</div>
          <div class="ezs-kpi-val">${sep ? fmtNum(sep.global_back, 2) : '--'}</div>
        </div>
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">Global Sky RMS</div>
          <div class="ezs-kpi-val">${sep ? fmtNum(sep.global_rms, 3) : '--'}</div>
        </div>
        <div class="ezs-kpi">
          <div class="ezs-kpi-label">Mesh Grid</div>
          <div class="ezs-kpi-val">${sep ? `${sep.mesh_nx}x${sep.mesh_ny}` : '--'}</div>
        </div>
      `;

    const fieldBodyHtml = isColdLoading
      ? renderSkeletonCardStack({
          label: 'Extracting 2D SExtractor source field',
          cards: [
            { titleWidth: 44, lineWidths: [92, 84, 76] },
            { titleWidth: 36, lineWidths: [68], compact: true },
          ],
        })
      : '<canvas role="img" class="ezs-canvas-sq" id="ezs-field-canvas" data-cursor="crosshair" aria-label="Eazy Sextractor ezs field plot"></canvas>';

    const catalogRowsHtml = isColdLoading
      ? `<tr><td colspan="9">${renderSkeletonLines({
          label: 'Loading SExtractor source catalog',
          widths: [90, 82, 74, 66],
          compact: true,
        })}</td></tr>`
      : rows || '<tr><td colspan="9" style="text-align:center">No sources</td></tr>';

    this.bodyEl.innerHTML = `
      <div class="ezs-controls">
        <div class="ezs-field">
          <label for="ezs-thresh">Detect Thresh (&sigma;)</label>
          <input id="ezs-thresh" type="number" min="1.0" max="10.0" step="0.25" value="${this.detectThresh}">
        </div>
        <div class="ezs-field">
          <label for="ezs-minarea">Min Area (px)</label>
          <input id="ezs-minarea" type="number" min="2" max="50" step="1" value="${this.minArea}">
        </div>
        <div class="ezs-field">
          <label for="ezs-backsize">Back Mesh (px)</label>
          <input id="ezs-backsize" type="number" min="12" max="48" step="4" value="${this.backSize}">
        </div>
        <div class="ezs-field">
          <label for="ezs-mincont">Deblend MinCont</label>
          <input id="ezs-mincont" type="number" min="0.001" max="0.5" step="0.005" value="${this.deblendMincont}">
        </div>
        <div class="ezs-field">
          <label for="ezs-kronk">Kron k</label>
          <input id="ezs-kronk" type="number" min="1.5" max="3.5" step="0.1" value="${this.kronK}">
        </div>
        <div class="ezs-field">
          <label for="ezs-view">Layer</label>
          <select id="ezs-view" data-cursor="pointer">
            <option value="sub"${this.sepViewMode === 'sub' ? ' selected' : ''}>Bkg-Subtracted</option>
            <option value="raw"${this.sepViewMode === 'raw' ? ' selected' : ''}>Raw Field</option>
            <option value="segmap"${this.sepViewMode === 'segmap' ? ' selected' : ''}>Segmentation Map</option>
          </select>
        </div>
        <button type="button" class="ezs-btn" id="ezs-sep-run" data-cursor="pointer">${this.loading ? 'Extracting...' : 'Extract Sources'}</button>
      </div>
      ${this.errorMsg ? `<div class="ezs-status error" role="alert" aria-live="polite">${escapeHtml(this.errorMsg)}</div>` : ''}
      <div class="ezs-kpi-grid">${sepKpiHtml}</div>
      <div class="ezs-plots-2col">
        <div class="ezs-card">
          <div class="ezs-card-head">
            <span>2D Field + Kron Aperture Overlay</span>
            <span class="ezs-status">Cyan: isolated\u2003Amber: deblended</span>
          </div>
          ${fieldBodyHtml}
        </div>
        <div class="ezs-card">
          <div class="ezs-card-head">
            <span>Extracted Source Catalog</span>
            <span class="ezs-status">Click row to highlight aperture</span>
          </div>
          <div class="ezs-table-wrap">
            <table class="ezs-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>x, y (px)</th>
                  <th>FLUX<sub>AUTO</sub></th>
                  <th>MAG<sub>AUTO</sub></th>
                  <th>r<sub>Kron</sub></th>
                  <th>r<sub>50</sub> (px)</th>
                  <th>e</th>
                  <th>S/N</th>
                  <th>Flag</th>
                </tr>
              </thead>
              <tbody>${catalogRowsHtml}</tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    const threshEl = this.bodyEl.querySelector('#ezs-thresh') as HTMLInputElement;
    const minAreaEl = this.bodyEl.querySelector('#ezs-minarea') as HTMLInputElement;
    const backSizeEl = this.bodyEl.querySelector('#ezs-backsize') as HTMLInputElement;
    const minContEl = this.bodyEl.querySelector('#ezs-mincont') as HTMLInputElement;
    const kronKEl = this.bodyEl.querySelector('#ezs-kronk') as HTMLInputElement;
    const viewEl = this.bodyEl.querySelector('#ezs-view') as HTMLSelectElement;
    const runBtn = this.bodyEl.querySelector('#ezs-sep-run') as HTMLButtonElement;

    viewEl.addEventListener('change', () => {
      this.sepViewMode = viewEl.value as SepViewMode;
      this.drawFieldCanvas();
    });
    runBtn.addEventListener('click', () => {
      this.detectThresh = clampNum(parseFiniteInput(threshEl.value, 2.5), 0.5, 25.0);
      this.minArea = Math.round(clampNum(parseFiniteInput(minAreaEl.value, 5), 1, 200));
      this.backSize = Math.round(clampNum(parseFiniteInput(backSizeEl.value, 24), 8, 96));
      this.deblendMincont = clampNum(parseFiniteInput(minContEl.value, 0.005), 0.0, 1.0);
      this.kronK = clampNum(parseFiniteInput(kronKEl.value, 2.5), 1.0, 5.0);
      void this.runPipeline();
    });

    this.bodyEl.querySelectorAll<HTMLTableRowElement>('tbody tr[data-src-id]').forEach((tr) => {
      const toggleRow = (): void => {
        const id = Number(tr.dataset.srcId);
        this.selectedSourceId = this.selectedSourceId === id ? null : id;
        this.renderSextractorTab();
        requestAnimationFrame(() => this.drawFieldCanvas());
      };
      tr.addEventListener('click', toggleRow);
      tr.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          toggleRow();
        }
      });
    });

    this.fieldCanvas = this.bodyEl.querySelector('#ezs-field-canvas') as HTMLCanvasElement;
    if (this.fieldCanvas) {
      this.fieldCanvas.addEventListener('click', (ev) => {
        if (!this.data?.sextractor.sources.length || !this.fieldCanvas) return;
        const rect = this.fieldCanvas.getBoundingClientRect();
        const sepData = this.data.sextractor;
        const size = Math.min(rect.width - 16, rect.height - 16);
        const ox = (rect.width - size) * 0.5;
        const oy = (rect.height - size) * 0.5;
        const ix = ((ev.clientX - rect.left - ox) / size) * sepData.width;
        const iy = ((ev.clientY - rect.top - oy) / size) * sepData.height;
        let bestId: number | null = null;
        let bestDist = 10.0;
        for (const s of sepData.sources) {
          const d = Math.hypot(s.x - ix, s.y - iy);
          if (d < bestDist) {
            bestDist = d;
            bestId = s.id;
          }
        }
        this.selectedSourceId = bestId;
        this.renderSextractorTab();
        requestAnimationFrame(() => this.drawFieldCanvas());
      });
    }
  }

  private renderExportsTab(): void {
    const exp = this.data?.exports;
    const docs: { id: ExportDocId; label: string; filename: string }[] = [
      { id: 'zphot_param', label: 'zphot.param (EAZY)', filename: 'zphot.param' },
      { id: 'default_sex', label: 'default.sex (SExtractor)', filename: 'default.sex' },
      { id: 'run_sep_py', label: 'run_sep.py (SEP Python)', filename: 'run_sep.py' },
      { id: 'bibtex', label: 'BibTeX Citations', filename: 'eazy_sextractor.bib' },
    ];
    const activeMeta = docs.find((d) => d.id === this.activeExportDoc) ?? docs[0];
    const content = exp ? exp[this.activeExportDoc] : 'Run pipeline to generate canonical configs.';

    const isColdLoading = this.loading && !exp;
    const btns = docs
      .map(
        (d) =>
          `<button type="button" class="ezs-btn ${d.id === this.activeExportDoc ? '' : 'ezs-btn-sec'}" data-doc="${d.id}" data-cursor="pointer">${escapeHtml(d.label)}</button>`,
      )
      .join('');

    const engine = this.data?.engine;
    const probe = engine?.probe;
    const engineItems: { label: string; status: string }[] = [];
    if (engine) {
      engineItems.push({
        label: 'Active Engine',
        status: formatEazyEngineLabel(engine.active_engine),
      });
    }
    if (probe) {
      engineItems.push(
        { label: 'Native Rust Core', status: probe.native_rust_ready ? 'Ready' : 'Unavailable' },
        { label: 'EAZY CLI', status: probe.eazy_cli.available ? 'Detected' : 'Not installed' },
        { label: 'eazy-py', status: probe.eazy_py.available ? 'Detected' : 'Not installed' },
        { label: 'SExtractor', status: probe.sextractor_cli.available ? 'Detected' : 'Not installed' },
        { label: 'SEP (Python)', status: probe.sep_python.available ? 'Detected' : 'Not installed' },
      );
    }
    const engineCards = engineItems
      .map(
        (e) =>
          `<div class="ezs-kpi"><div class="ezs-kpi-label">${escapeHtml(e.label)}</div><div class="ezs-kpi-val">${escapeHtml(e.status)}</div></div>`,
      )
      .join('');
    const fallbackReason = engine?.fallback_reason?.trim() ?? '';
    const fallbackNoticeHtml = fallbackReason
      ? `<div class="ezs-engine-notice" data-ezs-exports-fallback role="status">Engine fallback (${escapeHtml(formatEazyEngineLabel(engine!.active_engine))}): ${escapeHtml(fallbackReason)}</div>`
      : '';
    const disabledAttr = exp ? '' : 'disabled';

    this.bodyEl.innerHTML = `
      ${engineCards ? `<div class="ezs-kpi-grid" aria-label="Dual-Engine status">${engineCards}</div>` : ''}
      ${fallbackNoticeHtml}
      <div class="ezs-controls">
        ${btns}
        <button type="button" class="ezs-btn ezs-btn-sec" data-cursor="pointer" id="ezs-copy-btn" ${disabledAttr}>Copy</button>
        <button type="button" class="ezs-btn ezs-btn-sec" data-cursor="pointer" id="ezs-dl-btn" ${disabledAttr}>Download ${escapeHtml(activeMeta.filename)}</button>
      </div>
      <div class="ezs-card">
        <div class="ezs-card-head">
          <span>${escapeHtml(activeMeta.label)}</span>
          <span class="ezs-status">${escapeHtml(activeMeta.filename)}</span>
        </div>
        ${
          isColdLoading
            ? renderSkeletonLines({
                label: 'Generating EAZY and SExtractor export configs',
                widths: [72, 92, 84, 68],
                includeTitle: true,
              })
            : `<pre class="ezs-code">${escapeHtml(content)}</pre>`
        }
      </div>
    `;

    this.bodyEl.querySelectorAll<HTMLButtonElement>('button[data-doc]').forEach((b) => {
      b.addEventListener('click', () => {
        this.activeExportDoc = b.dataset.doc as ExportDocId;
        this.renderExportsTab();
      });
    });

    const copyBtn = this.bodyEl.querySelector('#ezs-copy-btn') as HTMLButtonElement;
    copyBtn.addEventListener('click', () => {
      if (!this.data?.exports) return;
      void copyTextToClipboard(this.data.exports[this.activeExportDoc]).then((ok) => {
        this.onNotify?.(ok ? `Copied ${activeMeta.filename}` : 'Copy unavailable');
      });
    });

    const dlBtn = this.bodyEl.querySelector('#ezs-dl-btn') as HTMLButtonElement;
    dlBtn.addEventListener('click', () => {
      if (!this.data?.exports) return;
      const blob = new Blob([this.data.exports[this.activeExportDoc]], {
        type: 'text/plain;charset=utf-8',
      });
      triggerBlobDownload(blob, activeMeta.filename);
      this.onNotify?.(`Downloaded ${activeMeta.filename}`);
    });
  }

  private redrawCanvases(): void {
    if (this.activeTab === 'lab') return;
    if (this.activeTab === 'eazy') {
      this.drawPzCanvas();
      this.drawSedCanvas();
    } else if (this.activeTab === 'sextractor') {
      this.drawFieldCanvas();
    }
  }

  private drawPzCanvas(): void {
    if (!this.pzCanvas || !this.data) return;
    const prep = prepCanvas(this.pzCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();
    const eazy = this.data.eazy;
    const pts = eazy.pz_curve;
    if (!pts.length) return;

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 48;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const z0 = pts[0].z;
    const z1 = pts[pts.length - 1].z;
    const zSpan = Math.max(z1 - z0, 1e-6);
    const pMax = Math.max(...pts.map((p) => p.p_z), 1e-6) * 1.12;

    const xOf = (z: number) => padL + ((z - z0) / zSpan) * pw;
    const yOf = (p: number) => padT + ph - (p / pMax) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    const nTicks = 5;
    for (let i = 0; i <= nTicks; i++) {
      const zv = z0 + (i / nTicks) * zSpan;
      const xx = xOf(zv);
      ctx.beginPath();
      ctx.moveTo(xx, padT);
      ctx.lineTo(xx, padT + ph);
      ctx.stroke();

      const yy = padT + (i / nTicks) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, yy);
      ctx.lineTo(padL + pw, yy);
      ctx.stroke();
    }

    // 68% CI shading [z_16, z_84] with interpolated endpoints
    const ciSeg = buildPzCiSegment(pts, eazy.z_16, eazy.z_84);
    if (ciSeg.length >= 2) {
      ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.16)' : 'rgba(56, 189, 248, 0.18)';
      ctx.beginPath();
      ctx.moveTo(xOf(ciSeg[0].z), padT + ph);
      for (const pt of ciSeg) {
        ctx.lineTo(xOf(pt.z), yOf(pt.p_z));
      }
      ctx.lineTo(xOf(ciSeg[ciSeg.length - 1].z), padT + ph);
      ctx.closePath();
      ctx.fill();
    }

    // p(z) curve
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((pt, i) => {
      const xx = xOf(pt.z);
      const yy = yOf(pt.p_z);
      if (i === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    });
    ctx.stroke();

    // z_peak vertical line
    const xPeak = xOf(eazy.z_peak);
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(xPeak, padT);
    ctx.lineTo(xPeak, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    // Reference z_true marker if present
    if (eazy.z_true_ref !== null) {
      const xTrue = xOf(eazy.z_true_ref);
      ctx.strokeStyle = th.amber;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(xTrue, padT);
      ctx.lineTo(xTrue, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Hover cursor
    if (this.hoveredPzIdx !== null && pts[this.hoveredPzIdx]) {
      const hp = pts[this.hoveredPzIdx];
      const hx = xOf(hp.z);
      const hy = yOf(hp.p_z);
      ctx.fillStyle = th.rose;
      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Axes & labels
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let i = 0; i <= nTicks; i++) {
      const zv = z0 + (i / nTicks) * zSpan;
      ctx.fillText(zv.toFixed(1), xOf(zv), padT + ph + 15);
    }
    ctx.fillText('Redshift z', padL + pw * 0.5, h - 5);

    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const pv = (pMax * (4 - i)) / 4;
      ctx.fillText(pv.toFixed(2), padL - 6, padT + (i / 4) * ph + 4);
    }

    // Legend top-right
    ctx.textAlign = 'right';
    ctx.fillStyle = th.emerald;
    drawMathText(ctx, `z_{peak} = ${eazy.z_peak.toFixed(2)}`, padL + pw - 8, padT + 14, {
      color: th.emerald,
      align: 'right',
    });
    if (eazy.z_true_ref !== null) {
      ctx.fillStyle = th.amber;
      drawMathText(ctx, `z_{ref} = ${eazy.z_true_ref.toFixed(2)}`, padL + pw - 8, padT + 28, {
        color: th.amber,
        align: 'right',
      });
    }
  }

  private drawSedCanvas(): void {
    if (!this.sedCanvas || !this.data) return;
    const prep = prepCanvas(this.sedCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();
    const bands = sortBandFitsByWavelength(this.data.eazy.band_fits);
    if (!bands.length) return;

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 48;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const logMin = Math.log10(Math.min(...bands.map((b) => b.lambda_um)) * 0.85);
    const logMax = Math.log10(Math.max(...bands.map((b) => b.lambda_um)) * 1.15);
    const fMax = Math.max(
      ...bands.map((b) => Math.max(b.flux_obs_ujy + b.flux_err_ujy, b.flux_model_ujy)),
      0.1,
    ) * 1.15;
    const fMin = Math.min(0, ...bands.map((b) => b.flux_obs_ujy - b.flux_err_ujy));

    const xOf = (lam: number) => padL + ((Math.log10(lam) - logMin) / Math.max(logMax - logMin, 1e-6)) * pw;
    const yOf = (f: number) => padT + ph - ((f - fMin) / Math.max(fMax - fMin, 1e-6)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const yy = padT + (i / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, yy);
      ctx.lineTo(padL + pw, yy);
      ctx.stroke();
    }

    // Best-fit model polyline
    ctx.strokeStyle = th.amber;
    ctx.lineWidth = 2;
    ctx.beginPath();
    bands.forEach((b, i) => {
      const xx = xOf(b.lambda_um);
      const yy = yOf(b.flux_model_ujy);
      if (i === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    });
    ctx.stroke();

    // Observed points + error bars
    for (const b of bands) {
      const xx = xOf(b.lambda_um);
      const yy = yOf(b.flux_obs_ujy);
      const yHi = yOf(b.flux_obs_ujy + b.flux_err_ujy);
      const yLo = yOf(b.flux_obs_ujy - b.flux_err_ujy);
      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(xx, yLo);
      ctx.lineTo(xx, yHi);
      ctx.stroke();

      ctx.fillStyle = th.cyan;
      ctx.beginPath();
      ctx.arc(xx, yy, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const lamTick of [0.4, 0.8, 1.5, 3.0, 4.5]) {
      const xx = xOf(lamTick);
      if (xx >= padL && xx <= padL + pw) {
        ctx.fillText(`${lamTick.toFixed(1)}`, xx, padT + ph + 15);
      }
    }
    ctx.fillText('Observed Wavelength (\u03bcm)', padL + pw * 0.5, h - 5);

    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const fv = fMax - (i / 4) * (fMax - fMin);
      ctx.fillText(fv.toFixed(2), padL - 6, padT + (i / 4) * ph + 4);
    }
  }

  private drawFieldCanvas(): void {
    if (!this.fieldCanvas || !this.data) return;
    const prep = prepCanvas(this.fieldCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();
    const sep = this.data.sextractor;

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const size = Math.min(w - 16, h - 16);
    const ox = (w - size) * 0.5;
    const oy = (h - size) * 0.5;

    // Render 2D image into offscreen canvas
    if (!isValidImageDataDimensions(sep.width, sep.height)) return;
    const off = document.createElement('canvas');
    off.width = sep.width;
    off.height = sep.height;
    const octx = off.getContext('2d');
    if (octx) {
      const imgData = octx.createImageData(sep.width, sep.height);
      const buf = imgData.data;
      if (this.sepViewMode === 'segmap') {
        for (let i = 0; i < sep.segmap.length; i++) {
          const id = sep.segmap[i];
          const p = i * 4;
          if (id === 0) {
            buf[p] = 16;
            buf[p + 1] = 20;
            buf[p + 2] = 28;
            buf[p + 3] = 255;
          } else {
            const hue = (id * 67) % 360;
            const r = Math.round(128 + 110 * Math.cos((hue * Math.PI) / 180));
            const g = Math.round(128 + 110 * Math.cos(((hue - 120) * Math.PI) / 180));
            const b = Math.round(128 + 110 * Math.cos(((hue - 240) * Math.PI) / 180));
            buf[p] = r;
            buf[p + 1] = g;
            buf[p + 2] = b;
            buf[p + 3] = 255;
          }
        }
      } else {
        const srcArr = this.sepViewMode === 'raw' ? sep.image : sep.sub_image;
        const base = this.sepViewMode === 'raw' ? sep.global_back : 0.0;
        const scale = Math.max(sep.global_rms * 2.5, 1e-3);
        const maxNorm = Math.asinh(18.0);
        for (let i = 0; i < srcArr.length; i++) {
          const v = (srcArr[i] - base) / scale;
          const t = Math.max(0, Math.min(1, (Math.asinh(v) + 0.8) / (maxNorm + 0.8)));
          const p = i * 4;
          // Clean high-contrast inferno-inspired grayscale/warm LUT
          buf[p] = Math.round(Math.min(255, Math.pow(t, 0.85) * 255));
          buf[p + 1] = Math.round(Math.min(255, Math.pow(t, 1.35) * 230));
          buf[p + 2] = Math.round(Math.min(255, Math.pow(t, 2.0) * 185 + 24 * (1 - t)));
          buf[p + 3] = 255;
        }
      }
      octx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, ox, oy, size, size);
    }

    // Draw detected Kron aperture ellipses
    const sx = size / sep.width;
    const sy = size / sep.height;
    for (const s of sep.sources) {
      const cx = ox + (s.x + 0.5) * sx;
      const cy = oy + (s.y + 0.5) * sy;
      const rx = Math.max(2, s.kron_a_px * sx);
      const ry = Math.max(2, s.kron_b_px * sy);
      const selected = this.selectedSourceId === s.id;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((s.theta_deg * Math.PI) / 180);
      ctx.strokeStyle = selected ? '#fb7185' : s.deblended ? '#f59e0b' : '#38bdf8';
      ctx.lineWidth = selected ? 2.4 : 1.5;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = selected ? '#fb7185' : '#ffffff';
      ctx.font = `600 10px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(`#${s.id}`, cx + rx * 0.65 + 3, cy - ry * 0.45);
    }

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, size, size);
  }
}
