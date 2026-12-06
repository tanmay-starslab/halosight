import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildHaloxCsv,
  HALOX_DEFAULT_REQUEST,
  HALOX_PRESET_MAP,
  HaloxToolkitModal,
  type HaloxToolkitResult,
} from '../HaloxToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { getToolkitGlassIcon, TOOLKIT_GLASS_ICONS } from '../../icons/toolkitGlassIcons';
import { normalizeToolkitId } from '../../lib/toolkitIds';
import { generateCanonicalDeckPreview, getToolkitById } from '../../lib/toolkitRegistry';
import { parseDeepLinkParams } from '../../lib/deepLinks';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('Dual-Engine halox Toolkit (UI, Icon, Registry, DeepLinks, CSV)', () => {
  it('registers halox in toolkitIds, toolkitRegistry, LabsHubCatalog, deepLinks, and main.ts', () => {
    assert.equal(normalizeToolkitId('halox'), 'halox');
    assert.equal(normalizeToolkitId('halox-toolkit'), 'halox');
    assert.equal(normalizeToolkitId('halox-jax'), 'halox');

    const spec = getToolkitById('halox');
    assert.ok(spec, 'Expected halox in toolkitRegistry');
    assert.equal(spec.domain, 'cosmology');
    assert.equal(spec.canonicalDeckFilename, 'run_halox.py');

    const hubEntry = LABS_HUB_CATALOG.find((e) => e.id === 'halox');
    assert.ok(hubEntry, 'Expected halox in LABS_HUB_CATALOG');
    assert.equal(hubEntry.actionKey, 'onOpenHaloxToolkit');

    const dl = parseDeepLinkParams('?lab=halox');
    assert.equal(dl.lab, 'halox');

    const mainSrc = readSrc('main.ts');
    assert.match(mainSrc, /onOpenHaloxToolkit:/);
    assert.match(mainSrc, /openHaloxToolkit\(presetId \? \{ presetId \} : undefined\)/);
    assert.match(mainSrc, /HaloxToolkitModal/);

    const snippet = generateCanonicalDeckPreview(spec, { objectName: 'Planck18', scale: '1e14', redshift: 0.5 });
    assert.ok(snippet.includes('tinker08_mass_function'));
    assert.ok(snippet.includes('tinker10_bias'));
    assert.equal(snippet.includes('hx_hmf.dn_dlnm'), false);
  });

  it('provides a bespoke Glossy Prismatic-Glass icon with globally unique hstk-halox-* defs IDs', () => {
    const raw = TOOLKIT_GLASS_ICONS.halox;
    assert.ok(raw, 'Expected halox icon in TOOLKIT_GLASS_ICONS');
    assert.ok(raw.includes('id="hstk-halox-bg"'));
    assert.ok(raw.includes('id="hstk-halox-hmf"'));
    assert.ok(raw.includes('id="hstk-halox-halo"'));
    const sized = getToolkitGlassIcon('halox', 32);
    assert.ok(sized.includes('width="32" height="32"'));
  });

  it('enforces UI invariants in HaloxToolkitModal.ts (zero dots, zero native title, reduced-motion, WCAG light/dark)', () => {
    const src = readSrc('components/HaloxToolkitModal.ts');
    assert.equal(src.includes('\u00b7'), false, 'Middle dot forbidden');
    assert.equal(src.includes('\u2022'), false, 'Bullet forbidden');
    assert.equal(/\btitle="/.test(src), false, 'Use data-tooltip instead of native title attribute');
    assert.ok(src.includes('data-tooltip='), 'Expected data-tooltip attributes');
    assert.ok(src.includes('prefers-reduced-motion'), 'Expected prefers-reduced-motion media query');
    assert.ok(src.includes('[data-theme="light"]'), 'Expected Light theme WCAG AA rules');
  });

  it('exports valid CSV rows with HMF, bias, concentration, and autodiff sensitivities', () => {
    const sample: HaloxToolkitResult = {
      engine: 'halox-rust-autodiff',
      preset_id: 'planck18_z0',
      request: HALOX_DEFAULT_REQUEST,
      summary: {
        e_z: 1.0,
        omega_m_z: 0.3153,
        growth_factor_d: 1.0,
        growth_rate_f: 0.528,
        rho_m0_h2_msun_mpc3: 8.75e10,
        delta_m_effective: 200.0,
        s8_parameter: 0.8315,
        m_star_log10: 12.6,
        n_gt_1e14_h3_mpc3: 1.8e-5,
        bias_at_1e14: 2.15,
        c_at_1e14: 4.9,
        dln_hmf_dsigma8_at_1e14: 4.5,
        dln_hmf_domega_m_at_1e14: 3.1,
        sound_horizon_mpc_h: 99.4,
      },
      power_spectrum: [],
      mass_points: [
        {
          log10_mass: 14.0,
          r_lagrangian_mpc_h: 6.48,
          sigma_m: 0.92,
          nu: 1.83,
          dlnsigma_inv_dlnm: 0.34,
          dn_dlnm_tinker08: 1.2e-5,
          dn_dlnm_tinker10: 1.18e-5,
          dn_dlnm_primary: 1.2e-5,
          log10_dn_dlnm_primary: -4.92,
          n_gt_m_primary: 1.8e-5,
          bias_tinker10: 2.15,
          c_diemer19: 4.9,
          c_dutton14: 4.6,
          c_primary: 4.9,
          dln_hmf_dsigma8: 4.5,
          dln_hmf_domega_m: 3.1,
          dln_bias_dsigma8: -1.4,
          dln_bias_domega_m: -0.9,
        },
      ],
      presets: [],
      run_halox_py: '',
      bibtex: '',
    };

    const csv = buildHaloxCsv(sample);
    assert.ok(csv.startsWith('log10_M_hinv_Msun,'));
    assert.ok(csv.includes('dln_hmf_dsigma8,dln_hmf_domega_m'));
    assert.ok(csv.includes('14.0000,'));
    assert.equal(Object.keys(HALOX_PRESET_MAP).length, 4);

    const upstreamCsv = buildHaloxCsv(sample, [
      {
        log10_m_msun: 13.8,
        log10_mass: 14.0,
        dn_dlog10m_mpc3: 8.5e-6,
        dn_dlnm_h3_mpc3: 1.2e-5,
        sigma_m: 0.92,
        nu: 1.83,
        c_200: 4.9,
        bias: 2.15,
        dln_hmf_dsigma8: 4.5,
        dln_hmf_domega_m: 3.1,
      },
    ]);
    assert.ok(upstreamCsv.includes('dn_dlnM_upstream_halox'));
    assert.ok(upstreamCsv.includes('14.0000,'));
  });

  it('supports user CSV/TSV/JSON/FITS/HDF5 upload, honest provenance with 1-click jax install, upstream halox run, and CSV/JSON export', () => {
    const modalSrc = readSrc('components/HaloxToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /id="halox-upload-btn"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /probeToolkitEnvReady\('jax'/);
    assert.match(modalSrc, /\/api\/upstream-dynamics\/run/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /id="halox-install-env-btn"/);
    assert.match(modalSrc, /id="halox-run-upstream-btn"/);
    assert.match(modalSrc, /id="halox-json-btn"/);
    assert.match(modalSrc, /id="halox-csv-btn"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /extractNumericPairs/);
  });

  it('runs happy-dom lifecycle, WCAG 2.2 AA focus trap, preset deep-link, canvas clipping, upstream HMF rendering, and validation errors', async () => {
    await withDom(async () => {
      const sampleResult: HaloxToolkitResult = {
        engine: 'halox-rust-autodiff',
        preset_id: 'cluster_survey_z05',
        request: HALOX_PRESET_MAP.cluster_survey_z05,
        summary: {
          e_z: 1.31,
          omega_m_z: 0.58,
          growth_factor_d: 0.77,
          growth_rate_f: 0.75,
          rho_m0_h2_msun_mpc3: 8.75e10,
          delta_m_effective: 860.0,
          s8_parameter: 0.8315,
          m_star_log10: 11.92,
          n_gt_1e14_h3_mpc3: 1.1e-5,
          bias_at_1e14: 2.95,
          c_at_1e14: 3.6,
          dln_hmf_dsigma8_at_1e14: 5.2,
          dln_hmf_domega_m_at_1e14: 3.8,
          sound_horizon_mpc_h: 99.4,
        },
        power_spectrum: [
          { k_h_mpc: 0.001, log10_k: -3.0, pk_z: 1e4, log10_pk_z: 4.0, pk_no_wiggle_z: 9.8e3, delta2_k: 5e-6 },
          { k_h_mpc: 0.1, log10_k: -1.0, pk_z: 5e3, log10_pk_z: 3.7, pk_no_wiggle_z: 4.9e3, delta2_k: 0.25 },
        ],
        mass_points: [
          {
            log10_mass: 12.5,
            r_lagrangian_mpc_h: 2.04,
            sigma_m: 1.36,
            nu: 1.24,
            dlnsigma_inv_dlnm: 0.28,
            dn_dlnm_tinker08: 1.0e-3,
            dn_dlnm_tinker10: 9.8e-4,
            dn_dlnm_primary: 9.8e-4,
            log10_dn_dlnm_primary: -3.01,
            n_gt_m_primary: 1.5e-3,
            bias_tinker10: 1.33,
            c_diemer19: 4.4,
            c_dutton14: 4.1,
            c_primary: 4.4,
            dln_hmf_dsigma8: 0.91,
            dln_hmf_domega_m: 5.09,
            dln_bias_dsigma8: -0.4,
            dln_bias_domega_m: -0.2,
          },
          {
            log10_mass: 15.5,
            r_lagrangian_mpc_h: 20.4,
            sigma_m: 0.28,
            nu: 6.02,
            dlnsigma_inv_dlnm: 0.41,
            dn_dlnm_tinker08: 1.0e-18,
            dn_dlnm_tinker10: 1.0e-18,
            dn_dlnm_primary: 1.0e-18,
            log10_dn_dlnm_primary: -18.0,
            n_gt_m_primary: 1.0e-19,
            bias_tinker10: 9.8,
            c_diemer19: 3.1,
            c_dutton14: 2.9,
            c_primary: 3.1,
            dln_hmf_dsigma8: 14.5,
            dln_hmf_domega_m: 11.2,
            dln_bias_dsigma8: -2.1,
            dln_bias_domega_m: -1.4,
          },
        ],
        presets: [],
        run_halox_py: 'print("halox")',
        bibtex: '@software{KeruzoreHalox}',
      };

      const fetchLog: Array<{ url: string; body?: Record<string, unknown> }> = [];
      let rejectNextRun = false;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const parsedBody =
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        fetchLog.push({ url, body: parsedBody });
        if (url.includes('/api/toolkits/halox/status')) {
          return new Response(
            JSON.stringify({
              native_engine: 'halox-rust-autodiff',
              native_available: true,
              python_available: true,
              python_version: '3.12.9',
              jax_available: true,
              jax_version: '0.12.1',
              halox_available: true,
              halox_version: '2.1.1',
              recommended_mode: 'dual-engine-jax-bridge',
              install_command: "Install managed 'jax' env",
              note: 'ok',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({ groups: [{ id: 'jax', state: 'ready' }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/halox/run')) {
          if (rejectNextRun) {
            rejectNextRun = false;
            return new Response(
              JSON.stringify({ error: 'bad "sigma8" < 0.40 & > 1.30' }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify(sampleResult), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/upstream-dynamics/run')) {
          return new Response(
            JSON.stringify({
              engine_mode: 'upstream',
              upstream_version: '2.1.1',
              hmf: [
                {
                  log10_m_msun: 12.32,
                  log10_mass: 12.5,
                  dn_dlog10m_mpc3: 6.6e-4,
                  dn_dlnm_h3_mpc3: 9.4e-4,
                  sigma_m: 1.36,
                  nu: 1.24,
                  c_200: 4.39,
                  bias: 1.34,
                  dln_hmf_dsigma8: 0.91,
                  dln_hmf_domega_m: 5.09,
                },
                {
                  log10_m_msun: 13.82,
                  log10_mass: 14.0,
                  dn_dlog10m_mpc3: 1.4e-5,
                  dn_dlnm_h3_mpc3: 2.0e-5,
                  sigma_m: 0.72,
                  nu: 2.34,
                  c_200: 3.9,
                  bias: 2.85,
                  dln_hmf_dsigma8: 6.4,
                  dln_hmf_domega_m: 4.2,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      let clipCalls = 0;
      let rectCalls = 0;
      let arcCalls = 0;
      const mockCtx = {
        setTransform: () => {},
        fillRect: () => {},
        strokeRect: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        fill: () => {},
        arc: () => {
          arcCalls += 1;
        },
        fillText: () => {},
        measureText: (s: string) => ({ width: s.length * 6 }),
        save: () => {},
        restore: () => {},
        rect: () => {
          rectCalls += 1;
        },
        clip: () => {
          clipCalls += 1;
        },
        translate: () => {},
        rotate: () => {},
        setLineDash: () => {},
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
      };

      const openerBtn = document.createElement('button');
      openerBtn.textContent = 'Open Halox';
      document.body.appendChild(openerBtn);
      openerBtn.focus();

      const modal = new HaloxToolkitModal();
      for (const canvas of modal.el.querySelectorAll('canvas')) {
        canvas.getContext = (() => mockCtx) as unknown as typeof canvas.getContext;
        canvas.getBoundingClientRect = () =>
          ({ width: 420, height: 220, top: 0, left: 0, right: 420, bottom: 220, x: 0, y: 0, toJSON: () => ({}) });
      }

      try {
        // 1. Open with deep-link presetId -> aria-hidden becomes 'false', focus lands inside dialog, preset synced
        await modal.open({ presetId: 'cluster_survey_z05' });
        assert.equal(modal.isModalOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.equal((modal.el.querySelector('#halox-preset') as HTMLSelectElement).value, 'cluster_survey_z05');
        assert.equal((modal.el.querySelector('#halox-mdef') as HTMLSelectElement).value, '500c');
        assert.ok(clipCalls >= 6, `Expected drawSeries to call ctx.clip() across canvases, got ${clipCalls}`);
        assert.ok(rectCalls >= 6, `Expected drawSeries to call ctx.rect() across canvases, got ${rectCalls}`);

        // 2. Show P(k) toggle updates aria-pressed cleanly
        const pkBtn = modal.el.querySelector<HTMLButtonElement>('#halox-toggle-pk-btn')!;
        assert.equal(pkBtn.getAttribute('aria-pressed'), 'false');
        pkBtn.click();
        assert.equal(pkBtn.getAttribute('aria-pressed'), 'true');
        assert.equal(pkBtn.textContent, 'Show HMF');
        pkBtn.click();
        assert.equal(pkBtn.getAttribute('aria-pressed'), 'false');

        // 3. Input change syncs this.req immediately without requiring Run button click
        const s8Input = modal.el.querySelector<HTMLInputElement>('#halox-sigma8')!;
        s8Input.value = '0.785';
        s8Input.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        assert.equal((modal.el.querySelector('#halox-preset') as HTMLSelectElement).value, 'custom');
        const internals = modal as unknown as {
          req: { sigma8: number };
          upstreamResult: Record<string, unknown> | null;
          activeEngineMode: string;
          uploadedDataset: unknown;
          handleUploadedFile: (f: File) => Promise<void>;
          runSolver: () => Promise<void>;
        };
        assert.equal(internals.req.sigma8, 0.785);

        // 4. Run Upstream sends full cosmology, parses data.hmf + data.upstream_version, and updates badge/KPIs/plots
        await new Promise((r) => setTimeout(r, 20));
        const upstreamBtn = modal.el.querySelector<HTMLButtonElement>('#halox-run-upstream-btn')!;
        assert.notEqual(upstreamBtn.style.display, 'none');
        upstreamBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        const upCall = fetchLog.find((c) => c.url.includes('/api/upstream-dynamics/run'));
        assert.ok(upCall?.body, 'Expected POST /api/upstream-dynamics/run');
        const cosmoSent = upCall!.body!.cosmology as Record<string, unknown>;
        assert.equal(cosmoSent.sigma8, 0.785);
        assert.equal(cosmoSent.hmf_model, 'tinker10');
        assert.equal(cosmoSent.mdef, '500c');
        assert.equal(cosmoSent.mass_unit, 'msun_h');
        assert.equal(internals.activeEngineMode, 'upstream');
        assert.ok(internals.upstreamResult !== null);
        const badge = modal.el.querySelector('#halox-bridge-badge')!;
        assert.ok(badge.textContent?.includes('Real Upstream'));
        assert.ok(badge.textContent?.includes('v2.1.1'));
        assert.equal(modal.el.querySelector('#halox-kpi-bias')!.textContent, '2.85');
        assert.equal(modal.el.querySelector('#halox-status')!.textContent?.includes('2 HMF mass bins'), true);

        // 5. Run native solver clears stale upstreamResult
        await internals.runSolver();
        assert.equal(internals.upstreamResult, null);
        assert.equal(internals.activeEngineMode, 'analytical_preview');

        // 6. HDF5 upload gives explicit metadata notice instead of silent no-op
        const h5Bytes = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 2, 0, 0, 0]);
        const fakeH5 = new File([h5Bytes], 'halos.hdf5', { type: 'application/octet-stream' });
        await internals.handleUploadedFile(fakeH5);
        assert.ok(
          modal.el.querySelector('#halox-upload-status')!.textContent?.includes('metadata only'),
          'HDF5 upload must show explicit metadata-only notice',
        );

        // CSV upload renders overlay points
        arcCalls = 0;
        const fakeCsv = new File(['log10_mass,log10_dn_dlnm_primary\n13.0,-3.1\n14.0,-3.3\n'], 'obs.csv', {
          type: 'text/csv',
        });
        await internals.handleUploadedFile(fakeCsv);
        assert.equal(arcCalls, 2);

        // 7. Validation error renders raw quotes/angles without literal HTML entities and clears stale KPIs
        rejectNextRun = true;
        await internals.runSolver();
        const errText = modal.el.querySelector('#halox-status')!.textContent ?? '';
        assert.ok(errText.includes('bad "sigma8" < 0.40 & > 1.30'), `Unexpected status text: ${errText}`);
        assert.equal(errText.includes('&quot;'), false);
        assert.equal(errText.includes('&lt;'), false);
        assert.equal(modal.el.querySelector('#halox-kpi-s8')!.textContent, '--');

        // 8. Escape via ModalFocusTrap closes modal and restores focus to openerBtn
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as KeyboardEvent);
        assert.equal(modal.isModalOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(document.activeElement === openerBtn, true, 'Escape must restore focus to openerBtn');
      } finally {
        modal.destroy();
        openerBtn.remove();
        globalThis.fetch = origFetch;
      }
    });
  });
});
