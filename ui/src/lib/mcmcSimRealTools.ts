import {
  API_BASE,
  isAbortError,
  readApiErrorMessage,
  readJsonPayload,
  sanitizeApiErrorText,
} from '../api/client';
import {
  createScopedAbort,
  hasControlChars,
  normalizeApiBase,
  raceWithAbort,
  rethrowScopedAbort,
  sanitizeInstallError,
} from './backendInstall';
import { escapeCsvCell, triggerBlobDownload } from './exportUtils';
import {
  cancelEnvOp,
  envsUvAvailable,
  fetchEnvs,
  followEnvOp,
  formatBytes,
  primaryEnvAction,
  startEnvAction,
  type EnvGroup,
} from './managedEnvs';
import { onEngineRun, ranLabel } from './engineProvenanceLine';
import { escapeHtml } from '../utils/mathFormat';

export type McmcSimToolkitId =
  | 'emcee-dynesty'
  | 'galfit'
  | 'eazy-sextractor'
  | 'swift'
  | 'enzo-grackle';

export type EngineProvenanceMode = 'upstream' | 'analytical_preview';

export interface UploadedDatasetInspection {
  filename: string;
  format: string;
  byte_size: number;
  columns: string[];
  row_count: number;
  shape?: number[] | null;
  hdu_names?: string[];
  hdf5_groups?: string[];
  header_cards?: Record<string, string>;
  preview_rows: Array<Record<string, string>>;
  warnings: string[];
  contentBase64: string;
}

export interface UpstreamPackageProbe {
  name: string;
  installed: boolean;
  version: string | null;
}

export interface UpstreamRunResponse {
  engine_mode: EngineProvenanceMode;
  upstream_available: boolean;
  env_group: string | null;
  packages: UpstreamPackageProbe[];
  warnings: string[];
  result: Record<string, unknown> | null;
}

export interface ProvenanceMetadata {
  toolkit: McmcSimToolkitId;
  engine_mode: EngineProvenanceMode;
  engine_label: string;
  env_group: string | null;
  packages: UpstreamPackageProbe[];
  input_file: string | null;
  timestamp_utc: string;
}

export interface McmcSimRealToolsConfig {
  toolkit: McmcSimToolkitId;
  envGroup: string;
  upstreamLabel: string;
  acceptExtensions: readonly string[];
  uploadHint: string;
  extraNote?: string;
  /** The upstream package reads a file and has nothing to run without one. */
  upstreamNeedsUpload?: boolean;
  getParams: () => Record<string, unknown>;
  getScriptExport: (
    upload: UploadedDatasetInspection | null,
    upstreamResult?: UpstreamRunResponse | null,
  ) => { filename: string; content: string } | null;
  getJsonExport: (
    provenance: ProvenanceMetadata,
    upload: UploadedDatasetInspection | null,
    upstreamResult: UpstreamRunResponse | null,
  ) => { filename: string; data: unknown } | null;
  getCsvExport: (
    upload: UploadedDatasetInspection | null,
    upstreamResult: UpstreamRunResponse | null,
  ) => { filename: string; headers: string[]; rows: Array<Array<string | number | boolean | null | undefined>> } | null;
  onStatusChanged?: (mode: EngineProvenanceMode, label: string, envReady: boolean) => void;
  onUploadChanged?: (upload: UploadedDatasetInspection | null) => void;
  onUpstreamResult?: (res: UpstreamRunResponse) => void;
  onNotify?: (msg: string, detail?: string) => void;
}

export const MAX_CLIENT_UPLOAD_BYTES = 12 * 1024 * 1024;

const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@?#]+@/gi;
const DANGEROUS_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @internal */
export function sanitizeRealToolsError(raw: string): string {
  if (typeof raw !== 'string') return '';
  return sanitizeApiErrorText(raw.replace(URL_USERINFO_RE, '$1[redacted]@'));
}

/** @internal */
export function sanitizeScriptCommentValue(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  let cleaned = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += value[i];
    } else {
      cleaned += ' ';
    }
  }
  const trimmed = cleaned.replace(/\s+/g, ' ').trim();
  return trimmed || fallback;
}

/** @internal */
export function safeJsonPreview(value: unknown, maxLen = 260): string {
  try {
    const raw = JSON.stringify(value);
    if (typeof raw !== 'string') return '';
    return sanitizeRealToolsError(raw.slice(0, maxLen));
  } catch {
    return '[unserializable result]';
  }
}

function finiteNonNegative(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      out.push(String(item));
    }
  }
  return out;
}

function normalizeShape(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const out: number[] = [];
  for (const dim of value) {
    if (typeof dim === 'number') {
      if (!Number.isFinite(dim) || dim < 0) return null;
      out.push(dim);
    } else if (typeof dim === 'string' && dim.trim() !== '') {
      const parsed = Number(dim);
      if (!Number.isFinite(parsed) || parsed < 0) return null;
      out.push(parsed);
    } else {
      return null;
    }
  }
  return out;
}

function normalizeStringRecord(value: unknown): Record<string, string> {
  if (!isPlainRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (DANGEROUS_RECORD_KEYS.has(k)) continue;
    if (v === null || v === undefined) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = String(v);
    }
  }
  return out;
}

function normalizePreviewRows(value: unknown): Array<Record<string, string>> {
  if (!Array.isArray(value)) return [];
  const out: Array<Record<string, string>> = [];
  for (const row of value) {
    if (isPlainRecord(row)) {
      out.push(normalizeStringRecord(row));
    }
  }
  return out;
}

function normalizePackages(value: unknown): UpstreamPackageProbe[] {
  if (!Array.isArray(value)) return [];
  const out: UpstreamPackageProbe[] = [];
  for (const item of value) {
    if (!isPlainRecord(item)) continue;
    if (typeof item.name !== 'string' || !item.name.trim()) continue;
    out.push({
      name: item.name,
      installed: item.installed === true,
      version: typeof item.version === 'string' ? item.version : null,
    });
  }
  return out;
}

/** @internal */
export function normalizeUploadMetadata(upload: UploadedDatasetInspection | null): {
  filename: string;
  format: string;
  byte_size: number;
  columns: string[];
  row_count: number;
  shape: number[] | null;
  hdf5_groups: string[];
} | null {
  if (!upload || typeof upload !== 'object') return null;
  return {
    filename: typeof upload.filename === 'string' ? upload.filename : '',
    format: typeof upload.format === 'string' ? upload.format : 'unknown',
    byte_size: finiteNonNegative(upload.byte_size, 0),
    columns: normalizeStringList(upload.columns),
    row_count: Math.floor(finiteNonNegative(upload.row_count, 0)),
    shape: normalizeShape(upload.shape),
    hdf5_groups: normalizeStringList(upload.hdf5_groups),
  };
}

/** @internal */
export function normalizeUploadedInspection(
  payload: unknown,
  file: Pick<File, 'name' | 'size'>,
  contentBase64: string,
): UploadedDatasetInspection {
  if (!isPlainRecord(payload)) {
    throw new Error('Upload inspect: Malformed response payload');
  }
  const fallbackSize = finiteNonNegative(file.size, 0);
  const rawWarnings = normalizeStringList(payload.warnings).map(sanitizeRealToolsError).filter(Boolean);
  return {
    filename:
      typeof payload.filename === 'string' && payload.filename.trim()
        ? payload.filename
        : file.name,
    format:
      typeof payload.format === 'string' && payload.format.trim()
        ? payload.format
        : 'unknown',
    byte_size: finiteNonNegative(payload.byte_size, fallbackSize),
    columns: normalizeStringList(payload.columns),
    row_count: Math.floor(finiteNonNegative(payload.row_count, 0)),
    shape: normalizeShape(payload.shape),
    hdu_names: normalizeStringList(payload.hdu_names),
    hdf5_groups: normalizeStringList(payload.hdf5_groups),
    header_cards: normalizeStringRecord(payload.header_cards),
    preview_rows: normalizePreviewRows(payload.preview_rows),
    warnings: rawWarnings,
    contentBase64,
  };
}

/** @internal */
export function normalizeUpstreamRunResponse(payload: unknown): UpstreamRunResponse {
  if (!isPlainRecord(payload)) {
    throw new Error('Upstream run: Malformed response payload');
  }
  const engineMode: EngineProvenanceMode =
    payload.engine_mode === 'upstream' && payload.upstream_available !== false
      ? 'upstream'
      : 'analytical_preview';
  const upstreamAvailable = payload.upstream_available === true || engineMode === 'upstream';
  return {
    engine_mode: engineMode,
    upstream_available: upstreamAvailable,
    env_group: typeof payload.env_group === 'string' ? payload.env_group : null,
    packages: normalizePackages(payload.packages),
    warnings: normalizeStringList(payload.warnings).map(sanitizeRealToolsError).filter(Boolean),
    result: isPlainRecord(payload.result) ? payload.result : null,
  };
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  if (!bytes || bytes.byteLength === 0) return '';
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function validateUploadExtension(
  filename: string,
  allowedExts: readonly string[],
): string | null {
  if (typeof filename !== 'string') return 'Filename cannot be empty.';
  if (hasControlChars(filename)) return 'Filename contains invalid control characters.';
  const trimmed = filename.trim();
  if (!trimmed) return 'Filename cannot be empty.';
  const normalized = Array.isArray(allowedExts)
    ? allowedExts
        .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
        .map((e) => {
          const clean = e.trim().toLowerCase();
          return clean.startsWith('.') ? clean : `.${clean}`;
        })
    : [];
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  if (!base) return 'Filename cannot be empty.';
  const dot = base.lastIndexOf('.');
  if (dot < 0 || dot === base.length - 1) {
    return `File must have one of the supported extensions: ${normalized.join(', ')}`;
  }
  const ext = base.slice(dot).toLowerCase();
  if (!normalized.includes(ext)) {
    return `Unsupported extension "${ext}". Supported: ${normalized.join(', ')}`;
  }
  return null;
}

export function formatEngineProvenanceLabel(
  mode: EngineProvenanceMode,
  upstreamLabel: string,
  envGroup: string | null,
  envReady: boolean,
): string {
  if (mode === 'upstream') {
    return `Upstream (${upstreamLabel})`;
  }
  if (envReady) {
    return 'Analytical Preview (Built-in Rust)';
  }
  return `Analytical Preview (Built-in Rust - ${envGroup ?? 'managed'} env not installed)`;
}

export function formatUploadSummary(info: UploadedDatasetInspection): string {
  const safeBytes = finiteNonNegative(info.byte_size, 0);
  const safeRows = Math.floor(finiteNonNegative(info.row_count, 0));
  const safeShape = normalizeShape(info.shape);
  const safeCols = normalizeStringList(info.columns);
  const safeGroups = normalizeStringList(info.hdf5_groups);
  const parts: string[] = [
    typeof info.filename === 'string' ? info.filename : 'unknown',
    (typeof info.format === 'string' && info.format.trim() ? info.format : 'unknown').toUpperCase(),
    formatBytes(safeBytes) || `${Math.round(safeBytes)} B`,
  ];
  if (safeShape && safeShape.length > 0) {
    parts.push(`shape ${safeShape.join('x')}`);
  }
  if (safeRows > 0) {
    parts.push(`${safeRows} rows`);
  }
  if (safeCols.length > 0) {
    parts.push(`${safeCols.length} cols (${safeCols.slice(0, 4).join(', ')}${safeCols.length > 4 ? ', ...' : ''})`);
  }
  if (safeGroups.length > 0) {
    parts.push(`HDF5 groups: ${safeGroups.slice(0, 4).join(', ')}`);
  }
  return parts.join(', ');
}

export function rowsToCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
): string {
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeRows = Array.isArray(rows) ? rows : [];
  const lines = [safeHeaders.map((h) => escapeCsvCell(h)).join(',')];
  for (const row of safeRows) {
    if (!Array.isArray(row)) continue;
    lines.push(row.map((cell) => escapeCsvCell(cell)).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function buildReproducibleScriptHeader(opts: {
  toolkit: McmcSimToolkitId;
  engineMode: EngineProvenanceMode;
  envGroup: string;
  inputFilename: string | null;
}): string {
  const safeToolkit = sanitizeScriptCommentValue(opts.toolkit, 'unknown');
  const safeEnvGroup = sanitizeScriptCommentValue(opts.envGroup, 'managed');
  const safeInput = sanitizeScriptCommentValue(opts.inputFilename, 'preset synthetic benchmark');
  const lines = [
    `# HaloSight Reproducible Export - ${safeToolkit}`,
    `# Engine provenance: ${opts.engineMode === 'upstream' ? 'Upstream' : 'Analytical Preview (Built-in Rust)'}`,
    `# Managed uv environment group: ${safeEnvGroup}`,
    `# Input dataset: ${safeInput}`,
    '',
  ];
  return lines.join('\n');
}

export function buildProvenanceJsonPayload(opts: {
  provenance: ProvenanceMetadata;
  params: Record<string, unknown>;
  upload: UploadedDatasetInspection | null;
  upstreamResult: UpstreamRunResponse | null;
  previewResult: unknown;
}): string {
  const uploadMeta = normalizeUploadMetadata(opts.upload);
  return JSON.stringify(
    {
      provenance: opts.provenance,
      input_dataset: uploadMeta,
      params: opts.params,
      upstream_execution: opts.upstreamResult,
      analytical_preview: opts.previewResult,
    },
    null,
    2,
  );
}

/** @internal */
export function assertValidUploadFileSize(file: Pick<File, 'name' | 'size'>): void {
  if (!Number.isFinite(file.size) || file.size < 0) {
    throw new Error(`File "${file.name}" has an invalid size.`);
  }
  if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
    throw new Error(`File "${file.name}" exceeds the 12 MiB upload limit.`);
  }
}

/** @internal */
export async function readRealToolsErrorMessage(
  resp: Response,
  fallback: string,
  signal?: AbortSignal,
): Promise<string> {
  const raw = await raceWithAbort(
    readApiErrorMessage(resp, {
      jsonOnly: true,
      fields: ['error', 'detail', 'message'],
      fallback,
      signal,
    }),
    signal,
  );
  if (signal?.aborted) {
    if (signal.reason instanceof Error) throw signal.reason;
    const msg = typeof signal.reason === 'string' && signal.reason.trim() ? signal.reason.trim() : 'Aborted';
    if (typeof DOMException !== 'undefined') throw new DOMException(msg, 'AbortError');
    const err = new Error(msg);
    err.name = 'AbortError';
    throw err;
  }
  return sanitizeRealToolsError(raw) || fallback;
}

export async function inspectUploadedFile(
  toolkit: McmcSimToolkitId,
  file: File,
  apiBase: string = API_BASE,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<UploadedDatasetInspection> {
  assertValidUploadFileSize(file);
  const scoped = createScopedAbort(signal, timeoutMs);
  try {
    const buf = new Uint8Array(await raceWithAbort(file.arrayBuffer(), scoped.signal));
    if (buf.byteLength > MAX_CLIENT_UPLOAD_BYTES) {
      throw new Error(`File "${file.name}" exceeds the 12 MiB upload limit.`);
    }
    const contentBase64 = encodeBytesToBase64(buf);
    const resp = await fetchImpl(`${normalizeApiBase(apiBase)}/api/mcmc-sim/inspect-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolkit,
        filename: file.name,
        content_base64: contentBase64,
        max_rows: 8,
      }),
      signal: scoped.signal,
    });
    if (!resp.ok) {
      const status = typeof resp.status === 'number' && Number.isFinite(resp.status) ? resp.status : 0;
      const fallback = status > 0 ? `Upload inspect failed (HTTP ${status})` : 'Upload inspect failed';
      throw new Error(await readRealToolsErrorMessage(resp, fallback, scoped.signal));
    }
    const payload = await raceWithAbort(readJsonPayload<unknown>(resp, 'Upload inspect'), scoped.signal);
    return normalizeUploadedInspection(payload, file, contentBase64);
  } catch (err) {
    rethrowScopedAbort(err, scoped, 'Upload inspect timed out');
  } finally {
    scoped.cleanup();
  }
}

export async function runUpstreamMcmcSim(
  toolkit: McmcSimToolkitId,
  upload: UploadedDatasetInspection | null,
  params: Record<string, unknown>,
  apiBase: string = API_BASE,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<UpstreamRunResponse> {
  const body: Record<string, unknown> = {
    toolkit,
    params: isPlainRecord(params) ? params : {},
  };
  if (upload && typeof upload.filename === 'string' && typeof upload.contentBase64 === 'string') {
    body.filename = upload.filename;
    body.content_base64 = upload.contentBase64;
  }
  const scoped = createScopedAbort(signal, timeoutMs);
  try {
    const resp = await fetchImpl(`${normalizeApiBase(apiBase)}/api/mcmc-sim/upstream-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: scoped.signal,
    });
    if (!resp.ok) {
      const status = typeof resp.status === 'number' && Number.isFinite(resp.status) ? resp.status : 0;
      const fallback = status > 0 ? `Upstream run failed (HTTP ${status})` : 'Upstream run failed';
      throw new Error(await readRealToolsErrorMessage(resp, fallback, scoped.signal));
    }
    const payload = await raceWithAbort(readJsonPayload<unknown>(resp, 'Upstream run'), scoped.signal);
    return normalizeUpstreamRunResponse(payload);
  } catch (err) {
    rethrowScopedAbort(err, scoped, 'Upstream run timed out');
  } finally {
    scoped.cleanup();
  }
}

const STYLE_ID = 'hs-mcmc-sim-realtools-css';

function ensureStylesInjected(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.hs-rt-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 14px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(15, 23, 42, 0.55);
  font-size: 12px;
}
[data-theme='light'] .hs-rt-bar {
  background: rgba(241, 245, 249, 0.92);
  border-bottom-color: rgba(15, 23, 42, 0.12);
}
.hs-rt-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.hs-rt-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 600;
  font-size: 11px;
  letter-spacing: 0.01em;
}
.hs-rt-badge.is-preview {
  background: rgba(245, 158, 11, 0.16);
  color: #fbbf24;
  border: 1px solid rgba(245, 158, 11, 0.38);
}
[data-theme='light'] .hs-rt-badge.is-preview {
  background: rgba(217, 119, 6, 0.12);
  color: #92400e;
  border-color: rgba(217, 119, 6, 0.35);
}
.hs-rt-badge.is-upstream {
  background: rgba(16, 185, 129, 0.18);
  color: #34d399;
  border: 1px solid rgba(16, 185, 129, 0.42);
}
[data-theme='light'] .hs-rt-badge.is-upstream {
  background: rgba(5, 150, 105, 0.12);
  color: #065f46;
  border-color: rgba(5, 150, 105, 0.35);
}
.hs-rt-btn {
  min-height: 24px;
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(30, 41, 59, 0.72);
  color: #e2e8f0;
  font-size: 11px;
  cursor: pointer;
}
.hs-rt-btn:hover:not(:disabled) {
  border-color: rgba(56, 189, 248, 0.65);
  background: rgba(30, 41, 59, 0.95);
}
.hs-rt-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.hs-rt-btn.is-accent {
  background: rgba(14, 165, 233, 0.22);
  border-color: rgba(56, 189, 248, 0.55);
  color: #7dd3fc;
}
[data-theme='light'] .hs-rt-btn {
  background: #ffffff;
  color: #0f172a;
  border-color: rgba(15, 23, 42, 0.2);
}
[data-theme='light'] .hs-rt-btn.is-accent {
  background: rgba(2, 132, 199, 0.12);
  border-color: rgba(2, 132, 199, 0.4);
  color: #0369a1;
}
.hs-rt-meta {
  color: #94a3b8;
  font-size: 11px;
}
[data-theme='light'] .hs-rt-meta {
  color: #475569;
}
.hs-rt-summary {
  padding: 4px 8px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.45);
  border: 1px solid rgba(148, 163, 184, 0.2);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: #cbd5e1;
  overflow-x: auto;
  white-space: nowrap;
}
[data-theme='light'] .hs-rt-summary {
  background: #ffffff;
  color: #1e293b;
  border-color: rgba(15, 23, 42, 0.14);
}
.hs-rt-summary[hidden] { display: none; }
.hs-rt-file-input { display: none; }
.hs-rt-spacer { flex: 1 1 auto; }
`;
  document.head.appendChild(style);
}

/**
 * Reusable Real-Tools Provenance, Managed-Env Install, User Data Upload & Export Bar
 * mounted inside Wave 3c toolkit modals.
 */
export class McmcSimRealToolsBar {
  public readonly el: HTMLDivElement;
  private readonly cfg: McmcSimRealToolsConfig;
  private envGroupState: EnvGroup | null = null;
  private uvAvailable = false;
  private activeOpId: string | null = null;
  private engineMode: EngineProvenanceMode = 'analytical_preview';
  private upload: UploadedDatasetInspection | null = null;
  private lastUpstream: UpstreamRunResponse | null = null;
  private abortController: AbortController | null = null;
  private uploadAbortController: AbortController | null = null;
  private upstreamAbortController: AbortController | null = null;
  private envOpAbortController: AbortController | null = null;
  private uploadGeneration = 0;
  private upstreamGeneration = 0;
  private disposed = false;

  private badgeEl!: HTMLSpanElement;
  private envMetaEl!: HTMLSpanElement;
  private installBtn!: HTMLButtonElement;
  private cancelBtn!: HTMLButtonElement;
  private fileInput!: HTMLInputElement;
  private uploadBtn!: HTMLButtonElement;
  private runUpstreamBtn!: HTMLButtonElement;
  private clearUploadBtn!: HTMLButtonElement;
  private summaryEl!: HTMLDivElement;
  private exportPyBtn!: HTMLButtonElement;
  private exportJsonBtn!: HTMLButtonElement;
  private exportCsvBtn!: HTMLButtonElement;

  private ranWith: string | null = null;
  private ranNote: string | null = null;
  private readonly stopListening: () => void;

  constructor(cfg: McmcSimRealToolsConfig) {
    this.cfg = cfg;
    ensureStylesInjected();
    this.el = document.createElement('div');
    this.el.className = 'hs-rt-bar';
    this.el.setAttribute('data-realtools-bar', cfg.toolkit);
    this.buildDom();
    this.bindEvents();
    this.renderState();
    // The lab's plain Run may use upstream too: the badge says so, and which package.
    this.stopListening = onEngineRun(cfg.toolkit, (rec) => {
      this.ranWith = ranLabel(rec);
      this.ranNote = rec.note ?? null;
      this.engineMode = this.ranWith ? 'upstream' : 'analytical_preview';
      this.renderState();
    });
  }

  /** Badge text: the package that produced the result on screen. */
  public engineLabel(envReady = this.envGroupState?.state === 'ready'): string {
    if (this.engineMode === 'upstream' && this.ranWith) return this.ranWith;
    return formatEngineProvenanceLabel(this.engineMode, this.cfg.upstreamLabel, this.cfg.envGroup, envReady);
  }

  public getUpload(): UploadedDatasetInspection | null {
    return this.upload;
  }

  public getEngineMode(): EngineProvenanceMode {
    return this.engineMode;
  }

  public getLastUpstreamResult(): UpstreamRunResponse | null {
    return this.lastUpstream;
  }

  public getProvenance(): ProvenanceMetadata {
    const envReady = this.envGroupState?.state === 'ready';
    const label = this.engineLabel(envReady);
    return {
      toolkit: this.cfg.toolkit,
      engine_mode: this.engineMode,
      // Exports carry what the package did not compute, as the line under the result does.
      engine_label: this.engineMode === 'upstream' && this.ranWith && this.ranNote ? `${label}. ${this.ranNote}` : label,
      env_group: this.cfg.envGroup,
      packages: this.lastUpstream?.packages ?? [],
      input_file: this.upload?.filename ?? null,
      timestamp_utc: new Date().toISOString(),
    };
  }

  public async refreshEnvStatus(): Promise<void> {
    if (this.disposed) return;
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;
    try {
      const status = await fetchEnvs(this.activeOpId !== null, { signal: controller.signal });
      if (this.disposed || controller.signal.aborted) return;
      this.uvAvailable = envsUvAvailable(status);
      const groups = Array.isArray(status?.groups) ? status.groups : [];
      this.envGroupState = groups.find((g) => g.id === this.cfg.envGroup) ?? null;
      if (this.envGroupState?.op && typeof this.envGroupState.op.id === 'string' && this.envGroupState.op.id) {
        if (!this.activeOpId) {
          this.activeOpId = this.envGroupState.op.id;
        }
      } else if (this.envGroupState && !this.envOpAbortController) {
        this.activeOpId = null;
      }
    } catch {
      if (this.disposed || controller.signal.aborted) return;
      // Server offline or static build; stay honestly in Analytical Preview
      this.envGroupState = null;
      this.uvAvailable = false;
    } finally {
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
    if (!this.disposed && !controller.signal.aborted) {
      this.renderState();
    }
  }

  /** Abort the in-flight env status probe (a host modal closed); a later refreshEnvStatus() retries. */
  public cancelEnvRefresh(): void {
    this.abortController?.abort();
    this.abortController = null;
  }

  /** A plain Run replaced the Run Upstream result: the badge goes back to what that Run used. */
  public clearUpstreamResult(): void {
    if (this.disposed) return;
    this.upstreamGeneration += 1;
    this.upstreamAbortController?.abort();
    this.upstreamAbortController = null;
    this.runUpstreamBtn.disabled = false;
    const mode: EngineProvenanceMode = this.ranWith ? 'upstream' : 'analytical_preview';
    if (this.engineMode !== mode || this.lastUpstream !== null) {
      this.lastUpstream = null;
      this.engineMode = mode;
      this.renderState();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stopListening();
    this.uploadGeneration += 1;
    this.upstreamGeneration += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.uploadAbortController?.abort();
    this.uploadAbortController = null;
    this.upstreamAbortController?.abort();
    this.upstreamAbortController = null;
    this.envOpAbortController?.abort();
    this.envOpAbortController = null;
    this.activeOpId = null;
  }

  private buildDom(): void {
    const acceptAttr = this.cfg.acceptExtensions.join(',');
    this.el.innerHTML = `
      <div class="hs-rt-row">
        <span class="hs-rt-badge is-preview" data-rt-badge aria-live="polite">Analytical Preview (Built-in Rust)</span>
        <span class="hs-rt-meta" data-rt-env-meta></span>
        <button type="button" class="hs-rt-btn is-accent" data-rt-install hidden>Install ${escapeHtml(this.cfg.envGroup)} env</button>
        <button type="button" class="hs-rt-btn" data-rt-cancel hidden>Cancel</button>
        <span class="hs-rt-spacer"></span>
        <button type="button" class="hs-rt-btn" data-rt-export-py>Export .py</button>
        <button type="button" class="hs-rt-btn" data-rt-export-json>Export JSON</button>
        <button type="button" class="hs-rt-btn" data-rt-export-csv>Export CSV</button>
      </div>
      <div class="hs-rt-row">
        <input type="file" class="hs-rt-file-input" data-rt-file accept="${escapeHtml(acceptAttr)}" aria-label="Upload user scientific data file" />
        <button type="button" class="hs-rt-btn" data-rt-upload>Upload Data (${escapeHtml(this.cfg.uploadHint)})</button>
        <button type="button" class="hs-rt-btn is-accent" data-rt-run-upstream>Run Upstream</button>
        <span class="hs-rt-meta" data-rt-need-file hidden>Upload a file to run upstream</span>
        <button type="button" class="hs-rt-btn" data-rt-clear hidden>Clear File</button>
        ${this.cfg.extraNote ? `<span class="hs-rt-meta">${escapeHtml(this.cfg.extraNote)}</span>` : ''}
      </div>
      <div class="hs-rt-summary" data-rt-summary role="status" aria-live="polite" hidden></div>
    `;

    this.badgeEl = this.el.querySelector('[data-rt-badge]') as HTMLSpanElement;
    this.envMetaEl = this.el.querySelector('[data-rt-env-meta]') as HTMLSpanElement;
    this.installBtn = this.el.querySelector('[data-rt-install]') as HTMLButtonElement;
    this.cancelBtn = this.el.querySelector('[data-rt-cancel]') as HTMLButtonElement;
    this.fileInput = this.el.querySelector('[data-rt-file]') as HTMLInputElement;
    this.uploadBtn = this.el.querySelector('[data-rt-upload]') as HTMLButtonElement;
    this.runUpstreamBtn = this.el.querySelector('[data-rt-run-upstream]') as HTMLButtonElement;
    this.clearUploadBtn = this.el.querySelector('[data-rt-clear]') as HTMLButtonElement;
    this.summaryEl = this.el.querySelector('[data-rt-summary]') as HTMLDivElement;
    this.exportPyBtn = this.el.querySelector('[data-rt-export-py]') as HTMLButtonElement;
    this.exportJsonBtn = this.el.querySelector('[data-rt-export-json]') as HTMLButtonElement;
    this.exportCsvBtn = this.el.querySelector('[data-rt-export-csv]') as HTMLButtonElement;
  }

  private bindEvents(): void {
    this.uploadBtn.addEventListener('click', () => {
      this.fileInput.value = '';
      this.fileInput.click();
    });

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (!file) return;
      void this.handleFileSelected(file);
    });

    this.clearUploadBtn.addEventListener('click', () => {
      if (this.disposed) return;
      this.uploadGeneration += 1;
      this.upstreamGeneration += 1;
      this.uploadAbortController?.abort();
      this.uploadAbortController = null;
      this.upstreamAbortController?.abort();
      this.upstreamAbortController = null;
      this.uploadBtn.disabled = false;
      this.runUpstreamBtn.disabled = false;
      this.upload = null;
      this.lastUpstream = null;
      this.engineMode = 'analytical_preview';
      this.cfg.onUploadChanged?.(null);
      this.renderState();
    });

    this.installBtn.addEventListener('click', () => {
      void this.handleInstallEnv();
    });

    this.cancelBtn.addEventListener('click', () => {
      if (this.disposed || !this.activeOpId) return;
      void cancelEnvOp(this.activeOpId).catch(() => {});
    });

    this.runUpstreamBtn.addEventListener('click', () => {
      void this.handleRunUpstream();
    });

    this.exportPyBtn.addEventListener('click', () => {
      const exp = this.cfg.getScriptExport(this.upload, this.lastUpstream);
      if (!exp) {
        this.cfg.onNotify?.('No script ready to export yet.');
        return;
      }
      const header = buildReproducibleScriptHeader({
        toolkit: this.cfg.toolkit,
        engineMode: this.engineMode,
        envGroup: this.cfg.envGroup,
        inputFilename: this.upload?.filename ?? null,
      });
      triggerBlobDownload(new Blob([`${header}${exp.content}`], { type: 'text/x-python;charset=utf-8' }), exp.filename);
      this.cfg.onNotify?.(`Downloaded ${exp.filename}`);
    });

    this.exportJsonBtn.addEventListener('click', () => {
      const prov = this.getProvenance();
      const exp = this.cfg.getJsonExport(prov, this.upload, this.lastUpstream);
      if (!exp) {
        this.cfg.onNotify?.('No results ready to export as JSON yet.');
        return;
      }
      const jsonText = buildProvenanceJsonPayload({
        provenance: prov,
        params: this.cfg.getParams(),
        upload: this.upload,
        upstreamResult: this.lastUpstream,
        previewResult: exp.data,
      });
      triggerBlobDownload(new Blob([jsonText], { type: 'application/json;charset=utf-8' }), exp.filename);
      this.cfg.onNotify?.(`Downloaded ${exp.filename}`);
    });

    this.exportCsvBtn.addEventListener('click', () => {
      const exp = this.cfg.getCsvExport(this.upload, this.lastUpstream);
      if (!exp) {
        this.cfg.onNotify?.('No tabular results ready to export as CSV yet.');
        return;
      }
      const csvText = rowsToCsv(exp.headers, exp.rows);
      triggerBlobDownload(new Blob([csvText], { type: 'text/csv;charset=utf-8' }), exp.filename);
      this.cfg.onNotify?.(`Downloaded ${exp.filename}`);
    });
  }

  private async handleFileSelected(file: File): Promise<void> {
    if (this.disposed) return;
    const extErr = validateUploadExtension(file.name, this.cfg.acceptExtensions);
    if (extErr) {
      this.showSummary(`Upload rejected: ${extErr}`);
      return;
    }
    this.uploadAbortController?.abort();
    const controller = new AbortController();
    this.uploadAbortController = controller;
    const gen = ++this.uploadGeneration;
    this.uploadBtn.disabled = true;
    this.showSummary(`Inspecting ${file.name}...`);
    try {
      const inspected = await inspectUploadedFile(
        this.cfg.toolkit,
        file,
        API_BASE,
        fetch,
        controller.signal,
      );
      if (this.disposed || gen !== this.uploadGeneration) return;
      this.upload = inspected;
      this.cfg.onUploadChanged?.(inspected);
      this.renderState();
      this.cfg.onNotify?.(`Loaded ${inspected.filename}`, formatUploadSummary(inspected));
    } catch (err) {
      if (this.disposed || gen !== this.uploadGeneration || controller.signal.aborted || isAbortError(err)) {
        return;
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      const msg = sanitizeRealToolsError(rawMsg) || 'Upload failed';
      this.showSummary(`Upload failed: ${msg}`);
    } finally {
      if (this.uploadAbortController === controller) {
        this.uploadAbortController = null;
      }
      if (!this.disposed && gen === this.uploadGeneration) {
        this.uploadBtn.disabled = false;
      }
    }
  }

  private async handleInstallEnv(): Promise<void> {
    if (this.disposed || this.activeOpId !== null) return;
    const action = this.envGroupState ? primaryEnvAction(this.envGroupState) ?? 'install' : 'install';
    this.envOpAbortController?.abort();
    const controller = new AbortController();
    this.envOpAbortController = controller;
    let opId: string | null = null;
    let refreshed = false;
    this.installBtn.disabled = true;
    this.showSummary(`Starting managed ${this.cfg.envGroup} env ${action}...`);
    try {
      const started = await startEnvAction(this.cfg.envGroup, action, { signal: controller.signal });
      if (this.disposed || controller.signal.aborted) return;
      if (started.error || !started.opId) {
        const errMsg = sanitizeInstallError(started.error ?? '') || 'Unknown error';
        this.showSummary(`Managed env ${action} failed: ${errMsg}`);
        return;
      }
      opId = started.opId;
      this.activeOpId = opId;
      this.cancelBtn.hidden = false;
      const outcome = await followEnvOp(
        opId,
        (p) => {
          if (this.disposed || controller.signal.aborted) return;
          const stepInfo = Number.isFinite(p.of) && p.of > 0 ? ` (${p.step}/${p.of})` : '';
          const phaseText = p.phase ? `${p.phase}${stepInfo}` : 'installing';
          const line = p.line ? `, ${sanitizeInstallError(p.line)}` : '';
          this.showSummary(`Managed ${this.cfg.envGroup} env: ${phaseText}${line}`);
        },
        { signal: controller.signal },
      );
      if (this.disposed || controller.signal.aborted) return;
      if (outcome.ok) {
        this.showSummary(`Managed ${this.cfg.envGroup} environment is ready.`);
        this.activeOpId = null;
        this.cancelBtn.hidden = true;
        this.installBtn.disabled = false;
        refreshed = true;
        await this.refreshEnvStatus();
      } else if (outcome.cancelled) {
        this.showSummary(`Managed ${this.cfg.envGroup} install cancelled.`);
      } else {
        const errMsg = sanitizeInstallError(outcome.error ?? '') || 'Unknown error';
        this.showSummary(`Managed ${this.cfg.envGroup} install failed: ${errMsg}`);
      }
    } catch (err) {
      if (this.disposed || controller.signal.aborted || isAbortError(err)) return;
      const rawMsg = err instanceof Error ? err.message : String(err);
      const errMsg = sanitizeInstallError(rawMsg) || 'Unknown error';
      this.showSummary(`Managed ${this.cfg.envGroup} install failed: ${errMsg}`);
    } finally {
      if (this.envOpAbortController === controller) {
        this.envOpAbortController = null;
      }
      if (!this.disposed && !controller.signal.aborted && !refreshed) {
        if (this.activeOpId === opId) {
          this.activeOpId = null;
        }
        this.cancelBtn.hidden = this.activeOpId === null;
        this.installBtn.disabled = false;
      }
    }
  }

  private async handleRunUpstream(): Promise<void> {
    if (this.disposed) return;
    this.upstreamAbortController?.abort();
    const controller = new AbortController();
    this.upstreamAbortController = controller;
    const gen = ++this.upstreamGeneration;
    this.runUpstreamBtn.disabled = true;
    this.showSummary(`Running real upstream ${this.cfg.upstreamLabel} in managed ${this.cfg.envGroup} env...`);
    try {
      const res = await runUpstreamMcmcSim(
        this.cfg.toolkit,
        this.upload,
        this.cfg.getParams(),
        API_BASE,
        fetch,
        controller.signal,
      );
      if (this.disposed || gen !== this.upstreamGeneration) return;
      this.lastUpstream = res;
      this.engineMode = res.engine_mode;
      this.ranWith = null;
      this.cfg.onUpstreamResult?.(res);
      this.renderState();
      if (res.engine_mode === 'upstream' && res.result) {
        this.showSummary(`Upstream ${this.cfg.upstreamLabel} completed: ${safeJsonPreview(res.result, 260)}`);
      } else if (res.warnings.length > 0) {
        this.showSummary(`Analytical Preview active: ${sanitizeRealToolsError(res.warnings.join(', '))}`);
      } else if (res.engine_mode !== 'upstream') {
        this.showSummary('Analytical Preview active.');
      }
    } catch (err) {
      if (this.disposed || gen !== this.upstreamGeneration || controller.signal.aborted || isAbortError(err)) {
        return;
      }
      this.engineMode = 'analytical_preview';
      this.renderState();
      const rawMsg = err instanceof Error ? err.message : String(err);
      const msg = sanitizeRealToolsError(rawMsg) || 'Unknown error';
      this.showSummary(`Upstream run unavailable (using Analytical Preview): ${msg}`);
    } finally {
      if (this.upstreamAbortController === controller) {
        this.upstreamAbortController = null;
      }
      if (!this.disposed && gen === this.upstreamGeneration) {
        this.runUpstreamBtn.disabled = this.cfg.upstreamNeedsUpload === true && this.upload === null;
      }
    }
  }

  private showSummary(text: string): void {
    this.summaryEl.textContent = text;
    this.summaryEl.hidden = !text;
  }

  private renderState(): void {
    const envReady = this.envGroupState?.state === 'ready';
    const label = this.engineLabel(envReady);
    this.badgeEl.textContent = label;
    this.badgeEl.className = `hs-rt-badge ${this.engineMode === 'upstream' ? 'is-upstream' : 'is-preview'}`;

    const action = this.envGroupState ? primaryEnvAction(this.envGroupState) : 'install';
    if (this.envGroupState) {
      const est = formatBytes(this.envGroupState.download_estimate_bytes);
      if (envReady) {
        this.envMetaEl.textContent = `Managed ${this.cfg.envGroup} env ready`;
        this.installBtn.hidden = true;
      } else if (action) {
        this.envMetaEl.textContent = `Managed ${this.cfg.envGroup} env: ${this.envGroupState.state}${est ? ` (~${est})` : ''}`;
        this.installBtn.hidden = false;
        this.installBtn.disabled = !this.uvAvailable || this.activeOpId !== null;
        this.installBtn.textContent = `${action[0].toUpperCase()}${action.slice(1)} ${this.cfg.envGroup} env`;
      } else {
        this.envMetaEl.textContent = `Managed ${this.cfg.envGroup} env: ${this.envGroupState.state}`;
        this.installBtn.hidden = true;
      }
    } else {
      this.envMetaEl.textContent = `Managed ${this.cfg.envGroup} env: installable via HaloSight server`;
      this.installBtn.hidden = false;
      this.installBtn.disabled = this.activeOpId !== null;
      this.installBtn.textContent = `Install ${this.cfg.envGroup} env`;
    }
    this.cancelBtn.hidden = this.activeOpId === null;

    this.clearUploadBtn.hidden = this.upload === null;
    const needsFile = this.cfg.upstreamNeedsUpload === true && this.upload === null;
    this.runUpstreamBtn.disabled = needsFile || this.upstreamAbortController !== null;
    this.el.querySelector<HTMLElement>('[data-rt-need-file]')!.hidden = !needsFile;
    if (this.upload && (!this.summaryEl.textContent || this.summaryEl.hidden)) {
      const firstWarn = this.upload.warnings.length > 0 ? sanitizeRealToolsError(this.upload.warnings[0]) : '';
      const warn = firstWarn ? `, Note: ${firstWarn}` : '';
      this.showSummary(`${formatUploadSummary(this.upload)}${warn}`);
    } else if (!this.upload && !this.lastUpstream && !this.activeOpId) {
      this.showSummary('');
    }

    this.cfg.onStatusChanged?.(this.engineMode, label, envReady);
  }
}
