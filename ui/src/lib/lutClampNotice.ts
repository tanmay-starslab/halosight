import type {
  LutOutOfRange,
  SightlineAnomalyFlag,
  SightlineProvenanceCapsule,
} from '../types';

export interface LutClampNotice {
  visible: boolean;
  severity: 'info' | 'warning';
  badgeLabel: string;
  tooltipTitle: string;
  tooltipLines: string[];
  axesSummary: string[];
}

export interface CompoundRayDiagnostics {
  provenanceCapsule: SightlineProvenanceCapsule | null;
  anomalies: SightlineAnomalyFlag[];
}

function fmtPct(frac: number): string {
  const pct = Math.max(0, Math.min(100, frac * 100));
  if (pct > 0 && pct < 1) return '<1%';
  return `${pct.toFixed(pct >= 10 ? 0 : 1)}%`;
}

/**
 * Format non-zero per-axis path-weighted LUT clamping fractions into concise labels.
 */
export function formatLutOutOfRangeAxes(oor?: LutOutOfRange | null): string[] {
  if (!oor) return [];
  const axes: string[] = [];
  if (oor.z_clamped || oor.frac_path_z > 0) {
    axes.push(
      oor.frac_path_z > 0 ? `z edge (${fmtPct(oor.frac_path_z)} path)` : 'z edge clamped',
    );
  }
  if (oor.frac_path_nh_low > 0) axes.push(`nH low ${fmtPct(oor.frac_path_nh_low)}`);
  if (oor.frac_path_nh_high > 0) axes.push(`nH high ${fmtPct(oor.frac_path_nh_high)}`);
  if (oor.frac_path_t_low > 0) axes.push(`T low ${fmtPct(oor.frac_path_t_low)}`);
  if (oor.frac_path_t_high > 0) axes.push(`T high ${fmtPct(oor.frac_path_t_high)}`);
  if (oor.frac_path_z_met_low > 0) axes.push(`Z low ${fmtPct(oor.frac_path_z_met_low)}`);
  if (oor.frac_path_z_met_high > 0) axes.push(`Z high ${fmtPct(oor.frac_path_z_met_high)}`);
  return axes;
}

/**
 * Build a UI notice for CLOUDY LUT clamping on both single-snapshot rays and compound light-rays.
 *
 * Surfaces immediately whenever UV-background redshift clamping (`lut_z_clamped` / `z_clamped`)
 * occurs, when path-weighted or cell-count clamping exceeds 5%, or when a `LutBoundaryClamped`
 * anomaly flag is present.
 */
export function buildLutClampNotice(
  cap: SightlineProvenanceCapsule | null | undefined,
  anomalies: readonly SightlineAnomalyFlag[] = [],
  opts?: { isCompound?: boolean },
): LutClampNotice {
  const oor = cap?.lut_out_of_range;
  const zClamped = Boolean(cap?.lut_z_clamped || oor?.z_clamped);
  const pathFrac =
    typeof oor?.frac_path_any === 'number' && Number.isFinite(oor.frac_path_any)
      ? oor.frac_path_any
      : null;
  const cellFrac =
    typeof cap?.lut_clamped_fraction === 'number' && Number.isFinite(cap.lut_clamped_fraction)
      ? cap.lut_clamped_fraction
      : 0;
  const effFrac = pathFrac !== null ? Math.max(pathFrac, cellFrac) : cellFrac;
  const lutFlag = anomalies.find((a) => a.kind === 'LutBoundaryClamped');
  const visible = zClamped || effFrac > 0.05 || Boolean(lutFlag);

  if (!visible) {
    return {
      visible: false,
      severity: 'info',
      badgeLabel: '',
      tooltipTitle: '',
      tooltipLines: [],
      axesSummary: [],
    };
  }

  const isCompound = Boolean(opts?.isCompound);
  const severity: 'info' | 'warning' =
    zClamped || effFrac > 0.25 || lutFlag?.severity === 'warning' || lutFlag?.severity === 'critical'
      ? 'warning'
      : 'info';

  const prefix = isCompound ? 'Compound LUT' : 'LUT';
  const badgeLabel = zClamped
    ? `${prefix} z-clamped`
    : `${prefix} clamped ${fmtPct(pathFrac ?? cellFrac)}`;

  const axesSummary = formatLutOutOfRangeAxes(oor);
  const tooltipLines: string[] = [];
  if (cap) {
    tooltipLines.push(`Table: ${cap.cloudy_table}`);
  }
  if (pathFrac !== null) {
    tooltipLines.push(
      `Path-weighted clamped: ${(pathFrac * 100).toFixed(1)}% (cells: ${(cellFrac * 100).toFixed(1)}%)`,
    );
  } else if (cap) {
    tooltipLines.push(`Clamped cells: ${(cellFrac * 100).toFixed(1)}%`);
  }
  if (axesSummary.length > 0) {
    tooltipLines.push(`Axes: ${axesSummary.join(' | ')}`);
  }
  if (lutFlag?.summary) {
    tooltipLines.push(lutFlag.summary);
  }

  return {
    visible: true,
    severity,
    badgeLabel,
    tooltipTitle: isCompound ? 'Compound-Ray CLOUDY LUT Clamping' : 'CLOUDY LUT Clamping',
    tooltipLines,
    axesSummary,
  };
}

/**
 * Extract typed `provenanceCapsule` and `anomalies` from a `/api/raycast/compound` response object.
 */
export function parseCompoundRayDiagnostics(raw: unknown): CompoundRayDiagnostics {
  if (!raw || typeof raw !== 'object') {
    return { provenanceCapsule: null, anomalies: [] };
  }
  const obj = raw as Record<string, unknown>;
  const provenanceCapsule =
    obj.provenance && typeof obj.provenance === 'object'
      ? (obj.provenance as SightlineProvenanceCapsule)
      : null;
  const anomalies = Array.isArray(obj.anomalies)
    ? (obj.anomalies as SightlineAnomalyFlag[])
    : [];
  return { provenanceCapsule, anomalies };
}
