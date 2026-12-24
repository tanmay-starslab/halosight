import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_ROCKSTAR_PARAMS,
  ROCKSTAR_PRESETS,
  RockstarToolkitModal,
  extractUploadedShmfPoints,
  formatFinite,
  resolveAppliedPresetParams,
} from '../RockstarToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';
import type { UploadedToolkitDataset } from '../../lib/toolkitRealTools';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function buildMockRockstarResponse(presetId: string | null = 'mw_lstar') {
  const matched = ROCKSTAR_PRESETS.find((p) => p.id === presetId)?.params ?? DEFAULT_ROCKSTAR_PARAMS;
  const hostMass = 10 ** matched.log_host_mass;
  return {
    params: { ...matched },
    presets: ROCKSTAR_PRESETS.map((p) => ({
      id: p.id,
      name: p.id,
      regime: 'test',
      params: { ...p.params },
    })),
    rho_crit_msun_kpc3: 127.5,
    delta_vir: 102.3,
    total_particles: matched.n_particles,
    fof_3d_group_count: 2,
    total_halos_found: 5,
    subhalo_count: 4,
    subhalo_mass_fraction: 0.14,
    shmf_slope_alpha: 0.91,
    host_halo: {
      id: 0,
      parent_id: null,
      is_subhalo: false,
      n_particles: 1100,
      bound_fraction: 0.96,
      position_kpc: [0, 0, 0],
      velocity_kms: [0, 0, 0],
      m_vir_msun: hostMass,
      log_m_vir: matched.log_host_mass,
      r_vir_kpc: 258.4,
      m_200c_msun: hostMass * 0.84,
      r_200c_kpc: 210.2,
      m_500c_msun: hostMass * 0.56,
      r_500c_kpc: 138.7,
      v_max_kms: 192.4,
      r_max_kpc: 52.1,
      c_vir: matched.concentration,
      v_rms_kms: 165.0,
      spin_bullock: matched.target_spin,
      spin_peebles: matched.target_spin * 0.95,
      virial_ratio: 1.02,
      dist_from_host_kpc: 0,
      vel_offset_kms: 0,
    },
    halos: [
      {
        id: 0,
        parent_id: null,
        is_subhalo: false,
        n_particles: 1100,
        bound_fraction: 0.96,
        position_kpc: [0, 0, 0],
        velocity_kms: [0, 0, 0],
        m_vir_msun: hostMass,
        log_m_vir: matched.log_host_mass,
        r_vir_kpc: 258.4,
        m_200c_msun: hostMass * 0.84,
        r_200c_kpc: 210.2,
        m_500c_msun: hostMass * 0.56,
        r_500c_kpc: 138.7,
        v_max_kms: 192.4,
        r_max_kpc: 52.1,
        c_vir: matched.concentration,
        v_rms_kms: 165.0,
        spin_bullock: matched.target_spin,
        spin_peebles: matched.target_spin * 0.95,
        virial_ratio: 1.02,
        dist_from_host_kpc: 0,
        vel_offset_kms: 0,
      },
      {
        id: 1,
        parent_id: 0,
        is_subhalo: true,
        n_particles: 84,
        bound_fraction: 0.88,
        position_kpc: [48.0, -32.0, 12.0],
        velocity_kms: [45.0, 90.0, -25.0],
        m_vir_msun: hostMass * 0.08,
        log_m_vir: matched.log_host_mass + Math.log10(0.08),
        r_vir_kpc: 62.0,
        m_200c_msun: hostMass * 0.068,
        r_200c_kpc: 51.0,
        m_500c_msun: hostMass * 0.044,
        r_500c_kpc: 33.0,
        v_max_kms: 78.2,
        r_max_kpc: 14.2,
        c_vir: 13.5,
        v_rms_kms: 62.0,
        spin_bullock: 0.041,
        spin_peebles: 0.038,
        virial_ratio: 0.98,
        dist_from_host_kpc: 59.0,
        vel_offset_kms: 103.6,
      },
    ],
    particles: [
      { x_kpc: 10, y_kpc: -15, r_kpc: 20, v_rad_kms: -40, v_los_kms: 18, halo_id: 0 },
      { x_kpc: 48, y_kpc: -32, r_kpc: 59, v_rad_kms: 65, v_los_kms: -25, halo_id: 1 },
    ],
    shmf: [
      { log_mu: -2.5, cumulative_count: 4, dn_dlog_mu: 0, theory_cumulative: 5.5 },
      { log_mu: -1.5, cumulative_count: 3, dn_dlog_mu: 5, theory_cumulative: 0.7 },
      { log_mu: -1.1, cumulative_count: 1, dn_dlog_mu: 5, theory_cumulative: 0.3 },
    ],
    mah_track: [
      {
        scale_factor: 0.25,
        redshift: 3.0,
        lookback_time_gyr: 11.5,
        log_m_vir: matched.log_host_mass - 1.2,
        log_m_smooth: matched.log_host_mass - 1.25,
        r_vir_kpc: 42,
        v_max_kms: 120,
        spin_bullock: 0.04,
        accretion_rate_msun_yr: 25,
        is_major_merger: false,
        merger_ratio: 0.08,
      },
      {
        scale_factor: 1.0,
        redshift: matched.redshift,
        lookback_time_gyr: 0.0,
        log_m_vir: matched.log_host_mass,
        log_m_smooth: matched.log_host_mass,
        r_vir_kpc: 258.4,
        v_max_kms: 192.4,
        spin_bullock: matched.target_spin,
        accretion_rate_msun_yr: 18,
        is_major_merger: matched.include_major_merger,
        merger_ratio: 0.35,
      },
    ],
    trees_summary: {
      z_half_mass: 1.24,
      z_quarter_mass: 2.15,
      log_m_peak: matched.log_host_mass,
      major_merger_count: matched.include_major_merger ? 1 : 0,
      phantom_steps_repaired: 1,
      tidal_stripped_subhalos: 2,
    },
    rockstar_cfg: 'FILE_FORMAT = "GADGET2"\nBOX_SIZE = 5.000\n',
    run_rockstar_sh: '#!/usr/bin/env bash\nperl do_merger_tree.pl\n',
    analysis_python: 'import ytree\nprint("ok")\n',
    bibtex: '@ARTICLE{Behroozi2013ApJ...762..109B}',
    compute_ms: 4.2,
  };
}

describe('RockstarToolkitModal helpers and registration invariants', () => {
  it('formats finite numbers with Unicode minus and guards non-finite inputs', () => {
    assert.equal(formatFinite(-1.25), '\u22121.25');
    assert.equal(formatFinite(0.036, 3), '0.036');
    assert.equal(formatFinite(Number.NaN), 'N/A');
    assert.equal(formatFinite(Number.POSITIVE_INFINITY), 'N/A');
    assert.equal(formatFinite(null), 'N/A');
  });

  it('provides physically bounded default ROCKSTAR 6D halo finder parameters', () => {
    assert.equal(DEFAULT_ROCKSTAR_PARAMS.mass_definition, 'vir');
    assert.ok(DEFAULT_ROCKSTAR_PARAMS.log_host_mass >= 8.5 && DEFAULT_ROCKSTAR_PARAMS.log_host_mass <= 15.8);
    assert.ok(DEFAULT_ROCKSTAR_PARAMS.fof_linking_length >= 0.12 && DEFAULT_ROCKSTAR_PARAMS.fof_linking_length <= 0.50);
    assert.ok(DEFAULT_ROCKSTAR_PARAMS.fof_fraction >= 0.25 && DEFAULT_ROCKSTAR_PARAMS.fof_fraction <= 0.92);
    assert.ok(DEFAULT_ROCKSTAR_PARAMS.n_particles >= 300 && DEFAULT_ROCKSTAR_PARAMS.n_particles <= 3600);
  });

  it('registers RockstarToolkitModal cleanly in LabsHubModal, toolkitRegistry, and main.ts without duplicate ?toolkit= routing', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'rockstar-toolkit');
    assert.ok(entry, 'rockstar-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenRockstarToolkit');

    assert.equal(normalizeToolkitId('rockstar-trees'), 'rockstar');
    assert.equal(normalizeToolkitId('consistent-trees'), 'rockstar');
    const toolkitSpec = getToolkitById('rockstar');
    assert.ok(toolkitSpec, 'rockstar entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'rockstar-toolkit');
    assert.equal(toolkitSpec.upstreamPackage, 'ytree');
    assert.equal(toolkitSpec.upstreamImportProbe, 'ytree');

    const preview = generateCanonicalDeckPreview(toolkitSpec, {
      objectName: 'TNG50_Subhalo_0',
      scale: 'CGM',
      redshift: 0.2,
    });
    assert.ok(preview.includes('rockstar.cfg'));
    assert.ok(preview.includes('FOF_LINKING_LENGTH'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'rockstarToolkit'/);
    assert.match(mainSrc, /onOpenRockstarToolkit:\s*\(\)\s*=>\s*openRockstarToolkit\(\)/);
    assert.match(mainSrc, /case\s+'rockstar-toolkit':/);
    assert.ok(
      !mainSrc.includes('const dlToolkit'),
      'main.ts must not duplicate ?toolkit= routing outside workspaceRouter.getActiveToolkit()',
    );
  });

  it('meets WCAG 2.2 AA, AbortController teardown, popout URL hygiene, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/RockstarToolkitModal.ts');

    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in RockstarToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in RockstarToolkitModal.ts');

    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    assert.match(
      modalSrc,
      /\.rockstar-tk-backdrop\s*\{[\s\S]*?z-index:\s*var\(--z-modal(?:,\s*\d+)?\)/,
      '.rockstar-tk-backdrop must use var(--z-modal)',
    );

    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /e\.key\s*===\s*'Escape'/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /this\.requestGen/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('step'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('lab'\)/);
    assert.ok(!modalSrc.includes('rockstar_binary_path'));
    assert.ok(!modalSrc.includes('consistent_trees_path'));
    assert.ok(!modalSrc.includes('matched.id !== this.params.preset_id'));
  });

  it('applies deep-linked / pre-load preset parameters unconditionally when applyPresetId matches', () => {
    const comaParams = {
      ...DEFAULT_ROCKSTAR_PARAMS,
      title: 'Coma-Like Massive Cluster',
      preset_id: 'coma_cluster',
      log_host_mass: 15.1,
      concentration: 4.2,
      n_subhalos: 18,
    };
    const presets = [
      { id: 'mw_lstar', params: { ...DEFAULT_ROCKSTAR_PARAMS } },
      { id: 'coma_cluster', params: comaParams },
    ];

    const resolved = resolveAppliedPresetParams(presets, 'coma_cluster');
    assert.ok(resolved);
    assert.equal(resolved.preset_id, 'coma_cluster');
    assert.equal(resolved.log_host_mass, 15.1);
    assert.equal(resolved.concentration, 4.2);
    assert.notEqual(resolved, comaParams, 'should return a fresh shallow copy');

    assert.equal(resolveAppliedPresetParams(presets, 'unknown_preset'), null);
    assert.equal(resolveAppliedPresetParams(presets, undefined), null);
  });

  it('wires cgm env install, /api/toolkits/rockstar/upstream, honest provenance, and CSV/JSON export', () => {
    const modalSrc = src('components/RockstarToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /probeToolkitEnvReady\('cgm'/);
    assert.match(modalSrc, /\/api\/toolkits\/rockstar\/upstream/);
    assert.ok(!modalSrc.includes('/api/toolkits/halotools/upstream'), 'Must not route ROCKSTAR to halotools HOD');
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="run-upstream"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
  });

  it('extracts SHMF overlay points cleanly from exportCsv(), m_sub, and log_mu/cumulative_count uploads', () => {
    const hostMass = 1.2e12;
    const exportCsvDs: UploadedToolkitDataset = {
      filename: 'rockstar_mw_lstar_halos.csv',
      format: 'csv',
      columns: ['id', 'parent_id', 'is_subhalo', 'n_particles', 'bound_fraction', 'm_vir_msun', 'log_m_vir'],
      numericColumns: ['id', 'parent_id', 'n_particles', 'bound_fraction', 'm_vir_msun', 'log_m_vir'],
      rows: [
        { id: 0, parent_id: null, is_subhalo: 'false', n_particles: 1100, bound_fraction: 0.96, m_vir_msun: 1.2e12, log_m_vir: 12.08 },
        { id: 1, parent_id: 0, is_subhalo: 'true', n_particles: 90, bound_fraction: 0.90, m_vir_msun: 1.2e11, log_m_vir: 11.08 },
        { id: 2, parent_id: 0, is_subhalo: 'true', n_particles: 30, bound_fraction: 0.85, m_vir_msun: 1.2e10, log_m_vir: 10.08 },
      ],
      rowCount: 3,
      metadata: {},
      summary: 'rockstar_mw_lstar_halos.csv (3 rows)',
    };
    const ptsExport = extractUploadedShmfPoints(exportCsvDs, hostMass);
    assert.equal(ptsExport.length, 2);
    assert.ok(Math.abs(ptsExport[0].logMu - (-2.0)) < 1e-6);
    assert.ok(Math.abs(ptsExport[0].logCount - Math.log10(2)) < 1e-6);
    assert.ok(Math.abs(ptsExport[1].logMu - (-1.0)) < 1e-6);
    assert.ok(Math.abs(ptsExport[1].logCount - 0) < 1e-6);

    const msubDs: UploadedToolkitDataset = {
      filename: 'subhalos.csv',
      format: 'csv',
      columns: ['m_sub'],
      numericColumns: ['m_sub'],
      rows: [{ m_sub: 1.2e10 }, { m_sub: 6.0e10 }],
      rowCount: 2,
      metadata: {},
      summary: 'subhalos.csv (2 rows)',
    };
    const ptsMsub = extractUploadedShmfPoints(msubDs, hostMass);
    assert.equal(ptsMsub.length, 2);
    assert.ok(ptsMsub[0].logMu < -1.5 && ptsMsub[0].logMu > -2.5);

    const preBinnedDs: UploadedToolkitDataset = {
      filename: 'shmf.csv',
      format: 'csv',
      columns: ['log_mu', 'cumulative_count', 'dn_dlog_mu'],
      numericColumns: ['log_mu', 'cumulative_count', 'dn_dlog_mu'],
      rows: [
        { log_mu: -2.0, cumulative_count: 12, dn_dlog_mu: 40 },
        { log_mu: -1.2, cumulative_count: 2, dn_dlog_mu: 5 },
        { log_mu: -0.8, cumulative_count: 0, dn_dlog_mu: 0 },
      ],
      rowCount: 3,
      metadata: {},
      summary: 'shmf.csv (3 rows)',
    };
    const ptsBinned = extractUploadedShmfPoints(preBinnedDs, hostMass);
    assert.equal(ptsBinned.length, 2, 'zero-count bin must be skipped');
    assert.ok(Math.abs(ptsBinned[0].logCount - Math.log10(12)) < 1e-6);
  });

  it('mounts in happy-dom: single-solve deep-link, upstream panel render/reset, roving tabindex, aria-pressed, and upload/HDF5 UX', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      const origGetRect = HTMLCanvasElement.prototype.getBoundingClientRect;
      const drawnArcs: Array<{ x: number; y: number; fill: string }> = [];
      const drawnTexts: string[] = [];
      let currentFill = '';

      HTMLCanvasElement.prototype.getBoundingClientRect = function () {
        return {
          width: 840,
          height: 340,
          top: 0,
          left: 0,
          right: 840,
          bottom: 340,
          x: 0,
          y: 0,
          toJSON() {},
        } as DOMRect;
      };
      HTMLCanvasElement.prototype.getContext = function () {
        return {
          setTransform() {},
          clearRect() {},
          fillRect() {},
          strokeRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          arc(x: number, y: number) {
            drawnArcs.push({ x, y, fill: currentFill });
          },
          closePath() {},
          stroke() {},
          fill() {},
          setLineDash() {},
          fillText(txt: string) {
            drawnTexts.push(txt);
          },
          measureText(txt: string) {
            return { width: txt.length * 6 };
          },
          save() {},
          restore() {},
          set fillStyle(val: string) {
            currentFill = val;
          },
          get fillStyle() {
            return currentFill;
          },
        } as unknown as CanvasRenderingContext2D;
      } as unknown as typeof HTMLCanvasElement.prototype.getContext;

      const runCalls: Array<Record<string, unknown>> = [];
      const upstreamCalls: Array<Record<string, unknown>> = [];
      const notifications: Array<[string, string | undefined]> = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/rockstar/status')) {
          return new Response(
            JSON.stringify({
              native_engine: 'cgs-core::rockstar_toolkit',
              native_available: true,
              rockstar_available: false,
              consistent_trees_available: false,
              ytree_available: true,
              ytree_version: '3.3.1',
              halotools_available: false,
              halotools_version: null,
              pynbody_available: true,
              pynbody_version: '2.8.0',
              external_bridge_ready: true,
              engine_mode: 'Native Rust, Python halo/merger-tree packages detected',
              env_group: 'cgm',
              install_command: 'pip install ytree',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({
              uv_available: true,
              groups: [{ id: 'cgm', state: 'ready', packages: [] }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/rockstar/run')) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          runCalls.push(parsed);
          return new Response(
            JSON.stringify(buildMockRockstarResponse((parsed.preset_id as string) ?? 'mw_lstar')),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/rockstar/upstream')) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          upstreamCalls.push(parsed);
          return new Response(
            JSON.stringify({
              ok: true,
              toolkit: 'rockstar',
              engine_mode: 'upstream',
              upstream_available: true,
              env_group: 'cgm',
              package: 'ytree + pynbody',
              version: '3.3.1',
              summary: {
                m_tot_msun: 1.2e12,
                v_max_kms: 194.2,
                spin_parameter_pynbody: 0.037,
                ytree_arbor_ready: true,
              },
              warnings: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkit-upload/inspect')) {
          return new Response(
            JSON.stringify({
              h5py_available: false,
              h5_groups: [],
              h5_datasets: [],
              summary: 'HDF5 verified without h5py',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      try {
        const modal = new RockstarToolkitModal({
          onNotify: (msg, sub) => notifications.push([msg, sub]),
        });

        // 1. Deep-linked open({ presetId: 'coma_cluster' }) must fire ONE /run call
        await modal.open({ presetId: 'coma_cluster' });
        assert.equal(runCalls.length, 1, 'deep-link open must issue only a single /run request');
        assert.equal(runCalls[0].preset_id, 'coma_cluster');
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // 2. Roving tabindex initialized immediately & synchronized across switchTab()
        const tabPhase = modal.el.querySelector<HTMLButtonElement>('#rockstar-tab-phase')!;
        const tabShmf = modal.el.querySelector<HTMLButtonElement>('#rockstar-tab-shmf')!;
        assert.equal(tabPhase.getAttribute('tabindex'), '0');
        assert.equal(tabShmf.getAttribute('tabindex'), '-1');

        tabShmf.click();
        assert.equal(tabPhase.getAttribute('aria-selected'), 'false');
        assert.equal(tabPhase.getAttribute('tabindex'), '-1');
        assert.equal(tabShmf.getAttribute('aria-selected'), 'true');
        assert.equal(tabShmf.getAttribute('tabindex'), '0');

        // 3. Export format tabs track aria-pressed + .is-active
        const cfgBtn = modal.el.querySelector<HTMLButtonElement>('[data-export-tab="cfg"]')!;
        const pyBtn = modal.el.querySelector<HTMLButtonElement>('[data-export-tab="py"]')!;
        assert.equal(cfgBtn.getAttribute('aria-pressed'), 'true');
        assert.equal(pyBtn.getAttribute('aria-pressed'), 'false');
        pyBtn.click();
        assert.equal(cfgBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(pyBtn.getAttribute('aria-pressed'), 'true');
        assert.ok(pyBtn.classList.contains('is-active'));

        // 4. Without a catalog file, Run Upstream measures the halo on screen: the same /run, package required
        await new Promise((r) => setTimeout(r, 10));
        const runUpBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')!;
        runUpBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(upstreamCalls.length, 0);
        assert.equal(runCalls.at(-1)?.engine_mode, 'upstream');

        // With one, the file goes to ytree / pynbody and its summary shows in [data-slot="upstream-panel"]
        const internals = modal as unknown as { uploadedRawBase64: string | null };
        internals.uploadedRawBase64 = 'AAAA';
        runUpBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        internals.uploadedRawBase64 = null;
        assert.equal(upstreamCalls.length, 1);
        const upPanel = modal.el.querySelector<HTMLElement>('[data-slot="upstream-panel"]')!;
        assert.equal(upPanel.hidden, false);
        assert.ok(upPanel.textContent?.includes('ytree + pynbody'));
        assert.ok(upPanel.textContent?.includes('194.2'));
        const badge = modal.el.querySelector<HTMLElement>('[data-slot="engine"]')!;
        assert.ok(badge.textContent?.includes('Real Upstream'));

        // 5. Parameter edit clears upstreamResult & hides upstream panel (no stale exportJson)
        const runBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!;
        runBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(upPanel.hidden, true);
        assert.ok(badge.textContent?.includes('Analytical Preview'));

        // 6. Upload exportCsv() file -> plots orange SHMF markers & forwards uploaded_rows to /run
        const csvText = [
          'id,parent_id,is_subhalo,n_particles,bound_fraction,m_vir_msun,log_m_vir',
          '0,,false,1100,0.96,1.2e12,12.08',
          '1,0,true,90,0.90,9.6e10,10.98',
          '2,0,true,40,0.85,2.4e10,10.38',
        ].join('\n');
        const csvFile = new File([csvText], 'rockstar_halos.csv', { type: 'text/csv' });
        drawnArcs.length = 0;
        drawnTexts.length = 0;
        await (modal as unknown as { handleUploadedFile(f: File): Promise<void> }).handleUploadedFile(csvFile);
        assert.ok(
          drawnArcs.some((a) => a.fill === '#f97316'),
          'Uploaded catalog should plot orange markers on SHMF canvas',
        );
        assert.ok(
          drawnTexts.some((t) => t.includes('Orange: Uploaded Catalog')),
          'SHMF canvas must include uploaded catalog legend',
        );
        const lastRun = runCalls[runCalls.length - 1];
        assert.ok(Array.isArray(lastRun.uploaded_rows) && (lastRun.uploaded_rows as unknown[]).length === 3);

        // 7. HDF5 upload without server h5py rejects cleanly instead of reporting Loaded with 0 rows
        const h5Header = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
        const h5File = new File([h5Header], 'snapshot_099.hdf5', { type: 'application/octet-stream' });
        await (modal as unknown as { handleUploadedFile(f: File): Promise<void> }).handleUploadedFile(h5File);
        const uploadStatus = modal.el.querySelector<HTMLElement>('[data-slot="upload-status"]')!;
        assert.ok(uploadStatus.textContent?.includes('Upload error'));
        assert.ok(notifications.some(([msg]) => msg.includes('HDF5')));

        modal.close();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getContext = origGetCtx;
        HTMLCanvasElement.prototype.getBoundingClientRect = origGetRect;
      }
    });
  });
});
