import assert from 'node:assert/strict';
import { it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { PerfHud } from '../PerfHud';
import { StatusBar } from '../StatusBar';
import { TopHeader } from '../TopHeader';
import { PopoutToolbar, WorkspaceBar } from '../WorkspaceBar';
import { getDefaultSettings } from '../../state/settings';
import { DEFAULT_SPLIT_RATIO, MIN_SPLIT_RATIO } from '../SplitPane';
import { tooltipSlots } from '../../lib/unifiedTooltip';

const headerActions = { onRecenter() {}, onExportCsv() {}, onSavePng() {}, onToggleHandsFree() {} };

it('header right side stays small and drops retired controls', async () => {
  await withDom(({ document }) => {
    const header = new TopHeader(headerActions);
    document.body.appendChild(header.el);
    try {
      const right = header.el.querySelector('.header-right')!;
      const controls = right.querySelectorAll('button, a').length;
      assert.ok(controls <= 11, `header-right has ${controls} controls`);
      for (const gone of ['open-disk-ism', 'github-btn', 'toggle-sound', 'open-update', 'open-help', 'toggle-notebook']) {
        assert.equal(right.querySelector(`[data-cmd="${gone}"], #${gone}, [data-slot="${gone}"]`), null, gone);
      }
    } finally {
      header.destroy();
    }
  });
});

it('labs button is a plain Labs command with no legacy dropdown or stale counts', async () => {
  await withDom(({ document }) => {
    const header = new TopHeader(headerActions);
    document.body.appendChild(header.el);
    try {
      const labs = header.el.querySelector('[data-cmd="open-labs-hub"]');
      assert.equal(labs?.textContent?.trim(), 'Labs');
      assert.equal(header.el.querySelector('.menu-dropdown-labs'), null);
      assert.ok(!/\b19 labs\b|\b901\b/.test(header.el.textContent ?? ''));
      assert.ok(!/Alabaster|Obsidian|Liquid-Glass/.test(header.el.textContent ?? ''), 'theme names are plain');
      assert.ok(header.el.querySelector('[data-slot="workspace-nav"]'), 'header hosts the workspace switcher');
    } finally {
      header.destroy();
    }
  });
});

it('status bar shows no invented telemetry', async () => {
  await withDom(({ document }) => {
    const bar = new StatusBar();
    document.body.appendChild(bar.el);
    try {
      for (const ws of ['cgm', 'fits'] as const) {
        bar.setActiveWorkspace(ws);
        const text = bar.el.textContent ?? '';
        for (const fake of ['256^3', '< 2 ms SSD', 'HF SSD Proxy', '901 objects', 'Cells:', 'Mem:']) {
          assert.ok(!text.includes(fake), `${ws}: status bar shows ${fake}`);
        }
      }
    } finally {
      bar.destroy();
    }
  });
});

it('workspace bar has no middle dots and the pop-out toolbar offers Return to Main Window', async () => {
  await withDom(({ document }) => {
    const bar = new WorkspaceBar({ onSelectWorkspace() {}, onPopOutWorkspace() {} });
    const pop = new PopoutToolbar({ onReturnToMain() {} });
    document.body.append(bar.el, pop.el);
    assert.ok(!/[\u00b7\u2022]/.test(bar.el.textContent ?? ''), 'WorkspaceBar text has a middle dot');
    assert.ok(!/[\u00b7\u2022]/.test(bar.el.innerHTML), 'WorkspaceBar markup has a middle dot');
    assert.match(pop.el.textContent ?? '', /Return to Main Window/);
  });
});

it('perf HUD carries ray, voxelize and memory slots with em-dash fallbacks', async () => {
  await withDom(({ document }) => {
    const hud = new PerfHud();
    document.body.appendChild(hud.el);
    for (const [slot, text] of [['perf-ray', 'Ray —'], ['perf-vox', 'Vox —'], ['perf-mem', 'Mem —']]) {
      assert.equal(hud.el.querySelector(`[data-slot="${slot}"]`)?.textContent?.trim(), text);
    }
  });
});

it('sounds, physics footers and tooltip bodies are off by default', () => {
  const d = getDefaultSettings();
  assert.equal(d.soundEnabled, false);
  assert.equal(d.tooltipShowPhysics, false);
  assert.equal(d.tooltipShowDetails, false);
});

it('tooltips show the title only unless details are on', () => {
  const payload = { title: 'Split', body: 'Long explanation', physics: 'tau = N sigma', shortcut: 'Alt+1' };
  const quiet = tooltipSlots(payload, getDefaultSettings());
  assert.deepEqual(quiet, { showTitle: true, showBody: false, showPhysics: false, showShortcut: true });
  const verbose = tooltipSlots(payload, { ...getDefaultSettings(), tooltipShowDetails: true });
  assert.equal(verbose.showBody, true);
  // An element with only a body still gets its text.
  assert.equal(tooltipSlots({ ...payload, title: '' }, getDefaultSettings()).showBody, true);
});

it('spectra dominate the default split layout', () => {
  assert.equal(DEFAULT_SPLIT_RATIO, 0.42);
  assert.equal(MIN_SPLIT_RATIO, 0.22);
});
