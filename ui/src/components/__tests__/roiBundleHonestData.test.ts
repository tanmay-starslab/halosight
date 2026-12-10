import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { RoiBundlePanel, provenanceLabel } from '../RoiBundlePanel';
import { surveyBRange } from '../SpectraPane';

type FetchServer = (path: string, extra: Record<string, unknown>) => Promise<unknown>;

/** Panel instance without its DOM: only the fields `fetchServer` reads. */
function panelFor(object: Record<string, unknown>, engineMode: 'rust-local' | 'hf-cloud'): FetchServer {
  const p = Object.create(RoiBundlePanel.prototype) as Record<string, unknown>;
  Object.assign(p, {
    apiBase: '',
    activeObject: object,
    engineMode,
    abortController: null,
    roiBox: { x0_kpc: -25, y0_kpc: -25, x1_kpc: 25, y1_kpc: 25, depth_start_frac: 0, depth_end_frac: 1 },
  });
  const fn = (RoiBundlePanel.prototype as unknown as { fetchServer: FetchServer }).fetchServer;
  return fn.bind(p);
}

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

async function withFetch<T>(impl: typeof fetch, run: () => Promise<T>): Promise<T> {
  const orig = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await run();
  } finally {
    globalThis.fetch = orig;
  }
}

const BUNDLE = { summary: { v_kms: [0], ion_label: 'O VI 1032' }, grid_n: 3 };

describe('ROI Probe never shows invented data', () => {
  it('hosted objects get a message and no request (the server has no cells for them)', async () => {
    let calls = 0;
    const res = await withFetch((async () => {
      calls += 1;
      return jsonResponse(BUNDLE);
    }) as typeof fetch, () => panelFor({ id: 'cgm-488530' }, 'hf-cloud')('/api/ray/bundle', {}));
    assert.equal(calls, 0);
    assert.equal(typeof res, 'string');
    assert.match(res as string, /No simulation cells/);
  });

  it('a hosted object stays hosted even while the engine reports rust-local', async () => {
    let calls = 0;
    const res = await withFetch((async () => {
      calls += 1;
      return jsonResponse({ ...BUNDLE, snapshot_source: '/data/other.hdf5', synthetic: false });
    }) as typeof fetch, () => panelFor({ id: 'cgm-488530' }, 'rust-local')('/api/ray/bundle', {}));
    assert.equal(calls, 0);
    assert.match(res as string, /No simulation cells/);
  });

  it('a payload without snapshot_source is not shown as a ray cast', async () => {
    const res = await withFetch((async () => jsonResponse(BUNDLE)) as typeof fetch, () =>
      panelFor({ id: 'native-x' }, 'rust-local')('/api/ray/bundle', {}),
    );
    assert.equal(res, 'Server unavailable.');
  });

  it('local objects POST /api/ray/bundle same-origin without object_id', async () => {
    let url = '';
    let body: Record<string, unknown> = {};
    const res = await withFetch((async (input: unknown, init?: RequestInit) => {
      url = String(input);
      body = JSON.parse(String(init?.body));
      return jsonResponse({ ...BUNDLE, snapshot_source: '/data/snap_099.hdf5', synthetic: false });
    }) as typeof fetch, () =>
      panelFor({ id: 'native-snap099', hdf5Path: '/data/snap_099.hdf5' }, 'rust-local')('/api/ray/bundle', {
        grid_n: 3,
        ion: 'OVI',
      }),
    );
    assert.equal(url, '/api/ray/bundle');
    assert.equal('object_id' in body, false);
    assert.deepEqual(Object.keys(body.roi as object).sort(), [
      'depth_end_frac',
      'depth_start_frac',
      'x0_kpc',
      'x1_kpc',
      'y0_kpc',
      'y1_kpc',
    ]);
    assert.equal(body.grid_n, 3);
    assert.equal(typeof res, 'object');
    assert.equal(provenanceLabel(res as { synthetic?: boolean }), 'Ray cast');
  });

  it('a server stand-in snapshot (no file loaded) is rejected, a demo preset is labelled synthetic', async () => {
    const local = panelFor({ id: 'native-x' }, 'rust-local');
    const standIn = await withFetch(
      (async () => jsonResponse({ ...BUNDLE, snapshot_source: 'rust-object:cgm-488530', synthetic: true })) as typeof fetch,
      () => local('/api/ray/bundle', {}),
    );
    assert.equal(standIn, 'No snapshot loaded on the server.');
    const demo = await withFetch(
      (async () => jsonResponse({ ...BUNDLE, snapshot_source: 'demo-cgm', synthetic: true })) as typeof fetch,
      () => local('/api/ray/bundle', {}),
    );
    assert.equal(provenanceLabel(demo as { synthetic?: boolean }), 'Synthetic demo snapshot');
  });

  it('network and HTTP failures give a message, not numbers', async () => {
    const local = panelFor({ id: 'native-x' }, 'rust-local');
    const rejected = await withFetch((async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch, () => local('/api/ray/bundle', {}));
    assert.equal(rejected, 'Server unavailable.');
    const http500 = await withFetch((async () => jsonResponse({}, false)) as typeof fetch, () =>
      local('/api/roi/histogram', {}),
    );
    assert.equal(http500, 'Server unavailable.');
  });

  it('the fabricated "Hosted Atlas" fallback and the seeded 2D placeholder are gone from the source', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/RoiBundlePanel.ts'), 'utf8');
    assert.doesNotMatch(src, /Hosted Atlas/);
    assert.doesNotMatch(src, /buildFallbackBundle|deriveHosted3DHistogram|deriveDefault2DHistogram|seededUnit/);
  });
});

describe('Sightline array b range', () => {
  it('passes positive values, drops blanks, and orders the pair', () => {
    assert.deepEqual(surveyBRange('', ''), { b_min_kpc: undefined, b_max_kpc: undefined });
    assert.deepEqual(surveyBRange('20', '150'), { b_min_kpc: 20, b_max_kpc: 150 });
    assert.deepEqual(surveyBRange('150', '20'), { b_min_kpc: 20, b_max_kpc: 150 });
    assert.deepEqual(surveyBRange('0', 'abc'), { b_min_kpc: undefined, b_max_kpc: undefined });
    assert.deepEqual(surveyBRange(undefined, '80'), { b_min_kpc: undefined, b_max_kpc: 80 });
  });
});
