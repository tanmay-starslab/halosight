import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PRO_LOOK_PRESETS,
  RenderStudioPanel,
  createDefaultRenderStudioState,
  type RenderStudioCameraState,
  type RenderStudioClipState,
  type RenderStudioHost,
  type RenderStudioPostFxState,
  type RenderStudioState,
} from '../components/RenderStudioPanel';
import { store } from '../state/store';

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
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classList = new FakeClassList();
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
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

function installFakeDom(): { cleanup: () => void } {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const documentElement = new FakeElement('html');
  const fakeDoc = {
    head,
    body,
    documentElement,
    createElement: (tag: string) => new FakeElement(tag),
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
  (globalThis as Record<string, unknown>).document = fakeDoc;
  return {
    cleanup: () => {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
    },
  };
}

function createMockHost(): {
  host: RenderStudioHost;
  renderStudioCalls: RenderStudioState[];
  cameraCalls: Array<RenderStudioCameraState & { reset?: boolean; explicitOrbit?: boolean }>;
  postFxCalls: RenderStudioPostFxState[];
  clipCalls: RenderStudioClipState[];
} {
  const renderStudioCalls: RenderStudioState[] = [];
  const cameraCalls: Array<RenderStudioCameraState & { reset?: boolean; explicitOrbit?: boolean }> = [];
  const postFxCalls: RenderStudioPostFxState[] = [];
  const clipCalls: RenderStudioClipState[] = [];
  const host: RenderStudioHost = {
    applyRenderStudio: (s) => renderStudioCalls.push(s),
    applyStudioCamera: (c) => cameraCalls.push(c),
    applyStudioPostFx: (p) => postFxCalls.push(p),
    applyStudioClip: (cl) => clipCalls.push(cl),
  };
  return { host, renderStudioCalls, cameraCalls, postFxCalls, clipCalls };
}

const REPO_ROOT = resolve(process.cwd(), '..');

describe('Wave 85B: 3D Render Studio defaults, sticky user settings & continuous orbit', () => {
  it('defaults sightlines, halo virial circle, and angular momentum overlays to OFF in UI state', () => {
    const studioDefaults = createDefaultRenderStudioState();
    assert.equal(studioDefaults.overlays.showSightlines, false, 'RenderStudio showSightlines must default to false');
    assert.equal(studioDefaults.overlays.showVirialSphere, false, 'RenderStudio showVirialSphere must default to false');
    assert.equal(studioDefaults.overlays.showTriad, false, 'RenderStudio showTriad must default to false');
    assert.equal(studioDefaults.overlays.showImpactRings, false, 'RenderStudio showImpactRings must default to false');
    assert.equal(
      studioDefaults.overlays.showVelocityVectors,
      false,
      'RenderStudio showVelocityVectors must default to false',
    );
    assert.equal(studioDefaults.camera.autoOrbit, false);

    const storeState = store.get();
    assert.equal(storeState.layers.sightline, false, 'Store layers.sightline must default to false');
    assert.equal(storeState.layers.virialShell, false, 'Store layers.virialShell must default to false');
  });

  it('defaults sightlines, halo virial circle, and L-vector guides to OFF across all 4 3D portals & unified3d', () => {
    const portalFiles = [
      'portals/cgm/js/viewer3d.js',
      'portals/icm/js/viewer3d.js',
      'portals/igm/js/viewer3d.js',
      'portals/ism/js/viewer3d.js',
    ];
    for (const relPath of portalFiles) {
      const src = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
      assert.match(
        src,
        /linesMode\s*=\s*"none"/,
        `${relPath} must initialize linesMode = "none" so sightlines default OFF`,
      );
      assert.doesNotMatch(
        src,
        /let\s+LINE_IDS\s*=\s*\[\],\s*LINE_P\s*=\s*\[\],\s*linesMode\s*=\s*"selected"/,
        `${relPath} must not initialize linesMode to "selected"`,
      );
      assert.match(
        src,
        /<option value="none" selected>none<\/option>/,
        `${relPath} #v3-lines select must default to "none"`,
      );
      assert.match(
        src,
        /guides\.visible\s*=\s*false/,
        `${relPath} must initialize guides (R200c ring + L-vector arrow) to visible = false`,
      );
      assert.match(
        src,
        /setGuides\(\{ring:\s*false,\s*scale:\s*true\}\)/,
        `${relPath} must call setGuides({ring: false, scale: true}) at init`,
      );
    }

    const unifiedSrc = readFileSync(resolve(REPO_ROOT, 'portals/unified3d/index.html'), 'utf8');
    assert.match(
      unifiedSrc,
      /id="pill-overlays-toggle"\s+aria-pressed="false"/,
      'unified3d #pill-overlays-toggle must start inactive (aria-pressed="false")',
    );
  });

  it('PRO_LOOK_PRESETS never silently turn sightlines, virial circle, or triad back ON', () => {
    for (const preset of PRO_LOOK_PRESETS) {
      assert.equal(
        preset.patch.overlays,
        undefined,
        `Pro preset "${preset.id}" must not patch overlays or re-enable sightlines/virialSphere`,
      );
    }
  });

  it('preserves user overlay choices (both OFF and ON) and clip planes across every Pro Look Preset switch', () => {
    const dom = installFakeDom();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: null });

      // 1. Overlays start OFF -> cycle through ALL presets -> must stay OFF
      for (const preset of PRO_LOOK_PRESETS) {
        assert.equal(panel.applyProPreset(preset.id), true);
        const st = panel.getState();
        assert.equal(st.overlays.showSightlines, false, `${preset.id} must keep showSightlines OFF`);
        assert.equal(st.overlays.showVirialSphere, false, `${preset.id} must keep showVirialSphere OFF`);
        assert.equal(st.overlays.showTriad, false, `${preset.id} must keep showTriad OFF`);
        assert.equal(st.overlays.showImpactRings, false, `${preset.id} must keep showImpactRings OFF`);
      }

      // 2. User explicitly enables sightlines & virial sphere and adjusts clip plane -> switch presets -> preserved!
      const sightlinesBtn = panel.el.querySelector('[data-rs-toggle-ctrl="ov-sightlines"]') as FakeElement | null;
      const virialBtn = panel.el.querySelector('[data-rs-toggle-ctrl="ov-virial"]') as FakeElement | null;
      assert.ok(sightlinesBtn && virialBtn, 'Overlay toggle buttons must exist');
      sightlinesBtn.click();
      virialBtn.click();
      assert.equal(panel.getState().overlays.showSightlines, true);
      assert.equal(panel.getState().overlays.showVirialSphere, true);

      const xMinSlider = panel.el.querySelector('[data-rs-control="clip-xmin"]') as FakeElement | null;
      assert.ok(xMinSlider);
      xMinSlider.value = '-0.35';
      xMinSlider.dispatchEvent({ type: 'input' });

      for (const preset of PRO_LOOK_PRESETS) {
        assert.equal(panel.applyProPreset(preset.id), true);
        const st = panel.getState();
        assert.equal(st.overlays.showSightlines, true, `${preset.id} must preserve user-enabled showSightlines`);
        assert.equal(st.overlays.showVirialSphere, true, `${preset.id} must preserve user-enabled showVirialSphere`);
        assert.ok(Math.abs(st.clip.xMin - -0.35) < 1e-6, `${preset.id} must preserve user clip.xMin`);
      }

      // 3. User explicitly turns sightlines OFF again -> switch presets -> stays OFF
      sightlinesBtn.click();
      assert.equal(panel.getState().overlays.showSightlines, false);
      panel.applyProPreset('deep-cgm-halo');
      assert.equal(panel.getState().overlays.showSightlines, false);
      assert.equal(panel.getState().overlays.showVirialSphere, true);

      panel.dispose();
    } finally {
      dom.cleanup();
    }
  });

  it('preserves user overlays across store UI mode, field, and renderMode switches', () => {
    const dom = installFakeDom();
    const prevUiMode = store.get().uiMode;
    const prevField = store.get().activeField;
    const prevLayers = { ...store.get().layers };
    try {
      store.updateLayers({ sightline: false, virialShell: false });
      store.setUiMode('explorer');
      store.patch({ activeField: 'T', renderMode: 'slice' });
      store.setUiMode('research');
      store.patch({ activeField: 'OVI', renderMode: 'volume' });
      assert.equal(store.get().layers.sightline, false);
      assert.equal(store.get().layers.virialShell, false);

      store.updateLayers({ sightline: true, virialShell: false });
      store.setUiMode('explorer');
      store.setUiMode('research');
      assert.equal(store.get().layers.sightline, true);
      assert.equal(store.get().layers.virialShell, false);
    } finally {
      store.setUiMode(prevUiMode);
      store.patch({ activeField: prevField, layers: prevLayers });
      dom.cleanup();
    }
  });

  it('NEVER stops active auto-orbit across preset switches, overlay toggles, camera optics/bookmarks, starred preset restore, or resetAll', () => {
    const dom = installFakeDom();
    try {
      const mock = createMockHost();
      const panel = new RenderStudioPanel(mock.host, { storage: null });

      // Save a starred preset while orbit is OFF
      const starredOff = panel.starCurrentPreset('Static Look');
      assert.ok(starredOff);
      assert.equal(starredOff.state.camera.autoOrbit, false);

      // Start orbit explicitly via cam-orbit toggle
      const orbitBtn = panel.el.querySelector('[data-rs-toggle-ctrl="cam-orbit"]') as FakeElement | null;
      assert.ok(orbitBtn);
      orbitBtn.click();
      assert.equal(panel.getState().camera.autoOrbit, true);
      assert.equal(mock.cameraCalls.at(-1)?.autoOrbit, true);
      assert.equal(mock.cameraCalls.at(-1)?.explicitOrbit, true);

      // Switch through all Pro Look Presets -> orbit stays ON
      for (const preset of PRO_LOOK_PRESETS) {
        panel.applyProPreset(preset.id);
        assert.equal(panel.getState().camera.autoOrbit, true, `Orbit must stay active after preset ${preset.id}`);
        assert.equal(mock.cameraCalls.at(-1)?.autoOrbit, true);
        assert.equal(mock.cameraCalls.at(-1)?.explicitOrbit, false);
      }

      // Toggle overlays -> orbit stays ON
      const virialBtn = panel.el.querySelector('[data-rs-toggle-ctrl="ov-virial"]') as FakeElement | null;
      virialBtn?.click();
      assert.equal(panel.getState().camera.autoOrbit, true);

      // Change FOV, projection, and camera bookmark -> orbit stays ON
      const fovSlider = panel.el.querySelector('[data-rs-control="cam-fov"]') as FakeElement | null;
      assert.ok(fovSlider);
      fovSlider.value = '50';
      fovSlider.dispatchEvent({ type: 'input' });
      assert.equal(panel.getState().camera.autoOrbit, true);
      assert.equal(mock.cameraCalls.at(-1)?.autoOrbit, true);
      assert.equal(mock.cameraCalls.at(-1)?.explicitOrbit, false);

      const faceOnBtn = panel.el.querySelector('[data-rs-bookmark="face-on"]') as FakeElement | null;
      faceOnBtn?.click();
      assert.equal(panel.getState().camera.autoOrbit, true);
      assert.equal(mock.cameraCalls.at(-1)?.autoOrbit, true);

      // Restore starred preset that had autoOrbit=false -> active orbit MUST NOT stop
      assert.equal(panel.restoreStarredPreset(starredOff.id), true);
      assert.equal(panel.getState().camera.autoOrbit, true);
      assert.equal(mock.cameraCalls.at(-1)?.autoOrbit, true);

      // resetAll -> active orbit MUST NOT stop
      panel.resetAll();
      assert.equal(panel.getState().camera.autoOrbit, true);
      assert.equal(mock.cameraCalls.at(-1)?.autoOrbit, true);

      // ONLY explicit user toggle stops orbit
      orbitBtn.click();
      assert.equal(panel.getState().camera.autoOrbit, false);
      assert.equal(mock.cameraCalls.at(-1)?.autoOrbit, false);
      assert.equal(mock.cameraCalls.at(-1)?.explicitOrbit, true);

      panel.dispose();
    } finally {
      dom.cleanup();
    }
  });

  it('enforces continuous orbit invariance in unified3d, main.ts workspace presets, and viewer3d camera controls', () => {
    const unifiedSrc = readFileSync(resolve(REPO_ROOT, 'portals/unified3d/index.html'), 'utf8');
    // set3dCompareMode and setRenderMode must not stop orbit by clicking #v3-orbit
    assert.doesNotMatch(
      unifiedSrc,
      /if\s*\(orbitActiveNow\)\s*\{\s*const orbBtn = document\.getElementById\("v3-orbit"\)/,
      'unified3d must not click #v3-orbit to stop active orbit on mode/compare switches',
    );

    const mainSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/main.ts'), 'utf8');
    assert.match(
      mainSrc,
      /if\s*\(preset\.autoOrbit === true && !st\.autoOrbit\)\s*patch\.autoOrbit = true;/,
      'applyWorkspacePreset must never turn off an active autoOrbit',
    );

    for (const relPath of ['portals/cgm/js/viewer3d.js', 'portals/cgm/js/renderStudioCompat.js']) {
      const src = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
      assert.match(
        src,
        /if\s*\(wantOrbit \|\| cam\.explicitOrbit !== false\)/,
        `${relPath} setCameraControls must refuse to stop orbit unless explicitOrbit !== false`,
      );
    }
  });

  it('forwards iframe overlay toggles (#v3-lines / #v3-guides) back to StudioStore and RenderStudioPanel', () => {
    const unifiedSrc = readFileSync(resolve(REPO_ROOT, 'portals/unified3d/index.html'), 'utf8');
    assert.match(
      unifiedSrc,
      /postToParent\(\{\s*type:\s*"cgs-overlay-state",\s*sightline:\s*linesSelect\.value !== "none"\s*\}\)/,
      'unified3d must forward #v3-lines / #pill-overlays-toggle changes to parent via cgs-overlay-state',
    );
    assert.match(
      unifiedSrc,
      /postToParent\(\{\s*type:\s*"cgs-overlay-state",\s*virialShell:\s*Boolean\(guidesCb\.checked\)\s*\}\)/,
      'unified3d must forward #v3-guides changes to parent via cgs-overlay-state',
    );

    const vpSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/components/Viewport3D.ts'), 'utf8');
    assert.match(
      vpSrc,
      /msg\.type === 'cgs-overlay-state'/,
      'Viewport3D must handle cgs-overlay-state messages from the iframe',
    );
    assert.match(
      vpSrc,
      /this\.ignoreNextLayerSync = true;\s*store\.updateLayers\(layerPatch\);/,
      'Viewport3D must update StudioStore layers without re-emitting cgs-toggle-layer loop',
    );
  });
});
