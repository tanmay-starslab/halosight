import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { BlindFinderModal } from '../components/BlindFinderModal';
import { ScalingExplorerModal } from '../components/ScalingExplorerModal';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 172A scientific modals shimmer skeletons & semantic cursor polish', () => {
  it('ScalingExplorerModal wires shared shimmer skeletons, semantic data-cursor, and setElementCursor', () => {
    const src = readUiFile('src/components/ScalingExplorerModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(
      src,
      /import \{ setElementCursor \} from '\.\.\/lib\/cursorState';/,
    );
    assert.match(src, /data-slot="se-canvas"\s+data-cursor="crosshair"/);
    assert.match(src, /data-se-mode="atlas"\s+data-cursor="pointer"/);
    assert.match(src, /data-se-mode="supplementary"\s+data-cursor="pointer"/);
    assert.match(src, /data-se-close[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /data-slot="se-supp-loading"/);
    assert.match(src, /label: 'Loading supplementary catalogs'/);
    assert.match(
      src,
      /label: `Loading supplementary dossier for SubfindID \$\{subhaloId\}`/,
    );
    assert.match(src, /setElementCursor\(this\.canvasEl,/);
    assert.doesNotMatch(
      src,
      /this\.canvasEl\.style\.cursor\s*=/,
      'ScalingExplorerModal must use setElementCursor instead of direct style.cursor mutations',
    );
    assert.doesNotMatch(src, /Loading joined supplementary dossier…/);
    assert.doesNotMatch(src, /\/api\/backends\/status/);
    assert.doesNotMatch(src, /\/api\/envs\b/);
  });

  it('ScalingExplorerModal.openSubhaloDossier immediately renders an accessible shimmer skeleton', async () => {
    const origFetch = globalThis.fetch;
    let resolveFetch!: (res: Response) => void;
    const pendingFetch = new Promise<Response>((res) => {
      resolveFetch = res;
    });
    globalThis.fetch = (async () => pendingFetch) as typeof fetch;

    try {
      const modal = Object.create(ScalingExplorerModal.prototype) as Record<string, unknown>;
      modal.suppSelectedId = null;
      modal.suppDossier = null;
      modal.suppDossierReqId = 0;
      modal.suppDossierAbortCtrl = null;
      modal.dossierDrawerEl = { hidden: true };
      modal.dossierHeadTitleEl = { textContent: '' };
      modal.dossierHeadSubEl = { textContent: '' };
      modal.dossierBodyEl = { innerHTML: '' };
      modal.syncSuppActionBar = () => {};
      modal.drawPlot = () => {};
      modal.renderSubhaloDossier = () => {};

      const req = (modal as unknown as { openSubhaloDossier: (id: number) => Promise<void> }).openSubhaloDossier(42);
      const bodyHtml = (modal.dossierBodyEl as { innerHTML: string }).innerHTML;

      assert.match(bodyHtml, /class="cgs-skeleton-stack"/);
      assert.match(bodyHtml, /role="status"/);
      assert.match(bodyHtml, /aria-busy="true"/);
      assert.match(bodyHtml, /aria-label="Loading supplementary dossier for SubfindID 42"/);

      resolveFetch(
        new Response(JSON.stringify({ subhalo_id: 42, groups: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await req;
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('WorkflowWorkbenchModal provides initial grid shimmer skeleton and semantic pointer cursors', () => {
    const src = readUiFile('src/components/WorkflowWorkbenchModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /label: 'Loading guided science workflows'/);
    assert.match(src, /data-action="close"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /data-wf-cat="\$\{cat\.id\}"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /data-action="resume-active"\s+data-cursor="pointer"/);
    assert.match(src, /data-wf-step-launch="\$\{idx\}"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /data-wf-action="launch"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /data-wf-action="copy-link"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /data-wf-action="copy-python"[\s\S]*?data-cursor="pointer"/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);
    assert.doesNotMatch(src, /\/api\/backends\/status/);
    assert.doesNotMatch(src, /\/api\/envs\b/);
  });

  it('BlindFinderModal wires shimmer skeletons, crosshair plots, and semantic pointer cursors', () => {
    const src = readUiFile('src/components/BlindFinderModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-canvas="continuum"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="voigt-fit"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="bic-curve"\s+data-cursor="crosshair"/);
    assert.match(src, /data-select-sys="\$\{idx\}"\s+data-cursor="pointer"/);
    assert.doesNotMatch(
      src,
      /style="cursor:pointer;"/,
      'BlindFinderModal must use data-cursor="pointer" instead of inline style="cursor:pointer;"',
    );
    assert.doesNotMatch(src, /Running pure-Rust blind finder pipeline…/);
    assert.doesNotMatch(src, /Generating publication line list…/);
    assert.doesNotMatch(src, /\/api\/backends\/status/);
    assert.doesNotMatch(src, /\/api\/envs\b/);
  });

  it('BlindFinderModal renders accessible shimmer skeletons during cold pipeline, deblend, and export states', () => {
    const modal = Object.create(BlindFinderModal.prototype) as Record<string, unknown>;
    modal.mainEl = { innerHTML: '' };
    modal.loading = true;
    modal.result = null;
    modal.errorMsg = null;

    (modal as unknown as { renderMain: () => void }).renderMain();
    const coldHtml = (modal.mainEl as { innerHTML: string }).innerHTML;
    assert.match(coldHtml, /class="cgs-skeleton-stack"/);
    assert.match(coldHtml, /role="status"/);
    assert.match(coldHtml, /aria-busy="true"/);
    assert.match(coldHtml, /aria-label="Running blind absorption-line finder pipeline"/);

    const mockRes = {
      object_name: 'PG 1116+215',
      systems: [],
    };
    modal.selectedSystemIdx = 0;
    const deblendHtml = (
      modal as unknown as {
        buildDeblendTabHtml: (res: unknown, deb: unknown) => string;
      }
    ).buildDeblendTabHtml(mockRes, null);
    assert.match(deblendHtml, /class="cgs-skeleton-stack"/);
    assert.match(deblendHtml, /role="status"/);
    assert.match(deblendHtml, /aria-busy="true"/);
    assert.match(deblendHtml, /aria-label="Running BIC multi-component Voigt deblender"/);

    modal.exportBundle = null;
    modal.exportPreviewMode = 'latex';
    const exportHtml = (
      modal as unknown as {
        buildExportTabHtml: (res: unknown, deb: unknown) => string;
      }
    ).buildExportTabHtml(mockRes, null);
    assert.match(exportHtml, /class="cgs-skeleton-stack"/);
    assert.match(exportHtml, /role="status"/);
    assert.match(exportHtml, /aria-busy="true"/);
    assert.match(exportHtml, /aria-label="Generating publication line list"/);
  });

  it('preserves reduced-motion, dark/light skeleton contrast, and contextual cursor CSS rules', () => {
    const skeletonCss = readUiFile('src/styles/nonblocking-loading.css');
    const cursorCss = readUiFile('src/styles/contextual-cursors.css');

    assert.match(skeletonCss, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(skeletonCss, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
    assert.match(skeletonCss, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
  });
});
