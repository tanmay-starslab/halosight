import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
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
  serializeMsaexpCsv,
  type MsaexpToolkitResponse,
} from '../MsaexpToolkitModal';

describe('Dual-Engine msaexp JWST NIRSpec MSA Toolkit', () => {
  it('registers msaexp in toolkitRegistry, deepLinks, LabsHub catalog, and CommandPalette/main wiring', () => {
    assert.equal(normalizeToolkitId('msaexp'), 'msaexp');
    assert.equal(normalizeToolkitId('msaexp-toolkit'), 'msaexp');
    assert.equal(normalizeToolkitId('nirspec-msa'), 'msaexp');

    const spec = getToolkitById('msaexp');
    assert.ok(spec, 'Expected msaexp in toolkitRegistry');
    assert.equal(spec.canonicalDeckFilename, 'run_msaexp.py');
    assert.equal(spec.supportsPopout, true);

    const preview = generateCanonicalDeckPreview(spec, { objectName: 'JADES-GS-z14', redshift: 14.32 });
    assert.ok(preview.includes('msaexp.spectrum.fit_redshift'));

    const parsed = parseDeepLinkParams('?lab=msaexp');
    assert.equal(parsed.lab, 'msaexp');

    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'msaexp');
    assert.ok(entry, 'Expected msaexp entry in LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenMsaexpToolkit');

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

    const mockResp: MsaexpToolkitResponse = {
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
    };
    const csv = serializeMsaexpCsv(mockResp);
    assert.ok(csv.startsWith('wave_um,flux_ujy,err_ujy,model_ujy,continuum_ujy,lsf_r,lsf_fwhm_um'));
    assert.ok(csv.includes('1.000000,0.450000'));
  });
});
