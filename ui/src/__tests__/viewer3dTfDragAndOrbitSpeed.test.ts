import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  RenderStudioPanel,
  createDefaultRenderStudioState,
  loadStarredPresets,
  STARRED_PRESETS_STORAGE_KEY,
  type RenderStudioCameraState,
  type RenderStudioClipState,
  type RenderStudioHost,
  type RenderStudioPostFxState,
  type RenderStudioState,
} from '../components/RenderStudioPanel';

function readRepoFile(relFromUi: string): string {
  return readFileSync(resolve(process.cwd(), relFromUi), 'utf8');
}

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
  width = 260;
  height = 72;
  textContent = '';
  private _innerHTML = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classList = new FakeClassList();
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();
  drawOps = 0;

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

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 100, top: 20, width: 260, height: 74 };
  }

  setPointerCapture(_id: number): void {
    // no-op
  }

  getContext(kind: string): Record<string, unknown> | null {
    if (kind !== '2d') return null;
    const self = this;
    return {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      clearRect: () => {
        self.drawOps++;
      },
      fillRect: () => {
        self.drawOps++;
      },
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      closePath: () => {},
      fill: () => {
        self.drawOps++;
      },
      stroke: () => {
        self.drawOps++;
      },
    };
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  dispatchEvent(ev: Record<string, unknown>): void {
    const arr = this.listeners.get(String(ev.type)) ?? [];
    for (const fn of arr) {
      fn({
        stopPropagation: () => {},
        preventDefault: () => {},
        ...ev,
        target: ev.target ?? this,
      });
    }
  }
  click(): void {
    this.dispatchEvent({ type: 'click' });
  }
  focus(): void {}

  private matchesSelector(sel: string): boolean {
    const attrEq = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
    if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
    const attrOnly = sel.match(/^\[([^=\]]+)\]$/);
    if (attrOnly) return this.hasAttribute(attrOnly[1]);
    return false;
  }

  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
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

function installFakeDom(): () => void {
  const prevDoc = (globalThis as unknown as { document?: unknown }).document;
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const doc = {
    head,
    body,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) =>
      head.children.find((c) => c.id === id) ?? body.children.find((c) => c.id === id) ?? null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as unknown as { document?: unknown }).document = doc;
  return () => {
    (globalThis as unknown as { document?: unknown }).document = prevDoc;
  };
}

function createMockHost(): {
  host: RenderStudioHost;
  renderStudioCalls: RenderStudioState[];
  cameraCalls: Array<RenderStudioCameraState & { reset?: boolean }>;
} {
  const renderStudioCalls: RenderStudioState[] = [];
  const cameraCalls: Array<RenderStudioCameraState & { reset?: boolean }> = [];
  const host: RenderStudioHost = {
    applyRenderStudio: (s) => renderStudioCalls.push(JSON.parse(JSON.stringify(s))),
    applyStudioCamera: (c) => cameraCalls.push({ ...c }),
    applyStudioPostFx: (_p: RenderStudioPostFxState) => {},
    applyStudioClip: (_c: RenderStudioClipState) => {},
  };
  return { host, renderStudioCalls, cameraCalls };
}

describe('Wave 88B: 3D Viewer Transfer-Function Histogram Range Drag, Orbit Speed Parity & Export Verification', () => {
  it('1. Default orbit speed is 20 deg/s and max slider/clamp is 45 deg/s across RenderStudioPanel and all portals', () => {
    const def = createDefaultRenderStudioState();
    assert.equal(def.camera.orbitSpeed, 20, 'RenderStudio default orbitSpeed must be 20 deg/s');

    const stored = loadStarredPresets({
      getItem: (k: string) =>
        k === STARRED_PRESETS_STORAGE_KEY
          ? JSON.stringify([
              {
                id: 'clamp-check',
                name: 'Clamp Check',
                createdAt: '2026-12-02T00:00:00Z',
                state: { camera: { ...def.camera, orbitSpeed: 90 } },
              },
            ])
          : null,
    });
    assert.equal(stored[0]?.state.camera.orbitSpeed, 45, 'RenderStudio orbitSpeed must clamp to max 45 deg/s');

    for (const scale of ['cgm', 'icm', 'igm', 'ism']) {
      const src = readRepoFile(`../portals/${scale}/js/viewer3d.js`);
      assert.ok(
        src.includes('id="v3-orbit-speed" data-testid="v3-orbit-speed" type="range" min="0" max="45" step="1" value="20"'),
        `portals/${scale}/js/viewer3d.js must have orbit speed slider min 0, default 20, and max 45`,
      );
      assert.ok(
        src.includes('let orbitDeg = 20, orbitAxis = "auto";'),
        `portals/${scale}/js/viewer3d.js must initialize orbitDeg = 20`,
      );
      assert.ok(
        src.includes('if (fullOrbit !== was) orbitAxisNow = null;'),
        `portals/${scale}/js/viewer3d.js setOrbit() must preserve orbitAxisNow when already orbiting`,
      );
    }

    const cgmSrc = readRepoFile('../portals/cgm/js/viewer3d.js');
    assert.ok(cgmSrc.includes('Math.max(0, Math.min(45, +cam.orbitSpeed))'), 'cgm setCameraControls must clamp orbitSpeed to 45');
    assert.ok(!cgmSrc.includes('Math.min(60, +cam.orbitSpeed)'), 'cgm must not retain stale 60 deg/s orbit clamp');
    assert.ok(!cgmSrc.includes('Math.round(spd) || 20'), 'cgm setCameraControls must keep orbitSpeed=0 synchronized instead of falling back to 20');

    const compatSrc = readRepoFile('../portals/cgm/js/renderStudioCompat.js');
    assert.ok(compatSrc.includes('Math.max(0, Math.min(45, +cam.orbitSpeed))'), 'renderStudioCompat setCameraControls must clamp orbitSpeed to 45');
    assert.ok(!compatSrc.includes('Math.min(60, +cam.orbitSpeed)'), 'renderStudioCompat must not retain stale 60 deg/s orbit clamp');
    assert.ok(!compatSrc.includes('Math.round(spd) || 20'), 'renderStudioCompat setCameraControls must keep orbitSpeed=0 synchronized instead of falling back to 20');
  });

  it('2. Render Studio repeats no setting of the 3D drawer, and every view module has the owner', () => {
    const cleanup = installFakeDom();
    try {
      const { host, renderStudioCalls, cameraCalls } = createMockHost();
      const panel = new RenderStudioPanel(host, { storage: null, initialOpen: true });
      const root = panel.el as unknown as FakeElement;
      const owners: Record<string, string> = {
        '[data-rs-tf-hist]': 'v3-tf-canvas',
        '[data-rs-control="vol-opacity"]': 'v3-op',
        '[data-rs-control="vol-floor"]': 'v3-lo',
        '[data-rs-control="vol-ceil"]': 'v3-hi',
        '[data-rs-cmap]': 'v3-cmap',
        '[data-rs-toggle-ctrl="stars-visible"]': 'v3-stars',
        '[data-rs-control="stars-bright"]': 'v3-mu0',
        '[data-rs-control="stars-blend"]': 'v3-starmix',
        '[data-rs-toggle-ctrl="dust-visible"]': 'v3-dust',
        '[data-rs-seg="dust-law"]': 'v3-dust-law',
        '[data-rs-control="cam-speed"]': 'v3-orbit-speed',
        '[data-rs-control="cam-fov"]': 'v3-fov',
        '[data-rs-seg="cam-proj"]': 'v3-proj-ortho',
        '[data-rs-cam-bookmark="face-on"]': 'data-p="face-on"',
        '[data-rs-cam-bookmark="edge-on"]': 'data-p="edge-on"',
        '[data-rs-cam-reset]': 'data-p="reset"',
      };
      const tf = readRepoFile('../portals/shared/js/tfeditor.js');
      const modules = ['cgm', 'icm', 'igm', 'ism'].map((x) => readRepoFile(`../portals/${x}/js/viewer3d.js`) + tf);
      for (const [sel, owner] of Object.entries(owners)) {
        assert.equal(root.querySelector(sel), null, `${sel} belongs to the 3D drawer`);
        for (const src of modules) assert.ok(src.includes(owner), `${owner} must exist for ${sel}`);
      }
      for (const own of ['vol-gamma', 'vol-iso-thresh', 'stars-size', 'stars-crisp', 'dust-strength']) {
        assert.ok(root.querySelector(`[data-rs-control="${own}"]`), `${own} has no other home`);
      }
      for (const id of ['zoom-core', 'virial-r200c', 'wide-halo']) assert.ok(root.querySelector(`[data-rs-cam-bookmark="${id}"]`), id);

      const gamma = root.querySelector('[data-rs-control="vol-gamma"]')!;
      gamma.value = '1.4';
      gamma.dispatchEvent({ type: 'input' });
      assert.equal(renderStudioCalls.at(-1)?.volume.gamma, 1.4);
      assert.equal(cameraCalls.length, 0, 'a transfer edit must not touch the camera');
    } finally {
      cleanup();
    }
  });

  it('3. Portal tfeditor.js supports histogram canvas drag and clamped ArrowLeft/ArrowRight keys', () => {
    for (const rel of ['../portals/cgm/js/tfeditor.js', '../portals/shared/js/tfeditor.js']) {
      const src = readRepoFile(rel);
      assert.ok(src.includes('data-testid="v3-tf-canvas"'), `${rel} must render TF histogram canvas`);
      assert.ok(src.includes('cv.addEventListener("pointerdown"'), `${rel} must handle pointerdown drag`);
      assert.ok(src.includes('cv.addEventListener("pointermove"'), `${rel} must handle pointermove drag`);
      assert.ok(src.includes('k === "ArrowLeft" || k === "ArrowRight"'), `${rel} must support ArrowLeft/ArrowRight`);
      assert.ok(src.includes('let lo = clamp(B.lo + d, fmin, Math.max(fmin, fmax - w));'), `${rel} must clamp ramp keyboard shift`);
      assert.ok(!src.includes(' title='), `${rel} must not contain raw title= attributes`);
    }
  });

  it('4. 3D Export / Save Card supports PNG & HTML export, Calm Graphite styling, and zero raw title= attributes', () => {
    for (const scale of ['cgm', 'icm', 'igm', 'ism']) {
      const src = readRepoFile(`../portals/${scale}/js/viewer3d.js`);
      assert.ok(src.includes('id="v3-save-pop"'), `portals/${scale}/js/viewer3d.js must include Save 3D view card`);
      assert.ok(src.includes('id="v3-dl-png"'), `portals/${scale}/js/viewer3d.js must wire 400 dpi PNG export`);
      assert.ok(src.includes('id="v3-dl-html"'), `portals/${scale}/js/viewer3d.js must wire Interactive HTML export`);
      assert.ok(src.includes('id="v3-dl-pdf"'), `portals/${scale}/js/viewer3d.js must wire Publication PDF export`);
      assert.ok(!/\btitle=/.test(src), `portals/${scale}/js/viewer3d.js must have zero raw title= attributes`);
    }

    const unifiedSrc = readRepoFile('../portals/unified3d/index.html');
    assert.ok(unifiedSrc.includes('#v3d-stage .v3d-save-pop'), 'unified3d must style .v3d-save-pop with Calm Graphite tokens');
    assert.ok(unifiedSrc.includes('var(--cgs-glass-bg-strong)'), 'Calm Graphite glass surface token expected');

    const rsSrc = readRepoFile('src/components/RenderStudioPanel.ts');
    assert.ok(!/\btitle=/.test(rsSrc), 'RenderStudioPanel.ts must have zero raw title= attributes');
  });

  it('5. Preserves starDustVal declaration after pick in CGM shader source', () => {
    const cgmSrc = readRepoFile('../portals/cgm/js/viewer3d.js');
    const starValIdx = cgmSrc.indexOf('vec3 starVal(vec3 p, int l)');
    const pickInStarValIdx = cgmSrc.indexOf('pick(uStarHave, p, l)', starValIdx);
    const starDustValIdx = cgmSrc.indexOf('float starDustVal(vec3 p, int l)');
    assert.ok(starValIdx >= 0, 'Expected starVal declaration');
    assert.ok(pickInStarValIdx > starValIdx, 'Expected pick() inside starVal');
    assert.ok(starDustValIdx > pickInStarValIdx, 'starDustVal must be declared after pick/starVal');
  });
});
