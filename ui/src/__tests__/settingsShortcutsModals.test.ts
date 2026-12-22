import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import {
  IN_3D_VIEW_SCOPE,
  SHORTCUT_GROUPS,
  ShortcutsModal,
  findShortcutConflicts,
  normalizeShortcutChord,
  shortcutExplorerNote,
  shortcutScope,
  type ShortcutGroup,
} from '../components/ShortcutsModal';
import {
  SettingsModal,
  buildBulkMissingBackendsCommand,
  type BackendPackageStatusItem,
} from '../components/SettingsModal';
import {
  clearAllAiProviderApiKeys,
  settingsStore,
} from '../state/settingsStore';
import { setTngSessionApiKey } from '../state/tngKey';

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function installEventListenerSpy(target: EventTarget): {
  activeCount: () => number;
  addedTotal: () => number;
  restore: () => void;
} {
  const origAdd = target.addEventListener.bind(target);
  const origRemove = target.removeEventListener.bind(target);
  const active = new Map<string, Set<EventListenerOrEventListenerObject>>();
  let added = 0;

  target.addEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (listener) {
      const key = `${type}:${typeof options === 'boolean' ? options : Boolean(options?.capture)}`;
      let set = active.get(key);
      if (!set) {
        set = new Set();
        active.set(key, set);
      }
      if (!set.has(listener)) {
        set.add(listener);
        added += 1;
      }
    }
    return origAdd(type, listener, options);
  };

  target.removeEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ): void {
    if (listener) {
      const key = `${type}:${typeof options === 'boolean' ? options : Boolean(options?.capture)}`;
      const set = active.get(key);
      if (set) {
        set.delete(listener);
        if (set.size === 0) active.delete(key);
      }
    }
    return origRemove(type, listener, options);
  };

  return {
    activeCount: () => {
      let total = 0;
      for (const set of active.values()) {
        total += set.size;
      }
      return total;
    },
    addedTotal: () => added,
    restore: () => {
      target.addEventListener = origAdd;
      target.removeEventListener = origRemove;
    },
  };
}

function stubOfflineFetch(
  handler?: (url: string, init?: RequestInit) => Promise<Response> | Response,
): { restore: () => void } {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (handler) return handler(url, init);
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return {
    restore: () => {
      globalThis.fetch = origFetch;
    },
  };
}

describe('ShortcutsModal pure helpers', () => {
  it('normalizes chords across macOS glyphs and platform modifier names', () => {
    assert.equal(normalizeShortcutChord('⌘+Shift+Z', { mac: true }), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('Ctrl+Shift+Z', { mac: false }), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('⌥←'), 'alt+arrowleft');
    assert.equal(normalizeShortcutChord(' '), 'space');
    assert.equal(normalizeShortcutChord('+'), '+');
    assert.equal(normalizeShortcutChord('Mod++'), 'mod++');
    assert.equal(normalizeShortcutChord(''), '');
    assert.equal(normalizeShortcutChord(null as unknown as string), '');
  });

  it('detects conflicts within the same scope and ignores pointer labels', () => {
    const sample: readonly ShortcutGroup[] = [
      {
        id: 'navigation',
        title: 'Nav',
        items: [
          { keys: ['Mod+K'], description: 'Alpha' },
          { keys: ['Ctrl+K'], description: 'Beta' },
          { keys: ['Click', 'Drag'], description: 'Pointer A' },
          { keys: ['Click'], description: 'Pointer B' },
        ],
      },
      {
        id: 'camera',
        title: 'Cam',
        scope: IN_3D_VIEW_SCOPE,
        items: [{ keys: ['Mod+K'], description: 'Scoped Gamma' }],
      },
    ];
    const conflicts = findShortcutConflicts(sample, { mac: false });
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].chord, 'mod+k');
    assert.equal(conflicts[0].entries.length, 2);
  });

  it('resolves scopes and explorer notes consistently', () => {
    const camGroup = SHORTCUT_GROUPS.find((g) => g.id === 'camera')!;
    const camUndo = camGroup.items.find((i) => i.description === 'Camera Undo')!;
    assert.equal(shortcutScope(camGroup, camUndo), IN_3D_VIEW_SCOPE);
    assert.equal(shortcutExplorerNote(camGroup, camUndo), '');
  });
});

describe('ShortcutsModal lifecycle, ARIA, Escape, and backdrop guard', () => {
  it('opens with ARIA semantics, traps region role, blurs before aria-hidden, and restores opener focus', async () => {
    await withDom(async ({ document, window }) => {
      const opener = document.createElement('button');
      opener.textContent = 'Open Shortcuts';
      document.body.appendChild(opener);
      opener.focus();

      let closeCount = 0;
      const modal = new ShortcutsModal({ onClose: () => { closeCount += 1; } });
      assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
      assert.equal(modal.isOpen(), false);

      const dialog = modal.el.querySelector('[role="dialog"]');
      const body = modal.el.querySelector('.shortcuts-body');
      assert.equal(dialog?.getAttribute('aria-modal'), 'true');
      assert.equal(dialog?.getAttribute('aria-labelledby'), 'cgs-shortcuts-title');
      assert.equal(body?.getAttribute('role'), 'region');

      modal.open();
      assert.equal(modal.isOpen(), true);
      assert.equal(modal.el.isConnected, true);
      assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
      await flushAsync();

      const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-shortcuts-close]')!;
      assert.equal(document.activeElement, closeBtn);

      let activeDuringAriaHidden: Element | null = null;
      const origSetAttr = modal.el.setAttribute.bind(modal.el);
      modal.el.setAttribute = (name: string, value: string) => {
        if (name === 'aria-hidden' && value === 'true') {
          activeDuringAriaHidden = document.activeElement;
        }
        origSetAttr(name, value);
      };

      modal.close({ silent: true });
      assert.equal(modal.isOpen(), false);
      assert.equal(closeCount, 1);
      assert.notEqual(activeDuringAriaHidden, closeBtn);
      assert.equal(modal.el.contains(activeDuringAriaHidden), false);

      await flushAsync();
      assert.equal(document.activeElement, opener);

      modal.el.setAttribute = origSetAttr;
      modal.dispose();
      // Calling dispose again is idempotent; open after dispose is a no-op
      modal.dispose();
      modal.open();
      assert.equal(modal.isOpen(), false);
      void window;
    });
  });

  it('guards Escape against composing, modifiers, defaultPrevented, and nested overlays', async () => {
    await withDom(async ({ document, window }) => {
      const modal = new ShortcutsModal();
      modal.open();
      await flushAsync();

      const fireEsc = (init: {
        isComposing?: boolean;
        keyCode?: number;
        ctrlKey?: boolean;
        metaKey?: boolean;
        altKey?: boolean;
      }) => {
        const ev = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          isComposing: init.isComposing,
          ctrlKey: init.ctrlKey,
          metaKey: init.metaKey,
          altKey: init.altKey,
        });
        if (typeof init.keyCode === 'number') {
          Object.defineProperty(ev, 'keyCode', { value: init.keyCode });
        }
        document.dispatchEvent(ev as unknown as Event);
        return ev;
      };

      fireEsc({ isComposing: true });
      assert.equal(modal.isOpen(), true);
      fireEsc({ keyCode: 229 });
      assert.equal(modal.isOpen(), true);
      fireEsc({ ctrlKey: true });
      assert.equal(modal.isOpen(), true);
      fireEsc({ metaKey: true });
      assert.equal(modal.isOpen(), true);
      fireEsc({ altKey: true });
      assert.equal(modal.isOpen(), true);

      const prevented = new window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      prevented.preventDefault();
      document.dispatchEvent(prevented as unknown as Event);
      assert.equal(modal.isOpen(), true);

      // Nested visible modal overlay blocks Escape on ShortcutsModal
      const nested = document.createElement('div');
      nested.className = 'modal-backdrop open';
      document.body.appendChild(nested);
      fireEsc({});
      assert.equal(modal.isOpen(), true);
      nested.remove();

      const closingEv = fireEsc({});
      assert.equal(closingEv.defaultPrevented, true);
      assert.equal(modal.isOpen(), false);
      modal.dispose();
    });
  });

  it('blocks card-to-backdrop drags and non-primary clicks, and removes all global listeners on close', async () => {
    await withDom(async ({ document, window }) => {
      const docSpy = installEventListenerSpy(document);
      const winSpy = installEventListenerSpy(window as unknown as EventTarget);
      try {
        const modal = new ShortcutsModal();
        assert.equal(docSpy.activeCount(), 0);
        assert.equal(winSpy.activeCount(), 0);

        modal.open();
        assert.ok(docSpy.activeCount() > 0);
        const card = modal.el.querySelector<HTMLElement>('.shortcuts-card')!;

        // Drag starting inside card and releasing on backdrop must not close
        card.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Right-click on backdrop must not close
        modal.el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 2 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 2 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 2 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Clean primary click on backdrop closes modal
        modal.el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.equal(docSpy.activeCount(), 0);
        assert.equal(winSpy.activeCount(), 0);

        // Programmatic click also works while open
        modal.open();
        modal.el.click();
        assert.equal(modal.isOpen(), false);
        assert.equal(docSpy.activeCount(), 0);
        assert.equal(winSpy.activeCount(), 0);

        modal.dispose();
        assert.equal(docSpy.activeCount(), 0);
        assert.equal(winSpy.activeCount(), 0);
      } finally {
        docSpy.restore();
        winSpy.restore();
      }
    });
  });

  it('cancels pending open/restore RAF callbacks on immediate close/dispose', async () => {
    await withDom(async ({ document }) => {
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();

      const modal = new ShortcutsModal();
      modal.open();
      modal.close({ silent: true });
      modal.dispose();
      await flushAsync();
      assert.equal(modal.isOpen(), false);
      assert.equal(modal.el.isConnected, false);
    });
  });
});

describe('SettingsModal pure helpers', () => {
  it('buildBulkMissingBackendsCommand tolerates null/partial items and skips non-command hints', () => {
    const pkgs = [
      null as unknown as BackendPackageStatusItem,
      {
        id: 'cloudy',
        toolkit_id: 'cloudy',
        name: 'Cloudy',
        category: 'RT',
        kind: 'binary',
        import_name: 'cloudy',
        pip_package: 'cloudy',
        installed: false,
        version: null,
        mode: 'auto',
        install_cmd: 'No pip package: build from source',
      },
      {
        id: 'yt',
        toolkit_id: 'yt',
        name: 'yt',
        category: 'Sim',
        kind: 'python',
        import_name: 'yt',
        pip_package: 'yt',
        installed: false,
        version: null,
        mode: 'auto',
        install_cmd: 'pip install yt',
        mamba_cmd: 'mamba install -c conda-forge yt',
      },
      {
        id: 'mystery',
        toolkit_id: 'mystery',
        name: 'Mystery',
        category: 'Sim',
        kind: 'python',
        import_name: 'mystery',
        pip_package: '',
        installed: false,
        version: null,
        mode: 'auto',
        install_cmd: 'No pip package: build from source',
      },
    ] as readonly BackendPackageStatusItem[];

    assert.equal(buildBulkMissingBackendsCommand(pkgs, 'pip'), 'pip install yt');
    assert.equal(buildBulkMissingBackendsCommand(pkgs, 'mamba'), 'mamba install -c conda-forge yt');
    assert.equal(
      buildBulkMissingBackendsCommand(null as unknown as BackendPackageStatusItem[], 'pip'),
      null,
    );
  });
});

describe('SettingsModal lifecycle, security hygiene, and offline hardening', () => {
  it('handles drag-safe backdrop, Escape guards, search-first Escape, blur-before-aria-hidden, and listener cleanup', async () => {
    const fetchStub = stubOfflineFetch();
    try {
      await withDom(async ({ document, window }) => {
        clearAllAiProviderApiKeys();
        settingsStore.reset();
        const docSpy = installEventListenerSpy(document);
        const winSpy = installEventListenerSpy(window as unknown as EventTarget);
        try {
          const modal = new SettingsModal();
          document.body.appendChild(modal.el);
          assert.equal(docSpy.activeCount(), 0);
          assert.equal(winSpy.activeCount(), 0);

          modal.open('appearance');
          assert.equal(modal.isOpen(), true);
          const card = modal.el.querySelector<HTMLElement>('.settings-card')!;
          assert.ok(docSpy.activeCount() > 0);

          // Card-to-backdrop drag must not close
          card.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
          modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
          modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
          assert.equal(modal.isOpen(), true);

          // Right-click on backdrop must not close
          modal.el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 2 }) as unknown as Event);
          modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 2 }) as unknown as Event);
          modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 2 }) as unknown as Event);
          assert.equal(modal.isOpen(), true);

          // Composing or modified Escape on modal.el must not close
          const composingEsc = new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
            isComposing: true,
          });
          modal.el.dispatchEvent(composingEsc as unknown as Event);
          assert.equal(modal.isOpen(), true);

          const ctrlEsc = new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
          });
          modal.el.dispatchEvent(ctrlEsc as unknown as Event);
          assert.equal(modal.isOpen(), true);

          // Nested open modal overlay blocks Escape
          const nested = document.createElement('div');
          nested.className = 'modal-backdrop open';
          document.body.appendChild(nested);
          const blockedEsc = new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          });
          modal.el.dispatchEvent(blockedEsc as unknown as Event);
          assert.equal(modal.isOpen(), true);
          nested.remove();

          // First Escape clears search query instead of closing
          const searchInput = modal.el.querySelector<HTMLInputElement>('[data-slot="settings-search"]')!;
          searchInput.value = 'theme';
          searchInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
          const clearEsc = new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          });
          document.dispatchEvent(clearEsc as unknown as Event);
          assert.equal(modal.isOpen(), true);
          assert.equal(searchInput.value, '');

          // Blur happens before aria-hidden="true"
          const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="close-settings"]')!;
          closeBtn.focus();
          let activeAtAriaHidden: Element | null = null;
          const origSetAttr = modal.el.setAttribute.bind(modal.el);
          modal.el.setAttribute = (name: string, value: string) => {
            if (name === 'aria-hidden' && value === 'true') {
              activeAtAriaHidden = document.activeElement;
            }
            origSetAttr(name, value);
          };

          const closeEsc = new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          });
          document.dispatchEvent(closeEsc as unknown as Event);
          assert.equal(modal.isOpen(), false);
          assert.equal(modal.el.contains(activeAtAriaHidden), false);
          assert.equal(docSpy.activeCount(), 0);
          assert.equal(winSpy.activeCount(), 0);

          modal.el.setAttribute = origSetAttr;
          modal.destroy();
          assert.equal(docSpy.activeCount(), 0);
          assert.equal(winSpy.activeCount(), 0);
        } finally {
          docSpy.restore();
          winSpy.restore();
        }
      });
    } finally {
      fetchStub.restore();
    }
  });

  it('clears unsubmitted AI and TNG inputs and resets visibility toggle on close, clear, and destroy', async () => {
    const fetchStub = stubOfflineFetch();
    try {
      await withDom(async ({ document }) => {
        clearAllAiProviderApiKeys();
        setTngSessionApiKey('');
        settingsStore.reset();
        const modal = new SettingsModal();
        document.body.appendChild(modal.el);

        const aiInput = modal.el.querySelector<HTMLInputElement>('[data-slot="ai-key-input"]')!;
        const toggleBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="toggle-ai-key-vis"]')!;
        const tngInput = modal.el.querySelector<HTMLInputElement>('[data-slot="tng-key-input"]')!;
        const clearAiBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="clear-ai-key"]')!;
        const clearTngBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="clear-tng-key"]')!;

        // Close wipes unsubmitted inputs and hides password reveal
        modal.open('ai_providers');
        aiInput.value = 'offline-fixture-alpha';
        toggleBtn.click();
        assert.equal(aiInput.type, 'text');
        assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
        tngInput.value = 'offline-fixture-beta';

        modal.close({ silent: true });
        assert.equal(aiInput.value, '');
        assert.equal(aiInput.type, 'password');
        assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(toggleBtn.textContent, 'Show');
        assert.equal(tngInput.value, '');

        // Clear buttons reset both value and visibility
        modal.open('ai_providers');
        aiInput.value = 'offline-fixture-gamma';
        toggleBtn.click();
        clearAiBtn.click();
        assert.equal(aiInput.value, '');
        assert.equal(aiInput.type, 'password');
        assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');

        tngInput.value = 'offline-fixture-delta';
        clearTngBtn.click();
        assert.equal(tngInput.value, '');

        // Destroy while closed still clears unsubmitted inputs
        aiInput.value = 'offline-fixture-epsilon';
        tngInput.value = 'offline-fixture-zeta';
        modal.close({ silent: true });
        aiInput.value = 'offline-fixture-eta';
        tngInput.value = 'offline-fixture-theta';
        modal.destroy();
        assert.equal(aiInput.value, '');
        assert.equal(tngInput.value, '');

        // Exported JSON never contains synthetic input strings
        const exported = settingsStore.exportJson();
        assert.equal(exported.includes('offline-fixture-'), false);
      });
    } finally {
      fetchStub.restore();
    }
  });

  it('recovers from corrupted localStorage settings and rejects oversized imports', async () => {
    const fetchStub = stubOfflineFetch();
    try {
      await withDom(async ({ document, window }) => {
        window.localStorage.setItem('halosight.settings.v1', '{not-valid-json');
        window.localStorage.setItem('cgs.settings.v1', '{not-valid-json');
        settingsStore.reset();
        const notices: Array<[string, string | undefined]> = [];
        const modal = new SettingsModal({
          onNotify: (msg, sub) => notices.push([msg, sub]),
        });
        document.body.appendChild(modal.el);
        modal.open('appearance');

        const expRange = modal.el.querySelector<HTMLInputElement>('[data-setting-range="viewportExposure"]');
        assert.equal(expRange?.value, '1');
        const expBadge = modal.el.querySelector('[data-slot="viewport-exposure-val"]')?.textContent ?? '';
        assert.equal(expBadge.includes('NaN'), false);

        const importInput = modal.el.querySelector<HTMLInputElement>('[data-slot="settings-import-input"]')!;
        const fakeLargeFile = {
          size: 6 * 1024 * 1024,
          text: async () => '{}',
        };
        Object.defineProperty(importInput, 'files', {
          configurable: true,
          value: [fakeLargeFile],
        });
        importInput.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync();

        assert.ok(notices.some(([m, s]) => m === 'Import failed' && /5 MB/i.test(s ?? '')));

        notices.length = 0;
        const fakeUnderReportedFile = {
          size: 16,
          text: async () => 'x'.repeat(5 * 1024 * 1024 + 1),
        };
        Object.defineProperty(importInput, 'files', {
          configurable: true,
          value: [fakeUnderReportedFile],
        });
        importInput.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync();

        assert.ok(notices.some(([m, s]) => m === 'Import failed' && /5 MB/i.test(s ?? '')));
        modal.destroy();
      });
    } finally {
      fetchStub.restore();
    }
  });

  it('aborts in-flight probes on destroy even when already closed, and ignores stale resolutions', async () => {
    const diagGate = deferred<Response>();
    const backendsGate = deferred<Response>();
    const testGate = deferred<Response>();
    const abortedSignals: string[] = [];

    const fetchStub = stubOfflineFetch((url, init) => {
      if (url.endsWith('/api/chat/status')) {
        init?.signal?.addEventListener('abort', () => abortedSignals.push('chat'));
        return diagGate.promise;
      }
      if (url.includes('/api/backends/status')) {
        init?.signal?.addEventListener('abort', () => abortedSignals.push('backends'));
        return backendsGate.promise;
      }
      if (url.endsWith('/api/ai/proxy/test')) {
        init?.signal?.addEventListener('abort', () => abortedSignals.push('ai-test'));
        return testGate.promise;
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    try {
      await withDom(async ({ document }) => {
        const modal = new SettingsModal();
        document.body.appendChild(modal.el);

        // Start probes while closed (simulating direct click/method call) and verify destroy() aborts all
        const diagPromise = (modal as unknown as { refreshDiagnostics: () => Promise<void> }).refreshDiagnostics();
        const backendsPromise = modal.refreshBackendsStatus(true);
        const testBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="test-ai-connection"]')!;
        testBtn.click();

        modal.destroy();
        assert.ok(abortedSignals.includes('chat'));
        assert.ok(abortedSignals.includes('backends'));
        assert.ok(abortedSignals.includes('ai-test'));

        diagGate.resolve(
          new Response(JSON.stringify({ enabled: true, mode: 'direct', model: 'late' }), { status: 200 }),
        );
        backendsGate.resolve(
          new Response(JSON.stringify({ ok: true, packages: [], total_packages: 0, installed_packages: 0 }), {
            status: 200,
          }),
        );
        testGate.resolve(
          new Response(JSON.stringify({ ok: true, message: 'late-ok', latency_ms: 5 }), { status: 200 }),
        );
        await Promise.all([diagPromise, backendsPromise, flushAsync()]);

        assert.notEqual(
          modal.el.querySelector('[data-diag="chat-model"]')?.textContent,
          'Model: late, Burst: 0/0',
        );
        assert.notEqual(
          modal.el.querySelector('[data-slot="ai-test-result"]')?.textContent,
          'late-ok, 5 ms',
        );
      });
    } finally {
      fetchStub.restore();
    }
  });

  it('sanitizes malformed diagnostics, backend status, AI test, and detection payloads without double-escaping', async () => {
    const fetchStub = stubOfflineFetch((url) => {
      if (url.endsWith('/api/chat/status')) {
        return new Response(
          JSON.stringify({
            enabled: true,
            mode: 'direct',
            model: 'offline-model',
            client_daily_used: 'bad-num',
            client_daily_limit: -5,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/tng/simulations')) {
        // Non-object array payload should be ignored cleanly
        return new Response(JSON.stringify(['unexpected']), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/telemetry')) {
        return new Response(
          JSON.stringify({
            engine_mode: 'rust&gpu',
            cache_mb: Number.NaN,
            rss_mb: 'oops',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/api/backends/status')) {
        return new Response(
          JSON.stringify({
            ok: true,
            python_version: '3.12',
            python_executable: '/usr/bin/python3',
            env_type: 'venv',
            total_packages: 2,
            installed_packages: 1,
            modes: { yt: 'upstream', bad: 'invalid-mode' },
            packages: [
              null,
              { invalid: true },
              {
                id: 'yt',
                toolkit_id: 'yt',
                name: 'yt',
                category: 'Sim',
                kind: 'python',
                import_name: 'yt',
                pip_package: 'yt',
                installed: true,
                version: '4.3',
                mode: 'auto',
                install_cmd: 'pip install yt',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/ai/proxy/test')) {
        return new Response(JSON.stringify(['not-an-object']), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/ai/providers/detect')) {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    try {
      await withDom(async ({ document }) => {
        settingsStore.reset();
        const modal = new SettingsModal();
        document.body.appendChild(modal.el);
        modal.open('data_hpc');
        await flushAsync();

        // No NaN in quota readout; engine_mode textContent is not double-escaped
        assert.equal(modal.el.querySelector('[data-diag="chat-quota-text"]')?.textContent, '0 / 50 today');
        assert.equal(modal.el.querySelector('[data-diag="engine-mode-badge"]')?.textContent, 'rust&gpu');
        assert.equal(modal.el.querySelector('[data-diag="cache-rss"]')?.textContent, '—');

        // Backends status drops null/invalid packages and invalid modes
        await modal.refreshBackendsStatus(true);
        const rows = modal.el.querySelectorAll('[data-backend-row]');
        assert.equal(rows.length, 1);
        assert.equal(settingsStore.get().backendModeByToolkit.yt, 'upstream');
        assert.equal('bad' in settingsStore.get().backendModeByToolkit, false);

        // AI proxy test handles array JSON cleanly; detection handles partial object
        modal.setTab('ai_providers');
        modal.el.querySelector<HTMLButtonElement>('[data-action="test-ai-connection"]')?.click();
        await flushAsync();
        assert.equal(modal.el.querySelector('[data-slot="ai-test-result"]')?.textContent, 'Connection failed');
        assert.equal(modal.el.querySelector('[data-detect-badge="env"]')?.textContent, 'Env (None)');

        modal.destroy();
      });
    } finally {
      fetchStub.restore();
    }
  });

  it('clears armed reset timers on close/destroy even if button was removed, and cleans execCommand textarea', async () => {
    const fetchStub = stubOfflineFetch();
    try {
      await withDom(async ({ document }) => {
        const modal = new SettingsModal();
        document.body.appendChild(modal.el);
        modal.open('appearance');

        const resetBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="reset-settings"]')!;
        resetBtn.click();
        assert.equal(resetBtn.dataset.resetArmed, 'true');
        resetBtn.remove();

        // Closing disarms timers tracked in resetConfirmTimers even for detached buttons
        modal.close({ silent: true });
        assert.equal(resetBtn.dataset.resetArmed, undefined);
        assert.equal(resetBtn.classList.contains('is-armed'), false);

        // Clipboard execCommand fallback must not leak temporary textarea when throwing
        const origExec = document.execCommand;
        document.execCommand = () => {
          throw new Error('blocked');
        };
        try {
          const ok = await (
            modal as unknown as { writeClipboardText: (t: string) => Promise<boolean> }
          ).writeClipboardText('sample-text');
          assert.equal(ok, false);
          assert.equal(document.body.querySelectorAll('textarea').length, 0);
        } finally {
          document.execCommand = origExec;
        }

        modal.destroy();
      });
    } finally {
      fetchStub.restore();
    }
  });
});
