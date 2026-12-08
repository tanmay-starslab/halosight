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
}

const HIGH_ENERGY_MODALS: readonly ModalSpec[] = [
  {
    name: 'AgnSmbhModal',
    file: 'src/components/AgnSmbhModal.ts',
    expectedCanvases: 10,
    expectedSkeletonLabels: [
      'Loading AGN accretion, reverberation, and SMBH scaling telemetry',
    ],
    usesLinesHelper: false,
  },
  {
    name: 'BlazarNeutrinoModal',
    file: 'src/components/BlazarNeutrinoModal.ts',
    expectedCanvases: 6,
    expectedSkeletonLabels: [
      'Loading multi-messenger blazar and neutrino telemetry',
      'Loading multi-messenger blazar catalog',
      'Computing blazar jet power budget',
      'Loading blazar and IceCube literature references',
    ],
    usesLinesHelper: true,
  },
  {
    name: 'NeutronStarModal',
    file: 'src/components/NeutronStarModal.ts',
    expectedCanvases: 8,
    expectedSkeletonLabels: [
      'Loading relativistic TOV neutron star and pulsar telemetry',
      'Loading pulsar spin-down diagnostics',
      'Computing nuclear EoS scorecard',
      'Computing ISM dispersion and scattering diagnostics',
      'Loading ATNF and McGill pulsar catalog',
    ],
    usesLinesHelper: true,
  },
  {
    name: 'GrbAfterglowModal',
    file: 'src/components/GrbAfterglowModal.ts',
    expectedCanvases: 6,
    expectedSkeletonLabels: [
      'Loading GRB relativistic jet and afterglow telemetry',
      'Loading GRB afterglow benchmarks',
      'Computing GRB relativistic energetics and closure relations',
      'Loading ADS literature references',
    ],
    usesLinesHelper: true,
  },
];

function readComponent(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 172C High-Energy & Compact-Object Modals Pro-Studio UX', () => {
  for (const modal of HIGH_ENERGY_MODALS) {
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
        assert.match(src, /this\.renderColdSkeletons\(\);/);

        for (const label of modal.expectedSkeletonLabels) {
          assert.ok(
            src.includes(`label: '${label}'`),
            `${modal.name} must render shimmer skeleton with label "${label}"`,
          );
        }

        assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.<|Loading ADS references\.\.\./);
        if (src.includes('benchAbortCtrl')) {
          assert.match(
            src,
            /if \(!this\.benchmarks && this\.benchAbortCtrl !== null\)/,
            `${modal.name} must gate benchmark skeletons on an active benchmark request`,
          );
        }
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

      it('applies semantic data-cursor="pointer" to interactive controls, tabs, and clickable rows', () => {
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

        const clickableRows = src.match(/<tr\b[^>]*row-click[^>]*>/g) ?? [];
        for (const tag of clickableRows) {
          assert.match(
            tag,
            /data-cursor="pointer"/,
            `${modal.name} clickable table row missing data-cursor="pointer": ${tag}`,
          );
        }
      });

      it('preserves dialog accessibility, roving tablist, and focus trap wiring', () => {
        assert.match(src, /role="dialog"/);
        assert.match(src, /aria-modal="true"/);
        assert.match(src, /role="tablist"/);
        assert.match(src, /role="tab"/);
        assert.match(src, /ModalFocusTrap/);
        assert.match(src, /bindRovingTablist/);
      });
    });
  }

  it('produces accessible role=status and aria-busy=true markup for cold-load shimmer skeletons', () => {
    const kpiSkeleton = renderSkeletonCardStack({
      label: 'Loading AGN accretion, reverberation, and SMBH scaling telemetry',
      cards: [{ titleWidth: 42, lineWidths: [78, 56], compact: true }],
    });
    assert.match(kpiSkeleton, /role="status"/);
    assert.match(kpiSkeleton, /aria-busy="true"/);
    assert.match(kpiSkeleton, /aria-hidden="true"/);

    const linesSkeleton = renderSkeletonLines({
      label: 'Loading ADS literature references',
      widths: [60, 88, 74, 62],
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
