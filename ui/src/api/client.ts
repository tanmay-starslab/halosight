import { APP_VERSION, EMISSION_LINE_MAP, EMISSION_LINES_12, FIELD_MAP, IONS_16 } from '../data/catalog';
import type {
  CosmicObject,
  EmissionLineId,
  EmissionLineSpec,
  EngineMode,
  FieldId,
  IonSpectrum,
  MultiLevelVolume,
  RayGeometry,
  RenderMode,
  ScaleId,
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
 * Resolve API base URL for both browser-served (cgs-server) and Tauri desktop webview
 * (`tauri://localhost` or `http://tauri.localhost` where `window.__TAURI_INTERNALS__` is present).
 */
export function getApiBase(): string {
  if (typeof window === 'undefined') return '';
  const win = window as unknown as Record<string, unknown>;
  const isTauri =
    '__TAURI_INTERNALS__' in win ||
    '__TAURI__' in win ||
    window.location.protocol === 'tauri:' ||
    window.location.hostname === 'tauri.localhost' ||
    (window.location.protocol !== 'http:' && window.location.protocol !== 'https:');
  return isTauri ? 'http://127.0.0.1:8790' : '';
}

export const API_BASE = getApiBase();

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

export interface SnapshotOpenResponse {
  ok: boolean;
  object: CosmicObject;
  latencyMs: number;
  source: 'rust-local' | 'synthetic';
  message?: string;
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
          json.release_url || 'https://github.com/tanmay-starslab/cosmic-gas-studio/releases',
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
    release_url: 'https://github.com/tanmay-starslab/cosmic-gas-studio/releases',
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

/**
 * Open a local HDF5 simulation snapshot via Rust cgs-server (POST /api/snapshot/open)
 * with graceful fallback if server is offline.
 */
export async function openNativeSnapshot(
  pathOrPreset: string,
  presetObject?: CosmicObject,
): Promise<SnapshotOpenResponse> {
  const t0 = performance.now();
  try {
    const res = await fetch(`${API_BASE}/api/snapshot/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path_or_preset: pathOrPreset,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      const meta = data.meta ?? {};
      const latencyMs = Number(data.kdtree_build_ms ?? data.latency_ms ?? (performance.now() - t0));
      const base = presetObject ?? {
        id: `native-${hashSeed(pathOrPreset).toString(16)}`,
        name: meta.name || pathOrPreset.split('/').pop() || 'Native HDF5 Snapshot',
        scale: (data.scale ?? 'CGM') as CosmicObject['scale'],
        suite: String(meta.format ?? 'Local HDF5'),
        redshift: Number(meta.redshift ?? data.redshift ?? 0.0),
        massLabel: data.mass_label ?? 'Native Snapshot',
        boxSize: Number(meta.rvir_kpc ? meta.rvir_kpc * 2 : (data.box_size ?? 320)),
        unit: (data.unit ?? 'kpc') as CosmicObject['unit'],
        cells: Number(meta.num_cells ?? data.cells ?? 100_000),
        hdf5Path: pathOrPreset,
      };
      return {
        ok: true,
        object: { ...base, cells: Number(meta.num_cells ?? data.cells ?? base.cells), hdf5Path: pathOrPreset },
        latencyMs,
        source: 'rust-local',
      };
    }
  } catch {
    // fallback below
  }

  const latencyMs = Math.max(6.4, performance.now() - t0 + 9.2);
  const lowerPath = pathOrPreset.toLowerCase();
  const inferredScale: ScaleId =
    lowerPath.includes('cluster') || lowerPath.includes('icm')
      ? 'ICM'
      : lowerPath.includes('igm') || lowerPath.includes('cosmic_web')
        ? 'IGM'
        : lowerPath.includes('ism') || lowerPath.includes('rtml') || lowerPath.includes('gmc')
          ? 'ISM'
          : 'CGM';
  const inferredUnit = SCALE_PHYSICS[inferredScale].unit;
  const inferredBox =
    inferredScale === 'ISM' ? 50 : inferredScale === 'ICM' ? 8.0 : inferredScale === 'IGM' ? 20.0 : 320;
  const fallbackObj: CosmicObject = presetObject
    ? { ...presetObject, hdf5Path: pathOrPreset }
    : {
        id: `native-${hashSeed(pathOrPreset).toString(16)}`,
        name: pathOrPreset.split('/').pop() || 'snap_099.hdf5',
        scale: inferredScale,
        suite: 'Local HDF5 (Sim)',
        redshift: 0.0,
        massLabel: 'KD-Tree Ready',
        boxSize: inferredBox,
        unit: inferredUnit,
        cells: 4_812_900,
        hdf5Path: pathOrPreset,
      };

  return {
    ok: true,
    object: fallbackObj,
    latencyMs,
    source: 'synthetic',
    message: 'Offline preview mode (cgs-server not detected on :8787)',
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
        const raw = new Float32Array(buf);
        const cubeDim = Math.round(Math.cbrt(raw.length));
        if (cubeDim >= 16 && cubeDim * cubeDim * cubeDim === raw.length) {
          const latencyMs = Number(
            res.headers.get('x-cgs-elapsed-ms') ??
              res.headers.get('x-cgs-latency-ms') ??
              (performance.now() - t0),
          );
          if (isEmission) {
            // Scale epsilon [erg s^-1 cm^-3] by 1e25 for safe GPU R32F linear filtering
            const scaled = new Float32Array(raw.length);
            for (let i = 0; i < raw.length; i++) {
              const v = raw[i];
              scaled[i] = Number.isFinite(v) && v > 0 ? v * 1e25 : 0;
            }
            const sbMin = Number(res.headers.get('x-cgs-sb-min') ?? lineSpec.sb_min);
            const sbMax = Number(res.headers.get('x-cgs-sb-max') ?? lineSpec.sb_max);
            return {
              dim: cubeDim,
              data: scaled,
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
            data: normalizeCube(raw),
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
        const rawAll = new Float32Array(buf);
        const perLevel = rawAll.length / 3;
        const cubeDim = Math.round(Math.cbrt(perLevel));
        if (cubeDim >= 16 && cubeDim * cubeDim * cubeDim * 3 === rawAll.length) {
          const latencyMs = Number(res.headers.get('x-cgs-elapsed-ms') ?? performance.now() - t0);
          const meta = FIELD_MAP[field];
          const sbMin = Number(res.headers.get('x-cgs-sb-min') ?? lineSpec.sb_min);
          const sbMax = Number(res.headers.get('x-cgs-sb-max') ?? lineSpec.sb_max);
          const buildCube = (levelIdx: number, scale: number): VolumeCube => {
            const slice = rawAll.slice(levelIdx * perLevel, (levelIdx + 1) * perLevel);
            let data: Float32Array<ArrayBuffer>;
            if (isEmission) {
              data = new Float32Array(slice.length);
              for (let i = 0; i < slice.length; i++) {
                const v = slice[i];
                data[i] = Number.isFinite(v) && v > 0 ? v * 1e25 : 0;
              }
            } else {
              data = normalizeCube(slice);
            }
            return {
              dim: cubeDim,
              data,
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

function normalizeCube(raw: Float32Array): Float32Array<ArrayBuffer> {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i];
    if (Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  const span = max - min || 1;
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = Math.max(0, Math.min(1, (raw[i] - min) / span));
  }
  return out;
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

/**
 * Cast a sightline ray through the active snapshot via Rust cgs-server (POST /api/ray/cast)
 * returning 16-ion Voigt absorption spectra in < 30 ms, with an accurate physics fallback.
 */
export async function castSightlineRay(params: {
  engineMode: EngineMode;
  object: CosmicObject;
  ray: RayGeometry;
  controls: SpectraControls;
  signal?: AbortSignal;
}): Promise<{ spectra: IonSpectrum[]; latencyMs: number; source: 'rust-local' | 'hf-cloud' | 'synthetic' }> {
  const { engineMode, object, ray, controls, signal } = params;
  const t0 = performance.now();

  if (engineMode !== 'rust-local') {
    const spectra = synthesize16IonSpectra(object, ray, controls);
    const latencyMs = Math.max(1.8, performance.now() - t0);
    return { spectra, latencyMs, source: 'synthetic' };
  }

  const endpoint = `${API_BASE}/api/ray/cast`;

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
  const originKpc = [
    px * bKpc - dx * halfLenKpc,
    py * bKpc - dy * halfLenKpc,
    pz * bKpc - dz * halfLenKpc,
  ];
  const rActive =
    controls.bandFilter === 'EUV'
      ? controls.rEUV
      : controls.bandFilter === 'X-ray'
        ? controls.rXray
        : controls.rUV;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ray: {
          origin_kpc: originKpc,
          direction: [dx, dy, dz],
          length_kpc: halfLenKpc * 2,
          num_samples: 256,
        },
        synthesis: {
          v_min_kms: -controls.velWindow,
          v_max_kms: controls.velWindow,
          num_pixels: 241,
          b_turb_kms: 5.0,
          resolving_power: rActive,
          snr: controls.snr,
          noise_seed: 42,
          run_voigt_fit: false,
        },
        include_samples: false,
        ...(!object.hdf5Path && !object.id.startsWith('native-')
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
        const spectra: IonSpectrum[] = json.spectra.map((s: Record<string, unknown>, idx: number) => {
          const meta = IONS_16[idx];
          const fitObj = s.voigt_fit as { model_flux?: number[]; components?: Array<Record<string, number>> } | null | undefined;
          const fluxLsf = (s.flux_lsf as number[]) ?? (s.voigt_fit as number[]) ?? [];
          return {
            ionId: String(s.name ?? s.ion_id ?? s.ionId ?? meta?.id ?? `ion-${idx}`),
            label: String(s.label ?? meta?.label ?? `Ion ${idx}`),
            band: (s.band ?? meta?.band ?? 'UV') as IonSpectrum['band'],
            wavelengthA: Number(s.lambda_a ?? s.wavelength_a ?? s.wavelengthA ?? meta?.wavelengthA ?? 1215.67),
            velocity: new Float32Array((s.velocity_kms ?? s.velocity) as number[] ?? []),
            intrinsic: new Float32Array((s.flux_true ?? s.intrinsic) as number[] ?? []),
            noisy: new Float32Array((s.flux_observed ?? s.noisy) as number[] ?? []),
            voigtFit: new Float32Array(fitObj?.model_flux ?? fluxLsf),
            logNTotal: Number(s.log10_n_cm2 ?? s.log_n_total ?? s.logNTotal ?? 0),
            ewMilliA: Number(s.ew_angstrom != null ? Number(s.ew_angstrom) * 1000 : (s.ew_ma ?? s.ewMilliA ?? 0)),
            components: (fitObj?.components ?? []).map((c) => ({
              vCenter: Number(c.v_center_kms ?? 0),
              logN: Number(c.log10_n_cm2 ?? 0),
              bDoppler: Number(c.b_kms ?? 15),
            })),
          };
        });
        const latencyMs = Number(json.total_ms ?? json.latency_ms ?? (performance.now() - t0));
        return { spectra, latencyMs, source: engineMode };
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  const spectra = synthesize16IonSpectra(object, ray, controls);
  const latencyMs = Math.max(1.8, performance.now() - t0);
  return { spectra, latencyMs, source: 'synthetic' };
}

/**
 * Multi-component Voigt absorption line synthesizer with instrumental LSF convolution
 * and Gaussian photon noise scaled by S/N.
 */
function synthesize16IonSpectra(
  object: CosmicObject,
  ray: RayGeometry,
  controls: SpectraControls,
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
    const R =
      ion.band === 'UV' ? controls.rUV :
      ion.band === 'EUV' ? controls.rEUV : controls.rXray;

    const sigmaLsfKmS = (cKmS / Math.max(300, R)) / 2.35482;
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

    const intrinsic = new Float32Array(nPix);
    const voigtFit = new Float32Array(nPix);

    // Cross-section constant: sqrt(pi) * e^2 / (m_e * c) = 0.01497 cm^2 Hz
    const lamCm = ion.wavelengthA * 1e-8;

    for (let i = 0; i < nPix; i++) {
      const v = velocity[i];
      let tauInt = 0;
      let tauFit = 0;

      for (const comp of components) {
        const N = Math.pow(10, comp.logN);
        const bEff = comp.bDoppler;
        const bConv = Math.hypot(bEff, sigmaLsfKmS * 1.41421);
        const uInt = (v - comp.vCenter) / bEff;
        const uConv = (v - comp.vCenter) / bConv;

        // Pseudo-Voigt approximation with Lorentzian damping wing
        const aDamp = (ion.gamma * lamCm) / (4 * Math.PI * bEff * 1e5);
        const coreInt = Math.exp(-uInt * uInt);
        const wingInt = aDamp / (Math.sqrt(Math.PI) * (uInt * uInt + 0.55));
        const coreConv = Math.exp(-uConv * uConv);
        const wingConv = (aDamp * 0.85) / (Math.sqrt(Math.PI) * (uConv * uConv + 0.75));

        const tau0 = 0.01497 * ion.fOsc * lamCm * N / (bEff * 1e5);
        const tau0Conv = 0.01497 * ion.fOsc * lamCm * N / (bConv * 1e5);

        tauInt += tau0 * (coreInt + wingInt);
        tauFit += tau0Conv * (coreConv + wingConv);
      }

      intrinsic[i] = Math.exp(-Math.min(40, tauInt));
      voigtFit[i] = Math.exp(-Math.min(40, tauFit));
    }

    // Add realistic Gaussian noise according to S/N
    const noisy = new Float32Array(nPix);
    const sigmaNoise = 1 / Math.max(2, controls.snr);
    let ewKmS = 0;
    for (let i = 0; i < nPix; i++) {
      // Box-Muller
      const u1 = Math.max(1e-6, rng());
      const u2 = rng();
      const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      const flux = voigtFit[i] + g * sigmaNoise * (0.7 + 0.3 * voigtFit[i]);
      noisy[i] = Math.max(-0.15, Math.min(1.35, flux));
      ewKmS += (1 - voigtFit[i]) * dv;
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
