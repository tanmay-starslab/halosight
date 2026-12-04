import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  OPT_IN_COMMAND_SNIPPET,
  TERMINAL_PRESETS,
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
});
