import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Window } from 'happy-dom';
import { ExportModal, type ExportContext } from '../components/ExportModal';
import { RenderStudioPanel, type RenderStudioHost } from '../components/RenderStudioPanel';

const UI_ROOT = path.resolve(process.cwd(), 'src');

function readUiFile(relPath: string): string {
  return fs.readFileSync(path.join(UI_ROOT, relPath), 'utf8');
}

interface DomTestEnv {
  win: Window;
  cleanup: () => void;
}

function setupHappyDom(): DomTestEnv {
  const win = new Window({ url: 'http://localhost:8080/' });
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevHTMLButtonElement = (globalThis as Record<string, unknown>).HTMLButtonElement;
  const prevHTMLInputElement = (globalThis as Record<string, unknown>).HTMLInputElement;
  const prevHTMLSelectElement = (globalThis as Record<string, unknown>).HTMLSelectElement;
  const prevHTMLCanvasElement = (globalThis as Record<string, unknown>).HTMLCanvasElement;
  const prevCustomEvent = (globalThis as Record<string, unknown>).CustomEvent;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCancelRaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;
  const prevFetch = globalThis.fetch;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = win.document;
  (globalThis as Record<string, unknown>).HTMLElement = win.HTMLElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = win.HTMLButtonElement;
  (globalThis as Record<string, unknown>).HTMLInputElement = win.HTMLInputElement;
  (globalThis as Record<string, unknown>).HTMLSelectElement = win.HTMLSelectElement;
  (globalThis as Record<string, unknown>).HTMLCanvasElement = win.HTMLCanvasElement;
  (globalThis as Record<string, unknown>).CustomEvent = win.CustomEvent;
  (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) =>
    win.setTimeout(() => cb(Date.now()), 0) as unknown as number;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = (id: number) =>
    win.clearTimeout(id as unknown as ReturnType<Window['setTimeout']>);

  return {
    win,
    cleanup: () => {
      globalThis.fetch = prevFetch;
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).HTMLButtonElement = prevHTMLButtonElement;
      (globalThis as Record<string, unknown>).HTMLInputElement = prevHTMLInputElement;
      (globalThis as Record<string, unknown>).HTMLSelectElement = prevHTMLSelectElement;
      (globalThis as Record<string, unknown>).HTMLCanvasElement = prevHTMLCanvasElement;
      (globalThis as Record<string, unknown>).CustomEvent = prevCustomEvent;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancelRaf;
      win.close();
    },
  };
}

function makeExportContext(overrides: Partial<ExportContext> = {}): ExportContext {
  return {
    theme: 'dark',
    scale: 'halo',
    suite: 'TNG50-1',
    objectId: 'subhalo_99',
    galaxyLabel: 'TNG50-1 Subhalo 99',
    bKpc: 48,
    redshift: 0.2,
    rVirKpc: 215,
    activeField: 'OVI',
    activeTab: 'spectra',
    rUV: 18000,
    snr: 25,
    capture3dDataUrl: async () => null,
    captureRightCanvases: () => [],
    serializeSession: () => ({ scale: 'halo', theme: 'dark', splitRatio: 0.5 }),
    getCatalogRows: () => [
      { ray_id: 1, b_kpc: 20, b_over_r200c: 0.1, angle_deg: 0, logN_OVI: 14.2, logN_HI: 15.8 },
      { ray_id: 2, b_kpc: 85, b_over_r200c: 0.4, angle_deg: 90, logN_OVI: 13.7, logN_HI: 14.1 },
    ],
    ...overrides,
  };
}

function makeRenderStudioHost(overrides: Partial<RenderStudioHost> = {}): RenderStudioHost {
  return {
    applyRenderStudio: () => {},
    applyStudioCamera: () => {},
    applyStudioPostFx: () => {},
    applyStudioClip: () => {},
    applyStudioTransferFunction2D: () => {},
    ...overrides,
  };
}

let activeEnv: DomTestEnv | null = null;

afterEach(() => {
  if (activeEnv) {
    activeEnv.cleanup();
    activeEnv = null;
  }
});

describe('Wave 171A ExportModal & RenderStudioPanel Pro-Studio UX', () => {
  describe('ExportModal semantic cursors, non-blocking loading feedback & shimmer skeletons', () => {
    it('renders pointer cursors on interactive controls and accessible skeleton/hairline/pill slots', () => {
      activeEnv = setupHappyDom();
      const modal = new ExportModal({
        getContext: () => makeExportContext(),
        onImportSession: async () => {},
      });
      document.body.appendChild(modal.el);

      const card = modal.el.querySelector<HTMLElement>('.export-card');
      const hairline = modal.el.querySelector<HTMLElement>('[data-slot="export-loading-hairline"]');
      const pill = modal.el.querySelector<HTMLElement>('[data-slot="export-computing-pill"]');
      const overlay = modal.el.querySelector<HTMLElement>('[data-slot="preview-overlay"]');
      const skeletonCard = overlay?.querySelector<HTMLElement>('.cgs-skeleton-card');
      const skeletonLines = overlay?.querySelectorAll('.cgs-skeleton-line') ?? [];

      assert.ok(card, 'export card should exist');
      assert.ok(hairline, 'non-blocking hairline progress bar should exist');
      assert.equal(hairline.classList.contains('cgs-loading-hairline'), true);
      assert.equal(hairline.hidden, true);
      assert.equal(hairline.getAttribute('aria-hidden'), 'true');

      assert.ok(pill, 'non-blocking computing pill should exist');
      assert.equal(pill.classList.contains('cgs-computing-pill'), true);
      assert.equal(pill.getAttribute('role'), 'status');
      assert.equal(pill.getAttribute('aria-live'), 'polite');
      assert.equal(pill.hidden, true);

      assert.ok(overlay, 'preview overlay should exist');
      assert.equal(overlay.getAttribute('role'), 'status');
      assert.equal(overlay.getAttribute('aria-live'), 'polite');
      assert.ok(skeletonCard, 'preview overlay should use .cgs-skeleton-card shimmer skeleton');
      assert.ok(skeletonLines.length >= 3, 'preview skeleton should include structured shimmer lines');

      const interactiveSelectors = [
        '[data-export-mode="figure"]',
        '[data-export-mode="ensemble"]',
        '[data-export-mode="session"]',
        '[data-export-mode="script"]',
        '[data-export-close]',
        '[data-export-theme="dark"]',
        '[data-export-theme="light"]',
        '[data-export-resolution="2"]',
        '[data-export-resolution="3"]',
        '[data-export-refresh]',
        '[data-export-fits-field]',
        '[data-export-fits-axis]',
        '[data-export-fits-2d]',
        '[data-export-fits-cube]',
        '[data-export-catalog-csv]',
        '[data-export-copy-citations]',
        '[data-export-paper-package]',
        '[data-export-download-png]',
        '[data-ensemble-copy-latex]',
        '[data-ensemble-download-tex]',
        '[data-ensemble-download-radial-csv]',
      ];

      for (const selector of interactiveSelectors) {
        const el = modal.el.querySelector<HTMLElement>(selector);
        assert.ok(el, `expected control ${selector} to exist`);
        assert.equal(
          el.dataset.cursor,
          'pointer',
          `interactive control ${selector} must have data-cursor="pointer"`,
        );
      }

      modal.dispose();
    });

    it('shows non-blocking progress cursor, hairline, and skeleton during preview capture without blocking unrelated controls', async () => {
      activeEnv = setupHappyDom();
      let resolveCapture!: (val: string | null) => void;
      const capturePromise = new Promise<string | null>((resolve) => {
        resolveCapture = resolve;
      });

      const modal = new ExportModal({
        getContext: () =>
          makeExportContext({
            capture3dDataUrl: () => capturePromise,
          }),
        onImportSession: async () => {},
      });
      document.body.appendChild(modal.el);
      modal.open('figure');

      const card = modal.el.querySelector<HTMLElement>('.export-card')!;
      const hairline = modal.el.querySelector<HTMLElement>('[data-slot="export-loading-hairline"]')!;
      const pill = modal.el.querySelector<HTMLElement>('[data-slot="export-computing-pill"]')!;
      const overlay = modal.el.querySelector<HTMLElement>('[data-slot="preview-overlay"]')!;
      const ensembleTab = modal.el.querySelector<HTMLButtonElement>('[data-export-mode="ensemble"]')!;
      const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-export-close]')!;

      assert.equal(hairline.hidden, false, 'hairline should be visible during preview capture');
      assert.equal(pill.hidden, false, 'computing pill should be visible during preview capture');
      assert.equal(card.dataset.cursor, 'progress', 'modal card should signal progress cursor during capture');
      assert.equal(
        card.getAttribute('aria-busy'),
        null,
        'modal card must not set aria-busy so descendant aria-live status regions announce immediately',
      );
      assert.equal(overlay.classList.contains('visible'), true);
      assert.equal(overlay.getAttribute('aria-busy'), 'true');

      // Unrelated modal controls remain interactive with pointer cursor
      assert.equal(ensembleTab.disabled, false);
      assert.equal(ensembleTab.dataset.cursor, 'pointer');
      assert.equal(closeBtn.disabled, false);
      assert.equal(closeBtn.dataset.cursor, 'pointer');

      resolveCapture(null);
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(hairline.hidden, true, 'hairline should hide after capture finishes');
      assert.equal(pill.hidden, true, 'computing pill should hide after capture finishes');
      assert.equal(card.dataset.cursor, undefined, 'modal card progress cursor should clear');
      assert.equal(card.getAttribute('aria-busy'), null);
      assert.equal(overlay.classList.contains('visible'), false);
      assert.equal(overlay.getAttribute('aria-busy'), 'false');

      modal.dispose();
    });

    it('applies wait cursor on active FITS export buttons while keeping unrelated controls non-blocking, then restores on completion', async () => {
      activeEnv = setupHappyDom();
      let resolveFetch!: (res: Response) => void;
      globalThis.fetch = (() =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })) as typeof fetch;

      const modal = new ExportModal({
        getContext: () => makeExportContext(),
        onImportSession: async () => {},
      });
      document.body.appendChild(modal.el);
      modal.open('ensemble');

      const card = modal.el.querySelector<HTMLElement>('.export-card')!;
      const hairline = modal.el.querySelector<HTMLElement>('[data-slot="export-loading-hairline"]')!;
      const fits2dBtn = modal.el.querySelector<HTMLButtonElement>('[data-export-fits-2d]')!;
      const fitsCubeBtn = modal.el.querySelector<HTMLButtonElement>('[data-export-fits-cube]')!;
      const fitsStatus = modal.el.querySelector<HTMLElement>('[data-export-fits-status]')!;
      const copyLatexBtn = modal.el.querySelector<HTMLButtonElement>('[data-ensemble-copy-latex]')!;

      fits2dBtn.click();

      assert.equal(fits2dBtn.disabled, true);
      assert.equal(fits2dBtn.dataset.cursor, 'wait');
      assert.equal(fits2dBtn.getAttribute('aria-busy'), 'true');
      assert.equal(fitsCubeBtn.dataset.cursor, 'wait');
      assert.equal(card.dataset.cursor, 'progress');
      assert.equal(hairline.hidden, false);
      assert.match(fitsStatus.textContent ?? '', /2D FITS/i);

      // Unrelated ensemble controls remain enabled and clickable
      assert.equal(copyLatexBtn.disabled, false);
      assert.equal(copyLatexBtn.dataset.cursor, 'pointer');

      resolveFetch(
        new Response(JSON.stringify({ error: 'simulated offline backend' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(fits2dBtn.disabled, false);
      assert.equal(fits2dBtn.dataset.cursor, 'pointer');
      assert.equal(fits2dBtn.getAttribute('aria-busy'), null);
      assert.equal(fitsCubeBtn.dataset.cursor, 'pointer');
      assert.equal(card.dataset.cursor, undefined);
      assert.equal(hairline.hidden, true);
      assert.equal(fitsStatus.classList.contains('is-error'), true);
      assert.match(fitsStatus.textContent ?? '', /FITS export failed/i);

      modal.dispose();
    });
  });

  describe('RenderStudioPanel semantic cursors, non-blocking loading feedback & shimmer skeletons', () => {
    it('renders pointer cursors on presets/tabs/controls and includes hairline, computing pill, and export skeleton', () => {
      activeEnv = setupHappyDom();
      const panel = new RenderStudioPanel(makeRenderStudioHost());
      document.body.appendChild(panel.el);

      const hairline = panel.el.querySelector<HTMLElement>('[data-rs-loading-hairline]');
      const pill = panel.el.querySelector<HTMLElement>('[data-rs-computing-pill]');
      const skeleton = panel.el.querySelector<HTMLElement>('[data-rs-export-skeleton]');
      const status = panel.el.querySelector<HTMLElement>('[data-rs-export-section] [data-rs-export-status]');

      assert.ok(hairline, 'RenderStudioPanel should have .cgs-loading-hairline');
      assert.equal(hairline.classList.contains('cgs-loading-hairline'), true);
      assert.equal(hairline.hidden, true);

      assert.ok(pill, 'RenderStudioPanel should have .cgs-computing-pill');
      assert.equal(pill.classList.contains('cgs-computing-pill'), true);
      assert.equal(pill.getAttribute('role'), 'status');
      assert.equal(pill.getAttribute('aria-live'), 'polite');
      assert.equal(pill.hidden, true);

      assert.ok(skeleton, 'RenderStudioPanel export section should have .cgs-skeleton-card');
      assert.equal(skeleton.classList.contains('cgs-skeleton-card'), true);
      assert.equal(skeleton.getAttribute('role'), 'status');
      assert.equal(skeleton.getAttribute('aria-live'), 'polite');
      assert.equal(skeleton.hidden, true);
      assert.ok(skeleton.querySelectorAll('.cgs-skeleton-line').length >= 2);

      assert.ok(status);
      assert.equal(status.getAttribute('role'), 'status');
      assert.equal(status.getAttribute('aria-live'), 'polite');

      const pointerSelectors = [
        '[data-rs-toggle]',
        '[data-rs-quick-star]',
        '[data-rs-reset-all]',
        '[data-rs-close]',
        '[data-rs-tab="volume"]',
        '[data-rs-tab="presets"]',
        '[data-rs-pro-preset]',
        '[data-rs-cmap]',
        '[data-rs-tf2d-preset]',
        '[data-rs-cam-bookmark]',
        '[data-rs-export-png]',
        '[data-rs-export-html]',
        '[data-rs-movie-size]',
        '[data-rs-movie-fps]',
        '[data-rs-movie-render]',
      ];

      for (const selector of pointerSelectors) {
        const el = panel.el.querySelector<HTMLElement>(selector);
        assert.ok(el, `expected Render Studio control ${selector}`);
        assert.equal(
          el.dataset.cursor,
          'pointer',
          `Render Studio control ${selector} must have data-cursor="pointer"`,
        );
      }

      panel.dispose();
    });

    it('shows non-blocking progress cursor, hairline, and skeleton during Offline HTML export without blocking unrelated tabs', async () => {
      activeEnv = setupHappyDom();
      let resolveCube!: (val: Record<string, unknown> | null) => void;
      const cubePromise = new Promise<Record<string, unknown> | null>((resolve) => {
        resolveCube = resolve;
      });

      const panel = new RenderStudioPanel(
        makeRenderStudioHost({
          requestExportCube: () => cubePromise,
        }),
      );
      document.body.appendChild(panel.el);
      panel.setOpen(true);

      const panelEl = panel.el.querySelector<HTMLElement>('[data-rs-panel]')!;
      const hairline = panel.el.querySelector<HTMLElement>('[data-rs-loading-hairline]')!;
      const pill = panel.el.querySelector<HTMLElement>('[data-rs-computing-pill]')!;
      const skeleton = panel.el.querySelector<HTMLElement>('[data-rs-export-skeleton]')!;
      const htmlBtn = panel.el.querySelector<HTMLButtonElement>('[data-rs-export-html]')!;
      const status = panel.el.querySelector<HTMLElement>('[data-rs-export-section] [data-rs-export-status]')!;
      const volumeTab = panel.el.querySelector<HTMLButtonElement>('[data-rs-tab="volume"]')!;

      htmlBtn.click();

      assert.equal(htmlBtn.disabled, true);
      assert.equal(htmlBtn.dataset.cursor, 'wait');
      assert.equal(htmlBtn.getAttribute('aria-busy'), 'true');
      assert.equal(panelEl.dataset.cursor, 'progress');
      assert.equal(
        panelEl.getAttribute('aria-busy'),
        null,
        'panel ancestor must not set aria-busy so descendant aria-live status regions announce immediately',
      );
      assert.equal(hairline.hidden, false);
      assert.equal(pill.hidden, false);
      assert.equal(skeleton.hidden, false);
      assert.equal(skeleton.getAttribute('aria-busy'), 'true');

      // Unrelated controls stay responsive and clickable
      assert.equal(volumeTab.disabled, false);
      assert.equal(volumeTab.dataset.cursor, 'pointer');

      // Resolve with invalid cube payload so export finishes cleanly with error feedback
      resolveCube(null);
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(htmlBtn.disabled, false);
      assert.equal(htmlBtn.dataset.cursor, 'pointer');
      assert.equal(htmlBtn.getAttribute('aria-busy'), null);
      assert.equal(panelEl.dataset.cursor, undefined);
      assert.equal(panelEl.getAttribute('aria-busy'), null);
      assert.equal(hairline.hidden, true);
      assert.equal(pill.hidden, true);
      assert.equal(skeleton.hidden, true);
      assert.equal(skeleton.getAttribute('aria-busy'), 'false');
      assert.equal(status.classList.contains('is-error'), true);

      panel.dispose();
    });
  });

  describe('Theme parity, WCAG touch targets, and reduced-motion contracts', () => {
    it('enforces dark/light theme styles, >= 24px touch targets, semantic progress/wait cursors, and prefers-reduced-motion in both components', () => {
      const exportSrc = readUiFile('components/ExportModal.ts');
      const renderSrc = readUiFile('components/RenderStudioPanel.ts');

      // Semantic cursor CSS rules
      assert.match(exportSrc, /\[data-cursor='progress'\]/);
      assert.match(exportSrc, /\[data-cursor='wait'\]/);
      assert.match(renderSrc, /\[data-cursor="progress"\]/);
      assert.match(renderSrc, /\[data-cursor="wait"\]/);

      // WCAG >= 24x24px minimum touch target rules
      assert.match(exportSrc, /min-width:\s*24px;\s*min-height:\s*24px;/);
      assert.match(renderSrc, /min-width:\s*24px;\s*min-height:\s*24px;/);

      // Light theme & dark theme status/skeleton rules
      assert.match(exportSrc, /\[data-theme='light'\] \.export-preview-overlay/);
      assert.match(renderSrc, /\[data-theme="light"\] \[data-rs-export-status\]\.is-ok/);
      assert.match(renderSrc, /\[data-theme="light"\] \[data-rs-export-status\]\.is-error/);
      assert.match(renderSrc, /\[data-theme="light"\] \.cgs-rs-export-skeleton-label/);

      // prefers-reduced-motion disables hairline, pill, and skeleton animations
      assert.match(exportSrc, /@media \(prefers-reduced-motion: reduce\)[\s\S]*cgs-loading-hairline::after[\s\S]*cgs-skeleton-line::after/);
      assert.match(renderSrc, /@media \(prefers-reduced-motion: reduce\)[\s\S]*cgs-loading-hairline::after[\s\S]*cgs-skeleton-line::after/);
    });
  });
});
