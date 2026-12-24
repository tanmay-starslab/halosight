import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  LENSTRONOMY_PRESETS,
  LenstronomyToolkitModal,
  buildLenstronomyRunPayload,
  fmtDelayDays,
  fmtFinite,
  fmtMassSci,
  normalizeLenstronomyPresetId,
  parseObservedLensTableText,
  serializeLenstronomyCsv,
  serializeLenstronomyJson,
  serializeLenstronomyLatex,
  type LenstronomyPresetId,
  type LenstronomyResponse,
} from '../LenstronomyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById } from '../../lib/toolkitRegistry';
import { withDom } from '../../test/domHarness';
import { assertModalShell, assertRequestLifecycle } from '../../test/modalShell';
import { waitFor } from '../../test/toolkitModalProUx';

// Source-level on purpose (canvas label colours, main.ts and registry wiring): happy-dom's stub 2D context cannot observe draws and main.ts cannot be imported; real behaviour covered by the Playwright smoke job.
const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('LenstronomyToolkitModal presets, formatting, WCAG invariants, and registration', () => {
  it('defines physically valid defaults for all 5 strong-lensing presets and normalizes aliases', () => {
    const expectedPresets: LenstronomyPresetId[] = [
      'rxj1131_quad',
      'he0435_cross',
      'slacs_einstein_ring',
      'wfi2033_subhalo',
      'b1608_double',
    ];

    for (const id of expectedPresets) {
      const p = LENSTRONOMY_PRESETS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.zLens) && p.zLens > 0);
      assert.ok(Number.isFinite(p.zSource) && p.zSource > p.zLens);
      assert.ok(Number.isFinite(p.h0KmsMpc) && p.h0KmsMpc >= 50 && p.h0KmsMpc <= 90);
      assert.ok(Number.isFinite(p.thetaE) && p.thetaE > 0.2);
      assert.ok(Number.isFinite(p.axisRatioQ) && p.axisRatioQ >= 0.25 && p.axisRatioQ <= 1.0);
      assert.ok(Number.isFinite(p.omegaM) && p.omegaM > 0.05 && p.omegaM < 1.0);
      assert.ok(Number.isFinite(p.subhaloC200) && p.subhaloC200 > 1.0);
      assert.ok(Number.isFinite(p.sourceAxisRatio) && p.sourceAxisRatio > 0.1 && p.sourceAxisRatio <= 1.0);
      assert.ok(Number.isFinite(p.sourcePaDeg));
      assert.ok(Number.isFinite(p.fovHalfArcsec) && p.fovHalfArcsec > 1.0);
    }

    assert.equal(LENSTRONOMY_PRESETS.he0435_cross.fovHalfArcsec, 2.8);
    assert.equal(LENSTRONOMY_PRESETS.he0435_cross.sourceAxisRatio, 0.85);
    assert.equal(LENSTRONOMY_PRESETS.slacs_einstein_ring.omegaM, 0.315);
    assert.equal(LENSTRONOMY_PRESETS.slacs_einstein_ring.fovHalfArcsec, 3.2);
    assert.equal(LENSTRONOMY_PRESETS.slacs_einstein_ring.subhaloC200, 16.0);
    assert.equal(LENSTRONOMY_PRESETS.wfi2033_subhalo.sourcePaDeg, -15.0);
    assert.equal(LENSTRONOMY_PRESETS.b1608_double.sourceAxisRatio, 0.70);

    assert.equal(normalizeLenstronomyPresetId('rxj1131'), 'rxj1131_quad');
    assert.equal(normalizeLenstronomyPresetId('einstein_cross'), 'he0435_cross');
    assert.equal(normalizeLenstronomyPresetId('slacs'), 'slacs_einstein_ring');
    assert.equal(normalizeLenstronomyPresetId('subhalo'), 'wfi2033_subhalo');
    assert.equal(normalizeLenstronomyPresetId('unknown_preset'), null);
  });

  it('formats KPI numbers, delays, and Einstein masses safely for non-finite inputs', () => {
    assert.equal(fmtFinite(1.634, 2, '"'), '1.63"');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');

    assert.equal(fmtDelayDays(91.42), '91.42 d');
    assert.equal(fmtDelayDays(142.34), '142.3 d');
    assert.equal(fmtDelayDays(-1), '--');
    assert.equal(fmtDelayDays(Number.NaN), '--');

    assert.equal(fmtMassSci(4.2e11), '4.20 × 10<sup>11</sup> M<sub>☉</sub>');
    assert.equal(fmtMassSci(0), '--');
    assert.equal(fmtMassSci(Number.NaN), '--');
  });

  it('opens as an accessible dialog on the studio backdrop with four tabs, no dot separators, no native titles and the shipped theme rules', async () => {
    await assertModalShell({
      name: 'LenstronomyToolkitModal',
      create: () => new LenstronomyToolkitModal(),
      tabs: 5,
      panels: 5,
      liveRegion: true,
      canvases: true,
      themeRules: true,
    });
  });

  it('toggles the open class and isOpen, wraps Tab inside the dialog and returns focus to the opener on close', async () => {
    await withDom(async ({ document }) => {
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();
      const modal = new LenstronomyToolkitModal();
      document.body.appendChild(modal.el);
      assert.ok(modal.el.classList.contains('modal-backdrop') && modal.el.classList.contains('lenstronomy-backdrop'));
      assert.ok(!modal.el.className.includes('studio-modal-backdrop'), 'Must use .modal-backdrop defined in studio.css');
      assert.equal(modal.isOpen(), false);
      modal.open();
      assert.equal(modal.isOpen(), true);
      assert.ok(modal.el.classList.contains('open'));
      const focusables = Array.from(modal.el.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex]')).filter((e) => !e.hasAttribute('disabled') && e.getAttribute('tabindex') !== '-1');
      const last = focusables[focusables.length - 1];
      last.focus();
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      window.dispatchEvent(tab);
      assert.equal(tab.defaultPrevented, true, 'Tab from the last control must be intercepted to wrap');
      assert.ok(modal.el.contains(document.activeElement), 'focus stays inside the dialog');
      modal.close({ silent: true });
      assert.equal(modal.isOpen(), false);
      assert.ok(!modal.el.classList.contains('open'));
      assert.equal(document.activeElement, opener, 'focus returns to the opener');
    });
  });

  it('roves tabindex with ArrowRight and ArrowLeft', async () => {
    await withDom(async ({ document }) => {
      const modal = new LenstronomyToolkitModal();
      document.body.appendChild(modal.el);
      modal.open();
      try {
        const tabs = () => Array.from(modal.el.querySelectorAll<HTMLElement>('[role="tab"]'));
        assert.deepEqual(tabs().map((t) => t.tabIndex), [0, -1, -1, -1, -1]);
        tabs()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        assert.deepEqual(tabs().map((t) => t.getAttribute('aria-selected')), ['false', 'true', 'false', 'false', 'false']);
        assert.deepEqual(tabs().map((t) => t.tabIndex), [-1, 0, -1, -1, -1]);
        tabs()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
        assert.equal(tabs()[0].getAttribute('aria-selected'), 'true');
      } finally {
        modal.close({ silent: true });
      }
    });
  });

  it('asks the status endpoint on open and aborts the in-flight status and run requests on close', async () => {
    await assertRequestLifecycle({
      name: 'LenstronomyToolkitModal',
      create: () => new LenstronomyToolkitModal(),
      statusPath: '/api/toolkits/lenstronomy/status',
      runPath: '/api/toolkits/lenstronomy/run',
    });
  });

  it('marks the run as a custom lens (preset null) once a slider is edited', async () => {
    const bodies: Record<string, unknown>[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/api/toolkits/lenstronomy/run')) bodies.push(JSON.parse(String(init?.body)));
      return new Promise<Response>(() => {});
    }) as typeof fetch;
    try {
      await withDom(async ({ document }) => {
        const modal = new LenstronomyToolkitModal();
        document.body.appendChild(modal.el);
        modal.open();
        try {
          await waitFor(() => bodies.length > 0, 'first run');
          assert.notEqual(bodies[0].preset, null, 'the opened preset is named');
          const n = bodies.length;
          const theta = modal.el.querySelector<HTMLInputElement>('[data-param="thetaE"]')!;
          theta.value = '1.3';
          theta.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => bodies.length > n, 'run after edit');
          assert.equal(bodies.at(-1)!.preset, null);
          assert.equal(bodies.at(-1)!.theta_e_arcsec, 1.3);
        } finally {
          modal.close({ silent: true });
        }
      });
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('widens the frame until every image is inside it, but not past a frame set by hand', async () => {
    const bodies: Array<Record<string, number>> = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/api/toolkits/lenstronomy/run')) return new Promise<Response>(() => {});
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const reach = body.theta_e_arcsec > 3 ? 5.3 : 1.7;
      return new Response(
        JSON.stringify({ images: [{ x_arcsec: 0.4, y_arcsec: -reach }], summary: {}, cosmology: {}, fov_half_arcsec: body.fov_half_arcsec }),
      );
    }) as typeof fetch;
    try {
      await withDom(async ({ document }) => {
        const modal = new LenstronomyToolkitModal();
        document.body.appendChild(modal.el);
        modal.open();
        const set = async (param: string, value: string) => {
          const el = modal.el.querySelector<HTMLInputElement>(`[data-param="${param}"]`)!;
          el.value = value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 200));
        };
        try {
          await waitFor(() => bodies.length > 0, 'first run');
          assert.equal(bodies.at(-1)!.fov_half_arcsec, 3.6, 'the preset keeps its own frame');
          await set('thetaE', '3.5');
          assert.ok(bodies.at(-1)!.fov_half_arcsec >= 5.3 * 1.1);
          assert.equal(modal.el.querySelector('[data-val="fovHalfArcsec"]')!.textContent, '6.0"');
          await set('fovHalfArcsec', '2');
          assert.equal(bodies.at(-1)!.fov_half_arcsec, 2);
        } finally {
          modal.close({ silent: true });
        }
      });
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('preserves hidden preset fields in POST payload when transitioning to custom edit', () => {
    const editedHe0435 = {
      ...LENSTRONOMY_PRESETS.he0435_cross,
      thetaE: 1.3,
      preset: null,
    };
    const hePayload = buildLenstronomyRunPayload(editedHe0435, 64);
    assert.equal(hePayload.preset, null);
    assert.equal(hePayload.theta_e_arcsec, 1.3);
    assert.equal(hePayload.omega_m, 0.30);
    assert.equal(hePayload.subhalo_c200, 20.0);
    assert.equal(hePayload.source_axis_ratio, 0.85);
    assert.equal(hePayload.source_pa_deg, 0.0);
    assert.equal(hePayload.fov_half_arcsec, 2.8);

    const editedSlacs = {
      ...LENSTRONOMY_PRESETS.slacs_einstein_ring,
      axisRatioQ: 0.9,
      preset: null,
    };
    const slacsPayload = buildLenstronomyRunPayload(editedSlacs, 48);
    assert.equal(slacsPayload.preset, null);
    assert.equal(slacsPayload.omega_m, 0.315);
    assert.equal(slacsPayload.subhalo_c200, 16.0);
    assert.equal(slacsPayload.source_axis_ratio, 0.80);
    assert.equal(slacsPayload.source_pa_deg, 35.0);
    assert.equal(slacsPayload.fov_half_arcsec, 3.2);
    assert.equal(slacsPayload.grid_size, 48);
  });

  it('is registered cleanly in LABS_HUB_CATALOG, toolkitRegistry, and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'lenstronomy-toolkit');
    assert.ok(entry, 'lenstronomy-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenLenstronomyToolkit');

    assert.equal(getToolkitById('lenstronomy')?.deepLinkLabId, 'lenstronomy-toolkit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'lenstronomyToolkit'/);
    assert.match(mainSrc, /onOpenLenstronomyToolkit:\s*\(\)\s*=>\s*openLenstronomyToolkit\(\)/);
    assert.match(mainSrc, /case 'lenstronomy-toolkit':/);
  });

  it('exposes honest engine badge, upload and export controls, subhalo (x,y) inputs and light-theme canvas labels', async () => {
    await withDom(async ({ document }) => {
      const modal = new LenstronomyToolkitModal();
      document.body.appendChild(modal.el);
      modal.open();
      try {
        const text = modal.el.textContent ?? '';
        assert.ok(!text.includes('Dual-Engine Strong Lensing Studio'));
        assert.equal(modal.el.querySelector('[data-role="engine"]')?.textContent, 'Analytical Preview');
        const upload = modal.el.querySelector<HTMLInputElement>('[data-role="obs-upload"]');
        assert.equal(upload?.type, 'file');
        assert.equal(upload?.accept, '.fits,.fit,.hdf5,.h5,.csv,.dat,.txt,.json');
        for (const a of ['download-csv', 'download-json', 'download-tex', 'download-png']) {
          assert.ok(modal.el.querySelector(`[data-action="${a}"]`), a);
        }
        for (const p of ['subhaloX', 'subhaloY', 'gammaExtPaDeg', 'fovHalfArcsec']) {
          assert.ok(modal.el.querySelector(`[data-param="${p}"]`), p);
        }
      } finally {
        modal.close({ silent: true });
      }
    });
    // Canvas drawing cannot be observed under happy-dom's stub 2D context.
    const modalSrc = src('components/LenstronomyToolkitModal.ts');
    assert.match(modalSrc, /const labelFill = isLight \? '#0f172a' : '#ffffff'/);
    assert.match(modalSrc, /ctx\.strokeText\(img\.label/);

    // buildLenstronomyRunPayload must NOT silently coerce z_source
    const rawParams = { ...LENSTRONOMY_PRESETS.rxj1131_quad, zLens: 1.0, zSource: 0.5, preset: null };
    const payload = buildLenstronomyRunPayload(rawParams, 64);
    assert.equal(payload.z_lens, 1.0);
    assert.equal(payload.z_source, 0.5);
  });

  it('parses observed lens tables (.csv/.dat/.json) and serializes CSV/JSON/LaTeX exports', () => {
    const csvRows = parseObservedLensTableText('label,x_arcsec,y_arcsec,flux_ratio,time_delay_days\nA,-1.55,0.62,1.0,0.0\nB,1.21,-0.98,0.84,12.4\n', 'obs.csv');
    assert.equal(csvRows.length, 2);
    assert.equal(csvRows[0].label, 'A');
    assert.equal(csvRows[1].time_delay_days, 12.4);

    const datRows = parseObservedLensTableText('# comment\n-0.9 0.3\n1.1 -0.4\n', 'obs.dat');
    assert.equal(datRows.length, 2);
    assert.equal(datRows[0].label, 'A');

    const jsonRows = parseObservedLensTableText(JSON.stringify({ images: [{ label: 'Q1', x_arcsec: 0.4, y_arcsec: -0.2 }] }), 'obs.json');
    assert.equal(jsonRows.length, 1);
    assert.equal(jsonRows[0].label, 'Q1');

    const sampleResp: LenstronomyResponse = {
      preset_id: 'rxj1131_quad',
      preset_label: 'RXJ1131-1231',
      engine_mode: 'upstream',
      engine_used: 'upstream',
      upstream_version: '1.14.3',
      grid_size: 4,
      fov_half_arcsec: 3.6,
      pixel_scale_arcsec: 2.4,
      cosmology: {
        z_lens: 0.295,
        z_source: 0.654,
        h0_kms_mpc: 73.3,
        omega_m: 0.3,
        d_l_mpc: 900,
        d_s_mpc: 1400,
        d_ls_mpc: 700,
        d_dt_mpc: 2096,
        sigma_crit_msun_kpc2: 3e9,
        r_einstein_kpc: 7.2,
        m_einstein_msun: 5e11,
        sigma_v_kms: 300,
        subhalo_rs_arcsec: 0.1,
        subhalo_kappa_s: 0.05,
      },
      summary: {
        image_configuration: 'Quadruple Image (Cusp / Fold)',
        num_images: 1,
        total_magnification: 12.3,
        max_time_delay_days: 91.4,
        max_fermat_diff_arcsec2: 0.8,
        e1_ellipticity: 0.1,
        e2_ellipticity: -0.05,
        gamma1_ext: 0.05,
        gamma2_ext: 0.06,
        peak_convergence: 10.0,
        source_flux_magnification: 9.5,
      },
      images: [
        {
          label: 'A',
          x_arcsec: -1.55,
          y_arcsec: 0.62,
          radius_arcsec: 1.67,
          kappa: 0.45,
          gamma: 0.42,
          magnification: 7.5,
          abs_magnification: 7.5,
          flux_ratio_vs_first: 1.0,
          parity: 'minimum',
          fermat_potential_arcsec2: -1.2,
          delta_fermat_arcsec2: 0.0,
          time_delay_days: 0.0,
          residual_arcsec: 1e-8,
        },
      ],
      tangential_critical: [],
      radial_critical: [],
      tangential_caustic: [],
      radial_caustic: [],
      h0_delay_curve: [],
      lensed_image: [],
      convergence_map: [],
      magnification_map: [],
      fermat_potential_map: [],
      deflection_mag_map: [],
      run_lenstronomy_py: '',
      bibtex: '',
    };

    const csv = serializeLenstronomyCsv(sampleResp);
    assert.ok(csv.includes('engine_mode=upstream'));
    assert.ok(csv.includes('A,-1.55000,0.62000'));
    const tex = serializeLenstronomyLatex(sampleResp);
    assert.ok(tex.includes('\\begin{deluxetable}'));
    assert.ok(tex.includes('RXJ1131-1231'));
    const js = JSON.parse(serializeLenstronomyJson(sampleResp));
    assert.equal(js.engine_mode, 'upstream');
    assert.equal(js.images.length, 1);
  });
});
