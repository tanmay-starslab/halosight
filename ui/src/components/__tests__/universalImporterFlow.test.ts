import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MAX_UPLOAD_BYTES, UniversalImporterModal } from '../UniversalImporterModal';
import { store } from '../../state/store';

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
  modal.loadBtnEl = { disabled: false, textContent: 'Load into 3D' };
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

  it("gives a loaded file no R200c: the server's radius may be a share of the box", async () => {
    const { modal } = makeModal();
    modal.report = report('csv');
    modal.reportSource = modal.activeSource;
    modal.currentMapping = { ...REQUIRED_MAPPING };
    modal.currentUnits = { preset: 'cgs' };
    await withFetch((async () => jsonResponse({
      source: '/tmp/halo.csv', kdtree_build_ms: 1, inferred_scale: 'CGM',
      meta: { name: 'halo', num_cells: 8, redshift: 0, box_size_kpc: 400, rvir_kpc: 140 },
      diagnostics: { format_id: 'csv', format_label: 'CSV', total_gas_mass_msun: 1e10 },
    })) as unknown as typeof fetch, () => modal.loadIntoStudio());
    const obj = store.get().activeObject;
    assert.deepEqual([obj.hdf5Path, obj.boxSize, obj.r200c], ['/tmp/halo.csv', 400, undefined]);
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
      'massUnitEl',
      'velocityUnitEl',
      'densityUnitEl',
      'thermalUnitEl',
      'metUnitEl',
      'bfieldUnitEl',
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

  it('syncs mass, velocity, and bfield unit controls and renders report notes', () => {
    const { modal } = makeModal();
    const realRenderReport = UniversalImporterModal.prototype['renderReport'] as (rep: unknown) => void;
    const realSyncUnits = UniversalImporterModal.prototype['syncUnitInputsFromSpec'] as (u: unknown) => void;
    modal.renderReport = realRenderReport;
    modal.syncUnitInputsFromSpec = realSyncUnits;
    modal.applyUnitsLock = () => {};
    modal.drawHistograms = () => {};

    const origRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    try {
      modal.formatBadgeEl = { textContent: '' };
      modal.presetSelectEl = { value: '' };
      modal.lengthUnitEl = { value: '' };
      modal.massUnitEl = { value: '' };
      modal.velocityUnitEl = { value: '' };
      modal.densityUnitEl = { value: '' };
      modal.thermalUnitEl = { value: '' };
      modal.metUnitEl = { value: '' };
      modal.bfieldUnitEl = { value: '' };
      modal.scaleFactorEl = { value: '' };
      modal.hubbleEl = { value: '' };
      modal.comovingAEl = { checked: false };
      modal.littleHEl = { checked: false };
      modal.mappingBodyEl = { innerHTML: '', querySelectorAll: () => [] };
      modal.kpiStripEl = { innerHTML: '' };
      modal.metaBoxEl = { innerHTML: '' };
      modal.warningsEl = { innerHTML: '' };

      const rep = {
        detection: {
          display_name: 'Astropy ECSV (YAML Units)',
          confidence: 0.99,
          evidence: ['Parsed 5 columns'],
        },
        dataset_name: 'clouds.ecsv',
        row_count: 2,
        discovered_columns: [],
        suggested_mapping: REQUIRED_MAPPING,
        suggested_units: {
          preset: 'astro_kpc_msun_kms',
          length_unit: 'kpc',
          mass_unit: 'msun1e10',
          velocity_unit: 'cm_per_s',
          density_unit: 'nh_cm3',
          thermal_unit: 'kelvin',
          metallicity_unit: 'z_solar',
          bfield_unit: 'gauss',
          scale_factor_a: 0.5,
          hubble_h: 0.7,
          comoving_a_scaling: false,
          little_h_scaling: false,
        },
        diagnostics: {
          num_gas_cells: 2,
          num_dm_particles: 0,
          num_star_particles: 0,
          redshift: 0.0,
          box_size_kpc: 50.0,
          rvir_kpc: 20.0,
          inferred_scale: 'CGM',
          bbox_min_kpc: [-10, -10, -10],
          bbox_max_kpc: [10, 10, 10],
          total_gas_mass_msun: 1e6,
          has_velocities: false,
          has_metallicity: true,
          has_bfield: false,
          log_nh_hist: { p50: -2.0 },
          log_temp_hist: { p50: 4.5 },
          warnings: [],
        },
        notes: ['Warning: skipped 1 truncated ECSV row(s) with fewer than 5 columns.'],
      };

      realRenderReport.call(modal, rep);
      assert.equal((modal.massUnitEl as { value: string }).value, 'msun1e10');
      assert.equal((modal.velocityUnitEl as { value: string }).value, 'cm_per_s');
      assert.equal((modal.bfieldUnitEl as { value: string }).value, 'gauss');
      assert.match(
        (modal.metaBoxEl as { innerHTML: string }).innerHTML,
        /skipped 1 truncated ECSV row/,
      );
      assert.match((modal.metaBoxEl as { innerHTML: string }).innerHTML, /uimp-note-item is-warning/);
    } finally {
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = origRaf;
    }
  });
});
