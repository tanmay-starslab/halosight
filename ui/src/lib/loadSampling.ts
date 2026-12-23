/** How a local snapshot was thinned by the cell budget, as the server reports it. */
export interface LoadSamplingInfo {
  stride_factor?: unknown;
  sampling?: unknown;
  extensive_rescaled?: unknown;
}

/**
 * Short label for a budget-thinned load, '' for a full one.
 * A stride load has its masses multiplied by the stride (totals conserved); a block sample cannot be.
 */
export function loadSamplingLabel(s: LoadSamplingInfo | null | undefined): string {
  if (!s || typeof s !== 'object') return '';
  const k = typeof s.stride_factor === 'number' && Number.isFinite(s.stride_factor) ? s.stride_factor : 0;
  if (k <= 1) return '';
  const oneIn = `Subsampled 1 in ${k >= 10 ? Math.round(k) : Math.round(k * 10) / 10}`;
  if (s.extensive_rescaled === true) return oneIn;
  return `${oneIn}${s.sampling === 'blocks' ? ' in blocks' : ''}, totals not rescaled`;
}

/** The label for a map response: `provenance.load_sampling` of `/api/maps/render`. */
export function mapSamplingLabel(provenance: unknown): string {
  if (!provenance || typeof provenance !== 'object') return '';
  return loadSamplingLabel((provenance as { load_sampling?: LoadSamplingInfo }).load_sampling);
}
