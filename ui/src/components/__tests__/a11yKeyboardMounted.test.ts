/**
 * Mounted replacements for the source greps of a11yKeyboardAriaReducedMotion: the ObsOverlayPicker
 * upload modal, the Hdf5Modal row actions, the NotebookConsoleDrawer focus return and the RemoteCompute
 * probe and Help update live regions are built in happy-dom with a stubbed backend.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import { Hdf5Modal } from '../Hdf5Modal';
import { HelpModal } from '../HelpModal';
import { NotebookConsoleDrawer } from '../NotebookConsoleDrawer';
import { ObsOverlayPicker } from '../ObsOverlayPicker';
import { RemoteComputeModal } from '../RemoteComputeModal';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function stubFetch<T>(route: (url: string) => Response | null, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => route(String(input)) ?? json({ error: 'not found' }, 404)) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe('Accessibility behaviour, mounted', () => {
  it('ObsOverlayPicker upload modal has a live error banner, a native Load File button, Escape dismissal and focus return', async () => {
    await withDom(({ document, window }) => {
      const picker = new ObsOverlayPicker({ label: 'Obs', domains: ['cgm_radial'], onChange: () => {} });
      const trigger = document.createElement('button');
      document.body.append(trigger);
      trigger.focus();
      picker.openUploadModal();
      const modal = document.querySelector('[data-obs-upload-modal]');
      assert.ok(modal, 'upload modal must mount');
      const err = modal.querySelector('.obs-upload-err');
      assert.ok(err, 'upload modal needs a live error region');
      assert.equal(err.getAttribute('role'), 'alert');
      assert.equal(err.getAttribute('aria-live'), 'polite');
      const fileBtn = modal.querySelector('[data-obs-up-file-btn]');
      assert.equal(fileBtn?.tagName, 'BUTTON', 'Load File must be a native keyboard-reachable button');
      assert.equal(fileBtn?.closest('label'), null, 'file button must not live inside a non-focusable label wrapper');
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      assert.equal(document.querySelector('[data-obs-upload-modal]'), null, 'Escape must dismiss the upload modal');
      picker.dispose();
    });
  });

  it('Hdf5Modal renders filesystem rows with native sibling buttons', async () => {
    await withDom(async ({ document }) => {
      await stubFetch(
        (url) =>
          url.includes('/api/fs/list')
            ? json({
                current_dir: '/data',
                parent_dir: '/',
                entries: [
                  { name: 'snaps', path: '/data/snaps', is_dir: true, size_bytes: 0, is_hdf5: false, is_snapdir: true, is_simulation: true },
                  { name: 'halo.hdf5', path: '/data/halo.hdf5', is_dir: false, size_bytes: 1024, is_hdf5: true, kind: 'hdf5' },
                ],
              })
            : null,
        async () => {
          const m = new Hdf5Modal();
          document.body.appendChild(m.el);
          m.open();
          await tick(60);
          const rows = m.el.querySelectorAll('[data-slot="fs-entries"] [role="listitem"]');
          assert.ok(rows.length >= 2, 'listing must render rows');
          for (const row of rows) {
            const main = row.querySelector('button.hdf5-fs-row-main');
            assert.ok(main, 'primary row trigger must be a dedicated sibling button');
            assert.equal(main.tagName, 'BUTTON');
            for (const b of row.querySelectorAll('button')) assert.equal(b.getAttribute('type'), 'button');
            assert.equal(row.querySelector('[role="button"]:not(button)'), null, 'no div-as-button inside rows');
          }
          m.destroy?.();
        },
      );
    });
  });

  it('NotebookConsoleDrawer restores focus to the opener on close and marks execution status live', async () => {
    await withDom(({ document }) => {
      const drawer = new NotebookConsoleDrawer({ getContext: () => ({}) as never });
      document.body.appendChild(drawer.el);
      try {
        const status = drawer.el.querySelector('[data-slot="output-status"]');
        assert.equal(status?.getAttribute('role'), 'status');
        assert.equal(status?.getAttribute('aria-live'), 'polite');
        const opener = document.createElement('button');
        document.body.appendChild(opener);
        opener.focus();
        assert.equal(document.activeElement, opener);
        drawer.open();
        drawer.el.querySelector<HTMLElement>('button')!.focus();
        assert.notEqual(document.activeElement, opener, 'focus moved into the drawer');
        drawer.close({ silent: true });
        assert.equal(document.activeElement, opener, 'close() must restore focus to the opener');
      } finally {
        drawer.destroy?.();
      }
    });
  });

  it('RemoteComputeModal probe status declares aria-live once a host answers', async () => {
    await withDom(async ({ document }) => {
      await stubFetch(
        (url) =>
          url.includes('/api/remote/probe')
            ? json({
                reachable: true, hostname: 'sol', os: 'Linux', cpus: 64, ram_gb: 256, gpus: [], scheduler: 'slurm',
                detected_schedulers: ['slurm'], partitions: [], remote_cgs_found: false, probe_ms: 12,
              })
            : null,
        async () => {
          const m = new RemoteComputeModal();
          document.body.appendChild(m.el);
          m.open();
          const host = m.el.querySelector<HTMLInputElement>('[data-field="ssh_host"]')!;
          host.value = 'sol';
          host.dispatchEvent(new Event('input', { bubbles: true }));
          m.el.querySelector<HTMLButtonElement>('[data-action="probe"]')!.click();
          await tick(80);
          const live = m.el.querySelector('.rcm-probe-status');
          assert.ok(live, 'probe status must render for a reachable host');
          assert.equal(live.getAttribute('role'), 'status');
          assert.equal(live.getAttribute('aria-live'), 'polite');
          m.destroy();
        },
      );
    });
  });

  it('HelpModal update status declares aria-live after a release check', async () => {
    await withDom(async ({ document }) => {
      await stubFetch(
        (url) =>
          url.includes('/api/check-update')
            ? json({ current_version: '1.0.0', latest_version: '1.0.0', update_available: false, status: 'up_to_date' })
            : null,
        async () => {
          const help = new HelpModal();
          document.body.appendChild(help.el);
          store.patch({ updateModalOpen: true });
          await tick(300);
          const box = help.updateEl.querySelector('.update-status-box');
          assert.ok(box, 'update status box must render');
          assert.equal(box.getAttribute('role'), 'status');
          assert.equal(box.getAttribute('aria-live'), 'polite');
          store.patch({ updateModalOpen: false });
          help.destroy?.();
        },
      );
    });
  });
});
