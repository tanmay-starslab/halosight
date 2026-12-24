import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { MapPanel, type MapPanelUpdate } from '../MapPanel';

const BASE_UPDATE: MapPanelUpdate = {
  objectId: 'obj-1',
  scale: 'CGM',
  gas: 'demo',
  lastSource: 'demo',
  theme: 'dark',
  model: 'c23-fg20',
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeRecordingCanvas(): { ctx: CanvasRenderingContext2D; texts: string[] } {
  const texts: string[] = [];
  const target: Record<string, unknown> = {
    fillStyle: '#000',
    strokeStyle: '#000',
    font: '11px monospace',
    textAlign: 'left',
    textBaseline: 'top',
  };
  const ctx = new Proxy(target, {
    get(t, key: string) {
      if (key in t) return t[key];
      if (key === 'fillText') return (s: string) => texts.push(s);
      if (key === 'measureText') return (s: string) => ({ width: s.length * 6 });
      if (key === 'createImageData' || key === 'getImageData') {
        return (_x: number, _y: number, w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
        });
      }
      return () => undefined;
    },
    set(t, key: string, v) {
      t[key] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, texts };
}

describe('MapPanel hardening', () => {
  it('handles null, empty, truncated, oversized, and all-NaN map payloads without crashing', async () => {
    const origFetch = globalThis.fetch;
    try {
      await withDom(async ({ document }) => {
        const panel = new MapPanel();
        document.body.appendChild(panel.el);
        try {
          const p = panel as unknown as {
            rasterize: (m: unknown) => HTMLCanvasElement | null;
            range: (m: unknown) => [number, number];
            data: unknown;
            image: HTMLCanvasElement | null;
            error: string | null;
            drawToContext: (ctx: CanvasRenderingContext2D, w: number, h: number, theme?: 'light' | 'dark') => void;
          };

          // rasterize guards
          assert.equal(p.rasterize(null), null);
          assert.equal(p.rasterize(undefined), null);
          assert.equal(p.rasterize({ width: 0, height: 0, values: [] }), null);
          assert.equal(p.rasterize({ width: -4, height: 4, values: Array.from({ length: 16 }, () => 1) }), null);
          assert.equal(p.rasterize({ width: 2.5, height: 2, values: Array.from({ length: 6 }, () => 1) }), null);
          assert.equal(p.rasterize({ width: 5000, height: 5000, values: [] }), null);
          assert.equal(p.rasterize({ width: 4, height: 4, values: null }), null);
          assert.equal(p.rasterize({ width: 4, height: 4, values: [1, 2] }), null);
          assert.equal(p.rasterize({ width: 2, height: 2, values: [Number.NaN, null, Number.POSITIVE_INFINITY, undefined] }), null);

          // valid map rasterizes cleanly
          const ok = p.rasterize({
            width: 2,
            height: 2,
            p5: 1,
            p99: 4,
            values: [1, 2, 3, 4],
          });
          assert.ok(ok, 'expected valid 2x2 map to rasterize');

          // range guards: null, NaN/Inf, vmin == vmax, vmin > vmax, huge equal float, MAX_VALUE
          assert.deepEqual(p.range(null), [0, 1]);
          assert.deepEqual(p.range({ p5: Number.NaN, p99: Number.POSITIVE_INFINITY }), [0, 1]);
          assert.deepEqual(p.range({ p5: 5, p99: 5 }), [4, 6]);
          assert.deepEqual(p.range({ p5: 10, p99: 5 }), [9, 11]);
          const bigEq = p.range({ p5: 1e20, p99: 1e20 });
          assert.ok(Number.isFinite(bigEq[0]) && Number.isFinite(bigEq[1]) && bigEq[1] > bigEq[0]);
          const maxEq = p.range({ p5: Number.MAX_VALUE, p99: Number.MAX_VALUE });
          assert.ok(Number.isFinite(maxEq[0]) && Number.isFinite(maxEq[1]) && maxEq[1] > maxEq[0]);

          // drawToContext tolerates missing unit, non-finite extent, and non-string snapshot_name
          const rec = makeRecordingCanvas();
          p.data = {
            p5: 0,
            p99: 0,
            half_extent_kpc: Number.POSITIVE_INFINITY,
            snapshot_name: 123,
            unit: undefined,
            width: 2,
            height: 2,
          };
          p.image = ok;
          p.drawToContext(rec.ctx, 320, 240, 'dark');
          assert.ok(rec.texts.includes('— kpc'), 'non-finite extent renders dash');
          assert.ok(!rec.texts.some((t) => /\b(NaN|Infinity|undefined|null)\b/.test(t)));

          // Non-finite export dimensions draw nothing
          const emptyRec = makeRecordingCanvas();
          panel.renderExportToCanvas(emptyRec.ctx, Number.NaN, 240, 'dark');
          panel.renderExportToCanvas(emptyRec.ctx, 320, Number.NEGATIVE_INFINITY, 'dark');
          assert.equal(emptyRec.texts.length, 0);

          // Server returning null payload surfaces 'Empty map' instead of throwing
          globalThis.fetch = async () => makeJsonResponse(null, 200);
          panel.update(BASE_UPDATE);
          panel.setVisible(true);
          await new Promise((r) => setTimeout(r, 20));
          assert.equal(p.error, 'Empty map');
          assert.equal(p.data, null);
          assert.equal(p.image, null);
        } finally {
          panel.destroy();
        }
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('drops stale out-of-order async responses and aborts on hide or destroy', async () => {
    const origFetch = globalThis.fetch;
    const calls: Array<{ req: ReturnType<typeof deferred<Response>>; signal?: AbortSignal | null }> = [];
    globalThis.fetch = ((_url: RequestInfo | URL, init?: RequestInit) => {
      const req = deferred<Response>();
      calls.push({ req, signal: init?.signal });
      return req.promise;
    }) as typeof fetch;

    try {
      await withDom(async ({ document }) => {
        const panel = new MapPanel();
        document.body.appendChild(panel.el);
        const p = panel as unknown as { data: { snapshot_name?: string } | null; error: string | null };

        try {
          // Request 1 starts
          panel.update({ ...BASE_UPDATE, objectId: 'obj-1' });
          panel.setVisible(true);
          assert.equal(calls.length, 1);
          assert.equal(panel.el.classList.contains('is-loading'), true);

          // Request 2 supersedes Request 1
          panel.update({ ...BASE_UPDATE, objectId: 'obj-2' });
          assert.equal(calls.length, 2);
          assert.equal(calls[0].signal?.aborted, true, 'first request must be aborted');

          // Request 2 resolves first
          calls[1].req.resolve(
            makeJsonResponse({
              snapshot_name: 'snap-2',
              field: 'nH',
              unit: 'cm^-2',
              log: true,
              width: 2,
              height: 2,
              half_extent_kpc: 50,
              p5: 18,
              p99: 21,
              values: [18, 19, 20, 21],
            }),
          );
          await new Promise((r) => setTimeout(r, 20));
          assert.equal(p.data?.snapshot_name, 'snap-2');
          assert.equal(panel.el.classList.contains('is-loading'), false);

          // Stale Request 1 resolves late (even ignoring abort) and must NOT overwrite snap-2
          calls[0].req.resolve(
            makeJsonResponse({
              snapshot_name: 'snap-1-stale',
              field: 'nH',
              unit: 'cm^-2',
              log: true,
              width: 2,
              height: 2,
              half_extent_kpc: 50,
              p5: 18,
              p99: 21,
              values: [18, 19, 20, 21],
            }),
          );
          await new Promise((r) => setTimeout(r, 20));
          assert.equal(p.data?.snapshot_name, 'snap-2');

          // Request 3 aborted when hidden
          panel.update({ ...BASE_UPDATE, objectId: 'obj-3' });
          assert.equal(calls.length, 3);
          assert.equal(panel.el.classList.contains('is-loading'), true);
          panel.setVisible(false);
          assert.equal(calls[2].signal?.aborted, true, 'hiding mid-fetch must abort');
          assert.equal(panel.el.classList.contains('is-loading'), false);

          // Showing again retries the aborted fetch, then destroy aborts it
          panel.setVisible(true);
          assert.equal(calls.length, 4);
          panel.destroy();
          assert.equal(calls[3].signal?.aborted, true, 'destroy must abort in-flight request');
          calls[3].req.resolve(
            makeJsonResponse({
              snapshot_name: 'snap-after-destroy',
              field: 'nH',
              unit: 'cm^-2',
              log: true,
              width: 2,
              height: 2,
              half_extent_kpc: 50,
              p5: 18,
              p99: 21,
              values: [18, 19, 20, 21],
            }),
          );
          await new Promise((r) => setTimeout(r, 20));
          assert.equal(p.data, null);
        } finally {
          panel.destroy();
        }
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('keeps HTTP status text on non-JSON error responses and removes control listeners on destroy', async () => {
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response('Bad Gateway', {
        status: 502,
        headers: { 'Content-Type': 'text/plain' },
      });
    }) as typeof fetch;

    try {
      await withDom(async ({ document, window }) => {
        const panel = new MapPanel();
        document.body.appendChild(panel.el);
        const p = panel as unknown as { error: string | null };

        // Width slider ignores non-numeric values and renders sub element safely
        const widthInput = panel.el.querySelector<HTMLInputElement>('[data-map="width"]')!;
        const widthLabel = panel.el.querySelector<HTMLElement>('[data-map="width-val"]')!;
        Object.defineProperty(widthInput, 'value', {
          configurable: true,
          get: () => 'not-a-number',
        });
        widthInput.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.equal(widthLabel.textContent, '2.00 Rvir');
        assert.equal(widthLabel.querySelector('sub')?.textContent, 'vir');

        // Zero / negative width values are ignored without rendering 0.00 Rvir or NaN
        Object.defineProperty(widthInput, 'value', {
          configurable: true,
          get: () => '0',
        });
        widthInput.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.equal(widthLabel.textContent, '2.00 Rvir');

        panel.update(BASE_UPDATE);
        panel.setVisible(true);
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(p.error, 'HTTP 502');
        assert.equal(fetchCalls, 1);

        // Destroy detaches all control listeners so later events do not trigger fetches or mutations
        panel.destroy();
        panel.destroy();
        const methodSel = panel.el.querySelector<HTMLSelectElement>('[data-map="method"]')!;
        methodSel.value = 'slice';
        methodSel.dispatchEvent(new window.Event('change') as unknown as Event);
        widthInput.dispatchEvent(new window.Event('change') as unknown as Event);
        const fitsBtn = panel.el.querySelector<HTMLButtonElement>('[data-map="fits"]')!;
        fitsBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(fetchCalls, 1, 'no requests may fire after destroy');
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('revokes blob URL immediately without scheduling a timer if destroyed synchronously during downloadFits click', async () => {
    const origFetch = globalThis.fetch;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    let revokedCount = 0;
    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      })) as typeof fetch;
    URL.createObjectURL = (() => 'blob:mock-fits') as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {
      revokedCount += 1;
    }) as typeof URL.revokeObjectURL;

    try {
      await withDom(async ({ document }) => {
        const panel = new MapPanel();
        document.body.appendChild(panel.el);
        const origCreateElement = document.createElement.bind(document);
        document.createElement = ((tag: string) => {
          const el = origCreateElement(tag);
          if (tag === 'a') {
            el.click = () => {
              panel.destroy();
            };
          }
          return el;
        }) as typeof document.createElement;

        const p = panel as unknown as {
          downloadFits: () => Promise<void>;
          revokeTimers: Map<number, string>;
          data: unknown;
        };
        p.data = {};
        await p.downloadFits();
        assert.equal(p.revokeTimers.size, 0, 'no revoke timer should be scheduled after synchronous destroy');
        assert.equal(revokedCount, 1, 'blob URL should be revoked immediately');
      });
    } finally {
      globalThis.fetch = origFetch;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
