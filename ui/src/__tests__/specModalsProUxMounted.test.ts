/**
 * Mounted replacement for the markup, cursor, skeleton, theme and 24px greps of specModalsProUx:
 * the three spectral modals are built in happy-dom and checked through the DOM and computed style.
 * The two stylesheets that ship as separate .css files (voigt-lab-modal, nonblocking-loading) are
 * applied to the document as real <style> elements rather than regex-matched.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { IonZoomModal } from '../components/IonZoomModal';
import { SpectrumExplainerModal } from '../components/SpectrumExplainerModal';
import { VoigtLabModal } from '../components/VoigtLabModal';

const css = (name: string): string => readFileSync(resolve(process.cwd(), 'src/styles', name), 'utf8');

function q<T extends Element = HTMLElement>(root: ParentNode, sel: string): T {
  const el = root.querySelector<T>(sel);
  assert.ok(el, `${sel} must render`);
  return el;
}

describe('Spectral modals: cursors, skeletons, theme, motion and target sizes (mounted)', () => {
  it('carries the data-cursor contracts on canvases and controls', async () => {
    await withDom(({ document }) => {
      const iz = new IonZoomModal();
      const vl = new VoigtLabModal();
      const ex = new SpectrumExplainerModal();
      for (const m of [iz, vl, ex]) document.body.appendChild(m.el);
      const cur = (r: HTMLElement, s: string) => q(r, s).getAttribute('data-cursor');
      assert.equal(cur(iz.el, '.ion-zoom-canvas'), 'crosshair');
      for (const s of ['[data-action="refit-voigt"]', '[data-zoom-view="voigt"]', '[data-zoom-view="cog"]', '[data-zoom-view="thermal"]', '[data-action="close"]', '[data-zoom-lsf-compare]']) {
        assert.equal(cur(iz.el, s), 'pointer', `IonZoom ${s}`);
      }
      assert.equal(cur(vl.el, '.vl-canvas'), 'crosshair');
      for (const s of ['[data-vl-fit]', '[data-line-preset="1215.67"]', '[data-vl-close]', 'summary']) {
        assert.equal(cur(vl.el, s), 'pointer', `VoigtLab ${s}`);
      }
      assert.equal(cur(ex.el, '[data-explainer-fullscreen]'), 'pointer');
      assert.equal(cur(ex.el, '[data-explainer-close]'), 'pointer');
    });
  });

  it('renders shimmer-skeleton, hairline and computing-pill markup with status semantics in all three modals', async () => {
    await withDom(({ document }) => {
      const iz = new IonZoomModal();
      const vl = new VoigtLabModal();
      const ex = new SpectrumExplainerModal();
      for (const m of [iz, vl, ex]) document.body.appendChild(m.el);
      const cases: Array<[string, HTMLElement, string, string, string]> = [
        ['IonZoom', iz.el, '.ion-zoom-canvas-wrap.cgs-stale-surface', '[data-slot="zoom-loading-hairline"]', '[data-slot="zoom-cold-skeleton"]'],
        ['VoigtLab', vl.el, '.vl-canvas-wrap.cgs-stale-surface', '[data-slot="vl-loading-hairline"]', '[data-slot="vl-cold-skeleton"]'],
        ['Explainer', ex.el, '.explainer-frame-wrap.cgs-stale-surface', '[data-explainer-loading-hairline]', '[data-explainer-skeleton]'],
      ];
      for (const [name, root, wrap, hair, skel] of cases) {
        const w = q(root, wrap);
        assert.ok(w, `${name}: wrap`);
        assert.ok(root.querySelector(`${hair}.cgs-loading-hairline`), `${name}: hairline ${hair}`);
        const pill = q(root, '.cgs-computing-pill');
        assert.equal(pill.getAttribute('role'), 'status', `${name}: pill role`);
        assert.ok(pill.querySelector('.cgs-computing-dot'), `${name}: pill dot`);
        const sk = q(root, skel);
        assert.equal(sk.getAttribute('role') ?? sk.querySelector('[role="status"]')?.getAttribute('role'), 'status', `${name}: skeleton role`);
        for (const c of ['.cgs-skeleton-stack', '.cgs-skeleton-card', '.cgs-skeleton-line']) {
          assert.ok(sk.querySelector(c), `${name}: skeleton ${c}`);
        }
      }
    });
  });

  it('restyles for the light theme, meets 24px targets and ships a reduced-motion rule', async () => {
    await withDom(({ document }) => {
      const iz = new IonZoomModal();
      const vl = new VoigtLabModal();
      const ex = new SpectrumExplainerModal();
      for (const m of [iz, vl, ex]) document.body.appendChild(m.el);
      for (const f of ['voigt-lab-modal.css', 'nonblocking-loading.css']) {
        const st = document.createElement('style');
        st.textContent = css(f);
        document.head.appendChild(st);
      }
      const px = (el: Element, prop: 'width' | 'height' | 'minWidth' | 'minHeight') => parseFloat(getComputedStyle(el)[prop]);
      assert.ok(px(q(ex.el, '.explainer-fullscreen-btn'), 'minHeight') >= 24);
      assert.ok(px(q(ex.el, '.explainer-close-btn'), 'minWidth') >= 24);
      const blink = q(iz.el, '.ion-zoom-blink-btn');
      assert.ok(px(blink, 'width') >= 24 && px(blink, 'height') >= 24);
      assert.ok(px(q(vl.el, '.vl-btn-sm'), 'height') >= 24);

      const probes: Array<[string, Element]> = [
        ['explainer skeleton', q(ex.el, '.explainer-skeleton-overlay')],
        ['hairline', q(ex.el, '.cgs-loading-hairline')],
        ['computing pill', q(ex.el, '.cgs-computing-pill')],
        ['skeleton card', q(ex.el, '.cgs-skeleton-card')],
      ];
      const sig = (el: Element) => {
        const c = getComputedStyle(el);
        return [c.background, c.backgroundColor, c.color, c.borderColor].join('|');
      };
      // The ion-zoom cold skeleton takes its colour from the themed --canvas-bg token.
      const coldRule = Array.from(document.styleSheets)
        .flatMap((sh) => Array.from(sh.cssRules) as CSSStyleRule[])
        .find((r) => r.selectorText === '.ion-zoom-cold-skeleton');
      assert.match(coldRule?.style.getPropertyValue('background') ?? '', /var\(--canvas-bg\)/);
      const dark = probes.map(([, e]) => sig(e));
      document.documentElement.setAttribute('data-theme', 'light');
      probes.forEach(([n, e], i) => {
        const fresh = e.cloneNode(true) as Element;
        e.replaceWith(fresh);
        assert.notEqual(sig(fresh), dark[i], `${n} must restyle in the light theme`);
      });

      // happy-dom has no media evaluation for reduced motion inside an existing window: read the parsed rules.
      const reducedRules = Array.from(document.styleSheets)
        .flatMap((s) => Array.from(s.cssRules))
        .filter((r) => (r as CSSMediaRule).conditionText?.includes('prefers-reduced-motion: reduce'));
      assert.ok(reducedRules.length >= 3, 'explainer, ion-zoom and nonblocking styles each need a reduced-motion rule');
    });
  });
});
