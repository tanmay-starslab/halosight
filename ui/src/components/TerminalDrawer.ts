import '../styles/terminal-drawer.css';
import { API_BASE } from '../api/client';
import { lockGlobalCursor, setElementCursor } from '../lib/cursorState';
import { ModalFocusTrap, resolveModalOpenerElement } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { terminalPresetState } from '../lib/controlRules';
import { isPtyShellTarget } from '../lib/shortcutKeys';
import { settingsStore, type StudioSettings } from '../state/settingsStore';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';

export interface TerminalStatusPayload {
  enabled: boolean;
  shell?: string;
  cwd?: string;
  requires_auth: boolean;
  loopback_bind?: boolean;
  max_output_bytes?: number;
  default_timeout_secs?: number;
  max_timeout_secs?: number;
  disabled_reason?: string | null;
}

export interface TerminalExecPayload {
  command: string;
  cwd: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timed_out: boolean;
  duration_ms: number;
}

export interface TerminalPreset {
  readonly id: string;
  readonly label: string;
  readonly command: string;
}

export interface TerminalEntry {
  id: string;
  command: string;
  cwd: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timed_out: boolean;
  duration_ms: number;
  error?: string;
  savedArtifactLabel?: string;
}

export interface TerminalDrawerOptions {
  apiBase?: string;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
  /** Set false when ModalManager owns focus restoration on close. */
  restoreFocusOnClose?: boolean;
}

export const MAX_TERMINAL_DRAWER_ENTRIES = 50;
export const MAX_TERMINAL_ENTRY_OUTPUT_CHARS = 512 * 1024;
export const MAX_TERMINAL_DRAWER_TOTAL_CHARS = 2 * 1024 * 1024;
export const MAX_TERMINAL_COMMAND_CHARS = 8192;
export const MAX_TERMINAL_ERROR_CHARS = 4096;
export const TERMINAL_MIN_HEIGHT_PX = 180;
/** Matches settingsStore.clampTerminalHeightPx upper bound (520px) so dragged heights persist without snap-back. */
export const TERMINAL_MAX_HEIGHT_PX = 520;

function truncateTerminalText(text: string, maxChars: number): { text: string; truncated: boolean } {
  const raw = typeof text === 'string' ? text : '';
  if (raw.length <= maxChars) return { text: raw, truncated: false };
  let end = maxChars;
  if (end > 0) {
    const code = raw.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return { text: raw.slice(0, end), truncated: true };
}

export function clampTerminalHeightPx(heightPx: number, viewportHeight = 900): number {
  const maxAllowed = Math.max(
    TERMINAL_MIN_HEIGHT_PX,
    Math.min(TERMINAL_MAX_HEIGHT_PX, Math.round(viewportHeight * 0.78)),
  );
  if (!Number.isFinite(heightPx)) return 360;
  return Math.max(TERMINAL_MIN_HEIGHT_PX, Math.min(maxAllowed, Math.round(heightPx)));
}

/**
 * Determine whether an Escape keydown event should close the TerminalDrawer.
 * Returns false during IME composition or when focus/target is inside an interactive
 * xterm/PTY shell so terminal applications (vim, less, fzf, readline) receive ESC intact.
 */
export function shouldTerminalEscapeClose(
  ev: {
    key?: string;
    isComposing?: boolean;
    keyCode?: number;
    defaultPrevented?: boolean;
    target?: EventTarget | null;
  },
  opts?: { ignoreDefaultPrevented?: boolean },
): boolean {
  if (ev.key !== 'Escape') return false;
  if (!opts?.ignoreDefaultPrevented && ev.defaultPrevented) return false;
  if (ev.isComposing || ev.keyCode === 229) return false;
  if (isPtyShellTarget(ev.target ?? null)) return false;
  if (typeof document !== 'undefined' && isPtyShellTarget(document.activeElement)) return false;
  return true;
}

let terminalErgonomicsStylesInjected = false;
function ensureTerminalDrawerErgonomicsStyles(): void {
  if (terminalErgonomicsStylesInjected || typeof document === 'undefined') return;
  terminalErgonomicsStylesInjected = true;
  if (document.getElementById('cgs-terminal-drawer-ergonomics-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-terminal-drawer-ergonomics-styles';
  style.textContent = `
    .terminal-drawer-resize-handle {
      height: 10px;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      touch-action: none;
      user-select: none;
      background: transparent;
      border-bottom: 1px solid transparent;
      transition: background-color 140ms ease, border-color 140ms ease;
    }
    .terminal-drawer-resize-handle::after {
      content: '';
      width: 36px;
      height: 3px;
      border-radius: 999px;
      background: var(--border-strong);
      opacity: 0.7;
      transition: opacity 140ms ease, background-color 140ms ease, width 140ms ease;
    }
    .terminal-drawer-resize-handle:hover,
    .terminal-drawer-resize-handle.is-resizing {
      background: color-mix(in srgb, var(--accent-soft) 55%, transparent);
      border-bottom-color: var(--accent-border);
    }
    .terminal-drawer-resize-handle:hover::after,
    .terminal-drawer-resize-handle.is-resizing::after {
      width: 48px;
      opacity: 1;
      background: var(--accent-text);
    }
    .terminal-drawer-resize-handle:focus-visible {
      outline: 2px solid var(--focus-ring, var(--accent, #38bdf8));
      outline-offset: -2px;
    }
    .terminal-drawer .terminal-btn,
    .terminal-drawer .terminal-preset-btn {
      min-height: 24px;
      min-width: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    @media (prefers-reduced-motion: reduce) {
      .terminal-drawer-resize-handle,
      .terminal-drawer-resize-handle::after {
        transition: none;
      }
    }
  `;
  document.head.appendChild(style);
}

export const TERMINAL_PRESETS: readonly TerminalPreset[] = [
  { id: 'cgs-help', label: 'cgs --help', command: 'cgs --help' },
  { id: 'python-version', label: 'python3 --version', command: 'python3 --version' },
  { id: 'squeue-user', label: 'squeue -u $USER', command: 'squeue -u $USER' },
] as const;

export const OPT_IN_COMMAND_SNIPPET = 'CGS_ENABLE_LOCAL_TERMINAL=1 cgs-server';

export interface HistoryNavResult {
  cursor: number;
  value: string;
  draft: string;
}

/**
 * Pure helper for shell-style ArrowUp / ArrowDown command history navigation.
 * `cursor === -1` means the user is editing the live draft.
 * `cursor === 0` is the most recent command; `history.length - 1` is the oldest.
 */
export function navigateCommandHistory(
  history: readonly string[],
  cursor: number,
  direction: 'up' | 'down',
  currentValue: string,
  draft: string,
): HistoryNavResult {
  if (history.length === 0) {
    return { cursor: -1, value: currentValue, draft };
  }
  if (direction === 'up') {
    const nextDraft = cursor === -1 ? currentValue : draft;
    const nextCursor = Math.min(history.length - 1, cursor + 1);
    return {
      cursor: nextCursor,
      value: history[history.length - 1 - nextCursor] ?? '',
      draft: nextDraft,
    };
  }
  if (cursor <= -1) {
    return { cursor: -1, value: currentValue, draft };
  }
  if (cursor === 0) {
    return { cursor: -1, value: draft, draft };
  }
  const nextCursor = cursor - 1;
  return {
    cursor: nextCursor,
    value: history[history.length - 1 - nextCursor] ?? '',
    draft,
  };
}

/**
 * Build the POST /api/ai/artifacts payload from a terminal output entry.
 */
export function buildTerminalArtifactPayload(entry: TerminalEntry): {
  name: string;
  format: string;
  summary: string;
  content: string;
} {
  const slug = entry.command
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const name = `terminal-${slug || 'output'}.txt`;
  const exitLabel = entry.timed_out
    ? 'timed out'
    : entry.exit_code === null
      ? 'unknown exit'
      : `exit ${entry.exit_code}`;
  const summary = `Terminal output for "${entry.command.slice(0, 80)}" (${exitLabel}, ${entry.duration_ms} ms)`;

  const sections: string[] = [
    `$ ${entry.command}`,
    `cwd: ${entry.cwd}`,
    `status: ${exitLabel} (${entry.duration_ms} ms)`,
  ];
  if (entry.truncated) {
    sections.push('note: output truncated at 512 KiB limit');
  }
  if (entry.stdout) {
    sections.push('', '--- stdout ---', entry.stdout);
  }
  if (entry.stderr) {
    sections.push('', '--- stderr ---', entry.stderr);
  }
  if (entry.error) {
    sections.push('', '--- error ---', entry.error);
  }
  return {
    name,
    format: 'text',
    summary,
    content: sections.join('\n'),
  };
}

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback below
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export class TerminalDrawer {
  readonly el: HTMLElement;
  private readonly apiBase: string;
  private readonly onNotify?: (message: string, sub?: string) => void;
  private readonly onClose?: () => void;
  private readonly restoreFocusOnClose: boolean;

  private readonly resizeHandleEl: HTMLElement;
  private readonly statusPillEl: HTMLElement;
  private readonly metaEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly presetsEl: HTMLElement;
  private readonly logEl: HTMLElement;
  private readonly formEl: HTMLFormElement;
  private readonly inputEl: HTMLInputElement;
  private readonly runBtnEl: HTMLButtonElement;
  private clearBtnEl: HTMLButtonElement | null = null;
  private currentHeightPx = 360;
  private activeResizeCleanup: (() => void) | null = null;

  private openState = false;
  private running = false;
  private statusError = '';
  private status: TerminalStatusPayload = {
    enabled: false,
    shell: '/bin/sh',
    cwd: '',
    requires_auth: false,
    disabled_reason:
      'Local terminal execution is disabled by default. Restart cgs-server on loopback (127.0.0.1) with CGS_ENABLE_LOCAL_TERMINAL=1 to enable it.',
  };

  private entries: TerminalEntry[] = [];
  private commandHistory: string[] = [];
  private historyCursor = -1;
  private historyDraft = '';
  private entrySeq = 1;
  private returnFocusEl: HTMLElement | null = null;
  private autoSaveArtifacts = false;
  private unsubSettings: (() => void) | null = null;
  private destroyed = false;
  private savingEntryIds = new Set<string>();
  private statusAbortController: AbortController | null = null;
  private execAbortController: AbortController | null = null;
  private artifactAbortControllers = new Set<AbortController>();
  private statusSeq = 0;
  private execSeq = 0;
  private entryCardMap = new Map<
    string,
    { el: HTMLElement; saveBtn: HTMLButtonElement; savedLabel?: string; isSaving: boolean }
  >();
  private emptyEl: HTMLElement | null = null;

  constructor(opts: TerminalDrawerOptions = {}) {
    ensureTerminalDrawerErgonomicsStyles();
    this.apiBase = opts.apiBase ?? API_BASE;
    this.onNotify = opts.onNotify;
    this.onClose = opts.onClose;
    this.restoreFocusOnClose = opts.restoreFocusOnClose ?? true;

    this.el = document.createElement('section');
    this.el.className = 'terminal-drawer';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Local Terminal');
    this.el.hidden = true;
    this.el.tabIndex = -1;

    this.resizeHandleEl = document.createElement('div');
    this.resizeHandleEl.className = 'terminal-drawer-resize-handle';
    this.resizeHandleEl.setAttribute('role', 'separator');
    this.resizeHandleEl.setAttribute('aria-orientation', 'horizontal');
    this.resizeHandleEl.setAttribute('aria-label', 'Resize local terminal height');
    this.resizeHandleEl.setAttribute('aria-valuemin', String(TERMINAL_MIN_HEIGHT_PX));
    this.resizeHandleEl.setAttribute('aria-valuemax', String(TERMINAL_MAX_HEIGHT_PX));
    this.resizeHandleEl.setAttribute('aria-valuenow', String(this.currentHeightPx));
    this.resizeHandleEl.dataset.resizeHandle = 'terminal-height';
    this.resizeHandleEl.tabIndex = 0;
    setElementCursor(this.resizeHandleEl, 'row-resize');

    const header = document.createElement('div');
    header.className = 'terminal-drawer-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'terminal-drawer-title-group';

    const title = document.createElement('h2');
    title.className = 'terminal-drawer-title';
    title.textContent = 'Local Terminal';

    this.statusPillEl = document.createElement('span');
    this.statusPillEl.className = 'terminal-status-pill is-disabled';
    this.statusPillEl.setAttribute('role', 'status');
    this.statusPillEl.setAttribute('aria-live', 'polite');
    this.statusPillEl.setAttribute('aria-atomic', 'true');
    this.statusPillEl.textContent = 'Disabled';

    this.metaEl = document.createElement('div');
    this.metaEl.className = 'terminal-drawer-meta';

    titleGroup.append(title, this.statusPillEl, this.metaEl);

    const actions = document.createElement('div');
    actions.className = 'terminal-drawer-actions';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'terminal-btn';
    refreshBtn.textContent = 'Refresh';
    setElementCursor(refreshBtn, 'pointer');
    refreshBtn.addEventListener('click', () => {
      void this.refreshStatus();
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'terminal-btn';
    clearBtn.textContent = 'Clear';
    setElementCursor(clearBtn, 'pointer');
    this.clearBtnEl = clearBtn;
    clearBtn.addEventListener('click', () => {
      this.entries = [];
      this.renderLog();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'terminal-btn terminal-btn-close';
    closeBtn.setAttribute('aria-label', 'Close Local Terminal');
    closeBtn.textContent = 'Close';
    setElementCursor(closeBtn, 'pointer');
    closeBtn.addEventListener('click', () => {
      this.close();
    });

    actions.append(refreshBtn, clearBtn, closeBtn);
    header.append(titleGroup, actions);

    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'terminal-optin-banner';
    this.bannerEl.setAttribute('role', 'status');

    this.presetsEl = document.createElement('div');
    this.presetsEl.className = 'terminal-presets';
    this.presetsEl.setAttribute('aria-label', 'Quick command presets');
    this.renderPresets();

    this.logEl = document.createElement('div');
    this.logEl.className = 'terminal-log';
    this.logEl.setAttribute('role', 'log');
    this.logEl.setAttribute('aria-live', 'polite');

    this.formEl = document.createElement('form');
    this.formEl.className = 'terminal-input-bar';

    const promptSpan = document.createElement('span');
    promptSpan.className = 'terminal-prompt';
    promptSpan.setAttribute('aria-hidden', 'true');
    promptSpan.textContent = '$';

    this.inputEl = document.createElement('input');
    this.inputEl.type = 'text';
    this.inputEl.className = 'terminal-input';
    this.inputEl.setAttribute('aria-label', 'Terminal command');
    this.inputEl.setAttribute('autocomplete', 'off');
    this.inputEl.setAttribute('spellcheck', 'false');
    this.inputEl.placeholder = 'Enter command (ArrowUp or ArrowDown for history)';

    this.runBtnEl = document.createElement('button');
    this.runBtnEl.type = 'submit';
    this.runBtnEl.className = 'terminal-btn terminal-btn-primary';
    this.runBtnEl.textContent = 'Run';
    setElementCursor(this.runBtnEl, 'pointer');

    this.formEl.append(promptSpan, this.inputEl, this.runBtnEl);

    this.el.append(this.resizeHandleEl, header, this.bannerEl, this.presetsEl, this.logEl, this.formEl);
    this.bindEvents();
    this.applyTerminalSettings(settingsStore.get());
    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (
        changed.has('terminalFontSize') ||
        changed.has('terminalHeightPx') ||
        changed.has('terminalAutoSaveArtifacts')
      ) {
        this.applyTerminalSettings(settings);
        this.renderStatus();
      }
    });
    this.renderStatus();
    this.renderLog();
  }

  private applyTerminalHeightPx(heightPx: number): void {
    const vpHeight = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 900;
    const clamped = clampTerminalHeightPx(heightPx, vpHeight);
    this.currentHeightPx = clamped;
    this.el.style.setProperty('--cgs-terminal-height', `${clamped}px`);
    this.el.dataset.terminalHeightPx = String(clamped);
    this.resizeHandleEl.setAttribute('aria-valuenow', String(clamped));
  }

  private applyTerminalSettings(
    settings: Pick<
      StudioSettings,
      'terminalFontSize' | 'terminalHeightPx' | 'terminalAutoSaveArtifacts'
    >,
  ): void {
    this.el.style.setProperty('--cgs-terminal-font-size', `${settings.terminalFontSize}px`);
    this.el.dataset.terminalFontSize = String(settings.terminalFontSize);
    this.applyTerminalHeightPx(settings.terminalHeightPx);
    this.autoSaveArtifacts = settings.terminalAutoSaveArtifacts;
  }

  private bindEvents(): void {
    this.resizeHandleEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      this.activeResizeCleanup?.();
      const startY = ev.clientY;
      const rectHeight =
        typeof this.el.getBoundingClientRect === 'function' ? this.el.getBoundingClientRect().height : 0;
      const startHeight = rectHeight > 0 ? rectHeight : this.currentHeightPx;
      let latestHeight = startHeight;

      this.resizeHandleEl.classList.add('is-resizing');
      lockGlobalCursor('row-resize');
      const pointerId = ev.pointerId;
      try {
        this.resizeHandleEl.setPointerCapture?.(pointerId);
      } catch {
        // Ignore in headless/mock DOM
      }

      const releaseCapture = () => {
        try {
          this.resizeHandleEl.releasePointerCapture?.(pointerId);
        } catch {
          // Ignore if capture was already released
        }
      };

      const onMove = (moveEv: PointerEvent) => {
        const delta = startY - moveEv.clientY;
        const nextHeight = clampTerminalHeightPx(
          startHeight + delta,
          typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 900,
        );
        latestHeight = nextHeight;
        this.applyTerminalHeightPx(nextHeight);
      };

      const finish = () => {
        if (!this.activeResizeCleanup) return;
        this.activeResizeCleanup = null;
        this.resizeHandleEl.classList.remove('is-resizing');
        lockGlobalCursor(null);
        releaseCapture();
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        window.removeEventListener('blur', finish);
        if (Math.round(latestHeight) !== Math.round(startHeight)) {
          settingsStore.update({ terminalHeightPx: Math.round(latestHeight) });
        }
      };

      this.activeResizeCleanup = () => {
        this.activeResizeCleanup = null;
        this.resizeHandleEl.classList.remove('is-resizing');
        lockGlobalCursor(null);
        releaseCapture();
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        window.removeEventListener('blur', finish);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
    });

    this.resizeHandleEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
        ev.preventDefault();
        const step = ev.shiftKey ? 48 : 24;
        const next = this.currentHeightPx + (ev.key === 'ArrowUp' ? step : -step);
        this.applyTerminalHeightPx(next);
        settingsStore.update({ terminalHeightPx: this.currentHeightPx });
      }
    });

    this.formEl.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const cmd = this.inputEl.value.trim();
      if (!cmd) return;
      void this.runCommand(cmd);
    });

    this.inputEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        const nav = navigateCommandHistory(
          this.commandHistory,
          this.historyCursor,
          'up',
          this.inputEl.value,
          this.historyDraft,
        );
        this.historyCursor = nav.cursor;
        this.historyDraft = nav.draft;
        this.inputEl.value = nav.value;
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        const nav = navigateCommandHistory(
          this.commandHistory,
          this.historyCursor,
          'down',
          this.inputEl.value,
          this.historyDraft,
        );
        this.historyCursor = nav.cursor;
        this.historyDraft = nav.draft;
        this.inputEl.value = nav.value;
      }
    });

    this.el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        if (ev.isComposing || ev.keyCode === 229) {
          ev.stopPropagation();
          return;
        }
        if (!shouldTerminalEscapeClose(ev)) {
          return;
        }
        consumeEscapeEvent(ev);
        this.close();
      }
    });
  }

  private renderPresets(): void {
    this.presetsEl.innerHTML = '';
    const label = document.createElement('span');
    label.className = 'terminal-presets-label';
    label.textContent = 'Presets';
    this.presetsEl.appendChild(label);

    for (const preset of TERMINAL_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'terminal-preset-btn';
      btn.dataset.presetId = preset.id;
      btn.textContent = preset.label;
      setElementCursor(btn, 'pointer');
      btn.addEventListener('click', () => {
        if (btn.getAttribute('aria-disabled') === 'true') return;
        this.inputEl.value = preset.command;
        this.historyCursor = -1;
        if (this.status.enabled && !this.running) {
          void this.runCommand(preset.command);
        } else {
          this.inputEl.focus();
        }
      });
      this.presetsEl.appendChild(btn);
    }
  }

  private renderStatus(): void {
    const enabled = this.status.enabled;
    const hasError = Boolean(this.statusError);
    this.statusPillEl.textContent = hasError ? 'Error' : enabled ? 'Enabled' : 'Disabled';
    this.statusPillEl.className = `terminal-status-pill ${enabled && !hasError ? 'is-enabled' : 'is-disabled'}`;

    this.metaEl.innerHTML = '';

    if (this.status.shell) {
      const shellBase = this.status.shell.split(/[\\/]/).pop() || this.status.shell;
      const shellChip = document.createElement('span');
      shellChip.className = 'terminal-meta-chip';
      shellChip.textContent = shellBase;
      this.metaEl.appendChild(shellChip);
    }

    if (this.status.cwd) {
      const cwdChip = document.createElement('span');
      cwdChip.className = 'terminal-meta-chip terminal-meta-cwd';
      cwdChip.dataset.tooltip = this.status.cwd;
      cwdChip.textContent = this.status.cwd;
      this.metaEl.appendChild(cwdChip);
    }

    if (this.status.requires_auth) {
      const authChip = document.createElement('span');
      authChip.className = 'terminal-meta-chip terminal-meta-auth';
      authChip.textContent = 'Auth Token';
      this.metaEl.appendChild(authChip);
    }

    if (this.autoSaveArtifacts) {
      const autoChip = document.createElement('span');
      autoChip.className = 'terminal-meta-chip terminal-meta-autosave';
      autoChip.textContent = 'Auto-Save';
      this.metaEl.appendChild(autoChip);
    }

    if (enabled && !hasError) {
      this.bannerEl.hidden = true;
      this.bannerEl.innerHTML = '';
    } else if (enabled && hasError) {
      this.bannerEl.hidden = false;
      this.bannerEl.innerHTML = '';
      const copy = document.createElement('div');
      copy.className = 'terminal-optin-copy';
      const strong = document.createElement('strong');
      strong.textContent = 'Status error';
      const msg = document.createElement('span');
      msg.className = 'terminal-status-error';
      msg.textContent = this.statusError;
      copy.append(strong, msg);
      this.bannerEl.appendChild(copy);
    } else {
      this.bannerEl.hidden = false;
      const reason =
        this.status.disabled_reason ||
        'Local terminal execution is disabled by default. Restart cgs-server on loopback with CGS_ENABLE_LOCAL_TERMINAL=1 to enable it.';
      this.bannerEl.innerHTML = `
        <div class="terminal-optin-copy">
          <strong>Opt-in required</strong>
          <span>${escapeHtml(reason)}</span>
        </div>
        <div class="terminal-optin-cmd">
          <code>${escapeHtml(OPT_IN_COMMAND_SNIPPET)}</code>
          <button type="button" class="terminal-btn" data-terminal-copy-optin data-cursor="pointer">Copy</button>
        </div>
      `;
      if (hasError) {
        const copyWrap = this.bannerEl.querySelector<HTMLElement>('.terminal-optin-copy');
        if (copyWrap) {
          const errSpan = document.createElement('span');
          errSpan.className = 'terminal-status-error';
          errSpan.textContent = this.statusError;
          copyWrap.appendChild(errSpan);
        }
      }
      const copyBtn = this.bannerEl.querySelector<HTMLButtonElement>('[data-terminal-copy-optin]');
      copyBtn?.addEventListener('click', () => {
        void copyText(OPT_IN_COMMAND_SNIPPET).then((ok) => {
          if (ok && !this.destroyed) {
            copyBtn.textContent = 'Copied';
            this.onNotify?.('Copied opt-in command', OPT_IN_COMMAND_SNIPPET);
          }
        });
      });
    }

    this.inputEl.disabled = !enabled || this.running;
    this.runBtnEl.disabled = !enabled || this.running;
    this.runBtnEl.textContent = this.running ? 'Running...' : 'Run';
    setElementCursor(this.runBtnEl, this.runBtnEl.disabled ? 'not-allowed' : 'pointer');

    const preset = terminalPresetState(enabled, this.running);
    this.presetsEl.querySelectorAll<HTMLButtonElement>('.terminal-preset-btn').forEach((b) => {
      b.setAttribute('aria-disabled', String(preset.disabled));
      setElementCursor(b, preset.disabled ? 'not-allowed' : 'pointer');
      if (preset.disabled) b.dataset.tooltip = preset.reason;
      else delete b.dataset.tooltip;
    });
  }

  private pushEntry(entry: TerminalEntry): void {
    const cmd = truncateTerminalText(entry.command, MAX_TERMINAL_COMMAND_CHARS);
    const cwd = truncateTerminalText(entry.cwd, MAX_TERMINAL_ERROR_CHARS).text;
    const out = truncateTerminalText(entry.stdout, MAX_TERMINAL_ENTRY_OUTPUT_CHARS);
    const err = truncateTerminalText(entry.stderr, MAX_TERMINAL_ENTRY_OUTPUT_CHARS);
    const note = entry.error !== undefined ? truncateTerminalText(entry.error, MAX_TERMINAL_ERROR_CHARS).text : undefined;
    this.entries.push({
      ...entry,
      command: cmd.text,
      cwd,
      stdout: out.text,
      stderr: err.text,
      truncated: Boolean(entry.truncated) || out.truncated || err.truncated,
      ...(note !== undefined ? { error: note } : {}),
    });
    if (this.entries.length > MAX_TERMINAL_DRAWER_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_TERMINAL_DRAWER_ENTRIES);
    }
    const entryCharLen = (item: TerminalEntry): number =>
      item.command.length + item.cwd.length + item.stdout.length + item.stderr.length + (item.error?.length ?? 0);
    let totalChars = 0;
    for (const item of this.entries) {
      totalChars += entryCharLen(item);
    }
    while (this.entries.length > 1 && totalChars > MAX_TERMINAL_DRAWER_TOTAL_CHARS) {
      const dropped = this.entries.shift()!;
      totalChars -= entryCharLen(dropped);
    }
  }

  private renderLog(): void {
    if (this.clearBtnEl) {
      this.clearBtnEl.disabled = this.entries.length === 0;
      setElementCursor(this.clearBtnEl, this.clearBtnEl.disabled ? 'not-allowed' : 'pointer');
    }
    if (this.entries.length === 0) {
      for (const card of this.entryCardMap.values()) {
        card.el.remove();
      }
      this.entryCardMap.clear();
      if (!this.emptyEl) {
        this.emptyEl = document.createElement('div');
        this.emptyEl.className = 'terminal-empty';
        this.logEl.appendChild(this.emptyEl);
      }
      this.emptyEl.textContent = this.status.enabled
        ? 'Select a preset or enter a command below to run it locally.'
        : 'Enable local terminal opt-in to run CLI commands and save outputs as artifacts.';
      return;
    }

    if (this.emptyEl) {
      this.emptyEl.remove();
      this.emptyEl = null;
    }

    const activeIds = new Set(this.entries.map((e) => e.id));
    for (const [id, card] of this.entryCardMap.entries()) {
      if (!activeIds.has(id)) {
        card.el.remove();
        this.entryCardMap.delete(id);
      }
    }

    let appended = false;
    for (const entry of this.entries) {
      const isSaving = this.savingEntryIds.has(entry.id);
      const existing = this.entryCardMap.get(entry.id);
      if (existing) {
        if (existing.savedLabel !== entry.savedArtifactLabel || existing.isSaving !== isSaving) {
          existing.savedLabel = entry.savedArtifactLabel;
          existing.isSaving = isSaving;
          existing.saveBtn.textContent =
            entry.savedArtifactLabel ?? (isSaving ? 'Saving...' : 'Save as Artifact');
          existing.saveBtn.disabled = Boolean(entry.savedArtifactLabel) || isSaving;
          setElementCursor(existing.saveBtn, existing.saveBtn.disabled ? 'not-allowed' : 'pointer');
        }
        continue;
      }

      const card = document.createElement('article');
      card.className = 'terminal-entry';
      card.dataset.entryId = entry.id;

      const top = document.createElement('div');
      top.className = 'terminal-entry-head';

      const cmdEl = document.createElement('code');
      cmdEl.className = 'terminal-entry-cmd';
      cmdEl.textContent = `$ ${entry.command}`;

      const badges = document.createElement('div');
      badges.className = 'terminal-entry-badges';

      const statusBadge = document.createElement('span');
      const ok = !entry.error && !entry.timed_out && entry.exit_code === 0;
      statusBadge.className = `terminal-exit-badge ${ok ? 'is-ok' : 'is-err'}`;
      statusBadge.textContent = entry.error
        ? 'Blocked'
        : entry.timed_out
          ? 'Timed Out'
          : `Exit ${entry.exit_code ?? '?'}`;
      badges.appendChild(statusBadge);

      const durBadge = document.createElement('span');
      durBadge.className = 'terminal-dur-badge';
      durBadge.textContent = `${entry.duration_ms} ms`;
      badges.appendChild(durBadge);

      if (entry.truncated) {
        const truncBadge = document.createElement('span');
        truncBadge.className = 'terminal-exit-badge is-warn';
        truncBadge.textContent = 'Truncated 512 KiB';
        badges.appendChild(truncBadge);
      }

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'terminal-btn terminal-btn-artifact';
      saveBtn.dataset.saveArtifact = entry.id;
      saveBtn.textContent = entry.savedArtifactLabel ?? (isSaving ? 'Saving...' : 'Save as Artifact');
      saveBtn.disabled = Boolean(entry.savedArtifactLabel) || isSaving;
      setElementCursor(saveBtn, saveBtn.disabled ? 'not-allowed' : 'pointer');
      saveBtn.addEventListener('click', () => {
        void this.saveAsArtifact(entry, saveBtn);
      });
      badges.appendChild(saveBtn);

      top.append(cmdEl, badges);
      card.appendChild(top);

      if (entry.stdout) {
        const outPre = document.createElement('pre');
        outPre.className = 'terminal-output terminal-stdout';
        outPre.textContent = entry.stdout;
        card.appendChild(outPre);
      }

      if (entry.stderr) {
        const errPre = document.createElement('pre');
        errPre.className = 'terminal-output terminal-stderr';
        errPre.textContent = entry.stderr;
        card.appendChild(errPre);
      }

      if (entry.error) {
        const errBox = document.createElement('div');
        errBox.className = 'terminal-error-note';
        errBox.textContent = entry.error;
        card.appendChild(errBox);
      }

      this.entryCardMap.set(entry.id, {
        el: card,
        saveBtn,
        savedLabel: entry.savedArtifactLabel,
        isSaving,
      });
      this.logEl.appendChild(card);
      appended = true;
    }

    if (appended) {
      this.logEl.scrollTop = this.logEl.scrollHeight;
    }
  }

  private abortPendingRequests(): boolean {
    const wasRunning = this.running;
    this.statusSeq += 1;
    this.execSeq += 1;
    this.running = false;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.execAbortController?.abort();
    this.execAbortController = null;
    for (const ctrl of this.artifactAbortControllers) {
      ctrl.abort();
    }
    this.artifactAbortControllers.clear();
    return wasRunning;
  }

  async refreshStatus(): Promise<void> {
    if (this.destroyed) return;
    this.statusAbortController?.abort();
    const controller = new AbortController();
    this.statusAbortController = controller;
    const seq = ++this.statusSeq;
    try {
      const resp = await fetch(`${this.apiBase}/api/terminal/status`, {
        credentials: 'same-origin',
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
      if (!resp.ok) {
        if (resp.status === 401 || resp.status === 403) {
          const rawErrBody: unknown = await resp.json().catch(() => ({}));
          const errBody =
            rawErrBody && typeof rawErrBody === 'object' ? (rawErrBody as { error?: unknown }) : {};
          if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
          this.status = {
            ...this.status,
            enabled: false,
            disabled_reason:
              typeof errBody.error === 'string' && errBody.error.trim()
                ? errBody.error
                : this.status.disabled_reason,
          };
          this.statusError = '';
        } else {
          this.statusError = `Status check failed (HTTP ${resp.status}). Refresh to retry.`;
        }
        this.renderStatus();
        this.renderLog();
        return;
      }
      const rawData: unknown = await resp.json().catch(() => null);
      if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
      if (!rawData || typeof rawData !== 'object') {
        this.statusError = 'Status check failed (invalid JSON response). Refresh to retry.';
        this.renderStatus();
        this.renderLog();
        return;
      }
      this.status = rawData as TerminalStatusPayload;
      this.statusError = '';
      this.renderStatus();
      this.renderLog();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
      const msg = err instanceof Error ? err.message : 'Network error';
      this.statusError = `Status unavailable: ${truncateTerminalText(msg, 200).text}. Refresh to retry.`;
      this.renderStatus();
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
    }
  }

  async runCommand(command: string): Promise<void> {
    const trimmed = command.trim();
    if (!trimmed || this.running || this.destroyed) return;

    const historyEntry = truncateTerminalText(trimmed, MAX_TERMINAL_COMMAND_CHARS).text;
    if (this.commandHistory[this.commandHistory.length - 1] !== historyEntry) {
      this.commandHistory.push(historyEntry);
      if (this.commandHistory.length > 100) {
        this.commandHistory.shift();
      }
    }
    this.historyCursor = -1;
    this.historyDraft = '';
    this.inputEl.value = '';
    this.running = true;
    this.renderStatus();

    const id = `term-${this.entrySeq++}`;
    this.execAbortController?.abort();
    const controller = new AbortController();
    this.execAbortController = controller;
    const seq = ++this.execSeq;
    try {
      const resp = await fetch(`${this.apiBase}/api/terminal/exec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ command: trimmed }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.execSeq) return;
      const rawData: unknown = await resp.json().catch(() => ({}));
      const data =
        rawData && typeof rawData === 'object'
          ? (rawData as Partial<TerminalExecPayload> & { error?: unknown })
          : {};
      if (this.destroyed || controller.signal.aborted || seq !== this.execSeq) return;

      if (!resp.ok) {
        this.pushEntry({
          id,
          command: trimmed,
          cwd: this.status.cwd ?? '',
          exit_code: null,
          stdout: '',
          stderr: '',
          truncated: false,
          timed_out: false,
          duration_ms: 0,
          error:
            typeof data.error === 'string' && data.error
              ? data.error
              : `Command failed (HTTP ${resp.status})`,
        });
        if (resp.status === 403) {
          this.status.enabled = false;
          this.status.disabled_reason =
            typeof data.error === 'string' ? data.error : this.status.disabled_reason;
          this.statusError = '';
        }
      } else {
        const entry: TerminalEntry = {
          id,
          command: typeof data.command === 'string' ? data.command : trimmed,
          cwd: typeof data.cwd === 'string' ? data.cwd : (this.status.cwd ?? ''),
          exit_code:
            typeof data.exit_code === 'number' || data.exit_code === null
              ? data.exit_code
              : null,
          stdout: typeof data.stdout === 'string' ? data.stdout : '',
          stderr: typeof data.stderr === 'string' ? data.stderr : '',
          truncated: Boolean(data.truncated),
          timed_out: Boolean(data.timed_out),
          duration_ms:
            typeof data.duration_ms === 'number' && Number.isFinite(data.duration_ms)
              ? data.duration_ms
              : 0,
        };
        this.pushEntry(entry);
        const storedEntry = this.entries[this.entries.length - 1];
        if (this.autoSaveArtifacts && storedEntry && !storedEntry.timed_out && storedEntry.exit_code === 0) {
          void this.autoSaveEntryArtifact(storedEntry);
        }
      }
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.execSeq) return;
      this.pushEntry({
        id,
        command: trimmed,
        cwd: this.status.cwd ?? '',
        exit_code: null,
        stdout: '',
        stderr: '',
        truncated: false,
        timed_out: false,
        duration_ms: 0,
        error: err instanceof Error ? err.message : 'Network error executing command',
      });
    } finally {
      if (this.execAbortController === controller) {
        this.execAbortController = null;
      }
      if (seq === this.execSeq) {
        this.running = false;
        if (!this.destroyed) {
          this.renderStatus();
          this.renderLog();
          if (this.openState && !this.inputEl.disabled) {
            this.inputEl.focus();
          }
        }
      }
    }
  }

  async saveAsArtifact(entry: TerminalEntry, btn: HTMLButtonElement): Promise<void> {
    if (this.destroyed || entry.savedArtifactLabel || this.savingEntryIds.has(entry.id)) return;
    this.savingEntryIds.add(entry.id);
    btn.disabled = true;
    btn.textContent = 'Saving...';
    const controller = new AbortController();
    this.artifactAbortControllers.add(controller);
    try {
      const payload = buildTerminalArtifactPayload(entry);
      const resp = await fetch(`${this.apiBase}/api/ai/artifacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (!resp.ok) {
        const rawErrBody: unknown = await resp.json().catch(() => ({}));
        const errBody =
          rawErrBody && typeof rawErrBody === 'object' ? (rawErrBody as { error?: unknown }) : {};
        throw new Error(typeof errBody.error === 'string' && errBody.error ? errBody.error : `HTTP ${resp.status}`);
      }
      const rawData: unknown = await resp.json().catch(() => null);
      if (this.destroyed || controller.signal.aborted) return;
      const data =
        rawData && typeof rawData === 'object'
          ? (rawData as { artifact?: { name: string; version: number } })
          : {};
      const ver = data.artifact?.version ?? 1;
      entry.savedArtifactLabel = `Saved v${ver}`;
      btn.textContent = entry.savedArtifactLabel;
      uisfx.play('click');
      this.onNotify?.('Saved Terminal Artifact', `${data.artifact?.name ?? payload.name} v${ver}`);
    } catch (err) {
      if (!this.destroyed) {
        btn.disabled = false;
        btn.textContent = 'Save as Artifact';
        const cardMeta = this.entryCardMap.get(entry.id);
        if (cardMeta && cardMeta.saveBtn === btn) {
          cardMeta.isSaving = false;
        }
        if (!controller.signal.aborted) {
          this.onNotify?.(
            'Artifact Save Failed',
            err instanceof Error ? err.message : 'Could not save terminal output',
          );
        }
      }
    } finally {
      this.artifactAbortControllers.delete(controller);
      this.savingEntryIds.delete(entry.id);
      if (!this.destroyed) {
        const cardMeta = this.entryCardMap.get(entry.id);
        if (cardMeta && cardMeta.saveBtn === btn) {
          cardMeta.isSaving = false;
          cardMeta.savedLabel = entry.savedArtifactLabel;
        }
      }
    }
  }

  private focusTrap: ModalFocusTrap | null = null;

  open(): void {
    if (this.destroyed) return;
    if (!this.openState) {
      const active = document.activeElement;
      this.returnFocusEl = resolveModalOpenerElement(active instanceof HTMLElement ? active : null);
    }
    this.openState = true;
    this.el.hidden = false;
    this.el.classList.add('is-open');
    (this.focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: (ev) => {
        if (!shouldTerminalEscapeClose(ev, { ignoreDefaultPrevented: true })) return;
        this.close();
      },
    })).activate({ focusFirst: false });
    if (!this.inputEl.disabled) {
      this.inputEl.focus();
    } else {
      this.el.focus();
    }
    uisfx.play('click');
    void this.refreshStatus().then(() => {
      if (this.openState && !this.destroyed) {
        const cur = document.activeElement;
        const userMovedInside =
          cur instanceof HTMLElement && cur !== this.el && this.el.contains(cur);
        if (!userMovedInside) {
          if (!this.inputEl.disabled) {
            this.inputEl.focus();
          } else {
            this.el.focus();
          }
        }
      }
    });
  }

  close(opts?: { silent?: boolean; restoreFocus?: boolean }): void {
    this.activeResizeCleanup?.();
    const wasRunning = this.abortPendingRequests();
    if (wasRunning && !this.destroyed) {
      this.renderStatus();
    }
    if (!this.openState) return;
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.openState = false;
    this.el.classList.remove('is-open');
    this.el.hidden = true;
    const focusTarget = this.returnFocusEl;
    this.returnFocusEl = null;
    if (!opts?.silent) {
      this.onClose?.();
    }
    if (
      this.restoreFocusOnClose &&
      !opts?.silent &&
      opts?.restoreFocus !== false &&
      focusTarget &&
      document.contains(focusTarget)
    ) {
      focusTarget.focus({ preventScroll: true });
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  private async autoSaveEntryArtifact(entry: TerminalEntry): Promise<void> {
    if (this.destroyed || entry.savedArtifactLabel || this.savingEntryIds.has(entry.id)) return;
    this.savingEntryIds.add(entry.id);
    const controller = new AbortController();
    this.artifactAbortControllers.add(controller);
    try {
      const payload = buildTerminalArtifactPayload(entry);
      const resp = await fetch(`${this.apiBase}/api/ai/artifacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || !resp.ok) return;
      const rawData: unknown = await resp.json().catch(() => null);
      if (this.destroyed || controller.signal.aborted) return;
      const data =
        rawData && typeof rawData === 'object'
          ? (rawData as { artifact?: { name: string; version: number } })
          : {};
      const ver = data.artifact?.version ?? 1;
      entry.savedArtifactLabel = `Saved v${ver}`;
      this.onNotify?.('Auto-Saved Terminal Artifact', `${data.artifact?.name ?? payload.name} v${ver}`);
    } catch {
      // silent fallback for auto-save
    } finally {
      this.artifactAbortControllers.delete(controller);
      this.savingEntryIds.delete(entry.id);
      if (!this.destroyed) {
        this.renderLog();
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.activeResizeCleanup?.();
    this.openState = false;
    this.el.classList.remove('is-open');
    this.el.hidden = true;
    this.returnFocusEl = null;
    this.abortPendingRequests();
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.entries = [];
    this.commandHistory = [];
    this.statusError = '';
    this.savingEntryIds.clear();
    this.entryCardMap.clear();
    this.emptyEl = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    this.el.remove();
  }
}
