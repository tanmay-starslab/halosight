import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { computeFitsCanvasHudLayout, FitsWorkspace } from '../components/FitsWorkspace';
import {
  applyMapOptions,
  DEFAULT_MAPS2D_PREFS,
  hostedMapLimits,
  HSML_PRESETS,
  hsmlPresetOf,
  mapOptionTags,
  optionApplicability,
  parseMapsLimits,
  sanitizeMaps2DPrefs,
  type Maps2DPrefs,
} from '../lib/maps2dControls';
import { hostedErrorInfo } from '../lib/hostedCells';
import { MAP_2D_FIELD_BY_ID } from '../lib/fitsFieldMeta';
import { buildLive2DMapRequest } from '../lib/fitsWorkspaceSync';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import type { CosmicObject } from '../types';

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** What `GET /api/maps/limits` answers now: no data carries halo membership. */
const LIMITS = {
  min_pix: 16,
  max_pix: 2048,
  methods: ['column', 'weighted', 'slice', 'maxip', 'minip', 'histo', 'histo_maxip', 'histo_minip', 'voronoi_slice'],
  capabilities: { hsml_fac: true, hsml_presets: true, cell_sets: true, depth: true },
  cell_sets: [
    { id: 'all', label: 'All loaded cells', available: true, reason: null },
    { id: 'fof', label: 'FoF halo', available: false, reason: 'not available for this data' },
    { id: 'subhalo', label: 'Bound to subhalo', available: false, reason: 'not available for this data' },
  ],
};
const STARS = [{ id: 'gas', label: 'Gas', available: true, count: 10, fields: [] }, { id: 'star', label: 'Stars', available: true, count: 5, fields: ['mass'] }];
const lim = parseMapsLimits(LIMITS);
const withSets = parseMapsLimits({ ...LIMITS, cell_sets: LIMITS.cell_sets.map((c) => ({ ...c, available: true })) });
const P = (over: Partial<Maps2DPrefs>): Maps2DPrefs => ({ ...DEFAULT_MAPS2D_PREFS, ...over });
const body = (field: 'nH' | 'T' | 'sigma_gas' | 'sigma_gas_cgs' = 'nH') => buildLive2DMapRequest(field, 'xy', 'CGM', 256, 2, true, undefined, undefined, undefined, 2048);

describe('2D maps temet options: request body', () => {
  it('the two smoothing presets are HaloSight 1 and temet 1.25, anything else is custom', () => {
    assert.deepEqual(HSML_PRESETS, [{ id: 'halosight', fac: 1 }, { id: 'temet', fac: 1.25 }]);
    assert.equal(hsmlPresetOf(1), 'halosight');
    assert.equal(hsmlPresetOf(1.25), 'temet');
    assert.equal(hsmlPresetOf(1.3), 'custom');
    assert.equal('hsml_fac' in applyMapOptions(body(), P({ hsmlFac: 1 }), lim), false);
    assert.equal(applyMapOptions(body(), P({ hsmlFac: 1.25 }), lim).hsml_fac, 1.25);
  });

  it('nearest bin maximum and minimum are sent and carry no kernel or smoothing length', () => {
    for (const method of ['histo_maxip', 'histo_minip'] as const) {
      const b = applyMapOptions(body('T'), P({ method, hsmlFac: 1.25, deposition: 'exact_cubic', depthKpc: 50 }), lim);
      assert.equal(b.method, method);
      assert.equal('hsml_fac' in b, false);
      assert.equal('deposition' in b, false);
      assert.equal(b.depth_kpc, 50);
      const ap = optionApplicability(method, 'ortho');
      assert.deepEqual([ap.hsml, ap.kernel, ap.depth], [false, false, true]);
    }
    // an older server that lacks them keeps the toolbar method
    const old = parseMapsLimits({ ...LIMITS, methods: ['column', 'weighted', 'histo'] });
    assert.equal(applyMapOptions(body('T'), P({ method: 'histo_maxip' }), old).method, 'weighted');
  });

  it('gas surface density is a column in both units, and N_H is no longer called a surface density', () => {
    assert.equal(body('sigma_gas').method, 'column');
    assert.equal(body('sigma_gas').field, 'sigma_gas');
    assert.equal(body('sigma_gas_cgs').field, 'sigma_gas_cgs');
    assert.equal(MAP_2D_FIELD_BY_ID.sigma_gas.unit, 'log₁₀(M☉ kpc⁻²)');
    assert.equal(MAP_2D_FIELD_BY_ID.sigma_gas_cgs.unit, 'log₁₀(g cm⁻²)');
    assert.equal(MAP_2D_FIELD_BY_ID.nH.label, 'Hydrogen Column');
  });

  it('a halo cell set is sent only when the server says the data has it', () => {
    assert.deepEqual(lim.cellSets, []);
    assert.equal('cell_set' in applyMapOptions(body(), P({ cellSet: 'subhalo' }), lim), false);
    assert.deepEqual(withSets.cellSets, ['fof', 'subhalo']);
    assert.equal(applyMapOptions(body(), P({ cellSet: 'subhalo' }), withSets).cell_set, 'subhalo');
    assert.equal('cell_set' in applyMapOptions(body(), P({ cellSet: 'all' }), withSets), false);
    assert.equal(sanitizeMaps2DPrefs({ cellSet: 'galaxy' }).cellSet, 'all');
    assert.equal(sanitizeMaps2DPrefs({ cellSet: 'fof' }).cellSet, 'fof');
    assert.deepEqual(parseMapsLimits({ ...LIMITS, cell_sets: 'x' }).cellSets, []);
  });

  it('a star map never carries a gas cell set', () => {
    const stars = parseMapsLimits({ ...LIMITS, cell_sets: LIMITS.cell_sets.map((c) => ({ ...c, available: true })), particle_types: STARS });
    const b = applyMapOptions(body(), P({ cellSet: 'subhalo', particle: 'star' }), stars);
    assert.deepEqual([b.particle, 'cell_set' in b], ['star', false]);
    assert.equal(applyMapOptions(body(), P({ cellSet: 'subhalo' }), stars).cell_set, 'subhalo');
  });

  it('temet maximum and minimum are sent with the smoothing factor and no kernel', () => {
    const l = parseMapsLimits({ ...LIMITS, methods: [...LIMITS.methods, 'maxip_temet', 'minip_temet'] });
    for (const method of ['maxip_temet', 'minip_temet'] as const) {
      const b = applyMapOptions(body('T'), P({ method, hsmlFac: 1.25, deposition: 'exact_cubic' }), l);
      assert.deepEqual([b.method, b.hsml_fac, 'deposition' in b], [method, 1.25, false]);
      assert.equal(sanitizeMaps2DPrefs({ method }).method, method);
      assert.equal(applyMapOptions(body('T'), P({ method }), lim).method, 'weighted');
    }
  });

  it('temet smoothing is asked by name, because the factor alone scales the kernel of particle data', () => {
    const l = parseMapsLimits({ ...LIMITS, capabilities: { ...LIMITS.capabilities, hsml_fac: true, smoothing_preset: true } });
    const b = applyMapOptions(body(), P({ hsmlFac: 1.25 }), l);
    assert.deepEqual([b.smoothing_preset, b.hsml_fac], ['temet', 1.25]);
    assert.equal('smoothing_preset' in applyMapOptions(body(), P({ hsmlFac: 1 }), l), false);
    assert.equal('smoothing_preset' in applyMapOptions(body(), P({ hsmlFac: 1.6 }), l), false);
    const old = parseMapsLimits({ ...LIMITS, capabilities: { ...LIMITS.capabilities, hsml_fac: true } });
    assert.equal('smoothing_preset' in applyMapOptions(body(), P({ hsmlFac: 1.25 }), old), false);
  });

  it('over the work limit the temet rule does not offer Fast, which has no effect on it', () => {
    const e = hostedErrorInfo('exact_budget_exceeded', { suggestion: 'maxip_or_minip' });
    assert.equal(e?.action, null);
    assert.match(e?.text ?? '', /plain Maximum or Minimum/);
    assert.equal(hostedErrorInfo('exact_budget_exceeded', { suggestion: 'fast' })?.action, 'fast');
  });

  it('a hosted object never gets a halo cell set, whatever local file the server holds', () => {
    assert.deepEqual(hostedMapLimits(withSets).cellSets, []);
    assert.equal('cell_set' in applyMapOptions(body(), P({ cellSet: 'subhalo' }), hostedMapLimits(withSets)), false);
  });

  it('the badge has room for the longest provenance line at laptop size', () => {
    // the source comes last and may be cut; the tags may not
    const longest = 'Subsampled 1 in 8   temet smoothing   Subhalo 123456, partly loaded';
    // the canvas at 1024 by 768, and 6 px per character of the 10 px monospace badge
    const { provenanceRect, mapRect } = computeFitsCanvasHudLayout(540, 547, 1);
    assert.ok(provenanceRect.w >= longest.length * 5.8 + 12, `${provenanceRect.w}`);
    assert.ok(provenanceRect.w <= mapRect.w);
  });

  it('the badge names the smoothing and the cell set only when they are not the defaults', () => {
    assert.deepEqual(mapOptionTags({ smoothing_preset: 'halosight', hsml_fac: 1, cell_set_label: 'All loaded cells' }), []);
    assert.deepEqual(mapOptionTags({ smoothing_preset: 'none' }), []);
    assert.deepEqual(mapOptionTags({ smoothing_preset: 'temet', hsml_fac: 1.25, cell_set_label: 'All hosted cells' }), ['temet smoothing', 'All hosted cells']);
    assert.deepEqual(mapOptionTags({ smoothing_preset: 'custom', hsml_fac: 2 }), ['Smoothing 2']);
    assert.deepEqual(mapOptionTags({ smoothing_preset: 'halosight', deposition_reason: 'one grid cell in 8.000 was loaded, so the boxes leave gaps' }), ['Round kernels']);
    assert.deepEqual(mapOptionTags({ smoothing_preset: 'custom', hsml_fac: 'x', cell_set_label: 7 }), []);
  });
});

describe('2D maps temet options: mounted workspace', () => {
  interface Call {
    url: string;
    body: Record<string, unknown> | null;
  }
  const mount = async (limits: unknown, fn: (fw: FitsWorkspace, calls: Call[]) => Promise<void>) =>
    withDom(async ({ document }) => {
      const calls: Call[] = [];
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
      globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
        const url = String(input);
        const b = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
        calls.push({ url, body: b });
        if (url.endsWith('/api/maps/limits')) return json(limits);
        if (url.endsWith('/api/maps/render')) {
          const n = Number(b?.n_pix);
          return json({ width: n, height: n, values: Array.from({ length: n * n }, (_, i) => (i % 7) / 7), snapshot_name: 'live-x', half_extent_kpc: 100 });
        }
        return json({}, 404);
      }) as typeof fetch;
      const prevObj = store.get().activeObject;
      store.selectObject({ ...prevObj, id: 'native-a', name: 'Native A', vizBaseUrl: undefined, vizManifestUrl: undefined });
      const fw = new FitsWorkspace();
      document.body.append(fw.el);
      fw.setActive(true);
      await tick(60);
      try {
        await fn(fw, calls);
      } finally {
        fw.destroy();
        store.selectObject(prevObj);
      }
    });
  const sel = (fw: FitsWorkspace, slot: string) => fw.el.querySelector<HTMLSelectElement>(`[data-slot="${slot}"]`)!;
  const choose = async (fw: FitsWorkspace, slot: string, v: string) => {
    sel(fw, slot).value = v;
    sel(fw, slot).dispatchEvent(new Event('change'));
    await tick();
  };
  const last = (calls: Call[]) => calls.filter((c) => c.url.endsWith('/api/maps/render')).pop()?.body;

  it('the smoothing preset sets the size factor, and a typed factor shows as custom', async () => {
    await mount(LIMITS, async (fw, calls) => {
      assert.equal(sel(fw, 'hsml-preset-select').value, 'halosight');
      await choose(fw, 'hsml-preset-select', 'temet');
      assert.equal(last(calls)?.hsml_fac, 1.25);
      assert.equal(fw.el.querySelector<HTMLInputElement>('[data-slot="hsml-input"]')!.value, '1.25');
      const inp = fw.el.querySelector<HTMLInputElement>('[data-slot="hsml-input"]')!;
      inp.value = '1.7';
      inp.dispatchEvent(new Event('change'));
      await tick();
      assert.equal(sel(fw, 'hsml-preset-select').value, 'custom');
      await choose(fw, 'hsml-preset-select', 'halosight');
      assert.equal('hsml_fac' in (last(calls) ?? {}), false);
      assert.equal(inp.value, '1');
      // a method with no smoothing length turns the preset off and says why
      await choose(fw, 'method-select', 'histo_maxip');
      assert.equal(last(calls)?.method, 'histo_maxip');
      assert.equal(sel(fw, 'hsml-preset-select').disabled, true);
      assert.equal(sel(fw, 'hsml-preset-select').getAttribute('data-tooltip'), 'This method has no smoothing length');
      assert.match(sel(fw, 'method-select').getAttribute('data-tooltip') ?? '', /pixels finer than the cells stay empty/);
    });
  });

  it('halo cell sets are offered only where the data has them, with the reason otherwise', async () => {
    const opt = (fw: FitsWorkspace, v: string) => sel(fw, 'cell-set-select').querySelector<HTMLOptionElement>(`option[value="${v}"]`)!;
    await mount(LIMITS, async (fw, calls) => {
      assert.deepEqual(['all', 'fof', 'subhalo'].map((v) => opt(fw, v).disabled), [false, true, true]);
      assert.equal(sel(fw, 'cell-set-select').value, 'all');
      assert.equal(sel(fw, 'cell-set-select').getAttribute('data-tooltip'), 'FoF halo and subhalo sets are not available for this data');
      assert.equal('cell_set' in (last(calls) ?? {}), false);
      assert.equal(fw.el.querySelector('[data-slot="maps-settings"]')!.querySelectorAll('[title]').length, 0);
    });
    await mount({ ...LIMITS, particle_types: STARS, cell_sets: LIMITS.cell_sets.map((c) => ({ ...c, available: true })) }, async (fw, calls) => {
      assert.deepEqual(['fof', 'subhalo'].map((v) => opt(fw, v).disabled), [false, false]);
      await choose(fw, 'cell-set-select', 'subhalo');
      assert.equal(last(calls)?.cell_set, 'subhalo');
      assert.equal(sel(fw, 'cell-set-select').getAttribute('data-tooltip'), 'Which cells are mapped');
      // stars carry no halo membership: the sets switch off and nothing is refused, then come back with gas
      await choose(fw, 'particle-select', 'star');
      assert.deepEqual([last(calls)?.particle, 'cell_set' in (last(calls) ?? {})], ['star', false]);
      assert.deepEqual([opt(fw, 'subhalo').disabled, sel(fw, 'cell-set-select').value], [true, 'all']);
      assert.equal(sel(fw, 'cell-set-select').getAttribute('data-tooltip'), 'Star maps use every loaded star');
      await choose(fw, 'particle-select', 'gas');
      assert.equal(last(calls)?.cell_set, 'subhalo');
    });
  });

  for (const [what, next] of [['another object', { id: 'native-b', name: 'Native B' }], ['the same file with a crop', { cells: 1234 }]] as const)
  it(`opening ${what} asks again which cell sets its data has`, async () => {
    const live = { ...LIMITS, cell_sets: LIMITS.cell_sets };
    await mount(live, async (fw, calls) => {
      const off = () => sel(fw, 'cell-set-select').querySelector<HTMLOptionElement>('option[value="subhalo"]')!.disabled;
      assert.equal(off(), true);
      live.cell_sets = LIMITS.cell_sets.map((c) => ({ ...c, available: true }));
      store.selectObject({ ...store.get().activeObject, ...next } as CosmicObject);
      await tick(80);
      assert.equal(off(), false);
      await choose(fw, 'cell-set-select', 'subhalo');
      assert.equal(last(calls)?.cell_set, 'subhalo');
    });
  });
});
