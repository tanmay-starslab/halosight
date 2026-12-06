import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  LINETOOLS_CSV_HEADERS,
  LINETOOLS_PRESET_IDS,
  LinetoolsToolkitModal,
  buildLinetoolsCsvRows,
  defaultLinetoolsRequest,
  fmtFinite,
  fmtSci,
  parseUploadedSpectrum1D,
  type LinetoolsToolkitResult,
} from '../LinetoolsToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitGlassIcon, hasToolkitGlassIcon, resolveToolkitGlassIconId } from '../../icons/toolkitGlassIcons';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('LinetoolsToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 CGM/IGM/DLA presets and a valid default request', () => {
    assert.deepEqual(LINETOOLS_PRESET_IDS, [
      'cos_halos_lstar',
      'dla_metal_rich',
      'high_ion_warm_hot',
      'mgii_outflow_doublet',
      'weak_igm_lyman_forest',
    ]);
    const req = defaultLinetoolsRequest();
    assert.equal(req.preset_id, 'cos_halos_lstar');
    assert.ok(req.z_abs >= 0 && req.z_abs <= 12);
    assert.ok(req.transitions.length >= 5);
    assert.ok(req.v_int_min_kms < req.v_int_max_kms);
    assert.ok(req.resolving_power >= 1000 && req.resolving_power <= 150000);
    assert.ok(req.snr >= 3 && req.snr <= 500);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(14.185, 2), '14.19');
    assert.equal(fmtFinite(-42.5, 1), '\u221242.5');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtSci(3.768e14, 2), '3.77e+14');
    assert.equal(fmtSci(Number.NaN, 1), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/LinetoolsToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/linetools\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/linetools\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes(' title="'), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.lt-tk-dialog\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.lt-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.lt-tk-kpi\s*\{/);
  });

  it('is registered in toolkitRegistry, toolkitGlassIcons, LabsHubModal, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'linetools');
    assert.ok(entry, 'linetools entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenLinetoolsToolkit');

    const toolkitSpec = getToolkitById('linetools');
    assert.ok(toolkitSpec, 'linetools entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'linetools');
    assert.equal(normalizeToolkitId('linetools'), 'linetools');
    assert.equal(normalizeToolkitId('pypeit-linetools'), 'linetools');
    assert.equal(parseToolkitFromSearch('?toolkit=linetools'), 'linetools');

    assert.equal(hasToolkitGlassIcon('linetools'), true);
    assert.equal(resolveToolkitGlassIconId('linetools-toolkit'), 'linetools');
    const svg = getToolkitGlassIcon('linetools', 30);
    assert.ok(svg.includes('<svg') && svg.includes('hstk-linetools-'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'linetoolsToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('linetools'\)/);
    assert.match(mainSrc, /onOpenLinetoolsToolkit:/);
  });

  it('parses HaloSight .dat (lambda_obs_A + continuum) and .json spectra into ObservedSpectrum1D', () => {
    const datText = [
      '# HaloSight VPFIT/linetools export',
      'lambda_obs_A flux error continuum',
      '1488.0 1.96 0.04 2.0',
      '1489.0 1.80 0.04 2.0',
      '1490.0 0.90 0.04 2.0',
      '1491.0 1.82 0.04 2.0',
      '1492.0 2.00 0.04 2.0',
    ].join('\n');
    const parsedDat = parseUploadedSpectrum1D({
      filename: 'sightline.dat',
      format: 'ascii',
      byte_size: datText.length,
      columns: ['lambda_obs_A', 'flux', 'error', 'continuum'],
      row_count: 5,
      preview_rows: [],
      warnings: [],
      contentBase64: Buffer.from(datText, 'utf8').toString('base64'),
    });
    assert.ok(parsedDat);
    assert.equal(parsedDat.wavelength_obs_a.length, 5);
    assert.ok(Math.abs(parsedDat.flux[2] - 0.45) < 1e-6);
    assert.ok(Math.abs(parsedDat.error[0] - 0.02) < 1e-6);

    const jsonText = JSON.stringify({
      wavelength_obs_a: [1488, 1489, 1490, 1491, 1492],
      flux: [1.0, 0.9, 0.5, 0.9, 1.0],
      error: [0.02, 0.02, 0.02, 0.02, 0.02],
    });
    const parsedJson = parseUploadedSpectrum1D({
      filename: 'spec.json',
      format: 'json',
      byte_size: jsonText.length,
      columns: ['wavelength_obs_a', 'flux', 'error'],
      row_count: 5,
      preview_rows: [],
      warnings: [],
      contentBase64: Buffer.from(jsonText, 'utf8').toString('base64'),
    });
    assert.ok(parsedJson);
    assert.equal(parsedJson.wavelength_obs_a.length, 5);
    assert.equal(parsedJson.flux[2], 0.5);
  });

  it('preserves roving tab focus, sidebar edits, unified CSV, badge revert, and AODM gap breaks in happy-dom', async () => {
    const mockResult: LinetoolsToolkitResult = {
      preset_id: 'cos_halos_lstar',
      z_abs: 0.226,
      resolving_power: 18000,
      snr: 24,
      v_window_kms: 350,
      v_int_min_kms: -150,
      v_int_max_kms: 150,
      engine: 'rust_native_linetools',
      used_custom_spectrum: false,
      analyses: [
        {
          transition: {
            id: 'OVI 1031',
            ion: 'O VI',
            ion_key: 'OVI',
            lambda_rest_a: 1031.9261,
            f_osc: 0.1325,
            gamma_s_inv: 4.17e8,
            ip_ev: 113.9,
            phase: 'high',
            source: 'Morton 2003',
            doublet_partner: 'OVI 1037',
          },
          lambda_obs_center_a: 1265.1414,
          ew_rest_ma: 145.2,
          sigma_ew_rest_ma: 12.4,
          ew_rest_a: 0.1452,
          snr_ew: 11.7,
          n_a_cm2: 1.5e14,
          sigma_n_a_cm2: 1.8e13,
          log_n_a: 14.18,
          sigma_log_n_a: 0.05,
          log_n_3sigma_limit: 13.1,
          peak_tau_a: 0.9,
          min_flux: 0.41,
          v_centroid_kms: -4.2,
          dv90_kms: 98.5,
          b_eff_kms: 32.1,
          flag: 'detected',
          slice: [
            { v_kms: -80, lambda_obs_a: 1264.8, flux: 0.8, error: 0.04, tau_a: 0.22, n_a_v: 5e11, sigma_n_a_v: 1e11, in_window: true, saturated: false },
            { v_kms: -40, lambda_obs_a: 1265.0, flux: 1.05, error: 0.04, tau_a: -0.05, n_a_v: -1e11, sigma_n_a_v: 1e11, in_window: true, saturated: false },
            { v_kms: 0, lambda_obs_a: 1265.14, flux: 0.41, error: 0.04, tau_a: 0.89, n_a_v: 2e12, sigma_n_a_v: 1e11, in_window: true, saturated: false },
            { v_kms: 40, lambda_obs_a: 1265.3, flux: 0.75, error: 0.04, tau_a: 0.29, n_a_v: 6e11, sigma_n_a_v: 1e11, in_window: true, saturated: false },
          ],
        },
      ],
      abs_system: {
        name: 'CGM_z0.2260_cos_halos_lstar',
        z_abs: 0.226,
        v_int_min_kms: -150,
        v_int_max_kms: 150,
        n_transitions: 1,
        n_ions: 1,
        n_detected: 1,
        n_saturated: 0,
        n_upper_limits: 0,
        ions: [
          {
            ion: 'O VI',
            ion_key: 'OVI',
            phase: 'high',
            ip_ev: 113.9,
            transitions_used: ['OVI 1031'],
            adopted_log_n: 14.18,
            sigma_log_n: 0.05,
            measurement_flag: 'detected',
            doublet_ratio: null,
            hidden_saturation_warning: false,
            v_centroid_kms: -4.2,
            dv90_kms: 98.5,
          },
        ],
        ionic_ratios: [],
        median_v_centroid_kms: -4.2,
        max_dv90_kms: 98.5,
      },
      catalog_matches: [
        {
          id: 'OVI 1031',
          ion: 'O VI',
          ion_key: 'OVI',
          lambda_rest_a: 1031.9261,
          f_osc: 0.1325,
          gamma_s_inv: 4.17e8,
          ip_ev: 113.9,
          phase: 'high',
          source: 'Morton 2003',
          doublet_partner: 'OVI 1037',
        },
      ],
      presets: [
        {
          id: 'cos_halos_lstar',
          name: 'COS-Halos L* Multi-Phase CGM',
          summary: '',
          request: defaultLinetoolsRequest(),
        },
      ],
      run_linetools_py: 'print("ok")',
      bibtex: '@software{Prochaska2017linetools}',
    };

    assert.equal(LINETOOLS_CSV_HEADERS.length, 11);
    assert.equal(buildLinetoolsCsvRows(mockResult)[0].length, 11);

    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const moveTos: Array<[number, number]> = [];
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function () {
        return {
          setTransform() {},
          clearRect() {},
          fillRect() {},
          strokeRect() {},
          beginPath() {},
          moveTo(x: number, y: number) { moveTos.push([x, y]); },
          lineTo() {},
          closePath() {},
          stroke() {},
          fill() {},
          setLineDash() {},
          fillText() {},
          save() {},
          restore() {},
          translate() {},
          rotate() {},
        } as unknown as CanvasRenderingContext2D;
      } as unknown as typeof HTMLCanvasElement.prototype.getContext;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/toolkits/linetools/status')) {
          return new Response(
            JSON.stringify({
              toolkit_id: 'linetools',
              native_available: true,
              native_engine: 'HaloSight Analytical Preview',
              python_bridge_available: false,
              linetools_version: null,
              astropy_version: null,
              install_command: 'uv sync',
              probe_note: 'Analytical Preview active',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/linetools/run')) {
          return new Response(JSON.stringify(mockResult), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ groups: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new LinetoolsToolkitModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 25));

        // 1. Edit sidebar z_abs input, switch tab via ArrowRight -> focus stays on aodm tab & edit preserved
        const zInput = document.querySelector<HTMLInputElement>('#lt-zabs');
        assert.ok(zInput);
        zInput.value = '0.777';

        const stackTab = document.querySelector<HTMLButtonElement>('#lt-tab-stack');
        const aodmTab = document.querySelector<HTMLButtonElement>('#lt-tab-aodm');
        assert.ok(stackTab && aodmTab);
        assert.equal(stackTab.getAttribute('tabindex'), '0');
        assert.equal(aodmTab.getAttribute('tabindex'), '-1');

        stackTab.focus();
        stackTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        assert.equal(document.activeElement, aodmTab, 'ArrowRight must keep focus on newly selected tab');
        assert.equal(aodmTab.getAttribute('aria-selected'), 'true');
        assert.equal(document.querySelector('.lt-tk-panel')?.getAttribute('role'), 'tabpanel');
        assert.equal(document.querySelector<HTMLInputElement>('#lt-zabs')?.value, '0.777');

        // 2. drawAodmCurves breaks path across n_a_v <= 0 noise gap (two separate moveTo segments for the curve)
        const aodmCanvas = document.querySelector<HTMLCanvasElement>('#lt-aodm-canvas');
        assert.ok(aodmCanvas);
        aodmCanvas.getBoundingClientRect = () =>
          ({
            width: 420,
            height: 260,
            top: 0,
            left: 0,
            bottom: 260,
            right: 420,
            x: 0,
            y: 0,
            toJSON() {
              return {};
            },
          }) as DOMRect;
        moveTos.length = 0;
        (modal as unknown as { drawAodmCurves: (c: HTMLCanvasElement, r: LinetoolsToolkitResult) => void }).drawAodmCurves(
          aodmCanvas,
          mockResult,
        );
        assert.ok(moveTos.length >= 2, `expected >= 2 moveTo segments across n_a_v <= 0 gap, got ${moveTos.length}`);

        // 3. Badge updates to Upstream and reverts cleanly to Analytical Preview
        (modal as unknown as { syncEngineBadge: (m: 'upstream' | 'analytical_preview', l: string) => void }).syncEngineBadge(
          'upstream',
          'Upstream (linetools + specutils)',
        );
        const badge = document.querySelector<HTMLElement>('[data-lt-engine-badge]');
        assert.equal(badge?.textContent, 'Upstream (linetools + specutils)');
        (modal as unknown as { syncEngineBadge: (m: 'upstream' | 'analytical_preview', l: string) => void }).syncEngineBadge(
          'analytical_preview',
          'Analytical Preview',
        );
        assert.equal(badge?.textContent, 'Analytical Preview');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getContext = origGetCtx;
      }
    });
  });
});
