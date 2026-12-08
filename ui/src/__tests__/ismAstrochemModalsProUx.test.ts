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
  skeletonLabels: readonly string[];
  coldGuardPattern: RegExp;
}

const MODALS: readonly ModalSpec[] = [
  {
    name: 'PdrAstrochemModal',
    file: 'src/components/PdrAstrochemModal.ts',
    expectedCanvases: 6,
    expectedTabs: 4,
    skeletonLabels: [
      'Solving PDR and XDR astrochemistry metrics',
      'Loading astrochemical benchmark environments',
      'Loading alpha_CO molecular gas scorecard',
      'Loading ADS astrochemistry bibliography',
    ],
    coldGuardPattern: /if \(!this\.data\) \{\s*this\.renderColdSkeletons\(\);\s*\}/,
  },
  {
    name: 'DustPolarizationModal',
    file: 'src/components/DustPolarizationModal.ts',
    expectedCanvases: 9,
    expectedTabs: 4,
    skeletonLabels: [
      'Synthesizing dust polarization and magnetic field metrics',
      'Loading DCF and ST21 density shell comparison',
      'Loading observatory polarimetric benchmarks',
    ],
    coldGuardPattern: /if \(!this\.synthData \|\| !this\.hroDcfData\) \{\s*this\.renderColdSkeletons\(\);\s*\}/,
  },
  {
    name: 'ProtoDiskModal',
    file: 'src/components/ProtoDiskModal.ts',
    expectedCanvases: 9,
    expectedTabs: 4,
    skeletonLabels: [
      'Synthesizing protoplanetary disk metrics',
      'Loading planet-carved gap table',
      'Loading chemical snowline inventory',
      'Loading ALMA DSHARP and MAPS disk benchmarks',
    ],
    coldGuardPattern: /if \(!this\.data\) \{\s*this\.renderColdSkeletons\(\);\s*\}/,
  },
  {
    name: 'RadexToolkitModal',
    file: 'src/components/RadexToolkitModal.ts',
    expectedCanvases: 2,
    expectedTabs: 3,
    skeletonLabels: [
      'Solving RADEX statistical equilibrium metrics',
      'Loading molecular line transition table',
    ],
    coldGuardPattern: /if \(!this\.result\) \{\s*this\.renderColdSkeletons\(\);\s*\}/,
  },
];

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 172D ISM, Dust & Astrochemistry modals Pro-Studio UX', () => {
  for (const modal of MODALS) {
    it(`${modal.name} wires shared shimmer skeletons for cold-load states without raw Loading flashes`, () => {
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
        /private clearColdSkeletonsOnError\(\): void/,
        `${modal.name} must define clearColdSkeletonsOnError() to clear aria-busy skeletons on terminal failure`,
      );
      assert.match(
        src,
        /this\.clearColdSkeletonsOnError\(\);/,
        `${modal.name} must clear cold-load skeletons on terminal fetch failure`,
      );

      for (const label of modal.skeletonLabels) {
        assert.ok(
          src.includes(`label: '${label}'`),
          `${modal.name} must include accessible skeleton label "${label}"`,
        );
      }

      assert.doesNotMatch(
        src,
        />Loading…<|>Loading\.\.\.<|Loading ADS bibliography\.\.\./,
        `${modal.name} must not contain raw Loading… text flashes`,
      );
    });

    it(`${modal.name} applies semantic data-cursor="crosshair" on every canvas and data-cursor="pointer" on every tab/control`, () => {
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

      const rangeInputs = src.match(/<input\b[^>]*\btype="range"[^>]*>/g) ?? [];
      assert.ok(rangeInputs.length > 0, `${modal.name} should have interactive range sliders`);
      for (const tag of rangeInputs) {
        assert.match(
          tag,
          /\bdata-cursor="pointer"/,
          `${modal.name} range slider missing data-cursor="pointer": ${tag}`,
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

      assert.doesNotMatch(
        src,
        /\.style\.cursor\s*=/,
        `${modal.name} must not assign inline style.cursor that fights semantic data-cursor rules`,
      );
    });
  }

  it('adds data-cursor="pointer" to clickable benchmark table rows in PdrAstrochemModal and ProtoDiskModal', () => {
    const pdrSrc = readUiFile('src/components/PdrAstrochemModal.ts');
    const pdiskSrc = readUiFile('src/components/ProtoDiskModal.ts');

    assert.match(
      pdrSrc,
      /<tr class="pdr-row-click[^>]*data-cursor="pointer"/,
      'PdrAstrochemModal clickable benchmark row must carry data-cursor="pointer"',
    );
    assert.match(
      pdiskSrc,
      /data-load-preset=[^>]*data-cursor="pointer"/,
      'ProtoDiskModal clickable benchmark row must carry data-cursor="pointer"',
    );
  });

  it('produces WCAG-accessible role="status" aria-busy="true" skeleton markup for ISM/astrochemistry panels', () => {
    const cardHtml = renderSkeletonCardStack({
      label: 'Solving PDR and XDR astrochemistry metrics',
      cards: [{ titleWidth: 42, lineWidths: [76, 54], compact: true }],
    });
    assert.match(cardHtml, /role="status"/);
    assert.match(cardHtml, /aria-busy="true"/);
    assert.match(cardHtml, /aria-label="Solving PDR and XDR astrochemistry metrics"/);
    assert.match(cardHtml, /aria-hidden="true"/);

    const linesHtml = renderSkeletonLines({
      label: 'Loading ADS astrochemistry bibliography',
      widths: [86, 72, 64],
      compact: true,
    });
    assert.match(linesHtml, /role="status"/);
    assert.match(linesHtml, /aria-busy="true"/);
    assert.match(linesHtml, /aria-label="Loading ADS astrochemistry bibliography"/);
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
