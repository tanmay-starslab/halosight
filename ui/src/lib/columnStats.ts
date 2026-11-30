/** Subset of `POST /api/projections/column-stats` needed to plot f_c(R). */
export interface ColumnStatsCovering {
  rvir_kpc: number;
  r_rvir_edges: number[];
  covering: Array<{ log_n_min: number; f_c: Array<number | null> }>;
}

/** Differential f_c at each radial bin centre in kpc; empty annuli (null/NaN) become null. */
export function coveringCurveKpc(
  stats: ColumnStatsCovering,
  thresholdIdx = 0,
): Array<{ rKpc: number; fc: number | null }> {
  const fc = stats.covering[thresholdIdx]?.f_c ?? [];
  const edges = stats.r_rvir_edges;
  return fc.slice(0, Math.max(0, edges.length - 1)).map((v, i) => ({
    rKpc: 0.5 * (edges[i] + edges[i + 1]) * stats.rvir_kpc,
    fc: typeof v === 'number' && Number.isFinite(v) ? v : null,
  }));
}
