import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  MAX_WORKBENCH_CHUNK_CHARS,
  MAX_WORKBENCH_COMMAND_CHARS,
  MAX_WORKBENCH_TOTAL_CHARS,
  MAX_WORKBENCH_UI_CHUNKS,
  type TerminalEventSourceLike,
  TerminalWorkbenchDrawer,
  TerminalWorkbenchPanel,
  WORKBENCH_OPT_IN_SNIPPET,
  WORKBENCH_QUICK_SNIPPETS,
  buildCwdBreadcrumbs,
  createAnsiParserState,
  createAuthenticatedFetchEventSource,
  navigateWorkbenchHistory,
  parseAnsiSegments,
  parseAnsiSegmentsWithState,
  renderAnsiToHtml,
  renderAnsiToHtmlWithState,
  shellQuotePosixPath,
  stripAnsiPlainText,
} from '../TerminalWorkbenchPanel';
import { configureEmbeddedServer } from '../../api/client';
import {
  FloatingWindowManager,
  type FloatingWindowHandle,
} from '../FloatingWindowManager';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('TerminalWorkbenchPanel (Phase C1 Interactive Science Terminal Workbench)', () => {
  it('exposes the five required astrophysics and Slurm quick snippets', () => {
    assert.deepEqual(
      WORKBENCH_QUICK_SNIPPETS.map((s) => s.command),
      [
        'squeue --me',
        'sinfo -s',
        'python3 -c "import yt; print(yt.__version__)"',
        'cgs-cli --help',
        'ls -lh',
      ],
    );
    assert.ok(WORKBENCH_OPT_IN_SNIPPET.includes('CGS_ENABLE_LOCAL_TERMINAL=1'));
  });

  it('navigates per-tab command history cleanly with Up/Down arrows and draft recall', () => {
    const hist = ['squeue --me', 'sinfo -s', 'ls -lh'];

    const u1 = navigateWorkbenchHistory(hist, -1, 'up', 'python3 ', '');
    assert.equal(u1.cursor, 0);
    assert.equal(u1.value, 'ls -lh');
    assert.equal(u1.draft, 'python3 ');

    const u2 = navigateWorkbenchHistory(hist, u1.cursor, 'up', u1.value, u1.draft);
    assert.equal(u2.cursor, 1);
    assert.equal(u2.value, 'sinfo -s');

    const u3 = navigateWorkbenchHistory(hist, u2.cursor, 'up', u2.value, u2.draft);
    assert.equal(u3.cursor, 2);
    assert.equal(u3.value, 'squeue --me');

    const d1 = navigateWorkbenchHistory(hist, u3.cursor, 'down', u3.value, u3.draft);
    assert.equal(d1.cursor, 1);
    assert.equal(d1.value, 'sinfo -s');

    const d2 = navigateWorkbenchHistory(hist, d1.cursor, 'down', d1.value, d1.draft);
    assert.equal(d2.cursor, 0);
    assert.equal(d2.value, 'ls -lh');

    const d3 = navigateWorkbenchHistory(hist, d2.cursor, 'down', d2.value, d2.draft);
    assert.equal(d3.cursor, -1);
    assert.equal(d3.value, 'python3 ');
  });

  it('renders ANSI SGR codes safely with HTML escaping and strips OSC/cursor escapes', () => {
    const raw = '\x1b]0;WindowTitle\x07\x1b[1;32mOK\x1b[0m <script>alert(1)</script> \x1b[31mERR\x1b[0m\x1b[2K';
    const segs = parseAnsiSegments(raw);
    assert.equal(segs[0].text, 'OK');
    assert.deepEqual(segs[0].classes, ['tw-ansi-bold', 'tw-ansi-ok']);

    const html = renderAnsiToHtml(raw);
    assert.ok(html.includes('<span class="tw-ansi-bold tw-ansi-ok">OK</span>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('<span class="tw-ansi-err">ERR</span>'));
    assert.ok(!html.includes('WindowTitle'));

    const plain = stripAnsiPlainText(raw);
    assert.equal(plain, 'OK <script>alert(1)</script> ERR');
  });

  it('builds navigable CWD breadcrumb segments for POSIX paths', () => {
    const crumbs = buildCwdBreadcrumbs('/scratch/astro/halosight');
    assert.deepEqual(crumbs, [
      { label: '/', fullPath: '/' },
      { label: 'scratch', fullPath: '/scratch' },
      { label: 'astro', fullPath: '/scratch/astro' },
      { label: 'halosight', fullPath: '/scratch/astro/halosight' },
    ]);
  });

  it('enforces UI invariants: zero dot separators, zero raw title=, unified data-tooltip, WCAG ARIA, and session API wiring', () => {
    const code = readSrc('components/TerminalWorkbenchPanel.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middot separators');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet separators');
    assert.ok(!code.includes("setAttribute('title'"), 'must not use raw title= attributes');
    assert.ok(!/\btitle=/.test(code), 'must not embed raw title= attributes in HTML');
    assert.ok(code.includes('data-tooltip'), 'must use unified data-tooltip attributes');
    assert.ok(code.includes("setAttribute('role', 'tablist')"));
    assert.ok(code.includes("setAttribute('role', 'tab')"));
    assert.ok(code.includes("setAttribute('role', 'log')"));
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes('/api/terminal/sessions'));
    assert.ok(code.includes('/exec'));
    assert.ok(code.includes('/output'));
    assert.ok(code.includes('/stream'));
    assert.ok(code.includes('/interrupt'));
    assert.ok(code.includes('/cancel'));
    assert.ok(code.includes('/clear'));
    assert.ok(code.includes('DELETE'));
    assert.ok(code.includes('FloatingWindowManager'));
    assert.ok(code.includes('floatElement'));
    assert.ok(code.includes('dockWindow'));

    const agentCode = readSrc('components/AgentDashboardModal.ts');
    assert.ok(agentCode.includes('TerminalWorkbenchPanel'));
    assert.ok(agentCode.includes('TerminalWorkbenchDrawer'));
    assert.ok(agentCode.includes("case 'terminal':"));
    assert.ok(agentCode.includes('toggleFloatingTerminal'));
    assert.ok(code.includes('syncPolling'), 'must poll running sessions discovered via refresh()');
    assert.ok(code.includes('pausePolling'), 'must pause polling when drawer closes or panel destroys');
  });

  it('renders extended ANSI SGR (italic, strike, magenta, bg, 256-color, truecolor) safely with zero XSS', () => {
    const raw =
      '\x1b[3;9;35;42mMag\x1b[0m ' +
      '\x1b[38;5;196mC256\x1b[0m ' +
      '\x1b[38;2;40;220;90mRGB\x1b[0m ' +
      '\x1bPignored-dcs\x1b\\\x1b(B<img src=x onerror=alert(1)>';

    const segs = parseAnsiSegments(raw);
    assert.equal(segs[0].text, 'Mag');
    assert.deepEqual(segs[0].classes, [
      'tw-ansi-italic',
      'tw-ansi-strike',
      'tw-ansi-magenta',
      'tw-ansi-bg-ok',
    ]);

    const c256Seg = segs.find((s) => s.text === 'C256');
    assert.ok(c256Seg);
    assert.deepEqual(c256Seg.classes, ['tw-ansi-err']);

    const rgbSeg = segs.find((s) => s.text === 'RGB');
    assert.ok(rgbSeg);
    assert.deepEqual(rgbSeg.classes, ['tw-ansi-ok']);

    const html = renderAnsiToHtml(raw);
    assert.ok(html.includes('<span class="tw-ansi-italic tw-ansi-strike tw-ansi-magenta tw-ansi-bg-ok">Mag</span>'));
    assert.ok(html.includes('<span class="tw-ansi-err">C256</span>'));
    assert.ok(html.includes('<span class="tw-ansi-ok">RGB</span>'));
    assert.ok(!html.includes('ignored-dcs'));
    assert.ok(!html.includes('<img '));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  });

  it('streams SSE chunks, sends SIGINT interrupt, and floats/docks via FloatingWindowManager', async () => {
    class MiniEl {
      tagName: string;
      className = '';
      textContent = '';
      innerHTML = '';
      type = '';
      value = '';
      disabled = false;
      hidden = false;
      autocomplete = '';
      spellcheck = false;
      placeholder = '';
      tabIndex = 0;
      scrollTop = 0;
      scrollHeight = 100;
      attrs = new Map<string, string>();
      children: MiniEl[] = [];
      listeners = new Map<string, Array<(ev: unknown) => void>>();
      classList = {
        set: new Set<string>(),
        add: (...cls: string[]) => {
          cls.forEach((c) => this.classList.set.add(c));
          this.className = Array.from(this.classList.set).join(' ');
        },
        remove: (...cls: string[]) => {
          cls.forEach((c) => this.classList.set.delete(c));
          this.className = Array.from(this.classList.set).join(' ');
        },
        toggle: (c: string, force?: boolean) => {
          const next = force ?? !this.classList.set.has(c);
          if (next) this.classList.set.add(c);
          else this.classList.set.delete(c);
          this.className = Array.from(this.classList.set).join(' ');
          return next;
        },
        contains: (c: string) => this.classList.set.has(c),
      };
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
      }
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      }
      append(...nodes: MiniEl[]) {
        this.children.push(...nodes);
      }
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      querySelectorAll() {
        return [];
      }
      focus() {}
      setSelectionRange() {}
      remove() {}
    }

    const prevDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new MiniEl(tag),
    };

    try {
      const openedUrls: string[] = [];
      let closedStreams = 0;
      const streamListeners = new Map<string, Array<(ev: MessageEvent | Event) => void>>();
      const fakeEventSource: TerminalEventSourceLike = {
        addEventListener(type, fn) {
          const list = streamListeners.get(type) ?? [];
          list.push(fn);
          streamListeners.set(type, list);
        },
        close() {
          closedStreams += 1;
        },
      };

      const fetchCalls: Array<{ url: string; method: string }> = [];
      const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        fetchCalls.push({ url, method });

        if (url.endsWith('/api/terminal/sessions') && method === 'GET') {
          return new Response(
            JSON.stringify({
              enabled: true,
              requires_auth: false,
              loopback_bind: true,
              snippets: WORKBENCH_QUICK_SNIPPETS,
              sessions: [
                {
                  id: 'term-42',
                  label: 'Shell 42',
                  cwd: '/scratch/astro',
                  activate_env: true,
                  active_env: 'astro-py',
                  running: true,
                  command_count: 1,
                  last_exit_code: null,
                  buffered_bytes: 0,
                  next_seq: 1,
                  created_at_ms: 1,
                  updated_at_ms: 1,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/terminal/sessions/term-42/output')) {
          return new Response(
            JSON.stringify({
              session_id: 'term-42',
              label: 'Shell 42',
              cwd: '/scratch/astro',
              active_env: 'astro-py',
              running: true,
              chunks: [],
              next_seq: 1,
              dropped_chunks: 0,
              total_bytes: 0,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/terminal/sessions/term-42/interrupt') && method === 'POST') {
          return new Response(
            JSON.stringify({ session_id: 'term-42', interrupted: true, signal: 'SIGINT' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      let floatCalled = 0;
      let dockCalled = 0;
      let closeCalled = 0;
      let capturedOnDock: ((id: string) => void) | undefined;
      const fakeFwManager = {
        floatElement(_el: HTMLElement, opts: { id?: string; onDock?: (id: string) => void }) {
          floatCalled += 1;
          capturedOnDock = opts.onDock;
          return { id: opts.id ?? 'terminal-workbench' } as FloatingWindowHandle;
        },
        dockWindow(id: string) {
          dockCalled += 1;
          capturedOnDock?.(id);
          return true;
        },
        closeWindow() {
          closeCalled += 1;
          return true;
        },
      } as unknown as FloatingWindowManager;

      const panel = new TerminalWorkbenchPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
        eventSourceFactory: (url) => {
          openedUrls.push(url);
          return fakeEventSource;
        },
        floatingWindowManager: fakeFwManager,
      });

      await panel.refresh();
      assert.equal(openedUrls.length, 1);
      assert.ok(openedUrls[0].includes('/api/terminal/sessions/term-42/stream'));

      // Emit SSE snapshot and chunk events
      const emit = (type: string, payload: unknown) => {
        for (const fn of streamListeners.get(type) ?? []) {
          fn({ data: JSON.stringify(payload) } as MessageEvent);
        }
      };
      emit('snapshot', {
        session_id: 'term-42',
        label: 'Shell 42',
        cwd: '/scratch/astro',
        running: true,
        next_seq: 1,
      });
      assert.equal(panel.isStreamConnected('term-42'), true);

      emit('chunk', {
        seq: 1,
        command_id: 1,
        stream: 'stdout',
        text: '\x1b[32mstreamed-ok\x1b[0m',
        timestamp_ms: Date.now(),
      });

      // Interrupt active command -> POST .../interrupt
      const interrupted = await panel.interruptActiveCommand();
      assert.equal(interrupted, true);
      assert.ok(
        fetchCalls.some(
          (c) => c.method === 'POST' && c.url.endsWith('/api/terminal/sessions/term-42/interrupt'),
        ),
      );

      // 1-click Float Terminal -> FloatingWindowManager.floatElement / dockWindow
      assert.equal(panel.isFloated(), false);
      assert.equal(panel.toggleFloatWindow(), true);
      assert.equal(panel.isFloated(), true);
      assert.equal(floatCalled, 1);

      assert.equal(panel.toggleFloatWindow(), false);
      assert.equal(panel.isFloated(), false);
      assert.equal(dockCalled, 1);

      // Re-float and verify destroy cleans up both floating window and SSE stream
      panel.toggleFloatWindow();
      panel.destroy();
      assert.equal(closedStreams, 1);
      assert.equal(closeCalled, 1);
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });

  it('authenticates fetch-based SSE stream with desktop bearer token and parses SSE frames', async () => {
    configureEmbeddedServer('http://127.0.0.1:49152', 'desktop-sse-secret');
    try {
      let seenAuth: string | null = null;
      let seenAccept: string | null = null;
      const encoder = new TextEncoder();
      const ssePayload =
        ': keepalive\n\n' +
        'event: snapshot\n' +
        'data: {"session_id":"term-9","label":"Tab","cwd":"/tmp","running":true,"next_seq":1}\n\n' +
        'id: 1\n' +
        'event: chunk\n' +
        'data: {"seq":1,"command_id":1,"stream":"stdout","text":"hi-auth","timestamp_ms":1}\n\n';

      const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const hdrs = new Headers(init?.headers);
        seenAuth = hdrs.get('Authorization');
        seenAccept = hdrs.get('Accept');
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(ssePayload));
            controller.close();
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }) as typeof fetch;

      const received: Array<{ type: string; data: string }> = [];
      await new Promise<void>((resolveDone) => {
        const es = createAuthenticatedFetchEventSource(
          'http://127.0.0.1:49152/api/terminal/sessions/term-9/stream?since_seq=0',
          fakeFetch,
          'http://127.0.0.1:49152',
        );
        es.addEventListener('snapshot', (ev) => {
          received.push({ type: 'snapshot', data: String((ev as MessageEvent).data) });
        });
        es.addEventListener('chunk', (ev) => {
          received.push({ type: 'chunk', data: String((ev as MessageEvent).data) });
          es.close();
          resolveDone();
        });
      });

      assert.equal(seenAuth, 'Bearer desktop-sse-secret');
      assert.equal(seenAccept, 'text/event-stream');
      assert.equal(received.length, 2);
      assert.equal(received[0].type, 'snapshot');
      assert.equal(received[1].type, 'chunk');
      assert.ok(received[1].data.includes('hi-auth'));
    } finally {
      configureEmbeddedServer('', '');
    }
  });

  it('disables Interrupt control and skips POST /interrupt when interrupt_supported is false', async () => {
    class MiniEl {
      tagName: string;
      className = '';
      textContent = '';
      innerHTML = '';
      type = '';
      value = '';
      disabled = false;
      hidden = false;
      autocomplete = '';
      spellcheck = false;
      placeholder = '';
      tabIndex = 0;
      scrollTop = 0;
      scrollHeight = 100;
      attrs = new Map<string, string>();
      children: MiniEl[] = [];
      classList = {
        set: new Set<string>(),
        add: (...cls: string[]) => cls.forEach((c) => this.classList.set.add(c)),
        remove: (...cls: string[]) => cls.forEach((c) => this.classList.set.delete(c)),
        toggle: (c: string, force?: boolean) => {
          const next = force ?? !this.classList.set.has(c);
          if (next) this.classList.set.add(c);
          else this.classList.set.delete(c);
          return next;
        },
        contains: (c: string) => this.classList.set.has(c),
      };
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
      }
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      }
      append(...nodes: MiniEl[]) {
        this.children.push(...nodes);
      }
      addEventListener() {}
      querySelectorAll() {
        return [];
      }
      focus() {}
      setSelectionRange() {}
      remove() {}
    }

    const prevDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new MiniEl(tag),
    };

    try {
      let interruptPosted = false;
      const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/terminal/sessions') && method === 'GET') {
          return new Response(
            JSON.stringify({
              enabled: true,
              requires_auth: false,
              loopback_bind: true,
              interrupt_supported: false,
              snippets: WORKBENCH_QUICK_SNIPPETS,
              sessions: [
                {
                  id: 'term-win',
                  label: 'Win Shell',
                  cwd: 'C:\\astro',
                  activate_env: false,
                  running: true,
                  command_count: 1,
                  last_exit_code: null,
                  buffered_bytes: 0,
                  next_seq: 1,
                  created_at_ms: 1,
                  updated_at_ms: 1,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/terminal/sessions/term-win/output')) {
          return new Response(
            JSON.stringify({
              session_id: 'term-win',
              label: 'Win Shell',
              cwd: 'C:\\astro',
              running: true,
              chunks: [],
              next_seq: 1,
              dropped_chunks: 0,
              total_bytes: 0,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/interrupt')) {
          interruptPosted = true;
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      const panel = new TerminalWorkbenchPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
        eventSourceFactory: () => null,
      });

      await panel.refresh();
      const interrupted = await panel.interruptActiveCommand();
      assert.equal(interrupted, false);
      assert.equal(interruptPosted, false);
      panel.destroy();
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });

  it('POSIX-single-quotes breadcrumb cd commands to prevent shell expansion and injection', async () => {
    assert.equal(shellQuotePosixPath('/tmp/dir"$(id)'), `'/tmp/dir"$(id)'`);
    assert.equal(shellQuotePosixPath("/tmp/o'brien"), `'/tmp/o'\\''brien'`);

    class MiniEl {
      tagName: string;
      className = '';
      textContent = '';
      innerHTML = '';
      type = '';
      value = '';
      disabled = false;
      hidden = false;
      autocomplete = '';
      spellcheck = false;
      placeholder = '';
      tabIndex = 0;
      scrollTop = 0;
      scrollHeight = 100;
      attrs = new Map<string, string>();
      children: MiniEl[] = [];
      listeners = new Map<string, Array<(ev: unknown) => void>>();
      classList = {
        set: new Set<string>(),
        add: (...cls: string[]) => {
          cls.forEach((c) => this.classList.set.add(c));
          this.className = Array.from(this.classList.set).join(' ');
        },
        remove: (...cls: string[]) => {
          cls.forEach((c) => this.classList.set.delete(c));
          this.className = Array.from(this.classList.set).join(' ');
        },
        toggle: (c: string, force?: boolean) => {
          const next = force ?? !this.classList.set.has(c);
          if (next) this.classList.set.add(c);
          else this.classList.set.delete(c);
          this.className = Array.from(this.classList.set).join(' ');
          return next;
        },
        contains: (c: string) => this.classList.set.has(c),
      };
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
      }
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      }
      append(...nodes: MiniEl[]) {
        this.children.push(...nodes);
      }
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      querySelectorAll() {
        return [];
      }
      focus() {}
      setSelectionRange() {}
      remove() {}
    }

    const findAll = (node: MiniEl, pred: (el: MiniEl) => boolean): MiniEl[] => {
      const out: MiniEl[] = [];
      if (pred(node)) out.push(node);
      for (const ch of node.children) {
        out.push(...findAll(ch, pred));
      }
      return out;
    };

    const prevDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new MiniEl(tag),
    };

    try {
      const execBodies: Array<{ command: string }> = [];
      const streamUrls: string[] = [];
      const trickyPath = '/tmp/dir"$(id)';

      const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/terminal/sessions') && method === 'GET') {
          return new Response(
            JSON.stringify({
              enabled: true,
              requires_auth: false,
              loopback_bind: true,
              snippets: WORKBENCH_QUICK_SNIPPETS,
              sessions: [
                {
                  id: 'term-sec',
                  label: 'Shell sec',
                  cwd: trickyPath,
                  activate_env: false,
                  running: false,
                  command_count: 0,
                  last_exit_code: 0,
                  buffered_bytes: 0,
                  next_seq: 1,
                  created_at_ms: 1,
                  updated_at_ms: 1,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/terminal/sessions/term-sec/output')) {
          return new Response(
            JSON.stringify({
              session_id: 'term-sec',
              label: 'Shell sec',
              cwd: trickyPath,
              running: false,
              chunks: [],
              next_seq: 1,
              dropped_chunks: 0,
              total_bytes: 0,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/terminal/sessions/term-sec/exec') && method === 'POST') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { command: string };
          execBodies.push(parsed);
          return new Response(
            JSON.stringify({
              session_id: 'term-sec',
              command_id: 1,
              command: parsed.command,
              cwd: trickyPath,
              exit_code: 0,
              stdout: '',
              stderr: '',
              truncated: false,
              timed_out: false,
              cancelled: false,
              interrupted: false,
              duration_ms: 1,
              next_seq: 2,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      const panel = new TerminalWorkbenchPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
        eventSourceFactory: (url) => {
          streamUrls.push(url);
          return { addEventListener() {}, close() {} };
        },
      });

      await panel.refresh();
      const rootEl = panel.el as unknown as MiniEl;
      const crumbs = findAll(rootEl, (el) => el.className.includes('tw-crumb'));
      const targetCrumb = crumbs.find((el) => el.textContent === 'dir"$(id)');
      assert.ok(targetCrumb, 'expected breadcrumb button for dir"$(id)');

      for (const fn of targetCrumb.listeners.get('click') ?? []) {
        fn({});
      }
      // Allow the async runCommand fetch microtask to settle.
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(execBodies.length, 1);
      assert.equal(execBodies[0].command, `cd '/tmp/dir"$(id)'`);

      // Also verify attachToWorkdir reuse connects SSE stream when previously disconnected.
      panel.pausePolling();
      const beforeStreams = streamUrls.length;
      await panel.attachToWorkdir({ cwd: trickyPath, label: 'Shell sec' });
      assert.ok(
        streamUrls.length > beforeStreams,
        'attachToWorkdir reuse must reconnect SSE stream',
      );

      panel.destroy();
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });

  it('handles colon-SGR, private CSI ?, invalid 256/RGB params, non-alpha CSI, 2-byte ESC, and cross-chunk ANSI state', () => {
    // 1. Colon-separated ITU-T T.416 SGR + empty colorspace ID in semicolon RGB
    const colonHtml = renderAnsiToHtml(
      '\x1b[38:2::255:0:0mRED\x1b[0m ' +
        '\x1b[38:5:196mC196\x1b[0m ' +
        '\x1b[4:3mCURLY\x1b[0m ' +
        '\x1b[38;2;;0;255;0mGREEN_EMPTY_CS\x1b[0m',
    );
    assert.ok(colonHtml.includes('<span class="tw-ansi-err">RED</span>'));
    assert.ok(colonHtml.includes('<span class="tw-ansi-err">C196</span>'));
    assert.ok(colonHtml.includes('<span class="tw-ansi-underline">CURLY</span>'));
    assert.ok(colonHtml.includes('<span class="tw-ansi-ok">GREEN_EMPTY_CS</span>'));
    assert.ok(!colonHtml.includes('\x1b'));

    // 2. Private-mode CSI ?25m and ? in 38;5;?m must NOT reset active style or leak NaN
    const privSegs = parseAnsiSegments('\x1b[1;32mKEEP\x1b[?25m_STILL_GREEN\x1b[38;5;?m_STILL\x1b[0m');
    assert.equal(privSegs.length, 1);
    assert.equal(privSegs[0].text, 'KEEP_STILL_GREEN_STILL');
    assert.deepEqual(privSegs[0].classes, ['tw-ansi-bold', 'tw-ansi-ok']);

    // 3. Non-alpha CSI (\x1b[2~), intermediate CSI (\x1b[1 q), standalone ESC (\x1b7, \x1bM, \x1bc), unterminated OSC
    const stripped = stripAnsiPlainText(
      '\x1b[2~\x1b[1 q\x1b7\x1bM\x1bcHELLO\x1b]0;unterminated',
    );
    assert.equal(stripped, 'HELLO');

    // 4. Streaming cross-chunk state carries active SGR and split escape sequences
    const state = createAnsiParserState();
    const h1 = renderAnsiToHtmlWithState('\x1b[31mpart1\x1b[38;2;0;', state, { flush: false });
    const h2 = renderAnsiToHtmlWithState('255;0mpart2\x1b[0m', state, { flush: true });
    assert.equal(h1, '<span class="tw-ansi-err">part1</span>');
    assert.equal(h2, '<span class="tw-ansi-ok">part2</span>');

    const segs1 = parseAnsiSegmentsWithState('\x1b[32mok\x1b', createAnsiParserState(), { flush: false });
    assert.equal(segs1[0].text, 'ok');

    // 5. OSC and DCS terminated by ST (\x1b\\) split across chunk boundary
    const oscState = createAnsiParserState();
    const osc1 = renderAnsiToHtmlWithState('before\x1b]0;secret-title\x1b', oscState, { flush: false });
    const osc2 = renderAnsiToHtmlWithState('\\after', oscState, { flush: true });
    assert.equal(osc1, 'before');
    assert.equal(osc2, 'after');

    const dcsState = createAnsiParserState();
    const dcs1 = renderAnsiToHtmlWithState('pre\x1bP1$rpayload\x1b', dcsState, { flush: false });
    const dcs2 = renderAnsiToHtmlWithState('\\post', dcsState, { flush: true });
    assert.equal(dcs1, 'pre');
    assert.equal(dcs2, 'post');
  });

  it('guards selectTab race, preserves roving tabindex and incremental DOM nodes, disconnects on refresh error, and cleans up on float close', async () => {
    await withDom(async ({ document }) => {
      const mgr = new FloatingWindowManager({
        broadcastChannelFactory: () => null,
        getViewport: () => ({ width: 1280, height: 800, topInset: 48, bottomInset: 56, sideInset: 12 }),
        syncStore: false,
      });

      const streamListeners = new Map<string, Map<string, Array<(ev: MessageEvent | Event) => void>>>();
      let closedCount = 0;
      const openedStreams: string[] = [];

      let resolveTab1!: (res: Response) => void;
      let holdTab1 = false;
      let failSessions = false;
      let interruptCalls = 0;

      const fakeFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/terminal/sessions') && method === 'GET') {
          if (failSessions) {
            return Promise.reject(new Error('offline'));
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                enabled: true,
                requires_auth: false,
                loopback_bind: true,
                interrupt_supported: true,
                snippets: WORKBENCH_QUICK_SNIPPETS,
                sessions: [
                  {
                    id: 'tab-1',
                    label: 'Tab 1',
                    cwd: '/tmp/t1',
                    activate_env: false,
                    running: true,
                    command_count: 1,
                    last_exit_code: null,
                    buffered_bytes: 0,
                    next_seq: 1,
                    created_at_ms: 1,
                    updated_at_ms: 1,
                  },
                  {
                    id: 'tab-2',
                    label: 'Tab 2',
                    cwd: '/tmp/t2',
                    activate_env: false,
                    running: false,
                    command_count: 1,
                    last_exit_code: 0,
                    buffered_bytes: 0,
                    next_seq: 1,
                    created_at_ms: 2,
                    updated_at_ms: 2,
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (url.endsWith('/tab-1/output')) {
          if (holdTab1) {
            return new Promise<Response>((res) => {
              resolveTab1 = res;
            });
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                session_id: 'tab-1',
                label: 'Tab 1',
                cwd: '/tmp/t1',
                running: true,
                chunks: [
                  { seq: 1, command_id: 1, stream: 'stdout', text: '\x1b[31mred-', timestamp_ms: 1 },
                ],
                next_seq: 2,
                dropped_chunks: 0,
                total_bytes: 10,
                max_bytes: 524288,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (url.endsWith('/tab-2/output')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                session_id: 'tab-2',
                label: 'Tab 2',
                cwd: '/tmp/t2',
                running: false,
                chunks: [{ seq: 1, command_id: 1, stream: 'stdout', text: 'tab2-out', timestamp_ms: 1 }],
                next_seq: 2,
                dropped_chunks: 0,
                total_bytes: 8,
                max_bytes: 524288,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (url.endsWith('/interrupt') && method === 'POST') {
          interruptCalls += 1;
          return Promise.resolve(
            new Response(JSON.stringify({ interrupted: true }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      }) as typeof fetch;

      let ptyDisposed = 0;
      const panel = new TerminalWorkbenchPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
        floatingWindowManager: mgr,
        eventSourceFactory: (url) => {
          openedStreams.push(url);
          const map = new Map<string, Array<(ev: MessageEvent | Event) => void>>();
          streamListeners.set(url, map);
          return {
            readyState: 1,
            addEventListener(type, fn) {
              const list = map.get(type) ?? [];
              list.push(fn);
              map.set(type, list);
            },
            close() {
              closedCount += 1;
            },
          };
        },
        ptyOpener: async () => ({ focus() {}, dispose: () => (ptyDisposed += 1) }),
      });
      document.body.appendChild(panel.el);

      try {
        await panel.refresh();

        // 1. Roving tabindex on rendered tabs: active tab=0, inactive tab=-1
        const tabBtns = Array.from(panel.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabBtns.length, 2);
        assert.equal(tabBtns[0].getAttribute('tabindex'), '0');
        assert.equal(tabBtns[1].getAttribute('tabindex'), '-1');

        // 2. Incremental DOM append + cross-chunk ANSI continuity on SSE chunk
        const firstChunkEl = panel.el.querySelector('.tw-chunk');
        assert.ok(firstChunkEl);
        const tab1StreamUrl = openedStreams.find((u) => u.includes('/tab-1/stream'))!;
        for (const fn of streamListeners.get(tab1StreamUrl)?.get('chunk') ?? []) {
          fn({
            data: JSON.stringify({
              seq: 2,
              command_id: 1,
              stream: 'stdout',
              text: 'cont\x1b[0m',
              timestamp_ms: 2,
            }),
          } as MessageEvent);
        }
        const chunksAfter = panel.el.querySelectorAll('.tw-chunk');
        assert.equal(chunksAfter.length, 2);
        assert.equal(chunksAfter[0], firstChunkEl, 'chunk 1 DOM element must not be rebuilt on SSE append');
        assert.ok(chunksAfter[1].innerHTML.includes('tw-ansi-err'), 'cross-chunk ANSI color must carry into chunk 2');

        // 3. Ctrl+C inside .tw-input with selection must NOT send interrupt; without selection it DOES.
        const input = panel.el.querySelector<HTMLInputElement>('.tw-input')!;
        input.value = 'hello';
        input.setSelectionRange(0, 3);
        input.dispatchEvent(
          new globalThis.KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }),
        );
        assert.equal(interruptCalls, 0, 'Ctrl+C with selected input text must copy instead of interrupting');
        input.setSelectionRange(5, 5);
        input.dispatchEvent(
          new globalThis.KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }),
        );
        assert.equal(interruptCalls, 1, 'Ctrl+C without selection on running tab must interrupt');

        // 4. selectTab race guard: tab-2 -> tab-1 (slow) -> tab-2 (fast) -> tab-1 resolves late
        await panel.selectTab('tab-2');
        assert.equal(panel.getActiveSession()?.id, 'tab-2');
        holdTab1 = true;
        const slowTab1 = panel.selectTab('tab-1');
        const streamsBeforeRace = openedStreams.length;
        await panel.selectTab('tab-2');
        holdTab1 = false;
        resolveTab1(
          new Response(
            JSON.stringify({
              session_id: 'tab-1',
              label: 'Tab 1',
              cwd: '/tmp/t1',
              running: true,
              chunks: [{ seq: 99, command_id: 1, stream: 'stdout', text: 'stale', timestamp_ms: 9 }],
              next_seq: 100,
              dropped_chunks: 0,
              total_bytes: 5,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await slowTab1;
        assert.equal(panel.getActiveSession()?.id, 'tab-2', 'late tab-1 response must not overwrite tab-2');
        assert.ok(
          !openedStreams.slice(streamsBeforeRace).some((u) => u.includes('/tab-1/stream')),
          'stale selectTab(tab-1) must not reconnect tab-1 stream',
        );

        // 5. Floating window onClose must pause polling/streams and close active PTY shell
        assert.equal(await panel.toggleShell(), true);
        assert.equal(panel.isShellOpen(), true);
        assert.equal(panel.toggleFloatWindow(), true);
        const closedBeforeWinClose = closedCount;
        assert.equal(mgr.closeWindow('terminal-workbench'), true);
        assert.equal(panel.isFloated(), false);
        assert.equal(panel.isShellOpen(), false, 'closing floating window must close PTY shell');
        assert.equal(ptyDisposed, 1, 'PTY shell must be disposed when floating window closes');
        assert.ok(closedCount > closedBeforeWinClose, 'closing floating window must disconnect SSE streams');

        // 6. refresh() error disconnects existing streams
        await panel.refresh();
        const closedBeforeErr = closedCount;
        failSessions = true;
        await panel.refresh();
        assert.ok(closedCount > closedBeforeErr, 'refresh() failure must disconnect active SSE streams');
      } finally {
        panel.destroy();
        mgr.dispose();
      }
    });
  });

  it('caps UI chunks, chunk chars, total chars, and runaway pending escapes while rendering malicious output XSS-safely', async () => {
    // Runaway unterminated OSC sequence must not grow pendingEscape unboundedly.
    const runawayState = createAnsiParserState();
    const runawayOut = parseAnsiSegmentsWithState(
      `safe\x1b]0;${'x'.repeat(10_000)}`,
      runawayState,
      { flush: false },
    );
    assert.deepEqual(runawayOut, [{ text: 'safe', classes: [] }]);
    assert.equal(runawayState.pendingEscape, '');

    await withDom(async ({ document }) => {
      const xssPayload = '<img src=x onerror="window.__twXss=1"><script>window.__twXss=2</script>';
      let outputChunks = Array.from({ length: MAX_WORKBENCH_UI_CHUNKS + 25 }, (_, i) => ({
        seq: i + 1,
        command_id: 1,
        stream: 'stdout',
        text: `line-${i + 1}`,
        timestamp_ms: i + 1,
      }));
      let enabled = true;

      const fakeFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/terminal/sessions')) {
          return new Response(
            JSON.stringify({
              enabled,
              requires_auth: false,
              loopback_bind: true,
              disabled_reason: enabled ? null : `Disabled ${xssPayload}`,
              snippets: WORKBENCH_QUICK_SNIPPETS,
              sessions: enabled
                ? [
                    {
                      id: 'cap-1',
                      label: 'Cap Tab',
                      cwd: '/tmp/cap',
                      activate_env: false,
                      running: false,
                      command_count: 1,
                      last_exit_code: 0,
                      buffered_bytes: 0,
                      next_seq: outputChunks.length + 1,
                      created_at_ms: 1,
                      updated_at_ms: 1,
                    },
                  ]
                : [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/cap-1/output')) {
          return new Response(
            JSON.stringify({
              session_id: 'cap-1',
              label: 'Cap Tab',
              cwd: '/tmp/cap',
              running: false,
              chunks: outputChunks,
              next_seq: outputChunks.length + 1,
              dropped_chunks: 0,
              total_bytes: 0,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const streamListeners = new Map<string, Array<(ev: MessageEvent | Event) => void>>();
      const panel = new TerminalWorkbenchPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
        eventSourceFactory: () => ({
          readyState: 1,
          addEventListener(type, fn) {
            const list = streamListeners.get(type) ?? [];
            list.push(fn);
            streamListeners.set(type, list);
          },
          close() {},
        }),
      });
      document.body.appendChild(panel.el);

      try {
        // 1. fetchSessionOutput enforces MAX_WORKBENCH_UI_CHUNKS
        await panel.refresh();
        const cappedNodes = panel.el.querySelectorAll('.tw-chunk');
        assert.equal(cappedNodes.length, MAX_WORKBENCH_UI_CHUNKS);
        assert.equal(cappedNodes[0].textContent, 'line-26');

        // 2. Oversized single chunk + total buffer cap + surrogate boundary + XSS & stream sanitization
        const oversizedText = 'a'.repeat(MAX_WORKBENCH_CHUNK_CHARS - 1) + '\uD83D\uDE80' + 'z'.repeat(100);
        outputChunks = [
          { seq: 1, command_id: 2, stream: 'command', text: `echo ${xssPayload}`, timestamp_ms: 1 },
          {
            seq: 2,
            command_id: 2,
            stream: 'stdout" onclick="window.__twXss=3',
            text: `\x1b[32m${xssPayload}\x1b[0m`,
            timestamp_ms: 2,
          },
          { seq: 3, command_id: 2, stream: 'stdout', text: oversizedText, timestamp_ms: 3 },
        ];
        await panel.refresh();
        // Assert surrogate-pair boundary truncation on oversizedText BEFORE SSE eviction
        const chunksBeforeEviction = Array.from(panel.el.querySelectorAll('.tw-chunk'));
        const oversizedRendered = chunksBeforeEviction[chunksBeforeEviction.length - 1]?.textContent ?? '';
        assert.equal(oversizedRendered.length, MAX_WORKBENCH_CHUNK_CHARS - 1);
        const lastUnit = oversizedRendered.charCodeAt(oversizedRendered.length - 1);
        assert.ok(!(lastUnit >= 0xd800 && lastUnit <= 0xdbff), 'workbench chunk must not end with lone high surrogate');
        // Push 5 more max-sized chunks via SSE to trigger total-char eviction
        for (let i = 0; i < 5; i += 1) {
          for (const fn of streamListeners.get('chunk') ?? []) {
            fn({
              data: JSON.stringify({
                seq: 10 + i,
                command_id: 3,
                stream: 'stdout',
                text: `${i}` + 'b'.repeat(MAX_WORKBENCH_CHUNK_CHARS - 1),
                timestamp_ms: 10 + i,
              }),
            } as MessageEvent);
          }
        }
        const totalChars = Array.from(panel.el.querySelectorAll('.tw-chunk'))
          .reduce((sum, el) => sum + (el.textContent?.length ?? 0), 0);
        assert.ok(totalChars <= MAX_WORKBENCH_TOTAL_CHARS);

        // Emit XSS chunk and verify sanitized stream class & zero injected DOM nodes
        for (const fn of streamListeners.get('chunk') ?? []) {
          fn({
            data: JSON.stringify({
              seq: 99,
              command_id: 4,
              stream: 'stdout" onclick="window.__twXss=3',
              text: `\x1b[31m${xssPayload}\x1b[0m`,
              timestamp_ms: 99,
            }),
          } as MessageEvent);
        }
        assert.equal(panel.el.querySelectorAll('script, img, [onclick]').length, 0);
        const lastChunk = Array.from(panel.el.querySelectorAll('.tw-chunk')).pop()!;
        assert.equal(lastChunk.className, 'tw-chunk tw-stream-stdout');
        assert.equal(lastChunk.textContent, xssPayload);

        // 3. Disabled banner renders disabled_reason via textContent (no XSS)
        enabled = false;
        await panel.refresh();
        assert.equal(panel.el.querySelectorAll('script, img').length, 0);
        assert.ok(panel.el.querySelector('.tw-banner')?.textContent?.includes(xssPayload));
      } finally {
        panel.destroy();
      }
    });
  });

  it('aborts in-flight fetches on pausePolling, guards stale output against SSE chunks, applies SSE backoff, handles 403, and respects IME Escape in drawer', async () => {
    await withDom(async ({ window, document }) => {
      const prevSetTimeout = globalThis.setTimeout;
      const scheduledDelays: number[] = [];
      const pendingTimers = new Map<number, () => void>();
      let timerSeq = 1;
      globalThis.setTimeout = ((cb: () => void, ms?: number) => {
        if (ms && ms >= 1000) {
          const id = timerSeq++;
          scheduledDelays.push(ms);
          pendingTimers.set(id, cb);
          return id as unknown as ReturnType<typeof setTimeout>;
        }
        return prevSetTimeout(cb, ms);
      }) as typeof setTimeout;

      const refreshSignals: AbortSignal[] = [];
      const outputSignals: AbortSignal[] = [];
      const execSignals: AbortSignal[] = [];
      let execResolvers: Array<{ resolve: (r: Response) => void; reject: (e: unknown) => void }> = [];
      let resolveDelayedOutput!: (r: Response) => void;
      let holdOutput = false;
      let return403 = false;
      let execCount = 0;

      const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/terminal/sessions') && method === 'GET') {
          if (init?.signal) refreshSignals.push(init.signal);
          return new Response(
            JSON.stringify({
              enabled: true,
              requires_auth: false,
              loopback_bind: true,
              interrupt_supported: true,
              snippets: WORKBENCH_QUICK_SNIPPETS,
              sessions: [
                {
                  id: 's1',
                  label: 'Tab 1',
                  cwd: '/tmp/s1',
                  activate_env: false,
                  running: false,
                  command_count: 1,
                  last_exit_code: 0,
                  buffered_bytes: 0,
                  next_seq: 2,
                  created_at_ms: 1,
                  updated_at_ms: 1,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/s1/output')) {
          if (init?.signal) outputSignals.push(init.signal);
          if (holdOutput) {
            return new Promise<Response>((resolve) => {
              resolveDelayedOutput = resolve;
            });
          }
          return new Response(
            JSON.stringify({
              session_id: 's1',
              label: 'Tab 1',
              cwd: '/tmp/s1',
              running: false,
              chunks: [{ seq: 1, command_id: 1, stream: 'stdout', text: 'initial', timestamp_ms: 1 }],
              next_seq: 2,
              dropped_chunks: 0,
              total_bytes: 7,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/s1/exec') && method === 'POST') {
          if (init?.signal) execSignals.push(init.signal);
          execCount += 1;
          if (return403) {
            return new Response(JSON.stringify({ error: 'Local terminal disabled' }), {
              status: 403,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Promise<Response>((resolve, reject) => {
            execResolvers.push({ resolve, reject });
          });
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const streamInstances: Array<Map<string, Array<(ev: MessageEvent | Event) => void>>> = [];
      const panel = new TerminalWorkbenchPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
        eventSourceFactory: () => {
          const map = new Map<string, Array<(ev: MessageEvent | Event) => void>>();
          streamInstances.push(map);
          return {
            readyState: 1,
            addEventListener(type, fn) {
              const list = map.get(type) ?? [];
              list.push(fn);
              map.set(type, list);
            },
            close() {},
          };
        },
      });
      document.body.appendChild(panel.el);

      const emitOn = (idx: number, type: string, data?: string) => {
        for (const fn of streamInstances[idx]?.get(type) ?? []) {
          fn(type === 'error' ? ({ type: 'error' } as Event) : ({ type, data: data ?? '' } as MessageEvent));
        }
      };

      try {
        await panel.refresh();
        const pill = panel.el.querySelector<HTMLElement>('.tw-status-pill')!;
        emitOn(0, 'snapshot', JSON.stringify({
          session_id: 's1',
          label: 'Tab 1',
          cwd: '/tmp/s1',
          running: false,
          next_seq: 2,
        }));
        assert.equal(pill.textContent, 'Live SSE');

        // 1. SSE error flips pill to Reconnecting and applies exponential backoff up to cap (stops after 8 attempts)
        for (let i = 0; i < 8; i += 1) {
          emitOn(streamInstances.length - 1, 'error');
          if (i < 7) {
            assert.equal(pill.textContent, 'Reconnecting');
            const entry = [...pendingTimers.entries()][0];
            assert.ok(entry, `expected reconnect timer on attempt ${i + 1}`);
            pendingTimers.delete(entry[0]);
            entry[1]();
          }
        }
        assert.equal(pill.textContent, 'Ready', 'after max reconnect attempts pill must leave Reconnecting');
        assert.equal(pendingTimers.size, 0, 'must stop scheduling reconnect timers after max attempts');
        assert.deepEqual(scheduledDelays, [1500, 3000, 6000, 12000, 24000, 30000, 30000]);

        // Reconnect succeeds via refresh() and resets backoff
        await panel.refresh();
        emitOn(streamInstances.length - 1, 'snapshot', JSON.stringify({
          session_id: 's1',
          label: 'Tab 1',
          cwd: '/tmp/s1',
          running: false,
          next_seq: 2,
        }));
        assert.equal(pill.textContent, 'Live SSE');

        // 2. Stale fetchSessionOutput does not overwrite newer SSE chunk
        holdOutput = true;
        const staleFetch = panel.fetchSessionOutput('s1');
        emitOn(streamInstances.length - 1, 'chunk', JSON.stringify({
          seq: 5,
          command_id: 2,
          stream: 'stdout',
          text: 'live-newest',
          timestamp_ms: 5,
        }));
        holdOutput = false;
        resolveDelayedOutput(
          new Response(
            JSON.stringify({
              session_id: 's1',
              label: 'Tab 1',
              cwd: '/tmp/s1',
              running: false,
              chunks: [{ seq: 1, command_id: 1, stream: 'stdout', text: 'stale-old', timestamp_ms: 1 }],
              next_seq: 2,
              dropped_chunks: 0,
              total_bytes: 9,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await staleFetch;
        assert.ok(panel.el.textContent?.includes('live-newest'));
        assert.ok(!panel.el.textContent?.includes('stale-old'));

        // 2b. Stale fetchSessionOutput does not regress metadata (cwd/running) or chunks when SSE is newer
        holdOutput = true;
        const staleMetaFetch = panel.fetchSessionOutput('s1');
        emitOn(streamInstances.length - 1, 'status', JSON.stringify({
          session_id: 's1',
          label: 'Tab 1',
          cwd: '/tmp/newer-cwd',
          running: true,
          next_seq: 8,
        }));
        holdOutput = false;
        resolveDelayedOutput(
          new Response(
            JSON.stringify({
              session_id: 's1',
              label: 'Tab 1',
              cwd: '/tmp/stale-cwd',
              running: false,
              chunks: [{ seq: 1, command_id: 1, stream: 'stdout', text: 'stale-meta', timestamp_ms: 1 }],
              next_seq: 2,
              dropped_chunks: 0,
              total_bytes: 10,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await staleMetaFetch;
        assert.equal(panel.getActiveSession()?.cwd, '/tmp/newer-cwd');
        assert.equal(panel.getActiveSession()?.running, true);
        emitOn(streamInstances.length - 1, 'status', JSON.stringify({
          session_id: 's1',
          label: 'Tab 1',
          cwd: '/tmp/s1',
          running: false,
          next_seq: 8,
        }));

        // 2c. Non-finite SSE seq does not poison next_seq, and command chunks cap at MAX_WORKBENCH_COMMAND_CHARS
        emitOn(streamInstances.length - 1, 'chunk', JSON.stringify({
          seq: Number.NaN,
          command_id: 2,
          stream: 'stdout',
          text: 'nan-seq-safe',
          timestamp_ms: 6,
        }));
        assert.ok(Number.isFinite(panel.getActiveSession()?.next_seq));

        // 3. clearActiveTab prevents in-flight fetchSessionOutput from resurrecting output
        holdOutput = true;
        const clearedFetch = panel.fetchSessionOutput('s1');
        await panel.clearActiveTab();
        assert.equal(outputSignals[outputSignals.length - 1].aborted, true);
        holdOutput = false;
        resolveDelayedOutput(
          new Response(
            JSON.stringify({
              session_id: 's1',
              label: 'Tab 1',
              cwd: '/tmp/s1',
              running: false,
              chunks: [{ seq: 9, command_id: 2, stream: 'stdout', text: 'ghost', timestamp_ms: 9 }],
              next_seq: 10,
              dropped_chunks: 0,
              total_bytes: 5,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await clearedFetch;
        assert.ok(!panel.el.textContent?.includes('ghost'));

        // 4. killActiveCommand + subsequent runCommand race guard
        const run1 = panel.runCommand('sleep 5');
        await panel.killActiveCommand();
        assert.equal(execSignals[0].aborted, true);
        const run2 = panel.runCommand('sleep 6');
        assert.equal(execCount, 2);
        execResolvers[0].reject(new DOMException('Aborted', 'AbortError'));
        await run1;
        assert.equal(panel.el.querySelector<HTMLInputElement>('.tw-input')!.disabled, true);
        execResolvers[1].resolve(
          new Response(
            JSON.stringify({
              session_id: 's1',
              command_id: 2,
              command: 'sleep 6',
              cwd: '/tmp/s1',
              exit_code: 0,
              stdout: '',
              stderr: '',
              truncated: false,
              timed_out: false,
              cancelled: false,
              duration_ms: 1,
              next_seq: 12,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await run2;
        assert.equal(panel.el.querySelector<HTMLInputElement>('.tw-input')!.disabled, false);

        // 5. pausePolling aborts in-flight refresh without flipping Disabled/AbortError
        const slowRefresh = panel.refresh();
        panel.pausePolling();
        assert.equal(refreshSignals[refreshSignals.length - 1].aborted, true);
        await slowRefresh;
        assert.equal(panel.el.querySelector<HTMLInputElement>('.tw-input')!.disabled, false);

        // 6. HTTP 403 disables panel cleanly
        await panel.refresh();
        return403 = true;
        await panel.runCommand('whoami');
        assert.equal(pill.textContent, 'Disabled');
        assert.ok(panel.el.querySelector('.tw-banner')?.textContent?.includes('Local terminal disabled'));

        // 7. TerminalWorkbenchDrawer yields to IME Escape, activeElement inside PTY, and closes on normal Escape
        const drawer = new TerminalWorkbenchDrawer({ apiBase: 'http://127.0.0.1:8790', fetchImpl: fakeFetch });
        document.body.appendChild(drawer.el);
        drawer.open();
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
        assert.equal(drawer.isOpen(), true);
        // Active element inside .tw-pty protects against window-targeted Escape even when ev.target is outside PTY
        const ptyHost = drawer.panel.el.querySelector<HTMLElement>('.tw-pty')!;
        ptyHost.hidden = false;
        const ptyTextarea = document.createElement('textarea');
        ptyTextarea.className = 'xterm-helper-textarea';
        ptyHost.appendChild(ptyTextarea);
        ptyTextarea.focus();
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(drawer.isOpen(), true);
        ptyHost.hidden = true;
        ptyTextarea.remove();
        (document.body as HTMLElement).focus?.();
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(drawer.isOpen(), false);
        drawer.destroy();
      } finally {
        globalThis.setTimeout = prevSetTimeout;
        panel.destroy();
      }
    });
  });

  it('preserves concurrent createSession results, disables + New Tab while creating, caps optimistic commands, and handles >1 MiB burst SSE frames', async () => {
    await withDom(async ({ document }) => {
      const createSignals: AbortSignal[] = [];
      const createResolvers: Array<(r: Response) => void> = [];

      const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/terminal/sessions') && method === 'GET') {
          return new Response(
            JSON.stringify({
              enabled: true,
              requires_auth: false,
              loopback_bind: true,
              snippets: WORKBENCH_QUICK_SNIPPETS,
              sessions: [
                {
                  id: 'base-1',
                  label: 'Base Tab',
                  cwd: '/tmp/base',
                  activate_env: false,
                  running: false,
                  command_count: 0,
                  last_exit_code: 0,
                  buffered_bytes: 0,
                  next_seq: 1,
                  created_at_ms: 1,
                  updated_at_ms: 1,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/terminal/sessions') && method === 'POST') {
          if (init?.signal) createSignals.push(init.signal);
          return new Promise<Response>((resolve) => {
            createResolvers.push(resolve);
          });
        }
        if (url.endsWith('/output')) {
          return new Response(
            JSON.stringify({
              session_id: 'base-1',
              label: 'Base Tab',
              cwd: '/tmp/base',
              running: false,
              chunks: [],
              next_seq: 1,
              dropped_chunks: 0,
              total_bytes: 0,
              max_bytes: 524288,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/exec') && method === 'POST') {
          return new Response(
            JSON.stringify({
              session_id: 'base-1',
              command_id: 1,
              command: 'x'.repeat(MAX_WORKBENCH_COMMAND_CHARS),
              cwd: '/tmp/base',
              active_env: null,
              exit_code: 0,
              stdout: '',
              stderr: '',
              truncated: false,
              timed_out: false,
              cancelled: false,
              duration_ms: 1,
              next_seq: 2,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const panel = new TerminalWorkbenchPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
      });
      document.body.appendChild(panel.el);

      try {
        await panel.refresh();
        const newTabBtn = panel.el.querySelector<HTMLButtonElement>('[aria-label="Open new terminal tab"]')!;
        assert.equal(newTabBtn.disabled, false);

        // Overlapping createSession calls must NOT abort one another and must disable + New Tab while pending
        const p1 = panel.createSession('Tab A');
        assert.equal(newTabBtn.disabled, true);
        const p2 = panel.createSession('Tab B');
        assert.equal(createSignals.length, 2);
        assert.equal(createSignals[0].aborted, false);
        assert.equal(createSignals[1].aborted, false);

        const makeSess = (id: string, label: string) =>
          new Response(
            JSON.stringify({
              id,
              label,
              cwd: '/tmp',
              activate_env: true,
              running: false,
              command_count: 0,
              last_exit_code: null,
              buffered_bytes: 0,
              next_seq: 1,
              created_at_ms: 2,
              updated_at_ms: 2,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        createResolvers[0](makeSess('tab-a', 'Tab A'));
        const s1 = await p1;
        assert.equal(s1?.id, 'tab-a');
        // Still disabled while second createSession is pending
        assert.equal(newTabBtn.disabled, true);

        createResolvers[1](makeSess('tab-b', 'Tab B'));
        const s2 = await p2;
        assert.equal(s2?.id, 'tab-b');
        assert.equal(newTabBtn.disabled, false);
        assert.equal(panel.getActiveSessionCount(), 3);

        // Optimistic command chunk is capped at MAX_WORKBENCH_COMMAND_CHARS
        await panel.selectTab('base-1');
        await panel.runCommand('x'.repeat(MAX_WORKBENCH_COMMAND_CHARS + 500));
        const cmdChunk = panel.el.querySelector('.tw-chunk.tw-stream-command')?.textContent ?? '';
        assert.ok(cmdChunk.length <= MAX_WORKBENCH_COMMAND_CHARS);
      } finally {
        panel.destroy();
      }
    });

    // Valid >1 MiB burst read of newline-delimited SSE frames is drained without dropping
    const encoder = new TextEncoder();
    const framePayload = 'a'.repeat(1024);
    const frame = `event: chunk\ndata: ${framePayload}\n\n`;
    const burst = frame.repeat(1100); // > 1 MiB in a single chunk, each frame ~1 KiB
    const received: string[] = [];
    const burstFetch = (async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(burst));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }) as typeof fetch;
    const es = createAuthenticatedFetchEventSource(
      'http://127.0.0.1:8790/api/terminal/sessions/s1/stream',
      burstFetch,
      'http://127.0.0.1:8790',
    );
    await new Promise<void>((resolveDone) => {
      es.addEventListener('chunk', (ev) => {
        received.push(String((ev as MessageEvent).data));
      });
      es.addEventListener('error', () => {
        resolveDone();
      });
    });
    assert.equal(received.length, 1100);
    es.close();
  });

  it('aborts oversized unterminated SSE lines in createAuthenticatedFetchEventSource', async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const hugeFetch = (async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: ' + 'x'.repeat(1024 * 1024 + 64)));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }) as typeof fetch;

    const es = createAuthenticatedFetchEventSource(
      'http://127.0.0.1:8790/api/terminal/sessions/s1/stream',
      hugeFetch,
      'http://127.0.0.1:8790',
    );
    await new Promise<void>((resolveDone) => {
      es.addEventListener('error', () => {
        resolveDone();
      });
    });
    assert.equal(es.readyState, 2);
    assert.equal(cancelled, true);
    es.close();
  });
});
