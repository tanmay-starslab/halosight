import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import {
  computeViewMapRect,
  FitsWorkspace,
} from '../FitsWorkspace';
import {
  NotebookConsoleDrawer,
  type NotebookStudioContext,
} from '../NotebookConsoleDrawer';

function makeFitsBuffer(cards: string[], payload?: Uint8Array): ArrayBuffer {
  const header = new Uint8Array(2880);
  header.fill(0x20);
  const allCards = [...cards, 'END'];
  const encoder = new TextEncoder();
  allCards.forEach((card, idx) => {
    const padded = card.padEnd(80, ' ').slice(0, 80);
    header.set(encoder.encode(padded), idx * 80);
  });
  const dataBytes = payload ? Math.ceil(payload.length / 2880) * 2880 : 0;
  const out = new Uint8Array(2880 + dataBytes);
  out.set(header, 0);
  if (payload) {
    out.set(payload, 2880);
  }
  return out.buffer;
}

function makeFloat32Payload(values: number[]): Uint8Array {
  const buf = new ArrayBuffer(values.length * 4);
  const view = new DataView(buf);
  values.forEach((v, i) => view.setFloat32(i * 4, v, false));
  return new Uint8Array(buf);
}

function makeJsonResponse(body: unknown, status = 200): Response {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
    json: async () => JSON.parse(text),
    blob: async () => new Blob([text], { type: 'application/json' }),
  } as unknown as Response;
}

function makeDeferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const DEFAULT_CTX: NotebookStudioContext = {
  object_id: 'obj-test-1',
  object_name: 'Test Halo',
  scale: 'CGM',
  suite: 'TNG50-1',
  redshift: 0.1,
  b_kpc: 30,
};

function stubCanvas2d(document: Document): () => void {
  const origCreate = document.createElement.bind(document);
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const el = origCreate(tag, options);
    if (tag.toLowerCase() === 'canvas') {
      const ctx = {
        setTransform() {},
        save() {},
        restore() {},
        fillRect() {},
        clearRect() {},
        strokeRect() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        clip() {},
        fill() {},
        stroke() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        translate() {},
        rotate() {},
        fillText() {},
        measureText: (t: string) => ({ width: t.length * 6 }),
        drawImage() {},
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
        }),
        putImageData() {},
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        font: '10px monospace',
        textAlign: 'left',
        textBaseline: 'top',
      };
      Object.defineProperty(el, 'getContext', {
        value: () => ctx,
        configurable: true,
      });
      Object.defineProperty(el, 'toDataURL', {
        value: () => 'data:image/png;base64,AAAA',
        configurable: true,
      });
    }
    return el;
  }) as typeof document.createElement;
  return () => {
    document.createElement = origCreate;
  };
}

describe('R8 FitsWorkspace & NotebookConsoleDrawer hardening', () => {
  it('computeViewMapRect guards non-finite center coordinates and zoom', () => {
    const base = { x: 10, y: 20, w: 200, h: 100 };
    const r = computeViewMapRect(base, { zoom: 2, centerX: Number.NaN, centerY: Number.POSITIVE_INFINITY });
    assert.ok(Number.isFinite(r.x));
    assert.ok(Number.isFinite(r.y));
    assert.equal(r.w, 400);
    assert.equal(r.h, 200);
    assert.deepEqual(
      computeViewMapRect(base, { zoom: Number.NaN, centerX: 0.2, centerY: 0.8 }),
      base,
    );
  });

  it('FitsWorkspace safely handles empty/null/malformed FITS files and NaN/Inf/vmin==vmax maps', async () => {
    await withDom(async ({ document, window }) => {
      const restoreCanvas = stubCanvas2d(document);
      const notices: Array<[string, string | undefined]> = [];
      const fw = new FitsWorkspace({ onNotify: (m, s) => notices.push([m, s]) });
      document.body.appendChild(fw.el);
      try {
        // Null/invalid file object
        assert.equal(await fw.loadFitsFile(null as unknown as File), false);

        // Empty FITS buffer (0 bytes)
        const emptyFile = {
          name: 'empty.fits',
          size: 0,
          arrayBuffer: async () => new ArrayBuffer(0),
        } as unknown as File;
        assert.equal(await fw.loadFitsFile(emptyFile), false);

        // Truncated data section
        const truncBuf = makeFitsBuffer([
          'SIMPLE  =                    T',
          'BITPIX  =                  -32',
          'NAXIS   =                    2',
          'NAXIS1  =                    4',
          'NAXIS2  =                    4',
        ]);
        const truncFile = {
          name: 'trunc.fits',
          size: truncBuf.byteLength,
          arrayBuffer: async () => truncBuf,
        } as unknown as File;
        assert.equal(await fw.loadFitsFile(truncFile), false);

        // Valid 2x2 FITS with blank OBJECT/BUNIT, NaN, Inf, -Inf, and constant finite value
        const payload = makeFloat32Payload([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 5]);
        const fitsBuf = makeFitsBuffer([
          'SIMPLE  =                    T',
          'BITPIX  =                  -32',
          'NAXIS   =                    2',
          'NAXIS1  =                    2',
          'NAXIS2  =                    2',
          "OBJECT  = '   '",
          "BUNIT   = '   '",
          'CRVAL1  =                  NaN',
          'CDELT1  =                  Inf',
        ], payload);
        const okFile = {
          name: 'edge.fits',
          size: fitsBuf.byteLength,
          arrayBuffer: async () => fitsBuf,
        } as unknown as File;
        assert.equal(await fw.loadFitsFile(okFile), true);

        const metaText = fw.el.querySelector('[data-slot="fits-meta"]')?.textContent ?? '';
        assert.ok(!metaText.includes('NaN'), 'header meta must not contain NaN');
        assert.ok(!metaText.includes('Infinity'), 'header meta must not contain Infinity');

        // vmin == vmax and NaN/Inf bounds must resolve to finite strictly increasing limits
        fw.setVminVmax(5, 5);
        const limEq = fw.getVminVmax();
        assert.ok(limEq && Number.isFinite(limEq[0]) && Number.isFinite(limEq[1]) && limEq[1] > limEq[0]);

        fw.setVminVmax(Number.NaN, Number.POSITIVE_INFINITY);
        const limBad = fw.getVminVmax();
        assert.ok(limBad && Number.isFinite(limBad[0]) && Number.isFinite(limBad[1]) && limBad[1] > limBad[0]);

        // All-NaN FITS map redraws without throwing or leaving NaN slider left positions
        const allNanBuf = makeFitsBuffer([
          'SIMPLE  =                    T',
          'BITPIX  =                  -32',
          'NAXIS   =                    2',
          'NAXIS1  =                    2',
          'NAXIS2  =                    2',
        ], makeFloat32Payload([Number.NaN, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]));
        const allNanFile = {
          name: 'allnan.fits',
          size: allNanBuf.byteLength,
          arrayBuffer: async () => allNanBuf,
        } as unknown as File;
        assert.equal(await fw.loadFitsFile(allNanFile), true);
        const histLo = fw.el.querySelector<HTMLElement>('[data-slot="hist-lo"]');
        const histHi = fw.el.querySelector<HTMLElement>('[data-slot="hist-hi"]');
        assert.ok(!(histLo?.style.left ?? '').includes('NaN'));
        assert.ok(!(histHi?.style.left ?? '').includes('NaN'));
        assert.doesNotThrow(() => fw.redrawCanvas());

        // Extreme finite bounds (-1e308..1e308) do not produce NaN/Infinity in histogram handle drag/keydown or colorbar sliders
        const extremeBuf = makeFitsBuffer([
          'SIMPLE  =                    T',
          'BITPIX  =                  -64',
          'NAXIS   =                    2',
          'NAXIS1  =                    2',
          'NAXIS2  =                    1',
        ], (() => {
          const b = new ArrayBuffer(16);
          const v = new DataView(b);
          v.setFloat64(0, -1e308, false);
          v.setFloat64(8, 1e308, false);
          return new Uint8Array(b);
        })());
        const extremeFile = {
          name: 'extreme.fits',
          size: extremeBuf.byteLength,
          arrayBuffer: async () => extremeBuf,
        } as unknown as File;
        assert.equal(await fw.loadFitsFile(extremeFile), true);
        assert.doesNotThrow(() => fw.redrawCanvas());
        assert.ok(!(histLo?.style.left ?? '').includes('NaN'));
        assert.ok(!(histHi?.style.left ?? '').includes('NaN'));

        // Direct Float64Array([-1e308, 1e308]) map exercises true IEEE-754 span overflow in handle drag/keydown and colorbar sliders
        const fwMapInternal = fw as unknown as {
          setActiveMap: (desc: {
            width: number;
            height: number;
            values: Float64Array;
            yUp: boolean;
            unit: string;
            label: string;
            halfExtentKpc: number;
            redshift: number;
            diverging?: boolean;
          }) => void;
        };
        fwMapInternal.setActiveMap({
          width: 2,
          height: 1,
          values: new Float64Array([-1e308, 1e308]),
          yUp: true,
          unit: 'K',
          label: 'Extreme Float64',
          halfExtentKpc: 10,
          redshift: 0,
          diverging: true,
        });
        fw.applyQuickScale('minmax');
        assert.doesNotThrow(() => fw.redrawCanvas());
        assert.ok(!(histLo?.style.left ?? '').includes('NaN'));
        assert.ok(!(histHi?.style.left ?? '').includes('NaN'));

        // Keyboard ArrowRight on hist-lo and ArrowLeft on hist-hi over [-1e308, 1e308]
        assert.ok(histLo && histHi);
        const beforeArrow = fw.getVminVmax()!;
        assert.equal(beforeArrow[0], -1e308);
        assert.equal(beforeArrow[1], 1e308);
        histLo.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event);
        const afterLoArrow = fw.getVminVmax()!;
        assert.ok(Number.isFinite(afterLoArrow[0]) && afterLoArrow[0] > beforeArrow[0], 'ArrowRight on hist-lo must advance extreme bound');
        assert.ok(afterLoArrow[1] > afterLoArrow[0]);

        histHi.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }) as unknown as Event);
        const afterHiArrow = fw.getVminVmax()!;
        assert.ok(Number.isFinite(afterHiArrow[1]) && afterHiArrow[1] < afterLoArrow[1], 'ArrowLeft on hist-hi must decrease extreme bound');
        assert.ok(afterHiArrow[1] > afterHiArrow[0]);

        // Pointer drag on hist-lo over [-1e308, 1e308]
        const histCanvas = fw.el.querySelector<HTMLCanvasElement>('[data-slot="hist-canvas"]')!;
        histCanvas.getBoundingClientRect = () => ({
          left: 0,
          top: 0,
          right: 200,
          bottom: 40,
          width: 200,
          height: 40,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        histLo.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 1, bubbles: true, cancelable: true }) as unknown as Event);
        histLo.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 1, clientX: 50, bubbles: true }) as unknown as Event);
        histLo.dispatchEvent(new window.PointerEvent('pointerup', { pointerId: 1, bubbles: true }) as unknown as Event);
        const afterDrag = fw.getVminVmax()!;
        assert.ok(Number.isFinite(afterDrag[0]) && Number.isFinite(afterDrag[1]) && afterDrag[1] > afterDrag[0]);
        assert.ok(afterDrag[0] < 0 && afterDrag[0] > -9e307, `expected dragged lo near -5e307, got ${afterDrag[0]}`);
        assert.ok(!(histLo.style.left ?? '').includes('NaN') && !(histHi.style.left ?? '').includes('NaN'));

        // Colorbar vmin/vmax sliders over [-1e308, 1e308]
        const vminSlider = fw.el.querySelector<HTMLInputElement>('[data-slot="vmin-slider"]')!;
        const vmaxSlider = fw.el.querySelector<HTMLInputElement>('[data-slot="vmax-slider"]')!;
        vminSlider.value = '250';
        vminSlider.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        vmaxSlider.value = '750';
        vmaxSlider.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        const afterSliders = fw.getVminVmax()!;
        assert.ok(Number.isFinite(afterSliders[0]) && Number.isFinite(afterSliders[1]) && afterSliders[1] > afterSliders[0]);
        assert.ok(afterSliders[0] < 0 && afterSliders[1] > 0, `expected symmetric slider bounds around 0, got [${afterSliders[0]}, ${afterSliders[1]}]`);
      } finally {
        fw.destroy();
        restoreCanvas();
      }
    });
  });

  it('FitsWorkspace removes canvas pointerleave and document listeners on destroy(), clears timers, and guards stale async responses', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = stubCanvas2d(document);
      const origFetch = globalThis.fetch;
      const origSelectSightline = store.selectSightline.bind(store);
      const origCreateObjectURL = globalThis.URL.createObjectURL;
      const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

      const docAdded: Array<[string, EventListenerOrEventListenerObject]> = [];
      const docRemoved: Array<[string, EventListenerOrEventListenerObject]> = [];
      const origDocAdd = document.addEventListener.bind(document);
      const origDocRemove = document.removeEventListener.bind(document);
      document.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
        docAdded.push([type, fn]);
        origDocAdd(type, fn, opts);
      }) as typeof document.addEventListener;
      document.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
        docRemoved.push([type, fn]);
        origDocRemove(type, fn, opts);
      }) as typeof document.removeEventListener;

      let selectSightlineCalls = 0;
      store.selectSightline = ((...args: Parameters<typeof origSelectSightline>) => {
        selectSightlineCalls += 1;
        return origSelectSightline(...args);
      }) as typeof store.selectSightline;

      const revokedUrls: string[] = [];
      let exportFetchAborted = false;
      const exportDeferred = makeDeferred<Response>();
      const catalogDeferred = makeDeferred<Response>();
      let fetchCountAfterDestroy = 0;
      let isDestroyed = false;

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        if (isDestroyed) fetchCountAfterDestroy += 1;
        const url = String(input);
        if (url.includes('/api/maps/export')) {
          init?.signal?.addEventListener('abort', () => {
            exportFetchAborted = true;
          });
          return exportDeferred.promise;
        }
        if (url.includes('catalog')) {
          return catalogDeferred.promise;
        }
        return makeJsonResponse({});
      }) as typeof fetch;

      globalThis.URL.createObjectURL = () => 'blob:fits-export-test-1';
      globalThis.URL.revokeObjectURL = (u: string) => {
        revokedUrls.push(u);
      };

      const canvasProto = window.HTMLCanvasElement.prototype as unknown as {
        addEventListener: (type: string, fn: unknown, opts?: unknown) => void;
        removeEventListener: (type: string, fn: unknown, opts?: unknown) => void;
      };
      const origProtoAdd = canvasProto.addEventListener;
      const origProtoRemove = canvasProto.removeEventListener;
      const leaveAdded: unknown[] = [];
      const leaveRemoved: unknown[] = [];
      canvasProto.addEventListener = function (type: string, fn: unknown, opts?: unknown) {
        if (type === 'pointerleave') leaveAdded.push(fn);
        return origProtoAdd.call(this, type, fn, opts);
      };
      canvasProto.removeEventListener = function (type: string, fn: unknown, opts?: unknown) {
        if (type === 'pointerleave') leaveRemoved.push(fn);
        return origProtoRemove.call(this, type, fn, opts);
      };

      const fw = new FitsWorkspace();
      document.body.appendChild(fw.el);
      try {
        const fwInternal = fw as unknown as {
          scheduleEstimate: () => void;
          lastRenderBody: Record<string, unknown> | null;
          exportServerMap: () => Promise<void>;
          resolveHostedRayEntry: (obj: typeof store extends { get(): { activeObject: infer O } } ? O : never) => unknown;
          pendingExportUrls: Set<string>;
          exportRevokeTimers: Set<ReturnType<typeof setTimeout>>;
        };

        // Schedule estimate timer, then destroy before 150ms elapses
        fwInternal.scheduleEstimate();

        // Trigger exportServerMap in flight
        fwInternal.lastRenderBody = { field: 'nH', view: 'xy', method: 'column', n_pix: 64 };
        const expPromise = fwInternal.exportServerMap();

        // Start hosted ray lookup before destroy
        fwInternal.resolveHostedRayEntry(store.get().activeObject as never);

        // Track a pending export URL to verify destroy() revokes it
        fwInternal.pendingExportUrls.add('blob:fits-export-test-1');
        fwInternal.exportRevokeTimers.add(setTimeout(() => {}, 60_000));

        isDestroyed = true;
        fw.destroy();
        // Idempotent second destroy()
        assert.doesNotThrow(() => fw.destroy());

        assert.ok(leaveAdded.length >= 2, 'expected FitsWorkspace + inspector pointerleave listeners');
        for (const fn of leaveAdded) {
          assert.ok(leaveRemoved.includes(fn), 'destroy() must remove every canvas pointerleave listener');
        }
        assert.equal(exportFetchAborted, true, 'destroy() must abort in-flight exportServerMap fetch');
        assert.ok(revokedUrls.includes('blob:fits-export-test-1'), 'destroy() must revoke pending export blob URLs');

        // Document cmap listeners removed
        const docCmapTypes = docAdded.map(([t]) => t).filter((t) => t === 'click' || t === 'keydown');
        assert.ok(docCmapTypes.length >= 2);
        for (const [type, fn] of docAdded) {
          if (type === 'click' || type === 'keydown') {
            assert.ok(
              docRemoved.some(([rt, rfn]) => rt === type && rfn === fn),
              `document ${type} listener must be removed on destroy()`,
            );
          }
        }

        // Resolve stale async promises after destroy
        exportDeferred.reject(new DOMException('Aborted', 'AbortError'));
        await expPromise;
        catalogDeferred.resolve(makeJsonResponse({ entries: [{ id: 'stale-ray', b_kpc: 10 }] }));
        await new Promise((r) => setTimeout(r, 180));
        assert.equal(selectSightlineCalls, 0, 'stale hosted catalog response after destroy must not mutate store');
        assert.equal(fetchCountAfterDestroy, 0, 'cleared estimateTimer must not trigger fetch after destroy');
      } finally {
        fw.destroy();
        canvasProto.addEventListener = origProtoAdd;
        canvasProto.removeEventListener = origProtoRemove;
        document.addEventListener = origDocAdd;
        document.removeEventListener = origDocRemove;
        globalThis.fetch = origFetch;
        store.selectSightline = origSelectSightline;
        globalThis.URL.createObjectURL = origCreateObjectURL;
        globalThis.URL.revokeObjectURL = origRevokeObjectURL;
        restoreCanvas();
      }
    });
  });

  it('NotebookConsoleDrawer bounds stored stdout/images/history buffer and strips unsafe entries before history', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let nextPayload: Record<string, unknown> = {};

      globalThis.fetch = (async (input: unknown) => {
        if (String(input).endsWith('/api/notebook/execute')) {
          return makeJsonResponse(nextPayload);
        }
        return makeJsonResponse({}, 503);
      }) as typeof fetch;

      const drawer = new NotebookConsoleDrawer({
        apiBase: 'http://127.0.0.1:8790',
        getContext: () => DEFAULT_CTX,
      });
      document.body.appendChild(drawer.el);
      try {
        const editor = drawer.el.querySelector<HTMLTextAreaElement>('[data-slot="editor"]')!;
        const statusEl = drawer.el.querySelector('[data-slot="output-status"]')!;
        const outputBody = drawer.el.querySelector('[data-slot="output-body"]')!;

        // 1. Unsafe SVG image and >16 PNGs: dropped/capped BEFORE storing in history
        const manyImages = Array.from({ length: 20 }, (_, i) => ({
          mime: 'image/png',
          data_base64: 'iVBORw0KGgo=',
          filename: `../../tmp/fig_${i}.png`,
          bytes: -42,
        }));
        editor.value = 'make_plots()';
        nextPayload = {
          ok: true,
          exit_code: Number.NaN,
          timed_out: false,
          stdout: 'Z'.repeat(300 * 1024),
          stderr: '',
          truncated: false,
          images: [
            {
              mime: 'image/svg+xml',
              data_base64: 'PHN2Zz48L3N2Zz4=',
              filename: 'bad.svg',
              bytes: 12,
            },
            ...manyImages,
          ],
          elapsed_ms: Number.NaN,
          python_version: '3.12',
          security_mode: 'loopback-local-redacted',
        };
        await drawer.executeCurrentCell();
        assert.match(statusEl.textContent ?? '', /16 PNG/);
        assert.match(statusEl.textContent ?? '', /Truncated 256 KB/);
        assert.match(statusEl.textContent ?? '', /0 ms/);
        assert.ok(!(statusEl.textContent ?? '').includes('NaN'));
        assert.equal(outputBody.querySelectorAll('img.nb-plot-img').length, 16);
        const firstLink = outputBody.querySelector<HTMLAnchorElement>('a[download]');
        assert.equal(firstLink?.getAttribute('download'), 'fig_0.png');
        assert.match(outputBody.textContent ?? '', /\(0\.0 KB\)/);

        // Internal history entry must hold capped stdout, not raw 300 KB
        const hist = (drawer as unknown as { history: Array<{ result: { stdout: string; images: unknown[] } }> }).history;
        assert.ok(hist[0].result.stdout.length < 270 * 1024);
        assert.equal(hist[0].result.images.length, 16);

        // 2. Cumulative history buffer cap (~2 MB) evicts oldest cells when exceeded
        nextPayload = {
          ok: true,
          exit_code: 0,
          timed_out: false,
          stdout: 'B'.repeat(250 * 1024),
          stderr: '',
          truncated: false,
          images: [],
          elapsed_ms: 1,
          python_version: '3.12',
          security_mode: 'loopback-local-redacted',
        };
        for (let i = 0; i < 10; i += 1) {
          editor.value = `cell_${i}()`;
          await drawer.executeCurrentCell();
        }
        assert.ok(hist.length < 11, 'oldest history entries must be evicted once buffer cap is exceeded');
        assert.ok(hist.length >= 1, 'newest entry must always be retained');

        // 3. Only unsafe image in a cell -> history entry must NOT display PNG badge or false 256 KB truncation
        editor.value = 'only_unsafe_svg()';
        nextPayload = {
          ok: true,
          exit_code: 0,
          timed_out: false,
          stdout: 'ok',
          stderr: '',
          truncated: false,
          images: [{ mime: 'image/svg+xml', data_base64: 'PHN2Zz48L3N2Zz4=', filename: 'x.svg', bytes: 10 }],
          elapsed_ms: 2,
          python_version: '3.12',
          security_mode: 'loopback-local-redacted',
        };
        await drawer.executeCurrentCell();
        const newestHistBtn = drawer.el.querySelector('.nb-history-item');
        assert.equal(newestHistBtn?.querySelector('.nb-hist-png'), null);
        assert.equal(hist[0].result.images.length, 0);
        assert.ok(!(statusEl.textContent ?? '').includes('Truncated 256 KB'));
        assert.match(statusEl.textContent ?? '', /Plots filtered/);

        // 4. Cumulative per-result image base64 cap bounds 16 x 3 MB payload instead of holding ~48-64 MB
        const bigB64 = 'A'.repeat(3 * 1024 * 1024);
        editor.value = 'huge_plots()';
        nextPayload = {
          ok: true,
          exit_code: 0,
          timed_out: false,
          stdout: 'ok',
          stderr: '',
          truncated: false,
          images: Array.from({ length: 4 }, (_, i) => ({
            mime: 'image/png',
            data_base64: bigB64,
            filename: `big_${i}.png`,
            bytes: bigB64.length,
          })),
          elapsed_ms: 3,
          python_version: '3.12',
          security_mode: 'loopback-local-redacted',
        };
        await drawer.executeCurrentCell();
        assert.equal(hist[0].result.images.length, 1);
        assert.match(statusEl.textContent ?? '', /Plots filtered/);
      } finally {
        drawer.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('NotebookConsoleDrawer escapes dynamic XSS payloads, validates snippets/context, delegates history clicks, and handles destroy/Escape safely', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const openTag = '<' + 'scr' + 'ipt>';
      const closeTag = '</' + 'scr' + 'ipt>';
      const xssProbe = `${openTag}void(0)${closeTag}`;

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.endsWith('/api/notebook/snippets')) {
          return makeJsonResponse({
            snippets: [
              null,
              { id: 'bad' },
              {
                id: 'safe-1',
                title: `Title ${xssProbe}`,
                category: `Cat ${xssProbe}`,
                description: `Desc ${xssProbe}`,
                produces_plot: false,
                code: 'print("hi")',
              },
            ],
          });
        }
        if (url.endsWith('/api/notebook/status')) {
          return makeJsonResponse({
            execution_enabled: true,
            python_available: true,
            python_version: '3.12',
            security_badge: `Badge ${xssProbe}`,
            sdk_version: '1.0',
            timeout_secs: -5,
          });
        }
        if (url.endsWith('/api/notebook/execute')) {
          return makeJsonResponse({
            ok: true,
            exit_code: 0,
            timed_out: false,
            stdout: xssProbe,
            stderr: '',
            truncated: false,
            images: [],
            elapsed_ms: 1,
            python_version: '3.12',
            security_mode: 'loopback-local-redacted',
          });
        }
        return makeJsonResponse({}, 404);
      }) as typeof fetch;

      let closeCount = 0;
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();

      const drawer = new NotebookConsoleDrawer({
        apiBase: 'http://127.0.0.1:8790',
        getContext: () => ({}) as NotebookStudioContext,
        onClose: () => {
          closeCount += 1;
        },
      });
      document.body.appendChild(drawer.el);
      try {
        drawer.open();
        await new Promise((r) => setTimeout(r, 25));

        assert.equal(drawer.el.querySelector('scr' + 'ipt'), null);
        assert.match(drawer.el.querySelector('[data-slot="security-badge"]')?.textContent ?? '', /Badge/);
        assert.equal(drawer.el.querySelectorAll('.nb-snippet-chip').length, 1);

        // Insert Context with empty object emits valid Python string literals, never `undefined`
        const editor = drawer.el.querySelector<HTMLTextAreaElement>('[data-slot="editor"]')!;
        editor.value = '';
        drawer.el.querySelector<HTMLButtonElement>('[data-action="insert-ctx"]')?.click();
        assert.match(editor.value, /object_id = ""/);
        assert.ok(!editor.value.includes('undefined'));

        // Run cell and verify delegated history click reloads code
        editor.value = 'print("cell-a")';
        await drawer.executeCurrentCell();
        editor.value = 'print("cell-b")';
        await drawer.executeCurrentCell();
        const histItems = drawer.el.querySelectorAll<HTMLButtonElement>('.nb-history-item');
        assert.equal(histItems.length, 2);
        histItems[1].click();
        assert.equal(editor.value, 'print("cell-a")');

        // Composing Escape must NOT close drawer
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }),
        );
        assert.equal(drawer.isOpen(), true);

        // destroy() while open must NOT call onClose or steal focus
        const insideFocus = document.createElement('button');
        document.body.appendChild(insideFocus);
        insideFocus.focus();
        drawer.destroy();
        assert.equal(closeCount, 0, 'destroy() must not invoke onClose');
        assert.equal(document.activeElement, insideFocus, 'destroy() must not steal focus back to opener');
      } finally {
        drawer.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('NotebookConsoleDrawer does not leave Run locked when getContext throws and only calls getContext once per execution', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let getContextCalls = 0;
      let shouldThrow = true;
      globalThis.fetch = (async () =>
        makeJsonResponse({
          ok: true,
          exit_code: 0,
          timed_out: false,
          stdout: 'ok',
          stderr: '',
          truncated: false,
          images: [],
          elapsed_ms: 1,
          python_version: '3.12',
          security_mode: 'loopback-local-redacted',
        })) as typeof fetch;
      const drawer = new NotebookConsoleDrawer({
        apiBase: 'http://127.0.0.1:8790',
        getContext: () => {
          getContextCalls += 1;
          if (shouldThrow || getContextCalls > 2) throw new Error('context boom');
          return DEFAULT_CTX;
        },
      });
      document.body.appendChild(drawer.el);
      try {
        const editor = drawer.el.querySelector<HTMLTextAreaElement>('[data-slot="editor"]')!;
        const runBtn = drawer.el.querySelector<HTMLButtonElement>('[data-action="run-cell"]')!;
        editor.value = 'print(1)';
        await assert.rejects(() => drawer.executeCurrentCell(), /context boom/);
        assert.equal(runBtn.disabled, false);
        assert.equal(runBtn.textContent, 'Run Cell (Shift+Enter)');

        shouldThrow = false;
        getContextCalls = 0;
        await drawer.executeCurrentCell();
        assert.equal(getContextCalls, 1, 'executeCurrentCell must reuse ctx instead of calling getContext() twice');
        assert.equal(runBtn.disabled, false);
      } finally {
        drawer.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
