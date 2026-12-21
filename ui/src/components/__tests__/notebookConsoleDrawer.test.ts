import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { withDom } from '../../test/domHarness';
import { NotebookConsoleDrawer, type NotebookStudioContext } from '../NotebookConsoleDrawer';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeResponse(
  body: string,
  opts: { ok?: boolean; status?: number; statusText?: string } = {},
): Response {
  const ok = opts.ok ?? true;
  const status = opts.status ?? (ok ? 200 : 500);
  const statusText = opts.statusText ?? '';
  return {
    ok,
    status,
    statusText,
    text: async () => body,
    json: async () => JSON.parse(body),
  } as unknown as Response;
}

const DEFAULT_CTX: NotebookStudioContext = {
  object_id: 'native-tng50-472',
  object_name: 'TNG50 Subhalo 472',
  scale: 'CGM',
  suite: 'TNG50-1',
  redshift: 0.2,
  b_kpc: 45,
};

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function createMountedDrawer(
  document: Document,
  opts: {
    onNotify?: (msg: string, sub?: string) => void;
    onClose?: () => void;
    ctx?: NotebookStudioContext;
  } = {},
): NotebookConsoleDrawer {
  const drawer = new NotebookConsoleDrawer({
    apiBase: 'http://127.0.0.1:8790',
    getContext: () => opts.ctx ?? DEFAULT_CTX,
    onNotify: opts.onNotify,
    onClose: opts.onClose,
  });
  document.body.appendChild(drawer.el);
  return drawer;
}

describe('NotebookConsoleDrawer HappyDOM behavioral suite', () => {
  it('handles offline server, stale status reset, and kernel absent / execution disabled states', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let mode: 'online' | 'offline' | 'absent' = 'online';

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.endsWith('/api/notebook/snippets')) {
          return makeResponse(JSON.stringify({ snippets: [] }));
        }
        if (url.endsWith('/api/notebook/status')) {
          if (mode === 'offline') {
            throw new Error('ECONNREFUSED');
          }
          if (mode === 'absent') {
            return makeResponse(
              JSON.stringify({
                execution_enabled: false,
                execution_policy: 'blocked-non-loopback',
                loopback_only: false,
                timeout_secs: 15,
                max_output_bytes: 262144,
                redacted_env_vars: [],
                python_available: false,
                python_binary: '',
                python_version: null,
                jupyter_available: false,
                jupyter_version: null,
                numpy_available: false,
                astropy_available: false,
                matplotlib_available: false,
                sdk_available: false,
                sdk_version: '',
                sdk_path: '',
                server_url: 'http://127.0.0.1:8790',
                connect_snippet: '',
                security_badge: 'Execution Disabled (Non-Loopback)',
              }),
            );
          }
          return makeResponse(
            JSON.stringify({
              execution_enabled: true,
              execution_policy: 'loopback',
              loopback_only: true,
              timeout_secs: 15,
              max_output_bytes: 262144,
              redacted_env_vars: ['CGS_AUTH_TOKEN'],
              python_available: true,
              python_binary: '/opt/venv/bin/python',
              python_version: '3.12.9',
              jupyter_available: true,
              jupyter_version: '7.0',
              numpy_available: true,
              astropy_available: true,
              matplotlib_available: true,
              sdk_available: true,
              sdk_version: '0.8.2',
              sdk_path: 'scripts/cgs_live_client.py',
              server_url: 'http://127.0.0.1:8790',
              connect_snippet: 'cgs = CgsClient("http://127.0.0.1:8790")',
              security_badge: 'Loopback Local Python, Env Secrets Redacted',
            }),
          );
        }
        return makeResponse(JSON.stringify({ error: 'not found' }), { ok: false, status: 404 });
      }) as typeof fetch;

      const drawer = createMountedDrawer(document);
      try {
        const sdkPill = drawer.el.querySelector('[data-slot="sdk-pill"]')!;
        const pillsEl = drawer.el.querySelector('[data-slot="env-pills"]')!;
        const secBadge = drawer.el.querySelector('[data-slot="security-badge"]')!;

        // 1. Online
        drawer.open();
        await tick(20);
        assert.equal(sdkPill.textContent, 'cgs_client v0.8.2');
        assert.match(pillsEl.innerHTML, /Python 3\.12\.9/);
        assert.equal(secBadge.classList.contains('is-blocked'), false);

        // 2. Kernel absent + execution disabled
        mode = 'absent';
        drawer.open();
        await tick(20);
        assert.match(pillsEl.innerHTML, /Execution Disabled/);
        assert.match(pillsEl.innerHTML, /Python Unavailable/);
        assert.equal(secBadge.classList.contains('is-blocked'), true);

        // 3. Server goes offline: must clear stale sdk pill & mark security badge blocked
        mode = 'offline';
        drawer.open();
        await tick(20);
        assert.equal(sdkPill.textContent, 'cgs_client');
        assert.match(pillsEl.innerHTML, /Local Server Offline/);
        assert.equal(secBadge.classList.contains('is-blocked'), true);
      } finally {
        drawer.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('surfaces kernel-dead 200 error payloads, HTTP 502 HTML errors, timeouts, and NetworkError cleanly', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let nextResponse: () => Promise<Response> = async () => makeResponse('{}');

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.endsWith('/api/notebook/execute')) {
          return nextResponse();
        }
        return makeResponse(JSON.stringify({}), { ok: false, status: 503 });
      }) as typeof fetch;

      const drawer = createMountedDrawer(document);
      try {
        const editor = drawer.el.querySelector<HTMLTextAreaElement>('[data-slot="editor"]')!;
        const outputBody = drawer.el.querySelector('[data-slot="output-body"]')!;
        const outputStatus = drawer.el.querySelector('[data-slot="output-status"]')!;
        const promptLabel = drawer.el.querySelector('[data-slot="prompt-label"]')!;

        // Case 1: HTTP 200 with ok:false and error field only (kernel dead/absent)
        editor.value = 'print(1)';
        nextResponse = async () =>
          makeResponse(
            JSON.stringify({
              ok: false,
              exit_code: null,
              timed_out: false,
              stdout: '',
              stderr: '',
              truncated: false,
              images: [],
              elapsed_ms: 2.1,
              python_version: null,
              security_mode: 'kernel-absent',
              error: 'Python interpreter not found on PATH',
            }),
          );
        await drawer.executeCurrentCell();
        assert.match(outputBody.textContent ?? '', /Python interpreter not found on PATH/);
        assert.doesNotMatch(outputBody.textContent ?? '', /Cell completed cleanly/);
        assert.equal(outputStatus.classList.contains('is-err'), true);
        assert.equal(promptLabel.textContent, 'In [2]:');

        // Case 2: Non-JSON HTTP 502 Bad Gateway
        nextResponse = async () =>
          makeResponse('<html><body>502 Bad Gateway</body></html>', {
            ok: false,
            status: 502,
            statusText: 'Bad Gateway',
          });
        await drawer.executeCurrentCell();
        assert.match(outputBody.textContent ?? '', /HTTP 502 Bad Gateway/);
        assert.ok(
          !(outputBody.textContent ?? '').includes('NetworkError: Unable to reach local CGS Python bridge'),
        );

        // Case 3: Timed out with empty stdout/stderr
        nextResponse = async () =>
          makeResponse(
            JSON.stringify({
              ok: false,
              exit_code: null,
              timed_out: true,
              stdout: '',
              stderr: '',
              truncated: false,
              images: [],
              elapsed_ms: 15000,
              python_version: '3.12.9',
              security_mode: 'loopback-local-redacted',
            }),
          );
        await drawer.executeCurrentCell();
        assert.match(outputStatus.textContent ?? '', /Timed Out/);
        assert.match(outputBody.textContent ?? '', /Cell timed out after 15000 ms/);

        // Case 4: NetworkError still increments cellCounter so history indices stay unique
        nextResponse = async () => {
          throw new Error('Failed to fetch');
        };
        await drawer.executeCurrentCell();
        assert.match(outputBody.textContent ?? '', /NetworkError: Unable to reach local CGS Python bridge/);
        assert.equal(promptLabel.textContent, 'In [5]:');
        const historyItems = drawer.el.querySelectorAll('.nb-history-item');
        assert.equal(historyItems.length, 4);
      } finally {
        drawer.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('cancels long-running cells cleanly, resets on close mid-run, and isolates stale responses from new runs', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const pendingReqs: Array<{ d: Deferred<Response>; signal?: AbortSignal | null }> = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/notebook/execute')) {
          const d = deferred<Response>();
          pendingReqs.push({ d, signal: init?.signal });
          return d.promise;
        }
        return makeResponse(JSON.stringify({}), { ok: false, status: 503 });
      }) as typeof fetch;

      const drawer = createMountedDrawer(document);
      try {
        const editor = drawer.el.querySelector<HTMLTextAreaElement>('[data-slot="editor"]')!;
        const runBtn = drawer.el.querySelector<HTMLButtonElement>('[data-action="run-cell"]')!;
        const cancelBtn = drawer.el.querySelector<HTMLButtonElement>('[data-action="cancel-cell"]')!;
        const statusEl = drawer.el.querySelector('[data-slot="output-status"]')!;
        const outputBody = drawer.el.querySelector('[data-slot="output-body"]')!;

        // 1. Click Cancel while executing, then start a second cell before first promise settles
        editor.value = 'import time; time.sleep(10)';
        assert.equal(cancelBtn.hidden, true);
        const run1 = drawer.executeCurrentCell();
        assert.equal(runBtn.disabled, true);
        assert.equal(cancelBtn.hidden, false);
        assert.equal(pendingReqs[0].signal?.aborted, false);

        cancelBtn.click();
        assert.equal(pendingReqs[0].signal?.aborted, true);
        assert.equal(runBtn.disabled, false);
        assert.equal(cancelBtn.hidden, true);
        assert.match(statusEl.textContent ?? '', /Cancelled/);

        // Start run 2 before run 1 settles
        editor.value = 'print("second")';
        const run2 = drawer.executeCurrentCell();
        assert.equal(runBtn.disabled, true);
        assert.equal(cancelBtn.hidden, false);

        // Stale run 1 rejects with AbortError -> must NOT clear run 2's running state
        pendingReqs[0].d.reject(new DOMException('Aborted', 'AbortError'));
        await run1;
        assert.equal(runBtn.disabled, true, 'stale abort must not re-enable Run button during cell 2');
        assert.equal(cancelBtn.hidden, false);

        // Complete run 2
        pendingReqs[1].d.resolve(
          makeResponse(
            JSON.stringify({
              ok: true,
              exit_code: 0,
              timed_out: false,
              stdout: 'second\n',
              stderr: '',
              truncated: false,
              images: [],
              elapsed_ms: 5,
              python_version: '3.12.9',
              security_mode: 'loopback-local-redacted',
            }),
          ),
        );
        await run2;
        assert.equal(runBtn.disabled, false);
        assert.equal(cancelBtn.hidden, true);
        assert.match(outputBody.textContent ?? '', /second/);

        // 2. Closing drawer mid-run aborts in-flight cell and resets Cancelled status
        drawer.open();
        editor.value = 'time.sleep(20)';
        const run3 = drawer.executeCurrentCell();
        assert.equal(pendingReqs[2].signal?.aborted, false);
        drawer.close({ silent: true });
        assert.equal(pendingReqs[2].signal?.aborted, true);
        assert.match(statusEl.textContent ?? '', /Cancelled/);
        pendingReqs[2].d.reject(new DOMException('Aborted', 'AbortError'));
        await run3;
      } finally {
        drawer.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('caps oversized stdout/stderr at 256 KB and escapes HTML / rejects unsafe image URIs', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let payload: Record<string, unknown> = {};

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.endsWith('/api/notebook/execute')) {
          return makeResponse(JSON.stringify(payload));
        }
        return makeResponse(JSON.stringify({}), { ok: false, status: 503 });
      }) as typeof fetch;

      const drawer = createMountedDrawer(document);
      try {
        const editor = drawer.el.querySelector<HTMLTextAreaElement>('[data-slot="editor"]')!;
        const statusEl = drawer.el.querySelector('[data-slot="output-status"]')!;
        const outputBody = drawer.el.querySelector('[data-slot="output-body"]')!;

        // 1. Oversized stdout (>256 KB) without server truncated flag
        const huge = 'A'.repeat(300 * 1024);
        editor.value = 'print("A" * 300000)';
        payload = {
          ok: true,
          exit_code: 0,
          timed_out: false,
          stdout: huge,
          stderr: '',
          truncated: false,
          images: [],
          elapsed_ms: 12,
          python_version: '3.12.9',
          security_mode: 'loopback-local-redacted',
        };
        await drawer.executeCurrentCell();
        assert.match(statusEl.textContent ?? '', /Truncated 256 KB/);
        const renderedPre = outputBody.querySelector('.nb-stdout-block pre');
        assert.ok(renderedPre);
        assert.ok((renderedPre.textContent ?? '').length < 270 * 1024);
        assert.match(renderedPre.textContent ?? '', /truncated at 256 KB/);

        // 2. XSS escaping in stdout/stderr/error/filename + unsafe image MIME/base64 filtering
        editor.value = 'xss_probe()';
        payload = {
          ok: false,
          exit_code: 1,
          timed_out: false,
          stdout: '<script>window.__xss=1</script><img src=x onerror="alert(1)">',
          stderr: '<b onmouseover="alert(2)">bad</b>',
          error: '<svg onload="alert(3)">err</svg>',
          truncated: false,
          images: [
            {
              mime: 'image/svg+xml',
              data_base64: 'PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+',
              filename: 'evil.svg',
              bytes: 100,
            },
            {
              mime: 'image/png',
              data_base64: 'iVBORw0K" onerror="alert(4)',
              filename: 'injected.png',
              bytes: 100,
            },
            {
              mime: 'image/png',
              data_base64: 'iVBORw0KGgoAAAANSUhEUg==',
              filename: '"><script>alert(5)</script>.png',
              bytes: 2048,
            },
          ],
          elapsed_ms: 8,
          python_version: '3.12.9',
          security_mode: 'loopback-local-redacted',
        };
        await drawer.executeCurrentCell();

        assert.equal(outputBody.querySelector('script'), null, 'must never inject <script> tags');
        assert.equal(outputBody.querySelector('svg'), null, 'must never inject <svg> tags');
        const imgs = outputBody.querySelectorAll('img.nb-plot-img');
        assert.equal(imgs.length, 1, 'only the valid PNG image must be rendered');
        assert.equal(
          imgs[0].getAttribute('src'),
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
        );
        assert.match(outputBody.textContent ?? '', /<script>window\.__xss=1<\/script>/);
        assert.match(outputBody.textContent ?? '', /<svg onload="alert\(3\)">err<\/svg>/);
      } finally {
        drawer.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('supports IME composition guard, Tab indent, dock toggle, Insert Context, and clipboard notice', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let execCount = 0;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.endsWith('/api/notebook/execute')) {
          execCount += 1;
          return makeResponse(
            JSON.stringify({
              ok: true,
              exit_code: 0,
              timed_out: false,
              stdout: 'ok\n',
              stderr: '',
              truncated: false,
              images: [],
              elapsed_ms: 3,
              python_version: '3.12.9',
              security_mode: 'loopback-local-redacted',
            }),
          );
        }
        return makeResponse(JSON.stringify({}), { ok: false, status: 503 });
      }) as typeof fetch;

      const notifications: Array<[string, string | undefined]> = [];
      const origClipboard = navigator.clipboard;
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async () => {
            throw new Error('NotAllowedError');
          },
        },
        configurable: true,
        writable: true,
      });

      const drawer = createMountedDrawer(document, {
        onNotify: (m, s) => notifications.push([m, s]),
      });
      try {
        const editor = drawer.el.querySelector<HTMLTextAreaElement>('[data-slot="editor"]')!;
        const dockBtn = drawer.el.querySelector<HTMLButtonElement>('[data-action="toggle-dock"]')!;
        const insertCtxBtn = drawer.el.querySelector<HTMLButtonElement>('[data-action="insert-ctx"]')!;
        const copyBtn = drawer.el.querySelector<HTMLButtonElement>('[data-action="copy-connect"]')!;

        // IME composing Shift+Enter suppressed
        editor.value = 'print("ok")';
        editor.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'Enter',
            shiftKey: true,
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        );
        await tick(10);
        assert.equal(execCount, 0);

        // Non-composing Shift+Enter executes
        editor.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'Enter',
            shiftKey: true,
            isComposing: false,
            bubbles: true,
            cancelable: true,
          }),
        );
        await tick(10);
        assert.equal(execCount, 1);

        // Dock toggle
        assert.equal(drawer.el.classList.contains('nb-dock-side'), true);
        dockBtn.click();
        assert.equal(drawer.el.classList.contains('nb-dock-bottom'), true);
        assert.equal(dockBtn.textContent, 'Dock: Side');

        // Insert Context
        editor.value = 'print(object_id)';
        insertCtxBtn.click();
        assert.match(editor.value, /object_id = "native-tng50-472"/);
        assert.match(editor.value, /b_kpc = 45\.00/);

        // Clipboard failure notification
        copyBtn.click();
        await tick(10);
        assert.equal(notifications.at(-1)?.[0], 'Failed to copy Jupyter Connect Snippet');
      } finally {
        drawer.destroy();
        globalThis.fetch = origFetch;
        Object.defineProperty(navigator, 'clipboard', {
          value: origClipboard,
          configurable: true,
          writable: true,
        });
      }
    });
  });

  it('disposes listeners, focus trap, pending requests, and DOM cleanly on close/destroy', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const statusDeferred = deferred<Response>();
      let statusSignal: AbortSignal | null | undefined;

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/notebook/status')) {
          statusSignal = init?.signal;
          return statusDeferred.promise;
        }
        return makeResponse(JSON.stringify({ snippets: [] }));
      }) as typeof fetch;

      let closeCalls = 0;
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();

      const drawer = createMountedDrawer(document, {
        onClose: () => {
          closeCalls += 1;
        },
      });
      try {
        drawer.open();
        assert.equal(drawer.isOpen(), true);
        assert.equal(statusSignal?.aborted, false);

        // Escape triggers close and restores focus to opener (ModalFocusTrap listens on document)
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        assert.equal(drawer.isOpen(), false);
        assert.equal(closeCalls, 1);
        assert.equal(statusSignal?.aborted, true);
        assert.equal(document.activeElement, opener);

        // Wait past RAF tick: editor must NOT steal focus while closed
        await tick(20);
        assert.equal(document.activeElement, opener);

        // Destroy removes element, detaches listeners, and blocks subsequent open()/toggle()
        drawer.destroy();
        assert.equal(drawer.el.isConnected, false);
        assert.equal(drawer.el.innerHTML, '');

        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        assert.equal(closeCalls, 1, 'Escape after destroy must not invoke onClose');

        drawer.open();
        drawer.toggle();
        assert.equal(drawer.isOpen(), false);
      } finally {
        statusDeferred.reject(new DOMException('Aborted', 'AbortError'));
        drawer.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
