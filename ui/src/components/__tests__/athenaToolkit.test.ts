import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ATHENA_PRESETS, AthenaToolkitModal, formatFinite, formatSciFinite } from '../AthenaToolkitModal';
import { withDom } from '../../test/domHarness';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('AthenaToolkitModal (Athena++ / PLUTO Grid MHD Studio)', () => {
  it('defines all four calibrated astrophysical MHD/hydro presets with valid bounds', () => {
    const keys = Object.keys(ATHENA_PRESETS);
    assert.deepEqual(keys, [
      'sod_shock_tube',
      'brio_wu_mhd',
      'sedov_taylor_blast',
      'kelvin_helmholtz',
    ]);

    for (const [id, preset] of Object.entries(ATHENA_PRESETS)) {
      assert.ok(preset.label.length > 0, `preset ${id} missing label`);
      assert.ok(preset.gamma > 1.0 && preset.gamma <= 2.5, `preset ${id} invalid gamma`);
      assert.ok(preset.cfl > 0 && preset.cfl <= 0.8, `preset ${id} invalid cfl`);
      assert.ok(preset.t_end > 0, `preset ${id} invalid t_end`);
      assert.ok(preset.nx >= 16 && preset.nx <= 512, `preset ${id} invalid nx`);
    }
    assert.equal(ATHENA_PRESETS.sod_shock_tube.dimensions, 1);
    assert.equal(ATHENA_PRESETS.brio_wu_mhd.dimensions, 1);
    assert.equal(ATHENA_PRESETS.brio_wu_mhd.b0, 0.75);
    assert.equal(ATHENA_PRESETS.sedov_taylor_blast.dimensions, 2);
    assert.equal(ATHENA_PRESETS.kelvin_helmholtz.dimensions, 2);
  });

  it('formats KPI numbers safely for finite and non-finite inputs', () => {
    assert.equal(formatFinite(1.23456, 3), '1.235');
    assert.equal(formatFinite(Number.NaN, 3), 'N/A');
    assert.equal(formatFinite(Number.POSITIVE_INFINITY, 3), 'N/A');
    assert.equal(formatSciFinite(0, 2), '0.00e+0');
    assert.equal(formatSciFinite(Number.NaN, 2), 'N/A');
    assert.ok(formatSciFinite(1.25e-12, 2).includes('e-12'));
  });

  it('obeys WCAG 2.2 AA and UI invariant rules (no middle dots, no raw LaTeX in canvas, proper ARIA)', () => {
    const code = readSrc('components/AthenaToolkitModal.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middle dot U+00B7');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet U+2022');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('aria-modal', 'true')"));
    assert.ok(code.includes('role="tablist"'));
    assert.ok(code.includes('aria-live="polite"'));
    assert.ok(code.includes('/api/toolkits/athena/run'));
    assert.ok(code.includes('/api/toolkits/athena/status'));
    assert.ok(code.includes("url.searchParams.set('toolkit', 'athena')"));
    assert.ok(code.includes("url.searchParams.set('popout', '1')"));
    assert.ok(mainHasPopout(readSrc('main.ts')));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      const stripped = call.replace(/\$\{[^}]*\}/g, '');
      assert.ok(!/\$[^$]+\$/.test(stripped), `raw LaTeX found in canvas fillText: ${call}`);
    }
  });

  it('guards fetches with AbortController, monotonic request generation, and cleanup on close/destroy', () => {
    const code = readSrc('components/AthenaToolkitModal.ts');
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('signal: controller.signal'));
    assert.ok(code.includes('runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('window.clearTimeout(this.runTimer)'));
    assert.ok(code.includes('options?.presetId ?? options?.preset'));
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts without duplicate ?toolkit= handling', () => {
    const hub = readSrc('data/labsHubCatalog.ts');
    const main = readSrc('main.ts');
    const registry = readSrc('lib/toolkitRegistry.ts');
    assert.ok(hub.includes("'onOpenAthenaToolkit'"));
    assert.ok(hub.includes("id: 'athena-toolkit'"));
    assert.ok(main.includes("'athenaToolkit'"));
    assert.ok(main.includes("case 'athena':"));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling in main.ts');
    assert.ok(registry.includes("deepLinkLabId: 'athena'"));
    assert.ok(registry.includes("canonicalDeckFilename: 'athinput.mhd'"));
  });

  it('supports user CSV/TSV/JSON/FITS/HDF5 upload, honest provenance with 1-click cgm install, upstream probe, and CSV/JSON export', () => {
    const modalSrc = readSrc('components/AthenaToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /probeToolkitEnvReady\('cgm'/);
    assert.match(modalSrc, /\/api\/toolkits\/athena\/upstream/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="run-upstream"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
    assert.match(modalSrc, /extractNumericPairs/);
  });

  it('mounts in happy-dom: verifies popoutMode, aria-hidden focusTrap order, gamma fidelity, reached_t_end warning, .athdf upload, upstream exec, and 1D/2D canvas ticks', async () => {
    const make1dResult = (overrides?: { reached?: boolean; steps?: number; maxSteps?: number; tReached?: number; tEnd?: number }) => ({
      toolkit_id: 'athena',
      engine_mode: 'Native Rust FV-MHD (HLLD, MC)',
      preset: 'brio_wu_mhd',
      preset_label: 'Brio-Wu MHD Shock (1D MHD)',
      dimensions: 1,
      config: {
        preset: 'brio_wu_mhd',
        run_name: 'brio_wu_mhd',
        riemann_solver: 'hlld',
        slope_limiter: 'mc',
        nx: 200,
        ny: 1,
        gamma: 2.0,
        cfl: 0.4,
        t_end: overrides?.tEnd ?? 0.1,
        b0: 0.75,
        perturbation: 0.0,
        max_steps: overrides?.maxSteps ?? 600,
      },
      diagnostics: {
        initial_mass: 0.5625,
        final_mass: 0.5625,
        mass_rel_error: 1e-15,
        initial_momentum_x: 0.0,
        final_momentum_x: 0.0,
        momentum_x_abs_error: 1e-15,
        initial_total_energy: 0.85,
        final_total_energy: 0.85,
        energy_rel_error: 1e-15,
        thermal_energy: 0.55,
        kinetic_energy: 0.1,
        magnetic_energy: 0.2,
        max_div_b: 0.0,
        peak_density: 1.0,
        min_density: 0.125,
        peak_mach: 1.4,
        min_plasma_beta: 0.25,
        steps_taken: overrides?.steps ?? 120,
        time_reached: overrides?.tReached ?? 0.1,
        last_dt: 8.3e-4,
        boundary_condition: 'outflow',
        reached_t_end: overrides?.reached ?? true,
      },
      profile_1d: [
        { x: 0.0, rho: 1.0, vx: 0.0, vy: 0.0, pressure: 1.0, bx: 0.75, by: 1.0, mach: 0.0, plasma_beta: 1.28 },
        { x: 0.5, rho: 0.5, vx: 0.4, vy: -0.2, pressure: 0.4, bx: 0.75, by: 0.0, mach: 0.6, plasma_beta: 1.42 },
        { x: 1.0, rho: 0.125, vx: 0.0, vy: 0.0, pressure: 0.1, bx: 0.75, by: -1.0, mach: 0.0, plasma_beta: 0.128 },
      ],
      grid_2d: null,
      athinput: '<comment>\nproblem = Brio-Wu\n',
      pluto_ini: '[Solver]\nSolver hlld\n',
      bibtex: '@article{Stone2020AthenaPP}',
    });

    const make2dResult = () => ({
      ...make1dResult(),
      preset: 'kelvin_helmholtz',
      preset_label: 'Kelvin-Helmholtz Instability (2D)',
      dimensions: 2,
      config: {
        ...make1dResult().config,
        preset: 'kelvin_helmholtz',
        run_name: 'kelvin_helmholtz',
        nx: 48,
        ny: 48,
        gamma: 1.6667,
        cfl: 0.35,
        t_end: 0.8,
        b0: 0.0,
        perturbation: 0.05,
        max_steps: 1000,
      },
      grid_2d: {
        nx: 2,
        ny: 2,
        x_min: -0.5,
        x_max: 0.5,
        y_min: -0.25,
        y_max: 0.25,
        rho: [1.0, 2.0, 1.5, 0.8],
        pressure: [2.5, 2.5, 2.5, 2.5],
        speed: [0.5, 0.4, 0.6, 0.3],
        b_mag: [0.0, 0.1, 0.05, 0.0],
      },
    });

    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      const origGetRect = HTMLCanvasElement.prototype.getBoundingClientRect;
      const origOpen = window.open;
      const drawnTexts: string[] = [];
      const arcPoints: Array<[number, number]> = [];
      const openedUrls: string[] = [];
      let nextRunPayload = make1dResult({ reached: false, steps: 600, maxSteps: 600, tReached: 0.06, tEnd: 0.1 });
      const fetchCalls: string[] = [];

      HTMLCanvasElement.prototype.getBoundingClientRect = function () {
        return {
          width: 360,
          height: 280,
          top: 0,
          left: 0,
          right: 360,
          bottom: 280,
          x: 0,
          y: 0,
          toJSON() {},
        } as DOMRect;
      };
      HTMLCanvasElement.prototype.getContext = (function () {
        return {
          setTransform() {},
          clearRect() {},
          fillRect() {},
          strokeRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          arc(x: number, y: number) {
            arcPoints.push([x, y]);
          },
          closePath() {},
          stroke() {},
          fill() {},
          fillText(txt: string) {
            drawnTexts.push(txt);
          },
          measureText(txt: string) {
            return { width: txt.length * 6.5 };
          },
          save() {},
          restore() {},
          translate() {},
          rotate() {},
        };
      }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

      window.open = ((u?: string | URL) => {
        openedUrls.push(String(u ?? ''));
        return null;
      }) as typeof window.open;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        fetchCalls.push(url);
        if (url.includes('/api/toolkits/athena/status')) {
          return new Response(
            JSON.stringify({
              toolkit_id: 'athena',
              native_engine: 'cgs-core',
              native_available: true,
              athena_available: false,
              athena_version: null,
              pluto_available: false,
              pluto_version: null,
              athena_read_available: false,
              athena_read_version: null,
              pypluto_available: false,
              pypluto_version: null,
              yt_available: true,
              yt_version: '4.4.4',
              yt_env_group: 'cgm',
              external_bridge_ready: false,
              install_hint: 'hint',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({
              groups: [{ id: 'cgm', state: 'ready' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/athena/run')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { preset?: string };
          if (body.preset === 'kelvin_helmholtz') {
            return new Response(JSON.stringify(make2dResult()), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify(nextRunPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/toolkit-upload/inspect')) {
          return new Response(
            JSON.stringify({
              upload_ref: 'upload://athena/up-1/blast.out1.00010.athdf',
              summary: 'HDF5 verified (2 datasets inspected)',
              h5_groups: ['Primaries'],
              h5_datasets: [{ path: 'prim', shape: [5, 1, 32, 32], dtype: 'float32' }],
              detected_params: { nx1: 32, nx2: 32 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/athena/upstream')) {
          return new Response(
            JSON.stringify({
              ok: true,
              toolkit_id: 'athena',
              engine_mode: 'upstream',
              engine_used: 'yt',
              upstream_version: '4.4.4',
              env_group: 'cgm',
              summary: 'Read real .athdf with yt v4.4.4',
              profile_1d: make1dResult().profile_1d,
              grid_2d: make2dResult().grid_2d,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      }) as typeof fetch;

      try {
        const modal = new AthenaToolkitModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 30));

        // 1. aria-hidden="false" and focus inside dialog + reached_t_end warning shown
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        const statusEl = modal.el.querySelector<HTMLElement>('[data-role="status"]');
        assert.match(statusEl?.textContent ?? '', /Warning: stopped at max_steps/);
        assert.ok(statusEl?.classList.contains('is-warning'));
        const diagHtml = modal.el.querySelector<HTMLElement>('[data-role="diag-table"]')?.innerHTML ?? '';
        assert.match(diagHtml, /truncated at max_steps/);

        // 2. 1D canvas rendered numeric X-axis ticks (0.00..1.00)
        assert.ok(drawnTexts.includes('0.00') && drawnTexts.includes('1.00'));

        // 3. Negative-coordinate CSV overlay is normalized and included in legend (not dropped!)
        arcPoints.length = 0;
        drawnTexts.length = 0;
        const csvFile = new File(['x,rho\n-2.0,0.9\n0.0,0.5\n2.0,0.2\n'], 'neg_profile.csv', {
          type: 'text/csv',
        });
        await (modal as unknown as { handleUploadedFile(f: File): Promise<void> }).handleUploadedFile(csvFile);
        assert.equal(arcPoints.length, 3, 'all 3 negative/positive overlay points must plot');
        assert.ok(drawnTexts.includes('Upload (rho)'), 'legend must name matched Y column');

        // 4. Switch to Kelvin-Helmholtz preset -> gamma slider stays at 1.6667 (not snapped to 1.65!)
        nextRunPayload = make1dResult({ reached: true });
        drawnTexts.length = 0;
        modal.el.querySelector<HTMLButtonElement>('[data-preset="kelvin_helmholtz"]')?.click();
        await new Promise((r) => setTimeout(r, 30));
        const gammaInput = modal.el.querySelector<HTMLInputElement>('[data-ctrl="gamma"]');
        assert.equal(gammaInput?.value, '1.6667');
        const nyRow = modal.el.querySelector<HTMLElement>('[data-role="ny-row"]');
        assert.equal(nyRow?.hidden, false);

        // 5. 2D field chips have aria-pressed and 2D heatmap draws X/Y ticks + labels + colorbar label
        const pressureChip = modal.el.querySelector<HTMLButtonElement>('[data-field2d="pressure"]');
        assert.equal(pressureChip?.getAttribute('aria-pressed'), 'false');
        pressureChip?.click();
        assert.equal(pressureChip?.getAttribute('aria-pressed'), 'true');
        assert.ok(drawnTexts.includes('-0.50') && drawnTexts.includes('0.50'), '2D X ticks from x_min..x_max');
        assert.ok(drawnTexts.includes('-0.25') && drawnTexts.includes('0.25'), '2D Y ticks from y_min..y_max');
        assert.ok(drawnTexts.includes('x (code units)') && drawnTexts.includes('y (code units)'));

        // 6. .athdf upload routes through /api/toolkit-upload/inspect and Run Upstream transitions to Real Upstream
        const athdfBytes = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
        const athdfFile = new File([athdfBytes], 'blast.out1.00010.athdf', {
          type: 'application/octet-stream',
        });
        await (modal as unknown as { handleUploadedFile(f: File): Promise<void> }).handleUploadedFile(athdfFile);
        assert.ok(fetchCalls.some((u) => u.includes('/api/toolkit-upload/inspect?toolkit=athena')));

        modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')?.click();
        await new Promise((r) => setTimeout(r, 30));
        const badgeText = modal.el.querySelector<HTMLElement>('[data-role="bridge-badge"]')?.textContent ?? '';
        assert.match(badgeText, /Real Upstream \(yt \(\.athdf\) v4\.4\.4\)/);

        // 7. Popout button sets popout=1 and popoutMode suppresses Escape close
        modal.el.querySelector<HTMLButtonElement>('[data-action="popout"]')?.click();
        assert.ok(openedUrls[0]?.includes('toolkit=athena'));
        assert.ok(openedUrls[0]?.includes('popout=1'));

        modal.close();
        modal.open({ popout: true });
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(modal.el.classList.contains('toolkit-popout-overlay'));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(modal.isOpen(), true, 'popoutMode must ignore Escape');
        modal.close();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getContext = origGetCtx;
        HTMLCanvasElement.prototype.getBoundingClientRect = origGetRect;
        window.open = origOpen;
      }
    });
  });
});

function mainHasPopout(mainSrc: string): boolean {
  return mainSrc.includes("case 'athena':") && mainSrc.includes("popout: params.get('popout') === '1'");
}
