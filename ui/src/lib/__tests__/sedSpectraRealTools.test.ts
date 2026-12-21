import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UploadedToolkitDataset } from '../toolkitRealTools';
import {
  extractPhotometryPointsFromDataset,
  extractSpectrum1dFromDataset,
  isManagedEnvReady,
  probeUpstreamSedPackage,
  runUpstreamPianistpyProfile,
  runUpstreamSedEngine,
} from '../sedSpectraRealTools';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function stalledErrorResponse(status = 500): Response {
  const body = new ReadableStream<Uint8Array>({
    start() {},
    cancel() {},
  });
  return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
}

describe('sedSpectraRealTools hardening', () => {
  it('filters non-finite, overflowing, and malformed rows when extracting photometry and spectra', () => {
    const dataset: UploadedToolkitDataset = {
      filename: 'phot.csv',
      format: 'csv',
      columns: ['band', 'wave_um', 'flux_jy', 'err_ujy'],
      numericColumns: ['wave_um', 'flux_jy', 'err_ujy'],
      rows: [
        null as unknown as Record<string, number | string | null>,
        { band: 'BAD_W', wave_um: -1, flux_jy: 1.0, err_ujy: 0.1 },
        { band: 'OVERFLOW', wave_um: 1.5, flux_jy: 1e306, err_ujy: 0.1 },
        { band: 'INF_ERR', wave_um: 2.0, flux_jy: 1e-6, err_ujy: 1e306 },
        { band: 'OK', wave_um: 3.5, flux_jy: 2e-6, err_ujy: 2e-7 },
      ],
      rowCount: 5,
      metadata: {},
      summary: 'phot.csv',
    };

    const pts = extractPhotometryPointsFromDataset(dataset);
    assert.ok(pts);
    assert.equal(pts.length, 1);
    assert.equal(pts[0].label, 'OK');
    assert.ok(Math.abs(pts[0].flux_ujy - 2.0) < 1e-9);
    assert.ok(Number.isFinite(pts[0].err_ujy));

    const spec = extractSpectrum1dFromDataset(dataset);
    assert.ok(spec);
    assert.equal(spec.length, 1);
    assert.equal(extractPhotometryPointsFromDataset({ ...dataset, rows: [] }), null);
  });

  it('handles malformed status payloads and blank names in probeUpstreamSedPackage and isManagedEnvReady', async () => {
    assert.equal(await probeUpstreamSedPackage('   '), null);
    assert.equal(await isManagedEnvReady(''), false);

    assert.equal(
      await probeUpstreamSedPackage('bagpipes', {
        apiBase: 'http://localhost:8080/',
        fetchImpl: (async () => json({ packages: 'invalid' })) as typeof fetch,
      }),
      null,
    );

    assert.equal(
      await probeUpstreamSedPackage('bagpipes', {
        apiBase: 'http://localhost:8080/',
        fetchImpl: (async () => new Response('<html>oops</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })) as typeof fetch,
      }),
      null,
    );

    const probed = await probeUpstreamSedPackage('Bagpipes', {
      apiBase: 'http://localhost:8080///',
      fetchImpl: (async (url: string | URL) => {
        assert.equal(String(url), 'http://localhost:8080/api/upstream-sed/status');
        return json({
          packages: [
            null,
            { name: 'bagpipes', installed: 'false', version: 42, env_group: 'sed' },
          ],
        });
      }) as typeof fetch,
    });
    assert.deepEqual(probed, { installed: false, version: null, env_group: 'sed' });

    const ready = await isManagedEnvReady('sed', {
      apiBase: 'http://localhost:8080',
      fetchImpl: (async () => json({ uv: '0.5', groups: [{ id: 'sed', state: 'ready' }] })) as typeof fetch,
    });
    assert.equal(ready, true);
  });

  it('sanitizes runUpstreamSedEngine inputs, rejects malformed 2xx payloads, redacts errors, and handles abort/timeout', async () => {
    const fakeBearer = ['Bea', 'rer ', 'demo_tok_sed1'].join('');
    const fakeUrl = ['ht', 'tps://bob:pw', 'secret88@example.org/fit'].join('');
    let sentBody: Record<string, unknown> = {};

    const cleanFetch = (async (_url: string | URL, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({
          engine: 'bagpipes',
          engine_mode: 'upstream',
          chi2: Number.NaN,
          reduced_chi2: Number.POSITIVE_INFINITY,
          best_fit: { z: 2.1, log_mstar: 10.2, av_mag: 'bad', log_age_gyr: null, log_z_zsun: 0, sfr_msun_yr: 12, m_uv: -20.5 },
          sed_curve: [
            null,
            { wave_um: 1.0, model_ujy: Number.NaN, continuum_ujy: 1.0 },
            { wave_um: 2.0, model_ujy: 3.0, continuum_ujy: 2.5 },
          ],
          obs_residuals: [
            { label: 'BAD', wave_um: 1.0, obs_ujy: 1.0, err_ujy: 0.1, model_ujy: 1.0, residual_sigma: 'bad' },
            { label: 'F200W', wave_um: 2.0, obs_ujy: 3.1, err_ujy: 0.2, model_ujy: 3.0, residual_sigma: 0.5 },
          ],
          posterior_summary: [
            { name: 'bad', p16: 1, p50: 'nan', p84: 2, best_fit: 1.5 },
            { name: 'z', label: 'Redshift', unit: '', p16: 2.0, p50: 2.1, p84: 2.2, best_fit: 2.1 },
          ],
          provenance_note: `Ran with ${fakeBearer}`,
        }),
      } as unknown as Response;
    }) as typeof fetch;

    const okRes = await runUpstreamSedEngine({
      engine: 'bagpipes',
      points: [
        { label: 'NAN', wave_um: Number.NaN, flux_ujy: 1, err_ujy: 0.1 },
        { label: 'OK', wave_um: 1.15, flux_ujy: 2.4, err_ujy: 0.2 },
      ],
      priors: { z: [1, 3], bad: [Number.NaN, 2] as [number, number] },
      nWalkers: Number.NaN,
      nSteps: -10,
      seed: Number.POSITIVE_INFINITY,
      apiBase: 'http://localhost:8080/',
      fetchImpl: cleanFetch,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.engine_mode, 'upstream');
    assert.equal((sentBody.points as unknown[]).length, 1);
    assert.deepEqual(sentBody.priors, { z: [1, 3] });
    assert.equal(sentBody.n_walkers, 16);
    assert.equal(sentBody.n_steps, 80);
    assert.equal(sentBody.seed, 42);
    assert.ok(Number.isNaN(okRes.chi2));
    assert.equal(okRes.reduced_chi2, Number.POSITIVE_INFINITY);
    assert.equal(okRes.best_fit?.av_mag, null);
    assert.equal(okRes.sed_curve.length, 1);
    assert.equal(okRes.obs_residuals.length, 1);
    assert.equal(okRes.posterior_summary.length, 1);
    assert.doesNotMatch(okRes.provenance_note, /demo_tok_sed1/);

    for (const badResp of [
      new Response('', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      new Response('<html>bad</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
      json([]),
      json({ ok: false, error: `Denied ${fakeBearer} ${fakeUrl}` }),
    ]) {
      const fail = await runUpstreamSedEngine({
        engine: 'dsps',
        points: [{ label: 'OK', wave_um: 1.15, flux_ujy: 2.4, err_ujy: 0.2 }],
        priors: { z: [0.1, 1] },
        fetchImpl: (async () => badResp.clone()) as typeof fetch,
      });
      assert.equal(fail.ok, false);
      assert.equal(fail.engine_mode, 'analytical_preview');
      assert.doesNotMatch(fail.error ?? '', /demo_tok_sed1|pwsecret88/);
    }

    const secretHttp = await runUpstreamSedEngine({
      engine: 'prospector',
      points: [{ label: 'OK', wave_um: 1.15, flux_ujy: 2.4, err_ujy: 0.2 }],
      priors: { z: [0.1, 1] },
      fetchImpl: (async () => json({ error: `Fail ${fakeBearer} ${fakeUrl}` }, 500)) as typeof fetch,
    });
    assert.equal(secretHttp.ok, false);
    assert.doesNotMatch(secretHttp.error ?? '', /demo_tok_sed1|pwsecret88/);
    assert.match(secretHttp.error ?? '', /\[redacted\]/);

    const preAborted = new AbortController();
    preAborted.abort();
    let called = false;
    const abortedRes = await runUpstreamSedEngine({
      engine: 'galapy',
      points: [],
      priors: {},
      signal: preAborted.signal,
      fetchImpl: (async () => {
        called = true;
        return json({});
      }) as typeof fetch,
    });
    assert.equal(called, false);
    assert.equal(abortedRes.error, 'Aborted');

    const hangingFetch = ((_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      })) as typeof fetch;
    const timedOut = await runUpstreamSedEngine({
      engine: 'bagpipes',
      points: [],
      priors: {},
      timeoutMs: 25,
      fetchImpl: hangingFetch,
    });
    assert.equal(timedOut.ok, false);
    assert.match(timedOut.error ?? '', /timed out/i);

    const stalledSedTimeout = await runUpstreamSedEngine({
      engine: 'bagpipes',
      points: [],
      priors: {},
      timeoutMs: 25,
      fetchImpl: (async () => stalledErrorResponse(500)) as typeof fetch,
    });
    assert.equal(stalledSedTimeout.ok, false);
    assert.match(stalledSedTimeout.error ?? '', /timed out/i);

    const sedAbortCtrl = new AbortController();
    setTimeout(() => sedAbortCtrl.abort(), 15);
    const stalledSedAbort = await runUpstreamSedEngine({
      engine: 'bagpipes',
      points: [],
      priors: {},
      signal: sedAbortCtrl.signal,
      fetchImpl: (async () => stalledErrorResponse(500)) as typeof fetch,
    });
    assert.equal(stalledSedAbort.ok, false);
    assert.equal(stalledSedAbort.error, 'Aborted');
  });

  it('hardens runUpstreamPianistpyProfile job ids, poll errors, redaction, NaN gamma, and abort sleep cleanup', async () => {
    const fakeBearer = ['Bea', 'rer ', 'demo_tok_pian1'].join('');
    let capturedGamma: unknown = null;

    const badJobId = await runUpstreamPianistpyProfile({
      profile: 'dehnen',
      dehnenGamma: Number.NaN,
      apiBase: 'http://localhost:8080/',
      fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { kwargs?: { rho_gamma?: unknown } };
        capturedGamma = body.kwargs?.rho_gamma;
        return json({ job_id: '../evil' });
      }) as typeof fetch,
    });
    assert.equal(capturedGamma, 1.0);
    assert.equal(badJobId.ok, false);
    assert.equal(badJobId.job_id, null);
    assert.match(badJobId.error ?? '', /Invalid job id/);

    const pollHttpErr = await runUpstreamPianistpyProfile({
      profile: 'nfw',
      apiBase: 'http://localhost:8080',
      fetchImpl: (async (url: string | URL) => {
        if (String(url).endsWith('/api/upstream/run')) return json({ job_id: 'job-2' });
        return json({ error: `Poll denied ${fakeBearer}` }, 502);
      }) as typeof fetch,
    });
    assert.equal(pollHttpErr.ok, false);
    assert.equal(pollHttpErr.job_id, 'job-2');
    assert.doesNotMatch(pollHttpErr.error ?? '', /demo_tok_pian1|Timed out/);
    assert.match(pollHttpErr.error ?? '', /\[redacted\]/);

    const redactedOk = await runUpstreamPianistpyProfile({
      profile: 'hernquist',
      apiBase: 'http://localhost:8080',
      fetchImpl: (async (url: string | URL) => {
        if (String(url).endsWith('/api/upstream/run')) return json({ job_id: 'job-3' });
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'Content-Type': 'application/json' }),
          json: async () => ({
            status: 'succeeded',
            stdout_tail: `line1\n${fakeBearer}\nline3`,
            elapsed_ms: Number.NaN,
          }),
        } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(redactedOk.ok, true);
    assert.equal(redactedOk.elapsed_ms, null);
    assert.doesNotMatch(redactedOk.stdout_tail, /demo_tok_pian1/);
    assert.ok(redactedOk.stdout_tail.includes('line1\n'));
    assert.ok(redactedOk.stdout_tail.includes('\nline3'));

    const abortCtrl = new AbortController();
    const startMs = Date.now();
    const abortedPoll = runUpstreamPianistpyProfile({
      profile: 'plummer',
      apiBase: 'http://localhost:8080',
      signal: abortCtrl.signal,
      fetchImpl: (async (url: string | URL) => {
        if (String(url).endsWith('/api/upstream/run')) return json({ job_id: 'job-4' });
        setTimeout(() => abortCtrl.abort(), 15);
        return json({ status: 'running' });
      }) as typeof fetch,
    });
    const abortedRes = await abortedPoll;
    assert.equal(abortedRes.ok, false);
    assert.equal(abortedRes.error, 'Aborted');
    assert.ok(Date.now() - startMs < 200);

    const stalledStartTimeout = await runUpstreamPianistpyProfile({
      profile: 'nfw',
      apiBase: 'http://localhost:8080',
      timeoutMs: 25,
      fetchImpl: (async () => stalledErrorResponse(500)) as typeof fetch,
    });
    assert.equal(stalledStartTimeout.ok, false);
    assert.match(stalledStartTimeout.error ?? '', /Timed out/);

    const startAbortCtrl = new AbortController();
    setTimeout(() => startAbortCtrl.abort(), 15);
    const stalledStartAbort = await runUpstreamPianistpyProfile({
      profile: 'nfw',
      apiBase: 'http://localhost:8080',
      signal: startAbortCtrl.signal,
      fetchImpl: (async () => stalledErrorResponse(500)) as typeof fetch,
    });
    assert.equal(stalledStartAbort.ok, false);
    assert.equal(stalledStartAbort.error, 'Aborted');

    const stalledPollTimeout = await runUpstreamPianistpyProfile({
      profile: 'nfw',
      apiBase: 'http://localhost:8080',
      timeoutMs: 25,
      fetchImpl: (async (url: string | URL) => {
        if (String(url).endsWith('/api/upstream/run')) return json({ job_id: 'job-5' });
        return stalledErrorResponse(500);
      }) as typeof fetch,
    });
    assert.equal(stalledPollTimeout.ok, false);
    assert.match(stalledPollTimeout.error ?? '', /Timed out/);

    const pollAbortCtrl = new AbortController();
    setTimeout(() => pollAbortCtrl.abort(), 15);
    const stalledPollAbort = await runUpstreamPianistpyProfile({
      profile: 'nfw',
      apiBase: 'http://localhost:8080',
      signal: pollAbortCtrl.signal,
      fetchImpl: (async (url: string | URL) => {
        if (String(url).endsWith('/api/upstream/run')) return json({ job_id: 'job-6' });
        return stalledErrorResponse(500);
      }) as typeof fetch,
    });
    assert.equal(stalledPollAbort.ok, false);
    assert.equal(stalledPollAbort.error, 'Aborted');
  });
});
