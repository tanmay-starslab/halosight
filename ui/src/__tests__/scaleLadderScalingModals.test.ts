/**
 * Offline unit tests for `ScaleLadderModal` and `ScalingExplorerModal` hardening.
 *
 * Uses Node's built-in `node:test` runner (`ui/scripts/run-tests.mjs` + `happy-dom`;
 * this package does not install Vitest or oxlint). Zero network access.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ScaleLadderModal } from '../components/ScaleLadderModal';
import { ScalingExplorerModal } from '../components/ScalingExplorerModal';
import { selectionStore } from '../state/selection';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const SCRIPT_OPEN = String.fromCharCode(60) + 'script>';
const SCRIPT_CLOSE = String.fromCharCode(60) + '/script>';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeMockCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  alphas: number[];
  texts: string[];
} {
  const alphas: number[] = [];
  const texts: string[] = [];
  let currentAlpha = 1;
  const gradient = { addColorStop: () => {} };
  const base: Record<string, unknown> = {
    save: () => {},
    restore: () => {},
    setTransform: () => {},
    scale: () => {},
    translate: () => {},
    rotate: () => {},
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    setLineDash: () => {},
    drawImage: () => {},
    createRadialGradient: () => gradient,
    createLinearGradient: () => gradient,
    measureText: (txt: string) => ({ width: String(txt).length * 6 }),
    fillText: (txt: string) => {
      texts.push(String(txt));
    },
    strokeText: (txt: string) => {
      texts.push(String(txt));
    },
  };
  Object.defineProperty(base, 'globalAlpha', {
    get: () => currentAlpha,
    set: (v: number) => {
      alphas.push(v);
      currentAlpha = v;
    },
    enumerable: true,
    configurable: true,
  });
  return {
    ctx: base as unknown as CanvasRenderingContext2D,
    alphas,
    texts,
  };
}

function makeOverviewPayload(overrides: Record<string, unknown> = {}) {
  return {
    loaded_count: 2,
    row_count: 500,
    join_mode: 'left',
    join_elapsed_ms: 4.2,
    catalogs: [
      {
        family: 'stellar_circs',
        family_label: 'Stellar Circs',
        table_name: 'stellar_circs',
        snapshot_num: 99,
        row_count: 500,
      },
      {
        family: 'hih2_galaxy',
        family_label: 'HI / H2 Gas',
        table_name: 'hih2_galaxy',
        snapshot_num: 99,
        row_count: 500,
      },
    ],
    columns: [
      {
        key: 'CircAbove07Frac',
        label: 'Disk Frac',
        family: 'stellar_circs',
        family_label: 'Stellar Circs',
        dtype: 'float64',
        unit: '',
        description: 'Fraction of circularity > 0.7',
        finite_count: 500,
        min: 0,
        max: 1,
        log_recommended: false,
      },
      {
        key: 'log_mh2_mhi',
        label: 'log(MH2/MHI)',
        family: 'hih2_galaxy',
        family_label: 'HI / H2 Gas',
        dtype: 'float64',
        unit: 'dex',
        description: 'Molecular-to-atomic ratio',
        finite_count: 500,
        min: -2,
        max: 1,
        log_recommended: false,
      },
      {
        key: 'ExSituFrac',
        label: 'Ex-Situ Frac',
        family: 'stellar_circs',
        family_label: 'Stellar Circs',
        dtype: 'float64',
        unit: '',
        description: 'Accreted stellar mass fraction',
        finite_count: 500,
        min: 0,
        max: 1,
        log_recommended: false,
      },
    ],
    ...overrides,
  };
}

function makeScatterResponse(overrides: Record<string, unknown> = {}) {
  return {
    points: [
      { id: 101, x: 0.25, y: -0.8, color: 0.4 },
      { id: 202, x: 0.75, y: 0.2, color: 0.1 },
    ],
    x_meta: {
      key: 'CircAbove07Frac',
      label: 'Disk Frac',
      family: 'stellar_circs',
      family_label: 'Stellar Circs',
      dtype: 'float64',
      unit: '',
      description: 'Disk fraction',
      finite_count: 2,
      min: 0.25,
      max: 0.75,
      log_recommended: false,
    },
    y_meta: {
      key: 'log_mh2_mhi',
      label: 'log(MH2/MHI)',
      family: 'hih2_galaxy',
      family_label: 'HI / H2 Gas',
      dtype: 'float64',
      unit: 'dex',
      description: 'Gas ratio',
      finite_count: 2,
      min: -0.8,
      max: 0.2,
      log_recommended: false,
    },
    color_meta: {
      key: 'ExSituFrac',
      label: 'Ex-Situ Frac',
      family: 'stellar_circs',
      family_label: 'Stellar Circs',
      dtype: 'float64',
      unit: '',
      description: 'Ex-situ fraction',
      finite_count: 2,
      min: 0.1,
      max: 0.4,
      log_recommended: false,
    },
    x_log: false,
    y_log: false,
    color_log: false,
    pearson_r: 0.91,
    spearman_rho: 0.89,
    slope: 1.5,
    intercept: -1.1,
    median_y_binned: [
      { x_center: 0.25, y_median: -0.8, y_p16: -1.0, y_p84: -0.6, count: 10 },
      { x_center: 0.75, y_median: 0.2, y_p16: 0.0, y_p84: 0.4, count: 12 },
    ],
    total_matched: 2,
    subsampled: false,
    ...overrides,
  };
}

async function flushMicrotasks(ticks = 4): Promise<void> {
  const turns = Math.max(4, ticks);
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  await Promise.resolve();
}

describe('ScaleLadderModal hardening', () => {
  it('exposes ARIA tabpanel linkage, handles Escape, clamps non-finite scrubber values, and guards actions', async () => {
    await withDom(({ window, document }) => {
      const launched: string[] = [];
      const jumped: string[] = [];
      let closes = 0;

      const modal = new ScaleLadderModal({
        onLaunchLab: (a) => launched.push(a),
        onJumpScale: (s) => jumped.push(s),
        onClose: () => {
          closes += 1;
        },
      });
      document.body.appendChild(modal.el);

      try {
        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('aria-labelledby'), 'cgs-scale-ladder-title');
        assert.ok(modal.el.querySelector('#cgs-scale-ladder-title'));
        assert.equal(modal.el.querySelectorAll('[title]').length, 0);

        const detailPanel = modal.el.querySelector<HTMLElement>('[data-slot="detail-col"]')!;
        assert.equal(detailPanel.getAttribute('role'), 'tabpanel');
        assert.equal(detailPanel.id, 'sl-detail-panel');

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-rung-id]'));
        assert.equal(tabs.length, 8);
        for (const tab of tabs) {
          assert.equal(tab.getAttribute('aria-controls'), 'sl-detail-panel');
          assert.ok(tab.id.startsWith('sl-tab-'));
        }

        // Initial range scrubber must expose aria-valuetext before open()
        const initialScrubber = modal.el.querySelector<HTMLInputElement>('[data-slot="scrubber"]')!;
        const initialValText = initialScrubber.getAttribute('aria-valuetext') ?? '';
        assert.ok(initialValText.length > 0);
        assert.doesNotMatch(initialValText, /NaN|Infinity/);

        const modeExplorer = modal.el.querySelector<HTMLButtonElement>('[data-sl-mode="explorer"]')!;
        const modeResearch = modal.el.querySelector<HTMLButtonElement>('[data-sl-mode="research"]')!;
        assert.equal(modeExplorer.getAttribute('aria-pressed'), 'false');
        assert.equal(modeResearch.getAttribute('aria-pressed'), 'true');

        // Invalid initialRungId falls back safely to CGM
        modal.open('nonexistent-rung');
        assert.equal(modal.isOpen(), true);
        assert.equal(detailPanel.getAttribute('aria-labelledby'), 'sl-tab-cgm');

        // Non-finite / empty / out-of-range scrubber inputs clamp safely
        const scrubber = modal.el.querySelector<HTMLInputElement>('[data-slot="scrubber"]')!;
        const readoutPrimary = modal.el.querySelector<HTMLElement>('[data-slot="readout-primary"]')!;
        const readoutSecondary = modal.el.querySelector<HTMLElement>('[data-slot="readout-secondary"]')!;
        const validBefore = readoutPrimary.textContent ?? '';

        const origDesc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
        Object.defineProperty(scrubber, 'value', {
          configurable: true,
          get: () => '',
          set: () => {},
        });
        scrubber.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(readoutPrimary.textContent, validBefore);

        Object.defineProperty(scrubber, 'value', {
          configurable: true,
          get: () => 'NaN',
          set: () => {},
        });
        scrubber.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(readoutPrimary.textContent, validBefore);
        assert.doesNotMatch(readoutPrimary.textContent ?? '', /NaN|Infinity/);
        assert.doesNotMatch(readoutSecondary.textContent ?? '', /NaN|Infinity/);
        if (origDesc) {
          delete (scrubber as unknown as { value?: string }).value;
        }

        // Native range input coercion of non-numeric string to midpoint stays finite
        scrubber.value = 'NaN';
        scrubber.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.doesNotMatch(readoutPrimary.textContent ?? '', /NaN|Infinity/);
        assert.doesNotMatch(readoutSecondary.textContent ?? '', /NaN|Infinity/);

        scrubber.value = '999';
        scrubber.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(Number(scrubber.getAttribute('aria-valuenow')), 9);
        assert.equal(detailPanel.getAttribute('aria-labelledby'), 'sl-tab-cosmicweb');
        const nextBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="next-rung"]')!;
        const prevBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="prev-rung"]')!;
        assert.equal(nextBtn.getAttribute('aria-disabled'), 'true');
        assert.equal(prevBtn.getAttribute('aria-disabled'), 'false');
        nextBtn.click();
        assert.equal(Number(scrubber.getAttribute('aria-valuenow')), 9);

        scrubber.value = '-999';
        scrubber.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(Number(scrubber.getAttribute('aria-valuenow')), -9);
        assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
        assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');
        prevBtn.click();
        assert.equal(Number(scrubber.getAttribute('aria-valuenow')), -9);

        // Tampered action / scale attributes must be ignored
        const fakeLaunch = document.createElement('button');
        fakeLaunch.setAttribute('data-launch-action', 'evilAction');
        detailPanel.appendChild(fakeLaunch);
        fakeLaunch.click();
        const fakeJump = document.createElement('button');
        fakeJump.setAttribute('data-jump-scale', 'UNKNOWN');
        detailPanel.appendChild(fakeJump);
        fakeJump.click();
        assert.deepEqual(launched, []);
        assert.deepEqual(jumped, []);
        assert.equal(modal.isOpen(), true);

        // Escape closes dialog via ModalFocusTrap
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(closes, 1);

        // Idempotent close does not fire onClose again
        modal.close();
        assert.equal(closes, 1);
      } finally {
        modal.destroy();
      }
    });
  });

  it('clamps canvas globalAlpha on ISM rung, ignores post-destroy open, and cleans up RAF/listeners', async () => {
    await withDom(({ window, document }) => {
      const origRaf = globalThis.requestAnimationFrame;
      const origCancel = globalThis.cancelAnimationFrame;
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      const cancelled: number[] = [];
      const rafCallbacks: FrameRequestCallback[] = [];
      let nextRafId = 1;
      const mockCtx = makeMockCanvasContext();

      window.HTMLCanvasElement.prototype.getContext = (() => mockCtx.ctx) as unknown as typeof window.HTMLCanvasElement.prototype.getContext;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        nextRafId += 1;
        rafCallbacks.push(cb);
        return nextRafId;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) => {
        cancelled.push(id);
      }) as typeof cancelAnimationFrame;

      const modal = new ScaleLadderModal({ onLaunchLab: () => {} });
      document.body.appendChild(modal.el);

      try {
        modal.open('ism');
        const internal = modal as unknown as {
          animPhase: number;
          rafId: number | null;
          drawRegimeIllustration: (
            ctx: CanvasRenderingContext2D,
            rungId: string,
            cx: number,
            cy: number,
            rad: number,
            accent: string,
            isLight: boolean,
          ) => void;
        };
        assert.ok(internal.rafId !== null);
        // Very small radius used to produce negative globalAlpha in ISM supernova pulse
        internal.animPhase = Number.NaN;
        // Animation tick recovers non-finite animPhase back to a finite phase
        const tickCb = rafCallbacks[rafCallbacks.length - 1];
        if (tickCb) {
          tickCb(16);
          assert.ok(Number.isFinite(internal.animPhase));
          internal.animPhase = Number.NaN;
        }
        internal.drawRegimeIllustration(mockCtx.ctx, 'ism', 50, 50, 10, '#fb7185', false);
        for (const a of mockCtx.alphas) {
          assert.ok(Number.isFinite(a) && a >= 0 && a <= 1, `globalAlpha out of [0,1]: ${a}`);
        }
        // Non-finite dimensions are skipped cleanly
        const alphaCountBefore = mockCtx.alphas.length;
        internal.drawRegimeIllustration(mockCtx.ctx, 'cgm', Number.NaN, 50, 40, '#eab308', false);
        assert.equal(mockCtx.alphas.length, alphaCountBefore);

        const prevRaf = internal.rafId;
        modal.destroy();
        assert.equal(internal.rafId, null);
        assert.ok(cancelled.includes(prevRaf));
        assert.equal(modal.el.isConnected, false);

        // Idempotent destroy and no-op open after destroy
        modal.destroy();
        modal.open('cgm');
        assert.equal(modal.isOpen(), false);
        assert.equal(internal.rafId, null);

        // Store update after destroy must not throw or reopen
        store.patch({ theme: 'light' });
        assert.equal(modal.isOpen(), false);
      } finally {
        store.patch({ theme: 'dark' });
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancel;
        modal.destroy();
      }
    });
  });
});

describe('ScalingExplorerModal hardening', () => {
  it('supports Escape close, aborts in-flight fetches on close/destroy, and is idempotent on dispose/destroy', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCancel = globalThis.cancelAnimationFrame;
      const dossierDeferred = deferred<Response>();
      const overviewDeferred = deferred<Response>();
      const signals: AbortSignal[] = [];
      let rafSeq = 1;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.signal) signals.push(init.signal);
        if (url.includes('/api/catalog/columns')) return overviewDeferred.promise;
        if (url.includes('/api/catalog/subhalo/')) return dossierDeferred.promise;
        return jsonResponse({});
      }) as typeof fetch;
      globalThis.requestAnimationFrame = (() => {
        rafSeq += 1;
        return rafSeq;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

      const modal = new ScalingExplorerModal({});
      document.body.appendChild(modal.el);

      try {
        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('aria-labelledby'), 'cgs-scaling-explorer-title');
        assert.equal(modal.el.querySelectorAll('[title]').length, 0);

        modal.open('atlas');
        assert.equal(modal.isOpen(), true);

        const internal = modal as unknown as {
          openSubhaloDossier: (id: number) => Promise<void>;
        };
        const dossierPromise = internal.openSubhaloDossier(42);
        assert.equal(signals.length, 1);
        assert.equal(signals[0].aborted, false);

        // Escape closes modal and aborts in-flight dossier request
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(signals[0].aborted, true);

        dossierDeferred.resolve(jsonResponse({ subhalo_id: 42, groups: [] }));
        overviewDeferred.resolve(jsonResponse(makeOverviewPayload()));
        await dossierPromise;
        await flushMicrotasks();

        // dispose() delegates cleanly to destroy(), and repeated calls are safe
        modal.dispose();
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        modal.open('supplementary');
        assert.equal(modal.isOpen(), false);
      } finally {
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancel;
        modal.destroy();
      }
    });
  });

  it('sanitizes malformed/non-finite supplementary payloads, XSS strings, and offline errors', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      const mockCtx = makeMockCanvasContext();
      window.HTMLCanvasElement.prototype.getContext = (() => mockCtx.ctx) as unknown as typeof window.HTMLCanvasElement.prototype.getContext;

      const xssPayload = `${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE}`;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/catalog/columns')) {
          const ov = makeOverviewPayload();
          ov.catalogs = [null as unknown as (typeof ov.catalogs)[number]].concat(ov.catalogs);
          ov.columns = [null as unknown as (typeof ov.columns)[number]].concat(ov.columns);
          return jsonResponse(ov);
        }
        if (url.includes('/api/catalog/query')) {
          return jsonResponse(
            makeScatterResponse({
              points: [
                { id: 1, x: 0.2, y: 0.1, color: 0.3 },
                { id: 2, x: Number.NaN, y: 0.5, color: 0.2 },
                { id: 3, x: 0.8, y: Number.POSITIVE_INFINITY, color: 0.4 },
                { id: 4, x: 0.7, y: 0.6, color: Number.NaN },
              ],
              median_y_binned: [
                null,
                { x_center: Number.NaN, y_median: 0.1, y_p16: 0.0, y_p84: 0.2, count: 3 },
                { x_center: 0.25, y_median: -0.8, y_p16: -1.0, y_p84: -0.6, count: 10 },
                { x_center: 0.75, y_median: 0.2, y_p16: 0.0, y_p84: 0.4, count: 12 },
              ],
              pearson_r: Number.POSITIVE_INFINITY,
              spearman_rho: Number.NaN,
              slope: null,
              total_matched: Number.NaN,
            }),
          );
        }
        if (url.includes('/api/catalog/subhalo/')) {
          return jsonResponse({
            subhalo_id: 1,
            groups: [
              null,
              {
                family: 'stellar_circs',
                family_label: xssPayload,
                table_name: 'stellar_circs',
                snapshot_num: 99,
                fields: [
                  null,
                  {
                    key: 'bad',
                    label: xssPayload,
                    value: Number.NaN,
                    str_value: xssPayload,
                    unit: xssPayload,
                    description: xssPayload,
                  },
                ],
              },
            ],
          });
        }
        return jsonResponse({}, 404);
      }) as typeof fetch;

      const modal = new ScalingExplorerModal({});
      document.body.appendChild(modal.el);

      try {
        modal.open('supplementary');
        await flushMicrotasks(12);

        const internal = modal as unknown as {
          suppPlottedPoints: Array<{ raw: { id: number; x: number; y: number }; px: number; py: number }>;
          suppHoveredPoint: unknown;
          lastPlotBounds: unknown;
          lastSuppGeom: unknown;
          openSubhaloDossier: (id: number) => Promise<void>;
          applySuppOverview: (ov: unknown) => void;
          syncLinkedSubsetUi: (s: unknown) => void;
          renderSuppScene: (ctx: CanvasRenderingContext2D, w: number, h: number, isExport: boolean) => void;
          commitCatalogBrush: (
            kind: 'box' | 'lasso',
            geom: { xMin?: number; xMax?: number; yMin?: number; yMax?: number; vertices?: Array<[number, number]> },
          ) => void;
          exportCsv: () => void;
          exportPng: () => void;
          copyApjLatex: () => Promise<void>;
          suppQuery: Record<string, unknown> | null;
        };

        // Non-finite points filtered out (only ids 1 and 4 survive)
        assert.deepEqual(
          internal.suppPlottedPoints.map((p) => p.raw.id),
          [1, 4],
        );

        // Supplementary copyApjLatex handles null/non-finite median_y_binned and non-finite total_matched
        const copiedTexts: string[] = [];
        const origClip = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
        Object.defineProperty(globalThis.navigator, 'clipboard', {
          value: {
            writeText: async (txt: string) => {
              copiedTexts.push(txt);
            },
          },
          configurable: true,
        });
        try {
          await internal.copyApjLatex();
        } finally {
          if (origClip) {
            Object.defineProperty(globalThis.navigator, 'clipboard', origClip);
          } else {
            delete (globalThis.navigator as unknown as { clipboard?: unknown }).clipboard;
          }
        }
        assert.equal(copiedTexts.length, 1);
        assert.match(copiedTexts[0], /\\begin\{deluxetable\*\}/);
        assert.match(copiedTexts[0], /0\.250 & -0\.800/);
        assert.match(copiedTexts[0], /N = 2/);
        assert.doesNotMatch(copiedTexts[0], /NaN|Infinity/);

        // Malformed overview payload is safely ignored
        internal.applySuppOverview({ loaded_count: Number.NaN, row_count: -5, catalogs: null, columns: null });
        assert.equal(internal.suppPlottedPoints.length, 2);

        // renderSuppScene clears stale lastPlotBounds & lastSuppGeom on all-non-finite and extreme finite overflow
        const savedPoints = internal.suppPlottedPoints.slice();
        internal.suppPlottedPoints = [
          { raw: { id: 9, x: Number.NaN, y: 1 }, px: 0, py: 0 },
        ];
        internal.renderSuppScene(mockCtx.ctx, 640, 420, false);
        assert.equal(internal.lastPlotBounds, null);
        assert.equal(internal.lastSuppGeom, null);

        internal.suppPlottedPoints = [
          { raw: { id: 10, x: -1e308, y: 0 }, px: 0, py: 0 },
          { raw: { id: 11, x: 1e308, y: 1 }, px: 0, py: 0 },
        ];
        internal.renderSuppScene(mockCtx.ctx, 640, 420, false);
        assert.equal(internal.lastPlotBounds, null);
        assert.equal(internal.lastSuppGeom, null);

        internal.suppPlottedPoints = savedPoints;
        internal.renderSuppScene(mockCtx.ctx, 640, 420, false);
        assert.ok(internal.lastPlotBounds !== null);
        assert.ok(internal.lastSuppGeom !== null);

        // XSS payload inside dossier is escaped cleanly (never parsed as a script element)
        await internal.openSubhaloDossier(1);
        await flushMicrotasks(6);
        const dossierEl = modal.el.querySelector('[data-slot="se-dossier-body"]')!;
        assert.equal(dossierEl.querySelectorAll('script').length, 0);
        assert.equal(dossierEl.querySelector('[data-tooltip]')?.getAttribute('data-tooltip'), xssPayload);
        assert.ok((dossierEl.textContent ?? '').includes(SCRIPT_OPEN));

        // Non-finite subhaloId is a no-op
        await internal.openSubhaloDossier(Number.NaN);

        // Malformed dossier fetch rejects -> rendered safely with role="alert"
        globalThis.fetch = (async () => jsonResponse({ subhalo_id: 99, groups: null })) as typeof fetch;
        await internal.openSubhaloDossier(99);
        const errHtml = modal.el.querySelector('[data-slot="se-dossier-body"]')?.innerHTML ?? '';
        assert.match(errHtml, /role="alert"/);

        // Linked subset UI escapes HTML/attributes and avoids pipe separators
        internal.syncLinkedSubsetUi({
          catalogBrush: null,
          subsets: [{ id: 's1', name: xssPayload, color: '#38bdf8" onclick="x', enabled: true }],
          evaluation: { combined: { mass_fraction: 0.42, volume_fraction: Number.NaN } },
        });
        const chipEl = modal.el.querySelector('[data-slot="se-linked-subset"]')!;
        assert.equal(chipEl.querySelectorAll('script').length, 0);
        assert.equal(chipEl.querySelector('[onclick]'), null);
        assert.equal((chipEl.textContent ?? '').includes('|'), false);
        assert.match(chipEl.textContent ?? '', /f_M 42\.0%/);
        assert.doesNotMatch(chipEl.textContent ?? '', /NaN/);

        // Inverted box brush matches valid finite points inside normalized range
        internal.commitCatalogBrush('box', { xMin: 0.9, xMax: 0.1, yMin: 0.8, yMax: 0.0 });
        assert.deepEqual(selectionStore.get().catalogBrush?.matchedIds, ['1', '4']);
        // Invalid lasso polygon (< 3 vertices) matches nothing without throwing
        internal.commitCatalogBrush('lasso', { vertices: [[0, 0]] });
        assert.deepEqual(selectionStore.get().catalogBrush?.matchedIds, []);
        selectionStore.setCatalogBrush(null);

        // Export CSV & PNG sanitize traversal filename keys and survive errors
        const downloads: string[] = [];
        const origClick = window.HTMLAnchorElement.prototype.click;
        window.HTMLAnchorElement.prototype.click = function clickSpy(this: HTMLAnchorElement) {
          downloads.push(this.download);
        };
        const origCreateUrl = globalThis.URL.createObjectURL;
        const origRevokeUrl = globalThis.URL.revokeObjectURL;
        const revokedUrls: string[] = [];
        globalThis.URL.createObjectURL = () => 'blob:test-url';
        globalThis.URL.revokeObjectURL = (u: string) => {
          revokedUrls.push(u);
        };
        try {
          if (internal.suppQuery) {
            (internal.suppQuery.x_meta as { key: string }).key = '../evil/x';
            (internal.suppQuery.y_meta as { key: string }).key = 'y:bad';
          }
          internal.exportCsv();
          assert.equal(downloads.length, 1);
          assert.equal(downloads[0].includes('..'), false);
          assert.equal(downloads[0].includes('/'), false);

          // toDataURL failure is caught cleanly without throwing
          const origToDataUrl = window.HTMLCanvasElement.prototype.toDataURL;
          window.HTMLCanvasElement.prototype.toDataURL = () => {
            throw new Error('tainted canvas');
          };
          try {
            internal.exportPng();
          } finally {
            window.HTMLCanvasElement.prototype.toDataURL = origToDataUrl;
          }
        } finally {
          window.HTMLAnchorElement.prototype.click = origClick;
          modal.destroy();
          globalThis.URL.createObjectURL = origCreateUrl;
          globalThis.URL.revokeObjectURL = origRevokeUrl;
        }
        // Pending blob URL must be revoked synchronously during destroy()
        assert.deepEqual(revokedUrls, ['blob:test-url']);
      } finally {
        globalThis.fetch = origFetch;
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
        selectionStore.setCatalogBrush(null);
        modal.destroy();
      }
    });
  });

  it('guards offline catalog-status failure, duplicate demo loads, and missing clipboard', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const demoDeferred = deferred<Response>();
      let demoCalls = 0;
      const notes: Array<{ msg: string; sub?: string }> = [];

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/catalog/columns')) {
          throw new Error('offline server');
        }
        if (url.includes('/api/catalog/load')) {
          demoCalls += 1;
          return demoDeferred.promise;
        }
        return jsonResponse({});
      }) as typeof fetch;

      const modal = new ScalingExplorerModal({
        onNotify: (msg, sub) => notes.push({ msg, sub }),
      });
      // Reset cached module overview inherited from previous test so cold offline error path runs
      (modal as unknown as { suppOverview: null }).suppOverview = null;
      document.body.appendChild(modal.el);

      try {
        modal.open('supplementary');
        await flushMicrotasks(8);
        const summary = modal.el.querySelector('[data-slot="se-action-summary"]')?.textContent ?? '';
        assert.match(summary, /offline server/);

        // Concurrent demo loads collapse to a single request and disable button
        const loadBtn = modal.el.querySelector<HTMLButtonElement>('[data-se-supp-load-demo]')!;
        loadBtn.click();
        loadBtn.click();
        assert.equal(demoCalls, 1);
        assert.equal(loadBtn.disabled, true);

        demoDeferred.resolve(jsonResponse(makeOverviewPayload()));
        await flushMicrotasks(10);
        assert.equal(loadBtn.disabled, false);
        assert.ok(notes.some((n) => n.msg.includes('Loaded Demo')));

        // copyApjLatex handles missing clipboard gracefully without throwing
        const origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
        Object.defineProperty(globalThis.navigator, 'clipboard', {
          value: undefined,
          configurable: true,
        });
        try {
          await (modal as unknown as { copyApjLatex: () => Promise<void> }).copyApjLatex();
        } finally {
          if (origClipboard) {
            Object.defineProperty(globalThis.navigator, 'clipboard', origClipboard);
          }
        }
        assert.ok(notes.some((n) => n.msg.includes('ApJ LaTeX')));
      } finally {
        globalThis.fetch = origFetch;
        modal.destroy();
      }
    });
  });

  it('validates x_meta/y_meta/color_meta, clears hover on count=0, and cancels loading flags on close()', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const coldOverviewDeferred = deferred<Response>();
      const demoDeferred = deferred<Response>();
      const notes: Array<{ msg: string; sub?: string }> = [];
      let phase: 'cold' | 'ready' = 'cold';

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/catalog/columns')) {
          if (phase === 'cold') return coldOverviewDeferred.promise;
          return jsonResponse(makeOverviewPayload());
        }
        if (url.includes('/api/catalog/load')) {
          return demoDeferred.promise;
        }
        if (url.includes('/api/catalog/query')) {
          return jsonResponse(
            makeScatterResponse({
              x_meta: { unit: '' },
              y_meta: { key: 'y', label: 'Y' },
            }),
          );
        }
        return jsonResponse({});
      }) as typeof fetch;

      const modal = new ScalingExplorerModal({
        onNotify: (msg, sub) => notes.push({ msg, sub }),
      });
      const internal = modal as unknown as {
        suppOverview: unknown;
        suppOverviewLoading: boolean;
        suppQuery: { color_meta?: unknown } | null;
        suppHoveredPoint: unknown;
        hoverCardEl: HTMLElement;
        applySuppOverview: (ov: unknown) => void;
        runSuppQuery: () => Promise<void>;
        suppXCol: string;
        suppYCol: string;
      };
      internal.suppOverview = null;
      document.body.appendChild(modal.el);

      try {
        // Closing while cold overview fetch is in-flight resets suppOverviewLoading
        modal.open('supplementary');
        assert.equal(internal.suppOverviewLoading, true);
        modal.close();
        assert.equal(internal.suppOverviewLoading, false);
        coldOverviewDeferred.resolve(jsonResponse(makeOverviewPayload()));
        await flushMicrotasks(6);

        // Re-open with ready overview and trigger demo load, then close before resolve
        phase = 'ready';
        modal.open('supplementary');
        await flushMicrotasks(6);
        const loadBtn = modal.el.querySelector<HTMLButtonElement>('[data-se-supp-load-demo]')!;
        loadBtn.click();
        assert.equal(loadBtn.disabled, true);
        modal.close();
        assert.equal(loadBtn.disabled, false);
        demoDeferred.resolve(jsonResponse(makeOverviewPayload()));
        await flushMicrotasks(6);
        assert.equal(notes.length, 0);

        // Re-open and test x_meta/y_meta validation & color_meta stripping
        modal.open('supplementary');
        await flushMicrotasks(6);
        internal.suppXCol = 'CircAbove07Frac';
        internal.suppYCol = 'log_mh2_mhi';
        await internal.runSuppQuery();
        assert.equal(internal.suppQuery, null);
        const summary = modal.el.querySelector('[data-slot="se-action-summary"]')?.textContent ?? '';
        assert.match(summary, /malformed scatter response/);

        // Valid x_meta/y_meta with malformed color_meta strips color_meta cleanly
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('/api/catalog/query')) {
            return jsonResponse(makeScatterResponse({ color_meta: { unit: 'dex' } }));
          }
          return jsonResponse(makeOverviewPayload());
        }) as typeof fetch;
        await internal.runSuppQuery();
        const afterValid = (modal as unknown as { suppQuery: { color_meta?: unknown } | null }).suppQuery;
        assert.ok(afterValid !== null);
        assert.equal(afterValid.color_meta, null);

        // applySuppOverview(count === 0) clears suppHoveredPoint and hides hoverCardEl
        internal.suppHoveredPoint = { raw: { id: 1, x: 0, y: 0 }, px: 10, py: 10 };
        internal.hoverCardEl.hidden = false;
        internal.applySuppOverview(makeOverviewPayload({ loaded_count: 0, row_count: 0 }));
        assert.equal(internal.suppHoveredPoint, null);
        assert.equal(internal.hoverCardEl.hidden, true);
      } finally {
        globalThis.fetch = origFetch;
        modal.destroy();
      }
    });
  });
});
