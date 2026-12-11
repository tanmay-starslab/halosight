// Source-level on purpose: asserts injected CSS cursors, skeleton classes and reduced-motion rules of three canvas modals; its one mounted test is at the bottom; real behaviour covered by e2e_a11y_smoke.py.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

const UI_ROOT = path.resolve(process.cwd(), 'src');

function readUiFile(relPath: string): string {
  return fs.readFileSync(path.join(UI_ROOT, relPath), 'utf8');
}

describe('Wave 171B Spectral Modals Pro-Studio UX', () => {
  describe('Semantic data-cursor contracts (#2178)', () => {
    it('applies crosshair cursor to spectral canvases and pointer cursor to interactive controls in IonZoomModal', () => {
      const src = readUiFile('components/IonZoomModal.ts');
      assert.match(src, /class="ion-zoom-canvas"[\s\S]{0,180}data-cursor="crosshair"/);
      assert.match(src, /data-action="refit-voigt"[\s\S]{0,120}data-cursor="pointer"/);
      assert.match(src, /data-zoom-view="voigt"\s+data-cursor="pointer"/);
      assert.match(src, /data-zoom-view="cog"\s+data-cursor="pointer"/);
      assert.match(src, /data-zoom-view="thermal"\s+data-cursor="pointer"/);
      assert.match(src, /data-action="close"[\s\S]{0,120}data-cursor="pointer"/);
      assert.match(src, /data-zoom-lsf-compare[\s\S]{0,120}data-cursor="pointer"/);
    });

    it('applies crosshair cursor with drag ew-resize feedback and pointer controls in VoigtLabModal', () => {
      const src = readUiFile('components/VoigtLabModal.ts');
      assert.match(src, /class="vl-canvas"[\s\S]{0,120}data-cursor="crosshair"/);
      assert.match(src, /setAttribute\('data-cursor', 'ew-resize'\)/);
      assert.match(src, /setAttribute\('data-cursor', 'crosshair'\)/);
      assert.match(src, /data-vl-fit[\s\S]{0,120}data-cursor="pointer"/);
      assert.match(src, /data-line-preset="1215\.67"\s+data-cursor="pointer"/);
      assert.match(src, /data-vl-close[\s\S]{0,120}data-cursor="pointer"/);
      assert.match(src, /<summary data-cursor="pointer">/);
    });

    it('applies pointer cursor to interactive header controls in SpectrumExplainerModal', () => {
      const src = readUiFile('components/SpectrumExplainerModal.ts');
      assert.match(src, /data-explainer-fullscreen[\s\S]{0,120}data-cursor="pointer"/);
      assert.match(src, /data-explainer-close[\s\S]{0,120}data-cursor="pointer"/);
    });
  });

  describe('Non-blocking loading & shimmer skeleton contracts (#2217 / Wave 161)', () => {
    it('wires shimmer skeletons and stale-while-revalidate indicators in IonZoomModal', () => {
      const src = readUiFile('components/IonZoomModal.ts');
      assert.match(src, /class="ion-zoom-canvas-wrap cgs-stale-surface"/);
      assert.match(src, /class="cgs-loading-hairline" data-slot="zoom-loading-hairline"/);
      assert.match(src, /class="cgs-computing-pill"[\s\S]{0,140}role="status"/);
      assert.match(src, /class="cgs-computing-dot"/);
      assert.match(src, /data-slot="zoom-cold-skeleton"[\s\S]{0,140}role="status"/);
      assert.match(src, /cgs-skeleton-stack/);
      assert.match(src, /cgs-skeleton-card/);
      assert.match(src, /cgs-skeleton-line/);
      assert.match(src, /setAttribute\('aria-busy', showColdSkeleton \? 'true' : 'false'\)/);
      assert.match(src, /classList\.toggle\('is-stale-loading'/);
      assert.match(src, /beginAsyncTask\('cog'/);
      assert.match(src, /this\.endAsyncTask\('cog'\);\s*const token = \+\+this\.cogFetchToken;\s*if \(!serverLine\) return;/);
      assert.match(src, /beginAsyncTask\('refit'/);
      assert.match(src, /beginAsyncTask\('thermal'/);
      assert.match(src, /this\.endAsyncTask\('thermal'\);/);
      assert.match(src, /beginAsyncTask\('export'/);
    });

    it('wires shimmer skeletons and stale-while-revalidate indicators in VoigtLabModal', () => {
      const src = readUiFile('components/VoigtLabModal.ts');
      assert.match(src, /class="vl-canvas-wrap cgs-stale-surface"/);
      assert.match(src, /class="cgs-loading-hairline" data-slot="vl-loading-hairline"/);
      assert.match(src, /class="cgs-computing-pill"[\s\S]{0,140}role="status"/);
      assert.match(src, /class="cgs-computing-dot"/);
      assert.match(src, /data-slot="vl-cold-skeleton"[\s\S]{0,140}role="status"/);
      assert.match(src, /cgs-skeleton-stack/);
      assert.match(src, /cgs-skeleton-card/);
      assert.match(src, /cgs-skeleton-line/);
      assert.match(src, /<tr role="status" aria-busy="true" aria-label="Loading rest-wavelength line matches">/);
      assert.match(src, /setAttribute\('aria-busy', showColdSkeleton \? 'true' : 'false'\)/);
      assert.match(src, /classList\.toggle\('is-stale-loading'/);
      assert.match(src, /beginAsyncTask\('fit', 'Refitting Voigt profile…'\)/);
      assert.match(src, /beginAsyncTask\('aod', 'Computing AOD optical depth…'\)/);
    });

    it('wires shimmer skeletons and stale-while-revalidate indicators in SpectrumExplainerModal', () => {
      const src = readUiFile('components/SpectrumExplainerModal.ts');
      assert.match(src, /class="explainer-frame-wrap cgs-stale-surface"/);
      assert.match(src, /class="cgs-loading-hairline" data-explainer-loading-hairline/);
      assert.match(src, /class="cgs-computing-pill"[\s\S]{0,140}role="status"/);
      assert.match(src, /class="cgs-computing-dot"/);
      assert.match(src, /data-explainer-skeleton[\s\S]{0,140}role="status"/);
      assert.match(src, /cgs-skeleton-stack/);
      assert.match(src, /cgs-skeleton-card/);
      assert.match(src, /cgs-skeleton-line/);
      assert.match(src, /setAttribute\('aria-busy', showColdSkeleton \? 'true' : 'false'\)/);
      assert.match(src, /classList\.toggle\('is-stale-loading'/);
    });
  });

  describe('Reduced motion, dark/light themes, and WCAG >= 24x24px touch targets', () => {
    it('preserves prefers-reduced-motion, theme parity, and >= 24px controls across all 3 modals', () => {
      const explainerSrc = readUiFile('components/SpectrumExplainerModal.ts');
      const ionZoomSrc = readUiFile('components/IonZoomModal.ts');
      const voigtCss = readUiFile('styles/voigt-lab-modal.css');
      const nonblockingCss = readUiFile('styles/nonblocking-loading.css');

      // Reduced motion support
      assert.match(explainerSrc, /@media \(prefers-reduced-motion: reduce\)/);
      assert.match(ionZoomSrc, /@media \(prefers-reduced-motion: reduce\)/);
      assert.match(nonblockingCss, /@media \(prefers-reduced-motion: reduce\)/);

      // Light & dark theme parity
      assert.match(explainerSrc, /\[data-theme='light'\] \.explainer-skeleton-overlay/);
      assert.match(ionZoomSrc, /\.ion-zoom-cold-skeleton[\s\S]{0,160}background: var\(--canvas-bg\)/);
      assert.match(nonblockingCss, /\[data-theme='light'\] \.cgs-loading-hairline/);
      assert.match(nonblockingCss, /\[data-theme='light'\] \.cgs-computing-pill/);
      assert.match(nonblockingCss, /\[data-theme='light'\] \.cgs-skeleton-card/);

      // WCAG >= 24x24px touch targets
      assert.match(explainerSrc, /\.explainer-fullscreen-btn[\s\S]{0,100}min-height: 24px/);
      assert.match(explainerSrc, /\.explainer-close-btn[\s\S]{0,100}min-width: 24px/);
      assert.match(ionZoomSrc, /\.ion-zoom-blink-btn[\s\S]{0,120}width: 24px;\s*height: 24px/);
      assert.match(voigtCss, /\.vl-btn-sm[\s\S]{0,80}height: 24px/);
    });
  });

  describe('SpectrumExplainerModal live DOM loading lifecycle', () => {
    it('transitions cleanly from cold shimmer skeleton to stale-while-revalidate without blocking', async () => {
      const win = new Window({ url: 'http://localhost:8080/' });
      const prevWindow = globalThis.window;
      const prevDocument = globalThis.document;
      const prevHTMLElement = globalThis.HTMLElement;
      const prevEvent = globalThis.Event;
      const prevRAF = globalThis.requestAnimationFrame;
      const prevLocalStorage = globalThis.localStorage;

      Object.assign(globalThis, {
        window: win,
        document: win.document,
        HTMLElement: win.HTMLElement,
        Event: win.Event,
        requestAnimationFrame: (cb: FrameRequestCallback) => {
          cb(0);
          return 1;
        },
        localStorage: win.localStorage,
      });

      try {
        const { SpectrumExplainerModal } = await import('../components/SpectrumExplainerModal');
        const modal = new SpectrumExplainerModal();

        const fsBtn = modal.el.querySelector<HTMLButtonElement>('[data-explainer-fullscreen]')!;
        const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-explainer-close]')!;
        const wrapEl = modal.el.querySelector<HTMLElement>('[data-explainer-frame-wrap]')!;
        const frameEl = modal.el.querySelector<HTMLIFrameElement>('[data-explainer-frame]')!;
        const hairlineEl = modal.el.querySelector<HTMLElement>('[data-explainer-loading-hairline]')!;
        const pillEl = modal.el.querySelector<HTMLElement>('[data-explainer-computing-pill]')!;
        const skeletonEl = modal.el.querySelector<HTMLElement>('[data-explainer-skeleton]')!;

        assert.equal(fsBtn.getAttribute('data-cursor'), 'pointer');
        assert.equal(closeBtn.getAttribute('data-cursor'), 'pointer');

        // Cold open shows shimmer skeleton + non-blocking hairline & pill
        modal.open('full');
        assert.equal(hairlineEl.hidden, false);
        assert.equal(pillEl.hidden, false);
        assert.equal(skeletonEl.hidden, false);
        assert.equal(skeletonEl.getAttribute('role'), 'status');
        assert.equal(skeletonEl.getAttribute('aria-busy'), 'true');
        assert.equal(wrapEl.classList.contains('is-stale-loading'), false);

        // First iframe load clears cold skeleton & loading chrome
        frameEl.dispatchEvent(new win.Event('load') as unknown as Event);
        assert.equal(hairlineEl.hidden, true);
        assert.equal(pillEl.hidden, true);
        assert.equal(skeletonEl.hidden, true);
        assert.equal(skeletonEl.getAttribute('aria-busy'), 'false');

        // Switching story while loaded uses stale-while-revalidate (no blocking cold skeleton)
        modal.setCase('multiphase');
        assert.equal(hairlineEl.hidden, false);
        assert.equal(pillEl.hidden, false);
        assert.equal(skeletonEl.hidden, true);
        assert.equal(skeletonEl.getAttribute('aria-busy'), 'false');
        assert.equal(wrapEl.classList.contains('is-stale-loading'), true);

        // Second iframe load completes cleanly
        frameEl.dispatchEvent(new win.Event('load') as unknown as Event);
        assert.equal(hairlineEl.hidden, true);
        assert.equal(pillEl.hidden, true);
        assert.equal(wrapEl.classList.contains('is-stale-loading'), false);

        // Close resets cleanly
        modal.close({ silent: true });
        assert.equal(hairlineEl.hidden, true);
        assert.equal(pillEl.hidden, true);
        assert.equal(skeletonEl.hidden, true);
        modal.dispose();
      } finally {
        Object.assign(globalThis, {
          window: prevWindow,
          document: prevDocument,
          HTMLElement: prevHTMLElement,
          Event: prevEvent,
          requestAnimationFrame: prevRAF,
          localStorage: prevLocalStorage,
        });
        await win.close();
      }
    });
  });
});
