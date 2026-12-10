import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');
const repo = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

const statusBar = src('components/StatusBar.ts');
const scaleRail = src('components/ScaleRail.ts');
const topHeader = src('components/TopHeader.ts');
const palette = src('components/CommandPalette.ts');
const workspaceBar = src('components/WorkspaceBar.ts');
const unified3d = repo('portals/unified3d/index.html');
const cgmViewer = repo('portals/cgm/js/viewer3d.js');

describe('c5 UX shell: one visible place per action', () => {
  it('auto-orbit has one visible control (3D stage orbit pill) plus View menu, palette and O', () => {
    assert.match(cgmViewer, /id="v3-orbit"/, 'stage orbit pill stays');
    assert.doesNotMatch(statusBar, /data-sb-cmd="toggle-orbit"/);
    assert.doesNotMatch(unified3d, /id="pill-autorotate-toggle"/);
    assert.match(topHeader, /data-cmd="toggle-orbit"/);
    assert.match(palette, /'Toggle Auto-Orbit'/);
  });

  it('3D snapshot has one visible control (stage Save menu) plus File menu and palette', () => {
    assert.match(cgmViewer, /id="v3-save-stage"/);
    assert.doesNotMatch(statusBar, /data-sb-cmd="save-snapshot"/);
    assert.match(topHeader, /data-cmd="save-png"/);
    assert.match(palette, /'Save 3D Snapshot \(PNG\)'/);
  });

  it('tactile sound lives in the activity bar, not the status bar', () => {
    assert.match(scaleRail, /data-rail-util="toggle-sound"/);
    assert.doesNotMatch(statusBar, /toggle-tactile-sound/);
  });

  it('Labs: header Labs opens the hub and the Studio tab is the workspace; no rail copies', () => {
    assert.match(topHeader, /data-cmd="open-labs-hub"/);
    assert.doesNotMatch(scaleRail, /data-activity="labs"/);
    assert.doesNotMatch(scaleRail, /All Labs/);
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
    for (const s of [workspaceBar, topHeader]) {
      assert.doesNotMatch(s, /\[data-theme='light'\] \.cgs-ws-tab[^{]*\{[^}]*#0f4c81/);
      assert.doesNotMatch(s, /\[data-theme='light'\] \.header-split-toggle[^{]*\{[^}]*#0f4c81/);
    }
    assert.doesNotMatch(workspaceBar, /\[data-theme='light'\] \.cgs-ws-tab-indicator\s*\{[^}]*accent-primary/);
  });
});
