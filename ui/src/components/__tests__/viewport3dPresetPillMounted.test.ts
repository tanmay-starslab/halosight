/**
 * Mounted replacement for A55B-01 of wave78c3dRenderStudioOverlapTooltipCamera: the camera preset pill
 * of the real Viewport3D sits below the left rail and hides when the stage is shorter than 530px.
 * happy-dom has no layout, so the stage size the component reads (clientHeight) is set explicitly.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { Viewport3D } from '../Viewport3D';

describe('Viewport3D camera preset pill (A55B-01)', () => {
  it('sits right under the five-button left rail and is hidden when the stage is shorter than 530px', async () => {
    await withDom(({ document }) => {
      const vp = new Viewport3D();
      document.body.appendChild(vp.el);
      try {
        const pill = vp.el.querySelector<HTMLElement>('.cgs-cam-preset-pill');
        assert.ok(pill, 'camera preset pill must mount');
        const top = parseFloat(getComputedStyle(pill).top);
        assert.ok(top >= 236 && top <= 248, `pill top ${top}px must follow #v3d-left-rail (ends at 228px)`);
        for (const btn of pill.querySelectorAll<HTMLElement>('button')) {
          assert.ok(btn.dataset.tooltip, `${btn.textContent} needs a data-tooltip`);
          assert.equal(btn.dataset.tip ?? btn.dataset.tipTitle, undefined, 'one tooltip attribute');
        }
        const refresh = vp as unknown as { updatePresetPillVisibility(): void };
        const setHeight = (h: number) => Object.defineProperty(vp.el, 'clientHeight', { configurable: true, value: h });
        setHeight(500);
        refresh.updatePresetPillVisibility();
        assert.equal(pill.classList.contains('drawer-narrow-hidden'), true, 'hidden below 530px');
        assert.equal(getComputedStyle(pill).opacity, '0');
        assert.equal(getComputedStyle(pill).pointerEvents, 'none');
        setHeight(700);
        refresh.updatePresetPillVisibility();
        assert.equal(pill.classList.contains('drawer-narrow-hidden'), false, 'visible at 700px');
        assert.notEqual(getComputedStyle(pill).opacity, '0');
        assert.notEqual(getComputedStyle(pill).pointerEvents, 'none');
      } finally {
        (vp as unknown as { dispose?: () => void }).dispose?.();
      }
    });
  });
});
