/** A saved figure never holds the stand-in shape the 3D frame starts on. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { Viewport3D } from '../Viewport3D';

type Inner = {
  iframe: unknown;
  iframeReady: boolean;
  lodStage: string | null;
  postRaw: (m: { type: string; requestId?: string }) => void;
  pendingCaptures: Map<string, { resolve: (v: string | null) => void; timer: number }>;
};

describe('3D capture', () => {
  it('waits for the first real level and gives no picture without one', async () => {
    await withDom(async ({ document }) => {
      const vp = new Viewport3D();
      document.body.appendChild(vp.el);
      const inner = vp as unknown as Inner;
      const iframe = inner.iframe;
      let asked = 0;
      try {
        inner.iframe = { contentWindow: {} };
        inner.postRaw = (m) => {
          if (m.type !== 'cgs:capture-frame') return;
          asked += 1;
          const p = inner.pendingCaptures.get(m.requestId!)!;
          clearTimeout(p.timer);
          inner.pendingCaptures.delete(m.requestId!);
          p.resolve('data:real');
        };
        inner.iframeReady = true;
        inner.lodStage = 'instant_prior';
        assert.equal(await vp.captureFrameDataUrl(250), null);
        assert.equal(asked, 0, 'the frame is not even asked');

        const later = vp.captureFrameDataUrl(2000);
        inner.lodStage = 'preview_64';
        assert.equal(await later, 'data:real');

        inner.lodStage = null;
        assert.equal(await vp.captureFrameDataUrl(250), 'data:real', 'a viewer without levels is real once ready');
        inner.iframeReady = false;
        assert.equal(await vp.captureFrameDataUrl(250), null);
      } finally {
        inner.iframe = iframe;
        vp.dispose();
      }
    });
  });
});
