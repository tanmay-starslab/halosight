import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PHOEBE_PRESETS,
  PhoebeToolkitModal,
  buildPhoebeLcRvCsv,
  buildPhoebeRocheCsv,
  formatFiniteKpi,
  parsePhoebePopoutConfig,
  resolvePhoebePresetId,
  serializePhoebePopoutConfig,
} from '../PhoebeToolkitModal';
import { generateCanonicalDeckPreview, getToolkitById } from '../../lib/toolkitRegistry';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PhoebeToolkitModal (Dual-Engine Eclipsing Binary Studio)', () => {
  it('exposes four calibrated binary presets with valid physical bounds', () => {
    const keys = Object.keys(PHOEBE_PRESETS);
    assert.deepEqual(keys, [
      'detached_kepler',
      'semi_detached_algol',
      'contact_wuma',
      'eccentric_eb',
    ]);

    for (const [id, spec] of Object.entries(PHOEBE_PRESETS)) {
      const cfg = spec.config;
      assert.ok(spec.label.length > 0, `preset ${id} needs a label`);
      assert.ok(cfg.period_days > 0, `preset ${id} needs positive period`);
      assert.ok(cfg.m1_msun > 0 && cfg.mass_ratio_q > 0);
      assert.ok(cfg.teff1_k >= 2500 && cfg.teff2_k >= 2500);
      assert.ok(cfg.inclination_deg >= 5 && cfg.inclination_deg <= 90);
      assert.ok(cfg.eccentricity >= 0 && cfg.eccentricity < 0.9);
    }

    assert.equal(PHOEBE_PRESETS.semi_detached_algol.config.morphology, 'semi_detached');
    assert.equal(PHOEBE_PRESETS.contact_wuma.config.morphology, 'contact');
    assert.ok(PHOEBE_PRESETS.contact_wuma.config.fillout_factor > 0);
    assert.ok(PHOEBE_PRESETS.eccentric_eb.config.eccentricity > 0.3);
  });

  it('resolves deep-linked preset IDs and formats finite-safe KPI values', () => {
    assert.equal(resolvePhoebePresetId('algol'), 'semi_detached_algol');
    assert.equal(resolvePhoebePresetId('contact_wuma'), 'contact_wuma');
    assert.equal(resolvePhoebePresetId('unknown_preset'), null);
    assert.equal(formatFiniteKpi(12.345, 2, ' km/s'), '12.35 km/s');
    assert.equal(formatFiniteKpi(Number.NaN, 2), 'N/A');
    assert.equal(formatFiniteKpi(Number.POSITIVE_INFINITY, 2), 'N/A');
  });

  it('obeys WCAG 2.2 AA, AbortController lifecycle, and UI invariant rules', () => {
    const code = readSrc('components/PhoebeToolkitModal.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middle dot U+00B7');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet U+2022');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('aria-modal', 'true')"));
    assert.ok(code.includes('role="tablist"'));
    assert.ok(code.includes('aria-live="polite"'));
    assert.ok(code.includes('/api/toolkits/phoebe/run'));
    assert.ok(code.includes('/api/toolkits/phoebe/status'));
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('this.runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('clearPendingTimersAndRequests'));
    assert.ok(code.includes("url.searchParams.set('toolkit', 'phoebe')"));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      assert.ok(!/\$[^$]+\$/.test(call), `raw LaTeX found in fillText: ${call}`);
    }
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts with canonical deck preview', () => {
    const spec = getToolkitById('phoebe');
    assert.ok(spec, 'phoebe must be registered in toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'phoebe');
    const deck = generateCanonicalDeckPreview(spec, { objectName: 'Algol', inclinationDeg: 81.4 });
    assert.ok(deck.includes('import phoebe'));
    assert.ok(deck.includes('81.4'));

    const hub = readSrc('data/labsHubCatalog.ts');
    const main = readSrc('main.ts');
    assert.ok(hub.includes("'onOpenPhoebeToolkit'"));
    assert.ok(hub.includes("id: 'phoebe-toolkit'"));
    assert.ok(main.includes("'phoebeToolkit'"));
    assert.ok(main.includes("case 'phoebe':"));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling');
  });

  it('defines base .modal-overlay fixed positioning, .open, and [hidden] rules in modal-backdrop-shell.css', () => {
    const css = readSrc('styles/modal-backdrop-shell.css');
    assert.match(
      css,
      /\.modal-overlay\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*z-index:\s*var\(--z-modal\);[^}]*display:\s*none;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/s,
    );
    assert.match(css, /\.modal-overlay\.open\s*\{\s*display:\s*flex;\s*\}/);
    assert.match(css, /\.modal-overlay\[hidden\]\s*\{\s*display:\s*none;\s*\}/);

    for (const file of [
      'components/AthenaToolkitModal.ts',
      'components/MesaToolkitModal.ts',
      'components/ProspectorToolkitModal.ts',
      'components/RadexToolkitModal.ts',
    ]) {
      const src = readSrc(file);
      assert.ok(src.includes("this.el.classList.add('open')"), `${file} must add .open on open()`);
      assert.ok(src.includes("this.el.classList.remove('open')"), `${file} must remove .open on close()`);
    }
  });

  it('toggles el.hidden and .open class in PhoebeToolkitModal constructor, open(), and close()', () => {
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevFetch = (globalThis as Record<string, unknown>).fetch;
    const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;

    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    const overlayEl = {
      className: '',
      hidden: false,
      innerHTML: '',
      classList: {
        add(c: string) {
          classes.add(c);
        },
        remove(c: string) {
          classes.delete(c);
        },
        contains(c: string) {
          return classes.has(c);
        },
      },
      setAttribute(name: string, val: string) {
        attrs.set(name, val);
      },
      getAttribute(name: string) {
        return attrs.get(name) ?? null;
      },
      hasAttribute(name: string) {
        return attrs.has(name);
      },
      addEventListener() {},
      remove() {},
      focus() {},
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
    };

    const fakeDoc = {
      activeElement: null,
      body: { appendChild() {} },
      contains() {
        return false;
      },
      createElement() {
        return overlayEl;
      },
    };
    const fakeWin = {
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
    };

    (globalThis as Record<string, unknown>).document = fakeDoc;
    (globalThis as Record<string, unknown>).window = fakeWin;
    (globalThis as Record<string, unknown>).fetch = () => new Promise(() => {});
    (globalThis as Record<string, unknown>).HTMLElement = class {};

    try {
      const modal = new PhoebeToolkitModal();
      assert.equal(modal.el.hidden, true, 'constructor must initialize el.hidden = true');
      assert.equal(attrs.get('aria-hidden'), 'true');

      modal.open();
      assert.equal(modal.el.hidden, false, 'open() must clear el.hidden');
      assert.equal(classes.has('open'), true, 'open() must add .open class');
      assert.equal(attrs.get('aria-hidden'), 'false');

      modal.close();
      assert.equal(modal.el.hidden, true, 'close() must restore el.hidden = true');
      assert.equal(classes.has('open'), false, 'close() must remove .open class');
      assert.equal(attrs.get('aria-hidden'), 'true');

      modal.destroy();
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).fetch = prevFetch;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
    }
  });

  it('guards navigator.clipboard.writeText calls with .catch() across dual-engine toolkits', () => {
    for (const file of [
      'components/LenstronomyToolkitModal.ts',
      'components/CambClassToolkitModal.ts',
      'components/EmceeDynestyToolkitModal.ts',
      'components/EnzoGrackleToolkitModal.ts',
      'components/PhoebeToolkitModal.ts',
      'components/GizmoFireToolkitModal.ts',
    ]) {
      const src = readSrc(file);
      assert.ok(
        !/void\s+navigator\.clipboard\?\.writeText\([^)]*\);/.test(src),
        `${file} must not invoke unguarded void navigator.clipboard?.writeText(...)`,
      );
      assert.ok(src.includes('.catch('), `${file} must attach a .catch() handler for clipboard writes`);
    }
  });

  it('serializes and restores full config for popout URLs and builds valid LC/RV and Roche CSV exports', () => {
    const custom = {
      ...PHOEBE_PRESETS.eccentric_eb.config,
      inclination_deg: 87.3,
      mass_ratio_q: 0.42,
      engine_mode: 'preview' as const,
      include_beaming: false,
    };
    const encoded = serializePhoebePopoutConfig(custom);
    const decoded = parsePhoebePopoutConfig(encoded);
    assert.ok(decoded);
    assert.equal(decoded.inclination_deg, 87.3);
    assert.equal(decoded.mass_ratio_q, 0.42);
    assert.equal(decoded.engine_mode, 'preview');
    assert.equal(decoded.include_beaming, false);
    assert.equal(parsePhoebePopoutConfig('not-json'), null);

    const mockResp = {
      toolkit_id: 'phoebe',
      engine_mode: 'analytical_preview',
      engine_used: 'native_rust_preview',
      engine_label: 'Analytical Preview (Native Rust)',
      upstream_version: null,
      fallback_reason: null,
      env_group: null,
      config: custom,
      roche: {
        morphology: 'detached' as const,
        x_l1: 0.52,
        x_l2: 1.25,
        omega_l1: 3.5,
        omega_l2: 3.1,
        omega1: 4.2,
        omega2: 4.1,
        r_lobe1_a: 0.4,
        r_lobe2_a: 0.35,
        r1_eff_rsun: 1.9,
        r2_eff_rsun: 1.6,
        r1_over_rl1: 0.5,
        r2_over_rl2: 0.5,
        fillout_factor: -1.0,
        primary_contour: [{ x: 0.1, y: 0.0 }],
        secondary_contour: [{ x: 1.1, y: 0.0 }],
        lobe1_contour: [{ x: 0.52, y: 0.0 }],
        lobe2_contour: [{ x: 1.25, y: 0.0 }],
      },
      derived: {
        semi_major_axis_rsun: 20.0,
        semi_major_axis_au: 0.09,
        m1_msun: 2.2,
        m2_msun: 0.92,
        total_mass_msun: 3.12,
        k1_kms: 50.0,
        k2_kms: 119.0,
        mass_function_msun: 0.1,
        m1_sin3i_msun: 2.2,
        m2_sin3i_msun: 0.92,
        l1_lsun: 20.0,
        l2_lsun: 10.0,
        flux_ratio_j: 0.7,
        primary_eclipse_depth: 0.2,
        secondary_eclipse_depth: 0.1,
        primary_eclipse_mag: 0.24,
        secondary_eclipse_mag: 0.11,
        secondary_eclipse_phase: 0.5,
        ellipsoidal_amp_ppm: 500,
        reflection_amp_ppm: 200,
        beaming_amp_ppm: 50,
        is_eclipsing: true,
        is_total_eclipse: false,
        lc_reduced_chi2: 1.0,
        rv_reduced_chi2: 1.0,
      },
      light_curve: [
        {
          phase: 0.0,
          flux_norm: 0.8,
          flux_eclipse_only: 0.79,
          delta_ellipsoidal: 0.005,
          delta_reflection: 0.004,
          delta_beaming: 0.001,
          delta_mag: 0.242275,
          obs_flux: 0.801,
          obs_err: 0.001,
          sky_sep_rsun: 0.5,
        },
      ],
      rv_curve: [
        {
          phase: 0.0,
          rv1_kms: 15.0,
          rv2_kms: 15.0,
          obs_rv1_kms: 15.1,
          obs_rv2_kms: 14.9,
          rv_err_kms: 1.8,
        },
      ],
      observed_comparison: null,
      run_phoebe_py: '',
      bibtex: '',
    };

    const lcRvCsv = buildPhoebeLcRvCsv(mockResp);
    assert.ok(lcRvCsv.startsWith('phase,flux_norm,flux_eclipse_only,'));
    assert.ok(lcRvCsv.includes('0.000000,0.800000,0.790000,'));
    assert.ok(lcRvCsv.includes(',15.0000,15.0000,'));

    const rocheCsv = buildPhoebeRocheCsv(mockResp);
    assert.ok(rocheCsv.startsWith('contour,x_a,y_a\n'));
    assert.ok(rocheCsv.includes('primary,0.100000,0.000000'));
    assert.ok(rocheCsv.includes('lobe2,1.250000,0.000000'));
  });

  it('enforces honest engine label, 1-click uv install, upload/export controls, morphology disabling, error clearing, and full scatter rendering', () => {
    const code = readSrc('components/PhoebeToolkitModal.ts');
    assert.ok(!code.includes('PHOEBE detected'), 'must not claim PHOEBE detected when native Rust ran');
    assert.ok(!code.includes('setDetectedOnlyBadge'), 'PHOEBE executes real upstream and must not use detected-only badge');
    assert.ok(!code.includes('>Native Rust Engine<'), 'initial badge must be explicitly labelled Analytical Preview');
    assert.ok(code.includes('phoebe-install-env-btn'), 'must expose 1-click uv install button');
    assert.ok(code.includes('triggerToolkitEnvInstall'), 'must wire triggerToolkitEnvInstall for dyn env');
    assert.ok(code.includes("'?refresh=true'"), 'must force-refresh bridge status after 1-click env install');
    assert.ok(code.includes('/api/toolkits/phoebe/upload'));
    assert.ok(code.includes('phoebe-engine-mode'));
    assert.ok(code.includes('phoebe-export-lc-rv-csv'));
    assert.ok(code.includes('phoebe-export-roche-csv'));
    assert.ok(code.includes('phoebe-export-json'));
    assert.ok(code.includes("setDisabled('#phoebe-r1', isContact)"));
    assert.ok(code.includes("setDisabled('#phoebe-r2', isSemiDetached || isContact)"));
    assert.ok(code.includes("setDisabled('#phoebe-ecc', isContact)"));
    assert.ok(code.includes('this.clearResultsOnError('));
    assert.ok(code.includes("url.searchParams.set('phoebe_cfg'"));
    assert.ok(!code.includes('i += 2'), 'drawLightCurveAndRv must not skip half the observation points');
  });
});
