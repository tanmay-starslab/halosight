import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ExplorerHud } from '../components/ExplorerHud';
import { SpectraPane } from '../components/SpectraPane';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');
const repo = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');


describe('c5 UX labels', () => {
  it('spectra footer: ray ID behind a copy button, no engine name or footer text before data arrives, loading state', async () => {
    await withDom(async ({ document }) => {
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      try {
        const badge = pane.el.querySelector('[data-slot="provenance-badge"]')!;
        assert.equal(badge.textContent, '', 'no engine name before data arrives');
        const rayBtn = pane.el.querySelector<HTMLButtonElement>('button[data-action="copy-ray-id"]')!;
        assert.ok(rayBtn, 'ray ID sits behind a copy button');
        assert.equal(rayBtn.hidden, true, 'copy button hidden until a ray exists');
        assert.ok(rayBtn.getAttribute('data-tip-title'), 'copy button has a tooltip');
        assert.equal(rayBtn.hasAttribute('title'), false);
        const loading = pane.el.querySelector('[data-slot="spectra-loading"]')!;
        assert.equal(loading.getAttribute('role'), 'status');
        assert.equal(loading.textContent?.trim(), 'Loading spectra');
        assert.doesNotMatch(pane.el.textContent ?? '', /\d+ comps/, 'no component count in the footer text');
      } finally {
        pane.destroy?.();
      }
    });
  });

  it('spectra footer after data arrives: no component count, ray ID never footer text (source-level)', () => {
    // Source check kept on purpose: the footer is rendered by a private function that needs a full hosted-spectra
    // payload; the mounted test above only covers the pre-data state, so these two old protections stay as greps.
    const spectra = src('components/SpectraPane.ts');
    assert.doesNotMatch(spectra, /\$\{this\.totalComponents\} comps|totalComponents\} comps`/);
    assert.doesNotMatch(spectra, /<span>\$\{escapeHtml\(this\.activeHosted\.sid\)\}<\/span>/, 'ray ID is not footer text');
  });

  it('3D colourbar star line is short in every portal, full stretch in its tip', () => {
    for (const p of ['cgm', 'icm', 'igm', 'ism']) {
      const v = repo(`portals/${p}/js/viewer3d.js`);
      assert.doesNotMatch(v, /`stars: g, r, i asinh \(Q/, `${p}: long star caption`);
      assert.match(v, /textContent = "Stars g r i"; st\.dataset\.tooltip = /, `${p}: short swatch + tip`);
      assert.match(v, /\.v3d-leg \.st\{[^}]*pointer-events:auto/, `${p}: tip must be hoverable`);
    }
  });

  it('Explorer camera labels come from the scale; preset ids stay', async () => {
    await withDom(async ({ document }) => {
      const hud = new ExplorerHud({
        onCameraPreset: () => {},
        onExplorerLayer: () => {},
        onShootBeam: () => {},
        onInspectInResearch: () => {},
        onSwitchToResearch: () => {},
      });
      document.body.appendChild(hud.el);
      const prev = store.get().activeObject;
      try {
        const expected: Record<string, [string, string]> = {
          ISM: ['Zoom In', 'Whole Patch'],
          CGM: ['Zoom to Core', 'Wide Halo'],
          ICM: ['Cluster Core', 'Whole Cluster'],
          IGM: ['Zoom In', 'Whole Box'],
        };
        for (const [scale, [core, wide]] of Object.entries(expected)) {
          store.patch({ activeObject: { ...prev, id: `c5-${scale}`, scale: scale as typeof prev.scale } });
          assert.equal(hud.el.querySelector('[data-exp-cam="zoom-core"]')!.textContent, core, `${scale} core label`);
          assert.equal(hud.el.querySelector('[data-exp-cam="wide-halo"]')!.textContent, wide, `${scale} wide label`);
        }
      } finally {
        store.patch({ activeObject: prev });
        hud.destroy();
      }
    });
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
