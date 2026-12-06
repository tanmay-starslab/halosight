import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  RAMSES_PRESET_DEFAULTS,
  RamsesToolkitModal,
  fmtFinite,
  fmtMemoryGb,
  fmtResolutionPc,
  fmtSciHtml,
  resolveRamsesPresetId,
  type RamsesPresetId,
  type RamsesToolkitResponse,
} from '../RamsesToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { generateCanonicalDeckPreview, getToolkitById } from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('RamsesToolkitModal presets, formatting, WCAG invariants, and registration', () => {
  it('defines finite, physically valid defaults for all 5 RAMSES presets', () => {
    const expectedPresets: RamsesPresetId[] = [
      'cosmo_zoom_cgm',
      'isolated_disk_ism',
      'gmc_turbulent_collapse',
      'highz_rt_reionization',
      'cluster_icm_mhd',
    ];

    for (const id of expectedPresets) {
      const p = RAMSES_PRESET_DEFAULTS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.boxLenMpcH) && p.boxLenMpcH > 0);
      assert.ok(Number.isFinite(p.redshift) && p.redshift >= 0);
      assert.ok(p.levelmin >= 4 && p.levelmax > p.levelmin && p.levelmax <= 24);
      assert.ok(p.jeansNcells >= 1 && p.jeansNcells <= 64);
      assert.ok(Number.isFinite(p.tFloorK) && p.tFloorK > 0);
      assert.ok(Number.isFinite(p.gammaPoly) && p.gammaPoly >= 1.0 && p.gammaPoly <= 2.5);
      assert.ok(Number.isFinite(p.machNumber) && p.machNumber > 0);
      assert.ok(Number.isFinite(p.plasmaBeta) && p.plasmaBeta > 0);
      assert.equal(typeof p.cosmoEnabled, 'boolean');
    }

    assert.equal(RAMSES_PRESET_DEFAULTS.cosmo_zoom_cgm.cosmoEnabled, true);
    assert.equal(RAMSES_PRESET_DEFAULTS.highz_rt_reionization.cosmoEnabled, true);
    assert.equal(RAMSES_PRESET_DEFAULTS.cluster_icm_mhd.cosmoEnabled, true);
    assert.equal(RAMSES_PRESET_DEFAULTS.isolated_disk_ism.cosmoEnabled, false);
    assert.equal(RAMSES_PRESET_DEFAULTS.gmc_turbulent_collapse.cosmoEnabled, false);

    assert.equal(resolveRamsesPresetId('gmc'), 'gmc_turbulent_collapse');
    assert.equal(resolveRamsesPresetId('ramses_rt'), 'highz_rt_reionization');
    assert.equal(resolveRamsesPresetId('unknown_preset'), null);
  });

  it('formats KPI numbers, resolutions, memory, and scientific notation safely', () => {
    assert.equal(fmtFinite(4.256, 2), '4.26');
    assert.equal(fmtFinite(Number.NaN), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY), '--');

    assert.equal(fmtResolutionPc(2500), '2.50 kpc');
    assert.equal(fmtResolutionPc(12.345), '12.35 pc');
    assert.equal(fmtResolutionPc(0.25), '250.0 mpc');
    assert.equal(fmtResolutionPc(Number.NaN), '--');

    assert.equal(fmtMemoryGb(0.5), '512.0 MB');
    assert.equal(fmtMemoryGb(12.345), '12.35 GB');
    assert.equal(fmtMemoryGb(2048), '2.00 TB');
    assert.equal(fmtMemoryGb(-1), '--');

    assert.equal(fmtSciHtml(4.2e6), '4.20 × 10<sup>6</sup>');
    assert.equal(fmtSciHtml(0), '0');
    assert.equal(fmtSciHtml(Number.NaN), '0');
  });

  it('satisfies WCAG 2.2 AA dialog, focus trap, roving tablist, AbortController, and glyph invariants', () => {
    const modalSrc = src('components/RamsesToolkitModal.ts');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /bindRovingTablist/);
    assert.match(modalSrc, /trapFocus/);
    assert.match(modalSrc, /previousFocus/);
    assert.match(modalSrc, /\/api\/toolkits\/ramses\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/ramses\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.params\.preset = null/);
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry (?toolkit=ramses), and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'ramses-toolkit');
    assert.ok(entry, 'ramses-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenRamsesToolkit');

    const spec = getToolkitById('ramses');
    assert.ok(spec, 'ramses missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'ramses-toolkit');
    assert.equal(spec.canonicalDeckFilename, 'ramses.nml');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'Halo_42', redshift: 2.0 });
    assert.match(preview, /&AMR_PARAMS/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'ramsesToolkit'/);
    assert.match(mainSrc, /onOpenRamsesToolkit:\s*\(\)\s*=>\s*openRamsesToolkit\(\)/);
    assert.match(mainSrc, /case 'ramses-toolkit':/);
  });

  it('supports Light theme via theme CSS variables and [data-theme=light] overrides', () => {
    const modalSrc = src('components/RamsesToolkitModal.ts');
    assert.ok(modalSrc.includes('var(--bg-surface-solid'));
    assert.ok(modalSrc.includes('var(--text-primary'));
    assert.ok(modalSrc.includes('var(--border-subtle'));
    assert.ok(modalSrc.includes("[data-theme='light'] .ramses-dialog"));
    assert.ok(modalSrc.includes("[data-theme='light'] .ramses-header"));
  });

  it('supports user CSV/TSV/JSON/FITS/HDF5 upload, honest provenance with 1-click cgm install, upstream probe, and CSV/JSON export', () => {
    const modalSrc = src('components/RamsesToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /probeToolkitEnvReady\('cgm'/);
    assert.match(modalSrc, /\/api\/upstream\/inspect/);
    assert.match(modalSrc, /\/api\/upstream\/run/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="run-upstream"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
    assert.match(modalSrc, /extractNumericPairs/);

    const cmdPaletteSrc = src('components/CommandPalette.ts');
    assert.ok(
      !cmdPaletteSrc.includes('RAMSES AMR + RASCAS Radiative Transfer Toolkit'),
      'CommandPalette RAMSES entry must not claim RASCAS radiative transfer',
    );
  });

  it('exercises RamsesToolkitModal lifecycle, 19 request controls, WCAG focus/tabpanel, canvases, uploads, and upstream run in happy-dom', async () => {
    const mockRunResponse = (presetId: string | null): RamsesToolkitResponse => ({
      preset_id: presetId,
      preset_label: presetId ? `Preset ${presetId}` : 'Custom RAMSES AMR Configuration',
      run_name: 'test_ramses_run',
      cosmo_enabled: true,
      levelmin: 8,
      levelmax: 10,
      rt_enabled: true,
      mhd_enabled: true,
      summary: {
        box_len_phys_kpc: 12300,
        dx_min_pc: 11.7,
        dx_max_kpc: 48.0,
        dynamic_range: 4,
        total_cells: 1000,
        total_octs: 125,
        total_memory_gb: 0.25,
        peak_level: 10,
        min_jeans_cells: 6.4,
        truelove_satisfied: true,
        jeans_mass_at_nstar_msun: 1.5e5,
        sigma_s: 1.4,
        s_crit: 1.8,
        dense_mass_fraction: 0.32,
        eps_ff_eff: 0.018,
        freefall_time_nstar_myr: 16.3,
        depletion_time_myr: 905.0,
        rt_suppression_factor: 0.65,
        mhd_variance_factor: 0.91,
      },
      octree_levels: [
        { level: 8, dx_pc: 46.8, dx_kpc: 0.0468, cell_count: 400, oct_count: 50, volume_fraction: 0.5, mass_fraction: 0.2, memory_mb: 0.1, cfl_dt_kyr: 120, subcycle_factor: 1 },
        { level: 9, dx_pc: 23.4, dx_kpc: 0.0234, cell_count: 350, oct_count: 44, volume_fraction: 0.3, mass_fraction: 0.45, memory_mb: 0.1, cfl_dt_kyr: 60, subcycle_factor: 2 },
        { level: 10, dx_pc: 11.7, dx_kpc: 0.0117, cell_count: 250, oct_count: 31, volume_fraction: 0.2, mass_fraction: 0.35, memory_mb: 0.05, cfl_dt_kyr: 30, subcycle_factor: 4 },
      ],
      jeans_curve: [
        { log10_nh: -5, t_eq_k: 1e6, t_poly_k: 0.01, t_eff_k: 1e6, t_truelove_k: 10, p_eff_k_cm3: 10, lambda_j_pc: 5000, n_jeans: 400, truelove_safe: true },
        { log10_nh: 5, t_eq_k: 45, t_poly_k: 2e6, t_eff_k: 2e6, t_truelove_k: 5e5, p_eff_k_cm3: 2e11, lambda_j_pc: 80, n_jeans: 6.8, truelove_safe: true },
      ],
      mach_pdf: [
        { s: -4, log10_rho_ratio: -1.7, p_vol: 0.05, p_mass: 0.01, above_crit: false },
        { s: 0, log10_rho_ratio: 0, p_vol: 0.35, p_mass: 0.25, above_crit: false },
        { s: 3, log10_rho_ratio: 1.3, p_vol: 0.08, p_mass: 0.22, above_crit: true },
      ],
      ramses_nml: '&RUN_PARAMS\ncosmo=.true.\n/\n',
      pymses_script: 'import yt\nprint("ok")\n',
      bibtex: '@ARTICLE{Teyssier2002}',
    });

    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      const origGetRect = HTMLCanvasElement.prototype.getBoundingClientRect;
      const origCreateObjUrl = URL.createObjectURL;
      const origRevokeObjUrl = URL.revokeObjectURL;

      const drawnTexts: string[] = [];
      const fetchedUrls: string[] = [];
      const runPayloads: Array<Record<string, unknown>> = [];
      const upstreamRunPayloads: Array<Record<string, unknown>> = [];

      HTMLCanvasElement.prototype.getBoundingClientRect = function () {
        return { width: 520, height: 280, top: 0, left: 0, right: 520, bottom: 280, x: 0, y: 0, toJSON() {} } as DOMRect;
      };
      HTMLCanvasElement.prototype.getContext = function () {
        return {
          setTransform() {},
          clearRect() {},
          fillRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          arc() {},
          closePath() {},
          stroke() {},
          fill() {},
          setLineDash() {},
          fillText(txt: string) { drawnTexts.push(txt); },
          measureText(txt: string) { return { width: txt.length * 6 }; },
          save() {},
          restore() {},
          translate() {},
          rotate() {},
        } as unknown as CanvasRenderingContext2D;
      } as unknown as typeof HTMLCanvasElement.prototype.getContext;
      URL.createObjectURL = () => 'blob:mock';
      URL.revokeObjectURL = () => {};

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        fetchedUrls.push(url);
        if (url.includes('/api/toolkits/ramses/status')) {
          return new Response(
            JSON.stringify({
              toolkit: 'ramses',
              native_engine: 'Instant Rust AMR Octree Solver',
              native_available: true,
              external_engine: 'RAMSES / Osyris / yt / Pymses',
              external_available: true,
              ramses_available: false,
              ramses_version: null,
              pymses_available: false,
              pymses_version: null,
              osyris_available: true,
              osyris_version: '3.2.1',
              yt_available: true,
              yt_version: '4.4.4',
              default_engine: 'native_rust',
              export_format: 'ramses.nml + run_pymses.py',
              message: 'Local external bridge detected',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/ramses/run')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          runPayloads.push(body);
          return new Response(JSON.stringify(mockRunResponse((body.preset as string | null) ?? null)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({
              root: '/tmp/envs',
              uv: '/usr/bin/uv',
              python: '3.12',
              free_bytes: 1000,
              groups: [{ id: 'cgm', state: 'ready' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/upstream/run')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          upstreamRunPayloads.push(body);
          return new Response(JSON.stringify({ job_id: 'job-ramses-1', status: 'queued' }), {
            status: 202,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/upstream/jobs/job-ramses-1')) {
          return new Response(
            JSON.stringify({
              job_id: 'job-ramses-1',
              status: 'succeeded',
              version: '3.2.1',
              result: { nout: 1, fields: ['density', 'velocity'] },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkit-upload/inspect')) {
          return new Response(
            JSON.stringify({
              summary: 'NML (3 parameters detected)',
              detected_params: { cosmo_enabled: false, levelmax: 16, box_len_mpc_h: 0.06 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open RAMSES';
        document.body.appendChild(opener);
        opener.focus();

        const modal = new RamsesToolkitModal();
        modal.open();
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Verify all 19 request parameters have DOM controls and #ramses-lmax min="5"
        const expectedDataParams = [
          'preset', 'runName', 'cosmoEnabled', 'boxLenMpcH', 'redshift',
          'levelmin', 'levelmax', 'mRefine', 'jeansNcells', 'tFloorK',
          'gammaPoly', 'nStarCm3', 'machNumber', 'virialAlpha', 'bTurb',
          'plasmaBeta', 'epsStarBase', 'rtEnabled', 'mhdEnabled',
        ];
        for (const p of expectedDataParams) {
          assert.ok(
            modal.el.querySelector(`[data-param="${p}"]`),
            `Missing DOM control for parameter ${p}`,
          );
        }
        assert.equal(modal.el.querySelector('#ramses-lmax')?.getAttribute('min'), '5');

        // Verify WCAG tablist/tabpanel aria-controls + aria-labelledby
        const plotPanel = modal.el.querySelector('#ramses-plot-panel');
        const exportPanel = modal.el.querySelector('#ramses-export-panel');
        assert.equal(plotPanel?.getAttribute('role'), 'tabpanel');
        assert.equal(plotPanel?.getAttribute('aria-labelledby'), 'ramses-plot-tab-octree');
        assert.equal(exportPanel?.getAttribute('role'), 'tabpanel');
        assert.equal(exportPanel?.getAttribute('aria-labelledby'), 'ramses-export-tab-nml');

        await new Promise((r) => setTimeout(r, 30));

        // Verify Octree canvas rendered axis labels & numeric ticks
        assert.ok(drawnTexts.includes('log₁₀(AMR Cells)'), 'Octree Y-axis label missing');
        assert.ok(drawnTexts.includes('Mass Fraction fM'), 'Octree right-Y label missing');

        // Switch plot tabs -> Jeans & Mach PDF
        const jeansTab = modal.el.querySelector<HTMLButtonElement>('[data-plot-tab="jeans"]')!;
        jeansTab.click();
        assert.equal(plotPanel?.getAttribute('aria-labelledby'), 'ramses-plot-tab-jeans');
        assert.ok(drawnTexts.includes('log₁₀(T / K)'), 'Jeans Y-axis label missing');

        const machTab = modal.el.querySelector<HTMLButtonElement>('[data-plot-tab="mach"]')!;
        machTab.click();
        assert.equal(plotPanel?.getAttribute('aria-labelledby'), 'ramses-plot-tab-mach');
        assert.ok(drawnTexts.includes('PDF p(s)'), 'Mach PDF Y-axis label missing');

        // Switch export tab -> pymses
        const pymsesTab = modal.el.querySelector<HTMLButtonElement>('[data-export-tab="pymses"]')!;
        pymsesTab.click();
        assert.equal(exportPanel?.getAttribute('aria-labelledby'), 'ramses-export-tab-pymses');
        assert.match(exportPanel?.textContent ?? '', /import yt/);

        // Switching preset to 'custom' must re-run simulation with preset: null
        const runsBefore = runPayloads.length;
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-param="preset"]')!;
        presetSel.value = 'custom';
        presetSel.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(runPayloads.length, runsBefore + 1);
        assert.equal(runPayloads[runPayloads.length - 1].preset, null);

        // Upload .nml file via File input -> parses namelist and triggers run
        const nmlFile = new File(['&RUN_PARAMS\ncosmo=.false.\n/\n&AMR_PARAMS\nlevelmax=16\nboxlen=0.06\n/\n'], 'ramses.nml', { type: 'text/plain' });
        const uploadInput = modal.el.querySelector<HTMLInputElement>('[data-ctrl="upload-file"]')!;
        Object.defineProperty(uploadInput, 'files', { value: [nmlFile], configurable: true });
        uploadInput.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(fetchedUrls.some((u) => u.includes('/api/toolkit-upload/inspect?toolkit=ramses')));

        // Real upstream snapshot run via POST /api/upstream/run -> Real Upstream badge
        const snapInput = modal.el.querySelector<HTMLInputElement>('[data-role="upstream-snapshot-path"]')!;
        snapInput.value = '/data/sim/output_00001';
        const runUpstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')!;
        runUpstreamBtn.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(upstreamRunPayloads.length, 1);
        assert.equal(upstreamRunPayloads[0].module, 'osyris');
        assert.equal(upstreamRunPayloads[0].method, 'RamsesDataset');
        const pillText = modal.el.querySelector('[data-role="bridge-status"]')?.textContent ?? '';
        assert.match(pillText, /Real Upstream \(osyris/);

        // CSV / JSON export buttons execute without throwing
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-json"]')?.click();

        // Close restores focus to opener
        modal.close();
        assert.equal(document.activeElement, opener);
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getContext = origGetCtx;
        HTMLCanvasElement.prototype.getBoundingClientRect = origGetRect;
        URL.createObjectURL = origCreateObjUrl;
        URL.revokeObjectURL = origRevokeObjUrl;
      }
    });
  });
});
