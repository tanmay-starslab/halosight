import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  LABS_HUB_CATALOG,
  LABS_HUB_CATEGORIES,
  LABS_HUB_PANEL_ID,
  filterLabsHubEntries,
  labsHubTabId,
  resolveFocusTrapTarget,
} from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const NON_LAB_PALETTE_OPENERS = new Set([
  'onOpenSettings',
  'onOpenShortcuts',
  'onOpenLabsHub',
  'onOpenDocs',
]);

describe('LabsHubModal catalog completeness and invariants', () => {
  it('registers every lab opener from CommandPaletteActions with zero missing labs', () => {
    const cpSrc = src('components/CommandPalette.ts');
    const ifaceMatch = cpSrc.match(/export interface CommandPaletteActions \{([\s\S]*?)\n\}/);
    assert.ok(ifaceMatch, 'CommandPaletteActions interface not found');

    const paletteLabOpeners = Array.from(
      ifaceMatch[1].matchAll(/^\s*(onOpen[A-Za-z0-9_]+)\??:/gm),
      (m) => m[1],
    ).filter((name) => !NON_LAB_PALETTE_OPENERS.has(name));

    const hubActionKeys = new Set<string>(LABS_HUB_CATALOG.map((entry) => entry.actionKey));

    for (const opener of paletteLabOpeners) {
      assert.ok(
        hubActionKeys.has(opener),
        `CommandPalette lab opener "${opener}" is missing from LABS_HUB_CATALOG`,
      );
    }

    assert.ok(
      hubActionKeys.has('onToggleNotebookConsole'),
      'Notebook Console toggle is missing from LABS_HUB_CATALOG',
    );
    assert.ok(
      hubActionKeys.has('onOpenIonZoom'),
      'Ion Zoom opener is missing from LABS_HUB_CATALOG',
    );
    assert.ok(
      hubActionKeys.has('onOpenHdf5'),
      'Open Simulation & TNG opener is missing from LABS_HUB_CATALOG',
    );
  });

  it('wires every catalog actionKey inside main.ts LabsHubModal options and registers modalManager', () => {
    const mainSrc = src('main.ts');
    const hubMatch = mainSrc.match(
      /const labsHubModalOptions:\s*LabsHubModalOptions\s*=\s*\{([\s\S]*?)\n  \};/,
    );
    assert.ok(hubMatch, 'labsHubModalOptions not found in main.ts');

    const wiredKeys = new Set(
      Array.from(hubMatch[1].matchAll(/^\s*([A-Za-z0-9_]+)\s*:/gm), (m) => m[1]),
    );

    for (const entry of LABS_HUB_CATALOG) {
      assert.ok(
        wiredKeys.has(entry.actionKey),
        `LABS_HUB_CATALOG actionKey "${entry.actionKey}" (${entry.title}) is not wired in main.ts`,
      );
    }

    assert.match(mainSrc, /createLazyModal\(\s*'labsHub'/);
  });

  it('has unique IDs, unique actionKeys, and non-empty categories', () => {
    const ids = new Set<string>();
    const keys = new Set<string>();
    for (const entry of LABS_HUB_CATALOG) {
      assert.ok(!ids.has(entry.id), `Duplicate lab id: ${entry.id}`);
      assert.ok(!keys.has(entry.actionKey), `Duplicate actionKey: ${entry.actionKey}`);
      ids.add(entry.id);
      keys.add(entry.actionKey);
    }

    assert.equal(LABS_HUB_CATEGORIES.length, 6, 'Expected All + 5 science/compute categories');
    for (const cat of LABS_HUB_CATEGORIES) {
      if (cat.id === 'all') continue;
      const count = LABS_HUB_CATALOG.filter((e) => e.category === cat.id).length;
      assert.ok(count > 0, `Category "${cat.id}" has zero entries`);
    }
  });

  it('contains zero dot separators in category labels, titles, and descriptions', () => {
    const forbidden = ['\u00b7', '\u2022'];
    for (const cat of LABS_HUB_CATEGORIES) {
      for (const ch of forbidden) {
        assert.ok(!cat.label.includes(ch), `Forbidden dot separator in category "${cat.label}"`);
      }
    }
    for (const entry of LABS_HUB_CATALOG) {
      for (const ch of forbidden) {
        assert.ok(!entry.title.includes(ch), `Forbidden dot separator in title "${entry.title}"`);
        assert.ok(
          !entry.description.includes(ch),
          `Forbidden dot separator in description for "${entry.title}": ${entry.description}`,
        );
      }
    }
  });

  it('filters entries cleanly by category and multi-token search query', () => {
    const all = filterLabsHubEntries(LABS_HUB_CATALOG, 'all', '');
    assert.equal(all.length, LABS_HUB_CATALOG.length);

    const cgm = filterLabsHubEntries(LABS_HUB_CATALOG, 'cgm-spectroscopy', '');
    assert.ok(cgm.length > 0 && cgm.every((e) => e.category === 'cgm-spectroscopy'));

    const voigt = filterLabsHubEntries(LABS_HUB_CATALOG, 'all', 'voigt aod');
    assert.equal(voigt.length, 1);
    assert.equal(voigt[0].id, 'voigt-lab');

    const slurm = filterLabsHubEntries(LABS_HUB_CATALOG, 'data-compute', 'slurm');
    assert.equal(slurm.length, 1);
    assert.equal(slurm[0].id, 'remote-compute');

    const crossCategoryEmpty = filterLabsHubEntries(LABS_HUB_CATALOG, 'high-energy', 'voigt');
    assert.equal(crossCategoryEmpty.length, 0);
  });
});

describe('Left Sidebar Quick Shortcuts', () => {
  it('removes redundant Atlas header and duplicate shortcuts, providing customizable Quick Shortcuts', () => {
    const railSrc = src('components/ScaleRail.ts');
    const storeSrc = src('state/shortcutsStore.ts');
    assert.ok(
      !railSrc.includes('Open Simulation'),
      'Duplicate Open Simulation button should be removed from ScaleRail.ts',
    );
    assert.ok(
      !railSrc.includes('data-slot="atlas-title"'),
      'Redundant Atlas header banner should be removed from ScaleRail.ts',
    );
    assert.ok(
      !railSrc.includes('rail-explore-panel'),
      'Duplicate hardcoded Explore & Labs section should be removed from ScaleRail.ts',
    );
    assert.ok(
      !railSrc.includes('All Labs') && railSrc.includes('data-action="customize-shortcuts"'),
      'ScaleRail keeps Customize; the Labs Hub opens from the header Labs button, not an All Labs copy',
    );
    for (const defaultId of [
      'voigt-lab',
      'ion-zoom',
      'blind-finder',
      'multisim-compare',
      'remote-compute',
    ]) {
      assert.ok(
        storeSrc.includes(`'${defaultId}'`),
        `Missing default quick shortcut "${defaultId}" in shortcutsStore.ts`,
      );
    }
  });
});

describe('LabsHubModal WCAG 2.2 AA ARIA linkage and focus trap', () => {
  it('wires tablist <-> tabpanel ARIA linkage and polite live region on count badge', () => {
    assert.equal(LABS_HUB_PANEL_ID, 'labs-hub-panel');
    for (const cat of LABS_HUB_CATEGORIES) {
      assert.equal(labsHubTabId(cat.id), `labs-hub-tab-${cat.id}`);
    }

    const modalSrc = src('components/LabsHubModal.ts');
    assert.ok(modalSrc.includes('id="${labsHubTabId(cat.id)}"'), 'Category tabs must have id="labs-hub-tab-<cat>"');
    assert.ok(modalSrc.includes('aria-controls="${LABS_HUB_PANEL_ID}"'), 'Category tabs must reference aria-controls="labs-hub-panel"');
    assert.ok(modalSrc.includes('id="${LABS_HUB_PANEL_ID}"'), 'Body panel must have id="labs-hub-panel"');
    assert.ok(modalSrc.includes('role="tabpanel"'), 'Body panel must have role="tabpanel"');
    assert.ok(
      modalSrc.includes('aria-labelledby="${labsHubTabId(this.activeCategory)}"'),
      'Body panel must initialize aria-labelledby to active tab id',
    );
    assert.ok(
      modalSrc.includes("this.bodyEl.setAttribute('aria-labelledby', labsHubTabId(this.activeCategory))"),
      'syncTabs() must update aria-labelledby on category switch',
    );
    assert.ok(
      modalSrc.includes('data-slot="count" aria-live="polite" aria-atomic="true"'),
      'Count badge must declare aria-live="polite" aria-atomic="true"',
    );
  });

  it('traps Tab and Shift+Tab focus within .labs-hub-window', () => {
    const items = ['search', 'close', 'tab-all', 'card-1'];

    // Forward Tab on last element wraps to first
    assert.equal(resolveFocusTrapTarget(items, 'card-1', true, false), 'search');
    // Shift+Tab on first element wraps to last
    assert.equal(resolveFocusTrapTarget(items, 'search', true, true), 'card-1');
    // Interior elements allow normal browser tab traversal
    assert.equal(resolveFocusTrapTarget(items, 'close', true, false), null);
    assert.equal(resolveFocusTrapTarget(items, 'tab-all', true, true), null);
    // Focus outside modal or null is pulled back inside
    assert.equal(resolveFocusTrapTarget(items, 'outside', false, false), 'search');
    assert.equal(resolveFocusTrapTarget(items, 'outside', false, true), 'card-1');
    assert.equal(resolveFocusTrapTarget(items, null, false, false), 'search');
    // Single focusable stays pinned
    assert.equal(resolveFocusTrapTarget(['only'], 'only', true, false), 'only');
    assert.equal(resolveFocusTrapTarget(['only'], 'only', true, true), 'only');
    // Empty focusables fall back to dialog container
    assert.equal(resolveFocusTrapTarget([], null, false, false), 'container');

    const modalSrc = src('components/LabsHubModal.ts');
    assert.ok(modalSrc.includes("if (e.key === 'Tab')"), 'handleKeydown must trap Tab key');
    assert.ok(modalSrc.includes('resolveFocusTrapTarget('), 'handleKeydown must delegate to resolveFocusTrapTarget');
    assert.ok(modalSrc.includes('this.windowEl.contains(active)'), 'Focus trap must check containment in .labs-hub-window');
    assert.ok(modalSrc.includes('tabindex="-1"'), '.labs-hub-window must be programmatically focusable as fallback');
    assert.ok(
      modalSrc.includes('this.toolkitsGridEl.querySelector<HTMLButtonElement>(\'[data-action="open-toolkit"]\')'),
      'Search Enter/ArrowDown must fall back to toolkitsGridEl open-toolkit button',
    );
  });
});
