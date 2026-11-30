import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { getDefaultSettings } from '../../state/settings';
import { DEFAULT_SPLIT_RATIO, MIN_SPLIT_RATIO } from '../SplitPane';
import { tooltipSlots } from '../TooltipManager';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

it('header right side stays small', () => {
  const header = src('components/TopHeader.ts');
  const right = header.slice(header.indexOf('<div class="header-right">'), header.indexOf('`;', header.indexOf('<div class="header-right">')));
  const controls = (right.match(/<(button|a)\b/g) ?? []).length;
  // mode (2) + layout (3) + compute + macro + open + ask + theme + settings
  assert.ok(controls <= 11, `header-right has ${controls} controls`);
  for (const gone of ['open-disk-ism', 'github-btn', 'toggle-sound', 'open-update', 'open-help', 'toggle-notebook"']) {
    assert.ok(!right.includes(gone), `header-right still renders ${gone}`);
  }
});

it('labs menu is a short list that ends with the searchable launcher', () => {
  const header = src('components/TopHeader.ts');
  const labs = header.match(/menu-lab-opt/g) ?? [];
  assert.ok(labs.length <= 16, `labs menu has ${labs.length} entries`);
  assert.match(header, /data-cmd="open-palette">\s*<span class="menu-opt-lead">.*More labs/);
  assert.ok(!/\b19 labs\b|\b901\b/.test(header), 'stale catalogue counts in header copy');
});

it('status bar shows no invented telemetry', () => {
  const bar = src('components/StatusBar.ts');
  for (const fake of ['256^3', '< 2 ms SSD', 'HF SSD Proxy', '901 objects', 'Cells:', 'Mem:']) {
    assert.ok(!bar.includes(fake), `status bar still contains ${fake}`);
  }
  assert.match(src('state/store.ts'), /rayLatencyMs: 0,\s*voxelizeLatencyMs: 0,\s*memoryMb: 0,/);
});

it('theme names are plain', () => {
  for (const f of ['TopHeader', 'SettingsModal', 'CommandPalette', 'HelpModal', 'ExportModal', 'ProjectBundleModal']) {
    const code = src(`components/${f}.ts`).replace(/\/\/.*$/gm, '');
    assert.ok(!/Alabaster|Obsidian|Liquid-Glass/.test(code.replace(/'theme dark light alabaster obsidian[^']*'/, '')), f);
  }
});

it('sounds, physics footers and tooltip bodies are off by default', () => {
  const d = getDefaultSettings();
  assert.equal(d.soundEnabled, false);
  assert.equal(d.tooltipShowPhysics, false);
  assert.equal(d.tooltipShowDetails, false);
  assert.match(src('utils/uisfx.ts'), /UI sounds are opt-in\s*return false;/);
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

it('perf HUD carries ray and voxelize telemetry with em-dash fallbacks', () => {
  const hud = src('components/PerfHud.ts');
  assert.ok(hud.includes('data-slot="perf-ray"'), 'PerfHud missing perf-ray slot');
  assert.ok(hud.includes('data-slot="perf-vox"'), 'PerfHud missing perf-vox slot');
  assert.ok(hud.includes("Ray —"), 'PerfHud missing em-dash fallback for ray');
  assert.ok(hud.includes("Vox —"), 'PerfHud missing em-dash fallback for vox');
  assert.ok(hud.includes("Mem —"), 'PerfHud missing em-dash fallback for mem');
});
