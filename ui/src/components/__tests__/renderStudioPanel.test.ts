import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  CAMERA_BOOKMARKS,
  PRO_LOOK_PRESETS,
  RenderStudioPanel,
  STARRED_PRESETS_STORAGE_KEY,
  STUDIO_COLORMAPS,
  createDefaultRenderStudioState,
  loadStarredPresets,
  saveStarredPresets,
  type RenderStudioCameraState,
  type RenderStudioClipState,
  type RenderStudioHost,
  type RenderStudioPostFxState,
  type RenderStudioState,
} from '../RenderStudioPanel';
import {
  view3dControlRules,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../../portals/shared/js/view3d_rules.js';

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
  toString(): string {
    return [...this.set].join(' ');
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
  tabIndex = 0;
  textContent = '';
  private _innerHTML = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classList = new FakeClassList();
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get className(): string {
    return this.classList.toString();
  }
  set className(v: string) {
    this.classList = new FakeClassList();
    for (const tok of v.split(/\s+/)) if (tok) this.classList.add(tok);
  }

  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(v: string) {
    this._innerHTML = v;
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = String(v);
  }
  getAttribute(k: string): string | null {
    return this.attributes.has(k) ? this.attributes.get(k)! : null;
  }
  hasAttribute(k: string): boolean {
    return this.attributes.has(k);
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  dispatchEvent(ev: { type: string; key?: string; stopPropagation?: () => void; preventDefault?: () => void }): void {
    const arr = this.listeners.get(ev.type) ?? [];
    for (const fn of arr) {
      fn({
        stopPropagation: () => {},
        preventDefault: () => {},
        ...ev,
        target: this,
      });
    }
  }
  click(): void {
    this.dispatchEvent({ type: 'click' });
  }
  focus(): void {
    // no-op in headless shim
  }

  private matchesSelector(sel: string): boolean {
    const attrEq = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
    if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
    const attrOnly = sel.match(/^\[([^=\]]+)\]$/);
    if (attrOnly) return this.hasAttribute(attrOnly[1]);
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }

  querySelectorAll(sel: string): FakeElement[] {
    // One descendant combinator level per space outside [...] (enough for '[data-rs-seg="x"] [data-rs-seg-val]').
    const parts = sel.trim().split(/\s+(?![^[]*\])/);
    if (parts.length > 1) {
      let roots: FakeElement[] = [this];
      for (const part of parts) roots = [...new Set(roots.flatMap((r) => r.querySelectorAll(part)))];
      return roots;
    }
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const ch of node.children) {
        if (ch.matchesSelector(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

function installFakeDom(): { cleanup: () => void; head: FakeElement } {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const fakeDoc = {
    head,
    body,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => head.querySelector(`#${id}`) ?? body.querySelector(`#${id}`),
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  return {
    head,
    cleanup: () => {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
    },
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (idx: number) => [...map.keys()][idx] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
}

function createMockHost(): {
  host: RenderStudioHost;
  renderStudioCalls: RenderStudioState[];
  cameraCalls: Array<RenderStudioCameraState & { reset?: boolean }>;
  postFxCalls: RenderStudioPostFxState[];
  clipCalls: RenderStudioClipState[];
} {
  const renderStudioCalls: RenderStudioState[] = [];
  const cameraCalls: Array<RenderStudioCameraState & { reset?: boolean }> = [];
  const postFxCalls: RenderStudioPostFxState[] = [];
  const clipCalls: RenderStudioClipState[] = [];
  return {
    renderStudioCalls,
    cameraCalls,
    postFxCalls,
    clipCalls,
    host: {
      applyRenderStudio: (s) => renderStudioCalls.push(s),
      applyStudioCamera: (c) => cameraCalls.push(c),
      applyStudioPostFx: (p) => postFxCalls.push(p),
      applyStudioClip: (cl) => clipCalls.push(cl),
    },
  };
}

function hexToLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = hexToLuminance(fgHex);
  const l2 = hexToLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('RenderStudioPanel 6-tab 3D Render Studio', () => {
  it('mounts all 6 tabs with smooth swipe track, ARIA roles, and keyboard navigation', () => {
    const dom = installFakeDom();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: createMemoryStorage(), initialOpen: true });
      const el = panel.el as unknown as FakeElement;

      const tabs = el.querySelectorAll('[data-rs-tab]');
      assert.equal(tabs.length, 6, 'Expected exactly 6 Render Studio tabs');
      assert.deepEqual(
        tabs.map((t) => t.getAttribute('data-rs-tab')),
        ['volume', 'stars', 'camera', 'postfx', 'slice', 'presets'],
      );

      assert.equal(panel.getActiveTab(), 'volume');
      assert.equal(tabs[0].getAttribute('aria-selected'), 'true');

      // Click each tab and verify swipe track transform updates
      const track = el.querySelector('.cgs-rs-track')!;
      tabs[2].click();
      assert.equal(panel.getActiveTab(), 'camera');
      assert.equal(tabs[2].getAttribute('aria-selected'), 'true');
      assert.ok(track.style.transform.includes('translate3d(-33.333'), `Unexpected transform: ${track.style.transform}`);

      // Keyboard ArrowRight / ArrowLeft wraps across tabs
      tabs[2].dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
      assert.equal(panel.getActiveTab(), 'postfx');
      tabs[0].dispatchEvent({ type: 'keydown', key: 'ArrowLeft' });
      assert.equal(panel.getActiveTab(), 'presets');

      panel.dispose();
    } finally {
      dom.cleanup();
    }
  });

  it('wires every Volume, Stars & Dust, Camera, Post-FX, and Slice & Overlays control to Viewport3D host', () => {
    const dom = installFakeDom();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: createMemoryStorage(), initialOpen: true });
      const el = panel.el as unknown as FakeElement;

      // 1. Volume sliders, colormap swatches, scale, quality, isosurface
      const opacitySlider = el.querySelector('[data-rs-control="vol-opacity"]')!;
      opacitySlider.value = '0.62';
      opacitySlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.renderStudioCalls.at(-1)?.volume.opacity, 0.62);

      const gammaSlider = el.querySelector('[data-rs-control="vol-gamma"]')!;
      gammaSlider.value = '1.45';
      gammaSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.renderStudioCalls.at(-1)?.volume.gamma, 1.45);

      assert.equal(STUDIO_COLORMAPS.length, 7);
      const turboBtn = el.querySelector('[data-rs-cmap="turbo"]')!;
      turboBtn.click();
      assert.equal(mock.renderStudioCalls.at(-1)?.volume.colormap, 'turbo');

      const isoToggle = el.querySelector('[data-rs-toggle-ctrl="vol-iso-on"]')!;
      isoToggle.click();
      assert.equal(mock.renderStudioCalls.at(-1)?.volume.isoEnabled, true);

      // 2. Stars & Dust controls
      const crispSlider = el.querySelector('[data-rs-control="stars-crisp"]')!;
      crispSlider.value = '1.9';
      crispSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.renderStudioCalls.at(-1)?.stars.crispness, 1.9);

      const blendSlider = el.querySelector('[data-rs-control="stars-blend"]')!;
      blendSlider.value = '0.72';
      blendSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.renderStudioCalls.at(-1)?.stars.gasStarsBlend, 0.72);

      const dustToggle = el.querySelector('[data-rs-toggle-ctrl="dust-visible"]')!;
      dustToggle.click();
      assert.equal(mock.renderStudioCalls.at(-1)?.stars.dustVisible, false);

      // 3. Camera controls & 6 bookmarks + reset
      assert.equal(CAMERA_BOOKMARKS.length, 6);
      const orbitToggle = el.querySelector('[data-rs-toggle-ctrl="cam-orbit"]')!;
      orbitToggle.click();
      assert.equal(mock.cameraCalls.at(-1)?.autoOrbit, true);

      const speedSlider = el.querySelector('[data-rs-control="cam-speed"]')!;
      speedSlider.value = '42';
      speedSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.cameraCalls.at(-1)?.orbitSpeed, 42);

      const fovSlider = el.querySelector('[data-rs-control="cam-fov"]')!;
      fovSlider.value = '55';
      fovSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.cameraCalls.at(-1)?.fov, 55);

      const virialBookmark = el.querySelector('[data-rs-cam-bookmark="virial-r200c"]')!;
      virialBookmark.click();
      assert.equal(mock.cameraCalls.at(-1)?.bookmark, 'virial-r200c');

      const camReset = el.querySelector('[data-rs-cam-reset]')!;
      camReset.click();
      assert.equal(mock.cameraCalls.at(-1)?.reset, true);

      // 4. Post-FX controls
      const exposureSlider = el.querySelector('[data-rs-control="fx-exposure"]')!;
      exposureSlider.value = '1.35';
      exposureSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.postFxCalls.at(-1)?.exposure, 1.35);

      const bloomSlider = el.querySelector('[data-rs-control="fx-bloom-str"]')!;
      bloomSlider.value = '0.85';
      bloomSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.postFxCalls.at(-1)?.bloomStrength, 0.85);

      const backdropSeg = el.querySelector('[data-rs-seg="fx-backdrop"]')!;
      const paperBtn = backdropSeg.querySelector('[data-rs-seg-val="paper-light"]')!;
      paperBtn.click();
      assert.equal(mock.postFxCalls.at(-1)?.backdrop, 'paper-light');

      // 5. Slice clip planes & spatial overlays
      const xMinSlider = el.querySelector('[data-rs-control="clip-xmin"]')!;
      xMinSlider.value = '-0.40';
      xMinSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.clipCalls.at(-1)?.xMin, -0.4);

      const clipResetBtn = el.querySelector('[data-rs-clip-reset]')!;
      clipResetBtn.click();
      assert.deepEqual(mock.clipCalls.at(-1), {
        xMin: -1,
        xMax: 1,
        yMin: -1,
        yMax: 1,
        zMin: -1,
        zMax: 1,
      });

      const velVecToggle = el.querySelector('[data-rs-toggle-ctrl="ov-velvec"]')!;
      velVecToggle.click();
      assert.equal(mock.renderStudioCalls.at(-1)?.overlays.showVelocityVectors, true);

      panel.dispose();
    } finally {
      dom.cleanup();
    }
  });

  it('atomically applies all 5 Pro Look presets', () => {
    const dom = installFakeDom();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: createMemoryStorage(), initialOpen: true });

      assert.equal(PRO_LOOK_PRESETS.length, 5);
      for (const preset of PRO_LOOK_PRESETS) {
        const beforeCount = mock.renderStudioCalls.length;
        const ok = panel.applyProPreset(preset.id);
        assert.equal(ok, true, `Preset ${preset.id} should apply`);
        assert.equal(mock.renderStudioCalls.length, beforeCount + 1);
        const st = panel.getState();
        if (preset.patch.volume?.colormap) {
          assert.equal(st.volume.colormap, preset.patch.volume.colormap);
        }
        if (preset.patch.postfx?.backdrop) {
          assert.equal(st.postfx.backdrop, preset.patch.postfx.backdrop);
        }
        if (preset.patch.camera?.bookmark) {
          assert.equal(st.camera.bookmark, preset.patch.camera.bookmark);
        }
      }
      assert.equal(panel.applyProPreset('nonexistent'), false);
      panel.dispose();
    } finally {
      dom.cleanup();
    }
  });

  it('stars, persists, restores, and deletes custom presets with safe JSON/quota guards', () => {
    const dom = installFakeDom();
    try {
      const storage = createMemoryStorage();
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage, initialOpen: true });

      panel.applyProPreset('dust-and-disk');
      const saved = panel.starCurrentPreset('My Edge Disk');
      assert.ok(saved);
      assert.equal(saved.name, 'My Edge Disk');
      assert.equal(panel.getStarredPresets().length, 1);

      // Verify persisted across fresh instance
      const reloaded = new RenderStudioPanel(mock.host, { storage, initialOpen: true });
      assert.equal(reloaded.getStarredPresets().length, 1);
      assert.equal(reloaded.getStarredPresets()[0].name, 'My Edge Disk');

      // Mutate state then restore
      reloaded.applyProPreset('publication-clean');
      assert.equal(reloaded.getState().postfx.backdrop, 'paper-light');
      assert.equal(reloaded.restoreStarredPreset(saved.id), true);
      assert.equal(reloaded.getState().postfx.backdrop, 'pure-black');
      assert.equal(reloaded.getState().volume.colormap, 'magma');

      // Delete
      assert.equal(reloaded.deleteStarredPreset(saved.id), true);
      assert.equal(reloaded.getStarredPresets().length, 0);

      // Corrupt JSON guard
      storage.setItem(STARRED_PRESETS_STORAGE_KEY, '{corrupt-json');
      assert.deepEqual(loadStarredPresets(storage), []);

      // QuotaExceededError guard
      const throwingStorage = {
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
      };
      assert.equal(
        saveStarredPresets(
          [{ id: 'x', name: 'Test', createdAt: 1, state: createDefaultRenderStudioState() }],
          throwingStorage,
        ),
        false,
      );

      panel.dispose();
      reloaded.dispose();
    } finally {
      dom.cleanup();
    }
  });

  it('enforces UI invariants: zero native title, zero duplicate tooltips, zero dot separators, reduced-motion, WCAG 2.2 AA contrast, and 3D portal wiring', () => {
    const rsSrc = readFileSync(resolve(process.cwd(), 'src/components/RenderStudioPanel.ts'), 'utf8');
    const vpSrc = readFileSync(resolve(process.cwd(), 'src/components/Viewport3D.ts'), 'utf8');
    const unifiedSrc = readFileSync(resolve(process.cwd(), '../portals/unified3d/index.html'), 'utf8');
    const viewerSrc = readFileSync(resolve(process.cwd(), '../portals/cgm/js/viewer3d.js'), 'utf8');

    // Zero middle dots / bullets
    assert.ok(!rsSrc.includes('\u00b7'), 'RenderStudioPanel.ts must not contain U+00B7');
    assert.ok(!rsSrc.includes('\u2022'), 'RenderStudioPanel.ts must not contain U+2022');

    // Zero native title attributes & zero duplicate data-tip alongside data-tooltip
    assert.doesNotMatch(rsSrc, /setAttribute\(['"]title['"]/, 'Must use data-tooltip, never native title');
    assert.doesNotMatch(rsSrc, /\.title\s*=/, 'Must use data-tooltip, never native title property');
    assert.doesNotMatch(rsSrc, /data-tip=/, 'Must not duplicate data-tip alongside data-tooltip');

    // Reduced-motion support
    assert.match(rsSrc, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

    // WCAG 2.2 AA contrast (>= 4.5:1) for Dark and Light theme text tokens
    assert.ok(contrastRatio('#f4f4f5', '#0d0e13') >= 4.5, 'Dark primary text contrast >= 4.5:1');
    assert.ok(contrastRatio('#d4d4dc', '#0d0e13') >= 4.5, 'Dark readout text contrast >= 4.5:1');
    assert.ok(contrastRatio('#f6d88b', '#221c10') >= 4.5, 'Dark active gold text contrast >= 4.5:1');
    assert.ok(contrastRatio('#18181b', '#fcfcf9') >= 4.5, 'Light primary text contrast >= 4.5:1');
    assert.ok(contrastRatio('#3f3f46', '#fcfcf9') >= 4.5, 'Light secondary text contrast >= 4.5:1');
    assert.ok(contrastRatio('#5c3a04', '#f5e7c6') >= 4.5, 'Light active gold text contrast >= 4.5:1');

    // Full end-to-end message wiring across Viewport3D -> unified3d -> viewer3d
    for (const msgType of ['cgs:renderStudio', 'cgs:camera', 'cgs:postfx', 'cgs:clip']) {
      assert.ok(vpSrc.includes(msgType), `Viewport3D.ts must dispatch ${msgType}`);
      assert.ok(unifiedSrc.includes(msgType), `portals/unified3d/index.html must handle ${msgType}`);
    }
    for (const method of ['applyRenderStudio', 'setCameraControls', 'setPostFx', 'setClipPlanes', 'setStudioOverlays']) {
      assert.ok(viewerSrc.includes(method), `portals/cgm/js/viewer3d.js must implement ${method}`);
    }
    assert.ok(unifiedSrc.includes('virial-r200c'), 'unified3d/index.html must support virial-r200c bookmark');
    assert.ok(viewerSrc.includes('studioDustStrength'), 'viewer3d.js must persist studioDustStrength across draw()');
    assert.ok(viewerSrc.includes('studioStarPointSize'), 'viewer3d.js must persist studioStarPointSize across draw()');
    assert.ok(viewerSrc.includes('vec3 cDir = mix(d, vec3(1e-12)'), 'viewer3d.js clip slab must guard zero ray direction');
    assert.ok(viewerSrc.includes('compositePostFxToCanvas'), 'viewer3d.js must expose compositePostFxToCanvas');
    assert.ok(unifiedSrc.includes('compositePostFxToCanvas'), 'unified3d/index.html must bake Post-FX into captures');
    const exportSrc = readFileSync(resolve(process.cwd(), '../portals/shared/js/export3d.js'), 'utf8');
    assert.ok(exportSrc.includes('compositePostFxToCanvas'), 'export3d.js must bake Post-FX into high-DPI exports');
  });

  it('marks inactive tab panes inert and clears active preset highlight when a control is edited', () => {
    const dom = installFakeDom();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: createMemoryStorage(), initialOpen: true });

      const volPane = panel.el.querySelector('[data-rs-pane="volume"]') as unknown as { inert?: boolean; getAttribute(k: string): string | null };
      const starsPane = panel.el.querySelector('[data-rs-pane="stars"]') as unknown as { inert?: boolean; getAttribute(k: string): string | null };
      assert.equal(volPane.inert, false);
      assert.equal(volPane.getAttribute('aria-hidden'), 'false');
      assert.equal(starsPane.inert, true);
      assert.equal(starsPane.getAttribute('aria-hidden'), 'true');

      panel.setActiveTab('stars');
      assert.equal(volPane.inert, true);
      assert.equal(starsPane.inert, false);

      assert.equal(panel.applyProPreset('crisp-fire2-stars'), true);
      const presetBtn = panel.el.querySelector('[data-rs-pro-preset="crisp-fire2-stars"]')!;
      assert.equal(presetBtn.getAttribute('aria-pressed'), 'true');

      const opacityInput = panel.el.querySelector('[data-rs-control="vol-opacity"]') as unknown as {
        value: string;
        dispatchEvent(ev: { type: string }): void;
      };
      opacityInput.value = '0.55';
      opacityInput.dispatchEvent({ type: 'input' });
      assert.equal(presetBtn.getAttribute('aria-pressed'), 'false');

      panel.dispose();
    } finally {
      dom.cleanup();
    }
  });

  it('positions Render Studio trigger pill and open drawer with zero overlap against 3D stage HUD controls across desktop viewports', () => {
    const rsSrc = readFileSync(resolve(process.cwd(), 'src/components/RenderStudioPanel.ts'), 'utf8');
    const unifiedSrc = readFileSync(resolve(process.cwd(), '../portals/unified3d/index.html'), 'utf8');

    const rootRule = rsSrc.match(/\.cgs-rs-root\s*\{([^}]*)\}/)?.[1] ?? '';
    const toggleRule = rsSrc.match(/\.cgs-rs-toggle\s*\{([^}]*)\}/)?.[1] ?? '';
    const panelRule = rsSrc.match(/\.cgs-rs-panel\s*\{([^}]*)\}/)?.[1] ?? '';
    const viewportRule = rsSrc.match(/\.cgs-rs-viewport\s*\{([^}]*)\}/)?.[1] ?? '';

    const parsePx = (rule: string, prop: string): number => {
      const m = rule.match(new RegExp(`${prop}:\\s*(\\d+(?:\\.\\d+)?)px`));
      assert.ok(m, `Expected ${prop} in px inside CSS rule`);
      return Number(m[1]);
    };

    const rsTop = parsePx(rootRule, 'top');
    const rsRight = parsePx(rootRule, 'right');
    const rsBottom = parsePx(rootRule, 'bottom');
    const toggleHeight = parsePx(toggleRule, 'height');
    const gapPx = parsePx(rootRule, 'gap');

    // Top-right portal toolbar (.v3d-fsb, .v3d-svb, .v3d-orb) sits at top: 10px, height: 28px (bottom: 38px)
    assert.ok(rsTop >= 46, `Render Studio top (${rsTop}px) must clear top-right stage controls (bottom 38px)`);
    assert.equal(rsRight, 12, 'Render Studio should stay cleanly docked 12px from right edge');
    // Bottom-right colorbar (.v3d-leg, bottom: 14px, h~96px -> 110px) + optional Doppler legend
    // (.v3d-doppler-leg, bottom: 118px, h~40px -> 158px) must both clear the open drawer
    assert.ok(rsBottom >= 166, `Render Studio bottom inset (${rsBottom}px) must clear both base colorbar and stacked Doppler legend`);
    assert.ok(rootRule.includes('pointer-events: none;'), 'Root wrapper must not intercept 3D canvas drag events');
    assert.ok(rootRule.includes('width: min(332px, calc(100% - 76px));'), 'Root wrapper must have definite responsive width clearing left tool rail');
    assert.ok(rootRule.includes('max-width: calc(100% - 76px);'), 'Root wrapper must clear left vertical tool rail');
    assert.ok(panelRule.includes('width: min(332px, 100%);'), 'Open panel width must clamp cleanly on narrow split panes');
    assert.ok(panelRule.includes('container-type: inline-size;'), 'Open panel must declare inline-size container for narrow split-pane controls');
    assert.ok(panelRule.includes('max-height: calc(100% - 40px);'), 'Open panel height must stay bounded inside viewport container');
    assert.ok(!panelRule.includes('100vh'), 'Open panel must not use unbounded 100vh that can overlap bottom-right colorbar');
    assert.ok(viewportRule.includes('min-height: 0;'), 'Panel scroll viewport must shrink cleanly inside flex drawer');
    assert.ok(
      /@container\s+cgs-rs-panel\s*\(max-width:\s*260px\)/.test(rsSrc) &&
        rsSrc.includes('grid-template-columns: minmax(0, 1fr) auto;'),
      'Narrow split-pane container query must stack slider rows so controls remain usable at MIN_SPLIT_RATIO (0.22)',
    );

    // Portal secondary top-right overlays (.v3d-pv, .v3d-save-pop) must clear the Render Studio pill (top + height = 80px)
    const pvMatches = [...unifiedSrc.matchAll(/#v3d-stage\s+\.v3d-pv\s*\{([^}]*)\}/g)];
    const pvRule = pvMatches.map((m) => m[1]).find((body) => /\btop\s*:/.test(body)) ?? '';
    const savePopRule = unifiedSrc.match(/#v3d-stage\s+\.v3d-save-pop\s*\{([^}]*)\}/)?.[1] ?? '';
    const dopplerLegRule = unifiedSrc.match(/#v3d-stage\s+\.v3d-doppler-leg\s*\{([^}]*)\}/)?.[1] ?? '';
    const pvTop = parsePx(pvRule, 'top');
    const savePopTop = parsePx(savePopRule, 'top');
    const dopplerBottom = parsePx(dopplerLegRule, 'bottom');
    assert.ok(pvTop >= rsTop + toggleHeight + 6, `Portal .v3d-pv top (${pvTop}px) must clear Render Studio toggle pill`);
    assert.ok(savePopTop >= rsTop + toggleHeight + 6, `Portal .v3d-save-pop top (${savePopTop}px) must clear Render Studio toggle pill`);
    assert.ok(rsBottom >= dopplerBottom + 44, `Render Studio bottom (${rsBottom}px) must clear .v3d-doppler-leg (bottom: ${dopplerBottom}px, ~36-40px tall)`);

    // Geometric zero-overlap verification across 1280x720, 1440x900, and 1920x1080
    // (sidebar expanded 272px & collapsed 44px, min split 22%, split 50%, & full-3D 100%)
    interface Rect { left: number; top: number; right: number; bottom: number; }
    const overlaps = (a: Rect, b: Rect): boolean =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

    const viewports = [
      { w: 1280, h: 720 },
      { w: 1440, h: 900 },
      { w: 1920, h: 1080 },
    ];
    for (const vp of viewports) {
      for (const sidebarW of [272, 44]) {
        for (const splitFrac of [0.22, 0.5, 1.0]) {
          const stageW = Math.floor((vp.w - sidebarW) * splitFrac);
          const stageH = vp.h - 52 - 28; // header + status bar

          const toggleW = Math.min(132, stageW - 76);
          const toggleRect: Rect = {
            left: stageW - rsRight - toggleW,
            top: rsTop,
            right: stageW - rsRight,
            bottom: rsTop + toggleHeight,
          };

          const panelMaxW = Math.min(332, stageW - 76);
          const panelMaxH = Math.max(0, stageH - rsTop - rsBottom - (toggleHeight + gapPx));
          const panelRect: Rect = {
            left: stageW - rsRight - panelMaxW,
            top: rsTop + toggleHeight + gapPx,
            right: stageW - rsRight,
            bottom: rsTop + toggleHeight + gapPx + panelMaxH,
          };

          const topRightControls: Rect[] = [
            { left: stageW - 38, top: 10, right: stageW - 10, bottom: 38 }, // .v3d-fsb
            { left: stageW - 72, top: 10, right: stageW - 44, bottom: 38 }, // .v3d-svb
            { left: stageW - 148, top: 10, right: stageW - 78, bottom: 38 }, // .v3d-orb
          ];
          const topLeftScale: Rect = { left: 12, top: 12, right: 112, bottom: 38 };
          const leftCamPill: Rect = { left: 12, top: 374, right: 56, bottom: 494 };
          const bottomRightColorbar: Rect = { left: stageW - 14 - 296, top: stageH - 14 - 96, right: stageW - 14, bottom: stageH - 14 };
          const bottomRightDopplerLeg: Rect = { left: stageW - 14 - 180, top: stageH - dopplerBottom - 40, right: stageW - 14, bottom: stageH - dopplerBottom };
          const pvRect: Rect = { left: stageW - 12 - 96, top: pvTop, right: stageW - 12, bottom: pvTop + 28 };
          const savePopRect: Rect = { left: stageW - 12 - 284, top: savePopTop, right: stageW - 12, bottom: savePopTop + 180 };

          for (const ctrl of [...topRightControls, topLeftScale, leftCamPill, bottomRightColorbar, bottomRightDopplerLeg, pvRect, savePopRect]) {
            assert.equal(
              overlaps(toggleRect, ctrl),
              false,
              `Toggle pill must not overlap HUD rect at ${vp.w}x${vp.h} (sidebar=${sidebarW}, split=${splitFrac})`,
            );
          }
          for (const ctrl of [...topRightControls, topLeftScale, leftCamPill, bottomRightColorbar, bottomRightDopplerLeg]) {
            assert.equal(
              overlaps(panelRect, ctrl),
              false,
              `Open drawer must not overlap HUD rect at ${vp.w}x${vp.h} (sidebar=${sidebarW}, split=${splitFrac})`,
            );
          }
        }
      }
    }
  });

  it('Wave-78C: prevents stale camera bookmark re-trigger, isolates presets without double postfx/clip, and wires dustLaw selector', () => {
    const dom = installFakeDom();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: createMemoryStorage(), initialOpen: true });

      // A55B-04: Clicking a bookmark emits it once; subsequent FOV/orbit/projection edits send bookmark: null
      const bmBtn = panel.el.querySelector<HTMLButtonElement>('[data-rs-cam-bookmark="virial-r200c"]')!;
      bmBtn.click();
      assert.equal(mock.cameraCalls.at(-1)?.bookmark, 'virial-r200c');
      assert.equal(bmBtn.getAttribute('aria-pressed'), 'true');

      const fovSlider = panel.el.querySelector('[data-rs-control="cam-fov"]') as unknown as {
        value: string;
        dispatchEvent(ev: { type: string }): void;
      };
      fovSlider.value = '60';
      fovSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.cameraCalls.at(-1)?.fov, 60);
      assert.equal(mock.cameraCalls.at(-1)?.bookmark, null);

      const speedSlider = panel.el.querySelector('[data-rs-control="cam-speed"]') as unknown as {
        value: string;
        dispatchEvent(ev: { type: string }): void;
      };
      speedSlider.value = '30';
      speedSlider.dispatchEvent({ type: 'input' });
      assert.equal(mock.cameraCalls.at(-1)?.orbitSpeed, 30);
      assert.equal(mock.cameraCalls.at(-1)?.bookmark, null);

      const orbitBtn = panel.el.querySelector<HTMLButtonElement>('[data-rs-toggle-ctrl="cam-orbit"]')!;
      orbitBtn.click();
      assert.equal(mock.cameraCalls.at(-1)?.autoOrbit, true);
      assert.equal(mock.cameraCalls.at(-1)?.bookmark, null);

      const camProjSeg = panel.el.querySelector('[data-rs-seg="cam-proj"]')!;
      const orthoBtn = camProjSeg.querySelector<HTMLButtonElement>('[data-rs-seg-val="ortho"]')!;
      orthoBtn.click();
      assert.equal(mock.cameraCalls.at(-1)?.projection, 'ortho');
      assert.equal(mock.cameraCalls.at(-1)?.bookmark, null);

      panel.clearActiveCameraBookmark();
      assert.equal(panel.getState().camera.bookmark, null);
      assert.equal(bmBtn.getAttribute('aria-pressed'), 'false');

      // A55B-08: dustLaw selector updates state and emits via applyRenderStudio
      const dustLawSeg = panel.el.querySelector('[data-rs-seg="dust-law"]')!;
      const calzettiBtn = dustLawSeg.querySelector<HTMLButtonElement>('[data-rs-seg-val="calzetti"]')!;
      calzettiBtn.click();
      assert.equal(panel.getState().stars.dustLaw, 'calzetti');
      assert.equal(mock.renderStudioCalls.at(-1)?.stars.dustLaw, 'calzetti');

      // Wave 85B: applyProPreset preserves user-set overlays & active orbit and does not double-dispatch postfx/clip
      assert.equal(panel.applyProPreset('publication-clean'), true);
      assert.equal(panel.getState().overlays.showVirialSphere, false);
      assert.equal(panel.getState().overlays.showSightlines, false);
      assert.equal(panel.getState().overlays.showTriad, false);
      assert.equal(panel.getState().overlays.showImpactRings, false);
      assert.equal(panel.getState().camera.autoOrbit, true);

      const postFxBefore = mock.postFxCalls.length;
      const clipBefore = mock.clipCalls.length;
      assert.equal(panel.applyProPreset('crisp-fire2-stars'), true);
      assert.equal(panel.getState().overlays.showVirialSphere, false);
      assert.equal(panel.getState().overlays.showSightlines, false);
      assert.equal(panel.getState().overlays.showTriad, false);
      assert.equal(panel.getState().overlays.showImpactRings, false);
      assert.equal(panel.getState().camera.autoOrbit, true);
      assert.equal(mock.postFxCalls.length, postFxBefore);
      assert.equal(mock.clipCalls.length, clipBefore);

      panel.dispose();
    } finally {
      dom.cleanup();
    }
  });

  it('c5: renders the camera path frame by frame, streams each PNG to the server and always ends the movie', async () => {
    const dom = installFakeDom();
    const prevFetch = globalThis.fetch;
    try {
      const poses = [
        { position: [300, 0, 0], target: [0, 0, 0], up: [0, 0, 1], fov: 40, projection: 'persp' },
        { position: [0, 300, 0], target: [0, 0, 0], up: [0, 0, 1], fov: 40, projection: 'persp' },
      ];
      const viewerCalls: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const posts: string[] = [];
      let finishBody: Record<string, unknown> | null = null;
      const host: RenderStudioHost = {
        ...createMockHost().host,
        requestViewer: async (type, payload = {}) => {
          viewerCalls.push({ type, payload });
          if (type === 'cgs:camera-pose') return { pose: poses.shift() };
          if (type === 'cgs:movie-frame') return { png: new ArrayBuffer(8), dropped: ['L4'] };
          return {};
        },
      };
      globalThis.fetch = (async (url: string, init?: { body?: unknown }) => {
        posts.push(String(url));
        if (String(url).includes('/api/movie/finish')) {
          finishBody = JSON.parse(String(init?.body));
          return new Response(JSON.stringify({ dir: '/tmp/m', frames: 25, ffmpeg: false, mp4: false, error: null }), { status: 200 });
        }
        return new Response('{"ok":true}', { status: 200 });
      }) as typeof fetch;
      const panel = new RenderStudioPanel(host, { storage: null, initialOpen: true });
      const el = panel.el as unknown as FakeElement;
      const add = el.querySelector('[data-rs-campath-add]')!;
      add.click();
      await new Promise((r) => setTimeout(r, 0));
      add.click();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(panel.getCameraKeys().length, 2);
      // the fake DOM keeps replaced rows (textContent does not clear children), so take the newest duration input
      const dur = el.querySelectorAll('.cgs-rs-campath-dur').at(-1)!;
      dur.value = '1';
      dur.dispatchEvent({ type: 'change' });
      el.querySelector('[data-rs-movie-fps]')!.value = '24';
      el.querySelector('[data-rs-movie-size]')!.value = '1080p';
      el.querySelector('[data-rs-movie-render]')!.click();
      for (let i = 0; i < 200 && !finishBody; i++) await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      const frames = viewerCalls.filter((c) => c.type === 'cgs:movie-frame');
      // 1 s at 24 fps: frames 0..24, each a fixed 1920x1080 render, the last one at the second key
      assert.equal(frames.length, 25);
      assert.ok(frames.every((f) => f.payload.width === 1920 && f.payload.height === 1080));
      assert.deepEqual((frames[24].payload.pose as { position: number[] }).position, [0, 300, 0]);
      assert.deepEqual(
        posts.filter((u) => u.includes('/api/movie/frame')).map((u) => Number(new URL(u, 'http://x').searchParams.get('index'))),
        Array.from({ length: 25 }, (_, i) => i),
      );
      assert.equal((finishBody as Record<string, unknown> | null)?.fps, 24);
      assert.equal(viewerCalls.at(-1)?.type, 'cgs:movie-end');
      const status = el.querySelectorAll('[data-rs-export-status]').map((s) => s.textContent).join(' ');
      assert.match(status, /25 PNG frames in \/tmp\/m \(no ffmpeg for MP4\); GPU budget skipped L4/);
    } finally {
      globalThis.fetch = prevFetch;
      dom.cleanup();
    }
  });

  it('rejects orthographic poses in addCameraKey and cancels/cleans up active movie renders on dispose()', async () => {
    const dom = installFakeDom();
    const prevFetch = globalThis.fetch;
    try {
      let mode: 'ortho' | 'persp' = 'ortho';
      let resolveSecondFrame: ((v: Record<string, unknown>) => void) | null = null;
      let frameCall = 0;
      const viewerCalls: string[] = [];
      const fetchCalls: Array<{ url: string; method: string }> = [];

      const host: RenderStudioHost = {
        ...createMockHost().host,
        requestViewer: async (type) => {
          viewerCalls.push(type);
          if (type === 'cgs:camera-pose') {
            return {
              pose: {
                position: [200, 0, 0],
                target: [0, 0, 0],
                up: [0, 0, 1],
                fov: 40,
                projection: mode,
              },
            };
          }
          if (type === 'cgs:movie-frame') {
            frameCall += 1;
            if (frameCall === 1) return { png: new ArrayBuffer(8), dropped: [] };
            return new Promise((resolve) => {
              resolveSecondFrame = resolve;
            });
          }
          return {};
        },
      };

      globalThis.fetch = (async (url: string, init?: { method?: string }) => {
        fetchCalls.push({ url: String(url), method: init?.method ?? 'GET' });
        return new Response('{"ok":true}', { status: 200 });
      }) as typeof fetch;

      const panel = new RenderStudioPanel(host, { storage: null, initialOpen: true });
      const el = panel.el as unknown as FakeElement;
      const add = el.querySelector('[data-rs-campath-add]')!;

      // Orthographic pose must be rejected immediately at Add Key time
      add.click();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(panel.getCameraKeys().length, 0);
      const statusText = el.querySelectorAll('[data-rs-export-status]').map((s) => s.textContent).join(' ');
      assert.match(statusText, /perspective/i);

      // Perspective poses succeed
      mode = 'persp';
      add.click();
      await new Promise((r) => setTimeout(r, 0));
      add.click();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(panel.getCameraKeys().length, 2);

      // Start rendering, then dispose() while frame 2 is pending
      el.querySelector('[data-rs-movie-fps]')!.value = '24';
      el.querySelector('[data-rs-movie-size]')!.value = '1080p';
      el.querySelector('[data-rs-movie-render]')!.click();
      for (let i = 0; i < 200 && !resolveSecondFrame; i++) await new Promise((r) => setTimeout(r, 2));
      assert.ok(resolveSecondFrame, 'expected frame 2 viewer request to be pending');

      panel.dispose();
      resolveSecondFrame!({ png: new ArrayBuffer(8), dropped: [] });
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(
        fetchCalls.filter((c) => c.url.includes('/api/movie/frame')).length,
        1,
        'dispose() must prevent posting subsequent frames after cancellation',
      );
      assert.ok(
        fetchCalls.some((c) => c.url.includes('/api/movie/job') && c.method === 'DELETE'),
        'dispose() cancellation must clean up server job via DELETE /api/movie/job',
      );
      assert.equal(viewerCalls.at(-1), 'cgs:movie-end');
    } finally {
      globalThis.fetch = prevFetch;
      dom.cleanup();
    }
  });
});

describe('RenderStudioPanel follows the shared 3D control rules (portals/shared/js/view3d_rules.js)', () => {
  const facts = {
    scale: 'IGM',
    hostR200cKpc: null,
    blackHole: false,
    mode: 'integral',
    species: 'nH',
    projection: 'ortho',
    starsOn: false,
    dustOn: true,
    rangeAuto: false,
    rangeSigmaClip: false,
    orbitOn: false,
    engineMode: 'volume-raymarch',
    splatPack: false,
    compareUnitsMatch: false,
    backdrop: 'deep-space',
    webgpuSupported: false,
    webgpuBricks: false,
    fields: ['nH', 'T'],
  };
  const view = { scale: 'IGM', projection: 'ortho' as const, fov: 22, starsOn: false, dustOn: true, cmap: 'tng_dusk', orbitSpeed: 12, orbitOn: false, mode: 'integral' };

  it('mirrors the drawer so slider emits never flip projection, FOV, stars or the colour map', () => {
    const dom = installFakeDom();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: createMemoryStorage(), initialOpen: true });
      const el = panel.el as unknown as FakeElement;
      assert.equal(mock.renderStudioCalls.length, 0, 'opening the panel must not emit a full state');
      panel.applyView3dRules({ rules: view3dControlRules(facts), view });

      const speed = el.querySelector('[data-rs-control="cam-speed"]')!;
      speed.value = '25';
      speed.dispatchEvent({ type: 'input' });
      const cam = mock.cameraCalls.at(-1)!;
      assert.equal(cam.projection, 'ortho');
      assert.equal(cam.fov, 22);

      const gamma = el.querySelector('[data-rs-control="vol-gamma"]')!;
      gamma.value = '1.4';
      gamma.dispatchEvent({ type: 'input' });
      const st = mock.renderStudioCalls.at(-1)!;
      assert.equal(st.stars.starsVisible, false);
      assert.equal(st.volume.colormap, 'tng_dusk');
    } finally {
      dom.cleanup();
    }
  });

  it('disables dependent controls with the rule reason and restores them when the rule clears', () => {
    const dom = installFakeDom();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: createMemoryStorage(), initialOpen: true });
      const root = panel.el as unknown as FakeElement;
      const el = { querySelector: (sel: string) => root.querySelector(sel) as (FakeElement & { disabled?: boolean }) | null };
      const fov = el.querySelector('[data-rs-control="cam-fov"]')!;
      const fovTip = fov.getAttribute('data-tooltip');
      panel.applyView3dRules({ rules: view3dControlRules(facts), view });

      const expect = (sel: string, reason: string) => {
        const node = el.querySelector(sel)!;
        assert.ok(node, sel);
        assert.equal(node.disabled, true, `${sel} disabled`);
        assert.equal(node.getAttribute('data-tooltip'), reason, sel);
      };
      expect('[data-rs-control="cam-fov"]', 'Perspective only');
      expect('[data-rs-control="stars-bright"]', 'Turn on stars first');
      expect('[data-rs-control="dust-strength"]', 'Turn on stars first');
      expect('[data-rs-control="vol-floor"]', 'Volume mode only');
      expect('[data-rs-toggle-ctrl="cam-turntable"]', 'Needs Auto-Orbit');
      expect('[data-rs-seg-val="astro-3dgs"]', 'No splat pack for this dataset');
      expect('[data-rs-seg-val="beer-lambert"]', 'Applies to splat engines only');
      expect('[data-rs-toggle-ctrl="ov-virial"]', 'No host halo in a cosmic-web box');
      expect('[data-rs-cam-bookmark="face-on"]', 'No host halo in a cosmic-web box');
      assert.notEqual(el.querySelector('[data-rs-cam-bookmark="iso"]')!.disabled, true, 'iso is an axis view, not a halo view');
      assert.equal(fov.min, '15');

      const infernoTip = el.querySelector('[data-rs-cmap="inferno"]')!.getAttribute('data-tooltip');
      panel.applyView3dRules({
        rules: view3dControlRules({ ...facts, colorblindSafe: true }),
        view: { ...view, cmap: 'cividis' },
      });
      expect('[data-rs-cmap="inferno"]', 'Colorblind-Safe Palette is on (Settings)');
      expect('[data-rs-cmap="viridis"]', 'Colorblind-Safe Palette is on (Settings)');

      panel.applyView3dRules({
        rules: view3dControlRules({ ...facts, scale: 'CGM', hostR200cKpc: 200, projection: 'persp', starsOn: true, colorblindSafe: false }),
        view: { ...view, projection: 'persp' },
      });
      assert.equal(fov.disabled, false);
      assert.equal(fov.getAttribute('data-tooltip'), fovTip);
      assert.equal(el.querySelector('[data-rs-cmap="inferno"]')!.disabled, false);
      assert.equal(el.querySelector('[data-rs-cmap="inferno"]')!.getAttribute('data-tooltip'), infernoTip);
      assert.equal(el.querySelector('[data-rs-toggle-ctrl="ov-virial"]')!.disabled, false);
      assert.equal(el.querySelector('[data-rs-control="stars-bright"]')!.disabled, false);
    } finally {
      dom.cleanup();
    }
  });
});
