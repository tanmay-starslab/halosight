import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  ASTRO_RENDER_ENGINE_MODES,
  SPLAT_RADIATIVE_TRANSFER_MODES,
  RenderStudioPanel,
  createDefaultRenderStudioState,
  type RenderStudioCameraState,
  type RenderStudioClipState,
  type RenderStudioHost,
  type RenderStudioPostFxState,
  type RenderStudioState,
  type SplatRenderModeConfig,
} from '../components/RenderStudioPanel';
import { Viewport3D } from '../components/Viewport3D';
import { store } from '../state/store';
import { requestLayerResync, takeLayerResync } from '../lib/layerSync';

class FakeClassList {
  private set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.set.add(token);
      return true;
    }
    if (force === false) {
      this.set.delete(token);
      return false;
    }
    if (this.set.has(token)) {
      this.set.delete(token);
      return false;
    }
    this.set.add(token);
    return true;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeElement {
  tagName: string;
  id = '';
  type = '';
  value = '';
  min = '';
  max = '';
  step = '';
  placeholder = '';
  maxLength = 0;
  hidden = false;
  inert = false;
  tabIndex = 0;
  textContent = '';
  title = '';
  src = '';
  allow = '';
  clientHeight = 720;
  clientWidth = 1280;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classList = new FakeClassList();
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  contentWindow: { postMessage: (payload: unknown, targetOrigin: string) => void } | null = null;
  private _innerHTML = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  set className(v: string) {
    this.classList = new FakeClassList();
    for (const tok of v.split(/\s+/)) {
      if (tok) this.classList.add(tok);
    }
  }
  get className(): string {
    return '';
  }

  set innerHTML(v: string) {
    this._innerHTML = v;
    if (v === '') this.children = [];
  }
  get innerHTML(): string {
    return this._innerHTML;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'title') this.title = value;
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = value;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'title') this.title = '';
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const n of nodes) {
      if (typeof n !== 'string') this.appendChild(n);
    }
  }

  replaceWith(next: FakeElement): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) {
      next.parentNode = this.parentNode;
      this.parentNode.children.splice(idx, 1, next);
      this.parentNode = null;
    }
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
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

  dispatchEvent(ev: { type: string; stopPropagation?: () => void; preventDefault?: () => void }): void {
    const wrapped = {
      stopPropagation: () => {},
      preventDefault: () => {},
      ...ev,
      target: this,
      currentTarget: this,
    };
    for (const fn of this.listeners.get(ev.type) ?? []) {
      fn(wrapped);
    }
  }

  click(): void {
    this.dispatchEvent({ type: 'click' });
  }

  focus(): void {}

  matches(selector: string): boolean {
    const attrEq = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
    if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
    const attrOnly = selector.match(/^\[([^=\]]+)\]$/);
    if (attrOnly) return this.attributes.has(attrOnly[1]);
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function installFakeBrowserEnv(): {
  postedMessages: Array<Record<string, unknown>>;
  dispatchWindowMessage: (data: Record<string, unknown>, source: unknown) => void;
  dispatchWindowEvent: (type: string, detail: unknown) => void;
  cleanup: () => void;
} {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevCustomEvent = (globalThis as Record<string, unknown>).CustomEvent;

  const postedMessages: Array<Record<string, unknown>> = [];
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const documentElement = new FakeElement('html');

  const fakeDoc = {
    head,
    body,
    documentElement,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'iframe') {
        el.contentWindow = {
          postMessage: (payload: unknown) => {
            if (payload && typeof payload === 'object') {
              postedMessages.push(payload as Record<string, unknown>);
            }
          },
        };
      }
      return el;
    },
    getElementById: (id: string) => {
      for (const root of [head, body]) {
        const stack = [...root.children];
        while (stack.length > 0) {
          const cur = stack.shift()!;
          if (cur.id === id) return cur;
          stack.push(...cur.children);
        }
      }
      return null;
    },
  };

  class FakeCustomEvent<T = unknown> {
    type: string;
    detail: T;
    constructor(type: string, init?: { detail?: T }) {
      this.type = type;
      this.detail = (init?.detail ?? null) as T;
    }
  }

  const fakeWin = {
    location: { origin: 'http://localhost:5173', href: 'http://localhost:5173/' },
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent: (ev: { type: string; detail?: unknown }) => {
      for (const fn of winListeners.get(ev.type) ?? []) {
        fn(ev);
      }
      return true;
    },
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).CustomEvent = FakeCustomEvent;

  return {
    postedMessages,
    dispatchWindowMessage: (data, source) => {
      for (const fn of winListeners.get('message') ?? []) {
        fn({ data, source });
      }
    },
    dispatchWindowEvent: (type, detail) => {
      fakeWin.dispatchEvent(new FakeCustomEvent(type, { detail }));
    },
    cleanup: () => {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
      if (prevCustomEvent === undefined) delete (globalThis as Record<string, unknown>).CustomEvent;
      else (globalThis as Record<string, unknown>).CustomEvent = prevCustomEvent;
    },
  };
}

function createMockHost(): {
  host: RenderStudioHost;
  renderStudioCalls: RenderStudioState[];
  cameraCalls: Array<RenderStudioCameraState & { reset?: boolean; explicitOrbit?: boolean }>;
  postFxCalls: RenderStudioPostFxState[];
  clipCalls: RenderStudioClipState[];
  splatModeCalls: SplatRenderModeConfig[];
} {
  const renderStudioCalls: RenderStudioState[] = [];
  const cameraCalls: Array<RenderStudioCameraState & { reset?: boolean; explicitOrbit?: boolean }> = [];
  const postFxCalls: RenderStudioPostFxState[] = [];
  const clipCalls: RenderStudioClipState[] = [];
  const splatModeCalls: SplatRenderModeConfig[] = [];
  const host: RenderStudioHost = {
    applyRenderStudio: (s) => renderStudioCalls.push(s),
    applyStudioCamera: (c) => cameraCalls.push(c),
    applyStudioPostFx: (p) => postFxCalls.push(p),
    applyStudioClip: (cl) => clipCalls.push(cl),
    applySplatRenderMode: (cfg) => splatModeCalls.push(cfg),
  };
  return { host, renderStudioCalls, cameraCalls, postFxCalls, clipCalls, splatModeCalls };
}

describe('Wave 94B: Astro-3DGS Render Engine Mode & Radiative Transfer selector UI', () => {
  it('defaults to volume-raymarch and optically-thin in RenderStudioPanel state and DOM', () => {
    const defaults = createDefaultRenderStudioState();
    assert.equal(defaults.renderEngine.engineMode, 'volume-raymarch');
    assert.equal(defaults.renderEngine.radiativeTransfer, 'optically-thin');

    const env = installFakeBrowserEnv();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: null, initialOpen: true });

      assert.deepEqual(panel.getSplatRenderMode(), {
        engineMode: 'volume-raymarch',
        radiativeTransfer: 'optically-thin',
      });

      const root = panel.el as unknown as FakeElement;
      const volBtn = root.querySelector('[data-rs-engine-mode="volume-raymarch"]');
      const splatBtn = root.querySelector('[data-rs-engine-mode="astro-3dgs"]');
      const hybridBtn = root.querySelector('[data-rs-engine-mode="hybrid-volume-3dgs"]');
      assert.ok(volBtn, 'Volume Raymarch button must exist');
      assert.ok(splatBtn, 'Astro-3DGS Splats button must exist');
      assert.ok(hybridBtn, 'Hybrid: Volume + 3DGS Stars/Dust button must exist');

      assert.equal(volBtn!.getAttribute('aria-pressed'), 'true');
      assert.equal(volBtn!.classList.contains('active'), true);
      assert.equal(splatBtn!.getAttribute('aria-pressed'), 'false');
      assert.equal(hybridBtn!.getAttribute('aria-pressed'), 'false');

      const thinBtn = root.querySelector('[data-rs-rt-mode="optically-thin"]');
      const dustBtn = root.querySelector('[data-rs-rt-mode="beer-lambert"]');
      assert.ok(thinBtn, 'Optically Thin Additive button must exist');
      assert.ok(dustBtn, 'Beer-Lambert Dust button must exist');
      assert.equal(thinBtn!.getAttribute('aria-pressed'), 'true');
      assert.equal(dustBtn!.getAttribute('aria-pressed'), 'false');

      panel.dispose();
    } finally {
      env.cleanup();
    }
  });

  it('switches cleanly between all 3 render engine modes and both radiative transfer sub-modes', () => {
    const env = installFakeBrowserEnv();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: null, initialOpen: true });
      const root = panel.el as unknown as FakeElement;

      const splatBtn = root.querySelector('[data-rs-engine-mode="astro-3dgs"]')!;
      const hybridBtn = root.querySelector('[data-rs-engine-mode="hybrid-volume-3dgs"]')!;
      const volBtn = root.querySelector('[data-rs-engine-mode="volume-raymarch"]')!;
      const thinBtn = root.querySelector('[data-rs-rt-mode="optically-thin"]')!;
      const dustBtn = root.querySelector('[data-rs-rt-mode="beer-lambert"]')!;
      const rtWrap = root.querySelector('[data-rs-rt-submode-wrap]')!;

      // Switch to Astro-3DGS Splats
      splatBtn.click();
      assert.deepEqual(panel.getSplatRenderMode(), {
        engineMode: 'astro-3dgs',
        radiativeTransfer: 'optically-thin',
      });
      assert.equal(splatBtn.getAttribute('aria-pressed'), 'true');
      assert.equal(volBtn.getAttribute('aria-pressed'), 'false');
      assert.equal(rtWrap.dataset.splatActive, 'true');
      assert.deepEqual(mock.splatModeCalls.at(-1), {
        engineMode: 'astro-3dgs',
        radiativeTransfer: 'optically-thin',
      });

      // Switch RT sub-mode to Beer-Lambert Dust
      dustBtn.click();
      assert.deepEqual(panel.getSplatRenderMode(), {
        engineMode: 'astro-3dgs',
        radiativeTransfer: 'beer-lambert',
      });
      assert.equal(dustBtn.getAttribute('aria-pressed'), 'true');
      assert.equal(thinBtn.getAttribute('aria-pressed'), 'false');
      assert.deepEqual(mock.splatModeCalls.at(-1), {
        engineMode: 'astro-3dgs',
        radiativeTransfer: 'beer-lambert',
      });

      // Switch to Hybrid: Volume + 3DGS Stars/Dust (preserves chosen RT sub-mode)
      hybridBtn.click();
      assert.deepEqual(panel.getSplatRenderMode(), {
        engineMode: 'hybrid-volume-3dgs',
        radiativeTransfer: 'beer-lambert',
      });
      assert.equal(hybridBtn.getAttribute('aria-pressed'), 'true');
      assert.equal(rtWrap.dataset.splatActive, 'true');
      assert.deepEqual(mock.splatModeCalls.at(-1), {
        engineMode: 'hybrid-volume-3dgs',
        radiativeTransfer: 'beer-lambert',
      });

      // Switch RT sub-mode back to Optically Thin Additive
      thinBtn.click();
      assert.deepEqual(panel.getSplatRenderMode(), {
        engineMode: 'hybrid-volume-3dgs',
        radiativeTransfer: 'optically-thin',
      });
      assert.deepEqual(mock.splatModeCalls.at(-1), {
        engineMode: 'hybrid-volume-3dgs',
        radiativeTransfer: 'optically-thin',
      });

      // Switch back to Volume Raymarch
      volBtn.click();
      assert.deepEqual(panel.getSplatRenderMode(), {
        engineMode: 'volume-raymarch',
        radiativeTransfer: 'optically-thin',
      });
      assert.equal(rtWrap.dataset.splatActive, 'false');
      assert.deepEqual(mock.splatModeCalls.at(-1), {
        engineMode: 'volume-raymarch',
        radiativeTransfer: 'optically-thin',
      });

      panel.dispose();
    } finally {
      env.cleanup();
    }
  });

  it('strictly preserves Wave 85B invariants: never turns on overlays, clobbers user settings, or stops active auto-orbit', () => {
    const env = installFakeBrowserEnv();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: null, initialOpen: true });
      const root = panel.el as unknown as FakeElement;

      // User configures custom volume/stars/postfx settings and turns auto-orbit ON while overlays remain OFF
      const orbitToggle = root.querySelector('[data-rs-toggle-ctrl="cam-orbit"]')!;
      orbitToggle.click();
      const opacitySlider = root.querySelector('[data-rs-control="vol-opacity"]')!;
      opacitySlider.value = '0.52';
      opacitySlider.dispatchEvent({ type: 'input' });
      const dustSlider = root.querySelector('[data-rs-control="dust-strength"]')!;
      dustSlider.value = '1.45';
      dustSlider.dispatchEvent({ type: 'input' });

      const beforeState = panel.getState();
      assert.equal(beforeState.camera.autoOrbit, true);
      assert.equal(beforeState.overlays.showSightlines, false);
      assert.equal(beforeState.overlays.showVirialSphere, false);
      assert.equal(beforeState.overlays.showTriad, false);
      assert.equal(beforeState.overlays.showImpactRings, false);
      assert.equal(beforeState.overlays.showVelocityVectors, false);
      assert.equal(beforeState.volume.opacity, 0.52);
      assert.equal(beforeState.stars.dustStrength, 1.45);

      const renderStudioCallCountBefore = mock.renderStudioCalls.length;
      const cameraCallCountBefore = mock.cameraCalls.length;
      const postFxCallCountBefore = mock.postFxCalls.length;
      const clipCallCountBefore = mock.clipCalls.length;

      // Cycle through all render engine modes and radiative transfer sub-modes
      root.querySelector('[data-rs-engine-mode="astro-3dgs"]')!.click();
      root.querySelector('[data-rs-rt-mode="beer-lambert"]')!.click();
      root.querySelector('[data-rs-engine-mode="hybrid-volume-3dgs"]')!.click();
      root.querySelector('[data-rs-rt-mode="optically-thin"]')!.click();
      root.querySelector('[data-rs-engine-mode="volume-raymarch"]')!.click();

      const afterState = panel.getState();
      // Active orbit must remain ON
      assert.equal(afterState.camera.autoOrbit, true, 'Switching render engine mode must never stop active auto-orbit');
      // Overlays must remain strictly OFF
      assert.equal(afterState.overlays.showSightlines, false, 'Switching render engine mode must never turn on sightlines');
      assert.equal(afterState.overlays.showVirialSphere, false, 'Switching render engine mode must never turn on virial sphere');
      assert.equal(afterState.overlays.showTriad, false, 'Switching render engine mode must never turn on L-vector/triad');
      assert.equal(afterState.overlays.showImpactRings, false, 'Switching render engine mode must never turn on impact rings');
      assert.equal(
        afterState.overlays.showVelocityVectors,
        false,
        'Switching render engine mode must never turn on velocity vectors',
      );
      // User settings must remain untouched
      assert.equal(afterState.volume.opacity, 0.52);
      assert.equal(afterState.stars.dustStrength, 1.45);
      // No spurious overlay/camera/postfx/clip side-effect calls
      assert.equal(mock.renderStudioCalls.length, renderStudioCallCountBefore);
      assert.equal(mock.cameraCalls.length, cameraCallCountBefore);
      assert.equal(mock.postFxCalls.length, postFxCallCountBefore);
      assert.equal(mock.clipCalls.length, clipCallCountBefore);

      panel.dispose();
    } finally {
      env.cleanup();
    }
  });

  it('forwards cgs:set-splat-render-mode through Viewport3D postMessage without mutating overlays or active orbit', () => {
    const env = installFakeBrowserEnv();
    const prevAutoOrbit = store.get().autoOrbit;
    const prevLayers = { ...store.get().layers };
    try {
      store.patch({ autoOrbit: true });
      store.updateLayers({ sightline: false, virialShell: false });

      const viewport = new Viewport3D();
      assert.deepEqual(viewport.getSplatRenderMode(), {
        engineMode: 'volume-raymarch',
        radiativeTransfer: 'optically-thin',
      });

      const iframe = (viewport.el as unknown as FakeElement).querySelector('iframe')!;
      assert.ok(iframe && iframe.contentWindow, 'Viewport3D must mount an iframe');

      // Queue mode change before iframe is ready -> replayed on cgs-unified3d-ready
      viewport.setSplatRenderMode({ engineMode: 'astro-3dgs', radiativeTransfer: 'beer-lambert' });
      assert.equal(
        env.postedMessages.some((m) => m.type === 'cgs:set-splat-render-mode'),
        false,
        'Should queue postMessage until iframe is ready',
      );

      env.dispatchWindowMessage({ type: 'cgs-unified3d-ready', loadId: 1 }, iframe.contentWindow);
      const replayed = env.postedMessages.find((m) => m.type === 'cgs:set-splat-render-mode');
      assert.ok(replayed, 'Must replay queued cgs:set-splat-render-mode once iframe becomes ready');
      assert.equal(replayed!.engineMode, 'astro-3dgs');
      assert.equal(replayed!.radiativeTransfer, 'beer-lambert');
      assert.equal(replayed!.scope, '3d-2d-rendering-only');

      // Clear posted messages and emit live mode switch via applySplatRenderMode
      env.postedMessages.length = 0;
      viewport.applySplatRenderMode({
        engineMode: 'hybrid-volume-3dgs',
        radiativeTransfer: 'optically-thin',
      });

      assert.equal(env.postedMessages.length, 1, 'Live mode switch must emit only cgs:set-splat-render-mode');
      assert.deepEqual(env.postedMessages[0], {
        type: 'cgs:set-splat-render-mode',
        engineMode: 'hybrid-volume-3dgs',
        radiativeTransfer: 'optically-thin',
        scope: '3d-2d-rendering-only',
      });

      // Also verify window CustomEvent forwarding
      env.postedMessages.length = 0;
      env.dispatchWindowEvent('cgs:set-splat-render-mode', {
        engineMode: 'volume-raymarch',
        radiativeTransfer: 'beer-lambert',
      });
      assert.equal(env.postedMessages.length, 1);
      assert.deepEqual(env.postedMessages[0], {
        type: 'cgs:set-splat-render-mode',
        engineMode: 'volume-raymarch',
        radiativeTransfer: 'beer-lambert',
        scope: '3d-2d-rendering-only',
      });

      // Verify store autoOrbit and overlays were NEVER altered
      assert.equal(store.get().autoOrbit, true, 'Viewport3D must preserve active autoOrbit');
      assert.equal(store.get().layers.sightline, false, 'Viewport3D must preserve sightline=false');
      assert.equal(store.get().layers.virialShell, false, 'Viewport3D must preserve virialShell=false');

      viewport.dispose();
    } finally {
      store.patch({ autoOrbit: prevAutoOrbit });
      store.updateLayers(prevLayers);
      env.cleanup();
    }
  });

  it('enforces Calm Graphite UI hygiene: zero raw title=, zero dot separators, zero emojis, explicit 3D/2D-only scope', () => {
    const env = installFakeBrowserEnv();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: null, initialOpen: true });
      const root = panel.el as unknown as FakeElement;
      const section = root.querySelector('[data-rs-render-engine-section]')!;
      assert.ok(section, 'Render Engine Mode section must be rendered');

      const allNodes: FakeElement[] = [];
      const walk = (node: FakeElement) => {
        allNodes.push(node);
        for (const ch of node.children) walk(ch);
      };
      walk(section);

      const emojiRe = /\p{Extended_Pictographic}/u;
      for (const node of allNodes) {
        assert.equal(node.getAttribute('title'), null, 'No element in Render Engine section may use raw title=');
        assert.equal(node.title, '', 'No element in Render Engine section may set .title');
        const text = node.textContent || '';
        const tip = node.getAttribute('data-tooltip') || '';
        for (const s of [text, tip]) {
          assert.equal(s.includes('\u00b7'), false, `Must not contain middle dot in: ${s}`);
          assert.equal(s.includes('\u2022'), false, `Must not contain bullet dot in: ${s}`);
          assert.equal(emojiRe.test(s), false, `Must not contain emoji in: ${s}`);
        }
      }

      // Verify every option has a data-tooltip and exact Calm Graphite label
      assert.deepEqual(
        ASTRO_RENDER_ENGINE_MODES.map((m) => m.label),
        ['Volume Raymarch', 'Astro-3DGS Splats', 'Hybrid: Volume + 3DGS Stars/Dust'],
      );
      assert.deepEqual(
        SPLAT_RADIATIVE_TRANSFER_MODES.map((m) => m.label),
        ['Optically Thin Additive', 'Beer-Lambert Dust'],
      );

      const scopeBadge = root.querySelector('[data-rs-engine-scope]')!;
      assert.ok(scopeBadge, 'Scope badge clarifying 3D/2D-only boundary must exist');
      const scopeTip = scopeBadge.getAttribute('data-tooltip') || '';
      assert.match(scopeTip, /1D absorption spectroscopy/i);

      panel.dispose();
    } finally {
      env.cleanup();
    }
  });

  it('mirrors the viewer star layer from cgs:view3d-rules into the store without echoing it (render.scene.layers F5)', () => {
    const env = installFakeBrowserEnv();
    const prevLayers = { ...store.get().layers };
    const prevMode = store.get().uiMode;
    try {
      store.setUiMode('research');
      store.updateLayers({ stars: true, dust: true, dustLaw: 'skirt' });
      const viewport = new Viewport3D();
      const iframe = (viewport.el as unknown as FakeElement).querySelector('iframe')!;
      env.dispatchWindowMessage({ type: 'cgs-unified3d-ready', loadId: 1 }, iframe.contentWindow);
      const rulesMsg = (view: Record<string, unknown>) =>
        env.dispatchWindowMessage({ type: 'cgs:view3d-rules', rules: {}, view }, iframe.contentWindow);
      const layerPosts = () =>
        env.postedMessages.filter((m) => m.type === 'cgs-toggle-layer' || m.type === 'cgs:set-star-render');

      // Render Studio picked Calzetti and the drawer turned dust off: the store follows, the iframe hears nothing.
      env.postedMessages.length = 0;
      rulesMsg({ starsAvailable: true, starsOn: true, dustOn: false, dustLaw: 'calzetti' });
      assert.equal(store.get().layers.dust, false);
      assert.equal(store.get().layers.dustLaw, 'calzetti');
      assert.deepEqual(layerPosts(), [], 'the back-sync must not be posted back to the iframe');

      // The next user change is still sent.
      store.updateLayers({ sightline: !store.get().layers.sightline });
      assert.ok(layerPosts().some((m) => m.layer === 'sightline'), 'later layer changes still reach the iframe');

      // Star-less object, loading object, Explorer: the user's stars choice survives.
      env.postedMessages.length = 0;
      rulesMsg({ starsAvailable: false, starsOn: false, dustOn: false, dustLaw: 'calzetti' });
      rulesMsg({ starsAvailable: null, starsOn: false, dustOn: false, dustLaw: 'calzetti' });
      assert.equal(store.get().layers.stars, true);
      store.setUiMode('explorer');
      rulesMsg({ starsAvailable: true, starsOn: false, dustOn: true, dustLaw: 'skirt' });
      assert.equal(store.get().layers.stars, true);
      assert.equal(store.get().layers.dustLaw, 'calzetti');
      viewport.dispose();
    } finally {
      store.setUiMode(prevMode);
      store.updateLayers(prevLayers);
      env.cleanup();
    }
  });

  it('a cgs:view3d-rules before the ready sync cannot overwrite the user star layer (render.scene.layers F5)', () => {
    const env = installFakeBrowserEnv();
    const prevLayers = { ...store.get().layers };
    const prevMode = store.get().uiMode;
    try {
      store.setUiMode('research');
      store.updateLayers({ stars: false, dust: true, dustLaw: 'calzetti' });
      const viewport = new Viewport3D();
      const iframe = (viewport.el as unknown as FakeElement).querySelector('iframe')!;
      // Viewer defaults reported before the host has sent its layers.
      env.dispatchWindowMessage(
        { type: 'cgs:view3d-rules', rules: {}, view: { starsAvailable: true, starsOn: true, dustOn: true, dustLaw: 'skirt' } },
        iframe.contentWindow,
      );
      assert.equal(store.get().layers.stars, false);
      assert.equal(store.get().layers.dustLaw, 'calzetti');
      env.dispatchWindowMessage({ type: 'cgs-unified3d-ready', loadId: 1 }, iframe.contentWindow);
      const sent = env.postedMessages.filter((m) => m.type === 'cgs:set-star-render').at(-1);
      assert.equal(sent?.on, false, 'the ready sync sends the user value, not the viewer default');
      assert.equal(sent?.dustLaw, 'calzetti');
      viewport.dispose();
    } finally {
      store.setUiMode(prevMode);
      store.updateLayers(prevLayers);
      env.cleanup();
    }
  });

  it('wires cgs:set-splat-render-mode in portals/unified3d/index.html and syncs incoming cgs:splat-render-mode-state', () => {
    const portalHtml = readFileSync(
      resolve(process.cwd(), '..', 'portals', 'unified3d', 'index.html'),
      'utf8',
    );
    assert.match(portalHtml, /msg\.type === "cgs:set-splat-render-mode"/);
    assert.match(portalHtml, /function applySplatRenderMode3D\(/);
    assert.match(portalHtml, /type: "cgs:splat-render-mode-state"/);

    const env = installFakeBrowserEnv();
    try {
      const viewport = new Viewport3D();
      const iframe = (viewport.el as unknown as FakeElement).querySelector('iframe')!;
      env.dispatchWindowMessage(
        {
          type: 'cgs:splat-render-mode-state',
          engineMode: 'hybrid-volume-3dgs',
          radiativeTransfer: 'beer-lambert',
          scope: '3d-2d-rendering-only',
        },
        iframe.contentWindow,
      );
      assert.deepEqual(viewport.getSplatRenderMode(), {
        engineMode: 'hybrid-volume-3dgs',
        radiativeTransfer: 'beer-lambert',
      });
      viewport.dispose();
    } finally {
      env.cleanup();
    }
  });

  it('posts only the changed layer key to the iframe, and a session resync posts them all once (render.scene.layers)', () => {
    const env = installFakeBrowserEnv();
    const prevLayers = { ...store.get().layers };
    try {
      // requested while no viewport is mounted: the ready sync serves it, so it must not linger to a later toggle
      requestLayerResync();
      const viewport = new Viewport3D();
      const iframe = (viewport.el as unknown as FakeElement).querySelector('iframe')!;
      env.dispatchWindowMessage({ type: 'cgs-unified3d-ready', loadId: 1 }, iframe.contentWindow);
      const layerMsgs = () => env.postedMessages.filter((m) => m.type === 'cgs-toggle-layer' || m.type === 'cgs:set-star-render');

      for (const key of ['sightline', 'virialShell'] as const) {
        env.postedMessages.length = 0;
        store.updateLayers({ [key]: !store.get().layers[key] });
        assert.deepEqual(layerMsgs(), [{ type: 'cgs-toggle-layer', layer: key, value: store.get().layers[key] }]);
      }

      env.postedMessages.length = 0;
      store.updateLayers({ dustOpacity: 1.75 });
      assert.deepEqual(layerMsgs(), [{ type: 'cgs:set-star-render', dustStrength: 1.75 }]);

      env.postedMessages.length = 0;
      requestLayerResync();
      store.updateLayers({ sightline: !store.get().layers.sightline });
      assert.deepEqual(
        layerMsgs().filter((m) => m.type === 'cgs-toggle-layer').map((m) => m.layer),
        ['gas', 'stars', 'dust', 'dustLaw', 'virialShell', 'sightline'],
      );
      assert.equal(layerMsgs().filter((m) => m.type === 'cgs:set-star-render').length, 1);

      viewport.dispose();
    } finally {
      takeLayerResync();
      store.updateLayers(prevLayers);
      env.cleanup();
    }
  });
});
