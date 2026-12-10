import { API_BASE } from '../api/client';
import { triggerBlobDownload } from './exportUtils';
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

export function encodeBytesToBase64(bytes: Uint8Array): string {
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
  const trimmed = filename.trim();
  if (!trimmed) return 'Filename cannot be empty.';
  const dot = trimmed.lastIndexOf('.');
  if (dot < 0) {
    return `File must have one of the supported extensions: ${allowedExts.join(', ')}`;
  }
  const ext = trimmed.slice(dot).toLowerCase();
  const normalized = allowedExts.map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`));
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
  const parts: string[] = [info.filename, info.format.toUpperCase(), formatBytes(info.byte_size) || `${info.byte_size} B`];
  if (info.shape && info.shape.length > 0) {
    parts.push(`shape ${info.shape.join('x')}`);
  }
  if (info.row_count > 0) {
    parts.push(`${info.row_count} rows`);
  }
  if (info.columns.length > 0) {
    parts.push(`${info.columns.length} cols (${info.columns.slice(0, 4).join(', ')}${info.columns.length > 4 ? ', ...' : ''})`);
  }
  if (info.hdf5_groups && info.hdf5_groups.length > 0) {
    parts.push(`HDF5 groups: ${info.hdf5_groups.slice(0, 4).join(', ')}`);
  }
  return parts.join(' | ');
}

function escapeCsvCell(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : '';
  }
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function rowsToCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
): string {
  const lines = [headers.map((h) => escapeCsvCell(h)).join(',')];
  for (const row of rows) {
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
  const lines = [
    `# HaloSight Reproducible Export - ${opts.toolkit}`,
    `# Engine provenance: ${opts.engineMode === 'upstream' ? 'Upstream' : 'Analytical Preview (Built-in Rust)'}`,
    `# Managed uv environment group: ${opts.envGroup}`,
    `# Input dataset: ${opts.inputFilename ?? 'preset synthetic benchmark'}`,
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
  const uploadMeta = opts.upload
    ? {
        filename: opts.upload.filename,
        format: opts.upload.format,
        byte_size: opts.upload.byte_size,
        columns: opts.upload.columns,
        row_count: opts.upload.row_count,
        shape: opts.upload.shape ?? null,
        hdf5_groups: opts.upload.hdf5_groups ?? [],
      }
    : null;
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

export async function inspectUploadedFile(
  toolkit: McmcSimToolkitId,
  file: File,
  apiBase: string = API_BASE,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<UploadedDatasetInspection> {
  if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
    throw new Error(`File "${file.name}" exceeds the 12 MiB upload limit.`);
  }
  const buf = new Uint8Array(await file.arrayBuffer());
  const contentBase64 = encodeBytesToBase64(buf);
  const resp = await fetchImpl(`${apiBase}/api/mcmc-sim/inspect-upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      toolkit,
      filename: file.name,
      content_base64: contentBase64,
      max_rows: 8,
    }),
    signal,
  });
  const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(typeof payload.error === 'string' ? payload.error : `Upload inspect failed (HTTP ${resp.status})`);
  }
  return {
    filename: typeof payload.filename === 'string' ? payload.filename : file.name,
    format: typeof payload.format === 'string' ? payload.format : 'unknown',
    byte_size: typeof payload.byte_size === 'number' ? payload.byte_size : file.size,
    columns: Array.isArray(payload.columns) ? payload.columns.map(String) : [],
    row_count: typeof payload.row_count === 'number' ? payload.row_count : 0,
    shape: Array.isArray(payload.shape) ? payload.shape.map(Number) : null,
    hdu_names: Array.isArray(payload.hdu_names) ? payload.hdu_names.map(String) : [],
    hdf5_groups: Array.isArray(payload.hdf5_groups) ? payload.hdf5_groups.map(String) : [],
    header_cards:
      payload.header_cards && typeof payload.header_cards === 'object'
        ? (payload.header_cards as Record<string, string>)
        : {},
    preview_rows: Array.isArray(payload.preview_rows)
      ? (payload.preview_rows as Array<Record<string, string>>)
      : [],
    warnings: Array.isArray(payload.warnings) ? payload.warnings.map(String) : [],
    contentBase64,
  };
}

export async function runUpstreamMcmcSim(
  toolkit: McmcSimToolkitId,
  upload: UploadedDatasetInspection | null,
  params: Record<string, unknown>,
  apiBase: string = API_BASE,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<UpstreamRunResponse> {
  const body: Record<string, unknown> = { toolkit, params };
  if (upload) {
    body.filename = upload.filename;
    body.content_base64 = upload.contentBase64;
  }
  const resp = await fetchImpl(`${apiBase}/api/mcmc-sim/upstream-run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(typeof payload.error === 'string' ? payload.error : `Upstream run failed (HTTP ${resp.status})`);
  }
  return {
    engine_mode: payload.engine_mode === 'upstream' ? 'upstream' : 'analytical_preview',
    upstream_available: payload.upstream_available === true,
    env_group: typeof payload.env_group === 'string' ? payload.env_group : null,
    packages: Array.isArray(payload.packages) ? (payload.packages as UpstreamPackageProbe[]) : [],
    warnings: Array.isArray(payload.warnings) ? payload.warnings.map(String) : [],
    result: payload.result && typeof payload.result === 'object' ? (payload.result as Record<string, unknown>) : null,
  };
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

  constructor(cfg: McmcSimRealToolsConfig) {
    this.cfg = cfg;
    ensureStylesInjected();
    this.el = document.createElement('div');
    this.el.className = 'hs-rt-bar';
    this.el.setAttribute('data-realtools-bar', cfg.toolkit);
    this.buildDom();
    this.bindEvents();
    this.renderState();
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
    const label = formatEngineProvenanceLabel(
      this.engineMode,
      this.cfg.upstreamLabel,
      this.cfg.envGroup,
      envReady,
    );
    return {
      toolkit: this.cfg.toolkit,
      engine_mode: this.engineMode,
      engine_label: label,
      env_group: this.cfg.envGroup,
      packages: this.lastUpstream?.packages ?? [],
      input_file: this.upload?.filename ?? null,
      timestamp_utc: new Date().toISOString(),
    };
  }

  public async refreshEnvStatus(): Promise<void> {
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;
    try {
      const status = await fetchEnvs(false, { signal: controller.signal });
      this.uvAvailable = envsUvAvailable(status);
      this.envGroupState = status.groups.find((g) => g.id === this.cfg.envGroup) ?? null;
      if (this.envGroupState?.op && !this.activeOpId) {
        this.activeOpId = this.envGroupState.op.id;
      }
    } catch {
      if (this.disposed || controller.signal.aborted) return;
      // Server offline or static build; stay honestly in Analytical Preview
      this.envGroupState = null;
      this.uvAvailable = false;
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

  public setAnalyticalPreviewMode(): void {
    if (this.disposed) return;
    this.upstreamGeneration += 1;
    this.upstreamAbortController?.abort();
    this.upstreamAbortController = null;
    if (this.engineMode !== 'analytical_preview' || this.lastUpstream !== null) {
      this.lastUpstream = null;
      this.engineMode = 'analytical_preview';
      this.renderState();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.uploadGeneration += 1;
    this.upstreamGeneration += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.uploadAbortController?.abort();
    this.uploadAbortController = null;
    this.upstreamAbortController?.abort();
    this.upstreamAbortController = null;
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
      this.uploadGeneration += 1;
      this.upstreamGeneration += 1;
      this.uploadAbortController?.abort();
      this.uploadAbortController = null;
      this.upstreamAbortController?.abort();
      this.upstreamAbortController = null;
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
      if (!this.activeOpId) return;
      void cancelEnvOp(this.activeOpId);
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
      if (this.disposed || gen !== this.uploadGeneration || (err as { name?: string } | null)?.name === 'AbortError') {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.showSummary(`Upload failed: ${msg}`);
    } finally {
      if (!this.disposed && gen === this.uploadGeneration) {
        this.uploadBtn.disabled = false;
      }
    }
  }

  private async handleInstallEnv(): Promise<void> {
    const action = this.envGroupState ? primaryEnvAction(this.envGroupState) ?? 'install' : 'install';
    this.installBtn.disabled = true;
    this.showSummary(`Starting managed ${this.cfg.envGroup} env ${action}...`);
    const started = await startEnvAction(this.cfg.envGroup, action);
    if (started.error || !started.opId) {
      this.showSummary(`Managed env ${action} failed: ${started.error ?? 'Unknown error'}`);
      this.installBtn.disabled = false;
      return;
    }
    this.activeOpId = started.opId;
    this.cancelBtn.hidden = false;
    const outcome = await followEnvOp(started.opId, (p) => {
      const stepInfo = p.of > 0 ? ` (${p.step}/${p.of})` : '';
      const phaseText = p.phase ? `${p.phase}${stepInfo}` : 'installing';
      this.showSummary(`Managed ${this.cfg.envGroup} env: ${phaseText}${p.line ? ` | ${p.line}` : ''}`);
    });
    this.activeOpId = null;
    this.cancelBtn.hidden = true;
    this.installBtn.disabled = false;
    if (outcome.ok) {
      this.showSummary(`Managed ${this.cfg.envGroup} environment is ready.`);
      await this.refreshEnvStatus();
    } else if (outcome.cancelled) {
      this.showSummary(`Managed ${this.cfg.envGroup} install cancelled.`);
    } else {
      this.showSummary(`Managed ${this.cfg.envGroup} install failed: ${outcome.error ?? 'Unknown error'}`);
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
      this.cfg.onUpstreamResult?.(res);
      this.renderState();
      if (res.engine_mode === 'upstream' && res.result) {
        this.showSummary(`Upstream ${this.cfg.upstreamLabel} completed: ${JSON.stringify(res.result).slice(0, 260)}`);
      } else if (res.warnings.length > 0) {
        this.showSummary(`Analytical Preview active: ${res.warnings.join(' | ')}`);
      }
    } catch (err) {
      if (this.disposed || gen !== this.upstreamGeneration || (err as { name?: string } | null)?.name === 'AbortError') {
        return;
      }
      this.engineMode = 'analytical_preview';
      this.renderState();
      const msg = err instanceof Error ? err.message : String(err);
      this.showSummary(`Upstream run unavailable (using Analytical Preview): ${msg}`);
    } finally {
      if (!this.disposed && gen === this.upstreamGeneration) {
        this.runUpstreamBtn.disabled = false;
      }
    }
  }

  private showSummary(text: string): void {
    this.summaryEl.textContent = text;
    this.summaryEl.hidden = !text;
  }

  private renderState(): void {
    const envReady = this.envGroupState?.state === 'ready';
    const label = formatEngineProvenanceLabel(
      this.engineMode,
      this.cfg.upstreamLabel,
      this.cfg.envGroup,
      envReady,
    );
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
      this.installBtn.disabled = false;
      this.installBtn.textContent = `Install ${this.cfg.envGroup} env`;
    }

    this.clearUploadBtn.hidden = this.upload === null;
    if (this.upload && (!this.summaryEl.textContent || this.summaryEl.hidden)) {
      const warn = this.upload.warnings.length > 0 ? ` | Note: ${this.upload.warnings[0]}` : '';
      this.showSummary(`${formatUploadSummary(this.upload)}${warn}`);
    } else if (!this.upload && !this.lastUpstream && !this.activeOpId) {
      this.showSummary('');
    }

    this.cfg.onStatusChanged?.(this.engineMode, label, envReady);
  }
}
