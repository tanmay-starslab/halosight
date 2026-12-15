/**
 * Behavioural replacement for the pointer-coalescing greps of canvasPerfBatch12 (SpectraPane,
 * AnalysisView, VoigtLabModal, ScalingExplorerModal): mount each component in happy-dom, fire a
 * burst of pointer and mouse moves at every canvas, and count requestAnimationFrame requests.
 * Coalescing means the burst costs at least one frame request (the hover is drawn) and at most one
 * per canvas (not one per event).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { AnalysisView } from '../AnalysisView';
import { ScalingExplorerModal } from '../ScalingExplorerModal';
import { SpectraPane } from '../SpectraPane';
import { VoigtLabModal } from '../VoigtLabModal';

const EVENTS_PER_CANVAS = 20;

async function rafRequestsForBurst(mount: () => void): Promise<{ canvases: number; events: number; raf: number }> {
  let result = { canvases: 0, events: 0, raf: 0 };
  await withDom(async ({ window, document }) => {
    const g = globalThis as Record<string, unknown>;
    const realRaf = g.requestAnimationFrame as (cb: FrameRequestCallback) => number;
    const realFetch = g.fetch;
    let raf = 0;
    g.requestAnimationFrame = (cb: FrameRequestCallback) => {
      raf += 1;
      return realRaf(cb);
    };
    g.fetch = async () => new Response('{}', { status: 404 });
    try {
      mount();
      await new Promise((r) => setTimeout(r, 30)); // let mount-time frames settle
      const canvases = [...document.querySelectorAll('canvas')];
      raf = 0;
      for (const c of canvases) {
        for (let i = 0; i < EVENTS_PER_CANVAS; i++) {
          for (const type of ['pointermove', 'mousemove']) {
            c.dispatchEvent(new window.MouseEvent(type, { clientX: 10 + i, clientY: 10, bubbles: true }) as unknown as Event);
          }
        }
      }
      result = { canvases: canvases.length, events: canvases.length * EVENTS_PER_CANVAS * 2, raf };
    } finally {
      g.requestAnimationFrame = realRaf;
      g.fetch = realFetch;
    }
  });
  return result;
}

describe('canvasPerfBatch12 pointer moves are coalesced into animation frames (mounted)', () => {
  const cases: Array<[string, () => void]> = [
    ['SpectraPane', () => { document.body.appendChild(new SpectraPane().el); }],
    ['AnalysisView', () => { document.body.appendChild(new AnalysisView({} as never).el); }],
    ['VoigtLabModal', () => { const m = new VoigtLabModal(); document.body.appendChild(m.el); m.open(); }],
    ['ScalingExplorerModal', () => { const m = new ScalingExplorerModal(); document.body.appendChild(m.el); m.open(); }],
  ];
  for (const [name, mount] of cases) {
    it(`${name} draws the hover in at most one frame request per canvas for a burst of moves`, async () => {
      const r = await rafRequestsForBurst(mount);
      assert.ok(r.canvases > 0, `${name} mounted no canvas`);
      assert.ok(r.raf >= 1, `${name}: ${r.events} moves requested no frame, so the hover is not drawn through the scheduler`);
      assert.ok(r.raf <= r.canvases, `${name}: ${r.events} moves requested ${r.raf} frames for ${r.canvases} canvases, so they are not coalesced`);
    });
  }
});
