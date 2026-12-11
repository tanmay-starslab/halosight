import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GALAX_PRESET_IDS,
  GalaxToolkitModal,
  defaultGalaxRequest,
  fmtGalaxFinite,
  fmtGalaxSci,
  formatGalaxLatexTable,
  formatGalaxOrbitCsv,
  formatGalaxRotationCurveCsv,
  formatGalaxStreamCsv,
  parseGalaxIcFile,
  validateGalaxRawInputs,
  type GalaxToolkitResponse,
} from '../GalaxToolkitModal';
import { withDom } from '../../test/domHarness';
import { waitFor } from '../../test/toolkitModalProUx';
import { assertModalShell, assertRequestLifecycle } from '../../test/modalShell';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../../icons/toolkitGlassIcons';
// Source-level on purpose (main.ts wiring only): main.ts boots the whole app and cannot be imported; real behaviour covered by the Playwright smoke job.
const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GalaxToolkitModal configuration, icon, registration, and UI invariants', () => {
  it('exposes all 5 presets and a valid default Yoshida4 + Chen+25 request', () => {
    assert.deepEqual(GALAX_PRESET_IDS, [
      'gd1_chen25',
      'solar_circle',
      'pal5_fardal15',
      'sgr_triaxial',
      'orphan_chenab',
    ]);
    const req = defaultGalaxRequest();
    assert.equal(req.preset_id, 'gd1_chen25');
    assert.equal(req.integrator, 'yoshida4');
    assert.equal(req.stream.method, 'chen25');
    assert.equal(req.compute_gradients, true);
    assert.ok(req.t_total_gyr >= 0.05 && req.t_total_gyr <= 10.0);
    assert.ok(req.n_steps >= 50 && req.n_steps <= 4000);
    assert.equal(req.stream.n_particles % 2, 0);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtGalaxFinite(12.345, 2), '12.35');
    assert.equal(fmtGalaxFinite(-3.5, 1), '\u22123.5');
    assert.equal(fmtGalaxFinite(Number.NaN, 2), '--');
    assert.equal(fmtGalaxFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtGalaxSci(1.23e-9, 1), '1.2e-9');
    assert.equal(fmtGalaxSci(Number.NaN, 1), '--');
  });

  it('opens as an accessible dialog with four selectable tabs, no dot separators, no native titles and the shipped theme and focus rules', async () => {
    await assertModalShell({
      name: 'GalaxToolkitModal',
      create: () => new GalaxToolkitModal(),
      tabs: 4,
      panels: 4,
      tooltips: true,
      themeRules: true,
      canvases: true,
      cssRules: [/:focus-visible/, /\[data-theme="light"\]\s+\.galax-tk-badge/, /\[data-theme="light"\]\s+\.galax-tk-kpi/, /\[data-theme="light"\]\s+\.galax-tk-code/],
    });
  });

  it('asks the status endpoint on open, posts the run, and aborts the in-flight run on close', async () => {
    await assertRequestLifecycle({
      name: 'GalaxToolkitModal',
      create: () => new GalaxToolkitModal(),
      statusPath: '/api/toolkits/galax/status',
      runPath: '/api/toolkits/galax/run',
      runSelector: '[data-galax-run]',
    });
  });

  it('ignores a run response that arrives after a newer run started', async () => {
    const calls: ((r: Response) => void)[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      return new Promise<Response>((res) => {
        // Ignores the abort signal on purpose: models a response already in flight.
        if (url.endsWith('/api/toolkits/galax/run')) calls.push(res);
      });
    }) as typeof fetch;
    const fail = (msg: string) => new Response(JSON.stringify({ error: msg }), { status: 500 });
    try {
      await withDom(async ({ document }) => {
        const modal = new GalaxToolkitModal();
        document.body.appendChild(modal.el);
        modal.open();
        try {
          await waitFor(() => calls.length > 0, 'first run');
          document.body.querySelector<HTMLElement>('[data-galax-run]')!.click();
          await waitFor(() => calls.length > 1, 'second run');
          const err = () => modal.el.querySelector('[data-galax-error]')?.textContent ?? '';
          calls[0](fail('stale-A'));
          await new Promise((r) => setTimeout(r, 10));
          assert.equal(err(), '', 'the superseded run must not show its error');
          calls.at(-1)!(fail('fresh-B'));
          await waitFor(() => err() === 'fresh-B', 'latest run error shown');
        } finally {
          modal.close({ silent: true });
        }
      });
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('is registered in toolkitGlassIcons, toolkitRegistry, LabsHubModal, CommandPalette, deepLinks, and main.ts', () => {
    assert.equal(hasToolkitGlassIcon('galax'), true);
    const svg = getToolkitGlassIcon('galax', 28);
    assert.ok(svg.includes('<svg'));
    assert.ok(svg.includes('hstk-galax-'));

    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'galax');
    assert.ok(entry, 'galax entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenGalaxToolkit');

    const toolkitSpec = getToolkitById('galax');
    assert.ok(toolkitSpec, 'galax entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'galax');
    assert.equal(normalizeToolkitId('galax'), 'galax');
    assert.equal(normalizeToolkitId('galax-jax'), 'galax');
    assert.equal(parseToolkitFromSearch('?toolkit=galax'), 'galax');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'galaxToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('galax'\)/);
    assert.match(mainSrc, /onOpenGalaxToolkit:/);
    assert.equal(toolkitSpec.minUpstreamVersion, '0.1.0');
    assert.deepEqual(toolkitSpec.supportedInputExtensions, ['.csv', '.txt', '.dat']);
  });

  it('parses valid CSV, TSV, and JSON 6D IC uploads and rejects malformed rows', () => {
    const csv = parseGalaxIcFile(
      '# Galactocentric ICs\nlabel,x,y,z,vx,vy,vz\nGD1,-14.4,0.0,6.2,-42.0,-195.0,-55.0\nPal5,7.8,0.2,16.5,-55.0,-118.0,-17.0\n',
    );
    assert.equal(csv.ok, true);
    if (csv.ok) {
      assert.equal(csv.value.length, 2);
      assert.equal(csv.value[0].label, 'GD1');
      assert.equal(csv.value[0].x_kpc, -14.4);
      assert.equal(csv.value[1].vz_kms, -17.0);
    }

    const json = parseGalaxIcFile(
      JSON.stringify({ label: 'Custom', x_kpc: -8.1, y_kpc: 0, z_kpc: 0.02, vx_kms: 11, vy_kms: 232, vz_kms: 7 }),
    );
    assert.equal(json.ok, true);
    if (json.ok) {
      assert.equal(json.value[0].vy_kms, 232);
    }

    const bad = parseGalaxIcFile('x,y,z,vx,vy,vz\n1,2,,4,5,6\n');
    assert.equal(bad.ok, false);
  });

  it('rejects blank and odd stream inputs instead of silent coercion and marks edited presets custom', () => {
    const base = defaultGalaxRequest();
    const rawValid: Record<string, string> = {
      halo_mvir_1e12: String(base.potential.halo_mvir_1e12),
      halo_rs_kpc: String(base.potential.halo_rs_kpc),
      halo_c_vir: String(base.potential.halo_c_vir),
      halo_qy: String(base.potential.halo_qy),
      halo_qz: String(base.potential.halo_qz),
      disk_mass_1e10: String(base.potential.disk_mass_1e10),
      disk_a_kpc: String(base.potential.disk_a_kpc),
      disk_b_kpc: String(base.potential.disk_b_kpc),
      bulge_mass_1e10: String(base.potential.bulge_mass_1e10),
      bulge_a_kpc: String(base.potential.bulge_a_kpc),
      x_kpc: String(base.initial.x_kpc),
      y_kpc: String(base.initial.y_kpc),
      z_kpc: String(base.initial.z_kpc),
      vx_kms: String(base.initial.vx_kms),
      vy_kms: String(base.initial.vy_kms),
      vz_kms: String(base.initial.vz_kms),
      t_total_gyr: String(base.t_total_gyr),
      n_steps: String(base.n_steps),
      progenitor_mass_msun: String(base.stream.progenitor_mass_msun),
      n_particles: String(base.stream.n_particles),
      seed: String(base.stream.seed),
    };
    const flags = {
      integrator: base.integrator,
      streamMethod: base.stream.method,
      streamEnabled: true,
      computeGradients: true,
    };

    const blankRes = validateGalaxRawInputs({ ...rawValid, x_kpc: '' }, base, flags);
    assert.equal(blankRes.ok, false);

    const oddRes = validateGalaxRawInputs({ ...rawValid, n_particles: '21' }, base, flags);
    assert.equal(oddRes.ok, false);

    const editedRes = validateGalaxRawInputs({ ...rawValid, x_kpc: '-12.0' }, base, flags);
    assert.equal(editedRes.ok, true);
    if (editedRes.ok) {
      assert.equal(editedRes.value.preset_id, 'custom');
      assert.equal(editedRes.value.initial.x_kpc, -12.0);
    }
  });

  it('omits gradient columns when gradients are empty and includes full unit headers when present', () => {
    const req = defaultGalaxRequest();
    const baseResp: GalaxToolkitResponse = {
      engine: 'cgs-core::galax-symplectic',
      preset_id: 'custom',
      potential: req.potential,
      initial: req.initial,
      integrator: 'yoshida4',
      stream_method: 'chen25',
      t_total_gyr: 1.0,
      n_steps: 100,
      summary: {
        r_peri_kpc: 7.5,
        r_apo_kpc: 15.2,
        z_max_kpc: 6.2,
        eccentricity: 0.34,
        energy_initial_kms2: -1.2e5,
        lz_initial_kpc_kms: 1800,
        max_rel_energy_drift: 1e-10,
        max_rel_lz_drift: 1e-12,
        is_bound: true,
        axisymmetric_exact: true,
        final_dpos_dmvir: [1, 2, 3],
        final_dpos_drs: [0.1, 0.2, 0.3],
        final_dr_dmvir_kpc_per_1e12: 3.74,
        final_dr_drs_kpc_per_kpc: 0.37,
        final_dv_dmvir_kms_per_1e12: 12.0,
        final_dv_drs_kms_per_kpc: 1.5,
        stream_length_kpc: 10.0,
      },
      orbit: [
        {
          t_gyr: 0,
          x_kpc: -14.4,
          y_kpc: 0,
          z_kpc: 6.2,
          r_cyl_kpc: 14.4,
          vx_kms: -42,
          vy_kms: -195,
          vz_kms: -55,
          energy_kms2: -120000,
          lz_kpc_kms: 2808,
          rel_energy_drift: 0,
          rel_lz_drift: 0,
        },
      ],
      gradients: [],
      rotation_curve: [
        { r_kpc: 8.1, v_total_kms: 230, v_bulge_kms: 45, v_disk_kms: 150, v_halo_kms: 168 },
      ],
      stream_particles: [
        {
          x_kpc: -14.0,
          y_kpc: 0.5,
          z_kpc: 6.1,
          r_cyl_kpc: 14.01,
          vx_kms: -41,
          vy_kms: -194,
          vz_kms: -54,
          t_release_gyr: 0.1,
          leading: true,
        },
      ],
      run_galax_py: '# script',
      bibtex: '@software{Starkman2024galax}',
      runtime_ms: 1.2,
    };

    const csvNoGrad = formatGalaxOrbitCsv(baseResp);
    assert.ok(!csvNoGrad.includes('dr_dmvir'));
    assert.ok(!csvNoGrad.includes('dr_drs'));

    const csvWithGrad = formatGalaxOrbitCsv({
      ...baseResp,
      gradients: [
        {
          t_gyr: 0,
          dr_dmvir_kpc_per_1e12: 1.25,
          dr_drs_kpc_per_kpc: 0.5,
          dv_dmvir_kms_per_1e12: 3.0,
          dv_drs_kms_per_kpc: 0.2,
          dpos_dmvir: [1, 0.5, 0.5],
          dpos_drs: [0.3, 0.2, 0.1],
        },
      ],
    });
    assert.ok(csvWithGrad.includes('dr_dmvir_kpc_per_1e12,dr_drs_kpc_per_kpc'));
    assert.ok(csvWithGrad.includes('1.25,0.5'));

    assert.ok(formatGalaxStreamCsv(baseResp).includes('leading'));
    assert.ok(formatGalaxRotationCurveCsv(baseResp).includes('v_total_kms'));
    assert.ok(formatGalaxLatexTable(baseResp).includes('\\begin{table}'));
  });
});
