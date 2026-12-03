import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildBreadcrumbs,
  classifyEntryFilterKind,
  filterBrowseEntries,
  formatByteSize,
  formatEntryBadge,
  isWithinAllowedRoots,
  labelForAllowedRoot,
  LOCAL_DATA_FILTERS,
  recommendWorkbenchesForEntry,
  WORKBENCH_LAUNCH_TARGETS,
  type UpstreamBrowseEntry,
} from '../LocalDataBrowserModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const SAMPLE_ENTRIES: UpstreamBrowseEntry[] = [
  {
    name: 'DD0010',
    path: '/scratch/researcher/sim/DD0010',
    is_dir: true,
    is_yt_loadable: true,
    kind: 'yt_directory',
    size_bytes: null,
  },
  {
    name: 'sub_runs',
    path: '/scratch/researcher/sim/sub_runs',
    is_dir: true,
    is_yt_loadable: false,
    kind: 'directory',
    size_bytes: null,
  },
  {
    name: 'snap_099.hdf5',
    path: '/scratch/researcher/sim/snap_099.hdf5',
    is_dir: false,
    is_yt_loadable: false,
    kind: 'hdf5',
    size_bytes: 524_288_000,
  },
  {
    name: 'halo_cutout.h5',
    path: '/scratch/researcher/sim/halo_cutout.h5',
    is_dir: false,
    is_yt_loadable: false,
    kind: 'hdf5',
    size_bytes: 2_097_152,
  },
  {
    name: 'cos_qso_x1d.fits',
    path: '/scratch/researcher/sim/cos_qso_x1d.fits',
    is_dir: false,
    is_yt_loadable: false,
    kind: 'fits',
    size_bytes: 412_672,
  },
  {
    name: 'jades_photometry.csv',
    path: '/scratch/researcher/sim/jades_photometry.csv',
    is_dir: false,
    is_yt_loadable: false,
    kind: 'table',
    size_bytes: 18_432,
  },
  {
    name: 'orbits_ic.dat',
    path: '/scratch/researcher/sim/orbits_ic.dat',
    is_dir: false,
    is_yt_loadable: false,
    kind: 'table',
    size_bytes: 4_096,
  },
];

describe('Wave-75B LocalDataBrowserModal', () => {
  it('exposes all 5 format filters and all 4 1-click workbench targets', () => {
    assert.deepEqual(
      LOCAL_DATA_FILTERS.map((f) => f.id),
      ['all', 'yt', 'hdf5', 'fits', 'table'],
    );
    assert.deepEqual(
      WORKBENCH_LAUNCH_TARGETS.map((t) => t.id),
      ['yt', 'spectroscopy', 'dynamics', 'sed'],
    );
    assert.deepEqual(
      WORKBENCH_LAUNCH_TARGETS.map((t) => t.label),
      [
        'Open in yt Workbench',
        'Open in Spectroscopy',
        'Open in Dynamics',
        'Open in JWST/SED',
      ],
    );
  });

  it('classifies and filters entries by format, yt-loadable snapshots, folder visibility, and search query', () => {
    assert.equal(classifyEntryFilterKind(SAMPLE_ENTRIES[0]), 'yt');
    assert.equal(classifyEntryFilterKind(SAMPLE_ENTRIES[1]), 'dir');
    assert.equal(classifyEntryFilterKind(SAMPLE_ENTRIES[2]), 'hdf5');
    assert.equal(classifyEntryFilterKind(SAMPLE_ENTRIES[3]), 'hdf5');
    assert.equal(classifyEntryFilterKind(SAMPLE_ENTRIES[4]), 'fits');
    assert.equal(classifyEntryFilterKind(SAMPLE_ENTRIES[5]), 'table');
    assert.equal(classifyEntryFilterKind(SAMPLE_ENTRIES[6]), 'table');

    // Keep subdirectories navigable when showSubdirectories=true and query is empty
    const ytWithDirs = filterBrowseEntries(SAMPLE_ENTRIES, 'yt', '', true);
    assert.deepEqual(
      ytWithDirs.map((e) => e.name),
      ['DD0010', 'sub_runs'],
    );

    const ytOnly = filterBrowseEntries(SAMPLE_ENTRIES, 'yt', '', false);
    assert.deepEqual(
      ytOnly.map((e) => e.name),
      ['DD0010'],
    );

    const hdf5Only = filterBrowseEntries(SAMPLE_ENTRIES, 'hdf5', '', false);
    assert.deepEqual(
      hdf5Only.map((e) => e.name),
      ['snap_099.hdf5', 'halo_cutout.h5'],
    );

    const fitsOnly = filterBrowseEntries(SAMPLE_ENTRIES, 'fits', '', false);
    assert.deepEqual(
      fitsOnly.map((e) => e.name),
      ['cos_qso_x1d.fits'],
    );

    const tableOnly = filterBrowseEntries(SAMPLE_ENTRIES, 'table', '', false);
    assert.deepEqual(
      tableOnly.map((e) => e.name),
      ['jades_photometry.csv', 'orbits_ic.dat'],
    );

    const searched = filterBrowseEntries(SAMPLE_ENTRIES, 'all', 'jades', true);
    assert.deepEqual(
      searched.map((e) => e.name),
      ['jades_photometry.csv'],
    );
  });

  it('recommends appropriate workbenches for each scientific data format', () => {
    assert.deepEqual(recommendWorkbenchesForEntry(SAMPLE_ENTRIES[0]), ['yt']);
    assert.deepEqual(recommendWorkbenchesForEntry(SAMPLE_ENTRIES[1]), []);
    assert.deepEqual(recommendWorkbenchesForEntry(SAMPLE_ENTRIES[2]), ['yt', 'spectroscopy']);
    assert.deepEqual(recommendWorkbenchesForEntry(SAMPLE_ENTRIES[4]), ['spectroscopy', 'sed', 'dynamics']);
    assert.deepEqual(recommendWorkbenchesForEntry(SAMPLE_ENTRIES[5]), ['spectroscopy', 'dynamics', 'sed']);
    assert.deepEqual(recommendWorkbenchesForEntry(null), []);
  });

  it('builds root-confined breadcrumbs and human-readable root labels, badges, and byte sizes', () => {
    const roots = ['/scratch/researcher', '/home/researcher'];
    assert.equal(isWithinAllowedRoots('/scratch/researcher/sim/DD0010', roots), true);
    assert.equal(isWithinAllowedRoots('/scratch/researcher', roots), true);
    assert.equal(isWithinAllowedRoots('/scratch', roots), false);
    assert.equal(isWithinAllowedRoots('/etc/passwd', roots), false);

    const crumbs = buildBreadcrumbs('/scratch/researcher/sim/DD0010', roots);
    assert.deepEqual(
      crumbs.map((c) => [c.label, c.navigable]),
      [
        ['scratch', false],
        ['researcher', true],
        ['sim', true],
        ['DD0010', true],
      ],
    );

    assert.equal(labelForAllowedRoot('/scratch/researcher'), 'Scratch (researcher)');
    assert.equal(labelForAllowedRoot('/home/researcher'), 'Home (researcher)');
    assert.equal(labelForAllowedRoot('/tmp'), 'Temp (/tmp)');

    assert.deepEqual(formatEntryBadge(SAMPLE_ENTRIES[0]), { label: 'yt Snapshot', variant: 'yt' });
    assert.deepEqual(formatEntryBadge(SAMPLE_ENTRIES[2]), { label: 'HDF5', variant: 'hdf5' });
    assert.deepEqual(formatEntryBadge(SAMPLE_ENTRIES[3]), { label: 'H5', variant: 'hdf5' });
    assert.deepEqual(formatEntryBadge(SAMPLE_ENTRIES[4]), { label: 'FITS', variant: 'fits' });
    assert.deepEqual(formatEntryBadge(SAMPLE_ENTRIES[5]), { label: 'CSV', variant: 'table' });
    assert.deepEqual(formatEntryBadge(SAMPLE_ENTRIES[6]), { label: 'DAT', variant: 'table' });

    assert.equal(formatByteSize(null), '');
    assert.equal(formatByteSize(512), '512 B');
    assert.equal(formatByteSize(1536), '1.5 KB');
    assert.equal(formatByteSize(524_288_000), '500 MB');
  });

  it('enforces UI invariants (zero middle dots/bullets, zero native title attrs) and full app wiring', () => {
    const modalSrc = src('components/LocalDataBrowserModal.ts');
    assert.equal(modalSrc.includes('\u00b7'), false, 'Middle dot separator forbidden');
    assert.equal(modalSrc.includes('\u2022'), false, 'Bullet separator forbidden');
    assert.equal(/\stitle=/.test(modalSrc), false, 'Use unified data-tooltip instead of native title');
    assert.ok(modalSrc.includes('/api/upstream/browse'), 'Must wire to GET /api/upstream/browse');

    const cpSrc = src('components/CommandPalette.ts');
    assert.ok(cpSrc.includes('onOpenLocalDataBrowser'), 'Must register in CommandPalette');

    const hubSrc = src('data/labsHubCatalog.ts');
    assert.ok(hubSrc.includes("id: 'local-data-browser'"), 'Must register in LabsHub catalog');

    const mainSrc = src('main.ts');
    assert.ok(mainSrc.includes("createLazyModal(\n    'localDataBrowser'"), 'Must register lazy modal in main.ts');
    assert.ok(mainSrc.includes('openWithPath(path)'), 'Must hand off selected path to workbenches');

    for (const file of [
      'components/YtWorkbenchModal.ts',
      'components/UpstreamSpecPipelineModal.ts',
      'components/UpstreamDynamicsWorkbenchModal.ts',
      'components/UpstreamSedWorkbenchModal.ts',
    ]) {
      assert.ok(src(file).includes('public openWithPath('), `${file} must expose openWithPath(path)`);
    }
  });
});
