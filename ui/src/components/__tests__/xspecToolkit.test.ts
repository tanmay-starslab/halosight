import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  XspecToolkitModal,
  XSPEC_BINARY_INSTALL_CMD,
  rebinSpectrumToCanonicalGrid,
} from '../XspecToolkitModal';
import { withDom } from '../../test/domHarness';
import { generateCanonicalDeckPreview, getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function makeMockXspecResponse(overrides: Record<string, unknown> = {}) {
  const bins = Array.from({ length: 40 }, (_, i) => {
    const e = 0.3 * Math.pow(10.0 / 0.3, (i + 0.5) / 40);
    return {
      energy_kev: e,
      d_energy_kev: e * 0.09,
      arf_cm2: 900,
      transmission: 0.9,
      observed_rate: 0.5 / e,
      observed_err: 0.05 / e,
      model_rate: 0.5 / e,
      apec_rate: 0.1 / e,
      powerlaw_rate: 0.4 / e,
      diskbb_rate: 0.0,
      ratio: i === 0 ? 2.0 : i === 1 ? 0.2 : 1.0,
      ratio_err: 0.1,
      delta_chi: 0.0,
    };
  });
  return {
    preset: 'seyfert_agn',
    preset_name: 'Seyfert 1 AGN',
    instrument: 'xmm_epic',
    instrument_name: 'XMM-Newton EPIC-pn',
    statistic: 'cstat',
    exposure_ks: 50,
    energy_min_kev: 0.3,
    energy_max_kev: 10.0,
    input_params: {
      nh_1e22: 0.08,
      apec_kt_kev: 0.85,
      apec_z_solar: 0.6,
      apec_norm: 0.004,
      pl_gamma: 1.85,
      pl_norm: 0.012,
      diskbb_tin_kev: 0.25,
      diskbb_norm: 0.0,
    },
    fitted_params: {
      nh_1e22: 0.08,
      apec_kt_kev: 0.85,
      apec_z_solar: 0.6,
      apec_norm: 0.004,
      pl_gamma: 1.85,
      pl_norm: 0.012,
      diskbb_tin_kev: 0.25,
      diskbb_norm: 0.0,
    },
    fit_stats: {
      c_stat: 42.1,
      c_stat_reduced: 1.24,
      chi2: 40.5,
      chi2_reduced: 1.19,
      dof: 34,
      n_free_params: 6,
      total_counts: 12000,
      fit_iterations: 85,
      converged: true,
    },
    fluxes: {
      unabsorbed_05_2_cgs: 1.2e-11,
      unabsorbed_2_10_cgs: 2.3e-11,
      unabsorbed_03_10_cgs: 3.9e-11,
      absorbed_05_2_cgs: 1.0e-11,
      absorbed_2_10_cgs: 2.2e-11,
    },
    spectrum: bins,
    xspec_xcm: 'abund angr\nxsect bcmc\nmodel phabs*(apec + powerlaw)\nfit 100',
    sherpa_py: 'from sherpa.astro import ui\nui.fit(1)',
    bibtex_refs: [
      {
        key: 'Arnaud1996ASPC..101...17A',
        citation: 'Arnaud (1996)',
        bibtex: '@INPROCEEDINGS{Arnaud1996ASPC..101...17A, year = 1996}',
      },
    ],
    elapsed_ms: 4.2,
    ...overrides,
  };
}

describe('XspecToolkitModal invariants and Dual-Engine wiring', () => {
  const modalSrc = src('components/XspecToolkitModal.ts');
  const mainSrc = src('main.ts');

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry, and main.ts deep-link / pop-out wiring', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'xspec-toolkit');
    assert.ok(entry, 'xspec-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenXspecToolkit');
    assert.equal(entry.category, 'high-energy');

    const spec = getToolkitById('xspec');
    assert.ok(spec, 'xspec entry missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'xspec-toolkit');
    assert.equal(spec.supportsPopout, true);
    assert.equal(spec.installCmd, XSPEC_BINARY_INSTALL_CMD);
    assert.equal(normalizeToolkitId('sherpa'), 'xspec');
    assert.equal(normalizeToolkitId('xspec-toolkit'), 'xspec');
    assert.equal(parseToolkitFromSearch('?toolkit=xspec'), 'xspec');
    assert.equal(parseToolkitFromSearch('?toolkit=sherpa'), 'xspec');

    const preview = generateCanonicalDeckPreview(spec, { objectName: 'NGC-4151', redshift: 0.0033 });
    assert.ok(preview.includes('xspec_fit.xcm'));
    assert.ok(preview.includes('NGC-4151'));
    assert.ok(preview.includes('abund angr'));
    assert.ok(preview.includes('xsect bcmc'));

    assert.match(mainSrc, /createLazyModal\(\s*'xspecToolkit'/);
    assert.match(mainSrc, /onOpenXspecToolkit:\s*\(\)\s*=>\s*openXspecToolkit\(\)/);
    assert.match(mainSrc, /case 'xspec-toolkit':[\s\S]*openXspecToolkit\(\)/);
  });

  it('wires both /api/toolkits/xspec/run and Dual-Engine /api/toolkits/xspec/status endpoints without broken upstream/install calls', () => {
    assert.ok(modalSrc.includes('/api/toolkits/xspec/run'), 'Missing POST /api/toolkits/xspec/run call');
    assert.ok(modalSrc.includes('/api/toolkits/xspec/status'), 'Missing GET /api/toolkits/xspec/status call');
    assert.ok(!modalSrc.includes('/api/upstream/run'), 'Must not issue invalid 422 POST /api/upstream/run');
    assert.ok(!modalSrc.includes('triggerToolkitEnvInstall'), 'Must not issue 400 POST /api/backends/install for binary xspec');
    assert.ok(modalSrc.includes('xspec_fit.xcm'), 'Missing xspec_fit.xcm export tab');
    assert.ok(modalSrc.includes('run_sherpa.py'), 'Missing run_sherpa.py export tab');
  });

  it('uses AbortController, request generation guard, close/destroy abort, and input sync on selector change', () => {
    assert.ok(modalSrc.includes('new AbortController()'), 'Missing AbortController for in-flight fetch cancellation');
    assert.ok(modalSrc.includes('requestGen'), 'Missing monotonic request generation guard');
    assert.ok(modalSrc.includes('this.runAbortController?.abort()'), 'Missing runAbortController abort');
    assert.ok(modalSrc.includes('this.bridgeAbortController?.abort()'), 'Missing bridgeAbortController abort');
    assert.ok(!modalSrc.includes('if (this.loading) return;'), 'Stale loading early-return drop must be removed');
    assert.match(
      modalSrc,
      /instSel\?\.addEventListener\('change',\s*\(\)\s*=>\s*\{[\s\S]*?this\.readInputsIntoState\(\)/,
      'instSel change handler must sync edited inputs before rerunning',
    );
    assert.match(
      modalSrc,
      /statSel\?\.addEventListener\('change',\s*\(\)\s*=>\s*\{[\s\S]*?this\.readInputsIntoState\(\)/,
      'statSel change handler must sync edited inputs before rerunning',
    );
  });

  it('enforces WCAG 2.2 AA semantics, keyboard navigation, light theme, and finite-safe formatting', () => {
    assert.ok(modalSrc.includes('role="dialog"'), 'Missing dialog role');
    assert.ok(modalSrc.includes('aria-modal="true"'), 'Missing aria-modal="true"');
    assert.ok(modalSrc.includes('role="tablist"'), 'Missing script export tablist role');
    assert.ok(modalSrc.includes('role="tabpanel"'), 'Missing script export tabpanel role');
    assert.ok(modalSrc.includes('aria-controls="xspec-script-panel"'), 'Missing aria-controls on script tabs');
    assert.ok(modalSrc.includes('aria-live="polite"'), 'Missing polite live status region');
    assert.ok(modalSrc.includes(':focus-visible'), 'Missing :focus-visible outline styles');
    assert.ok(modalSrc.includes('ArrowRight') && modalSrc.includes('ArrowLeft'), 'Missing keyboard tab navigation');
    assert.ok(modalSrc.includes("[data-theme='light']"), 'Missing light theme contrast styles');
    assert.ok(modalSrc.includes('safeFixed') && modalSrc.includes('safeExp'), 'Must use finite-safe formatters');
  });

  it('contains zero dot separators and zero raw LaTeX in canvas fillText()', () => {
    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 found');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 found');
    const fillTextCalls = Array.from(modalSrc.matchAll(/\.fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls for axes/legend');
    for (const arg of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(arg), `Raw LaTeX found in canvas fillText(): ${arg}`);
    }
  });
});

describe('rebinSpectrumToCanonicalGrid (Finding 2)', () => {
  it('rebinning preserves energy coordinates on linear, descending, sub-range, and >300-row spectra', () => {
    // 1. >300-row (512-channel) PHA spectrum spanning 0.3..10.0 keV with linear energy ramp rate = energy
    const xs512 = Array.from({ length: 512 }, (_, i) => 0.3 + (9.7 * i) / 511);
    const ys512 = xs512.map((e) => e * 2.0);
    const binned512 = rebinSpectrumToCanonicalGrid(xs512, ys512);
    assert.ok(binned512, '512-row spectrum must rebin cleanly');
    assert.equal(binned512.length, 300, 'Should cap at 300 canonical log bins without truncating high energies');
    // Highest bin (~9.9 keV) must reflect ~2*9.9 = ~19.8, not truncated around 6 keV!
    assert.ok(
      binned512[binned512.length - 1] > 18.0,
      `High-energy bin should preserve ~19.8 rate, got ${binned512[binned512.length - 1]}`,
    );

    // 2. Descending energy order must produce identical result to ascending
    const binnedDesc = rebinSpectrumToCanonicalGrid([...xs512].reverse(), [...ys512].reverse());
    assert.deepEqual(binnedDesc, binned512);

    // 3. Sub-range spectrum (1.0..5.0 keV) must be zero outside [1.0, 5.0] and positive inside
    const xsSub = Array.from({ length: 50 }, (_, i) => 1.0 + (4.0 * i) / 49);
    const ysSub = xsSub.map(() => 3.5);
    const binnedSub = rebinSpectrumToCanonicalGrid(xsSub, ysSub);
    assert.ok(binnedSub);
    assert.equal(binnedSub[0], 0, 'Below 1.0 keV must be 0');
    assert.equal(binnedSub[binnedSub.length - 1], 0, 'Above 5.0 keV must be 0');
    assert.ok(binnedSub.some((v) => Math.abs(v - 3.5) < 1e-6), 'Inside [1, 5] keV must preserve rate');

    // 4. Short (<10) or out-of-band spectra return null
    assert.equal(rebinSpectrumToCanonicalGrid([1, 2, 3], [1, 1, 1]), null);
    assert.equal(
      rebinSpectrumToCanonicalGrid(
        Array.from({ length: 20 }, (_, i) => 20 + i),
        Array.from({ length: 20 }, () => 1.0),
      ),
      null,
    );
  });
});

describe('XspecToolkitModal happy-dom runtime behavior', () => {
  it('enforces tablist/tabpanel ARIA, input max="10", honest install/upstream gating, KPI 5 per component, CSV ratio_err, upload clearing, and narrow-canvas legend bounds', async () => {
    await withDom(async ({ document, window }) => {
      const fetchCalls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
      let nextResp = makeMockXspecResponse();

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        fetchCalls.push({ url, method, body });
        if (url.includes('/api/toolkits/xspec/status')) {
          return new Response(
            JSON.stringify({
              native_engine: 'cgs-core::xspec_toolkit',
              native_available: true,
              xspec_available: false,
              sherpa_available: false,
              sherpa_version: null,
              active_mode: 'native_rust',
              export_formats: ['xspec_fit.xcm', 'run_sherpa.py', 'xspec_sherpa_refs.bib'],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(nextResp), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      // Capture Blob downloads for CSV verification
      const capturedBlobs: Array<{ text: string }> = [];
      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;
      URL.createObjectURL = ((blob: Blob) => {
        void blob.text().then((text) => capturedBlobs.push({ text }));
        return 'blob:mock-xspec-csv';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open XSPEC';
        document.body.appendChild(opener);
        opener.focus();

        const modal = new XspecToolkitModal();

        // Input bound parity with Rust (max="10")
        assert.equal(modal.el.querySelector<HTMLInputElement>('#xspec-plnorm')?.max, '10');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#xspec-apecnorm')?.max, '10');

        // Tablist / tabpanel ARIA attributes & keyboard focusability
        const tabXcm = modal.el.querySelector<HTMLButtonElement>('[data-xspec-tab="xcm"]')!;
        const tabSherpa = modal.el.querySelector<HTMLButtonElement>('[data-xspec-tab="sherpa"]')!;
        const codePanel = modal.el.querySelector<HTMLPreElement>('[data-xspec-code]')!;
        assert.equal(tabXcm.id, 'xspec-tab-xcm');
        assert.equal(tabXcm.getAttribute('aria-controls'), 'xspec-script-panel');
        assert.equal(codePanel.id, 'xspec-script-panel');
        assert.equal(codePanel.getAttribute('role'), 'tabpanel');
        assert.equal(codePanel.getAttribute('aria-labelledby'), 'xspec-tab-xcm');
        assert.equal(codePanel.getAttribute('tabindex'), '0');

        modal.open();
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        await new Promise((r) => setTimeout(r, 25));

        // Keyboard ArrowRight switches tab and updates aria-labelledby on tabpanel
        tabXcm.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as unknown as Event);
        assert.equal(tabSherpa.getAttribute('aria-selected'), 'true');
        assert.equal(codePanel.getAttribute('aria-labelledby'), 'xspec-tab-sherpa');

        // Clicking Install XSPEC must NOT call POST /api/backends/install or /api/upstream/run
        const installBtn = modal.el.querySelector<HTMLButtonElement>('[data-xspec-install]')!;
        installBtn.click();
        await new Promise((r) => setTimeout(r, 10));
        assert.ok(
          !fetchCalls.some((c) => c.url.includes('/api/backends/install')),
          'Must not call POST /api/backends/install for binary xspec',
        );
        assert.ok(
          !fetchCalls.some((c) => c.url.includes('/api/upstream/run')),
          'Must not call invalid POST /api/upstream/run',
        );

        // Upstream button stays hidden/disabled
        const upstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-xspec-upstream]')!;
        assert.equal(upstreamBtn.style.display, 'none');
        assert.equal(upstreamBtn.disabled, true);

        // Export CSV includes ratio_err column
        modal.el.querySelector<HTMLButtonElement>('[data-xspec-export-csv]')!.click();
        await new Promise((r) => setTimeout(r, 15));
        assert.ok(capturedBlobs.length > 0, 'Expected CSV blob download');
        const headerLine = capturedBlobs[0].text.split(/\r?\n/)[0];
        assert.ok(headerLine.includes('ratio,ratio_err,delta_chi'), `CSV header missing ratio_err: ${headerLine}`);
        assert.ok(headerLine.includes('synthetic_rate,synthetic_err') && !headerLine.includes('observed'), headerLine);
        const note = modal.el.querySelector<HTMLElement>('[data-xspec-data-note]')!;
        assert.deepEqual([note.hidden, note.textContent], [false, 'Synthetic spectrum, not observed.']);

        // Preset switch to galaxy_cluster updates KPI 5 to show Fitted kT / N_H
        nextResp = makeMockXspecResponse({
          preset: 'galaxy_cluster',
          fitted_params: {
            nh_1e22: 0.14,
            apec_kt_kev: 5.5,
            apec_z_solar: 0.55,
            apec_norm: 0.045,
            pl_gamma: 1.8,
            pl_norm: 0.0,
            diskbb_tin_kev: 0.5,
            diskbb_norm: 0.0,
          },
        });
        const presetSel = modal.el.querySelector<HTMLSelectElement>('#xspec-preset')!;
        presetSel.value = 'galaxy_cluster';
        presetSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 25));
        const kpisText = modal.el.querySelector('[data-xspec-kpis]')?.textContent ?? '';
        assert.ok(kpisText.includes('Fitted kT'), `Expected Fitted kT KPI for galaxy_cluster, got: ${kpisText}`);
        assert.ok(kpisText.includes('5.50 / 0.14'), `Expected 5.50 / 0.14 in KPI 5, got: ${kpisText}`);

        // Narrow canvas drawPlot() keeps legend inside [padL, padL + plotW] and lists only active components + the data
        const canvas = modal.el.querySelector<HTMLCanvasElement>('[data-xspec-canvas]')!;
        const drawnTexts: Array<{ text: string; x: number; y: number }> = [];
        const mockCtx = {
          setTransform: () => {},
          fillRect: () => {},
          strokeRect: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          closePath: () => {},
          stroke: () => {},
          fill: () => {},
          setLineDash: () => {},
          save: () => {},
          restore: () => {},
          translate: () => {},
          rotate: () => {},
          measureText: (t: string) => ({ width: t.length * 6 }),
          fillText: (text: string, x: number, y: number) => {
            drawnTexts.push({ text, x, y });
          },
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          font: '',
          textAlign: 'left',
        };
        (canvas as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
          ({ width: 220, height: 220, top: 0, left: 0, right: 220, bottom: 220, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
        (canvas as unknown as { getContext: () => unknown }).getContext = () => mockCtx;

        // Trigger resize to call drawPlot() on narrow 220px canvas (plotW = 142 < 235)
        window.dispatchEvent(new window.Event('resize'));
        const legendLabels = drawnTexts.filter((d) =>
          ['Synthetic data', 'Total', 'apec', 'powerlaw', 'diskbb'].includes(d.text),
        );
        assert.ok(legendLabels.some((d) => d.text === 'Synthetic data') && !drawnTexts.some((d) => d.text === 'Observed'), 'Legend must not call synthetic data observed');
        assert.ok(legendLabels.some((d) => d.text === 'Total'), 'Legend must include Total');
        assert.ok(legendLabels.some((d) => d.text === 'apec'), 'Legend must include active apec');
        assert.ok(!legendLabels.some((d) => d.text === 'powerlaw'), 'Legend must omit inactive powerlaw');
        assert.ok(!legendLabels.some((d) => d.text === 'diskbb'), 'Legend must omit inactive diskbb');
        for (const item of legendLabels) {
          assert.ok(item.x >= 62, `Legend item "${item.text}" overflowed left of padL=62 at x=${item.x}`);
        }

        // Valid CSV upload followed by invalid/HDF5 upload must clear observed_counts_per_s_kev
        const csvLines = ['energy_kev,observed_rate'];
        for (let i = 0; i < 45; i += 1) {
          const e = 0.3 + (9.7 * i) / 44;
          csvLines.push(`${e.toFixed(4)},${(1.0 / e).toFixed(4)}`);
        }
        const csvFile = new window.File([csvLines.join('\n')], 'spectrum.csv', { type: 'text/csv' });
        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-xspec-file]')!;
        Object.defineProperty(fileInput, 'files', { value: [csvFile], configurable: true });
        fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        await new Promise((r) => setTimeout(r, 30));
        const uploadRunCall = fetchCalls.filter((c) => c.url.includes('/api/toolkits/xspec/run')).pop();
        assert.ok(Array.isArray(uploadRunCall?.body?.observed_counts_per_s_kev), 'Valid CSV must send observed_counts_per_s_kev');
        assert.equal(note.hidden, true);
        assert.ok(drawnTexts.some((d) => d.text === 'Observed'), 'Legend must call the uploaded data observed');

        // Now upload an HDF5 file (yields 0 tabular rows) — must clear previous observed spectrum!
        const h5File = new window.File([new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a])], 'empty.h5', {
          type: 'application/octet-stream',
        });
        Object.defineProperty(fileInput, 'files', { value: [h5File], configurable: true });
        fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        await new Promise((r) => setTimeout(r, 30));
        const afterH5Call = fetchCalls.filter((c) => c.url.includes('/api/toolkits/xspec/run')).pop();
        assert.equal(
          afterH5Call?.body?.observed_counts_per_s_kev,
          undefined,
          'Invalid/HDF5 upload must clear previous observed_counts_per_s_kev',
        );
        assert.equal(note.hidden, false);
        assert.equal(note.textContent, 'No usable (energy, rate) spectrum in empty.h5. Synthetic spectrum, not observed.');

        modal.close();
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
      }
    });
  });
});
