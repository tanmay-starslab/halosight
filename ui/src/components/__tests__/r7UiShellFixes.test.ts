import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  FloatingWindowManager,
  computeSnapRect,
} from '../FloatingWindowManager';
import { FitsWorkspace } from '../FitsWorkspace';
import { ScaleRail } from '../ScaleRail';
import { SplitPane } from '../SplitPane';
import { StatusBar } from '../StatusBar';
import { StudioWorkspace } from '../StudioWorkspace';
import { TopHeader } from '../TopHeader';
import { WorkspaceBar } from '../WorkspaceBar';
import { store } from '../../state/store';
import { workspaceRouter } from '../../state/workspaceRouter';
import { uisfx } from '../../utils/uisfx';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

function kebabCaseDataKey(prop: string): string {
  return 'data-' + prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function createNoop2dContext() {
  const noop = () => {};
  return {
    save: noop,
    restore: noop,
    setTransform: noop,
    scale: noop,
    translate: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    rect: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    setLineDash: noop,
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    putImageData: noop,
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
    }),
    createLinearGradient: () => ({ addColorStop: noop }),
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
  };
}

class DomElement {
  readonly nodeType = 1;
  tagName: string;
  id = '';
  private _className = '';
  style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  attributes = new Map<string, string>();
  children: DomElement[] = [];
  parentNode: DomElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  tabIndex = 0;
  hidden = false;
  disabled = false;
  type = '';
  value = '';
  src = '';
  alt = '';
  title = '';
  offsetWidth = 80;
  offsetLeft = 0;
  clientWidth = 640;
  clientHeight = 400;
  width = 300;
  height = 200;
  private _textContent = '';
  private _innerHTML = '';
  rectOverride: { top: number; bottom: number; left: number; right: number; width: number; height: number } | null = null;
  dataset: Record<string, string>;

  classList = {
    set: new Set<string>(),
    add: (...cls: string[]) => {
      for (const c of cls) {
        if (c) this.classList.set.add(c);
      }
      this.syncClassAttr();
    },
    remove: (...cls: string[]) => {
      for (const c of cls) this.classList.set.delete(c);
      this.syncClassAttr();
    },
    contains: (c: string) => this.classList.set.has(c),
    toggle: (c: string, force?: boolean) => {
      const next = force ?? !this.classList.set.has(c);
      if (next) this.classList.set.add(c);
      else this.classList.set.delete(c);
      this.syncClassAttr();
      return next;
    },
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const styleBacking: Record<string, string> = {};
    this.style = Object.assign(styleBacking, {
      setProperty: (k: string, v: string) => {
        styleBacking[k] = String(v);
      },
      removeProperty: (k: string) => {
        delete styleBacking[k];
      },
    });
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get: (_target, prop: string) => {
          return this.attributes.get(kebabCaseDataKey(prop));
        },
        set: (_target, prop: string, val: string) => {
          this.attributes.set(kebabCaseDataKey(prop), String(val));
          return true;
        },
        deleteProperty: (_target, prop: string) => {
          this.attributes.delete(kebabCaseDataKey(prop));
          return true;
        },
      },
    );
  }

  private syncClassAttr(): void {
    this._className = Array.from(this.classList.set).join(' ');
    if (this._className) {
      this.attributes.set('class', this._className);
    } else {
      this.attributes.delete('class');
    }
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this.classList.set = new Set(String(val ?? '').split(/\s+/).filter(Boolean));
    this.syncClassAttr();
  }

  get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._textContent = String(val ?? '');
    this.children = [];
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(html: string) {
    this._innerHTML = html;
    this.children = [];
    this._textContent = '';
    parseHtmlInto(this, html);
    if (this.tagName === 'SELECT') {
      const opts = this.querySelectorAll('option');
      const selected = opts.find((o) => o.hasAttribute('selected')) ?? opts[0];
      if (selected) this.value = selected.getAttribute('value') ?? selected.value ?? selected.textContent;
    }
  }

  get options(): DomElement[] {
    return this.querySelectorAll('option');
  }

  get isConnected(): boolean {
    let cur: DomElement | null = this;
    while (cur) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
      cur = cur.parentNode;
    }
    return false;
  }

  getBoundingClientRect() {
    if (this.rectOverride) return { ...this.rectOverride };
    return { top: 0, bottom: 0, left: 0, right: this.offsetWidth, width: this.offsetWidth, height: 32 };
  }

  getContext(kind: string) {
    if (kind === '2d') return createNoop2dContext();
    return null;
  }

  append(...nodes: DomElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  prepend(...nodes: DomElement[]): void {
    const first = this.children[0] ?? null;
    for (const n of nodes) this.insertBefore(n, first);
  }

  appendChild(child: DomElement): DomElement {
    if (child.tagName === '#FRAGMENT') {
      for (const c of [...child.children]) this.appendChild(c);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: DomElement, ref: DomElement | null): DomElement {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (!ref) {
      this.children.push(child);
      return child;
    }
    const idx = this.children.indexOf(ref);
    if (idx === -1) this.children.push(child);
    else this.children.splice(idx, 0, child);
    return child;
  }

  insertAdjacentElement(position: string, el: DomElement): DomElement | null {
    if (position === 'afterend' && this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      const ref = idx >= 0 ? this.parentNode.children[idx + 1] ?? null : null;
      return this.parentNode.insertBefore(el, ref);
    }
    if (position === 'beforeend') return this.appendChild(el);
    return null;
  }

  removeChild(child: DomElement): DomElement {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  contains(other: DomElement | null): boolean {
    let cur: DomElement | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  setAttribute(name: string, value: string): void {
    const strVal = String(value);
    this.attributes.set(name, strVal);
    if (name === 'id') this.id = strVal;
    if (name === 'value') this.value = strVal;
    if (name === 'hidden') this.hidden = true;
    if (name === 'disabled') this.disabled = true;
    if (name === 'tabindex') this.tabIndex = Number(strVal);
    if (name === 'class') {
      this.className = strVal;
    }
  }

  getAttribute(name: string): string | null {
    if (name === 'class') return this._className || null;
    if (name === 'hidden') return this.hidden ? '' : null;
    if (name === 'disabled') return this.disabled ? '' : null;
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    if (name === 'hidden') return this.hidden;
    if (name === 'disabled') return this.disabled;
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'hidden') this.hidden = false;
    if (name === 'disabled') this.disabled = false;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((f) => f !== fn));
  }

  focus(): void {
    if (typeof document !== 'undefined') {
      (document as unknown as { activeElement: unknown }).activeElement = this;
    }
  }

  blur(): void {
    if (typeof document !== 'undefined' && (document as unknown as { activeElement: unknown }).activeElement === this) {
      (document as unknown as { activeElement: unknown }).activeElement = null;
    }
  }

  scrollIntoView(): void {}

  click(): void {
    this.dispatchEvent({ type: 'click', bubbles: true, cancelable: true });
  }

  dispatchEvent(ev: Record<string, unknown>): boolean {
    let stopped = false;
    let defaultPrevented = false;
    const type = String(ev.type);
    const bubbles = ev.bubbles !== false;
    const eventObj: Record<string, unknown> & {
      currentTarget: DomElement;
      defaultPrevented: boolean;
      preventDefault: () => void;
      stopPropagation: () => void;
    } = {
      ...ev,
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault: () => {
        defaultPrevented = true;
        eventObj.defaultPrevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
    };
    let cur: DomElement | null = this;
    while (cur) {
      eventObj.currentTarget = cur;
      const arr = cur.listeners.get(type) ?? [];
      for (const fn of [...arr]) fn(eventObj);
      if (!bubbles || stopped) break;
      cur = cur.parentNode;
    }
    return !defaultPrevented;
  }

  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .some((part) => this.matchesComplex(part));
  }

  private matchesComplex(sel: string): boolean {
    const tokens = sel.trim().split(/\s+/);
    const last = tokens[tokens.length - 1];
    if (!this.matchesCompound(last)) return false;
    if (tokens.length === 1) return true;
    let cur = this.parentNode;
    for (let i = tokens.length - 2; i >= 0; i--) {
      const part = tokens[i];
      while (cur && !cur.matchesCompound(part)) {
        cur = cur.parentNode;
      }
      if (!cur) return false;
      cur = cur.parentNode;
    }
    return true;
  }

  private matchesCompound(compound: string): boolean {
    let rest = compound;
    while (rest.includes(':not(')) {
      const idx = rest.indexOf(':not(');
      const end = rest.indexOf(')', idx);
      if (end === -1) break;
      const inner = rest.slice(idx + 5, end);
      if (this.matchesCompound(inner)) return false;
      rest = rest.slice(0, idx) + rest.slice(end + 1);
    }
    if (rest.endsWith(':last-child')) {
      rest = rest.slice(0, -':last-child'.length);
      const siblings = this.parentNode?.children ?? [];
      if (siblings[siblings.length - 1] !== this) return false;
    }
    const attrMatches = [...rest.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
    for (const m of attrMatches) {
      const key = m[1];
      const val = m[2];
      if (val !== undefined) {
        if (this.getAttribute(key) !== val) return false;
      } else if (!this.hasAttribute(key)) {
        return false;
      }
    }
    rest = rest.replace(/\[[^\]]+\]/g, '');
    const idMatches = [...rest.matchAll(/#([a-zA-Z0-9_-]+)/g)];
    for (const m of idMatches) {
      if (this.id !== m[1]) return false;
    }
    rest = rest.replace(/#[a-zA-Z0-9_-]+/g, '');
    const classMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
    for (const m of classMatches) {
      if (!this.classList.contains(m[1])) return false;
    }
    rest = rest.replace(/\.[a-zA-Z0-9_-]+/g, '');
    if (rest && rest !== '*') {
      if (this.tagName !== rest.toUpperCase()) return false;
    }
    return true;
  }

  querySelectorAll(selector: string): DomElement[] {
    const out: DomElement[] = [];
    const walk = (node: DomElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): DomElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  closest(selector: string): DomElement | null {
    let cur: DomElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
}

function parseHtmlInto(root: DomElement, html: string): void {
  const stack: DomElement[] = [root];
  const tokenRx = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)(\/?)\s*>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRx.exec(html)) !== null) {
    if (match[1]) {
      const closing = match[1].toUpperCase();
      while (stack.length > 1) {
        const top = stack.pop()!;
        if (top.tagName === closing) break;
      }
    } else if (match[2]) {
      const tag = match[2].toLowerCase();
      const attrBlob = match[3] ?? '';
      const selfClosing = match[4] === '/' || VOID_TAGS.has(tag);
      const el = new DomElement(tag);
      const attrRx = /([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
      let am: RegExpExecArray | null;
      while ((am = attrRx.exec(attrBlob)) !== null) {
        const name = am[1];
        const rawVal = am[2] ?? am[3] ?? am[4] ?? '';
        const val = decodeHtmlEntities(rawVal);
        el.setAttribute(name, val);
        if (name.startsWith('data-')) {
          el.attributes.set(name, val);
        }
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClosing) stack.push(el);
    } else if (match[5]) {
      const top = stack[stack.length - 1];
      const text = decodeHtmlEntities(match[5]);
      if (top.children.length === 0) {
        (top as unknown as { _textContent: string })._textContent += text;
      }
    }
  }
}

function installTestDom(opts: { width?: number; height?: number } = {}) {
  const g = globalThis as Record<string, unknown>;
  const prev = {
    document: g.document,
    window: g.window,
    localStorage: g.localStorage,
    HTMLElement: g.HTMLElement,
    Element: g.Element,
    ResizeObserver: g.ResizeObserver,
    requestAnimationFrame: g.requestAnimationFrame,
    cancelAnimationFrame: g.cancelAnimationFrame,
    Event: g.Event,
    KeyboardEvent: g.KeyboardEvent,
  };

  const storageMap = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
    setItem: (k: string, v: string) => storageMap.set(k, String(v)),
    removeItem: (k: string) => storageMap.delete(k),
    clear: () => storageMap.clear(),
    get length() {
      return storageMap.size;
    },
    key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
  };

  const docEl = new DomElement('html');
  const headEl = new DomElement('head');
  const bodyEl = new DomElement('body');
  docEl.appendChild(headEl);
  docEl.appendChild(bodyEl);

  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const observerInstances: Array<{
    callback: () => void;
    targets: Set<unknown>;
    disconnected: boolean;
  }> = [];

  class FakeResizeObserver {
    private rec: { callback: () => void; targets: Set<unknown>; disconnected: boolean };
    constructor(cb: () => void) {
      this.rec = { callback: cb, targets: new Set(), disconnected: false };
      observerInstances.push(this.rec);
    }
    observe(target: unknown): void {
      this.rec.targets.add(target);
    }
    unobserve(target: unknown): void {
      this.rec.targets.delete(target);
    }
    disconnect(): void {
      this.rec.disconnected = true;
      this.rec.targets.clear();
    }
  }

  const fakeDoc = {
    documentElement: docEl,
    head: headEl,
    body: bodyEl,
    activeElement: null as unknown,
    createElement: (tag: string) => new DomElement(tag),
    createDocumentFragment: () => new DomElement('#FRAGMENT'),
    getElementById: (id: string) => docEl.querySelector(`#${id}`),
    querySelector: (sel: string) => docEl.querySelector(sel),
    querySelectorAll: (sel: string) => docEl.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWin = {
    innerWidth: opts.width ?? 1280,
    innerHeight: opts.height ?? 800,
    devicePixelRatio: 1,
    location: { href: 'http://localhost/', pathname: '/', search: '', hash: '' },
    history: {
      state: null,
      replaceState: (_s: unknown, _t: string, url: string) => {
        const idx = url.indexOf('#');
        fakeWin.location.hash = idx >= 0 ? url.slice(idx) : '';
      },
    },
    matchMedia: (q: string) => ({
      matches: q.includes('820') ? (fakeWin.innerWidth <= 820) : false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    getComputedStyle: () => ({ flexDirection: fakeWin.innerWidth <= 820 ? 'column' : 'row' }),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type);
      if (list) winListeners.set(type, list.filter((f) => f !== fn));
    },
    dispatchEvent: (ev: Record<string, unknown>) => {
      const type = String(ev.type);
      let defaultPrevented = false;
      const eventObj = {
        ...ev,
        type,
        defaultPrevented: false,
        preventDefault: () => {
          defaultPrevented = true;
          eventObj.defaultPrevented = true;
        },
        stopPropagation: () => {},
      };
      for (const fn of [...(winListeners.get(type) ?? [])]) fn(eventObj);
      return !defaultPrevented;
    },
    setTimeout,
    clearTimeout,
  };

  g.localStorage = fakeStorage;
  g.document = fakeDoc;
  g.window = fakeWin;
  g.HTMLElement = DomElement;
  g.Element = DomElement;
  g.ResizeObserver = FakeResizeObserver;
  g.requestAnimationFrame = (cb: () => void) => {
    cb();
    return 1;
  };
  g.cancelAnimationFrame = () => {};
  g.Event = class FakeEvent {
    type: string;
    bubbles: boolean;
    constructor(type: string, init?: { bubbles?: boolean }) {
      this.type = type;
      this.bubbles = Boolean(init?.bubbles);
    }
  };
  g.KeyboardEvent = class FakeKeyboardEvent {
    type: string;
    key: string;
    bubbles: boolean;
    cancelable: boolean;
    defaultPrevented = false;
    constructor(type: string, init?: { key?: string; bubbles?: boolean; cancelable?: boolean }) {
      this.type = type;
      this.key = init?.key ?? '';
      this.bubbles = Boolean(init?.bubbles);
      this.cancelable = Boolean(init?.cancelable);
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
    stopPropagation() {}
  };

  return {
    docEl,
    bodyEl,
    fakeWin,
    observerInstances,
    restore: () => {
      g.document = prev.document;
      g.window = prev.window;
      g.localStorage = prev.localStorage;
      g.HTMLElement = prev.HTMLElement;
      g.Element = prev.Element;
      g.ResizeObserver = prev.ResizeObserver;
      g.requestAnimationFrame = prev.requestAnimationFrame;
      g.cancelAnimationFrame = prev.cancelAnimationFrame;
      g.Event = prev.Event;
      g.KeyboardEvent = prev.KeyboardEvent;
    },
  };
}

describe('Issue #1719 R7 ui.shell behavioral DOM and layout fixes', () => {
  it('1. StatusBar Axis XY button cycles FitsWorkspace projection axis (xy -> xz -> yz -> xy) and updates labels', () => {
    const dom = installTestDom();
    const prevWs = workspaceRouter.getActive();
    let statusBar: StatusBar | null = null;
    let fitsWs: FitsWorkspace | null = null;
    try {
      workspaceRouter.setActive('fits', { updateUrl: false });
      statusBar = new StatusBar({
        onCycleProjectionAxis: (nextAxis) => fitsWs?.setAxis(nextAxis),
      });
      fitsWs = new FitsWorkspace({
        onStatusChange: (mapState) => statusBar?.setMap2DState(mapState),
      });
      statusBar.setMap2DState(fitsWs.getStatusSnapshot());
      dom.bodyEl.appendChild(fitsWs.el as unknown as DomElement);
      dom.bodyEl.appendChild(statusBar.el as unknown as DomElement);

      const getAxisBtn = () =>
        (statusBar!.el as unknown as DomElement).querySelector('[data-sb-cmd="cycle-axis"]')!;
      const getCheckedAxisPill = () =>
        (fitsWs!.el as unknown as DomElement)
          .querySelectorAll('[data-slot="axis-select"] [data-axis]')
          .find((b) => b.getAttribute('aria-checked') === 'true')?.dataset.axis;

      assert.equal(getCheckedAxisPill(), 'xy');
      assert.match(getAxisBtn().textContent, /Axis XY/);

      getAxisBtn().click();
      assert.equal(getCheckedAxisPill(), 'xz');
      assert.equal(fitsWs.getStatusSnapshot().axis, 'XZ');
      assert.match(getAxisBtn().textContent, /Axis XZ/);

      getAxisBtn().click();
      assert.equal(getCheckedAxisPill(), 'yz');
      assert.equal(fitsWs.getStatusSnapshot().axis, 'YZ');
      assert.match(getAxisBtn().textContent, /Axis YZ/);

      getAxisBtn().click();
      assert.equal(getCheckedAxisPill(), 'xy');
      assert.equal(fitsWs.getStatusSnapshot().axis, 'XY');
      assert.match(getAxisBtn().textContent, /Axis XY/);
    } finally {
      fitsWs?.destroy();
      statusBar?.destroy();
      workspaceRouter.setActive(prevWs, { updateUrl: false });
      dom.restore();
    }
  });

  it('2. <=820px ScaleRail expanded drawer elevates above pane toolbars and popovers without exceeding menus/floating windows', () => {
    const studioCss = src('styles/studio.css');
    const drawerZMatch = studioCss.match(/--z-drawer:\s*(\d+);/);
    const menuZMatch = studioCss.match(/--z-menu:\s*(\d+);/);
    const floatingZMatch = studioCss.match(/--z-floating:\s*(\d+);/);
    assert.ok(drawerZMatch && menuZMatch && floatingZMatch);
    const zDrawer = Number(drawerZMatch[1]);
    const zMenu = Number(menuZMatch[1]);
    const zFloating = Number(floatingZMatch[1]);

    const idx = studioCss.indexOf('@media (max-width: 820px)');
    assert.ok(idx >= 0, '@media (max-width: 820px) must exist in studio.css');
    const narrowBlock = studioCss.slice(idx);
    const expandedRailMatch = narrowBlock.match(/\.scale-rail:not\(\.collapsed\)\s*\{([^}]*)\}/);
    assert.ok(expandedRailMatch, 'Expected .scale-rail:not(.collapsed) rule inside @media (max-width: 820px)');
    assert.match(expandedRailMatch[1], /z-index:\s*var\(--z-drawer,\s*80\);/);

    // Verify zDrawer outranks pane toolbars/popovers (22-40) and stays below menus (90) & floating windows (120)
    assert.ok(zDrawer > 40, '--z-drawer must exceed .tng-info-popover (40) and pane toolbars (22-25)');
    assert.ok(zDrawer < zMenu && zMenu < zFloating);

    // Also verify split-pane min-height in <=820px fits 2x on short landscape viewports (844x390)
    const splitPaneMatch = narrowBlock.match(/\.split-pane\s*\{([^}]*)\}/);
    assert.ok(splitPaneMatch);
    const minHeightMatch = splitPaneMatch[1].match(/min-height:\s*(\d+)px;/);
    assert.ok(minHeightMatch);
    assert.ok(Number(minHeightMatch[1]) <= 120, '2x split-pane min-height must fit short 390px viewports');
  });

  it('3. FloatingWindowManager computeSnapRect, getDefaultViewport mobile header inset, and narrow titlebar close control', () => {
    // (a) computeSnapRect clamps minWidth/minHeight to available viewport space
    const mobileVp = { width: 390, height: 844, topInset: 48, bottomInset: 56, sideInset: 12 };
    const maxMobile = computeSnapRect('maximize', mobileVp, 520, 380);
    assert.equal(maxMobile.x, 12);
    assert.ok(maxMobile.x + maxMobile.width <= 390 - 12, `Maximize overflowed 390px: ${JSON.stringify(maxMobile)}`);
    assert.ok(maxMobile.y + maxMobile.height <= 844 - 56);

    for (const zone of ['left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const) {
      const r = computeSnapRect(zone, mobileVp, 520, 380);
      assert.ok(r.x >= 12 && r.x + r.width <= 390 - 12, `${zone} overflowed horizontally: ${JSON.stringify(r)}`);
      assert.ok(r.y >= 48 && r.y + r.height <= 844 - 56, `${zone} overflowed vertically: ${JSON.stringify(r)}`);
    }

    const shortVp = { width: 600, height: 320, topInset: 48, bottomInset: 56, sideInset: 12 };
    const maxShort = computeSnapRect('maximize', shortVp, 520, 380);
    assert.equal(maxShort.y, 48);
    assert.ok(maxShort.y + maxShort.height <= 320 - 56, `Maximize overflowed 320px height: ${JSON.stringify(maxShort)}`);

    // (b) getDefaultViewport measures wrapped mobile .top-header height (~69px)
    const dom = installTestDom({ width: 390, height: 844 });
    let mgr: FloatingWindowManager | null = null;
    try {
      const headerEl = new DomElement('header');
      headerEl.classList.add('top-header');
      headerEl.rectOverride = { top: 0, bottom: 69, left: 0, right: 390, width: 390, height: 69 };
      dom.bodyEl.appendChild(headerEl);

      mgr = new FloatingWindowManager({ syncStore: false });
      const handle = mgr.openWindow({
        id: 'docs-portal',
        title: 'HaloSight Documentation',
        badge: 'Very Long External Astrophysical Code Badge Name That Would Clip Controls',
        content: 'docs',
        width: 980,
        height: 680,
        minWidth: 520,
        minHeight: 380,
      });
      const snap = handle.getSnapshot();
      assert.ok(snap);
      assert.ok(snap.rect.y >= 69, `Expected window top >= 69px mobile header, got ${snap.rect.y}`);
      assert.ok(snap.rect.x + snap.rect.width <= 390, `Expected window right <= 390, got ${snap.rect.x + snap.rect.width}`);

      const winDom = dom.bodyEl.querySelector('[data-floating-window-id="docs-portal"]')!;
      const closeBtn = winDom.querySelector('[data-action="close"]')!;
      assert.ok(winDom.querySelector('.cgs-fw-title-group'));
      assert.ok(winDom.querySelector('.cgs-fw-badge'));
      assert.ok(winDom.querySelector('.cgs-fw-controls'));
      closeBtn.click();
      assert.equal(mgr.listWindows().length, 0, 'Close button remains clickable and closes window');
    } finally {
      mgr?.dispose();
      dom.restore();
    }

    // (c) CSS rules prevent .cgs-fw-badge from pushing .cgs-fw-controls past overflow: hidden
    const fwCss = src('styles/floating-windows.css');
    assert.match(fwCss, /\.cgs-fw-title-group\s*\{[^}]*overflow:\s*hidden;/s);
    assert.match(fwCss, /\.cgs-fw-badge\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*140px;[^}]*overflow:\s*hidden;/s);
    assert.doesNotMatch(fwCss, /\.cgs-fw-badge\s*\{[^}]*flex-shrink:\s*0;/s);
  });

  it('4. TopHeader gates View pane checkmarks on 2D Maps/Studio, routes pane toggles accurately, deduplicates Help shortcuts, and suppresses close-sound on menu item clicks', async () => {
    const dom = installTestDom();
    const prevWs = workspaceRouter.getActive();
    const prevLayout = store.get().layoutMode;
    const origPlay = uisfx.play.bind(uisfx);
    const playedSounds: string[] = [];
    uisfx.play = ((cue: Parameters<typeof uisfx.play>[0]) => {
      playedSounds.push(cue);
    }) as typeof uisfx.play;

    let header: TopHeader | null = null;
    try {
      const selectedWorkspaces: string[] = [];
      let exportFigureCalls = 0;
      let exportSessionCalls = 0;
      let copyLinkCalls = 0;
      let openShortcutsCalls = 0;

      store.patch({ layoutMode: '3d' });
      workspaceRouter.setActive('fits', { updateUrl: false });

      header = new TopHeader({
        onRecenter: () => {},
        onExportCsv: () => {},
        onSavePng: () => {},
        onToggleHandsFree: () => {},
        onSelectWorkspace: (ws) => {
          selectedWorkspaces.push(ws);
          workspaceRouter.setActive(ws, { updateUrl: false });
        },
        onExportFigure: () => {
          exportFigureCalls += 1;
        },
        onExportSession: () => {
          exportSessionCalls += 1;
        },
        onCopyLink: () => {
          copyLinkCalls += 1;
        },
        onOpenShortcuts: () => {
          openShortcutsCalls += 1;
        },
      });
      dom.bodyEl.appendChild(header.el as unknown as DomElement);

      const hEl = header.el as unknown as DomElement;
      const toggle3d = hEl.querySelector('[data-cmd="toggle-3d-pane"]')!;
      const toggleSpectra = hEl.querySelector('[data-cmd="toggle-spectra-pane"]')!;

      // On 2D Maps (fits), neither 3D Viewport nor Spectra Pane is visible -> both unchecked
      assert.equal(toggle3d.getAttribute('aria-checked'), 'false');
      assert.equal(hEl.querySelector('[data-check="pane3d"]')!.textContent, '');
      assert.equal(toggleSpectra.getAttribute('aria-checked'), 'false');
      assert.equal(hEl.querySelector('[data-check="paneSpectra"]')!.textContent, '');

      // Clicking 3D Viewport from fits navigates to cgm (not spectra)
      toggle3d.click();
      assert.deepEqual(selectedWorkspaces, ['cgm']);
      assert.equal(toggle3d.getAttribute('aria-checked'), 'true');

      // On Studio, clicking Spectra Pane navigates to spectra
      workspaceRouter.setActive('studio', { updateUrl: false });
      assert.equal(toggle3d.getAttribute('aria-checked'), 'false');
      assert.equal(toggleSpectra.getAttribute('aria-checked'), 'false');
      toggleSpectra.click();
      assert.deepEqual(selectedWorkspaces, ['cgm', 'spectra']);
      assert.equal(toggleSpectra.getAttribute('aria-checked'), 'true');
      assert.equal(toggle3d.getAttribute('aria-checked'), 'false');

      // Unique labels in Help dropdown (no duplicate "Keyboard Shortcuts")
      const helpLabels = hEl
        .querySelectorAll('[data-dropdown="help"] .menu-option')
        .map((btn) => (btn.querySelector('span')?.textContent ?? btn.textContent).trim());
      assert.equal(new Set(helpLabels).size, helpLabels.length, `Duplicate labels in Help menu: ${helpLabels.join(', ')}`);

      // Pressing Escape while lazy CSS is still resolving cancels pendingMenu and restores focus
      const fileTrigger = hEl.querySelector('[data-menu="file"]')!;
      fileTrigger.click();
      dom.fakeWin.dispatchEvent({ type: 'keydown', key: 'Escape' });
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(fileTrigger.getAttribute('aria-expanded'), 'false', 'Escape during pendingMenu must prevent delayed open');

      // Clicking File/Help menu items opens the menu cleanly and does NOT play popover-close
      fileTrigger.click();
      // Wait microtask for lazy CSS promise in TopHeader
      await Promise.resolve();
      await Promise.resolve();
      playedSounds.length = 0;

      hEl.querySelector('[data-cmd="export-figure"]')!.click();
      assert.equal(exportFigureCalls, 1);
      assert.ok(!playedSounds.includes('popover-close'), 'Menu option click must not play popover-close');

      fileTrigger.click();
      await Promise.resolve();
      playedSounds.length = 0;
      hEl.querySelector('[data-cmd="export-session"]')!.click();
      assert.equal(exportSessionCalls, 1);
      assert.ok(!playedSounds.includes('popover-close'));

      fileTrigger.click();
      await Promise.resolve();
      playedSounds.length = 0;
      hEl.querySelector('[data-cmd="copy-link"]')!.click();
      assert.equal(copyLinkCalls, 1);
      assert.ok(!playedSounds.includes('popover-close'));

      const helpTrigger = hEl.querySelector('[data-menu="help"]')!;
      helpTrigger.click();
      await Promise.resolve();
      playedSounds.length = 0;
      hEl.querySelector('[data-cmd="open-shortcuts"]')!.click();
      assert.equal(openShortcutsCalls, 1);
      assert.ok(!playedSounds.includes('popover-close'));

      // Dynamically appended .menu-option inside .menu-dropdown also closes menu without popover-close sound
      const fileDropdown = hEl.querySelector('[data-dropdown="file"]')!;
      const dynamicBtn = new DomElement('button');
      dynamicBtn.classList.add('menu-option');
      dynamicBtn.setAttribute('role', 'menuitem');
      dynamicBtn.dataset.cmd = 'copy-link';
      fileDropdown.appendChild(dynamicBtn);
      fileTrigger.click();
      await Promise.resolve();
      playedSounds.length = 0;
      dynamicBtn.click();
      assert.equal(copyLinkCalls, 2);
      assert.ok(!playedSounds.includes('popover-close'), 'Delegated .menu-dropdown click must suppress popover-close');
    } finally {
      uisfx.play = origPlay;
      header?.destroy();
      store.patch({ layoutMode: prevLayout });
      workspaceRouter.setActive(prevWs, { updateUrl: false });
      dom.restore();
    }
  });

  it('5. Lifecycle & layout fixes: StudioWorkspace ResizeObserver cleanup, SplitPane blur cleanup, WorkspaceBar resize tracking, and ScaleRail disabled favorites guard', () => {
    const dom = installTestDom();
    const prevWs = workspaceRouter.getActive();
    const prevLayout = store.get().layoutMode;
    const prevSuite = store.get().suiteFilter;

    let studio: StudioWorkspace | null = null;
    let split: SplitPane | null = null;
    let wsBar: WorkspaceBar | null = null;
    let rail: ScaleRail | null = null;
    try {
      // (a) StudioWorkspace.destroy() disconnects swipe-pill ResizeObserver
      const beforeObs = dom.observerInstances.length;
      studio = new StudioWorkspace({ actions: {} as never });
      dom.bodyEl.appendChild(studio.el as unknown as DomElement);
      const afterMountObs = dom.observerInstances.length;
      assert.ok(afterMountObs > beforeObs, 'StudioWorkspace must attach swipe-pill ResizeObserver');
      const catsObs = dom.observerInstances.slice(beforeObs);
      assert.ok(catsObs.some((o) => !o.disconnected));
      studio.destroy();
      assert.ok(catsObs.every((o) => o.disconnected), 'StudioWorkspace.destroy() must disconnect catsEl ResizeObserver');
      studio = null;

      // (b) SplitPane clears .is-dragging when window blurs mid-drag
      const left = new DomElement('div') as unknown as HTMLElement;
      const right = new DomElement('div') as unknown as HTMLElement;
      workspaceRouter.setActive('cgm', { updateUrl: false });
      store.patch({ layoutMode: 'split' });
      split = new SplitPane(left, right);
      dom.bodyEl.appendChild(split.el as unknown as DomElement);
      const splitDom = split.el as unknown as DomElement;
      const divider = splitDom.querySelector('.split-divider')!;
      divider.dispatchEvent({ type: 'pointerdown', bubbles: true, cancelable: true });
      assert.equal(splitDom.classList.contains('is-dragging'), true);
      dom.fakeWin.dispatchEvent({ type: 'blur' });
      assert.equal(splitDom.classList.contains('is-dragging'), false, 'window.blur must clear .is-dragging');
      assert.equal(divider.classList.contains('dragging'), false);

      // (c) WorkspaceBar repositions indicator on ResizeObserver & window resize, and disconnects on destroy
      const obsBeforeBar = dom.observerInstances.length;
      wsBar = new WorkspaceBar({
        onSelectWorkspace: () => {},
        onPopOutWorkspace: () => {},
      });
      const wsDom = wsBar.el as unknown as DomElement;
      const cgmTab = wsDom.querySelector('[data-workspace="cgm"]')!;
      const indicator = wsDom.querySelector('[data-slot="tab-indicator"]')!;
      cgmTab.offsetWidth = 112;
      cgmTab.offsetLeft = 4;
      dom.fakeWin.dispatchEvent({ type: 'resize' });
      assert.equal(indicator.style.width, '112px');
      assert.equal(indicator.style.transform, 'translateX(4px)');
      const barObservers = dom.observerInstances.slice(obsBeforeBar);
      assert.ok(barObservers.length >= 1, 'WorkspaceBar must attach ResizeObserver');
      wsBar.destroy();
      assert.ok(barObservers.every((o) => o.disconnected), 'WorkspaceBar.destroy() must disconnect ResizeObserver');
      wsBar = null;

      // (d) ScaleRail disabled favorites click leaves explore active
      store.patch({ suiteFilter: 'ALL' });
      rail = new ScaleRail({});
      dom.bodyEl.appendChild(rail.el as unknown as DomElement);
      const railDom = rail.el as unknown as DomElement;
      const exploreBtn = railDom.querySelector('[data-activity="explore"]')!;
      const favBtn = railDom.querySelector('[data-activity="favorites"]')!;
      assert.equal(favBtn.getAttribute('aria-disabled'), 'true');
      assert.equal(exploreBtn.classList.contains('active'), true);
      favBtn.click();
      assert.equal(exploreBtn.classList.contains('active'), true, 'explore must stay active when favorites is disabled');
      assert.equal(favBtn.classList.contains('active'), false, 'disabled favorites must not become visually active');
      assert.equal(favBtn.getAttribute('aria-pressed'), 'false');
    } finally {
      studio?.destroy();
      split?.destroy();
      wsBar?.destroy();
      rail?.destroy();
      store.patch({ layoutMode: prevLayout, suiteFilter: prevSuite });
      workspaceRouter.setActive(prevWs, { updateUrl: false });
      dom.restore();
    }
  });
});
