import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { ModalFocusTrap } from '../../lib/modalFocusTrap';

const COMPONENTS_DIR = resolve(process.cwd(), 'src', 'components');
const COMPONENT_FILES = readdirSync(COMPONENTS_DIR)
  .filter((f) => f.endsWith('.ts'))
  .sort();

const readComponent = (name: string): string =>
  readFileSync(resolve(COMPONENTS_DIR, name), 'utf8');

describe('Wave 76A AUDIT53B-09: ModalFocusTrap & consumeEscapeEvent parity', () => {
  it('every component rendering aria-modal="true" plus TerminalDrawer adopts ModalFocusTrap', () => {
    const missing: string[] = [];
    for (const file of COMPONENT_FILES) {
      const src = readComponent(file);
      const rendersAriaModal =
        /aria-modal=["']true["']/.test(src) ||
        /setAttribute\(\s*["']aria-modal["']\s*,\s*["']true["']\s*\)/.test(src);
      // SpectraPane only queries `[role="dialog"][aria-modal="true"]` without rendering one
      const isQueryOnly =
        file === 'SpectraPane.ts' &&
        !/<[^>]*aria-modal=["']true["']/.test(src) &&
        !/setAttribute\(\s*["']aria-modal["']\s*,\s*["']true["']\s*\)/.test(src);
      if ((rendersAriaModal && !isQueryOnly) || file === 'TerminalDrawer.ts') {
        if (!src.includes('ModalFocusTrap')) {
          missing.push(file);
        }
      }
    }
    assert.deepEqual(
      missing,
      [],
      `Expected every aria-modal="true" dialog and TerminalDrawer to adopt ModalFocusTrap, missing: ${missing.join(', ')}`,
    );
  });

  it('every modal/dialog handling Escape coordinates via consumeEscapeEvent or ModalFocusTrap onEscape', () => {
    const missing: string[] = [];
    for (const file of COMPONENT_FILES) {
      const src = readComponent(file);
      const isModal =
        file.endsWith('Modal.ts') ||
        /aria-modal=["']true["']/.test(src) ||
        /setAttribute\(\s*["']aria-modal["']\s*,\s*["']true["']\s*\)/.test(src) ||
        file === 'TerminalDrawer.ts';
      if (!isModal) continue;
      if (/['"]Escape['"]/.test(src) && !src.includes('consumeEscapeEvent')) {
        missing.push(file);
      }
    }
    assert.deepEqual(
      missing,
      [],
      `Expected every modal/dialog handling Escape to call consumeEscapeEvent, missing: ${missing.join(', ')}`,
    );
  });

  it('ModalFocusTrap handles onEscape via consumeEscapeEvent, respects topmost stacking, and cleans up document listeners', () => {
    const listeners = new Set<EventListenerOrEventListenerObject>();
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;

    const fakeDoc = {
      activeElement: null,
      body: {},
      documentElement: {},
      addEventListener(_type: string, fn: EventListenerOrEventListenerObject) {
        listeners.add(fn);
      },
      removeEventListener(_type: string, fn: EventListenerOrEventListenerObject) {
        listeners.delete(fn);
      },
    };
    (globalThis as Record<string, unknown>).document = fakeDoc;
    (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      cb();
      return 1;
    };

    try {
      const mkContainer = () =>
        ({
          getAttribute: () => 'false',
          hasAttribute: () => true,
          setAttribute: () => {},
          contains: () => false,
          querySelectorAll: () => [],
          focus: () => {},
        }) as unknown as HTMLElement;

      let lowerClosed = 0;
      let upperClosed = 0;
      const lowerTrap = new ModalFocusTrap(mkContainer(), {
        onEscape: () => {
          lowerClosed += 1;
        },
      });
      const upperTrap = new ModalFocusTrap(mkContainer(), {
        onEscape: () => {
          upperClosed += 1;
        },
      });

      lowerTrap.activate({ focusFirst: false });
      upperTrap.activate({ focusFirst: false });
      assert.equal(listeners.size, 2);

      let prevented = 0;
      let stopped = 0;
      let stoppedImmediate = 0;
      const escEv = {
        key: 'Escape',
        preventDefault: () => {
          prevented += 1;
        },
        stopPropagation: () => {
          stopped += 1;
        },
        stopImmediatePropagation: () => {
          stoppedImmediate += 1;
        },
      } as unknown as KeyboardEvent;

      for (const fn of Array.from(listeners)) {
        if (typeof fn === 'function') fn(escEv);
      }

      // Only the topmost active trap handles Escape and consumes the event
      assert.equal(upperClosed, 1);
      assert.equal(lowerClosed, 0);
      assert.equal(prevented, 1);
      assert.equal(stopped, 1);
      assert.equal(stoppedImmediate, 1);

      upperTrap.destroy();
      lowerTrap.destroy();
      assert.equal(listeners.size, 0, 'all document keydown listeners must be removed on destroy');
    } finally {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    }
  });
});

describe('Wave 76A AUDIT53B-10: WAI-ARIA roving tablist parity', () => {
  it('every component declaring role="tablist" binds bindRovingTablist or ArrowLeft/ArrowRight navigation', () => {
    const missing: string[] = [];
    for (const file of COMPONENT_FILES) {
      const src = readComponent(file);
      const hasTablist =
        /role=["']tablist["']/.test(src) ||
        /setAttribute\(\s*["']role["']\s*,\s*["']tablist["']\s*\)/.test(src);
      if (!hasTablist) continue;
      if (
        !src.includes('bindRovingTablist') &&
        !src.includes('ArrowLeft') &&
        !src.includes('ArrowRight')
      ) {
        missing.push(file);
      }
    }
    assert.deepEqual(
      missing,
      [],
      `Expected every role="tablist" component to bind bindRovingTablist, missing: ${missing.join(', ')}`,
    );
  });
});

describe('Wave 76A AUDIT53B-11: ARIA live-region parity across Labs Hub modals', () => {
  it('every *Modal.ts component exposes aria-live, role="status", or role="alert"', () => {
    const missing: string[] = [];
    for (const file of COMPONENT_FILES) {
      if (!file.endsWith('Modal.ts')) continue;
      const src = readComponent(file);
      const hasLive =
        /aria-live/.test(src) ||
        /role=["'](?:status|alert)["']/.test(src) ||
        /setAttribute\(\s*["']role["']\s*,\s*["'](?:status|alert)["']\s*\)/.test(src) ||
        /setAttribute\(\s*["']aria-live["']/.test(src);
      if (!hasLive) {
        missing.push(file);
      }
    }
    assert.deepEqual(
      missing,
      [],
      `Expected every *Modal.ts to expose live-region semantics, missing: ${missing.join(', ')}`,
    );
  });
});

describe('Wave 76A AUDIT53B-12: Keydown listener lifecycle & stale-fetch guards', () => {
  it('no component registers window.addEventListener("keydown", ...) without a matching removeEventListener', () => {
    const leaked: string[] = [];
    for (const file of COMPONENT_FILES) {
      const src = readComponent(file);
      if (/window\.addEventListener\(\s*["']keydown["']/.test(src)) {
        if (!/window\.removeEventListener\(\s*["']keydown["']/.test(src)) {
          leaked.push(file);
        }
      }
    }
    assert.deepEqual(
      leaked,
      [],
      `Found unremoved window keydown listener(s) in: ${leaked.join(', ')}`,
    );
  });

  it('PowderdayToolkitModal and GrizliToolkitModal use ModalFocusTrap with zero global window keydown listeners', () => {
    for (const file of ['PowderdayToolkitModal.ts', 'GrizliToolkitModal.ts']) {
      const src = readComponent(file);
      assert.ok(
        !/window\.addEventListener\(\s*["']keydown["']/.test(src),
        `${file} must not leak global window keydown listeners`,
      );
      assert.ok(src.includes('ModalFocusTrap'), `${file} must adopt ModalFocusTrap`);
      assert.ok(src.includes('focusTrap.activate('), `${file} must activate ModalFocusTrap on open`);
      assert.ok(
        src.includes('focusTrap.deactivate('),
        `${file} must deactivate ModalFocusTrap on close`,
      );
      assert.ok(src.includes('focusTrap.destroy('), `${file} must destroy ModalFocusTrap on destroy`);
    }
  });

  it('UpstreamSedWorkbenchModal and UpstreamSpecPipelineModal guard all fetches with AbortController and sequence counters', () => {
    for (const file of ['UpstreamSedWorkbenchModal.ts', 'UpstreamSpecPipelineModal.ts']) {
      const src = readComponent(file);
      assert.ok(src.includes('new AbortController()'), `${file} must create AbortController`);
      assert.ok(src.includes('abortPendingRequests'), `${file} must abort pending requests on close/destroy`);
      assert.ok(src.includes('signal: controller?.signal'), `${file} must pass AbortSignal to fetch()`);
      assert.ok(src.includes("err.name === 'AbortError'"), `${file} must ignore AbortError`);
      assert.ok(src.includes('ModalFocusTrap'), `${file} must adopt ModalFocusTrap`);
    }
  });

  it('UpstreamSedWorkbenchModal aborts in-flight fetch on close and ignores stale out-of-order responses', async () => {
    const { UpstreamSedWorkbenchModal } = await import('../UpstreamSedWorkbenchModal');

    // Minimal DOM + fetch harness for behavioral stale-fetch verification
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevFetch = globalThis.fetch;
    const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;

    const makeFakeEl = (tag = 'div'): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        style: {},
        className: '',
        id: '',
        isConnected: false,
        hidden: false,
        innerHTML: '',
        children: [] as unknown[],
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        hasAttribute: (k: string) => attrs.has(k),
        addEventListener: () => {},
        removeEventListener: () => {},
        appendChild: (child: Record<string, unknown>) => {
          child.isConnected = true;
          (el.children as unknown[]).push(child);
          return child;
        },
        remove: () => {
          el.isConnected = false;
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        contains: () => false,
        focus: () => {},
      };
      return el;
    };

    const body = makeFakeEl('body');
    (globalThis as Record<string, unknown>).document = {
      activeElement: null,
      body,
      documentElement: {},
      createElement: (tag: string) => makeFakeEl(tag),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as Record<string, unknown>).requestAnimationFrame = () => 1;

    const recordedSignals: AbortSignal[] = [];
    const resolvers: Array<(resp: Response) => void> = [];
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
      if (init?.signal) recordedSignals.push(init.signal);
      return new Promise<Response>((res) => {
        resolvers.push(res);
      });
    }) as typeof fetch;

    try {
      const modal = new UpstreamSedWorkbenchModal();
      modal.open();
      assert.equal(modal.openState, true);
      assert.ok(recordedSignals.length >= 2, 'open() should launch status and fit fetches with AbortSignals');
      assert.ok(recordedSignals.every((s) => !s.aborted), 'signals should not be aborted while open');

      // Closing must abort all in-flight fetches immediately
      modal.close();
      assert.equal(modal.openState, false);
      assert.ok(recordedSignals.every((s) => s.aborted), 'close() must abort all in-flight fetch signals');

      // Even if a stale response resolves after close, it must not mutate modal state
      for (const resolveResp of resolvers) {
        resolveResp({
          ok: true,
          status: 200,
          json: async () => ({
            packages: [],
            engine: 'prospector',
            engine_mode: 'builtin_preview',
          }),
        } as unknown as Response);
      }
      await new Promise((r) => setTimeout(r, 10));
      assert.equal((modal as unknown as { status: unknown }).status, null, 'stale status response must be ignored after close');
      assert.equal((modal as unknown as { result: unknown }).result, null, 'stale fit response must be ignored after close');

      modal.destroy();
    } finally {
      (globalThis as Record<string, unknown>).document = prevDoc;
      globalThis.fetch = prevFetch;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    }
  });
});
