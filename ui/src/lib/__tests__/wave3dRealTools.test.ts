import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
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

const readComponent = (name: string) =>
  readFileSync(resolve(process.cwd(), 'src/components', name), 'utf8');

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

  it('wires Wave3dRealToolsBar cleanly into all 5 Wave 3d modals with zero dot separators', () => {
    const modals = [
      { file: 'GalpyToolkitModal.ts', id: 'galpy', group: 'dyn' },
      { file: 'PynebToolkitModal.ts', id: 'pyneb', group: 'cgm' },
      { file: 'LinetoolsToolkitModal.ts', id: 'linetools', group: 'cgm' },
      { file: 'PynbodyToolkitModal.ts', id: 'pynbody', group: 'cgm' },
      { file: 'TridentYtToolkitModal.ts', id: 'trident-yt', group: 'cgm' },
    ];
    for (const m of modals) {
      const code = readComponent(m.file);
      assert.ok(code.includes('Wave3dRealToolsBar'), `${m.file} must wire Wave3dRealToolsBar`);
      assert.ok(code.includes(`toolkit: '${m.id}'`), `${m.file} must specify toolkit '${m.id}'`);
      assert.ok(code.includes(`envGroup: '${m.group}'`), `${m.file} must specify envGroup '${m.group}'`);
      assert.ok(code.includes('refreshEnvStatus'), `${m.file} must refresh managed env status on open`);
      assert.ok(code.includes('getScriptExport'), `${m.file} must provide reproducible script export`);
      assert.ok(code.includes('getJsonExport'), `${m.file} must provide JSON export`);
      assert.ok(code.includes('getCsvExport'), `${m.file} must provide CSV export`);
      assert.ok(code.includes('onStatusChanged'), `${m.file} must sync header badge via onStatusChanged`);
      assert.equal(
        code.includes('\u00b7') || code.includes('\u2022'),
        false,
        `${m.file} must not contain middle-dot or bullet separators`,
      );
    }
  });
});
