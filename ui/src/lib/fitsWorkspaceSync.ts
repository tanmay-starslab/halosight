import { ionModelLabel } from './ionCubeModel';
import type { MapRenderBody } from './mapRequest';
import type { Volume2DDisplayMode } from './volume2dProjection';
import type { FieldId, RayGeometry, ScaleId } from '../types';
import {
  MAP_2D_FIELDS,
  MAP_2D_FIELD_BY_ID,
  mapStoreFieldTo2DField,
  mapQuantityLabel,
  type Map2DFieldId,
  type Map2DFieldMeta,
} from './fitsFieldMeta';

export {
  MAP_2D_FIELDS,
  MAP_2D_FIELD_BY_ID,
  mapStoreFieldTo2DField,
  mapQuantityLabel,
  type Map2DFieldId,
  type Map2DFieldMeta,
};

export type Map2DAxisId = 'xy' | 'xz' | 'yz';

export interface Map2DAxisMeta {
  id: Map2DAxisId;
  label: string;
  shortLabel: string;
}

export const MAP_2D_AXES: readonly Map2DAxisMeta[] = [
  { id: 'xy', label: 'XY (Face-On)', shortLabel: 'XY' },
  { id: 'xz', label: 'XZ (Edge-On)', shortLabel: 'XZ' },
  { id: 'yz', label: 'YZ (Side)', shortLabel: 'YZ' },
] as const;

const SUPERSCRIPT_MAP: Record<string, string> = {
  '-': '⁻',
  '+': '⁺',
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

/** Format backend unit strings (e.g. `log10(cm^-2)`) into clean Unicode display text. */
export function formatMapUnitUnicode(unit: string): string {
  if (typeof unit !== 'string') return '';
  return unit
    .replace(/\blog10\b/g, 'log₁₀')
    .replace(/\blog_10\b/g, 'log₁₀')
    .replace(/\^([+-]?\d+)/g, (_, exp: string) =>
      exp
        .split('')
        .map((ch) => SUPERSCRIPT_MAP[ch] ?? ch)
        .join(''),
    );
}

const ASCII_UNIT_MAP: Readonly<Record<string, string>> = {
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
  '⁰': '^0',
  '¹': '^1',
  '²': '^2',
  '³': '^3',
  '⁴': '^4',
  '⁵': '^5',
  '⁶': '^6',
  '⁷': '^7',
  '⁸': '^8',
  '⁹': '^9',
  '⁻': '^-',
  '⁺': '^+',
  '☉': 'sun',
  'σ': 'sigma',
  '°': 'deg',
  '×': 'x',
  '−': '-',
  '–': '-',
  '—': '-',
};

/** Convert a display unit string (e.g. `log₁₀(cm⁻²)`) into strict 7-bit ASCII for FITS 4.0 `BUNIT`. */
export function formatMapUnitAscii(unit: string): string {
  if (typeof unit !== 'string') return 'dimensionless';
  let out = '';
  for (const ch of unit) {
    if (Object.prototype.hasOwnProperty.call(ASCII_UNIT_MAP, ch)) {
      out += ASCII_UNIT_MAP[ch];
    } else {
      const code = ch.charCodeAt(0);
      if (code >= 0x20 && code <= 0x7e) {
        out += ch;
      }
    }
  }
  const collapsed = out.replace(/\^\-\^/g, '^-').replace(/\^\+\^/g, '^+').trim();
  return collapsed.length > 0 ? collapsed : 'dimensionless';
}

const ION_SPECIES_TO_STORE_FIELD: Readonly<Record<string, FieldId>> = {
  hi: 'HI',
  mgii: 'MgII',
  civ: 'CIV',
  ovi: 'OVI',
  neviii: 'NeVIII',
  ovii: 'OVII',
  oviii: 'OVIII',
};

/**
 * Map a Spectra ion identifier or label (e.g. `OVI_1032`, `O VI`, `HI_1216`, `MgII`)
 * to the corresponding 3D View / 2D Maps `FieldId`, or `null` if no 3D field matches.
 */
export function mapIonToStoreField(ionCandidate: string): FieldId | null {
  if (typeof ionCandidate !== 'string') return null;
  const raw = ionCandidate.trim();
  if (!raw) return null;
  const primary = raw.split('_')[0].replace(/\s+/g, '').toLowerCase();
  if (Object.prototype.hasOwnProperty.call(ION_SPECIES_TO_STORE_FIELD, primary)) {
    return ION_SPECIES_TO_STORE_FIELD[primary];
  }
  // Handle labels like "O VI 1032" -> "ovi"
  const tokens = raw.split(/\s+/);
  if (tokens.length >= 2) {
    const pair = `${tokens[0]}${tokens[1]}`.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(ION_SPECIES_TO_STORE_FIELD, pair)) {
      return ION_SPECIES_TO_STORE_FIELD[pair];
    }
  }
  return null;
}

/** Map a 2D Maps `Map2DFieldId` to the corresponding 3D volume cube `FieldId`, or `null` if unavailable as a 3D cube. */
export function map2DFieldToVolumeField(field: Map2DFieldId): FieldId | null {
  switch (field) {
    case 'nH':
    case 'HI':
    case 'OVI':
    case 'MgII':
    case 'CIV':
    case 'OVII':
    case 'OVIII':
    case 'T':
    case 'Z':
    case 'Pth':
    case 'K':
      return field;
    default:
      return null;
  }
}

/** Resolve the physical display unit for a volume-derived 2D map given field and `yt` mode. */
export function getVolume2DUnit(field: Map2DFieldId, mode: Volume2DDisplayMode): string {
  const meta = MAP_2D_FIELD_BY_ID[field] ?? MAP_2D_FIELD_BY_ID.nH;
  if (meta.extensive) {
    return mode === 'column' ? 'log₁₀(cm⁻²)' : 'log₁₀(cm⁻³)';
  }
  return meta.unit;
}
export function isMap2DAxisId(raw: string): raw is Map2DAxisId {
  return raw === 'xy' || raw === 'xz' || raw === 'yz';
}

export function isMap2DFieldId(raw: string): raw is Map2DFieldId {
  return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(MAP_2D_FIELD_BY_ID, raw);
}

const ION_2D_FIELD_RE = /^([A-Z][a-z]?)([IVX]+)$/;

/** Return true when a 2D map field identifier is a CLOUDY-dependent ion density/column field. */
export function isIon2DField(field: string): boolean {
  return typeof field === 'string' && ION_2D_FIELD_RE.test(field);
}

/** Format an honest ionization-grid / H I provenance tag for 2D ion maps and hosted cubes. */
export function formatIon2DProvenanceTag(
  field: string,
  model?: string,
  hiSource?: string,
  hostedCube = false,
): string {
  if (!isIon2DField(field)) return '';
  if (!hostedCube && field === 'HI' && hiSource === 'snapshot_x_HI') {
    return 'snapshot x(H I)';
  }
  if (hostedCube) {
    const label = ionModelLabel(model);
    return label ? `Hosted ${label}` : 'Hosted, ion model not recorded';
  }
  if (model === 'c23-fg20') return 'CLOUDY c23.01 FG20';
  return model === 'c17-fg11' ? 'CLOUDY c17.03 FG11' : '';
}

/** Build a `POST /api/maps/render` request body for the live 2D Maps workspace. */
export function buildLive2DMapRequest(
  fieldId: Map2DFieldId,
  axis: Map2DAxisId,
  scale?: ScaleId,
  nPix = 256,
  widthRvir = 2.0,
  isLocalSnapshot = false,
  ytMode?: Volume2DDisplayMode,
  model?: string,
  deposition?: MapRenderBody['deposition'],
  maxPix = 512,
): MapRenderBody {
  const meta =
    isMap2DFieldId(fieldId) ? MAP_2D_FIELD_BY_ID[fieldId] : MAP_2D_FIELD_BY_ID.nH;
  const safeAxis: Map2DAxisId = isMap2DAxisId(axis) ? axis : 'xy';
  const safeMaxPix = Number.isFinite(maxPix) ? Math.max(16, Math.round(maxPix)) : 512;
  const safeNPix = Number.isFinite(nPix)
    ? Math.min(safeMaxPix, Math.max(16, Math.round(nPix)))
    : Math.min(safeMaxPix, 256);
  const safeWidthRvir = Number.isFinite(widthRvir)
    ? Math.min(20, Math.max(0.05, widthRvir))
    : 2.0;
  const trimmedModel = typeof model === 'string' ? model.trim() : '';
  const demoScale = !isLocalSnapshot && scale ? (scale === 'ICM' ? 'icm' : 'cgm') : undefined;
  let method: MapRenderBody['method'] = meta.extensive ? 'column' : 'weighted';
  if (ytMode === 'slice') {
    method = 'slice';
  } else if (ytMode === 'density_weighted') {
    method = 'weighted';
  } else if (ytMode === 'max') {
    method = 'maxip';
  } else if (ytMode === 'column') {
    method = meta.extensive ? 'column' : 'weighted';
  }
  return {
    field: meta.id,
    method,
    weight: 'mass',
    view: safeAxis,
    width_rvir: safeWidthRvir,
    n_pix: safeNPix,
    ...(deposition && deposition !== 'fast' && method !== 'maxip' ? { deposition } : {}),
    ...(scale ? { scale } : {}),
    ...(demoScale ? { demo_scale: demoScale } : {}),
    ...(trimmedModel ? { model: trimmedModel } : {}),
  };
}

export interface BackendMapIdentity {
  displayObjectName: string;
  dataSource: 'live-backend' | 'backend-demo';
  snapshotName: string | null;
}

/**
 * Resolve truthful object labeling and data-source provenance for a `/api/maps/render` response.
 * Prevents a built-in CGM/ICM demo snapshot (or a previously loaded local HDF5 snapshot) from
 * being mislabeled as an unrelated catalog galaxy.
 */
export function resolveBackendMapIdentity(
  obj: { id: string; name: string; hdf5Path?: string },
  respSnapshotName: string | undefined,
  isLocalSnapshot: boolean,
): BackendMapIdentity {
  const rawObjName = typeof obj?.name === 'string' ? obj.name : '';
  const rawObjId = typeof obj?.id === 'string' ? obj.id : '';
  const normObjName = rawObjName.trim().toLowerCase();
  const normObjId = rawObjId.trim().toLowerCase();
  const fallbackObjName =
    rawObjName.trim().length > 0
      ? rawObjName
      : rawObjId.trim().length > 0
        ? rawObjId.trim()
        : 'Unknown Object';
  const snapName =
    typeof respSnapshotName === 'string' && respSnapshotName.trim().length > 0
      ? respSnapshotName.trim()
      : null;
  const normSnap = snapName?.toLowerCase() ?? '';
  const isDemoSnapshot = normSnap.startsWith('demo-');
  if (isLocalSnapshot && !isDemoSnapshot) {
    return {
      displayObjectName: snapName ?? fallbackObjName,
      dataSource: 'live-backend',
      snapshotName: snapName,
    };
  }
  const matchesObj =
    normSnap.length > 0 &&
    !isDemoSnapshot &&
    ((normObjName.length > 0 && normSnap === normObjName) ||
      (normObjId.length > 0 && normSnap === normObjId));
  if (matchesObj) {
    return {
      displayObjectName: fallbackObjName,
      dataSource: 'live-backend',
      snapshotName: snapName,
    };
  }
  return {
    displayObjectName: snapName ? `${snapName} (Demo)` : `${fallbackObjName} (Backend Demo)`,
    dataSource: 'backend-demo',
    snapshotName: snapName,
  };
}

export interface ProjectedRay2D {
  /** Normalized horizontal coordinate relative to map half-extent (may exceed [-1, 1] if off-map). */
  nx: number;
  /** Normalized vertical coordinate relative to map half-extent (may exceed [-1, 1] if off-map). */
  ny: number;
  /** Normalized 3D impact-parameter radius (`bKpc / mapHalfExtentKpc`). */
  bNorm: number;
  /** Normalized 2D projected impact-parameter radius (`hypot(nx, ny)`). */
  bProjNorm: number;
  /** Projected 2D ray direction `(dirX, dirY)` on the active plane. */
  dirX: number;
  dirY: number;
  /** Projected 2D ray entry point at `-extentRatio` along the 3D ray. */
  startNx: number;
  startNy: number;
  /** Projected 2D ray exit point at `+extentRatio` along the 3D ray. */
  endNx: number;
  endNy: number;
  /** True when `(nx, ny)` falls within `[-1, 1] x [-1, 1]` of the rendered map. */
  inBounds: boolean;
}

/**
 * Project the active 3D sightline's orthogonal impact point and 3D ray trajectory onto the active
 * 2D projection plane. Uses the exact same ray direction and orthogonal impact vector `(px, py, pz)`
 * as `api/client.ts`, scaled by physical `bKpc = impactB * objectHalfBoxKpc` and normalized by
 * `mapHalfExtentKpc`.
 */
export function projectRayTo2DMap(
  ray: RayGeometry,
  axis: Map2DAxisId,
  objectHalfBoxKpc?: number,
  mapHalfExtentKpc?: number,
): ProjectedRay2D {
  const rawImpact = ray?.impactB;
  const rawAz = ray?.azimuthDeg;
  const rawInc = ray?.inclinationDeg;
  const impactFrac = Math.max(0, Math.min(0.95, Number.isFinite(rawImpact) ? rawImpact : 0));
  const phi = ((Number.isFinite(rawAz) ? rawAz : 0) * Math.PI) / 180;
  const theta = ((Number.isFinite(rawInc) ? rawInc : 60) * Math.PI) / 180;

  const dx = Math.sin(theta) * Math.cos(phi);
  const dy = Math.cos(theta);
  const dz = Math.sin(theta) * Math.sin(phi);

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

  const rawRatio =
    objectHalfBoxKpc !== undefined &&
    mapHalfExtentKpc !== undefined &&
    Number.isFinite(objectHalfBoxKpc) &&
    objectHalfBoxKpc > 0 &&
    Number.isFinite(mapHalfExtentKpc) &&
    mapHalfExtentKpc > 0
      ? objectHalfBoxKpc / mapHalfExtentKpc
      : 1;
  const extentRatio = Number.isFinite(rawRatio) && rawRatio > 0 ? rawRatio : 1;
  const bNorm = impactFrac * extentRatio;

  const bx = px * bNorm;
  const by = py * bNorm;
  const bz = pz * bNorm;

  const nx = axis === 'yz' ? by : bx;
  const ny = axis === 'xy' ? by : bz;
  const bProjNorm = Math.hypot(nx, ny);
  const dirX = axis === 'yz' ? dy : dx;
  const dirY = axis === 'xy' ? dy : dz;
  const startNx = nx - dirX * extentRatio;
  const startNy = ny - dirY * extentRatio;
  const endNx = nx + dirX * extentRatio;
  const endNy = ny + dirY * extentRatio;
  const inBounds = Math.abs(nx) <= 1 && Math.abs(ny) <= 1;

  return {
    nx,
    ny,
    bNorm,
    bProjNorm,
    dirX,
    dirY,
    startNx,
    startNy,
    endNx,
    endNy,
    inBounds,
  };
}

export type Map2DDataSource =
  | 'volume-cube'
  | 'live-backend'
  | 'backend-demo'
  | 'procedural-fallback'
  | 'local-fits';

export interface Live2DSyncSnapshot {
  syncWith3D: boolean;
  axis: Map2DAxisId;
  field: Map2DFieldId;
  loadedFitsPath: string | null;
  dataSource: Map2DDataSource;
  unsyncedStoreField: FieldId | null;
}

const VALID_MAP_DATA_SOURCES: ReadonlySet<string> = new Set<Map2DDataSource>([
  'volume-cube',
  'live-backend',
  'backend-demo',
  'procedural-fallback',
  'local-fits',
]);

/**
 * Pure state machine governing Live 3D Sync, projection axis/field selection,
 * and returning from a local FITS file back to live 3D projection in `FitsWorkspace`.
 */
export class Live2DSyncController {
  private syncWith3D = true;
  private axis: Map2DAxisId = 'xy';
  private field: Map2DFieldId;
  private loadedFitsPath: string | null = null;
  private dataSource: Map2DDataSource = 'procedural-fallback';
  /** 3D field with no 2D map while synced: the 2D field is kept and the sync pill says so. */
  private unsyncedStoreField: FieldId | null = null;
  private requestSeq = 0;
  private disposed = false;
  private readonly listeners = new Set<(snapshot: Live2DSyncSnapshot) => void>();

  constructor(initialField: FieldId = 'OVI', initialAxis: Map2DAxisId = 'xy') {
    const mapped = typeof initialField === 'string' ? mapStoreFieldTo2DField(initialField) : null;
    this.field = mapped ?? 'OVI';
    this.unsyncedStoreField =
      mapped ? null : typeof initialField === 'string' && initialField.length > 0 ? initialField : null;
    this.axis = isMap2DAxisId(initialAxis) ? initialAxis : 'xy';
  }

  getSnapshot(): Live2DSyncSnapshot {
    return {
      syncWith3D: this.syncWith3D,
      axis: this.axis,
      field: this.field,
      loadedFitsPath: this.loadedFitsPath,
      dataSource: this.dataSource,
      unsyncedStoreField: this.unsyncedStoreField,
    };
  }

  isLiveSynced(): boolean {
    return this.syncWith3D && this.loadedFitsPath === null;
  }

  /** Allocate a monotonic request token for stale async response guards (returns 0 once disposed). */
  beginRequest(): number {
    if (this.disposed) return 0;
    this.requestSeq += 1;
    return this.requestSeq;
  }

  /** Return true only if `token` matches the latest request and this controller has not been disposed. */
  isRequestCurrent(token: number): boolean {
    return (
      !this.disposed &&
      typeof token === 'number' &&
      Number.isSafeInteger(token) &&
      token > 0 &&
      token === this.requestSeq
    );
  }

  /** Invalidate all in-flight async requests without changing axis, field, or sync mode. */
  invalidateRequests(): void {
    if (this.disposed) return;
    this.requestSeq += 1;
  }

  /** Subscribe to snapshot transitions; returns an idempotent unsubscribe function. */
  subscribe(listener: (snapshot: Live2DSyncSnapshot) => void): () => void {
    if (this.disposed || typeof listener !== 'function') {
      return () => {};
    }
    this.listeners.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.listeners.delete(listener);
    };
  }

  /** Invalidate pending async tokens and release all subscribers permanently. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.requestSeq += 1;
    this.listeners.clear();
  }

  setDataSource(source: Map2DDataSource): void {
    if (this.disposed) return;
    if (typeof source !== 'string' || !VALID_MAP_DATA_SOURCES.has(source)) return;
    if (this.dataSource === source) return;
    this.dataSource = source;
    this.emit();
  }

  onFitsLoaded(path: string): void {
    if (this.disposed) return;
    if (typeof path !== 'string' || path.trim().length === 0) return;
    this.loadedFitsPath = path;
    this.syncWith3D = false;
    this.dataSource = 'local-fits';
    this.requestSeq += 1;
    this.emit();
  }

  setAxis(nextAxis: Map2DAxisId): { changed: boolean; returnedFromFits: boolean; shouldFetch: boolean } {
    if (this.disposed || !isMap2DAxisId(nextAxis)) {
      return { changed: false, returnedFromFits: false, shouldFetch: false };
    }
    const returnedFromFits = this.loadedFitsPath !== null;
    const changed = this.axis !== nextAxis || returnedFromFits;
    this.axis = nextAxis;
    if (returnedFromFits) {
      this.loadedFitsPath = null;
      this.syncWith3D = true;
    }
    if (changed) {
      this.requestSeq += 1;
      this.emit();
    }
    return {
      changed,
      returnedFromFits,
      shouldFetch: changed,
    };
  }

  setField(nextField: Map2DFieldId): { changed: boolean; returnedFromFits: boolean; shouldFetch: boolean } {
    if (this.disposed || !isMap2DFieldId(nextField)) {
      return { changed: false, returnedFromFits: false, shouldFetch: false };
    }
    const returnedFromFits = this.loadedFitsPath !== null;
    const changed = this.field !== nextField || returnedFromFits;
    this.field = nextField;
    if (returnedFromFits) {
      this.loadedFitsPath = null;
      this.syncWith3D = true;
    }
    if (changed) {
      this.requestSeq += 1;
      this.emit();
    }
    return {
      changed,
      returnedFromFits,
      shouldFetch: changed,
    };
  }

  toggleSyncWith3D(currentStoreField?: FieldId): {
    syncWith3D: boolean;
    returnedFromFits: boolean;
    shouldFetch: boolean;
  } {
    if (this.disposed) {
      return {
        syncWith3D: this.syncWith3D,
        returnedFromFits: false,
        shouldFetch: false,
      };
    }
    if (this.loadedFitsPath !== null) {
      this.loadedFitsPath = null;
      this.syncWith3D = true;
      if (typeof currentStoreField === 'string' && currentStoreField.length > 0) {
        this.adoptStoreField(currentStoreField);
      }
      this.requestSeq += 1;
      this.emit();
      return {
        syncWith3D: true,
        returnedFromFits: true,
        shouldFetch: true,
      };
    }

    this.syncWith3D = !this.syncWith3D;
    if (this.syncWith3D && typeof currentStoreField === 'string' && currentStoreField.length > 0) {
      this.adoptStoreField(currentStoreField);
    }
    this.requestSeq += 1;
    this.emit();
    return {
      syncWith3D: this.syncWith3D,
      returnedFromFits: false,
      shouldFetch: this.syncWith3D,
    };
  }

  onStoreFieldChanged(nextStoreField: FieldId): { changed: boolean; shouldFetch: boolean } {
    if (this.disposed || !this.isLiveSynced() || typeof nextStoreField !== 'string' || nextStoreField.length === 0) {
      return { changed: false, shouldFetch: false };
    }
    const prev = this.field;
    const prevUnsynced = this.unsyncedStoreField;
    this.adoptStoreField(nextStoreField);
    if (this.field === prev) {
      if (this.unsyncedStoreField !== prevUnsynced) this.emit();
      return { changed: false, shouldFetch: false };
    }
    this.requestSeq += 1;
    this.emit();
    return { changed: true, shouldFetch: true };
  }

  private adoptStoreField(storeField: FieldId): void {
    const mapped = mapStoreFieldTo2DField(storeField);
    this.unsyncedStoreField = mapped ? null : storeField;
    if (mapped) this.field = mapped;
  }

  private emit(): void {
    if (this.disposed || this.listeners.size === 0) return;
    const snapshot = this.getSnapshot();
    for (const listener of Array.from(this.listeners)) {
      if (this.disposed || !this.listeners.has(listener)) continue;
      try {
        listener(snapshot);
      } catch (err) {
        console.debug('Live2DSyncController listener failed', err);
      }
    }
  }
}

/** Map fields that decide the sky WCS of a direct `POST /api/export/fits-2d`. */
export interface DirectFitsSkyInput {
  projectionAxis?: string;
  raDeg?: number;
  decDeg?: number;
  halfExtentKpc?: number;
  redshift?: number;
  distanceMpc?: number;
  wcs?: {
    projection?: string;
    crpix1?: number;
    crpix2?: number;
    cdelt1?: number;
    cdelt2?: number;
    cd1_1?: number;
    cd1_2?: number;
    cd2_1?: number;
    cd2_2?: number;
    pc1_1?: number;
    pc1_2?: number;
    pc2_1?: number;
    pc2_2?: number;
    crota2?: number;
  };
}

function resolveSourceCdMatrix(
  wcs: DirectFitsSkyInput['wcs'],
): [number, number, number, number] | undefined {
  if (!wcs || typeof wcs !== 'object') return undefined;
  const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const badDefined = (v: unknown): boolean => v !== undefined && !fin(v);
  if (
    badDefined(wcs.cd1_1) ||
    badDefined(wcs.cd1_2) ||
    badDefined(wcs.cd2_1) ||
    badDefined(wcs.cd2_2)
  ) {
    return undefined;
  }
  const hasCd =
    fin(wcs.cd1_1) || fin(wcs.cd1_2) || fin(wcs.cd2_1) || fin(wcs.cd2_2);
  let cd: [number, number, number, number];
  if (hasCd) {
    cd = [wcs.cd1_1 ?? 0, wcs.cd1_2 ?? 0, wcs.cd2_1 ?? 0, wcs.cd2_2 ?? 0];
  } else if (fin(wcs.cdelt1) && fin(wcs.cdelt2) && wcs.cdelt1 !== 0 && wcs.cdelt2 !== 0) {
    if (
      badDefined(wcs.pc1_1) ||
      badDefined(wcs.pc1_2) ||
      badDefined(wcs.pc2_1) ||
      badDefined(wcs.pc2_2)
    ) {
      return undefined;
    }
    const hasPc =
      fin(wcs.pc1_1) || fin(wcs.pc1_2) || fin(wcs.pc2_1) || fin(wcs.pc2_2);
    if (hasPc) {
      cd = [
        wcs.cdelt1 * (wcs.pc1_1 ?? 1),
        wcs.cdelt1 * (wcs.pc1_2 ?? 0),
        wcs.cdelt2 * (wcs.pc2_1 ?? 0),
        wcs.cdelt2 * (wcs.pc2_2 ?? 1),
      ];
    } else if (wcs.crota2 !== undefined) {
      if (!fin(wcs.crota2)) return undefined;
      if (wcs.crota2 !== 0) {
        const rho = (wcs.crota2 * Math.PI) / 180;
        const c = Math.cos(rho);
        const s = Math.sin(rho);
        cd = [wcs.cdelt1 * c, -wcs.cdelt2 * s, wcs.cdelt1 * s, wcs.cdelt2 * c];
      } else {
        cd = [wcs.cdelt1, 0, 0, wcs.cdelt2];
      }
    } else {
      cd = [wcs.cdelt1, 0, 0, wcs.cdelt2];
    }
  } else {
    return undefined;
  }
  if (!cd.every((v) => Number.isFinite(v))) return undefined;
  const det = cd[0] * cd[3] - cd[1] * cd[2];
  if (!Number.isFinite(det) || det === 0) return undefined;
  return cd;
}

/**
 * RA/Dec go out only with a stated angular scale (the server refuses a sky WCS without one):
 * the loaded image's own CD/PC/CROTA2/CDELT linear transform (plus CRPIX), else an extent plus
 * z > 1e-4 or a fallback distance. Otherwise nothing is sent and the export keeps the kpc WCS.
 */
export function directFitsSkyFields(map: DirectFitsSkyInput): {
  ra_deg?: number;
  dec_deg?: number;
  crpix?: [number, number];
  cd_deg?: [number, number, number, number];
  cdelt_deg?: [number, number];
  wcs_projection?: string;
  ra_increases_with_x: boolean;
} {
  if (!map || typeof map !== 'object') return { ra_increases_with_x: true };
  const wcs = map.wcs && typeof map.wcs === 'object' ? map.wcs : undefined;
  const pos = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const srcCd = resolveSourceCdMatrix(wcs);
  const rotated = srcCd !== undefined && (srcCd[1] !== 0 || srcCd[2] !== 0);
  const srcScale =
    srcCd !== undefined && !rotated ? ([srcCd[0], srcCd[3]] as [number, number]) : undefined;
  const statedScale =
    srcCd !== undefined ||
    (pos(map.halfExtentKpc) && (pos(map.distanceMpc) || (pos(map.redshift) && map.redshift > 1e-4)));
  const hasProjectionAxis =
    typeof map.projectionAxis === 'string'
      ? map.projectionAxis.trim().length > 0
      : Boolean(map.projectionAxis);
  const sky =
    !hasProjectionAxis && Number.isFinite(map.raDeg) && Number.isFinite(map.decDeg) && statedScale;
  if (!sky) return { ra_increases_with_x: true };
  const crpix =
    typeof wcs?.crpix1 === 'number' &&
    typeof wcs?.crpix2 === 'number' &&
    Number.isFinite(wcs.crpix1) &&
    Number.isFinite(wcs.crpix2)
      ? ([wcs.crpix1, wcs.crpix2] as [number, number])
      : undefined;
  // Source images carry their own parity via cd_deg / cdelt_deg; simulated 2D maps without a
  // source WCS use the +los receding (observer at -los) right-handed camera convention (CDELT1 > 0).
  const raIncreasesWithX =
    srcCd !== undefined ? srcCd[0] * srcCd[3] - srcCd[1] * srcCd[2] > 0 : true;
  const out: {
    ra_deg?: number;
    dec_deg?: number;
    crpix?: [number, number];
    cd_deg?: [number, number, number, number];
    cdelt_deg?: [number, number];
    wcs_projection?: string;
    ra_increases_with_x: boolean;
  } = {
    ra_deg: map.raDeg,
    dec_deg: map.decDeg,
    ra_increases_with_x: raIncreasesWithX,
  };
  if (crpix !== undefined) out.crpix = crpix;
  if (rotated && srcCd !== undefined) {
    out.cd_deg = srcCd;
  } else if (srcScale !== undefined) {
    out.cdelt_deg = srcScale;
  }
  const proj = typeof wcs?.projection === 'string' ? wcs.projection.trim().toUpperCase() : '';
  if (proj) out.wcs_projection = proj;
  return out;
}
