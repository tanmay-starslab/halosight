/**
 * Drishti-inspired 2D Value-vs-Gradient-Magnitude Transfer Function Engine.
 *
 * Implements Kniss et al. (2002) and Drishti (Limaye 2012) 2D transfer-function
 * widgets (trapezoids and elliptical Gaussians) over scalar value `v` (e.g.,
 * log gas density or temperature) and normalized local gradient magnitude
 * `|grad v|` to emphasize astrophysical shocks, filaments, phase interfaces,
 * and iso-surface shells without obscuring diffuse interiors.
 *
 * Pure TypeScript module (no DOM dependencies) safe for Web Workers, WebGL2 /
 * WebGPU LUT uploads, and headless Node unit tests.
 */

import { lut as sampleColormapLut } from '../engine/colormaps';

export const TF2D_SCHEMA_VERSION = 1 as const;
export const DEFAULT_TF2D_VALUE_BINS = 256;
export const DEFAULT_TF2D_GRADIENT_BINS = 64;
export const MIN_TF2D_BINS = 2;
export const MAX_TF2D_VALUE_BINS = 1024;
export const MAX_TF2D_GRADIENT_BINS = 256;

export type RgbColor = [number, number, number];

export type TransferFunction2DPresetId =
  | 'filament-shock-boundaries'
  | 'multi-phase-core-halo'
  | 'optically-thin-emission'
  | 'iso-surface-shells';

export interface ScientificShadingParams {
  /** Ambient illumination floor in [0, 1]. */
  ambient: number;
  /** Lambertian diffuse shading weight in [0, 1]. */
  diffuse: number;
  /** Blinn-Phong specular highlight weight in [0, 1]. */
  specular: number;
  /** Blinn-Phong specular shininess exponent in [1, 128]. */
  shininess: number;
  /** Gradient-magnitude boundary boost factor in [0, 4]. */
  gradientEmphasis: number;
  /** Global opacity multiplier in [0, 2]. */
  opacityScale: number;
  /** Optically thin emission luminance lift in [0, 2]. */
  emissionBoost: number;
}

export interface TrapezoidWidget2D {
  id: string;
  label: string;
  kind: 'trapezoid';
  enabled: boolean;
  /** Scalar value axis bounds: 0 <= valueMin <= valueLow <= valueHigh <= valueMax <= 1. */
  valueMin: number;
  valueLow: number;
  valueHigh: number;
  valueMax: number;
  /** Gradient magnitude axis bounds: 0 <= gradientMin <= gradientLow <= gradientHigh <= gradientMax <= 1. */
  gradientMin: number;
  gradientLow: number;
  gradientHigh: number;
  gradientMax: number;
  /**
   * Optional Kniss+02 top-width scale factor in [0.1, 3.0] (default 1.0).
   * Values > 1 widen the scalar trapezoid at high gradient magnitudes to capture
   * boundary arches in 2D value-gradient histograms.
   */
  topWidthScale?: number;
  /** RGB color in [0, 1] at low value / low gradient. */
  colorLow: RgbColor;
  /** RGB color in [0, 1] at high value / high gradient. */
  colorHigh: RgbColor;
  /** Peak widget opacity in [0, 1]. */
  opacity: number;
  /** Optional gradient response exponent in [0.1, 8.0] (default 1.0). */
  gradientPower?: number;
}

export interface GaussianWidget2D {
  id: string;
  label: string;
  kind: 'gaussian';
  enabled: boolean;
  /** Scalar value center in [0, 1]. */
  valueCenter: number;
  /** Scalar value standard deviation in [0.005, 1.0]. */
  valueSigma: number;
  /** Gradient magnitude center in [0, 1]. */
  gradientCenter: number;
  /** Gradient magnitude standard deviation in [0.005, 1.0]. */
  gradientSigma: number;
  /** Optional correlation tilt in [-0.9, 0.9] for tilted phase/boundary arches. */
  tilt?: number;
  /** Primary RGB color in [0, 1]. */
  color: RgbColor;
  /** Optional RGB color blended toward higher gradient magnitudes. */
  edgeColor?: RgbColor;
  /** Peak widget opacity in [0, 1]. */
  opacity: number;
}

export type TransferFunction2DWidget = TrapezoidWidget2D | GaussianWidget2D;

export interface TransferFunction2DConfig {
  version: typeof TF2D_SCHEMA_VERSION;
  presetId: TransferFunction2DPresetId | 'custom';
  name: string;
  description: string;
  valueBins: number;
  gradientBins: number;
  baseColormap: string;
  baseOpacityFloor: number;
  shading: ScientificShadingParams;
  widgets: TransferFunction2DWidget[];
}

export interface TransferFunction2DLutStats {
  minAlpha: number;
  maxAlpha: number;
  meanInteriorAlpha: number;
  meanBoundaryAlpha: number;
  boundaryContrastRatio: number;
}

export interface TransferFunction2DLut {
  valueBins: number;
  gradientBins: number;
  /**
   * Row-major RGBA8 lookup table of length `valueBins * gradientBins * 4`.
   * Texel `(vIdx, gIdx)` starts at byte offset `(gIdx * valueBins + vIdx) * 4`.
   */
  rgba: Uint8Array<ArrayBuffer>;
  stats: TransferFunction2DLutStats;
}

export interface TransferFunction2DBuildOptions {
  valueBins?: number;
  gradientBins?: number;
}

export interface TransferFunction2DPresetSummary {
  id: TransferFunction2DPresetId;
  name: string;
  description: string;
}

export interface EvaluatedRgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(finiteOr(value, fallback));
  return Math.max(min, Math.min(max, n));
}

function clampUnit(value: unknown, fallback = 0): number {
  return clamp(finiteOr(value, fallback), 0, 1);
}

function sanitizeRgb(color: unknown, fallback: RgbColor): RgbColor {
  if (!Array.isArray(color) || color.length < 3) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  return [
    clampUnit(color[0], fallback[0]),
    clampUnit(color[1], fallback[1]),
    clampUnit(color[2], fallback[2]),
  ];
}

function sanitizeOrderedFour(a: unknown, b: unknown, c: unknown, d: unknown): [number, number, number, number] {
  const v0 = clampUnit(a, 0);
  const v1 = clampUnit(b, v0);
  const v2 = clampUnit(c, v1);
  const v3 = clampUnit(d, v2);
  const sorted = [v0, v1, v2, v3].sort((x, y) => x - y);
  return [sorted[0], sorted[1], sorted[2], sorted[3]];
}

export function sanitizeShadingParams(
  shading?: Partial<ScientificShadingParams> | null,
): ScientificShadingParams {
  return {
    ambient: clamp(finiteOr(shading?.ambient, 0.28), 0, 1),
    diffuse: clamp(finiteOr(shading?.diffuse, 0.62), 0, 1),
    specular: clamp(finiteOr(shading?.specular, 0.25), 0, 1),
    shininess: clamp(finiteOr(shading?.shininess, 24), 1, 128),
    gradientEmphasis: clamp(finiteOr(shading?.gradientEmphasis, 1.0), 0, 4),
    opacityScale: clamp(finiteOr(shading?.opacityScale, 1.0), 0, 2),
    emissionBoost: clamp(finiteOr(shading?.emissionBoost, 0.0), 0, 2),
  };
}

export function sanitizeWidget(
  widget: TransferFunction2DWidget,
  index = 0,
): TransferFunction2DWidget {
  const safeIndex = Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0;
  if (!widget || typeof widget !== 'object' || Array.isArray(widget)) {
    return {
      id: `widget-${safeIndex + 1}`,
      label: `Widget ${safeIndex + 1}`,
      kind: 'trapezoid',
      enabled: false,
      valueMin: 0,
      valueLow: 0,
      valueHigh: 1,
      valueMax: 1,
      gradientMin: 0,
      gradientLow: 0,
      gradientHigh: 1,
      gradientMax: 1,
      topWidthScale: 1.0,
      colorLow: [0.2, 0.65, 0.95],
      colorHigh: [0.98, 0.92, 0.78],
      opacity: 0,
      gradientPower: 1.0,
    };
  }
  const id =
    typeof widget.id === 'string' && widget.id.trim().length > 0
      ? widget.id.trim()
      : `widget-${safeIndex + 1}`;
  const label =
    typeof widget.label === 'string' && widget.label.trim().length > 0
      ? widget.label.trim()
      : `Widget ${safeIndex + 1}`;
  const enabled = typeof widget.enabled === 'boolean' ? widget.enabled : true;

  if (widget.kind === 'gaussian') {
    const color = sanitizeRgb(widget.color, [0.95, 0.72, 0.35]);
    const sanitized: GaussianWidget2D = {
      id,
      label,
      kind: 'gaussian',
      enabled,
      valueCenter: clampUnit(widget.valueCenter, 0.5),
      valueSigma: clamp(finiteOr(widget.valueSigma, 0.12), 0.005, 1.0),
      gradientCenter: clampUnit(widget.gradientCenter, 0.5),
      gradientSigma: clamp(finiteOr(widget.gradientSigma, 0.22), 0.005, 1.0),
      tilt: clamp(finiteOr(widget.tilt, 0), -0.9, 0.9),
      color,
      opacity: clampUnit(widget.opacity, 0.65),
    };
    if (widget.edgeColor !== undefined) {
      sanitized.edgeColor = sanitizeRgb(widget.edgeColor, color);
    }
    return sanitized;
  }

  const [valueMin, valueLow, valueHigh, valueMax] = sanitizeOrderedFour(
    widget.valueMin,
    widget.valueLow,
    widget.valueHigh,
    widget.valueMax,
  );
  const [gradientMin, gradientLow, gradientHigh, gradientMax] = sanitizeOrderedFour(
    widget.gradientMin,
    widget.gradientLow,
    widget.gradientHigh,
    widget.gradientMax,
  );
  return {
    id,
    label,
    kind: 'trapezoid',
    enabled,
    valueMin,
    valueLow,
    valueHigh,
    valueMax,
    gradientMin,
    gradientLow,
    gradientHigh,
    gradientMax,
    topWidthScale: clamp(finiteOr(widget.topWidthScale, 1.0), 0.1, 3.0),
    colorLow: sanitizeRgb(widget.colorLow, [0.2, 0.65, 0.95]),
    colorHigh: sanitizeRgb(widget.colorHigh, [0.98, 0.92, 0.78]),
    opacity: clampUnit(widget.opacity, 0.75),
    gradientPower: clamp(finiteOr(widget.gradientPower, 1.0), 0.1, 8.0),
  };
}

const PRESET_DEFINITIONS: Record<TransferFunction2DPresetId, TransferFunction2DConfig> = {
  'filament-shock-boundaries': {
    version: TF2D_SCHEMA_VERSION,
    presetId: 'filament-shock-boundaries',
    name: 'Filament & Shock Boundaries',
    description:
      'Suppresses uniform low-gradient interiors while illuminating cosmic-web filaments, accretion shocks, and density jumps.',
    valueBins: DEFAULT_TF2D_VALUE_BINS,
    gradientBins: DEFAULT_TF2D_GRADIENT_BINS,
    baseColormap: 'inferno',
    baseOpacityFloor: 0.0,
    shading: {
      ambient: 0.22,
      diffuse: 0.72,
      specular: 0.42,
      shininess: 32,
      gradientEmphasis: 1.85,
      opacityScale: 1.05,
      emissionBoost: 0.18,
    },
    widgets: [
      {
        id: 'filament-bridge',
        label: 'Cosmic Filament Bridge',
        kind: 'trapezoid',
        enabled: true,
        valueMin: 0.18,
        valueLow: 0.34,
        valueHigh: 0.74,
        valueMax: 0.94,
        gradientMin: 0.12,
        gradientLow: 0.28,
        gradientHigh: 0.95,
        gradientMax: 1.0,
        topWidthScale: 1.25,
        colorLow: [0.16, 0.56, 0.88],
        colorHigh: [0.98, 0.78, 0.36],
        opacity: 0.78,
        gradientPower: 1.35,
      },
      {
        id: 'shock-front-crest',
        label: 'Accretion Shock Front',
        kind: 'gaussian',
        enabled: true,
        valueCenter: 0.64,
        valueSigma: 0.18,
        gradientCenter: 0.82,
        gradientSigma: 0.22,
        tilt: 0.2,
        color: [1.0, 0.88, 0.62],
        edgeColor: [1.0, 0.98, 0.94],
        opacity: 0.92,
      },
    ],
  },

  'multi-phase-core-halo': {
    version: TF2D_SCHEMA_VERSION,
    presetId: 'multi-phase-core-halo',
    name: 'Multi-Phase Core + Halo',
    description:
      'Separates diffuse warm-hot CGM halo gas, turbulent cooling interfaces, and dense galactic core gas across 2D value-gradient space.',
    valueBins: DEFAULT_TF2D_VALUE_BINS,
    gradientBins: DEFAULT_TF2D_GRADIENT_BINS,
    baseColormap: 'tng_dusk',
    baseOpacityFloor: 0.015,
    shading: {
      ambient: 0.32,
      diffuse: 0.64,
      specular: 0.28,
      shininess: 22,
      gradientEmphasis: 1.15,
      opacityScale: 1.0,
      emissionBoost: 0.22,
    },
    widgets: [
      {
        id: 'warm-hot-halo',
        label: 'Diffuse Warm-Hot Halo',
        kind: 'trapezoid',
        enabled: true,
        valueMin: 0.06,
        valueLow: 0.14,
        valueHigh: 0.38,
        valueMax: 0.52,
        gradientMin: 0.0,
        gradientLow: 0.08,
        gradientHigh: 0.65,
        gradientMax: 0.92,
        topWidthScale: 1.1,
        colorLow: [0.14, 0.22, 0.58],
        colorHigh: [0.24, 0.58, 0.78],
        opacity: 0.24,
        gradientPower: 0.9,
      },
      {
        id: 'cooling-interface',
        label: 'Cooling Phase Interface',
        kind: 'trapezoid',
        enabled: true,
        valueMin: 0.36,
        valueLow: 0.46,
        valueHigh: 0.68,
        valueMax: 0.8,
        gradientMin: 0.18,
        gradientLow: 0.34,
        gradientHigh: 0.96,
        gradientMax: 1.0,
        topWidthScale: 1.2,
        colorLow: [0.22, 0.74, 0.76],
        colorHigh: [0.84, 0.52, 0.88],
        opacity: 0.62,
        gradientPower: 1.25,
      },
      {
        id: 'dense-galactic-core',
        label: 'Dense Galactic Core',
        kind: 'gaussian',
        enabled: true,
        valueCenter: 0.86,
        valueSigma: 0.11,
        gradientCenter: 0.55,
        gradientSigma: 0.42,
        tilt: 0.1,
        color: [0.98, 0.68, 0.24],
        edgeColor: [1.0, 0.95, 0.78],
        opacity: 0.9,
      },
    ],
  },

  'optically-thin-emission': {
    version: TF2D_SCHEMA_VERSION,
    presetId: 'optically-thin-emission',
    name: 'Optically Thin Emission',
    description:
      'Low self-occlusion radiative emission ramp suited to H-alpha, O VI, and X-ray bremsstrahlung structures with subtle filament edge lift.',
    valueBins: DEFAULT_TF2D_VALUE_BINS,
    gradientBins: DEFAULT_TF2D_GRADIENT_BINS,
    baseColormap: 'plasma',
    baseOpacityFloor: 0.02,
    shading: {
      ambient: 0.72,
      diffuse: 0.24,
      specular: 0.05,
      shininess: 8,
      gradientEmphasis: 0.65,
      opacityScale: 0.85,
      emissionBoost: 1.4,
    },
    widgets: [
      {
        id: 'thin-emission-continuum',
        label: 'Optically Thin Continuum',
        kind: 'trapezoid',
        enabled: true,
        valueMin: 0.1,
        valueLow: 0.32,
        valueHigh: 0.88,
        valueMax: 1.0,
        gradientMin: 0.0,
        gradientLow: 0.05,
        gradientHigh: 1.0,
        gradientMax: 1.0,
        topWidthScale: 1.05,
        colorLow: [0.28, 0.12, 0.58],
        colorHigh: [0.99, 0.82, 0.26],
        opacity: 0.42,
        gradientPower: 0.85,
      },
      {
        id: 'emission-knots',
        label: 'High-EM Emission Knots',
        kind: 'gaussian',
        enabled: true,
        valueCenter: 0.8,
        valueSigma: 0.16,
        gradientCenter: 0.68,
        gradientSigma: 0.35,
        tilt: 0.15,
        color: [1.0, 0.72, 0.28],
        edgeColor: [1.0, 0.98, 0.86],
        opacity: 0.68,
      },
    ],
  },

  'iso-surface-shells': {
    version: TF2D_SCHEMA_VERSION,
    presetId: 'iso-surface-shells',
    name: 'Iso-Surface Shells',
    description:
      'Crisp Drishti-style nested iso-density shells isolating outer virial, intermediate CGM, and inner core boundaries with strong specular relief.',
    valueBins: DEFAULT_TF2D_VALUE_BINS,
    gradientBins: DEFAULT_TF2D_GRADIENT_BINS,
    baseColormap: 'cividis',
    baseOpacityFloor: 0.0,
    shading: {
      ambient: 0.18,
      diffuse: 0.78,
      specular: 0.72,
      shininess: 48,
      gradientEmphasis: 2.2,
      opacityScale: 1.1,
      emissionBoost: 0.05,
    },
    widgets: [
      {
        id: 'shell-outer-virial',
        label: 'Outer Virial Iso-Shell',
        kind: 'trapezoid',
        enabled: true,
        valueMin: 0.2,
        valueLow: 0.23,
        valueHigh: 0.27,
        valueMax: 0.3,
        gradientMin: 0.18,
        gradientLow: 0.34,
        gradientHigh: 0.96,
        gradientMax: 1.0,
        topWidthScale: 1.3,
        colorLow: [0.22, 0.58, 0.84],
        colorHigh: [0.58, 0.86, 0.98],
        opacity: 0.48,
        gradientPower: 1.5,
      },
      {
        id: 'shell-mid-cgm',
        label: 'Mid-CGM Iso-Shell',
        kind: 'trapezoid',
        enabled: true,
        valueMin: 0.5,
        valueLow: 0.53,
        valueHigh: 0.57,
        valueMax: 0.6,
        gradientMin: 0.2,
        gradientLow: 0.38,
        gradientHigh: 0.98,
        gradientMax: 1.0,
        topWidthScale: 1.25,
        colorLow: [0.34, 0.82, 0.64],
        colorHigh: [0.84, 0.96, 0.72],
        opacity: 0.72,
        gradientPower: 1.6,
      },
      {
        id: 'shell-inner-core',
        label: 'Inner Core Iso-Shell',
        kind: 'trapezoid',
        enabled: true,
        valueMin: 0.78,
        valueLow: 0.81,
        valueHigh: 0.86,
        valueMax: 0.9,
        gradientMin: 0.16,
        gradientLow: 0.32,
        gradientHigh: 1.0,
        gradientMax: 1.0,
        topWidthScale: 1.2,
        colorLow: [0.95, 0.56, 0.22],
        colorHigh: [1.0, 0.94, 0.82],
        opacity: 0.94,
        gradientPower: 1.4,
      },
    ],
  },
};

const PRESET_ORDER: readonly TransferFunction2DPresetId[] = [
  'filament-shock-boundaries',
  'multi-phase-core-halo',
  'optically-thin-emission',
  'iso-surface-shells',
];

function cloneWidget(widget: TransferFunction2DWidget): TransferFunction2DWidget {
  if (widget.kind === 'gaussian') {
    return {
      ...widget,
      color: [...widget.color] as RgbColor,
      ...(widget.edgeColor ? { edgeColor: [...widget.edgeColor] as RgbColor } : {}),
    };
  }
  return {
    ...widget,
    colorLow: [...widget.colorLow] as RgbColor,
    colorHigh: [...widget.colorHigh] as RgbColor,
  };
}

export function cloneTransferFunction2DConfig(
  config: TransferFunction2DConfig,
): TransferFunction2DConfig {
  return {
    ...config,
    shading: { ...config.shading },
    widgets: config.widgets.map(cloneWidget),
  };
}

export function isTransferFunction2DPresetId(value: unknown): value is TransferFunction2DPresetId {
  return typeof value === 'string' && Object.hasOwn(PRESET_DEFINITIONS, value);
}

export function listTransferFunction2DPresets(): ReadonlyArray<TransferFunction2DPresetSummary> {
  return PRESET_ORDER.map((id) => ({
    id,
    name: PRESET_DEFINITIONS[id].name,
    description: PRESET_DEFINITIONS[id].description,
  }));
}

export function getTransferFunction2DPreset(
  id: TransferFunction2DPresetId,
): TransferFunction2DConfig {
  const def = isTransferFunction2DPresetId(id)
    ? PRESET_DEFINITIONS[id]
    : PRESET_DEFINITIONS['filament-shock-boundaries'];
  return cloneTransferFunction2DConfig(def);
}

function sanitizeBaseColormap(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed in Object.prototype) {
    return fallback;
  }
  return trimmed;
}

export function sanitizeTransferFunction2DConfig(
  input?: Partial<TransferFunction2DConfig> | null,
): TransferFunction2DConfig {
  const fallback = PRESET_DEFINITIONS['filament-shock-boundaries'];
  const presetId: TransferFunction2DPresetId | 'custom' =
    input?.presetId === 'custom'
      ? 'custom'
      : isTransferFunction2DPresetId(input?.presetId)
        ? input.presetId
        : 'custom';
  const basePreset =
    presetId !== 'custom' ? PRESET_DEFINITIONS[presetId] : fallback;

  const widgetsRaw = Array.isArray(input?.widgets) ? input.widgets : basePreset.widgets;
  const widgets: TransferFunction2DWidget[] = widgetsRaw
    .filter((w): w is TransferFunction2DWidget => Boolean(w && typeof w === 'object'))
    .map((w, idx) => sanitizeWidget(w, idx));

  return {
    version: TF2D_SCHEMA_VERSION,
    presetId,
    name:
      typeof input?.name === 'string' && input.name.trim().length > 0
        ? input.name.trim()
        : basePreset.name,
    description:
      typeof input?.description === 'string'
        ? input.description
        : basePreset.description,
    valueBins: clampInt(
      input?.valueBins,
      MIN_TF2D_BINS,
      MAX_TF2D_VALUE_BINS,
      DEFAULT_TF2D_VALUE_BINS,
    ),
    gradientBins: clampInt(
      input?.gradientBins,
      MIN_TF2D_BINS,
      MAX_TF2D_GRADIENT_BINS,
      DEFAULT_TF2D_GRADIENT_BINS,
    ),
    baseColormap: sanitizeBaseColormap(input?.baseColormap, basePreset.baseColormap),
    baseOpacityFloor: clamp(finiteOr(input?.baseOpacityFloor, basePreset.baseOpacityFloor), 0, 0.5),
    shading: sanitizeShadingParams(input?.shading ?? basePreset.shading),
    widgets,
  };
}

function evalTrapezoid1D(x: number, x0: number, x1: number, x2: number, x3: number): number {
  if (x < x0 || x > x3) return 0;
  if (x >= x1 && x <= x2) return 1;
  if (x < x1) {
    return x1 > x0 ? (x - x0) / (x1 - x0) : 1;
  }
  return x3 > x2 ? (x3 - x) / (x3 - x2) : 1;
}

function evaluateSanitizedWidget2D(
  widget: TransferFunction2DWidget,
  vRaw: number,
  gRaw: number,
): EvaluatedRgba {
  if (!widget.enabled || widget.opacity <= 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  const v = clampUnit(vRaw, 0);
  const g = clampUnit(gRaw, 0);

  if (widget.kind === 'gaussian') {
    const dv = (v - widget.valueCenter) / widget.valueSigma;
    const dg = (g - widget.gradientCenter) / widget.gradientSigma;
    const rho = widget.tilt ?? 0;
    const denom = Math.max(0.05, 1 - rho * rho);
    const exponent = -0.5 * ((dv * dv - 2 * rho * dv * dg + dg * dg) / denom);
    const weight = Math.exp(Math.max(-40, exponent));
    const a = clamp(weight * widget.opacity, 0, 1);
    const edgeMix = clamp(g, 0, 1);
    const c0 = widget.color;
    const c1 = widget.edgeColor ?? c0;
    return {
      r: c0[0] * (1 - edgeMix) + c1[0] * edgeMix,
      g: c0[1] * (1 - edgeMix) + c1[1] * edgeMix,
      b: c0[2] * (1 - edgeMix) + c1[2] * edgeMix,
      a,
    };
  }

  // Trapezoid widget with optional Kniss+02 gradient-dependent width scaling.
  const gWeightRaw = evalTrapezoid1D(
    g,
    widget.gradientMin,
    widget.gradientLow,
    widget.gradientHigh,
    widget.gradientMax,
  );
  if (gWeightRaw <= 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  const gSpan = widget.gradientMax - widget.gradientMin;
  const gFrac = gSpan > 1e-6 ? clamp((g - widget.gradientMin) / gSpan, 0, 1) : 1;
  const widthScale = 1 + ((widget.topWidthScale ?? 1) - 1) * gFrac;
  const vCenter = 0.5 * (widget.valueLow + widget.valueHigh);
  const v0 = clamp(vCenter + (widget.valueMin - vCenter) * widthScale, 0, 1);
  const v1 = clamp(vCenter + (widget.valueLow - vCenter) * widthScale, 0, 1);
  const v2 = clamp(vCenter + (widget.valueHigh - vCenter) * widthScale, 0, 1);
  const v3 = clamp(vCenter + (widget.valueMax - vCenter) * widthScale, 0, 1);
  const vWeight = evalTrapezoid1D(v, v0, v1, v2, v3);
  if (vWeight <= 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  const gWeight = Math.pow(gWeightRaw, widget.gradientPower ?? 1.0);
  const a = clamp(vWeight * gWeight * widget.opacity, 0, 1);
  const vSpan = v3 - v0;
  const vFrac = vSpan > 1e-6 ? clamp((v - v0) / vSpan, 0, 1) : 0.5;
  const colorMix = clamp(0.65 * vFrac + 0.35 * gFrac, 0, 1);
  return {
    r: widget.colorLow[0] * (1 - colorMix) + widget.colorHigh[0] * colorMix,
    g: widget.colorLow[1] * (1 - colorMix) + widget.colorHigh[1] * colorMix,
    b: widget.colorLow[2] * (1 - colorMix) + widget.colorHigh[2] * colorMix,
    a,
  };
}

export function evaluateWidget2D(
  rawWidget: TransferFunction2DWidget,
  vRaw: number,
  gRaw: number,
): EvaluatedRgba {
  return evaluateSanitizedWidget2D(sanitizeWidget(rawWidget), vRaw, gRaw);
}

const EMPTY_LUT_STATS: TransferFunction2DLutStats = {
  minAlpha: 0,
  maxAlpha: 0,
  meanInteriorAlpha: 0,
  meanBoundaryAlpha: 0,
  boundaryContrastRatio: 1,
};

function getValidLutDims(
  lutData: TransferFunction2DLut | null | undefined,
): [number, number] | null {
  if (
    !lutData ||
    typeof lutData !== 'object' ||
    !(lutData.rgba instanceof Uint8Array) ||
    !Number.isFinite(lutData.valueBins) ||
    !Number.isFinite(lutData.gradientBins)
  ) {
    return null;
  }
  const valueBins = Math.floor(lutData.valueBins);
  const gradientBins = Math.floor(lutData.gradientBins);
  if (valueBins < 1 || gradientBins < 1) {
    return null;
  }
  const requiredBytes = valueBins * gradientBins * 4;
  if (!Number.isSafeInteger(requiredBytes) || lutData.rgba.length < requiredBytes) {
    return null;
  }
  return [valueBins, gradientBins];
}

function computeLutStats(
  rgba: Uint8Array<ArrayBuffer>,
  valueBins: number,
  gradientBins: number,
): TransferFunction2DLutStats {
  if (
    !Number.isFinite(valueBins) ||
    !Number.isFinite(gradientBins) ||
    valueBins < 1 ||
    gradientBins < 1
  ) {
    return { ...EMPTY_LUT_STATS };
  }
  const vBins = Math.floor(valueBins);
  const gBins = Math.floor(gradientBins);
  const requiredBytes = vBins * gBins * 4;
  if (!Number.isSafeInteger(requiredBytes) || rgba.length < requiredBytes) {
    return { ...EMPTY_LUT_STATS };
  }

  let minAlpha = 255;
  let maxAlpha = 0;
  const interiorRows = Math.max(1, Math.floor(gBins * 0.15));
  const boundaryStartRow = Math.min(gBins - 1, Math.floor(gBins * 0.6));

  let interiorSum = 0;
  let interiorCount = 0;
  let boundarySum = 0;
  let boundaryCount = 0;

  for (let gIdx = 0; gIdx < gBins; gIdx++) {
    const rowBase = gIdx * vBins * 4;
    for (let vIdx = 0; vIdx < vBins; vIdx++) {
      const a = rgba[rowBase + vIdx * 4 + 3];
      if (a < minAlpha) minAlpha = a;
      if (a > maxAlpha) maxAlpha = a;
      if (gIdx < interiorRows) {
        interiorSum += a;
        interiorCount++;
      }
      if (gIdx >= boundaryStartRow) {
        boundarySum += a;
        boundaryCount++;
      }
    }
  }

  const meanInteriorAlpha = interiorCount > 0 ? interiorSum / interiorCount : 0;
  const meanBoundaryAlpha = boundaryCount > 0 ? boundarySum / boundaryCount : 0;
  const boundaryContrastRatio =
    meanInteriorAlpha > 1e-3
      ? meanBoundaryAlpha / meanInteriorAlpha
      : meanBoundaryAlpha > 0
        ? meanBoundaryAlpha
        : 1;

  return {
    minAlpha,
    maxAlpha,
    meanInteriorAlpha,
    meanBoundaryAlpha,
    boundaryContrastRatio,
  };
}

/**
 * Builds a 2D RGBA8 lookup table (default 256x64) combining scalar value `v`
 * along X and normalized gradient magnitude `|grad v|` along Y.
 */
export function buildTransferFunction2DLut(
  rawConfig: TransferFunction2DConfig,
  options?: TransferFunction2DBuildOptions,
): TransferFunction2DLut {
  const config = sanitizeTransferFunction2DConfig(rawConfig);
  const valueBins = clampInt(
    options?.valueBins,
    MIN_TF2D_BINS,
    MAX_TF2D_VALUE_BINS,
    config.valueBins,
  );
  const gradientBins = clampInt(
    options?.gradientBins,
    MIN_TF2D_BINS,
    MAX_TF2D_GRADIENT_BINS,
    config.gradientBins,
  );

  const baseLut = sampleColormapLut(config.baseColormap, valueBins);
  const sanitizedWidgets = config.widgets.map((w, idx) => sanitizeWidget(w, idx));
  const enabledWidgets = sanitizedWidgets.filter((w) => w.enabled && w.opacity > 0);
  const rgba = new Uint8Array(valueBins * gradientBins * 4);
  const { gradientEmphasis, opacityScale, emissionBoost } = config.shading;

  for (let gIdx = 0; gIdx < gradientBins; gIdx++) {
    const g = gradientBins > 1 ? gIdx / (gradientBins - 1) : 0;
    const rowOffset = gIdx * valueBins * 4;
    // Smooth gradient emphasis factor: 1.0 at g = 0, rising monotonically with |grad v|.
    const gradGain = 1 + gradientEmphasis * Math.pow(g, 1.25);

    for (let vIdx = 0; vIdx < valueBins; vIdx++) {
      const v = valueBins > 1 ? vIdx / (valueBins - 1) : 0;
      const baseOff = vIdx * 4;
      const baseR = baseLut[baseOff] / 255;
      const baseG = baseLut[baseOff + 1] / 255;
      const baseB = baseLut[baseOff + 2] / 255;

      // Start with optional diffuse base floor from the 1D colormap.
      let accumA = config.baseOpacityFloor * v;
      let premulR = baseR * accumA;
      let premulG = baseG * accumA;
      let premulB = baseB * accumA;

      // Composite enabled 2D widgets using smooth over-compositing so overlapping
      // astrophysics phases blend cleanly without hard clipping artifacts.
      for (let wIdx = 0; wIdx < sanitizedWidgets.length; wIdx++) {
        const sample = evaluateSanitizedWidget2D(sanitizedWidgets[wIdx], v, g);
        if (sample.a <= 0) continue;
        const remain = 1 - accumA;
        const contrib = sample.a * remain;
        premulR += sample.r * contrib;
        premulG += sample.g * contrib;
        premulB += sample.b * contrib;
        accumA += contrib;
      }

      // Apply gradient-magnitude emphasis and global opacity scale.
      const finalA = clamp(accumA * gradGain * opacityScale, 0, 1);
      let finalR = baseR;
      let finalG = baseG;
      let finalB = baseB;
      if (accumA > 1e-6) {
        finalR = premulR / accumA;
        finalG = premulG / accumA;
        finalB = premulB / accumA;
      } else if (enabledWidgets.length > 0) {
        // Fill zero-alpha texels with the nearest enabled widget's color (like tf.js)
        // so THREE.LinearFilter bilinear interpolation never bleeds black fringes at edges.
        let bestDist = Infinity;
        let nearestR = baseR;
        let nearestG = baseG;
        let nearestB = baseB;
        for (let wIdx = 0; wIdx < enabledWidgets.length; wIdx++) {
          const w = enabledWidgets[wIdx];
          let dv: number;
          let dg: number;
          let wr: number;
          let wg: number;
          let wb: number;
          if (w.kind === 'gaussian') {
            dv = v - w.valueCenter;
            dg = g - w.gradientCenter;
            const c = w.edgeColor ?? w.color;
            wr = c[0];
            wg = c[1];
            wb = c[2];
          } else {
            dv = v < w.valueMin ? w.valueMin - v : v > w.valueMax ? v - w.valueMax : 0;
            dg = g < w.gradientMin ? w.gradientMin - g : g > w.gradientMax ? g - w.gradientMax : 0;
            const spanV = Math.max(1e-6, w.valueMax - w.valueMin);
            const t = clamp((v - w.valueMin) / spanV, 0, 1);
            wr = w.colorLow[0] + (w.colorHigh[0] - w.colorLow[0]) * t;
            wg = w.colorLow[1] + (w.colorHigh[1] - w.colorLow[1]) * t;
            wb = w.colorLow[2] + (w.colorHigh[2] - w.colorLow[2]) * t;
          }
          const d2 = dv * dv + dg * dg;
          if (d2 < bestDist) {
            bestDist = d2;
            nearestR = wr;
            nearestG = wg;
            nearestB = wb;
          }
        }
        finalR = nearestR;
        finalG = nearestG;
        finalB = nearestB;
      }

      // Optional optically thin emission luminance lift.
      if (emissionBoost > 0 && finalA > 0) {
        const lift = 1 + emissionBoost * 0.35 * (0.4 + 0.6 * v);
        finalR = clamp(finalR * lift, 0, 1);
        finalG = clamp(finalG * lift, 0, 1);
        finalB = clamp(finalB * lift, 0, 1);
      }

      const px = rowOffset + vIdx * 4;
      rgba[px] = Math.round(clamp(finalR, 0, 1) * 255);
      rgba[px + 1] = Math.round(clamp(finalG, 0, 1) * 255);
      rgba[px + 2] = Math.round(clamp(finalB, 0, 1) * 255);
      rgba[px + 3] = Math.round(finalA * 255);
    }
  }

  return {
    valueBins,
    gradientBins,
    rgba,
    stats: computeLutStats(rgba, valueBins, gradientBins),
  };
}

/**
 * Bilinearly samples a 2D RGBA8 transfer-function LUT at normalized `(v, g) in [0, 1]^2`.
 */
export function sampleTransferFunction2DLut(
  lutData: TransferFunction2DLut,
  vRaw: number,
  gRaw: number,
): [number, number, number, number] {
  const dims = getValidLutDims(lutData);
  if (!dims) {
    return [0, 0, 0, 0];
  }
  const [valueBins, gradientBins] = dims;
  const v = clampUnit(vRaw, 0);
  const g = clampUnit(gRaw, 0);
  const fx = v * (valueBins - 1);
  const fy = g * (gradientBins - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(valueBins - 1, x0 + 1);
  const y1 = Math.min(gradientBins - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const idx00 = (y0 * valueBins + x0) * 4;
  const idx10 = (y0 * valueBins + x1) * 4;
  const idx01 = (y1 * valueBins + x0) * 4;
  const idx11 = (y1 * valueBins + x1) * 4;

  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const top = lutData.rgba[idx00 + c] * (1 - tx) + lutData.rgba[idx10 + c] * tx;
    const bot = lutData.rgba[idx01 + c] * (1 - tx) + lutData.rgba[idx11 + c] * tx;
    out[c] = top * (1 - ty) + bot * ty;
  }
  return out;
}

/**
 * Smoothly blends two 2D transfer-function LUTs at interpolation factor `t in [0, 1]`.
 * Supports smoothstep easing for jitter-free preset transitions during live 3D orbit.
 */
export function blendTransferFunction2DLuts(
  from: TransferFunction2DLut,
  to: TransferFunction2DLut,
  tRaw: number,
  options?: { smoothstep?: boolean },
): TransferFunction2DLut {
  const toDims = getValidLutDims(to);
  if (!toDims) {
    return {
      valueBins: 0,
      gradientBins: 0,
      rgba: new Uint8Array(0),
      stats: { ...EMPTY_LUT_STATS },
    };
  }
  let t = clampUnit(tRaw, 0);
  if (options?.smoothstep) {
    t = t * t * (3 - 2 * t);
  }
  const [valueBins, gradientBins] = toDims;
  const rgba = new Uint8Array(valueBins * gradientBins * 4);
  const fromDims = getValidLutDims(from);
  const sameGrid =
    fromDims !== null && fromDims[0] === valueBins && fromDims[1] === gradientBins;

  if (sameGrid) {
    const invT = 1 - t;
    for (let i = 0; i < rgba.length; i++) {
      rgba[i] = Math.round(clamp(from.rgba[i] * invT + to.rgba[i] * t, 0, 255));
    }
  } else {
    const invT = 1 - t;
    for (let gIdx = 0; gIdx < gradientBins; gIdx++) {
      const g = gradientBins > 1 ? gIdx / (gradientBins - 1) : 0;
      for (let vIdx = 0; vIdx < valueBins; vIdx++) {
        const v = valueBins > 1 ? vIdx / (valueBins - 1) : 0;
        const fPx = sampleTransferFunction2DLut(from, v, g);
        const offset = (gIdx * valueBins + vIdx) * 4;
        for (let c = 0; c < 4; c++) {
          rgba[offset + c] = Math.round(clamp(fPx[c] * invT + to.rgba[offset + c] * t, 0, 255));
        }
      }
    }
  }

  return {
    valueBins,
    gradientBins,
    rgba,
    stats: computeLutStats(rgba, valueBins, gradientBins),
  };
}

/**
 * Smoothly interpolates scientific shading parameters between two presets.
 */
export function blendScientificShading(
  from: ScientificShadingParams,
  to: ScientificShadingParams,
  tRaw: number,
): ScientificShadingParams {
  const a = sanitizeShadingParams(from);
  const b = sanitizeShadingParams(to);
  const t = clampUnit(tRaw, 0);
  const inv = 1 - t;
  return sanitizeShadingParams({
    ambient: a.ambient * inv + b.ambient * t,
    diffuse: a.diffuse * inv + b.diffuse * t,
    specular: a.specular * inv + b.specular * t,
    shininess: a.shininess * inv + b.shininess * t,
    gradientEmphasis: a.gradientEmphasis * inv + b.gradientEmphasis * t,
    opacityScale: a.opacityScale * inv + b.opacityScale * t,
    emissionBoost: a.emissionBoost * inv + b.emissionBoost * t,
  });
}

/**
 * Non-mutating preset application helper for 3D viewer state objects.
 *
 * Returns a fresh preset config and baked 2D LUT alongside the untouched viewer
 * state so switching 2D transfer-function presets never mutates user overlay
 * toggles or halts auto-orbit.
 */
export function applyTransferFunction2DPresetToState<TState extends Record<string, unknown>>(
  viewerState: TState,
  presetId: TransferFunction2DPresetId,
  options?: TransferFunction2DBuildOptions,
): {
  viewerState: TState;
  config: TransferFunction2DConfig;
  lut: TransferFunction2DLut;
} {
  const config = getTransferFunction2DPreset(presetId);
  const lut = buildTransferFunction2DLut(config, options);
  return {
    viewerState,
    config,
    lut,
  };
}

/**
 * Deterministically serializes a sanitized 2D transfer-function configuration to JSON.
 */
export function serializeTransferFunction2DConfig(config: TransferFunction2DConfig): string {
  const clean = sanitizeTransferFunction2DConfig(config);
  return JSON.stringify(clean);
}

/**
 * Safely deserializes a 2D transfer-function configuration from a JSON string or
 * plain object, clamping all widget bounds and shading parameters into valid finite ranges.
 */
export function deserializeTransferFunction2DConfig(
  raw: string | unknown,
  fallbackPreset: TransferFunction2DPresetId = 'filament-shock-boundaries',
): TransferFunction2DConfig {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return getTransferFunction2DPreset(fallbackPreset);
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return getTransferFunction2DPreset(fallbackPreset);
  }
  const obj = parsed as Partial<TransferFunction2DConfig>;
  return sanitizeTransferFunction2DConfig(obj);
}
