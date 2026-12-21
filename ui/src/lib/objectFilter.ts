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

/**
 * Canonical mass metric used for sorting and mass-band filtering.
 * ICM clusters sort/filter by M_200c; galaxies by M_* (falling back to M_200c).
 * NaN when the object has no mass (local snapshots); a box size is never read as a mass.
 */
export function objectMassMetric(obj: CosmicObject): number {
  const m = obj.scale === 'ICM' ? (obj.m200c ?? obj.mstar) : (obj.mstar ?? obj.m200c);
  return m ?? Number.NaN;
}

/**
 * Returns log10(mass / Msun) for mass-band classification, or NaN if non-positive.
 */
export function objectLogMass(obj: CosmicObject): number {
  const m = objectMassMetric(obj);
  return m > 0 ? Math.log10(m) : Number.NaN;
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
  }
}

export function matchesMassBand(obj: CosmicObject, band: MassBandId): boolean {
  if (band === 'ALL') return true;
  if (!scaleHasMass(obj.scale)) return false;
  const logM = objectLogMass(obj);
  if (!Number.isFinite(logM)) return false;
  const { lowMax, midMax } = massBandThresholds(obj.scale);
  if (band === 'low') return logM < lowMax;
  if (band === 'mid') return logM >= lowMax && logM < midMax;
  return logM >= midMax;
}

export function matchesRedshiftBand(obj: CosmicObject, band: RedshiftBandId): boolean {
  if (band === 'ALL') return true;
  const z = Number.isFinite(obj.redshift) ? obj.redshift : 0;
  if (band === 'z0') return z < 0.1;
  if (band === 'mid-z') return z >= 0.1 && z < 1.0;
  return z >= 1.0;
}

export function canonicalSuiteKey(suite: string): string {
  return suite.startsWith('CAMELS') ? 'CAMELS' : suite;
}

export function shortSuiteLabel(suite: string): string {
  if (suite.startsWith('Gronke-Oh')) return 'Gronke-Oh';
  if (suite.startsWith('STARFORGE')) return 'STARFORGE';
  if (suite.startsWith('TIGRESS / PRFM')) return 'TIGRESS-SB';
  if (suite.startsWith('McCourt-Gronke')) return 'McCourt';
  if (suite.startsWith('CAMELS')) return 'CAMELS';
  return suite.length > 18 ? `${suite.slice(0, 17)}…` : suite;
}

/**
 * Returns suite keys sorted by descending object count within the provided pool.
 */
export function collectSuiteKeys(objects: readonly CosmicObject[]): string[] {
  const suiteCounts = new Map<string, number>();
  for (const obj of objects) {
    const key = canonicalSuiteKey(obj.suite);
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

/** Known masses first, unknown (NaN) masses last, in either direction. */
function byMass(dir: 1 | -1): (a: CosmicObject, b: CosmicObject) => number {
  return (a, b) => {
    const ma = objectMassMetric(a);
    const mb = objectMassMetric(b);
    const na = Number.isNaN(ma);
    const nb = Number.isNaN(mb);
    if (na || nb) return Number(na) - Number(nb);
    return dir * (ma - mb);
  };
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
  const isSavedMode = Boolean(criteria.favoritesOnly) || isFavoritesFilter(criteria.suiteFilter);
  const favorites = criteria.favorites;
  const q = criteria.searchQuery.trim().toLowerCase();
  const redshiftBand: RedshiftBandId = criteria.redshiftBand ?? 'ALL';

  const savedPool = allObjects.filter((obj) => (favorites ? favorites.has(obj.id) : false));
  const sourcePool = isSavedMode ? savedPool : allObjects.filter((obj) => obj.scale === criteria.scale);

  const normalizedRedshift = (o: CosmicObject): number =>
    Number.isFinite(o.redshift) ? o.redshift : 0;

  const rules = pickerControlRules({
    scale: criteria.scale,
    isSavedMode,
    savedCount: savedPool.length,
    distinctRedshifts: new Set(sourcePool.map(normalizedRedshift)).size,
  });
  const massBand: MassBandId = rules.massFilter.enabled ? criteria.massBand : 'ALL';
  const sortBy = effectiveSort(criteria.sortBy, rules);

  let filtered = sourcePool.filter((obj) => {
    if (!isSavedMode && criteria.suiteFilter !== 'ALL') {
      if (criteria.suiteFilter === 'CAMELS') {
        if (!obj.suite.startsWith('CAMELS')) return false;
      } else if (obj.suite !== criteria.suiteFilter) {
        return false;
      }
    }
    if (!matchesMassBand(obj, massBand)) return false;
    if (!matchesRedshiftBand(obj, redshiftBand)) return false;
    if (!q) return true;
    return (
      obj.name.toLowerCase().includes(q) ||
      obj.suite.toLowerCase().includes(q) ||
      obj.massLabel.toLowerCase().includes(q) ||
      obj.id.toLowerCase().includes(q) ||
      (isSavedMode && obj.scale.toLowerCase().includes(q))
    );
  });

  if (sortBy === 'mass-desc') {
    filtered = [...filtered].sort(byMass(-1));
  } else if (sortBy === 'mass-asc') {
    filtered = [...filtered].sort(byMass(1));
  } else if (sortBy === 'redshift-desc') {
    filtered = [...filtered].sort(
      (a, b) => normalizedRedshift(b) - normalizedRedshift(a) || byMass(-1)(a, b),
    );
  } else if (sortBy === 'name-asc') {
    filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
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
  const suite = shortSuiteLabel(obj.suite);
  const prefix = includeScale ? `[${obj.scale}] ` : '';
  return `${prefix}${obj.name} (${suite}, z=${obj.redshift.toFixed(1)})`;
}
