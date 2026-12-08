import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import {
  ASTRO_RENDER_ENGINE_MODES,
  SPLAT_RADIATIVE_TRANSFER_MODES,
  RenderStudioPanel,
  type RenderStudioCameraState,
  type RenderStudioClipState,
  type RenderStudioHost,
  type RenderStudioPostFxState,
  type RenderStudioState,
  type SplatRenderModeConfig,
} from '../components/RenderStudioPanel';
import { Viewport3D } from '../components/Viewport3D';
import { castSightlineRay } from '../api/coreClient';
import { store } from '../state/store';
import {
  CGS_SPLAT_MAGIC,
  packCgsSplats,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/gaussianSplatRenderer.js';
// @ts-expect-error -- plain JS shared portal module
import * as splatWebGpuModule from '../../../portals/shared/js/gaussianSplatWebGPU.js';
import {
  ASTRO_SPLAT_SCOPE,
  selectDatasetPack,
  createAstroSplatStageController,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/astroSplatStageController.js';

// ---------------------------------------------------------------------------
// Minimal DOM & GPU test harness (zero external dependencies)
// ---------------------------------------------------------------------------

class FakeClassList {
  private tokens = new Set<string>();
  add(...items: string[]): void {
    for (const t of items) if (t) this.tokens.add(t);
  }
  remove(...items: string[]): void {
    for (const t of items) this.tokens.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.tokens.add(token);
      return true;
    }
    if (force === false) {
      this.tokens.delete(token);
      return false;
    }
    if (this.tokens.has(token)) {
      this.tokens.delete(token);
      return false;
    }
    this.tokens.add(token);
    return true;
  }
  contains(token: string): boolean {
    return this.tokens.has(token);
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
  width = 640;
  height = 480;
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
      if (typeof n === 'string') {
        this.textContent += n;
      } else {
        this.appendChild(n);
      }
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

  dispatchEvent(ev: { type: string; [k: string]: unknown }): boolean {
    const arr = this.listeners.get(ev.type) ?? [];
    for (const fn of [...arr]) fn(ev);
    return true;
  }

  click(): void {
    this.dispatchEvent({ type: 'click', target: this, currentTarget: this });
  }

  focus(): void {}

  getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return {
      left: 0,
      top: 0,
      right: this.clientWidth,
      bottom: this.clientHeight,
      width: this.clientWidth,
      height: this.clientHeight,
    };
  }

  private matchesSelector(sel: string): boolean {
    const s = sel.trim();
    if (!s) return false;
    if (s.startsWith('#')) return this.id === s.slice(1);
    if (s.startsWith('.')) return this.classList.contains(s.slice(1));
    const attrEq = s.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
    const attrOnly = s.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (attrOnly) return this.attributes.has(attrOnly[1]);
    return this.tagName.toLowerCase() === s.toLowerCase();
  }

  querySelectorAll(selector: string): FakeElement[] {
    const results: FakeElement[] = [];
    const parts = selector.split(/\s+/).filter(Boolean);
    const visit = (node: FakeElement, ancestors: FakeElement[]) => {
      for (const ch of node.children) {
        if (parts.length === 1) {
          if (ch.matchesSelector(parts[0])) results.push(ch);
        } else if (parts.length >= 2) {
          if (ch.matchesSelector(parts[parts.length - 1])) {
            let idx = parts.length - 2;
            for (let a = ancestors.length - 1; a >= 0 && idx >= 0; a--) {
              if (ancestors[a].matchesSelector(parts[idx])) idx--;
            }
            if (idx < 0) results.push(ch);
          }
        }
        visit(ch, [...ancestors, ch]);
      }
    };
    visit(this, [this]);
    return results;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  collectAllText(): string {
    const parts: string[] = [];
    if (this.textContent) parts.push(this.textContent);
    for (const ch of this.children) {
      parts.push(ch.collectAllText());
    }
    return parts.join(' ');
  }
}

function installFakeDom() {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevCE = (globalThis as Record<string, unknown>).CustomEvent;

  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const docEl = new FakeElement('html');
  docEl.appendChild(head);
  docEl.appendChild(body);

  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  let addCount = 0;
  let removeCount = 0;

  const fakeDoc = {
    head,
    body,
    documentElement: docEl,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => docEl.querySelector(`#${id}`),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWin = {
    location: { origin: 'http://localhost:8790', href: 'http://localhost:8790/' },
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      addCount += 1;
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) {
        arr.splice(idx, 1);
        removeCount += 1;
      }
    },
    dispatchEvent: (ev: { type: string; [k: string]: unknown }) => {
      const arr = winListeners.get(ev.type) ?? [];
      for (const fn of [...arr]) fn(ev);
      return true;
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  };

  class FakeCustomEvent {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).CustomEvent = FakeCustomEvent;

  return {
    fakeWin,
    getListenerCount: (type: string) => (winListeners.get(type) ?? []).length,
    getTotalListenerStats: () => ({ addCount, removeCount }),
    restore: () => {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).CustomEvent = prevCE;
    },
  };
}

function createMockWebGL2Context() {
  let nextId = 1;
  const allocated = {
    shaders: new Set<number>(),
    programs: new Set<number>(),
    vaos: new Set<number>(),
    buffers: new Set<number>(),
  };
  const deleted = {
    shaders: new Set<number>(),
    programs: new Set<number>(),
    vaos: new Set<number>(),
    buffers: new Set<number>(),
  };
  let drawCalls = 0;

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    BLEND: 0x0be2,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TRIANGLE_STRIP: 0x0005,

    createShader: () => {
      const id = nextId++;
      allocated.shaders.add(id);
      return id;
    },
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: (id: number) => {
      deleted.shaders.add(id);
    },

    createProgram: () => {
      const id = nextId++;
      allocated.programs.add(id);
      return id;
    },
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    useProgram: () => {},
    deleteProgram: (id: number) => {
      deleted.programs.add(id);
    },
    getUniformLocation: (_prog: unknown, name: string) => ({ name }),

    createVertexArray: () => {
      const id = nextId++;
      allocated.vaos.add(id);
      return id;
    },
    bindVertexArray: () => {},
    deleteVertexArray: (id: number) => {
      deleted.vaos.add(id);
    },

    createBuffer: () => {
      const id = nextId++;
      allocated.buffers.add(id);
      return id;
    },
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: (id: number) => {
      deleted.buffers.add(id);
    },
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},

    enable: () => {},
    depthMask: () => {},
    blendFunc: () => {},
    uniformMatrix4fv: () => {},
    uniform2f: () => {},
    uniform1f: () => {},
    uniform1i: () => {},
    drawArraysInstanced: () => {
      drawCalls += 1;
    },
    viewport: () => {},
    clearColor: () => {},
    clear: () => {},
    COLOR_BUFFER_BIT: 0x4000,
  };

  return {
    gl,
    allocated,
    deleted,
    getDrawCalls: () => drawCalls,
    assertZeroLeaks: () => {
      assert.equal(
        deleted.shaders.size,
        allocated.shaders.size,
        `Leaked WebGL2 shaders: deleted ${deleted.shaders.size} vs allocated ${allocated.shaders.size}`,
      );
      assert.equal(
        deleted.programs.size,
        allocated.programs.size,
        `Leaked WebGL2 programs: deleted ${deleted.programs.size} vs allocated ${allocated.programs.size}`,
      );
      assert.equal(
        deleted.vaos.size,
        allocated.vaos.size,
        `Leaked WebGL2 VAOs: deleted ${deleted.vaos.size} vs allocated ${allocated.vaos.size}`,
      );
      assert.equal(
        deleted.buffers.size,
        allocated.buffers.size,
        `Leaked WebGL2 buffers: deleted ${deleted.buffers.size} vs allocated ${allocated.buffers.size}`,
      );
    },
  };
}

function createMockWebGPUDevice(options: { validationError?: { message: string } | null } = {}) {
  let nextBufId = 1;
  const createdBuffers = new Set<number>();
  const destroyedBuffers = new Set<number>();
  let errorScopeDepth = 0;

  const device = {
    pushErrorScope: () => {
      errorScopeDepth += 1;
    },
    popErrorScope: async () => {
      errorScopeDepth = Math.max(0, errorScopeDepth - 1);
      return options.validationError ?? null;
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: () => ({
      getBindGroupLayout: () => ({}),
    }),
    createRenderPipeline: () => ({
      getBindGroupLayout: () => ({}),
    }),
    createBuffer: ({ size }: { size: number }) => {
      const id = nextBufId++;
      createdBuffers.add(id);
      return {
        id,
        size,
        destroy: () => {
          destroyedBuffers.add(id);
        },
      };
    },
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        dispatchWorkgroups: () => {},
        end: () => {},
      }),
      beginRenderPass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => {},
        end: () => {},
      }),
      finish: () => ({}),
    }),
    queue: {
      writeBuffer: () => {},
      submit: () => {},
    },
    lost: new Promise(() => {}),
  };

  return {
    device,
    createdBuffers,
    destroyedBuffers,
    getErrorScopeDepth: () => errorScopeDepth,
  };
}

function createMockCanvas() {
  return {
    width: 640,
    height: 480,
    hidden: true,
    style: {
      display: 'none',
      pointerEvents: 'none',
      background: '',
    },
    dataset: {} as Record<string, string>,
    getBoundingClientRect: () => ({ width: 640, height: 480 }),
  };
}

function createMockViewer() {
  return {
    canvas: {
      width: 640,
      height: 480,
      getBoundingClientRect: () => ({ width: 640, height: 480 }),
    },
    camera: {
      updateMatrixWorld: () => {},
      matrixWorldInverse: {
        elements: new Float32Array([
          1, 0, 0, 0,
          0, 1, 0, 0,
          0, 0, 1, 0,
          0, 0, -25, 1,
        ]),
      },
      projectionMatrix: {
        elements: new Float32Array([
          1.8, 0, 0, 0,
          0, 2.4, 0, 0,
          0, 0, -1.002, -1,
          0, 0, -0.2002, 0,
        ]),
      },
    },
  };
}

function buildSampleSplatBuffer(count = 12): ArrayBuffer {
  const splats = Array.from({ length: count }, (_, i) => ({
    position: [i * 0.4 - 2.0, (i % 4) * 0.3, -1.0 + i * 0.1],
    scale: [0.5, 0.25, 0.15],
    quat: [0, 0, 0, 1],
    color: [0.9, 0.5, 0.25, 0.85],
    weight: 10.0 + i,
    importance: 100.0 - i,
  }));
  const bytes: Uint8Array = packCgsSplats(splats);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

// ---------------------------------------------------------------------------
// Wave 103B: Astro-3DGS Scientific Boundary End-to-End Test Suite
// ---------------------------------------------------------------------------


/** Mock `/api/splats/range`: the pack's 40-byte header plus records [start, start + count). */
function rangeResponse(pack: ArrayBuffer, url: string): ArrayBuffer {
  const q = new URL(url, 'http://localhost').searchParams;
  const total = new DataView(pack).getUint32(12, true);
  const start = Number(q.get('start'));
  const end = Math.min(total, start + Number(q.get('count')));
  const out = new Uint8Array(40 + (end - start) * 64);
  out.set(new Uint8Array(pack, 0, 40));
  out.set(new Uint8Array(pack, 40 + start * 64, (end - start) * 64), 40);
  return out.buffer;
}

describe('Wave 103B: Astro-3DGS Scientific Boundary Invariants', () => {
  test('1. Render Studio clearly exposes 3D / 2D Only scientific scope and never advertises 1D splatted spectroscopy', () => {
    const dom = installFakeDom();
    try {
      const splatCalls: SplatRenderModeConfig[] = [];
      const host: RenderStudioHost = {
        applyRenderStudio: (_s: RenderStudioState) => {},
        applyStudioCamera: (_c: RenderStudioCameraState) => {},
        applyStudioPostFx: (_p: RenderStudioPostFxState) => {},
        applyStudioClip: (_cl: RenderStudioClipState) => {},
        applySplatRenderMode: (cfg: SplatRenderModeConfig) => {
          splatCalls.push({ ...cfg });
        },
      };

      const panel = new RenderStudioPanel(host);
      const section = panel.el.querySelector('[data-rs-render-engine-section]') as FakeElement | null;
      assert.ok(section, 'Render Studio must mount the Render Engine Mode section');

      // Verify explicit 3D / 2D Only scope badge and tooltip
      const scopeBadge = section.querySelector('[data-rs-engine-scope]') as FakeElement | null;
      assert.ok(scopeBadge, 'Render Studio must display a data-rs-engine-scope badge');
      assert.equal(scopeBadge.textContent.trim(), '3D / 2D Only');
      const scopeTooltip = scopeBadge.getAttribute('data-tooltip') ?? '';
      assert.match(scopeTooltip, /strictly to real-time 3D and 2D rendering/i);
      assert.match(scopeTooltip, /1D absorption spectroscopy always uses native simulation particles/i);

      // Verify metadata & rendered text never advertise 1D splatted spectroscopy or neural training
      const forbiddenClaims = [
        /1D\s+splat/i,
        /splat(?:ted)?\s+(?:1D\s+)?spectroscopy/i,
        /3DGS\s+spectroscopy/i,
        /neural\s+training/i,
        /gradient\s+descent\s+training/i,
      ];

      for (const opt of ASTRO_RENDER_ENGINE_MODES) {
        const combined = `${opt.label} ${opt.badge ?? ''} ${opt.tip}`;
        for (const pat of forbiddenClaims) {
          assert.doesNotMatch(
            combined,
            pat,
            `Engine mode "${opt.value}" must never advertise 1D splatted spectroscopy or training`,
          );
        }
      }
      for (const opt of SPLAT_RADIATIVE_TRANSFER_MODES) {
        const combined = `${opt.label} ${opt.tip}`;
        for (const pat of forbiddenClaims) {
          assert.doesNotMatch(
            combined,
            pat,
            `Radiative transfer mode "${opt.value}" must never advertise 1D splatted spectroscopy`,
          );
        }
      }

      const renderedText = section.collectAllText();
      for (const pat of forbiddenClaims) {
        assert.doesNotMatch(
          renderedText,
          pat,
          'Rendered Render Studio DOM must never advertise 1D splatted spectroscopy',
        );
      }

      // Verify Viewport3D postMessage protocol always stamps scope: '3d-2d-rendering-only'
      assert.equal(ASTRO_SPLAT_SCOPE, '3d-2d-rendering-only');
      const posted: Array<Record<string, unknown>> = [];
      const viewport = new Viewport3D();
      const iframe = viewport.el.querySelector('iframe') as FakeElement | null;
      assert.ok(iframe, 'Viewport3D must create an iframe');
      iframe.contentWindow = {
        postMessage: (payload: unknown) => {
          if (payload && typeof payload === 'object') {
            posted.push(payload as Record<string, unknown>);
          }
        },
      };
      (viewport as unknown as { iframeReady: boolean }).iframeReady = true;

      for (const mode of ['astro-3dgs', 'hybrid-volume-3dgs', 'volume-raymarch'] as const) {
        viewport.setSplatRenderMode({ engineMode: mode, radiativeTransfer: 'optically-thin' });
      }
      const splatMessages = posted.filter((m) => m.type === 'cgs:set-splat-render-mode');
      assert.equal(splatMessages.length, 3);
      for (const msg of splatMessages) {
        assert.equal(
          msg.scope,
          '3d-2d-rendering-only',
          'Every cgs:set-splat-render-mode message must lock scope to 3d-2d-rendering-only',
        );
      }

      // Verify backend splats_api.rs explicitly scopes splats to 3D/2D rendering only
      const splatsApiRs = readFileSync(
        resolve(process.cwd(), '../crates/cgs-server/src/splats_api.rs'),
        'utf8',
      );
      assert.match(splatsApiRs, /1D absorption spectroscopy remains strictly on native simulation/i);
      assert.doesNotMatch(splatsApiRs, /\/api\/spectrum|\/api\/ray\/cast|\/api\/voigt/);

      viewport.dispose();
      panel.dispose();
    } finally {
      dom.restore();
    }
  });

  test('2. Switching raymarch -> splats -> raymarch cleanly disposes stage, aborts in-flight prefix fetches, and never leaks RAF handles or listeners', async () => {
    const dom = installFakeDom();
    try {
      const mockGl = createMockWebGL2Context();
      const canvas = createMockCanvas();
      const viewer = createMockViewer();
      const sampleBuf = buildSampleSplatBuffer(10);

      // Track every RAF handle scheduled vs cancelled/executed
      let nextRafId = 1;
      const activeRafHandles = new Map<number, () => void>();
      const raf = (cb: () => void) => {
        const id = nextRafId++;
        activeRafHandles.set(id, cb);
        return id;
      };
      const cancelRaf = (id: number) => {
        activeRafHandles.delete(id);
      };

      // Part A: Abort an in-flight prefix fetch on immediate splats -> raymarch transition
      let inFlightPrefixSignal: AbortSignal | null = null as AbortSignal | null;
      let releaseHangingPrefix: (() => void) | null = null;
      let hangNextPrefix = true;

      const fetchFn = async (url: string, init?: { signal?: AbortSignal }) => {
        if (url.includes('/api/splats/status')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ready: true,
              files: [{ filename: 'tng50_488530.cgs-splat', valid: true, splat_count: 10 }],
            }),
          };
        }
        if (url.includes('/api/splats/range')) {
          if (hangNextPrefix) {
            hangNextPrefix = false;
            inFlightPrefixSignal = init?.signal ?? null;
            return await new Promise<never>((_resolve, reject) => {
              const onAbort = () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              };
              if (init?.signal?.aborted) {
                onAbort();
                return;
              }
              init?.signal?.addEventListener('abort', onAbort, { once: true });
              releaseHangingPrefix = () => reject(new Error('Forced release'));
            });
          }
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => rangeResponse(sampleBuf, url),
          };
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      };

      const controller = createAstroSplatStageController({
        canvas,
        getViewer: () => viewer,
        getDatasetContext: () => ({ objectId: 'cgm-488530', suite: 'TNG50-1' }),
        fetchFn,
        loadBackendModule: async () => splatWebGpuModule,
        gpu: null,
        gl: mockGl.gl,
        progressiveFractions: [0.25, 1.0],
        raf,
        cancelRaf,
      });

      // Start transitioning into splats (prefix fetch hangs in-flight)
      const pendingActivation = controller.setRenderMode({
        engineMode: 'astro-3dgs',
        radiativeTransfer: 'optically-thin',
      });

      // Yield microtasks until the prefix fetch is in flight
      for (let i = 0; i < 10 && !inFlightPrefixSignal; i++) {
        await Promise.resolve();
      }
      assert.ok(inFlightPrefixSignal, 'Prefix fetch must be in-flight before cancellation');
      assert.equal(inFlightPrefixSignal.aborted, false);

      // Immediately switch back to volume-raymarch
      const raymarchState = await controller.setRenderMode({
        engineMode: 'volume-raymarch',
        radiativeTransfer: 'optically-thin',
      });
      await pendingActivation;
      void releaseHangingPrefix;

      assert.equal(inFlightPrefixSignal.aborted, true, 'In-flight prefix fetch MUST be aborted on mode switch');
      assert.equal(raymarchState.engineMode, 'volume-raymarch');
      assert.equal(raymarchState.active, false);
      assert.equal(raymarchState.backend, 'none');
      assert.equal(raymarchState.splatCount, 0);
      assert.equal(raymarchState.status, 'idle');
      assert.equal(canvas.hidden, true);
      assert.equal(canvas.style.display, 'none');
      assert.equal(canvas.dataset.splatActive, 'false');
      assert.equal(activeRafHandles.size, 0, 'Zero RAF handles may remain after returning to raymarch');
      mockGl.assertZeroLeaks();

      // Part B: Full raymarch -> splats -> pending RAF -> raymarch cancels RAF cleanly
      const activeState = await controller.setRenderMode({
        engineMode: 'astro-3dgs',
        radiativeTransfer: 'beer-lambert',
      });
      assert.equal(activeState.active, true);
      assert.equal(activeState.status, 'ready');
      assert.equal(activeState.splatCount, 10);

      // Queue a RAF render via scheduleRender()
      controller.scheduleRender();
      assert.equal(activeRafHandles.size, 1, 'scheduleRender must queue exactly one RAF handle');

      // Switch back to raymarch before RAF fires -> must cancel the pending RAF handle
      await controller.setRenderMode({ engineMode: 'volume-raymarch' });
      assert.equal(activeRafHandles.size, 0, 'Pending RAF handle MUST be cancelled when returning to raymarch');

      // Calling scheduleRender/handleResize in raymarch mode must schedule zero new RAF handles
      controller.scheduleRender();
      controller.handleResize();
      assert.equal(activeRafHandles.size, 0, 'Inactive raymarch mode must never schedule RAF handles');

      // Part C: Repeated mode cycling + dispose leaves zero GPU or RAF leaks
      for (let cycle = 0; cycle < 3; cycle++) {
        await controller.setRenderMode({ engineMode: 'astro-3dgs' });
        controller.scheduleRender();
        await controller.setRenderMode({ engineMode: 'hybrid-volume-3dgs' });
        await controller.setRenderMode({ engineMode: 'volume-raymarch' });
      }
      controller.dispose();
      assert.equal(controller.isDisposed(), true);
      assert.equal(activeRafHandles.size, 0);
      mockGl.assertZeroLeaks();

      // Part D: Viewport3D window listener balance on destroy()
      const beforeCount = dom.getListenerCount('cgs:set-splat-render-mode');
      const vp = new Viewport3D();
      assert.equal(
        dom.getListenerCount('cgs:set-splat-render-mode'),
        beforeCount + 1,
        'Viewport3D must register cgs:set-splat-render-mode listener',
      );
      vp.dispose();
      assert.equal(
        dom.getListenerCount('cgs:set-splat-render-mode'),
        beforeCount,
        'Viewport3D.dispose() must remove cgs:set-splat-render-mode listener without leaking',
      );
    } finally {
      dom.restore();
    }
  });

  test('3. WebGPU unavailable, null adapter, requestDevice failure, or pipeline validation error automatically falls back to WebGL2 without throwing', async () => {
    const sampleBuf = buildSampleSplatBuffer(8);
    const viewer = createMockViewer();

    // Case A: WebGPU unavailable (gpu: null)
    {
      const mockGl = createMockWebGL2Context();
      const canvas = createMockCanvas();
      let fallbackMsg: string | null = null as string | null;
      const backend = await splatWebGpuModule.createAstroSplatBackend({
        canvas,
        gpu: null,
        gl: mockGl.gl,
        preferWebGPU: true,
        onFallback: (reason: string) => {
          fallbackMsg = reason;
        },
      });
      assert.equal(backend.backend, 'webgl2');
      assert.ok(fallbackMsg && fallbackMsg.length > 0, 'onFallback must report reason when WebGPU is absent');
      const decoded = backend.uploadProgressivePrefix(sampleBuf, 1.0);
      assert.equal(decoded.count, 8);
      backend.render({
        viewMatrix: viewer.camera.matrixWorldInverse.elements,
        projMatrix: viewer.camera.projectionMatrix.elements,
        viewport: [640, 480],
        focal: [576, 576],
      });
      assert.ok(mockGl.getDrawCalls() > 0);
      backend.dispose();
      mockGl.assertZeroLeaks();
    }

    // Case B: navigator.gpu present, but requestAdapter() returns null
    {
      const mockGl = createMockWebGL2Context();
      const canvas = createMockCanvas();
      const backend = await splatWebGpuModule.createAstroSplatBackend({
        canvas,
        gpu: { requestAdapter: async () => null },
        gl: mockGl.gl,
        preferWebGPU: true,
      });
      assert.equal(backend.backend, 'webgl2');
      assert.ok(backend.fallbackReason, 'fallbackReason must be set when adapter is null');
      backend.dispose();
      mockGl.assertZeroLeaks();
    }

    // Case C: adapter.requestDevice() rejects
    {
      const mockGl = createMockWebGL2Context();
      const canvas = createMockCanvas();
      const backend = await splatWebGpuModule.createAstroSplatBackend({
        canvas,
        gpu: {
          getPreferredCanvasFormat: () => 'bgra8unorm',
          requestAdapter: async () => ({
            requestDevice: async () => {
              throw new Error('GPUDevice request denied');
            },
          }),
        },
        gl: mockGl.gl,
        preferWebGPU: true,
      });
      assert.equal(backend.backend, 'webgl2');
      assert.match(String(backend.fallbackReason), /GPUDevice request denied/);
      backend.dispose();
      mockGl.assertZeroLeaks();
    }

    // Case D: WebGPU async shader/pipeline validation error via popErrorScope()
    // through full createAstroSplatStageController lifecycle
    {
      const mockGl = createMockWebGL2Context();
      const mockGpu = createMockWebGPUDevice({
        validationError: { message: 'WGSL shader module validation failed: invalid storage binding' },
      });
      const canvas = createMockCanvas();
      const fetchFn = async (url: string) => {
        if (url.includes('/api/splats/status')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ready: true,
              files: [{ filename: 'cgm_488530.cgs-splat', valid: true, splat_count: 8 }],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => rangeResponse(sampleBuf, url),
        };
      };

      const controller = createAstroSplatStageController({
        canvas,
        getViewer: () => viewer,
        getDatasetContext: () => ({ objectId: 'cgm-488530' }),
        fetchFn,
        loadBackendModule: async () => splatWebGpuModule,
        gpu: {
          getPreferredCanvasFormat: () => 'bgra8unorm',
          requestAdapter: async () => ({
            requestDevice: async () => mockGpu.device,
          }),
        },
        gl: mockGl.gl,
        progressiveFractions: [1.0],
      });

      // Must NOT throw; must transparently fall back to WebGL2 and render splats
      const state = await controller.setRenderMode({
        engineMode: 'astro-3dgs',
        radiativeTransfer: 'optically-thin',
      });
      assert.equal(state.backend, 'webgl2');
      assert.equal(state.status, 'ready');
      assert.equal(state.splatCount, 8);
      assert.match(String(state.fallbackReason), /validation failed/i);
      assert.equal(mockGpu.getErrorScopeDepth(), 0, 'WebGPU error scope must be popped cleanly');
      assert.equal(
        mockGpu.destroyedBuffers.size,
        mockGpu.createdBuffers.size,
        'Partial WebGPU buffers must be destroyed during validation fallback',
      );
      assert.ok(mockGl.getDrawCalls() > 0, 'WebGL2 fallback must render after validation failure');

      controller.dispose();
      mockGl.assertZeroLeaks();
    }
  });

  test('4. Switching active dataset / object ID invalidates stale pack selections and refuses cross-dataset splat packs', async () => {
    const multiPackCatalog = [
      { filename: 'tng50_488530.cgs-splat', valid: true, splat_count: 16 },
      { filename: 'fire2_m12i.cgs-splat', valid: true, splat_count: 24 },
      { filename: 'corrupt_pack.cgs-splat', valid: false, splat_count: 0 },
    ];

    // Direct unit checks on selectDatasetPack
    assert.equal(
      selectDatasetPack(multiPackCatalog, { objectId: 'cgm-488530', suite: 'TNG50-1' }),
      'tng50_488530.cgs-splat',
    );
    assert.equal(
      selectDatasetPack(multiPackCatalog, { objectId: 'm12i', suite: 'FIRE-2' }),
      'fire2_m12i.cgs-splat',
    );
    // Unmatched dataset MUST return null rather than picking another dataset's pack
    assert.equal(
      selectDatasetPack(multiPackCatalog, { objectId: 'cgm-999999', suite: 'EAGLE' }),
      null,
      'Must refuse cross-dataset splat packs when active dataset has no match',
    );
    // Even with a single valid pack on disk, a mismatched dataset context MUST be refused
    assert.equal(
      selectDatasetPack(
        [{ filename: 'tng50_488530.cgs-splat', valid: true, splat_count: 16 }],
        { objectId: 'cgm-342447', suite: 'FIRE-2' },
      ),
      null,
      'Single-pack directory must still refuse a mismatched dataset/object ID',
    );
    // Ambiguous tie across two packs sharing only the suite token must return null
    assert.equal(
      selectDatasetPack(
        [
          { filename: 'tng50_111111.cgs-splat', valid: true, splat_count: 10 },
          { filename: 'tng50_222222.cgs-splat', valid: true, splat_count: 10 },
        ],
        { objectId: 'cgm-333333', suite: 'TNG50-1' },
      ),
      null,
      'Ambiguous tie across packs must be refused',
    );

    // End-to-end controller test across dataset switches
    const mockGl = createMockWebGL2Context();
    const canvas = createMockCanvas();
    const viewer = createMockViewer();
    const bufA = buildSampleSplatBuffer(16);
    const bufB = buildSampleSplatBuffer(24);
    const requestedPacks: string[] = [];

    let currentDataset = { objectId: 'cgm-488530', suite: 'TNG50-1' };

    const fetchFn = async (url: string) => {
      if (url.includes('/api/splats/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ready: true, files: multiPackCatalog }),
        };
      }
      const parsed = new URL(url, 'http://localhost:8790');
      const pack = parsed.searchParams.get('pack') ?? '';
      requestedPacks.push(pack);
      if (pack === 'tng50_488530.cgs-splat') {
        return { ok: true, status: 200, arrayBuffer: async () => rangeResponse(bufA, url) };
      }
      if (pack === 'fire2_m12i.cgs-splat') {
        return { ok: true, status: 200, arrayBuffer: async () => rangeResponse(bufB, url) };
      }
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    };

    const controller = createAstroSplatStageController({
      canvas,
      getViewer: () => viewer,
      getDatasetContext: () => currentDataset,
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      gpu: null,
      gl: mockGl.gl,
      progressiveFractions: [1.0],
    });

    // Step 1: Dataset A loads tng50_488530.cgs-splat
    const stateA = await controller.setRenderMode({ engineMode: 'astro-3dgs' });
    assert.equal(stateA.pack, 'tng50_488530.cgs-splat');
    assert.equal(stateA.splatCount, 16);
    assert.equal(stateA.status, 'ready');
    assert.deepEqual(requestedPacks, ['tng50_488530.cgs-splat', 'tng50_488530.cgs-splat'], 'header + one slice');

    // Step 2: Switch active dataset to an unrelated object with no splat pack on disk.
    // Leaving splats (or re-mounting stage on object change) invalidates stale pack selection.
    await controller.setRenderMode({ engineMode: 'volume-raymarch' });
    currentDataset = { objectId: 'cgm-999999', suite: 'EAGLE' };
    requestedPacks.length = 0;

    const stateUnmatched = await controller.setRenderMode({ engineMode: 'astro-3dgs' });
    assert.equal(stateUnmatched.pack, null, 'Stale pack from previous dataset MUST be invalidated');
    assert.equal(stateUnmatched.status, 'empty');
    assert.equal(stateUnmatched.splatCount, 0);
    assert.deepEqual(
      requestedPacks,
      [],
      'Must never fetch a cross-dataset splat pack when active dataset has no matching pack',
    );

    // Step 3: Switch active dataset to Dataset B (FIRE-2 m12i) -> loads fire2_m12i.cgs-splat
    await controller.setRenderMode({ engineMode: 'volume-raymarch' });
    currentDataset = { objectId: 'm12i', suite: 'FIRE-2' };
    const stateB = await controller.setRenderMode({ engineMode: 'astro-3dgs' });
    assert.equal(stateB.pack, 'fire2_m12i.cgs-splat');
    assert.equal(stateB.splatCount, 24);
    assert.equal(stateB.status, 'ready');
    assert.deepEqual(requestedPacks, ['fire2_m12i.cgs-splat', 'fire2_m12i.cgs-splat'], 'header + one slice');

    controller.dispose();
    mockGl.assertZeroLeaks();
  });

  test('5. 1D spectroscopy client calls (/api/spectrum, /api/ray/cast, Voigt fitting) NEVER pass or depend on CGSSPLT1 splat buffers', async () => {
    const prevFetch = globalThis.fetch;
    const capturedRequests: Array<{ url: string; method: string; body: string }> = [];

    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? init.body : '';
      capturedRequests.push({ url, method, body });

      if (url.includes('/api/spectrum') || url.includes('/api/ray/cast')) {
        return new Response(
          JSON.stringify({
            spectra: [
              {
                ion: 'HI',
                wave_a: 1215.67,
                band: 'UV',
                velocity_kms: [-100, 0, 100],
                flux_intrinsic: [1.0, 0.35, 1.0],
                flux_lsf: [1.0, 0.42, 1.0],
                flux_noisy: [0.99, 0.41, 1.01],
                log_n: 14.2,
                ew_a: 0.18,
                tau_max: 1.05,
                b_eff: 22.0,
              },
            ],
            los_profile: [],
            total_ms: 4.2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ error: 'unexpected endpoint' }), { status: 404 });
    };

    try {
      globalThis.fetch = mockFetch as typeof fetch;

      const snapshot = store.get();
      const baseObj = snapshot.activeObject;
      const ray = snapshot.ray;
      const controls = snapshot.spectraControls;

      // 5A: Custom ray / hosted fallback -> POST /api/spectrum
      const hostedResult = await castSightlineRay({
        engineMode: 'hf-cloud',
        object: { ...baseObj, hdf5Path: undefined },
        ray,
        controls,
        customRay: true,
      });
      assert.ok(hostedResult.spectra.length > 0, '/api/spectrum must return 1D ion spectra');

      // 5B: Local HDF5 snapshot -> POST /api/ray/cast
      const localResult = await castSightlineRay({
        engineMode: 'rust-local',
        object: { ...baseObj, id: 'native-test-halo', hdf5Path: '/data/snap_099.hdf5' },
        ray,
        controls,
        customRay: true,
      });
      assert.ok(localResult.spectra.length > 0, '/api/ray/cast must return 1D ion spectra');

      // Verify outgoing HTTP requests strictly target native 1D spectroscopy endpoints
      // (trying /api/hosted/raycast first on hosted custom rays, then /api/spectrum fallback,
      // and /api/ray/cast for local HDF5) and NEVER reference CGSSPLT1 or splat rendering state.
      assert.equal(capturedRequests.length, 3);
      assert.match(capturedRequests[0].url, /\/api\/hosted\/raycast$/);
      assert.match(capturedRequests[1].url, /\/api\/spectrum$/);
      assert.match(capturedRequests[2].url, /\/api\/ray\/cast$/);

      const forbiddenTokens = [
        CGS_SPLAT_MAGIC,
        'cgs-splat',
        '/api/splats',
        'astro-3dgs',
        'hybrid-volume-3dgs',
        'splatBuffer',
        'splat_pack',
        'radiativeTransfer',
      ];

      for (const req of capturedRequests) {
        assert.doesNotMatch(req.url, /\/api\/splats/i, '1D spectroscopy must never hit /api/splats/*');
        for (const tok of forbiddenTokens) {
          assert.equal(
            req.body.includes(tok),
            false,
            `1D spectroscopy request to ${req.url} must NEVER include "${tok}"`,
          );
        }
        const parsed = JSON.parse(req.body) as Record<string, unknown>;
        assert.ok(parsed.ray && typeof parsed.ray === 'object', 'Must send native 3D ray geometry');
        assert.ok(
          parsed.synthesis && typeof parsed.synthesis === 'object',
          'Must send native 1D spectral synthesis parameters',
        );
      }
    } finally {
      globalThis.fetch = prevFetch;
    }

    // 5C: Static architectural boundary check across all 1D spectroscopy, sightline, and Voigt modules
    const spectroscopyBoundaryFiles = [
      '../ui/src/api/coreClient.ts',
      '../ui/src/api/client.ts',
      '../ui/src/components/VoigtLabModal.ts',
      '../portals/shared/js/spectra.js',
      '../portals/shared/js/fit.js',
      '../crates/cgs-server/src/routes_spectra.rs',
      '../crates/cgs-server/src/voigt_api.rs',
    ];

    const forbiddenBoundaryRefs = [
      /CGSSPLT1/,
      /\.cgs-splat\b/,
      /\/api\/splats\b/,
      /gaussianSplatRenderer/,
      /gaussianSplatWebGPU/,
      /astroSplatStageController/,
    ];

    for (const relPath of spectroscopyBoundaryFiles) {
      const content = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      for (const pattern of forbiddenBoundaryRefs) {
        assert.doesNotMatch(
          content,
          pattern,
          `1D spectroscopy / Voigt module ${relPath} must never depend on or reference ${pattern}`,
        );
      }
    }
  });
});
