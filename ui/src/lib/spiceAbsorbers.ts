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

/** Parse the server `absorbers` array, dropping malformed rows (untrusted JSON). */
export function parseSpiceAbsorbers(raw: unknown): SpiceAbsorber[] {
  if (!Array.isArray(raw)) return [];
  const out: SpiceAbsorber[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    // Number(null) is 0, so accept real numbers only.
    const num = (x: unknown): number => (typeof x === 'number' ? x : NaN);
    const row: SpiceAbsorber = {
      ion: typeof o.ion === 'string' ? o.ion : '',
      sStartKpc: num(o.s_start_kpc),
      sEndKpc: num(o.s_end_kpc),
      logN: num(o.log_n),
      vLosKms: num(o.v_los_kms),
      sigmaVKms: num(o.sigma_v_kms),
      logT: num(o.log_t),
      logNH: num(o.log_nh),
      logZ: num(o.log_z),
    };
    const nums = [row.sStartKpc, row.sEndKpc, row.logN, row.vLosKms, row.sigmaVKms, row.logT, row.logNH, row.logZ];
    if (/^[A-Za-z]+$/.test(row.ion) && nums.every(Number.isFinite)) out.push(row);
  }
  return out;
}

/** Ion key shared by spectra ids (`OVI_1032`) and absorber rows (`OVI`). */
export function spectrumIonKey(ionId: string): string {
  return ionId.split('_')[0];
}

/** `OVI` -> `O VI` for display. */
export function spacedIonName(ion: string): string {
  return ion.replace(/^([A-Z][a-z]?)([IVX]+)$/, '$1 $2');
}

/** Rounded signed velocity label (`+12`, `−35`, `0`), never `−0`. */
export function signedVelocityLabel(v: number): string {
  const r = Math.round(v);
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}`;
}

/** True when the absorber velocity falls inside the plotted ±velWindow range. */
export function inVelocityWindow(a: SpiceAbsorber, velWindow: number): boolean {
  return Math.abs(a.vLosKms) <= velWindow;
}

/** Keep the `max` highest-log N items, in their original order. */
export function strongestInOrder<T extends { a: SpiceAbsorber }>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const keep = new Set([...items].sort((x, y) => y.a.logN - x.a.logN).slice(0, max));
  return items.filter((it) => keep.has(it));
}
