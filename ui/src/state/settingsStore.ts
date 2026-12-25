import type { ExperienceMode, ScaleId, ThemeMode } from '../types';
import { applyClientCacheQuota } from '../api/coreClient';
import { setObservatoryPreset } from '../lib/observatories';
import { WINDOW_GROUP } from '../lib/popoutWindow';
import { writeShowExplanationsPreference } from '../lib/scienceExplainer';
import { uisfx } from '../utils/uisfx';
import {
  EXPERIENCE_MODE_STORAGE_KEY,
  isValidExperienceMode,
  isValidScale,
  isValidTheme,
  readPersistedExperienceMode,
  readUrlThemeOverride,
  store,
} from './store';

export type { ExperienceMode };
export { EXPERIENCE_MODE_STORAGE_KEY, isValidExperienceMode };

let optionalAccentThemesCssLoaded = false;
function ensureOptionalAccentThemesStyles(): void {
  if (optionalAccentThemesCssLoaded) return;
  optionalAccentThemesCssLoaded = true;
  void import('../styles/accent-themes-optional.css').catch(() => {
    optionalAccentThemesCssLoaded = false;
  });
}

export type TooltipDelayMs = 120 | 350 | 650;
export type MathTypographyMode = 'latex' | 'plain';
export type UiDensityMode = 'compact' | 'standard';
export type ThemePreference = 'dark' | 'light' | 'system';
export type FontScalePct = 90 | 100 | 110 | 120;
export type AccentThemeId = 'sapphire' | 'crimson' | 'solar' | 'emerald' | 'amethyst' | 'graphite';
export type WorkspaceLayoutPreset = 'balanced' | 'spectra_focus' | 'canvas_focus' | 'compact';
export type BackendExecutionMode = 'auto' | 'upstream' | 'preview';

export interface AccentThemeTokens {
  accent: string;
  accentSoft: string;
  accentBorder: string;
  accentText: string;
  focusRing: string;
  focusRingSoft: string;
}

export interface AccentThemeOption {
  id: AccentThemeId;
  label: string;
  swatchDark: string;
  swatchLight: string;
  dark: AccentThemeTokens;
  light: AccentThemeTokens;
}

export const ACCENT_THEME_OPTIONS: readonly AccentThemeOption[] = [
  {
    id: 'sapphire',
    label: 'Sapphire',
    swatchDark: '#60a5fa',
    swatchLight: '#1d4ed8',
    dark: {
      accent: '#60a5fa',
      accentSoft: 'rgba(59, 130, 246, 0.16)',
      accentBorder: 'rgba(96, 165, 250, 0.48)',
      accentText: '#93c5fd',
      focusRing: 'rgba(96, 165, 250, 0.82)',
      focusRingSoft: 'rgba(96, 165, 250, 0.22)',
    },
    light: {
      accent: '#1d4ed8',
      accentSoft: 'rgba(29, 78, 216, 0.12)',
      accentBorder: 'rgba(29, 78, 216, 0.48)',
      accentText: '#1e40af',
      focusRing: 'rgba(29, 78, 216, 0.80)',
      focusRingSoft: 'rgba(29, 78, 216, 0.18)',
    },
  },
  {
    id: 'crimson',
    label: 'Crimson Coral',
    swatchDark: '#fb7185',
    swatchLight: '#be123c',
    dark: {
      accent: '#fb7185',
      accentSoft: 'rgba(244, 63, 94, 0.16)',
      accentBorder: 'rgba(251, 113, 133, 0.50)',
      accentText: '#fda4af',
      focusRing: 'rgba(251, 113, 133, 0.84)',
      focusRingSoft: 'rgba(244, 63, 94, 0.22)',
    },
    light: {
      accent: '#be123c',
      accentSoft: 'rgba(190, 18, 60, 0.12)',
      accentBorder: 'rgba(190, 18, 60, 0.48)',
      accentText: '#9f1239',
      focusRing: 'rgba(190, 18, 60, 0.82)',
      focusRingSoft: 'rgba(190, 18, 60, 0.18)',
    },
  },
  {
    id: 'solar',
    label: 'Solar',
    swatchDark: '#dca843',
    swatchLight: '#9a6508',
    dark: {
      accent: '#dca843',
      accentSoft: 'rgba(217, 164, 65, 0.15)',
      accentBorder: 'rgba(217, 164, 65, 0.46)',
      accentText: '#f2cf80',
      focusRing: 'rgba(220, 168, 67, 0.78)',
      focusRingSoft: 'rgba(220, 168, 67, 0.22)',
    },
    light: {
      accent: '#9a6508',
      accentSoft: 'rgba(154, 101, 8, 0.14)',
      accentBorder: 'rgba(154, 101, 8, 0.50)',
      accentText: '#5c3b00',
      focusRing: 'rgba(154, 101, 8, 0.80)',
      focusRingSoft: 'rgba(154, 101, 8, 0.18)',
    },
  },
  {
    id: 'emerald',
    label: 'Emerald',
    swatchDark: '#34d399',
    swatchLight: '#047857',
    dark: {
      accent: '#34d399',
      accentSoft: 'rgba(16, 185, 129, 0.16)',
      accentBorder: 'rgba(52, 211, 153, 0.46)',
      accentText: '#6ee7b7',
      focusRing: 'rgba(52, 211, 153, 0.80)',
      focusRingSoft: 'rgba(52, 211, 153, 0.22)',
    },
    light: {
      accent: '#047857',
      accentSoft: 'rgba(4, 120, 87, 0.13)',
      accentBorder: 'rgba(4, 120, 87, 0.48)',
      accentText: '#065f46',
      focusRing: 'rgba(4, 120, 87, 0.80)',
      focusRingSoft: 'rgba(4, 120, 87, 0.18)',
    },
  },
  {
    id: 'amethyst',
    label: 'Amethyst',
    swatchDark: '#a78bfa',
    swatchLight: '#6d28d9',
    dark: {
      accent: '#a78bfa',
      accentSoft: 'rgba(139, 92, 246, 0.18)',
      accentBorder: 'rgba(167, 139, 250, 0.48)',
      accentText: '#c4b5fd',
      focusRing: 'rgba(167, 139, 250, 0.82)',
      focusRingSoft: 'rgba(167, 139, 250, 0.22)',
    },
    light: {
      accent: '#6d28d9',
      accentSoft: 'rgba(109, 40, 217, 0.12)',
      accentBorder: 'rgba(109, 40, 217, 0.48)',
      accentText: '#5b21b6',
      focusRing: 'rgba(109, 40, 217, 0.80)',
      focusRingSoft: 'rgba(109, 40, 217, 0.18)',
    },
  },
  {
    id: 'graphite',
    label: 'Graphite',
    swatchDark: '#d4d4d8',
    swatchLight: '#27272a',
    dark: {
      accent: '#d4d4d8',
      accentSoft: 'rgba(212, 212, 216, 0.14)',
      accentBorder: 'rgba(212, 212, 216, 0.42)',
      accentText: '#e4e4e7',
      focusRing: 'rgba(228, 228, 231, 0.78)',
      focusRingSoft: 'rgba(228, 228, 231, 0.20)',
    },
    light: {
      accent: '#27272a',
      accentSoft: 'rgba(39, 39, 42, 0.10)',
      accentBorder: 'rgba(39, 39, 42, 0.42)',
      accentText: '#18181b',
      focusRing: 'rgba(39, 39, 42, 0.78)',
      focusRingSoft: 'rgba(39, 39, 42, 0.16)',
    },
  },
];

export function getAccentThemeOption(id: AccentThemeId): AccentThemeOption {
  return ACCENT_THEME_OPTIONS.find((opt) => opt.id === id) ?? ACCENT_THEME_OPTIONS[0];
}

export interface WorkspaceLayoutPresetSpec {
  id: WorkspaceLayoutPreset;
  label: string;
  spectraSplitPct: number;
  uiDensity: UiDensityMode;
}

export const WORKSPACE_LAYOUT_PRESETS: readonly WorkspaceLayoutPresetSpec[] = [
  { id: 'balanced', label: 'Balanced', spectraSplitPct: 58, uiDensity: 'standard' },
  { id: 'spectra_focus', label: 'Spectra Focus', spectraSplitPct: 70, uiDensity: 'standard' },
  { id: 'canvas_focus', label: 'Canvas Focus', spectraSplitPct: 36, uiDensity: 'standard' },
  { id: 'compact', label: 'Compact', spectraSplitPct: 54, uiDensity: 'compact' },
];

export function getWorkspaceLayoutPresetSpec(id: WorkspaceLayoutPreset): WorkspaceLayoutPresetSpec {
  return WORKSPACE_LAYOUT_PRESETS.find((p) => p.id === id) ?? WORKSPACE_LAYOUT_PRESETS[0];
}

export type BrandLogoId =
  | 'solar_sapphire'
  | 'liquid_crystal'
  | 'obsidian_gloss'
  | 'chromatic_glass';

export interface BrandLogoOption {
  id: BrandLogoId;
  label: string;
  subtitle: string;
  src: string;
  faviconSrc: string;
}

export const BRAND_LOGO_OPTIONS: readonly BrandLogoOption[] = [
  {
    id: 'solar_sapphire',
    label: 'Solar Sapphire',
    subtitle: 'Gold & sapphire',
    src: '/brand/halosight-solar-sapphire.png',
    faviconSrc: '/brand/halosight-solar-sapphire-64.png',
  },
  {
    id: 'liquid_crystal',
    label: 'Liquid Crystal',
    subtitle: 'Ice silver & blue',
    src: '/brand/halosight-liquid-crystal.png',
    faviconSrc: '/brand/halosight-liquid-crystal-64.png',
  },
  {
    id: 'obsidian_gloss',
    label: 'Obsidian Gloss',
    subtitle: 'Smoked chrome',
    src: '/brand/halosight-obsidian-gloss.png',
    faviconSrc: '/brand/halosight-obsidian-gloss-64.png',
  },
  {
    id: 'chromatic_glass',
    label: 'Chromatic Glass',
    subtitle: 'Prismatic violet',
    src: '/brand/halosight-chromatic-glass.png',
    faviconSrc: '/brand/halosight-chromatic-glass-64.png',
  },
];

export function getBrandLogoOption(id: BrandLogoId): BrandLogoOption {
  return BRAND_LOGO_OPTIONS.find((opt) => opt.id === id) ?? BRAND_LOGO_OPTIONS[0];
}

export function getBrandLogoSrcSet(opt: BrandLogoOption): string {
  return `${opt.faviconSrc} 1x, ${opt.src} 2x`;
}

export type IconStyleId =
  | 'monochrome-integrated'
  | 'liquid-crystal'
  | 'obsidian-titanium'
  | 'tactile-3d'
  | 'enamel-jewel'
  | 'spatial-frosted'
  | 'satin-vibrant';

export interface IconStyleOption {
  id: IconStyleId;
  label: string;
  subtitle: string;
}

export const ICON_STYLE_OPTIONS: readonly IconStyleOption[] = [
  {
    id: 'monochrome-integrated',
    label: 'Monochrome Integrated',
    subtitle: 'Clean 1.6px currentColor hairline',
  },
  {
    id: 'liquid-crystal',
    label: 'Liquid Crystal',
    subtitle: 'Refractive prismatic glass',
  },
  {
    id: 'obsidian-titanium',
    label: 'Obsidian Titanium',
    subtitle: 'Machined bevel & sapphire',
  },
  {
    id: 'tactile-3d',
    label: 'Tactile 3D',
    subtitle: 'Soft-bevel 3D studio depth',
  },
  {
    id: 'enamel-jewel',
    label: 'Enamel Cloisonne',
    subtitle: 'Fired enamel & gold bezel',
  },
  {
    id: 'spatial-frosted',
    label: 'Spatial Frosted',
    subtitle: 'Frosted acrylic ambient glow',
  },
  {
    id: 'satin-vibrant',
    label: 'Satin Vibrant',
    subtitle: 'High-contrast satin gloss',
  },
];

export function getIconStyleOption(id: IconStyleId): IconStyleOption {
  return ICON_STYLE_OPTIONS.find((opt) => opt.id === id) ?? ICON_STYLE_OPTIONS[0];
}

export type RendererPreference = 'auto' | 'webgpu' | 'webgl2' | 'cpu';
export type SvoBrickBudgetMb = 256 | 512 | 1024 | 2048;
export type FpsCapOption = 30 | 60 | 120 | 0;
export type CameraProjectionMode = 'perspective' | 'orthographic';

export type InstrumentPreset =
  | 'COS_G130M'
  | 'COS_G160M'
  | 'STIS_E140M'
  | 'HIRES'
  | 'UVES'
  | 'XRISM_RESOLVE';
export type LsfMode = 'instrument' | 'gaussian' | 'none';
export type VelocityFrame = 'rest' | 'observed';
export type IonizationTableId = 'fg11' | 'fg20' | 'cie';
export type ContinuumOrder = 1 | 2 | 3 | 4;
export type CosmologyPreset = 'planck18' | 'wmap9' | 'tng';

export interface InstrumentPresetSpec {
  id: InstrumentPreset;
  label: string;
  observatoryId: string;
  rUV?: number;
  rXray?: number;
  snr: number;
  uvLsf?: 'cos_g130m_lp4' | 'cos_g160m_lp4';
}

export const INSTRUMENT_PRESET_SPECS: Readonly<Record<InstrumentPreset, InstrumentPresetSpec>> = {
  COS_G130M: {
    id: 'COS_G130M',
    label: 'HST/COS G130M',
    observatoryId: 'hst-cos',
    rUV: 18000,
    snr: 25,
    uvLsf: 'cos_g130m_lp4',
  },
  COS_G160M: {
    id: 'COS_G160M',
    label: 'HST/COS G160M',
    observatoryId: 'hst-cos',
    rUV: 18000,
    snr: 25,
    uvLsf: 'cos_g160m_lp4',
  },
  STIS_E140M: {
    id: 'STIS_E140M',
    label: 'HST/STIS E140M',
    observatoryId: 'hst-cos',
    rUV: 45800,
    snr: 30,
  },
  HIRES: {
    id: 'HIRES',
    label: 'Keck/HIRES',
    observatoryId: 'keck-hires',
    rUV: 45000,
    snr: 40,
  },
  UVES: {
    id: 'UVES',
    label: 'VLT/UVES',
    observatoryId: 'vlt-uves',
    rUV: 50000,
    snr: 45,
  },
  XRISM_RESOLVE: {
    id: 'XRISM_RESOLVE',
    label: 'XRISM/Resolve',
    observatoryId: 'athena-xifu',
    rXray: 1200,
    snr: 20,
  },
};

export function getInstrumentPresetSpec(preset: InstrumentPreset): InstrumentPresetSpec {
  return hasOwn(INSTRUMENT_PRESET_SPECS, preset)
    ? INSTRUMENT_PRESET_SPECS[preset]
    : INSTRUMENT_PRESET_SPECS.COS_G130M;
}

export interface CosmologyPresetSpec {
  id: CosmologyPreset;
  label: string;
  H0: number;
  omegaM: number;
  omegaL: number;
  omegaB: number;
  h: number;
}

export const COSMOLOGY_PRESET_SPECS: Readonly<Record<CosmologyPreset, CosmologyPresetSpec>> = {
  planck18: {
    id: 'planck18',
    label: 'Planck 18',
    H0: 67.36,
    omegaM: 0.3153,
    omegaL: 0.6847,
    omegaB: 0.0493,
    h: 0.6736,
  },
  wmap9: {
    id: 'wmap9',
    label: 'WMAP9',
    H0: 69.32,
    omegaM: 0.2865,
    omegaL: 0.7135,
    omegaB: 0.04628,
    h: 0.6932,
  },
  tng: {
    id: 'tng',
    label: 'TNG (Planck 15)',
    H0: 67.74,
    omegaM: 0.3089,
    omegaL: 0.6911,
    omegaB: 0.0486,
    h: 0.6774,
  },
};

export function getCosmologyPresetSpec(preset: CosmologyPreset): CosmologyPresetSpec {
  return hasOwn(COSMOLOGY_PRESET_SPECS, preset)
    ? COSMOLOGY_PRESET_SPECS[preset]
    : COSMOLOGY_PRESET_SPECS.planck18;
}

const C_LIGHT_KMS = 299792.458;

/**
 * Flat-ΛCDM dimensionless Hubble parameter E(z) = H(z) / H_0.
 */
export function computeHubbleE(z: number, preset: CosmologyPreset): number {
  const cosmo = getCosmologyPresetSpec(preset);
  const zp1 = Math.max(1, 1 + (Number.isFinite(z) && z > 0 ? z : 0));
  return Math.sqrt(cosmo.omegaM * zp1 * zp1 * zp1 + cosmo.omegaL);
}

/**
 * Flat-ΛCDM angular-diameter distance D_A(z) [Mpc] via composite Simpson quadrature.
 */
export function computeAngularDiameterDistanceMpc(z: number, preset: CosmologyPreset): number {
  if (!Number.isFinite(z) || z <= 0) return 0;
  const cosmo = getCosmologyPresetSpec(preset);
  const n = 64; // even for Simpson's rule
  const dz = z / n;
  let sum = 1 / computeHubbleE(0, preset) + 1 / computeHubbleE(z, preset);
  for (let i = 1; i < n; i++) {
    const zi = i * dz;
    sum += (i % 2 === 0 ? 2 : 4) / computeHubbleE(zi, preset);
  }
  const dComovingMpc = (C_LIGHT_KMS / cosmo.H0) * (dz / 3) * sum;
  return dComovingMpc / (1 + z);
}

/**
 * Physical transverse scale [kpc / arcsec] at redshift z for the active cosmology preset.
 */
export function computeKpcPerArcsec(z: number, preset: CosmologyPreset): number {
  const dAMpc = computeAngularDiameterDistanceMpc(z, preset);
  if (dAMpc <= 0) return 0;
  return dAMpc * 1000 * (Math.PI / 648000);
}

/**
 * Ratio R_200c(preset, z) / R_200c(refPreset, z) at fixed halo mass M_200c,
 * where R_200c ∝ H(z)^(-2/3).
 */
export function computeVirialRadiusScale(
  preset: CosmologyPreset,
  z = 0,
  refPreset: CosmologyPreset = 'tng',
): number {
  const c = getCosmologyPresetSpec(preset);
  const r = getCosmologyPresetSpec(refPreset);
  const hActive = c.H0 * computeHubbleE(z, preset);
  const hRef = r.H0 * computeHubbleE(z, refPreset);
  if (!(hActive > 0) || !(hRef > 0)) return 1;
  return Math.pow(hRef / hActive, 2 / 3);
}

export type CacheQuotaMb = 256 | 512 | 1024 | 2048 | 4096;

export type AiProviderId = 'anthropic' | 'openai' | 'gemini' | 'openrouter' | 'ollama';
export type AiFallbackProviderId = AiProviderId | 'none';
export type AiReasoningEffort = 'low' | 'medium' | 'high';
export type AiKeyStorageMode = 'session' | 'device';
export type AiToolPolicy = 'ask' | 'auto_readonly' | 'full_auto';
export type AiToolId =
  | 'raycast'
  | 'voigt_fit'
  | 'tng_spectra'
  | 'field_map'
  | 'survey'
  | 'export'
  | 'slurm';

export const AI_PROVIDER_ORDER: readonly AiProviderId[] = [
  'anthropic',
  'openai',
  'gemini',
  'openrouter',
  'ollama',
];

export const AI_TOOL_ORDER: readonly AiToolId[] = [
  'raycast',
  'voigt_fit',
  'tng_spectra',
  'field_map',
  'survey',
  'export',
  'slurm',
];

export interface AiToolMeta {
  id: AiToolId;
  label: string;
  scope: 'read' | 'write' | 'hpc';
  defaultEnabled: boolean;
}

export const AI_TOOL_CATALOG: readonly AiToolMeta[] = [
  { id: 'raycast', label: 'raycast', scope: 'read', defaultEnabled: true },
  { id: 'voigt_fit', label: 'voigt_fit', scope: 'read', defaultEnabled: true },
  { id: 'tng_spectra', label: 'tng_spectra', scope: 'read', defaultEnabled: true },
  { id: 'field_map', label: 'field_map', scope: 'read', defaultEnabled: true },
  { id: 'survey', label: 'survey', scope: 'read', defaultEnabled: true },
  { id: 'export', label: 'export', scope: 'write', defaultEnabled: true },
  { id: 'slurm', label: 'slurm', scope: 'hpc', defaultEnabled: false },
];

export interface AiProviderProfile {
  baseUrl: string;
  modelId: string;
  reasoningEffort: AiReasoningEffort;
  temperature: number;
  maxOutputTokens: number;
}

export type GpuTierChoice = 'auto' | 'low' | 'mid' | 'high';

export interface StudioSettings {
  // Tooltips & Guidance
  tooltipsEnabled: boolean;
  tooltipDelayMs: TooltipDelayMs;
  /** 3D device tier: auto lets the page decide; low, mid or high forces it (read when a galaxy loads; docs/GPU_TIER.md) */
  gpuTier: GpuTierChoice;
  tooltipShowShortcuts: boolean;
  tooltipShowPhysics: boolean;
  /** Show the explanatory body text on hover, not just the title. */
  tooltipShowDetails: boolean;
  /** Global workspace experience level: Guided (beginner hints visible) vs. Advanced (clean research workbench). */
  experienceMode: ExperienceMode;
  /** Show progressive-disclosure scientific intuition callouts (synchronized with experienceMode). */
  showBeginnerExplanations: boolean;

  // Appearance & Workspace
  theme: ThemeMode;
  themePreference: ThemePreference;
  accentTheme: AccentThemeId;
  workspaceLayoutPreset: WorkspaceLayoutPreset;
  brandLogo: BrandLogoId;
  iconStyle: IconStyleId;
  colorblindSafe: boolean;
  mathTypography: MathTypographyMode;
  uiDensity: UiDensityMode;
  fontScale: FontScalePct;
  uiBrightness: number;
  defaultSpectraSplitPct: number;
  reducedMotion: boolean;
  soundEnabled: boolean;
  defaultScale: ScaleId;
  showPerfFooter: boolean;

  // Terminal & Developer
  terminalFontSize: number;
  terminalHeightPx: number;
  terminalAutoSaveArtifacts: boolean;

  // 3D & GPU Rendering
  rendererPreference: RendererPreference;
  svoBrickBudgetMb: SvoBrickBudgetMb;
  fpsCap: FpsCapOption;
  powerSaveMode: boolean;
  defaultCameraProjection: CameraProjectionMode;
  viewportExposure: number;

  // Spectra & Physics
  defaultInstrument: InstrumentPreset;
  lsfMode: LsfMode;
  velocityFrame: VelocityFrame;
  ionizationTable: IonizationTableId;
  continuumOrder: ContinuumOrder;
  cosmologyPreset: CosmologyPreset;

  // Data, Cache & HPC
  cacheQuotaMb: CacheQuotaMb;
  slurmPartition: string;
  slurmCores: number;

  // Scientific Backends & Upstream Dependencies (Phase A1)
  backendModeByToolkit: Record<string, BackendExecutionMode>;

  // AI & Agent Providers (BYO-AI; API keys are NEVER stored here)
  aiProvider: AiProviderId;
  aiBaseUrl: string;
  aiModelId: string;
  aiUseServerEnv: boolean;
  aiProfiles: Record<AiProviderId, AiProviderProfile>;
  aiToolPolicy: AiToolPolicy;
  aiToolAllowlist: Record<AiToolId, boolean>;
  aiFallbackProvider: AiFallbackProviderId;
  aiMaxToolSteps: number;
  aiTokenBudget: number;
}

export interface AiProviderDefaults {
  label: string;
  shortLabel: string;
  baseUrl: string;
  modelId: string;
  modelPresets: readonly string[];
  requiresKey: boolean;
  defaultReasoningEffort: AiReasoningEffort;
  defaultTemperature: number;
  defaultMaxOutputTokens: number;
}

export const AI_PROVIDER_DEFAULTS: Record<AiProviderId, AiProviderDefaults> = {
  anthropic: {
    label: 'Anthropic',
    shortLabel: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    modelId: 'claude-sonnet-4-20250514',
    modelPresets: [
      'claude-sonnet-4-20250514',
      'claude-opus-4-20250514',
      'claude-3-7-sonnet-20250219',
      'claude-3-5-haiku-20241022',
    ],
    requiresKey: true,
    defaultReasoningEffort: 'medium',
    defaultTemperature: 0.2,
    defaultMaxOutputTokens: 4096,
  },
  openai: {
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'gpt-4.1',
    modelPresets: ['gpt-4.1', 'gpt-4.1-mini', 'o4-mini', 'o3'],
    requiresKey: true,
    defaultReasoningEffort: 'medium',
    defaultTemperature: 0.2,
    defaultMaxOutputTokens: 4096,
  },
  gemini: {
    label: 'Google Gemini',
    shortLabel: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    modelId: 'gemini-2.5-pro',
    modelPresets: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    requiresKey: true,
    defaultReasoningEffort: 'medium',
    defaultTemperature: 0.2,
    defaultMaxOutputTokens: 4096,
  },
  openrouter: {
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelId: 'anthropic/claude-sonnet-4',
    modelPresets: [
      'anthropic/claude-sonnet-4',
      'openai/gpt-4.1',
      'google/gemini-2.5-pro',
      'deepseek/deepseek-r1',
    ],
    requiresKey: true,
    defaultReasoningEffort: 'medium',
    defaultTemperature: 0.2,
    defaultMaxOutputTokens: 4096,
  },
  ollama: {
    label: 'Local Ollama / Custom',
    shortLabel: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    modelId: 'llama3.1:8b',
    modelPresets: ['llama3.1:8b', 'qwen2.5:14b', 'deepseek-r1:14b', 'mistral-nemo:12b'],
    requiresKey: false,
    defaultReasoningEffort: 'medium',
    defaultTemperature: 0.2,
    defaultMaxOutputTokens: 4096,
  },
};

export type AiTokenParam = 'max_tokens' | 'max_completion_tokens' | 'maxOutputTokens';

export interface AiModelCapabilities {
  supportsEffort: boolean;
  /** Fixed temperature required by the model (e.g. 1), or null when user-configurable. */
  fixedTemperature: number | null;
  tokenParam: AiTokenParam;
}

/**
 * Per-model capability table for presets in `AI_PROVIDER_DEFAULTS`.
 * Kept next to `AI_PROVIDER_DEFAULTS` so UI gating and request builders share one source of truth.
 */
export const AI_MODEL_CAPABILITIES: Readonly<Record<string, AiModelCapabilities>> = {
  // Anthropic
  'claude-sonnet-4-20250514': {
    supportsEffort: true,
    fixedTemperature: 1,
    tokenParam: 'max_tokens',
  },
  'claude-opus-4-20250514': {
    supportsEffort: true,
    fixedTemperature: 1,
    tokenParam: 'max_tokens',
  },
  'claude-3-7-sonnet-20250219': {
    supportsEffort: true,
    fixedTemperature: 1,
    tokenParam: 'max_tokens',
  },
  'claude-3-5-haiku-20241022': {
    supportsEffort: false,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
  // OpenAI
  'gpt-4.1': {
    supportsEffort: false,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
  'gpt-4.1-mini': {
    supportsEffort: false,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
  'o4-mini': {
    supportsEffort: true,
    fixedTemperature: 1,
    tokenParam: 'max_completion_tokens',
  },
  o3: {
    supportsEffort: true,
    fixedTemperature: 1,
    tokenParam: 'max_completion_tokens',
  },
  // Google Gemini
  'gemini-2.5-pro': {
    supportsEffort: true,
    fixedTemperature: null,
    tokenParam: 'maxOutputTokens',
  },
  'gemini-2.5-flash': {
    supportsEffort: true,
    fixedTemperature: null,
    tokenParam: 'maxOutputTokens',
  },
  'gemini-2.0-flash': {
    supportsEffort: false,
    fixedTemperature: null,
    tokenParam: 'maxOutputTokens',
  },
  // OpenRouter
  'anthropic/claude-sonnet-4': {
    supportsEffort: true,
    fixedTemperature: 1,
    tokenParam: 'max_tokens',
  },
  'openai/gpt-4.1': {
    supportsEffort: false,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
  'google/gemini-2.5-pro': {
    supportsEffort: true,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
  'deepseek/deepseek-r1': {
    supportsEffort: true,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
  // Ollama
  'llama3.1:8b': {
    supportsEffort: false,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
  'qwen2.5:14b': {
    supportsEffort: false,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
  'deepseek-r1:14b': {
    supportsEffort: true,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
  'mistral-nemo:12b': {
    supportsEffort: false,
    fixedTemperature: null,
    tokenParam: 'max_tokens',
  },
};

/**
 * Resolve model capabilities from `AI_MODEL_CAPABILITIES` with family-prefix fallback
 * for custom model IDs.
 */
export function getAiModelCapabilities(
  provider: string,
  modelId: string,
): AiModelCapabilities {
  const normProvider = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  const normModel = typeof modelId === 'string' ? modelId.trim().toLowerCase() : '';
  const defaultTokenParam: AiTokenParam =
    normProvider === 'gemini' ? 'maxOutputTokens' : 'max_tokens';

  const exact = hasOwn(AI_MODEL_CAPABILITIES, normModel)
    ? AI_MODEL_CAPABILITIES[normModel]
    : undefined;
  if (exact) {
    return {
      ...exact,
      tokenParam:
        normProvider === 'openrouter'
          ? 'max_tokens'
          : normProvider === 'gemini'
            ? 'maxOutputTokens'
            : exact.tokenParam,
    };
  }

  const slashIdx = normModel.indexOf('/');
  const baseModel = slashIdx >= 0 ? normModel.slice(slashIdx + 1) : normModel;

  if (/^o1-(mini|preview)(?:$|-)/.test(baseModel)) {
    return {
      supportsEffort: false,
      fixedTemperature: 1,
      tokenParam: normProvider === 'openrouter' ? 'max_tokens' : 'max_completion_tokens',
    };
  }
  if (/^(?:o1|o3|o4|gpt-5)(?:$|-)/.test(baseModel)) {
    return {
      supportsEffort: true,
      fixedTemperature: 1,
      tokenParam: normProvider === 'openrouter' ? 'max_tokens' : 'max_completion_tokens',
    };
  }
  if (/^claude-(?:3[-.]7-sonnet|sonnet-4|opus-4|haiku-4)(?:$|-)/.test(baseModel)) {
    return {
      supportsEffort: true,
      fixedTemperature: 1,
      tokenParam: defaultTokenParam,
    };
  }
  if (/^gemini-(?:2\.5|3(?:\.\d+)?)(?:$|-)/.test(baseModel)) {
    return {
      supportsEffort: true,
      fixedTemperature: null,
      tokenParam: defaultTokenParam,
    };
  }
  if (/^(?:deepseek[-_]r1|deepseek-reasoner|qwq|qwen3)(?:$|:|-)/.test(baseModel)) {
    return {
      supportsEffort: true,
      fixedTemperature: null,
      tokenParam: defaultTokenParam,
    };
  }

  return {
    supportsEffort: false,
    fixedTemperature: null,
    tokenParam: defaultTokenParam,
  };
}

export interface AiProviderRuntimeConfig {
  provider: AiProviderId;
  baseUrl: string;
  modelId: string;
  reasoningEffort: AiReasoningEffort;
  temperature: number;
  maxOutputTokens: number;
  toolPolicy: AiToolPolicy;
  toolAllowlist: Record<AiToolId, boolean>;
  fallbackProvider: AiFallbackProviderId;
  fallbackChain: AiProviderId[];
  maxToolSteps: number;
  tokenBudget: number;
  hasSessionKey: boolean;
}

export interface SettingsImportResult {
  ok: boolean;
  appliedKeys: Array<keyof StudioSettings>;
  error?: string;
}

export type SettingsListener = (
  settings: StudioSettings,
  changedKeys: Set<keyof StudioSettings>,
) => void;

export const SETTINGS_STORAGE_KEY = 'cgs_studio_settings_v1';
const AI_SESSION_KEY_STORAGE = 'cgs_ai_session_api_key';
const AI_SESSION_OPT_IN_STORAGE = 'cgs_ai_session_opt_in';
const AI_PROVIDER_SESSION_KEY_PREFIX = 'cgs_ai_session_api_key_';
const AI_PROVIDER_DEVICE_KEY_PREFIX = 'cgs_ai_device_api_key_';
const AI_PROVIDER_KEY_MODE_PREFIX = 'cgs_ai_key_storage_mode_';

// Ephemeral in-memory BYO-AI keys. Never written to SETTINGS_STORAGE_KEY, exported JSON, or logs.
let memoryAiApiKey = '';
let aiKeyHydrated = false;
const memoryProviderKeys: Partial<Record<AiProviderId, string>> = {};
const providerKeyHydrated = new Set<AiProviderId>();

/**
 * Validate a BYO-AI API key: trims leading/trailing whitespace, then rejects
 * embedded CR/LF, whitespace, or ASCII control/non-printable characters to
 * prevent HTTP header injection.
 */
export function sanitizeAiApiKey(raw: string): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return '';
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) {
      return '';
    }
  }
  return trimmed;
}

function hydrateAiSessionKeyOnce(): void {
  if (aiKeyHydrated) return;
  aiKeyHydrated = true;
  if (!isAiSessionStorageOptIn()) return;
  try {
    const raw = sessionStorage.getItem(AI_SESSION_KEY_STORAGE);
    if (raw) {
      const cleaned = sanitizeAiApiKey(raw);
      memoryAiApiKey = cleaned;
      if (!cleaned) {
        sessionStorage.removeItem(AI_SESSION_KEY_STORAGE);
      } else if (cleaned !== raw) {
        sessionStorage.setItem(AI_SESSION_KEY_STORAGE, cleaned);
      }
    }
  } catch {
    // sessionStorage unavailable
  }
}

export function isAiSessionStorageOptIn(): boolean {
  try {
    return sessionStorage.getItem(AI_SESSION_OPT_IN_STORAGE) === '1';
  } catch {
    return false;
  }
}

export function setAiSessionStorageOptIn(optIn: boolean): void {
  hydrateAiSessionKeyOnce();
  try {
    sessionStorage.setItem(AI_SESSION_OPT_IN_STORAGE, optIn ? '1' : '0');
    if (optIn && memoryAiApiKey) {
      sessionStorage.setItem(AI_SESSION_KEY_STORAGE, memoryAiApiKey);
    } else {
      sessionStorage.removeItem(AI_SESSION_KEY_STORAGE);
    }
  } catch {
    // sessionStorage unavailable
  }
}

function getActiveAiProviderSafe(): AiProviderId | undefined {
  try {
    return typeof settingsStore !== 'undefined' ? settingsStore.get().aiProvider : undefined;
  } catch {
    return undefined;
  }
}

export function getAiSessionApiKey(): string | undefined {
  hydrateAiSessionKeyOnce();
  if (memoryAiApiKey.length > 0) return memoryAiApiKey;
  const active = getActiveAiProviderSafe();
  return active ? getAiProviderApiKey(active) : undefined;
}

export function setAiSessionApiKey(raw: string, optInSessionStorage?: boolean): boolean {
  hydrateAiSessionKeyOnce();
  const cleaned = sanitizeAiApiKey(raw);
  memoryAiApiKey = cleaned;
  const optIn =
    optInSessionStorage !== undefined ? optInSessionStorage : isAiSessionStorageOptIn();
  try {
    if (optInSessionStorage !== undefined) {
      sessionStorage.setItem(AI_SESSION_OPT_IN_STORAGE, optIn ? '1' : '0');
    }
    if (optIn && cleaned) {
      sessionStorage.setItem(AI_SESSION_KEY_STORAGE, cleaned);
    } else {
      sessionStorage.removeItem(AI_SESSION_KEY_STORAGE);
    }
  } catch {
    // sessionStorage unavailable
  }
  return cleaned.length > 0;
}

export function clearAiSessionApiKey(): void {
  memoryAiApiKey = '';
  aiKeyHydrated = true;
  try {
    sessionStorage.removeItem(AI_SESSION_KEY_STORAGE);
  } catch {
    // sessionStorage unavailable
  }
}

export function getAiKeyStorageMode(provider: AiProviderId): AiKeyStorageMode {
  if (!isValidAiProvider(provider)) return 'session';
  try {
    const raw = localStorage.getItem(`${AI_PROVIDER_KEY_MODE_PREFIX}${provider}`);
    if (raw === 'device') return 'device';
  } catch {
    // localStorage unavailable
  }
  return 'session';
}

export type EffectiveAiKeyStorageMode = 'device' | 'session' | 'memory' | 'none';

/**
 * Report where a provider's active API key is actually persisted:
 * `'device'` (`localStorage`), `'session'` (`sessionStorage`), `'memory'` (in-memory only),
 * or `'none'` when no key is configured.
 */
export function getEffectiveAiKeyStorageMode(provider: AiProviderId): EffectiveAiKeyStorageMode {
  if (!isValidAiProvider(provider)) return 'none';
  const activeKey = getAiProviderApiKey(provider);
  if (!activeKey) return 'none';

  const providerKey = memoryProviderKeys[provider];
  if (providerKey && providerKey.length > 0) {
    const mode = getAiKeyStorageMode(provider);
    if (mode === 'device') {
      try {
        if (localStorage.getItem(`${AI_PROVIDER_DEVICE_KEY_PREFIX}${provider}`)) {
          return 'device';
        }
      } catch {
        // localStorage unavailable
      }
      return 'memory';
    }
    try {
      if (sessionStorage.getItem(`${AI_PROVIDER_SESSION_KEY_PREFIX}${provider}`)) {
        return 'session';
      }
    } catch {
      // sessionStorage unavailable
    }
    return 'memory';
  }

  // Legacy global fallback (`memoryAiApiKey`)
  if (isAiSessionStorageOptIn()) {
    try {
      if (sessionStorage.getItem(AI_SESSION_KEY_STORAGE)) {
        return 'session';
      }
    } catch {
      // sessionStorage unavailable
    }
  }
  return 'memory';
}

function hydrateProviderKeyOnce(provider: AiProviderId): void {
  if (providerKeyHydrated.has(provider)) return;
  providerKeyHydrated.add(provider);
  const mode = getAiKeyStorageMode(provider);
  try {
    const raw =
      mode === 'device'
        ? localStorage.getItem(`${AI_PROVIDER_DEVICE_KEY_PREFIX}${provider}`)
        : sessionStorage.getItem(`${AI_PROVIDER_SESSION_KEY_PREFIX}${provider}`);
    if (raw) {
      const cleaned = sanitizeAiApiKey(raw);
      if (cleaned) {
        memoryProviderKeys[provider] = cleaned;
      } else if (mode === 'device') {
        localStorage.removeItem(`${AI_PROVIDER_DEVICE_KEY_PREFIX}${provider}`);
      } else {
        sessionStorage.removeItem(`${AI_PROVIDER_SESSION_KEY_PREFIX}${provider}`);
      }
    }
  } catch {
    // storage unavailable
  }
}

export function setAiKeyStorageMode(provider: AiProviderId, mode: AiKeyStorageMode): void {
  if (!isValidAiProvider(provider)) return;
  hydrateProviderKeyOnce(provider);
  const existing = memoryProviderKeys[provider] ?? '';
  if (mode === 'device') {
    try {
      localStorage.setItem(`${AI_PROVIDER_KEY_MODE_PREFIX}${provider}`, 'device');
      if (existing) {
        localStorage.setItem(`${AI_PROVIDER_DEVICE_KEY_PREFIX}${provider}`, existing);
      }
    } catch {
      // localStorage unavailable
    }
    try {
      sessionStorage.removeItem(`${AI_PROVIDER_SESSION_KEY_PREFIX}${provider}`);
    } catch {
      // sessionStorage unavailable
    }
  } else {
    try {
      localStorage.removeItem(`${AI_PROVIDER_KEY_MODE_PREFIX}${provider}`);
      localStorage.removeItem(`${AI_PROVIDER_DEVICE_KEY_PREFIX}${provider}`);
    } catch {
      // localStorage unavailable
    }
    try {
      if (existing) {
        sessionStorage.setItem(`${AI_PROVIDER_SESSION_KEY_PREFIX}${provider}`, existing);
      }
    } catch {
      // sessionStorage unavailable
    }
  }
}

export function getAiProviderApiKey(provider: AiProviderId): string | undefined {
  if (!isValidAiProvider(provider)) return undefined;
  hydrateProviderKeyOnce(provider);
  const key = memoryProviderKeys[provider];
  if (key && key.length > 0) return key;
  hydrateAiSessionKeyOnce();
  if (memoryAiApiKey.length > 0 && provider === getActiveAiProviderSafe()) {
    return memoryAiApiKey;
  }
  return undefined;
}

export function setAiProviderApiKey(
  provider: AiProviderId,
  raw: string,
  mode?: AiKeyStorageMode,
): boolean {
  if (!isValidAiProvider(provider)) return false;
  hydrateProviderKeyOnce(provider);
  const cleaned = sanitizeAiApiKey(raw);
  const effectiveMode = mode ?? getAiKeyStorageMode(provider);
  if (cleaned) {
    memoryProviderKeys[provider] = cleaned;
  } else {
    delete memoryProviderKeys[provider];
  }
  if (effectiveMode === 'device') {
    try {
      localStorage.setItem(`${AI_PROVIDER_KEY_MODE_PREFIX}${provider}`, 'device');
      if (cleaned) {
        localStorage.setItem(`${AI_PROVIDER_DEVICE_KEY_PREFIX}${provider}`, cleaned);
      } else {
        localStorage.removeItem(`${AI_PROVIDER_DEVICE_KEY_PREFIX}${provider}`);
      }
    } catch {
      // localStorage unavailable
    }
    try {
      sessionStorage.removeItem(`${AI_PROVIDER_SESSION_KEY_PREFIX}${provider}`);
    } catch {
      // sessionStorage unavailable
    }
  } else {
    try {
      localStorage.removeItem(`${AI_PROVIDER_KEY_MODE_PREFIX}${provider}`);
      localStorage.removeItem(`${AI_PROVIDER_DEVICE_KEY_PREFIX}${provider}`);
    } catch {
      // localStorage unavailable
    }
    try {
      if (cleaned) {
        sessionStorage.setItem(`${AI_PROVIDER_SESSION_KEY_PREFIX}${provider}`, cleaned);
      } else {
        sessionStorage.removeItem(`${AI_PROVIDER_SESSION_KEY_PREFIX}${provider}`);
      }
    } catch {
      // sessionStorage unavailable
    }
  }
  return cleaned.length > 0;
}

export function clearAiProviderApiKey(provider: AiProviderId): void {
  if (!isValidAiProvider(provider)) return;
  delete memoryProviderKeys[provider];
  providerKeyHydrated.add(provider);
  try {
    sessionStorage.removeItem(`${AI_PROVIDER_SESSION_KEY_PREFIX}${provider}`);
  } catch {
    // sessionStorage unavailable
  }
  try {
    localStorage.removeItem(`${AI_PROVIDER_DEVICE_KEY_PREFIX}${provider}`);
  } catch {
    // localStorage unavailable
  }
  if (provider === 'openrouter' || provider === getActiveAiProviderSafe()) {
    clearAiSessionApiKey();
  }
}

export function clearAllAiProviderApiKeys(): void {
  clearAiSessionApiKey();
  for (const p of AI_PROVIDER_ORDER) {
    clearAiProviderApiKey(p);
    try {
      localStorage.removeItem(`${AI_PROVIDER_KEY_MODE_PREFIX}${p}`);
    } catch {
      // ignore
    }
  }
}

function detectPrefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

export function resolveSystemTheme(): ThemeMode {
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: light)').matches
    ) {
      return 'light';
    }
  } catch {
    // default dark
  }
  return 'dark';
}

const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function hasOwn(obj: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isUnsafeObjectKey(key: string): boolean {
  return UNSAFE_OBJECT_KEYS.has(key);
}

function isValidAiToolId(v: unknown): v is AiToolId {
  return typeof v === 'string' && AI_TOOL_ORDER.includes(v as AiToolId);
}

function settingsValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!settingsValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(bObj);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!hasOwn(bObj, key) || !settingsValuesEqual(aObj[key], bObj[key])) {
      return false;
    }
  }
  return true;
}

function formatSchemaValue(v: unknown): string {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
    return String(v);
  }
  try {
    return JSON.stringify(v);
  } catch {
    return typeof v;
  }
}

function normalizeDelayMs(v: unknown): TooltipDelayMs {
  if (v === 120 || v === 350 || v === 650) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v <= 200) return 120;
    if (v >= 500) return 650;
  }
  return 350;
}

function isValidThemePref(v: unknown): v is ThemePreference {
  return v === 'dark' || v === 'light' || v === 'system';
}

function isValidBrandLogo(v: unknown): v is BrandLogoId {
  return (
    v === 'solar_sapphire' ||
    v === 'liquid_crystal' ||
    v === 'obsidian_gloss' ||
    v === 'chromatic_glass'
  );
}

export function isValidIconStyle(v: unknown): v is IconStyleId {
  return (
    v === 'monochrome-integrated' ||
    v === 'liquid-crystal' ||
    v === 'obsidian-titanium' ||
    v === 'tactile-3d' ||
    v === 'enamel-jewel' ||
    v === 'spatial-frosted' ||
    v === 'satin-vibrant'
  );
}

function isValidAccentTheme(v: unknown): v is AccentThemeId {
  return (
    v === 'sapphire' ||
    v === 'crimson' ||
    v === 'solar' ||
    v === 'emerald' ||
    v === 'amethyst' ||
    v === 'graphite'
  );
}

function isValidWorkspaceLayoutPreset(v: unknown): v is WorkspaceLayoutPreset {
  return (
    v === 'balanced' ||
    v === 'spectra_focus' ||
    v === 'canvas_focus' ||
    v === 'compact'
  );
}

export function clampTerminalFontSize(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 12;
  return Math.max(11, Math.min(16, Math.round(v)));
}

export function clampTerminalHeightPx(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 360;
  return Math.max(180, Math.min(520, Math.round(v)));
}

function isValidMathMode(v: unknown): v is MathTypographyMode {
  return v === 'latex' || v === 'plain';
}

function isValidDensity(v: unknown): v is UiDensityMode {
  return v === 'compact' || v === 'standard';
}

function normalizeFontScale(v: unknown): FontScalePct {
  if (v === 90 || v === 100 || v === 110 || v === 120) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v <= 95) return 90;
    if (v <= 105) return 100;
    if (v <= 115) return 110;
    return 120;
  }
  return 100;
}

export function clampSpectraSplitPct(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 58;
  return Math.max(30, Math.min(75, Math.round(v)));
}

export function clampUiBrightness(v: unknown, fallback = 1): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.round(Math.max(0.8, Math.min(1.4, v)) * 100) / 100;
}

export function clampViewportExposure(v: unknown, fallback = 1): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.round(Math.max(0.4, Math.min(3.5, v)) * 100) / 100;
}

function isValidRenderer(v: unknown): v is RendererPreference {
  return v === 'auto' || v === 'webgpu' || v === 'webgl2' || v === 'cpu';
}

function normalizeBrickBudget(v: unknown): SvoBrickBudgetMb {
  if (v === 256 || v === 512 || v === 1024 || v === 2048) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v <= 384) return 256;
    if (v <= 768) return 512;
    if (v <= 1536) return 1024;
    return 2048;
  }
  return 512;
}

function normalizeFpsCap(v: unknown): FpsCapOption {
  if (v === 0) return 0;
  if (v === 30 || v === 60 || v === 120) return v;
  return 60;
}

function isValidProjection(v: unknown): v is CameraProjectionMode {
  return v === 'perspective' || v === 'orthographic';
}

function isValidInstrument(v: unknown): v is InstrumentPreset {
  return (
    v === 'COS_G130M' ||
    v === 'COS_G160M' ||
    v === 'STIS_E140M' ||
    v === 'HIRES' ||
    v === 'UVES' ||
    v === 'XRISM_RESOLVE'
  );
}

function isValidLsfMode(v: unknown): v is LsfMode {
  return v === 'instrument' || v === 'gaussian' || v === 'none';
}

function isValidVelocityFrame(v: unknown): v is VelocityFrame {
  return v === 'rest' || v === 'observed';
}

function normalizeIonizationTable(v: unknown): IonizationTableId | null {
  if (v === 'fg11' || v === 'fg20' || v === 'cie') return v;
  // Migrate legacy persisted 'hm12' setting (which always backed c17-fg11) to 'fg11'.
  if (v === 'hm12') return 'fg11';
  return null;
}

function normalizeContinuumOrder(v: unknown): ContinuumOrder {
  if (v === 1 || v === 2 || v === 3 || v === 4) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const r = Math.max(1, Math.min(4, Math.round(v)));
    return r as ContinuumOrder;
  }
  return 2;
}

function isValidCosmology(v: unknown): v is CosmologyPreset {
  return v === 'planck18' || v === 'wmap9' || v === 'tng';
}

function normalizeCacheQuota(v: unknown): CacheQuotaMb {
  if (v === 256 || v === 512 || v === 1024 || v === 2048 || v === 4096) return v;
  return 1024;
}

function sanitizePartition(v: unknown): string {
  if (typeof v !== 'string') return 'general';
  const cleaned = v.trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 48);
  return cleaned || 'general';
}

function clampSlurmCores(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 8;
  return Math.max(1, Math.min(128, Math.round(v)));
}

function isValidAiProvider(v: unknown): v is AiProviderId {
  return (
    v === 'anthropic' ||
    v === 'openai' ||
    v === 'gemini' ||
    v === 'openrouter' ||
    v === 'ollama'
  );
}

function isValidAiFallbackProvider(v: unknown): v is AiFallbackProviderId {
  return v === 'none' || isValidAiProvider(v);
}

function isValidAiReasoningEffort(v: unknown): v is AiReasoningEffort {
  return v === 'low' || v === 'medium' || v === 'high';
}

function isValidAiToolPolicy(v: unknown): v is AiToolPolicy {
  return v === 'ask' || v === 'auto_readonly' || v === 'full_auto';
}

function normalizeAiToolPolicy(v: unknown): AiToolPolicy | undefined {
  if (v === 'read_only_auto') return 'auto_readonly';
  return isValidAiToolPolicy(v) ? v : undefined;
}

export function clampAiTemperature(v: unknown, fallback = 0.2): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback === 0 ? 0 : fallback;
  const clamped = Math.round(Math.max(0, Math.min(2, v)) * 100) / 100;
  return clamped === 0 ? 0 : clamped;
}

export function clampAiMaxOutputTokens(v: unknown, fallback = 4096): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(256, Math.min(32768, Math.round(v)));
}

export function clampAiMaxToolSteps(v: unknown, fallback = 5): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(1, Math.min(5, Math.round(v)));
}

export function clampAiTokenBudget(v: unknown, fallback = 32000): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(2048, Math.min(200000, Math.round(v)));
}

export function getDefaultAiProfiles(): Record<AiProviderId, AiProviderProfile> {
  return {
    anthropic: {
      baseUrl: AI_PROVIDER_DEFAULTS.anthropic.baseUrl,
      modelId: AI_PROVIDER_DEFAULTS.anthropic.modelId,
      reasoningEffort: AI_PROVIDER_DEFAULTS.anthropic.defaultReasoningEffort,
      temperature: AI_PROVIDER_DEFAULTS.anthropic.defaultTemperature,
      maxOutputTokens: AI_PROVIDER_DEFAULTS.anthropic.defaultMaxOutputTokens,
    },
    openai: {
      baseUrl: AI_PROVIDER_DEFAULTS.openai.baseUrl,
      modelId: AI_PROVIDER_DEFAULTS.openai.modelId,
      reasoningEffort: AI_PROVIDER_DEFAULTS.openai.defaultReasoningEffort,
      temperature: AI_PROVIDER_DEFAULTS.openai.defaultTemperature,
      maxOutputTokens: AI_PROVIDER_DEFAULTS.openai.defaultMaxOutputTokens,
    },
    gemini: {
      baseUrl: AI_PROVIDER_DEFAULTS.gemini.baseUrl,
      modelId: AI_PROVIDER_DEFAULTS.gemini.modelId,
      reasoningEffort: AI_PROVIDER_DEFAULTS.gemini.defaultReasoningEffort,
      temperature: AI_PROVIDER_DEFAULTS.gemini.defaultTemperature,
      maxOutputTokens: AI_PROVIDER_DEFAULTS.gemini.defaultMaxOutputTokens,
    },
    openrouter: {
      baseUrl: AI_PROVIDER_DEFAULTS.openrouter.baseUrl,
      modelId: AI_PROVIDER_DEFAULTS.openrouter.modelId,
      reasoningEffort: AI_PROVIDER_DEFAULTS.openrouter.defaultReasoningEffort,
      temperature: AI_PROVIDER_DEFAULTS.openrouter.defaultTemperature,
      maxOutputTokens: AI_PROVIDER_DEFAULTS.openrouter.defaultMaxOutputTokens,
    },
    ollama: {
      baseUrl: AI_PROVIDER_DEFAULTS.ollama.baseUrl,
      modelId: AI_PROVIDER_DEFAULTS.ollama.modelId,
      reasoningEffort: AI_PROVIDER_DEFAULTS.ollama.defaultReasoningEffort,
      temperature: AI_PROVIDER_DEFAULTS.ollama.defaultTemperature,
      maxOutputTokens: AI_PROVIDER_DEFAULTS.ollama.defaultMaxOutputTokens,
    },
  };
}

export function getDefaultAiToolAllowlist(): Record<AiToolId, boolean> {
  return {
    raycast: true,
    voigt_fit: true,
    tng_spectra: true,
    field_map: true,
    survey: true,
    export: true,
    slurm: false,
  };
}

export function sanitizeAiProviderProfile(
  provider: AiProviderId,
  raw: unknown,
  base?: AiProviderProfile,
): AiProviderProfile {
  const def = base ?? getDefaultAiProfiles()[provider];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...def };
  }
  const obj = raw as Record<string, unknown>;
  const baseUrl = hasOwn(obj, 'baseUrl') ? obj.baseUrl : undefined;
  const modelId = hasOwn(obj, 'modelId') ? obj.modelId : undefined;
  const reasoningEffort = hasOwn(obj, 'reasoningEffort') ? obj.reasoningEffort : undefined;
  const temperature = hasOwn(obj, 'temperature') ? obj.temperature : undefined;
  const maxOutputTokens = hasOwn(obj, 'maxOutputTokens') ? obj.maxOutputTokens : undefined;
  return {
    baseUrl: typeof baseUrl === 'string' ? sanitizeBaseUrl(baseUrl, def.baseUrl) : def.baseUrl,
    modelId: typeof modelId === 'string' ? sanitizeModelId(modelId, def.modelId) : def.modelId,
    reasoningEffort: isValidAiReasoningEffort(reasoningEffort)
      ? reasoningEffort
      : def.reasoningEffort,
    temperature:
      typeof temperature === 'number' && Number.isFinite(temperature)
        ? clampAiTemperature(temperature, def.temperature)
        : def.temperature,
    maxOutputTokens:
      typeof maxOutputTokens === 'number' && Number.isFinite(maxOutputTokens)
        ? clampAiMaxOutputTokens(maxOutputTokens, def.maxOutputTokens)
        : def.maxOutputTokens,
  };
}

export function sanitizeAiToolAllowlist(
  raw: unknown,
  base?: Record<AiToolId, boolean>,
): Record<AiToolId, boolean> {
  const out: Record<AiToolId, boolean> = { ...(base ?? getDefaultAiToolAllowlist()) };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const obj = raw as Record<string, unknown>;
  for (const id of AI_TOOL_ORDER) {
    if (hasOwn(obj, id) && typeof obj[id] === 'boolean') {
      out[id] = obj[id] as boolean;
    }
  }
  return out;
}

/** Check whether a tool ID is permitted by the active (or supplied) AI tool allowlist. Fail-closed for unknown tools. */
export function isAiToolAllowed(
  toolId: string,
  allowlist?: Record<AiToolId, boolean>,
): boolean {
  const normalized = typeof toolId === 'string' ? toolId.trim().toLowerCase() : '';
  if (!isValidAiToolId(normalized)) return false;
  const list = allowlist ?? settingsStore.get().aiToolAllowlist;
  if (hasOwn(list, normalized)) {
    return Boolean(list[normalized]);
  }
  return false;
}

/** Return deduplicated tool IDs from `toolIds` that are blocked by the AI tool allowlist. */
export function findBlockedAiTools(
  toolIds: readonly string[],
  allowlist?: Record<AiToolId, boolean>,
): string[] {
  const seen = new Set<string>();
  const blocked: string[] = [];
  for (const raw of toolIds) {
    const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    if (!isAiToolAllowed(normalized, allowlist)) {
      blocked.push(normalized);
    }
  }
  return blocked;
}

/** Filter a list of tool specs to only those enabled in the AI tool allowlist. */
export function filterAllowedAiTools<T extends { name: string }>(
  tools: readonly T[],
  allowlist?: Record<AiToolId, boolean>,
): T[] {
  return tools.filter((t) => isAiToolAllowed(t.name, allowlist));
}

export function resolveAiFallbackChain(
  primary: AiProviderId,
  fallback: AiFallbackProviderId,
): AiProviderId[] {
  if (fallback === 'none' || fallback === primary) {
    return [primary];
  }
  return [primary, fallback];
}

export function sanitizeBaseUrl(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  const trimmed = v.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallback;
    }
    if (parsed.username || parsed.password) {
      return fallback;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

function sanitizeModelId(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  const cleaned = v.trim().replace(/[\r\n\t]/g, '').slice(0, 120);
  return cleaned || fallback;
}

export function getDefaultSettings(): StudioSettings {
  return {
    tooltipsEnabled: true,
    tooltipDelayMs: 350,
    gpuTier: 'auto',
    tooltipShowShortcuts: true,
    tooltipShowPhysics: false,
    tooltipShowDetails: false,
    experienceMode: 'advanced',
    showBeginnerExplanations: false,

    theme: 'dark',
    themePreference: 'dark',
    accentTheme: 'sapphire',
    workspaceLayoutPreset: 'balanced',
    brandLogo: 'solar_sapphire',
    iconStyle: 'monochrome-integrated',
    colorblindSafe: false,
    mathTypography: 'latex',
    uiDensity: 'standard',
    fontScale: 100,
    uiBrightness: 1,
    defaultSpectraSplitPct: 58,
    reducedMotion: detectPrefersReducedMotion(),
    soundEnabled: false,
    defaultScale: 'CGM',
    showPerfFooter: true,

    terminalFontSize: 12,
    terminalHeightPx: 360,
    terminalAutoSaveArtifacts: false,

    rendererPreference: 'auto',
    svoBrickBudgetMb: 512,
    fpsCap: 60,
    powerSaveMode: false,
    defaultCameraProjection: 'perspective',
    viewportExposure: 1,

    defaultInstrument: 'COS_G130M',
    lsfMode: 'instrument',
    velocityFrame: 'rest',
    ionizationTable: 'fg20',
    continuumOrder: 2,
    cosmologyPreset: 'planck18',

    cacheQuotaMb: 1024,
    slurmPartition: 'general',
    slurmCores: 8,

    backendModeByToolkit: {},

    aiProvider: 'anthropic',
    aiBaseUrl: AI_PROVIDER_DEFAULTS.anthropic.baseUrl,
    aiModelId: AI_PROVIDER_DEFAULTS.anthropic.modelId,
    aiUseServerEnv: false,
    aiProfiles: getDefaultAiProfiles(),
    aiToolPolicy: 'ask',
    aiToolAllowlist: getDefaultAiToolAllowlist(),
    aiFallbackProvider: 'none',
    aiMaxToolSteps: 5,
    aiTokenBudget: 32000,
  };
}

const BACKEND_TOOLKIT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isValidBackendExecutionMode(v: unknown): v is BackendExecutionMode {
  return v === 'auto' || v === 'upstream' || v === 'preview';
}

export function sanitizeBackendModeByToolkit(
  raw: unknown,
): Record<string, BackendExecutionMode> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, BackendExecutionMode> = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  for (let i = 0; i < entries.length && i < 128; i += 1) {
    const [rawKey, rawVal] = entries[i];
    const key = rawKey.trim().toLowerCase();
    if (isUnsafeObjectKey(key) || !BACKEND_TOOLKIT_ID_RE.test(key)) continue;
    if (!isValidBackendExecutionMode(rawVal)) continue;
    if (rawVal !== 'auto') {
      out[key] = rawVal;
    }
  }
  return out;
}

/** Validate and sanitize an arbitrary object into a safe Partial<StudioSettings>. */
export function sanitizeSettingsPatch(
  raw: Record<string, unknown>,
  currentProvider?: AiProviderId,
  currentProfiles?: Record<AiProviderId, AiProviderProfile>,
  currentAllowlist?: Record<AiToolId, boolean>,
): Partial<StudioSettings> {
  const out: Partial<StudioSettings> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const read = (key: string): unknown => (hasOwn(raw, key) ? raw[key] : undefined);

  const tooltipsEnabled = read('tooltipsEnabled');
  if (typeof tooltipsEnabled === 'boolean') out.tooltipsEnabled = tooltipsEnabled;
  const gpuTier = read('gpuTier');
  if (gpuTier === 'auto' || gpuTier === 'low' || gpuTier === 'mid' || gpuTier === 'high') {
    out.gpuTier = gpuTier;
  }
  const tooltipDelayMs = read('tooltipDelayMs');
  if (typeof tooltipDelayMs === 'number' && Number.isFinite(tooltipDelayMs)) {
    out.tooltipDelayMs = normalizeDelayMs(tooltipDelayMs);
  }
  const tooltipShowShortcuts = read('tooltipShowShortcuts');
  if (typeof tooltipShowShortcuts === 'boolean') {
    out.tooltipShowShortcuts = tooltipShowShortcuts;
  }
  const tooltipShowPhysics = read('tooltipShowPhysics');
  if (typeof tooltipShowPhysics === 'boolean') out.tooltipShowPhysics = tooltipShowPhysics;
  const tooltipShowDetails = read('tooltipShowDetails');
  if (typeof tooltipShowDetails === 'boolean') out.tooltipShowDetails = tooltipShowDetails;
  const experienceMode = read('experienceMode');
  const showBeginnerExplanations = read('showBeginnerExplanations');
  if (isValidExperienceMode(experienceMode)) {
    out.experienceMode = experienceMode;
    out.showBeginnerExplanations = experienceMode === 'guided';
  } else if (typeof showBeginnerExplanations === 'boolean') {
    out.showBeginnerExplanations = showBeginnerExplanations;
    out.experienceMode = showBeginnerExplanations ? 'guided' : 'advanced';
  }

  const themePreference = read('themePreference');
  const theme = read('theme');
  if (isValidThemePref(themePreference)) {
    out.themePreference = themePreference;
    out.theme = themePreference === 'system' ? resolveSystemTheme() : themePreference;
  } else if (isValidTheme(theme)) {
    out.theme = theme;
    out.themePreference = theme;
  }

  const accentTheme = read('accentTheme');
  if (isValidAccentTheme(accentTheme)) out.accentTheme = accentTheme;
  const workspaceLayoutPreset = read('workspaceLayoutPreset');
  if (isValidWorkspaceLayoutPreset(workspaceLayoutPreset)) {
    out.workspaceLayoutPreset = workspaceLayoutPreset;
  }
  const brandLogo = read('brandLogo');
  if (isValidBrandLogo(brandLogo)) out.brandLogo = brandLogo;
  const iconStyle = read('iconStyle');
  if (isValidIconStyle(iconStyle)) out.iconStyle = iconStyle;

  const colorblindSafe = read('colorblindSafe');
  if (typeof colorblindSafe === 'boolean') out.colorblindSafe = colorblindSafe;
  const mathTypography = read('mathTypography');
  if (isValidMathMode(mathTypography)) out.mathTypography = mathTypography;
  const uiDensity = read('uiDensity');
  if (isValidDensity(uiDensity)) out.uiDensity = uiDensity;
  const fontScale = read('fontScale');
  if (typeof fontScale === 'number' && Number.isFinite(fontScale)) {
    out.fontScale = normalizeFontScale(fontScale);
  }
  const uiBrightness = read('uiBrightness');
  if (typeof uiBrightness === 'number' && Number.isFinite(uiBrightness)) {
    out.uiBrightness = clampUiBrightness(uiBrightness);
  }
  const defaultSpectraSplitPct = read('defaultSpectraSplitPct');
  if (typeof defaultSpectraSplitPct === 'number' && Number.isFinite(defaultSpectraSplitPct)) {
    out.defaultSpectraSplitPct = clampSpectraSplitPct(defaultSpectraSplitPct);
  }
  const reducedMotion = read('reducedMotion');
  if (typeof reducedMotion === 'boolean') out.reducedMotion = reducedMotion;
  const soundEnabled = read('soundEnabled');
  if (typeof soundEnabled === 'boolean') out.soundEnabled = soundEnabled;
  const defaultScale = read('defaultScale');
  if (isValidScale(defaultScale)) out.defaultScale = defaultScale;
  const showPerfFooter = read('showPerfFooter');
  if (typeof showPerfFooter === 'boolean') out.showPerfFooter = showPerfFooter;

  const terminalFontSize = read('terminalFontSize');
  if (typeof terminalFontSize === 'number' && Number.isFinite(terminalFontSize)) {
    out.terminalFontSize = clampTerminalFontSize(terminalFontSize);
  }
  const terminalHeightPx = read('terminalHeightPx');
  if (typeof terminalHeightPx === 'number' && Number.isFinite(terminalHeightPx)) {
    out.terminalHeightPx = clampTerminalHeightPx(terminalHeightPx);
  }
  const terminalAutoSaveArtifacts = read('terminalAutoSaveArtifacts');
  if (typeof terminalAutoSaveArtifacts === 'boolean') {
    out.terminalAutoSaveArtifacts = terminalAutoSaveArtifacts;
  }

  const rendererPreference = read('rendererPreference');
  if (isValidRenderer(rendererPreference)) out.rendererPreference = rendererPreference;
  const svoBrickBudgetMb = read('svoBrickBudgetMb');
  if (typeof svoBrickBudgetMb === 'number' && Number.isFinite(svoBrickBudgetMb)) {
    out.svoBrickBudgetMb = normalizeBrickBudget(svoBrickBudgetMb);
  }
  const fpsCap = read('fpsCap');
  if (fpsCap === 30 || fpsCap === 60 || fpsCap === 120 || fpsCap === 0) {
    out.fpsCap = normalizeFpsCap(fpsCap);
  }
  const powerSaveMode = read('powerSaveMode');
  if (typeof powerSaveMode === 'boolean') out.powerSaveMode = powerSaveMode;
  const defaultCameraProjection = read('defaultCameraProjection');
  if (isValidProjection(defaultCameraProjection)) {
    out.defaultCameraProjection = defaultCameraProjection;
  }
  const viewportExposure = read('viewportExposure');
  if (typeof viewportExposure === 'number' && Number.isFinite(viewportExposure)) {
    out.viewportExposure = clampViewportExposure(viewportExposure);
  }

  const defaultInstrument = read('defaultInstrument');
  if (isValidInstrument(defaultInstrument)) out.defaultInstrument = defaultInstrument;
  const lsfMode = read('lsfMode');
  if (isValidLsfMode(lsfMode)) out.lsfMode = lsfMode;
  const velocityFrame = read('velocityFrame');
  if (isValidVelocityFrame(velocityFrame)) out.velocityFrame = velocityFrame;
  const normIonTable = normalizeIonizationTable(read('ionizationTable'));
  if (normIonTable) out.ionizationTable = normIonTable;
  const continuumOrder = read('continuumOrder');
  if (typeof continuumOrder === 'number' && Number.isFinite(continuumOrder)) {
    out.continuumOrder = normalizeContinuumOrder(continuumOrder);
  }
  const cosmologyPreset = read('cosmologyPreset');
  if (isValidCosmology(cosmologyPreset)) out.cosmologyPreset = cosmologyPreset;

  const cacheQuotaMb = read('cacheQuotaMb');
  if (
    cacheQuotaMb === 256 ||
    cacheQuotaMb === 512 ||
    cacheQuotaMb === 1024 ||
    cacheQuotaMb === 2048 ||
    cacheQuotaMb === 4096
  ) {
    out.cacheQuotaMb = normalizeCacheQuota(cacheQuotaMb);
  }
  const slurmPartition = read('slurmPartition');
  if (typeof slurmPartition === 'string') {
    out.slurmPartition = sanitizePartition(slurmPartition);
  }
  const slurmCores = read('slurmCores');
  if (typeof slurmCores === 'number' && Number.isFinite(slurmCores)) {
    out.slurmCores = clampSlurmCores(slurmCores);
  }
  const backendModeByToolkit = read('backendModeByToolkit');
  if (
    backendModeByToolkit &&
    typeof backendModeByToolkit === 'object' &&
    !Array.isArray(backendModeByToolkit)
  ) {
    out.backendModeByToolkit = sanitizeBackendModeByToolkit(backendModeByToolkit);
  }

  const rawAiProvider = read('aiProvider');
  const effectiveProvider = isValidAiProvider(rawAiProvider)
    ? rawAiProvider
    : isValidAiProvider(currentProvider)
      ? currentProvider
      : 'anthropic';
  if (isValidAiProvider(rawAiProvider)) out.aiProvider = rawAiProvider;
  const aiBaseUrl = read('aiBaseUrl');
  if (typeof aiBaseUrl === 'string') {
    out.aiBaseUrl = sanitizeBaseUrl(aiBaseUrl, AI_PROVIDER_DEFAULTS[effectiveProvider].baseUrl);
  }
  const aiModelId = read('aiModelId');
  if (typeof aiModelId === 'string') {
    out.aiModelId = sanitizeModelId(aiModelId, AI_PROVIDER_DEFAULTS[effectiveProvider].modelId);
  }
  const aiUseServerEnv = read('aiUseServerEnv');
  if (typeof aiUseServerEnv === 'boolean') {
    out.aiUseServerEnv = aiUseServerEnv;
  }
  const aiProfiles = read('aiProfiles');
  if (aiProfiles && typeof aiProfiles === 'object' && !Array.isArray(aiProfiles)) {
    const rawProfiles = aiProfiles as Record<string, unknown>;
    const defaults = getDefaultAiProfiles();
    const baseProfiles = currentProfiles ?? defaults;
    const profiles = {} as Record<AiProviderId, AiProviderProfile>;
    for (const p of AI_PROVIDER_ORDER) {
      const candidate = hasOwn(rawProfiles, p) ? rawProfiles[p] : undefined;
      profiles[p] = sanitizeAiProviderProfile(p, candidate, baseProfiles[p] ?? defaults[p]);
    }
    out.aiProfiles = profiles;
  }
  const normalizedPolicy = normalizeAiToolPolicy(read('aiToolPolicy'));
  if (normalizedPolicy) out.aiToolPolicy = normalizedPolicy;
  const aiToolAllowlist = read('aiToolAllowlist');
  if (aiToolAllowlist && typeof aiToolAllowlist === 'object' && !Array.isArray(aiToolAllowlist)) {
    out.aiToolAllowlist = sanitizeAiToolAllowlist(aiToolAllowlist, currentAllowlist);
  }
  const aiFallbackProvider = read('aiFallbackProvider');
  if (isValidAiFallbackProvider(aiFallbackProvider)) {
    out.aiFallbackProvider =
      aiFallbackProvider === effectiveProvider ? 'none' : aiFallbackProvider;
  }
  const aiMaxToolSteps = read('aiMaxToolSteps');
  if (typeof aiMaxToolSteps === 'number' && Number.isFinite(aiMaxToolSteps)) {
    out.aiMaxToolSteps = clampAiMaxToolSteps(aiMaxToolSteps);
  }
  const aiTokenBudget = read('aiTokenBudget');
  if (typeof aiTokenBudget === 'number' && Number.isFinite(aiTokenBudget)) {
    out.aiTokenBudget = clampAiTokenBudget(aiTokenBudget);
  }

  return out;
}

function normalizeAiSettingsPatch(
  sanitized: Partial<StudioSettings>,
  base: Pick<StudioSettings, 'aiProvider' | 'aiProfiles' | 'aiFallbackProvider'>,
): Partial<StudioSettings> {
  const normalized: Partial<StudioSettings> = { ...sanitized };
  const nextProvider = normalized.aiProvider ?? base.aiProvider;
  const baseProfiles = normalized.aiProfiles ?? base.aiProfiles;
  const mergedProfiles: Record<AiProviderId, AiProviderProfile> = {
    anthropic: { ...baseProfiles.anthropic },
    openai: { ...baseProfiles.openai },
    gemini: { ...baseProfiles.gemini },
    openrouter: { ...baseProfiles.openrouter },
    ollama: { ...baseProfiles.ollama },
  };

  if (normalized.aiBaseUrl !== undefined) {
    mergedProfiles[nextProvider].baseUrl = normalized.aiBaseUrl;
    normalized.aiProfiles = mergedProfiles;
  } else if (normalized.aiProvider !== undefined || normalized.aiProfiles !== undefined) {
    normalized.aiBaseUrl = mergedProfiles[nextProvider].baseUrl;
  }

  if (normalized.aiModelId !== undefined) {
    mergedProfiles[nextProvider].modelId = normalized.aiModelId;
    normalized.aiProfiles = mergedProfiles;
  } else if (normalized.aiProvider !== undefined || normalized.aiProfiles !== undefined) {
    normalized.aiModelId = mergedProfiles[nextProvider].modelId;
  }

  const nextFallback = normalized.aiFallbackProvider ?? base.aiFallbackProvider;
  if (nextFallback === nextProvider) {
    normalized.aiFallbackProvider = 'none';
  }

  if (nextProvider === 'ollama') {
    normalized.aiUseServerEnv = false;
  } else if (
    normalized.aiProvider !== undefined &&
    normalized.aiProvider !== base.aiProvider &&
    normalized.aiUseServerEnv === undefined
  ) {
    normalized.aiUseServerEnv = false;
  }

  return normalized;
}

export const SETTINGS_SCHEMA_VERSION = 2;
export const SETTINGS_SCHEMA_ID = 'cgs.settings.v2';
const SUPPORTED_SETTINGS_SCHEMAS: ReadonlySet<string> = new Set([
  'cgs.settings.v1',
  'cgs.settings.v2',
]);

export function migratePersistedSettings(raw: Record<string, unknown>): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const migrated: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (isUnsafeObjectKey(key)) continue;
    migrated[key] = raw[key];
  }
  const version =
    typeof migrated.schemaVersion === 'number' && Number.isFinite(migrated.schemaVersion)
      ? migrated.schemaVersion
      : migrated.schema === 'cgs.settings.v2'
        ? 2
        : 1;
  if (version < 2) {
    // v1 -> v2: promote legacy `theme` to `themePreference` when absent
    if (migrated.themePreference === undefined && (migrated.theme === 'dark' || migrated.theme === 'light')) {
      migrated.themePreference = migrated.theme;
    }
  }
  if (migrated.aiToolPolicy === 'read_only_auto') {
    migrated.aiToolPolicy = 'auto_readonly';
  }
  return migrated;
}

function parsePersistedSettingsPayload(rawJson: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const root = parsed as Record<string, unknown>;
    const hasWrappedSettings =
      hasOwn(root, 'settings') &&
      root.settings !== null &&
      typeof root.settings === 'object' &&
      !Array.isArray(root.settings);
    const source = hasWrappedSettings ? (root.settings as Record<string, unknown>) : root;
    const payload: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      if (isUnsafeObjectKey(key)) continue;
      payload[key] = source[key];
    }
    if (hasWrappedSettings) {
      if (hasOwn(root, 'schema') && root.schema !== undefined) payload.schema = root.schema;
      if (hasOwn(root, 'schemaVersion') && root.schemaVersion !== undefined) {
        payload.schemaVersion = root.schemaVersion;
      }
    }
    return migratePersistedSettings(payload);
  } catch {
    return null;
  }
}

/**
 * Settings that change what a tab shows. Other tabs keep their own; the rest (theme, sound, tooltips, AI provider
 * and so on) is shared by every tab. A new tab starts from the values chosen last; a reload and a pop-out keep
 * those of their window.
 */
const VIEW_SETTINGS = [
  'workspaceLayoutPreset',
  'uiDensity',
  'defaultSpectraSplitPct',
  'defaultScale',
  'defaultCameraProjection',
  'viewportExposure',
  'gpuTier',
  'rendererPreference',
  'svoBrickBudgetMb',
  'defaultInstrument',
  'lsfMode',
  'velocityFrame',
  'ionizationTable',
  'continuumOrder',
  'cosmologyPreset',
] as const satisfies readonly (keyof StudioSettings)[];

type ViewSettings = Partial<Pick<StudioSettings, (typeof VIEW_SETTINGS)[number]>>;

/** View settings per window group, newest last. */
const WINDOW_VIEWS_KEY = 'cgs.window-views';
/** shortcut: with more windows than this open, the one unchanged for longest reloads with the last saved values. */
const MAX_WINDOW_VIEWS = 32;

function readWindowViews(): Array<[string, unknown]> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(WINDOW_VIEWS_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((e) => Array.isArray(e) && typeof e[0] === 'string') : [];
  } catch {
    return [];
  }
}

function pickViewSettings(from: Partial<StudioSettings>): ViewSettings {
  return Object.fromEntries(VIEW_SETTINGS.filter((key) => from[key] !== undefined).map((key) => [key, from[key]]));
}

function readWindowView(group: string): ViewSettings {
  const own = readWindowViews().find(([id]) => id === group)?.[1];
  return own && typeof own === 'object' ? pickViewSettings(sanitizeSettingsPatch(own as Record<string, unknown>)) : {};
}

/** Set on the first start with CLOUDY c23.01 / FG20 as default, so nobody is moved to it twice. */
export const ION_MODEL_MOVED_KEY = 'cgs.ion-model-moved';

/**
 * Up to 0.9.4 every start saved c17.03 / FG11, chosen or not, so a saved FG11 is moved once.
 * True when it was. Imported settings, sessions and links do not come through here.
 */
function moveToNewIonModel(persisted: Partial<StudioSettings>): boolean {
  try {
    if (localStorage.getItem(ION_MODEL_MOVED_KEY) !== null) return false;
    localStorage.setItem(ION_MODEL_MOVED_KEY, '1');
  } catch {
    return false;
  }
  if (persisted.ionizationTable !== 'fg11') return false;
  persisted.ionizationTable = 'fg20';
  return true;
}

function readPersistedSettings(): Partial<StudioSettings> {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const payload = parsePersistedSettingsPayload(raw);
    if (!payload) return {};
    return sanitizeSettingsPatch(payload);
  } catch {
    return {};
  }
}

const MAX_REENTRANT_NOTIFICATIONS = 64;

interface PendingSettingsNotification {
  state: StudioSettings;
  changed: Set<keyof StudioSettings>;
  aiChanged: boolean;
}

export class SettingsStore {
  private state: StudioSettings;
  private listeners = new Set<SettingsListener>();
  private syncingStore = false;
  private syncingSound = false;
  private notifying = false;
  private notifyQueue: PendingSettingsNotification[] = [];
  private disposeEpoch = 0;
  private unsubStore: (() => void) | null = null;
  private unsubSound: (() => void) | null = null;
  private storageHandler: ((ev: StorageEvent) => void) | null = null;
  private mediaQueryList: MediaQueryList | null = null;
  private mediaQueryHandler: (() => void) | null = null;
  private mediaQueryLegacy = false;
  private domContentLoadedHandler: (() => void) | null = null;
  private lastPersistError: string | null = null;
  private ionModelMoved = false;

  constructor(private readonly group: string = WINDOW_GROUP) {
    const defaults = getDefaultSettings();
    const persistedRaw = readPersistedSettings();
    this.ionModelMoved = moveToNewIonModel(persistedRaw);
    Object.assign(persistedRaw, readWindowView(this.group));
    this.expandWorkspaceLayoutPreset(persistedRaw);
    const persisted = normalizeAiSettingsPatch(persistedRaw, defaults);
    const liveStudio = store.get();

    const urlTheme = readUrlThemeOverride();
    const initialThemePref =
      urlTheme ?? persisted.themePreference ?? persisted.theme ?? liveStudio.theme;
    const initialTheme: ThemeMode =
      initialThemePref === 'system' ? resolveSystemTheme() : initialThemePref;
    const initialExperienceMode: ExperienceMode =
      readPersistedExperienceMode() ??
      persisted.experienceMode ??
      liveStudio.experienceMode ??
      defaults.experienceMode;

    this.state = {
      ...defaults,
      ...persisted,
      themePreference: initialThemePref,
      theme: initialTheme,
      experienceMode: initialExperienceMode,
      showBeginnerExplanations: initialExperienceMode === 'guided',
      colorblindSafe: persisted.colorblindSafe ?? liveStudio.colorblindSafe,
      soundEnabled: persisted.soundEnabled ?? uisfx.isEnabled(),
    };

    this.syncExternalStores(
      new Set<keyof StudioSettings>([
        'theme',
        'experienceMode',
        'colorblindSafe',
        'soundEnabled',
        // A link or reload that carries its own R and S/N keeps them.
        ...(store.restoredInstrument ? [] : (['defaultInstrument', 'lsfMode'] as const)),
        'cacheQuotaMb',
      ]),
    );
    this.applyDomAttributes();
    this.persist(new Set(this.ionModelMoved ? ['ionizationTable'] : []));

    // Bidirectional sync from StudioStore -> SettingsStore
    this.unsubStore = store.subscribe((st, changed) => {
      if (this.syncingStore) return;
      const patch: Partial<StudioSettings> = {};
      if (changed.has('theme') && st.theme !== this.state.theme) {
        patch.theme = st.theme;
        patch.themePreference = st.theme;
      }
      if (changed.has('colorblindSafe') && st.colorblindSafe !== this.state.colorblindSafe) {
        patch.colorblindSafe = st.colorblindSafe;
      }
      if (changed.has('experienceMode') && st.experienceMode !== this.state.experienceMode) {
        patch.experienceMode = st.experienceMode;
        patch.showBeginnerExplanations = st.experienceMode === 'guided';
      }
      if (Object.keys(patch).length > 0) {
        this.applyInternalPatch(patch, { skipStoreSync: true });
      }
    });

    // Bidirectional sync from uisfx -> SettingsStore
    this.unsubSound = uisfx.subscribe((enabled) => {
      if (this.syncingSound) return;
      if (enabled !== this.state.soundEnabled) {
        this.applyInternalPatch({ soundEnabled: enabled }, { skipSoundSync: true });
      }
    });

    // Live system color-scheme tracking when themePreference === 'system'
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        const mq = window.matchMedia('(prefers-color-scheme: light)');
        if (mq) {
          const onSchemeChange = () => {
            if (this.state.themePreference === 'system') {
              const nextTheme = resolveSystemTheme();
              if (nextTheme !== this.state.theme) {
                this.applyInternalPatch({ theme: nextTheme });
              }
            }
          };
          if (typeof mq.addEventListener === 'function') {
            this.mediaQueryList = mq;
            this.mediaQueryHandler = onSchemeChange;
            this.mediaQueryLegacy = false;
            mq.addEventListener('change', onSchemeChange);
          } else if (typeof mq.addListener === 'function') {
            this.mediaQueryList = mq;
            this.mediaQueryHandler = onSchemeChange;
            this.mediaQueryLegacy = true;
            mq.addListener(onSchemeChange);
          }
        }
      } catch {
        // ignore matchMedia errors in headless environments
      }
    }

    // Cross-tab localStorage sync (does not re-persist back to localStorage)
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this.storageHandler = (ev: StorageEvent) => {
        if (ev.key === EXPERIENCE_MODE_STORAGE_KEY && isValidExperienceMode(ev.newValue)) {
          this.applyInternalPatch(
            {
              experienceMode: ev.newValue,
              showBeginnerExplanations: ev.newValue === 'guided',
            },
            { skipPersist: true },
          );
          return;
        }
        // On its own key: when another tab has saved the same value before, the settings themselves do not change.
        if (ev.key === WINDOW_VIEWS_KEY) this.applyStorageUpdate({ ...readWindowView(this.group) });
        if (ev.key !== SETTINGS_STORAGE_KEY || !ev.newValue) return;
        const fresh = parsePersistedSettingsPayload(ev.newValue);
        if (fresh && Object.keys(fresh).length > 0) {
          for (const key of VIEW_SETTINGS) delete fresh[key];
          this.applyStorageUpdate(fresh);
        }
      };
      window.addEventListener('storage', this.storageHandler);
    }
  }

  /** True once after a saved c17.03 / FG11 was replaced by the new default. */
  takeIonModelMoved(): boolean {
    const moved = this.ionModelMoved;
    this.ionModelMoved = false;
    return moved;
  }

  getLastPersistError(): string | null {
    return this.lastPersistError;
  }

  private applyStorageUpdate(rawPayload: Record<string, unknown>): void {
    const sanitized = sanitizeSettingsPatch(
      rawPayload,
      this.state.aiProvider,
      this.state.aiProfiles,
      this.state.aiToolAllowlist,
    );
    if (Object.keys(sanitized).length === 0) return;
    this.expandWorkspaceLayoutPreset(sanitized);
    this.applyInternalPatch(normalizeAiSettingsPatch(sanitized, this.state), {
      skipPersist: true,
    });
  }

  get(): StudioSettings {
    return this.state;
  }

  subscribe(fn: SettingsListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private expandWorkspaceLayoutPreset(sanitized: Partial<StudioSettings>): void {
    if (sanitized.workspaceLayoutPreset !== undefined) {
      const preset = getWorkspaceLayoutPresetSpec(sanitized.workspaceLayoutPreset);
      if (sanitized.defaultSpectraSplitPct === undefined) {
        sanitized.defaultSpectraSplitPct = preset.spectraSplitPct;
      }
      if (sanitized.uiDensity === undefined) {
        sanitized.uiDensity = preset.uiDensity;
      }
    }
  }

  update(partial: Partial<StudioSettings>): void {
    if (!partial || typeof partial !== 'object' || Array.isArray(partial)) return;
    const sanitized = sanitizeSettingsPatch(
      partial as Record<string, unknown>,
      this.state.aiProvider,
      this.state.aiProfiles,
      this.state.aiToolAllowlist,
    );
    if (Object.keys(sanitized).length === 0) return;

    this.expandWorkspaceLayoutPreset(sanitized);

    this.applyInternalPatch(normalizeAiSettingsPatch(sanitized, this.state));
  }

  updateAiProviderProfile(
    provider: AiProviderId,
    partial: Partial<AiProviderProfile>,
  ): void {
    if (!isValidAiProvider(provider) || !partial || typeof partial !== 'object' || Array.isArray(partial)) {
      return;
    }
    const curProfile = this.state.aiProfiles[provider];
    const nextProfile = sanitizeAiProviderProfile(provider, partial, curProfile);
    const nextProfiles: Record<AiProviderId, AiProviderProfile> = {
      ...this.state.aiProfiles,
      [provider]: nextProfile,
    };
    const patch: Partial<StudioSettings> = { aiProfiles: nextProfiles };
    if (provider === this.state.aiProvider) {
      patch.aiBaseUrl = nextProfile.baseUrl;
      patch.aiModelId = nextProfile.modelId;
    }
    this.applyInternalPatch(patch);
  }

  setAiToolAllowed(toolId: AiToolId, allowed: boolean): void {
    if (!isValidAiToolId(toolId)) return;
    const nextAllowlist: Record<AiToolId, boolean> = {
      ...this.state.aiToolAllowlist,
      [toolId]: Boolean(allowed),
    };
    this.applyInternalPatch({ aiToolAllowlist: nextAllowlist });
  }

  getBackendMode(toolkitId: string): BackendExecutionMode {
    if (typeof toolkitId !== 'string') return 'auto';
    const key = toolkitId.trim().toLowerCase();
    if (
      !key ||
      isUnsafeObjectKey(key) ||
      !hasOwn(this.state.backendModeByToolkit, key)
    ) {
      return 'auto';
    }
    return this.state.backendModeByToolkit[key];
  }

  setBackendMode(toolkitId: string, mode: BackendExecutionMode): void {
    if (typeof toolkitId !== 'string') return;
    const key = toolkitId.trim().toLowerCase();
    if (
      isUnsafeObjectKey(key) ||
      !BACKEND_TOOLKIT_ID_RE.test(key) ||
      !isValidBackendExecutionMode(mode)
    ) {
      return;
    }
    const nextMap: Record<string, BackendExecutionMode> = {
      ...this.state.backendModeByToolkit,
    };
    if (mode === 'auto') {
      delete nextMap[key];
    } else {
      nextMap[key] = mode;
    }
    this.applyInternalPatch({ backendModeByToolkit: nextMap });
  }

  reset(): void {
    // Drop the per-browser Show/Hide Explanations override before notifying subscribers.
    writeShowExplanationsPreference(null);
    const defaults = getDefaultSettings();
    this.applyInternalPatch(defaults);
    // Heal DOM attributes and localStorage even when in-memory state already matches defaults.
    this.applyDomAttributes();
    this.persist();
  }

  dispose(): void {
    this.disposeEpoch += 1;
    try {
      this.unsubStore?.();
    } finally {
      this.unsubStore = null;
      try {
        this.unsubSound?.();
      } finally {
        this.unsubSound = null;
        if (
          this.storageHandler &&
          typeof window !== 'undefined' &&
          typeof window.removeEventListener === 'function'
        ) {
          window.removeEventListener('storage', this.storageHandler);
        }
        this.storageHandler = null;
        if (this.mediaQueryList && this.mediaQueryHandler) {
          try {
            if (this.mediaQueryLegacy && typeof this.mediaQueryList.removeListener === 'function') {
              this.mediaQueryList.removeListener(this.mediaQueryHandler);
            } else if (typeof this.mediaQueryList.removeEventListener === 'function') {
              this.mediaQueryList.removeEventListener('change', this.mediaQueryHandler);
            }
          } catch {
            // ignore matchMedia teardown errors in headless environments
          }
        }
        this.mediaQueryList = null;
        this.mediaQueryHandler = null;
        this.mediaQueryLegacy = false;
        if (
          this.domContentLoadedHandler &&
          typeof window !== 'undefined' &&
          typeof window.removeEventListener === 'function'
        ) {
          window.removeEventListener('DOMContentLoaded', this.domContentLoadedHandler);
        }
        this.domContentLoadedHandler = null;
        this.listeners.clear();
        this.notifyQueue.length = 0;
      }
    }
  }

  /** Export sanitized non-secret settings as formatted JSON. */
  exportJson(): string {
    return JSON.stringify(
      {
        schema: SETTINGS_SCHEMA_ID,
        schemaVersion: SETTINGS_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        settings: this.state,
      },
      null,
      2,
    );
  }

  /** Validate and apply a JSON settings payload (supports wrapped or flat objects). */
  importJson(rawJson: string): SettingsImportResult {
    if (typeof rawJson !== 'string') {
      return { ok: false, appliedKeys: [], error: 'JSON input must be a string' };
    }
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, appliedKeys: [], error: 'JSON root must be an object' };
      }
      const root = parsed as Record<string, unknown>;
      const rawSchema = hasOwn(root, 'schema') ? root.schema : undefined;
      if (rawSchema !== undefined) {
        if (typeof rawSchema !== 'string' || !SUPPORTED_SETTINGS_SCHEMAS.has(rawSchema)) {
          return {
            ok: false,
            appliedKeys: [],
            error: `Unsupported settings schema "${formatSchemaValue(rawSchema)}" (supported: cgs.settings.v1, cgs.settings.v2)`,
          };
        }
      }
      const rawSchemaVersion = hasOwn(root, 'schemaVersion') ? root.schemaVersion : undefined;
      if (rawSchemaVersion !== undefined) {
        if (rawSchemaVersion !== 1 && rawSchemaVersion !== 2) {
          return {
            ok: false,
            appliedKeys: [],
            error: `Unsupported settings schemaVersion "${formatSchemaValue(rawSchemaVersion)}" (supported: 1, 2)`,
          };
        }
      }
      const hasWrappedSettings =
        hasOwn(root, 'settings') &&
        root.settings !== null &&
        typeof root.settings === 'object' &&
        !Array.isArray(root.settings);
      const candidate = hasWrappedSettings ? (root.settings as Record<string, unknown>) : root;
      const safeCandidate: Record<string, unknown> = {};
      for (const key of Object.keys(candidate)) {
        if (isUnsafeObjectKey(key)) continue;
        safeCandidate[key] = candidate[key];
      }
      if (rawSchema !== undefined) safeCandidate.schema = rawSchema;
      if (rawSchemaVersion !== undefined) safeCandidate.schemaVersion = rawSchemaVersion;
      const migrated = migratePersistedSettings(safeCandidate);
      const sanitized = sanitizeSettingsPatch(
        migrated,
        this.state.aiProvider,
        this.state.aiProfiles,
        this.state.aiToolAllowlist,
      );
      if (Object.keys(sanitized).length === 0) {
        return { ok: false, appliedKeys: [], error: 'No recognized settings found in JSON' };
      }
      this.expandWorkspaceLayoutPreset(sanitized);
      const normalized = normalizeAiSettingsPatch(sanitized, this.state);
      const keys = Object.keys(normalized) as Array<keyof StudioSettings>;
      this.applyInternalPatch(normalized);
      return { ok: true, appliedKeys: keys };
    } catch (err) {
      return {
        ok: false,
        appliedKeys: [],
        error: err instanceof Error ? err.message : 'Invalid JSON syntax',
      };
    }
  }

  private buildAiProviderConfig(s: StudioSettings): AiProviderRuntimeConfig {
    const active = s.aiProvider;
    const profile = s.aiProfiles[active] ?? getDefaultAiProfiles()[active];
    return {
      provider: active,
      baseUrl: profile.baseUrl,
      modelId: profile.modelId,
      reasoningEffort: profile.reasoningEffort,
      temperature: profile.temperature,
      maxOutputTokens: profile.maxOutputTokens,
      toolPolicy: s.aiToolPolicy,
      toolAllowlist: { ...s.aiToolAllowlist },
      fallbackProvider: s.aiFallbackProvider,
      fallbackChain: resolveAiFallbackChain(active, s.aiFallbackProvider),
      maxToolSteps: s.aiMaxToolSteps,
      tokenBudget: s.aiTokenBudget,
      hasSessionKey: Boolean(getAiProviderApiKey(active) ?? getAiSessionApiKey()),
    };
  }

  getAiProviderConfig(): AiProviderRuntimeConfig {
    return this.buildAiProviderConfig(this.state);
  }

  private applyInternalPatch(
    partial: Partial<StudioSettings>,
    opts: { skipStoreSync?: boolean; skipSoundSync?: boolean; skipPersist?: boolean } = {},
  ): boolean {
    const changed = new Set<keyof StudioSettings>();
    const nextState: StudioSettings = { ...this.state };
    for (const key of Object.keys(partial) as (keyof StudioSettings)[]) {
      if (!hasOwn(partial, key) || isUnsafeObjectKey(key)) continue;
      const nextVal = partial[key];
      if (nextVal === undefined) continue;
      const prevVal = this.state[key];
      if (!settingsValuesEqual(prevVal, nextVal)) {
        changed.add(key);
        (nextState as unknown as Record<string, unknown>)[key] = nextVal;
      }
    }
    if (changed.size === 0) return false;

    const aiChanged =
      changed.has('aiProvider') ||
      changed.has('aiBaseUrl') ||
      changed.has('aiModelId') ||
      changed.has('aiUseServerEnv') ||
      changed.has('aiProfiles') ||
      changed.has('aiToolPolicy') ||
      changed.has('aiToolAllowlist') ||
      changed.has('aiFallbackProvider') ||
      changed.has('aiMaxToolSteps') ||
      changed.has('aiTokenBudget');

    this.state = nextState;
    this.applyDomAttributes();
    if (!opts.skipPersist) {
      this.persist(changed);
    }

    const epoch = this.disposeEpoch;
    const isOuter = !this.notifying;
    this.notifying = true;
    this.notifyQueue.push({ state: nextState, changed, aiChanged });
    try {
      this.syncExternalStores(changed, opts);
      if (!isOuter) return true;

      let steps = 0;
      while (this.notifyQueue.length > 0) {
        if (this.disposeEpoch !== epoch) break;
        steps += 1;
        if (steps > MAX_REENTRANT_NOTIFICATIONS) {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn(
              '[SettingsStore] Aborted re-entrant subscriber notification loop after',
              MAX_REENTRANT_NOTIFICATIONS,
              'updates',
            );
          }
          break;
        }
        const item = this.notifyQueue.shift()!;
        const snapshot = Array.from(this.listeners);
        for (const fn of snapshot) {
          if (this.disposeEpoch !== epoch) break;
          if (!this.listeners.has(fn)) continue;
          try {
            fn(item.state, new Set(item.changed));
          } catch {
            // isolate subscriber errors
          }
        }
        if (this.disposeEpoch !== epoch) break;
        if (
          item.aiChanged &&
          typeof window !== 'undefined' &&
          typeof window.dispatchEvent === 'function'
        ) {
          try {
            window.dispatchEvent(
              new CustomEvent('cgs:ai-config-changed', {
                detail: this.buildAiProviderConfig(item.state),
              }),
            );
          } catch {
            // ignore CustomEvent errors in minimal test shims
          }
        }
      }
    } finally {
      if (isOuter) {
        this.notifying = false;
        this.notifyQueue.length = 0;
      }
    }
    return true;
  }

  private syncExternalStores(
    changed: Set<keyof StudioSettings>,
    opts: { skipStoreSync?: boolean; skipSoundSync?: boolean } = {},
  ): void {
    if (!opts.skipStoreSync) {
      const storePatch: Partial<ReturnType<typeof store.get>> = {};
      if (changed.has('theme') && store.get().theme !== this.state.theme) {
        storePatch.theme = this.state.theme;
      }
      if (
        changed.has('colorblindSafe') &&
        store.get().colorblindSafe !== this.state.colorblindSafe
      ) {
        storePatch.colorblindSafe = this.state.colorblindSafe;
      }
      if (
        changed.has('experienceMode') &&
        store.get().experienceMode !== this.state.experienceMode
      ) {
        storePatch.experienceMode = this.state.experienceMode;
      }
      if (Object.keys(storePatch).length > 0) {
        this.syncingStore = true;
        try {
          store.patch(storePatch);
        } finally {
          this.syncingStore = false;
        }
      }

      if (changed.has('defaultInstrument') || changed.has('lsfMode')) {
        const spec = getInstrumentPresetSpec(this.state.defaultInstrument);
        const uvLsf = this.state.lsfMode === 'instrument' ? spec.uvLsf : undefined;
        const scPatch: Partial<ReturnType<typeof store.get>['spectraControls']> = { uvLsf };
        if (changed.has('defaultInstrument')) {
          if (spec.rUV !== undefined) scPatch.rUV = spec.rUV;
          if (spec.rXray !== undefined) scPatch.rXray = spec.rXray;
          scPatch.snr = spec.snr;
          setObservatoryPreset(spec.observatoryId);
        }
        this.syncingStore = true;
        try {
          store.updateSpectraControls(scPatch);
        } finally {
          this.syncingStore = false;
        }
      }
    }

    if (!opts.skipSoundSync && changed.has('soundEnabled')) {
      if (uisfx.isEnabled() !== this.state.soundEnabled) {
        this.syncingSound = true;
        try {
          uisfx.setEnabled(this.state.soundEnabled);
        } finally {
          this.syncingSound = false;
        }
      }
    }

    if (changed.has('cacheQuotaMb')) {
      applyClientCacheQuota(this.state.cacheQuotaMb);
    }
  }

  private applyDomAttributesToElement(el: HTMLElement | null, s: StudioSettings): void {
    if (!el) return;
    const accentOpt = getAccentThemeOption(s.accentTheme);
    const accentTokens = s.theme === 'light' ? accentOpt.light : accentOpt.dark;
    el.dataset.brandLogo = s.brandLogo;
    el.dataset.iconStyle = s.iconStyle;
    el.dataset.accentTheme = s.accentTheme;
    el.dataset.workspaceLayout = s.workspaceLayoutPreset;
    el.dataset.mathMode = s.mathTypography;
    el.dataset.density = s.uiDensity;
    el.dataset.fontScale = String(s.fontScale);
    el.dataset.uiBrightness = s.uiBrightness.toFixed(2);
    el.dataset.viewportExposure = s.viewportExposure.toFixed(2);
    el.dataset.reducedMotion = String(s.reducedMotion);
    el.dataset.tooltipsEnabled = String(s.tooltipsEnabled);
    el.dataset.experienceMode = s.experienceMode;
    el.dataset.beginnerExplanations = String(s.showBeginnerExplanations);
    el.dataset.perfFooter = String(s.showPerfFooter);
    el.dataset.rendererPref = s.rendererPreference;
    el.dataset.powerSave = String(s.powerSaveMode);
    el.dataset.terminalFontSize = String(s.terminalFontSize);
    el.dataset.terminalHeightPx = String(s.terminalHeightPx);
    el.dataset.terminalAutoSave = String(s.terminalAutoSaveArtifacts);
    el.dataset.defaultInstrument = s.defaultInstrument;
    el.dataset.lsfMode = s.lsfMode;
    el.dataset.velocityFrame = s.velocityFrame;
    el.dataset.ionizationTable = s.ionizationTable;
    el.dataset.continuumOrder = String(s.continuumOrder);
    el.dataset.cosmologyPreset = s.cosmologyPreset;
    el.dataset.cacheQuotaMb = String(s.cacheQuotaMb);
    if (el === document.documentElement && el.style && typeof el.style.setProperty === 'function') {
      el.style.setProperty('--cgs-font-scale', `${(s.fontScale / 100).toFixed(2)}`);
      el.style.setProperty('--cgs-ui-brightness', s.uiBrightness.toFixed(2));
      // Never set `filter` on <html>: CSS filter on root creates a containing block
      // that breaks `position: fixed` modals/tooltips and degrades backdrop-filter blur.
      // Instead, studio.css applies `--cgs-ui-brightness` on the `.studio-shell` wrapper.
      if (typeof el.style.removeProperty === 'function') {
        el.style.removeProperty('filter');
      } else {
        el.style.filter = '';
      }
      if (s.colorblindSafe) {
        if (typeof el.style.removeProperty === 'function') {
          el.style.removeProperty('--accent');
          el.style.removeProperty('--accent-soft');
          el.style.removeProperty('--accent-border');
          el.style.removeProperty('--accent-text');
          el.style.removeProperty('--focus-ring');
          el.style.removeProperty('--focus-ring-soft');
        }
      } else {
        el.style.setProperty('--accent', accentTokens.accent);
        el.style.setProperty('--accent-soft', accentTokens.accentSoft);
        el.style.setProperty('--accent-border', accentTokens.accentBorder);
        el.style.setProperty('--accent-text', accentTokens.accentText);
        el.style.setProperty('--focus-ring', accentTokens.focusRing);
        el.style.setProperty('--focus-ring-soft', accentTokens.focusRingSoft);
      }
      el.style.setProperty('--cgs-terminal-font-size', `${s.terminalFontSize}px`);
      el.style.setProperty('--cgs-terminal-height', `${s.terminalHeightPx}px`);
    }
  }

  private applyDocumentBrandDom(s: StudioSettings): void {
    if (typeof document === 'undefined') return;
    const logoOpt = getBrandLogoOption(s.brandLogo);
    if (typeof document.querySelector === 'function') {
      let link =
        document.querySelector<HTMLLinkElement>('link[rel="icon"][sizes="64x64"]') ??
        document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!link && document.head && typeof document.createElement === 'function') {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
      }
      if (link) {
        link.type = 'image/png';
        link.href = logoOpt.faviconSrc;
      }
      const hiDpiLink = document.querySelector<HTMLLinkElement>('link[rel="icon"][sizes="256x256"]');
      if (hiDpiLink) {
        hiDpiLink.href = logoOpt.src;
      }
      const appleTouchLink = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
      if (appleTouchLink) {
        appleTouchLink.href = logoOpt.src;
      }
    }

    if (typeof document.querySelectorAll === 'function') {
      const standardSrcSet = getBrandLogoSrcSet(logoOpt);
      document.querySelectorAll<HTMLImageElement>('.brand-logo-img').forEach((img) => {
        const isLarge = img.dataset.logoSize === 'lg';
        const desiredSrc = isLarge ? logoOpt.src : logoOpt.faviconSrc;
        const desiredSrcSet = isLarge ? `${logoOpt.src} 1x, ${logoOpt.src} 2x` : standardSrcSet;
        if (img.getAttribute('src') !== desiredSrc) {
          img.src = desiredSrc;
        }
        if (img.srcset !== desiredSrcSet) {
          img.srcset = desiredSrcSet;
        }
        img.alt = `HaloSight (${logoOpt.label})`;
      });
    }
  }

  private applyDomAttributes(): void {
    if (typeof document === 'undefined') return;
    const s = this.state;
    if (s.accentTheme !== 'sapphire') {
      ensureOptionalAccentThemesStyles();
    }
    this.applyDomAttributesToElement(document.documentElement, s);
    if (document.body) {
      if (
        this.domContentLoadedHandler &&
        typeof window !== 'undefined' &&
        typeof window.removeEventListener === 'function'
      ) {
        window.removeEventListener('DOMContentLoaded', this.domContentLoadedHandler);
        this.domContentLoadedHandler = null;
      }
      this.applyDomAttributesToElement(document.body, s);
    } else if (
      !this.domContentLoadedHandler &&
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      const onDomReady = () => {
        this.domContentLoadedHandler = null;
        if (typeof document === 'undefined' || !document.body) return;
        const current = this.state;
        this.applyDomAttributesToElement(document.body, current);
        this.applyDocumentBrandDom(current);
      };
      this.domContentLoadedHandler = onDomReady;
      window.addEventListener('DOMContentLoaded', onDomReady, { once: true });
    }

    this.applyDocumentBrandDom(s);
  }

  /** With `changed`, view settings this tab did not touch stay as another tab saved them. */
  private persist(changed?: ReadonlySet<keyof StudioSettings>): boolean {
    try {
      if (typeof localStorage === 'undefined') return true;
      const kept = changed ? pickViewSettings(readPersistedSettings()) : {};
      for (const key of VIEW_SETTINGS) if (changed?.has(key)) delete kept[key];
      const others = readWindowViews().filter(([id]) => id !== this.group);
      localStorage.setItem(
        WINDOW_VIEWS_KEY,
        JSON.stringify([...others, [this.group, pickViewSettings(this.state)]].slice(-MAX_WINDOW_VIEWS)),
      );
      localStorage.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SETTINGS_SCHEMA_VERSION,
          schema: SETTINGS_SCHEMA_ID,
          ...this.state,
          ...kept,
        }),
      );
      localStorage.setItem(EXPERIENCE_MODE_STORAGE_KEY, this.state.experienceMode);
      this.lastPersistError = null;
      return true;
    } catch (err) {
      this.lastPersistError = err instanceof Error ? err.message : String(err);
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[SettingsStore] Failed to persist settings to localStorage:', err);
      }
      return false;
    }
  }

  /** Build the standardized postMessage payload for the 3D iframe. */
  getIframeSyncPayload(): {
    type: 'cgs-settings-sync';
    tooltipsEnabled: boolean;
    tooltipDelayMs: TooltipDelayMs;
    tooltipShowShortcuts: boolean;
    tooltipShowPhysics: boolean;
    tooltipShowDetails: boolean;
    reducedMotion: boolean;
    mathTypography: MathTypographyMode;
    rendererPreference: RendererPreference;
    svoBrickBudgetMb: SvoBrickBudgetMb;
    fpsCap: FpsCapOption;
    powerSaveMode: boolean;
    defaultCameraProjection: CameraProjectionMode;
  } {
    const s = this.state;
    return {
      type: 'cgs-settings-sync',
      tooltipsEnabled: s.tooltipsEnabled,
      tooltipDelayMs: s.tooltipDelayMs,
      tooltipShowShortcuts: s.tooltipShowShortcuts,
      tooltipShowPhysics: s.tooltipShowPhysics,
      tooltipShowDetails: s.tooltipShowDetails,
      reducedMotion: s.reducedMotion,
      mathTypography: s.mathTypography,
      rendererPreference: s.rendererPreference,
      svoBrickBudgetMb: s.svoBrickBudgetMb,
      fpsCap: s.fpsCap,
      powerSaveMode: s.powerSaveMode,
      defaultCameraProjection: s.defaultCameraProjection,
    };
  }
}

export const settingsStore = new SettingsStore();
