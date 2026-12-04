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
const LIGHT_THEME = {
  background: '#fbfaf8',
  foreground: '#1f1d1a',
  cursor: '#1f1d1a',
  selectionBackground: '#ddd8cf',
};

function currentTheme(): typeof DARK_THEME {
  return document.documentElement.getAttribute('data-theme') === 'light' ? LIGHT_THEME : DARK_THEME;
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
  const safeFit = () => {
    // Fitting a hidden (zero-size) host would shrink the PTY to the 2x10 minimum.
    if (host.clientWidth > 0 && host.clientHeight > 0) fit.fit();
  };
  safeFit();

  const socket = new WebSocket(
    buildPtySocketUrl(opts.apiBase ?? API_BASE, term.cols, term.rows, getDesktopAuthToken()),
  );
  socket.binaryType = 'arraybuffer';
  const send = (frame: object) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  };
  socket.onmessage = (ev) => {
    term.write(typeof ev.data === 'string' ? ev.data : new Uint8Array(ev.data as ArrayBuffer));
  };
  let exited = false;
  socket.onclose = () => {
    if (exited) return;
    exited = true;
    opts.onExit?.('Shell closed');
  };
  const inputSub = term.onData((d) => send({ t: 'i', d }));
  const resizeSub = term.onResize(({ cols, rows }) => send({ t: 'r', c: cols, r: rows }));

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => safeFit()) : null;
  ro?.observe(host);
  const themeObs = new MutationObserver(() => {
    term.options.theme = currentTheme();
  });
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  return {
    focus: () => term.focus(),
    dispose: () => {
      exited = true;
      ro?.disconnect();
      themeObs.disconnect();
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
