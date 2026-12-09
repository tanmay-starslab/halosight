import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { Window } from 'happy-dom';
import { castSightlineRay } from '../api/coreClient';
import { customRayOutcome, customRaySupport, type Vec3 } from '../lib/customRays';
import { store } from '../state/store';
import type { CosmicObject } from '../types';
// @ts-expect-error -- plain JS shared portal module
import * as picker from '../../../portals/shared/js/picker.js';

/** Mounts the real shared picker card and drives it the way unified3d does: submit, cast through a stubbed fetch, settle. */
const hosted = { ...store.get().activeObject, id: 'cgm-488530', name: 'TNG50 488530', hdf5Path: undefined, suite: 'TNG50-1' } as CosmicObject;
const p0: Vec3 = [20, -100, 0];
const p1: Vec3 = [20, 100, 0];
const spectra = [{ name: 'H I 1216', velocity_kms: [0, 1], flux_true: [1, 0.9], flux_observed: [1, 0.9] }];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const prevFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = prevFetch;
});

async function mount(fetchImpl: (path: string) => Promise<Response>) {
  const win = new Window();
  Object.assign(globalThis, {
    document: win.document,
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
    CustomEvent: win.CustomEvent,
  });
  globalThis.fetch = (async (u: string) => fetchImpl(new URL(String(u), 'http://x').pathname)) as typeof fetch;
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const id = 'cust_0123456789';
  let settled: Promise<unknown> = Promise.resolve();
  const bridge = {
    config: {},
    getState: () => ({ api: true, job: null, id: null }),
    entry: () => null,
    select: () => {},
    showTab: () => {},
    async submitCustom() {
      settled = castSightlineRay({
        engineMode: 'hf-cloud',
        object: hosted,
        ray: store.get().ray,
        controls: store.get().spectraControls,
        sightlineId: id,
        customRay: true,
        rayEndpoints: { p0, p1 },
      }).then(
        (res) => {
          const out = customRayOutcome(res);
          win.dispatchEvent(new win.CustomEvent(out.ok ? 'tng:done' : 'tng:error', { detail: { id, message: out.message, cells: out.cells, retry: out.retry } }));
        },
        (err) => win.dispatchEvent(new win.CustomEvent('tng:error', { detail: { id, message: String(err.message ?? err) } })),
      );
      return { status: 'queued', id, casting: true, hosted: customRaySupport(hosted).hosted };
    },
  };
  const card = picker.attachPicker(null, root, bridge);
  await card.setEndpoints(p0, p1);
  const q = (s: string) => root.querySelector(s) as unknown as HTMLElement;
  const submit = async () => {
    q('#pk-form').dispatchEvent(new win.Event('submit', { cancelable: true }) as unknown as Event);
    await new Promise((r) => setTimeout(r, 20));
  };
  return { q, submit, settle: async () => { await settled; await new Promise((r) => setTimeout(r, 20)); }, card };
}

describe('hosted custom ray card states', () => {
  test('fetching: says gas cells are being fetched, with elapsed seconds', async () => {
    let release: (r: Response) => void = () => {};
    const gate = new Promise<Response>((r) => (release = r));
    const m = await mount(() => gate);
    await m.submit();
    assert.match(m.q('#pk-msg').textContent ?? '', /^Fetching gas cells and casting cust_0123456789, \d+ s$/);
    release(json({ available: true, source: 'hosted_option_b', synthetic: false, data_provenance: 'simulation_cells', provenance: { snapshot_format: 'ArepoTng' }, spectra }));
    await m.settle();
    m.card.destroy();
  });

  test('real cells: the result names Hosted Option B gas cells', async () => {
    const m = await mount(async () =>
      json({ available: true, source: 'hosted_option_b', synthetic: false, data_provenance: 'simulation_cells', provenance: { snapshot_format: 'ArepoTng' }, spectra }),
    );
    await m.submit();
    await m.settle();
    assert.equal(m.q('#pk-msg').textContent, 'Generated cust_0123456789, cast on Hosted Option B (HF) ArepoTng gas cells.');
    assert.match(m.q('#pk-msg').className, /good/);
    m.card.destroy();
  });

  test('procedural stand-in: named as such, not a failure, no retry', async () => {
    const m = await mount(async (path) =>
      path === '/api/hosted/raycast'
        ? json({ available: false, source: 'hosted_option_b_unavailable', fallback_reason: 'No Option B CGS1 gas bundle published' }, 404)
        : json({ source: 'rust-object-local', synthetic: true, data_provenance: 'procedural_stand_in', provenance: { snapshot_format: 'Synthetic' }, spectra }),
    );
    await m.submit();
    await m.settle();
    const t = m.q('#pk-msg').textContent ?? '';
    assert.match(t, /procedural stand-in, not simulation data/);
    assert.doesNotMatch(t, /Generation failed/);
    assert.doesNotMatch(m.q('#pk-msg').className, /bad/);
    assert.equal(m.q('#pk-submit').textContent, 'Generate this ray');
    m.card.destroy();
  });

  test('server error: says the cast failed and what is shown, and offers Retry, which casts again', async () => {
    let n = 0;
    const m = await mount(async () => {
      n += 1;
      return json({ error: 'upstream timeout' }, 502);
    });
    await m.submit();
    await m.settle();
    assert.match(m.q('#pk-msg').textContent ?? '', /the server did not cast the ray.*offline procedural preview, not simulation data/);
    assert.doesNotMatch(m.q('#pk-msg').className, /bad/);
    assert.equal(m.q('#pk-submit').textContent, 'Retry this ray');
    assert.equal((m.q('#pk-submit') as HTMLButtonElement).disabled, false);
    const before = n;
    await m.submit();
    assert.ok(n > before, 'retry issues a new cast');
    assert.equal(m.q('#pk-submit').textContent, 'Retry this ray', 'still failing, so still Retry');
    m.card.destroy();
  });

  test('network failure: still a stand-in preview, honest about it, with Retry', async () => {
    const m = await mount(async () => {
      throw new TypeError('Failed to fetch');
    });
    await m.submit();
    await m.settle();
    assert.match(m.q('#pk-msg').textContent ?? '', /not simulation data/);
    assert.equal(m.q('#pk-submit').textContent, 'Retry this ray');
    m.card.destroy();
  });

  test('no dot or pipe separators and no emoji in any state text', async () => {
    const m = await mount(async () => json({ error: 'x' }, 502));
    await m.submit();
    await m.settle();
    assert.doesNotMatch(m.q('#pk-msg').textContent ?? '', /[|\u00b7\u2022]|\p{Extended_Pictographic}/u);
    m.card.destroy();
  });
});
