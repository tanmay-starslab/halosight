import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT,
  detectUploadedFormat,
  parseDelimitedText,
  parseHdf5Bytes,
  parseUploadedBuffer,
} from '../../lib/toolkitRealTools';
import {
  extractPhotometryPointsFromDataset,
  extractSpectrum1dFromDataset,
  runUpstreamPianistpyProfile,
  runUpstreamSedEngine,
} from '../../lib/sedSpectraRealTools';

const readComponent = (name: string) =>
  readFileSync(resolve(process.cwd(), 'src/components', name), 'utf8');

describe('Real-Tools Wave 3E (Bagpipes, Prospector, Dsps, Galapy, Grizli, Pianistpy)', () => {
  it('validates HDF5 superblock magic signatures and rejects corrupt HDF5 payloads', () => {
    const validHdf5 = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    assert.equal(detectUploadedFormat('sed_library.hdf5', validHdf5), 'hdf5');
    assert.equal(detectUploadedFormat('ssp_templates.h5'), 'hdf5');

    const parsed = parseUploadedBuffer('ssp_templates.h5', validHdf5);
    assert.equal(parsed.format, 'hdf5');
    assert.equal(parsed.metadata.hdf5_verified, true);
    assert.ok(parsed.summary.includes('HDF5'));

    assert.throws(
      () => parseHdf5Bytes('bad.hdf5', new Uint8Array([0x01, 0x02, 0x03, 0x04])),
      /missing the standard 8-byte HDF5 superblock signature/,
    );
  });

  it('extracts broadband photometry and 1D spectra across micron/Angstrom and uJy/mJy units', () => {
    const photCsv = 'band,lambda_um,flux_ujy,err_ujy\nF115W,1.15,2.4,0.2\nF444W,4.44,8.1,0.5\n';
    const dsUm = parseDelimitedText('jwst_phot.csv', photCsv);
    const ptsUm = extractPhotometryPointsFromDataset(dsUm);
    assert.ok(ptsUm);
    assert.equal(ptsUm.length, 2);
    assert.equal(ptsUm[0].label, 'F115W');
    assert.equal(ptsUm[0].wave_um, 1.15);
    assert.equal(ptsUm[0].flux_ujy, 2.4);
    assert.equal(ptsUm[0].err_ujy, 0.2);

    const specAngCsv = 'wave_obs_a,fnu_mjy\n12500,0.015\n25000,0.042\n';
    const dsAng = parseDelimitedText('spec.csv', specAngCsv);
    const spec = extractSpectrum1dFromDataset(dsAng);
    assert.ok(spec);
    assert.equal(spec.length, 2);
    assert.ok(Math.abs(spec[0].wave_um - 1.25) < 1e-9);
    assert.ok(Math.abs(spec[0].flux - 15.0) < 1e-9);
  });

  it('calls POST /api/upstream-sed/run with honest upstream vs analytical_preview provenance', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const okFetch = (async (_url: string | URL, init?: RequestInit) => {
      seenBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          engine: 'bagpipes',
          engine_mode: 'upstream',
          engine_version: '1.4.1',
          sampler_used: 'nautilus',
          provenance_note: 'Executed real upstream bagpipes',
          chi2: 3.12,
          reduced_chi2: 0.78,
          best_fit: { z: 2.04, log_mstar: 10.4, av_mag: 0.6, log_age_gyr: 0.1, log_z_zsun: -0.2, sfr_msun_yr: 18.0, m_uv: -21.2 },
          sed_curve: [{ wave_um: 1.15, model_ujy: 2.3, continuum_ujy: 2.1 }],
          obs_residuals: [],
          posterior_summary: [],
          reproducible_script: 'import bagpipes as pipes',
          bibtex: '@article{Carnall2018}',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const up = await runUpstreamSedEngine({
      engine: 'bagpipes',
      points: [{ label: 'F115W', wave_um: 1.15, flux_ujy: 2.4, err_ujy: 0.2 }],
      priors: { z: [1.5, 2.5], log_mstar: [7, 12], av_mag: [0, 3], log_age_gyr: [-1, 1], log_z_zsun: [-2, 0.3] },
      sspFile: 'ssp_test.h5',
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: okFetch,
    });
    assert.equal(up.ok, true);
    assert.equal(up.engine_mode, 'upstream');
    assert.equal(up.engine_version, '1.4.1');
    assert.equal(seenBodies[0]?.engine, 'bagpipes');
    assert.equal(seenBodies[0]?.ssp_file, 'ssp_test.h5');

    const failFetch = (async () =>
      new Response(JSON.stringify({ error: 'ssp_file outside allowed roots' }), { status: 400 })) as typeof fetch;
    const fallback = await runUpstreamSedEngine({
      engine: 'dsps',
      points: [{ label: 'F115W', wave_um: 1.15, flux_ujy: 2.4, err_ujy: 0.2 }],
      priors: { z: [0.1, 1.0], log_mstar: [7, 12], av_mag: [0, 3], log_age_gyr: [-1, 1], log_z_zsun: [-2, 0.3] },
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: failFetch,
    });
    assert.equal(fallback.ok, false);
    assert.equal(fallback.engine_mode, 'analytical_preview');
    assert.match(fallback.error ?? '', /allowed roots/);
  });

  it('executes upstream PIANISTpy profile via /api/upstream/run + job status polling', async () => {
    const calls: string[] = [];
    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      calls.push(s);
      if (s.endsWith('/api/upstream/run')) {
        return new Response(JSON.stringify({ job_id: 'upjob-1', status: 'queued' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          job_id: 'upjob-1',
          status: 'succeeded',
          stdout_tail: 'DoublePowerLaw initialized',
          elapsed_ms: 42,
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const res = await runUpstreamPianistpyProfile({
      profile: 'nfw',
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: mockFetch,
    });
    assert.equal(res.ok, true);
    assert.equal(res.engine_mode, 'upstream');
    assert.equal(res.job_id, 'upjob-1');
    assert.ok(calls.some((c) => c.endsWith('/api/upstream/jobs/upjob-1')));
  });

  it('wires file upload, honest provenance, 1-click install, upstream execution, and CSV/JSON exports across all 6 Wave 3E modals', () => {
    assert.ok(TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT.includes('.hdf5'));
    assert.ok(TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT.includes('.fits'));
    assert.ok(TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT.includes('.csv'));

    const specs = [
      { file: 'BagpipesToolkitModal.ts', envGroup: "'sed'", backendId: "'bagpipes'", upstream: 'runUpstreamSedEngine' },
      { file: 'ProspectorToolkitModal.ts', envGroup: "'sed'", backendId: "'prospector'", upstream: 'runUpstreamSedEngine' },
      { file: 'DspsToolkitModal.ts', envGroup: "'jax'", backendId: "'dsps'", upstream: 'runUpstreamSedEngine' },
      { file: 'GalapyToolkitModal.ts', envGroup: 'null', backendId: "'galapy'", upstream: 'runUpstreamSedEngine' },
      { file: 'GrizliToolkitModal.ts', envGroup: 'null', backendId: "'grizli'", upstream: 'beams_fits_path' },
      { file: 'PianistpyToolkitModal.ts', envGroup: "'jax'", backendId: "'pianistpy'", upstream: 'runUpstreamPianistpyProfile' },
    ];

    for (const spec of specs) {
      const code = readComponent(spec.file);
      assert.ok(code.includes('type="file"'), `${spec.file} must render a file upload input`);
      assert.ok(code.includes('TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT'), `${spec.file} must accept CSV/TSV/JSON/FITS/HDF5`);
      assert.ok(code.includes('parseUploadedToolkitFile'), `${spec.file} must parse uploaded user files`);
      assert.ok(code.includes('formatEngineProvenance'), `${spec.file} must use honest formatEngineProvenance`);
      assert.ok(code.includes('triggerToolkitEnvInstall'), `${spec.file} must wire 1-click install`);
      assert.ok(code.includes(`envGroup: ${spec.envGroup}`), `${spec.file} must configure envGroup ${spec.envGroup}`);
      assert.ok(code.includes(`backendId: ${spec.backendId}`), `${spec.file} must configure backendId ${spec.backendId}`);
      assert.ok(code.includes(spec.upstream), `${spec.file} must wire real upstream execution (${spec.upstream})`);
      assert.ok(code.includes('exportToolkitJson'), `${spec.file} must export JSON with provenance`);
      assert.ok(code.includes('CSV'), `${spec.file} must export CSV`);
      assert.equal(code.includes('\u00b7') || code.includes('\u2022'), false, `${spec.file} must not contain dot separators`);
      assert.equal(/\stitle="/.test(code), false, `${spec.file} must not use native title attributes`);
    }
  });
});
