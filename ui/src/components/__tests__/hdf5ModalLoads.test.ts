import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { activityStore } from '../../state/activityStore';
import { store } from '../../state/store';
import { explainReadError, Hdf5Modal } from '../Hdf5Modal';
import { RailSections } from '../RailSections';
import { sanitizeNativeSnapshot } from '../../state/workspaceRouter';

type Json = Record<string, unknown>;
type Call = { url: string; body: Json; signal?: AbortSignal | null };
type Reply = Response | Promise<Response>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** Fails instead of hanging the run when a load is never let go. */
const within = (p: Promise<void>) =>
  Promise.race([p, settle(2000).then(() => assert.fail('the load was not stopped'))]);
const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

const inspection = (path: string, gas: number, extra: Json = {}) => ({
  name: path.split('/').pop(), path, resolved_path: path, format: 'Hdf5', sim_code: 'gizmo-fire',
  part_counts: { PartType0: gas }, box_size_kpc: 40000, ...extra,
});
const opened = (extra: Json = {}, stats: Json = {}) => ({
  status: 'ok', format: 'hdf5', meta: { name: 'snap', rvir_kpc: 200, num_cells: 10, center_kpc: [41718.2, 44229.7, 46423.9], ...extra },
  streaming_stats: { cells_loaded: 10, raw_cells_scanned: 10, center_source: 'galaxy with the most stars', ...stats },
});

/** An open modal over a scripted server; `calls` lists what it asked for. */
async function withModal(
  reply: (call: Call) => Reply | undefined,
  run: (m: { el: HTMLElement; open(path: string): Promise<void>; inspect(path: string): Promise<void>; feedback(): string; field(slot: string): HTMLInputElement }, calls: Call[], doc: Document) => Promise<void>,
): Promise<void> {
  await withDom(async ({ document }) => {
    const orig = globalThis.fetch;
    const calls: Call[] = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const call = { url: String(input), body: init?.body ? JSON.parse(String(init.body)) : {}, signal: init?.signal };
      calls.push(call);
      return (await reply(call)) ?? json({ error: 'not scripted' }, 503);
    }) as typeof fetch;
    const modal = new Hdf5Modal();
    document.body.appendChild(modal.el);
    const inner = modal as unknown as { openPath(p: string): Promise<void>; inspectPath(p: string): Promise<void> };
    store.patch({ hdf5ModalOpen: true });
    await settle();
    try {
      await run({
        el: modal.el,
        // Every door fills the path field first.
        open: (p) => { modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!.value = p; return inner.openPath(p); },
        inspect: (p) => { modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!.value = p; return inner.inspectPath(p); },
        feedback: () => modal.el.querySelector('[data-slot="feedback"]')!.textContent ?? '',
        field: (slot) => modal.el.querySelector<HTMLInputElement>(`[data-slot="${slot}"]`)!,
      }, calls, document);
    } finally {
      store.patch({ hdf5ModalOpen: false });
      await settle();
      modal.destroy();
      globalThis.fetch = orig;
    }
  });
}

const opens = (calls: Call[]) => calls.filter((c) => c.url.includes('/api/simulation/open'));

describe('Open Simulation loads', () => {
  it('Auto caps a very large file that was never inspected, and only that file', async () => {
    await withModal(
      ({ url, body }) => {
        const path = String(body.path);
        if (url.includes('/inspect')) return json(inspection(path, path.includes('huge') ? 154_390_000 : 750_000));
        return url.includes('/open') ? json(opened()) : undefined;
      },
      async (m, calls) => {
        await m.open('/sims/huge.hdf5');
        await m.open('/sims/small.hdf5');
        assert.deepEqual(opens(calls).map((c) => c.body.max_cells), [1_000_000, undefined]);
      },
    );
  });

  it('closing the window or pressing Cancel drops the request, and a load can be cancelled from its line', async () => {
    const hang = ({ url, body, signal }: Call): Reply | undefined => {
      if (url.includes('/inspect')) return json(inspection(String(body.path), 10));
      if (!url.includes('/open')) return undefined;
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    };
    await withModal(hang, async (m, calls) => {
      const load = m.open('/sims/a.hdf5');
      await settle();
      assert.match(m.feedback(), /^Opening a\.hdf5, 0 s/);
      m.el.querySelector<HTMLButtonElement>('[data-action="cancel-open"]')!.click();
      await within(load);
      assert.equal(opens(calls)[0].signal?.aborted, true);
      assert.equal(m.feedback(), 'Load stopped.');

      const second = m.open('/sims/a.hdf5');
      await settle();
      store.patch({ hdf5ModalOpen: false });
      await within(second);
      assert.equal(opens(calls)[1].signal?.aborted, true);
      assert.equal(m.feedback(), '');
    });
  });

  it('shows the centre in use in the window and the sidebar, and the sidebar row opens the window', async () => {
    await withModal(
      ({ url, body }) => (url.includes('/inspect') ? json(inspection(String(body.path), 10)) : url.includes('/open') ? json(opened()) : undefined),
      async (m, _calls, document) => {
        await m.open('/sims/m12i.hdf5');
        const rail = new RailSections(document.createElement('div'));
        document.body.appendChild(rail.el);
        try {
          const row = rail.el.querySelector<HTMLElement>('[data-change-center]')!;
          assert.match(row.textContent ?? '', /41718, 44230, 46424 kpc.*galaxy with the most stars/);
          assert.equal(store.get().hdf5ModalOpen, false);
          row.click();
          await settle();
          assert.equal(store.get().hdf5ModalOpen, true);
        } finally {
          rail.destroy();
        }
        assert.match(m.feedback(), /Centre 41718, 44230, 46424 kpc \(galaxy with the most stars\)/);
        const hints = () => ['region-cx', 'region-cy', 'region-cz'].map((s) => m.field(s).placeholder);
        assert.deepEqual(hints(), ['41718', '44230', '46424']);
        await m.inspect('/sims/other.hdf5');
        assert.deepEqual(hints(), ['X', 'Y', 'Z'], "one file's centre is no hint for another");
        const synced = sanitizeNativeSnapshot(JSON.parse(JSON.stringify(store.get().activeObject)));
        assert.deepEqual([synced?.centerKpc?.length, synced?.centerSource], [3, 'galaxy with the most stars']);
      },
    );
  });

  it('forgets a centre typed for another file and refuses one outside the box', async () => {
    await withModal(
      ({ url, body }) => {
        const path = String(body.path);
        const yt = path.includes('enzo') ? { format: 'AmrYt', box_size_kpc: 1000 } : {};
        return url.includes('/inspect') ? json(inspection(path, 10, yt)) : url.includes('/open') ? json(opened()) : undefined;
      },
      async (m, calls) => {
        const type = (values: string[]) => ['region-cx', 'region-cy', 'region-cz'].forEach((s, i) => {
          m.field(s).value = values[i];
          m.field(s).dispatchEvent(new Event('input', { bubbles: true }));
        });
        m.field('path-input').value = '/sims/fire.hdf5';
        type(['1000', '2000', '3000']);
        m.field('region-radius').value = '250';
        await m.open('/sims/fire.hdf5');
        assert.deepEqual([opens(calls)[0].body.center_kpc, opens(calls)[0].body.radius_kpc], [[1000, 2000, 3000], 250]);
        await m.open('/sims/arepo.hdf5');
        assert.deepEqual([opens(calls)[1].body.center_kpc, opens(calls)[1].body.radius_kpc], [undefined, undefined]);

        type(['41718', '44230', '46424']);
        await m.open('/sims/arepo.hdf5');
        assert.equal(opens(calls).length, 2);
        assert.equal(m.feedback(), "This centre is outside the file's box (40000 kpc wide).");
        type(['-50', '-20', '30']);
        await m.open('/sims/arepo.hdf5');
        assert.deepEqual(opens(calls)[2].body.center_kpc, [-50, -20, 30], 'isolated runs straddle zero');
        type(['100', '', '']);
        await m.open('/sims/arepo.hdf5');
        assert.equal(m.feedback(), 'Type all three centre values, or none.');
        // RAMSES, Enzo and other files read through yt have a box too.
        m.field('path-input').value = '/sims/enzo';
        type(['40843', '45936', '46326']);
        await m.open('/sims/enzo');
        assert.equal(m.feedback(), "This centre is outside the file's box (1000 kpc wide).");
      },
    );
  });

  it('uses a region chosen for the next file, however that file is picked', async () => {
    await withModal(
      ({ url, body }) => (url.includes('/inspect') ? json(inspection(String(body.path), 10)) : url.includes('/open') ? json(opened()) : undefined),
      async (m, calls) => {
        const path = m.field('path-input');
        const radii = () => opens(calls).map((c) => c.body.radius_kpc);
        await m.open('/sims/first.hdf5');
        // Typed path, then a preset and a centre, then Open without Inspect.
        path.value = '/sims/second.hdf5';
        m.el.querySelector<HTMLButtonElement>('[data-region-preset="halo-250"]')!.click();
        ['region-cx', 'region-cy', 'region-cz'].forEach((s) => {
          m.field(s).value = '1000';
          m.field(s).dispatchEvent(new Event('input', { bubbles: true }));
        });
        await m.open('/sims/second.hdf5');
        assert.deepEqual([radii()[1], opens(calls)[1].body.center_kpc], [250, [1000, 1000, 1000]]);
        // Neither was meant for the file after it.
        await m.open('/sims/third.hdf5');
        assert.deepEqual([radii()[2], opens(calls)[2].body.center_kpc], [undefined, undefined]);
        // A preset picked first, then Open on a row of the file list.
        m.el.querySelector<HTMLButtonElement>('[data-region-preset="cgm-500"]')!.click();
        await m.open('/sims/fourth.hdf5');
        assert.equal(radii()[3], 500);
        // A preset for the next file does not take the last file's centre along.
        const c = () => opens(calls).map((x) => x.body.center_kpc);
        path.value = '/sims/fifth.hdf5';
        ['region-cx', 'region-cy', 'region-cz'].forEach((s) => {
          m.field(s).value = '2000';
          m.field(s).dispatchEvent(new Event('input', { bubbles: true }));
        });
        await m.open('/sims/fifth.hdf5');
        path.value = '/sims/sixth.hdf5';
        m.el.querySelector<HTMLButtonElement>('[data-region-preset="halo-250"]')!.click();
        await m.open('/sims/sixth.hdf5');
        assert.deepEqual([c()[4], c()[5], radii()[5]], [[2000, 2000, 2000], undefined, 250]);
      },
    );
  });

  it('does not show what one file loaded under the path of another', async () => {
    await withModal(
      ({ url, body }) => (url.includes('/inspect') ? json(inspection(String(body.path), 10)) : url.includes('/open') ? json(opened()) : undefined),
      async (m) => {
        const reopen = async () => {
          store.patch({ hdf5ModalOpen: false });
          store.patch({ hdf5ModalOpen: true });
          await settle();
        };
        await m.open('/sims/first.hdf5');
        await reopen();
        assert.match(m.feedback(), /^Loaded /);
        await m.inspect('/sims/second.hdf5');
        await reopen();
        assert.equal(m.feedback(), '');
      },
    );
  });

  it('never shows zero counts for a file it could not read or count, and drops an old error', async () => {
    const cut = 'Header inspection failed: Unable to synchronously open file (truncated file: eof = 120000000, sblock->base_addr = 0, stored_eof = 298380232)';
    await withModal(
      ({ url, body }) => {
        const path = String(body.path);
        if (url.includes('/open')) return json({ error: `ERROR: failed to load snapshot ${path}: file signature not found` }, 400);
        if (!url.includes('/inspect')) return undefined;
        if (path.includes('cut')) return json(inspection(path, 0, { warnings: [cut] }));
        // What the server answers for a file no reader recognised.
        if (path.includes('pdf')) return json(inspection(path, 0, { format: 'AmrYt', sim_code: 'YtGeneric', box_size_kpc: null }));
        return json(inspection(path, path.includes('enzo') ? 0 : 753_678));
      },
      async (m) => {
        const card = m.el.querySelector<HTMLElement>('[data-sim-inspect-card]')!;
        await m.inspect('/sims/cut.hdf5');
        assert.equal(card.dataset.inspectState, 'error');
        assert.match(card.textContent ?? '', /This file is incomplete: 114\.4 MB of 284\.6 MB\. Copy it again/);
        await m.inspect('/sims/enzo');
        assert.equal(card.querySelector('.sim-stat-tile'), null);
        assert.match(card.textContent ?? '', /Cells are counted when the file opens/);
        await m.inspect('/sims/referee.pdf');
        assert.match(card.textContent ?? '', /Unknown format.*Inspect could not read this file/s);
        assert.doesNotMatch(card.textContent ?? '', /Read via yt|Cells are counted/);

        await m.open('/sims/bytes.hdf5');
        assert.equal(m.feedback(), 'This is not an HDF5 file. Pick another file.');
        await m.inspect('/sims/good.hdf5');
        assert.equal(m.feedback(), '');
        assert.match(card.textContent ?? '', /753\.7k/);
      },
    );
  });

  it('offers one button when Python cannot read HDF5, installs the managed environment and opens the file', async () => {
    let installed = false;
    await withModal(
      ({ url, body }) => {
        const missing = 'h5py is not installed for /usr/bin/python3; pip install h5py or set CGS_PYTHON';
        if (url.endsWith('/api/envs/cgm/install')) return json({ op_id: 'op1' });
        if (url.endsWith('/api/envs/ops/op1/events')) {
          installed = true;
          return new Response('{"t":"phase","phase":"sync","step":2,"of":3}\n{"t":"done","ok":true}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
        }
        if (url.includes('/inspect')) return json(inspection(String(body.path), installed ? 10 : 0, installed ? {} : { warnings: [`Header inspection failed: ${missing}`] }));
        if (url.includes('/open')) return installed ? json(opened()) : json({ error: `ERROR: failed to load snapshot x: ${missing}` }, 400);
        return undefined;
      },
      async (m, calls) => {
        await m.open('/sims/snap.hdf5');
        assert.doesNotMatch(m.feedback(), /pip install/);
        m.el.querySelector<HTMLButtonElement>('[data-action="install-reader"]')!.click();
        await settle(80);
        assert.equal(opens(calls).length, 2, 'the open is repeated once the readers are there');
        assert.equal(store.get().activeObject.hdf5Path, '/sims/snap.hdf5');
      },
    );
  });

  it('does not call a load stopped from Activity an error', async () => {
    await withModal(
      ({ url, body }) => (url.includes('/inspect') ? json(inspection(String(body.path), 10)) : url.includes('/open') ? json({ error: 'Load stopped' }, 400) : undefined),
      async (m) => {
        await m.open('/sims/snap.hdf5');
        const line = m.el.querySelector('[data-slot="feedback"]')!;
        assert.deepEqual([line.textContent, line.classList.contains('is-error')], ['Load stopped', false]);
      },
    );
  });

  it('says what to do when the server does not allow installs', async () => {
    await withModal(
      ({ url }) => {
        if (url.endsWith('/api/envs/cgm/install')) return json({ error: 'Installing packages needs CGS_AUTH_TOKEN or CGS_ENABLE_LOCAL_TERMINAL=1 on cgs-server.' }, 403);
        return url.includes('/api/simulation/') ? json({ error: 'h5py is not installed for /usr/bin/python3; pip install h5py' }, 400) : undefined;
      },
      async (m) => {
        await m.open('/sims/snap.hdf5');
        m.el.querySelector<HTMLButtonElement>('[data-action="install-reader"]')!.click();
        await settle(60);
        assert.match(m.feedback(), /does not allow installs\. Restart it with CGS_ENABLE_LOCAL_TERMINAL=1/);
      },
    );
  });

  it('keeps other messages as they are', () => {
    assert.deepEqual(explainReadError('ERROR: failed to load snapshot /a b/c.hdf5: This file has 154.4 million gas cells'), {
      text: 'This file has 154.4 million gas cells', needsReader: false,
    });
    assert.equal(explainReadError('CGS_PYTHON points to /x/python, which has no h5py. Install h5py there').needsReader, false);
  });

  it('shows the DREAMS galaxies that are hosted', async () => {
    await withModal(() => undefined, async (m) => {
      m.el.querySelector<HTMLButtonElement>('[data-action="dreams-show-hosted"]')!.click();
      const s = store.get();
      assert.deepEqual([s.hdf5ModalOpen, s.activeScale, s.searchQuery], [false, 'CGM', 'DREAMS']);
      store.patch({ searchQuery: '' });
    });
    assert.ok(activityStore);
  });
});
