/**
 * Mounted replacement for Finding 6 of chartAxesPublicationExport: MapPanel.renderExportToCanvas draws
 * straight into the export context and fills an opaque, theme-appropriate background first. A recording
 * 2D context stands in for pixels, so the assertion is on the drawing calls, not on rasterised output.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { MapPanel } from '../MapPanel';

function recordingContext(): { ctx: CanvasRenderingContext2D; fills: Array<{ style: unknown; rect: number[] }>; calls: string[] } {
  const fills: Array<{ style: unknown; rect: number[] }> = [];
  const calls: string[] = [];
  const target: Record<string, unknown> = { fillStyle: '#000000', strokeStyle: '#000000', globalAlpha: 1, lineWidth: 1, font: '12px sans-serif' };
  const ctx = new Proxy(target, {
    get(t, key: string) {
      if (key in t) return t[key];
      if (key === 'measureText') return (s: string) => ({ width: s.length * 7 });
      if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop() {} });
      if (key === 'getImageData' || key === 'createImageData') return (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
      return (...a: number[]) => {
        calls.push(key);
        if (key === 'fillRect') fills.push({ style: t.fillStyle, rect: a });
      };
    },
    set(t, key: string, v) {
      t[key] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, fills, calls };
}

describe('MapPanel.renderExportToCanvas (chart export Finding 6)', () => {
  for (const [theme, bg] of [['light', '#ffffff'], ['dark', '#090a0e']] as const) {
    it(`fills the full export canvas with the opaque ${theme} background before drawing`, async () => {
      await withDom(() => {
        const panel = new MapPanel();
        try {
          const rec = recordingContext();
          panel.renderExportToCanvas(rec.ctx, 640, 480, theme);
          const first = rec.fills[0];
          assert.ok(first, 'export must paint a background rectangle');
          assert.equal(String(first.style).toLowerCase(), bg);
          assert.deepEqual(first.rect.slice(0, 4), [0, 0, 640, 480], 'background must cover the whole canvas');
          assert.ok(rec.calls.length > 1, 'map must be drawn into the same context');
        } finally {
          panel.destroy();
        }
      });
    });
  }

  it('draws nothing for an empty export size', async () => {
    await withDom(() => {
      const panel = new MapPanel();
      try {
        const rec = recordingContext();
        panel.renderExportToCanvas(rec.ctx, 0, 480, 'dark');
        assert.equal(rec.calls.length, 0);
      } finally {
        panel.destroy();
      }
    });
  });
});
