/**
 * Whether a CLOUDY model change must recast the sightline. Precomputed hosted spectra
 * ('hf-cloud') ignore the model; every live cast, including the /api/spectrum fallback
 * when the hosted fetch fails, sends it.
 */
export function modelChangeRecasts(lastSource: 'rust-local' | 'hf-cloud' | 'synthetic'): boolean {
  return lastSource !== 'hf-cloud';
}
