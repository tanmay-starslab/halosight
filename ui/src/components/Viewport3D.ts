import { readDisplayPrefs, writeDisplayPrefs } from '../state/displayPrefs';
import {
  API_BASE,
  fetchHostedCatalog,
  isPreferLocalOfflinePacksEnabled,
  selectHostedSightlineEntry,
  toServerAssetUrl,
  type HostedSightlineEntry,
  unitToKpcFactor,
} from '../api/coreClient';
import { resolveViewportExpectedOrigin } from '../lib/mainLifecycleGuards';
import { setInlineParts } from '../lib/inlineParts';
import { lockGlobalCursor, resolve3DCursor, setElementCursor } from '../lib/cursorState';
import {
  CAMERA_FLY_TO_DURATION_MS,
  CameraHistory,
  DEFAULT_CAMERA_HISTORY_LIMIT,
  DEFAULT_INTERACTIVE_DPR_CAP,
  DEFAULT_INTERACTIVE_DPR_SETTLE_MS,
  InteractiveDprController,
  cameraSnapshotEquals,
  computeInteractiveDprDirective,
  interpolateCameraSnapshot,
  resolveCameraHistoryShortcut,
  type CameraSnapshot,
} from '../lib/cameraHistory';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { hasHostedVizPack, hostedIonModel, publishesGasCells } from '../lib/hostedVizCube';
import { type CapturedView, readCapturedView } from '../lib/capturedView';
import { ION_CUBE_NOTE, ionModelLabel, ionModelNote } from '../lib/ionCubeModel';
import { isIon2DField } from '../lib/fitsWorkspaceSync';
import { CAST_LINE_EVENT, castLineFor, customRaySupport, isRaySlider, validateCustomRay, type CustomRayCells, type CustomRayRequest } from '../lib/customRays';
import type {
  HandsFreeBridgeController,
  HandsFreeConfig,
  IncomingHandsFreeMessage,
} from '../lib/handsFreeBridge';
import { settingsStore } from '../state/settings';
import { setGovernorSource, setGpuTierInfo, setWebGpuInfo } from '../lib/gpuTierInfo';
import { scaleHasMass } from '../lib/objectFilter';
import { store } from '../state/store';
import { workspaceRouter } from '../state/workspaceRouter';
import type { CosmicObject, LayerState, StudioState, ThemeMode } from '../types';
import { layerSyncPlan, takeLayerResync } from '../lib/layerSync';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import {
  gateControl,
  publishView3dRules,
  starLayerBackSync,
  type View3dRules,
  type View3dRulesMessage,
  type View3dView,
} from '../lib/controlGate';
import {
  AdaptiveFpsGovernor,
  probeBrowserDeviceCapabilities,
  probeWebGpuAdapter,
  type AdaptiveQualityDirective,
} from '../lib/adaptiveFpsGovernor';
import type {
  AstroRenderEngineMode,
  RenderStudioPanel,
  RenderStudioCameraState,
  RenderStudioClipState,
  RenderStudioPostFxState,
  RenderStudioState,
  SplatRadiativeTransferMode,
  SplatRenderModeConfig,
  RenderStudioTransferFunction2DPayload,
} from './RenderStudioPanel';
import {
  applyTransferFunction2DPresetToState,
  type TransferFunction2DPresetId,
} from '../lib/transferFunction2d';

export type { AstroRenderEngineMode, SplatRadiativeTransferMode, SplatRenderModeConfig };

function isLocalHdf5Object(obj: CosmicObject): boolean {
  return Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
}

const RAPID_SWITCH_DEBOUNCE_MS = 55;

type Viewport3DEmptyReason = 'no-webgl' | 'no-data' | 'dependency-error' | 'no-server';
const CAM_PRESET_STYLE_ID = 'cgs-viewport-cam-preset-styles';
const RENDER_STUDIO_TOGGLE_STYLE_ID = 'cgs-render-studio-toggle-styles';
const LOD_HUD_STYLE_ID = 'cgs-viewport-lod-hud-styles';

function ensureLodHudStyles(): void {
  if (typeof document === 'undefined' || !document.head || document.getElementById(LOD_HUD_STYLE_ID)) {
    return;
  }
  const style = document.createElement('style');
  style.id = LOD_HUD_STYLE_ID;
  style.textContent = `
.cgs-hud-status-lane {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 17;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: min(320px, calc(100% - 340px));
  pointer-events: none;
}
.cgs-hud-status-lane.cgs-hud-lane-compact .cgs-lod-hud {
  display: none;
}
.cgs-lod-hud {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 24px;
  max-width: 100%;
  padding: 0 10px;
  border-radius: 8px;
  background: var(--bg-glass-strong, rgba(16, 20, 28, 0.84));
  backdrop-filter: var(--glass-blur, blur(10px));
  -webkit-backdrop-filter: var(--glass-blur, blur(10px));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  color: var(--text-primary, rgba(236, 240, 246, 0.92));
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: auto;
  transition: opacity 280ms ease, border-color 180ms ease;
}
[data-theme="light"] .cgs-lod-hud {
  background: rgba(250, 250, 248, 0.92);
  border-color: rgba(24, 24, 27, 0.14);
  color: #18181b;
}
.cgs-lod-hud[hidden] {
  display: none !important;
}
.cgs-lod-hud[data-settled="true"] {
  opacity: 0.88;
}
.cgs-lod-hud[data-settled="true"]:hover {
  opacity: 0.96;
}
.cgs-lod-hud-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #d9a441;
  flex-shrink: 0;
}
.cgs-lod-hud[data-stage="full_256"] .cgs-lod-hud-dot {
  background: #4ade80;
}
.cgs-lod-hud[data-stage="partial"] .cgs-lod-hud-dot {
  background: #94a3b8;
}
.cgs-lod-hud-bar {
  width: 34px;
  height: 3px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
  flex-shrink: 0;
}
.cgs-lod-hud-bar > i {
  display: block;
  height: 100%;
  width: 12%;
  background: #d9a441;
  border-radius: 99px;
  transition: width 180ms ease;
}
.cgs-lod-hud[data-settled="true"] .cgs-lod-hud-bar {
  display: none;
}
`;
  document.head.appendChild(style);
}

function ensureRenderStudioToggleStyles(): void {
  if (typeof document === 'undefined' || !document.head || document.getElementById(RENDER_STUDIO_TOGGLE_STYLE_ID)) {
    return;
  }
  const style = document.createElement('style');
  style.id = RENDER_STUDIO_TOGGLE_STYLE_ID;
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
@media (max-height: 560px) {
  .cgs-rs-root {
    bottom: clamp(12px, 14vh, 168px);
  }
}
`;
  document.head.appendChild(style);
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export type CameraPreset =
  | 'face-on'
  | 'edge-on'
  | 'iso'
  | 'reset'
  | 'zoom-core'
  | 'virial-r200c'
  | 'wide-halo';
export type CameraStepCommand =
  | { kind: 'orbit'; dAzimuthDeg: number; dElevationDeg: number }
  | { kind: 'pan'; dx: number; dy: number }
  | { kind: 'zoom'; factor: number };

export const CAMERA_ORBIT_STEP_DEG = 10;
export const CAMERA_PAN_STEP_FRAC = 0.12;
export const CAMERA_ZOOM_IN_FACTOR = 0.85;
export const CAMERA_ZOOM_OUT_FACTOR = 1.18;

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (
    typeof el.closest === 'function' &&
    Boolean(el.closest('input, textarea, select, [contenteditable="true"]'))
  ) {
    return true;
  }
  return false;
}

/**
 * WCAG 2.2 SC 2.5.7 (Dragging Movements): map keyboard gestures to discrete
 * 3D camera orbit, pan, and zoom steps when the 3D viewport is focused.
 */
export function resolveViewportCameraKeyStep(ev: {
  key: string;
  code?: string;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}): CameraStepCommand | null {
  if (ev.altKey || ev.ctrlKey || ev.metaKey) return null;
  const { key, code, shiftKey } = ev;
  if (key === 'ArrowLeft') {
    return shiftKey
      ? { kind: 'pan', dx: -CAMERA_PAN_STEP_FRAC, dy: 0 }
      : { kind: 'orbit', dAzimuthDeg: -CAMERA_ORBIT_STEP_DEG, dElevationDeg: 0 };
  }
  if (key === 'ArrowRight') {
    return shiftKey
      ? { kind: 'pan', dx: CAMERA_PAN_STEP_FRAC, dy: 0 }
      : { kind: 'orbit', dAzimuthDeg: CAMERA_ORBIT_STEP_DEG, dElevationDeg: 0 };
  }
  if (key === 'ArrowUp') {
    return shiftKey
      ? { kind: 'pan', dx: 0, dy: CAMERA_PAN_STEP_FRAC }
      : { kind: 'orbit', dAzimuthDeg: 0, dElevationDeg: CAMERA_ORBIT_STEP_DEG };
  }
  if (key === 'ArrowDown') {
    return shiftKey
      ? { kind: 'pan', dx: 0, dy: -CAMERA_PAN_STEP_FRAC }
      : { kind: 'orbit', dAzimuthDeg: 0, dElevationDeg: -CAMERA_ORBIT_STEP_DEG };
  }
  if (key === '+' || key === '=' || code === 'NumpadAdd') {
    return { kind: 'zoom', factor: CAMERA_ZOOM_IN_FACTOR };
  }
  if (key === '-' || key === '_' || code === 'NumpadSubtract') {
    return { kind: 'zoom', factor: CAMERA_ZOOM_OUT_FACTOR };
  }
  return null;
}
export type ExplorerLayerId =
  | 'density'
  | 'temperature'
  | 'starlight'
  | 'metals'
  | 'velocity'
  | 'magnetic';
export type RenderMode = 'clipmap' | 'voronoi' | 'slice';
export type ProjectionMode = 'persp' | 'ortho';
export type PartTypeLayer = 'dm' | 'smbh';

export interface ViewportCameraState {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  fov: number;
  projection: ProjectionMode;
  orthoZoom?: number;
  orthoTop?: number;
}

export interface ViewportCameraPoseInput {
  position?: [number, number, number];
  target?: [number, number, number];
  up?: [number, number, number];
  fov?: number;
  projection?: ProjectionMode;
  orthoZoom?: number;
  orthoTop?: number;
  azimuthDeg?: number;
  elevationDeg?: number;
  zoomKpc?: number;
  distance?: number;
  autoOrbit?: boolean;
}

function toFiniteNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim().length > 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function finiteOr(v: unknown, fallback: number): number {
  const n = toFiniteNumber(v);
  return n !== null ? n : fallback;
}

export function sanitizeViewportCameraState(raw: unknown): ViewportCameraState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const isVec3 = (v: unknown): v is [number, number, number] =>
    Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
  if (!isVec3(r.position) || !isVec3(r.target) || !isVec3(r.up)) return null;
  const dx = r.position[0] - r.target[0];
  const dy = r.position[1] - r.target[1];
  const dz = r.position[2] - r.target[2];
  const dist = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(dist) || dist <= 1e-9) return null;
  const upNorm = Math.hypot(r.up[0], r.up[1], r.up[2]);
  if (!Number.isFinite(upNorm) || upNorm <= 1e-9) return null;
  const rawFov = toFiniteNumber(r.fov);
  const fov = rawFov !== null ? Math.max(15, Math.min(90, rawFov)) : 22;
  const projection: ProjectionMode = r.projection === 'ortho' ? 'ortho' : 'persp';
  const out: ViewportCameraState = {
    position: [r.position[0], r.position[1], r.position[2]],
    target: [r.target[0], r.target[1], r.target[2]],
    up: [r.up[0], r.up[1], r.up[2]],
    fov,
    projection,
  };
  if (typeof r.orthoZoom === 'number' && Number.isFinite(r.orthoZoom) && r.orthoZoom > 0) {
    out.orthoZoom = Math.max(0.05, Math.min(200, r.orthoZoom));
  }
  if (typeof r.orthoTop === 'number' && Number.isFinite(r.orthoTop) && r.orthoTop > 0) {
    out.orthoTop = r.orthoTop;
  }
  return out;
}

export interface DepthBounds {
  startFrac: number;
  endFrac: number;
}

export interface StarRenderConfig {
  on?: boolean;
  dust?: boolean;
  dustLaw?: string;
  dustStrength?: number;
  mix?: number;
  gasMix?: number;
  mu0?: number;
  Q?: number;
  sat?: number;
  crispness?: number;
  pointSize?: number;
  bloomStrength?: number;
}

export interface ColorbarAutoRangeOptions {
  auto?: boolean;
  sigmaClip?: boolean;
  smooth?: boolean;
  snap?: boolean;
}

export interface RoiPixelStats {
  sampleCount: number;
  nonBgCount: number;
  min: number;
  max: number;
  mean: number;
  std: number;
  p16: number;
  p50: number;
  p84: number;
  sigmaClipMean: number;
  sigmaClipStd: number;
  bins: number[];
  fieldLo: number;
  fieldHi: number;
  fieldMean: number;
  fieldP50: number;
  fieldP16: number;
  fieldP84: number;
}

export interface RoiSelectionResult {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  nx0: number;
  ny0: number;
  nx1: number;
  ny1: number;
  widthKpc?: number;
  heightKpc?: number;
  depthBounds?: [number, number];
  projection?: ProjectionMode;
  fov?: number;
  field?: string;
  mode?: string;
  stats?: RoiPixelStats;
}

export interface RayPickResult {
  nx: number;
  ny: number;
  rFrac: number;
  paDeg: number;
}

export interface VelocityHighlightDetail {
  v_kms?: number | null;
  ion?: string | null;
  logN?: number | null;
  ew_mA?: number | null;
  active?: boolean;
  pinned?: boolean;
  clear?: boolean;
  band?: string | null;
  velWindow?: number | null;
  t?: number | null;
}

export interface DopplerRayParcel {
  s_frac: number;
  v_los_kms: number;
  log_nh: number;
  log_t?: number;
  weight: number;
}

export interface DopplerRayProfile {
  parcels: DopplerRayParcel[];
  /** Ends of the ray that was cast [kpc, gas cell axes]; the parcels lie on it. */
  p0: [number, number, number];
  p1: [number, number, number];
  sightlineId?: string | null;
  source?: string;
  vMaxKms?: number;
}

export interface AdaptiveLodBrick3D {
  node_id: number;
  depth: number;
  center_kpc: [number, number, number];
  half_size_kpc: number;
  gradient_score: number;
  peak_val: number;
  is_hotspot: boolean;
}

export interface AdaptiveLodViewportState {
  wireframeEnabled: boolean;
  progressiveStreaming: boolean;
  refinementMode: 'simulation_driven' | 'origin_pinned';
  field?: string;
  maxDepth?: number;
  brickSize?: number;
  vramBudgetMb: number;
  beerLambertStepRefKpc: number;
  domainCenterKpc?: [number, number, number];
  domainHalfSizeKpc: number;
  bricks: AdaptiveLodBrick3D[];
  focusHotspot?: {
    node_id: number;
    center_kpc: [number, number, number];
    half_size_kpc: number;
    label: string;
  } | null;
}

function ensureCameraPresetStyles(): void {
  if (typeof document === 'undefined' || !document.head || document.getElementById(CAM_PRESET_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = CAM_PRESET_STYLE_ID;
  style.textContent = `
.cgs-cam-preset-pill {
  position: absolute;
  left: 12px;
  top: 240px;
  z-index: 15;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  width: 44px;
  box-sizing: border-box;
  gap: 2px;
  padding: 4px;
  border-radius: 11px;
  background: rgba(14, 14, 17, 0.78);
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10), 0 8px 24px rgba(0, 0, 0, 0.44);
  pointer-events: auto;
  transition: opacity 160ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
[data-theme="light"] .cgs-cam-preset-pill {
  background: rgba(250, 250, 248, 0.86);
  border-color: rgba(24, 24, 27, 0.13);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.92), 0 8px 22px rgba(24, 24, 27, 0.14);
}
.cgs-cam-preset-pill[hidden] {
  display: none !important;
}
.cgs-cam-preset-pill.drawer-narrow-hidden {
  opacity: 0;
  pointer-events: none;
  transform: translateY(-4px);
}
.cgs-v3d-empty-state {
  position: absolute;
  inset: 0;
  z-index: 19;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  box-sizing: border-box;
  background: var(--bg-canvas);
}
.cgs-v3d-empty-state[hidden] {
  display: none !important;
}
.cgs-v3d-empty-card {
  max-width: 360px;
  width: 100%;
  padding: 18px 20px;
  border-radius: 12px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface-1);
  color: var(--text-primary);
  font-family: var(--font-sans);
}
.cgs-v3d-empty-title {
  margin: 0 0 6px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.cgs-v3d-empty-body {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--text-secondary);
}
.cgs-v3d-empty-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}
.cgs-v3d-empty-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface-2);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.cgs-v3d-empty-btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}
.cgs-v3d-empty-btn:focus-visible {
  outline: 2px solid var(--accent-border, var(--gold));
  outline-offset: 2px;
}
.cgs-cam-preset-btn {
  appearance: none;
  height: 24px;
  width: 100%;
  padding: 0;
  box-sizing: border-box;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: #d4d4d8;
  font-family: var(--font-sans);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  letter-spacing: 0.005em;
  white-space: nowrap;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    background-color 140ms ease,
    color 140ms ease,
    border-color 140ms ease,
    transform 100ms ease;
}
[data-theme="light"] .cgs-cam-preset-btn {
  color: #3f3f46;
}
.cgs-cam-preset-btn:hover {
  background: rgba(255, 255, 255, 0.09);
  color: #f4f4f5;
}
[data-theme="light"] .cgs-cam-preset-btn:hover {
  background: rgba(24, 24, 27, 0.06);
  color: #18181b;
}
.cgs-cam-preset-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
  background: transparent;
}
.cgs-cam-preset-btn:active {
  transform: scale(0.96);
}
.cgs-cam-preset-btn.active {
  background: rgba(217, 164, 65, 0.18);
  border-color: rgba(217, 164, 65, 0.44);
  color: #e8c373;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
[data-theme="light"] .cgs-cam-preset-btn.active {
  background: rgba(184, 132, 32, 0.14);
  border-color: rgba(184, 132, 32, 0.42);
  color: #8c6212;
}
.cgs-cam-preset-btn:focus-visible {
  outline: 2px solid rgba(217, 164, 65, 0.80);
  outline-offset: 2px;
}
[data-theme="light"] .cgs-cam-preset-btn:focus-visible {
  outline-color: rgba(154, 101, 8, 0.80);
}
.cgs-cam-preset-sep {
  width: 22px;
  height: 1px;
  background: rgba(255, 255, 255, 0.12);
  margin: 2px auto;
  flex-shrink: 0;
}
[data-theme="light"] .cgs-cam-preset-sep {
  background: rgba(24, 24, 27, 0.12);
}
.cgs-cam-history-row {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  width: 100%;
}
.cgs-cam-history-btn {
  width: 100%;
  min-width: 24px;
  height: 24px;
  font-size: 12px;
  line-height: 1;
}
.cgs-brightness-popover {
  position: absolute;
  left: calc(100% + 8px);
  bottom: 0;
  width: 224px;
  padding: 10px 12px;
  border-radius: 11px;
  background: rgba(18, 19, 23, 0.94);
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10), 0 12px 28px rgba(0, 0, 0, 0.52);
  color: #f4f4f5;
  font-family: var(--font-sans);
  font-size: 11.5px;
  z-index: 25;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cgs-brightness-popover[hidden] {
  display: none !important;
}
[data-theme="light"] .cgs-brightness-popover {
  background: rgba(252, 252, 250, 0.96);
  border-color: rgba(24, 24, 27, 0.16);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.96), 0 12px 26px rgba(24, 24, 27, 0.16);
  color: #18181b;
}
.cgs-brightness-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-weight: 600;
  font-size: 11px;
  letter-spacing: 0.02em;
}
.cgs-brightness-reset-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: inherit;
  border-radius: 6px;
  padding: 2px 7px;
  min-height: 24px;
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
}
[data-theme="light"] .cgs-brightness-reset-btn {
  border-color: rgba(24, 24, 27, 0.18);
  background: rgba(24, 24, 27, 0.05);
}
.cgs-brightness-reset-btn:hover {
  background: rgba(255, 255, 255, 0.12);
}
[data-theme="light"] .cgs-brightness-reset-btn:hover {
  background: rgba(24, 24, 27, 0.10);
}
.cgs-brightness-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.cgs-brightness-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
}
.cgs-brightness-val {
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  opacity: 0.88;
}
.cgs-brightness-range {
  width: 100%;
  accent-color: var(--accent, #60a5fa);
  cursor: pointer;
  margin: 0;
}
.v3d-stale-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0.45;
  pointer-events: none;
  z-index: 12;
  transition: opacity 180ms ease;
}
.v3d-loading-chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 26px;
  padding: 0 10px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-glass-strong, rgba(14, 14, 17, 0.86));
  backdrop-filter: blur(16px) saturate(150%);
  -webkit-backdrop-filter: blur(16px) saturate(150%);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  color: var(--text-primary, #e4e4e7);
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 500;
  pointer-events: none;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.36);
}
.v3d-loading-chip::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    110deg,
    transparent 20%,
    rgba(255, 255, 255, 0.11) 48%,
    transparent 76%
  );
  transform: translateX(-120%);
  animation: v3dChipShimmer 1.7s ease-in-out infinite;
  pointer-events: none;
}
.v3d-loading-chip[hidden] {
  display: none !important;
}
[data-theme="light"] .v3d-loading-chip {
  background: rgba(250, 250, 248, 0.90);
  border-color: rgba(24, 24, 27, 0.14);
  color: #27272a;
  box-shadow: 0 6px 18px rgba(24, 24, 27, 0.12);
}
[data-theme="light"] .v3d-loading-chip::before {
  background: linear-gradient(
    110deg,
    transparent 20%,
    rgba(180, 83, 9, 0.11) 48%,
    transparent 76%
  );
}
.v3d-loading-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #d9a441;
  animation: v3dPulseDot 1.1s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .v3d-loading-dot,
  .v3d-loading-chip::before { animation: none; }
}
@keyframes v3dChipShimmer {
  0% { transform: translateX(-120%); }
  100% { transform: translateX(140%); }
}
@keyframes v3dPulseDot {
  0%, 100% { opacity: 0.35; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1.1); }
}
`;
  document.head.appendChild(style);
}

/**
 * Unified single-workspace 3D stage backed by `/portals/unified3d/index.html`
 * (`viewer3d.js` + `raymarch.js` + `tf.js` + `tfeditor.js` + `colormaps.js` +
 * `headctl.js` + `temet.js` + `cloudy_emissivity.js`).
 *
 * - Hosted 945 catalog objects stream real 5-level 256^3 HF cubes via `/api/hf-cache` SSD proxy.
 * - Local HDF5 snapshots stream live 5-level Rust cubes via `/api/local-viz/`.
 * - Uses monotonic `activeLoadId` + outgoing `cgs-cancel-load` disposal + 55 ms switch coalescing
 *   for zero race conditions or WebGL context leaks during rapid scale/object switching.
 * - Bridges `window` `cgs:highlight-velocity` events to `cgs-highlight-velocity` postMessages
 *   for linked 3D ray-parcel callout markers & sightline emphasis.
 */
export class Viewport3D {
  readonly el: HTMLElement;
  private iframe: HTMLIFrameElement | null = null;
  private mountedKey = '';
  private activeLoadId = 0;
  private iframeReady = false;
  /** Last `cgs:lod-stage` of this load; `instant_prior` is a stand-in shape, not the object's gas. */
  private lodStage: string | null = null;
  private readonly readyWaiters = new Set<(ok: boolean) => void>();
  private reloadTimer: number | null = null;
  private ignoreNextRaySync = false;
  private ignoreNextOrbitSync = false;
  private pendingVelocityHighlight: Record<string, unknown> | null = null;
  private pendingCameraPreset: CameraPreset | null = null;
  private pendingExplorerLayer: ExplorerLayerId | null = null;
  private pendingStarRender: StarRenderConfig | null = null;
  private pendingSpecies: string | null = null;
  private pendingDepthBounds: DepthBounds | null = null;
  private pendingProjection: { mode: ProjectionMode; fov?: number } | null = null;
  private pendingFov: number | null = null;
  private lastKnownCameraPose: ViewportCameraState | null = null;
  private pendingCameraPose: ViewportCameraPoseInput | null = null;
  private pendingColorbarAutoRange: ColorbarAutoRangeOptions | null = null;
  private pendingRoiMode: boolean | null = null;
  private pendingPartTypeLayers = new Map<PartTypeLayer, boolean>();
  private pendingDopplerRayProfile: DopplerRayProfile | null = null;
  private dopplerRayEnabled = false;
  private pendingDopplerRayEnabled: boolean | null = null;
  private pendingLocalSurvey: { entries: HostedSightlineEntry[]; activeId: string | null } | null = null;
  private pendingSubsetMask: Record<string, unknown> | null = null;
  private pendingAdaptiveLod: AdaptiveLodViewportState | null = null;
  private pendingRenderStudio: RenderStudioState | null = null;
  /** Last `cgs:view3d-rules` from the iframe (portals/shared/js/view3d_rules.js), replayed to a lazily built Studio. */
  private view3dRules: View3dRulesMessage | null = null;
  /** What the iframe already shows of the Studio state (last sent, or mirrored from the drawer); emits diff against it. */
  private studioBaseline: RenderStudioState | null = null;
  /** Studio settings sent since mount, replayed to a reloaded iframe: whole sections, and single star settings on top. */
  private studioSent: { sections: Record<string, object>; stars: Record<string, unknown> } = { sections: {}, stars: {} };
  private pendingStudioCamera: (RenderStudioCameraState & { reset?: boolean; explicitOrbit?: boolean }) | null = null;
  private ignoreNextLayerSync = false;
  /** store.layers as last sent to the iframe; the layers branch posts only what differs from it. */
  private lastSentLayers: LayerState | null = null;
  private pendingStudioPostFx: RenderStudioPostFxState | null = null;
  private pendingStudioClip: RenderStudioClipState | null = null;
  private pendingTransferFunction2D: RenderStudioTransferFunction2DPayload | null = null;
  private renderStudioPanel: RenderStudioPanel | null = null;
  private renderStudioPlaceholderEl: HTMLElement | null = null;
  private renderStudioLoading: Promise<RenderStudioPanel | null> | null = null;
  private handsFreeBridge: HandsFreeBridgeController | null = null;
  private handsFreeBridgeLoading: Promise<HandsFreeBridgeController | null> | null = null;
  private destroyed = false;
  private activeCameraPreset: CameraPreset | null = null;
  // The saved mode applies on the first mount too, not only after an object switch (see scheduleReload).
  private activeRenderMode: RenderMode = readDisplayPrefs().renderMode3d ?? 'clipmap';
  private pendingRenderMode: RenderMode | null = this.activeRenderMode === 'clipmap' ? null : this.activeRenderMode;
  private activeSplatRenderMode: SplatRenderModeConfig = {
    engineMode: 'volume-raymarch',
    radiativeTransfer: 'optically-thin',
  };
  private pendingSplatRenderMode: SplatRenderModeConfig | null = null;
  private voronoiCapable = false;
  private localVizN: 128 | 256 | null = null;
  private drawerOpen = false;
  private presetPillEl: HTMLElement | null = null;
  private brightnessBtnEl: HTMLButtonElement | null = null;
  private brightnessPopoverEl: HTMLElement | null = null;
  private brightnessPopoverOpen = false;
  private onBrightnessDocPointerDown: ((ev: PointerEvent) => void) | null = null;
  private staleFrameEl: HTMLImageElement | null = null;
  /** The object the frame shows or is loading. */
  private pictureObjectId = '';
  private hudStatusLaneEl: HTMLElement | null = null;
  private loadingChipEl: HTMLElement | null = null;
  private loadingHairlineEl: HTMLElement | null = null;
  private lodHudEl: HTMLElement | null = null;
  private lodHudLabelEl: HTMLElement | null = null;
  private lodHudBarFillEl: HTMLElement | null = null;
  private lodHudSettleTimer: number | null = null;
  private cloudyGridBadgeEl: HTMLElement | null = null;
  /** Ion model of the hosted cube on show, by manifest and field; '' until its manifest has answered. */
  private hostedIon: { key: string; model: string } | null = null;
  private presetButtons = new Map<CameraPreset, HTMLButtonElement>();
  private undoBtnEl: HTMLButtonElement | null = null;
  private redoBtnEl: HTMLButtonElement | null = null;
  private cameraHistory = new CameraHistory(DEFAULT_CAMERA_HISTORY_LIMIT);
  private historySuppressUntilMs = 0;
  private historySuppressedTargetPose: CameraSnapshot | null = null;
  private cameraFlyToRaf: number | null = null;
  private cameraFlyToToken = 0;
  private interactiveDprCap = DEFAULT_INTERACTIVE_DPR_CAP;
  private interactiveDpr: InteractiveDprController;
  private pointerDragActive = false;
  private detachIframeInteractionListeners: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private rayPickListeners = new Set<(pick: RayPickResult) => void>();
  private customRayListeners = new Set<(ray: CustomRayRequest) => void>();
  private roiListeners = new Set<(roi: RoiSelectionResult) => void>();
  private telemetrySubscribed = false;
  private telemetryConsumerKeys = new Set<string>();
  private paneVisible = true;
  private pendingDeferredReload = false;
  private emptyStateReason: Viewport3DEmptyReason | null = null;
  private emptyStateEl: HTMLElement | null = null;
  private readonly onNotify?: (msg: string, sub?: string) => void;
  private readonly onOpenLocalSnapshot?: () => void;
  private telemetryListeners = new Set<
    (data: { fps: number; frameMs: number; renderer: string }) => void
  >();
  private fpsGovernor: AdaptiveFpsGovernor;
  private webGpuProbeSeq = 0;
  private lastTelemetryRenderer = '';
  private disposed = false;
  private captureSeq = 0;
  private lastFrameIonNote = '';
  private lastFrameView: CapturedView | null = null;
  private pendingCaptures = new Map<
    string,
    { resolve: (dataUrl: string | null) => void; timer: number }
  >();
  private pendingRequests = new Set<() => void>();
  private onMessageBound: (ev: MessageEvent) => void;
  private onHighlightVelocityBound: (ev: Event) => void;
  private onDepthBoundsEventBound: (ev: Event) => void;
  private onProjectionEventBound: (ev: Event) => void;
  private onFovEventBound: (ev: Event) => void;
  private onColorbarAutoRangeEventBound: (ev: Event) => void;
  private onRoiModeEventBound: (ev: Event) => void;
  private onSelectRoiEventBound: (ev: Event) => void;
  private onPartTypeLayerEventBound: (ev: Event) => void;
  private onDopplerRayEventBound: (ev: Event) => void;
  private onDopplerProfileEventBound: (ev: Event) => void;
  private onBrushParcelEventBound: (ev: Event) => void;
  private onSubsetMaskEventBound: (ev: Event) => void;
  private onAdaptiveLodEventBound: (ev: Event) => void;
  private onLocalResEventBound: (ev: Event) => void;
  private onOnlineBound: () => void;
  private onSplatRenderModeEventBound: (ev: Event) => void;
  private onViewportKeyDownBound: (ev: KeyboardEvent) => void;
  private onViewportPointerDownBound: (ev: PointerEvent) => void;
  private onViewportPointerUpBound: () => void;
  private onViewportWheelBound: () => void;
  private unsubscribe: () => void;
  private unsubSettings: () => void;

  constructor(opts?: {
    onNotify?: (msg: string, sub?: string) => void;
    onOpenLocalSnapshot?: () => void;
    deferInitialMount?: boolean;
  }) {
    this.onNotify = opts?.onNotify;
    this.onOpenLocalSnapshot = opts?.onOpenLocalSnapshot;
    this.paneVisible = !opts?.deferInitialMount;
    const initialSettings = settingsStore.get();
    this.fpsGovernor = new AdaptiveFpsGovernor(
      probeBrowserDeviceCapabilities({
        rendererPreference: initialSettings.rendererPreference,
        fpsCap: initialSettings.fpsCap,
        powerSaveMode: initialSettings.powerSaveMode,
      }),
      {
        emaAlpha: 0.3,
        downgradeConsecutiveSamples: 4,
        upgradeConsecutiveSamples: 10,
        cooldownSamples: 4,
      },
    );
    setGovernorSource(() => this.fpsGovernor.getDirective());
    this.interactiveDpr = new InteractiveDprController({
      settleMs: DEFAULT_INTERACTIVE_DPR_SETTLE_MS,
      onActiveChange: (active) => this.handleInteractiveDprChange(active),
    });
    this.reprobeWebGpuAdapter();
    ensureCameraPresetStyles();
    this.el = document.createElement('div');
    this.el.className = 'viewport-root local3d-viewport-root';
    setElementCursor(this.el, resolve3DCursor({}));
    this.el.tabIndex = 0;
    this.el.setAttribute('role', 'region');
    this.el.setAttribute(
      'aria-label',
      '3D galaxy viewport (Arrow keys orbit, Shift+Arrow pan, + or - zoom, Ctrl+Z undo camera)',
    );

    this.onViewportKeyDownBound = (ev: KeyboardEvent) => {
      if (this.disposed || this.destroyed || ev.isComposing || isEditableKeyboardTarget(ev.target)) return;
      if (ev.key === 'Escape' && this.brightnessPopoverOpen && !ev.defaultPrevented) {
        consumeEscapeEvent(ev);
        ev.stopPropagation();
        this.setBrightnessPopoverOpen(false);
        this.brightnessBtnEl?.focus({ preventScroll: true });
        return;
      }
      const historyAction = resolveCameraHistoryShortcut(ev);
      if (historyAction) {
        ev.preventDefault();
        ev.stopPropagation();
        if (historyAction === 'undo') {
          this.undoCamera();
        } else {
          this.redoCamera();
        }
        return;
      }
      const step = resolveViewportCameraKeyStep(ev);
      if (!step) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.cancelCameraFlyTo();
      this.stepCamera(step);
    };
    this.el.addEventListener('keydown', this.onViewportKeyDownBound);

    this.onViewportPointerDownBound = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        typeof target.closest === 'function' &&
        target.closest('.cgs-cam-preset-pill, .cgs-rs-root, button, input, select, textarea, a')
      ) {
        return;
      }
      this.cancelCameraFlyTo();
      this.clearHistoryEchoSuppression();
      this.pointerDragActive = true;
      setElementCursor(this.el, resolve3DCursor({ dragging: true }));
      lockGlobalCursor('grabbing');
      this.interactiveDpr.beginDrag();
    };
    this.onViewportPointerUpBound = () => {
      if (!this.pointerDragActive) return;
      this.pointerDragActive = false;
      setElementCursor(this.el, resolve3DCursor({}));
      lockGlobalCursor(null);
      this.interactiveDpr.endDrag();
    };
    this.onViewportWheelBound = () => {
      this.cancelCameraFlyTo();
      this.clearHistoryEchoSuppression();
      this.interactiveDpr.pulseWheel();
    };
    this.el.addEventListener('pointerdown', this.onViewportPointerDownBound);
    this.el.addEventListener('wheel', this.onViewportWheelBound, { passive: true });
    window.addEventListener('pointerup', this.onViewportPointerUpBound);
    window.addEventListener('pointercancel', this.onViewportPointerUpBound);

    this.onMessageBound = (ev: MessageEvent) => this.handleMessage(ev);
    window.addEventListener('message', this.onMessageBound);
    window.addEventListener(CAST_LINE_EVENT, this.onCastLine);

    this.onHighlightVelocityBound = (ev: Event) => this.handleVelocityHighlightEvent(ev);
    window.addEventListener('cgs:highlight-velocity', this.onHighlightVelocityBound);

    this.onDepthBoundsEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<{ startFrac?: number; endFrac?: number; near?: number; far?: number } | null>).detail;
      if (!d) return;
      const s = toFiniteNumber(d.startFrac) ?? toFiniteNumber(d.near) ?? 0;
      const e = toFiniteNumber(d.endFrac) ?? toFiniteNumber(d.far) ?? 1;
      this.setDepthBounds(s, e);
    };
    window.addEventListener('cgs:set-depth-bounds', this.onDepthBoundsEventBound);

    this.onProjectionEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<{ mode?: string; fov?: number } | null>).detail;
      if (!d || typeof d.mode !== 'string') return;
      const mode: ProjectionMode = d.mode === 'ortho' || d.mode === 'orthographic' ? 'ortho' : 'persp';
      const parsedFov = toFiniteNumber(d.fov);
      this.setProjection(mode, parsedFov ?? undefined);
    };
    window.addEventListener('cgs:set-projection', this.onProjectionEventBound);

    this.onFovEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<{ fov?: number } | null>).detail;
      const parsedFov = d ? toFiniteNumber(d.fov) : null;
      if (parsedFov !== null) this.setFov(parsedFov);
    };
    window.addEventListener('cgs:set-fov', this.onFovEventBound);

    this.onColorbarAutoRangeEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<ColorbarAutoRangeOptions | null>).detail;
      if (d) this.setColorbarAutoRange(d);
    };
    window.addEventListener('cgs:colorbar-autorange', this.onColorbarAutoRangeEventBound);

    this.onRoiModeEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<{ active?: boolean } | null>).detail;
      if (d && typeof d.active === 'boolean') this.setRoiMode(d.active);
    };
    window.addEventListener('cgs:set-roi-mode', this.onRoiModeEventBound);

    this.onSelectRoiEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<{ nx0?: number; ny0?: number; nx1?: number; ny1?: number } | null>).detail;
      if (!d) return;
      this.selectRoi(Number(d.nx0 ?? -0.25), Number(d.ny0 ?? -0.25), Number(d.nx1 ?? 0.25), Number(d.ny1 ?? 0.25));
    };
    window.addEventListener('cgs:select-roi', this.onSelectRoiEventBound);

    this.onPartTypeLayerEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<{ layer?: string; enabled?: boolean } | null>).detail;
      if (!d || (d.layer !== 'dm' && d.layer !== 'smbh') || typeof d.enabled !== 'boolean') return;
      this.setPartTypeLayer(d.layer, d.enabled);
    };
    window.addEventListener('cgs:set-parttype-layer', this.onPartTypeLayerEventBound);

    this.onDopplerRayEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<{ enabled?: boolean } | null>).detail;
      if (d && typeof d.enabled === 'boolean') {
        this.setDopplerRayEnabled(d.enabled);
      }
    };
    window.addEventListener('cgs:set-doppler-ray', this.onDopplerRayEventBound);

    this.onDopplerProfileEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<DopplerRayProfile | null>).detail ?? null;
      this.setDopplerRayProfile(d);
    };
    window.addEventListener('cgs:set-doppler-ray-profile', this.onDopplerProfileEventBound);

    this.onBrushParcelEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<VelocityHighlightDetail | null>).detail ?? null;
      this.highlightVelocity(d);
    };
    window.addEventListener('cgs-brush-parcel', this.onBrushParcelEventBound);

    this.onSubsetMaskEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<Record<string, unknown> | null>).detail ?? null;
      this.setSubsetMask(d);
    };
    window.addEventListener('cgs-set-subset-mask', this.onSubsetMaskEventBound);

    this.onAdaptiveLodEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<AdaptiveLodViewportState | null>).detail ?? null;
      if (d) this.setAdaptiveLodState(d);
    };
    window.addEventListener('cgs:set-adaptive-lod', this.onAdaptiveLodEventBound);

    this.onLocalResEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<{ n?: number } | null>).detail;
      if (d && (d.n === 128 || d.n === 256)) {
        this.setLocalResolution(d.n);
      }
    };
    window.addEventListener('cgs:set-local-resolution', this.onLocalResEventBound);

    this.onOnlineBound = () => {
      if (this.emptyStateReason === 'no-server') this.scheduleReload();
    };
    window.addEventListener('online', this.onOnlineBound);

    this.onSplatRenderModeEventBound = (ev: Event) => {
      const d = (ev as CustomEvent<Partial<SplatRenderModeConfig> | null>).detail;
      if (d && typeof d === 'object') {
        this.setSplatRenderMode(d);
      }
    };
    window.addEventListener('cgs:set-splat-render-mode', this.onSplatRenderModeEventBound);

    this.mountCameraPresetPill();
    if (!opts?.deferInitialMount) {
      this.ensureMounted(store.get());
    }
    this.mountRenderStudioTogglePlaceholder();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.updatePresetPillVisibility());
      this.resizeObserver.observe(this.el);
    }

    this.unsubscribe = store.subscribe((state, changed) => {
      if (!this.iframe) {
        if (changed.has('activeField') && state.uiMode !== 'explorer') {
          this.pendingSpecies = state.activeField;
        }
        return;
      }

      if (changed.has('theme')) {
        this.iframe.style.background = state.theme === 'light' ? '#ecece8' : '#05070b';
        this.postTheme(state.theme);
      }

      if (changed.has('colorblindSafe')) {
        this.post({ type: 'cgs:set-colorblind-safe', enabled: state.colorblindSafe });
      }

      if (changed.has('uiMode')) {
        // Sent before ready too: it only flips the iframe's data-ui-mode, which hides the 3D rail under the Explorer picker.
        this.postRaw({ type: 'cgs-set-ui-mode', mode: state.uiMode });
        this.setRenderStudioHidden(state.uiMode === 'explorer' || this.emptyStateReason !== null);
        this.updatePresetPillVisibility();
        if (state.uiMode !== 'explorer') {
          // Leaving explorer: the iframe shows the last explorer layer's quantity (vmag, Bmag, ...); show research's.
          this.pendingExplorerLayer = null;
          this.setSpecies(state.activeField);
          // Explorer layers also force stars and dust on (STAR_MIX in unified3d); put research's choices back.
          for (const k of ['stars', 'dust'] as const) {
            this.post({ type: 'cgs-toggle-layer', layer: k, value: state.layers[k] });
          }
          this.setStarRender({ mix: state.layers.starMix, mu0: state.layers.starMu0, dustStrength: state.layers.dustOpacity });
        }
      }

      if (changed.has('activeField') && state.uiMode !== 'explorer') {
        this.setSpecies(state.activeField);
      }

      if (changed.has('layers')) {
        const prevLayers = takeLayerResync() ? null : this.lastSentLayers;
        this.lastSentLayers = state.layers;
        if (this.ignoreNextLayerSync) {
          this.ignoreNextLayerSync = false;
        } else {
          // Only the keys that changed: re-posting the rest would undo Explorer, drawer and Render Studio choices.
          const plan = layerSyncPlan(prevLayers, state.layers);
          for (const msg of plan.toggles) this.post(msg);
          if (plan.starRender) this.setStarRender(plan.starRender);
        }
        this.renderStudioPanel?.syncExternalState({
          showVirialSphere: state.layers.virialShell,
          showSightlines: state.layers.sightline,
        });
        if (this.pendingRenderStudio) {
          this.pendingRenderStudio = {
            ...this.pendingRenderStudio,
            overlays: {
              ...this.pendingRenderStudio.overlays,
              showVirialSphere: state.layers.virialShell,
              showSightlines: state.layers.sightline,
            },
          };
        }
      }

      if (changed.has('autoOrbit')) {
        this.renderStudioPanel?.syncExternalState({ autoOrbit: state.autoOrbit });
        if (this.pendingRenderStudio) {
          this.pendingRenderStudio = {
            ...this.pendingRenderStudio,
            camera: { ...this.pendingRenderStudio.camera, autoOrbit: state.autoOrbit },
          };
        }
        if (this.pendingStudioCamera) {
          this.pendingStudioCamera = { ...this.pendingStudioCamera, autoOrbit: state.autoOrbit };
        }
        if (this.ignoreNextOrbitSync) {
          this.ignoreNextOrbitSync = false;
        } else {
          this.post({ type: 'cgs-set-orbit', value: state.autoOrbit });
        }
      }

      if (changed.has('activeObject') || changed.has('nativeSnapshots') || changed.has('cloudyModel')) {
        const nextKey = this.objectReloadKey(state.activeObject, state.cloudyModel);
        if (nextKey !== this.mountedKey) {
          this.pendingLocalSurvey = null;
          if (!this.paneVisible) {
            this.pendingDeferredReload = true;
          } else {
            this.mountedKey = nextKey;
            this.scheduleReload();
          }
        }
      }

      if (
        changed.has('activeObject') ||
        changed.has('nativeSnapshots') ||
        changed.has('activeField') ||
        changed.has('cloudyModel') ||
        changed.has('renderMode')
      ) {
        this.syncCloudyGridBadge(state);
      }

      if (changed.has('ray')) {
        if (this.ignoreNextRaySync) {
          this.ignoreNextRaySync = false;
        } else {
          this.postSyncRay(state);
        }
      }
    });

    this.unsubSettings = settingsStore.subscribe((_settings, changed) => {
      // The quality tier decides the grid of a local snapshot; the frame reloads only when the grid changes.
      if (changed.has('gpuTier')) this.setLocalResolution(_settings.gpuTier === 'low' ? 128 : 256);
      if (changed.has('accentTheme') || changed.has('colorblindSafe')) this.postTheme(store.get().theme);
      if (
        changed.has('rendererPreference') ||
        changed.has('fpsCap') ||
        changed.has('powerSaveMode')
      ) {
        const wantsWebGpuReprobe =
          changed.has('rendererPreference') &&
          (_settings.rendererPreference === 'webgpu' || _settings.rendererPreference === 'auto');
        const res = this.fpsGovernor.updatePreferences({
          rendererPreference: _settings.rendererPreference,
          fpsCap: _settings.fpsCap,
          powerSaveMode: _settings.powerSaveMode,
        });
        if (res.changed) {
          this.postAdaptiveQuality(res.directive);
        }
        if (wantsWebGpuReprobe) {
          this.reprobeWebGpuAdapter({ resetDeviceLoss: true });
        }
      }
      if (changed.has('viewportExposure')) {
        this.post({
          type: 'cgs:postfx',
          ...(this.pendingStudioPostFx ?? {}),
          exposure: _settings.viewportExposure,
        });
      }
      if (changed.has('viewportExposure') || changed.has('uiBrightness')) {
        this.syncBrightnessPopoverUI();
      }
      if (
        changed.has('tooltipsEnabled') ||
        changed.has('tooltipDelayMs') ||
        changed.has('tooltipShowShortcuts') ||
        changed.has('tooltipShowPhysics') ||
        changed.has('tooltipShowDetails') ||
        changed.has('reducedMotion') ||
        changed.has('mathTypography') ||
        changed.has('rendererPreference') ||
        changed.has('svoBrickBudgetMb') ||
        changed.has('fpsCap') ||
        changed.has('powerSaveMode') ||
        changed.has('defaultCameraProjection')
      ) {
        this.post(settingsStore.getIframeSyncPayload());
      }
      if (changed.has('defaultCameraProjection')) {
        const mode: ProjectionMode =
          _settings.defaultCameraProjection === 'orthographic' ? 'ortho' : 'persp';
        this.pendingProjection = this.iframeReady ? null : { mode };
        if (this.pendingStudioCamera) {
          this.pendingStudioCamera = { ...this.pendingStudioCamera, projection: mode };
        }
        this.post({ type: 'cgs:set-projection', mode });
      }
    });
  }

  private objectReloadKey(obj: CosmicObject, cloudyModel: StudioState['cloudyModel'] = store.get().cloudyModel): string {
    const isLocal = isLocalHdf5Object(obj) || !obj.vizBaseUrl || !obj.vizManifestUrl;
    return [
      obj.id,
      obj.hdf5Path ?? '',
      obj.vizBaseUrl ?? '',
      obj.vizManifestUrl ?? '',
      obj.scale,
      obj.suite,
      obj.boxSize,
      obj.cells,
      isLocal ? cloudyModel : '',
    ].join('|');
  }

  private buildParams(state: StudioState): Record<string, string | number | null> {
    const obj = state.activeObject;
    const isLocal = isLocalHdf5Object(obj) || !obj.vizBaseUrl || !obj.vizManifestUrl;
    // ISM and IGM entries keep a share of their box as r200c; the box half length goes under its own name.
    const size = {
      r200c: scaleHasMass(obj.scale) ? obj.r200c ?? null : null,
      half_box_kpc: obj.boxSize * 0.5 * unitToKpcFactor(obj.unit),
    };
    if (isLocal) {
      return {
        mode: 'local',
        n: this.localVizN ?? (settingsStore.get().gpuTier === 'low' ? 128 : 256),
        model: state.cloudyModel,
        viz_base: null,
        manifest_url: null,
        catalog_url: null,
        galaxy_name: obj.name,
        object_id: isLocalHdf5Object(obj) ? null : obj.id,
        scale: obj.scale,
        suite: obj.suite,
        box_size: obj.boxSize,
        ...size,
        redshift: obj.redshift,
        mstar: obj.mstar ?? null,
        m200c: obj.m200c ?? null,
      };
    }
    return {
      mode: 'hosted',
      viz_base: obj.vizBaseUrl!,
      manifest_url: obj.vizManifestUrl!,
      // no precomputed sightline library (nRays 0, the real ISM bundles): nothing to fetch
      catalog_url: obj.baseUrl && obj.nRays !== 0 ? `${obj.baseUrl}catalog.json` : null,
      galaxy_name: obj.name,
      object_id: obj.id,
      raw_id: obj.rawId ?? null,
      prefer_local: isPreferLocalOfflinePacksEnabled() ? '1' : '0',
      scale: obj.scale,
      suite: obj.suite,
      box_size: obj.boxSize,
      ...size,
      // null is left out of the URL
      gas_cells: publishesGasCells(obj) ? null : 0,
      redshift: obj.redshift,
      mstar: obj.mstar ?? null,
      m200c: obj.m200c ?? null,
    };
  }

  private buildIframeUrl(state: StudioState, loadId: number): string {
    const params = new URLSearchParams();
    params.set('load_id', String(loadId));
    params.set('theme', state.theme);
    params.set('ui_mode', state.uiMode);
    if (state.colorblindSafe) {
      params.set('cvd', '1');
    }
    if (!settingsStore.get().tooltipsEnabled) {
      params.set('tooltips', '0');
    }
    const gpuTier = settingsStore.get().gpuTier;
    if (gpuTier !== 'auto') params.set('tier', gpuTier);
    const curExposure = settingsStore.get().viewportExposure;
    if (Math.abs(curExposure - 1) > 0.005) {
      params.set('exposure', String(curExposure));
    }
    params.set('impactB', String(state.ray.impactB));
    params.set('azimuthDeg', String(state.ray.azimuthDeg));
    params.set('inclinationDeg', String(state.ray.inclinationDeg));

    const p = this.buildParams(state);
    for (const [k, v] of Object.entries(p)) {
      if (v !== null && v !== undefined && String(v).length > 0) {
        params.set(k, String(v));
      }
    }

    return toServerAssetUrl(`/portals/unified3d/index.html?${params.toString()}`);
  }

  private ensureMounted(state: StudioState): void {
    if (this.iframe) return;
    this.pendingDeferredReload = false;
    this.mountedKey = this.objectReloadKey(state.activeObject, state.cloudyModel);
    if (state.uiMode !== 'explorer' && !this.pendingSpecies && state.activeField !== 'nH') {
      this.pendingSpecies = state.activeField;
    }
    this.syncCloudyGridBadge(state);
    this.activeLoadId += 1;
    this.iframeReady = false;
    this.lodStage = null;
    const iframe = document.createElement('iframe');
    iframe.className = 'local3d-iframe';
    setElementCursor(iframe, resolve3DCursor({}));
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';
    iframe.style.background = state.theme === 'light' ? '#ecece8' : '#05070b';
    iframe.title = 'HaloSight Unified 3D Renderer';
    iframe.referrerPolicy = 'same-origin';
    iframe.allow = 'camera; fullscreen; accelerometer; gyroscope';
    iframe.src = this.buildIframeUrl(state, this.activeLoadId);
    iframe.addEventListener('load', () => this.onFrameLoad());
    this.iframe = iframe;
    this.pictureObjectId = state.activeObject.id;
    const renderStudioEl = this.renderStudioPanel?.el ?? this.renderStudioPlaceholderEl;
    if (
      renderStudioEl &&
      renderStudioEl.parentElement === this.el &&
      typeof this.el.insertBefore === 'function'
    ) {
      this.el.insertBefore(iframe, renderStudioEl);
    } else {
      this.el.appendChild(iframe);
    }
  }

  private mountCameraPresetPill(): void {
    if (this.presetPillEl) return;
    const pill = document.createElement('div');
    pill.className = 'cgs-cam-preset-pill';
    pill.setAttribute('role', 'toolbar');
    pill.setAttribute('aria-label', '3D camera presets');
    pill.setAttribute('data-camera-preset-pill', '');

    const specs: Array<{
      preset: CameraPreset;
      label: string;
      tip: string;
      tipShortcut: string;
      sepBefore?: boolean;
    }> = [
      {
        preset: 'face-on',
        label: 'Face',
        tip: 'Face-on view, along the angular momentum axis',
        tipShortcut: '1',
      },
      {
        preset: 'edge-on',
        label: 'Edge',
        tip: 'Edge-on view, across the angular momentum axis',
        tipShortcut: '2',
      },
      {
        preset: 'iso',
        label: 'Iso',
        tip: 'Three-quarter view',
        tipShortcut: '3',
      },
      {
        preset: 'reset',
        label: 'Reset',
        tip: 'Reset the camera',
        tipShortcut: '0 / R',
        sepBefore: true,
      },
    ];

    for (const spec of specs) {
      if (spec.sepBefore) {
        const sep = document.createElement('span');
        sep.className = 'cgs-cam-preset-sep';
        sep.setAttribute('aria-hidden', 'true');
        pill.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-cam-preset-btn';
      btn.dataset.cameraPreset = spec.preset;
      btn.dataset.tooltip = spec.tip;
      btn.dataset.tipShortcut = spec.tipShortcut;
      btn.dataset.tipPlacement = 'right';
      btn.textContent = spec.label;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.setCameraPreset(spec.preset);
      });
      this.presetButtons.set(spec.preset, btn);
      pill.appendChild(btn);
    }

    const histSep = document.createElement('span');
    histSep.className = 'cgs-cam-preset-sep';
    histSep.setAttribute('aria-hidden', 'true');
    pill.appendChild(histSep);

    const histRow = document.createElement('div');
    histRow.className = 'cgs-cam-history-row';
    histRow.setAttribute('data-camera-history-controls', '');

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'cgs-cam-preset-btn cgs-cam-history-btn';
    undoBtn.dataset.cameraHistory = 'undo';
    undoBtn.setAttribute('aria-label', 'Undo camera move');
    undoBtn.dataset.tooltip = 'Undo camera move';
    undoBtn.dataset.tipShortcut = 'Ctrl+Z';
    undoBtn.dataset.tipPlacement = 'right';
    undoBtn.textContent = '↩';
    undoBtn.disabled = true;
    undoBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.undoCamera();
    });

    const redoBtn = document.createElement('button');
    redoBtn.type = 'button';
    redoBtn.className = 'cgs-cam-preset-btn cgs-cam-history-btn';
    redoBtn.dataset.cameraHistory = 'redo';
    redoBtn.setAttribute('aria-label', 'Redo camera move');
    redoBtn.dataset.tooltip = 'Redo camera move';
    redoBtn.dataset.tipShortcut = 'Ctrl+Shift+Z';
    redoBtn.dataset.tipPlacement = 'right';
    redoBtn.textContent = '↪';
    redoBtn.disabled = true;
    redoBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.redoCamera();
    });

    histRow.append(undoBtn, redoBtn);
    pill.appendChild(histRow);
    this.undoBtnEl = undoBtn;
    this.redoBtnEl = redoBtn;

    const brightSep = document.createElement('span');
    brightSep.className = 'cgs-cam-preset-sep';
    brightSep.setAttribute('aria-hidden', 'true');
    pill.appendChild(brightSep);

    const brightBtn = document.createElement('button');
    brightBtn.type = 'button';
    brightBtn.className = 'cgs-cam-preset-btn';
    brightBtn.setAttribute('data-brightness-toggle', '');
    brightBtn.setAttribute('aria-label', 'Brightness and 3D exposure controls');
    brightBtn.setAttribute('aria-expanded', 'false');
    brightBtn.dataset.tooltip = 'Brightness and exposure';
    brightBtn.dataset.tipPlacement = 'right';
    brightBtn.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><line x1="12" y1="2.2" x2="12" y2="4.6"/><line x1="12" y1="19.4" x2="12" y2="21.8"/><line x1="4.9" y1="4.9" x2="6.6" y2="6.6"/><line x1="17.4" y1="17.4" x2="19.1" y2="19.1"/><line x1="2.2" y1="12" x2="4.6" y2="12"/><line x1="19.4" y1="12" x2="21.8" y2="12"/><line x1="4.9" y1="19.1" x2="6.6" y2="17.4"/><line x1="17.4" y1="6.6" x2="19.1" y2="4.9"/></svg>';

    const popId = 'cgs-brightness-popover';
    brightBtn.setAttribute('aria-haspopup', 'dialog');
    brightBtn.setAttribute('aria-controls', popId);

    const pop = document.createElement('div');
    pop.id = popId;
    pop.className = 'cgs-brightness-popover';
    pop.setAttribute('data-brightness-popover', '');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Brightness and 3D exposure');
    pop.hidden = true;
    pop.innerHTML = `
      <div class="cgs-brightness-pop-head">
        <span>Brightness &amp; Exposure</span>
        <button type="button" class="cgs-brightness-reset-btn" data-brightness-reset data-tooltip="Reset brightness and exposure">Reset</button>
      </div>
      <label class="cgs-brightness-row">
        <span class="cgs-brightness-row-top">
          <span>3D Exposure</span>
          <span class="cgs-brightness-val" data-slot="v3d-exposure-val">1.00x</span>
        </span>
        <input
          type="range"
          min="0.5"
          max="3.5"
          step="0.05"
          value="1"
          class="cgs-brightness-range"
          data-brightness-range="viewportExposure"
          aria-label="3D Exposure multiplier"
        />
      </label>
      <label class="cgs-brightness-row">
        <span class="cgs-brightness-row-top">
          <span>UI Brightness</span>
          <span class="cgs-brightness-val" data-slot="v3d-ui-brightness-val">100%</span>
        </span>
        <input
          type="range"
          min="80"
          max="135"
          step="5"
          value="100"
          class="cgs-brightness-range"
          data-brightness-range="uiBrightness"
          aria-label="UI Brightness percentage"
        />
      </label>
    `;

    pop.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    pop.addEventListener('click', (ev) => ev.stopPropagation());
    pop.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        consumeEscapeEvent(ev);
        ev.stopPropagation();
        this.setBrightnessPopoverOpen(false);
        brightBtn.focus({ preventScroll: true });
        return;
      }
      if (ev.key === 'Tab') {
        const focusables = Array.from(
          pop.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])'),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (!pop.contains(active)) {
          ev.preventDefault();
          (ev.shiftKey ? last : first).focus({ preventScroll: true });
        } else if (ev.shiftKey && active === first) {
          ev.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!ev.shiftKey && active === last) {
          ev.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    });

    const expInput = pop.querySelector<HTMLInputElement>('[data-brightness-range="viewportExposure"]');
    expInput?.addEventListener('input', () => {
      const v = toFiniteNumber(expInput.value);
      if (v !== null) settingsStore.update({ viewportExposure: v });
    });

    const uiInput = pop.querySelector<HTMLInputElement>('[data-brightness-range="uiBrightness"]');
    uiInput?.addEventListener('input', () => {
      const v = toFiniteNumber(uiInput.value);
      if (v !== null) settingsStore.update({ uiBrightness: v / 100 });
    });

    pop.querySelector<HTMLButtonElement>('[data-brightness-reset]')?.addEventListener('click', () => {
      settingsStore.update({ viewportExposure: 1, uiBrightness: 1 });
    });

    brightBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.setBrightnessPopoverOpen(!this.brightnessPopoverOpen);
    });

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this.onBrightnessDocPointerDown = (ev: PointerEvent) => {
        if (!this.brightnessPopoverOpen || !this.presetPillEl) return;
        const target = ev.target as Node | null;
        if (target && this.presetPillEl.contains(target)) return;
        this.setBrightnessPopoverOpen(false);
      };
      document.addEventListener('pointerdown', this.onBrightnessDocPointerDown);
    }

    this.brightnessBtnEl = brightBtn;
    this.brightnessPopoverEl = pop;
    pill.appendChild(brightBtn);
    pill.appendChild(pop);

    this.presetPillEl = pill;
    this.el.appendChild(pill);
    this.syncCameraHistoryButtonsUI();
    this.syncBrightnessPopoverUI();
    this.updatePresetPillVisibility();
  }

  private setBrightnessPopoverOpen(open: boolean): void {
    if (open && (this.disposed || this.destroyed)) return;
    this.brightnessPopoverOpen = open;
    if (this.brightnessPopoverEl) {
      this.brightnessPopoverEl.hidden = !open;
    }
    if (this.brightnessBtnEl) {
      this.brightnessBtnEl.setAttribute('aria-expanded', String(open));
    }
    this.syncBrightnessPopoverUI();
    if (open && this.brightnessPopoverEl) {
      const firstControl = this.brightnessPopoverEl.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled])',
      );
      firstControl?.focus({ preventScroll: true });
    }
  }

  private syncBrightnessPopoverUI(): void {
    const s = settingsStore.get();
    const exposure = Number.isFinite(s.viewportExposure) ? s.viewportExposure : 1;
    const uiBrightness = Number.isFinite(s.uiBrightness) ? s.uiBrightness : 1;
    const expInput = this.brightnessPopoverEl?.querySelector<HTMLInputElement>(
      '[data-brightness-range="viewportExposure"]',
    );
    if (expInput) expInput.value = String(exposure);
    const expVal = this.brightnessPopoverEl?.querySelector<HTMLElement>(
      '[data-slot="v3d-exposure-val"]',
    );
    if (expVal) expVal.textContent = `${exposure.toFixed(2)}x`;

    const pct = Math.round(uiBrightness * 100);
    const uiInput = this.brightnessPopoverEl?.querySelector<HTMLInputElement>(
      '[data-brightness-range="uiBrightness"]',
    );
    if (uiInput) uiInput.value = String(pct);
    const uiVal = this.brightnessPopoverEl?.querySelector<HTMLElement>(
      '[data-slot="v3d-ui-brightness-val"]',
    );
    if (uiVal) uiVal.textContent = `${pct}%`;

    const isCustom = Math.abs(exposure - 1) > 0.01 || Math.abs(uiBrightness - 1) > 0.01;
    this.brightnessBtnEl?.classList.toggle('active', this.brightnessPopoverOpen || isCustom);
  }

  private syncActivePresetUI(preset: CameraPreset | null): void {
    this.activeCameraPreset = preset;
    for (const [key, btn] of this.presetButtons) {
      const isActive = key === preset && preset !== 'reset';
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
  }

  private syncCameraHistoryButtonsUI(): void {
    const canUndo = this.cameraHistory.canUndo();
    const canRedo = this.cameraHistory.canRedo();
    if (this.undoBtnEl) {
      this.undoBtnEl.disabled = !canUndo;
      this.undoBtnEl.setAttribute('aria-disabled', String(!canUndo));
    }
    if (this.redoBtnEl) {
      this.redoBtnEl.disabled = !canRedo;
      this.redoBtnEl.setAttribute('aria-disabled', String(!canRedo));
    }
  }

  private postAdaptiveQuality(baseDirective: AdaptiveQualityDirective = this.fpsGovernor.getDirective()): void {
    const effective = this.interactiveDpr.isActive()
      ? computeInteractiveDprDirective(baseDirective, this.interactiveDprCap)
      : baseDirective;
    this.post({ type: 'cgs:set-adaptive-quality', ...effective });
  }

  private clearHistoryEchoSuppression(): void {
    this.historySuppressUntilMs = 0;
    this.historySuppressedTargetPose = null;
  }

  private detachIframeInteractionBridge(): void {
    if (this.detachIframeInteractionListeners) {
      try {
        this.detachIframeInteractionListeners();
      } catch {
        // ignore detached iframe document errors
      }
      this.detachIframeInteractionListeners = null;
    }
  }

  /**
   * Bridge pointer drag & wheel zoom bursts directly from the same-origin 3D
   * iframe canvas so real canvas interactions immediately cancel host-side
   * fly-to animations and engage interactive DPR scaling.
   */
  private attachIframeInteractionBridge(): void {
    this.detachIframeInteractionBridge();
    if (!this.iframe) return;
    try {
      const doc = this.iframe.contentDocument;
      const win = this.iframe.contentWindow;
      if (!doc || typeof doc.addEventListener !== 'function') return;

      const onCanvasPointerDown = (ev: Event) => {
        const target = ev.target as HTMLElement | null;
        if (
          target &&
          typeof target.closest === 'function' &&
          target.closest('button, input, select, textarea, a, [role="dialog"], [role="toolbar"]')
        ) {
          return;
        }
        this.cancelCameraFlyTo();
        this.clearHistoryEchoSuppression();
        this.interactiveDpr.beginDrag();
      };
      const onCanvasPointerEnd = () => {
        this.interactiveDpr.endDrag();
      };
      const onCanvasWheel = () => {
        this.cancelCameraFlyTo();
        this.clearHistoryEchoSuppression();
        this.interactiveDpr.pulseWheel();
      };

      doc.addEventListener('pointerdown', onCanvasPointerDown, true);
      doc.addEventListener('wheel', onCanvasWheel, { passive: true, capture: true });
      win?.addEventListener?.('pointerup', onCanvasPointerEnd, true);
      win?.addEventListener?.('pointercancel', onCanvasPointerEnd, true);

      this.detachIframeInteractionListeners = () => {
        doc.removeEventListener('pointerdown', onCanvasPointerDown, true);
        doc.removeEventListener('wheel', onCanvasWheel, true);
        win?.removeEventListener?.('pointerup', onCanvasPointerEnd, true);
        win?.removeEventListener?.('pointercancel', onCanvasPointerEnd, true);
      };
    } catch {
      // Cross-origin iframe fallback: postMessage bridge remains active
    }
  }

  private handleInteractiveDprChange(active: boolean): void {
    if (this.disposed || this.destroyed) return;
    if (active) {
      this.el.dataset.interactiveDpr = 'scaled';
    } else if (this.el.dataset.interactiveDpr !== undefined) {
      delete this.el.dataset.interactiveDpr;
    }
    if (this.iframeReady) {
      this.postAdaptiveQuality();
    }
  }

  private updatePresetPillVisibility(): void {
    const width = this.el.clientWidth || 0;
    const height = this.el.clientHeight || 0;
    this.hudStatusLaneEl?.classList.toggle('cgs-hud-lane-compact', width > 0 && width < 480);
    if (!this.presetPillEl) return;
    if (this.emptyStateReason !== null) {
      this.presetPillEl.hidden = true;
      return;
    }
    this.presetPillEl.hidden = false;
    // Left-docked camera rail (top: 240px, height: up to 237px) clears #v3d-left-rail (y=52..228px)
    // and bottom-left .v3d-scale (bottom: 14px, height: ~30px); hide when height < 530px.
    const hideForTinyHeight = height > 0 && height < 530;
    if (hideForTinyHeight && this.brightnessPopoverOpen) {
      this.setBrightnessPopoverOpen(false);
    }
    this.presetPillEl.dataset.drawerOpen = String(this.drawerOpen);
    this.presetPillEl.classList.toggle('drawer-narrow-hidden', hideForTinyHeight);
  }

  getEmptyState(): Viewport3DEmptyReason | null {
    return this.emptyStateReason;
  }

  setEmptyState(reason: Viewport3DEmptyReason | null, detail?: string): void {
    if (this.disposed || this.destroyed) return;
    this.emptyStateReason = reason;
    if (!reason) {
      if (this.emptyStateEl) this.emptyStateEl.hidden = true;
      this.updatePresetPillVisibility();
      this.setRenderStudioHidden(store.get().uiMode === 'explorer');
      this.syncCloudyGridBadge(store.get());
      return;
    }

    if (this.presetPillEl) this.presetPillEl.hidden = true;
    this.setBrightnessPopoverOpen(false);
    this.setRenderStudioHidden(true);
    if (this.renderStudioPanel?.isOpen()) {
      this.renderStudioPanel.setOpen(false);
    }
    if (this.lodHudEl) this.lodHudEl.hidden = true;
    if (this.cloudyGridBadgeEl) this.cloudyGridBadgeEl.hidden = true;

    if (!this.emptyStateEl) {
      const wrap = document.createElement('div');
      wrap.className = 'cgs-v3d-empty-state';
      wrap.setAttribute('data-slot', 'v3d-empty-state');
      wrap.setAttribute('role', 'status');
      wrap.setAttribute('aria-live', 'polite');

      const card = document.createElement('div');
      card.className = 'cgs-v3d-empty-card';

      const title = document.createElement('h2');
      title.className = 'cgs-v3d-empty-title';
      title.setAttribute('data-slot', 'v3d-empty-title');

      const body = document.createElement('p');
      body.className = 'cgs-v3d-empty-body';
      body.setAttribute('data-slot', 'v3d-empty-body');

      const actions = document.createElement('div');
      actions.className = 'cgs-v3d-empty-actions';
      actions.setAttribute('data-slot', 'v3d-empty-actions');

      card.append(title, body, actions);
      wrap.appendChild(card);
      wrap.addEventListener('click', (ev) => {
        if (this.disposed || this.destroyed) return;
        const target = ev.target as { closest?: (sel: string) => Element | null } | null;
        if (!target || typeof target.closest !== 'function') return;
        const btn = target.closest('[data-action]') as HTMLButtonElement | null;
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === 'empty-open-spectra') {
          workspaceRouter.setActive('spectra');
        } else if (action === 'empty-open-2d-maps') {
          workspaceRouter.setActive('fits');
        } else if (action === 'empty-open-snapshot') {
          this.onOpenLocalSnapshot?.();
        } else if (action === 'empty-retry') {
          this.scheduleReload();
        }
      });
      this.el.appendChild(wrap);
      this.emptyStateEl = wrap;
    }

    this.emptyStateEl.dataset.emptyReason = reason;
    const titleEl = this.emptyStateEl.querySelector<HTMLElement>('[data-slot="v3d-empty-title"]');
    const bodyEl = this.emptyStateEl.querySelector<HTMLElement>('[data-slot="v3d-empty-body"]');
    const actionsEl = this.emptyStateEl.querySelector<HTMLElement>('[data-slot="v3d-empty-actions"]');

    if (reason === 'no-webgl') {
      if (titleEl) titleEl.textContent = '3D View needs WebGL2';
      if (bodyEl) bodyEl.textContent = detail || 'This browser does not provide WebGL2. Spectra and 2D Maps still work.';
    } else if (reason === 'dependency-error') {
      if (titleEl) titleEl.textContent = '3D View failed to load';
      if (bodyEl) bodyEl.textContent = detail || 'Could not load 3D dependencies. Spectra and 2D Maps still work.';
    } else if (reason === 'no-server') {
      if (titleEl) titleEl.textContent = '3D View did not load';
      if (bodyEl) bodyEl.textContent = 'The HaloSight server did not answer.';
    } else {
      if (titleEl) titleEl.textContent = 'No 3D volume data';
      if (bodyEl) bodyEl.textContent = detail || '3D volume data is unavailable for this object. Spectra and 2D Maps still work.';
    }

    if (actionsEl) {
      actionsEl.replaceChildren();
      const addBtn = (action: string, label: string) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cgs-v3d-empty-btn';
        b.dataset.action = action;
        b.textContent = label;
        actionsEl.appendChild(b);
      };
      if (reason === 'no-data' && this.onOpenLocalSnapshot) {
        addBtn('empty-open-snapshot', 'Open Snapshot…');
      }
      if (reason === 'no-server') {
        addBtn('empty-retry', 'Try Again');
        this.emptyStateEl.hidden = false;
        return;
      }
      addBtn('empty-open-spectra', 'Open Spectra');
      addBtn('empty-open-2d-maps', 'Open 2D Maps');
    }
    this.emptyStateEl.hidden = false;
  }

  private ensureHudStatusLane(): HTMLElement {
    ensureLodHudStyles();
    if (!this.hudStatusLaneEl) {
      const lane = document.createElement('div');
      lane.className = 'cgs-hud-status-lane';
      lane.setAttribute('data-hud-status-lane', '');
      const width = this.el.clientWidth || 0;
      lane.classList.toggle('cgs-hud-lane-compact', width > 0 && width < 480);
      this.el.appendChild(lane);
      this.hudStatusLaneEl = lane;
    }
    return this.hudStatusLaneEl;
  }

  /** The ion model line of the last captured frame (the 3D page's own field, which the app's may not follow), else ''. */
  capturedIonNote(): string {
    return this.lastFrameIonNote;
  }

  /** Scale and colour bar of the last captured frame; null before the first one. */
  capturedView(): CapturedView | null {
    return this.lastFrameView;
  }

  /** Label hosted ion cubes with the model their manifest records and local cubes with the selected grid. */
  private syncCloudyGridBadge(state: StudioState): void {
    if (this.disposed || this.destroyed) return;
    if (this.emptyStateReason !== null) {
      if (this.cloudyGridBadgeEl) this.cloudyGridBadgeEl.hidden = true;
      return;
    }
    const obj = state.activeObject;
    if (!obj) {
      if (this.cloudyGridBadgeEl) this.cloudyGridBadgeEl.hidden = true;
      return;
    }
    const isLocal = isLocalHdf5Object(obj) || !obj.vizBaseUrl || !obj.vizManifestUrl;
    const isIon = state.renderMode !== 'emission' && isIon2DField(state.activeField);
    if (!isIon) {
      if (this.cloudyGridBadgeEl) this.cloudyGridBadgeEl.hidden = true;
      return;
    }

    let label: string[] = [];
    let tooltip = '';
    let gridId: string = 'c17-fg11';
    let sourceTag: 'hosted' | 'local' = isLocal ? 'local' : 'hosted';
    if (!isLocal) {
      const key = `${obj.vizManifestUrl} ${state.activeField}`;
      if (this.hostedIon?.key !== key) {
        // Named once the manifest has answered; until then the badge says only that the cube is hosted.
        this.hostedIon = { key, model: '' };
        void hostedIonModel(obj, state.activeField, new AbortController().signal)
          .then((model) => {
            if (this.hostedIon?.key !== key) return;
            this.hostedIon.model = model;
            this.syncCloudyGridBadge(store.get());
          })
          .catch(() => {});
      }
      gridId = this.hostedIon.model;
      label = ['Hosted cube', ionModelLabel(gridId)].filter(Boolean);
      tooltip = ionModelNote(gridId) || 'Precomputed ion cube';
    } else if (state.cloudyModel === 'c17-fg11') {
      // c17.03 FG11 is no longer the default, so it is named too.
      label = ['CLOUDY c17.03 FG11'];
      tooltip = 'Local 3D ion volume voxelized with CLOUDY c17.03 / FG11.';
    } else {
      gridId = 'c23-fg20';
      label = ['CLOUDY c23.01 FG20'];
      tooltip = 'Local 3D ion volume voxelized with CLOUDY c23.01 / FG20.';
    }

    if (!this.cloudyGridBadgeEl) {
      const badge = document.createElement('div');
      badge.className = 'cgs-lod-hud';
      badge.setAttribute('data-slot', 'cloudy-grid-badge');
      badge.setAttribute('data-settled', 'true');
      this.ensureHudStatusLane().appendChild(badge);
      this.cloudyGridBadgeEl = badge;
    }
    this.cloudyGridBadgeEl.hidden = false;
    setInlineParts(this.cloudyGridBadgeEl, label);
    this.cloudyGridBadgeEl.setAttribute('data-cloudy-grid', gridId);
    this.cloudyGridBadgeEl.setAttribute('data-cube-source', sourceTag);
    this.cloudyGridBadgeEl.setAttribute('data-tooltip', tooltip);
  }

  private showStaleLoadingState(label: string, frameDataUrl: string | null): void {
    if (frameDataUrl) {
      if (!this.staleFrameEl) {
        const img = document.createElement('img');
        img.className = 'v3d-stale-frame';
        img.alt = '';
        img.setAttribute('aria-hidden', 'true');
        this.staleFrameEl = img;
        this.el.appendChild(img);
      }
      this.staleFrameEl.src = frameDataUrl;
      this.staleFrameEl.hidden = false;
    } else if (this.iframe) {
      this.iframe.style.opacity = '0.84';
    }
    if (!this.loadingHairlineEl) {
      const hairline = document.createElement('div');
      hairline.className = 'cgs-loading-hairline';
      hairline.setAttribute('data-slot', 'v3d-loading-hairline');
      hairline.setAttribute('aria-hidden', 'true');
      this.loadingHairlineEl = hairline;
      this.el.appendChild(hairline);
    }
    this.loadingHairlineEl.hidden = false;
    if (!this.loadingChipEl) {
      const chip = document.createElement('div');
      chip.className = 'v3d-loading-chip';
      chip.setAttribute('role', 'status');
      chip.setAttribute('aria-live', 'polite');
      chip.setAttribute('data-v3d-loading-chip', '');
      chip.innerHTML = `<span class="v3d-loading-dot" aria-hidden="true"></span><span data-slot="v3d-loading-text">Loading 3D volume…</span>`;
      this.loadingChipEl = chip;
      this.ensureHudStatusLane().appendChild(chip);
    }
    const txt = this.loadingChipEl.querySelector('[data-slot="v3d-loading-text"]');
    if (txt) txt.textContent = label;
    this.loadingChipEl.hidden = false;
    this.el.setAttribute('aria-busy', 'true');
  }

  private clearStaleLoadingState(): void {
    if (this.iframe) {
      this.iframe.style.opacity = '1';
    }
    if (this.staleFrameEl) {
      this.staleFrameEl.hidden = true;
      this.staleFrameEl.removeAttribute('src');
    }
    if (this.loadingHairlineEl) {
      this.loadingHairlineEl.hidden = true;
    }
    if (this.loadingChipEl) {
      this.loadingChipEl.hidden = true;
    }
    this.el.removeAttribute('aria-busy');
  }

  private reprobeWebGpuAdapter(opts?: { resetDeviceLoss?: boolean }): void {
    const seq = ++this.webGpuProbeSeq;
    if (opts?.resetDeviceLoss) {
      const cleared = this.fpsGovernor.resetWebGpuDeviceLoss();
      if (cleared.changed && this.iframeReady) {
        this.postAdaptiveQuality(cleared.directive);
      }
    }
    const currentSettings = settingsStore.get();
    void probeWebGpuAdapter({
      powerSaveMode: currentSettings.powerSaveMode,
    })
      .then((probed) => {
        if (this.disposed || this.destroyed || seq !== this.webGpuProbeSeq) return;
        const patch: {
          hasWebGpu: boolean;
          webGpuAdapterAvailable: boolean;
          webGpuDeviceLost?: boolean;
          rendererString?: string;
        } = {
          hasWebGpu: probed.hasWebGpu,
          webGpuAdapterAvailable: probed.webGpuAdapterAvailable,
        };
        if (opts?.resetDeviceLoss) {
          patch.webGpuDeviceLost = false;
        }
        if (probed.rendererString && !this.lastTelemetryRenderer) {
          patch.rendererString = probed.rendererString;
        }
        const res = this.fpsGovernor.updateProbe(patch);
        if (res.changed && this.iframeReady) {
          this.postAdaptiveQuality(res.directive);
        }
      })
      .catch(() => {
        // Ignore transient WebGPU probe rejections
      });
  }

  /** The browser's own error page (no server, no network) also ends in `load`; nothing in it will ever report ready. */
  private onFrameLoad(): void {
    if (this.disposed || this.destroyed || this.iframeReady || !this.iframe || this.reloadTimer !== null) return;
    if (this.resolveIframeTargetOrigin() !== window.location.origin || this.iframe.contentDocument) return;
    this.resolveReadyWaiters(false);
    this.clearStaleLoadingState();
    // the browser's page stays hidden, also while trying again
    this.iframe.style.opacity = '0';
    this.pictureObjectId = '';
    this.setEmptyState('no-server');
  }

  private scheduleReload(): void {
    if (this.disposed || this.destroyed || !this.iframe) return;
    // Advance load generation immediately so any stale postMessage from the outgoing iframe is dropped
    this.activeLoadId += 1;
    const wasReady = this.iframeReady;
    const targetLoadId = this.activeLoadId;

    if (this.reloadTimer !== null) {
      window.clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }

    // Drop transient hover highlight & drawer state when switching objects; pinned selections resync on ready
    if (this.pendingVelocityHighlight && !this.pendingVelocityHighlight.pinned) {
      this.pendingVelocityHighlight = null;
    }
    this.drawerOpen = false;
    this.voronoiCapable = false;
    if (this.pendingStudioCamera) {
      const { reset: _dropReset, ...persistentCamera } = this.pendingStudioCamera;
      this.pendingStudioCamera = { ...persistentCamera, bookmark: null };
    }
    // Saved mode survives the switch; the ready handler falls back to clipmap if the object cannot render it.
    this.activeRenderMode = readDisplayPrefs().renderMode3d ?? 'clipmap';
    this.pendingRenderMode = this.activeRenderMode === 'clipmap' ? null : this.activeRenderMode;
    this.detachIframeInteractionBridge();
    this.cancelCameraFlyTo();
    this.cameraHistory.clear();
    this.clearHistoryEchoSuppression();
    this.syncCameraHistoryButtonsUI();
    this.lastKnownCameraPose = null;
    this.reprobeWebGpuAdapter({ resetDeviceLoss: true });
    this.stopHandsFree();
    this.iframeReady = false;
    this.lodStage = null;
    this.setEmptyState(null);
    this.syncActivePresetUI(null);
    this.updatePresetPillVisibility();

    const target = store.get().activeObject;
    // Zero-flash continuity, for a reload of the same object only: another object's picture must not stand under this name.
    const sameObject = target.id === this.pictureObjectId;
    this.pictureObjectId = target.id;
    let outgoingDataUrl: string | null = null;
    if (wasReady && sameObject && this.iframe) {
      try {
        const doc = this.iframe.contentDocument;
        const canvas = doc?.querySelector<HTMLCanvasElement>('canvas');
        if (canvas && canvas.width > 0 && canvas.height > 0) {
          outgoingDataUrl = canvas.toDataURL('image/jpeg', 0.72);
        }
      } catch {
        // cross-origin or preserveDrawingBuffer fallback: dim iframe directly
      }
    }
    this.showStaleLoadingState(`Loading ${target.name}…`, outgoingDataUrl);
    if (!sameObject) this.iframe.style.opacity = '0';

    // Tell the outgoing stage to immediately cancel fetches and free its WebGL2 context
    this.postRaw({ type: 'cgs-cancel-load', loadId: targetLoadId });

    // Coalesce rapid scale/object switches so only the final target mounts
    this.reloadTimer = window.setTimeout(() => {
      this.reloadTimer = null;
      if (this.disposed || this.destroyed || targetLoadId !== this.activeLoadId || !this.iframe) return;
      const latest = store.get();
      this.mountedKey = this.objectReloadKey(latest.activeObject, latest.cloudyModel);
      const url = new URL(
        this.buildIframeUrl(latest, targetLoadId),
        window.location?.href || 'http://localhost/',
      );
      url.searchParams.set('_v', String(Date.now()));
      // drop the old object's "Refining N%" pill; the new stage reports its own
      if (this.lodHudEl) this.lodHudEl.hidden = true;
      this.navigateFrame(url.toString());
    }, RAPID_SWITCH_DEBOUNCE_MS);
  }

  /** Navigating a mounted frame adds an entry to the browser history, so Back would change the picture alone; a frame put in anew does not. */
  private navigateFrame(url: string): void {
    const frame = this.iframe;
    const parent = frame?.parentNode;
    if (!frame || !parent) return;
    const next = frame.nextSibling;
    frame.remove();
    frame.src = url;
    parent.insertBefore(frame, next);
  }

  private resolveIframeTargetOrigin(): string {
    const hostOrigin =
      typeof window !== 'undefined' && window.location ? window.location.origin : '';
    const iframeSrc = this.iframe?.getAttribute?.('src') ?? this.iframe?.src;
    return resolveViewportExpectedOrigin(hostOrigin, iframeSrc, API_BASE);
  }

  private postRaw(payload: Record<string, unknown>): void {
    try {
      const targetOrigin = this.resolveIframeTargetOrigin();
      const safeOrigin = targetOrigin && targetOrigin !== 'null' ? targetOrigin : '/';
      this.iframe?.contentWindow?.postMessage(payload, safeOrigin);
    } catch {
      // ignore cross-frame race during reload
    }
  }

  private post(payload: Record<string, unknown>): void {
    if (!this.iframeReady) return;
    this.postRaw(payload);
  }

  /** Theme with the app's accent colors and font stack, so the controls inside the 3D frame match the app. */
  private postTheme(theme: ThemeMode): void {
    const css = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
    const v = (name: string) => css?.getPropertyValue(name).trim() ?? '';
    this.post({
      type: 'cgs-set-theme',
      theme,
      accent: { base: v('--accent'), text: v('--accent-text'), soft: v('--accent-soft'), border: v('--accent-border') },
      font: v('--font-sans'),
    });
  }

  private syncLiveStateAfterReady(): void {
    const state = store.get();
    this.lastSentLayers = state.layers;
    this.postTheme(state.theme);
    this.post({ type: 'cgs-set-ui-mode', mode: state.uiMode });
    this.post({ type: 'cgs:set-colorblind-safe', enabled: state.colorblindSafe });
    this.post(settingsStore.getIframeSyncPayload());
    this.post({ type: 'cgs-toggle-layer', layer: 'gas', value: state.layers.gas });
    this.post({
      type: 'cgs:set-star-render',
      on: state.layers.stars,
      dust: state.layers.dust,
      dustLaw: state.layers.dustLaw,
      mix: state.layers.starMix,
      mu0: state.layers.starMu0,
      dustStrength: state.layers.dustOpacity,
    });
    this.post({ type: 'cgs-toggle-layer', layer: 'virialShell', value: state.layers.virialShell });
    this.post({ type: 'cgs-toggle-layer', layer: 'sightline', value: state.layers.sightline });
    takeLayerResync(); // every layer key was just sent: a resync requested while unmounted must not fire on a later toggle
    if (this.pendingExplorerLayer) {
      const layer = this.pendingExplorerLayer;
      this.pendingExplorerLayer = null;
      this.post({ type: 'cgs:set-explorer-layer', layer });
    } else if (this.pendingSpecies) {
      const sp = this.pendingSpecies;
      this.pendingSpecies = null;
      this.post({ type: 'cgs:set-species', species: sp });
    }
    if (this.pendingStarRender) {
      const sr = this.pendingStarRender;
      this.pendingStarRender = null;
      this.post({ type: 'cgs:set-star-render', ...sr });
    }
    this.postSyncRay(state);
    if (state.autoOrbit) {
      this.post({ type: 'cgs-set-orbit', value: true });
    }
    if (this.pendingVelocityHighlight) {
      this.post(this.pendingVelocityHighlight);
    }
    if (this.pendingCameraPreset) {
      const preset = this.pendingCameraPreset;
      this.pendingCameraPreset = null;
      this.post({ type: 'cgs:camera-preset', preset, silent: true });
    }
    if (this.pendingRenderMode || this.activeRenderMode !== 'clipmap') {
      const renderMode = this.pendingRenderMode ?? this.activeRenderMode;
      this.pendingRenderMode = null;
      this.post({ type: 'cgs:set-render-mode', mode: renderMode, silent: true });
    }
    if (
      this.pendingSplatRenderMode ||
      this.activeSplatRenderMode.engineMode !== 'volume-raymarch' ||
      this.activeSplatRenderMode.radiativeTransfer !== 'optically-thin'
    ) {
      const splatCfg = this.pendingSplatRenderMode ?? this.activeSplatRenderMode;
      this.pendingSplatRenderMode = null;
      this.post({
        type: 'cgs:set-splat-render-mode',
        engineMode: splatCfg.engineMode,
        radiativeTransfer: splatCfg.radiativeTransfer,
        scope: '3d-2d-rendering-only',
        silent: true,
      });
    }
    if (this.pendingDepthBounds) {
      const db = this.pendingDepthBounds;
      this.pendingDepthBounds = null;
      this.post({ type: 'cgs:set-depth-bounds', startFrac: db.startFrac, endFrac: db.endFrac });
    }
    if (this.pendingStudioCamera) {
      const syncedCam = {
        ...this.pendingStudioCamera,
        autoOrbit: state.autoOrbit,
        explicitOrbit: false,
      };
      const { reset: _dropReset, ...persistentCamera } = syncedCam;
      this.pendingStudioCamera = { ...persistentCamera, bookmark: null };
      this.post({ type: 'cgs:camera', ...syncedCam });
    }
    if (this.pendingProjection) {
      const proj = this.pendingProjection;
      this.pendingProjection = null;
      this.post({ type: 'cgs:set-projection', mode: proj.mode, fov: proj.fov });
    } else if (
      !this.pendingStudioCamera?.projection &&
      settingsStore.get().defaultCameraProjection === 'orthographic'
    ) {
      this.post({ type: 'cgs:set-projection', mode: 'ortho' });
    }
    if (this.pendingFov !== null) {
      const fov = this.pendingFov;
      this.pendingFov = null;
      this.post({ type: 'cgs:set-fov', fov });
    }
    if (this.pendingCameraPose) {
      const camPose = this.pendingCameraPose;
      this.pendingCameraPose = null;
      this.post({ type: 'cgs:camera', ...camPose });
    }
    if (this.pendingColorbarAutoRange) {
      const cb = this.pendingColorbarAutoRange;
      this.pendingColorbarAutoRange = null;
      this.post({ type: 'cgs:colorbar-autorange', ...cb });
    }
    if (this.pendingRoiMode !== null) {
      const active = this.pendingRoiMode;
      this.pendingRoiMode = null;
      this.post({ type: 'cgs:set-roi-mode', active, silent: true });
    }
    if (this.pendingPartTypeLayers.size > 0) {
      for (const [layer, enabled] of this.pendingPartTypeLayers.entries()) {
        this.post({ type: 'cgs:set-parttype-layer', layer, enabled, silent: true });
      }
      this.pendingPartTypeLayers.clear();
    }
    if (this.pendingDopplerRayProfile) {
      this.postDopplerRayProfile(this.pendingDopplerRayProfile);
    }
    if (this.pendingDopplerRayEnabled !== null || this.dopplerRayEnabled) {
      const enabled = this.pendingDopplerRayEnabled ?? this.dopplerRayEnabled;
      this.pendingDopplerRayEnabled = null;
      this.post({ type: 'cgs:set-doppler-ray', enabled, silent: true });
    }
    if (this.pendingLocalSurvey) {
      this.post({
        type: 'cgs-local-survey',
        entries: this.pendingLocalSurvey.entries,
        activeId: this.pendingLocalSurvey.activeId,
      });
    }
    if (this.pendingSubsetMask) {
      this.post(this.pendingSubsetMask);
    }
    if (this.pendingAdaptiveLod) {
      this.post({
        type: 'cgs:set-adaptive-lod',
        ...this.pendingAdaptiveLod,
      });
    }
    if (this.interactiveDpr.isActive()) {
      this.postAdaptiveQuality();
    } else {
      this.post({
        type: 'cgs:set-adaptive-quality',
        ...this.fpsGovernor.getDirective(),
      });
    }
    this.attachIframeInteractionBridge();
    // A tier change made while the frame was loading; the frame ignores the grid it already shows.
    if (this.localVizN) this.post({ type: 'cgs:set-local-resolution', n: this.localVizN });
    if (this.pendingRenderStudio) {
      const syncedStudio: RenderStudioState = {
        ...this.pendingRenderStudio,
        camera: {
          ...this.pendingRenderStudio.camera,
          autoOrbit: state.autoOrbit,
        },
        overlays: {
          ...this.pendingRenderStudio.overlays,
          showVirialSphere: state.layers.virialShell,
          showSightlines: state.layers.sightline,
        },
      };
      this.pendingRenderStudio = syncedStudio;
      // A new iframe starts from its own drawer defaults: replay only the Studio settings the user changed.
      const { sections, stars } = this.studioSent;
      if (sections.camera) sections.camera = syncedStudio.camera;
      if (sections.overlays) sections.overlays = syncedStudio.overlays;
      if (Object.keys(sections).length > 0) this.post({ type: 'cgs:renderStudio', state: sections });
      if (Object.keys(stars).length > 0) this.post({ type: 'cgs:set-star-render', ...stars });
    }
    const userExposure = settingsStore.get().viewportExposure;
    if (this.pendingStudioPostFx) {
      this.post({
        type: 'cgs:postfx',
        ...this.pendingStudioPostFx,
        exposure: this.pendingStudioPostFx.exposure ?? userExposure,
      });
    } else if (Math.abs(userExposure - 1) > 0.005) {
      this.post({ type: 'cgs:postfx', exposure: userExposure });
    }
    if (this.pendingStudioClip) {
      this.post({ type: 'cgs:clip', ...this.pendingStudioClip });
    }
    if (this.pendingTransferFunction2D) {
      this.postTransferFunction2D(this.pendingTransferFunction2D);
    }
    if (this.telemetrySubscribed) {
      this.post({ type: 'cgs:telemetry-subscribe', enabled: true });
    }
    if (!this.paneVisible) {
      this.post({ type: 'cgs:set-render-paused', paused: true });
    }
    if (this.pendingCaptures.size > 0) {
      for (const reqId of this.pendingCaptures.keys()) {
        this.postRaw({ type: 'cgs:capture-frame', requestId: reqId });
      }
    }
  }

  private syncRaySeq = 0;

  /** Send the selected sightline (sid, and survey endpoints when known) so the 3D ray matches the spectra. */
  private postSyncRay(state: StudioState): void {
    const seq = ++this.syncRaySeq;
    const obj = state.activeObject;
    if (!store.getSelectedSightlineId() && store.shouldMatchNearestSightline() && hasHostedVizPack(obj)) {
      // Nearest-match mode: draw the hosted ray Spectra casts for this geometry (same pick), without pinning its sid.
      const ray = { ...state.ray };
      void fetchHostedCatalog(obj)
        .then((cat) => (cat ? selectHostedSightlineEntry(cat, obj, ray, null, true)?.entry.id ?? null : null))
        .catch(() => null)
        .then((nearestSid) => {
          if (seq !== this.syncRaySeq || store.get().activeObject.id !== obj.id) return;
          this.postSyncRayPayload(state, nearestSid);
        });
      return;
    }
    this.postSyncRayPayload(state, store.getSelectedSightlineId());
  }

  private onCastLine = (): void => {
    this.postSyncRayPayload(store.get(), store.getSelectedSightlineId());
  };

  private postSyncRayPayload(state: StudioState, activeSid: string | null): void {
    const surveyMatch =
      activeSid && this.pendingLocalSurvey
        ? this.pendingLocalSurvey.entries.find((e) => e.id === activeSid) ?? null
        : null;
    const line = activeSid ? null : castLineFor(state.activeObject.id, state.ray);
    // A moved ray is drawn once Spectra has named its line; the angles alone could name another.
    if (!line && !activeSid && store.isCustomRayActive()) return;
    this.post({
      type: 'cgs-sync-ray',
      sid: activeSid ?? undefined,
      impactB: state.ray.impactB,
      azimuthDeg: state.ray.azimuthDeg,
      inclinationDeg: state.ray.inclinationDeg,
      ...(surveyMatch?.p0 && surveyMatch?.p1
        ? {
            p0: surveyMatch.p0,
            p1: surveyMatch.p1,
            bKpc: surveyMatch.b_kpc,
            ...(surveyMatch.source === 'tng-salsa' ? {} : { frame: 'cells' }),
          }
        : line
          ? { p0: line.p0, p1: line.p1, bKpc: line.b_kpc, frame: 'cells' }
          : {}),
    });
  }

  /** Forward Rayon-parallel local survey sightline endpoints to the 3D viewport. */
  setLocalSurvey(entries: HostedSightlineEntry[], activeId: string | null = null): void {
    this.pendingLocalSurvey = { entries, activeId };
    this.post({
      type: 'cgs-local-survey',
      entries,
      activeId,
    });
  }

  /** Overlay matched IllustrisTNG SALSA sightline rays in 3D cutout coordinates. */
  setSalsaSightlines(entries: HostedSightlineEntry[], activeId: string | null = null): void {
    this.setLocalSurvey(entries, activeId ?? entries[0]?.id ?? null);
  }

  /** Clear overlaid IllustrisTNG SALSA sightline rays from the 3D viewport. */
  clearSalsaSightlines(): void {
    this.setLocalSurvey([], null);
  }

  /** Broadcast active GlueViz-style linked subset mask/cloud to the 3D viewport. */
  setSubsetMask(detail: Record<string, unknown> | null): void {
    if (!detail || !detail.active) {
      this.pendingSubsetMask = null;
      this.post({ type: 'cgs-set-subset-mask', active: false, mode: 'off' });
      return;
    }
    const payload: Record<string, unknown> = {
      type: 'cgs-set-subset-mask',
      ...detail,
    };
    this.pendingSubsetMask = payload;
    this.post(payload);
  }

  /** Sync Wave 53A Adaptive Spatial LOD 3D brick wireframe overlay & streaming metadata. */
  setAdaptiveLodState(state: AdaptiveLodViewportState): void {
    this.pendingAdaptiveLod = state;
    this.post({
      type: 'cgs:set-adaptive-lod',
      ...state,
    });
  }

  /** Wave 88C: walk the server's IGM-to-galaxy zoom ladder toward a loaded-frame target [kpc]. */
  zoomToSvoTarget(targetKpc?: [number, number, number]): void {
    this.post({ type: 'cgs:svo-zoom', targetKpc: targetKpc ?? null });
  }

  getAdaptiveLodState(): AdaptiveLodViewportState | null {
    return this.pendingAdaptiveLod;
  }

  getAdaptiveQualityDirective(): AdaptiveQualityDirective {
    return this.fpsGovernor.getDirective();
  }

  private setRenderStudioHidden(hidden: boolean): void {
    if (this.renderStudioPanel) {
      this.renderStudioPanel.setHidden(hidden);
    } else if (this.renderStudioPlaceholderEl) {
      this.renderStudioPlaceholderEl.hidden = hidden;
    }
  }

  private mountRenderStudioTogglePlaceholder(): void {
    ensureRenderStudioToggleStyles();
    const root = document.createElement('div');
    root.className = 'cgs-rs-root';
    root.setAttribute('data-render-studio', '');
    root.dataset.open = 'false';
    root.hidden = store.get().uiMode === 'explorer' || this.emptyStateReason !== null;

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'cgs-rs-toggle';
    toggle.setAttribute('data-rs-toggle', '');
    toggle.setAttribute('data-tooltip', 'Open 3D Render Studio controls');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'cgs-render-studio-panel');
    toggle.innerHTML = `${renderShellGlassIcon('rail-render3d', 16)}<span>Render Studio</span>`;
    toggle.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void this.ensureRenderStudioPanel(true);
    });

    root.appendChild(toggle);
    this.renderStudioPlaceholderEl = root;
    this.el.appendChild(root);
  }

  async ensureRenderStudioPanel(openOnMount = false): Promise<RenderStudioPanel | null> {
    if (this.disposed || this.destroyed) return null;
    if (this.renderStudioPanel) {
      if (openOnMount) this.renderStudioPanel.setOpen(true);
      return this.renderStudioPanel;
    }
    if (this.renderStudioLoading) {
      const panel = await this.renderStudioLoading;
      if (panel && openOnMount) panel.setOpen(true);
      return panel;
    }
    this.renderStudioLoading = import('./RenderStudioPanel')
      .then(({ RenderStudioPanel: PanelCtor }) => {
        if (this.destroyed) return null;
        const panel = new PanelCtor(this, { initialOpen: openOnMount });
        const st = store.get();
        panel.syncExternalState({
          autoOrbit: st.autoOrbit,
          showVirialSphere: st.layers.virialShell,
          showSightlines: st.layers.sightline,
          engineMode: this.activeSplatRenderMode.engineMode,
          radiativeTransfer: this.activeSplatRenderMode.radiativeTransfer,
        });
        panel.setHidden(st.uiMode === 'explorer' || this.emptyStateReason !== null);
        if (this.view3dRules) panel.applyView3dRules(this.view3dRules);
        // The iframe has not seen any Studio state yet: the first emit sends only what the user changes.
        this.studioBaseline = panel.getState();
        this.renderStudioPanel = panel;
        if (this.renderStudioPlaceholderEl) {
          this.renderStudioPlaceholderEl.replaceWith(panel.el);
          this.renderStudioPlaceholderEl = null;
        } else {
          this.el.appendChild(panel.el);
        }
        return panel;
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[Viewport3D] Failed to load RenderStudioPanel:', err);
        store.updateTelemetry({ lastError: msg });
        this.onNotify?.('Failed to load 3D Render Studio', msg);
        return null;
      })
      .finally(() => {
        this.renderStudioLoading = null;
      });
    return this.renderStudioLoading;
  }

  getRenderStudioPanel(): RenderStudioPanel | null {
    return this.renderStudioPanel;
  }

  applyRenderStudio(state: RenderStudioState, look = false): void {
    const prevStudio = this.studioBaseline;
    const st = store.get();
    const nextState: RenderStudioState = {
      ...state,
      camera: {
        ...state.camera,
        autoOrbit: st.autoOrbit || state.camera.autoOrbit,
      },
    };
    this.pendingRenderStudio = nextState;
    this.pendingStudioPostFx = null;
    this.pendingStudioClip = null;
    const tf2dPreset = nextState.volume.transferFunction2dPreset;
    if (tf2dPreset) {
      if (
        !this.pendingTransferFunction2D ||
        !this.pendingTransferFunction2D.enabled ||
        this.pendingTransferFunction2D.presetId !== tf2dPreset ||
        !this.pendingTransferFunction2D.lut
      ) {
        const applied = applyTransferFunction2DPresetToState(
          nextState as unknown as Record<string, unknown>,
          tf2dPreset,
        );
        this.pendingTransferFunction2D = {
          enabled: true,
          presetId: tf2dPreset,
          config: applied.config,
          lut: applied.lut,
        };
      }
    } else if (this.pendingTransferFunction2D?.enabled) {
      this.pendingTransferFunction2D = {
        enabled: false,
        presetId: null,
        config: null,
        lut: null,
      };
    }
    if (
      st.layers.virialShell !== nextState.overlays.showVirialSphere ||
      st.layers.sightline !== nextState.overlays.showSightlines
    ) {
      this.ignoreNextLayerSync = true;
      store.updateLayers({
        virialShell: nextState.overlays.showVirialSphere,
        sightline: nextState.overlays.showSightlines,
      });
    }
    this.studioBaseline = nextState;
    // Send only what changed: a gamma move must not re-apply stars, guides or post-FX in the viewer.
    const diff = <T extends object>(next: T, prev: T | undefined): Partial<T> =>
      Object.fromEntries(
        Object.entries(next).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(prev?.[k as keyof T])),
      ) as Partial<T>;
    const changed: Record<string, object> = { ...diff(nextState, prevStudio ?? undefined) };
    if (look) {
      changed.volume = nextState.volume;
      changed.stars = nextState.stars;
    } else if (prevStudio) {
      // The 3D drawer owns these and does not report them all back, so an unchanged value here may be stale.
      if (changed.volume) {
        const { opacity, densityFloor, densityCeiling, ...own } = nextState.volume;
        const owned = { opacity, densityFloor, densityCeiling };
        const { opacity: o, densityFloor: f, densityCeiling: c } = prevStudio.volume;
        changed.volume = { ...own, ...diff(owned, { opacity: o, densityFloor: f, densityCeiling: c }) };
      }
      if (changed.stars) {
        delete changed.stars;
        const { starsVisible: on, dustVisible: dust, gasStarsBlend: _mix, brightness: _mu0, ...rest } = nextState.stars;
        const p = prevStudio.stars;
        const patch: Record<string, unknown> = diff(
          { on, dust, ...rest },
          { ...p, on: p.starsVisible, dust: p.dustVisible },
        );
        // Sharpness also sets the asinh softening, as the viewer does for a whole look (viewer3d.js applyRenderStudio).
        if (typeof patch.crispness === 'number') patch.Q = 8 * patch.crispness;
        if (Object.keys(patch).length > 0) {
          Object.assign(this.studioSent.stars, patch);
          this.post({ type: 'cgs:set-star-render', ...patch });
        }
      }
    }
    if (changed.stars) this.studioSent.stars = {};
    for (const [k, v] of Object.entries(changed)) {
      this.studioSent.sections[k] = { ...this.studioSent.sections[k], ...v };
    }
    if (Object.keys(changed).length > 0) this.post({ type: 'cgs:renderStudio', state: changed });
  }

  /** Apply the shared 3D control rules to the camera rail and the Studio, and re-broadcast them to other surfaces. */
  private applyView3dRules(msg: View3dRulesMessage): void {
    this.view3dRules = msg;
    gateControl(this.presetButtons.get('face-on') ?? null, msg.rules.halo);
    gateControl(this.presetButtons.get('edge-on') ?? null, msg.rules.halo);
    if (this.renderStudioPanel) {
      this.renderStudioPanel.applyView3dRules(msg);
      this.studioBaseline = this.renderStudioPanel.getState();
    }
    // The drawer owns the colormap: a replay after a reload must not bring back an older one.
    const sentVolume = this.studioSent.sections.volume as { colormap?: string } | undefined;
    if (sentVolume && msg.view?.cmap) sentVolume.colormap = msg.view.cmap;
    publishView3dRules(msg);
  }

  /** Latest shared 3D control rules (null until the iframe has evaluated them). */
  getView3dRules(): View3dRulesMessage | null {
    return this.view3dRules;
  }

  onRenderStudioOpenChange(open: boolean): void {
    if (!open) return;
    // A64-01: Close iframe #v3-save-pop whenever Render Studio opens so the host drawer never obscures it.
    this.post({ type: 'cgs-close-save-pop' });
    if (!this.drawerOpen) return;
    const width = this.el.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0);
    if (width > 0 && width < 720) {
      this.post({ type: 'cgs-toggle-controls', open: false });
    }
  }

  applyStudioCamera(camera: RenderStudioCameraState & { reset?: boolean; explicitOrbit?: boolean }): void {
    const st = store.get();
    const effectiveAutoOrbit =
      !camera.autoOrbit && camera.explicitOrbit === false && st.autoOrbit
        ? true
        : camera.autoOrbit;
    const effectiveCamera = { ...camera, autoOrbit: effectiveAutoOrbit };
    const { reset, ...persistentCamera } = effectiveCamera;
    this.pendingStudioCamera = this.iframeReady
      ? { ...persistentCamera, bookmark: null }
      : effectiveCamera;
    if (st.autoOrbit !== effectiveAutoOrbit && (effectiveAutoOrbit || camera.explicitOrbit !== false)) {
      this.ignoreNextOrbitSync = true;
      store.patch({ autoOrbit: effectiveAutoOrbit });
    }
    if (reset) {
      this.syncActivePresetUI('reset');
    } else if (effectiveCamera.bookmark) {
      this.syncActivePresetUI(effectiveCamera.bookmark);
    }
    this.post({ type: 'cgs:camera', ...effectiveCamera });
  }

  applyStudioPostFx(postfx: RenderStudioPostFxState): void {
    this.pendingStudioPostFx = postfx;
    this.post({ type: 'cgs:postfx', ...postfx });
  }

  applyStudioClip(clip: RenderStudioClipState): void {
    this.pendingStudioClip = clip;
    this.post({ type: 'cgs:clip', ...clip });
  }

  applySplatRenderMode(config: SplatRenderModeConfig): void {
    this.setSplatRenderMode(config);
  }

  setSplatRenderMode(config: Partial<SplatRenderModeConfig>): void {
    const nextEngineMode: AstroRenderEngineMode =
      config.engineMode === 'volume-raymarch' ||
      config.engineMode === 'astro-3dgs' ||
      config.engineMode === 'hybrid-volume-3dgs'
        ? config.engineMode
        : this.activeSplatRenderMode.engineMode;
    const nextRt: SplatRadiativeTransferMode =
      config.radiativeTransfer === 'optically-thin' || config.radiativeTransfer === 'beer-lambert'
        ? config.radiativeTransfer
        : this.activeSplatRenderMode.radiativeTransfer;

    const next: SplatRenderModeConfig = {
      engineMode: nextEngineMode,
      radiativeTransfer: nextRt,
    };
    this.activeSplatRenderMode = next;
    // Strictly preserve Wave 85B invariants: never touch overlays, user settings, or active auto-orbit.
    this.renderStudioPanel?.syncExternalState({
      engineMode: next.engineMode,
      radiativeTransfer: next.radiativeTransfer,
    });
    if (!this.iframeReady) {
      this.pendingSplatRenderMode = { ...next };
      return;
    }
    this.pendingSplatRenderMode = null;
    this.post({
      type: 'cgs:set-splat-render-mode',
      engineMode: next.engineMode,
      radiativeTransfer: next.radiativeTransfer,
      scope: '3d-2d-rendering-only',
    });
  }

  getSplatRenderMode(): SplatRenderModeConfig {
    return { ...this.activeSplatRenderMode };
  }

  private postTransferFunction2D(payload: RenderStudioTransferFunction2DPayload): void {
    if (!payload.enabled || !payload.presetId || !payload.config || !payload.lut) {
      this.post({
        type: 'cgs:set-transfer-function-2d',
        enabled: false,
        presetId: null,
        config: null,
        lut: null,
      });
      return;
    }
    this.post({
      type: 'cgs:set-transfer-function-2d',
      enabled: true,
      presetId: payload.presetId,
      config: payload.config,
      lut: {
        valueBins: payload.lut.valueBins,
        gradientBins: payload.lut.gradientBins,
        rgba: payload.lut.rgba,
        stats: payload.lut.stats,
      },
    });
  }

  /**
   * Forward Drishti 2D value-vs-gradient transfer function preset & RGBA8 LUT
   * to the unified 3D iframe without touching overlay toggles or active auto-orbit.
   */
  applyStudioTransferFunction2D(payload: RenderStudioTransferFunction2DPayload): void {
    this.pendingTransferFunction2D = payload;
    this.postTransferFunction2D(payload);
  }

  setTransferFunction2DPreset(presetId: TransferFunction2DPresetId | null): void {
    if (presetId === null) {
      this.applyStudioTransferFunction2D({
        enabled: false,
        presetId: null,
        config: null,
        lut: null,
      });
      return;
    }
    const applied = applyTransferFunction2DPresetToState(
      (this.pendingRenderStudio ?? {}) as Record<string, unknown>,
      presetId,
    );
    this.applyStudioTransferFunction2D({
      enabled: true,
      presetId,
      config: applied.config,
      lut: applied.lut,
    });
  }

  private handleVelocityHighlightEvent(ev: Event): void {
    const detail = (ev as CustomEvent<VelocityHighlightDetail | null>).detail ?? null;
    this.highlightVelocity(detail);
  }

  highlightVelocity(detail: VelocityHighlightDetail | null): void {
    const raw = detail as Record<string, unknown> | null;
    const rawIon =
      typeof raw?.ion === 'string'
        ? raw.ion.trim()
        : typeof raw?.label === 'string'
          ? raw.label.trim()
          : '';
    const vRaw = raw?.v_kms ?? raw?.vKms ?? raw?.velocity;
    const vNum = toFiniteNumber(vRaw);
    const hasV = vNum !== null;

    const isClear =
      !raw ||
      raw.clear === true ||
      raw.active === false ||
      (!hasV && rawIon.length === 0);

    if (isClear) {
      this.pendingVelocityHighlight = null;
      this.post({
        type: 'cgs-highlight-velocity',
        active: false,
        v_kms: null,
        ion: null,
        logN: null,
        ew_mA: null,
      });
      return;
    }

    const logNNum = toFiniteNumber(raw.logN ?? raw.logNTotal);
    const ewNum = toFiniteNumber(raw.ew_mA ?? raw.ewMilliA);
    const winNum = toFiniteNumber(raw.velWindow ?? raw.vMax);
    const tNum = toFiniteNumber(raw.t ?? raw.s);

    const payload: Record<string, unknown> = {
      type: 'cgs-highlight-velocity',
      active: true,
      v_kms: hasV ? vNum : 0,
      ion: rawIon || null,
      logN: logNNum,
      ew_mA: ewNum,
      pinned: Boolean(raw.pinned),
      band: typeof raw.band === 'string' ? raw.band : null,
      velWindow:
        winNum !== null && winNum > 0
          ? winNum
          : store.get().spectraControls.velWindow,
    };
    if (tNum !== null) {
      payload.t = tNum;
    }

    this.pendingVelocityHighlight = payload;
    this.post(payload);
  }

  public isTrustedIframeMessage(
    ev: MessageEvent,
    expectedWin: Window | null | undefined = this.iframe?.contentWindow,
  ): boolean {
    if (!expectedWin || ev.source !== expectedWin) return false;
    const expectedOrigin = this.resolveIframeTargetOrigin();
    if (typeof ev.origin === 'string' && ev.origin.length > 0) {
      if (expectedOrigin && expectedOrigin !== 'null') {
        if (ev.origin !== expectedOrigin) return false;
      } else if (ev.origin !== 'null') {
        return false;
      }
    } else if (
      typeof window !== 'undefined' &&
      typeof window.MessageEvent === 'function' &&
      ev instanceof window.MessageEvent &&
      expectedOrigin &&
      expectedOrigin !== 'null'
    ) {
      return false;
    }
    const msg = ev.data;
    if (
      msg &&
      typeof msg === 'object' &&
      typeof (msg as Record<string, unknown>).loadId === 'number' &&
      (msg as Record<string, unknown>).loadId !== 0 &&
      (msg as Record<string, unknown>).loadId !== this.activeLoadId
    ) {
      return false;
    }
    return true;
  }

  private handleMessage(ev: MessageEvent): void {
    if (this.disposed || this.destroyed || !this.isTrustedIframeMessage(ev)) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'cgs-ray-selected') {
      // Spectra moves the ray from the one it started from, and names its line.
      if (isRaySlider(msg.moved)) return;
      const impactB = Number(msg.impactB);
      const azimuthDeg = Number(msg.azimuthDeg);
      const inclinationDeg = Number(msg.inclinationDeg);
      if (Number.isFinite(impactB) && Number.isFinite(azimuthDeg) && Number.isFinite(inclinationDeg)) {
        const rawSid =
          typeof msg.sid === 'string' && msg.sid.trim().length > 0
            ? msg.sid.trim()
            : typeof msg.rayId === 'string' && msg.rayId.trim().length > 0
              ? msg.rayId.trim()
              : undefined;
        this.ignoreNextRaySync = true;
        store.updateRay({
          impactB,
          azimuthDeg,
          inclinationDeg,
          ...(rawSid ? { rayId: rawSid } : {}),
        });
      }
    } else if (msg.type === 'cgs-unified3d-ready' || msg.type === 'cgs-local3d-ready') {
      const detail = typeof msg.message === 'string' && msg.message.trim() ? msg.message.trim() : undefined;
      const isDependencyFailure =
        msg.reason === 'dependency-error' ||
        (msg.webgl2 === false &&
          Boolean(detail && /three\.js|cdn\.jsdelivr\.net|orbitcontrols/i.test(detail) && !/webgl2/i.test(detail)));
      if (msg.webgl2 === false || isDependencyFailure) {
        this.iframeReady = false;
        this.resolveReadyWaiters(false);
        this.clearStaleLoadingState();
        this.setEmptyState(isDependencyFailure ? 'dependency-error' : 'no-webgl', detail);
        return;
      }
      this.iframeReady = true;
      this.resolveReadyWaiters(true);
      this.voronoiCapable = Boolean(msg.voronoiCapable);
      if (!this.voronoiCapable) {
        this.activeRenderMode = 'clipmap';
        this.pendingRenderMode = null;
      }
      this.clearStaleLoadingState();
      if (msg.hasVolumeData === false) {
        this.setEmptyState('no-data', detail);
      } else {
        this.setEmptyState(null);
      }
      store.updateTelemetry({ lastError: null });
      if (typeof msg.gridN === 'number') {
        window.dispatchEvent(
          new CustomEvent('cgs:viewport-quality', {
            detail: {
              mode: msg.mode,
              gridN: msg.gridN,
              lodLevels: msg.lodLevels ?? 5,
              hasRealStars: Boolean(msg.hasRealStars),
              numStars: Number(msg.numStars || 0),
            },
          }),
        );
      }
      this.syncLiveStateAfterReady();
    } else if (msg.type === 'cgs:viewport-empty') {
      const reason =
        msg.reason === 'dependency-error'
          ? 'dependency-error'
          : msg.reason === 'no-webgl'
            ? 'no-webgl'
            : 'no-data';
      const detail = typeof msg.message === 'string' && msg.message.trim() ? msg.message.trim() : undefined;
      this.iframeReady = false;
      this.resolveReadyWaiters(false);
      this.clearStaleLoadingState();
      this.setEmptyState(reason, detail);
    } else if (msg.type === 'cgs:local-res-changed') {
      const nextN = Number(msg.n);
      if (nextN === 128 || nextN === 256) {
        this.localVizN = nextN;
        window.dispatchEvent(new CustomEvent('cgs:local-res-changed', { detail: { n: nextN } }));
      }
    } else if (msg.type === 'cgs-handsfree-state') {
      const incoming = msg as IncomingHandsFreeMessage;
      if (this.handsFreeBridge) {
        this.handsFreeBridge.handleIncomingState(incoming);
      } else if (this.handsFreeBridgeLoading) {
        void this.handsFreeBridgeLoading.then((bridge) => {
          bridge?.handleIncomingState(incoming);
        });
      } else {
        const hasError = typeof incoming.error === 'string' && incoming.error.trim().length > 0;
        if (Boolean(incoming.active) || Boolean(incoming.starting) || hasError) {
          void this.ensureHandsFreeBridge().then((bridge) => {
            bridge?.handleIncomingState(incoming);
          });
        }
      }
      store.patch({ handsFree: Boolean(msg.active) });
    } else if (msg.type === 'cgs-step-sightline') {
      const rawDelta = Number((msg as { delta?: unknown }).delta);
      const delta: -1 | 1 | null = rawDelta === 1 ? 1 : rawDelta === -1 ? -1 : null;
      if (delta !== null) {
        window.dispatchEvent(
          new CustomEvent<{ delta: -1 | 1 }>('cgs:step-sightline', { detail: { delta } }),
        );
      }
    } else if (msg.type === 'cgs-orbit-state') {
      const active = Boolean(msg.active);
      this.renderStudioPanel?.syncExternalState({ autoOrbit: active });
      if (this.pendingRenderStudio) {
        this.pendingRenderStudio = {
          ...this.pendingRenderStudio,
          camera: { ...this.pendingRenderStudio.camera, autoOrbit: active },
        };
      }
      if (this.pendingStudioCamera) {
        this.pendingStudioCamera = { ...this.pendingStudioCamera, autoOrbit: active };
      }
      if (store.get().autoOrbit !== active) {
        this.ignoreNextOrbitSync = true;
        store.patch({ autoOrbit: active });
      }
    } else if (msg.type === 'cgs-overlay-state') {
      const layerPatch: Partial<Pick<StudioState['layers'], 'virialShell' | 'sightline'>> = {};
      const studioPatch: { showVirialSphere?: boolean; showSightlines?: boolean } = {};
      const curLayers = store.get().layers;
      if (typeof msg.virialShell === 'boolean') {
        studioPatch.showVirialSphere = msg.virialShell;
        if (curLayers.virialShell !== msg.virialShell) {
          layerPatch.virialShell = msg.virialShell;
        }
      }
      if (typeof msg.sightline === 'boolean') {
        studioPatch.showSightlines = msg.sightline;
        if (curLayers.sightline !== msg.sightline) {
          layerPatch.sightline = msg.sightline;
        }
      }
      if (Object.keys(studioPatch).length > 0) {
        this.renderStudioPanel?.syncExternalState(studioPatch);
        if (this.pendingRenderStudio) {
          this.pendingRenderStudio = {
            ...this.pendingRenderStudio,
            overlays: {
              ...this.pendingRenderStudio.overlays,
              ...(typeof studioPatch.showVirialSphere === 'boolean'
                ? { showVirialSphere: studioPatch.showVirialSphere }
                : {}),
              ...(typeof studioPatch.showSightlines === 'boolean'
                ? { showSightlines: studioPatch.showSightlines }
                : {}),
            },
          };
        }
      }
      if (Object.keys(layerPatch).length > 0) {
        this.ignoreNextLayerSync = true;
        store.updateLayers(layerPatch);
      }
    } else if (msg.type === 'cgs:capture-frame-result') {
      // a failed capture leaves the picture before it, and what was said about that picture
      if (typeof msg.dataUrl === 'string') {
        this.lastFrameIonNote = msg.ionNote === ION_CUBE_NOTE ? ION_CUBE_NOTE : '';
        this.lastFrameView = readCapturedView(msg.view);
      }
      const reqId = typeof msg.requestId === 'string' || typeof msg.requestId === 'number'
        ? String(msg.requestId)
        : '';
      const entry = reqId ? this.pendingCaptures.get(reqId) : undefined;
      if (entry) {
        window.clearTimeout(entry.timer);
        this.pendingCaptures.delete(reqId);
        const url = typeof msg.dataUrl === 'string' && msg.dataUrl.startsWith('data:image/')
          ? msg.dataUrl
          : null;
        entry.resolve(url);
      }
    } else if (msg.type === 'cgs:gpu-tier') {
      setGpuTierInfo(msg);
    } else if (msg.type === 'cgs:webgpu-state') {
      setWebGpuInfo(msg);
    } else if (msg.type === 'cgs:telemetry') {
      const fps = Number(msg.fps);
      const frameMs = Number(msg.frameMs);
      const frameIntervalMs = Number(msg.frameIntervalMs);
      const renderer = typeof msg.renderer === 'string' ? msg.renderer : 'WebGL2';
      let qualityChanged = false;
      const trimmedRenderer = renderer.trim();
      if (
        trimmedRenderer.length > 0 &&
        trimmedRenderer.toLowerCase() !== 'webgl2' &&
        trimmedRenderer.toLowerCase() !== 'unknown' &&
        trimmedRenderer !== this.lastTelemetryRenderer
      ) {
        this.lastTelemetryRenderer = trimmedRenderer;
        const probeStep = this.fpsGovernor.updateProbe({ rendererString: trimmedRenderer });
        if (probeStep.changed) qualityChanged = true;
      }
      const sampleMs =
        Number.isFinite(frameIntervalMs) && frameIntervalMs > 0
          ? frameIntervalMs
          : frameMs;
      if (msg.continuous !== false && Number.isFinite(sampleMs) && sampleMs > 0) {
        const step = this.fpsGovernor.recordFrame(sampleMs);
        if (step.changed) qualityChanged = true;
      }
      if (qualityChanged) {
        this.postAdaptiveQuality();
      }
      const safeFps = Number.isFinite(fps) && fps >= 0 ? fps : 0;
      const safeFrameMs =
        Number.isFinite(frameMs) && frameMs > 0
          ? frameMs
          : Number.isFinite(sampleMs) && sampleMs > 0
            ? sampleMs
            : 0;
      for (const cb of this.telemetryListeners) {
        try {
          cb({ fps: safeFps, frameMs: safeFrameMs, renderer });
        } catch {
          // isolate telemetry listeners
        }
      }
    } else if (msg.type === 'cgs:webgpu-device-lost') {
      const reason = typeof msg.reason === 'string' ? msg.reason : undefined;
      const lost = this.fpsGovernor.notifyWebGpuDeviceLost(reason);
      if (lost.changed) {
        this.postAdaptiveQuality(lost.directive);
      }
    } else if (msg.type === 'cgs:custom-ray-hello') {
      this.postRaw({ type: 'cgs:custom-ray-source', ...customRaySupport(store.get().activeObject) });
    } else if (msg.type === 'cgs:custom-ray') {
      const v = validateCustomRay(msg);
      if (!v.ok) {
        this.postCustomRayResult(typeof msg.id === 'string' ? msg.id : '', false, v.error);
      } else if (this.customRayListeners.size === 0) {
        this.postCustomRayResult(v.ray.id, false, 'custom rays are not available in this view');
      } else {
        for (const cb of this.customRayListeners) {
          try {
            cb(v.ray);
          } catch (err) {
            // never leave the picker waiting on a listener that threw
            console.error('custom ray failed', err);
            this.postCustomRayResult(v.ray.id, false, err instanceof Error ? err.message : String(err));
          }
        }
      }
    } else if (msg.type === 'cgs:ray-pick' || msg.type === 'cgs:aim-ray-pick') {
      const nx = Number(msg.nx);
      const ny = Number(msg.ny);
      const rFrac = Number.isFinite(Number(msg.rFrac)) ? Number(msg.rFrac) : Math.hypot(nx, ny);
      const paDeg = Number.isFinite(Number(msg.paDeg))
        ? Number(msg.paDeg)
        : ((Math.atan2(ny, nx) * 180) / Math.PI + 360) % 360;
      if (Number.isFinite(nx) && Number.isFinite(ny)) {
        const pick: RayPickResult = { nx, ny, rFrac, paDeg };
        for (const cb of this.rayPickListeners) {
          try {
            cb(pick);
          } catch {
            // isolate ray-pick listeners
          }
        }
      }
    } else if (msg.type === 'cgs:camera-preset-applied') {
      const p = msg.preset;
      if (
        p === 'face-on' ||
        p === 'edge-on' ||
        p === 'iso' ||
        p === 'reset' ||
        p === 'zoom-core' ||
        p === 'virial-r200c' ||
        p === 'wide-halo'
      ) {
        this.syncActivePresetUI(p);
      } else {
        this.syncActivePresetUI(null);
        this.renderStudioPanel?.clearActiveCameraBookmark();
      }
    } else if (msg.type === 'cgs-save-pop-state') {
      if (Boolean(msg.open) && this.renderStudioPanel?.isOpen()) {
        this.renderStudioPanel.setOpen(false);
      }
    } else if (msg.type === 'cgs-drawer-state') {
      this.drawerOpen = Boolean(msg.open);
      if (this.drawerOpen && this.renderStudioPanel?.isOpen()) {
        const width = this.el.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0);
        if (width > 0 && width < 720) {
          this.renderStudioPanel.setOpen(false);
        }
      }
      this.updatePresetPillVisibility();
    } else if (msg.type === 'cgs-render-mode-state') {
      const rm = msg.mode;
      if (rm === 'clipmap' || rm === 'voronoi' || rm === 'slice') {
        this.activeRenderMode = rm;
        // Save only a mode picked in the viewer's own menu; silent reports are the page's automatic fallbacks or echoes of a host post.
        if (this.iframeReady && this.voronoiCapable && !msg.silent) writeDisplayPrefs({ renderMode3d: rm });
      }
    } else if (msg.type === 'cgs:view3d-rules') {
      if (msg.rules && typeof msg.rules === 'object' && msg.view && typeof msg.view === 'object') {
        const view = msg.view as View3dView;
        // The viewer is the truth for the star layer (drawer, Render Studio): mirror it so the menu and saved
        // sessions match, without echoing it back to the iframe. Not before the ready sync: until then the viewer
        // holds its defaults, and copying them would make the ready sync post them over the user's layers.
        const st = store.get();
        const starPatch = this.iframeReady ? starLayerBackSync(view, st.layers, st.uiMode) : null;
        if (starPatch) {
          this.ignoreNextLayerSync = true;
          store.updateLayers(starPatch);
        }
        this.applyView3dRules({ rules: msg.rules as View3dRules, view });
      }
    } else if (msg.type === 'cgs:splat-render-mode-state') {
      const nextEngine =
        msg.engineMode === 'volume-raymarch' ||
        msg.engineMode === 'astro-3dgs' ||
        msg.engineMode === 'hybrid-volume-3dgs'
          ? msg.engineMode
          : this.activeSplatRenderMode.engineMode;
      const nextRt =
        msg.radiativeTransfer === 'optically-thin' || msg.radiativeTransfer === 'beer-lambert'
          ? msg.radiativeTransfer
          : this.activeSplatRenderMode.radiativeTransfer;
      this.activeSplatRenderMode = { engineMode: nextEngine, radiativeTransfer: nextRt };
      this.renderStudioPanel?.syncExternalState({
        engineMode: nextEngine,
        radiativeTransfer: nextRt,
      });
    } else if (msg.type === 'cgs:roi-selected') {
      const nx0 = Number(msg.nx0);
      const ny0 = Number(msg.ny0);
      const nx1 = Number(msg.nx1);
      const ny1 = Number(msg.ny1);
      if (Number.isFinite(nx0) && Number.isFinite(ny0) && Number.isFinite(nx1) && Number.isFinite(ny1)) {
        const roi: RoiSelectionResult = {
          x0: finiteOr(msg.x0, 0),
          y0: finiteOr(msg.y0, 0),
          x1: finiteOr(msg.x1, 0),
          y1: finiteOr(msg.y1, 0),
          nx0,
          ny0,
          nx1,
          ny1,
          widthKpc: toFiniteNumber(msg.widthKpc) ?? undefined,
          heightKpc: toFiniteNumber(msg.heightKpc) ?? undefined,
          depthBounds: Array.isArray(msg.depthBounds) && msg.depthBounds.length === 2
            ? [finiteOr(msg.depthBounds[0], 0), finiteOr(msg.depthBounds[1], 1)]
            : undefined,
          projection: msg.projection === 'ortho' ? 'ortho' : 'persp',
          fov: toFiniteNumber(msg.fov) ?? undefined,
          field: typeof msg.field === 'string' ? msg.field : undefined,
          mode: typeof msg.mode === 'string' ? msg.mode : undefined,
          stats: msg.stats && typeof msg.stats === 'object' ? (msg.stats as RoiPixelStats) : undefined,
        };
        for (const cb of this.roiListeners) {
          try {
            cb(roi);
          } catch {
            // isolate ROI listeners
          }
        }
        window.dispatchEvent(new CustomEvent<RoiSelectionResult>('cgs:roi-selected', { detail: roi }));
      }
    } else if (msg.type === 'cgs:doppler-ray-changed') {
      if (typeof msg.enabled === 'boolean') {
        this.dopplerRayEnabled = msg.enabled;
      }
      window.dispatchEvent(new CustomEvent(msg.type, { detail: msg }));
    } else if (msg.type === 'cgs:keydown') {
      const historyAction = resolveCameraHistoryShortcut({
        key: typeof msg.key === 'string' ? msg.key : '',
        code: typeof msg.code === 'string' ? msg.code : undefined,
        ctrlKey: Boolean(msg.ctrlKey),
        metaKey: Boolean(msg.metaKey),
        shiftKey: Boolean(msg.shiftKey),
        altKey: Boolean(msg.altKey),
      });
      if (historyAction === 'undo' && this.canUndoCamera()) {
        if (typeof ev.stopImmediatePropagation === 'function') {
          ev.stopImmediatePropagation();
        }
        this.undoCamera();
      } else if (historyAction === 'redo' && this.canRedoCamera()) {
        if (typeof ev.stopImmediatePropagation === 'function') {
          ev.stopImmediatePropagation();
        }
        this.redoCamera();
      }
    } else if (msg.type === 'cgs:camera-pose-changed' || msg.type === 'cgs:camera-pose-result') {
      const parsed = sanitizeViewportCameraState(msg.pose);
      if (parsed) {
        this.lastKnownCameraPose = parsed;
        if (msg.type === 'cgs:camera-pose-changed') {
          const now = Date.now();
          if (this.cameraFlyToRaf !== null) {
            // Ignore intermediate echoes while host-side fly-to is running
          } else if (now < this.historySuppressUntilMs) {
            // Suppress all synchronous/queued echoes from programmatic undo/redo cgs:camera updates
            if (
              this.historySuppressedTargetPose &&
              cameraSnapshotEquals(parsed, this.historySuppressedTargetPose)
            ) {
              this.historySuppressedTargetPose = null;
            }
          } else if (
            this.historySuppressedTargetPose &&
            cameraSnapshotEquals(parsed, this.historySuppressedTargetPose)
          ) {
            // Suppress a single late final echo matching the suppressed target pose
            this.historySuppressedTargetPose = null;
          } else {
            this.historySuppressedTargetPose = null;
            this.cameraHistory.record({
              ...parsed,
              preset: this.activeCameraPreset,
            });
            this.syncCameraHistoryButtonsUI();
          }
        }
      }
    } else if (msg.type === 'cgs:camera-interact-start') {
      this.cancelCameraFlyTo();
      this.clearHistoryEchoSuppression();
      this.interactiveDpr.beginDrag();
    } else if (msg.type === 'cgs:camera-interact-end') {
      this.interactiveDpr.endDrag();
    } else if (msg.type === 'cgs:colorbar-autorange-changed') {
      window.dispatchEvent(new CustomEvent(msg.type, { detail: msg }));
    } else if (msg.type === 'cgs:lod-stage') {
      const stage = typeof msg.stage === 'string' ? msg.stage : 'instant_prior';
      this.lodStage = stage;
      const label = typeof msg.label === 'string' ? msg.label : 'Preview';
      const tooltip =
        typeof msg.tooltip === 'string'
          ? msg.tooltip
          : 'Progressive 3D volume resolution status';
      const rawProgress = toFiniteNumber(msg.progress) ?? 0;
      const progress = Math.max(0, Math.min(1, rawProgress));
      const settled = Boolean(msg.settled);
      this.updateLodHud({ stage, label, tooltip, progress, settled });
      window.dispatchEvent(new CustomEvent('cgs:lod-stage', { detail: msg }));
    } else if (
      msg.type === 'cgs:roi-mode-state' ||
      msg.type === 'cgs:depth-bounds-changed' ||
      msg.type === 'cgs:projection-changed' ||
      msg.type === 'cgs:parttype-layer-changed'
    ) {
      window.dispatchEvent(new CustomEvent(msg.type, { detail: msg }));
    }
  }

  private updateLodHud(info: {
    stage: string;
    label: string;
    tooltip: string;
    progress: number;
    settled: boolean;
  }): void {
    if (this.destroyed) return;
    if (info.stage === 'idle' || this.emptyStateReason !== null) {
      // the viewer has no level to report (a failed first load) or empty state is active: no HUD
      if (this.lodHudEl) this.lodHudEl.hidden = true;
      return;
    }
    ensureLodHudStyles();
    if (!this.lodHudEl) {
      const hud = document.createElement('div');
      hud.className = 'cgs-lod-hud';
      // not a live region: it is rewritten several times a second; the iframe announces stage changes once
      hud.setAttribute('data-tooltip', info.tooltip);

      const dot = document.createElement('span');
      dot.className = 'cgs-lod-hud-dot';
      dot.setAttribute('aria-hidden', 'true');

      const lbl = document.createElement('span');
      lbl.className = 'cgs-lod-hud-label';

      const bar = document.createElement('span');
      bar.className = 'cgs-lod-hud-bar';
      bar.setAttribute('aria-hidden', 'true');
      const fill = document.createElement('i');
      bar.appendChild(fill);

      hud.append(dot, lbl, bar);
      this.ensureHudStatusLane().prepend(hud);
      this.lodHudEl = hud;
      this.lodHudLabelEl = lbl;
      this.lodHudBarFillEl = fill;
    }

    if (this.lodHudSettleTimer !== null) {
      window.clearTimeout(this.lodHudSettleTimer);
      this.lodHudSettleTimer = null;
    }

    this.lodHudEl.hidden = false;
    this.lodHudEl.dataset.stage = info.stage;
    this.lodHudEl.dataset.settled = String(info.settled);
    this.lodHudEl.setAttribute('data-tooltip', info.tooltip);
    if (this.lodHudLabelEl) {
      this.lodHudLabelEl.textContent = info.label;
    }
    if (this.lodHudBarFillEl) {
      const clampedProgress = Number.isFinite(info.progress) ? Math.max(0, Math.min(1, info.progress)) : 0;
      this.lodHudBarFillEl.style.width = `${Math.max(8, Math.round(clampedProgress * 100))}%`;
    }
    if (info.stage === 'full_256' && info.settled) {
      this.lodHudSettleTimer = window.setTimeout(() => {
        this.lodHudSettleTimer = null;
        if (this.lodHudEl && this.lodHudEl.dataset.stage === 'full_256') {
          this.lodHudEl.hidden = true;
        }
      }, 2800);
    }
  }

  setRenderMode(mode: RenderMode): void {
    if (mode !== 'clipmap' && mode !== 'voronoi' && mode !== 'slice') return;
    if (!this.iframeReady) {
      this.activeRenderMode = mode;
      this.pendingRenderMode = mode;
      writeDisplayPrefs({ renderMode3d: mode });
      return;
    }
    if (mode !== 'clipmap' && !this.voronoiCapable) return;
    this.activeRenderMode = mode;
    this.pendingRenderMode = null;
    writeDisplayPrefs({ renderMode3d: mode });
    this.post({ type: 'cgs:set-render-mode', mode });
  }

  /** Display settings were reset: drop the render mode and reload the view so the iframe starts from its defaults. */
  resetDisplay(): void {
    this.activeRenderMode = 'clipmap';
    this.pendingRenderMode = null;
    if (this.iframe) this.scheduleReload();
  }

  setLocalResolution(n: 128 | 256): void {
    if (n !== 128 && n !== 256) return;
    this.localVizN = n;
    if (this.iframeReady) {
      this.post({ type: 'cgs:set-local-resolution', n });
    }
  }

  getRenderMode(): RenderMode {
    return this.activeRenderMode;
  }

  isVoronoiInspectorAvailable(): boolean {
    return this.voronoiCapable;
  }

  setCameraPreset(preset: CameraPreset): void {
    this.cancelCameraFlyTo();
    this.clearHistoryEchoSuppression();
    this.syncActivePresetUI(preset);
    if (!this.iframeReady) {
      this.pendingCameraPreset = preset;
      return;
    }
    this.pendingCameraPreset = null;
    this.post({
      type: 'cgs:camera-preset',
      preset,
      durationMs: prefersReducedMotion() ? 0 : CAMERA_FLY_TO_DURATION_MS,
    });
  }

  /** Cancel any in-flight host-side smooth camera fly-to animation immediately. */
  cancelCameraFlyTo(): void {
    this.cameraFlyToToken += 1;
    if (this.cameraFlyToRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.cameraFlyToRaf);
    }
    this.cameraFlyToRaf = null;
  }

  /**
   * Smoothly animate the 3D camera from its last known pose to `targetPose`
   * using cubic ease-out (~280ms via `requestAnimationFrame`), or jump
   * instantaneously when `prefers-reduced-motion: reduce` is active.
   */
  flyToCameraPose(
    targetPose: ViewportCameraState,
    opts?: { durationMs?: number; recordHistory?: boolean },
  ): void {
    if (this.disposed || this.destroyed) return;
    const cleanTarget = sanitizeViewportCameraState(targetPose);
    if (!cleanTarget) return;
    this.cancelCameraFlyTo();

    const recordHistory = opts?.recordHistory ?? true;
    const rawRequestedMs = opts?.durationMs;
    const requestedMs =
      typeof rawRequestedMs === 'number' && Number.isFinite(rawRequestedMs)
        ? rawRequestedMs
        : CAMERA_FLY_TO_DURATION_MS;
    const durationMs = prefersReducedMotion() ? 0 : Math.max(0, requestedMs);
    const startPose = this.lastKnownCameraPose;

    const applyFrame = (frame: ViewportCameraState, isFinal: boolean): void => {
      if (!recordHistory || !isFinal) {
        this.historySuppressUntilMs = Date.now() + 250;
        this.historySuppressedTargetPose = { ...cleanTarget };
      } else {
        this.clearHistoryEchoSuppression();
      }
      this.applyCameraPose(frame);
      if (isFinal && recordHistory) {
        this.cameraHistory.record({ ...frame, preset: this.activeCameraPreset });
        this.syncCameraHistoryButtonsUI();
      }
    };

    if (
      durationMs <= 0 ||
      !startPose ||
      typeof requestAnimationFrame !== 'function' ||
      !this.iframeReady
    ) {
      applyFrame(cleanTarget, true);
      return;
    }

    const token = ++this.cameraFlyToToken;
    const fromSnap: CameraSnapshot = { ...startPose };
    const toSnap: CameraSnapshot = { ...cleanTarget };
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const tick = (now: number): void => {
      if (this.disposed || this.destroyed || token !== this.cameraFlyToToken) {
        this.cameraFlyToRaf = null;
        return;
      }
      const elapsed = Math.max(0, now - t0);
      const rawT = Math.min(1, elapsed / durationMs);
      const interp = interpolateCameraSnapshot(fromSnap, toSnap, rawT);
      const isFinal = rawT >= 1;
      if (isFinal) {
        this.cameraFlyToRaf = null;
      }
      applyFrame(interp, isFinal);
      if (!isFinal) {
        this.cameraFlyToRaf = requestAnimationFrame(tick);
      }
    };

    this.cameraFlyToRaf = requestAnimationFrame(tick);
  }

  /** Step backward in bounded 3D camera history (smooth fly-to, or instant with reduced motion). */
  undoCamera(): boolean {
    const prev = this.cameraHistory.undo();
    this.syncCameraHistoryButtonsUI();
    if (!prev) return false;
    this.syncActivePresetUI(
      prev.preset === 'face-on' ||
        prev.preset === 'edge-on' ||
        prev.preset === 'iso' ||
        prev.preset === 'reset' ||
        prev.preset === 'zoom-core' ||
        prev.preset === 'virial-r200c' ||
        prev.preset === 'wide-halo'
        ? prev.preset
        : null,
    );
    this.flyToCameraPose(prev, { recordHistory: false });
    return true;
  }

  /** Step forward in bounded 3D camera history (smooth fly-to, or instant with reduced motion). */
  redoCamera(): boolean {
    const next = this.cameraHistory.redo();
    this.syncCameraHistoryButtonsUI();
    if (!next) return false;
    this.syncActivePresetUI(
      next.preset === 'face-on' ||
        next.preset === 'edge-on' ||
        next.preset === 'iso' ||
        next.preset === 'reset' ||
        next.preset === 'zoom-core' ||
        next.preset === 'virial-r200c' ||
        next.preset === 'wide-halo'
        ? next.preset
        : null,
    );
    this.flyToCameraPose(next, { recordHistory: false });
    return true;
  }

  canUndoCamera(): boolean {
    return this.cameraHistory.canUndo();
  }

  canRedoCamera(): boolean {
    return this.cameraHistory.canRedo();
  }

  getCameraHistoryLength(): number {
    return this.cameraHistory.size();
  }

  /** Programmatically enter interactive low-DPR drag mode (restores crisply after settle). */
  beginInteractiveDprBoost(): void {
    this.interactiveDpr.beginDrag();
  }

  /** Programmatically leave interactive low-DPR drag mode (restores after ~120ms settle). */
  endInteractiveDprBoost(): void {
    this.interactiveDpr.endDrag();
  }

  isInteractiveDprActive(): boolean {
    return this.interactiveDpr.isActive();
  }

  setInteractiveDprCap(cap: number): void {
    if (!Number.isFinite(cap)) return;
    this.interactiveDprCap = Math.max(0.5, Math.min(2.0, cap));
    if (this.interactiveDpr.isActive() && this.iframeReady) {
      this.postAdaptiveQuality();
    }
  }

  stepCamera(step: CameraStepCommand): void {
    this.syncActivePresetUI(null);
    this.renderStudioPanel?.clearActiveCameraBookmark();
    if (!this.iframeReady) return;
    this.post({ type: 'cgs:camera-step', ...step });
  }

  setSpecies(species: string): void {
    const clean = species.trim();
    if (!clean) return;
    if (!this.iframeReady) {
      this.pendingSpecies = clean;
      return;
    }
    this.pendingSpecies = null;
    this.post({ type: 'cgs:set-species', species: clean });
  }

  setExplorerLayer(layer: ExplorerLayerId): void {
    if (!this.iframeReady) {
      this.pendingExplorerLayer = layer;
      return;
    }
    this.pendingExplorerLayer = null;
    this.post({ type: 'cgs:set-explorer-layer', layer });
  }

  setStarRender(params: StarRenderConfig): void {
    const clean: StarRenderConfig = {};
    if (typeof params.on === 'boolean') clean.on = params.on;
    if (typeof params.dust === 'boolean') clean.dust = params.dust;
    if (typeof params.dustLaw === 'string' && params.dustLaw.trim()) clean.dustLaw = params.dustLaw.trim();
    if (params.dustStrength !== undefined && Number.isFinite(params.dustStrength)) {
      clean.dustStrength = Math.max(0, Math.min(2.0, params.dustStrength));
    }
    if (params.mix !== undefined && Number.isFinite(params.mix)) {
      clean.mix = Math.max(0, Math.min(1, params.mix));
    }
    if (params.gasMix !== undefined && Number.isFinite(params.gasMix)) {
      clean.gasMix = Math.max(0, Math.min(1, params.gasMix));
    }
    if (params.mu0 !== undefined && Number.isFinite(params.mu0)) {
      clean.mu0 = Math.max(14, Math.min(28, params.mu0));
    }
    if (params.Q !== undefined && Number.isFinite(params.Q)) {
      clean.Q = Math.max(0.5, Math.min(40, params.Q));
    }
    if (params.sat !== undefined && Number.isFinite(params.sat)) {
      clean.sat = Math.max(0, Math.min(3, params.sat));
    }
    if (params.crispness !== undefined && Number.isFinite(params.crispness)) {
      clean.crispness = Math.max(0.2, Math.min(2.5, params.crispness));
    }
    if (params.pointSize !== undefined && Number.isFinite(params.pointSize)) {
      clean.pointSize = Math.max(0.5, Math.min(3.0, params.pointSize));
    }
    if (params.bloomStrength !== undefined && Number.isFinite(params.bloomStrength)) {
      clean.bloomStrength = Math.max(0, Math.min(1.5, params.bloomStrength));
    }
    if (Object.keys(clean).length === 0) return;
    if (!this.iframeReady) {
      this.pendingStarRender = { ...(this.pendingStarRender ?? {}), ...clean };
      return;
    }
    this.pendingStarRender = null;
    this.post({ type: 'cgs:set-star-render', ...clean });
  }

  getActiveCameraPreset(): CameraPreset | null {
    return this.activeCameraPreset;
  }

  onRayPick(cb: (pick: RayPickResult) => void): () => void {
    this.rayPickListeners.add(cb);
    return () => {
      this.rayPickListeners.delete(cb);
    };
  }

  /** Two-point rays submitted from the 3D picker card (already validated). */
  onCustomRay(cb: (ray: CustomRayRequest) => void): () => void {
    this.customRayListeners.add(cb);
    return () => {
      this.customRayListeners.delete(cb);
    };
  }

  /**
   * Tell the 3D picker card how its ray went (it shows the message and stops waiting). With `cells` (what the
   * cast was actually on, from the response) the card's status line is re-worded to match.
   */
  postCustomRayResult(id: string, ok: boolean, message: string, cells?: CustomRayCells, retry?: boolean): void {
    this.postRaw({ type: 'cgs:custom-ray-result', id, ok, message, ...(cells ? { cells } : {}), ...(retry ? { retry } : {}) });
    if (cells) this.postRaw({ type: 'cgs:custom-ray-source', ...customRaySupport(store.get().activeObject, cells) });
  }

  onRoiSelected(cb: (roi: RoiSelectionResult) => void): () => void {
    this.roiListeners.add(cb);
    return () => {
      this.roiListeners.delete(cb);
    };
  }

  setDepthBounds(startFrac: number, endFrac: number): void {
    const s = Math.max(0, Math.min(0.99, Number.isFinite(startFrac) ? startFrac : 0));
    const e = Math.max(s + 0.01, Math.min(1, Number.isFinite(endFrac) ? endFrac : 1));
    if (!this.iframeReady) {
      this.pendingDepthBounds = { startFrac: s, endFrac: e };
      return;
    }
    this.pendingDepthBounds = null;
    this.post({ type: 'cgs:set-depth-bounds', startFrac: s, endFrac: e });
  }

  setProjection(mode: ProjectionMode, fov?: number): void {
    const next: ProjectionMode = mode === 'ortho' ? 'ortho' : 'persp';
    const nextFov = fov !== undefined && Number.isFinite(fov) ? Math.max(15, Math.min(90, fov)) : undefined;
    if (this.pendingStudioCamera) {
      this.pendingStudioCamera = {
        ...this.pendingStudioCamera,
        projection: next,
        ...(nextFov !== undefined ? { fov: nextFov } : {}),
      };
    }
    if (!this.iframeReady) {
      this.pendingProjection = { mode: next, fov: nextFov };
      return;
    }
    this.pendingProjection = null;
    this.post({ type: 'cgs:set-projection', mode: next, ...(nextFov !== undefined ? { fov: nextFov } : {}) });
  }

  setFov(fov: number): void {
    const v = Math.max(15, Math.min(90, Number.isFinite(fov) ? fov : 22));
    if (this.pendingStudioCamera) {
      this.pendingStudioCamera = { ...this.pendingStudioCamera, fov: v };
    }
    if (!this.iframeReady) {
      this.pendingFov = v;
      return;
    }
    this.pendingFov = null;
    this.post({ type: 'cgs:set-fov', fov: v });
  }

  getCameraPose(): ViewportCameraState | null {
    return this.lastKnownCameraPose
      ? {
          ...this.lastKnownCameraPose,
          position: [...this.lastKnownCameraPose.position],
          target: [...this.lastKnownCameraPose.target],
          up: [...this.lastKnownCameraPose.up],
        }
      : null;
  }

  async requestCameraPose(timeoutMs = 2000): Promise<ViewportCameraState | null> {
    const res = await this.requestViewer('cgs:camera-pose', {}, timeoutMs);
    const parsed = sanitizeViewportCameraState(res?.pose);
    if (parsed) this.lastKnownCameraPose = parsed;
    return parsed ?? this.getCameraPose();
  }

  applyCameraPose(pose: ViewportCameraPoseInput): void {
    if (!pose || typeof pose !== 'object') return;
    const next: ViewportCameraPoseInput = {};
    const isVec3 = (v: unknown): v is [number, number, number] =>
      Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
    if (isVec3(pose.position)) next.position = [...pose.position];
    if (isVec3(pose.target)) next.target = [...pose.target];
    if (isVec3(pose.up)) next.up = [...pose.up];
    if (typeof pose.fov === 'number' && Number.isFinite(pose.fov)) {
      next.fov = Math.max(15, Math.min(90, pose.fov));
    }
    if (pose.projection === 'persp' || pose.projection === 'ortho') {
      next.projection = pose.projection;
    }
    if (typeof pose.orthoZoom === 'number' && Number.isFinite(pose.orthoZoom) && pose.orthoZoom > 0) {
      next.orthoZoom = Math.max(0.05, Math.min(200, pose.orthoZoom));
    }
    if (typeof pose.orthoTop === 'number' && Number.isFinite(pose.orthoTop) && pose.orthoTop > 0) {
      next.orthoTop = pose.orthoTop;
    }
    if (typeof pose.azimuthDeg === 'number' && Number.isFinite(pose.azimuthDeg)) {
      next.azimuthDeg = pose.azimuthDeg;
    }
    if (typeof pose.elevationDeg === 'number' && Number.isFinite(pose.elevationDeg)) {
      next.elevationDeg = pose.elevationDeg;
    }
    if (typeof pose.zoomKpc === 'number' && Number.isFinite(pose.zoomKpc) && pose.zoomKpc > 0) {
      next.zoomKpc = pose.zoomKpc;
    }
    if (typeof pose.distance === 'number' && Number.isFinite(pose.distance) && pose.distance > 0) {
      next.distance = pose.distance;
    }
    if (typeof pose.autoOrbit === 'boolean') {
      next.autoOrbit = pose.autoOrbit;
    }
    if (Object.keys(next).length === 0) return;

    if (this.pendingStudioCamera) {
      this.pendingStudioCamera = {
        ...this.pendingStudioCamera,
        ...(next.projection ? { projection: next.projection } : {}),
        ...(next.fov !== undefined ? { fov: next.fov } : {}),
      };
    }
    const fullPose = sanitizeViewportCameraState({
      ...(this.lastKnownCameraPose ?? {}),
      ...next,
      fov: next.fov ?? this.lastKnownCameraPose?.fov ?? 22,
      projection: next.projection ?? this.lastKnownCameraPose?.projection ?? 'persp',
    });
    if (fullPose) {
      this.lastKnownCameraPose = fullPose;
    }
    if (!this.iframeReady) {
      this.pendingCameraPose = { ...(this.pendingCameraPose ?? {}), ...next };
      return;
    }
    this.pendingCameraPose = null;
    this.post({ type: 'cgs:camera', ...next });
  }

  setColorbarAutoRange(opts: ColorbarAutoRangeOptions): void {
    if (!this.iframeReady) {
      this.pendingColorbarAutoRange = { ...opts };
      return;
    }
    this.pendingColorbarAutoRange = null;
    this.post({ type: 'cgs:colorbar-autorange', ...opts });
  }

  setRoiMode(active: boolean): void {
    const next = Boolean(active);
    if (!this.iframeReady) {
      this.pendingRoiMode = next;
      return;
    }
    this.pendingRoiMode = null;
    this.post({ type: 'cgs:set-roi-mode', active: next });
  }

  selectRoi(nx0: number, ny0: number, nx1: number, ny1: number): void {
    if (
      !Number.isFinite(nx0) ||
      !Number.isFinite(ny0) ||
      !Number.isFinite(nx1) ||
      !Number.isFinite(ny1)
    ) {
      return;
    }
    this.post({ type: 'cgs:select-roi', nx0, ny0, nx1, ny1 });
  }

  setPartTypeLayer(layer: PartTypeLayer, enabled: boolean): void {
    const normalized: PartTypeLayer = layer === 'smbh' ? 'smbh' : 'dm';
    const next = Boolean(enabled);
    if (!this.iframeReady) {
      this.pendingPartTypeLayers.set(normalized, next);
      this.postRaw({ type: 'cgs:set-parttype-layer', layer: normalized, enabled: next });
      return;
    }
    this.pendingPartTypeLayers.delete(normalized);
    this.post({ type: 'cgs:set-parttype-layer', layer: normalized, enabled: next });
  }

  private postDopplerRayProfile(profile: DopplerRayProfile | null): void {
    const parcels = Array.isArray(profile?.parcels)
      ? profile.parcels
          .filter(
            (p) =>
              p &&
              Number.isFinite(p.s_frac) &&
              Number.isFinite(p.v_los_kms) &&
              Number.isFinite(p.log_nh) &&
              Number.isFinite(p.weight),
          )
          .map((p) => ({
            s_frac: Math.max(0, Math.min(1, Number(p.s_frac))),
            v_los_kms: Number(p.v_los_kms),
            log_nh: Number(p.log_nh),
            ...(Number.isFinite(p.log_t) ? { log_t: Number(p.log_t) } : {}),
            weight: Math.max(0, Math.min(1, Number(p.weight))),
          }))
      : [];
    this.post({
      type: 'cgs-set-doppler-ray-profile',
      parcels,
      p0: profile?.p0,
      p1: profile?.p1,
      sightlineId: profile?.sightlineId ?? null,
      source: profile?.source ?? 'studio',
      vMaxKms:
        typeof profile?.vMaxKms === 'number' && Number.isFinite(profile.vMaxKms) && profile.vMaxKms > 0
          ? profile.vMaxKms
          : 250,
    });
  }

  setDopplerRayProfile(profile: DopplerRayProfile | null): void {
    this.pendingDopplerRayProfile = profile;
    if (!this.iframeReady) return;
    this.postDopplerRayProfile(profile);
  }

  setDopplerRayEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    this.dopplerRayEnabled = next;
    if (!this.iframeReady) {
      this.pendingDopplerRayEnabled = next;
      this.postRaw({ type: 'cgs:set-doppler-ray', enabled: next });
      return;
    }
    this.pendingDopplerRayEnabled = null;
    this.post({ type: 'cgs:set-doppler-ray', enabled: next });
  }

  isDopplerRayEnabled(): boolean {
    return this.dopplerRayEnabled;
  }

  captureFrameDataUrl(timeoutMs = 5000): Promise<string | null> {
    if (this.disposed || this.destroyed || !this.iframe || !this.iframe.contentWindow) {
      return Promise.resolve(null);
    }
    const safeTimeoutMs = Number.isFinite(timeoutMs) ? Math.max(50, Math.min(120_000, Math.round(timeoutMs))) : 5000;
    // Only the object's own gas may be saved under its name: wait for it, or give no picture.
    if (this.lodStage ? this.lodStage === 'instant_prior' : !this.iframeReady) {
      if (safeTimeoutMs <= 100) return Promise.resolve(null);
      return new Promise((r) => window.setTimeout(r, 100)).then(() => this.captureFrameDataUrl(safeTimeoutMs - 100));
    }
    const requestId = `cgs-cap-${++this.captureSeq}-${Date.now()}`;
    return new Promise<string | null>((resolve) => {
      const timer = window.setTimeout(() => {
        const pending = this.pendingCaptures.get(requestId);
        if (pending) {
          this.pendingCaptures.delete(requestId);
          pending.resolve(null);
        }
      }, safeTimeoutMs);
      this.pendingCaptures.set(requestId, { resolve, timer });
      // Sent as soon as the first real level renders, even before full S1/L2 streaming completes and
      // emits cgs-unified3d-ready.
      // syncLiveStateAfterReady() will also replay any still-pending request once ready fires.
      this.postRaw({ type: 'cgs:capture-frame', requestId });
    });
  }

  private requestIframeResponse(
    type: string,
    resultType: string,
    prefix: string,
    payload: Record<string, unknown>,
    extract: (d: Record<string, unknown>) => Record<string, unknown> | null,
    timeoutMs: number,
  ): Promise<Record<string, unknown> | null> {
    const win = this.iframe?.contentWindow;
    if (this.disposed || this.destroyed || !win) return Promise.resolve(null);
    const safeTimeoutMs = Number.isFinite(timeoutMs) ? Math.max(50, Math.min(120_000, Math.round(timeoutMs))) : 8000;
    const requestId = `${prefix}-${++this.captureSeq}-${Date.now()}`;
    return new Promise((resolve) => {
      let settled = false;
      const done = (result: Record<string, unknown> | null) => {
        if (settled) return;
        settled = true;
        this.pendingRequests.delete(abort);
        window.clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve(result);
      };
      const abort = () => done(null);
      const onMsg = (ev: MessageEvent) => {
        const d = ev.data as Record<string, unknown> | null;
        if (
          ev.source !== win ||
          d?.type !== resultType ||
          d.requestId !== requestId ||
          !this.isTrustedIframeMessage(ev, win)
        ) {
          return;
        }
        done(extract(d));
      };
      const timer = window.setTimeout(abort, safeTimeoutMs);
      this.pendingRequests.add(abort);
      window.addEventListener('message', onMsg);
      this.postRaw({ ...payload, type, requestId });
    });
  }

  /** 88B: the shown gas cube for the offline HTML export (getExportCube in portals/cgm/js/viewer3d.js). */
  requestExportCube(timeoutMs = 8000): Promise<Record<string, unknown> | null> {
    return this.requestIframeResponse(
      'cgs:export-cube',
      'cgs:export-cube-result',
      'cgs-cube',
      {},
      (d) => (d.cube && typeof d.cube === 'object' ? (d.cube as Record<string, unknown>) : null),
      timeoutMs,
    );
  }

  /** c5 movie: request/response with the 3D iframe; resolves the `<type>-result` message, or null on timeout. */
  requestViewer(type: string, payload: Record<string, unknown> = {}, timeoutMs = 8000): Promise<Record<string, unknown> | null> {
    return this.requestIframeResponse(type, `${type}-result`, 'cgs-req', payload, (d) => d, timeoutMs);
  }

  setPaneVisible(visible: boolean): void {
    if (this.disposed || this.destroyed) return;
    const next = Boolean(visible);
    if (this.paneVisible === next) return;
    this.paneVisible = next;
    if (!next) {
      this.stopHandsFree();
      if (this.reloadTimer !== null) {
        window.clearTimeout(this.reloadTimer);
        this.reloadTimer = null;
        this.pendingDeferredReload = true;
      }
      this.postRaw({ type: 'cgs:set-render-paused', paused: true });
      return;
    }
    if (!this.iframe) {
      if (!this.disposed && !this.destroyed) {
        this.ensureMounted(store.get());
      }
      return;
    }
    if (this.pendingDeferredReload) {
      this.pendingDeferredReload = false;
      const latest = store.get();
      const nextKey = this.objectReloadKey(latest.activeObject, latest.cloudyModel);
      if (nextKey !== this.mountedKey || !this.iframeReady) {
        this.mountedKey = nextKey;
        this.scheduleReload();
      }
    }
    this.postRaw({ type: 'cgs:set-render-paused', paused: false });
  }

  isPaneVisible(): boolean {
    return this.paneVisible;
  }

  setTelemetrySubscribed(enabled: boolean, consumerKey = 'default'): void {
    if (this.disposed || this.destroyed) return;
    if (enabled) {
      this.telemetryConsumerKeys.add(consumerKey);
    } else {
      this.telemetryConsumerKeys.delete(consumerKey);
    }
    const next = this.telemetryConsumerKeys.size > 0;
    if (this.telemetrySubscribed === next) return;
    this.telemetrySubscribed = next;
    this.postRaw({ type: 'cgs:telemetry-subscribe', enabled: next });
  }

  onTelemetry(
    cb: (data: { fps: number; frameMs: number; renderer: string }) => void,
  ): () => void {
    this.telemetryListeners.add(cb);
    return () => {
      this.telemetryListeners.delete(cb);
    };
  }

  recenterCamera(): void {
    this.setCameraPreset('reset');
  }

  private ensureHandsFreeBridge(): Promise<HandsFreeBridgeController | null> {
    if (this.disposed || this.destroyed) return Promise.resolve(null);
    if (this.handsFreeBridge) return Promise.resolve(this.handsFreeBridge);
    if (this.handsFreeBridgeLoading) return this.handsFreeBridgeLoading;
    this.handsFreeBridgeLoading = import('../lib/handsFreeBridge')
      .then(({ HandsFreeBridgeController: BridgeCtor }) => {
        if (this.destroyed) return null;
        const bridge = new BridgeCtor({
          postMessage: (msg) => this.post(msg),
          onActiveChange: (active) => {
            if (store.get().handsFree !== active) {
              store.patch({ handsFree: active });
            }
          },
        });
        bridge.mount(this.el);
        this.handsFreeBridge = bridge;
        return bridge;
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[Viewport3D] Failed to load HandsFreeBridge:', err);
        store.updateTelemetry({ lastError: msg });
        this.onNotify?.('Failed to load hands-free camera controls', msg);
        return null;
      })
      .finally(() => {
        this.handsFreeBridgeLoading = null;
      });
    return this.handsFreeBridgeLoading;
  }

  toggleHandsFree(): void {
    if (this.handsFreeBridge) {
      this.handsFreeBridge.toggle();
      return;
    }
    void this.ensureHandsFreeBridge().then((bridge) => {
      bridge?.toggle();
    });
  }

  isHandsFreeActiveOrOpen(): boolean {
    if (store.get().handsFree) return true;
    const st = this.handsFreeBridge?.getState();
    return Boolean(st && (st.active || st.starting || st.error));
  }

  stopHandsFree(): void {
    if (this.handsFreeBridge) {
      this.handsFreeBridge.stop();
    } else if (this.handsFreeBridgeLoading) {
      void this.handsFreeBridgeLoading.then((bridge) => {
        bridge?.stop();
      });
    } else {
      if (this.iframeReady) {
        this.postRaw({ type: 'cgs-handsfree-stop' });
      }
      if (store.get().handsFree) {
        store.patch({ handsFree: false });
      }
    }
  }

  recenterHandsFree(): void {
    this.handsFreeBridge?.recenter();
  }

  setHandsFreeConfig(config: Partial<HandsFreeConfig>): void {
    if (this.handsFreeBridge) {
      this.handsFreeBridge.updateConfig(config);
      return;
    }
    void this.ensureHandsFreeBridge().then((bridge) => {
      bridge?.updateConfig(config);
    });
  }

  exportSnapshotPng(): void {
    this.post({ type: 'cgs-export-png' });
  }

  resize(): void {
    // Iframe fills container via CSS 100% x 100%; viewer3d.js responds to window resize.
    this.updatePresetPillVisibility();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.webGpuProbeSeq += 1;
    if (this.reloadTimer !== null) {
      window.clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
    this.activeLoadId += 1;
    this.iframeReady = false;
    this.postRaw({ type: 'cgs-cancel-load', loadId: this.activeLoadId });
    window.removeEventListener('message', this.onMessageBound);
    window.removeEventListener(CAST_LINE_EVENT, this.onCastLine);
    window.removeEventListener('cgs:highlight-velocity', this.onHighlightVelocityBound);
    window.removeEventListener('cgs:set-depth-bounds', this.onDepthBoundsEventBound);
    window.removeEventListener('cgs:set-projection', this.onProjectionEventBound);
    window.removeEventListener('cgs:set-fov', this.onFovEventBound);
    window.removeEventListener('cgs:colorbar-autorange', this.onColorbarAutoRangeEventBound);
    window.removeEventListener('cgs:set-roi-mode', this.onRoiModeEventBound);
    window.removeEventListener('cgs:select-roi', this.onSelectRoiEventBound);
    window.removeEventListener('cgs:set-parttype-layer', this.onPartTypeLayerEventBound);
    window.removeEventListener('cgs:set-doppler-ray', this.onDopplerRayEventBound);
    window.removeEventListener('cgs:set-doppler-ray-profile', this.onDopplerProfileEventBound);
    window.removeEventListener('cgs-brush-parcel', this.onBrushParcelEventBound);
    window.removeEventListener('cgs-set-subset-mask', this.onSubsetMaskEventBound);
    window.removeEventListener('cgs:set-adaptive-lod', this.onAdaptiveLodEventBound);
    window.removeEventListener('cgs:set-local-resolution', this.onLocalResEventBound);
    window.removeEventListener('online', this.onOnlineBound);
    window.removeEventListener('cgs:set-splat-render-mode', this.onSplatRenderModeEventBound);
    this.el.removeEventListener('keydown', this.onViewportKeyDownBound);
    this.el.removeEventListener('pointerdown', this.onViewportPointerDownBound);
    this.el.removeEventListener('wheel', this.onViewportWheelBound);
    window.removeEventListener('pointerup', this.onViewportPointerUpBound);
    window.removeEventListener('pointercancel', this.onViewportPointerUpBound);
    if (this.pointerDragActive) {
      this.pointerDragActive = false;
      setElementCursor(this.el, resolve3DCursor({}));
      lockGlobalCursor(null);
    }
    this.detachIframeInteractionBridge();
    this.cancelCameraFlyTo();
    this.interactiveDpr.dispose();
    if (this.el.dataset.interactiveDpr !== undefined) {
      delete this.el.dataset.interactiveDpr;
    }
    this.cameraHistory.clear();
    this.clearHistoryEchoSuppression();
    this.undoBtnEl = null;
    this.redoBtnEl = null;
    this.pendingSubsetMask = null;
    this.pendingAdaptiveLod = null;
    this.pendingVelocityHighlight = null;
    this.pendingCameraPreset = null;
    this.pendingExplorerLayer = null;
    this.pendingSpecies = null;
    this.pendingDepthBounds = null;
    this.pendingProjection = null;
    this.pendingFov = null;
    this.pendingColorbarAutoRange = null;
    this.pendingRoiMode = null;
    this.pendingPartTypeLayers.clear();
    this.pendingDopplerRayProfile = null;
    this.pendingDopplerRayEnabled = null;
    this.dopplerRayEnabled = false;
    this.activeCameraPreset = null;
    this.pendingRenderMode = null;
    this.activeRenderMode = 'clipmap';
    this.pendingSplatRenderMode = null;
    this.activeSplatRenderMode = {
      engineMode: 'volume-raymarch',
      radiativeTransfer: 'optically-thin',
    };
    this.drawerOpen = false;
    for (const [, entry] of this.pendingCaptures) {
      window.clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pendingCaptures.clear();
    for (const abort of Array.from(this.pendingRequests)) {
      abort();
    }
    this.pendingRequests.clear();
    this.telemetryListeners.clear();
    this.rayPickListeners.clear();
    this.customRayListeners.clear();
    this.roiListeners.clear();
    this.telemetryConsumerKeys.clear();
    this.telemetrySubscribed = false;
    this.lastTelemetryRenderer = '';
    this.lastKnownCameraPose = null;
    this.pendingLocalSurvey = null;
    this.view3dRules = null;
    this.studioBaseline = null;
    this.studioSent = { sections: {}, stars: {} };
    this.lastSentLayers = null;
    this.emptyStateReason = null;
    this.emptyStateEl?.remove();
    this.emptyStateEl = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.presetButtons.clear();
    if (
      this.onBrightnessDocPointerDown &&
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener('pointerdown', this.onBrightnessDocPointerDown);
    }
    this.onBrightnessDocPointerDown = null;
    this.brightnessPopoverOpen = false;
    this.brightnessBtnEl = null;
    this.brightnessPopoverEl = null;
    this.presetPillEl?.remove();
    this.presetPillEl = null;
    this.destroyed = true;
    this.handsFreeBridge?.dispose();
    this.handsFreeBridge = null;
    this.renderStudioPlaceholderEl?.remove();
    this.renderStudioPlaceholderEl = null;
    this.renderStudioPanel?.dispose();
    this.renderStudioPanel = null;
    this.pendingRenderStudio = null;
    this.pendingStudioCamera = null;
    this.pendingStudioPostFx = null;
    this.pendingStudioClip = null;
    this.pendingTransferFunction2D = null;
    this.staleFrameEl?.remove();
    this.staleFrameEl = null;
    this.loadingChipEl?.remove();
    this.loadingChipEl = null;
    this.loadingHairlineEl?.remove();
    this.loadingHairlineEl = null;
    if (this.lodHudSettleTimer !== null) {
      window.clearTimeout(this.lodHudSettleTimer);
      this.lodHudSettleTimer = null;
    }
    this.cloudyGridBadgeEl?.remove();
    this.cloudyGridBadgeEl = null;
    this.lodHudEl?.remove();
    this.lodHudEl = null;
    this.lodHudLabelEl = null;
    this.lodHudBarFillEl = null;
    this.hudStatusLaneEl?.remove();
    this.hudStatusLaneEl = null;
    this.resolveReadyWaiters(false);
    this.unsubscribe();
    this.unsubSettings();
    this.iframe?.remove();
    this.iframe = null;
  }

  private resolveReadyWaiters(ok: boolean): void {
    for (const resolve of this.readyWaiters) {
      resolve(ok);
    }
    this.readyWaiters.clear();
  }

  waitForReady(timeoutMs = 8000, signal?: AbortSignal): Promise<boolean> {
    if (this.disposed || this.destroyed || signal?.aborted) return Promise.resolve(false);
    if (this.iframeReady && this.reloadTimer === null) return Promise.resolve(true);
    const safeTimeoutMs = Number.isFinite(timeoutMs) ? Math.max(100, timeoutMs) : 8000;
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        this.readyWaiters.delete(onReady);
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(ok);
      };
      const onReady = (ok: boolean) => done(ok);
      const onAbort = () => done(false);
      const timer = window.setTimeout(() => done(false), safeTimeoutMs);
      this.readyWaiters.add(onReady);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
