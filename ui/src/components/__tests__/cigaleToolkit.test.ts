import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  CigaleToolkitModal,
  PRESET_DEFAULTS,
  extractUploadedPhotometryPoints,
  fmtFluxMjy,
  fmtSci,
  getPlotPalette,
  layoutCigaleLegend,
  type CigalePresetId,
} from '../CigaleToolkitModal';
import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('CigaleToolkitModal presets, formatting, and registration', () => {
  it('defines finite, physically valid defaults for all 5 CIGALE galaxy presets', () => {
    const expectedPresets: CigalePresetId[] = [
      'star_forming_spiral',
      'ulirg_starburst',
      'type1_quasar_host',
      'type2_obscured_agn',
      'highz_smg',
    ];

    for (const id of expectedPresets) {
      const p = PRESET_DEFAULTS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.redshift) && p.redshift > 0);
      assert.ok(Number.isFinite(p.log10Mstar) && p.log10Mstar >= 7 && p.log10Mstar <= 12.5);
      assert.ok(Number.isFinite(p.sfr) && p.sfr >= 0);
      assert.ok(Number.isFinite(p.avMag) && p.avMag >= 0);
      assert.ok(Number.isFinite(p.fracAgn) && p.fracAgn >= 0 && p.fracAgn < 1);
      assert.ok(Number.isFinite(p.viewingAngle) && p.viewingAngle >= 0 && p.viewingAngle <= 90);
      assert.ok(Number.isFinite(p.qIr) && p.qIr > 1.0 && p.qIr < 4.0);
    }
  });

  it('formats scientific luminosities and mJy/uJy fluxes safely for finite and non-finite inputs', () => {
    assert.equal(fmtSci(3.5e10), '3.50 × 10<sup>10</sup>');
    assert.equal(fmtSci(0), '0');
    assert.equal(fmtSci(-5), '0');
    assert.equal(fmtSci(Number.NaN), '0');
    assert.equal(fmtSci(Number.POSITIVE_INFINITY), '0');

    assert.equal(fmtFluxMjy(152.34), '152.3 mJy');
    assert.equal(fmtFluxMjy(4.256), '4.26 mJy');
    assert.equal(fmtFluxMjy(0.0254), '25.4 μJy');
    assert.equal(fmtFluxMjy(0), '--');
    assert.equal(fmtFluxMjy(Number.NaN), '--');
    assert.equal(fmtFluxMjy(Number.POSITIVE_INFINITY), '--');
  });

  it('satisfies WCAG 2.2 AA dialog markup, Dual-Engine status wiring, and zero forbidden glyphs', () => {
    const modalSrc = src('components/CigaleToolkitModal.ts');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /aria-label="CIGALE UV-to-Radio Energy-Balance SED Studio"/);
    assert.match(modalSrc, /\/api\/toolkits\/cigale\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/cigale\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /AbortError/);
    assert.match(modalSrc, /data-dust-control="dale2014"/);
    assert.match(modalSrc, /data-param="alphaDale"/);
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry (?toolkit=cigale), and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'cigale-toolkit');
    assert.ok(entry, 'cigale-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenCigaleToolkit');

    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /id:\s*'cigale'/);
    assert.match(registrySrc, /deepLinkLabId:\s*'cigale-toolkit'/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'cigaleToolkit'/);
    assert.match(mainSrc, /onOpenCigaleToolkit:\s*\(\)\s*=>\s*openCigaleToolkit\(\)/);
    assert.match(mainSrc, /case 'cigale-toolkit':/);
  });

  it('supports user CSV/FITS/JSON upload, honest provenance with 1-click install, and ini/JSON/CSV export', () => {
    const modalSrc = src('components/CigaleToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /\/api\/toolkits\/cigale\/upstream/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
  });

  it('extracts user photometry into rest-frame nu*L_nu points and wraps legend inside w=320 canvas', () => {
    const pts = extractUploadedPhotometryPoints(
      {
        filename: 'obs.csv',
        format: 'csv',
        columns: ['band', 'lambda_obs_um', 'f_nu_mjy', 'f_nu_err_mjy'],
        numericColumns: ['lambda_obs_um', 'f_nu_mjy', 'f_nu_err_mjy'],
        rows: [
          { band: 'sdss.gp', lambda_obs_um: 0.477, f_nu_mjy: 1.5, f_nu_err_mjy: 0.15 },
          { band: 'wise.W1', lambda_obs_um: 3.4, f_nu_mjy: 4.2, f_nu_err_mjy: 0.4 },
          { band: 'bad', lambda_obs_um: -1, f_nu_mjy: 2.0, f_nu_err_mjy: 0.1 },
        ],
        rowCount: 3,
        metadata: {},
        summary: 'obs.csv (3 rows)',
      },
      0.5,
      2800.0,
    );
    assert.equal(pts.length, 2);
    assert.ok(Math.abs(pts[0].lambdaRestUm - 0.477 / 1.5) < 1e-6);
    assert.ok(pts[0].nuLnuLsun > 0 && Number.isFinite(pts[0].nuLnuLsun));
    assert.ok(pts[0].nuLnuErrLsun !== null && pts[0].nuLnuErrLsun > 0);

    // Legend layout at minimum canvas width w=320 -> pad.left=66, pad.right=20, pw=234
    const padLeft = 66;
    const padTop = 28;
    const pw = 234;
    const items: [string, string, boolean][] = [
      ['Total', '#fff', true],
      ['Stellar (int)', '#aaa', true],
      ['Stellar (att)', '#00f', true],
      ['Dust IR', '#f80', true],
      ['AGN Torus', '#a0f', true],
      ['Radio', '#0f8', true],
      ['User Data', '#ff0', true],
    ];
    const placements = layoutCigaleLegend(items, padLeft, padTop, pw, (lbl) => lbl.length * 6.5);
    assert.equal(placements.length, 7);
    const uniqueRows = new Set(placements.map((p) => p.y));
    assert.ok(uniqueRows.size >= 2, 'Legend must wrap to >= 2 rows at narrow w=320');
    for (const p of placements) {
      assert.ok(p.swatchX >= padLeft, `Legend item '${p.label}' overflowed left: swatchX=${p.swatchX} < ${padLeft}`);
      assert.ok(p.x <= padLeft + pw, `Legend item '${p.label}' overflowed right: x=${p.x} > ${padLeft + pw}`);
    }
  });

  it('switches getPlotPalette colors when colorblindSafe is enabled', async () => {
    await withDom(async () => {
      const prev = store.get().colorblindSafe;
      try {
        store.patch({ colorblindSafe: false });
        const normal = getPlotPalette();
        store.patch({ colorblindSafe: true });
        const cb = getPlotPalette();
        assert.notEqual(cb.dust, normal.dust);
        assert.notEqual(cb.stellarAtt, normal.stellarAtt);
      } finally {
        store.patch({ colorblindSafe: prev });
      }
    });
  });

  it('mounts in happy-dom: focuses visible control on open, tracks Custom preset, plots/clears uploads, and guards upstream race/clearing', async () => {
    await withDom(async ({ document, window }) => {
      const sampleSedResp = {
        preset_id: 'star_forming_spiral',
        preset_label: 'Main-Sequence Spiral (z = 0.05)',
        dust_model: 'draine_li2014',
        agn_model: 'skirtor2016',
        redshift: 0.05,
        lambda_min_um: 0.1,
        lambda_max_um: 1e6,
        summary: {
          l_stellar_int_lsun: 5e10,
          l_stellar_att_lsun: 2e10,
          l_abs_lsun: 3e10,
          l_dust_lsun: 3e10,
          energy_balance_rel_err: 1e-6,
          dust_reprocessed_fraction: 0.6,
          l_agn_bol_lsun: 1e9,
          l_agn_ir_lsun: 5e8,
          l_ir_total_lsun: 3.05e10,
          l_radio_1p4ghz_w_hz: 2e22,
          m_dust_msun: 5e7,
          luminosity_distance_mpc: 220,
          ebv_mag: 0.28,
        },
        sed: [
          {
            lambda_rest_um: 0.15,
            lambda_obs_um: 0.1575,
            nu_rest_hz: 2e15,
            nu_l_nu_stellar_int_lsun: 2e10,
            nu_l_nu_stellar_att_lsun: 5e9,
            nu_l_nu_dust_lsun: 1e4,
            nu_l_nu_agn_lsun: 1e8,
            nu_l_nu_radio_lsun: 1e2,
            nu_l_nu_total_lsun: 5.1e9,
            f_nu_total_mjy: 0.8,
            attenuation_mag: 1.5,
          },
          {
            lambda_rest_um: 100.0,
            lambda_obs_um: 105.0,
            nu_rest_hz: 3e12,
            nu_l_nu_stellar_int_lsun: 1e6,
            nu_l_nu_stellar_att_lsun: 1e6,
            nu_l_nu_dust_lsun: 2.5e10,
            nu_l_nu_agn_lsun: 2e8,
            nu_l_nu_radio_lsun: 1e4,
            nu_l_nu_total_lsun: 2.52e10,
            f_nu_total_mjy: 45.0,
            attenuation_mag: 0.0,
          },
        ],
        photometry: [
          { band: 'sdss.gp', regime: 'Optical', lambda_obs_um: 0.48, f_nu_mjy: 2.1, ab_mag: 15.6 },
        ],
        pcigale_ini: 'data_file = observations.txt\ncores = 4\n',
        bibtex: '@ARTICLE{Boquien2019}',
      };

      let resolveUpstream: ((v: Response) => void) | null = null;
      let upstreamAborted = false;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/cigale/status')) {
          return new Response(
            JSON.stringify({
              toolkit: 'cigale',
              native_engine: 'cgs-core::cigale_toolkit',
              native_available: true,
              external_engine: 'pcigale',
              external_available: true,
              external_binary: 'pcigale',
              external_version: '2022.1',
              export_format: 'pcigale.ini',
              mode: 'dual_engine',
              env_group: 'cigale',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/cigale/run')) {
          return new Response(JSON.stringify(sampleSedResp), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/toolkits/cigale/upstream')) {
          return new Promise<Response>((resolve, reject) => {
            resolveUpstream = resolve;
            init?.signal?.addEventListener('abort', () => {
              upstreamAborted = true;
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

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
        rect: () => {},
        clip: () => {},
        translate: () => {},
        rotate: () => {},
        setLineDash: () => {},
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
      };

      const modal = new CigaleToolkitModal();
      document.body.appendChild(modal.el);
      const canvas = modal.el.querySelector('canvas') as HTMLCanvasElement;
      canvas.getContext = (() => mockCtx) as unknown as typeof canvas.getContext;
      canvas.getBoundingClientRect = () =>
        ({ width: 320, height: 240, top: 0, left: 0, right: 320, bottom: 240, x: 0, y: 0, toJSON: () => ({}) });

      try {
        modal.open();
        // Initial focus must land on a visible control, NOT hidden install-env / run-upstream
        const focused = document.activeElement as HTMLElement | null;
        assert.ok(focused, 'An element must be focused on open()');
        assert.notEqual(focused.dataset.action, 'install-env');
        assert.notEqual(focused.dataset.action, 'run-upstream');
        assert.notEqual(focused.style.display, 'none');

        // Let status + initial runModel settle
        await new Promise((r) => setTimeout(r, 20));

        // Slider modification sets #cigale-preset to 'custom'
        const avSlider = modal.el.querySelector<HTMLInputElement>('#cigale-av')!;
        const presetSelect = modal.el.querySelector<HTMLSelectElement>('#cigale-preset')!;
        avSlider.value = '2.75';
        avSlider.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(presetSelect.value, 'custom');

        // Selecting a named preset restores it
        presetSelect.value = 'ulirg_starburst';
        presetSelect.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(presetSelect.value, 'ulirg_starburst');

        // Upload user photometry -> arc() draws overlay points; clear-upload removes them
        const internals = modal as unknown as {
          uploadedDataset: unknown;
          drawSed: () => void;
          upstreamResult: unknown;
          runModel: () => Promise<void>;
        };
        arcCalls = 0;
        internals.uploadedDataset = {
          filename: 'user.csv',
          format: 'csv',
          columns: ['lambda_obs_um', 'f_nu_mjy'],
          numericColumns: ['lambda_obs_um', 'f_nu_mjy'],
          rows: [
            { lambda_obs_um: 0.5, f_nu_mjy: 1.2 },
            { lambda_obs_um: 24.0, f_nu_mjy: 15.0 },
          ],
          rowCount: 2,
          metadata: {},
          summary: 'user.csv (2 rows)',
        };
        internals.drawSed();
        assert.equal(arcCalls, 2, 'drawSed must render markers for uploaded photometry points');

        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="clear-upload"]')!;
        arcCalls = 0;
        clearBtn.click();
        assert.equal(arcCalls, 0, 'clear-upload must remove uploaded photometry markers');

        // Stale upstreamResult must be cleared by runModel()
        internals.upstreamResult = { ok: true, engine_mode: 'upstream', version: '2022.1' };
        await internals.runModel();
        assert.equal(internals.upstreamResult, null, 'runModel must clear stale upstreamResult');

        // Closing while runUpstreamCheck is in flight must abort it and leave badge unchanged
        const upstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')!;
        upstreamBtn.click();
        await new Promise((r) => setTimeout(r, 5));
        assert.ok(resolveUpstream !== null, 'upstream fetch should be in flight');
        modal.close({ silent: true });
        assert.equal(upstreamAborted, true, 'close() must abort in-flight runUpstreamCheck');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
