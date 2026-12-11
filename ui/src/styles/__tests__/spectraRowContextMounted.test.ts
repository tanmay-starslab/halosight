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
});
