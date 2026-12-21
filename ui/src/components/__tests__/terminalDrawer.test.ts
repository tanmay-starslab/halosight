import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { primaryShortcutAction } from '../../lib/shortcutKeys';
import { ModalManager } from '../../state/modalManager';
import {
  MAX_TERMINAL_DRAWER_ENTRIES,
  MAX_TERMINAL_DRAWER_TOTAL_CHARS,
  MAX_TERMINAL_ENTRY_OUTPUT_CHARS,
  OPT_IN_COMMAND_SNIPPET,
  TERMINAL_PRESETS,
  TerminalDrawer,
  buildTerminalArtifactPayload,
  navigateCommandHistory,
} from '../TerminalDrawer';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('TerminalDrawer (Phase B Opt-In Local Terminal)', () => {
  it('exposes the three required quick presets', () => {
    assert.deepEqual(
      TERMINAL_PRESETS.map((p) => p.command),
      ['cgs --help', 'python3 --version', 'squeue -u $USER'],
    );
    assert.ok(OPT_IN_COMMAND_SNIPPET.includes('CGS_ENABLE_LOCAL_TERMINAL=1'));
  });

  it('navigates command history cleanly with ArrowUp and ArrowDown', () => {
    const hist = ['cgs --help', 'python3 --version', 'squeue -u $USER'];

    // First ArrowUp recalls most recent and saves live draft
    const s1 = navigateCommandHistory(hist, -1, 'up', 'partial cmd', '');
    assert.equal(s1.cursor, 0);
    assert.equal(s1.value, 'squeue -u $USER');
    assert.equal(s1.draft, 'partial cmd');

    // Second ArrowUp recalls middle command
    const s2 = navigateCommandHistory(hist, s1.cursor, 'up', s1.value, s1.draft);
    assert.equal(s2.cursor, 1);
    assert.equal(s2.value, 'python3 --version');

    // Third ArrowUp recalls oldest command and clamps at oldest
    const s3 = navigateCommandHistory(hist, s2.cursor, 'up', s2.value, s2.draft);
    assert.equal(s3.cursor, 2);
    assert.equal(s3.value, 'cgs --help');

    const s4 = navigateCommandHistory(hist, s3.cursor, 'up', s3.value, s3.draft);
    assert.equal(s4.cursor, 2);
    assert.equal(s4.value, 'cgs --help');

    // ArrowDown walks back forward and restores saved draft
    const d1 = navigateCommandHistory(hist, s4.cursor, 'down', s4.value, s4.draft);
    assert.equal(d1.cursor, 1);
    assert.equal(d1.value, 'python3 --version');

    const d2 = navigateCommandHistory(hist, d1.cursor, 'down', d1.value, d1.draft);
    assert.equal(d2.cursor, 0);
    assert.equal(d2.value, 'squeue -u $USER');

    const d3 = navigateCommandHistory(hist, d2.cursor, 'down', d2.value, d2.draft);
    assert.equal(d3.cursor, -1);
    assert.equal(d3.value, 'partial cmd');
  });

  it('builds a clean POST /api/ai/artifacts payload from terminal output', () => {
    const payload = buildTerminalArtifactPayload({
      id: 'term-1',
      command: 'python3 --version',
      cwd: '/tmp/work',
      exit_code: 0,
      stdout: 'Python 3.11.8\n',
      stderr: '',
      truncated: false,
      timed_out: false,
      duration_ms: 14,
    });

    assert.equal(payload.name, 'terminal-python3-version.txt');
    assert.equal(payload.format, 'text');
    assert.ok(payload.summary.includes('python3 --version'));
    assert.ok(payload.summary.includes('exit 0'));
    assert.ok(payload.content.includes('Python 3.11.8'));
  });

  it('obeys owner UI rules: zero dot separators, zero emoji, WCAG ARIA, and zero new top-header buttons', () => {
    const code = readSrc('components/TerminalDrawer.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middot separators');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet separators');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('role', 'log')"));
    assert.ok(code.includes('ArrowUp') && code.includes('ArrowDown'));
    assert.ok(code.includes('Escape'));
    assert.ok(code.includes('/api/terminal/status'));
    assert.ok(code.includes('/api/terminal/exec'));
    assert.ok(code.includes('/api/ai/artifacts'));

    const header = readSrc('components/TopHeader.ts');
    assert.ok(!header.includes('Local Terminal'), 'must not add a new TopHeader button');
    assert.ok(!header.includes('terminal-drawer'), 'must not add a new TopHeader button');
  });

  it('is reachable via Ctrl+`, CommandPalette, and LabsHubModal', () => {
    const main = readSrc('main.ts');
    const palette = readSrc('components/CommandPalette.ts');
    const hub = readSrc('data/labsHubCatalog.ts');

    assert.ok(main.includes("case 'terminal':"), 'main.ts must wire Ctrl+` shortcut');
    assert.ok(readSrc('lib/shortcutKeys.ts').includes("'Backquote'"), 'Ctrl+` must match the physical key');
    assert.equal(
      primaryShortcutAction(
        { key: '§', code: 'Backquote', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false },
        { mac: false, editable: false, terminal: false, cgm: false },
      ),
      'terminal',
      'Ctrl+` must match the physical Backquote key across keyboard layouts',
    );
    assert.ok(main.includes('toggleTerminalDrawer'), 'main.ts must define toggleTerminalDrawer');
    assert.ok(palette.includes("'Local Terminal'"), 'CommandPalette must expose Local Terminal');
    assert.ok(hub.includes("title: 'Local Terminal'"), 'LabsHubModal must expose Local Terminal');
  });

  it('guards in-flight auto-save and manual save against duplicate POSTs and post-destroy updates', () => {
    const code = readSrc('components/TerminalDrawer.ts');
    assert.ok(code.includes('private savingEntryIds = new Set<string>()'));
    assert.ok(code.includes('private destroyed = false'));
    assert.ok(code.includes('this.savingEntryIds.has(entry.id)'));
    assert.ok(code.includes('if (this.destroyed) return;'));
  });

  it('integrates with happy-dom + ModalManager, caps entries, updates log incrementally, and resets openState on destroy', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      let execCounter = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/terminal/status')) {
          return new Response(
            JSON.stringify({
              enabled: true,
              shell: '/bin/sh',
              cwd: '/tmp/work',
              requires_auth: false,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/terminal/exec')) {
          execCounter += 1;
          const body = JSON.parse(String(init?.body ?? '{}')) as { command: string };
          return new Response(
            JSON.stringify({
              command: body.command,
              cwd: '/tmp/work',
              exit_code: 0,
              stdout: `out-${execCounter}\n`,
              stderr: '',
              truncated: false,
              timed_out: false,
              duration_ms: 5,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/ai/artifacts')) {
          return new Response(
            JSON.stringify({ artifact: { name: 'terminal-cmd.txt', version: 1 } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const openerBtn = document.createElement('button');
      openerBtn.textContent = 'Open Terminal';
      document.body.appendChild(openerBtn);
      openerBtn.focus();

      const modalManager = new ModalManager();
      const drawer = new TerminalDrawer({
        apiBase: 'http://127.0.0.1:8790',
        restoreFocusOnClose: false,
        onClose: () => {
          modalManager.close('terminalDrawer', { silent: true });
        },
      });
      document.body.appendChild(drawer.el);

      const unregister = modalManager.register({
        id: 'terminalDrawer',
        el: drawer.el,
        isOpen: () => drawer.isOpen(),
        close: (opts) => drawer.close(opts),
      });

      try {
        assert.equal(drawer.el.getAttribute('aria-modal'), 'true');
        modalManager.open('terminalDrawer', () => drawer.open());
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(drawer.isOpen(), true);
        assert.equal(modalManager.shouldSuppressGlobalShortcuts(), true);

        await drawer.runCommand('echo first');
        const firstCard = drawer.el.querySelector('.terminal-entry[data-entry-id="term-1"]');
        assert.ok(firstCard, 'first entry card must be mounted');

        // Saving artifact updates button in place without rebuilding the entry card DOM node.
        const saveBtn = firstCard.querySelector<HTMLButtonElement>('[data-save-artifact="term-1"]')!;
        await drawer.saveAsArtifact(
          {
            id: 'term-1',
            command: 'echo first',
            cwd: '/tmp/work',
            exit_code: 0,
            stdout: 'out-1\n',
            stderr: '',
            truncated: false,
            timed_out: false,
            duration_ms: 5,
          },
          saveBtn,
        );
        await drawer.runCommand('echo second');
        assert.equal(
          drawer.el.querySelector('.terminal-entry[data-entry-id="term-1"]'),
          firstCard,
          'existing entry card DOM node must be preserved on subsequent commands',
        );

        // Escape inside drawer routes through onClose -> ModalManager without leaving stale stack entry.
        drawer.el.dispatchEvent(
          new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        assert.equal(drawer.isOpen(), false);
        assert.equal(modalManager.shouldSuppressGlobalShortcuts(), false);
        assert.equal(modalManager.dismissTopOnEscape(), false);

        // Reopen and verify entry cap at MAX_TERMINAL_DRAWER_ENTRIES.
        modalManager.open('terminalDrawer', () => drawer.open());
        for (let i = 0; i < MAX_TERMINAL_DRAWER_ENTRIES + 5; i += 1) {
          await drawer.runCommand(`echo cap-${i}`);
        }
        const cards = drawer.el.querySelectorAll('.terminal-entry');
        assert.equal(cards.length, MAX_TERMINAL_DRAWER_ENTRIES);

        // destroy() while open resets openState to false.
        drawer.destroy();
        assert.equal(drawer.isOpen(), false);
      } finally {
        unregister();
        drawer.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('caps per-entry output, total buffered chars, and renders malicious payloads XSS-safely in happy-dom', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      const xssPayload = '<img src=x onerror="window.__tdXss=1"><script>window.__tdXss=2</script>';
      let mode: 'disabled-xss' | 'enabled-xss' | 'huge-single' | 'huge-total' = 'disabled-xss';
      let chunkIdx = 0;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/terminal/status')) {
          if (mode === 'disabled-xss') {
            return new Response(
              JSON.stringify({
                enabled: false,
                shell: `/bin/sh${xssPayload}`,
                cwd: `/tmp/${xssPayload}`,
                requires_auth: false,
                disabled_reason: `Reason ${xssPayload}`,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              enabled: true,
              shell: `/bin/sh${xssPayload}`,
              cwd: `/tmp/${xssPayload}`,
              requires_auth: false,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/terminal/exec')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { command: string };
          if (mode === 'enabled-xss') {
            return new Response(
              JSON.stringify({
                command: body.command,
                cwd: '/tmp',
                exit_code: 1,
                stdout: xssPayload,
                stderr: xssPayload,
                truncated: false,
                timed_out: false,
                duration_ms: 2,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (mode === 'huge-single') {
            // Place a surrogate pair right across MAX_TERMINAL_ENTRY_OUTPUT_CHARS.
            const bigOut = 'a'.repeat(MAX_TERMINAL_ENTRY_OUTPUT_CHARS - 1) + '\uD83D\uDE80' + 'z'.repeat(200);
            return new Response(
              JSON.stringify({
                command: body.command,
                cwd: '/tmp',
                exit_code: 0,
                stdout: bigOut,
                stderr: '',
                truncated: false,
                timed_out: false,
                duration_ms: 9,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          chunkIdx += 1;
          return new Response(
            JSON.stringify({
              command: body.command,
              cwd: '/tmp',
              exit_code: 0,
              stdout: String(chunkIdx).repeat(1) + 'x'.repeat(MAX_TERMINAL_ENTRY_OUTPUT_CHARS - 1),
              stderr: '',
              truncated: false,
              timed_out: false,
              duration_ms: 4,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const drawer = new TerminalDrawer({ apiBase: 'http://127.0.0.1:8790' });
      document.body.appendChild(drawer.el);

      try {
        await drawer.refreshStatus();
        assert.equal(drawer.el.querySelectorAll('script, img').length, 0);
        assert.ok(drawer.el.textContent?.includes(xssPayload));

        mode = 'enabled-xss';
        await drawer.refreshStatus();
        await drawer.runCommand(`echo ${xssPayload}`);
        assert.equal(drawer.el.querySelectorAll('script, img').length, 0);
        assert.equal(
          drawer.el.querySelector('.terminal-stdout')?.textContent,
          xssPayload,
        );
        assert.equal(
          drawer.el.querySelector('.terminal-stderr')?.textContent,
          xssPayload,
        );
        assert.equal(
          drawer.el.querySelector('.terminal-entry-cmd')?.textContent,
          `$ echo ${xssPayload}`,
        );

        mode = 'huge-single';
        await drawer.runCommand('cat huge');
        const hugeCard = drawer.el.querySelector('.terminal-entry[data-entry-id="term-2"]')!;
        const hugeOut = hugeCard.querySelector('.terminal-stdout')?.textContent ?? '';
        assert.equal(hugeOut.length, MAX_TERMINAL_ENTRY_OUTPUT_CHARS - 1);
        const lastCode = hugeOut.charCodeAt(hugeOut.length - 1);
        assert.ok(!(lastCode >= 0xd800 && lastCode <= 0xdbff), 'must not end with lone high surrogate');
        assert.ok(hugeCard.textContent?.includes('Truncated 512 KiB'));

        mode = 'huge-total';
        for (let i = 0; i < 6; i += 1) {
          await drawer.runCommand(`echo big-${i}`);
        }
        const totalRendered = Array.from(drawer.el.querySelectorAll('.terminal-stdout'))
          .reduce((sum, el) => sum + (el.textContent?.length ?? 0), 0);
        assert.ok(
          totalRendered <= MAX_TERMINAL_DRAWER_TOTAL_CHARS,
          `total rendered chars ${totalRendered} must stay <= ${MAX_TERMINAL_DRAWER_TOTAL_CHARS}`,
        );
        const cards = drawer.el.querySelectorAll('.terminal-entry');
        assert.ok(cards.length >= 1 && cards.length <= 4);
      } finally {
        drawer.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('aborts pending requests on close, prevents stale exec races, cleans resize cursor lock, and recovers from status errors', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      let statusResp: () => Promise<Response> = async () =>
        new Response(
          JSON.stringify({ enabled: true, shell: '/bin/sh', cwd: '/tmp', requires_auth: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );

      const execSignals: AbortSignal[] = [];
      const execResolvers: Array<{ resolve: (r: Response) => void; reject: (e: unknown) => void }> = [];
      const artifactSignals: AbortSignal[] = [];
      let rejectArtifact!: (e: unknown) => void;

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/terminal/status')) {
          return statusResp();
        }
        if (url.endsWith('/api/terminal/exec')) {
          if (init?.signal) execSignals.push(init.signal);
          return new Promise<Response>((resolve, reject) => {
            execResolvers.push({ resolve, reject });
          });
        }
        if (url.endsWith('/api/ai/artifacts')) {
          if (init?.signal) artifactSignals.push(init.signal);
          return new Promise<Response>((_resolve, reject) => {
            rejectArtifact = reject;
          });
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      }) as typeof fetch;

      const notifications: string[] = [];
      const drawer = new TerminalDrawer({
        apiBase: 'http://127.0.0.1:8790',
        onNotify: (msg) => notifications.push(msg),
      });
      document.body.appendChild(drawer.el);

      try {
        // Status error recovery: 500 -> network error -> 200 enabled -> 403 disabled
        statusResp = async () => new Response('boom', { status: 500 });
        await drawer.refreshStatus();
        const pill = drawer.el.querySelector<HTMLElement>('.terminal-status-pill')!;
        assert.equal(pill.textContent, 'Error');
        assert.ok(drawer.el.querySelector('.terminal-optin-banner')?.textContent?.includes('HTTP 500'));

        statusResp = async () => {
          throw new Error('offline');
        };
        await drawer.refreshStatus();
        assert.equal(pill.textContent, 'Error');
        assert.ok(drawer.el.querySelector('.terminal-optin-banner')?.textContent?.includes('offline'));

        statusResp = async () =>
          new Response(
            JSON.stringify({ enabled: true, shell: '/bin/sh', cwd: '/tmp', requires_auth: false }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        drawer.open();
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(pill.textContent, 'Enabled');
        assert.equal(drawer.el.querySelector<HTMLElement>('.terminal-optin-banner')!.hidden, true);

        // Abort pending exec on close, reset Running immediately, and prevent stale finally clobbering new exec
        const runBtn = drawer.el.querySelector<HTMLButtonElement>('.terminal-btn-primary')!;
        const inputEl = drawer.el.querySelector<HTMLInputElement>('.terminal-input')!;
        const cmd1 = drawer.runCommand('sleep 10');
        assert.equal(execSignals.length, 1);
        assert.equal(execSignals[0].aborted, false);
        assert.equal(runBtn.textContent, 'Running...');

        drawer.close();
        assert.equal(execSignals[0].aborted, true);
        assert.equal(runBtn.textContent, 'Run');

        drawer.open();
        await new Promise((r) => setTimeout(r, 10));
        const cmd2 = drawer.runCommand('echo fresh');
        assert.equal(execSignals.length, 2);
        assert.equal(runBtn.textContent, 'Running...');
        assert.equal(inputEl.disabled, true);

        // Settle aborted cmd1 AFTER cmd2 started: cmd2 must remain running.
        execResolvers[0].reject(new DOMException('Aborted', 'AbortError'));
        await cmd1;
        assert.equal(runBtn.textContent, 'Running...');
        assert.equal(inputEl.disabled, true);

        execResolvers[1].resolve(
          new Response(
            JSON.stringify({
              command: 'echo fresh',
              cwd: '/tmp',
              exit_code: 0,
              stdout: 'fresh-out\n',
              stderr: '',
              truncated: false,
              timed_out: false,
              duration_ms: 3,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await cmd2;
        assert.equal(runBtn.textContent, 'Run');
        assert.equal(inputEl.disabled, false);
        assert.equal(drawer.el.querySelector('.terminal-stdout')?.textContent, 'fresh-out\n');

        // Abort pending saveAsArtifact on close and reset button state without error toast
        const saveBtn = drawer.el.querySelector<HTMLButtonElement>('[data-save-artifact]')!;
        const savePromise = drawer.saveAsArtifact(
          {
            id: 'term-2',
            command: 'echo fresh',
            cwd: '/tmp',
            exit_code: 0,
            stdout: 'fresh-out\n',
            stderr: '',
            truncated: false,
            timed_out: false,
            duration_ms: 3,
          },
          saveBtn,
        );
        assert.equal(saveBtn.textContent, 'Saving...');
        assert.equal(artifactSignals[0].aborted, false);
        drawer.close();
        assert.equal(artifactSignals[0].aborted, true);
        rejectArtifact(new DOMException('Aborted', 'AbortError'));
        await savePromise;
        assert.equal(saveBtn.textContent, 'Save as Artifact');
        assert.equal(saveBtn.disabled, false);
        assert.equal(notifications.length, 0);

        // HTTP 403 disables previously enabled drawer
        statusResp = async () =>
          new Response(JSON.stringify({ error: 'Forbidden' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          });
        await drawer.refreshStatus();
        assert.equal(pill.textContent, 'Disabled');
        assert.equal(inputEl.disabled, true);

        // JSON null responses in refreshStatus & runCommand are handled safely, and 403 exec clears statusError
        statusResp = async () =>
          new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } });
        await drawer.refreshStatus();
        assert.equal(pill.textContent, 'Error');
        assert.ok(drawer.el.querySelector('.terminal-optin-banner')?.textContent?.includes('invalid JSON'));

        // Re-enable via valid status while keeping a simulated statusError, then 403 exec clears banner error
        statusResp = async () => new Response('boom', { status: 500 });
        await drawer.refreshStatus();
        assert.equal(pill.textContent, 'Error');
        statusResp = async () =>
          new Response(
            JSON.stringify({ enabled: true, shell: '/bin/sh', cwd: '/tmp', requires_auth: false }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        await drawer.refreshStatus();
        const errRun = drawer.runCommand('echo will-403');
        execResolvers[2].resolve(
          new Response('null', { status: 403, headers: { 'Content-Type': 'application/json' } }),
        );
        await errRun;
        assert.equal(pill.textContent, 'Disabled');
        assert.ok(!drawer.el.querySelector('.terminal-optin-banner')?.textContent?.includes('HTTP 500'));

        // Resize drag cursor lock and window listener cleanup on blur/close
        const handle = drawer.el.querySelector<HTMLElement>('.terminal-drawer-resize-handle')!;
        handle.dispatchEvent(new window.MouseEvent('pointerdown', { button: 0, clientY: 500, bubbles: true }) as unknown as Event);
        assert.equal(handle.classList.contains('is-resizing'), true);
        window.dispatchEvent(new window.Event('blur'));
        assert.equal(handle.classList.contains('is-resizing'), false);
        assert.equal(document.documentElement.getAttribute('data-cursor-lock'), null);

        handle.dispatchEvent(new window.MouseEvent('pointerdown', { button: 0, clientY: 500, bubbles: true }) as unknown as Event);
        assert.equal(handle.classList.contains('is-resizing'), true);
        drawer.close();
        assert.equal(handle.classList.contains('is-resizing'), false);
        assert.equal(document.documentElement.getAttribute('data-cursor-lock'), null);

        // open() after destroy() is a no-op
        drawer.destroy();
        drawer.open();
        assert.equal(drawer.isOpen(), false);
      } finally {
        drawer.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });
});
