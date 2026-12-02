import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import {
  LAB_FAVORITES_STORAGE_KEY,
  clearLabFavorites,
  favoriteKeyForLab,
  favoriteKeyForToolkit,
  getLabFavorites,
  isLabFavorite,
  resetLabFavoritesCacheForTests,
  setLabFavorite,
  sortWithFavoritesFirst,
  subscribeLabFavorites,
  toggleLabFavorite,
} from '../../state/labFavorites';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function createMockStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('Revamp R5: Tactile Workspaces, Cards & Star/Favorite Quick-Pins', () => {
  beforeEach(() => {
    (globalThis as Record<string, unknown>).localStorage = createMockStorage();
    resetLabFavoritesCacheForTests();
    clearLabFavorites();
  });

  it('pins, persists, notifies subscribers, and unpins lab & toolkit favorites safely', () => {
    const events: number[] = [];
    const unsub = subscribeLabFavorites((ids) => events.push(ids.size));

    const voigtKey = favoriteKeyForLab('voigt-lab');
    const tkKey = favoriteKeyForToolkit('vpfit');

    assert.equal(isLabFavorite(voigtKey), false);
    assert.equal(toggleLabFavorite(voigtKey), true);
    assert.equal(isLabFavorite(voigtKey), true);

    assert.equal(setLabFavorite(tkKey, true), true);
    assert.equal(getLabFavorites().size, 2);

    // Reload from localStorage (clearing in-memory cache) to verify persistence
    resetLabFavoritesCacheForTests();
    const restored = getLabFavorites();
    assert.equal(restored.has(voigtKey), true);
    assert.equal(restored.has(tkKey), true);

    // Verify raw JSON in localStorage
    const raw = localStorage.getItem(LAB_FAVORITES_STORAGE_KEY);
    assert.ok(raw, 'Favorites should be persisted in localStorage');
    assert.deepEqual(new Set(JSON.parse(raw)), new Set([voigtKey, tkKey]));

    // Unpin
    assert.equal(toggleLabFavorite(voigtKey), false);
    assert.equal(isLabFavorite(voigtKey), false);
    assert.equal(getLabFavorites().size, 1);

    assert.ok(events.length >= 3, 'Subscribers should be notified on pin/unpin');
    unsub();
  });

  it('falls back gracefully when localStorage throws', () => {
    (globalThis as Record<string, unknown>).localStorage = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    resetLabFavoritesCacheForTests();

    assert.equal(getLabFavorites().size, 0);
    assert.equal(toggleLabFavorite('cloudy-toolkit'), true);
    assert.equal(isLabFavorite('cloudy-toolkit'), true);
    assert.equal(toggleLabFavorite('cloudy-toolkit'), false);
    assert.equal(isLabFavorite('cloudy-toolkit'), false);
  });

  it('pins starred labs to the top while preserving catalog order', () => {
    const sample = LABS_HUB_CATALOG.slice(0, 6);
    const target = sample[4];
    toggleLabFavorite(favoriteKeyForLab(target.id));

    const sorted = sortWithFavoritesFirst(sample, (entry) => favoriteKeyForLab(entry.id));
    assert.equal(sorted[0].id, target.id, 'Starred lab must be pinned to index 0');
    assert.equal(sorted.length, sample.length);
    assert.equal(sorted[1].id, sample[0].id, 'Remaining unstarred labs keep original order');
  });

  it('wires Star/Favorite buttons and Starred filter pills in StudioWorkspace and LabsHubModal', () => {
    const studioSrc = src('components/StudioWorkspace.ts');
    const hubSrc = src('components/LabsHubModal.ts');

    for (const [name, code] of [
      ['StudioWorkspace.ts', studioSrc],
      ['LabsHubModal.ts', hubSrc],
    ] as const) {
      assert.ok(
        code.includes('data-action="toggle-starred-filter"'),
        `${name} must render Starred filter pill`,
      );
      assert.ok(
        code.includes('data-action="toggle-star"'),
        `${name} must render Star quick-pin button on cards`,
      );
      assert.ok(
        code.includes('sortWithFavoritesFirst'),
        `${name} must pin starred cards to the top`,
      );
      assert.ok(
        code.includes('cgs-cat-pill'),
        `${name} must render crisp category color pills`,
      );
      assert.ok(
        code.includes('cgs-swipe-pills') && code.includes('syncSwipePillIndicator'),
        `${name} must wire smooth sliding-pill indicator`,
      );
    }
  });

  it('uses data-tooltip and zero native title attributes across revamped toolbar controls', () => {
    const studioSrc = src('components/StudioWorkspace.ts');
    const hubSrc = src('components/LabsHubModal.ts');
    const fitsSrc = src('components/FitsWorkspace.ts');
    const spectraSrc = src('components/SpectraPane.ts');

    for (const [name, code] of [
      ['StudioWorkspace.ts', studioSrc],
      ['LabsHubModal.ts', hubSrc],
      ['FitsWorkspace.ts', fitsSrc],
    ] as const) {
      assert.ok(code.includes('data-tooltip='), `${name} must use data-tooltip on revamped controls`);
      assert.equal(
        /\stitle="[^"]+"/.test(code),
        false,
        `${name} must not use native HTML title attributes`,
      );
    }

    assert.ok(
      fitsSrc.includes('cgs-fits-axis-pills cgs-swipe-pills'),
      'FitsWorkspace must render tactile XY/XZ/YZ sliding-pill axis toggle',
    );
    assert.ok(
      fitsSrc.includes("e.key === 'ArrowRight'") && fitsSrc.includes('btn.tabIndex = isSelected ? 0 : -1'),
      'FitsWorkspace axis radiogroup must implement roving tabindex and arrow-key navigation',
    );
    assert.ok(
      spectraSrc.includes('spectra-view-tabs cgs-swipe-pills'),
      'SpectraPane must render sliding-pill indicator on sub-view tabs',
    );
  });

  it('enforces WCAG 2.2 AA (>= 4.5:1) contrast in Dark and Light themes and prefers-reduced-motion', () => {
    const css = src('styles/tactile-workspaces.css');
    const mainSrc = src('main.ts');

    assert.ok(
      mainSrc.includes("import './styles/tactile-workspaces.css';"),
      'main.ts must import tactile-workspaces.css',
    );
    assert.ok(
      css.includes('@media (prefers-reduced-motion: reduce)'),
      'tactile-workspaces.css must respect prefers-reduced-motion',
    );
    const reducedBlock = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    const indicatorRuleMatch = reducedBlock.match(/\.cgs-swipe-pill-indicator\s*\{([^}]*)\}/);
    assert.ok(
      indicatorRuleMatch && !indicatorRuleMatch[1].includes('transform: none'),
      'prefers-reduced-motion must disable indicator transitions without clearing its positioning transform',
    );
    assert.ok(
      css.includes('cubic-bezier(0.22, 1, 0.36, 1)'),
      'tactile-workspaces.css must use smooth spring cubic-bezier easing',
    );

    const pairs: Array<[string, string, string]> = [
      // Dark theme
      ['Dark CGM pill', '#7dd3fc', '#122334'],
      ['Dark Galaxy pill', '#c4b5fd', '#201a35'],
      ['Dark High-Energy pill', '#fda4af', '#321720'],
      ['Dark Cosmo pill', '#6ee7b7', '#112922'],
      ['Dark Compute pill', '#fcd34d', '#2e2411'],
      ['Dark Starred active pill', '#fcd34d', '#33270d'],
      ['Dark Primary button', '#ffffff', '#0f4c81'],
      // Light theme
      ['Light CGM pill', '#0c4a6e', '#e0f2fe'],
      ['Light Galaxy pill', '#4c1d95', '#ede9fe'],
      ['Light High-Energy pill', '#881337', '#ffe4e6'],
      ['Light Cosmo pill', '#065f46', '#d1fae5'],
      ['Light Compute pill', '#78350f', '#fef3c7'],
      ['Light Starred active pill', '#ffffff', '#78350f'],
      ['Light Primary button', '#ffffff', '#0f4c81'],
    ];

    for (const [label, fg, bg] of pairs) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `${label} (${fg} on ${bg}) contrast ratio ${ratio.toFixed(2)}:1 must be >= 4.5:1`,
      );
    }
  });
});
