import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';
import { CloudyToolkitModal, DEFAULT_CLOUDY_PARAMS, formatSigned } from '../CloudyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { FLAGSHIP_TOOLKIT_SPECS } from '../../lib/toolkitRegistry';
import { settingsStore } from '../../state/settingsStore';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function setupDom() {
  const win = new Window({ url: 'http://localhost/' });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    HTMLInputElement: globalThis.HTMLInputElement,
    HTMLSelectElement: globalThis.HTMLSelectElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    HTMLCanvasElement: globalThis.HTMLCanvasElement,
    KeyboardEvent: globalThis.KeyboardEvent,
    Event: globalThis.Event,
    fetch: globalThis.fetch,
    ResizeObserver: globalThis.ResizeObserver,
  };
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLCanvasElement: win.HTMLCanvasElement,
    KeyboardEvent: win.KeyboardEvent,
    Event: win.Event,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  return {
    win,
    restore() {
      Object.assign(globalThis, prev);
      win.close();
    },
  };
}

function makeMockCloudyResponse(overrides: Record<string, unknown> = {}) {
  return {
    sed_label: 'FG11 UVB (Faucher-Giguere et al. 2009 / Dec 2011)',
    ionization_model: 'CLOUDY c17.03 (FG11)',
    redshift: 0.2,
    log_nh: -3.0,
    log_z_sun: -0.5,
    log_t_eval: 4.3,
    log_u_effective: -2.14,
    stop_column_density: 19.0,
    log_t_eq: 4.18,
    t_cool_myr: 120.0,
    lambda_net_eval: 1e-23,
    electron_fraction_eval: 1.05,
    ions_at_eval: [
      { id: 'HI', label: 'H I', fraction: 0.01, log10_fraction: -2.0, log10_column_density: 17.0 },
    ],
    log_t_grid: [3.5, 4.5, 5.5, 6.5],
    ion_curves: [{ id: 'HI', label: 'H I', fractions: [0.9, 0.01, 1e-5, 1e-6] }],
    cooling_curve: [
      { log_t: 3.5, lambda_cool: 1e-24, gamma_heat: 2e-24, lambda_net: -1e-24, electron_fraction: 0.2 },
      { log_t: 4.5, lambda_cool: 3e-23, gamma_heat: 1e-24, lambda_net: 2.9e-23, electron_fraction: 1.0 },
    ],
    cloudy_in_deck: 'title "Mock"\nhden -3.000\n',
    run_cloudy_sh: '#!/usr/bin/env bash\ncloudy -r halosight_cloudy\n',
    bibtex: '@ARTICLE{Chatzikos2023RMxAA..59..327C}',
    presets: [],
    external_bridge: {
      available: true,
      binary_path: null,
      engine_mode: 'Analytical Preview (CLOUDY detected)',
      install_hint: 'Local CLOUDY binary detected.',
      upstream_executed: false,
      upstream_version: null,
      upstream_note: null,
    },
    elapsed_ms: 1.5,
    ...overrides,
  };
}

describe('CloudyToolkitModal helpers and registration invariants', () => {
  it('formats signed numbers with Unicode minus and guards non-finite inputs', () => {
    assert.equal(formatSigned(-3.0), '\u22123.00');
    assert.equal(formatSigned(0.25), '0.25');
    assert.equal(formatSigned(0), '0.00');
    assert.equal(formatSigned(Number.NaN), '0.00');
    assert.equal(formatSigned(Number.POSITIVE_INFINITY), '0.00');
    assert.equal(formatSigned(Number.NEGATIVE_INFINITY), '0.00');
  });

  it('provides physically bounded default CLOUDY studio parameters', () => {
    assert.equal(DEFAULT_CLOUDY_PARAMS.sed, 'fg11');
    assert.ok(DEFAULT_CLOUDY_PARAMS.redshift >= 0 && DEFAULT_CLOUDY_PARAMS.redshift <= 6);
    assert.ok(DEFAULT_CLOUDY_PARAMS.log_nh >= -6 && DEFAULT_CLOUDY_PARAMS.log_nh <= 4);
    assert.ok(DEFAULT_CLOUDY_PARAMS.stop_column_density >= 14 && DEFAULT_CLOUDY_PARAMS.stop_column_density <= 24);
    assert.ok(DEFAULT_CLOUDY_PARAMS.t_grid_points >= 25);
  });

  it('registers CloudyToolkitModal cleanly in LabsHubModal, toolkitRegistry, and main.ts without duplicate ?toolkit= routing', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'cloudy-toolkit');
    assert.ok(entry, 'cloudy-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenCloudyToolkit');

    const toolkitSpec = FLAGSHIP_TOOLKIT_SPECS.find((s) => s.id === 'cloudy');
    assert.ok(toolkitSpec, 'cloudy entry missing from FLAGSHIP_TOOLKIT_SPECS');
    assert.equal(toolkitSpec.deepLinkLabId, 'cloudy-toolkit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'cloudyToolkit'/);
    assert.match(mainSrc, /onOpenCloudyToolkit:\s*\(\)\s*=>\s*openCloudyToolkit\(\)/);
    assert.match(mainSrc, /case\s+'cloudy-toolkit':/);
    assert.ok(
      !mainSrc.includes('const dlToolkit'),
      'main.ts must not duplicate ?toolkit= routing outside workspaceRouter.getActiveToolkit()',
    );
  });

  it('meets WCAG 2.2 AA, AbortController teardown, null T_eq handling, popout URL hygiene, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/CloudyToolkitModal.ts');

    // Zero dot separators
    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in CloudyToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in CloudyToolkitModal.ts');

    // Zero raw $...$ LaTeX in canvas fillText()
    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    // Backdrop z-index must use the unified --z-modal token so Command Palette, DnD, and Toasts stack above it
    assert.match(
      modalSrc,
      /\.cloudy-tk-backdrop\s*\{[\s\S]*?z-index:\s*var\(--z-modal(?:,\s*\d+)?\)/,
      '.cloudy-tk-backdrop must use var(--z-modal)',
    );

    // Keyboard accessibility, labeled log_u slider, ModalFocusTrap onEscape, and Dual-Engine bridge UI
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /onEscape:/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
    assert.match(modalSrc, /data-ctrl="log_u"[^>]*aria-label=/);

    // AbortController + close() teardown + null log_t_eq + popout URL cleanup
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /log_t_eq:\s*number\s*\|\s*null/);
    assert.match(modalSrc, /'N\/A'/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('step'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('lab'\)/);
    assert.match(modalSrc, /createRealDataBridgeBar/);
    assert.match(modalSrc, /resolveHonestEngineProvenance/);
    assert.match(modalSrc, /augmentScriptWithUpload/);
    assert.match(modalSrc, /Analytical Preview/);
  });

  it('mounts in happy-dom: prevents constant_temperature_log leak, shows N/A log_u for CIE, avoids /api/envs spam, and wires Escape/a11y/upstream run', async () => {
    const dom = setupDom();
    const prevTable = settingsStore.get().ionizationTable;
    const fetchCalls: Array<{ url: string; body?: Record<string, unknown> }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      fetchCalls.push({ url, body });
      const isUpstream = Boolean(body?.prefer_upstream);
      const isCie = body?.sed === 'cie';
      return {
        ok: true,
        status: 200,
        json: async () =>
          makeMockCloudyResponse({
            sed_label: isCie
              ? 'CIE (Collisional Ionization Equilibrium)'
              : 'FG11 UVB (Faucher-Giguere et al. 2009 / Dec 2011)',
            external_bridge: {
              available: true,
              binary_path: null,
              engine_mode: isUpstream ? 'Upstream CLOUDY' : 'Analytical Preview (CLOUDY detected)',
              install_hint: 'Local CLOUDY binary detected.',
              upstream_executed: isUpstream,
              upstream_version: isUpstream ? 'local' : null,
              upstream_note: isUpstream ? 'Executed local CLOUDY binary.' : null,
            },
          }),
      } as unknown as Response;
    }) as typeof fetch;

    try {
      // Open while ionizationTable === 'cie'
      settingsStore.update({ ionizationTable: 'cie' });
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();

      const modal = new CloudyToolkitModal();
      document.body.appendChild(modal.el);

      // Scrollable panels must be keyboard-focusable (WCAG 2.2 AA)
      assert.equal(modal.el.querySelector('.cloudy-tk-table-scroll')?.getAttribute('tabindex'), '0');
      assert.equal(modal.el.querySelector('[data-slot="deck"]')?.getAttribute('tabindex'), '0');

      // Managed env install button must NOT advertise 'cgm' for C++ CLOUDY binary
      const envBtn = modal.el.querySelector<HTMLButtonElement>('[data-role="env-install-btn"]');
      assert.equal(envBtn?.style.display, 'none');

      modal.open();
      assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
      await new Promise((r) => setTimeout(r, 20));

      // First run was in CIE mode: constant_temperature_log tracks log_t_eval and log10 U KPI must show N/A
      const runCalls = fetchCalls.filter((c) => c.url.includes('/api/toolkits/cloudy/run'));
      assert.ok(runCalls.length >= 1);
      assert.equal(runCalls[0].body?.sed, 'cie');
      assert.equal(runCalls[0].body?.constant_temperature_log, runCalls[0].body?.log_t_eval);
      const firstKpiVal = modal.el.querySelector('.cloudy-tk-kpi-value')?.textContent?.trim();
      assert.equal(firstKpiVal, 'N/A');

      // Changing log_t_eval in CIE mode must update constant_temperature_log (no stale 4.300 freeze)
      const logTEl = modal.el.querySelector<HTMLInputElement>('[data-ctrl="log_t_eval"]')!;
      logTEl.value = '5.6';
      logTEl.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 90));
      const afterCieT = fetchCalls.filter((c) => c.url.includes('/api/toolkits/cloudy/run')).at(-1);
      assert.equal(afterCieT?.body?.sed, 'cie');
      assert.equal(afterCieT?.body?.constant_temperature_log, 5.6);

      // /api/envs must NOT be spammed on renderResults()
      const envCalls = fetchCalls.filter((c) => c.url.includes('/api/envs'));
      assert.equal(envCalls.length, 0);

      // Switch SED from 'cie' -> 'fg11': constant_temperature_log must remain null (no stale leak)
      const sedSel = modal.el.querySelector<HTMLSelectElement>('[data-ctrl="sed"]')!;
      sedSel.value = 'fg11';
      sedSel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 90));

      const afterSwitch = fetchCalls.filter((c) => c.url.includes('/api/toolkits/cloudy/run')).at(-1);
      assert.equal(afterSwitch?.body?.sed, 'fg11');
      assert.equal(afterSwitch?.body?.constant_temperature_log, null);

      // Clicking "Run Local CLOUDY" sends prefer_upstream: true and updates badge to Upstream
      const runUpBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')!;
      assert.notEqual(runUpBtn.style.display, 'none');
      runUpBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      const upCall = fetchCalls.filter((c) => c.url.includes('/api/toolkits/cloudy/run')).at(-1);
      assert.equal(upCall?.body?.prefer_upstream, true);
      assert.match(modal.el.querySelector('[data-slot="engine"]')?.textContent ?? '', /Upstream/);

      // Escape key closes modal via ModalFocusTrap
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(modal.isOpen(), false);
      assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

      modal.destroy();
    } finally {
      settingsStore.update({ ionizationTable: prevTable });
      dom.restore();
    }
  });
});
