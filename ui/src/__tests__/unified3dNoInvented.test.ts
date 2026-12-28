import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { Viewport3D, type DopplerRayProfile } from '../components/Viewport3D';
import { SpectraPane } from '../components/SpectraPane';
import { store } from '../state/store';
import { AnalysisView } from '../components/AnalysisView';
import { CATALOG_OBJECTS } from '../data/catalog';
import { STUDIO_RULE_TARGETS } from '../components/RenderStudioPanel';
import type { CosmicObject } from '../types';
// @ts-expect-error -- plain JS shared portal module import
import { buildFigureVisualCaption, buildLatexCaption, formatGalaxyHeaderLines, sceneMeta } from '../../../portals/shared/js/export3d.js';
// @ts-expect-error -- plain JS shared portal module import
import { view3dControlRules } from '../../../portals/shared/js/view3d_rules.js';

const read = (p: string) => readFileSync(resolve(process.cwd(), '..', p), 'utf8');
const page = read('portals/unified3d/index.html');
const VIEWERS = ['cgm', 'icm', 'igm', 'ism'] as const;

/** Text from `from` up to `to`: the page script is inline, so its functions run from the source. */
function slice(src: string, from: string, to: string): string {
  const i = src.indexOf(from);
  const j = src.indexOf(to, i);
  assert.ok(i >= 0 && j > i, `${from} not found`);
  return src.slice(i, j);
}

const params = (over: Partial<CosmicObject>, scale: CosmicObject['scale'] = 'CGM') => {
  const state = { activeObject: { ...CATALOG_OBJECTS.find((o) => o.scale === scale)!, ...over }, cloudyModel: 'c17-fg11' };
  return (Viewport3D.prototype as unknown as { buildParams(s: unknown): Record<string, unknown> }).buildParams.call({ localVizN: null }, state);
};

describe('the velocity ribbon of the 3D page', () => {
  class Geometry {
    attributes: Record<string, { array: Float32Array }> = {};
    setAttribute(k: string, a: { array: Float32Array }) { this.attributes[k] = a; }
    getAttribute(k: string) { return this.attributes[k]; }
    setIndex() {}
    dispose() {}
  }
  const THREE = {
    BufferGeometry: Geometry,
    BufferAttribute: class { constructor(public array: Float32Array) {} getX() { return 0; } setX() {} },
    Vector2: class { x = 1; y = 1; },
  };
  const received = [0, 0.25, 0.5, 0.75, 1].map((s, i) => ({ s_frac: s, v_los_kms: -200 + 100 * i, log_nh: -4 + (i % 2), weight: i % 2 ? 0.9 : 0.2 }));

  const withRibbon = (run: (r: {
    state: { enabled: boolean; parcels: unknown };
    group: { visible: boolean };
    line: { geometry: Geometry };
    beads: { geometry: Geometry };
    suppressed: () => boolean;
    rebuild: () => void;
    profile: (msg: unknown) => void;
    drawnT: (s: number) => number;
    el: (id: string) => HTMLElement;
  }) => void, query = '', drawn = { p0: [0, 0, -10], p1: [0, 0, 10] }, frame: unknown = {}) =>
    withDom(({ document }) => {
      const stageEl = document.createElement('div');
      const obj = () => ({ geometry: new Geometry(), visible: true });
      const group = { visible: false };
      const line = obj();
      const beads = obj();
      let suppressed = false;
      const viewer = { THREE, linesMode: 'selected', frame, render() {}, setSelectedRaySuppressed: (v: boolean) => { suppressed = v; } };
      const uniform = { uP0: { value: { set() {} } }, uP1: { value: { set() {} } } };
      const src = slice(page, 'const dopplerRayState = {', 'let pendingDopplerRayEnabled')
        + slice(page, 'function dopplerVelocityRgb(', 'function attachDopplerRay3DLayer(').replace(/function syncDopplerRibbonUniforms\(\) \{/, '$& return;')
        + slice(page, 'function twoPointRows(', 'function attachTwoPointPicker(')
        + slice(page, 'function setDopplerRayProfile(', 'function disposeDopplerRay3DLayer(');
      const api = new Function(
        'qs', 'document', 'stageEl', 'viewer', 'dopplerRayGroup', 'dopplerLineObj', 'dopplerBeadsPoints', 'dopplerRibbonMesh', 'dopplerRibbonUniforms',
        'dopplerEndsPoints', 'dopplerBeadsUniforms', 'dopplerEndsUniforms', 'clampNum', 'activeRayEntry', 'parcelState',
        `${src}; return { state: dopplerRayState, rebuild: rebuildDopplerRayGeometry, profile: setDopplerRayProfile, drawnT: dopplerDrawnT };`,
      )(
        new URLSearchParams(query), document, stageEl, viewer, group, line, beads, obj(), uniform, obj(), null, null,
        (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
        () => drawn, { active: false },
      );
      run({ ...api, group, line, beads, suppressed: () => suppressed, el: (id) => stageEl.querySelector<HTMLElement>(`#${id}`)! });
    });

  it('draws nothing without a received profile, keeps the plain ray, and says so in one line', async () => {
    await withRibbon((r) => {
      r.state.enabled = true;
      r.rebuild();
      assert.equal(r.group.visible, false);
      assert.equal(r.line.geometry.attributes.color, undefined);
      assert.equal(r.beads.geometry.attributes.position, undefined);
      assert.equal(r.suppressed(), false, 'the plain sightline stays');
      assert.equal(r.el('v3-doppler-leg').hidden, true, 'no velocity legend');
      assert.equal(r.el('v3-doppler-note').hidden, false);
      assert.equal(r.el('v3-doppler-note').textContent, 'No velocity profile is loaded for this object. Move a ray slider in Spectra, then open Analysis.');
      r.state.enabled = false;
      r.rebuild();
      assert.equal(r.el('v3-doppler-note').hidden, true, 'control off: no line');
    });
  });

  it('does not promise a cast for an object without published gas cells', async () => {
    await withRibbon((r) => {
      r.state.enabled = true;
      r.rebuild();
      assert.equal(r.el('v3-doppler-note').textContent, 'No velocity profile is loaded for this object. Open a local file to cast a ray.');
    }, 'gas_cells=0');
    assert.deepEqual([params({}, 'IGM').gas_cells, params({}, 'CGM').gas_cells], [0, null]);
    assert.match(page, /"half_box_kpc", "gas_cells"/);
  });

  it('draws a received profile, and stops when it is taken back', async () => {
    await withRibbon((r) => {
      r.state.enabled = true;
      r.profile({ parcels: received, p0: [0, 0, -10], p1: [0, 0, 10], vMaxKms: 250 });
      assert.equal(r.group.visible, true);
      assert.equal(r.suppressed(), true);
      assert.equal(r.line.geometry.attributes.color.array.length, received.length * 3);
      assert.deepEqual([...r.line.geometry.attributes.position.array.slice(3, 6)], [0, 0, -5]);
      const [red0, , blue0] = r.line.geometry.attributes.color.array;
      assert.ok(blue0 > red0, 'the approaching end is blue');
      assert.ok(r.beads.geometry.attributes.position.array.length > 0);
      assert.deepEqual([r.el('v3-doppler-leg').hidden, r.el('v3-doppler-note').hidden], [false, true]);
      r.profile({ parcels: [] });
      assert.deepEqual([r.group.visible, r.suppressed(), r.el('v3-doppler-leg').hidden, r.el('v3-doppler-note').hidden], [false, false, true, false]);
    });
  });

  it('draws partly covered gas in its place on a ray drawn the other way, and keeps the plain ray', async () => {
    // cell axes to world: x is world y, y is world z, z is world x; the library draws the ray end to end the other way
    const frame = { xhat: [0, 1, 0], yhat: [0, 0, 1], Lhat: [1, 0, 0] };
    await withRibbon((r) => {
      r.state.enabled = true;
      const parcels = [0.6, 0.65, 0.7].map((s) => ({ s_frac: s, v_los_kms: 200, log_nh: -4, weight: 0.5 }));
      r.profile({ parcels, p0: [5, 0, -100], p1: [5, 0, 100] });
      const at = Array.from(r.line.geometry.attributes.position.array, (v) => Math.round(v * 1e3) / 1e3);
      assert.deepEqual(at, [20, 5, 0, 30, 5, 0, 40, 5, 0]);
      const [red0, , blue0] = r.line.geometry.attributes.color.array;
      assert.ok(red0 > blue0, 'the velocity keeps its sign');
      assert.equal(r.suppressed(), false, 'the plain ray stays where nothing was sampled');
      assert.ok(Math.abs(r.drawnT(0.6) - 0.4) < 1e-9, 'the highlight marker finds the same place on the drawn ray');
      r.profile({ parcels });
      assert.equal(r.group.visible, false, 'no ribbon without the ray it was cast on');
    }, '', { p0: [100, 5, 0], p1: [-100, 5, 0] }, frame);
  });

  it('puts a bead on the strongest gas wherever it lies, the ends of the ray included', async () => {
    await withRibbon((r) => {
      r.state.enabled = true;
      const parcels = [1, 0.2, 0.1, 0.3, 0.2, 0.1, 0.9, 0.2].map((weight, i) => ({ s_frac: i / 8, v_los_kms: 10, log_nh: -4, weight }));
      r.profile({ parcels, p0: [0, 0, -10], p1: [0, 0, 10] });
      const z = Array.from(r.beads.geometry.attributes.position.array).filter((_, i) => i % 3 === 2);
      assert.ok(z.includes(-10) && z.includes(5), `beads at ${z}`);
      assert.ok(z.every((v) => v <= 7.5), 'none beyond the last sample');
    });
  });

  it('the ray a profile was cast on goes with it from the Spectra pane to the 3D page', async () => {
    await withDom(async ({ window }) => {
      const pane = new SpectraPane({ deferInitialCast: true });
      const view = new AnalysisView({} as never);
      const sent: DopplerRayProfile[] = [];
      window.addEventListener('cgs:los-profile-updated', (e) => sent.push((e as unknown as CustomEvent).detail));
      const rayEndpoints = { p0: [4, 0, -20], p1: [4, 0, 20] };
      const st = store.get();
      const inner = pane as unknown as { syncAnalysisView(s: typeof st): void };
      Object.assign(inner, {
        analysisView: view,
        spectra: [{ ionId: 'HI_1216', label: 'H I 1216' }],
        lastSource: 'rust-local',
        lastCastParams: { object: st.activeObject, ray: st.ray, controls: st.spectraControls, rayEndpoints },
        lastLosProfile: [2, 6, 10].map((s) => ({ s_kpc: s, log_nh: -4, log_t: 5, log_z: -1, v_los_kms: s })),
      });
      try {
        inner.syncAnalysisView(st);
        assert.deepEqual(sent.at(-1)!.parcels.map((p) => p.s_frac), [0.55, 0.65, 0.75]);
        const posted: Array<Record<string, unknown>> = [];
        (Viewport3D.prototype as unknown as { postDopplerRayProfile(p: unknown): void }).postDopplerRayProfile.call({ post: (m: Record<string, unknown>) => posted.push(m) }, sent.at(-1));
        assert.deepEqual([posted[0].p0, posted[0].p1], [rayEndpoints.p0, rayEndpoints.p1]);
      } finally {
        view.destroy();
        pane.destroy();
      }
    });
  });

  it('a field change shows the new coarse level whole at once; only finer detail fades in', () => {
    for (const v of VIEWERS) {
      const fade = slice(read(`portals/${v}/js/viewer3d.js`), 'const now = performance.now(), fade = ', 'FADE.set(slot[i], now); } } };') + 'FADE.set(slot[i], now); } } };';
      const have = { x: 1, y: 1, z: 1 };
      const U = { g0: { value: 'old0' }, g1: { value: 'old1' }, g2: { value: 'old2' } };
      new Function('U', 'have', 'SLOT', 'RM', 'FADE',
        `const haveOf = () => have, reduced = () => false, isSoftGL = false, winChanged = false, wInstant = false; ${fade}
         ['new0', 'new1'].forEach((t, i) => fade(SLOT.gas, i, t, true)); fade(SLOT.gas, 2, null, false);`,
      )(U, have, { gas: ['g0', 'g1', 'g2'] }, {}, new Map([['init:g0', 1]]));
      assert.deepEqual([U.g0.value, U.g1.value, have], ['new0', 'new1', { x: 1, y: 0.001, z: 0 }], v);
    }
  });

  it('has no velocity formula left, and the CGM viewer tells its live line mode', () => {
    assert.doesNotMatch(page, /buildFallbackDopplerParcels|vCirc/);
    for (const v of VIEWERS) assert.doesNotMatch(read(`portals/${v}/js/viewer3d.js`), /sampleRayVelocityProfile|vCirc/);
    // A getter inside Object.assign is read once: the page then always saw the first mode, "none".
    const cgm = read('portals/cgm/js/viewer3d.js');
    assert.doesNotMatch(slice(cgm, '  Object.assign(viewer, {getSceneSnapshot', '    dispose() {'), /\bget \w+\(\)/);
    assert.match(slice(cgm, '  const viewer = {webgl2: true', '\n  };'), /get linesMode\(\) \{ return linesMode; \}/);
  });

  it('the app takes the profile back as soon as another ray is cast, and sends it again for the first ray', async () => {
    await withDom(async ({ window }) => {
      const view = new AnalysisView({} as never);
      const sent: unknown[] = [];
      window.addEventListener('cgs:los-profile-updated', (e) => sent.push((e as unknown as CustomEvent).detail));
      const ray = { p0: [4, 0, -20] as [number, number, number], p1: [4, 0, 20] as [number, number, number] };
      const los = [-10, 0, 10].map((s) => ({ s_kpc: s, log_nh: -4, log_t: 5, log_z: -1, v_los_kms: 2 * s }));
      try {
        view.setLosProfile(los, ray);
        view.holdDopplerRay();
        assert.equal(sent.at(-1), null, 'before the new cast answers');
        view.setLosProfile(null);
        view.setLosProfile(los, ray);
        assert.deepEqual(sent.map((d) => (d as { parcels: unknown[] } | null)?.parcels.length ?? null), [3, null, 3]);
      } finally {
        view.destroy();
      }
    });
  });
});

describe('R200c in the 3D page', () => {
  it('the app sends R200c only when the object has one, and the box half length under its own name', () => {
    for (const local of [{}, { vizBaseUrl: undefined }]) {
      assert.deepEqual((({ r200c, half_box_kpc }) => ({ r200c, half_box_kpc }))(params({ ...local, r200c: undefined, boxSize: 320, unit: 'kpc' })), { r200c: null, half_box_kpc: 160 });
      assert.equal(params({ ...local, r200c: 211 }).r200c, 211);
      assert.equal(params({ ...local, r200c: undefined, boxSize: 8, unit: 'Mpc' }, 'ICM').half_box_kpc, 4000);
    }
    // these entries hold a share of their box as r200c
    for (const s of ['ISM', 'IGM'] as const) assert.equal(params({}, s).r200c, null);
  });

  it('the page never turns the box into an R200c', () => {
    const src = slice(page, 'const sentR200cKpc', 'class UnifiedStudioApp') + slice(page, 'class UnifiedStudioApp', 'const app = new');
    const app = (q: string) =>
      new Function('qs', 'mode', 'vizCfg', 'ION_FALLBACK', `${src}; return new UnifiedStudioApp();`)(new URLSearchParams(q), 'local', {}, []);
    const none = app('half_box_kpc=160');
    assert.deepEqual([none.halfKpc, none.config.galaxy.R200c_kpc, none.config.frame.R200c_kpc], [160, null, null]);
    const known = app('half_box_kpc=160&r200c=100');
    assert.deepEqual([known.halfKpc, known.config.galaxy.R200c_kpc], [100, 100]);
    // the manifest of a local file and of a box carries a share of the box
    const opt = page.match(/\.\.\.\((scale === "IGM"[^\n]*)\),\n/)![1];
    const sent = (scale: string, mode: string, r: number | null) => new Function('scale', 'mode', 'sentR200cKpc', `return (${opt});`)(scale, mode, r);
    assert.deepEqual([sent('IGM', 'hosted', 5), sent('ISM', 'local', 5), sent('CGM', 'local', null), sent('ICM', 'local', 900), sent('CGM', 'hosted', null)],
      [{ r200cKpc: null }, { r200cKpc: null }, { r200cKpc: null }, { r200cKpc: 900 }, {}]);
    for (const v of VIEWERS) assert.match(read(`portals/${v}/js/viewer3d.js`), /if \(opts\.r200cKpc !== undefined\) frame\.R200c = opts\.r200cKpc;/);
  });

  it('the guide ring keeps a round radius and names no R200c without one', () => {
    for (const v of VIEWERS) {
      const src = read(`portals/${v}/js/viewer3d.js`);
      assert.doesNotMatch(src, /246\.35/);
      const legend = { innerHTML: '' };
      const scaled: number[] = [];
      const run = (R200c: number | null) => {
        scaled.length = 0;
        new Function('frame', 'ring', 'arrow', 'camera', 'stage', 'hVis', 'q', 'boxScale', 'fmtLenKpc', 'SCALE_CANDIDATES',
          `let ringR = 0; ${slice(src, 'function guideFit() {', '  /* tune4: 0 in close views')}; guideFit();`)(
          { R200c }, { quaternion: { copy() {} }, scale: { setScalar: (r: number) => scaled.push(r) } }, { setLength() {} }, {},
          { clientWidth: 600, clientHeight: 600 }, () => 300, () => legend, 1, (r: number) => `${r} kpc`, [50, 100, 200, 500]);
        return legend.innerHTML;
      };
      assert.match(run(null), /guides: ring 200 kpc<br>/, v);
      assert.deepEqual(scaled, [200], `${v}: ring of unit radius`);
      assert.match(run(210), /ring R<sub>200c<\/sub> = 210 kpc/, v);
      assert.deepEqual(scaled, [210]);
      assert.match(run(900), /ring 200 kpc \(R<sub>200c<\/sub> = 900 kpc is off-screen\)/, v);
    }
    const ov = slice(read('portals/cgm/js/viewer3d.js'), 'function setStudioOverlays(', 'function setCameraControls(');
    const shown = (R200c: number | null) => {
      const g = [{ visible: false }, { visible: false }];
      const rings: unknown[] = [];
      new Function('frame', 'virialWireSphere', 'impactRingsGroup', 'triadGroup', 'setGuides', 'setLines', 'render', `${ov}; setStudioOverlays({ showVirialSphere: true, showImpactRings: true, showVelocityVectors: true });`)(
        { R200c }, ...g, {}, (o: { ring: unknown }) => rings.push(o.ring), () => {}, () => {});
      return [...g.map((x) => x.visible), ...rings];
    };
    assert.deepEqual(shown(null), [false, false, false]);
    assert.deepEqual(shown(210), [true, true, true]);
  });

  it('saved pictures and captions leave it out', () => {
    const viewer = (R200c: number | null) => ({ frame: { R200c }, app: { config: { galaxy: { sim: 'X', subhalo_id: '1' } } }, getSceneSnapshot: () => ({}) });
    const all = (R: number | null) => [buildFigureVisualCaption(viewer(R)), buildLatexCaption(viewer(R)), formatGalaxyHeaderLines(sceneMeta(viewer(R))).line2];
    assert.equal(sceneMeta(viewer(null)).R200c, null);
    for (const t of all(null)) assert.doesNotMatch(t, /200|kpc\)|undefined|null|NaN/);
    for (const t of all(210)) assert.match(t, /R_\{200\\mathrm\{c\}\} = 210/);
  });

  it('a galaxy without R200c keeps its face-on and edge-on views, and loses only what needs the radius', () => {
    const rules = view3dControlRules({ scale: 'CGM', hostR200cKpc: null });
    assert.deepEqual([rules.halo, rules.r200c], [null, 'No R200c for this object']);
    assert.equal(view3dControlRules({ scale: 'CGM', hostR200cKpc: 210 }).r200c, null);
    assert.equal(view3dControlRules({ scale: 'IGM', hostR200cKpc: 210 }).r200c, 'No host halo in a cosmic-web box');
    assert.match(page, /r200c: \["#v3-dm-halo"\]/);
    assert.equal(STUDIO_RULE_TARGETS.r200c.length, 3);
  });
});
