import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { SplitPane } from '../SplitPane';
import { resolveEffectiveWorkspaceTab } from '../WorkspaceBar';
import {
  resolveInitialLayoutMode,
  store,
  StudioStore,
  WORKSPACE_STORAGE_KEY,
} from '../../state/store';
import {
  isSplitViewActive,
  resolveEffectiveSplitLayout,
  WorkspaceRouter,
  workspaceRouter,
} from '../../state/workspaceRouter';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

class MockClassList {
  private set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) this.set.add(token);
    else this.set.delete(token);
    return force;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeElement {
  tagName: string;
  id = '';
  className = '';
  tabIndex = -1;
  title = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  classList = new MockClassList();
  children: FakeElement[] = [];
  attrs = new Map<string, string>();
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  offsetWidth = 0;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }
  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.children.push(n);
  }
  remove(): void {}
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(): void {}
}

function installMinimalDom() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevStorage = globalThis.localStorage;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => {
      mem.set(k, String(v));
    },
    removeItem: (k: string) => {
      mem.delete(k);
    },
    clear: () => mem.clear(),
  };

  const docEl = new FakeElement('html');
  const fakeDoc = {
    documentElement: docEl,
    createElement: (tag: string) => new FakeElement(tag),
  };
  const fakeWin = {
    location: { href: 'http://localhost/', pathname: '/', search: '', hash: '' },
    history: {
      state: null,
      replaceState: (_s: unknown, _t: string, url: string) => {
        const hashIdx = url.indexOf('#');
        fakeWin.location.hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
      },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ flexDirection: 'row' }),
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { value: () => 1, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: () => {}, configurable: true, writable: true });

  return {
    storage,
    restore: () => {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'requestAnimationFrame', { value: prevRaf, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: prevCancelRaf, configurable: true, writable: true });
    },
  };
}

describe('Wave-83B Predictable Workspace Navigation & Explicit Split View Toggle', () => {
  it('resolveEffectiveWorkspaceTab always preserves the active workspace tab without silent hijacking', () => {
    for (const ws of ['cgm', 'fits', 'spectra', 'studio'] as const) {
      for (const layout of ['split', '3d', 'spectra'] as const) {
        assert.equal(resolveEffectiveWorkspaceTab(ws, layout), ws);
      }
    }
  });

  it('resolveEffectiveSplitLayout renders each workspace cleanly in place without mutating layoutMode', () => {
    // 3D View (cgm): side-by-side ONLY when Split View is explicitly active; otherwise 3D-only
    assert.equal(resolveEffectiveSplitLayout('cgm', 'split'), 'split');
    assert.equal(resolveEffectiveSplitLayout('cgm', '3d'), '3d');
    assert.equal(resolveEffectiveSplitLayout('cgm', 'spectra'), '3d');

    // Spectra workspace: always full-width Spectra in place
    assert.equal(resolveEffectiveSplitLayout('spectra', 'split'), 'spectra');
    assert.equal(resolveEffectiveSplitLayout('spectra', '3d'), 'spectra');
    assert.equal(resolveEffectiveSplitLayout('spectra', 'spectra'), 'spectra');

    // 2D Maps and Studio preserve persisted layoutMode untouched
    assert.equal(resolveEffectiveSplitLayout('fits', 'split'), 'split');
    assert.equal(resolveEffectiveSplitLayout('fits', '3d'), '3d');
    assert.equal(resolveEffectiveSplitLayout('studio', 'split'), 'split');
    assert.equal(resolveEffectiveSplitLayout('studio', '3d'), '3d');
  });

  it('isSplitViewActive is true only when 3D View (cgm) and split layoutMode are both active', () => {
    assert.equal(isSplitViewActive('cgm', 'split'), true);
    assert.equal(isSplitViewActive('cgm', '3d'), false);
    assert.equal(isSplitViewActive('cgm', 'spectra'), false);
    assert.equal(isSplitViewActive('spectra', 'split'), false);
    assert.equal(isSplitViewActive('fits', 'split'), false);
    assert.equal(isSplitViewActive('studio', 'split'), false);
  });

  it('store.toggleSplitView toggles cleanly between split and 3d and persists to localStorage', () => {
    const env = installMinimalDom();
    const prevLayout = store.get().layoutMode;
    try {
      store.patch({ layoutMode: '3d' });
      assert.equal(store.get().layoutMode, '3d');

      assert.equal(store.toggleSplitView(), 'split');
      assert.equal(store.get().layoutMode, 'split');
      const savedOn = JSON.parse(env.storage.getItem(WORKSPACE_STORAGE_KEY) ?? '{}') as {
        layoutMode?: string;
      };
      assert.equal(savedOn.layoutMode, 'split');

      assert.equal(store.toggleSplitView(), '3d');
      assert.equal(store.get().layoutMode, '3d');
      const savedOff = JSON.parse(env.storage.getItem(WORKSPACE_STORAGE_KEY) ?? '{}') as {
        layoutMode?: string;
      };
      assert.equal(savedOff.layoutMode, '3d');
    } finally {
      store.patch({ layoutMode: prevLayout });
      env.restore();
    }
  });

  it('SplitPane switches cleanly between 3D, Spectra, and explicit 3D + Spectra split without mutating layoutMode', () => {
    const env = installMinimalDom();
    const prevLayout = store.get().layoutMode;
    const prevWs = workspaceRouter.getActive();
    let pane: SplitPane | null = null;
    try {
      workspaceRouter.setActive('cgm', { updateUrl: false });
      store.patch({ layoutMode: '3d', swapPanes: false });

      const left = new FakeElement('div') as unknown as HTMLElement;
      const right = new FakeElement('div') as unknown as HTMLElement;
      pane = new SplitPane(left, right);
      const paneEl = pane.el as unknown as FakeElement;

      // On 3D View with Split View OFF -> 3D-only full width
      assert.equal(paneEl.dataset.layout, '3d');
      assert.equal(paneEl.children[0].classList.contains('hidden'), false);
      assert.equal(paneEl.children[2].classList.contains('hidden'), true);

      // Switching workspace to Spectra -> Spectra full width, store.layoutMode NOT mutated!
      workspaceRouter.setActive('spectra', { updateUrl: false });
      assert.equal(store.get().layoutMode, '3d');
      assert.equal(paneEl.dataset.layout, 'spectra');
      assert.equal(paneEl.children[0].classList.contains('hidden'), true);
      assert.equal(paneEl.children[2].classList.contains('hidden'), false);

      // Switching back to 3D View -> still 3D-only (no surprise jump into split!)
      workspaceRouter.setActive('cgm', { updateUrl: false });
      assert.equal(store.get().layoutMode, '3d');
      assert.equal(paneEl.dataset.layout, '3d');
      assert.equal(paneEl.children[0].classList.contains('hidden'), false);
      assert.equal(paneEl.children[2].classList.contains('hidden'), true);

      // Explicitly toggling Split View ON -> both 3D and Spectra visible side-by-side
      store.toggleSplitView();
      assert.equal(store.get().layoutMode, 'split');
      assert.equal(paneEl.dataset.layout, 'split');
      assert.equal(paneEl.children[0].classList.contains('hidden'), false);
      assert.equal(paneEl.children[1].classList.contains('hidden'), false);
      assert.equal(paneEl.children[2].classList.contains('hidden'), false);

      // Visiting Spectra while Split View is ON shows Spectra cleanly in place without mutating layoutMode
      workspaceRouter.setActive('spectra', { updateUrl: false });
      assert.equal(store.get().layoutMode, 'split');
      assert.equal(paneEl.dataset.layout, 'spectra');

      // Returning to 3D View preserves explicit Split View preference
      workspaceRouter.setActive('cgm', { updateUrl: false });
      assert.equal(paneEl.dataset.layout, 'split');

      // Explicitly toggling Split View OFF -> returns cleanly to 3D-only
      store.toggleSplitView();
      assert.equal(store.get().layoutMode, '3d');
      assert.equal(paneEl.dataset.layout, '3d');
    } finally {
      pane?.destroy();
      workspaceRouter.setActive(prevWs, { updateUrl: false });
      store.patch({ layoutMode: prevLayout });
      env.restore();
    }
  });

  it('TopHeader provides an explicit WCAG 2.2 AA Split View toggle with data-tooltip, aria-pressed, and zero raw title=', () => {
    const headerSrc = uiSrc('components/TopHeader.ts');
    const wsBarSrc = uiSrc('components/WorkspaceBar.ts');
    const railSrc = uiSrc('components/ScaleRail.ts');

    // Explicit VS Code / Orca-style Split View toggle in top-right header
    assert.match(headerSrc, /data-action="toggle-split-view"/);
    assert.match(headerSrc, /data-layout="split"/);
    assert.match(headerSrc, /data-tooltip="Toggle Split View \(3D \+ Spectra\)"/);
    assert.match(headerSrc, /aria-label="Toggle Split View \(3D \+ Spectra\)"/);
    assert.match(headerSrc, /aria-pressed="false"/);
    assert.match(headerSrc, /header-split-toggle:focus-visible/);
    assert.match(headerSrc, /isSplitViewActive\(/);
    assert.match(headerSrc, /this\.unsubWorkspace\?\.\(\)/);

    // Old confusing 3-way segmented layout group is removed from TopHeader
    assert.ok(
      !headerSrc.includes('header-layout-group'),
      'Competing 3-way header-layout-group must be replaced by explicit Split View toggle',
    );

    // Zero raw native title= attributes across header, workspace bar, and rail
    for (const [name, src] of [
      ['TopHeader.ts', headerSrc],
      ['WorkspaceBar.ts', wsBarSrc],
      ['ScaleRail.ts', railSrc],
    ] as const) {
      assert.ok(
        !/(?<![A-Za-z0-9_-])title\s*=/.test(src),
        `${name} must not use raw native title= attributes`,
      );
    }
  });

  it('main.ts and ScaleRail.ts switch workspaces cleanly without silent layoutMode mutations while preserving all shortcuts', () => {
    const mainSrc = uiSrc('main.ts');
    const railSrc = uiSrc('components/ScaleRail.ts');

    // activateWorkspace must not use prevCgmLayoutMode or silently mutate layoutMode
    assert.ok(
      !mainSrc.includes('prevCgmLayoutMode'),
      'main.ts must not keep legacy prevCgmLayoutMode silent layout-mutation logic',
    );
    const activateStart = mainSrc.indexOf('activateWorkspace = (ws: WorkspaceId');
    const activateEnd = mainSrc.indexOf('popOutWorkspace = (ws?: WorkspaceId)', activateStart);
    assert.ok(activateStart > 0 && activateEnd > activateStart);
    const activateBlock = mainSrc.slice(activateStart, activateEnd);
    assert.ok(
      !activateBlock.includes('layoutMode'),
      'activateWorkspace must switch workspaces cleanly in place without mutating layoutMode',
    );

    // ScaleRail render3d click must not silently force layoutMode: 'split'
    const render3dStart = railSrc.indexOf("case 'render3d':");
    const render3dEnd = railSrc.indexOf("case 'layers':", render3dStart);
    assert.ok(render3dStart > 0 && render3dEnd > render3dStart);
    const render3dBlock = railSrc.slice(render3dStart, render3dEnd);
    assert.ok(
      !render3dBlock.includes("layoutMode: 'split'"),
      'ScaleRail render3d click must not silently mutate layoutMode to split',
    );

    // Explicit Split View callback wired in main.ts TopHeader instantiation
    assert.match(mainSrc, /onToggleSplitView:\s*\(\)\s*=>/);

    // All existing keyboard shortcuts remain intact
    assert.match(mainSrc, /activateWorkspace\('cgm'\)/);
    assert.match(mainSrc, /activateWorkspace\('fits'\)/);
    assert.match(mainSrc, /activateWorkspace\('spectra'\)/);
    assert.match(mainSrc, /activateWorkspace\('studio'\)/);
    assert.match(mainSrc, /e\.code === 'Digit1' \|\| e\.key === '1'/);
    assert.match(mainSrc, /e\.code === 'Digit2' \|\| e\.key === '2'/);
    assert.match(mainSrc, /e\.code === 'Digit3' \|\| e\.key === '3'/);
    assert.match(mainSrc, /store\.toggleSwapPanes\(\)/);
    assert.match(mainSrc, /split\.resetRatio\(\)/);
  });

  it('SpectraPane, StatusBar, CommandPalette, TopHeader View menu, and Tauri menus stay consistent with active workspace', () => {
    const spectraSrc = uiSrc('components/SpectraPane.ts');
    const statusBarSrc = uiSrc('components/StatusBar.ts');
    const paletteSrc = uiSrc('components/CommandPalette.ts');
    const headerSrc = uiSrc('components/TopHeader.ts');
    const mainSrc = uiSrc('main.ts');

    // Codex P1 #1: SpectraPane deferred initial cast uses effective split layout + workspaceRouter subscription
    assert.match(spectraSrc, /resolveEffectiveSplitLayout\(\s*workspaceRouter\.getActive\(\),\s*initState\.layoutMode/);
    assert.match(spectraSrc, /this\.unsubWorkspace = workspaceRouter\.subscribe\(/);
    assert.match(spectraSrc, /this\.unsubWorkspace\?\.\(\)/);
    assert.match(spectraSrc, /resolveEffectiveSplitLayout\(\s*workspaceRouter\.getActive\(\),\s*st\.layoutMode/);

    // Codex P1 #2: Legacy layout actions route Spectra focus to the spectra workspace
    assert.match(paletteSrc, /resolveEffectiveSplitLayout\(activeWs, store\.get\(\)\.layoutMode\)/);
    assert.match(paletteSrc, /selectWs\('spectra'\)/);
    const menuSpectraIdx = mainSrc.indexOf("case 'menu:layout-spectra':");
    assert.ok(menuSpectraIdx > 0);
    const menuSpectraSlice = mainSrc.slice(menuSpectraIdx, menuSpectraIdx + 200);
    assert.match(menuSpectraSlice, /activateWorkspace\('spectra'\)/);
    assert.match(headerSrc, /case 'toggle-3d-pane':[\s\S]*?selectWs\('spectra'\)/);

    // Codex P2 #3: StatusBar never remaps spectra workspace back to cgm based on layoutMode
    const sbStart = statusBarSrc.indexOf('function resolveEffectiveWorkspace(');
    const sbEnd = statusBarSrc.indexOf('}', sbStart);
    assert.ok(sbStart > 0 && sbEnd > sbStart);
    const sbFn = statusBarSrc.slice(sbStart, sbEnd + 1);
    assert.ok(
      !sbFn.includes("return 'cgm'") && !sbFn.includes("return 'spectra'"),
      'StatusBar.resolveEffectiveWorkspace must return active workspace directly',
    );
  });

  it('Wave-102F: fresh boot with empty URL & empty localStorage defaults to 3D View (cgm, layoutMode=3d)', () => {
    const env = installMinimalDom();
    try {
      const router = new WorkspaceRouter({ autoConnect: false });
      const freshStore = new StudioStore();
      assert.equal(router.getActive(), 'cgm');
      assert.equal(freshStore.get().layoutMode, '3d');
      assert.equal(resolveEffectiveSplitLayout('cgm', '3d'), '3d');
      assert.equal(isSplitViewActive('cgm', freshStore.get().layoutMode), false);
      assert.equal(resolveInitialLayoutMode({ search: '' }), '3d');
    } finally {
      env.restore();
    }
  });

  it('Wave-102F: stale localStorage layoutMode=spectra normalizes to 3D View on fresh load without URL param', () => {
    const env = installMinimalDom();
    try {
      env.storage.setItem(
        WORKSPACE_STORAGE_KEY,
        JSON.stringify({
          scale: 'CGM',
          objectId: 'native-benchmark-galaxy',
          theme: 'dark',
          layoutMode: 'spectra',
          soundMuted: false,
        }),
      );
      const router = new WorkspaceRouter({ autoConnect: false });
      const freshStore = new StudioStore();
      assert.equal(router.getActive(), 'cgm');
      assert.equal(freshStore.get().layoutMode, '3d');
      assert.equal(
        resolveInitialLayoutMode({ savedLayoutMode: 'spectra', search: '' }),
        '3d',
      );
      assert.equal(resolveEffectiveSplitLayout('cgm', freshStore.get().layoutMode), '3d');
    } finally {
      env.restore();
    }
  });

  it('Wave-102F: explicit ?workspace=spectra and #layout=spectra deep links still open spectra cleanly', () => {
    const env = installMinimalDom();
    const g = globalThis as Record<string, unknown>;
    const prevWindow = g.window;
    try {
      g.window = {
        ...(prevWindow as Record<string, unknown>),
        location: {
          search: '?workspace=spectra',
          hash: '',
          pathname: '/',
          href: 'http://localhost/?workspace=spectra',
          origin: 'http://localhost',
        },
      };
      const router = new WorkspaceRouter({ autoConnect: false });
      const freshStore = new StudioStore();
      assert.equal(router.getActive(), 'spectra');
      assert.equal(freshStore.get().layoutMode, 'spectra');
      assert.equal(resolveEffectiveSplitLayout('spectra', freshStore.get().layoutMode), 'spectra');
      assert.equal(
        resolveInitialLayoutMode({ hashLayoutMode: 'spectra', savedLayoutMode: '3d', search: '' }),
        'spectra',
      );
    } finally {
      g.window = prevWindow;
      env.restore();
    }
  });

  it('Wave-102F: explicit Split View toggle activates 3D + Spectra side-by-side and hotkeys do not overwrite layoutMode to spectra', () => {
    const env = installMinimalDom();
    try {
      const freshStore = new StudioStore();
      assert.equal(freshStore.get().layoutMode, '3d');
      assert.equal(freshStore.toggleSplitView(), 'split');
      assert.equal(freshStore.get().layoutMode, 'split');
      assert.equal(resolveEffectiveSplitLayout('cgm', freshStore.get().layoutMode), 'split');
      assert.equal(isSplitViewActive('cgm', freshStore.get().layoutMode), true);
      assert.equal(
        resolveInitialLayoutMode({ savedLayoutMode: 'split', search: '' }),
        'split',
      );

      const mainSrc = uiSrc('main.ts');
      assert.ok(
        !mainSrc.includes("layoutMode: 'spectra'"),
        'main.ts must not permanently mutate store layoutMode to spectra when switching to Spectra workspace',
      );
    } finally {
      env.restore();
    }
  });
});
