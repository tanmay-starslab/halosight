import { API_BASE, getDesktopAuthToken } from '../api/client';

/** WebSocket URL for the server PTY shell (`GET /api/terminal/pty`). */
export function buildPtySocketUrl(
  apiBase: string,
  cols: number,
  rows: number,
  token: string,
  loc: { protocol: string; host: string } = window.location,
): string {
  const origin = apiBase
    ? apiBase.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:').replace(/\/+$/, '')
    : `${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}`;
  const q = new URLSearchParams({ cols: String(cols), rows: String(rows) });
  // A browser cannot set Authorization on a WebSocket; same-origin pages send the cookie instead.
  if (token) q.set('token', token);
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
  return document.documentElement.getAttribute('data-theme') === 'light' ? LIGHT_THEME : DARK_THEME;
}

/**
 * Modal focus traps listen for Tab in the capture phase and would move focus out of the shell.
 * Plain Tab inside `host` goes to the shell instead (completion); Shift+Tab still leaves it, so the
 * keyboard is never trapped. Returns true when the key was sent to the shell.
 */
export function routeShellTab(ev: KeyboardEvent, host: HTMLElement, send: (data: string) => void): boolean {
  if (ev.key !== 'Tab' || ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey) return false;
  if (!host.contains(ev.target as Node | null)) return false;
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
  const [{ Terminal }, { FitAddon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/xterm/css/xterm.css'),
  ]);
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: 13,
    scrollback: 5000,
    theme: currentTheme(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  let exited = false;
  let disposed = false;
  const safeFit = () => {
    if (disposed) return;
    // Fitting a hidden (zero-size) host would shrink the PTY to the 2x10 minimum.
    if (
      Number.isFinite(host.clientWidth) &&
      Number.isFinite(host.clientHeight) &&
      host.clientWidth > 0 &&
      host.clientHeight > 0
    ) {
      fit.fit();
    }
  };
  safeFit();

  const socket = new WebSocket(
    buildPtySocketUrl(opts.apiBase ?? API_BASE, term.cols, term.rows, getDesktopAuthToken()),
  );
  socket.binaryType = 'arraybuffer';
  const send = (frame: object) => {
    if (!disposed && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  };
  socket.onmessage = (ev) => {
    if (disposed) return;
    term.write(typeof ev.data === 'string' ? ev.data : new Uint8Array(ev.data as ArrayBuffer));
  };
  socket.onclose = () => {
    if (exited || disposed) return;
    exited = true;
    opts.onExit?.('Shell closed');
  };
  // The server caps one frame at 64 KiB; JSON escaping can grow text up to 6x, so send 8K chars at a time.
  const inputSub = term.onData((d) => {
    for (let i = 0; i < d.length; i += 8192) send({ t: 'i', d: d.slice(i, i + 8192) });
  });
  // Window capture runs before the document-level focus traps. Shift+Tab is left to the browser.
  const onTabCapture = (ev: KeyboardEvent) => {
    if (!disposed) routeShellTab(ev, host, (d) => send({ t: 'i', d }));
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', onTabCapture, true);
  }
  term.attachCustomKeyEventHandler((ev) => !(ev.key === 'Tab' && ev.shiftKey));
  const resizeSub = term.onResize(({ cols, rows }) => send({ t: 'r', c: cols, r: rows }));

  let ro: ResizeObserver | null = null;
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
  let themeObs: MutationObserver | null = null;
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

  return {
    focus: () => {
      if (!disposed) term.focus();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      exited = true;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('keydown', onTabCapture, true);
      }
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
      inputSub.dispose();
      resizeSub.dispose();
      try {
        socket.close();
      } catch {
        // already closed
      }
      term.dispose();
    },
  };
}
