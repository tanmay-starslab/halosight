import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { assertRealToolsModal, type RealToolsModalCase } from '../../test/realToolsModal';
import { GalpyToolkitModal } from '../../components/GalpyToolkitModal';
import { LinetoolsToolkitModal } from '../../components/LinetoolsToolkitModal';
import { PynbodyToolkitModal } from '../../components/PynbodyToolkitModal';
import { PynebToolkitModal } from '../../components/PynebToolkitModal';
import { TridentYtToolkitModal } from '../../components/TridentYtToolkitModal';
import {
  Wave3dRealToolsBar,
  buildWave3dProvenanceJsonPayload,
  buildWave3dScriptHeader,
  encodeBytesToBase64,
  formatEngineProvenanceLabel,
  formatUploadSummary,
  inspectWave3dUploadedFile,
  rowsToCsv,
  runUpstreamWave3d,
  validateUploadExtension,
  type Wave3dToolkitId,
} from '../wave3dRealTools';

function stalledErrorResponse(status = 500): Response {
  const body = new ReadableStream<Uint8Array>({
    start() {},
    cancel() {},
  });
  return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
}

describe('wave3dRealTools pure helpers', () => {
  it('validates allowed extensions and rejects unsafe ones', () => {
    const exts = ['.csv', '.tsv', '.fits', '.hdf5', '.json'];
    assert.equal(validateUploadExtension('orbits.csv', exts), null);
    assert.equal(validateUploadExtension('spectrum.FITS', exts), null);
    assert.equal(validateUploadExtension('halo.hdf5', exts), null);
    assert.match(validateUploadExtension('bad.exe', exts) ?? '', /Unsupported extension/);
    assert.match(validateUploadExtension('noext', exts) ?? '', /supported extensions/);
    assert.match(validateUploadExtension('   ', exts) ?? '', /cannot be empty/);
  });

  it('formats honest provenance labels for upstream vs analytical preview', () => {
    assert.equal(
      formatEngineProvenanceLabel('upstream', 'galpy + gala', 'dyn', true),
      'Upstream (galpy + gala)',
    );
    assert.equal(
      formatEngineProvenanceLabel('analytical_preview', 'PyNeb', 'cgm', true),
      'Analytical Preview (Built-in Rust)',
    );
    assert.equal(
      formatEngineProvenanceLabel('analytical_preview', 'PyNeb', 'cgm', false),
      'Analytical Preview (Built-in Rust - cgm env not installed)',
    );
  });

  it('builds reproducible script header and provenance JSON payload', () => {
    const header = buildWave3dScriptHeader({
      toolkit: 'galpy',
      engineMode: 'analytical_preview',
      envGroup: 'dyn',
      inputFilename: 'orbits.csv',
    });
    assert.ok(header.includes('HaloSight Reproducible Export - galpy'));
    assert.ok(header.includes('Analytical Preview (Built-in Rust)'));
    assert.ok(header.includes('Managed uv environment group: dyn'));
    assert.ok(header.includes('Input dataset: orbits.csv'));

    const jsonText = buildWave3dProvenanceJsonPayload({
      provenance: {
        toolkit: 'pyneb',
        engine_mode: 'upstream',
        engine_label: 'Upstream (PyNeb)',
        env_group: 'cgm',
        packages: [{ name: 'pyneb', installed: true, version: '1.1.32' }],
        input_file: 'lines.csv',
        timestamp_utc: '2026-12-06T00:00:00.000Z',
      },
      params: { preset: 'orion' },
      upload: null,
      upstreamResult: null,
      previewResult: { te_primary_k: 9200 },
    });
    const parsed = JSON.parse(jsonText);
    assert.equal(parsed.provenance.toolkit, 'pyneb');
    assert.equal(parsed.provenance.engine_mode, 'upstream');
    assert.equal(parsed.analytical_preview.te_primary_k, 9200);
  });

  it('encodes base64, formats upload summary, and serializes CSV safely', () => {
    assert.equal(encodeBytesToBase64(new Uint8Array([104, 101, 108, 108, 111])), 'aGVsbG8=');
    const summary = formatUploadSummary({
      filename: 'spec.fits',
      format: 'fits',
      byte_size: 4096,
      columns: ['wavelength', 'flux', 'sigma'],
      row_count: 512,
      preview_rows: [],
      warnings: [],
      contentBase64: '',
    });
    assert.ok(summary.includes('spec.fits'));
    assert.ok(summary.includes('FITS'));
    assert.ok(summary.includes('512 rows'));

    const csv = rowsToCsv(['ion', 'log_n'], [['OVI', 14.35], ['C,IV', 13.8]]);
    assert.equal(csv, 'ion,log_n\nOVI,14.35\n"C,IV",13.8\n');
  });
});

describe('wave3dRealTools network helpers', () => {
  it('inspectWave3dUploadedFile posts base64 to /api/wave3d/inspect-upload', async () => {
    let calledUrl = '';
    const mockFetch = (async (url: string | URL) => {
      calledUrl = String(url);
      return new Response(
        JSON.stringify({
          filename: 'orbits.csv',
          format: 'csv',
          byte_size: 20,
          columns: ['r_kpc', 'vt_kms'],
          row_count: 1,
          preview_rows: [{ r_kpc: '8.2', vt_kms: '232.2' }],
          warnings: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const file = new File(['r_kpc,vt_kms\n8.2,232.2\n'], 'orbits.csv', { type: 'text/csv' });
    const res = await inspectWave3dUploadedFile('galpy', file, 'http://localhost:8080', mockFetch);
    assert.equal(calledUrl, 'http://localhost:8080/api/wave3d/inspect-upload');
    assert.deepEqual(res.columns, ['r_kpc', 'vt_kms']);
    assert.equal(res.row_count, 1);
  });

  it('runUpstreamWave3d posts to /api/wave3d/upstream-run and preserves honest engine_mode', async () => {
    let calledUrl = '';
    const mockFetch = (async (url: string | URL) => {
      calledUrl = String(url);
      return new Response(
        JSON.stringify({
          engine_mode: 'analytical_preview',
          upstream_available: false,
          env_group: 'cgm',
          packages: [{ name: 'linetools', installed: false, version: null }],
          warnings: ['linetools not installed'],
          result: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await runUpstreamWave3d(
      'linetools',
      null,
      { z_abs: 0.25 },
      'http://localhost:8080',
      mockFetch,
    );
    assert.equal(calledUrl, 'http://localhost:8080/api/wave3d/upstream-run');
    assert.equal(res.engine_mode, 'analytical_preview');
    assert.equal(res.upstream_available, false);
    assert.ok(res.warnings.includes('linetools not installed'));
  });

  it('guards malformed/empty/HTML/non-finite responses, script header newlines, timeouts, and secret errors', async () => {
    const header = buildWave3dScriptHeader({
      toolkit: 'galpy',
      engineMode: 'analytical_preview',
      envGroup: 'dyn\nimport sys',
      inputFilename: 'orb.csv\n#injected',
    });
    assert.equal(header.trimEnd().split('\n').length, 4);
    assert.ok(!header.includes('\nimport sys'));

    const fakeBearer = ['Bea', 'rer ', 'demo_tok_w3d1'].join('');
    const fakeQuery = ['to', 'ken=', 'demo_val_w3d2'].join('');
    const file = new File(['r_kpc,vt_kms\n8.2,232.2\n'], 'orbits.csv', { type: 'text/csv' });

    for (const bad of [
      new Response('', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      new Response('<html>bad</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
      new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ]) {
      await assert.rejects(() =>
        inspectWave3dUploadedFile('galpy', file, 'http://localhost:8080/', (async () => bad.clone()) as typeof fetch),
      );
      await assert.rejects(() =>
        runUpstreamWave3d('galpy', null, {}, 'http://localhost:8080/', (async () => bad.clone()) as typeof fetch),
      );
    }

    const secretFail = (async () =>
      new Response(JSON.stringify({ error: `Unauthorized ${fakeBearer} ?${fakeQuery}` }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    await assert.rejects(
      () => inspectWave3dUploadedFile('pyneb', file, 'http://localhost:8080', secretFail),
      (err: Error) => {
        assert.doesNotMatch(err.message, /demo_tok_w3d1|demo_val_w3d2/);
        assert.match(err.message, /\[redacted\]/);
        return true;
      },
    );
    await assert.rejects(
      () => runUpstreamWave3d('pyneb', null, {}, 'http://localhost:8080', secretFail),
      (err: Error) => {
        assert.doesNotMatch(err.message, /demo_tok_w3d1|demo_val_w3d2/);
        assert.match(err.message, /\[redacted\]/);
        return true;
      },
    );

    const badNorm = (async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => ({
        filename: 'orbits.csv',
        format: 'csv',
        byte_size: Number.POSITIVE_INFINITY,
        row_count: Number.NaN,
        shape: [8, '4'],
        header_cards: ['bad'],
        preview_rows: [null, { r_kpc: 8.2 }],
        warnings: [`Warn ${fakeBearer}`],
      }),
    }) as unknown as Response) as typeof fetch;
    const norm = await inspectWave3dUploadedFile('galpy', file, 'http://localhost:8080///', badNorm);
    assert.equal(norm.byte_size, file.size);
    assert.equal(norm.row_count, 0);
    assert.deepEqual(norm.shape, [8, 4]);
    assert.deepEqual(norm.header_cards, {});
    assert.deepEqual(norm.preview_rows, [{ r_kpc: '8.2' }]);
    assert.doesNotMatch(norm.warnings[0] ?? '', /demo_tok_w3d1/);

    const invalidSizeFile = {
      name: 'bad.csv',
      size: -5,
      arrayBuffer: async () => new Uint8Array(0).buffer,
    } as unknown as File;
    await assert.rejects(
      () => inspectWave3dUploadedFile('galpy', invalidSizeFile, 'http://localhost:8080', badNorm),
      /invalid size/,
    );

    const hanging = ((_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      })) as typeof fetch;
    await assert.rejects(
      () => runUpstreamWave3d('galpy', null, {}, 'http://localhost:8080', hanging, undefined, 25),
      (err: Error) => err.name === 'TimeoutError',
    );

    const stalledFetch = (async () => stalledErrorResponse(500)) as typeof fetch;
    await assert.rejects(
      () => inspectWave3dUploadedFile('galpy', file, 'http://localhost:8080', stalledFetch, undefined, 25),
      (err: Error) => err.name === 'TimeoutError',
    );
    await assert.rejects(
      () => runUpstreamWave3d('galpy', null, {}, 'http://localhost:8080', stalledFetch, undefined, 25),
      (err: Error) => err.name === 'TimeoutError',
    );

    const inspectAbort = new AbortController();
    setTimeout(() => inspectAbort.abort(), 15);
    await assert.rejects(
      () => inspectWave3dUploadedFile('galpy', file, 'http://localhost:8080', stalledFetch, inspectAbort.signal),
      (err: Error) => err.name === 'AbortError',
    );

    const runAbort = new AbortController();
    setTimeout(() => runAbort.abort(), 15);
    await assert.rejects(
      () => runUpstreamWave3d('galpy', null, {}, 'http://localhost:8080', stalledFetch, runAbort.signal),
      (err: Error) => err.name === 'AbortError',
    );
  });
});

describe('Wave3dRealToolsBar DOM component and Wave 3d modal wiring', () => {
  it('renders honest Analytical Preview badge, 1-click install, upload, and export controls for all 5 toolkits', async () => {
    const cases: Array<[Wave3dToolkitId, string, string]> = [
      ['galpy', 'dyn', 'galpy + gala'],
      ['pyneb', 'cgm', 'PyNeb'],
      ['linetools', 'cgm', 'linetools + specutils'],
      ['pynbody', 'cgm', 'pynbody + tangos'],
      ['trident-yt', 'cgm', 'yt + Trident'],
    ];

    await withDom(async ({ document }) => {
      for (const [toolkit, envGroup, label] of cases) {
        document.body.innerHTML = '';
        const bar = new Wave3dRealToolsBar({
          toolkit,
          envGroup,
          upstreamLabel: label,
          acceptExtensions: ['.csv', '.fits', '.hdf5'],
          uploadHint: 'CSV / FITS / HDF5',
          getParams: () => ({}),
          getScriptExport: () => ({ filename: `run_${toolkit}.py`, content: 'print("ok")\n' }),
          getJsonExport: () => ({ filename: `${toolkit}.json`, data: { ok: true } }),
          getCsvExport: () => ({ filename: `${toolkit}.csv`, headers: ['a'], rows: [[1]] }),
        });
        document.body.appendChild(bar.el);

        assert.equal(bar.el.getAttribute('data-realtools-bar'), toolkit);
        assert.ok(bar.el.querySelector('[data-rt-badge]')?.textContent?.includes('Analytical Preview'));
        assert.ok(bar.el.querySelector('[data-rt-install]')?.textContent?.includes(`Install ${envGroup} env`));
        assert.notEqual(bar.el.querySelector('[data-rt-upload]'), null);
        assert.notEqual(bar.el.querySelector('[data-rt-run-upstream]'), null);
        assert.notEqual(bar.el.querySelector('[data-rt-export-py]'), null);
        assert.notEqual(bar.el.querySelector('[data-rt-export-json]'), null);
        assert.notEqual(bar.el.querySelector('[data-rt-export-csv]'), null);

        bar.dispose();
      }
    });
  });

  it('renders interactive upstream results and collapse toggle when Run Upstream succeeds', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            engine_mode: 'upstream',
            upstream_available: true,
            env_group: 'cgm',
            packages: [{ name: 'pyneb', installed: true, version: '1.1.32' }],
            warnings: [],
            result: {
              engine: 'pyneb',
              input_source: 'parameters',
              te_k: 9450.25,
              ne_cm3: 1850.5,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      try {
        const bar = new Wave3dRealToolsBar({
          toolkit: 'pyneb',
          envGroup: 'cgm',
          upstreamLabel: 'PyNeb',
          acceptExtensions: ['.csv', '.json'],
          uploadHint: 'CSV / JSON',
          getParams: () => ({ o3_4363_5007: 0.0085 }),
          getScriptExport: () => ({ filename: 'run_pyneb.py', content: 'print("pyneb")\n' }),
          getJsonExport: () => ({ filename: 'pyneb.json', data: { ok: true } }),
          getCsvExport: () => ({ filename: 'pyneb.csv', headers: ['te_k'], rows: [[9450.25]] }),
        });
        document.body.appendChild(bar.el);

        const runBtn = bar.el.querySelector('[data-rt-run-upstream]') as HTMLButtonElement;
        runBtn.click();
        await new Promise((r) => setTimeout(r, 10));

        assert.equal(bar.getEngineMode(), 'upstream');
        assert.ok(bar.el.querySelector('[data-rt-badge]')?.textContent?.includes('Upstream (PyNeb)'));
        const resultsEl = bar.el.querySelector('[data-rt-results]') as HTMLElement;
        assert.equal(resultsEl.hidden, false);
        assert.ok(resultsEl.textContent?.includes('9450.25'));
        assert.ok(resultsEl.textContent?.includes('pyneb 1.1.32'));

        const toggleBtn = bar.el.querySelector('[data-rt-toggle-results]') as HTMLButtonElement;
        assert.equal(toggleBtn.textContent, 'Collapse');
        toggleBtn.click();
        assert.equal(bar.el.querySelector('[data-rt-toggle-results]')?.textContent, 'Expand');

        bar.dispose();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('renders N/A for non-finite numbers, bounds large arrays, aborts on dispose, and redacts errors', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let aborted = 0;
      let phase: 'upstream-nan' | 'secret-err' | 'upload-preview' | 'hang' = 'upstream-nan';
      const fakeBearer = ['Bea', 'rer ', 'demo_tok_w3d3'].join('');

      globalThis.fetch = ((url: string | URL, init?: RequestInit) => {
        if (String(url).endsWith('/api/wave3d/inspect-upload')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                filename: 'preview.csv',
                format: 'csv',
                byte_size: 16,
                columns: ['val', 'toString'],
                row_count: 2,
                preview_rows: [['not', 'a', 'record'], { val: '1.25' }],
                warnings: [],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (phase === 'upstream-nan') {
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers({ 'Content-Type': 'application/json' }),
            json: async () => ({
              engine_mode: 'upstream',
              upstream_available: true,
              env_group: 'dyn',
              packages: [{ name: 'galpy', installed: true, version: '1.10' }],
              warnings: [],
              result: {
                engine: 'galpy',
                energy: null,
                bad_num: Number.POSITIVE_INFINITY,
                vec: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
                rows: [{ r: 8.2, label: 'sun' }, null],
              },
            }),
          } as unknown as Response);
        }
        if (phase === 'secret-err') {
          return Promise.resolve(
            new Response(JSON.stringify({ error: `Bad ${fakeBearer}` }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              aborted += 1;
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true },
          );
        });
      }) as typeof fetch;

      try {
        const bar = new Wave3dRealToolsBar({
          toolkit: 'galpy',
          envGroup: 'dyn',
          upstreamLabel: 'galpy + gala',
          acceptExtensions: ['.csv'],
          uploadHint: 'CSV',
          getParams: () => ({}),
          getScriptExport: () => null,
          getJsonExport: () => null,
          getCsvExport: () => null,
        });
        document.body.appendChild(bar.el);
        const runBtn = bar.el.querySelector('[data-rt-run-upstream]') as HTMLButtonElement;
        const summaryEl = bar.el.querySelector('[data-rt-summary]') as HTMLElement;
        const resultsEl = bar.el.querySelector('[data-rt-results]') as HTMLElement;

        phase = 'upstream-nan';
        runBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(resultsEl.textContent?.includes('N/A'));
        assert.ok(resultsEl.textContent?.includes('(+2 more)'));
        assert.ok(resultsEl.textContent?.includes('8.2'));

        phase = 'secret-err';
        runBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.doesNotMatch(summaryEl.textContent ?? '', /demo_tok_w3d3/);
        assert.match(summaryEl.textContent ?? '', /\[redacted\]/);

        const fileInput = bar.el.querySelector('[data-rt-file]') as HTMLInputElement;
        const previewFile = new File(['val\n1.25\n'], 'preview.csv', { type: 'text/csv' });
        Object.defineProperty(fileInput, 'files', { value: [previewFile], configurable: true });
        fileInput.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(resultsEl.textContent?.includes('1.25'));
        assert.ok(!resultsEl.textContent?.includes('function toString'));

        phase = 'hang';
        const refreshPromise = bar.refreshEnvStatus();
        runBtn.click();
        await new Promise((r) => setTimeout(r, 10));
        bar.dispose();
        await refreshPromise;
        assert.ok(aborted >= 2);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  const MODALS: ReadonlyArray<[string, string, string, RealToolsModalCase['create']]> = [
    ['GalpyToolkitModal', 'galpy', 'dyn', (onNotify) => new GalpyToolkitModal({ onNotify })],
    ['PynebToolkitModal', 'pyneb', 'cgm', (onNotify) => new PynebToolkitModal({ onNotify })],
    ['LinetoolsToolkitModal', 'linetools', 'cgm', (onNotify) => new LinetoolsToolkitModal({ onNotify })],
    ['PynbodyToolkitModal', 'pynbody', 'cgm', (onNotify) => new PynbodyToolkitModal({ onNotify })],
    ['TridentYtToolkitModal', 'trident-yt', 'cgm', (onNotify) => new TridentYtToolkitModal({ onNotify })],
  ];
  const OWN_RUN: Record<string, string> = { galpy: 'galpy-gala', pynbody: 'pynbody-tangos', 'trident-yt': 'trident-yt' };
  for (const [file, toolkit, group, create] of MODALS) {
    it(`${file} mounts Wave3dRealToolsBar for '${toolkit}' (${group}) with env refresh, upstream run and exports`, async () => {
      await assertRealToolsModal({ file, toolkit, group, ownRun: OWN_RUN[toolkit] && `/api/toolkits/${OWN_RUN[toolkit]}/run`, runPath: '/api/wave3d/upstream-run', create });
    });
  }
});
