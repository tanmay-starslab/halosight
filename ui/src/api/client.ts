import { parseSpiceAbsorbers, type SpiceAbsorber } from '../lib/spiceAbsorbers';
import { APP_VERSION, EMISSION_LINE_MAP, EMISSION_LINES_12, FIELD_MAP, IONS_16 } from '../data/catalog';
import { volumeDecodeClient } from '../workers/volumeDecodeClient';
import {
  cleanTngApiKey,
  clearTngApiKey,
  getTngSessionApiKey,
  isTngRememberSessionEnabled,
  isTngSessionOnlyMode,
  setTngRememberSessionEnabled,
  setTngSessionApiKey,
  setTngSessionOnlyMode,
  subscribeTngSessionApiKey,
} from '../state/tngKey';
import { snrPerPixel } from '../lib/kinematics';

export {
  cleanTngApiKey,
  clearTngApiKey,
  getTngSessionApiKey,
  isTngRememberSessionEnabled,
  isTngSessionOnlyMode,
  setTngRememberSessionEnabled,
  setTngSessionApiKey,
  setTngSessionOnlyMode,
  subscribeTngSessionApiKey,
};
import type {
  CosmicObject,
  EmissionLineId,
  EmissionLineSpec,
  EngineMode,
  FieldId,
  IonSpectrum,
  LosProfileSample,
  MultiLevelVolume,
  MultiMessengerIntegrals,
  RayGeometry,
  RenderMode,
  ScaleId,
  SightlineAnomalyFlag,
  SightlineProvenanceCapsule,
  SpectraControls,
  UpdateCheckResult,
  VoigtComponent,
  VolumeCube,
} from '../types';

export interface ScalePhysicsConfig {
  unit: 'pc' | 'kpc' | 'Mpc';
  defaultVelWindow: number;
  minVelWindow: number;
  maxVelWindow: number;
  velStep: number;
  defaultImpactB: number;
}

export const SCALE_PHYSICS: Record<ScaleId, ScalePhysicsConfig> = {
  ISM: {
    unit: 'pc',
    defaultVelWindow: 250,
    minVelWindow: 100,
    maxVelWindow: 800,
    velStep: 25,
    defaultImpactB: 0.28,
  },
  CGM: {
    unit: 'kpc',
    defaultVelWindow: 600,
    minVelWindow: 200,
    maxVelWindow: 1500,
    velStep: 50,
    defaultImpactB: 0.28,
  },
  ICM: {
    unit: 'Mpc',
    defaultVelWindow: 1200,
    minVelWindow: 400,
    maxVelWindow: 2500,
    velStep: 50,
    defaultImpactB: 0.25,
  },
  IGM: {
    unit: 'Mpc',
    defaultVelWindow: 800,
    minVelWindow: 250,
    maxVelWindow: 2000,
    velStep: 50,
    defaultImpactB: 0.30,
  },
};

export function getCanonicalUnit(object: Pick<CosmicObject, 'scale' | 'unit'>): CosmicObject['unit'] {
  if (object.scale === 'ISM') return object.unit === 'AU' ? 'AU' : 'pc';
  if (object.scale === 'CGM') return 'kpc';
  return 'Mpc';
}

export function unitToKpcFactor(unit: CosmicObject['unit']): number {
  if (unit === 'AU') return 4.8481368e-9;
  if (unit === 'pc') return 1e-3;
  if (unit === 'Mpc') return 1e3;
  return 1;
}

export interface PhysicalRayBounds {
  unit: CosmicObject['unit'];
  halfBox: number;
  maxImpact: number;
  step: number;
  toKpc: number;
}

function niceSliderStep(maxVal: number): number {
  const raw = Math.max(1e-4, maxVal / 120);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const mult = norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10;
  return Number((mult * mag).toPrecision(2));
}

export function getPhysicalRayBounds(
  object: Pick<CosmicObject, 'scale' | 'boxSize' | 'unit'>,
): PhysicalRayBounds {
  const unit = getCanonicalUnit(object);
  const fallbackBox =
    object.scale === 'ISM' ? 50 : object.scale === 'CGM' ? 320 : object.scale === 'ICM' ? 8 : 20;
  const rawBox = Number.isFinite(object.boxSize) && object.boxSize > 0 ? object.boxSize : fallbackBox;
  const halfBox = Math.max(1e-4, rawBox * 0.5);
  const maxImpact = halfBox * 0.92;
  return {
    unit,
    halfBox,
    maxImpact,
    step: niceSliderStep(maxImpact),
    toKpc: unitToKpcFactor(unit),
  };
}

export function formatPhysicalLength(
  val: number,
  unit: CosmicObject['unit'],
  compact = false,
): string {
  if (!Number.isFinite(val) || val <= 0) return `0 ${unit}`;
  if (val < 1) return `${val.toFixed(2)} ${unit}`;
  if (val < 10) return `${compact ? val.toFixed(1) : val.toFixed(2)} ${unit}`;
  if (val < 100) return `${compact ? Math.round(val) : val.toFixed(1)} ${unit}`;
  return `${Math.round(val)} ${unit}`;
}

/**
 * Detect whether the frontend is running inside the Tauri desktop WebView.
 */
export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  return (
    '__TAURI_INTERNALS__' in win ||
    '__TAURI__' in win ||
    window.location.protocol === 'tauri:' ||
    window.location.hostname === 'tauri.localhost' ||
    (window.location.protocol !== 'http:' && window.location.protocol !== 'https:')
  );
}

let configuredApiBase: string | null = null;
let desktopAuthToken = '';
const wrappedFetchWindows = new WeakSet<object>();

/**
 * Resolve API base URL for both browser-served (cgs-server) and Tauri desktop webview
 * (`tauri://localhost` or `http://tauri.localhost` where `window.__TAURI_INTERNALS__` is present).
 */
export function getApiBase(): string {
  if (configuredApiBase !== null) return configuredApiBase;
  if (typeof window === 'undefined') return '';
  return isTauriRuntime() ? 'http://127.0.0.1:8790' : '';
}

export let API_BASE = getApiBase();

export function getDesktopAuthToken(): string {
  return desktopAuthToken;
}

function installDesktopFetchAuth(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  if (wrappedFetchWindows.has(window)) {
    return;
  }
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const token = desktopAuthToken;
    const base = API_BASE;
    if (token && base) {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (urlStr === base || urlStr.startsWith(`${base}/`) || urlStr.startsWith(`${base}?`)) {
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        if (!headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        return nativeFetch(input, { ...init, headers });
      }
    }
    return nativeFetch(input, init);
  };
  wrappedFetchWindows.add(window);
}

/**
 * Configure the dynamically discovered embedded Tauri server base URL and per-launch token.
 */
export function configureEmbeddedServer(baseUrl: string, token = ''): void {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  configuredApiBase = cleanBase ? cleanBase : null;
  API_BASE = cleanBase;
  desktopAuthToken = token.trim();
  if (desktopAuthToken) {
    installDesktopFetchAuth();
  }
}

export interface EmbeddedServerConfig {
  port: number;
  base_url: string;
  token: string;
}

/**
 * Discover the dynamic loopback port and per-launch auth token from the Tauri host
 * via `get_embedded_server_config`. No-op in browser mode.
 */
export async function initDesktopBackend(): Promise<EmbeddedServerConfig | null> {
  if (!isTauriRuntime() || typeof window === 'undefined') return null;
  const win = window as unknown as {
    __TAURI__?: { core?: { invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> } };
    __TAURI_INTERNALS__?: { invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
  };
  const invoke = win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke;
  if (typeof invoke !== 'function') return null;
  try {
    const cfg = await invoke<EmbeddedServerConfig>('get_embedded_server_config');
    if (cfg && typeof cfg.base_url === 'string' && cfg.base_url.trim()) {
      configureEmbeddedServer(cfg.base_url, typeof cfg.token === 'string' ? cfg.token : '');
      return cfg;
    }
  } catch {
    // Keep default fallback if Tauri host command is unavailable in tests or older shells.
  }
  return null;
}

/**
 * Fetch the 12 CLOUDY c17.03 emission line specs from cgs-server (GET /api/emission-lines),
 * falling back cleanly to the embedded client catalog if offline.
 */
export async function fetchEmissionLines(): Promise<EmissionLineSpec[]> {
  try {
    const res = await fetch(`${API_BASE}/api/emission-lines`);
    if (res.ok) {
      const json = await res.json();
      if (Array.isArray(json.lines) && json.lines.length > 0) {
        return json.lines.map((l: Record<string, unknown>) => {
          const id = String(l.id) as EmissionLineId;
          const fallback = EMISSION_LINE_MAP[id];
          return {
            id,
            label: String(l.label ?? fallback?.label ?? id),
            short: String(l.short ?? fallback?.short ?? id),
            wave_a: Number(l.wave_a ?? fallback?.wave_a ?? 0),
            band: String(l.band ?? fallback?.band ?? 'Optical') as EmissionLineSpec['band'],
            sb_min: Number(l.sb_min ?? fallback?.sb_min ?? -23),
            sb_max: Number(l.sb_max ?? fallback?.sb_max ?? -16),
            colormap: fallback?.colormap ?? 'inferno',
          };
        });
      }
    }
  } catch {
    // fallback below
  }
  return EMISSION_LINES_12;
}

export interface HealthResponse {
  status: string;
  cores?: number;
  memory_mb?: number;
  version?: string;
}

export interface SubvolumeFilterOptions {
  center_kpc?: [number, number, number];
  radius_kpc?: number;
  max_cells?: number;
}

export interface StreamingLoadStats {
  shards_total: number;
  shards_read: number;
  shards_skipped: number;
  raw_cells_scanned: number;
  cells_loaded: number;
  cropped_by_radius: boolean;
  strided_by_budget: boolean;
  elapsed_ms: number;
}

export interface SnapshotOpenResponse {
  ok: boolean;
  object: CosmicObject;
  latencyMs: number;
  source: 'rust-local';
  message?: string;
  streamingStats?: StreamingLoadStats;
}

function hashSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Check for new releases via GET /api/check-update, with graceful fallback.
 */
export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${API_BASE}/api/check-update`, { signal: controller.signal });
    if (res.ok) {
      const json = (await res.json()) as Partial<UpdateCheckResult>;
      return {
        current_version: json.current_version || APP_VERSION,
        latest_version: json.latest_version || APP_VERSION,
        update_available: Boolean(json.update_available),
        release_url:
          json.release_url || 'https://github.com/tanmay-starslab/halosight/releases',
        notes: json.notes || '',
        assets: Array.isArray(json.assets) ? json.assets : [],
        platform: json.platform || 'desktop',
        arch: json.arch || 'universal',
        status: json.status || 'up_to_date',
      };
    }
  } catch {
    // fallback below
  } finally {
    window.clearTimeout(timer);
  }
  return {
    current_version: APP_VERSION,
    latest_version: APP_VERSION,
    update_available: false,
    release_url: 'https://github.com/tanmay-starslab/halosight/releases',
    notes: '',
    assets: [],
    platform: 'desktop',
    arch: 'universal',
    status: 'offline',
  };
}

/**
 * Check if the local Rust cgs-server is alive.
 */
export async function checkBackendHealth(): Promise<HealthResponse | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 1400);
  try {
    const res = await fetch(`${API_BASE}/api/telemetry`, { signal: controller.signal });
    if (!res.ok) return null;
    const tel = await res.json();
    return {
      status: 'ok',
      cores: tel.cpu_cores,
      memory_mb: tel.ram_used_mb,
      version: tel.version,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export interface SimulationInspectResult {
  format: string;
  sim_code: string;
  display_name: string;
  root_path: string;
  shard_count: number;
  shards: string[];
  total_bytes: number;
  part_types?: {
    gas: number;
    dm: number;
    stars: number;
    bh: number;
  };
  redshift?: number | null;
  box_size_kpc?: number | null;
  grid_dims?: [number, number, number] | null;
  is_multifile?: boolean;
  estimated_ram_gb?: number;
  recommended_mode?: string;
  inspect_ms?: number;
  [key: string]: unknown;
}

/**
 * Header-only fast inspection of local HDF5 snapshots, multi-file snapdirs,
 * FITS 3D/4D spectral cubes, and NPZ/NPY volumes via POST /api/simulation/inspect.
 */
export async function inspectSimulation(path: string): Promise<SimulationInspectResult> {
  const res = await fetch(`${API_BASE}/api/simulation/inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) detail = errJson.error;
    } catch {
      // ignore parse failure
    }
    throw new Error(detail);
  }
  return (await res.json()) as SimulationInspectResult;
}

/**
 * Open a local simulation snapshot, multi-file snapdir, FITS 3D cube, or NPZ volume
 * via Rust cgs-server (POST /api/simulation/open with fallback to POST /api/snapshot/open).
 * Rejects with the server's error, or when cgs-server is unreachable.
 */
export async function openNativeSnapshot(
  pathOrPreset: string,
  presetObject?: CosmicObject,
  filter?: SubvolumeFilterOptions,
): Promise<SnapshotOpenResponse> {
  const t0 = performance.now();
  const lowerPath = pathOrPreset.toLowerCase();
  const isFits = /\.(fits|fit|fts)$/.test(lowerPath);
  const isNpz = /\.(npz|npy)$/.test(lowerPath);
  const defaultFormatLabel = isFits
    ? 'FITS 3D Cube'
    : isNpz
      ? 'NPZ Volume'
      : /snapdir[_-]/i.test(lowerPath)
        ? 'Multi-File HDF5'
        : 'Local HDF5';

  const filterFields: Record<string, unknown> = {};
  if (filter?.center_kpc) filterFields.center_kpc = filter.center_kpc;
  if (typeof filter?.radius_kpc === 'number' && Number.isFinite(filter.radius_kpc) && filter.radius_kpc > 0) {
    filterFields.radius_kpc = filter.radius_kpc;
  }
  if (typeof filter?.max_cells === 'number' && Number.isFinite(filter.max_cells) && filter.max_cells > 0) {
    filterFields.max_cells = Math.round(filter.max_cells);
  }

  const postOpen = async (endpoint: string) =>
    fetch(`${API_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        endpoint === '/api/snapshot/open'
          ? { path_or_preset: pathOrPreset, ...filterFields }
          : { path: pathOrPreset, ...filterFields },
      ),
    });

  let res: Response;
  try {
    res = await postOpen('/api/simulation/open');
    if (res.status === 404 || res.status === 405) {
      res = await postOpen('/api/snapshot/open');
    }
  } catch (err) {
    // Without cgs-server nothing can be opened: report it instead of inventing a load.
    throw new Error(`cgs-server not reachable (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  const data = await res.json();
  const meta = data.meta ?? {};
  const latencyMs = Number(data.kdtree_build_ms ?? data.latency_ms ?? (performance.now() - t0));
  const defaultScale: CosmicObject['scale'] = isFits ? 'ISM' : 'CGM';
  const base = presetObject ?? {
    id: `native-${hashSeed(pathOrPreset).toString(16)}`,
    name: meta.name || pathOrPreset.split('/').pop() || 'Local Simulation',
    scale: (data.scale ?? defaultScale) as CosmicObject['scale'],
    suite: String(meta.format ?? data.format ?? defaultFormatLabel),
    redshift: Number(meta.redshift ?? data.redshift ?? 0.0),
    massLabel:
      data.mass_label ??
      (Number(data.shard_count) > 1
        ? `${Number(data.shard_count)} shards`
        : isFits
          ? 'FITS 3D Cube'
          : 'Local Simulation'),
    boxSize: Number(meta.rvir_kpc ? meta.rvir_kpc * 2 : (meta.box_size_kpc ?? data.box_size ?? 320)),
    unit: (data.unit ?? (defaultScale === 'ISM' ? 'pc' : 'kpc')) as CosmicObject['unit'],
    cells: Number(meta.num_cells ?? data.cells ?? 100_000),
    hdf5Path: pathOrPreset,
  };
  const streamingStats: StreamingLoadStats | undefined =
    data.streaming_stats && typeof data.streaming_stats === 'object'
      ? (data.streaming_stats as StreamingLoadStats)
      : undefined;
  return {
    ok: true,
    object: { ...base, cells: Number(meta.num_cells ?? data.cells ?? base.cells), hdf5Path: pathOrPreset },
    latencyMs,
    source: 'rust-local',
    streamingStats,
  };
}

/**
 * Fetch or synthesize a 3D binary float32 volume cube from cgs-server (/api/volume/voxelize)
 * or Hugging Face (/api/hf/volume).
 */
export async function fetchVolumeCube(params: {
  engineMode: EngineMode;
  object: CosmicObject;
  field: FieldId;
  renderMode?: RenderMode;
  emissionLine?: EmissionLineId;
  center: [number, number, number];
  halfExtent: number;
  lodLevel: number;
  signal?: AbortSignal;
}): Promise<VolumeCube> {
  const { engineMode, object, field, renderMode, emissionLine, center, halfExtent, lodLevel, signal } = params;
  const dim = lodLevel >= 4 ? 72 : 64;
  const t0 = performance.now();
  const isEmission = renderMode === 'emission';
  const lineId: EmissionLineId = emissionLine ?? 'Ha_6563';
  const lineSpec = EMISSION_LINE_MAP[lineId];

  const ION_FIELDS = new Set(['HI', 'MgII', 'CIV', 'OVI', 'NeVIII', 'OVII', 'OVIII']);
  const rustField = isEmission
    ? `SB_${lineId}`
    : ION_FIELDS.has(field)
      ? `SB_${field}`
      : field;

  const endpoint =
    engineMode === 'rust-local'
      ? `${API_BASE}/api/volume/voxelize`
      : `${API_BASE}/api/hf/volume/${encodeURIComponent(object.id)}/${encodeURIComponent(rustField)}`;

  const kpcScale = unitToKpcFactor(getCanonicalUnit(object));
  const centerKpc: [number, number, number] = [
    center[0] * kpcScale,
    center[1] * kpcScale,
    center[2] * kpcScale,
  ];
  const halfExtentKpc = halfExtent * kpcScale;

  try {
    const res = await fetch(endpoint, {
      method: engineMode === 'rust-local' ? 'POST' : 'GET',
      headers: engineMode === 'rust-local' ? { 'Content-Type': 'application/json' } : undefined,
      body:
        engineMode === 'rust-local'
          ? JSON.stringify({
              center_kpc: centerKpc,
              half_width_kpc: halfExtentKpc,
              resolution: dim,
              field: rustField,
              redshift: object.redshift,
              encoding: 'f32',
            })
          : undefined,
      signal,
    });

    if (res.ok) {
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/octet-stream')) {
        const buf = await res.arrayBuffer();
        const decoded = await volumeDecodeClient.decodeVolumeBuffer(buf, {
          levelCount: 1,
          isEmission,
          encoding: 'f32',
        });
        const level0 = decoded.levels[0];
        const cubeDim = decoded.dim;
        if (level0 && cubeDim >= 16) {
          const latencyMs = Number(
            res.headers.get('x-cgs-elapsed-ms') ??
              res.headers.get('x-cgs-latency-ms') ??
              (performance.now() - t0),
          );
          if (isEmission) {
            const sbMin = Number(res.headers.get('x-cgs-sb-min') ?? lineSpec.sb_min);
            const sbMax = Number(res.headers.get('x-cgs-sb-max') ?? lineSpec.sb_max);
            return {
              dim: cubeDim,
              data: level0.data,
              field: rustField,
              center,
              halfExtent,
              unit: object.unit,
              lodLevel,
              minVal: sbMin,
              maxVal: sbMax,
              latencyMs,
              source: engineMode,
              isPhysicalEmission: true,
              sbMin,
              sbMax,
            };
          }
          const meta = FIELD_MAP[field];
          return {
            dim: cubeDim,
            data: level0.data,
            field,
            center,
            halfExtent,
            unit: object.unit,
            lodLevel,
            minVal: meta?.logMin ?? -6,
            maxVal: meta?.logMax ?? 0,
            latencyMs,
            source: engineMode,
            isPhysicalEmission: false,
          };
        }
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  // Physics-inspired procedural multi-scale 3D gas volume fallback (runs in ~8-14ms)
  const fallbackField: FieldId = isEmission
    ? lineSpec.band === 'X-ray'
      ? 'OVII'
      : lineSpec.band === 'Optical' || lineSpec.band === 'NUV'
        ? 'HI'
        : 'OVI'
    : field;
  const data = synthesizePhysicalVolume(object, fallbackField, center, halfExtent, dim);
  const latencyMs = Math.max(4.5, performance.now() - t0);
  const meta = FIELD_MAP[field];
  return {
    dim,
    data,
    field: isEmission ? rustField : field,
    center,
    halfExtent,
    unit: object.unit,
    lodLevel,
    minVal: isEmission ? lineSpec.sb_min : (meta?.logMin ?? -6),
    maxVal: isEmission ? lineSpec.sb_max : (meta?.logMax ?? 0),
    latencyMs,
    source: 'synthetic',
    isPhysicalEmission: false,
    sbMin: isEmission ? lineSpec.sb_min : undefined,
    sbMax: isEmission ? lineSpec.sb_max : undefined,
  };
}

/**
 * Fetch 3 nested concentric volume levels (L0: 1.0x, L1: 0.25x, L2: 0.0625x halfExtent)
 * from /api/volume/multilevel with graceful fallback to /api/volume/voxelize (or /api/volume)
 * and high-resolution multi-scale synthesis when offline.
 */
export async function fetchMultiLevelVolume(params: {
  engineMode: EngineMode;
  object: CosmicObject;
  field: FieldId;
  renderMode?: RenderMode;
  emissionLine?: EmissionLineId;
  center: [number, number, number];
  halfExtent: number;
  lodLevel: number;
  signal?: AbortSignal;
}): Promise<MultiLevelVolume> {
  const { engineMode, object, field, renderMode, emissionLine, center, halfExtent, lodLevel, signal } = params;
  const t0 = performance.now();
  const isEmission = renderMode === 'emission';
  const lineId: EmissionLineId = emissionLine ?? 'Ha_6563';
  const lineSpec = EMISSION_LINE_MAP[lineId];
  const ION_FIELDS = new Set(['HI', 'MgII', 'CIV', 'OVI', 'NeVIII', 'OVII', 'OVIII']);
  const rustField = isEmission ? `SB_${lineId}` : ION_FIELDS.has(field) ? `SB_${field}` : field;
  const dim = lodLevel >= 4 ? 72 : 64;

  // 1. Try dedicated /api/volume/multilevel endpoint if exposed by cgs-server
  if (engineMode === 'rust-local') {
    const kpcScale = unitToKpcFactor(getCanonicalUnit(object));
    try {
      const res = await fetch(`${API_BASE}/api/volume/multilevel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          center_kpc: [center[0] * kpcScale, center[1] * kpcScale, center[2] * kpcScale],
          half_widths_kpc: [
            halfExtent * kpcScale,
            halfExtent * 0.25 * kpcScale,
            halfExtent * 0.0625 * kpcScale,
          ],
          resolution: dim,
          field: rustField,
          redshift: object.redshift,
          encoding: 'f32',
        }),
        signal,
      });
      if (res.ok && (res.headers.get('content-type') || '').includes('application/octet-stream')) {
        const buf = await res.arrayBuffer();
        const decoded = await volumeDecodeClient.decodeVolumeBuffer(buf, {
          levelCount: 3,
          isEmission,
          encoding: 'f32',
        });
        const cubeDim = decoded.dim;
        if (cubeDim >= 16 && decoded.levels.length === 3) {
          const latencyMs = Number(res.headers.get('x-cgs-elapsed-ms') ?? performance.now() - t0);
          const meta = FIELD_MAP[field];
          const sbMin = Number(res.headers.get('x-cgs-sb-min') ?? lineSpec.sb_min);
          const sbMax = Number(res.headers.get('x-cgs-sb-max') ?? lineSpec.sb_max);
          const buildCube = (levelIdx: number, scale: number): VolumeCube => {
            const lv = decoded.levels[levelIdx];
            return {
              dim: cubeDim,
              data: lv.data,
              field: isEmission ? rustField : field,
              center,
              halfExtent: halfExtent * scale,
              unit: object.unit,
              lodLevel: levelIdx,
              minVal: isEmission ? sbMin : (meta?.logMin ?? -6),
              maxVal: isEmission ? sbMax : (meta?.logMax ?? 0),
              latencyMs,
              source: 'rust-local',
              isPhysicalEmission: isEmission,
              sbMin: isEmission ? sbMin : undefined,
              sbMax: isEmission ? sbMax : undefined,
            };
          };
          return {
            l0: buildCube(0, 1.0),
            l1: buildCube(1, 0.25),
            l2: buildCube(2, 0.0625),
            totalLatencyMs: latencyMs,
          };
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  // 2. Fetch L0 (coarse full box) via /api/volume/voxelize or fallback
  const l0 = await fetchVolumeCube(params);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  // 3. Populate nested L1 (±0.25) and L2 (±0.0625) in parallel (or locally if synthetic)
  let l1: VolumeCube | null = null;
  let l2: VolumeCube | null = null;
  if (l0.source !== 'synthetic') {
    const [r1, r2] = await Promise.all([
      fetchVolumeCube({ ...params, halfExtent: halfExtent * 0.25, lodLevel: Math.min(4, lodLevel) }),
      fetchVolumeCube({ ...params, halfExtent: halfExtent * 0.0625, lodLevel: Math.min(4, lodLevel) }),
    ]);
    l1 = r1;
    l2 = r2;
  } else {
    const fallbackField: FieldId = isEmission
      ? lineSpec.band === 'X-ray'
        ? 'OVII'
        : lineSpec.band === 'Optical' || lineSpec.band === 'NUV'
          ? 'HI'
          : 'OVI'
      : field;
    const fineDim = 64;
    l1 = {
      ...l0,
      dim: fineDim,
      halfExtent: halfExtent * 0.25,
      data: synthesizePhysicalVolume(object, fallbackField, center, halfExtent * 0.25, fineDim),
    };
    l2 = {
      ...l0,
      dim: fineDim,
      halfExtent: halfExtent * 0.0625,
      data: synthesizePhysicalVolume(object, fallbackField, center, halfExtent * 0.0625, fineDim),
    };
  }

  return {
    l0,
    l1,
    l2,
    totalLatencyMs: Math.max(l0.latencyMs, performance.now() - t0),
  };
}

function synthesizePhysicalVolume(
  object: CosmicObject,
  field: FieldId,
  center: [number, number, number],
  halfExtent: number,
  dim: number,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(dim * dim * dim);
  const seed = hashSeed(`${object.id}:${field}`);
  const p1 = (seed & 0xff) * 0.04;
  const p2 = ((seed >>> 8) & 0xff) * 0.04;
  const p3 = ((seed >>> 16) & 0xff) * 0.04;

  const scaleNorm = object.boxSize * 0.5 || 1;
  const isIonShell = field === 'OVI' || field === 'NeVIII' || field === 'CIV';
  const isColdClump = field === 'HI' || field === 'MgII';
  const isHotCore = field === 'T' || field === 'OVII' || field === 'OVIII' || field === 'EM' || field === 'Pth';
  const isFilamentary = object.scale === 'IGM' || object.scale === 'ISM' || field === 'Mach';

  let idx = 0;
  for (let z = 0; z < dim; z++) {
    const fz = (z / (dim - 1)) * 2 - 1;
    const wz = (center[2] + fz * halfExtent) / scaleNorm;
    for (let y = 0; y < dim; y++) {
      const fy = (y / (dim - 1)) * 2 - 1;
      const wy = (center[1] + fy * halfExtent) / scaleNorm;
      for (let x = 0; x < dim; x++) {
        const fx = (x / (dim - 1)) * 2 - 1;
        const wx = (center[0] + fx * halfExtent) / scaleNorm;

        const r2 = wx * wx + wy * wy + wz * wz;
        const r = Math.sqrt(r2);

        // Multi-frequency anisotropic filament & turbulent cascade
        const n1 =
          Math.sin(wx * 4.3 + p1 + Math.cos(wy * 3.1 + p2)) *
          Math.cos(wy * 4.7 + p2 + Math.sin(wz * 3.7 + p3)) *
          Math.sin(wz * 4.1 + p3 + Math.cos(wx * 2.9));
        const n2 =
          Math.sin(wx * 10.5 - wy * 6.2 + p2) *
          Math.cos(wy * 9.3 + wz * 7.8 + p3) *
          Math.sin(wz * 11.1 + wx * 5.4 + p1);
        const ridge = 1.0 - Math.abs(n1);
        const filament = Math.pow(Math.max(0, ridge), isFilamentary ? 3.2 : 2.1);

        // Radial halo / disk / core profiles
        let val = 0;
        if (isFilamentary) {
          const web = filament * 0.72 + Math.max(0, n2) * 0.28;
          const envelope = Math.exp(-r2 * 0.55);
          val = web * (0.45 + 0.55 * envelope);
        } else if (isColdClump) {
          const disk = Math.exp(-Math.abs(wy) * 6.5) * Math.exp(-(wx * wx + wz * wz) * 3.5);
          const clouds = Math.pow(Math.max(0, 0.55 * n1 + 0.45 * n2), 2.2) * Math.exp(-r2 * 1.4);
          val = Math.min(1, disk * 0.92 + clouds * 1.35 + filament * 0.25 * Math.exp(-r2 * 1.8));
        } else if (isIonShell) {
          const shell = Math.exp(-Math.pow((r - 0.42) / 0.24, 2));
          const core = Math.exp(-r2 * 3.2) * 0.35;
          val = (shell * 0.78 + core) * (0.52 + 0.48 * filament + 0.22 * n2);
        } else if (isHotCore) {
          const betaProfile = 1.0 / Math.pow(1.0 + r2 * 6.2, 1.15);
          const shocks = Math.pow(Math.max(0, n2), 2.0) * 0.32 * Math.exp(-r2 * 1.1);
          val = betaProfile * (0.76 + 0.24 * filament) + shocks;
        } else if (field === 'K' || field === 'tcool') {
          const invCore = 1.0 - Math.exp(-r2 * 2.5);
          const outer = Math.exp(-r2 * 0.7);
          val = invCore * outer * (0.6 + 0.4 * filament) + 0.18 * Math.max(0, n2);
        } else {
          // nH, Z
          const nfw = 1.0 / (0.18 + Math.pow(r, 1.35) * 2.4);
          val = Math.min(1, nfw * 0.28 * (0.65 + 0.45 * filament + 0.25 * Math.max(0, n2)));
        }

        // Soft spherical boundary fade so box edges don't clip harshly
        const edgeFade = Math.max(0, Math.min(1, (1.02 - Math.max(Math.abs(fx), Math.abs(fy), Math.abs(fz))) * 4.5));
        out[idx++] = Math.max(0, Math.min(1, val * edgeFade));
      }
    }
  }
  return out;
}

// =================================================================================================
// Real Hosted Sightline Catalogs (`catalog.json`), TNGS v1/v2 Binaries (`s/<sid>.bin`),
// and Multi-Component Voigt Catalogs (`components.json` / `c/<sid>.json`) via Local SSD Cache
// =================================================================================================

const HF_ALLOWED_PREFIX = 'https://huggingface.co/datasets/tanmay-starslab/';
const C_KMS = 299792.458;
const FWHM_TO_SIGMA = 1 / 2.35482;
const SIGMA0 = 0.02654008;
const SQPI = Math.sqrt(Math.PI);
const ISQPI = 1 / SQPI;
const LSF_FLOOR = 0.3;
const LSF_HALF = 4;
const TNGS_MAX_WEB_N = 20001;

export const TNGS_REGISTRY_KEYS = [
  'HI',
  'MgII',
  'SiII',
  'CII',
  'SiIII',
  'CIII',
  'SiIV',
  'CIV',
  'NV',
  'OVI',
  'NeVIII',
  'OVII',
] as const;

export const COMP_FLAG = {
  SAT: 1,
  BOUND: 2,
  MAXCOMP: 4,
  POORFIT: 8,
  EDGE: 16,
  NOERR: 32,
  DAMPED: 64,
  BUDGET: 128,
} as const;

const DEFAULT_COMP_KEYS = ['v', 'dv', 'logN', 'dlogN', 'b', 'db', 'region', 'flag', 'EW'] as const;

export interface HostedComponentDetail {
  v: number;
  dv: number | null;
  logN: number;
  dlogN: number | null;
  b: number;
  db: number | null;
  region: number;
  flag: number;
  ew: number | null;
  isLowerLimit: boolean;
  logNLo: number | null;
}

export interface HostedSightlineEntry {
  id: string;
  orientation?: string;
  b_kpc: number;
  azimuth_deg?: number;
  inclination_deg?: number;
  seed?: number | null;
  v_sys?: number;
  source?: string;
  data_version?: number;
  lines?: string[];
  W_kms?: Record<string, number>;
  logN?: Record<string, number>;
  logN_aod?: Record<string, number>;
  ions?: Record<string, { n_comp?: number; min_flux?: number; showcase?: boolean }>;
  has_components?: boolean;
  rank?: number | null;
  score?: number | null;
  n_showcase_ions?: number | null;
  star?: boolean;
  showcase?: boolean;
  p0?: [number, number, number];
  p1?: [number, number, number];
  n_fit?: Record<string, number>;
}

export interface HostedCatalog {
  version?: number;
  registry_tag?: string;
  scoring?: string;
  generation?: Record<string, unknown>;
  galaxy?: {
    sim?: string;
    snapshot?: number;
    redshift?: number;
    subhalo_id?: string | number;
    R200c_kpc?: number;
    M200c_Msun?: number;
    Mstar_Msun?: number;
    SFR_Msun_yr?: number;
  };
  ions?: string[];
  spectra_source?: {
    source?: string;
    label?: string;
    short?: string;
    path?: string;
    text?: string;
  };
  entries: HostedSightlineEntry[];
}

export interface DecodedTngsLine {
  n: number;
  u0: number;
  du: number;
  rest: number;
  flux: Float64Array;
}

export interface DecodedTngs {
  version: 1 | 2;
  vSys: number | null;
  skipped: string[];
  lines: Record<string, DecodedTngsLine>;
}

export interface HostedSightlineMeta {
  sid: string;
  bKpc: number;
  azimuthDeg: number;
  inclinationDeg: number;
  orientation: string;
  vSys: number;
  totalComponents: number;
  catalogSize: number;
  sightlineIndex: number;
  entryIds: string[];
  entries?: HostedSightlineEntry[];
  provenanceLabel: string;
  cacheStatus: string;
  componentsByIonId: Record<string, HostedComponentDetail[]>;
}

export interface CastSightlineResult {
  spectra: IonSpectrum[];
  latencyMs: number;
  source: 'rust-local' | 'hf-cloud' | 'synthetic';
  provenance: string;
  hosted?: HostedSightlineMeta;
  losProfile?: LosProfileSample[] | null;
  provenanceCapsule?: SightlineProvenanceCapsule | null;
  anomalies?: SightlineAnomalyFlag[];
  multiMessenger?: MultiMessengerIntegrals | null;
  /** Server base noise seed (decimal u64), for client-side re-convolution. */
  noiseSeed?: string;
  absorbers?: SpiceAbsorber[];
  /** Why the server was not used, when `source` is 'synthetic'. */
  error?: string;
}

interface AtomicLineData {
  lam0_A: number;
  f: number;
  gamma_s: number;
}

interface ParsedComponentsBundle {
  compKeys: string[];
  paramsTag: string | null;
  fitter: string | null;
  atomic: Record<string, AtomicLineData>;
  entries: Record<string, Record<string, unknown>>;
  aod: Record<string, Record<string, unknown>>;
}

interface CachedSightlineComponents {
  ions: Record<string, HostedComponentDetail[]>;
  atomic: Record<string, AtomicLineData>;
}

// Weideman (1994) N=32 Faddeeva rational coefficients (exact port of portals/cgm/js/fit.js)
const WN = 32;
const WL = Math.sqrt(WN / Math.SQRT2);
const WA: Float64Array = (() => {
  const M = 2 * WN;
  const f = new Float64Array(2 * M);
  for (let k = -M + 1; k <= M - 1; k++) {
    const t = WL * Math.tan((k * Math.PI) / M / 2);
    f[k + M] = Math.exp(-t * t) * (WL * WL + t * t);
  }
  f[0] = 0;
  const fs = new Float64Array(2 * M);
  for (let j = 0; j < 2 * M; j++) fs[j] = f[(j + M) % (2 * M)];
  const a = new Float64Array(WN);
  for (let n = 1; n <= WN; n++) {
    let s = 0;
    for (let j = 0; j < 2 * M; j++) s += fs[j] * Math.cos((2 * Math.PI * j * n) / (2 * M));
    a[WN - n] = s / (2 * M);
  }
  return a;
})();

function voigtH(x: number, y: number): number {
  if (Math.abs(x) > 10) {
    const d = x * x + y * y;
    const zr = x / d;
    const zi = -y / d;
    const q2r = zr * zr - zi * zi;
    const q2i = 2 * zr * zi;
    const q4r = q2r * q2r - q2i * q2i;
    const q4i = 2 * q2r * q2i;
    const q6r = q4r * q2r - q4i * q2i;
    const q6i = q4r * q2i + q4i * q2r;
    const q8r = q4r * q4r - q4i * q4i;
    const q8i = 2 * q4r * q4i;
    const sr = 1 + 0.5 * q2r + 0.75 * q4r + 1.875 * q6r + 6.5625 * q8r;
    const si = 0.5 * q2i + 0.75 * q4i + 1.875 * q6i + 6.5625 * q8i;
    const pi = zr * si + zi * sr;
    return -pi * ISQPI;
  }
  const dr = WL + y;
  const di = -x;
  const nr = WL - y;
  const ni = x;
  const den = dr * dr + di * di;
  const Zr = (nr * dr + ni * di) / den;
  const Zi = (ni * dr - nr * di) / den;
  let pr = 0;
  let pi = 0;
  for (let k = 0; k < WN; k++) {
    const tr = pr * Zr - pi * Zi + WA[k];
    const ti = pr * Zi + pi * Zr;
    pr = tr;
    pi = ti;
  }
  const ir = dr / den;
  const ii = -di / den;
  const i2r = ir * ir - ii * ii;
  const i2i = 2 * ir * ii;
  return 2 * (pr * i2r - pi * i2i) + ir * ISQPI;
}

function ensureSlash(u: string): string {
  return u.endsWith('/') ? u : `${u}/`;
}

/**
 * Resolve the true hosted catalog/spectra base URL for any of the 901 objects across
 * ISM (6), CGM (507), ICM (382), and IGM (6), returning null for local HDF5 snapshots.
 */
export function resolveHostedBaseUrl(object: CosmicObject): string | null {
  if (object.hdf5Path || object.id.startsWith('native-')) return null;

  const rawId = (object.rawId ?? object.id.replace(/^(ism|cgm|icm|igm)-/i, '')).trim();
  if (object.baseUrl && object.baseUrl.startsWith(HF_ALLOWED_PREFIX)) {
    return ensureSlash(object.baseUrl);
  }

  if (object.scale === 'CGM') {
    if (object.id === 'cgm-488530' || rawId === '488530') {
      return '/portals/cgm/data/';
    }
    return `/portals/cgm/data/gal/${rawId}/`;
  }
  if (object.scale === 'ISM') {
    if (rawId === 'RTML_50pc') {
      return '/portals/ism/data/';
    }
    return `/portals/ism/data/gal/${rawId}/`;
  }
  if (object.scale === 'IGM') {
    if (rawId === 'simba100_cosmic_web') {
      return '/portals/igm/data/';
    }
    return `/portals/igm/data/gal/${rawId}/`;
  }
  if (object.scale === 'ICM') {
    if (object.baseUrl && object.baseUrl.startsWith('/portals/')) {
      return ensureSlash(object.baseUrl);
    }
    return `/portals/icm/data/gal/${rawId}/`;
  }
  return object.baseUrl ? ensureSlash(object.baseUrl) : null;
}

/**
 * Route Hugging Face URLs through `cgs-server`'s local SSD cache (`/api/hf-cache?url=...`)
 * and bundled portal paths through `${API_BASE}/portals/...`.
 */
export function toServerAssetUrl(url: string): string {
  let resolved = url;
  if (url.startsWith(HF_ALLOWED_PREFIX)) {
    resolved = `${API_BASE}/api/hf-cache?url=${encodeURIComponent(url)}`;
  } else if (url.startsWith('/')) {
    resolved = `${API_BASE}${url}`;
  }
  if (desktopAuthToken && API_BASE && resolved.startsWith(`${API_BASE}/`)) {
    const hashIdx = resolved.indexOf('#');
    const basePart = hashIdx >= 0 ? resolved.slice(0, hashIdx) : resolved;
    const hashPart = hashIdx >= 0 ? resolved.slice(hashIdx) : '';
    const queryIdx = basePart.indexOf('?');
    const queryStr = queryIdx >= 0 ? basePart.slice(queryIdx + 1) : '';
    if (!new URLSearchParams(queryStr).has('token')) {
      const sep = queryIdx >= 0 ? '&' : '?';
      return `${basePart}${sep}token=${encodeURIComponent(desktopAuthToken)}${hashPart}`;
    }
  }
  return resolved;
}

async function maybeGunzipArrayBuffer(buf: ArrayBuffer): Promise<ArrayBuffer> {
  if (buf.byteLength >= 2) {
    const head = new Uint8Array(buf, 0, 2);
    if (head[0] === 0x1f && head[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('Gzip decompression is unavailable in this browser runtime');
      }
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
      return await new Response(stream).arrayBuffer();
    }
  }
  return buf;
}

/**
 * Decode a raw or gzip-wrapped `s/<sid>.bin` TNGS sightline binary (v1 or v2),
 * matching `portals/cgm/js/fit.js::decodeTNGS` exactly.
 */
export async function decodeTngsBinary(
  arrayBuffer: ArrayBuffer,
  keys?: readonly string[] | null,
): Promise<DecodedTngs> {
  const rawBuf = await maybeGunzipArrayBuffer(arrayBuffer);
  const len = rawBuf.byteLength;
  const dv = new DataView(rawBuf);
  if (
    len < 8 ||
    String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'TNGS'
  ) {
    throw new Error('not a TNGS sightline binary');
  }

  const reg = new Set<string>(keys && keys.length > 0 ? keys : TNGS_REGISTRY_KEYS);
  const ver = dv.getUint8(4);
  const nl = dv.getUint8(5);
  const lines: Record<string, DecodedTngsLine> = {};
  const skipped: string[] = [];

  if (ver === 1) {
    const V1 = ['OVI', 'HILyb', 'CIII'];
    if (nl !== 3) throw new Error(`TNGS v1: expected 3 lines, got ${nl}`);
    let o = 8;
    for (let l = 0; l < 3; l++) {
      if (o + 36 > len) throw new Error('truncated TNGS binary');
      const n = dv.getUint32(o, true);
      const lam0 = dv.getFloat64(o + 4, true);
      const dlg = dv.getFloat64(o + 12, true);
      const rest = dv.getFloat64(o + 20, true);
      o += 36;
      if (o + 2 * n > len) throw new Error('truncated TNGS binary');
      const k = V1[l];
      if (k === 'HILyb' || !reg.has(k)) {
        skipped.push(k);
      } else {
        const flux = new Float64Array(n);
        for (let i = 0; i < n; i++) flux[i] = dv.getUint16(o + 2 * i, true) / 65535;
        lines[k] = {
          n,
          u0: C_KMS * (lam0 / rest - 1),
          du: (C_KMS * dlg) / rest,
          rest,
          flux,
        };
      }
      o += 2 * n;
    }
    if (o !== len) throw new Error('trailing bytes in TNGS binary');
    return { version: 1, vSys: null, skipped, lines };
  }

  if (ver !== 2) throw new Error(`unsupported TNGS version ${ver}`);
  if (len < 16) throw new Error('truncated TNGS binary');
  if (!(nl >= 1 && nl <= reg.size)) {
    throw new Error(`TNGS v2: nlines ${nl} outside 1..${reg.size}`);
  }
  const vSys = dv.getFloat64(8, true);
  if (!Number.isFinite(vSys)) throw new Error('TNGS v2: v_sys not finite');

  let o = 16;
  const seen = new Set<string>();
  for (let l = 0; l < nl; l++) {
    if (o + 40 > len) throw new Error('truncated TNGS binary');
    let end = 8;
    while (end > 0 && dv.getUint8(o + end - 1) === 0) end--;
    let k = '';
    for (let i = 0; i < end; i++) {
      const c = dv.getUint8(o + i);
      k += c < 128 ? String.fromCharCode(c) : '\ufffd';
    }
    const n = dv.getUint32(o + 8, true);
    const u0 = dv.getFloat64(o + 16, true);
    const du = dv.getFloat64(o + 24, true);
    const rest = dv.getFloat64(o + 32, true);
    o += 40;
    if (seen.has(k)) throw new Error(`duplicate line key ${JSON.stringify(k)} in TNGS binary`);
    seen.add(k);
    if (!(n >= 1 && n <= TNGS_MAX_WEB_N)) {
      throw new Error(`TNGS v2: line ${JSON.stringify(k)} has n ${n} outside 1..${TNGS_MAX_WEB_N}`);
    }
    if (!(Number.isFinite(u0) && Number.isFinite(du) && Number.isFinite(rest))) {
      throw new Error(`TNGS v2: line ${JSON.stringify(k)} has non-finite u0/du/rest`);
    }
    if (!(du > 0)) {
      throw new Error(`TNGS v2: line ${JSON.stringify(k)} has du ${du} <= 0`);
    }
    if (o + 2 * n > len) throw new Error('truncated TNGS binary');
    if (!reg.has(k)) {
      skipped.push(k);
    } else {
      const flux = new Float64Array(n);
      for (let i = 0; i < n; i++) flux[i] = dv.getUint16(o + 2 * i, true) / 65535;
      lines[k] = { n, u0, du, rest, flux };
    }
    o += 2 * n;
  }
  if (o !== len) throw new Error('trailing bytes in TNGS binary');
  return { version: 2, vSys, skipped, lines };
}

function roundHalfAway(x: number, decimals: number): number {
  const p = Math.pow(10, decimals);
  return (Math.sign(x) * Math.floor(Math.abs(x) * p + 0.5)) / p + 0;
}

export function isComponentLowerLimit(flag: number): boolean {
  const f = flag | 0;
  return Boolean(f & COMP_FLAG.NOERR) || (Boolean(f & COMP_FLAG.SAT) && !Boolean(f & COMP_FLAG.DAMPED));
}

function finiteNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function annotateComponentLimits(
  ions: Record<string, HostedComponentDetail[]>,
  aod?: Record<string, unknown> | null,
): Record<string, HostedComponentDetail[]> {
  const out: Record<string, HostedComponentDetail[]> = {};
  for (const [k, list] of Object.entries(ions)) {
    const reg = new Map<number, number>();
    const ent = aod && aod[k];
    if (Array.isArray(ent) && Array.isArray(ent[1])) {
      for (const g of ent[1]) {
        if (Array.isArray(g) && g.length >= 4) {
          const regId = finiteNum(g[0]);
          const aodLogN = finiteNum(g[3]);
          if (regId !== null && aodLogN !== null) reg.set(regId, aodLogN);
        }
      }
    }

    const res = list.map((c) => ({ ...c }));
    const byRegion = new Map<number, HostedComponentDetail[]>();
    for (const c of res) {
      if (reg.has(c.region)) {
        const grp = byRegion.get(c.region) ?? [];
        grp.push(c);
        byRegion.set(c.region, grp);
      }
    }

    for (const [rId, group] of byRegion.entries()) {
      const aLog = reg.get(rId);
      if (aLog === undefined || !Number.isFinite(aLog)) continue;
      let mLin = 0;
      let wLin = 0;
      for (const c of group) {
        if (!Number.isFinite(c.logN)) continue;
        const nLin = Math.pow(10, c.logN);
        if (c.isLowerLimit) wLin += nLin;
        else mLin += nLin;
      }
      if (!(wLin > 0)) continue;
      const nTot = Math.pow(10, aLog);
      const pool = nTot - mLin > 0 ? nTot - mLin : (nTot * wLin) / (wLin + mLin);
      if (!(pool > 0) || !Number.isFinite(pool)) continue;
      const lp = Math.log10(pool);
      const lw = Math.log10(wLin);
      for (const c of group) {
        if (c.isLowerLimit && Number.isFinite(c.logN)) {
          const lo = lp + c.logN - lw;
          if (Number.isFinite(lo)) c.logNLo = roundHalfAway(lo, 3);
        }
      }
    }
    out[k] = res;
  }
  return out;
}

function parseAtomicMap(paramsObj: unknown): Record<string, AtomicLineData> {
  const out: Record<string, AtomicLineData> = {};
  if (!paramsObj || typeof paramsObj !== 'object') return out;
  const atomic = (paramsObj as Record<string, unknown>).atomic;
  if (!atomic || typeof atomic !== 'object') return out;
  for (const [k, raw] of Object.entries(atomic as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const lam0 = finiteNum(obj.lam0 ?? obj.lam0_A);
    const f = finiteNum(obj.f);
    const gamma = finiteNum(obj.gamma ?? obj.gamma_s) ?? 0;
    if (lam0 !== null && lam0 > 0 && f !== null && f > 0) {
      out[k] = { lam0_A: lam0, f, gamma_s: gamma };
    }
  }
  return out;
}

function normalizeComponentsForEntry(
  rawEntry: Record<string, unknown> | null | undefined,
  compKeys: readonly string[],
  topAod?: Record<string, unknown> | null,
): Record<string, HostedComponentDetail[]> {
  if (!rawEntry || typeof rawEntry !== 'object') return {};
  const ions: Record<string, HostedComponentDetail[]> = {};
  const inlineAod =
    rawEntry.aod && typeof rawEntry.aod === 'object'
      ? (rawEntry.aod as Record<string, unknown>)
      : null;

  for (const [ionKey, rawList] of Object.entries(rawEntry)) {
    if (ionKey === 'aod' || !Array.isArray(rawList)) continue;
    const parsed: HostedComponentDetail[] = [];
    for (const item of rawList) {
      let rec: Record<string, unknown>;
      if (Array.isArray(item)) {
        rec = {};
        for (let i = 0; i < compKeys.length; i++) rec[compKeys[i]] = item[i];
      } else if (item && typeof item === 'object') {
        rec = item as Record<string, unknown>;
      } else {
        continue;
      }
      const v = finiteNum(rec.v);
      const logN = finiteNum(rec.logN);
      const b = finiteNum(rec.b);
      if (v === null || logN === null || b === null) continue;
      const flag = Number(rec.flag ?? 0) | 0;
      const region = Number(rec.region ?? 0) | 0;
      parsed.push({
        v,
        dv: finiteNum(rec.dv),
        logN,
        dlogN: finiteNum(rec.dlogN),
        b,
        db: finiteNum(rec.db),
        region,
        flag,
        ew: finiteNum(rec.EW ?? rec.ew),
        isLowerLimit: isComponentLowerLimit(flag),
        logNLo: null,
      });
    }
    ions[ionKey] = parsed;
  }

  return annotateComponentLimits(ions, topAod ?? inlineAod);
}

// In-memory LRU caches for instant R / S/N / velocity window scrubbing with zero network roundtrips
const hostedCatalogCache = new Map<string, { catalog: HostedCatalog; cacheStatus: string }>();
const hostedCatalogInFlight = new Map<string, Promise<{ catalog: HostedCatalog; cacheStatus: string } | null>>();
const hostedBinCache = new Map<string, { decoded: DecodedTngs; cacheStatus: string }>();
const hostedBinInFlight = new Map<string, Promise<{ decoded: DecodedTngs; cacheStatus: string } | null>>();
const hostedCompsBundleCache = new Map<string, ParsedComponentsBundle | null>();
const hostedCompsBundleInFlight = new Map<string, Promise<ParsedComponentsBundle | null>>();
const hostedSightlineCompsCache = new Map<string, CachedSightlineComponents>();

export interface ClientCacheLimits {
  quotaMb: number;
  maxBytes: number;
  catalogMax: number;
  binMax: number;
  compsBundleMax: number;
  sightlineCompsMax: number;
}

export function computeClientCacheLimits(quotaMb: number): ClientCacheLimits {
  const safeMb = Number.isFinite(quotaMb) ? Math.max(256, Math.min(4096, Math.round(quotaMb))) : 1024;
  const scale = safeMb / 1024;
  return {
    quotaMb: safeMb,
    maxBytes: safeMb * 1024 * 1024,
    catalogMax: Math.max(4, Math.round(24 * scale)),
    binMax: Math.max(4, Math.round(32 * scale)),
    compsBundleMax: Math.max(2, Math.round(8 * scale)),
    sightlineCompsMax: Math.max(8, Math.round(64 * scale)),
  };
}

let activeClientCacheLimits: ClientCacheLimits = computeClientCacheLimits(1024);

/** Per-map byte accounting so variable-sized entries respect the MB quota ceiling. */
const cacheEntryBytes = new WeakMap<Map<unknown, unknown>, Map<unknown, number>>();

function getByteTable<K, V>(map: Map<K, V>): Map<unknown, number> {
  const raw = map as unknown as Map<unknown, unknown>;
  let tbl = cacheEntryBytes.get(raw);
  if (!tbl) {
    tbl = new Map<unknown, number>();
    cacheEntryBytes.set(raw, tbl);
  }
  return tbl;
}

function estimateCacheValueBytes(val: unknown): number {
  if (val === null || val === undefined) return 64;
  if (typeof val === 'string') return val.length * 2 + 32;
  if (typeof val === 'number' || typeof val === 'boolean') return 16;
  if (ArrayBuffer.isView(val)) return val.byteLength + 64;
  if (Array.isArray(val)) {
    let total = 64;
    const n = val.length;
    if (n > 0) {
      const sampleCount = Math.min(n, 8);
      let sampleBytes = 0;
      for (let i = 0; i < sampleCount; i++) sampleBytes += estimateCacheValueBytes(val[i]);
      total += Math.round((sampleBytes / sampleCount) * n);
    }
    return total;
  }
  if (typeof val === 'object') {
    let total = 64;
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      total += k.length * 2 + estimateCacheValueBytes(v);
    }
    return total;
  }
  return 64;
}

function getAllHostedCaches(): Array<Map<unknown, unknown>> {
  return [
    hostedCatalogCache as unknown as Map<unknown, unknown>,
    hostedBinCache as unknown as Map<unknown, unknown>,
    hostedCompsBundleCache as unknown as Map<unknown, unknown>,
    hostedSightlineCompsCache as unknown as Map<unknown, unknown>,
  ];
}

export function getClientCacheBytes(): number {
  let total = 0;
  for (const m of getAllHostedCaches()) {
    const tbl = cacheEntryBytes.get(m);
    if (!tbl) continue;
    for (const b of tbl.values()) total += b;
  }
  return total;
}

function trimLruMap<K, V>(map: Map<K, V>, maxSize: number): void {
  const tbl = getByteTable(map);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
    tbl.delete(oldest);
  }
}

function enforceByteBudget(maxBytes: number): void {
  let total = getClientCacheBytes();
  if (total <= maxBytes) return;
  const caches = getAllHostedCaches();
  let progressed = true;
  while (total > maxBytes && progressed) {
    progressed = false;
    // Evict oldest entry from whichever cache currently holds the most bytes
    let targetMap: Map<unknown, unknown> | null = null;
    let targetBytes = 0;
    for (const m of caches) {
      if (m.size === 0) continue;
      const tbl = cacheEntryBytes.get(m);
      let mBytes = 0;
      if (tbl) {
        for (const b of tbl.values()) mBytes += b;
      }
      if (mBytes >= targetBytes) {
        targetBytes = mBytes;
        targetMap = m;
      }
    }
    if (!targetMap) break;
    const oldest = targetMap.keys().next().value;
    if (oldest === undefined) break;
    const tbl = cacheEntryBytes.get(targetMap);
    const evicted = tbl?.get(oldest) ?? 0;
    targetMap.delete(oldest);
    tbl?.delete(oldest);
    total = Math.max(0, total - evicted);
    progressed = true;
  }
}

export function getClientCacheLimits(): ClientCacheLimits {
  return { ...activeClientCacheLimits };
}

export function applyClientCacheQuota(quotaMb: number): ClientCacheLimits {
  activeClientCacheLimits = computeClientCacheLimits(quotaMb);
  trimLruMap(hostedCatalogCache, activeClientCacheLimits.catalogMax);
  trimLruMap(hostedBinCache, activeClientCacheLimits.binMax);
  trimLruMap(hostedCompsBundleCache, activeClientCacheLimits.compsBundleMax);
  trimLruMap(hostedSightlineCompsCache, activeClientCacheLimits.sightlineCompsMax);
  enforceByteBudget(activeClientCacheLimits.maxBytes);
  return { ...activeClientCacheLimits };
}

export interface ServerCacheQuotaResult {
  quota_mb: number;
  evicted_files: number;
  freed_mb: number;
  remaining_mb: number;
}

/**
 * Push the active cache quota ceiling to cgs-server (`POST /api/cache/quota`) so cached
 * HDF5 cutouts, volume bricks, and SSD artifacts on disk are evicted to `<= quotaMb`.
 */
export async function syncServerCacheQuota(
  quotaMb: number,
  signal?: AbortSignal,
): Promise<ServerCacheQuotaResult | null> {
  const safeMb = computeClientCacheLimits(quotaMb).quotaMb;
  try {
    const res = await fetch(`${API_BASE}/api/cache/quota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quota_mb: safeMb }),
      signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as ServerCacheQuotaResult;
  } catch {
    return null;
  }
}

function lruSet<K, V>(map: Map<K, V>, key: K, val: V, maxSize: number): void {
  const tbl = getByteTable(map);
  map.delete(key);
  tbl.delete(key);
  map.set(key, val);
  tbl.set(key, estimateCacheValueBytes(val));
  trimLruMap(map, maxSize);
  enforceByteBudget(activeClientCacheLimits.maxBytes);
}

async function fetchHostedCatalogCached(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<{ catalog: HostedCatalog; cacheStatus: string } | null> {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }
  const hit = hostedCatalogCache.get(baseUrl);
  if (hit) {
    lruSet(hostedCatalogCache, baseUrl, hit, activeClientCacheLimits.catalogMax);
    return hit;
  }
  let task = hostedCatalogInFlight.get(baseUrl);
  if (!task) {
    const url = toServerAssetUrl(`${baseUrl}catalog.json`);
    task = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const raw = (await res.json()) as HostedCatalog;
        if (!raw || !Array.isArray(raw.entries) || raw.entries.length === 0) return null;
        const cacheStatus =
          res.headers.get('x-cgs-cache') ?? res.headers.get('x-cgs-portal-source') ?? 'SSD';
        const entry = { catalog: raw, cacheStatus };
        lruSet(hostedCatalogCache, baseUrl, entry, activeClientCacheLimits.catalogMax);
        return entry;
      } catch {
        return null;
      } finally {
        hostedCatalogInFlight.delete(baseUrl);
      }
    })();
    hostedCatalogInFlight.set(baseUrl, task);
  }

  if (!signal) return task;

  return new Promise<{ catalog: HostedCatalog; cacheStatus: string } | null>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    task.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function fetchHostedCatalog(
  object: CosmicObject,
  signal?: AbortSignal,
): Promise<HostedCatalog | null> {
  const baseUrl = resolveHostedBaseUrl(object);
  if (!baseUrl) return null;
  const res = await fetchHostedCatalogCached(baseUrl, signal);
  return res?.catalog ?? null;
}

async function fetchHostedBinCached(
  baseUrl: string,
  sid: string,
  registryKeys?: readonly string[],
  signal?: AbortSignal,
): Promise<{ decoded: DecodedTngs; cacheStatus: string } | null> {
  const key = `${baseUrl}|${sid}`;
  const hit = hostedBinCache.get(key);
  if (hit) {
    lruSet(hostedBinCache, key, hit, activeClientCacheLimits.binMax);
    return hit;
  }
  const existing = hostedBinInFlight.get(key);
  if (existing) return existing;

  const url = toServerAssetUrl(`${baseUrl}s/${encodeURIComponent(sid)}.bin`);
  const task = (async () => {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      const decoded = await decodeTngsBinary(buf, registryKeys);
      const cacheStatus =
        res.headers.get('x-cgs-cache') ?? res.headers.get('x-cgs-portal-source') ?? 'SSD';
      const val = { decoded, cacheStatus };
      lruSet(hostedBinCache, key, val, activeClientCacheLimits.binMax);
      return val;
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    } finally {
      hostedBinInFlight.delete(key);
    }
  })();

  hostedBinInFlight.set(key, task);
  return task;
}

async function fetchHostedComponentsBundleCached(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<ParsedComponentsBundle | null> {
  if (hostedCompsBundleCache.has(baseUrl)) {
    const val = hostedCompsBundleCache.get(baseUrl) ?? null;
    lruSet(hostedCompsBundleCache, baseUrl, val, activeClientCacheLimits.compsBundleMax);
    return val;
  }
  const existing = hostedCompsBundleInFlight.get(baseUrl);
  if (existing) return existing;

  const url = toServerAssetUrl(`${baseUrl}components.json`);
  const task = (async () => {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) {
        lruSet(hostedCompsBundleCache, baseUrl, null, activeClientCacheLimits.compsBundleMax);
        return null;
      }
      const raw = (await res.json()) as Record<string, unknown>;
      const compKeys =
        Array.isArray(raw.comp_keys) && raw.comp_keys.length > 0
          ? raw.comp_keys.map(String)
          : [...DEFAULT_COMP_KEYS];
      const bundle: ParsedComponentsBundle = {
        compKeys,
        paramsTag: typeof raw.params_tag === 'string' ? raw.params_tag : null,
        fitter: typeof raw.fitter === 'string' ? raw.fitter : null,
        atomic: parseAtomicMap(raw.params),
        entries:
          raw.entries && typeof raw.entries === 'object'
            ? (raw.entries as Record<string, Record<string, unknown>>)
            : {},
        aod:
          raw.aod && typeof raw.aod === 'object'
            ? (raw.aod as Record<string, Record<string, unknown>>)
            : {},
      };
      lruSet(hostedCompsBundleCache, baseUrl, bundle, activeClientCacheLimits.compsBundleMax);
      return bundle;
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    } finally {
      hostedCompsBundleInFlight.delete(baseUrl);
    }
  })();

  hostedCompsBundleInFlight.set(baseUrl, task);
  return task;
}

async function fetchHostedSightlineComponents(
  baseUrl: string,
  sid: string,
  signal?: AbortSignal,
): Promise<CachedSightlineComponents> {
  const key = `${baseUrl}|${sid}`;
  const hit = hostedSightlineCompsCache.get(key);
  if (hit) {
    lruSet(hostedSightlineCompsCache, key, hit, activeClientCacheLimits.sightlineCompsMax);
    return hit;
  }

  // If the full components.json is already in memory, resolve in O(1) without extra fetch
  if (hostedCompsBundleCache.has(baseUrl)) {
    const bundle = hostedCompsBundleCache.get(baseUrl);
    const ions = bundle
      ? normalizeComponentsForEntry(bundle.entries[sid], bundle.compKeys, bundle.aod[sid])
      : {};
    const val: CachedSightlineComponents = { ions, atomic: bundle?.atomic ?? {} };
    lruSet(hostedSightlineCompsCache, key, val, activeClientCacheLimits.sightlineCompsMax);
    return val;
  }

  // Per-sightline `c/<sid>.json` slices are hosted on the CGM portal; HF dataset packs
  // (ISM/ICM/IGM/multi-galaxy CGM) bundle all sightlines in `components.json` (cached once on SSD + RAM).
  const tryPerSightlineSliceFirst = baseUrl.startsWith('/portals/cgm/');

  if (tryPerSightlineSliceFirst) {
    try {
      const sliceUrl = toServerAssetUrl(`${baseUrl}c/${encodeURIComponent(sid)}.json`);
      const res = await fetch(sliceUrl, { signal });
      if (res.ok) {
        const raw = (await res.json()) as Record<string, unknown>;
        const compKeys =
          Array.isArray(raw.comp_keys) && raw.comp_keys.length > 0
            ? raw.comp_keys.map(String)
            : [...DEFAULT_COMP_KEYS];
        const entriesMap =
          raw.entries && typeof raw.entries === 'object'
            ? (raw.entries as Record<string, Record<string, unknown>>)
            : null;
        const aodMap =
          raw.aod && typeof raw.aod === 'object'
            ? (raw.aod as Record<string, Record<string, unknown>>)
            : null;
        const entryRaw =
          entriesMap?.[sid] ??
          (raw.components && typeof raw.components === 'object'
            ? (raw.components as Record<string, unknown>)
            : null);
        if (entryRaw) {
          const topAod = (aodMap?.[sid] as Record<string, unknown> | undefined) ?? aodMap;
          const ions = normalizeComponentsForEntry(entryRaw, compKeys, topAod);
          const val: CachedSightlineComponents = { ions, atomic: parseAtomicMap(raw.params) };
          lruSet(hostedSightlineCompsCache, key, val, activeClientCacheLimits.sightlineCompsMax);
          return val;
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  // Load full `components.json` bundle (SSD-cached and reused in O(1) across all sightlines)
  const bundle = await fetchHostedComponentsBundleCached(baseUrl, signal);
  const ions = bundle
    ? normalizeComponentsForEntry(bundle.entries[sid], bundle.compKeys, bundle.aod[sid])
    : {};
  const val: CachedSightlineComponents = { ions, atomic: bundle?.atomic ?? {} };
  lruSet(hostedSightlineCompsCache, key, val, activeClientCacheLimits.sightlineCompsMax);
  return val;
}

function orientationToIncDeg(orientation: string | undefined): number {
  const o = (orientation ?? '').toLowerCase();
  if (o.startsWith('face')) return 12;
  if (o.startsWith('edge')) return 86;
  return 58;
}

function selectHostedSightlineEntry(
  catalog: HostedCatalog,
  object: CosmicObject,
  ray: RayGeometry,
  requestedSid?: string | null,
  matchRayGeometry?: boolean,
): { entry: HostedSightlineEntry; index: number } | null {
  const entries = catalog.entries;
  if (!entries || entries.length === 0) return null;

  if (requestedSid) {
    const idx = entries.findIndex((e) => e.id === requestedSid);
    if (idx >= 0) return { entry: entries[idx], index: idx };
  }

  const bounds = getPhysicalRayBounds(object);
  const r200Kpc =
    (catalog.galaxy?.R200c_kpc && catalog.galaxy.R200c_kpc > 0 ? catalog.galaxy.R200c_kpc : null) ??
    (object.r200c && object.r200c > 0 ? object.r200c : null) ??
    bounds.halfBox * bounds.toKpc;

  if (matchRayGeometry) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const rho = Number.isFinite(e.b_kpc) ? e.b_kpc / Math.max(1e-6, r200Kpc) : 0.25;
      const db = Math.abs(rho - ray.impactB) / 0.05;
      const az = Number.isFinite(e.azimuth_deg) ? Number(e.azimuth_deg) : 0;
      const daz = Math.abs((((az - ray.azimuthDeg + 540) % 360) + 360) % 360 - 180) / 30;
      const inc =
        typeof e.inclination_deg === 'number' && Number.isFinite(e.inclination_deg)
          ? e.inclination_deg
          : orientationToIncDeg(e.orientation);
      const dinc = Math.abs(inc - ray.inclinationDeg) / 30;
      const dist = db + daz + dinc * 0.6;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return { entry: entries[bestIdx], index: bestIdx };
  }

  // Default opening sightline: prioritize starred / showcase / rich multi-ion sightlines with components
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const hasStar = e.star || e.showcase ? 1000 : 0;
    const showIons = (Number(e.n_showcase_ions) || 0) * 80;
    const hasComps = e.has_components ? 40 : 0;
    const rankBonus =
      typeof e.rank === 'number' && Number.isFinite(e.rank) ? Math.max(0, 50 - e.rank) : 0;
    const scoreBonus =
      typeof e.score === 'number' && Number.isFinite(e.score) ? Math.min(40, e.score * 4) : 0;
    const bPenalty = Number.isFinite(e.b_kpc)
      ? Math.abs(e.b_kpc / Math.max(1e-6, r200Kpc) - 0.25) * 15
      : 5;
    const total = hasStar + showIons + hasComps + rankBonus + scoreBonus - bPenalty;
    if (total > bestScore) {
      bestScore = total;
      bestIdx = i;
    }
  }
  return { entry: entries[bestIdx], index: bestIdx };
}

function sampleLineLinear(
  vOut: Float32Array,
  line: DecodedTngsLine,
  vSys: number,
): Float32Array<ArrayBuffer> {
  const m = vOut.length;
  const out = new Float32Array(m);
  const { n, u0, du, flux } = line;
  if (n === 0) {
    out.fill(1);
    return out;
  }
  const v0 = u0 + vSys;
  const vLast = u0 + (n - 1) * du + vSys;
  for (let k = 0; k < m; k++) {
    const x = vOut[k];
    if (x < v0 || x > vLast) {
      out[k] = 1;
      continue;
    }
    const fIdx = (x - v0) / du;
    const j = Math.max(0, Math.min(n - 2, Math.floor(fIdx)));
    const t = Math.max(0, Math.min(1, fIdx - j));
    out[k] = n === 1 ? flux[0] : flux[j] + (flux[j + 1] - flux[j]) * t;
  }
  return out;
}

function sampleLineWithLsf(
  vOut: Float32Array,
  g: Float64Array,
  u0: number,
  du: number,
  vSys: number,
  R: number,
  box: number,
): Float32Array<ArrayBuffer> {
  const n = g.length;
  const m = vOut.length;
  const out = new Float32Array(m);
  if (n === 0) {
    out.fill(1);
    return out;
  }
  const v0 = u0 + vSys;
  const vLast = u0 + (n - 1) * du + vSys;
  if (!(R > 0) || !Number.isFinite(R)) {
    for (let k = 0; k < m; k++) {
      const x = vOut[k];
      if (x < v0 || x > vLast) {
        out[k] = 1;
        continue;
      }
      const fIdx = (x - v0) / du;
      const j = Math.max(0, Math.min(n - 2, Math.floor(fIdx)));
      const t = Math.max(0, Math.min(1, fIdx - j));
      out[k] = n === 1 ? g[0] : g[j] + (g[j + 1] - g[j]) * t;
    }
    return out;
  }

  const sig = (C_KMS / R) * FWHM_TO_SIGMA;
  const s = Math.sqrt(Math.max(sig * sig - (box * box) / 12, (LSF_FLOOR * du) ** 2));
  const h = Math.max(1, Math.min(600, Math.ceil((LSF_HALF * s) / du)));
  const inv2s2 = 0.5 / (s * s);

  for (let k = 0; k < m; k++) {
    const x = vOut[k];
    if (x < v0 || x > vLast) {
      out[k] = 1;
      continue;
    }
    const jc = Math.floor((x - v0) / du + 0.5);
    let acc = 0;
    let wSum = 0;
    for (let j = jc - h; j <= jc + h; j++) {
      const dv = x - (v0 + j * du);
      const w = Math.exp(-dv * dv * inv2s2);
      const idx = j < 0 ? 0 : j > n - 1 ? n - 1 : j;
      acc += w * g[idx];
      wSum += w;
    }
    out[k] = wSum > 0 ? acc / wSum : 1;
  }
  return out;
}

function buildVoigtFineFlux(
  atom: AtomicLineData,
  comps: Pick<HostedComponentDetail, 'v' | 'logN' | 'b'>[],
  vMin: number,
  vMax: number,
  du: number,
): { u0: number; du: number; flux: Float64Array } {
  const n = Math.max(2, Math.min(8001, Math.ceil((vMax - vMin) / du) + 1));
  const actualDu = (vMax - vMin) / (n - 1);
  const tau = new Float64Array(n);
  const lamCm = atom.lam0_A * 1e-8;
  const kTau = (SIGMA0 * atom.f * lamCm) / (SQPI * 1e5);
  const a0 = ((atom.gamma_s || 0) * lamCm) / (4 * Math.PI * 1e5);

  for (const c of comps) {
    if (!(c.b > 0) || !Number.isFinite(c.logN) || !Number.isFinite(c.v)) continue;
    const A = kTau * Math.pow(10, c.logN);
    const a = a0 / c.b;
    const ib = 1 / c.b;
    const C = A * a * ISQPI * ib;
    for (let i = 0; i < n; i++) {
      const v = vMin + i * actualDu;
      const x = (v - c.v) * ib;
      if (Math.abs(x) > 15 && a < 0.05 && C < 1e-8 * x * x) continue;
      tau[i] += A * voigtH(x, a) * ib;
    }
  }

  const flux = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    flux[i] = Math.exp(-Math.min(80, tau[i]));
  }
  return { u0: vMin, du: actualDu, flux };
}

const ION_META_BY_KEY = new Map(IONS_16.map((ion) => [ion.ion, ion]));

export function buildHostedIonSpectra(
  entry: HostedSightlineEntry,
  decoded: DecodedTngs,
  compsData: CachedSightlineComponents,
  controls: SpectraControls,
  catalogIons?: string[],
  bypassLsf = false,
): { spectra: IonSpectrum[]; componentsByIonId: Record<string, HostedComponentDetail[]>; totalComponents: number } {
  const vSys = decoded.vSys !== null && Number.isFinite(decoded.vSys) ? decoded.vSys : (Number(entry.v_sys) || 0);
  const vWin = controls.velWindow;
  const nPix = 301;
  const velocity = new Float32Array(nPix);
  const dv = (2 * vWin) / (nPix - 1);
  for (let i = 0; i < nPix; i++) {
    velocity[i] = -vWin + i * dv;
  }

  const orderedKeys = (catalogIons && catalogIons.length > 0 ? catalogIons : [...TNGS_REGISTRY_KEYS]).filter(
    (k) => Boolean(decoded.lines[k]),
  );
  for (const k of Object.keys(decoded.lines)) {
    if (!orderedKeys.includes(k)) orderedKeys.push(k);
  }

  const spectra: IonSpectrum[] = [];
  const componentsByIonId: Record<string, HostedComponentDetail[]> = {};
  let totalComponents = 0;

  for (const ionKey of orderedKeys) {
    const line = decoded.lines[ionKey];
    if (!line) continue;
    const meta = ION_META_BY_KEY.get(ionKey);
    const ionId = meta?.id ?? `${ionKey}_${Math.round(line.rest)}`;
    const band = meta?.band ?? (line.rest < 100 ? 'X-ray' : line.rest < 912 ? 'EUV' : 'UV');
    const wavelengthA = Number.isFinite(line.rest) && line.rest > 0 ? line.rest : (meta?.wavelengthA ?? 1215.67);
    const label = meta?.label ?? `${ionKey} ${wavelengthA >= 100 ? Math.round(wavelengthA) : wavelengthA.toFixed(1)}`;
    const R = bypassLsf
      ? 0
      : band === 'UV'
        ? controls.rUV
        : band === 'EUV'
          ? controls.rEUV
          : controls.rXray;

    const intrinsic = sampleLineLinear(velocity, line, vSys);
    const lsfFlux = bypassLsf
      ? new Float32Array(intrinsic)
      : sampleLineWithLsf(velocity, line.flux, line.u0, line.du, vSys, R, line.du);

    const detailComps = compsData.ions[ionKey] ?? [];
    componentsByIonId[ionId] = detailComps;
    totalComponents += detailComps.length;

    let voigtFit: Float32Array<ArrayBuffer> = lsfFlux;
    if (detailComps.length > 0) {
      const atom: AtomicLineData = compsData.atomic[ionKey] ?? {
        lam0_A: wavelengthA,
        f: meta?.fOsc ?? 0.2,
        gamma_s: meta?.gamma ?? 1e8,
      };
      const padV = R > 0 ? Math.max(80, (C_KMS / Math.max(300, R)) * 3) : 80;
      const fineDu = Math.max(0.5, Math.min(2.0, (2 * (vWin + padV)) / 2400));
      const fineModel = buildVoigtFineFlux(atom, detailComps, -vWin - padV, vWin + padV, fineDu);
      voigtFit = sampleLineWithLsf(velocity, fineModel.flux, fineModel.u0, fineModel.du, 0, R, 0);
    }

    // Deterministic Gaussian photon noise on the LSF-convolved spectrum; controls.snr is per resolution element
    const noisy = new Float32Array(nPix);
    const sigmaNoise = 1 / snrPerPixel(Math.max(2, controls.snr), dv, R);
    const rng = mulberry32(hashSeed(`${entry.id}|${ionKey}|${R}|${controls.snr}`));
    let ewKmS = 0;
    for (let i = 0; i < nPix; i++) {
      const u1 = Math.max(1e-7, rng());
      const u2 = rng();
      const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      noisy[i] = Math.max(-0.15, Math.min(1.35, lsfFlux[i] + g * sigmaNoise));
      const fClamped = Math.max(0, Math.min(1, intrinsic[i]));
      ewKmS += (1 - fClamped) * dv;
    }

    const ewMilliA = Math.max(0, (ewKmS / C_KMS) * wavelengthA * 1000);
    const rawLogN = entry.logN?.[ionKey] ?? entry.logN_aod?.[ionKey];
    let logNTotal = typeof rawLogN === 'number' && Number.isFinite(rawLogN) && rawLogN > 0 ? rawLogN : 0;
    if (logNTotal === 0 && detailComps.length > 0) {
      let sumN = 0;
      for (const c of detailComps) {
        const effLogN = c.isLowerLimit && c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN;
        if (Number.isFinite(effLogN) && effLogN > 0) sumN += Math.pow(10, effLogN);
      }
      if (sumN > 0) logNTotal = Math.log10(sumN);
    }

    const components: VoigtComponent[] = detailComps.map((c) => ({
      vCenter: c.v,
      logN: c.isLowerLimit && c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN,
      bDoppler: c.b,
    }));

    spectra.push({
      ionId,
      label,
      band,
      wavelengthA,
      velocity,
      intrinsic,
      noisy,
      voigtFit,
      logNTotal,
      ewMilliA,
      components,
    });
  }

  return { spectra, componentsByIonId, totalComponents };
}

async function fetchRealHostedSightlineSpectrum(params: {
  object: CosmicObject;
  ray: RayGeometry;
  controls: SpectraControls;
  sightlineId?: string | null;
  matchRayGeometry?: boolean;
  bypassLsf?: boolean;
  signal?: AbortSignal;
}): Promise<CastSightlineResult | null> {
  const { object, ray, controls, sightlineId, matchRayGeometry, bypassLsf = false, signal } = params;
  const baseUrl = resolveHostedBaseUrl(object);
  if (!baseUrl) return null;

  const t0 = performance.now();
  const catRes = await fetchHostedCatalogCached(baseUrl, signal);
  if (!catRes || signal?.aborted) return null;

  const picked = selectHostedSightlineEntry(
    catRes.catalog,
    object,
    ray,
    sightlineId,
    matchRayGeometry,
  );
  if (!picked) return null;

  const { entry, index } = picked;
  const [binRes, compsData] = await Promise.all([
    fetchHostedBinCached(baseUrl, entry.id, catRes.catalog.ions, signal),
    fetchHostedSightlineComponents(baseUrl, entry.id, signal),
  ]);
  if (!binRes || signal?.aborted) return null;

  const built = buildHostedIonSpectra(
    entry,
    binRes.decoded,
    compsData,
    controls,
    catRes.catalog.ions,
    bypassLsf,
  );
  if (built.spectra.length === 0) return null;

  const vSys =
    binRes.decoded.vSys !== null && Number.isFinite(binRes.decoded.vSys)
      ? binRes.decoded.vSys
      : (Number(entry.v_sys) || 0);
  const incDeg =
    typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
      ? entry.inclination_deg
      : orientationToIncDeg(entry.orientation);
  const provenance = 'THOR / CLOUDY c17.03 (HF SSD)';

  return {
    spectra: built.spectra,
    latencyMs: Math.max(0.4, performance.now() - t0),
    source: 'hf-cloud',
    provenance,
    losProfile: null,
    hosted: {
      sid: entry.id,
      bKpc: Number.isFinite(entry.b_kpc) ? entry.b_kpc : 0,
      azimuthDeg: Number.isFinite(entry.azimuth_deg) ? Number(entry.azimuth_deg) : 0,
      inclinationDeg: incDeg,
      orientation: entry.orientation || 'random',
      vSys,
      totalComponents: built.totalComponents,
      catalogSize: catRes.catalog.entries.length,
      sightlineIndex: index,
      entryIds: catRes.catalog.entries.map((e) => e.id),
      entries: catRes.catalog.entries,
      provenanceLabel: provenance,
      cacheStatus: binRes.cacheStatus,
      componentsByIonId: built.componentsByIonId,
    },
  };
}

export function mapRustSpectraPayload(rawSpectra: Array<Record<string, unknown>>): IonSpectrum[] {
  return rawSpectra.map((s, idx) => {
    const meta = IONS_16.find((m) => m.ion === s.name);
    const fitObj = s.voigt_fit as
      | { model_flux?: number[]; components?: Array<Record<string, number>> }
      | null
      | undefined;
    const fluxLsf = (s.flux_lsf as number[]) ?? (s.voigt_fit as number[]) ?? [];
    return {
      ionId: String(meta?.id ?? s.name ?? s.ion_id ?? s.ionId ?? `ion-${idx}`),
      label: String(s.label ?? meta?.label ?? `Ion ${idx}`),
      band: (s.band ?? meta?.band ?? 'UV') as IonSpectrum['band'],
      wavelengthA: Number(
        s.lambda_a ?? s.wavelength_a ?? s.wavelengthA ?? meta?.wavelengthA ?? 1215.67,
      ),
      velocity: new Float32Array(((s.velocity_kms ?? s.velocity) as number[]) ?? []),
      intrinsic: new Float32Array(((s.flux_true ?? s.intrinsic) as number[]) ?? []),
      noisy: new Float32Array(((s.flux_observed ?? s.noisy) as number[]) ?? []),
      voigtFit: new Float32Array(fitObj?.model_flux ?? fluxLsf),
      logNTotal: Number(s.log10_n_cm2 ?? s.log_n_total ?? s.logNTotal ?? 0),
      ewMilliA: Number(
        s.ew_angstrom != null ? Number(s.ew_angstrom) * 1000 : (s.ew_ma ?? s.ewMilliA ?? 0),
      ),
      components: (fitObj?.components ?? []).map((c) => ({
        vCenter: Number(c.v_center_kms ?? 0),
        logN: Number(c.log10_n_cm2 ?? 0),
        bDoppler: Number(c.b_kms ?? 15),
      })),
    };
  });
}

export interface CastLocalSurveyParams {
  n_rays?: number;
  b_min_kpc?: number;
  b_max_kpc?: number;
  seed?: number;
  model?: 'c17-fg11' | 'c23-fg20';
  signal?: AbortSignal;
}

export interface CastLocalSurveyResponse {
  entries: HostedSightlineEntry[];
  n_rays: number;
  elapsed_ms: number;
  b_min_kpc: number;
  b_max_kpc: number;
  model: string;
  model_label?: string;
  seed?: number;
  ions?: string[];
  disk_frame?: [[number, number, number], [number, number, number], [number, number, number]];
  center_kpc?: [number, number, number];
  galaxy?: HostedCatalog['galaxy'];
}

/**
 * Cast a Rayon-parallel stratified exact SALSA Voronoi sightline survey across the
 * currently loaded local simulation snapshot via POST /api/simulation/cast-survey.
 */
export async function castLocalSimulationSurvey(
  params: CastLocalSurveyParams = {},
): Promise<CastLocalSurveyResponse> {
  const { signal, ...bodyFields } = params;
  const res = await fetch(`${API_BASE}/api/simulation/cast-survey`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyFields),
    signal,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) detail = errJson.error;
    } catch {
      // ignore parse failure
    }
    throw new Error(detail);
  }
  return (await res.json()) as CastLocalSurveyResponse;
}

/**
 * Fetch real hosted sightline spectra (`catalog.json` + `s/<sid>.bin` + `components.json`)
 * through `cgs-server`'s local SSD cache for all 901 hosted objects, or cast a live sightline
 * ray via Rust `cgs-server` (`POST /api/ray/cast` for Local HDF5, `POST /api/spectrum` for
 * custom rays / offline hosted fallback), with graceful client synthesis if server is offline.
 */
export async function castSightlineRay(params: {
  engineMode: EngineMode;
  object: CosmicObject;
  ray: RayGeometry;
  controls: SpectraControls;
  sightlineId?: string | null;
  customRay?: boolean;
  matchRayGeometry?: boolean;
  rayEndpoints?: { p0: [number, number, number]; p1: [number, number, number] } | null;
  model?: 'c17-fg11' | 'c23-fg20';
  bypassLsf?: boolean;
  signal?: AbortSignal;
}): Promise<CastSightlineResult> {
  const {
    engineMode,
    object,
    ray,
    controls,
    sightlineId,
    customRay,
    matchRayGeometry,
    rayEndpoints,
    model,
    bypassLsf = false,
    signal,
  } = params;
  const t0 = performance.now();
  const isLocalSnapshot =
    engineMode === 'rust-local' || Boolean(object.hdf5Path) || object.id.startsWith('native-');
  let lastError: string | undefined;

  // 1. Real hosted catalog + TNGS binary + components.json through cgs-server SSD cache
  if (!isLocalSnapshot && !customRay) {
    try {
      const hostedRes = await fetchRealHostedSightlineSpectrum({
        object,
        ray,
        controls,
        sightlineId,
        matchRayGeometry,
        bypassLsf,
        signal,
      });
      if (hostedRes) {
        return hostedRes;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  // 2. Live Rust SALSA + CLOUDY raycast (Local HDF5 via /api/ray/cast, or custom ray / fallback via /api/spectrum)
  const endpoint = isLocalSnapshot ? `${API_BASE}/api/ray/cast` : `${API_BASE}/api/spectrum`;

  const phi = (ray.azimuthDeg * Math.PI) / 180;
  const theta = (ray.inclinationDeg * Math.PI) / 180;
  const dx = Math.sin(theta) * Math.cos(phi);
  const dy = Math.cos(theta);
  const dz = Math.sin(theta) * Math.sin(phi);
  // Orthogonal impact vector
  const rx = Math.abs(dy) > 0.9 ? 1 : 0;
  const ry = Math.abs(dy) > 0.9 ? 0 : 1;
  const rz = 0;
  let px = dy * rz - dz * ry;
  let py = dz * rx - dx * rz;
  let pz = dx * ry - dy * rx;
  const plen = Math.hypot(px, py, pz) || 1;
  px /= plen;
  py /= plen;
  pz /= plen;

  const bounds = getPhysicalRayBounds(object);
  const halfBoxKpc = bounds.halfBox * bounds.toKpc;
  const bKpc = Math.max(0, Math.min(0.95, ray.impactB)) * halfBoxKpc;
  const halfLenKpc = halfBoxKpc * 1.1;
  let originKpc: [number, number, number] = [
    px * bKpc - dx * halfLenKpc,
    py * bKpc - dy * halfLenKpc,
    pz * bKpc - dz * halfLenKpc,
  ];
  let rayDir: [number, number, number] = [dx, dy, dz];
  let rayLengthKpc = halfLenKpc * 2;
  if (
    rayEndpoints &&
    Array.isArray(rayEndpoints.p0) &&
    Array.isArray(rayEndpoints.p1) &&
    rayEndpoints.p0.length === 3 &&
    rayEndpoints.p1.length === 3
  ) {
    const vx = rayEndpoints.p1[0] - rayEndpoints.p0[0];
    const vy = rayEndpoints.p1[1] - rayEndpoints.p0[1];
    const vz = rayEndpoints.p1[2] - rayEndpoints.p0[2];
    const vlen = Math.hypot(vx, vy, vz);
    if (Number.isFinite(vlen) && vlen > 1e-6) {
      originKpc = [rayEndpoints.p0[0], rayEndpoints.p0[1], rayEndpoints.p0[2]];
      rayDir = [vx / vlen, vy / vlen, vz / vlen];
      rayLengthKpc = vlen;
    }
  }
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ray: {
          origin_kpc: originKpc,
          direction: rayDir,
          length_kpc: rayLengthKpc,
          num_samples: 256,
        },
        ...(model ? { model } : {}),
        synthesis: {
          v_min_kms: -controls.velWindow,
          v_max_kms: controls.velWindow,
          num_pixels: 241,
          b_turb_kms: 5.0,
          resolving_power: bypassLsf ? 0 : controls.rUV,
          resolving_power_euv: bypassLsf ? 0 : controls.rEUV,
          resolving_power_xray: bypassLsf ? 0 : controls.rXray,
          ...(!bypassLsf && controls.uvLsf && (controls.bandFilter === 'ALL' || controls.bandFilter === 'UV')
            ? { lsf: controls.uvLsf }
            : {}),
          snr: controls.snr,
          noise_seed: 42,
          run_voigt_fit: false,
        },
        include_samples: false,
        include_absorbers: true,
        ...(!isLocalSnapshot
          ? {
              object_id: object.id,
              scale: object.scale,
              suite: object.suite,
              box_size: halfBoxKpc * 2,
            }
          : {}),
      }),
      signal,
    });

    if (res.ok) {
      const json = await res.json();
      if (Array.isArray(json.spectra) && json.spectra.length > 0) {
        const spectra = mapRustSpectraPayload(json.spectra as Array<Record<string, unknown>>);
        const latencyMs = Number(json.total_ms ?? json.latency_ms ?? (performance.now() - t0));
        const rawLos = Array.isArray(json.los_profile) ? (json.los_profile as Array<Record<string, unknown>>) : null;
        const parsedLos: LosProfileSample[] = [];
        if (rawLos) {
          for (const item of rawLos) {
            if (!item || typeof item !== 'object') continue;
            const s_kpc = Number(item.s_kpc);
            const log_nh = Number(item.log_nh);
            const log_t = Number(item.log_t);
            const log_z = Number(item.log_z);
            const v_los_kms = Number(item.v_los_kms);
            if (
              Number.isFinite(s_kpc) &&
              Number.isFinite(log_nh) &&
              Number.isFinite(log_t) &&
              Number.isFinite(log_z) &&
              Number.isFinite(v_los_kms)
            ) {
              const dm_cum = Number(item.dm_cum);
              const rm_cum = Number(item.rm_cum);
              const y_cum = Number(item.y_cum);
              parsedLos.push({
                s_kpc,
                log_nh,
                log_t,
                log_z,
                v_los_kms,
                ...(Number.isFinite(dm_cum) ? { dm_cum } : {}),
                ...(Number.isFinite(rm_cum) ? { rm_cum } : {}),
                ...(Number.isFinite(y_cum) ? { y_cum } : {}),
              });
            }
          }
        }
        const parsedCapsule =
          json.provenance && typeof json.provenance === 'object'
            ? (json.provenance as SightlineProvenanceCapsule)
            : null;
        const parsedAnomalies = Array.isArray(json.anomalies)
          ? (json.anomalies as SightlineAnomalyFlag[])
          : [];
        const rawMm =
          json.multi_messenger && typeof json.multi_messenger === 'object'
            ? (json.multi_messenger as Record<string, unknown>)
            : null;
        const parsedMultiMessenger: MultiMessengerIntegrals | null =
          rawMm &&
          Number.isFinite(Number(rawMm.dm_pc_cm3)) &&
          Number.isFinite(Number(rawMm.compton_y)) &&
          Number.isFinite(Number(rawMm.ksz_dt_uk))
            ? {
                dm_pc_cm3: Number(rawMm.dm_pc_cm3),
                rm_rad_m2: Number.isFinite(Number(rawMm.rm_rad_m2)) ? Number(rawMm.rm_rad_m2) : 0,
                compton_y: Number(rawMm.compton_y),
                ksz_b: Number.isFinite(Number(rawMm.ksz_b)) ? Number(rawMm.ksz_b) : 0,
                ksz_dt_uk: Number(rawMm.ksz_dt_uk),
                has_bfield: Boolean(rawMm.has_bfield),
                path_length_kpc: Number.isFinite(Number(rawMm.path_length_kpc))
                  ? Number(rawMm.path_length_kpc)
                  : 0,
              }
            : null;
        return {
          spectra,
          latencyMs,
          source: 'rust-local',
          provenance: 'Live Rust SALSA + CLOUDY',
          losProfile: parsedLos.length > 0 ? parsedLos : null,
          provenanceCapsule: parsedCapsule,
          anomalies: parsedAnomalies,
          multiMessenger: parsedMultiMessenger,
          ...(typeof json.noise_seed === 'string' ? { noiseSeed: json.noise_seed } : {}),
          absorbers: parseSpiceAbsorbers(json.absorbers),
        };
      }
      lastError = 'Server returned no spectra';
    } else {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      lastError = `HTTP ${res.status}: ${body.error ?? res.statusText}`;
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    lastError = err instanceof Error ? err.message : String(err);
  }

  const spectra = synthesize16IonSpectra(object, ray, controls, bypassLsf);
  return {
    spectra,
    latencyMs: performance.now() - t0,
    source: 'synthetic',
    provenance: OFFLINE_PREVIEW_PROVENANCE,
    error: lastError,
  };
}

/** Label for client-side procedural spectra: no backend was reached, so this is not simulation data. */
export const OFFLINE_PREVIEW_PROVENANCE = 'Offline procedural preview (not simulation data)';

/**
 * Offline procedural preview used only when no backend answers: toy cloud columns, exact Voigt
 * profiles, Gaussian LSF applied to the flux, and Gaussian noise of sigma = 1/(S/N).
 */
export function synthesize16IonSpectra(
  object: CosmicObject,
  ray: RayGeometry,
  controls: SpectraControls,
  bypassLsf = false,
): IonSpectrum[] {
  const nPix = 240;
  const vMax = controls.velWindow;
  const velocity = new Float32Array(nPix);
  const dv = (2 * vMax) / (nPix - 1);
  for (let i = 0; i < nPix; i++) {
    velocity[i] = -vMax + i * dv;
  }

  // Deterministic cloud kinematics along the sightline parameterized smoothly by (b, phi, theta)
  const objSeed = hashSeed(object.id);
  const phiRad = (ray.azimuthDeg * Math.PI) / 180;
  const thetaRad = (ray.inclinationDeg * Math.PI) / 180;
  const b = ray.impactB;

  // Scale-characteristic virial velocity & temperature
  const scaleVvir =
    object.scale === 'ISM' ? 45 :
    object.scale === 'CGM' ? 175 :
    object.scale === 'ICM' ? 680 : 260;

  const scaleLogT =
    object.scale === 'ISM' ? 4.4 :
    object.scale === 'CGM' ? 5.65 :
    object.scale === 'ICM' ? 7.35 : 5.9;

  // Generate 3 coherent kinematic cloud complexes along this sightline
  const clouds = [0, 1, 2].map((k) => {
    const phase = (objSeed % 997) * 0.013 + k * 2.17;
    const vBase =
      Math.sin(phiRad * (1 + k * 0.5) + phase) *
      Math.sin(thetaRad + k * 0.7) *
      scaleVvir *
      (0.35 + 0.55 * (1 - b * 0.65));
    const logTCloud = scaleLogT + (k - 1) * 0.85 + 0.25 * Math.cos(phiRad * 2 + k);
    const weight = Math.exp(-b * (1.15 + k * 0.55)) * (0.75 + 0.25 * Math.cos(thetaRad * 2 + phase));
    return { vCenter: vBase, logT: logTCloud, weight };
  });

  const cKmS = 299792.458;

  return IONS_16.map((ion, ionIdx) => {
    const R = bypassLsf
      ? 0
      : ion.band === 'UV'
        ? controls.rUV
        : ion.band === 'EUV'
          ? controls.rEUV
          : controls.rXray;

    const rng = mulberry32(objSeed ^ (ionIdx * 2654435761) ^ Math.round(ray.impactB * 1000) ^ Math.round(ray.azimuthDeg * 10));

    const components: VoigtComponent[] = [];
    let totalN = 0;

    for (let k = 0; k < clouds.length; k++) {
      const cl = clouds[k];
      const tempMatch = Math.exp(-Math.pow((cl.logT - ion.logTpeak) / 0.85, 2));
      const baseLogN =
        ion.ion === 'HI' ? 14.9 :
        ion.band === 'X-ray' ? 15.6 :
        ion.band === 'EUV' ? 13.9 : 13.7;
      const logN = baseLogN + Math.log10(Math.max(0.015, cl.weight * (0.18 + 1.15 * tempMatch)));
      const bThermal = Math.sqrt(Math.pow(10, Math.min(7.2, ion.logTpeak)) / 1e4) * (ion.ion === 'HI' ? 12.9 : 4.2);
      const bTurb = scaleVvir * 0.12 * (0.7 + 0.5 * (k / 2));
      const bDoppler = Math.max(8, Math.min(240, Math.hypot(bThermal, bTurb)));

      if (logN > 11.4) {
        components.push({
          vCenter: cl.vCenter + (k - 1) * 14 * Math.sin(phiRad + ionIdx),
          logN,
          bDoppler,
        });
        totalN += Math.pow(10, logN);
      }
    }

    // Exact Voigt tau on a fine grid, then the instrument LSF is applied to the flux (not to tau).
    const pad =
      (R > 0 ? 5 * (cKmS / Math.max(300, R)) : 0) +
      3 * Math.max(0, ...components.map((c) => c.bDoppler));
    const fine = buildVoigtFineFlux(
      { lam0_A: ion.wavelengthA, f: ion.fOsc, gamma_s: ion.gamma },
      components.map((c) => ({ v: c.vCenter, logN: c.logN, b: c.bDoppler })),
      -vMax - pad,
      vMax + pad,
      0.5,
    );
    const intrinsic = sampleLineWithLsf(velocity, fine.flux, fine.u0, fine.du, 0, 0, 0);
    const voigtFit =
      R > 0
        ? sampleLineWithLsf(velocity, fine.flux, fine.u0, fine.du, 0, Math.max(300, R), 0)
        : new Float32Array(intrinsic);
    let ewKmS = 0;
    for (let i = 0; i < fine.flux.length; i++) ewKmS += (1 - fine.flux[i]) * fine.du;

    // Gaussian noise; controls.snr is per resolution element
    const noisy = new Float32Array(nPix);
    const sigmaNoise = 1 / snrPerPixel(Math.max(2, controls.snr), dv, R > 0 ? Math.max(300, R) : 0);
    for (let i = 0; i < nPix; i++) {
      // Box-Muller
      const u1 = Math.max(1e-6, rng());
      const u2 = rng();
      const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      noisy[i] = Math.max(-0.15, Math.min(1.35, voigtFit[i] + g * sigmaNoise));
    }

    const ewMilliA = Math.max(0, (ewKmS / cKmS) * ion.wavelengthA * 1000);
    const logNTotal = totalN > 0 ? Math.log10(totalN) : 0;

    return {
      ionId: ion.id,
      label: ion.label,
      band: ion.band,
      wavelengthA: ion.wavelengthA,
      velocity,
      intrinsic,
      noisy,
      voigtFit,
      logNTotal,
      ewMilliA,
      components,
    };
  });
}

export interface VelocityXcorrResult {
  dv_peak_kms: number;
  r_max: number;
  fwhm_kms: number;
  lags_kms: number[];
  xi: number[];
  aligned: boolean;
}

/**
 * Pure TypeScript fallback mirror of `cgs_core::kinematics::compute_velocity_xcorr`
 * used only when `POST /api/kinematics/xcorr` is unavailable (static/offline mode).
 */
export function computeVelocityXcorrLocal(
  velKms: ArrayLike<number>,
  fluxA: ArrayLike<number>,
  fluxB: ArrayLike<number>,
  maxLagKms = 250,
): VelocityXcorrResult {
  const n = Math.min(velKms.length, fluxA.length, fluxB.length);
  if (n < 3) {
    return { dv_peak_kms: 0, r_max: 0, fwhm_kms: 0, lags_kms: [], xi: [], aligned: false };
  }
  const v0 = Number(velKms[0]);
  const v1 = Number(velKms[n - 1]);
  const ascending = v1 >= v0;
  const span = Math.abs(v1 - v0);
  if (!Number.isFinite(span) || span <= 1e-9) {
    return { dv_peak_kms: 0, r_max: 0, fwhm_kms: 0, lags_kms: [], xi: [], aligned: false };
  }
  const dv = span / (n - 1);
  const da = new Float64Array(n);
  const db = new Float64Array(n);
  let meanAAll = 0;
  let meanBAll = 0;
  for (let i = 0; i < n; i++) {
    const idx = ascending ? i : n - 1 - i;
    const fa = Number.isFinite(fluxA[idx]) ? Number(fluxA[idx]) : 1;
    const fb = Number.isFinite(fluxB[idx]) ? Number(fluxB[idx]) : 1;
    da[i] = Math.max(0, 1 - fa);
    db[i] = Math.max(0, 1 - fb);
    meanAAll += da[i];
    meanBAll += db[i];
  }
  meanAAll /= n;
  meanBAll /= n;
  let varAAll = 0;
  let varBAll = 0;
  for (let i = 0; i < n; i++) {
    varAAll += (da[i] - meanAAll) ** 2;
    varBAll += (db[i] - meanBAll) ** 2;
  }

  const effMaxLag = Number.isFinite(maxLagKms) && maxLagKms > 0 ? Math.min(maxLagKms, 0.85 * span) : Math.min(250, 0.5 * span);
  const maxLagPix = Math.max(0, Math.min(n - 3, Math.floor(effMaxLag / dv)));
  const lags: number[] = [];
  const xi: number[] = [];

  if (varAAll <= 1e-12 || varBAll <= 1e-12) {
    for (let k = -maxLagPix; k <= maxLagPix; k++) {
      lags.push(k * dv);
      xi.push(0);
    }
    return { dv_peak_kms: 0, r_max: 0, fwhm_kms: 0, lags_kms: lags, xi, aligned: false };
  }

  for (let k = -maxLagPix; k <= maxLagPix; k++) {
    lags.push(k * dv);
    const startA = k >= 0 ? 0 : -k;
    const startB = k >= 0 ? k : 0;
    const len = n - Math.abs(k);
    if (len < 3) {
      xi.push(0);
      continue;
    }
    let sumA = 0;
    let sumB = 0;
    for (let j = 0; j < len; j++) {
      sumA += da[startA + j];
      sumB += db[startB + j];
    }
    const mA = sumA / len;
    const mB = sumB / len;
    let num = 0;
    let denA = 0;
    let denB = 0;
    for (let j = 0; j < len; j++) {
      const xa = da[startA + j] - mA;
      const xb = db[startB + j] - mB;
      num += xa * xb;
      denA += xa * xa;
      denB += xb * xb;
    }
    xi.push(denA > 1e-12 && denB > 1e-12 ? Math.max(-1, Math.min(1, num / Math.sqrt(denA * denB))) : 0);
  }

  let bestIdx = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < xi.length; i++) {
    if (xi[i] > bestVal + 1e-12 || (Math.abs(xi[i] - bestVal) <= 1e-12 && Math.abs(lags[i]) < Math.abs(lags[bestIdx]))) {
      bestVal = xi[i];
      bestIdx = i;
    }
  }

  let dvPeak = lags[bestIdx];
  let rMax = Math.max(-1, Math.min(1, xi[bestIdx]));
  if (bestIdx > 0 && bestIdx + 1 < xi.length) {
    const ym = xi[bestIdx - 1];
    const y0 = xi[bestIdx];
    const yp = xi[bestIdx + 1];
    const denom = ym - 2 * y0 + yp;
    if (denom < -1e-12) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (ym - yp)) / denom));
      dvPeak = lags[bestIdx] + delta * dv;
      rMax = Math.max(-1, Math.min(1, y0 - 0.25 * (ym - yp) * delta));
    }
  }

  let fwhm = 0;
  if (rMax > 1e-9 && xi.length >= 3) {
    const half = 0.5 * rMax;
    let vLeft = lags[0];
    for (let i = bestIdx; i > 0; i--) {
      if (xi[i - 1] <= half) {
        const yHi = xi[i];
        const yLo = xi[i - 1];
        const frac = Math.abs(yHi - yLo) > 1e-12 ? Math.max(0, Math.min(1, (yHi - half) / (yHi - yLo))) : 0.5;
        vLeft = lags[i] - frac * (lags[i] - lags[i - 1]);
        break;
      }
    }
    let vRight = lags[xi.length - 1];
    for (let j = bestIdx; j + 1 < xi.length; j++) {
      if (xi[j + 1] <= half) {
        const yHi = xi[j];
        const yLo = xi[j + 1];
        const frac = Math.abs(yHi - yLo) > 1e-12 ? Math.max(0, Math.min(1, (yHi - half) / (yHi - yLo))) : 0.5;
        vRight = lags[j] + frac * (lags[j + 1] - lags[j]);
        break;
      }
    }
    fwhm = Math.max(0, vRight - vLeft);
  }

  return {
    dv_peak_kms: dvPeak,
    r_max: rMax,
    fwhm_kms: fwhm,
    lags_kms: lags,
    xi,
    aligned: Math.abs(dvPeak) <= 15 && rMax >= 0.5,
  };
}

/**
 * Compute multi-ion velocity cross-correlation ξ(Δv) via Rust cgs-server (`POST /api/kinematics/xcorr`),
 * falling back cleanly to the identical local algorithm if offline.
 */
export async function computeVelocityXcorr(params: {
  vel_kms: ArrayLike<number>;
  flux_a: ArrayLike<number>;
  flux_b: ArrayLike<number>;
  max_lag_kms?: number;
  signal?: AbortSignal;
}): Promise<VelocityXcorrResult> {
  const maxLag = params.max_lag_kms ?? 220;
  try {
    const res = await fetch(`${API_BASE}/api/kinematics/xcorr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vel_kms: Array.from(params.vel_kms),
        flux_a: Array.from(params.flux_a),
        flux_b: Array.from(params.flux_b),
        max_lag_kms: maxLag,
      }),
      signal: params.signal,
    });
    if (res.ok) {
      const json = (await res.json()) as VelocityXcorrResult;
      if (
        typeof json.dv_peak_kms === 'number' &&
        typeof json.r_max === 'number' &&
        Array.isArray(json.lags_kms) &&
        Array.isArray(json.xi)
      ) {
        return json;
      }
    }
  } catch (err) {
    if (params.signal?.aborted) throw err;
  }
  return computeVelocityXcorrLocal(params.vel_kms, params.flux_a, params.flux_b, maxLag);
}

export interface SpectrumExportParams {
  format: 'fits' | 'ascii';
  object: string;
  ion: string;
  lambda_rest_a: number;
  redshift: number;
  resolving_power: number;
  snr: number;
  vel_kms: ArrayLike<number>;
  flux: ArrayLike<number>;
  error?: ArrayLike<number>;
  tau?: ArrayLike<number>;
}

/**
 * Request an observer-ready 1D FITS (`application/fits`) or VPFIT/linetools ASCII `.dat`
 * (`text/plain`) spectrum from `POST /api/spectrum/export`.
 */
export async function exportSpectrumFile(
  params: SpectrumExportParams,
): Promise<{ blob: Blob; filename: string }> {
  const safeObj = (params.object || 'sightline').replace(/[^a-zA-Z0-9_.-]/g, '_');
  const safeIon = (params.ion || 'ion').replace(/[^a-zA-Z0-9_.-]/g, '_');
  const fallbackName = `cgs_${safeObj}_${safeIon}.${params.format === 'fits' ? 'fits' : 'dat'}`;

  const res = await fetch(`${API_BASE}/api/spectrum/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: params.format,
      object: params.object,
      ion: params.ion,
      lambda_rest_a: params.lambda_rest_a,
      redshift: params.redshift,
      resolving_power: params.resolving_power,
      snr: params.snr,
      vel_kms: Array.from(params.vel_kms),
      flux: Array.from(params.flux),
      error: params.error ? Array.from(params.error) : [],
      tau: params.tau ? Array.from(params.tau) : [],
    }),
  });

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) detail = j.error;
    } catch {
      // ignore
    }
    throw new Error(`Spectrum export failed: ${detail}`);
  }

  const disp = res.headers.get('content-disposition') || '';
  const match = disp.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1] || fallbackName;
  const blob = await res.blob();
  return { blob, filename };
}

export interface AzimuthalBin {
  phi_lo: number;
  phi_hi: number;
  n_rays: number;
  n_detected: number;
  median_log_n: number | null;
  p25_log_n: number | null;
  p75_log_n: number | null;
  fc: number;
  fc_lo68: number;
  fc_hi68: number;
}

export interface AzimuthalProfileResult {
  threshold: number;
  total_rays: number;
  bins: AzimuthalBin[];
  major_n_rays: number;
  minor_n_rays: number;
  major_median: number | null;
  minor_median: number | null;
  delta_log_n: number | null;
  major_fc: number;
  major_fc_lo68: number;
  major_fc_hi68: number;
  minor_fc: number;
  minor_fc_lo68: number;
  minor_fc_hi68: number;
  mann_whitney_u: number;
  mann_whitney_z: number;
  p_value: number;
}

/**
 * Fold any sky-plane azimuthal angle (deg) into [0, 90] where
 * 0 deg = major axis (disk plane) and 90 deg = minor axis (bipolar outflow).
 */
export function foldAzimuthDeg(azDeg: number): number {
  if (!Number.isFinite(azDeg)) return 0;
  let a = ((azDeg % 180) + 180) % 180;
  if (a > 90) a = 180 - a;
  return Math.max(0, Math.min(90, a));
}

function erfcNonnegLocal(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 1;
  if (x > 27) return 0;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    t *
    (0.254829592 +
      t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return Math.max(0, Math.min(1, poly * Math.exp(-x * x)));
}

function wilsonCi68Local(k: number, n: number): [number, number] {
  if (!(n > 0)) return [0, 0];
  const p = Math.max(0, Math.min(n, k)) / n;
  const denom = 1 + 1 / n;
  const center = (p + 1 / (2 * n)) / denom;
  const rad = Math.sqrt(Math.max(0, (p * (1 - p)) / n + 1 / (4 * n * n)));
  const half = rad / denom;
  return [Math.max(0, Math.min(1, center - half)), Math.max(0, Math.min(1, center + half))];
}

function linearSortedQuantileLocal(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = Math.max(0, Math.min(1, q)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

function mannWhitneyMinorVsMajorLocal(
  minor: number[],
  major: number[],
): { u: number; z: number; p: number } {
  const n1 = minor.length;
  const n2 = major.length;
  if (n1 === 0 || n2 === 0) return { u: 0, z: 0, p: 1 };
  const nTotal = n1 + n2;
  const combined: Array<{ v: number; isMinor: boolean }> = [];
  for (const v of minor) combined.push({ v, isMinor: true });
  for (const v of major) combined.push({ v, isMinor: false });
  combined.sort((a, b) => a.v - b.v);

  let rankSumMinor = 0;
  let tieTerm = 0;
  let i = 0;
  while (i < nTotal) {
    let j = i + 1;
    while (j < nTotal && Math.abs(combined[j].v - combined[i].v) <= 1e-12) j++;
    const avgRank = 0.5 * (i + 1 + j);
    const runLen = j - i;
    if (runLen > 1) tieTerm += runLen * runLen * runLen - runLen;
    for (let k = i; k < j; k++) {
      if (combined[k].isMinor) rankSumMinor += avgRank;
    }
    i = j;
  }

  const u1 = Math.max(0, Math.min(n1 * n2, rankSumMinor - 0.5 * n1 * (n1 + 1)));
  const mu = 0.5 * n1 * n2;
  if (nTotal <= 1) return { u: u1, z: 0, p: 1 };
  const varU = ((n1 * n2) / 12) * (nTotal + 1 - tieTerm / (nTotal * (nTotal - 1)));
  if (!Number.isFinite(varU) || varU <= 1e-15) return { u: u1, z: 0, p: 1 };
  const diff = u1 - mu;
  const z = Math.abs(diff) <= 0.5 ? 0 : Math.sign(diff) * ((Math.abs(diff) - 0.5) / Math.sqrt(varU));
  const p = erfcNonnegLocal(Math.abs(z) / Math.SQRT2);
  return { u: u1, z, p };
}

/**
 * Exact client-side mirror of `cgs_core::compute_azimuthal_profile` for zero-flicker
 * synchronous canvas rendering and offline fallback.
 */
export function computeAzimuthalProfileLocal(
  azDeg: ArrayLike<number>,
  logN: ArrayLike<number>,
  threshold: number,
  nBins = 6,
): AzimuthalProfileResult {
  const binsCount = Math.max(1, Math.min(90, Math.round(nBins || 6)));
  const effThresh = Number.isFinite(threshold) ? threshold : 0;
  const nPairs = Math.min(azDeg.length, logN.length);
  const folded: Array<[number, number]> = [];
  for (let i = 0; i < nPairs; i++) {
    const az = azDeg[i];
    const ln = logN[i];
    if (Number.isFinite(az) && Number.isFinite(ln)) {
      folded.push([foldAzimuthDeg(az), ln]);
    }
  }

  const step = 90 / binsCount;
  const bins: AzimuthalBin[] = [];
  for (let b = 0; b < binsCount; b++) {
    const phiLo = b * step;
    const phiHi = (b + 1) * step;
    const isLast = b + 1 === binsCount;
    const vals: number[] = [];
    let nDet = 0;
    for (const [phi, ln] of folded) {
      const inBin = isLast
        ? phi >= phiLo - 1e-9 && phi <= phiHi + 1e-9
        : phi >= phiLo - 1e-9 && phi < phiHi - 1e-9;
      if (!inBin) continue;
      vals.push(ln);
      if (ln >= effThresh) nDet++;
    }
    const nRays = vals.length;
    if (nRays > 0) {
      vals.sort((a, bVal) => a - bVal);
      const [lo, hi] = wilsonCi68Local(nDet, nRays);
      bins.push({
        phi_lo: phiLo,
        phi_hi: phiHi,
        n_rays: nRays,
        n_detected: nDet,
        median_log_n: linearSortedQuantileLocal(vals, 0.5),
        p25_log_n: linearSortedQuantileLocal(vals, 0.25),
        p75_log_n: linearSortedQuantileLocal(vals, 0.75),
        fc: nDet / nRays,
        fc_lo68: lo,
        fc_hi68: hi,
      });
    } else {
      bins.push({
        phi_lo: phiLo,
        phi_hi: phiHi,
        n_rays: 0,
        n_detected: 0,
        median_log_n: null,
        p25_log_n: null,
        p75_log_n: null,
        fc: 0,
        fc_lo68: 0,
        fc_hi68: 0,
      });
    }
  }

  const majorVals: number[] = [];
  let majorDet = 0;
  const minorVals: number[] = [];
  let minorDet = 0;
  for (const [phi, ln] of folded) {
    if (phi <= 30 + 1e-9) {
      majorVals.push(ln);
      if (ln >= effThresh) majorDet++;
    } else if (phi >= 60 - 1e-9) {
      minorVals.push(ln);
      if (ln >= effThresh) minorDet++;
    }
  }

  let majorMedian: number | null = null;
  let majorFc = 0;
  let majorLo = 0;
  let majorHi = 0;
  if (majorVals.length > 0) {
    const s = [...majorVals].sort((a, b) => a - b);
    majorMedian = linearSortedQuantileLocal(s, 0.5);
    majorFc = majorDet / majorVals.length;
    [majorLo, majorHi] = wilsonCi68Local(majorDet, majorVals.length);
  }

  let minorMedian: number | null = null;
  let minorFc = 0;
  let minorLo = 0;
  let minorHi = 0;
  if (minorVals.length > 0) {
    const s = [...minorVals].sort((a, b) => a - b);
    minorMedian = linearSortedQuantileLocal(s, 0.5);
    minorFc = minorDet / minorVals.length;
    [minorLo, minorHi] = wilsonCi68Local(minorDet, minorVals.length);
  }

  const deltaLogN =
    minorMedian !== null && majorMedian !== null ? minorMedian - majorMedian : null;
  const mw = mannWhitneyMinorVsMajorLocal(minorVals, majorVals);

  return {
    threshold: effThresh,
    total_rays: folded.length,
    bins,
    major_n_rays: majorVals.length,
    minor_n_rays: minorVals.length,
    major_median: majorMedian,
    minor_median: minorMedian,
    delta_log_n: deltaLogN,
    major_fc: majorFc,
    major_fc_lo68: majorLo,
    major_fc_hi68: majorHi,
    minor_fc: minorFc,
    minor_fc_lo68: minorLo,
    minor_fc_hi68: minorHi,
    mann_whitney_u: mw.u,
    mann_whitney_z: mw.z,
    p_value: mw.p,
  };
}

/**
 * Compute azimuthal CGM bimodality profile via Rust cgs-server (`POST /api/kinematics/azimuthal`),
 * falling back cleanly to the identical local algorithm if offline.
 */
export async function fetchAzimuthalProfile(params: {
  az_deg: ArrayLike<number>;
  log_n: ArrayLike<number>;
  threshold: number;
  n_bins?: number;
  signal?: AbortSignal;
}): Promise<AzimuthalProfileResult> {
  const nBins = params.n_bins ?? 6;
  try {
    const res = await fetch(`${API_BASE}/api/kinematics/azimuthal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        az_deg: Array.from(params.az_deg),
        log_n: Array.from(params.log_n),
        threshold: params.threshold,
        n_bins: nBins,
      }),
      signal: params.signal,
    });
    if (res.ok) {
      const json = (await res.json()) as AzimuthalProfileResult;
      if (Array.isArray(json.bins) && typeof json.p_value === 'number') {
        return json;
      }
    }
  } catch (err) {
    if (params.signal?.aborted) throw err;
  }
  return computeAzimuthalProfileLocal(params.az_deg, params.log_n, params.threshold, nBins);
}

/** Pixel statistics of a full-precision ion column map (`POST /api/projections/column-stats`). */
export interface ColumnStatsResponse {
  /** `active` for the loaded snapshot; `demo-*` for a built-in demo. */
  source: string;
  ion: string;
  rvir_kpc: number;
  redshift: number;
  n_pixels: number;
  dx_per_pixel: number;
  cddf_log_n: number[];
  cddf: Array<number | null>;
  r_rvir_edges: number[];
  pixels_per_bin: number[];
  log_n_p16: Array<number | null>;
  log_n_p50: Array<number | null>;
  log_n_p84: Array<number | null>;
  covering: Array<{
    log_n_min: number;
    f_c: Array<number | null>;
    f_c_cumulative: Array<number | null>;
  }>;
}

export async function fetchColumnStats(params: {
  ion: string;
  thresholds: number[];
  signal?: AbortSignal;
}): Promise<ColumnStatsResponse> {
  const res = await fetch(`${API_BASE}/api/projections/column-stats`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ion: params.ion, thresholds: params.thresholds }),
    signal: params.signal,
  });
  if (!res.ok) throw new Error(`column-stats HTTP ${res.status}`);
  return (await res.json()) as ColumnStatsResponse;
}

/* ============================================================================
 * Wave 29A: Universal TNG Supplementary & Multi-Simulation Catalog Auto-Joiner
 * ============================================================================ */

export interface CatalogColumnMeta {
  key: string;
  label: string;
  unit: string;
  description: string;
  family: string;
  family_label: string;
  log_recommended: boolean;
  min: number | null;
  max: number | null;
  finite_count: number;
  dtype: 'float64' | 'int64' | 'string';
}

export interface JoinedCatalogSummary {
  id: string;
  name: string;
  path: string;
  family: string;
  family_label: string;
  snapshot_num: number | null;
  id_column: string;
  row_count: number;
  matched_rows: number;
  column_count: number;
}

export interface CatalogColumnsOverview {
  loaded_count: number;
  row_count: number;
  join_mode: 'left' | 'inner';
  join_elapsed_ms: number;
  catalogs: JoinedCatalogSummary[];
  columns: CatalogColumnMeta[];
}

export interface CatalogInspectFileInfo {
  path: string;
  name: string;
  format?: string;
  family?: string;
  family_label?: string;
  default_group?: string;
  snapshot_num?: number | null;
  available_snapshots?: number[];
  available_groups?: string[];
  id_dataset?: string;
  row_count?: number;
  datasets?: Array<{ name: string; shape: number[]; dtype: string; unit?: string }>;
  size_bytes?: number;
  inspect_ms?: number;
  error?: string;
}

export interface CatalogInspectResponse extends CatalogInspectFileInfo {
  is_dir?: boolean;
  file_count?: number;
  files?: CatalogInspectFileInfo[];
}

export interface CatalogColumnFilter {
  column: string;
  min?: number | null;
  max?: number | null;
}

export interface CatalogScatterQueryRequest {
  x_col: string;
  y_col: string;
  color_col?: string | null;
  x_log?: boolean;
  y_log?: boolean;
  color_log?: boolean;
  filters?: CatalogColumnFilter[];
  max_points?: number;
}

export interface CatalogScatterPoint {
  id: number;
  x: number;
  y: number;
  color?: number | null;
}

export interface CatalogBinnedMedian {
  x_center: number;
  y_median: number;
  y_p16: number;
  y_p84: number;
  count: number;
}

export interface CatalogScatterQueryResponse {
  points: CatalogScatterPoint[];
  x_meta: CatalogColumnMeta;
  y_meta: CatalogColumnMeta;
  color_meta?: CatalogColumnMeta | null;
  x_log: boolean;
  y_log: boolean;
  color_log: boolean;
  pearson_r: number | null;
  spearman_rho: number | null;
  slope: number | null;
  intercept: number | null;
  median_y_binned: CatalogBinnedMedian[];
  total_matched: number;
  subsampled: boolean;
}

export interface SubhaloDossierField {
  key: string;
  label: string;
  value: number | null;
  str_value?: string | null;
  unit: string;
  description: string;
}

export interface SubhaloDossierGroup {
  family: string;
  family_label: string;
  table_name: string;
  snapshot_num: number | null;
  fields: SubhaloDossierField[];
}

export interface SubhaloDossier {
  subhalo_id: number;
  groups: SubhaloDossierGroup[];
}

type CatalogOverviewListener = (overview: CatalogColumnsOverview) => void;
const catalogOverviewListeners = new Set<CatalogOverviewListener>();
let lastCatalogOverview: CatalogColumnsOverview | null = null;

export function getCachedCatalogOverview(): CatalogColumnsOverview | null {
  return lastCatalogOverview;
}

export function subscribeCatalogOverview(listener: CatalogOverviewListener): () => void {
  catalogOverviewListeners.add(listener);
  return () => {
    catalogOverviewListeners.delete(listener);
  };
}

function emitCatalogOverview(overview: CatalogColumnsOverview): void {
  lastCatalogOverview = overview;
  for (const fn of catalogOverviewListeners) {
    try {
      fn(overview);
    } catch {
      // ignore subscriber errors
    }
  }
}

async function readApiError(res: Response): Promise<string> {
  let detail = `HTTP ${res.status}`;
  try {
    const json = (await res.json()) as { error?: string };
    if (json.error) detail = json.error;
  } catch {
    // ignore JSON parse errors
  }
  return detail;
}

export async function inspectCatalogPath(path: string): Promise<CatalogInspectResponse> {
  const res = await fetch(`${API_BASE}/api/catalog/inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return (await res.json()) as CatalogInspectResponse;
}

export async function loadSupplementaryCatalogs(req: {
  paths?: string[];
  snapshot?: number | null;
  group?: string | null;
  join_mode?: 'left' | 'inner';
  append?: boolean;
  demo_bundle?: string;
  max_rows?: number;
}): Promise<CatalogColumnsOverview> {
  const res = await fetch(`${API_BASE}/api/catalog/load`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  const overview = (await res.json()) as CatalogColumnsOverview;
  emitCatalogOverview(overview);
  return overview;
}

export async function fetchCatalogColumns(): Promise<CatalogColumnsOverview> {
  const res = await fetch(`${API_BASE}/api/catalog/columns`);
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  const overview = (await res.json()) as CatalogColumnsOverview;
  emitCatalogOverview(overview);
  return overview;
}

export async function queryCatalogScatter(
  req: CatalogScatterQueryRequest,
): Promise<CatalogScatterQueryResponse> {
  const res = await fetch(`${API_BASE}/api/catalog/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return (await res.json()) as CatalogScatterQueryResponse;
}

export async function fetchSubhaloDossier(subhaloId: number, signal?: AbortSignal): Promise<SubhaloDossier> {
  const res = await fetch(`${API_BASE}/api/catalog/subhalo/${encodeURIComponent(String(subhaloId))}`, { signal });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return (await res.json()) as SubhaloDossier;
}

export async function clearSupplementaryCatalogs(): Promise<void> {
  const res = await fetch(`${API_BASE}/api/catalog/clear`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  emitCatalogOverview({
    loaded_count: 0,
    row_count: 0,
    join_mode: 'left',
    join_elapsed_ms: 0,
    catalogs: [],
    columns: [],
  });
}

// ============================================================================
// Wave 29B: Direct IllustrisTNG Web API Connector & SSD Write-Through Cache
// ============================================================================

export interface TngCosmology {
  name: string;
  h: number;
  omega_m: number;
  omega_lambda: number;
  omega_b: number;
}

export interface TngRedshiftPreset {
  snap: number;
  redshift: number;
  label: string;
}

export interface TngSimulationInfo {
  name: string;
  box_size_mpc_h: number;
  box_size_mpc: number;
  m_baryon_msun: number | null;
  m_dm_msun: number;
  is_dark: boolean;
  scale: ScaleId;
  description: string;
}

export interface TngSearchCategory {
  id: string;
  label: string;
  short_label: string;
}

export interface TngSearchFieldSpec {
  key: string;
  category: string;
  label: string;
  short_label: string;
  unit: string;
  value_kind: 'log_mass' | 'float' | 'int' | 'bool' | string;
  valid_min: number;
  valid_max: number;
  default_min: number | null;
  default_max: number | null;
  description: string;
}

export interface TngSearchFieldsResponse {
  categories: TngSearchCategory[];
  fields: TngSearchFieldSpec[];
}

export interface TngSearchFilter {
  field: string;
  min?: number;
  max?: number;
  eq?: string;
}

export type TngCutoutProfile = 'cgm_minimal' | 'mhd_metals' | 'standard' | 'gas_only' | 'full';

export interface TngSubhaloMeta {
  sim: string;
  snap: number;
  subhalo_id: number;
  redshift: number | null;
  log_mstar: number | null;
  log_mtot: number | null;
  log_mgas: number | null;
  log_mbh: number | null;
  sfr: number | null;
  primary_flag: boolean | null;
  halfmassrad_stars_ckpc_h: number | null;
  len_gas: number | null;
  len_stars: number | null;
  len_dm: number | null;
  len_bhs?: number | null;
  pos_ckpc_h: [number, number, number] | null;
  fields_preset?: string | null;
  has_stars?: boolean | null;
  has_bhs?: boolean | null;
  has_dm?: boolean | null;
  sha256_short?: string | null;
}

export interface CachedTngCutout {
  sim: string;
  snap: number;
  subhalo_id: number;
  path: string;
  size_bytes: number;
  has_mpb: boolean;
  mpb_path: string | null;
  fields_preset?: string | null;
  has_stars?: boolean | null;
  has_bhs?: boolean | null;
  has_dm?: boolean | null;
  sha256_short?: string | null;
  modified_unix_s?: number | null;
  meta: TngSubhaloMeta | null;
}

export interface TngCacheListResponse {
  total_count: number;
  total_bytes: number;
  cached_cutouts: CachedTngCutout[];
  elapsed_ms: number;
}

export interface TngCacheDeleteResponse {
  deleted: boolean;
  sim: string;
  snap: number;
  subhalo_id: number;
  freed_bytes: number;
  remaining_count: number;
}

export interface TngBatchFetchRequest {
  sim: string;
  snap: number;
  subhalo_ids: number[];
  cutout_profile?: TngCutoutProfile;
  fields_preset?: TngCutoutProfile;
  force_refresh?: boolean;
}

export interface TngBatchItemResult {
  subhalo_id: number;
  status: 'ok' | 'error' | string;
  cached: boolean;
  bytes: number;
  fields_preset: string;
  cutout_path?: string;
  sha256_short?: string;
  elapsed_ms: number;
  error?: string;
  error_category?: string;
}

export interface TngBatchFetchResponse {
  sim: string;
  snap: number;
  cutout_profile: string;
  total: number;
  succeeded: number;
  cached_hits: number;
  downloaded: number;
  failed: number;
  total_bytes: number;
  total_elapsed_ms: number;
  items: TngBatchItemResult[];
}

export interface TngSimulationsResponse {
  simulations: TngSimulationInfo[];
  redshift_presets: TngRedshiftPreset[];
  cosmology: TngCosmology;
  has_server_key: boolean;
  cached_cutouts: CachedTngCutout[];
  search_categories?: TngSearchCategory[];
  search_fields?: TngSearchFieldSpec[];
}

export interface TngSearchRequest {
  sim: string;
  snap: number;
  log_mstar_min?: number;
  log_mstar_max?: number;
  sfr_min?: number;
  sfr_max?: number;
  log_mbh_min?: number;
  primary_only?: boolean;
  filters?: TngSearchFilter[];
  limit?: number;
  offset?: number;
  order_by?: string;
}

export interface TngSearchRow {
  id: number;
  sim: string;
  snap: number;
  log_mstar: number | null;
  log_mtot?: number | null;
  mass_log_msun: number | null;
  sfr: number | null;
  log_mbh: number | null;
  mass_gas: number | null;
  log_mgas: number | null;
  halfmassrad_stars?: number | null;
  vmax?: number | null;
  veldisp?: number | null;
  gasmetallicity?: number | null;
  starmetallicity?: number | null;
  len_gas?: number | null;
  len_stars?: number | null;
  primary_flag: boolean | null;
  grnr?: number | null;
  extra_fields?: Record<string, unknown>;
  cached: boolean;
  cached_preset?: string | null;
}

export interface TngSearchResponse {
  sim: string;
  snap: number;
  count: number;
  limit?: number;
  offset?: number;
  has_next?: boolean;
  has_prev?: boolean;
  results: TngSearchRow[];
  elapsed_ms: number;
}

export interface TngFetchCutoutRequest {
  sim: string;
  snap: number;
  subhalo_id: number;
  cutout_profile?: TngCutoutProfile;
  fields_preset?: TngCutoutProfile;
  force_refresh?: boolean;
  auto_open?: boolean;
  max_cells?: number;
}

export interface TngFetchCutoutResponse {
  status: string;
  sim: string;
  snap: number;
  subhalo_id: number;
  fields_preset: string;
  cutout_path: string;
  meta: TngSubhaloMeta;
  cached: boolean;
  bytes: number;
  elapsed_ms: number;
  auto_open: boolean;
  max_cells: number | null;
  has_mpb: boolean;
}

export interface TngFetchTreeResponse {
  status: string;
  sim: string;
  snap: number;
  subhalo_id: number;
  mpb_path: string;
  cached: boolean;
  bytes: number;
  elapsed_ms: number;
}

export interface TngVerifyKeyResponse {
  valid: boolean;
  key_source: 'session' | 'server' | 'none' | string;
  simulation_count: number;
  sample_simulations: string[];
  status_code: number;
  detail: string;
  elapsed_ms: number;
}

function buildTngHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const raw = apiKey !== undefined ? apiKey : (getTngSessionApiKey() ?? '');
  const cleaned = cleanTngApiKey(raw);
  if (cleaned) {
    headers['X-TNG-API-Key'] = cleaned;
  } else if (raw.trim()) {
    // Pass raw trimmed value when non-empty ASCII so server can report format error explicitly
    const asciiSafe = raw.trim().replace(/[^\x20-\x7e]/g, '');
    if (asciiSafe) {
      headers['X-TNG-API-Key'] = asciiSafe;
    }
  }
  return headers;
}

async function parseTngError(res: Response): Promise<string> {
  return readApiError(res);
}

/**
 * Live-verify the provided (or server-configured) IllustrisTNG API key via `POST /api/tng/verify-key`.
 */
export async function verifyTngApiKey(apiKey?: string): Promise<TngVerifyKeyResponse> {
  const res = await fetch(`${API_BASE}/api/tng/verify-key`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return (await res.json()) as TngVerifyKeyResponse;
}

/**
 * Fetch supported IllustrisTNG simulations, redshift presets, server API key presence,
 * and locally cached SSD cutouts via `GET /api/tng/simulations`.
 */
export async function fetchTngSimulations(): Promise<TngSimulationsResponse> {
  const res = await fetch(`${API_BASE}/api/tng/simulations`);
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return (await res.json()) as TngSimulationsResponse;
}

/**
 * Fetch the full allowlisted IllustrisTNG multi-category subhalo search field catalog
 * via `GET /api/tng/search-fields`.
 */
export async function fetchTngSearchFields(): Promise<TngSearchFieldsResponse> {
  const res = await fetch(`${API_BASE}/api/tng/search-fields`);
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return (await res.json()) as TngSearchFieldsResponse;
}

/**
 * Search IllustrisTNG subhalos by stellar mass, SFR, BH mass, and central status
 * via `POST /api/tng/search`.
 */
export async function searchTngSubhalos(
  req: TngSearchRequest,
  apiKey?: string,
): Promise<TngSearchResponse> {
  const res = await fetch(`${API_BASE}/api/tng/search`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return (await res.json()) as TngSearchResponse;
}

/**
 * Stream and atomically cache a TNG `cutout.hdf5` + `meta.json` via `POST /api/tng/fetch-cutout`.
 */
export async function fetchTngCutout(
  req: TngFetchCutoutRequest,
  apiKey?: string,
): Promise<TngFetchCutoutResponse> {
  const res = await fetch(`${API_BASE}/api/tng/fetch-cutout`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return (await res.json()) as TngFetchCutoutResponse;
}

/**
 * Stream and atomically cache a SubLink main progenitor branch (`mpb.hdf5`)
 * via `POST /api/tng/fetch-tree`.
 */
export async function fetchTngTree(
  req: { sim: string; snap: number; subhalo_id: number; force_refresh?: boolean },
  apiKey?: string,
): Promise<TngFetchTreeResponse> {
  const res = await fetch(`${API_BASE}/api/tng/fetch-tree`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return (await res.json()) as TngFetchTreeResponse;
}

/**
 * List locally cached IllustrisTNG cutouts with disk size and SHA-256 telemetry
 * via `GET /api/tng/cache`.
 */
export async function fetchTngCache(): Promise<TngCacheListResponse> {
  const res = await fetch(`${API_BASE}/api/tng/cache`);
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return (await res.json()) as TngCacheListResponse;
}

/**
 * Delete a single locally cached IllustrisTNG cutout directory
 * via `DELETE /api/tng/cache/{sim}/{snap}/{subhalo_id}`.
 */
export async function deleteTngCacheEntry(
  sim: string,
  snap: number,
  subhaloId: number,
): Promise<TngCacheDeleteResponse> {
  const res = await fetch(
    `${API_BASE}/api/tng/cache/${encodeURIComponent(sim)}/${encodeURIComponent(String(snap))}/${encodeURIComponent(String(subhaloId))}`,
    { method: 'DELETE' },
  );
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return (await res.json()) as TngCacheDeleteResponse;
}

/**
 * Run bounded sequential multi-subhalo cutout prefetch via `POST /api/tng/batch-fetch`.
 */
export async function batchFetchTngCutouts(
  req: TngBatchFetchRequest,
  apiKey?: string,
): Promise<TngBatchFetchResponse> {
  const res = await fetch(`${API_BASE}/api/tng/batch-fetch`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return (await res.json()) as TngBatchFetchResponse;
}

// ============================================================================
// Wave 31A: SubLink / LHaloTree Merger Tree & Cosmic Assembly History
// ============================================================================

export type HistoryDemoPreset = 'mw_starforming' | 'quenched_elliptical' | 'cluster_bcg';

export interface AssemblyMeta {
  source_kind: string;
  sim_name: string;
  subhalo_id: number;
  root_snap: number;
  n_snaps: number;
  n_mergers_total: number;
  n_major_mergers: number;
  n_minor_mergers: number;
  last_major_merger_t_lb_gyr: number | null;
  last_major_merger_z: number | null;
  kinetic_switch_t_lb_gyr: number | null;
  kinetic_switch_z: number | null;
  quenching_t_lb_gyr: number | null;
  quenching_z: number | null;
  final_ex_situ_frac: number;
}

export interface MpbPoint {
  snap_num: number;
  redshift: number;
  lookback_gyr: number;
  subfind_id: number;
  subhalo_id: number;
  m200c_msun: number;
  mstar_msun: number;
  mstar_insitu_msun: number;
  mstar_exsitu_msun: number;
  mgas_msun: number;
  sfr_msun_yr: number;
  ssfr_yr_inv: number;
  z_gas_zsun: number;
  rhalf_star_kpc: number;
  mbh_msun: number;
  mdot_bh_msun_yr: number;
  eddington_ratio: number;
  cum_egy_therm_erg: number;
  cum_egy_kin_erg: number;
  chi_kin_threshold: number;
}

export interface TreeNode {
  node_id: number;
  snap_num: number;
  redshift: number;
  lookback_gyr: number;
  subfind_id: number;
  mstar_msun: number;
  mgas_msun: number;
  gas_frac: number;
  is_mpb: boolean;
  branch_depth: number;
  parent_node_id: number | null;
}

export interface TreeEdge {
  from_node_id: number;
  to_node_id: number;
  is_mpb: boolean;
  is_merger: boolean;
  mass_ratio?: number | null;
}

export interface MergerEvent {
  merger_id: number;
  snap_num: number;
  redshift: number;
  t_lb_gyr: number;
  mass_ratio: number;
  classification: 'major' | 'minor' | 'mini';
  m1_msun: number;
  m2_msun: number;
  progenitor_node_id: number;
  progenitor_subfind_id: number;
  descendant_node_id: number;
  gas_frac_progenitor: number;
  is_wet: boolean;
}

export interface AssemblyHistory {
  meta: AssemblyMeta;
  mpb: MpbPoint[];
  dag_nodes: TreeNode[];
  dag_edges: TreeEdge[];
  mergers: MergerEvent[];
}

export interface HistoryLoadRequest {
  path?: string;
  bh_mergers_path?: string;
  bh_details_path?: string;
  subhalo_id?: number;
  cached_tng?: {
    sim: string;
    snap: number;
    subhalo_id: number;
  };
  demo_preset?: HistoryDemoPreset;
}

export async function fetchActiveAssemblyHistory(): Promise<AssemblyHistory> {
  const res = await fetch(`${API_BASE}/api/history/active`);
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return (await res.json()) as AssemblyHistory;
}

export async function loadAssemblyHistory(req: HistoryLoadRequest): Promise<AssemblyHistory> {
  const res = await fetch(`${API_BASE}/api/history/load`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return (await res.json()) as AssemblyHistory;
}

// ============================================================================
// Wave 32: Optical Morphology (CAS / Gini-M20 / Sersic n), UVJ / CMD & Cosmic Web
// ============================================================================

export type MorphEnvPreset = 'active' | 'spiral_disk' | 'elliptical_bulge' | 'major_merger';
export type OpticalViewMode = 'face_on' | 'edge_on';
export type CosmicWebClass = 'node' | 'filament' | 'sheet' | 'void';

export interface SersicProfileResult {
  sersic_n: number;
  sersic_re_kpc: number;
  sersic_re_px: number;
  sersic_ie: number;
  rms_residual_mag: number;
  r_kpc: number[];
  mu_r: number[];
  sersic_model_mu: number[];
}

export interface OpticalMorphologyMetrics {
  centroid_x_px: number;
  centroid_y_px: number;
  ellipticity: number;
  position_angle_deg: number;
  r_petrosian_px: number;
  r_petrosian_kpc: number;
  r_half_px: number;
  r_half_kpc: number;
  r20_px: number;
  r80_px: number;
  concentration_c: number;
  asymmetry_a: number;
  smoothness_s: number;
  gini: number;
  m20: number;
  s_g_m20: number;
  is_merger: boolean;
  morph_locus: string;
  sersic: SersicProfileResult;
}

export interface GalaxyPhotometry {
  m_r_abs: number;
  g_minus_r: number;
  u_minus_v: number;
  v_minus_j: number;
  av_dust_mag: number;
  is_quiescent_uvj: boolean;
  uvj_class: string;
  source_label: string;
}

export interface PopulationGalaxyPoint {
  id: number;
  gini: number;
  m20: number;
  u_minus_v: number;
  v_minus_j: number;
  m_r_abs: number;
  g_minus_r: number;
  sersic_n: number;
  is_quiescent: boolean;
  is_merger: boolean;
}

export interface MorphologyAnalysisResponse {
  preset: string;
  view: OpticalViewMode;
  source_label: string;
  image_source: string;
  cutout_size: number;
  fov_kpc: number;
  cutout_rgb_base64: string;
  metrics: OpticalMorphologyMetrics;
  photometry: GalaxyPhotometry;
  population_source: string;
  population: PopulationGalaxyPoint[];
}

export interface CosmicWebFractions {
  f_vol_node: number;
  f_vol_filament: number;
  f_vol_sheet: number;
  f_vol_void: number;
  f_mass_node: number;
  f_mass_filament: number;
  f_mass_sheet: number;
  f_mass_void: number;
}

export interface DisperseCompass {
  d_skel_mpc_h: number;
  d_node_mpc_h: number;
  d_saddle_1_mpc_h: number;
  d_saddle_2_mpc_h: number | null;
  d_minima_mpc_h: number;
  delta_5: number;
  subhalo_id: number | null;
  from_catalog: boolean;
  source_label: string;
}

export interface EnvironmentAnalysisResponse {
  source_label: string;
  preset: string;
  grid_n: number;
  box_size_mpc: number;
  smoothing_mpc: number;
  lambda_th: number;
  halo_class: CosmicWebClass;
  halo_class_label: string;
  halo_eigenvalues: [number, number, number];
  halo_shear_qr: number;
  halo_overdensity: number;
  halo_slice_xy: [number, number];
  fractions: CosmicWebFractions;
  slice_classes: number[];
  slice_log_one_plus_delta: number[];
  slice_shear_qr: number[];
  disperse: DisperseCompass;
}

export async function fetchMorphologyAnalysis(req: {
  preset?: MorphEnvPreset;
  view?: OpticalViewMode;
  subhalo_id?: number;
}): Promise<MorphologyAnalysisResponse> {
  const res = await fetch(`${API_BASE}/api/analysis/morphology`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return (await res.json()) as MorphologyAnalysisResponse;
}

export async function fetchEnvironmentAnalysis(req: {
  preset?: MorphEnvPreset;
  grid_n?: number;
  smoothing_mpc?: number;
  lambda_th?: number;
  subhalo_id?: number;
}): Promise<EnvironmentAnalysisResponse> {
  const res = await fetch(`${API_BASE}/api/analysis/environment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return (await res.json()) as EnvironmentAnalysisResponse;
}

// ============================================================================
// Wave 30B: On-the-Fly Galaxy Kinematics, HI/H2 Partitioning & Resolved KS Lab
// ============================================================================

export type H2ModelId = 'br06' | 'k13' | 'gk11';

export interface CircularityBin {
  eps_min: number;
  eps_max: number;
  eps_center: number;
  pdf: number;
  mass_frac: number;
  count: number;
}

export interface RotationCurveBin {
  r_min_kpc: number;
  r_max_kpc: number;
  r_mid_kpc: number;
  v_circ_kms: number;
  star_v_rot_kms: number | null;
  star_sigma_kms: number | null;
  star_v_over_sigma: number | null;
  star_count: number;
  gas_v_rot_kms: number | null;
  gas_sigma_kms: number | null;
  gas_v_over_sigma: number | null;
  gas_count: number;
}

export interface CatalogKinematicsComparison {
  subhalo_id: number;
  catalog_name: string;
  circ_above_07_frac: number | null;
  circ_above_07_minus_below_neg07: number | null;
  circ_twice_below_0_frac: number | null;
  j_star_kpc_kms: number | null;
  b_over_a: number | null;
  c_over_a: number | null;
  triaxiality: number | null;
}

export interface GalaxyKinematicsResponse {
  snapshot_name: string;
  redshift: number;
  stars_synthesized: boolean;
  num_stars_total: number;
  num_stars_aperture: number;
  stellar_mass_msun: number;
  stellar_mass_aperture_msun: number;
  r_half_star_kpc: number;
  aperture_kpc: number;
  dm_m200c_used_msun: number;
  center_kpc: [number, number, number];
  bulk_vel_kms: [number, number, number];
  l_hat: [number, number, number];
  x_hat: [number, number, number];
  y_hat: [number, number, number];
  circ_above_07_frac: number;
  circ_above_07_minus_below_neg07: number;
  circ_twice_below_0_frac: number;
  kappa_rot: number;
  j_star_kpc_kms: number;
  b_over_a: number;
  c_over_a: number;
  triaxiality: number;
  v_max_kms: number;
  circularity_hist: CircularityBin[];
  rotation_curve: RotationCurveBin[];
  elapsed_ms: number;
  source: string;
  is_demo_fallback: boolean;
  detected_subhalo_id: number | null;
  catalog_comparison?: CatalogKinematicsComparison | null;
  csv: string;
}

export interface HiH2RadialBin {
  r_min_kpc: number;
  r_max_kpc: number;
  r_mid_kpc: number;
  sigma_hi_msun_pc2: number;
  sigma_h2_msun_pc2: number;
  sigma_neutral_msun_pc2: number;
  sigma_gas_msun_pc2: number;
  sigma_sfr_msun_yr_kpc2: number;
  f_h2: number;
}

export interface KennicuttSchmidtPixel {
  x_kpc: number;
  y_kpc: number;
  r_kpc: number;
  sigma_gas: number;
  sigma_hi: number;
  sigma_h2: number;
  sigma_sfr: number;
  tau_dep_gyr: number | null;
}

export interface KsReferenceLine {
  label: string;
  tau_dep_gyr: number | null;
  slope: number;
  intercept: number;
  basis: string;
}

export interface CatalogHiH2Comparison {
  subhalo_id: number;
  catalog_name: string;
  m_hi_msun: number | null;
  m_h2_br06_msun: number | null;
  m_h2_k13_msun: number | null;
  m_h2_gk11_msun: number | null;
  m_neutral_h_msun: number | null;
  f_h2: number | null;
  r_hi_kpc: number | null;
  r_h2_kpc: number | null;
}

export interface HiH2AnalysisResponse {
  snapshot_name: string;
  redshift: number;
  model: H2ModelId;
  model_name: string;
  pixel_kpc: number;
  max_radius_kpc: number;
  has_explicit_sfr: boolean;
  m_hi_msun: number;
  m_h2_msun: number;
  m_neutral_h_msun: number;
  mass_conservation_rel_err: number;
  f_h2: number;
  r_half_hi_kpc: number;
  r_half_h2_kpc: number;
  r_mol_transition_kpc: number | null;
  total_sfr_msun_yr: number;
  tau_dep_h2_gyr: number | null;
  radial_profile: HiH2RadialBin[];
  ks_pixels: KennicuttSchmidtPixel[];
  ks_reference_lines: KsReferenceLine[];
  elapsed_ms: number;
  source: string;
  is_demo_fallback: boolean;
  detected_subhalo_id: number | null;
  catalog_comparison?: CatalogHiH2Comparison | null;
  csv: string;
}

export async function fetchGalaxyKinematics(
  req: {
    aperture_kpc?: number;
    m200c_msun?: number;
    radial_bins?: number;
    subhalo_id?: number;
    fallback_preset?: string;
  } = {},
  opts?: { signal?: AbortSignal },
): Promise<GalaxyKinematicsResponse> {
  const res = await fetch(`${API_BASE}/api/analysis/galaxy-kinematics`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: opts?.signal,
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return (await res.json()) as GalaxyKinematicsResponse;
}

export async function fetchHiH2Analysis(
  req: {
    model?: H2ModelId;
    pixel_kpc?: number;
    max_radius_kpc?: number;
    subhalo_id?: number;
    fallback_preset?: string;
  } = {},
  opts?: { signal?: AbortSignal },
): Promise<HiH2AnalysisResponse> {
  const res = await fetch(`${API_BASE}/api/analysis/hih2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: opts?.signal,
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return (await res.json()) as HiH2AnalysisResponse;
}

// ============================================================================
// Wave 30A: 3D Thermodynamic, Precipitation (t_cool/t_ff) & Cool-Core Profiles
// ============================================================================

export type RadialProfileSector = 'all_sky' | 'major_disk' | 'minor_outflow';

export interface RadialShellBin {
  r_inner_kpc: number;
  r_mid_kpc: number;
  r_outer_kpc: number;
  r_over_r200: number;
  r_over_r500: number;
  cell_count: number;
  ne_cm3: number;
  ne_median_cm3: number;
  ne_p16: number;
  ne_p84: number;
  nh_cm3: number;
  t_mw_k: number;
  t_mw_kev: number;
  t_sl_kev: number | null;
  z_mw_zsun: number;
  entropy_kev_cm2: number;
  entropy_p16: number;
  entropy_p84: number;
  pth_erg_cm3: number;
  m_enc_gas_msun: number;
  m_enc_total_msun: number;
  m_hse_msun: number | null;
  b_hse: number | null;
  tcool_gyr: number;
  tff_gyr: number;
  tcool_over_tff: number;
  mdot_in_cold: number;
  mdot_out_cold: number;
  mdot_in_warm: number;
  mdot_out_warm: number;
  mdot_in_hot: number;
  mdot_out_hot: number;
  mdot_net_msun_yr: number;
}

export interface CoolCoreScorecard {
  tcool0_gyr: number;
  k0_kev_cm2: number;
  ne0_cm3: number;
  c_sb: number;
  alpha_sb: number;
  min_tcool_tff: number;
  b_hse_median: number | null;
  classification: string;
  classification_code: 'SCC' | 'WCC' | 'NCC' | string;
  com_offset_r200: number;
  relaxedness_label: 'Relaxed' | 'Disturbed' | string;
}

export interface RadialProfilesRequest {
  n_bins?: number;
  r_min_kpc?: number;
  r_max_kpc?: number;
  sector?: RadialProfileSector;
  r200c_kpc?: number;
  r500c_kpc?: number;
  m200c_msun?: number;
  mstar_msun?: number;
  demo_scale?: 'cgm' | 'icm' | 'ism' | 'igm';
  engine_mode?: EngineMode;
  halo_meta?: {
    name?: string;
    scale?: ScaleId;
    m200c?: number;
    r200c?: number;
    mstar?: number;
    redshift?: number;
  };
}

export interface RadialProfilesResponse {
  bins: RadialShellBin[];
  sector: RadialProfileSector;
  scorecard: CoolCoreScorecard;
  csv: string;
  latex: string;
  source_kind: string;
  snapshot_name: string;
  num_cells: number;
  elapsed_ms: number;
  r200c_kpc: number;
  r500c_kpc: number;
  m200c_msun: number;
  redshift: number;
}

/**
 * Compute 3D thermodynamic, precipitation (t_cool/t_ff), entropy, hydrostatic mass,
 * and multi-phase mass-flux radial profiles via Rust cgs-server
 * (`POST /api/analysis/radial-profiles`), with an analytical Virial NFW+Beta fallback if offline.
 */
export async function fetchRadialProfiles(
  req: RadialProfilesRequest,
  signal?: AbortSignal,
): Promise<RadialProfilesResponse> {
  try {
    const res = await fetch(`${API_BASE}/api/analysis/radial-profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    });
    if (res.ok) {
      const json = (await res.json()) as RadialProfilesResponse;
      if (Array.isArray(json.bins) && json.scorecard) {
        return json;
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }
  return buildOfflineVirialRadialProfile(req);
}

function positiveFiniteOr(value: number | undefined | null, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function buildOfflineVirialRadialProfile(req: RadialProfilesRequest): RadialProfilesResponse {
  const rawNBins =
    typeof req.n_bins === 'number' && Number.isFinite(req.n_bins) ? Math.round(req.n_bins) : 24;
  const nBins = Math.max(8, Math.min(64, rawNBins));
  const sector: RadialProfileSector = req.sector ?? 'all_sky';
  const scale = req.halo_meta?.scale ?? 'CGM';
  const metaM200 = req.halo_meta?.m200c;
  const isCluster =
    scale === 'ICM' || (typeof metaM200 === 'number' && Number.isFinite(metaM200) && metaM200 >= 5e13);
  const defaultR200 = isCluster ? 1500 : 220;
  const defaultM200 = isCluster ? 4.2e14 : 1.2e12;
  const r200 = positiveFiniteOr(req.r200c_kpc, positiveFiniteOr(req.halo_meta?.r200c, defaultR200));
  const r500 = positiveFiniteOr(req.r500c_kpc, 0.65 * r200);
  const m200 = positiveFiniteOr(req.m200c_msun, positiveFiniteOr(req.halo_meta?.m200c, defaultM200));
  const redshift =
    typeof req.halo_meta?.redshift === 'number' && Number.isFinite(req.halo_meta.redshift)
      ? req.halo_meta.redshift
      : 0;
  const defaultRMin = Math.max(0.5, 0.01 * r200);
  const rMin = Math.max(1e-3, positiveFiniteOr(req.r_min_kpc, defaultRMin));
  const rMax = Math.max(rMin * 1.1, positiveFiniteOr(req.r_max_kpc, 1.5 * r200));
  const lnMin = Math.log(rMin);
  const lnMax = Math.log(rMax);
  const dln = (lnMax - lnMin) / nBins;
  const kBKev = 8.617333262e-8;
  const kBErg = 1.380649e-16;
  const gCgs = 6.6743e-8;
  const msunG = 1.98847e33;
  const kpcCm = 3.08567758e21;
  const gyrS = 3.15576e16;
  const tVir = isCluster ? 4.8e7 : 1.6e6;
  const ne0 = isCluster ? 0.032 : 0.008;
  const [neSec, tSec, outBoost, inBoost] =
    sector === 'major_disk'
      ? [1.3, 0.75, 0.35, 1.8]
      : sector === 'minor_outflow'
        ? [0.85, 1.25, 2.3, 0.4]
        : [1.0, 1.0, 1.0, 1.0];

  const bins: RadialShellBin[] = [];
  for (let i = 0; i < nBins; i++) {
    const rIn = Math.exp(lnMin + i * dln);
    const rOut = Math.exp(lnMin + (i + 1) * dln);
    const rMid = Math.sqrt(rIn * rOut);
    const x200 = rMid / r200;
    const ne =
      ne0 * neSec * Math.pow(1 + Math.pow(rMid / (0.035 * r200), 2), -0.95) +
      0.04 * ne0 * neSec * Math.pow(1 + Math.pow(rMid / (0.22 * r200), 2), -0.85);
    const nh = ne / 1.16;
    const dip = (0.4 + Math.pow(rMid / (0.08 * r200), 1.4)) / (1 + Math.pow(rMid / (0.08 * r200), 1.4));
    const tMwK = Math.max(1e4, tVir * 1.15 * dip * Math.pow(1 + Math.pow(x200 / 0.6, 2), -0.28) * tSec);
    const tMwKev = tMwK * kBKev;
    const tSlKev = tMwKev > 0.5 ? tMwKev * 0.92 : null;
    const entropy = kBKev * tMwK * Math.pow(ne, -2 / 3);
    const pth = 1.92 * ne * kBErg * tMwK;
    const mEncTot = m200 * Math.min(1.35, Math.pow(x200, 1.15));
    const rCm = rMid * kpcCm;
    const tffGyr = Math.sqrt((2 * rCm * rCm * rCm) / (gCgs * mEncTot * msunG)) / gyrS;
    const lam = 1e-23 * (2.5 * Math.exp(-Math.pow((Math.log10(tMwK) - 4.25) / 0.28, 2)) + 3.0 * Math.exp(-Math.pow((Math.log10(tMwK) - 5.3) / 0.55, 2))) + 1.4e-27 * Math.sqrt(tMwK);
    const tcoolGyr = (1.5 * 1.92 * ne * kBErg * tMwK) / (ne * nh * Math.max(lam, 1e-27)) / gyrS;
    const mdotScale = Math.pow(m200 / 1e12, 0.85);
    const env = Math.exp(-Math.pow((Math.log(Math.max(0.01, x200)) + 1.2) / 1.1, 2));
    const mInCold = -2.2 * mdotScale * env * inBoost;
    const mOutCold = 0.6 * mdotScale * env * outBoost;
    const mInWarm = -1.4 * mdotScale * env * inBoost;
    const mOutWarm = 1.8 * mdotScale * env * outBoost;
    const mInHot = -1.0 * mdotScale * (0.4 + 0.6 * x200) * inBoost;
    const mOutHot = 3.0 * mdotScale * env * outBoost;

    bins.push({
      r_inner_kpc: rIn,
      r_mid_kpc: rMid,
      r_outer_kpc: rOut,
      r_over_r200: x200,
      r_over_r500: rMid / r500,
      cell_count: 1024,
      ne_cm3: ne,
      ne_median_cm3: ne * 0.94,
      ne_p16: ne * 0.62,
      ne_p84: ne * 1.48,
      nh_cm3: nh,
      t_mw_k: tMwK,
      t_mw_kev: tMwKev,
      t_sl_kev: tSlKev,
      z_mw_zsun: 0.45,
      entropy_kev_cm2: entropy,
      entropy_p16: entropy * 0.68,
      entropy_p84: entropy * 1.45,
      pth_erg_cm3: pth,
      m_enc_gas_msun: 0.12 * mEncTot,
      m_enc_total_msun: mEncTot,
      m_hse_msun: 0.92 * mEncTot,
      b_hse: 0.08,
      tcool_gyr: tcoolGyr,
      tff_gyr: tffGyr,
      tcool_over_tff: tffGyr > 0 ? tcoolGyr / tffGyr : 0,
      mdot_in_cold: mInCold,
      mdot_out_cold: mOutCold,
      mdot_in_warm: mInWarm,
      mdot_out_warm: mOutWarm,
      mdot_in_hot: mInHot,
      mdot_out_hot: mOutHot,
      mdot_net_msun_yr: mInCold + mOutCold + mInWarm + mOutWarm + mInHot + mOutHot,
    });
  }

  const first = bins[0];
  const minRatio = bins.reduce(
    (m, b) => (b.r_over_r200 >= 0.01 && b.r_over_r200 <= 0.5 ? Math.min(m, b.tcool_over_tff) : m),
    Infinity,
  );
  const code = first.tcool_gyr < 1 || first.entropy_kev_cm2 < 30 ? 'SCC' : first.tcool_gyr <= 7.7 ? 'WCC' : 'NCC';
  const classification =
    code === 'SCC'
      ? 'Strong Cool Core (SCC)'
      : code === 'WCC'
        ? 'Weak Cool Core (WCC)'
        : 'Non-Cool Core (NCC)';

  const csvRows = [
    'r_mid_kpc,r_over_r200,ne_cm3,t_mw_k,entropy_kev_cm2,tcool_gyr,tff_gyr,tcool_over_tff,mdot_net_msun_yr',
    ...bins.map(
      (b) =>
        `${b.r_mid_kpc.toFixed(4)},${b.r_over_r200.toFixed(5)},${b.ne_cm3.toExponential(4)},${b.t_mw_k.toExponential(4)},${b.entropy_kev_cm2.toExponential(4)},${b.tcool_gyr.toExponential(4)},${b.tff_gyr.toExponential(4)},${b.tcool_over_tff.toFixed(4)},${b.mdot_net_msun_yr.toFixed(4)}`,
    ),
  ];

  return {
    bins,
    sector,
    scorecard: {
      tcool0_gyr: first.tcool_gyr,
      k0_kev_cm2: first.entropy_kev_cm2,
      ne0_cm3: first.ne_cm3,
      c_sb: isCluster ? 0.16 : 0.24,
      alpha_sb: 0.85,
      min_tcool_tff: Number.isFinite(minRatio) ? minRatio : first.tcool_over_tff,
      b_hse_median: 0.08,
      classification,
      classification_code: code,
      com_offset_r200: 0.025,
      relaxedness_label: 'Relaxed',
    },
    csv: `${csvRows.join('\n')}\n`,
    latex: `% HaloSight Virial Reference Table\n\\begin{deluxetable}{rrrr}\n\\startdata\n${bins
      .slice(0, 12)
      .map(
        (b) =>
          `${b.r_mid_kpc.toFixed(2)} & ${b.ne_cm3.toExponential(2)} & ${b.entropy_kev_cm2.toFixed(1)} & ${b.tcool_over_tff.toFixed(2)} \\\\`,
      )
      .join('\n')}\n\\enddata\n\\end{deluxetable}\n`,
    source_kind: 'Virial NFW+Beta Reference',
    snapshot_name: req.halo_meta?.name ?? `Virial ${scale} Reference`,
    num_cells: 0,
    elapsed_ms: 1.2,
    r200c_kpc: r200,
    r500c_kpc: r500,
    m200c_msun: m200,
    redshift,
  };
}

// ============================================================================
// Wave 36A: Observational Survey Cross-Match & Real-Data Overlay Engine
// ============================================================================

export type ObsDomain = 'cgm_radial' | 'cgm_covering' | 'icm_profile' | 'sz_scaling';
export type ObsLimitFlag = 'detection' | 'upper_limit' | 'lower_limit';

export interface ObsPoint {
  x: number;
  x_alt?: number | null;
  y: number;
  y_err_lo: number;
  y_err_hi: number;
  limit_flag: ObsLimitFlag;
  ion?: string | null;
  sub_sample?: string | null;
  label?: string | null;
}

export interface ObsEnvelopeBand {
  sub_sample: string;
  quantity: string;
  x_unit: string;
  y_unit: string;
  band_x: number[];
  band_lo: number[];
  band_med: number[];
  band_hi: number[];
}

export interface ObsSurvey {
  id: string;
  name: string;
  short_label: string;
  citation: string;
  bibcode: string;
  doi?: string | null;
  bibtex: string;
  redshift_range: string;
  domain: ObsDomain;
  x_label: string;
  y_label: string;
  x_unit: string;
  x_alt_unit?: string | null;
  y_unit: string;
  ions: string[];
  sub_samples: string[];
  is_custom: boolean;
  points: ObsPoint[];
  bands: ObsEnvelopeBand[];
}

export interface ObsUploadRequest {
  name: string;
  csv_text: string;
  domain?: ObsDomain;
  x_label?: string;
  y_label?: string;
  x_unit?: string;
  y_unit?: string;
  ion?: string;
  citation?: string;
  redshift_range?: string;
}

export interface ObsCrossmatchRequest {
  survey_id: string;
  ion?: string | null;
  sub_sample?: string | null;
  use_x_alt?: boolean;
  use_log_y?: boolean;
  sim_x: number[];
  sim_y: number[];
}

export interface ObsCrossmatchResult {
  survey_id: string;
  survey_name: string;
  survey_citation: string;
  bibcode: string;
  bibtex: string;
  ion?: string | null;
  sub_sample?: string | null;
  ks_d: number;
  ks_p: number;
  chi2_red: number;
  chi2_total: number;
  dof: number;
  median_offset: number;
  mad_scatter: number;
  n_sim: number;
  n_det: number;
  n_limits: number;
  limit_satisfaction_frac: number;
  latex_row: string;
}

let obsSurveysCache: ObsSurvey[] | null = null;
let obsSurveysInFlight: Promise<ObsSurvey[]> | null = null;
const obsSurveySubscribers = new Set<(surveys: ObsSurvey[]) => void>();

function notifyObsSurveySubscribers(surveys: ObsSurvey[]): void {
  obsSurveysCache = surveys;
  for (const fn of obsSurveySubscribers) {
    try {
      fn(surveys);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getCachedObsSurveys(): ObsSurvey[] {
  return obsSurveysCache ? [...obsSurveysCache] : [];
}

export function subscribeObsSurveys(fn: (surveys: ObsSurvey[]) => void): () => void {
  obsSurveySubscribers.add(fn);
  if (obsSurveysCache) {
    fn([...obsSurveysCache]);
  }
  return () => {
    obsSurveySubscribers.delete(fn);
  };
}

export async function fetchObsSurveys(force = false): Promise<ObsSurvey[]> {
  if (!force && obsSurveysCache) {
    return [...obsSurveysCache];
  }
  if (!force && obsSurveysInFlight) {
    return obsSurveysInFlight;
  }
  const req = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/obs/surveys`);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = (await res.json()) as { surveys?: ObsSurvey[] };
      const list = Array.isArray(json.surveys) ? json.surveys : [];
      notifyObsSurveySubscribers(list);
      return [...list];
    } finally {
      obsSurveysInFlight = null;
    }
  })();
  obsSurveysInFlight = req;
  return req;
}

export async function uploadObsSurvey(req: ObsUploadRequest): Promise<ObsSurvey> {
  const res = await fetch(`${API_BASE}/api/obs/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) msg = errJson.error;
    } catch {
      // ignore JSON parse error
    }
    throw new Error(msg);
  }
  const json = (await res.json()) as { survey: ObsSurvey };
  const uploaded = json.survey;
  const prev = obsSurveysCache ? [...obsSurveysCache] : [];
  const idx = prev.findIndex((s) => s.id === uploaded.id);
  if (idx >= 0) prev[idx] = uploaded;
  else prev.push(uploaded);
  notifyObsSurveySubscribers(prev);
  return uploaded;
}

export async function runObsCrossmatch(
  req: ObsCrossmatchRequest,
  signal?: AbortSignal,
): Promise<ObsCrossmatchResult> {
  const res = await fetch(`${API_BASE}/api/obs/crossmatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) msg = errJson.error;
    } catch {
      // ignore JSON parse error
    }
    throw new Error(msg);
  }
  return (await res.json()) as ObsCrossmatchResult;
}
