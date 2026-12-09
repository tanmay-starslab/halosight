import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CloudyToolkitModal } from '../components/CloudyToolkitModal';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { withDom } from '../test/domHarness';

interface ModalSpec {
  name: string;
  file: string;
  expectedCanvases: number;
  expectedSkeletonLabels: string[];
  usesLinesHelper: boolean;
  hasTablist: boolean;
  hasRangeOrCheckboxInputs: boolean;
  errorCleanupPattern: RegExp;
}

const CGM_RT_FLAGSHIP_MODALS: readonly ModalSpec[] = [
  {
    name: 'CloudyToolkitModal',
    file: 'src/components/CloudyToolkitModal.ts',
    expectedCanvases: 2,
    expectedSkeletonLabels: [
      'Loading CLOUDY photoionization and cooling telemetry',
      'Loading CLOUDY ionization state table',
      'Generating halosight_cloudy.in input deck',
    ],
    usesLinesHelper: true,
    hasTablist: false,
    hasRangeOrCheckboxInputs: true,
    errorCleanupPattern: /this\.clearColdSkeletons\(\);/,
  },
  {
    name: 'TridentYtToolkitModal',
    file: 'src/components/TridentYtToolkitModal.ts',
    expectedCanvases: 3,
    expectedSkeletonLabels: [
      'Loading yt, Trident, and SALSA synthetic sightline telemetry',
    ],
    usesLinesHelper: false,
    hasTablist: true,
    hasRangeOrCheckboxInputs: false,
    errorCleanupPattern: /if \(this\.errorMsg\)\s*\{\s*panel\.innerHTML = `<div class="tyt-error"/,
  },
  {
    name: 'RascasToolkitModal',
    file: 'src/components/RascasToolkitModal.ts',
    expectedCanvases: 5,
    expectedSkeletonLabels: [
      'Loading RASCAS/COLT resonant-line MCRT telemetry',
      'Generating run_rascas_colt.py script',
      'Generating params_RASCAS.cfg namelist',
    ],
    usesLinesHelper: true,
    hasTablist: true,
    hasRangeOrCheckboxInputs: false,
    errorCleanupPattern: /this\.clearColdSkeletons\(\);/,
  },
  {
    name: 'ArepoSublinkToolkitModal',
    file: 'src/components/ArepoSublinkToolkitModal.ts',
    expectedCanvases: 1,
    expectedSkeletonLabels: [
      'Loading AREPO Voronoi mesh and SubLink merger-tree telemetry',
      'Loading SubLink main-progenitor merger catalog',
      'Generating AREPO and SubLink export scripts',
    ],
    usesLinesHelper: true,
    hasTablist: true,
    hasRangeOrCheckboxInputs: true,
    errorCleanupPattern: /this\.clearColdSkeletons\(\);/,
  },
];

function readComponent(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 175G CGM/RT Flagship Toolkit Modals Pro-Studio UX', () => {
  for (const modal of CGM_RT_FLAGSHIP_MODALS) {
    describe(modal.name, () => {
      const src = readComponent(modal.file);

      it('wires shared shimmer skeletons from skeletonMarkup without raw Loading flashes', () => {
        assert.match(
          src,
          /import \{[^}]*renderSkeletonCardStack[^}]*\} from '\.\.\/lib\/skeletonMarkup';/,
        );
        if (modal.usesLinesHelper) {
          assert.match(
            src,
            /import \{[^}]*renderSkeletonLines[^}]*\} from '\.\.\/lib\/skeletonMarkup';/,
          );
        }

        for (const label of modal.expectedSkeletonLabels) {
          assert.ok(
            src.includes(`label: '${label}'`),
            `${modal.name} must render shimmer skeleton with label "${label}"`,
          );
        }

        assert.doesNotMatch(
          src,
          />Loading…<|>Loading\.\.\.<|Synthesizing light ray and scripts\.\.\./,
        );
      });

      it('clears cold-load skeletons cleanly on terminal errors and never puts aria-busy on aria-live ancestors', () => {
        assert.match(
          src,
          modal.errorCleanupPattern,
          `${modal.name} must clear skeletons cleanly on terminal failure`,
        );
        // Ensure no static markup puts aria-busy="true" directly on a container holding aria-live="polite"
        assert.doesNotMatch(src, /aria-busy="true"[^>]*aria-live="polite"/);
        assert.doesNotMatch(src, /aria-live="polite"[^>]*aria-busy="true"/);
      });

      it('applies semantic data-cursor="crosshair" to every plot canvas', () => {
        const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
        assert.equal(
          canvasTags.length,
          modal.expectedCanvases,
          `${modal.name} expected ${modal.expectedCanvases} plot canvases`,
        );
        for (const tag of canvasTags) {
          assert.match(
            tag,
            /data-cursor="crosshair"/,
            `${modal.name} canvas missing data-cursor="crosshair": ${tag}`,
          );
          assert.match(
            tag,
            /role="img"/,
            `${modal.name} canvas missing role="img": ${tag}`,
          );
        }
      });

      it('applies semantic data-cursor="pointer" to interactive controls, tabs, and selects', () => {
        const buttonTags = src.match(/<button\b[^>]*>/g) ?? [];
        assert.ok(buttonTags.length > 0, `${modal.name} should render interactive buttons`);
        for (const tag of buttonTags) {
          assert.match(
            tag,
            /data-cursor="pointer"/,
            `${modal.name} button missing data-cursor="pointer": ${tag}`,
          );
        }

        const selectTags = src.match(/<select\b[^>]*>/g) ?? [];
        assert.ok(selectTags.length > 0, `${modal.name} should render select controls`);
        for (const tag of selectTags) {
          assert.match(
            tag,
            /data-cursor="pointer"/,
            `${modal.name} select missing data-cursor="pointer": ${tag}`,
          );
        }

        if (modal.hasRangeOrCheckboxInputs) {
          const interactiveInputs =
            src.match(/<input\b[^>]*type="(?:range|checkbox)"[^>]*>/g) ?? [];
          assert.ok(
            interactiveInputs.length > 0,
            `${modal.name} should render interactive range/checkbox inputs`,
          );
          for (const tag of interactiveInputs) {
            assert.match(
              tag,
              /data-cursor="pointer"/,
              `${modal.name} input missing data-cursor="pointer": ${tag}`,
            );
          }
        }
      });

      it('preserves dialog accessibility, focus trap, and roving tablist wiring', () => {
        assert.match(src, /role="dialog"|setAttribute\('role',\s*'dialog'\)/);
        assert.match(src, /aria-modal="true"|setAttribute\('aria-modal',\s*'true'\)/);
        assert.match(src, /ModalFocusTrap/);
        if (modal.hasTablist) {
          assert.match(src, /role="tablist"/);
          assert.match(src, /role="tab"/);
          assert.match(src, /bindRovingTablist/);
        }
      });
    });
  }

  it('produces accessible role=status and aria-busy=true markup for cold-load shimmer skeletons', () => {
    const kpiSkeleton = renderSkeletonCardStack({
      label: 'Loading CLOUDY photoionization and cooling telemetry',
      cards: [{ titleWidth: 44, lineWidths: [78, 56], compact: true }],
    });
    assert.match(kpiSkeleton, /role="status"/);
    assert.match(kpiSkeleton, /aria-busy="true"/);
    assert.match(kpiSkeleton, /aria-hidden="true"/);

    const linesSkeleton = renderSkeletonLines({
      label: 'Generating halosight_cloudy.in input deck',
      widths: [56, 86, 74, 62],
      includeTitle: true,
    });
    assert.match(linesSkeleton, /role="status"/);
    assert.match(linesSkeleton, /aria-busy="true"/);
    assert.match(linesSkeleton, /cgs-skeleton-line--title/);
  });

  it('preserves WCAG >= 24px touch targets, dark/light contrast, reduced-motion, and semantic cursor CSS contracts', () => {
    const cloudySrc = readComponent('src/components/CloudyToolkitModal.ts');
    assert.match(cloudySrc, /\.cloudy-tk-check\s*\{[^}]*min-height:\s*24px;/s);

    const tridentSrc = readComponent('src/components/TridentYtToolkitModal.ts');
    assert.match(tridentSrc, /\.tyt-chip\s*\{[^}]*min-height:\s*24px;/s);

    const arepoSrc = readComponent('src/components/ArepoSublinkToolkitModal.ts');
    assert.match(arepoSrc, /\.arepo-mini-tab\s*\{\s*min-height:\s*24px;\s*\}/);

    const loadingCss = readComponent('src/styles/nonblocking-loading.css');
    assert.match(loadingCss, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(loadingCss, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
    assert.match(loadingCss, /@media \(prefers-reduced-motion: reduce\)/);

    const cursorCss = readComponent('src/styles/contextual-cursors.css');
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
  });

  it('clears cold skeletons in CloudyToolkitModal when the second initial-preset rerun fails', async () => {
    const prevFetch = globalThis.fetch;
    await withDom(async ({ document }) => {
      let modal: {
        open: (opts?: { presetId?: string }) => void;
        close: () => void;
        destroy?: () => void;
      } | null = null;
      try {
        let runCallCount = 0;
        globalThis.fetch = (async (input: string | URL | Request) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (!url.includes('/api/toolkits/cloudy/run')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ available: false, installed: false }),
            } as unknown as Response;
          }
          runCallCount += 1;
          if (runCallCount === 1) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                presets: [
                  {
                    id: 'cgm_cool_cloud',
                    name: 'CGM Cool Cloud',
                    regime: 'CGM',
                    params: {
                      title: 'CGM Cool Cloud',
                      sed: 'hm12',
                      redshift: 0.2,
                      log_nh: -3.0,
                      log_z_sun: -0.5,
                      log_t_eval: 4.3,
                      log_u: null,
                      stop_column_density: 18.5,
                      stop_temperature_k: 4000,
                      include_cmb: true,
                      cosmic_rays: false,
                      grains: false,
                      blackbody_temp_k: 45000,
                      agn_alpha_ox: -1.4,
                      constant_temperature_log: null,
                      t_grid_points: 60,
                    },
                  },
                ],
                elapsed_ms: 1.2,
              }),
            } as unknown as Response;
          }
          return {
            ok: false,
            status: 500,
            json: async () => ({ error: 'preset rerun failed' }),
          } as unknown as Response;
        }) as typeof fetch;

        modal = new CloudyToolkitModal();
        modal.open({ presetId: 'cgm_cool_cloud' });

        for (let i = 0; i < 15; i += 1) {
          await new Promise((r) => setTimeout(r, 10));
        }

        assert.equal(runCallCount, 2, 'expected initial preset discovery followed by preset rerun');
        const root =
          document.querySelector('.cloudy-tk-backdrop') ??
          (modal as unknown as { el?: Element }).el ??
          null;
        assert.ok(root, 'expected CloudyToolkitModal DOM root');
        const statusText = root.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.equal(statusText, 'Error');
        assert.equal(
          root.querySelectorAll('[aria-busy="true"]').length,
          0,
          'cold skeletons must be cleared when preset rerun fails',
        );
        assert.equal(root.querySelector('[data-slot="kpis"]')?.innerHTML ?? '', '');
        assert.equal(root.querySelector('[data-slot="ion-table"]')?.innerHTML ?? '', '');
        assert.equal(root.querySelector('[data-slot="deck"]')?.textContent ?? '', '');
      } finally {
        modal?.close();
        modal?.destroy?.();
        globalThis.fetch = prevFetch;
      }
    });
  });
});
