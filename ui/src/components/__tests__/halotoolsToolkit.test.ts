import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  HOD_PRESETS,
  HalotoolsToolkitModal,
  defaultHalotoolsRequest,
  type HalotoolsResultPayload,
} from '../HalotoolsToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('HalotoolsToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes 5 literature galaxy survey HOD presets with valid Zheng+07 parameters', () => {
    assert.equal(HOD_PRESETS.length, 5);
    const ids = HOD_PRESETS.map((p) => p.id);
    assert.deepEqual(ids, ['sdss_mr21', 'sdss_mr20', 'boss_cmass', 'desi_lrg', 'desi_elg']);
    for (const p of HOD_PRESETS) {
      assert.ok(p.log_m_min >= 10 && p.log_m_min <= 15);
      assert.ok(p.sigma_log_m > 0 && p.sigma_log_m <= 2);
      assert.ok(p.log_m1 > p.log_m0);
      assert.ok(p.alpha > 0.1 && p.alpha < 2.5);
      assert.ok(p.redshift >= 0 && p.redshift <= 5);
    }
  });

  it('produces a valid, bounded defaultHalotoolsRequest payload', () => {
    const req = defaultHalotoolsRequest('boss_cmass');
    assert.equal(req.preset, 'boss_cmass');
    assert.equal(req.halo_model, 'tinker10');
    assert.equal(req.modulate_with_cen, true);
    assert.ok(Number.isFinite(req.log_m_min) && req.log_m_min > 12.5);
    assert.ok(Number.isFinite(req.pi_max_mpc_h) && req.pi_max_mpc_h >= 5);
    assert.ok(req.omega_b > 0 && req.omega_b < req.omega_m * 0.5);
  });

  it('satisfies WCAG 2.2 AA modal semantics, request cancellation, and clean typography', () => {
    const modalSrc = src('components/HalotoolsToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /\/api\/toolkits\/halotools\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/halotools\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /workspaceRouter\.popOutToolkit\('halotools'\)/);
    assert.match(modalSrc, /python_available:\s*boolean/);
    assert.doesNotMatch(modalSrc, /python_executable/);
  });

  it('uses halomod Zheng05 model name in the external deck snippet', () => {
    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /TracerHaloModel\(z=\$\{z\.toFixed\(4\)\}, hod_model="Zheng05"\)/);
    assert.doesNotMatch(registrySrc, /hod_model="Zheng07"/);
  });

  it('is registered in LabsHubModal, toolkitRegistry, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'halotools');
    assert.ok(entry, 'halotools entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenHalotoolsToolkit');

    const toolkitSpec = getToolkitById('halotools');
    assert.ok(toolkitSpec, 'halotools entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'halotools');
    assert.equal(normalizeToolkitId('halomod'), 'halotools');
    assert.equal(parseToolkitFromSearch('?toolkit=halotools'), 'halotools');
    assert.equal(parseToolkitFromSearch('?toolkit=halomod'), 'halotools');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'halotoolsToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('halotools'\)/);
    assert.doesNotMatch(mainSrc, /dlToolkit === 'halotools'/);
    assert.match(mainSrc, /onOpenHalotoolsToolkit:/);
  });

  it('supports user CSV/FITS/JSON upload, honest provenance with 1-click install, and script/JSON/CSV export', () => {
    const modalSrc = src('components/HalotoolsToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /id="ht-upload-btn"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /\/api\/toolkits\/halotools\/upstream/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /id="ht-install-env-btn"/);
    assert.match(modalSrc, /id="ht-export-json-btn"/);
    assert.match(modalSrc, /id="ht-export-csv-btn"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
  });

  it('mounts in happy-dom: handles focus trap, roving tabindex, cosmology controls, upstream KPIs/charts/CSV, error banner, and style re-injection', async () => {
    await withDom(async ({ document }) => {
      const makePreviewResult = (z: number): HalotoolsResultPayload => ({
        request: defaultHalotoolsRequest('sdss_mr21'),
        presets: [...HOD_PRESETS],
        engine_used: 'native_rust (Analytical Preview)',
        summary: {
          n_gal_h3_mpc3: 1.25e-3,
          n_cen_h3_mpc3: 1.0e-3,
          n_sat_h3_mpc3: 2.5e-4,
          f_sat: 0.2,
          b_gal: 1.42,
          mean_log_m_halo: 13.15,
          growth_factor_d_z: 0.95,
          r0_mpc_h: 5.85,
          k_cross_h_mpc: 0.62,
        },
        hod_curve: [
          { log_m_msun_h: 11.5, n_cen: 0.05, n_sat: 0.0, n_tot: 0.05, dndlnm: 1e-2, halo_bias: 0.8, c200: 9.0 },
          { log_m_msun_h: 14.5, n_cen: 1.0, n_sat: 4.0, n_tot: 5.0, dndlnm: 1e-5, halo_bias: 3.2, c200: 5.0 },
        ],
        power_spectrum: [
          { k_h_mpc: 0.01, p_lin: 1.5e4, p_1h_cs: 20, p_1h_ss: 10, p_1h: 30, p_2h: 3e4, p_gg: 3.003e4 },
          { k_h_mpc: 5.0, p_lin: 12.0, p_1h_cs: 80, p_1h_ss: 60, p_1h: 140, p_2h: 24, p_gg: 164 },
        ],
        projected_corr: [
          { rp_mpc_h: 0.2, wp_1h: 220, wp_2h: 15, wp_tot: 235, xi_tot: 150 },
          { rp_mpc_h: 20.0, wp_1h: 0.1, wp_2h: 12, wp_tot: 12.1, xi_tot: 0.1 },
        ],
        run_halotools_py: `# halotools z=${z}`,
        bibtex: '@article{Hearin2017Halotools}',
      });

      const runBodies: Array<Record<string, unknown>> = [];
      let failNextRun = false;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/halotools/status')) {
          return new Response(
            JSON.stringify({
              native_engine: 'cgs-core::halotools_toolkit (Rust Analytical Preview)',
              native_available: true,
              python_available: true,
              halotools_available: true,
              halotools_version: '0.9.5',
              halomod_available: true,
              halomod_version: '2.2.3',
              external_bridge_ready: true,
              env_group: 'dyn',
              engine_mode: 'upstream_ready',
              install_command: 'pip install halotools halomod',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/halotools/upstream')) {
          return new Response(
            JSON.stringify({
              ok: true,
              toolkit: 'halotools',
              engine_mode: 'upstream',
              package: 'halomod',
              version: '2.2.3',
              summary: {
                n_gal_h3_mpc3: 2.34e-3,
                n_cen_h3_mpc3: 1.78e-3,
                n_sat_h3_mpc3: 5.6e-4,
                f_sat: 0.24,
                b_gal: 1.79,
                mean_log_m_halo: 13.48,
                growth_factor_d_z: 0.91,
                r0_mpc_h: 6.42,
                k_cross_h_mpc: 0.78,
              },
              hod_curve: [
                { log_m_msun_h: 11.5, n_cen: 0.1, n_sat: 0.0, n_tot: 0.1, dndlnm: 1e-2, halo_bias: 0.9, c200: 8.5 },
                { log_m_msun_h: 14.5, n_cen: 1.0, n_sat: 5.0, n_tot: 6.0, dndlnm: 1e-5, halo_bias: 3.5, c200: 4.8 },
              ],
              power_spectrum: [
                { k_h_mpc: 0.01, p_lin: 1.5e4, p_1h_cs: 25, p_1h_ss: 15, p_1h: 40, p_2h: 4.8e4, p_gg: 4.804e4 },
                { k_h_mpc: 5.0, p_lin: 12.0, p_1h_cs: 100, p_1h_ss: 80, p_1h: 180, p_2h: 38, p_gg: 218 },
              ],
              projected_corr: [
                { rp_mpc_h: 0.2, wp_1h: 410, wp_2h: 22, wp_tot: 432, xi_tot: 280 },
                { rp_mpc_h: 20.0, wp_1h: 0.2, wp_2h: 18, wp_tot: 18.2, xi_tot: 0.2 },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        runBodies.push(body);
        if (failNextRun) {
          failNextRun = false;
          return new Response(JSON.stringify({ error: 'Invalid omega_m' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(makePreviewResult(Number(body.redshift ?? 0.1))), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const downloadedFiles: Array<{ name: string; content: string }> = [];
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;
      const origBlob = globalThis.Blob;
      URL.createObjectURL = ((blob: Blob) => {
        const text = (blob as unknown as { _parts?: unknown[] })._parts?.join('') ?? '';
        downloadedFiles.push({ name: 'blob', content: text });
        return 'blob:mock';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = () => {};
      globalThis.Blob = class MockBlob {
        _parts: unknown[];
        constructor(parts: unknown[] = []) {
          this._parts = parts;
        }
      } as unknown as typeof Blob;

      try {
        // 1. defaultHalotoolsRequest omega_b aligns with DEFAULT_OMEGA_B = 0.0493
        assert.equal(defaultHalotoolsRequest().omega_b, 0.0493);

        // 2. Open modal and verify aria-hidden="false" + style injection + cosmology controls
        const modal = new HalotoolsToolkitModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 25));

        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(document.getElementById('halotools-toolkit-styles'));

        // Removing <style> tag and re-opening must re-inject styles
        document.getElementById('halotools-toolkit-styles')?.remove();
        modal.close();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.open();
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(document.getElementById('halotools-toolkit-styles'));

        // All 5 cosmology inputs exist and omega_b default is 0.0493
        for (const id of ['ht-omega-m', 'ht-omega-b', 'ht-h', 'ht-sigma-8', 'ht-n-s']) {
          assert.ok(modal.el.querySelector(`#${id}`), `missing cosmology input #${id}`);
        }
        assert.equal(modal.el.querySelector<HTMLInputElement>('#ht-omega-b')?.value, '0.0493');

        // .bib button label matches download filename
        assert.match(modal.el.querySelector('#ht-download-bibtex')?.textContent ?? '', /halotools_halomod\.bib/);

        // 3. Tab clicks sync roving tabindex and aria-selected
        const chartsTab = modal.el.querySelector<HTMLButtonElement>('#ht-tab-charts')!;
        const scriptTab = modal.el.querySelector<HTMLButtonElement>('#ht-tab-script')!;
        const bibTab = modal.el.querySelector<HTMLButtonElement>('#ht-tab-bibtex')!;
        assert.equal(chartsTab.getAttribute('tabindex'), '0');
        assert.equal(scriptTab.getAttribute('tabindex'), '-1');
        scriptTab.click();
        assert.equal(scriptTab.getAttribute('aria-selected'), 'true');
        assert.equal(scriptTab.getAttribute('tabindex'), '0');
        assert.equal(chartsTab.getAttribute('tabindex'), '-1');
        assert.equal(bibTab.getAttribute('tabindex'), '-1');
        chartsTab.click();
        assert.equal(chartsTab.getAttribute('tabindex'), '0');

        // 4. Run Upstream updates KPIs, badge, charts, and CSV export
        const upstreamBtn = modal.el.querySelector<HTMLButtonElement>('#ht-run-upstream-btn')!;
        upstreamBtn.click();
        await new Promise((r) => setTimeout(r, 25));

        assert.match(modal.el.querySelector('#ht-engine-badge')?.textContent ?? '', /Upstream/i);
        assert.equal(modal.el.querySelector('#ht-kpi-bg')?.textContent, '1.79');
        assert.equal(modal.el.querySelector('#ht-kpi-fsat')?.textContent, '24.0%');
        assert.equal(modal.el.querySelector('#ht-kpi-r0')?.textContent, '6.42');
        assert.equal(modal.el.querySelector('#ht-kpi-kcross')?.textContent, '0.78');

        // Export CSV uses upstream projected_corr (wp_tot = 432)
        modal.el.querySelector<HTMLButtonElement>('#ht-export-csv-btn')!.click();
        const csvBlob = downloadedFiles.pop()!;
        assert.match(csvBlob.content, /432/);

        // 5. Changing cosmology slider re-runs /run, clears stale upstreamResult, and reverts KPIs/JSON
        const sigma8Input = modal.el.querySelector<HTMLInputElement>('#ht-sigma-8')!;
        sigma8Input.value = '0.85';
        sigma8Input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 25));

        assert.equal(modal.el.querySelector('#ht-kpi-bg')?.textContent, '1.42');
        assert.match(modal.el.querySelector('#ht-engine-badge')?.textContent ?? '', /Analytical Preview/i);
        assert.equal((runBodies.at(-1)?.sigma_8 as number), 0.85);
        modal.el.querySelector<HTMLButtonElement>('#ht-export-json-btn')!.click();
        const jsonBlob = downloadedFiles.pop()!;
        const parsedJson = JSON.parse(jsonBlob.content);
        assert.equal(parsedJson.provenance.engine_mode, 'analytical_preview');
        assert.equal(parsedJson.result.upstream, null);

        // 6. drawLogPlot wraps legend cleanly on narrow canvas width without throwing
        const pkCanvas = modal.el.querySelector<HTMLCanvasElement>('#ht-canvas-pk')!;
        const fillTexts: Array<{ text: string; x: number; y: number }> = [];
        const ctx = pkCanvas.getContext('2d') as unknown as Record<string, unknown>;
        const origFillText = ctx.fillText as (t: string, x: number, y: number) => void;
        ctx.fillText = (text: string, x: number, y: number) => {
          fillTexts.push({ text, x, y });
          origFillText(text, x, y);
        };
        pkCanvas.getContext = ((type: string) => (type === '2d' ? ctx : null)) as typeof pkCanvas.getContext;
        Object.defineProperty(pkCanvas, 'getBoundingClientRect', {
          value: () => ({ width: 220, height: 245, top: 0, left: 0, right: 220, bottom: 245 }),
          configurable: true,
        });
        (modal as unknown as { drawPkChart(): void }).drawPkChart();
        const legendYs = new Set(
          fillTexts
            .filter((t) => ['Total P_gg', '1-Halo', '2-Halo', 'Linear Matter'].includes(t.text))
            .map((t) => t.y),
        );
        assert.ok(legendYs.size >= 2, 'narrow canvas legend must wrap across multiple rows');

        // 7. Error on /run renders #ht-error-banner visibly and clears stale KPIs
        failNextRun = true;
        modal.el.querySelector<HTMLButtonElement>('#ht-run-btn')!.click();
        await new Promise((r) => setTimeout(r, 25));
        const errBanner = modal.el.querySelector<HTMLElement>('#ht-error-banner')!;
        assert.ok(errBanner.classList.contains('visible'));
        assert.match(errBanner.textContent ?? '', /Invalid omega_m/);
        assert.equal(modal.el.querySelector('#ht-kpi-bg')?.textContent, '--');

        // 8. Escape key closes modal via ModalFocusTrap capture listener
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(modal.isOpen(), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
        globalThis.Blob = origBlob;
      }
    });
  });
});
