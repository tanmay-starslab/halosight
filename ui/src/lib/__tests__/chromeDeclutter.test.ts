import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tooltipSlots } from '../tooltipSlots';

// The runner executes from ui/, so read component sources relative to it.
const src = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function between(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  assert.ok(i >= 0, `missing marker ${start}`);
  const j = text.indexOf(end, i);
  assert.ok(j > i, `missing end marker ${end}`);
  return text.slice(i, j);
}

test('header right keeps a short set of controls', () => {
  const header = src('components/TopHeader.ts');
  const right = between(header, '<div class="header-right">', '`;');
  const controls = (right.match(/<(button|a)\b/g) ?? []).length;
  // mode (2) + layout (3) + compute + Open + Ask + theme + settings + help
  assert.ok(controls <= 11, `header-right has ${controls} controls`);
  for (const gone of ['open-disk-ism', 'open-macro-recorder', 'toggle-notebook', 'open-update', 'toggle-sound', 'github-btn']) {
    assert.ok(!right.includes(gone), `${gone} should not be in the header`);
  }
  assert.match(right, /data-slot="compute-pill"[\s\S]*?hidden/, 'compute pill starts hidden');
  assert.ok(!header.includes('explorer-mode-badge'));
});

test('labs menu is a short launcher that hands off to the palette', () => {
  const header = src('components/TopHeader.ts');
  const labs = between(header, 'data-dropdown="window"', 'data-menu="help"');
  const items = (labs.match(/role="menuitem"/g) ?? []).length;
  assert.ok(items <= 16, `labs menu has ${items} items`);
  assert.ok(labs.includes('data-cmd="open-palette"'), 'labs menu ends with More labs');
  assert.ok(!labs.includes('menu-chip-count'));
  assert.ok(!/19 labs/.test(header));

  // Labs that left the menu must still be reachable from the command palette.
  const palette = src('components/CommandPalette.ts');
  for (const action of ['onOpenDiskIsm', 'onOpenNeutronStar', 'onOpenCmbSpectra', 'onOpenMergerHistory', 'onOpenJwstAlma', 'onOpenMacroRecorder']) {
    assert.ok(palette.includes(`extraActions.${action}`), `${action} missing from palette`);
  }

  assert.ok(!src('components/ScaleRail.ts').includes('rail-explorer-row'));
});

test('status bar shows no hard-coded telemetry', () => {
  const bar = src('components/StatusBar.ts');
  for (const fake of ['901', 'HF SSD', '< 2 ms', '256^3', '256³', 'c17.03', 'Cells:', 'Mem:']) {
    assert.ok(!bar.includes(fake), `status bar still shows ${fake}`);
  }
  const store = src('state/store.ts');
  assert.match(store, /rayLatencyMs: 0,/);
  assert.match(store, /voxelizeLatencyMs: 0,/);
  assert.match(store, /memoryMb: 0,/);
});

test('user-facing copy uses plain theme names', () => {
  for (const file of ['components/TopHeader.ts', 'components/SettingsModal.ts', 'components/CommandPalette.ts', 'components/HelpModal.ts', 'components/ExportModal.ts', 'components/ProjectBundleModal.ts', 'state/workspacePresets.ts']) {
    const text = src(file);
    assert.ok(!/Obsidian|Alabaster|Liquid-Glass|liquid-glass/.test(text), `${file} has marketing theme names`);
  }
  const hud = src('components/ExplorerHud.ts');
  const tour = between(hud, 'const TOUR_STEPS', '];');
  assert.ok(!tour.includes('!'), 'tour copy has exclamation marks');
  assert.ok(!hud.includes('curated cosmic worlds'));
});

test('quiet defaults: sounds off, tooltip details off, spectra-first split', () => {
  const sfx = src('utils/uisfx.ts');
  assert.match(between(sfx, 'private readInitialState', 'private bindLifecycle'), /return false;\s*}\s*$/);
  const defaults = between(src('state/settings.ts'), 'export function getDefaultSettings', '}\n}');
  assert.match(defaults, /tooltipShowDetails: false/);
  assert.match(defaults, /tooltipShowPhysics: false/);
  assert.match(defaults, /soundEnabled: false/);
  const ratio = Number(/DEFAULT_SPLIT_RATIO = ([0-9.]+)/.exec(src('components/SplitPane.ts'))?.[1]);
  assert.ok(ratio < 0.5, `3D pane default ${ratio} should leave spectra the larger share`);
});

test('tooltipSlots hides descriptions and physics unless enabled', () => {
  const payload = { title: 'Split', body: 'Long description', shortcut: 'Alt+1', physics: 'tau = N sigma' };
  const off = { tooltipShowShortcuts: true, tooltipShowDetails: false, tooltipShowPhysics: false };
  assert.deepEqual(tooltipSlots(off, payload), { title: true, shortcut: true, body: false, physics: false });
  assert.deepEqual(
    tooltipSlots({ ...off, tooltipShowDetails: true, tooltipShowPhysics: true }, payload),
    { title: true, shortcut: true, body: true, physics: true },
  );
  // Body-only tooltips (no title) must not go silent.
  assert.equal(tooltipSlots(off, { ...payload, title: '' }).body, true);
  // Bodies split out of native title= text are data (e.g. 'CGM — full object name').
  assert.equal(tooltipSlots(off, { ...payload, native: true }).body, true);
});
