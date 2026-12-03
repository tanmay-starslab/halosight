import { API_BASE } from '../api/client';
import { escapeCsvCell, triggerBlobDownload } from '../lib/exportUtils';
import { store } from '../state/store';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { uisfx } from '../utils/uisfx';
import { volumeDecodeClient } from '../workers/volumeDecodeClient';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { escapeHtml } from '../utils/mathFormat';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { bindRovingTablist } from '../lib/rovingTablist';
export type PerfTabId = 'telemetry' | 'benchmarks' | 'memory' | 'hdf5';

interface ActiveSnapshotPerf {
  loaded: boolean;
  name: string;
  source: string;
  num_cells: number;
  star_particles: number;
  has_bfield: boolean;
  gas_buffers_mb: number;
  spatial_index_mb: number;
  estimated_ram_mb: number;
  kdtree_build_ms: number | null;
}

interface CacheBucketPerf {
  name: string;
  entries: number;
  used_mb: number;
  max_mb: number | null;
  hits: number;
  misses: number;
  evictions: number;
  hit_rate_pct: number;
}

interface MemoryBreakdownPerf {
  snapshot_gas_mb: number;
  spatial_index_mb: number;
  object_cache_mb: number;
  local_viz_cache_mb: number;
  runtime_other_mb: number;
  total_rss_mb: number;
  peak_rss_mb: number | null;
}

interface EndpointFamilyLatency {
  family: string;
  label: string;
  count: number;
  window_samples: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
  mean_ms: number;
  recent_ms: number[];
}

interface PerfTelemetryResponse {
  process_rss_mb: number;
  process_peak_rss_mb: number | null;
  rss_source: string;
  rayon_threads: number;
  cpu_cores: number;
  uptime_sec: number;
  engine_version: string;
  active_snapshot: ActiveSnapshotPerf;
  caches: CacheBucketPerf[];
  memory_breakdown: MemoryBreakdownPerf;
  total_tracked_requests: number;
  total_raycasts: number;
  total_voxelizations: number;
  last_raycast_ms: number | null;
  last_voigt_ms: number | null;
  last_voxelize_ms: number | null;
  endpoint_latencies: EndpointFamilyLatency[];
}

interface BenchmarkStage {
  id: string;
  name: string;
  category: string;
  accelerated_ms: number;
  baseline_ms: number;
  speedup_x: number;
  throughput_value: number;
  throughput_unit: string;
  detail: string;
}

interface BenchmarkReport {
  n_cells: number;
  rayon_threads: number;
  total_elapsed_ms: number;
  geometric_speedup_x: number;
  bvh_nodes: number;
  bvh_depth: number;
  bvh_memory_kb: number;
  verification_passed: boolean;
  max_projection_rel_diff: number;
  missed_ray_cells: number;
  stages: BenchmarkStage[];
}

interface SvoBenchmarkReport {
  source_label: string;
  snapshot_cells: number;
  field: string;
  max_depth: number;
  brick_size: number;
  padded_brick_size: number;
  effective_uniform_dim: number;
  rayon_threads: number;
  octree_build_ms: number;
  brick_build_ms: number;
  brick_mcells_per_sec: number;
  sampled_bricks: number;
  voxels_per_brick: number;
  total_voxels_built: number;
  total_nodes: number;
  total_leaf_bricks: number;
  active_leaf_bricks: number;
  empty_leaf_bricks: number;
  empty_space_skip_fraction: number;
  empty_space_skip_pct: number;
  dense_equivalent_mb: number;
  svo_sparse_mb: number;
  memory_compression_ratio: number;
  ray_count: number;
  sightline_traversal_us: number;
  dense_traversal_us: number;
  traversal_speedup_x: number;
  svo_voxel_samples: number;
  dense_voxel_samples: number;
  ray_nodes_visited: number;
  ray_nodes_skipped: number;
  column_density_rel_diff: number;
  total_elapsed_ms: number;
}

interface FieldRamPlan {
  field: string;
  hdf5_dataset: string;
  dtype: string;
  components: number;
  bytes_per_cell: number;
  included: boolean;
  full_ram_mb: number;
  streamed_ram_mb: number;
}

interface Hdf5StreamingPlan {
  dataset_name: string;
  source_kind: string;
  sim_code: string;
  format: string;
  shard_count: number;
  total_disk_gb: number;
  estimated_total_cells: number;
  target_loaded_cells: number;
  subbox_fraction: number;
  ram_budget_mb: number;
  optimal_chunk_cells: number;
  stride_step: number;
  estimated_chunks: number;
  full_load_ram_mb: number;
  streaming_peak_ram_mb: number;
  ram_savings_pct: number;
  first_frame_speedup_x: number;
  recommended_mode: string;
  inspect_ms: number;
  fields: FieldRamPlan[];
  notes: string[];
}

export interface PerfProfilerModalOptions {
  onToggleCompactHud?: () => void;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface ClientGpuCapabilities {
  webgpu: boolean;
  webgl2: boolean;
  renderer: string;
  dpr: number;
  hwConcurrency: number;
  jsHeapMb: number | null;
}

const STYLE_ID = 'cgs-perf-profiler-styles';

const PLANNER_FIELDS = [
  { key: 'coordinates', label: 'Coordinates (3D)', locked: true },
  { key: 'density', label: 'Density', locked: false },
  { key: 'temperature', label: 'Temp / U + Ne', locked: false },
  { key: 'metallicity', label: 'Metallicity', locked: false },
  { key: 'masses', label: 'Masses + Hsml', locked: false },
  { key: 'velocities', label: 'Velocities (3D)', locked: false },
  { key: 'bfield', label: 'B-Field (3D)', locked: false },
  { key: 'sfr', label: 'SFR + Dust', locked: false },
  { key: 'stars', label: 'PartType4 Stars', locked: false },
] as const;

function isLightTheme(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'light'
  );
}

function paletteTokens() {
  const light = isLightTheme();
  return {
    light,
    bg: light ? '#f8f8f5' : '#0b0c10',
    panelBg: light ? '#ffffff' : '#13151c',
    text: light ? '#111318' : '#f4f5f7',
    muted: light ? '#3f4552' : '#aeb6c5',
    grid: light ? 'rgba(17, 19, 24, 0.11)' : 'rgba(255, 255, 255, 0.09)',
    border: light ? 'rgba(17, 19, 24, 0.22)' : 'rgba(255, 255, 255, 0.16)',
    gold: light ? '#8c5600' : '#eab308',
    goldSoft: light ? 'rgba(140, 86, 0, 0.22)' : 'rgba(234, 179, 8, 0.26)',
    blue: light ? '#0b5cad' : '#38bdf8',
    emerald: light ? '#0f6b33' : '#4ade80',
    violet: light ? '#6d28d9' : '#a78bfa',
    coral: light ? '#b91c1c' : '#fb7185',
    slate: light ? '#475569' : '#94a3b8',
  };
}

function probeClientCapabilities(): ClientGpuCapabilities {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const webgpu = Boolean(nav && 'gpu' in nav && (nav as Navigator & { gpu?: unknown }).gpu);
  let webgl2 = false;
  let renderer = 'Unavailable';
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (gl) {
      webgl2 = gl instanceof WebGL2RenderingContext;
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const raw = dbg
        ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER);
      if (typeof raw === 'string' && raw.trim()) {
        renderer = raw.trim().slice(0, 48);
      } else {
        renderer = webgl2 ? 'WebGL2 Hardware' : 'WebGL1';
      }
      const lose = gl.getExtension('WEBGL_lose_context');
      lose?.loseContext?.();
    }
  } catch {
    renderer = 'Headless / No WebGL';
  }
  const perfMem = (
    performance as Performance & { memory?: { usedJSHeapSize?: number } }
  ).memory;
  const jsHeapMb =
    perfMem && typeof perfMem.usedJSHeapSize === 'number'
      ? Math.round((perfMem.usedJSHeapSize / (1024 * 1024)) * 10) / 10
      : null;

  return {
    webgpu,
    webgl2,
    renderer,
    dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    hwConcurrency: nav?.hardwareConcurrency ?? 1,
    jsHeapMb,
  };
}

function formatUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function ensurePerfProfilerStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .pp-backdrop {
      z-index: var(--z-modal, 200);
    }
    .pp-card {
      width: min(96vw, 1280px);
      height: min(91vh, 840px);
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-modal);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
      transform: translateY(8px) scale(0.99);
      opacity: 0;
      transition: transform 0.2s var(--ease-flow), opacity 0.2s var(--ease-flow);
    }
    .modal-backdrop.open .pp-card {
      transform: translateY(0) scale(1);
      opacity: 1;
    }
    .pp-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 13px 18px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-shrink: 0;
    }
    .pp-head-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .pp-title {
      font-size: 15px;
      font-weight: 650;
      letter-spacing: -0.01em;
      color: var(--text-primary);
      white-space: nowrap;
    }
    .pp-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .pp-badge.is-ok {
      border-color: var(--emerald);
      color: var(--emerald);
    }
    .pp-badge.is-gold {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .pp-head-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .pp-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 11px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-size: 12px;
      font-weight: 560;
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    .pp-btn:hover:not(:disabled) {
      background: var(--bg-hover);
      border-color: var(--accent-border);
    }
    .pp-btn:disabled {
      opacity: 0.52;
      cursor: not-allowed;
    }
    .pp-btn.is-primary {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
      font-weight: 640;
    }
    .pp-btn.is-active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .pp-tabs {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 8px 18px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      flex-shrink: 0;
      overflow-x: auto;
    }
    .pp-tab {
      padding: 6px 13px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 12.5px;
      font-weight: 560;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    }
    .pp-tab:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .pp-tab.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
      font-weight: 640;
    }
    .pp-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 16px 18px 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .pp-panel {
      display: none;
      flex-direction: column;
      gap: 14px;
    }
    .pp-panel.active {
      display: flex;
    }
    .pp-kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 900px) {
      .pp-kpi-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .pp-kpi {
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      padding: 11px 13px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .pp-kpi-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
    }
    .pp-kpi-val {
      font-size: 20px;
      font-weight: 700;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      line-height: 1.2;
    }
    .pp-kpi-sub {
      font-size: 11.5px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
    }
    .pp-section {
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      padding: 13px 15px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .pp-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .pp-section-title {
      font-size: 13px;
      font-weight: 640;
      color: var(--text-primary);
    }
    .pp-section-sub {
      font-size: 11.5px;
      color: var(--text-muted);
    }
    .pp-two-col {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    @media (max-width: 960px) {
      .pp-two-col {
        grid-template-columns: 1fr;
      }
    }
    .pp-canvas-wrap {
      width: 100%;
      position: relative;
      border-radius: 8px;
      overflow: hidden;
      border: 1px solid var(--border-hairline);
      background: var(--canvas-bg);
    }
    .pp-canvas {
      display: block;
      width: 100%;
      height: 240px;
    }
    .pp-canvas.tall {
      height: 270px;
    }
    .pp-caps-row {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      align-items: center;
    }
    .pp-cap-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 560;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
    }
    .pp-cap-pill strong {
      color: var(--text-primary);
      font-weight: 650;
    }
    .pp-cap-pill.ok {
      border-color: var(--emerald);
    }
    .pp-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .pp-btn-group {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .pp-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .pp-table th {
      text-align: left;
      padding: 7px 9px;
      font-size: 11px;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--text-muted);
      border-bottom: 1px solid var(--border-strong);
    }
    .pp-table td {
      padding: 7px 9px;
      border-bottom: 1px solid var(--border-hairline);
      color: var(--text-primary);
    }
    .pp-table tr:last-child td {
      border-bottom: none;
    }
    .pp-table .num {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .pp-cache-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 820px) {
      .pp-cache-grid {
        grid-template-columns: 1fr;
      }
    }
    .pp-cache-card {
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-hairline);
      border-radius: 9px;
      padding: 11px 13px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .pp-progress-track {
      height: 7px;
      width: 100%;
      border-radius: 999px;
      background: var(--bg-active);
      overflow: hidden;
    }
    .pp-progress-fill {
      height: 100%;
      border-radius: 999px;
      background: var(--gold);
      transition: width 0.25s ease;
    }
    .pp-form-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      align-items: end;
    }
    @media (max-width: 900px) {
      .pp-form-grid {
        grid-template-columns: 1fr;
      }
    }
    .pp-field-group {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .pp-field-label {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-secondary);
      display: flex;
      justify-content: space-between;
      gap: 8px;
    }
    .pp-input {
      width: 100%;
      padding: 6px 9px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 12px;
      font-family: var(--font-mono);
    }
    .pp-range {
      width: 100%;
      accent-color: var(--gold);
      cursor: pointer;
    }
    .pp-checks {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .pp-check-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 9px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 11.5px;
      cursor: pointer;
      user-select: none;
    }
    .pp-check-chip input {
      accent-color: var(--gold);
      margin: 0;
    }
    .pp-notes {
      margin: 0;
      padding-left: 18px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
      color: var(--text-secondary);
    }
  
    @media (prefers-reduced-motion: reduce) {
      .pp-card,
      .pp-btn,
      .pp-tab,
      .pp-progress-fill {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class PerfProfilerModal {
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
  private activeTab: PerfTabId = 'telemetry';
  private autoRefresh = true;
  private refreshTimer: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private telemetryAbortCtrl: AbortController | null = null;
  private telemetrySeq = 0;
  private hdf5PlanAbortCtrl: AbortController | null = null;
  private hdf5PlanSeq = 0;

  private telemetry: PerfTelemetryResponse | null = null;
  private benchmark: BenchmarkReport | null = null;
  private svoBenchmark: SvoBenchmarkReport | null = null;
  private hdf5Plan: Hdf5StreamingPlan | null = null;

  private selectedCells = 16384;
  private benchRunning = false;
  private selectedSvoDepth = 4;
  private svoBenchRunning = false;
  private plannerPreset = 'tng50-1';
  private plannerBudgetMb = 1024;
  private plannerSubboxPct = 15;
  private plannerPath = '';
  private plannerFields = new Set<string>([
    'coordinates',
    'density',
    'temperature',
    'metallicity',
    'masses',
    'velocities',
  ]);
  private clientCaps: ClientGpuCapabilities;

  constructor(private options: PerfProfilerModalOptions = {}) {
    ensurePerfProfilerStyles();
    this.clientCaps = probeClientCapabilities();

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop pp-backdrop';
    this.el.dataset.modal = 'perf-profiler';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && changed.has('theme')) {
        requestAnimationFrame(() => this.redrawVisibleCharts());
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: PerfTabId): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (tab) {
      this.activeTab = tab;
    }
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.syncActiveTabUi();
    // Place initial focus on the dialog container so focus-triggered tooltips do not
    // obscure the tab strip when the profiler first opens.
    const dialog = this.el.querySelector<HTMLElement>('.pp-card');
    dialog?.focus({ preventScroll: true });
    this.startAutoRefresh();
    void this.fetchTelemetry();
    if (!this.hdf5Plan) {
      void this.fetchHdf5Plan();
    }
    requestAnimationFrame(() => this.redrawVisibleCharts());
      this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.stopAutoRefresh();
    this.abortPendingRequests();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    this.options.onClose?.();
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.openFlag = false;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.stopAutoRefresh();
    this.abortPendingRequests();
    this.unsubStore?.();
    this.unsubStore = null;
    this.resizeObserver?.disconnect();
    this.el.remove();
  }

  private abortPendingRequests(): void {
    this.telemetryAbortCtrl?.abort();
    this.telemetryAbortCtrl = null;
    this.telemetrySeq += 1;
    this.hdf5PlanAbortCtrl?.abort();
    this.hdf5PlanAbortCtrl = null;
    this.hdf5PlanSeq += 1;
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="pp-card" role="dialog" aria-modal="true" tabindex="-1" aria-label="Performance and Memory Profiler Studio">
        <div class="pp-head">
          <div class="pp-head-left">
            <span class="pp-title">Performance &amp; Memory Profiler Studio</span>
            <span class="pp-badge is-gold mono" data-slot="engine-badge">Pure-Rust Rayon Engine</span>
            <span class="pp-badge mono" data-slot="live-status" role="status" aria-live="polite">Connecting</span>
          </div>
          <div class="pp-head-right">
            <button
              type="button"
              class="pp-btn is-active"
              data-action="toggle-auto"
              data-tip-title="Auto-Refresh Telemetry"
              data-tip="Poll /api/perf/telemetry every 2 seconds for live RSS, cache hit rates, and rolling latency bars."
            >Live 2s: On</button>
            <button
              type="button"
              class="pp-btn"
              data-action="refresh-now"
              data-tip-title="Refresh Now"
              data-tip="Fetch an immediate live telemetry snapshot from the local Rust server."
            >${iconSvg('refresh', 13)}<span>Refresh</span></button>
            <button
              type="button"
              class="pp-btn"
              data-action="toggle-hud"
              data-tip-title="Toggle Compact GPU/FPS HUD"
              data-tip="Show or hide the compact floating WebGL2 FPS and RSS pill over the 3D viewport."
            >Compact HUD</button>
            <button
              type="button"
              class="icon-btn"
              data-action="close"
              aria-label="Close Performance Profiler Studio"
              data-tip-title="Close Profiler"
              data-tip="Dismiss the Performance & Memory Profiler Studio (Esc)."
            >${iconSvg('close', 14)}</button>
          </div>
        </div>

        <div class="pp-tabs" role="tablist" aria-label="Profiler Studio Views">
          <button type="button" class="pp-tab active" role="tab" aria-selected="true" data-tab="telemetry"
            data-tip-title="Live Telemetry &amp; Latency Waterfall"
            data-tip="Inspect server process RSS, Rayon worker pool, active snapshot memory, GPU capabilities, and per-API p50/p95 latencies."
          >Live Telemetry &amp; Latency</button>
          <button type="button" class="pp-tab" role="tab" aria-selected="false" data-tab="benchmarks"
            data-tip-title="Engine Micro-Benchmarks"
            data-tip="Run a bounded pure-Rust benchmark suite testing Morton Z-order BVH, Rayon tile projection, vectorized Voigt, and Radix-2 FFT."
          >Engine Micro-Benchmarks</button>
          <button type="button" class="pp-tab" role="tab" aria-selected="false" data-tab="memory"
            data-tip-title="Memory &amp; Cache Breakdown"
            data-tip="Visualize process RSS segments across gas buffers, spatial index, LRU caches, and persistent derived disk cache hit rates."
          >Memory &amp; Cache Breakdown</button>
          <button type="button" class="pp-tab" role="tab" aria-selected="false" data-tab="hdf5"
            data-tip-title="Streaming HDF5 Planner"
            data-tip="Estimate Full-Load vs. Streaming Partial-Chunk RAM budgets and optimal hyperslab stride for TNG50-1, FIRE-2, and SIMBA-100."
          >Streaming HDF5 Planner</button>
        </div>

        <div class="pp-body">
          <!-- TAB 1: Live Telemetry & Latency Waterfall -->
          <section class="pp-panel active" data-panel="telemetry">
            <div class="pp-kpi-grid">
              <div class="pp-kpi" data-tip-title="Server Process RSS" data-tip="Live resident set size read from /proc/self/status (VmRSS) on Linux or sysinfo fallback." role="status" aria-live="polite">
                <span class="pp-kpi-label">Process RSS</span>
                <span class="pp-kpi-val" data-slot="kpi-rss">-- MB</span>
                <span class="pp-kpi-sub" data-slot="kpi-rss-sub">Peak HWM: --</span>
              </div>
              <div class="pp-kpi" data-tip-title="Rayon Parallel Thread Pool" data-tip="Active Rayon worker threads used for Morton BVH traversal, tile projections, and 16-ion Voigt synthesis.">
                <span class="pp-kpi-label">Rayon Threads</span>
                <span class="pp-kpi-val" data-slot="kpi-threads">--</span>
                <span class="pp-kpi-sub" data-slot="kpi-threads-sub">Host CPU cores: --</span>
              </div>
              <div class="pp-kpi" data-tip-title="Active Loaded Snapshot" data-tip="Gas cell count and estimated SoA + spatial index RAM for the active simulation snapshot.">
                <span class="pp-kpi-label">Active Snapshot</span>
                <span class="pp-kpi-val" data-slot="kpi-cells">--</span>
                <span class="pp-kpi-sub" data-slot="kpi-cells-sub">Est. RAM: --</span>
              </div>
              <div class="pp-kpi" data-tip-title="Tracked API Requests" data-tip="Total HTTP API requests recorded by the rolling lock-free ring buffer since server boot.">
                <span class="pp-kpi-label">Tracked Requests</span>
                <span class="pp-kpi-val" data-slot="kpi-reqs">0</span>
                <span class="pp-kpi-sub" data-slot="kpi-uptime">Uptime: --</span>
              </div>
            </div>

            <div class="pp-section">
              <div class="pp-section-head">
                <div>
                  <div class="pp-section-title">Client &amp; Engine Acceleration Capabilities</div>
                  <div class="pp-section-sub">Hardware graphics context, Rayon multi-core threading, and zero-alloc SIMD kernels</div>
                </div>
              </div>
              <div class="pp-caps-row" data-slot="caps-row"></div>
            </div>

            <div class="pp-section">
              <div class="pp-section-head">
                <div>
                  <div class="pp-section-title">Rolling API Latency Waterfall (p50 vs. p95 ms)</div>
                  <div class="pp-section-sub">Per-family rolling 256-request ring buffer across render, spectrum, profiles, labs, catalog, and I/O</div>
                </div>
                <button type="button" class="pp-btn" data-action="goto-bench">Open Micro-Benchmarks</button>
              </div>
              <div class="pp-canvas-wrap">
                <canvas class="pp-canvas tall" data-canvas="latency"></canvas>
              </div>
              <table class="pp-table" aria-label="Endpoint family latency summary">
                <thead>
                  <tr>
                    <th>API Family</th>
                    <th class="num">Requests</th>
                    <th class="num">p50 (ms)</th>
                    <th class="num">p95 (ms)</th>
                    <th class="num">Max (ms)</th>
                    <th class="num">Mean (ms)</th>
                  </tr>
                </thead>
                <tbody data-slot="latency-tbody"></tbody>
              </table>
            </div>
          </section>

          <!-- TAB 2: Engine Micro-Benchmarks -->
          <section class="pp-panel" data-panel="benchmarks">
            <div class="pp-section">
              <div class="pp-toolbar">
                <div class="pp-btn-group">
                  <span class="pp-section-title" style="margin-right:6px;">Workload Size:</span>
                  <button type="button" class="pp-btn is-active" data-bench-cells="16384"
                    data-tip-title="16,384 Gas Cells" data-tip="Fast sub-second synthetic CGM halo benchmark (16k cells)."
                  >16k cells</button>
                  <button type="button" class="pp-btn" data-bench-cells="32768"
                    data-tip-title="32,768 Gas Cells" data-tip="Medium CGM halo benchmark (32k cells)."
                  >32k cells</button>
                  <button type="button" class="pp-btn" data-bench-cells="65536"
                    data-tip-title="65,536 Gas Cells" data-tip="High-resolution halo benchmark (64k cells)."
                  >64k cells</button>
                </div>
                <div class="pp-btn-group">
                  <button type="button" class="pp-btn is-primary" data-action="run-benchmark"
                    data-tip-title="Run Pure-Rust Engine Benchmark"
                    data-tip="Executes Morton BVH build, 64-ray BVH query vs. linear scan, Rayon tile projection vs. single-thread, 4-wide Voigt, and Radix-2 FFT on the server."
                  >Run Engine Benchmark</button>
                  <button type="button" class="pp-btn" data-action="export-bench-json" disabled
                    data-tip-title="Export Benchmark JSON" data-tip="Download full reproducible BenchmarkReport as JSON."
                  >Export JSON</button>
                  <button type="button" class="pp-btn" data-action="export-bench-csv" disabled
                    data-tip-title="Export Benchmark CSV" data-tip="Download stage timings, speedups, and Mcells/s throughput as CSV."
                  >Export CSV</button>
                </div>
              </div>
            </div>

            <div class="pp-kpi-grid">
              <div class="pp-kpi">
                <span class="pp-kpi-label">Geometric Speedup</span>
                <span class="pp-kpi-val" data-slot="bench-speedup">--</span>
                <span class="pp-kpi-sub" data-slot="bench-threads">Run benchmark to measure</span>
              </div>
              <div class="pp-kpi">
                <span class="pp-kpi-label">Total Suite Time</span>
                <span class="pp-kpi-val" data-slot="bench-total-ms">--</span>
                <span class="pp-kpi-sub" data-slot="bench-ncells">16,384 synthetic CGM cells</span>
              </div>
              <div class="pp-kpi">
                <span class="pp-kpi-label">Flat BVH Topology</span>
                <span class="pp-kpi-val" data-slot="bench-bvh">--</span>
                <span class="pp-kpi-sub" data-slot="bench-bvh-sub">Nodes / Depth / RAM</span>
              </div>
              <div class="pp-kpi">
                <span class="pp-kpi-label">Numerical Parity</span>
                <span class="pp-kpi-val" data-slot="bench-verify">--</span>
                <span class="pp-kpi-sub" data-slot="bench-verify-sub">Projection rel diff &amp; missed cells</span>
              </div>
            </div>

            <div class="pp-two-col">
              <div class="pp-section">
                <div class="pp-section-head">
                  <div class="pp-section-title">Speedup Ratio vs. Reference Baseline (x)</div>
                  <div class="pp-section-sub">Higher is faster (dashed line = 1.0x parity)</div>
                </div>
                <div class="pp-canvas-wrap">
                  <canvas class="pp-canvas" data-canvas="bench-speedup"></canvas>
                </div>
              </div>
              <div class="pp-section">
                <div class="pp-section-head">
                  <div class="pp-section-title">Kernel Throughput (Mcells/s &amp; Mpts/s)</div>
                  <div class="pp-section-sub">Measured wall-clock throughput across Rayon workers</div>
                </div>
                <div class="pp-canvas-wrap">
                  <canvas class="pp-canvas" data-canvas="bench-throughput"></canvas>
                </div>
              </div>
            </div>

            <div class="pp-section">
              <div class="pp-section-head">
                <div class="pp-section-title">Stage-by-Stage Benchmark Breakdown</div>
                <div class="pp-section-sub" data-slot="bench-status-note" role="status" aria-live="polite">Click "Run Engine Benchmark" to execute all 5 pure-Rust kernels</div>
              </div>
              <table class="pp-table" aria-label="Micro-benchmark stage breakdown">
                <thead>
                  <tr>
                    <th>Kernel Stage</th>
                    <th>Category</th>
                    <th class="num">Accelerated (ms)</th>
                    <th class="num">Baseline (ms)</th>
                    <th class="num">Speedup</th>
                    <th class="num">Throughput</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody data-slot="bench-tbody"></tbody>
              </table>
            </div>

            <div class="pp-section" data-section="svo-benchmark">
              <div class="pp-toolbar">
                <div>
                  <div class="pp-section-title">Adaptive Spatial SVO LOD Benchmark</div>
                  <div class="pp-section-sub" data-slot="svo-status-note" role="status" aria-live="polite">Measures octree construction, Rayon parallel brick voxelization, sparse VRAM compression, and 16-ray sightline traversal</div>
                </div>
                <div class="pp-btn-group">
                  <button type="button" class="pp-btn" data-svo-depth="3"
                    data-tip-title="Octree Max Depth 3" data-tip="Fast 128-cubed equivalent adaptive octree depth."
                  >Depth 3</button>
                  <button type="button" class="pp-btn is-active" data-svo-depth="4"
                    data-tip-title="Octree Max Depth 4" data-tip="Standard 256-cubed equivalent adaptive octree depth."
                  >Depth 4</button>
                  <button type="button" class="pp-btn" data-svo-depth="5"
                    data-tip-title="Octree Max Depth 5" data-tip="High-resolution 512-cubed equivalent adaptive octree depth."
                  >Depth 5</button>
                  <button type="button" class="pp-btn is-primary" data-action="run-svo-benchmark"
                    data-tip-title="Run Adaptive Spatial SVO LOD Benchmark"
                    data-tip="Executes POST /api/svo/benchmark on the active simulation snapshot to measure octree build time, Rayon brick throughput, sparse compression, and 16-ray traversal."
                  >Run SVO Benchmark</button>
                </div>
              </div>

              <div class="pp-kpi-grid">
                <div class="pp-kpi">
                  <span class="pp-kpi-label">Octree Build</span>
                  <span class="pp-kpi-val" data-slot="svo-octree-ms">--</span>
                  <span class="pp-kpi-sub" data-slot="svo-octree-sub">Run SVO benchmark to measure</span>
                </div>
                <div class="pp-kpi">
                  <span class="pp-kpi-label">Parallel Brick Voxelization</span>
                  <span class="pp-kpi-val" data-slot="svo-brick-mcells">--</span>
                  <span class="pp-kpi-sub" data-slot="svo-brick-sub">Rayon ghost-apron bricks</span>
                </div>
                <div class="pp-kpi">
                  <span class="pp-kpi-label">Sparse VRAM Compression</span>
                  <span class="pp-kpi-val" data-slot="svo-compression">--</span>
                  <span class="pp-kpi-sub" data-slot="svo-compression-sub">Dense vs. sparse footprint</span>
                </div>
                <div class="pp-kpi">
                  <span class="pp-kpi-label">16-Ray Sightline Traversal</span>
                  <span class="pp-kpi-val" data-slot="svo-ray-us">--</span>
                  <span class="pp-kpi-sub" data-slot="svo-ray-sub">SVO vs. dense baseline</span>
                </div>
              </div>

              <table class="pp-table" aria-label="Adaptive Spatial SVO benchmark breakdown">
                <thead>
                  <tr>
                    <th>SVO Metric</th>
                    <th class="num">Measured Value</th>
                    <th>Comparison &amp; Telemetry Detail</th>
                  </tr>
                </thead>
                <tbody data-slot="svo-tbody">
                  <tr>
                    <td><strong>Adaptive Octree &amp; Ghost-Apron Bricks</strong></td>
                    <td class="num">--</td>
                    <td style="color:var(--text-secondary);">Click "Run SVO Benchmark" to profile the active GasSnapshot on the Rust engine</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <!-- TAB 3: Memory & Cache Breakdown -->
          <section class="pp-panel" data-panel="memory">
            <div class="pp-two-col">
              <div class="pp-section">
                <div class="pp-section-head">
                  <div class="pp-section-title">Process RSS Memory Breakdown</div>
                  <div class="pp-section-sub">Snapshot SoA columns, spatial BVH/KD index, LRU caches &amp; runtime</div>
                </div>
                <div class="pp-canvas-wrap">
                  <canvas class="pp-canvas tall" data-canvas="memory-donut"></canvas>
                </div>
              </div>
              <div class="pp-section">
                <div class="pp-section-head">
                  <div class="pp-section-title">Memory Budget Allocation &amp; Streaming Savings</div>
                  <div class="pp-section-sub">Live resident memory vs. active HDF5 streaming savings projection</div>
                </div>
                <div class="pp-canvas-wrap">
                  <canvas class="pp-canvas tall" data-canvas="memory-stacked"></canvas>
                </div>
              </div>
            </div>

            <div class="pp-section">
              <div class="pp-section-head">
                <div class="pp-section-title">In-Memory &amp; Persistent Disk LRU Caches</div>
                <div class="pp-section-sub">Live hit rates, evictions, and capacity utilization across all 4 studio cache tiers</div>
              </div>
              <div class="pp-cache-grid" data-slot="cache-cards"></div>
            </div>
          </section>

          <!-- TAB 4: Streaming HDF5 Planner -->
          <section class="pp-panel" data-panel="hdf5">
            <div class="pp-section">
              <div class="pp-toolbar">
                <div class="pp-btn-group">
                  <span class="pp-section-title" style="margin-right:6px;">Survey Preset:</span>
                  <button type="button" class="pp-btn is-active" data-hdf5-preset="tng50-1">TNG50-1 (16 Shards)</button>
                  <button type="button" class="pp-btn" data-hdf5-preset="fire2-m12i">FIRE-2 (snapdir_600)</button>
                  <button type="button" class="pp-btn" data-hdf5-preset="simba-100">SIMBA-100 (31 GB)</button>
                  <button type="button" class="pp-btn" data-hdf5-preset="tng50-cutout">TNG50 Cutout #590218</button>
                  <button type="button" class="pp-btn" data-hdf5-preset="active">Active Snapshot</button>
                </div>
                <button type="button" class="pp-btn is-primary" data-action="recompute-plan">Compute Streaming Plan</button>
              </div>

              <div class="pp-form-grid">
                <div class="pp-field-group">
                  <label class="pp-field-label" for="pp-budget-slider">
                    <span>Peak RAM Budget</span>
                    <span class="mono" data-slot="budget-readout">1,024 MB</span>
                  </label>
                  <input id="pp-budget-slider" class="pp-range" type="range" min="256" max="8192" step="128" value="1024" data-input="ram-budget" />
                </div>
                <div class="pp-field-group">
                  <label class="pp-field-label" for="pp-subbox-slider">
                    <span>Spatial Sub-Box Fraction</span>
                    <span class="mono" data-slot="subbox-readout">15%</span>
                  </label>
                  <input id="pp-subbox-slider" class="pp-range" type="range" min="2" max="100" step="1" value="15" data-input="subbox-pct" />
                </div>
                <div class="pp-field-group">
                  <label class="pp-field-label" for="pp-path-input">
                    <span>Optional Local Snapshot Path</span>
                    <span class="mono">Header-only inspect</span>
                  </label>
                  <input id="pp-path-input" class="pp-input" type="text" placeholder="/scratch/.../snapshot.hdf5 or snapdir_600" data-input="hdf5-path" />
                </div>
              </div>

              <div class="pp-field-group">
                <span class="pp-field-label"><span>Streamed Particle Fields (Hyperslab Selection)</span></span>
                <div class="pp-checks" data-slot="field-checks">
                  ${PLANNER_FIELDS.map(
                    (f) => `
                    <label class="pp-check-chip">
                      <input type="checkbox" data-field-check="${f.key}" ${
                        this.plannerFields.has(f.key) ? 'checked' : ''
                      } ${f.locked ? 'disabled' : ''} />
                      <span>${escapeHtml(f.label)}</span>
                    </label>`,
                  ).join('')}
                </div>
              </div>
            </div>

            <div class="pp-kpi-grid">
              <div class="pp-kpi">
                <span class="pp-kpi-label">Full-Load RAM</span>
                <span class="pp-kpi-val" data-slot="plan-full-ram">--</span>
                <span class="pp-kpi-sub" data-slot="plan-disk">Disk footprint: --</span>
              </div>
              <div class="pp-kpi">
                <span class="pp-kpi-label">Streaming Peak RAM</span>
                <span class="pp-kpi-val" data-slot="plan-stream-ram">--</span>
                <span class="pp-kpi-sub" data-slot="plan-savings">RAM savings: --</span>
              </div>
              <div class="pp-kpi">
                <span class="pp-kpi-label">Optimal Chunk / Stride</span>
                <span class="pp-kpi-val" data-slot="plan-chunk">--</span>
                <span class="pp-kpi-sub" data-slot="plan-stride">Stride &amp; chunks: --</span>
              </div>
              <div class="pp-kpi">
                <span class="pp-kpi-label">First-Frame Speedup</span>
                <span class="pp-kpi-val" data-slot="plan-speedup">--</span>
                <span class="pp-kpi-sub" data-slot="plan-mode">Recommended mode</span>
              </div>
            </div>

            <div class="pp-section">
              <div class="pp-section-head">
                <div class="pp-section-title">Full-Load vs. Streaming Partial-Chunk RAM Comparison</div>
                <div class="pp-section-sub" data-slot="plan-dataset-title">--</div>
              </div>
              <div class="pp-canvas-wrap">
                <canvas class="pp-canvas" data-canvas="hdf5-plan"></canvas>
              </div>
              <ul class="pp-notes" data-slot="plan-notes"></ul>
            </div>

            <div class="pp-section">
              <div class="pp-section-head">
                <div class="pp-section-title">Per-Field Dataset Memory Footprint</div>
                <div class="pp-section-sub">Only checked datasets are streamed into SoA buffers</div>
              </div>
              <table class="pp-table" aria-label="Per-field HDF5 streaming footprint">
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>HDF5 Dataset Path</th>
                    <th>Type</th>
                    <th class="num">B / Cell</th>
                    <th class="num">Full RAM (MB)</th>
                    <th class="num">Streamed (MB)</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody data-slot="plan-fields-tbody"></tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    this.el.querySelector('[data-action="toggle-hud"]')?.addEventListener('click', () => {
      this.options.onToggleCompactHud?.();
    });

    this.el.querySelector('[data-action="refresh-now"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.fetchTelemetry();
    });

    this.el.querySelector('[data-action="toggle-auto"]')?.addEventListener('click', (e) => {
      this.autoRefresh = !this.autoRefresh;
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = this.autoRefresh ? 'Live 2s: On' : 'Live 2s: Paused';
      btn.classList.toggle('is-active', this.autoRefresh);
      uisfx.play(this.autoRefresh ? 'toggle-on' : 'toggle-off');
      if (this.autoRefresh && this.openFlag) {
        this.startAutoRefresh();
      } else {
        this.stopAutoRefresh();
      }
    });

    this.el.querySelector('[data-action="goto-bench"]')?.addEventListener('click', () => {
      this.switchTab('benchmarks');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as PerfTabId;
        this.switchTab(next);
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-bench-cells]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cells = Number(btn.dataset.benchCells || '16384');
        this.selectedCells = Number.isFinite(cells) ? cells : 16384;
        this.el.querySelectorAll<HTMLButtonElement>('[data-bench-cells]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        const sub = this.el.querySelector<HTMLElement>('[data-slot="bench-ncells"]');
        if (sub && !this.benchmark) {
          sub.textContent = `${this.selectedCells.toLocaleString()} synthetic CGM cells`;
        }
        uisfx.play('click');
      });
    });

    this.el.querySelector('[data-action="run-benchmark"]')?.addEventListener('click', () => {
      void this.runBenchmark();
    });

    this.el.querySelector('[data-action="export-bench-json"]')?.addEventListener('click', () => {
      this.exportBenchmarkJson();
    });

    this.el.querySelector('[data-action="export-bench-csv"]')?.addEventListener('click', () => {
      this.exportBenchmarkCsv();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-svo-depth]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const depth = Number(btn.dataset.svoDepth || '4');
        this.selectedSvoDepth = Number.isFinite(depth) ? Math.max(1, Math.min(5, depth)) : 4;
        this.el.querySelectorAll<HTMLButtonElement>('[data-svo-depth]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        uisfx.play('click');
      });
    });

    this.el.querySelector('[data-action="run-svo-benchmark"]')?.addEventListener('click', () => {
      void this.runSvoBenchmark();
    });

    // Streaming HDF5 Planner controls
    this.el.querySelectorAll<HTMLButtonElement>('[data-hdf5-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.plannerPreset = btn.dataset.hdf5Preset || 'tng50-1';
        this.plannerPath = '';
        const pathInput = this.el.querySelector<HTMLInputElement>('[data-input="hdf5-path"]');
        if (pathInput) pathInput.value = '';
        this.el.querySelectorAll<HTMLButtonElement>('[data-hdf5-preset]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        uisfx.play('click');
        void this.fetchHdf5Plan();
      });
    });

    const budgetSlider = this.el.querySelector<HTMLInputElement>('[data-input="ram-budget"]');
    const budgetReadout = this.el.querySelector<HTMLElement>('[data-slot="budget-readout"]');
    budgetSlider?.addEventListener('input', () => {
      this.plannerBudgetMb = Number(budgetSlider.value) || 1024;
      if (budgetReadout) {
        budgetReadout.textContent = `${this.plannerBudgetMb.toLocaleString()} MB`;
      }
    });
    budgetSlider?.addEventListener('change', () => {
      void this.fetchHdf5Plan();
    });

    const subboxSlider = this.el.querySelector<HTMLInputElement>('[data-input="subbox-pct"]');
    const subboxReadout = this.el.querySelector<HTMLElement>('[data-slot="subbox-readout"]');
    subboxSlider?.addEventListener('input', () => {
      this.plannerSubboxPct = Number(subboxSlider.value) || 15;
      if (subboxReadout) {
        subboxReadout.textContent = `${this.plannerSubboxPct}%`;
      }
    });
    subboxSlider?.addEventListener('change', () => {
      void this.fetchHdf5Plan();
    });

    const pathInput = this.el.querySelector<HTMLInputElement>('[data-input="hdf5-path"]');
    pathInput?.addEventListener('input', () => {
      this.plannerPath = pathInput.value.trim();
    });
    pathInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        void this.fetchHdf5Plan();
      }
    });

    this.el.querySelectorAll<HTMLInputElement>('[data-field-check]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const key = cb.dataset.fieldCheck!;
        if (cb.checked) {
          this.plannerFields.add(key);
        } else {
          this.plannerFields.delete(key);
        }
        void this.fetchHdf5Plan();
      });
    });

    this.el.querySelector('[data-action="recompute-plan"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.fetchHdf5Plan();
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openFlag) {
          this.redrawVisibleCharts();
        }
      });
      const body = this.el.querySelector<HTMLElement>('.pp-body');
      if (body) this.resizeObserver.observe(body);
    }

    this.renderCapabilitiesRow();
  }

  private switchTab(tab: PerfTabId): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    uisfx.play('click');
    this.syncActiveTabUi();
    if (tab === 'hdf5' && !this.hdf5Plan) {
      void this.fetchHdf5Plan();
    }
    requestAnimationFrame(() => this.redrawVisibleCharts());
  }

  private syncActiveTabUi(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      const isAct = btn.dataset.tab === this.activeTab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === this.activeTab);
    });
  }

  private startAutoRefresh(): void {
    this.stopAutoRefresh();
    if (!this.autoRefresh || !this.openFlag) return;
    this.refreshTimer = window.setInterval(() => {
      if (this.openFlag && this.autoRefresh) {
        void this.fetchTelemetry({ skipIfInFlight: true });
      }
    }, 2000);
  }

  private stopAutoRefresh(): void {
    if (this.refreshTimer !== null) {
      window.clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private renderCapabilitiesRow(): void {
    const row = this.el.querySelector<HTMLElement>('[data-slot="caps-row"]');
    if (!row) return;
    const c = this.clientCaps;
    const workerStats = volumeDecodeClient.getTelemetry();
    const workerVal = workerStats.workerEnabled
      ? workerStats.jobsCompleted > 0
        ? `Off-Thread (${workerStats.jobsCompleted} jobs, ${workerStats.avgDecodeMs.toFixed(1)} ms avg)`
        : 'Off-Thread Ready'
      : 'Sync Fallback';
    const rayonLabel = this.telemetry
      ? `${this.telemetry.rayon_threads} Rayon Workers`
      : `${c.hwConcurrency} Logical Threads`;
    const pills = [
      {
        ok: c.webgpu,
        label: 'WebGPU',
        val: c.webgpu ? 'Available' : 'WebGL2 Fallback',
        tip: 'Browser navigator.gpu compute/render adapter support.',
      },
      {
        ok: c.webgl2,
        label: 'WebGL2',
        val: c.webgl2 ? 'Active' : 'Unavailable',
        tip: 'Hardware WebGL2 3D texture raymarching context.',
      },
      {
        ok: workerStats.workerEnabled,
        label: 'Volume Worker',
        val: workerVal,
        tip: `Off-main-thread ESM WebWorker binary volume & SVO brick decoder (${(workerStats.totalBytesDecoded / (1024 * 1024)).toFixed(2)} MB decoded).`,
      },
      {
        ok: true,
        label: 'GPU Renderer',
        val: c.renderer,
        tip: 'Unmasked WebGL renderer adapter string.',
      },
      {
        ok: true,
        label: 'Rust Parallelism',
        val: rayonLabel,
        tip: 'Rayon work-stealing thread pool powering Morton BVH & Voigt synthesis.',
      },
      {
        ok: true,
        label: 'Display DPR',
        val: `${c.dpr.toFixed(1)}x`,
        tip: 'Device pixel ratio used for HiDPI canvas rendering.',
      },
    ];
    if (c.jsHeapMb !== null) {
      pills.push({
        ok: true,
        label: 'Browser JS Heap',
        val: `${c.jsHeapMb.toFixed(1)} MB`,
        tip: 'Active V8 JS heap memory footprint.',
      });
    }

    row.innerHTML = pills
      .map(
        (p) => `
        <span class="pp-cap-pill ${p.ok ? 'ok' : ''}" data-tip-title="${escapeHtml(p.label)}" data-tip="${escapeHtml(p.tip)}">
          <span>${escapeHtml(p.label)}:</span>
          <strong>${escapeHtml(p.val)}</strong>
        </span>`,
      )
      .join('');
  }

  private async fetchTelemetry(opts?: { skipIfInFlight?: boolean }): Promise<void> {
    if (opts?.skipIfInFlight && this.telemetryAbortCtrl) {
      return;
    }
    this.telemetryAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.telemetryAbortCtrl = ctrl;
    const seq = ++this.telemetrySeq;
    const statusBadge = this.el.querySelector<HTMLElement>('[data-slot="live-status"]');
    try {
      const res = await fetch(`${API_BASE}/api/perf/telemetry`, { signal: ctrl.signal });
      if (!this.openFlag || ctrl.signal.aborted || seq !== this.telemetrySeq) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as PerfTelemetryResponse;
      if (!this.openFlag || ctrl.signal.aborted || seq !== this.telemetrySeq) return;
      this.telemetry = data;
      if (statusBadge) {
        statusBadge.textContent = `Live (${data.rss_source})`;
        statusBadge.classList.add('is-ok');
      }
      this.updateTelemetryDom();
      this.renderCapabilitiesRow();
      this.updateMemoryDom();
      this.redrawVisibleCharts();
    } catch {
      if (!this.openFlag || ctrl.signal.aborted || seq !== this.telemetrySeq) return;
      if (statusBadge) {
        statusBadge.textContent = 'Offline / Hosted Mode';
        statusBadge.classList.remove('is-ok');
      }
    } finally {
      if (this.telemetryAbortCtrl === ctrl) {
        this.telemetryAbortCtrl = null;
      }
    }
  }

  private updateTelemetryDom(): void {
    const t = this.telemetry;
    if (!t) return;

    const set = (slot: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };

    set('kpi-rss', `${t.process_rss_mb.toFixed(1)} MB`);
    set(
      'kpi-rss-sub',
      t.process_peak_rss_mb !== null
        ? `Peak HWM: ${t.process_peak_rss_mb.toFixed(1)} MB`
        : `Source: ${t.rss_source}`,
    );
    set('kpi-threads', `${t.rayon_threads} threads`);
    set('kpi-threads-sub', `Host CPU cores: ${t.cpu_cores}`);
    set(
      'kpi-cells',
      t.active_snapshot.loaded ? t.active_snapshot.num_cells.toLocaleString() : 'Standby',
    );
    set(
      'kpi-cells-sub',
      t.active_snapshot.loaded
        ? `${t.active_snapshot.name} | ${t.active_snapshot.estimated_ram_mb.toFixed(1)} MB`
        : 'Hosted SSD Proxy (256^3 LOD)',
    );
    set('kpi-reqs', t.total_tracked_requests.toLocaleString());
    set(
      'kpi-uptime',
      `Uptime: ${formatUptime(t.uptime_sec)} | v${t.engine_version}`,
    );

    const tbody = this.el.querySelector<HTMLElement>('[data-slot="latency-tbody"]');
    if (tbody) {
      tbody.innerHTML = t.endpoint_latencies
        .map(
          (row) => `
          <tr>
            <td><strong>${escapeHtml(row.label)}</strong> <span style="color:var(--text-muted);font-size:11px;">(${escapeHtml(row.family)})</span></td>
            <td class="num">${row.count.toLocaleString()}</td>
            <td class="num">${row.count > 0 ? row.p50_ms.toFixed(2) : '--'}</td>
            <td class="num">${row.count > 0 ? row.p95_ms.toFixed(2) : '--'}</td>
            <td class="num">${row.count > 0 ? row.max_ms.toFixed(2) : '--'}</td>
            <td class="num">${row.count > 0 ? row.mean_ms.toFixed(2) : '--'}</td>
          </tr>`,
        )
        .join('');
    }
  }

  private updateMemoryDom(): void {
    const t = this.telemetry;
    if (!t) return;
    const container = this.el.querySelector<HTMLElement>('[data-slot="cache-cards"]');
    if (!container) return;

    container.innerHTML = t.caches
      .map((c) => {
        const capStr = c.max_mb !== null ? `/ ${c.max_mb.toFixed(0)} MB` : 'unbounded';
        const hitBar = Math.max(0, Math.min(100, c.hit_rate_pct));
        return `
          <div class="pp-cache-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <strong style="font-size:12.5px;color:var(--text-primary);">${escapeHtml(c.name)}</strong>
              <span class="mono" style="font-size:12px;font-weight:650;color:var(--accent-text);">${c.hit_rate_pct.toFixed(1)}% hit</span>
            </div>
            <div class="pp-progress-track">
              <div class="pp-progress-fill" style="width:${hitBar}%;"></div>
            </div>
            <div class="mono" style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--text-secondary);">
              <span>${c.entries.toLocaleString()} entries | ${c.used_mb.toFixed(2)} MB ${capStr}</span>
              <span>${c.hits} hits / ${c.misses} miss / ${c.evictions} evict</span>
            </div>
          </div>`;
      })
      .join('');
  }

  private async runBenchmark(): Promise<void> {
    if (this.benchRunning) return;
    this.benchRunning = true;
    const runBtn = this.el.querySelector<HTMLButtonElement>('[data-action="run-benchmark"]');
    const noteEl = this.el.querySelector<HTMLElement>('[data-slot="bench-status-note"]');
    if (runBtn) {
      runBtn.disabled = true;
      runBtn.textContent = 'Running Suite...';
    }
    if (noteEl) {
      noteEl.textContent = `Executing 5-stage pure-Rust benchmark on ${this.selectedCells.toLocaleString()} cells...`;
    }
    uisfx.play('click');

    try {
      const res = await fetch(`${API_BASE}/api/perf/benchmark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ n_cells: this.selectedCells }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.benchmark = (await res.json()) as BenchmarkReport;
      this.updateBenchmarkDom();
      this.redrawVisibleCharts();
      void this.fetchTelemetry();
      uisfx.play('select');
      this.options.onNotify?.(
        'Engine Benchmark Complete',
        `${this.benchmark.geometric_speedup_x.toFixed(2)}x geometric speedup (${this.benchmark.total_elapsed_ms.toFixed(0)} ms)`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (noteEl) noteEl.textContent = `Benchmark failed: ${msg}`;
      this.options.onNotify?.('Benchmark failed', msg);
    } finally {
      this.benchRunning = false;
      if (runBtn) {
        runBtn.disabled = false;
        runBtn.textContent = 'Run Engine Benchmark';
      }
    }
  }

  private updateBenchmarkDom(): void {
    const b = this.benchmark;
    if (!b) return;
    const set = (slot: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };

    set('bench-speedup', `${b.geometric_speedup_x.toFixed(2)}x`);
    set('bench-threads', `Across ${b.rayon_threads} Rayon worker threads`);
    set('bench-total-ms', `${b.total_elapsed_ms.toFixed(1)} ms`);
    set('bench-ncells', `${b.n_cells.toLocaleString()} synthetic CGM cells`);
    set('bench-bvh', `${b.bvh_nodes.toLocaleString()} nodes`);
    set('bench-bvh-sub', `Depth ${b.bvh_depth} | ${b.bvh_memory_kb.toFixed(1)} KB flat array`);
    set('bench-verify', b.verification_passed ? 'PASS (< 1e-5)' : 'CHECK');
    set(
      'bench-verify-sub',
      `Max proj diff: ${b.max_projection_rel_diff.toExponential(2)} | Missed: ${b.missed_ray_cells}`,
    );
    set(
      'bench-status-note',
      `Verified deterministic suite on ${b.n_cells.toLocaleString()} cells in ${b.total_elapsed_ms.toFixed(1)} ms`,
    );

    const jsonBtn = this.el.querySelector<HTMLButtonElement>('[data-action="export-bench-json"]');
    const csvBtn = this.el.querySelector<HTMLButtonElement>('[data-action="export-bench-csv"]');
    if (jsonBtn) jsonBtn.disabled = false;
    if (csvBtn) csvBtn.disabled = false;

    const tbody = this.el.querySelector<HTMLElement>('[data-slot="bench-tbody"]');
    if (tbody) {
      tbody.innerHTML = b.stages
        .map(
          (st) => `
          <tr>
            <td><strong>${escapeHtml(st.name)}</strong></td>
            <td style="color:var(--text-secondary);">${escapeHtml(st.category)}</td>
            <td class="num">${st.accelerated_ms.toFixed(2)}</td>
            <td class="num">${st.baseline_ms.toFixed(2)}</td>
            <td class="num" style="font-weight:700;color:var(--accent-text);">${st.speedup_x.toFixed(2)}x</td>
            <td class="num">${st.throughput_value.toFixed(2)} ${escapeHtml(st.throughput_unit)}</td>
            <td style="color:var(--text-secondary);font-size:11.5px;">${escapeHtml(st.detail)}</td>
          </tr>`,
        )
        .join('');
    }
  }

  private async runSvoBenchmark(): Promise<void> {
    if (this.svoBenchRunning) return;
    this.svoBenchRunning = true;
    const runBtn = this.el.querySelector<HTMLButtonElement>('[data-action="run-svo-benchmark"]');
    const noteEl = this.el.querySelector<HTMLElement>('[data-slot="svo-status-note"]');
    if (runBtn) {
      runBtn.disabled = true;
      runBtn.textContent = 'Benchmarking SVO...';
    }
    if (noteEl) {
      noteEl.textContent = `Running Depth ${this.selectedSvoDepth} octree build, Rayon brick voxelization, and 16-ray traversal...`;
    }
    uisfx.play('click');

    try {
      const res = await fetch(`${API_BASE}/api/svo/benchmark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          max_depth: this.selectedSvoDepth,
          brick_size: 16,
          brick_count: 16,
          ray_count: 16,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.svoBenchmark = (await res.json()) as SvoBenchmarkReport;
      this.updateSvoBenchmarkDom();
      void this.fetchTelemetry();
      uisfx.play('select');
      this.options.onNotify?.(
        'SVO Benchmark Complete',
        `${this.svoBenchmark.memory_compression_ratio.toFixed(1)}x compression | ${this.svoBenchmark.brick_mcells_per_sec.toFixed(2)} Mcells/s`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (noteEl) noteEl.textContent = `SVO benchmark failed: ${msg}`;
      this.options.onNotify?.('SVO benchmark failed', msg);
    } finally {
      this.svoBenchRunning = false;
      if (runBtn) {
        runBtn.disabled = false;
        runBtn.textContent = 'Run SVO Benchmark';
      }
    }
  }

  private updateSvoBenchmarkDom(): void {
    const s = this.svoBenchmark;
    if (!s) return;
    const set = (slot: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };

    const skipPct = s.empty_space_skip_fraction * 100;
    const sourceClean = s.source_label.replace(/_/g, ' ');
    const fieldClean = s.field.replace(/_/g, ' ');
    const fmtRayTime = (us: number) =>
      us >= 1000 ? `${(us / 1000).toFixed(1)} ms/ray` : `${us.toFixed(1)} \u00b5s/ray`;
    const compLabel =
      s.memory_compression_ratio >= 10
        ? `${s.memory_compression_ratio.toFixed(1)}x`
        : `${s.memory_compression_ratio.toFixed(2)}x`;

    set('svo-octree-ms', `${s.octree_build_ms.toFixed(2)} ms`);
    set(
      'svo-octree-sub',
      `${s.active_leaf_bricks.toLocaleString()} active leaves | ${s.total_nodes.toLocaleString()} nodes`,
    );
    set('svo-brick-mcells', `${s.brick_mcells_per_sec.toFixed(2)} Mcells/s`);
    set(
      'svo-brick-sub',
      `${s.sampled_bricks} bricks in ${s.brick_build_ms.toFixed(2)} ms (${s.rayon_threads} threads)`,
    );
    set('svo-compression', compLabel);
    set(
      'svo-compression-sub',
      `${s.svo_sparse_mb.toFixed(2)} MB sparse vs. ${s.dense_equivalent_mb.toFixed(1)} MB dense`,
    );
    set('svo-ray-us', fmtRayTime(s.sightline_traversal_us));
    set(
      'svo-ray-sub',
      `Dense ${fmtRayTime(s.dense_traversal_us)} (${s.traversal_speedup_x.toFixed(1)}x speedup)`,
    );
    set(
      'svo-status-note',
      `${sourceClean} (${s.snapshot_cells.toLocaleString()} cells, field ${fieldClean}, Depth ${s.max_depth}, ${s.effective_uniform_dim}^3 equiv.) completed in ${s.total_elapsed_ms.toFixed(1)} ms`,
    );

    const tbody = this.el.querySelector<HTMLElement>('[data-slot="svo-tbody"]');
    if (tbody) {
      const rows = [
        {
          label: 'Octree Construction',
          val: `${s.octree_build_ms.toFixed(2)} ms`,
          detail: `Depth ${s.max_depth} (${s.effective_uniform_dim}^3 equivalent grid) | ${s.total_nodes.toLocaleString()} nodes, ${s.active_leaf_bricks.toLocaleString()} active leaves`,
        },
        {
          label: 'Rayon Parallel Brick Voxelization',
          val: `${s.brick_mcells_per_sec.toFixed(2)} Mcells/s`,
          detail: `${s.sampled_bricks} ghost-apron bricks (${s.padded_brick_size}^3 = ${s.voxels_per_brick.toLocaleString()} voxels each, ${s.total_voxels_built.toLocaleString()} total) in ${s.brick_build_ms.toFixed(2)} ms`,
        },
        {
          label: 'Sparse Memory Compression',
          val: `${s.memory_compression_ratio.toFixed(2)}x`,
          detail: `${s.svo_sparse_mb.toFixed(2)} MB sparse atlas vs. ${s.dense_equivalent_mb.toFixed(1)} MB uniform dense grid`,
        },
        {
          label: 'Empty-Space Skipping',
          val: `${skipPct.toFixed(1)}%`,
          detail: `${s.empty_leaf_bricks.toLocaleString()} empty leaf octants skipped in O(1) out of ${s.total_leaf_bricks.toLocaleString()} total leaves`,
        },
        {
          label: `${s.ray_count}-Ray Sightline Traversal`,
          val: fmtRayTime(s.sightline_traversal_us),
          detail: `SVO ${s.svo_voxel_samples.toLocaleString()} samples (${s.ray_nodes_skipped.toLocaleString()} empty nodes skipped) vs. dense ${fmtRayTime(s.dense_traversal_us)} | mean column diff ${(s.column_density_rel_diff * 100).toFixed(2)}%`,
        },
      ];

      tbody.innerHTML = rows
        .map(
          (r) => `
          <tr>
            <td><strong>${escapeHtml(r.label)}</strong></td>
            <td class="num" style="font-weight:700;color:var(--accent-text);">${escapeHtml(r.val)}</td>
            <td style="color:var(--text-secondary);font-size:11.5px;">${escapeHtml(r.detail)}</td>
          </tr>`,
        )
        .join('');
    }
  }

  private exportBenchmarkJson(): void {
    if (!this.benchmark) return;
    const blob = new Blob([JSON.stringify(this.benchmark, null, 2)], {
      type: 'application/json',
    });
    this.downloadBlob(blob, `halosight_benchmark_${this.benchmark.n_cells}.json`);
    this.options.onNotify?.('Exported Benchmark JSON', `${this.benchmark.n_cells} cells`);
  }

  private exportBenchmarkCsv(): void {
    if (!this.benchmark) return;
    const header = [
      'stage_id',
      'name',
      'category',
      'accelerated_ms',
      'baseline_ms',
      'speedup_x',
      'throughput_value',
      'throughput_unit',
      'detail',
    ].join(',');
    const rows = this.benchmark.stages.map((s) =>
      [
        s.id,
        s.name,
        s.category,
        s.accelerated_ms,
        s.baseline_ms,
        s.speedup_x,
        s.throughput_value,
        s.throughput_unit,
        s.detail,
      ]
        .map((cell) => escapeCsvCell(cell))
        .join(','),
    );
    const csv = [header, ...rows].join('\n') + '\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    this.downloadBlob(blob, `halosight_benchmark_${this.benchmark.n_cells}.csv`);
    this.options.onNotify?.('Exported Benchmark CSV', `${this.benchmark.stages.length} stages`);
  }

  private downloadBlob(blob: Blob, filename: string): void {
    triggerBlobDownload(blob, filename);
  }

  private async fetchHdf5Plan(): Promise<void> {
    this.hdf5PlanAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.hdf5PlanAbortCtrl = ctrl;
    const seq = ++this.hdf5PlanSeq;
    try {
      const payload = {
        path: this.plannerPath || undefined,
        preset: this.plannerPath ? undefined : this.plannerPreset,
        ram_budget_mb: this.plannerBudgetMb,
        subbox_fraction: this.plannerSubboxPct / 100,
        selected_fields: Array.from(this.plannerFields),
      };
      const res = await fetch(`${API_BASE}/api/perf/hdf5-plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(payload),
      });
      if (!this.openFlag || ctrl.signal.aborted || seq !== this.hdf5PlanSeq) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const plan = (await res.json()) as Hdf5StreamingPlan;
      if (!this.openFlag || ctrl.signal.aborted || seq !== this.hdf5PlanSeq) return;
      this.hdf5Plan = plan;
      this.updateHdf5PlanDom();
      this.redrawVisibleCharts();
    } catch (err) {
      if (!this.openFlag || ctrl.signal.aborted || seq !== this.hdf5PlanSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.options.onNotify?.('Streaming plan error', msg);
    } finally {
      if (this.hdf5PlanAbortCtrl === ctrl) {
        this.hdf5PlanAbortCtrl = null;
      }
    }
  }

  private updateHdf5PlanDom(): void {
    const p = this.hdf5Plan;
    if (!p) return;
    const set = (slot: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };

    const fmtRam = (mb: number) =>
      mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;

    set('plan-full-ram', fmtRam(p.full_load_ram_mb));
    set(
      'plan-disk',
      `${p.total_disk_gb.toFixed(2)} GB on disk | ${p.shard_count} shard${p.shard_count === 1 ? '' : 's'}`,
    );
    set('plan-stream-ram', fmtRam(p.streaming_peak_ram_mb));
    set(
      'plan-savings',
      `Saves ${p.ram_savings_pct.toFixed(1)}% RAM (${p.target_loaded_cells.toLocaleString()} loaded cells)`,
    );
    set('plan-chunk', `${(p.optimal_chunk_cells / 1024).toFixed(0)}k / chunk`);
    set(
      'plan-stride',
      `${p.stride_step}x stride | ${p.estimated_chunks.toLocaleString()} chunks total`,
    );
    set('plan-speedup', `${p.first_frame_speedup_x.toFixed(1)}x faster`);
    set('plan-mode', `${p.recommended_mode} (${p.inspect_ms.toFixed(2)} ms inspect)`);
    set(
      'plan-dataset-title',
      `${p.dataset_name} | ${p.sim_code} | ${p.estimated_total_cells.toLocaleString()} total cells`,
    );

    const notesEl = this.el.querySelector<HTMLElement>('[data-slot="plan-notes"]');
    if (notesEl) {
      notesEl.innerHTML = p.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('');
    }

    const tbody = this.el.querySelector<HTMLElement>('[data-slot="plan-fields-tbody"]');
    if (tbody) {
      tbody.innerHTML = p.fields
        .map(
          (f) => `
          <tr style="${f.included ? '' : 'opacity:0.55;'}">
            <td><strong>${escapeHtml(f.field)}</strong></td>
            <td style="font-family:var(--font-mono);font-size:11px;color:var(--text-secondary);">${escapeHtml(f.hdf5_dataset)}</td>
            <td>${escapeHtml(f.dtype)}</td>
            <td class="num">${f.bytes_per_cell}</td>
            <td class="num">${f.full_ram_mb.toFixed(1)}</td>
            <td class="num" style="font-weight:650;color:${f.included ? 'var(--accent-text)' : 'var(--text-muted)'};">${f.streamed_ram_mb.toFixed(1)}</td>
            <td>${f.included ? 'Streamed' : 'Skipped'}</td>
          </tr>`,
        )
        .join('');
    }
  }

  private redrawVisibleCharts(): void {
    if (!this.openFlag) return;
    if (this.activeTab === 'telemetry') {
      this.drawLatencyChart();
    } else if (this.activeTab === 'benchmarks') {
      this.drawBenchmarkSpeedupChart();
      this.drawBenchmarkThroughputChart();
    } else if (this.activeTab === 'memory') {
      this.drawMemoryDonutChart();
      this.drawMemoryStackedChart();
    } else if (this.activeTab === 'hdf5') {
      this.drawHdf5PlanChart();
    }
  }

  private drawLatencyChart(): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="latency"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 600, 270, 300, 270);
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const pal = paletteTokens();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    const rows = this.telemetry?.endpoint_latencies ?? [];
    if (rows.length === 0) {
      ctx.fillStyle = pal.muted;
      ctx.font = `13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Awaiting live /api/perf/telemetry samples...', width / 2, height / 2);
      return;
    }

    const padL = 162;
    const padR = 76;
    const padT = 32;
    const padB = 30;
    const plotW = Math.max(80, width - padL - padR);
    const plotH = Math.max(80, height - padT - padB);

    const maxMs = Math.max(
      10,
      ...rows.map((r) => Math.max(r.p95_ms, r.p50_ms)),
    ) * 1.18;

    // Legend top-right
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.blue;
    ctx.fillRect(padL, 10, 12, 9);
    ctx.fillStyle = pal.text;
    ctx.fillText('p50 median (ms)', padL + 17, 18);

    ctx.fillStyle = pal.gold;
    ctx.fillRect(padL + 132, 10, 12, 9);
    ctx.fillStyle = pal.text;
    ctx.fillText('p95 tail (ms)', padL + 149, 18);

    // Vertical grid lines
    const ticks = 4;
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let t = 0; t <= ticks; t++) {
      const frac = t / ticks;
      const x = padL + frac * plotW;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.fillText(`${(maxMs * frac).toFixed(maxMs < 20 ? 1 : 0)} ms`, x, height - 10);
    }

    const rowH = plotH / rows.length;
    rows.forEach((row, idx) => {
      const cy = padT + idx * rowH + rowH * 0.5;
      const barH = Math.min(11, Math.max(7, rowH * 0.28));

      // Row label
      ctx.fillStyle = pal.text;
      ctx.font = `600 11.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(row.label, padL - 10, cy + 4);

      const p50W = row.count > 0 ? Math.max(3, (row.p50_ms / maxMs) * plotW) : 0;
      const p95W = row.count > 0 ? Math.max(3, (row.p95_ms / maxMs) * plotW) : 0;

      // Track background
      ctx.fillStyle = pal.grid;
      ctx.fillRect(padL, cy - barH - 1, plotW, barH);
      ctx.fillRect(padL, cy + 2, plotW, barH);

      if (row.count > 0) {
        ctx.fillStyle = pal.blue;
        ctx.fillRect(padL, cy - barH - 1, p50W, barH);

        ctx.fillStyle = pal.gold;
        ctx.fillRect(padL, cy + 2, p95W, barH);

        ctx.fillStyle = pal.text;
        ctx.font = `600 11px ${UI_MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText(
          `${row.p95_ms.toFixed(1)} ms`,
          padL + Math.max(p50W, p95W) + 7,
          cy + 4,
        );
      } else {
        ctx.fillStyle = pal.muted;
        ctx.font = `11px ${UI_SANS}`;
        ctx.textAlign = 'left';
        ctx.fillText('idle (0 reqs)', padL + 8, cy + 4);
      }
    });
  }

  private drawBenchmarkSpeedupChart(): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="bench-speedup"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 600, 240, 300, 240);
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const pal = paletteTokens();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    const b = this.benchmark;
    if (!b) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Click "Run Engine Benchmark" to plot speedup ratios', width / 2, height / 2);
      return;
    }

    const stages = b.stages;
    const padL = 138;
    const padR = 54;
    const padT = 22;
    const padB = 28;
    const plotW = Math.max(80, width - padL - padR);
    const plotH = Math.max(80, height - padT - padB);
    const maxSp = Math.max(2.0, ...stages.map((s) => s.speedup_x)) * 1.18;

    // Grid + 1.0x reference dashed line
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let t = 0; t <= 4; t++) {
      const frac = t / 4;
      const x = padL + frac * plotW;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.font = `10.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${(maxSp * frac).toFixed(1)}x`, x, height - 8);
    }

    const xOne = padL + (1.0 / maxSp) * plotW;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = pal.coral;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(xOne, padT);
    ctx.lineTo(xOne, padT + plotH);
    ctx.stroke();
    ctx.restore();

    const colors = [pal.slate, pal.gold, pal.emerald, pal.blue, pal.violet];
    const compactNames: Record<string, string> = {
      morton_bvh_build: 'Morton BVH Build',
      bvh_ray_query: 'BVH Ray Query',
      tile_column_projection: 'Rayon Projection',
      vectorized_voigt: 'Voigt 4-Wide',
      radix2_fft_1d: 'Radix-2 FFT 1D',
    };
    const rowH = plotH / stages.length;
    stages.forEach((st, idx) => {
      const cy = padT + idx * rowH + rowH * 0.5;
      const barH = Math.min(20, Math.max(12, rowH * 0.56));
      const bw = Math.max(4, (st.speedup_x / maxSp) * plotW);

      ctx.fillStyle = pal.text;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(compactNames[st.id] ?? st.name.slice(0, 18), padL - 10, cy + 4);

      ctx.fillStyle = colors[idx % colors.length];
      ctx.fillRect(padL, cy - barH / 2, bw, barH);

      ctx.fillStyle = pal.text;
      ctx.font = `700 11px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(`${st.speedup_x.toFixed(2)}x`, padL + bw + 6, cy + 4);
    });
  }

  private drawBenchmarkThroughputChart(): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="bench-throughput"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 600, 240, 300, 240);
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const pal = paletteTokens();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    const b = this.benchmark;
    if (!b) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Throughput (Mcells/s & Mpts/s) will appear after run', width / 2, height / 2);
      return;
    }

    const stages = b.stages;
    const padL = 32;
    const padR = 16;
    const padT = 36;
    const padB = 46;
    const plotW = Math.max(80, width - padL - padR);
    const plotH = Math.max(80, height - padT - padB);

    // Log-friendly scaling when ray query throughput vastly exceeds projection
    const vals = stages.map((s) => Math.max(0.01, s.throughput_value));
    const maxVal = Math.max(...vals) * 1.45;
    const useLog = maxVal / Math.min(...vals) > 25;

    const mapY = (v: number) => {
      if (useLog) {
        const lo = Math.log10(Math.min(0.1, ...vals));
        const hi = Math.log10(maxVal);
        const frac = (Math.log10(Math.max(1e-3, v)) - lo) / Math.max(0.5, hi - lo);
        return padT + plotH * (1 - Math.max(0.08, Math.min(0.92, frac)));
      }
      return padT + plotH * (1 - Math.min(0.92, v / maxVal));
    };

    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let t = 0; t <= 4; t++) {
      const y = padT + (t / 4) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    ctx.fillStyle = pal.muted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(useLog ? 'Log-scaled throughput' : 'Linear throughput', padL, 14);

    const colW = plotW / stages.length;
    const colors = [pal.slate, pal.gold, pal.emerald, pal.blue, pal.violet];
    const shortLabels = ['BVH Build', 'Ray Query', 'Projection', 'Voigt 4x', 'FFT 1D'];

    stages.forEach((st, idx) => {
      const cx = padL + idx * colW + colW * 0.5;
      const bw = Math.min(46, colW * 0.58);
      const topY = mapY(st.throughput_value);
      const bh = Math.max(6, padT + plotH - topY);

      ctx.fillStyle = colors[idx % colors.length];
      ctx.fillRect(cx - bw / 2, topY, bw, bh);

      ctx.fillStyle = pal.text;
      ctx.font = `700 10.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(
        st.throughput_value >= 100
          ? `${Math.round(st.throughput_value)}`
          : st.throughput_value.toFixed(1),
        cx,
        Math.max(padT + 10, topY - 5),
      );

      ctx.fillStyle = pal.text;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.fillText(shortLabels[idx] ?? st.category, cx, padT + plotH + 16);

      ctx.fillStyle = pal.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.fillText(st.throughput_unit, cx, padT + plotH + 30);
    });
  }

  private drawMemoryDonutChart(): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="memory-donut"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 600, 260, 300, 260);
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const pal = paletteTokens();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    const mb = this.telemetry?.memory_breakdown;
    if (!mb) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Loading server memory telemetry...', width / 2, height / 2);
      return;
    }

    const slices = [
      { label: 'Gas SoA Buffers', mb: mb.snapshot_gas_mb, color: pal.gold },
      { label: 'Spatial Index', mb: mb.spatial_index_mb, color: pal.blue },
      { label: 'Object LRU Cache', mb: mb.object_cache_mb, color: pal.emerald },
      { label: '3D Tile / Viz Cache', mb: mb.local_viz_cache_mb, color: pal.violet },
      { label: 'Rust Runtime & HTTP', mb: Math.max(1, mb.runtime_other_mb), color: pal.slate },
    ];
    const total = Math.max(1, slices.reduce((acc, s) => acc + s.mb, 0));

    const cx = Math.min(width * 0.3, 130);
    const cy = height * 0.5;
    const rOuter = Math.min(cx - 18, height * 0.4);
    const rInner = rOuter * 0.58;

    let angle = -Math.PI / 2;
    for (const s of slices) {
      const sweep = (s.mb / total) * Math.PI * 2;
      if (sweep <= 0.002) continue;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, rOuter, angle, angle + sweep);
      ctx.closePath();
      ctx.fillStyle = s.color;
      ctx.fill();
      angle += sweep;
    }

    // Donut hole
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
    ctx.fillStyle = pal.bg;
    ctx.fill();

    ctx.fillStyle = pal.text;
    ctx.font = `700 16px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.fillText(`${mb.total_rss_mb.toFixed(0)} MB`, cx, cy + 2);
    ctx.fillStyle = pal.muted;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillText('Live RSS', cx, cy + 18);

    // Right-side legend
    const legX = cx + rOuter + 24;
    let legY = Math.max(36, cy - (slices.length * 32) / 2);
    for (const s of slices) {
      const pct = (s.mb / total) * 100;
      ctx.fillStyle = s.color;
      ctx.fillRect(legX, legY - 9, 11, 11);

      ctx.fillStyle = pal.text;
      ctx.font = `600 12px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(s.label, legX + 17, legY);

      ctx.fillStyle = pal.muted;
      ctx.font = `11px ${UI_MONO}`;
      ctx.fillText(`${s.mb.toFixed(1)} MB (${pct.toFixed(1)}%)`, legX + 17, legY + 14);
      legY += 36;
    }
  }

  private drawMemoryStackedChart(): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="memory-stacked"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 600, 260, 300, 260);
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const pal = paletteTokens();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    const mb = this.telemetry?.memory_breakdown;
    const plan = this.hdf5Plan;

    const bars = [
      {
        label: 'Live Process RSS',
        val: mb ? mb.total_rss_mb : 0,
        color: pal.blue,
        sub: mb?.peak_rss_mb ? `Peak ${mb.peak_rss_mb.toFixed(0)} MB` : 'Current resident',
      },
      {
        label: 'Streaming Budget',
        val: plan ? plan.streaming_peak_ram_mb : 256,
        color: pal.emerald,
        sub: plan ? `Saves ${plan.ram_savings_pct.toFixed(1)}%` : 'Hyperslab bounded',
      },
      {
        label: 'Full-Box Naive Load',
        val: plan ? plan.full_load_ram_mb : 4096,
        color: pal.coral,
        sub: plan ? plan.dataset_name.slice(0, 22) : 'Unchunked multi-GB',
      },
    ];

    const padL = 162;
    const padR = 78;
    const padT = 34;
    const padB = 34;
    const plotW = Math.max(80, width - padL - padR);
    const plotH = Math.max(80, height - padT - padB);
    const maxV = Math.max(64, ...bars.map((b) => b.val)) * 1.15;

    ctx.fillStyle = pal.muted;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Resident RAM vs. Streaming Hyperslab Envelope (MB)', padL, 18);

    const rowH = plotH / bars.length;
    bars.forEach((b, idx) => {
      const cy = padT + idx * rowH + rowH * 0.5;
      const barH = 22;
      const bw = Math.max(6, (b.val / maxV) * plotW);

      ctx.fillStyle = pal.text;
      ctx.font = `600 11.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(b.label, padL - 10, cy + 2);
      ctx.fillStyle = pal.muted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.fillText(b.sub, padL - 10, cy + 15);

      ctx.fillStyle = pal.grid;
      ctx.fillRect(padL, cy - barH / 2, plotW, barH);
      ctx.fillStyle = b.color;
      ctx.fillRect(padL, cy - barH / 2, bw, barH);

      ctx.fillStyle = pal.text;
      ctx.font = `700 11px ${UI_MONO}`;
      ctx.textAlign = 'left';
      const valText =
        b.val >= 1024 ? `${(b.val / 1024).toFixed(2)} GB` : `${b.val.toFixed(0)} MB`;
      ctx.fillText(valText, padL + bw + 7, cy + 4);
    });
  }

  private drawHdf5PlanChart(): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="hdf5-plan"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 600, 220, 300, 220);
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const pal = paletteTokens();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    const p = this.hdf5Plan;
    if (!p) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Computing HDF5 streaming chunk plan...', width / 2, height / 2);
      return;
    }

    const padL = 184;
    const padR = 92;
    const padT = 26;
    const padB = 28;
    const plotW = Math.max(80, width - padL - padR);
    const plotH = Math.max(80, height - padT - padB);
    const maxMb = Math.max(p.full_load_ram_mb, p.ram_budget_mb, 64) * 1.12;

    const rows = [
      { label: 'Full Unchunked Load', mb: p.full_load_ram_mb, color: pal.coral },
      { label: 'Configured RAM Budget', mb: p.ram_budget_mb, color: pal.gold },
      { label: 'Streaming Partial-Chunk', mb: p.streaming_peak_ram_mb, color: pal.emerald },
    ];

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let t = 0; t <= 4; t++) {
      const frac = t / 4;
      const x = padL + frac * plotW;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      const v = maxMb * frac;
      ctx.fillStyle = pal.muted;
      ctx.font = `10.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(v >= 1024 ? `${(v / 1024).toFixed(1)} GB` : `${Math.round(v)} MB`, x, height - 8);
    }

    const rowH = plotH / rows.length;
    rows.forEach((r, idx) => {
      const cy = padT + idx * rowH + rowH * 0.5;
      const bh = Math.min(26, rowH * 0.56);
      const bw = Math.max(5, (r.mb / maxMb) * plotW);

      ctx.fillStyle = pal.text;
      ctx.font = `600 11.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(r.label, padL - 10, cy + 4);

      ctx.fillStyle = pal.grid;
      ctx.fillRect(padL, cy - bh / 2, plotW, bh);
      ctx.fillStyle = r.color;
      ctx.fillRect(padL, cy - bh / 2, bw, bh);

      ctx.fillStyle = pal.text;
      ctx.font = `700 11px ${UI_MONO}`;
      ctx.textAlign = 'left';
      const label = r.mb >= 1024 ? `${(r.mb / 1024).toFixed(2)} GB` : `${r.mb.toFixed(1)} MB`;
      ctx.fillText(label, padL + bw + 8, cy + 4);
    });
  }
}
