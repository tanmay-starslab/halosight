/**
 * Minimal DOM stand-in for driving the real CommandPalette in Node (no jsdom dependency).
 * It covers only what CommandPalette and ModalFocusTrap touch: elements, attributes,
 * classList, listeners with bubbling, and selector lookups on the palette template.
 * shortcut: querySelector returns one stub child per selector, upgrade to jsdom if a test needs real parsing.
 */

type Listener = (e: FakeEvent) => void;

export interface FakeEvent {
  type: string;
  key?: string;
  keyCode?: number;
  isComposing?: boolean;
  shiftKey?: boolean;
  target: FakeElement | null;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

export class FakeElement {
  tagName: string;
  id = '';
  type = '';
  value = '';
  textContent = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  offsetParent: unknown = {};
  isConnected = true;
  hidden = false;
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Listener[]>();
  private stubs = new Map<string, FakeElement>();
  private html = '';
  private classes = new Set<string>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get className(): string {
    return [...this.classes].join(' ');
  }
  set className(v: string) {
    this.classes = new Set(v.split(/\s+/).filter(Boolean));
  }
  classList = {
    toggle: (c: string, force?: boolean): boolean => {
      const on = force ?? !this.classes.has(c);
      if (on) this.classes.add(c);
      else this.classes.delete(c);
      return on;
    },
    contains: (c: string): boolean => this.classes.has(c),
    add: (c: string): void => void this.classes.add(c),
    remove: (c: string): void => void this.classes.delete(c),
  };

  get innerHTML(): string {
    return this.html;
  }
  set innerHTML(v: string) {
    this.html = v;
    for (const c of this.children) c.parent = null;
    this.children = [];
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.tagName === '#FRAGMENT') {
      for (const c of child.children) {
        c.parent = this;
        this.children.push(c);
      }
      child.children = [];
    } else {
      child.parent = this;
      this.children.push(child);
    }
    return child;
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  insertBefore(child: FakeElement, ref: FakeElement | null): FakeElement {
    child.remove();
    const at = ref ? this.children.indexOf(ref) : -1;
    child.parent = this;
    if (at < 0) this.children.push(child);
    else this.children.splice(at, 0, child);
    return child;
  }
  contains(other: unknown): boolean {
    for (let n = other as FakeElement | null; n; n = n.parent) if (n === this) return true;
    return false;
  }

  /** Template lookups (`.palette-input`, `[data-slot="results"]`) get one stable stub child each. */
  querySelector(sel: string): FakeElement {
    let el = this.stubs.get(sel);
    if (!el) {
      el = new FakeElement(sel === '.palette-input' ? 'input' : 'div');
      el.parent = this;
      this.stubs.set(sel, el);
    }
    return el;
  }
  /** Class selectors only (`.palette-row`); anything else matches nothing. */
  querySelectorAll(sel: string): FakeElement[] {
    if (!sel.startsWith('.') || /[\s,[:]/.test(sel)) return [];
    const cls = sel.slice(1);
    const out: FakeElement[] = [];
    const walk = (n: FakeElement): void => {
      for (const c of n.children) {
        if (c.classList.contains(cls)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  /** Dispatch with bubbling through parents, honouring stopPropagation. */
  dispatch(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
    const ev: FakeEvent = {
      type,
      target: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      stopImmediatePropagation() {
        this.propagationStopped = true;
      },
      ...init,
    };
    for (let n: FakeElement | null = this; n && !ev.propagationStopped; n = n.parent) {
      for (const fn of n.listeners.get(type) ?? []) fn(ev);
    }
    return ev;
  }
  focus(): void {
    fakeDocument.activeElement = this;
  }
  scrollIntoView(): void {}
}

const fakeDocument = {
  activeElement: null as FakeElement | null,
  body: new FakeElement('body'),
  documentElement: new FakeElement('html'),
  createElement: (tag: string) => new FakeElement(tag),
  createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
  createDocumentFragment: () => new FakeElement('#fragment'),
  addEventListener: () => {},
  removeEventListener: () => {},
};

/** Installs the fake `document`, `HTMLElement` and `requestAnimationFrame` globals once. */
export function installFakeDom(): void {
  const g = globalThis as Record<string, unknown>;
  if (g.document) return;
  g.document = fakeDocument;
  g.HTMLElement = FakeElement;
  g.requestAnimationFrame = (cb: () => void) => {
    cb();
    return 0;
  };
}

/** Row titles, subtitles and group headers in display order, read from the rendered results list. */
export function renderedResults(resultsEl: FakeElement): {
  titles: string[];
  subtitles: string[];
  headers: string[];
} {
  const titles: string[] = [];
  const subtitles: string[] = [];
  const headers: string[] = [];
  for (const c of resultsEl.children) {
    if (c.classList.contains('palette-group-title')) headers.push(c.textContent);
    if (c.classList.contains('palette-row')) {
      const m = /palette-row-title">([^<]*)</.exec(c.innerHTML);
      titles.push(m ? decodeEntities(m[1]) : '');
      const sub = /palette-row-sub[^"]*">([^<]*)</.exec(c.innerHTML);
      subtitles.push(sub ? decodeEntities(sub[1]) : '');
    }
  }
  return { titles, subtitles, headers };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}
