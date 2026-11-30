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

/**
 * Canonical mass metric used for sorting and mass-band filtering.
 * ICM clusters sort/filter by M_200c; galaxies and ISM/IGM use M_* (falling back to M_200c or boxSize).
 */
export function objectMassMetric(obj: CosmicObject): number {
  if (obj.scale === 'ICM') return obj.m200c ?? obj.mstar ?? 0;
  return obj.mstar ?? obj.m200c ?? obj.boxSize ?? 0;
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
      return { lowMax: 5.0, midMax: 7.0 };
    case 'CGM':
      return { lowMax: 9.5, midMax: 11.0 };
    case 'ICM':
      return { lowMax: 14.0, midMax: 14.7 };
    case 'IGM':
      return { lowMax: 13.5, midMax: 14.5 };
  }
}

export function getMassBandOptions(scale: ScaleId): MassBandOption[] {
  switch (scale) {
    case 'ISM':
      return [
        { id: 'ALL', label: 'All Masses' },
        { id: 'low', label: 'Cloud (< 5.0)' },
        { id: 'mid', label: 'GMC (5.0–7.0)' },
        { id: 'high', label: 'Disk (≥ 7.0)' },
      ];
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
    case 'IGM':
      return [
        { id: 'ALL', label: 'All Masses' },
        { id: 'low', label: 'Low (< 13.5)' },
        { id: 'mid', label: 'Mid (13.5–14.5)' },
        { id: 'high', label: 'High (≥ 14.5)' },
      ];
  }
}

export function matchesMassBand(obj: CosmicObject, band: MassBandId): boolean {
  if (band === 'ALL') return true;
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

/**
 * Filters and sorts catalog + native snapshot objects according to scale, suite,
 * search text, mass band, redshift band, favorites toggle, and sort order.
 */
export function filterCatalogObjects(
  allObjects: readonly CosmicObject[],
  criteria: ObjectFilterCriteria,
): CosmicObject[] {
  const isSavedMode = Boolean(criteria.favoritesOnly) || isFavoritesFilter(criteria.suiteFilter);
  const favorites = criteria.favorites;
  const q = criteria.searchQuery.trim().toLowerCase();
  const redshiftBand: RedshiftBandId = criteria.redshiftBand ?? 'ALL';

  const sourcePool = isSavedMode
    ? allObjects.filter((obj) => (favorites ? favorites.has(obj.id) : false))
    : allObjects.filter((obj) => obj.scale === criteria.scale);

  let filtered = sourcePool.filter((obj) => {
    if (!isSavedMode && criteria.suiteFilter !== 'ALL') {
      if (criteria.suiteFilter === 'CAMELS') {
        if (!obj.suite.startsWith('CAMELS')) return false;
      } else if (obj.suite !== criteria.suiteFilter) {
        return false;
      }
    }
    if (!matchesMassBand(obj, criteria.massBand)) return false;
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

  if (criteria.sortBy === 'mass-desc') {
    filtered = [...filtered].sort((a, b) => objectMassMetric(b) - objectMassMetric(a));
  } else if (criteria.sortBy === 'mass-asc') {
    filtered = [...filtered].sort((a, b) => objectMassMetric(a) - objectMassMetric(b));
  } else if (criteria.sortBy === 'redshift-desc') {
    filtered = [...filtered].sort((a, b) => b.redshift - a.redshift || objectMassMetric(b) - objectMassMetric(a));
  } else if (criteria.sortBy === 'name-asc') {
    filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name));
  }

  return filtered;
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
