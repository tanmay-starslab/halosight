import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ClusterWorkbenchPanel } from '../components/ClusterWorkbenchPanel';
import { Observatory2DInspector } from '../components/Observatory2DInspector';
import { withDom } from '../test/domHarness';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 173C Observatory & Cluster Panels Pro-Studio UX', () => {
  describe('ClusterWorkbenchPanel shimmer skeletons & semantic cursors', () => {
    const src = readUiFile('src/components/ClusterWorkbenchPanel.ts');

    it('imports shared skeletonMarkup helpers and eliminates raw Loading... flashes', () => {
      assert.match(
        src,
        /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
      );
      assert.match(src, /label: 'Probing cluster status and host telemetry'/);
      assert.match(src, /label: 'Loading active Slurm queue'/);
      assert.match(src, /label: 'Loading Slurm partitions'/);
      assert.match(src, /label: 'Generating sbatch script preview'/);
      assert.match(src, /label: 'Loading Slurm job logs'/);
      assert.doesNotMatch(src, /'Loading\.\.\.'|Loading…|Checking PATH\.\.\./);
    });

    it('wires semantic data-cursor attributes across interactive controls and partition rows', () => {
      assert.match(src, /data-cluster-refresh data-cursor="\$\{this\.loadingStatus \? 'not-allowed' : 'pointer'\}"/);
      assert.match(src, /class="cluster-wb-part-row"[^>]*data-cursor="pointer"/);
      assert.match(src, /data-cluster-field="toolkit" data-cursor="pointer"/);
      assert.match(src, /data-cluster-copy-script data-cursor="pointer"/);
      assert.match(src, /data-cluster-download-script data-cursor="pointer"/);
      assert.match(src, /data-cluster-submit-btn data-cursor="\$\{canSubmit \? 'pointer' : 'not-allowed'\}"/);
      assert.match(src, /data-cluster-load-logs data-cursor="\$\{this\.logLoading \? 'not-allowed' : 'pointer'\}"/);
    });

    it('renders accessible role=status aria-busy=true skeletons during cold mount before status resolves', async () => {
      await withDom(async ({ document }) => {
        const mountEl = document.createElement('div');
        document.body.appendChild(mountEl);

        const neverResolvingFetch: typeof fetch = () => new Promise<Response>(() => {});
        const panel = new ClusterWorkbenchPanel({ fetchImpl: neverResolvingFetch });
        panel.mount(mountEl);

        const skeletons = Array.from(
          mountEl.querySelectorAll<HTMLElement>('.cgs-skeleton-stack[role="status"][aria-busy="true"]'),
        );
        assert.equal(skeletons.length, 3, 'Expected status, queue, and partition shimmer skeletons on cold mount');

        const labels = skeletons.map((el) => el.getAttribute('aria-label'));
        assert.deepEqual(labels, [
          'Probing cluster status and host telemetry',
          'Loading active Slurm queue',
          'Loading Slurm partitions',
        ]);

        const refreshBtn = mountEl.querySelector<HTMLElement>('[data-cluster-refresh]');
        assert.equal(refreshBtn?.dataset.cursor, 'not-allowed');

        const previewBtn = mountEl.querySelector<HTMLElement>('[data-cluster-preview-btn]');
        assert.equal(previewBtn?.dataset.cursor, 'pointer');

        const submitBtn = mountEl.querySelector<HTMLElement>('[data-cluster-submit-btn]');
        assert.equal(submitBtn?.dataset.cursor, 'not-allowed');

        panel.destroy();
      });
    });
  });

  describe('RadialProfilesPanel shimmer skeletons, semantic cursors & WCAG targets', () => {
    const src = readUiFile('src/components/RadialProfilesPanel.ts');

    it('uses shared skeletonMarkup helpers for cold 2x2 profile grid and scorecard', () => {
      assert.match(
        src,
        /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
      );
      assert.match(src, /data-rp-cold-skeleton/);
      assert.match(src, /label: 'Computing radial thermodynamic profiles'/);
      assert.match(src, /label: 'Computing cool-core scorecard metrics'/);
      assert.doesNotMatch(src, />Computing profile\.\.\.</);
      assert.doesNotMatch(src, />Loading\.\.\.<|>Loading…</);
    });

    it('applies semantic data-cursor attributes to canvases, controls, and provenance badge', () => {
      const crosshairCanvases = src.match(/data-rp-canvas="[^"]+"\s+data-cursor="crosshair"/g) ?? [];
      assert.equal(crosshairCanvases.length, 4, 'All 4 radial profile canvases must expose data-cursor="crosshair"');
      assert.match(src, /data-rp-sector="all_sky"[\s\S]*?data-cursor="pointer"/);
      assert.match(src, /data-rp-xaxis="r200"[\s\S]*?data-cursor="pointer"/);
      assert.match(src, /data-rp-export="csv"[\s\S]*?data-cursor="pointer"/);
      assert.match(src, /data-rp-export="latex"[\s\S]*?data-cursor="pointer"/);
      assert.match(src, /class="rp-prov"\s+data-cursor="help"/);
    });

    it('preserves >= 24x24px WCAG touch targets, light/dark contrast, and prefers-reduced-motion', () => {
      assert.match(src, /\.rp-seg-btn\s*\{[^}]*min-height:\s*24px;[^}]*min-width:\s*24px;/);
      assert.match(src, /\.rp-export-btn\s*\{[^}]*min-height:\s*24px;[^}]*min-width:\s*24px;/);
      assert.match(src, /\[data-theme='light'\] \.rp-cc-pill\.is-scc/);
      assert.match(src, /\[data-theme='light'\] \.rp-cc-pill\.is-ncc/);
      assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
    });
  });

  describe('Observatory2DInspector shimmer skeletons & #2178 semantic cursors', () => {
    const src = readUiFile('src/components/Observatory2DInspector.ts');

    it('imports shared skeletonMarkup and cursorState helpers and removes raw canvas.style.cursor writes', () => {
      assert.match(src, /import \{ setElementCursor, type CursorToken \} from '\.\.\/lib\/cursorState';/);
      assert.match(src, /import \{ renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/);
      assert.doesNotMatch(src, /canvas\.style\.cursor\s*=/);
      assert.match(src, /label: `Computing \$\{region\.kind\} region statistics`/);
      assert.match(src, /setPvSkeletonVisible\(true, 'Extracting Position-Velocity slit'\)/);
    });

    it('exposes semantic data-cursor tokens across toolbar, drawer canvases, PV panel, and attached canvas', async () => {
      await withDom(async ({ document }) => {
        const inspector = new Observatory2DInspector({
          scopeId: 'test-pro-ux',
          getActiveMap: () => null,
          onRedraw: () => {},
          isHostOpen: () => true,
        });

        const toolBtns = inspector.toolbarEl.querySelectorAll<HTMLElement>('[data-obs2d-tool]');
        assert.ok(toolBtns.length >= 6);
        for (const btn of toolBtns) {
          assert.equal(btn.dataset.cursor, 'pointer');
        }

        const undoBtn = inspector.toolbarEl.querySelector<HTMLElement>('[data-obs2d-undo]');
        const redoBtn = inspector.toolbarEl.querySelector<HTMLElement>('[data-obs2d-redo]');
        const clearBtn = inspector.toolbarEl.querySelector<HTMLElement>('[data-obs2d-clear]');
        assert.equal(undoBtn?.dataset.cursor, 'not-allowed');
        assert.equal(redoBtn?.dataset.cursor, 'not-allowed');
        assert.equal(clearBtn?.dataset.cursor, 'not-allowed');

        const xSpark = inspector.drawerEl.querySelector<HTMLElement>('[data-obs2d-x-spark]');
        const ySpark = inspector.drawerEl.querySelector<HTMLElement>('[data-obs2d-y-spark]');
        const hist = inspector.drawerEl.querySelector<HTMLElement>('[data-obs2d-hist]');
        const pvCanvas = inspector.pvPanelEl.querySelector<HTMLElement>('[data-obs2d-pv-canvas]');
        assert.equal(xSpark?.dataset.cursor, 'crosshair');
        assert.equal(ySpark?.dataset.cursor, 'crosshair');
        assert.equal(hist?.dataset.cursor, 'crosshair');
        assert.equal(pvCanvas?.dataset.cursor, 'crosshair');

        const pvClose = inspector.pvPanelEl.querySelector<HTMLElement>('[data-obs2d-pv-close]');
        assert.equal(pvClose?.dataset.cursor, 'pointer');

        const mapCanvas = document.createElement('canvas');
        const detach = inspector.attachCanvas(mapCanvas, () => ({ x: 0, y: 0, w: 64, h: 64 }));
        assert.equal(mapCanvas.dataset.cursor, 'crosshair');

        // Host-selected pan/zoom cursor (e.g. FitsWorkspace grab/zoom-in) is preserved outside aperture interactions
        mapCanvas.dataset.cursor = 'grab';
        mapCanvas.getBoundingClientRect = () =>
          ({ left: 0, top: 0, width: 64, height: 64, right: 64, bottom: 64, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
        const moveEv = new Event('pointermove', { bubbles: true }) as PointerEvent;
        Object.defineProperties(moveEv, { clientX: { value: 10 }, clientY: { value: 10 } });
        mapCanvas.dispatchEvent(moveEv);
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(mapCanvas.dataset.cursor, 'grab');

        // Adding a region enables Undo and Clear and flips their semantic cursors to pointer
        inspector.addRegion({ kind: 'circle', cx: 20, cy: 20, r: 8 });
        assert.equal(undoBtn?.dataset.cursor, 'pointer');
        assert.equal(clearBtn?.dataset.cursor, 'pointer');

        detach();
        inspector.destroy();
      });
    });
  });

  describe('Shared CSS infrastructure guards', () => {
    it('retains skeleton contrast/reduced-motion and contextual cursor token rules', () => {
      const skeletonCss = readUiFile('src/styles/nonblocking-loading.css');
      assert.match(skeletonCss, /\.cgs-skeleton-stack\b/);
      assert.match(skeletonCss, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
      assert.match(skeletonCss, /@media \(prefers-reduced-motion: reduce\)/);

      const cursorCss = readUiFile('src/styles/contextual-cursors.css');
      for (const token of ['crosshair', 'pointer', 'grab', 'grabbing', 'ew-resize', 'help', 'not-allowed']) {
        assert.ok(
          cursorCss.includes(`[data-cursor="${token}"]`),
          `contextual-cursors.css must define [data-cursor="${token}"]`,
        );
      }
    });
  });
});
