/**
 * Wave 46A — ParaView-Style Python Pipeline Macro Recorder & One-Click Executable
 * Jupyter Notebook (.ipynb, nbformat 4.5) Studio Modal.
 *
 * Left column: Editable step timeline (enable/disable, reorder, delete, Record/Stop,
 * Load Sample CGM Pipeline, Clear) + editable Lifted Parameters (`PARAMS`) table.
 * Right column: 4 live compiled preview tabs — Jupyter `.ipynb` Preview (cell-by-cell cards),
 * Python `.py`, Batch Sweep, and `.cgs-macro.json`.
 * Footer actions: Download `.ipynb`, Download `.py`, Copy Code, Save/Load `.cgs-macro.json`,
 * and Step-by-Step Live Replay inside HaloSight.
 */

import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import {
  describeMacroStep,
  macroStore,
  MAX_MACRO_BUNDLE_BYTES,
  stepKindBadge,
  validateMacroStepKind,
  type MacroParam,
  type MacroPipeline,
  type MacroStep,
  type MacroStoreState,
} from '../state/macroStore';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { downloadTextFile as triggerDownload } from '../lib/exportUtils';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
export type MacroPreviewTabId = 'ipynb' | 'python' | 'batch' | 'json';

export interface MacroReplayStepResult {
  applied: boolean;
  detail?: string;
}

export interface MacroRecorderModalOptions {
  onReplayStep: (
    step: MacroStep,
    signal?: AbortSignal,
  ) => Promise<MacroReplayStepResult | void> | MacroReplayStepResult | void;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
  stepTimeoutMs?: number;
  stepDelayMs?: number;
}

const DEFAULT_REPLAY_STEP_TIMEOUT_MS = 15_000;
const MAX_REPLAY_STEP_TIMEOUT_MS = 300_000;
const DEFAULT_REPLAY_STEP_DELAY_MS = 360;
const MAX_REPLAY_STEP_DELAY_MS = 60_000;
const MAX_BATCH_TARGETS = 256;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidMacroTab(value: string | undefined): value is MacroPreviewTabId {
  return value === 'ipynb' || value === 'python' || value === 'batch' || value === 'json';
}

function isValidJsonObjectString(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed);
  } catch {
    return false;
  }
}

function sanitizeFiniteNonNegInt(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

function normalizeNotebookCells(raw: unknown): NotebookCellPreview[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isPlainRecord).map((cell, idx) => ({
    id: typeof cell.id === 'string' ? cell.id : `cell-${idx + 1}`,
    cell_type: typeof cell.cell_type === 'string' ? cell.cell_type : 'code',
    title: typeof cell.title === 'string' ? cell.title : `Cell ${idx + 1}`,
    source_text: typeof cell.source_text === 'string' ? cell.source_text : '',
  }));
}

function normalizeMacroParams(raw: unknown): MacroParam[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isPlainRecord)
    .filter((p) => typeof p.name === 'string' && p.name.length > 0)
    .map((p) => {
      const kind: MacroParam['kind'] =
        p.kind === 'integer' || p.kind === 'float' || p.kind === 'boolean' ? p.kind : 'string';
      const val =
        typeof p.value === 'string' ||
        typeof p.value === 'boolean' ||
        (typeof p.value === 'number' && Number.isFinite(p.value))
          ? p.value
          : '';
      return {
        name: p.name as string,
        label: typeof p.label === 'string' ? p.label : (p.name as string),
        kind,
        value: val,
        unit: typeof p.unit === 'string' ? p.unit : null,
        description: typeof p.description === 'string' ? p.description : '',
      };
    });
}

function normalizeValidationReport(raw: unknown): ValidationResponse | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.computed_sha256 !== 'string') return null;
  return {
    valid: Boolean(raw.valid),
    integrity_verified: Boolean(raw.integrity_verified),
    computed_sha256: raw.computed_sha256,
    declared_sha256: typeof raw.declared_sha256 === 'string' ? raw.declared_sha256 : null,
    total_step_count: sanitizeFiniteNonNegInt(raw.total_step_count, 0),
    enabled_step_count: sanitizeFiniteNonNegInt(raw.enabled_step_count, 0),
    lifted_params: normalizeMacroParams(raw.lifted_params),
    referenced_labs: Array.isArray(raw.referenced_labs)
      ? raw.referenced_labs.filter((v): v is string => typeof v === 'string')
      : [],
    warnings: Array.isArray(raw.warnings)
      ? raw.warnings.filter((v): v is string => typeof v === 'string')
      : [],
    errors: Array.isArray(raw.errors)
      ? raw.errors.filter((v): v is string => typeof v === 'string')
      : [],
    normalized_pipeline: isPlainRecord(raw.normalized_pipeline)
      ? (raw.normalized_pipeline as unknown as MacroPipeline)
      : null,
  };
}

function normalizeCompiledPython(raw: unknown): CompiledPythonResponse | null {
  if (!isPlainRecord(raw) || typeof raw.python_script !== 'string') return null;
  return {
    filename: typeof raw.filename === 'string' && raw.filename.trim() ? raw.filename : 'macro.py',
    python_script: raw.python_script,
    sha256_fingerprint: typeof raw.sha256_fingerprint === 'string' ? raw.sha256_fingerprint : '',
    lifted_params: normalizeMacroParams(raw.lifted_params),
    referenced_labs: Array.isArray(raw.referenced_labs)
      ? raw.referenced_labs.filter((v): v is string => typeof v === 'string')
      : [],
    line_count: sanitizeFiniteNonNegInt(raw.line_count, 0),
  };
}

function normalizeCompiledNotebook(raw: unknown): CompiledNotebookResponse | null {
  if (!isPlainRecord(raw) || typeof raw.ipynb_json !== 'string') return null;
  const cells = normalizeNotebookCells(raw.cells);
  return {
    filename: typeof raw.filename === 'string' && raw.filename.trim() ? raw.filename : 'macro.ipynb',
    nbformat: sanitizeFiniteNonNegInt(raw.nbformat, 4),
    nbformat_minor: sanitizeFiniteNonNegInt(raw.nbformat_minor, 5),
    ipynb_json: raw.ipynb_json,
    sha256_fingerprint: typeof raw.sha256_fingerprint === 'string' ? raw.sha256_fingerprint : '',
    cell_count: sanitizeFiniteNonNegInt(raw.cell_count, cells.length),
    cells,
    lifted_params: normalizeMacroParams(raw.lifted_params),
    referenced_labs: Array.isArray(raw.referenced_labs)
      ? raw.referenced_labs.filter((v): v is string => typeof v === 'string')
      : [],
  };
}

function normalizeBatchPlan(raw: unknown): BatchPlanResponse | null {
  if (!isPlainRecord(raw)) return null;
  return {
    sweep_param: typeof raw.sweep_param === 'string' ? raw.sweep_param : 'subhalo_id',
    target_count: sanitizeFiniteNonNegInt(raw.target_count, 0),
    output_csv:
      typeof raw.output_csv === 'string' && raw.output_csv.trim()
        ? raw.output_csv
        : 'halosight_batch_summary.csv',
    python_filename:
      typeof raw.python_filename === 'string' && raw.python_filename.trim()
        ? raw.python_filename
        : 'batch_sweep.py',
    ipynb_filename:
      typeof raw.ipynb_filename === 'string' && raw.ipynb_filename.trim()
        ? raw.ipynb_filename
        : 'batch_sweep.ipynb',
    python_script: typeof raw.python_script === 'string' ? raw.python_script : '',
    ipynb_json: typeof raw.ipynb_json === 'string' ? raw.ipynb_json : '',
    cells: normalizeNotebookCells(raw.cells),
    sha256_fingerprint: typeof raw.sha256_fingerprint === 'string' ? raw.sha256_fingerprint : '',
  };
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length;
}

interface NotebookCellPreview {
  id: string;
  cell_type: string;
  title: string;
  source_text: string;
}

interface CompiledPythonResponse {
  filename: string;
  python_script: string;
  sha256_fingerprint: string;
  lifted_params: MacroParam[];
  referenced_labs: string[];
  line_count: number;
}

interface CompiledNotebookResponse {
  filename: string;
  nbformat: number;
  nbformat_minor: number;
  ipynb_json: string;
  sha256_fingerprint: string;
  cell_count: number;
  cells: NotebookCellPreview[];
  lifted_params: MacroParam[];
  referenced_labs: string[];
}

interface ValidationResponse {
  valid: boolean;
  integrity_verified: boolean;
  computed_sha256: string;
  declared_sha256?: string | null;
  total_step_count: number;
  enabled_step_count: number;
  lifted_params: MacroParam[];
  referenced_labs: string[];
  warnings: string[];
  errors: string[];
  normalized_pipeline?: MacroPipeline | null;
}

interface BatchPlanResponse {
  sweep_param: string;
  target_count: number;
  output_csv: string;
  python_filename: string;
  ipynb_filename: string;
  python_script: string;
  ipynb_json: string;
  cells: NotebookCellPreview[];
  sha256_fingerprint: string;
}

const STYLE_ID = 'cgs-macro-recorder-modal-styles';

/** Lightweight safe HTML syntax highlighter for Python code previews (operates strictly on escaped text). */
const PY_TOKEN_RE =
  /(&quot;(?:\\.|(?!&quot;).)*&quot;)|(#[^\n]*)|(&(?:amp|lt|gt|quot|#39|#\d+|#x[0-9a-fA-F]+);)|\b(from|import|def|return|with|as|for|in|if|else|elif|try|except|None|True|False|and|or|not|next)\b|(?<![A-Za-z0-9_])(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g;

function highlightPythonHtml(code: string): string {
  if (typeof code !== 'string') return '';
  const escaped = escapeHtml(code);
  return escaped
    .split('\n')
    .map((line) =>
      line.replace(PY_TOKEN_RE, (match, strTok, commentTok, entityTok, kwTok, numTok) => {
        if (strTok) return `<span class="mrm-tok-str">${strTok}</span>`;
        if (commentTok) return `<span class="mrm-tok-comment">${commentTok}</span>`;
        if (entityTok) return entityTok;
        if (kwTok) return `<span class="mrm-tok-kw">${kwTok}</span>`;
        if (numTok) return `<span class="mrm-tok-num">${numTok}</span>`;
        return match;
      }),
    )
    .join('\n');
}

/** Lightweight safe Markdown renderer for Jupyter `.ipynb` markdown preview cards. */
function renderMarkdownPreviewHtml(md: string): string {
  if (typeof md !== 'string') return '';
  const lines = md.split('\n');
  const out: string[] = [];
  let inCodeFence = false;
  let fenceLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      if (inCodeFence) {
        out.push(`<pre class="mrm-md-code">${escapeHtml(fenceLines.join('\n'))}</pre>`);
        fenceLines = [];
        inCodeFence = false;
      } else {
        inCodeFence = true;
      }
      continue;
    }
    if (inCodeFence) {
      fenceLines.push(line);
      continue;
    }
    if (trimmed.startsWith('### ')) {
      out.push(`<h4 class="mrm-md-h3">${escapeHtml(trimmed.slice(4))}</h4>`);
    } else if (trimmed.startsWith('## ')) {
      out.push(`<h3 class="mrm-md-h2">${escapeHtml(trimmed.slice(3))}</h3>`);
    } else if (trimmed.startsWith('# ')) {
      out.push(`<h2 class="mrm-md-h1">${escapeHtml(trimmed.slice(2))}</h2>`);
    } else if (trimmed.startsWith('|')) {
      if (/^\|\s*---/.test(trimmed)) continue;
      const cells = trimmed
        .split('|')
        .slice(1, -1)
        .map((c) => `<span>${escapeHtml(c.trim().replace(/\*\*/g, '').replace(/`/g, ''))}</span>`)
        .join('');
      out.push(`<div class="mrm-md-table-row">${cells}</div>`);
    } else if (trimmed.length > 0) {
      const clean = escapeHtml(trimmed)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`]+)`/g, '<code class="mrm-inline-code">$1</code>');
      out.push(`<p class="mrm-md-p">${clean}</p>`);
    }
  }
  if (inCodeFence && fenceLines.length > 0) {
    out.push(`<pre class="mrm-md-code">${escapeHtml(fenceLines.join('\n'))}</pre>`);
  }
  return out.join('');
}

function parseBatchTargets(raw: string, sweepParam: string): Array<string | number> {
  if (typeof raw !== 'string') return [];
  const isNumericParam =
    sweepParam === 'subhalo_id' ||
    sweepParam === 'snapshot' ||
    sweepParam === 'impact_kpc' ||
    sweepParam === 'redshift';
  const isIntParam = sweepParam === 'subhalo_id' || sweepParam === 'snapshot';
  const parsed: Array<string | number> = [];
  for (const part of raw.split(/[\n,;]+/)) {
    if (parsed.length >= MAX_BATCH_TARGETS) break;
    const token = part.trim();
    if (!token) continue;
    if (isNumericParam) {
      const num = Number(token);
      if (!Number.isFinite(num)) continue;
      if (isIntParam) {
        const rounded = Math.round(num);
        if (rounded < 0 || !Number.isSafeInteger(rounded)) continue;
        parsed.push(rounded);
      } else {
        parsed.push(num);
      }
    } else {
      parsed.push(token);
    }
  }
  return parsed;
}

function ensureMacroRecorderStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .mrm-backdrop {
      z-index: var(--z-modal, 200);
      padding: 16px;
      align-items: center;
    }
    .mrm-card {
      width: min(1220px, 96vw);
      height: min(86vh, 820px);
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-modal);
      color: var(--text-primary);
      overflow: hidden;
    }
    .mrm-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      background: var(--bg-chrome);
      border-bottom: 1px solid var(--border-hairline);
      flex-wrap: wrap;
    }
    .mrm-header-left {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .mrm-title-row {
      display: flex;
      align-items: center;
      gap: 9px;
      flex-wrap: wrap;
    }
    .mrm-title {
      font-size: 14.5px;
      font-weight: 660;
      letter-spacing: -0.01em;
      color: var(--text-primary);
      margin: 0;
    }
    .mrm-subtitle {
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .mrm-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 620;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      font-family: var(--font-mono);
    }
    .mrm-badge-sha {
      background: var(--bg-surface-2);
      border-color: var(--border-hairline);
      color: var(--text-secondary);
    }
    .mrm-header-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .mrm-tabs {
      display: inline-flex;
      padding: 3px;
      border-radius: 8px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      gap: 2px;
    }
    .mrm-tab-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 12px;
      font-weight: 560;
      padding: 5px 10px;
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .mrm-tab-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .mrm-tab-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .mrm-body {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(340px, 410px) minmax(0, 1fr);
      overflow: hidden;
    }
    @media (max-width: 920px) {
      .mrm-body {
        grid-template-columns: 1fr;
        overflow-y: auto;
      }
    }
    .mrm-left {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-right: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      overflow: hidden;
    }
    .mrm-left-controls {
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 9px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
    }
    .mrm-title-input {
      width: 100%;
      box-sizing: border-box;
      padding: 6px 10px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 12.5px;
      font-weight: 550;
    }
    .mrm-title-input:focus {
      outline: 2px solid var(--accent-border);
      outline-offset: 0;
    }
    .mrm-btn-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .mrm-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 5px 10px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 580;
      cursor: pointer;
      white-space: nowrap;
      transition: background 130ms ease, border-color 130ms ease, color 130ms ease;
    }
    .mrm-btn:hover:not(:disabled) {
      background: var(--bg-hover);
      border-color: var(--accent-border);
    }
    .mrm-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .mrm-btn-primary {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .mrm-btn-rec {
      border-color: rgba(239, 68, 68, 0.48);
      color: var(--text-primary);
    }
    .mrm-btn-rec.recording {
      background: rgba(220, 38, 38, 0.18);
      border-color: rgba(239, 68, 68, 0.78);
      color: #fca5a5;
    }
    [data-theme='light'] .mrm-btn-rec.recording {
      background: rgba(220, 38, 38, 0.12);
      border-color: rgba(185, 28, 28, 0.7);
      color: #991b1b;
    }
    .mrm-rec-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #ef4444;
      display: inline-block;
      flex-shrink: 0;
    }
    .mrm-btn-rec.recording .mrm-rec-dot {
      box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.28);
      animation: mrm-pulse 1.35s ease-in-out infinite;
    }
    @keyframes mrm-pulse {
      0%, 100% { box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.32); }
      50% { box-shadow: 0 0 0 6px rgba(239, 68, 68, 0.06); }
    }
    @media (prefers-reduced-motion: reduce) {
      .mrm-btn-rec.recording .mrm-rec-dot {
        animation: none !important;
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
      }
    }
    .mrm-left-scroll {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .mrm-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11px;
      font-weight: 660;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary);
    }
    .mrm-step-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .mrm-step-item {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: start;
      gap: 8px;
      padding: 8px 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      transition: border-color 140ms ease, background 140ms ease, opacity 140ms ease;
    }
    .mrm-step-item.disabled {
      opacity: 0.56;
    }
    .mrm-step-item.replaying {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      box-shadow: 0 0 0 1px var(--accent-border);
    }
    .mrm-step-item.warning {
      border-color: rgba(245, 158, 11, 0.72);
      background: rgba(245, 158, 11, 0.1);
    }
    .mrm-step-warning {
      font-size: 10.5px;
      font-weight: 560;
      color: #fbbf24;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    [data-theme='light'] .mrm-step-warning {
      color: #b45309;
    }
    .mrm-step-check {
      margin-top: 2px;
      accent-color: var(--gold, #d97706);
      cursor: pointer;
    }
    .mrm-step-main {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .mrm-step-top {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .mrm-step-idx {
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    .mrm-kind-pill {
      font-family: var(--font-mono);
      font-size: 9.5px;
      font-weight: 680;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      color: var(--accent-text);
      flex-shrink: 0;
    }
    .mrm-step-label {
      font-size: 12px;
      font-weight: 560;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mrm-step-meta {
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mrm-step-actions {
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }
    .mrm-step-icon-btn {
      appearance: none;
      width: 24px;
      height: 24px;
      border-radius: 5px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 11px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .mrm-step-icon-btn:hover:not(:disabled) {
      background: var(--bg-hover);
      border-color: var(--border-hairline);
      color: var(--text-primary);
    }
    .mrm-step-icon-btn:disabled {
      opacity: 0.3;
      cursor: not-allowed;
    }
    .mrm-empty {
      padding: 18px 14px;
      border-radius: 9px;
      border: 1px dashed var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-secondary);
      font-size: 12px;
      line-height: 1.5;
      text-align: center;
    }
    .mrm-params-box {
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      padding: 9px 10px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .mrm-param-row {
      display: grid;
      grid-template-columns: minmax(90px, 118px) minmax(0, 1fr);
      align-items: center;
      gap: 8px;
    }
    .mrm-param-name {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mrm-param-unit {
      font-size: 10px;
      color: var(--text-muted);
      margin-left: 4px;
    }
    .mrm-param-input {
      width: 100%;
      box-sizing: border-box;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-family: var(--font-mono);
      font-size: 11.5px;
    }
    .mrm-param-input[aria-invalid='true'] {
      border-color: #ef4444;
      box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.22);
    }
    .mrm-right {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--bg-surface-solid);
      overflow: hidden;
    }
    .mrm-preview-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      font-size: 11.5px;
      color: var(--text-secondary);
      flex-wrap: wrap;
    }
    .mrm-preview-scroll {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .mrm-preview-scroll > * {
      flex-shrink: 0;
    }
    .mrm-nb-cell {
      flex-shrink: 0;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      overflow: hidden;
    }
    .mrm-nb-cell-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 11px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      font-size: 11px;
    }
    .mrm-nb-cell-head-left {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .mrm-cell-type-badge {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 680;
      padding: 1px 6px;
      border-radius: 4px;
      text-transform: uppercase;
    }
    .mrm-cell-type-badge.code {
      background: rgba(59, 130, 246, 0.18);
      border: 1px solid rgba(96, 165, 250, 0.45);
      color: #93c5fd;
    }
    .mrm-cell-type-badge.markdown {
      background: rgba(16, 185, 129, 0.16);
      border: 1px solid rgba(52, 211, 153, 0.42);
      color: #6ee7b7;
    }
    [data-theme='light'] .mrm-cell-type-badge.code {
      background: rgba(37, 99, 235, 0.1);
      border-color: rgba(37, 99, 235, 0.35);
      color: #1d4ed8;
    }
    [data-theme='light'] .mrm-cell-type-badge.markdown {
      background: rgba(5, 150, 105, 0.1);
      border-color: rgba(5, 150, 105, 0.35);
      color: #047857;
    }
    .mrm-cell-title {
      font-weight: 600;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mrm-cell-id {
      font-family: var(--font-mono);
      font-size: 10px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    .mrm-nb-md-body {
      padding: 10px 13px;
      font-size: 12px;
      line-height: 1.5;
      color: var(--text-primary);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .mrm-md-h1 {
      font-size: 14.5px;
      font-weight: 700;
      margin: 0;
      color: var(--text-primary);
    }
    .mrm-md-h2 {
      font-size: 13px;
      font-weight: 680;
      margin: 0;
      color: var(--text-primary);
    }
    .mrm-md-h3 {
      font-size: 12.5px;
      font-weight: 640;
      margin: 0;
      color: var(--text-primary);
    }
    .mrm-md-p {
      margin: 0;
      color: var(--text-secondary);
    }
    .mrm-md-table-row {
      display: grid;
      grid-template-columns: 165px minmax(0, 1fr);
      gap: 10px;
      font-size: 11.5px;
      padding: 3px 6px;
      border-bottom: 1px solid var(--border-hairline);
      font-family: var(--font-mono);
    }
    .mrm-md-code {
      margin: 0;
      padding: 8px 10px;
      border-radius: 6px;
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-hairline);
      font-family: var(--font-mono);
      font-size: 11px;
      overflow-x: auto;
      white-space: pre;
      color: var(--text-primary);
    }
    .mrm-inline-code {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 1px 4px;
      border-radius: 4px;
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-hairline);
      color: var(--text-primary);
    }
    .mrm-code-block {
      margin: 0;
      padding: 11px 13px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.52;
      white-space: pre;
      overflow-x: auto;
      color: var(--text-primary);
      background: var(--bg-surface-solid);
    }
    .mrm-code-panel {
      margin: 0;
      padding: 13px 15px;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.54;
      white-space: pre;
      overflow-x: auto;
      color: var(--text-primary);
    }
    .mrm-tok-kw { color: #93c5fd; font-weight: 600; }
    .mrm-tok-str { color: #86efac; }
    .mrm-tok-num { color: #fcd34d; }
    .mrm-tok-comment { color: #94a3b8; font-style: italic; }
    [data-theme='light'] .mrm-tok-kw { color: #1d4ed8; font-weight: 620; }
    [data-theme='light'] .mrm-tok-str { color: #047857; }
    [data-theme='light'] .mrm-tok-num { color: #b45309; }
    [data-theme='light'] .mrm-tok-comment { color: #475569; }
    .mrm-batch-bar {
      display: grid;
      grid-template-columns: 150px minmax(0, 1fr) 175px auto;
      gap: 8px;
      padding: 11px 13px;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      align-items: end;
    }
    @media (max-width: 1040px) {
      .mrm-batch-bar {
        grid-template-columns: 1fr 1fr;
      }
    }
    .mrm-field-col {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .mrm-field-label {
      font-size: 10.5px;
      font-weight: 620;
      color: var(--text-secondary);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .mrm-input,
    .mrm-select {
      width: 100%;
      box-sizing: border-box;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-family: var(--font-mono);
      font-size: 11.5px;
    }
    .mrm-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 16px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-wrap: wrap;
    }
    .mrm-footer-group {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
    }
    .mrm-status-msg {
      font-size: 11.5px;
      color: var(--text-secondary);
      font-family: var(--font-mono);
    }
  `;
  document.head.appendChild(style);
}

export function parseMacroParamInputValue(
  raw: string,
  kind: MacroParam['kind'],
): { ok: true; value: string | number | boolean } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (kind === 'integer') {
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return { ok: false, error: 'Expected a whole integer' };
    }
    const n = Number(trimmed);
    if (!Number.isSafeInteger(n)) {
      return { ok: false, error: 'Integer out of safe range' };
    }
    return { ok: true, value: n };
  }
  if (kind === 'float') {
    if (!trimmed) {
      return { ok: false, error: 'Expected a finite number' };
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      return { ok: false, error: 'Expected a finite number' };
    }
    return { ok: true, value: n };
  }
  if (kind === 'boolean') {
    const low = trimmed.toLowerCase();
    if (low === 'true' || low === '1') return { ok: true, value: true };
    if (low === 'false' || low === '0') return { ok: true, value: false };
    return { ok: false, error: 'Expected true or false' };
  }
  return { ok: true, value: raw };
}

export class MacroRecorderModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openState = false;
  private destroyed = false;
  private activeTab: MacroPreviewTabId = 'ipynb';
  private batchFormat: 'python' | 'ipynb' = 'python';
  private batchSweepParam = 'subhalo_id';
  private batchTargetsRaw = '472, 1280, 488530, 512041';
  private batchOutputCsv = 'halosight_batch_summary.csv';

  private compiledPython: CompiledPythonResponse | null = null;
  private compiledNotebook: CompiledNotebookResponse | null = null;
  private validationReport: ValidationResponse | null = null;
  private batchPlan: BatchPlanResponse | null = null;
  private compileError: string | null = null;
  private compiling = false;
  private replaying = false;
  private compileSeq = 0;
  private importSeq = 0;
  private compileAbortCtrl: AbortController | null = null;
  private replayAbortCtrl: AbortController | null = null;
  private shellAbortCtrl: AbortController | null = null;
  private activeTimers = new Set<ReturnType<typeof setTimeout>>();
  private stepWarnings = new Map<string, string>();
  private activeReplayStepId: string | null = null;
  private openerEl: HTMLElement | null = null;
  private unsubMacroStore: (() => void) | null = null;

  private titleInput!: HTMLInputElement;
  private recordBtn!: HTMLButtonElement;
  private replayBtn!: HTMLButtonElement;
  private stepCountEl!: HTMLElement;
  private shaPillEl!: HTMLElement;
  private stepListEl!: HTMLElement;
  private paramsBoxEl!: HTMLElement;
  private previewMetaEl!: HTMLElement;
  private previewScrollEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private fileInput!: HTMLInputElement;

  constructor(private readonly opts: MacroRecorderModalOptions) {
    ensureMacroRecorderStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop mrm-backdrop';
    this.el.setAttribute('data-modal', 'macro-recorder');
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();

    let lastCompileKey = '';
    this.unsubMacroStore = macroStore.subscribe((state) => {
      if (!this.openState || this.destroyed) return;
      this.renderLeftColumn(state);
      let key = '';
      try {
        key = JSON.stringify([
          state.title,
          state.description,
          state.activeObjectSummary,
          state.steps,
          state.paramOverrides,
        ]);
      } catch {
        return;
      }
      if (key !== lastCompileKey) {
        lastCompileKey = key;
        void this.refreshCompilation();
      }
    });
  }

  private scheduleTimer(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    const safeMs =
      typeof ms === 'number' && Number.isFinite(ms) && ms >= 0
        ? Math.min(ms, MAX_REPLAY_STEP_TIMEOUT_MS)
        : 0;
    const id = setTimeout(() => {
      this.activeTimers.delete(id);
      if (!this.destroyed) {
        fn();
      }
    }, safeMs);
    this.activeTimers.add(id);
    return id;
  }

  private cancelTrackedTimer(id: ReturnType<typeof setTimeout>): void {
    clearTimeout(id);
    this.activeTimers.delete(id);
  }

  private clearActiveTimers(): void {
    for (const id of this.activeTimers) {
      clearTimeout(id);
    }
    this.activeTimers.clear();
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(tab?: MacroPreviewTabId): void {
    if (this.destroyed) return;
    const wasOpen = this.openState;
    if (!wasOpen) {
      this.openerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate();
    if (isValidMacroTab(tab)) this.activeTab = tab;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.syncTabs();
    const activeObj = store.get().activeObject;
    if (activeObj) {
      macroStore.setActiveObjectSummary(`${activeObj.name} (${activeObj.scale})`);
    }
    this.renderLeftColumn(macroStore.get());
    void this.refreshCompilation();
    if (!wasOpen) {
      this.el.querySelector<HTMLElement>('.mrm-card')?.focus({ preventScroll: true });
    }
    uisfx.play('popover-open');
    this._bindRovingTablists();
  }

  cancelReplay(reason = 'Replay cancelled'): void {
    this.clearActiveTimers();
    if (this.replayAbortCtrl && !this.replayAbortCtrl.signal.aborted) {
      this.replayAbortCtrl.abort();
    }
    this.replayAbortCtrl = null;
    this.activeReplayStepId = null;
    if (this.replaying) {
      this.replaying = false;
      macroStore.setReplayingStepId(null);
      this.setReplayButtonActive(false);
      if (this.statusEl) {
        this.statusEl.textContent = reason;
      }
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.importSeq += 1;
    this.compileSeq += 1;
    this.cancelReplay('Replay cancelled (modal closed)');
    this.compileAbortCtrl?.abort();
    this.compileAbortCtrl = null;
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    const opener = this.openerEl;
    this.openerEl = null;
    if (!opts?.silent && opener && document.contains(opener) && typeof opener.focus === 'function') {
      try {
        opener.focus();
      } catch {
        // Ignore focus errors during teardown
      }
    }
    if (!opts?.silent) {
      this.opts.onClose?.();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.close({ silent: true });
    this.clearActiveTimers();
    this.shellAbortCtrl?.abort();
    this.shellAbortCtrl = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unsubMacroStore?.();
    this.unsubMacroStore = null;
    this.stepWarnings.clear();
    if (this.stepListEl) this.stepListEl.innerHTML = '';
    if (this.paramsBoxEl) this.paramsBoxEl.innerHTML = '';
    if (this.previewMetaEl) this.previewMetaEl.innerHTML = '';
    if (this.previewScrollEl) this.previewScrollEl.innerHTML = '';
    this.el?.remove?.();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="mrm-card" role="dialog" aria-modal="true" tabindex="-1" aria-label="Python Macro Recorder and Jupyter Notebook Compiler">
        <div class="mrm-header">
          <div class="mrm-header-left">
            <div class="mrm-title-row">
              <h2 class="mrm-title">Python Macro Recorder &amp; Jupyter Notebook Compiler</h2>
              <span class="mrm-badge">nbformat 4.5</span>
              <span class="mrm-badge mrm-badge-sha" data-slot="sha-pill">SHA-256 pending</span>
            </div>
            <div class="mrm-subtitle">ParaView-style pipeline trace, Parameter lifting, Standalone .py, executable .ipynb &amp; batch sweeps</div>
          </div>
          <div class="mrm-header-right">
            <div class="mrm-tabs" role="tablist" aria-label="Macro output preview tabs">
              <button type="button" id="mrm-tab-ipynb" class="mrm-tab-btn active" role="tab" tabindex="0" aria-controls="mrm-preview-panel" data-tab="ipynb" aria-selected="true">Jupyter .ipynb Preview</button>
              <button type="button" id="mrm-tab-python" class="mrm-tab-btn" role="tab" tabindex="-1" aria-controls="mrm-preview-panel" data-tab="python" aria-selected="false">Python .py</button>
              <button type="button" id="mrm-tab-batch" class="mrm-tab-btn" role="tab" tabindex="-1" aria-controls="mrm-preview-panel" data-tab="batch" aria-selected="false">Batch Sweep</button>
              <button type="button" id="mrm-tab-json" class="mrm-tab-btn" role="tab" tabindex="-1" aria-controls="mrm-preview-panel" data-tab="json" aria-selected="false">.cgs-macro.json</button>
            </div>
            <button type="button" class="icon-btn" data-action="close" aria-label="Close Macro Recorder" data-tip-title="Close" data-tip="Dismiss Macro Recorder (Esc).">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="mrm-body">
          <aside class="mrm-left" aria-label="Recorded Pipeline Steps and Lifted Parameters">
            <div class="mrm-left-controls">
              <input
                type="text"
                class="mrm-title-input"
                data-slot="title-input"
                aria-label="Macro Pipeline Title"
                placeholder="Pipeline title..."
              />
              <div class="mrm-btn-row">
                <button
                  type="button"
                  class="mrm-btn mrm-btn-rec"
                  aria-pressed="false"
                  data-action="toggle-record"
                  data-tip-title="Record Live Studio Actions"
                  data-tip="Toggle ParaView-style live recording of object switches, 3D camera presets, rendering changes, sightlines, and labs."
                >
                  <span class="mrm-rec-dot" aria-hidden="true"></span>
                  <span data-slot="rec-label">Record</span>
                </button>
                <button
                  type="button"
                  class="mrm-btn mrm-btn-primary"
                  data-action="load-demo"
                  data-tip-title="Load Sample CGM Pipeline"
                  data-tip="Populate a 7-step TNG50-1 O VI circumgalactic spectroscopy, Voigt fit, radial profile, and VOTable workflow."
                >Load Sample CGM Pipeline</button>
                <button
                  type="button"
                  class="mrm-btn"
                  data-action="clear"
                  data-tip-title="Clear Pipeline"
                  data-tip="Remove all recorded steps and parameter overrides."
                >Clear</button>
              </div>
            </div>

            <div class="mrm-left-scroll">
              <div class="mrm-section-head">
                <span>Recorded Pipeline Timeline</span>
                <span class="mono" data-slot="step-count">0 steps</span>
              </div>
              <div class="mrm-step-list" data-slot="step-list"></div>

              <div class="mrm-section-head">
                <span>Lifted Parameters (PARAMS)</span>
                <span class="mono">Auto-extracted</span>
              </div>
              <div class="mrm-params-box" data-slot="params-box"></div>
            </div>
          </aside>

          <section id="mrm-preview-panel" class="mrm-right" role="tabpanel" aria-labelledby="mrm-tab-ipynb" aria-label="Compiled Code and Notebook Preview">
            <div class="mrm-preview-meta" data-slot="preview-meta"></div>
            <div class="mrm-preview-scroll" data-slot="preview-scroll"></div>
          </section>
        </div>

        <div class="mrm-footer">
          <div class="mrm-footer-group">
            <button
              type="button"
              class="mrm-btn mrm-btn-primary"
              data-action="download-ipynb"
              data-tip-title="Download Jupyter Notebook (.ipynb)"
              data-tip="Save strictly validated nbformat 4.5 .ipynb ready for JupyterLab or VS Code."
            >Download .ipynb</button>
            <button
              type="button"
              class="mrm-btn"
              data-action="download-py"
              data-tip-title="Download Python Script (.py)"
              data-tip="Save standalone PEP 8 Python script using cgs_client.CgsClient."
            >Download .py</button>
            <button
              type="button"
              class="mrm-btn"
              data-action="copy-code"
              data-tip-title="Copy Current Output"
              data-tip="Copy the active preview tab content to clipboard."
            >Copy Code</button>
            <button
              type="button"
              class="mrm-btn"
              data-action="save-macro"
              data-tip-title="Save .cgs-macro.json"
              data-tip="Export deterministic versioned macro bundle with SHA-256 provenance."
            >Save .cgs-macro.json</button>
            <button
              type="button"
              class="mrm-btn"
              data-action="load-macro"
              data-tip-title="Load .cgs-macro.json"
              data-tip="Import a previously saved .cgs-macro.json pipeline bundle."
            >Load .cgs-macro.json</button>
            <input type="file" accept=".json,.cgs-macro.json" hidden data-slot="file-input" />
          </div>

          <div class="mrm-footer-group">
            <span class="mrm-status-msg" data-slot="status" role="status" aria-live="polite">Ready</span>
            <button
              type="button"
              class="mrm-btn mrm-btn-primary"
              data-action="replay"
              data-tip-title="Replay Pipeline"
              data-tip="Step through every enabled action live inside HaloSight with visual step highlighting."
            >Replay Pipeline</button>
          </div>
        </div>
      </div>
    `;

    this.titleInput = this.el.querySelector('[data-slot="title-input"]')!;
    this.recordBtn = this.el.querySelector('[data-action="toggle-record"]')!;
    this.replayBtn = this.el.querySelector('[data-action="replay"]')!;
    this.stepCountEl = this.el.querySelector('[data-slot="step-count"]')!;
    this.shaPillEl = this.el.querySelector('[data-slot="sha-pill"]')!;
    this.stepListEl = this.el.querySelector('[data-slot="step-list"]')!;
    this.paramsBoxEl = this.el.querySelector('[data-slot="params-box"]')!;
    this.previewMetaEl = this.el.querySelector('[data-slot="preview-meta"]')!;
    this.previewScrollEl = this.el.querySelector('[data-slot="preview-scroll"]')!;
    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.fileInput = this.el.querySelector('[data-slot="file-input"]')!;

    this.shellAbortCtrl?.abort();
    const shellCtrl = new AbortController();
    this.shellAbortCtrl = shellCtrl;
    const listenerOpts = { signal: shellCtrl.signal };

    // Backdrop click closes
    this.el.addEventListener(
      'click',
      (e) => {
        if (e.target === this.el) {
          this.close();
        }
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="close"]')?.addEventListener(
      'click',
      () => {
        this.close();
      },
      listenerOpts,
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const tab = btn.dataset.tab;
          if (!isValidMacroTab(tab) || tab === this.activeTab) return;
          this.activeTab = tab;
          uisfx.play('select');
          this.syncTabs();
          this.renderRightColumn();
        },
        listenerOpts,
      );
    });

    this.titleInput.addEventListener(
      'change',
      () => {
        macroStore.setTitle(this.titleInput.value);
      },
      listenerOpts,
    );

    this.recordBtn.addEventListener(
      'click',
      () => {
        const obj = store.get().activeObject;
        const summary = obj ? `${obj.name} (${obj.scale})` : undefined;
        const nowRec = macroStore.toggleRecording(summary);
        uisfx.play(nowRec ? 'toggle-on' : 'toggle-off');
        this.opts.onNotify?.(
          nowRec ? 'Macro recording started' : 'Macro recording stopped',
          nowRec ? 'Perform 3D, sightline, or lab actions to record' : `${macroStore.get().steps.length} steps captured`,
        );
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="load-demo"]')?.addEventListener(
      'click',
      () => {
        this.stepWarnings.clear();
        uisfx.play('select');
        macroStore.loadDemoPipeline();
        this.opts.onNotify?.('Loaded Sample CGM Pipeline', '7 steps ready for .ipynb / .py / Batch Sweep');
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="clear"]')?.addEventListener(
      'click',
      () => {
        this.stepWarnings.clear();
        uisfx.play('click');
        macroStore.clear();
        if (this.statusEl) {
          this.statusEl.textContent = 'Ready';
        }
        this.opts.onNotify?.('Cleared macro pipeline');
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="download-ipynb"]')?.addEventListener(
      'click',
      () => {
        this.downloadIpynb();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="download-py"]')?.addEventListener(
      'click',
      () => {
        this.downloadPython();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="copy-code"]')?.addEventListener(
      'click',
      () => {
        void this.copyCurrentOutput();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="save-macro"]')?.addEventListener(
      'click',
      () => {
        const jsonText = this.getCanonicalMacroJson();
        if (!jsonText || !isValidJsonObjectString(jsonText)) {
          this.opts.onNotify?.('Export failed', 'Unable to serialize macro pipeline JSON');
          return;
        }
        const slug = this.safeSlug(macroStore.get().title);
        triggerDownload(jsonText, `${slug}.cgs-macro.json`, 'application/json');
        uisfx.play('select');
        this.opts.onNotify?.('Saved .cgs-macro.json', `${slug}.cgs-macro.json`);
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="load-macro"]')?.addEventListener(
      'click',
      () => {
        if (!this.fileInput) return;
        this.fileInput.value = '';
        this.fileInput.click();
      },
      listenerOpts,
    );

    this.fileInput.addEventListener(
      'change',
      () => {
        const file = this.fileInput.files?.[0];
        if (!file) return;
        const seq = ++this.importSeq;
        if (!Number.isFinite(file.size) || file.size < 0 || file.size > MAX_MACRO_BUNDLE_BYTES) {
          const msg = `Macro file size (${String(file.size)} bytes) exceeds maximum allowed (${MAX_MACRO_BUNDLE_BYTES} bytes)`;
          if (this.statusEl) {
            this.statusEl.textContent = `Import failed: ${msg}`;
          }
          this.opts.onNotify?.('Import failed', msg);
          return;
        }
        if (typeof file.text !== 'function') {
          const msg = 'Selected file cannot be read as text';
          if (this.statusEl) {
            this.statusEl.textContent = `Import failed: ${msg}`;
          }
          this.opts.onNotify?.('Import failed', msg);
          return;
        }
        void file
          .text()
          .then((raw) => {
            if (this.destroyed || !this.openState || seq !== this.importSeq) return;
            if (typeof raw !== 'string') {
              const msg = 'Macro file payload must be text JSON';
              if (this.statusEl) this.statusEl.textContent = `Import failed: ${msg}`;
              this.opts.onNotify?.('Import failed', msg);
              return;
            }
            if (raw.length > MAX_MACRO_BUNDLE_BYTES || utf8ByteLength(raw) > MAX_MACRO_BUNDLE_BYTES) {
              const msg = `Macro payload exceeds maximum allowed (${MAX_MACRO_BUNDLE_BYTES} bytes)`;
              if (this.statusEl) this.statusEl.textContent = `Import failed: ${msg}`;
              this.opts.onNotify?.('Import failed', msg);
              return;
            }
            const res = macroStore.importBundle(raw);
            if (res.ok) {
              this.stepWarnings.clear();
              uisfx.play('select');
              if (this.statusEl) {
                this.statusEl.textContent = `Imported ${res.stepCount ?? 0} steps`;
              }
              this.opts.onNotify?.('Imported .cgs-macro.json', `${res.stepCount ?? 0} steps loaded`);
            } else {
              const errMsg = res.error ?? 'Invalid bundle';
              if (this.statusEl) {
                this.statusEl.textContent = `Import failed: ${errMsg}`;
              }
              this.opts.onNotify?.('Import failed', errMsg);
            }
          })
          .catch((err) => {
            if (this.destroyed || !this.openState || seq !== this.importSeq) return;
            const msg = err instanceof Error ? err.message : String(err);
            if (this.statusEl) {
              this.statusEl.textContent = `Failed to read macro file: ${msg}`;
            }
            this.opts.onNotify?.('Failed to read macro file', msg);
          });
      },
      listenerOpts,
    );

    this.replayBtn.addEventListener(
      'click',
      () => {
        if (this.replaying) {
          this.cancelReplay('Pipeline replay stopped by user');
          this.opts.onNotify?.('Pipeline replay stopped', 'Cancelled remaining macro steps');
          return;
        }
        void this.replayPipeline();
      },
      listenerOpts,
    );
  }

  private safeSlug(raw: string): string {
    const clean = raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return clean || 'cgs-pipeline';
  }

  private syncTabs(): void {
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (btn) => btn.dataset.tab === this.activeTab,
    );
    const panel = this.el?.querySelector?.<HTMLElement>('#mrm-preview-panel');
    if (panel) {
      panel.setAttribute('aria-labelledby', `mrm-tab-${this.activeTab}`);
    }
  }

  private renderLeftColumn(state: MacroStoreState): void {
    if (this.destroyed || !this.stepListEl || !this.stepCountEl) return;
    if (this.titleInput && document.activeElement !== this.titleInput) {
      this.titleInput.value = state.title;
    }

    if (this.recordBtn) {
      this.recordBtn.classList.toggle('recording', state.isRecording);
      this.recordBtn.setAttribute('aria-pressed', String(state.isRecording));
      const recLabel = this.recordBtn.querySelector('[data-slot="rec-label"]');
      if (recLabel) {
        recLabel.textContent = state.isRecording ? 'Stop Recording' : 'Record';
      }
    }

    const enabledCount = state.steps.filter((s) => s.enabled).length;
    this.stepCountEl.textContent = `${enabledCount}/${state.steps.length} enabled`;

    if (state.steps.length === 0) {
      this.stepListEl.innerHTML = `
        <div class="mrm-empty">
          No steps recorded yet.<br />
          Click <strong>Record</strong> and interact with HaloSight, or click <strong>Load Sample CGM Pipeline</strong> to explore instant <code>.ipynb</code> &amp; <code>.py</code> compilation.
        </div>
      `;
    } else {
      this.stepListEl.innerHTML = state.steps
        .map((step, idx) => {
          const isReplaying = state.replayingStepId === step.id;
          const warningMsg = this.stepWarnings.get(step.id);
          const warningHtml = warningMsg
            ? `<div class="mrm-step-warning" data-tooltip="${escapeHtml(warningMsg)}">${escapeHtml(warningMsg)}</div>`
            : '';
          return `
            <div class="mrm-step-item ${step.enabled ? '' : 'disabled'} ${isReplaying ? 'replaying' : ''} ${warningMsg ? 'warning' : ''}" data-step-id="${escapeHtml(step.id)}">
              <input
                type="checkbox"
                class="mrm-step-check"
                data-step-toggle="${escapeHtml(step.id)}"
                ${step.enabled ? 'checked' : ''}
                aria-label="Enable step ${idx + 1}: ${escapeHtml(step.label)}"
              />
              <div class="mrm-step-main">
                <div class="mrm-step-top">
                  <span class="mrm-step-idx">#${idx + 1}</span>
                  <span class="mrm-kind-pill">${escapeHtml(stepKindBadge(step.kind?.type))}</span>
                  <span class="mrm-step-label" data-tooltip="${escapeHtml(step.label)}">${escapeHtml(step.label)}</span>
                </div>
                <div class="mrm-step-meta" data-tooltip="${escapeHtml(describeMacroStep(step))}">${escapeHtml(describeMacroStep(step))}</div>
                ${warningHtml}
              </div>
              <div class="mrm-step-actions">
                <button type="button" class="mrm-step-icon-btn" data-step-up="${escapeHtml(step.id)}" ${idx === 0 ? 'disabled' : ''} aria-label="Move step up" data-tooltip="Move up">↑</button>
                <button type="button" class="mrm-step-icon-btn" data-step-down="${escapeHtml(step.id)}" ${idx === state.steps.length - 1 ? 'disabled' : ''} aria-label="Move step down" data-tooltip="Move down">↓</button>
                <button type="button" class="mrm-step-icon-btn" data-step-del="${escapeHtml(step.id)}" aria-label="Delete step" data-tooltip="Delete step">✕</button>
              </div>
            </div>
          `;
        })
        .join('');

      this.stepListEl.querySelectorAll<HTMLInputElement>('[data-step-toggle]').forEach((cb) => {
        cb.addEventListener('change', () => {
          macroStore.toggleStep(cb.dataset.stepToggle!);
        });
      });
      this.stepListEl.querySelectorAll<HTMLButtonElement>('[data-step-up]').forEach((btn) => {
        btn.addEventListener('click', () => macroStore.moveStep(btn.dataset.stepUp!, 'up'));
      });
      this.stepListEl.querySelectorAll<HTMLButtonElement>('[data-step-down]').forEach((btn) => {
        btn.addEventListener('click', () => macroStore.moveStep(btn.dataset.stepDown!, 'down'));
      });
      this.stepListEl.querySelectorAll<HTMLButtonElement>('[data-step-del]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.stepDel!;
          this.stepWarnings.delete(id);
          macroStore.removeStep(id);
        });
      });
    }

    this.renderLiftedParams();
  }

  private renderLiftedParams(): void {
    if (!this.paramsBoxEl) return;
    const lifted =
      this.validationReport?.lifted_params ??
      this.compiledNotebook?.lifted_params ??
      this.compiledPython?.lifted_params ??
      [];
    if (lifted.length === 0) {
      this.paramsBoxEl.innerHTML = `
        <div style="font-size:11.5px;color:var(--text-secondary);">
          Parameters (object_id, sim, snapshot, subhalo_id, ion, impact_kpc, redshift) will lift automatically once steps are recorded.
        </div>
      `;
      return;
    }

    this.paramsBoxEl.innerHTML = lifted
      .map((p) => {
        const valStr = String(p.value ?? '');
        const unitHtml = p.unit ? `<span class="mrm-param-unit">[${escapeHtml(p.unit)}]</span>` : '';
        return `
          <label class="mrm-param-row" data-tooltip="${escapeHtml(p.description || p.label)}">
            <span class="mrm-param-name">${escapeHtml(p.name)}${unitHtml}</span>
            <input
              type="text"
              class="mrm-param-input"
              data-param-name="${escapeHtml(p.name)}"
              data-param-kind="${escapeHtml(p.kind)}"
              value="${escapeHtml(valStr)}"
            />
          </label>
        `;
      })
      .join('');

    this.paramsBoxEl.querySelectorAll<HTMLInputElement>('[data-param-name]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const name = inp.dataset.paramName;
        if (!name) return;
        const kind = (inp.dataset.paramKind ?? 'string') as MacroParam['kind'];
        const existing = lifted.find((p) => p.name === name);
        const priorVal = macroStore.get().paramOverrides[name]?.value ?? existing?.value ?? '';
        const parsed = parseMacroParamInputValue(inp.value, kind);
        if (!parsed.ok) {
          inp.setAttribute('aria-invalid', 'true');
          inp.value = String(priorVal);
          if (this.statusEl) {
            this.statusEl.textContent = `Invalid ${kind} for "${name}": ${parsed.error}`;
          }
          this.opts.onNotify?.(
            `Invalid parameter "${name}"`,
            `${parsed.error}; kept previous value (${String(priorVal)})`,
          );
          return;
        }
        inp.removeAttribute('aria-invalid');
        macroStore.setParamOverride({
          name,
          label: existing?.label ?? name,
          kind,
          value: parsed.value,
          unit: existing?.unit ?? null,
          description: existing?.description ?? '',
        });
      });
    });
  }

  private async refreshCompilation(): Promise<void> {
    if (this.destroyed || !this.openState) return;
    const seq = ++this.compileSeq;
    this.compileAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.compileAbortCtrl = ctrl;
    const payload = macroStore.buildPipelinePayload();
    this.compiling = true;
    this.compileError = null;
    if (this.statusEl) {
      this.statusEl.textContent = 'Compiling via Rust core...';
    }

    const targets = parseBatchTargets(this.batchTargetsRaw, this.batchSweepParam);
    const safeTargets = targets.length > 0 ? targets : [472, 1280, 488530];

    try {
      const [valRes, pyRes, nbRes, batchRes] = await Promise.all([
        fetch(`${API_BASE}/api/macro/validate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({ pipeline: payload }),
        }),
        fetch(`${API_BASE}/api/macro/compile-python`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({ pipeline: payload }),
        }),
        fetch(`${API_BASE}/api/macro/compile-ipynb`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({ pipeline: payload }),
        }),
        fetch(`${API_BASE}/api/macro/batch-plan`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            pipeline: payload,
            sweep_param: this.batchSweepParam,
            targets: safeTargets,
            output_csv: this.batchOutputCsv || 'halosight_batch_summary.csv',
          }),
        }),
      ]);

      if (ctrl.signal.aborted || seq !== this.compileSeq || !this.openState) return;

      if (!valRes.ok || !pyRes.ok || !nbRes.ok) {
        const failedRes = [valRes, pyRes, nbRes].find((r) => !r.ok) ?? pyRes;
        const errBody = await failedRes.text();
        throw new Error(errBody || `HTTP ${failedRes.status}`);
      }

      const valParsed = normalizeValidationReport(await valRes.json());
      const pyParsed = normalizeCompiledPython(await pyRes.json());
      const nbParsed = normalizeCompiledNotebook(await nbRes.json());
      const batchParsed = batchRes.ok ? normalizeBatchPlan(await batchRes.json()) : null;
      if (ctrl.signal.aborted || seq !== this.compileSeq || !this.openState || this.destroyed) return;
      if (!valParsed || !pyParsed || !nbParsed) {
        throw new Error('Malformed compiler response payload');
      }

      this.validationReport = valParsed;
      this.compiledPython = pyParsed;
      this.compiledNotebook = nbParsed;
      this.batchPlan = batchParsed;

      const sha = valParsed.computed_sha256;
      macroStore.setLastSha256(sha);
      if (this.shaPillEl) {
        this.shaPillEl.textContent = `SHA-256 ${sha.slice(0, 12)}`;
        this.shaPillEl.dataset.tooltip = `Canonical pipeline SHA-256: ${sha}`;
      }
      if (this.statusEl) {
        this.statusEl.textContent = `Compiled ${nbParsed.cell_count} cells, ${pyParsed.line_count} py lines`;
      }
      this.renderLiftedParams();
    } catch (err) {
      if (ctrl.signal.aborted || seq !== this.compileSeq || !this.openState || this.destroyed) return;
      this.compileError = err instanceof Error ? err.message : String(err);
      if (this.statusEl) {
        this.statusEl.textContent = 'Compiler offline or validation error';
      }
    } finally {
      if (this.compileAbortCtrl === ctrl) {
        this.compileAbortCtrl = null;
      }
      if (seq === this.compileSeq && !ctrl.signal.aborted && this.openState && !this.destroyed) {
        this.compiling = false;
        this.renderRightColumn();
      }
    }
  }

  private renderRightColumn(): void {
    if (!this.previewMetaEl || !this.previewScrollEl) return;
    if (this.compileError) {
      this.previewMetaEl.innerHTML = `<span>Compiler notice</span>`;
      this.previewScrollEl.innerHTML = `
        <div class="mrm-empty">
          Could not reach Rust macro compiler endpoint: <code>${escapeHtml(this.compileError)}</code>
        </div>
      `;
      return;
    }

    if (this.activeTab === 'ipynb') {
      const nb = this.compiledNotebook;
      if (!nb) {
        this.previewMetaEl.innerHTML = `<span>Jupyter Notebook (.ipynb)</span>`;
        this.previewScrollEl.innerHTML = `<div class="mrm-empty">${this.compiling ? 'Compiling nbformat 4.5 notebook...' : 'No notebook compiled yet.'}</div>`;
        return;
      }
      const labs = Array.isArray(nb.referenced_labs) ? nb.referenced_labs : [];
      const cells = Array.isArray(nb.cells) ? nb.cells : [];
      this.previewMetaEl.innerHTML = `
        <span><strong>${escapeHtml(nb.filename)}</strong>, nbformat ${sanitizeFiniteNonNegInt(nb.nbformat, 4)}.${sanitizeFiniteNonNegInt(nb.nbformat_minor, 5)}, ${sanitizeFiniteNonNegInt(nb.cell_count, cells.length)} cells</span>
        <span class="mono">${escapeHtml(labs.join(', ') || 'Ready')}</span>
      `;
      this.previewScrollEl.innerHTML = cells
        .map((cell, idx) => {
          const isCode = cell.cell_type === 'code';
          const badge = isCode ? `Code [${idx + 1}]` : 'Markdown';
          const bodyHtml = isCode
            ? `<pre class="mrm-code-block">${highlightPythonHtml(cell.source_text)}</pre>`
            : `<div class="mrm-nb-md-body">${renderMarkdownPreviewHtml(cell.source_text)}</div>`;
          return `
            <article class="mrm-nb-cell">
              <div class="mrm-nb-cell-head">
                <div class="mrm-nb-cell-head-left">
                  <span class="mrm-cell-type-badge ${isCode ? 'code' : 'markdown'}">${escapeHtml(badge)}</span>
                  <span class="mrm-cell-title">${escapeHtml(cell.title)}</span>
                </div>
                <span class="mrm-cell-id">${escapeHtml(cell.id)}</span>
              </div>
              ${bodyHtml}
            </article>
          `;
        })
        .join('');
      return;
    }

    if (this.activeTab === 'python') {
      const py = this.compiledPython;
      if (!py) {
        this.previewMetaEl.innerHTML = `<span>Standalone PEP 8 Python (.py)</span>`;
        this.previewScrollEl.innerHTML = `<div class="mrm-empty">${this.compiling ? 'Compiling Python script...' : 'No script compiled yet.'}</div>`;
        return;
      }
      const paramCount = Array.isArray(py.lifted_params) ? py.lifted_params.length : 0;
      this.previewMetaEl.innerHTML = `
        <span><strong>${escapeHtml(py.filename)}</strong>, ${sanitizeFiniteNonNegInt(py.line_count, 0)} lines, PEP 8 + CgsClient</span>
        <span class="mono">${paramCount} lifted PARAMS</span>
      `;
      this.previewScrollEl.innerHTML = `<pre class="mrm-code-panel">${highlightPythonHtml(py.python_script)}</pre>`;
      return;
    }

    if (this.activeTab === 'batch') {
      const batch = this.batchPlan;
      const safeTargetCount = batch ? sanitizeFiniteNonNegInt(batch.target_count, 0) : 0;
      this.previewMetaEl.innerHTML = `
        <span>Multi-Object Batch Sweep Compiler, CSV Aggregation</span>
        <span class="mono">${batch ? `${safeTargetCount} targets -> ${escapeHtml(batch.output_csv)}` : 'Configure sweep targets below'}</span>
      `;

      const sweepOptions = ['subhalo_id', 'object_id', 'snapshot', 'impact_kpc', 'redshift'];
      const optionsHtml = sweepOptions
        .map(
          (k) =>
            `<option value="${k}" ${k === this.batchSweepParam ? 'selected' : ''}>${k}</option>`,
        )
        .join('');

      const batchBodyHtml = batch
        ? this.batchFormat === 'python'
          ? `<pre class="mrm-code-panel">${highlightPythonHtml(batch.python_script)}</pre>`
          : `<pre class="mrm-code-panel">${escapeHtml(batch.ipynb_json)}</pre>`
        : `<div class="mrm-empty">Enter one or more comma-separated target values above to compile a batch sweep script and notebook.</div>`;

      this.previewScrollEl.innerHTML = `
        <div class="mrm-batch-bar">
          <label class="mrm-field-col">
            <span class="mrm-field-label">Sweep Parameter</span>
            <select class="mrm-select" data-batch-param>${optionsHtml}</select>
          </label>
          <label class="mrm-field-col">
            <span class="mrm-field-label">Target IDs / Values (comma-separated)</span>
            <input type="text" class="mrm-input" data-batch-targets value="${escapeHtml(this.batchTargetsRaw)}" placeholder="472, 1280, 488530" />
          </label>
          <label class="mrm-field-col">
            <span class="mrm-field-label">Output CSV</span>
            <input type="text" class="mrm-input" data-batch-csv value="${escapeHtml(this.batchOutputCsv)}" />
          </label>
          <div class="mrm-btn-row">
            <button type="button" class="mrm-btn ${this.batchFormat === 'python' ? 'mrm-btn-primary' : ''}" aria-pressed="${this.batchFormat === 'python'}" data-batch-fmt="python">.py</button>
            <button type="button" class="mrm-btn ${this.batchFormat === 'ipynb' ? 'mrm-btn-primary' : ''}" aria-pressed="${this.batchFormat === 'ipynb'}" data-batch-fmt="ipynb">.ipynb</button>
            <button type="button" class="mrm-btn mrm-btn-primary" data-batch-apply>Compile Sweep</button>
          </div>
        </div>
        ${batchBodyHtml}
      `;

      const paramSel = this.previewScrollEl.querySelector<HTMLSelectElement>('[data-batch-param]');
      const targetsInp = this.previewScrollEl.querySelector<HTMLInputElement>('[data-batch-targets]');
      const csvInp = this.previewScrollEl.querySelector<HTMLInputElement>('[data-batch-csv]');

      const applyBatch = () => {
        if (paramSel) this.batchSweepParam = paramSel.value;
        if (targetsInp) this.batchTargetsRaw = targetsInp.value;
        if (csvInp) this.batchOutputCsv = csvInp.value.trim() || 'halosight_batch_summary.csv';
        void this.refreshCompilation();
      };

      paramSel?.addEventListener('change', applyBatch);
      targetsInp?.addEventListener('change', applyBatch);
      targetsInp?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyBatch();
      });
      csvInp?.addEventListener('change', applyBatch);
      csvInp?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyBatch();
      });
      this.previewScrollEl.querySelector('[data-batch-apply]')?.addEventListener('click', applyBatch);
      this.previewScrollEl.querySelectorAll<HTMLButtonElement>('[data-batch-fmt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const fmt = btn.dataset.batchFmt;
          if (fmt !== 'python' && fmt !== 'ipynb') return;
          this.batchFormat = fmt;
          this.renderRightColumn();
        });
      });
      return;
    }

    // JSON tab (`.cgs-macro.json`)
    const jsonText = this.getCanonicalMacroJson();
    const valid = this.validationReport?.valid ?? true;
    const verified = this.validationReport?.integrity_verified ?? true;
    const shaPreview =
      typeof this.validationReport?.computed_sha256 === 'string'
        ? this.validationReport.computed_sha256.slice(0, 16)
        : 'pending';
    this.previewMetaEl.innerHTML = `
      <span><strong>.cgs-macro.json</strong>, schema v1.0, ${valid ? 'Schema Valid' : 'Schema Errors'}, ${verified ? 'SHA-256 Verified' : 'Edited'}</span>
      <span class="mono">${escapeHtml(shaPreview)}</span>
    `;
    this.previewScrollEl.innerHTML = `<pre class="mrm-code-panel">${escapeHtml(jsonText)}</pre>`;
  }

  private getCanonicalMacroJson(): string {
    const normalized = this.validationReport?.normalized_pipeline;
    if (isPlainRecord(normalized)) {
      try {
        return JSON.stringify(normalized, null, 2);
      } catch {
        // Fall through to local store export
      }
    }
    return macroStore.exportBundle();
  }

  private downloadIpynb(): void {
    if (this.activeTab === 'batch' && this.batchPlan) {
      if (
        typeof this.batchPlan.ipynb_json !== 'string' ||
        !isValidJsonObjectString(this.batchPlan.ipynb_json)
      ) {
        this.opts.onNotify?.('Notebook export invalid', 'Batch .ipynb payload is not valid JSON');
        return;
      }
      triggerDownload(
        this.batchPlan.ipynb_json,
        this.batchPlan.ipynb_filename || 'batch_sweep.ipynb',
        'application/x-ipynb+json',
      );
      uisfx.play('select');
      this.opts.onNotify?.('Downloaded Batch .ipynb', this.batchPlan.ipynb_filename);
      return;
    }
    if (
      !this.compiledNotebook ||
      typeof this.compiledNotebook.ipynb_json !== 'string' ||
      !isValidJsonObjectString(this.compiledNotebook.ipynb_json)
    ) {
      this.opts.onNotify?.('Notebook not ready', 'Add or load steps first');
      return;
    }
    triggerDownload(
      this.compiledNotebook.ipynb_json,
      this.compiledNotebook.filename || 'macro.ipynb',
      'application/x-ipynb+json',
    );
    uisfx.play('select');
    this.opts.onNotify?.('Downloaded Jupyter Notebook', this.compiledNotebook.filename);
  }

  private downloadPython(): void {
    if (this.activeTab === 'batch' && this.batchPlan) {
      if (
        typeof this.batchPlan.python_script !== 'string' ||
        this.batchPlan.python_script.trim().length === 0
      ) {
        this.opts.onNotify?.('Python script not ready', 'Compile batch sweep first');
        return;
      }
      triggerDownload(
        this.batchPlan.python_script,
        this.batchPlan.python_filename || 'batch_sweep.py',
        'text/x-python',
      );
      uisfx.play('select');
      this.opts.onNotify?.('Downloaded Batch .py', this.batchPlan.python_filename);
      return;
    }
    if (
      !this.compiledPython ||
      typeof this.compiledPython.python_script !== 'string' ||
      this.compiledPython.python_script.trim().length === 0
    ) {
      this.opts.onNotify?.('Python script not ready', 'Add or load steps first');
      return;
    }
    triggerDownload(
      this.compiledPython.python_script,
      this.compiledPython.filename || 'macro.py',
      'text/x-python',
    );
    uisfx.play('select');
    this.opts.onNotify?.('Downloaded Python Script', this.compiledPython.filename);
  }

  private async copyCurrentOutput(): Promise<void> {
    let text = '';
    let label = 'output';
    if (this.activeTab === 'ipynb' && this.compiledNotebook) {
      text = this.compiledNotebook.ipynb_json;
      label = this.compiledNotebook.filename;
    } else if (this.activeTab === 'python' && this.compiledPython) {
      text = this.compiledPython.python_script;
      label = this.compiledPython.filename;
    } else if (this.activeTab === 'batch' && this.batchPlan) {
      text =
        this.batchFormat === 'python'
          ? this.batchPlan.python_script
          : this.batchPlan.ipynb_json;
      label =
        this.batchFormat === 'python'
          ? this.batchPlan.python_filename
          : this.batchPlan.ipynb_filename;
    } else {
      text = this.getCanonicalMacroJson();
      label = '.cgs-macro.json';
    }
    if (typeof text !== 'string' || !text) return;
    let ok = false;
    try {
      ok = await copyTextToClipboard(text);
    } catch {
      ok = false;
    }
    uisfx.play(ok ? 'select' : 'click');
    this.opts.onNotify?.(ok ? 'Copied to clipboard' : 'Copy unavailable', label);
  }

  private sleepWithSignal(ms: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || this.destroyed) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const onAbort = () => {
        this.cancelTrackedTimer(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(false);
      };
      timer = this.scheduleTimer(() => {
        signal.removeEventListener('abort', onAbort);
        resolve(!signal.aborted && !this.destroyed);
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private setReplayButtonActive(active: boolean): void {
    if (!this.replayBtn) return;
    this.replayBtn.disabled = false;
    this.replayBtn.textContent = active ? 'Stop Replay' : 'Replay Pipeline';
    this.replayBtn.classList.toggle('mrm-btn-rec', active);
    this.replayBtn.classList.toggle('mrm-btn-primary', !active);
  }

  private async runStepWithGuard(
    step: MacroStep,
    signal: AbortSignal,
  ): Promise<MacroReplayStepResult | void> {
    if (typeof this.opts?.onReplayStep !== 'function') {
      throw new Error('Replay handler is unavailable');
    }
    const kindCheck = validateMacroStepKind(step.kind);
    if (!kindCheck.ok) {
      return { applied: false, detail: kindCheck.error };
    }

    const stepCtrl = new AbortController();
    const timeoutMs =
      typeof this.opts.stepTimeoutMs === 'number' &&
      Number.isFinite(this.opts.stepTimeoutMs) &&
      this.opts.stepTimeoutMs > 0
        ? Math.min(this.opts.stepTimeoutMs, MAX_REPLAY_STEP_TIMEOUT_MS)
        : DEFAULT_REPLAY_STEP_TIMEOUT_MS;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    const rawPromise = Promise.resolve().then(() => this.opts.onReplayStep(step, stepCtrl.signal));
    // Prevent unhandled rejections if the callback settles after abort or timeout.
    rawPromise.catch(() => {});

    const racePromise = new Promise<MacroReplayStepResult | void>((resolve, reject) => {
      if (signal.aborted || this.destroyed) {
        stepCtrl.abort();
        resolve({ applied: false, detail: 'Cancelled' });
        return;
      }

      const cleanup = () => {
        if (timer !== undefined) {
          this.cancelTrackedTimer(timer);
          timer = undefined;
        }
        if (onAbort) {
          signal.removeEventListener('abort', onAbort);
          onAbort = undefined;
        }
      };

      onAbort = () => {
        cleanup();
        stepCtrl.abort();
        resolve({ applied: false, detail: 'Cancelled' });
      };
      signal.addEventListener('abort', onAbort, { once: true });

      timer = this.scheduleTimer(() => {
        cleanup();
        stepCtrl.abort();
        reject(new Error(`Step "${step.label}" timed out after ${timeoutMs}ms (stale target or unresponsive action)`));
      }, timeoutMs);

      rawPromise.then(
        (res) => {
          cleanup();
          resolve(res);
        },
        (err) => {
          cleanup();
          reject(err);
        },
      );
    });

    return racePromise;
  }

  private async executeReplaySteps(
    enabledSteps: MacroStep[],
    signal: AbortSignal,
  ): Promise<{ applied: number; skipped: number; total: number; issues: string[] }> {
    let applied = 0;
    let skipped = 0;
    let total = enabledSteps.length;
    const issues: string[] = [];
    const delayMs =
      typeof this.opts.stepDelayMs === 'number' &&
      Number.isFinite(this.opts.stepDelayMs) &&
      this.opts.stepDelayMs >= 0
        ? Math.min(this.opts.stepDelayMs, MAX_REPLAY_STEP_DELAY_MS)
        : DEFAULT_REPLAY_STEP_DELAY_MS;

    for (let i = 0; i < enabledSteps.length; i += 1) {
      if (signal.aborted || !this.openState || this.destroyed) break;
      const snapshotStep = enabledSteps[i];
      const liveStep = macroStore.get().steps.find((s) => s.id === snapshotStep.id);
      if (!liveStep) {
        const reason = 'Step removed during replay';
        this.stepWarnings.set(snapshotStep.id, reason);
        issues.push(`${snapshotStep.label}: ${reason}`);
        skipped += 1;
        continue;
      }
      if (!liveStep.enabled) {
        total = Math.max(0, total - 1);
        continue;
      }

      this.activeReplayStepId = liveStep.id;
      macroStore.setReplayingStepId(liveStep.id);
      if (this.statusEl) {
        this.statusEl.textContent = `Replaying ${i + 1}/${enabledSteps.length}: ${liveStep.label}`;
      }
      const stepResult = await this.runStepWithGuard(liveStep, signal);
      if (signal.aborted || !this.openState || this.destroyed) break;
      if (stepResult && typeof stepResult === 'object' && stepResult.applied === false) {
        const reason =
          typeof stepResult.detail === 'string' && stepResult.detail.trim()
            ? stepResult.detail.trim()
            : 'Target or selector unavailable';
        this.stepWarnings.set(liveStep.id, reason);
        issues.push(`${liveStep.label}: ${reason}`);
        skipped += 1;
      } else {
        applied += 1;
      }
      const waited = await this.sleepWithSignal(delayMs, signal);
      if (!waited || signal.aborted || !this.openState || this.destroyed) break;
    }
    return { applied, skipped, total, issues };
  }

  private finishReplayResult(
    applied: number,
    skipped: number,
    total: number,
    issues: string[],
  ): void {
    if (total === 0 && applied === 0 && skipped === 0) {
      if (this.statusEl) this.statusEl.textContent = 'Replay finished: no enabled steps remaining';
      this.opts.onNotify?.('Pipeline replay complete', 'No enabled steps remaining');
      return;
    }
    if (applied === 0 && skipped > 0) {
      const detail = issues.join('; ') || 'No steps could be applied';
      if (this.statusEl) {
        this.statusEl.textContent = `Pipeline replay failed: 0/${total} applied (${issues[0] ?? 'target unavailable'})`;
      }
      this.opts.onNotify?.('Pipeline replay failed', detail);
      return;
    }
    if (skipped > 0) {
      if (this.statusEl) {
        this.statusEl.textContent = `Replayed ${applied}/${total} steps (${skipped} skipped: ${issues[0] ?? 'target unavailable'})`;
      }
      this.opts.onNotify?.(
        'Pipeline replay completed with warnings',
        `${applied} applied, ${skipped} skipped: ${issues.join('; ')}`,
      );
      return;
    }
    if (this.statusEl) this.statusEl.textContent = `Replayed ${applied} steps cleanly`;
    this.opts.onNotify?.('Pipeline replay complete', `${applied} steps applied`);
  }

  private async replayPipeline(): Promise<void> {
    if (this.replaying || !this.openState || this.destroyed) return;
    const enabledSteps = macroStore.get().steps.filter((s) => s.enabled);
    if (enabledSteps.length === 0) {
      if (this.statusEl) this.statusEl.textContent = 'Nothing to replay: enable at least one step';
      this.opts.onNotify?.('Nothing to replay', 'Enable at least one recorded step');
      return;
    }
    const ctrl = new AbortController();
    this.replayAbortCtrl = ctrl;
    this.replaying = true;
    this.stepWarnings.clear();
    this.activeReplayStepId = null;
    this.setReplayButtonActive(true);
    const wasRecording = macroStore.get().isRecording;
    if (wasRecording) macroStore.stop();

    try {
      const { applied, skipped, total, issues } = await this.executeReplaySteps(enabledSteps, ctrl.signal);
      if (!ctrl.signal.aborted && this.openState && !this.destroyed) {
        this.finishReplayResult(applied, skipped, total, issues);
      }
    } catch (err) {
      if (!ctrl.signal.aborted && this.openState && !this.destroyed) {
        const msg = err instanceof Error ? err.message : String(err);
        if (this.activeReplayStepId) this.stepWarnings.set(this.activeReplayStepId, msg);
        if (this.statusEl) this.statusEl.textContent = `Pipeline replay failed: ${msg}`;
        this.opts.onNotify?.('Pipeline replay failed', msg);
      }
    } finally {
      const wasAborted = ctrl.signal.aborted;
      const ownsReplay = this.replayAbortCtrl === ctrl;
      if (ownsReplay) {
        this.replayAbortCtrl = null;
        this.activeReplayStepId = null;
        macroStore.setReplayingStepId(null);
        if (wasRecording && !wasAborted && this.openState) macroStore.start();
        this.replaying = false;
        this.setReplayButtonActive(false);
        if (this.openState && !this.destroyed) this.renderLeftColumn(macroStore.get());
      }
    }
  }
}
