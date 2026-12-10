import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { AgentDashboardModal } from '../AgentDashboardModal';
import { FloatingWindowManager } from '../FloatingWindowManager';
import { TerminalWorkbenchDrawer, TerminalWorkbenchPanel } from '../TerminalWorkbenchPanel';
import { ModalFocusTrap } from '../../lib/modalFocusTrap';
import { buildPtySocketUrl, routeShellTab } from '../../lib/ptyTerminal';
import { isPtyShellTarget, isTerminalShortcutTarget, primaryShortcutAction } from '../../lib/shortcutKeys';
import { canInstallBackend, installBackendPackage, installFailureLine } from '../../lib/backendInstall';

describe('PTY shell socket URL', () => {
  it('derives ws/wss from the API base or the page origin and adds the token only when set', () => {
    const loc = { protocol: 'http:', host: 'localhost:8790' };
    assert.equal(
      buildPtySocketUrl('http://127.0.0.1:8790', 80, 24, 'tok en', loc),
      'ws://127.0.0.1:8790/api/terminal/pty?cols=80&rows=24&token=tok+en',
    );
    assert.equal(
      buildPtySocketUrl('https://host.example/', 100, 30, '', loc),
      'wss://host.example/api/terminal/pty?cols=100&rows=30',
    );
    assert.equal(buildPtySocketUrl('', 80, 24, '', loc), 'ws://localhost:8790/api/terminal/pty?cols=80&rows=24');
    assert.equal(
      buildPtySocketUrl('', 80, 24, '', { protocol: 'https:', host: 'a.b' }),
      'wss://a.b/api/terminal/pty?cols=80&rows=24',
    );
  });
});

describe('PTY shell Tab key', () => {
  const host = { contains: (n: unknown) => n === 'inside' } as unknown as HTMLElement;
  const key = (init: Partial<KeyboardEvent>) => {
    const ev = { key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, target: 'inside', prevented: 0, stopped: 0 };
    Object.assign(ev, init);
    return Object.assign(ev, {
      preventDefault: () => (ev.prevented += 1),
      stopImmediatePropagation: () => (ev.stopped += 1),
    });
  };
  it('sends plain Tab to the shell before focus traps see it, and leaves Shift+Tab and outside keys alone', () => {
    const sent: string[] = [];
    const tab = key({});
    assert.equal(routeShellTab(tab as unknown as KeyboardEvent, host, (d) => sent.push(d)), true);
    assert.deepEqual(sent, ['\t']);
    assert.equal(tab.prevented, 1);
    assert.equal(tab.stopped, 1);
    for (const init of [{ shiftKey: true }, { target: 'outside' as unknown as EventTarget }, { key: 'a' }, { ctrlKey: true }]) {
      const ev = key(init);
      assert.equal(routeShellTab(ev as unknown as KeyboardEvent, host, (d) => sent.push(d)), false);
      assert.equal(ev.prevented + ev.stopped, 0);
    }
    assert.deepEqual(sent, ['\t']);
  });
});

describe('Backends manager install', () => {
  const ndjsonResponse = (chunks: string[]) =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch));
          c.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
    );

  it('sends only the backend id and follows log lines split across chunks', async () => {
    let sentBody = '';
    let sentUrl = '';
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sentUrl = String(input);
      sentBody = String(init?.body);
      return ndjsonResponse([
        '{"t":"log","line":"Collecting ',
        'yt"}\n{"t":"log","line":"Successfully installed yt"}\n{"t":"do',
        'ne","ok":true,"code":0,"error":null}\n',
      ]);
    }) as typeof fetch;
    const lines: string[] = [];
    const res = await installBackendPackage('yt', (l) => lines.push(l), {
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: fakeFetch,
    });
    assert.equal(sentUrl, 'http://127.0.0.1:8790/api/backends/install');
    assert.deepEqual(JSON.parse(sentBody), { id: 'yt' });
    assert.deepEqual(lines, ['Collecting yt', 'Successfully installed yt']);
    assert.deepEqual(res, { ok: true, code: 0, error: null });
  });

  it('reports the server refusal and a stream that ends without a result', async () => {
    const refused = (async () =>
      new Response(JSON.stringify({ error: 'Another install is running.' }), { status: 409 })) as typeof fetch;
    const r1 = await installBackendPackage('yt', () => {}, { apiBase: '', fetchImpl: refused });
    assert.deepEqual(r1, { ok: false, code: null, error: 'Another install is running.' });

    const cut = (async () => ndjsonResponse(['{"t":"log","line":"Building wheel"}\n'])) as typeof fetch;
    const r2 = await installBackendPackage('yt', () => {}, { apiBase: '', fetchImpl: cut });
    assert.equal(r2.ok, false);
    assert.match(r2.error ?? '', /ended early/);
  });

  it('keeps pip\'s own refusal line when pip exits non-zero without a server error', () => {
    const refusal = 'ERROR: Could not find an activated virtualenv (required).';
    assert.equal(installFailureLine({ ok: false, code: 3, error: null }, refusal), refusal);
    assert.equal(installFailureLine({ ok: false, code: null, error: 'pip timed out after 1200 s' }, refusal), 'pip timed out after 1200 s');
    assert.equal(installFailureLine({ ok: false, code: 1, error: null }, null), 'pip exited with code 1');
  });

  it('offers Install only for missing Python packages with a pip catalog entry', () => {
    assert.equal(canInstallBackend({ installed: false, kind: 'python', install_cmd: 'pip install yt' }), true);
    assert.equal(canInstallBackend({ installed: true, kind: 'python', install_cmd: 'pip install yt' }), false);
    assert.equal(
      canInstallBackend({ installed: false, kind: 'binary', install_cmd: 'mamba install -c conda-forge cloudy' }),
      false,
    );
    assert.equal(
      canInstallBackend({ installed: false, kind: 'python', install_cmd: 'No pip package: build RASCAS from source' }),
      false,
    );
  });
});

describe('Terminal workbench shell mode', () => {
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
      add: (...c: string[]) => c.forEach((x) => this.classList.set.add(x)),
      remove: (...c: string[]) => c.forEach((x) => this.classList.set.delete(x)),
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

  it('swaps the command log for the shell, closes on exit, and disposes on destroy', async () => {
    const prevDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = { createElement: (tag: string) => new MiniEl(tag) };
    try {
      const fakeFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/terminal/sessions')) {
          return new Response(
            JSON.stringify({ enabled: true, requires_auth: false, loopback_bind: true, sessions: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      let opened = 0;
      let disposed = 0;
      let exitCb: ((m: string) => void) | undefined;
      let hostSeen: unknown = null;
      const notes: string[] = [];
      const panel = new TerminalWorkbenchPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
        eventSourceFactory: () => ({ addEventListener() {}, close() {} }),
        onNotify: (t) => notes.push(t),
        ptyOpener: async (host, o) => {
          opened += 1;
          hostSeen = host;
          exitCb = o?.onExit;
          return { focus() {}, dispose: () => (disposed += 1) };
        },
      });
      const root = panel.el as unknown as MiniEl;
      const find = (cls: string) => root.children.find((c) => c.className.split(' ').includes(cls))!;
      const shellBtn = find('tw-topbar').children[0].children.find((c) => c.textContent === 'Shell')!;

      // Disabled server: the Shell button is disabled and toggling does nothing.
      assert.equal(await panel.toggleShell(), false);
      assert.equal(opened, 0);

      await panel.refresh({ autoCreateIfEmpty: false });
      assert.equal(shellBtn.disabled, false);
      assert.equal(await panel.toggleShell(), true);
      assert.equal(opened, 1);
      assert.equal(hostSeen, find('tw-pty'));
      assert.equal(find('tw-pty').hidden, false);
      assert.equal(find('tw-output').hidden, true);
      assert.equal(find('tw-input-row').hidden, true);
      assert.equal(shellBtn.getAttribute('aria-pressed'), 'true');
      // Command-tab controls do not apply to the shell, so they are greyed out.
      const newTabBtn = find('tw-topbar').children[0].children.find((c) => c.textContent === '+ New Tab')!;
      assert.equal(newTabBtn.disabled, true);
      const tabList = find('tw-topbar').children[0].children.find((c) => c.className === 'tw-tablist')! as MiniEl & { inert?: boolean };
      assert.equal(tabList.inert, true);

      // The shell exiting on the server returns to the command log.
      exitCb?.('Shell closed');
      assert.equal(disposed, 1);
      assert.equal(panel.isShellOpen(), false);
      assert.equal(find('tw-output').hidden, false);
      assert.deepEqual(notes, ['Shell closed']);
      assert.equal(newTabBtn.disabled, false);
      assert.equal(tabList.inert, false);

      // Reopen, then destroy disposes the live shell.
      assert.equal(await panel.toggleShell(), true);
      panel.destroy();
      assert.equal(disposed, 2);
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });

  it('shields Escape from ModalFocusTrap, AgentDashboardModal, FloatingWindowManager, and TerminalWorkbenchDrawer while PTY shell is active', async () => {
    await withDom(async ({ document }) => {
      const mgr = new FloatingWindowManager({
        broadcastChannelFactory: () => null,
        getViewport: () => ({ width: 1280, height: 800, topInset: 48, bottomInset: 56, sideInset: 12 }),
        syncStore: false,
      });

      const fakeFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/terminal/sessions')) {
          return new Response(
            JSON.stringify({ enabled: true, requires_auth: false, loopback_bind: true, sessions: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true, templates: [], dags: [], tasks: [], workers: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      let ptyDisposed = 0;
      const mountFakeXterm = (host: HTMLElement) => {
        const xterm = document.createElement('div');
        xterm.className = 'xterm';
        const textarea = document.createElement('textarea');
        textarea.className = 'xterm-helper-textarea';
        xterm.appendChild(textarea);
        host.appendChild(xterm);
        return {
          textarea,
          handle: {
            focus: () => textarea.focus(),
            dispose: () => {
              ptyDisposed += 1;
              xterm.remove();
            },
          },
        };
      };

      // 1. AgentDashboardModal + ModalFocusTrap(onEscape) must NOT close on Escape inside PTY shell
      const modal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
        floatingWindowManager: mgr,
      });
      document.body.appendChild(modal.el);
      modal.open('terminal');
      const termPanel = modal.getTerminalPanel()!;
      await termPanel.refresh({ autoCreateIfEmpty: false });
      const ptyHost = termPanel.el.querySelector<HTMLElement>('.tw-pty')!;
      const fakeXterm1 = mountFakeXterm(ptyHost);
      ptyHost.hidden = false;
      fakeXterm1.textarea.focus();

      let trapEscaped = 0;
      const extraTrap = new ModalFocusTrap(modal.el, {
        onEscape: () => {
          trapEscaped += 1;
        },
      });
      extraTrap.activate({ focusFirst: false });

      fakeXterm1.textarea.dispatchEvent(
        new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      assert.equal(modal.isOpen(), true, 'Escape inside PTY shell must not close AgentDashboardModal');
      assert.equal(trapEscaped, 0, 'Escape inside PTY shell must not trigger ModalFocusTrap onEscape');
      assert.equal(isPtyShellTarget(fakeXterm1.textarea), true);
      assert.equal(isTerminalShortcutTarget(fakeXterm1.textarea), true);
      assert.equal(
        primaryShortcutAction(
          { key: 'k', code: 'KeyK', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
          { mac: false, editable: true, cgm: true, terminal: isTerminalShortcutTarget(fakeXterm1.textarea) },
        ),
        null,
      );
      extraTrap.destroy();

      // 2. FloatingWindowManager must NOT close floated TerminalWorkbenchPanel on Escape inside PTY shell
      termPanel.toggleFloatWindow();
      assert.equal(termPanel.isFloated(), true);
      fakeXterm1.textarea.dispatchEvent(
        new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      assert.ok(mgr.getWindow('terminal-workbench'), 'Escape inside floated PTY shell must not close floating window');

      // 3. TerminalWorkbenchDrawer drops ModalFocusTrap (aria-modal="false") and shields Escape during PTY shell
      const drawer = new TerminalWorkbenchDrawer({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: fakeFetch,
      });
      document.body.appendChild(drawer.el);
      assert.equal(drawer.el.getAttribute('aria-modal'), 'false');
      drawer.open();
      await drawer.panel.refresh({ autoCreateIfEmpty: false });

      // Tab must NOT be trapped inside aria-modal="false" drawer
      const tabEv = new globalThis.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      drawer.el.dispatchEvent(tabEv);
      assert.equal(tabEv.defaultPrevented, false, 'aria-modal="false" TerminalWorkbenchDrawer must not trap Tab');

      const drawerPtyHost = drawer.panel.el.querySelector<HTMLElement>('.tw-pty')!;
      const fakeXterm2 = mountFakeXterm(drawerPtyHost);
      drawerPtyHost.hidden = false;
      fakeXterm2.textarea.dispatchEvent(
        new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      assert.equal(drawer.isOpen(), true, 'Escape inside drawer PTY shell must not close TerminalWorkbenchDrawer');

      // Closing drawer normally works and cleans up open state
      drawer.close();
      assert.equal(drawer.isOpen(), false);
      assert.equal(ptyDisposed, 0);

      drawer.destroy();
      modal.destroy();
      mgr.dispose();
    });
  });
});
