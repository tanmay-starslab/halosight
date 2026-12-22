import '../styles/perf-profiler-modal.css';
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
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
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
  onOpen?: () => void;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNonNeg(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function finiteNonNegOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function finiteNonNegInt(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : fallback;
}

function fmtFinite(value: unknown, digits = 1, fallback = '--'): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : fallback;
}

function fmtExpFinite(value: unknown, digits = 2, fallback = '--'): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toExponential(digits)
    : fallback;
}

function fmtCount(value: unknown, fallback = '0'): string {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value).toLocaleString()
    : fallback;
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function safeString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function isValidPerfTab(value: string | undefined): value is PerfTabId {
  return value === 'telemetry' || value === 'benchmarks' || value === 'memory' || value === 'hdf5';
}

function normalizeTelemetryPayload(raw: unknown): PerfTelemetryResponse | null {
  if (!isRecord(raw)) return null;
  const snap = isRecord(raw.active_snapshot) ? raw.active_snapshot : {};
  const mem = isRecord(raw.memory_breakdown) ? raw.memory_breakdown : {};
  const rawCaches = Array.isArray(raw.caches) ? raw.caches : [];
  const rawLatencies = Array.isArray(raw.endpoint_latencies) ? raw.endpoint_latencies : [];

  const caches: CacheBucketPerf[] = rawCaches.filter(isRecord).map((c) => ({
    name: safeString(c.name, 'Cache'),
    entries: finiteNonNegInt(c.entries, 0),
    used_mb: finiteNonNeg(c.used_mb, 0),
    max_mb: finiteNonNegOrNull(c.max_mb),
    hits: finiteNonNegInt(c.hits, 0),
    misses: finiteNonNegInt(c.misses, 0),
    evictions: finiteNonNegInt(c.evictions, 0),
    hit_rate_pct: clampNumber(finiteNonNeg(c.hit_rate_pct, 0), 0, 100, 0),
  }));

  const endpoint_latencies: EndpointFamilyLatency[] = rawLatencies
    .filter(isRecord)
    .map((row) => ({
      family: safeString(row.family, 'api'),
      label: safeString(row.label, safeString(row.family, 'API')),
      count: finiteNonNegInt(row.count, 0),
      window_samples: finiteNonNegInt(row.window_samples, 0),
      p50_ms: finiteNonNeg(row.p50_ms, Number.NaN),
      p95_ms: finiteNonNeg(row.p95_ms, Number.NaN),
      max_ms: finiteNonNeg(row.max_ms, Number.NaN),
      mean_ms: finiteNonNeg(row.mean_ms, Number.NaN),
      recent_ms: Array.isArray(row.recent_ms)
        ? row.recent_ms.filter(
            (v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0,
          )
        : [],
    }));

  return {
    process_rss_mb: finiteNonNeg(raw.process_rss_mb, 0),
    process_peak_rss_mb: finiteNonNegOrNull(raw.process_peak_rss_mb),
    rss_source: safeString(raw.rss_source, 'unknown'),
    rayon_threads: finiteNonNegInt(raw.rayon_threads, 1),
    cpu_cores: finiteNonNegInt(raw.cpu_cores, 1),
    uptime_sec: finiteNonNeg(raw.uptime_sec, 0),
    engine_version: safeString(raw.engine_version, '0.0.0'),
    active_snapshot: {
      loaded: Boolean(snap.loaded),
      name: safeString(snap.name, 'Snapshot'),
      source: safeString(snap.source, ''),
      num_cells: finiteNonNegInt(snap.num_cells, 0),
      star_particles: finiteNonNegInt(snap.star_particles, 0),
      has_bfield: Boolean(snap.has_bfield),
      gas_buffers_mb: finiteNonNeg(snap.gas_buffers_mb, 0),
      spatial_index_mb: finiteNonNeg(snap.spatial_index_mb, 0),
      estimated_ram_mb: finiteNonNeg(snap.estimated_ram_mb, 0),
      kdtree_build_ms: finiteNonNegOrNull(snap.kdtree_build_ms),
    },
    caches,
    memory_breakdown: {
      snapshot_gas_mb: finiteNonNeg(mem.snapshot_gas_mb, 0),
      spatial_index_mb: finiteNonNeg(mem.spatial_index_mb, 0),
      object_cache_mb: finiteNonNeg(mem.object_cache_mb, 0),
      local_viz_cache_mb: finiteNonNeg(mem.local_viz_cache_mb, 0),
      runtime_other_mb: finiteNonNeg(mem.runtime_other_mb, 0),
      total_rss_mb: finiteNonNeg(mem.total_rss_mb, 0),
      peak_rss_mb: finiteNonNegOrNull(mem.peak_rss_mb),
    },
    total_tracked_requests: finiteNonNegInt(raw.total_tracked_requests, 0),
    total_raycasts: finiteNonNegInt(raw.total_raycasts, 0),
    total_voxelizations: finiteNonNegInt(raw.total_voxelizations, 0),
    last_raycast_ms: finiteNonNegOrNull(raw.last_raycast_ms),
    last_voigt_ms: finiteNonNegOrNull(raw.last_voigt_ms),
    last_voxelize_ms: finiteNonNegOrNull(raw.last_voxelize_ms),
    endpoint_latencies,
  };
}

function normalizeBenchmarkPayload(raw: unknown): BenchmarkReport | null {
  if (!isRecord(raw)) return null;
  const rawStages = Array.isArray(raw.stages) ? raw.stages : [];
  const stages: BenchmarkStage[] = rawStages.filter(isRecord).map((st) => ({
    id: safeString(st.id, 'stage'),
    name: safeString(st.name, 'Stage'),
    category: safeString(st.category, ''),
    accelerated_ms: finiteNonNeg(st.accelerated_ms, Number.NaN),
    baseline_ms: finiteNonNeg(st.baseline_ms, Number.NaN),
    speedup_x: finiteNonNeg(st.speedup_x, Number.NaN),
    throughput_value: finiteNonNeg(st.throughput_value, Number.NaN),
    throughput_unit: safeString(st.throughput_unit, ''),
    detail: safeString(st.detail, ''),
  }));
  return {
    n_cells: finiteNonNegInt(raw.n_cells, 0),
    rayon_threads: finiteNonNegInt(raw.rayon_threads, 1),
    total_elapsed_ms: finiteNonNeg(raw.total_elapsed_ms, 0),
    geometric_speedup_x: finiteNonNeg(raw.geometric_speedup_x, 0),
    bvh_nodes: finiteNonNegInt(raw.bvh_nodes, 0),
    bvh_depth: finiteNonNegInt(raw.bvh_depth, 0),
    bvh_memory_kb: finiteNonNeg(raw.bvh_memory_kb, 0),
    verification_passed: Boolean(raw.verification_passed),
    max_projection_rel_diff: finiteNonNeg(raw.max_projection_rel_diff, Number.NaN),
    missed_ray_cells: finiteNonNegInt(raw.missed_ray_cells, 0),
    stages,
  };
}

function normalizeSvoBenchmarkPayload(raw: unknown): SvoBenchmarkReport | null {
  if (!isRecord(raw)) return null;
  return {
    source_label: safeString(raw.source_label, 'snapshot'),
    snapshot_cells: finiteNonNegInt(raw.snapshot_cells, 0),
    field: safeString(raw.field, 'density'),
    max_depth: finiteNonNegInt(raw.max_depth, 0),
    brick_size: finiteNonNegInt(raw.brick_size, 0),
    padded_brick_size: finiteNonNegInt(raw.padded_brick_size, 0),
    effective_uniform_dim: finiteNonNegInt(raw.effective_uniform_dim, 0),
    rayon_threads: finiteNonNegInt(raw.rayon_threads, 1),
    octree_build_ms: finiteNonNeg(raw.octree_build_ms, 0),
    brick_build_ms: finiteNonNeg(raw.brick_build_ms, 0),
    brick_mcells_per_sec: finiteNonNeg(raw.brick_mcells_per_sec, 0),
    sampled_bricks: finiteNonNegInt(raw.sampled_bricks, 0),
    voxels_per_brick: finiteNonNegInt(raw.voxels_per_brick, 0),
    total_voxels_built: finiteNonNegInt(raw.total_voxels_built, 0),
    total_nodes: finiteNonNegInt(raw.total_nodes, 0),
    total_leaf_bricks: finiteNonNegInt(raw.total_leaf_bricks, 0),
    active_leaf_bricks: finiteNonNegInt(raw.active_leaf_bricks, 0),
    empty_leaf_bricks: finiteNonNegInt(raw.empty_leaf_bricks, 0),
    empty_space_skip_fraction: clampNumber(
      finiteNonNeg(raw.empty_space_skip_fraction, 0),
      0,
      1,
      0,
    ),
    empty_space_skip_pct: clampNumber(finiteNonNeg(raw.empty_space_skip_pct, 0), 0, 100, 0),
    dense_equivalent_mb: finiteNonNeg(raw.dense_equivalent_mb, 0),
    svo_sparse_mb: finiteNonNeg(raw.svo_sparse_mb, 0),
    memory_compression_ratio: finiteNonNeg(raw.memory_compression_ratio, 0),
    ray_count: finiteNonNegInt(raw.ray_count, 0),
    sightline_traversal_us: finiteNonNeg(raw.sightline_traversal_us, 0),
    dense_traversal_us: finiteNonNeg(raw.dense_traversal_us, 0),
    traversal_speedup_x: finiteNonNeg(raw.traversal_speedup_x, 0),
    svo_voxel_samples: finiteNonNegInt(raw.svo_voxel_samples, 0),
    dense_voxel_samples: finiteNonNegInt(raw.dense_voxel_samples, 0),
    ray_nodes_visited: finiteNonNegInt(raw.ray_nodes_visited, 0),
    ray_nodes_skipped: finiteNonNegInt(raw.ray_nodes_skipped, 0),
    column_density_rel_diff: finiteNonNeg(raw.column_density_rel_diff, 0),
    total_elapsed_ms: finiteNonNeg(raw.total_elapsed_ms, 0),
  };
}

function normalizeHdf5PlanPayload(raw: unknown): Hdf5StreamingPlan | null {
  if (!isRecord(raw)) return null;
  const rawFields = Array.isArray(raw.fields) ? raw.fields : [];
  const rawNotes = Array.isArray(raw.notes) ? raw.notes : [];
  return {
    dataset_name: safeString(raw.dataset_name, 'Dataset'),
    source_kind: safeString(raw.source_kind, ''),
    sim_code: safeString(raw.sim_code, ''),
    format: safeString(raw.format, 'hdf5'),
    shard_count: finiteNonNegInt(raw.shard_count, 0),
    total_disk_gb: finiteNonNeg(raw.total_disk_gb, 0),
    estimated_total_cells: finiteNonNegInt(raw.estimated_total_cells, 0),
    target_loaded_cells: finiteNonNegInt(raw.target_loaded_cells, 0),
    subbox_fraction: clampNumber(finiteNonNeg(raw.subbox_fraction, 0), 0, 1, 0),
    ram_budget_mb: finiteNonNeg(raw.ram_budget_mb, 0),
    optimal_chunk_cells: finiteNonNegInt(raw.optimal_chunk_cells, 0),
    stride_step: finiteNonNegInt(raw.stride_step, 1),
    estimated_chunks: finiteNonNegInt(raw.estimated_chunks, 0),
    full_load_ram_mb: finiteNonNeg(raw.full_load_ram_mb, 0),
    streaming_peak_ram_mb: finiteNonNeg(raw.streaming_peak_ram_mb, 0),
    ram_savings_pct: clampNumber(finiteNonNeg(raw.ram_savings_pct, 0), 0, 100, 0),
    first_frame_speedup_x: finiteNonNeg(raw.first_frame_speedup_x, 0),
    recommended_mode: safeString(raw.recommended_mode, 'streaming'),
    inspect_ms: finiteNonNeg(raw.inspect_ms, 0),
    fields: rawFields.filter(isRecord).map((f) => ({
      field: safeString(f.field, ''),
      hdf5_dataset: safeString(f.hdf5_dataset, ''),
      dtype: safeString(f.dtype, ''),
      components: finiteNonNegInt(f.components, 1),
      bytes_per_cell: finiteNonNegInt(f.bytes_per_cell, 0),
      included: Boolean(f.included),
      full_ram_mb: finiteNonNeg(f.full_ram_mb, 0),
      streamed_ram_mb: finiteNonNeg(f.streamed_ram_mb, 0),
    })),
    notes: rawNotes.filter((n): n is string => typeof n === 'string'),
  };
}

function sanitizePlannerPath(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    }
  }
  return out.trim().slice(0, 1024);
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
      webgl2 =
        typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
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
  const perfMem =
    typeof performance !== 'undefined'
      ? (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory
      : undefined;
  const jsHeapMb =
    perfMem &&
    typeof perfMem.usedJSHeapSize === 'number' &&
    Number.isFinite(perfMem.usedJSHeapSize) &&
    perfMem.usedJSHeapSize >= 0
      ? Math.round((perfMem.usedJSHeapSize / (1024 * 1024)) * 10) / 10
      : null;

  const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  const rawHw = nav?.hardwareConcurrency;
  const hwConcurrency =
    typeof rawHw === 'number' && Number.isFinite(rawHw) && rawHw > 0 ? Math.trunc(rawHw) : 1;

  return {
    webgpu,
    webgl2,
    renderer,
    dpr,
    hwConcurrency,
    jsHeapMb,
  };
}

function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0s';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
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
  private destroyed = false;
  private activeTab: PerfTabId = 'telemetry';
  private autoRefresh = true;
  private refreshTimer: number | null = null;
  private redrawRafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private shellAbortCtrl: AbortController | null = null;
  private unsubStore: (() => void) | null = null;
  private telemetryAbortCtrl: AbortController | null = null;
  private telemetrySeq = 0;
  private hdf5PlanAbortCtrl: AbortController | null = null;
  private hdf5PlanSeq = 0;
  private benchAbortCtrl: AbortController | null = null;
  private benchSeq = 0;
  private svoBenchAbortCtrl: AbortController | null = null;
  private svoBenchSeq = 0;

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
    this.clientCaps = probeClientCapabilities();

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop pp-backdrop';
    this.el.dataset.modal = 'perf-profiler';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && changed.has('theme')) {
        this.scheduleRedraw();
      }
    });
  }

  private scheduleRedraw(): void {
    if (this.destroyed || !this.openFlag) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawVisibleCharts();
      return;
    }
    this.cancelScheduledRedraw();
    this.redrawRafId = requestAnimationFrame(() => {
      this.redrawRafId = null;
      if (!this.destroyed && this.openFlag) {
        this.redrawVisibleCharts();
      }
    });
  }

  private cancelScheduledRedraw(): void {
    if (this.redrawRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.redrawRafId);
      }
      this.redrawRafId = null;
    }
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: PerfTabId): void {
    if (this.destroyed) return;
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate();
    if (isValidPerfTab(tab)) {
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
    this.scheduleRedraw();
    this._bindRovingTablists();
    this.options.onOpen?.();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.cancelScheduledRedraw();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.stopAutoRefresh();
    this.abortPendingRequests();
    this.el?.classList?.remove('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    this.options.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._unbindRovingTablists();
    this.openFlag = false;
    this.cancelScheduledRedraw();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.stopAutoRefresh();
    this.abortPendingRequests();
    this.shellAbortCtrl?.abort();
    this.shellAbortCtrl = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.el?.remove?.();
  }

  private abortPendingRequests(): void {
    this.telemetryAbortCtrl?.abort();
    this.telemetryAbortCtrl = null;
    this.telemetrySeq = (this.telemetrySeq ?? 0) + 1;
    this.hdf5PlanAbortCtrl?.abort();
    this.hdf5PlanAbortCtrl = null;
    this.hdf5PlanSeq = (this.hdf5PlanSeq ?? 0) + 1;
    this.benchAbortCtrl?.abort();
    this.benchAbortCtrl = null;
    this.benchSeq = (this.benchSeq ?? 0) + 1;
    this.svoBenchAbortCtrl?.abort();
    this.svoBenchAbortCtrl = null;
    this.svoBenchSeq = (this.svoBenchSeq ?? 0) + 1;
    this.benchRunning = false;
    this.svoBenchRunning = false;
    const benchBtn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="run-benchmark"]');
    if (benchBtn) {
      benchBtn.disabled = false;
      benchBtn.textContent = 'Run Engine Benchmark';
    }
    const svoBtn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="run-svo-benchmark"]');
    if (svoBtn) {
      svoBtn.disabled = false;
      svoBtn.textContent = 'Run SVO Benchmark';
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="pp-card" role="dialog" aria-modal="true" tabindex="-1" aria-label="Performance and Memory Profiler">
        <div class="pp-head">
          <div class="pp-head-left">
            <span class="pp-title">Performance &amp; Memory Profiler</span>
            <span class="pp-badge is-gold mono" data-slot="engine-badge">Pure-Rust Rayon Engine</span>
            <span class="pp-badge mono" data-slot="live-status" role="status" aria-live="polite">Connecting</span>
          </div>
          <div class="pp-head-right">
            <button
              type="button"
              class="pp-btn is-active"
              aria-pressed="true"
              data-action="toggle-auto"
              data-cursor="pointer"
              data-tip-title="Auto-Refresh Telemetry"
              data-tip="Poll /api/perf/telemetry every 2 seconds for live RSS, cache hit rates, and rolling latency bars."
            >Live 2s: On</button>
            <button
              type="button"
              class="pp-btn"
              data-action="refresh-now"
              data-cursor="pointer"
              data-tip-title="Refresh Now"
              data-tip="Fetch an immediate live telemetry snapshot from the local Rust server."
            >${iconSvg('refresh', 13)}<span>Refresh</span></button>
            <button
              type="button"
              class="pp-btn"
              data-action="toggle-hud"
              data-cursor="pointer"
              data-tip-title="Toggle Compact GPU/FPS HUD"
              data-tip="Show or hide the compact floating WebGL2 FPS and RSS pill over the 3D viewport."
            >Compact HUD</button>
            <button
              type="button"
              class="icon-btn"
              data-action="close"
              data-cursor="pointer"
              aria-label="Close Performance Profiler"
              data-tip-title="Close Profiler"
              data-tip="Dismiss the Performance & Memory Profiler (Esc)."
            >${iconSvg('close', 14)}</button>
          </div>
        </div>

        <div class="pp-tabs" role="tablist" aria-label="Profiler Studio Views">
          <button type="button" id="pp-tab-telemetry" class="pp-tab active" role="tab" tabindex="0" aria-selected="true" aria-controls="pp-panel-telemetry" data-tab="telemetry" data-cursor="pointer"
            data-tip-title="Live Telemetry &amp; Latency Waterfall"
            data-tip="Inspect server process RSS, Rayon worker pool, active snapshot memory, GPU capabilities, and per-API p50/p95 latencies."
          >Live Telemetry &amp; Latency</button>
          <button type="button" id="pp-tab-benchmarks" class="pp-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="pp-panel-benchmarks" data-tab="benchmarks" data-cursor="pointer"
            data-tip-title="Engine Micro-Benchmarks"
            data-tip="Run a bounded pure-Rust benchmark suite testing Morton Z-order BVH, Rayon tile projection, vectorized Voigt, and Radix-2 FFT."
          >Engine Micro-Benchmarks</button>
          <button type="button" id="pp-tab-memory" class="pp-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="pp-panel-memory" data-tab="memory" data-cursor="pointer"
            data-tip-title="Memory &amp; Cache Breakdown"
            data-tip="Visualize process RSS segments across gas buffers, spatial index, LRU caches, and persistent derived disk cache hit rates."
          >Memory &amp; Cache Breakdown</button>
          <button type="button" id="pp-tab-hdf5" class="pp-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="pp-panel-hdf5" data-tab="hdf5" data-cursor="pointer"
            data-tip-title="Streaming HDF5 Planner"
            data-tip="Estimate Full-Load vs. Streaming Partial-Chunk RAM budgets and optimal hyperslab stride for TNG50-1, FIRE-2, and SIMBA-100."
          >Streaming HDF5 Planner</button>
        </div>

        <div class="pp-body">
          <!-- TAB 1: Live Telemetry & Latency Waterfall -->
          <section id="pp-panel-telemetry" class="pp-panel active" role="tabpanel" aria-labelledby="pp-tab-telemetry" aria-hidden="false" data-panel="telemetry">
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
                <button type="button" class="pp-btn" data-action="goto-bench" data-cursor="pointer">Open Micro-Benchmarks</button>
              </div>
              <div class="pp-canvas-wrap">
                <canvas role="img" class="pp-canvas tall" data-canvas="latency" data-cursor="crosshair" aria-label="Perf Profiler latency plot"></canvas>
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
                <tbody data-slot="latency-tbody"><tr><td colspan="6">${renderSkeletonLines({ label: 'Loading endpoint family latencies', widths: [68, 84, 56], compact: true })}</td></tr></tbody>
              </table>
            </div>
          </section>

          <!-- TAB 2: Engine Micro-Benchmarks -->
          <section id="pp-panel-benchmarks" class="pp-panel" role="tabpanel" aria-labelledby="pp-tab-benchmarks" aria-hidden="true" data-panel="benchmarks">
            <div class="pp-section">
              <div class="pp-toolbar">
                <div class="pp-btn-group">
                  <span class="pp-section-title" style="margin-right:6px;">Workload Size:</span>
                  <button type="button" class="pp-btn is-active" aria-pressed="true" data-bench-cells="16384" data-cursor="pointer"
                    data-tip-title="16,384 Gas Cells" data-tip="Fast sub-second synthetic CGM halo benchmark (16k cells)."
                  >16k cells</button>
                  <button type="button" class="pp-btn" aria-pressed="false" data-bench-cells="32768" data-cursor="pointer"
                    data-tip-title="32,768 Gas Cells" data-tip="Medium CGM halo benchmark (32k cells)."
                  >32k cells</button>
                  <button type="button" class="pp-btn" aria-pressed="false" data-bench-cells="65536" data-cursor="pointer"
                    data-tip-title="65,536 Gas Cells" data-tip="High-resolution halo benchmark (64k cells)."
                  >64k cells</button>
                </div>
                <div class="pp-btn-group">
                  <button type="button" class="pp-btn is-primary" data-action="run-benchmark" data-cursor="pointer"
                    data-tip-title="Run Pure-Rust Engine Benchmark"
                    data-tip="Executes Morton BVH build, 64-ray BVH query vs. linear scan, Rayon tile projection vs. single-thread, 4-wide Voigt, and Radix-2 FFT on the server."
                  >Run Engine Benchmark</button>
                  <button type="button" class="pp-btn" data-action="export-bench-json" data-cursor="pointer" disabled
                    data-tip-title="Export Benchmark JSON" data-tip="Download full reproducible BenchmarkReport as JSON."
                  >Export JSON</button>
                  <button type="button" class="pp-btn" data-action="export-bench-csv" data-cursor="pointer" disabled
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
                  <canvas role="img" class="pp-canvas" data-canvas="bench-speedup" data-cursor="crosshair" aria-label="Perf Profiler bench speedup plot"></canvas>
                </div>
              </div>
              <div class="pp-section">
                <div class="pp-section-head">
                  <div class="pp-section-title">Kernel Throughput (Mcells/s &amp; Mpts/s)</div>
                  <div class="pp-section-sub">Measured wall-clock throughput across Rayon workers</div>
                </div>
                <div class="pp-canvas-wrap">
                  <canvas role="img" class="pp-canvas" data-canvas="bench-throughput" data-cursor="crosshair" aria-label="Perf Profiler bench throughput plot"></canvas>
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
                  <button type="button" class="pp-btn" aria-pressed="false" data-svo-depth="3" data-cursor="pointer"
                    data-tip-title="Octree Max Depth 3" data-tip="Fast 128-cubed equivalent adaptive octree depth."
                  >Depth 3</button>
                  <button type="button" class="pp-btn is-active" aria-pressed="true" data-svo-depth="4" data-cursor="pointer"
                    data-tip-title="Octree Max Depth 4" data-tip="Standard 256-cubed equivalent adaptive octree depth."
                  >Depth 4</button>
                  <button type="button" class="pp-btn" aria-pressed="false" data-svo-depth="5" data-cursor="pointer"
                    data-tip-title="Octree Max Depth 5" data-tip="High-resolution 512-cubed equivalent adaptive octree depth."
                  >Depth 5</button>
                  <button type="button" class="pp-btn is-primary" data-action="run-svo-benchmark" data-cursor="pointer"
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
          <section id="pp-panel-memory" class="pp-panel" role="tabpanel" aria-labelledby="pp-tab-memory" aria-hidden="true" data-panel="memory">
            <div class="pp-two-col">
              <div class="pp-section">
                <div class="pp-section-head">
                  <div class="pp-section-title">Process RSS Memory Breakdown</div>
                  <div class="pp-section-sub">Snapshot SoA columns, spatial BVH/KD index, LRU caches &amp; runtime</div>
                </div>
                <div class="pp-canvas-wrap">
                  <canvas role="img" class="pp-canvas tall" data-canvas="memory-donut" data-cursor="crosshair" aria-label="Process RSS Memory Breakdown plot"></canvas>
                </div>
              </div>
              <div class="pp-section">
                <div class="pp-section-head">
                  <div class="pp-section-title">Memory Budget Allocation &amp; Streaming Savings</div>
                  <div class="pp-section-sub">Live resident memory vs. active HDF5 streaming savings projection</div>
                </div>
                <div class="pp-canvas-wrap">
                  <canvas role="img" class="pp-canvas tall" data-canvas="memory-stacked" data-cursor="crosshair" aria-label="Memory Budget Allocation & Streaming Savings plot"></canvas>
                </div>
              </div>
            </div>

            <div class="pp-section">
              <div class="pp-section-head">
                <div class="pp-section-title">In-Memory &amp; Persistent Disk LRU Caches</div>
                <div class="pp-section-sub">Live hit rates, evictions, and capacity utilization across all 4 studio cache tiers</div>
              </div>
              <div class="pp-cache-grid" data-slot="cache-cards"><div style="grid-column:1/-1;">${renderSkeletonCardStack({ label: 'Loading cache tier utilization', cards: [{ titleWidth: 46, lineWidths: [82], compact: true }, { titleWidth: 52, lineWidths: [74], compact: true }] })}</div></div>
            </div>
          </section>

          <!-- TAB 4: Streaming HDF5 Planner -->
          <section id="pp-panel-hdf5" class="pp-panel" role="tabpanel" aria-labelledby="pp-tab-hdf5" aria-hidden="true" data-panel="hdf5">
            <div class="pp-section">
              <div class="pp-toolbar">
                <div class="pp-btn-group">
                  <span class="pp-section-title" style="margin-right:6px;">Survey Preset:</span>
                  <button type="button" class="pp-btn is-active" aria-pressed="true" data-hdf5-preset="tng50-1" data-cursor="pointer">TNG50-1 (16 Shards)</button>
                  <button type="button" class="pp-btn" aria-pressed="false" data-hdf5-preset="fire2-m12i" data-cursor="pointer">FIRE-2 (snapdir_600)</button>
                  <button type="button" class="pp-btn" aria-pressed="false" data-hdf5-preset="simba-100" data-cursor="pointer">SIMBA-100 (31 GB)</button>
                  <button type="button" class="pp-btn" aria-pressed="false" data-hdf5-preset="tng50-cutout" data-cursor="pointer">TNG50 Cutout #590218</button>
                  <button type="button" class="pp-btn" aria-pressed="false" data-hdf5-preset="active" data-cursor="pointer">Active Snapshot</button>
                </div>
                <button type="button" class="pp-btn is-primary" data-action="recompute-plan" data-cursor="pointer">Compute Streaming Plan</button>
              </div>

              <div class="pp-form-grid">
                <div class="pp-field-group">
                  <label class="pp-field-label" for="pp-budget-slider">
                    <span>Peak RAM Budget</span>
                    <span class="mono" data-slot="budget-readout">1,024 MB</span>
                  </label>
                  <input id="pp-budget-slider" class="pp-range" type="range" min="256" max="8192" step="128" value="1024" data-input="ram-budget" data-cursor="pointer" />
                </div>
                <div class="pp-field-group">
                  <label class="pp-field-label" for="pp-subbox-slider">
                    <span>Spatial Sub-Box Fraction</span>
                    <span class="mono" data-slot="subbox-readout">15%</span>
                  </label>
                  <input id="pp-subbox-slider" class="pp-range" type="range" min="2" max="100" step="1" value="15" data-input="subbox-pct" data-cursor="pointer" />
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
                    <label class="pp-check-chip" data-cursor="${f.locked ? 'not-allowed' : 'pointer'}">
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
                <canvas role="img" class="pp-canvas" data-canvas="hdf5-plan" data-cursor="crosshair" aria-label="Full-Load vs. Streaming Partial-Chunk RAM Comparison plot"></canvas>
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
                <tbody data-slot="plan-fields-tbody"><tr><td colspan="7">${renderSkeletonLines({ label: 'Computing HDF5 streaming field plan', widths: [64, 88, 72], compact: true })}</td></tr></tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    this.shellAbortCtrl?.abort();
    const shellCtrl = new AbortController();
    this.shellAbortCtrl = shellCtrl;
    const listenerOpts = { signal: shellCtrl.signal };

    this.el.addEventListener(
      'click',
      (e) => {
        if (e.target === this.el) {
          this.close();
        }
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="close"]')?.addEventListener(
      'click',
      () => {
        this.close();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="toggle-hud"]')?.addEventListener(
      'click',
      () => {
        this.options.onToggleCompactHud?.();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="refresh-now"]')?.addEventListener(
      'click',
      () => {
        uisfx.play('click');
        void this.fetchTelemetry();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="toggle-auto"]')?.addEventListener(
      'click',
      (e) => {
        this.autoRefresh = !this.autoRefresh;
        const btn = e.currentTarget as HTMLButtonElement;
        btn.textContent = this.autoRefresh ? 'Live 2s: On' : 'Live 2s: Paused';
        btn.classList.toggle('is-active', this.autoRefresh);
        btn.setAttribute('aria-pressed', String(this.autoRefresh));
        uisfx.play(this.autoRefresh ? 'toggle-on' : 'toggle-off');
        if (this.autoRefresh && this.openFlag && !this.destroyed) {
          this.startAutoRefresh();
        } else {
          this.stopAutoRefresh();
        }
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="goto-bench"]')?.addEventListener(
      'click',
      () => {
        this.switchTab('benchmarks');
      },
      listenerOpts,
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const next = btn.dataset.tab;
          if (isValidPerfTab(next)) {
            this.switchTab(next);
          }
        },
        listenerOpts,
      );
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-bench-cells]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const cells = Number(btn.dataset.benchCells || '16384');
          this.selectedCells = Math.round(clampNumber(cells, 256, 1_048_576, 16384));
          this.el.querySelectorAll<HTMLButtonElement>('[data-bench-cells]').forEach((b) => {
            const active = b === btn;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', String(active));
          });
          const sub = this.el.querySelector<HTMLElement>('[data-slot="bench-ncells"]');
          if (sub && !this.benchmark) {
            sub.textContent = `${this.selectedCells.toLocaleString()} synthetic CGM cells`;
          }
          uisfx.play('click');
        },
        listenerOpts,
      );
    });

    this.el.querySelector('[data-action="run-benchmark"]')?.addEventListener(
      'click',
      () => {
        void this.runBenchmark();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="export-bench-json"]')?.addEventListener(
      'click',
      () => {
        this.exportBenchmarkJson();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="export-bench-csv"]')?.addEventListener(
      'click',
      () => {
        this.exportBenchmarkCsv();
      },
      listenerOpts,
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-svo-depth]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const depth = Number(btn.dataset.svoDepth || '4');
          this.selectedSvoDepth = Math.round(clampNumber(depth, 1, 5, 4));
          this.el.querySelectorAll<HTMLButtonElement>('[data-svo-depth]').forEach((b) => {
            const active = b === btn;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', String(active));
          });
          uisfx.play('click');
        },
        listenerOpts,
      );
    });

    this.el.querySelector('[data-action="run-svo-benchmark"]')?.addEventListener(
      'click',
      () => {
        void this.runSvoBenchmark();
      },
      listenerOpts,
    );

    // Streaming HDF5 Planner controls
    this.el.querySelectorAll<HTMLButtonElement>('[data-hdf5-preset]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          this.plannerPreset = btn.dataset.hdf5Preset || 'tng50-1';
          this.plannerPath = '';
          const pathInput = this.el.querySelector<HTMLInputElement>('[data-input="hdf5-path"]');
          if (pathInput) pathInput.value = '';
          this.el.querySelectorAll<HTMLButtonElement>('[data-hdf5-preset]').forEach((b) => {
            const active = b === btn;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', String(active));
          });
          uisfx.play('click');
          void this.fetchHdf5Plan();
        },
        listenerOpts,
      );
    });

    const budgetSlider = this.el.querySelector<HTMLInputElement>('[data-input="ram-budget"]');
    const budgetReadout = this.el.querySelector<HTMLElement>('[data-slot="budget-readout"]');
    budgetSlider?.addEventListener(
      'input',
      () => {
        this.plannerBudgetMb = Math.round(clampNumber(Number(budgetSlider.value), 256, 8192, 1024));
        if (budgetReadout) {
          budgetReadout.textContent = `${this.plannerBudgetMb.toLocaleString()} MB`;
        }
      },
      listenerOpts,
    );
    budgetSlider?.addEventListener(
      'change',
      () => {
        void this.fetchHdf5Plan();
      },
      listenerOpts,
    );

    const subboxSlider = this.el.querySelector<HTMLInputElement>('[data-input="subbox-pct"]');
    const subboxReadout = this.el.querySelector<HTMLElement>('[data-slot="subbox-readout"]');
    subboxSlider?.addEventListener(
      'input',
      () => {
        this.plannerSubboxPct = Math.round(clampNumber(Number(subboxSlider.value), 2, 100, 15));
        if (subboxReadout) {
          subboxReadout.textContent = `${this.plannerSubboxPct}%`;
        }
      },
      listenerOpts,
    );
    subboxSlider?.addEventListener(
      'change',
      () => {
        void this.fetchHdf5Plan();
      },
      listenerOpts,
    );

    const pathInput = this.el.querySelector<HTMLInputElement>('[data-input="hdf5-path"]');
    pathInput?.addEventListener(
      'input',
      () => {
        this.plannerPath = sanitizePlannerPath(pathInput.value);
      },
      listenerOpts,
    );
    pathInput?.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Enter') {
          this.plannerPath = sanitizePlannerPath(pathInput.value);
          void this.fetchHdf5Plan();
        }
      },
      listenerOpts,
    );

    this.el.querySelectorAll<HTMLInputElement>('[data-field-check]').forEach((cb) => {
      cb.addEventListener(
        'change',
        () => {
          const key = cb.dataset.fieldCheck;
          if (!key) return;
          if (cb.checked) {
            this.plannerFields.add(key);
          } else {
            this.plannerFields.delete(key);
          }
          void this.fetchHdf5Plan();
        },
        listenerOpts,
      );
    });

    this.el.querySelector('[data-action="recompute-plan"]')?.addEventListener(
      'click',
      () => {
        uisfx.play('click');
        void this.fetchHdf5Plan();
      },
      listenerOpts,
    );

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed && this.openFlag) {
          this.scheduleRedraw();
        }
      });
      const body = this.el.querySelector<HTMLElement>('.pp-body');
      if (body) this.resizeObserver.observe(body);
    }

    this.renderCapabilitiesRow();
  }

  private switchTab(tab: PerfTabId): void {
    if (!isValidPerfTab(tab) || this.activeTab === tab) return;
    this.activeTab = tab;
    uisfx.play('click');
    this.syncActiveTabUi();
    if (tab === 'hdf5' && !this.hdf5Plan) {
      void this.fetchHdf5Plan();
    }
    this.scheduleRedraw();
  }

  private syncActiveTabUi(): void {
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (btn) => btn.dataset.tab === this.activeTab,
    );
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const isActive = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', isActive);
      panel.setAttribute('aria-hidden', String(!isActive));
    });
  }

  private startAutoRefresh(): void {
    this.stopAutoRefresh();
    if (this.destroyed || !this.autoRefresh || !this.openFlag) return;
    if (typeof window === 'undefined' || typeof window.setInterval !== 'function') return;
    this.refreshTimer = window.setInterval(() => {
      if (!this.destroyed && this.openFlag && this.autoRefresh) {
        void this.fetchTelemetry({ skipIfInFlight: true });
      }
    }, 2000);
  }

  private stopAutoRefresh(): void {
    if (this.refreshTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearInterval === 'function') {
        window.clearInterval(this.refreshTimer);
      }
      this.refreshTimer = null;
    }
  }

  private renderCapabilitiesRow(): void {
    const row = this.el?.querySelector?.<HTMLElement>('[data-slot="caps-row"]');
    if (!row) return;
    const c = this.clientCaps;
    const workerStats = volumeDecodeClient.getTelemetry();
    const avgMs = finiteNonNeg(workerStats.avgDecodeMs, 0);
    const jobsDone = finiteNonNegInt(workerStats.jobsCompleted, 0);
    const decodedMb = finiteNonNeg(workerStats.totalBytesDecoded, 0) / (1024 * 1024);
    const workerVal = workerStats.workerEnabled
      ? jobsDone > 0
        ? `Off-Thread (${jobsDone} jobs, ${avgMs.toFixed(1)} ms avg)`
        : 'Off-Thread Ready'
      : 'Sync Fallback';
    const rayonLabel = this.telemetry
      ? `${finiteNonNegInt(this.telemetry.rayon_threads, 1)} Rayon Workers`
      : `${finiteNonNegInt(c.hwConcurrency, 1)} Logical Threads`;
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
        tip: `Off-main-thread ESM WebWorker binary volume & SVO brick decoder (${decodedMb.toFixed(2)} MB decoded).`,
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
        val: `${fmtFinite(c.dpr, 1, '1.0')}x`,
        tip: 'Device pixel ratio used for HiDPI canvas rendering.',
      },
    ];
    if (c.jsHeapMb !== null && Number.isFinite(c.jsHeapMb) && c.jsHeapMb >= 0) {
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
    if (this.destroyed || !this.openFlag) return;
    if (opts?.skipIfInFlight && this.telemetryAbortCtrl) {
      return;
    }
    this.telemetryAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.telemetryAbortCtrl = ctrl;
    const seq = (this.telemetrySeq ?? 0) + 1;
    this.telemetrySeq = seq;
    const statusBadge = this.el?.querySelector?.<HTMLElement>('[data-slot="live-status"]');
    try {
      const res = await fetch(`${API_BASE}/api/perf/telemetry`, { signal: ctrl.signal });
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.telemetrySeq) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = normalizeTelemetryPayload(await res.json());
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.telemetrySeq) return;
      if (!data) throw new Error('Invalid telemetry payload');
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
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.telemetrySeq) return;
      if (statusBadge) {
        statusBadge.textContent = 'Offline / Hosted Mode';
        statusBadge.classList.remove('is-ok');
      }
      if (!this.telemetry) {
        const latencyTbody = this.el?.querySelector?.<HTMLElement>('[data-slot="latency-tbody"]');
        if (latencyTbody) {
          latencyTbody.innerHTML =
            '<tr><td colspan="6" style="color:var(--text-secondary);">Live telemetry unavailable in offline/hosted mode.</td></tr>';
        }
        const cacheCards = this.el?.querySelector?.<HTMLElement>('[data-slot="cache-cards"]');
        if (cacheCards) {
          cacheCards.innerHTML =
            '<div style="grid-column:1/-1;color:var(--text-secondary);font-size:12px;">Cache telemetry unavailable in offline/hosted mode.</div>';
        }
      }
    } finally {
      if (this.telemetryAbortCtrl === ctrl) {
        this.telemetryAbortCtrl = null;
      }
    }
  }

  private updateTelemetryDom(): void {
    const t = this.telemetry;
    if (!t || !this.el?.querySelector) return;

    const set = (slot: string, text: string) => {
      const el = this.el?.querySelector?.<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };

    set('kpi-rss', `${fmtFinite(t.process_rss_mb, 1, '0.0')} MB`);
    set(
      'kpi-rss-sub',
      t.process_peak_rss_mb !== null && Number.isFinite(t.process_peak_rss_mb)
        ? `Peak HWM: ${t.process_peak_rss_mb.toFixed(1)} MB`
        : `Source: ${safeString(t.rss_source, 'unknown')}`,
    );
    set('kpi-threads', `${fmtCount(t.rayon_threads, '1')} threads`);
    set('kpi-threads-sub', `Host CPU cores: ${fmtCount(t.cpu_cores, '1')}`);
    set(
      'kpi-cells',
      t.active_snapshot.loaded ? fmtCount(t.active_snapshot.num_cells, '0') : 'Standby',
    );
    set(
      'kpi-cells-sub',
      t.active_snapshot.loaded
        ? `${safeString(t.active_snapshot.name, 'Snapshot')}, ${fmtFinite(t.active_snapshot.estimated_ram_mb, 1, '0.0')} MB`
        : 'Hosted SSD Proxy (256^3 LOD)',
    );
    set('kpi-reqs', fmtCount(t.total_tracked_requests, '0'));
    set(
      'kpi-uptime',
      `Uptime: ${formatUptime(t.uptime_sec)}, v${safeString(t.engine_version, '0.0.0')}`,
    );

    const tbody = this.el.querySelector<HTMLElement>('[data-slot="latency-tbody"]');
    if (tbody) {
      const rows = Array.isArray(t.endpoint_latencies) ? t.endpoint_latencies : [];
      tbody.innerHTML = rows
        .map(
          (row) => `
          <tr>
            <td><strong>${escapeHtml(row.label)}</strong> <span style="color:var(--text-muted);font-size:11px;">(${escapeHtml(row.family)})</span></td>
            <td class="num">${fmtCount(row.count, '0')}</td>
            <td class="num">${row.count > 0 ? fmtFinite(row.p50_ms, 2) : '--'}</td>
            <td class="num">${row.count > 0 ? fmtFinite(row.p95_ms, 2) : '--'}</td>
            <td class="num">${row.count > 0 ? fmtFinite(row.max_ms, 2) : '--'}</td>
            <td class="num">${row.count > 0 ? fmtFinite(row.mean_ms, 2) : '--'}</td>
          </tr>`,
        )
        .join('');
    }
  }

  private updateMemoryDom(): void {
    const t = this.telemetry;
    if (!t) return;
    const container = this.el?.querySelector?.<HTMLElement>('[data-slot="cache-cards"]');
    if (!container) return;

    const caches = Array.isArray(t.caches) ? t.caches : [];
    container.innerHTML = caches
      .map((c) => {
        const capStr =
          c.max_mb !== null && Number.isFinite(c.max_mb)
            ? `/ ${c.max_mb.toFixed(0)} MB`
            : 'unbounded';
        const hitPct = clampNumber(finiteNonNeg(c.hit_rate_pct, 0), 0, 100, 0);
        return `
          <div class="pp-cache-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <strong style="font-size:12.5px;color:var(--text-primary);">${escapeHtml(c.name)}</strong>
              <span class="mono" style="font-size:12px;font-weight:650;color:var(--accent-text);">${hitPct.toFixed(1)}% hit</span>
            </div>
            <div class="pp-progress-track">
              <div class="pp-progress-fill" style="width:${hitPct}%;"></div>
            </div>
            <div class="mono" style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--text-secondary);">
              <span>${fmtCount(c.entries, '0')} entries, ${fmtFinite(c.used_mb, 2, '0.00')} MB ${capStr}</span>
              <span>${fmtCount(c.hits, '0')} hits / ${fmtCount(c.misses, '0')} miss / ${fmtCount(c.evictions, '0')} evict</span>
            </div>
          </div>`;
      })
      .join('');
  }

  private async runBenchmark(): Promise<void> {
    if (this.destroyed || !this.openFlag || this.benchRunning) return;
    this.benchRunning = true;
    this.benchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    const seq = (this.benchSeq ?? 0) + 1;
    this.benchSeq = seq;
    const runBtn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="run-benchmark"]');
    const noteEl = this.el?.querySelector?.<HTMLElement>('[data-slot="bench-status-note"]');
    if (runBtn) {
      runBtn.disabled = true;
      runBtn.textContent = 'Running Suite...';
    }
    if (noteEl) {
      noteEl.textContent = `Executing 5-stage pure-Rust benchmark on ${fmtCount(this.selectedCells, '16,384')} cells...`;
    }
    if (!this.benchmark) {
      const tbody = this.el?.querySelector?.<HTMLElement>('[data-slot="bench-tbody"]');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="7">${renderSkeletonLines({
          label: 'Running 5-stage pure-Rust engine benchmark',
          widths: [62, 86, 74],
          compact: true,
        })}</td></tr>`;
      }
    }
    uisfx.play('click');

    try {
      const res = await fetch(`${API_BASE}/api/perf/benchmark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ n_cells: this.selectedCells }),
      });
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.benchSeq) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const report = normalizeBenchmarkPayload(await res.json());
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.benchSeq) return;
      if (!report) throw new Error('Invalid benchmark report');
      this.benchmark = report;
      this.updateBenchmarkDom();
      this.redrawVisibleCharts();
      void this.fetchTelemetry();
      uisfx.play('select');
      this.options?.onNotify?.(
        'Engine Benchmark Complete',
        `${fmtFinite(report.geometric_speedup_x, 2, '0.00')}x geometric speedup (${fmtFinite(report.total_elapsed_ms, 0, '0')} ms)`,
      );
    } catch (err) {
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.benchSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (noteEl) noteEl.textContent = `Benchmark failed: ${msg}`;
      if (!this.benchmark) {
        const tbody = this.el?.querySelector?.<HTMLElement>('[data-slot="bench-tbody"]');
        if (tbody) {
          tbody.innerHTML = `<tr><td colspan="7" style="color:var(--text-secondary);">Benchmark failed: ${escapeHtml(msg)}</td></tr>`;
        }
      }
      this.options?.onNotify?.('Benchmark failed', msg);
    } finally {
      if (this.benchAbortCtrl === ctrl || !this.benchAbortCtrl) {
        this.benchAbortCtrl = null;
        this.benchRunning = false;
        if (runBtn) {
          runBtn.disabled = false;
          runBtn.textContent = 'Run Engine Benchmark';
        }
      }
    }
  }

  private updateBenchmarkDom(): void {
    const b = this.benchmark;
    if (!b || !this.el?.querySelector) return;
    const set = (slot: string, text: string) => {
      const el = this.el?.querySelector?.<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };

    set('bench-speedup', `${fmtFinite(b.geometric_speedup_x, 2, '--')}x`);
    set('bench-threads', `Across ${fmtCount(b.rayon_threads, '1')} Rayon worker threads`);
    set('bench-total-ms', `${fmtFinite(b.total_elapsed_ms, 1, '--')} ms`);
    set('bench-ncells', `${fmtCount(b.n_cells, '0')} synthetic CGM cells`);
    set('bench-bvh', `${fmtCount(b.bvh_nodes, '0')} nodes`);
    set(
      'bench-bvh-sub',
      `Depth ${fmtCount(b.bvh_depth, '0')}, ${fmtFinite(b.bvh_memory_kb, 1, '0.0')} KB flat array`,
    );
    set('bench-verify', b.verification_passed ? 'PASS (< 1e-5)' : 'CHECK');
    set(
      'bench-verify-sub',
      `Max proj diff: ${fmtExpFinite(b.max_projection_rel_diff, 2)}, Missed: ${fmtCount(b.missed_ray_cells, '0')}`,
    );
    set(
      'bench-status-note',
      `Verified deterministic suite on ${fmtCount(b.n_cells, '0')} cells in ${fmtFinite(b.total_elapsed_ms, 1, '--')} ms`,
    );

    const jsonBtn = this.el.querySelector<HTMLButtonElement>('[data-action="export-bench-json"]');
    const csvBtn = this.el.querySelector<HTMLButtonElement>('[data-action="export-bench-csv"]');
    if (jsonBtn) jsonBtn.disabled = false;
    if (csvBtn) csvBtn.disabled = false;

    const tbody = this.el.querySelector<HTMLElement>('[data-slot="bench-tbody"]');
    if (tbody) {
      const stages = Array.isArray(b.stages) ? b.stages : [];
      tbody.innerHTML = stages
        .map(
          (st) => `
          <tr>
            <td><strong>${escapeHtml(st.name)}</strong></td>
            <td style="color:var(--text-secondary);">${escapeHtml(st.category)}</td>
            <td class="num">${fmtFinite(st.accelerated_ms, 2)}</td>
            <td class="num">${fmtFinite(st.baseline_ms, 2)}</td>
            <td class="num" style="font-weight:700;color:var(--accent-text);">${fmtFinite(st.speedup_x, 2)}x</td>
            <td class="num">${fmtFinite(st.throughput_value, 2)} ${escapeHtml(st.throughput_unit)}</td>
            <td style="color:var(--text-secondary);font-size:11.5px;">${escapeHtml(st.detail)}</td>
          </tr>`,
        )
        .join('');
    }
  }

  private async runSvoBenchmark(): Promise<void> {
    if (this.destroyed || !this.openFlag || this.svoBenchRunning) return;
    this.svoBenchRunning = true;
    this.svoBenchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.svoBenchAbortCtrl = ctrl;
    const seq = (this.svoBenchSeq ?? 0) + 1;
    this.svoBenchSeq = seq;
    const runBtn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="run-svo-benchmark"]');
    const noteEl = this.el?.querySelector?.<HTMLElement>('[data-slot="svo-status-note"]');
    if (runBtn) {
      runBtn.disabled = true;
      runBtn.textContent = 'Benchmarking SVO...';
    }
    if (noteEl) {
      noteEl.textContent = `Running Depth ${this.selectedSvoDepth} octree build, Rayon brick voxelization, and 16-ray traversal...`;
    }
    if (!this.svoBenchmark) {
      const tbody = this.el?.querySelector?.<HTMLElement>('[data-slot="svo-tbody"]');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="3">${renderSkeletonLines({
          label: 'Running adaptive spatial SVO benchmark',
          widths: [58, 86, 70],
          compact: true,
        })}</td></tr>`;
      }
    }
    uisfx.play('click');

    try {
      const res = await fetch(`${API_BASE}/api/svo/benchmark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          max_depth: this.selectedSvoDepth,
          brick_size: 16,
          brick_count: 16,
          ray_count: 16,
        }),
      });
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.svoBenchSeq) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const report = normalizeSvoBenchmarkPayload(await res.json());
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.svoBenchSeq) return;
      if (!report) throw new Error('Invalid SVO benchmark report');
      this.svoBenchmark = report;
      this.updateSvoBenchmarkDom();
      void this.fetchTelemetry();
      uisfx.play('select');
      this.options?.onNotify?.(
        'SVO Benchmark Complete',
        `${fmtFinite(report.memory_compression_ratio, 1, '0.0')}x compression, ${fmtFinite(report.brick_mcells_per_sec, 2, '0.00')} Mcells/s`,
      );
    } catch (err) {
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.svoBenchSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (noteEl) noteEl.textContent = `SVO benchmark failed: ${msg}`;
      if (!this.svoBenchmark) {
        const tbody = this.el?.querySelector?.<HTMLElement>('[data-slot="svo-tbody"]');
        if (tbody) {
          tbody.innerHTML = `<tr><td colspan="3" style="color:var(--text-secondary);">SVO benchmark failed: ${escapeHtml(msg)}</td></tr>`;
        }
      }
      this.options?.onNotify?.('SVO benchmark failed', msg);
    } finally {
      if (this.svoBenchAbortCtrl === ctrl || !this.svoBenchAbortCtrl) {
        this.svoBenchAbortCtrl = null;
        this.svoBenchRunning = false;
        if (runBtn) {
          runBtn.disabled = false;
          runBtn.textContent = 'Run SVO Benchmark';
        }
      }
    }
  }

  private updateSvoBenchmarkDom(): void {
    const s = this.svoBenchmark;
    if (!s || !this.el?.querySelector) return;
    const set = (slot: string, text: string) => {
      const el = this.el?.querySelector?.<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };

    const skipPct = clampNumber(finiteNonNeg(s.empty_space_skip_fraction, 0) * 100, 0, 100, 0);
    const sourceClean = safeString(s.source_label, 'snapshot').replace(/_/g, ' ');
    const fieldClean = safeString(s.field, 'density').replace(/_/g, ' ');
    const fmtRayTime = (us: number) => {
      if (!Number.isFinite(us) || us < 0) return '--';
      return us >= 1000 ? `${(us / 1000).toFixed(1)} ms/ray` : `${us.toFixed(1)} \u00b5s/ray`;
    };
    const compRatio = finiteNonNeg(s.memory_compression_ratio, 0);
    const compLabel =
      compRatio >= 10 ? `${compRatio.toFixed(1)}x` : `${compRatio.toFixed(2)}x`;

    set('svo-octree-ms', `${fmtFinite(s.octree_build_ms, 2, '0.00')} ms`);
    set(
      'svo-octree-sub',
      `${fmtCount(s.active_leaf_bricks, '0')} active leaves, ${fmtCount(s.total_nodes, '0')} nodes`,
    );
    set('svo-brick-mcells', `${fmtFinite(s.brick_mcells_per_sec, 2, '0.00')} Mcells/s`);
    set(
      'svo-brick-sub',
      `${fmtCount(s.sampled_bricks, '0')} bricks in ${fmtFinite(s.brick_build_ms, 2, '0.00')} ms (${fmtCount(s.rayon_threads, '1')} threads)`,
    );
    set('svo-compression', compLabel);
    set(
      'svo-compression-sub',
      `${fmtFinite(s.svo_sparse_mb, 2, '0.00')} MB sparse vs. ${fmtFinite(s.dense_equivalent_mb, 1, '0.0')} MB dense`,
    );
    set('svo-ray-us', fmtRayTime(s.sightline_traversal_us));
    set(
      'svo-ray-sub',
      `Dense ${fmtRayTime(s.dense_traversal_us)} (${fmtFinite(s.traversal_speedup_x, 1, '0.0')}x speedup)`,
    );
    set(
      'svo-status-note',
      `${sourceClean} (${fmtCount(s.snapshot_cells, '0')} cells, field ${fieldClean}, Depth ${fmtCount(s.max_depth, '0')}, ${fmtCount(s.effective_uniform_dim, '0')}^3 equiv.) completed in ${fmtFinite(s.total_elapsed_ms, 1, '0.0')} ms`,
    );

    const tbody = this.el.querySelector<HTMLElement>('[data-slot="svo-tbody"]');
    if (tbody) {
      const rows = [
        {
          label: 'Octree Construction',
          val: `${fmtFinite(s.octree_build_ms, 2, '0.00')} ms`,
          detail: `Depth ${fmtCount(s.max_depth, '0')} (${fmtCount(s.effective_uniform_dim, '0')}^3 equivalent grid), ${fmtCount(s.total_nodes, '0')} nodes, ${fmtCount(s.active_leaf_bricks, '0')} active leaves`,
        },
        {
          label: 'Rayon Parallel Brick Voxelization',
          val: `${fmtFinite(s.brick_mcells_per_sec, 2, '0.00')} Mcells/s`,
          detail: `${fmtCount(s.sampled_bricks, '0')} ghost-apron bricks (${fmtCount(s.padded_brick_size, '0')}^3 = ${fmtCount(s.voxels_per_brick, '0')} voxels each, ${fmtCount(s.total_voxels_built, '0')} total) in ${fmtFinite(s.brick_build_ms, 2, '0.00')} ms`,
        },
        {
          label: 'Sparse Memory Compression',
          val: `${fmtFinite(s.memory_compression_ratio, 2, '0.00')}x`,
          detail: `${fmtFinite(s.svo_sparse_mb, 2, '0.00')} MB sparse atlas vs. ${fmtFinite(s.dense_equivalent_mb, 1, '0.0')} MB uniform dense grid`,
        },
        {
          label: 'Empty-Space Skipping',
          val: `${skipPct.toFixed(1)}%`,
          detail: `${fmtCount(s.empty_leaf_bricks, '0')} empty leaf octants skipped in O(1) out of ${fmtCount(s.total_leaf_bricks, '0')} total leaves`,
        },
        {
          label: `${fmtCount(s.ray_count, '0')}-Ray Sightline Traversal`,
          val: fmtRayTime(s.sightline_traversal_us),
          detail: `SVO ${fmtCount(s.svo_voxel_samples, '0')} samples (${fmtCount(s.ray_nodes_skipped, '0')} empty nodes skipped) vs. dense ${fmtRayTime(s.dense_traversal_us)}, mean column diff ${(finiteNonNeg(s.column_density_rel_diff, 0) * 100).toFixed(2)}%`,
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
    let payload: string;
    try {
      payload = JSON.stringify(this.benchmark, null, 2);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.options?.onNotify?.('Export failed', msg);
      return;
    }
    const safeCells = finiteNonNegInt(this.benchmark.n_cells, 0);
    const blob = new Blob([payload], {
      type: 'application/json',
    });
    this.downloadBlob(blob, `halosight_benchmark_${safeCells}.json`);
    this.options?.onNotify?.('Exported Benchmark JSON', `${safeCells} cells`);
  }

  private exportBenchmarkCsv(): void {
    if (!this.benchmark) return;
    const stages = Array.isArray(this.benchmark.stages) ? this.benchmark.stages : [];
    const safeCells = finiteNonNegInt(this.benchmark.n_cells, 0);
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
    const rows = stages.map((s) =>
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
    this.downloadBlob(blob, `halosight_benchmark_${safeCells}.csv`);
    this.options?.onNotify?.('Exported Benchmark CSV', `${stages.length} stages`);
  }

  private downloadBlob(blob: Blob, filename: string): void {
    triggerBlobDownload(blob, filename);
  }

  private async fetchHdf5Plan(): Promise<void> {
    if (this.destroyed || !this.openFlag) return;
    this.hdf5PlanAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.hdf5PlanAbortCtrl = ctrl;
    const seq = (this.hdf5PlanSeq ?? 0) + 1;
    this.hdf5PlanSeq = seq;
    if (!this.hdf5Plan) {
      const tbody = this.el?.querySelector?.<HTMLElement>('[data-slot="plan-fields-tbody"]');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="7">${renderSkeletonLines({
          label: 'Computing HDF5 streaming field plan',
          widths: [64, 88, 72],
          compact: true,
        })}</td></tr>`;
      }
    }
    try {
      const budgetMb = Math.round(clampNumber(this.plannerBudgetMb, 256, 8192, 1024));
      const subboxPct = clampNumber(this.plannerSubboxPct, 2, 100, 15);
      const payload = {
        path: this.plannerPath || undefined,
        preset: this.plannerPath ? undefined : this.plannerPreset,
        ram_budget_mb: budgetMb,
        subbox_fraction: subboxPct / 100,
        selected_fields: Array.from(this.plannerFields),
      };
      const res = await fetch(`${API_BASE}/api/perf/hdf5-plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(payload),
      });
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.hdf5PlanSeq) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const plan = normalizeHdf5PlanPayload(await res.json());
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.hdf5PlanSeq) return;
      if (!plan) throw new Error('Invalid HDF5 streaming plan payload');
      this.hdf5Plan = plan;
      this.updateHdf5PlanDom();
      this.redrawVisibleCharts();
    } catch (err) {
      if (this.destroyed || !this.openFlag || ctrl.signal.aborted || seq !== this.hdf5PlanSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.hdf5Plan) {
        const tbody = this.el?.querySelector?.<HTMLElement>('[data-slot="plan-fields-tbody"]');
        if (tbody) {
          tbody.innerHTML = `<tr><td colspan="7" style="color:var(--text-secondary);">Streaming plan unavailable: ${escapeHtml(msg)}</td></tr>`;
        }
      }
      this.options?.onNotify?.('Streaming plan error', msg);
    } finally {
      if (this.hdf5PlanAbortCtrl === ctrl) {
        this.hdf5PlanAbortCtrl = null;
      }
    }
  }

  private updateHdf5PlanDom(): void {
    const p = this.hdf5Plan;
    if (!p || !this.el?.querySelector) return;
    const set = (slot: string, text: string) => {
      const el = this.el?.querySelector?.<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };

    const fmtRam = (mb: number) => {
      const safe = finiteNonNeg(mb, 0);
      return safe >= 1024 ? `${(safe / 1024).toFixed(2)} GB` : `${safe.toFixed(1)} MB`;
    };

    set('plan-full-ram', fmtRam(p.full_load_ram_mb));
    set(
      'plan-disk',
      `${fmtFinite(p.total_disk_gb, 2, '0.00')} GB on disk, ${fmtCount(p.shard_count, '0')} shard${p.shard_count === 1 ? '' : 's'}`,
    );
    set('plan-stream-ram', fmtRam(p.streaming_peak_ram_mb));
    set(
      'plan-savings',
      `Saves ${fmtFinite(p.ram_savings_pct, 1, '0.0')}% RAM (${fmtCount(p.target_loaded_cells, '0')} loaded cells)`,
    );
    set('plan-chunk', `${(finiteNonNeg(p.optimal_chunk_cells, 0) / 1024).toFixed(0)}k / chunk`);
    set(
      'plan-stride',
      `${fmtCount(p.stride_step, '1')}x stride, ${fmtCount(p.estimated_chunks, '0')} chunks total`,
    );
    set('plan-speedup', `${fmtFinite(p.first_frame_speedup_x, 1, '0.0')}x faster`);
    set(
      'plan-mode',
      `${safeString(p.recommended_mode, 'streaming')} (${fmtFinite(p.inspect_ms, 2, '0.00')} ms inspect)`,
    );
    set(
      'plan-dataset-title',
      `${safeString(p.dataset_name, 'Dataset')}, ${safeString(p.sim_code, '')}, ${fmtCount(p.estimated_total_cells, '0')} total cells`,
    );

    const notesEl = this.el.querySelector<HTMLElement>('[data-slot="plan-notes"]');
    if (notesEl) {
      const notes = Array.isArray(p.notes) ? p.notes : [];
      notesEl.innerHTML = notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('');
    }

    const tbody = this.el.querySelector<HTMLElement>('[data-slot="plan-fields-tbody"]');
    if (tbody) {
      const fields = Array.isArray(p.fields) ? p.fields : [];
      tbody.innerHTML = fields
        .map(
          (f) => `
          <tr style="${f.included ? '' : 'opacity:0.55;'}">
            <td><strong>${escapeHtml(f.field)}</strong></td>
            <td style="font-family:var(--font-mono);font-size:11px;color:var(--text-secondary);">${escapeHtml(f.hdf5_dataset)}</td>
            <td>${escapeHtml(f.dtype)}</td>
            <td class="num">${fmtCount(f.bytes_per_cell, '0')}</td>
            <td class="num">${fmtFinite(f.full_ram_mb, 1, '0.0')}</td>
            <td class="num" style="font-weight:650;color:${f.included ? 'var(--accent-text)' : 'var(--text-muted)'};">${fmtFinite(f.streamed_ram_mb, 1, '0.0')}</td>
            <td>${f.included ? 'Streamed' : 'Skipped'}</td>
          </tr>`,
        )
        .join('');
    }
  }

  private redrawVisibleCharts(): void {
    if (this.destroyed || !this.openFlag) return;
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
    const canvas = this.el?.querySelector?.<HTMLCanvasElement>('[data-canvas="latency"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 600, 270, 300, 270);
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const pal = paletteTokens();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    const rows = Array.isArray(this.telemetry?.endpoint_latencies)
      ? this.telemetry.endpoint_latencies
      : [];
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

    let peakMs = 10;
    for (const r of rows) {
      if (Number.isFinite(r.p95_ms) && r.p95_ms > peakMs) peakMs = r.p95_ms;
      if (Number.isFinite(r.p50_ms) && r.p50_ms > peakMs) peakMs = r.p50_ms;
    }
    const maxMs = peakMs * 1.18;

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

      const p50Valid = Number.isFinite(row.p50_ms) && row.p50_ms >= 0;
      const p95Valid = Number.isFinite(row.p95_ms) && row.p95_ms >= 0;
      const p50W =
        row.count > 0 && p50Valid ? clampNumber((row.p50_ms / maxMs) * plotW, 3, plotW, 0) : 0;
      const p95W =
        row.count > 0 && p95Valid ? clampNumber((row.p95_ms / maxMs) * plotW, 3, plotW, 0) : 0;

      // Track background
      ctx.fillStyle = pal.grid;
      ctx.fillRect(padL, cy - barH - 1, plotW, barH);
      ctx.fillRect(padL, cy + 2, plotW, barH);

      if (row.count > 0 && (p50Valid || p95Valid)) {
        if (p50Valid) {
          ctx.fillStyle = pal.blue;
          ctx.fillRect(padL, cy - barH - 1, p50W, barH);
        }
        if (p95Valid) {
          ctx.fillStyle = pal.gold;
          ctx.fillRect(padL, cy + 2, p95W, barH);
        }

        ctx.fillStyle = pal.text;
        ctx.font = `600 11px ${UI_MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText(
          p95Valid ? `${row.p95_ms.toFixed(1)} ms` : '--',
          padL + Math.max(p50W, p95W) + 7,
          cy + 4,
        );
      } else {
        ctx.fillStyle = pal.muted;
        ctx.font = `11px ${UI_SANS}`;
        ctx.textAlign = 'left';
        ctx.fillText(row.count > 0 ? 'invalid sample' : 'idle (0 reqs)', padL + 8, cy + 4);
      }
    });
  }

  private drawBenchmarkSpeedupChart(): void {
    const canvas = this.el?.querySelector?.<HTMLCanvasElement>('[data-canvas="bench-speedup"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 600, 240, 300, 240);
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const pal = paletteTokens();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    const b = this.benchmark;
    const stages = Array.isArray(b?.stages) ? b.stages : [];
    if (!b || stages.length === 0) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Click "Run Engine Benchmark" to plot speedup ratios', width / 2, height / 2);
      return;
    }

    const padL = 138;
    const padR = 54;
    const padT = 22;
    const padB = 28;
    const plotW = Math.max(80, width - padL - padR);
    const plotH = Math.max(80, height - padT - padB);

    let peakSp = 2.0;
    for (const st of stages) {
      if (Number.isFinite(st.speedup_x) && st.speedup_x > peakSp) peakSp = st.speedup_x;
    }
    const maxSp = peakSp * 1.18;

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
      const spValid = Number.isFinite(st.speedup_x) && st.speedup_x >= 0;
      const bw = spValid ? clampNumber((st.speedup_x / maxSp) * plotW, 4, plotW, 0) : 0;

      ctx.fillStyle = pal.text;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(compactNames[st.id] ?? st.name.slice(0, 18), padL - 10, cy + 4);

      if (spValid) {
        ctx.fillStyle = colors[idx % colors.length];
        ctx.fillRect(padL, cy - barH / 2, bw, barH);
      }

      ctx.fillStyle = pal.text;
      ctx.font = `700 11px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(spValid ? `${st.speedup_x.toFixed(2)}x` : '--', padL + bw + 6, cy + 4);
    });
  }

  private drawBenchmarkThroughputChart(): void {
    const canvas = this.el?.querySelector?.<HTMLCanvasElement>('[data-canvas="bench-throughput"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 600, 240, 300, 240);
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const pal = paletteTokens();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    const b = this.benchmark;
    const stages = Array.isArray(b?.stages) ? b.stages : [];
    if (!b || stages.length === 0) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Throughput (Mcells/s & Mpts/s) will appear after run', width / 2, height / 2);
      return;
    }

    const padL = 32;
    const padR = 16;
    const padT = 36;
    const padB = 46;
    const plotW = Math.max(80, width - padL - padR);
    const plotH = Math.max(80, height - padT - padB);

    // Log-friendly scaling when ray query throughput vastly exceeds projection
    const vals = stages.map((s) =>
      Number.isFinite(s.throughput_value) && s.throughput_value > 0
        ? Math.max(0.01, s.throughput_value)
        : 0.01,
    );
    let minVal = vals[0];
    let peakVal = vals[0];
    for (let i = 1; i < vals.length; i += 1) {
      if (vals[i] < minVal) minVal = vals[i];
      if (vals[i] > peakVal) peakVal = vals[i];
    }
    const maxVal = peakVal * 1.45;
    const useLog = minVal > 0 && maxVal / minVal > 25;

    const mapY = (v: number) => {
      const safe = Number.isFinite(v) && v > 0 ? v : 0.01;
      if (useLog) {
        const lo = Math.log10(Math.min(0.1, minVal));
        const hi = Math.log10(Math.max(1, maxVal));
        const frac = (Math.log10(Math.max(1e-3, safe)) - lo) / Math.max(0.5, hi - lo);
        return padT + plotH * (1 - clampNumber(frac, 0.08, 0.92, 0.08));
      }
      return padT + plotH * (1 - clampNumber(safe / maxVal, 0, 0.92, 0));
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
      const validVal = Number.isFinite(st.throughput_value) && st.throughput_value >= 0;
      const topY = mapY(validVal ? st.throughput_value : 0.01);
      const bh = validVal ? Math.max(6, padT + plotH - topY) : 0;

      if (validVal) {
        ctx.fillStyle = colors[idx % colors.length];
        ctx.fillRect(cx - bw / 2, topY, bw, bh);
      }

      ctx.fillStyle = pal.text;
      ctx.font = `700 10.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(
        validVal
          ? st.throughput_value >= 100
            ? `${Math.round(st.throughput_value)}`
            : st.throughput_value.toFixed(1)
          : '--',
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
    const canvas = this.el?.querySelector?.<HTMLCanvasElement>('[data-canvas="memory-donut"]');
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
      ctx.fillText('Awaiting server memory telemetry...', width / 2, height / 2);
      return;
    }

    const slices = [
      { label: 'Gas SoA Buffers', mb: finiteNonNeg(mb.snapshot_gas_mb, 0), color: pal.gold },
      { label: 'Spatial Index', mb: finiteNonNeg(mb.spatial_index_mb, 0), color: pal.blue },
      { label: 'Object LRU Cache', mb: finiteNonNeg(mb.object_cache_mb, 0), color: pal.emerald },
      { label: '3D Tile / Viz Cache', mb: finiteNonNeg(mb.local_viz_cache_mb, 0), color: pal.violet },
      {
        label: 'Rust Runtime & HTTP',
        mb: Math.max(1, finiteNonNeg(mb.runtime_other_mb, 0)),
        color: pal.slate,
      },
    ];
    let totalSum = 0;
    for (const s of slices) {
      totalSum += s.mb;
    }
    const total = Math.max(1, totalSum);

    const cx = Math.min(width * 0.3, 130);
    const cy = height * 0.5;
    const rOuter = Math.max(10, Math.min(cx - 18, height * 0.4));
    const rInner = Math.max(4, rOuter * 0.58);

    let angle = -Math.PI / 2;
    for (const s of slices) {
      const sweep = (s.mb / total) * Math.PI * 2;
      if (!Number.isFinite(sweep) || sweep <= 0.002) continue;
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
    ctx.fillText(`${fmtFinite(mb.total_rss_mb, 0, '0')} MB`, cx, cy + 2);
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
    const canvas = this.el?.querySelector?.<HTMLCanvasElement>('[data-canvas="memory-stacked"]');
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
        val: mb ? finiteNonNeg(mb.total_rss_mb, 0) : 0,
        color: pal.blue,
        sub:
          mb?.peak_rss_mb !== null && mb?.peak_rss_mb !== undefined && Number.isFinite(mb.peak_rss_mb)
            ? `Peak ${mb.peak_rss_mb.toFixed(0)} MB`
            : 'Current resident',
      },
      {
        label: 'Streaming Budget',
        val: plan ? finiteNonNeg(plan.streaming_peak_ram_mb, 0) : 256,
        color: pal.emerald,
        sub: plan ? `Saves ${fmtFinite(plan.ram_savings_pct, 1, '0.0')}%` : 'Hyperslab bounded',
      },
      {
        label: 'Full-Box Naive Load',
        val: plan ? finiteNonNeg(plan.full_load_ram_mb, 0) : 4096,
        color: pal.coral,
        sub: plan ? safeString(plan.dataset_name, 'Dataset').slice(0, 22) : 'Unchunked multi-GB',
      },
    ];

    const padL = 162;
    const padR = 78;
    const padT = 34;
    const padB = 34;
    const plotW = Math.max(80, width - padL - padR);
    const plotH = Math.max(80, height - padT - padB);
    let peakV = 64;
    for (const bar of bars) {
      if (Number.isFinite(bar.val) && bar.val > peakV) peakV = bar.val;
    }
    const maxV = peakV * 1.15;

    ctx.fillStyle = pal.muted;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Resident RAM vs. Streaming Hyperslab Envelope (MB)', padL, 18);

    const rowH = plotH / bars.length;
    bars.forEach((b, idx) => {
      const cy = padT + idx * rowH + rowH * 0.5;
      const barH = 22;
      const bw = clampNumber((b.val / maxV) * plotW, 6, plotW, 6);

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
    const canvas = this.el?.querySelector?.<HTMLCanvasElement>('[data-canvas="hdf5-plan"]');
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
    const fullMb = finiteNonNeg(p.full_load_ram_mb, 0);
    const budgetMb = finiteNonNeg(p.ram_budget_mb, 0);
    const streamMb = finiteNonNeg(p.streaming_peak_ram_mb, 0);
    const maxMb = Math.max(fullMb, budgetMb, streamMb, 64) * 1.12;

    const rows = [
      { label: 'Full Unchunked Load', mb: fullMb, color: pal.coral },
      { label: 'Configured RAM Budget', mb: budgetMb, color: pal.gold },
      { label: 'Streaming Partial-Chunk', mb: streamMb, color: pal.emerald },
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
      const bw = clampNumber((r.mb / maxMb) * plotW, 5, plotW, 5);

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
