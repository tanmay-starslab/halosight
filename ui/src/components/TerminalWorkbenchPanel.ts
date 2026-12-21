import { API_BASE, getDesktopAuthToken } from '../api/client';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { openPtyTerminal, type PtyTerminalHandle } from '../lib/ptyTerminal';
import { isPtyShellTarget } from '../lib/shortcutKeys';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import {
  type FloatingWindowHandle,
  type FloatingWindowManager,
  floatingWindowManager as defaultFloatingWindowManager,
} from './FloatingWindowManager';

export interface TerminalQuickSnippet {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly command: string;
  readonly description: string;
}

export interface TerminalAttachContext {
  cwd: string;
  label?: string;
  workerId?: string;
  workerName?: string;
  workerKind?: 'python_science' | 'slurm_job' | 'cli_agent' | string;
  pid?: number | null;
}

export function normalizeWorkbenchPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, '/');
  if (!trimmed) return '';
  if (trimmed === '/') return '/';
  return trimmed.replace(/\/+$/, '');
}

/**
 * Build worker-scoped quick inspection snippets surfaced when attaching a
 * terminal session to a worker's confined `workdir`.
 */
export function buildWorkerInspectionSnippets(
  ctx: TerminalAttachContext,
): TerminalQuickSnippet[] {
  const workerTag = ctx.workerName?.trim() || ctx.workerId?.trim() || 'worker';
  const snippets: TerminalQuickSnippet[] = [
    {
      id: 'worker-inspect-workdir',
      label: 'Inspect Workdir',
      category: 'Worker',
      command: 'pwd && ls -lah',
      description: `List files and permissions in ${workerTag} confined workdir`,
    },
    {
      id: 'worker-recent-artifacts',
      label: 'Recent Artifacts',
      category: 'Worker',
      command: 'ls -lt | head -n 20',
      description: `Show newest output artifacts produced by ${workerTag}`,
    },
    {
      id: 'worker-tail-logs',
      label: 'Tail Worker Logs',
      category: 'Worker',
      command: 'tail -n 40 *.log *.out *.err 2>/dev/null || ls -la',
      description: `Tail recent stdout/stderr log files in ${workerTag} workdir`,
    },
  ];
  if (typeof ctx.pid === 'number' && Number.isFinite(ctx.pid) && ctx.pid > 0) {
    const pidInt = Math.floor(ctx.pid);
    snippets.push({
      id: 'worker-inspect-pid',
      label: `Inspect PID ${pidInt}`,
      category: 'Worker',
      command: `ps -p ${pidInt} -o pid,ppid,stat,etime,pcpu,pmem,comm`,
      description: `Check live process state and resource usage for PID ${pidInt}`,
    });
  }
  if (ctx.workerKind === 'slurm_job') {
    snippets.push({
      id: 'worker-slurm-queue',
      label: 'Worker Slurm Queue',
      category: 'Slurm',
      command: 'squeue --me -o "%.12i %.9P %.20j %.8T %.10M %.6D %R"',
      description: `Inspect Slurm queue status for ${workerTag}`,
    });
  }
  return snippets;
}

export interface TerminalSessionSummary {
  id: string;
  label: string;
  cwd: string;
  activate_env: boolean;
  active_env?: string | null;
  active_env_prefix?: string | null;
  running: boolean;
  active_command?: string | null;
  command_count: number;
  last_exit_code: number | null;
  buffered_bytes: number;
  next_seq: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface TerminalOutputChunk {
  seq: number;
  command_id: number;
  stream: 'command' | 'stdout' | 'stderr' | 'system' | string;
  text: string;
  timestamp_ms: number;
}

export interface ListTerminalSessionsPayload {
  enabled: boolean;
  requires_auth: boolean;
  loopback_bind: boolean;
  interrupt_supported?: boolean;
  active_env?: string | null;
  allowed_roots?: string[];
  snippets?: TerminalQuickSnippet[];
  sessions: TerminalSessionSummary[];
  disabled_reason?: string | null;
}

export interface SessionExecPayload {
  session_id: string;
  command_id: number;
  command: string;
  cwd: string;
  active_env?: string | null;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timed_out: boolean;
  cancelled: boolean;
  interrupted?: boolean;
  duration_ms: number;
  next_seq: number;
}

export interface TerminalStreamSnapshotEvent {
  type?: 'snapshot';
  session_id: string;
  label: string;
  cwd: string;
  active_env?: string | null;
  running: boolean;
  next_seq: number;
}

export interface TerminalStreamStatusEvent {
  type?: 'status';
  session_id: string;
  cwd: string;
  active_env?: string | null;
  running: boolean;
  exit_code?: number | null;
  interrupted?: boolean;
  cancelled?: boolean;
  timed_out?: boolean;
  next_seq: number;
}

export interface TerminalEventSourceLike {
  addEventListener(type: string, listener: (ev: MessageEvent | Event) => void): void;
  close(): void;
  readyState?: number;
}

export type TerminalEventSourceFactory = (url: string) => TerminalEventSourceLike | null;

/**
 * Authenticated fetch-based Server-Sent Events (SSE) stream adapter implementing
 * `TerminalEventSourceLike`. Unlike native `EventSource`, this routes through
 * `fetchImpl` (which carries Tauri's `Authorization: Bearer` header and browser
 * same-origin cookies) without ever leaking auth tokens in URL query strings.
 */
export function createAuthenticatedFetchEventSource(
  url: string,
  fetchImpl: typeof fetch,
  apiBase = API_BASE,
): TerminalEventSourceLike {
  const listeners = new Map<string, Array<(ev: MessageEvent | Event) => void>>();
  const abortCtrl = new AbortController();
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let closed = false;
  let readyState = 0; // CONNECTING

  const emit = (type: string, data?: string, lastEventId = ''): void => {
    const list = listeners.get(type);
    if (!list || list.length === 0) return;
    const ev =
      type === 'error'
        ? ({ type: 'error' } as Event)
        : ({ type, data: data ?? '', lastEventId } as MessageEvent);
    for (const fn of [...list]) {
      try {
        fn(ev);
      } catch {
        // Isolate listener exceptions
      }
    }
  };

  const start = async (): Promise<void> => {
    try {
      const headers = new Headers({ Accept: 'text/event-stream' });
      const desktopToken = getDesktopAuthToken();
      if (
        desktopToken &&
        apiBase &&
        (url === apiBase || url.startsWith(`${apiBase}/`) || url.startsWith(`${apiBase}?`)) &&
        !headers.has('Authorization')
      ) {
        headers.set('Authorization', `Bearer ${desktopToken}`);
      }
      const resp = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal: abortCtrl.signal,
      });
      if (closed) {
        if (resp.body && typeof resp.body.cancel === 'function') {
          void resp.body.cancel().catch(() => {});
        }
        return;
      }
      if (!resp.ok || !resp.body || typeof resp.body.getReader !== 'function') {
        readyState = 2;
        emit('error');
        return;
      }
      readyState = 1; // OPEN
      const reader = resp.body.getReader();
      activeReader = reader;
      const decoder = new TextDecoder();
      let buffer = '';
      let eventType = 'message';
      let eventId = '';
      let dataLines: string[] = [];
      let dataChars = 0;
      let overflowed = false;

      const flushFrame = (): void => {
        if (dataLines.length === 0) {
          eventType = 'message';
          dataChars = 0;
          return;
        }
        const payload = dataLines.join('\n');
        const type = eventType || 'message';
        const id = eventId;
        eventType = 'message';
        dataLines = [];
        dataChars = 0;
        emit(type, payload, id);
      };

      try {
        while (!closed) {
          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            if (buffer.length > 0) {
              const trailing = buffer.replace(/\r$/, '');
              if (trailing.startsWith('data:')) {
                const lineVal = trailing.slice(5).replace(/^ /, '');
                if (dataChars + lineVal.length <= MAX_SSE_BUFFER_CHARS) {
                  dataLines.push(lineVal);
                  dataChars += lineVal.length;
                }
              }
              buffer = '';
            }
            if (!overflowed) {
              flushFrame();
            }
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          let nlIdx = buffer.indexOf('\n');
          while (nlIdx >= 0) {
            if (nlIdx > MAX_SSE_BUFFER_CHARS) {
              overflowed = true;
              buffer = '';
              dataLines = [];
              dataChars = 0;
              void reader.cancel().catch(() => {});
              break;
            }
            const rawLine = buffer.slice(0, nlIdx).replace(/\r$/, '');
            buffer = buffer.slice(nlIdx + 1);
            if (rawLine === '') {
              flushFrame();
            } else if (rawLine.startsWith(':')) {
              // SSE comment / keepalive
            } else {
              const colon = rawLine.indexOf(':');
              const field = colon >= 0 ? rawLine.slice(0, colon) : rawLine;
              const val = colon >= 0 ? rawLine.slice(colon + 1).replace(/^ /, '') : '';
              if (field === 'event') eventType = val;
              else if (field === 'data') {
                dataChars += val.length + 1;
                if (dataChars > MAX_SSE_BUFFER_CHARS) {
                  overflowed = true;
                  buffer = '';
                  dataLines = [];
                  dataChars = 0;
                  void reader.cancel().catch(() => {});
                  break;
                }
                dataLines.push(val);
              } else if (field === 'id') eventId = val;
            }
            nlIdx = buffer.indexOf('\n');
          }
          if (!overflowed && buffer.length > MAX_SSE_BUFFER_CHARS) {
            overflowed = true;
            buffer = '';
            dataLines = [];
            dataChars = 0;
            void reader.cancel().catch(() => {});
          }
          if (overflowed) break;
        }
      } finally {
        if (activeReader === reader) {
          activeReader = null;
        }
        try {
          reader.releaseLock();
        } catch {
          // Stream may already be unlocked/errored
        }
      }
      if (!closed) {
        readyState = 2;
        emit('error');
      }
    } catch {
      if (!closed) {
        readyState = 2;
        emit('error');
      }
    }
  };

  // Defer stream open by a microtask so callers can register listeners first.
  void Promise.resolve().then(() => {
    if (!closed) {
      void start();
    }
  });

  return {
    get readyState() {
      return readyState;
    },
    addEventListener(type: string, listener: (ev: MessageEvent | Event) => void) {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    close() {
      closed = true;
      readyState = 2;
      abortCtrl.abort();
      const reader = activeReader;
      activeReader = null;
      if (reader) {
        void reader.cancel().catch(() => {});
      }
      listeners.clear();
    },
  };
}

export interface SessionOutputPayload {
  session_id: string;
  label: string;
  cwd: string;
  active_env?: string | null;
  running: boolean;
  chunks: TerminalOutputChunk[];
  next_seq: number;
  dropped_chunks: number;
  total_bytes: number;
  max_bytes: number;
}

export const WORKBENCH_QUICK_SNIPPETS: readonly TerminalQuickSnippet[] = [
  {
    id: 'squeue-me',
    label: 'squeue --me',
    category: 'Slurm',
    command: 'squeue --me',
    description: 'List active and queued Slurm jobs for the current user',
  },
  {
    id: 'sinfo-s',
    label: 'sinfo -s',
    category: 'Slurm',
    command: 'sinfo -s',
    description: 'Summarize Slurm cluster partitions and node availability',
  },
  {
    id: 'yt-version',
    label: 'yt version',
    category: 'Astrophysics',
    command: 'python3 -c "import yt; print(yt.__version__)"',
    description: 'Verify the active Python environment and yt version',
  },
  {
    id: 'cgs-cli-help',
    label: 'cgs-cli --help',
    category: 'HaloSight',
    command: 'cgs-cli --help',
    description: 'Display HaloSight CLI subcommands and usage',
  },
  {
    id: 'ls-lh',
    label: 'ls -lh',
    category: 'Workspace',
    command: 'ls -lh',
    description: 'List files and sizes in the current working directory',
  },
] as const;

export const WORKBENCH_OPT_IN_SNIPPET = 'CGS_ENABLE_LOCAL_TERMINAL=1 cgs-server';

export interface WorkbenchHistoryNav {
  cursor: number;
  value: string;
  draft: string;
}

/**
 * Pure helper for ArrowUp / ArrowDown command history recall per tab.
 * `cursor === -1` edits the live draft; `0` is the newest command; `history.length - 1` is oldest.
 */
export function navigateWorkbenchHistory(
  history: readonly string[],
  cursor: number,
  direction: 'up' | 'down',
  currentValue: string,
  draft: string,
): WorkbenchHistoryNav {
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

export interface AnsiSegment {
  text: string;
  classes: string[];
}

export interface AnsiParserState {
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  tone: string;
  bgTone: string;
  pendingEscape: string;
}

export function createAnsiParserState(): AnsiParserState {
  return {
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    strike: false,
    tone: '',
    bgTone: '',
    pendingEscape: '',
  };
}

function cloneAnsiParserState(s: AnsiParserState): AnsiParserState {
  return { ...s };
}

function resetAnsiStyleState(state: AnsiParserState): void {
  state.bold = false;
  state.dim = false;
  state.italic = false;
  state.underline = false;
  state.strike = false;
  state.tone = '';
  state.bgTone = '';
}

function ansiClassesFromState(state: AnsiParserState): string[] {
  const cls: string[] = [];
  if (state.bold) cls.push('tw-ansi-bold');
  if (state.dim) cls.push('tw-ansi-dim');
  if (state.italic) cls.push('tw-ansi-italic');
  if (state.underline) cls.push('tw-ansi-underline');
  if (state.strike) cls.push('tw-ansi-strike');
  if (state.tone) cls.push(state.tone);
  if (state.bgTone) cls.push(state.bgTone);
  return cls;
}

// Matches ANSI OSC, DCS/SOS/PM/APC, charset designations, full ECMA-48 CSI, and standalone ESC sequences.
const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_DCS_RE = /\x1b[PX^_][\s\S]*?\x1b\\/g;
const ANSI_CHARSET_ESC_RE = /\x1b[()*+\-./][ -~]/g;
const ANSI_CSI_RE = /\x1b\[([0-9:;<=>?]*)([ -/]*)([@-~])/g;
const ANSI_STANDALONE_ESC_RE = /\x1b(?:[ -/]*[0-~])?/g;

function clampAnsiByte(n: number): number {
  return Math.max(0, Math.min(255, Math.trunc(n)));
}

function parseStrictAnsiInt(token: string, emptyAsZero = true): number {
  if (token === '') return emptyAsZero ? 0 : Number.NaN;
  if (!/^\d+$/.test(token)) return Number.NaN;
  return Number.parseInt(token, 10);
}

function trailingIncompleteEscapeIndex(input: string): number {
  const lastEsc = input.lastIndexOf('\x1b');
  if (lastEsc < 0) return -1;
  const tail = input.slice(lastEsc);
  if (tail === '\x1b') {
    const prevEsc = lastEsc > 0 ? input.lastIndexOf('\x1b', lastEsc - 1) : -1;
    if (prevEsc >= 0) {
      const prevTail = input.slice(prevEsc);
      if (
        /^\x1b\][^\x07\x1b]*\x1b$/.test(prevTail) ||
        /^\x1b[PX^_](?:[^\x1b]|\x1b(?!\\))*\x1b$/.test(prevTail)
      ) {
        return prevEsc;
      }
    }
    return lastEsc;
  }
  if (/^\x1b\[[0-9:;<=>? -/]*$/.test(tail)) return lastEsc;
  if (/^\x1b\][^\x07\x1b]*(?:\x1b)?$/.test(tail)) return lastEsc;
  if (/^\x1b[PX^_](?:[^\x1b]|\x1b(?!\\))*$/.test(tail)) return lastEsc;
  if (/^\x1b[ -/]+$/.test(tail)) return lastEsc;
  return -1;
}

function mapRgbToSemanticClass(r: number, g: number, b: number, isBg: boolean): string {
  const prefix = isBg ? 'tw-ansi-bg-' : 'tw-ansi-';
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 32) {
    if (max < 110) return `${prefix}dim`;
    return isBg ? 'tw-ansi-bg-dim' : 'tw-ansi-bright';
  }
  if (r >= g && r >= b) {
    if (g > 150 && b < 110) return `${prefix}warn`;
    if (b > 140 && g < 120) return `${prefix}magenta`;
    return `${prefix}err`;
  }
  if (g >= r && g >= b) {
    if (b > 150 && r < 110) return `${prefix}accent`;
    return `${prefix}ok`;
  }
  if (r > 140 && g < 120) return `${prefix}magenta`;
  return `${prefix}accent`;
}

function map256ColorToSemanticClass(idx: number, isBg: boolean): string {
  if (!Number.isFinite(idx)) {
    return isBg ? 'tw-ansi-bg-dim' : 'tw-ansi-dim';
  }
  const n = Math.max(0, Math.min(255, Math.trunc(idx)));
  const prefix = isBg ? 'tw-ansi-bg-' : 'tw-ansi-';
  if (n === 0 || n === 8) return `${prefix}dim`;
  if (n === 1 || n === 9) return `${prefix}err`;
  if (n === 2 || n === 10) return `${prefix}ok`;
  if (n === 3 || n === 11) return `${prefix}warn`;
  if (n === 4 || n === 6 || n === 12 || n === 14) return `${prefix}accent`;
  if (n === 5 || n === 13) return `${prefix}magenta`;
  if (n === 7 || n === 15) return isBg ? 'tw-ansi-bg-dim' : 'tw-ansi-bright';
  if (n >= 232) {
    return n < 244 ? `${prefix}dim` : isBg ? 'tw-ansi-bg-dim' : 'tw-ansi-bright';
  }
  const c = n - 16;
  const r = Math.floor(c / 36) * 51;
  const g = Math.floor((c % 36) / 6) * 51;
  const b = (c % 6) * 51;
  return mapRgbToSemanticClass(r, g, b, isBg);
}

function applyColonSgrToken(token: string, state: AnsiParserState): void {
  const sub = token.split(':');
  const head = parseStrictAnsiInt(sub[0] ?? '', true);
  if (!Number.isFinite(head)) return;
  if (head === 0) {
    resetAnsiStyleState(state);
    return;
  }
  if (head === 4) {
    const uStyle = sub.length > 1 ? parseStrictAnsiInt(sub[1] ?? '', false) : 1;
    if (Number.isFinite(uStyle)) {
      state.underline = uStyle !== 0;
    }
    return;
  }
  if (head === 38 || head === 48) {
    const isBg = head === 48;
    const mode = sub.length > 1 ? parseStrictAnsiInt(sub[1] ?? '', false) : Number.NaN;
    if (mode === 5 && sub.length >= 3) {
      const idx = parseStrictAnsiInt(sub[2] ?? '', false);
      if (Number.isFinite(idx)) {
        const mapped = map256ColorToSemanticClass(idx, isBg);
        if (isBg) state.bgTone = mapped;
        else state.tone = mapped;
      }
    } else if (mode === 2) {
      let r = Number.NaN;
      let g = Number.NaN;
      let b = Number.NaN;
      if (sub.length >= 6) {
        r = parseStrictAnsiInt(sub[3] ?? '', true);
        g = parseStrictAnsiInt(sub[4] ?? '', true);
        b = parseStrictAnsiInt(sub[5] ?? '', true);
      } else if (sub.length === 5) {
        r = parseStrictAnsiInt(sub[2] ?? '', true);
        g = parseStrictAnsiInt(sub[3] ?? '', true);
        b = parseStrictAnsiInt(sub[4] ?? '', true);
      }
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        const mapped = mapRgbToSemanticClass(
          clampAnsiByte(r),
          clampAnsiByte(g),
          clampAnsiByte(b),
          isBg,
        );
        if (isBg) state.bgTone = mapped;
        else state.tone = mapped;
      }
    }
  }
}

function applySgrParams(params: string, state: AnsiParserState): void {
  if (/[<=>?]/.test(params)) {
    return;
  }
  const tokens = params === '' ? ['0'] : params.split(';');
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? '';
    if (tok.includes(':')) {
      applyColonSgrToken(tok, state);
      continue;
    }
    const code = parseStrictAnsiInt(tok, true);
    if (!Number.isFinite(code)) {
      continue;
    }
    if (code === 0) {
      resetAnsiStyleState(state);
    } else if (code === 1) {
      state.bold = true;
    } else if (code === 2) {
      state.dim = true;
    } else if (code === 3) {
      state.italic = true;
    } else if (code === 4) {
      state.underline = true;
    } else if (code === 9) {
      state.strike = true;
    } else if (code === 22) {
      state.bold = false;
      state.dim = false;
    } else if (code === 23) {
      state.italic = false;
    } else if (code === 24) {
      state.underline = false;
    } else if (code === 29) {
      state.strike = false;
    } else if (code === 39) {
      state.tone = '';
    } else if (code === 49) {
      state.bgTone = '';
    } else if (code === 31 || code === 91) {
      state.tone = 'tw-ansi-err';
    } else if (code === 32 || code === 92) {
      state.tone = 'tw-ansi-ok';
    } else if (code === 33 || code === 93) {
      state.tone = 'tw-ansi-warn';
    } else if (code === 34 || code === 36 || code === 94 || code === 96) {
      state.tone = 'tw-ansi-accent';
    } else if (code === 35 || code === 95) {
      state.tone = 'tw-ansi-magenta';
    } else if (code === 37 || code === 97) {
      state.tone = 'tw-ansi-bright';
    } else if (code === 30 || code === 90) {
      state.tone = 'tw-ansi-dim';
    } else if (code === 41 || code === 101) {
      state.bgTone = 'tw-ansi-bg-err';
    } else if (code === 42 || code === 102) {
      state.bgTone = 'tw-ansi-bg-ok';
    } else if (code === 43 || code === 103) {
      state.bgTone = 'tw-ansi-bg-warn';
    } else if (code === 44 || code === 46 || code === 104 || code === 106) {
      state.bgTone = 'tw-ansi-bg-accent';
    } else if (code === 45 || code === 105) {
      state.bgTone = 'tw-ansi-bg-magenta';
    } else if (code === 40 || code === 47 || code === 100 || code === 107) {
      state.bgTone = 'tw-ansi-bg-dim';
    } else if (code === 38 || code === 48) {
      const isBg = code === 48;
      const mode = i + 1 < tokens.length ? parseStrictAnsiInt(tokens[i + 1] ?? '', false) : Number.NaN;
      if (mode === 5 && i + 2 < tokens.length) {
        const idx = parseStrictAnsiInt(tokens[i + 2] ?? '', false);
        if (Number.isFinite(idx)) {
          const mapped = map256ColorToSemanticClass(idx, isBg);
          if (isBg) state.bgTone = mapped;
          else state.tone = mapped;
        }
        i += 2;
      } else if (mode === 2) {
        if ((tokens[i + 2] ?? '') === '' && i + 5 < tokens.length) {
          const r = parseStrictAnsiInt(tokens[i + 3] ?? '', true);
          const g = parseStrictAnsiInt(tokens[i + 4] ?? '', true);
          const b = parseStrictAnsiInt(tokens[i + 5] ?? '', true);
          if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
            const mapped = mapRgbToSemanticClass(
              clampAnsiByte(r),
              clampAnsiByte(g),
              clampAnsiByte(b),
              isBg,
            );
            if (isBg) state.bgTone = mapped;
            else state.tone = mapped;
          }
          i += 5;
        } else if (i + 4 < tokens.length) {
          const r = parseStrictAnsiInt(tokens[i + 2] ?? '', true);
          const g = parseStrictAnsiInt(tokens[i + 3] ?? '', true);
          const b = parseStrictAnsiInt(tokens[i + 4] ?? '', true);
          if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
            const mapped = mapRgbToSemanticClass(
              clampAnsiByte(r),
              clampAnsiByte(g),
              clampAnsiByte(b),
              isBg,
            );
            if (isBg) state.bgTone = mapped;
            else state.tone = mapped;
          }
          i += 4;
        }
      }
    }
  }
}

/**
 * Streaming-capable ANSI parser that carries SGR styles and incomplete trailing
 * escape sequences across consecutive 8 KiB output chunks.
 */
export function parseAnsiSegmentsWithState(
  raw: string,
  state: AnsiParserState,
  opts?: { flush?: boolean },
): AnsiSegment[] {
  const flush = opts?.flush ?? false;
  let input = state.pendingEscape ? `${state.pendingEscape}${raw}` : raw;
  state.pendingEscape = '';

  const incompleteIdx = trailingIncompleteEscapeIndex(input);
  if (incompleteIdx >= 0) {
    const tailLen = input.length - incompleteIdx;
    if (!flush && tailLen <= MAX_PENDING_ESCAPE_CHARS) {
      state.pendingEscape = input.slice(incompleteIdx);
    }
    input = input.slice(0, incompleteIdx);
  }

  const cleaned = input
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_DCS_RE, '')
    .replace(ANSI_CHARSET_ESC_RE, '');

  const segments: AnsiSegment[] = [];
  const pushPlain = (slice: string) => {
    const cleanText = slice.includes('\x1b') ? slice.replace(ANSI_STANDALONE_ESC_RE, '') : slice;
    if (!cleanText) return;
    const classes = ansiClassesFromState(state);
    const prev = segments[segments.length - 1];
    if (
      prev &&
      prev.classes.length === classes.length &&
      prev.classes.every((c, idx) => c === classes[idx])
    ) {
      prev.text += cleanText;
      return;
    }
    segments.push({ text: cleanText, classes });
  };

  let lastIdx = 0;
  ANSI_CSI_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANSI_CSI_RE.exec(cleaned)) !== null) {
    if (match.index > lastIdx) {
      pushPlain(cleaned.slice(lastIdx, match.index));
    }
    lastIdx = match.index + match[0].length;

    const params = match[1] ?? '';
    const intermediate = match[2] ?? '';
    const finalByte = match[3] ?? '';
    if (finalByte !== 'm' || intermediate !== '') {
      continue;
    }
    applySgrParams(params, state);
  }

  if (lastIdx < cleaned.length) {
    pushPlain(cleaned.slice(lastIdx));
  }
  return segments;
}

/**
 * Strip unsafe terminal escape sequences and parse SGR color/style codes into
 * allowlisted semantic CSS classes with WCAG 2.2 AA contrast and zero XSS risk.
 */
export function parseAnsiSegments(raw: string): AnsiSegment[] {
  return parseAnsiSegmentsWithState(raw, createAnsiParserState(), { flush: true });
}

export function renderAnsiToHtmlWithState(
  raw: string,
  state: AnsiParserState,
  opts?: { flush?: boolean },
): string {
  const segments = parseAnsiSegmentsWithState(raw, state, opts);
  if (segments.length === 0) return '';
  return segments
    .map((seg) => {
      const safe = escapeHtml(seg.text);
      if (seg.classes.length === 0) return safe;
      return `<span class="${seg.classes.join(' ')}">${safe}</span>`;
    })
    .join('');
}

export function renderAnsiToHtml(raw: string): string {
  return renderAnsiToHtmlWithState(raw, createAnsiParserState(), { flush: true });
}

export function stripAnsiPlainText(raw: string): string {
  return parseAnsiSegments(raw)
    .map((seg) => seg.text)
    .join('');
}

export interface BreadcrumbCrumb {
  label: string;
  fullPath: string;
}

/**
 * Split a working-directory path into navigable breadcrumb crumbs.
 */
/**
 * POSIX-single-quote a filesystem path for safe interpolation into a shell command.
 * Prevents `$()`, backtick, `$VAR`, and double-quote expansion/breakout.
 */
export function shellQuotePosixPath(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

export function buildCwdBreadcrumbs(cwd: string): BreadcrumbCrumb[] {
  const normalized = cwd.trim().replace(/\\/g, '/');
  if (!normalized) return [];
  const isAbs = normalized.startsWith('/');
  const parts = normalized.split('/').filter(Boolean);
  const crumbs: BreadcrumbCrumb[] = [];
  if (isAbs) {
    crumbs.push({ label: '/', fullPath: '/' });
  }
  let acc = isAbs ? '' : '';
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    acc = isAbs ? `${acc}/${part}` : acc ? `${acc}/${part}` : part;
    crumbs.push({ label: part, fullPath: acc });
  }
  return crumbs;
}

interface WorkbenchTabState {
  session: TerminalSessionSummary;
  chunks: TerminalOutputChunk[];
  history: string[];
  historyCursor: number;
  historyDraft: string;
  running: boolean;
  lastError: string;
  clearEpoch: number;
}

export interface TerminalWorkbenchPanelOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  eventSourceFactory?: TerminalEventSourceFactory;
  floatingWindowManager?: FloatingWindowManager;
  mode?: 'embedded' | 'drawer';
  onNotify?: (title: string, subtitle?: string) => void;
  onBeforeFloat?: () => void;
  onFloatChange?: (floated: boolean) => void;
  onToggleFloatingDrawer?: () => void;
  onCloseDrawer?: () => void;
  /** Opens the PTY shell view; injectable for tests. */
  ptyOpener?: typeof openPtyTerminal;
}

export const MAX_WORKBENCH_UI_CHUNKS = 512;
export const MAX_WORKBENCH_CHUNK_CHARS = 128 * 1024;
export const MAX_WORKBENCH_TOTAL_CHARS = 512 * 1024;
export const MAX_WORKBENCH_COMMAND_CHARS = 8192;
const MAX_UI_CHUNKS = MAX_WORKBENCH_UI_CHUNKS;
const MAX_PENDING_ESCAPE_CHARS = 4096;
const MAX_SSE_BUFFER_CHARS = 1024 * 1024;
const SSE_RECONNECT_BASE_MS = 1500;
const SSE_RECONNECT_MAX_MS = 30_000;
const MAX_SSE_RECONNECT_ATTEMPTS = 8;
const ALLOWED_CHUNK_STREAMS = new Set(['command', 'stdout', 'stderr', 'system']);

function sanitizeChunkStream(stream: string): 'command' | 'stdout' | 'stderr' | 'system' {
  return ALLOWED_CHUNK_STREAMS.has(stream)
    ? (stream as 'command' | 'stdout' | 'stderr' | 'system')
    : 'stdout';
}

function truncateWorkbenchText(text: string, maxChars: number): string {
  const raw = typeof text === 'string' ? text : '';
  if (raw.length <= maxChars) return raw;
  let end = maxChars;
  if (end > 0) {
    const code = raw.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return raw.slice(0, end);
}

function normalizeWorkbenchChunk(chunk: TerminalOutputChunk): TerminalOutputChunk {
  const stream = sanitizeChunkStream(chunk.stream);
  const maxChars = stream === 'command' ? MAX_WORKBENCH_COMMAND_CHARS : MAX_WORKBENCH_CHUNK_CHARS;
  return {
    ...chunk,
    stream,
    text: truncateWorkbenchText(chunk.text, maxChars),
  };
}

function capTabChunks(tab: WorkbenchTabState): void {
  if (tab.chunks.length > MAX_UI_CHUNKS) {
    tab.chunks.splice(0, tab.chunks.length - MAX_UI_CHUNKS);
  }
  let totalChars = 0;
  for (const c of tab.chunks) {
    totalChars += c.text.length;
  }
  while (tab.chunks.length > 1 && totalChars > MAX_WORKBENCH_TOTAL_CHARS) {
    const dropped = tab.chunks.shift()!;
    totalChars -= dropped.text.length;
  }
}

function appendAnsiSegments(parent: HTMLElement, segments: AnsiSegment[]): void {
  for (const seg of segments) {
    if (!seg.text) continue;
    if (seg.classes.length === 0) {
      parent.append(
        typeof document.createTextNode === 'function'
          ? document.createTextNode(seg.text)
          : seg.text,
      );
      continue;
    }
    const span = document.createElement('span');
    span.className = seg.classes.join(' ');
    span.textContent = seg.text;
    parent.append(span);
  }
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === 'undefined') return false;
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

interface RenderedChunkMeta {
  seq: number;
  stream: string;
  text: string;
  el: HTMLElement;
  endStdoutState: AnsiParserState;
  endStderrState: AnsiParserState;
  hadPendingAtEnd: boolean;
}

export class TerminalWorkbenchPanel {
  readonly el: HTMLElement;
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly eventSourceFactory: TerminalEventSourceFactory | null;
  private readonly windowManager: FloatingWindowManager;
  private readonly mode: 'embedded' | 'drawer';
  private readonly onNotify?: (title: string, subtitle?: string) => void;
  private readonly onBeforeFloat?: () => void;
  private readonly onFloatChange?: (floated: boolean) => void;
  private readonly onToggleFloatingDrawer?: () => void;
  private readonly onCloseDrawer?: () => void;

  private readonly statusPillEl: HTMLSpanElement;
  private readonly envBadgeEl: HTMLSpanElement;
  private readonly tabListEl: HTMLDivElement;
  private readonly newTabBtn: HTMLButtonElement;
  private readonly shellBtn: HTMLButtonElement;
  private readonly ptyHostEl: HTMLDivElement;
  private readonly ptyOpener: typeof openPtyTerminal;
  private pty: PtyTerminalHandle | null = null;
  private ptyOpenSeq = 0;
  private readonly clearBtn: HTMLButtonElement;
  private readonly interruptBtn: HTMLButtonElement;
  private readonly killBtn: HTMLButtonElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly floatWindowBtn: HTMLButtonElement | null;
  private readonly floatBtn: HTMLButtonElement | null;
  private readonly closeBtn: HTMLButtonElement | null;
  private readonly breadcrumbEl: HTMLElement;
  private readonly bannerEl: HTMLDivElement;
  private readonly snippetsEl: HTMLDivElement;
  private readonly outputEl: HTMLDivElement;
  private readonly formEl: HTMLFormElement;
  private readonly promptEl: HTMLSpanElement;
  private readonly inputEl: HTMLInputElement;
  private readonly runBtn: HTMLButtonElement;

  private enabled = false;
  private interruptSupported = true;
  private disabledReason: string | null =
    'Local terminal execution is disabled by default. Restart cgs-server on loopback (127.0.0.1) with CGS_ENABLE_LOCAL_TERMINAL=1 to enable it.';
  private snippets: TerminalQuickSnippet[] = [...WORKBENCH_QUICK_SNIPPETS];
  private tabs = new Map<string, WorkbenchTabState>();
  private tabOrder: string[] = [];
  private activeTabId: string | null = null;
  private activeAbortCtrls = new Map<string, AbortController>();
  private refreshAbortCtrl: AbortController | null = null;
  private createAbortCtrls = new Set<AbortController>();
  private outputAbortCtrls = new Map<string, AbortController>();
  private streams = new Map<string, TerminalEventSourceLike>();
  private streamConnected = new Set<string>();
  private reconnectEligible = new Set<string>();
  private reconnectAttempts = new Map<string, number>();
  private streamFailed = new Set<string>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private requestEpoch = 0;
  private pollingPaused = false;
  private selectTabSeq = 0;
  private floatingHandle: FloatingWindowHandle | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollInFlight = false;
  private destroyed = false;
  private attachedContext: TerminalAttachContext | null = null;
  private attachedSessionId: string | null = null;
  private attachInFlight = false;
  private renderedSessionId: string | null = null;
  private renderedChunkMeta: RenderedChunkMeta[] = [];
  private outputEmptyEl: HTMLElement | null = null;

  constructor(opts: TerminalWorkbenchPanelOptions = {}) {
    this.apiBase = opts.apiBase ?? API_BASE;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.eventSourceFactory =
      opts.eventSourceFactory ??
      ((url: string) => createAuthenticatedFetchEventSource(url, this.fetchImpl, this.apiBase));
    this.windowManager = opts.floatingWindowManager ?? defaultFloatingWindowManager;
    this.mode = opts.mode ?? 'embedded';
    this.onNotify = opts.onNotify;
    this.onBeforeFloat = opts.onBeforeFloat;
    this.onFloatChange = opts.onFloatChange;
    this.onToggleFloatingDrawer = opts.onToggleFloatingDrawer;
    this.onCloseDrawer = opts.onCloseDrawer;
    this.ptyOpener = opts.ptyOpener ?? openPtyTerminal;

    this.el = document.createElement('section');
    this.el.className = `tw-panel tw-mode-${this.mode}`;
    this.el.setAttribute('aria-label', 'Science Terminal Workbench');
    this.el.addEventListener('keydown', (ev) => {
      // In shell mode xterm.js owns every key, Ctrl+C included.
      if (this.isShellOpen()) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'c') {
        const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
        const selection = typeof window !== 'undefined' ? window.getSelection?.()?.toString() ?? '' : '';
        const targetEl = ev.target as { selectionStart?: number | null; selectionEnd?: number | null } | null;
        const hasInputSelection =
          typeof targetEl?.selectionStart === 'number' &&
          typeof targetEl?.selectionEnd === 'number' &&
          targetEl.selectionStart !== targetEl.selectionEnd;
        if (this.interruptSupported && tab?.running && !selection && !hasInputSelection) {
          ev.preventDefault();
          void this.interruptActiveCommand();
        }
      }
    });

    // Top bar: tabs + status + controls
    const topBar = document.createElement('div');
    topBar.className = 'tw-topbar';

    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'tw-tabs-wrap';

    this.tabListEl = document.createElement('div');
    this.tabListEl.className = 'tw-tablist';
    this.tabListEl.setAttribute('role', 'tablist');
    this.tabListEl.setAttribute('aria-label', 'Terminal sessions');
    this.unbindTablist = bindRovingTablist(this.tabListEl);

    this.newTabBtn = document.createElement('button');
    this.newTabBtn.type = 'button';
    this.newTabBtn.className = 'tw-btn tw-btn-ghost';
    this.newTabBtn.textContent = '+ New Tab';
    this.newTabBtn.setAttribute('data-tooltip', 'Open a new interactive terminal tab');
    this.newTabBtn.setAttribute('aria-label', 'Open new terminal tab');
    this.newTabBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.createSession();
    });

    this.shellBtn = document.createElement('button');
    this.shellBtn.type = 'button';
    this.shellBtn.className = 'tw-btn tw-btn-ghost';
    this.shellBtn.textContent = 'Shell';
    this.shellBtn.setAttribute('data-action', 'pty-shell');
    this.shellBtn.setAttribute('aria-pressed', 'false');
    this.shellBtn.setAttribute('data-tooltip', 'Interactive shell on a real terminal');
    this.shellBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.toggleShell();
    });

    tabsWrap.append(this.tabListEl, this.newTabBtn, this.shellBtn);

    const controls = document.createElement('div');
    controls.className = 'tw-controls';

    this.statusPillEl = document.createElement('span');
    this.statusPillEl.className = 'tw-status-pill is-disabled';
    this.statusPillEl.textContent = 'Disabled';

    this.envBadgeEl = document.createElement('span');
    this.envBadgeEl.className = 'tw-env-badge';
    this.envBadgeEl.hidden = true;

    this.interruptBtn = document.createElement('button');
    this.interruptBtn.type = 'button';
    this.interruptBtn.className = 'tw-btn tw-btn-warn';
    this.interruptBtn.textContent = 'Interrupt';
    this.interruptBtn.disabled = true;
    this.interruptBtn.setAttribute('data-action', 'interrupt');
    this.interruptBtn.setAttribute('data-tooltip', 'Send SIGINT (Ctrl+C) to interrupt running command');
    this.interruptBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.interruptActiveCommand();
    });

    this.killBtn = document.createElement('button');
    this.killBtn.type = 'button';
    this.killBtn.className = 'tw-btn tw-btn-danger';
    this.killBtn.textContent = 'Kill';
    this.killBtn.disabled = true;
    this.killBtn.setAttribute('data-tooltip', 'Force-kill (SIGKILL) active process group in current tab');
    this.killBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.killActiveCommand();
    });

    this.clearBtn = document.createElement('button');
    this.clearBtn.type = 'button';
    this.clearBtn.className = 'tw-btn';
    this.clearBtn.textContent = 'Clear';
    this.clearBtn.setAttribute('data-tooltip', 'Clear buffered output for current tab');
    this.clearBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.clearActiveTab();
    });

    this.copyBtn = document.createElement('button');
    this.copyBtn.type = 'button';
    this.copyBtn.className = 'tw-btn';
    this.copyBtn.textContent = 'Copy Output';
    this.copyBtn.setAttribute('data-tooltip', 'Copy plain-text terminal output to clipboard');
    this.copyBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.copyActiveOutput();
    });

    controls.append(
      this.statusPillEl,
      this.envBadgeEl,
      this.interruptBtn,
      this.killBtn,
      this.clearBtn,
      this.copyBtn,
    );

    if (this.mode === 'embedded') {
      this.floatWindowBtn = document.createElement('button');
      this.floatWindowBtn.type = 'button';
      this.floatWindowBtn.className = 'tw-btn';
      this.floatWindowBtn.textContent = 'Float Terminal';
      this.floatWindowBtn.setAttribute('data-action', 'float-terminal');
      this.floatWindowBtn.setAttribute('aria-pressed', 'false');
      this.floatWindowBtn.setAttribute(
        'data-tooltip',
        'Detach terminal into a draggable, resizable floating window',
      );
      this.floatWindowBtn.addEventListener('click', () => {
        uisfx.play('click');
        this.toggleFloatWindow();
      });
      controls.append(this.floatWindowBtn);
    } else {
      this.floatWindowBtn = null;
    }

    if (this.mode === 'embedded' && this.onToggleFloatingDrawer) {
      this.floatBtn = document.createElement('button');
      this.floatBtn.type = 'button';
      this.floatBtn.className = 'tw-btn';
      this.floatBtn.textContent = 'Floating Drawer';
      this.floatBtn.setAttribute('data-tooltip', 'Toggle floating bottom terminal drawer');
      this.floatBtn.addEventListener('click', () => {
        uisfx.play('click');
        this.onToggleFloatingDrawer?.();
      });
      controls.append(this.floatBtn);
    } else {
      this.floatBtn = null;
    }

    if (this.mode === 'drawer' && this.onCloseDrawer) {
      this.closeBtn = document.createElement('button');
      this.closeBtn.type = 'button';
      this.closeBtn.className = 'tw-btn';
      this.closeBtn.textContent = 'Close';
      this.closeBtn.setAttribute('data-tooltip', 'Close floating terminal drawer');
      this.closeBtn.addEventListener('click', () => {
        uisfx.play('click');
        this.onCloseDrawer?.();
      });
      controls.append(this.closeBtn);
    } else {
      this.closeBtn = null;
    }

    topBar.append(tabsWrap, controls);

    // Working-directory breadcrumb bar
    this.breadcrumbEl = document.createElement('nav');
    this.breadcrumbEl.className = 'tw-breadcrumb';
    this.breadcrumbEl.setAttribute('aria-label', 'Working directory path');

    // Opt-in disabled / status banner
    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'tw-banner';
    this.bannerEl.setAttribute('role', 'status');
    this.bannerEl.hidden = true;

    // Quick astrophysics & Slurm command snippets bar
    this.snippetsEl = document.createElement('div');
    this.snippetsEl.className = 'tw-snippets';
    this.snippetsEl.setAttribute('aria-label', 'Quick astrophysics and Slurm commands');

    // Output log viewport
    this.outputEl = document.createElement('div');
    this.outputEl.className = 'tw-output';
    this.outputEl.setAttribute('role', 'log');
    this.outputEl.setAttribute('aria-live', 'polite');
    this.outputEl.setAttribute('aria-label', 'Terminal command output');
    this.outputEl.tabIndex = 0;

    // Command input form
    this.formEl = document.createElement('form');
    this.formEl.className = 'tw-input-row';
    this.formEl.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void this.runCommand(this.inputEl.value);
    });

    this.promptEl = document.createElement('span');
    this.promptEl.className = 'tw-prompt';
    this.promptEl.setAttribute('aria-hidden', 'true');
    this.promptEl.textContent = '$';

    this.inputEl = document.createElement('input');
    this.inputEl.type = 'text';
    this.inputEl.className = 'tw-input';
    this.inputEl.autocomplete = 'off';
    this.inputEl.spellcheck = false;
    this.inputEl.placeholder = 'Run shell, Slurm, yt, or cgs-cli command (Up/Down for history)';
    this.inputEl.setAttribute('aria-label', 'Terminal command input');
    this.inputEl.addEventListener('keydown', (ev) => this.handleInputKeydown(ev));

    this.runBtn = document.createElement('button');
    this.runBtn.type = 'submit';
    this.runBtn.className = 'tw-btn tw-btn-primary';
    this.runBtn.textContent = 'Run';
    this.runBtn.setAttribute('data-tooltip', 'Execute command in active terminal tab');

    this.formEl.append(this.promptEl, this.inputEl, this.runBtn);

    // PTY shell view (xterm.js), shown in place of the command log while the shell is open
    this.ptyHostEl = document.createElement('div');
    this.ptyHostEl.className = 'tw-pty';
    this.ptyHostEl.setAttribute('aria-label', 'Interactive shell');
    this.ptyHostEl.hidden = true;
    this.ptyHostEl.addEventListener('keydown', (ev) => {
      // Shield Escape from ancestor modal/drawer/floating-window listeners once xterm receives it.
      if (ev.key === 'Escape' && this.isShellOpen()) {
        ev.stopPropagation();
      }
    });

    this.el.append(
      topBar,
      this.breadcrumbEl,
      this.bannerEl,
      this.snippetsEl,
      this.outputEl,
      this.ptyHostEl,
      this.formEl,
    );

    this.renderSnippets();
    this.renderAll();
  }

  isShellOpen(): boolean {
    return !this.ptyHostEl.hidden;
  }

  /** Open or close the PTY shell view. Resolves to whether the shell is open afterwards. */
  async toggleShell(): Promise<boolean> {
    if (this.isShellOpen()) {
      this.closeShell();
      return false;
    }
    if (!this.enabled || this.destroyed) return false;
    const seq = ++this.ptyOpenSeq;
    this.setShellMode(true);
    try {
      const handle = await this.ptyOpener(this.ptyHostEl, {
        apiBase: this.apiBase,
        onExit: (message) => {
          if (this.ptyOpenSeq !== seq) return;
          this.closeShell();
          this.onNotify?.(message);
        },
      });
      if (this.ptyOpenSeq !== seq || this.destroyed) {
        handle.dispose();
        return false;
      }
      this.pty = handle;
      handle.focus();
      return true;
    } catch (err) {
      if (this.ptyOpenSeq === seq) this.closeShell();
      this.onNotify?.('Shell unavailable', err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  closeShell(): void {
    this.ptyOpenSeq += 1;
    const handle = this.pty;
    this.pty = null;
    handle?.dispose();
    this.ptyHostEl.innerHTML = '';
    this.setShellMode(false);
  }

  private setShellMode(on: boolean): void {
    this.ptyHostEl.hidden = !on;
    this.outputEl.hidden = on;
    this.formEl.hidden = on;
    this.snippetsEl.hidden = on;
    this.breadcrumbEl.hidden = on;
    this.shellBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (!this.destroyed) {
      this.renderAll();
    }
  }

  getActiveSessionCount(): number {
    return this.tabOrder.length;
  }

  isFloated(): boolean {
    return this.floatingHandle !== null;
  }

  isStreamConnected(sessionId?: string): boolean {
    const id = sessionId ?? this.activeTabId;
    return id !== null && this.streamConnected.has(id);
  }

  focusFloatingWindow(): boolean {
    if (!this.floatingHandle) return false;
    this.onBeforeFloat?.();
    this.floatingHandle.restore();
    return this.floatingHandle.focus();
  }

  toggleFloatWindow(): boolean {
    if (this.destroyed) return false;
    if (this.floatingHandle) {
      const id = this.floatingHandle.id;
      this.windowManager.dockWindow(id);
      this.syncFloatButtonState(false);
      this.onFloatChange?.(false);
      return false;
    }
    this.onBeforeFloat?.();
    const handle = this.windowManager.floatElement(this.el, {
      id: 'terminal-workbench',
      title: 'Science Terminal Workbench',
      badge: 'LIVE SSE',
      width: 760,
      height: 520,
      minWidth: 420,
      minHeight: 280,
      flushBody: true,
      restoreOnClose: true,
      onDock: () => {
        this.floatingHandle = null;
        this.syncFloatButtonState(false);
        this.onFloatChange?.(false);
      },
      onClose: () => {
        this.floatingHandle = null;
        this.syncFloatButtonState(false);
        this.pausePolling();
        this.closeShell();
        this.onFloatChange?.(false);
      },
    });
    this.floatingHandle = handle;
    this.syncFloatButtonState(true);
    this.onFloatChange?.(true);
    this.focusInput();
    return true;
  }

  private syncFloatButtonState(floated: boolean): void {
    this.el.classList.toggle('is-floated', floated);
    if (this.floatWindowBtn) {
      this.floatWindowBtn.textContent = floated ? 'Dock Terminal' : 'Float Terminal';
      this.floatWindowBtn.setAttribute('aria-pressed', floated ? 'true' : 'false');
      this.floatWindowBtn.setAttribute(
        'data-tooltip',
        floated
          ? 'Dock floating terminal back into the workbench pane'
          : 'Detach terminal into a draggable, resizable floating window',
      );
    }
  }

  private connectSessionStream(sessionId: string): void {
    if (this.destroyed || !this.enabled || !this.eventSourceFactory) return;
    const existing = this.streams.get(sessionId);
    if (existing) {
      const prevAttempt = this.reconnectAttempts.get(sessionId);
      const prevFailed = this.streamFailed.has(sessionId);
      const prevEligible = this.reconnectEligible.has(sessionId);
      if (existing.readyState === 2) {
        this.disconnectSessionStream(sessionId);
        if (prevAttempt === undefined) this.reconnectAttempts.delete(sessionId);
        else this.reconnectAttempts.set(sessionId, prevAttempt);
        if (!prevFailed) this.streamFailed.delete(sessionId);
        if (prevEligible) this.reconnectEligible.add(sessionId);
      } else {
        return;
      }
    }
    const tab = this.tabs.get(sessionId);
    if (!tab) return;

    const lastSeq = tab.chunks.reduce((max, c) => (c.seq > max ? c.seq : max), 0);
    const url = `${this.apiBase}/api/terminal/sessions/${encodeURIComponent(sessionId)}/stream?since_seq=${lastSeq}`;
    let es: TerminalEventSourceLike | null = null;
    try {
      es = this.eventSourceFactory(url);
    } catch {
      es = null;
    }
    if (!es) return;

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.streams.set(sessionId, es);
    this.reconnectEligible.add(sessionId);

    es.addEventListener('snapshot', (ev) => {
      if (this.destroyed) return;
      this.streamConnected.add(sessionId);
      this.reconnectAttempts.delete(sessionId);
      this.streamFailed.delete(sessionId);
      const raw = (ev as MessageEvent).data;
      if (typeof raw !== 'string') return;
      try {
        const snap = JSON.parse(raw) as TerminalStreamSnapshotEvent;
        const current = this.tabs.get(sessionId);
        if (!current) return;
        current.session.cwd = snap.cwd;
        current.session.active_env = snap.active_env;
        current.session.running = snap.running;
        if (Number.isFinite(snap.next_seq)) {
          current.session.next_seq = Math.max(current.session.next_seq, snap.next_seq);
        }
        current.running = snap.running;
        if (this.activeTabId === sessionId) {
          this.renderAll();
        } else {
          this.renderTabs();
        }
      } catch {
        // Ignore malformed snapshot frame
      }
    });

    es.addEventListener('chunk', (ev) => {
      if (this.destroyed) return;
      const wasConnected = this.streamConnected.has(sessionId);
      this.streamConnected.add(sessionId);
      this.reconnectAttempts.delete(sessionId);
      this.streamFailed.delete(sessionId);
      const raw = (ev as MessageEvent).data;
      if (typeof raw !== 'string') return;
      try {
        const chunk = JSON.parse(raw) as TerminalOutputChunk;
        this.ingestStreamChunk(sessionId, chunk);
        if (!wasConnected && this.activeTabId === sessionId) {
          this.renderStatusPill();
        }
      } catch {
        // Ignore malformed chunk frame
      }
    });

    es.addEventListener('status', (ev) => {
      if (this.destroyed) return;
      this.streamConnected.add(sessionId);
      this.reconnectAttempts.delete(sessionId);
      this.streamFailed.delete(sessionId);
      const raw = (ev as MessageEvent).data;
      if (typeof raw !== 'string') return;
      try {
        const status = JSON.parse(raw) as TerminalStreamStatusEvent;
        const current = this.tabs.get(sessionId);
        if (!current) return;
        current.session.cwd = status.cwd;
        current.session.active_env = status.active_env;
        current.session.running = status.running;
        current.running = status.running;
        if (typeof status.exit_code !== 'undefined') {
          current.session.last_exit_code = status.exit_code;
        }
        if (Number.isFinite(status.next_seq)) {
          current.session.next_seq = Math.max(current.session.next_seq, status.next_seq);
        }
        if (this.activeTabId === sessionId) {
          this.renderAll();
        } else {
          this.renderTabs();
        }
        this.syncPolling();
      } catch {
        // Ignore malformed status frame
      }
    });

    es.addEventListener('cleared', () => {
      if (this.destroyed) return;
      const current = this.tabs.get(sessionId);
      if (!current) return;
      current.clearEpoch += 1;
      current.chunks = [];
      if (this.activeTabId === sessionId) {
        this.renderOutput();
      }
    });

    es.addEventListener('closed', () => {
      this.reconnectEligible.delete(sessionId);
      this.reconnectAttempts.delete(sessionId);
      this.streamFailed.delete(sessionId);
      this.disconnectSessionStream(sessionId);
    });

    es.addEventListener('error', () => {
      this.disconnectSessionStream(sessionId);
      this.syncPolling();
    });
  }

  private ingestStreamChunk(sessionId: string, chunk: TerminalOutputChunk): void {
    const tab = this.tabs.get(sessionId);
    if (!tab) return;
    const normalized = normalizeWorkbenchChunk(chunk);
    if (
      tab.chunks.some(
        (c) =>
          c.seq === normalized.seq &&
          c.stream === normalized.stream &&
          c.text === normalized.text,
      )
    ) {
      return;
    }
    const optIdx = tab.chunks.findIndex(
      (c) =>
        c.seq === normalized.seq &&
        c.stream === 'command' &&
        normalized.stream === 'command',
    );
    if (optIdx >= 0) {
      tab.chunks[optIdx] = normalized;
    } else {
      tab.chunks.push(normalized);
    }
    capTabChunks(tab);
    if (Number.isFinite(normalized.seq)) {
      tab.session.next_seq = Math.max(tab.session.next_seq, normalized.seq + 1);
    }
    if (this.activeTabId === sessionId) {
      this.renderOutput();
      this.copyBtn.disabled = !this.enabled || tab.chunks.length === 0;
    }
  }

  private disconnectSessionStream(sessionId: string): void {
    const wasDropped =
      !this.destroyed &&
      !this.pollingPaused &&
      this.reconnectEligible.has(sessionId);
    const es = this.streams.get(sessionId);
    if (es) {
      try {
        es.close();
      } catch {
        // Ignore close errors
      }
      this.streams.delete(sessionId);
    }
    this.streamConnected.delete(sessionId);
    if (wasDropped) {
      const nextAttempt = (this.reconnectAttempts.get(sessionId) ?? 0) + 1;
      this.reconnectAttempts.set(sessionId, nextAttempt);
      this.streamFailed.add(sessionId);
      if (nextAttempt >= MAX_SSE_RECONNECT_ATTEMPTS) {
        this.reconnectEligible.delete(sessionId);
      }
    }
    if (!this.destroyed && this.activeTabId === sessionId) {
      this.renderStatusPill();
    }
  }

  private disconnectAllStreams(): void {
    for (const id of [...this.streams.keys()]) {
      this.disconnectSessionStream(id);
    }
  }

  private abortPendingFetches(): void {
    this.requestEpoch += 1;
    this.refreshAbortCtrl?.abort();
    this.refreshAbortCtrl = null;
    for (const ctrl of this.createAbortCtrls) {
      ctrl.abort();
    }
    this.createAbortCtrls.clear();
    for (const ctrl of this.outputAbortCtrls.values()) {
      ctrl.abort();
    }
    this.outputAbortCtrls.clear();
  }

  getActiveSession(): TerminalSessionSummary | null {
    if (!this.activeTabId) return null;
    return this.tabs.get(this.activeTabId)?.session ?? null;
  }

  getAttachedContext(): TerminalAttachContext | null {
    return this.attachedContext;
  }

  focusInput(): void {
    if (!this.inputEl.disabled) {
      this.inputEl.focus();
    }
  }

  async refresh(opts?: { autoCreateIfEmpty?: boolean }): Promise<void> {
    if (this.destroyed) return;
    this.pollingPaused = false;
    this.refreshAbortCtrl?.abort();
    const controller = new AbortController();
    this.refreshAbortCtrl = controller;
    const epoch = this.requestEpoch;
    const autoCreateIfEmpty = (opts?.autoCreateIfEmpty ?? true) && !this.attachInFlight;
    try {
      const resp = await this.fetchImpl(`${this.apiBase}/api/terminal/sessions`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || epoch !== this.requestEpoch) return;
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as ListTerminalSessionsPayload;
      if (this.destroyed || controller.signal.aborted || epoch !== this.requestEpoch) return;

      this.enabled = Boolean(data.enabled);
      this.interruptSupported = data.interrupt_supported ?? true;
      this.disabledReason = data.disabled_reason ?? null;
      if (Array.isArray(data.snippets) && data.snippets.length > 0) {
        this.snippets = data.snippets;
      }

      if (!this.enabled) {
        this.reconnectEligible.clear();
        this.reconnectAttempts.clear();
        this.streamFailed.clear();
        this.disconnectAllStreams();
      } else {
        const seen = new Set<string>();
        for (const sess of data.sessions ?? []) {
          seen.add(sess.id);
          const existing = this.tabs.get(sess.id);
          if (existing) {
            existing.session = sess;
            existing.running = sess.running;
          } else {
            this.tabs.set(sess.id, {
              session: sess,
              chunks: [],
              history: [],
              historyCursor: -1,
              historyDraft: '',
              running: sess.running,
              lastError: '',
              clearEpoch: 0,
            });
            this.tabOrder.push(sess.id);
          }
        }
        for (const id of [...this.tabOrder]) {
          if (!seen.has(id)) {
            this.reconnectEligible.delete(id);
            this.reconnectAttempts.delete(id);
            this.streamFailed.delete(id);
            this.outputAbortCtrls.get(id)?.abort();
            this.outputAbortCtrls.delete(id);
            this.disconnectSessionStream(id);
            this.tabs.delete(id);
            this.tabOrder = this.tabOrder.filter((x) => x !== id);
          }
        }
        if (!this.activeTabId || !this.tabs.has(this.activeTabId)) {
          this.selectTabSeq += 1;
          this.activeTabId = this.tabOrder[0] ?? null;
        }
        if (this.tabOrder.length === 0 && autoCreateIfEmpty) {
          await this.createSession();
          return;
        }
        if (this.activeTabId) {
          const targetId = this.activeTabId;
          this.reconnectAttempts.delete(targetId);
          this.streamFailed.delete(targetId);
          await this.fetchSessionOutput(targetId);
          if (
            this.destroyed ||
            controller.signal.aborted ||
            epoch !== this.requestEpoch ||
            this.activeTabId !== targetId
          ) {
            return;
          }
          this.connectSessionStream(targetId);
        }
      }
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || epoch !== this.requestEpoch) return;
      this.enabled = false;
      this.disabledReason = `Unable to reach terminal workbench API (${err instanceof Error ? err.message : String(err)}).`;
      this.reconnectEligible.clear();
      this.reconnectAttempts.clear();
      this.streamFailed.clear();
      this.disconnectAllStreams();
    } finally {
      if (this.refreshAbortCtrl === controller) {
        this.refreshAbortCtrl = null;
      }
    }
    this.renderSnippets();
    this.renderAll();
    this.syncPolling();
  }

  /**
   * Open or focus a terminal session rooted in a worker's confined `workdir`
   * and surface worker-specific quick inspection commands.
   */
  async attachToWorkdir(ctx: TerminalAttachContext): Promise<TerminalSessionSummary | null> {
    if (this.destroyed) return null;
    // The attached session runs in the command log, so leave shell mode.
    if (this.isShellOpen()) this.closeShell();
    this.attachInFlight = true;
    try {
      const cleanCwd = ctx.cwd.trim();
      const normalizedTarget = normalizeWorkbenchPath(cleanCwd);
      const label =
        ctx.label?.trim() ||
        (ctx.workerName?.trim() ? `worker: ${ctx.workerName.trim()}` : 'Worker Shell');

      this.attachedContext = {
        ...ctx,
        cwd: cleanCwd,
        label,
      };

      await this.refresh({ autoCreateIfEmpty: false });
      if (this.destroyed) return null;

      if (!this.enabled) {
        this.renderSnippets();
        this.renderAll();
        this.onNotify?.(
          'Local Terminal Disabled',
          `Restart cgs-server with ${WORKBENCH_OPT_IN_SNIPPET} to attach to ${cleanCwd || 'worker workdir'}.`,
        );
        return null;
      }

      // Reuse an existing session already rooted in the worker's confined workdir if present.
      let matchedId: string | null = null;
      if (normalizedTarget) {
        for (const id of this.tabOrder) {
          const tab = this.tabs.get(id);
          if (!tab) continue;
          if (normalizeWorkbenchPath(tab.session.cwd) === normalizedTarget) {
            matchedId = id;
            if (tab.session.label === label) {
              break;
            }
          }
        }
      }

      if (matchedId) {
        this.selectTabSeq += 1;
        this.attachedSessionId = matchedId;
        this.activeTabId = matchedId;
        const tab = this.tabs.get(matchedId);
        if (tab) {
          this.inputEl.value = tab.historyDraft;
        }
        await this.fetchSessionOutput(matchedId);
        if (this.destroyed) return null;
        this.connectSessionStream(matchedId);
        this.renderSnippets();
        this.renderAll();
        this.syncPolling();
        this.focusInput();
        const summary = this.tabs.get(matchedId)?.session ?? null;
        if (summary) {
          this.onNotify?.('Terminal Attached', `${summary.label} (${summary.cwd})`);
        }
        return summary;
      }

      const created = await this.createSession({ label, cwd: cleanCwd || undefined });
      if (created && !this.destroyed) {
        this.attachedSessionId = created.id;
        this.renderSnippets();
        this.renderAll();
        this.focusInput();
        this.onNotify?.('Terminal Attached', `${created.label} (${created.cwd})`);
      }
      return created;
    } finally {
      this.attachInFlight = false;
    }
  }

  pausePolling(): void {
    this.pollingPaused = true;
    this.reconnectEligible.clear();
    this.reconnectAttempts.clear();
    this.streamFailed.clear();
    this.abortPendingFetches();
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.disconnectAllStreams();
  }

  private hasUnstreamedRunningTab(): boolean {
    for (const [id, tab] of this.tabs.entries()) {
      if (tab.running && !this.streamConnected.has(id)) return true;
    }
    return false;
  }

  private syncPolling(): void {
    if (this.destroyed || !this.enabled || this.pollingPaused) {
      if (this.pollTimer !== null) {
        clearTimeout(this.pollTimer);
        this.pollTimer = null;
      }
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      return;
    }

    if (
      this.activeTabId &&
      this.reconnectEligible.has(this.activeTabId) &&
      !this.streams.has(this.activeTabId) &&
      this.reconnectTimer === null
    ) {
      const targetId = this.activeTabId;
      const attempt = this.reconnectAttempts.get(targetId) ?? 0;
      if (attempt < MAX_SSE_RECONNECT_ATTEMPTS) {
        const delayMs = Math.min(
          SSE_RECONNECT_MAX_MS,
          SSE_RECONNECT_BASE_MS * 2 ** Math.max(0, attempt - 1),
        );
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (
            !this.destroyed &&
            this.enabled &&
            !this.pollingPaused &&
            this.activeTabId === targetId &&
            this.reconnectEligible.has(targetId)
          ) {
            this.connectSessionStream(targetId);
          }
        }, delayMs);
      }
    }

    if (!this.hasUnstreamedRunningTab()) {
      if (this.pollTimer !== null) {
        clearTimeout(this.pollTimer);
        this.pollTimer = null;
      }
      return;
    }
    if (this.pollTimer === null) {
      this.pollTimer = setTimeout(() => {
        this.pollTimer = null;
        void this.pollRunningState();
      }, 300);
    }
  }

  private async pollRunningState(): Promise<void> {
    if (this.destroyed || !this.enabled || this.pollInFlight) return;
    this.pollInFlight = true;
    try {
      const runningIds: string[] = [];
      for (const id of this.tabOrder) {
        if (this.tabs.get(id)?.running) {
          runningIds.push(id);
        }
      }
      if (runningIds.length === 0) return;

      const activeIsRunning =
        this.activeTabId !== null && runningIds.includes(this.activeTabId);
      if (activeIsRunning && this.activeTabId) {
        await this.fetchSessionOutput(this.activeTabId);
      }
      for (const id of runningIds) {
        if (id !== this.activeTabId) {
          await this.fetchSessionOutput(id);
        }
      }
      if (!this.destroyed) {
        this.renderAll();
      }
    } finally {
      this.pollInFlight = false;
      this.syncPolling();
    }
  }

  async createSession(
    labelOrOpts?: string | { label?: string; cwd?: string },
  ): Promise<TerminalSessionSummary | null> {
    if (this.destroyed || !this.enabled) return null;
    const opts = typeof labelOrOpts === 'string' ? { label: labelOrOpts } : (labelOrOpts ?? {});
    const bodyPayload: Record<string, unknown> = { activate_env: true };
    if (opts.label?.trim()) {
      bodyPayload.label = opts.label.trim();
    }
    if (opts.cwd?.trim()) {
      bodyPayload.cwd = opts.cwd.trim();
    }
    const controller = new AbortController();
    this.createAbortCtrls.add(controller);
    this.newTabBtn.disabled = true;
    const epoch = this.requestEpoch;
    try {
      const resp = await this.fetchImpl(`${this.apiBase}/api/terminal/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });
      const rawData: unknown = await resp.json().catch(() => null);
      if (this.destroyed || controller.signal.aborted || epoch !== this.requestEpoch) return null;
      const data = rawData && typeof rawData === 'object' ? (rawData as Record<string, unknown>) : null;
      if (!resp.ok || !data) {
        const msg =
          typeof data?.error === 'string'
            ? data.error
            : resp.ok
              ? 'Invalid JSON response from terminal server'
              : `HTTP ${resp.status}`;
        this.onNotify?.('Terminal tab failed', msg);
        return null;
      }
      const summary = data as unknown as TerminalSessionSummary;
      this.tabs.set(summary.id, {
        session: summary,
        chunks: [],
        history: [],
        historyCursor: -1,
        historyDraft: '',
        running: summary.running,
        lastError: '',
        clearEpoch: 0,
      });
      if (!this.tabOrder.includes(summary.id)) {
        this.tabOrder.push(summary.id);
      }
      this.pollingPaused = false;
      this.selectTabSeq += 1;
      this.activeTabId = summary.id;
      this.createAbortCtrls.delete(controller);
      this.connectSessionStream(summary.id);
      this.renderAll();
      this.focusInput();
      return summary;
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || epoch !== this.requestEpoch) return null;
      this.onNotify?.('Terminal tab failed', err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      this.createAbortCtrls.delete(controller);
      if (!this.destroyed) {
        this.newTabBtn.disabled =
          !this.enabled || this.isShellOpen() || this.createAbortCtrls.size > 0;
      }
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    if (this.destroyed) return;
    this.reconnectEligible.delete(sessionId);
    this.reconnectAttempts.delete(sessionId);
    this.streamFailed.delete(sessionId);
    this.outputAbortCtrls.get(sessionId)?.abort();
    this.outputAbortCtrls.delete(sessionId);
    this.disconnectSessionStream(sessionId);
    const ctrl = this.activeAbortCtrls.get(sessionId);
    if (ctrl) {
      ctrl.abort();
      this.activeAbortCtrls.delete(sessionId);
    }
    try {
      await this.fetchImpl(`${this.apiBase}/api/terminal/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      });
    } catch {
      // Remove locally even if server already dropped it
    }
    if (this.destroyed) return;
    this.tabs.delete(sessionId);
    this.tabOrder = this.tabOrder.filter((id) => id !== sessionId);
    if (this.activeTabId === sessionId) {
      this.selectTabSeq += 1;
      this.activeTabId = this.tabOrder[this.tabOrder.length - 1] ?? null;
    }
    if (this.activeTabId) {
      const nextId = this.activeTabId;
      await this.fetchSessionOutput(nextId);
      if (this.destroyed || this.activeTabId !== nextId) return;
      this.connectSessionStream(nextId);
    }
    this.renderAll();
    this.syncPolling();
  }

  async selectTab(sessionId: string): Promise<void> {
    if (!this.tabs.has(sessionId) || this.activeTabId === sessionId) return;
    this.pollingPaused = false;
    this.reconnectAttempts.delete(sessionId);
    this.streamFailed.delete(sessionId);
    const seq = ++this.selectTabSeq;
    const epoch = this.requestEpoch;
    this.activeTabId = sessionId;
    const tab = this.tabs.get(sessionId);
    if (tab) {
      this.inputEl.value = tab.historyDraft;
    }
    this.renderSnippets();
    this.renderAll();
    await this.fetchSessionOutput(sessionId);
    if (
      this.destroyed ||
      epoch !== this.requestEpoch ||
      seq !== this.selectTabSeq ||
      this.activeTabId !== sessionId
    ) {
      return;
    }
    this.connectSessionStream(sessionId);
    this.renderSnippets();
    this.renderAll();
    this.syncPolling();
    this.focusInput();
  }

  async fetchSessionOutput(sessionId: string): Promise<void> {
    if (this.destroyed || !this.enabled) return;
    const tab = this.tabs.get(sessionId);
    if (!tab) return;
    this.outputAbortCtrls.get(sessionId)?.abort();
    const controller = new AbortController();
    this.outputAbortCtrls.set(sessionId, controller);
    const epoch = this.requestEpoch;
    const startSeq = tab.session.next_seq;
    const startClearEpoch = tab.clearEpoch;
    try {
      const resp = await this.fetchImpl(
        `${this.apiBase}/api/terminal/sessions/${encodeURIComponent(sessionId)}/output`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        },
      );
      if (!resp.ok) return;
      const rawPayload: unknown = await resp.json().catch(() => null);
      if (
        this.destroyed ||
        controller.signal.aborted ||
        epoch !== this.requestEpoch ||
        this.tabs.get(sessionId) !== tab ||
        tab.clearEpoch !== startClearEpoch ||
        !rawPayload ||
        typeof rawPayload !== 'object'
      ) {
        return;
      }
      const payload = rawPayload as SessionOutputPayload;
      const payloadNextSeq = Number.isFinite(payload.next_seq)
        ? payload.next_seq
        : tab.session.next_seq;
      const hasNewerStreamChunk =
        tab.session.next_seq > startSeq && payloadNextSeq < tab.session.next_seq;
      if (!hasNewerStreamChunk) {
        tab.session.cwd = payload.cwd;
        tab.session.active_env = payload.active_env;
        tab.session.running = payload.running;
        tab.running = payload.running;
        tab.session.next_seq = Math.max(
          payloadNextSeq,
          startSeq === tab.session.next_seq ? payloadNextSeq : tab.session.next_seq,
        );
        if ((payload.chunks && payload.chunks.length > 0) || !payload.running) {
          tab.chunks = (payload.chunks ?? []).map(normalizeWorkbenchChunk);
          capTabChunks(tab);
        }
      }
    } catch {
      // Ignore transient poll errors and aborts
    } finally {
      if (this.outputAbortCtrls.get(sessionId) === controller) {
        this.outputAbortCtrls.delete(sessionId);
      }
    }
  }

  async runCommand(rawCommand: string): Promise<void> {
    if (this.destroyed || !this.enabled) return;
    this.pollingPaused = false;
    const command = rawCommand.trim();
    if (!command) return;

    if (!this.activeTabId || !this.tabs.has(this.activeTabId)) {
      const created = await this.createSession();
      if (!created) return;
    }
    const sessionId = this.activeTabId!;
    const tab = this.tabs.get(sessionId);
    if (!tab || tab.running) return;

    this.reconnectAttempts.delete(sessionId);
    this.streamFailed.delete(sessionId);
    const historyEntry = truncateWorkbenchText(command, MAX_WORKBENCH_COMMAND_CHARS);
    if (tab.history[tab.history.length - 1] !== historyEntry) {
      tab.history.push(historyEntry);
      if (tab.history.length > 200) {
        tab.history.shift();
      }
    }
    tab.historyCursor = -1;
    tab.historyDraft = '';
    tab.running = true;
    tab.lastError = '';
    this.inputEl.value = '';

    const optimisticSeq = tab.session.next_seq;
    tab.chunks.push(
      normalizeWorkbenchChunk({
        seq: optimisticSeq,
        command_id: tab.session.command_count + 1,
        stream: 'command',
        text: command,
        timestamp_ms: Date.now(),
      }),
    );
    capTabChunks(tab);
    this.connectSessionStream(sessionId);
    this.renderAll();
    this.syncPolling();

    const ctrl = new AbortController();
    this.activeAbortCtrls.set(sessionId, ctrl);

    try {
      const resp = await this.fetchImpl(
        `${this.apiBase}/api/terminal/sessions/${encodeURIComponent(sessionId)}/exec`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ command }),
          signal: ctrl.signal,
        },
      );
      let data: Record<string, unknown> | null = null;
      try {
        data = (await resp.json()) as Record<string, unknown>;
      } catch {
        data = null;
      }
      if (this.destroyed || ctrl.signal.aborted) return;
      if (!resp.ok || !data) {
        const msg =
          typeof data?.error === 'string'
            ? data.error
            : resp.ok
              ? 'Invalid JSON response from terminal server'
              : `HTTP ${resp.status}`;
        tab.lastError = msg;
        tab.chunks.push(
          normalizeWorkbenchChunk({
            seq: optimisticSeq + 1,
            command_id: tab.session.command_count + 1,
            stream: 'stderr',
            text: msg,
            timestamp_ms: Date.now(),
          }),
        );
        capTabChunks(tab);
        if (resp.status === 403) {
          this.enabled = false;
          this.disabledReason = msg;
          this.reconnectEligible.clear();
          this.reconnectAttempts.clear();
          this.streamFailed.clear();
          this.disconnectAllStreams();
        }
      } else {
        const result = data as unknown as SessionExecPayload;
        tab.session.cwd = result.cwd;
        tab.session.active_env = result.active_env;
        tab.session.last_exit_code = result.exit_code;
        tab.session.command_count = result.command_id;
        tab.session.next_seq = result.next_seq;
        await this.fetchSessionOutput(sessionId);
      }
    } catch (err) {
      if (this.destroyed) return;
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      if (!isAbort && !ctrl.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        tab.lastError = msg;
        tab.chunks.push(
          normalizeWorkbenchChunk({
            seq: optimisticSeq + 1,
            command_id: tab.session.command_count + 1,
            stream: 'stderr',
            text: msg,
            timestamp_ms: Date.now(),
          }),
        );
        capTabChunks(tab);
      }
    } finally {
      if (this.activeAbortCtrls.get(sessionId) === ctrl) {
        this.activeAbortCtrls.delete(sessionId);
        if (!this.destroyed) {
          tab.running = false;
          this.renderAll();
          this.syncPolling();
          this.focusInput();
        }
      }
    }
  }

  async interruptActiveCommand(): Promise<boolean> {
    if (this.destroyed || !this.activeTabId || !this.interruptSupported) return false;
    const sessionId = this.activeTabId;
    try {
      const resp = await this.fetchImpl(
        `${this.apiBase}/api/terminal/sessions/${encodeURIComponent(sessionId)}/interrupt`,
        {
          method: 'POST',
          headers: { Accept: 'application/json' },
        },
      );
      if (!resp.ok) return false;
      const data = (await resp.json()) as { interrupted?: boolean };
      const interrupted = Boolean(data?.interrupted);
      if (interrupted) {
        this.onNotify?.('Sent SIGINT (Ctrl+C)', `Interrupted running process group in ${sessionId}`);
      }
      return interrupted;
    } catch {
      return false;
    }
  }

  async killActiveCommand(): Promise<void> {
    if (this.destroyed || !this.activeTabId) return;
    const sessionId = this.activeTabId;
    const ctrl = this.activeAbortCtrls.get(sessionId);
    if (ctrl) {
      ctrl.abort();
      this.activeAbortCtrls.delete(sessionId);
    }
    try {
      await this.fetchImpl(
        `${this.apiBase}/api/terminal/sessions/${encodeURIComponent(sessionId)}/cancel`,
        {
          method: 'POST',
          headers: { Accept: 'application/json' },
        },
      );
      this.onNotify?.('Terminal process cancelled', `Sent SIGKILL to active process group in ${sessionId}`);
    } catch {
      // Ignore network errors on cancel
    }
    if (this.destroyed) return;
    const tab = this.tabs.get(sessionId);
    if (tab) {
      tab.running = false;
      await this.fetchSessionOutput(sessionId);
    }
    this.renderAll();
    this.syncPolling();
  }

  async clearActiveTab(): Promise<void> {
    if (this.destroyed || !this.activeTabId) return;
    const sessionId = this.activeTabId;
    const tab = this.tabs.get(sessionId);
    if (!tab) return;
    tab.clearEpoch += 1;
    tab.chunks = [];
    tab.lastError = '';
    this.outputAbortCtrls.get(sessionId)?.abort();
    this.outputAbortCtrls.delete(sessionId);
    this.renderOutput();
    if (this.enabled) {
      try {
        await this.fetchImpl(
          `${this.apiBase}/api/terminal/sessions/${encodeURIComponent(sessionId)}/clear`,
          {
            method: 'POST',
            headers: { Accept: 'application/json' },
          },
        );
      } catch {
        // Local clear already applied
      }
    }
  }

  async copyActiveOutput(): Promise<void> {
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (!tab || tab.chunks.length === 0) {
      this.onNotify?.('Nothing to copy', 'Run a command to capture output first.');
      return;
    }
    const stdoutState = createAnsiParserState();
    const stderrState = createAnsiParserState();
    const plain = tab.chunks
      .map((chunk, idx) => {
        if (chunk.stream === 'command') {
          Object.assign(stdoutState, createAnsiParserState());
          Object.assign(stderrState, createAnsiParserState());
          return `$ ${stripAnsiPlainText(chunk.text)}`;
        }
        const flush = !tab.running && idx === tab.chunks.length - 1;
        if (chunk.stream === 'stdout') {
          return parseAnsiSegmentsWithState(chunk.text, stdoutState, { flush })
            .map((s) => s.text)
            .join('');
        }
        if (chunk.stream === 'stderr') {
          return parseAnsiSegmentsWithState(chunk.text, stderrState, { flush })
            .map((s) => s.text)
            .join('');
        }
        return stripAnsiPlainText(chunk.text);
      })
      .join('\n');
    const ok = await copyTextSafe(plain);
    if (ok) {
      this.onNotify?.('Terminal output copied', `${tab.session.label} output copied to clipboard.`);
    }
  }

  private handleInputKeydown(ev: KeyboardEvent): void {
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (!tab) return;
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      const nav = navigateWorkbenchHistory(
        tab.history,
        tab.historyCursor,
        ev.key === 'ArrowUp' ? 'up' : 'down',
        this.inputEl.value,
        tab.historyDraft,
      );
      tab.historyCursor = nav.cursor;
      tab.historyDraft = nav.draft;
      this.inputEl.value = nav.value;
      const len = nav.value.length;
      this.inputEl.setSelectionRange(len, len);
    }
  }

  private isAttachedContextActive(): boolean {
    if (!this.attachedContext) return false;
    if (this.attachedSessionId && this.activeTabId === this.attachedSessionId) {
      return true;
    }
    const activeTab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (!activeTab) return !this.enabled;
    const targetCwd = normalizeWorkbenchPath(this.attachedContext.cwd);
    return Boolean(targetCwd && normalizeWorkbenchPath(activeTab.session.cwd) === targetCwd);
  }

  private renderSnippets(): void {
    this.snippetsEl.innerHTML = '';
    const combined: Array<{ snip: TerminalQuickSnippet; isWorker: boolean }> = [];
    const seenCmds = new Set<string>();
    if (this.attachedContext && this.isAttachedContextActive()) {
      for (const snip of buildWorkerInspectionSnippets(this.attachedContext)) {
        seenCmds.add(snip.command);
        combined.push({ snip, isWorker: true });
      }
    }
    for (const snip of this.snippets) {
      if (seenCmds.has(snip.command)) continue;
      seenCmds.add(snip.command);
      combined.push({ snip, isWorker: false });
    }
    for (const { snip, isWorker } of combined) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isWorker ? 'tw-snippet-btn is-worker-snippet' : 'tw-snippet-btn';
      btn.disabled = !this.enabled;
      btn.setAttribute('data-snippet-id', snip.id);
      if (isWorker) {
        btn.setAttribute('data-worker-snippet', 'true');
      }
      btn.setAttribute('data-tooltip', `${snip.description} (${snip.command})`);

      const cat = document.createElement('span');
      cat.className = 'tw-snippet-cat';
      cat.textContent = snip.category;

      const label = document.createElement('span');
      label.className = 'tw-snippet-label';
      label.textContent = snip.label;

      btn.append(cat, label);
      btn.addEventListener('click', (ev) => {
        uisfx.play('click');
        if (ev.shiftKey) {
          this.inputEl.value = snip.command;
          this.focusInput();
        } else {
          void this.runCommand(snip.command);
        }
      });
      this.snippetsEl.append(btn);
    }
  }

  private renderTabs(): void {
    this.tabListEl.innerHTML = '';
    const tabButtons: HTMLButtonElement[] = [];
    for (const id of this.tabOrder) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      const active = id === this.activeTabId;

      const wrap = document.createElement('div');
      wrap.className = active ? 'tw-tab is-active' : 'tw-tab';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tw-tab-btn';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
      btn.setAttribute('tabindex', active ? '0' : '-1');
      btn.setAttribute('data-session-id', id);
      btn.textContent = tab.running ? `${tab.session.label} [running]` : tab.session.label;
      btn.addEventListener('click', () => {
        uisfx.play('click');
        void this.selectTab(id);
      });
      tabButtons.push(btn);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'tw-tab-close';
      closeBtn.textContent = 'x';
      closeBtn.setAttribute('aria-label', `Close ${tab.session.label}`);
      closeBtn.setAttribute('data-tooltip', `Close ${tab.session.label} and terminate processes`);
      closeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        uisfx.play('click');
        void this.closeSession(id);
      });

      wrap.append(btn, closeBtn);
      this.tabListEl.append(wrap);
    }
    syncRovingTablistState(tabButtons, (btn) => btn.getAttribute('data-session-id') === this.activeTabId);
  }

  private renderBreadcrumb(): void {
    this.breadcrumbEl.innerHTML = '';
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (!this.enabled || !tab) {
      const muted = document.createElement('span');
      muted.className = 'tw-crumb-empty';
      muted.textContent = this.enabled ? 'No active session' : 'Workspace path unavailable while disabled';
      this.breadcrumbEl.append(muted);
      return;
    }

    const prefix = document.createElement('span');
    prefix.className = 'tw-crumb-prefix';
    prefix.textContent = 'CWD';
    this.breadcrumbEl.append(prefix);

    if (this.attachedContext && this.isAttachedContextActive()) {
      const badge = document.createElement('span');
      badge.className = 'tw-attached-worker-badge';
      badge.setAttribute(
        'data-tw-attached-worker',
        this.attachedContext.workerId || this.attachedContext.workerName || 'worker',
      );
      badge.setAttribute(
        'data-tooltip',
        `Attached to worker workdir: ${this.attachedContext.cwd}`,
      );
      badge.textContent = `Worker: ${this.attachedContext.workerName || this.attachedContext.workerId || 'attached'}`;
      this.breadcrumbEl.append(badge);
    }

    const crumbs = buildCwdBreadcrumbs(tab.session.cwd);
    crumbs.forEach((crumb, idx) => {
      if (idx > 0 && crumb.label !== '/') {
        const sep = document.createElement('span');
        sep.className = 'tw-crumb-sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '/';
        this.breadcrumbEl.append(sep);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = idx === crumbs.length - 1 ? 'tw-crumb is-current' : 'tw-crumb';
      btn.textContent = crumb.label;
      btn.setAttribute('data-tooltip', `cd ${crumb.fullPath}`);
      btn.disabled = tab.running;
      btn.addEventListener('click', () => {
        uisfx.play('click');
        void this.runCommand(`cd ${shellQuotePosixPath(crumb.fullPath)}`);
      });
      this.breadcrumbEl.append(btn);
    });
  }

  private resetRenderedOutput(): void {
    this.outputEl.innerHTML = '';
    for (const meta of this.renderedChunkMeta) {
      meta.el.remove();
    }
    this.renderedChunkMeta = [];
    this.outputEmptyEl?.remove();
    this.outputEmptyEl = null;
  }

  private renderOutput(): void {
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;

    if (!this.enabled) {
      this.resetRenderedOutput();
      this.renderedSessionId = null;
      const empty = document.createElement('div');
      empty.className = 'tw-empty';
      empty.textContent = `Enable loopback terminal with ${WORKBENCH_OPT_IN_SNIPPET} to launch interactive sessions.`;
      this.outputEmptyEl = empty;
      this.outputEl.append(empty);
      return;
    }

    if (!tab || tab.chunks.length === 0) {
      this.resetRenderedOutput();
      this.renderedSessionId = this.activeTabId;
      const empty = document.createElement('div');
      empty.className = 'tw-empty';
      empty.textContent =
        'Ready. Select an astrophysics or Slurm snippet above or type a shell command below.';
      this.outputEmptyEl = empty;
      this.outputEl.append(empty);
      return;
    }

    if (this.renderedSessionId !== this.activeTabId) {
      this.resetRenderedOutput();
      this.renderedSessionId = this.activeTabId;
    } else if (this.outputEmptyEl) {
      this.outputEmptyEl.remove();
      this.outputEmptyEl = null;
    }

    const chunks = tab.chunks;
    const isSameChunk = (m: RenderedChunkMeta, c: TerminalOutputChunk): boolean =>
      m.seq === c.seq && m.stream === c.stream && m.text === c.text;

    // Handle ring-buffer front eviction without re-rendering surviving chunks.
    if (
      this.renderedChunkMeta.length > 0 &&
      !isSameChunk(this.renderedChunkMeta[0], chunks[0])
    ) {
      const firstMatch = this.renderedChunkMeta.findIndex((m) => isSameChunk(m, chunks[0]));
      if (firstMatch > 0) {
        for (let i = 0; i < firstMatch; i += 1) {
          this.renderedChunkMeta[i].el.remove();
        }
        this.renderedChunkMeta.splice(0, firstMatch);
      } else {
        this.resetRenderedOutput();
      }
    }

    let prefix = 0;
    while (
      prefix < this.renderedChunkMeta.length &&
      prefix < chunks.length &&
      isSameChunk(this.renderedChunkMeta[prefix], chunks[prefix])
    ) {
      prefix += 1;
    }

    // If the previously last chunk held an incomplete escape while running and execution finished, re-render it with flush.
    if (
      prefix > 0 &&
      prefix === this.renderedChunkMeta.length &&
      prefix === chunks.length &&
      !tab.running &&
      this.renderedChunkMeta[prefix - 1].hadPendingAtEnd
    ) {
      prefix -= 1;
    }

    if (prefix < this.renderedChunkMeta.length) {
      for (let i = prefix; i < this.renderedChunkMeta.length; i += 1) {
        this.renderedChunkMeta[i].el.remove();
      }
      this.renderedChunkMeta.length = prefix;
    }

    if (prefix === chunks.length) {
      return;
    }

    const stdoutState =
      prefix > 0
        ? cloneAnsiParserState(this.renderedChunkMeta[prefix - 1].endStdoutState)
        : createAnsiParserState();
    const stderrState =
      prefix > 0
        ? cloneAnsiParserState(this.renderedChunkMeta[prefix - 1].endStderrState)
        : createAnsiParserState();

    for (let i = prefix; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const stream = sanitizeChunkStream(chunk.stream);
      const line = document.createElement('pre');
      line.className = `tw-chunk tw-stream-${stream}`;
      const flush = !tab.running && i === chunks.length - 1;
      if (stream === 'command') {
        resetAnsiStyleState(stdoutState);
        stdoutState.pendingEscape = '';
        resetAnsiStyleState(stderrState);
        stderrState.pendingEscape = '';
        const prompt = document.createElement('span');
        prompt.className = 'tw-chunk-prompt';
        prompt.textContent = '$ ';
        line.append(
          prompt,
          typeof document.createTextNode === 'function'
            ? document.createTextNode(chunk.text)
            : chunk.text,
        );
      } else if (stream === 'stdout') {
        appendAnsiSegments(line, parseAnsiSegmentsWithState(chunk.text, stdoutState, { flush }));
      } else if (stream === 'stderr') {
        appendAnsiSegments(line, parseAnsiSegmentsWithState(chunk.text, stderrState, { flush }));
      } else {
        appendAnsiSegments(line, parseAnsiSegments(chunk.text));
      }
      this.outputEl.append(line);
      this.renderedChunkMeta.push({
        seq: chunk.seq,
        stream: chunk.stream,
        text: chunk.text,
        el: line,
        endStdoutState: cloneAnsiParserState(stdoutState),
        endStderrState: cloneAnsiParserState(stderrState),
        hadPendingAtEnd: Boolean(stdoutState.pendingEscape || stderrState.pendingEscape),
      });
    }

    this.outputEl.scrollTop = this.outputEl.scrollHeight;
  }

  private renderStatusPill(): void {
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    this.statusPillEl.className = this.enabled
      ? 'tw-status-pill is-enabled'
      : 'tw-status-pill is-disabled';
    const isLiveSse = this.activeTabId !== null && this.streamConnected.has(this.activeTabId);
    const isReconnecting =
      this.enabled &&
      this.activeTabId !== null &&
      !isLiveSse &&
      this.streamFailed.has(this.activeTabId) &&
      this.reconnectEligible.has(this.activeTabId);
    this.statusPillEl.textContent = this.enabled
      ? tab?.running
        ? 'Running'
        : isLiveSse
          ? 'Live SSE'
          : isReconnecting
            ? 'Reconnecting'
            : 'Ready'
      : 'Disabled';
    this.statusPillEl.setAttribute(
      'data-tooltip',
      isLiveSse
        ? 'Real-time Server-Sent Events (SSE) output stream connected'
        : isReconnecting
          ? 'SSE stream disconnected; retrying connection'
          : this.enabled
            ? 'Local terminal workbench ready'
            : 'Local terminal workbench disabled',
    );
  }

  private renderAll(): void {
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;

    this.renderStatusPill();

    const envName = tab?.session.active_env;
    if (this.enabled && envName) {
      this.envBadgeEl.hidden = false;
      this.envBadgeEl.textContent = `env: ${envName}`;
      this.envBadgeEl.setAttribute('data-tooltip', `Auto-activated Python/Mamba environment: ${envName}`);
    } else {
      this.envBadgeEl.hidden = true;
      this.envBadgeEl.textContent = '';
    }

    if (!this.enabled && this.disabledReason) {
      this.bannerEl.hidden = false;
      this.bannerEl.innerHTML = '';
      const msg = document.createElement('span');
      msg.textContent = `${this.disabledReason} `;
      const code = document.createElement('code');
      code.textContent = WORKBENCH_OPT_IN_SNIPPET;
      this.bannerEl.append(msg, code);
    } else {
      this.bannerEl.hidden = true;
      this.bannerEl.innerHTML = '';
    }

    const shellOpen = this.isShellOpen();
    this.newTabBtn.disabled = !this.enabled || shellOpen || this.createAbortCtrls.size > 0;
    // The command tabs are hidden behind the shell, so their strip is greyed out and inert.
    this.tabListEl.inert = shellOpen;
    this.shellBtn.disabled = !this.enabled && !shellOpen;
    this.interruptBtn.disabled = !this.enabled || !this.interruptSupported || !tab?.running;
    this.interruptBtn.setAttribute(
      'data-tooltip',
      this.interruptSupported
        ? 'Send SIGINT (Ctrl+C) to interrupt running command'
        : 'SIGINT interrupt is not supported on this platform; use Kill instead',
    );
    // Shell mode: these act on the hidden command tab, so they are greyed out.
    if (shellOpen) this.interruptBtn.disabled = true;
    this.killBtn.disabled = !this.enabled || !tab?.running || shellOpen;
    this.clearBtn.disabled = !this.enabled || !tab || shellOpen;
    this.copyBtn.disabled = !this.enabled || !tab || tab.chunks.length === 0 || shellOpen;
    this.inputEl.disabled = !this.enabled || Boolean(tab?.running);
    this.runBtn.disabled = !this.enabled || Boolean(tab?.running);

    this.snippetsEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      b.disabled = !this.enabled || Boolean(tab?.running);
    });

    this.renderTabs();
    this.renderBreadcrumb();
    this.renderOutput();
  }

  private unbindTablist: (() => void) | null = null;

  destroy(): void {
    this.destroyed = true;
    this.closeShell();
    this.unbindTablist?.();
    this.unbindTablist = null;
    this.pausePolling();
    if (this.floatingHandle) {
      const id = this.floatingHandle.id;
      this.floatingHandle = null;
      this.windowManager.closeWindow(id);
    }
    for (const ctrl of this.activeAbortCtrls.values()) {
      ctrl.abort();
    }
    this.activeAbortCtrls.clear();
    this.tabs.clear();
    this.tabOrder = [];
    this.activeTabId = null;
    this.attachedContext = null;
    this.attachedSessionId = null;
    this.reconnectAttempts.clear();
    this.streamFailed.clear();
    this.renderedChunkMeta = [];
    this.outputEmptyEl = null;
    this.el.remove();
  }
}

export interface TerminalWorkbenchDrawerOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  onNotify?: (title: string, subtitle?: string) => void;
  onClose?: () => void;
}

/**
 * Toggleable bottom/floating drawer wrapper for `TerminalWorkbenchPanel`.
 */
export class TerminalWorkbenchDrawer {
  readonly el: HTMLElement;
  readonly panel: TerminalWorkbenchPanel;
  private openState = false;
  private returnFocusEl: HTMLElement | null = null;
  private readonly onClose?: () => void;
  private readonly onKeydown: (ev: KeyboardEvent) => void;

  constructor(opts: TerminalWorkbenchDrawerOptions = {}) {
    this.onClose = opts.onClose;
    this.el = document.createElement('aside');
    this.el.className = 'tw-floating-drawer';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'false');
    this.el.setAttribute('aria-label', 'Floating Science Terminal Workbench');
    this.el.hidden = true;

    this.panel = new TerminalWorkbenchPanel({
      apiBase: opts.apiBase,
      fetchImpl: opts.fetchImpl,
      mode: 'drawer',
      onNotify: opts.onNotify,
      onCloseDrawer: () => this.close(),
    });
    this.el.append(this.panel.el);

    this.onKeydown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.openState) {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (isPtyShellTarget(ev.target)) return;
        if (typeof document !== 'undefined' && isPtyShellTarget(document.activeElement)) return;
        consumeEscapeEvent(ev);
        this.close();
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', this.onKeydown);
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.openState) return;
    if (typeof document !== 'undefined') {
      const active = document.activeElement;
      this.returnFocusEl =
        typeof HTMLElement !== 'undefined' && active instanceof HTMLElement ? active : null;
    }
    this.openState = true;
    this.el.hidden = false;
    this.el.classList.add('is-open');
    void this.panel.refresh();
    this.panel.focusInput();
  }

  close(opts?: { silent?: boolean; restoreFocus?: boolean }): void {
    if (!this.openState) return;
    this.openState = false;
    this.panel.pausePolling();
    this.panel.closeShell();
    this.el.classList.remove('is-open');
    this.el.hidden = true;
    const focusTarget = this.returnFocusEl;
    this.returnFocusEl = null;
    if (!opts?.silent) {
      this.onClose?.();
    }
    if (
      !opts?.silent &&
      opts?.restoreFocus !== false &&
      focusTarget &&
      typeof document !== 'undefined' &&
      document.contains(focusTarget)
    ) {
      focusTarget.focus();
    }
  }

  toggle(): void {
    if (this.openState) {
      this.close();
    } else {
      this.open();
    }
  }

  destroy(): void {
    this.openState = false;
    this.returnFocusEl = null;
    this.el.classList.remove('is-open');
    this.el.hidden = true;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', this.onKeydown);
    }
    this.panel.destroy();
    this.el.remove();
  }
}
