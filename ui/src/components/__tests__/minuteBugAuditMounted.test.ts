/** Mounted replacement for the aria-label greps of minuteBugAudit (BrushOverlay and Bayesian absorber rows). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { BayesianAbsorberModal } from '../BayesianAbsorberModal';
import { SubsetPillTray } from '../BrushOverlay';

describe('Icon-only buttons carry an accessible name', () => {
  it('SubsetPillTray combine-mode buttons (union, intersect, subtract, invert) have aria-label', async () => {
    await withDom(({ document }) => {
      const tray = new SubsetPillTray();
      document.body.appendChild(tray.el);
      for (const mode of ['union', 'intersect', 'subtract', 'invert']) {
        const b = tray.el.querySelector(`[data-combine-mode="${mode}"]`);
        assert.ok(b, `combine button ${mode} must render`);
        assert.ok((b.getAttribute('aria-label') ?? '').trim().length > 2, `${mode} button needs an aria-label`);
      }
    });
  });

  it('BayesianAbsorberModal ion-constraint delete buttons are named', async () => {
    await withDom(({ document }) => {
      const m = new BayesianAbsorberModal();
      document.body.appendChild(m.el);
      m.open();
      (m.el.querySelector('[data-action="add-ion"]') as HTMLElement).click();
      const dels = m.el.querySelectorAll('.ba-del-btn');
      assert.ok(dels.length > 0, 'modal must render at least one constraint row');
      for (const [idx, d] of Array.from(dels).entries()) {
        assert.match(d.getAttribute('aria-label') ?? '', new RegExp(`^Remove \\S+ constraint row ${idx + 1}$`));
      }
    });
  });
});
