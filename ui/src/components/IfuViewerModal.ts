import {
  API_BASE,
  fetchPpvFits,
  fetchSyntheticIfuFits,
  fetchSyntheticIfuInstruments,
  type PpvCubeRequest,
  type SyntheticIfuCubeRequest,
  type SyntheticIfuInstrument,
} from '../api/client';
import type { WcsParams, WcsProjection } from '../lib/fitsObservatoryMath';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { decimateMinMaxPairs } from '../lib/spectralDecimation';
import { store } from '../state/store';
import {
  ensureRasterBuffer,
  getCachedRgbLut256,
  type ReusableRasterBuffer,
} from '../utils/canvasPerf';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import {
  evalStretchValue,
  Observatory2DInspector,
  planck18KpcPerArcsec,
  prepareStretchContext,
  type Map2DDescriptor,
} from './Observatory2DInspector';

import { triggerBlobDownload as triggerDownload } from '../lib/exportUtils';
export interface IfuViewerModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface SpectralAxis {
  velocity_kms: number[];
  wavelength_a: number[] | null;
  dv_kms: number;
  ctype3: string;
  cunit3: string;
  rest_freq_hz: number | null;
  rest_wav_a: number | null;
}

interface IfuMetadata {
  name: string;
  source: string;
  telescope: string;
  nx: number;
  ny: number;
  nspec: number;
  flux_unit: string;
  vmin: number;
  vmax: number;
  rms_noise: number;
  default_ch_min: number;
  default_ch_max: number;
  redshift?: number | null;
  ctype?: [string, string, string];
  cunit?: [string, string, string];
  crval?: [number, number, number];
  cdelt?: [number, number, number];
  crpix?: [number, number, number];
  spectral_axis: SpectralAxis;
}

export interface IfuSpatialWcsInfo {
  wcs?: WcsParams;
  raDeg?: number;
  decDeg?: number;
  halfExtentKpc: number;
}

/**
 * Resolve the cube redshift from explicit source-redshift metadata (`meta.redshift`),
 * falling back to the active object redshift rather than inferring from the spectral
 * channel midpoint (which biases cubes with asymmetric velocity/wavelength coverage).
 */
export function resolveIfuCubeRedshift(
  meta: Pick<IfuMetadata, 'redshift'>,
  fallbackRedshift = 0,
): number {
  if (
    meta.redshift !== null &&
    meta.redshift !== undefined &&
    Number.isFinite(meta.redshift) &&
    meta.redshift >= 0
  ) {
    return meta.redshift;
  }
  return Number.isFinite(fallbackRedshift) && fallbackRedshift >= 0 ? fallbackRedshift : 0;
}

/**
 * Convert a rest-frame emission-line wavelength [Angstrom] to observed frame at redshift `z`.
 */
export function observedLineWavelengthA(restWavelengthA: number, redshift: number): number {
  const z = Number.isFinite(redshift) && redshift > 0 ? redshift : 0;
  return restWavelengthA * (1 + z);
}

/**
 * Derive spatial WCS and physical half-extent [kpc] directly from IFU FITS cube metadata
 * (`crval`, `cdelt`, `crpix`, `ctype`, `cunit`) instead of falling back to hardcoded defaults.
 */
export function buildIfuSpatialWcs(
  meta: Pick<IfuMetadata, 'nx' | 'ny' | 'ctype' | 'cunit' | 'crval' | 'cdelt' | 'crpix'>,
  redshift: number,
): IfuSpatialWcsInfo {
  const nx = Math.max(1, meta.nx);
  const ny = Math.max(1, meta.ny);
  const ctype1 = (meta.ctype?.[0] ?? '').trim().toUpperCase();
  const ctype2 = (meta.ctype?.[1] ?? '').trim().toUpperCase();
  const cunit1 = (meta.cunit?.[0] ?? '').trim().toLowerCase();
  const cunit2 = (meta.cunit?.[1] ?? '').trim().toLowerCase();
  const crval1 = meta.crval?.[0];
  const crval2 = meta.crval?.[1];
  const cdelt1 = meta.cdelt?.[0];
  const cdelt2 = meta.cdelt?.[1];
  const crpix1 = meta.crpix?.[0];
  const crpix2 = meta.crpix?.[1];

  const physicalKpcFactor = (u: string): number | undefined => {
    if (u === 'kpc') return 1;
    if (u === 'pc') return 1e-3;
    if (u === 'mpc') return 1e3;
    return undefined;
  };
  const angularDegFactor = (u: string): number => {
    if (u === 'arcsec' || u === 'arcsecond' || u === 'arcseconds' || u === '"') return 1 / 3600;
    if (u === 'arcmin' || u === 'arcminute' || u === 'arcminutes' || u === "'") return 1 / 60;
    if (u === 'rad' || u === 'radian' || u === 'radians') return 180 / Math.PI;
    return 1;
  };

  const kpc1 = physicalKpcFactor(cunit1);
  const kpc2 = physicalKpcFactor(cunit2);
  const isPhysical =
    kpc1 !== undefined ||
    kpc2 !== undefined ||
    ctype1.startsWith('OFFSET') ||
    ctype2.startsWith('OFFSET') ||
    ctype1.startsWith('LINEAR') ||
    ctype2.startsWith('LINEAR');

  if (isPhysical) {
    const f1 = kpc1 ?? kpc2 ?? 1;
    const f2 = kpc2 ?? kpc1 ?? 1;
    const dx = cdelt1 !== undefined && Number.isFinite(cdelt1) ? Math.abs(cdelt1 * f1) : 0;
    const dy = cdelt2 !== undefined && Number.isFinite(cdelt2) ? Math.abs(cdelt2 * f2) : 0;
    const pixKpc = dx > 0 && dy > 0 ? Math.sqrt(dx * dy) : dx || dy;
    const halfExtentKpc = pixKpc > 0 ? Math.max(0.1, Math.max(nx, ny) * 0.5 * pixKpc) : Math.max(1.0, nx * 0.5 * 0.202);
    return { halfExtentKpc };
  }

  const hasCelestialScale =
    cdelt1 !== undefined &&
    cdelt2 !== undefined &&
    Number.isFinite(cdelt1) &&
    Number.isFinite(cdelt2) &&
    cdelt1 !== 0 &&
    cdelt2 !== 0;

  if (hasCelestialScale) {
    const deg1 = angularDegFactor(cunit1);
    const deg2 = angularDegFactor(cunit2);
    const cd1Deg = cdelt1 * deg1;
    const cd2Deg = cdelt2 * deg2;
    const pixScaleArcsec = Math.sqrt(Math.abs(cd1Deg) * Math.abs(cd2Deg)) * 3600;
    const kpcPerArcsec = planck18KpcPerArcsec(redshift, 20);
    const halfExtentKpc = Math.max(0.1, Math.max(nx, ny) * 0.5 * pixScaleArcsec * kpcPerArcsec);

    if (
      crval1 !== undefined &&
      crval2 !== undefined &&
      Number.isFinite(crval1) &&
      Number.isFinite(crval2)
    ) {
      const combined = `${ctype1} ${ctype2}`;
      const projection: WcsProjection = combined.includes('-SIN')
        ? 'SIN'
        : combined.includes('-CAR')
          ? 'CAR'
          : 'TAN';
      const raDeg = crval1 * deg1;
      const decDeg = crval2 * deg2;
      const wcs: WcsParams = {
        projection,
        crpix1: crpix1 !== undefined && Number.isFinite(crpix1) ? crpix1 : (nx + 1) * 0.5,
        crpix2: crpix2 !== undefined && Number.isFinite(crpix2) ? crpix2 : (ny + 1) * 0.5,
        crval1: raDeg,
        crval2: decDeg,
        cdelt1: cd1Deg,
        cdelt2: cd2Deg,
      };
      return { wcs, raDeg, decDeg, halfExtentKpc };
    }

    return { halfExtentKpc };
  }

  return { halfExtentKpc: Math.max(1.0, nx * 0.5 * 0.202) };
}

interface MomentMaps {
  nx: number;
  ny: number;
  ch_min: number;
  ch_max: number;
  channel: number;
  channel_v_kms: number;
  sigma_clip: number;
  rms_noise: number;
  threshold: number;
  dv_kms: number;
  m0: Array<number | null>;
  m1: Array<number | null>;
  m2: Array<number | null>;
  channel_slice: Array<number | null>;
  m0_min: number;
  m0_max: number;
  m1_min: number;
  m1_max: number;
  m2_min: number;
  m2_max: number;
  slice_min: number;
  slice_max: number;
  valid_spaxels: number;
  elapsed_ms: number;
}

interface SpaxelSpectrum {
  x: number;
  y: number;
  box_radius: number;
  npix_averaged: number;
  velocity_kms: number[];
  wavelength_a: number[] | null;
  flux: number[];
  peak_flux: number;
  peak_v_kms: number;
  v_centroid_kms: number;
  sigma_v_kms: number;
  fwhm_kms: number;
  integrated_flux: number;
  flux_unit: string;
}

interface IfuLoadResponse {
  status: string;
  metadata: IfuMetadata;
  moments: MomentMaps;
  center_spaxel: SpaxelSpectrum;
}

interface RestLineMarker {
  id: string;
  label: string;
  wavelengthA: number;
  color: string;
}

// Vacuum rest wavelengths (NIST ASD): the viewer axis is vacuum because AWAV cubes are converted on load.
export const REST_LINE_MARKERS: readonly RestLineMarker[] = [
  { id: 'ha', label: 'Hα 6563', wavelengthA: 6564.614, color: '#f59e0b' },
  { id: 'oiii', label: '[O III] 5007', wavelengthA: 5008.24, color: '#38bdf8' },
  { id: 'nii', label: '[N II] 6583', wavelengthA: 6585.27, color: '#fb7185' },
  { id: 'lya', label: 'Lyα 1216', wavelengthA: 1215.6701, color: '#a78bfa' },
];

type RgbStop = readonly [number, number, number];

const CMAP_MAGMA: readonly RgbStop[] = [
  [10, 8, 28],
  [81, 18, 124],
  [183, 55, 121],
  [251, 136, 97],
  [252, 253, 191],
];

const CMAP_VIRIDIS: readonly RgbStop[] = [
  [68, 1, 84],
  [59, 82, 139],
  [33, 145, 140],
  [94, 201, 98],
  [253, 231, 37],
];

const CMAP_INFERNO: readonly RgbStop[] = [
  [8, 6, 22],
  [87, 16, 110],
  [188, 55, 84],
  [249, 142, 9],
  [252, 255, 164],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

// Diverging Blue - Ivory - Vermilion (colorblind-friendly diverging Doppler velocity palette)
const CMAP_BLUE_IVORY_VERMILION: readonly RgbStop[] = [
  [24, 78, 168],
  [78, 148, 218],
  [245, 241, 228],
  [234, 124, 74],
  [190, 42, 28],
];

function samplePalette(stops: readonly RgbStop[], tRaw: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0));
  const scaled = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - i;
  const a = stops[i];
  const b = stops[i + 1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

/** Single-transition CLOUDY lines with an exact PPV profile (summed doublets are refused server-side). */
export const PPV_LINES: ReadonlyArray<readonly [string, string]> = [
  ['Ha_6563', 'Hα 6563'],
  ['Lya_1216', 'Lyα 1216'],
  ['OIII_5007', '[O III] 5007'],
  ['NII_6583', '[N II] 6583'],
  ['CIII_977', 'C III 977'],
  ['OVII_21.6', 'O VII 21.6'],
  ['FeXXV_1.85', 'Fe XXV 1.85'],
];

/** Native field of view in spaxels per side, clamped to the synthesizer's 4..64 grid. */
export function syntheticIfuFovSpaxels(fovArcsec: number, spaxelArcsec: number): number {
  const n = Math.round(fovArcsec / spaxelArcsec);
  return Number.isFinite(n) ? Math.min(64, Math.max(4, n)) : 16;
}

function fmtNum(val: number, digits = 1): string {
  if (!Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (abs > 0 && (abs < 1e-3 || abs >= 1e5)) {
    return val.toExponential(2);
  }
  return val.toFixed(digits);
}

function robustPercentileRange(
  grid: Array<number | null>,
  loQ: number,
  hiQ: number,
  fallbackMin: number,
  fallbackMax: number,
): [number, number] {
  const vals: number[] = [];
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (v !== null && Number.isFinite(v)) vals.push(v);
  }
  if (vals.length < 8) return [fallbackMin, fallbackMax];
  vals.sort((a, b) => a - b);
  const loIdx = Math.max(0, Math.min(vals.length - 1, Math.floor((vals.length - 1) * loQ)));
  const hiIdx = Math.max(loIdx, Math.min(vals.length - 1, Math.ceil((vals.length - 1) * hiQ)));
  return [vals[loIdx], vals[hiIdx]];
}

const STYLE_ID = 'cgs-ifu-viewer-styles';
function ensureIfuStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .ifu-backdrop {
      align-items: center;
      padding: 16px;
      z-index: var(--z-modal, 200);
    }
    .ifu-card {
      width: min(1340px, calc(100vw - 32px));
      height: min(840px, calc(var(--vh, 100vh) - 32px));
      max-height: calc(var(--vh, 100vh) - 32px);
      background: rgba(13, 17, 25, 0.97);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.58);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
    }
    [data-theme='light'] .ifu-card {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.18);
      box-shadow: 0 20px 56px rgba(17, 19, 24, 0.22);
    }
    .ifu-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 11px 16px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .ifu-title-block {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .ifu-title-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--gold) 14%, transparent);
      border: 1px solid color-mix(in srgb, var(--gold) 36%, transparent);
      color: var(--gold);
      flex-shrink: 0;
    }
    .ifu-title {
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      line-height: 1.2;
    }
    .ifu-subtitle {
      font-size: 11.5px;
      color: var(--text-muted);
      margin-top: 2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 460px;
    }
    .ifu-header-controls {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
    }
    .ifu-path-input {
      width: min(330px, 34vw);
      height: 29px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font-size: 11.5px;
    }
    [data-theme='light'] .ifu-path-input {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.2);
    }
    .ifu-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 7px 16px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface-1) 65%, transparent);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    [data-theme='light'] .ifu-toolbar {
      background: #f2f0ea;
    }
    .ifu-marker-group {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .ifu-toolbar-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .ifu-marker-chip {
      height: 24px;
      padding: 0 9px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-secondary);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
    }
    .ifu-marker-chip.active {
      border-color: var(--gold);
      color: var(--text-primary);
      background: color-mix(in srgb, var(--gold) 16%, transparent);
    }
    [data-theme='light'] .ifu-marker-chip {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.16);
    }
    [data-theme='light'] .ifu-marker-chip.active {
      background: #fff6dc;
      border-color: #b45309;
      color: #111318;
    }
    .ifu-status-line {
      font-size: 11px;
      color: var(--text-muted);
      /* Shrink with an ellipsis instead of wrapping, so status text never shifts the layout. */
      flex: 1 1 0;
      min-width: 0;
      text-align: right;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ifu-status-line.error {
      color: #f87171;
    }
    .ifu-body {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-rows: minmax(0, 1.08fr) minmax(0, 0.92fr);
      gap: 10px;
      padding: 12px 16px 14px;
      overflow: hidden;
    }
    .ifu-maps-row {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      min-height: 0;
    }
    .ifu-map-card {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      overflow: hidden;
    }
    [data-theme='light'] .ifu-map-card {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.14);
    }
    .ifu-map-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 10px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .ifu-map-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .ifu-map-unit {
      font-size: 10.5px;
      color: var(--text-muted);
    }
    .ifu-map-canvas-wrap {
      flex: 1;
      min-height: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 6px;
      position: relative;
    }
    .ifu-map-canvas {
      display: block;
      width: auto;
      height: min(100%, 286px);
      max-width: 100%;
      max-height: 100%;
      aspect-ratio: 1 / 1;
      border-radius: 6px;
      cursor: crosshair;
      border: 1px solid var(--border-hairline);
    }
    .ifu-cbar-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 10px 7px;
      font-size: 10.5px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    .ifu-cbar {
      flex: 1;
      height: 7px;
      border-radius: 4px;
      border: 1px solid var(--border-hairline);
    }
    .ifu-bottom-row {
      display: grid;
      grid-template-columns: 310px minmax(0, 1fr);
      gap: 10px;
      min-height: 0;
    }
    .ifu-bottom-row.has-pv {
      grid-template-columns: 260px minmax(0, 0.95fr) minmax(0, 1.05fr);
    }
    .ifu-scrubber-card,
    .ifu-spectrum-card {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      overflow: hidden;
    }
    [data-theme='light'] .ifu-scrubber-card,
    [data-theme='light'] .ifu-spectrum-card {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.14);
    }
    .ifu-scrubber-body {
      flex: 1;
      min-height: 0;
      padding: 6px 10px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      overflow-y: auto;
    }
    .ifu-slider-row {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .ifu-slider-label {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--text-secondary);
    }
    .ifu-slider-row input[type='range'] {
      width: 100%;
      accent-color: var(--gold);
    }
    .ifu-control-split {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ifu-slice-mini-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      padding-top: 2px;
    }
    .ifu-slice-canvas {
      width: 68px;
      height: 68px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      image-rendering: pixelated;
      flex-shrink: 0;
    }
    .ifu-slice-meta {
      font-size: 11px;
      line-height: 1.45;
      color: var(--text-secondary);
    }
    .ifu-spec-stats {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 11px;
      color: var(--text-secondary);
    }
    .ifu-spec-stat-pill {
      padding: 2px 7px;
      border-radius: 5px;
      background: color-mix(in srgb, var(--bg-surface-2) 70%, transparent);
      border: 1px solid var(--border-hairline);
    }
    [data-theme='light'] .ifu-spec-stat-pill {
      background: #f2f0ea;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .ifu-spec-canvas-wrap {
      position: relative;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .ifu-spec-canvas {
      position: absolute;
      inset: 6px 10px 8px 10px;
      width: calc(100% - 20px);
      height: calc(100% - 14px);
      display: block;
    }
    @media (max-width: 980px) {
      .ifu-bottom-row {
        grid-template-columns: 1fr;
      }
      .ifu-maps-row {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }
  `;
  document.head.appendChild(style);
}

export class IfuViewerModal {
  readonly el: HTMLElement;
  private readonly opts: IfuViewerModalOptions;
  private cardEl!: HTMLElement;
  private pathInput!: HTMLInputElement;
  private instSelect!: HTMLSelectElement;
  private fovSelect!: HTMLSelectElement;
  private expSelect!: HTMLSelectElement;
  private fitsBtn!: HTMLButtonElement;
  private instruments: SyntheticIfuInstrument[] = [];
  private synthReq: SyntheticIfuCubeRequest | null = null;
  private ppvReq: PpvCubeRequest | null = null;
  private sourceSelect!: HTMLSelectElement;
  private subtitleEl!: HTMLElement;
  private statusEl!: HTMLElement;

  private m0Canvas!: HTMLCanvasElement;
  private m1Canvas!: HTMLCanvasElement;
  private m2Canvas!: HTMLCanvasElement;
  private sliceCanvas!: HTMLCanvasElement;
  private specCanvas!: HTMLCanvasElement;

  private m0Cbar!: HTMLElement;
  private m1Cbar!: HTMLElement;
  private m2Cbar!: HTMLElement;
  private m0MinEl!: HTMLElement;
  private m0MaxEl!: HTMLElement;
  private m1MinEl!: HTMLElement;
  private m1MaxEl!: HTMLElement;
  private m2MinEl!: HTMLElement;
  private m2MaxEl!: HTMLElement;
  private m0UnitEl!: HTMLElement;

  private chMinSlider!: HTMLInputElement;
  private chMaxSlider!: HTMLInputElement;
  private chCurSlider!: HTMLInputElement;
  private chMinValEl!: HTMLElement;
  private chMaxValEl!: HTMLElement;
  private chCurValEl!: HTMLElement;
  private sigmaSelect!: HTMLSelectElement;
  private sliceMetaEl!: HTMLElement;
  private specStatsEl!: HTMLElement;

  private openState = false;
  private meta: IfuMetadata | null = null;
  private moments: MomentMaps | null = null;
  private spaxel: SpaxelSpectrum | null = null;
  private selectedX = 32;
  private selectedY = 32;
  private hoverXY: { x: number; y: number } | null = null;
  private boxRadius = 0; // 0 => 1x1, 1 => 3x3, 2 => 5x5
  private sigmaClip = 2.5;
  private chMin = 0;
  private chMax = 35;
  private channel = 17;
  private activeMarkers = new Set<string>(['ha', 'nii']);
  private activeMapKey: 'm0' | 'm1' | 'm2' = 'm0';
  private momentTimer: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private focusTrap!: ModalFocusTrap;
  private loadAbort: AbortController | null = null;
  private momentsAbort: AbortController | null = null;
  private spaxelAbort: AbortController | null = null;
  private loadSeq = 0;
  private momentsSeq = 0;
  private spaxelSeq = 0;
  private inspector!: Observatory2DInspector;
  private detachCanvases: Array<() => void> = [];
  private bottomRowEl!: HTMLElement;
  private readonly mapRasterCache = new WeakMap<
    HTMLCanvasElement,
    {
      buffer: ReusableRasterBuffer;
      gridRef: Array<number | null>;
      stopsRef: readonly RgbStop[];
    }
  >();
  private readonly paletteLutCache = new WeakMap<readonly RgbStop[], Map<number, Uint8ClampedArray>>();

  constructor(opts: IfuViewerModalOptions = {}) {
    this.opts = opts;
    ensureIfuStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop ifu-backdrop';
    this.el.dataset.ifuModal = 'true';
    this.el.setAttribute('aria-hidden', 'true');

    this.inspector = new Observatory2DInspector({
      scopeId: 'ifu',
      initialStretch: 'linear',
      enablePvSlit: true,
      isHostOpen: () => this.openState,
      getActiveMap: () => this.getActiveMapDescriptor(),
      onRedraw: () => {
        this.redrawMaps();
        if (this.inspector.getLastPv()) {
          this.inspector.drawPvDiagram();
        }
      },
      onPvChange: (pv) => {
        this.bottomRowEl?.classList.toggle('has-pv', Boolean(pv));
        requestAnimationFrame(() => {
          this.drawSpectrum();
          if (pv) this.inspector.drawPvDiagram();
        });
      },
      onNotify: this.opts.onNotify,
    });

    this.renderShell();
    this.focusTrap = new ModalFocusTrap(this.cardEl);
    this.mountInspector();
    this.bindEvents();

    this.unsubStore = store.subscribe((_st, changed) => {
      if (this.openState && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawAll();
        this.inspector.redrawInspectorCanvases();
      }
    });
  }

  private mountInspector(): void {
    this.cardEl.style.position = 'relative';
    const toolbar = this.el.querySelector<HTMLElement>('.ifu-toolbar');
    if (toolbar) {
      toolbar.insertAdjacentElement('afterend', this.inspector.toolbarEl);
    }
    this.bottomRowEl = this.el.querySelector<HTMLElement>('.ifu-bottom-row')!;
    if (this.bottomRowEl) {
      this.bottomRowEl.appendChild(this.inspector.pvPanelEl);
    }
    this.cardEl.appendChild(this.inspector.drawerEl);
    this.cardEl.appendChild(this.inspector.ds9OverlayEl);
  }

  private getMapDescriptorForKey(key: 'm0' | 'm1' | 'm2'): Map2DDescriptor | null {
    if (!this.moments || !this.meta) return null;
    const grid =
      key === 'm0' ? this.moments.m0 : key === 'm1' ? this.moments.m1 : this.moments.m2;
    const unit =
      key === 'm0' ? `${this.meta.flux_unit} km/s` : 'km/s';
    const z = resolveIfuCubeRedshift(this.meta, store.get().activeObject.redshift);
    const spatial = buildIfuSpatialWcs(this.meta, z);
    return {
      width: this.moments.nx,
      height: this.moments.ny,
      values: grid,
      yUp: true,
      unit,
      label: key === 'm0' ? 'Moment 0' : key === 'm1' ? 'Moment 1' : 'Moment 2',
      halfExtentKpc: spatial.halfExtentKpc,
      redshift: z,
      raDeg: spatial.raDeg,
      decDeg: spatial.decDeg,
      wcs: spatial.wcs,
      diverging: key === 'm1',
      chMin: this.chMin,
      chMax: this.chMax,
    };
  }

  private getActiveMapDescriptor(): Map2DDescriptor | null {
    return this.getMapDescriptorForKey(this.activeMapKey);
  }

  private renderShell(): void {
    const markerChips = REST_LINE_MARKERS.map(
      (m) => `
        <button
          type="button"
          class="ifu-marker-chip${this.activeMarkers.has(m.id) ? ' active' : ''}"
          data-ifu-marker="${m.id}"
          aria-pressed="${this.activeMarkers.has(m.id)}"
        >${m.label}</button>
      `,
    ).join('');

    this.el.innerHTML = `
      <div class="ifu-card" role="dialog" aria-modal="true" aria-labelledby="cgs-ifu-title" tabindex="-1">
        <div class="ifu-header">
          <div class="ifu-title-block">
            <span class="ifu-title-badge">${iconSvg('ifu-cube', 15)}</span>
            <div>
              <div id="cgs-ifu-title" class="ifu-title">3D FITS IFU Moment-Map Viewer</div>
              <div class="ifu-subtitle mono" data-ifu-subtitle>MUSE / KCWI / iMaNGA / ALMA / VLA FITS Datacube Engine</div>
            </div>
          </div>
          <div class="ifu-header-controls">
            <input
              type="text"
              class="ifu-path-input mono"
              data-ifu-path
              placeholder="/path/to/cube.fits (MUSE, KCWI, iMaNGA, ALMA, VLA)"
              aria-label="Local 3D FITS datacube path"
            />
            <button type="button" class="primary-btn" style="height:29px;padding:0 12px;font-size:12px;" data-ifu-load-path>Load FITS</button>
            <button type="button" class="mini-pill-btn" style="height:29px;padding:0 10px;font-size:12px;" data-ifu-load-demo>Demo MUSE Hα Disk</button>
            <button type="button" class="mini-pill-btn" style="height:29px;padding:0 10px;font-size:12px;" data-ifu-export-csv>Export CSV</button>
            <button type="button" class="mini-pill-btn" style="height:29px;padding:0 10px;font-size:12px;" data-ifu-export-png>PNG</button>
            <button type="button" class="icon-btn" data-ifu-close aria-label="Close IFU Viewer" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="ifu-toolbar">
          <div class="ifu-marker-group">
            <span class="ifu-toolbar-label">Rest Lines</span>
            ${markerChips}
          </div>
          <div class="ifu-marker-group">
            <span class="ifu-toolbar-label">Instrument</span>
            <select class="rail-select mono" style="height:26px;padding:0 6px;font-size:11px;" data-ifu-source aria-label="Cube source" data-tooltip="Analytic disk, or a CLOUDY emission line from the loaded simulation's cells">
              <option value="disk">Analytic disk</option>
              ${PPV_LINES.map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}
            </select>
            <select class="rail-select mono" style="height:26px;padding:0 6px;font-size:11px;" data-ifu-instrument aria-label="IFU instrument" disabled></select>
            <select class="rail-select mono" style="height:26px;padding:0 6px;font-size:11px;" data-ifu-fov aria-label="Field of view" data-tooltip="Field of view (at most 64 spaxels per side)"></select>
            <select class="rail-select mono" style="height:26px;padding:0 6px;font-size:11px;" data-ifu-exposure aria-label="Exposure time" data-tooltip="Exposure time">
              <option value="600">10 min</option>
              <option value="3600" selected>1 h</option>
              <option value="14400">4 h</option>
              <option value="36000">10 h</option>
              <option value="100000">100 ks</option>
            </select>
            <button type="button" class="mini-pill-btn" style="height:26px;padding:0 10px;font-size:11px;" data-ifu-observe data-tooltip="Synthesize the cube with this instrument's PSF, LSF, sampling and noise">Observe</button>
            <button type="button" class="mini-pill-btn" style="height:26px;padding:0 10px;font-size:11px;" data-ifu-export-fits data-tooltip="Download the synthesized cube as FITS with WCS" disabled>Cube FITS</button>
          </div>
          <div class="ifu-status-line mono" data-ifu-status role="status" aria-live="polite">Ready</div>
        </div>

        <div class="ifu-body">
          <div class="ifu-maps-row">
            <div class="ifu-map-card">
              <div class="ifu-map-head">
                <span class="ifu-map-title">Moment 0 (Integrated Flux)</span>
                <span class="ifu-map-unit mono" data-ifu-m0-unit>flux km/s</span>
              </div>
              <div class="ifu-map-canvas-wrap">
                <canvas role="img" class="ifu-map-canvas" width="440" height="440" data-ifu-canvas="m0" aria-label="Moment 0 integrated flux map"></canvas>
              </div>
              <div class="ifu-cbar-row mono">
                <span data-ifu-m0-min>0.0</span>
                <div class="ifu-cbar" data-ifu-cbar="m0"></div>
                <span data-ifu-m0-max>1.0</span>
              </div>
            </div>

            <div class="ifu-map-card">
              <div class="ifu-map-head">
                <span class="ifu-map-title">Moment 1 (Velocity v<sub>los</sub>)</span>
                <span class="ifu-map-unit mono">km/s</span>
              </div>
              <div class="ifu-map-canvas-wrap">
                <canvas role="img" class="ifu-map-canvas" width="440" height="440" data-ifu-canvas="m1" aria-label="Moment 1 velocity field map"></canvas>
              </div>
              <div class="ifu-cbar-row mono">
                <span data-ifu-m1-min>-180</span>
                <div class="ifu-cbar" data-ifu-cbar="m1"></div>
                <span data-ifu-m1-max>+180</span>
              </div>
            </div>

            <div class="ifu-map-card">
              <div class="ifu-map-head">
                <span class="ifu-map-title">Moment 2 (Dispersion σ<sub>v</sub>)</span>
                <span class="ifu-map-unit mono">km/s</span>
              </div>
              <div class="ifu-map-canvas-wrap">
                <canvas role="img" class="ifu-map-canvas" width="440" height="440" data-ifu-canvas="m2" aria-label="Moment 2 velocity dispersion map"></canvas>
              </div>
              <div class="ifu-cbar-row mono">
                <span data-ifu-m2-min>0</span>
                <div class="ifu-cbar" data-ifu-cbar="m2"></div>
                <span data-ifu-m2-max>80</span>
              </div>
            </div>
          </div>

          <div class="ifu-bottom-row">
            <div class="ifu-scrubber-card">
              <div class="ifu-map-head">
                <span class="ifu-map-title">Spectral Slab &amp; Channel Scrubber</span>
                <span class="ifu-map-unit mono">Rayon Moments</span>
              </div>
              <div class="ifu-scrubber-body">
                <div class="ifu-slider-row">
                  <div class="ifu-slider-label">
                    <span>Slab Start (ch<sub>min</sub>)</span>
                    <span class="mono" data-ifu-chmin-val>0</span>
                  </div>
                  <input type="range" min="0" max="63" value="0" data-ifu-chmin aria-label="Minimum channel" />
                </div>
                <div class="ifu-slider-row">
                  <div class="ifu-slider-label">
                    <span>Slab End (ch<sub>max</sub>)</span>
                    <span class="mono" data-ifu-chmax-val>35</span>
                  </div>
                  <input type="range" min="0" max="63" value="35" data-ifu-chmax aria-label="Maximum channel" />
                </div>
                <div class="ifu-slider-row">
                  <div class="ifu-slider-label">
                    <span>Active Channel Slice</span>
                    <span class="mono" data-ifu-chcur-val>17</span>
                  </div>
                  <input type="range" min="0" max="63" value="17" data-ifu-chcur aria-label="Active channel slice" />
                </div>

                <div class="ifu-control-split">
                  <div class="segmented" role="group" aria-label="Spaxel aperture size">
                    <button type="button" class="segmented-btn active" data-ifu-aperture="0">1×1</button>
                    <button type="button" class="segmented-btn" data-ifu-aperture="1">3×3</button>
                    <button type="button" class="segmented-btn" data-ifu-aperture="2">5×5</button>
                  </div>
                  <label style="display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--text-secondary);">
                    <span>Clip</span>
                    <select class="rail-select mono" style="height:26px;padding:0 6px;font-size:11px;" data-ifu-sigma aria-label="Sigma clip threshold">
                      <option value="0">0σ (All)</option>
                      <option value="1.5">1.5σ</option>
                      <option value="2.5" selected>2.5σ</option>
                      <option value="3.5">3.5σ</option>
                      <option value="5.0">5.0σ</option>
                    </select>
                  </label>
                </div>

                <div class="ifu-slice-mini-wrap">
                  <canvas role="img" class="ifu-slice-canvas" width="68" height="68" data-ifu-canvas="slice" aria-label="Live channel slice preview"></canvas>
                  <div class="ifu-slice-meta mono" data-ifu-slice-meta>
                    Click any spaxel on M0 / M1 / M2 to inspect its 1D emission spectrum.
                  </div>
                </div>
              </div>
            </div>

            <div class="ifu-spectrum-card">
              <div class="ifu-map-head">
                <span class="ifu-map-title">1D Spaxel Spectrum</span>
                <div class="ifu-spec-stats mono" data-ifu-spec-stats>
                  <span class="ifu-spec-stat-pill">Spaxel (32, 32)</span>
                </div>
              </div>
              <div class="ifu-spec-canvas-wrap">
                <canvas role="img" class="ifu-spec-canvas" data-ifu-canvas="spectrum" aria-label="1D extracted spaxel spectrum"></canvas>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.cardEl = this.el.querySelector('.ifu-card')!;
    this.pathInput = this.el.querySelector('[data-ifu-path]')!;
    this.instSelect = this.el.querySelector('[data-ifu-instrument]')!;
    this.sourceSelect = this.el.querySelector('[data-ifu-source]')!;
    this.fovSelect = this.el.querySelector('[data-ifu-fov]')!;
    this.expSelect = this.el.querySelector('[data-ifu-exposure]')!;
    this.fitsBtn = this.el.querySelector('[data-ifu-export-fits]')!;
    this.subtitleEl = this.el.querySelector('[data-ifu-subtitle]')!;
    this.statusEl = this.el.querySelector('[data-ifu-status]')!;

    this.m0Canvas = this.el.querySelector('[data-ifu-canvas="m0"]')!;
    this.m1Canvas = this.el.querySelector('[data-ifu-canvas="m1"]')!;
    this.m2Canvas = this.el.querySelector('[data-ifu-canvas="m2"]')!;
    this.sliceCanvas = this.el.querySelector('[data-ifu-canvas="slice"]')!;
    this.specCanvas = this.el.querySelector('[data-ifu-canvas="spectrum"]')!;

    this.m0Cbar = this.el.querySelector('[data-ifu-cbar="m0"]')!;
    this.m1Cbar = this.el.querySelector('[data-ifu-cbar="m1"]')!;
    this.m2Cbar = this.el.querySelector('[data-ifu-cbar="m2"]')!;
    this.m0MinEl = this.el.querySelector('[data-ifu-m0-min]')!;
    this.m0MaxEl = this.el.querySelector('[data-ifu-m0-max]')!;
    this.m1MinEl = this.el.querySelector('[data-ifu-m1-min]')!;
    this.m1MaxEl = this.el.querySelector('[data-ifu-m1-max]')!;
    this.m2MinEl = this.el.querySelector('[data-ifu-m2-min]')!;
    this.m2MaxEl = this.el.querySelector('[data-ifu-m2-max]')!;
    this.m0UnitEl = this.el.querySelector('[data-ifu-m0-unit]')!;

    this.chMinSlider = this.el.querySelector('[data-ifu-chmin]')!;
    this.chMaxSlider = this.el.querySelector('[data-ifu-chmax]')!;
    this.chCurSlider = this.el.querySelector('[data-ifu-chcur]')!;
    this.chMinValEl = this.el.querySelector('[data-ifu-chmin-val]')!;
    this.chMaxValEl = this.el.querySelector('[data-ifu-chmax-val]')!;
    this.chCurValEl = this.el.querySelector('[data-ifu-chcur-val]')!;
    this.sigmaSelect = this.el.querySelector('[data-ifu-sigma]')!;
    this.sliceMetaEl = this.el.querySelector('[data-ifu-slice-meta]')!;
    this.specStatsEl = this.el.querySelector('[data-ifu-spec-stats]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });
    this.el.querySelector('[data-ifu-close]')?.addEventListener('click', () => this.close());

    this.instSelect.addEventListener('change', () => this.syncInstrumentControls());
    this.sourceSelect.addEventListener('change', () => {
      // The simulation cube applies the instrument LSF only: field and exposure do not apply.
      const sim = this.sourceSelect.value !== 'disk';
      this.fovSelect.style.display = sim ? 'none' : '';
      this.expSelect.style.display = sim ? 'none' : '';
    });
    this.el.querySelector('[data-ifu-observe]')?.addEventListener('click', () => {
      const inst = this.instruments.find((i) => i.id === this.instSelect.value);
      if (!inst) return;
      const n = Number(this.fovSelect.value);
      uisfx.play('select');
      if (this.sourceSelect.value !== 'disk') {
        void this.loadCube({ ppv: { line: this.sourceSelect.value, instrument: inst.id } });
        return;
      }
      void this.loadCube({
        synthetic: { instrument: inst.id, nx: n, ny: n, exposure_time_s: Number(this.expSelect.value) },
      });
    });
    this.fitsBtn.addEventListener('click', () => void this.exportSyntheticFits());
    this.el.querySelector('[data-ifu-load-demo]')?.addEventListener('click', () => {
      uisfx.play('select');
      void this.loadCube({ demo: 'muse_halpha' });
    });

    const loadFromPath = () => {
      const p = this.pathInput.value.trim();
      if (!p) {
        this.setStatus('Enter a local .fits cube path or click Demo MUSE Hα Disk', true);
        return;
      }
      uisfx.play('select');
      void this.loadCube({ path: p });
    };
    this.el.querySelector('[data-ifu-load-path]')?.addEventListener('click', loadFromPath);
    this.pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadFromPath();
      }
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ifu-marker]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.ifuMarker ?? '';
        if (!id) return;
        if (this.activeMarkers.has(id)) {
          this.activeMarkers.delete(id);
        } else {
          this.activeMarkers.add(id);
        }
        btn.classList.toggle('active', this.activeMarkers.has(id));
        btn.setAttribute('aria-pressed', String(this.activeMarkers.has(id)));
        uisfx.play('click');
        this.drawSpectrum();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ifu-aperture]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = Number(btn.dataset.ifuAperture);
        if (!Number.isFinite(r)) return;
        this.boxRadius = Math.max(0, Math.min(2, Math.round(r)));
        this.el.querySelectorAll<HTMLButtonElement>('[data-ifu-aperture]').forEach((b) => {
          b.classList.toggle('active', Number(b.dataset.ifuAperture) === this.boxRadius);
        });
        uisfx.play('select');
        this.updateHoverReadout();
        void this.fetchSpaxel(this.selectedX, this.selectedY);
      });
    });

    this.sigmaSelect.addEventListener('change', () => {
      const v = Number(this.sigmaSelect.value);
      this.sigmaClip = Number.isFinite(v) ? v : 2.5;
      uisfx.play('select');
      this.scheduleMomentsRefresh(0);
    });

    const onSlabInput = () => {
      let c0 = Number(this.chMinSlider.value);
      let c1 = Number(this.chMaxSlider.value);
      if (c0 > c1) {
        c1 = c0;
        this.chMaxSlider.value = String(c1);
      }
      this.chMin = c0;
      this.chMax = c1;
      this.channel = Number(this.chCurSlider.value);
      this.syncSliderReadouts();
      this.drawSpectrum();
      this.scheduleMomentsRefresh(55);
    };
    this.chMinSlider.addEventListener('input', onSlabInput);
    this.chMaxSlider.addEventListener('input', onSlabInput);
    this.chCurSlider.addEventListener('input', onSlabInput);

    const mapSpecs: Array<{ canvas: HTMLCanvasElement; key: 'm0' | 'm1' | 'm2' }> = [
      { canvas: this.m0Canvas, key: 'm0' },
      { canvas: this.m1Canvas, key: 'm1' },
      { canvas: this.m2Canvas, key: 'm2' },
    ];
    for (const { canvas, key } of mapSpecs) {
      canvas.addEventListener('mousemove', (ev) => {
        if (this.activeMapKey !== key) {
          this.activeMapKey = key;
        }
        const xy = this.canvasEventToSpaxel(canvas, ev);
        this.hoverXY = xy;
        this.updateHoverReadout();
      });
      canvas.addEventListener('mouseleave', () => {
        this.hoverXY = null;
        this.updateHoverReadout();
      });
      const detach = this.inspector.attachCanvas(
        canvas,
        (cw, ch) => ({ x: 0, y: 0, w: cw, h: ch }),
        (norm) => {
          if (!this.moments) return;
          this.activeMapKey = key;
          const x = Math.max(0, Math.min(this.moments.nx - 1, Math.floor(norm.nx * this.moments.nx)));
          const y = Math.max(
            0,
            Math.min(this.moments.ny - 1, Math.floor((1 - norm.ny) * this.moments.ny)),
          );
          this.selectedX = x;
          this.selectedY = y;
          uisfx.play('click');
          this.redrawMaps();
          void this.fetchSpaxel(x, y);
        },
        () => {
          this.activeMapKey = key;
        },
      );
      this.detachCanvases.push(detach);
    }

    this.el.querySelector('[data-ifu-export-csv]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.exportSpaxelCsv();
    });
    this.el.querySelector('[data-ifu-export-png]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.exportCompositePng();
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openState) {
          this.drawSpectrum();
          this.inspector.redrawInspectorCanvases();
        }
      });
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialPath?: string): void {
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this.cardEl) {
      this.resizeObserver.observe(this.cardEl);
    }
    this.focusTrap.activate();
    uisfx.play('popover-open');
    if (this.instruments.length === 0) void this.loadInstruments();

    if (initialPath && initialPath.trim().length > 0) {
      this.pathInput.value = initialPath.trim();
      void this.loadCube({ path: initialPath.trim() });
    } else if (!this.meta) {
      void this.loadCube({ demo: 'muse_halpha' });
    } else {
      requestAnimationFrame(() => this.redrawAll());
    }
  }

  close(opts: { silent?: boolean } = {}): void {
    if (!this.openState) return;
    this.openState = false;
    this.abortPendingRequests();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.resizeObserver?.disconnect();
    this.focusTrap.deactivate({ restoreFocus: !opts.silent });
    if (!opts.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this.abortPendingRequests();
    this.focusTrap.destroy();
    this.detachCanvases.forEach((fn) => fn());
    this.detachCanvases = [];
    this.inspector.destroy();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }

  destroy(): void {
    this.dispose();
  }

  private abortPendingRequests(): void {
    if (this.momentTimer !== null) {
      window.clearTimeout(this.momentTimer);
      this.momentTimer = null;
    }
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.momentsAbort?.abort();
    this.momentsAbort = null;
    this.spaxelAbort?.abort();
    this.spaxelAbort = null;
    this.loadSeq += 1;
    this.momentsSeq += 1;
    this.spaxelSeq += 1;
  }

  private setStatus(text: string, isError = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('error', isError);
  }

  private scheduleMomentsRefresh(delayMs: number): void {
    if (this.momentTimer !== null) {
      window.clearTimeout(this.momentTimer);
      this.momentTimer = null;
    }
    this.momentTimer = window.setTimeout(() => {
      this.momentTimer = null;
      void this.refreshMoments();
    }, delayMs);
  }

  async loadCube(req: {
    path?: string;
    demo?: string;
    synthetic?: SyntheticIfuCubeRequest;
    ppv?: PpvCubeRequest;
  }): Promise<void> {
    this.abortPendingRequests();
    const controller = new AbortController();
    this.loadAbort = controller;
    const seq = ++this.loadSeq;
    this.setStatus(
      req.ppv
        ? `Building ${this.sourceSelect.selectedOptions[0]?.textContent ?? req.ppv.line} cube from the simulation…`
        : req.synthetic
        ? `Observing with ${this.instSelect.selectedOptions[0]?.textContent ?? req.synthetic.instrument}…`
        : req.path
          ? `Loading FITS cube ${req.path}…`
          : 'Synthesizing MUSE Hα rotating disk…',
    );

    try {
      const resp = await fetch(`${API_BASE}/api/ifu/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          path: req.path,
          demo: req.demo,
          synthetic: req.synthetic,
          ppv: req.ppv,
          sigma_clip: this.sigmaClip,
        }),
      });
      const data = (await resp.json()) as IfuLoadResponse & { error?: string };
      if (seq !== this.loadSeq || controller.signal.aborted) return;
      if (!resp.ok) {
        throw new Error(data.error ?? `HTTP ${resp.status}`);
      }

      this.synthReq = req.synthetic ?? null;
      this.ppvReq = req.ppv ?? null;
      this.fitsBtn.disabled = !this.synthReq && !this.ppvReq;
      this.meta = data.metadata;
      this.moments = data.moments;
      this.spaxel = data.center_spaxel;
      this.selectedX = data.center_spaxel.x;
      this.selectedY = data.center_spaxel.y;
      this.chMin = data.moments.ch_min;
      this.chMax = data.moments.ch_max;
      this.channel = data.moments.channel;

      const maxCh = Math.max(0, this.meta.nspec - 1);
      for (const slider of [this.chMinSlider, this.chMaxSlider, this.chCurSlider]) {
        slider.min = '0';
        slider.max = String(maxCh);
      }
      this.chMinSlider.value = String(this.chMin);
      this.chMaxSlider.value = String(this.chMax);
      this.chCurSlider.value = String(this.channel);

      this.subtitleEl.textContent = `${this.meta.name} | ${this.meta.telescope} | ${this.meta.nx}×${this.meta.ny}×${this.meta.nspec} | Δv = ${fmtNum(this.meta.spectral_axis.dv_kms, 1)} km/s`;
      this.m0UnitEl.textContent = `${this.meta.flux_unit} km/s`;
      this.syncSliderReadouts();
      this.setStatus(
        `Loaded ${this.meta.nx}×${this.meta.ny}×${this.meta.nspec} cube | ${this.moments.valid_spaxels} valid spaxels | ${this.moments.elapsed_ms.toFixed(1)} ms`,
      );
      this.redrawAll();
      this.inspector.onMapDataUpdated();
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      if (seq !== this.loadSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Load failed: ${msg}`, true);
    } finally {
      if (seq === this.loadSeq && this.loadAbort === controller) {
        this.loadAbort = null;
      }
    }
  }

  private async refreshMoments(): Promise<void> {
    if (!this.meta) return;
    this.momentsAbort?.abort();
    const controller = new AbortController();
    this.momentsAbort = controller;
    const seq = ++this.momentsSeq;
    try {
      const resp = await fetch(`${API_BASE}/api/ifu/moments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          ch_min: this.chMin,
          ch_max: this.chMax,
          channel: this.channel,
          sigma_clip: this.sigmaClip,
        }),
      });
      if (seq !== this.momentsSeq || controller.signal.aborted || !resp.ok) return;
      const moments = (await resp.json()) as MomentMaps;
      if (seq !== this.momentsSeq || controller.signal.aborted) return;
      this.moments = moments;
      this.setStatus(
        `Slab [${this.moments.ch_min}..${this.moments.ch_max}] | ch ${this.moments.channel} (${fmtNum(this.moments.channel_v_kms, 1)} km/s) | ${this.moments.valid_spaxels} valid spaxels | ${this.moments.elapsed_ms.toFixed(1)} ms`,
      );
      this.redrawMaps();
      this.updateHoverReadout();
      this.inspector.onMapDataUpdated();
      void this.fetchSpaxel(this.selectedX, this.selectedY);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      // ignore transient network error during rapid scrubbing
    } finally {
      if (this.momentsAbort === controller) {
        this.momentsAbort = null;
      }
    }
  }

  private async fetchSpaxel(x: number, y: number): Promise<void> {
    if (!this.meta) return;
    this.spaxelAbort?.abort();
    const controller = new AbortController();
    this.spaxelAbort = controller;
    const seq = ++this.spaxelSeq;
    try {
      const resp = await fetch(`${API_BASE}/api/ifu/spaxel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          x,
          y,
          box_radius: this.boxRadius,
          ch_min: this.chMin,
          ch_max: this.chMax,
        }),
      });
      if (seq !== this.spaxelSeq || controller.signal.aborted || !resp.ok) return;
      const spaxel = (await resp.json()) as SpaxelSpectrum;
      if (seq !== this.spaxelSeq || controller.signal.aborted) return;
      this.spaxel = spaxel;
      this.redrawMaps();
      this.drawSpectrum();
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      // ignore transient network error
    } finally {
      if (this.spaxelAbort === controller) {
        this.spaxelAbort = null;
      }
    }
  }

  private syncSliderReadouts(): void {
    const vAxis = this.meta?.spectral_axis.velocity_kms ?? [];
    const v0 = vAxis[this.chMin] ?? 0;
    const v1 = vAxis[this.chMax] ?? 0;
    const vc = vAxis[this.channel] ?? 0;
    this.chMinValEl.textContent = `ch ${this.chMin} (${fmtNum(v0, 0)} km/s)`;
    this.chMaxValEl.textContent = `ch ${this.chMax} (${fmtNum(v1, 0)} km/s)`;
    this.chCurValEl.textContent = `ch ${this.channel} (${fmtNum(vc, 0)} km/s)`;
  }

  private canvasEventToSpaxel(
    canvas: HTMLCanvasElement,
    ev: MouseEvent,
  ): { x: number; y: number } | null {
    if (!this.moments) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const fx = Math.max(0, Math.min(0.9999, (ev.clientX - rect.left) / rect.width));
    const fy = Math.max(0, Math.min(0.9999, (ev.clientY - rect.top) / rect.height));
    const x = Math.floor(fx * this.moments.nx);
    // Flip Y so astronomical North (increasing y) is up
    const y = Math.floor((1 - fy) * this.moments.ny);
    return {
      x: Math.max(0, Math.min(this.moments.nx - 1, x)),
      y: Math.max(0, Math.min(this.moments.ny - 1, y)),
    };
  }

  private updateHoverReadout(): void {
    if (!this.moments || !this.meta) return;
    const target = this.hoverXY ?? { x: this.selectedX, y: this.selectedY };
    const idx = target.x + this.moments.nx * target.y;
    const m0 = this.moments.m0[idx];
    const m1 = this.moments.m1[idx];
    const m2 = this.moments.m2[idx];
    const ap = 2 * this.boxRadius + 1;
    const prefix = this.hoverXY ? 'Hover' : 'Locked';
    this.sliceMetaEl.innerHTML = [
      `<div><strong>${prefix} (${target.x}, ${target.y})</strong> | ${ap}×${ap} box</div>`,
      `<div>M0: ${m0 !== null && Number.isFinite(m0) ? fmtNum(m0, 2) : 'masked'}</div>`,
      `<div>M1: ${m1 !== null && Number.isFinite(m1) ? `${fmtNum(m1, 1)} km/s` : 'masked'}</div>`,
      `<div>M2: ${m2 !== null && Number.isFinite(m2) ? `${fmtNum(m2, 1)} km/s` : 'masked'}</div>`,
    ].join('');
  }

  private redrawAll(): void {
    this.redrawMaps();
    this.drawSpectrum();
    this.updateHoverReadout();
  }

  private redrawMaps(): void {
    if (!this.moments) return;
    const st = store.get();
    const isLight = st.theme === 'light';
    const isCvd = st.colorblindSafe;

    const m0Stops = isCvd ? CMAP_CIVIDIS : isLight ? CMAP_VIRIDIS : CMAP_MAGMA;
    const m1Stops = CMAP_BLUE_IVORY_VERMILION;
    const m2Stops = isCvd ? CMAP_CIVIDIS : CMAP_INFERNO;

    const [m1P02, m1P98] = robustPercentileRange(
      this.moments.m1,
      0.02,
      0.98,
      this.moments.m1_min,
      this.moments.m1_max,
    );
    const m1AbsMax = Math.max(10, Math.abs(m1P02), Math.abs(m1P98));
    const m1Min = m1P02 < 0 && m1P98 > 0 ? -m1AbsMax : m1P02;
    const m1Max = m1P02 < 0 && m1P98 > 0 ? m1AbsMax : m1P98;

    const [m2P02, m2P98] = robustPercentileRange(
      this.moments.m2,
      0.02,
      0.97,
      Math.max(0, this.moments.m2_min),
      this.moments.m2_max,
    );
    const m2Min = Math.max(0, m2P02);
    const m2Max = Math.max(m2P98, m2Min + 1.0);

    this.renderMapCanvas(
      this.m0Canvas,
      this.moments.m0,
      this.moments.nx,
      this.moments.ny,
      Math.max(0, this.moments.m0_min),
      Math.max(this.moments.m0_max, this.moments.m0_min + 1e-6),
      m0Stops,
      true,
      isLight,
      false,
      'm0',
    );
    this.renderMapCanvas(
      this.m1Canvas,
      this.moments.m1,
      this.moments.nx,
      this.moments.ny,
      m1Min,
      Math.max(m1Max, m1Min + 1e-6),
      m1Stops,
      true,
      isLight,
      true,
      'm1',
    );
    this.renderMapCanvas(
      this.m2Canvas,
      this.moments.m2,
      this.moments.nx,
      this.moments.ny,
      m2Min,
      m2Max,
      m2Stops,
      true,
      isLight,
      false,
      'm2',
    );
    this.renderMapCanvas(
      this.sliceCanvas,
      this.moments.channel_slice,
      this.moments.nx,
      this.moments.ny,
      this.moments.slice_min,
      Math.max(this.moments.slice_max, this.moments.slice_min + 1e-6),
      m0Stops,
      false,
      isLight,
      false,
      null,
    );

    const makeGrad = (stops: readonly RgbStop[]) =>
      `linear-gradient(90deg, ${stops.map(([r, g, b]) => `rgb(${r},${g},${b})`).join(', ')})`;
    this.m0Cbar.style.background = makeGrad(m0Stops);
    this.m1Cbar.style.background = makeGrad(m1Stops);
    this.m2Cbar.style.background = makeGrad(m2Stops);

    this.m0MinEl.textContent = fmtNum(Math.max(0, this.moments.m0_min), 1);
    this.m0MaxEl.textContent = fmtNum(this.moments.m0_max, 1);
    this.m1MinEl.textContent = fmtNum(m1Min, 0);
    this.m1MaxEl.textContent = fmtNum(m1Max, 0);
    this.m2MinEl.textContent = fmtNum(m2Min, 0);
    this.m2MaxEl.textContent = fmtNum(m2Max, 0);
  }

  private renderMapCanvas(
    canvas: HTMLCanvasElement,
    grid: Array<number | null>,
    nx: number,
    ny: number,
    vmin: number,
    vmax: number,
    stops: readonly RgbStop[],
    drawCrosshair: boolean,
    isLight: boolean,
    diverging: boolean,
    overlayKey: 'm0' | 'm1' | 'm2' | null,
  ): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;

    const stretch = this.inspector.getStretch();
    const contrast = this.inspector.getContrast();
    const bias = this.inspector.getBias();
    const cacheKey = `${nx}x${ny}|${vmin}|${vmax}|${stretch}|${contrast}|${bias}|${isLight ? 1 : 0}|${diverging ? 1 : 0}`;
    const existing = this.mapRasterCache.get(canvas);
    let buf: ReusableRasterBuffer | null = existing?.buffer ?? null;

    const cacheHit =
      existing !== undefined &&
      existing.gridRef === grid &&
      existing.stopsRef === stops &&
      existing.buffer.cacheKey === cacheKey;

    if (!cacheHit) {
      buf = ensureRasterBuffer(buf, nx, ny);
      if (!buf) return;
      const img = buf.imageData;
      const data = img.data;
      const bgR = isLight ? 232 : 18;
      const bgG = isLight ? 230 : 22;
      const bgB = isLight ? 224 : 32;
      const sctx = prepareStretchContext(
        grid,
        vmin,
        vmax,
        stretch,
        diverging,
        false,
        contrast,
        bias,
      );
      const lut = getCachedRgbLut256(this.paletteLutCache, stops, (t) => samplePalette(stops, t), 1);

      for (let y = 0; y < ny; y++) {
        const drawY = ny - 1 - y; // North up
        const rowGridOff = nx * y;
        const rowDrawOff = drawY * nx;
        for (let x = 0; x < nx; x++) {
          const val = grid[x + rowGridOff];
          const p = (rowDrawOff + x) * 4;
          if (val === null || !Number.isFinite(val)) {
            data[p] = bgR;
            data[p + 1] = bgG;
            data[p + 2] = bgB;
            data[p + 3] = 255;
          } else {
            const t = evalStretchValue(sctx, val);
            const lutIdx = t <= 0 ? 0 : t >= 1 ? 255 : (t * 255 + 0.5) | 0;
            const l = lutIdx * 3;
            data[p] = lut[l];
            data[p + 1] = lut[l + 1];
            data[p + 2] = lut[l + 2];
            data[p + 3] = 255;
          }
        }
      }
      buf.ctx.putImageData(img, 0, 0);
      buf.cacheKey = cacheKey;
      this.mapRasterCache.set(canvas, { buffer: buf, gridRef: grid, stopsRef: stops });
    }

    if (!buf) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(buf.canvas, 0, 0, w, h);

    if (drawCrosshair) {
      const px = ((this.selectedX + 0.5) / nx) * w;
      const py = ((ny - 1 - this.selectedY + 0.5) / ny) * h;
      const cellW = w / nx;
      const cellH = h / ny;

      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.85)' : 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 1.4;
      // Crosshair arms with central gap
      const gap = Math.max(5, (this.boxRadius + 0.7) * cellW);
      ctx.beginPath();
      ctx.moveTo(px - gap - 9, py);
      ctx.lineTo(px - gap, py);
      ctx.moveTo(px + gap, py);
      ctx.lineTo(px + gap + 9, py);
      ctx.moveTo(px, py - gap - 9);
      ctx.lineTo(px, py - gap);
      ctx.moveTo(px, py + gap);
      ctx.lineTo(px, py + gap + 9);
      ctx.stroke();

      // Synchronized aperture ring / box
      const apHalfW = (this.boxRadius + 0.5) * cellW;
      const apHalfH = (this.boxRadius + 0.5) * cellH;
      ctx.strokeStyle = '#f5b841';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(px - apHalfW, py - apHalfH, apHalfW * 2, apHalfH * 2);
      ctx.restore();
    }

    if (overlayKey) {
      const desc = this.getMapDescriptorForKey(overlayKey);
      if (desc) {
        this.inspector.drawMapOverlays(ctx, { x: 0, y: 0, w, h }, desc);
      }
    }
  }

  private drawSpectrum(): void {
    const sp = this.spaxel;
    const meta = this.meta;
    if (!sp || !meta) return;

    const ap = 2 * sp.box_radius + 1;
    this.specStatsEl.innerHTML = [
      `<span class="ifu-spec-stat-pill">Spaxel (${sp.x}, ${sp.y}) ${ap}×${ap}</span>`,
      `<span class="ifu-spec-stat-pill">v<sub>peak</sub> ${fmtNum(sp.peak_v_kms, 1)} km/s</span>`,
      `<span class="ifu-spec-stat-pill">σ<sub>v</sub> ${fmtNum(sp.sigma_v_kms, 1)} km/s</span>`,
      `<span class="ifu-spec-stat-pill">FWHM ${fmtNum(sp.fwhm_kms, 1)} km/s</span>`,
      `<span class="ifu-spec-stat-pill">∫ F dv ${fmtNum(sp.integrated_flux, 2)}</span>`,
    ].join('');

    const wrap = this.specCanvas.parentElement;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = Math.max(280, Math.min(1600, Math.floor((wrap?.clientWidth ?? 660) - 20)));
    const cssH = Math.max(150, Math.min(520, Math.floor((wrap?.clientHeight ?? 200) - 14)));
    if (this.specCanvas.width !== Math.round(cssW * dpr) || this.specCanvas.height !== Math.round(cssH * dpr)) {
      this.specCanvas.width = Math.round(cssW * dpr);
      this.specCanvas.height = Math.round(cssH * dpr);
    }

    const ctx = this.specCanvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const bg = isLight ? '#ffffff' : '#0b0f17';
    const gridCol = isLight ? 'rgba(17, 19, 24, 0.08)' : 'rgba(255, 255, 255, 0.08)';
    const axisCol = isLight ? 'rgba(17, 19, 24, 0.45)' : 'rgba(255, 255, 255, 0.45)';
    const textCol = isLight ? '#2c313c' : '#cbd5e1';
    const lineCol = isLight ? '#1d4ed8' : '#60a5fa';
    const fillCol = isLight ? 'rgba(29, 78, 216, 0.14)' : 'rgba(96, 165, 250, 0.16)';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cssW, cssH);

    const padL = 56;
    const padR = 16;
    const padT = 22;
    const padB = 30;
    const plotW = Math.max(40, cssW - padL - padR);
    const plotH = Math.max(40, cssH - padT - padB);

    const vArr = sp.velocity_kms;
    const fArr = sp.flux;
    if (vArr.length < 2) {
      ctx.restore();
      return;
    }

    const vMin = Math.min(...vArr);
    const vMax = Math.max(...vArr);
    const vSpan = Math.max(vMax - vMin, 1e-6);

    let fMin = Math.min(...fArr, 0);
    let fMax = Math.max(...fArr, 1e-6);
    const fPad = (fMax - fMin) * 0.12;
    fMin -= fPad * 0.4;
    fMax += fPad;
    const fSpan = Math.max(fMax - fMin, 1e-9);

    const xOfV = (v: number) => padL + ((v - vMin) / vSpan) * plotW;
    const yOfF = (f: number) => padT + (1 - (f - fMin) / fSpan) * plotH;

    // Shaded [ch_min, ch_max] integration slab
    const vSlab0 = vArr[Math.min(this.chMin, vArr.length - 1)];
    const vSlab1 = vArr[Math.min(this.chMax, vArr.length - 1)];
    const sx0 = Math.min(xOfV(vSlab0), xOfV(vSlab1));
    const sx1 = Math.max(xOfV(vSlab0), xOfV(vSlab1));
    ctx.fillStyle = isLight ? 'rgba(245, 158, 11, 0.11)' : 'rgba(245, 184, 65, 0.11)';
    ctx.fillRect(sx0, padT, Math.max(2, sx1 - sx0), plotH);

    // Subtle horizontal & vertical grid
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }
    for (let i = 0; i <= 5; i++) {
      const x = padL + (plotW * i) / 5;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }

    // Zero flux baseline
    if (fMin < 0 && fMax > 0) {
      const y0 = yOfF(0);
      ctx.strokeStyle = axisCol;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, y0);
      ctx.lineTo(padL + plotW, y0);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Rest emission-line markers redshifted to observed wavelength lambda_obs = lambda_rest * (1 + z)
    if (sp.wavelength_a && sp.wavelength_a.length === vArr.length) {
      const lamMin = Math.min(...sp.wavelength_a);
      const lamMax = Math.max(...sp.wavelength_a);
      const lamSpan = Math.max(lamMax - lamMin, 1e-6);
      const z = this.meta
        ? resolveIfuCubeRedshift(this.meta, store.get().activeObject.redshift)
        : Math.max(0, store.get().activeObject.redshift || 0);
      for (const m of REST_LINE_MARKERS) {
        if (!this.activeMarkers.has(m.id)) continue;
        const obsLamA = observedLineWavelengthA(m.wavelengthA, z);
        if (obsLamA < lamMin || obsLamA > lamMax) continue;
        // Interpolate x position from observed-frame wavelength
        const frac = (obsLamA - lamMin) / lamSpan;
        const mx = padL + frac * plotW;
        ctx.save();
        ctx.strokeStyle = m.color;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(mx, padT);
        ctx.lineTo(mx, padT + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = m.color;
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(m.label, Math.min(mx + 4, padL + plotW - 64), padT + 12);
        ctx.restore();
      }
    }

    // Active channel vertical cursor
    const vCur = vArr[Math.min(this.channel, vArr.length - 1)];
    const xCur = xOfV(vCur);
    ctx.strokeStyle = '#f5b841';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(xCur, padT);
    ctx.lineTo(xCur, padT + plotH);
    ctx.stroke();

    // Sort pairs by velocity for clean step/polyline rendering (handles descending VOPT like M61!)
    // Apply CARTA peak-preserving min/max envelope decimation when channels exceed canvas width.
    const sortedPairs = vArr.map((v, idx) => ({ v, f: fArr[idx] })).sort((a, b) => a.v - b.v);
    const maxBuckets = Math.max(64, Math.floor(plotW));
    const pairs =
      sortedPairs.length > maxBuckets * 2
        ? decimateMinMaxPairs(sortedPairs, maxBuckets)
        : sortedPairs;

    // Area fill under curve
    ctx.beginPath();
    ctx.moveTo(xOfV(pairs[0].v), yOfF(0));
    for (const pt of pairs) {
      ctx.lineTo(xOfV(pt.v), yOfF(pt.f));
    }
    ctx.lineTo(xOfV(pairs[pairs.length - 1].v), yOfF(0));
    ctx.closePath();
    ctx.fillStyle = fillCol;
    ctx.fill();

    // Step/line spectrum stroke
    ctx.beginPath();
    for (let i = 0; i < pairs.length; i++) {
      const px = xOfV(pairs[i].v);
      const py = yOfF(pairs[i].f);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 1.9;
    ctx.stroke();

    // Axes border
    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Axis tick labels
    ctx.fillStyle = textCol;
    ctx.font = '10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    for (let i = 0; i <= 5; i++) {
      const vTick = vMin + (vSpan * i) / 5;
      ctx.fillText(fmtNum(vTick, 0), padL + (plotW * i) / 5, padT + plotH + 14);
    }
    ctx.fillText('Velocity [km/s]', padL + plotW * 0.5, padT + plotH + 26);

    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const fTick = fMax - (fSpan * i) / 4;
      ctx.fillText(fmtNum(fTick, 2), padL - 6, padT + (plotH * i) / 4 + 3.5);
    }

    ctx.restore();
  }

  private async loadInstruments(): Promise<void> {
    try {
      this.instruments = await fetchSyntheticIfuInstruments();
    } catch (err) {
      this.setStatus(`Instrument list unavailable: ${err instanceof Error ? err.message : String(err)}`, true);
      return;
    }
    this.instSelect.innerHTML = this.instruments
      .map((i) => `<option value="${escapeHtml(i.id)}">${escapeHtml(i.display_name)}</option>`)
      .join('');
    this.instSelect.disabled = this.instruments.length === 0;
    this.syncInstrumentControls();
  }

  /** Field-of-view choices follow the selected instrument's native field and spaxel scale. */
  private syncInstrumentControls(): void {
    const inst = this.instruments.find((i) => i.id === this.instSelect.value);
    if (!inst) return;
    this.instSelect.dataset.tooltip =
      `R ${inst.resolving_power}, ${inst.spaxel_arcsec}″ spaxels, PSF ${inst.psf_fwhm_arcsec}″ FWHM, ` +
      `${inst.default_line_name}. ${inst.reference}`;
    const nativeN = syntheticIfuFovSpaxels(inst.fov_arcsec, inst.spaxel_arcsec);
    const choices = [...new Set([nativeN, Math.max(4, Math.round(nativeN / 2))])];
    this.fovSelect.innerHTML = choices
      .map((n) => `<option value="${n}">${fmtNum(n * inst.spaxel_arcsec, 1)}″</option>`)
      .join('');
  }

  private async exportSyntheticFits(): Promise<void> {
    const ppv = this.ppvReq;
    if (ppv) {
      this.setStatus('Writing FITS cube…');
      try {
        const filename = `halosight-ppv-${ppv.line.replace('.', 'p')}${ppv.instrument ? `-${ppv.instrument}` : ''}.fits`;
        triggerDownload(await fetchPpvFits(ppv), filename);
        this.setStatus(`Saved ${filename}`);
        this.opts.onNotify?.('Exported PPV cube FITS', filename);
      } catch (err) {
        this.setStatus(`FITS export failed: ${err instanceof Error ? err.message : String(err)}`, true);
      }
      return;
    }
    const req = this.synthReq;
    if (!req) return;
    this.setStatus('Writing FITS cube…');
    try {
      const blob = await fetchSyntheticIfuFits(req);
      const filename = `halosight-ifu-${req.instrument}-${req.nx}x${req.ny}.fits`;
      triggerDownload(blob, filename);
      this.setStatus(`Saved ${filename}`);
      this.opts.onNotify?.('Exported IFU cube FITS', filename);
    } catch (err) {
      this.setStatus(`FITS export failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  private exportSpaxelCsv(): void {
    const sp = this.spaxel;
    const meta = this.meta;
    if (!sp || !meta) return;
    const hasWave = Boolean(sp.wavelength_a && sp.wavelength_a.length === sp.flux.length);
    const header = hasWave ? 'channel,velocity_kms,wavelength_angstrom,flux' : 'channel,velocity_kms,flux';
    const lines = [header];
    for (let i = 0; i < sp.flux.length; i++) {
      const row = hasWave
        ? `${i},${sp.velocity_kms[i].toFixed(4)},${sp.wavelength_a![i].toFixed(4)},${sp.flux[i].toExponential(6)}`
        : `${i},${sp.velocity_kms[i].toFixed(4)},${sp.flux[i].toExponential(6)}`;
      lines.push(row);
    }
    const slug = meta.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 32) || 'ifu';
    const filename = `halosight-ifu-spaxel-${slug}-x${sp.x}-y${sp.y}.csv`;
    triggerDownload(new Blob([`${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' }), filename);
    this.opts.onNotify?.('Exported IFU spaxel CSV', filename);
  }

  private exportCompositePng(): void {
    if (!this.meta) return;
    const scale = 2;
    const baseW = 960;
    const baseH = 560;
    const out = document.createElement('canvas');
    out.width = baseW * scale;
    out.height = baseH * scale;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const isLight = store.get().theme === 'light';
    ctx.fillStyle = isLight ? '#faf9f5' : '#0d1119';
    ctx.fillRect(0, 0, baseW, baseH);

    ctx.fillStyle = isLight ? '#111318' : '#f1f5f9';
    ctx.font = '600 15px system-ui, sans-serif';
    ctx.fillText(`HaloSight | 3D FITS IFU: ${this.meta.name}`, 20, 28);

    const drawContain = (src: HTMLCanvasElement, x: number, y: number, tw: number, th: number) => {
      if (src.width <= 0 || src.height <= 0) return;
      const ratio = Math.min(tw / src.width, th / src.height);
      const dw = src.width * ratio;
      const dh = src.height * ratio;
      ctx.drawImage(src, x + (tw - dw) * 0.5, y + (th - dh) * 0.5, dw, dh);
    };

    const mapSize = 270;
    const labels = ['Moment 0 (Flux)', 'Moment 1 (Velocity km/s)', 'Moment 2 (Dispersion km/s)'];
    const canvases = [this.m0Canvas, this.m1Canvas, this.m2Canvas];
    for (let i = 0; i < 3; i++) {
      const x = 20 + i * 315;
      ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.fillText(labels[i], x, 50);
      drawContain(canvases[i], x, 58, mapSize, mapSize);
    }
    drawContain(this.specCanvas, 20, 344, 920, 200);
    out.toBlob((blob) => {
      if (!blob) return;
      const filename = `halosight-ifu-moments-${Date.now()}.png`;
      triggerDownload(blob, filename);
      this.opts.onNotify?.('Saved IFU Moment Maps PNG', filename);
    }, 'image/png');
  }
}
