import type { HostedSightlineMeta } from '../../api/coreClient';
import type { IonSpectrum, SpectralBand } from '../../types';

export interface ThemePalette {
  isLight: boolean;
  canvasBg: string;
  cardBg: string;
  cardBgSelected: string;
  surface2: string;
  borderHairline: string;
  borderStrong: string;
  gridLine: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  gold: string;
  accentText: string;
  accentBorder: string;
  accentSoft: string;
  emerald: string;
  noiseStroke: string;
  intrinsicStroke: string;
  voigtStroke: string;
  bandUV: string;
  bandEUV: string;
  bandXray: string;
  detect5: string;
  detect3: string;
  detectWeak: string;
  curvePalette: Record<SpectralBand, string[]>;
}

export interface IonMetrics {
  vCen: number;
  bEff: number;
  nComp: number;
  rActive: number;
  sigmaEwMa: number;
  nSigma: number;
  snrMin5: (r: number) => number;
  snrMin3: (r: number) => number;
}

export interface FacilitySpec {
  id: string;
  label: string;
  band: SpectralBand;
  r: number;
  snr: number;
  shape: 'circle' | 'diamond' | 'square' | 'triangle';
  labelDx?: number;
  labelDy?: number;
}

export interface StackStripLayout {
  spec: IonSpectrum;
  idx: number;
  y: number;
  h: number;
  plotY: number;
  plotH: number;
}

export interface StackLayout {
  w: number;
  h: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  leftLabelW: number;
  rightMetricW: number;
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
  axisY: number;
  vWin: number;
  strips: StackStripLayout[];
}

export interface CaliperKinematicsEntry {
  ewMa: number;
  ewErrMa: number;
  logNAod: number;
  saturated: boolean;
  dv90Kms: number;
  vCentroidKms: number;
}

export interface CaliperRatioEntry {
  num: string;
  den: string;
  logRatio: number;
  limit: '' | '>' | '<';
}

export interface CaliperDragState {
  pointerId: number;
  startX: number;
  startY: number;
  startVel: number;
  movedPx: number;
  dragging: boolean;
}

export interface DetectabilityLayout {
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
  rMin: number;
  rMax: number;
  snMin: number;
  snMax: number;
  railX: number;
  railW: number;
  showRail: boolean;
  railRows: Array<{ spec: IonSpectrum; y: number; h: number }>;
}

export type ActiveHostedSummary = HostedSightlineMeta;
