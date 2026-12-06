/**
 * Shared Real-Data Upload, Honest Engine Provenance, Managed-Env Install, and
 * Reproducible Script/Provenance Hand-off bridge for RT & Simulation Toolkit Modals.
 *
 * Design invariants:
 * - Never present the built-in Rust kernel as upstream execution: when upstream
 *   software did not run the computation, the provenance mode is explicitly
 *   `Analytical Preview`.
 * - User-uploaded HDF5/FITS/CSV/native input files are inspected via
 *   `POST /api/toolkit-upload/inspect` (bounded, sanitized, no host path leakage).
 * - 1-click managed `uv` environment install/update/repair/cancel delegates to
 *   `/api/envs/*` via `managedEnvs.ts`.
 * - Zero middle dots (U+00B7), zero bullets (U+2022), zero native `title=` attributes.
 */

import { API_BASE } from '../api/client';
import { downloadTextFile } from './exportUtils';
import {
  cancelEnvOp,
  envsUvAvailable,
  fetchEnvs,
  followEnvOp,
  formatBytes,
  primaryEnvAction,
  startEnvAction,
  type EnvGroup,
  type EnvState,
} from './managedEnvs';

export type RtSimToolkitSlug =
  | 'cloudy'
  | 'skirt'
  | 'radmc3d'
  | 'rascas'
  | 'powderday'
  | 'arepo-sublink'
  | 'gizmo-fire';

export interface Hdf5DatasetInfo {
  path: string;
  shape: number[];
  dtype: string;
}

export interface FitsHduInfo {
  index: number;
  extname?: string | null;
  bitpix?: number | null;
  naxis?: number | null;
  dims: number[];
  cards: Record<string, unknown>;
}

export interface ToolkitUploadInspectResult {
  upload_ref: string;
  toolkit: string;
  filename: string;
  format: string;
  bytes: number;
  sha256: string;
  inspection_engine: string;
  h5py_available?: boolean | null;
  summary: string;
  detected_params: Record<string, unknown>;
  h5_groups: string[];
  h5_datasets: Hdf5DatasetInfo[];
  fits_hdus: FitsHduInfo[];
  table_columns: string[];
  row_count: number;
  preview_lines: string[];
  warnings: string[];
}

export type HonestEngineMode = 'upstream' | 'analytical_preview';

export interface HonestProvenanceInput {
  upstreamLabel: string;
  upstreamExecuted: boolean;
  upstreamDetected: boolean;
  upstreamVersion?: string | null;
  envGroup?: string | null;
  envState?: EnvState | null;
}

export interface HonestProvenanceResult {
  mode: HonestEngineMode;
  modeLabel: 'Upstream' | 'Analytical Preview';
  badgeText: string;
  detailText: string;
  tooltip: string;
}

export const TOOLKIT_UPLOAD_ACCEPT: Record<RtSimToolkitSlug, string> = {
  cloudy: '.in,.ovr,.dat,.csv,.tsv,.txt,.fits,.fit,.fits.gz,.hdf5,.h5',
  skirt: '.ski,.inp,.csv,.tsv,.dat,.txt,.fits,.fit,.fits.gz,.hdf5,.h5',
  radmc3d: '.inp,.ski,.csv,.tsv,.dat,.txt,.fits,.fit,.fits.gz,.hdf5,.h5',
  rascas: '.cfg,.nml,.in,.fits,.fit,.fits.gz,.hdf5,.h5,.csv,.tsv,.dat,.txt',
  powderday: '.hdf5,.h5,.fits,.fit,.fits.gz,.csv,.tsv,.dat,.txt',
  'arepo-sublink': '.hdf5,.h5,.txt,.param,.par,.csv,.tsv,.dat,.fits,.fit',
  'gizmo-fire': '.hdf5,.h5,.csv,.tsv,.dat,.txt,.fits,.fit,.fits.gz',
};

/**
 * Pure honest provenance classifier.
 *
 * Strictly enforces the real-tools rule:
 * - `Upstream` is returned ONLY when `upstreamExecuted === true`.
 * - Otherwise `Analytical Preview` is returned, noting accurately whether the
 *   upstream package/binary is detected on the machine for exported scripts.
 */
export function resolveHonestEngineProvenance(
  input: HonestProvenanceInput,
): HonestProvenanceResult {
  const ver = input.upstreamVersion?.trim() ? ` v${input.upstreamVersion.trim()}` : '';
  const envNote =
    input.envGroup && input.envState === 'ready'
      ? `Managed ${input.envGroup} env ready`
      : input.envGroup
        ? `Managed ${input.envGroup} env: ${input.envState ?? 'checking'}`
        : '';

  if (input.upstreamExecuted) {
    return {
      mode: 'upstream',
      modeLabel: 'Upstream',
      badgeText: `Upstream: ${input.upstreamLabel}${ver}`,
      detailText: `Computed directly by ${input.upstreamLabel}${ver}.${envNote ? ` ${envNote}.` : ''}`,
      tooltip: `Executed in upstream ${input.upstreamLabel}${ver}.`,
    };
  }

  if (input.upstreamDetected) {
    return {
      mode: 'analytical_preview',
      modeLabel: 'Analytical Preview',
      badgeText: `Analytical Preview (${input.upstreamLabel} detected for export)`,
      detailText: `Interactive view uses HaloSight's built-in Rust Analytical Preview. ${input.upstreamLabel}${ver} is detected for exported script/CLI runs.${envNote ? ` ${envNote}.` : ''}`,
      tooltip: `Built-in Rust Analytical Preview active. ${input.upstreamLabel}${ver} is detected locally for exported reproducible runs.`,
    };
  }

  return {
    mode: 'analytical_preview',
    modeLabel: 'Analytical Preview',
    badgeText: 'Analytical Preview',
    detailText: `Interactive view uses HaloSight's built-in Rust Analytical Preview (${input.upstreamLabel} not installed locally). Export the reproducible script or install the managed env for upstream runs.`,
    tooltip: `Built-in Rust Analytical Preview active; ${input.upstreamLabel} is not installed locally.`,
  };
}

/**
 * Upload a user file to `POST /api/toolkit-upload/inspect` for bounded, path-safe
 * real format verification and header/metadata extraction.
 */
export async function uploadAndInspectToolkitFile(
  toolkit: RtSimToolkitSlug,
  file: File,
  opts: { apiBase?: string; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ToolkitUploadInspectResult> {
  const fetcher = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const base = opts.apiBase ?? API_BASE;
  const url = `${base}/api/toolkit-upload/inspect?toolkit=${encodeURIComponent(toolkit)}&filename=${encodeURIComponent(file.name)}`;
  const body = await file.arrayBuffer();
  const resp = await fetcher(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body,
    signal: opts.signal,
  });
  if (!resp.ok) {
    let msg = `Upload failed (HTTP ${resp.status})`;
    try {
      const errJson = (await resp.json()) as { error?: string };
      if (errJson.error) msg = errJson.error;
    } catch {
      // non-JSON error body
    }
    throw new Error(msg);
  }
  return (await resp.json()) as ToolkitUploadInspectResult;
}

/**
 * Safely augment a reproducible Python or shell script with the user's uploaded
 * dataset provenance and real loading snippet.
 */
export function augmentScriptWithUpload(
  baseScript: string,
  upload: ToolkitUploadInspectResult | null,
  lang: 'python' | 'shell' = 'python',
): string {
  if (!upload) return baseScript;
  const safeName = JSON.stringify(upload.filename);
  const safeRef = JSON.stringify(upload.upload_ref);
  const safeSha = JSON.stringify(upload.sha256);

  if (lang === 'shell') {
    const header = [
      '# --- HaloSight Reproducible User Input Provenance ---',
      `# Uploaded file: ${upload.filename} (${upload.format}, ${upload.bytes} bytes)`,
      `# Upload ref: ${upload.upload_ref}`,
      `# SHA-256: ${upload.sha256}`,
      `USER_INPUT_FILE=${safeName}`,
      '# ----------------------------------------------------',
      '',
    ].join('\n');
    return `${header}${baseScript}`;
  }

  let loaderSnippet = `USER_INPUT_PATH = Path(${safeName})`;
  if (upload.format === 'hdf5') {
    loaderSnippet = [
      `USER_INPUT_PATH = Path(${safeName})`,
      '# Real HDF5 loader (requires h5py in the managed cgm environment):',
      '# import h5py',
      '# with h5py.File(USER_INPUT_PATH, "r") as hf:',
      '#     print("HDF5 groups:", list(hf.keys()))',
    ].join('\n');
  } else if (upload.format === 'fits' || upload.format === 'fits_gz') {
    loaderSnippet = [
      `USER_INPUT_PATH = Path(${safeName})`,
      '# Real FITS loader (requires astropy):',
      '# from astropy.io import fits',
      '# with fits.open(USER_INPUT_PATH) as hdul:',
      '#     hdul.info()',
    ].join('\n');
  } else if (upload.format === 'csv' || upload.format === 'tsv') {
    const delim = upload.format === 'tsv' ? '\\t' : ',';
    loaderSnippet = [
      `USER_INPUT_PATH = Path(${safeName})`,
      '# Real tabular loader:',
      `# import csv`,
      `# with USER_INPUT_PATH.open("r", encoding="utf-8") as fh:`,
      `#     rows = list(csv.DictReader(fh, delimiter="${delim}"))`,
    ].join('\n');
  }

  const header = [
    '# --- HaloSight Reproducible User Input Provenance ---',
    `# Uploaded file: ${upload.filename} (${upload.format}, ${upload.bytes} bytes)`,
    `# Inspection: ${upload.summary} (${upload.inspection_engine})`,
    `HALOSIGHT_UPLOAD_REF = ${safeRef}`,
    `HALOSIGHT_UPLOAD_SHA256 = ${safeSha}`,
    'from pathlib import Path',
    loaderSnippet,
    '# ----------------------------------------------------',
    '',
  ].join('\n');

  return `${header}${baseScript}`;
}

export interface ReproducibleHandoffSpec {
  toolkit: RtSimToolkitSlug;
  toolkitName: string;
  provenance: HonestProvenanceResult;
  envGroup?: string | null;
  params: Record<string, unknown>;
  upload: ToolkitUploadInspectResult | null;
  scriptFilename: string;
  scriptContent: string;
  bibtex: string;
}

/**
 * Build a deterministic JSON hand-off bundle capturing parameters, honest engine
 * provenance, uploaded dataset checksum/metadata, reproducible script, and BibTeX.
 */
export function buildReproducibleProvenanceBundle(spec: ReproducibleHandoffSpec): string {
  const payload = {
    schema_version: 'halosight.reproducible-handoff.v1',
    generated_at_utc: new Date().toISOString(),
    toolkit: spec.toolkit,
    toolkit_name: spec.toolkitName,
    engine_provenance: {
      mode: spec.provenance.mode,
      label: spec.provenance.modeLabel,
      badge: spec.provenance.badgeText,
      detail: spec.provenance.detailText,
    },
    managed_env_group: spec.envGroup ?? null,
    parameters: spec.params,
    uploaded_dataset: spec.upload
      ? {
          upload_ref: spec.upload.upload_ref,
          filename: spec.upload.filename,
          format: spec.upload.format,
          bytes: spec.upload.bytes,
          sha256: spec.upload.sha256,
          inspection_engine: spec.upload.inspection_engine,
          summary: spec.upload.summary,
          h5_groups: spec.upload.h5_groups,
          fits_hdus: spec.upload.fits_hdus,
          table_columns: spec.upload.table_columns,
          row_count: spec.upload.row_count,
        }
      : null,
    reproducible_script: {
      filename: spec.scriptFilename,
      content: spec.scriptContent,
    },
    bibtex: spec.bibtex,
  };
  return JSON.stringify(payload, null, 2);
}

const STYLE_ID = 'hs-real-bridge-bar-styles';

function ensureRealBridgeStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .hs-real-bridge-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      padding: 8px 14px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
      background: var(--bg-surface-elevated, rgba(15, 23, 42, 0.55));
      font-size: 12px;
      color: var(--text-primary, #e2e8f0);
    }
    [data-theme="light"] .hs-real-bridge-bar,
    [data-theme='light'] .hs-real-bridge-bar {
      background: var(--bg-surface-elevated, #f8fafc);
      border-bottom-color: var(--border-subtle, rgba(15, 23, 42, 0.12));
      color: var(--text-primary, #0f172a);
    }
    .hs-real-bridge-group {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .hs-real-prov-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.01em;
      white-space: nowrap;
      border: 1px solid rgba(245, 158, 11, 0.45);
      background: rgba(245, 158, 11, 0.14);
      color: #fde68a;
    }
    .hs-real-prov-pill[data-mode="upstream"] {
      border-color: rgba(16, 185, 129, 0.5);
      background: rgba(16, 185, 129, 0.16);
      color: #a7f3d0;
    }
    [data-theme="light"] .hs-real-prov-pill,
    [data-theme='light'] .hs-real-prov-pill {
      background: rgba(217, 119, 6, 0.12);
      color: #92400e;
      border-color: rgba(217, 119, 6, 0.4);
    }
    [data-theme="light"] .hs-real-prov-pill[data-mode="upstream"],
    [data-theme='light'] .hs-real-prov-pill[data-mode="upstream"] {
      background: rgba(5, 150, 105, 0.12);
      color: #065f46;
      border-color: rgba(5, 150, 105, 0.4);
    }
    .hs-real-bridge-btn {
      height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.35));
      background: var(--bg-surface-solid, rgba(30, 41, 59, 0.85));
      color: var(--text-primary, #f1f5f9);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
    }
    .hs-real-bridge-btn:hover:not(:disabled) {
      border-color: rgba(56, 189, 248, 0.65);
    }
    .hs-real-bridge-btn:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    .hs-real-bridge-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .hs-real-bridge-btn-install {
      background: #0369a1;
      border-color: #0284c7;
      color: #ffffff;
    }
    [data-theme="light"] .hs-real-bridge-btn,
    [data-theme='light'] .hs-real-bridge-btn {
      background: #ffffff;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.22);
    }
    [data-theme="light"] .hs-real-bridge-btn-install,
    [data-theme='light'] .hs-real-bridge-btn-install {
      background: #0369a1;
      color: #ffffff;
      border-color: #0369a1;
    }
    .hs-real-upload-summary {
      font-family: var(--font-mono, monospace);
      font-size: 11px;
      color: var(--text-secondary, #94a3b8);
      max-width: 420px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    [data-theme="light"] .hs-real-upload-summary,
    [data-theme='light'] .hs-real-upload-summary {
      color: #334155;
    }
  `;
  document.head.appendChild(style);
}

export interface RealDataBridgeBarOptions {
  toolkit: RtSimToolkitSlug;
  toolkitName: string;
  upstreamLabel: string;
  envGroup?: string | null;
  binaryInstallHint?: string;
  externalInstallHint?: string;
  onUploadInspected?: (result: ToolkitUploadInspectResult) => void;
  onUploadCleared?: () => void;
  onEnvReady?: () => void;
  onExportHandoff?: () => ReproducibleHandoffSpec | null;
  onNotify?: (title: string, subtitle?: string) => void;
}

export interface RealDataBridgeBarHandle {
  element: HTMLElement;
  setProvenance: (input: Omit<HonestProvenanceInput, 'upstreamLabel' | 'envGroup' | 'envState'>) => void;
  getUpload: () => ToolkitUploadInspectResult | null;
  getProvenance: () => HonestProvenanceResult;
  refreshEnvStatus: () => Promise<void>;
  destroy: () => void;
}

/**
 * Mount a compact, accessible bar providing:
 * 1. Honest `Upstream` vs `Analytical Preview` provenance pill
 * 2. 1-click managed `uv` environment install/update/cancel button (`/api/envs/*`)
 * 3. Real HDF5/FITS/CSV/input file upload + server inspection trigger
 * 4. Reproducible provenance & script hand-off bundle download
 */
export function createRealDataBridgeBar(opts: RealDataBridgeBarOptions): RealDataBridgeBarHandle {
  ensureRealBridgeStyles();

  let currentUpload: ToolkitUploadInspectResult | null = null;
  let envGroupState: EnvGroup | null = null;
  let uvAvailable = true;
  let activeOpId: string | null = null;
  let lastProvenanceInput: Omit<HonestProvenanceInput, 'upstreamLabel' | 'envGroup' | 'envState'> = {
    upstreamExecuted: false,
    upstreamDetected: false,
    upstreamVersion: null,
  };
  let currentProvenance: HonestProvenanceResult = resolveHonestEngineProvenance({
    upstreamLabel: opts.upstreamLabel,
    upstreamExecuted: false,
    upstreamDetected: false,
    envGroup: opts.envGroup,
    envState: null,
  });

  const abortCtrl = new AbortController();

  const hasManagedEnv = typeof opts.envGroup === 'string' && opts.envGroup.trim().length > 0;
  const envGroupName = hasManagedEnv ? opts.envGroup!.trim() : null;

  const bar = document.createElement('div');
  bar.className = 'hs-real-bridge-bar';
  bar.dataset.realBridgeToolkit = opts.toolkit;
  bar.innerHTML = `
    <div class="hs-real-bridge-group">
      <span class="hs-real-prov-pill" data-role="honest-provenance" data-mode="analytical_preview" data-tooltip="Built-in Rust Analytical Preview active">Analytical Preview</span>
      <button type="button" class="hs-real-bridge-btn hs-real-bridge-btn-install" data-role="env-install-btn"${envGroupName ? '' : ' style="display:none"'} data-tooltip="Install or update the managed Python environment for upstream tools">${envGroupName ? `Install ${envGroupName} env` : ''}</button>
      <button type="button" class="hs-real-bridge-btn" data-role="env-cancel-btn" style="display:none" data-tooltip="Cancel active managed environment install">Cancel</button>
      <span class="hs-real-upload-summary" data-role="env-status-note" aria-live="polite">${envGroupName ? '' : (opts.externalInstallHint ?? '')}</span>
    </div>
    <div class="hs-real-bridge-group">
      <input type="file" data-role="real-upload-input" accept="${TOOLKIT_UPLOAD_ACCEPT[opts.toolkit]}" hidden />
      <button type="button" class="hs-real-bridge-btn" data-role="real-upload-btn" data-tooltip="Upload real HDF5, FITS, CSV, or native input deck for inspection and reproducible hand-off">Upload Data / Input</button>
      <button type="button" class="hs-real-bridge-btn" data-role="real-upload-clear" style="display:none" data-tooltip="Clear uploaded dataset">Clear</button>
      <button type="button" class="hs-real-bridge-btn" data-role="handoff-export-btn" data-tooltip="Download reproducible provenance and script hand-off bundle (JSON)">Export Hand-off</button>
      <span class="hs-real-upload-summary" data-role="real-upload-summary" aria-live="polite">No user file attached</span>
    </div>
  `;

  const provPill = bar.querySelector<HTMLElement>('[data-role="honest-provenance"]')!;
  const envBtn = bar.querySelector<HTMLButtonElement>('[data-role="env-install-btn"]')!;
  const envCancelBtn = bar.querySelector<HTMLButtonElement>('[data-role="env-cancel-btn"]')!;
  const envNote = bar.querySelector<HTMLElement>('[data-role="env-status-note"]')!;
  const uploadInput = bar.querySelector<HTMLInputElement>('[data-role="real-upload-input"]')!;
  const uploadBtn = bar.querySelector<HTMLButtonElement>('[data-role="real-upload-btn"]')!;
  const uploadClearBtn = bar.querySelector<HTMLButtonElement>('[data-role="real-upload-clear"]')!;
  const handoffBtn = bar.querySelector<HTMLButtonElement>('[data-role="handoff-export-btn"]')!;
  const uploadSummary = bar.querySelector<HTMLElement>('[data-role="real-upload-summary"]')!;

  const envGroupId = envGroupName;

  const renderProvenance = () => {
    currentProvenance = resolveHonestEngineProvenance({
      ...lastProvenanceInput,
      upstreamLabel: opts.upstreamLabel,
      envGroup: envGroupId,
      envState: envGroupState?.state ?? null,
    });
    provPill.dataset.mode = currentProvenance.mode;
    provPill.textContent = currentProvenance.badgeText;
    provPill.dataset.tooltip = currentProvenance.tooltip;
  };

  const renderEnvButton = () => {
    if (!envGroupId) {
      envBtn.style.display = 'none';
      envCancelBtn.style.display = 'none';
      const hint = opts.binaryInstallHint ?? opts.externalInstallHint;
      if (hint) {
        envNote.textContent = hint;
      }
      return;
    }
    if (activeOpId) {
      envBtn.disabled = true;
      envBtn.textContent = `Installing ${envGroupId}...`;
      envCancelBtn.style.display = '';
      return;
    }
    envCancelBtn.style.display = 'none';
    if (!envGroupState) {
      envBtn.disabled = false;
      envBtn.textContent = `Install ${envGroupId} env`;
      return;
    }
    const action = primaryEnvAction(envGroupState);
    if (envGroupState.state === 'ready') {
      envBtn.disabled = true;
      envBtn.textContent = `Managed ${envGroupId} env ready`;
      envNote.textContent = `${envGroupState.locked_packages} locked pkgs`;
    } else if (action) {
      envBtn.disabled = !uvAvailable;
      const dl = formatBytes(envGroupState.download_estimate_bytes);
      const verb = action === 'install' ? 'Install' : action === 'update' ? 'Update' : 'Repair';
      envBtn.textContent = dl ? `${verb} ${envGroupId} env (${dl})` : `${verb} ${envGroupId} env`;
      envNote.textContent = uvAvailable ? '' : 'uv unavailable on server';
    } else if (envGroupState.state === 'installing') {
      envBtn.disabled = true;
      envBtn.textContent = `Installing ${envGroupId}...`;
    }
  };

  const refreshEnvStatus = async (): Promise<void> => {
    if (!envGroupId) {
      renderEnvButton();
      renderProvenance();
      return;
    }
    try {
      const status = await fetchEnvs(false, { signal: abortCtrl.signal });
      uvAvailable = envsUvAvailable(status);
      envGroupState = status.groups.find((g) => g.id === envGroupId) ?? null;
      if (envGroupState?.op?.id && !activeOpId) {
        activeOpId = envGroupState.op.id;
        void followActiveOp(activeOpId);
      }
      renderEnvButton();
      renderProvenance();
    } catch {
      // Static web or offline mode: keep button functional with honest tooltip
      renderProvenance();
    }
  };

  const followActiveOp = async (opId: string): Promise<void> => {
    renderEnvButton();
    try {
      const res = await followEnvOp(
        opId,
        (prog) => {
          const stepInfo = prog.of > 0 ? ` (${prog.step}/${prog.of})` : '';
          envNote.textContent = prog.phase
            ? `${prog.phase}${stepInfo}`
            : prog.line?.slice(0, 64) ?? 'Working...';
        },
        { signal: abortCtrl.signal },
      );
      activeOpId = null;
      if (res.ok) {
        envNote.textContent = `Managed ${opts.envGroup} env ready`;
        opts.onNotify?.('Managed environment ready', `${opts.envGroup} environment installed`);
        opts.onEnvReady?.();
      } else if (res.cancelled) {
        envNote.textContent = 'Install cancelled';
      } else {
        envNote.textContent = res.error ?? 'Install failed';
      }
      await refreshEnvStatus();
    } catch {
      activeOpId = null;
      renderEnvButton();
    }
  };

  envBtn.addEventListener('click', () => {
    if (activeOpId || !envGroupId) return;
    const action = envGroupState ? primaryEnvAction(envGroupState) ?? 'install' : 'install';
    envBtn.disabled = true;
    envNote.textContent = `Starting ${action}...`;
    void startEnvAction(envGroupId, action, { signal: abortCtrl.signal }).then((res) => {
      if (res.error || !res.opId) {
        envNote.textContent = res.error ?? 'Could not start env install';
        renderEnvButton();
        return;
      }
      activeOpId = res.opId;
      void followActiveOp(res.opId);
    });
  });

  envCancelBtn.addEventListener('click', () => {
    if (!activeOpId) return;
    void cancelEnvOp(activeOpId, { signal: abortCtrl.signal });
  });

  uploadBtn.addEventListener('click', () => {
    uploadInput.click();
  });

  uploadInput.addEventListener('change', () => {
    const file = uploadInput.files?.[0];
    uploadInput.value = '';
    if (!file) return;
    uploadBtn.disabled = true;
    uploadSummary.textContent = `Inspecting ${file.name}...`;
    void uploadAndInspectToolkitFile(opts.toolkit, file, { signal: abortCtrl.signal })
      .then((result) => {
        currentUpload = result;
        uploadSummary.textContent = `${result.filename}: ${result.summary}`;
        uploadSummary.dataset.tooltip = `${result.upload_ref} (sha256: ${result.sha256.slice(0, 12)})`;
        uploadClearBtn.style.display = '';
        opts.onUploadInspected?.(result);
        opts.onNotify?.('User dataset inspected', `${result.filename}: ${result.summary}`);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : 'Upload failed';
        uploadSummary.textContent = `Upload error: ${msg}`;
      })
      .finally(() => {
        uploadBtn.disabled = false;
      });
  });

  uploadClearBtn.addEventListener('click', () => {
    currentUpload = null;
    uploadSummary.textContent = 'No user file attached';
    delete uploadSummary.dataset.tooltip;
    uploadClearBtn.style.display = 'none';
    opts.onUploadCleared?.();
  });

  handoffBtn.addEventListener('click', () => {
    const spec = opts.onExportHandoff?.();
    if (!spec) {
      opts.onNotify?.('Nothing to export yet', 'Run a model first to generate reproducible hand-off');
      return;
    }
    const json = buildReproducibleProvenanceBundle(spec);
    downloadTextFile(
      json,
      `${opts.toolkit}_reproducible_handoff.json`,
      'application/json;charset=utf-8',
    );
    opts.onNotify?.('Exported reproducible hand-off', `${opts.toolkit}_reproducible_handoff.json`);
  });

  renderProvenance();
  renderEnvButton();

  return {
    element: bar,
    setProvenance(input) {
      lastProvenanceInput = input;
      renderProvenance();
    },
    getUpload() {
      return currentUpload;
    },
    getProvenance() {
      return currentProvenance;
    },
    refreshEnvStatus,
    destroy() {
      abortCtrl.abort();
    },
  };
}
