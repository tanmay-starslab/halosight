import type {
  IonColumnContribution,
  LosParcelPayload,
  SelectionSubset,
  SubsetIonFluxOverlay,
} from '../state/selection';
import type { LosProfileSample } from '../types';

export interface ActiveVelocityBrushWindow {
  vMin: number;
  vMax: number;
  color: string;
  name: string;
}

export interface SubsetFluxOverlaySeries {
  velocity_kms: number[];
  flux_subset: number[];
  color: string;
  isExactBackend: boolean;
}

const LIGHT_MODE_STROKE_MAP: Record<string, string> = {
  '#38bdf8': '#0369a1',
  '#f59e0b': '#b45309',
  '#10b981': '#047857',
  '#f43f5e': '#be123c',
  '#a78bfa': '#6d28d9',
  '#fb923c': '#c2410c',
};

/**
 * Return a WCAG 2.2 AA high-contrast stroke color for the active subset overlay
 * in both Dark and Light themes (maps bright dark-mode hues to deep >=5:1 tones on light canvas).
 */
export function resolveSubsetStrokeColor(color: string, isLight: boolean): string {
  const normalized = color.trim().toLowerCase();
  if (!isLight) return color;
  return LIGHT_MODE_STROKE_MAP[normalized] ?? color;
}

/** Map a canvas pixel X inside `[plotX, plotX + plotW]` to velocity in `[-velWindowKms, +velWindowKms]`. */
export function pixelXToVelocity(
  xPx: number,
  plotX: number,
  plotW: number,
  velWindowKms: number,
): number {
  const safeW = Number.isFinite(plotW) ? Math.max(1, plotW) : 1;
  const safeWin = Number.isFinite(velWindowKms) ? Math.max(1, Math.abs(velWindowKms)) : 1;
  if (!Number.isFinite(plotX) || Number.isNaN(xPx)) return 0;
  const rawFrac = (xPx - plotX) / safeW;
  if (Number.isNaN(rawFrac)) return 0;
  const frac = Math.max(0, Math.min(1, rawFrac));
  return (frac * 2 - 1) * safeWin;
}

/** Map a velocity in `[-velWindowKms, +velWindowKms]` to canvas pixel X inside `[plotX, plotX + plotW]`. */
export function velocityToPixelX(
  vKms: number,
  plotX: number,
  plotW: number,
  velWindowKms: number,
): number {
  const safeX = Number.isFinite(plotX) ? plotX : 0;
  const safeW = Number.isFinite(plotW) ? Math.max(1, plotW) : 1;
  const safeWin = Number.isFinite(velWindowKms) ? Math.max(1, Math.abs(velWindowKms)) : 1;
  if (Number.isNaN(vKms)) return safeX + 0.5 * safeW;
  const clampedV = Math.max(-safeWin, Math.min(safeWin, vKms));
  const twoWin = 2 * safeWin;
  const frac = Number.isFinite(twoWin)
    ? (clampedV + safeWin) / twoWin
    : 0.5 * (clampedV / safeWin + 1);
  return safeX + frac * safeW;
}

/** Normalize, clamp, and enforce a minimum width on a dragged velocity window `[vA, vB]`. */
export function normalizeVelocityWindow(
  vA: number,
  vB: number,
  velWindowKms: number,
  minWidthKms = 2,
): [number, number] | null {
  if (!Number.isFinite(vA) || !Number.isFinite(vB) || !Number.isFinite(velWindowKms)) {
    return null;
  }
  const safeMin = Number.isNaN(minWidthKms) ? 2 : Math.max(0, minWidthKms);
  const safeWin = Math.max(1, Math.abs(velWindowKms));
  const lo = Math.max(-safeWin, Math.min(safeWin, Math.min(vA, vB)));
  const hi = Math.max(-safeWin, Math.min(safeWin, Math.max(vA, vB)));
  if (hi - lo < safeMin) return null;
  return [lo, hi];
}

/** Extract the active `vlos_kms` `range1d` velocity window from enabled subsets (if present). */
export function extractActiveVelocityRange(
  subsets: readonly SelectionSubset[],
): ActiveVelocityBrushWindow | null {
  const enabled = subsets.filter((s) => s.enabled);
  for (let i = enabled.length - 1; i >= 0; i--) {
    const sub = enabled[i];
    if (!Array.isArray(sub.predicates)) continue;
    for (const pred of sub.predicates) {
      if (pred.kind === 'range1d' && pred.field === 'vlos_kms') {
        const lo = Math.min(pred.min, pred.max);
        const hi = Math.max(pred.min, pred.max);
        if (Number.isFinite(lo) && Number.isFinite(hi)) {
          return { vMin: lo, vMax: hi, color: sub.color, name: sub.name };
        }
      }
    }
  }
  return null;
}

/** Normalize an ion identifier or display label (e.g. `"O VI 1031.9"`, `"OVI_1032"`) to `"ovi"`. */
export function canonicalIonKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withoutWave = trimmed.replace(/\s+\d+(?:\.\d+)?\s*(?:A|Å)?$/i, '').trim();
  const firstToken = withoutWave.split(/[_-]+/)[0] ?? withoutWave;
  return firstToken.replace(/[^a-zA-Z]/g, '').toLowerCase();
}

/** Find the backend `SubsetIonFluxOverlay` matching a spectrum panel's `ionId` or `label`. */
export function findSubsetProfileForIon(
  profiles: readonly SubsetIonFluxOverlay[] | undefined,
  ionId: string,
  label?: string,
): SubsetIonFluxOverlay | null {
  if (!profiles || profiles.length === 0) return null;
  const keyId = canonicalIonKey(ionId);
  const keyLabel = label ? canonicalIonKey(label) : '';
  for (const p of profiles) {
    const pIon = canonicalIonKey(p.ion);
    if (keyId && pIon === keyId) return p;
    if (keyLabel && pIon === keyLabel) return p;
    const pLbl = canonicalIonKey(p.label);
    if (keyId && pLbl === keyId) return p;
    if (keyLabel && pLbl === keyLabel) return p;
  }
  return null;
}

/**
 * Immediate client-side subset flux preview while `/api/selection/evaluate` is in flight
 * or when viewing hosted spectra without raw LOS parcels. Isolates the total spectrum
 * absorption inside `[vMinKms, vMaxKms]` with a smooth cosine taper at the edges.
 */
export function buildLocalSubsetFluxFallback(
  spec: { velocity: ArrayLike<number>; intrinsic: ArrayLike<number>; voigtFit: ArrayLike<number> },
  vMinKms: number,
  vMaxKms: number,
  taperKms = 8,
): { velocity_kms: number[]; flux_subset: number[] } {
  const lo = Math.min(vMinKms, vMaxKms);
  const hi = Math.max(vMinKms, vMaxKms);
  const srcFlux =
    spec.intrinsic.length === spec.velocity.length
      ? spec.intrinsic
      : spec.voigtFit.length === spec.velocity.length
        ? spec.voigtFit
        : [];
  const n = spec.velocity.length;
  const velocity_kms = new Array<number>(n);
  const flux_subset = new Array<number>(n);
  const safeTaper = Number.isFinite(taperKms) ? Math.max(1e-3, taperKms) : 8;
  const windowValid = !Number.isNaN(lo) && !Number.isNaN(hi);

  for (let i = 0; i < n; i++) {
    const v = spec.velocity[i];
    velocity_kms[i] = v;
    const f = srcFlux[i] ?? 1.0;
    let w = 0.0;
    if (windowValid && Number.isFinite(v)) {
      if (v >= lo && v <= hi) {
        w = 1.0;
      } else {
        const dist = v < lo ? lo - v : v - hi;
        if (dist < safeTaper) {
          w = 0.5 * (1.0 + Math.cos((Math.PI * dist) / safeTaper));
        }
      }
    }
    const clampedF = Number.isFinite(f) ? Math.max(0.0, Math.min(1.0, f)) : 1.0;
    flux_subset[i] = w >= 1.0 ? clampedF : w <= 0.0 ? 1.0 : 1.0 - w * (1.0 - clampedF);
  }
  return { velocity_kms, flux_subset };
}

/**
 * Resolve the subset flux overlay series for a single ion panel.
 * Only uses backend `subset_ion_profiles` when they were synthesized on explicit LOS parcels
 * matching the displayed sightline (`losIsReference === false`); otherwise falls back to
 * `buildLocalSubsetFluxFallback()` for velocity-window brushes so `F_subset(v) >= F_total(v)`
 * always holds on hosted/library spectra.
 */
export function resolveSubsetOverlaySeries(
  spec: {
    ionId: string;
    label: string;
    velocity: ArrayLike<number>;
    intrinsic: ArrayLike<number>;
    voigtFit: ArrayLike<number>;
  },
  subsets: readonly SelectionSubset[],
  profiles: readonly SubsetIonFluxOverlay[] | undefined,
  liveDragWindow: [number, number] | null = null,
  losIsReference = false,
): SubsetFluxOverlaySeries | null {
  const enabled = subsets.filter((s) => s.enabled);
  const activeColor = enabled[enabled.length - 1]?.color || '#38bdf8';

  if (liveDragWindow) {
    if (!Number.isFinite(liveDragWindow[0]) || !Number.isFinite(liveDragWindow[1])) {
      return null;
    }
    const local = buildLocalSubsetFluxFallback(spec, liveDragWindow[0], liveDragWindow[1]);
    return {
      velocity_kms: local.velocity_kms,
      flux_subset: local.flux_subset,
      color: activeColor,
      isExactBackend: false,
    };
  }

  if (enabled.length === 0) return null;

  if (!losIsReference) {
    const backendMatch = findSubsetProfileForIon(profiles, spec.ionId, spec.label);
    if (
      backendMatch &&
      backendMatch.velocity_kms.length > 1 &&
      backendMatch.flux_subset.length === backendMatch.velocity_kms.length &&
      backendMatch.velocity_kms.every(Number.isFinite) &&
      backendMatch.flux_subset.every(Number.isFinite)
    ) {
      return {
        velocity_kms: backendMatch.velocity_kms,
        flux_subset: backendMatch.flux_subset,
        color: activeColor,
        isExactBackend: true,
      };
    }
  }

  const velWin = extractActiveVelocityRange(enabled);
  if (velWin) {
    const local = buildLocalSubsetFluxFallback(spec, velWin.vMin, velWin.vMax);
    return {
      velocity_kms: local.velocity_kms,
      flux_subset: local.flux_subset,
      color: velWin.color || activeColor,
      isExactBackend: false,
    };
  }

  return null;
}

export interface SubsetBadgeLabelInput {
  activeSubsetName: string;
  brushIonLabel: string | null;
  velocityWindow: readonly [number, number] | null;
  selectedIonId: string | null;
  ionContributions: readonly IonColumnContribution[];
  massFraction: number | null;
  hasExplicitLos: boolean;
}

function fmtSignedVel(v: number): string {
  const r = Math.round(v);
  return r >= 0 ? `+${r}` : `${r}`;
}

/**
 * Format the docked brushed-subset status badge text.
 * Resolves the active ion from `brushIonLabel` when present, and omits synthetic-chord
 * `log N` numbers on hosted/library sightlines (`hasExplicitLos === false`).
 */
export function formatSubsetBadgeLabel(input: SubsetBadgeLabelInput): string {
  const brushIon = input.brushIonLabel?.trim() || '';
  const hasMassFrac =
    typeof input.massFraction === 'number' && Number.isFinite(input.massFraction);
  const fmSuffix = hasMassFrac ? `; f_M ${(input.massFraction! * 100).toFixed(1)}%` : '';

  if (input.hasExplicitLos) {
    const focusRaw = canonicalIonKey(brushIon || input.selectedIonId || 'OVI') || 'ovi';
    let match =
      input.ionContributions.find((c) => canonicalIonKey(c.ion) === focusRaw) ??
      input.ionContributions.find((c) => c.ion === 'OVI') ??
      input.ionContributions.find((c) => c.contribution_frac > 0) ??
      input.ionContributions[0] ??
      null;

    if (match && (!Number.isFinite(match.contribution_frac) || match.contribution_frac <= 0)) {
      const topActive = input.ionContributions
        .filter(
          (c) =>
            Number.isFinite(c.contribution_frac) &&
            c.contribution_frac > 0 &&
            Number.isFinite(c.total_log_n) &&
            c.total_log_n > 10,
        )
        .sort((a, b) => b.contribution_frac - a.contribution_frac)[0];
      if (topActive) match = topActive;
    }

    if (match && Number.isFinite(match.total_log_n) && match.total_log_n > 0) {
      const safeFrac = Number.isFinite(match.contribution_frac)
        ? Math.max(0, Math.min(1, match.contribution_frac))
        : 0;
      const pct = Math.round(safeFrac * 100);
      const matchIonKey = canonicalIonKey(match.ion);
      const brushIonKey = brushIon ? canonicalIonKey(brushIon) : '';
      const ionDisp =
        brushIon && brushIonKey && matchIonKey === brushIonKey
          ? brushIon
          : match.ion.replace(/^([A-Z][a-z]?)([IVX]+)$/, '$1 $2');
      const subStr =
        Number.isFinite(match.subset_log_n) && match.subset_log_n > 0
          ? match.subset_log_n.toFixed(2)
          : '<10';
      return `Brushed: ${ionDisp} ${pct}% of log N (${subStr} / ${match.total_log_n.toFixed(2)})`;
    }
  }

  if (
    input.velocityWindow &&
    Number.isFinite(input.velocityWindow[0]) &&
    Number.isFinite(input.velocityWindow[1])
  ) {
    const lo = Math.min(input.velocityWindow[0], input.velocityWindow[1]);
    const hi = Math.max(input.velocityWindow[0], input.velocityWindow[1]);
    const winStr = `[${fmtSignedVel(lo)}, ${fmtSignedVel(hi)}] km/s`;
    if (brushIon) {
      return `Brushed: ${brushIon} ${winStr}${fmSuffix}`;
    }
    return `Brushed: ${winStr}${fmSuffix}`;
  }

  return `Brushed: ${input.activeSubsetName}${fmSuffix}`;
}

/** Convert SpectraPane's `LosProfileSample[]` to backend `LosParcelPayload[]`. */
export function buildLosParcelsFromProfile(
  losProfile: readonly LosProfileSample[] | null | undefined,
  boxSizeKpc: number,
): LosParcelPayload[] | undefined {
  if (!losProfile || losProfile.length === 0) return undefined;
  const safeBox = Number.isFinite(boxSizeKpc) && boxSizeKpc > 0 ? boxSizeKpc : 0;
  const n = Math.min(losProfile.length, 256);
  const defaultDl = Math.max(0.5, safeBox / Math.max(16, n));
  const out: LosParcelPayload[] = [];
  for (let i = 0; i < losProfile.length && out.length < 256; i++) {
    const p = losProfile[i];
    if (
      !p ||
      !Number.isFinite(p.log_nh) ||
      !Number.isFinite(p.log_t) ||
      !Number.isFinite(p.log_z) ||
      !Number.isFinite(p.v_los_kms)
    ) {
      continue;
    }
    const nextDiff =
      i + 1 < losProfile.length &&
      losProfile[i + 1] &&
      Number.isFinite(losProfile[i + 1].s_kpc) &&
      Number.isFinite(p.s_kpc)
        ? Math.abs(losProfile[i + 1].s_kpc - p.s_kpc)
        : Number.NaN;
    const nextDl =
      typeof p.dl_kpc === 'number' && Number.isFinite(p.dl_kpc) && p.dl_kpc > 0
        ? p.dl_kpc
        : Number.isFinite(nextDiff)
          ? Math.max(0.25, nextDiff)
          : defaultDl;
    out.push({
      log_nh: p.log_nh,
      log_t: p.log_t,
      log_z: p.log_z,
      dl_kpc: nextDl,
      v_los_kms: p.v_los_kms,
      v_r_kms: p.v_los_kms,
      b_mag_ug: 0.5,
      radius_kpc: Number.isFinite(p.s_kpc) ? Math.abs(p.s_kpc) : 0,
    });
  }
  return out.length > 0 ? out : undefined;
}
