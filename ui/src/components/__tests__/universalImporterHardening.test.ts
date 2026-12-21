import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import { MAX_UPLOAD_BYTES, UniversalImporterModal } from '../UniversalImporterModal';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (val: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeValidReport(name = 'test_halo.csv'): Record<string, unknown> {
  return {
    detection: {
      format: 'csv',
      format_id: 'csv_table',
      display_name: 'CSV Table',
      confidence: 0.96,
      evidence: ['Detected comma delimiter'],
    },
    dataset_name: name,
    row_count: 10,
    discovered_columns: [
      { name: 'x', dtype: 'f64', sample_min: -10, sample_max: 10, sample_median: 0, non_finite_count: 0 },
      { name: 'y', dtype: 'f64', sample_min: -10, sample_max: 10, sample_median: 0, non_finite_count: 0 },
      { name: 'z', dtype: 'f64', sample_min: -10, sample_max: 10, sample_median: 0, non_finite_count: 0 },
      { name: 'n_H', dtype: 'f64', sample_min: 1e-4, sample_max: 1.0, sample_median: 0.01, non_finite_count: 0 },
      { name: 'T_K', dtype: 'f64', sample_min: 1e4, sample_max: 1e6, sample_median: 1e5, non_finite_count: 0 },
    ],
    suggested_mapping: { x: 'x', y: 'y', z: 'z', density: 'n_H', temperature: 'T_K' },
    suggested_units: {
      preset: 'astro_kpc_msun_kms',
      length_unit: 'kpc',
      mass_unit: 'msun',
      velocity_unit: 'km_per_s',
      density_unit: 'nh_cm3',
      thermal_unit: 'kelvin',
      metallicity_unit: 'z_solar',
      bfield_unit: 'micro_gauss',
      unit_length_cm: 3.08567758e21,
      unit_mass_g: 1.98847e33,
      unit_velocity_cms: 1e5,
      scale_factor_a: 1.0,
      hubble_h: 0.6774,
      comoving_a_scaling: false,
      little_h_scaling: false,
      gamma: 5 / 3,
      mu: 0.6,
      hydrogen_mass_fraction: 0.76,
      solar_metallicity: 0.0134,
    },
    diagnostics: {
      dataset_name: name,
      format_id: 'csv_table',
      format_label: 'CSV Table',
      num_gas_cells: 10,
      num_dm_particles: 0,
      num_star_particles: 0,
      redshift: 0.0,
      box_size_kpc: 50.0,
      rvir_kpc: 20.0,
      inferred_scale: 'CGM',
      bbox_min_kpc: [-10, -10, -10],
      bbox_max_kpc: [10, 10, 10],
      total_gas_mass_msun: 1e7,
      has_velocities: false,
      has_metallicity: false,
      has_bfield: false,
      log_nh_hist: { label: 'nH', unit: 'cm^-3', min: -4, max: 0, edges: [-4, -2, 0], counts: [5, 5], p16: -3, p50: -2, p84: -1 },
      log_temp_hist: { label: 'T', unit: 'K', min: 4, max: 6, edges: [4, 5, 6], counts: [4, 6], p16: 4.2, p50: 5.0, p84: 5.8 },
      log_mass_hist: { label: 'M', unit: 'Msun', min: 4, max: 6, edges: [4, 5, 6], counts: [5, 5], p16: 4.5, p50: 5.0, p84: 5.5 },
      warnings: [],
      elapsed_ms: 2.5,
    },
    preview_rows: [],
    notes: [],
  };
}

function makeStubFile(
  name: string,
  opts: { size?: number; type?: string; content?: string | Uint8Array; onRead?: (kind: string) => void } = {},
): File {
  const content = opts.content ?? 'x,y,z,n_H,T_K\n0,0,0,0.1,1e5\n';
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const size = opts.size ?? bytes.byteLength;
  return {
    name,
    size,
    type: opts.type ?? '',
    text: async () => {
      opts.onRead?.('text');
      return typeof content === 'string' ? content : new TextDecoder().decode(content);
    },
    arrayBuffer: async () => {
      opts.onRead?.('arrayBuffer');
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  } as unknown as File;
}

function dispatchDrop(
  target: HTMLElement,
  files: File[],
  items: Array<{
    kind?: string;
    getAsFile?: () => File | null;
    webkitGetAsEntry?: () => { isDirectory?: boolean; isFile?: boolean; name?: string } | null;
  }> = [],
): void {
  const ev = new Event('drop', { bubbles: true, cancelable: true }) as Event & { dataTransfer?: unknown };
  Object.defineProperty(ev, 'dataTransfer', {
    configurable: true,
    value: { files, items },
  });
  target.dispatchEvent(ev);
}

async function flushAsync(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('UniversalImporterModal HappyDOM hardening', () => {
  it('handles multi-file drops honestly with zero silent drops and recovers from empty drops', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const inspectBodies: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/import/formats')) {
          return jsonResponse({ supported_formats: [], unit_presets: [], demo_fixtures: [], canonical_targets: [] });
        }
        if (url.endsWith('/api/import/inspect')) {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          inspectBodies.push(body);
          return jsonResponse(makeValidReport(String(body.filename ?? 'demo')));
        }
        return jsonResponse({ error: 'not found' }, 404);
      }) as typeof fetch;

      const modal = new UniversalImporterModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync();

        const dropZone = modal.el.querySelector<HTMLElement>('[data-slot="drop-zone"]')!;
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="status"]')!;

        // 1. Empty drop (no files, no directory items) shows an honest error
        dispatchDrop(dropZone, [], []);
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /No file detected in drop/i);

        // 2. Multi-file drop with mixed folder, unsupported, native, and two CSVs
        const countBefore = inspectBodies.length;
        dispatchDrop(
          dropZone,
          [
            makeStubFile('sim_folder', { size: 0 }),
            makeStubFile('notes.pdf', { size: 120 }),
            makeStubFile('halo_a.csv', { content: 'x,y,z,n_H,T_K\n1,2,3,0.1,1e5\n' }),
            makeStubFile('halo_b.csv', { content: 'x,y,z,n_H,T_K\n4,5,6,0.2,2e5\n' }),
          ],
          [
            { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true, name: 'sim_folder' }) },
            { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false, name: 'notes.pdf' }) },
            { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false, name: 'halo_a.csv' }) },
            { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false, name: 'halo_b.csv' }) },
          ],
        );
        await flushAsync();

        assert.equal(inspectBodies.length, countBefore + 1);
        assert.equal(inspectBodies[inspectBodies.length - 1].filename, 'halo_a.csv');
        assert.equal(statusEl.classList.contains('is-error'), false);
        assert.match(statusEl.textContent ?? '', /halo_a\.csv/);
        assert.match(statusEl.textContent ?? '', /skipped 3 other dropped item/i);
        assert.match(statusEl.textContent ?? '', /halo_b\.csv/);
        assert.match(statusEl.textContent ?? '', /sim_folder\//);
        assert.match(statusEl.textContent ?? '', /notes\.pdf/);

        // 3. Mismatched dt.files vs dt.items: string item + omitted leading directory + valid CSV
        const countBeforeMismatch = inspectBodies.length;
        const mismatchCsv = makeStubFile('aligned_ok.csv', { content: 'x,y,z,n_H,T_K\n1,2,3,0.1,1e5\n' });
        dispatchDrop(
          dropZone,
          [mismatchCsv],
          [
            { kind: 'string', webkitGetAsEntry: () => ({ isDirectory: true, name: 'ignored_string' }) },
            { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true, name: 'omitted_leading_dir' }) },
            { kind: 'file', getAsFile: () => mismatchCsv, webkitGetAsEntry: () => ({ isDirectory: false, name: 'aligned_ok.csv' }) },
          ],
        );
        await flushAsync();
        assert.equal(inspectBodies.length, countBeforeMismatch + 1);
        assert.equal(inspectBodies[inspectBodies.length - 1].filename, 'aligned_ok.csv');
        assert.equal(statusEl.classList.contains('is-error'), false);
        assert.match(statusEl.textContent ?? '', /aligned_ok\.csv/);
        assert.match(statusEl.textContent ?? '', /skipped 1 other dropped item/i);
        assert.match(statusEl.textContent ?? '', /omitted_leading_dir\//);

        // 4. Trailing directory omitted from dt.files must not be silently dropped
        const trailingCsv = makeStubFile('trailing_ok.csv', { content: 'x,y,z,n_H,T_K\n1,2,3,0.1,1e5\n' });
        dispatchDrop(
          dropZone,
          [trailingCsv],
          [
            { kind: 'file', getAsFile: () => trailingCsv, webkitGetAsEntry: () => ({ isDirectory: false, name: 'trailing_ok.csv' }) },
            { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true, name: 'omitted_trailing_dir' }) },
          ],
        );
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), false);
        assert.match(statusEl.textContent ?? '', /trailing_ok\.csv/);
        assert.match(statusEl.textContent ?? '', /skipped 1 other dropped item/i);
        assert.match(statusEl.textContent ?? '', /omitted_trailing_dir\//);

        // 5. Single native file + skipped folder uses singular verb and names the skipped folder
        dispatchDrop(
          dropZone,
          [makeStubFile('snap.hdf5', { size: 512 })],
          [
            { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false, name: 'snap.hdf5' }) },
            { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true, name: 'aux_dir' }) },
          ],
        );
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /snap\.hdf5 requires a local file path/i);
        assert.match(statusEl.textContent ?? '', /aux_dir\//);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('rejects folder drops and unknown/unsupported extensions without reading or fetching', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const inspectCalls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/import/formats')) {
          return jsonResponse({ supported_formats: [], unit_presets: [], demo_fixtures: [], canonical_targets: [] });
        }
        if (url.endsWith('/api/import/inspect')) {
          inspectCalls.push(url);
          return jsonResponse(makeValidReport());
        }
        return jsonResponse({ error: 'not found' }, 404);
      }) as typeof fetch;

      const modal = new UniversalImporterModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync();
        const baselineInspects = inspectCalls.length;

        const dropZone = modal.el.querySelector<HTMLElement>('[data-slot="drop-zone"]')!;
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="status"]')!;
        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!;

        // 1. Folder entry via DataTransferItem.webkitGetAsEntry (even with empty files list)
        dispatchDrop(dropZone, [], [
          { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true, name: 'output_00042' }) },
        ]);
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /Folder "output_00042" cannot be uploaded directly/i);
        assert.equal(document.activeElement, pathInput);
        assert.equal(inspectCalls.length, baselineInspects);

        // 2. 0-byte extensionless folder fallback
        const folderReads: string[] = [];
        dispatchDrop(dropZone, [
          makeStubFile('snapdir_099', { size: 0, onRead: (k) => folderReads.push(k) }),
        ]);
        await flushAsync();
        assert.deepEqual(folderReads, []);
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /Folder "snapdir_099"/);
        assert.equal(inspectCalls.length, baselineInspects);

        // 3. Unsupported extensions (.png, .pdf, .fits, unknown extensionless README)
        for (const badName of ['preview.png', 'paper.pdf', 'image.fits', 'README']) {
          const reads: string[] = [];
          dispatchDrop(dropZone, [
            makeStubFile(badName, { size: 256, content: 'arbitrary', onRead: (k) => reads.push(k) }),
          ]);
          await flushAsync();
          assert.deepEqual(reads, [], `${badName} must not be read`);
          assert.equal(statusEl.classList.contains('is-error'), true, badName);
          assert.match(statusEl.textContent ?? '', /Unsupported file/i, badName);
          assert.equal(inspectCalls.length, baselineInspects, badName);
        }

        // 4. Native .cgs1 snapshot prompts for local path
        const nativeReads: string[] = [];
        dispatchDrop(dropZone, [makeStubFile('halo.cgs1', { size: 100, onRead: (k) => nativeReads.push(k) })]);
        await flushAsync();
        assert.deepEqual(nativeReads, []);
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /local path required/i);
        assert.equal(inspectCalls.length, baselineInspects);

        // 5. Extensionless Enzo param file DD0036 is accepted, and 0-byte DD0036 with isDirectory: false reports empty file
        dispatchDrop(
          dropZone,
          [makeStubFile('DD0036', { size: 0, content: '' })],
          [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false, name: 'DD0036' }) }],
        );
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /File "DD0036" is empty \(0 bytes\)/i);
        assert.equal(inspectCalls.length, baselineInspects);

        dispatchDrop(dropZone, [makeStubFile('DD0036', { content: 'InitialTime = 0\nStopTime = 1\n' })]);
        await flushAsync();
        assert.equal(inspectCalls.length, baselineInspects + 1);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('guards oversize, empty, corrupt, and malformed server payloads without corrupting modal state', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let inspectCount = 0;
      let nextInspectBody: Record<string, unknown> = makeValidReport('initial.csv');

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/import/formats')) {
          return jsonResponse({ supported_formats: [], unit_presets: [], demo_fixtures: [], canonical_targets: [] });
        }
        if (url.endsWith('/api/import/inspect')) {
          inspectCount += 1;
          return jsonResponse(nextInspectBody);
        }
        return jsonResponse({ error: 'not found' }, 404);
      }) as typeof fetch;

      const modal = new UniversalImporterModal();
      document.body.appendChild(modal.el);
      const origSnapshots = store.get().nativeSnapshots;
      try {
        modal.open();
        await flushAsync();
        const baselineInspects = inspectCount;

        const dropZone = modal.el.querySelector<HTMLElement>('[data-slot="drop-zone"]')!;
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="status"]')!;
        const loadBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="load-studio"]')!;
        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!;
        const badgeEl = modal.el.querySelector<HTMLElement>('[data-slot="format-badge"]')!;
        const kpiEl = modal.el.querySelector<HTMLElement>('[data-slot="kpi-strip"]')!;
        const mappingEl = modal.el.querySelector<HTMLElement>('[data-slot="mapping-tbody"]')!;

        assert.equal(loadBtn.disabled, false);
        const initialBadge = badgeEl.textContent;
        const initialKpiHtml = kpiEl.innerHTML;
        const initialMappingHtml = mappingEl.innerHTML;

        // 1. Empty 0-byte CSV
        const zeroReads: string[] = [];
        dispatchDrop(dropZone, [makeStubFile('empty.csv', { size: 0, content: '', onRead: (k) => zeroReads.push(k) })]);
        await flushAsync();
        assert.deepEqual(zeroReads, []);
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /empty \(0 bytes\)/i);
        assert.equal(inspectCount, baselineInspects);

        // 2. Whitespace-only text file
        dispatchDrop(dropZone, [makeStubFile('blank.txt', { size: 6, content: '  \n\t \n' })]);
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /empty or contains only whitespace/i);
        assert.equal(inspectCount, baselineInspects);

        // 3. Empty 0-byte binary file
        dispatchDrop(dropZone, [makeStubFile('empty.tipsy', { size: 0, content: new Uint8Array(0) })]);
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /empty \(0 bytes\)/i);
        assert.equal(inspectCount, baselineInspects);

        // 4. Text file containing binary NUL bytes
        dispatchDrop(dropZone, [makeStubFile('corrupt.csv', { content: 'x,y\0,z\n1,2,3\n' })]);
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /binary NUL bytes/i);
        assert.equal(inspectCount, baselineInspects);

        // 5. Invalid JSON
        dispatchDrop(dropZone, [makeStubFile('broken.json', { content: '{"Header": [1, 2' })]);
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /Invalid JSON in "broken\.json"/i);
        assert.equal(inspectCount, baselineInspects);

        // 6. Truncated Tipsy binary (< 28 bytes)
        dispatchDrop(dropZone, [makeStubFile('trunc.tipsy', { content: new Uint8Array([1, 2, 3, 4]) })]);
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /truncated \(4 bytes/i);
        assert.equal(inspectCount, baselineInspects);

        // 7. Spoofed file.size whose actual read exceeds MAX_UPLOAD_BYTES
        const hugeText = 'a'.repeat(MAX_UPLOAD_BYTES + 16);
        dispatchDrop(dropZone, [makeStubFile('spoof.csv', { size: 128, content: hugeText })]);
        await flushAsync();
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /larger than 32 MB/i);
        assert.equal(inspectCount, baselineInspects);

        // 8. Pressing Enter on empty pathInput or openWithPath('') shows honest error
        pathInput.value = '   ';
        pathInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /Enter a local file path first/i);
        assert.equal(inspectCount, baselineInspects);
        modal.openWithPath('   ');
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /Enter a local file path first/i);
        assert.equal(inspectCount, baselineInspects);

        // 9. Corrupt 200 JSON passing top-level checks yet lacking suggested_units / log_nh_hist
        //    must fail before mutating DOM (leaving previous badge/KPIs/mapping untouched) & disable Load
        const partialCorrupt = makeValidReport('partial_corrupt.csv');
        delete partialCorrupt.suggested_units;
        delete (partialCorrupt.diagnostics as Record<string, unknown>).log_nh_hist;
        nextInspectBody = partialCorrupt;
        dispatchDrop(dropZone, [makeStubFile('valid_name.csv', { content: 'x,y,z,n_H,T_K\n1,2,3,0.1,1e5\n' })]);
        await flushAsync();
        assert.equal(inspectCount, baselineInspects + 1);
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /invalid or corrupt inspection report/i);
        assert.equal(loadBtn.disabled, true);
        assert.equal(badgeEl.textContent, initialBadge);
        assert.equal(kpiEl.innerHTML, initialKpiHtml);
        assert.equal(mappingEl.innerHTML, initialMappingHtml);

        // 10. Malformed /api/import/load response (missing kdtree_build_ms) must fail without mutating store
        nextInspectBody = makeValidReport('load_guard.csv');
        dispatchDrop(dropZone, [makeStubFile('load_guard.csv', { content: 'x,y,z,n_H,T_K\n1,2,3,0.1,1e5\n' })]);
        await flushAsync();
        assert.equal(loadBtn.disabled, false);

        const prevFetch = globalThis.fetch;
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          if (String(input).endsWith('/api/import/load')) {
            return jsonResponse({
              status: 'ok',
              source: 'load_guard.csv',
              inferred_scale: 'CGM',
              meta: { name: 'load_guard.csv', num_cells: 10, redshift: 0, box_size_kpc: 50, rvir_kpc: 20 },
              diagnostics: { format_id: 'csv_table', format_label: 'CSV Table', total_gas_mass_msun: 1e7 },
            });
          }
          return jsonResponse({ error: 'not found' }, 404);
        }) as typeof fetch;
        try {
          loadBtn.click();
          await flushAsync();
          assert.equal(statusEl.classList.contains('is-error'), true);
          assert.match(statusEl.textContent ?? '', /invalid load response/i);
          assert.equal(store.get().nativeSnapshots, origSnapshots);
        } finally {
          globalThis.fetch = prevFetch;
        }
      } finally {
        store.patch({ nativeSnapshots: origSnapshots });
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('cancels pending catalog, upload reads, columnar/export fetches, RAF, and listeners on close/destroy', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origCreateObjUrl = URL.createObjectURL;
      const origRevokeObjUrl = URL.revokeObjectURL;

      const fetchSignals: Array<{ url: string; signal?: AbortSignal }> = [];
      const catalogDeferred = deferred<Response>();
      const exportDeferred = deferred<Response>();
      const columnarDeferred = deferred<Response>();
      let inspectCalls = 0;
      let revokedUrls = 0;

      URL.createObjectURL = () => 'blob:uimp-test';
      URL.revokeObjectURL = () => {
        revokedUrls += 1;
      };

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        fetchSignals.push({ url, signal: init?.signal ?? undefined });
        if (url.endsWith('/api/import/formats')) return catalogDeferred.promise;
        if (url.endsWith('/api/import/columnar/inspect')) return columnarDeferred.promise;
        if (url.endsWith('/api/import/columnar/export')) return exportDeferred.promise;
        if (url.endsWith('/api/import/inspect')) {
          inspectCalls += 1;
          return jsonResponse(makeValidReport());
        }
        return jsonResponse({ error: 'not found' }, 404);
      }) as typeof fetch;

      const origTheme = store.get().theme;
      const modal = new UniversalImporterModal();
      document.body.appendChild(modal.el);

      try {
        // 1. Close while ensureCatalog() is still pending -> aborts catalog and prevents runInspect
        modal.open();
        assert.equal(fetchSignals.length, 1);
        assert.match(fetchSignals[0].url, /\/api\/import\/formats$/);
        modal.close({ silent: true });
        assert.equal(fetchSignals[0].signal?.aborted, true, 'close must abort pending catalog fetch');

        catalogDeferred.resolve(jsonResponse({ supported_formats: [], unit_presets: [], demo_fixtures: [], canonical_targets: [] }));
        await flushAsync();
        assert.equal(inspectCalls, 0, 'closed modal must not start inspect after late catalog resolve');

        // 2. Pending file.text() cancelled on close() -> late resolve must not trigger inspect
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          fetchSignals.push({ url, signal: init?.signal ?? undefined });
          if (url.endsWith('/api/import/formats')) {
            return jsonResponse({ supported_formats: [], unit_presets: [], demo_fixtures: [], canonical_targets: [] });
          }
          if (url.endsWith('/api/import/columnar/inspect')) return columnarDeferred.promise;
          if (url.endsWith('/api/import/columnar/export')) return exportDeferred.promise;
          if (url.endsWith('/api/import/inspect')) {
            inspectCalls += 1;
            return jsonResponse(makeValidReport());
          }
          return jsonResponse({ error: 'not found' }, 404);
        }) as typeof fetch;

        modal.open();
        await flushAsync();
        const inspectBeforeSlowRead = inspectCalls;

        const slowText = deferred<string>();
        const slowFile = {
          name: 'slow.csv',
          size: 32,
          type: 'text/csv',
          text: () => slowText.promise,
          arrayBuffer: async () => new ArrayBuffer(32),
        } as unknown as File;

        const dropZone = modal.el.querySelector<HTMLElement>('[data-slot="drop-zone"]')!;
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="status"]')!;
        dispatchDrop(dropZone, [slowFile]);
        modal.close({ silent: true });
        slowText.resolve('x,y,z,n_H,T_K\n1,2,3,0.1,1e5\n');
        await flushAsync();
        assert.equal(inspectCalls, inspectBeforeSlowRead, 'late file.text() after close must not inspect');

        // 2b. Pending file.text() invalidated by early rejection (bad.png) and by openWithPath()
        modal.open();
        await flushAsync();
        const slowText2 = deferred<string>();
        const slowFile2 = {
          name: 'slow2.csv',
          size: 32,
          type: 'text/csv',
          text: () => slowText2.promise,
          arrayBuffer: async () => new ArrayBuffer(32),
        } as unknown as File;
        dispatchDrop(dropZone, [slowFile2]);
        dispatchDrop(dropZone, [makeStubFile('bad.png', { size: 64 })]);
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /Unsupported file "bad\.png"/i);
        slowText2.resolve('x,y,z,n_H,T_K\n1,2,3,0.1,1e5\n');
        await flushAsync();
        assert.equal(inspectCalls, inspectBeforeSlowRead + 1, 'late file.text() after early rejection must not inspect');
        assert.match(statusEl.textContent ?? '', /Unsupported file "bad\.png"/i);

        const slowText3 = deferred<string>();
        const slowFile3 = {
          name: 'slow3.csv',
          size: 32,
          type: 'text/csv',
          text: () => slowText3.promise,
          arrayBuffer: async () => new ArrayBuffer(32),
        } as unknown as File;
        dispatchDrop(dropZone, [slowFile3]);
        modal.openWithPath('');
        assert.match(statusEl.textContent ?? '', /Enter a local file path first/i);
        slowText3.resolve('x,y,z,n_H,T_K\n1,2,3,0.1,1e5\n');
        await flushAsync();
        assert.equal(inspectCalls, inspectBeforeSlowRead + 1, 'late file.text() after openWithPath must not inspect');

        // 2c. Direct /api/import/inspect fetch aborts on close()
        const inspectDeferred = deferred<Response>();
        const inspectAbortSignals: Array<AbortSignal | undefined> = [];
        const restoreQuickFetch = globalThis.fetch;
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith('/api/import/formats')) {
            return jsonResponse({ supported_formats: [], unit_presets: [], demo_fixtures: [], canonical_targets: [] });
          }
          if (url.endsWith('/api/import/inspect')) {
            inspectAbortSignals.push(init?.signal ?? undefined);
            return inspectDeferred.promise;
          }
          return jsonResponse({ error: 'not found' }, 404);
        }) as typeof fetch;
        modal.open('enzo_filament');
        await flushAsync(1);
        assert.equal(inspectAbortSignals.length, 1);
        assert.equal(inspectAbortSignals[0]?.aborted, false);
        modal.close({ silent: true });
        assert.equal(inspectAbortSignals[0]?.aborted, true, 'close must abort in-flight /api/import/inspect fetch');
        inspectDeferred.resolve(jsonResponse(makeValidReport('late_abort.csv')));
        await flushAsync();
        globalThis.fetch = restoreQuickFetch;

        // 3. Re-open, start columnar inspect + export, and close mid-flight -> both AbortSignals abort & button resets
        //    Also test that late columnar/inspect after runInspect(false, skippedNote) preserves skippedNote!
        modal.open();
        await flushAsync();

        const lateColumnar = deferred<Response>();
        const prevFetchBeforeArrow = globalThis.fetch;
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          fetchSignals.push({ url, signal: init?.signal ?? undefined });
          if (url.endsWith('/api/import/columnar/inspect')) return lateColumnar.promise;
          if (url.endsWith('/api/import/inspect')) {
            inspectCalls += 1;
            return jsonResponse(makeValidReport('batch.arrow'));
          }
          return prevFetchBeforeArrow(input, init);
        }) as typeof fetch;

        const arrowPrimary = makeStubFile('batch.arrow', { content: new Uint8Array(64) });
        const arrowExtra = makeStubFile('extra.csv', { content: 'x,y,z,n_H,T_K\n1,2,3,0.1,1e5\n' });
        dispatchDrop(dropZone, [arrowPrimary, arrowExtra]);
        await flushAsync();
        assert.match(statusEl.textContent ?? '', /skipped 1 other dropped item/i);
        lateColumnar.resolve(jsonResponse({ row_count: 100, col_count: 5, batch_count: 1, compression_ratio_vs_csv: 2.4 }));
        await flushAsync();
        assert.match(statusEl.textContent ?? '', /skipped 1 other dropped item/i, 'late columnar/inspect must preserve skippedNote');
        assert.match(statusEl.textContent ?? '', /Arrow IPC batch\.arrow/i);
        globalThis.fetch = prevFetchBeforeArrow;

        const arrowFile = makeStubFile('test.arrow', { content: new Uint8Array(64) });
        dispatchDrop(dropZone, [arrowFile]);
        await flushAsync(1);
        const exportBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="export-columnar"]')!;
        exportBtn.click();

        const colSig = fetchSignals.filter((f) => f.url.endsWith('/api/import/columnar/inspect')).pop()?.signal;
        const expSig = fetchSignals.filter((f) => f.url.endsWith('/api/import/columnar/export')).pop()?.signal;
        assert.ok(colSig && expSig);
        assert.equal(exportBtn.disabled, true);

        modal.close({ silent: true });
        assert.equal(colSig.aborted, true, 'close must abort columnar inspect fetch');
        assert.equal(expSig.aborted, true, 'close must abort columnar export fetch');
        assert.equal(exportBtn.disabled, false);
        assert.equal(exportBtn.textContent, 'Export Arrow IPC');
        assert.equal(revokedUrls, 0);

        exportDeferred.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
        columnarDeferred.resolve(jsonResponse({ row_count: 1, col_count: 1 }));
        await flushAsync();

        // 3b. Escape key closes open modal cleanly via ModalFocusTrap
        modal.open();
        await flushAsync();
        assert.equal(modal.isOpen(), true);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false, 'Escape key must close open modal');

        // 4. RAF scheduled by renderReport is cancelled on close/destroy
        let drawCount = 0;
        const origDraw = (modal as unknown as { drawHistograms: () => void }).drawHistograms;
        (modal as unknown as { drawHistograms: () => void }).drawHistograms = () => {
          drawCount += 1;
          origDraw.call(modal);
        };
        modal.open();
        await flushAsync();
        const drawsAfterOpen = drawCount;
        // Trigger theme change while open, then immediately destroy before RAF runs
        store.patch({ theme: store.get().theme === 'dark' ? 'light' : 'dark' });
        modal.destroy();
        await flushAsync();
        assert.equal(drawCount, drawsAfterOpen, 'RAF scheduled before destroy must not run after destroy');
        assert.equal(modal.el.isConnected, false, 'destroy must remove modal element from DOM');

        // 5. After destroy(), listeners are detached and open/drop calls are no-ops
        const inspectAfterDestroy = inspectCalls;
        modal.open();
        assert.equal(modal.isOpen(), false);
        dispatchDrop(dropZone, [makeStubFile('after_destroy.csv')]);
        await flushAsync();
        assert.equal(inspectCalls, inspectAfterDestroy, 'destroyed modal must ignore late DOM events');
      } finally {
        store.patch({ theme: origTheme });
        modal.destroy();
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjUrl;
        URL.revokeObjectURL = origRevokeObjUrl;
      }
    });
  });
});
