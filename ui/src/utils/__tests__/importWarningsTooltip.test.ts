import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Hdf5Modal } from '../../components/Hdf5Modal';
import { withDom } from '../../test/domHarness';
import { formatMathHtml } from '../mathFormat';

// Bridge unit_warnings come from untrusted snapshot files and reach the tooltip body through
// `innerHTML = formatMathHtml(...)` (unifiedTooltip.ts), so they must be escaped.
describe('import warnings in the load-status tooltip', () => {
  it('escapes markup carried in a warning string', () => {
    const html = formatMathHtml('<img src=x onerror=alert(1)> UnitLength_in_cm not found, assuming kpc/h');
    assert.ok(!html.includes('<img'), html);
    assert.ok(html.includes('&lt;img'), html);
  });

  it('keeps every word of real bridge warnings readable', () => {
    const warnings = [
      'Gas Density not found; placeholder rho = 1e-27 g/cm^3 for every cell',
      'SWIFT HydroScheme Kernel gamma not found; SmoothingLengths scaled to support radius assuming SWIFT\'s default Cubic spline (M4) kernel',
    ];
    for (const w of warnings) {
      const text = formatMathHtml(w).replace(/<[^>]+>/g, '');
      for (const word of ['not found', 'placeholder', 'Kernel gamma'].filter((k) => w.includes(k))) {
        assert.ok(text.includes(word), `${word} lost in ${text}`);
      }
    }
  });

  it('Hdf5Modal renders the list through the unified tooltip, not a title attribute', async () => {
    await withDom(async ({ document }) => {
      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);
      try {
        const m = modal as unknown as { lastLoadWarnings: string[]; renderLoadFeedback: () => void; feedbackEl: HTMLElement };
        m.lastLoadWarnings = ['Gas Density not found; placeholder', 'UnitLength_in_cm not found, assuming kpc/h'];
        m.renderLoadFeedback();
        const warn = m.feedbackEl.querySelector<HTMLElement>('.hdf5-load-warn');
        assert.ok(warn, 'warning chip rendered');
        assert.equal(warn.textContent, '2 import warnings');
        assert.equal(warn.getAttribute('data-tip'), m.lastLoadWarnings.join('\n'));
        assert.equal(warn.hasAttribute('title'), false);
        assert.equal(m.feedbackEl.querySelectorAll('[title]').length, 0);
        m.lastLoadWarnings = ['one'];
        m.renderLoadFeedback();
        assert.equal(m.feedbackEl.querySelector('.hdf5-load-warn')?.textContent, '1 import warning');
        m.lastLoadWarnings = [];
        m.renderLoadFeedback();
        assert.equal(m.feedbackEl.querySelector('.hdf5-load-warn'), null, 'no chip without warnings');
      } finally {
        modal.el.remove();
      }
    });
  });
});
