import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { NotebookConsoleDrawer } from '../NotebookConsoleDrawer';

type Listener = (ev: Record<string, unknown>) => void;

class FakeClassList {
  private readonly set = new Set<string>();
  constructor(private readonly owner: FakeElement) {}

  syncFromString(raw: string): void {
    this.set.clear();
    for (const part of raw.split(/\s+/)) {
      if (part) this.set.add(part);
    }
  }

  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
    this.owner._classNameRaw = Array.from(this.set).join(' ');
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
    this.owner._classNameRaw = Array.from(this.set).join(' ');
  }

  toggle(token: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.set.has(token);
    if (next) this.set.add(token);
    else this.set.delete(token);
    this.owner._classNameRaw = Array.from(this.set).join(' ');
    return next;
  }

  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeElement {
  tagName: string;
  _classNameRaw = '';
  classList: FakeClassList;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  listeners = new Map<string, Listener[]>();
  hidden = false;
  disabled = false;
  type = '';
  value = '';
  selectionStart = 0;
  selectionEnd = 0;
  isConnected = true;
  textContent = '';
  private _innerHTML = '';
  focusedCount = 0;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._classNameRaw;
  }

  set className(val: string) {
    this._classNameRaw = val;
    this.classList.syncFromString(val);
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(html: string) {
    this._innerHTML = html;
    this.children = [];
    if (html.includes('data-slot="editor"')) {
      this.buildDrawerSubtree();
    }
  }

  private addChild(tag: string, attrs: Record<string, string> = {}): FakeElement {
    const el = new FakeElement(tag);
    el.parentElement = this;
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v;
      else if (k === 'hidden') el.hidden = true;
      else if (k.startsWith('data-')) {
        const camel = k
          .slice(5)
          .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        el.dataset[camel] = v;
        el.attrs.set(k, v);
      } else {
        el.attrs.set(k, v);
      }
    }
    this.children.push(el);
    return el;
  }

  private buildDrawerSubtree(): void {
    this.addChild('span', { class: 'nb-sdk-pill mono', 'data-slot': 'sdk-pill' });
    this.addChild('button', { class: 'nb-btn nb-btn-subtle', 'data-action': 'toggle-dock' });
    this.addChild('button', { class: 'nb-icon-close', 'data-action': 'close' });
    this.addChild('span', { class: 'nb-security-badge mono', 'data-slot': 'security-badge' });
    this.addChild('div', { class: 'nb-env-pills mono', 'data-slot': 'env-pills' });
    this.addChild('button', { class: 'nb-btn nb-btn-ghost', 'data-action': 'copy-connect' });
    this.addChild('div', { class: 'nb-snippet-strip', 'data-slot': 'snippet-strip' });
    this.addChild('div', { class: 'nb-snippet-desc', 'data-slot': 'snippet-desc' });
    this.addChild('span', { class: 'nb-prompt-tag mono', 'data-slot': 'prompt-label' });
    this.addChild('span', { class: 'nb-ctx-pill mono', 'data-slot': 'ctx-badge' });
    this.addChild('button', { class: 'nb-btn nb-btn-subtle', 'data-action': 'insert-ctx' });
    this.addChild('button', { class: 'nb-btn nb-btn-subtle', 'data-action': 'clear-output' });
    this.addChild('button', { class: 'nb-btn nb-btn-primary', 'data-action': 'run-cell' });
    this.addChild('button', {
      class: 'nb-btn nb-btn-danger',
      'data-action': 'cancel-cell',
      hidden: 'true',
    });
    this.addChild('textarea', { class: 'nb-editor mono', 'data-slot': 'editor' });
    this.addChild('span', {
      class: 'nb-output-status mono',
      'data-slot': 'output-status',
      role: 'status',
      'aria-live': 'polite',
    });
    this.addChild('div', { class: 'nb-output-body', 'data-slot': 'output-body' });
    this.addChild('div', { class: 'nb-history-list', 'data-slot': 'history-list' });
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  insertBefore(node: FakeElement, _ref: FakeElement | null): FakeElement {
    node.parentElement = this;
    this.children.unshift(node);
    return node;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'hidden') this.hidden = true;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    this.isConnected = false;
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((l) => l !== fn),
    );
  }

  dispatchEvent(ev: Record<string, unknown>): void {
    const list = this.listeners.get(String(ev.type)) ?? [];
    for (const fn of list) {
      fn({
        preventDefault: () => {},
        stopPropagation: () => {},
        ...ev,
      });
    }
  }

  click(): void {
    this.dispatchEvent({ type: 'click' });
  }

  focus(): void {
    this.focusedCount += 1;
  }

  select(): void {}

  contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  closest(selector: string): FakeElement | null {
    if (selector.includes('[hidden]') && this.hidden) return this;
    return this.parentElement ? this.parentElement.closest(selector) : null;
  }

  private matchesSimpleSelector(selector: string): boolean {
    const attrMatch = /^\[([a-z0-9-]+)="([^"]+)"\]$/i.exec(selector.trim());
    if (attrMatch) {
      return this.attrs.get(attrMatch[1]) === attrMatch[2];
    }
    if (selector.startsWith('.')) {
      return this.classList.contains(selector.slice(1));
    }
    return this.tagName.toLowerCase() === selector.trim().toLowerCase();
  }

  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      if (child.matchesSimpleSelector(selector)) return child;
      const deep = child.querySelector(selector);
      if (deep) return deep;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of this.children) {
      if (child.matchesSimpleSelector(selector)) out.push(child);
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTextResponse(
  body: string,
  opts: { ok?: boolean; status?: number; statusText?: string } = {},
): Response {
  const ok = opts.ok ?? true;
  const status = opts.status ?? (ok ? 200 : 500);
  const statusText = opts.statusText ?? '';
  return {
    ok,
    status,
    statusText,
    text: async () => body,
    json: async () => JSON.parse(body),
  } as unknown as Response;
}

const origDocument = globalThis.document;
const origWindow = globalThis.window;
const origRaf = globalThis.requestAnimationFrame;
const origFetch = globalThis.fetch;
const origNavigator = globalThis.navigator;
const origHtmlElement = globalThis.HTMLElement;

let docBody: FakeElement;
let activeEl: FakeElement | null = null;

beforeEach(() => {
  docBody = new FakeElement('body');
  activeEl = null;
  globalThis.HTMLElement = FakeElement as unknown as typeof HTMLElement;
  globalThis.document = {
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => ({ id: 'cgs-icon-sprite' }),
    body: docBody,
    get activeElement() {
      return activeEl;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    execCommand: () => false,
  } as unknown as Document;
  globalThis.window = {
    location: { origin: 'http://127.0.0.1:8790' },
  } as unknown as Window & typeof globalThis;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  }) as typeof requestAnimationFrame;
});

afterEach(() => {
  globalThis.document = origDocument;
  globalThis.window = origWindow;
  globalThis.requestAnimationFrame = origRaf;
  globalThis.fetch = origFetch;
  globalThis.HTMLElement = origHtmlElement;
  Object.defineProperty(globalThis, 'navigator', {
    value: origNavigator,
    configurable: true,
    writable: true,
  });
});

function createDrawer(onNotify?: (msg: string, sub?: string) => void): NotebookConsoleDrawer {
  const drawer = new NotebookConsoleDrawer({
    apiBase: 'http://127.0.0.1:8790',
    getContext: () => ({
      object_id: 'native-tng50-472',
      object_name: 'TNG50 Subhalo 472',
      scale: 'CGM',
      suite: 'TNG50-1',
      redshift: 0.2,
      b_kpc: 45,
    }),
    onNotify,
  });
  docBody.appendChild(drawer.el as unknown as FakeElement);
  return drawer;
}

describe('NotebookConsoleDrawer behavioral tests', () => {
  it('shows offline status pills on failed status fetch and updates sdk pill when status succeeds', async () => {
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/api/notebook/status')) {
        throw new Error('ECONNREFUSED');
      }
      return makeTextResponse(JSON.stringify({ snippets: [] }));
    }) as typeof fetch;

    const drawer = createDrawer();
    drawer.open();
    await new Promise((r) => setTimeout(r, 0));

    const pillsEl = drawer.el.querySelector('[data-slot="env-pills"]') as unknown as FakeElement;
    assert.match(pillsEl.innerHTML, /Local Server Offline/);

    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/api/notebook/status')) {
        return makeTextResponse(
          JSON.stringify({
            execution_enabled: true,
            execution_policy: 'loopback',
            loopback_only: true,
            timeout_secs: 15,
            max_output_bytes: 262144,
            redacted_env_vars: ['CGS_AUTH_TOKEN'],
            python_available: true,
            python_binary: '/opt/venv/bin/python',
            python_version: '3.12.9',
            jupyter_available: true,
            jupyter_version: '7.0',
            numpy_available: true,
            astropy_available: true,
            matplotlib_available: true,
            sdk_available: true,
            sdk_version: '0.8.2',
            sdk_path: 'scripts/cgs_live_client.py',
            server_url: 'http://127.0.0.1:8790',
            connect_snippet: 'cgs = CgsClient("http://127.0.0.1:8790")',
            security_badge: 'Loopback Local Python | Env Secrets Redacted',
          }),
        );
      }
      return makeTextResponse(JSON.stringify({ snippets: [] }));
    }) as typeof fetch;

    drawer.open();
    await new Promise((r) => setTimeout(r, 0));

    const sdkPill = drawer.el.querySelector('[data-slot="sdk-pill"]') as unknown as FakeElement;
    assert.equal(sdkPill.textContent, 'cgs_client v0.8.2');
    assert.match(pillsEl.innerHTML, /Python 3\.12\.9/);
    drawer.destroy();
  });

  it('reveals Cancel button during execution, aborts in-flight fetch on click, and restores Run button', async () => {
    const execReq = deferred<Response>();
    let capturedSignal: AbortSignal | null | undefined;

    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/notebook/execute')) {
        capturedSignal = init?.signal;
        return execReq.promise;
      }
      return makeTextResponse(JSON.stringify({}), { ok: false, status: 503 });
    }) as typeof fetch;

    const drawer = createDrawer();
    const editor = drawer.el.querySelector('[data-slot="editor"]') as unknown as FakeElement;
    const runBtn = drawer.el.querySelector('[data-action="run-cell"]') as unknown as FakeElement;
    const cancelBtn = drawer.el.querySelector('[data-action="cancel-cell"]') as unknown as FakeElement;
    const statusEl = drawer.el.querySelector('[data-slot="output-status"]') as unknown as FakeElement;

    editor.value = 'import time\ntime.sleep(5)\n';
    assert.equal(cancelBtn.hidden, true);

    const runPromise = drawer.executeCurrentCell();
    assert.equal(runBtn.disabled, true);
    assert.equal(cancelBtn.hidden, false);
    assert.equal(capturedSignal?.aborted, false);

    cancelBtn.click();
    assert.equal(capturedSignal?.aborted, true);
    assert.equal(runBtn.disabled, false);
    assert.equal(runBtn.textContent, 'Run Cell (Shift+Enter)');
    assert.equal(cancelBtn.hidden, true);
    assert.match(statusEl.textContent, /Cancelled/);

    execReq.reject(new DOMException('Aborted', 'AbortError'));
    await runPromise;
    assert.equal(runBtn.disabled, false);
    assert.equal(cancelBtn.hidden, true);
    drawer.destroy();
  });

  it('surfaces non-JSON 502 HTTP errors cleanly instead of misreporting NetworkError', async () => {
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/api/notebook/execute')) {
        return makeTextResponse('<html><body>502 Bad Gateway</body></html>', {
          ok: false,
          status: 502,
          statusText: 'Bad Gateway',
        });
      }
      return makeTextResponse(JSON.stringify({}), { ok: false, status: 503 });
    }) as typeof fetch;

    const drawer = createDrawer();
    const editor = drawer.el.querySelector('[data-slot="editor"]') as unknown as FakeElement;
    const outputBody = drawer.el.querySelector('[data-slot="output-body"]') as unknown as FakeElement;
    editor.value = 'print(1)';

    await drawer.executeCurrentCell();

    assert.match(outputBody.innerHTML, /HTTP 502 Bad Gateway/);
    assert.ok(
      !outputBody.innerHTML.includes('NetworkError: Unable to reach local CGS Python bridge'),
      'Non-JSON HTTP 502 must not be reported as NetworkError',
    );
    drawer.destroy();
  });

  it('suppresses Shift+Enter execution during IME composition and runs when not composing', async () => {
    let execCount = 0;
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/api/notebook/execute')) {
        execCount += 1;
        return makeTextResponse(
          JSON.stringify({
            ok: true,
            exit_code: 0,
            timed_out: false,
            stdout: 'ok\n',
            stderr: '',
            truncated: false,
            images: [],
            elapsed_ms: 4.2,
            python_version: '3.12.9',
            security_mode: 'loopback-local-redacted',
          }),
        );
      }
      return makeTextResponse(JSON.stringify({}), { ok: false, status: 503 });
    }) as typeof fetch;

    const drawer = createDrawer();
    const editor = drawer.el.querySelector('[data-slot="editor"]') as unknown as FakeElement;
    editor.value = 'print("ok")';

    editor.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: true,
      isComposing: true,
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(execCount, 0, 'Shift+Enter with isComposing=true must not execute cell');

    editor.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: true,
      isComposing: false,
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(execCount, 1, 'Shift+Enter with isComposing=false must execute cell');
    drawer.destroy();
  });

  it('renders truncated stream indicator, captured PNG plots, and clipboard copy failure notice', async () => {
    const notifications: Array<[string, string | undefined]> = [];
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/api/notebook/execute')) {
        return makeTextResponse(
          JSON.stringify({
            ok: true,
            exit_code: 0,
            timed_out: false,
            stdout: 'truncated output...',
            stderr: '',
            truncated: true,
            images: [
              {
                mime: 'image/png',
                data_base64: 'iVBORw0KGgoAAAANSUhEUg==',
                filename: 'plot_01.png',
                bytes: 2048,
              },
            ],
            elapsed_ms: 19.4,
            python_version: '3.12.9',
            security_mode: 'loopback-local-redacted',
          }),
        );
      }
      return makeTextResponse(JSON.stringify({}), { ok: false, status: 503 });
    }) as typeof fetch;

    Object.defineProperty(globalThis, 'navigator', {
      value: {
        clipboard: {
          writeText: async () => {
            throw new Error('NotAllowedError');
          },
        },
      },
      configurable: true,
      writable: true,
    });

    const drawer = createDrawer((msg, sub) => notifications.push([msg, sub]));
    const editor = drawer.el.querySelector('[data-slot="editor"]') as unknown as FakeElement;
    const statusEl = drawer.el.querySelector('[data-slot="output-status"]') as unknown as FakeElement;
    const outputBody = drawer.el.querySelector('[data-slot="output-body"]') as unknown as FakeElement;
    const copyBtn = drawer.el.querySelector('[data-action="copy-connect"]') as unknown as FakeElement;

    editor.value = 'plt.plot([1, 2])';
    await drawer.executeCurrentCell();

    assert.match(statusEl.textContent, /1 PNG/);
    assert.match(statusEl.textContent, /Truncated 256 KB/);
    assert.match(outputBody.innerHTML, /class="nb-plot-img"/);
    assert.match(outputBody.innerHTML, /download="plot_01\.png"/);

    copyBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(notifications.at(-1)?.[0], 'Failed to copy Jupyter Connect Snippet');
    drawer.destroy();
  });
});
