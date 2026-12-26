import { SCALE_PHYSICS } from '../api/coreClient';
import {
  DEFAULT_B_TURB_KMS,
  CATALOG_OBJECTS,
  NATIVE_BENCHMARK_CLUSTER,
  NATIVE_BENCHMARK_GALAXY,
  TRANSFER_PRESETS,
  ensureFullCatalogLoaded,
  isFullCatalogLoaded,
  queueOpenNote,
  resolveRetiredPreset,
} from '../data/catalog';
import type {
  CosmicObject,
  ExperienceMode,
  HelpTabId,
  LayerState,
  LayoutMode,
  ScaleId,
  StudioState,
  ThemeMode,
  TransferPresetId,
  TransferState,
  UiMode,
} from '../types';
import { uisfx } from '../utils/uisfx';
import { writeShowExplanationsPreference } from '../lib/scienceExplainer';
import { isFavoritesFilter } from '../lib/objectFilter';
import { loadLineSelection, sameLineIds, sanitizeLineIds, saveLineSelection } from '../lib/lineSelection';
import {
  getObservatoryState,
  setObservatoryPreset,
  setObservedRedshift,
  subscribeObservatory,
} from '../lib/observatories';
import {
  DEFAULT_R_EUV,
  DEFAULT_R_XRAY,
  readViewParams,
  writeViewParams,
  type LinkedInstrument,
  type LinkedView,
} from './viewLink';

type Listener = (state: StudioState, changedKeys: Set<keyof StudioState>) => void;

export const WORKSPACE_STORAGE_KEY = 'cgs_workspace_v1';
export const UI_MODE_STORAGE_KEY = 'cgs.uiMode';
export const EXPERIENCE_MODE_STORAGE_KEY = 'cgs.experienceMode';
const LEGACY_THEME_KEY = 'cgs-theme';
const FORBIDDEN_STATE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function getOwnProp(obj: Record<string, unknown>, key: string): unknown {
  return !FORBIDDEN_STATE_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key)
    ? obj[key]
    : undefined;
}

export interface PersistedWorkspaceState {
  scale: ScaleId;
  objectId: string;
  theme: ThemeMode;
  layoutMode: LayoutMode;
  swapPanes?: boolean;
  railCollapsed?: boolean;
  uiMode?: UiMode;
  experienceMode?: ExperienceMode;
  soundMuted: boolean;
  colorblindSafe?: boolean;
  /** Sightline and instrument (`viewLink.ts`). */
  view?: LinkedView;
}

interface PendingCatalogObject {
  objectId: string;
  scale: ScaleId | null;
  view: LinkedView | null;
}

/** Slider drags change the address many times a second; browsers limit how often it may be written. */
const VIEW_PERSIST_DELAY_MS = 300;
const DEFAULT_RAY_AZIMUTH_DEG = 38;
const DEFAULT_RAY_INCLINATION_DEG = 64;

export const isLocalObject = (obj: CosmicObject): boolean => Boolean(obj.hdf5Path) || obj.id.startsWith('native-');

const defaultRay = (scale: ScaleId): StudioState['ray'] => ({
  impactB: SCALE_PHYSICS[scale].defaultImpactB,
  azimuthDeg: DEFAULT_RAY_AZIMUTH_DEG,
  inclinationDeg: DEFAULT_RAY_INCLINATION_DEG,
});

const clampRay = (ray: StudioState['ray']): StudioState['ray'] => ({
  impactB: Math.max(0, Math.min(0.95, Number.isFinite(ray.impactB) ? ray.impactB : 0.28)),
  azimuthDeg: ((Number.isFinite(ray.azimuthDeg) ? ray.azimuthDeg : 0) % 360 + 360) % 360,
  inclinationDeg: Math.max(
    5,
    Math.min(175, Number.isFinite(ray.inclinationDeg) ? ray.inclinationDeg : DEFAULT_RAY_INCLINATION_DEG),
  ),
});

/** Say what opened when a link or the last session named an object that is not here. */
function noteMissingObject(objectId: string, shown: CosmicObject): void {
  queueOpenNote(
    objectId.startsWith('native-')
      ? `The local file is not open. Open it again with File, Open Snapshot. Showing ${shown.name}`
      : `No object "${objectId.slice(0, 60)}" in the catalogue. Showing ${shown.name}`,
  );
}

export function isValidScale(v: unknown): v is ScaleId {
  return v === 'ISM' || v === 'CGM' || v === 'ICM' || v === 'IGM';
}

function isValidLayout(v: unknown): v is LayoutMode {
  return v === 'split' || v === '3d' || v === 'spectra';
}

export function isValidTheme(v: unknown): v is ThemeMode {
  return v === 'dark' || v === 'light';
}

function isValidUiMode(v: unknown): v is UiMode {
  return v === 'research' || v === 'explorer';
}

export function isValidExperienceMode(v: unknown): v is ExperienceMode {
  return v === 'guided' || v === 'advanced';
}

/** Matches the `max-width: 820px` block in studio.css where the rail drawer becomes an overlay sheet. */
export function isNarrowViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return Boolean(window.matchMedia('(max-width: 820px)')?.matches);
  } catch {
    return false;
  }
}

function parseBoolFlag(raw: string | null): boolean | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
  return undefined;
}

export function parseWorkspaceHash(
  hashStr: string = typeof window !== 'undefined' ? window.location.hash : '',
): Partial<PersistedWorkspaceState> {
  const cleaned = hashStr.replace(/^#/, '').replace(/^\?/, '').trim();
  if (!cleaned) return {};

  const params = new URLSearchParams(cleaned);
  const out: Partial<PersistedWorkspaceState> = {};

  const rawScale = (params.get('scale') ?? '').trim().toUpperCase();
  if (isValidScale(rawScale)) {
    out.scale = rawScale;
  }

  const rawObj = (params.get('obj') ?? params.get('object') ?? params.get('objectId') ?? '').trim();
  if (rawObj.length > 0) {
    out.objectId = rawObj;
  }

  const rawLayout = (params.get('layout') ?? params.get('layoutMode') ?? '').trim().toLowerCase();
  if (isValidLayout(rawLayout)) {
    out.layoutMode = rawLayout;
  }

  const swapFlag = parseBoolFlag(params.get('swap') ?? params.get('swapPanes'));
  if (swapFlag !== undefined) {
    out.swapPanes = swapFlag;
  }

  const rawTheme = (params.get('theme') ?? '').trim().toLowerCase();
  if (isValidTheme(rawTheme)) {
    out.theme = rawTheme;
  }

  const rawMode = (params.get('mode') ?? params.get('uiMode') ?? '').trim().toLowerCase();
  if (isValidUiMode(rawMode)) {
    out.uiMode = rawMode;
  }

  const mutedFlag = parseBoolFlag(params.get('muted'));
  if (mutedFlag !== undefined) {
    out.soundMuted = mutedFlag;
  } else {
    const soundFlag = parseBoolFlag(params.get('sound'));
    if (soundFlag !== undefined) {
      out.soundMuted = !soundFlag;
    }
  }

  const rawCam = (params.get('cam') ?? '').trim();
  if (rawCam) {
    const parts = rawCam.split(',').map((x) => x.trim());
    if (parts.length === 6 && !parts.some((x) => x === '')) {
      const nums = parts.map(Number);
      if (nums.every(Number.isFinite) && Math.hypot(nums[3], nums[4], nums[5]) >= 1e-6) {
        (out as PersistedWorkspaceCameraFields).cam = rawCam;
      }
    }
  }
  const rawPv = (params.get('pv') ?? '').trim();
  if (rawPv) {
    const parts = rawPv.split(',').map((x) => x.trim());
    if (parts.length === 3 && !parts.some((x) => x === '') && parts.map(Number).every(Number.isFinite)) {
      (out as PersistedWorkspaceCameraFields).pv = rawPv;
    }
  }
  const rawProj = (params.get('proj') ?? '').trim().toLowerCase();
  if (rawProj === 'ortho' || rawProj === 'persp') {
    (out as PersistedWorkspaceCameraFields).proj = rawProj;
  }
  const rawFov = Number(params.get('fov'));
  if (params.get('fov') !== null && Number.isFinite(rawFov) && rawFov >= 15 && rawFov <= 90) {
    (out as PersistedWorkspaceCameraFields).fov = Math.round(rawFov);
  }
  const rawOz = Number(params.get('oz'));
  if (params.get('oz') !== null && Number.isFinite(rawOz) && rawOz >= 0.05 && rawOz <= 200) {
    (out as PersistedWorkspaceCameraFields).oz = Number(rawOz.toFixed(4));
  }
  const rawOt = Number(params.get('ot'));
  if (params.get('ot') !== null && Number.isFinite(rawOt) && rawOt > 0 && rawOt <= 1e7) {
    (out as PersistedWorkspaceCameraFields).ot = Number(rawOt.toFixed(4));
  }
  const view = readViewParams(params);
  if (view) out.view = view;

  return out;
}

export interface PersistedWorkspaceCameraFields {
  cam?: string;
  pv?: string;
  proj?: 'persp' | 'ortho';
  fov?: number;
  oz?: number;
  ot?: number;
}

export interface ShareableCameraPoseSnapshot {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  fov: number;
  projection: 'persp' | 'ortho';
  orthoZoom?: number;
  orthoTop?: number;
}

export function buildWorkspaceHash(
  ws: Pick<PersistedWorkspaceState, 'scale' | 'objectId' | 'layoutMode' | 'theme'> &
    PersistedWorkspaceCameraFields & {
      swapPanes?: boolean;
      view?: LinkedView;
    },
): string {
  let hash = `#scale=${encodeURIComponent(ws.scale)}&obj=${encodeURIComponent(ws.objectId)}&layout=${encodeURIComponent(ws.layoutMode)}&theme=${encodeURIComponent(ws.theme)}`;
  if (ws.swapPanes) hash += '&swap=1';
  if (ws.view) {
    const viewParams = writeViewParams(ws.view, SCALE_PHYSICS[ws.scale].defaultVelWindow);
    if (viewParams) hash += `&${viewParams}`;
  }
  if (ws.cam) hash += `&cam=${encodeURIComponent(ws.cam)}`;
  if (ws.pv) hash += `&pv=${encodeURIComponent(ws.pv)}`;
  if (ws.proj) hash += `&proj=${encodeURIComponent(ws.proj)}`;
  if (typeof ws.fov === 'number' && Number.isFinite(ws.fov)) hash += `&fov=${Math.round(ws.fov)}`;
  if (typeof ws.oz === 'number' && Number.isFinite(ws.oz)) hash += `&oz=${Number(ws.oz.toFixed(4))}`;
  if (typeof ws.ot === 'number' && Number.isFinite(ws.ot)) hash += `&ot=${Number(ws.ot.toFixed(4))}`;
  return hash;
}

function readQueryUiMode(): UiMode | undefined {
  try {
    if (typeof window === 'undefined') return undefined;
    const raw = (new URLSearchParams(window.location.search).get('mode') ?? '').trim().toLowerCase();
    if (isValidUiMode(raw)) return raw;
  } catch {
    // ignore URL errors
  }
  return undefined;
}

function readQueryTheme(): ThemeMode | undefined {
  try {
    if (typeof window === 'undefined') return undefined;
    const raw = (new URLSearchParams(window.location.search).get('theme') ?? '').trim().toLowerCase();
    if (isValidTheme(raw)) return raw;
  } catch {
    // ignore URL errors
  }
  return undefined;
}

export function readUrlThemeOverride(): ThemeMode | undefined {
  return readQueryTheme() ?? parseWorkspaceHash().theme;
}

export function readPersistedDefaultScale(): ScaleId | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem('cgs_studio_settings_v1');
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return undefined;
    const settings = getOwnProp(parsed, 'settings');
    const candidate = isPlainRecord(settings)
      ? getOwnProp(settings, 'defaultScale')
      : getOwnProp(parsed, 'defaultScale');
    if (isValidScale(candidate)) return candidate;
  } catch {
    // ignore storage errors
  }
  return undefined;
}

function readPersistedUiMode(): UiMode | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const saved = localStorage.getItem(UI_MODE_STORAGE_KEY);
    if (isValidUiMode(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return undefined;
}

export function readPersistedExperienceMode(): ExperienceMode | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const saved = localStorage.getItem(EXPERIENCE_MODE_STORAGE_KEY);
    if (isValidExperienceMode(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return undefined;
}

function readLegacyTheme(): ThemeMode | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const saved = localStorage.getItem(LEGACY_THEME_KEY);
    if (isValidTheme(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return undefined;
}

function readPersistedWorkspace(): Partial<PersistedWorkspaceState> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return {};

    const out: Partial<PersistedWorkspaceState> = {};
    const rawScale = getOwnProp(parsed, 'scale');
    if (typeof rawScale === 'string') {
      const up = rawScale.trim().toUpperCase();
      if (isValidScale(up)) out.scale = up;
    }
    const rawObjectId = getOwnProp(parsed, 'objectId');
    if (typeof rawObjectId === 'string' && rawObjectId.trim().length > 0) {
      out.objectId = rawObjectId.trim();
    }
    const rawTheme = getOwnProp(parsed, 'theme');
    if (isValidTheme(rawTheme)) {
      out.theme = rawTheme;
    }
    const rawLayout = getOwnProp(parsed, 'layoutMode');
    if (isValidLayout(rawLayout)) {
      out.layoutMode = rawLayout;
    }
    const rawSwap = getOwnProp(parsed, 'swapPanes');
    if (typeof rawSwap === 'boolean') {
      out.swapPanes = rawSwap;
    }
    const rawRail = getOwnProp(parsed, 'railCollapsed');
    if (typeof rawRail === 'boolean') {
      out.railCollapsed = rawRail;
    }
    const rawUiMode = getOwnProp(parsed, 'uiMode');
    if (isValidUiMode(rawUiMode)) {
      out.uiMode = rawUiMode;
    }
    const rawExpMode = getOwnProp(parsed, 'experienceMode');
    if (isValidExperienceMode(rawExpMode)) {
      out.experienceMode = rawExpMode;
    }
    const rawMuted = getOwnProp(parsed, 'soundMuted');
    if (typeof rawMuted === 'boolean') {
      out.soundMuted = rawMuted;
    }
    const rawCvd = getOwnProp(parsed, 'colorblindSafe');
    if (typeof rawCvd === 'boolean') {
      out.colorblindSafe = rawCvd;
    }
    const rawView = getOwnProp(parsed, 'view');
    if (typeof rawView === 'string') {
      const view = readViewParams(new URLSearchParams(rawView));
      if (view) out.view = view;
    }
    return out;
  } catch {
    return {};
  }
}

function findCatalogObject(
  objectId: string | null | undefined,
  preferredScale?: ScaleId | null,
  extraObjects: CosmicObject[] = [],
): CosmicObject | null {
  const needle = (objectId ?? '').trim();
  if (!needle) return null;
  const retired = resolveRetiredPreset(needle);
  if (retired) return retired;
  const all = extraObjects.length > 0 ? [...extraObjects, ...CATALOG_OBJECTS] : CATALOG_OBJECTS;

  const exact = all.find((o) => o.id === needle);
  if (exact) return exact;

  const lower = needle.toLowerCase();
  const ciExact = all.find((o) => o.id.toLowerCase() === lower);
  if (ciExact) return ciExact;

  if (preferredScale) {
    const rawInScale = all.find(
      (o) => o.scale === preferredScale && o.rawId?.toLowerCase() === lower,
    );
    if (rawInScale) return rawInScale;
  }

  return all.find((o) => o.rawId?.toLowerCase() === lower) ?? null;
}

function getDefaultObjectForScale(scale: ScaleId): CosmicObject {
  if (scale === 'CGM') return NATIVE_BENCHMARK_GALAXY;
  if (scale === 'ICM') return NATIVE_BENCHMARK_CLUSTER;
  return CATALOG_OBJECTS.find((o) => o.scale === scale) ?? NATIVE_BENCHMARK_GALAXY;
}

const EXPLICIT_NON_SPECTRA_WS = new Set([
  'cgm',
  '3d',
  '3dview',
  'halo',
  'cgm3d',
  'fits',
  '2d',
  'maps',
  '2dmaps',
  'imaging',
  'image',
  'ifu',
  'studio',
  'labs',
  'agent',
  'hub',
]);

const EXPLICIT_SPECTRA_WS = new Set(['spectra', '1d', 'spec', 'spectroscopy', 'voigt']);

export function resolveInitialLayoutMode(opts: {
  hashLayoutMode?: LayoutMode;
  savedLayoutMode?: LayoutMode;
  search?: string;
}): LayoutMode {
  const rawSearch =
    opts.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  let rawWs = '';
  if (rawSearch) {
    try {
      const params = new URLSearchParams(
        rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch,
      );
      let candidate = '';
      for (const key of ['workspace', 'ws', 'tab'] as const) {
        const val = params.get(key);
        if (val !== null && val.trim() !== '') {
          candidate = val;
          break;
        }
      }
      rawWs = candidate
        .trim()
        .toLowerCase()
        .replace(/[\s_-]+/g, '');
    } catch {
      // ignore malformed URL search string
    }
  }
  if (EXPLICIT_SPECTRA_WS.has(rawWs)) {
    return 'spectra';
  }
  const hasExplicitNonSpectraWs = EXPLICIT_NON_SPECTRA_WS.has(rawWs);
  if (opts.hashLayoutMode && !(hasExplicitNonSpectraWs && opts.hashLayoutMode === 'spectra')) {
    return opts.hashLayoutMode;
  }
  if (opts.savedLayoutMode && opts.savedLayoutMode !== 'spectra') {
    return opts.savedLayoutMode;
  }
  return '3d';
}

export function resolveInitialWorkspace(): {
  object: CosmicObject;
  scale: ScaleId;
  theme: ThemeMode;
  layoutMode: LayoutMode;
  swapPanes: boolean;
  railCollapsed: boolean;
  uiMode: UiMode;
  experienceMode: ExperienceMode;
  hasExplicitExperienceMode: boolean;
  soundMuted: boolean;
  colorblindSafe: boolean;
  pendingCatalogObject: PendingCatalogObject | null;
  view: LinkedView | null;
} {
  const hashState = parseWorkspaceHash();
  const savedState = readPersistedWorkspace();
  const queryUiMode = readQueryUiMode();
  const queryTheme = readQueryTheme();
  const persistedUiMode = readPersistedUiMode();
  const persistedExperienceMode = readPersistedExperienceMode();

  const theme: ThemeMode = queryTheme ?? hashState.theme ?? savedState.theme ?? readLegacyTheme() ?? 'dark';
  const layoutMode: LayoutMode = resolveInitialLayoutMode({
    hashLayoutMode: hashState.layoutMode,
    savedLayoutMode: savedState.layoutMode,
  });
  const swapPanes: boolean = Boolean(hashState.swapPanes ?? savedState.swapPanes ?? false);
  // At <=820px the open rail drawer covers the workspace, so a first visit starts with it closed.
  const railCollapsed: boolean = Boolean(savedState.railCollapsed ?? isNarrowViewport());
  const uiMode: UiMode = queryUiMode ?? hashState.uiMode ?? persistedUiMode ?? savedState.uiMode ?? 'research';
  const experienceMode: ExperienceMode =
    persistedExperienceMode ?? savedState.experienceMode ?? 'advanced';
  const hasExplicitExperienceMode = Boolean(
    persistedExperienceMode ?? savedState.experienceMode,
  );
  const colorblindSafe: boolean = Boolean(savedState.colorblindSafe);

  let hasQuerySfx = false;
  try {
    if (typeof window !== 'undefined') {
      const q = new URLSearchParams(window.location.search).get('sfx');
      hasQuerySfx = q === 'on' || q === 'off';
    }
  } catch {
    // ignore URL errors
  }

  const soundMuted: boolean =
    hashState.soundMuted !== undefined
      ? hashState.soundMuted
      : !hasQuerySfx && savedState.soundMuted !== undefined
        ? savedState.soundMuted
        : !uisfx.isEnabled();

  let object: CosmicObject | null = null;
  let pendingCatalogObject: PendingCatalogObject | null = null;
  // The address wins as a whole: a link never picks up the sightline or instrument of the last session.
  const view = (hashState.objectId || hashState.scale ? hashState.view : savedState.view) ?? null;
  let sightlineObject: CosmicObject | null = null;
  if (hashState.objectId) {
    object = sightlineObject = findCatalogObject(hashState.objectId, hashState.scale);
    if (!object && !isFullCatalogLoaded()) {
      pendingCatalogObject = {
        objectId: hashState.objectId,
        scale: hashState.scale ?? null,
        view,
      };
    }
  }
  if (!object && hashState.scale) {
    object = getDefaultObjectForScale(hashState.scale);
  }
  if (!object && savedState.objectId) {
    object = findCatalogObject(savedState.objectId, savedState.scale);
    if (!hashState.objectId) sightlineObject = object;
    if (!object && !pendingCatalogObject && !isFullCatalogLoaded()) {
      pendingCatalogObject = {
        objectId: savedState.objectId,
        scale: savedState.scale ?? null,
        view,
      };
    }
  }
  if (!object && savedState.scale) {
    object = getDefaultObjectForScale(savedState.scale);
  }
  if (!object) {
    const defaultScale = readPersistedDefaultScale();
    object = defaultScale ? getDefaultObjectForScale(defaultScale) : NATIVE_BENCHMARK_GALAXY;
  }
  const wantedId = hashState.objectId ?? (hashState.scale ? undefined : savedState.objectId);
  if (wantedId && !sightlineObject && !pendingCatalogObject) noteMissingObject(wantedId, object);

  return {
    object,
    scale: object.scale,
    theme,
    layoutMode,
    swapPanes,
    railCollapsed,
    uiMode,
    experienceMode,
    hasExplicitExperienceMode,
    soundMuted,
    colorblindSafe,
    pendingCatalogObject,
    // A sightline belongs to its own object; the instrument applies to whatever is shown.
    view: view && !sightlineObject ? { ...view, sightlineId: null, customRay: false, ray: undefined } : view,
  };
}

export class StudioStore {
  private state: StudioState;
  private listeners = new Set<Listener>();
  private selectedSightlineId: string | null = null;
  private customRayActive = false;
  private rayBaseId: string | null = null;
  private matchNearestSightline = false;
  private suppressHashSync = false;
  private pendingCatalogObject: PendingCatalogObject | null = null;
  private pendingCatalogToken = 0;
  private hasExplicitExperienceMode = false;
  private viewPersistTimer: ReturnType<typeof setTimeout> | null = null;
  /** True when the link or the last session brought its own R and S/N, so the default instrument must not replace them. */
  readonly restoredInstrument: boolean;

  constructor() {
    const initial = resolveInitialWorkspace();
    this.pendingCatalogObject = initial.pendingCatalogObject;
    this.hasExplicitExperienceMode = initial.hasExplicitExperienceMode;
    const scaleCfg = SCALE_PHYSICS[initial.scale];
    const isLocal = isLocalObject(initial.object);
    const instrument = initial.view?.instrument;
    this.restoredInstrument = Boolean(instrument);

    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', initial.theme);
      document.documentElement.setAttribute('data-cvd', String(initial.colorblindSafe));
      document.documentElement.dataset.uiMode = initial.uiMode;
      document.documentElement.dataset.experienceMode = initial.experienceMode;
    }
    if (uisfx.isEnabled() === initial.soundMuted) {
      uisfx.setEnabled(!initial.soundMuted);
    }

    this.customRayActive = isLocal || Boolean(initial.view?.customRay);
    this.selectedSightlineId = isLocal ? null : initial.view?.sightlineId ?? null;
    this.rayBaseId = isLocal ? null : initial.view?.movedFrom ?? null;
    this.state = {
      engineMode: isLocal ? 'rust-local' : 'hf-cloud',
      uiMode: initial.uiMode,
      experienceMode: initial.experienceMode,
      layoutMode: initial.layoutMode,
      swapPanes: initial.swapPanes,
      theme: initial.theme,
      colorblindSafe: initial.colorblindSafe,
      railCollapsed: initial.railCollapsed,
      activeScale: initial.scale,
      activeObject: initial.object,
      renderMode: 'volume',
      activeField: 'nH',
      activeEmissionLine: 'Ha_6563',
      cloudyModel: 'c23-fg20',
      layers: {
        gas: true,
        stars: true,
        starMix: 0.90,
        starMu0: 22.3,
        dust: true,
        dustLaw: 'skirt',
        dustOpacity: 1.0,
        virialShell: false,
        sightline: false,
        boundingBox: true,
      },
      transfer: {
        preset: 'ramp',
        densityGain: 1.55,
        floor: 0.04,
        gamma: 1.0,
        shade: 0.0,
        gmax: 0.5,
        colormap: 'inferno',
        sliceEnabled: false,
        slicePos: 0.0,
      },
      autoOrbit: false,
      handsFree: false,
      ray: clampRay(initial.view?.ray ?? defaultRay(initial.scale)),
      spectraControls: {
        rUV: 18000,
        rEUV: DEFAULT_R_EUV,
        rXray: DEFAULT_R_XRAY,
        snr: 25,
        velWindow: scaleCfg.defaultVelWindow,
        bTurbKms: DEFAULT_B_TURB_KMS,
        showIntrinsic: true,
        showNoise: true,
        showVoigtFit: true,
        bandFilter: 'ALL',
        selectedLineIds: loadLineSelection(),
      },
      zoomCenter: [0, 0, 0],
      zoomHalfExtent: initial.object.boxSize / 2,
      lodLevel: 3,
      telemetry: {
        connected: false,
        cores: (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 0) || 16,
        // 0 = not measured yet; never show invented numbers
        rayLatencyMs: 0,
        voxelizeLatencyMs: 0,
        memoryMb: 0,
        activeCells: initial.object.cells,
        snapshotLabel: initial.object.name,
        lastError: null,
      },
      paletteOpen: false,
      hdf5ModalOpen: false,
      hdf5ModalTab: 'local',
      helpModalOpen: false,
      helpTab: 'quickstart',
      searchQuery: '',
      suiteFilter: 'ALL',
      sortBy: 'default',
      nativeSnapshots: [],
    };
    if (instrument) this.applyInstrument(instrument);

    this.persistWorkspace(true);
    if (this.pendingCatalogObject) {
      this.schedulePendingCatalogReconcile();
    }
    uisfx.subscribe(() => {
      this.persistWorkspace(false);
    });
    subscribeObservatory(() => this.scheduleViewPersist());
  }

  private scheduleViewPersist(): void {
    if (this.viewPersistTimer !== null) return;
    this.viewPersistTimer = setTimeout(() => {
      this.viewPersistTimer = null;
      this.persistWorkspace(true);
    }, VIEW_PERSIST_DELAY_MS);
  }

  /** The sightline and instrument on screen, as links, reloads and sessions carry them. */
  getLinkedView(): LinkedView {
    const { spectraControls, ray, activeObject } = this.state;
    const { presetId, zObs } = getObservatoryState();
    const local = isLocalObject(activeObject);
    return {
      sightlineId: local ? null : this.selectedSightlineId,
      customRay: local || this.customRayActive,
      ...(!local && this.customRayActive && this.rayBaseId ? { movedFrom: this.rayBaseId } : {}),
      ray: { ...ray },
      instrument: { controls: { ...spectraControls }, observatoryId: presetId, zObs },
    };
  }

  /** `getLinkedView` written as address fields. */
  getViewParams(): string {
    return writeViewParams(this.getLinkedView(), SCALE_PHYSICS[this.state.activeScale].defaultVelWindow);
  }

  private applyInstrument(instrument: LinkedInstrument): void {
    // The preset first: selecting one also sets its own R and S/N.
    setObservatoryPreset(instrument.observatoryId);
    // A link leaves out the velocity window when it is the scale's own.
    const velWindow = SCALE_PHYSICS[this.state.activeScale].defaultVelWindow;
    this.updateSpectraControls({ velWindow, ...instrument.controls });
    setObservedRedshift(instrument.zObs);
  }

  /** True while the object a link names is still being looked up and a stand-in is on screen. */
  isStandInShown(): boolean {
    return this.pendingCatalogObject !== null;
  }

  private schedulePendingCatalogReconcile(): void {
    const pending = this.pendingCatalogObject;
    if (!pending) return;
    const token = ++this.pendingCatalogToken;
    void ensureFullCatalogLoaded()
      .then(() => {
        if (this.pendingCatalogToken !== token || !this.pendingCatalogObject) return;
        const target = this.pendingCatalogObject;
        this.pendingCatalogObject = null;
        const resolved = findCatalogObject(
          target.objectId,
          target.scale,
          this.state.nativeSnapshots,
        );
        if (resolved) {
          this.openLinked(resolved, target.view);
        } else {
          noteMissingObject(target.objectId, this.state.activeObject);
          this.persistWorkspace(true);
        }
      })
      .catch(() => {
        if (this.pendingCatalogToken === token) {
          this.pendingCatalogObject = null;
          queueOpenNote(`The full catalogue could not be read. Showing ${this.state.activeObject.name}`);
        }
      });
  }

  get(): StudioState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private shareableCameraProvider: (() => ShareableCameraPoseSnapshot | null) | null = null;

  setShareableCameraProvider(provider: (() => ShareableCameraPoseSnapshot | null) | null): void {
    this.shareableCameraProvider = provider;
  }

  getShareableHash(): string {
    return buildWorkspaceHash({
      scale: this.state.activeScale,
      objectId: this.state.activeObject.id,
      layoutMode: this.state.layoutMode,
      theme: this.state.theme,
      swapPanes: this.state.swapPanes,
      view: this.getLinkedView(),
    });
  }

  getShareableUrl(): string {
    const hash = this.getShareableHash();
    const camPose = this.shareableCameraProvider?.() ?? null;
    const r2 = (x: number) => {
      const v = Math.round(x * 100) / 100;
      return Object.is(v, -0) ? 0 : v;
    };
    const r1 = (x: number) => {
      const v = Math.round(x * 10) / 10;
      return Object.is(v, -0) ? 0 : v;
    };
    const applyCameraParams = (sp: URLSearchParams) => {
      if (!camPose) return;
      sp.set('cam', [...camPose.position, ...camPose.up].map(r2).join(','));
      if (Math.hypot(camPose.target[0], camPose.target[1], camPose.target[2]) > 0.5) {
        sp.set('pv', camPose.target.map(r1).join(','));
      } else {
        sp.delete('pv');
      }
      if (camPose.projection === 'ortho') {
        sp.set('proj', 'ortho');
        if (typeof camPose.orthoZoom === 'number' && Number.isFinite(camPose.orthoZoom) && Math.abs(camPose.orthoZoom - 1) > 1e-4) {
          sp.set('oz', String(Number(camPose.orthoZoom.toFixed(4))));
        } else {
          sp.delete('oz');
        }
        if (typeof camPose.orthoTop === 'number' && Number.isFinite(camPose.orthoTop) && camPose.orthoTop > 0) {
          sp.set('ot', String(Number(camPose.orthoTop.toFixed(4))));
        }
      } else {
        sp.delete('proj');
        sp.delete('oz');
        sp.delete('ot');
      }
      if (Number.isFinite(camPose.fov) && Math.round(camPose.fov) !== 22) {
        sp.set('fov', String(Math.round(camPose.fov)));
      } else {
        sp.delete('fov');
      }
    };
    if (typeof window === 'undefined') {
      const sp = new URLSearchParams();
      sp.set('mode', this.state.uiMode);
      applyCameraParams(sp);
      return `?${sp.toString()}${hash}`;
    }
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('live_token');
      url.searchParams.delete('code');
      url.searchParams.set('mode', this.state.uiMode);
      applyCameraParams(url.searchParams);
      url.hash = hash;
      return url.toString();
    } catch {
      const base =
        window.location.origin && window.location.origin !== 'null'
          ? `${window.location.origin}${window.location.pathname}`
          : window.location.href.split('#')[0].split('?')[0];
      const sp = new URLSearchParams(window.location.search);
      sp.delete('live_token');
      sp.delete('code');
      sp.set('mode', this.state.uiMode);
      applyCameraParams(sp);
      return `${base}?${sp.toString()}${hash}`;
    }
  }

  private persistWorkspace(syncHash: boolean): void {
    const pendingObj = this.pendingCatalogObject;
    const scale = pendingObj?.scale ?? this.state.activeScale;
    const view = pendingObj ? pendingObj.view : this.getLinkedView();
    const payload: Omit<PersistedWorkspaceState, 'view'> & { view?: string } = {
      scale,
      objectId: pendingObj?.objectId ?? this.state.activeObject.id,
      theme: this.state.theme,
      layoutMode: this.state.layoutMode,
      swapPanes: this.state.swapPanes,
      railCollapsed: this.state.railCollapsed,
      uiMode: this.state.uiMode,
      ...(this.hasExplicitExperienceMode ? { experienceMode: this.state.experienceMode } : {}),
      soundMuted: !uisfx.isEnabled(),
      colorblindSafe: this.state.colorblindSafe,
      ...(view ? { view: writeViewParams(view, SCALE_PHYSICS[scale].defaultVelWindow) } : {}),
    };

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(payload));
        localStorage.setItem(UI_MODE_STORAGE_KEY, this.state.uiMode);
        if (this.hasExplicitExperienceMode) {
          localStorage.setItem(EXPERIENCE_MODE_STORAGE_KEY, this.state.experienceMode);
        }
        localStorage.setItem(LEGACY_THEME_KEY, this.state.theme);
      }
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[StudioStore] Failed to persist workspace state to localStorage:', err);
      }
    }

    if (
      syncHash &&
      !pendingObj &&
      !this.suppressHashSync &&
      typeof window !== 'undefined'
    ) {
      try {
        if (typeof window.history?.replaceState === 'function') {
          const nextHash = this.getShareableHash();
          const sp = new URLSearchParams(window.location.search);
          const hadModeParam = sp.has('mode');
          if (this.state.uiMode === 'explorer' || hadModeParam) {
            sp.set('mode', this.state.uiMode);
          }
          const nextSearch = sp.toString() ? `?${sp.toString()}` : '';
          if (window.location.hash !== nextHash || window.location.search !== nextSearch) {
            window.history.replaceState(
              window.history.state,
              '',
              `${window.location.pathname}${nextSearch}${nextHash}`,
            );
          }
        }
      } catch {
        // ignore restricted history environments
      }
    }
  }

  applyHashNavigation(
    hashStr: string = typeof window !== 'undefined' ? window.location.hash : '',
  ): boolean {
    const parsed = parseWorkspaceHash(hashStr);
    if (Object.keys(parsed).length === 0) return false;

    const prevSuppress = this.suppressHashSync;
    this.suppressHashSync = true;
    try {
      if (parsed.soundMuted !== undefined && uisfx.isEnabled() === parsed.soundMuted) {
        uisfx.setEnabled(!parsed.soundMuted);
      }

      const patch: Partial<StudioState> = {};
      if (parsed.theme && parsed.theme !== this.state.theme) {
        patch.theme = parsed.theme;
      }
      if (parsed.layoutMode && parsed.layoutMode !== this.state.layoutMode) {
        patch.layoutMode = parsed.layoutMode;
      }
      if (parsed.swapPanes !== undefined && parsed.swapPanes !== this.state.swapPanes) {
        patch.swapPanes = parsed.swapPanes;
      }
      if (parsed.uiMode && parsed.uiMode !== this.state.uiMode) {
        patch.uiMode = parsed.uiMode;
      }
      if (Object.keys(patch).length > 0) {
        this.patch(patch);
      }

      let targetObj: CosmicObject | null = null;
      let deferredHashObject = false;
      if (parsed.objectId) {
        targetObj = findCatalogObject(
          parsed.objectId,
          parsed.scale,
          this.state.nativeSnapshots,
        );
        if (!targetObj && !isFullCatalogLoaded()) {
          this.pendingCatalogObject = {
            objectId: parsed.objectId,
            scale: parsed.scale ?? null,
            view: parsed.view ?? null,
          };
          deferredHashObject = true;
        }
      }
      const linkedView = targetObj ? parsed.view ?? null : null;
      const missingId = targetObj || deferredHashObject ? undefined : parsed.objectId;
      if (!targetObj && !deferredHashObject && parsed.scale && parsed.scale !== this.state.activeScale) {
        targetObj = getDefaultObjectForScale(parsed.scale);
      }
      if (!deferredHashObject && (parsed.objectId || parsed.scale)) {
        // Cancel any stale deferred object lookup so it cannot hijack after this navigation settles.
        this.pendingCatalogObject = null;
        this.pendingCatalogToken += 1;
      }
      if (targetObj) {
        this.openLinked(targetObj, linkedView);
      } else if (deferredHashObject) {
        this.schedulePendingCatalogReconcile();
      }
      if (missingId) noteMissingObject(missingId, this.state.activeObject);
    } finally {
      this.suppressHashSync = prevSuppress;
    }

    this.persistWorkspace(true);
    return true;
  }

  /** Put a stored sightline and instrument on the object that is open now. */
  applyLinkedView(view: LinkedView): void {
    this.openLinked(this.state.activeObject, view);
  }

  /** Open what an address names; without view fields (an old link) the instrument stays as it is. */
  private openLinked(obj: CosmicObject, view: LinkedView | null): void {
    if (view?.customRay) this.rayBaseId = view.movedFrom ?? null;
    if (obj.id !== this.state.activeObject.id) this.selectObject(obj, view);
    else if (view?.customRay && view.ray) this.updateRay({ ...view.ray, custom: true });
    else if (view?.sightlineId) this.selectSightline(view.sightlineId, view.ray);
    if (view?.instrument) this.applyInstrument(view.instrument);
  }

  patch(partial: Partial<StudioState>): void {
    if (!partial || typeof partial !== 'object') return;
    const changed = new Set<keyof StudioState>();
    const safePatch: Partial<StudioState> = {};
    for (const key of Object.keys(partial) as (keyof StudioState)[]) {
      if (FORBIDDEN_STATE_KEYS.has(key)) continue;
      if (this.state[key] !== partial[key]) {
        changed.add(key);
        (safePatch as Record<string, unknown>)[key] = partial[key];
      }
    }
    if (changed.size === 0) return;

    this.state = { ...this.state, ...safePatch };

    const rootEl = typeof document !== 'undefined' ? document.documentElement : null;
    if (rootEl && changed.has('theme')) {
      const canRaf = typeof requestAnimationFrame === 'function';
      if (canRaf) {
        rootEl.classList.add('theme-switching');
      }
      rootEl.setAttribute('data-theme', this.state.theme);
      if (canRaf) {
        void rootEl.offsetWidth;
        requestAnimationFrame(() => rootEl.classList.remove('theme-switching'));
      }
    }

    if (rootEl && changed.has('colorblindSafe')) {
      rootEl.setAttribute('data-cvd', String(this.state.colorblindSafe));
    }

    if (rootEl && changed.has('uiMode')) {
      rootEl.dataset.uiMode = this.state.uiMode;
    }

    if (changed.has('experienceMode')) {
      this.hasExplicitExperienceMode = true;
      if (rootEl) {
        rootEl.dataset.experienceMode = this.state.experienceMode;
      }
      // An explicit Guided/Advanced choice resets per-surface overrides so every surface follows it.
      writeShowExplanationsPreference(null);
    }

    if (
      changed.has('activeScale') ||
      changed.has('activeObject') ||
      changed.has('theme') ||
      changed.has('layoutMode') ||
      changed.has('swapPanes') ||
      changed.has('railCollapsed') ||
      changed.has('uiMode') ||
      changed.has('experienceMode') ||
      changed.has('colorblindSafe')
    ) {
      this.persistWorkspace(true);
    } else if (changed.has('ray') || changed.has('spectraControls')) {
      this.scheduleViewPersist();
    }

    const snapshot = Array.from(this.listeners);
    for (const listener of snapshot) {
      if (!this.listeners.has(listener)) continue;
      try {
        listener(this.state, new Set(changed));
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[StudioStore] Subscriber error during emit:', err);
        }
      }
    }
  }

  normalizeLayoutForWorkspace(
    ws: 'cgm' | 'fits' | 'spectra' | 'studio',
    opts?: { syncHash?: boolean },
  ): void {
    if (ws !== 'cgm' || this.state.layoutMode !== 'spectra') return;
    if (opts?.syncHash === false) {
      const prevSuppress = this.suppressHashSync;
      this.suppressHashSync = true;
      try {
        this.patch({ layoutMode: '3d' });
      } finally {
        this.suppressHashSync = prevSuppress;
      }
      return;
    }
    this.patch({ layoutMode: '3d' });
  }

  toggleSwapPanes(): boolean {
    const next = !this.state.swapPanes;
    this.patch({ swapPanes: next });
    return next;
  }

  toggleRail(): boolean {
    const next = !this.state.railCollapsed;
    this.patch({ railCollapsed: next });
    return next;
  }

  toggle3DPane(): LayoutMode {
    const next: LayoutMode = this.state.layoutMode === 'spectra' ? 'split' : 'spectra';
    this.patch({ layoutMode: next });
    return next;
  }

  toggleSpectraPane(): LayoutMode {
    const next: LayoutMode = this.state.layoutMode === '3d' ? 'split' : '3d';
    this.patch({ layoutMode: next });
    return next;
  }

  toggleSplitView(fallbackMode: '3d' | 'spectra' = '3d'): LayoutMode {
    const next: LayoutMode = this.state.layoutMode === 'split' ? fallbackMode : 'split';
    this.patch({ layoutMode: next });
    return next;
  }

  setUiMode(mode: UiMode): void {
    if (this.state.uiMode === mode) return;
    this.patch({ uiMode: mode });
  }

  toggleUiMode(): UiMode {
    const next: UiMode = this.state.uiMode === 'explorer' ? 'research' : 'explorer';
    this.patch({ uiMode: next });
    return next;
  }

  setExperienceMode(mode: ExperienceMode): void {
    if (!isValidExperienceMode(mode)) return;
    if (this.state.experienceMode === mode) {
      if (!this.hasExplicitExperienceMode) {
        this.hasExplicitExperienceMode = true;
        this.persistWorkspace(false);
      }
      return;
    }
    this.patch({ experienceMode: mode });
  }

  toggleExperienceMode(): ExperienceMode {
    const next: ExperienceMode = this.state.experienceMode === 'guided' ? 'advanced' : 'guided';
    this.patch({ experienceMode: next });
    return next;
  }

  private snapshotOpener: ((obj: CosmicObject) => Promise<CosmicObject>) | null = null;
  private objectTurn = 0;
  private reopening = 0;
  /** The first of `nativeSnapshots`, once the server is known to hold it no more. */
  private lostFile: CosmicObject | null = null;
  private reopenQueue: Promise<void> = Promise.resolve();

  /** How to load a local file again; it rejects with the reason. */
  setSnapshotOpener(open: ((obj: CosmicObject) => Promise<CosmicObject>) | null): void {
    this.snapshotOpener = open;
  }

  /** Resolves once every local file asked for so far has been loaded or has failed. */
  objectReady(): Promise<void> {
    return this.reopenQueue;
  }

  /** The local file the server holds now, whatever is on screen. */
  heldFile(): CosmicObject | null {
    const held = this.state.nativeSnapshots[0];
    return held && held !== this.lostFile ? held : null;
  }

  /**
   * The server restarted, or another window opened its own file there (`replacedBy`). A file on screen is loaded
   * again after a restart; it gives way to the other window's, or the two would take turns for ever.
   */
  localFileLost(replacedBy?: string): void {
    const held = this.state.nativeSnapshots[0];
    if (!held || held.id === replacedBy) return;
    this.lostFile = held;
    const shown = this.state.activeObject;
    if (!isLocalObject(shown)) return;
    if (replacedBy) this.closeLocalFile(`Another window opened a different local file, so ${shown.name} was closed here`);
    else this.selectObject(shown, this.getLinkedView());
  }

  private closeLocalFile(why: string): void {
    this.showObject(getDefaultObjectForScale(this.state.activeObject.scale));
    queueOpenNote(`${why}. Showing ${this.state.activeObject.name}`);
  }

  /**
   * Show an object. The server holds one local file at a time, the first of `nativeSnapshots`; any other one is
   * loaded again first, so a name never stands over another file's gas.
   */
  selectObject(obj: CosmicObject, view?: LinkedView | null): void {
    const turn = ++this.objectTurn;
    const loaded = this.reopening === 0 && this.heldFile()?.id === obj.id;
    if (!this.snapshotOpener || !obj.hdf5Path || loaded) {
      this.showObject(obj, view);
      return;
    }
    const open = this.snapshotOpener;
    this.reopening += 1;
    this.reopenQueue = this.reopenQueue.then(async () => {
      try {
        if (turn !== this.objectTurn) return;
        // Clicked twice while it loaded: the first click has already brought it in.
        const opened = this.heldFile()?.id === obj.id ? obj : await open(obj);
        this.lostFile = null;
        const rest = this.state.nativeSnapshots.filter((o) => o.id !== opened.id);
        this.patch({ nativeSnapshots: [opened, ...rest] });
        // Something else was picked meanwhile: a hosted object stays, a local one has just lost its data.
        if (turn === this.objectTurn || isLocalObject(this.state.activeObject)) this.showObject(opened, view);
      } catch (err) {
        const why = `Could not open ${obj.name}. ${err instanceof Error ? err.message : String(err)}`;
        const shown = this.state.activeObject;
        if (isLocalObject(shown) && this.heldFile()?.id !== shown.id) this.closeLocalFile(why);
        else queueOpenNote(why);
      } finally {
        this.reopening -= 1;
      }
    });
  }

  private showObject(obj: CosmicObject, view?: LinkedView | null): void {
    this.pendingCatalogObject = null;
    this.pendingCatalogToken++;
    const scaleChanged = obj.scale !== this.state.activeScale;
    const keepSaved = isFavoritesFilter(this.state.suiteFilter);
    const isLocal = isLocalObject(obj);
    this.selectedSightlineId = isLocal ? null : view?.sightlineId ?? null;
    if (obj.id !== this.state.activeObject.id) this.rayBaseId = isLocal ? null : view?.movedFrom ?? null;
    this.customRayActive = isLocal || Boolean(view?.customRay);
    this.matchNearestSightline = false;
    const scaleCfg = SCALE_PHYSICS[obj.scale];
    // A new object starts on its own default ray, whatever was open before; a re-framed one keeps the ray.
    const nextRay = view?.ray
      ? clampRay(view.ray)
      : obj.id !== this.state.activeObject.id
        ? defaultRay(obj.scale)
        : { ...this.state.ray };
    const nextSpectraControls = scaleChanged
      ? { ...this.state.spectraControls, velWindow: scaleCfg.defaultVelWindow }
      : {
          ...this.state.spectraControls,
          velWindow: Math.max(
            scaleCfg.minVelWindow,
            Math.min(scaleCfg.maxVelWindow, this.state.spectraControls.velWindow),
          ),
        };
    const fallbackHalfExtent = getDefaultObjectForScale(obj.scale).boxSize / 2;
    const zoomHalfExtent =
      Number.isFinite(obj.boxSize) && obj.boxSize > 0 ? obj.boxSize / 2 : fallbackHalfExtent;
    this.patch({
      engineMode: isLocal ? 'rust-local' : 'hf-cloud',
      activeScale: obj.scale,
      activeObject: obj,
      // Saved is a cross-scale view: picking a saved object of another scale stays in it.
      suiteFilter: scaleChanged && !keepSaved ? 'ALL' : this.state.suiteFilter,
      searchQuery: scaleChanged && !keepSaved ? '' : this.state.searchQuery,
      sortBy: scaleChanged && !keepSaved ? 'default' : this.state.sortBy,
      ray: nextRay,
      spectraControls: nextSpectraControls,
      zoomCenter: [0, 0, 0],
      zoomHalfExtent,
      lodLevel: 3,
      telemetry: {
        ...this.state.telemetry,
        activeCells: obj.cells,
        snapshotLabel: obj.name,
      },
    });
  }

  updateLayers(partial: Partial<LayerState>): void {
    this.patch({
      layers: { ...this.state.layers, ...partial },
    });
  }

  updateTransfer(partial: Partial<TransferState>): void {
    const cur = this.state.transfer;
    const merged = { ...cur, ...partial };
    const clampFinite = (val: unknown, fallback: number, min: number, max: number): number => {
      const n = typeof val === 'number' ? val : Number.NaN;
      const safe = Number.isFinite(n) ? n : fallback;
      return Math.max(min, Math.min(max, safe));
    };
    this.patch({
      transfer: {
        ...merged,
        densityGain: clampFinite(merged.densityGain, Number.isFinite(cur.densityGain) ? cur.densityGain : 1.0, 0.2, 4.0),
        floor: clampFinite(merged.floor, Number.isFinite(cur.floor) ? cur.floor : 0.05, 0.0, 0.6),
        gamma: clampFinite(merged.gamma, Number.isFinite(cur.gamma) ? cur.gamma : 1.0, 0.4, 2.5),
        shade: clampFinite(merged.shade, Number.isFinite(cur.shade) ? cur.shade : 0.35, 0.0, 1.0),
        gmax: clampFinite(merged.gmax, Number.isFinite(cur.gmax) ? cur.gmax : 0.6, 0.1, 2.0),
        slicePos: clampFinite(merged.slicePos, Number.isFinite(cur.slicePos) ? cur.slicePos : 0.0, -0.5, 0.5),
      },
    });
  }

  applyTransferPreset(preset: TransferPresetId): void {
    if (!Object.prototype.hasOwnProperty.call(TRANSFER_PRESETS, preset)) return;
    const cfg = TRANSFER_PRESETS[preset];
    if (!cfg) return;
    const nextTransfer: TransferState = {
      ...this.state.transfer,
      preset,
      densityGain: cfg.densityGain,
      floor: cfg.floor,
      gamma: cfg.gamma,
      shade: cfg.shade,
      gmax: cfg.gmax,
    };
    if (cfg.forceField && this.state.activeField !== cfg.forceField && this.state.renderMode !== 'emission') {
      this.patch({
        activeField: cfg.forceField,
        renderMode: 'volume',
        transfer: nextTransfer,
      });
    } else {
      this.patch({ transfer: nextTransfer });
    }
  }

  openHelp(tab: HelpTabId = 'quickstart'): void {
    this.patch({
      helpModalOpen: true,
      helpTab: tab,
      paletteOpen: false,
      hdf5ModalOpen: false,
    });
  }

  closeAllModals(): void {
    this.patch({
      paletteOpen: false,
      hdf5ModalOpen: false,
      helpModalOpen: false,
    });
  }

  getSelectedSightlineId(): string | null {
    return this.selectedSightlineId;
  }

  isCustomRayActive(): boolean {
    return this.customRayActive;
  }

  /** Catalogue sightline a ray from the sliders is moved from. */
  getRayBaseId(): string | null {
    return this.rayBaseId;
  }

  setRayBaseId(sid: string | null): void {
    this.rayBaseId = sid;
  }

  shouldMatchNearestSightline(): boolean {
    return this.matchNearestSightline;
  }

  setCustomRayMode(active: boolean): void {
    const isLocal = isLocalObject(this.state.activeObject);
    const nextCustom = isLocal ? true : active;
    if (this.customRayActive === nextCustom && (!nextCustom || this.selectedSightlineId === null)) {
      return;
    }
    this.customRayActive = nextCustom;
    if (nextCustom) {
      this.selectedSightlineId = null;
      this.matchNearestSightline = false;
    }
    this.patch({
      ray: { ...this.state.ray },
    });
  }

  selectSightline(
    sid: string | null,
    ray?: Partial<StudioState['ray']>,
    opts?: { matchNearest?: boolean },
  ): void {
    const cleanSid = typeof sid === 'string' && sid.trim().length > 0 ? sid.trim() : null;
    if (cleanSid === 'custom-ray') {
      this.updateRay({ ...(ray ?? {}), custom: true });
      return;
    }
    const isLocal = isLocalObject(this.state.activeObject);
    this.selectedSightlineId = cleanSid;
    this.customRayActive = isLocal && cleanSid === null;
    this.matchNearestSightline = !isLocal && cleanSid === null && Boolean(opts?.matchNearest);

    const merged = { ...this.state.ray, ...(ray ?? {}) };
    this.patch({
      ray: clampRay(merged),
    });
  }

  updateRay(
    partial: Partial<StudioState['ray']> & {
      sid?: string | null;
      rayId?: string | null;
      custom?: boolean;
    },
  ): void {
    const isLocal = isLocalObject(this.state.activeObject);
    const rawSid =
      typeof partial.sid === 'string'
        ? partial.sid.trim()
        : typeof partial.rayId === 'string'
          ? partial.rayId.trim()
          : undefined;

    if (isLocal || partial.custom === true || rawSid === 'custom-ray') {
      this.selectedSightlineId = null;
      this.customRayActive = true;
      this.matchNearestSightline = false;
    } else if (rawSid && !rawSid.startsWith('ray-')) {
      this.selectedSightlineId = rawSid;
      this.customRayActive = false;
      this.matchNearestSightline = false;
    } else if (partial.custom === false || partial.sid === null || (rawSid && rawSid.startsWith('ray-'))) {
      this.selectedSightlineId = null;
      this.customRayActive = false;
      this.matchNearestSightline = true;
    }

    const merged = { ...this.state.ray, ...partial };
    this.patch({
      ray: clampRay(merged),
    });
  }

  updateSpectraControls(partial: Partial<StudioState['spectraControls']>): void {
    const cur = this.state.spectraControls;
    const merged = { ...cur, ...partial };
    const scaleCfg = SCALE_PHYSICS[this.state.activeScale];
    const clampFinite = (val: unknown, fallback: number, min: number, max: number): number => {
      const n = typeof val === 'number' ? val : Number.NaN;
      const safe = Number.isFinite(n) ? n : fallback;
      return Math.max(min, Math.min(max, safe));
    };
    const rUV = clampFinite(merged.rUV, Number.isFinite(cur.rUV) ? cur.rUV : 18000, 300, 150000);
    const rEUV = clampFinite(merged.rEUV, Number.isFinite(cur.rEUV) ? cur.rEUV : 5000, 300, 150000);
    const rXray = clampFinite(merged.rXray, Number.isFinite(cur.rXray) ? cur.rXray : 4000, 300, 150000);
    const snr = Math.round(clampFinite(merged.snr, Number.isFinite(cur.snr) ? cur.snr : 25, 2, 100));
    const velWindow = clampFinite(
      merged.velWindow,
      Number.isFinite(cur.velWindow) ? cur.velWindow : scaleCfg.defaultVelWindow,
      scaleCfg.minVelWindow,
      scaleCfg.maxVelWindow,
    );
    const bTurbKms = clampFinite(merged.bTurbKms, cur.bTurbKms ?? DEFAULT_B_TURB_KMS, 0, 500);
    // The line selection has its own storage key, so it survives reloads, objects and scales.
    const pickedLines = sanitizeLineIds(merged.selectedLineIds);
    const linesChanged = !sameLineIds(pickedLines, cur.selectedLineIds);
    if (linesChanged) saveLineSelection(pickedLines);
    this.patch({
      spectraControls: {
        ...merged,
        rUV,
        rEUV,
        rXray,
        snr,
        velWindow,
        bTurbKms,
        selectedLineIds: linesChanged ? pickedLines : (cur.selectedLineIds ?? null),
      },
    });
  }

  updateTelemetry(partial: Partial<StudioState['telemetry']>): void {
    this.patch({
      telemetry: { ...this.state.telemetry, ...partial },
    });
  }
}

export const store = new StudioStore();
