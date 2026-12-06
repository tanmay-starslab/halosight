import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildProvenanceJsonPayload,
  buildReproducibleScriptHeader,
  encodeBytesToBase64,
  formatEngineProvenanceLabel,
  formatUploadSummary,
  inspectUploadedFile,
  rowsToCsv,
  runUpstreamMcmcSim,
  validateUploadExtension,
  type UploadedDatasetInspection,
} from '../mcmcSimRealTools';

const readComponent = (name: string) =>
  readFileSync(resolve(process.cwd(), 'src/components', name), 'utf8');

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

  it('wires McmcSimRealToolsBar cleanly into all 5 Wave 3c modals with zero dot separators', () => {
    const modals = [
      { file: 'EmceeDynestyToolkitModal.ts', id: 'emcee-dynesty', group: 'cgm' },
      { file: 'GalfitToolkitModal.ts', id: 'galfit', group: 'sed' },
      { file: 'EazySextractorToolkitModal.ts', id: 'eazy-sextractor', group: 'sed' },
      { file: 'SwiftToolkitModal.ts', id: 'swift', group: 'cgm' },
      { file: 'EnzoGrackleToolkitModal.ts', id: 'enzo-grackle', group: 'cgm' },
    ];
    for (const m of modals) {
      const code = readComponent(m.file);
      assert.ok(code.includes('McmcSimRealToolsBar'), `${m.file} must wire McmcSimRealToolsBar`);
      assert.ok(code.includes(`toolkit: '${m.id}'`), `${m.file} must specify toolkit '${m.id}'`);
      assert.ok(code.includes(`envGroup: '${m.group}'`), `${m.file} must specify envGroup '${m.group}'`);
      assert.ok(code.includes('refreshEnvStatus'), `${m.file} must refresh managed env status on open`);
      assert.ok(code.includes('getScriptExport'), `${m.file} must provide reproducible script export`);
      assert.ok(code.includes('getJsonExport'), `${m.file} must provide JSON export`);
      assert.ok(code.includes('getCsvExport'), `${m.file} must provide CSV export`);
      assert.equal(
        code.includes('\u00b7') || code.includes('\u2022'),
        false,
        `${m.file} must not contain middle-dot or bullet separators`,
      );
    }
  });
});
