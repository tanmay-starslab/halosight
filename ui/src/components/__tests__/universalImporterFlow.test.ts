import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MAX_UPLOAD_BYTES, UniversalImporterModal } from '../UniversalImporterModal';

// Behavioural tests for the importer flow. There is no DOM in `node --test`, so the modal is
// built from its prototype with stub elements, the same pattern errorEmptyOfflineUx.test.ts uses.

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (val: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (val: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

const REQUIRED_MAPPING = { x: 'x', y: 'y', z: 'z', density: 'n_H', temperature: 'T_K' };

function report(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    dataset_name: name,
    suggested_mapping: REQUIRED_MAPPING,
    suggested_units: { preset: 'astro_kpc_msun_kms' },
    diagnostics: { num_gas_cells: 2, elapsed_ms: 1 },
    ...extra,
  };
}

type Modal = Record<string, unknown> & {
  runInspect: (useOverrides: boolean) => Promise<void>;
  loadIntoStudio: () => Promise<void>;
  handleUploadedFile: (file: File) => Promise<void>;
  close: (opts?: { silent?: boolean }) => void;
  applyUnitsLock: (locked: boolean) => void;
  hasValidReportForActiveSource: () => boolean;
};

function makeModal(): { modal: Modal; status: Array<{ msg: string; isError: boolean }>; rendered: string[] } {
  const status: Array<{ msg: string; isError: boolean }> = [];
  const rendered: string[] = [];
  const modal = Object.create(UniversalImporterModal.prototype) as Modal;
  modal.activeSource = { kind: 'demo', demo_id: 'swift_eagle' };
  modal.report = null;
  modal.reportSource = null;
  modal.currentMapping = {};
  modal.currentUnits = null;
  modal.busy = false;
  modal.loadingSnapshot = false;
  modal.inspectReqSeq = 0;
  modal.inspectAbortCtrl = null;
  modal.loadReqSeq = 0;
  modal.loadAbortCtrl = null;
  modal.openState = true;
  modal.loadBtnEl = { disabled: false, textContent: 'Load into 3D Studio' };
  modal.el = { setAttribute: () => {}, classList: { remove: () => {} } };
  modal._focusTrap = null;
  modal.pathInputEl = { focus: () => {} };
  modal.callbacks = {};
  modal.setStatus = (msg: string, isError: boolean) => status.push({ msg, isError });
  modal.renderReport = (rep: { dataset_name: string }) => rendered.push(rep.dataset_name);
  modal.syncActiveDemoPills = () => {};
  return { modal, status, rendered };
}

function fakeFile(name: string, size: number, content = 'x,y,z\n1,2,3\n'): File & { reads: string[] } {
  const reads: string[] = [];
  return {
    name,
    size,
    reads,
    text: async () => {
      reads.push('text');
      return content;
    },
    arrayBuffer: async () => {
      reads.push('arrayBuffer');
      return new TextEncoder().encode(content).buffer;
    },
  } as unknown as File & { reads: string[] };
}

async function withFetch<T>(impl: typeof fetch, body: () => Promise<T>): Promise<T> {
  const orig = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await body();
  } finally {
    globalThis.fetch = orig;
  }
}

describe('UniversalImporterModal flow', () => {
  it('ignores a stale inspect response that arrives after a newer one', async () => {
    const { modal, rendered } = makeModal();
    const first = deferred<Response>();
    const second = deferred<Response>();
    let calls = 0;
    await withFetch((async () => (++calls === 1 ? first.promise : second.promise)) as typeof fetch, async () => {
      const p1 = modal.runInspect(false);
      modal.activeSource = { kind: 'demo', demo_id: 'ramses_disk' };
      const p2 = modal.runInspect(false);
      second.resolve(jsonResponse(report('fresh')));
      await p2;
      first.resolve(jsonResponse(report('stale')));
      await p1;
    });
    assert.deepEqual(rendered, ['fresh']);
    assert.equal((modal.report as { dataset_name: string }).dataset_name, 'fresh');
  });

  it('rejects oversize uploads on the client and never sends them', async () => {
    const { modal, status } = makeModal();
    let fetched = false;
    await withFetch((async () => {
      fetched = true;
      return jsonResponse({});
    }) as typeof fetch, async () => {
      const file = fakeFile('huge.csv', MAX_UPLOAD_BYTES + 1);
      await modal.handleUploadedFile(file);
      assert.deepEqual(file.reads, [], 'file must not be read');
    });
    assert.equal(fetched, false);
    assert.ok(status.some((s) => s.isError && s.msg.includes('Enter its path')));
  });

  it('points native snapshots including .npy to the path field instead of calling file.text()', async () => {
    for (const name of ['snap_099.hdf5', 'cut.h5', 'grid.npz', 'cube.npy', 'box.cgs-snap']) {
      const { modal, status } = makeModal();
      const file = fakeFile(name, 10);
      await modal.handleUploadedFile(file);
      assert.deepEqual(file.reads, [], `${name} must not be read`);
      assert.ok(status.some((s) => s.isError && s.msg.includes('Enter its path')), name);
      assert.equal((modal.activeSource as { kind: string }).kind, 'demo');
    }
  });

  it('reads Arrow uploads as binary and CSV as text', async () => {
    await withFetch((async () => jsonResponse(report('ok'))) as typeof fetch, async () => {
      const { modal } = makeModal();
      const arrow = fakeFile('cat.arrow', 64);
      await modal.handleUploadedFile(arrow);
      assert.deepEqual(arrow.reads, ['arrayBuffer']);
      assert.equal((modal.activeSource as { kind: string }).kind, 'binary');

      const { modal: m2 } = makeModal();
      const csv = fakeFile('cat.csv', 64);
      await m2.handleUploadedFile(csv);
      assert.deepEqual(csv.reads, ['text']);
      assert.equal((m2.activeSource as { kind: string }).kind, 'text');
    });
  });

  it('shows a size message, not "HTTP 413", when the server rejects the body', async () => {
    const { modal, status } = makeModal();
    const resp413 = { ok: false, status: 413, json: async () => Promise.reject(new Error('plain text')) };
    await withFetch((async () => resp413) as unknown as typeof fetch, () => modal.runInspect(false));
    const last = status[status.length - 1];
    assert.equal(last.isError, true);
    assert.ok(last.msg.includes('larger than') && !last.msg.includes('HTTP 413'), last.msg);
  });

  it('carries a remapped column through to the load request', async () => {
    const { modal } = makeModal();
    modal.report = report('csv');
    modal.reportSource = modal.activeSource;
    modal.currentMapping = { ...REQUIRED_MAPPING, density: 'rho_custom' };
    modal.currentUnits = { preset: 'cgs' };
    let sent: Record<string, unknown> | null = null;
    const pending = deferred<Response>();
    await withFetch((async (_url: unknown, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return pending.promise;
    }) as typeof fetch, async () => {
      const p = modal.loadIntoStudio();
      modal.close({ silent: true });
      pending.resolve(jsonResponse({}));
      await p;
    });
    assert.ok(sent);
    const body = sent as unknown as { mapping: Record<string, string>; units: { preset: string }; demo_id: string };
    assert.equal(body.mapping.density, 'rho_custom');
    assert.equal(body.units.preset, 'cgs');
    assert.equal(body.demo_id, 'swift_eagle');
  });

  it('close during load aborts the request and does not apply the late response', async () => {
    const { modal, status } = makeModal();
    modal.report = report('csv');
    modal.reportSource = modal.activeSource;
    modal.currentMapping = { ...REQUIRED_MAPPING };
    modal.currentUnits = { preset: 'cgs' };
    let notified = false;
    modal.callbacks = { onNotify: () => (notified = true) };
    let signal: AbortSignal | undefined;
    const pending = deferred<Response>();
    await withFetch((async (_url: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return pending.promise;
    }) as typeof fetch, async () => {
      const p = modal.loadIntoStudio();
      modal.close({ silent: true });
      assert.equal(signal?.aborted, true, 'close must abort the in-flight load');
      pending.resolve(jsonResponse({ meta: {}, diagnostics: {} }));
      await p;
    });
    assert.equal(notified, false);
    assert.equal(modal.loadingSnapshot, false);
    assert.ok(!status.some((s) => s.msg.startsWith('Load failed')));
  });

  it('keeps Load disabled until density and temperature are mapped', () => {
    const { modal } = makeModal();
    modal.report = report('csv');
    modal.reportSource = modal.activeSource;
    modal.currentMapping = { x: 'x', y: 'y', z: 'z', temperature: 'T_K' };
    assert.equal(modal.hasValidReportForActiveSource(), false);
    modal.currentMapping = { x: 'x', y: 'y', z: 'z', density: 'n_H' };
    assert.equal(modal.hasValidReportForActiveSource(), false);
    modal.currentMapping = { ...REQUIRED_MAPPING };
    assert.equal(modal.hasValidReportForActiveSource(), true);
  });

  it('locks the unit controls for native snapshots and unlocks them otherwise', () => {
    const { modal } = makeModal();
    const keys = [
      'presetSelectEl',
      'lengthUnitEl',
      'densityUnitEl',
      'thermalUnitEl',
      'metUnitEl',
      'scaleFactorEl',
      'hubbleEl',
      'comovingAEl',
      'littleHEl',
    ];
    for (const k of keys) modal[k] = { disabled: false };
    modal.unitsNoteEl = { hidden: true };
    modal.applyUnitsLock(true);
    for (const k of keys) assert.equal((modal[k] as { disabled: boolean }).disabled, true, k);
    assert.equal((modal.unitsNoteEl as { hidden: boolean }).hidden, false);
    modal.applyUnitsLock(false);
    for (const k of keys) assert.equal((modal[k] as { disabled: boolean }).disabled, false, k);
    assert.equal((modal.unitsNoteEl as { hidden: boolean }).hidden, true);
  });
});
