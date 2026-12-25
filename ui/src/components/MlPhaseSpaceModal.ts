import '../styles/ml-phase-space-modal.css';
import { API_BASE } from '../api/client';
import { readApiErrorMessage } from '../api/coreClient';
import { setLabRefusal } from '../lib/labRefusal';
import { selectionStore } from '../state/selection';
import { store } from '../state/store';
import type { CosmicObject } from '../types';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { triggerBlobDownload } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
export type MlAlgorithmId = 'k_means' | 'gmm' | 'dbscan';
export type MlEmbeddingView = 'pca' | 'manifold' | 'nh_t';
export type MlScalingMode = 'z_score' | 'robust_iqr';
export type MlDatasetPresetId =
  | 'cgm_multiphase'
  | 'active_snapshot'
  | 'ism_turbulent'
  | 'icm_cool_core';
export type MlDiagTabId = 'selection' | 'pca_biplot' | 'anomaly_pdf';

interface KSweepPoint {
  k: number;
  inertia: number;
  silhouette: number;
  calinski_harabasz: number;
  bic: number;
  aic: number;
}

interface PcaFeatureLoading {
  key: string;
  label: string;
  latex: string;
  unit: string;
  pc1: number;
  pc2: number;
  pc3: number;
}

interface PcaResult {
  eigenvalues: number[];
  explained_variance_ratio: number[];
  cumulative_variance_ratio: number[];
  loadings: PcaFeatureLoading[];
  scores_pc1: number[];
  scores_pc2: number[];
  scores_pc3: number[];
}

interface ClusterAstrophysicsSummary {
  cluster_id: number;
  phase_label: string;
  is_noise: boolean;
  count: number;
  cell_fraction: number;
  mass_fraction: number;
  median_log10_nh: number;
  median_log10_t: number;
  median_z_zsun: number;
  median_r_frac: number;
  median_vr_kms: number;
  median_vrot_kms: number;
  median_log10_pth: number;
  median_log10_tcool_tff: number;
  median_log10_b: number;
  mean_responsibility: number;
  centroid_pca: [number, number];
  centroid_manifold: [number, number];
  centroid_nh_t: [number, number];
  phase_box_nh_t: [number, number, number, number];
  hull_pca: Array<[number, number]>;
  hull_manifold: Array<[number, number]>;
  hull_nh_t: Array<[number, number]>;
}

interface MlEmbeddedPoint {
  idx: number;
  cell_index: number;
  cluster_id: number;
  responsibility: number;
  pc1: number;
  pc2: number;
  pc3: number;
  manifold_x: number;
  manifold_y: number;
  log10_nh: number;
  log10_t: number;
  z_zsun: number;
  r_frac: number;
  vr_kms: number;
  log10_pth: number;
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  isolation_score: number;
  bayesian_outlier_prob: number;
  sigma_deviation: number;
  is_flagged_anomaly: boolean;
  reason_tag: string;
}

interface RankedAnomalyRecord {
  rank: number;
  sample_idx: number;
  cell_index: number;
  cluster_id: number;
  bayesian_outlier_prob: number;
  isolation_score: number;
  combined_score: number;
  sigma_deviation: number;
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  r_kpc: number;
  log10_nh: number;
  log10_t: number;
  z_zsun: number;
  vr_kms: number;
  log10_pth: number;
  pc1: number;
  pc2: number;
  manifold_x: number;
  manifold_y: number;
  reason_tag: string;
  injected_outlier: boolean;
}

interface MlClusterResult {
  source_label: string;
  algorithm: MlAlgorithmId;
  scaling: MlScalingMode;
  n_samples: number;
  n_features: number;
  feature_keys: string[];
  feature_labels: string[];
  chosen_k: number;
  optimal_k_silhouette: number;
  optimal_k_bic: number;
  silhouette_score: number;
  calinski_harabasz: number;
  inertia: number;
  gmm_bic: number;
  gmm_aic: number;
  dbscan_eps: number;
  dbscan_min_pts: number;
  dbscan_noise_count: number;
  dbscan_k_distances: number[];
  dbscan_elbow_index: number;
  k_sweep: KSweepPoint[];
  pca: PcaResult;
  clusters: ClusterAstrophysicsSummary[];
  points: MlEmbeddedPoint[];
  top_anomalies: RankedAnomalyRecord[];
  flagged_anomaly_count: number;
  outlier_prior: number;
  outlier_sigma: number;
  rvir_kpc: number;
  elapsed_ms: number;
}

interface MlAnomalyResult {
  source_label: string;
  n_samples: number;
  outlier_prior: number;
  outlier_sigma: number;
  n_trees: number;
  flagged_count: number;
  flagged_fraction: number;
  mean_isolation_score: number;
  max_outlier_prob: number;
  score_hist_edges: number[];
  score_hist_counts: number[];
  prob_hist_counts: number[];
  top_anomalies: RankedAnomalyRecord[];
  per_point_outlier_prob: number[];
  per_point_isolation_score: number[];
  per_point_sigma: number[];
  elapsed_ms: number;
}

export interface MlPhaseSpaceModalOptions {
  getActiveObject?: () => CosmicObject;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


// Okabe-Ito inspired high-contrast colorblind-safe cluster palette
const CLUSTER_PALETTE_DARK: readonly string[] = [
  '#38bdf8', // Sky cyan
  '#f59e0b', // Amber gold
  '#34d399', // Emerald
  '#a78bfa', // Violet
  '#fb7185', // Rose
  '#fb923c', // Orange
  '#22d3ee', // Turquoise
  '#e879f9', // Orchid
];

const CLUSTER_PALETTE_LIGHT: readonly string[] = [
  '#0284c7', // Deep sky
  '#b45309', // Deep amber
  '#047857', // Deep emerald
  '#6d28d9', // Deep violet
  '#be123c', // Deep crimson
  '#c2410c', // Deep orange
  '#0e7490', // Deep teal
  '#a21caf', // Deep magenta
];

const VALID_ML_ALGORITHMS: ReadonlySet<string> = new Set<MlAlgorithmId>(['k_means', 'gmm', 'dbscan']);
const VALID_ML_EMBEDDINGS: ReadonlySet<string> = new Set<MlEmbeddingView>(['pca', 'manifold', 'nh_t']);
const VALID_ML_SCALINGS: ReadonlySet<string> = new Set<MlScalingMode>(['z_score', 'robust_iqr']);
const VALID_ML_PRESETS: ReadonlySet<string> = new Set<MlDatasetPresetId>([
  'cgm_multiphase',
  'active_snapshot',
  'ism_turbulent',
  'icm_cool_core',
]);
const VALID_ML_DIAG_TABS: ReadonlySet<string> = new Set<MlDiagTabId>([
  'selection',
  'pca_biplot',
  'anomaly_pdf',
]);

function clusterColor(clusterId: number, isLight: boolean): string {
  if (!Number.isFinite(clusterId) || clusterId < 0) return isLight ? '#64748b' : '#94a3b8';
  const pal = isLight ? CLUSTER_PALETTE_LIGHT : CLUSTER_PALETTE_DARK;
  return pal[Math.abs(Math.trunc(clusterId)) % pal.length];
}

function hexToRgba(hex: string, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
  const clean = typeof hex === 'string' ? hex.replace('#', '') : '';
  if (!/^[0-9a-f]{6}$/i.test(clean)) return `rgba(56,189,248,${safeAlpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${safeAlpha})`;
}

function formatClusterTag(clusterId: number, isNoise = false): string {
  if (isNoise) return 'Noise';
  if (!Number.isFinite(clusterId)) return 'C?';
  if (clusterId < 0) return 'Noise';
  return `C${Math.trunc(clusterId) + 1}`;
}

interface CapturedTbodyFocus {
  kind: 'btn' | 'row';
  val: string;
}

function captureTbodyFocus(
  tbody: HTMLElement,
  btnAttr: string,
  rowAttr: string,
): CapturedTbodyFocus | null {
  if (typeof document === 'undefined') return null;
  const activeEl = document.activeElement as HTMLElement | null;
  if (!activeEl || !tbody.contains(activeEl)) return null;
  const btn = activeEl.closest?.<HTMLElement>(`[${btnAttr}]`);
  if (btn && tbody.contains(btn)) {
    const val = btn.getAttribute(btnAttr);
    if (val !== null) return { kind: 'btn', val };
  }
  const row = activeEl.closest?.<HTMLElement>(`[${rowAttr}]`);
  if (row && tbody.contains(row)) {
    const val = row.getAttribute(rowAttr);
    if (val !== null) return { kind: 'row', val };
  }
  return null;
}

function restoreTbodyFocus(
  tbody: HTMLElement,
  captured: CapturedTbodyFocus | null,
  btnAttr: string,
  rowAttr: string,
): void {
  if (!captured) return;
  const attr = captured.kind === 'btn' ? btnAttr : rowAttr;
  const target = Array.from(tbody.querySelectorAll<HTMLElement>(`[${attr}]`)).find(
    (el) => el.getAttribute(attr) === captured.val,
  );
  target?.focus({ preventScroll: true });
}

function bindSelectableGridRows(
  tbody: HTMLElement,
  rowAttr: string,
  onToggle: (id: number) => void,
): void {
  const rows = Array.from(tbody.querySelectorAll<HTMLTableRowElement>(`[${rowAttr}]`));
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const trigger = () => {
      const id = Number(row.getAttribute(rowAttr));
      if (!Number.isFinite(id)) return;
      uisfx.play('click');
      onToggle(id);
    };
    row.addEventListener('click', (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('button')) return;
      trigger();
    });
    row.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('button')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        trigger();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = rows[e.key === 'ArrowDown' ? i + 1 : i - 1];
        next?.focus({ preventScroll: true });
      }
    });
  }
}

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
}

function isLightTheme(): boolean {
  return document.documentElement.getAttribute('data-theme') === 'light';
}

function shortCanvasFeatureLabel(key: string): string {
  switch (key) {
    case 'log10_nh':
      return 'log n_H';
    case 'log10_t':
      return 'log T';
    case 'z_zsun':
      return 'Z/Z_⊙';
    case 'r_frac':
      return 'r/R_200';
    case 'vr_kms':
      return 'v_r';
    case 'vrot_kms':
      return 'v_rot';
    case 'log10_pth':
      return 'log P_th';
    case 'log10_tcool_tff':
      return 't_cool/t_ff';
    case 'log10_b':
      return 'log |B|';
    default:
      return key;
  }
}

function fmtNum(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return 'N/A';
  return v.toFixed(digits);
}

function fmtSigned(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return 'N/A';
  return `${v >= 0 ? '+' : '\u2212'}${Math.abs(v).toFixed(digits)}`;
}

function fmtPct(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return 'N/A';
  return `${(v * 100).toFixed(digits)}%`;
}

export class MlPhaseSpaceModal {
  private _focusTrap: ModalFocusTrap | null = null;
  private _roTargets: Element[] = [];
  private unbindBackdropClick: (() => void) | null = null;
  private rafId: number | null = null;
  readonly el: HTMLElement;
  private openState = false;
  private algorithm: MlAlgorithmId = 'k_means';
  private embeddingView: MlEmbeddingView = 'pca';
  private scaling: MlScalingMode = 'z_score';
  private preset: MlDatasetPresetId = 'cgm_multiphase';
  private diagTab: MlDiagTabId = 'selection';
  private kChoice: number | 'auto' = 'auto';
  private outlierPrior = 0.05;
  private showBiplotArrows = true;
  private selectedClusterId: number | null = null;
  private highlighted3dClusterId: number | null = null;
  private selectedAnomalyIdx: number | null = null;
  private hoveredPointIdx: number | null = null;

  private result: MlClusterResult | null = null;
  private anomalyResult: MlAnomalyResult | null = null;
  private loading = false;
  private errorMsg: string | null = null;
  private abortCtrl: AbortController | null = null;
  private anomAbortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private anomReqSeq = 0;
  private anomDebounceTimer: number | null = null;
  private needsClusterRefresh = false;
  private needsAnomRefresh = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  private scatterCanvas!: HTMLCanvasElement;
  private diagCanvas!: HTMLCanvasElement;
  private hoverBarEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private clusterTbodyEl!: HTMLElement;
  private anomalyTbodyEl!: HTMLElement;
  private statusTextEl!: HTMLElement;
  private priorReadoutEl!: HTMLElement;
  private kSelectEl!: HTMLSelectElement;
  private presetSelectEl!: HTMLSelectElement;
  private scalingSelectEl!: HTMLSelectElement;
  private priorSliderEl!: HTMLInputElement;
  private clear3dBtnEl!: HTMLButtonElement;
  private biplotToggleEl!: HTMLInputElement;

  // Last scatter viewport transform for hit testing
  private scatterBounds = {
    xMin: -3,
    xMax: 3,
    yMin: -3,
    yMax: 3,
    padL: 52,
    padR: 18,
    padT: 24,
    padB: 40,
    plotW: 300,
    plotH: 240,
  };

  constructor(private opts: MlPhaseSpaceModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.className = 'modal-backdrop mlps-backdrop';
    this.el.setAttribute('data-modal-id', 'ml-phase-space');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openState && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.scheduleRedraw();
      }
    });
  }

  private cancelScheduledRedraw(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  private scheduleRedraw(): void {
    this.cancelScheduledRedraw();
    if (typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        if (this.openState) this.redrawAll();
      });
    } else {
      this.redrawAll();
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialPreset?: MlDatasetPresetId): void {
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver) {
      for (const target of this._roTargets) {
        this.resizeObserver.observe(target);
      }
    }
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    const validPreset = initialPreset && VALID_ML_PRESETS.has(initialPreset) ? initialPreset : undefined;
    const presetChanged = Boolean(validPreset && validPreset !== this.preset);
    if (validPreset) {
      this.preset = validPreset;
      if (this.presetSelectEl) this.presetSelectEl.value = validPreset;
    }
    this.openState = true;
    uisfx.play('popover-open');
    if (presetChanged || this.needsClusterRefresh || !this.result) {
      this.needsClusterRefresh = false;
      this.needsAnomRefresh = false;
      void this.runClusterAnalysis();
    } else if (this.needsAnomRefresh) {
      this.needsAnomRefresh = false;
      this.scheduleRedraw();
      void this.refreshAnomaliesOnly();
    } else {
      this.scheduleRedraw();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.el.setAttribute('aria-hidden', 'true');
    this.el.classList.remove('open');
    this.cancelScheduledRedraw();
    this.resizeObserver?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.cancelPendingRequests(true);
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this.openState = false;
    this.cancelScheduledRedraw();
    this.cancelPendingRequests(true);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadClusterPending = this.abortCtrl !== null;
    const hadAnomPending = this.anomDebounceTimer !== null || this.anomAbortCtrl !== null;
    if (this.anomDebounceTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.anomDebounceTimer);
      } else {
        clearTimeout(this.anomDebounceTimer);
      }
      this.anomDebounceTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.anomAbortCtrl?.abort();
    this.anomAbortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.anomReqSeq += 1;
    if (hadClusterPending) {
      this.loading = false;
      if (markDirty) this.needsClusterRefresh = true;
    }
    if (hadAnomPending && markDirty) {
      this.needsAnomRefresh = true;
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="mlps-card" role="dialog" aria-modal="true" aria-labelledby="mlps-modal-title" tabindex="-1">
        <div class="mlps-header">
          <div class="mlps-title-wrap">
            <span class="mlps-title-icon">${iconSvg('scatter', 16)}</span>
            <div>
              <h2 id="mlps-modal-title" class="mlps-title">ML Phase-Space &amp; Bayesian Anomaly</h2>
              <p class="mlps-subtitle">${formatMathHtml('Unsupervised phase clustering ($k$-Means++, GMM EM, DBSCAN), Exact Jacobi PCA & Diffusion Manifold, Hogg+10 Bayesian Outliers')}</p>
            </div>
          </div>
          <div class="mlps-header-actions">
            <label class="mlps-inline-label">
              <span>Dataset</span>
              <select class="mlps-select" data-slot="preset-select" aria-label="Dataset preset">
                <option value="cgm_multiphase">CGM Multiphase Benchmark</option>
                <option value="active_snapshot">Active Snapshot / Object</option>
                <option value="ism_turbulent">Turbulent Multiphase ISM</option>
                <option value="icm_cool_core">Cluster Cool-Core ICM</option>
              </select>
            </label>
            <button type="button" class="mlps-btn mlps-btn-primary" data-action="run-analysis">
              ${iconSvg('refresh', 13)}
              <span>Run ML</span>
            </button>
            <button type="button" class="mlps-btn" data-action="export-csv" data-tooltip="Download cluster assignments &amp; anomaly scores (CSV)">
              ${iconSvg('download', 13)}
              <span>CSV</span>
            </button>
            <button type="button" class="mlps-btn" data-action="export-latex" data-tooltip="Download ApJ deluxetable* LaTeX summary">
              ${iconSvg('file', 13)}
              <span>ApJ LaTeX</span>
            </button>
            <button type="button" class="mlps-close-btn" data-action="close" aria-label="Close ML Phase-Space">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="mlps-control-bar">
          <div class="mlps-ctrl-group" role="group" aria-label="Clustering algorithm">
            <span class="mlps-ctrl-label">Algorithm</span>
            <div class="mlps-seg-group">
              <button type="button" class="mlps-seg active" data-algo="k_means" aria-pressed="true">k-Means++</button>
              <button type="button" class="mlps-seg" data-algo="gmm" aria-pressed="false">GMM (BIC)</button>
              <button type="button" class="mlps-seg" data-algo="dbscan" aria-pressed="false">DBSCAN</button>
            </div>
          </div>

          <div class="mlps-ctrl-group" role="group" aria-label="Embedding projection">
            <span class="mlps-ctrl-label">Embedding</span>
            <div class="mlps-seg-group">
              <button type="button" class="mlps-seg active" data-embed="pca" aria-pressed="true">PCA Biplot</button>
              <button type="button" class="mlps-seg" data-embed="manifold" aria-pressed="false">Manifold</button>
              <button type="button" class="mlps-seg" data-embed="nh_t" aria-pressed="false">${formatMathHtml('$n_{\\rm H}\\text{--}T$')}</button>
            </div>
          </div>

          <label class="mlps-ctrl-group">
            <span class="mlps-ctrl-label">${formatMathHtml('$k$')}</span>
            <select class="mlps-select mlps-select-compact" data-slot="k-select" aria-label="Cluster count k">
              <option value="auto" selected>Auto</option>
              <option value="2">2</option>
              <option value="3">3</option>
              <option value="4">4</option>
              <option value="5">5</option>
              <option value="6">6</option>
              <option value="7">7</option>
              <option value="8">8</option>
            </select>
          </label>

          <label class="mlps-ctrl-group">
            <span class="mlps-ctrl-label">Scale</span>
            <select class="mlps-select mlps-select-compact" data-slot="scaling-select" aria-label="Feature scaling">
              <option value="z_score">Z-Score</option>
              <option value="robust_iqr">Robust IQR</option>
            </select>
          </label>

          <label class="mlps-ctrl-group mlps-prior-group">
            <span class="mlps-ctrl-label">${formatMathHtml('Outlier Prior $\\epsilon_{\\rm out}$')}</span>
            <input type="range" class="mlps-slider" data-slot="prior-slider" min="0.01" max="0.25" step="0.01" value="0.05" aria-label="Bayesian outlier prior epsilon_out" />
            <span class="mlps-prior-val mono" data-slot="prior-val">0.05</span>
          </label>
        </div>

        <div class="mlps-kpi-strip" data-slot="kpi-strip"></div>

        <div class="mlps-grid">
          <section class="mlps-panel mlps-panel-scatter" aria-label="2D Phase-Space Embedding Scatter">
            <div class="mlps-panel-head">
              <div class="mlps-panel-title-row">
                <span class="mlps-panel-badge">1</span>
                <h3 class="mlps-panel-title" data-slot="scatter-title">2D Phase-Space Embedding (PCA Biplot)</h3>
              </div>
              <label class="mlps-checkbox-wrap">
                <input type="checkbox" data-slot="biplot-toggle" checked />
                <span>Loadings</span>
              </label>
            </div>
            <div class="mlps-canvas-wrap">
              <canvas role="img" class="mlps-canvas" data-slot="scatter-canvas" aria-label="2D ML phase-space embedding PCA biplot"></canvas>
            </div>
            <div class="mlps-hover-bar mono" data-slot="hover-bar">
              Hover any gas parcel to inspect phase coordinates, cluster membership, and Bayesian outlier probability.
            </div>
          </section>

          <section class="mlps-panel mlps-panel-diag" aria-label="Model Selection and PCA Diagnostics">
            <div class="mlps-panel-head">
              <div class="mlps-panel-title-row">
                <span class="mlps-panel-badge">2</span>
                <h3 class="mlps-panel-title">Diagnostics &amp; Feature Loadings</h3>
              </div>
              <div class="mlps-seg-group mlps-seg-sm" role="group" aria-label="Diagnostic plot mode">
                <button type="button" class="mlps-seg active" data-diag="selection" aria-pressed="true">Model Curve</button>
                <button type="button" class="mlps-seg" data-diag="pca_biplot" aria-pressed="false">PCA Scree &amp; Biplot</button>
                <button type="button" class="mlps-seg" data-diag="anomaly_pdf" aria-pressed="false">Outlier PDF</button>
              </div>
            </div>
            <div class="mlps-canvas-wrap">
              <canvas role="img" class="mlps-canvas" data-slot="diag-canvas" aria-label="ML model selection curve diagnostic plot"></canvas>
            </div>
          </section>

          <section class="mlps-panel mlps-panel-clusters" aria-label="Cluster Astrophysics Breakdown">
            <div class="mlps-panel-head">
              <div class="mlps-panel-title-row">
                <span class="mlps-panel-badge">3</span>
                <h3 class="mlps-panel-title">Cluster Astrophysics &amp; 3D Linked Highlight</h3>
              </div>
              <button type="button" class="mlps-btn mlps-btn-xs" data-action="clear-3d-highlight" hidden>
                Clear 3D Mask
              </button>
            </div>
            <div class="mlps-table-scroll">
              <table class="mlps-table" role="grid" aria-label="Phase clusters">
                <thead>
                  <tr>
                    <th>Phase Cluster</th>
                    <th class="num">N</th>
                    <th class="num">${formatMathHtml('$f_M$')}</th>
                    <th class="num">${formatMathHtml('$\\log n_{\\rm H}$')}</th>
                    <th class="num">${formatMathHtml('$\\log T$')}</th>
                    <th class="num">${formatMathHtml('$Z/Z_\\odot$')}</th>
                    <th class="num">${formatMathHtml('$v_r$')}</th>
                    <th class="act">3D View</th>
                  </tr>
                </thead>
                <tbody data-slot="cluster-tbody"></tbody>
              </table>
            </div>
          </section>

          <section class="mlps-panel mlps-panel-anomalies" aria-label="Ranked Bayesian Anomalies Inspector">
            <div class="mlps-panel-head">
              <div class="mlps-panel-title-row">
                <span class="mlps-panel-badge mlps-badge-warn">4</span>
                <h3 class="mlps-panel-title">Ranked Bayesian Anomalies &amp; Isolation Forest</h3>
              </div>
              <span class="mlps-panel-note mono" data-slot="anomaly-meta">Hogg+10 + 64-Tree iForest</span>
            </div>
            <div class="mlps-table-scroll">
              <table class="mlps-table" role="grid" aria-label="Ranked Bayesian anomalies">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Physical Reason</th>
                    <th class="num">${formatMathHtml('$p_{\\rm out}$')}</th>
                    <th class="num">${formatMathHtml('$s_{\\rm iso}$')}</th>
                    <th class="num">${formatMathHtml('$\\sigma$')}</th>
                    <th class="num">3D Pos (kpc)</th>
                    <th class="act">Inspect</th>
                  </tr>
                </thead>
                <tbody data-slot="anomaly-tbody"></tbody>
              </table>
            </div>
          </section>
        </div>

        <div class="mlps-footer">
          <span class="mlps-status mono" data-slot="status-text" role="status" aria-live="polite">Ready</span>
          <span class="mlps-footer-note">${formatMathHtml('100% Pure-Rust Rayon Engine, Features: $\\log n_{\\rm H}, \\log T, Z/Z_\\odot, r/R_{200}, v_r, v_{\\rm rot}, P_{\\rm th}, t_{\\rm cool}/t_{\\rm ff}, |B|$')}</span>
        </div>
      </div>
    `;

    this.scatterCanvas = this.el.querySelector('[data-slot="scatter-canvas"]')!;
    this.diagCanvas = this.el.querySelector('[data-slot="diag-canvas"]')!;
    this.hoverBarEl = this.el.querySelector('[data-slot="hover-bar"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.clusterTbodyEl = this.el.querySelector('[data-slot="cluster-tbody"]')!;
    this.anomalyTbodyEl = this.el.querySelector('[data-slot="anomaly-tbody"]')!;
    this.statusTextEl = this.el.querySelector('[data-slot="status-text"]')!;
    this.priorReadoutEl = this.el.querySelector('[data-slot="prior-val"]')!;
    this.kSelectEl = this.el.querySelector('[data-slot="k-select"]')!;
    this.presetSelectEl = this.el.querySelector('[data-slot="preset-select"]')!;
    this.scalingSelectEl = this.el.querySelector('[data-slot="scaling-select"]')!;
    this.priorSliderEl = this.el.querySelector('[data-slot="prior-slider"]')!;
    this.clear3dBtnEl = this.el.querySelector('[data-action="clear-3d-highlight"]')!;
    this.biplotToggleEl = this.el.querySelector('[data-slot="biplot-toggle"]')!;
  }

  private bindEvents(): void {
    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="run-analysis"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.runClusterAnalysis();
    });
    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.exportData('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.exportData('latex');
    });
    this.clear3dBtnEl.addEventListener('click', () => {
      uisfx.play('click');
      selectionStore.clearAll();
      this.highlighted3dClusterId = null;
      this.clear3dBtnEl.hidden = true;
      this.renderClusterTable();
      this.opts.onNotify?.('Cleared 3D cluster mask', 'All gas cells restored');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-algo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.algo ?? '';
        if (!VALID_ML_ALGORITHMS.has(raw)) return;
        const next = raw as MlAlgorithmId;
        if (next === this.algorithm) return;
        uisfx.play('select');
        this.algorithm = next;
        this.selectedClusterId = null;
        this.syncControlStates();
        void this.runClusterAnalysis();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-embed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.embed ?? '';
        if (!VALID_ML_EMBEDDINGS.has(raw)) return;
        const next = raw as MlEmbeddingView;
        if (next === this.embeddingView) return;
        uisfx.play('select');
        this.embeddingView = next;
        this.syncControlStates();
        this.drawScatter();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-diag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.diag ?? '';
        if (!VALID_ML_DIAG_TABS.has(raw)) return;
        const next = raw as MlDiagTabId;
        if (next === this.diagTab) return;
        uisfx.play('select');
        this.diagTab = next;
        this.syncControlStates();
        this.drawDiagnostics();
      });
    });

    this.presetSelectEl.addEventListener('change', () => {
      if (!VALID_ML_PRESETS.has(this.presetSelectEl.value)) return;
      uisfx.play('select');
      this.preset = this.presetSelectEl.value as MlDatasetPresetId;
      this.selectedClusterId = null;
      this.selectedAnomalyIdx = null;
      void this.runClusterAnalysis();
    });

    this.kSelectEl.addEventListener('change', () => {
      uisfx.play('select');
      const v = this.kSelectEl.value;
      const parsed = Number(v);
      this.kChoice = v === 'auto' ? 'auto' : Number.isFinite(parsed) ? Math.max(2, Math.min(8, Math.round(parsed))) : 3;
      void this.runClusterAnalysis();
    });

    this.scalingSelectEl.addEventListener('change', () => {
      if (!VALID_ML_SCALINGS.has(this.scalingSelectEl.value)) return;
      uisfx.play('select');
      this.scaling = this.scalingSelectEl.value as MlScalingMode;
      void this.runClusterAnalysis();
    });

    this.biplotToggleEl.addEventListener('change', () => {
      this.showBiplotArrows = this.biplotToggleEl.checked;
      this.drawScatter();
    });

    this.priorSliderEl.addEventListener('input', () => {
      const raw = Number(this.priorSliderEl.value);
      if (Number.isFinite(raw)) {
        const val = clampFinite(raw, 0.01, 0.25, 0.05);
        this.outlierPrior = val;
        this.priorReadoutEl.textContent = val.toFixed(2);
        const schedule =
          typeof window !== 'undefined' && typeof window.setTimeout === 'function'
            ? window.setTimeout.bind(window)
            : setTimeout;
        const clear =
          typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
            ? window.clearTimeout.bind(window)
            : clearTimeout;
        if (this.anomDebounceTimer !== null) clear(this.anomDebounceTimer);
        this.anomDebounceTimer = schedule(() => {
          this.anomDebounceTimer = null;
          void this.refreshAnomaliesOnly();
        }, 120) as unknown as number;
      }
    });

    // Interactive hover & click on scatter canvas
    this.scatterCanvas.addEventListener('mousemove', (e) => {
      const hit = this.hitTestScatter(e.clientX, e.clientY);
      if (hit !== this.hoveredPointIdx) {
        this.hoveredPointIdx = hit;
        this.updateHoverReadout();
        this.drawScatter();
      }
    });
    this.scatterCanvas.addEventListener('mouseleave', () => {
      if (this.hoveredPointIdx !== null) {
        this.hoveredPointIdx = null;
        this.updateHoverReadout();
        this.drawScatter();
      }
    });
    this.scatterCanvas.addEventListener('click', (e) => {
      const hit = this.hitTestScatter(e.clientX, e.clientY);
      if (hit === null || !this.result || !Array.isArray(this.result.points)) return;
      const pt = this.result.points[hit];
      if (!pt) return;
      uisfx.play('click');
      if (pt.is_flagged_anomaly) {
        this.selectedAnomalyIdx = pt.idx;
      }
      this.selectedClusterId = this.selectedClusterId === pt.cluster_id ? null : pt.cluster_id;
      this.renderClusterTable();
      this.renderAnomalyTable();
      this.drawScatter();
    });

    this._roTargets = [this.scatterCanvas.parentElement, this.diagCanvas.parentElement].filter(
      (el): el is HTMLElement => el !== null,
    );
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openState) this.redrawAll();
      });
    }
  }

  private syncControlStates(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-algo]').forEach((b) => {
      const active = b.dataset.algo === this.algorithm;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-embed]').forEach((b) => {
      const active = b.dataset.embed === this.embeddingView;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-diag]').forEach((b) => {
      const active = b.dataset.diag === this.diagTab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if (this.kSelectEl) {
      this.kSelectEl.disabled = this.algorithm === 'dbscan';
    }

    const titleEl = this.el.querySelector<HTMLElement>('[data-slot="scatter-title"]');
    if (titleEl) {
      if (this.embeddingView === 'pca') {
        titleEl.innerHTML = '2D Phase-Space Embedding (PCA Biplot)';
      } else if (this.embeddingView === 'manifold') {
        titleEl.innerHTML = '2D Diffusion Manifold Embedding';
      } else {
        titleEl.innerHTML = formatMathHtml('Phase Diagram ($\\log_{10} n_{\\rm H}$ vs $\\log_{10} T$)');
      }
    }
    if (this.scatterCanvas) {
      this.scatterCanvas.setAttribute(
        'aria-label',
        this.embeddingView === 'pca'
          ? '2D ML phase-space embedding PCA biplot'
          : this.embeddingView === 'manifold'
            ? '2D diffusion manifold embedding scatter plot'
            : 'Gas phase diagram of log density versus log temperature',
      );
    }
    if (this.diagCanvas) {
      this.diagCanvas.setAttribute(
        'aria-label',
        this.diagTab === 'selection'
          ? 'ML model selection curve diagnostic plot'
          : this.diagTab === 'pca_biplot'
            ? 'PCA scree and feature loadings diagnostic plot'
            : 'Bayesian outlier and isolation forest score distribution plot',
      );
    }
    if (this.biplotToggleEl?.parentElement) {
      this.biplotToggleEl.parentElement.style.visibility =
        this.embeddingView === 'pca' ? 'visible' : 'hidden';
    }
  }

  private activeObjectContext(): {
    object_id?: string;
    scale?: string;
    suite?: string;
    box_size_kpc?: number;
  } {
    const obj = this.opts.getActiveObject?.() ?? store.get().activeObject;
    if (!obj) return {};
    const toKpc = obj.unit === 'Mpc' ? 1000 : obj.unit === 'pc' ? 0.001 : 1;
    const boxSizeKpc = Number.isFinite(obj.boxSize) && obj.boxSize > 0 ? obj.boxSize * toKpc : undefined;
    return {
      object_id: obj.id,
      scale: obj.scale,
      suite: obj.suite,
      ...(boxSizeKpc !== undefined ? { box_size_kpc: boxSizeKpc } : {}),
    };
  }

  private async runClusterAnalysis(): Promise<void> {
    this.cancelPendingRequests();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.needsClusterRefresh = false;
    this.needsAnomRefresh = false;
    this.loading = true;
    this.errorMsg = null;
    this.statusTextEl.textContent = 'Running pure-Rust ML phase-space clustering, PCA, manifold & Bayesian anomalies...';

    const objCtx = this.activeObjectContext();
    const body = {
      algorithm: this.algorithm,
      gmm_covariance: 'diagonal',
      scaling: this.scaling,
      preset: this.preset,
      k: this.kChoice === 'auto' ? 3 : this.kChoice,
      auto_k: this.kChoice === 'auto',
      max_samples: 720,
      outlier_prior: this.outlierPrior,
      outlier_sigma: 4.0,
      n_trees: 64,
      seed: 5101,
      ...objCtx,
    };

    try {
      const [clusterResp, anomResp] = await Promise.all([
        fetch(`${API_BASE}/api/ml/cluster`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        }),
        fetch(`${API_BASE}/api/ml/anomalies`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            preset: this.preset,
            scaling: this.scaling,
            max_samples: 720,
            n_inlier_components: this.kChoice === 'auto' ? 3 : this.kChoice,
            outlier_prior: this.outlierPrior,
            outlier_sigma: 4.0,
            n_trees: 64,
            top_k: 25,
            seed: 5101,
            ...objCtx,
          }),
          signal: ctrl.signal,
        }),
      ]);

      if (!clusterResp.ok) {
        throw new Error(await readApiErrorMessage(clusterResp));
      }
      const data = (await clusterResp.json()) as MlClusterResult;
      const anomData = anomResp.ok ? ((await anomResp.json()) as MlAnomalyResult) : null;
      if (ctrl.signal.aborted || this.abortCtrl !== ctrl) return;
      if (!data || typeof data !== 'object') {
        throw new Error('Malformed cluster API response');
      }

      this.result = data;
      setLabRefusal(this.el, '.mlps-kpi-strip, .mlps-grid', null);
      this.anomalyResult = anomData && typeof anomData === 'object' ? anomData : null;
      this.loading = false;
      this.syncControlStates();
      this.renderKpis();
      this.renderClusterTable();
      this.renderAnomalyTable();
      this.redrawAll();
      const elapsed = Number.isFinite(data.elapsed_ms) ? data.elapsed_ms.toFixed(1) : '0.0';
      if (this.statusTextEl) {
        this.statusTextEl.textContent = `Completed in ${elapsed} ms, ${data.n_samples ?? 0} gas cells, ${data.chosen_k ?? 0} clusters, ${data.flagged_anomaly_count ?? 0} anomalies`;
      }
    } catch (err) {
      if (ctrl.signal.aborted || this.abortCtrl !== ctrl) return;
      this.loading = false;
      this.errorMsg = err instanceof Error ? err.message : String(err || 'ML analysis failed');
      this.result = null;
      this.anomalyResult = null;
      setLabRefusal(this.el, '.mlps-kpi-strip, .mlps-grid', this.errorMsg);
      if (this.statusTextEl) {
        this.statusTextEl.textContent = `Error: ${this.errorMsg}`;
      }
      if (!this.result) {
        if (this.clusterTbodyEl) {
          this.clusterTbodyEl.innerHTML = `<tr><td colspan="8" class="mlps-empty">Analysis unavailable: ${escapeHtml(this.errorMsg)}</td></tr>`;
        }
        if (this.anomalyTbodyEl) {
          this.anomalyTbodyEl.innerHTML = `<tr><td colspan="7" class="mlps-empty">Analysis unavailable: ${escapeHtml(this.errorMsg)}</td></tr>`;
        }
        this.redrawAll();
      }
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async refreshAnomaliesOnly(): Promise<void> {
    if (!this.result) {
      void this.runClusterAnalysis();
      return;
    }
    this.anomAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.anomAbortCtrl = ctrl;
    this.needsAnomRefresh = false;
    const seq = ++this.anomReqSeq;
    const objCtx = this.activeObjectContext();
    const prior = clampFinite(this.outlierPrior, 0.01, 0.25, 0.05);
    try {
      const resp = await fetch(`${API_BASE}/api/ml/anomalies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          preset: this.preset,
          scaling: this.scaling,
          max_samples: this.result.n_samples,
          n_inlier_components: Math.max(2, Math.min(6, this.result.chosen_k || 3)),
          outlier_prior: prior,
          outlier_sigma: 4.0,
          n_trees: 64,
          top_k: 25,
          seed: 5101,
          ...objCtx,
        }),
      });
      if (ctrl.signal.aborted || seq !== this.anomReqSeq) return;
      if (!resp.ok) return;
      const anom = (await resp.json()) as MlAnomalyResult;
      if (ctrl.signal.aborted || seq !== this.anomReqSeq || !anom || typeof anom !== 'object') return;
      this.anomalyResult = anom;
      // Sync live per-point probabilities into scatter points
      if (
        this.result &&
        Array.isArray(this.result.points) &&
        Array.isArray(anom.per_point_outlier_prob) &&
        Array.isArray(anom.per_point_isolation_score) &&
        Array.isArray(anom.per_point_sigma) &&
        anom.per_point_outlier_prob.length === this.result.points.length &&
        anom.per_point_isolation_score.length === this.result.points.length &&
        anom.per_point_sigma.length === this.result.points.length
      ) {
        let flagged = 0;
        for (let i = 0; i < this.result.points.length; i++) {
          const pRaw = anom.per_point_outlier_prob[i];
          const isoRaw = anom.per_point_isolation_score[i];
          const sigRaw = anom.per_point_sigma[i];
          const p = Number.isFinite(pRaw) ? pRaw : 0;
          const iso = Number.isFinite(isoRaw) ? isoRaw : 0;
          const sig = Number.isFinite(sigRaw) ? sigRaw : 0;
          this.result.points[i].bayesian_outlier_prob = p;
          this.result.points[i].isolation_score = iso;
          this.result.points[i].sigma_deviation = sig;
          const fl = p >= 0.5 || iso >= 0.68;
          this.result.points[i].is_flagged_anomaly = fl;
          if (fl) flagged++;
        }
        this.result.top_anomalies = Array.isArray(anom.top_anomalies) ? anom.top_anomalies : [];
        this.result.flagged_anomaly_count = flagged;
        this.result.outlier_prior = prior;
      }
      this.renderKpis();
      this.renderAnomalyTable();
      this.redrawAll();
      const elapsed = Number.isFinite(anom.elapsed_ms) ? anom.elapsed_ms.toFixed(1) : '0.0';
      if (this.statusTextEl) {
        this.statusTextEl.textContent = `Updated Bayesian outlier prior (eps_out = ${prior.toFixed(2)}) in ${elapsed} ms, ${anom.flagged_count ?? 0} flagged`;
      }
    } catch {
      if (ctrl.signal.aborted || seq !== this.anomReqSeq) return;
      // ignore transient slider error
    } finally {
      if (this.anomAbortCtrl === ctrl) this.anomAbortCtrl = null;
    }
  }

  private async exportData(format: 'csv' | 'latex'): Promise<void> {
    if (!this.result) {
      this.opts.onNotify?.('Run ML analysis first', 'No cluster result available yet');
      return;
    }
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/ml/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          result: this.result,
        }),
      });
      if (ctrl.signal.aborted) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();
      if (ctrl.signal.aborted) return;
      const blob = new Blob([text], {
        type: format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8',
      });
      const filename = format === 'csv' ? 'halosight_ml_phase_space.csv' : 'halosight_ml_phase_space_apj.tex';
      triggerBlobDownload(blob, filename);
      this.opts.onNotify?.(
        format === 'csv' ? 'Exported ML Phase-Space CSV' : 'Exported ApJ LaTeX deluxetable*',
        `${this.result.chosen_k ?? 0} clusters, ${this.result.n_samples ?? 0} cells`,
      );
    } catch (err) {
      if (ctrl.signal.aborted) return;
      this.opts.onNotify?.('Export failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private highlightClusterIn3d(cluster: ClusterAstrophysicsSummary): void {
    const obj = this.opts.getActiveObject?.() ?? store.get().activeObject;
    const toKpc = obj ? (obj.unit === 'Mpc' ? 1000 : obj.unit === 'pc' ? 0.001 : 1) : 1;
    const boxSizeKpc = obj && Number.isFinite(obj.boxSize) && obj.boxSize > 0 ? obj.boxSize * toKpc : undefined;
    const ctx =
      obj && boxSizeKpc !== undefined
        ? {
            objectId: obj.id,
            scale: obj.scale,
            suite: obj.suite,
            boxSizeKpc,
          }
        : undefined;

    const validHull = Array.isArray(cluster.hull_nh_t)
      ? cluster.hull_nh_t.filter((v): v is [number, number] => Array.isArray(v) && Number.isFinite(v[0]) && Number.isFinite(v[1]))
      : [];
    const box = Array.isArray(cluster.phase_box_nh_t) ? cluster.phase_box_nh_t : [];
    const hasValidBox = box.length === 4 && box.every((n) => Number.isFinite(n));
    if (validHull.length < 3 && !hasValidBox) {
      this.opts.onNotify?.('Cannot highlight cluster in 3D', 'Cluster phase-space bounds are incomplete');
      return;
    }

    selectionStore.setCombineMode('new');
    const label = cluster.is_noise
      ? 'ML Outliers'
      : `ML ${formatClusterTag(cluster.cluster_id)}: ${cluster.phase_label}`;

    if (validHull.length >= 3) {
      selectionStore.addPredicateBrush(
        {
          kind: 'polygon2d',
          x_field: 'log10_nh',
          y_field: 'log10_t',
          vertices: validHull,
        },
        { name: label, origin: 'phase', context: ctx },
      );
    } else {
      const [xMin, xMax, yMin, yMax] = box;
      selectionStore.addPredicateBrush(
        {
          kind: 'box2d',
          x_field: 'log10_nh',
          y_field: 'log10_t',
          x_min: Math.min(xMin, xMax),
          x_max: Math.max(xMin, xMax),
          y_min: Math.min(yMin, yMax),
          y_max: Math.max(yMin, yMax),
        },
        { name: label, origin: 'phase', context: ctx },
      );
    }
    selectionStore.setHighlight3dMode('dim');
    this.highlighted3dClusterId = cluster.cluster_id;
    this.selectedClusterId = cluster.cluster_id;
    if (this.clear3dBtnEl) this.clear3dBtnEl.hidden = false;
    this.renderClusterTable();
    this.drawScatter();
    this.opts.onNotify?.(
      `Highlighted ${label} in 3D`,
      `f_M = ${fmtPct(cluster.mass_fraction, 1)}, log T = ${fmtNum(cluster.median_log10_t, 2)}`,
    );
  }

  private focusAnomalyIn3d(anom: RankedAnomalyRecord): void {
    this.selectedAnomalyIdx = anom.sample_idx;
    this.renderAnomalyTable();
    this.drawScatter();

    if (!Number.isFinite(anom.x_kpc) || !Number.isFinite(anom.y_kpc) || !Number.isFinite(anom.z_kpc)) {
      this.opts.onNotify?.('Cannot focus anomaly in 3D', 'Anomaly coordinates are not finite');
      return;
    }

    // Compute normalized impact parameter & orientation to aim 3D sightline through anomaly
    const rawRvir = this.result?.rvir_kpc;
    const rvir = typeof rawRvir === 'number' && Number.isFinite(rawRvir) && rawRvir > 0 ? rawRvir : 200.0;
    const halfBox = rvir * 1.1;
    const bKpc = Math.hypot(anom.x_kpc, anom.y_kpc);
    const impactB = clampFinite(bKpc / halfBox, 0.02, 0.95, 0.25);
    const azDeg = ((Math.atan2(anom.y_kpc, anom.x_kpc) * 180) / Math.PI + 360) % 360;
    const r3d = Math.max(1e-3, Math.hypot(anom.x_kpc, anom.y_kpc, anom.z_kpc));
    const incDeg = clampFinite((Math.acos(clampFinite(anom.z_kpc / r3d, -1, 1, 0)) * 180) / Math.PI, 5, 175, 90);

    store.updateRay({
      impactB: Number(impactB.toFixed(3)),
      azimuthDeg: Math.round(azDeg),
      inclinationDeg: Math.round(incDeg),
      custom: true,
    });

    // Also highlight a tight phase-space box around the anomaly in 3D selection
    if (Number.isFinite(anom.log10_nh) && Number.isFinite(anom.log10_t)) {
      const obj = this.opts.getActiveObject?.() ?? store.get().activeObject;
      const toKpc = obj ? (obj.unit === 'Mpc' ? 1000 : obj.unit === 'pc' ? 0.001 : 1) : 1;
      const boxSizeKpc = obj && Number.isFinite(obj.boxSize) && obj.boxSize > 0 ? obj.boxSize * toKpc : undefined;
      selectionStore.setCombineMode('new');
      selectionStore.addPredicateBrush(
        {
          kind: 'box2d',
          x_field: 'log10_nh',
          y_field: 'log10_t',
          x_min: anom.log10_nh - 0.35,
          x_max: anom.log10_nh + 0.35,
          y_min: anom.log10_t - 0.35,
          y_max: anom.log10_t + 0.35,
        },
        {
          name: `Anomaly #${anom.rank}: ${anom.reason_tag}`,
          origin: 'phase',
          context:
            obj && boxSizeKpc !== undefined
              ? { objectId: obj.id, scale: obj.scale, suite: obj.suite, boxSizeKpc }
              : undefined,
        },
      );
      if (this.clear3dBtnEl) this.clear3dBtnEl.hidden = false;
    }
    this.opts.onNotify?.(
      `Focused Anomaly #${anom.rank} in 3D`,
      `(${fmtNum(anom.x_kpc, 1)}, ${fmtNum(anom.y_kpc, 1)}, ${fmtNum(anom.z_kpc, 1)}) kpc, p_out = ${fmtNum(anom.bayesian_outlier_prob, 3)}`,
    );
  }

  private renderKpis(): void {
    const r = this.result;
    if (!this.kpiStripEl) return;
    if (!r) {
      this.kpiStripEl.innerHTML = '';
      return;
    }
    const cumVar = Array.isArray(r.pca?.cumulative_variance_ratio) ? r.pca.cumulative_variance_ratio : [];
    const var2Raw = cumVar[1] ?? cumVar[0] ?? NaN;
    const var2Str = Number.isFinite(var2Raw) ? `${(var2Raw * 100).toFixed(1)}%` : 'N/A';
    const topAnom = Array.isArray(r.top_anomalies) ? r.top_anomalies[0] : undefined;
    const maxP = topAnom ? topAnom.bayesian_outlier_prob : 0;
    const algoMetricHtml =
      r.algorithm === 'dbscan'
        ? `<span class="mlps-kpi-val mono">${formatMathHtml(`$\\epsilon = ${fmtNum(r.dbscan_eps, 2)}$`)}, ${r.dbscan_noise_count ?? 0} noise</span>`
        : r.algorithm === 'gmm'
          ? `<span class="mlps-kpi-val mono">BIC ${fmtNum(r.gmm_bic, 0)}, opt k=${r.optimal_k_bic ?? 'N/A'}</span>`
          : `<span class="mlps-kpi-val mono">CH ${fmtNum(r.calinski_harabasz, 0)}, opt k=${r.optimal_k_silhouette ?? 'N/A'}</span>`;

    this.kpiStripEl.innerHTML = `
      <div class="mlps-kpi">
        <span class="mlps-kpi-lbl">Source</span>
        <span class="mlps-kpi-val">${escapeHtml(r.source_label)}</span>
      </div>
      <div class="mlps-kpi">
        <span class="mlps-kpi-lbl">Clusters &amp; Silhouette</span>
        <span class="mlps-kpi-val mono">k = ${r.chosen_k ?? 0}, S = ${fmtNum(r.silhouette_score, 3)}</span>
      </div>
      <div class="mlps-kpi">
        <span class="mlps-kpi-lbl">Model Criterion</span>
        ${algoMetricHtml}
      </div>
      <div class="mlps-kpi">
        <span class="mlps-kpi-lbl">PCA PC1+PC2 Variance</span>
        <span class="mlps-kpi-val mono">${var2Str}</span>
      </div>
      <div class="mlps-kpi mlps-kpi-warn">
        <span class="mlps-kpi-lbl">Bayesian Outliers</span>
        <span class="mlps-kpi-val mono">${r.flagged_anomaly_count ?? 0} flagged, max ${formatMathHtml(`$p_{\\rm out} = ${fmtNum(maxP, 3)}$`)}</span>
      </div>
    `;
  }

  private renderClusterTable(): void {
    const r = this.result;
    if (!this.clusterTbodyEl) return;
    const prevFocus = captureTbodyFocus(this.clusterTbodyEl, 'data-hi3d', 'data-cluster-row');
    if (!r) {
      this.clusterTbodyEl.innerHTML = '<tr><td colspan="8" class="mlps-empty">Running clustering...</td></tr>';
      return;
    }
    const clusters = Array.isArray(r.clusters) ? r.clusters : [];
    if (clusters.length === 0) {
      this.clusterTbodyEl.innerHTML = '<tr><td colspan="8" class="mlps-empty">No clusters returned.</td></tr>';
      return;
    }
    const light = isLightTheme();
    this.clusterTbodyEl.innerHTML = clusters
      .map((c) => {
        const col = clusterColor(c.cluster_id, light);
        const idTag = formatClusterTag(c.cluster_id, c.is_noise);
        const isSel = this.selectedClusterId === c.cluster_id;
        const isHi3d = this.highlighted3dClusterId === c.cluster_id;
        return `
          <tr class="mlps-row ${isSel ? 'selected' : ''}" data-cluster-row="${c.cluster_id}" tabindex="0" aria-selected="${isSel}">
            <td>
              <span class="mlps-cluster-cell">
                <span class="mlps-swatch" style="background:${col}"></span>
                <span class="mlps-cid mono">${idTag}</span>
                <span class="mlps-phase-name">${escapeHtml(c.phase_label)}</span>
              </span>
            </td>
            <td class="num mono">${c.count ?? 0}</td>
            <td class="num mono">${fmtPct(c.mass_fraction, 1)}</td>
            <td class="num mono">${fmtNum(c.median_log10_nh, 2)}</td>
            <td class="num mono">${fmtNum(c.median_log10_t, 2)}</td>
            <td class="num mono">${fmtNum(c.median_z_zsun, 2)}</td>
            <td class="num mono">${fmtSigned(c.median_vr_kms, 0)}</td>
            <td class="act">
              <button type="button" class="mlps-btn-3d ${isHi3d ? 'active' : ''}" data-hi3d="${c.cluster_id}" aria-pressed="${isHi3d}">
                ${isHi3d ? 'Highlighted' : 'Highlight 3D'}
              </button>
            </td>
          </tr>
        `;
      })
      .join('');

    bindSelectableGridRows(this.clusterTbodyEl, 'data-cluster-row', (cid) => {
      this.selectedClusterId = this.selectedClusterId === cid ? null : cid;
      this.renderClusterTable();
      this.drawScatter();
    });

    this.clusterTbodyEl.querySelectorAll<HTMLButtonElement>('[data-hi3d]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cid = Number(btn.dataset.hi3d);
        if (!Number.isFinite(cid)) return;
        const cluster = clusters.find((c) => c.cluster_id === cid);
        if (cluster) {
          uisfx.play('select');
          this.highlightClusterIn3d(cluster);
        }
      });
    });

    restoreTbodyFocus(this.clusterTbodyEl, prevFocus, 'data-hi3d', 'data-cluster-row');
  }

  private renderAnomalyTable(): void {
    if (!this.anomalyTbodyEl) return;
    const prevFocus = captureTbodyFocus(this.anomalyTbodyEl, 'data-focus-anom', 'data-anom-row');
    const rawAnoms = this.anomalyResult?.top_anomalies ?? this.result?.top_anomalies ?? [];
    const anomalies = Array.isArray(rawAnoms) ? rawAnoms : [];
    if (anomalies.length === 0) {
      this.anomalyTbodyEl.innerHTML = '<tr><td colspan="7" class="mlps-empty">No ranked anomalies yet.</td></tr>';
      return;
    }
    this.anomalyTbodyEl.innerHTML = anomalies
      .slice(0, 20)
      .map((a) => {
        const isSel = this.selectedAnomalyIdx === a.sample_idx;
        const prob = Number.isFinite(a.bayesian_outlier_prob) ? a.bayesian_outlier_prob : 0;
        const sevClass =
          prob >= 0.8
            ? 'mlps-prob-hi'
            : prob >= 0.5
              ? 'mlps-prob-med'
              : 'mlps-prob-lo';
        return `
          <tr class="mlps-row ${isSel ? 'selected' : ''}" data-anom-row="${a.sample_idx}" tabindex="0" aria-selected="${isSel}">
            <td class="mono">#${a.rank}</td>
            <td>
              <span class="mlps-reason-pill">${escapeHtml(a.reason_tag)}</span>
            </td>
            <td class="num mono"><span class="mlps-prob-pill ${sevClass}">${fmtNum(a.bayesian_outlier_prob, 3)}</span></td>
            <td class="num mono">${fmtNum(a.isolation_score, 3)}</td>
            <td class="num mono">${fmtNum(a.sigma_deviation, 1)}</td>
            <td class="num mono mlps-pos-cell">(${fmtNum(a.x_kpc, 0)}, ${fmtNum(a.y_kpc, 0)}, ${fmtNum(a.z_kpc, 0)})</td>
            <td class="act">
              <button type="button" class="mlps-btn-3d" data-focus-anom="${a.sample_idx}">Focus 3D</button>
            </td>
          </tr>
        `;
      })
      .join('');

    bindSelectableGridRows(this.anomalyTbodyEl, 'data-anom-row', (idx) => {
      this.selectedAnomalyIdx = this.selectedAnomalyIdx === idx ? null : idx;
      this.renderAnomalyTable();
      this.drawScatter();
    });

    this.anomalyTbodyEl.querySelectorAll<HTMLButtonElement>('[data-focus-anom]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.focusAnom);
        if (!Number.isFinite(idx)) return;
        const rec = anomalies.find((a) => a.sample_idx === idx);
        if (rec) {
          uisfx.play('select');
          this.focusAnomalyIn3d(rec);
        }
      });
    });

    restoreTbodyFocus(this.anomalyTbodyEl, prevFocus, 'data-focus-anom', 'data-anom-row');
  }

  private pointCoords(pt: MlEmbeddedPoint): [number, number] {
    if (this.embeddingView === 'pca') return [pt.pc1, pt.pc2];
    if (this.embeddingView === 'manifold') return [pt.manifold_x, pt.manifold_y];
    return [pt.log10_nh, pt.log10_t];
  }

  private clusterHull(c: ClusterAstrophysicsSummary): Array<[number, number]> {
    if (this.embeddingView === 'pca') return c.hull_pca;
    if (this.embeddingView === 'manifold') return c.hull_manifold;
    return c.hull_nh_t;
  }

  private clusterCentroid(c: ClusterAstrophysicsSummary): [number, number] {
    if (this.embeddingView === 'pca') return c.centroid_pca;
    if (this.embeddingView === 'manifold') return c.centroid_manifold;
    return c.centroid_nh_t;
  }

  private hitTestScatter(clientX: number, clientY: number): number | null {
    if (!this.result || !Array.isArray(this.result.points) || !this.scatterCanvas) return null;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    const rect = this.scatterCanvas.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const b = this.scatterBounds;
    if (mx < b.padL || mx > b.padL + b.plotW || my < b.padT || my > b.padT + b.plotH) {
      return null;
    }
    let bestIdx: number | null = null;
    let bestDist2 = 12 * 12;
    const xSpan = Math.max(1e-6, b.xMax - b.xMin);
    const ySpan = Math.max(1e-6, b.yMax - b.yMin);
    for (let i = 0; i < this.result.points.length; i++) {
      const [vx, vy] = this.pointCoords(this.result.points[i]);
      if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
      const px = b.padL + ((vx - b.xMin) / xSpan) * b.plotW;
      const py = b.padT + (1 - (vy - b.yMin) / ySpan) * b.plotH;
      const d2 = (px - mx) * (px - mx) + (py - my) * (py - my);
      if (d2 < bestDist2) {
        bestDist2 = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private updateHoverReadout(): void {
    if (!this.hoverBarEl) return;
    if (!this.result || !Array.isArray(this.result.points) || this.hoveredPointIdx === null) {
      this.hoverBarEl.textContent =
        'Hover any gas parcel to inspect phase coordinates, cluster membership, and Bayesian outlier probability.';
      return;
    }
    const pt = this.result.points[this.hoveredPointIdx];
    if (!pt) return;
    const clusters = Array.isArray(this.result.clusters) ? this.result.clusters : [];
    const cl = clusters.find((c) => c.cluster_id === pt.cluster_id);
    const cidLabel = formatClusterTag(pt.cluster_id);
    const phase = cl ? cl.phase_label : 'Phase Parcel';
    this.hoverBarEl.innerHTML = formatMathHtml(
      `${cidLabel} (${phase}), $\\log n_{\\rm H} = ${fmtNum(pt.log10_nh, 2)}$, $\\log T = ${fmtNum(pt.log10_t, 2)}$, $Z = ${fmtNum(pt.z_zsun, 2)}\\,Z_\\odot$, $v_r = ${fmtSigned(pt.vr_kms, 0)}\\,\\mathrm{km\\,s^{-1}}$, $p_{\\rm out} = ${fmtNum(pt.bayesian_outlier_prob, 3)}$, $s_{\\rm iso} = ${fmtNum(pt.isolation_score, 3)}$`,
    );
  }

  private sizeCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    if (!canvas) return null;
    const parent = canvas.parentElement;
    if (!parent) return null;
    const rect = parent.getBoundingClientRect();
    const rawW = Number.isFinite(rect.width) ? rect.width : 240;
    const rawH = Number.isFinite(rect.height) ? rect.height : 180;
    const w = Math.max(240, Math.floor(rawW));
    const h = Math.max(180, Math.floor(rawH));
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = clampFinite(rawDpr || 1, 1, 2, 1);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private redrawAll(): void {
    this.drawScatter();
    this.drawDiagnostics();
  }

  private drawScatter(): void {
    const sized = this.sizeCanvas(this.scatterCanvas);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const light = isLightTheme();

    const bg = light ? '#f8f8f5' : '#090b10';
    const grid = light ? 'rgba(17,19,24,0.08)' : 'rgba(255,255,255,0.07)';
    const axis = light ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.22)';
    const textMain = light ? '#111318' : '#f1f5f9';
    const textMuted = light ? '#4b5563' : '#94a3b8';
    const anomalyColor = light ? '#dc2626' : '#f43f5e';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const r = this.result;
    if (!r || !Array.isArray(r.points) || r.points.length === 0) {
      ctx.fillStyle = textMuted;
      ctx.font = `500 12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      const emptyLabel = this.loading
        ? 'Computing phase-space embedding...'
        : this.errorMsg
          ? `Analysis unavailable: ${this.errorMsg}`
          : 'No data loaded';
      ctx.fillText(emptyLabel, w * 0.5, h * 0.5);
      return;
    }

    const padL = 52;
    const padR = 18;
    const padT = 18;
    const padB = 38;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);

    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const pt of r.points) {
      const [vx, vy] = this.pointCoords(pt);
      if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
      if (vx < xMin) xMin = vx;
      if (vx > xMax) xMax = vx;
      if (vy < yMin) yMin = vy;
      if (vy > yMax) yMax = vy;
    }
    if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || !Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      ctx.fillStyle = textMuted;
      ctx.font = `500 12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No finite phase-space coordinates', w * 0.5, h * 0.5);
      return;
    }
    const xPad = Math.max(0.25, (xMax - xMin) * 0.08);
    const yPad = Math.max(0.25, (yMax - yMin) * 0.08);
    xMin -= xPad;
    xMax += xPad;
    yMin -= yPad;
    yMax += yPad;

    this.scatterBounds = { xMin, xMax, yMin, yMax, padL, padR, padT, padB, plotW, plotH };
    const toX = (v: number) => padL + ((v - xMin) / Math.max(1e-6, xMax - xMin)) * plotW;
    const toY = (v: number) => padT + (1 - (v - yMin) / Math.max(1e-6, yMax - yMin)) * plotH;

    // Grid & ticks
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    const nTicks = 5;
    ctx.font = `500 10px ${UI_MONO}`;
    for (let i = 0; i <= nTicks; i++) {
      const frac = i / nTicks;
      const xv = xMin + frac * (xMax - xMin);
      const px = padL + frac * plotW;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(xv.toFixed(1), px, padT + plotH + 5);

      const yv = yMin + frac * (yMax - yMin);
      const py = padT + (1 - frac) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(yv.toFixed(1), padL - 7, py);
    }

    // Plot border
    ctx.strokeStyle = axis;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Clip to plot box for hulls, points & biplot vectors
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    const clusters = Array.isArray(r.clusters) ? r.clusters : [];

    // 1. Cluster convex hulls
    for (const c of clusters) {
      if (c.is_noise) continue;
      const hull = this.clusterHull(c);
      if (!Array.isArray(hull) || hull.length < 3) continue;
      const validPts = hull.filter((p): p is [number, number] => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (validPts.length < 3) continue;
      const col = clusterColor(c.cluster_id, light);
      const dimmed = this.selectedClusterId !== null && this.selectedClusterId !== c.cluster_id;
      ctx.beginPath();
      validPts.forEach(([hx, hy], idx) => {
        const px = toX(hx);
        const py = toY(hy);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = hexToRgba(col, dimmed ? 0.03 : light ? 0.11 : 0.13);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(col, dimmed ? 0.18 : 0.65);
      ctx.lineWidth = this.selectedClusterId === c.cluster_id ? 2 : 1.2;
      ctx.stroke();
    }

    // 2. Gas cell scatter points
    for (const pt of r.points) {
      const [vx, vy] = this.pointCoords(pt);
      if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
      const px = toX(vx);
      const py = toY(vy);
      const col = clusterColor(pt.cluster_id, light);
      const dimmed = this.selectedClusterId !== null && this.selectedClusterId !== pt.cluster_id;
      ctx.beginPath();
      const rad = pt.is_flagged_anomaly ? 3.4 : 2.5;
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(col, dimmed ? 0.18 : pt.cluster_id < 0 ? 0.55 : 0.82);
      ctx.fill();

      // Anomaly outer halo ring
      if (pt.is_flagged_anomaly) {
        ctx.beginPath();
        ctx.arc(px, py, 6.2, 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(anomalyColor, dimmed ? 0.35 : 0.92);
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }

    // 3. Optional PCA feature loading arrows overlay in PCA view
    const loadings = Array.isArray(r.pca?.loadings) ? r.pca.loadings : [];
    if (this.embeddingView === 'pca' && this.showBiplotArrows && loadings.length > 0) {
      const ox = toX(0);
      const oy = toY(0);
      const arrowScale = Math.min(plotW, plotH) * 0.28;
      let maxLen = 0.1;
      for (const l of loadings) {
        if (!Number.isFinite(l.pc1) || !Number.isFinite(l.pc2)) continue;
        const norm = Math.hypot(l.pc1, l.pc2);
        if (norm > maxLen) maxLen = norm;
      }
      const arrowCol = light ? 'rgba(154,101,8,0.82)' : 'rgba(242,207,128,0.84)';
      ctx.strokeStyle = arrowCol;
      ctx.fillStyle = arrowCol;
      ctx.lineWidth = 1.3;

      for (const l of loadings) {
        if (!Number.isFinite(l.pc1) || !Number.isFinite(l.pc2)) continue;
        const dx = (l.pc1 / maxLen) * arrowScale;
        const dy = -(l.pc2 / maxLen) * arrowScale;
        const ex = ox + dx;
        const ey = oy + dy;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Arrowhead
        const ang = Math.atan2(dy, dx);
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - 6 * Math.cos(ang - 0.35), ey - 6 * Math.sin(ang - 0.35));
        ctx.lineTo(ex - 6 * Math.cos(ang + 0.35), ey - 6 * Math.sin(ang + 0.35));
        ctx.closePath();
        ctx.fill();

        const lx = ex + (dx >= 0 ? 5 : -5);
        const ly = ey + (dy >= 0 ? 4 : -4);
        drawMathText(ctx, shortCanvasFeatureLabel(l.key), lx, ly, {
          size: 9.5,
          weight: '600',
          color: arrowCol,
          align: dx >= 0 ? 'left' : 'right',
          baseline: 'middle',
        });
      }
    }

    // 4. Cluster centroid badges
    for (const c of clusters) {
      if (c.is_noise) continue;
      const cent = this.clusterCentroid(c);
      if (!Array.isArray(cent) || !Number.isFinite(cent[0]) || !Number.isFinite(cent[1])) continue;
      const [cx, cy] = cent;
      const px = toX(cx);
      const py = toY(cy);
      const col = clusterColor(c.cluster_id, light);
      const tag = formatClusterTag(c.cluster_id, c.is_noise);
      ctx.fillStyle = light ? 'rgba(252,252,249,0.92)' : 'rgba(11,13,18,0.90)';
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      drawRoundedRect(ctx, px - 14, py - 9, 28, 18, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = textMain;
      ctx.font = `700 10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, px, py + 0.5);
    }

    // 5. Selected anomaly targeting crosshair
    if (this.selectedAnomalyIdx !== null) {
      const pt = r.points[this.selectedAnomalyIdx];
      if (pt) {
        const [vx, vy] = this.pointCoords(pt);
        if (Number.isFinite(vx) && Number.isFinite(vy)) {
          const px = toX(vx);
          const py = toY(vy);
          ctx.strokeStyle = anomalyColor;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(px, py, 10, 0, Math.PI * 2);
          ctx.moveTo(px - 14, py);
          ctx.lineTo(px + 14, py);
          ctx.moveTo(px, py - 14);
          ctx.lineTo(px, py + 14);
          ctx.stroke();
        }
      }
    }

    // 6. Hovered point highlight ring
    if (this.hoveredPointIdx !== null) {
      const pt = r.points[this.hoveredPointIdx];
      if (pt) {
        const [vx, vy] = this.pointCoords(pt);
        if (Number.isFinite(vx) && Number.isFinite(vy)) {
          const px = toX(vx);
          const py = toY(vy);
          ctx.strokeStyle = textMain;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(px, py, 6.5, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    ctx.restore();

    // Axis titles using publication math (drawMathText native shorthand)
    const evr = Array.isArray(r.pca?.explained_variance_ratio) ? r.pca.explained_variance_ratio : [];
    const pc1Pct = Number.isFinite(evr[0]) ? (evr[0] * 100).toFixed(1) : '0.0';
    const pc2Pct = Number.isFinite(evr[1]) ? (evr[1] * 100).toFixed(1) : '0.0';
    const xLabel =
      this.embeddingView === 'pca'
        ? `PC1 (${pc1Pct}% var)`
        : this.embeddingView === 'manifold'
          ? 'Diffusion Coordinate ψ_1'
          : 'log₁₀(n_{H}) [cm⁻³]';
    const yLabel =
      this.embeddingView === 'pca'
        ? `PC2 (${pc2Pct}% var)`
        : this.embeddingView === 'manifold'
          ? 'Diffusion Coordinate ψ_2'
          : 'log10(T) [K]';

    drawMathText(ctx, xLabel, padL + plotW * 0.5, h - 10, {
      size: 11,
      weight: '600',
      color: textMain,
      align: 'center',
      baseline: 'bottom',
    });

    ctx.save();
    ctx.translate(14, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, yLabel, 0, 0, {
      size: 11,
      weight: '600',
      color: textMain,
      align: 'center',
      baseline: 'middle',
    });
    ctx.restore();

    // Compact legend pill in top-right of scatter
    ctx.fillStyle = light ? 'rgba(252,252,249,0.90)' : 'rgba(13,15,21,0.88)';
    ctx.strokeStyle = axis;
    ctx.lineWidth = 1;
    const legW = 142;
    const legH = 22;
    const legX = padL + plotW - legW - 8;
    const legY = padT + 8;
    ctx.beginPath();
    drawRoundedRect(ctx, legX, legY, legW, legH, 5);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(legX + 12, legY + 11, 4.5, 0, Math.PI * 2);
    ctx.strokeStyle = anomalyColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    drawMathText(ctx, 'Outlier (p_out ≥ 0.5)', legX + 22, legY + 11, {
      size: 10,
      weight: '600',
      color: textMain,
      align: 'left',
      baseline: 'middle',
    });
  }

  private drawDiagnostics(): void {
    const sized = this.sizeCanvas(this.diagCanvas);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const light = isLightTheme();
    const bg = light ? '#f8f8f5' : '#090b10';
    const textMuted = light ? '#4b5563' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const r = this.result;
    if (!r) {
      ctx.fillStyle = textMuted;
      ctx.font = `500 12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      const emptyLabel = this.loading
        ? 'Awaiting ML diagnostics...'
        : this.errorMsg
          ? 'Diagnostics unavailable'
          : 'Awaiting ML diagnostics...';
      ctx.fillText(emptyLabel, w * 0.5, h * 0.5);
      return;
    }

    if (this.diagTab === 'selection') {
      if (r.algorithm === 'dbscan' && Array.isArray(r.dbscan_k_distances) && r.dbscan_k_distances.length > 1) {
        this.drawDbscanElbow(ctx, w, h, r, light);
      } else {
        this.drawKSweepCurve(ctx, w, h, r, light);
      }
    } else if (this.diagTab === 'pca_biplot') {
      this.drawPcaScreeAndLoadings(ctx, w, h, r, light);
    } else {
      this.drawAnomalyHistogram(ctx, w, h, light);
    }
  }

  private drawKSweepCurve(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    r: MlClusterResult,
    light: boolean,
  ): void {
    const sweep = r.k_sweep;
    const textMuted = light ? '#4b5563' : '#94a3b8';
    if (!Array.isArray(sweep) || sweep.length === 0) {
      ctx.fillStyle = textMuted;
      ctx.font = `500 11px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No model-selection sweep data available', w * 0.5, h * 0.5);
      return;
    }

    const padL = 56;
    const padR = 54;
    const padT = 28;
    const padB = 36;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);

    const grid = light ? 'rgba(17,19,24,0.08)' : 'rgba(255,255,255,0.07)';
    const axis = light ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.22)';
    const textMain = light ? '#111318' : '#f1f5f9';
    const primaryCol = light ? '#9a6508' : '#f59e0b';
    const secondaryCol = light ? '#0284c7' : '#38bdf8';

    const isGmm = r.algorithm === 'gmm';
    const y1Vals = sweep.map((p) => (isGmm ? p.bic : p.silhouette));
    const y2Vals = sweep.map((p) => (isGmm ? p.aic : p.inertia));

    let y1Min = Infinity;
    let y1Max = -Infinity;
    for (const v of y1Vals) {
      if (!Number.isFinite(v)) continue;
      if (v < y1Min) y1Min = v;
      if (v > y1Max) y1Max = v;
    }
    let y2Min = Infinity;
    let y2Max = -Infinity;
    for (const v of y2Vals) {
      if (!Number.isFinite(v)) continue;
      if (v < y2Min) y2Min = v;
      if (v > y2Max) y2Max = v;
    }
    let kMin = Infinity;
    let kMax = -Infinity;
    for (const p of sweep) {
      if (!Number.isFinite(p.k)) continue;
      if (p.k < kMin) kMin = p.k;
      if (p.k > kMax) kMax = p.k;
    }
    if (
      !Number.isFinite(y1Min) || !Number.isFinite(y1Max) ||
      !Number.isFinite(y2Min) || !Number.isFinite(y2Max) ||
      !Number.isFinite(kMin) || !Number.isFinite(kMax)
    ) {
      ctx.fillStyle = textMuted;
      ctx.font = `500 11px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No finite model-selection values', w * 0.5, h * 0.5);
      return;
    }

    const y1Pad = Math.max(1e-3, (y1Max - y1Min) * 0.14);
    const y1Lo = y1Min - y1Pad;
    const y1Hi = y1Max + y1Pad;

    const y2Pad = Math.max(1e-3, (y2Max - y2Min) * 0.14);
    const y2Lo = y2Min - y2Pad;
    const y2Hi = y2Max + y2Pad;

    const toX = (k: number) =>
      padL + ((k - kMin) / Math.max(1, kMax - kMin)) * plotW;
    const toY1 = (v: number) => padT + (1 - (v - y1Lo) / Math.max(1e-6, y1Hi - y1Lo)) * plotH;
    const toY2 = (v: number) => padT + (1 - (v - y2Lo) / Math.max(1e-6, y2Hi - y2Lo)) * plotH;

    // Grid
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const py = padT + (1 - f) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();

      const v1 = y1Lo + f * (y1Hi - y1Lo);
      ctx.fillStyle = primaryCol;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(isGmm ? v1.toFixed(0) : v1.toFixed(2), padL - 6, py);

      const v2 = y2Lo + f * (y2Hi - y2Lo);
      ctx.fillStyle = secondaryCol;
      ctx.textAlign = 'left';
      ctx.fillText(v2.toFixed(0), padL + plotW + 6, py);
    }

    for (const p of sweep) {
      if (!Number.isFinite(p.k)) continue;
      const px = toX(p.k);
      ctx.strokeStyle = grid;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`${p.k}`, px, padT + plotH + 6);
    }

    ctx.strokeStyle = axis;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Highlight active k vertical band
    if (Number.isFinite(r.chosen_k)) {
      const activeX = toX(r.chosen_k);
      ctx.strokeStyle = hexToRgba(primaryCol, 0.45);
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(activeX, padT);
      ctx.lineTo(activeX, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Secondary curve (AIC or Inertia)
    ctx.strokeStyle = secondaryCol;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    let started = false;
    sweep.forEach((p, idx) => {
      const v2 = y2Vals[idx];
      if (!Number.isFinite(p.k) || !Number.isFinite(v2)) {
        started = false;
        return;
      }
      const px = toX(p.k);
      const py = toY2(v2);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Primary curve (BIC or Silhouette)
    ctx.strokeStyle = primaryCol;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    started = false;
    sweep.forEach((p, idx) => {
      const v1 = y1Vals[idx];
      if (!Number.isFinite(p.k) || !Number.isFinite(v1)) {
        started = false;
        return;
      }
      const px = toX(p.k);
      const py = toY1(v1);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    // Points & optimal highlight
    const optK = isGmm ? r.optimal_k_bic : r.optimal_k_silhouette;
    sweep.forEach((p, idx) => {
      const v1 = y1Vals[idx];
      if (!Number.isFinite(p.k) || !Number.isFinite(v1)) return;
      const px = toX(p.k);
      const py1 = toY1(v1);
      ctx.beginPath();
      ctx.arc(px, py1, p.k === optK ? 5.2 : 3.4, 0, Math.PI * 2);
      ctx.fillStyle = primaryCol;
      ctx.fill();
      if (p.k === optK) {
        ctx.strokeStyle = textMain;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    });

    // Header legend inside canvas (well-separated left title + right legend tokens)
    drawMathText(
      ctx,
      isGmm
        ? `GMM BIC / AIC (opt k_BIC = ${r.optimal_k_bic ?? 'N/A'})`
        : `k-Means++ Curve (opt k* = ${r.optimal_k_silhouette ?? 'N/A'})`,
      padL,
      13,
      { size: 10.5, weight: '600', color: textMain, align: 'left', baseline: 'middle' },
    );
    drawMathText(ctx, isGmm ? 'BIC (solid)' : 'Silhouette', padL + plotW - 92, 13, {
      size: 10,
      weight: '600',
      color: primaryCol,
      align: 'right',
      baseline: 'middle',
    });
    drawMathText(ctx, isGmm ? 'AIC (dash)' : 'Inertia (dash)', padL + plotW, 13, {
      size: 10,
      weight: '600',
      color: secondaryCol,
      align: 'right',
      baseline: 'middle',
    });
    drawMathText(ctx, 'Number of Clusters k', padL + plotW * 0.5, h - 8, {
      size: 11,
      weight: '600',
      color: textMain,
      align: 'center',
      baseline: 'bottom',
    });
  }

  private drawDbscanElbow(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    r: MlClusterResult,
    light: boolean,
  ): void {
    const kd = r.dbscan_k_distances;
    if (!Array.isArray(kd) || kd.length < 2) return;
    const padL = 52;
    const padR = 18;
    const padT = 28;
    const padB = 36;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);

    const grid = light ? 'rgba(17,19,24,0.08)' : 'rgba(255,255,255,0.07)';
    const axis = light ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.22)';
    const textMain = light ? '#111318' : '#f1f5f9';
    const textMuted = light ? '#4b5563' : '#94a3b8';
    const lineCol = light ? '#0284c7' : '#38bdf8';
    const elbowCol = light ? '#b45309' : '#f59e0b';

    const yMin = 0;
    let kdMax = 0;
    for (const v of kd) {
      if (Number.isFinite(v) && v > kdMax) kdMax = v;
    }
    const yMax = Math.max(1.0, kdMax * 1.08);
    const toX = (i: number) => padL + (i / Math.max(1, kd.length - 1)) * plotW;
    const toY = (v: number) => padT + (1 - (v - yMin) / Math.max(1e-6, yMax - yMin)) * plotH;

    ctx.strokeStyle = grid;
    ctx.font = `500 10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const py = padT + (1 - f) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText((yMin + f * (yMax - yMin)).toFixed(1), padL - 6, py);
    }

    ctx.strokeStyle = axis;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // k-distance curve
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let started = false;
    kd.forEach((v, idx) => {
      if (!Number.isFinite(v)) {
        started = false;
        return;
      }
      const px = toX(idx);
      const py = toY(v);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    // Automatic Kneedle elbow marker
    if (Number.isFinite(r.dbscan_elbow_index) && Number.isFinite(r.dbscan_eps)) {
      const elbowIdx = clampFinite(r.dbscan_elbow_index, 0, kd.length - 1, 0);
      const ex = toX(elbowIdx);
      const ey = toY(r.dbscan_eps);
      ctx.strokeStyle = elbowCol;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(padL, ey);
      ctx.lineTo(padL + plotW, ey);
      ctx.moveTo(ex, padT);
      ctx.lineTo(ex, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(ex, ey, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = elbowCol;
      ctx.fill();
      ctx.strokeStyle = textMain;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    drawMathText(
      ctx,
      `DBSCAN Auto-Elbow (ε* = ${fmtNum(r.dbscan_eps, 2)}, MinPts = ${r.dbscan_min_pts ?? 0}, Noise = ${r.dbscan_noise_count ?? 0})`,
      padL,
      13,
      { size: 10.5, weight: '600', color: textMain, align: 'left', baseline: 'middle' },
    );
    drawMathText(ctx, 'Sorted Sample Rank', padL + plotW * 0.5, h - 8, {
      size: 11,
      weight: '600',
      color: textMain,
      align: 'center',
      baseline: 'bottom',
    });
  }

  private drawPcaScreeAndLoadings(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    r: MlClusterResult,
    light: boolean,
  ): void {
    const evr = Array.isArray(r.pca?.explained_variance_ratio) ? r.pca.explained_variance_ratio : [];
    const cum = Array.isArray(r.pca?.cumulative_variance_ratio) ? r.pca.cumulative_variance_ratio : [];
    const loadings = Array.isArray(r.pca?.loadings) ? r.pca.loadings : [];
    const textMain = light ? '#111318' : '#f1f5f9';
    const textMuted = light ? '#4b5563' : '#94a3b8';
    const axis = light ? 'rgba(17,19,24,0.24)' : 'rgba(255,255,255,0.20)';
    const barCol = light ? '#0284c7' : '#38bdf8';
    const cumCol = light ? '#9a6508' : '#f59e0b';

    if (evr.length === 0 && loadings.length === 0) {
      ctx.fillStyle = textMuted;
      ctx.font = `500 11px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No PCA diagnostic data available', w * 0.5, h * 0.5);
      return;
    }

    // Split horizontally: Left = Scree Plot, Right = Unit-Circle Feature Loadings
    const midX = Math.floor(w * 0.52);

    // Left: Scree
    const padL = 42;
    const padT = 26;
    const padB = 34;
    const sW = Math.max(60, midX - padL - 12);
    const sH = Math.max(70, h - padT - padB);
    ctx.strokeStyle = axis;
    ctx.strokeRect(padL, padT, sW, sH);

    const nBars = Math.min(9, evr.length);
    const step = sW / Math.max(1, nBars);
    const barW = Math.max(6, step * 0.6);
    ctx.font = `500 9.5px ${UI_MONO}`;
    for (let i = 0; i < nBars; i++) {
      const bx = padL + i * step + (step - barW) * 0.5;
      const frac = clampFinite(evr[i], 0, 1, 0);
      const bh = frac * sH;
      ctx.fillStyle = hexToRgba(barCol, 0.78);
      ctx.fillRect(bx, padT + sH - bh, barW, bh);
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`PC${i + 1}`, padL + (i + 0.5) * step, padT + sH + 5);
    }

    // Cumulative variance polyline
    ctx.strokeStyle = cumCol;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < nBars; i++) {
      const cVal = cum[i];
      if (!Number.isFinite(cVal)) {
        started = false;
        continue;
      }
      const cx = padL + (i + 0.5) * step;
      const cy = padT + (1 - clampFinite(cVal, 0, 1, 0)) * sH;
      if (!started) {
        ctx.moveTo(cx, cy);
        started = true;
      } else {
        ctx.lineTo(cx, cy);
      }
    }
    ctx.stroke();

    ctx.fillStyle = textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('100%', padL - 5, padT);
    ctx.fillText('50%', padL - 5, padT + sH * 0.5);
    ctx.fillText('0%', padL - 5, padT + sH);
    drawMathText(ctx, 'PCA Scree & Cumulative Var', padL, 13, {
      size: 10.5,
      weight: '600',
      color: textMain,
      align: 'left',
      baseline: 'middle',
    });

    // Right: Feature Loadings Circle
    const rPad = 14;
    const availW = Math.max(70, w - midX - rPad * 2);
    const availH = Math.max(70, h - padT - padB);
    const radius = Math.min(availW, availH) * 0.34;
    const cx = midX + rPad + availW * 0.5;
    const cy = padT + availH * 0.5;

    ctx.strokeStyle = axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.moveTo(cx - radius, cy);
    ctx.lineTo(cx + radius, cy);
    ctx.moveTo(cx, cy - radius);
    ctx.lineTo(cx, cy + radius);
    ctx.stroke();

    let maxNorm = 0.1;
    for (const l of loadings) {
      if (!Number.isFinite(l.pc1) || !Number.isFinite(l.pc2)) continue;
      const nrm = Math.hypot(l.pc1, l.pc2);
      if (nrm > maxNorm) maxNorm = nrm;
    }
    for (const l of loadings) {
      if (!Number.isFinite(l.pc1) || !Number.isFinite(l.pc2)) continue;
      const dx = (l.pc1 / maxNorm) * radius * 0.92;
      const dy = -(l.pc2 / maxNorm) * radius * 0.92;
      ctx.strokeStyle = cumCol;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + dx, cy + dy);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx + dx, cy + dy, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = cumCol;
      ctx.fill();

      drawMathText(ctx, shortCanvasFeatureLabel(l.key), cx + dx * 1.14, cy + dy * 1.14, {
        size: 9,
        weight: '600',
        color: textMain,
        align: dx >= 0 ? 'left' : 'right',
        baseline: 'middle',
      });
    }

    drawMathText(ctx, 'Feature Loadings (PC1 vs PC2)', midX + rPad, 13, {
      size: 10.5,
      weight: '600',
      color: textMain,
      align: 'left',
      baseline: 'middle',
    });
  }

  private drawAnomalyHistogram(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    light: boolean,
  ): void {
    const anom = this.anomalyResult;
    const textMain = light ? '#111318' : '#f1f5f9';
    const textMuted = light ? '#4b5563' : '#94a3b8';
    const axis = light ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.22)';
    const grid = light ? 'rgba(17,19,24,0.08)' : 'rgba(255,255,255,0.07)';
    const bayesCol = light ? '#dc2626' : '#f43f5e';
    const isoCol = light ? '#0284c7' : '#38bdf8';

    if (
      !anom ||
      !Array.isArray(anom.prob_hist_counts) ||
      !Array.isArray(anom.score_hist_counts) ||
      anom.prob_hist_counts.length === 0
    ) {
      ctx.fillStyle = textMuted;
      ctx.font = `500 11px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Run anomaly model to inspect score distributions', w * 0.5, h * 0.5);
      return;
    }

    const padL = 48;
    const padR = 18;
    const padT = 28;
    const padB = 36;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);
    const nBins = anom.prob_hist_counts.length;
    let maxLog = 1;
    for (let b = 0; b < nBins; b++) {
      const pc = Number.isFinite(anom.prob_hist_counts[b]) ? Math.max(0, anom.prob_hist_counts[b]) : 0;
      const sc = Number.isFinite(anom.score_hist_counts[b]) ? Math.max(0, anom.score_hist_counts[b]) : 0;
      const lp = Math.log10(pc + 1);
      const ls = Math.log10(sc + 1);
      if (lp > maxLog) maxLog = lp;
      if (ls > maxLog) maxLog = ls;
    }

    ctx.strokeStyle = grid;
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const py = padT + (1 - f) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
    }
    ctx.strokeStyle = axis;
    ctx.strokeRect(padL, padT, plotW, plotH);

    const binW = plotW / nBins;
    for (let b = 0; b < nBins; b++) {
      const x = padL + b * binW;
      const sc = Number.isFinite(anom.score_hist_counts[b]) ? Math.max(0, anom.score_hist_counts[b]) : 0;
      const pc = Number.isFinite(anom.prob_hist_counts[b]) ? Math.max(0, anom.prob_hist_counts[b]) : 0;
      const hIso = (Math.log10(sc + 1) / maxLog) * plotH;
      const hBay = (Math.log10(pc + 1) / maxLog) * plotH;

      ctx.fillStyle = hexToRgba(isoCol, 0.42);
      ctx.fillRect(x + 1, padT + plotH - hIso, binW * 0.48, hIso);
      ctx.fillStyle = hexToRgba(bayesCol, 0.72);
      ctx.fillRect(x + binW * 0.5, padT + plotH - hBay, binW * 0.46, hBay);
    }

    // Threshold vertical guide at 0.5
    const tx = padL + 0.5 * plotW;
    ctx.strokeStyle = bayesCol;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(tx, padT);
    ctx.lineTo(tx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = textMuted;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const v of [0, 0.25, 0.5, 0.75, 1.0]) {
      ctx.fillText(v.toFixed(2), padL + v * plotW, padT + plotH + 5);
    }

    drawMathText(ctx, 'Log-Count Outlier Score PDF (Bayesian vs iForest)', padL, 13, {
      size: 11,
      weight: '600',
      color: textMain,
      align: 'left',
      baseline: 'middle',
    });
    drawMathText(ctx, 'Score / Posterior Probability (p_out, s_iso)', padL + plotW * 0.5, h - 8, {
      size: 11,
      weight: '600',
      color: textMain,
      align: 'center',
      baseline: 'bottom',
    });
  }

  destroy(): void {
    this.close({ silent: true });
    this.dispose();
    this.el.remove();
  }
}
