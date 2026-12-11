import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { YtWorkbenchModal } from '../YtWorkbenchModal';
import { UpstreamSpecPipelineModal } from '../UpstreamSpecPipelineModal';
import { UpstreamDynamicsWorkbenchModal } from '../UpstreamDynamicsWorkbenchModal';
import { UpstreamSedWorkbenchModal } from '../UpstreamSedWorkbenchModal';

import {
  buildBreadcrumbs,
  classifyEntryFilterKind,
  filterBrowseEntries,
  formatByteSize,
  formatEntryBadge,
  isWithinAllowedRoots,
  labelForAllowedRoot,
  LOCAL_DATA_FILTERS,
  LocalDataBrowserModal,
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

  it('mounted modal: dialog semantics, one tooltip system, no separators, browse request, launch handoff', async () => {
    await withDom(async () => {
      const urls: string[] = [];
      const fetcher = (async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return new Response(
          JSON.stringify({
            dir: '/scratch/researcher/sim',
            parent: '/scratch/researcher',
            allowed_roots: ['/scratch/researcher', '/home/researcher'],
            entries: SAMPLE_ENTRIES,
            truncated: false,
            total_entries: SAMPLE_ENTRIES.length,
          }),
          { status: 200 },
        );
      }) as typeof fetch;
      const launched: string[] = [];
      const modal = new LocalDataBrowserModal({
        fetcher,
        onOpenYtWorkbench: (p) => launched.push(`yt:${p}`),
        onOpenSed: (p) => launched.push(`sed:${p}`),
      });
      modal.open({ initialDir: '/scratch/researcher/sim' });
      const wait = () => new Promise((r) => setTimeout(r, 20));
      await wait();
      const el = modal.el;

      assert.ok(urls[0].includes('/api/upstream/browse?dir=%2Fscratch%2Fresearcher%2Fsim'), 'wired to GET /api/upstream/browse');
      const dialog = el.querySelector('[role="dialog"]')!;
      assert.equal(dialog.getAttribute('aria-modal'), 'true');
      assert.ok(el.querySelector(`#${dialog.getAttribute('aria-labelledby')}`), 'dialog labelled by its title');

      assert.equal(el.querySelectorAll('[title]').length, 0, 'no native title attributes');
      assert.ok(!/[\u00b7\u2022]/.test(el.textContent ?? ''), 'no middle dot or bullet separators');
      for (const b of el.querySelectorAll<HTMLElement>('button')) {
        assert.ok(b.dataset.tooltip, `button "${b.textContent?.trim() || b.dataset.action}" carries data-tooltip`);
      }

      const pills = Array.from(el.querySelectorAll<HTMLElement>('[data-filter]')).map((b) => b.dataset.filter);
      assert.deepEqual(pills, ['all', 'yt', 'hdf5', 'fits', 'table']);
      assert.equal(el.querySelectorAll('.ldb-entry-row').length, SAMPLE_ENTRIES.length);
      assert.deepEqual(
        Array.from(el.querySelectorAll('.ldb-root-pill')).map((b) => b.textContent),
        ['Scratch (researcher)', 'Home (researcher)'],
      );
      const launchBtns = () => Array.from(el.querySelectorAll<HTMLButtonElement>('[data-launch]'));
      assert.ok(launchBtns().every((b) => b.disabled) || launchBtns().length === 0, 'no launch before a selection');

      el.querySelector<HTMLElement>('[data-filter="fits"]')!.click();
      await wait();
      const shown = Array.from(el.querySelectorAll('.ldb-entry-name')).map((n) => n.textContent);
      assert.ok(shown.includes('cos_qso_x1d.fits'), 'fits filter keeps fits files');
      assert.ok(!shown.some((n) => /hdf5|\.h5|\.csv|\.dat/.test(n ?? '')), 'fits filter hides other formats');
      el.querySelector<HTMLElement>('[data-filter="all"]')!.click();
      await wait();

      el.querySelector<HTMLElement>('[data-entry-path="/scratch/researcher/sim/DD0010"]')!.click();
      await wait();
      assert.deepEqual(
        launchBtns().map((b) => [b.dataset.launch, b.disabled]),
        [['yt', false], ['spectroscopy', false], ['dynamics', false], ['sed', false]],
        'all four workbench targets enabled for the selection, recommended yt first',
      );
      launchBtns().find((b) => b.dataset.launch === 'yt')!.click();
      assert.deepEqual(launched, ['yt:/scratch/researcher/sim/DD0010'], 'selected path handed to the workbench');
      assert.equal(modal.isOpen(), false, 'modal closes after the hand-off');
      modal.destroy();
    });
  });

  it('exposes the browser from the Labs Hub and every target workbench accepts a path', () => {
    const hub = LABS_HUB_CATALOG.find((e) => e.id === 'local-data-browser');
    assert.ok(hub, 'registered in the Labs Hub catalog');
    assert.equal(hub.actionKey, 'onOpenLocalDataBrowser');
    for (const C of [YtWorkbenchModal, UpstreamSpecPipelineModal, UpstreamDynamicsWorkbenchModal, UpstreamSedWorkbenchModal]) {
      assert.equal(typeof (C.prototype as unknown as { openWithPath?: unknown }).openWithPath, 'function', `${C.name}.openWithPath(path)`);
    }
    // main.ts wiring and the CommandPalette action key are not observable without booting the app shell.
    assert.ok(src('components/CommandPalette.ts').includes('onOpenLocalDataBrowser'), 'Command Palette action');
    assert.ok(src('main.ts').includes("createLazyModal(\n    'localDataBrowser'"), 'lazy modal registered in main.ts');
    assert.ok(src('main.ts').includes('openWithPath(path)'), 'main.ts hands the selected path to workbenches');
    // Source-level: states the mounted test does not reach (errors, empty folder) must also stay clean.
    const modalSrc = src('components/LocalDataBrowserModal.ts');
    assert.equal(modalSrc.includes('\u00b7') || modalSrc.includes('\u2022'), false, 'no separators in source');
    assert.equal(/\stitle=/.test(modalSrc), false, 'no native title in source');
  });
});
