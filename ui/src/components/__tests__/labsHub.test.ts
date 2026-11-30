import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  LABS_HUB_CATALOG,
  LABS_HUB_CATEGORIES,
  filterLabsHubEntries,
} from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const NON_LAB_PALETTE_OPENERS = new Set([
  'onOpenSettings',
  'onOpenShortcuts',
  'onOpenLabsHub',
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

  it('wires every catalog actionKey inside main.ts new LabsHubModal(...) and registers modalManager', () => {
    const mainSrc = src('main.ts');
    const hubMatch = mainSrc.match(/const labsHubModal = new LabsHubModal\(\{([\s\S]*?)\}\);/);
    assert.ok(hubMatch, 'new LabsHubModal({...}) instantiation not found in main.ts');

    const wiredKeys = new Set(
      Array.from(hubMatch[1].matchAll(/^\s*([A-Za-z0-9_]+)\s*:/gm), (m) => m[1]),
    );

    for (const entry of LABS_HUB_CATALOG) {
      assert.ok(
        wiredKeys.has(entry.actionKey),
        `LABS_HUB_CATALOG actionKey "${entry.actionKey}" (${entry.title}) is not wired in main.ts`,
      );
    }

    assert.match(mainSrc, /modalManager\.register\(\{\s*id:\s*'labsHub'/);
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
  it('removes duplicate Open Simulation CTA and provides 6 quick shortcuts', () => {
    const railSrc = src('components/ScaleRail.ts');
    assert.ok(
      !railSrc.includes('Open Simulation'),
      'Duplicate Open Simulation button should be removed from ScaleRail.ts',
    );
    for (const label of [
      'All Labs',
      'Voigt &amp; AOD',
      'Ion Zoom',
      'Blind Finder',
      'Multi-Sim',
      'Remote HPC',
    ]) {
      assert.ok(railSrc.includes(label), `Missing sidebar quick shortcut "${label}"`);
    }
  });
});
