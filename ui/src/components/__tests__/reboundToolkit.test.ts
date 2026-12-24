import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { assertModalShell } from '../../test/modalShell';
import { mounted } from '../../test/toolkitModalProUx';
import { ReboundToolkitModal } from '../ReboundToolkitModal';
import {
  buildReboundCsvExport,
  buildReboundJsonExport,
  DEFAULT_REBOUND_PARAMS,
  formatFinite,
  formatSci,
  parseCustomBodiesText,
  type ReboundToolkitResponse,
} from '../ReboundToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, generateCanonicalDeckPreview } from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('ReboundToolkitModal helpers, registration, and UI invariants', () => {
  it('formats scientific and finite numbers safely and rejects NaN/Inf', () => {
    assert.equal(formatSci(Number.NaN), 'N/A');
    assert.equal(formatSci(Number.POSITIVE_INFINITY), 'N/A');
    assert.equal(formatSci(0), '0.00');
    assert.equal(formatSci(1.25e-6, 2), '1.25e\u22126');
    assert.equal(formatFinite(-0.1234, 3), '\u22120.123');
    assert.equal(formatFinite(null), 'N/A');
    assert.equal(formatFinite(Number.NaN), 'N/A');
  });

  it('provides physically bounded default REBOUND studio parameters', () => {
    assert.equal(DEFAULT_REBOUND_PARAMS.preset, 'exoplanet_resonant');
    assert.equal(DEFAULT_REBOUND_PARAMS.integrator, 'whfast');
    assert.ok(DEFAULT_REBOUND_PARAMS.t_end >= 1 && DEFAULT_REBOUND_PARAMS.t_end <= 5000);
    assert.ok(DEFAULT_REBOUND_PARAMS.dt > 0 && DEFAULT_REBOUND_PARAMS.dt <= 1);
    assert.equal(DEFAULT_REBOUND_PARAMS.enable_megno, true);
  });

  it('registers ReboundToolkitModal cleanly in toolkitRegistry, LabsHubModal, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'rebound-toolkit');
    assert.ok(entry, 'rebound-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenReboundToolkit');

    const spec = getToolkitById('rebound');
    assert.ok(spec, 'rebound entry missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'rebound-toolkit');
    assert.equal(spec.canonicalDeckFilename, 'run_rebound.py');

    const preview = generateCanonicalDeckPreview(spec, { objectName: 'TRAPPIST-1' });
    assert.ok(preview.includes('import rebound'));
    assert.ok(preview.includes('sim.init_megno()'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'reboundToolkit'/);
    assert.match(mainSrc, /onOpenReboundToolkit:\s*\(\)\s*=>\s*openReboundToolkit\(\)/);
    assert.match(mainSrc, /case\s+'rebound-toolkit':/);
    assert.ok(
      !mainSrc.includes('const dlToolkit'),
      'main.ts must not duplicate ?toolkit= routing outside workspaceRouter.getActiveToolkit()',
    );
  });

  it('meets WCAG 2.2 AA, AbortController teardown, popout hygiene, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/ReboundToolkitModal.ts');

    // Zero raw $...$ LaTeX in canvas fillText()
    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    // Backdrop z-index must use unified --z-modal token
    assert.match(
      modalSrc,
      /\.rebound-tk-backdrop\s*\{[\s\S]*?z-index:\s*var\(--z-modal(?:,\s*\d+)?\)/,
      '.rebound-tk-backdrop must use var(--z-modal)',
    );

    // Accessibility, Dual-Engine badge, AbortController + monotonic guard, popout URL cleanup
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /e\.key\s*===\s*'Escape'/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('step'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('lab'\)/);

    // Non-snapping slider steps for all presets (dt=0.025, inc=1.77, ecc=0.056)

    // WAI-ARIA Tabs parity: roving tabindex + Left/Right/Home/End keyboard navigation
    assert.match(modalSrc, /e\.key\s*===\s*'ArrowRight'/);
    assert.match(modalSrc, /e\.key\s*===\s*'ArrowLeft'/);
    assert.match(modalSrc, /setAttribute\('tabindex'/);

    // Managed dyn env status probe, honest provenance, 1-click install, exports, warnings, error clearing
    assert.match(modalSrc, /\/api\/toolkits\/rebound\/status/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="upload-ic"/);
    assert.match(modalSrc, /data-ctrl="tracked_body_index"/);
    assert.match(modalSrc, /data-ctrl="engine_mode"/);
    assert.match(modalSrc, /data-slot="warnings"/);
    assert.match(modalSrc, /data-slot="error"/);
    assert.match(modalSrc, /clearStaleResultsOnError/);
    assert.match(modalSrc, /errJson\?\.error/);
  });

  it('parses custom Cartesian and Keplerian N-body CSV/JSON initial conditions and rejects invalid files', () => {
    const cartCsv = [
      'name,mass,x,y,z,vx,vy,vz',
      'Star,1.0,0,0,0,0,0,0',
      'Planet b,0.001,1.0,0,0,0,1.0,0',
      'Planet c,0.0005,2.0,0,0,0,0.707,0',
    ].join('\n');
    const cartBodies = parseCustomBodiesText('system.csv', cartCsv);
    assert.equal(cartBodies.length, 3);
    assert.equal(cartBodies[0].name, 'Star');
    assert.equal(cartBodies[1].x, 1.0);
    assert.equal(cartBodies[2].vy, 0.707);

    const kepJson = JSON.stringify({
      bodies: [
        { name: 'Primary', mass: 1.0 },
        { name: 'Outer', mass: 1e-3, a: 2.5, e: 0.15, inc_deg: 12.0 },
      ],
    });
    const kepBodies = parseCustomBodiesText('triple.json', kepJson);
    assert.equal(kepBodies.length, 2);
    assert.equal(kepBodies[1].a, 2.5);
    assert.equal(kepBodies[1].e, 0.15);
    assert.equal(kepBodies[1].inc_deg, 12.0);

    assert.throws(() => parseCustomBodiesText('empty.csv', ''), /empty/i);
    assert.throws(
      () => parseCustomBodiesText('one.json', JSON.stringify([{ name: 'Solo', mass: 1.0 }])),
      /at least 2 bodies/i,
    );
    assert.throws(
      () =>
        parseCustomBodiesText(
          'zero.json',
          JSON.stringify([
            { name: 'Zero', mass: 0.0 },
            { name: 'P', mass: 1e-3, a: 1.0 },
          ]),
        ),
      /mass > 0/i,
    );
  });

  it('does not present an orbit that lost its energy as a physical result', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      try {
        for (const [dE, reliable] of [[1.32, false], [2e-6, true]] as const) {
          const res = {
            preset: 'exoplanet_resonant', time_unit: 'yr', length_unit: 'AU', time: [], rel_energy_error: [], rel_angmom_error: [],
            megno_series: [], megno_mean_series: [], warnings: [], run_rebound_py: '', bibtex: '', elapsed_ms: 1,
            bodies: [{
              name: 'Planet d', mass: 1e-5, color: '#fff', x: [], y: [], z: [],
              a_series: [], e_series: [], inc_deg_series: [], omega_deg_series: [], big_omega_deg_series: [],
              final_elements: { a: 626478, e: 0.5, inc_deg: 1, omega_deg: 1, big_omega_deg: 1, kozai_integral: 1 },
            }],
            execution_mode: 'analytical_preview', tracked_body_index: 1,
            diagnostics: {
              total_steps: 2500, max_rel_energy_error: dE, max_rel_angmom_error: 8e-11, megno_mean_final: 354.06,
              chaos_regime: 'Chaotic', lyapunov_time: 7.06, tracked_body_name: 'Planet d', kozai_e_min: 0.028, kozai_e_max: 2.49,
            },
          };
          globalThis.fetch = (async (input: RequestInfo | URL) =>
            String(input).includes('/rebound/run')
              ? new Response(JSON.stringify(res), { status: 200 })
              : new Response('{}', { status: 503 })) as typeof fetch;
          const modal = new ReboundToolkitModal();
          modal.open();
          await new Promise((r) => setTimeout(r, 250));
          const kpis = modal.el.querySelector('[data-slot="kpis"]')!.textContent!;
          const warning = modal.el.querySelector('[data-slot="warnings"]')!.textContent!;
          assert.equal(kpis.includes('Chaotic'), reliable);
          assert.equal(kpis.includes('2.490'), reliable);
          assert.equal(modal.el.textContent!.includes('626478'), reliable, 'final elements table');
          assert.equal(/not reliable: energy drifted by 1\.32/.test(warning), !reliable, warning);
          modal.close();
        }
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('builds CSV and JSON exports with trajectories, orbital elements, and provenance', () => {
    const sampleResp: ReboundToolkitResponse = {
      preset: 'binary_smbh_disk',
      preset_label: 'Binary SMBH & Circumbinary Disk',
      integrator: 'velocity_verlet',
      integrator_label: 'Velocity-Verlet (Cartesian Leapfrog KDK)',
      length_unit: 'pc',
      time_unit: 'kyr',
      mass_unit: '10^8 M_sun',
      t_end: 10.0,
      dt: 0.05,
      times: [0.0, 5.0, 10.0],
      rel_energy_error: [0.0, 1e-6, -2e-6],
      rel_angmom_error: [0.0, 1e-13, 2e-13],
      megno_series: [0.0, 1.8, 2.0],
      megno_mean_series: [0.0, 1.7, 1.95],
      bodies: [
        {
          name: 'SMBH Primary',
          color: '#f43f5e',
          mass: 0.6,
          x: [0, 0.1, 0.2],
          y: [0, -0.1, -0.2],
          z: [0, 0, 0],
          final_elements: null,
          a_series: [],
          e_series: [],
          inc_deg_series: [],
          omega_deg_series: [],
          big_omega_deg_series: [],
        },
        {
          name: 'Disk Ring 2.8 pc',
          color: '#38bdf8',
          mass: 1e-6,
          x: [2.8, 2.7, 2.6],
          y: [0, 0.5, 1.0],
          z: [0, 0.01, 0.02],
          final_elements: {
            a: 2.81,
            e: 0.03,
            inc_deg: 8.0,
            omega_deg: 22.9,
            big_omega_deg: 11.5,
            kozai_integral: 0.989,
          },
          a_series: [2.8, 2.805, 2.81],
          e_series: [0.03, 0.031, 0.03],
          inc_deg_series: [8.0, 8.01, 8.0],
          omega_deg_series: [22.9, 23.0, 22.9],
          big_omega_deg_series: [11.5, 11.5, 11.5],
        },
      ],
      diagnostics: {
        total_steps: 200,
        effective_dt: 0.05,
        energy_initial: -0.12,
        energy_final: -0.12,
        max_rel_energy_error: 2e-6,
        rms_rel_energy_error: 1.3e-6,
        angmom_initial: 0.24,
        angmom_final: 0.24,
        max_rel_angmom_error: 2e-13,
        megno_final: 2.0,
        megno_mean_final: 1.95,
        chaos_regime: 'Quasi-Periodic (Regular)',
        lyapunov_time: null,
        tracked_body_name: 'Disk Ring 2.8 pc',
        kozai_e_min: 0.03,
        kozai_e_max: 0.031,
        kozai_inc_min_deg: 8.0,
        kozai_inc_max_deg: 8.01,
      },
      run_rebound_py: 'import rebound\n',
      bibtex: '@ARTICLE{Rein2012}',
      presets: [],
      external_bridge: {
        available: false,
        python_path: null,
        rebound_version: null,
        engine_mode: 'Analytical Preview',
        install_hint: 'Install dyn env',
        env_group: 'dyn',
      },
      elapsed_ms: 4.2,
      execution_mode: 'analytical_preview',
      tracked_body_index: 1,
      warnings: ['Step budget cap coarsened effective dt'],
    };

    const csv = buildReboundCsvExport(sampleResp);
    assert.ok(csv.includes('t_kyr,rel_energy_error,rel_angmom_error,megno_mean'));
    assert.ok(csv.includes('Disk_Ring_2_8_pc_a_pc'));
    assert.ok(csv.includes('Disk_Ring_2_8_pc_e'));
    assert.equal(csv.trim().split('\n').length, 4);

    const json = buildReboundJsonExport(sampleResp) as {
      provenance: { execution_mode: string; env_group: string };
      warnings: string[];
    };
    assert.equal(json.provenance.execution_mode, 'analytical_preview');
    assert.equal(json.provenance.env_group, 'dyn');
    assert.equal(json.warnings.length, 1);

    const bad = { ...sampleResp, diagnostics: { ...sampleResp.diagnostics, max_rel_energy_error: 1.32 } };
    assert.match(buildReboundCsvExport(bad), /^# This orbit is not reliable/);
    assert.match((buildReboundJsonExport(bad).warnings as string[])[0], /not reliable/);
  });
  it('mounts as a labelled dialog with tabs, a live region, data-tooltip hints and no dot separators or native titles', async () => {
    await assertModalShell({ name: 'ReboundToolkitModal', create: () => new ReboundToolkitModal(), tabs: 4, liveRegion: true, tooltips: false });
  });
  it('renders non-snapping slider steps and limits, and roving tabindex on the tabs', async () => {
    await mounted(
      { name: 'ReboundToolkitModal', create: () => new ReboundToolkitModal(), runPath: '/api/__shell__/run', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
      'pending',
      async (body) => {
        await new Promise((r) => setTimeout(r, 20));
        const attrs = (id: string) => {
          const el = body.querySelector(`[id="${id}"]`);
          assert.ok(el, `#${id} rendered`);
          return ['step', 'max'].map((a) => el.getAttribute(a));
        };
        assert.deepEqual(attrs('rebound-dt'), ['0.001', '2.0']);
        assert.deepEqual(attrs('rebound-inc'), ['0.01', '180']);
        assert.deepEqual(attrs('rebound-ecc'), ['0.001', '0.95']);
        assert.deepEqual(attrs('rebound-tend'), ['1', '5000']);
        const tabindex = Array.from(body.querySelectorAll('[role="tab"]')).map((t) => t.getAttribute('tabindex'));
        assert.ok(tabindex.includes('0') && tabindex.includes('-1'), 'roving tabindex');
      },
    );
  });
});
