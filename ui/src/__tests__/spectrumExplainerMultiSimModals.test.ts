import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MultiSimCompareModal,
  hasComparableCells,
  type CompareFieldId,
} from '../components/MultiSimCompareModal';
import {
  SpectrumExplainerModal,
  type ExplainerCaseId,
} from '../components/SpectrumExplainerModal';
import { settingsStore } from '../state/settings';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (val: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushAsync(ms = 0): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makeScriptPayload(): string {
  const lt = String.fromCharCode(60);
  return `${lt}script>window.__xss=1${lt}/script>`;
}

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function makeMockCanvas2d(calls?: string[]): CanvasRenderingContext2D {
  const noop = () => {};
  const grad = { addColorStop: noop };
  const record = (name: string) => () => {
    calls?.push(name);
  };
  return {
    save: noop,
    restore: noop,
    setTransform: noop,
    fillRect: record('fillRect'),
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    rect: noop,
    arc: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    setLineDash: noop,
    translate: noop,
    rotate: noop,
    drawImage: record('drawImage'),
    fillText: record('fillText'),
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    createLinearGradient: () => grad,
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
    }),
    putImageData: record('putImageData'),
    imageSmoothingEnabled: true,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D;
}

function patchCanvasPrototypes(
  windowObj: unknown,
  opts?: { throwToDataUrl?: boolean; drawCalls?: string[] },
): () => void {
  const proto = (
    windowObj as { HTMLCanvasElement: { prototype: { getContext: unknown; toDataURL: unknown } } }
  ).HTMLCanvasElement.prototype;
  const origGetContext = proto.getContext as (this: unknown, contextId: string, ...args: unknown[]) => unknown;
  const origToDataUrl = proto.toDataURL;
  const mockCtx = makeMockCanvas2d(opts?.drawCalls);
  proto.getContext = function getContextPatched(this: unknown, contextId: string, ...args: unknown[]) {
    if (contextId === '2d') return mockCtx;
    return origGetContext.call(this, contextId, ...args);
  };
  proto.toDataURL = function toDataUrlPatched() {
    if (opts?.throwToDataUrl) {
      throw new Error('tainted canvas');
    }
    return 'data:image/png;base64,AA==';
  };
  return () => {
    proto.getContext = origGetContext;
    proto.toDataURL = origToDataUrl;
  };
}

function setElementRect(el: HTMLElement, width: number, height: number, left = 0, top = 0): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }),
  });
}

function makeComparePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const gs = 4;
  const n = gs * gs;
  return {
    sim_a: {
      id: 'sim-a',
      name: 'TNG50-1 488530',
      suite: 'TNG50-1',
      scale: 'CGM',
      m200c_msun: 1.5e12,
      mstar_msun: 1.0e11,
      r200c_kpc: 240,
      sfr_msun_yr: 5.2,
      redshift: 0,
      num_cells: 1000,
      is_active_snapshot: false,
      physics_summary: 'Magnetized kinetic AGN feedback',
    },
    sim_b: {
      id: 'sim-b',
      name: 'FIRE-2 m12i',
      suite: 'FIRE-2',
      scale: 'CGM',
      m200c_msun: 8.0e11,
      mstar_msun: 7.0e10,
      r200c_kpc: 190,
      sfr_msun_yr: 8.1,
      redshift: 0,
      num_cells: 1000,
      is_active_snapshot: false,
      physics_summary: 'Bursty stellar feedback',
    },
    field: 'nH',
    field_label: 'nH Density',
    field_unit: 'cm^-3',
    scale_mode: 'virial',
    axis_unit: 'R_200c',
    view: 'face_on',
    yaw_deg: 0,
    pitch_deg: 0,
    grid_size: gs,
    half_extent: 1.15,
    shared_min: -5.5,
    shared_max: -1.5,
    a_min: -5.2,
    a_max: -1.7,
    b_min: -5.4,
    b_max: -1.9,
    residual_abs_max: 1.2,
    map_a: Array.from({ length: n }, (_, i) => -4.5 + i * 0.1),
    map_b: Array.from({ length: n }, (_, i) => -4.6 + i * 0.1),
    residual_map: Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 0.2 : -0.2)),
    frac_residual_map: Array.from({ length: n }, () => 0.05),
    scorecard: {
      pearson_r: 0.912,
      ssim: 0.845,
      rmse_dex: 0.24,
      mae_dex: 0.19,
      median_delta_dex: 0.03,
      emd_phase_w1: 0.31,
      w1_log_nh: 0.18,
      w1_log_t: 0.22,
      ks_stat_field: 0.11,
      ks_p_field: 0.4,
      ks_stat_nh: 0.1,
      ks_p_nh: 0.5,
      ks_stat_temp: 0.12,
      ks_p_temp: 0.35,
      delta_fc_ovi: -0.08,
      delta_fc_hi: 0.12,
      delta_fc_mgii: 0.04,
      delta_fc_civ: -0.02,
      m_cgm_a_msun: 1.1e11,
      m_cgm_b_msun: 9.0e10,
      delta_log_m_cgm_dex: 0.09,
      k0_a_kev_cm2: 18,
      k0_b_kev_cm2: 24,
      f_cool_a: 0.42,
      f_cool_b: 0.58,
      f_warm_a: 0.35,
      f_warm_b: 0.25,
      f_hot_a: 0.23,
      f_hot_b: 0.17,
    },
    radial_profiles: [
      {
        r_over_r200: 0.1,
        r_kpc_a: 24,
        r_kpc_b: 19,
        log_ne_a: -2.6,
        log_ne_b: -2.8,
        log_ne_a_p16: -2.9,
        log_ne_a_p84: -2.3,
        log_ne_b_p16: -3.1,
        log_ne_b_p84: -2.5,
        delta_log_ne: 0.2,
        log_t_a: 5.9,
        log_t_b: 5.7,
        delta_log_t: 0.2,
        log_k_a: 1.4,
        log_k_b: 1.2,
        log_k_a_p16: 1.1,
        log_k_a_p84: 1.7,
        log_k_b_p16: 0.9,
        log_k_b_p84: 1.5,
        delta_log_k: 0.2,
        log_z_a: -0.5,
        log_z_b: -0.7,
        delta_log_z: 0.2,
        log_pth_a: 3.3,
        log_pth_b: 2.9,
        delta_log_pth: 0.4,
        tcool_over_tff_a: 12,
        tcool_over_tff_b: 9,
      },
      {
        r_over_r200: 0.5,
        r_kpc_a: 120,
        r_kpc_b: 95,
        log_ne_a: -3.5,
        log_ne_b: -3.7,
        log_ne_a_p16: -3.8,
        log_ne_a_p84: -3.2,
        log_ne_b_p16: -4.0,
        log_ne_b_p84: -3.4,
        delta_log_ne: 0.2,
        log_t_a: 5.6,
        log_t_b: 5.4,
        delta_log_t: 0.2,
        log_k_a: 1.9,
        log_k_b: 1.7,
        log_k_a_p16: 1.6,
        log_k_a_p84: 2.2,
        log_k_b_p16: 1.4,
        log_k_b_p84: 2.0,
        delta_log_k: 0.2,
        log_z_a: -0.9,
        log_z_b: -1.1,
        delta_log_z: 0.2,
        log_pth_a: 2.1,
        log_pth_b: 1.7,
        delta_log_pth: 0.4,
        tcool_over_tff_a: 20,
        tcool_over_tff_b: 16,
      },
    ],
    covering_fractions: [
      {
        ion: 'HI',
        threshold_log_n: 14,
        fc_inner_a: 0.72,
        fc_inner_b: 0.6,
        delta_fc_inner: 0.12,
        fc_virial_a: 0.45,
        fc_virial_b: 0.38,
        delta_fc_virial: 0.07,
        bins: [],
      },
      {
        ion: 'OVI',
        threshold_log_n: 14,
        fc_inner_a: 0.55,
        fc_inner_b: 0.63,
        delta_fc_inner: -0.08,
        fc_virial_a: 0.32,
        fc_virial_b: 0.41,
        delta_fc_virial: -0.09,
        bins: [],
      },
    ],
    phase_diff: {
      n_bins: 4,
      log_nh_min: -6,
      log_nh_max: 0,
      log_t_min: 3.5,
      log_t_max: 8,
      phase_a: Array(16).fill(0.05),
      phase_b: Array(16).fill(0.04),
      phase_diff: Array.from({ length: 16 }, (_, i) => (i % 2 === 0 ? 0.01 : -0.01)),
      phase_max: 0.1,
      phase_diff_abs_max: 0.02,
    },
    provenance: 'offline-unit-test',
    csv_summary: 'metric,value\npearson_r,0.912\n',
    apj_latex: '\\begin{deluxetable}{lc}\\end{deluxetable}',
    elapsed_ms: 42,
    ...overrides,
  };
}

describe('SpectrumExplainerModal hardening & offline behavior', () => {
  it('normalizes invalid cases, syncs theme/tooltips into URL, and handles load/error/retry cleanly', async () => {
    await withDom(async ({ window, document }) => {
      const prevTooltips = settingsStore.get().tooltipsEnabled;
      document.documentElement.setAttribute('data-theme', 'light');
      settingsStore.update({ tooltipsEnabled: false });

      const modal = new SpectrumExplainerModal();
      try {
        modal.open(123 as unknown as ExplainerCaseId);
        assert.equal(modal.getActiveCase(), 'full', 'non-string caseId must normalize to full');

        const frame = modal.el.querySelector<HTMLIFrameElement>('[data-explainer-frame]')!;
        const errOverlay = modal.el.querySelector<HTMLElement>('[data-explainer-error]')!;
        const errMsg = modal.el.querySelector<HTMLElement>('[data-explainer-error-message]')!;
        const retryBtn = modal.el.querySelector<HTMLButtonElement>('[data-explainer-retry]')!;
        const skeleton = modal.el.querySelector<HTMLElement>('[data-explainer-skeleton]')!;
        const pill = modal.el.querySelector<HTMLElement>('[data-explainer-computing-pill]')!;
        const hairline = modal.el.querySelector<HTMLElement>('[data-explainer-loading-hairline]')!;

        const src = frame.getAttribute('src') ?? '';
        assert.ok(src.includes('theme=light'), 'URL should include active light theme');
        assert.ok(src.includes('tooltips=0'), 'URL should propagate disabled tooltips setting');
        assert.equal(errOverlay.hidden, true);
        assert.equal(skeleton.hidden, false);

        // Simulated iframe error displays safe plain-text alert and hides loading chrome
        frame.dispatchEvent(new window.Event('error') as unknown as Event);
        assert.equal(errOverlay.hidden, false);
        assert.equal(errOverlay.getAttribute('role'), 'alert');
        assert.match(errMsg.textContent ?? '', /Unable to load/);
        assert.equal(skeleton.hidden, true);
        assert.equal(pill.hidden, true);
        assert.equal(hairline.hidden, true);

        // Retry clears error overlay and resumes loading
        retryBtn.click();
        assert.equal(errOverlay.hidden, true);
        assert.equal(pill.hidden, false);
        assert.equal(hairline.hidden, false);

        // Load clears loading state and error overlay
        frame.dispatchEvent(new window.Event('load') as unknown as Event);
        assert.equal(pill.hidden, true);
        assert.equal(hairline.hidden, true);
        assert.equal(errOverlay.hidden, true);

        // Switching to legacy/invalid case normalizes to full
        modal.setCase('not-a-case' as ExplainerCaseId);
        assert.equal(modal.getActiveCase(), 'full');

        // Close clears frame to about:blank and hides overlays
        modal.close({ silent: true });
        assert.equal(frame.getAttribute('src'), 'about:blank');
        assert.equal(errOverlay.hidden, true);
      } finally {
        modal.dispose();
        settingsStore.update({ tooltipsEnabled: prevTooltips });
        document.documentElement.removeAttribute('data-theme');
      }
    });
  });

  it('gives the keyboard back to the page when the opener is gone by the time it closes', async () => {
    await withDom(async ({ document }) => {
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();
      const modal = new SpectrumExplainerModal();
      try {
        modal.open();
        opener.remove(); // the Labs Hub row that opened it is not there any more
        modal.el.querySelector<HTMLIFrameElement>('[data-explainer-frame]')!.focus();
        assert.ok(modal.el.contains(document.activeElement));
        modal.close({ silent: true });
        assert.ok(document.activeElement === document.body, "focus must return to the page");
      } finally {
        modal.dispose();
      }
    });
  });

  it('guards backdrop drags, keyboard F/Escape/IME rules, postMessage origins, and fullscreen races', async () => {
    await withDom(async ({ window, document }) => {
      let exitCalls = 0;
      const fsDeferred = deferred<void>();
      const origExit = document.exitFullscreen;
      Object.defineProperty(document, 'exitFullscreen', {
        configurable: true,
        value: async () => {
          exitCalls += 1;
          Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
        },
      });
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });

      const modal = new SpectrumExplainerModal();
      try {
        modal.open('clean');
        const card = modal.el.querySelector<HTMLElement>('[data-explainer-dialog]')!;
        const frame = modal.el.querySelector<HTMLIFrameElement>('[data-explainer-frame]')!;

        // Drag starting inside card and releasing on backdrop must NOT close
        card.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Untrusted postMessage origin and invalid payloads must be ignored
        const sendMsg = (data: unknown, origin: string, source: unknown = frame.contentWindow) => {
          const ev = new window.MessageEvent('message', {
            data,
            origin,
            source: source as unknown as typeof window | null,
          });
          window.dispatchEvent(ev as unknown as Parameters<typeof window.dispatchEvent>[0]);
        };
        sendMsg({ type: 'cgs:explainer-close' }, 'https://evil.example');
        sendMsg({ type: 'cgs:explainer-close' }, '');
        sendMsg({ type: 'cgs:explainer-close' }, 'null');
        sendMsg(null, window.location.origin);
        sendMsg({ type: 42 }, window.location.origin);
        if (frame.contentWindow) {
          sendMsg({ type: 'cgs:explainer-close' }, window.location.origin, window);
        }
        assert.equal(modal.isOpen(), true, 'untrusted or malformed postMessage must be ignored');

        // Keyboard F ignored on editable target, with modifier keys, or while IME composing
        const input = document.createElement('input');
        card.appendChild(input);
        input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }) as unknown as Event);
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }) as unknown as Event);
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', isComposing: true, bubbles: true, cancelable: true }) as unknown as Event);
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }) as unknown as Event);
        await flushAsync();
        assert.equal(modal.isFullscreen(), false);
        assert.equal(modal.isOpen(), true);
        input.remove();

        // Fullscreen promise race: close() before requestFullscreen resolves must exit native fullscreen cleanly
        Object.defineProperty(modal.el, 'requestFullscreen', {
          configurable: true,
          value: async () => {
            await fsDeferred.promise;
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: modal.el });
          },
        });
        const fsPromise = modal.enterFullscreen();
        assert.equal(modal.isFullscreen(), true);
        // Backdrop click while fullscreen must NOT close modal
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        modal.close({ silent: true });
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.isFullscreen(), false);

        fsDeferred.resolve();
        await fsPromise;
        assert.equal(exitCalls >= 1, true, 'late-resolving requestFullscreen after close must exit fullscreen');
        assert.equal(modal.isFullscreen(), false);

        // Direct backdrop click when open & not fullscreen closes
        modal.open('hot');
        assert.equal(modal.isOpen(), true);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.dispose();
        Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: origExit });
      }
    });
  });

  it('prevents reopening, focus theft, or listener re-registration after dispose()', async () => {
    await withDom(async ({ window, document }) => {
      let rafQueue: FrameRequestCallback[] = [];
      const origRaf = globalThis.requestAnimationFrame;
      const origCaf = globalThis.cancelAnimationFrame;
      let nextId = 1;
      const pending = new Map<number, FrameRequestCallback>();
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        const id = nextId++;
        pending.set(id, cb);
        rafQueue.push(cb);
        return id;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) => {
        pending.delete(id);
      }) as typeof cancelAnimationFrame;

      const opener = document.createElement('button');
      const otherBtn = document.createElement('button');
      document.body.append(opener, otherBtn);
      opener.focus();

      const modal = new SpectrumExplainerModal();
      try {
        modal.open('damped');
        modal.close({ silent: true });
        otherBtn.focus();

        // Dispose cancels queued focus restoration RAF and blocks re-open
        modal.dispose();
        modal.dispose();
        for (const cb of pending.values()) cb(0);
        assert.strictEqual(document.activeElement, otherBtn, 'disposed modal must not steal focus back');

        modal.open('full');
        modal.toggle('clean');
        modal.setCase('hot');
        await modal.enterFullscreen();
        await modal.toggleFullscreen();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.isFullscreen(), false);
        assert.equal(modal.el.isConnected, false);

        // No stray listeners should react
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.ok(rafQueue.length >= 1);
      } finally {
        rafQueue = [];
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCaf;
        modal.dispose();
      }
    });
  });
});

/** A server where every asked object is already downloaded; `compare` answers the comparison itself. */
function withCachedCells(compare: (url: string, init?: RequestInit) => Promise<Response>): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    const id = new URL(String(url), 'http://x').searchParams.get('object_id');
    return id
      ? Promise.resolve(makeJsonResponse({ available: true, object_id: id, bytes: 8e6, cached: true, n_cells: 9, route: 'cells' }))
      : compare(url, init);
  }) as typeof fetch;
}

describe('MultiSimCompareModal hardening & offline behavior', () => {
  it('shows no picture and no numbers for an object without real cells, and asks before a big download', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasPrototypes(window);
      const origFetch = globalThis.fetch;
      const compared: string[] = [];
      let hosted: (id: string) => Response = (id) => makeJsonResponse({ code: 'bundle_not_found', detail: { object_id: id } }, false, 404);
      globalThis.fetch = ((url: string) => {
        const id = new URL(String(url), 'http://x').searchParams.get('object_id');
        if (id) return Promise.resolve(hosted(id));
        compared.push(String(url));
        return Promise.resolve(makeJsonResponse(makeComparePayload()));
      }) as typeof fetch;
      const modal = new MultiSimCompareModal();
      document.body.appendChild(modal.el);
      const slot = (name: string) => modal.el.querySelector<HTMLElement>(`[data-slot="${name}"]`)!;
      const button = modal.el.querySelector<HTMLButtonElement>('[data-action="load-cells"]')!;
      try {
        modal.open();
        await flushAsync(20);
        assert.match(slot('ms-empty-text').textContent ?? '', /TNG100-1 Subhalo 433936: No real cells hosted/);
        assert.equal(slot('ms-empty').hidden, false);
        assert.equal(slot('ms-scorecard').style.visibility, 'hidden');
        assert.doesNotMatch(slot('ms-scorecard').textContent ?? '', /\d dex/);
        assert.deepEqual(compared, []);

        // a second try asks like the first one
        hosted = () => makeJsonResponse({ error: 'busy' }, false, 503);
        modal.el.querySelector<HTMLButtonElement>('[data-action="swap-sims"]')!.click();
        await flushAsync(20);
        assert.equal(button.textContent, 'Try Again');
        hosted = (id) => makeJsonResponse({ available: true, object_id: id, bytes: 60e6, cached: false, n_cells: 9, route: 'cells' });
        button.click();
        await flushAsync(20);
        assert.equal(button.textContent, 'Download');
        assert.deepEqual(compared, []);

        hosted = (id) => makeJsonResponse({ available: true, object_id: id, bytes: 60e6, cached: false, n_cells: 9, route: 'cells' });
        modal.el.querySelector<HTMLButtonElement>('[data-action="swap-sims"]')!.click();
        await flushAsync(20);
        assert.match(slot('ms-empty-text').textContent ?? '', /Download 120 MB of real cells, once/);
        assert.deepEqual(compared, [], 'a big download waits for one click');
        button.click();
        await flushAsync(20);
        assert.equal(compared.length, 1);
        assert.equal(slot('ms-empty').hidden, true);
        assert.equal(slot('ms-scorecard').style.visibility, '');
        assert.match(slot('ms-scorecard').textContent ?? '', /\d dex/);

        // the server goes away: the old numbers must not stay under the new names
        globalThis.fetch = (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch;
        modal.el.querySelector<HTMLButtonElement>('[data-action="swap-sims"]')!.click();
        await flushAsync(20);
        assert.equal(slot('ms-scorecard').style.visibility, 'hidden');
        assert.doesNotMatch(slot('ms-scorecard').textContent ?? '', /\d dex/);
        assert.match(slot('ms-empty-text').textContent ?? '', /did not answer/);
        assert.equal(button.textContent, 'Try Again');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('compares the file that is open now, not the one picked on the last visit', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasPrototypes(window);
      const origFetch = globalThis.fetch;
      const before = store.get().activeObject;
      const sent: Array<{ sim_a: { id: string; name: string } }> = [];
      globalThis.fetch = withCachedCells(async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return makeJsonResponse(makeComparePayload());
      });
      const open = (name: string, hdf5Path?: string) => store.patch({ activeObject: { ...before, id: `native-${name}`, name, hdf5Path } });
      open('X', '/data/x.hdf5');
      const modal = new MultiSimCompareModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        const pick = modal.el.querySelector<HTMLSelectElement>('[data-slot="ms-sim-a"]')!;
        pick.value = 'active';
        pick.dispatchEvent(new window.Event('change') as unknown as Event);
        await flushAsync(20);
        assert.equal(sent.at(-1)!.sim_a.name, 'X');
        modal.close();
        open('Y', '/data/y.hdf5');
        modal.open();
        await flushAsync(20);
        assert.equal(sent.at(-1)!.sim_a.name, 'Y');
        modal.close();
        open('Z');
        modal.open();
        await flushAsync(20);
        assert.notEqual(sent.at(-1)!.sim_a.id, 'active', 'no file is open any more');
      } finally {
        modal.destroy();
        store.patch({ activeObject: before });
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('never shows the last answer under a field chosen after it, and names the picture after what it shows', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasPrototypes(window);
      const origFetch = globalThis.fetch;
      const asked: string[] = [];
      globalThis.fetch = withCachedCells((_url, init) => {
        const { field, sim_a, sim_b } = JSON.parse(String(init?.body)) as Record<string, string>;
        asked.push(field);
        return asked.length === 1 ? Promise.resolve(makeJsonResponse(makeComparePayload({ field, sim_a, sim_b }))) : new Promise(() => {});
      });
      const saved: string[] = [];
      const createElement = document.createElement.bind(document);
      document.createElement = ((tag: string) => {
        const el = createElement(tag);
        if (tag === 'a') el.click = () => void saved.push((el as HTMLAnchorElement).download);
        return el;
      }) as typeof document.createElement;
      const modal = new MultiSimCompareModal();
      document.body.appendChild(modal.el);
      const scorecard = modal.el.querySelector<HTMLElement>('[data-slot="ms-scorecard"]')!;
      try {
        modal.open();
        await flushAsync(20);
        assert.match(scorecard.textContent ?? '', /\d dex/);
        const pick = modal.el.querySelector<HTMLSelectElement>('[data-slot="ms-field"]')!;
        pick.value = 'T';
        pick.dispatchEvent(new window.Event('change') as unknown as Event);
        await flushAsync(5);
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-png"]')!.click();
        assert.match(saved.at(-1) ?? '', /_nH_2x\.png$/, 'the picture is still density while temperature loads');
        modal.close();
        modal.open();
        await flushAsync(20);
        assert.deepEqual(asked, ['nH', 'T', 'T'], 'the unanswered choice is asked again');
        assert.equal(scorecard.style.visibility, 'hidden');
        assert.doesNotMatch(scorecard.textContent ?? '', /\d dex/);
      } finally {
        modal.destroy();
        document.createElement = createElement;
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('offers only galaxies whose hosted cells can be compared, and the opened file only when one is open', () => {
    const cgm = (id: string, suite: string, r200c?: number) => hasComparableCells({ id, suite, r200c, scale: 'CGM' });
    assert.ok(cgm('cgm-488530', 'TNG50-1', 246.4) && cgm('cgm-m11b', 'FIRE-2', 68.2));
    // 0.85 GB in bricks, nothing hosted, cut off inside the halo, no virial radius
    assert.ok(!cgm('cgm-m12i', 'FIRE-2', 189.8) && !cgm('cgm-dreams_cdm_sb5_box_0000', 'DREAMS-CDM_SB5', 200));
    assert.ok(!cgm('cgm-tng300_sub1338052', 'TNG300-1', 341) && !cgm('cgm-x', 'TNG50-1'));
    assert.ok(!hasComparableCells({ id: 'icm-tngc_h252455', suite: 'TNG-Cluster', scale: 'ICM', r200c: 300 }));

    return withDom(async () => {
      const modal = new MultiSimCompareModal();
      const ids = [...modal.el.querySelectorAll<HTMLOptionElement>('[data-slot="ms-sim-a"] option')].map((o) => o.value);
      assert.ok(ids.includes('cgm-488530'));
      assert.ok(!ids.includes('active') && !ids.includes('cgm-m12i') && !ids.some((id) => !id.startsWith('cgm-')), ids.join(' '));
      modal.destroy();
    });
  });


  it('supports Escape close via ModalFocusTrap, drag-safe backdrop close, and synced ARIA toggle states', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasPrototypes(window);
      const origFetch = globalThis.fetch;
      globalThis.fetch = withCachedCells(async () => makeJsonResponse(makeComparePayload()));

      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();

      const modal = new MultiSimCompareModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync(20);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Decorative header icon and readout dots are hidden from AT
        assert.equal(modal.el.querySelector('.ms-header-icon')?.getAttribute('aria-hidden'), 'true');
        assert.equal(modal.el.querySelector('.ms-dot-a')?.getAttribute('aria-hidden'), 'true');
        assert.equal(modal.el.querySelector('.ms-dot-b')?.getAttribute('aria-hidden'), 'true');

        // Segmented and toggle buttons keep aria-pressed synced
        const physBtn = modal.el.querySelector<HTMLButtonElement>('[data-scale-mode="physical"]')!;
        const virialBtn = modal.el.querySelector<HTMLButtonElement>('[data-scale-mode="virial"]')!;
        assert.equal(virialBtn.getAttribute('aria-pressed'), 'true');
        assert.equal(physBtn.getAttribute('aria-pressed'), 'false');
        physBtn.click();
        assert.equal(virialBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(physBtn.getAttribute('aria-pressed'), 'true');

        const lockCamBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="toggle-lock-cam"]')!;
        assert.equal(lockCamBtn.getAttribute('aria-pressed'), 'true');
        lockCamBtn.click();
        assert.equal(lockCamBtn.getAttribute('aria-pressed'), 'false');

        const lockBoundsBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="toggle-lock-bounds"]')!;
        assert.equal(lockBoundsBtn.getAttribute('aria-pressed'), 'true');
        lockBoundsBtn.click();
        assert.equal(lockBoundsBtn.getAttribute('aria-pressed'), 'false');

        // Drag starting inside card onto backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('[data-multisim-compare-dialog]')!;
        card.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // defaultPrevented Escape must be ignored
        const prevented = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        prevented.preventDefault();
        document.dispatchEvent(prevented as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Escape closes modal and consumes event
        const esc = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.dispatchEvent(esc as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.equal(esc.defaultPrevented, true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Clean backdrop click closes when reopened
        modal.open('self_check_zero');
        await flushAsync(10);
        assert.equal(modal.isOpen(), true);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('aborts superseded fetches, rejects malformed JSON safely, and escapes XSS/errors without raw HTML', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasPrototypes(window);
      const origFetch = globalThis.fetch;
      const notices: Array<{ msg: string; sub?: string }> = [];
      const signals: AbortSignal[] = [];
      const pending: Array<Deferred<Response>> = [];

      globalThis.fetch = withCachedCells((_url, init) => {
        if (init?.signal) signals.push(init.signal);
        const d = deferred<Response>();
        pending.push(d);
        return d.promise;
      });

      const modal = new MultiSimCompareModal({
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync(5);
        assert.equal(pending.length, 1);

        // Switching preset aborts previous request
        const fieldSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="ms-field"]')!;
        fieldSel.value = 'bogus_field' as CompareFieldId;
        fieldSel.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(pending.length, 1, 'invalid field value must be ignored');

        fieldSel.value = 'OVI';
        fieldSel.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(signals[0].aborted, true);
        await flushAsync(5);
        assert.equal(pending.length, 2);

        // Malformed payload rejected cleanly without crashing
        pending[1].resolve(makeJsonResponse({ grid_size: 99999 }));
        await flushAsync(20);
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="ms-status"]')!;
        assert.equal(statusEl.textContent, 'Error');
        assert.equal(notices.length, 1);
        assert.match(notices[0].sub ?? '', /Malformed comparison response/);

        // HTTP error containing constructed script tag stays plain text
        const scriptPayload = makeScriptPayload();
        modal.el.querySelector<HTMLButtonElement>('[data-view-mode="edge_on"]')?.click();
        await flushAsync(5);
        assert.equal(pending.length, 3);
        pending[2].resolve(makeJsonResponse(`boom ${scriptPayload}`, false, 500));
        await flushAsync(20);
        assert.equal(statusEl.textContent, 'Error');
        assert.equal(modal.el.querySelector('script'), null);

        // XSS payload inside sim metadata is escaped in scorecard and readout, with no pipe separators
        modal.el.querySelector<HTMLButtonElement>('[data-view-mode="iso"]')?.click();
        await flushAsync(5);
        assert.equal(pending.length, 4);
        const xssPayload = makeComparePayload({
          sim_a: {
            id: '../../bad:id',
            name: `A ${scriptPayload} <img src=x onerror=alert(1)>`,
            suite: `SuiteA ${scriptPayload}`,
            scale: 'CGM',
            m200c_msun: Number.NaN,
            mstar_msun: -10,
            r200c_kpc: Number.POSITIVE_INFINITY,
            sfr_msun_yr: 0,
            redshift: 0,
            num_cells: 10,
            is_active_snapshot: false,
            physics_summary: 'test',
          },
          sim_b: {
            id: 'sim-b',
            name: 'SuiteB Name',
            suite: 'SuiteB',
            scale: 'CGM',
            m200c_msun: 0,
            mstar_msun: 0,
            r200c_kpc: Number.NaN,
            sfr_msun_yr: 0,
            redshift: 0,
            num_cells: 10,
            is_active_snapshot: false,
            physics_summary: 'test',
          },
          elapsed_ms: Number.NaN,
          half_extent: 0,
          residual_abs_max: 0,
          shared_min: Number.NaN,
          shared_max: Number.POSITIVE_INFINITY,
          map_a: [Number.NaN, Number.POSITIVE_INFINITY, -3, -2, -4, -3, -2, -1, -4, -3, -2, -1, -4, -3, -2, -1],
          map_b: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          residual_map: Array(16).fill(0),
          scorecard: {
            ...(makeComparePayload().scorecard as Record<string, number>),
            pearson_r: Number.NaN,
            ssim: Number.POSITIVE_INFINITY,
            emd_phase_w1: Number.NaN,
            f_cool_a: 2.5,
            f_cool_b: Number.NaN,
          },
          radial_profiles: [
            {
              ...(makeComparePayload().radial_profiles as Array<Record<string, number>>)[0],
              r_over_r200: 0,
              log_ne_a: Number.NaN,
              log_ne_b: -3.2,
            },
            {
              ...(makeComparePayload().radial_profiles as Array<Record<string, number>>)[1],
              r_over_r200: 0.4,
              log_ne_a: -3.1,
              log_ne_b: Number.POSITIVE_INFINITY,
            },
          ],
          phase_diff: {
            n_bins: 0,
            log_nh_min: 0,
            log_nh_max: 0,
            log_t_min: 5,
            log_t_max: 5,
            phase_a: [],
            phase_b: [],
            phase_diff: [],
            phase_max: 0,
            phase_diff_abs_max: 0,
          },
        });

        const stage = modal.el.querySelector<HTMLCanvasElement>('[data-slot="ms-stage-canvas"]')!;
        const radial = modal.el.querySelector<HTMLCanvasElement>('[data-slot="ms-radial-canvas"]')!;
        const bottom = modal.el.querySelector<HTMLCanvasElement>('[data-slot="ms-bottom-canvas"]')!;
        setElementRect(stage, 640, 420);
        setElementRect(radial, 320, 200);
        setElementRect(bottom, 320, 200);

        pending[3].resolve(makeJsonResponse(xssPayload));
        await flushAsync(20);

        assert.equal(modal.el.querySelector('script'), null, 'no script tags may be injected');
        assert.equal(modal.el.querySelector('img'), null, 'no img tags may be injected');
        assert.match(statusEl.textContent ?? '', /4x4, 0 ms/, `notices=${JSON.stringify(notices)}`);
        const scorecard = modal.el.querySelector<HTMLElement>('[data-slot="ms-scorecard"]')!;
        const readout = modal.el.querySelector<HTMLElement>('[data-slot="ms-readout"]')!;
        assert.match(scorecard.textContent ?? '', /N\/A/);
        assert.match(scorecard.textContent ?? '', /100% vs N\/A/);
        assert.equal((readout.textContent ?? '').includes('|'), false, 'readout must not render pipe separators');
        assert.match(readout.textContent ?? '', /N\/A kpc/);

        // Switch bottom tab to covering fractions and radial metrics with non-finite data
        modal.el.querySelector<HTMLButtonElement>('[data-bottom-tab="covering"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-radial-metric="T"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-radial-metric="K"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-radial-metric="Z"]')?.click();

        // Swap sims and verify picker updates without throwing
        modal.el.querySelector<HTMLButtonElement>('[data-action="swap-sims"]')?.click();
        assert.equal(signals[3]?.aborted, true, 'swap-sims starts a fresh fetch superseding prior controller');
        await flushAsync(5);
        assert.equal(pending.length, 5);
        pending[4].reject(new Error('network down'));
        await flushAsync(10);
        assert.equal(statusEl.textContent, 'Error');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('handles wheel/pointer bounds, blink timer teardown, export sanitization, and destroy() idempotency', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasPrototypes(window, { throwToDataUrl: false });
      const origFetch = globalThis.fetch;
      const origTheme = store.get().theme;
      const notices: string[] = [];
      const downloadedNames: string[] = [];

      const origCreateElement = document.createElement.bind(document);
      document.createElement = ((tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'a') {
          const anchor = el as HTMLAnchorElement;
          anchor.click = () => {
            downloadedNames.push(anchor.download);
          };
        }
        return el;
      }) as typeof document.createElement;

      globalThis.fetch = withCachedCells(async () =>
        makeJsonResponse(
          makeComparePayload({
            sim_a: {
              ...(makeComparePayload().sim_a as Record<string, unknown>),
              id: '../../evil:simA',
            },
            csv_summary: '',
            apj_latex: 'table-body',
          }),
        ));

      const modal = new MultiSimCompareModal({
        onNotify: (msg) => notices.push(msg),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync(20);

        const stage = modal.el.querySelector<HTMLCanvasElement>('[data-slot="ms-stage-canvas"]')!;
        setElementRect(stage, 640, 420);
        // Force synthetic pointer capture throwing error
        Object.defineProperty(stage, 'setPointerCapture', {
          configurable: true,
          value: () => {
            throw new Error('capture unsupported');
          },
        });

        // Wheel zoom clamps at [1.0, 4.5] and ignores non-finite deltaY
        stage.dispatchEvent(new window.WheelEvent('wheel', { deltaY: Number.NaN, cancelable: true }) as unknown as Event);
        for (let i = 0; i < 20; i++) {
          stage.dispatchEvent(new window.WheelEvent('wheel', { deltaY: -100, cancelable: true }) as unknown as Event);
        }
        const zoomBtn = modal.el.querySelector<HTMLButtonElement>('[data-slot="ms-zoom-readout"]')!;
        assert.equal(zoomBtn.textContent, '4.5x');

        // Curtain mode drag & hover readout without pipe separators
        modal.el.querySelector<HTMLButtonElement>('[data-display-mode="split_curtain"]')?.click();
        stage.dispatchEvent(new window.PointerEvent('pointerdown', { clientX: 160, clientY: 200, button: 0 }) as unknown as Event);
        stage.dispatchEvent(new window.PointerEvent('pointermove', { clientX: 220, clientY: 200 }) as unknown as Event);
        stage.dispatchEvent(new window.PointerEvent('pointerup') as unknown as Event);
        stage.dispatchEvent(new window.PointerEvent('pointermove', { clientX: 120, clientY: 180 }) as unknown as Event);
        const readout = modal.el.querySelector<HTMLElement>('[data-slot="ms-readout"]')!;
        assert.equal((readout.textContent ?? '').includes('|'), false);
        stage.dispatchEvent(new window.PointerEvent('pointerleave') as unknown as Event);

        // Zero-size rect pointer events must not throw or produce NaN
        setElementRect(stage, 0, 0);
        stage.dispatchEvent(new window.PointerEvent('pointerdown', { clientX: 10, clientY: 10, button: 0 }) as unknown as Event);
        stage.dispatchEvent(new window.PointerEvent('pointermove', { clientX: 20, clientY: 20 }) as unknown as Event);
        setElementRect(stage, 640, 420);

        zoomBtn.click();
        assert.equal(zoomBtn.textContent, '1.0x');

        // Blink mode start/pause/flip + close stops timer
        modal.el.querySelector<HTMLButtonElement>('[data-display-mode="blink"]')?.click();
        const blinkToggle = modal.el.querySelector<HTMLButtonElement>('[data-action="blink-toggle"]')!;
        assert.equal(blinkToggle.getAttribute('aria-pressed'), 'true');
        blinkToggle.click();
        assert.equal(blinkToggle.getAttribute('aria-pressed'), 'false');
        assert.equal(blinkToggle.textContent, 'Play');
        modal.el.querySelector<HTMLButtonElement>('[data-action="blink-flip"]')?.click();

        // Empty CSV notifies gracefully; LaTeX falls back cleanly; PNG sanitizes filename
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        assert.ok(notices.includes('CSV export unavailable'));

        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-latex"]')?.click();
        await flushAsync(10);

        Object.defineProperty(stage, 'width', { configurable: true, value: 640 });
        Object.defineProperty(stage, 'height', { configurable: true, value: 420 });
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-png"]')?.click();
        assert.equal(downloadedNames.length >= 1, true);
        const pngName = downloadedNames[downloadedNames.length - 1];
        assert.equal(pngName.includes('..'), false, 'PNG filename must be sanitized');
        assert.equal(pngName.includes('/'), false, 'PNG filename must drop path separators');

        // Destroy is idempotent and prevents post-destroy open or theme redraw
        modal.destroy();
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        assert.equal(modal.isOpen(), false);
        store.patch({ theme: origTheme === 'light' ? 'dark' : 'light' });
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        store.patch({ theme: origTheme });
        document.createElement = origCreateElement;
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('handles tainted canvas toDataURL error gracefully on PNG export', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasPrototypes(window, { throwToDataUrl: true });
      const origFetch = globalThis.fetch;
      const notices: string[] = [];
      globalThis.fetch = withCachedCells(async () => makeJsonResponse(makeComparePayload()));

      const modal = new MultiSimCompareModal({ onNotify: (m) => notices.push(m) });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync(20);
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-png"]')?.click();
        assert.ok(notices.includes('PNG export unavailable'));
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });
});
