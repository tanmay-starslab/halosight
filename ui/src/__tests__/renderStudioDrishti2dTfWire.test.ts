import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DRISHTI_2D_TF_PRESETS,
  RenderStudioPanel,
  type RenderStudioCameraState,
  type RenderStudioClipState,
  type RenderStudioHost,
  type RenderStudioPostFxState,
  type RenderStudioState,
  type RenderStudioTransferFunction2DPayload,
} from '../components/RenderStudioPanel';
import { Viewport3D } from '../components/Viewport3D';
import {
  DEFAULT_TF2D_GRADIENT_BINS,
  DEFAULT_TF2D_VALUE_BINS,
  type TransferFunction2DPresetId,
} from '../lib/transferFunction2d';
import { store } from '../state/store';

const EXPECTED_PRESETS: ReadonlyArray<{ id: TransferFunction2DPresetId; name: string }> = [
  { id: 'filament-shock-boundaries', name: 'Filament & Shock Boundaries' },
  { id: 'multi-phase-core-halo', name: 'Multi-Phase Core + Halo' },
  { id: 'optically-thin-emission', name: 'Optically Thin Emission' },
  { id: 'iso-surface-shells', name: 'Iso-Surface Shells' },
];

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
  htmlFor = '';
  hidden = false;
  disabled = false;
  inert = false;
  tabIndex = 0;
  textContent = '';
  src = '';
  title = '';
  allow = '';
  clientWidth = 1024;
  clientHeight = 768;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classList = new FakeClassList();
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  contentWindow: { postMessage: (msg: unknown, targetOrigin: string) => void } | null = null;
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

  removeAttribute(name: string): void {
    this.attributes.delete(name);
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
      this.parentNode.children[idx] = next;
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

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
}

function installFakeBrowserEnv(): {
  postedMessages: Array<Record<string, unknown>>;
  dispatchWindowMessage: (data: Record<string, unknown>, source?: unknown) => void;
  cleanup: () => void;
} {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const documentElement = new FakeElement('html');
  const postedMessages: Array<Record<string, unknown>> = [];
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const fakeDoc = {
    head,
    body,
    documentElement,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'iframe') {
        el.contentWindow = {
          postMessage: (msg: unknown) => {
            if (msg && typeof msg === 'object') {
              postedMessages.push(msg as Record<string, unknown>);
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

  const fakeWin = {
    location: { origin: 'http://127.0.0.1:8790' },
    innerWidth: 1280,
    innerHeight: 800,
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
    dispatchEvent: (ev: { type: string }) => {
      for (const fn of winListeners.get(ev.type) ?? []) {
        fn(ev);
      }
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;

  return {
    postedMessages,
    dispatchWindowMessage: (data: Record<string, unknown>, source?: unknown) => {
      for (const fn of winListeners.get('message') ?? []) {
        fn({ data, source });
      }
    },
    cleanup: () => {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
      if (prevWin === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWin;
      }
    },
  };
}

function createMockHost() {
  const studioCalls: RenderStudioState[] = [];
  const cameraCalls: Array<RenderStudioCameraState & { reset?: boolean; explicitOrbit?: boolean }> = [];
  const postFxCalls: RenderStudioPostFxState[] = [];
  const clipCalls: RenderStudioClipState[] = [];
  const tf2dCalls: RenderStudioTransferFunction2DPayload[] = [];
  const host: RenderStudioHost = {
    applyRenderStudio: (s) => studioCalls.push(s),
    applyStudioCamera: (c) => cameraCalls.push(c),
    applyStudioPostFx: (p) => postFxCalls.push(p),
    applyStudioClip: (cl) => clipCalls.push(cl),
    applyStudioTransferFunction2D: (payload) => tf2dCalls.push(payload),
  };
  return { host, studioCalls, cameraCalls, postFxCalls, clipCalls, tf2dCalls };
}

describe('Wave 93A Drishti 2D Transfer Function Render Studio Integration', () => {
  it('renders all 4 astrophysics 2D TF presets in Render Studio Volume pane with Calm Graphite invariants', () => {
    const env = installFakeBrowserEnv();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: null, initialOpen: true });

      assert.equal(DRISHTI_2D_TF_PRESETS.length, 4);
      const buttons = panel.el.querySelectorAll('[data-rs-tf2d-preset]') as unknown as FakeElement[];
      assert.equal(buttons.length, 4, 'Volume pane must expose all 4 Drishti 2D TF preset buttons');

      for (let i = 0; i < EXPECTED_PRESETS.length; i++) {
        const expected = EXPECTED_PRESETS[i];
        const btn = buttons[i];
        assert.equal(btn.getAttribute('data-rs-tf2d-preset'), expected.id);
        assert.ok(btn.innerHTML.includes(expected.name), `button must render preset name "${expected.name}"`);
        assert.equal(btn.getAttribute('aria-pressed'), 'false');

        const tip = btn.getAttribute('data-tooltip');
        assert.ok(tip && tip.length > 15, `preset ${expected.id} must have descriptive data-tooltip`);
        assert.equal(btn.getAttribute('title'), null, `preset ${expected.id} must never use raw title attribute`);
        assert.ok(!tip.includes('\u00b7') && !tip.includes('\u2022'), 'tooltip must contain zero dot separators');
        assert.ok(!btn.innerHTML.includes('\u00b7') && !btn.innerHTML.includes('\u2022'), 'button HTML must contain zero dot separators');
      }

      const clearBtn = panel.el.querySelector('[data-rs-tf2d-clear]') as unknown as FakeElement | null;
      assert.ok(clearBtn, 'Volume pane must provide 1D Off clear button');
      assert.equal(clearBtn.disabled, true, '1D Off clear button starts disabled when 2D TF is off');
      assert.ok(clearBtn.getAttribute('data-tooltip'), '1D Off button must use data-tooltip');
      assert.equal(clearBtn.getAttribute('title'), null, '1D Off button must not use raw title');

      panel.dispose();
    } finally {
      env.cleanup();
    }
  });

  it('selects each 2D TF preset, generates a valid 256x64 RGBA8 LUT, emits host payloads, and clears cleanly to 1D', () => {
    const env = installFakeBrowserEnv();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: null, initialOpen: true });

      for (const expected of EXPECTED_PRESETS) {
        const btn = panel.el.querySelector(`[data-rs-tf2d-preset="${expected.id}"]`) as unknown as FakeElement | null;
        assert.ok(btn, `missing button for ${expected.id}`);
        btn.click();

        assert.equal(panel.getState().volume.transferFunction2dPreset, expected.id);
        assert.equal(btn.getAttribute('aria-pressed'), 'true');
        assert.equal(btn.classList.contains('active'), true);

        const active = panel.getActiveTransferFunction2D();
        assert.equal(active.enabled, true);
        assert.equal(active.presetId, expected.id);
        assert.ok(active.config, 'active 2D TF config must be present');
        assert.equal(active.config.name, expected.name);
        assert.ok(active.lut, 'active 2D TF LUT must be generated');
        assert.equal(active.lut.valueBins, DEFAULT_TF2D_VALUE_BINS);
        assert.equal(active.lut.gradientBins, DEFAULT_TF2D_GRADIENT_BINS);
        assert.equal(active.lut.rgba.length, DEFAULT_TF2D_VALUE_BINS * DEFAULT_TF2D_GRADIENT_BINS * 4);
        assert.ok(active.lut.stats.maxAlpha > 40, `${expected.id} LUT must produce visible opacity`);

        const lastTf2d = mock.tf2dCalls.at(-1);
        assert.ok(lastTf2d, 'applyStudioTransferFunction2D must be emitted on preset click');
        assert.equal(lastTf2d.enabled, true);
        assert.equal(lastTf2d.presetId, expected.id);
        assert.equal(lastTf2d.lut?.rgba.length, DEFAULT_TF2D_VALUE_BINS * DEFAULT_TF2D_GRADIENT_BINS * 4);

        const lastStudio = mock.studioCalls.at(-1);
        assert.equal(lastStudio?.volume.transferFunction2dPreset, expected.id);

        const meta = panel.el.querySelector('[data-rs-tf2d-meta]') as unknown as FakeElement | null;
        assert.ok(meta && meta.innerHTML.includes('256x64'), 'metadata readout must display active LUT dimensions');
      }

      // Clear back to standard 1D transfer curve
      const clearBtn = panel.el.querySelector('[data-rs-tf2d-clear]') as unknown as FakeElement | null;
      assert.ok(clearBtn);
      assert.equal(clearBtn.disabled, false);
      clearBtn.click();

      assert.equal(panel.getState().volume.transferFunction2dPreset, null);
      assert.equal(panel.getActiveTransferFunction2D().enabled, false);
      assert.equal(panel.getActiveTransferFunction2D().lut, null);
      assert.equal(mock.tf2dCalls.at(-1)?.enabled, false);
      assert.equal(mock.tf2dCalls.at(-1)?.presetId, null);
      assert.equal(clearBtn.disabled, true);

      panel.dispose();
    } finally {
      env.cleanup();
    }
  });

  it('strictly preserves Wave 85B invariants: NEVER mutates sightlines/virial/triad overlays or stops active auto-orbit', () => {
    const env = installFakeBrowserEnv();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: createMemoryStorage(), initialOpen: true });

      // Start active auto-orbit
      const orbitBtn = panel.el.querySelector('[data-rs-toggle-ctrl="cam-orbit"]') as unknown as FakeElement | null;
      assert.ok(orbitBtn);
      orbitBtn.click();
      assert.equal(panel.getState().camera.autoOrbit, true);
      const cameraCallsBefore = mock.cameraCalls.length;

      // Case 1: Overlays start OFF -> cycle all 4 presets + clear -> overlays stay OFF, orbit stays ON
      for (const expected of EXPECTED_PRESETS) {
        const lut = panel.applyTransferFunction2DPreset(expected.id);
        assert.ok(lut, `LUT should be returned for ${expected.id}`);
        const st = panel.getState();
        assert.equal(st.overlays.showSightlines, false, `${expected.id} must keep showSightlines OFF`);
        assert.equal(st.overlays.showVirialSphere, false, `${expected.id} must keep showVirialSphere OFF`);
        assert.equal(st.overlays.showTriad, false, `${expected.id} must keep showTriad OFF`);
        assert.equal(st.overlays.showImpactRings, false, `${expected.id} must keep showImpactRings OFF`);
        assert.equal(st.overlays.showVelocityVectors, false, `${expected.id} must keep showVelocityVectors OFF`);
        assert.equal(st.camera.autoOrbit, true, `${expected.id} must NEVER stop active auto-orbit`);
      }
      assert.equal(mock.cameraCalls.length, cameraCallsBefore, '2D TF preset switch must never emit camera/orbit mutations');

      // Case 2: User explicitly enables sightlines, virial sphere, and triad -> cycle all 4 presets + clear -> preserved!
      const sightBtn = panel.el.querySelector('[data-rs-toggle-ctrl="ov-sightlines"]') as unknown as FakeElement | null;
      const virialBtn = panel.el.querySelector('[data-rs-toggle-ctrl="ov-virial"]') as unknown as FakeElement | null;
      const triadBtn = panel.el.querySelector('[data-rs-toggle-ctrl="ov-triad"]') as unknown as FakeElement | null;
      assert.ok(sightBtn && virialBtn && triadBtn);
      sightBtn.click();
      virialBtn.click();
      triadBtn.click();

      for (const expected of EXPECTED_PRESETS) {
        panel.applyTransferFunction2DPreset(expected.id);
        const st = panel.getState();
        assert.equal(st.overlays.showSightlines, true, `${expected.id} must preserve user-enabled sightlines`);
        assert.equal(st.overlays.showVirialSphere, true, `${expected.id} must preserve user-enabled virial sphere`);
        assert.equal(st.overlays.showTriad, true, `${expected.id} must preserve user-enabled triad/L-vector`);
        assert.equal(st.camera.autoOrbit, true, `${expected.id} must preserve active auto-orbit`);
      }

      // Star current 2D TF look, switch to 1D, then restore starred look -> 2D TF restored & orbit preserved
      const starred = panel.starCurrentPreset('Iso Shells Orbit');
      assert.ok(starred);
      assert.equal(starred.state.volume.transferFunction2dPreset, 'iso-surface-shells');

      panel.applyTransferFunction2DPreset(null);
      assert.equal(panel.getState().volume.transferFunction2dPreset, null);
      assert.equal(panel.getState().camera.autoOrbit, true);

      assert.equal(panel.restoreStarredPreset(starred.id), true);
      assert.equal(panel.getState().volume.transferFunction2dPreset, 'iso-surface-shells');
      assert.equal(panel.getActiveTransferFunction2D().enabled, true);
      assert.equal(panel.getState().camera.autoOrbit, true);

      panel.dispose();
    } finally {
      env.cleanup();
    }
  });

  it('forwards cgs:set-transfer-function-2d postMessages through Viewport3D (buffered before ready + live after ready) without touching overlays or orbit', () => {
    const env = installFakeBrowserEnv();
    const prevAutoOrbit = store.get().autoOrbit;
    const prevLayers = { ...store.get().layers };
    try {
      store.patch({ autoOrbit: true });
      store.updateLayers({ sightline: false, virialShell: false });

      const viewport = new Viewport3D();
      const iframe = viewport.el.querySelector('iframe') as unknown as FakeElement | null;
      assert.ok(iframe && iframe.contentWindow, 'Viewport3D must mount an iframe');

      // 1. Apply 2D TF preset BEFORE iframe ready -> buffered, not dropped
      viewport.setTransferFunction2DPreset('filament-shock-boundaries');
      assert.equal(
        env.postedMessages.some((m) => m.type === 'cgs:set-transfer-function-2d'),
        false,
        'pre-ready 2D TF message must wait until iframe signals ready',
      );

      // 2. Signal iframe ready -> buffered 2D TF payload replays automatically
      env.dispatchWindowMessage({ type: 'cgs-unified3d-ready', loadId: 1 }, iframe.contentWindow);
      const replayed = env.postedMessages.find((m) => m.type === 'cgs:set-transfer-function-2d');
      assert.ok(replayed, 'Viewport3D must replay buffered cgs:set-transfer-function-2d on ready');
      assert.equal(replayed.enabled, true);
      assert.equal(replayed.presetId, 'filament-shock-boundaries');
      const replayedLut = replayed.lut as {
        valueBins: number;
        gradientBins: number;
        rgba: Uint8Array;
        stats: { maxAlpha: number };
      };
      assert.equal(replayedLut.valueBins, DEFAULT_TF2D_VALUE_BINS);
      assert.equal(replayedLut.gradientBins, DEFAULT_TF2D_GRADIENT_BINS);
      assert.equal(replayedLut.rgba.length, DEFAULT_TF2D_VALUE_BINS * DEFAULT_TF2D_GRADIENT_BINS * 4);
      assert.ok(replayedLut.stats.maxAlpha > 40);

      // 3. Switch live preset after ready -> emits immediately and NEVER touches orbit or overlays
      env.postedMessages.length = 0;
      viewport.setTransferFunction2DPreset('multi-phase-core-halo');
      assert.equal(env.postedMessages.length, 1);
      assert.equal(env.postedMessages[0].type, 'cgs:set-transfer-function-2d');
      assert.equal(env.postedMessages[0].enabled, true);
      assert.equal(env.postedMessages[0].presetId, 'multi-phase-core-halo');
      assert.equal(store.get().autoOrbit, true, 'Viewport3D 2D TF switch must never stop store autoOrbit');
      assert.equal(store.get().layers.sightline, false, 'Viewport3D 2D TF switch must never mutate sightline layer');
      assert.equal(store.get().layers.virialShell, false, 'Viewport3D 2D TF switch must never mutate virialShell layer');

      // 4. Disable 2D TF -> emits enabled: false payload cleanly
      env.postedMessages.length = 0;
      viewport.setTransferFunction2DPreset(null);
      assert.equal(env.postedMessages.length, 1);
      assert.equal(env.postedMessages[0].type, 'cgs:set-transfer-function-2d');
      assert.equal(env.postedMessages[0].enabled, false);
      assert.equal(env.postedMessages[0].presetId, null);
      assert.equal(env.postedMessages[0].lut, null);

      // 5. Verify unified3d iframe receiver handles cgs:set-transfer-function-2d
      const unifiedSrc = readFileSync(resolve(process.cwd(), '../portals/unified3d/index.html'), 'utf8');
      assert.ok(
        unifiedSrc.includes('cgs:set-transfer-function-2d'),
        'portals/unified3d/index.html must handle cgs:set-transfer-function-2d postMessages',
      );

      viewport.dispose();
    } finally {
      store.patch({ autoOrbit: prevAutoOrbit, layers: prevLayers });
      env.cleanup();
    }
  });

  it('preserves pending 2D transfer function across applyRenderStudio before iframe ready and across iframe reloads', () => {
    const env = installFakeBrowserEnv();
    const prevAutoOrbit = store.get().autoOrbit;
    const prevLayers = { ...store.get().layers };
    try {
      const viewport = new Viewport3D();
      const iframe = viewport.el.querySelector('iframe') as unknown as FakeElement | null;
      assert.ok(iframe && iframe.contentWindow, 'Viewport3D must mount an iframe');

      const panel = new RenderStudioPanel(viewport, { storage: null });

      // Select preset BEFORE iframe ready: triggers both applyRenderStudio and applyStudioTransferFunction2D
      panel.applyTransferFunction2DPreset('filament-shock-boundaries');
      // Also simulate an extra applyRenderStudio call before ready (e.g. slider nudge)
      viewport.applyRenderStudio(panel.getState());
      assert.equal(
        env.postedMessages.some((m) => m.type === 'cgs:set-transfer-function-2d'),
        false,
        'pre-ready messages must remain buffered',
      );

      // Signal first iframe ready -> must replay cgs:set-transfer-function-2d with LUT
      env.dispatchWindowMessage({ type: 'cgs-unified3d-ready', loadId: 1 }, iframe.contentWindow);
      const firstReplay = env.postedMessages.find((m) => m.type === 'cgs:set-transfer-function-2d');
      assert.ok(firstReplay, 'first ready must replay buffered 2D TF payload');
      assert.equal(firstReplay.enabled, true);
      assert.equal(firstReplay.presetId, 'filament-shock-boundaries');
      assert.ok(
        (firstReplay.lut as { rgba: Uint8Array }).rgba.length ===
          DEFAULT_TF2D_VALUE_BINS * DEFAULT_TF2D_GRADIENT_BINS * 4,
      );

      // Signal subsequent iframe ready (same active load / re-sync) -> active 2D TF preset must replay again
      env.postedMessages.length = 0;
      env.dispatchWindowMessage({ type: 'cgs-unified3d-ready', loadId: 1 }, iframe.contentWindow);
      const reloadReplay = env.postedMessages.find((m) => m.type === 'cgs:set-transfer-function-2d');
      assert.ok(reloadReplay, 'subsequent ready (reload/object switch) must replay active 2D TF preset');
      assert.equal(reloadReplay.enabled, true);
      assert.equal(reloadReplay.presetId, 'filament-shock-boundaries');

      panel.dispose();
      viewport.dispose();
    } finally {
      store.patch({ autoOrbit: prevAutoOrbit, layers: prevLayers });
      env.cleanup();
    }
  });

  it('implements and exports setTransferFunction2D in CGM viewer3d.js and renderStudioCompat.js (ICM/IGM/ISM)', async () => {
    const cgmSrc = readFileSync(resolve(process.cwd(), '../portals/cgm/js/viewer3d.js'), 'utf8');
    assert.ok(
      cgmSrc.includes('function setTransferFunction2D('),
      'portals/cgm/js/viewer3d.js must define setTransferFunction2D',
    );
    assert.ok(
      cgmSrc.includes('setClipPlanes, setTransferFunction2D,'),
      'portals/cgm/js/viewer3d.js must export setTransferFunction2D on viewer',
    );

    const compatMod = await import(
      resolve(process.cwd(), '../portals/cgm/js/renderStudioCompat.js')
    );
    const tfData = new Uint8Array(DEFAULT_TF2D_VALUE_BINS * DEFAULT_TF2D_GRADIENT_BINS * 4);
    const fakeTfTex = { image: { data: tfData }, needsUpdate: false };
    const fakeU = {
      uTF: { value: fakeTfTex },
      uTFOn: { value: 0 },
      uTF2D: { value: 0 },
      uTFWin: { value: { x: 0, y: 1, set(a: number, b: number) { this.x = a; this.y = b; } } },
      uWin: { value: { x: -4.2, y: 0.4 } },
      uGradMax: { value: 0.5 },
      uShade: { value: 0 },
      uTFW: { value: 1 },
      uGamma: { value: 0.5 },
      uClipMin: { value: { set() {} } },
      uClipMax: { value: { set() {} } },
    };
    let renderCalls = 0;
    const parity = compatMod.attachRenderStudioParity({
      T: {
        Vector3: class { constructor(public x = 0, public y = 0, public z = 0) {} set() {} crossVectors() {} lengthSq() { return 0; } normalize() {} },
        Vector2: class { constructor(public x = 0, public y = 0) {} set() {} },
        LinearFilter: 1,
        ClampToEdgeWrapping: 1,
        RGBAFormat: 1,
        UnsignedByteType: 1,
      },
      RM: { tfTex: fakeTfTex },
      U: fakeU,
      layer: {},
      STAR_DEFAULT: { mu0: 21 },
      CMAPS: ['inferno'],
      lut: () => new Uint8Array(256 * 4),
      setTransfer: () => {},
      baseSetStars: () => ({}),
      setGuides: () => {},
      setLines: () => {},
      setProjectionMode: () => {},
      setFov: () => {},
      setOrbit: () => {},
      getFullOrbit: () => false,
      getOrbitDeg: () => 0,
      setOrbitDeg: () => {},
      getMode: () => 'volume',
      render: () => { renderCalls += 1; },
    });

    assert.equal(typeof parity.setTransferFunction2D, 'function');

    const { applyTransferFunction2DPresetToState } = await import('../lib/transferFunction2d');
    const applied = applyTransferFunction2DPresetToState({}, 'filament-shock-boundaries');
    const res = parity.setTransferFunction2D({
      enabled: true,
      presetId: 'filament-shock-boundaries',
      config: applied.config,
      lut: applied.lut,
    });
    assert.equal(res.enabled, true);
    assert.equal(res.presetId, 'filament-shock-boundaries');
    assert.equal(fakeTfTex.needsUpdate, true);
    assert.equal(fakeU.uTFOn.value, 1);
    assert.equal(fakeU.uTF2D.value, 1);
    assert.equal(fakeU.uTFWin.value.x, -4.2);
    assert.equal(fakeU.uTFWin.value.y, 0.4);
    assert.ok(fakeU.uGradMax.value > 0 && fakeU.uGradMax.value < 0.5);
    assert.ok(fakeU.uShade.value > 0);
    assert.equal(fakeU.uTFW.value, 0);
    assert.equal(fakeU.uGamma.value, 0);
    assert.ok(renderCalls >= 1);

    // Subsequent applyRenderStudio must not clear active 2D TF uniforms
    parity.applyRenderStudio({ volume: { isoEnabled: false } });
    assert.equal(fakeU.uTFOn.value, 1);
    assert.equal(fakeU.uTF2D.value, 1);
    assert.ok(fakeU.uShade.value > 0);

    // Disabling 2D TF resets uniforms cleanly
    const offRes = parity.setTransferFunction2D({ enabled: false, presetId: null, config: null, lut: null });
    assert.equal(offRes.enabled, false);
    assert.equal(fakeU.uTFOn.value, 0);
    assert.equal(fakeU.uTF2D.value, 0);
    assert.equal(fakeU.uShade.value, 0);
  });
});
