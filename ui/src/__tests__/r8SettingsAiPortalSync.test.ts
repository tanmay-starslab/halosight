import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { AgentDashboardModal } from '../components/AgentDashboardModal';
import { ManagedEnvsSection } from '../components/ManagedEnvsSection';
import { SettingsModal } from '../components/SettingsModal';
import { Viewport3D } from '../components/Viewport3D';
import { completePendingOpenRouterOAuth, storePkceVerifier } from '../lib/aiAuth';
import {
  getPreferLocalOfflinePacks,
  setPreferLocalOfflinePacks,
} from '../lib/offlineDataPacks';
import { UnifiedTooltipController } from '../lib/unifiedTooltip';
import {
  SETTINGS_STORAGE_KEY,
  SettingsStore,
  clearAllAiProviderApiKeys,
  clearAiProviderApiKey,
  getAiProviderApiKey,
  getAiSessionApiKey,
  migratePersistedSettings,
  setAiProviderApiKey,
  settingsStore,
} from '../state/settingsStore';
import { resolveInitialWorkspace, store } from '../state/store';
import {
  resetTngKeyStateForTests,
  setTngRememberSessionEnabled,
  setTngSessionApiKey,
} from '../state/tngKey';

const VOID_TAGS = new Set(['INPUT', 'BR', 'HR', 'IMG', 'META', 'LINK', 'SOURCE', 'WBR']);

function toCamelCase(kebab: string): string {
  return kebab.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

class MiniDomElement {
  readonly nodeType = 1;
  tagName: string;
  id = '';
  className = '';
  dataset: Record<string, string> = {};
  style: Record<string, unknown> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  attributes = new Map<string, string>();
  children: MiniDomElement[] = [];
  parentNode: MiniDomElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  tabIndex = 0;
  hidden = false;
  disabled = false;
  readOnly = false;
  checked = false;
  selected = false;
  value = '';
  type = '';
  src = '';
  href = '';
  rel = '';
  alt = '';
  placeholder = '';
  autocomplete = '';
  spellcheck = false;
  required = false;
  contentWindow: Record<string, unknown> | null = null;
  files: FileList | Array<{ text: () => Promise<string> }> | null = null;
  options: MiniDomElement[] = [];
  private _ownText = '';
  private _innerHTML = '';

  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => boolean;
    contains: (cls: string) => boolean;
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const styleProps = new Map<string, string>();
    this.style = {
      setProperty: (k: string, v: string) => styleProps.set(k, v),
      removeProperty: (k: string) => styleProps.delete(k),
    };
    this.classList = {
      add: (...cls: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const c of cls) set.add(c);
        this.className = Array.from(set).join(' ');
      },
      remove: (...cls: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const c of cls) set.delete(c);
        this.className = Array.from(set).join(' ');
      },
      toggle: (cls: string, force?: boolean) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        const next = force !== undefined ? force : !set.has(cls);
        if (next) set.add(cls);
        else set.delete(cls);
        this.className = Array.from(set).join(' ');
        return next;
      },
      contains: (cls: string) => this.className.split(/\s+/).filter(Boolean).includes(cls),
    };
  }

  get parentElement(): MiniDomElement | null {
    return this.parentNode;
  }

  get isConnected(): boolean {
    let cur: MiniDomElement | null = this;
    while (cur) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._ownText;
    return this._ownText + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._ownText = String(val ?? '');
    this.children = [];
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(html: string) {
    this._innerHTML = html;
    this._ownText = '';
    this.children = [];
    this.options = [];
    parseHtmlInto(html, this);
    if (this.tagName === 'SELECT') {
      this.options = this.querySelectorAll('option');
      const sel = this.options.find((o) => o.selected) ?? this.options[0];
      if (sel && !this.value) this.value = sel.value || sel.textContent;
    }
  }

  append(...nodes: Array<MiniDomElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this._ownText += node;
      } else {
        this.appendChild(node);
      }
    }
  }

  appendChild<T extends MiniDomElement>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild<T extends MiniDomElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    const val = String(value);
    this.attributes.set(name, val);
    if (name === 'id') this.id = val;
    else if (name === 'class') this.className = val;
    else if (name === 'hidden') this.hidden = val !== 'false';
    else if (name === 'disabled') this.disabled = val !== 'false';
    else if (name === 'checked') this.checked = val !== 'false';
    else if (name === 'selected') this.selected = val !== 'false';
    else if (name === 'value') this.value = val;
    else if (name === 'type') this.type = val;
    else if (name === 'src') this.src = val;
    else if (name === 'href') this.href = val;
    else if (name.startsWith('data-')) {
      this.dataset[toCamelCase(name.slice(5))] = val;
    }
  }

  getAttribute(name: string): string | null {
    if (name === 'id' && this.id) return this.id;
    if (name === 'class' && this.className) return this.className;
    if (name === 'src' && this.src) return this.src;
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    if (name === 'hidden' && this.hidden) return true;
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'hidden') this.hidden = false;
    else if (name === 'disabled') this.disabled = false;
    else if (name.startsWith('data-')) {
      delete this.dataset[toCamelCase(name.slice(5))];
    }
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

  dispatchEvent(ev: Record<string, unknown> & { type: string }): boolean {
    const eventObj = {
      preventDefault: () => {},
      stopPropagation: () => {},
      target: this,
      currentTarget: this,
      ...ev,
    };
    let cur: MiniDomElement | null = this;
    while (cur) {
      for (const fn of cur.listeners.get(ev.type) ?? []) {
        fn(eventObj);
      }
      cur = cur.parentNode;
    }
    return true;
  }

  click(): void {
    this.dispatchEvent({ type: 'click', target: this });
  }

  focus(): void {
    if (typeof document !== 'undefined') {
      (document as unknown as { activeElement: unknown }).activeElement = this;
    }
  }

  select(): void {}

  contains(other: unknown): boolean {
    let cur = other as MiniDomElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 20, top: 20, right: 120, bottom: 50, width: 100, height: 30 };
  }

  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .some((part) => matchesCompound(this, part));
  }

  closest(selector: string): MiniDomElement | null {
    let cur: MiniDomElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector(selector: string): MiniDomElement | null {
    const all = this.querySelectorAll(selector);
    return all[0] ?? null;
  }

  querySelectorAll(selector: string): MiniDomElement[] {
    const parts = selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const out: MiniDomElement[] = [];
    const seen = new Set<MiniDomElement>();
    const walk = (node: MiniDomElement) => {
      for (const ch of node.children) {
        if (parts.some((p) => matchesDescendant(ch, p, this)) && !seen.has(ch)) {
          seen.add(ch);
          out.push(ch);
        }
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
}

function matchesCompound(el: MiniDomElement, compound: string): boolean {
  let rest = compound.trim();
  if (!rest) return false;
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const tokenRe = /(#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\])/g;
  let consumed = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(rest)) !== null) {
    if (m.index !== consumed) return false;
    consumed += m[0].length;
    if (m[2]) {
      if (el.id !== m[2]) return false;
    } else if (m[3]) {
      if (!el.classList.contains(m[3])) return false;
    } else if (m[4]) {
      const attr = m[4].trim();
      const expected = m[5] ?? m[6] ?? m[7];
      if (expected === undefined) {
        if (!el.hasAttribute(attr)) return false;
      } else if (el.getAttribute(attr) !== expected) {
        return false;
      }
    }
  }
  return consumed === rest.length;
}

function matchesDescendant(el: MiniDomElement, selector: string, boundary: MiniDomElement): boolean {
  const segs = selector.trim().split(/\s+/).filter(Boolean);
  if (segs.length === 0) return false;
  if (!matchesCompound(el, segs[segs.length - 1])) return false;
  let cur = el.parentNode;
  for (let i = segs.length - 2; i >= 0; i--) {
    while (cur && cur !== boundary && !matchesCompound(cur, segs[i])) {
      cur = cur.parentNode;
    }
    if (!cur || (cur === boundary && !matchesCompound(cur, segs[i]))) return false;
    cur = cur.parentNode;
  }
  return true;
}

function parseHtmlInto(html: string, root: MiniDomElement): void {
  const stack: MiniDomElement[] = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    if (m[1]) {
      const closing = m[1].toUpperCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === closing) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toUpperCase();
      const el = new MiniDomElement(tag);
      const attrsRaw = m[3] ?? '';
      const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrsRaw)) !== null) {
        const name = am[1];
        const rawVal = am[2] ?? am[3] ?? am[4];
        const val = rawVal !== undefined ? decodeBasicEntities(rawVal) : '';
        el.setAttribute(name, val);
      }
      stack[stack.length - 1].appendChild(el);
      const selfClosing = m[4] === '/' || VOID_TAGS.has(tag);
      if (!selfClosing) {
        stack.push(el);
      }
    } else if (m[5]) {
      const txt = decodeBasicEntities(m[5]);
      const parent = stack[stack.length - 1];
      if (parent.children.length === 0) {
        parent.append(txt);
      }
    }
  }
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

function installTestEnv(options: { search?: string; hash?: string; origin?: string } = {}) {
  const prev = {
    window: (globalThis as Record<string, unknown>).window,
    document: (globalThis as Record<string, unknown>).document,
    localStorage: (globalThis as Record<string, unknown>).localStorage,
    sessionStorage: (globalThis as Record<string, unknown>).sessionStorage,
    fetch: (globalThis as Record<string, unknown>).fetch,
    CustomEvent: (globalThis as Record<string, unknown>).CustomEvent,
    MessageEvent: (globalThis as Record<string, unknown>).MessageEvent,
    Element: (globalThis as Record<string, unknown>).Element,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    HTMLButtonElement: (globalThis as Record<string, unknown>).HTMLButtonElement,
    HTMLInputElement: (globalThis as Record<string, unknown>).HTMLInputElement,
    HTMLSelectElement: (globalThis as Record<string, unknown>).HTMLSelectElement,
    HTMLIFrameElement: (globalThis as Record<string, unknown>).HTMLIFrameElement,
    MutationObserver: (globalThis as Record<string, unknown>).MutationObserver,
    requestAnimationFrame: (globalThis as Record<string, unknown>).requestAnimationFrame,
    cancelAnimationFrame: (globalThis as Record<string, unknown>).cancelAnimationFrame,
  };

  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();

  const htmlEl = new MiniDomElement('html');
  const headEl = new MiniDomElement('head');
  const bodyEl = new MiniDomElement('body');
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const origin = options.origin ?? 'http://localhost:5173';
  const search = options.search ?? '';
  const hash = options.hash ?? '';

  class FakeCustomEvent<T = unknown> {
    type: string;
    detail: T;
    constructor(type: string, init?: { detail?: T }) {
      this.type = type;
      this.detail = (init?.detail ?? null) as T;
    }
  }

  class FakeMessageEvent {
    type: string;
    data: unknown;
    origin: string;
    source: unknown;
    constructor(type: string, init?: { data?: unknown; origin?: string; source?: unknown }) {
      this.type = type;
      this.data = init?.data;
      this.origin = init?.origin ?? '';
      this.source = init?.source ?? null;
    }
  }

  const fakeDoc = {
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    title: 'HaloSight',
    activeElement: null as unknown,
    referrer: '',
    createElement: (tag: string) => new MiniDomElement(tag),
    querySelector: (sel: string) => htmlEl.querySelector(sel),
    querySelectorAll: (sel: string) => htmlEl.querySelectorAll(sel),
    getElementById: (id: string) => htmlEl.querySelector(`#${id}`),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type) ?? [];
      arr.push(fn);
      docListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent: (ev: Record<string, unknown> & { type: string }) => {
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) {
        fn(ev);
      }
      return true;
    },
  };

  const fakeWin: {
    location: Record<string, string>;
    innerWidth: number;
    innerHeight: number;
    parent: unknown;
    MessageEvent: typeof FakeMessageEvent;
    CustomEvent: typeof FakeCustomEvent;
    matchMedia: () => { matches: boolean; addEventListener: () => void; removeEventListener: () => void };
    setTimeout: (fn: (...a: unknown[]) => void, ms?: number) => number;
    clearTimeout: (id: number) => void;
    requestAnimationFrame: (fn: () => void) => number;
    cancelAnimationFrame: (id: number) => void;
    addEventListener: (type: string, fn: (ev: unknown) => void) => void;
    removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
    dispatchEvent: (ev: Record<string, unknown> & { type: string }) => boolean;
  } = {
    location: {
      origin,
      protocol: 'http:',
      hostname: 'localhost',
      host: 'localhost:5173',
      href: `${origin}/${search}${hash}`,
      pathname: '/',
      search,
      hash,
    },
    innerWidth: 1280,
    innerHeight: 720,
    parent: null as unknown,
    MessageEvent: FakeMessageEvent,
    CustomEvent: FakeCustomEvent,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    setTimeout: (fn: (...a: unknown[]) => void, ms?: number) =>
      setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0) as unknown as number,
    cancelAnimationFrame: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent: (ev: Record<string, unknown> & { type: string }) => {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) {
        fn(ev);
      }
      return true;
    },
  };
  fakeWin.parent = fakeWin;

  class FakeMutationObserver {
    observe(): void {}
    disconnect(): void {}
  }

  Object.assign(globalThis, {
    window: fakeWin,
    document: fakeDoc,
    localStorage: local,
    sessionStorage: session,
    CustomEvent: FakeCustomEvent,
    MessageEvent: FakeMessageEvent,
    Element: MiniDomElement,
    HTMLElement: MiniDomElement,
    HTMLButtonElement: MiniDomElement,
    HTMLInputElement: MiniDomElement,
    HTMLSelectElement: MiniDomElement,
    HTMLIFrameElement: MiniDomElement,
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame: fakeWin.requestAnimationFrame,
    cancelAnimationFrame: fakeWin.cancelAnimationFrame,
  });

  return {
    local,
    session,
    fakeDoc,
    fakeWin,
    restore: () => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) {
          delete (globalThis as Record<string, unknown>)[k];
        } else {
          (globalThis as Record<string, unknown>)[k] = v;
        }
      }
    },
  };
}

describe('Issue #1733 R8 Settings & AI/Portal Sync Fixes', () => {
  afterEach(() => {
    clearAllAiProviderApiKeys();
    resetTngKeyStateForTests();
  });

  it('Finding 1: unifies OpenRouter OAuth PKCE key storage with SettingsModal and shares Settings-saved keys with AgentDashboardModal', async () => {
    const env = installTestEnv();
    try {
      clearAllAiProviderApiKeys();
      settingsStore.reset();
      storePkceVerifier('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');

      const oauthRes = await completePendingOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:8790',
        locationSearch: '?code=oauth-pkce-999',
        locationHref: 'http://localhost:5173/?code=oauth-pkce-999',
        replaceUrl: () => {},
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              key: 'sk-or-v1-unified-oauth-secret',
              provider: 'openrouter',
              source: 'oauth_pkce',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )) as typeof fetch,
      });

      assert.equal(oauthRes.status, 'completed');
      assert.equal(getAiProviderApiKey('openrouter'), 'sk-or-v1-unified-oauth-secret');
      assert.equal(getAiSessionApiKey(), 'sk-or-v1-unified-oauth-secret');

      const settingsModal = new SettingsModal();
      const keyBadge = settingsModal.el.querySelector('[data-slot="ai-key-badge"]');
      const orStatus = settingsModal.el.querySelector('[data-ai-provider-status="openrouter"]');
      const discovery = settingsModal.el.querySelector('[data-slot="ai-auth-discovery-summary"]');
      assert.equal(keyBadge?.textContent, 'Session Key');
      assert.equal(orStatus?.textContent, 'Session key');
      assert.ok(
        !(discovery?.textContent ?? '').includes('OAuth: Not Signed In'),
        'OpenRouter discovery summary must reflect signed-in session key',
      );
      settingsModal.destroy();

      // Settings-saved OpenAI key must flow into AgentDashboardModal even if active provider differs
      settingsStore.update({ aiProvider: 'anthropic' });
      setAiProviderApiKey('openai', 'sk-openai-saved-via-settings', 'session');
      settingsStore.update({ aiProvider: 'openai' });

      const capturedPlanBodies: Array<Record<string, unknown>> = [];
      const agentModal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
          if (String(url).endsWith('/api/ai/agent/plan-and-run') && init?.body) {
            capturedPlanBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          }
          return new Response(
            JSON.stringify({
              ok: true,
              mode: 'llm',
              status: 'completed',
              goal: 'test',
              policy: 'ask',
              max_steps: 4,
              steps_executed: 1,
              latency_ms: 12,
              synthesis: 'Done',
              steps: [],
              artifacts: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }) as typeof fetch,
      });
      await (agentModal as unknown as { runAutonomousGoal: (c: boolean) => Promise<void> }).runAutonomousGoal(false);
      assert.equal(capturedPlanBodies.length, 1);
      assert.equal(capturedPlanBodies[0].api_key, 'sk-openai-saved-via-settings');
      assert.equal(capturedPlanBodies[0].provider, 'openai');

      clearAiProviderApiKey('openrouter');
      assert.equal(getAiProviderApiKey('openrouter'), undefined);
      agentModal.destroy();
    } finally {
      env.restore();
    }
  });

  it('Finding 2: wires defaultCameraProjection, svoBrickBudgetMb, defaultScale, and AI governance controls', async () => {
    const env = installTestEnv();
    try {
      settingsStore.reset();

      // 2a. defaultCameraProjection triggers cgs:set-projection in Viewport3D
      const posted: Array<{ payload: Record<string, unknown>; targetOrigin: string }> = [];
      const vp = new Viewport3D();
      const iframe = vp.el.querySelector('iframe') as unknown as MiniDomElement;
      assert.ok(iframe);
      iframe.src = 'http://localhost:5173/portals/unified3d/index.html';
      iframe.contentWindow = {
        postMessage: (payload: Record<string, unknown>, targetOrigin: string) => {
          posted.push({ payload, targetOrigin });
        },
      };
      env.fakeWin.dispatchEvent(
        new env.fakeWin.MessageEvent('message', {
          origin: 'http://localhost:5173',
          source: iframe.contentWindow,
          data: { type: 'cgs-unified3d-ready', loadId: 0 },
        }) as unknown as Record<string, unknown> & { type: string },
      );
      posted.length = 0;

      settingsStore.update({ defaultCameraProjection: 'orthographic' });
      assert.ok(
        posted.some(
          (m) => m.payload.type === 'cgs:set-projection' && m.payload.mode === 'ortho',
        ),
        'defaultCameraProjection: orthographic must send cgs:set-projection',
      );
      assert.ok(
        posted.some(
          (m) =>
            m.payload.type === 'cgs-settings-sync' &&
            m.payload.defaultCameraProjection === 'orthographic' &&
            m.payload.svoBrickBudgetMb === 512,
        ),
      );
      vp.dispose();

      // 2b. portals/unified3d/index.html wires svoBrickBudgetMb and defaultCameraProjection in cgs-settings-sync
      const unifiedHtml = readFileSync(
        resolve(process.cwd(), '..', 'portals/unified3d/index.html'),
        'utf8',
      );
      assert.match(unifiedHtml, /msg\.type === "cgs-settings-sync"[\s\S]{0,600}msg\.svoBrickBudgetMb/);
      assert.match(
        unifiedHtml,
        /msg\.type === "cgs-settings-sync"[\s\S]{0,900}msg\.defaultCameraProjection/,
      );

      // 2c. defaultScale initializes workspace scale when no saved workspace exists
      env.local.removeItem('cgs_workspace_v1');
      env.local.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({ schemaVersion: 2, schema: 'cgs.settings.v2', defaultScale: 'ICM' }),
      );
      const initial = resolveInitialWorkspace();
      assert.equal(initial.scale, 'ICM');

      // 2d. AI governance alignment: read_only_auto migrates -> auto_readonly, maxSteps 1..5, fallback & tokenBudget wired
      const migrated = migratePersistedSettings({ aiToolPolicy: 'read_only_auto' });
      assert.equal(migrated.aiToolPolicy, 'auto_readonly');

      setAiProviderApiKey('anthropic', 'sk-ant-primary', 'session');
      setAiProviderApiKey('openrouter', 'sk-or-fallback', 'session');
      settingsStore.update({
        aiProvider: 'anthropic',
        aiFallbackProvider: 'openrouter',
        aiToolPolicy: 'auto_readonly',
        aiMaxToolSteps: 4,
        aiTokenBudget: 16384,
      });

      const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
      const agentModal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
          const urlStr = String(url);
          const body = init?.body
            ? (JSON.parse(String(init.body)) as Record<string, unknown>)
            : {};
          if (urlStr.endsWith('/api/ai/agent/plan-and-run')) {
            requests.push({ url: urlStr, body });
          }
          if (urlStr.endsWith('/api/ai/agent/plan-and-run') && body.provider === 'anthropic') {
            return new Response(JSON.stringify({ error: 'primary down' }), { status: 503 });
          }
          return new Response(
            JSON.stringify({
              ok: true,
              mode: 'llm',
              status: 'completed',
              goal: 'g',
              policy: 'auto_readonly',
              max_steps: 4,
              steps_executed: 1,
              latency_ms: 5,
              synthesis: 'fallback ok',
              steps: [],
              artifacts: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }) as typeof fetch,
      });

      assert.equal(
        (agentModal as unknown as { agentPolicy: string }).agentPolicy,
        'auto_readonly',
      );
      assert.equal((agentModal as unknown as { agentMaxSteps: number }).agentMaxSteps, 4);

      await (agentModal as unknown as { runAutonomousGoal: (c: boolean) => Promise<void> }).runAutonomousGoal(false);
      assert.equal(requests.length, 2, 'must retry with aiFallbackProvider when primary fails');
      assert.equal(requests[0].body.provider, 'anthropic');
      assert.equal(requests[0].body.tool_policy, 'auto_readonly');
      assert.equal(requests[0].body.max_steps, 4);
      assert.equal(requests[0].body.token_budget, 16384);
      assert.equal(requests[1].body.provider, 'openrouter');
      assert.equal(requests[1].body.api_key, 'sk-or-fallback');
      agentModal.destroy();
    } finally {
      env.restore();
    }
  });

  it('Finding 3: rejects cross-origin MessageEvents and never uses wildcard postMessage in Viewport3D or UnifiedTooltipController', () => {
    const env = installTestEnv();
    try {
      const postedTargets: string[] = [];
      const vp = new Viewport3D();
      const iframe = vp.el.querySelector('iframe') as unknown as MiniDomElement;
      iframe.src = 'http://localhost:5173/portals/unified3d/index.html';
      iframe.contentWindow = {
        postMessage: (_payload: unknown, targetOrigin: string) => {
          postedTargets.push(targetOrigin);
        },
      };

      // Evil origin must be rejected even if source matches iframe.contentWindow
      env.fakeWin.dispatchEvent(
        new env.fakeWin.MessageEvent('message', {
          origin: 'https://evil.example',
          source: iframe.contentWindow,
          data: { type: 'cgs-unified3d-ready', loadId: 0 },
        }) as unknown as Record<string, unknown> & { type: string },
      );
      assert.equal(
        (vp as unknown as { iframeReady: boolean }).iframeReady,
        false,
        'Viewport3D must reject MessageEvent from https://evil.example',
      );

      // Trusted origin succeeds and outbound postMessage uses explicit origin, never '*'
      env.fakeWin.dispatchEvent(
        new env.fakeWin.MessageEvent('message', {
          origin: 'http://localhost:5173',
          source: iframe.contentWindow,
          data: { type: 'cgs-unified3d-ready', loadId: 0 },
        }) as unknown as Record<string, unknown> & { type: string },
      );
      assert.equal((vp as unknown as { iframeReady: boolean }).iframeReady, true);
      assert.ok(postedTargets.length > 0);
      assert.ok(
        postedTargets.every((o) => o === 'http://localhost:5173'),
        `Viewport3D.postMessage must not use '*', got: ${postedTargets.join(', ')}`,
      );
      vp.dispose();

      // UnifiedTooltipController origin check and non-wildcard broadcast
      const tooltip = new UnifiedTooltipController();
      tooltip.install();
      const tipTargets: string[] = [];
      const childFrame = env.fakeDoc.createElement('iframe');
      childFrame.setAttribute('src', 'http://localhost:5173/portals/unified3d/index.html');
      childFrame.contentWindow = {
        postMessage: (_payload: unknown, targetOrigin: string) => {
          tipTargets.push(targetOrigin);
        },
      };
      env.fakeDoc.body.appendChild(childFrame);
      const btn = env.fakeDoc.createElement('button');
      btn.setAttribute('data-tip-title', 'Test Control');
      env.fakeDoc.body.appendChild(btn);

      (tooltip as unknown as { renderForAnchor: (el: unknown) => void }).renderForAnchor(btn);
      assert.equal(tooltip.isVisible(), true);
      assert.deepEqual(tipTargets, ['http://localhost:5173']);

      // Evil origin cgs-hide-tooltip must be rejected
      env.fakeWin.dispatchEvent(
        new env.fakeWin.MessageEvent('message', {
          origin: 'https://evil.example',
          data: { type: 'cgs-hide-tooltip' },
        }) as unknown as Record<string, unknown> & { type: string },
      );
      assert.equal(tooltip.isVisible(), true, 'UnifiedTooltip must reject evil origin hide');

      // Trusted origin hides tooltip
      env.fakeWin.dispatchEvent(
        new env.fakeWin.MessageEvent('message', {
          origin: 'http://localhost:5173',
          data: { type: 'cgs-hide-tooltip' },
        }) as unknown as Record<string, unknown> & { type: string },
      );
      assert.equal(tooltip.isVisible(), false);
      tooltip.dispose();
    } finally {
      env.restore();
    }
  });

  it('Finding 4: TNG offline status text accurately reports localStorage vs sessionStorage persistence', async () => {
    const env = installTestEnv();
    try {
      resetTngKeyStateForTests();
      setTngRememberSessionEnabled(true);
      setTngSessionApiKey('tng-key-secret-123', true);
      (globalThis as Record<string, unknown>).fetch = (async () =>
        new Response('offline', { status: 503 })) as typeof fetch;

      const modal = new SettingsModal();
      await (modal as unknown as { refreshDiagnostics: () => Promise<void> }).refreshDiagnostics();
      const metaEl = modal.el.querySelector('[data-diag="tng-meta"]');
      assert.ok(metaEl);
      assert.ok(
        !metaEl.textContent.includes('never saved to localStorage'),
        `When remember-locally is enabled, tng-meta must not claim never saved to localStorage; got: ${metaEl.textContent}`,
      );
      assert.match(metaEl.textContent, /localStorage/i);

      setTngRememberSessionEnabled(false);
      await (modal as unknown as { refreshDiagnostics: () => Promise<void> }).refreshDiagnostics();
      assert.match(metaEl.textContent, /never saved to localStorage/i);
      modal.destroy();
    } finally {
      env.restore();
    }
  });

  it('Render quality row: shows Full on a desktop, saves the pick with the display settings and tells the viewport', async () => {
    const env = installTestEnv();
    try {
      const modal = new SettingsModal();
      const btns = Array.from(modal.el.querySelectorAll('[data-setting-seg="renderQuality"]')) as unknown as MiniDomElement[];
      assert.deepEqual(btns.map((b) => b.dataset.value), ['auto', 'full', 'low-power']);
      const active = () => btns.filter((b) => b.classList.contains('active')).map((b) => b.dataset.value);
      assert.deepEqual(active(), ['full'], 'desktop default is Full');
      let heard = '';
      (globalThis as Record<string, unknown>).window = Object.assign((globalThis as Record<string, unknown>).window ?? {}, {
        dispatchEvent: (ev: { type: string; detail?: string }) => { if (ev.type === 'cgs:render-quality') heard = String(ev.detail); return true; },
      });
      btns[2].click();
      assert.deepEqual(active(), ['low-power']);
      assert.equal(JSON.parse(localStorage.getItem('cgs.display.v1') ?? '{}').host.renderQuality, 'low-power');
      assert.equal(heard, 'low-power');
      modal.destroy();
    } finally {
      env.restore();
    }
  });

  it('Finding 5: Reset Defaults restores swapPanes, preferLocalPacks, and server cacheQuotaMb; importJson syncs server quota and backend modes', async () => {
    const env = installTestEnv();
    try {
      const fetchCalls: Array<{ url: string; body: unknown }> = [];
      (globalThis as Record<string, unknown>).fetch = (async (
        url: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        fetchCalls.push({
          url: String(url),
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch;

      const modal = new SettingsModal();
      store.patch({ swapPanes: true });
      setPreferLocalOfflinePacks(false);
      settingsStore.update({ cacheQuotaMb: 4096 });
      settingsStore.setBackendMode('pyneb', 'preview');

      const resetBtn = modal.el.querySelector('[data-action="reset-settings"]') as unknown as MiniDomElement;
      assert.ok(resetBtn);
      resetBtn.click(); // arm
      resetBtn.click(); // confirm

      await new Promise((r) => setTimeout(r, 10));

      assert.equal(store.get().swapPanes, false);
      assert.equal(getPreferLocalOfflinePacks(), true);
      assert.equal(settingsStore.get().cacheQuotaMb, 1024);
      assert.equal(settingsStore.getBackendMode('pyneb'), 'auto');
      assert.ok(
        fetchCalls.some(
          (c) =>
            c.url.endsWith('/api/cache/quota') &&
            (c.body as { quota_mb?: number })?.quota_mb === 1024,
        ),
        'Reset Defaults must sync cacheQuotaMb=1024 to server',
      );
      assert.ok(
        fetchCalls.some(
          (c) =>
            c.url.endsWith('/api/backends/mode') &&
            (c.body as { reset?: boolean })?.reset === true,
        ),
      );

      // importJson syncs cacheQuotaMb and backendModeByToolkit to server
      fetchCalls.length = 0;
      const importInput = modal.el.querySelector('[data-slot="settings-import-input"]') as unknown as MiniDomElement;
      assert.ok(importInput);
      importInput.files = [
        {
          text: async () =>
            JSON.stringify({
              cacheQuotaMb: 2048,
              backendModeByToolkit: { pyneb: 'upstream' },
            }),
        },
      ];
      importInput.dispatchEvent({ type: 'change' });
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(settingsStore.get().cacheQuotaMb, 2048);
      assert.equal(settingsStore.getBackendMode('pyneb'), 'upstream');
      assert.ok(
        fetchCalls.some(
          (c) =>
            c.url.endsWith('/api/cache/quota') &&
            (c.body as { quota_mb?: number })?.quota_mb === 2048,
        ),
        'importJson must sync cacheQuotaMb to server',
      );
      assert.ok(
        fetchCalls.some(
          (c) =>
            c.url.endsWith('/api/backends/mode') &&
            (c.body as { toolkit?: string; mode?: string })?.toolkit === 'pyneb' &&
            (c.body as { toolkit?: string; mode?: string })?.mode === 'upstream',
        ),
        'importJson must sync backendModeByToolkit to server',
      );
      modal.destroy();
    } finally {
      env.restore();
    }
  });

  it('Finding 6: rejects empty numeric coercion, normalizes stale clamped DOM even while focused, and preserves fields on wrong-typed partial import', () => {
    const env = installTestEnv();
    try {
      settingsStore.reset();
      settingsStore.update({ slurmCores: 32, aiMaxToolSteps: 4 });
      const modal = new SettingsModal();

      const coresInput = modal.el.querySelector('[data-setting-number="slurmCores"]') as unknown as MiniDomElement;
      const tempInput = modal.el.querySelector('[data-slot="ai-temperature"]') as unknown as MiniDomElement;
      const maxStepsInput = modal.el.querySelector('[data-slot="ai-max-steps"]') as unknown as MiniDomElement;
      assert.ok(coresInput && tempInput && maxStepsInput);

      // Clearing inputs must NOT coerce '' -> 0
      coresInput.value = '';
      coresInput.dispatchEvent({ type: 'change' });
      assert.equal(settingsStore.get().slurmCores, 32);
      assert.equal(coresInput.value, '32');

      tempInput.readOnly = false;
      tempInput.removeAttribute('aria-disabled');
      tempInput.value = '';
      tempInput.dispatchEvent({ type: 'change' });
      assert.equal(settingsStore.get().aiProfiles.anthropic.temperature, 0.2);
      assert.equal(tempInput.value, '0.2');

      maxStepsInput.value = '';
      maxStepsInput.dispatchEvent({ type: 'change' });
      assert.equal(settingsStore.get().aiMaxToolSteps, 4);
      assert.equal(maxStepsInput.value, '4');

      // Clamping while focused and when store value does not change (128 -> 999 -> 128)
      settingsStore.update({ slurmCores: 128 });
      coresInput.focus();
      coresInput.value = '999';
      coresInput.dispatchEvent({ type: 'change' });
      assert.equal(settingsStore.get().slurmCores, 128);
      assert.equal(
        coresInput.value,
        '128',
        'Out-of-range focused input must normalize immediately even when changed.size === 0',
      );

      // Partial importJson with wrong-typed field preserves existing value
      settingsStore.update({ slurmCores: 32 });
      const res = settingsStore.importJson('{"slurmCores":"bad","fontScale":110}');
      assert.equal(res.ok, true);
      assert.equal(settingsStore.get().fontScale, 110);
      assert.equal(settingsStore.get().slurmCores, 32);
      modal.destroy();
    } finally {
      env.restore();
    }
  });

  it('Finding 7: search keeps offline packs visible, summary pill excludes detected-only packages, CSS collapses <=720px, prototype-safe getBackendMode, ManagedEnvsSection.destroy, and URL ?theme= precedence', async () => {
    const env = installTestEnv({ search: '?theme=light' });
    try {
      // 7a. Persisted themePreference must not override startup URL ?theme=light
      env.local.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({ schemaVersion: 2, schema: 'cgs.settings.v2', themePreference: 'dark' }),
      );
      const urlThemeStore = new SettingsStore();
      assert.equal(urlThemeStore.get().theme, 'light');
      urlThemeStore.dispose();

      // 7b. Prototype-safe getBackendMode
      assert.equal(settingsStore.getBackendMode('toString'), 'auto');

      // 7c. Search "mmap" keeps .settings-offline-packs-section visible
      const modal = new SettingsModal();
      const searchInput = modal.el.querySelector('[data-slot="settings-search"]') as unknown as MiniDomElement;
      assert.ok(searchInput);
      searchInput.value = 'mmap';
      searchInput.dispatchEvent({ type: 'input' });

      const offlineSection = modal.el.querySelector('.settings-offline-packs-section') as unknown as MiniDomElement;
      const offlineHeadRow = modal.el.querySelector('.settings-offline-header-row') as unknown as MiniDomElement;
      const searchCount = modal.el.querySelector('[data-slot="settings-search-count"]');
      assert.ok(offlineSection && offlineHeadRow && searchCount);
      assert.equal(offlineSection.hidden, false, '.settings-offline-packs-section must remain visible on "mmap" search');
      assert.equal(offlineHeadRow.hidden, false);
      assert.equal(searchCount.textContent, '1 matching setting');

      // 7d. renderBackendsEnvSummary excludes upstream_exec: false packages from Native Upstream count
      (modal as unknown as { backendsPayload: unknown }).backendsPayload = {
        env_type: 'venv',
        env_name: 'test-env',
        python_version: '3.12',
        python_executable: '/usr/bin/python3',
        installed_packages: 3,
        total_packages: 4,
        packages: [
          { id: 'pyneb', toolkit_id: 'pyneb', name: 'PyNeb', category: 'Spec', import_name: 'pyneb', pip_package: 'PyNeb', kind: 'python', installed: true, upstream_exec: true, version: '1.1', mode: 'auto', effective_mode: 'upstream', install_cmd: 'pip install PyNeb' },
          { id: 'yt', toolkit_id: 'yt', name: 'yt', category: 'Sim', import_name: 'yt', pip_package: 'yt', kind: 'python', installed: true, upstream_exec: false, version: '4.3', mode: 'auto', effective_mode: 'preview', install_cmd: 'pip install yt' },
          { id: 'astropy', toolkit_id: 'astropy', name: 'Astropy', category: 'Core', import_name: 'astropy', pip_package: 'astropy', kind: 'python', installed: true, upstream_exec: false, version: '6.0', mode: 'auto', effective_mode: 'preview', install_cmd: 'pip install astropy' },
          { id: 'cloudy', toolkit_id: 'cloudy', name: 'Cloudy', category: 'RT', import_name: 'cloudy', pip_package: 'cloudy', kind: 'binary', installed: false, upstream_exec: true, version: null, mode: 'auto', effective_mode: 'preview', install_cmd: 'install cloudy' },
        ],
      };
      (modal as unknown as { renderBackendsEnvSummary: () => void }).renderBackendsEnvSummary();
      const summaryPill = modal.el.querySelector('[data-slot="backends-installed-summary"]');
      assert.equal(summaryPill?.textContent, '1 / 4 Native Upstream');

      // 7e. ManagedEnvsSection.destroy() aborts in-flight fetch & removes listener
      let aborted = false;
      (globalThis as Record<string, unknown>).fetch = ((_u: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        })) as typeof fetch;
      const host = env.fakeDoc.createElement('div') as unknown as HTMLElement;
      const envs = new ManagedEnvsSection(host);
      void envs.refresh();
      envs.destroy();
      assert.equal(aborted, true, 'ManagedEnvsSection.destroy() must abort in-flight probes');
      modal.destroy();

      // 7f. <=720px CSS fixes
      const css = readFileSync(
        resolve(process.cwd(), 'src/styles/settings-modal.css'),
        'utf8',
      );
      const media720 = css.slice(css.lastIndexOf('@media (max-width: 720px)'));
      assert.match(media720, /\.settings-nav-list\s*\{[^}]*flex-direction:\s*row/);
      assert.match(media720, /\.settings-ai-tuning-row\s*\{[^}]*grid-template-columns:\s*1fr/);
    } finally {
      await new Promise((r) => setTimeout(r, 15));
      env.restore();
    }
  });
});
