import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { getDefaultSettings, settingsStore } from '../../state/settings';
import {
  applyStandaloneTooltipSettings,
  standaloneTooltipSettings,
} from '../standaloneTooltipSettings';
import {
  UnifiedTooltipController,
  anchorPopupOpen,
  coversClearPopover,
  menuOpenElsewhere,
  parseTooltipPayload,
  promoteAncestorTitles,
  promoteNativeTitle,
  syncTooltipAriaLabel,
  tooltipSlots,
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
  private _textContent = '';
  private _innerHTML = '';
  isConnected = true;

  get textContent(): string {
    return this._textContent;
  }

  set textContent(val: string) {
    this._textContent = String(val ?? '');
    this._innerHTML = this._textContent;
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(val: string) {
    this._innerHTML = String(val ?? '');
    this._textContent = this._innerHTML
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  }
  parentElement: MockElement | null = null;
  children: MockElement[] = [];
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classList = new MockClassList();
  offsetWidth = 180;
  offsetHeight = 36;
  disabled = false;
  private attrs = new Map<string, string>();
  private rect = { left: 100, top: 80, right: 180, bottom: 110, width: 80, height: 30 };

  setRect(next: Partial<{ left: number; top: number; right: number; bottom: number; width: number; height: number }>): void {
    const width = next.width ?? this.rect.width;
    const height = next.height ?? this.rect.height;
    const left = next.left ?? this.rect.left;
    const top = next.top ?? this.rect.top;
    this.rect = {
      left,
      top,
      width,
      height,
      right: next.right ?? left + width,
      bottom: next.bottom ?? top + height,
    };
  }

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
      const attrMatch = part.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (attrMatch && this.hasAttribute(attrMatch[1])) return true;
      const idMatch = part.match(/^#([a-zA-Z0-9_-]+)$/);
      if (idMatch && this.id === idMatch[1]) return true;
      if (/^[a-zA-Z]+$/.test(part) && this.tagName === part.toUpperCase()) return true;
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
  referrer = '';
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
  computedZoom = '1';
  location?: Record<string, unknown>;
  parent?: unknown;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  getComputedStyle(): { zoom: string } {
    return { zoom: this.computedZoom };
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

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn(event);
    }
  }
}

class MockMutationObserver {
  static instances: MockMutationObserver[] = [];
  private cb: (records: unknown[]) => void;
  disconnected = false;
  lastOptions: Record<string, unknown> | null = null;

  constructor(cb: (records: unknown[]) => void) {
    this.cb = cb;
    MockMutationObserver.instances.push(this);
  }

  observe(_target?: unknown, options?: Record<string, unknown>): void {
    this.disconnected = false;
    this.lastOptions = options ?? null;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  emit(records: unknown[]): void {
    if (!this.disconnected) {
      this.cb(records);
    }
  }
}

describe('UnifiedTooltipController — single tooltip, zero native duplicates', () => {
  let prevDocument: unknown;
  let prevWindow: unknown;
  let prevMutationObserver: unknown;
  let mockDoc: MockDocument;
  let mockWin: MockWindow;
  let controller: UnifiedTooltipController;

  beforeEach(() => {
    prevDocument = (globalThis as Record<string, unknown>).document;
    prevWindow = (globalThis as Record<string, unknown>).window;
    prevMutationObserver = (globalThis as Record<string, unknown>).MutationObserver;
    MockMutationObserver.instances = [];
    mockDoc = new MockDocument();
    mockWin = new MockWindow();
    (globalThis as Record<string, unknown>).document = mockDoc;
    (globalThis as Record<string, unknown>).window = mockWin;
    (globalThis as Record<string, unknown>).MutationObserver = MockMutationObserver;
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
    (globalThis as Record<string, unknown>).MutationObserver = prevMutationObserver;
  });

  it('shows no tooltip over an open menu, except on items inside that menu', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const trigger = mockDoc.createElement('button');
    trigger.setAttribute('data-tip-title', 'View Menu');
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    const menu = mockDoc.createElement('div');
    menu.setAttribute('role', 'menu');
    const item = mockDoc.createElement('button');
    item.setAttribute('data-tooltip', 'Atlas Sidebar');
    menu.appendChild(item);
    const other = mockDoc.createElement('button');
    other.setAttribute('data-tooltip', '2D Maps');
    mockDoc.body.appendChild(trigger);
    mockDoc.body.appendChild(menu);
    mockDoc.body.appendChild(other);
    controller.install();

    mockDoc.dispatch('pointerover', { target: other, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true, 'closed menu: tooltips behave normally');
    mockDoc.dispatch('pointerout', { target: other, relatedTarget: null, pointerType: 'mouse' });
    t.mock.timers.tick(400);

    trigger.setAttribute('aria-expanded', 'true');
    assert.equal(menuOpenElsewhere(other as unknown as Element), true);
    assert.equal(menuOpenElsewhere(item as unknown as Element), false);
    mockDoc.dispatch('pointerover', { target: other, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), false, 'open menu: no second popup on other controls');
    mockDoc.dispatch('pointerover', { target: item, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true, 'items inside the open menu keep their tooltip');

    // an opener left expanded inside a hidden pane renders no boxes and must not silence tooltips
    (trigger as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
    assert.equal(menuOpenElsewhere(other as unknown as Element), false);
  });

  it('shows no tooltip from another control over a data-tip-clear popover', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pop = mockDoc.createElement('div');
    pop.setAttribute('data-tip-clear', '');
    pop.setRect({ left: -10000, top: -10000, width: 20000, height: 20000 });
    const own = mockDoc.createElement('button');
    own.setAttribute('data-tooltip', 'Opens in your browser');
    pop.appendChild(own);
    const search = mockDoc.createElement('button');
    search.setAttribute('data-tooltip', 'Search');
    mockDoc.body.appendChild(pop);
    mockDoc.body.appendChild(search);
    controller.install();

    mockDoc.dispatch('pointerover', { target: search, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), false, 'the search tooltip would cover the popover');
    mockDoc.dispatch('pointerover', { target: own, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true, "the popover's own buttons keep their tooltips");
    mockDoc.dispatch('pointerout', { target: own, relatedTarget: null, pointerType: 'mouse' });
    t.mock.timers.tick(400);
    pop.setRect({ left: 50000, top: 50000, width: 10, height: 10 });
    mockDoc.dispatch('pointerover', { target: search, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true, 'clear of the popover it shows as usual');
  });

  it('strips native title from elements with both title and data-tooltip and renders exactly ONE tooltip', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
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
    t.mock.timers.tick(120);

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

  it('promotes elements with only native title to data-cgs-title while preserving aria-label', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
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
    t.mock.timers.tick(120);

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

  it('cleanly hides tooltip on Escape and pointerout', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tip-title', 'Export CSV');
    mockDoc.body.appendChild(btn);

    controller.install();

    // Show via hover, then dismiss with Escape
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);

    mockDoc.dispatch('keydown', { key: 'Escape' });
    assert.equal(controller.isVisible(), false);
    assert.equal(btn.getAttribute('aria-describedby'), null);

    // Show again via hover, then dismiss with pointerout
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);

    mockDoc.dispatch('pointerout', { target: btn, relatedTarget: mockDoc.body });
    t.mock.timers.tick(180);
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

  it('preserves and restores pre-existing aria-describedby across show->hide and cancelled delay', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tip-title', 'Zoom to Fit');
    btn.setAttribute('aria-describedby', 'existing-help-id');
    mockDoc.body.appendChild(btn);

    controller.install();
    const tipEl = controller.getTooltipElement() as unknown as MockElement;

    // 1. Hover then cancel before delay expires: pre-existing aria-describedby must NOT be wiped
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    mockDoc.dispatch('pointerout', { target: btn, relatedTarget: mockDoc.body });
    assert.equal(controller.isVisible(), false);
    assert.equal(
      btn.getAttribute('aria-describedby'),
      'existing-help-id',
      'pre-existing aria-describedby must survive cancel-before-delay',
    );

    // 2. Hover and let delay expire: tooltip ID appended alongside existing token
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);
    assert.equal(btn.getAttribute('aria-describedby'), `existing-help-id ${tipEl.id}`);

    // 3. Hide: original aria-describedby restored cleanly
    mockDoc.dispatch('keydown', { key: 'Escape' });
    assert.equal(controller.isVisible(), false);
    assert.equal(btn.getAttribute('aria-describedby'), 'existing-help-id');
  });

  it('preserves WCAG 2.5.3 visible button text and keeps synthesized aria-label in sync on dynamic title updates', () => {
    const textBtn = mockDoc.createElement('button');
    textBtn.textContent = 'Full Screen';
    textBtn.setAttribute('title', 'Toggle Full Screen (F)');
    mockDoc.body.appendChild(textBtn);

    const iconBtn = mockDoc.createElement('button');
    iconBtn.textContent = '   ';
    iconBtn.setAttribute('title', 'Enter Full Screen');
    mockDoc.body.appendChild(iconBtn);

    const authoredBtn = mockDoc.createElement('button');
    authoredBtn.setAttribute('aria-label', 'Author Custom Label');
    authoredBtn.setAttribute('title', 'Initial Hint');
    mockDoc.body.appendChild(authoredBtn);

    controller.install();

    // Visible-text button: must NOT get aria-label synthesized
    assert.equal(textBtn.getAttribute('data-cgs-title'), 'Toggle Full Screen (F)');
    assert.equal(textBtn.hasAttribute('aria-label'), false);
    assert.equal(textBtn.hasAttribute('data-cgs-auto-aria-label'), false);

    // Icon-only button: gets synthesized aria-label tagged with data-cgs-auto-aria-label="1"
    assert.equal(iconBtn.getAttribute('aria-label'), 'Enter Full Screen');
    assert.equal(iconBtn.getAttribute('data-cgs-auto-aria-label'), '1');

    // Dynamic update on icon-only button updates synthesized aria-label
    iconBtn.setAttribute('title', 'Exit Full Screen');
    promoteNativeTitle(iconBtn as unknown as Element);
    assert.equal(iconBtn.getAttribute('data-cgs-title'), 'Exit Full Screen');
    assert.equal(iconBtn.getAttribute('aria-label'), 'Exit Full Screen');
    assert.equal(iconBtn.getAttribute('data-cgs-auto-aria-label'), '1');

    // Clearing title on icon-only button removes synthesized aria-label and marker
    iconBtn.setAttribute('title', '');
    promoteNativeTitle(iconBtn as unknown as Element);
    assert.equal(iconBtn.hasAttribute('data-cgs-title'), false);
    assert.equal(iconBtn.hasAttribute('aria-label'), false);
    assert.equal(iconBtn.hasAttribute('data-cgs-auto-aria-label'), false);

    // Authored aria-label is never overwritten or removed on update or clear
    authoredBtn.setAttribute('title', 'Updated Hint');
    promoteNativeTitle(authoredBtn as unknown as Element);
    assert.equal(authoredBtn.getAttribute('aria-label'), 'Author Custom Label');
    authoredBtn.setAttribute('title', '');
    promoteNativeTitle(authoredBtn as unknown as Element);
    assert.equal(authoredBtn.getAttribute('aria-label'), 'Author Custom Label');
  });

  it('names text-less data-tooltip controls like a native title did, never overriding text or authored labels', () => {
    const iconBtn = mockDoc.createElement('button');
    iconBtn.setAttribute('data-tooltip', 'Close (Esc)');
    const textBtn = mockDoc.createElement('button');
    textBtn.textContent = 'Run';
    textBtn.setAttribute('data-tooltip', 'Run the fit');
    const authoredBtn = mockDoc.createElement('button');
    authoredBtn.setAttribute('aria-label', 'Author Label');
    authoredBtn.setAttribute('data-tooltip', 'Hint');
    for (const el of [iconBtn, textBtn, authoredBtn]) syncTooltipAriaLabel(el as unknown as Element);

    assert.equal(iconBtn.getAttribute('aria-label'), 'Close (Esc)');
    assert.equal(iconBtn.getAttribute('data-cgs-auto-aria-label'), '1');
    assert.equal(textBtn.hasAttribute('aria-label'), false);
    assert.equal(authoredBtn.getAttribute('aria-label'), 'Author Label');

    // dynamic update keeps the synthesized name in step; text appearing later drops it
    iconBtn.setAttribute('data-tooltip', 'Pause');
    syncTooltipAriaLabel(iconBtn as unknown as Element);
    assert.equal(iconBtn.getAttribute('aria-label'), 'Pause');
    iconBtn.textContent = 'Pause';
    syncTooltipAriaLabel(iconBtn as unknown as Element);
    assert.equal(iconBtn.hasAttribute('aria-label'), false);
    assert.equal(iconBtn.hasAttribute('data-cgs-auto-aria-label'), false);

    // removing the tooltip drops the synthesized name instead of leaving it stale
    const toggle = mockDoc.createElement('button');
    toggle.setAttribute('data-tooltip', 'Mute');
    syncTooltipAriaLabel(toggle as unknown as Element);
    toggle.removeAttribute('data-tooltip');
    syncTooltipAriaLabel(toggle as unknown as Element);
    assert.equal(toggle.hasAttribute('aria-label'), false);

    // a control inside a <label> keeps the label as its name
    const label = mockDoc.createElement('label');
    const input = mockDoc.createElement('input');
    input.setAttribute('data-tooltip', 'Redshift range');
    label.appendChild(input);
    syncTooltipAriaLabel(input as unknown as Element);
    assert.equal(input.hasAttribute('aria-label'), false);
  });

  it('never reads the text or labels of an element that has no tooltip', () => {
    // a list of 672 sightlines adds this many such rows at once
    const row = mockDoc.createElement('div');
    const looked: string[] = [];
    for (const name of ['textContent', 'labels', 'closest']) {
      Object.defineProperty(row, name, { configurable: true, get: () => (looked.push(name), undefined) });
    }
    syncTooltipAriaLabel(row as unknown as Element);
    row.setAttribute('data-tooltip', '  ');
    syncTooltipAriaLabel(row as unknown as Element);
    assert.deepEqual(looked, []);
    assert.equal(row.hasAttribute('aria-label'), false);
  });

  it('re-renders the visible tooltip and aria-label on a dynamic data-tooltip mutation', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tooltip', 'Play');
    mockDoc.body.appendChild(btn);
    controller.install();
    assert.equal(btn.getAttribute('aria-label'), 'Play', 'install names existing icon-only anchors');
    const observer = MockMutationObserver.instances[0];
    const titleSlot = (controller.getTooltipElement() as unknown as MockElement).children[0].children[0];

    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(titleSlot.textContent, 'Play');
    btn.setAttribute('data-tooltip', 'Pause');
    observer.emit([{ type: 'attributes', attributeName: 'data-tooltip', target: btn }]);
    assert.equal(titleSlot.textContent, 'Pause');
    assert.equal(btn.getAttribute('aria-label'), 'Pause');
  });

  it('shows tooltip on focusin and hides/restores aria-describedby on focusout', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tip-title', 'Keyboard Control');
    btn.setAttribute('aria-describedby', 'kbd-hint');
    mockDoc.body.appendChild(btn);

    controller.install();
    const tipEl = controller.getTooltipElement() as unknown as MockElement;

    mockDoc.dispatch('focusin', { target: btn });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);
    assert.equal(btn.getAttribute('aria-describedby'), `kbd-hint ${tipEl.id}`);

    mockDoc.dispatch('focusout', { target: btn, relatedTarget: mockDoc.body });
    assert.equal(controller.isVisible(), false);
    assert.equal(btn.getAttribute('aria-describedby'), 'kbd-hint');
  });

  it('updates visible tooltip on dynamic title mutation and ignores self-removal record', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const btn = mockDoc.createElement('button');
    btn.setAttribute('title', 'Play Animation');
    mockDoc.body.appendChild(btn);

    controller.install();
    assert.equal(MockMutationObserver.instances.length, 1);
    const observer = MockMutationObserver.instances[0];
    const tipEl = controller.getTooltipElement() as unknown as MockElement;
    const titleSlot = tipEl.children[0].children[0];

    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);
    assert.equal(titleSlot.textContent, 'Play Animation');

    // Spy on getBoundingClientRect to verify self-removal does not cause redundant reflow/render
    let measureCount = 0;
    const origRect = btn.getBoundingClientRect.bind(btn);
    btn.getBoundingClientRect = () => {
      measureCount++;
      return origRect();
    };

    // Simulate dynamic `.title = 'Pause Animation'` mutation followed by self-triggered removal record
    btn.setAttribute('title', 'Pause Animation');
    observer.emit([{ type: 'attributes', attributeName: 'title', target: btn }]);
    assert.equal(btn.hasAttribute('title'), false);
    assert.equal(titleSlot.textContent, 'Pause Animation');
    assert.equal(btn.getAttribute('aria-label'), 'Pause Animation');
    assert.equal(measureCount, 1);

    // Self-triggered record after removeAttribute('title') must be ignored (no second reflow)
    observer.emit([{ type: 'attributes', attributeName: 'title', target: btn }]);
    assert.equal(measureCount, 1, 'self-triggered title removal must not cause a second render/reflow');

    // Clearing `.title = ''` hides the tooltip and removes auto aria-label
    btn.setAttribute('title', '');
    observer.emit([{ type: 'attributes', attributeName: 'title', target: btn }]);
    assert.equal(controller.isVisible(), false);
    assert.equal(btn.hasAttribute('aria-label'), false);
  });

  it('switches cleanly between anchors while preserving each anchor aria-describedby', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const btnA = mockDoc.createElement('button');
    btnA.setAttribute('data-tip-title', 'Anchor A');
    btnA.setAttribute('aria-describedby', 'desc-a');
    mockDoc.body.appendChild(btnA);

    const btnB = mockDoc.createElement('button');
    btnB.setAttribute('data-tip-title', 'Anchor B');
    btnB.setAttribute('aria-describedby', 'desc-b');
    mockDoc.body.appendChild(btnB);

    controller.install();
    const tipEl = controller.getTooltipElement() as unknown as MockElement;
    const titleSlot = tipEl.children[0].children[0];

    // Show on A
    mockDoc.dispatch('pointerover', { target: btnA, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);
    assert.equal(titleSlot.textContent, 'Anchor A');
    assert.equal(btnA.getAttribute('aria-describedby'), `desc-a ${tipEl.id}`);
    assert.equal(btnB.getAttribute('aria-describedby'), 'desc-b');

    // Move directly to B while visible
    mockDoc.dispatch('pointerover', { target: btnB, pointerType: 'mouse' });
    assert.equal(controller.isVisible(), true);
    assert.equal(titleSlot.textContent, 'Anchor B');
    assert.equal(btnA.getAttribute('aria-describedby'), 'desc-a', 'Anchor A aria-describedby must be restored');
    assert.equal(btnB.getAttribute('aria-describedby'), `desc-b ${tipEl.id}`);

    // Leave B
    mockDoc.dispatch('pointerout', { target: btnB, relatedTarget: mockDoc.body });
    t.mock.timers.tick(180);
    assert.equal(controller.isVisible(), false);
    assert.equal(btnB.getAttribute('aria-describedby'), 'desc-b', 'Anchor B aria-describedby must be restored');
  });

  it('satisfies WCAG 1.4.13 (Hoverable): stays visible when pointer moves onto tooltip card and hides after leaving', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tip-title', 'Hoverable Tooltip');
    mockDoc.body.appendChild(btn);

    controller.install();
    const tipEl = controller.getTooltipElement() as unknown as MockElement;
    const titleSlot = tipEl.children[0].children[0];

    // Show tooltip by hovering anchor
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);

    // Leave anchor into gap (grace timer starts, tooltip remains visible during grace window)
    mockDoc.dispatch('pointerout', { target: btn, relatedTarget: mockDoc.body });
    assert.equal(controller.isVisible(), true);

    // Pointer arrives on tooltip card before grace window expires -> cancels hide
    t.mock.timers.tick(50);
    mockDoc.dispatch('pointerover', { target: titleSlot, pointerType: 'mouse' });
    t.mock.timers.tick(180);
    assert.equal(controller.isVisible(), true, 'tooltip must remain visible while hovered');

    // Leaving tooltip card hides after grace window
    mockDoc.dispatch('pointerout', { target: titleSlot, relatedTarget: mockDoc.body });
    t.mock.timers.tick(180);
    assert.equal(controller.isVisible(), false, 'tooltip must hide after pointer leaves tooltip card');
  });

  it('renders math typography via XSS-safe formatMathHtml() with cgs-math class across tooltip slots', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    settingsStore.update({ tooltipShowPhysics: true });
    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tip-title', 'Goodness of Fit chi^2 & F_CR');
    btn.setAttribute('data-tip', 'Neutral fraction x_HI with <img src=x onerror=alert(1)>');
    btn.setAttribute('data-tip-physics', 'W_r [mÅ] | log N_AOD [cm^-2]');
    mockDoc.body.appendChild(btn);

    controller.install();
    const tipEl = controller.getTooltipElement() as unknown as MockElement;
    const titleSlot = tipEl.children[0].children[0];
    const bodySlot = tipEl.children[1];
    const physicsSlot = tipEl.children[2];

    assert.equal(titleSlot.classList.contains('cgs-math'), true);
    assert.equal(bodySlot.classList.contains('cgs-math'), true);
    assert.equal(physicsSlot.classList.contains('cgs-math'), true);

    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);

    // Real mathematical typography rendered in HTML
    assert.ok(titleSlot.innerHTML.includes('<var class="cgs-var">χ</var><sup>2</sup>'), `expected chi^2 markup, got ${titleSlot.innerHTML}`);
    assert.ok(titleSlot.innerHTML.includes('<var class="cgs-var">F</var><sub>CR</sub>'), `expected F_CR markup, got ${titleSlot.innerHTML}`);
    assert.ok(bodySlot.innerHTML.includes('<var class="cgs-var">x</var><sub>HI</sub>'), `expected x_HI markup, got ${bodySlot.innerHTML}`);
    assert.ok(physicsSlot.innerHTML.includes('<var class="cgs-var">W</var><sub>r</sub>'), `expected W_r markup, got ${physicsSlot.innerHTML}`);
    assert.ok(physicsSlot.innerHTML.includes('<var class="cgs-var">N</var><sub>AOD</sub>'), `expected N_AOD markup, got ${physicsSlot.innerHTML}`);

    // XSS payload must be escaped, never injected as raw HTML
    assert.equal(bodySlot.innerHTML.includes('<img'), false);
    assert.ok(bodySlot.innerHTML.includes('&lt;img'));
  });

  it('reflects dynamic setAttribute("data-tip", ...) updates even when static data-tip-title is present', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tip-title', 'Copy LaTeX Kinematics Table');
    btn.setAttribute('data-tip', 'Copy 12-ion LaTeX kinematics table');
    mockDoc.body.appendChild(btn);

    controller.install();
    const tipEl = controller.getTooltipElement() as unknown as MockElement;
    const bodySlot = tipEl.children[1];

    btn.setAttribute('data-tip', 'Copy 16-ion LaTeX kinematics table');
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);
    assert.equal(bodySlot.textContent, 'Copy 16-ion LaTeX kinematics table');
  });

  it('migrates native title to data-tooltip on init and capture-phase pointerenter, while preserving iframe title', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const btn = mockDoc.createElement('button');
    btn.setAttribute('title', 'Bookmark to Saved');
    mockDoc.body.appendChild(btn);

    const frame = mockDoc.createElement('iframe');
    frame.setAttribute('title', 'HaloSight Unified 3D Renderer');
    mockDoc.body.appendChild(frame);

    controller.install();

    assert.equal(btn.hasAttribute('title'), false, 'button native title must be removed');
    assert.equal(btn.getAttribute('data-tooltip'), 'Bookmark to Saved', 'title must migrate into data-tooltip');
    assert.equal(frame.getAttribute('title'), 'HaloSight Unified 3D Renderer', 'iframe title must remain untouched');

    // Late-injected element mutated right before hover is stripped by capture-phase pointerenter
    const lateBtn = mockDoc.createElement('button');
    lateBtn.setAttribute('title', 'Late Injected Action');
    mockDoc.body.appendChild(lateBtn);
    mockDoc.dispatch('pointerenter', { target: lateBtn, pointerType: 'mouse' });

    assert.equal(lateBtn.hasAttribute('title'), false, 'capture-phase pointerenter must strip late native title');
    assert.equal(lateBtn.getAttribute('data-tooltip'), 'Late Injected Action');

    mockDoc.dispatch('pointerover', { target: lateBtn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);
    assert.equal(mockDoc.querySelectorAll('[data-cgs-tooltip]').length, 1, 'strictly one tooltip node must exist');

    // Escape dismisses cleanly
    mockDoc.dispatch('keydown', { key: 'Escape' });
    assert.equal(controller.isVisible(), false, 'Escape must dismiss active tooltip');
  });

  it('normalizes dynamically added DOM subtrees with native title via MutationObserver without leaving title behind', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    controller.install();

    const wrapper = mockDoc.createElement('div');
    const dynamicBtn = mockDoc.createElement('button');
    dynamicBtn.setAttribute('title', 'Dynamic Toolbar Control');
    wrapper.appendChild(dynamicBtn);
    mockDoc.body.appendChild(wrapper);

    const observer = MockMutationObserver.instances[MockMutationObserver.instances.length - 1];
    assert.ok(observer, 'MutationObserver must be installed');
    observer.emit([{ type: 'childList', addedNodes: [wrapper] }]);

    assert.equal(dynamicBtn.hasAttribute('title'), false, 'dynamically added title must be stripped');
    assert.equal(dynamicBtn.getAttribute('data-tooltip'), 'Dynamic Toolbar Control');

    // Focus-visible also shows strictly one tooltip and Escape dismisses it
    mockDoc.dispatch('focusin', { target: dynamicBtn });
    t.mock.timers.tick(220);
    assert.equal(controller.isVisible(), true);
    assert.equal(mockDoc.querySelectorAll('[data-cgs-tooltip]').length, 1);

    mockDoc.dispatch('keydown', { key: 'Escape' });
    assert.equal(controller.isVisible(), false);
  });

  it('produces STRICTLY 1 visible tooltip when hovering an element with BOTH data-tooltip and data-tip-title/data-tip', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    settingsStore.update({ tooltipShowDetails: true, tooltipDelayMs: 120 });
    controller.install();

    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tooltip', 'Short');
    btn.setAttribute('data-tip-title', '3D Render Studio');
    btn.setAttribute('data-tip', 'Focus interactive 3D volume ray-marching and camera presets.');
    mockDoc.body.appendChild(btn);

    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);

    const tooltipNodes = mockDoc.querySelectorAll('[data-cgs-tooltip]');
    assert.equal(tooltipNodes.length, 1, 'strictly ONE tooltip element must exist in the entire DOM');
    const card = tooltipNodes[0];
    assert.equal(card.classList.contains('visible'), true, 'singleton tooltip must be visible');
    const titleSlot = card.children[0].children[0];
    const bodySlot = card.children[1];
    assert.equal(titleSlot.textContent, '3D Render Studio');
    assert.equal(bodySlot.textContent, 'Focus interactive 3D volume ray-marching and camera presets.');
    assert.ok(
      !titleSlot.textContent.includes('Short') && !bodySlot.textContent.includes('Short'),
      'rich data-tip-title/data-tip must take precedence without duplicating data-tooltip',
    );
  });

  it('enforces a strict per-document singleton controller and cross-frame cgs-hide-tooltip coordination', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    settingsStore.update({ tooltipDelayMs: 120 });

    const postedMessages: unknown[] = [];
    const iframe = mockDoc.createElement('iframe') as MockElement & {
      contentWindow?: { postMessage: (msg: unknown, targetOrigin: string) => void };
    };
    iframe.contentWindow = {
      postMessage: (msg: unknown) => postedMessages.push(msg),
    };
    mockDoc.body.appendChild(iframe);

    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tip-title', '3D Render Studio');
    mockDoc.body.appendChild(btn);

    controller.install();
    const secondController = new UnifiedTooltipController();
    secondController.install();

    try {
      assert.equal(
        mockDoc.querySelectorAll('[data-cgs-tooltip]').length,
        1,
        'installing a second controller must dispose the first and keep strictly ONE tooltip node',
      );

      mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
      t.mock.timers.tick(120);
      assert.equal(secondController.isVisible(), true);
      assert.equal(controller.isVisible(), false, 'disposed controller must not show a duplicate tooltip');
      assert.ok(
        postedMessages.some(
          (m) => typeof m === 'object' && m !== null && (m as { type?: string }).type === 'cgs-hide-tooltip',
        ),
        'showing parent tooltip must notify child iframes to hide their tooltips',
      );

      // Receiving cgs-hide-tooltip from an iframe hides the parent tooltip immediately
      mockWin.dispatch('message', { data: { type: 'cgs-hide-tooltip' } });
      assert.equal(secondController.isVisible(), false, 'cgs-hide-tooltip message must hide parent tooltip');

      // Moving pointer onto an iframe hides the parent tooltip immediately
      mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
      t.mock.timers.tick(120);
      assert.equal(secondController.isVisible(), true);
      mockDoc.dispatch('pointerover', { target: iframe, pointerType: 'mouse' });
      assert.equal(secondController.isVisible(), false, 'hovering an iframe must hide parent tooltip immediately');
    } finally {
      secondController.dispose();
    }
  });

  it('keeps one tooltip when the standalone bundle is loaded under two URLs (unified3d + viewer3d)', async (t) => {
    // unified3d imports /portals/shared/js/unifiedTooltip.js, viewer3d.js imports ./unifiedTooltip.js, which the
    // server serves from the same file: two URLs are two module instances in one document (#2776).
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const bundleUrl = pathToFileURL(resolve(process.cwd(), '..', 'portals', 'shared', 'js', 'unifiedTooltip.js')).href;
    type Bundle = {
      installUnifiedTooltip: () => void;
      applyStandaloneTooltipSettings: (patch: unknown) => void;
      unifiedTooltip: UnifiedTooltipController;
    };
    const a = (await import(`${bundleUrl}?instance=shared`)) as Bundle;
    const b = (await import(`${bundleUrl}?instance=cgm`)) as Bundle;
    assert.notEqual(a.unifiedTooltip, b.unifiedTooltip, 'the two URLs must be two module instances');

    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tip-title', 'Open Full 3D Controls');
    mockDoc.body.appendChild(btn);
    // a cgs-settings-sync message reaches every instance's own window listener
    for (const m of [a, b]) m.applyStandaloneTooltipSettings({ tooltipsEnabled: true, tooltipDelayMs: 50 });
    try {
      a.installUnifiedTooltip();
      b.installUnifiedTooltip();
      mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
      t.mock.timers.tick(50);
      const shown = mockDoc
        .querySelectorAll('#cgs-unified-tooltip')
        .filter((el) => el.isConnected && el.classList.contains('visible'));
      assert.equal(shown.length, 1, 'exactly one visible tooltip card per document');
      assert.equal(
        Number(a.unifiedTooltip.isVisible()) + Number(b.unifiedTooltip.isVisible()),
        1,
        'only one controller may be live in a document',
      );

      // unified3d forwards Settings through its own instance: the live controller must follow it
      a.applyStandaloneTooltipSettings({ tooltipsEnabled: false });
      mockDoc.dispatch('pointerover', { target: mockDoc.body, pointerType: 'mouse' });
      mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
      t.mock.timers.tick(50);
      assert.equal(a.unifiedTooltip.isVisible() || b.unifiedTooltip.isVisible(), false, 'tooltips off hides every card');
    } finally {
      for (const m of [a, b]) m.applyStandaloneTooltipSettings({ tooltipsEnabled: true, tooltipDelayMs: 350 });
      a.unifiedTooltip.dispose();
      b.unifiedTooltip.dispose();
    }
  });

  it('has zero competing [data-tooltip]::after or [data-tip]::after CSS tooltip rules in ui/src/styles/ and zero dual-attribute conflicts on shell controls', () => {
    const stylesDir = resolve(process.cwd(), 'src', 'styles');
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith('.css'));
    assert.ok(cssFiles.length > 0, 'Expected CSS files in ui/src/styles/');

    for (const file of cssFiles) {
      const css = readFileSync(resolve(stylesDir, file), 'utf8');
      assert.equal(
        /content\s*:\s*attr\(\s*data-(?:tooltip|tip|tip-title)\s*\)/i.test(css),
        false,
        `${file} must not define competing CSS content: attr(data-tooltip|data-tip) pseudo-tooltips`,
      );
    }

    const studioCss = readFileSync(resolve(stylesDir, 'studio.css'), 'utf8');
    assert.match(
      studioCss,
      /\[data-tooltip\]::after,\s*\[data-tip\]::after,\s*\[data-tip-title\]::after\s*\{\s*content:\s*none\s*!important;/,
      'studio.css must explicitly suppress stray ::after pseudo-tooltips',
    );

    const shellComponents = [
      'ScaleRail.ts',
      'TopHeader.ts',
      'StatusBar.ts',
      'RenderStudioPanel.ts',
      'SpectraPane.ts',
    ];
    for (const comp of shellComponents) {
      const src = readFileSync(resolve(process.cwd(), 'src', 'components', comp), 'utf8');
      const tags = src.match(/<[^>]+>/gs) ?? [];
      for (const tag of tags) {
        const hasDataTooltip = tag.includes('data-tooltip=');
        const hasRichTip = tag.includes('data-tip=') || tag.includes('data-tip-title=');
        assert.equal(
          hasDataTooltip && hasRichTip,
          false,
          `${comp} must not place both data-tooltip and data-tip/data-tip-title on the same element`,
        );
      }
    }
  });

  it('ships standalone unifiedTooltip.js matching ui/src/lib/unifiedTooltip.ts with zero legacy tips.js or inline unified3d engine', async () => {
    const repoRoot = resolve(process.cwd(), '..');
    const tipsPath = resolve(repoRoot, 'portals', 'shared', 'js', 'tips.js');
    assert.equal(existsSync(tipsPath), false, 'portals/shared/js/tips.js must be removed');

    const standalonePath = resolve(repoRoot, 'portals', 'shared', 'js', 'unifiedTooltip.js');
    assert.equal(existsSync(standalonePath), true, 'portals/shared/js/unifiedTooltip.js must exist');

    const buildScriptPath = resolve(process.cwd(), 'scripts', 'build-standalone-tooltip.mjs');
    const { generateStandaloneTooltipJs } = (await import(`file://${buildScriptPath}`)) as {
      generateStandaloneTooltipJs: () => Promise<string>;
    };
    const expectedJs = await generateStandaloneTooltipJs();
    const actualJs = readFileSync(standalonePath, 'utf8');
    assert.equal(
      actualJs,
      expectedJs,
      'portals/shared/js/unifiedTooltip.js is out of date; run `npm run build:tooltip` in ui/',
    );

    const unified3dHtml = readFileSync(resolve(repoRoot, 'portals', 'unified3d', 'index.html'), 'utf8');
    assert.match(
      unified3dHtml,
      /from\s+["']\/portals\/shared\/js\/unifiedTooltip\.js["']/,
      'unified3d/index.html must import standalone unifiedTooltip.js',
    );
    assert.match(
      unified3dHtml,
      /installUnifiedTooltip\(\)/,
      'unified3d/index.html must call installUnifiedTooltip()',
    );
    assert.match(
      unified3dHtml,
      /applyStandaloneTooltipSettings\(msg\)/,
      'unified3d/index.html must forward cgs-settings-sync to applyStandaloneTooltipSettings',
    );
    assert.equal(
      unified3dHtml.includes('cgs-v3d-unified-tooltip'),
      false,
      'unified3d/index.html must not keep its inline #cgs-v3d-unified-tooltip engine',
    );

    for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
      const appJs = readFileSync(resolve(repoRoot, 'portals', portal, 'js', 'app.js'), 'utf8');
      const v3dJs = readFileSync(resolve(repoRoot, 'portals', portal, 'js', 'viewer3d.js'), 'utf8');
      assert.equal(appJs.includes('tips.js'), false, `${portal}/js/app.js must not import tips.js`);
      assert.equal(v3dJs.includes('tips.js'), false, `${portal}/js/viewer3d.js must not import tips.js`);
      assert.match(appJs, /installUnifiedTooltip\(\)/, `${portal}/js/app.js must start unifiedTooltip`);
      assert.match(v3dJs, /installUnifiedTooltip\(\)/, `${portal}/js/viewer3d.js must start unifiedTooltip`);
    }

    const learnMainJs = readFileSync(
      resolve(repoRoot, 'portals', 'learn', 'how-a-spectrum-is-made', 'js', 'main.js'),
      'utf8',
    );
    assert.match(
      learnMainJs,
      /installUnifiedTooltip\(\)/,
      'portals/learn main.js must install unifiedTooltip',
    );

    const payload = settingsStore.getIframeSyncPayload();
    assert.equal(
      typeof payload.tooltipShowDetails,
      'boolean',
      'settingsStore.getIframeSyncPayload() must include tooltipShowDetails',
    );
  });

  it('resolves <label> hover targets to their associated control, uses label rect when input is 0x0, and hides on pointerout', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const label = mockDoc.createElement('label') as MockElement & { control?: MockElement };
    const span = mockDoc.createElement('span');
    span.textContent = 'Single';
    const input = mockDoc.createElement('input');
    input.setAttribute('type', 'radio');
    input.setAttribute('data-tooltip', 'One panel per line');
    // Hidden radio input inside .seg label has 0x0 bounding rect while <label> has layout rect
    (input as unknown as { getBoundingClientRect: () => Record<string, number> }).getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
    });
    label.control = input;
    label.appendChild(input);
    label.appendChild(span);
    mockDoc.body.appendChild(label);

    controller.install();
    mockDoc.dispatch('pointerover', { target: span, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true, 'hovering label text must show control tooltip');

    mockDoc.dispatch('pointerout', { target: span, relatedTarget: null, pointerType: 'mouse' });
    t.mock.timers.tick(200);
    assert.equal(controller.isVisible(), false, 'leaving label must hide control tooltip');
  });

  it('suppresses tooltip while anchor popover (.pop) is open and hides if popover opens while visible', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pop = mockDoc.createElement('div');
    pop.id = 'pop-read';
    pop.className = 'pop';
    (pop as unknown as { classList: MockClassList }).classList.add('pop');
    pop.hidden = true;

    const btn = mockDoc.createElement('button');
    btn.setAttribute('aria-controls', 'pop-read');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('data-tooltip', 'How to read the panels');
    mockDoc.body.appendChild(btn);
    mockDoc.body.appendChild(pop);
    (mockDoc as unknown as { getElementById?: (id: string) => MockElement | null }).getElementById = (id: string) =>
      id === 'pop-read' ? pop : null;

    controller.install();
    assert.equal(anchorPopupOpen(btn as unknown as Element), false);

    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);

    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    assert.equal(anchorPopupOpen(btn as unknown as Element), true);
    MockMutationObserver.instances[0].emit([
      { type: 'attributes', attributeName: 'aria-expanded', target: btn },
    ]);
    assert.equal(controller.isVisible(), false, 'tooltip must hide when its .pop opens');
  });

  it('menuOpenElsewhere respects open menus in same-origin parent frames and ignores cross-origin errors', () => {
    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tooltip', '3D Control');
    mockDoc.body.appendChild(btn);

    const parentMenuTrigger = mockDoc.createElement('button');
    parentMenuTrigger.setAttribute('aria-haspopup', 'menu');
    parentMenuTrigger.setAttribute('aria-expanded', 'true');
    const fakeParentDoc = {
      querySelectorAll: (sel: string) => (sel.includes('aria-haspopup') ? [parentMenuTrigger] : []),
    };
    (mockWin as unknown as Record<string, unknown>).parent = { document: fakeParentDoc };
    assert.equal(
      menuOpenElsewhere(btn as unknown as Element),
      true,
      'open menu in same-origin parent document must suppress child iframe tooltip',
    );

    (mockWin as unknown as Record<string, unknown>).parent = {
      get document() {
        throw new Error('SecurityError');
      },
    };
    assert.equal(
      menuOpenElsewhere(btn as unknown as Element),
      false,
      'cross-origin parent access error must fail closed to false',
    );
  });

  it('standaloneTooltipSettings reads settings, honors ?tooltips=0, and updates via applyStandaloneTooltipSettings', () => {
    applyStandaloneTooltipSettings({
      tooltipsEnabled: true,
      tooltipDelayMs: 350,
      tooltipShowDetails: false,
      mathTypography: 'latex',
    });
    assert.equal(standaloneTooltipSettings.get().tooltipsEnabled, true);
    applyStandaloneTooltipSettings({ tooltipsEnabled: false, tooltipShowDetails: true, mathTypography: 'plain' });
    const snap = standaloneTooltipSettings.get();
    assert.equal(snap.tooltipsEnabled, false);
    assert.equal(snap.tooltipShowDetails, true);
    assert.equal(snap.mathTypography, 'plain');
    assert.equal(mockDoc.documentElement.dataset.tooltipsEnabled, 'false');
    assert.equal(mockDoc.documentElement.dataset.mathMode, 'plain');
    applyStandaloneTooltipSettings({ tooltipsEnabled: true, tooltipShowDetails: false, mathTypography: 'latex' });
  });

  it('standaloneTooltipSettings defaults match settingsStore defaults (including tooltipShowPhysics: false)', () => {
    const storeDefaults = getDefaultSettings();
    const fresh = standaloneTooltipSettings.get();
    // Ensure fresh defaults align when no localStorage override has changed them
    applyStandaloneTooltipSettings({
      tooltipsEnabled: storeDefaults.tooltipsEnabled,
      tooltipDelayMs: storeDefaults.tooltipDelayMs,
      tooltipShowShortcuts: storeDefaults.tooltipShowShortcuts,
      tooltipShowPhysics: storeDefaults.tooltipShowPhysics,
      tooltipShowDetails: storeDefaults.tooltipShowDetails,
      mathTypography: storeDefaults.mathTypography,
    });
    assert.equal(fresh.tooltipShowPhysics, storeDefaults.tooltipShowPhysics);
    assert.equal(storeDefaults.tooltipShowPhysics, false);
    // Verify the compiled standalone source file directly declares tooltipShowPhysics: false
    const standaloneSrc = readFileSync(
      resolve(process.cwd(), 'src', 'lib', 'standaloneTooltipSettings.ts'),
      'utf8',
    );
    assert.match(standaloneSrc, /tooltipShowPhysics:\s*false\b/);
    assert.match(standaloneSrc, /tooltipShowDetails:\s*false\b/);
    assert.match(standaloneSrc, /tooltipShowShortcuts:\s*true\b/);
  });

  it('renders colon- and em-dash-separated single-line data-tooltip values intact under default tooltipShowDetails: false', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    settingsStore.update({ tooltipShowDetails: false, tooltipShowShortcuts: true, tooltipDelayMs: 120 });
    controller.install();

    const tipEl = controller.getTooltipElement() as unknown as MockElement;
    const titleSlot = tipEl.children[0].children[0];
    const bodySlot = tipEl.children[1];

    const samples = [
      'Format: HDF5 | CLOUDY table: hm12 | Stars: parttype4 | eEOS: on | LUT clamped: 0.0%',
      'Max time: 1-00:00:00 | GRES: gpu:2',
      'O VI: 42.3%',
      'PartType0 Gas particles: 128,450',
      'Step 1: Inspect Sightline (CGM)',
      'Jump to Step 1: Inspect Sightline — Load sightline spectrum',
      'Blocked by AI tool allowlist: shell, write',
      'M₀ normalises the untruncated profile (NFW: mass inside 10 rₛ); the delivered mass after the taper is shown as Total Mass',
    ];

    for (const raw of samples) {
      const btn = mockDoc.createElement('button');
      btn.setAttribute('data-tooltip', raw);
      mockDoc.body.appendChild(btn);

      mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
      t.mock.timers.tick(120);
      assert.equal(controller.isVisible(), true);
      const rendered = [!titleSlot.hidden ? titleSlot.textContent : '', !bodySlot.hidden ? bodySlot.textContent : '']
        .filter(Boolean)
        .join(' ');
      // `a | b` lists render one item per line (<br>), never a visible pipe.
      const expected = raw.split(' | ').join('');
      assert.equal(rendered, expected, `Expected full tooltip text under tooltipShowDetails: false for "${raw}", got "${rendered}"`);
      if (raw.includes(' | ')) {
        const slot = !titleSlot.hidden ? titleSlot : bodySlot;
        assert.equal((slot.innerHTML.match(/<br>/g) ?? []).length, raw.split(' | ').length - 1);
      }
      mockDoc.dispatch('keydown', { key: 'Escape' });
    }

    // Structured data-tip-title + data-tip and multiline data-tooltip still honor tooltipShowDetails: false
    const structured = mockDoc.createElement('button');
    structured.setAttribute('data-tip-title', 'Split');
    structured.setAttribute('data-tip', 'Long explanation');
    mockDoc.body.appendChild(structured);
    mockDoc.dispatch('pointerover', { target: structured, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(titleSlot.hidden, false);
    assert.equal(titleSlot.textContent, 'Split');
    assert.equal(bodySlot.hidden, true);
    mockDoc.dispatch('keydown', { key: 'Escape' });

    const multiline = mockDoc.createElement('button');
    multiline.setAttribute('data-tooltip', 'Title Line\nDetailed second line');
    mockDoc.body.appendChild(multiline);
    mockDoc.dispatch('pointerover', { target: multiline, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(titleSlot.textContent, 'Title Line');
    assert.equal(bodySlot.hidden, true);
  });

  it('preserves P(k), (ms), (/docs), (0-99), (JSON) and only extracts real keyboard shortcuts', () => {
    const nonShortcuts = [
      'Switch between Halo Mass Function and Linear Matter Power Spectrum P(k)',
      'Rolling frame time (ms)',
      'Open Documentation',
      'Snapshot number (0-99)',
      'Download FITS-compatible spectral product bundle (JSON)',
      'Scale Radius (kpc)',
      'Download table (CSV)',
      'Catalog summary (945 objects)',
    ];

    for (const text of nonShortcuts) {
      const el = mockDoc.createElement('button');
      el.setAttribute('data-tooltip', text);
      const payload = parseTooltipPayload(el as unknown as Element)!;
      assert.equal(payload.shortcut, '', `Must not extract shortcut from "${text}"`);
      const slots = tooltipSlots(payload, {
        tooltipShowShortcuts: false,
        tooltipShowPhysics: false,
        tooltipShowDetails: false,
      });
      const shown = [slots.showTitle ? payload.title : '', slots.showBody ? payload.body : '']
        .filter(Boolean)
        .join(' ');
      assert.equal(shown, text, `Must preserve "${text}" intact even when tooltipShowShortcuts is false`);
    }

    const realShortcuts: Array<[string, string, string]> = [
      ['Close (Esc)', 'Close', 'Esc'],
      ['Close workbench (Escape)', 'Close workbench', 'Escape'],
      ['Play or Pause (Space)', 'Play or Pause', 'Space'],
      ['Execute Python cell (Shift+Enter)', 'Execute Python cell', 'Shift+Enter'],
      ['Reset 3D Camera (R)', 'Reset 3D Camera', 'R'],
      ['Quick Command (⌘K)', 'Quick Command', '⌘K'],
      ['Toggle Sidebar (\\ or ⌘B)', 'Toggle Sidebar', '\\ or ⌘B'],
      ['Split (Alt+1)', 'Split', 'Alt+1'],
    ];
    for (const [raw, expectedText, expectedShortcut] of realShortcuts) {
      const el = mockDoc.createElement('button');
      el.setAttribute('data-tooltip', raw);
      const payload = parseTooltipPayload(el as unknown as Element)!;
      assert.equal(payload.shortcut, expectedShortcut, `Expected shortcut "${expectedShortcut}" from "${raw}"`);
      assert.equal(payload.title || payload.body, expectedText);
    }
  });

  it('uses ancestorOrigins[0] and verified parent origin for iframe->parent cgs-hide-tooltip in Tauri when document.referrer is empty', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    settingsStore.update({ tooltipDelayMs: 120 });
    const sentToParent: Array<{ msg: unknown; targetOrigin: string }> = [];
    mockDoc.referrer = '';
    mockWin.location = {
      origin: 'http://127.0.0.1:8790',
      hostname: '127.0.0.1',
      href: 'http://127.0.0.1:8790/portals/unified3d/index.html',
      ancestorOrigins: ['tauri://localhost'],
    };
    mockWin.parent = {
      postMessage: (msg: unknown, targetOrigin: string) => {
        sentToParent.push({ msg, targetOrigin });
      },
    };

    const btn = mockDoc.createElement('button');
    btn.setAttribute('data-tooltip', '3D Control');
    mockDoc.body.appendChild(btn);

    controller.install();
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);
    assert.deepEqual(sentToParent[sentToParent.length - 1], {
      msg: { type: 'cgs-hide-tooltip' },
      targetOrigin: 'tauri://localhost',
    });

    // Disallowed ancestorOrigins must never be used as postMessage targetOrigin; falls back to verified cgs-settings-sync origin
    mockDoc.dispatch('keydown', { key: 'Escape' });
    mockWin.location.ancestorOrigins = ['https://untrusted.example'];
    mockWin.dispatch('message', {
      origin: 'https://tauri.localhost',
      source: mockWin.parent,
      data: { type: 'cgs-settings-sync', tooltipsEnabled: true },
    });
    mockDoc.dispatch('pointerover', { target: btn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.deepEqual(sentToParent[sentToParent.length - 1], {
      msg: { type: 'cgs-hide-tooltip' },
      targetOrigin: 'https://tauri.localhost',
    });
  });

  it('clamps right-placed tooltips inside viewport bounds, flips at edges, and scales with CSS zoom', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    settingsStore.update({ tooltipDelayMs: 120 });
    controller.install();
    const tipEl = controller.getTooltipElement() as unknown as MockElement;
    tipEl.offsetWidth = 180;
    tipEl.offsetHeight = 40;

    // Right placement near right edge when all 4 placements fail fitsVert/fitsHoriz (short narrow viewport)
    mockWin.innerWidth = 220;
    mockWin.innerHeight = 60;
    const edgeBtn = mockDoc.createElement('button');
    edgeBtn.setAttribute('data-tip-title', 'Right Rail Control');
    edgeBtn.setAttribute('data-tip-placement', 'right');
    edgeBtn.setRect({ left: 100, top: 15, width: 100, height: 30 });
    mockDoc.body.appendChild(edgeBtn);

    mockDoc.dispatch('pointerover', { target: edgeBtn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(tipEl.getAttribute('data-placement'), 'right');
    const clampedLeft = parseInt(tipEl.style.left, 10);
    assert.ok(
      clampedLeft + tipEl.offsetWidth <= mockWin.innerWidth - 10,
      `Right-placed tooltip (${clampedLeft} + ${tipEl.offsetWidth}) must stay within viewport (${mockWin.innerWidth - 10})`,
    );
    assert.equal(clampedLeft, 30);
    mockDoc.dispatch('keydown', { key: 'Escape' });

    // Bottom placement near bottom edge flips to top
    mockWin.innerWidth = 1280;
    mockWin.innerHeight = 200;
    const bottomBtn = mockDoc.createElement('button');
    bottomBtn.setAttribute('data-tip-title', 'Bottom Control');
    bottomBtn.setRect({ left: 200, top: 165, width: 80, height: 28 });
    mockDoc.body.appendChild(bottomBtn);
    mockDoc.dispatch('pointerover', { target: bottomBtn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(tipEl.getAttribute('data-placement'), 'top');
    assert.equal(parseInt(tipEl.style.top, 10), 165 - 40 - 8);
    mockDoc.dispatch('keydown', { key: 'Escape' });

    // CSS zoom = 1.12 scales tip dimensions and divides CSS left/top coordinates by zoom
    mockWin.computedZoom = '1.12';
    const zoomBtn = mockDoc.createElement('button');
    zoomBtn.setAttribute('data-tip-title', 'Zoomed Control');
    zoomBtn.setRect({ left: 100, top: 80, width: 80, height: 30 });
    mockDoc.body.appendChild(zoomBtn);
    mockDoc.dispatch('pointerover', { target: zoomBtn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    const expectedRawLeft = Math.round(100 + 80 / 2 - (180 * 1.12) / 2);
    const expectedRawTop = Math.round(80 + 30 + 8);
    assert.equal(parseInt(tipEl.style.left, 10), Math.round(expectedRawLeft / 1.12));
    assert.equal(parseInt(tipEl.style.top, 10), Math.round(expectedRawTop / 1.12));
  });

  it('suppresses touch pointerover, ignores unrelated focusout, and hides on disabled/hidden/data-tip-ignore mutations', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    settingsStore.update({ tooltipDelayMs: 120 });
    controller.install();
    const observer = MockMutationObserver.instances[0];
    const observedAttrs = (observer.lastOptions?.attributeFilter as string[]) ?? [];
    assert.ok(observedAttrs.includes('disabled'));
    assert.ok(observedAttrs.includes('hidden'));
    assert.ok(observedAttrs.includes('data-tip-ignore'));

    const hoverBtn = mockDoc.createElement('button');
    hoverBtn.setAttribute('data-tooltip', 'Hover Target');
    const unrelatedInput = mockDoc.createElement('input');
    mockDoc.body.appendChild(hoverBtn);
    mockDoc.body.appendChild(unrelatedInput);

    // Touch pointerover must be ignored
    mockDoc.dispatch('pointerover', { target: hoverBtn, pointerType: 'touch' });
    t.mock.timers.tick(150);
    assert.equal(controller.isVisible(), false, 'touch pointerover must not show tooltip');

    // Mouse hover shows tooltip, and blurring an unrelated input must NOT hide it
    mockDoc.dispatch('pointerover', { target: hoverBtn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);
    mockDoc.dispatch('focusout', { target: unrelatedInput, relatedTarget: mockDoc.body });
    assert.equal(controller.isVisible(), true, 'unrelated focusout must not hide hover tooltip');

    // Dynamic disabled=true hides active tooltip
    hoverBtn.setAttribute('disabled', '');
    hoverBtn.disabled = true;
    observer.emit([{ type: 'attributes', attributeName: 'disabled', target: hoverBtn }]);
    assert.equal(controller.isVisible(), false, 'setting disabled on activeAnchor must hide tooltip');

    // Already-disabled controls still show their reason tooltip on hover
    mockDoc.dispatch('pointerover', { target: hoverBtn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);

    // Dynamic hidden=true hides active tooltip
    hoverBtn.setAttribute('hidden', '');
    hoverBtn.hidden = true;
    observer.emit([{ type: 'attributes', attributeName: 'hidden', target: hoverBtn }]);
    assert.equal(controller.isVisible(), false, 'setting hidden on activeAnchor must hide tooltip');

    // Dynamic data-tip-ignore hides active tooltip
    hoverBtn.removeAttribute('hidden');
    hoverBtn.hidden = false;
    hoverBtn.removeAttribute('disabled');
    hoverBtn.disabled = false;
    mockDoc.dispatch('pointerover', { target: hoverBtn, pointerType: 'mouse' });
    t.mock.timers.tick(120);
    assert.equal(controller.isVisible(), true);
    hoverBtn.setAttribute('data-tip-ignore', '');
    observer.emit([{ type: 'attributes', attributeName: 'data-tip-ignore', target: hoverBtn }]);
    assert.equal(controller.isVisible(), false, 'setting data-tip-ignore on activeAnchor must hide tooltip');
  });

  it('re-renders visible tooltip asynchronously when ensureTooltipCss resolves', async (t) => {
    const baseSettings = settingsStore.get();
    t.mock.method(settingsStore, 'get', () => ({ ...baseSettings, tooltipDelayMs: 0 }));
    const asyncBtn = mockDoc.createElement('button');
    asyncBtn.setAttribute('data-tooltip', 'Async CSS Anchor');
    asyncBtn.setRect({ left: 300, top: 200, width: 80, height: 30 });
    mockDoc.body.appendChild(asyncBtn);
    const freshCtrl = new UnifiedTooltipController();
    freshCtrl.install();
    try {
      const freshTip = freshCtrl.getTooltipElement() as unknown as MockElement;
      mockDoc.dispatch('pointerover', { target: asyncBtn, pointerType: 'mouse' });
      assert.equal(freshCtrl.isVisible(), true);
      assert.equal(freshTip.style.left, '250px');
      freshTip.offsetWidth = 260;
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(freshTip.style.left, '210px', 'async CSS load must re-render and reposition visible tooltip');
    } finally {
      freshCtrl.dispose();
    }
  });
});

describe('coversClearPopover', () => {
  it('is true only for a tooltip over a data-tip-clear popover that does not hold its anchor', () => {
    const box = (left: number, right: number) => ({ left, right, top: 40, bottom: 80 });
    const inside = {} as Element;
    const outside = {} as Element;
    const pop = { contains: (n: unknown) => n === inside, getBoundingClientRect: () => box(890, 1270) };
    const doc = { querySelectorAll: (sel: string) => (sel === '[data-tip-clear]' ? [pop] : []) } as unknown as ParentNode;
    const tip = (left: number, right: number) => ({ getBoundingClientRect: () => box(left, right) }) as unknown as Element;
    assert.equal(coversClearPopover(tip(708, 925), outside, doc), true, 'the search tooltip at 1280 wide');
    assert.equal(coversClearPopover(tip(708, 890), outside, doc), false, 'touching edges do not overlap');
    assert.equal(coversClearPopover(tip(900, 1100), inside, doc), false, "the popover's own buttons keep their tooltips");
    assert.equal(coversClearPopover(tip(708, 925), outside, null), false);
  });
});

describe('tipLinesHtml', () => {
  it('puts each `a | b` item on its own line but keeps pipes inside brackets', async () => {
    const { tipLinesHtml } = await import('../unifiedTooltip');
    assert.equal(tipLinesHtml('Max time: 1-00:00:00 | GRES: gpu:2').split('<br>').length, 2);
    assert.equal(tipLinesHtml('HIT (c17-fg11 | Planck 18) | rest frame').split('<br>').length, 2);
    assert.ok(tipLinesHtml('P(k | z) given').includes('|'));
    assert.equal(tipLinesHtml('no list here'), tipLinesHtml('no list here').replace('<br>', ''));
  });
});
