import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';
import { CAMB_CLASS_PRESETS, CambClassToolkitModal, ensureCambClassToolkitStyles } from '../CambClassToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';

const readUi = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function setupHappyDom() {
  const win = new Window({ url: 'http://localhost/' });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevHTMLCanvasElement = globalThis.HTMLCanvasElement;
  const prevKeyboardEvent = globalThis.KeyboardEvent;
  const prevEvent = globalThis.Event;
  const prevFile = globalThis.File;
  const prevFetch = globalThis.fetch;

  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    HTMLCanvasElement: win.HTMLCanvasElement,
    KeyboardEvent: win.KeyboardEvent,
    Event: win.Event,
    File: win.File,
  });

  const canvasLog: { fillStyles: string[]; texts: string[]; lineTos: [number, number][]; arcs: number } = {
    fillStyles: [],
    texts: [],
    lineTos: [],
    arcs: 0,
  };

  (win.HTMLCanvasElement.prototype as unknown as Record<string, unknown>).getContext = () => {
    let curFill = '';
    const ctx = {
      setTransform: () => {},
      clearRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: (x: number, y: number) => {
        canvasLog.lineTos.push([x, y]);
      },
      stroke: () => {},
      fill: () => {},
      arc: () => {
        canvasLog.arcs += 1;
      },
      setLineDash: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      fillText: (text: string) => {
        canvasLog.texts.push(text);
        canvasLog.fillStyles.push(curFill);
      },
      get fillStyle() {
        return curFill;
      },
      set fillStyle(v: string) {
        curFill = v;
      },
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
    };
    return ctx;
  };

  const cleanup = () => {
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      HTMLElement: prevHTMLElement,
      HTMLCanvasElement: prevHTMLCanvasElement,
      KeyboardEvent: prevKeyboardEvent,
      Event: prevEvent,
      File: prevFile,
      fetch: prevFetch,
    });
    win.close();
  };

  return { win, canvasLog, cleanup };
}

function makeMockRunResponse(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'planck18_lcdm',
    preset_label: 'Planck 2018 LambdaCDM',
    code_target: 'camb',
    nonlinear_model: 'halofit_takahashi',
    engine_mode: 'analytical_preview',
    derived: {
      h: 0.6736,
      omega_b: 0.0493,
      omega_c: 0.2645,
      omega_nu: 0.0014,
      omega_m: 0.3152,
      omega_lambda: 0.6847,
      omega_r: 9.2e-5,
      f_nu: 0.0045,
      a_s: 2.099e-9,
      z_star: 1089.9,
      z_drag: 1059.9,
      r_s_star_mpc: 144.43,
      r_d_mpc: 147.09,
      theta_star_100: 1.0411,
      da_star_mpc: 12.71,
      chi_star_mpc: 13880.0,
      z_eq: 3402.0,
      k_eq_mpc: 0.0103,
      k_fs_h_mpc: 0.01,
      sigma_8_z0: 0.8111,
      sigma_8_z: 0.8111,
      s_8: 0.832,
      growth_factor_z: 1.0,
      growth_rate_f_z: 0.53,
      age_gyr: 13.797,
      h_z_kms_mpc: 67.36,
      ell_peak1: 220,
      d_tt_peak1_uk2: 5750.0,
      max_nu_suppression_pct: 3.1,
    },
    cmb: [
      { ell: 2, d_tt_uk2: 900, d_te_uk2: 10, d_ee_uk2: 0.2, d_bb_uk2: 1e-4, d_bb_tensor_uk2: 0, d_bb_lensing_uk2: 1e-4, d_phiphi_1e7: 0.5 },
      { ell: 220, d_tt_uk2: 5750, d_te_uk2: -80, d_ee_uk2: 20, d_bb_uk2: 0.02, d_bb_tensor_uk2: 0, d_bb_lensing_uk2: 0.02, d_phiphi_1e7: 1.1 },
      { ell: 1000, d_tt_uk2: 1100, d_te_uk2: 40, d_ee_uk2: 35, d_bb_uk2: 0.1, d_bb_tensor_uk2: 0, d_bb_lensing_uk2: 0.1, d_phiphi_1e7: 0.2 },
    ],
    matter_pk: [
      { k_h_mpc: 1e-4, k_mpc: 6.7e-5, p_lin_mpc3_h3: 200, p_nl_mpc3_h3: 200, p_massless_nu_mpc3_h3: 200, nu_suppression_ratio: 1, nl_boost_ratio: 1 },
      { k_h_mpc: 0.02, k_mpc: 0.013, p_lin_mpc3_h3: 32000, p_nl_mpc3_h3: 32000, p_massless_nu_mpc3_h3: 32500, nu_suppression_ratio: 0.98, nl_boost_ratio: 1 },
      { k_h_mpc: 10.0, k_mpc: 6.736, p_lin_mpc3_h3: 0.0124, p_nl_mpc3_h3: 0.0231, p_massless_nu_mpc3_h3: 0.013, nu_suppression_ratio: 0.95, nl_boost_ratio: 1.86 },
    ],
    run_camb_class_py: 'def run_camb(): pass\ndef run_class(): pass\n',
    params_ini: 'hubble = 67.3600\n',
    bibtex: '@article{Lewis2000CAMB,}\n',
    ...overrides,
  };
}

describe('CambClassToolkitModal registration, Dual-Engine wiring, and WCAG 2.2 AA invariants', () => {
  it('is registered in LABS_HUB_CATALOG, toolkitRegistry, and lazily wired in main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'camb-class-toolkit');
    assert.ok(entry, 'camb-class-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenCambClassToolkit');
    assert.equal(entry.category, 'cosmology-exoplanets');

    const spec = getToolkitById('camb-class');
    assert.ok(spec, 'camb-class spec missing from toolkitRegistry');
    assert.equal(spec.supportsPopout, true);
    assert.equal(spec.deepLinkLabId, 'camb-class-toolkit');
    assert.equal(normalizeToolkitId('camb'), 'camb-class');
    assert.equal(normalizeToolkitId('class'), 'camb-class');
    assert.equal(normalizeToolkitId('classy'), 'camb-class');
    assert.equal(normalizeToolkitId('camb-class-toolkit'), 'camb-class');

    const preview = generateCanonicalDeckPreview(spec, {
      objectName: 'Planck18',
      scale: 'Cosmology',
      redshift: 0.5,
    });
    assert.match(preview, /import camb/);
    assert.match(preview, /redshifts=\[0\.5000\]/);

    const mainSrc = readUi('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'cambClassToolkit'/);
    assert.match(mainSrc, /import\('\.\/components\/CambClassToolkitModal'\)/);
    assert.match(mainSrc, /onOpenCambClassToolkit:\s*\(\)\s*=>\s*openCambClassToolkit\(\)/);
    assert.match(mainSrc, /case 'camb-class-toolkit':/);
    assert.match(mainSrc, /openCambClassToolkit\(\{\s*popout:\s*true/);
  });

  it('is one screen tall when opened from a link: --vh is a whole viewport height, not one percent', () => {
    const { win, cleanup } = setupHappyDom();
    try {
      ensureCambClassToolkitStyles();
      const css = Array.from(win.document.querySelectorAll('style')).map((e) => e.textContent).join('\n');
      const rule = /\.is-popout \.camb-modal-panel \{([^}]*)\}/.exec(css)![1];
      const sizes = [...rule.matchAll(/(?:max-)?height:\s*([^;]+);/g)].map((m) => m[1]);
      assert.equal(sizes.length, 2);
      for (const h of sizes) {
        // Resolve as the browser does, with studio.css's --vh on a 900 px screen.
        const px = h.replace(/var\(--vh[^)]*\)/g, '100vh').replace(/calc|vh/g, (t) => (t === 'vh' ? '*9' : ''));
        assert.equal(Number(new Function(`return ${px}`)()), 900, h);
      }
    } finally {
      cleanup();
    }
  });

  it('defines all five cosmology benchmark presets with physically valid parameters', () => {
    const keys = Object.keys(CAMB_CLASS_PRESETS);
    assert.deepEqual(keys, [
      'planck18_lcdm',
      'desi_dr1_w0wa',
      'massive_neutrinos_03ev',
      'hubble_tension_sh0es',
      'inflation_r003_bicep',
    ]);
    assert.equal(CAMB_CLASS_PRESETS.massive_neutrinos_03ev.sumMnuEv, 0.3);
    assert.equal(CAMB_CLASS_PRESETS.desi_dr1_w0wa.wa, -0.75);
    assert.equal(CAMB_CLASS_PRESETS.inflation_r003_bicep.rTensor, 0.03);
  });

  it('satisfies WCAG 2.2 AA ARIA, roving tablist, focus trap, finite-safe formatting, and zero forbidden chars', () => {
    const src = readUi('components/CambClassToolkitModal.ts');
    assert.equal(src.includes('\u00b7'), false, 'Forbidden middle dot U+00B7 found');
    assert.equal(src.includes('\u2022'), false, 'Forbidden bullet U+2022 found');
    assert.match(src, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(src, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(src, /role="tablist"/);
    assert.match(src, /role="tab"/);
    assert.match(src, /aria-controls="camb-pane-cmb"/);
    assert.match(src, /aria-labelledby="camb-tab-cmb"/);
    assert.match(src, /aria-pressed="true"/);
    assert.match(src, /flex-wrap:\s*wrap/);
    assert.match(src, /bindRovingTablist/);
    assert.match(src, /syncRovingTablistState/);
    assert.match(src, /:focus-visible/);
    assert.match(src, /import \{ safeExp, safeFixed \} from '\.\.\/utils\/safeFormat'/);

    const fillTextCalls = src.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText calls');
    for (const call of fillTextCalls) {
      assert.equal(/\$[^$]+\$/.test(call), false, `Raw LaTeX in fillText: ${call}`);
    }
  });

  it('runtime happy-dom: forwards full upstream payload, updates KPIs/DOM, clears stale upstream on edit, and supports popout', async () => {
    const { win, cleanup } = setupHappyDom();
    try {
      const fetchCalls: { url: string; body?: Record<string, unknown> }[] = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
        fetchCalls.push({ url, body });
        if (url.endsWith('/api/toolkits/camb-class/status')) {
          return new Response(
            JSON.stringify({
              toolkit: 'camb-class',
              native_engine: 'cgs-core',
              native_available: true,
              camb_available: true,
              camb_version: '2.0.5',
              classy_available: true,
              classy_version: '3.4.4.0',
              external_available: true,
              env_group: 'dyn',
              mode: 'upstream_ready',
              message: 'Ready',
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/api/toolkits/camb-class/upstream')) {
          return new Response(
            JSON.stringify({
              ok: true,
              engine_mode: 'upstream',
              package: 'classy',
              version: '3.4.4.0',
              code_target: 'class',
              nonlinear_model: 'hmcode2020',
              summary: { r_d_mpc: 146.55, theta_star_100: 1.0419, sigma_8_z0: 0.8051, s_8: 0.821 },
              derived: { r_d_mpc: 146.55, theta_star_100: 1.0419, sigma_8_z0: 0.8051, s_8: 0.821 },
              cmb: makeMockRunResponse().cmb,
              matter_pk: makeMockRunResponse().matter_pk,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(makeMockRunResponse()), { status: 200 });
      }) as typeof fetch;

      const modal = new CambClassToolkitModal();
      modal.open({ presetId: 'desi_dr1_w0wa', popout: true });
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(modal.isOpen(), true);
      assert.equal(modal.el.classList.contains('is-popout'), true);

      // Verify ARIA relationships on tabs, tabpanels, and toggle chips
      const cmbTab = modal.el.querySelector('#camb-tab-cmb');
      assert.equal(cmbTab?.getAttribute('aria-controls'), 'camb-pane-cmb');
      const cmbPane = modal.el.querySelector('#camb-pane-cmb');
      assert.equal(cmbPane?.getAttribute('aria-labelledby'), 'camb-tab-cmb');
      const teBtn = modal.el.querySelector<HTMLButtonElement>('[data-cmb-ch="te"]');
      assert.equal(teBtn?.getAttribute('aria-pressed'), 'false');
      teBtn?.click();
      assert.equal(teBtn?.getAttribute('aria-pressed'), 'true');

      // Click Run Upstream and verify full payload + KPI DOM update
      const upBtn = modal.el.querySelector<HTMLButtonElement>('#camb-run-upstream-btn');
      assert.ok(upBtn);
      upBtn.click();
      await new Promise((r) => setTimeout(r, 30));

      const upstreamCall = fetchCalls.find((c) => c.url.endsWith('/api/toolkits/camb-class/upstream'));
      assert.ok(upstreamCall?.body, 'Expected POST /api/toolkits/camb-class/upstream');
      assert.equal(upstreamCall.body.w0, -0.827);
      assert.equal(upstreamCall.body.wa, -0.75);
      assert.equal(upstreamCall.body.n_eff, 3.044);
      assert.equal(upstreamCall.body.nonlinear_model, 'hmcode2020');
      assert.equal(upstreamCall.body.num_k, 160);

      // KPIs must reflect upstream values, not stale analytical_preview
      assert.equal(modal.el.querySelector('#camb-kpi-rd')?.textContent, '146.55 Mpc');
      assert.equal(modal.el.querySelector('#camb-kpi-sigma8')?.textContent, '0.8051');
      assert.match(modal.el.querySelector('#camb-status-pill')?.textContent ?? '', /Upstream/);

      // Editing a slider clears stale upstreamResult and reverts to analytical_preview on run
      const h0Slider = modal.el.querySelector<HTMLInputElement>('#camb-slider-h0');
      assert.ok(h0Slider);
      h0Slider.value = '70.0';
      h0Slider.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
      await new Promise((r) => setTimeout(r, 160));
      assert.equal(modal.el.querySelector('#camb-kpi-rd')?.textContent, '147.09 Mpc');

      // Escape in popout mode does not close; close() and destroy() clean up cleanly
      win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(modal.isOpen(), true);
      modal.close();
      assert.equal(modal.isOpen(), false);
      modal.destroy();
    } finally {
      cleanup();
    }
  });

  it('runtime happy-dom: Light Mode canvas uses high-contrast text, dynamic P(k) Y-bounds at z=3, and uploaded CSV overlay + residuals', async () => {
    const { win, canvasLog, cleanup } = setupHappyDom();
    try {
      win.document.documentElement.setAttribute('data-theme', 'light');
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/api/toolkits/camb-class/status')) {
          return new Response(
            JSON.stringify({
              toolkit: 'camb-class',
              native_engine: 'cgs-core',
              native_available: true,
              camb_available: false,
              camb_version: null,
              classy_available: false,
              classy_version: null,
              external_available: false,
              env_group: 'dyn',
              mode: 'analytical_preview',
              message: 'Preview',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(makeMockRunResponse()), { status: 200 });
      }) as typeof fetch;

      const modal = new CambClassToolkitModal();
      modal.open();
      await new Promise((r) => setTimeout(r, 30));

      // Light mode canvas text must NOT use low-contrast '#cbd5e1' or '#e2e8f0'
      assert.ok(canvasLog.fillStyles.length > 0, 'Expected canvas text draws');
      assert.equal(canvasLog.fillStyles.includes('#cbd5e1'), false, 'Low-contrast #cbd5e1 used in Light Mode');
      assert.equal(canvasLog.fillStyles.includes('#e2e8f0'), false, 'Low-contrast #e2e8f0 used in Light Mode');
      assert.ok(
        canvasLog.fillStyles.includes('#1e293b') || canvasLog.fillStyles.includes('#0f172a'),
        'Expected dark slate text in Light Mode',
      );

      // P(k) canvas with P(k=10)=0.0124 must auto-scale Y-axis down to 1e-2 (never clipping below X-axis)
      assert.ok(canvasLog.texts.includes('1e-2'), 'Expected dynamic P(k) Y-axis tick 1e-2 for z=3 low P(k)');
      assert.ok(
        canvasLog.texts.some((t) => t.includes('P(k)')),
        'Expected P(k) Y-axis title',
      );

      // Upload a CSV CMB dataset and verify overlay arc draws + chi2 row in Derived table
      const csvFile = new win.File(
        ['ell,d_tt_uk2,err\n220,5800,100\n1000,1150,50\n'],
        'planck_tt.csv',
        { type: 'text/csv' },
      );
      canvasLog.arcs = 0;
      await (modal as unknown as { handleUploadedFile: (f: File) => Promise<void> }).handleUploadedFile(
        csvFile as unknown as File,
      );
      assert.ok(canvasLog.arcs >= 2, `Expected uploaded CMB data points drawn, got ${canvasLog.arcs}`);
      const derivedHtml = modal.el.querySelector('#camb-derived-tbody')?.innerHTML ?? '';
      assert.match(derivedHtml, /Uploaded CMB Dataset/);
      assert.match(derivedHtml, /Goodness of Fit/);

      // Escape in non-popout mode closes via single ModalFocusTrap
      win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(modal.isOpen(), false);
      modal.destroy();
    } finally {
      cleanup();
    }
  });
});
