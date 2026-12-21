import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatGalaxyFrame, recenterLocalGalaxy, type GalaxyFrame } from '../galaxyFrame';

const frame: GalaxyFrame = {
  center_kpc: [37.04, -12, 81.26],
  vsys_kms: [150, -80, 40],
  xhat: [1, 0, 0],
  yhat: [0, 1, 0],
  lhat: [0, 0, 1],
  inclination_deg: 54.6,
  tracer: 'cold_gas',
  n_tracer: 20000,
};

describe('galaxy frame', () => {
  it('formats centre and inclination without separators', () => {
    assert.equal(formatGalaxyFrame(frame), '(37.0, -12.0, 81.3) kpc, i = 55°');
    const atOrigin = { ...frame, center_kpc: [-0.01, 0.02, -0.04] as [number, number, number] };
    assert.equal(formatGalaxyFrame(atOrigin), '(0.0, 0.0, 0.0) kpc, i = 55°');
    const nonFinite = {
      ...frame,
      center_kpc: [NaN, Infinity, -Infinity] as [number, number, number],
      inclination_deg: NaN,
    };
    assert.equal(formatGalaxyFrame(nonFinite), '(—, —, —) kpc, i = —');
    const negZeroInc = { ...frame, inclination_deg: -0.1 };
    assert.equal(formatGalaxyFrame(negZeroInc), '(37.0, -12.0, 81.3) kpc, i = 0°');
    assert.equal(
      formatGalaxyFrame({ ...frame, center_kpc: [1, 2] as unknown as [number, number, number] }),
      '(—, —, —) kpc, i = 55°',
    );
    assert.equal(formatGalaxyFrame({ ...frame, inclination_deg: Infinity }), '(37.0, -12.0, 81.3) kpc, i = —');
  });

  it('posts to the recenter endpoint and surfaces server errors', async () => {
    let url = '';
    const ok = (async (u: string) => {
      url = u;
      return new Response(JSON.stringify({ frame, meta: {} }), { status: 200 });
    }) as unknown as typeof fetch;
    assert.deepEqual(await recenterLocalGalaxy('http://x/', { use: 'all' }, ok), frame);
    assert.equal(url, 'http://x/api/simulation/recenter');

    const bad = (async () =>
      new Response(JSON.stringify({ error: 'No snapshot loaded.' }), {
        status: 412,
      })) as unknown as typeof fetch;
    await assert.rejects(recenterLocalGalaxy('', {}, bad), /No snapshot loaded/);
  });

  it('rejects invalid request arguments before calling fetch', async () => {
    let called = false;
    const spy = (async () => {
      called = true;
      return new Response(JSON.stringify({ frame }), { status: 200 });
    }) as unknown as typeof fetch;
    await assert.rejects(recenterLocalGalaxy('http://x', { center: [NaN, 0, 0] }, spy), /center/);
    const sparseCenter = [0, 0, 0];
    delete (sparseCenter as unknown[])[1];
    await assert.rejects(
      recenterLocalGalaxy('http://x', { center: sparseCenter as unknown as [number, number, number] }, spy),
      /center/,
    );
    await assert.rejects(recenterLocalGalaxy('http://x', { radius_kpc: 0 }, spy), /radius_kpc/);
    await assert.rejects(recenterLocalGalaxy('http://x', { radius_kpc: Infinity }, spy), /radius_kpc/);
    await assert.rejects(recenterLocalGalaxy('http://x', { radius_kpc: 1.01e5 }, spy), /radius_kpc/);
    await assert.rejects(recenterLocalGalaxy('http://x', { use: 'dust' as GalaxyFrame['tracer'] }, spy), /tracer/);
    await assert.rejects(recenterLocalGalaxy('http://x', null as unknown as Record<string, never>, spy), /request body/);
    assert.equal(called, false);
  });

  it('rejects zero-norm, non-orthonormal, left-handed, and non-finite server frames', async () => {
    const respond = (payload: unknown) =>
      (async () => new Response(JSON.stringify(payload), { status: 200 })) as unknown as typeof fetch;

    await assert.rejects(recenterLocalGalaxy('http://x', {}, respond(null)), /HTTP 200/);
    await assert.rejects(recenterLocalGalaxy('http://x', {}, respond({ frame: [] })), /Invalid galaxy frame/);
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, center_kpc: [0, Infinity, 0] } })),
      /center_kpc/,
    );
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, vsys_kms: [NaN, 0, 0] } })),
      /vsys_kms/,
    );
    // zero-norm / near-zero axis vectors
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, lhat: [0, 0, 0] } })),
      /zero-norm/,
    );
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, xhat: [1e-20, 0, 0] } })),
      /zero-norm/,
    );
    // non-unit axis vector
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, yhat: [0, 2, 0] } })),
      /unit length/,
    );
    // non-orthogonal basis
    await assert.rejects(
      recenterLocalGalaxy(
        'http://x',
        {},
        respond({ frame: { ...frame, yhat: [0.5, Math.sqrt(0.75), 0] } }),
      ),
      /not orthogonal/,
    );
    // left-handed basis
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, yhat: [0, -1, 0] } })),
      /not right-handed/,
    );
    // coplanar basis
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, lhat: [1, 0, 0] } })),
      /not orthogonal|degenerate/,
    );
    // invalid metadata fields
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, inclination_deg: 185 } })),
      /inclination_deg/,
    );
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, tracer: 'dark_matter' } })),
      /tracer/,
    );
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, n_tracer: -5 } })),
      /n_tracer/,
    );
    await assert.rejects(
      recenterLocalGalaxy('http://x', {}, respond({ frame: { ...frame, n_tracer: 12.5 } })),
      /n_tracer/,
    );
    // tiny float32 rounding jitter remains accepted untouched
    const slightlyRounded: GalaxyFrame = {
      ...frame,
      xhat: [1, 1e-5, 0],
      yhat: [-1e-5, 1, 0],
      lhat: [0, 0, 1],
    };
    assert.deepEqual(
      await recenterLocalGalaxy('http://x', {}, respond({ frame: slightlyRounded })),
      slightlyRounded,
    );
  });
});
