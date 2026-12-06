import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  buildProvenanceJsonPayload,
  detectUploadedFormat,
  extractNumericPairs,
  extractNumericTriplets,
  formatEngineProvenance,
  parseDelimitedText,
  parseFitsBytes,
  parseHdf5Bytes,
  parseJsonDataset,
  parseUploadedBuffer,
  probeToolkitEnvReady,
  triggerToolkitEnvInstall,
} from '../toolkitRealTools';

function fitsCard(key: string, value: string): string {
  const lhs = `${key.padEnd(8, ' ')}= ${value}`;
  return lhs.padEnd(80, ' ').slice(0, 80);
}

function buildFitsBlock(cards: string[]): Uint8Array {
  const block = new Uint8Array(2880);
  block.fill(0x20);
  const enc = new TextEncoder();
  const all = [...cards, 'END'.padEnd(80, ' ')];
  all.forEach((card, idx) => {
    block.set(enc.encode(card.padEnd(80, ' ').slice(0, 80)), idx * 80);
  });
  return block;
}

function buildMinimalFitsBintable(): Uint8Array {
  const primary = buildFitsBlock([
    fitsCard('SIMPLE', '                   T'),
    fitsCard('BITPIX', '                   8'),
    fitsCard('NAXIS', '                   0'),
    fitsCard('EXTEND', '                   T'),
    fitsCard('OBJECT', "'TEST_HALOS'"),
    fitsCard('REDSHIFT', '                 0.5'),
  ]);
  const extHeader = buildFitsBlock([
    fitsCard('XTENSION', "'BINTABLE'"),
    fitsCard('BITPIX', '                   8'),
    fitsCard('NAXIS', '                   2'),
    fitsCard('NAXIS1', '                  16'),
    fitsCard('NAXIS2', '                   2'),
    fitsCard('PCOUNT', '                   0'),
    fitsCard('GCOUNT', '                   1'),
    fitsCard('TFIELDS', '                   2'),
    fitsCard('TTYPE1', "'log10_mass'"),
    fitsCard('TFORM1', "'1D'"),
    fitsCard('TTYPE2', "'c200c'"),
    fitsCard('TFORM2', "'1D'"),
  ]);
  const data = new Uint8Array(2880);
  const dv = new DataView(data.buffer);
  dv.setFloat64(0, 12.5, false);
  dv.setFloat64(8, 7.2, false);
  dv.setFloat64(16, 14.0, false);
  dv.setFloat64(24, 4.1, false);

  const out = new Uint8Array(primary.length + extHeader.length + data.length);
  out.set(primary, 0);
  out.set(extHeader, primary.length);
  out.set(data, primary.length + extHeader.length);
  return out;
}

describe('toolkitRealTools upload parsing, provenance, managed-env install, and export', () => {
  it('parses CSV and comment-header ASCII/ECSV tables cleanly', () => {
    const csv = 'log10_mass,c200c,label\n12.1,8.5,"MW Halo"\n14.2,4.3,"Cluster"\n';
    const ds = parseDelimitedText('halos.csv', csv);
    assert.equal(ds.format, 'csv');
    assert.equal(ds.rowCount, 2);
    assert.deepEqual(ds.columns, ['log10_mass', 'c200c', 'label']);
    assert.deepEqual(ds.numericColumns, ['log10_mass', 'c200c']);
    assert.equal(ds.rows[0].log10_mass, 12.1);
    assert.equal(ds.rows[0].label, 'MW Halo');

    const pairs = extractNumericPairs(ds, ['log10_mass'], ['c200c']);
    assert.ok(pairs);
    assert.deepEqual(pairs.xs, [12.1, 14.2]);
    assert.deepEqual(pairs.ys, [8.5, 4.3]);

    const ecsv = '# log_nhi log_f_nx\n14.0 -14.2\n17.5 -19.8\n';
    const ds2 = parseDelimitedText('cddf.ecsv', ecsv);
    assert.deepEqual(ds2.columns, ['log_nhi', 'log_f_nx']);
    assert.equal(ds2.rows[1].log_nhi, 17.5);
  });

  it('parses JSON datasets (row arrays, column arrays, and nested tables)', () => {
    const rowArr = parseJsonDataset('phot.json', JSON.stringify([
      { lambda_um: 0.5, f_nu_mjy: 1.2 },
      { lambda_um: 100.0, f_nu_mjy: 45.0 },
    ]));
    assert.equal(rowArr.format, 'json');
    assert.equal(rowArr.rowCount, 2);
    assert.equal(rowArr.rows[1].f_nu_mjy, 45.0);

    const colObj = parseJsonDataset('pk.json', JSON.stringify({
      z: 0.5,
      k_h_mpc: [0.01, 0.1, 1.0],
      pk: [12000, 4500, 110],
    }));
    assert.equal(colObj.rowCount, 3);
    assert.equal(colObj.metadata.z, 0.5);
    assert.equal(colObj.rows[2].pk, 110);
  });

  it('parses standard FITS BINTABLE files and metadata without external libraries', () => {
    const fitsBytes = buildMinimalFitsBintable();
    assert.equal(detectUploadedFormat('catalog.fits', fitsBytes), 'fits');
    const ds = parseFitsBytes('catalog.fits', fitsBytes);
    assert.equal(ds.format, 'fits');
    assert.equal(ds.rowCount, 2);
    assert.deepEqual(ds.columns, ['log10_mass', 'c200c']);
    assert.equal(ds.metadata.object, 'TEST_HALOS');
    assert.equal(ds.metadata.redshift, 0.5);
    assert.ok(Math.abs((ds.rows[0].log10_mass as number) - 12.5) < 1e-12);
    assert.ok(Math.abs((ds.rows[1].c200c as number) - 4.1) < 1e-12);

    const viaBuf = parseUploadedBuffer('catalog.fits', fitsBytes);
    assert.equal(viaBuf.rowCount, 2);
  });

  it('enforces honest Upstream vs Analytical Preview provenance labels', () => {
    const absent = formatEngineProvenance({
      toolkitName: 'COLOSSUS',
      packageLabel: 'colossus',
      envGroup: 'cgm',
      activeMode: 'analytical_preview',
      upstreamInstalled: false,
    });
    assert.equal(absent.badgeText, 'Analytical Preview');
    assert.equal(absent.isUpstream, false);
    assert.equal(absent.installVisible, true);
    assert.equal(absent.installLabel, 'Install Managed Env (cgm)');

    const ready = formatEngineProvenance({
      toolkitName: 'COLOSSUS',
      packageLabel: 'colossus',
      envGroup: 'cgm',
      activeMode: 'analytical_preview',
      upstreamInstalled: true,
      upstreamVersion: '1.4.0',
    });
    assert.equal(ready.badgeText, 'Analytical Preview (colossus v1.4.0 ready)');
    assert.equal(ready.isUpstream, false);
    assert.equal(ready.installVisible, false);

    const upstream = formatEngineProvenance({
      toolkitName: 'COLOSSUS',
      packageLabel: 'colossus',
      envGroup: 'cgm',
      activeMode: 'upstream',
      upstreamInstalled: true,
      upstreamVersion: '1.4.0',
    });
    assert.equal(upstream.badgeText, 'Upstream (colossus v1.4.0)');
    assert.equal(upstream.isUpstream, true);
    assert.equal(upstream.installVisible, false);
  });

  it('drives 1-click managed-env install (/api/envs/{group}/install) and backend install (/api/backends/install)', async () => {
    const calls: string[] = [];
    const progress: string[] = [];
    const enc = new TextEncoder();

    const makeStream = (lines: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode(lines.join('\n') + '\n'));
          controller.close();
        },
      });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/api/envs/cgm/install')) {
        return new Response(JSON.stringify({ op_id: 'op-123' }), { status: 200 });
      }
      if (url.endsWith('/api/envs/ops/op-123/events')) {
        return new Response(
          makeStream([
            JSON.stringify({ t: 'phase', phase: 'download', step: 1, of: 2 }),
            JSON.stringify({ t: 'done', ok: true, cancelled: false, error: null }),
          ]),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/backends/install')) {
        return new Response(
          makeStream([
            JSON.stringify({ t: 'log', line: 'Installing pcigale...' }),
            JSON.stringify({ t: 'done', ok: true, code: 0, error: null }),
          ]),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const envRes = await triggerToolkitEnvInstall({
      envGroup: 'cgm',
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: mockFetch,
      onProgress: (p) => progress.push(p),
    });
    assert.equal(envRes.ok, true);
    assert.deepEqual(calls, [
      'http://127.0.0.1:8080/api/envs/cgm/install',
      'http://127.0.0.1:8080/api/envs/ops/op-123/events',
    ]);
    assert.ok(progress.some((p) => p.includes('download')));

    const pkgRes = await triggerToolkitEnvInstall({
      envGroup: null,
      backendId: 'cigale',
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: mockFetch,
    });
    assert.equal(pkgRes.ok, true);
    assert.ok(calls.includes('http://127.0.0.1:8080/api/backends/install'));
  });

  it('builds reproducible JSON export payloads with explicit provenance metadata', () => {
    const payload = buildProvenanceJsonPayload(
      {
        toolkit: 'pyigm',
        engine_mode: 'analytical_preview',
        engine_label: 'Analytical Preview',
        env_group: 'cgm',
        upstream_version: null,
        uploaded_file: 'absorbers.fits',
        uploaded_rows: 14,
      },
      { redshift: 2.4 },
      { l_z_lls: 1.5 },
    );
    const prov = payload.provenance as Record<string, unknown>;
    assert.equal(prov.toolkit, 'pyigm');
    assert.equal(prov.engine_mode, 'analytical_preview');
    assert.equal(prov.uploaded_file, 'absorbers.fits');
    assert.equal(prov.uploaded_rows, 14);
    assert.ok(typeof prov.exported_at_utc === 'string' && prov.exported_at_utc.length > 10);
  });

  it('validates HDF5 superblock magic bytes and probes managed env readiness', async () => {
    assert.ok(TOOLKIT_UPLOAD_ACCEPT.includes('.hdf5'));
    assert.ok(TOOLKIT_UPLOAD_ACCEPT.includes('.h5'));

    const h5 = new Uint8Array(64);
    h5.set([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0x02], 0);
    assert.equal(detectUploadedFormat('snapshot_001.hdf5', h5), 'hdf5');
    const ds = parseHdf5Bytes('snapshot_001.hdf5', h5);
    assert.equal(ds.format, 'hdf5');
    assert.equal(ds.metadata.superblock_version, 2);
    assert.equal(ds.metadata.hdf5_verified, true);
    assert.ok(ds.summary.includes('HDF5 v2'));

    assert.throws(() => parseUploadedBuffer('bad.h5', new Uint8Array([1, 2, 3, 4])), /superblock signature/);

    const ready = await probeToolkitEnvReady('jax', {
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            root: '/tmp/envs',
            uv: '/usr/bin/uv',
            python: '3.12',
            free_bytes: 1000,
            groups: [{ id: 'jax', state: 'ready' }],
          }),
          { status: 200 },
        ),
    });
    assert.equal(ready, true);
  });

  it('validates HDF5 superblock signatures, Real Upstream prefix, and numeric triplet extraction', () => {
    const h5 = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    assert.equal(detectUploadedFormat('snap.hdf5', h5), 'hdf5');
    const parsedH5 = parseHdf5Bytes('snap.hdf5', h5);
    assert.equal(parsedH5.format, 'hdf5');
    assert.equal(parsedH5.metadata.hdf5_verified, true);
    assert.throws(() => parseHdf5Bytes('bad.h5', new Uint8Array([1, 2, 3, 4])), /HDF5/);

    const realProv = formatEngineProvenance({
      toolkitName: 'rbcodes',
      packageLabel: 'rbcodes',
      envGroup: 'cgm',
      activeMode: 'upstream',
      upstreamInstalled: true,
      upstreamVersion: '3.1.0',
      upstreamPrefix: 'Real Upstream',
    });
    assert.equal(realProv.badgeText, 'Real Upstream (rbcodes v3.1.0)');

    const spec = parseDelimitedText('spec.csv', 'wave_a,flux,err\n1215.0,0.9,0.05\n1215.5,0.4,0.05\n');
    const tri = extractNumericTriplets(spec, ['wave_a'], ['flux'], ['err']);
    assert.ok(tri);
    assert.deepEqual(tri.xs, [1215.0, 1215.5]);
    assert.deepEqual(tri.ys, [0.9, 0.4]);
    assert.deepEqual(tri.errs, [0.05, 0.05]);
  });
});
