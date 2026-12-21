import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  Observatory2DInspector,
  evalStretchValue,
  planck18AngularDiameterDistanceMpc,
  planck18KpcPerArcsec,
  prepareStretchContext,
  type Map2DDescriptor,
  type PvSlicePayload,
} from '../components/Observatory2DInspector';
import {
  SpectraPane,
  normalizeEmissionRedshift,
  parseCloudyEmissivitiesPayload,
  resolveEmissionRedshift,
  resolveSpectraProvenanceDisplay,
  surveyBRange,
  tolmanDimmingDex,
} from '../components/SpectraPane';
import { StudioWorkspace } from '../components/StudioWorkspace';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import type { IonSpectrum } from '../types';

function makeTag(name: string): string {
  return `${String.fromCharCode(60)}${name}${String.fromCharCode(62)}`;
}

function makeStub2dContext() {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const ctx: Record<string, unknown> = {
    canvas: { width: 400, height: 300 },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    imageSmoothingEnabled: true,
    save: () => {},
    restore: () => {},
    beginPath: () => {},
    closePath: () => {},
    rect: () => {},
    roundRect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    translate: () => {},
    rotate: () => {},
    setTransform: () => {},
    setLineDash: () => {},
    drawImage: () => {},
    putImageData: () => {},
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    ellipse: () => {},
    arc: () => {},
    fillText: () => {},
    measureText: (txt: string) => ({ width: String(txt).length * 6 }),
    moveTo: (...args: unknown[]) => calls.push({ fn: 'moveTo', args }),
    lineTo: (...args: unknown[]) => calls.push({ fn: 'lineTo', args }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

function trackListeners(target: EventTarget) {
  const active = new Set<string>();
  const ids = new Map<unknown, number>();
  const idOf = (fn: unknown): number => {
    if (!ids.has(fn)) ids.set(fn, ids.size + 1);
    return ids.get(fn)!;
  };
  const key = (type: string, fn: unknown, opts: unknown) => {
    const cap = typeof opts === 'boolean' ? opts : Boolean((opts as { capture?: boolean } | undefined)?.capture);
    return `${type}:${cap}:#${idOf(fn)}`;
  };
  const origAdd = target.addEventListener.bind(target);
  const origRem = target.removeEventListener.bind(target);
  target.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
    active.add(key(type, fn, opts));
    return origAdd(type, fn, opts as AddEventListenerOptions);
  }) as typeof target.addEventListener;
  target.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
    active.delete(key(type, fn, opts));
    return origRem(type, fn, opts as EventListenerOptions);
  }) as typeof target.removeEventListener;
  return {
    activeCount: () => active.size,
    entries: () => [...active],
    restore: () => {
      target.addEventListener = origAdd;
      target.removeEventListener = origRem;
    },
  };
}

function makeFakeRaf(win: { requestAnimationFrame: typeof requestAnimationFrame; cancelAnimationFrame: typeof cancelAnimationFrame }) {
  let nextId = 1;
  const pending = new Map<number, FrameRequestCallback>();
  const origWinRaf = win.requestAnimationFrame;
  const origWinCancel = win.cancelAnimationFrame;
  const origGlobalRaf = globalThis.requestAnimationFrame;
  const origGlobalCancel = globalThis.cancelAnimationFrame;
  const fakeRaf = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;
  const fakeCancel = ((id: number) => {
    pending.delete(id);
  }) as typeof cancelAnimationFrame;
  win.requestAnimationFrame = fakeRaf;
  win.cancelAnimationFrame = fakeCancel;
  globalThis.requestAnimationFrame = fakeRaf;
  globalThis.cancelAnimationFrame = fakeCancel;
  return {
    pendingCount: () => pending.size,
    flush: () => {
      const batch = [...pending.values()];
      pending.clear();
      for (const cb of batch) cb(16);
    },
    restore: () => {
      win.requestAnimationFrame = origWinRaf;
      win.cancelAnimationFrame = origWinCancel;
      globalThis.requestAnimationFrame = origGlobalRaf;
      globalThis.cancelAnimationFrame = origGlobalCancel;
    },
  };
}

function makeSampleMap(overrides: Partial<Map2DDescriptor> = {}): Map2DDescriptor {
  return {
    width: 16,
    height: 16,
    values: new Float32Array(16 * 16).fill(1),
    yUp: true,
    unit: 'erg/s/cm2',
    label: 'Test Map',
    halfExtentKpc: 50,
    redshift: 0.1,
    distanceMpc: 400,
    ...overrides,
  };
}

describe('StudioWorkspace hardening', () => {
  it('cancels pending RAF on setActive(false) and destroy(), is idempotent, and handles corrupted localStorage', async () => {
    await withDom(async ({ window: win, document: doc }) => {
      const raf = makeFakeRaf(win as unknown as Window & typeof globalThis);
      win.localStorage.setItem('halosight.recentStudioLabs.v1', '{not-json');
      let ws: StudioWorkspace | null = null;
      try {
        ws = new StudioWorkspace({ actions: {} });
        doc.body.appendChild(ws.el);

        assert.equal(ws.el.getAttribute('role'), 'tabpanel');
        assert.equal(ws.el.getAttribute('aria-labelledby'), 'cgs-ws-tab-studio');
        assert.ok(ws.el.getAttribute('aria-label'));

        ws.setActive(true);
        assert.equal(ws.isActive(), true);
        assert.ok(raf.pendingCount() >= 1, 'setActive(true) should schedule pill sync RAF');

        ws.setActive(false);
        assert.equal(ws.isActive(), false);
        assert.equal(raf.pendingCount(), 0, 'setActive(false) must cancel queued pill sync RAF');

        ws.setActive(true);
        assert.ok(raf.pendingCount() >= 1);

        ws.destroy();
        ws.destroy();
        assert.equal(raf.pendingCount(), 0, 'destroy() must cancel queued pill sync RAF');
        assert.equal(ws.isActive(), false);
        assert.equal(ws.el.isConnected, false);

        // Triggering storage event after destroy must not throw or re-render detached DOM
        win.dispatchEvent(new win.Event('storage'));
        raf.flush();
      } finally {
        ws?.destroy();
        raf.restore();
      }
    });
  });

  it('guards non-own action keys, non-element click targets, XSS search input, and Escape clearing', async () => {
    await withDom(async ({ document: doc }) => {
      let called = 0;
      const ws = new StudioWorkspace({
        actions: {
          onOpenAgentDashboard: () => {
            called++;
          },
        },
      });
      try {
        doc.body.appendChild(ws.el);

        // Prototype property names must never be invoked via data-studio-action
        const evilBtn = doc.createElement('button');
        evilBtn.dataset.studioAction = 'constructor';
        ws.el.appendChild(evilBtn);
        evilBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        assert.equal(called, 0);

        const validBtn = ws.el.querySelector<HTMLButtonElement>('[data-studio-action="onOpenAgentDashboard"]');
        assert.ok(validBtn);
        validBtn.click();
        assert.equal(called, 1);

        // Non-element click target (Text node) inside gridEl must not throw
        const gridEl = ws.el.querySelector('[data-slot="studio-grid"]');
        assert.ok(gridEl);
        const textNode = doc.createTextNode('x');
        gridEl.appendChild(textNode);
        textNode.dispatchEvent(new MouseEvent('click', { bubbles: true }));

        // Search XSS payload creates no script element and Escape clears non-empty search
        const searchEl = ws.el.querySelector<HTMLInputElement>('[data-slot="studio-search"]');
        assert.ok(searchEl);
        const payload = `${makeTag('script')}alert(1)${makeTag('/script')}`;
        searchEl.value = payload;
        searchEl.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(ws.el.querySelectorAll('script').length, 0);

        let bubbled = false;
        ws.el.addEventListener('keydown', () => {
          bubbled = true;
        });
        searchEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(searchEl.value, '');
        assert.equal(bubbled, false, 'Escape clearing non-empty search stops propagation');

        // Escape on empty search bubbles cleanly
        searchEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(bubbled, true, 'Escape on empty search bubbles');
      } finally {
        ws.destroy();
      }
    });
  });

  it('deduplicates and ignores oversized recent lab entries in localStorage', async () => {
    await withDom(async ({ window: win }) => {
      win.localStorage.setItem(
        'halosight.recentStudioLabs.v1',
        JSON.stringify([42, '', '   ', 'x'.repeat(200), 'voigt-lab', 'voigt-lab', 'ion-zoom']),
      );
      const ws = new StudioWorkspace({ actions: {} });
      try {
        const cards = ws.el.querySelectorAll('[data-lab-action]');
        assert.ok(cards.length >= 2);
      } finally {
        ws.destroy();
      }
    });
  });
});

describe('Observatory2DInspector hardening', () => {
  it('handles NaN, Infinity, negative, and extreme z in cosmology and stretch math', () => {
    assert.equal(planck18AngularDiameterDistanceMpc(Number.NaN), 0);
    assert.equal(planck18AngularDiameterDistanceMpc(Number.POSITIVE_INFINITY), 0);
    assert.equal(planck18AngularDiameterDistanceMpc(-2), 0);
    assert.equal(planck18AngularDiameterDistanceMpc(0), 0);
    assert.ok(Number.isFinite(planck18AngularDiameterDistanceMpc(1e120)));

    assert.ok(Number.isFinite(planck18KpcPerArcsec(Number.NaN, Number.NaN)));
    assert.ok(planck18KpcPerArcsec(0, -10) > 0);
    assert.ok(Number.isFinite(planck18KpcPerArcsec(1e120, 20)));

    const vals = new Float32Array([Number.NaN, -Infinity, 0, 1, 2, Infinity]);
    for (const mode of ['linear', 'log', 'sqrt', 'asinh', 'symlog', 'zscale', 'hist_eq'] as const) {
      const ctx = prepareStretchContext(vals, Number.NaN, Infinity, mode, false, true, Number.NaN, Infinity);
      const out = evalStretchValue(ctx, Number.NaN);
      assert.ok(Number.isFinite(out) && out >= 0 && out <= 1, `mode=${mode} returned ${out}`);
      const outHi = evalStretchValue(ctx, 1e30);
      assert.ok(Number.isFinite(outHi) && outHi >= 0 && outHi <= 1);
    }
  });

  it('guards WCS, hover, DS9 NaN radii, overlays, pointer capture errors, and cleanup', async () => {
    await withDom(async ({ window: win, document: doc }) => {
      const origFetch = globalThis.fetch;
      const origCreateObjUrl = URL.createObjectURL;
      const origRevokeObjUrl = URL.revokeObjectURL;
      const revoked: string[] = [];
      URL.createObjectURL = () => 'blob:r8-test-url';
      URL.revokeObjectURL = (url: string) => {
        revoked.push(url);
      };

      let abortSeen = false;
      globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            abortSeen = true;
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        })) as typeof fetch;

      const winTrack = trackListeners(win as unknown as EventTarget);
      const raf = makeFakeRaf(win as unknown as Window & typeof globalThis);
      let activeMap: Map2DDescriptor | null = makeSampleMap({
        halfExtentKpc: Number.NaN,
        raDeg: Number.NaN,
        decDeg: Infinity,
      });
      const insp = new Observatory2DInspector({
        scopeId: 'r8test',
        enablePvSlit: true,
        isHostOpen: () => true,
        getActiveMap: () => activeMap,
        onRedraw: () => {},
      });

      try {
        doc.body.appendChild(insp.toolbarEl);
        doc.body.appendChild(insp.drawerEl);
        doc.body.appendChild(insp.pvPanelEl);
        doc.body.appendChild(insp.ds9OverlayEl);

        // Overflow menu ARIA controls link + Escape close
        const trigger = insp.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-more-trigger]');
        const menu = insp.toolbarEl.querySelector<HTMLElement>('[data-obs2d-more-menu]');
        assert.ok(trigger && menu);
        assert.equal(trigger.getAttribute('aria-controls'), menu.id);
        trigger.click();
        assert.equal(menu.hidden, false);
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(menu.hidden, true);

        // Contrast/bias clamp + NaN ignore
        const contrastInput = insp.toolbarEl.querySelector<HTMLInputElement>('[data-obs2d-contrast]');
        const biasInput = insp.toolbarEl.querySelector<HTMLInputElement>('[data-obs2d-bias]');
        assert.ok(contrastInput && biasInput);
        contrastInput.value = '999';
        contrastInput.dispatchEvent(new Event('input'));
        assert.equal(insp.getContrast(), 4.0);
        biasInput.value = '-5';
        biasInput.dispatchEvent(new Event('input'));
        assert.equal(insp.getBias(), 0.05);

        // WCS fallback rejects NaN/Inf fields
        const wcs = insp.resolveMapWcs(activeMap!);
        assert.ok(Number.isFinite(wcs.crval1));
        assert.ok(Number.isFinite(wcs.crval2));
        assert.ok(Number.isFinite(wcs.cd1_1 ?? wcs.cdelt1));

        // setHoverNorm ignores NaN coordinates safely
        insp.setHoverNorm({ nx: Number.NaN, ny: Infinity });
        insp.setBlinkIntervalMs(Number.NaN);

        // DS9 import rejects NaN / non-positive / non-string inputs cleanly
        assert.equal(insp.importDs9Text('image\ncircle(10, 10, nan)\ncircle(10, 10, 0)'), false);
        assert.equal(insp.importDs9Text(null as unknown as string), false);
        assert.equal(insp.importDs9Text('image\ncircle(8, 8, 3)', { notify: false }), true);
        assert.equal(insp.getRegions().length, 1);

        // drawMapOverlays skips non-finite rects and regions without passing NaN to moveTo/lineTo
        const { ctx, calls } = makeStub2dContext();
        insp.drawMapOverlays(ctx, { x: 0, y: 0, w: 0, h: 100 }, activeMap!);
        insp.drawMapOverlays(ctx, { x: 0, y: 0, w: 100, h: 100 }, { ...activeMap!, width: Number.NaN });
        insp.addRegion({ kind: 'polygon', vertices: [[Number.NaN, 1], [2, Number.NaN], [3, 4]] });
        insp.drawMapOverlays(ctx, { x: 0, y: 0, w: 100, h: 100 }, activeMap!);
        for (const call of calls) {
          for (const arg of call.args) {
            if (typeof arg === 'number') {
              assert.ok(Number.isFinite(arg), `${call.fn} received non-finite arg ${arg}`);
            }
          }
        }

        // attachCanvas tolerates throwing setPointerCapture / releasePointerCapture
        const canvas = doc.createElement('canvas');
        canvas.getBoundingClientRect = () =>
          ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
        canvas.setPointerCapture = () => {
          throw new Error('NotFoundError');
        };
        canvas.hasPointerCapture = () => true;
        canvas.releasePointerCapture = () => {
          throw new Error('NotFoundError');
        };
        const detach = insp.attachCanvas(canvas, (w, h) => ({ x: 0, y: 0, w, h }));
        insp.setTool('circle');
        canvas.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 50, clientY: 50, pointerId: 1 }));
        canvas.dispatchEvent(new PointerEvent('pointerup', { button: 0, clientX: 60, clientY: 60, pointerId: 1 }));
        assert.equal(insp.getRegions().length, 3);

        // Trigger DS9 download timer and pending export FITS fetch before destroy
        const dlBtn = insp.ds9OverlayEl.querySelector<HTMLButtonElement>('[data-obs2d-ds9-download]');
        dlBtn?.click();
        void insp.exportActiveMapFits();

        const beforeDestroy = winTrack.activeCount();
        assert.ok(beforeDestroy >= 1);
        insp.destroy();
        insp.destroy();
        detach();

        assert.equal(winTrack.activeCount(), 0, 'destroy() must remove window keydown listener');
        assert.equal(abortSeen, true, 'destroy() must abort pending FITS export fetch');
        assert.ok(revoked.includes('blob:r8-test-url'), 'destroy() must revoke pending blob URLs');
        assert.equal(raf.pendingCount(), 0);

        // Subsequent calls after destroy are no-ops
        activeMap = makeSampleMap();
        insp.setHoverNorm({ nx: 0.5, ny: 0.5 });
        assert.equal(insp.importDs9Text('image\ncircle(5,5,2)'), false);
      } finally {
        insp.destroy();
        winTrack.restore();
        raf.restore();
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjUrl;
        URL.revokeObjectURL = origRevokeObjUrl;
      }
    });
  });

  it('tolerates destroy() on partially initialized prototype instances', () => {
    const partial = Object.create(Observatory2DInspector.prototype) as Observatory2DInspector;
    assert.doesNotThrow(() => {
      partial.destroy();
      partial.destroy();
    });
  });

  it('handles malformed PV slice payloads and clears pvAbort in finally', async () => {
    await withDom(async ({ window: win }) => {
      const origFetch = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = (async () => {
        calls++;
        const payload: { cube_name: string; flux_unit: string; elapsed_ms: number; pv: Partial<PvSlicePayload> } = {
          cube_name: 'custom-ifu',
          flux_unit: 'Jy',
          elapsed_ms: Number.NaN,
          pv: {
            n_pos: 2,
            n_vel: 2,
            offset_kpc: [-5, 5],
            offset_arcsec: [-1, 1],
            offset_px: [0, 1],
            velocity_kms: [-100, 100],
            values: [0, 1, 1, 0],
            v_centroid_kms: [Number.NaN, 10],
            vmin: 0,
            vmax: 1,
            slit_length_px: 10,
            slit_length_kpc: Number.NaN,
            slit_pa_deg: Infinity,
            width_px: Number.NaN,
          },
        };
        return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;

      const insp = new Observatory2DInspector({
        scopeId: 'r8pv',
        enablePvSlit: true,
        isHostOpen: () => true,
        getActiveMap: () => makeSampleMap(),
        onRedraw: () => {},
      });
      try {
        insp.addRegion({ kind: 'slit', x0: 1, y0: 8, x1: 14, y1: 8, width_px: 3 });
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(calls >= 1);
        const metaText = insp.pvPanelEl.querySelector('[data-obs2d-pv-meta]')?.textContent ?? '';
        assert.ok(!metaText.includes('NaN'), `PV meta leaked NaN: ${metaText}`);
        assert.equal((insp as unknown as { pvAbort: AbortController | null }).pvAbort, null);
      } finally {
        insp.destroy();
        globalThis.fetch = origFetch;
      }
      void win;
    });
  });
});

describe('SpectraPane hardening', () => {
  it('normalizes emission helpers, surveyBRange, and provenance cleanly for NaN/Inf inputs', () => {
    assert.equal(normalizeEmissionRedshift(Number.NaN), 0);
    assert.equal(normalizeEmissionRedshift(-0.5), 0);
    assert.equal(resolveEmissionRedshift(0.25, Number.NaN), 0.25);
    assert.equal(tolmanDimmingDex(Number.NaN), 0);
    assert.equal(parseCloudyEmissivitiesPayload(null, { scale: 'CGM', logNh: -2, logT: 5, logZ: 0, pathKpc: 10 }), null);
    assert.deepEqual(surveyBRange('NaN', '-5'), { b_min_kpc: undefined, b_max_kpc: undefined });
    assert.deepEqual(surveyBRange('120', '20'), { b_min_kpc: 20, b_max_kpc: 120 });

    const disp = resolveSpectraProvenanceDisplay({
      salsaProv: null,
      hasSpectra: false,
      retryBarVisible: false,
      lastSource: 'rust-local',
      lastProvenance: '',
      provenanceCapsule: null,
      serverSource: null,
      serverSynthetic: false,
      isLocal: false,
      isCustomRay: false,
      hasLocalSurvey: false,
      isHostedActive: false,
      activeHosted: null,
      localSurveyCount: 0,
      spectraCount: 0,
      physB: 10,
      unit: 'kpc',
    });
    assert.equal(disp.badgeText, '');
    assert.equal(disp.detailText, 'Loading spectra');
  });

  it('removes all window listeners, settles pending custom ray, and stays idempotent on destroy()', async () => {
    await withDom(async ({ window: win, document: doc }) => {
      const winTrack = trackListeners(win as unknown as EventTarget);
      const raf = makeFakeRaf(win as unknown as Window & typeof globalThis);
      const origGetCtx = win.HTMLCanvasElement.prototype.getContext;
      const { ctx } = makeStub2dContext();
      win.HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as typeof win.HTMLCanvasElement.prototype.getContext;

      const pane = new SpectraPane({ deferInitialCast: true });
      try {
        doc.body.appendChild(pane.el);
        const before = winTrack.activeCount();
        assert.ok(before >= 6, `expected >=6 window listeners, got ${before}`);

        // Simulate an in-flight fit timer + abort controller
        const fitAbort = new AbortController();
        const paneInternal = pane as unknown as {
          fitAbort: AbortController | null;
          fitTimer: number;
          pendingCustomRay: { id: string; objectId: string; resolve: (r: { ok: boolean; message: string }) => void } | null;
        };
        paneInternal.fitAbort = fitAbort;
        let settledMsg = '';
        paneInternal.pendingCustomRay = {
          id: 'ray-test',
          objectId: store.get().activeObject.id,
          resolve: (r) => {
            settledMsg = r.message;
          },
        };

        pane.destroy();
        pane.destroy();

        assert.equal(winTrack.activeCount(), 0, `leaked window listeners: ${winTrack.entries().join(', ')}`);
        assert.equal(fitAbort.signal.aborted, true, 'destroy() must abort fitAbort');
        assert.equal(paneInternal.fitAbort, null);
        assert.equal(paneInternal.fitTimer, 0);
        assert.equal(paneInternal.pendingCustomRay, null);
        assert.equal(settledMsg, 'Spectra pane destroyed');
        assert.equal(raf.pendingCount(), 0);

        const afterDestroy = await pane.castCustomRay({
          id: 'after-destroy',
          p0: [0, 0, 0],
          p1: [1, 0, 0],
        });
        assert.equal(afterDestroy.ok, false);

        // resize/draw after destroy must be safe no-ops
        assert.doesNotThrow(() => {
          pane.resize();
          pane.draw();
        });
      } finally {
        pane.destroy();
        win.HTMLCanvasElement.prototype.getContext = origGetCtx;
        winTrack.restore();
        raf.restore();
      }
    });
  });

  it('sanitizes NaN/Inf and script-like labels in spectra rendering and Voigt refit updates', async () => {
    await withDom(async ({ window: win, document: doc }) => {
      const origGetCtx = win.HTMLCanvasElement.prototype.getContext;
      const { ctx, calls } = makeStub2dContext();
      win.HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as typeof win.HTMLCanvasElement.prototype.getContext;

      const pane = new SpectraPane({ deferInitialCast: true });
      try {
        doc.body.appendChild(pane.el);
        const canvasWrap = pane.el.querySelector<HTMLElement>('[data-slot="canvas-wrap"]');
        assert.ok(canvasWrap);
        Object.defineProperty(canvasWrap, 'clientWidth', { value: 640, configurable: true });
        Object.defineProperty(canvasWrap, 'clientHeight', { value: 360, configurable: true });

        const xssLabel = `${makeTag('script')}alert(1)${makeTag('/script')}HI 1216`;
        const spec = pane.loadObservedArchiveSpectrum({
          target_id: 'r8_obs',
          name: 'R8 Target',
          survey: 'COS',
          archive: 'MAST',
          instrument: 'HST/COS',
          resolution_r: Number.NaN,
          z_abs: Number.NaN,
          featured_line: 'HI',
          rest_wavelength_a: 1215.67,
          source_mode: 'curated',
          cache_hit: false,
          cache_key: 'k',
          format_detected: 'fits',
          citation: 'c',
          bibcode: 'b',
          elapsed_ms: 1,
          spectrum: {
            ion_id: 'HI_1216',
            label: xssLabel,
            band: 'UV',
            wavelength_a: Number.NaN,
            wavelength_grid_a: [1215, 1216, 1217],
            velocity_kms: [-100, Number.NaN, 0, 100],
            flux: [1, Number.NaN, 0.4, Infinity],
            flux_err: [0.05, 0.05, 0.05, 0.05],
            continuum: [1, 1, 1, 1],
            ew_milli_a: Number.NaN,
            snr_median: Number.NaN,
            n_pixels: 4,
          },
        });

        assert.equal(spec.wavelengthA, 1215.67);
        assert.equal(spec.ewMilliA, 0);
        assert.equal(pane.el.querySelectorAll('script').length, 0);

        // Inject NaN points directly into active spectrum and verify draw() emits zero NaN coordinates
        const active: IonSpectrum[] = pane.getActiveSpectra();
        active[0].velocity = new Float32Array([-100, Number.NaN, 0, 100]);
        active[0].intrinsic = new Float32Array([1, 0.5, Number.NaN, 0.9]);
        active[0].noisy = new Float32Array([1, Infinity, 0.5, 0.9]);
        active[0].voigtFit = new Float32Array([1, 0.5, 0.6, Number.NaN]);
        calls.length = 0;
        pane.draw();
        for (const call of calls) {
          for (const arg of call.args) {
            if (typeof arg === 'number') {
              assert.ok(Number.isFinite(arg), `canvas ${call.fn} received non-finite arg ${arg}`);
            }
          }
        }

        // applyLiveVoigtRefit filters non-finite components and preserves valid numeric totals
        const internal = pane as unknown as {
          applyLiveVoigtRefit: (ionId: string, payload: unknown) => void;
        };
        internal.applyLiveVoigtRefit('HI_1216', {
          voigtFit: new Float32Array([1, 0.5, 0.5, 1]),
          components: [
            { vCenter: Number.NaN, logN: 14, bDoppler: 20 },
            { vCenter: 10, logN: 14.2, bDoppler: 25 },
          ],
          logNTotal: Number.NaN,
          ewMilliA: Infinity,
        });
        assert.equal(pane.getActiveSpectra()[0].components.length, 1);
        assert.equal(pane.getActiveSpectra()[0].logNTotal, 0);
        assert.equal(pane.getActiveSpectra()[0].ewMilliA, 0);
      } finally {
        pane.destroy();
        win.HTMLCanvasElement.prototype.getContext = origGetCtx;
      }
    });
  });
});
