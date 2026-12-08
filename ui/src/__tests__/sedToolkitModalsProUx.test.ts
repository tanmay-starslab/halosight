import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';

interface ModalSpec {
  name: string;
  file: string;
  expectedCanvases: number;
  expectedSkeletonLabels: string[];
  usesLinesHelper: boolean;
  hasTablist: boolean;
  coldResultGuard: RegExp;
  errorCleanupCalls: number;
}

const SED_TOOLKIT_MODALS: readonly ModalSpec[] = [
  {
    name: 'BagpipesToolkitModal',
    file: 'src/components/BagpipesToolkitModal.ts',
    expectedCanvases: 3,
    expectedSkeletonLabels: [
      'Computing Bagpipes spectro-photometric diagnostics',
      'Synthesizing Bagpipes broadband photometry table',
      'Computing Bagpipes Laplace posterior summary',
    ],
    usesLinesHelper: true,
    hasTablist: true,
    coldResultGuard: /if \(!this\.data\)\s*\{\s*this\.renderColdSkeletons\(\);\s*\}/,
    errorCleanupCalls: 1,
  },
  {
    name: 'ProspectorToolkitModal',
    file: 'src/components/ProspectorToolkitModal.ts',
    expectedCanvases: 2,
    expectedSkeletonLabels: [
      'Computing Prospector Bayesian SED diagnostics',
      'Synthesizing Prospector broadband photometry table',
      'Computing Prospector Laplace posterior summary',
    ],
    usesLinesHelper: false,
    hasTablist: true,
    coldResultGuard: /if \(!this\.result\)\s*\{\s*this\.renderColdSkeletons\(\);\s*\}/,
    errorCleanupCalls: 1,
  },
  {
    name: 'CigaleToolkitModal',
    file: 'src/components/CigaleToolkitModal.ts',
    expectedCanvases: 1,
    expectedSkeletonLabels: [
      'Synthesizing CIGALE UV-to-radio energy-balance diagnostics',
      'Synthesizing CIGALE panchromatic photometry table',
    ],
    usesLinesHelper: true,
    hasTablist: false,
    coldResultGuard: /if \(!this\.data\)\s*\{\s*this\.renderColdSkeletons\(\);\s*\}/,
    errorCleanupCalls: 1,
  },
  {
    name: 'DspsToolkitModal',
    file: 'src/components/DspsToolkitModal.ts',
    expectedCanvases: 1,
    expectedSkeletonLabels: [
      'Evaluating DSPS Diffstar SFH and SSP diagnostics',
      'Synthesizing DSPS photometry and analytic gradients table',
    ],
    usesLinesHelper: true,
    hasTablist: true,
    coldResultGuard: /if \(!this\.lastResult\)\s*\{\s*this\.renderColdSkeletons\(\);\s*\}/,
    errorCleanupCalls: 2,
  },
];

function readComponent(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 176B SED & Stellar-Population Toolkit Modals Pro-Studio UX', () => {
  for (const modal of SED_TOOLKIT_MODALS) {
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
        assert.match(src, /private renderColdSkeletons\(\): void/);
        assert.match(src, modal.coldResultGuard);

        for (const label of modal.expectedSkeletonLabels) {
          assert.ok(
            src.includes(`label: '${label}'`),
            `${modal.name} must render shimmer skeleton with label "${label}"`,
          );
        }

        assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);
      });

      it('clears cold skeletons cleanly on error paths and never sets aria-busy on aria-live ancestors', () => {
        assert.match(src, /private clearColdSkeletonsOnError\(\): void/);
        const cleanupMatches = src.match(/this\.clearColdSkeletonsOnError\(\);/g) ?? [];
        assert.equal(
          cleanupMatches.length,
          modal.errorCleanupCalls,
          `${modal.name} expected ${modal.errorCleanupCalls} error-path skeleton cleanup call(s)`,
        );
        assert.doesNotMatch(
          src,
          /aria-busy="true"[^>]*aria-live="polite"|aria-live="polite"[^>]*aria-busy="true"/,
        );
      });

      it('applies semantic data-cursor="crosshair" to every plot canvas', () => {
        const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
        assert.equal(
          canvasTags.length,
          modal.expectedCanvases,
          `${modal.name} expected ${modal.expectedCanvases} plot canvas(es)`,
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

      it('applies semantic data-cursor="pointer" to interactive controls and tabs', () => {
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
        assert.ok(selectTags.length > 0, `${modal.name} should render preset/model select(s)`);
        for (const tag of selectTags) {
          assert.match(
            tag,
            /data-cursor="pointer"/,
            `${modal.name} select missing data-cursor="pointer": ${tag}`,
          );
        }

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
      });

      it('preserves dialog accessibility, focus trap, and roving tablist wiring', () => {
        assert.ok(
          /role="dialog"/.test(src) || /setAttribute\('role',\s*'dialog'\)/.test(src),
          `${modal.name} must expose role="dialog"`,
        );
        assert.ok(
          /aria-modal="true"/.test(src) || /setAttribute\('aria-modal',\s*'true'\)/.test(src),
          `${modal.name} must expose aria-modal="true"`,
        );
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
      label: 'Computing Bagpipes spectro-photometric diagnostics',
      cards: [{ titleWidth: 42, lineWidths: [74, 56], compact: true }],
    });
    assert.match(kpiSkeleton, /role="status"/);
    assert.match(kpiSkeleton, /aria-busy="true"/);
    assert.match(kpiSkeleton, /aria-hidden="true"/);

    const linesSkeleton = renderSkeletonLines({
      label: 'Synthesizing DSPS photometry and analytic gradients table',
      widths: [64, 88, 76, 82],
      includeTitle: true,
    });
    assert.match(linesSkeleton, /role="status"/);
    assert.match(linesSkeleton, /aria-busy="true"/);
    assert.match(linesSkeleton, /cgs-skeleton-line--title/);
  });

  it('preserves dark/light contrast, reduced-motion, and semantic cursor CSS contracts', () => {
    const loadingCss = readComponent('src/styles/nonblocking-loading.css');
    assert.match(loadingCss, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(loadingCss, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
    assert.match(loadingCss, /@media \(prefers-reduced-motion: reduce\)/);

    const cursorCss = readComponent('src/styles/contextual-cursors.css');
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
  });
});
