import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { StatusBar, formatCompactGpuRenderer } from '../StatusBar';
import { parseTooltipPayload, tooltipSlots } from '../../lib/unifiedTooltip';
import { getDefaultSettings } from '../../state/settingsStore';

interface FakeNode {
  tagName: string;
  className: string;
  id: string;
  textContent: string;
  innerHTML: string;
  hidden: boolean;
  dataset: Record<string, string>;
  style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  attrs: Map<string, string>;
  children: FakeNode[];
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  hasAttribute: (k: string) => boolean;
  removeAttribute: (k: string) => void;
  appendChild: (child: FakeNode) => FakeNode;
  remove: () => void;
  addEventListener: () => void;
  removeEventListener: () => void;
  classList: {
    add: () => void;
    remove: () => void;
    toggle: () => void;
  };
  querySelector: (selector: string) => FakeNode | null;
  querySelectorAll: () => FakeNode[];
}

function createFakeNode(tagName = 'DIV'): FakeNode {
  const attrs = new Map<string, string>();
  const children: FakeNode[] = [];
  const slotMap = new Map<string, FakeNode>();

  const node: FakeNode = {
    tagName: tagName.toUpperCase(),
    className: '',
    id: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    dataset: {},
    style: Object.assign({} as Record<string, string>, {
      setProperty: () => {},
      removeProperty: () => {},
    }),
    attrs,
    children,
    setAttribute: (k, v) => {
      attrs.set(k, String(v));
    },
    getAttribute: (k) => attrs.get(k) ?? null,
    hasAttribute: (k) => attrs.has(k),
    removeAttribute: (k) => {
      attrs.delete(k);
    },
    appendChild: (child) => {
      children.push(child);
      return child;
    },
    remove: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    classList: {
      add: () => {},
      remove: () => {},
      toggle: () => {},
    },
    querySelector: (selector) => {
      if (!slotMap.has(selector)) {
        slotMap.set(selector, createFakeNode('SPAN'));
      }
      return slotMap.get(selector)!;
    },
    querySelectorAll: () => [],
  };

  return node;
}

function installFakeDom() {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;

  const headNodes: FakeNode[] = [];
  const rootEl = createFakeNode('HTML');
  const bodyEl = createFakeNode('BODY');
  const headEl = createFakeNode('HEAD');
  headEl.appendChild = (child: FakeNode) => {
    headNodes.push(child);
    return child;
  };

  const storageMap = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
    setItem: (k: string, v: string) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    clear: () => {
      storageMap.clear();
    },
    get length() {
      return storageMap.size;
    },
    key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
  };

  const fakeDoc = {
    documentElement: rootEl,
    body: bodyEl,
    head: headEl,
    getElementById: (id: string) => headNodes.find((n) => n.id === id) ?? null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag: string) => createFakeNode(tag),
  };

  const fakeWin = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    location: { search: '', hash: '', pathname: '/', origin: 'http://localhost', href: 'http://localhost/' },
    history: { replaceState: () => {} },
  };

  (globalThis as Record<string, unknown>).localStorage = fakeStorage;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;

  return {
    headNodes,
    restore: () => {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
      if (prevStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
      else (globalThis as Record<string, unknown>).localStorage = prevStorage;
    },
  };
}

function extractAttr(html: string, attrName: string): string | null {
  const re = new RegExp(`${attrName}="([^"]*)"`, 'i');
  const m = html.match(re);
  if (!m) return null;
  return m[1]
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

describe('Wave 102G: Compact StatusBar GPU Renderer Formatting & Tooltip', () => {
  it('compacts Apple M3 Pro ANGLE string cleanly to "Apple M3 Pro" (<= 22 chars)', () => {
    const raw = 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)';
    const compact = formatCompactGpuRenderer(raw);
    assert.equal(compact, 'Apple M3 Pro');
    assert.ok(compact.length <= 22);
  });

  it('compacts NVIDIA, AMD, Intel ANGLE and Mesa strings to <= 22 chars', () => {
    const cases: Array<[string, string]> = [
      [
        'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)',
        'GeForce RTX 4090',
      ],
      [
        'ANGLE (AMD, AMD Radeon RX 7900 XTX (0x0000744C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
        'Radeon RX 7900 XTX',
      ],
      [
        'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
        'Intel Iris Xe',
      ],
      ['Mesa Intel(R) UHD Graphics 620 (KBL GT2)', 'Intel UHD Graphics 620'],
      [
        'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
        'SwiftShader Device',
      ],
    ];

    for (const [raw, expected] of cases) {
      const compact = formatCompactGpuRenderer(raw);
      assert.equal(compact, expected, `Unexpected compact label for: ${raw}`);
      assert.ok(compact.length <= 22, `Expected <= 22 chars, got ${compact.length}: ${compact}`);
    }
  });

  it('hard-caps arbitrary 120-char GPU strings to <= 22 chars with Unicode ellipsis and falls back on empty input', () => {
    const longRaw =
      'SuperLongVendor HyperUltraMega Quantum Accelerator Series 99000 Extreme Edition Workstation Graphics Processing Unit Pro';
    assert.equal(longRaw.length, 120);

    const compact = formatCompactGpuRenderer(longRaw);
    assert.ok(compact.length <= 22, `Expected <= 22 chars, got ${compact.length}`);
    assert.ok(compact.endsWith('…'), `Expected Unicode ellipsis suffix, got: ${compact}`);

    const customCap = formatCompactGpuRenderer(longRaw, 14);
    assert.ok(customCap.length <= 14);
    assert.ok(customCap.endsWith('…'));

    assert.equal(formatCompactGpuRenderer(''), 'WebGL2');
    assert.equal(formatCompactGpuRenderer('   \t\n  '), 'WebGL2');
  });

  it('skips extended vendor names in ANGLE strings (ATI Technologies Inc., Intel Inc., NVIDIA Corporation, Google Inc., Mesa/X.org)', () => {
    const cases: Array<[string, string]> = [
      [
        'ANGLE (ATI Technologies Inc., AMD Radeon Pro 455 OpenGL Engine, OpenGL 4.1)',
        'Radeon Pro 455',
      ],
      [
        'ANGLE (Intel Inc., Intel(R) Iris(TM) Plus Graphics 640, OpenGL 4.1)',
        'Intel Iris Plus Graph…',
      ],
      [
        'ANGLE (NVIDIA Corporation, NVIDIA GeForce GTX 1080/PCIe/SSE2, OpenGL 4.5)',
        'GeForce GTX 1080',
      ],
      [
        'ANGLE (Google Inc. (Apple), ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)',
        'Apple M1 Pro',
      ],
      ['ANGLE (Mesa/X.org, llvmpipe (LLVM 15.0.7, 256 bits), OpenGL 4.5)', 'llvmpipe'],
    ];

    for (const [raw, expected] of cases) {
      const compact = formatCompactGpuRenderer(raw);
      assert.equal(compact, expected, `Unexpected compact label for: ${raw}`);
      assert.ok(compact.length <= 22, `Expected <= 22 chars, got ${compact.length}: ${compact}`);
    }
  });

  it('escapes HTML/XSS characters in both compact GPU label and hover tooltip attribute', () => {
    const env = installFakeDom();
    let statusBar: StatusBar | null = null;
    try {
      const xssRenderer = '<img src=x onerror="alert(1)"> & GPU';
      statusBar = new StatusBar();
      statusBar.setActiveWorkspace('cgm');
      statusBar.setTelemetry({ fps: 45, renderer: xssRenderer });

      const leftCtx = statusBar.el.querySelector('[data-slot="left-ctx"]') as unknown as FakeNode;
      const html = leftCtx.innerHTML;

      assert.ok(!html.includes('<img'), 'Raw HTML tag must not be injected into StatusBar DOM');
      assert.ok(html.includes('&lt;img'), 'Compact label must HTML-escape angle brackets');

      const gpuSpanMatch = html.match(/<span\b[^>]*data-slot="gpu-fps"[^>]*>/);
      assert.ok(gpuSpanMatch, 'Expected [data-slot="gpu-fps"] readout element');
      assert.equal(extractAttr(gpuSpanMatch[0], 'data-tip'), `${xssRenderer} — 45 fps`);
    } finally {
      statusBar?.destroy();
      env.restore();
    }
  });

  it('renders short GPU label in [data-slot="gpu-renderer-short"] while preserving full raw specs in hover tooltip', () => {
    const env = installFakeDom();
    let statusBar: StatusBar | null = null;
    try {
      const fullRenderer =
        'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)';
      statusBar = new StatusBar();
      statusBar.setActiveWorkspace('cgm');
      statusBar.setTelemetry({ fps: 60, renderer: fullRenderer });

      const leftCtx = statusBar.el.querySelector('[data-slot="left-ctx"]') as unknown as FakeNode;
      const html = leftCtx.innerHTML;

      // Short label is rendered in [data-slot="gpu-renderer-short"] with .sb-gpu-label
      const shortMatch = html.match(
        /<span class="sb-gpu-label" data-slot="gpu-renderer-short">([^<]+)<\/span>/,
      );
      assert.ok(shortMatch, 'Expected .sb-gpu-label[data-slot="gpu-renderer-short"] in StatusBar');
      assert.equal(shortMatch[1], 'Apple M3 Pro');

      // Full raw renderer string and FPS are preserved in tooltip attributes (zero raw title=)
      assert.ok(!/(?<![A-Za-z0-9_-])title\s*=/.test(html), 'Must not emit raw HTML title=');
      const gpuSpanMatch = html.match(/<span\b[^>]*data-slot="gpu-fps"[^>]*>/);
      assert.ok(gpuSpanMatch, 'Expected [data-slot="gpu-fps"] readout element');
      const gpuSpanTag = gpuSpanMatch[0];

      const tipBodyAttr = extractAttr(gpuSpanTag, 'data-tip');
      assert.equal(tipBodyAttr, `${fullRenderer} — 60 fps`);
      assert.equal(
        extractAttr(gpuSpanTag, 'data-tooltip'),
        null,
        'Must not set both data-tip and data-tooltip on the same element',
      );

      // Verify unifiedTooltip renders the full raw specs by default (tooltipShowDetails: false)
      const anchor = createFakeNode('SPAN');
      anchor.setAttribute('data-tip', tipBodyAttr!);
      anchor.setAttribute('data-tip-placement', 'top');
      const payload = parseTooltipPayload(anchor as unknown as Element);
      assert.ok(payload, 'parseTooltipPayload must produce a tooltip payload');
      assert.equal(payload.body, `${fullRenderer} — 60 fps`);
      assert.equal(payload.placement, 'top');

      const slots = tooltipSlots(payload, getDefaultSettings());
      assert.equal(
        slots.showBody,
        true,
        'Full GPU specs must be visible on hover even with default tooltipShowDetails: false',
      );

      // Verify compact CSS cap rule is injected
      const styleNode = env.headNodes.find((n) => n.id === 'cgs-statusbar-ux-styles');
      if (styleNode) {
        assert.match(styleNode.textContent, /\.status-bar \.sb-gpu-label/);
        assert.match(styleNode.textContent, /max-width:\s*148px/);
        assert.match(styleNode.textContent, /text-overflow:\s*ellipsis/);
      }
    } finally {
      statusBar?.destroy();
      env.restore();
    }
  });
});
