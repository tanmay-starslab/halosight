import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import type { CosmicObject } from '../../types';
import { Viewport3D } from '../Viewport3D';

const settle = (ms = 90) => new Promise((r) => setTimeout(r, ms));

function hosted(base: CosmicObject, id: string): CosmicObject {
  const viz = `https://example.test/${id}/viz/`;
  return { ...base, id, name: `Halo ${id}`, vizBaseUrl: viz, vizManifestUrl: `${viz}manifest_v2.json` };
}

/** A mounted 3D view on object "a", its frame reporting ready. */
async function withView(run: (vp: Viewport3D, ctx: { window: Window; ready: () => void; b: CosmicObject }) => Promise<void>): Promise<void> {
  await withDom(async ({ window, document }) => {
    const before = store.get().activeObject;
    store.patch({ activeObject: hosted(before, 'a') });
    const vp = new Viewport3D({});
    document.body.appendChild(vp.el);
    const win = window as unknown as Window;
    const ready = () => {
      const frame = vp.el.querySelector('iframe')!;
      // happy-dom gives a frame no window of its own
      if (!frame.contentWindow) Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage() {} } });
      const loadId = Number(new URL(frame.src, 'http://localhost').searchParams.get('load_id'));
      win.dispatchEvent(
        new (window as unknown as { MessageEvent: typeof MessageEvent }).MessageEvent('message', {
          data: { type: 'cgs-unified3d-ready', webgl2: true, hasVolumeData: true, loadId },
          origin: win.location.origin,
          source: frame.contentWindow,
        }),
      );
    };
    try {
      ready();
      await run(vp, { window: win, ready, b: hosted(before, 'b') });
    } finally {
      vp.dispose();
      store.patch({ activeObject: before });
    }
  });
}

describe('3D view: the picture always belongs to the name beside it', () => {
  it('puts the frame in anew for another object, so the browser history gets no entry', async () => {
    await withView(async (vp, { b }) => {
      const frame = vp.el.querySelector('iframe')!;
      const after = frame.nextSibling;
      const steps: string[] = [];
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(frame), 'src')!.set!;
      const get = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(frame), 'src')!.get!;
      Object.defineProperty(frame, 'src', {
        configurable: true,
        get: () => get.call(frame),
        set: (v: string) => {
          steps.push(frame.isConnected ? 'navigated while mounted' : 'navigated while detached');
          set.call(frame, v);
        },
      });
      store.patch({ activeObject: b });
      await settle();
      assert.deepEqual(steps, ['navigated while detached']);
      assert.equal(frame.isConnected, true);
      assert.equal(frame.nextSibling, after, 'same place in the stack');
      assert.equal(new URL(frame.src, 'http://localhost').searchParams.get('object_id'), 'b');
    });
  });

  it('hides the old object while a new one loads and shows the frame once it is ready', async () => {
    await withView(async (vp, { ready, b }) => {
      const frame = vp.el.querySelector('iframe')!;
      store.patch({ activeObject: b });
      assert.equal(frame.style.opacity, '0');
      assert.ok(!vp.el.querySelector<HTMLElement>('.v3d-stale-frame:not([hidden])'));
      assert.match(vp.el.querySelector('[data-slot="v3d-loading-text"]')?.textContent ?? '', /Loading Halo b/);
      await settle();
      ready();
      assert.equal(frame.style.opacity, '1');
    });
  });

  it('says so when the frame did not load, and loads it on Try Again and when the network is back', async () => {
    await withView(async (vp, { window, b }) => {
      const frame = vp.el.querySelector('iframe')!;
      store.patch({ activeObject: b });
      await settle();
      const fail = () => {
        // what the browser's own error page looks like from outside
        Object.defineProperty(frame, 'contentDocument', { configurable: true, value: null });
        frame.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('load'));
      };
      const loadId = () => new URL(frame.src, 'http://localhost').searchParams.get('load_id');
      fail();
      assert.equal(vp.getEmptyState(), 'no-server');
      assert.equal(frame.style.opacity, '0', "the browser's error page is not shown behind the message");
      assert.equal(vp.el.querySelector<HTMLElement>('[data-v3d-loading-chip]')?.hidden, true);

      let last = loadId();
      vp.el.querySelector<HTMLButtonElement>('[data-action="empty-retry"]')!.click();
      assert.equal(frame.style.opacity, '0');
      await settle();
      assert.equal(vp.getEmptyState(), null);
      assert.notEqual(loadId(), last);

      fail();
      last = loadId();
      window.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('online'));
      await settle();
      assert.notEqual(loadId(), last);
    });
  });
});
