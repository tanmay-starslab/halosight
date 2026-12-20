import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { assertModalShell, assertRequestLifecycle } from '../../test/modalShell';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { getToolkitGlassIcon, hasToolkitGlassIcon, resolveToolkitGlassIconId } from '../../icons/toolkitGlassIcons';
import { parseDeepLinkParams } from '../../lib/deepLinks';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';
import {
  MSAEXP_PRESETS,
  defaultMsaexpRequest,
  encodeMsaexpBytesToBase64,
  isFitsUploadFile,
  msaexpEbvText,
  msaexpStatusMessage,
  serializeMsaexpCsv,
  type MsaexpToolkitResponse,
  MsaexpToolkitModal,
} from '../MsaexpToolkitModal';
import {
  formatPosteriorQuantile,
  posteriorQuantileDecimals,
} from '../UpstreamSedWorkbenchModal';

function mockResponse(over: Partial<MsaexpToolkitResponse> = {}): MsaexpToolkitResponse {
  return {
    preset_id: 'glass_z7_oiii',
    grating: 'prism_clear',
    grating_label: 'PRISM/CLEAR',
    engine_used: 'rust-msaexp-native',
    z_spec: 7.201,
    z_err: 0.012,
    z_true_input: 7.2,
    chi2_min: 372.0,
    reduced_chi2: 1.01,
    dof: 368,
    n_lines_detected: 4,
    wave_min_um: 0.6,
    wave_max_um: 5.3,
    median_lsf_r: 112,
    balmer: { available: false, ha_hb_ratio: null, ebv_mag: null, av_mag: null, note: 'Out of band' },
    spectrum: [
      {
        wave_um: 1.0,
        flux_ujy: 0.45,
        err_ujy: 0.025,
        model_ujy: 0.46,
        continuum_ujy: 0.44,
        lsf_r: 36.0,
        lsf_fwhm_um: 0.027778,
      },
    ],
    pz_curve: [{ z: 7.2, chi2: 372.0, pdf: 1.0 }],
    lines: [],
    trace_2d: {
      n_spatial: 15,
      n_wave: 1,
      spatial_arcsec: [],
      wave_um: [1.0],
      image_snr: [],
      extraction_profile: [],
    },
    run_msaexp_py: 'import msaexp.spectrum',
    bibtex: '@software{Brammer2022msaexp}',
    ...over,
  };
}

describe('Dual-Engine msaexp JWST NIRSpec MSA Toolkit', () => {
  it('opens as an accessible dialog with two selectable tabs, no dot separators, no native titles and the shipped theme rules', async () => {
    await assertModalShell({ name: 'MsaexpToolkitModal', create: () => new MsaexpToolkitModal(), tabs: 2, panels: 2, themeRules: true, canvases: true, liveRegion: true });
  });

  it('asks the status endpoint on open, posts the run, and aborts the in-flight run on close', async () => {
    await assertRequestLifecycle({
      name: 'MsaexpToolkitModal',
      create: () => new MsaexpToolkitModal(),
      statusPath: '/api/toolkits/msaexp/status',
      runPath: '/api/toolkits/msaexp/run',
      runSelector: '[data-action="run"]',
    });
  });

  it('registers msaexp in toolkitRegistry, deepLinks, LabsHub catalog, and CommandPalette/main wiring', () => {
    assert.equal(normalizeToolkitId('msaexp'), 'msaexp');
    assert.equal(normalizeToolkitId('msaexp-toolkit'), 'msaexp');
    assert.equal(normalizeToolkitId('nirspec-msa'), 'msaexp');

    const spec = getToolkitById('msaexp');
    assert.ok(spec, 'Expected msaexp in toolkitRegistry');
    assert.equal(spec.canonicalDeckFilename, 'run_msaexp.py');
    assert.equal(spec.supportsPopout, true);

    const preview = generateCanonicalDeckPreview(spec, { objectName: 'JADES-GS-z14', redshift: 14.32 });
    assert.ok(preview.includes('fig, sp, data = msaexp.spectrum.fit_redshift('));
    assert.ok(preview.includes('data["z"]'));
    assert.ok(!preview.includes('zgrid'), 'msaexp 0.9 fit_redshift does not return (spec, zgrid, chi2)');

    const parsed = parseDeepLinkParams('?lab=msaexp');
    assert.equal(parsed.lab, 'msaexp');

    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'msaexp');
    assert.ok(entry, 'Expected msaexp entry in LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenMsaexpToolkit');

    // Source-level on purpose (main.ts wiring only): main.ts boots the whole app and cannot be imported; real behaviour covered by the Playwright smoke job.
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    assert.match(mainSrc, /MsaexpToolkitModal/);
    assert.match(mainSrc, /onOpenMsaexpToolkit:/);
  });

  it('provides a bespoke Glossy Prismatic-Glass SVG icon with unique hstk-msaexp-* defs IDs', () => {
    assert.equal(hasToolkitGlassIcon('msaexp'), true);
    assert.equal(resolveToolkitGlassIconId('msaexp-toolkit'), 'msaexp');
    const svg = getToolkitGlassIcon('msaexp', 32);
    assert.ok(svg.includes('<svg'));
    assert.ok(svg.includes('width="32"'));
    assert.ok(svg.includes('hstk-msaexp-'));
    assert.ok(svg.includes('aria-hidden="true"'));
  });

  it('provides 5 physical JWST NIRSpec MSA presets and valid CSV serialization', () => {
    assert.equal(MSAEXP_PRESETS.length, 5);
    const req = defaultMsaexpRequest();
    assert.equal(req.grating, 'prism_clear');
    assert.ok(req.z_max > req.z_min);

    const mockResp = mockResponse();
    const csv = serializeMsaexpCsv(mockResp);
    assert.ok(csv.startsWith('wave_um,flux_ujy,err_ujy,model_ujy,continuum_ujy,lsf_r,lsf_fwhm_um'));
    assert.ok(csv.includes('1.000000,0.450000'));
  });

  it('never reports a converged redshift for no-detection, single-line or ambiguous fits', () => {
    const ok = msaexpStatusMessage(mockResponse({ z_quality: 'ok' }));
    assert.equal(ok, 'PRISM/CLEAR: z = 7.2010 ± 0.0120');
    assert.ok(!/converged/i.test(ok));

    const none = msaexpStatusMessage(mockResponse({ z_quality: 'no_detection', n_lines_detected: 0 }));
    assert.match(none, /No emission line detected/);
    assert.ok(!none.includes('7.2010'), 'no-detection must not print a redshift');

    assert.match(msaexpStatusMessage(mockResponse({ z_quality: 'single_line' })), /depends on the line identification/);
    const amb = msaexpStatusMessage(mockResponse({ z_quality: 'ambiguous', z_alt: 3.1, dchi2_alt: 2.5 }));
    assert.match(amb, /^Ambiguous/);
    assert.match(amb, /z = 3\.1000 at Δχ² = 2\.5/);

    const warned = msaexpStatusMessage(mockResponse({ z_quality: 'ok', warnings: ['Dropped 3 of 500 pixels outside [0.55, 5.50] um.'] }));
    assert.ok(warned.endsWith('Dropped 3 of 500 pixels outside [0.55, 5.50] um.'));
  });

  it('shows the propagated E(B-V) uncertainty', () => {
    const base = { available: true, ha_hb_ratio: 4.0, ebv_mag: 0.35, av_mag: 1.085, note: '' };
    assert.equal(msaexpEbvText({ ...base, ebv_err_mag: 0.23 }), '0.35 ± 0.23 mag');
    assert.equal(msaexpEbvText(base), '0.350 mag');
    assert.equal(msaexpEbvText({ ...base, available: false }), 'N/A');
  });

  it('detects FITS/CSV uploads and encodes bytes to base64 cleanly', () => {
    assert.equal(isFitsUploadFile('rubies_spec.fits'), true);
    assert.equal(isFitsUploadFile('dja_prism.fits.gz'), true);
    assert.equal(isFitsUploadFile('spectrum.csv'), false);
    assert.equal(isFitsUploadFile('unknown.dat', new Uint8Array([0x1f, 0x8b, 0x08])), true);
    const sample = new Uint8Array([72, 97, 108, 111]);
    assert.equal(encodeMsaexpBytesToBase64(sample), 'SGFsbw==');
  });

  it('formats tight msaexp z posterior quantiles without rounding ~5e-5 errors to 0.000', () => {
    const q = {
      name: 'z',
      label: 'Redshift',
      unit: '',
      p16: 2.54995,
      p50: 2.55,
      p84: 2.55005,
      best_fit: 2.55001,
      prior_min: 1.5,
      prior_max: 3.5,
    };
    assert.ok(posteriorQuantileDecimals(q) >= 5);
    const fmt = formatPosteriorQuantile(q);
    assert.notEqual(fmt.errUp, '0.000');
    assert.notEqual(fmt.errLo, '0.000');
    assert.equal(fmt.errUp, '0.000050');
    assert.equal(fmt.errLo, '0.000050');
  });
});
