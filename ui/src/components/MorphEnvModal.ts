import { escapeCsvCell, sanitizeExportFilename, triggerBlobDownload } from '../lib/exportUtils';
import {
  fetchEnvironmentAnalysis,
  fetchMorphologyAnalysis,
  type EnvironmentAnalysisResponse,
  type MorphEnvPreset,
  type MorphologyAnalysisResponse,
  type OpticalViewMode,
  type PopulationGalaxyPoint,
} from '../api/client';
import { store } from '../state/store';
import { setLabRefusal } from '../lib/labRefusal';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';

const VALID_PRESETS: ReadonlySet<MorphEnvPreset> = new Set([
  'active',
  'spiral_disk',
  'elliptical_bulge',
  'major_merger',
]);
const VALID_VIEWS: ReadonlySet<OpticalViewMode> = new Set(['face_on', 'edge_on']);
const VALID_PHOT_MODES: ReadonlySet<PhotDiagramMode> = new Set(['uvj', 'cmd']);
const VALID_TWEB_CLASSES: ReadonlySet<string> = new Set(['node', 'filament', 'sheet', 'void']);
const MAX_CUTOUT_SIZE = 4096;
const MAX_TWEB_GRID = 1024;
const MAX_ERROR_LEN = 200;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isSafeDim(n: unknown, max: number): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max;
}

function clampFrac(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function fmtPct(v: unknown): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '\u2014';
  return `${(clampFrac(v) * 100).toFixed(0)}%`;
}

function fmtSignedFixed(v: unknown, digits = 2): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '\u2014';
  const normalized = Math.abs(v) < 1e-12 ? 0 : v;
  return `${normalized >= 0 ? '+' : ''}${normalized.toFixed(digits)}`;
}

function fmtErrorMessage(err: unknown): string {
  let raw = '';
  if (err instanceof Error) {
    raw = err.message;
  } else if (typeof err === 'string') {
    raw = err;
  } else if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') {
    raw = (err as { message: string }).message;
  } else {
    raw = String(err ?? 'Unknown error');
  }
  const clean = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (!clean) return 'Unknown error';
  return clean.length > MAX_ERROR_LEN ? `${clean.slice(0, MAX_ERROR_LEN)}...` : clean;
}

function csvFiniteFixed(value: unknown, digits: number): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '';
}

export function buildMorphEnvCsv(
  m: MorphologyAnalysisResponse,
  e: EnvironmentAnalysisResponse | null,
): string {
  const mt = m?.metrics;
  const ph = m?.photometry;
  const rows: Array<[string, string | number | boolean, string]> = [
    ['source_label', m?.source_label ?? '', 'label'],
    ['sersic_n', csvFiniteFixed(mt?.sersic?.sersic_n, 4), 'dimensionless'],
    ['r_half_kpc', csvFiniteFixed(mt?.r_half_kpc, 4), 'kpc'],
    ['r_petrosian_kpc', csvFiniteFixed(mt?.r_petrosian_kpc, 4), 'kpc'],
    ['concentration_C', csvFiniteFixed(mt?.concentration_c, 4), 'dimensionless'],
    ['asymmetry_A', csvFiniteFixed(mt?.asymmetry_a, 4), 'dimensionless'],
    ['smoothness_S', csvFiniteFixed(mt?.smoothness_s, 4), 'dimensionless'],
    ['gini', csvFiniteFixed(mt?.gini, 4), 'dimensionless'],
    ['m20', csvFiniteFixed(mt?.m20, 4), 'dex'],
    ['lotz08_is_merger', Boolean(mt?.is_merger), 'bool'],
    ['m_r_abs', csvFiniteFixed(ph?.m_r_abs, 3), 'mag'],
    ['g_minus_r', csvFiniteFixed(ph?.g_minus_r, 3), 'mag'],
    ['u_minus_v', csvFiniteFixed(ph?.u_minus_v, 3), 'mag'],
    ['v_minus_j', csvFiniteFixed(ph?.v_minus_j, 3), 'mag'],
    ['williams09_quiescent', Boolean(ph?.is_quiescent_uvj), 'bool'],
  ];
  if (ph?.star_ages_note) rows.push(['star_ages', ph.star_ages_note, 'label']);
  if (e) {
    const eigs = Array.isArray(e.halo_eigenvalues) ? e.halo_eigenvalues : [];
    const d = e.disperse;
    rows.push(
      ['tweb_class', e.halo_class ?? '', 'class'],
      ['lambda_1', csvFiniteFixed(eigs[0], 4), 'dimensionless'],
      ['lambda_2', csvFiniteFixed(eigs[1], 4), 'dimensionless'],
      ['lambda_3', csvFiniteFixed(eigs[2], 4), 'dimensionless'],
      ['tidal_shear_qR', csvFiniteFixed(e.halo_shear_qr, 4), 'dimensionless'],
      ['disperse_d_skel', csvFiniteFixed(d?.d_skel_mpc_h, 4), 'cMpc/h'],
      ['disperse_d_node', csvFiniteFixed(d?.d_node_mpc_h, 4), 'cMpc/h'],
      ['disperse_d_minima', csvFiniteFixed(d?.d_minima_mpc_h, 4), 'cMpc/h'],
      ['delta_5', csvFiniteFixed(d?.delta_5, 4), 'overdensity'],
    );
  }
  const lines = [
    'metric,value,unit',
    ...rows.map(([metric, value, unit]) =>
      [escapeCsvCell(metric), escapeCsvCell(value), escapeCsvCell(unit)].join(','),
    ),
  ];
  return `${lines.join('\n')}\n`;
}

export interface MorphEnvModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

type PhotDiagramMode = 'uvj' | 'cmd';

function decodeBase64Bytes(b64: unknown): Uint8Array | null {
  if (typeof b64 !== 'string' || b64.length === 0) return null;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function drawFivePointStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  fill: string,
  stroke: string,
): void {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const ang = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + Math.cos(ang) * r;
    const y = cy + Math.sin(ang) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.restore();
}

export function ensureMorphEnvStyles(): void {
  if (typeof document === 'undefined' || !document.head || document.getElementById('cgs-morph-env-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-morph-env-styles';
  style.textContent = `
    .me-backdrop {
      align-items: center;
      padding: 14px;
      z-index: var(--z-modal, 200);
    }
    .me-card {
      width: min(1340px, calc(100vw - 28px));
      height: min(820px, calc(var(--vh, 100vh) - 28px));
      max-height: calc(var(--vh, 100vh) - 28px);
      background: rgba(14, 18, 26, 0.98);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.56);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
    }
    [data-theme='light'] .me-card {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.18);
      box-shadow: 0 20px 56px rgba(17, 19, 24, 0.22);
    }
    .me-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      flex-wrap: nowrap;
    }
    .me-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
    }
    .me-header-icon {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--gold) 15%, transparent);
      color: var(--gold);
      flex-shrink: 0;
    }
    .me-title {
      font-size: 13.5px;
      font-weight: 600;
      letter-spacing: -0.015em;
      margin: 0;
      white-space: nowrap;
    }
    .me-subtitle {
      font-size: 11px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .me-header-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      flex-wrap: nowrap;
    }
    .me-seg {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
    }
    [data-theme='light'] .me-seg,
    [data-theme='light'] .me-btn,
    [data-theme='light'] .me-panel {
      background: #f2f0ea;
      border-color: rgba(17, 19, 24, 0.14);
    }
    [data-theme='light'] .me-panel {
      background: #ffffff;
    }
    .me-seg-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      min-height: 24px;
      font-size: 11px;
      font-weight: 500;
      padding: 3px 7px;
      border-radius: 5px;
      color: var(--text-secondary);
      white-space: nowrap;
      transition: background-color 120ms ease, color 120ms ease;
    }
    .me-seg-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .me-seg-btn.active {
      background: color-mix(in srgb, var(--gold) 20%, var(--bg-panel));
      color: var(--text-primary);
      font-weight: 600;
    }
    [data-theme='light'] .me-seg-btn.active {
      background: #ffffff;
      color: #111318;
      box-shadow: 0 1px 2px rgba(17, 19, 24, 0.12);
    }
    .me-btn {
      font-size: 11px;
      font-weight: 500;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
    }
    .me-btn:hover {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }
    .me-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-template-rows: repeat(2, minmax(0, 1fr));
      gap: 9px;
      padding: 9px 12px;
      overflow: hidden;
    }
    .me-panel {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      padding: 7px 9px 8px;
      gap: 6px;
      overflow: hidden;
    }
    .me-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
      min-height: 20px;
    }
    .me-panel-title {
      font-size: 10.5px;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .me-panel-head-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .me-pill {
      font-size: 10px;
      font-weight: 650;
      padding: 1px 7px;
      border-radius: 999px;
      white-space: nowrap;
      letter-spacing: 0.02em;
    }
    .me-pill.is-merger {
      background: color-mix(in srgb, #ef4444 22%, transparent);
      color: #fca5a5;
      border: 1px solid color-mix(in srgb, #ef4444 45%, transparent);
    }
    [data-theme='light'] .me-pill.is-merger {
      background: #fee2e2;
      color: #991b1b;
      border-color: #fca5a5;
    }
    .me-pill.is-quiescent {
      background: color-mix(in srgb, #f59e0b 20%, transparent);
      color: #fcd34d;
      border: 1px solid color-mix(in srgb, #f59e0b 45%, transparent);
    }
    [data-theme='light'] .me-pill.is-quiescent {
      background: #fef3c7;
      color: #92400e;
      border-color: #fcd34d;
    }
    .me-pill.is-sf {
      background: color-mix(in srgb, #38bdf8 18%, transparent);
      color: #7dd3fc;
      border: 1px solid color-mix(in srgb, #38bdf8 40%, transparent);
    }
    [data-theme='light'] .me-pill.is-sf {
      background: #e0f2fe;
      color: #075985;
      border-color: #7dd3fc;
    }
    .me-pill.is-node {
      background: color-mix(in srgb, #f59e0b 22%, transparent);
      color: #fbbf24;
      border: 1px solid color-mix(in srgb, #f59e0b 45%, transparent);
    }
    [data-theme='light'] .me-pill.is-node {
      background: #fef3c7;
      color: #92400e;
      border-color: #f59e0b;
    }
    .me-pill.is-filament {
      background: color-mix(in srgb, #a855f7 22%, transparent);
      color: #d8b4fe;
      border: 1px solid color-mix(in srgb, #a855f7 45%, transparent);
    }
    [data-theme='light'] .me-pill.is-filament {
      background: #f3e8ff;
      color: #6b21a8;
      border-color: #c084fc;
    }
    .me-pill.is-sheet {
      background: color-mix(in srgb, #14b8a6 22%, transparent);
      color: #5eead4;
      border: 1px solid color-mix(in srgb, #14b8a6 45%, transparent);
    }
    [data-theme='light'] .me-pill.is-sheet {
      background: #ccfbf1;
      color: #115e59;
      border-color: #5eead4;
    }
    .me-pill.is-void {
      background: color-mix(in srgb, #64748b 24%, transparent);
      color: #cbd5e1;
      border: 1px solid color-mix(in srgb, #64748b 45%, transparent);
    }
    [data-theme='light'] .me-pill.is-void {
      background: #e2e8f0;
      color: #334155;
      border-color: #94a3b8;
    }
    .me-readout {
      font-size: 10.5px;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .me-canvas-wrap {
      flex: 1 1 auto;
      min-height: 0;
      min-width: 0;
      position: relative;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas, #0b0e14);
      overflow: hidden;
    }
    [data-theme='light'] .me-canvas-wrap {
      background: #fdfcf9;
    }
    .me-canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
    .me-split-body {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(150px, 0.96fr) minmax(0, 1.18fr);
      gap: 8px;
      overflow: hidden;
    }
    .me-right-stack {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      gap: 6px;
      overflow: hidden;
    }
    .me-kpi-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 4px;
      flex-shrink: 0;
    }
    .me-kpi {
      padding: 4px 6px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    [data-theme='light'] .me-kpi {
      background: #f5f3ed;
      border-color: rgba(17, 19, 24, 0.11);
    }
    .me-kpi-k {
      font-size: 9px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .me-kpi-v {
      font-size: 11.5px;
      font-weight: 650;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .me-bars-box {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 5px 7px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      flex-shrink: 0;
    }
    [data-theme='light'] .me-bars-box {
      background: #f5f3ed;
      border-color: rgba(17, 19, 24, 0.11);
    }
    .me-bar-row {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 10px;
      color: var(--text-secondary);
    }
    .me-bar-lbl {
      width: 34px;
      font-weight: 600;
      flex-shrink: 0;
    }
    .me-bar-track {
      flex: 1 1 auto;
      height: 8px;
      border-radius: 4px;
      overflow: hidden;
      display: flex;
      background: rgba(128, 128, 128, 0.18);
    }
    .me-legend-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
      font-size: 9.5px;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      flex-wrap: wrap;
    }
    .me-swatch {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 2px;
      margin-right: 3px;
      vertical-align: middle;
    }
    .me-disperse-box {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 5px 7px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      gap: 4px;
      overflow: hidden;
    }
    [data-theme='light'] .me-disperse-box {
      background: #f5f3ed;
      border-color: rgba(17, 19, 24, 0.11);
    }
    .me-disperse-title {
      font-size: 9.5px;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--text-secondary);
      display: flex;
      justify-content: space-between;
      gap: 6px;
    }
    .me-disperse-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 4px;
    }
    .me-disperse-cell {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .me-disperse-src {
      font-size: 9.5px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .me-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 5px 12px;
      border-top: 1px solid var(--border-hairline);
      font-size: 10.5px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    @media (max-width: 1120px) {
      .me-subtitle {
        display: none;
      }
      .me-seg-btn {
        padding: 3px 6px;
        font-size: 10.5px;
      }
      .me-kpi-v {
        font-size: 10.5px;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .me-seg-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class MorphEnvModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: MorphEnvModalOptions;

  private subtitleEl!: HTMLElement;
  private cutoutCanvasEl!: HTMLCanvasElement;
  private sersicCanvasEl!: HTMLCanvasElement;
  private giniCanvasEl!: HTMLCanvasElement;
  private uvjCanvasEl!: HTMLCanvasElement;
  private twebCanvasEl!: HTMLCanvasElement;

  private morphKpiEl!: HTMLElement;
  private morphSourceEl!: HTMLElement;
  private giniBadgeEl!: HTMLElement;
  private giniReadoutEl!: HTMLElement;
  private uvjBadgeEl!: HTMLElement;
  private uvjReadoutEl!: HTMLElement;
  private twebBadgeEl!: HTMLElement;
  private twebKpiEl!: HTMLElement;
  private twebBarsEl!: HTMLElement;
  private disperseBoxEl!: HTMLElement;

  private openState = false;
  private preset: MorphEnvPreset = 'active';
  private view: OpticalViewMode = 'face_on';
  private photMode: PhotDiagramMode = 'uvj';
  private morphData: MorphologyAnalysisResponse | null = null;
  private envData: EnvironmentAnalysisResponse | null = null;
  private decodedCutoutRgb: Uint8Array | null = null;

  private hoveredGiniPt: PopulationGalaxyPoint | null = null;
  private hoveredUvjPt: PopulationGalaxyPoint | null = null;

  private ro: ResizeObserver | null = null;
  private _roTargetEl: Element | null = null;
  private unsubStore: (() => void) | null = null;
  private _unbindBackdropClick: (() => void) | null = null;
  private _eventCleanups: Array<() => void> = [];
  private destroyed = false;
  private dataReqSeq = 0;
  private morphReqSeq = 0;
  private drawRafId: number | null = null;

  constructor(opts: MorphEnvModalOptions = {}) {
    ensureMorphEnvStyles();
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'morph-env-modal';
    this.el.className = 'modal-backdrop me-backdrop';
    this.el.setAttribute('data-morph-env-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.drawAll();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="me-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-morph-env-title"
        tabindex="-1"
        data-morph-env-dialog
      >
        <div class="me-header">
          <div class="me-title-group">
            <span class="me-header-icon" aria-hidden="true">${iconSvg('morph-web', 15)}</span>
            <h2 id="cgs-morph-env-title" class="me-title">Optical Morphology, UVJ &amp; Cosmic Web</h2>
            <span class="me-subtitle mono" data-slot="me-subtitle" role="status" aria-live="polite">CAS / Gini-M20 / Williams+09 UVJ / T-Web</span>
          </div>
          <div class="me-header-controls">
            <div class="me-seg" role="group" aria-label="Galaxy morphology preset">
              <button type="button" class="me-seg-btn active" data-me-preset="active" aria-pressed="true">Active Snapshot</button>
              <button type="button" class="me-seg-btn" data-me-preset="spiral_disk" aria-pressed="false">Spiral Disk (n~1)</button>
              <button type="button" class="me-seg-btn" data-me-preset="elliptical_bulge" aria-pressed="false">Elliptical (n~4)</button>
              <button type="button" class="me-seg-btn" data-me-preset="major_merger" aria-pressed="false">Major Merger</button>
            </div>
            <div class="me-seg" role="group" aria-label="Optical projection view">
              <button type="button" class="me-seg-btn active" data-me-view="face_on" aria-pressed="true">Face-on</button>
              <button type="button" class="me-seg-btn" data-me-view="edge_on" aria-pressed="false">Edge-on</button>
            </div>
            <button type="button" class="me-btn" data-me-export-csv data-tooltip="Export CAS, Gini-M20, Sersic profile, UVJ & T-Web CSV">
              ${iconSvg('download', 12)}<span>CSV</span>
            </button>
            <button type="button" class="me-btn" data-me-export-png data-tooltip="Export 2x2 publication diagnostic figure PNG">
              <span>PNG</span>
            </button>
            <button type="button" class="icon-btn" data-me-close aria-label="Close Optical Morphology and Cosmic Web" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="me-grid">
          <section class="me-panel" aria-label="Optical gri Cutout and 1D Sersic Profile">
            <div class="me-panel-head">
              <span class="me-panel-title">1. Optical gri, Isophotes &amp; Sersic</span>
              <span class="me-readout mono" data-slot="me-morph-source">Loading cutout...</span>
            </div>
            <div class="me-split-body">
              <div class="me-canvas-wrap">
                <canvas role="img" class="me-canvas" data-slot="me-cutout-canvas" aria-label="Morph Env me cutout plot"></canvas>
              </div>
              <div class="me-right-stack">
                <div class="me-kpi-grid" data-slot="me-morph-kpi"></div>
                <div class="me-canvas-wrap">
                  <canvas role="img" class="me-canvas" data-slot="me-sersic-canvas" aria-label="Morph Env me sersic plot"></canvas>
                </div>
              </div>
            </div>
          </section>

          <section class="me-panel" aria-label="Lotz+04/08 Gini-M20 Merger Plane">
            <div class="me-panel-head">
              <span class="me-panel-title">2. Lotz+04/08 Gini-M20 Merger Plane</span>
              <div class="me-panel-head-right">
                <span class="me-readout mono" data-slot="me-gini-readout"></span>
                <span class="me-pill is-sf" data-slot="me-gini-badge">Disk</span>
              </div>
            </div>
            <div class="me-canvas-wrap">
              <canvas role="img" class="me-canvas" data-slot="me-gini-canvas" style="cursor:crosshair" aria-label="Morph Env me gini plot"></canvas>
            </div>
          </section>

          <section class="me-panel" aria-label="Williams+09 UVJ Quenching and SDSS CMD">
            <div class="me-panel-head">
              <span class="me-panel-title">3. Photometry (UVJ / CMD)</span>
              <div class="me-panel-head-right">
                <span class="me-readout mono" data-slot="me-uvj-readout"></span>
                <span class="me-pill is-sf" data-slot="me-uvj-badge">SF</span>
                <div class="me-seg" role="group" aria-label="Photometry diagram toggle">
                  <button type="button" class="me-seg-btn active" data-me-phot="uvj" aria-pressed="true">UVJ</button>
                  <button type="button" class="me-seg-btn" data-me-phot="cmd" aria-pressed="false">g-r CMD</button>
                </div>
              </div>
            </div>
            <div class="me-canvas-wrap">
              <canvas role="img" class="me-canvas" data-slot="me-uvj-canvas" style="cursor:crosshair" aria-label="Morph Env me uvj plot"></canvas>
            </div>
          </section>

          <section class="me-panel" aria-label="Cosmic Web T-Web Tidal Tensor and DisPerSE Compass">
            <div class="me-panel-head">
              <span class="me-panel-title">4. Cosmic Web T-Web Tidal Tensor &amp; DisPerSE Compass</span>
              <div class="me-panel-head-right">
                <span class="me-pill is-filament" data-slot="me-tweb-badge">Filament</span>
              </div>
            </div>
            <div class="me-split-body">
              <div class="me-canvas-wrap">
                <canvas role="img" class="me-canvas" data-slot="me-tweb-canvas" aria-label="Morph Env me tweb plot"></canvas>
              </div>
              <div class="me-right-stack">
                <div class="me-kpi-grid" data-slot="me-tweb-kpi"></div>
                <div class="me-bars-box" data-slot="me-tweb-bars"></div>
                <div class="me-disperse-box" data-slot="me-disperse-box"></div>
              </div>
            </div>
          </section>
        </div>

        <div class="me-footer">
          <span class="mono">Conselice+03 CAS, Lotz+04/08 G &gt; -0.14 M20 + 0.33, Williams+09 UVJ, Hahn+07 / Forero-Romero+09 T-Web</span>
          <span class="mono">Hover scatter clouds for galaxy telemetry, Esc to close</span>
        </div>
      </div>
    `;

    this.subtitleEl = this.el.querySelector('[data-slot="me-subtitle"]')!;
    this.cutoutCanvasEl = this.el.querySelector('[data-slot="me-cutout-canvas"]')!;
    this.sersicCanvasEl = this.el.querySelector('[data-slot="me-sersic-canvas"]')!;
    this.giniCanvasEl = this.el.querySelector('[data-slot="me-gini-canvas"]')!;
    this.uvjCanvasEl = this.el.querySelector('[data-slot="me-uvj-canvas"]')!;
    this.twebCanvasEl = this.el.querySelector('[data-slot="me-tweb-canvas"]')!;
    this.morphKpiEl = this.el.querySelector('[data-slot="me-morph-kpi"]')!;
    this.morphSourceEl = this.el.querySelector('[data-slot="me-morph-source"]')!;
    this.giniBadgeEl = this.el.querySelector('[data-slot="me-gini-badge"]')!;
    this.giniReadoutEl = this.el.querySelector('[data-slot="me-gini-readout"]')!;
    this.uvjBadgeEl = this.el.querySelector('[data-slot="me-uvj-badge"]')!;
    this.uvjReadoutEl = this.el.querySelector('[data-slot="me-uvj-readout"]')!;
    this.twebBadgeEl = this.el.querySelector('[data-slot="me-tweb-badge"]')!;
    this.twebKpiEl = this.el.querySelector('[data-slot="me-tweb-kpi"]')!;
    this.twebBarsEl = this.el.querySelector('[data-slot="me-tweb-bars"]')!;
    this.disperseBoxEl = this.el.querySelector('[data-slot="me-disperse-box"]')!;
  }

  private cancelDrawRaf(): void {
    if (this.drawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawRafId);
    }
    this.drawRafId = null;
  }

  private scheduleDrawAll(): void {
    if (this.destroyed || !this.openState) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.drawAll();
      return;
    }
    this.cancelDrawRaf();
    this.drawRafId = requestAnimationFrame(() => {
      this.drawRafId = null;
      if (this.destroyed || !this.openState) return;
      this.drawAll();
    });
  }

  private bindEvents(): void {
    const listen = (target: EventTarget | null, type: string, handler: EventListener) => {
      if (!target) return;
      target.addEventListener(type, handler);
      this._eventCleanups.push(() => target.removeEventListener(type, handler));
    };

    this._unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());
    listen(this.el.querySelector('[data-me-close]'), 'click', () => this.close());

    this.el.querySelectorAll<HTMLButtonElement>('[data-me-preset]').forEach((btn) => {
      listen(btn, 'click', () => {
        const next = btn.dataset.mePreset as MorphEnvPreset;
        if (!next || !VALID_PRESETS.has(next)) return;
        this.preset = next;
        this.syncHeaderButtons();
        uisfx.play('select');
        void this.refreshData();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-me-view]').forEach((btn) => {
      listen(btn, 'click', () => {
        const next = btn.dataset.meView as OpticalViewMode;
        if (!next || !VALID_VIEWS.has(next) || next === this.view) return;
        this.view = next;
        this.syncHeaderButtons();
        uisfx.play('select');
        void this.refreshMorphologyOnly();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-me-phot]').forEach((btn) => {
      listen(btn, 'click', () => {
        const next = btn.dataset.mePhot as PhotDiagramMode;
        if (!next || !VALID_PHOT_MODES.has(next) || next === this.photMode) return;
        this.photMode = next;
        this.hoveredUvjPt = null;
        this.syncHeaderButtons();
        uisfx.play('select');
        this.drawUvjOrCmd();
      });
    });

    listen(this.el.querySelector('[data-me-export-csv]'), 'click', () => this.exportCsv());
    listen(this.el.querySelector('[data-me-export-png]'), 'click', () => this.exportPng());

    listen(this.giniCanvasEl, 'mousemove', (e) => this.handleGiniHover(e as MouseEvent));
    listen(this.giniCanvasEl, 'mouseleave', () => {
      this.hoveredGiniPt = null;
      this.syncGiniReadout();
      this.drawGiniM20();
    });

    listen(this.uvjCanvasEl, 'mousemove', (e) => this.handleUvjHover(e as MouseEvent));
    listen(this.uvjCanvasEl, 'mouseleave', () => {
      this.hoveredUvjPt = null;
      this.syncUvjReadout();
      this.drawUvjOrCmd();
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (!this.destroyed && this.openState) this.drawAll();
      });
      const gridEl = this.el.querySelector('.me-grid');
      if (gridEl) this._roTargetEl = gridEl;
    }
  }

  private syncHeaderButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-me-preset]').forEach((b) => {
      const act = b.dataset.mePreset === this.preset;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-me-view]').forEach((b) => {
      const act = b.dataset.meView === this.view;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-me-phot]').forEach((b) => {
      const act = b.dataset.mePhot === this.photMode;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
    if (this.morphData?.photometry && this.uvjReadoutEl) {
      const p = this.morphData.photometry;
      this.uvjReadoutEl.textContent =
        this.photMode === 'uvj'
          ? `U-V=${safeFixed(p.u_minus_v, 2)}, V-J=${safeFixed(p.v_minus_j, 2)}, A_V=${safeFixed(p.av_dust_mag, 2)}`
          : `M_r=${safeFixed(p.m_r_abs, 2)}, g-r=${safeFixed(p.g_minus_r, 2)}, A_V=${safeFixed(p.av_dust_mag, 2)}`;
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialPreset?: MorphEnvPreset): void {
    if (this.destroyed) return;
    if (this.ro && this._roTargetEl) this.ro.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (initialPreset && VALID_PRESETS.has(initialPreset)) {
      this.preset = initialPreset;
      this.syncHeaderButtons();
    }
    uisfx.play('popover-open');
    void this.refreshData();
  }

  close(opts: { silent?: boolean } = {}): void {
    this.dataReqSeq++;
    this.morphReqSeq++;
    this.cancelDrawRaf();
    this.ro?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private inferActiveSubhaloId(): number | undefined {
    const id = store.get()?.activeObject?.id;
    if (typeof id !== 'string') return undefined;
    const m = id.match(/(\d{4,7})/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 0) return n;
    }
    return undefined;
  }

  private async refreshMorphologyOnly(): Promise<void> {
    if (this.destroyed) return;
    const mSeq = ++this.morphReqSeq;
    try {
      const subId = this.preset === 'active' ? this.inferActiveSubhaloId() : undefined;
      const morph = await fetchMorphologyAnalysis({
        preset: this.preset,
        view: this.view,
        subhalo_id: subId,
      });
      if (this.destroyed || !this.openState || mSeq !== this.morphReqSeq) return;
      if (!isPlainObject(morph)) {
        throw new Error('Invalid morphology payload');
      }
      this.morphData = morph as unknown as MorphologyAnalysisResponse;
      this.decodedCutoutRgb = decodeBase64Bytes(morph.cutout_rgb_base64);
      this.syncDomSummaries();
      this.scheduleDrawAll();
    } catch (err) {
      if (this.destroyed || !this.openState || mSeq !== this.morphReqSeq) return;
      if (this.subtitleEl) {
        this.subtitleEl.textContent = `Error: ${fmtErrorMessage(err)}`;
      }
    }
  }

  private async refreshData(): Promise<void> {
    if (this.destroyed) return;
    const dSeq = ++this.dataReqSeq;
    const mSeq = ++this.morphReqSeq;
    if (this.subtitleEl) {
      this.subtitleEl.textContent = 'Computing optical morphology and 3D T-Web tidal tensor...';
    }
    try {
      const subId = this.preset === 'active' ? this.inferActiveSubhaloId() : undefined;
      const [morph, env] = await Promise.all([
        fetchMorphologyAnalysis({
          preset: this.preset,
          view: this.view,
          subhalo_id: subId,
        }),
        fetchEnvironmentAnalysis({
          preset: this.preset,
          grid_n: 32,
          subhalo_id: subId,
        }),
      ]);
      if (this.destroyed || !this.openState || dSeq !== this.dataReqSeq) return;
      if (!isPlainObject(morph) || !isPlainObject(env)) {
        throw new Error('Invalid morphology or environment payload');
      }
      if (mSeq === this.morphReqSeq) {
        this.morphData = morph as unknown as MorphologyAnalysisResponse;
        this.decodedCutoutRgb = decodeBase64Bytes(morph.cutout_rgb_base64);
      }
      this.envData = env as unknown as EnvironmentAnalysisResponse;
      setLabRefusal(this.el, '.me-grid', null);
      this.syncDomSummaries();
      this.scheduleDrawAll();
    } catch (err) {
      if (this.destroyed || !this.openState || dSeq !== this.dataReqSeq) return;
      this.morphData = null;
      this.envData = null;
      setLabRefusal(this.el, '.me-grid', fmtErrorMessage(err));
      if (this.subtitleEl && mSeq === this.morphReqSeq) {
        this.subtitleEl.textContent = `Error: ${fmtErrorMessage(err)}`;
      }
    }
  }

  private syncDomSummaries(): void {
    if (this.destroyed) return;
    const m = this.morphData;
    const e = this.envData;

    if (m) {
      if (this.subtitleEl) {
        this.subtitleEl.textContent = `${String(m.source_label ?? '\u2014')}, ${String(m.population_source ?? '\u2014')}`;
      }
      if (this.morphSourceEl) {
        this.morphSourceEl.textContent = `${String(m.image_source ?? '\u2014')} (${safeFixed(m.fov_kpc, 0)} kpc)`;
      }

      const mt = m.metrics;
      if (this.morphKpiEl) {
        this.morphKpiEl.innerHTML = `
          <div class="me-kpi"><span class="me-kpi-k">${formatMathHtml('Sérsic n')}</span><span class="me-kpi-v">${safeFixed(mt?.sersic?.sersic_n, 2)}</span></div>
          <div class="me-kpi"><span class="me-kpi-k">${formatMathHtml('R_e / R_P')}</span><span class="me-kpi-v">${safeFixed(mt?.r_half_kpc, 1)} / ${safeFixed(mt?.r_petrosian_kpc, 1)} kpc</span></div>
          <div class="me-kpi"><span class="me-kpi-k">Conc. C</span><span class="me-kpi-v">${safeFixed(mt?.concentration_c, 2)}</span></div>
          <div class="me-kpi"><span class="me-kpi-k">Asym. A</span><span class="me-kpi-v">${safeFixed(mt?.asymmetry_a, 3)}</span></div>
          <div class="me-kpi"><span class="me-kpi-k">Clump S</span><span class="me-kpi-v">${safeFixed(mt?.smoothness_s, 3)}</span></div>
          <div class="me-kpi"><span class="me-kpi-k">${formatMathHtml('G / M20')}</span><span class="me-kpi-v">${safeFixed(mt?.gini, 2)} / ${safeFixed(mt?.m20, 2)}</span></div>
        `;
      }

      const locus = typeof mt?.morph_locus === 'string' ? mt.morph_locus : '\u2014';
      if (this.giniBadgeEl) {
        this.giniBadgeEl.textContent = locus;
        this.giniBadgeEl.className = `me-pill ${
          mt?.is_merger ? 'is-merger' : locus.startsWith('E') ? 'is-quiescent' : 'is-sf'
        }`;
      }
      this.syncGiniReadout();

      const ph = m.photometry;
      const uvjClass = typeof ph?.uvj_class === 'string' && ph.uvj_class ? ph.uvj_class : '\u2014';
      if (this.uvjBadgeEl) {
        this.uvjBadgeEl.textContent = uvjClass;
        this.uvjBadgeEl.className = `me-pill ${ph?.is_quiescent_uvj ? 'is-quiescent' : 'is-sf'}`;
      }
      this.syncUvjReadout();
      const ages = ph?.star_ages_note;
      this.uvjCanvasEl?.setAttribute('aria-label', `Rest-frame colours of the galaxy${ages ? `. ${ages}` : ''}`);
    }

    if (e) {
      const safeClass = VALID_TWEB_CLASSES.has(e.halo_class) ? e.halo_class : 'void';
      if (this.twebBadgeEl) {
        this.twebBadgeEl.innerHTML = formatMathHtml(
          `${String(e.halo_class_label ?? '\u2014')} (qR=${safeFixed(e.halo_shear_qr, 2)})`,
        );
        this.twebBadgeEl.className = `me-pill is-${safeClass}`;
      }

      const eigs = Array.isArray(e.halo_eigenvalues) ? e.halo_eigenvalues : [];
      if (this.twebKpiEl) {
        this.twebKpiEl.innerHTML = `
          <div class="me-kpi"><span class="me-kpi-k">${formatMathHtml('lambda_1')}</span><span class="me-kpi-v">${safeFixed(eigs[0], 2)}</span></div>
          <div class="me-kpi"><span class="me-kpi-k">${formatMathHtml('lambda_2')}</span><span class="me-kpi-v">${safeFixed(eigs[1], 2)}</span></div>
          <div class="me-kpi"><span class="me-kpi-k">${formatMathHtml('lambda_3')}</span><span class="me-kpi-v">${safeFixed(eigs[2], 2)}</span></div>
        `;
      }

      const f = e.fractions;
      const cNode = '#f59e0b';
      const cFil = '#8b5cf6';
      const cSheet = '#14b8a6';
      const cVoid = '#475569';
      if (this.twebBarsEl) {
        this.twebBarsEl.innerHTML = `
          <div class="me-bar-row">
            <span class="me-bar-lbl">Vol</span>
            <div class="me-bar-track" data-tooltip="Volume filling fractions">
              <span style="width:${clampFrac(f?.f_vol_node) * 100}%;background:${cNode}"></span>
              <span style="width:${clampFrac(f?.f_vol_filament) * 100}%;background:${cFil}"></span>
              <span style="width:${clampFrac(f?.f_vol_sheet) * 100}%;background:${cSheet}"></span>
              <span style="width:${clampFrac(f?.f_vol_void) * 100}%;background:${cVoid}"></span>
            </div>
          </div>
          <div class="me-bar-row">
            <span class="me-bar-lbl">Mass</span>
            <div class="me-bar-track" data-tooltip="Mass filling fractions">
              <span style="width:${clampFrac(f?.f_mass_node) * 100}%;background:${cNode}"></span>
              <span style="width:${clampFrac(f?.f_mass_filament) * 100}%;background:${cFil}"></span>
              <span style="width:${clampFrac(f?.f_mass_sheet) * 100}%;background:${cSheet}"></span>
              <span style="width:${clampFrac(f?.f_mass_void) * 100}%;background:${cVoid}"></span>
            </div>
          </div>
          <div class="me-legend-row mono">
            <span><i class="me-swatch" style="background:${cNode}"></i>Node ${fmtPct(f?.f_vol_node)}</span>
            <span><i class="me-swatch" style="background:${cFil}"></i>Fil ${fmtPct(f?.f_vol_filament)}</span>
            <span><i class="me-swatch" style="background:${cSheet}"></i>Sheet ${fmtPct(f?.f_vol_sheet)}</span>
            <span><i class="me-swatch" style="background:${cVoid}"></i>Void ${fmtPct(f?.f_vol_void)}</span>
          </div>
        `;
      }

      const d = e.disperse;
      const srcLabel = String(d?.source_label ?? '\u2014');
      if (this.disperseBoxEl) {
        this.disperseBoxEl.innerHTML = `
          <div class="me-disperse-title">
            <span>DisPerSE Compass</span>
            <span class="mono">${d ? 'Catalog Match' : 'No catalogue'}</span>
          </div>
          <div class="me-disperse-grid">
            <div class="me-disperse-cell"><span class="me-kpi-k">${formatMathHtml('d_skel')}</span><span class="me-kpi-v">${safeFixed(d?.d_skel_mpc_h, 2)} Mpc/h</span></div>
            <div class="me-disperse-cell"><span class="me-kpi-k">${formatMathHtml('d_node')}</span><span class="me-kpi-v">${safeFixed(d?.d_node_mpc_h, 2)} Mpc/h</span></div>
            <div class="me-disperse-cell"><span class="me-kpi-k">${formatMathHtml('d_minima')}</span><span class="me-kpi-v">${safeFixed(d?.d_minima_mpc_h, 2)} Mpc/h</span></div>
            <div class="me-disperse-cell"><span class="me-kpi-k">${formatMathHtml('d_saddle_1')}</span><span class="me-kpi-v">${safeFixed(d?.d_saddle_1_mpc_h, 2)} Mpc/h</span></div>
            <div class="me-disperse-cell"><span class="me-kpi-k">${formatMathHtml('delta_5')}</span><span class="me-kpi-v">${fmtSignedFixed(d?.delta_5, 2)}</span></div>
            <div class="me-disperse-cell"><span class="me-kpi-k">Box / Rs</span><span class="me-kpi-v">${safeFixed(e.box_size_mpc, 1)} / ${safeFixed(e.smoothing_mpc, 2)}</span></div>
          </div>
          <div class="me-disperse-src mono" data-tooltip="${escapeHtml(srcLabel)}">${escapeHtml(srcLabel)}</div>
        `;
      }
    }
  }

  private syncGiniReadout(): void {
    if (!this.giniReadoutEl) return;
    if (this.hoveredGiniPt) {
      const p = this.hoveredGiniPt;
      this.giniReadoutEl.innerHTML = formatMathHtml(
        `ID ${safeFixed(p.id, 0)}, G=${safeFixed(p.gini, 3)}, M20=${safeFixed(p.m20, 2)}, n=${safeFixed(p.sersic_n, 1)}`,
      );
    } else if (this.morphData?.metrics) {
      const mt = this.morphData.metrics;
      this.giniReadoutEl.innerHTML = formatMathHtml(
        `Active: G=${safeFixed(mt.gini, 3)}, M20=${safeFixed(mt.m20, 2)}, S=${fmtSignedFixed(mt.s_g_m20, 3)}`,
      );
    }
  }

  private syncUvjReadout(): void {
    if (!this.uvjReadoutEl) return;
    if (this.hoveredUvjPt) {
      const p = this.hoveredUvjPt;
      this.uvjReadoutEl.innerHTML = formatMathHtml(
        this.photMode === 'uvj'
          ? `ID ${safeFixed(p.id, 0)}, U-V=${safeFixed(p.u_minus_v, 2)}, V-J=${safeFixed(p.v_minus_j, 2)}`
          : `ID ${safeFixed(p.id, 0)}, M_r=${safeFixed(p.m_r_abs, 2)}, g-r=${safeFixed(p.g_minus_r, 2)}`,
      );
    } else if (this.morphData?.photometry) {
      const ph = this.morphData.photometry;
      this.uvjReadoutEl.innerHTML = formatMathHtml(
        this.photMode === 'uvj'
          ? `U-V=${safeFixed(ph.u_minus_v, 2)}, V-J=${safeFixed(ph.v_minus_j, 2)}, A_V=${safeFixed(ph.av_dust_mag, 2)}`
          : `M_r=${safeFixed(ph.m_r_abs, 2)}, g-r=${safeFixed(ph.g_minus_r, 2)}, A_V=${safeFixed(ph.av_dust_mag, 2)}`,
      );
    }
  }

  private prepCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(10, Math.floor(Number.isFinite(rect.width) ? rect.width : 10));
    const h = Math.max(10, Math.floor(Number.isFinite(rect.height) ? rect.height : 10));
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = Math.min(2, Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1);
    const pw = Math.floor(w * dpr);
    const ph = Math.floor(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private palette() {
    const st = store.get();
    const isLight = st.theme === 'light';
    const isCvd = st.colorblindSafe;
    return {
      isLight,
      isCvd,
      bg: isLight ? '#fdfcf9' : '#0b0e14',
      grid: isLight ? 'rgba(17, 19, 24, 0.11)' : 'rgba(255, 255, 255, 0.09)',
      axis: isLight ? 'rgba(17, 19, 24, 0.45)' : 'rgba(255, 255, 255, 0.35)',
      text: isLight ? '#1e2430' : '#d8dee9',
      muted: isLight ? '#525b6c' : '#8b95a7',
      sfDot: isCvd ? (isLight ? 'rgba(0, 114, 178, 0.62)' : 'rgba(86, 180, 233, 0.62)') : (isLight ? 'rgba(2, 132, 199, 0.60)' : 'rgba(56, 189, 248, 0.58)'),
      qDot: isCvd ? (isLight ? 'rgba(213, 94, 0, 0.68)' : 'rgba(230, 159, 0, 0.68)') : (isLight ? 'rgba(220, 38, 38, 0.62)' : 'rgba(248, 113, 113, 0.64)'),
      mDot: isCvd ? (isLight ? 'rgba(204, 121, 167, 0.78)' : 'rgba(204, 121, 167, 0.78)') : (isLight ? 'rgba(147, 51, 234, 0.72)' : 'rgba(192, 132, 252, 0.76)'),
      starFill: '#fbbf24',
      starStroke: isLight ? '#111318' : '#0b0e14',
      mergerFill: isLight ? 'rgba(239, 68, 68, 0.09)' : 'rgba(239, 68, 68, 0.14)',
      mergerLine: isLight ? '#dc2626' : '#f87171',
      quiescentFill: isLight ? 'rgba(217, 119, 6, 0.10)' : 'rgba(245, 158, 11, 0.13)',
      quiescentLine: isLight ? '#b45309' : '#fbbf24',
    };
  }

  private drawAll(): void {
    if (this.destroyed) return;
    this.drawCutout();
    this.drawSersicProfile();
    this.drawGiniM20();
    this.drawUvjOrCmd();
    this.drawTWebSlice();
  }

  private drawCutout(): void {
    const prep = this.prepCanvas(this.cutoutCanvasEl);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.palette();
    ctx.fillStyle = '#06080e';
    ctx.fillRect(0, 0, w, h);

    const m = this.morphData;
    const rgb = this.decodedCutoutRgb;
    if (!m || !rgb) return;

    const side = Math.min(w, h);
    const ox = Math.floor((w - side) / 2);
    const oy = Math.floor((h - side) / 2);

    const sz = m.cutout_size;
    if (!isSafeDim(sz, MAX_CUTOUT_SIZE) || rgb.length < sz * sz * 3) return;
    const off = document.createElement('canvas');
    off.width = sz;
    off.height = sz;
    const octx = off.getContext('2d');
    if (octx) {
      const imgData = octx.createImageData(sz, sz);
      for (let i = 0, j = 0; i < sz * sz; i++, j += 4) {
        imgData.data[j] = rgb[i * 3];
        imgData.data[j + 1] = rgb[i * 3 + 1];
        imgData.data[j + 2] = rgb[i * 3 + 2];
        imgData.data[j + 3] = 255;
      }
      octx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, ox, oy, side, side);
    }

    // Overlay elliptical isophotes for R_e (gold) and R_P (cyan)
    const mt = m.metrics;
    const scale = side / sz;
    const cxValid =
      mt &&
      Number.isFinite(mt.centroid_x_px) &&
      Number.isFinite(mt.centroid_y_px);
    if (cxValid) {
      const cx = ox + (mt.centroid_x_px + 0.5) * scale;
      const cy = oy + (mt.centroid_y_px + 0.5) * scale;
      const ellip = Number.isFinite(mt.ellipticity) ? Math.max(0, Math.min(0.99, mt.ellipticity)) : 0;
      const q = Math.max(0.25, 1.0 - ellip);
      const pa = Number.isFinite(mt.position_angle_deg)
        ? (mt.position_angle_deg * Math.PI) / 180
        : 0;

      const drawIso = (rPx: number, color: string, dash: number[]) => {
        if (!Number.isFinite(rPx) || rPx <= 0) return;
        const a = (rPx / Math.sqrt(q)) * scale;
        const b = rPx * Math.sqrt(q) * scale;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(pa);
        ctx.beginPath();
        ctx.ellipse(0, 0, Math.max(2, a), Math.max(2, b), 0, 0, Math.PI * 2);
        ctx.setLineDash(dash);
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = color;
        ctx.stroke();
        ctx.restore();
      };

      drawIso(mt.r_petrosian_px, '#38bdf8', [5, 3]);
      drawIso(mt.r_half_px, '#fbbf24', []);

      // Centroid crosshair
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - 4, cy);
      ctx.lineTo(cx + 4, cy);
      ctx.moveTo(cx, cy - 4);
      ctx.lineTo(cx, cy + 4);
      ctx.stroke();
    }

    // Scalebar (10 kpc)
    if (typeof m.fov_kpc === 'number' && Number.isFinite(m.fov_kpc) && m.fov_kpc > 0) {
      const barKpc = m.fov_kpc >= 30 ? 10 : 5;
      const barPx = (barKpc / m.fov_kpc) * side;
      const bx = ox + 10;
      const by = oy + side - 12;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + barPx, by);
      ctx.stroke();

      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`${barKpc} kpc`, bx, by - 5);
    }

    // Compact legend top-left
    ctx.fillStyle = 'rgba(6, 8, 14, 0.72)';
    ctx.fillRect(ox + 6, oy + 6, 108, 18);
    ctx.fillStyle = '#fbbf24';
    drawMathText(ctx, `R_e`, ox + 11, oy + 18, { align: 'left' });
    ctx.fillStyle = '#38bdf8';
    drawMathText(ctx, `R_p`, ox + 36, oy + 18, { align: 'left' });
    ctx.fillStyle = '#d8dee9';
    ctx.fillText(this.view === 'edge_on' ? 'EDGE' : 'FACE', ox + 64, oy + 18);
    void pal;
  }

  private drawSersicProfile(): void {
    const prep = this.prepCanvas(this.sersicCanvasEl);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.palette();
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const s = this.morphData?.metrics?.sersic;
    if (
      !s ||
      !Array.isArray(s.r_kpc) ||
      !Array.isArray(s.mu_r) ||
      !Array.isArray(s.sersic_model_mu) ||
      s.r_kpc.length < 2
    ) {
      return;
    }

    const pad = { l: 42, r: 10, t: 16, b: 24 };
    const pw = Math.max(10, w - pad.l - pad.r);
    const ph = Math.max(10, h - pad.t - pad.b);

    let rMaxRaw = -Infinity;
    for (const r of s.r_kpc) {
      if (typeof r === 'number' && Number.isFinite(r) && r > rMaxRaw) rMaxRaw = r;
    }
    if (!Number.isFinite(rMaxRaw) || rMaxRaw <= 0) return;
    const rMax = rMaxRaw * 1.05;

    let muMinRaw = Infinity;
    let muMaxRaw = -Infinity;
    for (const v of s.mu_r) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < muMinRaw) muMinRaw = v;
        if (v > muMaxRaw) muMaxRaw = v;
      }
    }
    for (const v of s.sersic_model_mu) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < muMinRaw) muMinRaw = v;
        if (v > muMaxRaw) muMaxRaw = v;
      }
    }
    if (!Number.isFinite(muMinRaw) || !Number.isFinite(muMaxRaw)) return;
    const muMin = Math.floor(muMinRaw - 0.5);
    const muMax = Math.ceil(muMaxRaw + 0.5);

    const xOf = (r: number) => pad.l + (r / rMax) * pw;
    // Brighter magnitudes (lower numerical mu) are at the TOP
    const yOf = (mu: number) => pad.t + ((mu - muMin) / Math.max(1, muMax - muMin)) * ph;

    // Gridlines
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (i / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
    }

    // Sersic fit curve
    ctx.strokeStyle = pal.isLight ? '#b45309' : '#fbbf24';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < s.r_kpc.length; i++) {
      const r = s.r_kpc[i];
      const mu = s.sersic_model_mu[i];
      if (!Number.isFinite(r) || !Number.isFinite(mu)) {
        started = false;
        continue;
      }
      const x = xOf(r);
      const y = yOf(mu);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Measured isophote dots
    ctx.fillStyle = pal.isLight ? '#0284c7' : '#38bdf8';
    for (let i = 0; i < s.r_kpc.length; i++) {
      const r = s.r_kpc[i];
      const mu = s.mu_r[i];
      if (!Number.isFinite(r) || !Number.isFinite(mu)) continue;
      ctx.beginPath();
      ctx.arc(xOf(r), yOf(mu), 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Axes & Labels
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.muted;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(muMin.toFixed(0), pad.l - 4, pad.t + 8);
    ctx.fillText(((muMin + muMax) / 2).toFixed(0), pad.l - 4, pad.t + ph / 2 + 3);
    ctx.fillText(muMax.toFixed(0), pad.l - 4, pad.t + ph);

    ctx.textAlign = 'center';
    ctx.fillText('0', pad.l, h - 6);
    ctx.fillText(`${(rMax * 0.5).toFixed(1)}`, pad.l + pw * 0.5, h - 6);
    ctx.fillText(`${rMax.toFixed(1)} kpc`, pad.l + pw - 16, h - 6);

    ctx.textAlign = 'left';
    ctx.fillStyle = pal.text;
    ctx.fillText(
      `1D Isophotes vs Sersic n=${safeFixed(s.sersic_n, 2)} (RMS=${safeFixed(s.rms_residual_mag, 2)} mag)`,
      pad.l + 4,
      pad.t - 4,
    );

    ctx.save();
    ctx.translate(11, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = pal.muted;
    drawMathText(ctx, 'mu_r', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();
  }

  private giniPlotBox(w: number, h: number) {
    return {
      l: 48,
      r: 14,
      t: 14,
      b: 32,
      pw: Math.max(10, w - 62),
      ph: Math.max(10, h - 46),
      // Astronomical convention: M20 goes from -0.4 (left, mergers) to -2.7 (right, ellipticals) OR -2.7 left to -0.4 right.
      // Lotz+04/08 canonical figure puts M20 = -0.5 on the LEFT and M20 = -2.7 on the RIGHT (brighter/more concentrated to right)!
      m20Left: -0.35,
      m20Right: -2.75,
      gMin: 0.34,
      gMax: 0.74,
    };
  }

  private drawGiniM20(): void {
    const prep = this.prepCanvas(this.giniCanvasEl);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.palette();
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const m = this.morphData;
    if (!m) return;

    const b = this.giniPlotBox(w, h);
    const xOf = (m20: number) => b.l + ((m20 - b.m20Left) / (b.m20Right - b.m20Left)) * b.pw;
    const yOf = (g: number) => b.t + (1 - (g - b.gMin) / (b.gMax - b.gMin)) * b.ph;

    // Shaded Lotz+08 Merger region: G > -0.14 * M20 + 0.33
    ctx.save();
    ctx.beginPath();
    ctx.rect(b.l, b.t, b.pw, b.ph);
    ctx.clip();

    const gLineLeft = -0.14 * b.m20Left + 0.33;
    const gLineRight = -0.14 * b.m20Right + 0.33;
    ctx.beginPath();
    ctx.moveTo(xOf(b.m20Left), yOf(gLineLeft));
    ctx.lineTo(xOf(b.m20Right), yOf(gLineRight));
    ctx.lineTo(xOf(b.m20Right), b.t);
    ctx.lineTo(xOf(b.m20Left), b.t);
    ctx.closePath();
    ctx.fillStyle = pal.mergerFill;
    ctx.fill();

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (const mTick of [-0.5, -1.0, -1.5, -2.0, -2.5]) {
      const x = xOf(mTick);
      ctx.beginPath();
      ctx.moveTo(x, b.t);
      ctx.lineTo(x, b.t + b.ph);
      ctx.stroke();
    }
    for (const gTick of [0.4, 0.5, 0.6, 0.7]) {
      const y = yOf(gTick);
      ctx.beginPath();
      ctx.moveTo(b.l, y);
      ctx.lineTo(b.l + b.pw, y);
      ctx.stroke();
    }

    // Lotz+08 Merger divider line
    ctx.strokeStyle = pal.mergerLine;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(xOf(b.m20Left), yOf(gLineLeft));
    ctx.lineTo(xOf(b.m20Right), yOf(gLineRight));
    ctx.stroke();

    // E/S0/Sa vs Sb-Irr divider: G = 0.14 * M20 + 0.80 (drawn below merger intersection at M20 = -1.678)
    const mInter = (0.33 - 0.80) / 0.28; // -1.6786
    const gInter = -0.14 * mInter + 0.33;
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(xOf(mInter), yOf(gInter));
    ctx.lineTo(xOf(b.m20Right), yOf(0.14 * b.m20Right + 0.80));
    ctx.stroke();
    ctx.setLineDash([]);

    // Locus annotations
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = pal.mergerLine;
    ctx.textAlign = 'left';
    ctx.fillText('MERGERS (Lotz+08)', b.l + 8, b.t + 15);

    ctx.fillStyle = pal.muted;
    ctx.textAlign = 'right';
    ctx.fillText('E / S0 / Sa', b.l + b.pw - 8, yOf(0.62));
    ctx.fillText('Sb - Irr Disks', b.l + b.pw - 8, yOf(0.39));

    // Population scatter cloud
    const pop = Array.isArray(m.population) ? m.population : [];
    for (const pt of pop) {
      if (!pt || !Number.isFinite(pt.m20) || !Number.isFinite(pt.gini)) continue;
      const px = xOf(pt.m20);
      const py = yOf(pt.gini);
      ctx.beginPath();
      ctx.arc(px, py, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = pt.is_merger ? pal.mDot : pt.is_quiescent ? pal.qDot : pal.sfDot;
      ctx.fill();
    }

    // Hovered population highlight
    if (
      this.hoveredGiniPt &&
      Number.isFinite(this.hoveredGiniPt.m20) &&
      Number.isFinite(this.hoveredGiniPt.gini)
    ) {
      const hx = xOf(this.hoveredGiniPt.m20);
      const hy = yOf(this.hoveredGiniPt.gini);
      ctx.beginPath();
      ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = pal.text;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Active galaxy 5-point star pin
    if (Number.isFinite(m.metrics?.m20) && Number.isFinite(m.metrics?.gini)) {
      const ax = xOf(m.metrics.m20);
      const ay = yOf(m.metrics.gini);
      drawFivePointStar(
        ctx,
        ax,
        ay,
        9.5,
        4.4,
        m.metrics.is_merger ? '#ef4444' : pal.starFill,
        pal.starStroke,
      );
    }
    ctx.restore();

    // Axes frame & ticks
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(b.l, b.t, b.pw, b.ph);

    ctx.fillStyle = pal.muted;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    for (const mTick of [-0.5, -1.0, -1.5, -2.0, -2.5]) {
      ctx.fillText(mTick.toFixed(1), xOf(mTick), b.t + b.ph + 13);
    }
    ctx.fillStyle = pal.text;
    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    drawMathText(ctx, 'M20 (Brightest 20% Flux Moment)', b.l + b.pw / 2, h - 5, { align: 'center' });

    ctx.textAlign = 'right';
    ctx.fillStyle = pal.muted;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const gTick of [0.4, 0.5, 0.6, 0.7]) {
      ctx.fillText(gTick.toFixed(1), b.l - 5, yOf(gTick) + 3);
    }
    ctx.save();
    ctx.translate(13, b.t + b.ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = pal.text;
    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    drawMathText(ctx, 'Gini Coefficient (G)', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();
  }

  private uvjPlotBox(w: number, h: number) {
    return {
      l: 48,
      r: 14,
      t: 14,
      b: 32,
      pw: Math.max(10, w - 62),
      ph: Math.max(10, h - 46),
      // UVJ bounds
      vjMin: 0.0,
      vjMax: 2.2,
      uvMin: 0.25,
      uvMax: 2.45,
      // CMD bounds (M_r bright on right: -17.5 -> -23.8)
      mrLeft: -17.5,
      mrRight: -23.8,
      grMin: 0.15,
      grMax: 1.02,
    };
  }

  private drawUvjOrCmd(): void {
    const prep = this.prepCanvas(this.uvjCanvasEl);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.palette();
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const m = this.morphData;
    if (!m) return;

    const b = this.uvjPlotBox(w, h);

    if (this.photMode === 'uvj') {
      const xOf = (vj: number) => b.l + ((vj - b.vjMin) / (b.vjMax - b.vjMin)) * b.pw;
      const yOf = (uv: number) => b.t + (1 - (uv - b.uvMin) / (b.uvMax - b.uvMin)) * b.ph;

      ctx.save();
      ctx.beginPath();
      ctx.rect(b.l, b.t, b.pw, b.ph);
      ctx.clip();

      // Exact Williams+09 Quiescent Wedge:
      // U-V > 1.3, V-J < 1.6, U-V > 0.88*(V-J) + 0.69
      // Horizontal floor meets diagonal at V-J = (1.3 - 0.69) / 0.88 = 0.6932;
      // Diagonal meets V-J = 1.6 at U-V = 0.88 * 1.6 + 0.69 = 2.098
      const vjKnee = (1.3 - 0.69) / 0.88;
      const uvRight = 0.88 * 1.6 + 0.69;
      ctx.beginPath();
      ctx.moveTo(xOf(b.vjMin), yOf(1.3));
      ctx.lineTo(xOf(vjKnee), yOf(1.3));
      ctx.lineTo(xOf(1.6), yOf(uvRight));
      ctx.lineTo(xOf(1.6), yOf(b.uvMax));
      ctx.lineTo(xOf(b.vjMin), yOf(b.uvMax));
      ctx.closePath();
      ctx.fillStyle = pal.quiescentFill;
      ctx.fill();

      // Grid
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      for (const xt of [0.5, 1.0, 1.5, 2.0]) {
        const x = xOf(xt);
        ctx.beginPath();
        ctx.moveTo(x, b.t);
        ctx.lineTo(x, b.t + b.ph);
        ctx.stroke();
      }
      for (const yt of [0.5, 1.0, 1.5, 2.0]) {
        const y = yOf(yt);
        ctx.beginPath();
        ctx.moveTo(b.l, y);
        ctx.lineTo(b.l + b.pw, y);
        ctx.stroke();
      }

      // Williams+09 Wedge Border
      ctx.strokeStyle = pal.quiescentLine;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(xOf(b.vjMin), yOf(1.3));
      ctx.lineTo(xOf(vjKnee), yOf(1.3));
      ctx.lineTo(xOf(1.6), yOf(uvRight));
      ctx.lineTo(xOf(1.6), yOf(b.uvMax));
      ctx.stroke();

      // Labels
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillStyle = pal.quiescentLine;
      ctx.textAlign = 'left';
      ctx.fillText('QUIESCENT (Williams+09)', b.l + 8, b.t + 16);

      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.fillText('STAR-FORMING', b.l + b.pw - 8, yOf(0.45));

      // Calzetti A_V = 1 mag dust reddening vector
      const dvx0 = xOf(1.52);
      const dvy0 = yOf(0.86);
      const dvx1 = xOf(1.52 + 0.42);
      const dvy1 = yOf(0.86 + 0.48);
      ctx.strokeStyle = pal.muted;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(dvx0, dvy0);
      ctx.lineTo(dvx1, dvy1);
      ctx.stroke();
      ctx.font = '9.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      drawMathText(ctx, 'Av=1', dvx0 + 4, dvy0 + 11, { align: 'left' });

      // Population cloud
      const pop = Array.isArray(m.population) ? m.population : [];
      for (const pt of pop) {
        if (!pt || !Number.isFinite(pt.v_minus_j) || !Number.isFinite(pt.u_minus_v)) continue;
        ctx.beginPath();
        ctx.arc(xOf(pt.v_minus_j), yOf(pt.u_minus_v), 2.5, 0, Math.PI * 2);
        ctx.fillStyle = pt.is_quiescent ? pal.qDot : pal.sfDot;
        ctx.fill();
      }

      if (
        this.hoveredUvjPt &&
        Number.isFinite(this.hoveredUvjPt.v_minus_j) &&
        Number.isFinite(this.hoveredUvjPt.u_minus_v)
      ) {
        ctx.beginPath();
        ctx.arc(
          xOf(this.hoveredUvjPt.v_minus_j),
          yOf(this.hoveredUvjPt.u_minus_v),
          5.5,
          0,
          Math.PI * 2,
        );
        ctx.strokeStyle = pal.text;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // Active galaxy star
      if (Number.isFinite(m.photometry?.v_minus_j) && Number.isFinite(m.photometry?.u_minus_v)) {
        drawFivePointStar(
          ctx,
          xOf(m.photometry.v_minus_j),
          yOf(m.photometry.u_minus_v),
          9.5,
          4.4,
          m.photometry.is_quiescent_uvj ? '#f59e0b' : '#38bdf8',
          pal.starStroke,
        );
      }
      ctx.restore();

      ctx.strokeStyle = pal.axis;
      ctx.lineWidth = 1;
      ctx.strokeRect(b.l, b.t, b.pw, b.ph);

      ctx.fillStyle = pal.muted;
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      for (const xt of [0.0, 0.5, 1.0, 1.5, 2.0]) {
        ctx.fillText(xt.toFixed(1), xOf(xt), b.t + b.ph + 13);
      }
      ctx.fillStyle = pal.text;
      ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      drawMathText(ctx, 'Rest-Frame (V − J) [mag]', b.l + b.pw / 2, h - 5, { align: 'center' });

      ctx.textAlign = 'right';
      ctx.fillStyle = pal.muted;
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (const yt of [0.5, 1.0, 1.5, 2.0]) {
        ctx.fillText(yt.toFixed(1), b.l - 5, yOf(yt) + 3);
      }
      ctx.save();
      ctx.translate(13, b.t + b.ph / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = pal.text;
      ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      drawMathText(ctx, 'Rest-Frame (U − V) [mag]', 0, 0, { align: 'center', baseline: 'middle' });
      ctx.restore();
    } else {
      // SDSS g - r vs M_r Color-Magnitude Diagram
      const xOf = (mr: number) => b.l + ((mr - b.mrLeft) / (b.mrRight - b.mrLeft)) * b.pw;
      const yOf = (gr: number) => b.t + (1 - (gr - b.grMin) / (b.grMax - b.grMin)) * b.ph;

      ctx.save();
      ctx.beginPath();
      ctx.rect(b.l, b.t, b.pw, b.ph);
      ctx.clip();

      // Green Valley band around g-r = 0.62 - 0.025*(M_r + 20)
      const gvTopLeft = 0.67 - 0.025 * (b.mrLeft + 20);
      const gvTopRight = 0.67 - 0.025 * (b.mrRight + 20);
      const gvBotLeft = 0.57 - 0.025 * (b.mrLeft + 20);
      const gvBotRight = 0.57 - 0.025 * (b.mrRight + 20);
      ctx.beginPath();
      ctx.moveTo(xOf(b.mrLeft), yOf(gvTopLeft));
      ctx.lineTo(xOf(b.mrRight), yOf(gvTopRight));
      ctx.lineTo(xOf(b.mrRight), yOf(gvBotRight));
      ctx.lineTo(xOf(b.mrLeft), yOf(gvBotLeft));
      ctx.closePath();
      ctx.fillStyle = pal.isLight ? 'rgba(16, 185, 129, 0.11)' : 'rgba(52, 211, 153, 0.12)';
      ctx.fill();

      // Grid
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      for (const xt of [-18, -19, -20, -21, -22, -23]) {
        const x = xOf(xt);
        ctx.beginPath();
        ctx.moveTo(x, b.t);
        ctx.lineTo(x, b.t + b.ph);
        ctx.stroke();
      }
      for (const yt of [0.2, 0.4, 0.6, 0.8, 1.0]) {
        const y = yOf(yt);
        ctx.beginPath();
        ctx.moveTo(b.l, y);
        ctx.lineTo(b.l + b.pw, y);
        ctx.stroke();
      }

      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillStyle = pal.qDot;
      ctx.textAlign = 'right';
      ctx.fillText('RED SEQUENCE', b.l + b.pw - 8, b.t + 16);
      ctx.fillStyle = pal.isLight ? '#047857' : '#34d399';
      ctx.textAlign = 'left';
      ctx.fillText('GREEN VALLEY', b.l + 8, yOf(0.58));
      ctx.fillStyle = pal.sfDot;
      ctx.fillText('BLUE CLOUD', b.l + 8, yOf(0.24));

      const pop = Array.isArray(m.population) ? m.population : [];
      for (const pt of pop) {
        if (!pt || !Number.isFinite(pt.m_r_abs) || !Number.isFinite(pt.g_minus_r)) continue;
        ctx.beginPath();
        ctx.arc(xOf(pt.m_r_abs), yOf(pt.g_minus_r), 2.5, 0, Math.PI * 2);
        ctx.fillStyle = pt.is_quiescent ? pal.qDot : pal.sfDot;
        ctx.fill();
      }

      if (
        this.hoveredUvjPt &&
        Number.isFinite(this.hoveredUvjPt.m_r_abs) &&
        Number.isFinite(this.hoveredUvjPt.g_minus_r)
      ) {
        ctx.beginPath();
        ctx.arc(
          xOf(this.hoveredUvjPt.m_r_abs),
          yOf(this.hoveredUvjPt.g_minus_r),
          5.5,
          0,
          Math.PI * 2,
        );
        ctx.strokeStyle = pal.text;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      if (Number.isFinite(m.photometry?.m_r_abs) && Number.isFinite(m.photometry?.g_minus_r)) {
        drawFivePointStar(
          ctx,
          xOf(m.photometry.m_r_abs),
          yOf(m.photometry.g_minus_r),
          9.5,
          4.4,
          m.photometry.is_quiescent_uvj ? '#f59e0b' : '#38bdf8',
          pal.starStroke,
        );
      }
      ctx.restore();

      ctx.strokeStyle = pal.axis;
      ctx.lineWidth = 1;
      ctx.strokeRect(b.l, b.t, b.pw, b.ph);

      ctx.fillStyle = pal.muted;
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      for (const xt of [-18, -19, -20, -21, -22, -23]) {
        ctx.fillText(String(xt), xOf(xt), b.t + b.ph + 13);
      }
      ctx.fillStyle = pal.text;
      ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      drawMathText(ctx, 'Absolute Magnitude M_r [mag]', b.l + b.pw / 2, h - 5, { align: 'center' });

      ctx.textAlign = 'right';
      ctx.fillStyle = pal.muted;
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (const yt of [0.2, 0.4, 0.6, 0.8, 1.0]) {
        ctx.fillText(yt.toFixed(1), b.l - 5, yOf(yt) + 3);
      }
      ctx.save();
      ctx.translate(13, b.t + b.ph / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = pal.text;
      ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      drawMathText(ctx, 'SDSS Color (g − r) [mag]', 0, 0, { align: 'center', baseline: 'middle' });
      ctx.restore();
    }
    if (m.photometry?.star_ages_note) {
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillStyle = pal.text;
      ctx.textAlign = 'left';
      ctx.fillText(m.photometry.star_ages_note, b.l + 8, b.t + b.ph - 8, b.pw - 16);
    }
  }

  private drawTWebSlice(): void {
    const prep = this.prepCanvas(this.twebCanvasEl);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.palette();
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const e = this.envData;
    if (
      !e ||
      !isSafeDim(e.grid_n, MAX_TWEB_GRID) ||
      !Array.isArray(e.slice_classes) ||
      e.slice_classes.length !== e.grid_n * e.grid_n
    ) {
      return;
    }

    const side = Math.min(w, h);
    const ox = Math.floor((w - side) / 2);
    const oy = Math.floor((h - side) / 2);
    const n = e.grid_n;

    // Color lookup: 0=Void (obsidian/slate), 1=Sheet (teal), 2=Filament (violet), 3=Node (gold)
    const paletteRgb: [number, number, number][] = pal.isLight
      ? [
          [226, 232, 240], // Void
          [20, 184, 166], // Sheet
          [139, 92, 246], // Filament
          [245, 158, 11], // Node
        ]
      : [
          [17, 24, 39], // Void
          [15, 118, 110], // Sheet
          [124, 58, 237], // Filament
          [245, 158, 11], // Node
        ];

    const logArr = Array.isArray(e.slice_log_one_plus_delta) ? e.slice_log_one_plus_delta : [];
    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (octx) {
      const imgData = octx.createImageData(n, n);
      for (let iy = 0; iy < n; iy++) {
        for (let ix = 0; ix < n; ix++) {
          const srcIdx = (n - 1 - iy) * n + ix;
          const rawCode = e.slice_classes[srcIdx];
          const code = Number.isFinite(rawCode) ? Math.min(3, Math.max(0, Math.floor(rawCode))) : 0;
          const base = paletteRgb[code];
          const rawLogd = logArr[srcIdx];
          const logd = typeof rawLogd === 'number' && Number.isFinite(rawLogd) ? rawLogd : 0;
          // Subtle brightness shading by log10(1 + delta) for crisp cosmic-web relief
          const boost = Math.max(0.74, Math.min(1.24, 0.92 + logd * 0.28));
          const p = (iy * n + ix) * 4;
          imgData.data[p] = Math.min(255, Math.max(0, Math.round(base[0] * boost)));
          imgData.data[p + 1] = Math.min(255, Math.max(0, Math.round(base[1] * boost)));
          imgData.data[p + 2] = Math.min(255, Math.max(0, Math.round(base[2] * boost)));
          imgData.data[p + 3] = 255;
        }
      }
      octx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, ox, oy, side, side);
    }

    // Active halo crosshair & ring
    if (
      Array.isArray(e.halo_slice_xy) &&
      Number.isFinite(e.halo_slice_xy[0]) &&
      Number.isFinite(e.halo_slice_xy[1])
    ) {
      const hx = ox + ((e.halo_slice_xy[0] + 0.5) / n) * side;
      const hy = oy + ((n - 1 - e.halo_slice_xy[1] + 0.5) / n) * side;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(hx, hy, 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(hx - 11, hy);
      ctx.lineTo(hx - 4, hy);
      ctx.moveTo(hx + 4, hy);
      ctx.lineTo(hx + 11, hy);
      ctx.moveTo(hx, hy - 11);
      ctx.lineTo(hx, hy - 4);
      ctx.moveTo(hx, hy + 4);
      ctx.lineTo(hx, hy + 11);
      ctx.stroke();
    }

    // Box scale label
    ctx.fillStyle = 'rgba(11, 14, 20, 0.72)';
    ctx.fillRect(ox + 6, oy + 6, 128, 17);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`T-Web z=0, ${safeFixed(e.box_size_mpc, 1)} Mpc`, ox + 11, oy + 18);
  }

  private handleGiniHover(ev: MouseEvent): void {
    const m = this.morphData;
    if (!m || !Array.isArray(m.population) || !this.giniCanvasEl) return;
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    const rect = this.giniCanvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const b = this.giniPlotBox(rect.width, rect.height);
    const xOf = (m20: number) => b.l + ((m20 - b.m20Left) / (b.m20Right - b.m20Left)) * b.pw;
    const yOf = (g: number) => b.t + (1 - (g - b.gMin) / (b.gMax - b.gMin)) * b.ph;

    let best: PopulationGalaxyPoint | null = null;
    let bestD2 = 144;
    for (const pt of m.population) {
      if (!pt || !Number.isFinite(pt.m20) || !Number.isFinite(pt.gini)) continue;
      const dx = xOf(pt.m20) - mx;
      const dy = yOf(pt.gini) - my;
      const d2 = dx * dx + dy * dy;
      if (Number.isFinite(d2) && d2 < bestD2) {
        bestD2 = d2;
        best = pt;
      }
    }
    if (best !== this.hoveredGiniPt) {
      this.hoveredGiniPt = best;
      this.syncGiniReadout();
      this.drawGiniM20();
    }
  }

  private handleUvjHover(ev: MouseEvent): void {
    const m = this.morphData;
    if (!m || !Array.isArray(m.population) || !this.uvjCanvasEl) return;
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    const rect = this.uvjCanvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const b = this.uvjPlotBox(rect.width, rect.height);

    const xOf =
      this.photMode === 'uvj'
        ? (p: PopulationGalaxyPoint) => b.l + ((p.v_minus_j - b.vjMin) / (b.vjMax - b.vjMin)) * b.pw
        : (p: PopulationGalaxyPoint) => b.l + ((p.m_r_abs - b.mrLeft) / (b.mrRight - b.mrLeft)) * b.pw;
    const yOf =
      this.photMode === 'uvj'
        ? (p: PopulationGalaxyPoint) =>
            b.t + (1 - (p.u_minus_v - b.uvMin) / (b.uvMax - b.uvMin)) * b.ph
        : (p: PopulationGalaxyPoint) =>
            b.t + (1 - (p.g_minus_r - b.grMin) / (b.grMax - b.grMin)) * b.ph;

    let best: PopulationGalaxyPoint | null = null;
    let bestD2 = 144;
    for (const pt of m.population) {
      if (!pt) continue;
      if (this.photMode === 'uvj') {
        if (!Number.isFinite(pt.v_minus_j) || !Number.isFinite(pt.u_minus_v)) continue;
      } else if (!Number.isFinite(pt.m_r_abs) || !Number.isFinite(pt.g_minus_r)) {
        continue;
      }
      const dx = xOf(pt) - mx;
      const dy = yOf(pt) - my;
      const d2 = dx * dx + dy * dy;
      if (Number.isFinite(d2) && d2 < bestD2) {
        bestD2 = d2;
        best = pt;
      }
    }
    if (best !== this.hoveredUvjPt) {
      this.hoveredUvjPt = best;
      this.syncUvjReadout();
      this.drawUvjOrCmd();
    }
  }

  private exportCsv(): void {
    const m = this.morphData;
    const e = this.envData;
    if (!m || this.destroyed) return;
    const csv = buildMorphEnvCsv(m, e);
    const presetSlug =
      String(this.preset)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'preset';
    const filename = sanitizeExportFilename(`halosight_morph_env_${presetSlug}.csv`);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    triggerBlobDownload(blob, filename);
    uisfx.play('select');
    this.opts.onNotify?.('Exported morphology & cosmic web CSV', filename);
  }

  private exportPng(): void {
    if (this.destroyed || typeof document === 'undefined') return;
    const out = document.createElement('canvas');
    const scale = 2;
    const W = 1280;
    const H = 800;
    out.width = W * scale;
    out.height = H * scale;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const pal = this.palette();
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = pal.text;
    ctx.font = '600 15px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(
      `HaloSight — Optical Morphology, UVJ & Cosmic Web (${String(this.morphData?.source_label ?? this.preset)})`,
      18,
      26,
    );

    const drawTile = (src: HTMLCanvasElement, x: number, y: number, tw: number, th: number) => {
      if (src && src.width > 0 && src.height > 0) {
        const ratio = Math.min(tw / src.width, th / src.height);
        const dw = src.width * ratio;
        const dh = src.height * ratio;
        ctx.drawImage(src, x + (tw - dw) * 0.5, y + (th - dh) * 0.5, dw, dh);
      }
    };
    drawTile(this.cutoutCanvasEl, 18, 42, 300, 340);
    drawTile(this.sersicCanvasEl, 328, 42, 300, 340);
    drawTile(this.giniCanvasEl, 646, 42, 616, 340);
    drawTile(this.uvjCanvasEl, 18, 404, 610, 376);
    drawTile(this.twebCanvasEl, 646, 404, 616, 376);

    const presetSlug =
      String(this.preset)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'preset';
    const filename = sanitizeExportFilename(`halosight_morph_env_${presetSlug}.png`);
    const dataUrl = typeof out.toDataURL === 'function' ? out.toDataURL('image/png') : '';
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    try {
      if (document.body) {
        document.body.appendChild(a);
        a.click();
      } else {
        a.click();
      }
    } finally {
      a.remove();
    }
    uisfx.play('select');
    this.opts.onNotify?.('Saved 2x2 Morphology & Cosmic Web PNG', filename);
  }

  destroy(): void {
    this.destroyed = true;
    this.close({ silent: true });
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = null;
    for (const fn of this._eventCleanups) fn();
    this._eventCleanups = [];
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.ro?.disconnect();
    this.ro = null;
    this._roTargetEl = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
