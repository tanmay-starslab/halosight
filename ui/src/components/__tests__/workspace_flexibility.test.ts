import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  SPLIT_RATIO_STORAGE_KEY,
  SplitPane,
  computeSplitDragRatio,
} from '../SplitPane';
import { SETTINGS_STORAGE_KEY, settingsStore } from '../../state/settings';
import { WORKSPACE_STORAGE_KEY, parseWorkspaceHash, store } from '../../state/store';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

class MemoryStorage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

class FakeElement {
  tagName: string;
  className = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  tabIndex = 0;
  title = '';
  offsetWidth = 1000;
  classList = {
    set: new Set<string>(),
    add: (...cls: string[]) => cls.forEach((c) => this.classList.set.add(c)),
    remove: (...cls: string[]) => cls.forEach((c) => this.classList.set.delete(c)),
    contains: (c: string) => this.classList.set.has(c),
    toggle: (c: string, force?: boolean) => {
      const next = force ?? !this.classList.set.has(c);
      if (next) this.classList.set.add(c);
      else this.classList.set.delete(c);
      return next;
    },
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  setAttribute(name: string, val: string): void {
    this.attributes.set(name, val);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  dispatch(type: string, ev: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }

  getBoundingClientRect(): { left: number; width: number; right: number } {
    return { left: 0, width: 1000, right: 1000 };
  }
}

function installTestGlobals(): {
  storage: MemoryStorage;
  restore: () => void;
} {
  const storage = new MemoryStorage();
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;

  const docEl = new FakeElement('html');
  const bodyEl = new FakeElement('body');
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).document = {
    documentElement: docEl,
    body: bodyEl,
    createElement: (tag: string) => new FakeElement(tag),
  };
  (globalThis as Record<string, unknown>).window = {
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: () => {},
    setTimeout: (fn: () => void) => {
      fn();
      return 0;
    },
    location: { hash: '', search: '', pathname: '/', origin: 'http://localhost', href: 'http://localhost/' },
    history: { state: null, replaceState: () => {} },
  };
  (globalThis as Record<string, unknown>).requestAnimationFrame = (fn: () => void) => {
    fn();
    return 0;
  };

  return {
    storage,
    restore: () => {
      (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    },
  };
}

describe('Workspace flexibility, transitions, and PR #363 polish', () => {
  it('computeSplitDragRatio respects normal and swapped pane orientations', () => {
    // Normal: 3D on left, Spectra on right. Cursor at 300/1000 => 3D is 0.30
    assert.equal(computeSplitDragRatio(300, 0, 1000, false), 0.3);
    // Swapped: Spectra on left, 3D on right. Cursor at 300/1000 => 3D is 0.70
    assert.equal(computeSplitDragRatio(300, 0, 1000, true), 0.7);
    // Clamping bounds hold in both orientations
    assert.equal(computeSplitDragRatio(10, 0, 1000, false), MIN_SPLIT_RATIO);
    assert.equal(computeSplitDragRatio(990, 0, 1000, true), MIN_SPLIT_RATIO);
  });

  it('swapPanes toggles, persists to localStorage, and parses from URL hash', () => {
    const env = installTestGlobals();
    try {
      store.patch({ swapPanes: false });
      assert.equal(store.get().swapPanes, false);

      const swapped = store.toggleSwapPanes();
      assert.equal(swapped, true);
      assert.equal(store.get().swapPanes, true);

      const raw = env.storage.getItem(WORKSPACE_STORAGE_KEY);
      assert.ok(raw, 'workspace state persisted to localStorage');
      const parsed = JSON.parse(raw) as { swapPanes?: boolean };
      assert.equal(parsed.swapPanes, true);

      assert.equal(parseWorkspaceHash('#swap=1').swapPanes, true);
      assert.equal(parseWorkspaceHash('#swapPanes=0').swapPanes, false);

      store.toggleSwapPanes();
      assert.equal(store.get().swapPanes, false);
    } finally {
      env.restore();
    }
  });

  it('double-clicking split divider resets ratio to 0.42 default and preserves ratio across swapPanes', () => {
    const env = installTestGlobals();
    try {
      store.patch({ layoutMode: 'split', swapPanes: false });
      const left = new FakeElement('div') as unknown as HTMLElement;
      const right = new FakeElement('div') as unknown as HTMLElement;
      const pane = new SplitPane(left, right);

      // Adjust ratio away from default
      pane.setRatio(0.64, true);
      assert.equal(pane.getRatio(), 0.64);
      assert.equal(env.storage.getItem(SPLIT_RATIO_STORAGE_KEY), '0.6400');

      // Swap panes: ratio must be preserved, dataset.swapped & aria-valuetext updated
      store.toggleSwapPanes();
      assert.equal(pane.getRatio(), 0.64);
      assert.equal((pane.el as unknown as FakeElement).dataset.swapped, 'true');
      const divider = (pane.el as unknown as FakeElement).children[1];
      assert.equal(divider.getAttribute('aria-valuetext'), 'Spectra 36%, 3D 64%');

      // Double-click divider: resets cleanly to DEFAULT_SPLIT_RATIO (0.42)
      divider.dispatch('dblclick');
      assert.equal(pane.getRatio(), DEFAULT_SPLIT_RATIO);
      assert.equal(env.storage.getItem(SPLIT_RATIO_STORAGE_KEY), DEFAULT_SPLIT_RATIO.toFixed(4));
      assert.equal((pane.el as unknown as FakeElement).dataset.splitRatio, DEFAULT_SPLIT_RATIO.toFixed(4));
      assert.equal(divider.getAttribute('aria-valuetext'), 'Spectra 58%, 3D 42%');

      store.patch({ swapPanes: false });
    } finally {
      env.restore();
    }
  });

  it('visibility toggles (rail, 3D, spectra, status bar) and reducedMotion persist cleanly', () => {
    const env = installTestGlobals();
    try {
      store.patch({ layoutMode: 'split', railCollapsed: false });

      // Rail toggle persists
      assert.equal(store.toggleRail(), true);
      assert.equal(store.get().railCollapsed, true);
      const savedAfterRail = JSON.parse(env.storage.getItem(WORKSPACE_STORAGE_KEY) ?? '{}') as {
        railCollapsed?: boolean;
      };
      assert.equal(savedAfterRail.railCollapsed, true);
      store.toggleRail();
      assert.equal(store.get().railCollapsed, false);

      // 3D pane toggle switches split -> spectra -> split (never leaves both hidden)
      assert.equal(store.toggle3DPane(), 'spectra');
      assert.equal(store.toggle3DPane(), 'split');

      // Spectra pane toggle switches split -> 3d -> split (never leaves both hidden)
      assert.equal(store.toggleSpectraPane(), '3d');
      assert.equal(store.toggleSpectraPane(), 'split');

      // Status bar & reducedMotion persist in settingsStore and reflect on DOM attributes
      settingsStore.update({ showPerfFooter: false, reducedMotion: true });
      assert.equal(settingsStore.get().showPerfFooter, false);
      assert.equal(settingsStore.get().reducedMotion, true);
      const savedSettings = JSON.parse(env.storage.getItem(SETTINGS_STORAGE_KEY) ?? '{}') as {
        showPerfFooter?: boolean;
        reducedMotion?: boolean;
      };
      assert.equal(savedSettings.showPerfFooter, false);
      assert.equal(savedSettings.reducedMotion, true);
      const docEl = document.documentElement as unknown as FakeElement;
      assert.equal(docEl.dataset.perfFooter, 'false');
      assert.equal(docEl.dataset.reducedMotion, 'true');

      // Restore defaults
      settingsStore.update({ showPerfFooter: true, reducedMotion: false });
    } finally {
      env.restore();
    }
  });

  it('CSS uses crisp cubic-bezier(0.2, 0, 0, 1) transitions, reduced-motion overrides, and PR #363 polish fixes', () => {
    const css = `${src('styles/studio.css')}\n${src('styles/explorer-mode-shell.css')}`;
    assert.ok(css.includes('--ease-crisp: cubic-bezier(0.2, 0, 0, 1);'), 'missing --ease-crisp token');
    assert.ok(css.includes(".split-workspace[data-swapped='true']"), 'missing swapped split-workspace rule');
    assert.ok(
      css.includes(".top-header [data-open-export]"),
      'missing mobile [data-open-export] hide rule',
    );
    assert.ok(
      css.includes(".status-bar .status-sep:has(+ [data-action='open-credits'])"),
      'missing trailing status-sep hide rule at <= 720px',
    );
    assert.ok(
      css.includes("[data-reduced-motion='true'] *"),
      'missing reduced-motion Settings toggle override',
    );

    const settingsModal = src('components/SettingsModal.ts');
    assert.match(
      settingsModal,
      /aria-checked="false"\s+class="settings-switch"\s+data-setting="tooltipShowPhysics"/,
      'tooltipShowPhysics static aria-checked must be false to match runtime default',
    );
  });
});
