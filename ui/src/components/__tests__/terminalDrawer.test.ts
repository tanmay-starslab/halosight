import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { ModalManager } from '../../state/modalManager';
import {
  MAX_TERMINAL_DRAWER_ENTRIES,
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
    assert.ok(readSrc('lib/shortcutKeys.ts').includes("e.code === 'Backquote'"), 'Ctrl+` must match the physical key');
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
});
