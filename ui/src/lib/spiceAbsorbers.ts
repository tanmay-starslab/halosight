/** SPICE absorber rows returned by `include_absorbers` on `/api/ray/cast` and `/api/spectrum`. */
export interface SpiceAbsorber {
  ion: string;
  sStartKpc: number;
  sEndKpc: number;
  logN: number;
  vLosKms: number;
  sigmaVKms: number;
  logT: number;
  logNH: number;
  logZ: number;
}

const SAFE_ION_RE = /^[A-Za-z]{1,16}$/;
const UNSAFE_LOOKUP_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
  'tolocalestring',
]);

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

const isUnsafeLookupKey = (key: string): boolean =>
  UNSAFE_LOOKUP_KEYS.has(key.toLowerCase()) || Object.prototype.hasOwnProperty.call(Object.prototype, key);

const cleanZero = (x: number): number => (x === 0 ? 0 : x);

/** Parse the server `absorbers` array, dropping malformed rows (untrusted JSON). */
export function parseSpiceAbsorbers(raw: unknown): SpiceAbsorber[] {
  if (!Array.isArray(raw)) return [];
  const out: SpiceAbsorber[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    const o = r as Record<string, unknown>;
    const ion = hasOwn(o, 'ion') && typeof o.ion === 'string' ? o.ion : '';
    if (!SAFE_ION_RE.test(ion) || isUnsafeLookupKey(ion)) continue;
    // Drop rows carrying non-finite optional redshift values if supplied by upstream payloads.
    let badRedshift = false;
    for (const key of ['redshift', 'z']) {
      if (hasOwn(o, key) && o[key] !== undefined && o[key] !== null) {
        const val = o[key];
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          badRedshift = true;
          break;
        }
      }
    }
    if (badRedshift) continue;
    // Number(null) is 0, so accept own real numbers only.
    const num = (key: string): number => (hasOwn(o, key) && typeof o[key] === 'number' ? (o[key] as number) : NaN);
    const row: SpiceAbsorber = {
      ion,
      sStartKpc: cleanZero(num('s_start_kpc')),
      sEndKpc: cleanZero(num('s_end_kpc')),
      logN: cleanZero(num('log_n')),
      vLosKms: cleanZero(num('v_los_kms')),
      sigmaVKms: cleanZero(num('sigma_v_kms')),
      logT: cleanZero(num('log_t')),
      logNH: cleanZero(num('log_nh')),
      logZ: cleanZero(num('log_z')),
    };
    const nums = [row.sStartKpc, row.sEndKpc, row.logN, row.vLosKms, row.sigmaVKms, row.logT, row.logNH, row.logZ];
    if (nums.every(Number.isFinite) && row.sigmaVKms >= 0) out.push(row);
  }
  return out;
}

/** Ion key shared by spectra ids (`OVI_1032`) and absorber rows (`OVI`). */
export function spectrumIonKey(ionId: string): string {
  if (typeof ionId !== 'string') return '';
  const key = ionId.trim().split('_')[0] ?? '';
  if (!key || isUnsafeLookupKey(key)) return '';
  return key;
}

/** `OVI` -> `O VI` for display. */
export function spacedIonName(ion: string): string {
  if (typeof ion !== 'string') return '';
  return ion.replace(/^([A-Z][a-z]?)([IVX]+)$/, '$1 $2');
}

/** Rounded signed velocity label (`+12`, `−35`, `0`), never `−0`. */
export function signedVelocityLabel(v: number): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  const r = Math.round(v);
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}`;
}

/** True when the absorber velocity falls inside the plotted ±velWindow range. */
export function inVelocityWindow(a: SpiceAbsorber, velWindow: number): boolean {
  if (!a || typeof a !== 'object' || typeof a.vLosKms !== 'number' || !Number.isFinite(a.vLosKms)) return false;
  if (typeof velWindow !== 'number' || !Number.isFinite(velWindow) || velWindow < 0) return false;
  return Math.abs(a.vLosKms) <= velWindow;
}

/** Keep the `max` highest-log N items, in their original order. */
export function strongestInOrder<T extends { a: SpiceAbsorber }>(items: T[], max: number): T[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  if (typeof max !== 'number' || Number.isNaN(max) || max <= 0) return [];
  const validIdx: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    if (
      it &&
      typeof it === 'object' &&
      it.a &&
      typeof it.a === 'object' &&
      typeof it.a.logN === 'number' &&
      Number.isFinite(it.a.logN)
    ) {
      validIdx.push(i);
    }
  }
  if (validIdx.length === 0) return [];
  if (validIdx.length === items.length && items.length <= max) return items;
  const limit = Number.isFinite(max) ? Math.floor(max) : validIdx.length;
  if (limit <= 0) return [];
  if (validIdx.length <= limit) return validIdx.map((idx) => items[idx]);
  const keepIdx = new Set(
    [...validIdx].sort((x, y) => items[y].a.logN - items[x].a.logN || x - y).slice(0, limit),
  );
  return validIdx.filter((idx) => keepIdx.has(idx)).map((idx) => items[idx]);
}
