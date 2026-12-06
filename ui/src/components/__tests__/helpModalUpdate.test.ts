import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { HelpModal } from '../HelpModal';
import { store } from '../../state/store';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushAsync(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function makeCheckUpdatePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    current_version: '0.8.2',
    latest_version: '0.8.2',
    update_available: false,
    release_url: 'https://github.com/tanmay-starslab/halosight/releases',
    notes: '',
    assets: [],
    platform: 'linux',
    arch: 'x86_64',
    status: 'up_to_date',
    ...overrides,
  };
}

describe('HelpModal Software Update dialog behavior (happy-dom)', () => {
  it('treats /api/check-update releases_page fallback as unverified offline badge, never "You are up to date"', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify(
            makeCheckUpdatePayload({
              status: 'releases_page',
              update_available: false,
            }),
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.append(modal.el, modal.updateEl);
      try {
        store.openUpdateModal();
        await flushAsync();
        await flushAsync();

        const dot = modal.updateEl.querySelector('.update-dot');
        const statusBox = modal.updateEl.querySelector('.update-status-box');
        const errEl = modal.updateEl.querySelector<HTMLElement>('[data-slot="update-error"]');
        assert.ok(dot?.classList.contains('update-dot-offline'), 'releases_page fallback must use update-dot-offline');
        assert.equal(dot?.classList.contains('update-dot-ok'), false);
        assert.doesNotMatch(statusBox?.textContent ?? '', /You are up to date/);
        assert.match(statusBox?.textContent ?? '', /Could not check GitHub Releases/);
        assert.equal(errEl?.hidden, true, 'unsigned/browser fallback must not show a desktop error');
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('surfaces desktopUpdateCheck() IPC errors distinctly from unconfigured builds and shows signed up-to-date when desk confirms', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify(makeCheckUpdatePayload({ status: 'releases_page' })),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      let mode: 'error' | 'signed-ok' = 'error';
      const w = window as unknown as Record<string, unknown>;
      w.location = { protocol: 'tauri:', hostname: 'localhost' };
      w.__TAURI__ = {
        core: {
          invoke: async (cmd: string) => {
            if (cmd !== 'desktop_update_check') return null;
            if (mode === 'error') {
              throw new Error('manifest fetch failed (503)');
            }
            return { enabled: true, available: false, version: null, notes: null };
          },
        },
      };

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.append(modal.el, modal.updateEl);
      try {
        store.openUpdateModal();
        await flushAsync();
        await flushAsync();

        const dotErr = modal.updateEl.querySelector('.update-dot');
        const errEl = modal.updateEl.querySelector<HTMLElement>('[data-slot="update-error"]');
        assert.ok(dotErr?.classList.contains('update-dot-offline'));
        assert.equal(errEl?.hidden, false);
        assert.match(errEl?.textContent ?? '', /manifest fetch failed \(503\)/);

        mode = 'signed-ok';
        modal.updateEl.querySelector<HTMLButtonElement>('[data-action="recheck-update"]')?.click();
        await flushAsync();
        await flushAsync();

        const dotOk = modal.updateEl.querySelector('.update-dot');
        const statusBox = modal.updateEl.querySelector('.update-status-box');
        const errAfter = modal.updateEl.querySelector<HTMLElement>('[data-slot="update-error"]');
        assert.ok(dotOk?.classList.contains('update-dot-ok'));
        assert.match(statusBox?.textContent ?? '', /You are up to date/);
        assert.equal(errAfter?.hidden, true);
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('never shows "You are up to date" or update-dot-ok when /api/check-update reports up_to_date but signed desktop check fails', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify(makeCheckUpdatePayload({ status: 'up_to_date', update_available: false })),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      const w = window as unknown as Record<string, unknown>;
      w.location = { protocol: 'tauri:', hostname: 'localhost' };
      w.__TAURI__ = {
        core: {
          invoke: async (cmd: string) => {
            if (cmd === 'desktop_update_check') {
              throw new Error('minisign signature verification failed');
            }
            return null;
          },
        },
      };

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.append(modal.el, modal.updateEl);
      try {
        store.openUpdateModal();
        await flushAsync();
        await flushAsync();

        const dot = modal.updateEl.querySelector('.update-dot');
        const statusBox = modal.updateEl.querySelector('.update-status-box');
        const errEl = modal.updateEl.querySelector<HTMLElement>('[data-slot="update-error"]');
        assert.ok(dot?.classList.contains('update-dot-offline'), 'signed check error must use offline/warning dot');
        assert.equal(dot?.classList.contains('update-dot-ok'), false, 'signed check error must not show green ok dot');
        assert.doesNotMatch(statusBox?.textContent ?? '', /You are up to date/);
        assert.match(statusBox?.textContent ?? '', /Could not verify signed update/);
        assert.equal(errEl?.hidden, false);
        assert.match(errEl?.textContent ?? '', /minisign signature verification failed/);
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('merges desk.notes when /api/check-update falls back offline and blocks Re-check during install', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => {
        throw new Error('network down');
      }) as typeof fetch;

      const installGate = deferred<void>();
      let installCalls = 0;
      let checkCalls = 0;
      let installArgs: Record<string, unknown> | undefined;
      const progressListeners: Array<(ev: { payload?: { stage: string; downloaded_bytes: number; total_bytes: number | null } }) => void> = [];
      let unlistened = false;

      const w = window as unknown as Record<string, unknown>;
      w.location = { protocol: 'tauri:', hostname: 'localhost' };
      w.__TAURI__ = {
        core: {
          invoke: async (cmd: string, args?: Record<string, unknown>) => {
            if (cmd === 'desktop_update_check') {
              checkCalls += 1;
              return {
                enabled: true,
                available: true,
                version: '0.9.0',
                notes: 'Signed latest.json changelog entry',
              };
            }
            if (cmd === 'desktop_update_install') {
              installCalls += 1;
              installArgs = args;
              return installGate.promise;
            }
            return null;
          },
        },
        event: {
          listen: async (
            eventName: string,
            cb: (ev: { payload?: { stage: string; downloaded_bytes: number; total_bytes: number | null } }) => void,
          ) => {
            assert.equal(eventName, 'cgs-update-progress');
            progressListeners.push(cb);
            return () => {
              unlistened = true;
            };
          },
        },
      };

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.append(modal.el, modal.updateEl);
      try {
        store.openUpdateModal();
        await flushAsync();
        await flushAsync();

        const notesEl = modal.updateEl.querySelector('.update-notes');
        assert.match(notesEl?.textContent ?? '', /Signed latest\.json changelog entry/);

        const installBtn = modal.updateEl.querySelector<HTMLButtonElement>('[data-action="install-update"]');
        const recheckBtn = modal.updateEl.querySelector<HTMLButtonElement>('[data-action="recheck-update"]');
        assert.ok(installBtn);
        assert.ok(recheckBtn);

        installBtn.click();
        await flushAsync();
        assert.equal(installCalls, 1);
        assert.deepEqual(installArgs, { expectedVersion: '0.9.0' });
        assert.equal(installBtn.disabled, true);
        assert.equal(recheckBtn.disabled, true, 'Re-check must be disabled while install is in flight');

        // Clicking Re-check mid-install must not trigger a new check or wipe the installing state.
        recheckBtn.click();
        assert.equal(checkCalls, 1);
        assert.equal(installBtn.textContent, 'Installing…');

        // Progress events update the install button text live
        assert.equal(progressListeners.length, 1);
        progressListeners[0]({ payload: { stage: 'downloading', downloaded_bytes: 500, total_bytes: 1000 } });
        assert.equal(installBtn.textContent, 'Downloading… 50%');
        progressListeners[0]({ payload: { stage: 'installing', downloaded_bytes: 1000, total_bytes: null } });
        assert.equal(installBtn.textContent, 'Installing…');

        installGate.reject(new Error('signature verification failed'));
        await flushAsync();
        await flushAsync();

        assert.equal(unlistened, true, 'cgs-update-progress listener must be disposed after install completes/fails');
        assert.equal(installBtn.disabled, false);
        assert.equal(recheckBtn.disabled, false);
        assert.equal(installBtn.textContent, 'Install and restart');
        const errEl = modal.updateEl.querySelector<HTMLElement>('[data-slot="update-error"]');
        assert.equal(errEl?.hidden, false);
        assert.match(errEl?.textContent ?? '', /signature verification failed/);
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('ignores out-of-order runUpdateCheck() responses and closed modal state, and destroy() removes updateEl', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const firstReq = deferred<Response>();
      const secondReq = deferred<Response>();
      let call = 0;

      globalThis.fetch = (() => {
        call += 1;
        return call === 1 ? firstReq.promise : secondReq.promise;
      }) as unknown as typeof fetch;

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.append(modal.el, modal.updateEl);
      try {
        store.openUpdateModal();
        await flushAsync();

        // Trigger a second check before the first finishes (e.g. closing & reopening or rechecking).
        store.patch({ updateModalOpen: false });
        store.openUpdateModal();
        await flushAsync();

        // Second request resolves first with v0.9.5 update available.
        secondReq.resolve(
          new Response(
            JSON.stringify(
              makeCheckUpdatePayload({
                latest_version: '0.9.5',
                update_available: true,
                status: 'update_available',
              }),
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await flushAsync();
        await flushAsync();

        assert.match(modal.updateEl.textContent ?? '', /v0\.9\.5/);

        // Stale first request now resolves with offline fallback — must NOT overwrite v0.9.5!
        firstReq.resolve(
          new Response(
            JSON.stringify(makeCheckUpdatePayload({ status: 'releases_page' })),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await flushAsync();
        await flushAsync();

        assert.match(modal.updateEl.textContent ?? '', /v0\.9\.5/);
        assert.doesNotMatch(modal.updateEl.textContent ?? '', /Could not check GitHub Releases/);

        // Closing the modal while a new check is pending must prevent DOM mutation.
        const thirdReq = deferred<Response>();
        globalThis.fetch = (() => thirdReq.promise) as unknown as typeof fetch;
        modal.updateEl.querySelector<HTMLButtonElement>('[data-action="recheck-update"]')?.click();
        await flushAsync();
        store.patch({ updateModalOpen: false });
        thirdReq.resolve(
          new Response(
            JSON.stringify(makeCheckUpdatePayload({ latest_version: '9.9.9', update_available: true, status: 'update_available' })),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await flushAsync();
        assert.doesNotMatch(modal.updateEl.textContent ?? '', /9\.9\.9/);
      } finally {
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        assert.equal(modal.updateEl.isConnected, false, 'destroy() must remove updateEl from the DOM');
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('activates/deactivates HelpModal and updateEl focus traps across store.openHelp(), open(), backdrop/X/Esc close, and restores focus', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(makeCheckUpdatePayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      store.closeAllModals();
      const opener = document.createElement('button');
      opener.textContent = 'Open Help';
      document.body.appendChild(opener);

      const modal = new HelpModal();
      document.body.append(modal.el, modal.updateEl);

      try {
        // 1. Open via store.openHelp() -> focus trap activates and traps Tab
        opener.focus();
        store.openHelp('quickstart');
        await flushAsync();
        assert.equal(modal.el.classList.contains('open'), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(modal.el.contains(document.activeElement), 'focus must move inside HelpModal');

        const helpFocusables = Array.from(
          modal.el.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]'),
        );
        assert.ok(helpFocusables.length >= 2);
        const lastHelpEl = helpFocusables[helpFocusables.length - 1];
        lastHelpEl.focus();
        const tabEv = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        document.dispatchEvent(tabEv as unknown as Event);
        assert.equal(tabEv.defaultPrevented, true, 'Tab at end of HelpModal must wrap inside trap');
        assert.strictEqual(document.activeElement, helpFocusables[0]);

        // 2. Backdrop click deactivates trap and restores focus to opener
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event);
        await flushAsync();
        assert.equal(store.get().helpModalOpen, false);
        assert.strictEqual(document.activeElement, opener, 'backdrop click must restore focus to opener');

        // 3. Re-opening via modal.open() after backdrop close still activates trap and restores on Esc/X
        modal.open('credits');
        await flushAsync();
        assert.ok(modal.el.contains(document.activeElement), 'subsequent modal.open() must focus inside modal');
        const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="close-help"]');
        assert.ok(closeBtn);
        closeBtn.click();
        await flushAsync();
        assert.equal(store.get().helpModalOpen, false);
        assert.strictEqual(document.activeElement, opener, 'X close button must restore focus to opener');

        // 4. Opening via open() and closing via store.patch({ helpModalOpen: false }) deactivates trap
        modal.open('shortcuts');
        await flushAsync();
        assert.ok(modal.el.contains(document.activeElement));
        store.patch({ helpModalOpen: false });
        await flushAsync();
        assert.strictEqual(document.activeElement, opener);

        // 5. updateEl traps focus when opened via store.openUpdateModal() and restores on close/Esc
        opener.focus();
        store.openUpdateModal();
        await flushAsync();
        await flushAsync();
        assert.equal(modal.updateEl.classList.contains('open'), true);
        assert.ok(modal.updateEl.contains(document.activeElement), 'updateEl must receive focus when opened');

        const updFocusables = Array.from(
          modal.updateEl.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]'),
        );
        assert.ok(updFocusables.length >= 2);
        updFocusables[updFocusables.length - 1].focus();
        const updTab = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        document.dispatchEvent(updTab as unknown as Event);
        assert.equal(updTab.defaultPrevented, true, 'Tab in updateEl must wrap inside ModalFocusTrap');
        assert.strictEqual(document.activeElement, updFocusables[0]);

        const escEv = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.dispatchEvent(escEv as unknown as Event);
        await flushAsync();
        assert.equal(store.get().updateModalOpen, false);
        assert.strictEqual(document.activeElement, opener, 'Escape on updateEl must close and restore focus');
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('switches documentation tabs via click and ArrowDown/ArrowUp/Home/End, copies BibTeX/links, refreshes cache stats, and runs two-click SSD cache clear', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const clipboardWrites: string[] = [];
      let cleared = false;

      Object.defineProperty(window.navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (txt: string) => {
            clipboardWrites.push(txt);
          },
        },
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: window.navigator,
      });

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/stats')) {
          return new Response(
            JSON.stringify(
              cleared
                ? { cache_files: 0, cache_mb: 0, scales: {}, core_version: '0.8.2' }
                : {
                    cache_files: 12,
                    cache_mb: 48.5,
                    scales: { CGM: 8, ICM: 4 },
                    core_version: '0.8.2',
                    cache_dir: '/tmp/cgs-cache',
                  },
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/cache/clear') && init?.method === 'POST') {
          cleared = true;
          return new Response(JSON.stringify({ cleared_files: 12, cleared_mb: 48.5 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.append(modal.el, modal.updateEl);

      try {
        modal.open('quickstart');
        await flushAsync();
        await flushAsync();

        // 1. Cache stats populated with scale breakdown pills
        const summaryText = modal.el.querySelector('[data-cache-summary]')?.textContent ?? '';
        assert.match(summaryText, /12 cached assets/);
        assert.match(summaryText, /48\.5 MB on SSD/);
        const scalesEl = modal.el.querySelector<HTMLElement>('[data-cache-scales]');
        assert.equal(scalesEl?.hidden, false);
        assert.match(scalesEl?.textContent ?? '', /CGM: 8/);
        assert.match(scalesEl?.textContent ?? '', /ICM: 4/);

        // 2. Keyboard tab navigation (ArrowDown / Home / End) and HDF5 tab copy matching TopHeader
        const quickTab = modal.el.querySelector<HTMLButtonElement>('[data-help-tab="quickstart"]')!;
        const catalogTab = modal.el.querySelector<HTMLButtonElement>('[data-help-tab="catalog"]')!;
        const creditsTab = modal.el.querySelector<HTMLButtonElement>('[data-help-tab="credits"]')!;
        quickTab.focus();
        quickTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(store.get().helpTab, 'catalog');
        assert.strictEqual(document.activeElement, catalogTab);
        assert.equal(catalogTab.getAttribute('aria-selected'), 'true');
        assert.equal(catalogTab.tabIndex, 0);
        assert.equal(quickTab.tabIndex, -1);

        catalogTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(store.get().helpTab, 'credits');
        assert.strictEqual(document.activeElement, creditsTab);

        // Copy All BibTeX
        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-bibtex"]')?.click();
        await flushAsync();
        assert.ok(clipboardWrites.some((t) => t.includes('@article{Nelson2019TNG')));

        // Copy Shareable Link
        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-share-link"]')?.click();
        await flushAsync();
        assert.equal(clipboardWrites.length >= 2, true);

        // Verify HDF5 tab matches TopHeader menu item and does not mention removed left-rail HDF5 button
        modal.el.querySelector<HTMLButtonElement>('[data-help-tab="hdf5"]')?.click();
        const hdf5Text = modal.el.querySelector('[data-slot="tab-content"]')?.textContent ?? '';
        const topHeaderSrc = readFileSync(resolve(process.cwd(), 'src', 'components', 'TopHeader.ts'), 'utf8');
        assert.match(topHeaderSrc, /Open Simulation \/ Snapshot…/);
        assert.match(hdf5Text, /File → Open Simulation \/ Snapshot…/);
        assert.doesNotMatch(hdf5Text, /left-rail HDF5 button/i);

        // 3. Two-click Clear SSD Cache confirmation
        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-cache-clear]')!;
        clearBtn.click();
        assert.equal(clearBtn.textContent, 'Confirm Clear?');
        assert.equal(clearBtn.classList.contains('is-confirm'), true);

        clearBtn.click();
        await flushAsync();
        await flushAsync();
        const feedbackEl = modal.el.querySelector<HTMLElement>('[data-cache-feedback]')!;
        assert.equal(feedbackEl.hidden, false);
        assert.match(feedbackEl.textContent ?? '', /Cleared 12 files \(48\.5 MB\)/);
        assert.match(modal.el.querySelector('[data-cache-summary]')?.textContent ?? '', /0 cached assets/);
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });
});
