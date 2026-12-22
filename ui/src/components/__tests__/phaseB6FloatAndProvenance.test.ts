import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  fetchBackendsStatus,
  getCachedBackendsStatus,
  matchPackagesForToolkit,
  normalizeBackendToolkitKey,
  resetBackendsStatusCacheForTests,
  resolveToolkitBackendProvenance,
  setCachedBackendsStatus,
  subscribeBackendsStatus,
} from '../../lib/backendProvenance';
import { settingsStore } from '../../state/settings';
import {
  FloatingWindowManager,
  openFloatingToolkitWindow,
} from '../FloatingWindowManager';
import type { BackendsStatusPayload } from '../SettingsModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function makeMockPayload(overrides?: Partial<BackendsStatusPayload>): BackendsStatusPayload {
  return {
    ok: true,
    python_version: '3.11.9',
    python_executable: '/opt/conda/bin/python',
    env_type: 'conda',
    env_name: 'halosight',
    total_packages: 51,
    installed_packages: 3,
    modes: {},
    packages: [
      {
        id: 'yt',
        toolkit_id: 'trident-yt',
        name: 'yt',
        category: 'CGM & Spectroscopy',
        kind: 'python',
        import_name: 'yt',
        pip_package: 'yt',
        installed: true,
        version: '4.3.1',
        mode: 'auto',
        install_cmd: 'pip install yt',
      },
      {
        id: 'trident',
        toolkit_id: 'trident-yt',
        name: 'Trident',
        category: 'CGM & Spectroscopy',
        kind: 'python',
        import_name: 'trident',
        pip_package: 'trident',
        installed: false,
        version: null,
        mode: 'auto',
        install_cmd: 'pip install trident',
      },
      {
        id: 'pyneb',
        toolkit_id: 'pyneb',
        name: 'PyNeb',
        category: 'CGM & Spectroscopy',
        kind: 'python',
        import_name: 'pyneb',
        pip_package: 'PyNeb',
        installed: true,
        version: '1.1.19',
        mode: 'auto',
        install_cmd: 'pip install PyNeb',
      },
      {
        id: 'prospector',
        toolkit_id: 'prospector',
        name: 'Prospector',
        category: 'SED & Stellar Populations',
        kind: 'python',
        import_name: 'prospect',
        pip_package: 'astro-prospector',
        installed: false,
        version: null,
        mode: 'auto',
        install_cmd: 'pip install astro-prospector',
      },
      {
        id: 'cloudy',
        toolkit_id: 'cloudy',
        name: 'CLOUDY',
        category: 'CGM & Spectroscopy',
        kind: 'binary',
        import_name: 'cloudy',
        pip_package: 'cloudy',
        installed: true,
        version: '23.01',
        mode: 'auto',
        install_cmd: 'mamba install -c conda-forge cloudy',
      },
    ],
    ...overrides,
  };
}

describe('Phase B6: Backend Provenance Resolution & Live Status Cache', () => {
  beforeEach(() => {
    resetBackendsStatusCacheForTests();
    settingsStore.reset();
  });

  afterEach(() => {
    resetBackendsStatusCacheForTests();
    settingsStore.reset();
  });

  it('normalizes aliased toolkit slugs and isolates trident vs yt-workbench while preserving trident-yt multi-package matching', () => {
    assert.equal(normalizeBackendToolkitKey('trident-yt'), 'trident-yt');
    assert.equal(normalizeBackendToolkitKey('trident'), 'trident-yt');
    assert.equal(normalizeBackendToolkitKey('CLOUDY-TOOLKIT'), 'cloudy');
    assert.equal(normalizeBackendToolkitKey('galpy'), 'galpy-gala');

    const payload = makeMockPayload();
    assert.deepEqual(
      matchPackagesForToolkit('trident', payload.packages).map((p) => p.id),
      ['trident'],
    );
    assert.deepEqual(
      matchPackagesForToolkit('yt-workbench', payload.packages).map((p) => p.id),
      ['yt'],
    );
    assert.deepEqual(
      matchPackagesForToolkit('trident-yt', payload.packages).map((p) => p.id),
      ['yt', 'trident'],
    );
  });

  it('resolves Native Upstream when installed in auto/upstream mode and Built-in Preview when forced or missing', () => {
    const payload = makeMockPayload();

    // Installed in auto mode -> Native Upstream with version
    const pynebNative = resolveToolkitBackendProvenance('pyneb', payload, {});
    assert.equal(pynebNative.kind, 'native');
    assert.equal(pynebNative.label, 'Native Upstream');
    assert.equal(pynebNative.installed, true);
    assert.equal(pynebNative.version, '1.1.19');
    assert.ok(pynebNative.tooltip.includes('v1.1.19'));
    assert.ok(pynebNative.tooltip.includes('Scientific Backends'));

    // Trident must NOT report Native Upstream when only yt is installed and trident is missing
    const tridentWithoutPkg = resolveToolkitBackendProvenance('trident', payload, {});
    assert.equal(tridentWithoutPkg.kind, 'preview');
    assert.equal(tridentWithoutPkg.label, 'Built-in Preview');
    assert.equal(tridentWithoutPkg.installed, false);

    // Native yt Workbench reports Native Upstream when yt is installed
    const ytNative = resolveToolkitBackendProvenance('yt-workbench', payload, {});
    assert.equal(ytNative.kind, 'native');
    assert.equal(ytNative.label, 'Native Upstream');
    assert.equal(ytNative.version, '4.3.1');

    // Explicit { trident: 'preview' } override forces Built-in Preview even when trident + yt are installed
    const bothInstalled = {
      ...payload,
      packages: payload.packages.map((p) =>
        p.id === 'trident' ? { ...p, installed: true, version: '1.4.2' } : p,
      ),
    };
    const tridentForcedPreview = resolveToolkitBackendProvenance('trident', bothInstalled, {
      trident: 'preview',
    });
    assert.equal(tridentForcedPreview.kind, 'preview');
    assert.equal(tridentForcedPreview.label, 'Built-in Preview');
    assert.equal(tridentForcedPreview.mode, 'preview');
    assert.equal(
      resolveToolkitBackendProvenance('yt-workbench', bothInstalled, { trident: 'preview' }).kind,
      'native',
    );

    // User forces Fast Preview in settings -> Built-in Preview even though installed
    const pynebForcedPreview = resolveToolkitBackendProvenance('pyneb', payload, {
      pyneb: 'preview',
    });
    assert.equal(pynebForcedPreview.kind, 'preview');
    assert.equal(pynebForcedPreview.label, 'Built-in Preview');
    assert.equal(pynebForcedPreview.mode, 'preview');
    assert.equal(pynebForcedPreview.installed, true);
    assert.ok(pynebForcedPreview.tooltip.includes('forced in Settings'));

    // Not installed in auto mode -> Built-in Preview
    const prospectorPreview = resolveToolkitBackendProvenance('prospector', payload, {});
    assert.equal(prospectorPreview.kind, 'preview');
    assert.equal(prospectorPreview.label, 'Built-in Preview');
    assert.equal(prospectorPreview.installed, false);

    // Not installed with upstream requested -> Built-in Preview fallback note
    const prospectorUpstreamMissing = resolveToolkitBackendProvenance('prospector', payload, {
      prospector: 'upstream',
    });
    assert.equal(prospectorUpstreamMissing.kind, 'preview');
    assert.equal(prospectorUpstreamMissing.label, 'Built-in Preview');
    assert.ok(prospectorUpstreamMissing.tooltip.includes('not installed'));

    // Unprobed (payload null) -> Built-in Preview gracefully
    const unprobed = resolveToolkitBackendProvenance('pyneb', null, {});
    assert.equal(unprobed.kind, 'preview');
    assert.equal(unprobed.probed, false);
    assert.equal(unprobed.label, 'Built-in Preview');
  });

  it('labels an installed package that HaloSight does not execute as Built-in Preview (89C)', () => {
    const payload = makeMockPayload();
    const prospector = payload.packages.find((p) => p.id === 'prospector')!;
    const detectedOnly = {
      ...payload,
      packages: payload.packages.map((p) =>
        p === prospector ? { ...p, installed: true, version: '1.4.1', upstream_exec: false } : p,
      ),
    };
    const res = resolveToolkitBackendProvenance('prospector', detectedOnly, {});
    assert.equal(res.kind, 'preview');
    assert.equal(res.label, 'Built-in Preview');
    assert.equal(res.mode, 'auto');
    assert.equal(res.installed, true);
    assert.ok(res.tooltip.includes('still runs the built-in engine'));
    // Preserves explicit upstream mode when upstream_exec is false.
    const resUpstream = resolveToolkitBackendProvenance('prospector', detectedOnly, {
      prospector: 'upstream',
    });
    assert.equal(resUpstream.kind, 'preview');
    assert.equal(resUpstream.mode, 'upstream');
    assert.equal(resUpstream.installed, true);
    // Servers that predate upstream_exec keep the old behaviour.
    assert.equal(resolveToolkitBackendProvenance('pyneb', payload, {}).kind, 'native');
  });

  it('fetches /api/backends/status with caching, force refresh, error fallback, and subscriber updates', async () => {
    const payload = makeMockPayload();
    const seenUrls: string[] = [];
    const notifications: Array<BackendsStatusPayload | null> = [];
    const unsub = subscribeBackendsStatus((p) => notifications.push(p));

    const mockFetch = (async (input: string | URL) => {
      seenUrls.push(String(input));
      return {
        ok: true,
        json: async () => payload,
      } as Response;
    }) as unknown as typeof fetch;

    const first = await fetchBackendsStatus({ fetcher: mockFetch, apiBase: 'http://test.local' });
    assert.ok(first);
    assert.equal(first.installed_packages, 3);
    assert.equal(seenUrls.length, 1);
    assert.equal(seenUrls[0], 'http://test.local/api/backends/status');
    assert.equal(notifications.length, 1);
    assert.equal(getCachedBackendsStatus()?.installed_packages, 3);

    // Second call uses cache without hitting network
    const cached = await fetchBackendsStatus({ fetcher: mockFetch, apiBase: 'http://test.local' });
    assert.equal(cached, first);
    assert.equal(seenUrls.length, 1);

    // Force refresh appends ?refresh=1
    await fetchBackendsStatus({ force: true, fetcher: mockFetch, apiBase: 'http://test.local' });
    assert.equal(seenUrls.length, 2);
    assert.equal(seenUrls[1], 'http://test.local/api/backends/status?refresh=1');

    // Network error preserves previous cached payload without throwing
    const failingFetch = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const afterErr = await fetchBackendsStatus({
      force: true,
      fetcher: failingFetch,
      apiBase: 'http://test.local',
    });
    assert.equal(afterErr?.installed_packages, 3);

    unsub();
  });
});

// Minimal DOM harness for floating toolkit window & tiling verification
class MiniClassList {
  private readonly set = new Set<string>();
  add(...names: string[]) {
    for (const n of names) if (n) this.set.add(n);
  }
  remove(...names: string[]) {
    for (const n of names) this.set.delete(n);
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === true) {
      this.set.add(name);
      return true;
    }
    if (force === false) {
      this.set.delete(name);
      return false;
    }
    if (this.set.has(name)) {
      this.set.delete(name);
      return false;
    }
    this.set.add(name);
    return true;
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
  toString(): string {
    return Array.from(this.set).join(' ');
  }
}

class MiniNode {
  parentNode: MiniElement | null = null;
  get isConnected(): boolean {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur === fakeBody) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
}

class MiniTextNode extends MiniNode {
  constructor(public textContent: string) {
    super();
  }
}

class MiniElement extends MiniNode {
  readonly tagName: string;
  id = '';
  tabIndex = -1;
  hidden = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  readonly classList = new MiniClassList();
  readonly childNodes: MiniNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  private _innerHTML = '';
  textContent = '';

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  get className(): string {
    return this.classList.toString();
  }
  set className(val: string) {
    for (const cls of this.classList.toString().split(/\s+/)) {
      if (cls) this.classList.remove(cls);
    }
    for (const cls of val.split(/\s+/)) {
      if (cls) this.classList.add(cls);
    }
  }
  get innerHTML(): string {
    if (this._innerHTML) return this._innerHTML;
    return this.childNodes
      .map((child) => {
        if (child instanceof MiniTextNode) return child.textContent;
        if (child instanceof MiniElement) return child.serializeOuter();
        return '';
      })
      .join('');
  }
  set innerHTML(val: string) {
    this._innerHTML = val;
    this.childNodes.length = 0;
  }
  serializeOuter(): string {
    const attrsStr = Array.from(this.attrs.entries())
      .map(([k, v]) => ` ${k}="${v}"`)
      .join('');
    const tag = this.tagName.toLowerCase();
    const content = this.innerHTML || this.textContent;
    return `<${tag}${attrsStr}>${content}</${tag}>`;
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
    if (name === 'id') this.id = val;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(ev: { type: string; target?: unknown; stopPropagation?: () => void }): void {
    const arr = this.listeners.get(ev.type) ?? [];
    for (const fn of [...arr]) fn(ev);
  }
  focus(): void {
    fakeActiveElement = this;
  }
  private matchesSelector(selector: string): boolean {
    if (selector === '[data-action="open-backend-settings"]') {
      return this.attrs.get('data-action') === 'open-backend-settings' || this.dataset.action === 'open-backend-settings';
    }
    if (selector.startsWith('.')) {
      return this.classList.contains(selector.slice(1));
    }
    const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (attrMatch) {
      return this.attrs.get(attrMatch[1]) === attrMatch[2];
    }
    return this.tagName === selector.toUpperCase();
  }
  closest(selector: string): MiniElement | null {
    if (this.matchesSelector(selector)) return this;
    return this.parentNode ? this.parentNode.closest(selector) : null;
  }
  querySelector(selector: string): MiniElement | null {
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        if (child.matchesSelector(selector)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
    }
    return null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        if (child.matchesSelector(selector)) out.push(child);
        out.push(...child.querySelectorAll(selector));
      }
    }
    return out;
  }
}

let fakeBody: MiniElement;
let fakeActiveElement: MiniElement | null = null;

function installMiniDom(): () => void {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  fakeBody = new MiniElement('body');
  fakeActiveElement = null;

  (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
  (globalThis as Record<string, unknown>).document = {
    body: fakeBody,
    get activeElement() {
      return fakeActiveElement;
    },
    createElement: (tag: string) => new MiniElement(tag),
    createTextNode: (text: string) => new MiniTextNode(text),
    createComment: () => new MiniNode(),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as Record<string, unknown>).window = {
    innerWidth: 1440,
    innerHeight: 900,
    location: { href: 'http://localhost:5173/' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  return () => {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevHtmlEl === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
    else (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
  };
}

describe('Phase B6: Multi-Toolkit Floating Windows & Live Provenance Pill', () => {
  let restoreDom: () => void;
  let mgr: FloatingWindowManager;

  beforeEach(() => {
    restoreDom = installMiniDom();
    resetBackendsStatusCacheForTests();
    settingsStore.reset();
    mgr = new FloatingWindowManager({
      getViewport: () => ({ width: 1440, height: 900, topInset: 48, bottomInset: 56, sideInset: 12 }),
      syncStore: false,
    });
  });

  afterEach(() => {
    for (const win of mgr.listWindows()) {
      mgr.closeWindow(win.id);
    }
    mgr.stopSync();
    resetBackendsStatusCacheForTests();
    settingsStore.reset();
    restoreDom();
  });

  it('floats multiple toolkits, tiles them side-by-side, updates provenance live, and triggers Settings shortcut', () => {
    setCachedBackendsStatus(makeMockPayload());
    const openedSettingsFor: string[] = [];

    const cloudyWin = openFloatingToolkitWindow('cloudy', mgr, {
      onOpenBackendSettings: (id) => openedSettingsFor.push(id),
    });
    const prospectorWin = openFloatingToolkitWindow('prospector', mgr, {
      onOpenBackendSettings: (id) => openedSettingsFor.push(id),
    });

    assert.ok(cloudyWin, 'CLOUDY floating window should open');
    assert.ok(prospectorWin, 'Prospector floating window should open');
    assert.equal(mgr.listWindows().length, 2);

    // Tile both floating toolkits side-by-side (left / right halves)
    const tiled = mgr.tileAll('left-right');
    assert.equal(tiled.length, 2);
    assert.ok(tiled[0].x < tiled[1].x, 'Tiled windows must sit side-by-side');

    // CLOUDY is installed -> Native Upstream; Prospector is missing -> Built-in Preview
    const cloudyCard = (cloudyWin.bodyEl as unknown as MiniElement).childNodes[0] as MiniElement;
    const prospectorCard = (prospectorWin.bodyEl as unknown as MiniElement).childNodes[0] as MiniElement;
    assert.ok(cloudyCard.innerHTML.includes('Native Upstream'));
    assert.ok(cloudyCard.innerHTML.includes('data-provenance="native"'));
    assert.ok(prospectorCard.innerHTML.includes('Built-in Preview'));
    assert.ok(prospectorCard.innerHTML.includes('data-provenance="preview"'));

    // Switching CLOUDY to Fast Preview in settingsStore reactively updates the floating window pill
    settingsStore.setBackendMode('cloudy', 'preview');
    assert.ok(cloudyCard.innerHTML.includes('Built-in Preview'));
    assert.ok(cloudyCard.innerHTML.includes('data-provenance="preview"'));

    // Clicking the provenance pill invokes onOpenBackendSettings
    const fakeBtn = new MiniElement('button');
    fakeBtn.setAttribute('data-action', 'open-backend-settings');
    cloudyCard.dispatchEvent({
      type: 'click',
      target: fakeBtn,
      stopPropagation: () => {},
    });
    assert.deepEqual(openedSettingsFor, ['cloudy']);

    // Provenance button node identity and focus are preserved across store & backend updates
    const provBtn = cloudyCard.querySelector('[data-action="open-backend-settings"]');
    assert.ok(provBtn, 'provenance button should exist in floating toolkit card');
    provBtn.focus();
    assert.equal(fakeActiveElement, provBtn);
    settingsStore.setBackendMode('cloudy', 'auto');
    setCachedBackendsStatus(makeMockPayload());
    const provBtnAfter = cloudyCard.querySelector('[data-action="open-backend-settings"]');
    assert.equal(provBtnAfter, provBtn, 'in-place update must preserve provenance button DOM node');
    assert.equal(fakeActiveElement, provBtn, 'in-place update must preserve keyboard focus on provenance button');
    assert.equal(provBtn.getAttribute('data-provenance'), 'native');
  });

  it('resolves multi-package toolkits per package before aggregating and publishes cache resets cleanly', () => {
    const multiPayload = makeMockPayload({
      modes: { trident: 'preview' },
      packages: [
        {
          id: 'trident',
          name: 'Trident',
          toolkit_id: 'trident-yt',
          category: 'CGM & Spectroscopy',
          kind: 'python',
          import_name: 'trident',
          pip_package: 'trident',
          installed: true,
          version: '1.2.0',
          install_cmd: 'pip install trident',
          mode: 'preview',
          effective_mode: 'preview',
        },
        {
          id: 'yt',
          name: 'yt',
          toolkit_id: 'trident-yt',
          category: 'CGM & Spectroscopy',
          kind: 'python',
          import_name: 'yt',
          pip_package: 'yt',
          installed: true,
          version: '4.3.1',
          install_cmd: 'pip install yt',
          mode: 'auto',
          effective_mode: 'upstream',
        },
      ],
    });

    // Forcing trident to preview while yt stays auto still reports Native Upstream using yt
    const withYtNative = resolveToolkitBackendProvenance('trident-yt', multiPayload, {
      trident: 'preview',
    });
    assert.equal(withYtNative.kind, 'native');
    assert.equal(withYtNative.label, 'Native Upstream');
    assert.equal(withYtNative.version, '4.3.1');

    // Uninstalled trident forced to upstream + installed yt forced to preview must NOT report Native Upstream
    const mixedPayload = makeMockPayload({
      packages: [
        {
          id: 'trident',
          name: 'Trident',
          toolkit_id: 'trident-yt',
          category: 'CGM & Spectroscopy',
          kind: 'python',
          import_name: 'trident',
          pip_package: 'trident',
          installed: false,
          version: null,
          install_cmd: 'pip install trident',
          mode: 'upstream',
          effective_mode: 'preview',
        },
        {
          id: 'yt',
          name: 'yt',
          toolkit_id: 'trident-yt',
          category: 'CGM & Spectroscopy',
          kind: 'python',
          import_name: 'yt',
          pip_package: 'yt',
          installed: true,
          version: '4.3.1',
          install_cmd: 'pip install yt',
          mode: 'preview',
          effective_mode: 'preview',
        },
      ],
    });
    const mixedProv = resolveToolkitBackendProvenance('trident-yt', mixedPayload, {
      trident: 'upstream',
      yt: 'preview',
    });
    assert.equal(mixedProv.kind, 'preview');
    assert.equal(mixedProv.label, 'Built-in Preview');
    assert.equal(mixedProv.mode, 'preview');

    // Toolkit-level preview override applies to all packages in the toolkit
    const toolkitOverride = resolveToolkitBackendProvenance('trident-yt', multiPayload, {
      'trident-yt': 'preview',
    });
    assert.equal(toolkitOverride.kind, 'preview');
    assert.equal(toolkitOverride.mode, 'preview');

    // Mutating the original payload object after setCachedBackendsStatus must not corrupt the cache
    const mutablePayload = makeMockPayload({
      modes: { cloudy: 'preview' },
      packages: [
        {
          id: 'cloudy',
          name: 'CLOUDY',
          toolkit_id: 'cloudy',
          category: 'Photoionization',
          kind: 'cli',
          import_name: 'cloudy',
          pip_package: 'cloudy',
          installed: true,
          version: '23.01',
          install_cmd: 'conda install cloudy',
          mode: 'preview',
          effective_mode: 'preview',
        },
      ],
    });
    setCachedBackendsStatus(mutablePayload);
    const cloudyWin = openFloatingToolkitWindow('cloudy', mgr);
    assert.ok(cloudyWin);
    const cloudyCard = (cloudyWin.bodyEl as unknown as MiniElement).childNodes[0] as MiniElement;
    assert.ok(cloudyCard.innerHTML.includes('data-provenance="preview"'));

    // Mutating caller's object does not mutate cached copy
    mutablePayload.modes = {};
    mutablePayload.packages[0].mode = 'auto';
    assert.equal(getCachedBackendsStatus()?.packages[0].mode, 'preview');

    // Publishing the reset payload via setCachedBackendsStatus updates the floating window live
    setCachedBackendsStatus(mutablePayload);
    assert.ok(cloudyCard.innerHTML.includes('data-provenance="native"'));
    assert.ok(cloudyCard.innerHTML.includes('Native Upstream'));
  });
});

describe('Phase B6: LabsHubModal, main.ts, and UI Invariant Wiring', () => {
  it('wires Float button, backend provenance pill, and Settings Scientific Backends shortcut cleanly', () => {
    const labsSrc = src('components/LabsHubModal.ts');
    const mainSrc = src('main.ts');
    const settingsSrc = src('components/SettingsModal.ts');
    const provSrc = src('lib/backendProvenance.ts');

    assert.ok(labsSrc.includes('data-action="float-toolkit"'), 'LabsHubModal must wire Float button');
    assert.ok(labsSrc.includes('data-action="open-backend-settings"'), 'LabsHubModal must wire Settings Scientific Backends shortcut');
    assert.ok(labsSrc.includes('labs-hub-status'), 'LabsHubModal must render backend provenance pill');
    assert.ok(labsSrc.includes('resolveToolkitBackendProvenance'), 'LabsHubModal must resolve live backend provenance');
    assert.ok(labsSrc.includes('fetchBackendsStatus'), 'LabsHubModal must probe /api/backends/status on open');
    assert.ok(labsSrc.includes('subscribeBackendsStatus'), 'LabsHubModal must subscribe to backend status updates');

    assert.ok(
      mainSrc.includes("openSettingsModal('scientific_backends')"),
      'main.ts must route onOpenBackendSettings to Settings -> Scientific Backends',
    );
    assert.ok(
      mainSrc.includes('onOpenBackendSettings'),
      'main.ts must wire onOpenBackendSettings into LabsHubModal',
    );
    assert.ok(
      settingsSrc.includes('setCachedBackendsStatus(sanitizedPayload)') ||
        settingsSrc.includes('setCachedBackendsStatus(data)'),
      'SettingsModal must keep shared backend status cache synchronized',
    );

    // Zero raw title=, zero middle dots, zero bullets across all modified UI sources
    for (const [name, content] of [
      ['backendProvenance.ts', provSrc],
      ['LabsHubModal.ts', labsSrc],
      ['FloatingWindowManager.ts', src('components/FloatingWindowManager.ts')],
      ['tactile-workspaces.css', src('styles/tactile-workspaces.css')],
      ['labs-hub-tactile-calm.css', src('styles/labs-hub-tactile-calm.css')],
      ['floating-windows.css', src('styles/floating-windows.css')],
    ] as const) {
      assert.equal(content.includes('\u00b7'), false, `${name} must not contain middle dots`);
      assert.equal(content.includes('\u2022'), false, `${name} must not contain bullet characters`);
      if (name.endsWith('.ts')) {
        assert.equal(/\stitle=/.test(content), false, `${name} must not contain raw title= attributes`);
      }
    }
  });
});
