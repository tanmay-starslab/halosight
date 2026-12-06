import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PYIGM_PRESET_IDS,
  PyigmToolkitModal,
  buildPyigmCsv,
  computePyigmLogYBounds,
  defaultPyigmRequest,
  fmtPyigmFinite,
  type PyigmToolkitResult,
} from '../PyigmToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../../icons/toolkitGlassIcons';
import { generateCanonicalDeckPreview, getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PyigmToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 IGM/CGM presets and a valid default request', () => {
    assert.deepEqual(PYIGM_PRESET_IDS, [
      'cos_halos_z02',
      'kbss_z24',
      'inoue14_igm_z3',
      'worseck14_z45',
      'quiescent_dla_z1',
    ]);
    const req = defaultPyigmRequest();
    assert.equal(req.preset_id, 'kbss_z24');
    assert.equal(req.cddf_model, 'prochaska2014');
    assert.ok(req.redshift >= 0.0 && req.redshift <= 6.5);
    assert.ok(req.log_nhi_max - req.log_nhi_min >= 1.0);
    assert.ok(req.dpl_beta_2 > req.dpl_beta_1);
    assert.ok(req.r_vir_kpc >= 30 && req.r_vir_kpc <= 600);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtPyigmFinite(37.123, 1), '37.1');
    assert.equal(fmtPyigmFinite(-2.45, 2), '\u22122.45');
    assert.equal(fmtPyigmFinite(Number.NaN, 2), '--');
    assert.equal(fmtPyigmFinite(Number.POSITIVE_INFINITY, 2), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, Light-theme overrides, reduced-motion, and AbortController lifecycle', () => {
    const modalSrc = src('components/PyigmToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/pyigm\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/pyigm\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes('python_executable'), 'Must not reference raw python_executable path');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.pyigm-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.pyigm-tk-kpi\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.pyigm-tk-canvas-card\s*\{/);
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry, toolkitGlassIcons, CommandPalette, deepLinks, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'pyigm');
    assert.ok(entry, 'pyigm entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenPyigmToolkit');

    const spec = getToolkitById('pyigm');
    assert.ok(spec, 'pyigm entry missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'pyigm');
    assert.equal(normalizeToolkitId('pyigm-toolkit'), 'pyigm');
    assert.equal(parseToolkitFromSearch('?toolkit=pyigm'), 'pyigm');

    const preview = generateCanonicalDeckPreview(spec, { objectName: 'QSO-J1234', redshift: 2.4 });
    assert.ok(preview.includes('FNModel'));

    assert.equal(hasToolkitGlassIcon('pyigm'), true);
    const svg = getToolkitGlassIcon('pyigm', 28);
    assert.ok(svg.includes('<svg') && svg.includes('hstk-pyigm-'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'pyigmToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('pyigm'\)/);
    assert.match(mainSrc, /onOpenPyigmToolkit:/);
  });

  it('supports user CSV/FITS/JSON upload, honest provenance with 1-click install, and script/JSON/CSV export', () => {
    const modalSrc = src('components/PyigmToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /\/api\/toolkits\/pyigm\/upstream/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /data-action="export-py"/);
  });

  it('builds RFC-4180 CSV with all summary/curve columns and dynamic log-y bounds below 1e-4', () => {
    const sampleResult: PyigmToolkitResult = {
      preset_id: 'kbss_z24',
      cddf_model: 'prochaska2014',
      engine_used: 'native_rust',
      summary: {
        redshift: 2.4,
        dx_dz: 3.19,
        l_z_plls: 1.12,
        l_z_lls: 1.69,
        l_z_dla: 0.194,
        l_x_lls: 0.53,
        l_x_dla: 0.061,
        omega_hi_1e3: 0.874,
        lambda_mfp_w14_pmpc: 239.2,
        lambda_mfp_cddf_pmpc: 136.1,
        cgm_fc_at_0p5_rvir: 0.82,
        cgm_fc_at_1p0_rvir: 0.48,
        cgm_r50_rvir: 0.96,
        log_f_nx_at_lls: -18.3,
        log_f_nx_at_dla: -21.55,
      },
      cddf_curve: [
        {
          log_nhi: 17.2,
          log_f_nx: -18.3,
          log_f_nz: -17.8,
          log_n_f_nx: -1.1,
          regime: 'lls, "quoted" & <safe>',
        },
      ],
      incidence_curve: [
        {
          z: 2.4,
          dx_dz: 3.19,
          l_z_plls: 1.12,
          l_z_lls: 1.69,
          l_z_dla: 0.194,
          l_x_lls: 0.53,
          l_x_dla: 0.061,
          omega_hi_1e3: 0.874,
          lambda_mfp_w14_pmpc: 239.2,
          lambda_mfp_cddf_pmpc: 136.1,
        },
      ],
      cgm_profile: [
        {
          r_over_rvir: 0.5,
          r_kpc: 80.0,
          covering_fraction: 0.82,
          covering_fraction_err: 0.08,
          log_nhi_median: 16.5,
          log_nhi_p16: 15.7,
          log_nhi_p84: 17.3,
        },
      ],
      presets: [],
      run_pyigm_py: '# script',
      bibtex: '@misc{}',
    };

    const csv = buildPyigmCsv(sampleResult, 'upstream');
    const [headerLine] = csv.split('\n');
    for (const col of [
      'engine_mode',
      'dx_dz',
      'l_z_plls',
      'l_x_lls',
      'l_x_dla',
      'omega_hi_1e3',
      'lambda_mfp_cddf_pmpc',
      'covering_fraction_err',
      'log_nhi_p16',
      'log_nhi_p84',
    ]) {
      assert.ok(headerLine.includes(col), `CSV header missing ${col}`);
    }
    // RFC-4180 quoting, NOT HTML entity escaping
    assert.ok(csv.includes('"lls, ""quoted"" & <safe>"'));
    assert.ok(!csv.includes('&amp;') && !csv.includes('&lt;'));

    // Dynamic log-y bounds must not clip l_z_dla < 1e-4 flat at -4
    const bounds = computePyigmLogYBounds([1.5, 0.2, 2e-6, 5e-7]);
    assert.ok(bounds.yMin < -6.0, `Expected yMin < -6.0, got ${bounds.yMin}`);
    assert.ok(bounds.floorVal < 1e-6, `Expected floorVal < 1e-6, got ${bounds.floorVal}`);
  });

  it('mounts in happy-dom: applies upstream KPIs, clears stale upstream on param change, syncs roving tabindex, resets presets, and handles upload/clear', async () => {
    await withDom(async ({ document }) => {
      const makeRunPayload = (z: number): PyigmToolkitResult => ({
        preset_id: 'kbss_z24',
        cddf_model: 'prochaska2014',
        engine_used: 'native_rust',
        summary: {
          redshift: z,
          dx_dz: 3.19,
          l_z_plls: 1.1,
          l_z_lls: 1.65,
          l_z_dla: 0.19,
          l_x_lls: 0.52,
          l_x_dla: 0.06,
          omega_hi_1e3: 0.87,
          lambda_mfp_w14_pmpc: 239.2,
          lambda_mfp_cddf_pmpc: 136.1,
          cgm_fc_at_0p5_rvir: 0.81,
          cgm_fc_at_1p0_rvir: 0.49,
          cgm_r50_rvir: 0.98,
          log_f_nx_at_lls: -18.3,
          log_f_nx_at_dla: -21.55,
        },
        cddf_curve: [
          { log_nhi: 12.0, log_f_nx: -10.05, log_f_nz: -9.55, log_n_f_nx: 1.95, regime: 'ly_alpha_forest' },
          { log_nhi: 22.0, log_f_nx: -25.4, log_f_nz: -24.9, log_n_f_nx: -3.4, regime: 'dla' },
        ],
        incidence_curve: [
          { z: 0.5, dx_dz: 1.7, l_z_plls: 0.5, l_z_lls: 0.7, l_z_dla: 0.08, l_x_lls: 0.4, l_x_dla: 0.05, omega_hi_1e3: 0.7, lambda_mfp_w14_pmpc: 800, lambda_mfp_cddf_pmpc: 600 },
          { z: 4.0, dx_dz: 4.0, l_z_plls: 2.0, l_z_lls: 3.0, l_z_dla: 0.3, l_x_lls: 0.75, l_x_dla: 0.075, omega_hi_1e3: 1.05, lambda_mfp_w14_pmpc: 35.1, lambda_mfp_cddf_pmpc: 32.5 },
        ],
        cgm_profile: [
          { r_over_rvir: 0.1, r_kpc: 16, covering_fraction: 0.95, covering_fraction_err: 0.05, log_nhi_median: 18.0, log_nhi_p16: 17.2, log_nhi_p84: 18.8 },
          { r_over_rvir: 2.0, r_kpc: 320, covering_fraction: 0.12, covering_fraction_err: 0.08, log_nhi_median: 13.5, log_nhi_p16: 12.6, log_nhi_p84: 14.4 },
        ],
        presets: [],
        run_pyigm_py: '# pyigm script',
        bibtex: '@misc{Prochaska2017pyigm}',
      });

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/pyigm/status')) {
          return new Response(
            JSON.stringify({
              toolkit_id: 'pyigm',
              native_available: true,
              native_engine: 'cgs-core::pyigm_toolkit (Rust Analytical Preview)',
              python_bridge_available: true,
              pyigm_version: '0.1.dev0',
              astropy_version: '6.1.0',
              python_version: '3.12.9',
              env_group: 'cgm',
              engine_mode: 'upstream_ready',
              install_command: 'pip install git+https://github.com/pyigm/pyigm.git linetools astropy',
              status_summary: 'Upstream pyigm (0.1.dev0) ready',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/pyigm/upstream')) {
          return new Response(
            JSON.stringify({
              ok: true,
              toolkit: 'pyigm',
              engine_mode: 'upstream',
              package: 'pyigm',
              version: '0.1.dev0',
              cddf_model: 'prochaska2014',
              summary: {
                redshift: 2.4,
                dx_dz: 3.19,
                l_z_plls: 1.25,
                l_z_lls: 2.345,
                l_z_dla: 0.2468,
                l_x_lls: 0.735,
                l_x_dla: 0.077,
                omega_hi_1e3: 1.123,
                lambda_mfp_w14_pmpc: 239.2,
                lambda_mfp_cddf_pmpc: 112.4,
                cgm_fc_at_0p5_rvir: 0.88,
                cgm_fc_at_1p0_rvir: 0.55,
                cgm_r50_rvir: 1.09,
                log_f_nx_at_lls: -18.1,
                log_f_nx_at_dla: -21.4,
              },
              cddf_curve: [
                { log_nhi: 12.0, log_f_nx: -9.9, log_f_nz: -9.4, log_n_f_nx: 2.1, regime: 'ly_alpha_forest' },
                { log_nhi: 22.0, log_f_nx: -25.1, log_f_nz: -24.6, log_n_f_nx: -3.1, regime: 'dla' },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return new Response(JSON.stringify(makeRunPayload(Number(body.redshift ?? 2.4))), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new PyigmToolkitModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 20));

        // 1. Verify WCAG tabpanel / aria-controls linkage & roving tabindex on click
        const cddfTab = document.getElementById('pyigm-tab-cddf') as HTMLButtonElement;
        const incTab = document.getElementById('pyigm-tab-incidence') as HTMLButtonElement;
        const canvasPanel = document.getElementById('pyigm-panel-canvas') as HTMLElement;
        assert.equal(canvasPanel.getAttribute('role'), 'tabpanel');
        assert.equal(cddfTab.getAttribute('aria-controls'), 'pyigm-panel-canvas');
        assert.equal(cddfTab.getAttribute('tabindex'), '0');
        assert.equal(incTab.getAttribute('tabindex'), '-1');

        incTab.click();
        assert.equal(incTab.getAttribute('aria-selected'), 'true');
        assert.equal(incTab.getAttribute('tabindex'), '0');
        assert.equal(cddfTab.getAttribute('tabindex'), '-1');
        assert.equal(canvasPanel.getAttribute('aria-labelledby'), 'pyigm-tab-incidence');

        // 2. Run upstream and verify KPIs update to upstream values
        const upstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')!;
        upstreamBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(modal.el.querySelector('[data-kpi="l_z_lls"]')?.textContent, '2.345');
        assert.equal(modal.el.querySelector('[data-kpi="omega_hi"]')?.textContent, '1.123');
        assert.match(modal.el.querySelector('[data-slot="bridge-badge"]')?.textContent ?? '', /Upstream/i);

        // 3. Modify DPL slider, then switch preset -> DPL sliders must reset and stale upstream cleared
        const beta1Input = modal.el.querySelector<HTMLInputElement>('[data-input="dpl_beta_1"]')!;
        beta1Input.value = '1.95';
        beta1Input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(modal.el.querySelector('[data-kpi="l_z_lls"]')?.textContent, '1.650');

        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-input="preset_id"]')!;
        presetSel.value = 'quiescent_dla_z1';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(beta1Input.value, String(defaultPyigmRequest().dpl_beta_1));

        // 4. Selecting Inoue+14 disables gamma_z slider and annotates it as fixed
        const modelSel = modal.el.querySelector<HTMLSelectElement>('[data-input="cddf_model"]')!;
        modelSel.value = 'inoue2014';
        modelSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        const gammaInput = modal.el.querySelector<HTMLInputElement>('[data-input="gamma_z"]')!;
        assert.equal(gammaInput.disabled, true);
        assert.match(modal.el.querySelector('[data-val="gamma_z"]')?.textContent ?? '', /fixed/i);

        // 5. Upload CSV dataset and clear it cleanly
        const csvFile = new File(['log_nhi,log_f_nx,z,r_over_rvir,covering_fraction\n17.5,-18.4,2.4,0.5,0.8\n'], 'absorbers.csv', {
          type: 'text/csv',
        });
        await (modal as unknown as { handleUploadedFile(f: File): Promise<void> }).handleUploadedFile(csvFile);
        const statusSlot = modal.el.querySelector<HTMLElement>('[data-slot="upload-status"]')!;
        assert.match(statusSlot.textContent ?? '', /absorbers\.csv/i);

        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="clear-upload"]')!;
        clearBtn.click();
        assert.equal(statusSlot.textContent, 'No user dataset loaded');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
