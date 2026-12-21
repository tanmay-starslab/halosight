/**
 * Pure `.cgsproj.json` project bundle schema definitions, sanitization,
 * serialization round-trip, and deep-link fallback helpers.
 *
 * Zero DOM dependencies so these helpers are shared cleanly between
 * `ProjectBundleModal.ts` and Node-executed frontend unit tests.
 */

import type { ColormapId, FieldId, ThemeMode, UiMode } from '../types';
import {
  formatDeepLinkQuery,
  normalizeDeepLinkLabId,
  normalizeDeepLinkLayer,
} from './deepLinks';

export const CGS_PROJECT_SCHEMA_VERSION = '1.0.0';
export const SUPPORTED_PROJECT_SCHEMA_VERSIONS: ReadonlySet<string> = new Set([
  '1',
  '1.0',
  '1.0.0',
]);
export const MAX_PROJECT_BUNDLE_BYTES = 2 * 1024 * 1024;
const MAX_PROJECT_BUNDLE_DEPTH = 32;
const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export function isSupportedProjectSchemaVersion(v: unknown): boolean {
  return typeof v === 'string' && SUPPORTED_PROJECT_SCHEMA_VERSIONS.has(v.trim());
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scanObjectSafety(value: unknown): 'forbidden' | 'depth' | null {
  const seen = new WeakSet<object>();
  const visit = (node: unknown, depth: number): 'forbidden' | 'depth' | null => {
    if (!node || typeof node !== 'object') return null;
    if (seen.has(node)) return null;
    if (depth > MAX_PROJECT_BUNDLE_DEPTH) return 'depth';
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

function parseFiniteNumber(raw: unknown): number {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || /^0[xXbBoO]/.test(trimmed)) return Number.NaN;
    return Number(trimmed);
  }
  return Number.NaN;
}

function measureUtf8Bytes(input: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input).byteLength;
  }
  return input.length * 2;
}

export interface ProjectDatasetSpec {
  id: string;
  simulation_code: string;
  halo_id: string;
  redshift: number;
}

export interface ProjectCameraSpec {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  fov: number;
  projection: 'persp' | 'ortho';
  ortho_zoom?: number;
  ortho_top?: number;
  auto_orbit?: boolean;
}

export interface ProjectViewportSpec {
  layer: string;
  palette: string;
  stretch: string;
  azimuth_deg: number;
  elevation_deg: number;
  zoom_kpc: number;
  adaptive_svo_enabled: boolean;
  camera?: ProjectCameraSpec;
}

export interface ProjectSightlineSpec {
  enabled: boolean;
  impact_kpc: number;
  angle_deg: number;
  ions: string[];
}

export interface ProjectActiveLabSpec {
  lab_id: string;
  preset_id?: string | null;
}

export interface CgsProjectBundle {
  schema_version: string;
  app_version: string;
  title: string;
  author: string;
  notes: string;
  created_utc: string;
  ui_mode: string;
  theme: string;
  dataset: ProjectDatasetSpec;
  viewport: ProjectViewportSpec;
  sightline: ProjectSightlineSpec;
  active_lab?: ProjectActiveLabSpec | null;
  tags: string[];
  fingerprint: string;
}

export interface ProjectReproducibilityCard {
  fingerprint: string;
  short_fnv1a: string;
  methods_text: string;
  bibtex: string;
  markdown: string;
  suite_citation_key: string;
}

export interface ProjectValidationReport {
  valid: boolean;
  schema_compatible: boolean;
  fingerprint_verified: boolean;
  fingerprint_status: string;
  tamper_detected: boolean;
  computed_fingerprint: string;
  short_fnv1a: string;
  deep_link_query: string;
  errors: string[];
  warnings: string[];
  normalized: CgsProjectBundle;
  reproducibility: ProjectReproducibilityCard;
}

export interface ProjectTemplateEntry {
  template_id: string;
  name: string;
  category: string;
  scale_badge: string;
  summary: string;
  deep_link_query: string;
  bundle: CgsProjectBundle;
}

export const VALID_STRETCH_MODES: ReadonlySet<string> = new Set([
  'log',
  'asinh',
  'linear',
  'sqrt',
]);

export function isValidColormapId(v: string): v is ColormapId {
  return (
    v === 'inferno' ||
    v === 'viridis' ||
    v === 'plasma' ||
    v === 'magma' ||
    v === 'cividis' ||
    v === 'tng_dusk' ||
    v === 'ice' ||
    v === 'coolwarm' ||
    v === 'grayscale'
  );
}

export function isValidFieldId(v: string): v is FieldId {
  return (
    v === 'nH' ||
    v === 'T' ||
    v === 'Z' ||
    v === 'Pth' ||
    v === 'K' ||
    v === 'EM' ||
    v === 'tcool' ||
    v === 'Mach' ||
    v === 'HI' ||
    v === 'MgII' ||
    v === 'CIV' ||
    v === 'OVI' ||
    v === 'NeVIII' ||
    v === 'OVII' ||
    v === 'OVIII'
  );
}

export function isValidThemeMode(v: string): v is ThemeMode {
  return v === 'dark' || v === 'light';
}

export function isValidUiMode(v: string): v is UiMode {
  return v === 'explorer' || v === 'research';
}

/** Generate a safe ASCII filename slug from a project title for `.cgsproj.json` export. */
export function buildProjectSlug(title: string, fallback = 'halosight-project'): string {
  if (typeof title !== 'string') return fallback;
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return slug || fallback;
}

/** Build a canonical `?mode=...` deep-link query from a project bundle without server access. */
export function buildLocalFallbackQuery(bundle: CgsProjectBundle): string {
  if (!bundle || typeof bundle !== 'object') {
    return formatDeepLinkQuery({ mode: 'research', theme: 'dark', layer: 'OVI', palette: 'inferno' });
  }
  const mode: UiMode = isValidUiMode(bundle.ui_mode) ? bundle.ui_mode : 'research';
  const theme: ThemeMode = isValidThemeMode(bundle.theme) ? bundle.theme : 'dark';
  const layer = normalizeDeepLinkLayer(bundle.viewport?.layer) ?? 'OVI';
  const palette: ColormapId = isValidColormapId(bundle.viewport?.palette)
    ? bundle.viewport.palette
    : 'inferno';
  const dataset = typeof bundle.dataset?.id === 'string' ? bundle.dataset.id.trim() || undefined : undefined;
  const lab = normalizeDeepLinkLabId(bundle.active_lab?.lab_id) ?? undefined;
  const preset =
    lab && typeof bundle.active_lab?.preset_id === 'string'
      ? bundle.active_lab.preset_id.trim() || undefined
      : undefined;

  const isFiniteVec3 = (v: unknown): v is [number, number, number] =>
    Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
  const rawCam = bundle.viewport?.camera;
  const camSpec =
    isPlainRecord(rawCam) &&
    isFiniteVec3(rawCam.position) &&
    isFiniteVec3(rawCam.target) &&
    isFiniteVec3(rawCam.up) &&
    typeof rawCam.fov === 'number' &&
    Number.isFinite(rawCam.fov) &&
    (() => {
      const dist = Math.hypot(
        rawCam.position[0] - rawCam.target[0],
        rawCam.position[1] - rawCam.target[1],
        rawCam.position[2] - rawCam.target[2],
      );
      const upLen = Math.hypot(rawCam.up[0], rawCam.up[1], rawCam.up[2]);
      return Number.isFinite(dist) && dist > 1e-9 && Number.isFinite(upLen) && upLen > 1e-9;
    })()
      ? rawCam
      : null;
  const r2 = (x: number) => (Object.is(Math.round(x * 100) / 100, -0) ? 0 : Math.round(x * 100) / 100);
  const r1 = (x: number) => (Object.is(Math.round(x * 10) / 10, -0) ? 0 : Math.round(x * 10) / 10);

  return formatDeepLinkQuery({
    mode,
    theme,
    layer,
    palette,
    dataset,
    lab,
    preset,
    ...(camSpec
      ? {
          cam: [...camSpec.position, ...camSpec.up].map(r2).join(','),
          ...(Math.hypot(camSpec.target[0], camSpec.target[1], camSpec.target[2]) > 0.5
            ? { pv: camSpec.target.map(r1).join(',') }
            : {}),
          ...(camSpec.projection === 'ortho' ? { proj: 'ortho' as const } : {}),
          ...(Math.round(camSpec.fov) !== 22 ? { fov: Math.round(camSpec.fov) } : {}),
          ...(camSpec.projection === 'ortho' && typeof camSpec.ortho_zoom === 'number'
            ? { oz: camSpec.ortho_zoom }
            : {}),
          ...(camSpec.projection === 'ortho' && typeof camSpec.ortho_top === 'number'
            ? { ot: camSpec.ortho_top }
            : {}),
        }
      : {}),
  });
}

function cleanText(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== 'string') return fallback;
  const stripped = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!stripped) return fallback;
  return stripped.slice(0, maxLen);
}

function cleanMultilineText(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== 'string') return fallback;
  const stripped = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
  if (!stripped) return fallback;
  return stripped.slice(0, maxLen);
}

function clampFinite(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  fieldLabel: string,
  warnings: string[],
): number {
  const n = parseFiniteNumber(raw);
  if (!Number.isFinite(n)) {
    if (raw !== undefined && raw !== null) {
      warnings.push(`${fieldLabel} was non-finite and reset to ${fallback}`);
    }
    return fallback;
  }
  const clamped = Math.max(min, Math.min(max, n));
  if (clamped !== n) {
    warnings.push(`${fieldLabel} clamped from ${n} to ${clamped}`);
  }
  return clamped;
}

export interface SanitizedProjectBundleResult {
  bundle: CgsProjectBundle;
  warnings: string[];
}

/**
 * Sanitize and normalize an untrusted `.cgsproj.json` payload into a strict,
 * finite, schema-compatible `CgsProjectBundle`.
 */
export function sanitizeProjectBundle(raw: unknown): SanitizedProjectBundleResult {
  const warnings: string[] = [];
  const rootValid = isPlainRecord(raw);
  if (!rootValid) {
    warnings.push('Invalid project bundle root defaulted to empty object');
  } else {
    const safetyIssue = scanObjectSafety(raw);
    if (safetyIssue === 'forbidden') {
      warnings.push('Removed forbidden prototype key(s) from project bundle');
    } else if (safetyIssue === 'depth') {
      warnings.push('Project bundle exceeded maximum nesting depth');
    }
  }
  const obj = rootValid ? raw : {};
  const rawDataset = isPlainRecord(obj.dataset) ? obj.dataset : {};
  const rawViewport = isPlainRecord(obj.viewport) ? obj.viewport : {};
  const rawSightline = isPlainRecord(obj.sightline) ? obj.sightline : {};
  const rawLab = isPlainRecord(obj.active_lab) ? obj.active_lab : null;

  let schemaVersion = CGS_PROJECT_SCHEMA_VERSION;
  if (obj.schema_version !== undefined && obj.schema_version !== null) {
    if (typeof obj.schema_version !== 'string') {
      warnings.push(`Invalid schema_version type; defaulted to "${CGS_PROJECT_SCHEMA_VERSION}"`);
    } else {
      const trimmedSchema = obj.schema_version.trim();
      schemaVersion = cleanText(obj.schema_version, CGS_PROJECT_SCHEMA_VERSION, 24);
      if (trimmedSchema && !SUPPORTED_PROJECT_SCHEMA_VERSIONS.has(trimmedSchema)) {
        warnings.push(
          `Unsupported schema_version "${schemaVersion}" (supported: "1", "1.0", "1.0.0")`,
        );
      }
    }
  }

  const rawMode = typeof obj.ui_mode === 'string' ? obj.ui_mode.trim().toLowerCase() : '';
  let ui_mode: UiMode = 'research';
  if (isValidUiMode(rawMode)) {
    ui_mode = rawMode;
  } else if (rawMode) {
    warnings.push(`Unsupported ui_mode "${rawMode}" defaulted to "research"`);
  }

  const rawTheme = typeof obj.theme === 'string' ? obj.theme.trim().toLowerCase() : '';
  let theme: ThemeMode = 'dark';
  if (isValidThemeMode(rawTheme)) {
    theme = rawTheme;
  } else if (rawTheme) {
    warnings.push(`Unsupported theme "${rawTheme}" defaulted to "dark"`);
  }

  const rawLayer = typeof rawViewport.layer === 'string' ? rawViewport.layer.trim() : '';
  const normalizedLayer = normalizeDeepLinkLayer(rawLayer);
  const layer = normalizedLayer ?? 'OVI';
  if (rawLayer && !normalizedLayer) {
    warnings.push(`Unsupported viewport layer "${rawLayer}" defaulted to "OVI"`);
  }

  const rawPalette =
    typeof rawViewport.palette === 'string' ? rawViewport.palette.trim().toLowerCase() : '';
  let palette: ColormapId = 'inferno';
  if (isValidColormapId(rawPalette)) {
    palette = rawPalette;
  } else if (rawPalette) {
    warnings.push(`Unsupported viewport palette "${rawPalette}" defaulted to "inferno"`);
  }

  const rawStretch =
    typeof rawViewport.stretch === 'string' ? rawViewport.stretch.trim().toLowerCase() : '';
  let stretch = 'log';
  if (VALID_STRETCH_MODES.has(rawStretch)) {
    stretch = rawStretch;
  } else if (rawStretch) {
    warnings.push(`Unsupported viewport stretch "${rawStretch}" defaulted to "log"`);
  }

  const ionsRaw = Array.isArray(rawSightline.ions) ? rawSightline.ions : [];
  const ionsSet = new Set<string>();
  let ionsMutated = false;
  for (const item of ionsRaw) {
    if (typeof item !== 'string') {
      ionsMutated = true;
      continue;
    }
    const token = item.trim();
    if (/^[A-Za-z0-9_+-]{1,16}$/.test(token)) {
      if (ionsSet.size >= 64) {
        ionsMutated = true;
        break;
      }
      if (ionsSet.has(token) || token !== item) {
        ionsMutated = true;
      }
      ionsSet.add(token);
    } else {
      ionsMutated = true;
    }
  }

  const tagsRaw = Array.isArray(obj.tags) ? obj.tags : [];
  const tagsSet = new Set<string>();
  let tagsMutated = false;
  for (const item of tagsRaw) {
    if (typeof item !== 'string') {
      tagsMutated = true;
      continue;
    }
    const tag = cleanText(item, '', 64);
    if (tag) {
      if (tagsSet.size >= 64) {
        tagsMutated = true;
        break;
      }
      if (tagsSet.has(tag) || tag !== item) {
        tagsMutated = true;
      }
      tagsSet.add(tag);
    } else {
      tagsMutated = true;
    }
  }

  let active_lab: ProjectActiveLabSpec | null = null;
  let labMutated = false;
  if (rawLab) {
    const rawLabId = typeof rawLab.lab_id === 'string' ? rawLab.lab_id.trim() : '';
    const normLab = normalizeDeepLinkLabId(rawLabId);
    if (normLab) {
      const rawPreset = typeof rawLab.preset_id === 'string' ? rawLab.preset_id.trim() : '';
      const validPreset =
        rawPreset &&
        rawPreset.length <= 128 &&
        !FORBIDDEN_OBJECT_KEYS.has(rawPreset.toLowerCase()) &&
        /^[A-Za-z0-9._-]+$/.test(rawPreset)
          ? rawPreset
          : null;
      if (normLab !== rawLabId || (rawPreset && !validPreset)) {
        labMutated = true;
      }
      active_lab = { lab_id: normLab, preset_id: validPreset };
    } else if (rawLabId) {
      labMutated = true;
      warnings.push(`Unsupported active_lab.lab_id "${rawLabId}" cleared`);
    }
  }

  const appVersion = cleanText(obj.app_version, '0.6.0', 24);
  const title = cleanText(obj.title, 'Untitled HaloSight Project', 160);
  const author = cleanText(obj.author, '', 120);
  const notes = cleanMultilineText(obj.notes, '', 4000);
  const createdUtc = cleanText(obj.created_utc, new Date(0).toISOString(), 40);
  const datasetId = cleanText(rawDataset.id, 'native-tng50-472', 80);
  const simCode = cleanText(rawDataset.simulation_code, 'TNG50-1', 48);
  const haloId = cleanText(rawDataset.halo_id, 'Subhalo 472', 64);
  const textMutated =
    (typeof obj.schema_version === 'string' &&
      obj.schema_version.trim().length > 0 &&
      schemaVersion !== obj.schema_version.trim()) ||
    (typeof obj.app_version === 'string' && appVersion !== obj.app_version.trim()) ||
    (typeof obj.title === 'string' && title !== obj.title.trim()) ||
    (typeof obj.author === 'string' && author !== obj.author.trim()) ||
    (typeof obj.notes === 'string' && notes !== obj.notes.trim()) ||
    (typeof obj.created_utc === 'string' && createdUtc !== obj.created_utc.trim()) ||
    (typeof rawDataset.id === 'string' && datasetId !== rawDataset.id.trim()) ||
    (typeof rawDataset.simulation_code === 'string' && simCode !== rawDataset.simulation_code.trim()) ||
    (typeof rawDataset.halo_id === 'string' && haloId !== rawDataset.halo_id.trim());

  const rawCam = isPlainRecord(rawViewport.camera) ? rawViewport.camera : null;
  let cameraSpec: ProjectCameraSpec | undefined;
  let cameraMutated = false;
  if (rawCam) {
    const parseVec3 = (val: unknown): [number, number, number] | null => {
      if (!Array.isArray(val) || val.length !== 3) return null;
      const nums = val.map(parseFiniteNumber);
      return nums.every(Number.isFinite) ? [nums[0], nums[1], nums[2]] : null;
    };
    const pos = parseVec3(rawCam.position);
    const tgt = parseVec3(rawCam.target);
    const up = parseVec3(rawCam.up);
    const dist =
      pos && tgt
        ? Math.hypot(pos[0] - tgt[0], pos[1] - tgt[1], pos[2] - tgt[2])
        : Number.NaN;
    const upLen = up ? Math.hypot(up[0], up[1], up[2]) : Number.NaN;
    if (
      pos &&
      tgt &&
      up &&
      Number.isFinite(dist) &&
      dist > 1e-9 &&
      Number.isFinite(upLen) &&
      upLen > 1e-9
    ) {
      const fov = clampFinite(rawCam.fov, 22, 15, 90, 'viewport.camera.fov', warnings);
      const rawProj = typeof rawCam.projection === 'string' ? rawCam.projection.trim().toLowerCase() : 'persp';
      const projection: 'persp' | 'ortho' = rawProj === 'ortho' || rawProj === 'orthographic' ? 'ortho' : 'persp';
      if (rawCam.projection !== undefined && rawCam.projection !== projection) {
        cameraMutated = true;
      }
      cameraSpec = {
        position: pos,
        target: tgt,
        up,
        fov,
        projection,
      };
      if (rawCam.ortho_zoom !== undefined) {
        cameraSpec.ortho_zoom = clampFinite(
          rawCam.ortho_zoom,
          1,
          0.05,
          200,
          'viewport.camera.ortho_zoom',
          warnings,
        );
      }
      if (rawCam.ortho_top !== undefined) {
        cameraSpec.ortho_top = clampFinite(
          rawCam.ortho_top,
          100,
          1e-6,
          1e7,
          'viewport.camera.ortho_top',
          warnings,
        );
      }
      if (typeof rawCam.auto_orbit === 'boolean') {
        cameraSpec.auto_orbit = rawCam.auto_orbit;
      }
    } else {
      cameraMutated = true;
      warnings.push('Invalid viewport.camera pose omitted');
    }
  }

  const bundle: CgsProjectBundle = {
    schema_version: schemaVersion,
    app_version: appVersion,
    title,
    author,
    notes,
    created_utc: createdUtc,
    ui_mode,
    theme,
    dataset: {
      id: datasetId,
      simulation_code: simCode,
      halo_id: haloId,
      redshift: clampFinite(rawDataset.redshift, 0.0, 0.0, 30.0, 'dataset.redshift', warnings),
    },
    viewport: {
      layer,
      palette,
      stretch,
      azimuth_deg: clampFinite(
        rawViewport.azimuth_deg,
        35.0,
        -360.0,
        360.0,
        'viewport.azimuth_deg',
        warnings,
      ),
      elevation_deg: clampFinite(
        rawViewport.elevation_deg,
        22.0,
        -90.0,
        90.0,
        'viewport.elevation_deg',
        warnings,
      ),
      zoom_kpc: clampFinite(
        rawViewport.zoom_kpc,
        240.0,
        1e-6,
        1e6,
        'viewport.zoom_kpc',
        warnings,
      ),
      adaptive_svo_enabled: Boolean(rawViewport.adaptive_svo_enabled),
      ...(cameraSpec ? { camera: cameraSpec } : {}),
    },
    sightline: {
      enabled: Boolean(rawSightline.enabled),
      impact_kpc: clampFinite(
        rawSightline.impact_kpc,
        45.0,
        0.0,
        50_000.0,
        'sightline.impact_kpc',
        warnings,
      ),
      angle_deg: clampFinite(
        rawSightline.angle_deg,
        0.0,
        -360.0,
        360.0,
        'sightline.angle_deg',
        warnings,
      ),
      ions: Array.from(ionsSet),
    },
    active_lab,
    tags: Array.from(tagsSet),
    fingerprint: '',
  };

  const mutated = warnings.length > 0 || ionsMutated || tagsMutated || labMutated || textMutated || cameraMutated;
  const fingerprintRaw = typeof obj.fingerprint === 'string' ? obj.fingerprint.trim() : '';
  bundle.fingerprint =
    !mutated && /^[a-fA-F0-9]{16,128}$/.test(fingerprintRaw)
      ? fingerprintRaw.toLowerCase()
      : '';

  return { bundle, warnings };
}

/** Serialize a `CgsProjectBundle` cleanly to pretty-printed `.cgsproj.json` text. */
export function serializeProjectBundle(bundle: CgsProjectBundle): string {
  const { bundle: clean } = sanitizeProjectBundle(bundle);
  return `${JSON.stringify(clean, null, 2)}\n`;
}

/** Parse and sanitize `.cgsproj.json` text, returning either a validated bundle or an error string. */
export function parseProjectBundleJson(
  rawJson: string,
): { ok: true; bundle: CgsProjectBundle; warnings: string[] } | { ok: false; error: string } {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { ok: false, error: 'Project bundle JSON is empty' };
  }
  const byteLength = measureUtf8Bytes(rawJson);
  if (byteLength > MAX_PROJECT_BUNDLE_BYTES) {
    return {
      ok: false,
      error: `Project bundle exceeds maximum allowed size of ${Math.round(MAX_PROJECT_BUNDLE_BYTES / (1024 * 1024))} MiB (${byteLength} bytes).`,
    };
  }
  try {
    const parsed: unknown = JSON.parse(rawJson, (key, value) => {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        throw new Error(`Forbidden key "${key}"`);
      }
      return value;
    });
    if (!isPlainRecord(parsed)) {
      return { ok: false, error: 'Project bundle root must be a JSON object' };
    }
    const safetyIssue = scanObjectSafety(parsed);
    if (safetyIssue === 'forbidden') {
      return { ok: false, error: 'Project bundle contains forbidden prototype keys' };
    }
    if (safetyIssue === 'depth') {
      return { ok: false, error: 'Project bundle exceeds maximum nesting depth' };
    }
    if (parsed.schema_version !== undefined && parsed.schema_version !== null) {
      if (typeof parsed.schema_version !== 'string') {
        return {
          ok: false,
          error: 'Project bundle schema_version must be a string (supported: "1", "1.0", "1.0.0").',
        };
      }
      const trimmedSchema = parsed.schema_version.trim();
      if (trimmedSchema !== '' && !SUPPORTED_PROJECT_SCHEMA_VERSIONS.has(trimmedSchema)) {
        return {
          ok: false,
          error: `Unsupported project bundle schema_version "${trimmedSchema.slice(0, 32)}" (supported: "1", "1.0", "1.0.0").`,
        };
      }
    }
    const { bundle, warnings } = sanitizeProjectBundle(parsed);
    return { ok: true, bundle, warnings };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('Forbidden key')) {
      return { ok: false, error: `Project bundle rejected: ${msg}` };
    }
    return { ok: false, error: `Invalid JSON: ${msg}` };
  }
}
