import {
  API_BASE,
  isAbortError,
  readJsonPayload,
} from '../api/client';
import {
  createScopedAbort,
  normalizeApiBase,
  raceWithAbort,
  rethrowScopedAbort,
  sanitizeInstallError,
} from './backendInstall';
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
import {
  MAX_CLIENT_UPLOAD_BYTES,
  assertValidUploadFileSize,
  encodeBytesToBase64,
  formatEngineProvenanceLabel,
  formatUploadSummary,
  normalizeUploadMetadata,
  normalizeUploadedInspection,
  normalizeUpstreamRunResponse,
  readRealToolsErrorMessage,
  rowsToCsv,
  sanitizeRealToolsError,
  sanitizeScriptCommentValue,
  validateUploadExtension,
  type EngineProvenanceMode,
  type UploadedDatasetInspection,
  type UpstreamPackageProbe,
  type UpstreamRunResponse,
} from './mcmcSimRealTools';
import { onEngineRun, ranLabel } from './engineProvenanceLine';
import { escapeHtml } from '../utils/mathFormat';

export {
  MAX_CLIENT_UPLOAD_BYTES,
  encodeBytesToBase64,
  formatEngineProvenanceLabel,
  formatUploadSummary,
  rowsToCsv,
  validateUploadExtension,
};
export type {
  EngineProvenanceMode,
  UploadedDatasetInspection,
  UpstreamPackageProbe,
  UpstreamRunResponse,
};

export type Wave3dToolkitId =
  | 'galpy'
  | 'pyneb'
  | 'linetools'
  | 'pynbody'
  | 'trident-yt';

export interface Wave3dProvenanceMetadata {
  toolkit: Wave3dToolkitId;
  engine_mode: EngineProvenanceMode;
  engine_label: string;
  env_group: string | null;
  packages: UpstreamPackageProbe[];
  input_file: string | null;
  timestamp_utc: string;
}

export interface Wave3dRealToolsConfig {
  toolkit: Wave3dToolkitId;
  envGroup: string;
  upstreamLabel: string;
  acceptExtensions: readonly string[];
  uploadHint: string;
  extraNote?: string;
  getParams: () => Record<string, unknown>;
  getScriptExport: (
    upload: UploadedDatasetInspection | null,
  ) => { filename: string; content: string } | null;
  getJsonExport: (
    provenance: Wave3dProvenanceMetadata,
    upload: UploadedDatasetInspection | null,
    upstreamResult: UpstreamRunResponse | null,
  ) => { filename: string; data: unknown } | null;
  getCsvExport: (
    upload: UploadedDatasetInspection | null,
    upstreamResult: UpstreamRunResponse | null,
  ) => {
    filename: string;
    headers: string[];
    rows: Array<Array<string | number | boolean | null | undefined>>;
  } | null;
  onStatusChanged?: (mode: EngineProvenanceMode, label: string, envReady: boolean) => void;
  onUploadChanged?: (upload: UploadedDatasetInspection | null) => void;
  onUpstreamResult?: (res: UpstreamRunResponse) => void;
  /** Run the window's own problem with the package required. Used instead of the bar's route unless a file is loaded. */
  runInWindow?: () => Promise<void>;
  onNotify?: (msg: string, detail?: string) => void;
}

export function buildWave3dScriptHeader(opts: {
  toolkit: Wave3dToolkitId;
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

export function buildWave3dProvenanceJsonPayload(opts: {
  provenance: Wave3dProvenanceMetadata;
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

export async function inspectWave3dUploadedFile(
  toolkit: Wave3dToolkitId,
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
    const resp = await fetchImpl(`${normalizeApiBase(apiBase)}/api/wave3d/inspect-upload`, {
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

export async function runUpstreamWave3d(
  toolkit: Wave3dToolkitId,
  upload: UploadedDatasetInspection | null,
  params: Record<string, unknown>,
  apiBase: string = API_BASE,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<UpstreamRunResponse> {
  const safeParams = params !== null && typeof params === 'object' && !Array.isArray(params) ? params : {};
  const body: Record<string, unknown> = { toolkit, params: safeParams };
  if (upload && typeof upload.filename === 'string' && typeof upload.contentBase64 === 'string') {
    body.filename = upload.filename;
    body.content_base64 = upload.contentBase64;
  }
  const scoped = createScopedAbort(signal, timeoutMs);
  try {
    const resp = await fetchImpl(`${normalizeApiBase(apiBase)}/api/wave3d/upstream-run`, {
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

const STYLE_ID = 'hs-wave3d-realtools-css';

function ensureWave3dStylesInjected(): void {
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
  display: inline-flex;
  align-items: center;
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
.hs-rt-results {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.65);
  border: 1px solid rgba(56, 189, 248, 0.28);
  color: #e2e8f0;
  font-size: 11px;
  max-height: 220px;
  overflow: auto;
}
[data-theme='light'] .hs-rt-results {
  background: #ffffff;
  color: #0f172a;
  border-color: rgba(2, 132, 199, 0.3);
}
.hs-rt-results[hidden] { display: none; }
.hs-rt-results-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-weight: 600;
}
.hs-rt-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(145px, 1fr));
  gap: 6px;
}
.hs-rt-kpi {
  padding: 4px 7px;
  border-radius: 5px;
  background: rgba(30, 41, 59, 0.7);
  border: 1px solid rgba(148, 163, 184, 0.2);
}
[data-theme='light'] .hs-rt-kpi {
  background: #f8fafc;
  border-color: rgba(15, 23, 42, 0.12);
}
.hs-rt-kpi-k {
  font-size: 10px;
  color: #94a3b8;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}
[data-theme='light'] .hs-rt-kpi-k { color: #475569; }
.hs-rt-kpi-v {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  font-weight: 600;
  color: #f8fafc;
}
[data-theme='light'] .hs-rt-kpi-v { color: #0f172a; }
.hs-rt-table {
  width: 100%;
  border-collapse: collapse;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
}
.hs-rt-table th,
.hs-rt-table td {
  text-align: left;
  padding: 3px 6px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.18);
}
.hs-rt-table th {
  color: #94a3b8;
  font-weight: 600;
}
[data-theme='light'] .hs-rt-table th { color: #475569; }
.hs-rt-file-input { display: none; }
.hs-rt-spacer { flex: 1 1 auto; }
`;
  document.head.appendChild(style);
}

/**
 * Reusable Real-Tools Provenance, Managed-Env Install, User Data Upload & Export Bar
 * mounted inside Wave 3d toolkit modals (galpy/gala, PyNeb, linetools, pynbody, Trident/yt).
 */
export class Wave3dRealToolsBar {
  public readonly el: HTMLDivElement;
  private readonly cfg: Wave3dRealToolsConfig;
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
  private resultsEl!: HTMLDivElement;
  private resultsCollapsed = false;
  private exportPyBtn!: HTMLButtonElement;
  private exportJsonBtn!: HTMLButtonElement;
  private exportCsvBtn!: HTMLButtonElement;

  private ranWith: string | null = null;
  private ranNote: string | null = null;
  private readonly stopListening: () => void;

  constructor(cfg: Wave3dRealToolsConfig) {
    this.cfg = cfg;
    ensureWave3dStylesInjected();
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

  public getProvenance(): Wave3dProvenanceMetadata {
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
      if (
        this.envGroupState?.op &&
        typeof this.envGroupState.op.id === 'string' &&
        this.envGroupState.op.id
      ) {
        if (!this.activeOpId) {
          this.activeOpId = this.envGroupState.op.id;
        }
      } else if (this.envGroupState && !this.envOpAbortController) {
        this.activeOpId = null;
      }
    } catch {
      if (this.disposed || controller.signal.aborted) return;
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
        <button type="button" class="hs-rt-btn" data-rt-clear hidden>Clear File</button>
        ${this.cfg.extraNote ? `<span class="hs-rt-meta">${escapeHtml(this.cfg.extraNote)}</span>` : ''}
      </div>
      <div class="hs-rt-summary" data-rt-summary role="status" aria-live="polite" hidden></div>
      <div class="hs-rt-results" data-rt-results hidden></div>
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
    this.resultsEl = this.el.querySelector('[data-rt-results]') as HTMLDivElement;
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
      const exp = this.cfg.getScriptExport(this.upload);
      if (!exp) {
        this.cfg.onNotify?.('No script ready to export yet.');
        return;
      }
      const header = buildWave3dScriptHeader({
        toolkit: this.cfg.toolkit,
        engineMode: this.engineMode,
        envGroup: this.cfg.envGroup,
        inputFilename: this.upload?.filename ?? null,
      });
      triggerBlobDownload(
        new Blob([`${header}${exp.content}`], { type: 'text/x-python;charset=utf-8' }),
        exp.filename,
      );
      this.cfg.onNotify?.(`Downloaded ${exp.filename}`);
    });

    this.exportJsonBtn.addEventListener('click', () => {
      const prov = this.getProvenance();
      const exp = this.cfg.getJsonExport(prov, this.upload, this.lastUpstream);
      const fallbackName = `${this.cfg.toolkit}_upstream_result.json`;
      if (!exp && !this.lastUpstream?.result) {
        this.cfg.onNotify?.('No results ready to export as JSON yet.');
        return;
      }
      const jsonText = buildWave3dProvenanceJsonPayload({
        provenance: prov,
        params: this.cfg.getParams(),
        upload: this.upload,
        upstreamResult: this.lastUpstream,
        previewResult: exp ? exp.data : null,
      });
      const outName = exp ? exp.filename : fallbackName;
      triggerBlobDownload(
        new Blob([jsonText], { type: 'application/json;charset=utf-8' }),
        outName,
      );
      this.cfg.onNotify?.(`Downloaded ${outName}`);
    });

    this.exportCsvBtn.addEventListener('click', () => {
      const exp = this.cfg.getCsvExport(this.upload, this.lastUpstream);
      if (!exp) {
        this.cfg.onNotify?.('No tabular results ready to export as CSV yet.');
        return;
      }
      const csvText = rowsToCsv(exp.headers, exp.rows);
      triggerBlobDownload(
        new Blob([csvText], { type: 'text/csv;charset=utf-8' }),
        exp.filename,
      );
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
      const inspected = await inspectWave3dUploadedFile(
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
    const action = this.envGroupState
      ? primaryEnvAction(this.envGroupState) ?? 'install'
      : 'install';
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
    if (this.cfg.runInWindow && !this.upload) {
      this.lastUpstream = null;
      this.runUpstreamBtn.disabled = true;
      await this.cfg.runInWindow().finally(() => {
        this.runUpstreamBtn.disabled = false;
      });
      return;
    }
    this.upstreamAbortController?.abort();
    const controller = new AbortController();
    this.upstreamAbortController = controller;
    const gen = ++this.upstreamGeneration;
    this.runUpstreamBtn.disabled = true;
    this.showSummary(
      `Running real upstream ${this.cfg.upstreamLabel} in managed ${this.cfg.envGroup} env...`,
    );
    try {
      const res = await runUpstreamWave3d(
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
      this.resultsCollapsed = false;
      this.cfg.onUpstreamResult?.(res);
      this.renderState();
      if (res.engine_mode === 'upstream' && res.result) {
        const engineTag =
          typeof res.result.engine === 'string'
            ? sanitizeRealToolsError(res.result.engine)
            : this.cfg.upstreamLabel;
        const srcTag =
          typeof res.result.input_source === 'string'
            ? sanitizeRealToolsError(res.result.input_source)
            : 'parameters';
        this.showSummary(`Upstream ${engineTag} completed (${srcTag}).`);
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
    if (this.upload && (!this.summaryEl.textContent || this.summaryEl.hidden)) {
      const firstWarn = this.upload.warnings.length > 0 ? sanitizeRealToolsError(this.upload.warnings[0]) : '';
      const warn = firstWarn ? `, Note: ${firstWarn}` : '';
      this.showSummary(`${formatUploadSummary(this.upload)}${warn}`);
    } else if (!this.upload && !this.lastUpstream && !this.activeOpId) {
      this.showSummary('');
    }

    this.renderInteractiveResults();
    this.cfg.onStatusChanged?.(this.engineMode, label, envReady);
  }

  private formatDisplayScalar(v: unknown): string {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return 'N/A';
      return Math.abs(v) >= 1e4 || (Math.abs(v) > 0 && Math.abs(v) < 1e-3)
        ? v.toExponential(3)
        : String(Number(v.toFixed(5)));
    }
    if (typeof v === 'boolean' || typeof v === 'string') return String(v);
    try {
      return JSON.stringify(v).slice(0, 80);
    } catch {
      return '[object]';
    }
  }

  private renderInteractiveResults(): void {
    const rawResult = this.lastUpstream?.engine_mode === 'upstream' ? this.lastUpstream.result : null;
    const upstreamData =
      rawResult && typeof rawResult === 'object' && !Array.isArray(rawResult) ? rawResult : null;
    const upload = this.upload;
    if (!upstreamData && !upload) {
      this.resultsEl.hidden = true;
      this.resultsEl.innerHTML = '';
      return;
    }

    this.resultsEl.hidden = false;
    const headerTitle = upstreamData
      ? `Upstream ${escapeHtml(this.cfg.upstreamLabel)} Interactive Results`
      : `Uploaded Dataset Inspection (${escapeHtml(upload?.filename ?? '')})`;
    const toggleLabel = this.resultsCollapsed ? 'Expand' : 'Collapse';

    if (this.resultsCollapsed) {
      this.resultsEl.innerHTML = `
        <div class="hs-rt-results-head">
          <span>${headerTitle}</span>
          <button type="button" class="hs-rt-btn" data-rt-toggle-results>${toggleLabel}</button>
        </div>
      `;
      this.resultsEl.querySelector('[data-rt-toggle-results]')?.addEventListener('click', () => {
        this.resultsCollapsed = false;
        this.renderInteractiveResults();
      });
      return;
    }

    const parts: string[] = [
      `<div class="hs-rt-results-head"><span>${headerTitle}</span><button type="button" class="hs-rt-btn" data-rt-toggle-results>${toggleLabel}</button></div>`,
    ];

    if (upstreamData) {
      const pkgs = (Array.isArray(this.lastUpstream?.packages) ? this.lastUpstream.packages : [])
        .filter((p) => p && typeof p === 'object' && p.installed === true && typeof p.name === 'string')
        .map((p) => `${p.name}${p.version ? ` ${p.version}` : ''}`)
        .join(', ');
      if (pkgs) {
        parts.push(`<div class="hs-rt-meta">Executed packages: ${escapeHtml(pkgs)}</div>`);
      }

      const kpis: Array<[string, string]> = [];
      let sampleRows: Array<Record<string, unknown>> | null = null;
      let sampleTitle = '';
      for (const [k, v] of Object.entries(upstreamData)) {
        if (Array.isArray(v)) {
          if (v.length > 0 && typeof v[0] === 'object' && v[0] !== null && !Array.isArray(v[0])) {
            sampleRows = v.filter(
              (item): item is Record<string, unknown> =>
                item !== null && typeof item === 'object' && !Array.isArray(item),
            );
            sampleTitle = k;
          } else if (v.length > 0) {
            const shown = v.slice(0, 8).map((item) => this.formatDisplayScalar(item)).join(', ');
            const suffix = v.length > 8 ? ` (+${v.length - 8} more)` : '';
            kpis.push([k, `${shown}${suffix}`]);
          }
        } else if (v !== null && v !== undefined && typeof v !== 'object') {
          kpis.push([k, this.formatDisplayScalar(v)]);
        }
      }

      if (kpis.length > 0) {
        parts.push(
          `<div class="hs-rt-kpi-grid">${kpis
            .map(
              ([k, v]) =>
                `<div class="hs-rt-kpi"><div class="hs-rt-kpi-k">${escapeHtml(k.replace(/_/g, ' '))}</div><div class="hs-rt-kpi-v">${escapeHtml(v)}</div></div>`,
            )
            .join('')}</div>`,
        );
      }

      if (sampleRows && sampleRows.length > 0) {
        const cols = Object.keys(sampleRows[0]).slice(0, 8);
        parts.push(
          `<div class="hs-rt-meta">${escapeHtml(sampleTitle.replace(/_/g, ' '))} (${sampleRows.length} rows, showing first ${Math.min(6, sampleRows.length)})</div>`,
          `<table class="hs-rt-table"><thead><tr>${cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${sampleRows
            .slice(0, 6)
            .map(
              (r) =>
                `<tr>${cols.map((c) => `<td>${escapeHtml(Object.hasOwn(r, c) ? this.formatDisplayScalar(r[c]) : '')}</td>`).join('')}</tr>`,
            )
            .join('')}</tbody></table>`,
        );
      }
    }

    const previewRows = upload && Array.isArray(upload.preview_rows) ? upload.preview_rows : [];
    const headerCards =
      upload && upload.header_cards && typeof upload.header_cards === 'object' && !Array.isArray(upload.header_cards)
        ? upload.header_cards
        : {};
    if (upload && previewRows.length > 0) {
      const cols = (Array.isArray(upload.columns) ? upload.columns : []).slice(0, 8);
      parts.push(
        `<div class="hs-rt-meta">Uploaded table preview: ${escapeHtml(upload.filename)} (${Math.floor(Number.isFinite(upload.row_count) && upload.row_count >= 0 ? upload.row_count : 0)} rows)</div>`,
        `<table class="hs-rt-table"><thead><tr>${cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${previewRows
          .slice(0, 5)
          .filter((r) => r !== null && typeof r === 'object' && !Array.isArray(r))
          .map(
            (r) =>
              `<tr>${cols.map((c) => `<td>${escapeHtml(Object.hasOwn(r, c) ? this.formatDisplayScalar(r[c]) : '')}</td>`).join('')}</tr>`,
          )
          .join('')}</tbody></table>`,
      );
    } else if (upload && Object.keys(headerCards).length > 0) {
      const cardEntries = Object.entries(headerCards).slice(0, 8);
      parts.push(
        `<div class="hs-rt-meta">Uploaded header metadata (${escapeHtml(upload.filename)})</div>`,
        `<div class="hs-rt-kpi-grid">${cardEntries
          .map(
            ([k, v]) =>
              `<div class="hs-rt-kpi"><div class="hs-rt-kpi-k">${escapeHtml(k)}</div><div class="hs-rt-kpi-v">${escapeHtml(String(v ?? ''))}</div></div>`,
          )
          .join('')}</div>`,
      );
    }

    this.resultsEl.innerHTML = parts.join('');
    this.resultsEl.querySelector('[data-rt-toggle-results]')?.addEventListener('click', () => {
      this.resultsCollapsed = true;
      this.renderInteractiveResults();
    });
  }
}
