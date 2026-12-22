/**
 * Offline HappyDOM unit tests auditing & hardening `LabsHubModal.ts` and
 * `LensingPhaseSpaceModal.ts`.
 *
 * Uses HaloSight's built-in `node:test` + `esbuild` runner (`ui/scripts/run-tests.mjs`;
 * this package does not install Vitest). Zero network access.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { resetBackendsStatusCacheForTests, type BackendProvenanceSummary } from '../lib/backendProvenance';
import { resetLabsListCacheForTests } from '../lib/labClient';
import { clearLabFavorites, resetLabFavoritesCacheForTests, subscribeLabFavorites } from '../state/labFavorites';
import { store } from '../state/store';
import {
  FIRST_60_SECONDS_MISSIONS,
  LABS_HUB_CATALOG,
  LABS_HUB_CATEGORIES,
  LabsHubModal,
  filterLabsHubEntries,
  labsHubStatusText,
  resolveFocusTrapTarget,
  resolveLabsHubRestoreFocusTarget,
  type LabsHubActions,
} from '../components/LabsHubModal';
import {
  LENS_Z_MAX,
  LENS_Z_MIN,
  LensingPhaseSpaceModal,
  MIN_LENSING_Z_GAP,
  SOURCE_Z_MAX,
  SOURCE_Z_MIN,
  clampLensingRedshifts,
} from '../components/LensingPhaseSpaceModal';

const SCRIPT_OPEN = String.fromCharCode(60) + 'script>';
const SCRIPT_CLOSE = String.fromCharCode(60) + '/script>';

function createStubActions(): LabsHubActions {
  const actions: Record<string, () => void> = {};
  for (const entry of LABS_HUB_CATALOG) {
    actions[entry.actionKey] = () => {};
  }
  return actions as unknown as LabsHubActions;
}

const flushAsync = (ms = 25) => new Promise((r) => setTimeout(r, ms));

function makeJsonResponse(body: unknown, status = 200, statusText = ''): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
    blob: () => Promise.resolve(new Blob([JSON.stringify(body)])),
  } as Response;
}

function makeMockCanvasContext() {
  const noop = () => {};
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    setLineDash: noop,
    drawImage: noop,
    fillText: noop,
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    putImageData: noop,
  };
}

function trackListeners(target: {
  addEventListener: (...args: unknown[]) => void;
  removeEventListener: (...args: unknown[]) => void;
}) {
  const active = new Map<string, Set<unknown>>();
  const origAdd = target.addEventListener.bind(target);
  const origRemove = target.removeEventListener.bind(target);

  const keyFor = (type: string, opts: unknown) =>
    `${type}:${opts === true || (typeof opts === 'object' && opts !== null && (opts as AddEventListenerOptions).capture) ? 'cap' : 'bub'}`;

  target.addEventListener = (type: unknown, fn: unknown, opts?: unknown) => {
    const k = keyFor(String(type), opts);
    if (!active.has(k)) active.set(k, new Set());
    active.get(k)!.add(fn);
    origAdd(type, fn, opts);
  };
  target.removeEventListener = (type: unknown, fn: unknown, opts?: unknown) => {
    const k = keyFor(String(type), opts);
    active.get(k)?.delete(fn);
    if (active.get(k)?.size === 0) active.delete(k);
    origRemove(type, fn, opts);
  };

  return {
    snapshot: () => new Map(Array.from(active.entries()).map(([k, s]) => [k, new Set(s)])),
    diffCount(baseline: Map<string, Set<unknown>>): Record<string, number> {
      const leaks: Record<string, number> = {};
      for (const [k, s] of active.entries()) {
        const before = baseline.get(k);
        let extra = 0;
        for (const fn of s) {
          if (!before?.has(fn)) extra += 1;
        }
        if (extra > 0) leaks[k] = extra;
      }
      return leaks;
    },
    restore() {
      target.addEventListener = origAdd;
      target.removeEventListener = origRemove;
    },
  };
}

describe('LabsHubModal hardening', () => {
  it('preserves all exports and guards labsHubStatusText against malformed provenance', () => {
    assert.ok(LABS_HUB_CATALOG.length > 0);
    assert.ok(LABS_HUB_CATEGORIES.length > 0);
    assert.ok(FIRST_60_SECONDS_MISSIONS.length > 0);
    assert.equal(typeof filterLabsHubEntries, 'function');
    assert.equal(typeof resolveFocusTrapTarget, 'function');
    assert.equal(typeof resolveLabsHubRestoreFocusTarget, 'function');

    const malformed = {
      mode: 'auto',
      kind: 'preview',
      installed: false,
      probed: true,
      packageIds: undefined,
    } as unknown as BackendProvenanceSummary;
    assert.equal(labsHubStatusText(malformed, { hasUpstreamPackage: false }), 'Preview');
    assert.equal(labsHubStatusText(malformed, { hasUpstreamPackage: true }), 'Needs setup');
    assert.equal(
      labsHubStatusText(undefined as unknown as BackendProvenanceSummary, { hasUpstreamPackage: false }),
      'Preview',
    );
  });

  it('catches rejected backend/lab probes cleanly and renders offline banner without unhandled rejection', async () => {
    await withDom(async ({ document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const origFetch = globalThis.fetch;
      const rejections: unknown[] = [];
      const onRejection = (reason: unknown) => rejections.push(reason);
      process.on('unhandledRejection', onRejection);

      globalThis.fetch = (() => Promise.reject(new Error('offline network error'))) as typeof fetch;

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);
      try {
        hub.open();
        await flushAsync(40);
        const banner = hub.el.querySelector<HTMLElement>('[data-slot="labs-backend-banner"]')!;
        assert.equal(banner.getAttribute('role'), 'status');
        assert.equal(banner.getAttribute('aria-live'), 'polite');
        assert.equal(banner.hidden, false);
        assert.equal(rejections.length, 0, 'rejected probes must not leak unhandled rejections');

        // Re-verify explicit forced retry with throwing fetch also stays safe
        await (hub as unknown as { probeBackendsStatus: (force: boolean) => Promise<void> }).probeBackendsStatus(true);
        await (hub as unknown as { probeLabsList: (force: boolean) => Promise<void> }).probeLabsList(true);
        await flushAsync(20);
        assert.equal(rejections.length, 0);
      } finally {
        process.off('unhandledRejection', onRejection);
        hub.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('ignores non-finite geometry in positionWindowMenu, blocks prototype actionKeys, and guards Ctrl+Tab', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => makeJsonResponse({}, 404)) as typeof fetch;

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);
      try {
        assert.equal(hub.el.getAttribute('aria-hidden'), 'true');
        hub.open();
        assert.equal(hub.el.getAttribute('aria-hidden'), 'false');
        await flushAsync();

        // Calling open() twice while open stays open without duplicating keydown listeners
        hub.open();
        assert.equal(hub.isOpen(), true);

        // Non-finite getBoundingClientRect must not inject NaNpx into menu style
        const trigger = hub.el.querySelector<HTMLButtonElement>(
          '[data-slot="toolkits-grid"] [data-action="open-window-mode-menu"]',
        )!;
        const menuEl = hub.el.querySelector<HTMLElement>('[data-slot="window-menu"]')!;
        trigger.click();
        assert.equal(menuEl.hidden, false);

        const origRect = trigger.getBoundingClientRect.bind(trigger);
        trigger.getBoundingClientRect = () =>
          ({ left: NaN, right: Infinity, top: NaN, bottom: NaN, width: 0, height: 0 }) as DOMRect;
        const beforeLeft = menuEl.style.left;
        const beforeTop = menuEl.style.top;
        window.dispatchEvent(new window.Event('resize'));
        assert.equal(menuEl.style.left, beforeLeft);
        assert.equal(menuEl.style.top, beforeTop);
        assert.equal(menuEl.style.left.includes('NaN'), false);
        assert.equal(menuEl.style.top.includes('NaN'), false);
        trigger.getBoundingClientRect = origRect;

        // Ctrl+Tab must NOT be swallowed by window menu or modal keydown
        const ctrlTab = new window.KeyboardEvent('keydown', {
          key: 'Tab',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        });
        menuEl.dispatchEvent(ctrlTab as unknown as Event);
        assert.equal(ctrlTab.defaultPrevented, false);
        assert.equal(menuEl.hidden, false);

        // Escape closes menu first while keeping modal open
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(menuEl.hidden, true);
        assert.equal(hub.isOpen(), true);

        // Prototype-key data-action-key must never invoke Object.prototype methods
        const fakeCard = document.createElement('button');
        fakeCard.className = 'labs-hub-card';
        fakeCard.dataset.actionKey = 'constructor';
        hub.el.querySelector('[data-slot="grid"]')!.appendChild(fakeCard);
        assert.doesNotThrow(() => fakeCard.click());
        assert.equal(hub.isOpen(), true);

        // Non-Element (Text node) click dispatch inside delegated containers must not throw
        for (const selector of [
          '[data-slot="dual-engine-toolkits"]',
          '[data-slot="toolkits-grid"]',
          '[data-slot="grid"]',
          '[data-slot="starter-missions"]',
          '[data-slot="window-menu"]',
          '[data-slot="intuition-pills"]',
        ]) {
          const container = hub.el.querySelector(selector)!;
          const txt = document.createTextNode('x');
          container.appendChild(txt);
          assert.doesNotThrow(() =>
            txt.dispatchEvent(new window.Event('click', { bubbles: true }) as unknown as Event),
          );
          txt.remove();
        }

        // Second Escape closes modal and restores aria-hidden
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(hub.isOpen(), false);
        assert.equal(hub.el.getAttribute('aria-hidden'), 'true');
      } finally {
        hub.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('prevents open() after destroy(), cleans up all listeners, and passes static hygiene checks', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();
      // Prime the singleton labFavorites storage listener so winTracker isolates LabsHubModal listeners.
      const primeUnsub = subscribeLabFavorites(() => {});
      primeUnsub();
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => makeJsonResponse({}, 404)) as typeof fetch;

      const winTracker = trackListeners(window as unknown as Parameters<typeof trackListeners>[0]);
      const docTracker = trackListeners(document as unknown as Parameters<typeof trackListeners>[0]);
      const winBase = winTracker.snapshot();
      const docBase = docTracker.snapshot();

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);
      try {
        hub.open();
        hub.open(); // idempotent while open
        hub.destroy();
        hub.open(); // no-op after destroy
        assert.equal(hub.isOpen(), false);
        assert.equal(hub.el.isConnected, false);
        assert.deepEqual(winTracker.diffCount(winBase), {});
        assert.deepEqual(docTracker.diffCount(docBase), {});
        assert.doesNotThrow(() => hub.destroy());
      } finally {
        winTracker.restore();
        docTracker.restore();
        globalThis.fetch = origFetch;
      }
    });

    const src = readFileSync(resolve(process.cwd(), 'src/components/LabsHubModal.ts'), 'utf8');
    assert.equal(/\stitle="[^"]+"/.test(src), false, 'no native title= attributes');
    assert.equal(/[\u00b7\u2022]/.test(src), false, 'no middle dot or bullet separators');
    assert.equal(/\p{Extended_Pictographic}/u.test(src), false, 'no emojis');
    assert.equal(/\.\.\.\s*new Set\(/.test(src), false, 'no useless spread of Set');
  });
});

describe('LensingPhaseSpaceModal hardening', () => {
  it('clamps non-finite and out-of-range redshifts via clampLensingRedshifts', () => {
    assert.deepEqual(clampLensingRedshifts(NaN, Infinity), { zLens: 0.3, zSource: 1.5 });
    assert.deepEqual(clampLensingRedshifts(-5, -2), {
      zLens: LENS_Z_MIN,
      zSource: SOURCE_Z_MIN,
    });
    const high = clampLensingRedshifts(99, 99);
    assert.equal(high.zLens, LENS_Z_MAX);
    assert.equal(high.zSource, SOURCE_Z_MAX);

    const autoBump = clampLensingRedshifts(0.8, 0.85, undefined, { autoBumpSource: true });
    assert.equal(autoBump.zLens, 0.8);
    assert.ok(autoBump.zSource >= autoBump.zLens + MIN_LENSING_Z_GAP);
    assert.ok(autoBump.zSource <= SOURCE_Z_MAX);

    const ordered = clampLensingRedshifts(1.0, 0.5);
    assert.equal(ordered.zLens, 1.0);
    assert.equal(ordered.zSource, 1.15);

    const emptyStr = clampLensingRedshifts('', 'bad', { zLens: 0.4, zSource: 1.8 });
    assert.equal(emptyStr.zLens, LENS_Z_MIN);
    assert.equal(emptyStr.zSource, 1.8);
  });

  it('handles Escape, backdrop drag guard, ARIA roles/states, and safe slider clamping', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const sentBodies: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        if (init?.body && typeof init.body === 'string') {
          sentBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return makeJsonResponse({ error: 'offline' }, 503);
      }) as typeof fetch;

      const modal = new LensingPhaseSpaceModal();
      document.body.appendChild(modal.el);
      try {
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.ok(document.getElementById('cgs-lensing-phase-styles'), 'styles injected in DOM realm');

        modal.open();
        await flushAsync(20);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('tabindex'), '-1');

        const tabPanel = modal.el.querySelector<HTMLElement>('[role="tabpanel"]')!;
        assert.equal(tabPanel.getAttribute('aria-labelledby'), 'lp-tab-lensing');

        const lensTab = modal.el.querySelector<HTMLButtonElement>('[data-tab="lensing"]')!;
        const psTab = modal.el.querySelector<HTMLButtonElement>('[data-tab="phase-space"]')!;
        assert.equal(lensTab.getAttribute('type'), 'button');
        assert.equal(lensTab.getAttribute('aria-selected'), 'true');
        assert.equal(psTab.getAttribute('aria-selected'), 'false');
        assert.equal(lensTab.getAttribute('aria-controls'), tabPanel.id);

        // Slider NaN/Infinity/out-of-bounds clamping
        const zlInput = modal.el.querySelector<HTMLInputElement>('[data-slider="zl"]')!;
        const zsInput = modal.el.querySelector<HTMLInputElement>('[data-slider="zs"]')!;
        const zlVal = modal.el.querySelector<HTMLElement>('[data-val="zl"]')!;
        const zsVal = modal.el.querySelector<HTMLElement>('[data-val="zs"]')!;

        zlInput.value = '9.99';
        zlInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(zlVal.textContent, LENS_Z_MAX.toFixed(2));
        assert.equal(zlInput.value, LENS_Z_MAX.toFixed(2));

        zsInput.value = 'not-a-number';
        zsInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(zsVal.textContent?.includes('NaN'), false);
        assert.ok(Number.isFinite(Number(zsVal.textContent)));

        // Switching tabs immediately cancels pending lensing debounce timer
        const countBeforeSwitch = sentBodies.length;
        psTab.click();
        assert.equal(tabPanel.getAttribute('aria-labelledby'), 'lp-tab-phase-space');
        await flushAsync(180);
        // Only the phase-space fetch should have fired, NOT the stale debounced lensing fetch
        assert.equal(sentBodies.length, countBeforeSwitch + 1);
        assert.equal(sentBodies[sentBodies.length - 1]?.preset, 'tng_cluster');

        // Drag from inside dialog to backdrop must NOT close modal
        dialog.dispatchEvent(
          new window.PointerEvent('pointerdown', { button: 0, bubbles: true }) as unknown as Event,
        );
        modal.el.dispatchEvent(
          new window.PointerEvent('pointerup', { button: 0, bubbles: true }) as unknown as Event,
        );
        modal.el.dispatchEvent(
          new window.MouseEvent('click', { button: 0, bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), true);

        // Escape closes modal via ModalFocusTrap({ onEscape })
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Direct backdrop click closes when reopened
        modal.open('lensing');
        assert.equal(modal.isOpen(), true);
        modal.el.dispatchEvent(
          new window.PointerEvent('pointerdown', { button: 0, bubbles: true }) as unknown as Event,
        );
        modal.el.dispatchEvent(
          new window.PointerEvent('pointerup', { button: 0, bubbles: true }) as unknown as Event,
        );
        modal.el.dispatchEvent(
          new window.MouseEvent('click', { button: 0, bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('safely escapes XSS error payloads and handles malformed JSON / non-object responses', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const xssPayload = `${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE}`;

      globalThis.fetch = (async () => makeJsonResponse({ error: xssPayload }, 500)) as typeof fetch;
      const modal = new LensingPhaseSpaceModal();
      document.body.appendChild(modal.el);
      try {
        modal.open('lensing');
        await flushAsync(25);
        const banner = modal.el.querySelector<HTMLElement>('.lp-status-banner[role="alert"][aria-live="polite"]');
        assert.ok(banner, 'alert banner must be rendered');
        assert.equal(banner.querySelectorAll('script').length, 0, 'XSS script tag must not become DOM node');
        assert.ok((banner.textContent ?? '').includes(xssPayload));

        // Null JSON error body with HTTP 502 must not throw TypeError
        globalThis.fetch = (async () => makeJsonResponse(null, 502, 'Bad Gateway')) as typeof fetch;
        await (modal as unknown as { fetchLensingAnalysis: () => Promise<void> }).fetchLensingAnalysis();
        assert.match(modal.el.querySelector('.lp-status-banner')?.textContent ?? '', /Bad Gateway/);

        // Non-object 200 payload (array) must render error banner cleanly
        globalThis.fetch = (async () => makeJsonResponse([1, 2, 3], 200)) as typeof fetch;
        await (modal as unknown as { fetchPhaseSpaceAnalysis: () => Promise<void> }).fetchPhaseSpaceAnalysis();
        assert.match(
          modal.el.querySelector('.lp-status-banner')?.textContent ?? '',
          /Invalid phase-space analysis payload/,
        );
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('tolerates NaN/Infinity/missing arrays across all 4 canvas renderers, hover, and pointer capture failures', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      window.HTMLCanvasElement.prototype.getContext = (() => makeMockCanvasContext()) as unknown as typeof origGetContext;

      const malformedLensing = {
        cache_key: 'offline-bad-grid',
        preset: '../evil/name',
        source_label: '',
        cosmology: {
          z_l: 0.3,
          z_s: 1.5,
          d_l_mpc: NaN,
          d_s_mpc: Infinity,
          d_ls_mpc: 0,
          kpc_per_arcsec: 0,
          sigma_crit_msun_kpc2: NaN,
          sigma_crit_msun_pc2: NaN,
        },
        grid_n: 2,
        half_extent_kpc: 100,
        half_extent_arcsec: 20,
        pixel_scale_kpc: 50,
        pixel_scale_arcsec: 10,
        m200c_msun: -1,
        c200c: NaN,
        r200c_kpc: NaN,
        theta_e_arcsec: NaN,
        r_e_kpc: NaN,
        theta_e_area_arcsec: NaN,
        kappa_max: NaN,
        gamma_max: Infinity,
        abs_mu_max: NaN,
        is_supercritical: true,
        sigma_msun_pc2: [NaN, Infinity, -1, 1],
        kappa_map: [NaN, 0.5, Infinity, -2],
        gamma_map: [NaN, 0.2, 0.3, Infinity],
        mu_map: [NaN, -5, Infinity, 2],
        alpha_x_arcsec: [],
        alpha_y_arcsec: [],
        tangential_critical_arcsec: [[NaN, 1], [1, 2]],
        radial_critical_arcsec: null,
        tangential_caustic_arcsec: undefined,
        radial_caustic_arcsec: [],
        delta_sigma_profile: [
          { r_in_kpc: 1, r_mid_kpc: NaN, r_out_kpc: 2, theta_mid_arcsec: 1, sigma_msun_pc2: 1, sigma_mean_enclosed_msun_pc2: 1, delta_sigma_msun_pc2: NaN, nfw_delta_sigma_msun_pc2: 10, tng_cat_o_delta_sigma_msun_pc2: 10, kappa_mean_enclosed: 0.1 },
          { r_in_kpc: 2, r_mid_kpc: 10, r_out_kpc: 20, theta_mid_arcsec: 2, sigma_msun_pc2: 10, sigma_mean_enclosed_msun_pc2: 20, delta_sigma_msun_pc2: 100, nfw_delta_sigma_msun_pc2: NaN, tng_cat_o_delta_sigma_msun_pc2: 80, kappa_mean_enclosed: 0.2 },
          { r_in_kpc: 20, r_mid_kpc: 50, r_out_kpc: 100, theta_mid_arcsec: 5, sigma_msun_pc2: 5, sigma_mean_enclosed_msun_pc2: 15, delta_sigma_msun_pc2: 40, nfw_delta_sigma_msun_pc2: 45, tng_cat_o_delta_sigma_msun_pc2: Infinity, kappa_mean_enclosed: 0.1 },
        ],
        mock_arcs: {
          grid_n: 2,
          half_extent_arcsec: 20,
          beta_x_arcsec: NaN,
          beta_y_arcsec: Infinity,
          source_re_arcsec: 0.2,
          source_ellip: 0.1,
          source_color: '#fff',
          total_magnification: NaN,
          peak_flux: NaN,
          lensed_flux: [NaN, 0.2, Infinity, -1],
          lensed_core_flux: [0.1, NaN, 0, 0],
          elapsed_ms: NaN,
        },
        csv: 'r,ds\n1,2\n',
        latex: '\\table{}',
        elapsed_ms: 1,
      };

      const malformedPhase = {
        preset: 'tng_cluster',
        source_label: '',
        from_catalog: false,
        m200c_msun: 0,
        r200c_kpc: NaN,
        c200c: Infinity,
        sigma_v_kms: NaN,
        redshift: NaN,
        n_satellites: NaN,
        global_f_quenched: NaN,
        global_f_hi_poor: Infinity,
        quench_log_ssfr: -11,
        hi_poor_threshold: 0.01,
        satellites: [
          { id: 1, r_proj_kpc: NaN, r_over_r200: 0.5, v_los_kms: 100, abs_v_over_sigma: 0.5, log_mstar: NaN, log_ssfr_yr: -12, f_hi: 0.01, t_infall_gyr: NaN, is_quenched: true, is_hi_poor: true, zone: 'E', zone_code: 'E' },
          { id: 2, r_proj_kpc: 100, r_over_r200: NaN, v_los_kms: NaN, abs_v_over_sigma: Infinity, log_mstar: 10, log_ssfr_yr: -10, f_hi: 0.2, t_infall_gyr: 1.0, is_quenched: false, is_hi_poor: false, zone: 'A', zone_code: 'A' },
        ],
        zone_stats: [
          { zone: 'proto', code: 'constructor', label: 'Evil', short_label: undefined, count: NaN, fraction_of_total: NaN, f_quenched: 1.5, f_quenched_lo: -0.2, f_quenched_hi: 2.0, f_hi_poor: NaN, f_hi_poor_lo: NaN, f_hi_poor_hi: Infinity, median_t_infall_gyr: NaN, median_log_mstar: Infinity },
        ],
        zone_polygons: [
          { zone: 'proto', code: 'toString', label: 'Bad', vertices: [[0, 0], [NaN, 1], [1, 0]], label_pos: [NaN, 0] },
        ],
        caustic_curve: [
          { r_over_r200: 0.1, r_kpc: 10, v_esc_kms: 1000, v_esc_over_sigma: NaN, v_esc_los_over_sigma: 2.1 },
          { r_over_r200: 2.0, r_kpc: 200, v_esc_kms: 500, v_esc_over_sigma: 1.8, v_esc_los_over_sigma: 1.2 },
        ],
        csv: 'a,b\n1,2\n',
        latex: '\\table{}',
        elapsed_ms: 1,
      };

      const notices: Array<[string, string | undefined]> = [];
      const modal = new LensingPhaseSpaceModal({
        onNotify: (msg, sub) => notices.push([msg, sub]),
      });
      document.body.appendChild(modal.el);
      try {
        globalThis.fetch = (async (url: unknown) => {
          const s = String(url);
          if (s.includes('/api/lensing/analyze')) return makeJsonResponse(malformedLensing, 200);
          if (s.includes('/api/phase-space/analyze')) return makeJsonResponse(malformedPhase, 200);
          return makeJsonResponse({}, 404);
        }) as typeof fetch;

        modal.open('lensing');
        await flushAsync(40);
        assert.equal(modal.el.querySelector('[data-slot="source-pill"]')?.textContent, 'Ready');
        assert.equal(modal.el.textContent?.includes('NaN'), false, 'NaN must never leak into lensing KPIs');
        assert.equal(modal.el.textContent?.includes('Infinity'), false, 'Infinity must never leak into lensing KPIs');

        // Exercise kappa, gamma, mu layers
        for (const layer of ['kappa', 'gamma', 'mu'] as const) {
          modal.el.querySelector<HTMLButtonElement>(`[data-layer="${layer}"]`)!.click();
        }

        // Exercise pointerdown/move/up when setPointerCapture throws and right-click is ignored
        const lensCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="lensing-map"]')!;
        lensCanvas.getBoundingClientRect = () =>
          ({ left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400 }) as DOMRect;
        lensCanvas.setPointerCapture = () => {
          throw new Error('capture unsupported');
        };
        lensCanvas.hasPointerCapture = () => true;
        lensCanvas.releasePointerCapture = () => {
          throw new Error('release unsupported');
        };
        assert.doesNotThrow(() => {
          lensCanvas.dispatchEvent(new window.PointerEvent('pointerdown', { button: 2, clientX: 200, clientY: 200 }) as unknown as Event);
          lensCanvas.dispatchEvent(new window.PointerEvent('pointerdown', { button: 0, clientX: NaN, clientY: 200 }) as unknown as Event);
          lensCanvas.dispatchEvent(new window.PointerEvent('pointerdown', { button: 0, clientX: 200, clientY: 200 }) as unknown as Event);
          lensCanvas.dispatchEvent(new window.PointerEvent('lostpointercapture') as unknown as Event);
        });
        assert.equal(document.documentElement.dataset.cursorLock, undefined);

        // Exercise null offscreen 2D context safety
        window.HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof origGetContext;
        assert.doesNotThrow(() =>
          (modal as unknown as { drawLensingMapCanvas: () => void }).drawLensingMapCanvas(),
        );
        window.HTMLCanvasElement.prototype.getContext = (() => makeMockCanvasContext()) as unknown as typeof origGetContext;

        // Switch to phase-space and verify malformed rows & hover badge use safeFixed
        modal.el.querySelector<HTMLButtonElement>('[data-tab="phase-space"]')!.click();
        await flushAsync(40);
        assert.equal(modal.el.textContent?.includes('NaN'), false, 'NaN must never leak into phase-space KPIs/table');
        const psCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="phase-space"]')!;
        psCanvas.getBoundingClientRect = () =>
          ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 }) as DOMRect;
        const hitX = 52 + (0.5 / 3.0) * (400 - 52 - 16);
        const hitY = 18 + (1 - 0.5 / 3.5) * (300 - 18 - 42);
        psCanvas.dispatchEvent(
          new window.PointerEvent('pointermove', { clientX: hitX, clientY: hitY }) as unknown as Event,
        );
        const hoverBadge = modal.el.querySelector<HTMLElement>('[data-slot="ps-hover"]')!;
        assert.equal(hoverBadge.style.display, 'block');
        assert.equal(hoverBadge.textContent?.includes('NaN'), false);

        // Verify store theme change triggers clean scheduled redraw without throwing
        store.patch({ theme: 'light' });
        await flushAsync(20);
        store.patch({ theme: 'dark' });
        await flushAsync(20);

        // Clipboard rejection during LaTeX export must be caught safely
        const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            clipboard: {
              writeText: () => Promise.reject(new Error('denied')),
            },
          },
        });
        try {
          modal.el.querySelector<HTMLButtonElement>('[data-export="ps-latex"]')!.click();
          await flushAsync(20);
          assert.ok(notices.some(([m]) => m === 'Copy unavailable'));
        } finally {
          if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
        }
      } finally {
        modal.destroy();
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts pending requests on close/destroy, removes all listeners, and passes static hygiene checks', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const signals: AbortSignal[] = [];
      globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        return new Promise<Response>(() => {});
      }) as typeof fetch;

      const winTracker = trackListeners(window as unknown as Parameters<typeof trackListeners>[0]);
      const docTracker = trackListeners(document as unknown as Parameters<typeof trackListeners>[0]);
      const winBase = winTracker.snapshot();
      const docBase = docTracker.snapshot();

      const modal = new LensingPhaseSpaceModal();
      document.body.appendChild(modal.el);
      try {
        modal.open('lensing');
        assert.equal(signals.length, 1);
        assert.equal(signals[0].aborted, false);
        modal.close({ silent: true });
        assert.equal(signals[0].aborted, true, 'close() must abort in-flight analyze request');

        modal.open('phase-space');
        assert.equal(signals.length, 2);
        modal.destroy();
        assert.equal(signals[1].aborted, true, 'destroy() must abort in-flight request');

        // open() after destroy() is a complete no-op
        modal.open('lensing');
        assert.equal(modal.isOpen(), false);
        assert.equal(signals.length, 2);
        assert.equal(modal.el.isConnected, false);

        assert.deepEqual(winTracker.diffCount(winBase), {}, 'window listeners leaked');
        assert.deepEqual(docTracker.diffCount(docBase), {}, 'document listeners leaked');
        assert.doesNotThrow(() => modal.destroy());
      } finally {
        winTracker.restore();
        docTracker.restore();
        globalThis.fetch = origFetch;
      }
    });

    const src = readFileSync(resolve(process.cwd(), 'src/components/LensingPhaseSpaceModal.ts'), 'utf8');
    assert.equal(/\stitle="[^"]+"/.test(src), false, 'no native title= attributes');
    assert.equal(/[\u00b7\u2022]/.test(src), false, 'no middle dot or bullet separators');
    assert.equal(/\p{Extended_Pictographic}/u.test(src), false, 'no emojis');
    assert.equal(/navigator\.clipboard/.test(src), false, 'no direct navigator.clipboard');
    assert.equal(/\.\.\.\s*new Set\(/.test(src), false, 'no useless spread of Set');
    assert.ok(src.includes('prefers-reduced-motion'), 'must retain prefers-reduced-motion');
    assert.ok(src.includes('bindBackdropClickGuard'), 'must use bindBackdropClickGuard');
  });
});
