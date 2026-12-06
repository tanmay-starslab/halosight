import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');
const repo = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

const spectra = src('components/SpectraPane.ts');
const explorer = src('components/ExplorerHud.ts');

describe('c5 UX labels', () => {
  it('spectra footer: no ray ID or engine name in the text, ray ID behind a copy button, loading state', () => {
    assert.doesNotMatch(spectra, /\$\{this\.totalComponents\} comps|totalComponents\} comps`/);
    assert.doesNotMatch(spectra, /<span>\$\{escapeHtml\(this\.activeHosted\.sid\)\}<\/span>/, 'ray ID is not footer text');
    assert.match(spectra, /data-action="copy-ray-id"/);
    assert.match(spectra, /data-slot="provenance-badge"><\/span>/, 'no engine name before data arrives');
    assert.match(spectra, /data-slot="spectra-loading" role="status">Loading spectra</);
    assert.match(spectra, /awaitingData\s*\n?\s*\?\s*''/);
  });

  it('3D colourbar star line is short in every portal, full stretch in its tip', () => {
    for (const p of ['cgm', 'icm', 'igm', 'ism']) {
      const v = repo(`portals/${p}/js/viewer3d.js`);
      assert.doesNotMatch(v, /`stars: g, r, i asinh \(Q/, `${p}: long star caption`);
      assert.match(v, /textContent = "Stars g r i"; st\.dataset\.tip = /, `${p}: short swatch + tip`);
      assert.match(v, /\.v3d-leg \.st\{[^}]*pointer-events:auto/, `${p}: tip must be hoverable`);
    }
  });

  it('Explorer camera labels come from the scale; preset ids stay', () => {
    for (const label of ['Whole Patch', 'Wide Halo', 'Whole Cluster', 'Whole Box', 'Cluster Core']) {
      assert.ok(explorer.includes(`'${label}'`), `missing ${label}`);
    }
    assert.match(explorer, /data-exp-cam="zoom-core"/);
    assert.match(explorer, /data-exp-cam="wide-halo"/);
    assert.match(explorer, /CAMERA_LABELS\[obj\.scale\]/);
  });

  it('Ion Zoom curve of growth: a non-catalog member (hosted Si IV 1403) never takes the server per-species curve', () => {
    const zoom = src('components/IonZoomModal.ts');
    assert.match(zoom, /const serverLine = catalogRow !== undefined && Math\.abs\(catalogRow\.wavelengthA - atom\.lam0A\) <= 0\.5;/);
    assert.match(zoom, /const token = \+\+this\.cogFetchToken;\n\s*if \(!serverLine\) return;/);
  });

  it('Explorer picker cannot sit on the 3D icon rail: the iframe hides the rail from first paint', () => {
    // Browser check: URL entry on all four scales, and a Research -> Explorer click while the 3D view loads.
    const unified3d = repo('portals/unified3d/index.html');
    const viewport = src('components/Viewport3D.ts');
    assert.match(unified3d, /\[data-ui-mode="explorer"\] #v3d-left-rail,/);
    assert.match(unified3d, /document\.documentElement\.dataset\.uiMode = uiModeParam === "explorer"/);
    assert.match(viewport, /params\.set\('ui_mode', state\.uiMode\)/);
    // The module script is deferred, so the mode must be set by a classic head script before the rail markup paints.
    const earlyMode = unified3d.indexOf('document.documentElement.dataset.uiMode = q.get("ui_mode")');
    assert.ok(earlyMode > 0 && earlyMode < unified3d.indexOf('</head>'), 'ui mode set in <head>');
    assert.ok(earlyMode < unified3d.indexOf('id="v3d-left-rail"'), 'ui mode set before the rail markup');
    // Entering Explorer while the 3D view is still loading must not wait for the iframe's ready message.
    assert.match(viewport, /this\.postRaw\(\{ type: 'cgs-set-ui-mode', mode: state\.uiMode \}\)/);
  });
});
