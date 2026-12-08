import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PynebToolkitModal } from '../components/PynebToolkitModal';
import { RockstarToolkitModal } from '../components/RockstarToolkitModal';
import { PynbodyToolkitModal } from '../components/PynbodyToolkitModal';
import { RamsesToolkitModal } from '../components/RamsesToolkitModal';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

interface MockSlot {
  hidden: boolean;
  innerHTML: string;
  textContent: string;
  dataset: Record<string, string>;
  classList: {
    toggle: () => void;
    add: () => void;
    remove: () => void;
  };
  setAttribute: () => void;
  removeAttribute: () => void;
  querySelector: (sel: string) => MockSlot | null;
  querySelectorAll: () => MockSlot[];
}

function makeMockSlot(): MockSlot {
  const slot: MockSlot = {
    hidden: true,
    innerHTML: '',
    textContent: '',
    dataset: {},
    classList: {
      toggle: () => {},
      add: () => {},
      remove: () => {},
    },
    setAttribute: () => {},
    removeAttribute: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return slot;
}

describe('Wave 174E simulation & nebular toolkit modals shimmer skeletons & semantic cursors', () => {
  it('PynebToolkitModal wires shimmer skeletons, semantic cursors, and WCAG touch targets', () => {
    const src = readUiFile('src/components/PynebToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-pyneb-canvas\s+data-cursor="crosshair"/);
    assert.match(src, /data-pyneb-close\s+data-cursor="pointer"/);
    assert.match(src, /data-pyneb-run\s+data-cursor="pointer"/);
    assert.match(src, /data-pyneb-tab="diagnostics"\s+data-cursor="pointer"/);
    assert.match(src, /data-pyneb-tab="abundances"\s+data-cursor="pointer"/);
    assert.match(src, /data-pyneb-tab="script"\s+data-cursor="pointer"/);
    assert.match(src, /data-pyneb-dl-py\s+data-cursor="pointer"/);
    assert.match(src, /\.pyneb-tab-btn\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.match(src, /\.pyneb-btn\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.doesNotMatch(src, /style="[^"]*cursor:/);
    assert.doesNotMatch(src, />Loading\.\.\.<|>Loading…</);
  });

  it('PynebToolkitModal.renderMain renders accessible shimmer skeletons during cold loading', () => {
    const mainSlot = makeMockSlot();
    const tabbarSlot = makeMockSlot();
    const badgeSlot = makeMockSlot();
    const modal = Object.create(PynebToolkitModal.prototype) as Record<string, unknown>;
    modal.el = {
      querySelector: (sel: string) => {
        if (sel === '[data-pyneb-main]') return mainSlot;
        if (sel === '[data-pyneb-tabbar]') return tabbarSlot;
        if (sel === '[data-pyneb-engine-badge]') return badgeSlot;
        return null;
      },
      querySelectorAll: () => [],
    };
    modal._rovingTablistCleanups = [];
    modal.req = { engine_mode: 'native_rust' };
    modal.data = null;
    modal.loading = true;
    modal.errorMsg = null;
    modal.realToolsBar = null;

    const origDoc = globalThis.document;
    const origWin = globalThis.window;
    (globalThis as Record<string, unknown>).document = { activeElement: null };
    (globalThis as Record<string, unknown>).window = { requestAnimationFrame: () => 0 };

    try {
      const renderMain = (modal as unknown as { renderMain: () => void }).renderMain.bind(modal);

      modal.activeTab = 'diagnostics';
      renderMain();
      assert.match(mainSlot.innerHTML, /class="cgs-skeleton-stack"/);
      assert.match(mainSlot.innerHTML, /role="status"/);
      assert.match(mainSlot.innerHTML, /aria-busy="true"/);
      assert.match(mainSlot.innerHTML, /aria-label="Solving PyNeb nebular diagnostics"/);

      modal.activeTab = 'abundances';
      renderMain();
      assert.match(mainSlot.innerHTML, /aria-label="Computing PyNeb ionic abundances"/);

      modal.activeTab = 'script';
      renderMain();
      assert.match(mainSlot.innerHTML, /aria-label="Generating run_pyneb\.py and BibTeX"/);
    } finally {
      (globalThis as Record<string, unknown>).document = origDoc;
      (globalThis as Record<string, unknown>).window = origWin;
    }
  });

  it('RockstarToolkitModal wires shimmer skeletons, crosshair canvases, and pointer controls', () => {
    const src = readUiFile('src/components/RockstarToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-canvas="phase"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="shmf"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="mah"\s+data-cursor="crosshair"/);
    assert.match(src, /data-tab="phase"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="shmf"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="mah"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="catalog"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="run"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="close"\s+data-cursor="pointer"/);
    assert.match(src, /\.rockstar-tk-btn\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.match(src, /\.rockstar-tk-tab\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.doesNotMatch(src, /style="[^"]*cursor:/);
  });

  it('RockstarToolkitModal.setColdLoading populates and clears accessible shimmer skeletons', () => {
    const slots: Record<string, MockSlot> = {
      'phase-skeleton': makeMockSlot(),
      'shmf-skeleton': makeMockSlot(),
      'mah-skeleton': makeMockSlot(),
      'catalog-rows': makeMockSlot(),
    };
    const modal = Object.create(RockstarToolkitModal.prototype) as Record<string, unknown>;
    modal.backdrop = {
      querySelector: (sel: string) => {
        const m = sel.match(/\[data-slot="([^"]+)"\]/);
        return m ? (slots[m[1]] ?? null) : null;
      },
    };

    const setColdLoading = (
      modal as unknown as { setColdLoading: (active: boolean) => void }
    ).setColdLoading.bind(modal);

    setColdLoading(true);
    assert.equal(slots['phase-skeleton'].hidden, false);
    assert.match(slots['phase-skeleton'].innerHTML, /class="cgs-skeleton-stack"/);
    assert.match(slots['phase-skeleton'].innerHTML, /role="status"/);
    assert.match(slots['phase-skeleton'].innerHTML, /aria-busy="true"/);
    assert.match(
      slots['phase-skeleton'].innerHTML,
      /aria-label="Running 6D phase-space ROCKSTAR halo finder"/,
    );
    assert.match(slots['catalog-rows'].innerHTML, /aria-label="Loading ROCKSTAR halo catalog"/);

    setColdLoading(false);
    assert.equal(slots['phase-skeleton'].hidden, true);
    assert.equal(slots['phase-skeleton'].innerHTML, '');
    assert.equal(slots['shmf-skeleton'].hidden, true);
    assert.equal(slots['mah-skeleton'].hidden, true);
    assert.equal(slots['catalog-rows'].innerHTML, '');
  });

  it('PynbodyToolkitModal wires shimmer skeletons, crosshair canvases, and pointer controls', () => {
    const src = readUiFile('src/components/PynbodyToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-canvas="vcirc"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="toomre"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="circ"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="tangos-mass"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="tangos-dt"\s+data-cursor="crosshair"/);
    assert.match(src, /data-tab="profiles"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="circularity"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="tangos"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="export"\s+data-cursor="pointer"/);
    assert.match(src, /data-preset="nihao_mw"\s+data-cursor="pointer"/);
    assert.match(src, /\.pynbody-tk-btn\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.match(src, /\.pynbody-tk-tab\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.doesNotMatch(src, /style="[^"]*cursor:/);
  });

  it('PynbodyToolkitModal.setColdLoading populates and clears accessible shimmer skeletons', () => {
    const slots: Record<string, MockSlot> = {
      'vcirc-skeleton': makeMockSlot(),
      'toomre-skeleton': makeMockSlot(),
      'circ-skeleton': makeMockSlot(),
      'tangos-mass-skeleton': makeMockSlot(),
      'tangos-dt-skeleton': makeMockSlot(),
      'alignment-table': makeMockSlot(),
    };
    const modal = Object.create(PynbodyToolkitModal.prototype) as Record<string, unknown>;
    modal.backdrop = {
      querySelector: (sel: string) => {
        const m = sel.match(/\[data-slot="([^"]+)"\]/);
        return m ? (slots[m[1]] ?? null) : null;
      },
    };

    const setColdLoading = (
      modal as unknown as { setColdLoading: (active: boolean) => void }
    ).setColdLoading.bind(modal);

    setColdLoading(true);
    assert.equal(slots['vcirc-skeleton'].hidden, false);
    assert.match(slots['vcirc-skeleton'].innerHTML, /class="cgs-skeleton-stack"/);
    assert.match(slots['vcirc-skeleton'].innerHTML, /role="status"/);
    assert.match(slots['vcirc-skeleton'].innerHTML, /aria-busy="true"/);
    assert.match(
      slots['alignment-table'].innerHTML,
      /aria-label="Computing angular momentum alignment diagnostics"/,
    );

    setColdLoading(false);
    assert.equal(slots['vcirc-skeleton'].hidden, true);
    assert.equal(slots['vcirc-skeleton'].innerHTML, '');
    assert.equal(slots['tangos-dt-skeleton'].hidden, true);
    assert.equal(slots['alignment-table'].innerHTML, '');
  });

  it('RamsesToolkitModal wires shimmer skeletons, crosshair canvas, and pointer controls', () => {
    const src = readUiFile('src/components/RamsesToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /class="ramses-canvas"\s+data-cursor="crosshair"/);
    assert.match(src, /data-plot-tab="octree"\s+data-cursor="pointer"/);
    assert.match(src, /data-plot-tab="jeans"\s+data-cursor="pointer"/);
    assert.match(src, /data-plot-tab="mach"\s+data-cursor="pointer"/);
    assert.match(src, /data-export-tab="nml"\s+data-cursor="pointer"/);
    assert.match(src, /data-export-tab="pymses"\s+data-cursor="pointer"/);
    assert.match(src, /data-export-tab="bibtex"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="close"\s+data-cursor="pointer"/);
    assert.match(src, /\.ramses-btn\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.match(src, /\.ramses-tab\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.doesNotMatch(src, /style="[^"]*cursor:/);
  });

  it('RamsesToolkitModal.setColdLoading populates and clears accessible shimmer skeletons', () => {
    const roles: Record<string, MockSlot> = {
      'plot-skeleton': makeMockSlot(),
      kpi: makeMockSlot(),
      'octree-table': makeMockSlot(),
    };
    const modal = Object.create(RamsesToolkitModal.prototype) as Record<string, unknown>;
    modal.root = {
      querySelector: (sel: string) => {
        const m = sel.match(/\[data-role="([^"]+)"\]/);
        return m ? (roles[m[1]] ?? null) : null;
      },
    };

    const setColdLoading = (
      modal as unknown as { setColdLoading: (active: boolean) => void }
    ).setColdLoading.bind(modal);

    setColdLoading(true);
    assert.equal(roles['plot-skeleton'].hidden, false);
    assert.match(roles['plot-skeleton'].innerHTML, /class="cgs-skeleton-stack"/);
    assert.match(roles['plot-skeleton'].innerHTML, /role="status"/);
    assert.match(roles['plot-skeleton'].innerHTML, /aria-busy="true"/);
    assert.match(
      roles['plot-skeleton'].innerHTML,
      /aria-label="Rendering RAMSES AMR diagnostic plot"/,
    );
    assert.match(roles.kpi.innerHTML, /aria-label="Computing RAMSES AMR summary metrics"/);
    assert.match(
      roles['octree-table'].innerHTML,
      /aria-label="Loading RAMSES AMR octree levels"/,
    );

    setColdLoading(false);
    assert.equal(roles['plot-skeleton'].hidden, true);
    assert.equal(roles['plot-skeleton'].innerHTML, '');
    assert.equal(roles.kpi.innerHTML, '');
    assert.equal(roles['octree-table'].innerHTML, '');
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
