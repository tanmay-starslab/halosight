import '../styles/universal-importer-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import type { CosmicObject, ScaleId } from '../types';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { isBrowserDirectoryEntry, type BrowserDropItemLike } from '../lib/fileDropRouter';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
export type UnitPresetId =
  | 'astro_kpc_msun_kms'
  | 'cgs'
  | 'gadget4'
  | 'swift'
  | 'ramses'
  | 'enzo'
  | 'tipsy';

interface UnitConversionSpec {
  preset: UnitPresetId;
  length_unit: 'kpc' | 'mpc' | 'pc' | 'cm' | 'code_unit';
  mass_unit: 'msun' | 'msun1e10' | 'gram' | 'code_unit';
  velocity_unit: 'km_per_s' | 'cm_per_s' | 'code_unit';
  density_unit: 'nh_cm3' | 'g_per_cm3' | 'msun_per_kpc3' | 'msun1e10_per_kpc3' | 'code_unit';
  thermal_unit:
    | 'kelvin'
    | 'electron_volt'
    | 'specific_internal_energy_kms2'
    | 'specific_internal_energy_cgs'
    | 'code_unit';
  metallicity_unit: 'z_solar' | 'mass_fraction' | 'log_z_solar';
  bfield_unit: 'micro_gauss' | 'gauss' | 'code_unit';
  unit_length_cm: number;
  unit_mass_g: number;
  unit_velocity_cms: number;
  unit_density_cgs?: number | null;
  unit_time_s?: number | null;
  scale_factor_a: number;
  hubble_h: number;
  comoving_a_scaling: boolean;
  little_h_scaling: boolean;
  gamma: number;
  mu: number;
  hydrogen_mass_fraction: number;
  solar_metallicity: number;
  hsml_kernel_gamma?: number;
}

interface SchemaMapping {
  x?: string | null;
  y?: string | null;
  z?: string | null;
  vx?: string | null;
  vy?: string | null;
  vz?: string | null;
  density?: string | null;
  temperature?: string | null;
  mass?: string | null;
  metallicity?: string | null;
  hsml?: string | null;
  x_hi?: string | null;
  electron_abundance?: string | null;
  bx?: string | null;
  by?: string | null;
  bz?: string | null;
}

interface DiscoveredColumn {
  name: string;
  dtype: string;
  inferred_unit?: string | null;
  suggested_target?: string | null;
  sample_min: number;
  sample_max: number;
  sample_median: number;
  non_finite_count: number;
}

interface Histogram1D {
  label: string;
  unit: string;
  min: number;
  max: number;
  edges: number[];
  counts: number[];
  p16: number;
  p50: number;
  p84: number;
}

interface ImportDiagnostics {
  dataset_name: string;
  format_id: string;
  format_label: string;
  num_gas_cells: number;
  num_dm_particles: number;
  num_star_particles: number;
  redshift: number;
  box_size_kpc: number;
  rvir_kpc: number;
  inferred_scale: string;
  bbox_min_kpc: [number, number, number];
  bbox_max_kpc: [number, number, number];
  total_gas_mass_msun: number;
  has_velocities: boolean;
  has_metallicity: boolean;
  has_bfield: boolean;
  log_nh_hist: Histogram1D;
  log_temp_hist: Histogram1D;
  log_mass_hist: Histogram1D;
  warnings: string[];
  elapsed_ms: number;
}

interface FormatDetectionResult {
  format: string;
  format_id: string;
  display_name: string;
  confidence: number;
  evidence: string[];
  byte_order?: string | null;
  delimiter?: string | null;
}

interface ImportInspectionReport {
  detection: FormatDetectionResult;
  dataset_name: string;
  row_count: number;
  discovered_columns: DiscoveredColumn[];
  suggested_mapping: SchemaMapping;
  suggested_units: UnitConversionSpec;
  /** Native snapshots are already physical; the server ignores unit overrides for them. */
  units_locked?: boolean;
  diagnostics: ImportDiagnostics;
  preview_rows: Record<string, number>[];
  notes: string[];
}

interface DemoFixtureInfo {
  id: string;
  title: string;
  code: string;
  format_id: string;
  subtitle: string;
  filename: string;
  scale: string;
  redshift: number;
  gas_cells: number;
  unit_preset: UnitPresetId;
}

interface UnitPresetInfo {
  id: string;
  preset: UnitPresetId;
  label: string;
  spec: UnitConversionSpec;
}

interface ImportFormatsCatalog {
  supported_formats: Array<{
    id: string;
    display_name: string;
    extensions: string[];
    default_unit_preset: UnitPresetId;
    description: string;
  }>;
  unit_presets: UnitPresetInfo[];
  demo_fixtures: DemoFixtureInfo[];
  canonical_targets: string[];
}

interface ImportLoadResponse {
  status: string;
  source: string;
  snapshot_version: number;
  kdtree_build_ms: number;
  inferred_scale: string;
  meta: {
    name: string;
    num_cells: number;
    redshift: number;
    box_size_kpc: number;
    rvir_kpc: number;
  };
  diagnostics: ImportDiagnostics;
}

type ActiveSourcePayload =
  | { kind: 'demo'; demo_id: string }
  | { kind: 'path'; path: string }
  | { kind: 'text'; filename: string; content_text: string }
  | { kind: 'binary'; filename: string; content_base64: string };

interface MappingFieldSpec {
  key: keyof SchemaMapping;
  label: string;
  required: boolean;
  hint: string;
}

const MAPPING_FIELDS: readonly MappingFieldSpec[] = [
  { key: 'x', label: 'Position X', required: true, hint: 'x_kpc' },
  { key: 'y', label: 'Position Y', required: true, hint: 'y_kpc' },
  { key: 'z', label: 'Position Z', required: true, hint: 'z_kpc' },
  { key: 'density', label: 'Density (ρ / nₕ)', required: true, hint: 'cm⁻³' },
  { key: 'temperature', label: 'Temp / Int. Energy (T / u)', required: true, hint: 'K' },
  { key: 'mass', label: 'Cell / Particle Mass', required: false, hint: 'Msun' },
  { key: 'metallicity', label: 'Metallicity (Z)', required: false, hint: 'Z☉' },
  { key: 'hsml', label: 'Smoothing / Cell Size', required: false, hint: 'kpc' },
  { key: 'vx', label: 'Velocity Vx', required: false, hint: 'km/s' },
  { key: 'vy', label: 'Velocity Vy', required: false, hint: 'km/s' },
  { key: 'vz', label: 'Velocity Vz', required: false, hint: 'km/s' },
  { key: 'bx', label: 'Magnetic Field Bx', required: false, hint: 'uG' },
  { key: 'by', label: 'Magnetic Field By', required: false, hint: 'uG' },
  { key: 'bz', label: 'Magnetic Field Bz', required: false, hint: 'uG' },
];

const FALLBACK_DEMOS: DemoFixtureInfo[] = [
  {
    id: 'swift_eagle',
    title: 'SWIFT EAGLE Halo',
    code: 'SWIFT',
    format_id: 'swift_hdf5',
    subtitle: 'Mpc / 1e10 Msun / InternalEnergies (z = 0.25)',
    filename: 'eagle_L0025N0376_snap_0028.swift.json',
    scale: 'CGM',
    redshift: 0.25,
    gas_cells: 2400,
    unit_preset: 'swift',
  },
  {
    id: 'gadget4_arepo',
    title: 'Gadget-4 / AREPO Galaxy',
    code: 'Gadget-4',
    format_id: 'gadget4_arepo',
    subtitle: 'Comoving ckpc/h, a = 0.5, B-field MHD (z = 1.0)',
    filename: 'snapshot_050_arepo_mhd.gadget.json',
    scale: 'CGM',
    redshift: 1.0,
    gas_cells: 2400,
    unit_preset: 'gadget4',
  },
  {
    id: 'ramses_disk',
    title: 'RAMSES AMR Disk',
    code: 'RAMSES',
    format_id: 'ramses_amr',
    subtitle: 'info_00042.txt + multi-level hydro cells (z = 0.05)',
    filename: 'info_00042.txt',
    scale: 'ISM',
    redshift: 0.05,
    gas_cells: 2200,
    unit_preset: 'ramses',
  },
  {
    id: 'enzo_filament',
    title: 'Enzo Cosmic Filament',
    code: 'Enzo',
    format_id: 'enzo_amr',
    subtitle: 'AMR 3-level hierarchy, LengthUnits/DensityUnits (z = 2.0)',
    filename: 'RD0036_filament.enzo',
    scale: 'IGM',
    redshift: 2.0,
    gas_cells: 2000,
    unit_preset: 'enzo',
  },
  {
    id: 'tipsy_changa',
    title: 'ChaNGa / Tipsy Dwarf',
    code: 'Tipsy',
    format_id: 'tipsy_binary',
    subtitle: '32-byte BE binary: gas + DM + stars (z = 0.0)',
    filename: 'h258_changa.001024.tipsy',
    scale: 'CGM',
    redshift: 0.0,
    gas_cells: 1800,
    unit_preset: 'tipsy',
  },
  {
    id: 'astropy_ecsv',
    title: 'Astropy ECSV Catalog',
    code: 'ECSV',
    format_id: 'astropy_ecsv',
    subtitle: '# %ECSV 1.0 YAML units (kpc, cm⁻³, K, μG)',
    filename: 'cgm_multiphase_clouds.ecsv',
    scale: 'CGM',
    redshift: 0.15,
    gas_cells: 1500,
    unit_preset: 'astro_kpc_msun_kms',
  },
];

/** Mirrors `MAX_UPLOAD_BYTES` in `crates/cgs-server/src/universal_import_api.rs`. */
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;
const UPLOAD_TOO_LARGE_MSG = `File is larger than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB. Enter its path instead.`;
/** Native snapshots are read on the server from a local path, never uploaded. */
const NATIVE_PATH_EXTS = ['.hdf5', '.h5', '.athdf', '.npz', '.npy', '.cgs-snap', '.cgs1'];
const BINARY_UPLOAD_EXTS = ['.tipsy', '.std', '.bin', '.snap', '.arrow', '.ipc', '.cgsarrow'];
const COLUMNAR_EXTS = ['.arrow', '.ipc', '.cgsarrow'];
const TEXT_UPLOAD_EXTS = [
  '.txt',
  '.enzo',
  '.ecsv',
  '.csv',
  '.tsv',
  '.tab',
  '.ipac',
  '.tbl',
  '.dat',
  '.json',
  '.hierarchy',
  '.ramses',
  '.hydro',
];
const ENZO_PARAM_RE = /^(?:dd|rd)\d+$/i;
const TIPSY_MIN_HEADER_BYTES = 28;
const SUPPORTED_UPLOAD_HINT =
  '.tipsy, .std, .bin, .snap, .arrow, .ipc, .cgsarrow, .txt, .enzo, .ecsv, .csv, .tsv, .tab, .ipac, .tbl, .dat, .json, .hierarchy, .ramses, .hydro, DDxxxx/RDxxxx';

interface DropItemWithFile extends BrowserDropItemLike {
  getAsFile?: () => File | null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((item) => typeof item === 'string');
}

function isValidHistogram1D(v: unknown): v is Histogram1D {
  if (!isPlainObject(v)) return false;
  return (
    isFiniteNum(v.min) &&
    isFiniteNum(v.max) &&
    isFiniteNum(v.p50) &&
    Array.isArray(v.counts) &&
    v.counts.every(isFiniteNum)
  );
}

function isValidBbox3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(isFiniteNum);
}

function isValidMinimalInspectionReport(raw: unknown): raw is ImportInspectionReport {
  if (!isPlainObject(raw)) return false;
  if (typeof raw.dataset_name !== 'string') return false;
  if (!isPlainObject(raw.suggested_mapping) || !isPlainObject(raw.suggested_units)) return false;
  const diag = raw.diagnostics;
  return (
    isPlainObject(diag) &&
    isFiniteNum(diag.num_gas_cells) &&
    isFiniteNum(diag.elapsed_ms)
  );
}

function isValidInspectionReport(raw: unknown): raw is ImportInspectionReport {
  if (!isValidMinimalInspectionReport(raw)) return false;

  const det = raw.detection;
  if (
    !isPlainObject(det) ||
    typeof det.display_name !== 'string' ||
    !isFiniteNum(det.confidence) ||
    !isStringArray(det.evidence)
  ) {
    return false;
  }

  if (!Array.isArray(raw.discovered_columns)) return false;
  for (const col of raw.discovered_columns) {
    if (
      !isPlainObject(col) ||
      typeof col.name !== 'string' ||
      !isFiniteNum(col.sample_min) ||
      !isFiniteNum(col.sample_max) ||
      (col.inferred_unit !== undefined && col.inferred_unit !== null && typeof col.inferred_unit !== 'string')
    ) {
      return false;
    }
  }

  if (!isPlainObject(raw.suggested_mapping)) return false;

  const units = raw.suggested_units;
  if (
    !isPlainObject(units) ||
    typeof units.preset !== 'string' ||
    typeof units.length_unit !== 'string' ||
    typeof units.density_unit !== 'string' ||
    typeof units.thermal_unit !== 'string' ||
    typeof units.metallicity_unit !== 'string' ||
    !isFiniteNum(units.scale_factor_a) ||
    !isFiniteNum(units.hubble_h) ||
    typeof units.comoving_a_scaling !== 'boolean' ||
    typeof units.little_h_scaling !== 'boolean'
  ) {
    return false;
  }

  if (raw.notes !== undefined && !isStringArray(raw.notes)) return false;

  const diag = raw.diagnostics;
  if (
    !isPlainObject(diag) ||
    !isFiniteNum(diag.num_gas_cells) ||
    !isFiniteNum(diag.num_dm_particles) ||
    !isFiniteNum(diag.num_star_particles) ||
    !isFiniteNum(diag.redshift) ||
    !isFiniteNum(diag.box_size_kpc) ||
    !isFiniteNum(diag.rvir_kpc) ||
    typeof diag.inferred_scale !== 'string' ||
    !isValidBbox3(diag.bbox_min_kpc) ||
    !isValidBbox3(diag.bbox_max_kpc) ||
    !isFiniteNum(diag.total_gas_mass_msun) ||
    typeof diag.has_velocities !== 'boolean' ||
    typeof diag.has_metallicity !== 'boolean' ||
    typeof diag.has_bfield !== 'boolean' ||
    !isValidHistogram1D(diag.log_nh_hist) ||
    !isValidHistogram1D(diag.log_temp_hist) ||
    !isStringArray(diag.warnings) ||
    !isFiniteNum(diag.elapsed_ms)
  ) {
    return false;
  }

  return true;
}

function isValidLoadResponse(raw: unknown): raw is ImportLoadResponse {
  if (!isPlainObject(raw)) return false;
  if (typeof raw.source !== 'string' || !isFiniteNum(raw.kdtree_build_ms)) return false;
  const meta = raw.meta;
  const diag = raw.diagnostics;
  if (
    !isPlainObject(meta) ||
    typeof meta.name !== 'string' ||
    !isFiniteNum(meta.num_cells) ||
    !isFiniteNum(meta.redshift) ||
    !isFiniteNum(meta.box_size_kpc) ||
    !isFiniteNum(meta.rvir_kpc)
  ) {
    return false;
  }
  if (
    !isPlainObject(diag) ||
    typeof diag.format_id !== 'string' ||
    typeof diag.format_label !== 'string' ||
    !isFiniteNum(diag.total_gas_mass_msun)
  ) {
    return false;
  }
  return true;
}

function basenameOf(name: string): string {
  const cleaned = name.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned || name;
}

type UploadFileKind = 'native' | 'binary' | 'text' | 'unsupported';

function classifyUploadFilename(name: string): UploadFileKind {
  const trimmed = name.trim();
  if (!trimmed) return 'unsupported';
  const lower = trimmed.toLowerCase();
  if (NATIVE_PATH_EXTS.some((ext) => lower.endsWith(ext))) return 'native';
  if (BINARY_UPLOAD_EXTS.some((ext) => lower.endsWith(ext))) return 'binary';
  if (TEXT_UPLOAD_EXTS.some((ext) => lower.endsWith(ext))) return 'text';
  if (ENZO_PARAM_RE.test(basenameOf(trimmed))) return 'text';
  return 'unsupported';
}

function formatFileList(names: readonly string[], limit = 3): string {
  const shown = names.slice(0, limit).join(', ');
  return names.length > limit ? `${shown} (+${names.length - limit} more)` : shown;
}

const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PEM_HEADER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g;
const OPENSSH_KEY_BLOB_RE = /\b(?:ssh-(?:rsa|ed25519|dss)|ecdsa-sha2-nistp(?:256|384|521))\s+[A-Za-z0-9+/=]{16,}(?:\s+[^\s'"]+)?/g;
const AUTH_HEADER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi;
const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@?#]+):([^/\s@?#]+)@/gi;
const SECRET_ASSIGN_RE =
  /\b(CGS_AUTH_TOKEN|AUTH_TOKEN|ACCESS_TOKEN|API_KEY|SECRET_KEY|CLIENT_SECRET|PASSWORD|PASSPHRASE|SSH_PASS|PRIVATE_KEY|GITHUB_TOKEN|GH_TOKEN|TOKEN)(\s*[:=]\s*)(["']?)([^"'\s&;,)]+)\3/gi;
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

function isPlaceholderSecretValue(val: string): boolean {
  if (!val) return true;
  if (val.startsWith('$') || val.startsWith('${')) return true;
  if (val.startsWith('<') && val.endsWith('>')) return true;
  if (val === '[REDACTED]' || val === '***') return true;
  return false;
}

/** Redact embedded SSH private/public keys, bearer tokens, secret assignments, and URL credentials. */
export function redactImporterSecrets(text: string): string {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(PEM_BLOCK_RE, '[REDACTED PRIVATE KEY]')
    .replace(PEM_HEADER_RE, '[REDACTED PRIVATE KEY]')
    .replace(OPENSSH_KEY_BLOB_RE, '[REDACTED SSH KEY]')
    .replace(AUTH_HEADER_RE, '$1 [REDACTED]')
    .replace(URL_USERINFO_RE, '$1$2:[REDACTED]@')
    .replace(SECRET_ASSIGN_RE, (full, key: string, sep: string, quote: string, val: string) => {
      if (isPlaceholderSecretValue(val)) return full;
      return `${key}${sep}${quote}[REDACTED]${quote}`;
    });
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Validate a user-entered local snapshot path without echoing embedded URL credentials. */
export function validateLocalImportPath(raw: string): { path: string; error: string | null } {
  if (typeof raw !== 'string') {
    return { path: '', error: 'Enter a local file path first.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { path: '', error: 'Enter a local file path first.' };
  }
  if (trimmed.length > 4096) {
    return { path: '', error: 'Local file path is too long (maximum 4096 characters).' };
  }
  if (hasControlChar(trimmed)) {
    return { path: '', error: 'Local file path contains invalid control characters.' };
  }
  if (URL_SCHEME_RE.test(trimmed) && !/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return { path: '', error: 'Enter a local filesystem path, not a URL.' };
  }
  return { path: trimmed, error: null };
}

/** Strip path traversal, quotes, and control chars from a Content-Disposition download filename. */
export function sanitizeDownloadFilename(
  raw: string | null | undefined,
  fallback = 'halosight_snapshot.arrow',
): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) continue;
    cleaned += raw[i];
  }
  cleaned = cleaned.replace(/["'<>|:*?]/g, '').trim();
  const base = basenameOf(cleaned).replace(/^\.+/, '').replace(/^-+/, '').trim();
  if (!base || base === '.' || base === '..') return fallback;
  const safe = base.replace(/\s+/g, '_').slice(0, 128);
  return safe || fallback;
}

function extractDispositionFilename(header: string | null): string {
  if (!header) return 'halosight_snapshot.arrow';
  const extMatch = header.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i);
  if (extMatch?.[1]) {
    const rawExt = extMatch[1].trim().replace(/^"(.*)"$/, '$1');
    try {
      return sanitizeDownloadFilename(decodeURIComponent(rawExt));
    } catch {
      return sanitizeDownloadFilename(rawExt);
    }
  }
  const quotedMatch = header.match(/filename\s*=\s*"([^"]+)"/i);
  if (quotedMatch?.[1]) {
    return sanitizeDownloadFilename(quotedMatch[1]);
  }
  const bareMatch = header.match(/filename\s*=\s*([^;\s]+)/i);
  return sanitizeDownloadFilename(bareMatch?.[1]);
}

function isValidCatalog(raw: unknown): raw is ImportFormatsCatalog {
  if (!isPlainObject(raw)) return false;
  if (!Array.isArray(raw.unit_presets) || !Array.isArray(raw.demo_fixtures)) return false;
  const presetsOk = raw.unit_presets.every(
    (item) => isPlainObject(item) && typeof item.preset === 'string' && isPlainObject(item.spec),
  );
  const demosOk = raw.demo_fixtures.every(
    (item) =>
      isPlainObject(item) &&
      typeof item.id === 'string' &&
      typeof item.title === 'string' &&
      typeof item.code === 'string' &&
      typeof item.subtitle === 'string',
  );
  return presetsOk && demosOk;
}

function maxFiniteCount(counts: readonly number[]): number {
  let max = 1;
  for (let i = 0; i < counts.length; i += 1) {
    const v = counts[i];
    if (Number.isFinite(v) && v > max) {
      max = v;
    }
  }
  return max;
}

async function responseError(resp: Response): Promise<string> {
  if (resp.status === 413) return UPLOAD_TOO_LARGE_MSG;
  const errBody = (await resp.json().catch(() => null)) as { error?: unknown } | null;
  const msg = typeof errBody?.error === 'string' ? errBody.error.trim() : '';
  return redactImporterSecrets(msg || `HTTP ${resp.status}`);
}

function formatMassMsun(msun: number): string {
  if (!Number.isFinite(msun) || msun <= 0) return '0 Msun';
  const exp = Math.floor(Math.log10(msun));
  const mant = msun / Math.pow(10, exp);
  return `${mant.toFixed(2)}e${exp} Msun`;
}

function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1e4 || (Math.abs(n) > 0 && Math.abs(n) < 1e-3)) {
    return n.toExponential(2);
  }
  return Number(n.toFixed(3)).toString();
}

function normalizeScale(raw: string): ScaleId {
  const up = raw.trim().toUpperCase();
  if (up === 'ISM' || up === 'CGM' || up === 'ICM' || up === 'IGM') return up;
  return 'CGM';
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x4000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export interface UniversalImporterModalCallbacks {
  onNotify?: (message: string, sub?: string) => void;
}

export class UniversalImporterModal {
  private _focusTrap: ModalFocusTrap | null = null;
  private _unsubStore: (() => void) | null = null;
  private _unbindBackdropGuard: (() => void) | null = null;
  private _eventsAc = new AbortController();
  readonly el: HTMLElement;
  private openState = false;
  private destroyed = false;
  private catalog: ImportFormatsCatalog | null = null;
  private unitPresets = new Map<UnitPresetId, UnitConversionSpec>();
  private activeSource: ActiveSourcePayload = { kind: 'demo', demo_id: 'swift_eagle' };
  private report: ImportInspectionReport | null = null;
  private reportSource: ActiveSourcePayload | null = null;
  private currentMapping: SchemaMapping = {};
  private currentUnits: UnitConversionSpec | null = null;
  private busy = false;
  private loadingSnapshot = false;
  private inspectReqSeq = 0;
  private inspectAbortCtrl: AbortController | null = null;
  private loadReqSeq = 0;
  private loadAbortCtrl: AbortController | null = null;
  private catalogReqSeq = 0;
  private catalogAbortCtrl: AbortController | null = null;
  private columnarReqSeq = 0;
  private columnarAbortCtrl: AbortController | null = null;
  private exportReqSeq = 0;
  private exportAbortCtrl: AbortController | null = null;
  private uploadReadSeq = 0;
  private histRafId: number | null = null;

  private demoRowEl!: HTMLElement;
  private pathInputEl!: HTMLInputElement;
  private fileInputEl!: HTMLInputElement;
  private dropZoneEl!: HTMLElement;
  private formatBadgeEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private presetSelectEl!: HTMLSelectElement;
  private lengthUnitEl!: HTMLSelectElement;
  private massUnitEl!: HTMLSelectElement;
  private velocityUnitEl!: HTMLSelectElement;
  private densityUnitEl!: HTMLSelectElement;
  private thermalUnitEl!: HTMLSelectElement;
  private metUnitEl!: HTMLSelectElement;
  private bfieldUnitEl!: HTMLSelectElement;
  private scaleFactorEl!: HTMLInputElement;
  private hubbleEl!: HTMLInputElement;
  private comovingAEl!: HTMLInputElement;
  private littleHEl!: HTMLInputElement;
  private mappingBodyEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private histCanvasEl!: HTMLCanvasElement;
  private metaBoxEl!: HTMLElement;
  private warningsEl!: HTMLElement;
  private loadBtnEl!: HTMLButtonElement;
  private resetBtnEl!: HTMLButtonElement;
  private exportArrowBtnEl!: HTMLButtonElement;
  private unitsNoteEl!: HTMLElement;

  constructor(private callbacks: UniversalImporterModalCallbacks = {}) {
    this.el = document.createElement('div');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.className = 'modal-backdrop uimp-backdrop';
    this.renderShell();
    this.bindEvents();

    this._unsubStore = store.subscribe((_state, changed) => {
      if (changed.has('theme') && this.openState && !this.destroyed && this.report) {
        this.scheduleDrawHistograms();
      }
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  private cancelHistRaf(): void {
    if (this.histRafId !== null && this.histRafId !== undefined) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.histRafId);
      }
      this.histRafId = null;
    }
  }

  private scheduleDrawHistograms(): void {
    this.cancelHistRaf();
    if (this.destroyed || this.openState === false || typeof requestAnimationFrame !== 'function') return;
    this.histRafId = requestAnimationFrame(() => {
      this.histRafId = null;
      if (this.destroyed || this.openState === false) return;
      this.drawHistograms();
    });
  }

  private abortPendingRequests(): void {
    this.inspectAbortCtrl?.abort();
    this.inspectAbortCtrl = null;
    this.inspectReqSeq = (this.inspectReqSeq ?? 0) + 1;

    this.loadAbortCtrl?.abort();
    this.loadAbortCtrl = null;
    this.loadReqSeq = (this.loadReqSeq ?? 0) + 1;

    this.catalogAbortCtrl?.abort();
    this.catalogAbortCtrl = null;
    this.catalogReqSeq = (this.catalogReqSeq ?? 0) + 1;

    this.columnarAbortCtrl?.abort();
    this.columnarAbortCtrl = null;
    this.columnarReqSeq = (this.columnarReqSeq ?? 0) + 1;

    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.exportReqSeq = (this.exportReqSeq ?? 0) + 1;

    this.uploadReadSeq = (this.uploadReadSeq ?? 0) + 1;
    this.cancelHistRaf();

    this.busy = false;
    this.loadingSnapshot = false;
    if (this.loadBtnEl) {
      this.loadBtnEl.disabled = !this.hasValidReportForActiveSource();
      this.loadBtnEl.textContent = 'Load into 3D';
      this.loadBtnEl.setAttribute?.('aria-busy', 'false');
    }
    if (this.exportArrowBtnEl) {
      this.exportArrowBtnEl.disabled = false;
      this.exportArrowBtnEl.textContent = 'Export Arrow IPC';
      this.exportArrowBtnEl.setAttribute?.('aria-busy', 'false');
    }
  }

  private openModalShell(): void {
    if (this.destroyed) return;
    this.uploadReadSeq = (this.uploadReadSeq ?? 0) + 1;
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    this.openState = true;
    this.el.classList.add('open');
    uisfx.play('popover-open');
  }

  open(initialDemoId?: string): void {
    if (this.destroyed) return;
    this.openModalShell();
    if (initialDemoId) {
      this.activeSource = { kind: 'demo', demo_id: initialDemoId };
      this.syncActiveDemoPills();
    }
    void this.ensureCatalogAndInspect();
  }

  openWithFile(file: File): void {
    if (this.destroyed) return;
    this.openModalShell();
    void this.ensureCatalog();
    void this.handleUploadedFile(file);
  }

  openWithPath(path: string): void {
    if (this.destroyed) return;
    this.openModalShell();
    const check = validateLocalImportPath(path);
    if (this.pathInputEl) {
      this.pathInputEl.value = check.error ? '' : check.path;
    }
    if (check.error) {
      this.setStatus(check.error, true);
      this.pathInputEl?.focus();
      void this.ensureCatalog();
      return;
    }
    this.activeSource = { kind: 'path', path: check.path };
    this.syncActiveDemoPills();
    void this.ensureCatalogAndInspect();
  }

  close(opts?: { silent?: boolean }): void {
    this.abortPendingRequests();
    this.dropZoneEl?.classList.remove('is-dragover');
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    if (!opts?.silent) uisfx.play('popover-close');
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="modal-card uimp-card" role="dialog" aria-modal="true" aria-labelledby="uimp-title">
        <div class="uimp-header">
          <div class="uimp-title-group">
            <span class="uimp-icon">${iconSvg('folder-layers', 16)}</span>
            <div>
              <h2 id="uimp-title" class="uimp-title">Import Simulation from Other Codes</h2>
              <p class="uimp-subtitle">Pure-Rust format fingerprinting, unit conversion &amp; live schema mapping into 3D</p>
            </div>
          </div>
          <div class="uimp-header-right">
            <span class="uimp-format-badge" data-slot="format-badge">Auto-Detect Ready</span>
            <button type="button" class="icon-btn uimp-close-btn" data-action="close" aria-label="Close Universal Importer">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="uimp-source-bar">
          <div class="uimp-demo-section">
            <span class="uimp-section-label">1-Click Multi-Code Demos</span>
            <div class="uimp-demo-pills" data-slot="demo-pills"></div>
          </div>

          <div class="uimp-input-row">
            <div class="uimp-drop-zone" data-slot="drop-zone" tabindex="0" role="button" aria-label="Drop or select simulation file">
              <input type="file" class="uimp-file-input" data-slot="file-input" accept="${[...BINARY_UPLOAD_EXTS, ...TEXT_UPLOAD_EXTS].join(',')}" hidden />
              <span class="uimp-drop-icon">${iconSvg('file', 14)}</span>
              <span class="uimp-drop-text">Drop file or click to browse (.tipsy, info_*.txt, .enzo, .ecsv, .csv, .tsv, .json)</span>
            </div>
            <div class="uimp-path-wrap">
              <input type="text" class="uimp-path-input" data-slot="path-input" aria-label="Local snapshot or parameter file path" placeholder="/path/to/snapshot or info_00042.txt or halo.tipsy" spellcheck="false" autocomplete="off" />
              <button type="button" class="uimp-btn uimp-btn-secondary" data-action="inspect-path">Inspect Path</button>
            </div>
          </div>
        </div>

        <div class="uimp-body">
          <section class="uimp-col uimp-col-mapper" aria-label="Live Schema and Unit Mapper">
            <div class="uimp-panel-head">
              <span class="uimp-panel-title">Live Schema &amp; Physical Unit Mapper</span>
              <span class="uimp-panel-hint">Edits live-update diagnostics</span>
            </div>

            <div class="uimp-units-grid">
              <p class="uimp-units-note" data-slot="units-note" hidden>Native snapshot: already in physical units.</p>
              <label class="uimp-field uimp-field-wide">
                <span>Unit System Preset</span>
                <select class="uimp-select" data-slot="unit-preset">
                  <option value="swift">SWIFT (Mpc, 1e10 Msun, km/s, u)</option>
                  <option value="gadget4">Gadget-4 / AREPO (ckpc/h, 1e10 Msun/h, km/s, u)</option>
                  <option value="ramses">RAMSES Code Units (unit_l, unit_d, unit_t)</option>
                  <option value="enzo">Enzo Code Units (LengthUnits, DensityUnits, TimeUnits)</option>
                  <option value="tipsy">Tipsy / ChaNGa (kpc, M☉, km s⁻¹, g cm⁻³, K)</option>
                  <option value="astro_kpc_msun_kms">Astro (kpc, M☉, km s⁻¹, cm⁻³, K)</option>
                  <option value="cgs">CGS (cm, g, cm s⁻¹, g cm⁻³, K)</option>
                </select>
              </label>

              <label class="uimp-field">
                <span>Length Unit</span>
                <select class="uimp-select" data-slot="length-unit">
                  <option value="kpc">kpc</option>
                  <option value="mpc">Mpc</option>
                  <option value="pc">pc</option>
                  <option value="cm">cm</option>
                  <option value="code_unit">Code Unit (U_L)</option>
                </select>
              </label>

              <label class="uimp-field">
                <span>Mass Unit</span>
                <select class="uimp-select" data-slot="mass-unit">
                  <option value="msun">M☉</option>
                  <option value="msun1e10">10¹⁰ M☉</option>
                  <option value="gram">g</option>
                  <option value="code_unit">Code Unit (U_M)</option>
                </select>
              </label>

              <label class="uimp-field">
                <span>Velocity Unit</span>
                <select class="uimp-select" data-slot="velocity-unit">
                  <option value="km_per_s">km s⁻¹</option>
                  <option value="cm_per_s">cm s⁻¹</option>
                  <option value="code_unit">Code Unit (U_v)</option>
                </select>
              </label>

              <label class="uimp-field">
                <span>Density Unit</span>
                <select class="uimp-select" data-slot="density-unit">
                  <option value="nh_cm3">nₕ [cm⁻³]</option>
                  <option value="g_per_cm3">ρ [g cm⁻³]</option>
                  <option value="msun_per_kpc3">M☉ kpc⁻³</option>
                  <option value="msun1e10_per_kpc3">10¹⁰ M☉ kpc⁻³</option>
                  <option value="code_unit">Code Unit (U_rho)</option>
                </select>
              </label>

              <label class="uimp-field">
                <span>Thermal Unit</span>
                <select class="uimp-select" data-slot="thermal-unit">
                  <option value="kelvin">Temperature [K]</option>
                  <option value="electron_volt">Energy [eV]</option>
                  <option value="specific_internal_energy_kms2">u [(km/s)^2]</option>
                  <option value="specific_internal_energy_cgs">u [erg/g]</option>
                  <option value="code_unit">Code u (U_v^2)</option>
                </select>
              </label>

              <label class="uimp-field">
                <span>Metallicity</span>
                <select class="uimp-select" data-slot="met-unit">
                  <option value="z_solar">Z / Z☉</option>
                  <option value="mass_fraction">Mass Fraction</option>
                  <option value="log_z_solar">log₁₀(Z / Z☉)</option>
                </select>
              </label>

              <label class="uimp-field">
                <span>B-Field Unit</span>
                <select class="uimp-select" data-slot="bfield-unit">
                  <option value="micro_gauss">μG</option>
                  <option value="gauss">G</option>
                  <option value="code_unit">Code Unit</option>
                </select>
              </label>

              <label class="uimp-field uimp-field-num">
                <span>Scale a</span>
                <input type="number" step="0.01" min="0.01" max="2" class="uimp-num-input" data-slot="scale-a" value="1.00" />
              </label>

              <label class="uimp-field uimp-field-num">
                <span>Hubble h</span>
                <input type="number" step="0.001" min="0.1" max="1.5" class="uimp-num-input" data-slot="hubble-h" value="0.6774" />
              </label>

              <div class="uimp-checks-row">
                <label class="uimp-check"><input type="checkbox" data-slot="comoving-a" /><span>Comoving a scaling</span></label>
                <label class="uimp-check"><input type="checkbox" data-slot="little-h" /><span>Little-h (h<sup>−1</sup>) scaling</span></label>
              </div>
            </div>

            <div class="uimp-table-wrap">
              <table class="uimp-table">
                <thead>
                  <tr>
                    <th>Canonical Field</th>
                    <th>Source Column / Dataset</th>
                    <th>Source Range &amp; Unit</th>
                  </tr>
                </thead>
                <tbody data-slot="mapping-tbody"></tbody>
              </table>
            </div>
          </section>

          <section class="uimp-col uimp-col-diag" aria-label="Pre-Load Diagnostics and Phase Histograms">
            <div class="uimp-panel-head">
              <span class="uimp-panel-title">Pre-Load Diagnostics &amp; Phase Sanity Check</span>
              <span class="uimp-panel-hint">Physical CGS / kpc preview</span>
            </div>

            <div class="uimp-kpi-strip" data-slot="kpi-strip"></div>

            <div class="uimp-hist-box">
              <canvas role="img" class="uimp-hist-canvas" data-slot="hist-canvas" aria-label="Universal Importer histogram plot"></canvas>
            </div>

            <div class="uimp-meta-box" data-slot="meta-box"></div>

            <div class="uimp-warnings-box" data-slot="warnings-box"></div>
          </section>
        </div>

        <div class="uimp-footer">
          <div class="uimp-status" data-slot="status" role="status" aria-live="polite">Ready to inspect multi-code simulation snapshots.</div>
          <div class="uimp-footer-actions">
            <button type="button" class="uimp-btn uimp-btn-secondary" data-action="export-columnar" data-tooltip="Export active loaded snapshot as CGSARROW Arrow IPC stream">Export Arrow IPC</button>
            <button type="button" class="uimp-btn uimp-btn-secondary" data-action="reset-map">Reset Auto-Map</button>
            <button type="button" class="uimp-btn uimp-btn-primary" data-action="load-studio">Load into 3D</button>
          </div>
        </div>
      </div>
    `;

    this.demoRowEl = this.el.querySelector('[data-slot="demo-pills"]')!;
    this.pathInputEl = this.el.querySelector('[data-slot="path-input"]')!;
    this.fileInputEl = this.el.querySelector('[data-slot="file-input"]')!;
    this.dropZoneEl = this.el.querySelector('[data-slot="drop-zone"]')!;
    this.formatBadgeEl = this.el.querySelector('[data-slot="format-badge"]')!;
    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelectEl = this.el.querySelector('[data-slot="unit-preset"]')!;
    this.lengthUnitEl = this.el.querySelector('[data-slot="length-unit"]')!;
    this.massUnitEl = this.el.querySelector('[data-slot="mass-unit"]')!;
    this.velocityUnitEl = this.el.querySelector('[data-slot="velocity-unit"]')!;
    this.densityUnitEl = this.el.querySelector('[data-slot="density-unit"]')!;
    this.thermalUnitEl = this.el.querySelector('[data-slot="thermal-unit"]')!;
    this.metUnitEl = this.el.querySelector('[data-slot="met-unit"]')!;
    this.bfieldUnitEl = this.el.querySelector('[data-slot="bfield-unit"]')!;
    this.scaleFactorEl = this.el.querySelector('[data-slot="scale-a"]')!;
    this.hubbleEl = this.el.querySelector('[data-slot="hubble-h"]')!;
    this.comovingAEl = this.el.querySelector('[data-slot="comoving-a"]')!;
    this.littleHEl = this.el.querySelector('[data-slot="little-h"]')!;
    this.mappingBodyEl = this.el.querySelector('[data-slot="mapping-tbody"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.histCanvasEl = this.el.querySelector('[data-slot="hist-canvas"]')!;
    this.metaBoxEl = this.el.querySelector('[data-slot="meta-box"]')!;
    this.warningsEl = this.el.querySelector('[data-slot="warnings-box"]')!;
    this.loadBtnEl = this.el.querySelector('[data-action="load-studio"]')!;
    this.resetBtnEl = this.el.querySelector('[data-action="reset-map"]')!;
    this.exportArrowBtnEl = this.el.querySelector('[data-action="export-columnar"]')!;
    this.unitsNoteEl = this.el.querySelector('[data-slot="units-note"]')!;

    this.renderDemoPills(FALLBACK_DEMOS);
  }

  private bindEvents(): void {
    const { signal } = this._eventsAc;

    this._unbindBackdropGuard = bindBackdropClickGuard(this.el, () => this.close());

    this.el
      .querySelector('[data-action="close"]')
      ?.addEventListener('click', () => this.close(), { signal });

    const inspectEnteredPath = (): void => {
      if (this.destroyed) return;
      this.uploadReadSeq = (this.uploadReadSeq ?? 0) + 1;
      const check = validateLocalImportPath(this.pathInputEl.value);
      if (check.error) {
        this.setStatus(check.error, true);
        this.pathInputEl.focus();
        return;
      }
      uisfx.play('click');
      this.activeSource = { kind: 'path', path: check.path };
      this.syncActiveDemoPills();
      void this.runInspect(false);
    };

    this.el
      .querySelector('[data-action="inspect-path"]')
      ?.addEventListener('click', inspectEnteredPath, { signal });

    this.pathInputEl.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          inspectEnteredPath();
        }
      },
      { signal },
    );

    this.demoRowEl.addEventListener(
      'click',
      (e) => {
        const btn = (e.target as Element | null)?.closest<HTMLButtonElement>('[data-demo-id]');
        if (!btn || !btn.dataset.demoId) return;
        uisfx.play('select');
        this.uploadReadSeq = (this.uploadReadSeq ?? 0) + 1;
        this.activeSource = { kind: 'demo', demo_id: btn.dataset.demoId };
        this.syncActiveDemoPills();
        void this.runInspect(false);
      },
      { signal },
    );

    this.mappingBodyEl.addEventListener(
      'change',
      (e) => {
        if (this.destroyed) return;
        const sel = (e.target as Element | null)?.closest<HTMLSelectElement>('[data-map-key]');
        if (!sel || !sel.dataset.mapKey) return;
        const key = sel.dataset.mapKey as keyof SchemaMapping;
        const nextVal = sel.value ? sel.value : null;
        this.currentMapping = {
          ...this.currentMapping,
          [key]: nextVal,
        };
        if (
          key === 'temperature' &&
          nextVal &&
          this.currentUnits &&
          (this.currentUnits.preset === 'gadget4' || this.currentUnits.preset === 'swift')
        ) {
          const leaf = (nextVal.split('/').pop() ?? nextVal).toLowerCase();
          if (leaf.includes('temperature')) {
            this.currentUnits = { ...this.currentUnits, thermal_unit: 'kelvin' };
            this.thermalUnitEl.value = 'kelvin';
          } else if (leaf.includes('internalenerg')) {
            this.currentUnits = { ...this.currentUnits, thermal_unit: 'code_unit' };
            this.thermalUnitEl.value = 'code_unit';
          }
        }
        void this.runInspect(true);
      },
      { signal },
    );

    this.dropZoneEl.addEventListener('click', () => this.fileInputEl.click(), { signal });
    this.dropZoneEl.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.fileInputEl.click();
        }
      },
      { signal },
    );
    this.dropZoneEl.addEventListener(
      'dragover',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.dropZoneEl.classList.add('is-dragover');
      },
      { signal },
    );
    this.dropZoneEl.addEventListener(
      'dragleave',
      (e) => {
        if (!e.relatedTarget || !this.dropZoneEl.contains(e.relatedTarget as Node)) {
          this.dropZoneEl.classList.remove('is-dragover');
        }
      },
      { signal },
    );
    this.dropZoneEl.addEventListener(
      'drop',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.dropZoneEl.classList.remove('is-dragover');
        void this.handleDroppedTransfer(e.dataTransfer);
      },
      { signal },
    );
    this.fileInputEl.addEventListener(
      'change',
      () => {
        const files = Array.from(this.fileInputEl.files ?? []);
        this.fileInputEl.value = '';
        if (files.length > 0) {
          void this.handleFileSelection(files, [], { fromFileInput: true });
        }
      },
      { signal },
    );

    this.presetSelectEl.addEventListener(
      'change',
      () => {
        if (this.destroyed) return;
        const presetId = this.presetSelectEl.value as UnitPresetId;
        const presetSpec = this.unitPresets.get(presetId);
        if (presetSpec) {
          this.currentUnits = { ...presetSpec };
          this.syncUnitInputsFromSpec(this.currentUnits);
          uisfx.play('select');
          void this.runInspect(true);
        }
      },
      { signal },
    );

    const onUnitFieldChange = () => {
      if (this.destroyed || !this.currentUnits) return;
      const aRaw = Number(this.scaleFactorEl.value);
      const hRaw = Number(this.hubbleEl.value);
      this.currentUnits = {
        ...this.currentUnits,
        length_unit: this.lengthUnitEl.value as UnitConversionSpec['length_unit'],
        mass_unit: this.massUnitEl.value as UnitConversionSpec['mass_unit'],
        velocity_unit: this.velocityUnitEl.value as UnitConversionSpec['velocity_unit'],
        density_unit: this.densityUnitEl.value as UnitConversionSpec['density_unit'],
        thermal_unit: this.thermalUnitEl.value as UnitConversionSpec['thermal_unit'],
        metallicity_unit: this.metUnitEl.value as UnitConversionSpec['metallicity_unit'],
        bfield_unit: this.bfieldUnitEl.value as UnitConversionSpec['bfield_unit'],
        scale_factor_a: Number.isFinite(aRaw) && aRaw > 0 ? Math.min(2, Math.max(0.01, aRaw)) : 1.0,
        hubble_h: Number.isFinite(hRaw) && hRaw > 0 ? Math.min(1.5, Math.max(0.1, hRaw)) : 0.6774,
        comoving_a_scaling: this.comovingAEl.checked,
        little_h_scaling: this.littleHEl.checked,
      };
      void this.runInspect(true);
    };

    for (const el of [
      this.lengthUnitEl,
      this.massUnitEl,
      this.velocityUnitEl,
      this.densityUnitEl,
      this.thermalUnitEl,
      this.metUnitEl,
      this.bfieldUnitEl,
      this.scaleFactorEl,
      this.hubbleEl,
      this.comovingAEl,
      this.littleHEl,
    ]) {
      el.addEventListener('change', onUnitFieldChange, { signal });
    }

    this.exportArrowBtnEl.addEventListener(
      'click',
      () => {
        uisfx.play('click');
        void this.exportColumnarArrow();
      },
      { signal },
    );

    this.resetBtnEl.addEventListener(
      'click',
      () => {
        uisfx.play('click');
        this.uploadReadSeq = (this.uploadReadSeq ?? 0) + 1;
        void this.runInspect(false);
      },
      { signal },
    );

    this.loadBtnEl.addEventListener(
      'click',
      () => {
        void this.loadIntoStudio();
      },
      { signal },
    );
  }

  private renderDemoPills(demos: DemoFixtureInfo[]): void {
    this.demoRowEl.innerHTML = demos
      .map(
        (d) => `
          <button
            type="button"
            class="uimp-demo-pill"
            data-demo-id="${escapeHtml(d.id)}"
            data-tooltip="${escapeHtml(d.subtitle)}"
          >
            <span class="uimp-demo-code">${escapeHtml(d.code)}</span>
            <span class="uimp-demo-name">${escapeHtml(d.title)}</span>
          </button>
        `,
      )
      .join('');

    this.syncActiveDemoPills();
  }

  private syncActiveDemoPills(): void {
    const activeId = this.activeSource.kind === 'demo' ? this.activeSource.demo_id : null;
    this.demoRowEl.querySelectorAll<HTMLButtonElement>('[data-demo-id]').forEach((btn) => {
      const isActive = btn.dataset.demoId === activeId;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });
  }

  private async ensureCatalog(): Promise<void> {
    if (this.catalog || this.destroyed) return;
    this.catalogAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.catalogAbortCtrl = ctrl;
    const seq = (this.catalogReqSeq = (this.catalogReqSeq ?? 0) + 1);
    try {
      const res = await fetch(`${API_BASE}/api/import/formats`, { signal: ctrl.signal });
      if (this.destroyed || seq !== this.catalogReqSeq || ctrl.signal.aborted) return;
      if (res.ok) {
        const cat = (await res.json().catch(() => null)) as unknown;
        if (this.destroyed || seq !== this.catalogReqSeq || ctrl.signal.aborted) return;
        if (!isValidCatalog(cat)) return;
        this.catalog = cat;
        this.unitPresets.clear();
        for (const up of cat.unit_presets) {
          this.unitPresets.set(up.preset, up.spec);
        }
        if (cat.demo_fixtures.length > 0) {
          this.renderDemoPills(cat.demo_fixtures);
        }
      }
    } catch {
      // Fallback demo list already rendered (or request aborted on close/destroy)
    } finally {
      if (seq === this.catalogReqSeq && this.catalogAbortCtrl === ctrl) {
        this.catalogAbortCtrl = null;
      }
    }
  }

  private async ensureCatalogAndInspect(): Promise<void> {
    await this.ensureCatalog();
    if (this.destroyed || !this.openState) return;
    await this.runInspect(false);
  }

  private async handleDroppedTransfer(dt: DataTransfer | null | undefined): Promise<void> {
    if (this.destroyed || this.openState === false) return;
    const files = Array.from(dt?.files ?? []);
    const items = Array.from(dt?.items ?? []) as DropItemWithFile[];
    if (files.length === 0) {
      this.uploadReadSeq = (this.uploadReadSeq ?? 0) + 1;
      const folderNames: string[] = [];
      for (const item of items) {
        if (!item || (item.kind !== undefined && item.kind !== 'file')) continue;
        if (typeof item.webkitGetAsEntry === 'function') {
          try {
            const entry = item.webkitGetAsEntry();
            if (entry?.isDirectory) {
              folderNames.push(entry.name?.trim() || 'folder');
            }
          } catch {
            // Ignore DataTransfer entry errors
          }
        }
      }
      if (folderNames.length > 0) {
        const msg =
          folderNames.length === 1
            ? `Folder "${folderNames[0]}" cannot be uploaded directly in the browser. Enter its local path above instead.`
            : `Folders (${formatFileList(folderNames)}) cannot be uploaded directly in the browser. Enter a local path above instead.`;
        this.setStatus(msg, true);
        this.pathInputEl?.focus();
        return;
      }
      this.setStatus('No file detected in drop. Drop a simulation file or enter a local path above.', true);
      return;
    }
    await this.handleFileSelection(files, items);
  }

  private async handleFileSelection(
    files: File[],
    items: Array<DropItemWithFile | null>,
    opts: { fromFileInput?: boolean } = {},
  ): Promise<void> {
    if (this.destroyed || this.openState === false) return;
    this.uploadReadSeq = (this.uploadReadSeq ?? 0) + 1;
    if (files.length === 0) {
      this.setStatus('No file selected.', true);
      return;
    }

    const fileItems = items.filter(
      (item): item is DropItemWithFile =>
        Boolean(item) && (item!.kind === undefined || item!.kind === 'file'),
    );

    const matchedItemByFileIdx = new Map<number, DropItemWithFile>();
    const matchedFileIndices = new Set<number>();
    const pairedItems = new Set<DropItemWithFile>();
    const itemEntries = new Map<
      DropItemWithFile,
      { isDirectory?: boolean; isFile?: boolean; name?: string } | null
    >();

    const readEntry = (item: DropItemWithFile) => {
      if (itemEntries.has(item)) return itemEntries.get(item) ?? null;
      let entry: { isDirectory?: boolean; isFile?: boolean; name?: string } | null = null;
      if (typeof item.webkitGetAsEntry === 'function') {
        try {
          entry = item.webkitGetAsEntry() ?? null;
        } catch {
          entry = null;
        }
      }
      itemEntries.set(item, entry);
      return entry;
    };

    // Match dt.items to dt.files by File identity/metadata first, never raw positional index,
    // because dt.items may include non-file string items or omitted directory entries.
    for (const item of fileItems) {
      let itemFile: File | null = null;
      if (typeof item.getAsFile === 'function') {
        try {
          itemFile = item.getAsFile() ?? null;
        } catch {
          itemFile = null;
        }
      }
      if (!itemFile) continue;
      let idx = files.findIndex((f, i) => !matchedFileIndices.has(i) && f === itemFile);
      if (idx === -1) {
        idx = files.findIndex(
          (f, i) =>
            !matchedFileIndices.has(i) &&
            f.name === itemFile!.name &&
            f.size === itemFile!.size &&
            f.type === itemFile!.type,
        );
      }
      if (idx !== -1) {
        matchedFileIndices.add(idx);
        matchedItemByFileIdx.set(idx, item);
        pairedItems.add(item);
      }
    }

    const omittedDirectories: string[] = [];
    for (const item of fileItems) {
      if (pairedItems.has(item)) continue;
      const entry = readEntry(item);
      const entryName = entry?.name?.trim();
      if (entry?.isDirectory) {
        let idx = -1;
        if (entryName) {
          idx = files.findIndex(
            (f, i) =>
              !matchedFileIndices.has(i) && f.name === entryName && f.size === 0 && (f.type ?? '') === '',
          );
          if (idx === -1) {
            idx = files.findIndex((f, i) => !matchedFileIndices.has(i) && f.name === entryName);
          }
        }
        if (idx !== -1) {
          matchedFileIndices.add(idx);
          matchedItemByFileIdx.set(idx, item);
        } else {
          omittedDirectories.push(entryName || 'folder');
        }
        pairedItems.add(item);
        continue;
      }
      if (entryName) {
        const idx = files.findIndex((f, i) => !matchedFileIndices.has(i) && f.name === entryName);
        if (idx !== -1) {
          matchedFileIndices.add(idx);
          matchedItemByFileIdx.set(idx, item);
          pairedItems.add(item);
        }
      }
    }

    const folders: string[] = omittedDirectories.slice();
    const nativeFiles: File[] = [];
    const unsupportedFiles: File[] = [];
    const uploadCandidates: Array<{ file: File; item: DropItemWithFile | null; knownNonDirectory: boolean }> = [];

    files.forEach((file, idx) => {
      const item = matchedItemByFileIdx.get(idx) ?? null;
      const entry = item ? readEntry(item) : null;
      const knownNonDirectory = Boolean(
        opts.fromFileInput || (entry && entry.isDirectory === false),
      );
      if (!knownNonDirectory && isBrowserDirectoryEntry(file, item)) {
        folders.push(file.name || 'folder');
        return;
      }
      const kind = classifyUploadFilename(file.name);
      if (kind === 'native') {
        nativeFiles.push(file);
      } else if (kind === 'unsupported') {
        unsupportedFiles.push(file);
      } else {
        uploadCandidates.push({ file, item, knownNonDirectory });
      }
    });

    if (uploadCandidates.length === 0) {
      if (nativeFiles.length > 0) {
        if (nativeFiles.length === 1 && folders.length === 0 && unsupportedFiles.length === 0) {
          this.setStatus(
            `${nativeFiles[0].name} is a native binary snapshot (local path required). Enter its path to inspect it.`,
            true,
          );
        } else {
          const nativeNames = formatFileList(nativeFiles.map((f) => f.name));
          const verb = nativeFiles.length === 1 ? 'requires' : 'require';
          const skippedOthers = [
            ...folders.map((d) => `${d}/`),
            ...unsupportedFiles.map((f) => f.name || '(unnamed)'),
          ];
          const suffix =
            skippedOthers.length > 0
              ? ` (skipped ${skippedOthers.length} folder or unsupported item(s): ${formatFileList(skippedOthers)})`
              : '';
          this.setStatus(
            `${nativeNames} ${verb} a local file path. Enter the path above to inspect${suffix}.`,
            true,
          );
        }
        this.pathInputEl?.focus();
        return;
      }
      if (folders.length > 0) {
        const msg =
          folders.length === 1 && unsupportedFiles.length === 0
            ? `Folder "${folders[0]}" cannot be uploaded directly in the browser. Enter its local path above instead.`
            : `Folders (${formatFileList(folders)}) cannot be uploaded directly in the browser. Enter a local path above instead.`;
        this.setStatus(msg, true);
        this.pathInputEl?.focus();
        return;
      }
      const unsupportedNames = formatFileList(unsupportedFiles.map((f) => f.name || '(unnamed)'));
      this.setStatus(
        unsupportedFiles.length === 1
          ? `Unsupported file "${unsupportedNames}". Supported uploads: ${SUPPORTED_UPLOAD_HINT}, or enter a local path.`
          : `Unsupported file types (${unsupportedNames}). Universal Importer inspects one supported file (${SUPPORTED_UPLOAD_HINT}) at a time.`,
        true,
      );
      return;
    }

    const primary = uploadCandidates[0];
    const skippedLabels: string[] = [];
    for (const extra of uploadCandidates.slice(1)) skippedLabels.push(extra.file.name);
    for (const dir of folders) skippedLabels.push(`${dir}/`);
    for (const nf of nativeFiles) skippedLabels.push(nf.name);
    for (const uf of unsupportedFiles) skippedLabels.push(uf.name);

    const skippedNote =
      skippedLabels.length > 0
        ? `skipped ${skippedLabels.length} other dropped item(s): ${formatFileList(skippedLabels)}`
        : undefined;

    await this.handleUploadedFile(primary.file, {
      skippedNote,
      item: primary.item,
      knownNonDirectory: primary.knownNonDirectory,
    });
  }

  private async handleUploadedFile(
    file: File,
    opts: {
      skippedNote?: string;
      item?: DropItemWithFile | null;
      knownNonDirectory?: boolean;
    } = {},
  ): Promise<void> {
    if (this.destroyed || this.openState === false) return;
    const uploadSeq = (this.uploadReadSeq = (this.uploadReadSeq ?? 0) + 1);
    const isStillCurrent = () =>
      !this.destroyed && this.openState !== false && uploadSeq === this.uploadReadSeq;

    if (!file || typeof file.name !== 'string' || !file.name.trim()) {
      this.setStatus('Selected file has no filename.', true);
      return;
    }
    if (!opts.knownNonDirectory && isBrowserDirectoryEntry(file, opts.item ?? null)) {
      this.setStatus(
        `Folder "${file.name}" cannot be uploaded directly in the browser. Enter its local path above instead.`,
        true,
      );
      this.pathInputEl?.focus();
      return;
    }
    const kind = classifyUploadFilename(file.name);
    if (kind === 'native') {
      this.setStatus(
        `${file.name} is a native binary snapshot (local path required). Enter its path to inspect it.`,
        true,
      );
      this.pathInputEl?.focus();
      return;
    }
    if (kind === 'unsupported') {
      this.setStatus(
        `Unsupported file "${file.name}". Supported uploads: ${SUPPORTED_UPLOAD_HINT}, or enter a local path.`,
        true,
      );
      return;
    }
    if (typeof file.size !== 'number' || !Number.isFinite(file.size) || file.size < 0) {
      this.setStatus(`File "${file.name}" reported an invalid size and cannot be uploaded.`, true);
      return;
    }
    if (file.size === 0) {
      this.setStatus(`File "${file.name}" is empty (0 bytes) and cannot be inspected.`, true);
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      this.setStatus(UPLOAD_TOO_LARGE_MSG, true);
      return;
    }

    const lower = file.name.toLowerCase();
    const skippedNote = opts.skippedNote;

    try {
      let nextSource: ActiveSourcePayload;
      let columnarB64: string | null = null;
      if (kind === 'binary') {
        const buf = await file.arrayBuffer();
        if (!isStillCurrent()) return;
        const bytes = new Uint8Array(buf);
        if (bytes.byteLength === 0) {
          this.setStatus(`File "${file.name}" is empty (0 bytes) and cannot be inspected.`, true);
          return;
        }
        if (bytes.byteLength > MAX_UPLOAD_BYTES) {
          this.setStatus(UPLOAD_TOO_LARGE_MSG, true);
          return;
        }
        if ((lower.endsWith('.tipsy') || lower.endsWith('.std')) && bytes.byteLength < TIPSY_MIN_HEADER_BYTES) {
          this.setStatus(
            `File "${file.name}" is truncated (${bytes.byteLength} bytes; Tipsy binary requires at least ${TIPSY_MIN_HEADER_BYTES}-byte header).`,
            true,
          );
          return;
        }
        const b64 = uint8ToBase64(bytes);
        nextSource = { kind: 'binary', filename: file.name, content_base64: b64 };
        if (COLUMNAR_EXTS.some((ext) => lower.endsWith(ext))) {
          columnarB64 = b64;
        }
      } else {
        const text = await file.text();
        if (!isStillCurrent()) return;
        if (text.trim().length === 0) {
          this.setStatus(`File "${file.name}" is empty or contains only whitespace.`, true);
          return;
        }
        if (text.includes('\0')) {
          this.setStatus(
            `File "${file.name}" contains binary NUL bytes and cannot be parsed as text.`,
            true,
          );
          return;
        }
        const byteLen =
          typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).byteLength : text.length;
        if (byteLen > MAX_UPLOAD_BYTES) {
          this.setStatus(UPLOAD_TOO_LARGE_MSG, true);
          return;
        }
        if (lower.endsWith('.json')) {
          try {
            JSON.parse(text);
          } catch (jsonErr) {
            this.setStatus(
              `Invalid JSON in "${file.name}": ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`,
              true,
            );
            return;
          }
        }
        nextSource = { kind: 'text', filename: file.name, content_text: text };
      }

      this.activeSource = nextSource;
      this.syncActiveDemoPills();
      this.setStatus(
        skippedNote
          ? `Inspecting ${file.name} (${skippedNote})...`
          : `Inspecting uploaded file: ${file.name}...`,
        false,
      );
      if (columnarB64 !== null) {
        void this.inspectColumnarMetadata(columnarB64, file.name, skippedNote);
      }
      await this.runInspect(false, skippedNote);
    } catch (err) {
      if (!isStillCurrent()) return;
      this.setStatus(`Failed reading file: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  private isSameSource(a: ActiveSourcePayload | null, b: ActiveSourcePayload): boolean {
    if (!a || a.kind !== b.kind) return false;
    switch (a.kind) {
      case 'demo':
        return b.kind === 'demo' && a.demo_id === b.demo_id;
      case 'path':
        return b.kind === 'path' && a.path === b.path;
      case 'text':
        return b.kind === 'text' && a.filename === b.filename && a.content_text === b.content_text;
      case 'binary':
        return b.kind === 'binary' && a.filename === b.filename && a.content_base64 === b.content_base64;
    }
  }

  private hasValidReportForActiveSource(): boolean {
    return (
      this.report !== null &&
      this.isSameSource(this.reportSource, this.activeSource) &&
      this.requiredFieldsMapped()
    );
  }

  /** Load refuses placeholder values, so every REQ row must point at a column. */
  private requiredFieldsMapped(): boolean {
    return MAPPING_FIELDS.every((f) => !f.required || Boolean(this.currentMapping[f.key]));
  }

  private applyUnitsLock(locked: boolean): void {
    for (const el of [
      this.presetSelectEl,
      this.lengthUnitEl,
      this.massUnitEl,
      this.velocityUnitEl,
      this.densityUnitEl,
      this.thermalUnitEl,
      this.metUnitEl,
      this.bfieldUnitEl,
      this.scaleFactorEl,
      this.hubbleEl,
      this.comovingAEl,
      this.littleHEl,
    ]) {
      if (el) el.disabled = locked;
    }
    if (this.unitsNoteEl) this.unitsNoteEl.hidden = !locked;
  }

  private buildSourceBody(source: ActiveSourcePayload = this.activeSource): Record<string, unknown> {
    switch (source.kind) {
      case 'demo':
        return { demo_id: source.demo_id };
      case 'path':
        return { path: source.path };
      case 'text':
        return { filename: source.filename, content_text: source.content_text };
      case 'binary':
        return {
          filename: source.filename,
          content_base64: source.content_base64,
        };
    }
  }

  private async runInspect(useOverrides: boolean, extraNote?: string): Promise<void> {
    if (this.destroyed || this.openState === false) return;
    const targetSource = this.activeSource;
    this.inspectAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.inspectAbortCtrl = ctrl;
    const seq = ++this.inspectReqSeq;
    const isCurrent = () =>
      !this.destroyed &&
      this.openState !== false &&
      seq === this.inspectReqSeq &&
      !ctrl.signal.aborted &&
      this.isSameSource(targetSource, this.activeSource);

    this.busy = true;
    this.loadBtnEl.disabled = true;
    this.loadBtnEl.setAttribute?.('aria-busy', 'true');
    this.setStatus('Fingerprinting format & computing pre-load diagnostics...', false);

    try {
      const payload: Record<string, unknown> = this.buildSourceBody(targetSource);
      if (useOverrides && this.currentUnits) {
        payload.mapping_override = this.currentMapping;
        payload.units_override = this.currentUnits;
      }

      const resp = await fetch(`${API_BASE}/api/import/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const msg = await responseError(resp);
        if (!isCurrent()) return;
        throw new Error(msg);
      }

      const rawReport = (await resp.json()) as unknown;
      if (!isCurrent()) return;
      const validateReport = Object.prototype.hasOwnProperty.call(this, 'renderReport')
        ? isValidMinimalInspectionReport
        : isValidInspectionReport;
      if (!validateReport(rawReport)) {
        throw new Error('Server returned an invalid or corrupt inspection report.');
      }
      const report = rawReport;

      const prevReport = this.report;
      const prevReportSource = this.reportSource;
      const prevMapping = this.currentMapping;
      const prevUnits = this.currentUnits;
      try {
        this.report = report;
        this.reportSource = targetSource;
        this.currentMapping = { ...report.suggested_mapping };
        this.currentUnits = { ...report.suggested_units };
        this.renderReport(report);
      } catch (renderErr) {
        this.report = prevReport;
        this.reportSource = prevReportSource;
        this.currentMapping = prevMapping;
        this.currentUnits = prevUnits;
        if (prevReport) {
          try {
            this.renderReport(prevReport);
          } catch {
            // Keep JS state rolled back even if fallback re-render fails
          }
        }
        throw renderErr;
      }

      const baseStatus = `Inspected ${report.dataset_name} (${report.diagnostics.num_gas_cells.toLocaleString()} gas cells) in ${report.diagnostics.elapsed_ms.toFixed(1)} ms`;
      this.setStatus(extraNote ? `${baseStatus}; ${extraNote}` : baseStatus, false);
    } catch (err) {
      if (!isCurrent()) return;
      this.setStatus(`Inspect failed: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      if (seq === this.inspectReqSeq) {
        if (this.inspectAbortCtrl === ctrl) this.inspectAbortCtrl = null;
        this.busy = false;
        this.loadBtnEl.disabled = !this.hasValidReportForActiveSource() || this.loadingSnapshot;
        this.loadBtnEl.setAttribute?.('aria-busy', 'false');
      }
    }
  }

  private syncUnitInputsFromSpec(u: UnitConversionSpec): void {
    this.presetSelectEl.value = u.preset;
    this.lengthUnitEl.value = u.length_unit;
    if (this.massUnitEl && u.mass_unit) this.massUnitEl.value = u.mass_unit;
    if (this.velocityUnitEl && u.velocity_unit) this.velocityUnitEl.value = u.velocity_unit;
    this.densityUnitEl.value = u.density_unit;
    this.thermalUnitEl.value = u.thermal_unit;
    this.metUnitEl.value = u.metallicity_unit;
    if (this.bfieldUnitEl && u.bfield_unit) this.bfieldUnitEl.value = u.bfield_unit;
    this.scaleFactorEl.value = u.scale_factor_a.toFixed(3);
    this.hubbleEl.value = u.hubble_h.toFixed(4);
    this.comovingAEl.checked = u.comoving_a_scaling;
    this.littleHEl.checked = u.little_h_scaling;
  }

  private renderReport(rep: ImportInspectionReport): void {
    this.formatBadgeEl.textContent = `${redactImporterSecrets(rep.detection.display_name)} (${Math.round(rep.detection.confidence * 100)}%)`;
    this.syncUnitInputsFromSpec(rep.suggested_units);
    this.applyUnitsLock(Boolean(rep.units_locked));

    const colMap = new Map<string, DiscoveredColumn>();
    for (const c of rep.discovered_columns) {
      colMap.set(c.name, c);
    }

    this.mappingBodyEl.innerHTML = MAPPING_FIELDS.map((field) => {
      const selected = this.currentMapping[field.key] ?? '';
      const colInfo = selected ? colMap.get(selected) : undefined;
      const rangeStr = colInfo
        ? `${formatCompact(colInfo.sample_min)} to ${formatCompact(colInfo.sample_max)}${colInfo.inferred_unit ? ` [${redactImporterSecrets(colInfo.inferred_unit)}]` : ''}`
        : field.required
          ? 'Placeholder in preview'
          : 'Default fallback';
      const optionsHtml = [
        `<option value="">${field.required ? 'Unmapped (preview only)' : 'Unmapped (default)'}</option>`,
        ...rep.discovered_columns.map(
          (c) =>
            `<option value="${escapeHtml(c.name)}"${c.name === selected ? ' selected' : ''}>${escapeHtml(c.name)}${c.inferred_unit ? ` (${escapeHtml(redactImporterSecrets(c.inferred_unit))})` : ''}</option>`,
        ),
      ].join('');

      return `
        <tr>
          <td class="uimp-td-target">
            <span class="uimp-field-name">${escapeHtml(field.label)}</span>
            ${field.required ? '<span class="uimp-req-tag">REQ</span>' : ''}
          </td>
          <td>
            <select class="uimp-select uimp-map-select" data-map-key="${field.key}" aria-label="Map source column to ${escapeHtml(field.label)}">
              ${optionsHtml}
            </select>
          </td>
          <td class="uimp-td-range mono">${escapeHtml(rangeStr)}</td>
        </tr>
      `;
    }).join('');

    const d = rep.diagnostics;
    const dmStarNote =
      d.num_dm_particles > 0 || d.num_star_particles > 0
        ? `DM ${d.num_dm_particles.toLocaleString()}, Stars ${d.num_star_particles.toLocaleString()}`
        : `${d.has_bfield ? 'MHD B-field' : 'Hydro'}, ${d.has_velocities ? '3D Vel' : 'Static'}`;

    this.kpiStripEl.innerHTML = `
      <div class="uimp-kpi">
        <span class="uimp-kpi-label">Gas Cells</span>
        <strong class="uimp-kpi-val mono">${d.num_gas_cells.toLocaleString()}</strong>
        <span class="uimp-kpi-sub">${escapeHtml(dmStarNote)}</span>
      </div>
      <div class="uimp-kpi">
        <span class="uimp-kpi-label">Box / <i>R</i><sub>vir</sub></span>
        <strong class="uimp-kpi-val mono">${d.box_size_kpc.toFixed(1)} kpc</strong>
        <span class="uimp-kpi-sub"><i>R</i><sub>vir</sub> ${d.rvir_kpc.toFixed(1)} kpc, ${escapeHtml(d.inferred_scale)}</span>
      </div>
      <div class="uimp-kpi">
        <span class="uimp-kpi-label">Total Gas Mass</span>
        <strong class="uimp-kpi-val mono">${escapeHtml(formatMassMsun(d.total_gas_mass_msun))}</strong>
        <span class="uimp-kpi-sub">med log <i>n</i><sub>H</sub> ${d.log_nh_hist.p50.toFixed(2)}</span>
      </div>
      <div class="uimp-kpi">
        <span class="uimp-kpi-label">Redshift / Temp</span>
        <strong class="uimp-kpi-val mono">z = ${d.redshift.toFixed(3)}</strong>
        <span class="uimp-kpi-sub">med log T ${d.log_temp_hist.p50.toFixed(2)} K</span>
      </div>
    `;

    const bmin = d.bbox_min_kpc.map((v) => v.toFixed(1)).join(', ');
    const bmax = d.bbox_max_kpc.map((v) => v.toFixed(1)).join(', ');
    const evidenceHtml = (Array.isArray(rep.detection.evidence) ? rep.detection.evidence : [])
      .slice(0, 2)
      .map((ev) => `<span class="uimp-ev-chip">${escapeHtml(redactImporterSecrets(ev))}</span>`)
      .join('');
    const notesHtml =
      Array.isArray(rep.notes) && rep.notes.length > 0
        ? `<div class="uimp-notes-list">${rep.notes
            .map((note) => {
              const isWarn = /^warning:/i.test(note.trim());
              return `<div class="uimp-note-item${isWarn ? ' is-warning' : ''}">${escapeHtml(redactImporterSecrets(note))}</div>`;
            })
            .join('')}</div>`
        : '';
    this.metaBoxEl.innerHTML = `
      <div class="uimp-bbox-line">
        <span class="uimp-bbox-label">Bounding Box [kpc]</span>
        <span class="mono">[${escapeHtml(bmin)}] to [${escapeHtml(bmax)}]</span>
      </div>
      <div class="uimp-ev-row">${evidenceHtml}</div>
      ${notesHtml}
    `;

    const warnings = Array.isArray(d.warnings) ? d.warnings : [];
    if (warnings.length === 0) {
      this.warningsEl.innerHTML = `
        <div class="uimp-valid-ok">All required spatial, thermodynamic, and metallicity fields validated for 3D WebGL &amp; CLOUDY raycasting.</div>
      `;
    } else {
      this.warningsEl.innerHTML = warnings
        .map((w) => `<div class="uimp-warn-item">${escapeHtml(redactImporterSecrets(w))}</div>`)
        .join('');
    }

    if (typeof this.scheduleDrawHistograms === 'function') {
      this.scheduleDrawHistograms();
    } else {
      requestAnimationFrame(() => this.drawHistograms());
    }
  }

  private drawHistograms(): void {
    if (!this.report || !this.histCanvasEl || typeof this.histCanvasEl.getBoundingClientRect !== 'function') return;
    const canvas = this.histCanvasEl;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(320, Math.round(rect.width || 520));
    const height = Math.max(170, Math.round(rect.height || 190));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const bg = isLight ? '#f7f7f2' : '#0b0c10';
    const gridColor = isLight ? 'rgba(17, 19, 24, 0.10)' : 'rgba(255, 255, 255, 0.08)';
    const axisColor = isLight ? 'rgba(17, 19, 24, 0.30)' : 'rgba(255, 255, 255, 0.24)';
    const textPrimary = isLight ? '#111318' : '#f4f5f7';
    const textMuted = isLight ? '#4b515e' : '#9aa3b2';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const diag = this.report.diagnostics;
    const padX = 12;
    const gap = 16;
    const panelW = (width - padX * 2 - gap) / 2;

    this.drawSingleHist(
      ctx,
      diag.log_nh_hist,
      padX,
      10,
      panelW,
      height - 18,
      isLight ? '#0f766e' : '#38bdf8',
      isLight ? 'rgba(15, 118, 110, 0.24)' : 'rgba(56, 189, 248, 0.28)',
      gridColor,
      axisColor,
      textPrimary,
      textMuted,
      'log₁₀ nₕ [cm⁻³]',
    );

    this.drawSingleHist(
      ctx,
      diag.log_temp_hist,
      padX + panelW + gap,
      10,
      panelW,
      height - 18,
      isLight ? '#b45309' : '#f59e0b',
      isLight ? 'rgba(180, 83, 9, 0.24)' : 'rgba(245, 158, 11, 0.28)',
      gridColor,
      axisColor,
      textPrimary,
      textMuted,
      'log10 T [K]',
    );
  }

  private drawSingleHist(
    ctx: CanvasRenderingContext2D,
    hist: Histogram1D,
    x0: number,
    y0: number,
    w: number,
    h: number,
    strokeColor: string,
    fillColor: string,
    gridColor: string,
    axisColor: string,
    textPrimary: string,
    textMuted: string,
    title: string,
  ): void {
    const topPad = 24;
    const bottomPad = 24;
    const leftPad = 28;
    const rightPad = 8;
    const pw = Math.max(40, w - leftPad - rightPad);
    const ph = Math.max(40, h - topPad - bottomPad);
    const px = x0 + leftPad;
    const py = y0 + topPad;

    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = textPrimary;
    ctx.textAlign = 'left';
    ctx.fillText(title, px, y0 + 13);

    ctx.font = '500 10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = textMuted;
    ctx.textAlign = 'right';
    ctx.fillText(`p50 = ${hist.p50.toFixed(2)}`, px + pw, y0 + 13);

    // Subtle horizontal grid lines
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 3; g++) {
      const gy = py + (ph * g) / 3;
      ctx.beginPath();
      ctx.moveTo(px, gy);
      ctx.lineTo(px + pw, gy);
      ctx.stroke();
    }

    const maxCount = maxFiniteCount(hist.counts);
    const nBins = hist.counts.length;
    const binW = pw / Math.max(1, nBins);

    // Draw filled bars
    ctx.fillStyle = fillColor;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.25;
    for (let i = 0; i < nBins; i++) {
      const bh = (hist.counts[i] / maxCount) * (ph - 4);
      const bx = px + i * binW;
      const by = py + ph - bh;
      ctx.fillRect(bx + 0.5, by, Math.max(1, binW - 1), bh);
      if (bh > 0.5) {
        ctx.beginPath();
        ctx.moveTo(bx + 0.5, by);
        ctx.lineTo(bx + Math.max(1, binW - 0.5), by);
        ctx.stroke();
      }
    }

    // Median vertical line
    const span = Math.max(1e-6, hist.max - hist.min);
    const medFrac = Math.max(0, Math.min(1, (hist.p50 - hist.min) / span));
    const mx = px + medFrac * pw;
    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.moveTo(mx, py);
    ctx.lineTo(mx, py + ph);
    ctx.stroke();
    ctx.restore();

    // Axes
    ctx.strokeStyle = axisColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px, py + ph);
    ctx.lineTo(px + pw, py + ph);
    ctx.stroke();

    // X-axis tick labels
    ctx.font = '500 9.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = textMuted;
    ctx.textAlign = 'left';
    ctx.fillText(hist.min.toFixed(1), px, py + ph + 14);
    ctx.textAlign = 'center';
    ctx.fillText(((hist.min + hist.max) * 0.5).toFixed(1), px + pw * 0.5, py + ph + 14);
    ctx.textAlign = 'right';
    ctx.fillText(hist.max.toFixed(1), px + pw, py + ph + 14);

    // Y max tick
    ctx.textAlign = 'right';
    ctx.fillText(String(maxCount), px - 4, py + 8);
    ctx.fillText('0', px - 4, py + ph);
  }

  private async loadIntoStudio(): Promise<void> {
    if (this.destroyed || this.openState === false) return;
    if (this.loadingSnapshot || !this.hasValidReportForActiveSource() || !this.report) return;
    const activeReport = this.report;
    const targetSource = this.activeSource;
    this.loadAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.loadAbortCtrl = ctrl;
    const seq = ++this.loadReqSeq;
    const isCurrent = () =>
      !this.destroyed && this.openState !== false && seq === this.loadReqSeq && !ctrl.signal.aborted;

    this.loadingSnapshot = true;
    this.loadBtnEl.disabled = true;
    this.loadBtnEl.setAttribute?.('aria-busy', 'true');
    this.loadBtnEl.textContent = 'Loading into 3D Studio...';
    this.setStatus('Converting physical units & building KD-tree index in Rust...', false);

    try {
      const payload: Record<string, unknown> = {
        ...this.buildSourceBody(targetSource),
        mapping: this.currentMapping,
        units: this.currentUnits,
        dataset_name: activeReport.dataset_name,
      };
      const resp = await fetch(`${API_BASE}/api/import/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const msg = await responseError(resp);
        if (!isCurrent()) return;
        throw new Error(msg);
      }
      const loadedRaw = (await resp.json()) as unknown;
      if (!isCurrent()) return;
      if (!isValidLoadResponse(loadedRaw)) {
        throw new Error('Server returned an invalid load response.');
      }
      const loaded = loadedRaw;
      const scale = normalizeScale(loaded.inferred_scale ?? loaded.diagnostics.inferred_scale ?? 'CGM');
      const boxKpc = Math.max(1.0, loaded.meta.box_size_kpc || 200.0);
      const useMpc = scale === 'IGM' && boxKpc >= 1500.0;
      const obj: CosmicObject = {
        id: `native-uimp-${loaded.diagnostics.format_id}-${Date.now()}`,
        name: loaded.meta.name || activeReport.dataset_name,
        scale,
        suite: loaded.diagnostics.format_label,
        redshift: loaded.meta.redshift,
        massLabel: formatMassMsun(loaded.diagnostics.total_gas_mass_msun),
        // No r200c: rvir_kpc is often a share of the box, and the response does not say when.
        boxSize: useMpc ? boxKpc / 1000.0 : boxKpc,
        unit: useMpc ? 'Mpc' : 'kpc',
        cells: loaded.meta.num_cells,
        hdf5Path: loaded.source,
      };

      const existing = store.get().nativeSnapshots.filter((s) => s.id !== obj.id);
      store.patch({
        engineMode: 'rust-local',
        nativeSnapshots: [obj, ...existing],
      });
      store.selectObject(obj);
      store.updateTelemetry({
        voxelizeLatencyMs: loaded.kdtree_build_ms,
        lastError: null,
      });

      uisfx.play('select');
      this.callbacks.onNotify?.(
        `Loaded ${redactImporterSecrets(obj.name)} into 3D`,
        `${obj.cells.toLocaleString()} cells, ${redactImporterSecrets(loaded.diagnostics.format_label)}, KD-tree ${loaded.kdtree_build_ms.toFixed(1)} ms`,
      );
      this.close({ silent: true });
    } catch (err) {
      if (!isCurrent()) return;
      this.setStatus(`Load failed: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      if (seq === this.loadReqSeq) {
        if (this.loadAbortCtrl === ctrl) this.loadAbortCtrl = null;
        this.loadingSnapshot = false;
        this.loadBtnEl.disabled = !this.hasValidReportForActiveSource() || this.busy;
        this.loadBtnEl.textContent = 'Load into 3D';
        this.loadBtnEl.setAttribute?.('aria-busy', 'false');
      }
    }
  }

  private async inspectColumnarMetadata(
    contentBase64: string,
    filename: string,
    extraNote?: string,
  ): Promise<void> {
    if (this.destroyed || this.openState === false) return;
    const targetSource = this.activeSource;
    this.columnarAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.columnarAbortCtrl = ctrl;
    const seq = (this.columnarReqSeq = (this.columnarReqSeq ?? 0) + 1);
    const isCurrent = () =>
      !this.destroyed &&
      this.openState !== false &&
      seq === this.columnarReqSeq &&
      !ctrl.signal.aborted &&
      this.isSameSource(targetSource, this.activeSource);

    try {
      const resp = await fetch(`${API_BASE}/api/import/columnar/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content_base64: contentBase64, sample_rows: 4 }),
        signal: ctrl.signal,
      });
      if (!isCurrent() || !resp.ok) return;
      const info = (await resp.json()) as {
        row_count?: number;
        col_count?: number;
        batch_count?: number;
        compression_ratio_vs_csv?: number;
      };
      if (!isCurrent()) return;
      if (
        typeof info.row_count === 'number' &&
        typeof info.col_count === 'number' &&
        !this.statusEl?.classList.contains('is-error')
      ) {
        const ratio =
          typeof info.compression_ratio_vs_csv === 'number'
            ? ` (${info.compression_ratio_vs_csv.toFixed(1)}x smaller than CSV)`
            : '';
        const arrowSummary = `Arrow IPC ${filename}: ${info.row_count.toLocaleString()} rows × ${info.col_count} cols across ${info.batch_count ?? 1} batch(es)${ratio}`;
        if (!this.busy && this.isSameSource(this.reportSource, targetSource)) {
          const current = this.statusEl?.textContent ?? '';
          this.setStatus(current ? `${current}; ${arrowSummary}` : arrowSummary, false);
        } else {
          this.setStatus(extraNote ? `${arrowSummary}; ${extraNote}` : arrowSummary, false);
        }
      }
    } catch {
      // Non-fatal; standard /api/import/inspect still runs.
    } finally {
      if (seq === this.columnarReqSeq && this.columnarAbortCtrl === ctrl) {
        this.columnarAbortCtrl = null;
      }
    }
  }

  private async exportColumnarArrow(): Promise<void> {
    if (this.destroyed || this.openState === false || this.exportArrowBtnEl.disabled) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    const seq = (this.exportReqSeq = (this.exportReqSeq ?? 0) + 1);
    const isCurrent = () =>
      !this.destroyed && this.openState !== false && seq === this.exportReqSeq && !ctrl.signal.aborted;

    this.exportArrowBtnEl.disabled = true;
    this.exportArrowBtnEl.setAttribute?.('aria-busy', 'true');
    this.exportArrowBtnEl.textContent = 'Exporting Arrow...';
    this.setStatus('Exporting active loaded snapshot to Arrow IPC (.arrow)...', false);

    try {
      const resp = await fetch(`${API_BASE}/api/import/columnar/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ include_stars: true }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const msg = await responseError(resp);
        if (!isCurrent()) return;
        throw new Error(msg);
      }
      const blob = await resp.blob();
      if (!isCurrent()) return;
      const rows = resp.headers.get('x-cgs-columnar-rows') ?? '?';
      const cols = resp.headers.get('x-cgs-columnar-cols') ?? '?';
      const batches = resp.headers.get('x-cgs-columnar-batches') ?? '1';
      const disp = resp.headers.get('content-disposition') ?? '';
      const downloadName = extractDispositionFilename(disp);

      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && document.body) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        try {
          a.href = url;
          a.download = downloadName;
          document.body.appendChild(a);
          a.click();
        } finally {
          a.remove();
          URL.revokeObjectURL(url);
        }
      }

      const summary = `Exported ${downloadName} (${rows} rows × ${cols} cols, ${batches} batch(es))`;
      this.setStatus(summary, false);
      this.callbacks.onNotify?.('Exported Arrow IPC Snapshot', summary);
    } catch (err) {
      if (!isCurrent()) return;
      this.setStatus(`Arrow export failed: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      if (seq === this.exportReqSeq) {
        if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
        this.exportArrowBtnEl.disabled = false;
        this.exportArrowBtnEl.textContent = 'Export Arrow IPC';
        this.exportArrowBtnEl.setAttribute?.('aria-busy', 'false');
      }
    }
  }

  private setStatus(msg: string, isError: boolean): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = redactImporterSecrets(msg);
    this.statusEl.classList.toggle('is-error', isError);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.close({ silent: true });
    this.destroyed = true;
    this._eventsAc?.abort();
    this._unbindBackdropGuard?.();
    this._unbindBackdropGuard = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.el.remove();
  }
}
