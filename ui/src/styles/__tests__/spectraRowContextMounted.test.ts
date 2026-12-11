/**
 * Mounted replacement for the SpectraPane source greps in spectraMobileAndSliders1742: the real pane
 * is mounted in happy-dom with the stylesheets that style it, and the row wrapping and the 24px
 * slider target are checked on computed styles.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { SpectraPane } from '../../components/SpectraPane';
import { Observatory2DInspector, type Map2DDescriptor } from '../../components/Observatory2DInspector';
import { withDom } from '../../test/domHarness';

// studio.css is left out on purpose so the obs-redshift rule alone decides the height.
const CSS = ['src/styles/spectra-observatory.css', 'src/styles/obs-detectability-controls.css'];

describe('SpectraPane mounted: row context wrapping and slider targets (#1742)', () => {
  it('keeps the context controls in a wrapping row and the redshift range at least 24px tall', async () => {
    await withDom(async ({ document }) => {
      for (const rel of CSS) {
        const style = document.createElement('style');
        style.textContent = readFileSync(resolve(process.cwd(), rel), 'utf8');
        document.head.appendChild(style);
      }
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      try {
        const row = pane.el.querySelector<HTMLElement>('.spectra-row-context');
        assert.ok(row, 'spectra-row-context must render');
        for (const sel of ['[data-action="toggle-controls"]', '[data-spectra-compare-pin]', '[data-spectra-copy-latex]', '[data-action="cast-now"]']) {
          assert.ok(row.querySelector(sel), `${sel} must live inside .spectra-row-context`);
        }
        const cs = getComputedStyle(row);
        assert.equal(cs.flexWrap, 'wrap');
        assert.equal(cs.overflowX, 'visible');

        const range = pane.el.querySelector<HTMLElement>('input.studio-range.obs-redshift-range');
        assert.ok(range, 'redshift range must render with studio-range obs-redshift-range');
        const rs = getComputedStyle(range);
        assert.ok(parseFloat(rs.minHeight) >= 24, `redshift range min-height ${rs.minHeight}`);
        assert.ok(parseFloat(rs.height) >= 24, `redshift range height ${rs.height}`);
      } finally {
        pane.destroy();
      }
    });
  });

  it('keeps the 2D Maps .obs2d-slider and the studio range at least 24px tall at every responsive breakpoint', async () => {
    const map: Map2DDescriptor = {
      values: new Float32Array(32 * 32).fill(1), width: 32, height: 32, label: 'HI Column', unit: 'cm^-2',
      halfExtentKpc: 50, redshift: 0.05, distanceMpc: 200, yUp: false,
    };
    for (const width of [1440, 1000, 900, 500]) {
      await withDom(({ document }) => {
        for (const rel of ['src/styles/observatory-2d-inspector.css', 'src/styles/studio.css']) {
          const style = document.createElement('style');
          style.textContent = readFileSync(resolve(process.cwd(), rel), 'utf8');
          document.head.appendChild(style);
        }
        const insp = new Observatory2DInspector({ scopeId: 'slider-1742', getActiveMap: () => map, onRedraw: () => {}, isHostOpen: () => true });
        document.body.append(insp.toolbarEl, insp.drawerEl);
        for (const sel of ['[data-obs2d-contrast]', '[data-obs2d-bias]']) {
          const slider = document.querySelector<HTMLElement>(`.obs2d-slider${sel}`);
          assert.ok(slider, `${sel} must render as .obs2d-slider`);
          const cs = getComputedStyle(slider);
          assert.ok(parseFloat(cs.minHeight) >= 24, `${sel} min-height ${cs.minHeight} at ${width}px`);
          assert.ok(parseFloat(cs.height) >= 24, `${sel} height ${cs.height} at ${width}px`);
          assert.equal(cs.backgroundColor === 'transparent' || cs.background.includes('transparent'), true, `${sel} background at ${width}px`);
        }
        const studio = document.createElement('input');
        studio.type = 'range';
        studio.className = 'studio-range';
        document.body.appendChild(studio);
        const ss = getComputedStyle(studio);
        assert.ok(parseFloat(ss.minHeight) >= 24 && parseFloat(ss.height) >= 24, `studio-range ${ss.height} at ${width}px`);
      }, { width });
    }
  });

  it('unwraps the context-left group into the wrapping row on <=640px phones and wraps both sides on desktop', async () => {
    for (const [width, left] of [[390, 'contents'], [1440, 'flex']] as const) {
      await withDom(async ({ document }) => {
        for (const rel of CSS) {
          const style = document.createElement('style');
          style.textContent = readFileSync(resolve(process.cwd(), rel), 'utf8');
          document.head.appendChild(style);
        }
        const pane = new SpectraPane({ deferInitialCast: true });
        document.body.appendChild(pane.el);
        try {
          const l = pane.el.querySelector<HTMLElement>('.spectra-context-left')!;
          const r = pane.el.querySelector<HTMLElement>('.spectra-context-right')!;
          if (left === 'contents') assert.equal(getComputedStyle(l).display, 'contents', `.spectra-context-left display at ${width}px`);
          else assert.notEqual(getComputedStyle(l).display, 'contents', `.spectra-context-left must stay a box at ${width}px`);
          if (width > 640) {
            assert.equal(getComputedStyle(l).flexWrap, 'wrap');
            assert.equal(getComputedStyle(r).flexWrap, 'wrap');
          }
          const row = pane.el.querySelector<HTMLElement>('.spectra-row-context')!;
          assert.equal(getComputedStyle(row).flexWrap, 'wrap', `row wraps at ${width}px`);
          assert.equal(getComputedStyle(row).overflowX, 'visible');
        } finally {
          pane.destroy();
        }
      }, { width });
    }
  });
});
