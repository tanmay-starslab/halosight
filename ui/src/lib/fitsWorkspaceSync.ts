import type { MapRenderBody } from './mapRequest';
import type { FieldId, RayGeometry, ScaleId } from '../types';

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

export type Map2DFieldId =
  | 'nH'
  | 'HI'
  | 'OVI'
  | 'MgII'
  | 'CIV'
  | 'OVII'
  | 'OVIII'
  | 'T'
  | 'Z'
  | 'Pth'
  | 'K'
  | 'vel_los'
  | 'velsigma_los';

export interface Map2DFieldMeta {
  id: Map2DFieldId;
  label: string;
  unit: string;
  extensive: boolean;
  signed?: boolean;
}

export const MAP_2D_FIELDS: readonly Map2DFieldMeta[] = [
  { id: 'nH', label: 'Gas Surface Density', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'HI', label: 'H I Column', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'OVI', label: 'O VI Column', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'MgII', label: 'Mg II Column', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'CIV', label: 'C IV Column', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'OVII', label: 'O VII (X-Ray)', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'OVIII', label: 'O VIII (X-Ray)', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'T', label: 'Temperature', unit: 'log₁₀(K)', extensive: false },
  { id: 'Z', label: 'Metallicity', unit: 'log₁₀(Z/Z☉)', extensive: false },
  { id: 'Pth', label: 'Thermal Pressure', unit: 'log₁₀(K cm⁻³)', extensive: false },
  { id: 'K', label: 'Gas Entropy', unit: 'log₁₀(K cm²)', extensive: false },
  { id: 'vel_los', label: 'Velocity LOS', unit: 'km/s', extensive: false, signed: true },
  { id: 'velsigma_los', label: 'LOS Dispersion', unit: 'km/s', extensive: false },
] as const;

export const MAP_2D_FIELD_BY_ID: Readonly<Record<Map2DFieldId, Map2DFieldMeta>> =
  MAP_2D_FIELDS.reduce(
    (acc, item) => {
      acc[item.id] = item;
      return acc;
    },
    {} as Record<Map2DFieldId, Map2DFieldMeta>,
  );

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

/** Map a 3D View `FieldId` to the closest supported backend 2D projection field. */
export function mapStoreFieldTo2DField(field: FieldId): Map2DFieldId {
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
    case 'EM':
      return 'OVII';
    case 'tcool':
      return 'T';
    case 'Mach':
      return 'velsigma_los';
    case 'NeVIII':
      return 'OVI';
    default:
      return 'nH';
  }
}

export function isMap2DAxisId(raw: string): raw is Map2DAxisId {
  return raw === 'xy' || raw === 'xz' || raw === 'yz';
}

export function isMap2DFieldId(raw: string): raw is Map2DFieldId {
  return Object.prototype.hasOwnProperty.call(MAP_2D_FIELD_BY_ID, raw);
}

/** Build a `POST /api/maps/render` request body for the live 2D Maps workspace. */
export function buildLive2DMapRequest(
  fieldId: Map2DFieldId,
  axis: Map2DAxisId,
  scale?: ScaleId,
  nPix = 256,
  widthRvir = 2.0,
): MapRenderBody {
  const meta = MAP_2D_FIELD_BY_ID[fieldId] ?? MAP_2D_FIELD_BY_ID.nH;
  return {
    field: meta.id,
    method: meta.extensive ? 'column' : 'weighted',
    weight: 'mass',
    view: axis,
    width_rvir: Math.min(20, Math.max(0.05, widthRvir)),
    n_pix: Math.min(512, Math.max(32, Math.round(nPix))),
    ...(scale ? { scale } : {}),
  };
}

/**
 * Project the active 3D sightline geometry onto the active 2D projection plane.
 * Returns normalized coordinates `(nx, ny)` in `[-1, 1]` relative to map half-extent.
 */
export function projectRayTo2DMap(
  ray: RayGeometry,
  axis: Map2DAxisId,
): { nx: number; ny: number; bNorm: number } {
  const bNorm = Math.max(0, Math.min(0.95, Number.isFinite(ray.impactB) ? ray.impactB : 0));
  const az = ((Number.isFinite(ray.azimuthDeg) ? ray.azimuthDeg : 0) * Math.PI) / 180;
  const inc = ((Number.isFinite(ray.inclinationDeg) ? ray.inclinationDeg : 60) * Math.PI) / 180;

  if (axis === 'xy') {
    return {
      nx: bNorm * Math.cos(az),
      ny: bNorm * Math.sin(az),
      bNorm,
    };
  }
  if (axis === 'xz') {
    return {
      nx: bNorm * Math.cos(az),
      ny: bNorm * Math.sin(az) * Math.sin(inc),
      bNorm,
    };
  }
  return {
    nx: bNorm * Math.sin(az) * Math.cos(inc),
    ny: bNorm * Math.sin(az) * Math.sin(inc),
    bNorm,
  };
}

export type Map2DDataSource = 'live-backend' | 'procedural-fallback' | 'local-fits';

export interface Live2DSyncSnapshot {
  syncWith3D: boolean;
  axis: Map2DAxisId;
  field: Map2DFieldId;
  loadedFitsPath: string | null;
  dataSource: Map2DDataSource;
}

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

  constructor(initialField: FieldId = 'OVI', initialAxis: Map2DAxisId = 'xy') {
    this.field = mapStoreFieldTo2DField(initialField);
    this.axis = initialAxis;
  }

  getSnapshot(): Live2DSyncSnapshot {
    return {
      syncWith3D: this.syncWith3D,
      axis: this.axis,
      field: this.field,
      loadedFitsPath: this.loadedFitsPath,
      dataSource: this.dataSource,
    };
  }

  isLiveSynced(): boolean {
    return this.syncWith3D && this.loadedFitsPath === null;
  }

  setDataSource(source: Map2DDataSource): void {
    this.dataSource = source;
  }

  onFitsLoaded(path: string): void {
    this.loadedFitsPath = path;
    this.syncWith3D = false;
    this.dataSource = 'local-fits';
  }

  setAxis(nextAxis: Map2DAxisId): { changed: boolean; returnedFromFits: boolean; shouldFetch: boolean } {
    const returnedFromFits = this.loadedFitsPath !== null;
    const changed = this.axis !== nextAxis || returnedFromFits;
    this.axis = nextAxis;
    if (returnedFromFits) {
      this.loadedFitsPath = null;
      this.syncWith3D = true;
    }
    return {
      changed,
      returnedFromFits,
      shouldFetch: changed,
    };
  }

  setField(nextField: Map2DFieldId): { changed: boolean; returnedFromFits: boolean; shouldFetch: boolean } {
    const returnedFromFits = this.loadedFitsPath !== null;
    const changed = this.field !== nextField || returnedFromFits;
    this.field = nextField;
    if (returnedFromFits) {
      this.loadedFitsPath = null;
      this.syncWith3D = true;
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
    if (this.loadedFitsPath !== null) {
      this.loadedFitsPath = null;
      this.syncWith3D = true;
      if (currentStoreField) {
        this.field = mapStoreFieldTo2DField(currentStoreField);
      }
      return {
        syncWith3D: true,
        returnedFromFits: true,
        shouldFetch: true,
      };
    }

    this.syncWith3D = !this.syncWith3D;
    if (this.syncWith3D && currentStoreField) {
      this.field = mapStoreFieldTo2DField(currentStoreField);
    }
    return {
      syncWith3D: this.syncWith3D,
      returnedFromFits: false,
      shouldFetch: this.syncWith3D,
    };
  }

  onStoreFieldChanged(nextStoreField: FieldId): { changed: boolean; shouldFetch: boolean } {
    if (!this.isLiveSynced()) {
      return { changed: false, shouldFetch: false };
    }
    const mapped = mapStoreFieldTo2DField(nextStoreField);
    if (mapped === this.field) {
      return { changed: false, shouldFetch: false };
    }
    this.field = mapped;
    return { changed: true, shouldFetch: true };
  }
}
