import { formatPhysicalLength, type AzimuthalBin } from '../../api/client';
import type {
  AnalysisIonKey,
  CosmicObject,
  PhaseParcelPoint,
  RadialSightlinePoint,
} from '../../types';
import { classifyIonRatioCloudyRegime } from './analysisIonRatioDiagnostic';
import { phaseName, sampleCloudyFion } from './analysisStats';
import type {
  AnalysisPhaseColorMode,
  CloudyIonLocusSlice,
  CloudyIonRatioBand,
  CoveringFractionBin,
  IonIonPoint,
  PlotRect,
} from './analysisTypes';

export interface AzimuthalPolarTooltipInput {
  pt: RadialSightlinePoint;
  phiDeg: number;
  unit: CosmicObject['unit'];
  selectedIon: AnalysisIonKey;
  /** When true, formats the post-click active confirmation tooltip (no zoneTag, forced ACTIVE). */
  isClickConfirmation?: boolean;
}

export interface CoveringFractionBinTooltipInput {
  binIndex: number;
  bin: CoveringFractionBin;
  unit: CosmicObject['unit'];
  fcThreshold: number;
}

export interface IonIonTooltipInput {
  item: IonIonPoint;
  unit: CosmicObject['unit'];
  selectedIonX: AnalysisIonKey;
  selectedIonY: AnalysisIonKey;
  showCloudyRatio?: boolean;
  activeCloudyRatio?: CloudyIonRatioBand | null;
  /** When true, omits CLOUDY regime tag and forces the ACTIVE suffix (click confirmation). */
  isClickConfirmation?: boolean;
}

export interface RadialPointTooltipInput {
  pt: RadialSightlinePoint;
  unit: CosmicObject['unit'];
  selectedIon: AnalysisIonKey;
  /** When true, forces the ACTIVE suffix (click confirmation). */
  isClickConfirmation?: boolean;
}

export interface PhaseParcelTooltipInput {
  parcel: PhaseParcelPoint;
  phaseColorMode: AnalysisPhaseColorMode;
  activeCloudySlice: CloudyIonLocusSlice | null;
}

/**
 * Classify a folded azimuthal angle Φ ∈ [0°, 90°] into Disk, Intermediate, or Outflow zone.
 */
export function formatAzimuthalZoneTag(phiDeg: number): string {
  return phiDeg <= 30 ? 'Major (Disk)' : phiDeg >= 60 ? 'Minor (Outflow)' : 'Intermediate';
}

/**
 * Format the hover or click-confirmation tooltip for a sightline on the Azimuthal Polar Map.
 */
export function formatAzimuthalPolarTooltip(input: AzimuthalPolarTooltipInput): string {
  const { pt, phiDeg, unit, selectedIon, isClickConfirmation = false } = input;
  const bStr = formatPhysicalLength(pt.bPhys, unit, false);
  const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
  if (isClickConfirmation) {
    return `${rayLabel} (${pt.id})  |  b = ${bStr}\nΦ = ${phiDeg.toFixed(1)}° (θ = ${Math.round(pt.azimuthDeg)}°)  |  log₁₀ N(${selectedIon}) = ${pt.logN.toFixed(2)}  |  ACTIVE`;
  }
  const zoneTag = formatAzimuthalZoneTag(phiDeg);
  const activeTag = pt.isActive ? '  |  ACTIVE' : '  |  Click to jump';
  return `${rayLabel} (${pt.id})  |  b = ${bStr}\nΦ = ${phiDeg.toFixed(1)}° (θ = ${Math.round(pt.azimuthDeg)}°, ${zoneTag})  |  log₁₀ N(${selectedIon}) = ${pt.logN.toFixed(2)}${activeTag}`;
}

/**
 * Format the hover tooltip for a Φ-bin on the Azimuthal Bimodality Profile.
 */
export function formatAzimuthalBinTooltip(bin: AzimuthalBin): string {
  const medTxt =
    bin.median_log_n !== null && bin.p25_log_n !== null && bin.p75_log_n !== null
      ? `Med log N = ${bin.median_log_n.toFixed(2)} [${bin.p25_log_n.toFixed(2)}, ${bin.p75_log_n.toFixed(2)}]`
      : 'No sightlines in bin';
  const plusErr = Math.max(0, bin.fc_hi68 - bin.fc).toFixed(2);
  const minusErr = Math.max(0, bin.fc - bin.fc_lo68).toFixed(2);
  const fcTxt =
    bin.n_rays > 0
      ? `f_c = ${bin.fc.toFixed(2)} (+${plusErr}/−${minusErr})  (${bin.n_detected}/${bin.n_rays})`
      : 'f_c = —';
  return `Φ ∈ [${Math.round(bin.phi_lo)}°, ${Math.round(bin.phi_hi)}°]  |  ${bin.n_rays} rays\n${medTxt}  |  ${fcTxt}`;
}

/**
 * Format the hover tooltip for a radial annulus bin on the Covering Fraction profile.
 */
export function formatCoveringFractionBinTooltip(
  input: CoveringFractionBinTooltipInput,
): string {
  const { binIndex, bin, unit, fcThreshold } = input;
  const bLoStr = formatPhysicalLength(bin.bLo, unit, true);
  const bHiStr = formatPhysicalLength(bin.bHi, unit, false);
  const plusErr = Math.max(0, bin.hi - bin.fc);
  const minusErr = Math.max(0, bin.fc - bin.lo);
  return `Annulus #${binIndex + 1}  |  b = ${bLoStr}–${bHiStr}  |  f_c = ${bin.fc.toFixed(2)} (+${plusErr.toFixed(2)}/−${minusErr.toFixed(2)})  (${bin.k}/${bin.n} > 10^${fcThreshold.toFixed(1)})`;
}

/**
 * Format the hover or click-confirmation tooltip for a sightline on the Ion-Ion Diagnostic plot.
 */
export function formatIonIonHoverTooltip(input: IonIonTooltipInput): string {
  const {
    item,
    unit,
    selectedIonX,
    selectedIonY,
    showCloudyRatio = false,
    activeCloudyRatio = null,
    isClickConfirmation = false,
  } = input;
  const { pt, logNX, logNY, logRatio } = item;
  const bStr = formatPhysicalLength(pt.bPhys, unit, false);
  const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
  const sign = logRatio >= 0 ? '+' : '';

  if (isClickConfirmation) {
    return `${rayLabel} (${pt.id})  |  b = ${bStr}  |  log N(${selectedIonX}) = ${logNX.toFixed(2)}  |  log N(${selectedIonY}) = ${logNY.toFixed(2)}  |  log(Y/X) = ${sign}${logRatio.toFixed(2)}  |  ACTIVE`;
  }

  const regime = classifyIonRatioCloudyRegime(logRatio, activeCloudyRatio, showCloudyRatio);
  const cloudyTag = regime ? `  |  CLOUDY ${regime}` : '';
  const activeTag = pt.isActive ? '  |  ACTIVE' : '  |  Click to jump';
  return `${rayLabel} (${pt.id})  |  b = ${bStr}  |  log N(${selectedIonX}) = ${logNX.toFixed(2)}  |  log N(${selectedIonY}) = ${logNY.toFixed(2)}  |  log(Y/X) = ${sign}${logRatio.toFixed(2)}${cloudyTag}${activeTag}`;
}

/**
 * Format the hover or click-confirmation tooltip for a sightline on the Radial Column Density Profile.
 */
export function formatRadialPointTooltip(input: RadialPointTooltipInput): string {
  const { pt, unit, selectedIon, isClickConfirmation = false } = input;
  const bStr = formatPhysicalLength(pt.bPhys, unit, false);
  const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
  const activeTag = isClickConfirmation || pt.isActive ? '  |  ACTIVE' : '  |  Click to jump';
  return `${rayLabel} (${pt.id})  |  b = ${bStr}  |  log₁₀ N(${selectedIon}) = ${pt.logN.toFixed(2)}${activeTag}`;
}

/**
 * Format the two-line hover summary for a gas parcel on the Thermodynamic Phase Diagram.
 */
export function formatPhaseParcelTooltip(input: PhaseParcelTooltipInput): string {
  const { parcel, phaseColorMode, activeCloudySlice } = input;
  const logP = parcel.logNh + parcel.logT;
  const tag = parcel.ionTag ? `${parcel.ionTag}  |  ` : '';
  const modeDetail =
    phaseColorMode === 'phase'
      ? phaseName(parcel.logT)
      : `log Z/Z☉ = ${parcel.logZ >= 0 ? '+' : ''}${parcel.logZ.toFixed(2)}`;
  let cloudyDetail = '';
  if (activeCloudySlice) {
    const fVal = sampleCloudyFion(activeCloudySlice, parcel.logNh, parcel.logT);
    if (fVal !== null) {
      cloudyDetail = `  |  f(${activeCloudySlice.ion}) = ${fVal.toFixed(2)}`;
    }
  }
  const vSign = parcel.vLosKms >= 0 ? '+' : '';
  const line1 = `${tag}log nH = ${parcel.logNh.toFixed(2)}  |  log T = ${parcel.logT.toFixed(2)}${cloudyDetail}`;
  const line2 = `${modeDetail}  |  log P/k = ${logP.toFixed(1)}  |  v_LOS = ${vSign}${Math.round(parcel.vLosKms)} km/s`;
  return `${line1}\n${line2}`;
}

/**
 * Compute the CSS maxWidth string for a tooltip clamped inside a plot card.
 */
export function computeTooltipMaxWidth(clampRect?: PlotRect): string {
  return clampRect ? `${Math.min(320, Math.max(140, Math.floor(clampRect.w - 16)))}px` : '';
}
