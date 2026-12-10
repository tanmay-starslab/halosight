import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { CommandPalette } from '../components/CommandPalette';
import { ScaleRail } from '../components/ScaleRail';
import { StatusBar } from '../components/StatusBar';
import { TopHeader } from '../components/TopHeader';
import { store } from '../state/store';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');
const repo = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

const workspaceBar = src('components/WorkspaceBar.ts');
const unified3d = repo('portals/unified3d/index.html');
const cgmViewer = repo('portals/cgm/js/viewer3d.js');

const noop = () => {};
const headerActions = { onRecenter: noop, onExportCsv: noop, onSavePng: noop, onToggleHandsFree: noop };

async function paletteTitles(document: Document, query: string): Promise<{ titles: string[]; input: HTMLInputElement }> {
  const palette = new CommandPalette(noop, { onSaveSnapshot: noop });
  document.body.appendChild(palette.el);
  store.patch({ paletteOpen: true });
  const input = palette.el.querySelector<HTMLInputElement>('input')!;
  input.value = query;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const titles = Array.from(palette.el.querySelectorAll('.palette-row-title')).map((n) => n.textContent ?? '');
  return { titles, input };
}

describe('c5 UX shell: one visible place per action', () => {
  it('auto-orbit lives in the View menu and palette, not the status bar; the stage pill stays in the portal', async () => {
    await withDom(async ({ document }) => {
      const header = new TopHeader(headerActions);
      const status = new StatusBar({});
      document.body.append(header.el, status.el);
      assert.ok(header.el.querySelector('[data-cmd="toggle-orbit"]'));
      assert.equal(status.el.querySelector('[data-sb-cmd="toggle-orbit"]'), null);
      const { titles } = await paletteTitles(document, 'orbit');
      assert.ok(titles.includes('Toggle Auto-Orbit'));
    });
    // portal HTML/JS is not a mountable component
    assert.match(cgmViewer, /id="v3-orbit"/, 'stage orbit pill stays');
    assert.doesNotMatch(unified3d, /id="pill-autorotate-toggle"/);
  });

  it('palette Auto-Orbit entry toggles the store', async () => {
    await withDom(async ({ document }) => {
      const before = store.get().autoOrbit;
      const { input } = await paletteTitles(document, 'Toggle Auto-Orbit');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      assert.equal(store.get().autoOrbit, !before);
      store.patch({ autoOrbit: before });
    });
  });

  it('3D snapshot lives in the File menu and palette, not the status bar', async () => {
    await withDom(async ({ document }) => {
      const header = new TopHeader(headerActions);
      const status = new StatusBar({});
      document.body.append(header.el, status.el);
      assert.ok(header.el.querySelector('[data-cmd="save-png"]'));
      assert.equal(status.el.querySelector('[data-sb-cmd="save-snapshot"]'), null);
      const { titles } = await paletteTitles(document, 'snapshot');
      assert.ok(titles.includes('Save 3D Snapshot (PNG)'));
    });
    assert.match(cgmViewer, /id="v3-save-stage"/);
  });

  it('tactile sound lives in the activity bar, not the status bar', async () => {
    await withDom(async ({ document }) => {
      const rail = new ScaleRail({});
      const status = new StatusBar({});
      document.body.append(rail.el, status.el);
      assert.ok(rail.el.querySelector('[data-rail-util="toggle-sound"]'));
      assert.equal(status.el.querySelector('[data-sb-cmd="toggle-tactile-sound"]'), null);
      assert.equal(status.el.querySelector('[data-rail-util="toggle-sound"]'), null);
      assert.equal(/toggle-tactile-sound/.test(status.el.innerHTML), false);
    });
  });

  it('Labs: header Labs opens the hub and the Studio tab is the workspace; no rail copies', async () => {
    await withDom(async ({ document }) => {
      const header = new TopHeader(headerActions);
      const rail = new ScaleRail({});
      document.body.append(header.el, rail.el);
      assert.ok(header.el.querySelector('[data-cmd="open-labs-hub"]'));
      assert.equal(rail.el.querySelector('[data-activity="labs"]'), null);
      assert.equal((rail.el.textContent ?? '').includes('All Labs'), false);
    });
    assert.match(src('components/LabsHubModal.ts'), /\.menu-trigger\[data-cmd="open-labs-hub"\]/,
      'Labs Hub returns focus to the header Labs button');
  });
});

describe('c5 UX shell: one loading indicator in the 3D view', () => {
  it('hides the progress sentence while an unsettled LOD stage is up and sends it as the pill tooltip', () => {
    assert.match(
      unified3d,
      /@media \(min-width: 480px\) \{\s*html\.cgs-lod-live #v3d-stage \.v3d:not\(\.v3d-fs\):not\(:fullscreen\) \.v3d-msg\[data-prog="1"\]\s*\{\s*display:\s*none !important;/,
    );
    // the host hides its pill below the same width, so the sentence must stay there (never zero indicators)
    assert.match(src('components/Viewport3D.ts'), /cgs-hud-lane-compact', width > 0 && width < 480/);
    assert.match(unified3d, /classList\.toggle\("cgs-lod-live", !info\.settled\)/);
    assert.match(unified3d, /tooltip: sentence/);
    // errors are never tagged as progress, so they still show
    assert.match(cgmViewer, /msgEl\.dataset\.prog = t && prog \? "1" : ""/);
  });
});

describe('c5 UX shell: calm light header', () => {
  it('light active tab and Split View use a neutral fill, not the navy accent', () => {
    for (const s of [workspaceBar, src('components/TopHeader.ts')]) {
      assert.doesNotMatch(s, /\[data-theme='light'\] \.cgs-ws-tab[^{]*\{[^}]*#0f4c81/);
      assert.doesNotMatch(s, /\[data-theme='light'\] \.header-split-toggle[^{]*\{[^}]*#0f4c81/);
    }
    assert.doesNotMatch(workspaceBar, /\[data-theme='light'\] \.cgs-ws-tab-indicator\s*\{[^}]*accent-primary/);
  });
});
