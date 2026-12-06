import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { openNativeSnapshot, unitToKpcFactor } from '../../api/coreClient';
import { store } from '../../state/store';
import { Hdf5Modal } from '../Hdf5Modal';
import { TngApiTab } from '../TngApiTab';

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

describe('Hdf5Modal behavioral DOM, scale/unit, focus trap, ARIA, and TngApiTab error tests', () => {
  it('buildCosmicObjectFromOpenResponse and openNativeSnapshot preserve physical boxSize*unitToKpcFactor across CGM/ICM/IGM/ISM', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let nextOpenPayload: Record<string, unknown> = {};
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/simulation/open')) {
          return jsonResp(nextOpenPayload);
        }
        return jsonResp({ error: 'mocked unavailable' }, 503);
      }) as typeof fetch;

      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);
      try {
        // 1. CGM halo: 2 * rvir_kpc = 320 kpc
        nextOpenPayload = {
          status: 'ok',
          format: 'hdf5',
          meta: { name: 'tng50_halo', rvir_kpc: 160, box_size_kpc: 500, num_cells: 1200, redshift: 0.5 },
        };
        await (modal as unknown as { openPath: (p: string) => Promise<void> }).openPath('/data/tng50_halo.hdf5');
        let active = store.get().activeObject;
        assert.equal(active.scale, 'CGM');
        assert.equal(active.unit, 'kpc');
        assert.ok(Math.abs(active.boxSize * unitToKpcFactor(active.unit) - 320) < 1e-6);

        // 2. ICM TNG-Cluster path: 2 * rvir_kpc = 2400 kpc -> 2.4 Mpc (NOT 2400 Mpc!)
        nextOpenPayload = {
          status: 'ok',
          format: 'hdf5',
          meta: { name: 'tng_cluster', rvir_kpc: 1200, box_size_kpc: 3000, num_cells: 2400, redshift: 0.1 },
        };
        await (modal as unknown as { openPath: (p: string) => Promise<void> }).openPath('/data/TNG-Cluster/halo_1.hdf5');
        active = store.get().activeObject;
        assert.equal(active.scale, 'ICM');
        assert.equal(active.unit, 'Mpc');
        assert.ok(Math.abs(active.boxSize - 2.4) < 1e-6);
        assert.ok(Math.abs(active.boxSize * unitToKpcFactor(active.unit) - 2400) < 1e-6);

        // 3. ICM via openTngCutout for TNG300-1 (path lacks 'cluster'/'icm' token)
        nextOpenPayload = {
          status: 'ok',
          format: 'hdf5',
          meta: { name: 'tng300_cutout', rvir_kpc: 1200, num_cells: 800, redshift: 0.0 },
        };
        await (modal as unknown as { openTngCutout: (p: unknown) => Promise<void> }).openTngCutout({
          path: '/cache/tng/TNG300-1_99_42.hdf5',
          sim: 'TNG300-1',
          snap: 99,
          subhaloId: 42,
          meta: { redshift: 0.0, log_mstar: 11.2 },
          cached: true,
          bytes: 1024,
          elapsedMs: 1,
        });
        active = store.get().activeObject;
        assert.equal(active.scale, 'ICM');
        assert.equal(active.unit, 'Mpc');
        assert.ok(Math.abs(active.boxSize - 2.4) < 1e-6);
        assert.ok(Math.abs(active.boxSize * unitToKpcFactor(active.unit) - 2400) < 1e-6);

        // 4. IGM path: box_size_kpc = 25000 kpc -> 25 Mpc
        nextOpenPayload = {
          status: 'ok',
          format: 'hdf5',
          meta: { name: 'cosmic_web', box_size_kpc: 25000, num_cells: 4096, redshift: 2.0 },
        };
        await (modal as unknown as { openPath: (p: string) => Promise<void> }).openPath('/data/cosmic_web_igm.hdf5');
        active = store.get().activeObject;
        assert.equal(active.scale, 'IGM');
        assert.equal(active.unit, 'Mpc');
        assert.ok(Math.abs(active.boxSize - 25) < 1e-6);
        assert.ok(Math.abs(active.boxSize * unitToKpcFactor(active.unit) - 25000) < 1e-6);

        // 5. ISM / FITS path: box_size_kpc = 12 kpc -> 12000 pc (both Hdf5Modal and openNativeSnapshot)
        nextOpenPayload = {
          status: 'ok',
          format: 'fits',
          meta: { name: 'm61_ism', box_size_kpc: 12, num_cells: 512, redshift: 0.0 },
        };
        await (modal as unknown as { openPath: (p: string) => Promise<void> }).openPath('/data/m61_ism.fits');
        active = store.get().activeObject;
        assert.equal(active.scale, 'ISM');
        assert.equal(active.unit, 'pc');
        assert.ok(Math.abs(active.boxSize - 12000) < 1e-6);
        assert.ok(Math.abs(active.boxSize * unitToKpcFactor(active.unit) - 12) < 1e-6);

        const direct = await openNativeSnapshot('/data/m61_ism.fits');
        assert.equal(direct.object.scale, 'ISM');
        assert.equal(direct.object.unit, 'pc');
        assert.ok(Math.abs(direct.object.boxSize * unitToKpcFactor(direct.object.unit) - 12) < 1e-6);
      } finally {
        store.patch({ hdf5ModalOpen: false });
        await flushMicrotasks();
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('activates ModalFocusTrap on store.patch open, handles Escape on non-input controls, and cleans up on store.patch close', async () => {
    await withDom(async ({ document, window }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => jsonResp({ error: 'mocked unavailable' }, 503)) as typeof fetch;

      const opener = document.createElement('button');
      opener.type = 'button';
      opener.textContent = 'Open Sim';
      const outsideBtn = document.createElement('button');
      outsideBtn.type = 'button';
      outsideBtn.textContent = 'Outside';
      document.body.append(opener, outsideBtn);

      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);
      try {
        opener.focus();
        assert.equal(document.activeElement, opener);

        // Store-driven open (like CommandPalette / main.ts)
        store.patch({ hdf5ModalOpen: true });
        assert.equal(modal.el.classList.contains('open'), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Focus a non-input control inside the modal (tab button) and press Escape
        const tngTabBtn = modal.el.querySelector<HTMLButtonElement>('[data-sim-tab="tng"]')!;
        tngTabBtn.focus();
        const escEv = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        tngTabBtn.dispatchEvent(escEv as unknown as Event);
        assert.equal(store.get().hdf5ModalOpen, false, 'Escape on non-input control must close Hdf5Modal');
        assert.equal(document.activeElement, opener, 'opener focus must be restored on Escape close');

        // Re-open via store.patch, verify Tab trap wraps when activeElement is outside, then close via store.patch
        store.patch({ hdf5ModalOpen: true });
        outsideBtn.focus();
        const tabWhileOpen = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        document.dispatchEvent(tabWhileOpen as unknown as Event);
        assert.equal(tabWhileOpen.defaultPrevented, true, 'Tab must be trapped while modal is open');
        assert.equal(modal.el.contains(document.activeElement), true, 'Tab trap must pull focus into modal');

        // Store-driven close must deactivate ModalFocusTrap so document Tab is NOT hijacked afterwards
        store.patch({ hdf5ModalOpen: false });
        outsideBtn.focus();
        const tabAfterClose = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        document.dispatchEvent(tabAfterClose as unknown as Event);
        assert.equal(tabAfterClose.defaultPrevented, false, 'ModalFocusTrap must not leak after store-driven close');
      } finally {
        store.patch({ hdf5ModalOpen: false });
        await flushMicrotasks();
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('accepts Windows backslash folder drops, sets tabpanel/aria-pressed ARIA, and catches TngApiTab batch open errors', async () => {
    await withDom(async ({ document, window }) => {
      const origFetch = globalThis.fetch;
      const inspectedPaths: string[] = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/simulation/inspect') && init?.body) {
          const parsed = JSON.parse(String(init.body)) as { path?: string };
          if (parsed.path) inspectedPaths.push(parsed.path);
          return jsonResp({
            manifest: { format: 'Hdf5', sim_code: 'ArepoTng', display_name: 'snapdir_600', shard_count: 2 },
            part_counts: { PartType0: 100 },
          });
        }
        return jsonResp({ error: 'mocked unavailable' }, 503);
      }) as typeof fetch;

      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);
      try {
        // 1. ARIA tabpanel & aria-controls / aria-labelledby
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-sim-tab]'));
        assert.equal(tabs.length, 3);
        for (const tabBtn of tabs) {
          const ctrlId = tabBtn.getAttribute('aria-controls');
          assert.ok(tabBtn.id, 'tab button must have id');
          assert.ok(ctrlId, 'tab button must have aria-controls');
          const panel = modal.el.querySelector<HTMLElement>(`#${ctrlId}`);
          assert.ok(panel, `panel #${ctrlId} must exist`);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), tabBtn.id);
        }

        // 2. ARIA aria-pressed on region and budget pills
        const haloPill = modal.el.querySelector<HTMLButtonElement>('[data-region-preset="halo-250"]')!;
        const fullPill = modal.el.querySelector<HTMLButtonElement>('[data-region-preset="full"]')!;
        assert.equal(fullPill.getAttribute('aria-pressed'), 'true');
        assert.equal(haloPill.getAttribute('aria-pressed'), 'false');
        haloPill.click();
        assert.equal(fullPill.getAttribute('aria-pressed'), 'false');
        assert.equal(haloPill.getAttribute('aria-pressed'), 'true');

        const budget1m = modal.el.querySelector<HTMLButtonElement>('[data-budget-preset="1m"]')!;
        const budgetAuto = modal.el.querySelector<HTMLButtonElement>('[data-budget-preset="auto"]')!;
        assert.equal(budgetAuto.getAttribute('aria-pressed'), 'true');
        assert.equal(budget1m.getAttribute('aria-pressed'), 'false');
        budget1m.click();
        assert.equal(budgetAuto.getAttribute('aria-pressed'), 'false');
        assert.equal(budget1m.getAttribute('aria-pressed'), 'true');

        // 3. Windows backslash folder drop must be accepted and inspected
        const dropzone = modal.el.querySelector<HTMLElement>('[data-slot="dropzone"]')!;
        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!;
        const feedbackEl = modal.el.querySelector<HTMLElement>('[data-slot="feedback"]')!;
        const winDrop = new window.Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent & {
          dataTransfer: unknown;
        };
        Object.defineProperty(winDrop, 'dataTransfer', {
          value: { files: [{ name: 'snapdir_600', path: 'C:\\data\\snapdir_600' }] },
        });
        dropzone.dispatchEvent(winDrop);
        await flushMicrotasks();
        assert.equal(pathInput.value, 'C:\\data\\snapdir_600');
        assert.equal(feedbackEl.classList.contains('is-error'), false);
        assert.deepEqual(inspectedPaths, ['C:\\data\\snapdir_600']);

        // Unsupported standalone file is still rejected
        const badDrop = new window.Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent & {
          dataTransfer: unknown;
        };
        Object.defineProperty(badDrop, 'dataTransfer', {
          value: { files: [{ name: 'readme.txt' }] },
        });
        dropzone.dispatchEvent(badDrop);
        assert.equal(feedbackEl.classList.contains('is-error'), true);
        assert.match(feedbackEl.textContent ?? '', /Unsupported format/);

        // 4. TngApiTab batch open catches onOpenCutout rejection and surfaces error status
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        const tngTab = new TngApiTab({
          onOpenCutout: async () => {
            throw new Error('Batch cutout failed to open');
          },
        });
        try {
          const internal = tngTab as unknown as {
            batchQueue: Array<{
              sim: string;
              snap: number;
              subhaloId: number;
              status: string;
              bytes: number;
              cutoutPath: string;
            }>;
            renderBatchQueue: () => void;
          };
          internal.batchQueue.push({
            sim: 'TNG50-1',
            snap: 99,
            subhaloId: 1234,
            status: 'cached',
            bytes: 2048,
            cutoutPath: '/cache/tng/sub_1234.hdf5',
          });
          internal.renderBatchQueue();
          const loadBtn = tngTab.el.querySelector<HTMLButtonElement>('[data-action="tng-batch-open"]')!;
          assert.ok(loadBtn, 'batch open button must render for cached item');
          loadBtn.click();
          await flushMicrotasks();
          assert.equal(unhandled.length, 0, 'TngApiTab batch open must not emit unhandledRejection');
          const statusBoxEl = tngTab.el.querySelector<HTMLElement>('[data-slot="tng-status-box"]');
          const statusTextEl = tngTab.el.querySelector<HTMLElement>('[data-slot="tng-status-text"]');
          assert.equal(statusBoxEl?.dataset.statusKind, 'error');
          assert.match(statusTextEl?.textContent ?? '', /Batch cutout failed to open/);
        } finally {
          process.off('unhandledRejection', onUnhandled);
          tngTab.destroy();
        }
      } finally {
        store.patch({ hdf5ModalOpen: false });
        await flushMicrotasks();
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
