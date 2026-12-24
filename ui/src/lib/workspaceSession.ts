/**
 * Portable HaloSight Workspace Session Bundle (`.halosight.json`, schema v1).
 *
 * Pure, DOM-free deterministic serialization, strict schema validation
 * (rejecting malformed, unknown-version, prototype-polluting, or oversized JSON
 * cleanly), and state capture/restore helpers.
 */

import type {
  ColormapId,
  CosmicObject,
  FieldId,
  LayoutMode,
  RayGeometry,
  ScaleId,
  ThemeMode,
} from '../types';
import type {
  AccentThemeId,
  BackendExecutionMode,
  BrandLogoId,
  IconStyleId,
  ThemePreference,
} from '../state/settingsStore';
import { isTransferFunction2DPresetId, type TransferFunction2DPresetId } from './transferFunction2d';
import type { WorkspaceId } from '../state/workspaceRouter';
import { readViewParams, type LinkedView } from '../state/viewLink';

export const WORKSPACE_SESSION_SCHEMA = 'halosight.workspace-session' as const;
export const WORKSPACE_SESSION_VERSION = 1 as const;
export const WORKSPACE_SESSION_FILE_EXT = '.halosight.json' as const;
export const MAX_WORKSPACE_SESSION_BYTES = 128 * 1024;
export const MAX_BACKEND_MODE_OVERRIDES = 128;
const MAX_TFS_ENTRIES = 64;
const MAX_WORKSPACE_SESSION_DEPTH = 32;

export type WorkspaceSessionErrorCode =
  | 'OVERSIZED_PAYLOAD'
  | 'INVALID_JSON'
  | 'INVALID_ROOT'
  | 'FORBIDDEN_KEY'
  | 'UNSUPPORTED_SCHEMA'
  | 'UNSUPPORTED_VERSION'
  | 'INVALID_FIELD';

export interface WorkspaceSessionObjectSpec {
  id: string;
  scale: ScaleId;
  name?: string;
  suite?: string;
  redshift?: number;
}

export interface WorkspaceSessionSightlineSpec {
  enabled: boolean;
  impactB: number;
  azimuthDeg: number;
  inclinationDeg: number;
}

export interface WorkspaceSessionCameraSpec {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  fov: number;
  projection: 'persp' | 'ortho';
  orthoZoom?: number;
  orthoTop?: number;
  autoOrbit?: boolean;
}

export interface WorkspaceSessionBundleV1 {
  schema: typeof WORKSPACE_SESSION_SCHEMA;
  schemaVersion: typeof WORKSPACE_SESSION_VERSION;
  appVersion: string;
  capturedUtc: string;
  object: WorkspaceSessionObjectSpec;
  workspaceTab: WorkspaceId;
  layoutMode: LayoutMode;
  swapPanes?: boolean;
  theme: ThemeMode;
  themePreference?: ThemePreference;
  accentTheme?: AccentThemeId;
  iconStyle: IconStyleId;
  brandLogo: BrandLogoId;
  sightline: WorkspaceSessionSightlineSpec;
  /** Catalogue sightline or cast ray, R, S/N and observed redshift, written as in a link (`state/viewLink.ts`). */
  view?: string;
  colormap: ColormapId;
  activeField?: FieldId;
  transferFunction2dPreset?: TransferFunction2DPresetId | null;
  tfs?: Record<string, string>;
  camera?: WorkspaceSessionCameraSpec;
  backendModeByToolkit: Record<string, BackendExecutionMode>;
}

export type WorkspaceSessionParseResult =
  | {
      ok: true;
      session: WorkspaceSessionBundleV1;
      digest: string;
    }
  | {
      ok: false;
      code: WorkspaceSessionErrorCode;
      error: string;
    };

export interface WorkspaceSessionCaptureInput {
  appVersion: string;
  capturedUtc?: string;
  activeObject: Pick<CosmicObject, 'id' | 'scale' | 'name' | 'suite' | 'redshift'>;
  workspaceTab: WorkspaceId;
  layoutMode: LayoutMode;
  swapPanes?: boolean;
  theme: ThemeMode;
  themePreference?: ThemePreference;
  accentTheme?: AccentThemeId;
  iconStyle: IconStyleId;
  brandLogo: BrandLogoId;
  sightlineEnabled: boolean;
  ray: RayGeometry;
  view?: string;
  colormap: ColormapId;
  activeField?: FieldId;
  transferFunction2dPreset?: TransferFunction2DPresetId | null;
  tfs?: Record<string, string>;
  camera?: WorkspaceSessionCameraSpec;
  backendModeByToolkit: Record<string, BackendExecutionMode>;
}

export interface WorkspaceSessionApplyAdapters {
  resolveObject: (objectId: string) => CosmicObject | null;
  selectObject: (obj: CosmicObject) => void;
  setScale: (scale: ScaleId) => void;
  setWorkspaceTab: (tab: WorkspaceId) => void;
  setLayoutMode: (layoutMode: LayoutMode, swapPanes?: boolean) => void;
  setTheme: (
    theme: ThemeMode,
    themePreference?: ThemePreference,
    accentTheme?: AccentThemeId,
  ) => void;
  setIconAndLogoStyle: (iconStyle: IconStyleId, brandLogo: BrandLogoId) => void;
  setSightline: (sightline: WorkspaceSessionSightlineSpec) => void;
  setView?: (view: LinkedView) => void;
  setColormap: (colormap: ColormapId, activeField?: FieldId) => void;
  setTransferFunction2dPreset?: (presetId: TransferFunction2DPresetId | null) => void;
  setTfs?: (tfs: Record<string, string>) => void;
  setCamera?: (camera: WorkspaceSessionCameraSpec) => void;
  setBackendModeOverrides: (overrides: Record<string, BackendExecutionMode>) => void;
}

export interface WorkspaceSessionRestoreSummary {
  appliedObjectId: string | null;
  objectMatched: boolean;
  workspaceTab: WorkspaceId;
  layoutMode: LayoutMode;
  theme: ThemeMode;
  iconStyle: IconStyleId;
  brandLogo: BrandLogoId;
  colormap: ColormapId;
  backendOverrideCount: number;
  warnings: string[];
}

const VALID_SCALES: ReadonlySet<string> = new Set<ScaleId>(['ISM', 'CGM', 'ICM', 'IGM']);
const VALID_WORKSPACE_TABS: ReadonlySet<string> = new Set<WorkspaceId>([
  'cgm',
  'fits',
  'spectra',
  'studio',
]);
const VALID_LAYOUT_MODES: ReadonlySet<string> = new Set<LayoutMode>(['split', '3d', 'spectra']);
const VALID_THEMES: ReadonlySet<string> = new Set<ThemeMode>(['dark', 'light']);
const VALID_THEME_PREFERENCES: ReadonlySet<string> = new Set<ThemePreference>([
  'dark',
  'light',
  'system',
]);
const VALID_ACCENT_THEMES: ReadonlySet<string> = new Set<AccentThemeId>([
  'sapphire',
  'crimson',
  'solar',
  'emerald',
  'amethyst',
  'graphite',
]);
const VALID_ICON_STYLES: ReadonlySet<string> = new Set<IconStyleId>([
  'monochrome-integrated',
  'liquid-crystal',
  'obsidian-titanium',
  'tactile-3d',
  'enamel-jewel',
  'spatial-frosted',
  'satin-vibrant',
]);
const VALID_BRAND_LOGOS: ReadonlySet<string> = new Set<BrandLogoId>([
  'solar_sapphire',
  'liquid_crystal',
  'obsidian_gloss',
  'chromatic_glass',
]);
const VALID_COLORMAPS: ReadonlySet<string> = new Set<ColormapId>([
  'inferno',
  'viridis',
  'plasma',
  'magma',
  'cividis',
  'tng_dusk',
  'ice',
  'coolwarm',
  'grayscale',
]);
const VALID_FIELDS: ReadonlySet<string> = new Set<FieldId>([
  'nH',
  'T',
  'Z',
  'Pth',
  'K',
  'EM',
  'tcool',
  'Mach',
  'HI',
  'MgII',
  'CIV',
  'OVI',
  'NeVIII',
  'OVII',
  'OVIII',
]);
const VALID_BACKEND_MODES: ReadonlySet<string> = new Set<BackendExecutionMode>([
  'auto',
  'upstream',
  'preview',
]);

const BACKEND_TOOLKIT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function scanObjectSafety(
  value: unknown,
  maxDepth = MAX_WORKSPACE_SESSION_DEPTH,
): 'forbidden' | 'depth' | null {
  const seen = new WeakSet<object>();
  const visit = (node: unknown, depth: number): 'forbidden' | 'depth' | null => {
    if (!node || typeof node !== 'object') return null;
    if (seen.has(node)) return null;
    if (depth > maxDepth) return 'depth';
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        const res = visit(item, depth + 1);
        if (res !== null) return res;
      }
      return null;
    }
    const record = node as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(record)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) return 'forbidden';
      const desc = Object.getOwnPropertyDescriptor(record, key);
      if (desc && 'value' in desc) {
        const res = visit(desc.value, depth + 1);
        if (res !== null) return res;
      }
    }
    return null;
  };
  return visit(value, 0);
}

function measureUtf8Bytes(input: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input).byteLength;
  }
  return input.length * 2;
}

function roundFixed(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function sortBackendModes(
  overrides: Record<string, BackendExecutionMode>,
): Record<string, BackendExecutionMode> {
  const sorted: Record<string, BackendExecutionMode> = {};
  const keys = Object.keys(overrides).sort((a, b) => a.localeCompare(b));
  for (const key of keys) {
    if (FORBIDDEN_OBJECT_KEYS.has(key) || !BACKEND_TOOLKIT_ID_RE.test(key)) continue;
    const mode = overrides[key];
    if (mode === 'upstream' || mode === 'preview' || mode === 'auto') {
      sorted[key] = mode;
    }
  }
  return sorted;
}

function fail(code: WorkspaceSessionErrorCode, error: string): WorkspaceSessionParseResult {
  return { ok: false, code, error };
}

/**
 * Compute a deterministic 64-bit FNV-1a hex digest over the canonical session
 * state (excluding `capturedUtc` so identical workspace state yields the same
 * digest regardless of capture timestamp).
 */
export function computeWorkspaceSessionDigest(session: WorkspaceSessionBundleV1): string {
  const canonical = canonicalizeWorkspaceSession(session);
  const { capturedUtc: _ignored, ...stateOnly } = canonical;
  const payload = JSON.stringify(stateOnly);

  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < payload.length; i++) {
    hash ^= BigInt(payload.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Return a freshly constructed `WorkspaceSessionBundleV1` with deterministic
 * property ordering, normalized finite numeric precision, and sorted backend
 * override keys.
 */
export function canonicalizeWorkspaceSession(
  bundle: WorkspaceSessionBundleV1,
): WorkspaceSessionBundleV1 {
  const objectSpec: WorkspaceSessionObjectSpec = {
    id: bundle.object.id.trim(),
    scale: bundle.object.scale,
  };
  if (bundle.object.name !== undefined && bundle.object.name.trim().length > 0) {
    objectSpec.name = bundle.object.name.trim();
  }
  if (bundle.object.suite !== undefined && bundle.object.suite.trim().length > 0) {
    objectSpec.suite = bundle.object.suite.trim();
  }
  if (bundle.object.redshift !== undefined && Number.isFinite(bundle.object.redshift)) {
    objectSpec.redshift = roundFixed(bundle.object.redshift, 4);
  }

  const out: WorkspaceSessionBundleV1 = {
    schema: WORKSPACE_SESSION_SCHEMA,
    schemaVersion: WORKSPACE_SESSION_VERSION,
    appVersion: bundle.appVersion.trim() || '0.6.0',
    capturedUtc: bundle.capturedUtc.trim() || new Date(0).toISOString(),
    object: objectSpec,
    workspaceTab: bundle.workspaceTab,
    layoutMode: bundle.layoutMode,
    ...(typeof bundle.swapPanes === 'boolean' ? { swapPanes: bundle.swapPanes } : {}),
    theme: bundle.theme,
    ...(bundle.themePreference !== undefined ? { themePreference: bundle.themePreference } : {}),
    ...(bundle.accentTheme !== undefined ? { accentTheme: bundle.accentTheme } : {}),
    iconStyle: bundle.iconStyle,
    brandLogo: bundle.brandLogo,
    sightline: {
      enabled: Boolean(bundle.sightline.enabled),
      impactB: roundFixed(Math.max(0, Math.min(0.95, bundle.sightline.impactB)), 4),
      azimuthDeg: roundFixed(Math.max(0, Math.min(360, bundle.sightline.azimuthDeg)), 2),
      inclinationDeg: roundFixed(Math.max(0, Math.min(180, bundle.sightline.inclinationDeg)), 2),
    },
    ...(bundle.view ? { view: bundle.view } : {}),
    colormap: bundle.colormap,
    ...(bundle.activeField !== undefined ? { activeField: bundle.activeField } : {}),
    ...(bundle.transferFunction2dPreset !== undefined
      ? { transferFunction2dPreset: bundle.transferFunction2dPreset }
      : {}),
    ...(bundle.tfs && Object.keys(bundle.tfs).length > 0
      ? {
          tfs: Object.fromEntries(
            Object.entries(bundle.tfs)
              .filter(
                ([k, v]) =>
                  typeof k === 'string' &&
                  k.length > 0 &&
                  !FORBIDDEN_OBJECT_KEYS.has(k) &&
                  typeof v === 'string' &&
                  v.length > 0,
              )
              .sort(([a], [b]) => a.localeCompare(b)),
          ),
        }
      : {}),
    ...(bundle.camera
      ? {
          camera: {
            position: [
              roundFixed(bundle.camera.position[0], 4),
              roundFixed(bundle.camera.position[1], 4),
              roundFixed(bundle.camera.position[2], 4),
            ],
            target: [
              roundFixed(bundle.camera.target[0], 4),
              roundFixed(bundle.camera.target[1], 4),
              roundFixed(bundle.camera.target[2], 4),
            ],
            up: [
              roundFixed(bundle.camera.up[0], 4),
              roundFixed(bundle.camera.up[1], 4),
              roundFixed(bundle.camera.up[2], 4),
            ],
            fov: roundFixed(Math.max(15, Math.min(90, bundle.camera.fov)), 2),
            projection: bundle.camera.projection === 'ortho' ? 'ortho' : 'persp',
            ...(typeof bundle.camera.orthoZoom === 'number' && Number.isFinite(bundle.camera.orthoZoom) && bundle.camera.orthoZoom > 0
              ? { orthoZoom: roundFixed(Math.max(0.05, Math.min(200, bundle.camera.orthoZoom)), 4) }
              : {}),
            ...(typeof bundle.camera.orthoTop === 'number' && Number.isFinite(bundle.camera.orthoTop) && bundle.camera.orthoTop > 0
              ? { orthoTop: roundFixed(bundle.camera.orthoTop, 4) }
              : {}),
            ...(typeof bundle.camera.autoOrbit === 'boolean' ? { autoOrbit: bundle.camera.autoOrbit } : {}),
          },
        }
      : {}),
    backendModeByToolkit: sortBackendModes(bundle.backendModeByToolkit),
  };
  return out;
}

/**
 * Capture a portable `.halosight.json` v1 workspace session bundle from explicit
 * workspace state inputs.
 */
export function captureWorkspaceSession(
  input: WorkspaceSessionCaptureInput,
): WorkspaceSessionBundleV1 {
  const cleanOverrides: Record<string, BackendExecutionMode> = {};
  if (isPlainRecord(input.backendModeByToolkit)) {
    for (const [rawKey, rawMode] of Object.entries(input.backendModeByToolkit)) {
      const key = rawKey.trim().toLowerCase();
      if (FORBIDDEN_OBJECT_KEYS.has(key) || !BACKEND_TOOLKIT_ID_RE.test(key)) continue;
      if (rawMode === 'upstream' || rawMode === 'preview') {
        cleanOverrides[key] = rawMode;
      }
    }
  }

  return canonicalizeWorkspaceSession({
    schema: WORKSPACE_SESSION_SCHEMA,
    schemaVersion: WORKSPACE_SESSION_VERSION,
    appVersion: input.appVersion,
    capturedUtc: input.capturedUtc ?? new Date().toISOString(),
    object: {
      id: input.activeObject.id,
      scale: input.activeObject.scale,
      name: input.activeObject.name,
      suite: input.activeObject.suite,
      redshift: input.activeObject.redshift,
    },
    workspaceTab: input.workspaceTab,
    layoutMode: input.layoutMode,
    swapPanes: input.swapPanes,
    theme: input.theme,
    themePreference: input.themePreference,
    accentTheme: input.accentTheme,
    iconStyle: input.iconStyle,
    brandLogo: input.brandLogo,
    sightline: {
      enabled: input.sightlineEnabled,
      impactB: input.ray.impactB,
      azimuthDeg: input.ray.azimuthDeg,
      inclinationDeg: input.ray.inclinationDeg,
    },
    ...(input.view ? { view: input.view } : {}),
    colormap: input.colormap,
    activeField: input.activeField,
    ...(input.transferFunction2dPreset !== undefined
      ? { transferFunction2dPreset: input.transferFunction2dPreset }
      : {}),
    ...(input.tfs && Object.keys(input.tfs).length > 0 ? { tfs: input.tfs } : {}),
    ...(input.camera ? { camera: input.camera } : {}),
    backendModeByToolkit: cleanOverrides,
  });
}

/**
 * Deterministically serialize a `WorkspaceSessionBundleV1` to pretty-printed
 * JSON with canonical key ordering and trailing newline.
 */
export function serializeWorkspaceSession(bundle: WorkspaceSessionBundleV1): string {
  return `${JSON.stringify(canonicalizeWorkspaceSession(bundle), null, 2)}\n`;
}

/**
 * Build a safe ASCII download filename ending in `.halosight.json`.
 */
export function buildWorkspaceSessionFilename(bundle: WorkspaceSessionBundleV1): string {
  const rawBase = bundle.object.name || bundle.object.id || 'workspace';
  const slug = rawBase
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return `${slug || 'halosight-session'}${WORKSPACE_SESSION_FILE_EXT}`;
}

/**
 * Strictly validate an unknown parsed object against the `.halosight.json` v1
 * schema. Rejects missing required fields, unknown versions, out-of-range
 * sightline geometry, invalid enum values, and prototype-pollution keys.
 */
export function validateWorkspaceSessionObject(raw: unknown): WorkspaceSessionParseResult {
  if (!isPlainRecord(raw)) {
    return fail('INVALID_ROOT', 'Workspace session must be a JSON object.');
  }
  const safetyIssue = scanObjectSafety(raw);
  if (safetyIssue === 'forbidden') {
    return fail('FORBIDDEN_KEY', 'Workspace session contains forbidden prototype keys.');
  }
  if (safetyIssue === 'depth') {
    return fail('INVALID_FIELD', 'Workspace session exceeds maximum nesting depth.');
  }

  if (raw.schema !== WORKSPACE_SESSION_SCHEMA) {
    return fail(
      'UNSUPPORTED_SCHEMA',
      `Unsupported session schema "${String(raw.schema ?? '')}". Expected "${WORKSPACE_SESSION_SCHEMA}".`,
    );
  }
  if (raw.schemaVersion !== WORKSPACE_SESSION_VERSION) {
    return fail(
      'UNSUPPORTED_VERSION',
      `Unsupported session schemaVersion "${String(raw.schemaVersion ?? '')}". Expected ${WORKSPACE_SESSION_VERSION}.`,
    );
  }

  if (
    typeof raw.appVersion !== 'string' ||
    raw.appVersion.trim().length === 0 ||
    raw.appVersion.length > 48 ||
    CONTROL_CHAR_RE.test(raw.appVersion)
  ) {
    return fail('INVALID_FIELD', 'Field "appVersion" must be a non-empty string.');
  }

  if (
    typeof raw.capturedUtc !== 'string' ||
    raw.capturedUtc.trim().length === 0 ||
    raw.capturedUtc.length > 64 ||
    CONTROL_CHAR_RE.test(raw.capturedUtc) ||
    Number.isNaN(Date.parse(raw.capturedUtc))
  ) {
    return fail('INVALID_FIELD', 'Field "capturedUtc" must be a valid ISO-8601 timestamp.');
  }

  // 1. Active object / halo
  if (!isPlainRecord(raw.object)) {
    return fail('INVALID_FIELD', 'Field "object" must be an object with "id" and "scale".');
  }
  const objId = raw.object.id;
  if (
    typeof objId !== 'string' ||
    objId.trim().length === 0 ||
    objId.trim().length > 160 ||
    CONTROL_CHAR_RE.test(objId)
  ) {
    return fail('INVALID_FIELD', 'Field "object.id" must be a non-empty string (max 160 chars).');
  }
  if (typeof raw.object.scale !== 'string' || !VALID_SCALES.has(raw.object.scale)) {
    return fail('INVALID_FIELD', 'Field "object.scale" must be one of ISM, CGM, ICM, or IGM.');
  }
  if (raw.object.name !== undefined) {
    if (
      typeof raw.object.name !== 'string' ||
      raw.object.name.length > 160 ||
      CONTROL_CHAR_RE.test(raw.object.name)
    ) {
      return fail('INVALID_FIELD', 'Field "object.name" must be a clean string (max 160 chars).');
    }
  }
  if (raw.object.suite !== undefined) {
    if (
      typeof raw.object.suite !== 'string' ||
      raw.object.suite.length > 120 ||
      CONTROL_CHAR_RE.test(raw.object.suite)
    ) {
      return fail('INVALID_FIELD', 'Field "object.suite" must be a clean string (max 120 chars).');
    }
  }
  if (raw.object.redshift !== undefined) {
    if (
      typeof raw.object.redshift !== 'number' ||
      !Number.isFinite(raw.object.redshift) ||
      raw.object.redshift < 0 ||
      raw.object.redshift > 50
    ) {
      return fail('INVALID_FIELD', 'Field "object.redshift" must be a finite number in [0, 50].');
    }
  }

  // 2. Workspace tab
  if (typeof raw.workspaceTab !== 'string' || !VALID_WORKSPACE_TABS.has(raw.workspaceTab)) {
    return fail(
      'INVALID_FIELD',
      'Field "workspaceTab" must be one of cgm, fits, spectra, or studio.',
    );
  }

  // 3. Layout mode
  if (typeof raw.layoutMode !== 'string' || !VALID_LAYOUT_MODES.has(raw.layoutMode)) {
    return fail('INVALID_FIELD', 'Field "layoutMode" must be one of split, 3d, or spectra.');
  }
  if (raw.swapPanes !== undefined && typeof raw.swapPanes !== 'boolean') {
    return fail('INVALID_FIELD', 'Field "swapPanes" must be a boolean when provided.');
  }

  // 4. Theme
  if (typeof raw.theme !== 'string' || !VALID_THEMES.has(raw.theme)) {
    return fail('INVALID_FIELD', 'Field "theme" must be "dark" or "light".');
  }
  if (
    raw.themePreference !== undefined &&
    (typeof raw.themePreference !== 'string' || !VALID_THEME_PREFERENCES.has(raw.themePreference))
  ) {
    return fail(
      'INVALID_FIELD',
      'Field "themePreference" must be "dark", "light", or "system" when provided.',
    );
  }
  if (
    raw.accentTheme !== undefined &&
    (typeof raw.accentTheme !== 'string' || !VALID_ACCENT_THEMES.has(raw.accentTheme))
  ) {
    return fail('INVALID_FIELD', 'Field "accentTheme" is not a recognized accent theme.');
  }

  // 5. Icon & logo style
  if (typeof raw.iconStyle !== 'string' || !VALID_ICON_STYLES.has(raw.iconStyle)) {
    return fail('INVALID_FIELD', 'Field "iconStyle" is not a recognized HaloSight icon style.');
  }
  if (typeof raw.brandLogo !== 'string' || !VALID_BRAND_LOGOS.has(raw.brandLogo)) {
    return fail('INVALID_FIELD', 'Field "brandLogo" is not a recognized HaloSight logo style.');
  }

  // 6. Active sightline
  if (!isPlainRecord(raw.sightline)) {
    return fail('INVALID_FIELD', 'Field "sightline" must be an object.');
  }
  if (typeof raw.sightline.enabled !== 'boolean') {
    return fail('INVALID_FIELD', 'Field "sightline.enabled" must be a boolean.');
  }
  if (
    typeof raw.sightline.impactB !== 'number' ||
    !Number.isFinite(raw.sightline.impactB) ||
    raw.sightline.impactB < 0 ||
    raw.sightline.impactB > 0.95
  ) {
    return fail(
      'INVALID_FIELD',
      'Field "sightline.impactB" must be a finite number in [0, 0.95].',
    );
  }
  if (
    typeof raw.sightline.azimuthDeg !== 'number' ||
    !Number.isFinite(raw.sightline.azimuthDeg) ||
    raw.sightline.azimuthDeg < 0 ||
    raw.sightline.azimuthDeg > 360
  ) {
    return fail(
      'INVALID_FIELD',
      'Field "sightline.azimuthDeg" must be a finite number in [0, 360].',
    );
  }
  if (
    typeof raw.sightline.inclinationDeg !== 'number' ||
    !Number.isFinite(raw.sightline.inclinationDeg) ||
    raw.sightline.inclinationDeg < 0 ||
    raw.sightline.inclinationDeg > 180
  ) {
    return fail(
      'INVALID_FIELD',
      'Field "sightline.inclinationDeg" must be a finite number in [0, 180].',
    );
  }

  if (
    raw.view !== undefined &&
    (typeof raw.view !== 'string' || raw.view.length > 1024 || !readViewParams(new URLSearchParams(raw.view)))
  ) {
    return fail('INVALID_FIELD', 'Field "view" must be link parameters for a sightline and instrument.');
  }

  // 7. Active colormap & optional activeField
  if (typeof raw.colormap !== 'string' || !VALID_COLORMAPS.has(raw.colormap)) {
    return fail('INVALID_FIELD', 'Field "colormap" is not a recognized HaloSight colormap.');
  }
  if (
    raw.activeField !== undefined &&
    (typeof raw.activeField !== 'string' || !VALID_FIELDS.has(raw.activeField))
  ) {
    return fail('INVALID_FIELD', 'Field "activeField" is not a recognized field identifier.');
  }
  if (
    raw.transferFunction2dPreset !== undefined &&
    raw.transferFunction2dPreset !== null &&
    (typeof raw.transferFunction2dPreset !== 'string' || !isTransferFunction2DPresetId(raw.transferFunction2dPreset))
  ) {
    return fail('INVALID_FIELD', 'Field "transferFunction2dPreset" is not a recognized 2D TF preset.');
  }
  let cleanTfs: Record<string, string> | undefined;
  if (raw.tfs !== undefined) {
    if (!isPlainRecord(raw.tfs)) {
      return fail('INVALID_FIELD', 'Field "tfs" must be a key-value map of encoded transfer functions.');
    }
    cleanTfs = {};
    const tfEntries = Object.entries(raw.tfs);
    if (tfEntries.length > MAX_TFS_ENTRIES) {
      return fail(
        'INVALID_FIELD',
        `Field "tfs" exceeds maximum of ${MAX_TFS_ENTRIES} entries.`,
      );
    }
    for (const [k, v] of tfEntries) {
      if (FORBIDDEN_OBJECT_KEYS.has(k) || !/^[A-Za-z][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string' || v.length > 1024) {
        return fail('INVALID_FIELD', `Invalid transfer function entry for field "${k}".`);
      }
      if (v.length > 0) cleanTfs[k] = v;
    }
  }

  // 7b. Optional 3D camera pose
  let cleanCamera: WorkspaceSessionCameraSpec | undefined;
  if (raw.camera !== undefined) {
    if (!isPlainRecord(raw.camera)) {
      return fail('INVALID_FIELD', 'Field "camera" must be a plain object.');
    }
    const isVec3 = (v: unknown): v is [number, number, number] =>
      Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
    if (!isVec3(raw.camera.position) || !isVec3(raw.camera.target) || !isVec3(raw.camera.up)) {
      return fail('INVALID_FIELD', 'Field "camera" requires finite 3-element position, target, and up arrays.');
    }
    const dist = Math.hypot(
      raw.camera.position[0] - raw.camera.target[0],
      raw.camera.position[1] - raw.camera.target[1],
      raw.camera.position[2] - raw.camera.target[2],
    );
    const upLen = Math.hypot(raw.camera.up[0], raw.camera.up[1], raw.camera.up[2]);
    if (!Number.isFinite(dist) || dist <= 1e-9 || !Number.isFinite(upLen) || upLen <= 1e-9) {
      return fail('INVALID_FIELD', 'Field "camera" must have finite non-zero view distance and up vector.');
    }
    const allRoundedFinite = [
      ...raw.camera.position,
      ...raw.camera.target,
      ...raw.camera.up,
    ].every((x) => Number.isFinite(roundFixed(x, 4)));
    if (!allRoundedFinite) {
      return fail('INVALID_FIELD', 'Field "camera" coordinates exceed representable precision.');
    }
    if (
      typeof raw.camera.fov !== 'number' ||
      !Number.isFinite(raw.camera.fov) ||
      raw.camera.fov < 15 ||
      raw.camera.fov > 90
    ) {
      return fail('INVALID_FIELD', 'Field "camera.fov" must be a finite number in [15, 90].');
    }
    if (raw.camera.projection !== 'persp' && raw.camera.projection !== 'ortho') {
      return fail('INVALID_FIELD', 'Field "camera.projection" must be "persp" or "ortho".');
    }
    if (
      raw.camera.orthoZoom !== undefined &&
      (typeof raw.camera.orthoZoom !== 'number' || !Number.isFinite(raw.camera.orthoZoom) || raw.camera.orthoZoom <= 0)
    ) {
      return fail('INVALID_FIELD', 'Field "camera.orthoZoom" must be a positive finite number.');
    }
    if (
      raw.camera.orthoTop !== undefined &&
      (typeof raw.camera.orthoTop !== 'number' || !Number.isFinite(raw.camera.orthoTop) || raw.camera.orthoTop <= 0)
    ) {
      return fail('INVALID_FIELD', 'Field "camera.orthoTop" must be a positive finite number.');
    }
    if (raw.camera.autoOrbit !== undefined && typeof raw.camera.autoOrbit !== 'boolean') {
      return fail('INVALID_FIELD', 'Field "camera.autoOrbit" must be a boolean.');
    }
    cleanCamera = {
      position: [...raw.camera.position],
      target: [...raw.camera.target],
      up: [...raw.camera.up],
      fov: raw.camera.fov,
      projection: raw.camera.projection,
      ...(raw.camera.orthoZoom !== undefined ? { orthoZoom: raw.camera.orthoZoom } : {}),
      ...(raw.camera.orthoTop !== undefined ? { orthoTop: raw.camera.orthoTop } : {}),
      ...(raw.camera.autoOrbit !== undefined ? { autoOrbit: raw.camera.autoOrbit } : {}),
    };
  }

  // 8. Backend mode overrides
  if (!isPlainRecord(raw.backendModeByToolkit)) {
    return fail('INVALID_FIELD', 'Field "backendModeByToolkit" must be a key-value object.');
  }
  const overrideEntries = Object.entries(raw.backendModeByToolkit);
  if (overrideEntries.length > MAX_BACKEND_MODE_OVERRIDES) {
    return fail(
      'INVALID_FIELD',
      `Field "backendModeByToolkit" exceeds maximum of ${MAX_BACKEND_MODE_OVERRIDES} overrides.`,
    );
  }
  const cleanOverrides: Record<string, BackendExecutionMode> = {};
  for (const [k, v] of overrideEntries) {
    if (FORBIDDEN_OBJECT_KEYS.has(k) || !BACKEND_TOOLKIT_ID_RE.test(k)) {
      return fail(
        'INVALID_FIELD',
        `Invalid toolkit identifier "${k}" in "backendModeByToolkit".`,
      );
    }
    if (typeof v !== 'string' || !VALID_BACKEND_MODES.has(v)) {
      return fail(
        'INVALID_FIELD',
        `Invalid backend mode "${String(v)}" for toolkit "${k}". Expected auto, upstream, or preview.`,
      );
    }
    cleanOverrides[k] = v as BackendExecutionMode;
  }

  const session = canonicalizeWorkspaceSession({
    schema: WORKSPACE_SESSION_SCHEMA,
    schemaVersion: WORKSPACE_SESSION_VERSION,
    appVersion: raw.appVersion,
    capturedUtc: raw.capturedUtc,
    object: {
      id: objId,
      scale: raw.object.scale as ScaleId,
      ...(typeof raw.object.name === 'string' ? { name: raw.object.name } : {}),
      ...(typeof raw.object.suite === 'string' ? { suite: raw.object.suite } : {}),
      ...(typeof raw.object.redshift === 'number' ? { redshift: raw.object.redshift } : {}),
    },
    workspaceTab: raw.workspaceTab as WorkspaceId,
    layoutMode: raw.layoutMode as LayoutMode,
    ...(typeof raw.swapPanes === 'boolean' ? { swapPanes: raw.swapPanes } : {}),
    theme: raw.theme as ThemeMode,
    ...(raw.themePreference !== undefined
      ? { themePreference: raw.themePreference as ThemePreference }
      : {}),
    ...(raw.accentTheme !== undefined ? { accentTheme: raw.accentTheme as AccentThemeId } : {}),
    iconStyle: raw.iconStyle as IconStyleId,
    brandLogo: raw.brandLogo as BrandLogoId,
    sightline: {
      enabled: raw.sightline.enabled,
      impactB: raw.sightline.impactB,
      azimuthDeg: raw.sightline.azimuthDeg,
      inclinationDeg: raw.sightline.inclinationDeg,
    },
    ...(typeof raw.view === 'string' ? { view: raw.view } : {}),
    colormap: raw.colormap as ColormapId,
    ...(raw.activeField !== undefined ? { activeField: raw.activeField as FieldId } : {}),
    ...(raw.transferFunction2dPreset !== undefined
      ? { transferFunction2dPreset: raw.transferFunction2dPreset as TransferFunction2DPresetId | null }
      : {}),
    ...(cleanTfs && Object.keys(cleanTfs).length > 0 ? { tfs: cleanTfs } : {}),
    ...(cleanCamera ? { camera: cleanCamera } : {}),
    backendModeByToolkit: cleanOverrides,
  });

  return {
    ok: true,
    session,
    digest: computeWorkspaceSessionDigest(session),
  };
}

/**
 * Parse and strictly validate a raw `.halosight.json` string. Never throws.
 */
export function parseWorkspaceSessionJson(
  rawJson: string,
  opts?: { maxBytes?: number },
): WorkspaceSessionParseResult {
  if (typeof rawJson !== 'string') {
    return fail('INVALID_JSON', 'Workspace session input must be a JSON string.');
  }
  const rawMax = opts?.maxBytes;
  const maxBytes =
    typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0
      ? rawMax
      : MAX_WORKSPACE_SESSION_BYTES;
  const byteLength = measureUtf8Bytes(rawJson);
  if (byteLength > maxBytes) {
    return fail(
      'OVERSIZED_PAYLOAD',
      `Workspace session exceeds maximum allowed size of ${Math.round(maxBytes / 1024)} KiB (${byteLength} bytes).`,
    );
  }
  if (byteLength === 0 || rawJson.trim().length === 0) {
    return fail('INVALID_JSON', 'Workspace session file is empty.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson, (key, value) => {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        throw new Error(`Forbidden key "${key}"`);
      }
      return value;
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('Forbidden key')) {
      return fail('FORBIDDEN_KEY', `Workspace session rejected: ${msg}.`);
    }
    return fail('INVALID_JSON', `Malformed workspace session JSON: ${msg}`);
  }

  return validateWorkspaceSessionObject(parsed);
}

/**
 * Heuristic check for routing imported files in `ProjectBundleModal`: returns
 * true if the filename ends with `.halosight.json` or the JSON declares
 * `schema: "halosight.workspace-session"`.
 */
export function isWorkspaceSessionCandidate(filename: string, rawJson: string): boolean {
  if (typeof filename !== 'string' || typeof rawJson !== 'string') {
    return false;
  }
  if (filename.trim().toLowerCase().endsWith(WORKSPACE_SESSION_FILE_EXT)) {
    return true;
  }
  const trimmed = rawJson.trim();
  if (!trimmed || !trimmed.startsWith('{') || !trimmed.includes(`"${WORKSPACE_SESSION_SCHEMA}"`)) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Boolean(
      parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        Object.prototype.hasOwnProperty.call(parsed, 'schema') &&
        (parsed as Record<string, unknown>).schema === WORKSPACE_SESSION_SCHEMA,
    );
  } catch {
    return false;
  }
}

/**
 * Deterministically apply a validated `WorkspaceSessionBundleV1` through the
 * provided state adapters.
 */
export function applyWorkspaceSession(
  session: WorkspaceSessionBundleV1,
  adapters: WorkspaceSessionApplyAdapters,
): WorkspaceSessionRestoreSummary {
  const checked = validateWorkspaceSessionObject(session);
  if (!checked.ok) {
    return {
      appliedObjectId: null,
      objectMatched: false,
      workspaceTab: 'cgm',
      layoutMode: 'split',
      theme: 'dark',
      iconStyle: 'monochrome-integrated',
      brandLogo: 'solar_sapphire',
      colormap: 'inferno',
      backendOverrideCount: 0,
      warnings: [checked.error],
    };
  }
  const safeSession = checked.session;
  const warnings: string[] = [];

  // 1. Active object / halo (or fallback to scale)
  const resolvedObj = adapters.resolveObject(safeSession.object.id);
  let appliedObjectId: string | null = null;
  let objectMatched = false;
  if (resolvedObj) {
    adapters.selectObject(resolvedObj);
    appliedObjectId = resolvedObj.id;
    objectMatched = true;
  } else {
    adapters.setScale(safeSession.object.scale);
    warnings.push(
      `Object "${safeSession.object.id}" was not found in the active catalog; restored scale ${safeSession.object.scale}.`,
    );
  }

  // 2. Theme & appearance
  adapters.setTheme(safeSession.theme, safeSession.themePreference, safeSession.accentTheme);

  // 3. Icon & logo style
  adapters.setIconAndLogoStyle(safeSession.iconStyle, safeSession.brandLogo);

  // 4. Workspace tab (activate before layoutMode so workspace activation does not clobber restored layout)
  adapters.setWorkspaceTab(safeSession.workspaceTab);

  // 5. Layout mode
  adapters.setLayoutMode(safeSession.layoutMode, safeSession.swapPanes);

  // 6. Active colormap & field
  adapters.setColormap(safeSession.colormap, safeSession.activeField);

  // 6b. Optional 2D TF preset and per-field encoded TFs
  if (safeSession.transferFunction2dPreset !== undefined) {
    adapters.setTransferFunction2dPreset?.(safeSession.transferFunction2dPreset);
  }
  if (safeSession.tfs && Object.keys(safeSession.tfs).length > 0) {
    adapters.setTfs?.({ ...safeSession.tfs });
  }

  // 7. Active sightline & 3D camera
  adapters.setSightline({ ...safeSession.sightline });
  // The sightline id belongs to its object; on a fallback object only the angles above apply.
  const view = safeSession.view && objectMatched ? readViewParams(new URLSearchParams(safeSession.view)) : null;
  if (view) adapters.setView?.(view);
  if (safeSession.camera) {
    adapters.setCamera?.({
      ...safeSession.camera,
      position: [...safeSession.camera.position],
      target: [...safeSession.camera.target],
      up: [...safeSession.camera.up],
    });
  }

  // 8. Backend mode overrides (replace cleanly)
  const normalizedOverrides: Record<string, BackendExecutionMode> = {};
  for (const [key, mode] of Object.entries(safeSession.backendModeByToolkit)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key) || !BACKEND_TOOLKIT_ID_RE.test(key)) continue;
    if (mode === 'upstream' || mode === 'preview') {
      normalizedOverrides[key] = mode;
    }
  }
  adapters.setBackendModeOverrides(normalizedOverrides);

  return {
    appliedObjectId,
    objectMatched,
    workspaceTab: safeSession.workspaceTab,
    layoutMode: safeSession.layoutMode,
    theme: safeSession.theme,
    iconStyle: safeSession.iconStyle,
    brandLogo: safeSession.brandLogo,
    colormap: safeSession.colormap,
    backendOverrideCount: Object.keys(normalizedOverrides).length,
    warnings,
  };
}
