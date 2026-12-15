import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { FitsWorkspace } from '../components/FitsWorkspace';
import {
  DEFAULT_MAPS2D_PREFS,
  applyMapOptions,
  parseMapsLimits,
  particleDisabledReason,
  sanitizeMaps2DPrefs,
  starFieldChoices,
} from '../lib/maps2dControls';
import { buildLive2DMapRequest } from '../lib/fitsWorkspaceSync';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const DM_REASON = 'dark matter particles (PartType1) are not loaded; only gas, stars and black holes are kept';
const limitsJson = (star: { available: boolean; fields: string[] }) => ({
  min_pix: 16,
  max_pix: 2048,
  methods: ['column', 'weighted', 'slice', 'maxip', 'minip'],
  capabilities: { rectangular_pixels: true, hsml_fac: true },
  particle_types: [
    { id: 'gas', label: 'Gas', available: true, count: 100, reason: null },
    {
      id: 'star', label: 'Stars', available: star.available, count: star.available ? 400 : 0, fields: star.fields,
      reason: star.available ? null : 'this snapshot has no star particles (PartType4)',
    },
    { id: 'dm', label: 'Dark matter', available: false, count: 0, reason: DM_REASON },
  ],
});

interface Call { url: string; body: Record<string, unknown> | null }
function stubFetch(limits: unknown): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/api/maps/limits')) return limits === null ? json({}, 404) : json(limits);
    if (url.endsWith('/api/maps/render')) {
      const n = Number((calls[calls.length - 1].body as { n_pix: number }).n_pix);
      return json({ width: n, height: n, values: Array.from({ length: n * n }, (_, i) => i / (n * n)), snapshot_name: 'live', half_extent_kpc: 100, unit: 'log10(Msun kpc^-2)' });
    }
    return json({}, 404);
  }) as typeof fetch;
  return calls;
}
const renders = (c: Call[]) => c.filter((x) => x.url.endsWith('/api/maps/render'));

const ALL = ['mass', 'age', 'metallicity', 'luminosity'];

describe('2D maps particle types: pure helpers', () => {
  it('limits parse the advertised types and degrade to gas only', () => {
    const lim = parseMapsLimits(limitsJson({ available: true, fields: ['mass', 'age'] }));
    assert.equal(particleDisabledReason(lim, 'gas'), null);
    assert.equal(particleDisabledReason(lim, 'star'), null);
    assert.equal(particleDisabledReason(lim, 'dm'), DM_REASON);
    assert.deepEqual(starFieldChoices(lim).map((f) => f.id), ['mass', 'age']);
    const old = parseMapsLimits({ max_pix: 512 });
    assert.equal(particleDisabledReason(old, 'star'), 'This server maps gas only');
    const none = parseMapsLimits(limitsJson({ available: false, fields: [] }));
    assert.match(particleDisabledReason(none, 'star') ?? '', /no star particles/);
  });

  it('weight: the chosen one follows a method switched by the field, a gas field falls back to mass', () => {
    const lim = parseMapsLimits(limitsJson({ available: true, fields: ALL }));
    const make = (weight: string) =>
      applyMapOptions(buildLive2DMapRequest('nH', 'xy', undefined, 256, 2, true, 'column'), { ...DEFAULT_MAPS2D_PREFS, particle: 'star', particleField: 'age', weight }, lim, 'column');
    assert.deepEqual([make('volume').method, make('volume').weight], ['weighted', 'volume']);
    assert.equal(make('none').weight, 'none');
    assert.equal(make('T').weight, 'mass');
  });

  it('a star request carries particle and field, and the method follows the field', () => {
    const lim = parseMapsLimits(limitsJson({ available: true, fields: ALL }));
    const body = (field: string, mode?: 'column' | 'density_weighted' | 'slice' | 'max') =>
      applyMapOptions(buildLive2DMapRequest('T', 'xy', undefined, 256, 2, true, mode), { ...DEFAULT_MAPS2D_PREFS, particle: 'star', particleField: field }, lim, mode);
    const mass = body('mass', 'column');
    assert.deepEqual([mass.particle, mass.field, mass.method], ['star', 'mass', 'column']);
    assert.equal(body('age', 'column').method, 'weighted');
    assert.equal(body('luminosity', 'column').method, 'column');
    assert.equal(body('mass', 'slice').method, 'slice');
    assert.equal(body('mass', 'max').method, 'maxip');
    // gas stays exactly as before
    const gas = applyMapOptions(buildLive2DMapRequest('nH', 'xy', undefined, 256, 2, true, 'column'), DEFAULT_MAPS2D_PREFS, lim, 'column');
    assert.equal(gas.particle, undefined);
    assert.equal(gas.field, 'nH');
    // unavailable stars never reach the request
    const none = parseMapsLimits(limitsJson({ available: false, fields: [] }));
    const refused = applyMapOptions(buildLive2DMapRequest('nH', 'xy', undefined, 256, 2, true), { ...DEFAULT_MAPS2D_PREFS, particle: 'star' }, none);
    assert.equal(refused.particle, undefined);
    assert.equal(refused.field, 'nH');
  });

  it('prefs accept only known particle keys', () => {
    assert.equal(sanitizeMaps2DPrefs({ particle: 'star', particleField: 'age' }).particleField, 'age');
    assert.deepEqual(sanitizeMaps2DPrefs({ particle: 'bh', particleField: 'sfr' }).particle, 'gas');
    assert.equal(sanitizeMaps2DPrefs({ particleField: 'sfr' }).particleField, 'mass');
  });
});

describe('2D maps particle types: mounted workspace', () => {
  const mount = async (limits: unknown, fn: (fw: FitsWorkspace, calls: Call[]) => Promise<void>, saved?: object) =>
    withDom(async ({ document }) => {
      const calls = stubFetch(limits);
      const prevObj = store.get().activeObject;
      store.selectObject({ ...prevObj, id: 'native-p', name: 'Native P', vizBaseUrl: undefined, vizManifestUrl: undefined });
      localStorage.removeItem('cgs.maps2d.v1');
      if (saved) localStorage.setItem('cgs.maps2d.v1', JSON.stringify(saved));
      const fw = new FitsWorkspace();
      document.body.append(fw.el);
      fw.setActive(true);
      await tick();
      try {
        await fn(fw, calls);
      } finally {
        fw.destroy();
        localStorage.removeItem('cgs.maps2d.v1');
        store.selectObject(prevObj);
      }
    });
  const q = <T extends HTMLElement>(fw: FitsWorkspace, slot: string) => fw.el.querySelector<T>(`[data-slot="${slot}"]`)!;
  const pick = async (el: HTMLSelectElement, v: string) => {
    el.value = v;
    el.dispatchEvent(new Event('change'));
    await tick();
  };

  it('offers Stars when the snapshot has them, with the advertised fields only, and sends the choice', async () => {
    await mount(limitsJson({ available: true, fields: ['mass', 'age', 'luminosity'] }), async (fw, calls) => {
      const sel = q<HTMLSelectElement>(fw, 'particle-select');
      const opt = (v: string) => sel.querySelector<HTMLOptionElement>(`option[value="${v}"]`)!;
      assert.deepEqual([opt('gas').disabled, opt('star').disabled, opt('dm').disabled], [false, false, true]);
      assert.equal(q(fw, 'particle-field-select').hidden, true);
      assert.equal(renders(calls).pop()?.body?.particle, undefined, 'gas request unchanged');
      await pick(sel, 'star');
      const f = q<HTMLSelectElement>(fw, 'particle-field-select');
      assert.equal(f.hidden, false);
      assert.deepEqual(Array.from(f.options).map((o) => o.value), ['mass', 'age', 'luminosity']);
      let last = renders(calls).pop()?.body;
      assert.deepEqual([last?.particle, last?.field, last?.method], ['star', 'mass', 'column']);
      assert.equal(q<HTMLSelectElement>(fw, 'field-select').disabled, true, 'toolbar gas fields are off for stars');
      assert.equal(q<HTMLSelectElement>(fw, 'field-select').selectedOptions[0]?.textContent, 'Stellar mass', 'toolbar names the star field');
      await pick(f, 'age');
      assert.equal(q<HTMLSelectElement>(fw, 'field-select').selectedOptions[0]?.textContent, 'Age');
      last = renders(calls).pop()?.body;
      assert.deepEqual([last?.particle, last?.field, last?.method], ['star', 'age', 'weighted']);
      await pick(sel, 'gas');
      last = renders(calls).pop()?.body;
      assert.equal(last?.particle, undefined);
      assert.equal(q<HTMLSelectElement>(fw, 'field-select').disabled, false);
      assert.equal(q<HTMLSelectElement>(fw, 'field-select').value, 'nH');
      assert.equal(fw.el.querySelector('[data-star]'), null);
    });
  });

  it('a star map keeps the weight the user chose, and never takes a gas field as weight', async () => {
    await mount(limitsJson({ available: true, fields: ALL }), async (fw, calls) => {
      await pick(q<HTMLSelectElement>(fw, 'weight-select'), 'volume');
      await pick(q<HTMLSelectElement>(fw, 'particle-select'), 'star');
      await pick(q<HTMLSelectElement>(fw, 'particle-field-select'), 'age');
      let last = renders(calls).pop()?.body;
      assert.deepEqual([last?.method, last?.weight], ['weighted', 'volume']);
      const off = Array.from(q<HTMLSelectElement>(fw, 'weight-select').options).filter((o) => o.disabled).map((o) => o.value);
      assert.ok(off.includes('T') && !off.includes('mass') && !off.includes('volume') && !off.includes('none'), off.join());
      await pick(q<HTMLSelectElement>(fw, 'particle-select'), 'gas');
      assert.equal(Array.from(q<HTMLSelectElement>(fw, 'weight-select').options).some((o) => o.disabled), false);
      last = renders(calls).pop()?.body;
      assert.equal(last?.particle, undefined);
    });
  });

  it('a star map offers no PV slit and no velocity arrows, because the server cuts the gas', async () => {
    await mount(limitsJson({ available: true, fields: ALL }), async (fw) => {
      const map = () => (fw as unknown as { currentMap: { pvSource?: string; pvNoneReason?: string } | null }).currentMap;
      assert.equal(map()?.pvSource, 'snapshot');
      await pick(q<HTMLSelectElement>(fw, 'particle-select'), 'star');
      assert.equal(map()?.pvSource, 'none');
      assert.match(map()?.pvNoneReason ?? '', /star map/);
      const arrows = q<HTMLInputElement>(fw, 'vector-toggle');
      assert.equal(arrows.disabled, true);
      assert.match(arrows.parentElement?.getAttribute('data-tooltip') ?? '', /gas velocities/);
    });
  });

  it('disables Stars and Dark matter with the server reason when the snapshot has no stars', async () => {
    await mount(limitsJson({ available: false, fields: [] }), async (fw) => {
      const sel = q<HTMLSelectElement>(fw, 'particle-select');
      assert.equal(sel.querySelector<HTMLOptionElement>('option[value="star"]')!.disabled, true);
      assert.equal(sel.querySelector<HTMLOptionElement>('option[value="dm"]')!.disabled, true);
      const tip = sel.getAttribute('data-tooltip') ?? '';
      assert.match(tip, /Stars: this snapshot has no star particles/);
      assert.match(tip, /Dark matter: dark matter particles \(PartType1\) are not loaded/);
      assert.equal(sel.hasAttribute('title'), false);
    });
  });

  it('an older server leaves Stars and Dark matter off with a plain reason', async () => {
    await mount(null, async (fw) => {
      const sel = q<HTMLSelectElement>(fw, 'particle-select');
      assert.equal(sel.querySelector<HTMLOptionElement>('option[value="star"]')!.disabled, true);
      assert.match(sel.getAttribute('data-tooltip') ?? '', /maps gas only/);
    });
  });

  it('a saved Stars choice on a snapshot without stars shows gas and says why', async () => {
    await mount(
      limitsJson({ available: false, fields: [] }),
      async (fw, calls) => {
        assert.equal(renders(calls).pop()?.body?.particle, undefined);
        assert.equal(q<HTMLSelectElement>(fw, 'particle-select').value, 'gas');
        assert.match(q(fw, 'particle-note').textContent ?? '', /Stars unavailable: this snapshot has no star particles.*Showing gas/);
        assert.equal(q<HTMLSelectElement>(fw, 'field-select').disabled, false);
      },
      { particle: 'star' },
    );
  });
});
