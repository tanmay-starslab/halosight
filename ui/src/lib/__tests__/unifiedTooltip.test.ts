import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { settingsStore } from '../../state/settings';
import {
  UnifiedTooltipController,
  menuOpenElsewhere,
  parseTooltipPayload,
  promoteAncestorTitles,
  promoteNativeTitle,
  syncTooltipAriaLabel,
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

class MockMutationObserver {
  static instances: MockMutationObserver[] = [];
  private cb: (records: unknown[]) => void;
  disconnected = false;

  constructor(cb: (records: unknown[]) => void) {
    this.cb = cb;
    MockMutationObserver.instances.push(this);
  }

  observe(): void {
    this.disconnected = false;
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

  it('portals/shared/js/tips.js initTips(doc) is a strict no-op when unified tooltip is active (zero #tip nodes, zero listeners)', async () => {
    const tipsPath = resolve(process.cwd(), '..', 'portals', 'shared', 'js', 'tips.js');
    const tipsMod = (await import(`file://${tipsPath}`)) as {
      initTips: (doc?: unknown) => {
        show: (...args: unknown[]) => void;
        hide: () => void;
        readonly current: unknown;
        el: unknown;
      };
    };

    const makeFakeDoc = (opts: {
      hasAttr?: boolean;
      hasUnifiedNode?: boolean;
      strayTipCount?: number;
    }) => {
      let createdTip = 0;
      let listenerCount = 0;
      let removedStray = 0;
      const strayNodes = Array.from({ length: opts.strayTipCount ?? 0 }, () => ({
        remove: () => {
          removedStray++;
        },
      }));
      return {
        documentElement: {
          hasAttribute: (name: string) =>
            Boolean(opts.hasAttr && name === 'data-cgs-unified-tooltip'),
        },
        body: {
          append: () => {
            createdTip++;
          },
        },
        defaultView: {
          addEventListener: () => {
            listenerCount++;
          },
        },
        createElement: () => {
          createdTip++;
          return {};
        },
        addEventListener: () => {
          listenerCount++;
        },
        querySelector: (sel: string) => {
          if (
            opts.hasUnifiedNode &&
            (sel.includes('[data-cgs-tooltip]') ||
              sel.includes('#cgs-v3d-unified-tooltip') ||
              sel.includes('#cgs-unified-tooltip'))
          ) {
            return { id: 'cgs-v3d-unified-tooltip' };
          }
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel.includes('#tip') || sel.includes('.tip')) {
            return strayNodes;
          }
          return [];
        },
        get stats() {
          return { createdTip, listenerCount, removedStray };
        },
      };
    };

    // Case 1: documentElement carries data-cgs-unified-tooltip="1" (plus stray #tip cleanup)
    const docByAttr = makeFakeDoc({ hasAttr: true, strayTipCount: 2 });
    const api1 = tipsMod.initTips(docByAttr);
    assert.equal(api1.el, null, 'initTips must not create #tip when data-cgs-unified-tooltip is set');
    assert.equal(api1.current, null);
    api1.show();
    api1.hide();
    assert.equal(docByAttr.stats.createdTip, 0, 'zero legacy #tip nodes created');
    assert.equal(docByAttr.stats.listenerCount, 0, 'zero legacy tooltip listeners attached');
    assert.equal(docByAttr.stats.removedStray, 2, 'stray #tip elements must be removed');

    // Case 2: document already contains [data-cgs-tooltip] / #cgs-v3d-unified-tooltip
    const docByNode = makeFakeDoc({ hasUnifiedNode: true, strayTipCount: 1 });
    const api2 = tipsMod.initTips(docByNode);
    assert.equal(api2.el, null, 'initTips must not create #tip when unified tooltip node exists');
    assert.equal(docByNode.stats.createdTip, 0);
    assert.equal(docByNode.stats.listenerCount, 0);
    assert.equal(docByNode.stats.removedStray, 1);
  });

  it('portals/unified3d/index.html enforces single unified tooltip, suppresses legacy #tip.tip, resolves label controls, and syncs tooltipShowDetails', () => {
    const unified3dPath = resolve(process.cwd(), '..', 'portals', 'unified3d', 'index.html');
    const html = readFileSync(unified3dPath, 'utf8');

    assert.match(
      html,
      /document\.documentElement\.setAttribute\(["']data-cgs-unified-tooltip["'],\s*["']1["']\)/,
      'unified3d/index.html must set data-cgs-unified-tooltip="1" before viewer3d.mount',
    );
    assert.match(
      html,
      /#tip\.tip,\s*\.tip\[role="tooltip"\]\s*\{[^}]*display:\s*none\s*!important;[^}]*visibility:\s*hidden\s*!important;[^}]*pointer-events:\s*none\s*!important;/s,
      'unified3d/index.html must defensively hide legacy #tip.tip and .tip[role="tooltip"] via CSS',
    );
    assert.match(
      html,
      /querySelectorAll\(["']#tip,\s*\.tip\[role='tooltip'\]["']\)/,
      'unified3d/index.html must remove any stray #tip elements on boot',
    );
    assert.match(
      html,
      /tooltipShowDetails/,
      'unified3d/index.html must support and sync tooltipShowDetails',
    );
    assert.match(
      html,
      /target\.closest\(["']label["']\)/,
      'findV3dTooltipAnchor must resolve <label> hover targets to their associated control',
    );
    assert.match(
      html,
      /findV3dTooltipAnchor\(e\.target\)\s*===\s*v3dTipAnchor/,
      'pointerout must hide tooltip when leaving a <label> that resolved to v3dTipAnchor',
    );

    const payload = settingsStore.getIframeSyncPayload();
    assert.equal(
      typeof payload.tooltipShowDetails,
      'boolean',
      'settingsStore.getIframeSyncPayload() must include tooltipShowDetails',
    );
  });
});
