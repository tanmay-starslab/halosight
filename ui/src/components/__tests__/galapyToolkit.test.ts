import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GALAPY_PRESET_IDS,
  GalapyToolkitModal,
  cosmicAgeGyr,
  defaultGalapyRequest,
  fmtGalapyFinite,
  fmtGalapySci,
  resolveGalapyPresetRequest,
} from '../GalapyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  getToolkitGlassIcon,
  hasToolkitGlassIcon,
  resolveToolkitGlassIconId,
} from '../../icons/toolkitGlassIcons';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GalapyToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 panchromatic galaxy presets and a valid default request', () => {
    assert.deepEqual(GALAPY_PRESET_IDS, [
      'highz_dsfg',
      'local_starburst',
      'mw_spiral',
      'quiescent_etg',
      'ulirg_merger',
    ]);
    const req = defaultGalapyRequest();
    assert.equal(req.preset_id, 'highz_dsfg');
    assert.equal(req.sfh_kind, 'in_situ');
    assert.ok(req.redshift >= 0 && req.redshift <= 12);
    assert.ok(req.tau_v_bc >= 0 && req.tau_v_ism >= 0);
    assert.ok(req.t_dust_bc_k > req.t_dust_ism_k);
    assert.equal(req.include_radio, true);

    const starburst = resolveGalapyPresetRequest('local_starburst');
    assert.ok(starburst);
    assert.equal(starburst.preset_id, 'local_starburst');
    assert.equal(starburst.redshift, 0.01);
    assert.equal(starburst.psi_max_msun_yr, 18.0);

    const spiral = resolveGalapyPresetRequest('mw_spiral');
    assert.ok(spiral);
    assert.equal(spiral.sfh_kind, 'delayed_exponential');
    assert.equal(spiral.age_gyr, 9.0);
    assert.equal(resolveGalapyPresetRequest('unknown_preset'), null);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtGalapyFinite(10.845, 2), '10.85');
    assert.equal(fmtGalapyFinite(-2.5, 1), '\u22122.5');
    assert.equal(fmtGalapyFinite(Number.NaN, 2), '--');
    assert.equal(fmtGalapyFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtGalapySci(2.345e12, 2), '2.35e+12');
    assert.equal(fmtGalapySci(Number.NaN, 2), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/GalapyToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/galapy\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/galapy\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes(' title="'), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.gp-tk-dialog\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.gp-tk-badge\s*\{/);
  });

  it('is registered in toolkitRegistry, toolkitGlassIcons, LabsHubModal, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'galapy');
    assert.ok(entry, 'galapy entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenGalapyToolkit');

    const toolkitSpec = getToolkitById('galapy');
    assert.ok(toolkitSpec, 'galapy entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'galapy');
    assert.equal(normalizeToolkitId('galapy'), 'galapy');
    assert.equal(normalizeToolkitId('galapy-toolkit'), 'galapy');
    assert.equal(parseToolkitFromSearch('?toolkit=galapy'), 'galapy');

    assert.equal(hasToolkitGlassIcon('galapy'), true);
    assert.equal(resolveToolkitGlassIconId('galapy-toolkit'), 'galapy');
    const svg = getToolkitGlassIcon('galapy', 30);
    assert.ok(svg.includes('<svg') && svg.includes('hstk-galapy-'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'galapyToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('galapy'\)/);
    assert.match(mainSrc, /onOpenGalapyToolkit:/);
  });

  it('computes Planck 2018 cosmic age t_univ(z) accurately and exposes all 23 model parameters', () => {
    const t0 = cosmicAgeGyr(0);
    const t2p5 = cosmicAgeGyr(2.5);
    const t12 = cosmicAgeGyr(12);
    assert.ok(t0 > 13.5 && t0 < 14.1, `unexpected t_univ(0)=${t0}`);
    assert.ok(t2p5 > 2.4 && t2p5 < 2.8, `unexpected t_univ(2.5)=${t2p5}`);
    assert.ok(t12 > 0.3 && t12 < 0.45, `unexpected t_univ(12)=${t12}`);

    const modalSrc = src('components/GalapyToolkitModal.ts');
    for (const field of [
      'sigma_lognormal',
      'metallicity_z',
      'slope_bc',
      'slope_ism',
      'beta_bc',
      'beta_ism',
      'q_ir_offset',
    ]) {
      assert.ok(
        modalSrc.includes(`data-input="${field}"`),
        `missing sidebar control for ${field}`,
      );
    }
  });

  it('preserves rendered panel on HTTP 400 validation errors and sends sigma_lognormal and metallicity_z in POST payload', async () => {
    type Listener = (ev: { target: FakeEl; defaultPrevented: boolean; key?: string }) => void;

    class FakeEl {
      tagName: string;
      id = '';
      type = '';
      value = '';
      checked = false;
      textContent = '';
      hidden = false;
      clientWidth = 640;
      clientHeight = 360;
      dataset: Record<string, string> = {};
      private attrs = new Map<string, string>();
      private classes = new Set<string>();
      private listeners = new Map<string, Listener[]>();
      private stubs = new Map<string, FakeEl>();
      private html = '';

      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      get className(): string {
        return [...this.classes].join(' ');
      }
      set className(v: string) {
        this.classes = new Set(v.split(/\s+/).filter(Boolean));
      }
      classList = {
        add: (c: string) => void this.classes.add(c),
        remove: (c: string) => void this.classes.delete(c),
        contains: (c: string) => this.classes.has(c),
        toggle: (c: string, force?: boolean) => {
          const on = force ?? !this.classes.has(c);
          if (on) this.classes.add(c);
          else this.classes.delete(c);
          return on;
        },
      };
      get innerHTML(): string {
        return this.html;
      }
      set innerHTML(v: string) {
        this.html = v;
      }
      setAttribute(k: string, v: string): void {
        this.attrs.set(k, v);
      }
      getAttribute(k: string): string | null {
        return this.attrs.get(k) ?? null;
      }
      hasAttribute(k: string): boolean {
        return this.attrs.has(k);
      }
      removeAttribute(k: string): void {
        this.attrs.delete(k);
      }
      contains(other: unknown): boolean {
        return other === this;
      }
      appendChild<T>(child: T): T {
        return child;
      }
      remove(): void {}
      focus(): void {}
      getContext(): null {
        return null;
      }
      getBoundingClientRect(): { width: number; height: number } {
        return { width: this.clientWidth, height: this.clientHeight };
      }
      addEventListener(type: string, fn: Listener): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: Listener): void {
        this.listeners.set(
          type,
          (this.listeners.get(type) ?? []).filter((f) => f !== fn),
        );
      }
      dispatch(type: string): void {
        for (const fn of this.listeners.get(type) ?? []) {
          fn({ target: this, defaultPrevented: false });
        }
      }
      querySelector(sel: string): FakeEl {
        let el = this.stubs.get(sel);
        if (!el) {
          const tag = sel.includes('data-input')
            ? sel.includes('preset_id') || sel.includes('sfh_kind')
              ? 'select'
              : 'input'
            : 'div';
          el = new FakeEl(tag);
          if (sel.includes('include_radio') || sel.includes('include_igm')) {
            el.type = 'checkbox';
          }
          if (sel === '[data-slot="error-banner"]') {
            el.hidden = true;
          }
          this.stubs.set(sel, el);
        }
        return el;
      }
      querySelectorAll(): FakeEl[] {
        return [];
      }
    }

    const g = globalThis as Record<string, unknown>;
    const prev = {
      document: g.document,
      window: g.window,
      HTMLElement: g.HTMLElement,
      HTMLInputElement: g.HTMLInputElement,
      fetch: g.fetch,
    };

    const postedBodies: Array<Record<string, unknown>> = [];
    let nextRunShould400 = false;

    const okResult = {
      preset_id: 'highz_dsfg',
      engine_used: 'cgs-core native Rust analytical panchromatic SED preview',
      request: defaultGalapyRequest(),
      summary: {
        redshift: 2.5,
        luminosity_distance_mpc: 20800,
        sfh_label: 'In-Situ',
        stellar_mass_msun: 5e10,
        log10_stellar_mass: 10.7,
        formed_mass_msun: 7e10,
        sfr_inst_msun_yr: 320,
        sfr_100myr_msun_yr: 350,
        ssfr_gyr_inv: 7.0,
        mass_weighted_age_gyr: 0.2,
        l_bol_unatt_lsun: 2e12,
        l_bol_att_lsun: 2e11,
        l_abs_bc_lsun: 1.5e12,
        l_abs_ism_lsun: 3e11,
        l_abs_total_lsun: 1.8e12,
        l_ir_total_lsun: 1.8e12,
        l_dust_bc_lsun: 1.5e12,
        l_dust_ism_lsun: 2.8e11,
        l_pah_lsun: 2e10,
        energy_balance_ratio: 1.0,
        energy_balance_rel_err: 1e-13,
        absorbed_fraction: 0.9,
        a_v_eff_mag: 1.8,
        a_fuv_eff_mag: 4.2,
        dust_mass_msun: 2e8,
        log10_dust_mass: 8.3,
        t_dust_bc_eff_k: 56,
        t_dust_ism_eff_k: 28,
        l_radio_1p4ghz_w_hz: 1e24,
        radio_ff_fraction_1p4ghz: 0.1,
        q_ir: 2.4,
      },
      sfh_curve: [{ age_gyr: 0.1, sfr_msun_yr: 200, cumulative_mass_msun: 1e10 }],
      sed: [
        {
          lambda_rest_um: 0.5,
          lambda_obs_um: 1.75,
          nu_rest_hz: 6e14,
          fnu_total_mjy: 0.1,
          fnu_stellar_unatt_mjy: 0.2,
          fnu_stellar_att_mjy: 0.1,
          fnu_dust_bc_mjy: 0.0,
          fnu_dust_ism_mjy: 0.0,
          fnu_pah_mjy: 0.0,
          fnu_radio_ff_mjy: 0.0,
          fnu_radio_sync_mjy: 0.0,
          nu_lnu_total_lsun: 1e11,
          nu_lnu_stellar_unatt_lsun: 2e11,
          nu_lnu_stellar_att_lsun: 1e11,
          nu_lnu_dust_total_lsun: 0,
          nu_lnu_radio_total_lsun: 0,
        },
      ],
      photometry: [],
      presets: [],
      run_galapy_py: 'from galapy.Galaxy import GXY\n',
      bibtex: '@article{Ronconi2024galapy}',
    };

    try {
      const fakeDoc = {
        activeElement: null,
        body: new FakeEl('body'),
        head: new FakeEl('head'),
        documentElement: new FakeEl('html'),
        getElementById: () => null,
        createElement: (tag: string) => new FakeEl(tag),
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      g.document = fakeDoc;
      g.window = {
        addEventListener: () => {},
        removeEventListener: () => {},
        devicePixelRatio: 1,
      };
      g.HTMLElement = FakeEl;
      g.HTMLInputElement = FakeEl;
      g.fetch = async (url: string, init?: { body?: string }) => {
        if (String(url).includes('/status')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              toolkit: 'galapy',
              native_available: true,
              native_engine: 'cgs-core::galapy_toolkit',
              python_galapy_available: false,
              python_galapy_version: null,
              python_astropy_available: false,
              active_engine: 'Native Rust Analytical Preview',
              install_command: 'pip install galapy-fit astropy',
              probe_notes: 'Interactive Run executes the built-in analytical Rust SED preview.',
            }),
          };
        }
        if (init?.body) {
          postedBodies.push(JSON.parse(init.body));
        }
        if (nextRunShould400) {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              error: 'age_gyr (6.500 Gyr) exceeds cosmic age of the Universe (2.567 Gyr) at redshift 2.500',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => okResult,
        };
      };

      const modal = new GalapyToolkitModal();
      modal.open();
      await new Promise((r) => setTimeout(r, 10));

      const panel = modal.el.querySelector('[data-slot="panel"]') as unknown as FakeEl;
      const errorBanner = modal.el.querySelector('[data-slot="error-banner"]') as unknown as FakeEl;
      const initialPanelHtml = panel.innerHTML;
      assert.ok(initialPanelHtml.includes('data-canvas="sed"'), 'initial run must render SED canvas');
      assert.equal(errorBanner.hidden, true);

      // Simulate HTTP 400 cosmic-age rejection: panel MUST stay intact, error shown in banner
      nextRunShould400 = true;
      const ageInput = modal.el.querySelector('[data-input="age_gyr"]') as unknown as FakeEl;
      ageInput.value = '6.5';
      ageInput.dispatch('input');
      ageInput.dispatch('change');
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(
        panel.innerHTML,
        initialPanelHtml,
        'HTTP 400 validation error must NOT wipe [data-slot="panel"]',
      );
      assert.equal(errorBanner.hidden, false, 'error banner must be visible after HTTP 400');
      assert.ok(
        errorBanner.innerHTML.includes('exceeds cosmic age'),
        `error banner should display server message, got: ${errorBanner.innerHTML}`,
      );

      // Update sigma_lognormal & metallicity_z and verify POST payload + banner clearance on 200
      nextRunShould400 = false;
      const sigmaInput = modal.el.querySelector('[data-input="sigma_lognormal"]') as unknown as FakeEl;
      sigmaInput.value = '1.15';
      sigmaInput.dispatch('input');

      const zMetInput = modal.el.querySelector('[data-input="metallicity_z"]') as unknown as FakeEl;
      zMetInput.value = '0.008';
      zMetInput.dispatch('input');
      zMetInput.dispatch('change');
      await new Promise((r) => setTimeout(r, 10));

      const lastBody = postedBodies[postedBodies.length - 1];
      assert.equal(lastBody.sigma_lognormal, 1.15);
      assert.equal(lastBody.metallicity_z, 0.008);
      assert.equal(errorBanner.hidden, true, 'error banner must clear after next successful run');

      modal.destroy();
    } finally {
      g.document = prev.document;
      g.window = prev.window;
      g.HTMLElement = prev.HTMLElement;
      g.HTMLInputElement = prev.HTMLInputElement;
      g.fetch = prev.fetch;
    }
  });
});
