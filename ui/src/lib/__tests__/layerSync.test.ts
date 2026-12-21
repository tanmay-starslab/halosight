import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { layerSyncPlan, requestLayerResync, takeLayerResync } from '../layerSync';
import { DUST_LAWS } from '../../data/catalog';
import { store } from '../../state/store';
// @ts-expect-error -- plain JS portal module without type declarations
import { gasLayerMix } from '../../../../portals/shared/js/view3d_rules.js';

// render.scene.layers audit: a layer change must post only what changed, so it cannot undo star, dust or gas choices
// made in the viewer by Explorer layers, the drawer or Render Studio.

const REPO_ROOT = resolve(process.cwd(), '..');
const read = (p: string) => readFileSync(resolve(REPO_ROOT, p), 'utf8');
const base = () => ({ ...store.get().layers });

test('a sightline or virial-shell change posts only that toggle: no gas, star, dust, dust-law or star-render message', () => {
  const prev = base();
  for (const key of ['sightline', 'virialShell'] as const) {
    const plan = layerSyncPlan(prev, { ...prev, [key]: !prev[key] });
    assert.deepEqual(plan.toggles, [{ type: 'cgs-toggle-layer', layer: key, value: !prev[key] }]);
    assert.equal(plan.starRender, null);
  }
});

test('a dust-opacity change sends only dustStrength, never a stale mix or mu0', () => {
  const prev = base();
  const plan = layerSyncPlan(prev, { ...prev, dustOpacity: prev.dustOpacity + 0.25 });
  assert.deepEqual(plan.toggles, []);
  assert.deepEqual(plan.starRender, { dustStrength: prev.dustOpacity + 0.25 });
});

test('with nothing sent yet every layer is posted (first sync)', () => {
  const next = base();
  const plan = layerSyncPlan(null, next);
  assert.deepEqual(plan.toggles.map((m) => m.layer), ['gas', 'stars', 'dust', 'dustLaw', 'virialShell', 'sightline']);
  assert.deepEqual(plan.starRender, { mix: next.starMix, mu0: next.starMu0, dustStrength: next.dustOpacity });
});

test('a session restore requests one full resync, so restored layers win over viewer drift', () => {
  assert.equal(takeLayerResync(), false);
  requestLayerResync();
  assert.equal(takeLayerResync(), true);
  assert.equal(takeLayerResync(), false, 'one-shot');
  assert.match(read('ui/src/components/Viewport3D.ts'), /const prevLayers = takeLayerResync\(\) \? null : this\.lastSentLayers;/);
  assert.match(read('ui/src/lib/sessionBundleDispatcher.ts'), /requestLayerResync\(\);\n    store\.updateLayers\(safeLayers\);/);
});

test('Viewport3D posts the plan against the last sent layers, and the ready sync resets that snapshot', () => {
  const vp = read('ui/src/components/Viewport3D.ts');
  assert.match(vp, /const plan = layerSyncPlan\(prevLayers, state\.layers\);/);
  assert.doesNotMatch(vp, /for \(const k of \['gas', 'stars', 'dust', 'dustLaw'\] as const\)/);
  assert.match(vp, /private syncLiveStateAfterReady\(\): void \{\n    const state = store\.get\(\);\n    this\.lastSentLayers = state\.layers;/);
});

test('gas toggle parks and restores the viewer gas mix instead of forcing 0.85', () => {
  // off with the drawer at 0.42: park it; on again: restore it
  assert.deepEqual(gasLayerMix(false, 0.42, 0.85), { gasMix: 0, parked: 0.42 });
  assert.deepEqual(gasLayerMix(true, 0, 0.42), { gasMix: 0.42, parked: 0.42 });
  // on while gas is already showing (Explorer starlight mix 0.14): leave it alone
  assert.deepEqual(gasLayerMix(true, 0.14, 0.85), { gasMix: 0.14, parked: 0.85 });
  // off while already off keeps the earlier park; unknown current mix falls back to the park
  assert.deepEqual(gasLayerMix(false, 0, 0.42), { gasMix: 0, parked: 0.42 });
  assert.deepEqual(gasLayerMix(true, undefined, 0.85), { gasMix: 0.85, parked: 0.85 });
  const page = read('portals/unified3d/index.html');
  assert.match(page, /const g = gasLayerMix\(msg\.value, viewer\?\.getSceneSnapshot\?\.\(\)\?\.layers\?\.gasMix, gasLayerParkedMix\);/);
  assert.doesNotMatch(page, /gasMix: msg\.value \? 0\.85 : 0/);
});

const dustDiskKv = (src: string) => src.match(/float dustDiskKv\([^)]*\) \{[\s\S]*?\n\}/)?.[0] ?? '';

test('no viewer draws an analytic dust disk for objects without deposited dust', () => {
  const igm = dustDiskKv(read('portals/igm/js/viewer3d.js'));
  assert.ok(igm && !igm.includes('22.0'), 'reference: the IGM viewer draws no analytic disk');
  for (const p of ['cgm', 'ism']) assert.equal(dustDiskKv(read(`portals/${p}/js/viewer3d.js`)), igm, p);
  const cgm = read('portals/cgm/js/viewer3d.js');
  assert.doesNotMatch(cgm, /length\(clamp\(vec2\(0\.0\), lo\.xy, hi\.xy\)\) < 22\.0/, 'no empty-space-skip exception for the old 22 kpc slab');
  // The synced ICM copy still carries the sheet; the HaloSight shim every fork attaches marks the object as dust-deposited,
  // so dustDiskKv returns only deposited dust there too.
  const shim = read('portals/cgm/js/renderStudioCompat.js');
  assert.match(shim, /if \(U\?\.uDustObj\) U\.uDustObj\.value = 1;/);
  for (const p of ['icm', 'igm', 'ism']) {
    const s = read(`portals/${p}/js/viewer3d.js`);
    assert.match(s, /import \{attachRenderStudioParity\} from "\.\.\/\.\.\/cgm\/js\/renderStudioCompat\.js";/, p);
    assert.match(s, /setStars: studioParity\.setStars/, `${p} routes setStars through the shim (dust strength, crispness, point size)`);
    assert.match(dustDiskKv(s), /if \(uDustObj == 1\) return 0\.0;/, p);
  }
});

test('DUST_LAWS is the same table in catalog.ts and all four viewers', () => {
  const ui = Object.fromEntries(DUST_LAWS.map((d) => [d.id, { vec: d.vec, scat: d.scat }]));
  for (const p of ['cgm', 'icm', 'igm', 'ism']) {
    const body = read(`portals/${p}/js/viewer3d.js`).match(/const DUST_LAWS = \{([\s\S]*?)\n  \};/)?.[1] ?? '';
    const fork = Object.fromEntries(
      [...body.matchAll(/(\w+):\s*\{vec: \[([^\]]+)\], scat: ([\d.]+)/g)].map((m) => [m[1], { vec: m[2].split(',').map(Number), scat: Number(m[3]) }]),
    );
    assert.deepEqual(fork, ui, p);
  }
});

test('layerSyncPlan ignores unknown, missing, prototype, and invalid layer values without duplicating toggles', () => {
  const next = Object.assign(Object.create(null), base(), {
    unknownLayer: true,
    extraOverlay: false,
    stars: 'yes',
    dustLaw: '   ',
  });
  delete next.virialShell;
  const plan = layerSyncPlan(null, next);
  const layers = plan.toggles.map((t) => t.layer);
  assert.deepEqual(layers, ['gas', 'dust', 'sightline']);
  assert.equal(new Set(layers).size, layers.length, 'no duplicate toggle IDs');
  assert.deepEqual(plan.starRender, { mix: next.starMix, mu0: next.starMu0, dustStrength: next.dustOpacity });

  // Non-object next returns an empty plan; non-object prev behaves like null.
  assert.deepEqual(layerSyncPlan(base(), null as unknown as ReturnType<typeof base>), {
    toggles: [],
    starRender: null,
  });
  assert.deepEqual(layerSyncPlan('corrupt' as unknown as null, base()).toggles.length, 6);
});

test('layerSyncPlan suppresses non-finite starRender numbers and treats NaN === NaN as unchanged', () => {
  const prev = { ...base(), starMix: Number.NaN };
  assert.equal(layerSyncPlan(prev, { ...prev }).starRender, null);

  const next = {
    ...base(),
    starMix: Number.NaN,
    starMu0: Number.POSITIVE_INFINITY,
    dustOpacity: Number.NEGATIVE_INFINITY,
  };
  assert.equal(layerSyncPlan(null, next).starRender, null);
  assert.equal(layerSyncPlan(base(), next).starRender, null);

  const partial = layerSyncPlan(null, { ...next, dustOpacity: 0.75 });
  assert.deepEqual(partial.starRender, { dustStrength: 0.75 });
});

test('requestLayerResync is idempotent and takeLayerResync is strictly one-shot', () => {
  try {
    takeLayerResync();
    assert.equal(takeLayerResync(), false);
    requestLayerResync();
    requestLayerResync();
    assert.equal(takeLayerResync(), true);
    assert.equal(takeLayerResync(), false);
  } finally {
    takeLayerResync();
  }
});
