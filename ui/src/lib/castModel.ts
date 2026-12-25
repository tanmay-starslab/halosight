/**
 * Whether a CLOUDY model change must recast the sightline. Precomputed hosted spectra
 * ('hf-cloud') ignore the model; every live cast sends it.
 */
export function modelChangeRecasts(lastSource: 'rust-local' | 'hf-cloud'): boolean {
  return lastSource !== 'hf-cloud';
}
