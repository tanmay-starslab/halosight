import type { CatalogSortId, CosmicObject, ScaleId } from '../types';

export type MassBandId = 'ALL' | 'low' | 'mid' | 'high';
export type RedshiftBandId = 'ALL' | 'z0' | 'mid-z' | 'high-z';

export interface ObjectFilterCriteria {
  scale: ScaleId;
  suiteFilter: string;
  searchQuery: string;
  massBand: MassBandId;
  redshiftBand?: RedshiftBandId;
  sortBy: CatalogSortId;
  favoritesOnly?: boolean;
  favorites?: ReadonlySet<string>;
}

export interface MassBandOption {
  id: MassBandId;
  label: string;
}

export const SAVED_SUITE_FILTER = 'SAVED';
export const FAVORITES_DATA_SUITE = '__favorites__';

export function isFavoritesFilter(value: string): boolean {
  return value === SAVED_SUITE_FILTER || value === FAVORITES_DATA_SUITE;
}

/** Mass filters and mass sorts apply only to halo-centred scales; ISM/IGM entries are simulation boxes. */
export function scaleHasMass(scale: ScaleId): boolean {
  return scale === 'CGM' || scale === 'ICM';
}

/** R_200c [kpc, whatever `unit` says] of a halo; NaN when not known: an ISM or IGM box carries half its side there. */
export function objectR200cKpc(obj: Pick<CosmicObject, 'scale' | 'r200c'>): number {
  const r = obj.r200c ?? NaN;
  return scaleHasMass(obj.scale) && r > 0 ? r : NaN;
}

/**
 * Canonical mass metric used for sorting and mass-band filtering.
 * ICM clusters sort/filter by M_200c; galaxies by M_* (falling back to M_200c).
 * NaN when the object has no mass (local snapshots); a box size is never read as a mass.
 */
export function objectMassMetric(obj: CosmicObject): number {
  if (!obj) return Number.NaN;
  const primary = obj.scale === 'ICM' ? obj.m200c : obj.mstar;
  const secondary = obj.scale === 'ICM' ? obj.mstar : obj.m200c;
  if (typeof primary === 'number' && Number.isFinite(primary)) return primary;
  if (typeof secondary === 'number' && Number.isFinite(secondary)) return secondary;
  return Number.NaN;
}

/**
 * Returns log10(mass / Msun) for mass-band classification, or NaN if non-positive or non-finite.
 */
export function objectLogMass(obj: CosmicObject): number {
  const m = objectMassMetric(obj);
  return Number.isFinite(m) && m > 0 ? Math.log10(m) : Number.NaN;
}

/**
 * Scale-aware log10(M / Msun) thresholds separating low / mid / high mass bands.
 */
export function massBandThresholds(scale: ScaleId): { lowMax: number; midMax: number } {
  switch (scale) {
    case 'ISM':
    case 'IGM':
      return { lowMax: Number.NaN, midMax: Number.NaN };
    case 'CGM':
      return { lowMax: 9.5, midMax: 11.0 };
    case 'ICM':
      return { lowMax: 14.0, midMax: 14.7 };
    default:
      return { lowMax: Number.NaN, midMax: Number.NaN };
  }
}

export function getMassBandOptions(scale: ScaleId): MassBandOption[] {
  switch (scale) {
    case 'ISM':
    case 'IGM':
      return [{ id: 'ALL', label: 'All Masses' }];
    case 'CGM':
      return [
        { id: 'ALL', label: 'All Masses' },
        { id: 'low', label: 'Dwarf (< 9.5)' },
        { id: 'mid', label: 'L* (9.5–11.0)' },
        { id: 'high', label: 'Massive (≥ 11.0)' },
      ];
    case 'ICM':
      return [
        { id: 'ALL', label: 'All Masses' },
        { id: 'low', label: 'Group (< 14.0)' },
        { id: 'mid', label: 'Cluster (14.0–14.7)' },
        { id: 'high', label: 'Rich (≥ 14.7)' },
      ];
    default:
      return [{ id: 'ALL', label: 'All Masses' }];
  }
}

export function matchesMassBand(obj: CosmicObject, band: MassBandId): boolean {
  if (band === 'ALL') return true;
  if (band !== 'low' && band !== 'mid' && band !== 'high') return false;
  if (!obj || !scaleHasMass(obj.scale)) return false;
  const logM = objectLogMass(obj);
  if (!Number.isFinite(logM)) return false;
  const { lowMax, midMax } = massBandThresholds(obj.scale);
  if (!Number.isFinite(lowMax) || !Number.isFinite(midMax) || lowMax > midMax) return false;
  if (band === 'low') return logM < lowMax;
  if (band === 'mid') return logM >= lowMax && logM < midMax;
  return logM >= midMax;
}

export function matchesRedshiftBand(obj: CosmicObject, band: RedshiftBandId): boolean {
  if (band === 'ALL') return true;
  if (band !== 'z0' && band !== 'mid-z' && band !== 'high-z') return false;
  if (!obj) return false;
  const z = Number.isFinite(obj.redshift) ? obj.redshift : 0;
  if (band === 'z0') return z < 0.1;
  if (band === 'mid-z') return z >= 0.1 && z < 1.0;
  return z >= 1.0;
}

export function canonicalSuiteKey(suite: string): string {
  const s = typeof suite === 'string' ? suite : '';
  return s.startsWith('CAMELS') ? 'CAMELS' : s;
}

export function shortSuiteLabel(suite: string): string {
  const s = typeof suite === 'string' ? suite : '';
  // Real ISM bundle suites: registry suite strings are long, the rail shows the family.
  if (s.startsWith('TheWell-supernova')) return 'The Well SN';
  if (s.startsWith('TheWell-turbulence')) return 'The Well TGC';
  if (s.startsWith('WibkingKrumholz2023-GIZMO-')) return s.endsWith('-MHD') ? 'Wibking MHD' : 'Wibking hydro';
  if (s.startsWith('CosmicGrainII')) return 'CosmicGrain II';
  if (s.startsWith('Dhandha2024-AREPO-')) return `Dhandha ${s.slice(-3)}`;
  if (s.startsWith('CAMELS')) return 'CAMELS';
  // DREAMS-CDM_SB5 reads as 'DREAMS CDM SB5' in the suites menu.
  if (s.startsWith('DREAMS-')) return s.replace(/[-_]/g, ' ');
  return s.length > 18 ? `${s.slice(0, 17)}…` : s;
}

/**
 * Returns suite keys sorted by descending object count within the provided pool.
 */
export function collectSuiteKeys(objects: readonly CosmicObject[]): string[] {
  const suiteCounts = new Map<string, number>();
  for (const obj of objects) {
    if (!obj) continue;
    const key = canonicalSuiteKey(obj.suite);
    if (!key || !key.trim()) continue;
    suiteCounts.set(key, (suiteCounts.get(key) ?? 0) + 1);
  }
  return Array.from(suiteCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k]) => k);
}

export interface ControlRule {
  enabled: boolean;
  /** Tooltip text explaining why the control does not apply; empty when enabled. */
  reason: string;
}

export interface PickerControlRules {
  massFilter: ControlRule;
  massSort: ControlRule;
  redshiftSort: ControlRule;
  suiteFilter: ControlRule;
  savedToggle: ControlRule;
}

export interface PickerRuleInput {
  scale: ScaleId;
  isSavedMode: boolean;
  savedCount: number;
  /** Number of distinct redshifts in the pool being listed. */
  distinctRedshifts: number;
}

const ON: ControlRule = { enabled: true, reason: '' };
const off = (reason: string): ControlRule => ({ enabled: false, reason });

/** Single source of truth for which object-picker controls apply in a given state. */
export function pickerControlRules(input: PickerRuleInput): PickerControlRules {
  const mass = input.isSavedMode
    ? off('Mass bands differ per scale')
    : scaleHasMass(input.scale)
      ? ON
      : off('Simulation boxes have no halo mass');
  return {
    massFilter: mass,
    massSort: mass,
    redshiftSort: input.distinctRedshifts >= 2 ? ON : off('All objects here share one redshift'),
    suiteFilter: input.isSavedMode ? off('Showing saved objects across all scales') : ON,
    savedToggle: input.savedCount > 0 || input.isSavedMode ? ON : off('Star an object to save it'),
  };
}

/** The sort actually applied once the rules have dropped any inapplicable choice. */
export function effectiveSort(sortBy: CatalogSortId, rules: PickerControlRules): CatalogSortId {
  if ((sortBy === 'mass-desc' || sortBy === 'mass-asc') && !rules.massSort.enabled) return 'default';
  if (sortBy === 'redshift-desc' && !rules.redshiftSort.enabled) return 'default';
  return sortBy;
}

export interface PickerView {
  objects: CosmicObject[];
  rules: PickerControlRules;
  savedCount: number;
  /** Mass band and sort after the rules are applied (what the controls should show). */
  massBand: MassBandId;
  sortBy: CatalogSortId;
}

/** Known finite masses first, unknown (NaN/non-finite) masses last, in either direction. */
function byMass(dir: 1 | -1): (a: CosmicObject, b: CosmicObject) => number {
  return (a, b) => {
    const ma = objectMassMetric(a);
    const mb = objectMassMetric(b);
    const na = !Number.isFinite(ma);
    const nb = !Number.isFinite(mb);
    if (na || nb) return Number(na) - Number(nb);
    if (ma === mb) return 0;
    return ma < mb ? -dir : dir;
  };
}

/** Deduplicate entries that share a non-empty string ID (keeping first); keep entries with missing/blank IDs. */
function dedupeCatalogObjects(objects: readonly CosmicObject[]): CosmicObject[] {
  const seenIds = new Set<string>();
  const out: CosmicObject[] = [];
  for (const obj of objects) {
    if (!obj || typeof obj !== 'object') continue;
    const rawId = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (rawId) {
      if (seenIds.has(rawId)) continue;
      seenIds.add(rawId);
    }
    out.push(obj);
  }
  return out;
}

/**
 * Filters and sorts catalog + native snapshot objects according to scale, suite,
 * search text, mass band, redshift band, favorites toggle, and sort order, after
 * dropping any control the picker rules mark as not applicable.
 */
export function resolvePickerView(
  allObjects: readonly CosmicObject[],
  criteria: ObjectFilterCriteria,
): PickerView {
  const pool = Array.isArray(allObjects) ? dedupeCatalogObjects(allObjects) : [];
  const crit: Partial<ObjectFilterCriteria> =
    criteria && typeof criteria === 'object' ? criteria : {};
  const scale = crit.scale as ScaleId;
  const suiteFilter = typeof crit.suiteFilter === 'string' ? crit.suiteFilter : 'ALL';
  const isSavedMode = Boolean(crit.favoritesOnly) || isFavoritesFilter(suiteFilter);
  const favorites = crit.favorites;
  const q = typeof crit.searchQuery === 'string' ? crit.searchQuery.trim().toLowerCase() : '';
  const redshiftBand: RedshiftBandId = crit.redshiftBand ?? 'ALL';

  const savedPool = pool.filter((obj) => {
    if (!favorites || typeof favorites.has !== 'function') return false;
    if (typeof obj.id !== 'string' || !obj.id.trim()) return false;
    return favorites.has(obj.id);
  });
  const sourcePool = isSavedMode
    ? savedPool
    : pool.filter((obj) => typeof obj.scale === 'string' && obj.scale === scale);

  const normalizedRedshift = (o: CosmicObject): number =>
    Number.isFinite(o.redshift) ? o.redshift : 0;

  const rules = pickerControlRules({
    scale,
    isSavedMode,
    savedCount: savedPool.length,
    distinctRedshifts: new Set(sourcePool.map(normalizedRedshift)).size,
  });
  const requestedMassBand: MassBandId = crit.massBand ?? 'ALL';
  const massBand: MassBandId = rules.massFilter.enabled ? requestedMassBand : 'ALL';
  const sortBy = effectiveSort(crit.sortBy as CatalogSortId, rules);

  let filtered = sourcePool.filter((obj) => {
    const suite = typeof obj.suite === 'string' ? obj.suite : '';
    if (!isSavedMode && suiteFilter !== 'ALL') {
      if (suiteFilter === 'CAMELS') {
        if (!suite.startsWith('CAMELS')) return false;
      } else if (suite !== suiteFilter) {
        return false;
      }
    }
    if (!matchesMassBand(obj, massBand)) return false;
    if (!matchesRedshiftBand(obj, redshiftBand)) return false;
    if (!q) return true;
    const name = typeof obj.name === 'string' ? obj.name : '';
    const massLabel = typeof obj.massLabel === 'string' ? obj.massLabel : '';
    const id = typeof obj.id === 'string' ? obj.id : '';
    const scale = typeof obj.scale === 'string' ? obj.scale : '';
    return (
      name.toLowerCase().includes(q) ||
      suite.toLowerCase().includes(q) ||
      massLabel.toLowerCase().includes(q) ||
      id.toLowerCase().includes(q) ||
      (isSavedMode && scale.toLowerCase().includes(q))
    );
  });

  if (sortBy === 'mass-desc') {
    filtered = [...filtered].sort(byMass(-1));
  } else if (sortBy === 'mass-asc') {
    filtered = [...filtered].sort(byMass(1));
  } else if (sortBy === 'redshift-desc') {
    filtered = [...filtered].sort((a, b) => {
      const za = normalizedRedshift(a);
      const zb = normalizedRedshift(b);
      if (za !== zb) return zb > za ? 1 : -1;
      return byMass(-1)(a, b);
    });
  } else if (sortBy === 'name-asc') {
    filtered = [...filtered].sort((a, b) => {
      const na = typeof a.name === 'string' ? a.name : '';
      const nb = typeof b.name === 'string' ? b.name : '';
      return na.localeCompare(nb, undefined, { numeric: true });
    });
  }

  return { objects: filtered, rules, savedCount: savedPool.length, massBand, sortBy };
}

export function filterCatalogObjects(
  allObjects: readonly CosmicObject[],
  criteria: ObjectFilterCriteria,
): CosmicObject[] {
  return resolvePickerView(allObjects, criteria).objects;
}

/**
 * Formats a concise single-line option label for the native <select> object picker
 * with zero dot separators.
 */
export function formatObjectOptionLabel(obj: CosmicObject, includeScale = false): string {
  if (!obj) return '';
  const suite = shortSuiteLabel(obj.suite);
  const name = typeof obj.name === 'string' ? obj.name : '';
  const scale = typeof obj.scale === 'string' ? obj.scale : '';
  const rawZ = Number.isFinite(obj.redshift) ? obj.redshift : 0;
  const z = Object.is(rawZ, -0) ? 0 : rawZ;
  const prefix = includeScale && scale ? `[${scale}] ` : '';
  const meta = suite ? `${suite}, z=${z.toFixed(1)}` : `z=${z.toFixed(1)}`;
  return name ? `${prefix}${name} (${meta})` : `${prefix}(${meta})`;
}
