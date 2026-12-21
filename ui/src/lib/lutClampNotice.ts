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

function parseUnitFrac(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
  return Math.min(1, v);
}

function parsePositiveFrac(v: unknown): number | null {
  const frac = parseUnitFrac(v);
  return frac !== null && frac > 0 ? frac : null;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function fmtPct(frac: number): string {
  if (!Number.isFinite(frac)) return '0.0%';
  const pct = Math.max(0, Math.min(100, frac * 100));
  if (pct > 0 && pct < 1) return '<1%';
  return `${pct.toFixed(pct >= 10 ? 0 : 1)}%`;
}

/**
 * Format non-zero per-axis path-weighted LUT clamping fractions into concise labels.
 */
export function formatLutOutOfRangeAxes(oor?: LutOutOfRange | null): string[] {
  if (!isPlainRecord(oor)) return [];
  const axes: string[] = [];
  const zFrac = parsePositiveFrac(oor.frac_path_z);
  if (oor.z_clamped === true || zFrac !== null) {
    axes.push(zFrac !== null ? `z edge (${fmtPct(zFrac)} path)` : 'z edge clamped');
  }
  const nhLow = parsePositiveFrac(oor.frac_path_nh_low);
  if (nhLow !== null) axes.push(`nH low ${fmtPct(nhLow)}`);
  const nhHigh = parsePositiveFrac(oor.frac_path_nh_high);
  if (nhHigh !== null) axes.push(`nH high ${fmtPct(nhHigh)}`);
  const tLow = parsePositiveFrac(oor.frac_path_t_low);
  if (tLow !== null) axes.push(`T low ${fmtPct(tLow)}`);
  const tHigh = parsePositiveFrac(oor.frac_path_t_high);
  if (tHigh !== null) axes.push(`T high ${fmtPct(tHigh)}`);
  const zMetLow = parsePositiveFrac(oor.frac_path_z_met_low);
  if (zMetLow !== null) axes.push(`Z low ${fmtPct(zMetLow)}`);
  const zMetHigh = parsePositiveFrac(oor.frac_path_z_met_high);
  if (zMetHigh !== null) axes.push(`Z high ${fmtPct(zMetHigh)}`);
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
  const safeCap = isPlainRecord(cap) ? (cap as unknown as SightlineProvenanceCapsule) : null;
  const oor =
    safeCap && isPlainRecord(safeCap.lut_out_of_range) ? safeCap.lut_out_of_range : null;
  const zClamped = safeCap?.lut_z_clamped === true || oor?.z_clamped === true;
  const pathFrac = parseUnitFrac(oor?.frac_path_any);
  const cellFrac = parseUnitFrac(safeCap?.lut_clamped_fraction) ?? 0;
  const effFrac = pathFrac !== null ? Math.max(pathFrac, cellFrac) : cellFrac;
  const safeAnomalies = Array.isArray(anomalies) ? anomalies : [];
  const lutFlag = safeAnomalies.find(
    (a) => isPlainRecord(a) && a.kind === 'LutBoundaryClamped',
  );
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
  if (safeCap && typeof safeCap.cloudy_table === 'string' && safeCap.cloudy_table.trim()) {
    tooltipLines.push(`Table: ${safeCap.cloudy_table}`);
  }
  if (pathFrac !== null) {
    tooltipLines.push(
      `Path-weighted clamped: ${(pathFrac * 100).toFixed(1)}% (cells: ${(cellFrac * 100).toFixed(1)}%)`,
    );
  } else if (safeCap) {
    tooltipLines.push(`Clamped cells: ${(cellFrac * 100).toFixed(1)}%`);
  }
  if (axesSummary.length > 0) {
    tooltipLines.push(`Axes: ${axesSummary.join(', ')}`);
  }
  if (lutFlag && typeof lutFlag.summary === 'string' && lutFlag.summary.trim()) {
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
  if (!isPlainRecord(raw)) {
    return { provenanceCapsule: null, anomalies: [] };
  }
  const provenanceCapsule = isPlainRecord(raw.provenance)
    ? (raw.provenance as unknown as SightlineProvenanceCapsule)
    : null;
  const anomalies = Array.isArray(raw.anomalies)
    ? raw.anomalies.filter(
        (entry): entry is SightlineAnomalyFlag =>
          isPlainRecord(entry) && typeof entry.kind === 'string' && entry.kind.length > 0,
      )
    : [];
  return { provenanceCapsule, anomalies };
}
