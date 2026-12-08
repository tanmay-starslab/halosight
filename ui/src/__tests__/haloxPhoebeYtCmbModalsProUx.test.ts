import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';

interface ModalSpec {
  name: string;
  file: string;
  expectedCanvases: number;
  expectedTabs: number;
  expectRangeSliders: boolean;
  skeletonLabels: readonly string[];
  coldGuardPattern: RegExp;
  errorStatePattern: RegExp;
}

const MODALS: readonly ModalSpec[] = [
  {
    name: 'HaloxToolkitModal',
    file: 'src/components/HaloxToolkitModal.ts',
    expectedCanvases: 3,
    expectedTabs: 0,
    expectRangeSliders: false,
    skeletonLabels: ['Solving halox halo mass function and bias metrics'],
    coldGuardPattern:
      /if \(!this\.result && !this\.getActiveUpstreamHmfRows\(\)\) \{\s*this\.renderColdSkeletons\(\);\s*\}/,
    errorStatePattern: /private solverError: string \| null = null;/,
  },
  {
    name: 'PhoebeToolkitModal',
    file: 'src/components/PhoebeToolkitModal.ts',
    expectedCanvases: 2,
    expectedTabs: 4,
    expectRangeSliders: true,
    skeletonLabels: ['Synthesizing PHOEBE binary light curve and Roche metrics'],
    coldGuardPattern: /if \(!this\.lastResult\) \{\s*this\.renderColdSkeletons\(\);\s*\}/,
    errorStatePattern: /private lastError: string \| null = null;/,
  },
  {
    name: 'YtWorkbenchModal',
    file: 'src/components/YtWorkbenchModal.ts',
    expectedCanvases: 1,
    expectedTabs: 5,
    expectRangeSliders: false,
    skeletonLabels: [
      'Probing yt and unyt simulation frontends',
      'Browsing local simulation datasets',
      'Inspecting yt dataset metadata',
    ],
    coldGuardPattern: /if \(!this\.browseData\) \{\s*this\.renderColdSkeletons\('browse'\);\s*\}/,
    errorStatePattern: /private browseError: string \| null = null;/,
  },
  {
    name: 'CmbSpectraModal',
    file: 'src/components/CmbSpectraModal.ts',
    expectedCanvases: 6,
    expectedTabs: 4,
    expectRangeSliders: true,
    skeletonLabels: [
      'Computing CMB acoustic geometry and power spectra metrics',
      'Loading derived recombination and acoustic geometry',
      'Loading acoustic Doppler peak atlas',
      'Loading cosmological model survey scorecard',
    ],
    coldGuardPattern: /if \(!this\.data\) \{\s*this\.renderColdSkeletons\(\);\s*\}/,
    errorStatePattern: /private lastError: string \| null = null;/,
  },
];

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 175C HaloX, PHOEBE, yt Workbench & CMB modals Pro-Studio UX', () => {
  for (const modal of MODALS) {
    it(`${modal.name} wires shared shimmer skeletons and terminal error persistence without raw Loading flashes`, () => {
      const src = readUiFile(modal.file);

      assert.match(
        src,
        /import \{[^}]*renderSkeletonCardStack[^}]*\} from '\.\.\/lib\/skeletonMarkup';/,
        `${modal.name} must import shared skeleton helpers from ../lib/skeletonMarkup`,
      );
      assert.match(
        src,
        modal.coldGuardPattern,
        `${modal.name} must guard renderColdSkeletons() so warm updates never blank active results`,
      );
      assert.match(
        src,
        modal.errorStatePattern,
        `${modal.name} must track terminal error state separately so errors never revert to skeletons`,
      );
      assert.match(
        src,
        /private clearColdSkeletonsOnError\(/,
        `${modal.name} must define clearColdSkeletonsOnError() to clear aria-busy skeletons on terminal failure`,
      );
      assert.match(
        src,
        /this\.clearColdSkeletonsOnError\(/,
        `${modal.name} must invoke clearColdSkeletonsOnError() on terminal failure`,
      );

      for (const label of modal.skeletonLabels) {
        assert.ok(
          src.includes(`label: '${label}'`),
          `${modal.name} must include accessible skeleton label "${label}"`,
        );
      }

      assert.doesNotMatch(
        src,
        />Loading…<|>Loading\.\.\.</,
        `${modal.name} must not contain raw Loading… text flashes`,
      );

      assert.doesNotMatch(
        src,
        /aria-busy="true"[^>]*aria-live="polite"|aria-live="polite"[^>]*aria-busy="true"/,
        `${modal.name} must never combine aria-busy="true" directly with aria-live="polite"`,
      );
    });

    it(`${modal.name} applies semantic data-cursor="crosshair" on every canvas and data-cursor="pointer" on interactive controls`, () => {
      const src = readUiFile(modal.file);

      const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
      assert.equal(
        canvasTags.length,
        modal.expectedCanvases,
        `${modal.name} expected ${modal.expectedCanvases} canvas elements, found ${canvasTags.length}`,
      );
      for (const tag of canvasTags) {
        assert.match(
          tag,
          /\bdata-cursor="crosshair"/,
          `${modal.name} canvas missing data-cursor="crosshair": ${tag}`,
        );
      }

      const tabButtons = src.match(/<button\b[^>]*\brole="tab"[^>]*>/g) ?? [];
      assert.equal(
        tabButtons.length,
        modal.expectedTabs,
        `${modal.name} expected ${modal.expectedTabs} tab buttons, found ${tabButtons.length}`,
      );
      for (const tag of tabButtons) {
        assert.match(
          tag,
          /\bdata-cursor="pointer"/,
          `${modal.name} tab button missing data-cursor="pointer": ${tag}`,
        );
      }

      const allButtons = src.match(/<button\b[^>]*>/g) ?? [];
      assert.ok(allButtons.length > 0, `${modal.name} should render interactive buttons`);
      for (const tag of allButtons) {
        assert.match(
          tag,
          /\bdata-cursor="pointer"/,
          `${modal.name} button missing data-cursor="pointer": ${tag}`,
        );
      }

      const selects = src.match(/<select\b[^>]*>/g) ?? [];
      assert.ok(selects.length > 0, `${modal.name} should have interactive select controls`);
      for (const tag of selects) {
        assert.match(
          tag,
          /\bdata-cursor="pointer"/,
          `${modal.name} select missing data-cursor="pointer": ${tag}`,
        );
      }

      const checkboxes = src.match(/<input\b[^>]*\btype="checkbox"[^>]*>/g) ?? [];
      assert.ok(checkboxes.length > 0, `${modal.name} should have interactive checkboxes`);
      for (const tag of checkboxes) {
        assert.match(
          tag,
          /\bdata-cursor="pointer"/,
          `${modal.name} checkbox missing data-cursor="pointer": ${tag}`,
        );
      }

      if (modal.expectRangeSliders) {
        const rangeInputs = src.match(/<input\b[^>]*\btype="range"[^>]*>/g) ?? [];
        assert.ok(rangeInputs.length > 0, `${modal.name} should have interactive range sliders`);
        for (const tag of rangeInputs) {
          assert.match(
            tag,
            /\bdata-cursor="pointer"/,
            `${modal.name} range slider missing data-cursor="pointer": ${tag}`,
          );
        }
      }

      assert.doesNotMatch(
        src,
        /\.style\.cursor\s*=/,
        `${modal.name} must not assign inline style.cursor that fights semantic data-cursor rules`,
      );
    });
  }

  it('adds data-cursor="pointer" to clickable scorecard rows in CmbSpectraModal and browser items in YtWorkbenchModal', () => {
    const cmbSrc = readUiFile('src/components/CmbSpectraModal.ts');
    const ytSrc = readUiFile('src/components/YtWorkbenchModal.ts');

    assert.match(
      cmbSrc,
      /<tr class="cmb-bench-click[^>]*data-cursor="pointer"/,
      'CmbSpectraModal clickable scorecard row must carry data-cursor="pointer"',
    );
    assert.match(
      ytSrc,
      /btn\.setAttribute\('data-cursor', 'pointer'\);/,
      'YtWorkbenchModal dynamically created browser items must carry data-cursor="pointer"',
    );
    assert.match(
      ytSrc,
      /if \(\(err as Error\)\.name === 'AbortError'\) \{\s*if \(gen === this\.loadRequestGen && !this\.loadedDataset\) \{\s*this\.clearColdSkeletonsOnError\('load'\);\s*\}/,
      'YtWorkbenchModal must clear dataset metadata skeleton when a cold load is aborted on close',
    );
  });

  it('produces WCAG-accessible role="status" aria-busy="true" skeleton markup for modal cold-load panes', () => {
    const cardHtml = renderSkeletonCardStack({
      label: 'Solving halox halo mass function and bias metrics',
      cards: [{ titleWidth: 44, lineWidths: [78, 56], compact: true }],
    });
    assert.match(cardHtml, /role="status"/);
    assert.match(cardHtml, /aria-busy="true"/);
    assert.match(cardHtml, /aria-label="Solving halox halo mass function and bias metrics"/);
    assert.match(cardHtml, /aria-hidden="true"/);

    const linesHtml = renderSkeletonLines({
      label: 'Loading derived recombination and acoustic geometry',
      widths: [84, 72, 60],
      compact: true,
    });
    assert.match(linesHtml, /role="status"/);
    assert.match(linesHtml, /aria-busy="true"/);
    assert.match(linesHtml, /aria-label="Loading derived recombination and acoustic geometry"/);
    assert.doesNotMatch(linesHtml, /cgs-skeleton-card/);
  });

  it('preserves shared dark/light contrast, prefers-reduced-motion, and semantic cursor CSS contracts', () => {
    const loadingCss = readUiFile('src/styles/nonblocking-loading.css');
    const cursorCss = readUiFile('src/styles/contextual-cursors.css');

    assert.match(loadingCss, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(loadingCss, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
    assert.match(loadingCss, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
  });
});
