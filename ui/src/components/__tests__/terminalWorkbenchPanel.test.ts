import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  WORKBENCH_OPT_IN_SNIPPET,
  WORKBENCH_QUICK_SNIPPETS,
  buildCwdBreadcrumbs,
  navigateWorkbenchHistory,
  parseAnsiSegments,
  renderAnsiToHtml,
  stripAnsiPlainText,
} from '../TerminalWorkbenchPanel';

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
    assert.ok(code.includes('/cancel'));
    assert.ok(code.includes('/clear'));
    assert.ok(code.includes('DELETE'));

    const agentCode = readSrc('components/AgentDashboardModal.ts');
    assert.ok(agentCode.includes('TerminalWorkbenchPanel'));
    assert.ok(agentCode.includes('TerminalWorkbenchDrawer'));
    assert.ok(agentCode.includes("case 'terminal':"));
    assert.ok(agentCode.includes('toggleFloatingTerminal'));
    assert.ok(code.includes('syncPolling'), 'must poll running sessions discovered via refresh()');
    assert.ok(code.includes('pausePolling'), 'must pause polling when drawer closes or panel destroys');
  });
});
