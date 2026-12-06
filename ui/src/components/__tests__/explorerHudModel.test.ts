import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  beamCardState,
  buildBeamReadout,
  ELEMENT_PLAIN_NAME,
  EXPLORER_LAYER_STORE_FIELD,
  explorerEntryLayer,
  explorerLayerForField,
  SPECTRA_SOURCE_LABEL,
  wireExplorerEntry,
  type SpectraCastDetail,
} from '../explorerHudModel';
// @ts-expect-error -- plain JS shared portal module
import { EXPLORER_LAYERS } from '../../../../portals/shared/js/view3d_rules.js';
import type { IonSpectrum, LosProfileSample, UiMode } from '../../types';
import { IONS_16 } from '../../data/catalog';

const root = resolve(process.cwd(), 'src');
const read = (rel: string): string => readFileSync(resolve(root, rel), 'utf8');

const typesSrc = read('types.ts');
const fieldUnion = typesSrc.match(/export type FieldId =([\s\S]*?);/)![1];
const FIELD_IDS = new Set([...fieldUnion.matchAll(/'([^']+)'/g)].map((m) => m[1]));

function ion(ionId: string, logN: number, label = ionId): IonSpectrum {
  const empty = new Float32Array(0);
  return {
    ionId,
    label,
    band: 'UV',
    wavelengthA: 1000,
    velocity: empty,
    intrinsic: empty,
    noisy: empty,
    voigtFit: empty,
    logNTotal: logN,
    ewMilliA: 0,
    components: [],
  } as unknown as IonSpectrum;
}

function cast(over: Partial<SpectraCastDetail>): SpectraCastDetail {
  return { objectId: 'obj', source: 'rust-local', spectra: [], losProfile: null, hostedImpactKpc: null, error: null, ...over };
}

describe('Explorer layer to store field', () => {
  it('covers exactly the layers the iframe knows', () => {
    assert.deepEqual(Object.keys(EXPLORER_LAYER_STORE_FIELD).sort(), Object.keys(EXPLORER_LAYERS).sort());
  });

  it('writes the iframe layer quantity, or nothing when it is not a store FieldId', () => {
    for (const [layer, spec] of Object.entries(EXPLORER_LAYERS) as [string, { fields: string[] }][]) {
      const field = EXPLORER_LAYER_STORE_FIELD[layer as keyof typeof EXPLORER_LAYER_STORE_FIELD];
      const firstStoreField = spec.fields.find((f) => FIELD_IDS.has(f)) ?? null;
      assert.equal(field, firstStoreField, `${layer} must write ${firstStoreField}`);
      if (field !== null) assert.equal(field, spec.fields[0], `${layer} must write the iframe's first field`);
    }
  });

  it('never writes the old stand-ins (velocity as O VI, magnetic as thermal pressure)', () => {
    assert.equal(EXPLORER_LAYER_STORE_FIELD.velocity, null);
    assert.equal(EXPLORER_LAYER_STORE_FIELD.magnetic, null);
    const hud = read('components/ExplorerHud.ts');
    assert.doesNotMatch(hud, /fieldId:/, 'LAYER_SPECS must not carry a hand-written field');
    assert.match(hud, /if \(field && store\.get\(\)\.activeField !== field\) store\.patch\(\{ activeField: field \}\)/);
  });

  it('maps fields back to a layer for entry sync', () => {
    assert.equal(explorerLayerForField('T'), 'temperature');
    assert.equal(explorerLayerForField('Z'), 'metals');
    assert.equal(explorerLayerForField('nH'), 'density');
    assert.equal(explorerLayerForField('HI'), 'density');
    assert.equal(explorerLayerForField('OVI'), null);
  });

  it('re-derives the pill on entry only when research changed the field', () => {
    // research switched to T after the user left on velocity: show temperature
    assert.equal(explorerEntryLayer('velocity', 'T', 'nH'), 'temperature');
    // field unchanged since the pick (e.g. a ?layer=velocity deep link): keep the pick
    assert.equal(explorerEntryLayer('velocity', 'nH', 'nH'), 'velocity');
    // current layer already shows the field
    assert.equal(explorerEntryLayer('starlight', 'nH', 'T'), 'starlight');
    // no layer shows the new field: keep the pill, the HUD re-posts it so the view matches
    assert.equal(explorerEntryLayer('density', 'OVI', 'nH'), 'density');
  });
});

describe('Starlight beam readout', () => {
  it('lists nothing when the cast returned no spectra (no fallback elements)', () => {
    const r = buildBeamReadout(cast({ spectra: [] }));
    assert.deepEqual(r.chips, []);
    const hud = read('components/ExplorerHud.ts');
    assert.doesNotMatch(hud, /detected\.add\('Hydrogen'\)/);
    assert.doesNotMatch(hud, /Detected Elements/);
    assert.doesNotMatch(hud, /11\.8/, 'no uncited detection threshold');
  });

  it('ranks elements by the strongest ion column and keeps the value in the tooltip', () => {
    const r = buildBeamReadout(
      cast({ spectra: [ion('HI_1216', 14.2, 'H I 1216'), ion('OVI_1032', 13.9, 'O VI 1032'), ion('OVII_21', 15.1, 'O VII 21.6'), ion('CIV_1548', Number.NaN)] }),
    );
    assert.deepEqual(r.chips.map((c) => c.name), ['Oxygen', 'Hydrogen']);
    assert.equal(r.chips[0].tooltip, 'O VII 21.6: log N = 15.10');
  });

  it('caps the chip count without dropping a stronger element', () => {
    const r = buildBeamReadout(
      cast({ spectra: ['HI', 'MgII', 'SiII', 'CII', 'NV', 'OVI'].map((p, i) => ion(`${p}_x`, 12 + i)) }),
      5,
    );
    assert.equal(r.chips.length, 5);
    assert.equal(r.chips[0].name, 'Oxygen');
    assert.ok(!r.chips.some((c) => c.name === 'Hydrogen'));
  });

  it('labels every source and reports temperature only from the sightline profile', () => {
    for (const src of ['rust-local', 'hf-cloud', 'synthetic'] as const) {
      assert.equal(buildBeamReadout(cast({ source: src })).sourceLabel, SPECTRA_SOURCE_LABEL[src]);
    }
    assert.equal(
      buildBeamReadout(cast({ source: 'rust-local', procedural: true })).sourceLabel,
      'Procedural model, not simulation data',
    );
    assert.match(SPECTRA_SOURCE_LABEL.synthetic, /Synthetic/);
    assert.equal(buildBeamReadout(cast({ losProfile: null })).temperature, null);
    const prof = [4.0, 6.2, Number.NaN].map((t) => ({ s_kpc: 0, log_nh: -3, log_t: t, log_z: 0, v_los_kms: 0 }) as LosProfileSample);
    assert.equal(buildBeamReadout(cast({ losProfile: prof })).temperature, '10,000 K to 1.6 million K');
    // cold ISM cells keep two significant figures; log_t = 0 is raycast.rs's non-finite/sub-1 K sentinel
    const cold = [1.5, 0, 4.2].map((t) => ({ s_kpc: 0, log_nh: 1, log_t: t, log_z: 0, v_los_kms: 0 }) as LosProfileSample);
    assert.equal(buildBeamReadout(cast({ losProfile: cold })).temperature, '32 K to 16,000 K');
    const sentinelOnly = [0].map((t) => ({ s_kpc: 0, log_nh: 1, log_t: t, log_z: 0, v_los_kms: 0 }) as LosProfileSample);
    assert.equal(buildBeamReadout(cast({ losProfile: sentinelOnly })).temperature, null);
  });

  it('names the element of every ion the engines can return, so none is dropped from the ranking', () => {
    const rustSrc = readFileSync(resolve(process.cwd(), '../crates/cgs-core/src/ionization.rs'), 'utf8');
    const table = rustSrc.slice(rustSrc.indexOf('pub const ION_SPECS'), rustSrc.indexOf('impl IonId'));
    const rustIons = [...table.matchAll(/name: "([A-Za-z]+)"/g)].map((m) => m[1]);
    assert.ok(rustIons.length >= 16, 'ION_SPECS parse');
    for (const prefix of [...rustIons, ...IONS_16.map((t) => t.id.split('_')[0])]) {
      assert.ok(ELEMENT_PLAIN_NAME[prefix], `${prefix} has no element name`);
    }
  });

  it('fills only from a settled cast of the active object', () => {
    const hud = read('components/ExplorerHud.ts');
    // previous object's cast, a cast still in flight, or none yet: pending, never the old ions
    assert.equal(beamCardState(false, cast({ objectId: 'old', spectra: [ion('HI_1216', 14)] }), 'new'), 'pending');
    assert.equal(beamCardState(true, cast({ spectra: [ion('HI_1216', 14)] }), 'obj'), 'pending');
    assert.equal(beamCardState(false, null, 'obj'), 'pending');
    assert.equal(beamCardState(false, cast({ error: 'server down' }), 'obj'), 'error');
    assert.equal(beamCardState(false, cast({ error: 'partial', spectra: [ion('HI_1216', 14)] }), 'obj'), 'ready');
    assert.match(hud, /const cardState = beamCardState\(this\.beamPending, cast, obj\.id\);/);
    assert.match(hud, /changed\.has\('ray'\) \|\| changed\.has\('activeObject'\)/);
    assert.doesNotMatch(hud, /scheduleBeamRefresh/, 'no timer-based refresh');
    assert.doesNotMatch(hud, /traveled/, 'the box size is not the beam path');
    const pane = read('components/SpectraPane.ts');
    assert.equal((pane.match(/dispatchSpectraCast\(\{/g) ?? []).length, 2, 'success and failure both settle the card');
  });
});

describe('Explorer entry paths', () => {
  function fakeStore() {
    const subs: ((s: { uiMode: UiMode }, c: Set<string>) => void)[] = [];
    return {
      subscribe: (fn: (s: { uiMode: UiMode }, c: Set<string>) => void) => void subs.push(fn),
      emit: (uiMode: UiMode, keys = ['uiMode']) => subs.forEach((fn) => fn({ uiMode }, new Set(keys))),
    };
  }

  it('mounts the HUD and runs entry work for a raw store flip (hash or mission path)', async () => {
    const st = fakeStore();
    const calls: string[] = [];
    wireExplorerEntry({
      subscribe: st.subscribe,
      onEnter: () => calls.push('enter'),
      mount: async () => void calls.push('mount'),
      fallback: () => calls.push('fallback'),
    });
    st.emit('research');
    st.emit('explorer', ['activeField']);
    assert.deepEqual(calls, []);
    st.emit('explorer');
    await Promise.resolve();
    assert.deepEqual(calls, ['enter', 'mount']);
  });

  it('falls back to research when the HUD cannot load', async () => {
    const st = fakeStore();
    const calls: string[] = [];
    wireExplorerEntry({
      subscribe: st.subscribe,
      onEnter: () => calls.push('enter'),
      mount: () => Promise.reject(new Error('chunk')),
      fallback: () => calls.push('fallback'),
    });
    st.emit('explorer');
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(calls, ['enter', 'fallback']);
  });

  it('main.ts wires every entry through one place and the mission uses setUiMode', () => {
    const main = read('main.ts');
    assert.match(main, /wireExplorerEntry\(\{[\s\S]*?modalManager\.closeAll\(\{ silent: true, includeNonExclusive: true \}\)[\s\S]*?activateWorkspace\('cgm'\)[\s\S]*?mount: ensureExplorerHudMounted/);
    assert.match(main, /onStartMissionBeginnerHalo: \(\) => \{\s*setUiMode\('explorer'/);
  });

  it('leaving explorer re-posts research field and star settings to the iframe', () => {
    const vp = read('components/Viewport3D.ts');
    assert.match(
      vp,
      /if \(state\.uiMode !== 'explorer'\) \{[\s\S]*?this\.pendingExplorerLayer = null;\s*this\.setSpecies\(state\.activeField\);[\s\S]*?this\.setStarRender\(/,
    );
    const u3d = read('../../portals/unified3d/index.html');
    assert.match(u3d, /msg\.type === "cgs:set-species"[\s\S]{0,200}explorerLayerSeq\+\+;/);
    // gasMix is iframe-only state (STAR_MIX sets 0.14 for starlight): saved on first layer, restored on exit.
    assert.match(u3d, /if \(explorerSavedGasMix === null\) explorerSavedGasMix = viewer\.getSceneSnapshot\?\.\(\)\?\.layers\?\.gasMix \?\? null;\s*viewer\?\.setStars\?\.\(STAR_MIX\[layerId\]\);/);
    assert.match(u3d, /if \(nextUiMode !== "explorer" && explorerSavedGasMix !== null\) \{\s*viewer\?\.setStars\?\.\(\{ gasMix: explorerSavedGasMix \}\);\s*explorerSavedGasMix = null;/);
  });

  it('3D errors stay visible in explorer', () => {
    const u3d = read('../../portals/unified3d/index.html');
    assert.match(u3d, /\[data-ui-mode="explorer"\] \.v3d-msg:not\(\.bad\) \{\s*display: none !important;/);
    assert.doesNotMatch(u3d, /\[data-ui-mode="explorer"\] \.v3d-msg \{/);
  });
});

describe('Explorer HUD layout and tour', () => {
  it('beam card scrolls instead of colliding and hides under the open picker', () => {
    const css = read('styles/explorer-hud.css');
    assert.match(css, /\.exp-beam-card \{[\s\S]*?max-height: calc\(100% - 102px - 120px\);\s*overflow-y: auto;/);
    assert.match(read('components/ExplorerHud.ts'), /this\.beamCardEl\.hidden = open \|\| !this\.beamCardOpen;/);
  });

  it('tour does not promise a hidden spectrum, honours gated controls, and names the object it opens', () => {
    const hud = read('components/ExplorerHud.ts');
    assert.doesNotMatch(hud, /Its spectrum is shown below/);
    assert.doesNotMatch(hud, /about a million kelvin/);
    assert.match(hud, /if \(!layerGated\) this\.selectLayer\(step\.layer\);/);
    assert.match(hud, /if \(!cameraGated\) \{/);
    assert.match(hud, /Tour the \$\{tourStop\.title\}/);
  });
});
