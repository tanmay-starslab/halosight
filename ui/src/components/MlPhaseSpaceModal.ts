import '../styles/ml-phase-space-modal.css';
import { API_BASE } from '../api/client';
import { selectionStore } from '../state/selection';
import { store } from '../state/store';
import type { CosmicObject } from '../types';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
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

function clusterColor(clusterId: number, isLight: boolean): string {
  if (clusterId < 0) return isLight ? '#64748b' : '#94a3b8';
  const pal = isLight ? CLUSTER_PALETTE_LIGHT : CLUSTER_PALETTE_DARK;
  return pal[Math.abs(clusterId) % pal.length];
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(56,189,248,${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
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
  if (!Number.isFinite(v)) return '0';
  return v.toFixed(digits);
}

function fmtSigned(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return '0';
  return `${v >= 0 ? '+' : '\u2212'}${Math.abs(v).toFixed(digits)}`;
}

export class MlPhaseSpaceModal {
  private _focusTrap: ModalFocusTrap | null = null;
  private _roTargetEl: Element | null = null;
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
        requestAnimationFrame(() => this.redrawAll());
      }
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialPreset?: MlDatasetPresetId): void {
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    const presetChanged = Boolean(initialPreset && initialPreset !== this.preset);
    if (initialPreset) {
      this.preset = initialPreset;
      if (this.presetSelectEl) this.presetSelectEl.value = initialPreset;
    }
    this.openState = true;
    this.el.classList.add('open');
    uisfx.play('popover-open');
    if (presetChanged || this.needsClusterRefresh || !this.result) {
      this.needsClusterRefresh = false;
      this.needsAnomRefresh = false;
      void this.runClusterAnalysis();
    } else if (this.needsAnomRefresh) {
      this.needsAnomRefresh = false;
      requestAnimationFrame(() => this.redrawAll());
      void this.refreshAnomaliesOnly();
    } else {
      requestAnimationFrame(() => this.redrawAll());
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.el.setAttribute('aria-hidden', 'true');
    this.resizeObserver?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.cancelPendingRequests(true);
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.openState = false;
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
      window.clearTimeout(this.anomDebounceTimer);
      this.anomDebounceTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.anomAbortCtrl?.abort();
    this.anomAbortCtrl = null;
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
      <div class="mlps-card" role="dialog" aria-modal="true" aria-label="ML Phase-Space and Bayesian Anomaly Studio">
        <div class="mlps-header">
          <div class="mlps-title-wrap">
            <span class="mlps-title-icon">${iconSvg('scatter', 16)}</span>
            <div>
              <h2 class="mlps-title">ML Phase-Space &amp; Bayesian Anomaly Studio</h2>
              <p class="mlps-subtitle">${formatMathHtml('Unsupervised phase clustering ($k$-Means++, GMM EM, DBSCAN) | Exact Jacobi PCA & Diffusion Manifold | Hogg+10 Bayesian Outliers')}</p>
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
            <button type="button" class="mlps-close-btn" data-action="close" aria-label="Close ML Phase-Space Studio">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="mlps-control-bar">
          <div class="mlps-ctrl-group" role="group" aria-label="Clustering algorithm">
            <span class="mlps-ctrl-label">Algorithm</span>
            <div class="mlps-seg-group">
              <button type="button" class="mlps-seg active" data-algo="k_means">k-Means++</button>
              <button type="button" class="mlps-seg" data-algo="gmm">GMM (BIC)</button>
              <button type="button" class="mlps-seg" data-algo="dbscan">DBSCAN</button>
            </div>
          </div>

          <div class="mlps-ctrl-group" role="group" aria-label="Embedding projection">
            <span class="mlps-ctrl-label">Embedding</span>
            <div class="mlps-seg-group">
              <button type="button" class="mlps-seg active" data-embed="pca">PCA Biplot</button>
              <button type="button" class="mlps-seg" data-embed="manifold">Manifold</button>
              <button type="button" class="mlps-seg" data-embed="nh_t">${formatMathHtml('$n_{\\rm H}\\text{--}T$')}</button>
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
              <canvas role="img" class="mlps-canvas" data-slot="scatter-canvas" aria-label="Ml Phase Space scatter plot"></canvas>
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
              <div class="mlps-seg-group mlps-seg-sm">
                <button type="button" class="mlps-seg active" data-diag="selection">Model Curve</button>
                <button type="button" class="mlps-seg" data-diag="pca_biplot">PCA Scree &amp; Biplot</button>
                <button type="button" class="mlps-seg" data-diag="anomaly_pdf">Outlier PDF</button>
              </div>
            </div>
            <div class="mlps-canvas-wrap">
              <canvas role="img" class="mlps-canvas" data-slot="diag-canvas" aria-label="Ml Phase Space diag plot"></canvas>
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
              <table class="mlps-table">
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
              <table class="mlps-table">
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
          <span class="mlps-footer-note">${formatMathHtml('100% Pure-Rust Rayon Engine | Features: $\\log n_{\\rm H}, \\log T, Z/Z_\\odot, r/R_{200}, v_r, v_{\\rm rot}, P_{\\rm th}, t_{\\rm cool}/t_{\\rm ff}, |B|$')}</span>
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
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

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
        const next = btn.dataset.algo as MlAlgorithmId;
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
        const next = btn.dataset.embed as MlEmbeddingView;
        if (next === this.embeddingView) return;
        uisfx.play('select');
        this.embeddingView = next;
        this.syncControlStates();
        this.drawScatter();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-diag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.diag as MlDiagTabId;
        if (next === this.diagTab) return;
        uisfx.play('select');
        this.diagTab = next;
        this.syncControlStates();
        this.drawDiagnostics();
      });
    });

    this.presetSelectEl.addEventListener('change', () => {
      uisfx.play('select');
      this.preset = this.presetSelectEl.value as MlDatasetPresetId;
      this.selectedClusterId = null;
      this.selectedAnomalyIdx = null;
      void this.runClusterAnalysis();
    });

    this.kSelectEl.addEventListener('change', () => {
      uisfx.play('select');
      const v = this.kSelectEl.value;
      this.kChoice = v === 'auto' ? 'auto' : Math.max(2, Math.min(8, Number(v) || 3));
      void this.runClusterAnalysis();
    });

    this.scalingSelectEl.addEventListener('change', () => {
      uisfx.play('select');
      this.scaling = this.scalingSelectEl.value as MlScalingMode;
      void this.runClusterAnalysis();
    });

    this.biplotToggleEl.addEventListener('change', () => {
      this.showBiplotArrows = this.biplotToggleEl.checked;
      this.drawScatter();
    });

    this.priorSliderEl.addEventListener('input', () => {
      const val = Number(this.priorSliderEl.value);
      if (Number.isFinite(val)) {
        this.outlierPrior = val;
        this.priorReadoutEl.textContent = val.toFixed(2);
        if (this.anomDebounceTimer !== null) window.clearTimeout(this.anomDebounceTimer);
        this.anomDebounceTimer = window.setTimeout(() => {
          this.anomDebounceTimer = null;
          void this.refreshAnomaliesOnly();
        }, 120);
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
      if (hit === null || !this.result) return;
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

    this.resizeObserver = new ResizeObserver(() => {
      if (this.openState) this.redrawAll();
    });
    this._roTargetEl = this.scatterCanvas.parentElement!;
    this.resizeObserver.observe(this.diagCanvas.parentElement!);
  }

  private syncControlStates(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-algo]').forEach((b) => {
      b.classList.toggle('active', b.dataset.algo === this.algorithm);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-embed]').forEach((b) => {
      b.classList.toggle('active', b.dataset.embed === this.embeddingView);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-diag]').forEach((b) => {
      b.classList.toggle('active', b.dataset.diag === this.diagTab);
    });
    this.kSelectEl.disabled = this.algorithm === 'dbscan';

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
    if (this.biplotToggleEl.parentElement) {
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
    return {
      object_id: obj.id,
      scale: obj.scale,
      suite: obj.suite,
      box_size_kpc: obj.boxSize * toKpc,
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
        throw new Error(`Cluster API returned HTTP ${clusterResp.status}`);
      }
      const data = (await clusterResp.json()) as MlClusterResult;
      const anomData = anomResp.ok ? ((await anomResp.json()) as MlAnomalyResult) : null;
      if (ctrl.signal.aborted) return;

      this.result = data;
      this.anomalyResult = anomData;
      this.loading = false;
      this.syncControlStates();
      this.renderKpis();
      this.renderClusterTable();
      this.renderAnomalyTable();
      this.redrawAll();
      this.statusTextEl.textContent = `Completed in ${data.elapsed_ms.toFixed(1)} ms | ${data.n_samples} gas cells | ${data.chosen_k} clusters | ${data.flagged_anomaly_count} anomalies`;
    } catch (err) {
      if (ctrl.signal.aborted) return;
      this.loading = false;
      this.errorMsg = err instanceof Error ? err.message : 'ML analysis failed';
      this.statusTextEl.textContent = `Error: ${this.errorMsg}`;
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
          outlier_prior: this.outlierPrior,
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
      if (ctrl.signal.aborted || seq !== this.anomReqSeq) return;
      this.anomalyResult = anom;
      // Sync live per-point probabilities into scatter points
      if (this.result && anom.per_point_outlier_prob.length === this.result.points.length) {
        let flagged = 0;
        for (let i = 0; i < this.result.points.length; i++) {
          const p = anom.per_point_outlier_prob[i];
          const iso = anom.per_point_isolation_score[i];
          this.result.points[i].bayesian_outlier_prob = p;
          this.result.points[i].isolation_score = iso;
          this.result.points[i].sigma_deviation = anom.per_point_sigma[i];
          const fl = p >= 0.5 || iso >= 0.68;
          this.result.points[i].is_flagged_anomaly = fl;
          if (fl) flagged++;
        }
        this.result.top_anomalies = anom.top_anomalies;
        this.result.flagged_anomaly_count = flagged;
        this.result.outlier_prior = this.outlierPrior;
      }
      this.renderKpis();
      this.renderAnomalyTable();
      this.redrawAll();
      this.statusTextEl.textContent = `Updated Bayesian outlier prior (eps_out = ${this.outlierPrior.toFixed(2)}) in ${anom.elapsed_ms.toFixed(1)} ms | ${anom.flagged_count} flagged`;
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
    try {
      const resp = await fetch(`${API_BASE}/api/ml/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          result: this.result,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();
      const blob = new Blob([text], {
        type: format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = format === 'csv' ? 'halosight_ml_phase_space.csv' : 'halosight_ml_phase_space_apj.tex';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.opts.onNotify?.(
        format === 'csv' ? 'Exported ML Phase-Space CSV' : 'Exported ApJ LaTeX deluxetable*',
        `${this.result.chosen_k} clusters | ${this.result.n_samples} cells`,
      );
    } catch (err) {
      this.opts.onNotify?.('Export failed', err instanceof Error ? err.message : 'Unknown error');
    }
  }

  private highlightClusterIn3d(cluster: ClusterAstrophysicsSummary): void {
    const obj = this.opts.getActiveObject?.() ?? store.get().activeObject;
    const toKpc = obj ? (obj.unit === 'Mpc' ? 1000 : obj.unit === 'pc' ? 0.001 : 1) : 1;
    const ctx = obj
      ? {
          objectId: obj.id,
          scale: obj.scale,
          suite: obj.suite,
          boxSizeKpc: obj.boxSize * toKpc,
        }
      : undefined;

    selectionStore.setCombineMode('new');
    const usePoly = cluster.hull_nh_t && cluster.hull_nh_t.length >= 3;
    const [xMin, xMax, yMin, yMax] = cluster.phase_box_nh_t;
    const label = cluster.is_noise
      ? 'ML Outliers'
      : `ML C${cluster.cluster_id + 1}: ${cluster.phase_label}`;

    if (usePoly) {
      selectionStore.addPredicateBrush(
        {
          kind: 'polygon2d',
          x_field: 'log10_nh',
          y_field: 'log10_t',
          vertices: cluster.hull_nh_t,
        },
        { name: label, origin: 'phase', context: ctx },
      );
    } else {
      selectionStore.addPredicateBrush(
        {
          kind: 'box2d',
          x_field: 'log10_nh',
          y_field: 'log10_t',
          x_min: xMin,
          x_max: xMax,
          y_min: yMin,
          y_max: yMax,
        },
        { name: label, origin: 'phase', context: ctx },
      );
    }
    selectionStore.setHighlight3dMode('dim');
    this.highlighted3dClusterId = cluster.cluster_id;
    this.selectedClusterId = cluster.cluster_id;
    this.clear3dBtnEl.hidden = false;
    this.renderClusterTable();
    this.drawScatter();
    this.opts.onNotify?.(
      `Highlighted ${label} in 3D`,
      `f_M = ${(cluster.mass_fraction * 100).toFixed(1)}% | log T = ${cluster.median_log10_t.toFixed(2)}`,
    );
  }

  private focusAnomalyIn3d(anom: RankedAnomalyRecord): void {
    this.selectedAnomalyIdx = anom.sample_idx;
    this.renderAnomalyTable();
    this.drawScatter();

    // Compute normalized impact parameter & orientation to aim 3D sightline through anomaly
    const rvir = Math.max(1.0, this.result?.rvir_kpc ?? 200.0);
    const halfBox = rvir * 1.1;
    const bKpc = Math.hypot(anom.x_kpc, anom.y_kpc);
    const impactB = Math.max(0.02, Math.min(0.95, bKpc / halfBox));
    const azDeg = ((Math.atan2(anom.y_kpc, anom.x_kpc) * 180) / Math.PI + 360) % 360;
    const r3d = Math.max(1e-3, Math.hypot(anom.x_kpc, anom.y_kpc, anom.z_kpc));
    const incDeg = Math.max(5, Math.min(175, (Math.acos(Math.max(-1, Math.min(1, anom.z_kpc / r3d))) * 180) / Math.PI));

    store.updateRay({
      impactB: Number(impactB.toFixed(3)),
      azimuthDeg: Math.round(azDeg),
      inclinationDeg: Math.round(incDeg),
      custom: true,
    });

    // Also highlight a tight phase-space box around the anomaly in 3D selection
    const obj = this.opts.getActiveObject?.() ?? store.get().activeObject;
    const toKpc = obj ? (obj.unit === 'Mpc' ? 1000 : obj.unit === 'pc' ? 0.001 : 1) : 1;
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
        context: obj
          ? { objectId: obj.id, scale: obj.scale, suite: obj.suite, boxSizeKpc: obj.boxSize * toKpc }
          : undefined,
      },
    );
    this.clear3dBtnEl.hidden = false;
    this.opts.onNotify?.(
      `Focused Anomaly #${anom.rank} in 3D`,
      `(${anom.x_kpc.toFixed(1)}, ${anom.y_kpc.toFixed(1)}, ${anom.z_kpc.toFixed(1)}) kpc | p_out = ${anom.bayesian_outlier_prob.toFixed(3)}`,
    );
  }

  private renderKpis(): void {
    const r = this.result;
    if (!r) {
      this.kpiStripEl.innerHTML = '';
      return;
    }
    const var2 = (r.pca.cumulative_variance_ratio[1] ?? r.pca.cumulative_variance_ratio[0] ?? 0) * 100;
    const maxP = r.top_anomalies[0]?.bayesian_outlier_prob ?? 0;
    const algoMetricHtml =
      r.algorithm === 'dbscan'
        ? `<span class="mlps-kpi-val mono">${formatMathHtml(`$\\epsilon = ${r.dbscan_eps.toFixed(2)}$`)} | ${r.dbscan_noise_count} noise</span>`
        : r.algorithm === 'gmm'
          ? `<span class="mlps-kpi-val mono">BIC ${r.gmm_bic.toFixed(0)} | opt k=${r.optimal_k_bic}</span>`
          : `<span class="mlps-kpi-val mono">CH ${r.calinski_harabasz.toFixed(0)} | opt k=${r.optimal_k_silhouette}</span>`;

    this.kpiStripEl.innerHTML = `
      <div class="mlps-kpi">
        <span class="mlps-kpi-lbl">Source</span>
        <span class="mlps-kpi-val">${escapeHtml(r.source_label)}</span>
      </div>
      <div class="mlps-kpi">
        <span class="mlps-kpi-lbl">Clusters &amp; Silhouette</span>
        <span class="mlps-kpi-val mono">k = ${r.chosen_k} | S = ${r.silhouette_score.toFixed(3)}</span>
      </div>
      <div class="mlps-kpi">
        <span class="mlps-kpi-lbl">Model Criterion</span>
        ${algoMetricHtml}
      </div>
      <div class="mlps-kpi">
        <span class="mlps-kpi-lbl">PCA PC1+PC2 Variance</span>
        <span class="mlps-kpi-val mono">${var2.toFixed(1)}%</span>
      </div>
      <div class="mlps-kpi mlps-kpi-warn">
        <span class="mlps-kpi-lbl">Bayesian Outliers</span>
        <span class="mlps-kpi-val mono">${r.flagged_anomaly_count} flagged | max ${formatMathHtml(`$p_{\\rm out} = ${maxP.toFixed(3)}$`)}</span>
      </div>
    `;
  }

  private renderClusterTable(): void {
    const r = this.result;
    if (!r) {
      this.clusterTbodyEl.innerHTML = '<tr><td colspan="8" class="mlps-empty">Running clustering...</td></tr>';
      return;
    }
    const light = isLightTheme();
    this.clusterTbodyEl.innerHTML = r.clusters
      .map((c) => {
        const col = clusterColor(c.cluster_id, light);
        const idTag = c.is_noise ? 'Noise' : `C${c.cluster_id + 1}`;
        const isSel = this.selectedClusterId === c.cluster_id;
        const isHi3d = this.highlighted3dClusterId === c.cluster_id;
        return `
          <tr class="mlps-row ${isSel ? 'selected' : ''}" data-cluster-row="${c.cluster_id}">
            <td>
              <span class="mlps-cluster-cell">
                <span class="mlps-swatch" style="background:${col}"></span>
                <span class="mlps-cid mono">${idTag}</span>
                <span class="mlps-phase-name">${escapeHtml(c.phase_label)}</span>
              </span>
            </td>
            <td class="num mono">${c.count}</td>
            <td class="num mono">${(c.mass_fraction * 100).toFixed(1)}%</td>
            <td class="num mono">${fmtNum(c.median_log10_nh, 2)}</td>
            <td class="num mono">${fmtNum(c.median_log10_t, 2)}</td>
            <td class="num mono">${fmtNum(c.median_z_zsun, 2)}</td>
            <td class="num mono">${fmtSigned(c.median_vr_kms, 0)}</td>
            <td class="act">
              <button type="button" class="mlps-btn-3d ${isHi3d ? 'active' : ''}" data-hi3d="${c.cluster_id}">
                ${isHi3d ? 'Highlighted' : 'Highlight 3D'}
              </button>
            </td>
          </tr>
        `;
      })
      .join('');

    this.clusterTbodyEl.querySelectorAll<HTMLTableRowElement>('[data-cluster-row]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        const cid = Number(row.dataset.clusterRow);
        uisfx.play('click');
        this.selectedClusterId = this.selectedClusterId === cid ? null : cid;
        this.renderClusterTable();
        this.drawScatter();
      });
    });

    this.clusterTbodyEl.querySelectorAll<HTMLButtonElement>('[data-hi3d]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cid = Number(btn.dataset.hi3d);
        const cluster = r.clusters.find((c) => c.cluster_id === cid);
        if (cluster) {
          uisfx.play('select');
          this.highlightClusterIn3d(cluster);
        }
      });
    });
  }

  private renderAnomalyTable(): void {
    const anomalies = this.anomalyResult?.top_anomalies ?? this.result?.top_anomalies ?? [];
    if (anomalies.length === 0) {
      this.anomalyTbodyEl.innerHTML = '<tr><td colspan="7" class="mlps-empty">No ranked anomalies yet.</td></tr>';
      return;
    }
    this.anomalyTbodyEl.innerHTML = anomalies
      .slice(0, 20)
      .map((a) => {
        const isSel = this.selectedAnomalyIdx === a.sample_idx;
        const sevClass =
          a.bayesian_outlier_prob >= 0.8
            ? 'mlps-prob-hi'
            : a.bayesian_outlier_prob >= 0.5
              ? 'mlps-prob-med'
              : 'mlps-prob-lo';
        return `
          <tr class="mlps-row ${isSel ? 'selected' : ''}" data-anom-row="${a.sample_idx}">
            <td class="mono">#${a.rank}</td>
            <td>
              <span class="mlps-reason-pill">${escapeHtml(a.reason_tag)}</span>
            </td>
            <td class="num mono"><span class="mlps-prob-pill ${sevClass}">${a.bayesian_outlier_prob.toFixed(3)}</span></td>
            <td class="num mono">${a.isolation_score.toFixed(3)}</td>
            <td class="num mono">${a.sigma_deviation.toFixed(1)}</td>
            <td class="num mono mlps-pos-cell">(${a.x_kpc.toFixed(0)}, ${a.y_kpc.toFixed(0)}, ${a.z_kpc.toFixed(0)})</td>
            <td class="act">
              <button type="button" class="mlps-btn-3d" data-focus-anom="${a.sample_idx}">Focus 3D</button>
            </td>
          </tr>
        `;
      })
      .join('');

    this.anomalyTbodyEl.querySelectorAll<HTMLTableRowElement>('[data-anom-row]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        const idx = Number(row.dataset.anomRow);
        uisfx.play('click');
        this.selectedAnomalyIdx = this.selectedAnomalyIdx === idx ? null : idx;
        this.renderAnomalyTable();
        this.drawScatter();
      });
    });

    this.anomalyTbodyEl.querySelectorAll<HTMLButtonElement>('[data-focus-anom]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.focusAnom);
        const rec = anomalies.find((a) => a.sample_idx === idx);
        if (rec) {
          uisfx.play('select');
          this.focusAnomalyIn3d(rec);
        }
      });
    });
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
    if (!this.result) return null;
    const rect = this.scatterCanvas.getBoundingClientRect();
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
    if (!this.result || this.hoveredPointIdx === null) {
      this.hoverBarEl.textContent =
        'Hover any gas parcel to inspect phase coordinates, cluster membership, and Bayesian outlier probability.';
      return;
    }
    const pt = this.result.points[this.hoveredPointIdx];
    if (!pt) return;
    const cl = this.result.clusters.find((c) => c.cluster_id === pt.cluster_id);
    const cidLabel = pt.cluster_id < 0 ? 'Noise' : `C${pt.cluster_id + 1}`;
    const phase = cl ? cl.phase_label : 'Phase Parcel';
    this.hoverBarEl.innerHTML = formatMathHtml(
      `${cidLabel} (${escapeHtml(phase)}) | $\\log n_{\\rm H} = ${pt.log10_nh.toFixed(2)}$ | $\\log T = ${pt.log10_t.toFixed(2)}$ | $Z = ${pt.z_zsun.toFixed(2)}\\,Z_\\odot$ | $v_r = ${fmtSigned(pt.vr_kms, 0)}\\,\\mathrm{km\\,s^{-1}}$ | $p_{\\rm out} = ${pt.bayesian_outlier_prob.toFixed(3)}$ | $s_{\\rm iso} = ${pt.isolation_score.toFixed(3)}$`,
    );
  }

  private sizeCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    const parent = canvas.parentElement;
    if (!parent) return null;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width));
    const h = Math.max(180, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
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
    if (!r || r.points.length === 0) {
      ctx.fillStyle = textMuted;
      ctx.font = `500 12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(this.loading ? 'Computing phase-space embedding...' : 'No data loaded', w * 0.5, h * 0.5);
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
      if (vx < xMin) xMin = vx;
      if (vx > xMax) xMax = vx;
      if (vy < yMin) yMin = vy;
      if (vy > yMax) yMax = vy;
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

    // 1. Cluster convex hulls
    for (const c of r.clusters) {
      if (c.is_noise) continue;
      const hull = this.clusterHull(c);
      if (hull.length < 3) continue;
      const col = clusterColor(c.cluster_id, light);
      const dimmed = this.selectedClusterId !== null && this.selectedClusterId !== c.cluster_id;
      ctx.beginPath();
      hull.forEach(([hx, hy], idx) => {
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
    if (this.embeddingView === 'pca' && this.showBiplotArrows && r.pca.loadings.length > 0) {
      const ox = toX(0);
      const oy = toY(0);
      const arrowScale = Math.min(plotW, plotH) * 0.28;
      const maxLen = Math.max(
        0.1,
        ...r.pca.loadings.map((l) => Math.hypot(l.pc1, l.pc2)),
      );
      const arrowCol = light ? 'rgba(154,101,8,0.82)' : 'rgba(242,207,128,0.84)';
      ctx.strokeStyle = arrowCol;
      ctx.fillStyle = arrowCol;
      ctx.lineWidth = 1.3;

      for (const l of r.pca.loadings) {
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
    for (const c of r.clusters) {
      if (c.is_noise) continue;
      const [cx, cy] = this.clusterCentroid(c);
      const px = toX(cx);
      const py = toY(cy);
      const col = clusterColor(c.cluster_id, light);
      const tag = `C${c.cluster_id + 1}`;
      ctx.fillStyle = light ? 'rgba(252,252,249,0.92)' : 'rgba(11,13,18,0.90)';
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(px - 14, py - 9, 28, 18, 5);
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

    // 6. Hovered point highlight ring
    if (this.hoveredPointIdx !== null) {
      const pt = r.points[this.hoveredPointIdx];
      if (pt) {
        const [vx, vy] = this.pointCoords(pt);
        const px = toX(vx);
        const py = toY(vy);
        ctx.strokeStyle = textMain;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(px, py, 6.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    ctx.restore();

    // Axis titles using publication math (drawMathText native shorthand)
    const pc1Pct = ((r.pca.explained_variance_ratio[0] ?? 0) * 100).toFixed(1);
    const pc2Pct = ((r.pca.explained_variance_ratio[1] ?? 0) * 100).toFixed(1);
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
    ctx.roundRect(legX, legY, legW, legH, 5);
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
      ctx.fillText('Awaiting ML diagnostics...', w * 0.5, h * 0.5);
      return;
    }

    if (this.diagTab === 'selection') {
      if (r.algorithm === 'dbscan' && r.dbscan_k_distances.length > 1) {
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
    if (sweep.length === 0) return;

    const padL = 56;
    const padR = 54;
    const padT = 28;
    const padB = 36;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);

    const grid = light ? 'rgba(17,19,24,0.08)' : 'rgba(255,255,255,0.07)';
    const axis = light ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.22)';
    const textMain = light ? '#111318' : '#f1f5f9';
    const textMuted = light ? '#4b5563' : '#94a3b8';
    const primaryCol = light ? '#9a6508' : '#f59e0b';
    const secondaryCol = light ? '#0284c7' : '#38bdf8';

    const isGmm = r.algorithm === 'gmm';
    const y1Vals = sweep.map((p) => (isGmm ? p.bic : p.silhouette));
    const y2Vals = sweep.map((p) => (isGmm ? p.aic : p.inertia));

    const y1Min = Math.min(...y1Vals);
    const y1Max = Math.max(...y1Vals);
    const y1Pad = Math.max(1e-3, (y1Max - y1Min) * 0.14);
    const y1Lo = y1Min - y1Pad;
    const y1Hi = y1Max + y1Pad;

    const y2Min = Math.min(...y2Vals);
    const y2Max = Math.max(...y2Vals);
    const y2Pad = Math.max(1e-3, (y2Max - y2Min) * 0.14);
    const y2Lo = y2Min - y2Pad;
    const y2Hi = y2Max + y2Pad;

    const kMin = sweep[0].k;
    const kMax = sweep[sweep.length - 1].k;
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
    const activeX = toX(r.chosen_k);
    ctx.strokeStyle = hexToRgba(primaryCol, 0.45);
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(activeX, padT);
    ctx.lineTo(activeX, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    // Secondary curve (AIC or Inertia)
    ctx.strokeStyle = secondaryCol;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    sweep.forEach((p, idx) => {
      const px = toX(p.k);
      const py = toY2(y2Vals[idx]);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Primary curve (BIC or Silhouette)
    ctx.strokeStyle = primaryCol;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    sweep.forEach((p, idx) => {
      const px = toX(p.k);
      const py = toY1(y1Vals[idx]);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Points & optimal highlight
    const optK = isGmm ? r.optimal_k_bic : r.optimal_k_silhouette;
    sweep.forEach((p, idx) => {
      const px = toX(p.k);
      const py1 = toY1(y1Vals[idx]);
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
        ? `GMM BIC / AIC (opt k_BIC = ${r.optimal_k_bic})`
        : `k-Means++ Curve (opt k* = ${r.optimal_k_silhouette})`,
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
    const yMax = Math.max(1.0, kd[kd.length - 1] * 1.08);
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
    kd.forEach((v, idx) => {
      const px = toX(idx);
      const py = toY(v);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Automatic Kneedle elbow marker
    const ex = toX(r.dbscan_elbow_index);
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

    drawMathText(
      ctx,
      `DBSCAN Auto-Elbow (ε* = ${r.dbscan_eps.toFixed(2)}, MinPts = ${r.dbscan_min_pts}, Noise = ${r.dbscan_noise_count})`,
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
    const evr = r.pca.explained_variance_ratio;
    const cum = r.pca.cumulative_variance_ratio;
    const textMain = light ? '#111318' : '#f1f5f9';
    const textMuted = light ? '#4b5563' : '#94a3b8';
    const axis = light ? 'rgba(17,19,24,0.24)' : 'rgba(255,255,255,0.20)';
    const barCol = light ? '#0284c7' : '#38bdf8';
    const cumCol = light ? '#9a6508' : '#f59e0b';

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
      const bh = evr[i] * sH;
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
    for (let i = 0; i < nBars; i++) {
      const cx = padL + (i + 0.5) * step;
      const cy = padT + (1 - cum[i]) * sH;
      if (i === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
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

    const maxNorm = Math.max(0.1, ...r.pca.loadings.map((l) => Math.hypot(l.pc1, l.pc2)));
    for (const l of r.pca.loadings) {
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

    if (!anom || anom.prob_hist_counts.length === 0) {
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
    const maxLog = Math.max(
      1,
      ...anom.prob_hist_counts.map((c) => Math.log10(c + 1)),
      ...anom.score_hist_counts.map((c) => Math.log10(c + 1)),
    );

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
      const hIso = (Math.log10(anom.score_hist_counts[b] + 1) / maxLog) * plotH;
      const hBay = (Math.log10(anom.prob_hist_counts[b] + 1) / maxLog) * plotH;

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
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
