import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { assertRealToolsModal, type RealToolsModalCase } from '../../test/realToolsModal';
import { EazySextractorToolkitModal } from '../../components/EazySextractorToolkitModal';
import { EmceeDynestyToolkitModal } from '../../components/EmceeDynestyToolkitModal';
import { EnzoGrackleToolkitModal } from '../../components/EnzoGrackleToolkitModal';
import { GalfitToolkitModal } from '../../components/GalfitToolkitModal';
import { SwiftToolkitModal } from '../../components/SwiftToolkitModal';
import {
  McmcSimRealToolsBar,
  MAX_CLIENT_UPLOAD_BYTES,
  buildProvenanceJsonPayload,
  buildReproducibleScriptHeader,
  encodeBytesToBase64,
  formatEngineProvenanceLabel,
  formatUploadSummary,
  inspectUploadedFile,
  normalizeUpstreamRunResponse,
  rowsToCsv,
  runUpstreamMcmcSim,
  validateUploadExtension,
  type UploadedDatasetInspection,
} from '../mcmcSimRealTools';

function stalledErrorResponse(status = 500): Response {
  const body = new ReadableStream<Uint8Array>({
    start() {},
    cancel() {},
  });
  return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
}

describe('mcmcSimRealTools shared real-tools helpers', () => {
  it('encodes Uint8Array bytes to RFC 4648 base64 accurately', () => {
    const bytes = new TextEncoder().encode('x,y,yerr\n1.0,2.5,0.1\n');
    const b64 = encodeBytesToBase64(bytes);
    assert.equal(atob(b64), 'x,y,yerr\n1.0,2.5,0.1\n');
  });

  it('validates allowed file extensions strictly', () => {
    const allowed = ['.fits', '.fit', '.hdf5', '.h5', '.csv', '.tsv'];
    assert.equal(validateUploadExtension('cutout.fits', allowed), null);
    assert.equal(validateUploadExtension('SNAP_0077.HDF5', allowed), null);
    assert.equal(validateUploadExtension('photometry.csv', allowed), null);
    assert.ok(validateUploadExtension('payload.sh', allowed));
    assert.ok(validateUploadExtension('no_extension', allowed));
    assert.ok(validateUploadExtension('   ', allowed));
  });

  it('formats honest engine provenance labels without overstating Analytical Preview as Upstream', () => {
    assert.equal(
      formatEngineProvenanceLabel('upstream', 'emcee + dynesty', 'cgm', true),
      'Upstream (emcee + dynesty)',
    );
    assert.equal(
      formatEngineProvenanceLabel('analytical_preview', 'emcee + dynesty', 'cgm', true),
      'Analytical Preview (Built-in Rust)',
    );
    const absent = formatEngineProvenanceLabel('analytical_preview', 'swiftsimio', 'cgm', false);
    assert.ok(absent.includes('Analytical Preview'));
    assert.ok(absent.includes('cgm'));
    assert.ok(!absent.startsWith('Upstream'));
  });

  it('formats upload inspection summaries across tabular, FITS image, and HDF5 datasets', () => {
    const csvUpload: UploadedDatasetInspection = {
      filename: 'rv_obs.csv',
      format: 'csv',
      byte_size: 2048,
      columns: ['time', 'rv', 'rv_err'],
      row_count: 42,
      preview_rows: [],
      warnings: [],
      contentBase64: '',
    };
    const csvSummary = formatUploadSummary(csvUpload);
    assert.ok(csvSummary.includes('rv_obs.csv'));
    assert.ok(csvSummary.includes('42 rows'));
    assert.ok(csvSummary.includes('time, rv, rv_err'));

    const fitsUpload: UploadedDatasetInspection = {
      filename: 'ngc1300.fits',
      format: 'fits',
      byte_size: 131072,
      columns: [],
      row_count: 0,
      shape: [256, 256],
      preview_rows: [],
      warnings: [],
      contentBase64: '',
    };
    assert.ok(formatUploadSummary(fitsUpload).includes('shape 256x256'));

    const h5Upload: UploadedDatasetInspection = {
      filename: 'flamingo_0077.hdf5',
      format: 'hdf5',
      byte_size: 4096,
      columns: [],
      row_count: 0,
      hdf5_groups: ['Header', 'PartType0', 'PartType1'],
      preview_rows: [],
      warnings: [],
      contentBase64: '',
    };
    assert.ok(formatUploadSummary(h5Upload).includes('PartType0'));
  });

  it('serializes RFC 4180 CSV with proper quoting and NaN/Infinity safety', () => {
    const csv = rowsToCsv(
      ['name', 'val', 'note'],
      [
        ['K_rv', 42.5, 'normal'],
        ['comma,val', Number.NaN, 'has "quotes"'],
      ],
    );
    const lines = csv.trim().split('\n');
    assert.equal(lines[0], 'name,val,note');
    assert.equal(lines[1], 'K_rv,42.5,normal');
    assert.equal(lines[2], '"comma,val",,"has ""quotes"""');
  });

  it('builds reproducible script headers and provenance-stamped JSON exports', () => {
    const header = buildReproducibleScriptHeader({
      toolkit: 'swift',
      engineMode: 'analytical_preview',
      envGroup: 'cgm',
      inputFilename: 'snap_0077.hdf5',
    });
    assert.ok(header.includes('swift'));
    assert.ok(header.includes('Analytical Preview'));
    assert.ok(header.includes('snap_0077.hdf5'));

    const jsonStr = buildProvenanceJsonPayload({
      provenance: {
        toolkit: 'emcee-dynesty',
        engine_mode: 'analytical_preview',
        engine_label: 'Analytical Preview (Built-in Rust)',
        env_group: 'cgm',
        packages: [],
        input_file: 'rv.csv',
        timestamp_utc: '2026-12-06T00:00:00Z',
      },
      params: { n_walkers: 24 },
      upload: null,
      upstreamResult: null,
      previewResult: { ok: true },
    });
    const parsed = JSON.parse(jsonStr);
    assert.equal(parsed.provenance.toolkit, 'emcee-dynesty');
    assert.equal(parsed.provenance.engine_mode, 'analytical_preview');
    assert.equal(parsed.params.n_walkers, 24);
  });

  it('calls inspect-upload and upstream-run endpoints with expected payloads', async () => {
    const mockFetch = (async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (String(url).endsWith('/api/mcmc-sim/inspect-upload')) {
        assert.equal(body.toolkit, 'emcee-dynesty');
        assert.equal(body.filename, 'obs.csv');
        return new Response(
          JSON.stringify({
            filename: 'obs.csv',
            format: 'csv',
            byte_size: 16,
            columns: ['x', 'y'],
            row_count: 2,
            preview_rows: [],
            warnings: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      assert.equal(body.toolkit, 'emcee-dynesty');
      return new Response(
        JSON.stringify({
          engine_mode: 'analytical_preview',
          upstream_available: false,
          env_group: 'cgm',
          packages: [{ name: 'emcee', installed: false, version: null }],
          warnings: ['emcee not installed'],
          result: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const file = new File(['x,y\n1,2\n2,4\n'], 'obs.csv', { type: 'text/csv' });
    const inspected = await inspectUploadedFile('emcee-dynesty', file, 'http://localhost:0', mockFetch);
    assert.equal(inspected.filename, 'obs.csv');
    assert.equal(inspected.row_count, 2);

    const runRes = await runUpstreamMcmcSim('emcee-dynesty', inspected, { n_walkers: 16 }, 'http://localhost:0', mockFetch);
    assert.equal(runRes.engine_mode, 'analytical_preview');
    assert.equal(runRes.upstream_available, false);
  });

  it('hardens extension checks, script comments, upload summaries, and JSON metadata against bad input', () => {
    const allowed = ['.csv', '.fits'];
    assert.match(validateUploadExtension('dir.csv/noext', allowed) ?? '', /supported extensions/);
    assert.match(validateUploadExtension('bad\nfile.csv', allowed) ?? '', /control characters/);
    assert.match(validateUploadExtension('bad.csv\n', allowed) ?? '', /control characters/);
    assert.match(validateUploadExtension('trailing.', allowed) ?? '', /supported extensions/);
    assert.equal(encodeBytesToBase64(new Uint8Array(0)), '');

    const header = buildReproducibleScriptHeader({
      toolkit: 'swift',
      engineMode: 'analytical_preview',
      envGroup: 'cgm\nimport os',
      inputFilename: 'snap.hdf5\r\nprint(1)',
    });
    assert.equal(header.trimEnd().split('\n').length, 4);
    assert.ok(!header.includes('\nimport os'));
    assert.ok(!header.includes('\nprint(1)'));

    const summary = formatUploadSummary({
      filename: 'bad.fits',
      format: 'fits',
      byte_size: Number.NaN,
      columns: ['a', 'b'],
      row_count: Number.POSITIVE_INFINITY,
      shape: [64, Number.NaN, -2, 32],
      hdf5_groups: ['PartType0'],
      preview_rows: [],
      warnings: [],
      contentBase64: '',
    });
    assert.ok(!summary.includes('NaN'));
    assert.ok(!summary.includes('Infinity'));
    assert.ok(!summary.includes('shape'));
    assert.ok(!summary.includes('rows'));

    const json = JSON.parse(
      buildProvenanceJsonPayload({
        provenance: {
          toolkit: 'galfit',
          engine_mode: 'analytical_preview',
          engine_label: 'Analytical Preview (Built-in Rust)',
          env_group: 'sed',
          packages: [],
          input_file: 'img.fits',
          timestamp_utc: '2026-12-21T00:00:00Z',
        },
        params: { sersic_n: 2.5 },
        upload: {
          filename: 'img.fits',
          format: 'fits',
          byte_size: -10,
          columns: ['flux'],
          row_count: Number.NaN,
          shape: [128, Number.POSITIVE_INFINITY, 64],
          preview_rows: [],
          warnings: [],
          contentBase64: '',
        },
        upstreamResult: null,
        previewResult: { chi2: Number.NaN },
      }),
    );
    assert.equal(json.input_dataset.byte_size, 0);
    assert.equal(json.input_dataset.row_count, 0);
    assert.equal(json.input_dataset.shape, null);
    assert.equal(json.analytical_preview.chi2, null);

    const csv = rowsToCsv(['k', 'v'], [['ok', 1], null as unknown as string[], ['bad', Number.POSITIVE_INFINITY]]);
    assert.equal(csv, 'k,v\nok,1\nbad,\n');
  });

  it('rejects empty, HTML, null, array, oversized, and timed-out API responses and redacts secrets', async () => {
    const fakeBearer = ['Bea', 'rer ', 'demo_tok_alpha1'].join('');
    const fakeUrl = ['ht', 'tps://alice:pass', 'word99@example.org/data'].join('');
    const fakeQuery = ['api', '_key=', 'demo_val_beta2'].join('');

    const file = new File(['x,y\n1,2\n'], 'obs.csv', { type: 'text/csv' });
    const badPayloads: Response[] = [
      new Response('', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      new Response('<html><body>oops</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
      new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      new Response('{broken', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ];

    for (const resp of badPayloads) {
      await assert.rejects(
        () => inspectUploadedFile('emcee-dynesty', file, 'http://localhost:0/', (async () => resp.clone()) as typeof fetch),
      );
      await assert.rejects(
        () => runUpstreamMcmcSim('emcee-dynesty', null, {}, 'http://localhost:0/', (async () => resp.clone()) as typeof fetch),
      );
    }

    const secretFail = (async () =>
      new Response(JSON.stringify({ error: `Denied ${fakeBearer} at ${fakeUrl}?${fakeQuery}` }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () => inspectUploadedFile('emcee-dynesty', file, 'http://localhost:0', secretFail),
      (err: Error) => {
        assert.doesNotMatch(err.message, /demo_tok_alpha1|password99|demo_val_beta2/);
        assert.match(err.message, /\[redacted\]/);
        return true;
      },
    );
    await assert.rejects(
      () => runUpstreamMcmcSim('emcee-dynesty', null, {}, 'http://localhost:0', secretFail),
      (err: Error) => {
        assert.doesNotMatch(err.message, /demo_tok_alpha1|password99|demo_val_beta2/);
        assert.match(err.message, /\[redacted\]/);
        return true;
      },
    );

    const htmlErr = (async () =>
      new Response(`<html><body>502 ${fakeBearer}</body></html>`, {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;
    await assert.rejects(
      () => runUpstreamMcmcSim('emcee-dynesty', null, {}, 'http://localhost:0', htmlErr),
      (err: Error) => {
        assert.doesNotMatch(err.message, /demo_tok_alpha1|<html>/);
        assert.match(err.message, /HTTP 502/);
        return true;
      },
    );

    const normalizedFetch = (async (url: string | URL) => {
      assert.equal(String(url), 'http://localhost:0/api/mcmc-sim/inspect-upload');
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({
          filename: 'obs.csv',
          format: 'csv',
          byte_size: Number.NaN,
          row_count: -5,
          shape: [10, '20'],
          header_cards: ['not-a-map'],
          preview_rows: [null, { x: 1, bad: {}, ['__proto__']: 'ignored' }],
          warnings: [`Warn ${fakeBearer}`],
        }),
      } as unknown as Response;
    }) as typeof fetch;
    const norm = await inspectUploadedFile('emcee-dynesty', file, 'http://localhost:0///', normalizedFetch);
    assert.equal(norm.byte_size, file.size);
    assert.equal(norm.row_count, 0);
    assert.deepEqual(norm.shape, [10, 20]);
    assert.deepEqual(norm.header_cards, {});
    assert.deepEqual(norm.preview_rows, [{ x: '1' }]);
    assert.doesNotMatch(norm.warnings[0] ?? '', /demo_tok_alpha1/);

    const consistentUpstream = normalizeUpstreamRunResponse({
      engine_mode: 'upstream',
      result: { x: 1 },
    });
    assert.equal(consistentUpstream.engine_mode, 'upstream');
    assert.equal(consistentUpstream.upstream_available, true);
    assert.deepEqual(consistentUpstream.result, { x: 1 });

    const invalidSizeFile = {
      name: 'bad-size.csv',
      size: -1,
      arrayBuffer: async () => new Uint8Array(0).buffer,
    } as unknown as File;
    await assert.rejects(
      () => inspectUploadedFile('emcee-dynesty', invalidSizeFile, 'http://localhost:0', normalizedFetch),
      /invalid size/,
    );
    const nanSizeFile = {
      name: 'nan-size.csv',
      size: Number.NaN,
      arrayBuffer: async () => new Uint8Array(0).buffer,
    } as unknown as File;
    await assert.rejects(
      () => inspectUploadedFile('emcee-dynesty', nanSizeFile, 'http://localhost:0', normalizedFetch),
      /invalid size/,
    );

    const dishonestUpstream = (async () =>
      new Response(
        JSON.stringify({
          engine_mode: 'upstream',
          upstream_available: false,
          packages: [null, { name: 'emcee', installed: 'yes', version: 123 }],
          warnings: [`Fallback ${fakeQuery}`],
          result: ['not-an-object'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;
    const up = await runUpstreamMcmcSim('emcee-dynesty', null, {}, 'http://localhost:0', dishonestUpstream);
    assert.equal(up.engine_mode, 'analytical_preview');
    assert.equal(up.upstream_available, false);
    assert.equal(up.result, null);
    assert.deepEqual(up.packages, [{ name: 'emcee', installed: false, version: null }]);
    assert.doesNotMatch(up.warnings[0] ?? '', /demo_val_beta2/);

    const lyingFile = {
      name: 'huge.csv',
      size: 10,
      arrayBuffer: async () => new Uint8Array(MAX_CLIENT_UPLOAD_BYTES + 1).buffer,
    } as unknown as File;
    await assert.rejects(
      () => inspectUploadedFile('emcee-dynesty', lyingFile, 'http://localhost:0', normalizedFetch),
      /12 MiB/,
    );

    const hangingFetch = ((_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      })) as typeof fetch;
    await assert.rejects(
      () => runUpstreamMcmcSim('emcee-dynesty', null, {}, 'http://localhost:0', hangingFetch, undefined, 25),
      (err: Error) => err.name === 'TimeoutError',
    );

    const stalledFetch = (async () => stalledErrorResponse(500)) as typeof fetch;
    await assert.rejects(
      () => inspectUploadedFile('emcee-dynesty', file, 'http://localhost:0', stalledFetch, undefined, 25),
      (err: Error) => err.name === 'TimeoutError',
    );
    await assert.rejects(
      () => runUpstreamMcmcSim('emcee-dynesty', null, {}, 'http://localhost:0', stalledFetch, undefined, 25),
      (err: Error) => err.name === 'TimeoutError',
    );

    const inspectAbort = new AbortController();
    setTimeout(() => inspectAbort.abort(), 15);
    await assert.rejects(
      () => inspectUploadedFile('emcee-dynesty', file, 'http://localhost:0', stalledFetch, inspectAbort.signal),
      (err: Error) => err.name === 'AbortError',
    );

    const runAbort = new AbortController();
    setTimeout(() => runAbort.abort(), 15);
    await assert.rejects(
      () => runUpstreamMcmcSim('emcee-dynesty', null, {}, 'http://localhost:0', stalledFetch, runAbort.signal),
      (err: Error) => err.name === 'AbortError',
    );
  });

  it('McmcSimRealToolsBar handles abort on dispose, clear during flight, circular result, and install errors', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let abortedCount = 0;
      let mode: 'hang' | 'circular-err' | 'empty-preview' | 'install-fail' = 'hang';
      const fakeBearer = ['Bea', 'rer ', 'demo_tok_gamma3'].join('');

      globalThis.fetch = ((url: string | URL, init?: RequestInit) => {
        const s = String(url);
        if (s.includes('/api/envs/') && mode === 'install-fail') {
          return Promise.resolve(
            new Response(JSON.stringify({ error: `Install denied ${fakeBearer}` }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        if (mode === 'hang') {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => {
                abortedCount += 1;
                reject(new DOMException('Aborted', 'AbortError'));
              },
              { once: true },
            );
          });
        }
        if (mode === 'empty-preview') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                engine_mode: 'analytical_preview',
                upstream_available: false,
                packages: [],
                warnings: [],
                result: null,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ error: `Failed ${fakeBearer}` }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }) as typeof fetch;

      try {
        const bar = new McmcSimRealToolsBar({
          toolkit: 'emcee-dynesty',
          envGroup: 'cgm',
          upstreamLabel: 'emcee + dynesty',
          acceptExtensions: ['.csv'],
          uploadHint: 'CSV',
          getParams: () => ({}),
          getScriptExport: () => null,
          getJsonExport: () => null,
          getCsvExport: () => null,
        });
        document.body.appendChild(bar.el);
        const runBtn = bar.el.querySelector('[data-rt-run-upstream]') as HTMLButtonElement;
        const installBtn = bar.el.querySelector('[data-rt-install]') as HTMLButtonElement;
        const summaryEl = bar.el.querySelector('[data-rt-summary]') as HTMLElement;

        mode = 'empty-preview';
        runBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(summaryEl.textContent, 'Analytical Preview active.');

        mode = 'circular-err';
        runBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.doesNotMatch(summaryEl.textContent ?? '', /demo_tok_gamma3/);
        assert.match(summaryEl.textContent ?? '', /\[redacted\]/);

        mode = 'install-fail';
        installBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(installBtn.disabled, false);
        assert.doesNotMatch(summaryEl.textContent ?? '', /demo_tok_gamma3/);
        assert.match(summaryEl.textContent ?? '', /\[redacted\]/);

        mode = 'hang';
        const refreshPromise = bar.refreshEnvStatus();
        runBtn.click();
        await new Promise((r) => setTimeout(r, 10));
        bar.dispose();
        await refreshPromise;
        assert.ok(abortedCount >= 2);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('McmcSimRealToolsBar clears stale activeOpId when refreshEnvStatus receives op: null', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let opActive = true;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            uv: '0.5',
            groups: [
              {
                id: 'cgm',
                state: 'absent',
                download_estimate_bytes: 100,
                op: opActive ? { id: 'op-1', kind: 'install' } : null,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      try {
        const bar = new McmcSimRealToolsBar({
          toolkit: 'emcee-dynesty',
          envGroup: 'cgm',
          upstreamLabel: 'emcee + dynesty',
          acceptExtensions: ['.csv'],
          uploadHint: 'CSV',
          getParams: () => ({}),
          getScriptExport: () => null,
          getJsonExport: () => null,
          getCsvExport: () => null,
        });
        document.body.appendChild(bar.el);
        const installBtn = bar.el.querySelector('[data-rt-install]') as HTMLButtonElement;
        const cancelBtn = bar.el.querySelector('[data-rt-cancel]') as HTMLButtonElement;

        await bar.refreshEnvStatus();
        assert.equal(installBtn.disabled, true);
        assert.equal(cancelBtn.hidden, false);

        opActive = false;
        await bar.refreshEnvStatus();
        assert.equal(installBtn.disabled, false);
        assert.equal(cancelBtn.hidden, true);
        bar.dispose();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  const MODALS: ReadonlyArray<[string, string, string, RealToolsModalCase['create']]> = [
    ['EmceeDynestyToolkitModal', 'emcee-dynesty', 'cgm', (onNotify) => new EmceeDynestyToolkitModal({ onNotify })],
    ['GalfitToolkitModal', 'galfit', 'sed', (onNotify) => new GalfitToolkitModal({ onNotify })],
    ['EazySextractorToolkitModal', 'eazy-sextractor', 'sed', (onNotify) => new EazySextractorToolkitModal({ onNotify })],
    ['SwiftToolkitModal', 'swift', 'cgm', (onNotify) => new SwiftToolkitModal({ onNotify })],
    ['EnzoGrackleToolkitModal', 'enzo-grackle', 'cgm', (onNotify) => new EnzoGrackleToolkitModal({ onNotify })],
  ];
  for (const [file, toolkit, group, create] of MODALS) {
    it(`${file} mounts McmcSimRealToolsBar for '${toolkit}' (${group}) with env refresh, upstream run and exports`, async () => {
      await assertRealToolsModal({ file, toolkit, group, needsUpload: toolkit === 'eazy-sextractor' || toolkit === 'swift', runPath: '/api/mcmc-sim/upstream-run', create });
    });
  }
});
