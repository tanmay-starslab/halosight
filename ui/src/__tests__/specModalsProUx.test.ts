// Source-level on purpose: the two remaining checks grep the IonZoom and VoigtLab async-task calls, which only run on server fit, COG and thermal results; no covering test (the cursor, skeleton, theme and 24px checks moved to specModalsProUxMounted.test.ts and the Explainer lifecycle test below is mounted).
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
  // Cursors, skeleton markup, light theme, 24px targets and reduced-motion rules are mounted in specModalsProUxMounted.test.ts.
  describe('Async-task wiring that needs fit, COG and thermal results to run (#2217 / Wave 161)', () => {
    it('IonZoomModal begins and ends its cog, refit, thermal and export tasks and toggles the stale state', () => {
      const src = readUiFile('components/IonZoomModal.ts');
      assert.match(src, /setAttribute\('aria-busy', showColdSkeleton \? 'true' : 'false'\)/);
      assert.match(src, /classList\.toggle\('is-stale-loading'/);
      assert.match(src, /beginAsyncTask\('cog'/);
      assert.match(src, /this\.endAsyncTask\('cog'\);\s*const token = \+\+this\.cogFetchToken;\s*if \(!serverLine\) return;/);
      assert.match(src, /beginAsyncTask\('refit'/);
      assert.match(src, /beginAsyncTask\('thermal'/);
      assert.match(src, /this\.endAsyncTask\('thermal'\);/);
      assert.match(src, /beginAsyncTask\('export'/);
    });

    it('VoigtLabModal begins its fit and AOD tasks and toggles the stale state', () => {
      const src = readUiFile('components/VoigtLabModal.ts');
      assert.match(src, /setAttribute\('aria-busy', showColdSkeleton \? 'true' : 'false'\)/);
      assert.match(src, /classList\.toggle\('is-stale-loading'/);
      assert.match(src, /beginAsyncTask\('fit', 'Refitting Voigt profile…'\)/);
      assert.match(src, /beginAsyncTask\('aod', 'Computing AOD optical depth…'\)/);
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
