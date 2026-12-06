import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GALFIT_PRESETS,
  GalfitToolkitModal,
  decodeUploaded2dImage,
  stretchValue,
  type GalfitToolkitResponse,
} from '../GalfitToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById } from '../../lib/toolkitRegistry';
import { encodeBytesToBase64, type UploadedDatasetInspection } from '../../lib/mcmcSimRealTools';
import { withDom } from '../../test/domHarness';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GALFIT / statmorph 2D Morphology Studio UI', () => {
  it('defines unique built-in morphology benchmark presets', () => {
    assert.ok(GALFIT_PRESETS.length >= 5);
    const ids = new Set(GALFIT_PRESETS.map((p) => p.id));
    assert.equal(ids.size, GALFIT_PRESETS.length);
    assert.ok(ids.has('exp_disk_n1'));
    assert.ok(ids.has('devaucouleurs_n4'));
    assert.ok(ids.has('bulge_disk_spiral'));
    assert.ok(ids.has('merger_asymmetric'));
  });

  it('stretchValue is monotonic, bounded in [0, 1], and NaN/Inf-safe across modes', () => {
    const modes: Array<'asinh' | 'log' | 'linear'> = ['asinh', 'log', 'linear'];
    for (const mode of modes) {
      assert.equal(stretchValue(0, 0, 100, mode), 0);
      assert.ok(Math.abs(stretchValue(100, 0, 100, mode) - 1) < 1e-12);
      assert.equal(stretchValue(-50, 0, 100, mode), 0);
      assert.ok(Math.abs(stretchValue(500, 0, 100, mode) - 1) < 1e-12);
      assert.equal(stretchValue(Number.NaN, 0, 100, mode), 0);
      assert.equal(stretchValue(Number.POSITIVE_INFINITY, 0, 100, mode), 0);

      let prev = -1;
      for (let v = 0; v <= 100; v += 10) {
        const s = stretchValue(v, 0, 100, mode);
        assert.ok(s >= prev && s >= 0 && s <= 1, `${mode} stretch not monotonic at ${v}`);
        prev = s;
      }
    }
  });

  it('registers in LabsHubModal, toolkitRegistry, and main.ts without clashing ?toolkit= routing', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'galfit-toolkit');
    assert.ok(entry, 'galfit-toolkit missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenGalfitToolkit');

    const toolkitSpec = getToolkitById('galfit');
    assert.ok(toolkitSpec, 'galfit missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'galfit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'galfitToolkit'/);
    assert.match(mainSrc, /case 'galfit':/);
    assert.match(mainSrc, /activateToolkitPopout\(/);
    assert.ok(
      !mainSrc.includes("dlToolkit === 'galfit'"),
      'main.ts must not duplicate ?toolkit=galfit routing on top of activateToolkitPopout',
    );
    assert.match(mainSrc, /onOpenGalfitToolkit:/);
  });

  it('enforces WCAG 2.2 AA semantics, AbortController request cancellation, Dual-Engine endpoints, and zero dot separators', () => {
    const modalSrc = src('components/GalfitToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Middle dot U+00B7 forbidden in UI');
    assert.ok(!modalSrc.includes('\u2022'), 'Bullet U+2022 forbidden in UI');
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected="/);
    assert.match(modalSrc, /aria-modal', 'true'/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /fitRequestGen/);
    assert.match(modalSrc, /\/api\/toolkits\/galfit\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/galfit\/status/);
    assert.match(modalSrc, /syncRovingTablistState/);
    assert.match(modalSrc, /role="tabpanel"/);
    assert.match(modalSrc, /aria-controls="gf-export-tabpanel"/);
  });

  it('decodes uploaded 2D FITS and 2D CSV grid cutouts via decodeUploaded2dImage', () => {
    // 1. Minimal 4x4 BITPIX=8 FITS cutout
    const padCard = (s: string) => s.padEnd(80, ' ');
    const hdr =
      padCard('SIMPLE  =                    T / standard FITS') +
      padCard('BITPIX  =                    8 / unsigned byte') +
      padCard('NAXIS   =                    2 / 2D') +
      padCard('NAXIS1  =                    4 / width') +
      padCard('NAXIS2  =                    4 / height') +
      padCard('END');
    const fitsBytes = new Uint8Array(5760);
    fitsBytes.fill(32, 0, 2880);
    for (let i = 0; i < hdr.length; i++) fitsBytes[i] = hdr.charCodeAt(i);
    for (let i = 0; i < 16; i++) fitsBytes[2880 + i] = i + 1;
    const fitsUpload: UploadedDatasetInspection = {
      filename: 'ngc_test.fits',
      format: 'fits',
      byte_size: fitsBytes.length,
      columns: [],
      row_count: 0,
      shape: [4, 4],
      preview_rows: [],
      warnings: [],
      contentBase64: encodeBytesToBase64(fitsBytes),
    };
    const decodedFits = decodeUploaded2dImage(fitsUpload);
    assert.ok(decodedFits);
    assert.equal(decodedFits.width, 4);
    assert.equal(decodedFits.height, 4);
    assert.equal(decodedFits.image.length, 16);
    assert.equal(decodedFits.image[0], 1);
    assert.equal(decodedFits.image[15], 16);

    // 2. 4x4 CSV numeric grid
    const csvText = '1,2,3,4\n5,6,7,8\n9,10,11,12\n13,14,15,16\n';
    const csvUpload: UploadedDatasetInspection = {
      filename: 'grid.csv',
      format: 'csv',
      byte_size: csvText.length,
      columns: [],
      row_count: 4,
      preview_rows: [],
      warnings: [],
      contentBase64: encodeBytesToBase64(new TextEncoder().encode(csvText)),
    };
    const decodedCsv = decodeUploaded2dImage(csvUpload);
    assert.ok(decodedCsv);
    assert.equal(decodedCsv.width, 4);
    assert.equal(decodedCsv.height, 4);
    assert.equal(decodedCsv.image[0], 1);
    assert.equal(decodedCsv.image[15], 16);
  });

  it('mounts in happy-dom, renders exp_disk metrics, wires upstream statmorph + upload callbacks, reverts engine pill, and syncs roving tabindex', async () => {
    await withDom(async ({ document }) => {
      const runPayloads: Array<Record<string, unknown>> = [];
      const mockFitResponse: GalfitToolkitResponse = {
        preset_id: 'exp_disk_n1',
        object_name: 'UGC_TEST',
        plate_scale_arcsec: 0.03,
        mag_zeropoint: 25.0,
        psf_fwhm_px: 2.2,
        width: 4,
        height: 4,
        data_image: new Array(16).fill(10),
        model_image: new Array(16).fill(10),
        residual_image: new Array(16).fill(0),
        fitted_model: {
          sersic: { x0: 2, y0: 2, m_tot: 15.2, r_e: 4.5, n: 1.05, q: 0.72, pa_deg: 25.0 },
          exp_disk: { x0: 2, y0: 2, m_tot: 15.8, r_s: 8.4, q: 0.58, pa_deg: -15.0 },
          sky_level: 1.0,
          mag_zeropoint: 25.0,
          psf_fwhm_px: 2.2,
        },
        uncertainties: {
          x0: 0.05,
          y0: 0.05,
          m_tot: 0.02,
          r_e: 0.1,
          n: 0.04,
          q: 0.02,
          pa_deg: 1.2,
          sky_level: 0.05,
        },
        fit_stats: {
          converged: true,
          iterations: 12,
          chi2: 14.0,
          dof: 10,
          reduced_chi2: 1.4,
          rms_residual: 0.1,
          peak_residual_frac: 0.01,
          bulge_to_total: 0.42,
        },
        statmorph: {
          centroid_x: 2,
          centroid_y: 2,
          r_petrosian_px: 10.5,
          r_half_px: 4.8,
          r20_px: 2.0,
          r80_px: 7.5,
          concentration_c: 2.87,
          asymmetry_a: 0.03,
          smoothness_s: 0.02,
          gini: 0.48,
          m20: -1.8,
          s_g_m20: -0.102,
          is_merger: false,
          morph_class: 'Late-Type (Disk / Spiral)',
          ellipticity_mom: 0.25,
          pa_mom_deg: 24.0,
        },
        radial_profile: [
          { r_px: 1.0, data_flux: 20, model_flux: 19.8, residual_flux: 0.2 },
          { r_px: 2.0, data_flux: 12, model_flux: 11.9, residual_flux: 0.1 },
        ],
        galfit_feedme: '0) sersic\n',
        run_statmorph_py: "hdul = fits.open('exp_disk_n1_cutout.fits')\n",
        bibtex: '@article{Peng2010}',
      };

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/galfit/run')) {
          if (init?.body) runPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return new Response(JSON.stringify(mockFitResponse), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/toolkits/galfit/status')) {
          return new Response(
            JSON.stringify({
              engine_mode: 'native_rust',
              native_engine: 'HaloSight Rust',
              galfit_available: false,
              galfit_path: null,
              statmorph_available: false,
              python_path: null,
              install_hint: 'pip install statmorph',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/envs')) {
          return new Response(JSON.stringify({ uv_available: true, groups: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/mcmc-sim/upstream-run')) {
          return new Response(
            JSON.stringify({
              engine_mode: 'upstream',
              upstream_available: true,
              env_group: 'sed',
              packages: [{ name: 'statmorph', installed: true, version: '0.6.0' }],
              warnings: [],
              result: {
                filename: 'preset:exp_disk_n1',
                source: 'preset',
                preset: 'exp_disk_n1',
                shape: [64, 64],
                gini: 0.61,
                m20: -2.25,
                concentration: 3.92,
                asymmetry: 0.015,
                smoothness: 0.011,
                s_g_m20: -0.035,
                is_merger: false,
                morph_class: 'Early-Type (E/S0)',
                sersic_n: 3.85,
                sersic_rhalf: 6.1,
                rpetro_circ: 14.2,
                flag: 0,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;

      try {
        const modal = new GalfitToolkitModal();
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 25));

        // 1. Fitted exp_disk parameters are rendered in metrics grid
        const metricsHtml = modal.el.querySelector('[data-gf-metrics]')?.innerHTML ?? '';
        assert.ok(metricsHtml.includes('Disk R<sub>s</sub> (px)'), 'missing Disk R_s metric');
        assert.ok(metricsHtml.includes('8.40'), 'missing Disk R_s value');
        assert.ok(metricsHtml.includes('Disk m<sub>tot</sub> (AB)'), 'missing Disk m_tot metric');
        assert.ok(metricsHtml.includes('Disk q'), 'missing Disk q metric');
        assert.ok(metricsHtml.includes('Disk PA'), 'missing Disk PA metric');

        // 2. Running upstream statmorph updates header pill, metrics, morph_class, and CSV export
        const runUpstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-rt-run-upstream]');
        assert.ok(runUpstreamBtn, 'Run Upstream button missing');
        runUpstreamBtn.click();
        await new Promise((r) => setTimeout(r, 25));

        const enginePill = modal.el.querySelector<HTMLElement>('[data-gf-engine]');
        assert.ok(
          enginePill?.textContent?.includes('Upstream'),
          `Expected Upstream pill, got ${enginePill?.textContent}`,
        );
        assert.equal(
          modal.el.querySelector('[data-gf-morph-class]')?.textContent,
          'Early-Type (E/S0)',
        );
        const updatedMetrics = modal.el.querySelector('[data-gf-metrics]')?.textContent ?? '';
        assert.ok(updatedMetrics.includes('0.610'), 'Upstream Gini 0.610 not reflected in metrics');
        assert.ok(updatedMetrics.includes('3.92'), 'Upstream Concentration 3.92 not reflected');

        // 3. Clearing upload reverts [data-gf-engine] from Upstream back to Analytical Preview
        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-rt-clear]');
        assert.ok(clearBtn, 'Clear File button missing');
        clearBtn.click();
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(
          enginePill?.textContent?.includes('Analytical Preview'),
          `Expected Analytical Preview pill after Clear File, got ${enginePill?.textContent}`,
        );

        // 4. WCAG 2.2 AA tablist attributes & roving tabindex sync across ArrowRight and click
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-gf-tab]'));
        const panel = modal.el.querySelector<HTMLElement>('[data-gf-code]');
        assert.equal(tabs.length, 3);
        assert.equal(panel?.getAttribute('role'), 'tabpanel');
        assert.equal(panel?.getAttribute('aria-labelledby'), 'gf-tab-feedme');
        assert.equal(tabs[0].getAttribute('aria-controls'), 'gf-export-tabpanel');
        assert.equal(tabs[0].tabIndex, 0);
        assert.equal(tabs[1].tabIndex, -1);

        // Keyboard ArrowRight moves roving tabindex to tab 1
        tabs[0].focus();
        tabs[0].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        );
        assert.equal(tabs[1].tabIndex, 0);
        assert.equal(tabs[0].tabIndex, -1);

        // Mouse click on tab 2 (BibTeX) must sync roving tabindex to tab 2 and update aria-labelledby
        tabs[2].click();
        assert.equal(tabs[2].tabIndex, 0);
        assert.equal(tabs[1].tabIndex, -1);
        assert.equal(tabs[0].tabIndex, -1);
        assert.equal(tabs[2].getAttribute('aria-selected'), 'true');
        assert.equal(panel?.getAttribute('aria-labelledby'), 'gf-tab-bibtex');

        // Verify at least one fit payload was sent
        assert.ok(runPayloads.length >= 1);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
