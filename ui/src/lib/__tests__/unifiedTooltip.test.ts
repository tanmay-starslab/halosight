import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { settingsStore } from '../../state/settings';
import {
  UnifiedTooltipController,
  parseTooltipPayload,
  promoteAncestorTitles,
  promoteNativeTitle,
} from '../unifiedTooltip';

class MockClassList {
  private set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class MockElement {
  readonly tagName: string;
  id = '';
  className = '';
  hidden = false;
  textContent = '';
  isConnected = true;
  parentElement: MockElement | null = null;
  children: MockElement[] = [];
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classList = new MockClassList();
  offsetWidth = 180;
  offsetHeight = 36;
  private attrs = new Map<string, string>();
  private rect = { left: 100, top: 80, right: 180, bottom: 110, width: 80, height: 30 };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  appendChild(child: MockElement): MockElement {
    child.parentElement = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  remove(): void {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    this.isConnected = false;
  }

  contains(other: unknown): boolean {
    let cur = other as MockElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement ?? null;
    }
    return false;
  }

  getBoundingClientRect() {
    return { ...this.rect };
  }

  matches(selector: string): boolean {
    if (selector === ':focus-visible') return true;
    const parts = selector.split(',').map((s) => s.trim());
    for (const part of parts) {
      const m = part.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (m && this.hasAttribute(m[1])) return true;
    }
    return false;
  }

  closest(selector: string): MockElement | null {
    let cur: MockElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const walk = (node: MockElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

class MockDocument {
  documentElement: MockElement;
  body: MockElement;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  constructor() {
    this.documentElement = new MockElement('html');
    this.body = new MockElement('body');
    this.documentElement.appendChild(this.body);
  }

  createElement(tagName: string): MockElement {
    return new MockElement(tagName);
  }

  querySelectorAll(selector: string): MockElement[] {
    return this.body.querySelectorAll(selector);
  }

  addEventListener(type: string, fn: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type: string, event: Record<string, unknown>): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn(event);
    }
  }
}

class MockWindow {
  innerWidth = 1280;
  innerHeight = 720;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  addEventListener(type: string, fn: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn(event);
    }
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('UnifiedTooltipController — single tooltip, zero native duplicates', () => {
  let prevDocument: unknown;
  let prevWindow: unknown;
  let mockDoc: MockDocument;
  let mockWin: MockWindow;
  let controller: UnifiedTooltipController;

  beforeEach(() => {
    prevDocument = (globalThis as Record<string, unknown>).document;
    prevWindow = (globalThis as Record<string, unknown>).window;
    mockDoc = new MockDocument();
    mockWin = new MockWindow();
    (globalThis as Record<string, unknown>).document = mockDoc;
    (globalThis as Record<string, unknown>).window = mockWin;
    settingsStore.update({
      tooltipsEnabled: true,
      tooltipDelayMs: 120,
      tooltipShowDetails: true,
      tooltipShowShortcuts: true,
      tooltipShowPhysics: false,
    });
    controller = new UnifiedTooltipController();
  });

  afterEach(() => {
    controller.dispose();
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).window = prevWindow;
  });

  it('strips native title from elements with both title and data-tooltip and renders exactly ONE tooltip', async () => {
    const btn = mockDoc.createElement('button');
    btn.setAttribute('title', 'Legacy native tooltip');
    btn.setAttribute('data-tooltip', 'Unified Custom Tooltip');
    mockDoc.body.appendChild(btn);

    controller.install();

    // Immediately stripped on init so browser can never show a native tooltip
    assert.equal(btn.hasAttribute('title'), false, 'native title must be removed on init');
    assert.equal(btn.getAttribute('data-cgs-title'), 'Legacy native tooltip');
    assert.equal(btn.getAttribute('aria-label'), 'Legacy native tooltip');

    // Hover the button
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    await wait(150);

    // Strictly ONE tooltip element in the entire document
    const tooltipNodes = mockDoc.querySelectorAll('[data-cgs-tooltip]');
    assert.equal(tooltipNodes.length, 1, 'exactly one unified tooltip node must exist');
    assert.equal(tooltipNodes[0].getAttribute('role'), 'tooltip');
    assert.equal(tooltipNodes[0].getAttribute('aria-hidden'), 'false');
    assert.equal(controller.isVisible(), true);

    // Custom data-tooltip wins cleanly over legacy title (no duplicate text)
    const payload = parseTooltipPayload(btn as unknown as Element);
    assert.equal(payload?.title, 'Unified Custom Tooltip');
    assert.equal(btn.hasAttribute('title'), false);
  });

  it('promotes elements with only native title to data-cgs-title while preserving aria-label', async () => {
    const btnNoAria = mockDoc.createElement('button');
    btnNoAria.setAttribute('title', 'Reset 3D Camera (R)');
    mockDoc.body.appendChild(btnNoAria);

    const btnWithAria = mockDoc.createElement('button');
    btnWithAria.setAttribute('title', 'Toggle Grid Overlay');
    btnWithAria.setAttribute('aria-label', 'Existing Screen Reader Label');
    mockDoc.body.appendChild(btnWithAria);

    controller.install();

    assert.equal(btnNoAria.hasAttribute('title'), false);
    assert.equal(btnNoAria.getAttribute('data-cgs-title'), 'Reset 3D Camera (R)');
    assert.equal(btnNoAria.getAttribute('aria-label'), 'Reset 3D Camera (R)');

    assert.equal(btnWithAria.hasAttribute('title'), false);
    assert.equal(btnWithAria.getAttribute('data-cgs-title'), 'Toggle Grid Overlay');
    assert.equal(btnWithAria.getAttribute('aria-label'), 'Existing Screen Reader Label');

    mockDoc.dispatch('pointerover', { target: btnNoAria, pointerType: 'mouse' });
    await wait(150);

    assert.equal(controller.isVisible(), true);
    const tipEl = controller.getTooltipElement() as unknown as MockElement;
    assert.equal(tipEl.getAttribute('aria-hidden'), 'false');
    assert.equal(btnNoAria.getAttribute('aria-describedby'), tipEl.id);
  });

  it('strips ancestor native title on hover so ancestor OS tooltip never pops up behind child custom tooltip', () => {
    const parent = mockDoc.createElement('div');
    const child = mockDoc.createElement('button');
    child.setAttribute('data-tooltip', 'Child Control');
    parent.appendChild(child);
    mockDoc.body.appendChild(parent);

    controller.install();

    // Simulate a late programmatic parent.title = '...' mutation before hover
    parent.setAttribute('title', 'Parent Native Title');
    assert.equal(parent.hasAttribute('title'), true);

    mockDoc.dispatch('pointerover', { target: child, pointerType: 'mouse' });
    assert.equal(parent.hasAttribute('title'), false, 'ancestor native title must be stripped on child hover');
    assert.equal(parent.getAttribute('data-cgs-title'), 'Parent Native Title');
  });

  it('cleanly hides tooltip on Escape and pointerout', async () => {
    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tip-title', 'Export CSV');
    mockDoc.body.appendChild(btn);

    controller.install();

    // Show via hover, then dismiss with Escape
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    await wait(150);
    assert.equal(controller.isVisible(), true);

    mockDoc.dispatch('keydown', { key: 'Escape' });
    assert.equal(controller.isVisible(), false);
    assert.equal(btn.getAttribute('aria-describedby'), null);

    // Show again via hover, then dismiss with pointerout
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    await wait(150);
    assert.equal(controller.isVisible(), true);

    mockDoc.dispatch('pointerout', { target: btn, relatedTarget: mockDoc.body });
    assert.equal(controller.isVisible(), false);
  });

  it('deduplicates stale tooltip nodes and ignores script/iframe tags during promotion', () => {
    const stale = mockDoc.createElement('div');
    stale.setAttribute('data-cgs-tooltip', '');
    mockDoc.body.appendChild(stale);

    const iframe = mockDoc.createElement('iframe');
    iframe.setAttribute('title', 'Unified 3D Stage');
    mockDoc.body.appendChild(iframe);

    controller.install();
    controller.install(); // idempotent

    assert.equal(mockDoc.querySelectorAll('[data-cgs-tooltip]').length, 1);
    assert.equal(iframe.getAttribute('title'), 'Unified 3D Stage', 'iframe title must remain intact');

    // Direct helper checks
    const span = mockDoc.createElement('span');
    span.setAttribute('title', 'Direct helper');
    promoteNativeTitle(span as unknown as Element);
    assert.equal(span.hasAttribute('title'), false);
    assert.equal(span.getAttribute('data-cgs-title'), 'Direct helper');

    const outer = mockDoc.createElement('section');
    outer.setAttribute('title', 'Outer');
    outer.appendChild(span);
    promoteAncestorTitles(span as unknown as Element);
    assert.equal(outer.hasAttribute('title'), false);
  });
});
