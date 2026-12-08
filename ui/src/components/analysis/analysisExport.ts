import {
  getPhysicalRayBounds,
  type HostedCatalog,
  type HostedSightlineMeta,
} from '../../api/coreClient';
import type {
  AnalysisIonKey,
  CosmicObject,
  IonSpectrum,
  RadialSightlinePoint,
  StudioState,
} from '../../types';
import {
  ANALYSIS_IONS,
  normalizeCloudyIonKey,
  type AnalysisSubMode,
  type CloudyIonRatioBand,
  type CoveringFractionBin,
} from './analysisTypes';
import { deriveSightlineAzimuthDeg, orientationToIncDeg } from './analysisStats';

export function formatTickValue(v: number): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '\u2014';
  if (Math.abs(v) < 1e-9) return '0';
  if (Math.abs(v) >= 100 || Number.isInteger(v)) return String(Math.round(v));
  if (Math.abs(v) >= 10) return Number(v.toFixed(1)).toString();
  return Number(v.toFixed(2)).toString();
}

export function formatAzimuthalPValue(p: number): string {
  if (!Number.isFinite(p)) return 'p = 1.00';
  if (p < 0.001) return 'p < 0.001';
  if (p < 0.01) return `p = ${p.toFixed(3)}`;
  return `p = ${p.toFixed(2)}`;
}

export function formatRatioGuideLabel(decadeOffset: number): string {
  if (decadeOffset === 0) return '1×';
  if (decadeOffset === 1) return '10×';
  if (decadeOffset === -1) return '0.1×';
  if (decadeOffset === -2) return '0.01×';
  if (decadeOffset === 2) return '100×';
  const supMap: Record<string, string> = {
    '-': '⁻',
    '0': '⁰',
    '1': '¹',
    '2': '²',
    '3': '³',
    '4': '⁴',
    '5': '⁵',
    '6': '⁶',
  };
  const exp = String(decadeOffset)
    .split('')
    .map((ch) => supMap[ch] ?? ch)
    .join('');
  return `10${exp}×`;
}

export function formatCloudyRatioMetallicityTag(ratio: CloudyIonRatioBand): string {
  const isMetalVsH =
    (ratio.ionNum === 'HI' && ratio.ionDen !== 'HI') ||
    (ratio.ionDen === 'HI' && ratio.ionNum !== 'HI');
  if (!isMetalVsH && Math.abs(ratio.logZSunAssumed) < 0.04) {
    return 'Z=Z☉';
  }
  if (Math.abs(ratio.logZSunAssumed - Math.log10(0.3)) < 0.06 || Math.abs(ratio.logZSunAssumed - -0.5) < 0.04) {
    return 'Z=0.3Z☉';
  }
  if (Math.abs(ratio.logZSunAssumed) < 0.04) {
    return 'Z=Z☉';
  }
  const lin = Math.pow(10, ratio.logZSunAssumed);
  if (lin >= 0.05 && lin <= 3.0) {
    return `Z=${Number(lin.toFixed(1))}Z☉`;
  }
  return `logZ=${ratio.logZSunAssumed.toFixed(1)}`;
}

export function buildAnalysisExportFilename(
  mode: AnalysisSubMode,
  objectId: string,
  selectedIon: AnalysisIonKey,
  selectedIonX: AnalysisIonKey,
): string {
  const safeObj = objectId.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (mode === 'map') return `halosight_map_${safeObj}_2x.png`;
  if (mode === 'profiles') return `halosight_radial_profiles_${safeObj}_2x.png`;
  if (mode === 'azimuthal') return `halosight_azimuthal_${safeObj}_${selectedIon}_2x.png`;
  if (mode === 'los') return `halosight_los_profile_${safeObj}_2x.png`;
  if (mode === 'fc-ion') return `halosight_fc_ion_${safeObj}_${selectedIon}_vs_${selectedIonX}_2x.png`;
  return `halosight_analysis_${safeObj}_${selectedIon}_2x.png`;
}

export interface CatalogExportRowsInput {
  catalog: HostedCatalog | null;
  radialPoints: RadialSightlinePoint[];
  selectedIon: AnalysisIonKey;
  activeObject: CosmicObject | null;
  activeSid: string | null;
  activeHosted: HostedSightlineMeta | null;
  ray: StudioState['ray'] | null;
  spectra: IonSpectrum[];
}

/**
 * Build flat CSV-ready rows for the active halo's sightline catalog,
 * radial sightline points, or active ray fallback.
 */
export function buildCatalogExportRows(
  input: CatalogExportRowsInput,
): Array<Record<string, string | number>> {
  const {
    catalog,
    radialPoints,
    selectedIon,
    activeObject: obj,
    activeSid,
    activeHosted,
    ray,
    spectra,
  } = input;

  const rawZ =
    catalog?.galaxy?.redshift ??
    obj?.redshift ??
    0;
  const zVal = Number.isFinite(rawZ) ? Number(rawZ.toFixed(4)) : 0;
  const r200Kpc =
    (catalog?.galaxy?.R200c_kpc && catalog.galaxy.R200c_kpc > 0 ? catalog.galaxy.R200c_kpc : null) ??
    (obj?.r200c && obj.r200c > 0 ? obj.r200c : null);

  if (catalog && catalog.entries.length > 0) {
    const ionSet = new Set<string>();
    const canonicalKeys = ANALYSIS_IONS.map((opt) => opt.key);
    for (const key of canonicalKeys) {
      if (
        catalog.ions?.includes(key) ||
        catalog.entries.some(
          (e) =>
            (typeof e.logN?.[key] === 'number' && Number.isFinite(e.logN[key])) ||
            (typeof e.logN_aod?.[key] === 'number' && Number.isFinite(e.logN_aod[key])),
        )
      ) {
        ionSet.add(key);
      }
    }
    for (const e of catalog.entries) {
      if (e.logN) {
        for (const k of Object.keys(e.logN)) ionSet.add(k);
      }
      if (e.logN_aod) {
        for (const k of Object.keys(e.logN_aod)) ionSet.add(k);
      }
    }
    const ionKeys = Array.from(ionSet);
    const hasWkms = new Set<string>();
    const hasNcomp = new Set<string>();
    for (const ion of ionKeys) {
      if (catalog.entries.some((e) => typeof e.W_kms?.[ion] === 'number' && Number.isFinite(e.W_kms[ion]))) {
        hasWkms.add(ion);
      }
      if (
        catalog.entries.some(
          (e) =>
            (typeof e.ions?.[ion]?.n_comp === 'number' && Number.isFinite(e.ions[ion].n_comp)) ||
            (typeof e.n_fit?.[ion] === 'number' && Number.isFinite(e.n_fit[ion])),
        )
      ) {
        hasNcomp.add(ion);
      }
    }

    return catalog.entries.map((entry): Record<string, string | number> => {
      const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
      const az = deriveSightlineAzimuthDeg(entry);
      const inc =
        typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
          ? entry.inclination_deg
          : orientationToIncDeg(entry.orientation);

      const row: Record<string, string | number> = {
        sightline_id: entry.id,
        object: obj?.name ?? '',
        scale: obj?.scale ?? '',
        suite: obj?.suite ?? catalog.galaxy?.sim ?? '',
        redshift: zVal,
        b_kpc: Number(bKpc.toFixed(3)),
        b_over_r200: r200Kpc ? Number((bKpc / r200Kpc).toFixed(4)) : '',
        azimuth_deg: Number(az.toFixed(2)),
        inclination_deg: Number(inc.toFixed(2)),
        orientation: entry.orientation || 'random',
        v_sys_kms:
          typeof entry.v_sys === 'number' && Number.isFinite(entry.v_sys)
            ? Number(entry.v_sys.toFixed(2))
            : '',
        showcase: entry.showcase || entry.star ? 1 : 0,
        is_active: activeSid !== null && entry.id === activeSid ? 1 : 0,
      };

      for (const ion of ionKeys) {
        const direct = entry.logN?.[ion] ?? entry.logN_aod?.[ion];
        row[`logN_${ion}`] =
          typeof direct === 'number' && Number.isFinite(direct) && direct > 0
            ? Number(direct.toFixed(4))
            : '';
        if (hasWkms.has(ion)) {
          const wVal = entry.W_kms?.[ion];
          row[`W_kms_${ion}`] =
            typeof wVal === 'number' && Number.isFinite(wVal) ? Number(wVal.toFixed(2)) : '';
        }
        if (hasNcomp.has(ion)) {
          const nc = entry.ions?.[ion]?.n_comp ?? entry.n_fit?.[ion];
          row[`n_comp_${ion}`] = typeof nc === 'number' && Number.isFinite(nc) ? nc : '';
        }
      }
      return row;
    });
  }

  if (radialPoints.length > 0 && obj) {
    return radialPoints.map((pt): Record<string, string | number> => ({
      sightline_id: pt.id,
      object: obj.name,
      scale: obj.scale,
      suite: obj.suite,
      redshift: zVal,
      b_kpc: Number(pt.bKpc.toFixed(3)),
      b_over_r200: r200Kpc ? Number((pt.bKpc / r200Kpc).toFixed(4)) : '',
      azimuth_deg: Number(pt.azimuthDeg.toFixed(2)),
      inclination_deg: Number(pt.inclinationDeg.toFixed(2)),
      orientation: pt.orientation,
      showcase: pt.isStarred ? 1 : 0,
      is_active: pt.isActive ? 1 : 0,
      [`logN_${selectedIon}`]: Number(pt.logN.toFixed(4)),
      [`n_comp_${selectedIon}`]: pt.nComp,
    }));
  }

  if (ray && obj) {
    const bounds = getPhysicalRayBounds(obj);
    const bPhys = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
    const bKpc =
      activeHosted && Number.isFinite(activeHosted.bKpc)
        ? activeHosted.bKpc
        : bPhys * bounds.toKpc;
    const row: Record<string, string | number> = {
      sightline_id: activeHosted?.sid ?? 'active-ray',
      object: obj.name,
      scale: obj.scale,
      suite: obj.suite,
      redshift: zVal,
      b_kpc: Number(bKpc.toFixed(3)),
      b_over_r200: r200Kpc ? Number((bKpc / r200Kpc).toFixed(4)) : '',
      azimuth_deg: Number(ray.azimuthDeg.toFixed(2)),
      inclination_deg: Number(ray.inclinationDeg.toFixed(2)),
      orientation: activeHosted?.orientation ?? 'custom',
      showcase: 0,
      is_active: 1,
    };
    for (const spec of spectra) {
      const ionKey = normalizeCloudyIonKey(spec.label || spec.ionId);
      row[`logN_${ionKey}`] =
        Number.isFinite(spec.logNTotal) && spec.logNTotal > 0
          ? Number(spec.logNTotal.toFixed(4))
          : '';
    }
    return [row];
  }

  return [];
}

function escapeCsvCell(val: string | number | undefined): string {
  if (val === undefined || val === null) return '';
  const s = String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Serialize catalog export rows into RFC-4180 CSV text. */
export function formatCatalogRowsAsCsv(rows: Array<Record<string, string | number>>): string {
  if (rows.length === 0) return '';
  const headerSet = new Set<string>();
  for (const row of rows) {
    for (const k of Object.keys(row)) headerSet.add(k);
  }
  const headers = Array.from(headerSet);
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(','));
  }
  return lines.join('\n');
}

function escapeLatexText(raw: string): string {
  return raw.replace(/([\\_%&#{}$])/g, '\\$1');
}

/** Format covering-fraction radial bins into an ApJ/MNRAS-ready LaTeX tabular snippet. */
export function formatCoveringFractionLatexTable(
  bins: CoveringFractionBin[],
  ionLabel: string,
  threshLogN: number,
  unit = 'kpc',
): string {
  const safeIon = escapeLatexText(ionLabel);
  const safeUnit = escapeLatexText(unit);
  const lines: string[] = [
    '\\begin{tabular}{cccc}',
    '\\hline',
    `Impact Parameter (${safeUnit}) & $k / n$ & $f_c$ (${safeIon}, $\\log N > ${threshLogN.toFixed(2)}$) & $1\\sigma$ Wilson Interval \\\\`,
    '\\hline',
  ];
  for (const bin of bins) {
    const bRange = `${bin.bLo.toFixed(1)}--${bin.bHi.toFixed(1)}`;
    const frac = `${bin.k}/${bin.n}`;
    const fcStr = bin.fc.toFixed(3);
    const errLo = Math.max(0, bin.fc - bin.lo).toFixed(3);
    const errHi = Math.max(0, bin.hi - bin.fc).toFixed(3);
    lines.push(`${bRange} & ${frac} & $${fcStr}$ & $${fcStr}_{-${errLo}}^{+${errHi}}$ \\\\`);
  }
  lines.push('\\hline', '\\end{tabular}');
  return lines.join('\n');
}
