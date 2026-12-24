import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG, filterLabsHubEntries } from '../LabsHubModal';
import {
  EazySextractorToolkitModal,
  buildPzCiSegment,
  parseFiniteInput,
  parseUploadedPhotometryBands,
  sortBandFitsByWavelength,
} from '../EazySextractorToolkitModal';
import { getToolkitById, generateCanonicalDeckPreview } from '../../lib/toolkitRegistry';
import { withDom } from '../../test/domHarness';
import { uploadToBar } from '../../test/realToolsModal';

const modalSource = readFileSync(
  resolve(process.cwd(), 'src/components/EazySextractorToolkitModal.ts'),
  'utf8',
);
const mainSource = readFileSync(
  resolve(process.cwd(), 'src/main.ts'),
  'utf8',
);

describe('EazySextractorToolkitModal', () => {
  it('is registered in LABS_HUB_CATALOG and discoverable by keywords', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'eazy-sextractor');
    assert.ok(entry, 'Expected eazy-sextractor entry in LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenEazySextractor');
    assert.equal(entry.category, 'galaxy-ism');

    for (const q of ['eazy', 'sextractor', 'kron', 'photo-z']) {
      const hits = filterLabsHubEntries(LABS_HUB_CATALOG, 'all', q);
      assert.ok(
        hits.some((h) => h.id === 'eazy-sextractor'),
        `Expected LabsHub search "${q}" to match eazy-sextractor`,
      );
    }
  });

  it('enforces WCAG 2.2 AA dialog, tablist, keyboard Escape, and zero dot separators', () => {
    assert.match(modalSource, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(modalSource, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(modalSource, /role="tablist"/);
    assert.match(modalSource, /role="tab"/);
    assert.match(modalSource, /aria-selected="/);
    assert.match(modalSource, /e\.key === 'Escape'/);
    assert.match(modalSource, /window\.removeEventListener\('keydown',\s*this\.onKeyDown\)/);

    assert.equal(
      modalSource.includes('\u00b7') || modalSource.includes('\u2022'),
      false,
      'Modal source must not contain middle dots or bullet separators',
    );
    assert.equal(
      /fillText\([^)]*\$[^)]*\$/.test(modalSource),
      false,
      'Canvas fillText() must not contain raw LaTeX $...$ strings',
    );
  });

  it('wires the backend API, Dual-Engine status, and all four canonical exporters', () => {
    assert.match(modalSource, /\/api\/toolkits\/eazy-sextractor\/run/);
    assert.match(modalSource, /Dual-Engine status/);
    assert.match(modalSource, /class="ezs-kpi-grid" aria-label="Dual-Engine status"/);
    assert.equal(modalSource.includes('class="ezs-kpis"'), false);
    assert.match(modalSource, /zphot\.param/);
    assert.match(modalSource, /default\.sex/);
    assert.match(modalSource, /run_sep\.py/);
    assert.match(modalSource, /BibTeX/);
  });

  it('guards async runs with AbortController + monotonic runGen and aborts on close/destroy', () => {
    assert.match(modalSource, /new AbortController\(\)/);
    assert.match(modalSource, /signal:\s*controller\.signal/);
    assert.match(modalSource, /const gen = \+\+this\.runGen;/);
    assert.match(modalSource, /close\([^)]*\):\s*void\s*\{\s*this\.abortPendingRun\(\);/);
    assert.match(modalSource, /destroy\(\):\s*void\s*\{\s*this\.abortPendingRun\(\);/);
  });

  it('preserves valid zero numeric inputs (sys_err = 0, deblendMincont = 0) instead of overwriting with defaults', () => {
    assert.equal(parseFiniteInput('0', 0.03), 0);
    assert.equal(parseFiniteInput('0.0', 0.03), 0);
    assert.equal(parseFiniteInput('0', 0.005), 0);
    assert.equal(parseFiniteInput('0.05', 0.03), 0.05);
    assert.equal(parseFiniteInput('', 0.03), 0.03);
    assert.equal(parseFiniteInput('   ', 0.03), 0.03);
    assert.equal(parseFiniteInput('NaN', 0.03), 0.03);
    assert.equal(parseFiniteInput('Infinity', 0.03), 0.03);
  });

  it('registers eazy-sextractor for #600 pop-out parity and openLabByDeepLinkId', () => {
    const spec = getToolkitById('eazy-sextractor');
    assert.ok(spec, 'Expected eazy-sextractor in toolkitRegistry');
    assert.equal(spec.supportsPopout, true);
    assert.equal(spec.deepLinkLabId, 'eazy-sextractor');
    assert.equal(getToolkitById('eazy')?.id, 'eazy-sextractor');
    assert.equal(getToolkitById('sextractor')?.id, 'eazy-sextractor');

    const deck = generateCanonicalDeckPreview(spec, { objectName: 'JADES-GS-z8', redshift: 8.5 });
    assert.ok(deck.includes('zphot.param'));
    assert.ok(deck.includes('JADES-GS-z8'));
    assert.match(mainSource, /case 'eazy-sextractor':[\s\S]*?openEazySextractor\(\);/);
  });

  it('interpolates narrow 68% CI segments strictly between grid points and sorts SED bands by wavelength', () => {
    const pts = [
      { z: 1.0, chi2: 10, p_z: 0.2, cdf: 0.1 },
      { z: 2.0, chi2: 1, p_z: 1.0, cdf: 0.5 },
      { z: 3.0, chi2: 10, p_z: 0.2, cdf: 0.9 },
    ];
    // CI [1.25, 1.75] contains zero grid points; interpolated segment must still have 2 endpoints.
    const narrow = buildPzCiSegment(pts, 1.25, 1.75);
    assert.equal(narrow.length, 2);
    assert.equal(narrow[0].z, 1.25);
    assert.ok(Math.abs(narrow[0].p_z - 0.4) < 1e-9);
    assert.equal(narrow[1].z, 1.75);
    assert.ok(Math.abs(narrow[1].p_z - 0.8) < 1e-9);

    const unsorted = [
      { band: 'F444W', lambda_um: 4.42 },
      { band: 'F090W', lambda_um: 0.90 },
      { band: 'F200W', lambda_um: 1.99 },
    ];
    const sorted = sortBandFitsByWavelength(unsorted);
    assert.deepEqual(
      sorted.map((b) => b.band),
      ['F090W', 'F200W', 'F444W'],
    );
    // Original array must not be mutated
    assert.equal(unsorted[0].band, 'F444W');

    const parsed = parseUploadedPhotometryBands({
      filename: 'phot.csv',
      format: 'csv',
      byte_size: 80,
      columns: ['band', 'lambda_um', 'flux_ujy', 'flux_err_ujy'],
      row_count: 2,
      preview_rows: [],
      warnings: [],
      contentBase64: btoa('band,lambda_um,flux_ujy,flux_err_ujy\nF090W,0.902,0.5,0.05\nF200W,1.989,2.4,0.12\n'),
    });
    assert.equal(parsed.length, 2);
    assert.equal(parsed[1].band, 'F200W');
    assert.equal(parsed[1].flux_ujy, 2.4);
  });

  it('mounts in happy-dom: syncs roving tabindex, keyboard row selection, preset edits, hover reset, and real-tools upstream/clear flow', async () => {
    await withDom(async ({ document }) => {
      const runPayloads: Array<Record<string, unknown>> = [];
      const makeRustResp = () => ({
        engine: {
          requested_mode: 'native_rust',
          active_engine: 'native_rust',
          fallback_reason: null,
          probe: {
            native_rust_ready: true,
            eazy_cli: { name: 'EAZY CLI', available: false, binary_or_module: 'eazy', version_hint: null },
            eazy_py: { name: 'eazy-py', available: false, binary_or_module: 'python3 -m eazy', version_hint: null },
            sextractor_cli: { name: 'SExtractor', available: false, binary_or_module: 'sex', version_hint: null },
            sep_python: { name: 'SEP (Python)', available: true, binary_or_module: 'python3 -m sep', version_hint: '1.4.1' },
          },
        },
        eazy: {
          preset: 'jwst_highz_dropout',
          z_true_ref: 8.5,
          z_peak: 8.48,
          z_med: 8.50,
          z_16: 8.41,
          z_84: 8.59,
          odds: 0.96,
          chi2_min: 1.2,
          chi2_red: 0.3,
          pz_integral: 1.0,
          pz_curve: [
            { z: 8.0, chi2: 12, p_z: 0.05, cdf: 0.05 },
            { z: 8.5, chi2: 1.2, p_z: 0.9, cdf: 0.5 },
            { z: 9.0, chi2: 12, p_z: 0.05, cdf: 0.95 },
          ],
          band_fits: [
            { band: 'F200W', lambda_um: 1.989, flux_obs_ujy: 2.0, flux_err_ujy: 0.1, flux_model_ujy: 2.0, residual_sigma: 0 },
            { band: 'F090W', lambda_um: 0.902, flux_obs_ujy: 0.02, flux_err_ujy: 0.05, flux_model_ujy: 0.01, residual_sigma: 0.2 },
          ],
          template_weights: [],
        },
        sextractor: {
          width: 32,
          height: 32,
          global_back: 100.0,
          global_rms: 1.2,
          mesh_nx: 2,
          mesh_ny: 2,
          mesh_back: [],
          mesh_rms: [],
          image: new Array(32 * 32).fill(100),
          background_2d: new Array(32 * 32).fill(100),
          sub_image: new Array(32 * 32).fill(0),
          segmap: new Array(32 * 32).fill(0),
          sources: [
            {
              id: 1,
              x: 16,
              y: 16,
              a_px: 2.5,
              b_px: 2.0,
              theta_deg: 15,
              ellipticity: 0.2,
              kron_radius: 2.4,
              kron_a_px: 6.0,
              kron_b_px: 4.8,
              flux_auto: 350.0,
              fluxerr_auto: 10.0,
              mag_auto: 21.7,
              half_light_radius_px: 2.6,
              iso_area_px: 18,
              peak_flux: 42.0,
              peak_snr: 35.0,
              deblended: false,
              flags: 0,
            },
          ],
          n_detected: 1,
          n_deblended: 0,
        },
        exports: {
          zphot_param: 'FILTERS_RES FILTER.RES.latest',
          default_sex: 'DETECT_THRESH 2.5',
          run_sep_py: 'def run_extraction(fits_path: str = "science.fits"):\n    pass\n',
          bibtex: '@ARTICLE{Brammer2008}',
        },
      });

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({
              uv_available: true,
              groups: [{ id: 'sed', state: 'ready', packages: ['eazy', 'sep'] }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/eazy-sextractor/run')) {
          if (init?.body) {
            runPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          }
          return new Response(JSON.stringify(makeRustResp()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/mcmc-sim/inspect-upload')) {
          return new Response(JSON.stringify({ filename: 'data.csv', format: 'csv', warnings: [] }), { status: 200 });
        }
        if (url.includes('/api/mcmc-sim/upstream-run')) {
          return new Response(
            JSON.stringify({
              engine_mode: 'upstream',
              upstream_available: true,
              env_group: 'sed',
              packages: [
                { name: 'eazy', installed: true, version: '0.8.7' },
                { name: 'sep', installed: true, version: '1.4.1' },
              ],
              warnings: [],
              result: {
                mode: 'sep_extract',
                filename: 'jades_cutout.fits',
                width: 16,
                height: 16,
                back_size: 8,
                global_back: 12.5,
                global_rms: 0.8,
                n_sources: 2,
                n_deblended: 1,
                preview_width: 16,
                preview_height: 16,
                preview_sub_image: new Array(16 * 16).fill(1.0),
                sources: [
                  {
                    id: 1,
                    x: 8.2,
                    y: 7.4,
                    a_px: 2.1,
                    b_px: 1.7,
                    theta_deg: 20,
                    ellipticity: 0.19,
                    kron_radius: 2.5,
                    kron_a_px: 5.25,
                    kron_b_px: 4.25,
                    flux_auto: 987.6,
                    fluxerr_auto: 14.2,
                    mag_auto: 20.6,
                    half_light_radius_px: 2.3,
                    peak: 95.0,
                    peak_snr: 118.7,
                    deblended: false,
                    flags: 0,
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;

      try {
        const modal = new EazySextractorToolkitModal();
        document.body.appendChild(modal.el);
        modal.open('eazy');
        await new Promise((r) => setTimeout(r, 30));

        // 1. Tabpanel ARIA and roving tabindex across click switches
        const tabpanel = modal.el.querySelector('#ezs-tabpanel');
        assert.equal(tabpanel?.getAttribute('role'), 'tabpanel');
        assert.equal(tabpanel?.getAttribute('aria-labelledby'), 'ezs-tab-eazy');
        const eazyTab = modal.el.querySelector<HTMLButtonElement>('#ezs-tab-eazy')!;
        const sepTab = modal.el.querySelector<HTMLButtonElement>('#ezs-tab-sextractor')!;
        assert.equal(eazyTab.getAttribute('tabindex'), '0');
        assert.equal(sepTab.getAttribute('tabindex'), '-1');

        sepTab.click();
        assert.equal(sepTab.getAttribute('aria-selected'), 'true');
        assert.equal(sepTab.getAttribute('tabindex'), '0');
        assert.equal(eazyTab.getAttribute('tabindex'), '-1');
        assert.equal(tabpanel?.getAttribute('aria-labelledby'), 'ezs-tab-sextractor');

        // 2. Keyboard activation of SExtractor source table row
        const row = modal.el.querySelector<HTMLTableRowElement>('tbody tr[data-src-id="1"]')!;
        assert.equal(row.getAttribute('tabindex'), '0');
        assert.equal(row.getAttribute('aria-selected'), 'false');
        row.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const selectedRow = modal.el.querySelector<HTMLTableRowElement>('tbody tr[data-src-id="1"]')!;
        assert.equal(selectedRow.getAttribute('aria-selected'), 'true');
        assert.ok(selectedRow.classList.contains('selected'));

        // 3. Preset change preserves unsubmitted EAZY input edits and clamps values
        eazyTab.click();
        const zMaxInput = modal.el.querySelector<HTMLInputElement>('#ezs-zmax')!;
        const sysErrInput = modal.el.querySelector<HTMLInputElement>('#ezs-syserr')!;
        const priorInput = modal.el.querySelector<HTMLInputElement>('#ezs-prior')!;
        const presetSelect = modal.el.querySelector<HTMLSelectElement>('#ezs-preset')!;
        zMaxInput.value = '9.5';
        sysErrInput.value = '0.07';
        priorInput.checked = true;
        presetSelect.value = 'cosmos_lbg_z3';
        presetSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 30));
        const lastEazy = (runPayloads[runPayloads.length - 1]?.eazy ?? {}) as Record<string, unknown>;
        assert.equal(lastEazy.preset, 'cosmos_lbg_z3');
        assert.equal(lastEazy.z_max, 9.5);
        assert.equal(lastEazy.sys_err, 0.07);
        assert.equal(lastEazy.apply_prior, true);

        // 4. pzCanvas mouseleave resets #ezs-pz-hover text
        const pzCanvas = modal.el.querySelector<HTMLCanvasElement>('#ezs-pz-canvas')!;
        const hoverEl = modal.el.querySelector<HTMLElement>('#ezs-pz-hover')!;
        hoverEl.textContent = 'z = 8.50 | p(z) = 0.900 | CDF = 0.50';
        pzCanvas.dispatchEvent(new window.MouseEvent('mouseleave'));
        assert.equal(hoverEl.textContent, 'Hover curve to inspect');

        // 5. Run Upstream updates modal catalog, KPIs, and header engine badge; Clear File resets badge
        const runUpstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-rt-run-upstream]')!;
        await uploadToBar(modal.el);
        runUpstreamBtn.click();
        await new Promise((r) => setTimeout(r, 40));
        const badge = modal.el.querySelector<HTMLElement>('[data-ezs-engine-badge]')!;
        assert.ok(
          badge.textContent?.includes('Upstream'),
          `Expected header badge to show Upstream, got: ${badge.textContent}`,
        );
        assert.ok(
          modal.el.textContent?.includes('987.6'),
          'Expected upstream SEP flux_auto (987.6) to render in modal source catalog',
        );

        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-rt-clear]')!;
        clearBtn.hidden = false;
        clearBtn.click();
        await new Promise((r) => setTimeout(r, 40));
        assert.ok(
          !badge.textContent?.startsWith('Upstream'),
          `Expected header badge to leave Upstream after Clear File, got: ${badge.textContent}`,
        );

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
