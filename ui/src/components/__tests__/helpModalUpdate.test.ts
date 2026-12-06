import assert from 'node:assert/strict';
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

  it('merges desk.notes when /api/check-update falls back offline and blocks Re-check during install', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => {
        throw new Error('network down');
      }) as typeof fetch;

      const installGate = deferred<void>();
      let installCalls = 0;
      let checkCalls = 0;

      const w = window as unknown as Record<string, unknown>;
      w.location = { protocol: 'tauri:', hostname: 'localhost' };
      w.__TAURI__ = {
        core: {
          invoke: async (cmd: string) => {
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
              return installGate.promise;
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

        const notesEl = modal.updateEl.querySelector('.update-notes');
        assert.match(notesEl?.textContent ?? '', /Signed latest\.json changelog entry/);

        const installBtn = modal.updateEl.querySelector<HTMLButtonElement>('[data-action="install-update"]');
        const recheckBtn = modal.updateEl.querySelector<HTMLButtonElement>('[data-action="recheck-update"]');
        assert.ok(installBtn);
        assert.ok(recheckBtn);

        installBtn.click();
        assert.equal(installCalls, 1);
        assert.equal(installBtn.disabled, true);
        assert.equal(recheckBtn.disabled, true, 'Re-check must be disabled while install is in flight');

        // Clicking Re-check mid-install must not trigger a new check or wipe the installing state.
        recheckBtn.click();
        assert.equal(checkCalls, 1);
        assert.equal(installBtn.textContent, 'Installing…');

        installGate.reject(new Error('signature verification failed'));
        await flushAsync();
        await flushAsync();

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
});
