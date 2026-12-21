import { API_BASE, getDesktopAuthToken, sanitizeApiErrorText } from '../api/client';

const MIN_PTY_COLS = 10;
const MAX_PTY_COLS = 1000;
const DEFAULT_PTY_COLS = 80;
const MIN_PTY_ROWS = 2;
const MAX_PTY_ROWS = 500;
const DEFAULT_PTY_ROWS = 24;

/** Maximum output bytes/chars accepted per WebSocket message. */
const MAX_PTY_OUTPUT_CHUNK_BYTES = 256 * 1024;
/** Maximum in-flight queued bytes passed to `term.write` before dropping burst frames. */
const MAX_PTY_PENDING_BYTES = 1024 * 1024;
/** Maximum input characters forwarded from a single xterm `onData` event. */
const MAX_PTY_INPUT_CHARS = 1024 * 1024;

const UNSAFE_OSC_RE = /\x1b\](52|8);([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

const activeHostDisposers = new WeakMap<HTMLElement, () => void>();
const hostOpenSeq = new WeakMap<HTMLElement, number>();

/** Clamp terminal dimensions to match server PTY bounds (`pty_api.rs`). */
export function clampPtyDimensions(cols: number, rows: number): { cols: number; rows: number } {
  const safeCols =
    typeof cols === 'number' && Number.isFinite(cols) && cols > 0
      ? Math.min(MAX_PTY_COLS, Math.max(MIN_PTY_COLS, Math.floor(cols)))
      : DEFAULT_PTY_COLS;
  const safeRows =
    typeof rows === 'number' && Number.isFinite(rows) && rows > 0
      ? Math.min(MAX_PTY_ROWS, Math.max(MIN_PTY_ROWS, Math.floor(rows)))
      : DEFAULT_PTY_ROWS;
  return { cols: safeCols, rows: safeRows };
}

/** Validate an OSC 8 or terminal link URL, allowing only http(s) links without control chars. */
export function safePtyLinkUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function isSafeOsc8Payload(payload: string): boolean {
  const sep = payload.indexOf(';');
  if (sep < 0) return false;
  const uri = payload.slice(sep + 1);
  return uri === '' || safePtyLinkUrl(uri) !== null;
}

function sanitizePtyOutputString(data: string): string {
  if (!data.includes('\x1b]')) return data;
  return data.replace(UNSAFE_OSC_RE, (full, code: string, payload: string) => {
    if (code === '52') return '';
    return isSafeOsc8Payload(payload) ? full : '';
  });
}

function sanitizePtyOutputBytes(data: Uint8Array): Uint8Array {
  let hasOsc = false;
  for (let i = 0; i + 1 < data.length; i++) {
    if (data[i] === 0x1b && data[i + 1] === 0x5d) {
      hasOsc = true;
      break;
    }
  }
  if (!hasOsc) return data;
  const spans: Array<[number, number]> = [];
  let i = 0;
  while (i + 3 < data.length) {
    if (data[i] !== 0x1b || data[i + 1] !== 0x5d) {
      i += 1;
      continue;
    }
    const isOsc52 = data[i + 2] === 0x35 && data[i + 3] === 0x32 && data[i + 4] === 0x3b;
    const isOsc8 = data[i + 2] === 0x38 && data[i + 3] === 0x3b;
    if (!isOsc52 && !isOsc8) {
      i += 2;
      continue;
    }
    const payloadStart = isOsc52 ? i + 5 : i + 4;
    let end = -1;
    let payloadEnd = -1;
    for (let j = payloadStart; j < data.length; j++) {
      if (data[j] === 0x07) {
        payloadEnd = j;
        end = j + 1;
        break;
      }
      if (data[j] === 0x1b && j + 1 < data.length && data[j + 1] === 0x5c) {
        payloadEnd = j;
        end = j + 2;
        break;
      }
    }
    if (end < 0) {
      i += 2;
      continue;
    }
    if (isOsc52) {
      spans.push([i, end]);
    } else {
      const payload = new TextDecoder().decode(data.subarray(payloadStart, payloadEnd));
      if (!isSafeOsc8Payload(payload)) spans.push([i, end]);
    }
    i = end;
  }
  if (spans.length === 0) return data;
  let removeBytes = 0;
  for (const [start, end] of spans) removeBytes += end - start;
  const out = new Uint8Array(data.length - removeBytes);
  let src = 0;
  let dst = 0;
  for (const [start, end] of spans) {
    if (start > src) {
      out.set(data.subarray(src, start), dst);
      dst += start - src;
    }
    src = end;
  }
  if (src < data.length) out.set(data.subarray(src), dst);
  return out;
}

/**
 * Strip unsafe terminal OSC sequences (OSC 52 clipboard access and non-http(s) OSC 8 hyperlinks)
 * while preserving normal ANSI formatting and UTF-8 byte streams.
 */
export function sanitizePtyOutput(data: string | Uint8Array): string | Uint8Array {
  return typeof data === 'string' ? sanitizePtyOutputString(data) : sanitizePtyOutputBytes(data);
}

function boundPtyChunk(chunk: string | Uint8Array, maxBytes = MAX_PTY_OUTPUT_CHUNK_BYTES): string | Uint8Array {
  if (typeof chunk === 'string') {
    if (chunk.length <= maxBytes) return chunk;
    let start = chunk.length - maxBytes;
    const code = chunk.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff && start + 1 < chunk.length) start += 1;
    return chunk.slice(start);
  }
  if (chunk.byteLength <= maxBytes) return chunk;
  return chunk.subarray(chunk.byteLength - maxBytes);
}

function toPtyChunk(data: unknown): string | Uint8Array | null {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function chunkSize(chunk: string | Uint8Array): number {
  return typeof chunk === 'string' ? chunk.length : chunk.byteLength;
}

/** WebSocket URL for the server PTY shell (`GET /api/terminal/pty`). */
export function buildPtySocketUrl(
  apiBase: string,
  cols: number,
  rows: number,
  token: string,
  loc: { protocol: string; host: string } = typeof window !== 'undefined'
    ? window.location
    : { protocol: 'http:', host: '' },
): string {
  const safeBase = typeof apiBase === 'string' ? apiBase.trim() : '';
  const safeProtocol = loc?.protocol === 'https:' || loc?.protocol === 'wss:' ? 'wss:' : 'ws:';
  const safeHost = typeof loc?.host === 'string' ? loc.host : '';
  const origin = safeBase
    ? safeBase.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:').replace(/\/+$/, '')
    : `${safeProtocol}//${safeHost}`;
  const dims = clampPtyDimensions(cols, rows);
  const q = new URLSearchParams({ cols: String(dims.cols), rows: String(dims.rows) });
  // A browser cannot set Authorization on a WebSocket; same-origin pages send the cookie instead.
  if (typeof token === 'string' && token.length > 0) q.set('token', token);
  return `${origin}/api/terminal/pty?${q.toString()}`;
}

const DARK_THEME = {
  background: '#171717',
  foreground: '#e5e5e5',
  cursor: '#e5e5e5',
  selectionBackground: '#3a3a3a',
};
// Darker ANSI colours so prompts and `ls --color` stay readable on the light background.
const LIGHT_THEME = {
  background: '#fbfaf8',
  foreground: '#1f1d1a',
  cursor: '#1f1d1a',
  selectionBackground: '#ddd8cf',
  black: '#1f1d1a',
  red: '#b42318',
  green: '#1a7f37',
  yellow: '#8a5a00',
  blue: '#0550ae',
  magenta: '#8250df',
  cyan: '#0e6f78',
  white: '#6e6a63',
  brightBlack: '#57534e',
  brightRed: '#a01c12',
  brightGreen: '#116329',
  brightYellow: '#7a4d00',
  brightBlue: '#0a3f8f',
  brightMagenta: '#6639ba',
  brightCyan: '#0b5960',
  brightWhite: '#44403c',
};

function currentTheme(): typeof DARK_THEME | typeof LIGHT_THEME {
  return typeof document !== 'undefined' &&
    document.documentElement?.getAttribute?.('data-theme') === 'light'
    ? LIGHT_THEME
    : DARK_THEME;
}

/**
 * Modal focus traps listen for Tab in the capture phase and would move focus out of the shell.
 * Plain Tab inside `host` goes to the shell instead (completion); Shift+Tab still leaves it, so the
 * keyboard is never trapped. Returns true when the key was sent to the shell.
 */
export function routeShellTab(ev: KeyboardEvent, host: HTMLElement, send: (data: string) => void): boolean {
  if (!ev || !host || typeof host.contains !== 'function' || typeof send !== 'function') return false;
  if (ev.key !== 'Tab' || ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey) return false;
  if (!ev.target || !host.contains(ev.target as Node)) return false;
  ev.preventDefault();
  ev.stopImmediatePropagation();
  send('\t');
  return true;
}

export interface PtyTerminalHandle {
  focus(): void;
  dispose(): void;
}

/**
 * Open an xterm.js view on `host` attached to a new server shell. xterm is loaded on first use so
 * the main bundle does not grow. `onExit` runs once when the socket closes for any reason.
 */
export async function openPtyTerminal(
  host: HTMLElement,
  opts: { apiBase?: string; onExit?: (message: string) => void } = {},
): Promise<PtyTerminalHandle> {
  if (!host) {
    throw new Error('PTY terminal host element is required');
  }
  const openSeq = (hostOpenSeq.get(host) ?? 0) + 1;
  hostOpenSeq.set(host, openSeq);
  activeHostDisposers.get(host)?.();

  const [{ Terminal }, { FitAddon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/xterm/css/xterm.css'),
  ]);
  if (hostOpenSeq.get(host) !== openSeq) {
    return { focus() {}, dispose() {} };
  }

  const safeOpts = opts ?? {};
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: 13,
    scrollback: 5000,
    theme: currentTheme(),
    linkHandler: {
      activate: (_event, text) => {
        const safeUrl = safePtyLinkUrl(text);
        if (safeUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(safeUrl, '_blank', 'noopener,noreferrer');
        }
      },
    },
  });
  const fit = new FitAddon();
  let exited = false;
  let disposed = false;
  let pendingBytes = 0;
  let socket: WebSocket | null = null;
  let ro: ResizeObserver | null = null;
  let themeObs: MutationObserver | null = null;
  let inputSub: { dispose(): void } | null = null;
  let resizeSub: { dispose(): void } | null = null;
  let onTabCapture: ((ev: KeyboardEvent) => void) | null = null;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    exited = true;
    pendingBytes = 0;
    if (activeHostDisposers.get(host) === dispose) {
      activeHostDisposers.delete(host);
    }
    if (onTabCapture && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      try {
        window.removeEventListener('keydown', onTabCapture, true);
      } catch {
        // ignore listener cleanup errors
      }
    }
    onTabCapture = null;
    try {
      ro?.disconnect();
    } catch {
      // ignore observer cleanup errors
    }
    ro = null;
    try {
      themeObs?.disconnect();
    } catch {
      // ignore observer cleanup errors
    }
    themeObs = null;
    try {
      inputSub?.dispose();
    } catch {
      // ignore subscription cleanup errors
    }
    inputSub = null;
    try {
      resizeSub?.dispose();
    } catch {
      // ignore subscription cleanup errors
    }
    resizeSub = null;
    if (socket) {
      const ws = socket;
      socket = null;
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
      } catch {
        // ignore handler cleanup errors
      }
      try {
        const closingState = typeof WebSocket !== 'undefined' ? WebSocket.CLOSING : 2;
        const closedState = typeof WebSocket !== 'undefined' ? WebSocket.CLOSED : 3;
        if (ws.readyState !== closingState && ws.readyState !== closedState) {
          ws.close();
        }
      } catch {
        // already closed
      }
    }
    try {
      term.dispose();
    } catch {
      // ignore terminal cleanup errors
    }
  };

  try {
    term.loadAddon(fit);
    term.open(host);
  } catch (err) {
    dispose();
    throw err;
  }

  const safeFit = () => {
    if (disposed) return;
    // Fitting a hidden (zero-size) host would shrink the PTY to the 2x10 minimum.
    if (
      Number.isFinite(host.clientWidth) &&
      Number.isFinite(host.clientHeight) &&
      host.clientWidth > 0 &&
      host.clientHeight > 0
    ) {
      try {
        fit.fit();
      } catch {
        // ignore transient layout errors when container is detached or hidden
      }
    }
  };
  safeFit();

  const initialDims = clampPtyDimensions(term.cols, term.rows);
  let lastCols = initialDims.cols;
  let lastRows = initialDims.rows;
  const rawToken = getDesktopAuthToken();
  const token = typeof rawToken === 'string' ? rawToken : '';
  const wsUrl = buildPtySocketUrl(safeOpts.apiBase ?? API_BASE, initialDims.cols, initialDims.rows, token);
  try {
    socket = new WebSocket(wsUrl);
  } catch (err) {
    dispose();
    const rawMsg = err instanceof Error ? err.message : String(err);
    const cleanMsg = sanitizeApiErrorText(rawMsg, token ? [token] : []);
    throw new Error(cleanMsg || 'Failed to open PTY WebSocket');
  }
  socket.binaryType = 'arraybuffer';

  const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
  const send = (frame: object): boolean => {
    if (disposed || !socket || socket.readyState !== openState) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  };

  socket.onopen = () => {
    if (disposed) return;
    const dims = clampPtyDimensions(term.cols, term.rows);
    if ((dims.cols !== lastCols || dims.rows !== lastRows) && send({ t: 'r', c: dims.cols, r: dims.rows })) {
      lastCols = dims.cols;
      lastRows = dims.rows;
    }
  };
  socket.onmessage = (ev) => {
    if (disposed) return;
    const rawChunk = toPtyChunk(ev?.data);
    if (rawChunk === null) return;
    const sanitized = sanitizePtyOutput(boundPtyChunk(rawChunk));
    const size = chunkSize(sanitized);
    if (size === 0 || pendingBytes + size > MAX_PTY_PENDING_BYTES) return;
    pendingBytes += size;
    try {
      term.write(sanitized, () => {
        pendingBytes = Math.max(0, pendingBytes - size);
      });
    } catch {
      pendingBytes = Math.max(0, pendingBytes - size);
    }
  };
  socket.onerror = () => {
    // WebSocket emits `close` after `error`; do not expose the socket URL or token here.
  };
  socket.onclose = () => {
    if (exited || disposed) return;
    exited = true;
    safeOpts.onExit?.('Shell closed');
  };

  // The server caps one frame at 64 KiB; JSON escaping can grow text up to 6x, so send 8K chars at a time.
  inputSub = term.onData((d) => {
    if (disposed || typeof d !== 'string' || d.length === 0) return;
    const capped = d.length > MAX_PTY_INPUT_CHARS ? d.slice(0, MAX_PTY_INPUT_CHARS) : d;
    for (let i = 0; i < capped.length; i += 8192) {
      if (!send({ t: 'i', d: capped.slice(i, i + 8192) })) break;
    }
  });
  // Window capture runs before the document-level focus traps. Shift+Tab is left to the browser.
  onTabCapture = (ev: KeyboardEvent) => {
    if (!disposed) routeShellTab(ev, host, (d) => void send({ t: 'i', d }));
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', onTabCapture, true);
  }
  term.attachCustomKeyEventHandler((ev) => !(ev.key === 'Tab' && ev.shiftKey));
  resizeSub = term.onResize(({ cols, rows }) => {
    if (disposed) return;
    const dims = clampPtyDimensions(cols, rows);
    if (dims.cols === lastCols && dims.rows === lastRows) return;
    if (send({ t: 'r', c: dims.cols, r: dims.rows })) {
      lastCols = dims.cols;
      lastRows = dims.rows;
    }
  });

  if (typeof ResizeObserver === 'function') {
    try {
      ro = new ResizeObserver(() => safeFit());
      ro.observe(host);
    } catch {
      try {
        ro?.disconnect();
      } catch {
        // ignore observer cleanup errors
      }
      ro = null;
    }
  }
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.documentElement) {
    try {
      themeObs = new MutationObserver(() => {
        if (!disposed) term.options.theme = currentTheme();
      });
      themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch {
      try {
        themeObs?.disconnect();
      } catch {
        // ignore observer cleanup errors
      }
      themeObs = null;
    }
  }

  activeHostDisposers.set(host, dispose);

  return {
    focus: () => {
      if (!disposed) term.focus();
    },
    dispose,
  };
}
