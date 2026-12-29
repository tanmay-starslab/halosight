import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { HelpModal, renderHelpShortcutsHtml } from '../components/HelpModal';
import { IonZoomModal, sliceSpectrumWindow, type IonZoomContext } from '../components/IonZoomModal';
import { SpectraPane } from '../components/SpectraPane';
import { store } from '../state/store';
import type { IonSpectrum, SightlineProvenanceCapsule } from '../types';

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSpectrum(overrides: Partial<IonSpectrum> = {}): IonSpectrum {
  const n = 41;
  const velocity = new Float32Array(n);
  const intrinsic = new Float32Array(n);
  const noisy = new Float32Array(n);
  const voigtFit = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = -200 + i * 10;
    velocity[i] = v;
    const f = 1 - 0.55 * Math.exp(-(v * v) / (2 * 25 * 25));
    intrinsic[i] = f;
    noisy[i] = f;
    voigtFit[i] = f;
  }
  return {
    ionId: 'HI_1216',
    label: 'HI 1216',
    wavelengthA: 1215.67,
    band: 'UV',
    velocity,
    intrinsic,
    noisy,
    voigtFit,
    logNTotal: 14.2,
    ewMilliA: 245.5,
    components: [{ vCenter: 0, bDoppler: 28, logN: 14.2 }],
    ...overrides,
  };
}

function makePartnerSpectrum(overrides: Partial<IonSpectrum> = {}): IonSpectrum {
  return makeSpectrum({
    ionId: 'CIV_1548',
    label: 'CIV 1548',
    wavelengthA: 1548.2,
    band: 'UV',
    logNTotal: 13.7,
    ewMilliA: 112.0,
    components: [{ vCenter: 2, bDoppler: 14, logN: 13.7 }],
    ...overrides,
  });
}

function makeZoomContext(spec: IonSpectrum, ionList?: IonSpectrum[]): IonZoomContext {
  return {
    spec,
    hostedMeta: null,
    detailComponents: null,
    state: store.get(),
    sourceLabel: 'Offline Test',
    ionList,
  };
}

function installCanvasStub(HTMLCanvasElementCtor: { prototype: unknown }): () => void {
  const proto = HTMLCanvasElementCtor.prototype as unknown as {
    getContext: (type: string) => unknown;
    toDataURL: (type?: string) => string;
  };
  const origGetContext = proto.getContext;
  const origToDataURL = proto.toDataURL;
  const noop = () => {};
  const fakeCtx = {
    setTransform: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    setLineDash: noop,
    drawImage: noop,
    fillText: noop,
    measureText: (txt: string) => ({ width: String(txt).length * 6.5 }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  proto.getContext = () => fakeCtx;
  proto.toDataURL = () => 'data:image/png;base64,AA==';
  return () => {
    proto.getContext = origGetContext;
    proto.toDataURL = origToDataURL;
  };
}

describe('HelpModal hardening (offline)', () => {
  it('escapes rendered shortcuts HTML, sanitizes malformed stats/clear payloads, resets stale feedback on close, and guards IME/Alt keys', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      let statsCall = 0;
      let clearCall = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/stats')) {
          statsCall += 1;
          if (statsCall === 1) {
            return new Response(JSON.stringify(null), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (statsCall === 2) {
            return new Response(
              JSON.stringify({
                cache_files: -9,
                cache_mb: 'not-a-number',
                scales: ['bad', 100],
                core_version: '   ',
                cache_dir: '   ',
                process_rss_mb: 'bad',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (statsCall === 3) {
            return new Response(
              JSON.stringify({
                cache_files: true,
                cache_mb: '   ',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              cache_files: 4,
              cache_mb: 8.2,
              scales: { CGM: 3, Bad: -1, Zero: 0, X: 'nan' },
              core_version: 'v0.9.4',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/cache/clear')) {
          clearCall += 1;
          return new Response(JSON.stringify(clearCall === 1 ? 'unexpected-primitive' : { cleared_files: 'NaN', cleared_bytes: -5 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('nope', { status: 404 });
      }) as typeof fetch;

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.appendChild(modal.el);

      try {
        // Rendered shortcuts HTML contains no raw unescaped group id attribute issues
        const shortcutsHtml = renderHelpShortcutsHtml();
        assert.match(shortcutsHtml, /data-help-shortcuts-group="[^"]+"/);

        modal.open('quickstart');
        await flushAsync();
        const summary = modal.el.querySelector('[data-cache-summary]')!;
        assert.match(summary.textContent ?? '', /0 cached assets/);
        assert.doesNotMatch(summary.textContent ?? '', /NaN|Infinity/);

        // Second stats response with negative/non-numeric fields and array scales
        const stats2 = await modal.refreshCacheStats();
        assert.ok(stats2);
        assert.equal(stats2.cache_files, 0);
        assert.equal(stats2.cache_mb, 0);
        assert.equal(stats2.scales, undefined);
        assert.equal(stats2.cache_dir, undefined);
        assert.equal(stats2.process_rss_mb, null);
        assert.equal(modal.el.querySelector<HTMLElement>('[data-cache-scales]')?.hidden, true);

        // Third stats response rejects boolean / whitespace-only numeric coercions
        const stats3 = await modal.refreshCacheStats();
        assert.ok(stats3);
        assert.equal(stats3.cache_files, 0);
        assert.equal(stats3.cache_mb, 0);

        // Fourth stats response filters invalid scale entries
        await modal.refreshCacheStats();
        const scalesEl = modal.el.querySelector<HTMLElement>('[data-cache-scales]')!;
        assert.equal(scalesEl.hidden, false);
        assert.equal(scalesEl.textContent, 'CGM: 3');

        // Alt+ArrowDown and IME composition do not switch documentation tabs
        const quickTab = modal.el.querySelector<HTMLButtonElement>('[data-help-tab="quickstart"]')!;
        quickTab.focus();
        quickTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(store.get().helpTab, 'quickstart');
        quickTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', isComposing: true, bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(store.get().helpTab, 'quickstart');

        // Primitive JSON 2xx response on cache clear does not crash or emit NaN
        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-cache-clear]')!;
        clearBtn.click();
        clearBtn.click();
        await flushAsync();
        await flushAsync();
        const feedback = modal.el.querySelector<HTMLElement>('[data-cache-feedback]')!;
        assert.equal(feedback.hidden, false);
        assert.doesNotMatch(feedback.textContent ?? '', /NaN|Infinity/);
        assert.equal(clearBtn.getAttribute('aria-busy'), 'false');

        // Closing clears stale cache feedback so reopening starts clean
        modal.close();
        assert.equal(feedback.hidden, true);
        assert.equal(feedback.textContent, '');

        // destroy() is idempotent and prevents re-opening
        modal.destroy();
        modal.destroy();
        modal.open('credits');
        assert.equal(store.get().helpModalOpen, false);
        assert.equal(modal.el.isConnected, false);
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts in-flight cache clear request on destroy and handles non-OK clear errors via textContent', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const clearDeferred = deferred<Response>();
      let clearSignal: AbortSignal | undefined;
      let mode: 'fail' | 'hang' = 'fail';

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/stats')) {
          return new Response(JSON.stringify({ cache_files: 2, cache_mb: 1.5, core_version: '0.9.4' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/api/cache/clear')) {
          if (mode === 'fail') {
            return new Response('<b>error</b>', { status: 500 });
          }
          clearSignal = init?.signal ?? undefined;
          return clearDeferred.promise;
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.appendChild(modal.el);

      try {
        modal.open('quickstart');
        await flushAsync();
        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-cache-clear]')!;
        clearBtn.click();
        clearBtn.click();
        await flushAsync();
        const feedback = modal.el.querySelector<HTMLElement>('[data-cache-feedback]')!;
        assert.equal(feedback.hidden, false);
        assert.equal(feedback.textContent, 'Cache clear failed (HTTP 500)');
        assert.equal(feedback.querySelector('b'), null);

        mode = 'hang';
        clearBtn.click();
        clearBtn.click();
        await flushAsync();
        assert.equal(clearBtn.getAttribute('aria-busy'), 'true');
        assert.ok(clearSignal);
        assert.equal(clearSignal.aborted, false);

        modal.destroy();
        assert.equal(clearSignal.aborted, true);
        clearDeferred.resolve(new Response('{}', { status: 200 }));
        await flushAsync();
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('IonZoomModal hardening (offline)', () => {
  it('sliceSpectrumWindow drops non-finite velocities and handles descending/out-of-bounds grids', () => {
    const res = sliceSpectrumWindow(
      [100, Number.NaN, 50, Number.POSITIVE_INFINITY, 0, -50, -100],
      [0.9, 0.1, 0.5, 0.2, 0.3, 0.7, 1.0],
      -60,
      60,
    );
    assert.ok(res.vSlice.length >= 2);
    assert.equal(res.vSlice[0], -60);
    assert.equal(res.vSlice[res.vSlice.length - 1], 60);
    assert.ok(res.vSlice.every((v) => Number.isFinite(v)));
    assert.ok(res.fSlice.every((f) => Number.isFinite(f)));

    const empty = sliceSpectrumWindow([0, 10], [1, 1], Number.NaN, 10);
    assert.deepEqual(empty, { vSlice: [], fSlice: [] });
  });

  it('guards caliper/slider/zoom bounds, IME Escape, silent close focus, and full teardown on dispose()/destroy()', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = installCanvasStub(window.HTMLCanvasElement);
      const origFetch = globalThis.fetch;
      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;
      const revokedUrls: string[] = [];
      let thermalSignal: AbortSignal | undefined;
      const thermalDeferred = deferred<Response>();

      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        value: () => 'blob:offline-test-csv',
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        value: (url: string) => {
          revokedUrls.push(url);
        },
      });

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/kinematics/thermal-decomp')) {
          thermalSignal = init?.signal ?? undefined;
          return thermalDeferred.promise;
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const opener = document.createElement('button');
      opener.textContent = 'Open Ion';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new IonZoomModal();
      const hi = makeSpectrum();
      const civ = makePartnerSpectrum();

      try {
        modal.open(makeZoomContext(hi, [hi, civ]));
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.classList.contains('open'), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Caliper bounds guards
        modal.setCaliperWindow([Number.NaN, 50]);
        assert.equal(modal.getCaliperWindow(), null);
        modal.setCaliperWindow([10, Number.POSITIVE_INFINITY]);
        assert.equal(modal.getCaliperWindow(), null);
        modal.setCaliperWindow([10, 10]);
        assert.equal(modal.getCaliperWindow(), null);
        modal.setCaliperWindow([40, -20]);
        assert.deepEqual(modal.getCaliperWindow(), [-20, 40]);
        modal.clearCaliper();
        assert.equal(modal.getCaliperWindow(), null);
        assert.equal(modal.getCaliperKinematics(), null);

        // Slider clamps out-of-range / NaN values and Z input normalizes on blur
        const slider = modal.el.querySelector<HTMLInputElement>('[data-zoom-lines-slider]')!;
        slider.value = '9999';
        slider.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.equal((modal as unknown as { lineOverlayScrubDvKms: number }).lineOverlayScrubDvKms, 500);

        const zInput = modal.el.querySelector<HTMLInputElement>('[data-zoom-lines-z]')!;
        zInput.value = '42';
        zInput.dispatchEvent(new window.Event('input') as unknown as Event);
        zInput.dispatchEvent(new window.Event('blur') as unknown as Event);
        assert.equal(zInput.value, '15.0000');

        // Non-finite wheel deltaY does not corrupt zoomRange
        const canvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="canvas"]')!;
        (modal as unknown as { lastLayout: Record<string, number> }).lastLayout = {
          w: 600,
          h: 360,
          plotX: 60,
          plotW: 500,
          topY: 14,
          topH: 200,
          botY: 226,
          botH: 80,
          vMin: -200,
          vMax: 200,
          fMin: -0.08,
          fMax: 1.24,
          rLim: 4,
        };
        const wheelBad = new window.WheelEvent('wheel', { deltaY: Number.NaN, bubbles: true, cancelable: true });
        Object.defineProperty(wheelBad, 'clientX', { value: 250 });
        canvas.dispatchEvent(wheelBad as unknown as Event);
        assert.equal(modal.getZoomRange(), null);

        // IME Escape does not close modal
        const imeEsc = new window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true });
        window.dispatchEvent(imeEsc);
        assert.equal(modal.isOpen(), true);
        assert.equal(imeEsc.defaultPrevented, false);

        // Trigger thermal mode fetch with AbortSignal
        modal.el.querySelector<HTMLButtonElement>('[data-zoom-view="thermal"]')?.click();
        await flushAsync();
        assert.ok(thermalSignal, 'thermal fetch must pass an AbortSignal');
        assert.equal(thermalSignal.aborted, false);

        // CSV export schedules URL revocation; destroy() cleans up timers, revokes URL, aborts thermal fetch, detaches keydown listener
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        modal.close({ silent: true });
        assert.equal(modal.isOpen(), false);
        assert.equal(thermalSignal.aborted, true);
        assert.notStrictEqual(document.activeElement, opener, 'silent close must not steal focus back to opener');

        // Re-open, verify Escape closes normally and updates aria-hidden
        modal.open(makeZoomContext(hi, [hi, civ]));
        const esc = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        window.dispatchEvent(esc);
        assert.equal(esc.defaultPrevented, true);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Destroy is idempotent, revokes pending object URL, detaches listener, and blocks reopen
        modal.destroy();
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        assert.ok(revokedUrls.includes('blob:offline-test-csv'));

        modal.open(makeZoomContext(hi, [hi, civ]));
        assert.equal(modal.isOpen(), false);

        const escAfterDestroy = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        window.dispatchEvent(escAfterDestroy);
        assert.equal(escAfterDestroy.defaultPrevented, false);

        thermalDeferred.resolve(new Response('{}', { status: 200 }));
        await flushAsync();
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: origCreateObjectURL });
        Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: origRevokeObjectURL });
        restoreCanvas();
      }
    });
  });

  it('rejects untrusted thermal-decomp regime strings, guards NaN/Inf numeric display, and safely skips failed clipboard updates', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = installCanvasStub(window.HTMLCanvasElement);
      const origFetch = globalThis.fetch;
      let thermalCall = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/kinematics/thermal-decomp')) {
          thermalCall += 1;
          if (thermalCall === 1) {
            return new Response(
              JSON.stringify({
                results: [
                  {
                    regime: '<img src=x onerror=alert(1)>',
                    log_t_k: null,
                    b_nt_kms: null,
                    f_thermal: 0.5,
                    mass_light_amu: 1.00794,
                    mass_heavy_amu: 12.011,
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          // Return raw Infinity/NaN (without JSON.stringify null conversion) to exercise runtime guards
          return {
            ok: true,
            status: 200,
            json: async () => ({
              results: [
                {
                  regime: 'mixed',
                  log_t_k: Number.POSITIVE_INFINITY,
                  b_nt_kms: Number.NaN,
                  f_thermal: Number.NaN,
                  b_th_light_kms: Number.POSITIVE_INFINITY,
                  b_th_heavy_kms: Number.NEGATIVE_INFINITY,
                  mass_light_amu: 1.00794,
                  mass_heavy_amu: 12.011,
                },
              ],
            }),
          } as unknown as Response;
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      Object.defineProperty(window.navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error('clipboard denied');
          },
        },
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: window.navigator,
      });
      (document as unknown as { execCommand: () => boolean }).execCommand = () => false;

      const modal = new IonZoomModal();
      const hi = makeSpectrum({
        logNTotal: Number.NaN,
        ewMilliA: Number.POSITIVE_INFINITY,
        wavelengthA: Number.NaN,
      });
      const civ = makePartnerSpectrum();

      try {
        modal.open(makeZoomContext(hi, [hi, civ]));
        const metricsText = modal.el.querySelector('[data-slot="metrics"]')?.textContent ?? '';
        assert.doesNotMatch(metricsText, /NaN|Infinity/);
        assert.doesNotMatch(modal.el.querySelector('[data-slot="wave-pill"]')?.textContent ?? '', /NaN/);

        // Rejected clipboard write must not falsely show "Copied"
        const latexBtn = modal.el.querySelector<HTMLButtonElement>('[data-zoom-copy-latex]')!;
        latexBtn.click();
        await flushAsync();
        assert.equal(latexBtn.textContent, 'LaTeX');

        // Untrusted thermal regime string is ignored and never injected as HTML
        modal.el.querySelector<HTMLButtonElement>('[data-zoom-view="thermal"]')?.click();
        await flushAsync();
        await flushAsync();
        const tbody = modal.el.querySelector('[data-slot="table-body"]')!;
        assert.equal(tbody.querySelector('img'), null);

        // Raw non-finite numbers in a valid thermal regime payload are sanitized without NaN/Infinity leakage
        (modal as unknown as { recomputeThermalDecomposition: () => void }).recomputeThermalDecomposition();
        await flushAsync();
        await flushAsync();
        assert.doesNotMatch(tbody.textContent ?? '', /NaN|Infinity/);

        // updateHoverHud ignores NaN velocity and handles non-finite flux cleanly
        const hud = modal.el.querySelector<HTMLElement>('[data-slot="hud"]')!;
        hud.textContent = '';
        (modal as unknown as { updateHoverHud: (v: number) => void }).updateHoverHud(Number.NaN);
        assert.equal(hud.textContent, '');
        hi.noisy[20] = Number.NaN;
        (modal as unknown as { updateHoverHud: (v: number) => void }).updateHoverHud(0);
        assert.doesNotMatch(hud.textContent ?? '', /NaN|Infinity/);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('says nothing about the star source, which plays no part in an absorption spectrum', async () => {
    await withDom(async ({ window }) => {
      const restoreCanvas = installCanvasStub(window.HTMLCanvasElement);
      const modal = new IonZoomModal();
      const pane = new SpectraPane({ deferInitialCast: true });
      const inner = pane as unknown as { lastProvenanceCapsule: SightlineProvenanceCapsule; syncAnomalyChip(): void };
      const chip = pane.el.querySelector<HTMLElement>('[data-spectra-anomaly-chip]')!;
      try {
        for (const stars of ['gas-proxy', 'parttype4']) {
          for (const [format, label] of [['ArepoTng', 'Provenance'], ['Synthetic', 'Procedural']]) {
            const cap: SightlineProvenanceCapsule = {
              cloudy_table: 'CLOUDY c23.01 FG20', stars_source: stars, eeos_applied: true, eeos_sightline_fraction: 0, lut_clamped_fraction: 0,
              median_log_nh: -3, median_log_t: 5, log10_total_nh_cm2: 20, redshift: 0, num_cells_intersected: 48, snapshot_format: format,
            };
            const spec = makeSpectrum();
            modal.open({ ...makeZoomContext(spec, [spec]), provenanceCapsule: cap });
            inner.lastProvenanceCapsule = cap;
            inner.syncAnomalyChip();
            const metrics = modal.el.querySelector('[data-slot="metrics"]')!;
            const tag = metrics.querySelector('[data-tooltip^="Format:"]')!;
            assert.match(tag.textContent!, new RegExp(`${label}$`));
            assert.equal(chip.hidden, false);
            assert.equal(chip.textContent!.trim(), label);
            for (const words of [metrics.innerHTML, chip.outerHTML]) assert.doesNotMatch(words, /proxy|parttype4|stars/i);
          }
        }
      } finally {
        modal.destroy();
        pane.destroy();
        restoreCanvas();
      }
    });
  });

  it('handles narrow velocity windows cleanly on wheel zoom without inverting bounds', async () => {
    await withDom(async ({ window }) => {
      const restoreCanvas = installCanvasStub(window.HTMLCanvasElement);
      const modal = new IonZoomModal();
      const v = new Float32Array([-10, -5, 0, 5, 10]);
      const ones = new Float32Array([1, 1, 1, 1, 1]);
      const narrow = makeSpectrum({ velocity: v, intrinsic: ones, noisy: ones, voigtFit: ones });

      try {
        modal.open(makeZoomContext(narrow));
        const canvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="canvas"]')!;
        (modal as unknown as { lastLayout: Record<string, number> }).lastLayout = {
          w: 600,
          h: 360,
          plotX: 60,
          plotW: 500,
          topY: 14,
          topH: 200,
          botY: 226,
          botH: 80,
          vMin: -10,
          vMax: 10,
          fMin: -0.08,
          fMax: 1.24,
          rLim: 4,
        };
        const wheelIn = new window.WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true });
        Object.defineProperty(wheelIn, 'clientX', { value: 300 });
        canvas.dispatchEvent(wheelIn as unknown as Event);
        const zr = modal.getZoomRange();
        assert.ok(zr === null || (zr[0] >= -10 && zr[1] <= 10 && zr[1] > zr[0]));
      } finally {
        modal.destroy();
        restoreCanvas();
      }
    });
  });

  it('restores refit button HTML and busy class when close() cancels pending rAF, and handles descending HUD, update(), exportCsv(), and thermal timer cleanup', async () => {
    await withDom(async ({ window }) => {
      const restoreCanvas = installCanvasStub(window.HTMLCanvasElement);
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;
      const origWinRaf = window.requestAnimationFrame;
      const origWinCancelRaf = window.cancelAnimationFrame;
      const origSetTimeout = window.setTimeout;
      const origClearTimeout = window.clearTimeout;
      const origFetch = globalThis.fetch;
      const origCreateObjectURL = URL.createObjectURL;

      const rafQueue = new Map<number, FrameRequestCallback>();
      let nextRafId = 1;
      const installControlledRaf = () => {
        const rafStub = ((cb: FrameRequestCallback) => {
          const id = nextRafId++;
          rafQueue.set(id, cb);
          return id;
        }) as typeof requestAnimationFrame;
        const cancelStub = ((id: number) => {
          rafQueue.delete(id);
        }) as typeof cancelAnimationFrame;
        globalThis.requestAnimationFrame = rafStub;
        globalThis.cancelAnimationFrame = cancelStub;
        window.requestAnimationFrame = rafStub as unknown as typeof window.requestAnimationFrame;
        window.cancelAnimationFrame = cancelStub as unknown as typeof window.cancelAnimationFrame;
      };
      installControlledRaf();
      const drainRaf = () => {
        for (const [id, cb] of Array.from(rafQueue.entries())) {
          rafQueue.delete(id);
          cb(0);
        }
      };

      const modal = new IonZoomModal();
      const hi = makeSpectrum();
      const civ = makePartnerSpectrum();

      try {
        let settle: (err: Error) => void = () => {};
        const ctx = () => ({
          ...makeZoomContext(hi, [hi, civ]),
          requestRefit: () => new Promise<never>((_res, rej) => (settle = rej)),
        });
        modal.open(ctx());
        drainRaf();

        const refitBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="refit-voigt"]')!;
        const initialRefitHtml = refitBtn.innerHTML;

        // Start refit, then close() before the server answers
        refitBtn.click();
        assert.equal(refitBtn.classList.contains('ion-zoom-btn-busy'), true);
        assert.match(refitBtn.textContent ?? '', /Refitting/);
        modal.close({ silent: true });
        assert.equal(refitBtn.classList.contains('ion-zoom-btn-busy'), false);
        assert.equal(refitBtn.innerHTML, initialRefitHtml);

        // The late answer of the closed refit must not touch the reopened view; a failed one restores the button
        const late = settle;
        modal.open(ctx());
        drainRaf();
        refitBtn.click();
        late(new Error('late'));
        await new Promise((r) => origSetTimeout.call(window, r as never, 0));
        assert.equal(refitBtn.classList.contains('ion-zoom-btn-busy'), true);
        settle(new Error('no fit'));
        await new Promise((r) => origSetTimeout.call(window, r as never, 0));
        assert.equal(refitBtn.classList.contains('ion-zoom-btn-busy'), false);
        assert.equal(refitBtn.innerHTML, initialRefitHtml);

        // Descending velocity grid in updateHoverHud must not collapse negative vSpan to 1e-6
        const descV = new Float32Array([200, 100, 0, -100, -200]);
        const descF = new Float32Array([1.0, 0.8, 0.4, 0.7, 1.0]);
        const descSpec = makeSpectrum({ velocity: descV, intrinsic: descF, noisy: descF, voigtFit: descF });
        modal.update(makeZoomContext(descSpec));
        (modal as unknown as { updateHoverHud: (v: number) => void }).updateHoverHud(0);
        const hudText = modal.el.querySelector('[data-slot="hud"]')?.textContent ?? '';
        assert.match(hudText, /F = 0\.400/);

        // update() clears caliperKinematicsSS when switching ions
        (modal as unknown as { caliperKinematicsSS: unknown }).caliperKinematicsSS = { dummy: true };
        modal.update(makeZoomContext(civ, [hi, civ]));
        assert.equal((modal as unknown as { caliperKinematicsSS: unknown }).caliperKinematicsSS, null);

        // exportCsv() catches URL.createObjectURL failures cleanly; its rows say what made the spectrum
        let csv: Blob | null = null;
        modal.update(makeZoomContext({ ...civ, bTurbKms: 5, estimator: 'kernel_integral' }, [hi, civ]));
        Object.defineProperty(URL, 'createObjectURL', {
          configurable: true,
          value: (blob: Blob) => {
            csv = blob;
            throw new Error('blob blocked');
          },
        });
        assert.doesNotThrow(() => {
          modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        });
        const [head, first] = (await csv!.text()).split('\n').map((l) => l.split(','));
        assert.equal(first.length, head.length);
        assert.deepEqual([first[head.indexOf('b_turb_kms')], first[head.indexOf('estimator')]], ['5', 'kernel_integral']);

        // syncThermalDecompWithRust() clears its 5s abort timer immediately on close() even if fetch never settles
        const clearedTimers = new Set<unknown>();
        let thermalTimerId: unknown = null;
        window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
          const id = origSetTimeout.call(window, fn, ms, ...args);
          if (ms === 5000) thermalTimerId = id;
          return id;
        }) as unknown as typeof window.setTimeout;
        window.clearTimeout = ((id?: unknown) => {
          if (id !== undefined && id !== null) clearedTimers.add(id);
          return origClearTimeout.call(window, id as Parameters<typeof origClearTimeout>[0]);
        }) as unknown as typeof window.clearTimeout;
        globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch;

        modal.open(makeZoomContext(hi, [hi, civ]));
        modal.el.querySelector<HTMLButtonElement>('[data-zoom-view="thermal"]')?.click();
        assert.notEqual(thermalTimerId, null);
        modal.close({ silent: true });
        assert.equal(clearedTimers.has(thermalTimerId), true);
      } finally {
        modal.destroy();
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
        window.requestAnimationFrame = origWinRaf;
        window.cancelAnimationFrame = origWinCancelRaf;
        window.setTimeout = origSetTimeout;
        window.clearTimeout = origClearTimeout;
        globalThis.fetch = origFetch;
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: origCreateObjectURL });
        restoreCanvas();
      }
    });
  });
});
