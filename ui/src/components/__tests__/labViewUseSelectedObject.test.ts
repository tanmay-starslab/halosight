import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NATIVE_BENCHMARK_GALAXY } from '../../data/catalog';
import { labApi, type LabJobView, type LabManifest, type LabSession } from '../../lib/labClient';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import type { CosmicObject } from '../../types';
import { LabView, resolveSelectedObjectForSlot } from '../LabView';

function makeLocalObject(overrides: Partial<CosmicObject> = {}): CosmicObject {
  return {
    ...NATIVE_BENCHMARK_GALAXY,
    id: 'native-test-snap-099',
    name: 'Local TNG50 Subhalo 99',
    hdf5Path: '/data/sims/snap_099.hdf5',
    ...overrides,
  };
}

function makeManifest(partial: Partial<LabManifest>): LabManifest {
  return {
    id: 'arepo-sublink',
    name: 'AREPO / IllustrisTNG',
    summary: 'Upstream lab',
    upstream: {
      package: 'illustris_python',
      import: 'illustris_python',
      citation: 'Test citation',
      backend_id: 'arepo-sublink',
    },
    inputs: [
      {
        id: 'dataset',
        kind: 'tng_hdf5',
        label: 'AREPO / IllustrisTNG HDF5 snapshot',
        required: true,
        extensions: ['.hdf5', '.h5'],
        max_bytes: 256_000_000,
      },
    ],
    options: [],
    actions: [
      {
        id: 'inspect',
        label: 'Run illustris_python',
        entry: 'adapter.py:inspect_tng',
        timeout_s: 60,
        outputs: ['table:summary'],
      },
    ],
    ...partial,
  };
}

describe('LabView "Use selected object" handoff (happy-dom)', () => {
  it('resolves local files, local directories, and remote-only objects honestly', () => {
    const hdf5Manifest = makeManifest({});
    const ramsesManifest = makeManifest({
      id: 'ramses',
      name: 'RAMSES',
      inputs: [
        {
          id: 'snapshot',
          kind: 'ramses_output',
          label: 'RAMSES output_XXXXX directory',
          required: true,
          extensions: [],
          max_bytes: 256_000_000,
          input_kind: 'directory',
          accepts_directory: true,
        },
      ],
    });
    const pynebManifest = makeManifest({
      id: 'pyneb',
      name: 'PyNeb',
      inputs: [
        {
          id: 'lines',
          kind: 'line_flux_table',
          label: 'Line flux table',
          required: true,
          extensions: ['.dat', '.txt', '.csv', '.tsv'],
          max_bytes: 1_000_000,
        },
      ],
    });

    const remoteRes = resolveSelectedObjectForSlot(
      hdf5Manifest,
      hdf5Manifest.inputs[0],
      { ...NATIVE_BENCHMARK_GALAXY, hdf5Path: undefined },
    );
    assert.equal(remoteRes.supported, false);
    assert.equal(remoteRes.ref, null);
    assert.match(remoteRes.reason, /remote-only/i);

    const localHdf5 = makeLocalObject({ hdf5Path: '/data/sims/snap_099.hdf5' });
    const hdf5Match = resolveSelectedObjectForSlot(hdf5Manifest, hdf5Manifest.inputs[0], localHdf5);
    assert.deepEqual(hdf5Match, {
      supported: true,
      ref: 'path:/data/sims/snap_099.hdf5',
      name: 'snap_099.hdf5',
      reason: 'Use local file snap_099.hdf5',
    });

    const hdf5InPyneb = resolveSelectedObjectForSlot(pynebManifest, pynebManifest.inputs[0], localHdf5);
    assert.equal(hdf5InPyneb.supported, false);
    assert.match(hdf5InPyneb.reason, /does not match \.dat, \.txt, \.csv, \.tsv/);

    const hdf5InRamses = resolveSelectedObjectForSlot(ramsesManifest, ramsesManifest.inputs[0], localHdf5);
    assert.equal(hdf5InRamses.supported, false);
    assert.match(hdf5InRamses.reason, /is a file, not a directory/);

    const localRamsesDir = makeLocalObject({
      id: 'native-ramses-1',
      name: 'output_00001',
      hdf5Path: '/data/ramses/output_00001/',
    });
    const dirInRamses = resolveSelectedObjectForSlot(ramsesManifest, ramsesManifest.inputs[0], localRamsesDir);
    assert.deepEqual(dirInRamses, {
      supported: true,
      ref: 'path:/data/ramses/output_00001',
      name: 'output_00001',
      reason: 'Use local directory output_00001',
    });

    const dirInHdf5 = resolveSelectedObjectForSlot(hdf5Manifest, hdf5Manifest.inputs[0], localRamsesDir);
    assert.equal(dirInHdf5.supported, false);
    assert.match(dirInHdf5.reason, /is a directory, not a file/);
  });

  it('rejects virtual URIs, URLs, bare labels, traversal, leading dashes, tilde-user, NUL bytes, drive roots, and disguised files', () => {
    const hdf5Manifest = makeManifest({});
    const pynebManifest = makeManifest({
      id: 'pyneb',
      name: 'PyNeb',
      inputs: [
        {
          id: 'lines',
          kind: 'line_flux_table',
          label: 'Line flux table',
          required: true,
          extensions: ['.dat', '.txt', '.csv', '.tsv'],
          max_bytes: 1_000_000,
        },
      ],
    });
    const ramsesManifest = makeManifest({
      id: 'ramses',
      name: 'RAMSES',
      inputs: [
        {
          id: 'snapshot',
          kind: 'ramses_output',
          label: 'RAMSES output_XXXXX directory',
          required: true,
          extensions: [],
          max_bytes: 256_000_000,
          input_kind: 'directory',
          accepts_directory: true,
        },
      ],
    });

    const rejectedCases: Array<{
      name: string;
      path: string;
      manifest: LabManifest;
      reasonPattern: RegExp;
    }> = [
      {
        name: 'universal-upload hdf5',
        path: 'universal-upload://snapshot.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /without a local filesystem path/i,
      },
      {
        name: 'universal-upload csv',
        path: 'universal-upload://particles.csv',
        manifest: pynebManifest,
        reasonPattern: /without a local filesystem path/i,
      },
      {
        name: 'universal-demo directory',
        path: 'universal-demo://ramses',
        manifest: ramsesManifest,
        reasonPattern: /without a local filesystem path/i,
      },
      {
        name: 'demo scheme',
        path: 'demo://tng50-1/fof_subhalo_tab_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /without a local filesystem path/i,
      },
      {
        name: 'https URL',
        path: 'https://example.com/snap_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /without a local filesystem path/i,
      },
      {
        name: 'http directory URL',
        path: 'http://example.com/output_00001/',
        manifest: ramsesManifest,
        reasonPattern: /without a local filesystem path/i,
      },
      {
        name: 's3 URL',
        path: 's3://bucket/snap_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /without a local filesystem path/i,
      },
      {
        name: 'file URL',
        path: 'file:///data/sims/snap_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /without a local filesystem path/i,
      },
      {
        name: 'atlas prefix',
        path: 'atlas:tng50-1:488530',
        manifest: hdf5Manifest,
        reasonPattern: /without a local filesystem path/i,
      },
      {
        name: 'bare filename label',
        path: 'snapshot_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /absolute local filesystem path/i,
      },
      {
        name: 'relative traversal',
        path: '../secret/snap_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /absolute local filesystem path/i,
      },
      {
        name: 'embedded traversal',
        path: '/data/../secret/snap_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /\.\./,
      },
      {
        name: 'leading dash relative',
        path: '-bad/snap_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /invalid/i,
      },
      {
        name: 'leading dash basename',
        path: '/data/sims/-snap_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /invalid/i,
      },
      {
        name: 'other user tilde',
        path: '~root/snap_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /valid local filesystem path/i,
      },
      {
        name: 'bare tilde slash',
        path: '~/',
        manifest: ramsesManifest,
        reasonPattern: /absolute local filesystem path/i,
      },
      {
        name: 'windows drive root',
        path: 'C:\\',
        manifest: ramsesManifest,
        reasonPattern: /absolute local filesystem path/i,
      },
      {
        name: 'windows UNC path',
        path: '\\\\server\\share\\snap_099.hdf5',
        manifest: hdf5Manifest,
        reasonPattern: /invalid/i,
      },
      {
        name: 'NUL byte',
        path: '/data/sims/snap_099.hdf5\0',
        manifest: hdf5Manifest,
        reasonPattern: /invalid/i,
      },
      {
        name: 'nml file in directory slot',
        path: '/data/sims/model.nml',
        manifest: ramsesManifest,
        reasonPattern: /is a file, not a directory/i,
      },
      {
        name: 'inp file in directory slot',
        path: '/data/sims/model.inp',
        manifest: ramsesManifest,
        reasonPattern: /is a file, not a directory/i,
      },
      {
        name: 'file with trailing slash in directory slot',
        path: '/data/sims/snap_099.hdf5/',
        manifest: ramsesManifest,
        reasonPattern: /is a file, not a directory/i,
      },
    ];

    for (const tc of rejectedCases) {
      const res = resolveSelectedObjectForSlot(
        tc.manifest,
        tc.manifest.inputs[0],
        makeLocalObject({ name: tc.name, hdf5Path: tc.path }),
      );
      assert.equal(res.supported, false, `${tc.name} (${tc.path}) should be rejected`);
      assert.equal(res.ref, null, `${tc.name} must not emit a path ref`);
      assert.match(res.reason, tc.reasonPattern, `${tc.name} reason mismatch`);
    }

    // Valid tilde-home and Windows drive paths still work
    const homeRes = resolveSelectedObjectForSlot(
      hdf5Manifest,
      hdf5Manifest.inputs[0],
      makeLocalObject({ hdf5Path: '~/sims/snap_099.hdf5' }),
    );
    assert.deepEqual(homeRes, {
      supported: true,
      ref: 'path:~/sims/snap_099.hdf5',
      name: 'snap_099.hdf5',
      reason: 'Use local file snap_099.hdf5',
    });

    const winRes = resolveSelectedObjectForSlot(
      hdf5Manifest,
      hdf5Manifest.inputs[0],
      makeLocalObject({ hdf5Path: 'C:\\data\\sims\\snap_099.hdf5' }),
    );
    assert.deepEqual(winRes, {
      supported: true,
      ref: 'path:C:\\data\\sims\\snap_099.hdf5',
      name: 'snap_099.hdf5',
      reason: 'Use local file snap_099.hdf5',
    });
  });

  it('disables button with plain tooltip/note for remote-only or unsupported objects, enables on local match, and hands off path on click', async () => {
    const prevObject = store.get().activeObject;
    await withDom(async ({ document }) => {
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;
      const origSaveSession = labApi.saveSession;
      const origRun = labApi.run;
      const origJob = labApi.job;

      const savedSessions: LabSession[] = [];
      const runCalls: Array<{ inputs: Record<string, string> }> = [];
      let currentManifest = makeManifest({});

      labApi.getLab = async () => ({
        manifest: currentManifest,
        engine: { available: true, version: '1.0.0', python: 'python3' },
      });
      labApi.getSession = async () => null;
      labApi.sessions = async () => [];
      labApi.saveSession = async (_sid, s) => {
        savedSessions.push(structuredClone(s));
      };
      labApi.run = async (body) => {
        runCalls.push({ inputs: body.inputs });
        return { job_id: 'job-sel-1' };
      };
      labApi.job = async (jobId): Promise<LabJobView> => ({
        job: { job_id: jobId, toolkit: currentManifest.id, action: 'inspect', status: 'succeeded' },
        progress: 1,
        stage: 'done',
        engines: [{ step: 'inspect', package: 'illustris_python', version: '1.0.0' }],
        artifacts: [],
        messages: [],
        summary: null,
        log_tail: '',
      });

      let view: LabView | null = null;
      try {
        // 1) Remote-only selected object -> disabled, plain tooltip + visible note, no fake path
        store.selectObject({ ...NATIVE_BENCHMARK_GALAXY, hdf5Path: undefined });
        view = new LabView('arepo-sublink');
        document.body.appendChild(view.el);
        await view.load();

        const remoteBtn = view.el.querySelector<HTMLButtonElement>('[data-lab-use-selected="dataset"]');
        assert.ok(remoteBtn, 'Use selected object button should render in input slot');
        assert.equal(remoteBtn.textContent?.trim(), 'Use selected object');
        assert.equal(remoteBtn.disabled, true);
        assert.match(remoteBtn.dataset.tooltip ?? '', /remote-only/i);
        assert.equal(remoteBtn.getAttribute('title'), null, 'must use data-tooltip only');

        const remoteNote = view.el.querySelector<HTMLElement>('[data-lab-selected-note="dataset"]');
        assert.ok(remoteNote, 'disabled state should surface a plain note');
        assert.match(remoteNote.textContent ?? '', /remote-only/i);
        assert.ok(remoteNote.id, 'disabled note must have an id for aria-describedby');
        assert.equal(remoteBtn.getAttribute('aria-describedby'), remoteNote.id);
        assert.equal(view.el.querySelector('[data-lab-file-name]'), null);

        // Run button remains disabled because required input is unset
        const runBtnBefore = view.el.querySelector<HTMLButtonElement>('[data-lab-run="inspect"]');
        assert.equal(runBtnBefore?.disabled, true);

        // Invariant checks: no dots/pipes, no title attributes
        assert.doesNotMatch(view.el.textContent ?? '', /[\u00b7\u2022]/);
        assert.equal(view.el.querySelectorAll('[title]').length, 0);

        // 2) Switch to unsupported local file (.fits in .hdf5/.h5 slot) -> remains disabled with mismatch note
        store.selectObject(makeLocalObject({ name: 'obs_cube.fits', hdf5Path: '/data/obs/obs_cube.fits' }));
        const mismatchBtn = view.el.querySelector<HTMLButtonElement>('[data-lab-use-selected="dataset"]');
        assert.equal(mismatchBtn?.disabled, true);
        assert.match(mismatchBtn?.dataset.tooltip ?? '', /does not match \.hdf5, \.h5/);
        assert.match(
          view.el.querySelector('[data-lab-selected-note="dataset"]')?.textContent ?? '',
          /obs_cube\.fits does not match \.hdf5, \.h5/,
        );

        // 3) Switch to compatible local HDF5 snapshot -> enables button, hides mismatch note, click hands off path
        store.selectObject(makeLocalObject({ name: 'TNG50 Subhalo 99', hdf5Path: '/data/sims/snap_099.hdf5' }));
        const enabledBtn = view.el.querySelector<HTMLButtonElement>('[data-lab-use-selected="dataset"]');
        assert.ok(enabledBtn);
        assert.equal(enabledBtn.disabled, false);
        assert.equal(enabledBtn.dataset.tooltip, 'Use local file snap_099.hdf5');
        assert.equal(view.el.querySelector('[data-lab-selected-note="dataset"]'), null);
        const readyNote = view.el.querySelector<HTMLElement>('[data-lab-selected-ready="dataset"]');
        assert.ok(readyNote, 'supported state should display selected object name inline');
        assert.match(readyNote.textContent ?? '', /snap_099\.hdf5/);
        assert.equal(enabledBtn.getAttribute('aria-describedby'), readyNote.id);

        enabledBtn.click();
        assert.equal(view.el.querySelector('[data-lab-file-name]')?.textContent?.trim(), 'snap_099.hdf5');

        const runBtnAfter = view.el.querySelector<HTMLButtonElement>('[data-lab-run="inspect"]');
        assert.equal(runBtnAfter?.disabled, false);
        runBtnAfter?.click();
        await new Promise((r) => setTimeout(r, 30));

        assert.deepEqual(runCalls, [{ inputs: { dataset: 'path:/data/sims/snap_099.hdf5' } }]);

        // Wait past save debounce to verify session persistence
        await new Promise((r) => setTimeout(r, 450));
        assert.ok(savedSessions.length >= 1);
        assert.deepEqual(savedSessions[savedSessions.length - 1].inputs.dataset, {
          ref: 'path:/data/sims/snap_099.hdf5',
          name: 'snap_099.hdf5',
        });

        // 4) Directory-only lab (ramses) accepts local directory and rejects HDF5 file
        view.destroy();
        currentManifest = makeManifest({
          id: 'ramses',
          name: 'RAMSES',
          inputs: [
            {
              id: 'snapshot',
              kind: 'ramses_output',
              label: 'RAMSES output_XXXXX directory',
              required: true,
              extensions: [],
              max_bytes: 256_000_000,
              input_kind: 'directory',
              accepts_directory: true,
            },
          ],
          actions: [
            {
              id: 'inspect',
              label: 'Run osyris',
              entry: 'adapter.py:inspect_ramses',
              timeout_s: 60,
              outputs: ['table:summary'],
            },
          ],
        });
        view = new LabView('ramses');
        document.body.appendChild(view.el);
        await view.load();

        // Still has snap_099.hdf5 selected -> disabled for directory slot
        const ramsesFileBtn = view.el.querySelector<HTMLButtonElement>('[data-lab-use-selected="snapshot"]');
        assert.equal(ramsesFileBtn?.disabled, true);
        assert.match(ramsesFileBtn?.dataset.tooltip ?? '', /is a file, not a directory/);

        // Switch to RAMSES output directory -> enabled and hands off path
        store.selectObject(makeLocalObject({ name: 'output_00001', hdf5Path: '/data/ramses/output_00001' }));
        const ramsesDirBtn = view.el.querySelector<HTMLButtonElement>('[data-lab-use-selected="snapshot"]');
        assert.equal(ramsesDirBtn?.disabled, false);
        assert.equal(ramsesDirBtn?.dataset.tooltip, 'Use local directory output_00001');
        ramsesDirBtn?.click();
        assert.equal(view.el.querySelector('[data-lab-file-name]')?.textContent?.trim(), 'output_00001');

        view.destroy();
        view = null;

        // Mutating activeObject after destroy() must not re-render or throw
        store.selectObject({ ...NATIVE_BENCHMARK_GALAXY, hdf5Path: undefined });
      } finally {
        view?.destroy();
        store.selectObject(prevObject);
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
        labApi.saveSession = origSaveSession;
        labApi.run = origRun;
        labApi.job = origJob;
      }
    });
  });
});
