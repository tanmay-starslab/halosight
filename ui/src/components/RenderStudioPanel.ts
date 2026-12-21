/**
 * Pro-grade 6-tab 3D Render Studio control panel for HaloSight's 3D View.
 *
 * Every slider, toggle, segmented control, colormap swatch, camera bookmark,
 * pro preset, and starred custom bookmark dispatches live typed commands to
 * `Viewport3D` -> `/portals/unified3d/index.html` -> `viewer3d.js`.
 *
 * UI invariants enforced:
 *  - Zero dot separators (U+00B7 / U+2022), zero emoji, zero native `title`
 *  - All tooltips via `data-tooltip` (never duplicated with `title` or `data-tip`)
 *  - WCAG 2.2 AA contrast (>= 4.5:1) in both Dark and Light themes
 *  - `prefers-reduced-motion` compliant tab swipe and drawer transitions
 */

import {
  renderControlGlassIcon,
  type RenderGlassIconName,
} from '../icons/renderGlassIcons';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { applyRuleTargets, type View3dRulesMessage } from '../lib/controlGate';
import {
  applyTransferFunction2DPresetToState,
  isTransferFunction2DPresetId,
  listTransferFunction2DPresets,
  type TransferFunction2DConfig,
  type TransferFunction2DLut,
  type TransferFunction2DPresetId,
  type TransferFunction2DPresetSummary,
} from '../lib/transferFunction2d';
import {
  clampKeyDuration,
  frameCount,
  parseCameraPose,
  poseAtFrame,
  type CameraKeyframe,
} from '../lib/cameraPath';

export type RenderStudioTabId = 'volume' | 'stars' | 'camera' | 'postfx' | 'slice' | 'presets';

export type StudioColormapId =
  | 'viridis'
  | 'inferno'
  | 'magma'
  | 'plasma'
  | 'cividis'
  | 'turbo'
  | 'ice-fire';

export type RaymarchQuality = 'draft' | 'balanced' | 'ultra';
export type ScaleMode = 'log' | 'linear';
export type AstroRenderEngineMode = 'volume-raymarch' | 'astro-3dgs' | 'hybrid-volume-3dgs';
export type SplatRadiativeTransferMode = 'optically-thin' | 'beer-lambert';

export interface SplatRenderModeConfig {
  engineMode: AstroRenderEngineMode;
  radiativeTransfer: SplatRadiativeTransferMode;
}

export const ASTRO_RENDER_ENGINE_MODES: ReadonlyArray<{
  value: AstroRenderEngineMode;
  label: string;
  badge?: string;
  tip: string;
}> = [
  {
    value: 'volume-raymarch',
    label: 'Volume Raymarch',
    badge: 'Default',
    tip: 'Native 3D volume raymarching across multi-level density cubes (1D spectroscopy always uses native simulation particles)',
  },
  {
    value: 'astro-3dgs',
    label: 'Astro-3DGS Splats',
    tip: 'Training-free anisotropic 3D Gaussian splatting for real-time 3D and 2D rendering (never used for 1D spectroscopy)',
  },
  {
    value: 'hybrid-volume-3dgs',
    label: 'Hybrid: Volume + 3DGS Stars/Dust',
    tip: 'Gas volume raymarch composited with anisotropic 3DGS stars and dust lanes for real-time 3D and 2D rendering',
  },
];

export const SPLAT_RADIATIVE_TRANSFER_MODES: ReadonlyArray<{
  value: SplatRadiativeTransferMode;
  label: string;
  tip: string;
}> = [
  {
    value: 'optically-thin',
    label: 'Optically Thin Additive',
    tip: 'Exact order-independent additive projection conserving total mass, flux, and integrated column density',
  },
  {
    value: 'beer-lambert',
    label: 'Beer-Lambert Dust',
    tip: 'Depth-sorted front-to-back Beer-Lambert radiative transfer with dust attenuation',
  },
];
export type StudioProjection = 'persp' | 'ortho';
export type ToneMappingMode = 'aces' | 'reinhard' | 'linear';
export type BackdropMode = 'deep-space' | 'pure-black' | 'paper-light';
export type StudioDustLaw = 'skirt' | 'temet' | 'calzetti' | 'cardelli' | 'pei';
export type StudioCameraBookmark =
  | 'face-on'
  | 'edge-on'
  | 'iso'
  | 'zoom-core'
  | 'virial-r200c'
  | 'wide-halo';

export interface RenderStudioVolumeState {
  opacity: number;
  gamma: number;
  densityFloor: number;
  densityCeiling: number;
  colormap: StudioColormapId;
  scaleMode: ScaleMode;
  quality: RaymarchQuality;
  isoEnabled: boolean;
  isoThreshold: number;
  transferFunction2dPreset: TransferFunction2DPresetId | null;
}

export interface RenderStudioTransferFunction2DPayload {
  enabled: boolean;
  presetId: TransferFunction2DPresetId | null;
  config: TransferFunction2DConfig | null;
  lut: TransferFunction2DLut | null;
}

export const DRISHTI_2D_TF_PRESETS: ReadonlyArray<TransferFunction2DPresetSummary> =
  listTransferFunction2DPresets();

const DRISHTI_2D_TF_TAGS: Record<TransferFunction2DPresetId, string> = {
  'filament-shock-boundaries': 'Shocks',
  'multi-phase-core-halo': 'Phases',
  'optically-thin-emission': 'Emission',
  'iso-surface-shells': 'Shells',
};

export interface RenderStudioStarsState {
  starsVisible: boolean;
  pointSize: number;
  crispness: number;
  brightness: number;
  gasStarsBlend: number;
  dustStrength: number;
  dustVisible: boolean;
  dustLaw: StudioDustLaw;
}

export interface RenderStudioCameraState {
  autoOrbit: boolean;
  orbitSpeed: number;
  orbitReverse: boolean;
  fov: number;
  projection: StudioProjection;
  bookmark: StudioCameraBookmark | null;
  turntableSweep: boolean;
}

export interface RenderStudioPostFxState {
  exposure: number;
  contrast: number;
  saturation: number;
  toneMapping: ToneMappingMode;
  bloomStrength: number;
  bloomThreshold: number;
  vignette: number;
  backdrop: BackdropMode;
}

export interface RenderStudioClipState {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
}

export interface RenderStudioOverlaysState {
  showVirialSphere: boolean;
  showTriad: boolean;
  showScaleBar: boolean;
  showSightlines: boolean;
  showImpactRings: boolean;
  showVelocityVectors: boolean;
}

export interface RenderStudioState {
  volume: RenderStudioVolumeState;
  stars: RenderStudioStarsState;
  camera: RenderStudioCameraState;
  postfx: RenderStudioPostFxState;
  clip: RenderStudioClipState;
  overlays: RenderStudioOverlaysState;
  renderEngine: SplatRenderModeConfig;
}

export interface StarredPresetRecord {
  id: string;
  name: string;
  createdAt: number;
  state: RenderStudioState;
}

export interface ProLookPreset {
  id: string;
  label: string;
  tag: string;
  patch: Partial<{
    volume: Partial<RenderStudioVolumeState>;
    stars: Partial<RenderStudioStarsState>;
    camera: Partial<RenderStudioCameraState>;
    postfx: Partial<RenderStudioPostFxState>;
    clip: Partial<RenderStudioClipState>;
    overlays: Partial<RenderStudioOverlaysState>;
  }>;
}

export interface RenderStudioHost {
  applyRenderStudio(state: RenderStudioState): void;
  applyStudioCamera(camera: RenderStudioCameraState & { reset?: boolean; explicitOrbit?: boolean }): void;
  applyStudioPostFx(postfx: RenderStudioPostFxState): void;
  applyStudioClip(clip: RenderStudioClipState): void;
  applySplatRenderMode?(config: SplatRenderModeConfig): void;
  applyStudioTransferFunction2D?(payload: RenderStudioTransferFunction2DPayload): void;
  onRenderStudioOpenChange?(open: boolean): void;
  /** 88B export card: the shown gas cube for the offline HTML (Viewport3D.requestExportCube). */
  requestExportCube?(): Promise<Record<string, unknown> | null>;
  /** c5 camera path and movie: request/response with the 3D view (Viewport3D.requestViewer). */
  requestViewer?(type: string, payload?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | null>;
}

/** Offline movie sizes (16:9); 3840x2160 is the cap the 3D view accepts. */
export const MOVIE_SIZES: ReadonlyArray<{ id: string; w: number; h: number }> = [
  { id: '1080p', w: 1920, h: 1080 },
  { id: '1440p', w: 2560, h: 1440 },
  { id: '4K', w: 3840, h: 2160 },
];
export const MOVIE_FPS: readonly number[] = [24, 30, 60];

export const STARRED_PRESETS_STORAGE_KEY = 'halosight.renderStudio.starredPresets.v1';
const MAX_STARRED_PRESETS = 24;
const STYLE_ELEMENT_ID = 'cgs-render-studio-panel-styles';

export interface ColormapSwatchMeta {
  id: StudioColormapId;
  label: string;
  gradient: string;
}

export const STUDIO_COLORMAPS: readonly ColormapSwatchMeta[] = [
  {
    id: 'viridis',
    label: 'Viridis',
    gradient: 'linear-gradient(90deg, #440154 0%, #3b528b 28%, #21918c 55%, #5ec962 78%, #fde725 100%)',
  },
  {
    id: 'inferno',
    label: 'Inferno',
    gradient: 'linear-gradient(90deg, #000004 0%, #57106e 28%, #bc3754 55%, #f98e09 78%, #fcffa4 100%)',
  },
  {
    id: 'magma',
    label: 'Magma',
    gradient: 'linear-gradient(90deg, #000004 0%, #51127c 28%, #b73779 55%, #fb8861 78%, #fcfdbf 100%)',
  },
  {
    id: 'plasma',
    label: 'Plasma',
    gradient: 'linear-gradient(90deg, #0d0887 0%, #7e03a8 28%, #cc4778 55%, #f89540 78%, #f0f921 100%)',
  },
  {
    id: 'cividis',
    label: 'Cividis',
    gradient: 'linear-gradient(90deg, #002051 0%, #3d4d6c 28%, #7b7b78 55%, #bcaf6f 78%, #fdea45 100%)',
  },
  {
    id: 'turbo',
    label: 'Turbo',
    gradient: 'linear-gradient(90deg, #30123b 0%, #28bbec 28%, #a2fc3c 55%, #fb8022 78%, #7a0403 100%)',
  },
  {
    id: 'ice-fire',
    label: 'Ice-Fire',
    gradient: 'linear-gradient(90deg, #061838 0%, #1d78c8 25%, #e5eef5 50%, #eb7a28 75%, #6e1008 100%)',
  },
];

export const CAMERA_BOOKMARKS: ReadonlyArray<{
  id: StudioCameraBookmark;
  label: string;
  tip: string;
  icon: RenderGlassIconName;
}> = [
  { id: 'face-on', label: 'Face-On', tip: 'Fly to disk angular momentum pole (inclination 0 deg)', icon: 'cam-face-on' },
  { id: 'edge-on', label: 'Edge-On', tip: 'Fly to galactic midplane edge-on orientation (90 deg)', icon: 'cam-edge-on' },
  { id: 'iso', label: 'Isometric', tip: 'Fly to balanced 35 deg / 45 deg three-quarter view', icon: 'cam-isometric' },
  { id: 'zoom-core', label: 'Core Zoom', tip: 'Close-up framing on central stellar disk and nucleus', icon: 'cam-core-zoom' },
  { id: 'virial-r200c', label: 'Virial R200c', tip: 'Frame full R200c virial radius boundary', icon: 'cam-virial' },
  { id: 'wide-halo', label: 'CGM Wide', tip: 'Wide panoramic view across extended circumgalactic halo', icon: 'cam-cgm-wide' },
];

export const PRO_LOOK_PRESETS: readonly ProLookPreset[] = [
  {
    id: 'crisp-fire2-stars',
    label: 'Crisp FIRE-2 Stars',
    tag: 'Stars',
    patch: {
      volume: { opacity: 0.42, gamma: 0.9, colormap: 'inferno', quality: 'ultra', isoEnabled: false },
      stars: {
        starsVisible: true,
        pointSize: 0.8,
        crispness: 1.85,
        brightness: 1.45,
        gasStarsBlend: 0.78,
        dustStrength: 1.15,
        dustVisible: true,
      },
      camera: { fov: 32, projection: 'persp', bookmark: 'zoom-core' },
      postfx: {
        exposure: 1.15,
        contrast: 1.18,
        saturation: 1.12,
        toneMapping: 'aces',
        bloomStrength: 0.35,
        bloomThreshold: 0.74,
        vignette: 0.22,
        backdrop: 'pure-black',
      },
    },
  },
  {
    id: 'deep-cgm-halo',
    label: 'Deep CGM Halo',
    tag: 'Halo',
    patch: {
      volume: {
        opacity: 0.88,
        gamma: 1.15,
        densityFloor: -5.4,
        densityCeiling: -0.4,
        colormap: 'viridis',
        scaleMode: 'log',
        quality: 'balanced',
        isoEnabled: false,
      },
      stars: {
        starsVisible: true,
        pointSize: 1.0,
        crispness: 1.0,
        brightness: 0.9,
        gasStarsBlend: 0.32,
        dustStrength: 0.6,
        dustVisible: true,
      },
      camera: { fov: 42, projection: 'persp', bookmark: 'wide-halo' },
      postfx: {
        exposure: 1.08,
        contrast: 1.06,
        saturation: 1.05,
        toneMapping: 'aces',
        bloomStrength: 0.22,
        bloomThreshold: 0.68,
        vignette: 0.18,
        backdrop: 'deep-space',
      },
    },
  },
  {
    id: 'multi-phase-volume',
    label: 'Multi-Phase Volume',
    tag: 'Volume',
    patch: {
      volume: {
        opacity: 0.92,
        gamma: 1.25,
        densityFloor: -5.0,
        densityCeiling: 0.6,
        colormap: 'ice-fire',
        scaleMode: 'log',
        quality: 'ultra',
        isoEnabled: true,
        isoThreshold: 0.48,
      },
      stars: {
        starsVisible: true,
        pointSize: 0.9,
        crispness: 1.1,
        brightness: 0.75,
        gasStarsBlend: 0.24,
        dustStrength: 0.4,
        dustVisible: false,
      },
      camera: { fov: 36, projection: 'persp', bookmark: 'iso' },
      postfx: {
        exposure: 1.05,
        contrast: 1.14,
        saturation: 1.18,
        toneMapping: 'reinhard',
        bloomStrength: 0.18,
        bloomThreshold: 0.76,
        vignette: 0.1,
        backdrop: 'deep-space',
      },
    },
  },
  {
    id: 'publication-clean',
    label: 'Publication Clean',
    tag: 'Print',
    patch: {
      volume: {
        opacity: 0.82,
        gamma: 1.0,
        densityFloor: -4.8,
        densityCeiling: 0.4,
        colormap: 'cividis',
        scaleMode: 'log',
        quality: 'ultra',
        isoEnabled: false,
      },
      stars: {
        starsVisible: true,
        pointSize: 0.9,
        crispness: 1.2,
        brightness: 1.0,
        gasStarsBlend: 0.42,
        dustStrength: 0.8,
        dustVisible: true,
      },
      camera: { fov: 30, projection: 'ortho', bookmark: 'face-on' },
      postfx: {
        exposure: 1.0,
        contrast: 1.05,
        saturation: 1.0,
        toneMapping: 'linear',
        bloomStrength: 0.0,
        bloomThreshold: 0.9,
        vignette: 0.0,
        backdrop: 'paper-light',
      },
    },
  },
  {
    id: 'dust-and-disk',
    label: 'Dust & Disk',
    tag: 'Disk',
    patch: {
      volume: {
        opacity: 0.68,
        gamma: 0.95,
        densityFloor: -4.2,
        densityCeiling: 0.8,
        colormap: 'magma',
        scaleMode: 'log',
        quality: 'ultra',
        isoEnabled: false,
      },
      stars: {
        starsVisible: true,
        pointSize: 1.1,
        crispness: 1.55,
        brightness: 1.3,
        gasStarsBlend: 0.64,
        dustStrength: 1.75,
        dustVisible: true,
      },
      camera: { fov: 34, projection: 'persp', bookmark: 'edge-on' },
      postfx: {
        exposure: 1.12,
        contrast: 1.22,
        saturation: 1.15,
        toneMapping: 'aces',
        bloomStrength: 0.28,
        bloomThreshold: 0.7,
        vignette: 0.25,
        backdrop: 'pure-black',
      },
    },
  },
];

export function createDefaultRenderStudioState(): RenderStudioState {
  return {
    volume: {
      opacity: 0.78,
      gamma: 1.0,
      densityFloor: -4.5,
      densityCeiling: 0.5,
      colormap: 'inferno',
      scaleMode: 'log',
      quality: 'balanced',
      isoEnabled: false,
      isoThreshold: 0.45,
      transferFunction2dPreset: null,
    },
    stars: {
      starsVisible: true,
      pointSize: 1.0,
      crispness: 1.0,
      brightness: 1.0,
      gasStarsBlend: 0.5,
      dustStrength: 1.0,
      dustVisible: true,
      dustLaw: 'skirt',
    },
    camera: {
      autoOrbit: false,
      orbitSpeed: 20,
      orbitReverse: false,
      fov: 35,
      projection: 'persp',
      bookmark: null,
      turntableSweep: false,
    },
    postfx: {
      exposure: 1.0,
      contrast: 1.0,
      saturation: 1.0,
      toneMapping: 'linear',
      bloomStrength: 0.0,
      bloomThreshold: 0.72,
      vignette: 0.0,
      backdrop: 'deep-space',
    },
    clip: {
      xMin: -1.0,
      xMax: 1.0,
      yMin: -1.0,
      yMax: 1.0,
      zMin: -1.0,
      zMax: 1.0,
    },
    overlays: {
      showVirialSphere: false,
      showTriad: false,
      showScaleBar: true,
      showSightlines: false,
      showImpactRings: false,
      showVelocityVectors: false,
    },
    renderEngine: {
      engineMode: 'volume-raymarch',
      radiativeTransfer: 'optically-thin',
    },
  };
}

export function cloneRenderStudioState(state: RenderStudioState): RenderStudioState {
  return {
    volume: { ...state.volume },
    stars: { ...state.stars },
    camera: { ...state.camera },
    postfx: { ...state.postfx },
    clip: { ...state.clip },
    overlays: { ...state.overlays },
    renderEngine: { ...state.renderEngine },
  };
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function clampOrFallback(raw: unknown, fallback: number, lo: number, hi: number): number {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') {
    return clamp(fallback, lo, hi);
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return clamp(fallback, lo, hi);
  return Math.max(lo, Math.min(hi, num));
}

export function sanitizeLoadedState(raw: unknown): RenderStudioState {
  const base = createDefaultRenderStudioState();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  if (obj.volume && typeof obj.volume === 'object') {
    const v = obj.volume as Record<string, unknown>;
    base.volume.opacity = clampOrFallback(v.opacity, base.volume.opacity, 0.05, 1.0);
    base.volume.gamma = clampOrFallback(v.gamma, base.volume.gamma, 0.3, 3.0);
    base.volume.densityFloor = clampOrFallback(v.densityFloor, base.volume.densityFloor, -6.0, 0.0);
    base.volume.densityCeiling = clampOrFallback(v.densityCeiling, base.volume.densityCeiling, -3.0, 3.0);
    if (base.volume.densityFloor >= base.volume.densityCeiling) {
      base.volume.densityCeiling = Math.min(3.0, base.volume.densityFloor + 0.5);
    }
    if (typeof v.colormap === 'string' && STUDIO_COLORMAPS.some((c) => c.id === v.colormap)) {
      base.volume.colormap = v.colormap as StudioColormapId;
    }
    if (v.scaleMode === 'log' || v.scaleMode === 'linear') base.volume.scaleMode = v.scaleMode;
    if (v.quality === 'draft' || v.quality === 'balanced' || v.quality === 'ultra') base.volume.quality = v.quality;
    if (typeof v.isoEnabled === 'boolean') base.volume.isoEnabled = v.isoEnabled;
    base.volume.isoThreshold = clampOrFallback(v.isoThreshold, base.volume.isoThreshold, 0.05, 0.95);
    if (v.transferFunction2dPreset === null) {
      base.volume.transferFunction2dPreset = null;
    } else if (isTransferFunction2DPresetId(v.transferFunction2dPreset)) {
      base.volume.transferFunction2dPreset = v.transferFunction2dPreset;
    }
  }
  if (obj.stars && typeof obj.stars === 'object') {
    const s = obj.stars as Record<string, unknown>;
    if (typeof s.starsVisible === 'boolean') base.stars.starsVisible = s.starsVisible;
    base.stars.pointSize = clampOrFallback(s.pointSize, base.stars.pointSize, 0.5, 3.0);
    base.stars.crispness = clampOrFallback(s.crispness, base.stars.crispness, 0.2, 2.5);
    base.stars.brightness = clampOrFallback(s.brightness, base.stars.brightness, 0.2, 3.0);
    base.stars.gasStarsBlend = clampOrFallback(s.gasStarsBlend, base.stars.gasStarsBlend, 0.0, 1.0);
    base.stars.dustStrength = clampOrFallback(s.dustStrength, base.stars.dustStrength, 0.0, 2.0);
    if (typeof s.dustVisible === 'boolean') base.stars.dustVisible = s.dustVisible;
    if (
      s.dustLaw === 'skirt' ||
      s.dustLaw === 'temet' ||
      s.dustLaw === 'calzetti' ||
      s.dustLaw === 'cardelli' ||
      s.dustLaw === 'pei'
    ) {
      base.stars.dustLaw = s.dustLaw;
    }
  }
  if (obj.camera && typeof obj.camera === 'object') {
    const c = obj.camera as Record<string, unknown>;
    if (typeof c.autoOrbit === 'boolean') base.camera.autoOrbit = c.autoOrbit;
    base.camera.orbitSpeed = clampOrFallback(c.orbitSpeed, base.camera.orbitSpeed, 0, 45);
    if (typeof c.orbitReverse === 'boolean') base.camera.orbitReverse = c.orbitReverse;
    base.camera.fov = clampOrFallback(c.fov, base.camera.fov, 15, 90);
    if (c.projection === 'persp' || c.projection === 'ortho') base.camera.projection = c.projection;
    if (typeof c.bookmark === 'string' && CAMERA_BOOKMARKS.some((b) => b.id === c.bookmark)) {
      base.camera.bookmark = c.bookmark as StudioCameraBookmark;
    } else if (c.bookmark === null) {
      base.camera.bookmark = null;
    }
    if (typeof c.turntableSweep === 'boolean') base.camera.turntableSweep = c.turntableSweep;
  }
  if (obj.postfx && typeof obj.postfx === 'object') {
    const p = obj.postfx as Record<string, unknown>;
    base.postfx.exposure = clampOrFallback(p.exposure, base.postfx.exposure, 0.3, 2.5);
    base.postfx.contrast = clampOrFallback(p.contrast, base.postfx.contrast, 0.5, 2.0);
    base.postfx.saturation = clampOrFallback(p.saturation, base.postfx.saturation, 0.0, 2.0);
    if (p.toneMapping === 'aces' || p.toneMapping === 'reinhard' || p.toneMapping === 'linear') {
      base.postfx.toneMapping = p.toneMapping;
    }
    base.postfx.bloomStrength = clampOrFallback(p.bloomStrength, base.postfx.bloomStrength, 0.0, 1.5);
    base.postfx.bloomThreshold = clampOrFallback(p.bloomThreshold, base.postfx.bloomThreshold, 0.2, 1.0);
    base.postfx.vignette = clampOrFallback(p.vignette, base.postfx.vignette, 0.0, 1.0);
    if (p.backdrop === 'deep-space' || p.backdrop === 'pure-black' || p.backdrop === 'paper-light') {
      base.postfx.backdrop = p.backdrop;
    }
  }
  if (obj.clip && typeof obj.clip === 'object') {
    const cl = obj.clip as Record<string, unknown>;
    base.clip.xMin = clampOrFallback(cl.xMin, -1, -1, 0.96);
    base.clip.xMax = clampOrFallback(cl.xMax, 1, Math.max(-0.96, base.clip.xMin + 0.04), 1);
    base.clip.yMin = clampOrFallback(cl.yMin, -1, -1, 0.96);
    base.clip.yMax = clampOrFallback(cl.yMax, 1, Math.max(-0.96, base.clip.yMin + 0.04), 1);
    base.clip.zMin = clampOrFallback(cl.zMin, -1, -1, 0.96);
    base.clip.zMax = clampOrFallback(cl.zMax, 1, Math.max(-0.96, base.clip.zMin + 0.04), 1);
  }
  if (obj.overlays && typeof obj.overlays === 'object') {
    const ov = obj.overlays as Record<string, unknown>;
    if (typeof ov.showVirialSphere === 'boolean') base.overlays.showVirialSphere = ov.showVirialSphere;
    if (typeof ov.showTriad === 'boolean') base.overlays.showTriad = ov.showTriad;
    if (typeof ov.showScaleBar === 'boolean') base.overlays.showScaleBar = ov.showScaleBar;
    if (typeof ov.showSightlines === 'boolean') base.overlays.showSightlines = ov.showSightlines;
    if (typeof ov.showImpactRings === 'boolean') base.overlays.showImpactRings = ov.showImpactRings;
    if (typeof ov.showVelocityVectors === 'boolean') base.overlays.showVelocityVectors = ov.showVelocityVectors;
  }
  if (obj.renderEngine && typeof obj.renderEngine === 'object') {
    const re = obj.renderEngine as Record<string, unknown>;
    if (
      re.engineMode === 'volume-raymarch' ||
      re.engineMode === 'astro-3dgs' ||
      re.engineMode === 'hybrid-volume-3dgs'
    ) {
      base.renderEngine.engineMode = re.engineMode;
    }
    if (re.radiativeTransfer === 'optically-thin' || re.radiativeTransfer === 'beer-lambert') {
      base.renderEngine.radiativeTransfer = re.radiativeTransfer;
    }
  }
  return base;
}

export function loadStarredPresets(storage?: Pick<Storage, 'getItem'> | null): StarredPresetRecord[] {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return [];
    const raw = store.getItem(STARRED_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: StarredPresetRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : '';
      const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim().slice(0, 48) : '';
      if (!id || !name) continue;
      const rawCreated = rec.createdAt;
      const createdAt =
        rawCreated !== null &&
        rawCreated !== undefined &&
        rawCreated !== '' &&
        typeof rawCreated !== 'boolean' &&
        Number.isFinite(Number(rawCreated))
          ? Number(rawCreated)
          : Date.now();
      out.push({
        id,
        name,
        createdAt,
        state: sanitizeLoadedState(rec.state),
      });
      if (out.length >= MAX_STARRED_PRESETS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveStarredPresets(
  records: StarredPresetRecord[],
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return false;
    store.setItem(STARRED_PRESETS_STORAGE_KEY, JSON.stringify(records.slice(0, MAX_STARRED_PRESETS)));
    return true;
  } catch {
    return false;
  }
}

const TAB_DEFS: ReadonlyArray<{ id: RenderStudioTabId; label: string; tip: string; iconName: RenderGlassIconName }> = [
  {
    id: 'volume',
    label: 'Volume',
    tip: 'Volume transfer opacity, gamma, density bounds, colormaps, and isosurface',
    iconName: 'ctrl-volume',
  },
  {
    id: 'stars',
    label: 'Stars',
    tip: 'Starlight point size, PSF sharpness, gas-star blend, and dust attenuation',
    iconName: 'ctrl-stars-dust',
  },
  {
    id: 'camera',
    label: 'Camera',
    tip: 'Auto-orbit speed, FOV, projection mode, camera bookmarks, and turntable',
    iconName: 'ctrl-camera',
  },
  {
    id: 'postfx',
    label: 'Post-FX',
    tip: 'Exposure, contrast, saturation, tone-mapping, bloom, vignette, and backdrop',
    iconName: 'ctrl-postfx',
  },
  {
    id: 'slice',
    label: 'Slice',
    tip: '3D slab clip planes and spatial overlays (virial sphere, triad, scale bar, vectors)',
    iconName: 'ctrl-slice-overlays',
  },
  {
    id: 'presets',
    label: 'Presets',
    tip: 'Visual presets and starred custom 3D look bookmarks',
    iconName: 'ctrl-presets',
  },
];

function ensureRenderStudioStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
.cgs-rs-root {
  position: absolute;
  top: 48px;
  right: 12px;
  bottom: 192px;
  width: min(332px, calc(100% - 76px));
  max-width: calc(100% - 76px);
  z-index: 18;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
  font-family: var(--font-sans);
}
.cgs-rs-root[hidden] {
  display: none !important;
}
@media (max-height: 560px) {
  .cgs-rs-root {
    bottom: clamp(12px, 14vh, 168px);
  }
}
.cgs-rs-toggle {
  pointer-events: auto;
  flex-shrink: 0;
  max-width: 100%;
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 12px;
  border-radius: var(--radius-pill, 999px);
  background: var(--bg-glass-strong);
  backdrop-filter: var(--glass-blur);
  -webkit-backdrop-filter: var(--glass-blur);
  border: 1px solid var(--border-strong);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.01em;
  cursor: pointer;
  box-shadow: var(--shadow-float), var(--glass-specular);
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, transform 100ms ease;
}
.cgs-rs-toggle:hover {
  background: var(--bg-surface-2);
  border-color: var(--accent-border);
}
.cgs-rs-toggle[aria-expanded="true"] {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.cgs-rs-panel {
  position: relative;
  pointer-events: auto;
  width: min(332px, 100%);
  box-sizing: border-box;
  container-type: inline-size;
  container-name: cgs-rs-panel;
  flex: 0 1 auto;
  min-height: 0;
  max-height: calc(100% - 40px);
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: var(--bg-glass-strong);
  backdrop-filter: var(--glass-blur);
  -webkit-backdrop-filter: var(--glass-blur);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-float), var(--glass-specular);
  color: var(--text-primary);
  overflow: hidden;
  transform-origin: top right;
  transition: opacity 160ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.cgs-rs-panel[data-cursor="progress"],
.cgs-rs-panel [data-cursor="progress"] {
  cursor: progress;
}
.cgs-rs-panel[data-cursor="wait"],
.cgs-rs-panel [data-cursor="wait"] {
  cursor: wait;
}
.cgs-rs-computing-pill {
  max-width: 145px;
}
.cgs-rs-panel[hidden] {
  display: none !important;
}
.cgs-rs-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px 7px;
  border-bottom: 1px solid var(--border-hairline);
}
.cgs-rs-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.015em;
  color: var(--text-primary);
}
.cgs-rs-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.cgs-rs-icon-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: #d4d4d8;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.cgs-rs-icon-btn:hover {
  background: rgba(255, 255, 255, 0.10);
  color: #ffffff;
}
[data-theme="light"] .cgs-rs-icon-btn {
  color: #3f3f46;
}
[data-theme="light"] .cgs-rs-icon-btn:hover {
  background: rgba(24, 24, 27, 0.08);
  color: #18181b;
}
.cgs-rs-tabs {
  flex-shrink: 0;
  position: relative;
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 2px;
  padding: 5px 6px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.10);
  background: rgba(255, 255, 255, 0.03);
}
[data-theme="light"] .cgs-rs-tabs {
  border-bottom-color: rgba(24, 24, 27, 0.10);
  background: rgba(24, 24, 27, 0.035);
}
.cgs-rs-tab {
  position: relative;
  appearance: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 5px 2px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: #c4c4cc;
  font-size: 10px;
  font-weight: 500;
  line-height: 1.1;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.cgs-rs-tab:hover {
  background: rgba(255, 255, 255, 0.07);
  color: #ffffff;
}
.cgs-rs-tab.active {
  background: rgba(217, 164, 65, 0.20);
  border-color: rgba(217, 164, 65, 0.52);
  color: #f6d88b;
  font-weight: 600;
}
[data-theme="light"] .cgs-rs-tab {
  color: #3f3f46;
}
[data-theme="light"] .cgs-rs-tab:hover {
  background: rgba(24, 24, 27, 0.06);
  color: #18181b;
}
[data-theme="light"] .cgs-rs-tab.active {
  background: #f5e7c6;
  border-color: #8a5c0c;
  color: #5c3a04;
}
.cgs-rs-viewport {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  max-height: 460px;
  scrollbar-width: thin;
}
.cgs-rs-track {
  display: flex;
  align-items: flex-start;
  width: 600%;
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}
.cgs-rs-pane {
  width: calc(100% / 6);
  flex-shrink: 0;
  box-sizing: border-box;
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.cgs-rs-pane[aria-hidden="true"] {
  max-height: 0;
  overflow: hidden;
  padding-top: 0;
  padding-bottom: 0;
}
.cgs-rs-pane[hidden] {
  display: none;
}
.cgs-rs-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 9px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.08);
}
[data-theme="light"] .cgs-rs-section {
  background: rgba(24, 24, 27, 0.03);
  border-color: rgba(24, 24, 27, 0.10);
}
.cgs-rs-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.055em;
  color: #c7c7d1;
}
[data-theme="light"] .cgs-rs-sec-head {
  color: #3f3f46;
}
.cgs-rs-row {
  display: grid;
  grid-template-columns: 94px 1fr 44px;
  align-items: center;
  gap: 7px;
  min-height: 24px;
}
.cgs-rs-label {
  font-size: 11.5px;
  font-weight: 500;
  color: #e4e4e7;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
[data-theme="light"] .cgs-rs-label {
  color: #27272a;
}
.cgs-rs-range {
  width: 100%;
  margin: 0;
  accent-color: var(--gold);
  cursor: pointer;
  height: 24px;
}
.cgs-rs-val {
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  color: var(--text-secondary);
}
.cgs-rs-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 26px;
}
.cgs-rs-switch {
  appearance: none;
  position: relative;
  width: 36px;
  height: 24px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(255, 255, 255, 0.12);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.cgs-rs-switch::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #f4f4f5;
  transition: transform 140ms ease;
}
.cgs-rs-switch[aria-checked="true"] {
  background: #b88420;
  border-color: #e5bc66;
}
.cgs-rs-switch[aria-checked="true"]::after {
  transform: translateX(12px);
  background: #ffffff;
}
[data-theme="light"] .cgs-rs-switch {
  border-color: rgba(24, 24, 27, 0.28);
  background: rgba(24, 24, 27, 0.14);
}
[data-theme="light"] .cgs-rs-switch[aria-checked="true"] {
  background: #8a5c0c;
  border-color: #6b4608;
}
.cgs-rs-seg {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 3px;
  padding: 2px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.32);
  border: 1px solid rgba(255, 255, 255, 0.10);
}
[data-theme="light"] .cgs-rs-seg {
  background: rgba(24, 24, 27, 0.06);
  border-color: rgba(24, 24, 27, 0.12);
}
/* Controls the shared view3d_rules turn off: dimmed, no hover, reason in the tooltip */
.cgs-rs-panel button:disabled,
.cgs-rs-panel input:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.cgs-rs-panel button:disabled:hover {
  background: transparent;
}
.cgs-rs-seg-btn {
  appearance: none;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: #d4d4d8;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.cgs-rs-seg-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #ffffff;
}
.cgs-rs-seg-btn.active {
  background: rgba(217, 164, 65, 0.24);
  border-color: rgba(217, 164, 65, 0.54);
  color: #f8de97;
  font-weight: 600;
}
[data-theme="light"] .cgs-rs-seg-btn {
  color: #3f3f46;
}
[data-theme="light"] .cgs-rs-seg-btn:hover {
  background: rgba(24, 24, 27, 0.06);
  color: #18181b;
}
[data-theme="light"] .cgs-rs-seg-btn.active {
  background: #f5e7c6;
  border-color: #8a5c0c;
  color: #5c3a04;
}
.cgs-rs-cmap-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 5px;
}
.cgs-rs-cmap-btn {
  appearance: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px 7px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.03);
  color: #e4e4e7;
  font-size: 11px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.cgs-rs-cmap-btn:hover {
  border-color: rgba(255, 255, 255, 0.30);
}
.cgs-rs-cmap-btn.active {
  border-color: #d9a441;
  background: rgba(217, 164, 65, 0.18);
  color: #f8de97;
}
[data-theme="light"] .cgs-rs-cmap-btn {
  border-color: rgba(24, 24, 27, 0.15);
  background: #ffffff;
  color: #27272a;
}
[data-theme="light"] .cgs-rs-cmap-btn.active {
  border-color: #8a5c0c;
  background: #f5e7c6;
  color: #5c3a04;
}
.cgs-rs-cmap-swatch {
  display: block;
  width: 100%;
  height: 8px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.16);
}
[data-theme="light"] .cgs-rs-cmap-swatch {
  border-color: rgba(24, 24, 27, 0.18);
}
.cgs-rs-chip-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 5px;
}
.cgs-rs-chip-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.13);
  background: rgba(255, 255, 255, 0.04);
  color: #e4e4e7;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}
.cgs-rs-chip-btn:hover {
  background: rgba(255, 255, 255, 0.10);
  color: #ffffff;
}
.cgs-rs-chip-btn.active {
  background: rgba(217, 164, 65, 0.22);
  border-color: rgba(217, 164, 65, 0.56);
  color: #f8de97;
}
[data-theme="light"] .cgs-rs-chip-btn {
  border-color: rgba(24, 24, 27, 0.16);
  background: #ffffff;
  color: #27272a;
}
[data-theme="light"] .cgs-rs-chip-btn:hover {
  background: rgba(24, 24, 27, 0.06);
  color: #18181b;
}
[data-theme="light"] .cgs-rs-chip-btn.active {
  background: #f5e7c6;
  border-color: #8a5c0c;
  color: #5c3a04;
}
.cgs-rs-preset-card {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: #f4f4f5;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.cgs-rs-preset-card:hover {
  background: rgba(255, 255, 255, 0.09);
  border-color: rgba(217, 164, 65, 0.48);
}
.cgs-rs-preset-card.active {
  background: rgba(217, 164, 65, 0.20);
  border-color: rgba(217, 164, 65, 0.60);
  color: #f8de97;
}
[data-theme="light"] .cgs-rs-preset-card {
  border-color: rgba(24, 24, 27, 0.15);
  background: #ffffff;
  color: #18181b;
}
[data-theme="light"] .cgs-rs-preset-card:hover {
  background: rgba(24, 24, 27, 0.05);
  border-color: #8a5c0c;
}
[data-theme="light"] .cgs-rs-preset-card.active {
  background: #f5e7c6;
  border-color: #8a5c0c;
  color: #5c3a04;
}
.cgs-rs-preset-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.10);
  color: #e4e4e7;
}
[data-theme="light"] .cgs-rs-preset-tag {
  background: rgba(24, 24, 27, 0.08);
  color: #27272a;
}
.cgs-rs-star-form {
  display: flex;
  gap: 5px;
}
.cgs-rs-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(0, 0, 0, 0.34);
  color: #f4f4f5;
  font-size: 11.5px;
}
.cgs-rs-input::placeholder {
  color: #a1a1aa;
}
[data-theme="light"] .cgs-rs-input {
  border-color: rgba(24, 24, 27, 0.22);
  background: #ffffff;
  color: #18181b;
}
[data-theme="light"] .cgs-rs-input::placeholder {
  color: #52525b;
}
.cgs-rs-star-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.cgs-rs-star-item {
  display: flex;
  align-items: center;
  gap: 5px;
}
.cgs-rs-campath-name {
  flex: 1;
  min-width: 0;
}
.cgs-rs-input.cgs-rs-campath-dur {
  flex: 0 0 64px;
  width: 64px;
}
.cgs-rs-movie-btn {
  height: 28px;
  margin-left: auto;
}
.cgs-rs-star-restore {
  flex: 1;
  min-width: 0;
  justify-content: flex-start;
}
.cgs-rs-star-empty {
  font-size: 11px;
  color: #b4b4be;
  padding: 4px 2px;
}
[data-theme="light"] .cgs-rs-star-empty {
  color: #52525b;
}
[data-rs-export-status] {
  overflow-wrap: anywhere;
}
[data-rs-export-status]:empty {
  display: none;
}
[data-rs-export-status].is-ok {
  color: var(--emerald, #34d399);
}
[data-rs-export-status].is-error {
  color: #f87171;
}
[data-theme="light"] [data-rs-export-status].is-ok {
  color: #14532d;
}
[data-theme="light"] [data-rs-export-status].is-error {
  color: #b91c1c;
}
.cgs-rs-export-skeleton[hidden] {
  display: none !important;
}
.cgs-rs-export-skeleton-label {
  font-size: 10.5px;
  color: #b4b4be;
}
[data-theme="light"] .cgs-rs-export-skeleton-label {
  color: #52525b;
}
.cgs-rs-btn-sm {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 24px;
  min-height: 24px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #e4e4e7;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}
.cgs-rs-btn-sm:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}
[data-theme="light"] .cgs-rs-btn-sm {
  border-color: rgba(24, 24, 27, 0.20);
  background: #ffffff;
  color: #27272a;
}
[data-theme="light"] .cgs-rs-btn-sm:hover {
  background: rgba(24, 24, 27, 0.08);
  color: #18181b;
}
.cgs-rs-toggle:focus-visible,
.cgs-rs-tab:focus-visible,
.cgs-rs-icon-btn:focus-visible,
.cgs-rs-switch:focus-visible,
.cgs-rs-seg-btn:focus-visible,
.cgs-rs-cmap-btn:focus-visible,
.cgs-rs-chip-btn:focus-visible,
.cgs-rs-preset-card:focus-visible,
.cgs-rs-btn-sm:focus-visible,
.cgs-rs-input:focus-visible,
.cgs-rs-range:focus-visible {
  outline: 2px solid #e5bc66;
  outline-offset: 2px;
}
[data-theme="light"] .cgs-rs-toggle:focus-visible,
[data-theme="light"] .cgs-rs-tab:focus-visible,
[data-theme="light"] .cgs-rs-icon-btn:focus-visible,
[data-theme="light"] .cgs-rs-switch:focus-visible,
[data-theme="light"] .cgs-rs-seg-btn:focus-visible,
[data-theme="light"] .cgs-rs-cmap-btn:focus-visible,
[data-theme="light"] .cgs-rs-chip-btn:focus-visible,
[data-theme="light"] .cgs-rs-preset-card:focus-visible,
[data-theme="light"] .cgs-rs-btn-sm:focus-visible,
[data-theme="light"] .cgs-rs-input:focus-visible,
[data-theme="light"] .cgs-rs-range:focus-visible {
  outline-color: #8a5c0c;
}
@container cgs-rs-panel (max-width: 260px) {
  .cgs-rs-head {
    gap: 6px;
    padding: 8px 9px 6px;
  }
  .cgs-rs-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cgs-rs-tabs {
    grid-template-columns: repeat(3, 1fr);
  }
  .cgs-rs-pane {
    padding: 8px 8px 10px;
    gap: 7px;
  }
  .cgs-rs-section {
    padding: 6px 7px;
    gap: 6px;
  }
  .cgs-rs-row {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 3px;
    column-gap: 6px;
  }
  .cgs-rs-row .cgs-rs-label {
    grid-column: 1;
    min-width: 0;
  }
  .cgs-rs-row .cgs-rs-val {
    grid-column: 2;
    grid-row: 1;
    min-width: 0;
  }
  .cgs-rs-row .cgs-rs-range {
    grid-column: 1 / -1;
    grid-row: 2;
    min-width: 0;
  }
  .cgs-rs-seg {
    grid-auto-flow: row;
    grid-template-columns: repeat(auto-fit, minmax(56px, 1fr));
  }
  .cgs-rs-cmap-grid,
  .cgs-rs-chip-grid {
    grid-template-columns: 1fr;
  }
  .cgs-rs-preset-card {
    flex-wrap: wrap;
    padding: 6px 8px;
  }
  .cgs-rs-star-form {
    flex-wrap: wrap;
  }
}
/* Transfer-Function Histogram Range Control (Wave 88B) */
.cgs-rs-tf-hist {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 4px;
}
.cgs-rs-tf-plot {
  position: relative;
  height: 74px;
  border-radius: 8px;
  overflow: hidden;
  background: rgba(10, 12, 18, 0.56);
  border: 1px solid var(--cgs-glass-border, rgba(255, 255, 255, 0.1));
  touch-action: none;
  cursor: ew-resize;
}
:root[data-theme="light"] .cgs-rs-tf-plot {
  background: rgba(24, 24, 27, 0.05);
  border-color: rgba(24, 24, 27, 0.14);
}
.cgs-rs-tf-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.cgs-rs-tf-band {
  position: absolute;
  top: 0;
  bottom: 0;
  pointer-events: none;
  border-left: 1.5px solid var(--cgs-accent, #7db2f0);
  border-right: 1.5px solid var(--cgs-accent, #7db2f0);
  background: rgba(125, 178, 240, 0.08);
}
.cgs-rs-tf-handle {
  position: absolute;
  top: 50%;
  width: 24px;
  height: 28px;
  padding: 0;
  margin: 0;
  transform: translate(-50%, -50%);
  border-radius: 6px;
  border: none;
  background: transparent;
  box-shadow: none;
  cursor: grab;
  touch-action: none;
  z-index: 2;
}
.cgs-rs-tf-handle::before {
  content: '';
  position: absolute;
  left: 5px;
  top: 0;
  width: 14px;
  height: 28px;
  box-sizing: border-box;
  border-radius: 6px;
  border: 1.5px solid var(--cgs-accent, #7db2f0);
  background: rgba(18, 22, 30, 0.92);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.45);
}
.cgs-rs-tf-handle:active,
.cgs-rs-tf-handle.is-dragging {
  cursor: grabbing;
}
.cgs-rs-tf-handle:active::before,
.cgs-rs-tf-handle.is-dragging::before {
  background: var(--cgs-accent, #7db2f0);
}
.cgs-rs-tf-handle:focus-visible {
  outline: 2px solid var(--cgs-accent, #7db2f0);
  outline-offset: 2px;
}
:root[data-theme="light"] .cgs-rs-tf-handle::before {
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.2);
}
.cgs-rs-tf-axis {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--cgs-ink-muted, #9aa4b6);
}
.cgs-rs-tf-axis-label {
  text-transform: uppercase;
  letter-spacing: 0.06em;
  opacity: 0.85;
}
/* Astro-3DGS Render Engine Mode Selector (Wave 94B) */
.cgs-rs-engine-scope {
  font-size: 9.5px;
  font-weight: 600;
  text-transform: none;
  letter-spacing: 0.02em;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #d4d4d8;
}
[data-theme="light"] .cgs-rs-engine-scope {
  background: rgba(24, 24, 27, 0.07);
  border-color: rgba(24, 24, 27, 0.16);
  color: #3f3f46;
}
.cgs-rs-engine-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cgs-rs-engine-btn {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 28px;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: #e4e4e7;
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.25;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.cgs-rs-engine-btn:hover {
  background: rgba(255, 255, 255, 0.09);
  color: #ffffff;
}
.cgs-rs-engine-btn.active {
  background: rgba(217, 164, 65, 0.22);
  border-color: rgba(217, 164, 65, 0.56);
  color: #f8de97;
  font-weight: 600;
}
[data-theme="light"] .cgs-rs-engine-btn {
  border-color: rgba(24, 24, 27, 0.16);
  background: #ffffff;
  color: #27272a;
}
[data-theme="light"] .cgs-rs-engine-btn:hover {
  background: rgba(24, 24, 27, 0.06);
  color: #18181b;
}
[data-theme="light"] .cgs-rs-engine-btn.active {
  background: #f5e7c6;
  border-color: #8a5c0c;
  color: #5c3a04;
}
.cgs-rs-engine-btn:focus-visible {
  outline: 2px solid #e5bc66;
  outline-offset: 2px;
}
[data-theme="light"] .cgs-rs-engine-btn:focus-visible {
  outline-color: #8a5c0c;
}
.cgs-rs-engine-badge {
  flex-shrink: 0;
  font-size: 9.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.10);
  color: #e4e4e7;
}
.cgs-rs-engine-btn.active .cgs-rs-engine-badge {
  background: rgba(217, 164, 65, 0.24);
  color: #f8de97;
}
[data-theme="light"] .cgs-rs-engine-badge {
  background: rgba(24, 24, 27, 0.08);
  color: #27272a;
}
[data-theme="light"] .cgs-rs-engine-btn.active .cgs-rs-engine-badge {
  background: rgba(138, 92, 12, 0.14);
  color: #5c3a04;
}
.cgs-rs-rt-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
[data-theme="light"] .cgs-rs-rt-wrap {
  border-top-color: rgba(24, 24, 27, 0.10);
}
.cgs-rs-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #c7c7d1;
}
[data-theme="light"] .cgs-rs-subhead {
  color: #3f3f46;
}
.cgs-rs-rt-seg {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  padding: 2px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.32);
  border: 1px solid rgba(255, 255, 255, 0.10);
}
[data-theme="light"] .cgs-rs-rt-seg {
  background: rgba(24, 24, 27, 0.06);
  border-color: rgba(24, 24, 27, 0.12);
}
.cgs-rs-rt-seg .cgs-rs-seg-btn {
  height: auto;
  min-height: 26px;
  padding: 4px 6px;
  white-space: normal;
  line-height: 1.2;
}
/* Drishti 2D Value-vs-Gradient Transfer Function Presets (Wave 93A) */
.cgs-rs-tf2d-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.cgs-rs-tf2d-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  color: #b4b4be;
  padding: 2px 2px 0;
}
[data-theme="light"] .cgs-rs-tf2d-meta {
  color: #52525b;
}
@media (prefers-reduced-motion: reduce) {
  .cgs-rs-toggle,
  .cgs-rs-panel,
  .cgs-rs-track,
  .cgs-rs-tab,
  .cgs-rs-switch,
  .cgs-rs-switch::after,
  .cgs-rs-seg-btn,
  .cgs-rs-engine-btn,
  .cgs-rs-cmap-btn,
  .cgs-rs-chip-btn,
  .cgs-rs-preset-card,
  .cgs-rs-panel .cgs-loading-hairline::after,
  .cgs-rs-panel .cgs-computing-pill::before,
  .cgs-rs-panel .cgs-computing-dot,
  .cgs-rs-panel .cgs-skeleton-line::after {
    animation: none !important;
    transition: none !important;
  }
}
`;
  document.head.appendChild(style);
}

/** Studio controls for each view3d_rules key (portals/shared/js/view3d_rules.js). */
export const STUDIO_RULE_TARGETS: Record<string, readonly string[]> = {
  fov: ['[data-rs-control="cam-fov"]'],
  colorblindSafe: ['[data-rs-cmap]'],
  starDependents: [
    '[data-rs-control="stars-size"]',
    '[data-rs-control="stars-crisp"]',
    '[data-rs-control="stars-bright"]',
    '[data-rs-control="stars-blend"]',
    '[data-rs-toggle-ctrl="dust-visible"]',
  ],
  dustDependents: ['[data-rs-control="dust-strength"]', '[data-rs-seg="dust-law"] [data-rs-seg-val]'],
  volumeOnly: ['[data-rs-control="vol-opacity"]', '[data-rs-control="vol-floor"]', '[data-rs-control="vol-ceil"]'],
  turntable: ['[data-rs-toggle-ctrl="cam-turntable"]'],
  splatEngines: [
    '[data-rs-seg="render-engine-mode"] [data-rs-seg-val="astro-3dgs"]',
    '[data-rs-seg="render-engine-mode"] [data-rs-seg-val="hybrid-volume-3dgs"]',
  ],
  radiativeTransfer: ['[data-rs-seg="splat-rt-mode"] [data-rs-seg-val]'],
  halo: [
    '[data-rs-toggle-ctrl="ov-virial"]',
    '[data-rs-toggle-ctrl="ov-rings"]',
    '[data-rs-cam-bookmark="face-on"]',
    '[data-rs-cam-bookmark="edge-on"]',
    '[data-rs-cam-bookmark="zoom-core"]',
    '[data-rs-cam-bookmark="virial-r200c"]',
    '[data-rs-cam-bookmark="wide-halo"]',
  ],
};

export class RenderStudioPanel {
  readonly el: HTMLElement;
  private readonly host: RenderStudioHost;
  private readonly storage: Storage | null;
  private state: RenderStudioState;
  private activeTab: RenderStudioTabId = 'volume';
  private activePresetId: string | null = null;
  private activeTf2dConfig: TransferFunction2DConfig | null = null;
  private activeTf2dLut: TransferFunction2DLut | null = null;
  private open = false;
  private starredPresets: StarredPresetRecord[] = [];

  private toggleBtn!: HTMLButtonElement;
  private panelEl!: HTMLElement;
  private loadingHairlineEl!: HTMLElement;
  private computingPillEl!: HTMLElement;
  private computingTextEl!: HTMLElement;
  private exportSectionEl: HTMLElement | null = null;
  private exportSkeletonEl: HTMLElement | null = null;
  private exportSkeletonLabelEl: HTMLElement | null = null;
  private activeExportTasks = new Map<string, string>();
  private trackEl!: HTMLElement;
  private tabButtons = new Map<RenderStudioTabId, HTMLButtonElement>();
  private panes = new Map<RenderStudioTabId, HTMLElement>();
  private starListEl!: HTMLElement;
  private starNameInput!: HTMLInputElement;
  private cameraKeys: CameraKeyframe[] = [];
  private keyListEl!: HTMLElement;
  private keyStatusEl!: HTMLElement;
  private movieBusy = false;
  private movieCancel = false;
  private movieAbort: AbortController | null = null;
  private disposed = false;
  private tfHistCanvas: HTMLCanvasElement | null = null;
  private tfHistBandEl: HTMLElement | null = null;
  private tfMinHandleEl: HTMLButtonElement | null = null;
  private tfMaxHandleEl: HTMLButtonElement | null = null;
  private tfMinReadoutEl: HTMLElement | null = null;
  private tfMaxReadoutEl: HTMLElement | null = null;
  private tf2dMetaEl: HTMLElement | null = null;
  private tf2dClearBtn: HTMLButtonElement | null = null;
  private tfHistogramBins: number[] = RenderStudioPanel.buildDefaultHistogramBins();

  private static readonly TF_DOMAIN_MIN = -6.0;
  private static readonly TF_DOMAIN_MAX = 3.0;
  private static readonly TF_FLOOR_MAX = 0.0;
  private static readonly TF_CEIL_MIN = -3.0;
  private static readonly TF_MIN_GAP = 0.2;

  private static buildDefaultHistogramBins(count = 64): number[] {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const hotHalo = 0.72 * Math.exp(-0.5 * ((t - 0.26) / 0.14) ** 2);
      const warmCgm = 0.95 * Math.exp(-0.5 * ((t - 0.48) / 0.12) ** 2);
      const coldDisk = 0.56 * Math.exp(-0.5 * ((t - 0.74) / 0.1) ** 2);
      out.push(Math.max(0.04, Math.min(1, hotHalo + warmCgm + coldDisk)));
    }
    return out;
  }

  setHistogramBins(bins: ArrayLike<number>): void {
    if (!bins || typeof bins.length !== 'number' || !Number.isFinite(bins.length) || bins.length <= 0) {
      return;
    }
    const arr: number[] = [];
    let maxVal = 0;
    for (let i = 0; i < bins.length; i++) {
      const v = Number(bins[i]);
      const safe = Number.isFinite(v) && v > 0 ? v : 0;
      arr.push(safe);
      if (safe > maxVal) maxVal = safe;
    }
    if (arr.length > 0 && maxVal > 0) {
      this.tfHistogramBins = arr.map((v) => Math.log1p(v) / Math.log1p(maxVal));
      this.drawTfHistogramCanvas();
    }
  }

  constructor(host: RenderStudioHost, opts?: { storage?: Storage | null; initialOpen?: boolean }) {
    ensureRenderStudioStyles();
    this.host = host;
    this.storage = opts?.storage !== undefined ? opts.storage : typeof localStorage !== 'undefined' ? localStorage : null;
    this.state = createDefaultRenderStudioState();
    this.starredPresets = loadStarredPresets(this.storage);
    this.open = Boolean(opts?.initialOpen);

    this.el = document.createElement('div');
    this.el.className = 'cgs-rs-root';
    this.el.setAttribute('data-render-studio', '');

    this.buildDom();
    this.setOpen(this.open);
    this.setActiveTab('volume');
    this.syncControlsFromState();
    this.renderStarredList();
  }

  getState(): RenderStudioState {
    return cloneRenderStudioState(this.state);
  }

  getActiveTab(): RenderStudioTabId {
    return this.activeTab;
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(next: boolean): void {
    this.open = Boolean(next);
    this.panelEl.hidden = !this.open;
    this.toggleBtn.setAttribute('aria-expanded', String(this.open));
    this.el.dataset.open = String(this.open);
    this.host.onRenderStudioOpenChange?.(this.open);
  }

  clearActiveCameraBookmark(): void {
    if (this.state.camera.bookmark === null) return;
    this.state.camera.bookmark = null;
    this.syncCameraBookmarksDom();
  }

  toggleOpen(): void {
    this.setOpen(!this.open);
  }

  setHidden(hidden: boolean): void {
    this.el.hidden = hidden;
  }

  setActiveTab(tab: RenderStudioTabId): void {
    const idx = TAB_DEFS.findIndex((t) => t.id === tab);
    if (idx < 0) return;
    this.activeTab = tab;
    this.el.dataset.activeTab = tab;
    for (const [id, btn] of this.tabButtons) {
      const selected = id === tab;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
    }
    for (const [id, pane] of this.panes) {
      const inactive = id !== tab;
      pane.setAttribute('aria-hidden', String(inactive));
      (pane as HTMLElement & { inert?: boolean }).inert = inactive;
    }
    this.trackEl.style.transform = `translate3d(-${(idx * 100) / TAB_DEFS.length}%, 0, 0)`;
  }

  /** Synchronize externally toggled store/viewport state without re-emitting commands. */
  /**
   * Mirror the drawer state the Studio shares (projection, FOV, orbit, stars, dust, colours, opacity) so later
   * full-state emits re-send what the drawer already shows, then gate controls by the shared rule table.
   */
  applyView3dRules(msg: View3dRulesMessage): void {
    if (!msg || typeof msg !== 'object') return;
    const view = msg.view && typeof msg.view === 'object' ? msg.view : {};
    const { camera, stars, volume } = this.state;
    if (view.projection === 'persp' || view.projection === 'ortho') camera.projection = view.projection;
    if (Number.isFinite(view.fov) && (view.fov as number) > 0) {
      camera.fov = clamp(view.fov as number, 15, 90);
    }
    if (Number.isFinite(view.orbitSpeed)) {
      camera.orbitSpeed = clamp(view.orbitSpeed as number, 0, 45);
    }
    if (typeof view.orbitOn === 'boolean') camera.autoOrbit = view.orbitOn;
    if (typeof view.starsOn === 'boolean') stars.starsVisible = view.starsOn;
    if (typeof view.dustOn === 'boolean') stars.dustVisible = view.dustOn;
    if (view.dustLaw && ['skirt', 'temet', 'calzetti', 'cardelli', 'pei'].includes(view.dustLaw)) {
      stars.dustLaw = view.dustLaw as StudioDustLaw;
    }
    // The drawer's map may not be a Studio swatch (tng_dusk): keep its name so a volume emit re-sends the same map.
    if (view.cmap) volume.colormap = view.cmap as StudioColormapId;
    if (Number.isFinite(view.opacity) && (view.opacity as number) > 0) {
      volume.opacity = clamp(view.opacity as number, 0.05, 1.0);
    }
    this.syncControlsFromState();
    if (msg.rules && typeof msg.rules === 'object') {
      applyRuleTargets(this.panelEl, STUDIO_RULE_TARGETS, msg.rules);
    }
  }

  syncExternalState(patch: {
    autoOrbit?: boolean;
    showVirialSphere?: boolean;
    showSightlines?: boolean;
    engineMode?: AstroRenderEngineMode;
    radiativeTransfer?: SplatRadiativeTransferMode;
  }): void {
    if (!patch || typeof patch !== 'object') return;
    let changed = false;
    if (typeof patch.autoOrbit === 'boolean' && this.state.camera.autoOrbit !== patch.autoOrbit) {
      this.state.camera.autoOrbit = patch.autoOrbit;
      changed = true;
    }
    if (typeof patch.showVirialSphere === 'boolean' && this.state.overlays.showVirialSphere !== patch.showVirialSphere) {
      this.state.overlays.showVirialSphere = patch.showVirialSphere;
      changed = true;
    }
    if (typeof patch.showSightlines === 'boolean' && this.state.overlays.showSightlines !== patch.showSightlines) {
      this.state.overlays.showSightlines = patch.showSightlines;
      changed = true;
    }
    if (
      (patch.engineMode === 'volume-raymarch' ||
        patch.engineMode === 'astro-3dgs' ||
        patch.engineMode === 'hybrid-volume-3dgs') &&
      this.state.renderEngine.engineMode !== patch.engineMode
    ) {
      this.state.renderEngine.engineMode = patch.engineMode;
      changed = true;
    }
    if (
      (patch.radiativeTransfer === 'optically-thin' || patch.radiativeTransfer === 'beer-lambert') &&
      this.state.renderEngine.radiativeTransfer !== patch.radiativeTransfer
    ) {
      this.state.renderEngine.radiativeTransfer = patch.radiativeTransfer;
      changed = true;
    }
    if (changed) {
      this.syncControlsFromState();
    }
  }

  getSplatRenderMode(): SplatRenderModeConfig {
    return { ...this.state.renderEngine };
  }

  setSplatRenderMode(patch: Partial<SplatRenderModeConfig>): void {
    if (!patch || typeof patch !== 'object') return;
    let changed = false;
    if (
      patch.engineMode === 'volume-raymarch' ||
      patch.engineMode === 'astro-3dgs' ||
      patch.engineMode === 'hybrid-volume-3dgs'
    ) {
      if (this.state.renderEngine.engineMode !== patch.engineMode) {
        this.state.renderEngine.engineMode = patch.engineMode;
        changed = true;
      }
    }
    if (patch.radiativeTransfer === 'optically-thin' || patch.radiativeTransfer === 'beer-lambert') {
      if (this.state.renderEngine.radiativeTransfer !== patch.radiativeTransfer) {
        this.state.renderEngine.radiativeTransfer = patch.radiativeTransfer;
        changed = true;
      }
    }
    if (!changed) return;
    // Strictly preserve Wave 85B invariants: never mutate overlays, user settings, or active auto-orbit.
    this.syncRenderEngineDom();
    this.emitSplatRenderMode();
  }

  applyState(next: RenderStudioState): void {
    const wasOrbiting = this.state.camera.autoOrbit;
    const sanitized = sanitizeLoadedState(next);
    if (wasOrbiting) {
      sanitized.camera.autoOrbit = true;
    }
    this.state = sanitized;
    this.refreshActiveTf2dCache();
    this.syncControlsFromState();
    this.emitAll(Boolean(this.state.camera.bookmark));
    this.emitSplatRenderMode();
    this.emitTransferFunction2D();
  }

  applyTransferFunction2DPreset(presetId: TransferFunction2DPresetId | null): TransferFunction2DLut | null {
    if (presetId === null) {
      this.state.volume.transferFunction2dPreset = null;
      this.activeTf2dConfig = null;
      this.activeTf2dLut = null;
      this.syncTf2dDom();
      this.emitRenderStudio();
      this.emitTransferFunction2D();
      return null;
    }
    if (!isTransferFunction2DPresetId(presetId)) {
      return null;
    }
    // Non-mutating Drishti 2D TF application: never touches overlays, clip planes, or active auto-orbit.
    const applied = applyTransferFunction2DPresetToState(
      this.state as unknown as Record<string, unknown>,
      presetId,
    );
    this.state.volume.transferFunction2dPreset = presetId;
    this.activeTf2dConfig = applied.config;
    this.activeTf2dLut = applied.lut;
    this.syncTf2dDom();
    this.emitRenderStudio();
    this.emitTransferFunction2D();
    return applied.lut;
  }

  getActiveTransferFunction2D(): RenderStudioTransferFunction2DPayload {
    const presetId = this.state.volume.transferFunction2dPreset;
    const enabled = Boolean(presetId && this.activeTf2dConfig && this.activeTf2dLut);
    return {
      enabled,
      presetId: enabled ? presetId : null,
      config: enabled ? this.activeTf2dConfig : null,
      lut: enabled ? this.activeTf2dLut : null,
    };
  }

  private refreshActiveTf2dCache(): void {
    const presetId = this.state.volume.transferFunction2dPreset;
    if (presetId && isTransferFunction2DPresetId(presetId)) {
      const applied = applyTransferFunction2DPresetToState(
        this.state as unknown as Record<string, unknown>,
        presetId,
      );
      this.activeTf2dConfig = applied.config;
      this.activeTf2dLut = applied.lut;
    } else {
      this.activeTf2dConfig = null;
      this.activeTf2dLut = null;
    }
  }

  applyProPreset(presetId: string): boolean {
    const preset = PRO_LOOK_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    // Start from current user state so presets only apply their visual style properties
    // and never clobber user-modified overlays, clip planes, or active orbit settings.
    const next = cloneRenderStudioState(this.state);
    if (preset.patch.volume) Object.assign(next.volume, preset.patch.volume);
    if (preset.patch.stars) Object.assign(next.stars, preset.patch.stars);
    if (preset.patch.camera) {
      const { fov, projection, bookmark } = preset.patch.camera;
      if (fov !== undefined) next.camera.fov = fov;
      if (projection !== undefined) next.camera.projection = projection;
      if (bookmark !== undefined) next.camera.bookmark = bookmark;
    }
    if (preset.patch.postfx) Object.assign(next.postfx, preset.patch.postfx);
    this.state = sanitizeLoadedState(next);
    this.activePresetId = preset.id;
    this.syncControlsFromState();
    this.emitAll(Boolean(this.state.camera.bookmark));
    return true;
  }

  starCurrentPreset(customName?: string): StarredPresetRecord | null {
    const trimmed = (customName ?? this.starNameInput?.value ?? '').trim();
    const name = (trimmed || `Look ${this.starredPresets.length + 1}`).slice(0, 48);
    const rec: StarredPresetRecord = {
      id: `star-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      createdAt: Date.now(),
      state: cloneRenderStudioState(this.state),
    };
    this.starredPresets = [rec, ...this.starredPresets].slice(0, MAX_STARRED_PRESETS);
    saveStarredPresets(this.starredPresets, this.storage);
    if (this.starNameInput) this.starNameInput.value = '';
    this.renderStarredList();
    return rec;
  }

  restoreStarredPreset(id: string): boolean {
    const found = this.starredPresets.find((r) => r.id === id);
    if (!found) return false;
    this.activePresetId = null;
    this.applyState(found.state);
    return true;
  }

  deleteStarredPreset(id: string): boolean {
    const before = this.starredPresets.length;
    this.starredPresets = this.starredPresets.filter((r) => r.id !== id);
    if (this.starredPresets.length === before) return false;
    saveStarredPresets(this.starredPresets, this.storage);
    this.renderStarredList();
    return true;
  }

  getStarredPresets(): StarredPresetRecord[] {
    return this.starredPresets.map((r) => ({ ...r, state: cloneRenderStudioState(r.state) }));
  }

  resetAll(): void {
    const wasOrbiting = this.state.camera.autoOrbit;
    this.activePresetId = null;
    this.state = createDefaultRenderStudioState();
    this.state.camera.autoOrbit = wasOrbiting;
    this.activeTf2dConfig = null;
    this.activeTf2dLut = null;
    this.syncControlsFromState();
    this.emitAll();
    this.emitSplatRenderMode();
    this.emitTransferFunction2D();
    this.host.applyStudioCamera({ ...this.state.camera, reset: true, explicitOrbit: false });
  }

  dispose(): void {
    this.disposed = true;
    this.movieCancel = true;
    this.movieAbort?.abort();
    this.movieAbort = null;
    this.activeExportTasks.clear();
    this.setExportActivity('__reset__', null);
    this.setExportSkeletonVisible(false);
    this.el.remove();
  }

  private setExportActivity(key: string, label: string | null): void {
    const active = (this.activeExportTasks ??= new Map<string, string>());
    if (label && label.trim().length > 0) {
      active.set(key, label);
    } else {
      active.delete(key);
    }
    const busy = active.size > 0;
    if (this.loadingHairlineEl) {
      this.loadingHairlineEl.hidden = !busy;
    }
    if (this.computingPillEl && this.computingTextEl) {
      this.computingPillEl.hidden = !busy;
      if (busy) {
        const latest = Array.from(active.values())[active.size - 1];
        this.computingTextEl.textContent = latest;
      }
    }
    if (this.panelEl) {
      if (busy) {
        if (this.panelEl.dataset) this.panelEl.dataset.cursor = 'progress';
      } else {
        if (this.panelEl.dataset) delete this.panelEl.dataset.cursor;
      }
    }
    if (this.exportSectionEl) {
      if (busy) {
        if (this.exportSectionEl.dataset) this.exportSectionEl.dataset.cursor = 'progress';
      } else {
        if (this.exportSectionEl.dataset) delete this.exportSectionEl.dataset.cursor;
      }
    }
  }

  private setExportSkeletonVisible(visible: boolean, label?: string): void {
    if (!this.exportSkeletonEl) return;
    this.exportSkeletonEl.hidden = !visible;
    this.exportSkeletonEl.setAttribute?.('aria-busy', visible ? 'true' : 'false');
    if (label && this.exportSkeletonLabelEl) {
      this.exportSkeletonLabelEl.textContent = label;
    }
  }

  private setExportStatus(status: HTMLElement, text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    status.textContent = text;
    status.classList.toggle('is-ok', tone === 'ok');
    status.classList.toggle('is-error', tone === 'error');
  }

  private emitRenderStudio(): void {
    this.host.applyRenderStudio(cloneRenderStudioState(this.state));
  }

  private emitSplatRenderMode(): void {
    this.host.applySplatRenderMode?.({ ...this.state.renderEngine });
  }

  private emitCamera(reset = false, applyBookmark = false, explicitOrbit = false): void {
    this.host.applyStudioCamera({
      ...this.state.camera,
      bookmark: applyBookmark ? this.state.camera.bookmark : null,
      explicitOrbit,
      ...(reset ? { reset: true } : {}),
    });
  }

  private emitPostFx(): void {
    this.host.applyStudioPostFx({ ...this.state.postfx });
  }

  private emitClip(): void {
    this.host.applyStudioClip({ ...this.state.clip });
  }

  private emitTransferFunction2D(): void {
    this.host.applyStudioTransferFunction2D?.(this.getActiveTransferFunction2D());
  }

  private emitAll(applyBookmark = false): void {
    this.emitRenderStudio();
    this.emitCamera(false, applyBookmark);
  }

  private buildDom(): void {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'cgs-rs-toggle';
    toggle.setAttribute('data-rs-toggle', '');
    toggle.setAttribute('data-cursor', 'pointer');
    toggle.setAttribute('data-tooltip', 'Open 3D Render Studio controls');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'cgs-render-studio-panel');
    toggle.innerHTML = `${renderShellGlassIcon('rail-render3d', 16)}<span>Render Studio</span>`;
    toggle.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggleOpen();
    });
    this.toggleBtn = toggle;

    const panel = document.createElement('section');
    panel.id = 'cgs-render-studio-panel';
    panel.className = 'cgs-rs-panel';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', '3D Render Studio');
    panel.setAttribute('data-rs-panel', '');
    this.panelEl = panel;

    const hairline = document.createElement('div');
    hairline.className = 'cgs-loading-hairline';
    hairline.setAttribute('data-rs-loading-hairline', '');
    hairline.hidden = true;
    hairline.setAttribute('aria-hidden', 'true');
    this.loadingHairlineEl = hairline;

    const head = document.createElement('div');
    head.className = 'cgs-rs-head';
    head.innerHTML = `<span class="cgs-rs-title">Render Studio</span>`;

    const computingPill = document.createElement('div');
    computingPill.className = 'cgs-computing-pill cgs-computing-pill--inline cgs-rs-computing-pill';
    computingPill.setAttribute('data-rs-computing-pill', '');
    computingPill.setAttribute('role', 'status');
    computingPill.setAttribute('aria-live', 'polite');
    computingPill.hidden = true;
    const computingDot = document.createElement('span');
    computingDot.className = 'cgs-computing-dot';
    computingDot.setAttribute('aria-hidden', 'true');
    const computingText = document.createElement('span');
    computingText.setAttribute('data-slot', 'rs-computing-text');
    computingText.textContent = 'Working…';
    computingPill.append(computingDot, computingText);
    this.computingPillEl = computingPill;
    this.computingTextEl = computingText;

    const headActions = document.createElement('div');
    headActions.className = 'cgs-rs-head-actions';

    const quickStar = document.createElement('button');
    quickStar.type = 'button';
    quickStar.className = 'cgs-rs-icon-btn';
    quickStar.setAttribute('data-rs-quick-star', '');
    quickStar.setAttribute('data-cursor', 'pointer');
    quickStar.setAttribute('aria-label', 'Star current 3D look');
    quickStar.setAttribute('data-tooltip', 'Save current 3D look to starred presets');
    quickStar.innerHTML = renderShellGlassIcon('star-pin', 15);
    quickStar.addEventListener('click', () => {
      this.starCurrentPreset();
      this.setActiveTab('presets');
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'cgs-rs-icon-btn';
    resetBtn.setAttribute('data-rs-reset-all', '');
    resetBtn.setAttribute('data-cursor', 'pointer');
    resetBtn.setAttribute('aria-label', 'Reset Render Studio defaults');
    resetBtn.setAttribute('data-tooltip', 'Reset all 3D Render Studio controls');
    resetBtn.innerHTML = renderControlGlassIcon('cam-reset', 15);
    resetBtn.addEventListener('click', () => this.resetAll());

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cgs-rs-icon-btn';
    closeBtn.setAttribute('data-rs-close', '');
    closeBtn.setAttribute('data-cursor', 'pointer');
    closeBtn.setAttribute('aria-label', 'Collapse Render Studio');
    closeBtn.setAttribute('data-tooltip', 'Collapse Render Studio panel');
    closeBtn.innerHTML =
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
    closeBtn.addEventListener('click', () => this.setOpen(false));

    headActions.append(computingPill, quickStar, resetBtn, closeBtn);
    head.appendChild(headActions);

    const tablist = document.createElement('div');
    tablist.className = 'cgs-rs-tabs';
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Render Studio sections');

    for (const def of TAB_DEFS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-rs-tab';
      btn.id = `cgs-rs-tab-${def.id}`;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', `cgs-rs-pane-${def.id}`);
      btn.setAttribute('aria-selected', 'false');
      btn.setAttribute('data-rs-tab', def.id);
      btn.setAttribute('data-cursor', 'pointer');
      btn.setAttribute('data-tooltip', def.tip);
      btn.innerHTML = `${renderControlGlassIcon(def.iconName, 20)}<span>${def.label}</span>`;
      btn.addEventListener('click', () => this.setActiveTab(def.id));
      btn.addEventListener('keydown', (ev) => {
        const curIdx = TAB_DEFS.findIndex((t) => t.id === def.id);
        if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          const next = TAB_DEFS[(curIdx + 1) % TAB_DEFS.length];
          this.setActiveTab(next.id);
          this.tabButtons.get(next.id)?.focus();
        } else if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          const prev = TAB_DEFS[(curIdx - 1 + TAB_DEFS.length) % TAB_DEFS.length];
          this.setActiveTab(prev.id);
          this.tabButtons.get(prev.id)?.focus();
        }
      });
      this.tabButtons.set(def.id, btn);
      tablist.appendChild(btn);
    }

    const viewport = document.createElement('div');
    viewport.className = 'cgs-rs-viewport';

    const track = document.createElement('div');
    track.className = 'cgs-rs-track';
    this.trackEl = track;

    track.append(
      this.buildVolumePane(),
      this.buildStarsPane(),
      this.buildCameraPane(),
      this.buildPostFxPane(),
      this.buildSlicePane(),
      this.buildPresetsPane(),
    );

    viewport.appendChild(track);
    panel.append(hairline, head, tablist, viewport);
    this.el.append(toggle, panel);
  }

  private createPane(id: RenderStudioTabId): HTMLElement {
    const pane = document.createElement('div');
    pane.className = 'cgs-rs-pane';
    pane.id = `cgs-rs-pane-${id}`;
    pane.setAttribute('role', 'tabpanel');
    pane.setAttribute('aria-labelledby', `cgs-rs-tab-${id}`);
    pane.setAttribute('data-rs-pane', id);
    this.panes.set(id, pane);
    return pane;
  }

  private createSliderRow(opts: {
    id: string;
    label: string;
    tip: string;
    min: number;
    max: number;
    step: number;
    format: (v: number) => string;
    onChange: (v: number) => void;
  }): HTMLElement {
    const row = document.createElement('div');
    row.className = 'cgs-rs-row';

    const lbl = document.createElement('label');
    lbl.className = 'cgs-rs-label';
    lbl.htmlFor = `rs-${opts.id}`;
    lbl.textContent = opts.label;

    const input = document.createElement('input');
    input.type = 'range';
    input.id = `rs-${opts.id}`;
    input.className = 'cgs-rs-range';
    input.min = String(opts.min);
    input.max = String(opts.max);
    input.step = String(opts.step);
    input.setAttribute('data-rs-control', opts.id);
    input.setAttribute('data-cursor', 'pointer');
    input.setAttribute('data-tooltip', opts.tip);

    const out = document.createElement('output');
    out.className = 'cgs-rs-val';
    out.htmlFor = input.id;
    out.setAttribute('data-rs-output', opts.id);

    input.addEventListener('input', () => {
      if (this.disposed) return;
      const val = Number(input.value);
      if (!Number.isFinite(val)) return;
      out.textContent = opts.format(val);
      if (this.activePresetId !== null) {
        this.activePresetId = null;
        this.syncProPresetsDom();
      }
      opts.onChange(val);
    });

    row.append(lbl, input, out);
    return row;
  }

  private createToggleRow(opts: {
    id: string;
    label: string;
    tip: string;
    onChange: (checked: boolean) => void;
  }): HTMLElement {
    const row = document.createElement('div');
    row.className = 'cgs-rs-toggle-row';

    const lbl = document.createElement('span');
    lbl.className = 'cgs-rs-label';
    lbl.id = `rs-lbl-${opts.id}`;
    lbl.textContent = opts.label;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cgs-rs-switch';
    btn.setAttribute('role', 'switch');
    btn.setAttribute('aria-labelledby', lbl.id);
    btn.setAttribute('aria-checked', 'false');
    btn.setAttribute('data-rs-toggle-ctrl', opts.id);
    btn.setAttribute('data-cursor', 'pointer');
    btn.setAttribute('data-tooltip', opts.tip);
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('aria-checked') !== 'true';
      btn.setAttribute('aria-checked', String(next));
      if (this.activePresetId !== null) {
        this.activePresetId = null;
        this.syncProPresetsDom();
      }
      opts.onChange(next);
    });

    row.append(lbl, btn);
    return row;
  }

  private createSegmented<T extends string>(opts: {
    id: string;
    options: ReadonlyArray<{ value: T; label: string; tip: string }>;
    onChange: (val: T) => void;
  }): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cgs-rs-seg';
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('data-rs-seg', opts.id);
    for (const opt of opts.options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-rs-seg-btn';
      btn.textContent = opt.label;
      btn.setAttribute('data-rs-seg-val', opt.value);
      btn.setAttribute('data-cursor', 'pointer');
      btn.setAttribute('data-tooltip', opt.tip);
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        if (this.activePresetId !== null) {
          this.activePresetId = null;
          this.syncProPresetsDom();
        }
        this.markSegmented(opts.id, opt.value);
        opts.onChange(opt.value);
      });
      wrap.appendChild(btn);
    }
    return wrap;
  }

  private buildTfHistogramRange(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cgs-rs-tf-hist';
    wrap.setAttribute('data-rs-tf-hist', '');

    const plot = document.createElement('div');
    plot.className = 'cgs-rs-tf-plot';
    plot.setAttribute('data-rs-tf-plot', '');

    const canvas = document.createElement('canvas');
    canvas.className = 'cgs-rs-tf-canvas';
    canvas.setAttribute('data-rs-tf-canvas', '');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.width = 260;
    canvas.height = 72;
    this.tfHistCanvas = canvas;

    const band = document.createElement('div');
    band.className = 'cgs-rs-tf-band';
    band.setAttribute('data-rs-tf-band', '');
    band.setAttribute('aria-hidden', 'true');
    this.tfHistBandEl = band;

    const makeHandle = (which: 'min' | 'max'): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cgs-rs-tf-handle is-${which}`;
      btn.setAttribute('data-rs-tf-handle', which);
      btn.setAttribute('role', 'slider');
      btn.tabIndex = 0;
      btn.setAttribute(
        'aria-label',
        which === 'min' ? 'Transfer function minimum density' : 'Transfer function maximum density',
      );
      btn.setAttribute(
        'aria-valuemin',
        String(which === 'min' ? RenderStudioPanel.TF_DOMAIN_MIN : RenderStudioPanel.TF_CEIL_MIN),
      );
      btn.setAttribute(
        'aria-valuemax',
        String(which === 'min' ? RenderStudioPanel.TF_FLOOR_MAX : RenderStudioPanel.TF_DOMAIN_MAX),
      );
      btn.setAttribute(
        'data-tooltip',
        which === 'min'
          ? 'Drag or press ArrowLeft/ArrowRight to adjust minimum density cutoff'
          : 'Drag or press ArrowLeft/ArrowRight to adjust maximum density ceiling',
      );
      return btn;
    };

    const minHandle = makeHandle('min');
    const maxHandle = makeHandle('max');
    this.tfMinHandleEl = minHandle;
    this.tfMaxHandleEl = maxHandle;

    const snapVal = (v: number): number => Math.round(v * 10) / 10;
    const clientXToDensity = (clientX: number): number => {
      if (!Number.isFinite(clientX)) return this.state.volume.densityFloor;
      const rect =
        typeof plot.getBoundingClientRect === 'function'
          ? plot.getBoundingClientRect()
          : { left: 0, width: 260 };
      const left = Number.isFinite(rect.left) ? rect.left : 0;
      const width = Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 260;
      const frac = clamp((clientX - left) / width, 0, 1);
      return snapVal(
        RenderStudioPanel.TF_DOMAIN_MIN +
          frac * (RenderStudioPanel.TF_DOMAIN_MAX - RenderStudioPanel.TF_DOMAIN_MIN),
      );
    };

    const applyRangeBound = (which: 'min' | 'max', rawVal: number): void => {
      if (this.disposed || !Number.isFinite(rawVal)) return;
      if (this.activePresetId !== null) {
        this.activePresetId = null;
        this.syncProPresetsDom();
      }
      if (which === 'min') {
        const nextFloor = clamp(
          snapVal(rawVal),
          RenderStudioPanel.TF_DOMAIN_MIN,
          RenderStudioPanel.TF_FLOOR_MAX,
        );
        this.state.volume.densityFloor = nextFloor;
        if (this.state.volume.densityCeiling < nextFloor + RenderStudioPanel.TF_MIN_GAP) {
          this.state.volume.densityCeiling = clamp(
            snapVal(nextFloor + RenderStudioPanel.TF_MIN_GAP),
            RenderStudioPanel.TF_CEIL_MIN,
            RenderStudioPanel.TF_DOMAIN_MAX,
          );
        }
      } else {
        const nextCeil = clamp(
          snapVal(rawVal),
          RenderStudioPanel.TF_CEIL_MIN,
          RenderStudioPanel.TF_DOMAIN_MAX,
        );
        this.state.volume.densityCeiling = nextCeil;
        if (this.state.volume.densityFloor > nextCeil - RenderStudioPanel.TF_MIN_GAP) {
          this.state.volume.densityFloor = clamp(
            snapVal(nextCeil - RenderStudioPanel.TF_MIN_GAP),
            RenderStudioPanel.TF_DOMAIN_MIN,
            RenderStudioPanel.TF_FLOOR_MAX,
          );
        }
      }
      this.setSliderDom('vol-floor', this.state.volume.densityFloor, (x) => x.toFixed(1));
      this.setSliderDom('vol-ceil', this.state.volume.densityCeiling, (x) => x.toFixed(1));
      this.syncTfHistogramDom();
      this.emitRenderStudio();
    };

    let activeDrag: 'min' | 'max' | null = null;
    const setDragState = (which: 'min' | 'max' | null): void => {
      activeDrag = which;
      minHandle.classList.toggle('is-dragging', which === 'min');
      maxHandle.classList.toggle('is-dragging', which === 'max');
    };

    const beginDrag = (which: 'min' | 'max', ev: PointerEvent, targetEl: HTMLElement): void => {
      if (this.disposed) return;
      if (typeof ev.button === 'number' && ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      setDragState(which);
      try {
        if (typeof targetEl.setPointerCapture === 'function' && typeof ev.pointerId === 'number') {
          targetEl.setPointerCapture(ev.pointerId);
        }
      } catch {
        // synthetic pointer events in tests
      }
      if (typeof ev.clientX === 'number') {
        applyRangeBound(which, clientXToDensity(ev.clientX));
      }
    };

    const moveDrag = (ev: PointerEvent): void => {
      if (this.disposed || !activeDrag || typeof ev.clientX !== 'number') return;
      ev.preventDefault();
      applyRangeBound(activeDrag, clientXToDensity(ev.clientX));
    };

    const endDrag = (): void => {
      if (!activeDrag) return;
      setDragState(null);
    };

    minHandle.addEventListener('pointerdown', (ev) => beginDrag('min', ev as PointerEvent, minHandle));
    maxHandle.addEventListener('pointerdown', (ev) => beginDrag('max', ev as PointerEvent, maxHandle));
    plot.addEventListener('pointerdown', (ev) => {
      const pe = ev as PointerEvent;
      if (pe.target === minHandle || pe.target === maxHandle) return;
      const val = typeof pe.clientX === 'number' ? clientXToDensity(pe.clientX) : this.state.volume.densityFloor;
      const dMin = Math.abs(val - this.state.volume.densityFloor);
      const dMax = Math.abs(val - this.state.volume.densityCeiling);
      beginDrag(dMin <= dMax ? 'min' : 'max', pe, plot);
    });

    for (const el of [minHandle, maxHandle, plot]) {
      el.addEventListener('pointermove', (ev) => moveDrag(ev as PointerEvent));
      el.addEventListener('pointerup', () => endDrag());
      el.addEventListener('pointercancel', () => endDrag());
      el.addEventListener('lostpointercapture', () => endDrag());
    }

    const bindHandleKeys = (which: 'min' | 'max', handleEl: HTMLButtonElement): void => {
      handleEl.addEventListener('keydown', (ev) => {
        const ke = ev as KeyboardEvent;
        const step = ke.shiftKey ? 0.5 : 0.1;
        const cur = which === 'min' ? this.state.volume.densityFloor : this.state.volume.densityCeiling;
        if (ke.key === 'ArrowLeft' || ke.key === 'ArrowDown') {
          ke.preventDefault();
          ke.stopPropagation();
          applyRangeBound(which, cur - step);
        } else if (ke.key === 'ArrowRight' || ke.key === 'ArrowUp') {
          ke.preventDefault();
          ke.stopPropagation();
          applyRangeBound(which, cur + step);
        } else if (ke.key === 'Home') {
          ke.preventDefault();
          ke.stopPropagation();
          applyRangeBound(
            which,
            which === 'min'
              ? RenderStudioPanel.TF_DOMAIN_MIN
              : Math.max(RenderStudioPanel.TF_CEIL_MIN, this.state.volume.densityFloor + RenderStudioPanel.TF_MIN_GAP),
          );
        } else if (ke.key === 'End') {
          ke.preventDefault();
          ke.stopPropagation();
          applyRangeBound(
            which,
            which === 'min'
              ? Math.min(RenderStudioPanel.TF_FLOOR_MAX, this.state.volume.densityCeiling - RenderStudioPanel.TF_MIN_GAP)
              : RenderStudioPanel.TF_DOMAIN_MAX,
          );
        }
      });
    };
    bindHandleKeys('min', minHandle);
    bindHandleKeys('max', maxHandle);

    plot.append(canvas, band, minHandle, maxHandle);

    const axis = document.createElement('div');
    axis.className = 'cgs-rs-tf-axis';
    const minOut = document.createElement('span');
    minOut.setAttribute('data-rs-tf-min-val', '');
    const midLab = document.createElement('span');
    midLab.className = 'cgs-rs-tf-axis-label';
    midLab.textContent = 'Density Range (dex)';
    const maxOut = document.createElement('span');
    maxOut.setAttribute('data-rs-tf-max-val', '');
    this.tfMinReadoutEl = minOut;
    this.tfMaxReadoutEl = maxOut;
    axis.append(minOut, midLab, maxOut);

    wrap.append(plot, axis);
    return wrap;
  }

  private syncTfHistogramDom(): void {
    const floor = this.state.volume.densityFloor;
    const ceil = this.state.volume.densityCeiling;
    const span = RenderStudioPanel.TF_DOMAIN_MAX - RenderStudioPanel.TF_DOMAIN_MIN;
    const minPct = clamp(((floor - RenderStudioPanel.TF_DOMAIN_MIN) / span) * 100, 0, 100);
    const maxPct = clamp(((ceil - RenderStudioPanel.TF_DOMAIN_MIN) / span) * 100, 0, 100);

    if (this.tfMinHandleEl) {
      this.tfMinHandleEl.style.left = `${minPct.toFixed(2)}%`;
      this.tfMinHandleEl.setAttribute('aria-valuenow', floor.toFixed(1));
      this.tfMinHandleEl.setAttribute('aria-valuetext', `${floor.toFixed(1)} dex`);
    }
    if (this.tfMaxHandleEl) {
      this.tfMaxHandleEl.style.left = `${maxPct.toFixed(2)}%`;
      this.tfMaxHandleEl.setAttribute('aria-valuenow', ceil.toFixed(1));
      this.tfMaxHandleEl.setAttribute('aria-valuetext', `${ceil.toFixed(1)} dex`);
    }
    if (this.tfHistBandEl) {
      this.tfHistBandEl.style.left = `${minPct.toFixed(2)}%`;
      this.tfHistBandEl.style.width = `${Math.max(1, maxPct - minPct).toFixed(2)}%`;
    }
    if (this.tfMinReadoutEl) this.tfMinReadoutEl.textContent = floor.toFixed(1);
    if (this.tfMaxReadoutEl) this.tfMaxReadoutEl.textContent = ceil.toFixed(1);
    this.drawTfHistogramCanvas();
  }

  private drawTfHistogramCanvas(): void {
    const cv = this.tfHistCanvas;
    if (!cv || typeof cv.getContext !== 'function') return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    const w = cv.width || 260;
    const h = cv.height || 72;
    ctx.clearRect(0, 0, w, h);

    const bins = this.tfHistogramBins;
    const bw = w / Math.max(1, bins.length);
    const span = RenderStudioPanel.TF_DOMAIN_MAX - RenderStudioPanel.TF_DOMAIN_MIN;
    const minFrac = clamp((this.state.volume.densityFloor - RenderStudioPanel.TF_DOMAIN_MIN) / span, 0, 1);
    const maxFrac = clamp((this.state.volume.densityCeiling - RenderStudioPanel.TF_DOMAIN_MIN) / span, 0, 1);

    // Background log-density histogram bars
    for (let i = 0; i < bins.length; i++) {
      const frac = (i + 0.5) / bins.length;
      const inRange = frac >= minFrac && frac <= maxFrac;
      const barH = Math.max(2, bins[i] * (h - 10));
      ctx.fillStyle = inRange ? 'rgba(148, 178, 224, 0.34)' : 'rgba(148, 163, 184, 0.14)';
      ctx.fillRect(i * bw, h - barH, Math.max(1, bw - 0.6), barH);
    }

    // Active opacity / gamma transfer curve over [minFrac, maxFrac]
    const opacity = clamp(this.state.volume.opacity, 0.05, 1.0);
    const gamma = clamp(this.state.volume.gamma, 0.3, 3.0);
    const x0 = minFrac * w;
    const x1 = Math.max(x0 + 2, maxFrac * w);
    ctx.beginPath();
    ctx.moveTo(x0, h - 1);
    const steps = 48;
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const yVal = Math.pow(u, gamma) * opacity;
      ctx.lineTo(x0 + u * (x1 - x0), h - 2 - yVal * (h - 10));
    }
    ctx.lineTo(x1, h - 1);
    ctx.closePath();
    ctx.fillStyle = 'rgba(125, 178, 240, 0.24)';
    ctx.fill();

    ctx.beginPath();
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const yVal = Math.pow(u, gamma) * opacity;
      const px = x0 + u * (x1 - x0);
      const py = h - 2 - yVal * (h - 10);
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = 'rgba(216, 232, 255, 0.92)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  private buildRenderEngineSection(): HTMLElement {
    const engineSec = document.createElement('div');
    engineSec.className = 'cgs-rs-section';
    engineSec.setAttribute('data-rs-render-engine-section', '');

    const head = document.createElement('div');
    head.className = 'cgs-rs-sec-head';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = 'Render Engine Mode';
    const scopeBadge = document.createElement('span');
    scopeBadge.className = 'cgs-rs-engine-scope';
    scopeBadge.setAttribute('data-rs-engine-scope', '');
    scopeBadge.setAttribute(
      'data-tooltip',
      'Astro-3DGS applies strictly to real-time 3D and 2D rendering. 1D absorption spectroscopy always uses native simulation particles.',
    );
    scopeBadge.textContent = '3D / 2D Only';
    head.append(titleSpan, scopeBadge);

    const modeGroup = document.createElement('div');
    modeGroup.className = 'cgs-rs-engine-list';
    modeGroup.setAttribute('role', 'group');
    modeGroup.setAttribute('aria-label', 'Render Engine Mode');
    modeGroup.setAttribute('data-rs-seg', 'render-engine-mode');

    for (const opt of ASTRO_RENDER_ENGINE_MODES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-rs-engine-btn';
      btn.setAttribute('data-rs-seg-val', opt.value);
      btn.setAttribute('data-rs-engine-mode', opt.value);
      btn.setAttribute('data-tooltip', opt.tip);
      btn.setAttribute('aria-pressed', 'false');

      const labelSpan = document.createElement('span');
      labelSpan.textContent = opt.label;
      btn.appendChild(labelSpan);

      if (opt.badge) {
        const badge = document.createElement('span');
        badge.className = 'cgs-rs-engine-badge';
        badge.textContent = opt.badge;
        btn.appendChild(badge);
      }

      btn.addEventListener('click', () => {
        // Strictly preserve Wave 85B invariants: switching render engine mode never
        // alters overlays, user settings, or active auto-orbit.
        this.state.renderEngine.engineMode = opt.value;
        this.syncRenderEngineDom();
        this.emitSplatRenderMode();
      });
      modeGroup.appendChild(btn);
    }

    const rtWrap = document.createElement('div');
    rtWrap.className = 'cgs-rs-rt-wrap';
    rtWrap.setAttribute('data-rs-rt-submode-wrap', '');

    const rtHead = document.createElement('div');
    rtHead.className = 'cgs-rs-subhead';
    const rtTitle = document.createElement('span');
    rtTitle.textContent = 'Radiative Transfer';
    rtHead.appendChild(rtTitle);

    const rtGroup = document.createElement('div');
    rtGroup.className = 'cgs-rs-rt-seg';
    rtGroup.setAttribute('role', 'group');
    rtGroup.setAttribute('aria-label', 'Radiative Transfer Mode');
    rtGroup.setAttribute('data-rs-seg', 'splat-rt-mode');

    for (const opt of SPLAT_RADIATIVE_TRANSFER_MODES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-rs-seg-btn';
      btn.textContent = opt.label;
      btn.setAttribute('data-rs-seg-val', opt.value);
      btn.setAttribute('data-rs-rt-mode', opt.value);
      btn.setAttribute('data-tooltip', opt.tip);
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        this.state.renderEngine.radiativeTransfer = opt.value;
        this.syncRenderEngineDom();
        this.emitSplatRenderMode();
      });
      rtGroup.appendChild(btn);
    }

    rtWrap.append(rtHead, rtGroup);
    engineSec.append(head, modeGroup, rtWrap);
    return engineSec;
  }

  private buildVolumePane(): HTMLElement {
    const pane = this.createPane('volume');

    const engineSec = this.buildRenderEngineSection();

    const transferSec = document.createElement('div');
    transferSec.className = 'cgs-rs-section';
    transferSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Transfer & Density</span></div>';
    transferSec.append(
      this.buildTfHistogramRange(),
      this.createSliderRow({
        id: 'vol-opacity',
        label: 'Opacity',
        tip: 'Volume transfer opacity multiplier',
        min: 0.05,
        max: 1.0,
        step: 0.01,
        format: (v) => v.toFixed(2),
        onChange: (v) => {
          this.state.volume.opacity = v;
          this.syncTfHistogramDom();
          this.emitRenderStudio();
        },
      }),
      this.createSliderRow({
        id: 'vol-gamma',
        label: 'Gamma',
        tip: 'Transfer curve gamma exponent',
        min: 0.3,
        max: 3.0,
        step: 0.05,
        format: (v) => v.toFixed(2),
        onChange: (v) => {
          this.state.volume.gamma = v;
          this.syncTfHistogramDom();
          this.emitRenderStudio();
        },
      }),
      this.createSliderRow({
        id: 'vol-floor',
        label: 'Density Floor',
        tip: 'Lower log10 density cutoff',
        min: -6.0,
        max: 0.0,
        step: 0.1,
        format: (v) => v.toFixed(1),
        onChange: (v) => {
          this.state.volume.densityFloor = v;
          if (this.state.volume.densityCeiling <= v + 0.1) {
            this.state.volume.densityCeiling = Math.min(3.0, +(v + 0.2).toFixed(1));
            this.setSliderDom('vol-ceil', this.state.volume.densityCeiling, (x) => x.toFixed(1));
          }
          this.syncTfHistogramDom();
          this.emitRenderStudio();
        },
      }),
      this.createSliderRow({
        id: 'vol-ceil',
        label: 'Density Ceiling',
        tip: 'Upper log10 density saturation',
        min: -3.0,
        max: 3.0,
        step: 0.1,
        format: (v) => v.toFixed(1),
        onChange: (v) => {
          this.state.volume.densityCeiling = v;
          if (this.state.volume.densityFloor >= v - 0.1) {
            this.state.volume.densityFloor = Math.max(-6.0, +(v - 0.2).toFixed(1));
            this.setSliderDom('vol-floor', this.state.volume.densityFloor, (x) => x.toFixed(1));
          }
          this.syncTfHistogramDom();
          this.emitRenderStudio();
        },
      }),
    );

    const cmapSec = document.createElement('div');
    cmapSec.className = 'cgs-rs-section';
    cmapSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Colormap</span></div>';
    const cmapGrid = document.createElement('div');
    cmapGrid.className = 'cgs-rs-cmap-grid';
    for (const cm of STUDIO_COLORMAPS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-rs-cmap-btn';
      btn.setAttribute('data-rs-cmap', cm.id);
      btn.setAttribute('data-cursor', 'pointer');
      btn.setAttribute('data-tooltip', `Apply ${cm.label} colormap LUT`);
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML = `<span>${cm.label}</span><span class="cgs-rs-cmap-swatch" style="background:${cm.gradient}"></span>`;
      btn.addEventListener('click', () => {
        if (this.activePresetId !== null) {
          this.activePresetId = null;
          this.syncProPresetsDom();
        }
        this.state.volume.colormap = cm.id;
        this.syncColormapDom();
        this.emitRenderStudio();
      });
      cmapGrid.appendChild(btn);
    }
    cmapSec.appendChild(cmapGrid);

    const modeSec = document.createElement('div');
    modeSec.className = 'cgs-rs-section';
    modeSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Scale & Quality</span></div>';
    modeSec.append(
      this.createSegmented<ScaleMode>({
        id: 'vol-scale',
        options: [
          { value: 'log', label: 'Log', tip: 'Logarithmic transfer scale' },
          { value: 'linear', label: 'Linear', tip: 'Linear transfer scale' },
        ],
        onChange: (val) => {
          this.state.volume.scaleMode = val;
          this.emitRenderStudio();
        },
      }),
      this.createSegmented<RaymarchQuality>({
        id: 'vol-quality',
        options: [
          { value: 'draft', label: 'Draft', tip: 'Fast draft raymarch step rate' },
          { value: 'balanced', label: 'Balanced', tip: 'Balanced step quality and frame rate' },
          { value: 'ultra', label: 'Ultra', tip: 'High-precision oversampled raymarch' },
        ],
        onChange: (val) => {
          this.state.volume.quality = val;
          this.emitRenderStudio();
        },
      }),
      this.createToggleRow({
        id: 'vol-iso-on',
        label: 'Isosurface Band',
        tip: 'Highlight narrow density isosurface shell',
        onChange: (checked) => {
          this.state.volume.isoEnabled = checked;
          this.emitRenderStudio();
        },
      }),
      this.createSliderRow({
        id: 'vol-iso-thresh',
        label: 'Iso Threshold',
        tip: 'Normalized isosurface level (0.05 to 0.95)',
        min: 0.05,
        max: 0.95,
        step: 0.01,
        format: (v) => v.toFixed(2),
        onChange: (v) => {
          this.state.volume.isoThreshold = v;
          this.emitRenderStudio();
        },
      }),
    );

    const tf2dSec = document.createElement('div');
    tf2dSec.className = 'cgs-rs-section';
    tf2dSec.setAttribute('data-rs-tf2d-section', '');
    const tf2dHead = document.createElement('div');
    tf2dHead.className = 'cgs-rs-sec-head';
    tf2dHead.innerHTML = '<span>2D Gradient Transfer</span>';

    const tf2dClearBtn = document.createElement('button');
    tf2dClearBtn.type = 'button';
    tf2dClearBtn.className = 'cgs-rs-btn-sm';
    tf2dClearBtn.textContent = '1D Off';
    tf2dClearBtn.setAttribute('data-rs-tf2d-clear', '');
    tf2dClearBtn.setAttribute('data-cursor', 'pointer');
    tf2dClearBtn.setAttribute(
      'data-tooltip',
      'Disable 2D gradient transfer shading and return to standard 1D transfer curve',
    );
    tf2dClearBtn.addEventListener('click', () => {
      this.applyTransferFunction2DPreset(null);
    });
    this.tf2dClearBtn = tf2dClearBtn;
    tf2dHead.appendChild(tf2dClearBtn);
    tf2dSec.appendChild(tf2dHead);

    const tf2dList = document.createElement('div');
    tf2dList.className = 'cgs-rs-tf2d-list';
    tf2dList.setAttribute('role', 'group');
    tf2dList.setAttribute('aria-label', 'Drishti 2D gradient transfer function presets');
    for (const preset of DRISHTI_2D_TF_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-rs-preset-card';
      btn.setAttribute('data-rs-tf2d-preset', preset.id);
      btn.setAttribute('data-cursor', 'pointer');
      btn.setAttribute('data-tooltip', preset.description);
      btn.setAttribute('aria-pressed', 'false');
      const tag = DRISHTI_2D_TF_TAGS[preset.id];
      btn.innerHTML = `<span>${preset.name}</span><span class="cgs-rs-preset-tag">${tag}</span>`;
      btn.addEventListener('click', () => {
        this.applyTransferFunction2DPreset(preset.id);
      });
      tf2dList.appendChild(btn);
    }

    const tf2dMeta = document.createElement('div');
    tf2dMeta.className = 'cgs-rs-tf2d-meta';
    tf2dMeta.setAttribute('data-rs-tf2d-meta', '');
    this.tf2dMetaEl = tf2dMeta;

    tf2dSec.append(tf2dList, tf2dMeta);

    pane.append(engineSec, transferSec, tf2dSec, cmapSec, modeSec);
    return pane;
  }

  private buildStarsPane(): HTMLElement {
    const pane = this.createPane('stars');

    const starSec = document.createElement('div');
    starSec.className = 'cgs-rs-section';
    starSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Stellar Field</span></div>';
    starSec.append(
      this.createToggleRow({
        id: 'stars-visible',
        label: 'Stars Visible',
        tip: 'Toggle 3D stellar light composite layer',
        onChange: (checked) => {
          this.state.stars.starsVisible = checked;
          this.emitRenderStudio();
        },
      }),
      this.createSliderRow({
        id: 'stars-size',
        label: 'Point Size',
        tip: 'Stellar kernel scale factor',
        min: 0.5,
        max: 3.0,
        step: 0.1,
        format: (v) => `${v.toFixed(1)}x`,
        onChange: (v) => {
          this.state.stars.pointSize = v;
          this.emitRenderStudio();
        },
      }),
      this.createSliderRow({
        id: 'stars-crisp',
        label: 'PSF Sharpness',
        tip: 'Stellar crispness and asinh stretch sharpness',
        min: 0.2,
        max: 2.5,
        step: 0.05,
        format: (v) => v.toFixed(2),
        onChange: (v) => {
          this.state.stars.crispness = v;
          this.emitRenderStudio();
        },
      }),
      this.createSliderRow({
        id: 'stars-bright',
        label: 'Star Exposure',
        tip: 'Stellar surface brightness exposure',
        min: 0.2,
        max: 3.0,
        step: 0.05,
        format: (v) => `${v.toFixed(2)}x`,
        onChange: (v) => {
          this.state.stars.brightness = v;
          this.emitRenderStudio();
        },
      }),
    );

    const blendSec = document.createElement('div');
    blendSec.className = 'cgs-rs-section';
    blendSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Blend & Dust</span></div>';
    blendSec.append(
      this.createSliderRow({
        id: 'stars-blend',
        label: 'Gas / Stars',
        tip: 'Balance between gas volume (0%) and stellar light (100%)',
        min: 0.0,
        max: 1.0,
        step: 0.02,
        format: (v) => `${Math.round(v * 100)}%`,
        onChange: (v) => {
          this.state.stars.gasStarsBlend = v;
          this.emitRenderStudio();
        },
      }),
      this.createToggleRow({
        id: 'dust-visible',
        label: 'Dust Visible',
        tip: 'Toggle radiative dust attenuation through the disk',
        onChange: (checked) => {
          this.state.stars.dustVisible = checked;
          this.emitRenderStudio();
        },
      }),
      this.createSliderRow({
        id: 'dust-strength',
        label: 'Dust Strength',
        tip: 'Dust optical depth attenuation multiplier',
        min: 0.0,
        max: 2.0,
        step: 0.05,
        format: (v) => `${v.toFixed(2)}x`,
        onChange: (v) => {
          this.state.stars.dustStrength = v;
          this.emitRenderStudio();
        },
      }),
      this.createSegmented<StudioDustLaw>({
        id: 'dust-law',
        options: [
          { value: 'skirt', label: 'SKIRT', tip: 'SKIRT THEMIS + Henyey-Greenstein scattering' },
          { value: 'temet', label: 'Temet', tip: 'Temet Milky Way Cardelli+89 with scattering' },
          { value: 'calzetti', label: 'Calzetti', tip: 'Calzetti+00 starburst attenuation curve' },
          { value: 'cardelli', label: 'MW', tip: 'Cardelli+89 Milky Way extinction law' },
          { value: 'pei', label: 'Pei', tip: 'FIRE Studio Pei+92 extinction curve' },
        ],
        onChange: (val) => {
          this.state.stars.dustLaw = val;
          this.emitRenderStudio();
        },
      }),
    );

    pane.append(starSec, blendSec);
    return pane;
  }

  private buildCameraPane(): HTMLElement {
    const pane = this.createPane('camera');

    const motionSec = document.createElement('div');
    motionSec.className = 'cgs-rs-section';
    motionSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Orbit & Optics</span></div>';
    motionSec.append(
      this.createToggleRow({
        id: 'cam-orbit',
        label: 'Auto-Orbit',
        tip: 'Play or pause continuous 3D camera orbit',
        onChange: (checked) => {
          this.state.camera.autoOrbit = checked;
          this.emitCamera(false, false, true);
        },
      }),
      this.createSliderRow({
        id: 'cam-speed',
        label: 'Orbit Speed',
        tip: 'Angular orbit speed in degrees per second (default 20, max 45)',
        min: 0,
        max: 45,
        step: 1,
        format: (v) => `${Math.round(v)} deg/s`,
        onChange: (v) => {
          this.state.camera.orbitSpeed = v;
          this.emitCamera(false);
        },
      }),
      this.createToggleRow({
        id: 'cam-reverse',
        label: 'Reverse Orbit',
        tip: 'Reverse auto-orbit rotation direction',
        onChange: (checked) => {
          this.state.camera.orbitReverse = checked;
          this.emitCamera(false);
        },
      }),
      this.createToggleRow({
        id: 'cam-turntable',
        label: 'Turntable Sweep',
        tip: 'Enable smooth elevation rocking during turntable sweep',
        onChange: (checked) => {
          this.state.camera.turntableSweep = checked;
          this.emitCamera(false, false, true);
        },
      }),
      this.createSliderRow({
        id: 'cam-fov',
        label: 'Field of View',
        tip: 'Vertical camera field of view (15 to 90 deg)',
        min: 15,
        max: 90,
        step: 1,
        format: (v) => `${Math.round(v)} deg`,
        onChange: (v) => {
          this.state.camera.fov = v;
          this.emitCamera(false);
        },
      }),
      this.createSegmented<StudioProjection>({
        id: 'cam-proj',
        options: [
          { value: 'persp', label: 'Perspective', tip: 'Perspective 3D camera projection' },
          { value: 'ortho', label: 'Orthographic', tip: 'Orthographic distortion-free projection' },
        ],
        onChange: (val) => {
          this.state.camera.projection = val;
          this.emitCamera(false);
        },
      }),
    );

    const bookSec = document.createElement('div');
    bookSec.className = 'cgs-rs-section';
    const bookHead = document.createElement('div');
    bookHead.className = 'cgs-rs-sec-head';
    bookHead.innerHTML = '<span>Camera Bookmarks</span>';

    const resetCamBtn = document.createElement('button');
    resetCamBtn.type = 'button';
    resetCamBtn.className = 'cgs-rs-btn-sm';
    resetCamBtn.innerHTML = `${renderControlGlassIcon('cam-reset', 20)}<span>Reset Camera</span>`;
    resetCamBtn.setAttribute('data-rs-cam-reset', '');
    resetCamBtn.setAttribute('data-cursor', 'pointer');
    resetCamBtn.setAttribute('data-tooltip', 'Restore default calibrated camera view');
    resetCamBtn.addEventListener('click', () => {
      this.state.camera.bookmark = null;
      this.syncCameraBookmarksDom();
      this.emitCamera(true);
    });
    bookHead.appendChild(resetCamBtn);
    bookSec.appendChild(bookHead);

    const bookGrid = document.createElement('div');
    bookGrid.className = 'cgs-rs-chip-grid';
    for (const bm of CAMERA_BOOKMARKS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-rs-chip-btn';
      btn.innerHTML = `${renderControlGlassIcon(bm.icon, 20)}<span>${bm.label}</span>`;
      btn.setAttribute('data-rs-cam-bookmark', bm.id);
      btn.setAttribute('data-cursor', 'pointer');
      btn.setAttribute('data-tooltip', bm.tip);
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        this.state.camera.bookmark = bm.id;
        this.syncCameraBookmarksDom();
        this.emitCamera(false, true);
      });
      bookGrid.appendChild(btn);
    }
    bookSec.appendChild(bookGrid);

    pane.append(motionSec, bookSec, this.buildCameraPathSection());
    return pane;
  }

  /** c5: keyframes of an offline camera path; the Export card in Presets renders them as a movie. */
  private buildCameraPathSection(): HTMLElement {
    const sec = document.createElement('div');
    sec.className = 'cgs-rs-section';
    sec.setAttribute('data-rs-campath-section', '');
    const head = document.createElement('div');
    head.className = 'cgs-rs-sec-head';
    head.innerHTML = '<span>Camera Path</span>';
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'cgs-rs-btn-sm';
    addBtn.textContent = 'Add Key';
    addBtn.setAttribute('data-rs-campath-add', '');
    addBtn.setAttribute('data-cursor', 'pointer');
    addBtn.setAttribute('data-tooltip', 'Add the current view as a keyframe');
    addBtn.addEventListener('click', () => void this.addCameraKey());
    head.appendChild(addBtn);

    const list = document.createElement('div');
    list.className = 'cgs-rs-star-list';
    list.setAttribute('data-rs-campath-list', '');
    this.keyListEl = list;
    const status = document.createElement('div');
    status.className = 'cgs-rs-star-empty';
    status.setAttribute('data-rs-export-status', '');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    this.keyStatusEl = status;
    sec.append(head, list, status);
    this.renderCameraKeys();
    return sec;
  }

  private async addCameraKey(): Promise<void> {
    if (this.disposed) return;
    let res: Record<string, unknown> | null = null;
    try {
      res = this.host.requestViewer ? await this.host.requestViewer('cgs:camera-pose') : null;
    } catch {
      if (!this.disposed) this.keyStatusEl.textContent = 'The 3D view is not ready';
      return;
    }
    if (this.disposed) return;
    const rawPose = res && typeof res.pose === 'object' && res.pose !== null
      ? (res.pose as { projection?: unknown })
      : undefined;
    if (rawPose && rawPose.projection === 'ortho') {
      this.keyStatusEl.textContent = 'Switch the 3D view to perspective before adding camera path keys';
      return;
    }
    const pose = parseCameraPose(res?.pose);
    if (!pose) {
      this.keyStatusEl.textContent = 'The 3D view is not ready';
      return;
    }
    this.keyStatusEl.textContent = '';
    this.cameraKeys.push({ ...pose, duration: 2 });
    this.renderCameraKeys();
  }

  private renderCameraKeys(): void {
    const list = this.keyListEl;
    list.textContent = '';
    if (this.cameraKeys.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cgs-rs-star-empty';
      empty.textContent = 'No keyframes yet.';
      list.appendChild(empty);
      return;
    }
    const svg = (d: string) =>
      `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
    const iconBtn = (attr: string, label: string, d: string, disabled: boolean, onClick: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cgs-rs-icon-btn';
      b.setAttribute(attr, '');
      b.setAttribute('aria-label', label);
      b.setAttribute('data-tooltip', label);
      b.disabled = disabled;
      b.innerHTML = svg(d);
      b.addEventListener('click', onClick);
      return b;
    };
    const move = (i: number, j: number) => {
      const keys = this.cameraKeys;
      [keys[i], keys[j]] = [keys[j], keys[i]];
      this.renderCameraKeys();
    };
    const last = this.cameraKeys.length - 1;
    this.cameraKeys.forEach((key, i) => {
      const row = document.createElement('div');
      row.className = 'cgs-rs-star-item';
      row.setAttribute('data-rs-campath-key', String(i));
      const name = document.createElement('span');
      name.className = 'cgs-rs-label cgs-rs-campath-name';
      name.textContent = `Key ${i + 1}`;
      row.appendChild(name);
      if (i < last) {
        const dur = document.createElement('input');
        dur.type = 'number';
        dur.className = 'cgs-rs-input cgs-rs-campath-dur';
        dur.min = '0.1';
        dur.max = '600';
        dur.step = '0.1';
        dur.value = String(key.duration);
        dur.setAttribute('aria-label', `Seconds from key ${i + 1} to key ${i + 2}`);
        dur.setAttribute('data-tooltip', 'Seconds to the next key');
        dur.addEventListener('change', () => {
          key.duration = clampKeyDuration(Number(dur.value));
          dur.value = String(key.duration);
        });
        row.appendChild(dur);
      }
      row.append(
        iconBtn('data-rs-campath-up', `Move key ${i + 1} earlier`, 'M4 10l4-4 4 4', i === 0, () => move(i, i - 1)),
        iconBtn('data-rs-campath-down', `Move key ${i + 1} later`, 'M4 6l4 4 4-4', i === last, () => move(i, i + 1)),
        iconBtn('data-rs-campath-delete', `Delete key ${i + 1}`, 'M4 4l8 8M12 4l-8 8', false, () => {
          this.cameraKeys.splice(i, 1);
          this.renderCameraKeys();
        }),
      );
      list.appendChild(row);
    });
  }

  getCameraKeys(): CameraKeyframe[] {
    return this.cameraKeys.map((k) => ({ ...k }));
  }

  private buildPostFxPane(): HTMLElement {
    const pane = this.createPane('postfx');

    const gradeSec = document.createElement('div');
    gradeSec.className = 'cgs-rs-section';
    gradeSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Color & Tone</span></div>';
    gradeSec.append(
      this.createSliderRow({
        id: 'fx-exposure',
        label: 'Exposure',
        tip: 'Global HDR tone-mapping exposure',
        min: 0.3,
        max: 2.5,
        step: 0.05,
        format: (v) => v.toFixed(2),
        onChange: (v) => {
          this.state.postfx.exposure = v;
          this.emitPostFx();
        },
      }),
      this.createSliderRow({
        id: 'fx-contrast',
        label: 'Contrast',
        tip: 'Output tonal contrast',
        min: 0.5,
        max: 2.0,
        step: 0.05,
        format: (v) => v.toFixed(2),
        onChange: (v) => {
          this.state.postfx.contrast = v;
          this.emitPostFx();
        },
      }),
      this.createSliderRow({
        id: 'fx-saturation',
        label: 'Saturation',
        tip: 'Color chroma saturation',
        min: 0.0,
        max: 2.0,
        step: 0.05,
        format: (v) => v.toFixed(2),
        onChange: (v) => {
          this.state.postfx.saturation = v;
          this.emitPostFx();
        },
      }),
      this.createSegmented<ToneMappingMode>({
        id: 'fx-tonemap',
        options: [
          { value: 'aces', label: 'ACES Filmic', tip: 'ACES Filmic highlight rolloff' },
          { value: 'reinhard', label: 'Reinhard', tip: 'Reinhard luminance compression' },
          { value: 'linear', label: 'Linear', tip: 'Uncompressed linear output' },
        ],
        onChange: (val) => {
          this.state.postfx.toneMapping = val;
          this.emitPostFx();
        },
      }),
    );

    const opticsSec = document.createElement('div');
    opticsSec.className = 'cgs-rs-section';
    opticsSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Bloom & Backdrop</span></div>';
    opticsSec.append(
      this.createSliderRow({
        id: 'fx-bloom-str',
        label: 'Bloom Strength',
        tip: 'Bright-core bloom glow intensity',
        min: 0.0,
        max: 1.5,
        step: 0.05,
        format: (v) => v.toFixed(2),
        onChange: (v) => {
          this.state.postfx.bloomStrength = v;
          this.emitPostFx();
        },
      }),
      this.createSliderRow({
        id: 'fx-bloom-thr',
        label: 'Bloom Threshold',
        tip: 'Luminance threshold for bloom glow',
        min: 0.2,
        max: 1.0,
        step: 0.05,
        format: (v) => v.toFixed(2),
        onChange: (v) => {
          this.state.postfx.bloomThreshold = v;
          this.emitPostFx();
        },
      }),
      this.createSliderRow({
        id: 'fx-vignette',
        label: 'Vignette',
        tip: 'Subtle peripheral lens vignette darkening',
        min: 0.0,
        max: 1.0,
        step: 0.05,
        format: (v) => `${Math.round(v * 100)}%`,
        onChange: (v) => {
          this.state.postfx.vignette = v;
          this.emitPostFx();
        },
      }),
      this.createSegmented<BackdropMode>({
        id: 'fx-backdrop',
        options: [
          { value: 'deep-space', label: 'Deep Space', tip: 'Obsidian blue-black deep space backdrop' },
          { value: 'pure-black', label: 'Pure Black', tip: 'True #000000 backdrop' },
          { value: 'paper-light', label: 'Paper Light', tip: 'Light publication paper backdrop' },
        ],
        onChange: (val) => {
          this.state.postfx.backdrop = val;
          this.emitPostFx();
        },
      }),
    );

    pane.append(gradeSec, opticsSec);
    return pane;
  }

  private buildSlicePane(): HTMLElement {
    const pane = this.createPane('slice');

    const clipSec = document.createElement('div');
    clipSec.className = 'cgs-rs-section';
    const clipHead = document.createElement('div');
    clipHead.className = 'cgs-rs-sec-head';
    clipHead.innerHTML = '<span>3D Slab Clip Planes</span>';

    const resetClipBtn = document.createElement('button');
    resetClipBtn.type = 'button';
    resetClipBtn.className = 'cgs-rs-btn-sm';
    resetClipBtn.textContent = 'Reset Clip';
    resetClipBtn.setAttribute('data-rs-clip-reset', '');
    resetClipBtn.setAttribute('data-tooltip', 'Reset X, Y, and Z slab clip planes to full cube');
    resetClipBtn.addEventListener('click', () => {
      this.state.clip = { xMin: -1, xMax: 1, yMin: -1, yMax: 1, zMin: -1, zMax: 1 };
      this.syncClipDom();
      this.emitClip();
    });
    clipHead.appendChild(resetClipBtn);
    clipSec.appendChild(clipHead);

    const fmtClip = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
    clipSec.append(
      this.createSliderRow({
        id: 'clip-xmin',
        label: 'X Min',
        tip: 'Lower X slab clip plane (-1.0 to +0.96)',
        min: -1.0,
        max: 0.96,
        step: 0.02,
        format: fmtClip,
        onChange: (v) => {
          this.state.clip.xMin = v;
          if (this.state.clip.xMax < v + 0.04) {
            this.state.clip.xMax = Math.min(1.0, +(v + 0.04).toFixed(2));
            this.setSliderDom('clip-xmax', this.state.clip.xMax, fmtClip);
          }
          this.emitClip();
        },
      }),
      this.createSliderRow({
        id: 'clip-xmax',
        label: 'X Max',
        tip: 'Upper X slab clip plane (-0.96 to +1.0)',
        min: -0.96,
        max: 1.0,
        step: 0.02,
        format: fmtClip,
        onChange: (v) => {
          this.state.clip.xMax = v;
          if (this.state.clip.xMin > v - 0.04) {
            this.state.clip.xMin = Math.max(-1.0, +(v - 0.04).toFixed(2));
            this.setSliderDom('clip-xmin', this.state.clip.xMin, fmtClip);
          }
          this.emitClip();
        },
      }),
      this.createSliderRow({
        id: 'clip-ymin',
        label: 'Y Min',
        tip: 'Lower Y slab clip plane (-1.0 to +0.96)',
        min: -1.0,
        max: 0.96,
        step: 0.02,
        format: fmtClip,
        onChange: (v) => {
          this.state.clip.yMin = v;
          if (this.state.clip.yMax < v + 0.04) {
            this.state.clip.yMax = Math.min(1.0, +(v + 0.04).toFixed(2));
            this.setSliderDom('clip-ymax', this.state.clip.yMax, fmtClip);
          }
          this.emitClip();
        },
      }),
      this.createSliderRow({
        id: 'clip-ymax',
        label: 'Y Max',
        tip: 'Upper Y slab clip plane (-0.96 to +1.0)',
        min: -0.96,
        max: 1.0,
        step: 0.02,
        format: fmtClip,
        onChange: (v) => {
          this.state.clip.yMax = v;
          if (this.state.clip.yMin > v - 0.04) {
            this.state.clip.yMin = Math.max(-1.0, +(v - 0.04).toFixed(2));
            this.setSliderDom('clip-ymin', this.state.clip.yMin, fmtClip);
          }
          this.emitClip();
        },
      }),
      this.createSliderRow({
        id: 'clip-zmin',
        label: 'Z Min',
        tip: 'Lower Z slab clip plane (-1.0 to +0.96)',
        min: -1.0,
        max: 0.96,
        step: 0.02,
        format: fmtClip,
        onChange: (v) => {
          this.state.clip.zMin = v;
          if (this.state.clip.zMax < v + 0.04) {
            this.state.clip.zMax = Math.min(1.0, +(v + 0.04).toFixed(2));
            this.setSliderDom('clip-zmax', this.state.clip.zMax, fmtClip);
          }
          this.emitClip();
        },
      }),
      this.createSliderRow({
        id: 'clip-zmax',
        label: 'Z Max',
        tip: 'Upper Z slab clip plane (-0.96 to +1.0)',
        min: -0.96,
        max: 1.0,
        step: 0.02,
        format: fmtClip,
        onChange: (v) => {
          this.state.clip.zMax = v;
          if (this.state.clip.zMin > v - 0.04) {
            this.state.clip.zMin = Math.max(-1.0, +(v - 0.04).toFixed(2));
            this.setSliderDom('clip-zmin', this.state.clip.zMin, fmtClip);
          }
          this.emitClip();
        },
      }),
    );

    const ovSec = document.createElement('div');
    ovSec.className = 'cgs-rs-section';
    ovSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Spatial Overlays</span></div>';
    ovSec.append(
      this.createToggleRow({
        id: 'ov-virial',
        label: 'Virial R200c Sphere',
        tip: 'Toggle R200c virial radius wire sphere overlay',
        onChange: (checked) => {
          this.state.overlays.showVirialSphere = checked;
          this.emitRenderStudio();
        },
      }),
      this.createToggleRow({
        id: 'ov-triad',
        label: 'Coordinate Triad',
        tip: 'Toggle 3D X, Y, Z coordinate orientation axes',
        onChange: (checked) => {
          this.state.overlays.showTriad = checked;
          this.emitRenderStudio();
        },
      }),
      this.createToggleRow({
        id: 'ov-scale',
        label: 'Scale Bar',
        tip: 'Toggle the physical length scale bar',
        onChange: (checked) => {
          this.state.overlays.showScaleBar = checked;
          this.emitRenderStudio();
        },
      }),
      this.createToggleRow({
        id: 'ov-sightlines',
        label: 'Sightline Beams',
        tip: 'Toggle background quasar sightline rays',
        onChange: (checked) => {
          this.state.overlays.showSightlines = checked;
          this.emitRenderStudio();
        },
      }),
      this.createToggleRow({
        id: 'ov-rings',
        label: 'Impact Rings',
        tip: 'Toggle concentric impact-parameter rings (0.25 to 1.0 R200c)',
        onChange: (checked) => {
          this.state.overlays.showImpactRings = checked;
          this.emitRenderStudio();
        },
      }),
      this.createToggleRow({
        id: 'ov-velvec',
        label: 'Velocity Vectors',
        tip: 'Toggle 3D gas inflow and outflow velocity vector arrows',
        onChange: (checked) => {
          this.state.overlays.showVelocityVectors = checked;
          this.emitRenderStudio();
        },
      }),
    );

    pane.append(clipSec, ovSec);
    return pane;
  }

  private buildPresetsPane(): HTMLElement {
    const pane = this.createPane('presets');

    const proSec = document.createElement('div');
    proSec.className = 'cgs-rs-section';
    proSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Looks</span></div>';
    for (const preset of PRO_LOOK_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-rs-preset-card';
      btn.setAttribute('data-rs-pro-preset', preset.id);
      btn.setAttribute('data-cursor', 'pointer');
      btn.setAttribute('data-tooltip', `Apply ${preset.label} preset`);
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML = `<span>${preset.label}</span><span class="cgs-rs-preset-tag">${preset.tag}</span>`;
      btn.addEventListener('click', () => this.applyProPreset(preset.id));
      proSec.appendChild(btn);
    }

    const starSec = document.createElement('div');
    starSec.className = 'cgs-rs-section';
    starSec.innerHTML = '<div class="cgs-rs-sec-head"><span>Starred Bookmarks</span></div>';

    const form = document.createElement('div');
    form.className = 'cgs-rs-star-form';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cgs-rs-input';
    input.placeholder = 'Name current look';
    input.maxLength = 48;
    input.setAttribute('aria-label', 'Custom preset name');
    input.setAttribute('data-rs-star-input', '');
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        this.starCurrentPreset();
      }
    });
    this.starNameInput = input;

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'cgs-rs-chip-btn';
    saveBtn.setAttribute('data-rs-star-save', '');
    saveBtn.setAttribute('data-cursor', 'pointer');
    saveBtn.setAttribute('data-tooltip', 'Star and save current 3D render and camera state');
    saveBtn.innerHTML = `${renderShellGlassIcon('star-filled', 14)}<span>Star</span>`;
    saveBtn.addEventListener('click', () => this.starCurrentPreset());
    form.append(input, saveBtn);

    const list = document.createElement('div');
    list.className = 'cgs-rs-star-list';
    list.setAttribute('data-rs-star-list', '');
    this.starListEl = list;

    starSec.append(form, list);
    pane.append(proSec, starSec, this.buildExportSection());
    return pane;
  }

  /** 88B: publication PNG through the existing Export Studio, and a self-contained offline HTML of the 3D view. */
  private buildExportSection(): HTMLElement {
    const sec = document.createElement('div');
    sec.className = 'cgs-rs-section';
    sec.setAttribute('data-rs-export-section', '');
    sec.innerHTML = '<div class="cgs-rs-sec-head"><span>Export</span></div>';
    this.exportSectionEl = sec;
    const grid = document.createElement('div');
    grid.className = 'cgs-rs-chip-grid';
    const status = document.createElement('div');
    status.className = 'cgs-rs-star-empty';
    status.setAttribute('data-rs-export-status', '');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    const skeleton = document.createElement('div');
    skeleton.className = 'cgs-skeleton-card cgs-rs-export-skeleton';
    skeleton.setAttribute('data-rs-export-skeleton', '');
    skeleton.setAttribute('role', 'status');
    skeleton.setAttribute('aria-live', 'polite');
    skeleton.setAttribute('aria-busy', 'false');
    skeleton.setAttribute('aria-label', 'Preparing 3D export');
    skeleton.hidden = true;
    skeleton.innerHTML = `
      <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:52%"></div>
      <div class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:84%"></div>
      <div class="cgs-rs-export-skeleton-label" data-rs-export-skeleton-label>Preparing export…</div>
    `;
    this.exportSkeletonEl = skeleton;
    this.exportSkeletonLabelEl = skeleton.querySelector('[data-rs-export-skeleton-label]');

    const pngBtn = document.createElement('button');
    pngBtn.type = 'button';
    pngBtn.className = 'cgs-rs-chip-btn';
    pngBtn.setAttribute('data-rs-export-png', '');
    pngBtn.setAttribute('data-cursor', 'pointer');
    pngBtn.setAttribute('data-tooltip', 'Publication figure at 300 or 450 DPI in Export');
    pngBtn.innerHTML = `${renderControlGlassIcon('export-png', 20)}<span>Figure PNG</span>`;
    pngBtn.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('cgs:open-export-studio', { detail: { mode: 'figure' } }));
    });

    const htmlBtn = document.createElement('button');
    htmlBtn.type = 'button';
    htmlBtn.className = 'cgs-rs-chip-btn';
    htmlBtn.setAttribute('data-rs-export-html', '');
    htmlBtn.setAttribute('data-cursor', 'pointer');
    htmlBtn.setAttribute('data-tooltip', 'Interactive 3D volume render in one HTML file that opens offline (gas cube, downsampled)');
    htmlBtn.innerHTML = `${renderControlGlassIcon('export-html', 20)}<span>Offline HTML</span>`;
    htmlBtn.addEventListener('click', () => {
      void this.exportOfflineHtml(htmlBtn, status);
    });

    grid.append(pngBtn, htmlBtn);

    const movieRow = document.createElement('div');
    movieRow.className = 'cgs-rs-star-item';
    const sizeSel = document.createElement('select');
    sizeSel.className = 'cgs-rs-input';
    sizeSel.setAttribute('data-rs-movie-size', '');
    sizeSel.setAttribute('data-cursor', 'pointer');
    sizeSel.setAttribute('aria-label', 'Movie frame size');
    sizeSel.setAttribute('data-tooltip', 'Movie frame size in pixels');
    const option = (label: string, value: string, selected = false) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = label;
      o.selected = selected;
      return o;
    };
    for (const sz of MOVIE_SIZES) sizeSel.appendChild(option(sz.id, sz.id));
    const fpsSel = document.createElement('select');
    fpsSel.className = 'cgs-rs-input';
    fpsSel.setAttribute('data-rs-movie-fps', '');
    fpsSel.setAttribute('data-cursor', 'pointer');
    fpsSel.setAttribute('aria-label', 'Movie frame rate');
    fpsSel.setAttribute('data-tooltip', 'Frames per second of the movie');
    for (const f of MOVIE_FPS) fpsSel.appendChild(option(`${f} fps`, String(f), f === 30));
    const movieBtn = document.createElement('button');
    movieBtn.type = 'button';
    movieBtn.className = 'cgs-rs-btn-sm cgs-rs-movie-btn';
    movieBtn.textContent = 'Render Movie';
    movieBtn.setAttribute('data-rs-movie-render', '');
    movieBtn.setAttribute('data-cursor', 'pointer');
    movieBtn.setAttribute(
      'data-tooltip',
      'Render the Camera Path frame by frame: PNG sequence, and MP4 when ffmpeg is installed',
    );
    movieBtn.addEventListener('click', () => {
      const sz = MOVIE_SIZES.find((m) => m.id === sizeSel.value) ?? MOVIE_SIZES[0];
      void this.renderMovie(movieBtn, status, sz.w, sz.h, Number(fpsSel.value));
    });
    movieRow.append(sizeSel, fpsSel, movieBtn);

    sec.append(grid, movieRow, skeleton, status);
    return sec;
  }

  /** c5: frame i of the path is rendered at t = i/fps by the 3D view and streamed to cgs-server (movie_api.rs). */
  private async renderMovie(btn: HTMLButtonElement, status: HTMLElement, w: number, h: number, fps: number): Promise<void> {
    if (this.disposed) return;
    if (this.movieBusy) {
      this.movieCancel = true;
      this.movieAbort?.abort();
      return;
    }
    const viewer = this.host.requestViewer?.bind(this.host);
    if (!viewer) {
      this.setExportStatus(status, 'Not available in this view', 'error');
      return;
    }
    const keys = this.getCameraKeys();
    if (keys.length < 2) {
      this.setExportStatus(status, 'Add two or more keys in Camera', 'error');
      return;
    }
    const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
    const n = frameCount(keys, safeFps);
    if (!Number.isFinite(n) || n < 1) {
      this.setExportStatus(status, 'Invalid camera path duration', 'error');
      return;
    }
    this.movieBusy = true;
    this.movieCancel = false;
    const abort = new AbortController();
    this.movieAbort = abort;
    btn.textContent = 'Cancel';
    if (btn.dataset) btn.dataset.cursor = 'pointer';
    btn.setAttribute?.('aria-busy', 'true');
    this.setExportActivity('movie', 'Rendering movie…');
    this.setExportSkeletonVisible(true, 'Initializing movie capture…');
    this.setExportStatus(status, 'Initializing movie capture…');
    const dropped = new Set<string>();
    const job = `movie-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const safeJob = encodeURIComponent(job);
    let jobUploaded = false;
    let apiBase = '';
    const errorOf = async (res: Response) => {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      return body?.error || `HTTP ${res.status}`;
    };
    const cleanupServerJob = async () => {
      if (!jobUploaded) return;
      jobUploaded = false;
      await fetch(`${apiBase}/api/movie/job?job=${safeJob}`, { method: 'DELETE' }).catch(() => {});
    };
    try {
      const [{ API_BASE }, { triggerBlobDownload }] = await Promise.all([
        import('../api/coreClient'),
        import('../lib/exportUtils'),
      ]);
      if (this.movieCancel || this.disposed) throw new Error('cancelled');
      apiBase = API_BASE;
      for (let i = 0; i < n; i++) {
        if (this.movieCancel || this.disposed) throw new Error('cancelled');
        const r = await viewer('cgs:movie-frame', { pose: poseAtFrame(keys, safeFps, i), width: w, height: h }, 120000);
        if (this.movieCancel || this.disposed) throw new Error('cancelled');
        if (!r) throw new Error('the 3D view did not answer');
        if (typeof r.error === 'string') throw new Error(r.error);
        if (!(r.png instanceof ArrayBuffer)) throw new Error('no frame data');
        if (Array.isArray(r.dropped)) for (const L of r.dropped) dropped.add(String(L));
        jobUploaded = true;
        const res = await fetch(`${API_BASE}/api/movie/frame?job=${safeJob}&index=${i}`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/png' },
          signal: abort.signal,
          body: r.png,
        });
        if (this.movieCancel || this.disposed) throw new Error('cancelled');
        if (!res.ok) throw new Error(await errorOf(res));
        if (i === 0) {
          this.setExportSkeletonVisible(false);
        }
        const frameLabel = `Frame ${i + 1} of ${n}`;
        this.setExportActivity('movie', frameLabel);
        this.setExportStatus(status, frameLabel);
      }
      if (this.movieCancel || this.disposed) throw new Error('cancelled');
      this.setExportSkeletonVisible(false);
      this.setExportActivity('movie', 'Encoding movie…');
      this.setExportStatus(status, 'Encoding');
      const fin = await fetch(`${API_BASE}/api/movie/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abort.signal,
        body: JSON.stringify({ job, fps: safeFps }),
      });
      if (this.movieCancel || this.disposed) throw new Error('cancelled');
      if (!fin.ok) throw new Error(await errorOf(fin));
      const out = (await fin.json()) as { dir: string; frames: number; ffmpeg: boolean; mp4: boolean; error?: string | null };
      if (!out || typeof out !== 'object' || !Number.isFinite(out.frames)) {
        throw new Error('invalid server response');
      }
      if (out.frames !== n) throw new Error(`the server holds ${out.frames} of ${n} frames`);
      const budget = dropped.size ? `; GPU budget skipped ${[...dropped].join(', ')}` : '';
      if (out.mp4) {
        const mp4 = await fetch(`${API_BASE}/api/movie/mp4?job=${safeJob}`, { signal: abort.signal });
        if (this.movieCancel || this.disposed) throw new Error('cancelled');
        if (!mp4.ok) throw new Error(await errorOf(mp4));
        triggerBlobDownload(await mp4.blob(), `halosight-${job}.mp4`, 5000);
        await cleanupServerJob();
        if (!this.disposed) this.setExportStatus(status, `Saved MP4, ${out.frames} frames${budget}`, 'ok');
      } else if (!out.ffmpeg) {
        if (!this.disposed) this.setExportStatus(status, `${out.frames} PNG frames in ${out.dir} (no ffmpeg for MP4)${budget}`, 'ok');
      } else {
        if (!this.disposed) this.setExportStatus(status, `${out.frames} PNG frames in ${out.dir}; ffmpeg failed: ${out.error ?? 'unknown'}${budget}`, 'error');
      }
    } catch (err) {
      await cleanupServerJob();
      if (!this.disposed) {
        const msg = this.movieCancel && err instanceof Error && err.name === 'AbortError'
          ? 'cancelled'
          : (err instanceof Error ? err.message : String(err));
        this.setExportStatus(status, `Movie stopped: ${msg}`, 'error');
      }
    } finally {
      if (this.movieAbort === abort) {
        this.movieAbort = null;
      }
      await viewer('cgs:movie-end', {}, 5000).catch(() => {});
      this.movieBusy = false;
      if (!this.disposed) {
        btn.textContent = 'Render Movie';
        if (btn.dataset) btn.dataset.cursor = 'pointer';
        btn.removeAttribute?.('aria-busy');
        this.setExportSkeletonVisible(false);
        this.setExportActivity('movie', null);
      }
    }
  }

  private async exportOfflineHtml(btn: HTMLButtonElement, status: HTMLElement): Promise<void> {
    if (this.disposed) return;
    if (!this.host.requestExportCube) {
      this.setExportStatus(status, 'Not available in this view', 'error');
      return;
    }
    btn.disabled = true;
    if (btn.dataset) btn.dataset.cursor = 'wait';
    btn.setAttribute?.('aria-busy', 'true');
    this.setExportActivity('offline-html', 'Preparing Offline HTML…');
    this.setExportSkeletonVisible(true, 'Preparing offline 3D HTML…');
    this.setExportStatus(status, 'Preparing');
    try {
      const [{ parseExportCube, buildOfflineVolumeHtml, offlineVolumeFilename }, { triggerBlobDownload }] =
        await Promise.all([import('../lib/offlineVolumeHtml'), import('../lib/exportUtils')]);
      if (this.disposed) return;
      const rawCube = await this.host.requestExportCube();
      if (this.disposed) return;
      const cube = parseExportCube(rawCube);
      if (typeof cube === 'string') {
        this.setExportStatus(status, cube, 'error');
        return;
      }
      const name = offlineVolumeFilename(cube);
      const html = buildOfflineVolumeHtml(cube);
      if (this.disposed) return;
      triggerBlobDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), name, 5000);
      this.setExportStatus(status, `Saved ${name}`, 'ok');
    } catch (err) {
      if (this.disposed) return;
      this.setExportStatus(status, `Export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      if (!this.disposed) {
        btn.disabled = false;
        if (btn.dataset) btn.dataset.cursor = 'pointer';
        btn.removeAttribute?.('aria-busy');
        this.setExportSkeletonVisible(false);
        this.setExportActivity('offline-html', null);
      }
    }
  }

  private renderStarredList(): void {
    this.starListEl.textContent = '';
    if (this.starredPresets.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cgs-rs-star-empty';
      empty.textContent = 'No starred looks saved yet.';
      this.starListEl.appendChild(empty);
      return;
    }
    for (const rec of this.starredPresets) {
      const row = document.createElement('div');
      row.className = 'cgs-rs-star-item';
      row.setAttribute('data-rs-star-id', rec.id);

      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'cgs-rs-chip-btn cgs-rs-star-restore';
      restoreBtn.setAttribute('data-rs-star-restore', rec.id);
      restoreBtn.setAttribute('data-tooltip', `Restore starred look ${rec.name}`);
      restoreBtn.innerHTML = renderShellGlassIcon('star-filled', 14);
      const nameSpan = document.createElement('span');
      nameSpan.textContent = rec.name;
      restoreBtn.appendChild(nameSpan);
      restoreBtn.addEventListener('click', () => this.restoreStarredPreset(rec.id));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'cgs-rs-icon-btn';
      delBtn.setAttribute('data-rs-star-delete', rec.id);
      delBtn.setAttribute('aria-label', `Delete starred look ${rec.name}`);
      delBtn.setAttribute('data-tooltip', `Delete ${rec.name}`);
      delBtn.innerHTML =
        '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
      delBtn.addEventListener('click', () => this.deleteStarredPreset(rec.id));

      row.append(restoreBtn, delBtn);
      this.starListEl.appendChild(row);
    }
  }

  private setSliderDom(id: string, value: number, format: (v: number) => string): void {
    const input = this.panelEl.querySelector<HTMLInputElement>(`[data-rs-control="${id}"]`);
    const out = this.panelEl.querySelector<HTMLElement>(`[data-rs-output="${id}"]`);
    if (input) input.value = String(value);
    if (out) out.textContent = format(value);
  }

  private setToggleDom(id: string, checked: boolean): void {
    const btn = this.panelEl.querySelector<HTMLButtonElement>(`[data-rs-toggle-ctrl="${id}"]`);
    if (btn) btn.setAttribute('aria-checked', String(checked));
  }

  private markSegmented(id: string, value: string): void {
    const grp = this.panelEl.querySelector(`[data-rs-seg="${id}"]`);
    if (!grp) return;
    grp.querySelectorAll<HTMLButtonElement>('[data-rs-seg-val]').forEach((btn) => {
      const act = btn.getAttribute('data-rs-seg-val') === value;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
  }

  private syncColormapDom(): void {
    this.panelEl.querySelectorAll<HTMLButtonElement>('[data-rs-cmap]').forEach((btn) => {
      const act = btn.getAttribute('data-rs-cmap') === this.state.volume.colormap;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
  }

  private syncCameraBookmarksDom(): void {
    this.panelEl.querySelectorAll<HTMLButtonElement>('[data-rs-cam-bookmark]').forEach((btn) => {
      const act = btn.getAttribute('data-rs-cam-bookmark') === this.state.camera.bookmark;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
  }

  private syncClipDom(): void {
    const fmt = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
    this.setSliderDom('clip-xmin', this.state.clip.xMin, fmt);
    this.setSliderDom('clip-xmax', this.state.clip.xMax, fmt);
    this.setSliderDom('clip-ymin', this.state.clip.yMin, fmt);
    this.setSliderDom('clip-ymax', this.state.clip.yMax, fmt);
    this.setSliderDom('clip-zmin', this.state.clip.zMin, fmt);
    this.setSliderDom('clip-zmax', this.state.clip.zMax, fmt);
  }

  private syncProPresetsDom(): void {
    this.panelEl.querySelectorAll<HTMLButtonElement>('[data-rs-pro-preset]').forEach((btn) => {
      const act = btn.getAttribute('data-rs-pro-preset') === this.activePresetId;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
  }

  private syncRenderEngineDom(): void {
    const { engineMode, radiativeTransfer } = this.state.renderEngine;
    this.markSegmented('render-engine-mode', engineMode);
    this.markSegmented('splat-rt-mode', radiativeTransfer);
    const rtWrap = this.panelEl.querySelector<HTMLElement>('[data-rs-rt-submode-wrap]');
    if (rtWrap) {
      const usesSplats = engineMode === 'astro-3dgs' || engineMode === 'hybrid-volume-3dgs';
      rtWrap.dataset.splatActive = String(usesSplats);
    }
  }

  private syncTf2dDom(): void {
    const activeId = this.state.volume.transferFunction2dPreset;
    this.panelEl.querySelectorAll<HTMLButtonElement>('[data-rs-tf2d-preset]').forEach((btn) => {
      const act = btn.getAttribute('data-rs-tf2d-preset') === activeId;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
    if (this.tf2dClearBtn) {
      this.tf2dClearBtn.disabled = activeId === null;
      this.tf2dClearBtn.setAttribute('aria-pressed', String(activeId === null));
    }
    if (this.tf2dMetaEl) {
      if (this.activeTf2dConfig && this.activeTf2dLut) {
        const rawGrad = this.activeTf2dConfig.shading?.gradientEmphasis;
        const grad = Number.isFinite(rawGrad) ? rawGrad.toFixed(2) : '0.00';
        const vBins = Number.isFinite(this.activeTf2dLut.valueBins) ? this.activeTf2dLut.valueBins : 0;
        const gBins = Number.isFinite(this.activeTf2dLut.gradientBins) ? this.activeTf2dLut.gradientBins : 0;
        const dims = `${vBins}x${gBins}`;
        this.tf2dMetaEl.innerHTML = `<span>Grad ${grad}x</span><span>LUT ${dims}</span>`;
      } else {
        this.tf2dMetaEl.innerHTML = '<span>Mode 1D curve</span><span>2D LUT off</span>';
      }
    }
  }

  private syncControlsFromState(): void {
    const { volume, stars, camera, postfx, overlays } = this.state;

    // Render Engine Mode & Radiative Transfer
    this.syncRenderEngineDom();

    // Volume
    this.setSliderDom('vol-opacity', volume.opacity, (v) => v.toFixed(2));
    this.setSliderDom('vol-gamma', volume.gamma, (v) => v.toFixed(2));
    this.setSliderDom('vol-floor', volume.densityFloor, (v) => v.toFixed(1));
    this.setSliderDom('vol-ceil', volume.densityCeiling, (v) => v.toFixed(1));
    this.syncTfHistogramDom();
    this.syncTf2dDom();
    this.syncColormapDom();
    this.markSegmented('vol-scale', volume.scaleMode);
    this.markSegmented('vol-quality', volume.quality);
    this.setToggleDom('vol-iso-on', volume.isoEnabled);
    this.setSliderDom('vol-iso-thresh', volume.isoThreshold, (v) => v.toFixed(2));

    // Stars & Dust
    this.setToggleDom('stars-visible', stars.starsVisible);
    this.setSliderDom('stars-size', stars.pointSize, (v) => `${v.toFixed(1)}x`);
    this.setSliderDom('stars-crisp', stars.crispness, (v) => v.toFixed(2));
    this.setSliderDom('stars-bright', stars.brightness, (v) => `${v.toFixed(2)}x`);
    this.setSliderDom('stars-blend', stars.gasStarsBlend, (v) => `${Math.round(v * 100)}%`);
    this.setToggleDom('dust-visible', stars.dustVisible);
    this.setSliderDom('dust-strength', stars.dustStrength, (v) => `${v.toFixed(2)}x`);
    this.markSegmented('dust-law', stars.dustLaw);

    // Camera
    this.setToggleDom('cam-orbit', camera.autoOrbit);
    this.setSliderDom('cam-speed', camera.orbitSpeed, (v) => `${Math.round(v)} deg/s`);
    this.setToggleDom('cam-reverse', camera.orbitReverse);
    this.setToggleDom('cam-turntable', camera.turntableSweep);
    this.setSliderDom('cam-fov', camera.fov, (v) => `${Math.round(v)} deg`);
    this.markSegmented('cam-proj', camera.projection);
    this.syncCameraBookmarksDom();

    // Post-FX
    this.setSliderDom('fx-exposure', postfx.exposure, (v) => v.toFixed(2));
    this.setSliderDom('fx-contrast', postfx.contrast, (v) => v.toFixed(2));
    this.setSliderDom('fx-saturation', postfx.saturation, (v) => v.toFixed(2));
    this.markSegmented('fx-tonemap', postfx.toneMapping);
    this.setSliderDom('fx-bloom-str', postfx.bloomStrength, (v) => v.toFixed(2));
    this.setSliderDom('fx-bloom-thr', postfx.bloomThreshold, (v) => v.toFixed(2));
    this.setSliderDom('fx-vignette', postfx.vignette, (v) => `${Math.round(v * 100)}%`);
    this.markSegmented('fx-backdrop', postfx.backdrop);

    // Slice & Overlays
    this.syncClipDom();
    this.setToggleDom('ov-virial', overlays.showVirialSphere);
    this.setToggleDom('ov-triad', overlays.showTriad);
    this.setToggleDom('ov-scale', overlays.showScaleBar);
    this.setToggleDom('ov-sightlines', overlays.showSightlines);
    this.setToggleDom('ov-rings', overlays.showImpactRings);
    this.setToggleDom('ov-velvec', overlays.showVelocityVectors);

    // Pro Presets
    this.syncProPresetsDom();
  }
}
