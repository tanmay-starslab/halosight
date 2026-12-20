import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Window } from 'happy-dom';

import {
  installGlobalErrorBoundary,
  isBenignRuntimeError,
  sanitizeErrorMessage,
} from '../ErrorBoundary';
import { FitsWorkspace } from '../FitsWorkspace';
import { LabsHubModal } from '../LabsHubModal';
import { StudioWorkspace } from '../StudioWorkspace';
import { isBackendsStatusReachable, resetBackendsStatusCacheForTests } from '../../lib/backendProvenance';
import { resetLabsListCacheForTests } from '../../lib/labClient';
import type { LabsHubModalOptions } from '../../data/labsHubCatalog';

function makeDom() {
  const win = new Window({ url: 'http://localhost:5173/' });
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevHTMLButtonElement = (globalThis as Record<string, unknown>).HTMLButtonElement;
  const prevHTMLInputElement = (globalThis as Record<string, unknown>).HTMLInputElement;
  const prevCustomEvent = (globalThis as Record<string, unknown>).CustomEvent;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCancelRaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevResizeObserver = (globalThis as Record<string, unknown>).ResizeObserver;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = win.document;
  (globalThis as Record<string, unknown>).HTMLElement = win.HTMLElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = win.HTMLButtonElement;
  (globalThis as Record<string, unknown>).HTMLInputElement = win.HTMLInputElement;
  (globalThis as Record<string, unknown>).CustomEvent = win.CustomEvent;
  (globalThis as Record<string, unknown>).localStorage = win.localStorage;
  (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  };
  (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  return {
    win,
    cleanup() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).HTMLButtonElement = prevHTMLButtonElement;
      (globalThis as Record<string, unknown>).HTMLInputElement = prevHTMLInputElement;
      (globalThis as Record<string, unknown>).CustomEvent = prevCustomEvent;
      (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancelRaf;
      (globalThis as Record<string, unknown>).ResizeObserver = prevResizeObserver;
      void win.close();
    },
  };
}

function makeStubActions(overrides: Partial<LabsHubModalOptions> = {}): LabsHubModalOptions {
  return new Proxy(overrides as LabsHubModalOptions, {
    get(target, prop) {
      if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
      return () => {};
    },
  });
}

describe('w160b ErrorBoundary, empty states, and disconnected-backend recovery', () => {
  afterEach(() => {
    resetBackendsStatusCacheForTests();
    resetLabsListCacheForTests();
  });

  it('sanitizeErrorMessage strips JS stack frames, Python tracebacks, Rust backtraces, and HTML 502 pages', () => {
    const jsErr = new Error(
      'Failed to load snapshot\n    at loadSnapshot (http://localhost:5173/src/main.ts:142:11)\n    at async bootstrap (main.ts:10:3)',
    );
    assert.equal(sanitizeErrorMessage(jsErr), 'Failed to load snapshot');

    const pyErr = [
      'Traceback (most recent call last):',
      '  File "/opt/halosight/solver.py", line 88, in run',
      '    return fit_voigt(data)',
      'ModuleNotFoundError: No module named "trident"',
    ].join('\n');
    assert.equal(sanitizeErrorMessage(pyErr), 'ModuleNotFoundError: No module named "trident"');

    const rustErr =
      "thread 'tokio-runtime-worker' panicked at 'HDF5 dataset missing'\nstack backtrace:\n   0: 0x55f123456789 - halosight::main\nnote: run with `RUST_BACKTRACE=1`";
    const rustSanitized = sanitizeErrorMessage(rustErr);
    assert.ok(!rustSanitized.includes('stack backtrace'), 'must strip Rust backtrace');
    assert.ok(!rustSanitized.includes('0x55f123456789'), 'must strip stack addresses');

    const htmlErr = '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><h1>Bad Gateway</h1></body></html>';
    assert.equal(sanitizeErrorMessage(htmlErr), '502 Bad Gateway');

    assert.equal(isBenignRuntimeError(new DOMException('The user aborted a request', 'AbortError')), true);
    assert.equal(isBenignRuntimeError('ResizeObserver loop limit exceeded'), true);
    assert.equal(isBenignRuntimeError(new Error('Backend unreachable')), false);
  });

  it('ErrorBoundary renders actionable recovery buttons and installs/disposes global listeners cleanly', () => {
    const dom = makeDom();
    try {
      let retried = 0;
      let openedLocal = 0;
      let installedEnv = 0;
      const ac = new AbortController();

      const { boundary, dispose } = installGlobalErrorBoundary({
        container: dom.win.document.body as unknown as HTMLElement,
        signal: ac.signal,
        onRetry: () => {
          retried += 1;
        },
        onOpenLocalFile: () => {
          openedLocal += 1;
        },
        onInstallManagedEnv: () => {
          installedEnv += 1;
        },
      });

      assert.equal(boundary.isVisible(), false);
      boundary.capture(
        new Error('Connection refused\n    at fetchMap (http://localhost:5173/ui/src/api.ts:42:9)'),
        'Backend unavailable',
      );
      assert.equal(boundary.isVisible(), true);
      assert.equal(boundary.el.getAttribute('role'), 'alert');
      const msgText = boundary.el.querySelector('[data-slot="error-boundary-msg"]')?.textContent ?? '';
      assert.equal(msgText, 'Connection refused');
      assert.ok(!msgText.includes('at fetchMap'), 'must not expose raw stack frames');

      boundary.el.querySelector<HTMLButtonElement>('[data-action="error-retry"]')?.click();
      assert.equal(retried, 1);
      assert.equal(boundary.isVisible(), false);

      boundary.capture('Missing local snapshot');
      boundary.el.querySelector<HTMLButtonElement>('[data-action="error-open-local"]')?.click();
      assert.equal(openedLocal, 1);

      boundary.capture('Managed env missing');
      boundary.el.querySelector<HTMLButtonElement>('[data-action="error-install-env"]')?.click();
      assert.equal(installedEnv, 1);

      // runGuarded captures synchronous throws
      const res = boundary.runGuarded('Render failed', () => {
        throw new Error('Canvas init failed\n    at draw (file.ts:1:1)');
      });
      assert.equal(res, undefined);
      assert.equal(boundary.isVisible(), true);
      assert.equal(
        boundary.el.querySelector('[data-slot="error-boundary-msg"]')?.textContent,
        'Canvas init failed',
      );

      dispose();
      assert.equal(dom.win.document.querySelector('[data-slot="error-boundary"]'), null);
    } finally {
      dom.cleanup();
    }
  });

  it('StudioWorkspace empty state renders an actionable Show all labs recovery button', () => {
    const dom = makeDom();
    try {
      const ws = new StudioWorkspace({ actions: makeStubActions() });
      document.body.appendChild(ws.el);

      const searchEl = ws.el.querySelector<HTMLInputElement>('[data-slot="studio-search"]')!;
      searchEl.value = 'zzzz-nonexistent-lab-query';
      searchEl.dispatchEvent(new dom.win.Event('input', { bubbles: true }) as unknown as Event);

      const emptyEl = ws.el.querySelector<HTMLElement>('[data-slot="studio-empty"]');
      assert.ok(emptyEl, 'must render accessible studio empty state');
      assert.equal(emptyEl.getAttribute('role'), 'status');
      const clearBtn = emptyEl.querySelector<HTMLButtonElement>('[data-action="clear-studio-filter"]');
      assert.ok(clearBtn, 'empty state must provide Show all labs recovery button');

      clearBtn.click();
      assert.equal(searchEl.value, '', 'Show all labs must clear search input');
      assert.equal(ws.el.querySelector('[data-slot="studio-empty"]'), null, 'empty state must disappear after reset');
      assert.ok(ws.el.querySelectorAll('.cgs-studio-card').length > 0, 'lab cards must be restored');

      ws.destroy();
    } finally {
      dom.cleanup();
    }
  });

  it('LabsHubModal updates toolkits-only empty state copy and shows disconnected-backend recovery banner with Retry & Install Managed Env', async () => {
    const dom = makeDom();
    const origFetch = globalThis.fetch;
    let backendSettingsOpened = 0;
    let backendsCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/labs')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ labs: [] }),
        } as unknown as Response;
      }
      if (url.includes('/api/backends/status')) {
        backendsCalls += 1;
        if (backendsCalls === 1 || backendsCalls === 3) {
          throw new Error('Failed to fetch');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ modes: {}, packages: [] }),
        } as unknown as Response;
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    try {
      const modal = new LabsHubModal(
        makeStubActions({
          onOpenBackendSettings: () => {
            backendSettingsOpened += 1;
          },
        }),
      );
      document.body.appendChild(modal.el);
      modal.open();

      // Let initial offline fetchBackendsStatus settle
      await new Promise((r) => setTimeout(r, 10));

      const banner = modal.el.querySelector<HTMLElement>('[data-slot="labs-backend-banner"]')!;
      assert.equal(banner.hidden, false, 'disconnected backend must reveal recovery banner');

      const installBtn = banner.querySelector<HTMLButtonElement>('[data-action="open-backend-settings"]');
      const retryBtn = banner.querySelector<HTMLButtonElement>('[data-action="retry-backends"]');
      assert.ok(installBtn, 'banner must include Install Managed Env button');
      assert.ok(retryBtn, 'banner must include Retry button');

      // Retry succeeds -> banner hides
      retryBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(isBackendsStatusReachable(), true);
      assert.equal(banner.hidden, true, 'banner must hide once backend status probe succeeds');

      // Subsequent disconnect after cached success must still reveal banner
      retryBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(isBackendsStatusReachable(), false);
      assert.equal(banner.hidden, false, 'banner must reappear if backend disconnects after cached success');

      // Verify toolkitsOnly empty state does not leak stale Starred copy
      const starredBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="toggle-starred-filter"]')!;
      starredBtn.click();
      const emptyMsg = modal.el.querySelector<HTMLElement>('.labs-hub-empty-msg')!;
      assert.match(emptyMsg.textContent ?? '', /No starred labs or toolkits yet/i);

      const toolkitsBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="toggle-toolkits-filter"]')!;
      toolkitsBtn.click();
      const searchInput = modal.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
      searchInput.value = 'zzzz-no-such-toolkit';
      searchInput.dispatchEvent(new dom.win.Event('input', { bubbles: true }) as unknown as Event);
      assert.equal(modal.el.querySelector<HTMLElement>('[data-slot="empty"]')!.hidden, false);
      assert.equal(emptyMsg.textContent, 'No toolkits match your filter.');

      // Clicking Install Managed Env triggers callback
      banner.hidden = false;
      installBtn.click();
      assert.equal(backendSettingsOpened, 1);

      modal.destroy();
    } finally {
      globalThis.fetch = origFetch;
      dom.cleanup();
    }
  });

  it('FitsWorkspace.showNoMap reveals accessible missing-snapshot recovery overlay and hides it on setActiveMap', () => {
    const dom = makeDom();
    try {
      const ws = Object.create(FitsWorkspace.prototype) as Record<string, unknown>;
      const emptyStateEl = dom.win.document.createElement('div');
      emptyStateEl.hidden = true;
      const emptyTitleEl = dom.win.document.createElement('p');
      const emptyDescEl = dom.win.document.createElement('p');
      const emptySwitchNhBtn = dom.win.document.createElement('button');

      ws.emptyStateEl = emptyStateEl;
      ws.emptyTitleEl = emptyTitleEl;
      ws.emptyDescEl = emptyDescEl;
      ws.emptySwitchNhBtn = emptySwitchNhBtn;
      ws.titleEl = dom.win.document.createElement('span');
      ws.metaEl = dom.win.document.createElement('span');
      ws.active = false;
      ws.manualLimits = new Map();
      ws.syncCtrl = {
        setDataSource: () => {},
        getSnapshot: () => ({ field: 'vel_los', dataSource: 'live-backend' }),
      };
      ws.resetViewport = () => {};
      ws.syncToolbarUi = () => {};
      ws.inspector = { onMapDataUpdated: () => {} };

      (ws as unknown as { showNoMap: (obj: { name: string }, fieldLabel: string) => void }).showNoMap(
        { name: 'TNG50-1 Halo 42' },
        'LOS Velocity',
      );

      assert.equal(emptyStateEl.hidden, false, 'showNoMap must reveal recovery overlay');
      assert.equal(emptyTitleEl.textContent, 'No LOS Velocity map for TNG50-1 Halo 42');
      assert.equal(emptySwitchNhBtn.hidden, false, 'Switch to nH button should be visible when on vel_los');

      (ws as unknown as { setActiveMap: (m: { label: string }) => void }).setActiveMap({ label: 'nH map' });
      assert.equal(emptyStateEl.hidden, true, 'setActiveMap must hide recovery overlay');
    } finally {
      dom.cleanup();
    }
  });
});
