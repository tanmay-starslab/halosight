import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  COLORBLIND_CMAP_REASON,
  EXPLORER_LAYERS,
  firstExplorerField,
  hasHostHalo,
  view3dControlRules,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../../portals/shared/js/view3d_rules.js';

type Facts = Record<string, unknown>;
type Rules = Record<string, string | null>;
const rules = (f: Facts): Rules => view3dControlRules(f) as Rules;

// A CGM galaxy with every control applicable: perspective, stars and dust on, volume mode, orbit off, splat pack present.
const CGM: Facts = {
  scale: 'CGM',
  hostR200cKpc: 210,
  blackHole: true,
  mode: 'volume',
  species: 'nH',
  projection: 'persp',
  starsOn: true,
  dustOn: true,
  rangeAuto: true,
  rangeSigmaClip: false,
  orbitOn: true,
  engineMode: 'astro-3dgs',
  splatPack: true,
  compareUnitsMatch: true,
  backdrop: 'deep-space',
  webgpuSupported: true,
  webgpuBricks: true,
  fields: ['nH', 'T', 'Z', 'HI', 'OVI', 'Bmag', 'vlos', 'vmag'],
};

describe('view3d_rules: one table for which 3D View controls apply', () => {
  it('enables every gated control for a CGM galaxy with all data present', () => {
    const r = rules({ ...CGM, mode: 'integral' });
    for (const [key, reason] of Object.entries(r)) {
      if (key === 'volumeOnly' || key === 'compareWait') continue;
      assert.equal(reason, null, `${key} should apply: ${reason}`);
    }
    assert.equal(rules(CGM).volumeOnly, null);
  });

  it('IGM boxes and ISM patches without R200c have no host halo or black hole (no made-up NFW / M_BH)', () => {
    const igm = rules({ ...CGM, scale: 'IGM' });
    assert.equal(igm.halo, 'No host halo in a cosmic-web box');
    assert.equal(igm.smbh, 'No black hole data for this object');
    // Even a frame R200c does not make a cosmic-web box a halo.
    assert.equal(hasHostHalo({ scale: 'IGM', hostR200cKpc: 500 }), false);
    // ISM patches carry a catalogue "r200c" of half the box and placeholder M_*: still no halo or black hole.
    const ism = rules({ ...CGM, scale: 'ISM', hostR200cKpc: 0.025, blackHole: true });
    assert.equal(ism.halo, 'No host halo in this box');
    assert.equal(ism.smbh, 'No black hole data for this object');
    assert.equal(rules({ ...CGM, hostR200cKpc: null }).r200c, 'No R200c for this object');
    assert.equal(rules({ ...CGM, blackHole: false }).smbh, 'No black hole data for this object');
    assert.equal(rules({ ...CGM, scale: 'ICM', hostR200cKpc: 1800 }).halo, null);
  });

  it('Explorer layers need their own quantity: no Pth under "Magnetic Fields"', () => {
    const noB = rules({ ...CGM, fields: ['nH', 'T', 'Z', 'Pth', 'OVI'] });
    assert.equal(noB['explorer:magnetic'], 'No magnetic-field data for this simulation');
    assert.equal(noB['explorer:velocity'], 'No velocity data for this simulation');
    assert.equal(noB['explorer:density'], null);
    assert.equal(firstExplorerField('magnetic', ['Pth', 'OVI', 'T', 'nH']), null);
    assert.equal(firstExplorerField('density', ['HI']), 'HI');
    assert.deepEqual(EXPLORER_LAYERS.metals.fields, ['Z']);
    assert.equal(rules({ ...CGM, fields: ['OVI', 'CIV', 'nH'] })['explorer:metals'], 'No metallicity data for this simulation');
  });

  it('WebGPU needs support, an integral scalar map and SVO bricks (no synthetic seed volume)', () => {
    assert.equal(rules({ ...CGM, mode: 'integral' }).webgpu, null);
    assert.equal(rules({ ...CGM, webgpuSupported: false }).webgpu, 'WebGPU is not available here');
    assert.equal(rules({ ...CGM, mode: 'integral', webgpuFallback: true }).webgpu, 'WebGPU needs a hardware GPU');
    assert.equal(rules({ ...CGM, mode: 'emission' }).webgpu, 'Switch to integral mode first');
    assert.equal(rules(CGM).webgpu, 'Switch to integral mode first');
    assert.equal(rules({ ...CGM, mode: 'integral', species: 'vlos' }).webgpu, 'Not available for velocity fields');
    assert.equal(rules({ ...CGM, mode: 'integral', webgpuBricks: false }).webgpu, 'Turn on 3D Brick Wireframe in Adaptive Spatial LOD first');
    // The WGSL raymarcher casts perspective rays only (extractWebGpuCameraState reads camera.fov)
    assert.equal(rules({ ...CGM, mode: 'integral', projection: 'ortho' }).webgpu, 'Switch to the perspective camera first');
    // Disk frame is now supported by WebGPU (extractWebGpuCameraState transforms into loaded frame, #1446)
    assert.equal(rules({ ...CGM, mode: 'integral', webgpuFrameRotated: true }).webgpu, null);
  });

  it('Brightness Diff needs matching units and the default backdrop', () => {
    assert.equal(rules({ ...CGM, compareUnitsMatch: false }).compareDiff, 'Fields A and B have different units');
    assert.equal(rules({ ...CGM, backdrop: 'paper-light' }).compareDiff, 'Needs the default backdrop');
    assert.equal(rules({ ...CGM, backdrop: undefined }).compareDiff, null);
  });

  it('splat engines need a pack; radiative transfer needs a splat engine', () => {
    assert.equal(rules({ ...CGM, splatPack: false }).splatEngines, 'No splat pack for this dataset');
    assert.equal(rules({ ...CGM, splatPack: null }).splatEngines, 'Checking for a splat pack');
    assert.equal(rules({ ...CGM, engineMode: 'volume-raymarch' }).radiativeTransfer, 'Applies to splat engines only');
    assert.equal(rules({ ...CGM, engineMode: 'hybrid-volume-3dgs' }).radiativeTransfer, null);
  });

  it('stars gate their dependants; dust gates its strength and law', () => {
    const off = rules({ ...CGM, starsOn: false });
    assert.equal(off.starDependents, 'Turn on stars first');
    assert.equal(off.dustDependents, 'Turn on stars first');
    assert.equal(rules({ ...CGM, dustOn: false }).dustDependents, 'Turn on dust first');
    assert.equal(rules({ ...CGM, dustOn: false }).starDependents, null);
  });

  it('Voronoi inspector and slice only offer the fields they render', () => {
    for (const sp of ['nH', 'T', 'Z']) assert.equal(rules({ ...CGM, species: sp }).voronoi, null);
    assert.equal(rules({ ...CGM, species: 'OVI' }).voronoi, 'Exact Voronoi supports nH, T and Z');
    assert.equal(rules({ ...CGM, mode: 'emission' }).voronoi, 'Exact Voronoi supports nH, T and Z');
    assert.equal(rules({ ...CGM, species: 'Z' }).slice, 'Voronoi slice supports nH and T');
    assert.equal(rules({ ...CGM, species: 'T' }).slice, null);
  });

  it('volume-only sliders, turntable, ortho FOV, Smooth and the comparator follow their prerequisites', () => {
    assert.equal(rules({ ...CGM, mode: 'integral' }).volumeOnly, 'Volume mode only');
    assert.equal(rules({ ...CGM, mode: 'emission' }).volumeOnly, 'Volume mode only');
    assert.equal(rules({ ...CGM, orbitOn: false }).turntable, 'Needs Auto-Orbit');
    assert.equal(rules({ ...CGM, projection: 'ortho' }).fov, 'Perspective only');
    assert.equal(rules({ ...CGM, rangeAuto: false, rangeSigmaClip: false }).rangeSmooth, 'Needs Auto or 3σ Clip');
    assert.equal(rules({ ...CGM, rangeAuto: false, rangeSigmaClip: true }).rangeSmooth, null);
    assert.equal(rules({ ...CGM, species: 'sigmalos' }).rangeSmooth, 'Velocity views use a fixed window');
    assert.equal(rules({ ...CGM, species: 'sigmalos', mode: 'emission' }).rangeSmooth, null);
    assert.equal(rules(CGM).compareWait, 'Pause orbit to compare');
    assert.equal(rules({ ...CGM, orbitOn: false }).compareWait, null);
  });

  it('Colorblind-Safe locks the 3D colour map selector in unified3d with its reason', () => {
    assert.equal(rules({ ...CGM, colorblindSafe: true }).colorblindSafe, COLORBLIND_CMAP_REASON);
    assert.equal(rules({ ...CGM, colorblindSafe: false }).colorblindSafe, null);
    // Source-level on purpose: the unified3d portal is an inline script that needs WebGL to boot; real behaviour covered by the tooltip_sweep.py page:/portals/unified3d Playwright job.
    const html = readFileSync(resolve(process.cwd(), '..', 'portals/unified3d/index.html'), 'utf8');
    assert.match(html, /colorblindSafe:\s*\["#v3-cmap"\]/);
    assert.match(html, /colorblindSafe:\s*colorblindSafeMode/);
    assert.match(html, /gateControl\(sel,\s*COLORBLIND_CMAP_REASON\)/);
    assert.match(html, /colorblindSafeMode && msg\.state\.volume/);
  });

  it('unified3d keeps the WebGPU support flag the synchronous panel init sets (no later re-initialiser)', () => {
    // Source-level on purpose: var declaration order in the portal's inline script is only observable in a real browser; real behaviour covered by the tooltip_sweep.py page:/portals/unified3d Playwright job.
    const html = readFileSync(resolve(process.cwd(), '..', 'portals/unified3d/index.html'), 'utf8');
    const decls = [...html.matchAll(/\bvar\s+webgpuUsable\s*=/g)].map((m) => m.index ?? -1);
    const init = html.indexOf('(function initOptionalWebGpuPanel()');
    const set = html.indexOf('webgpuUsable = true;');
    assert.equal(decls.length, 1, 'exactly one webgpuUsable declaration');
    assert.ok(init > 0 && set > init, 'panel init sets webgpuUsable');
    assert.ok(decls[0] < init, 'declared before initOptionalWebGpuPanel runs, so its initializer cannot reset true to false');
  });

  it('unified3d feeds the adapter probe into the WebGPU rule and reports it to the app', () => {
    // Source-level on purpose: the probe needs a real navigator.gpu in the portal's inline script; the refusal itself is driven in headless Chrome (docs/GPU_BACKENDS.md, measured row).
    const html = readFileSync(resolve(process.cwd(), '..', 'portals/unified3d/index.html'), 'utf8');
    const at = html.indexOf('void probeWebGpu().then(');
    const probe = html.slice(at, at + 500);
    assert.ok(at > 0 && probe.includes('webgpuFallback = facts.fallback;'), 'a software adapter reaches the rule');
    assert.ok(probe.includes('if (!facts.adapter) webgpuUsable = false;'), 'no adapter means not available');
    assert.ok(probe.includes('scheduleView3dRules();'), 'the button is re-evaluated when the probe answers');
    assert.match(html, /webgpuSupported: webgpuUsable,\s*webgpuFallback,/, 'both facts reach view3dControlRules');
    assert.ok(html.includes('postToParent({ type: "cgs:webgpu-state", ...webgpuFacts, overlay })'), 'Copy Diagnostics gets the adapter and overlay state');
  });
});
