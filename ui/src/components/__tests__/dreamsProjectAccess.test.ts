import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import { mountDocsSite } from '../../test/docsSite';
import { CommandPalette } from '../CommandPalette';
import { DreamsProjectTab } from '../DreamsProjectTab';
import { Hdf5Modal } from '../Hdf5Modal';
import { ScaleRail } from '../ScaleRail';
import { TopHeader } from '../TopHeader';
import {
  DREAMS_DATA_ACCESS_URL,
  DREAMS_DM_MODELS,
  DREAMS_MASS_VARIED_ARXIV_URL,
  DREAMS_MASS_VARIED_CITATION,
  DREAMS_SIMULATION_CODES,
  DREAMS_SUITES,
  buildOfflineGlobusPlan,
  normalizeCode,
  normalizeDmModel,
  normalizeSuite,
  requestDreamsGlobusPlan,
  sanitizeLocalDestinationPath,
} from '../../lib/dreamsProject';

const readRepoFile = (rel: string): string => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

describe('Wave 107B: The DREAMS Project UI, Globus Command Builder & /docs Integration', () => {
  it('exposes complete DREAMS DM models, simulation codes, suites, and Mass-Varied Suite (arXiv:2612.02576) metadata', () => {
    const dmLabels = DREAMS_DM_MODELS.map((m) => m.label);
    assert.deepEqual(dmLabels, ['CDM', 'WDM', 'h-peak/k-peak', 'ETHOS', 'Atomic DM']);

    const codeLabels = DREAMS_SIMULATION_CODES.map((c) => c.label);
    assert.deepEqual(codeLabels, ['IllustrisTNG/Arepo', 'RAMSES', 'N-body']);

    const suiteLabels = DREAMS_SUITES.map((s) => s.label);
    assert.deepEqual(suiteLabels, ['MW Zoom-in', 'Dwarf Zoom-in', 'Mass-Varied', 'CosmoBox']);

    const massVaried = DREAMS_SUITES.find((s) => s.id === 'mass_varied');
    assert.ok(massVaried, 'Mass-Varied suite must be present');
    assert.equal(massVaried.reference, DREAMS_MASS_VARIED_CITATION);
    assert.ok(massVaried.reference?.includes('Garcia, Torrey et al. 2026'));
    assert.ok(massVaried.reference?.includes('arXiv:2612.02576'));
    assert.equal(massVaried.referenceUrl, 'https://arxiv.org/abs/2612.02576');
    assert.equal(
      DREAMS_DATA_ACCESS_URL,
      'https://dreams-project.readthedocs.io/en/latest/data_access.html',
    );
    assert.equal(DREAMS_MASS_VARIED_ARXIV_URL, 'https://arxiv.org/abs/2612.02576');
  });

  it('sanitizes the local folder against shell injection, quotes, control chars, and traversal', () => {
    const hostilePayloads = [
      '/data/dreams; rm -rf /',
      '/data/$(whoami)/dreams',
      '/data/`id`/dreams',
      '/data/dreams | cat /etc/passwd',
      "/dreams/'$(touch /tmp/pwn)'",
      '/data/../../etc/passwd',
      '/scratch/dreams\nrm -rf /',
    ];
    for (const payload of hostilePayloads) {
      const res = sanitizeLocalDestinationPath(payload);
      assert.ok(res.sanitized.startsWith('/'), `absolute for ${payload}`);
      assert.ok(!/[^A-Za-z0-9._/-]/.test(res.sanitized), `safe alphabet for ${payload}: ${res.sanitized}`);
      assert.ok(!res.sanitized.includes('..'));
      assert.ok(res.warnings.length > 0, `warning for ${payload}`);
    }
    assert.equal(sanitizeLocalDestinationPath('/scratch/astro/dreams_cdm').sanitized, '/scratch/astro/dreams_cdm/');
    assert.equal(sanitizeLocalDestinationPath('').sanitized, '');
    assert.equal(sanitizeLocalDestinationPath('relative/dir').sanitized, '', 'relative paths are refused');
    assert.equal(sanitizeLocalDestinationPath('~/x').sanitized, '', 'tilde is refused (server rejects it)');
  });

  it('prints a command only from user-supplied ids and paths, never invented ones', () => {
    const base = {
      dm_model: 'ethos' as const,
      suite: 'dwarf_zoom' as const,
      code: 'ramses' as const,
      local_destination: '/scratch/me/dreams',
      source_endpoint: '',
      source_path: '',
      local_endpoint: '',
    };
    const empty = buildOfflineGlobusPlan(base);
    assert.equal(empty.globus_command, '');
    assert.deepEqual(empty.missing, ['Collection endpoint ID', 'Collection path', 'Your endpoint ID']);

    const full = buildOfflineGlobusPlan({
      ...base,
      source_endpoint: 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb',
      source_path: '/from/the/docs/',
      local_endpoint: 'cccccccc-1111-2222-3333-dddddddddddd',
    });
    assert.equal(
      full.globus_command,
      'globus transfer aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb:/from/the/docs/ cccccccc-1111-2222-3333-dddddddddddd:/scratch/me/dreams/ --recursive --label "HaloSight DREAMS"',
    );
    const injected = buildOfflineGlobusPlan({ ...base, source_endpoint: 'a; rm -rf /', source_path: '/x', local_endpoint: 'cccccccc-1111' });
    assert.equal(injected.globus_command, '');
    // Nothing in the printed command or the offline plan may be an invented endpoint or path.
    const shown = JSON.stringify([empty, full, injected]) + readRepoFile('ui/src/lib/dreamsProject.ts');
    for (const bad of ['/DREAMS/', 'DREAMS_GLOBUS_ENDPOINT_ID', 'YOUR_LOCAL_GLOBUS_ENDPOINT_ID']) {
      assert.ok(!shown.includes(bad), `no invented ${bad}`);
    }
  });

  it('calls POST /api/dreams/globus-plan with the backend contract and reports failures instead of hiding them', async () => {
    const req = {
      dm_model: 'hpeak_kpeak' as const,
      suite: 'mass_varied' as const,
      code: 'illustristng_arepo' as const,
      local_destination: '/scratch/me/dreams',
      source_endpoint: 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb',
      source_path: '/from/the/docs/',
      local_endpoint: 'cccccccc-1111-2222-3333-dddddddddddd',
    };
    let url = '';
    let method = '';
    let body: Record<string, string> = {};
    const ok = (async (input: RequestInfo | URL, init?: RequestInit) => {
      url = String(input);
      method = init?.method ?? 'GET';
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          local_path: '/scratch/me/dreams/',
          expected_files: ['snap_090.hdf5'],
          commands: { login: 'globus login', list: 'x', transfer: 'globus transfer <DREAMS_COLLECTION_ID>:/MassVaried_zooms/h-peak_k-peak/box_0/ ...' },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const plan = await requestDreamsGlobusPlan(req, ok);
    assert.ok(url.endsWith('/api/dreams/globus-plan'));
    assert.equal(method, 'POST');
    assert.deepEqual(body, {
      sim_type: 'MassVaried_ZoomIn',
      dm_model: 'h-peak/k-peak',
      code: 'IllustrisTNG (Arepo)',
      local_path: '/scratch/me/dreams/',
      local_endpoint_id: 'cccccccc-1111-2222-3333-dddddddddddd',
    });
    assert.equal(plan.source, 'api');
    assert.deepEqual(plan.expected_files, ['snap_090.hdf5']);
    assert.ok(!plan.globus_command.includes('<DREAMS_COLLECTION_ID>'), 'server path template is not shown');
    assert.ok(plan.globus_command.includes(':/from/the/docs/'));

    const down = await requestDreamsGlobusPlan(req, (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch);
    assert.equal(down.source, 'offline');
    assert.match(down.notice ?? '', /not reachable/);

    const rejected = await requestDreamsGlobusPlan(req, (async () =>
      new Response(JSON.stringify({ error: 'local_path contains disallowed characters' }), { status: 400 })) as typeof fetch);
    assert.equal(rejected.source, 'offline');
    assert.match(rejected.notice ?? '', /disallowed characters/);

    const wrongShape = await requestDreamsGlobusPlan(req, (async () => new Response('{}', { status: 200 })) as typeof fetch);
    assert.equal(wrongShape.source, 'offline');
    assert.ok(wrongShape.notice);
  });

  it('handles null/missing metadata, blocks dash-prefixed traversal and bad remote paths, and never leaks tokens or fake public URLs', async () => {
    // Normalizers handle null/undefined/unknown/non-string values safely
    assert.equal(normalizeDmModel(null as unknown as string), 'cdm');
    assert.equal(normalizeDmModel('unknown'), 'cdm');
    assert.equal(normalizeSuite(undefined as unknown as string), 'mass_varied');
    assert.equal(normalizeCode(undefined, 'dwarf_zoom'), 'illustristng_arepo');
    assert.equal(normalizeCode({} as unknown as string, 'mass_varied'), 'illustristng_arepo');

    // Non-string, root-only, dash-prefixed traversal, and >256-char destination paths
    assert.deepEqual(sanitizeLocalDestinationPath(null as unknown as string), {
      sanitized: '',
      modified: false,
      warnings: [],
    });
    assert.equal(sanitizeLocalDestinationPath(123 as unknown as string).sanitized, '');
    assert.equal(sanitizeLocalDestinationPath('/').sanitized, '');
    const dashTraversal = sanitizeLocalDestinationPath('/data/-../etc');
    assert.equal(dashTraversal.sanitized, '/data/etc/');
    assert.ok(dashTraversal.warnings.length > 0);
    const dashSeg = sanitizeLocalDestinationPath('/-rf/dreams');
    assert.equal(dashSeg.sanitized, '/rf/dreams/');
    assert.ok(dashSeg.warnings.some((w) => /leading dashes/i.test(w)));
    const tooLong = sanitizeLocalDestinationPath(`/scratch/${'a'.repeat(260)}`);
    assert.equal(tooLong.sanitized, '');
    assert.ok(tooLong.warnings.some((w) => /256/.test(w)));
    // Repeated sanitization does not suffer from stateful /g regex lastIndex bugs
    assert.equal(sanitizeLocalDestinationPath('/a b/c').sanitized, '/a_b/c/');
    assert.equal(sanitizeLocalDestinationPath('/x y/z').sanitized, '/x_y/z/');

    // Null/missing request metadata and unsafe remote paths/URLs
    const nullPlan = buildOfflineGlobusPlan(null as unknown as Parameters<typeof buildOfflineGlobusPlan>[0]);
    assert.equal(nullPlan.source, 'offline');
    assert.equal(nullPlan.globus_command, '');
    assert.equal(nullPlan.data_access_url, DREAMS_DATA_ACCESS_URL);
    assert.equal(nullPlan.missing.length, 4);

    for (const badRemote of [
      'https://public.example/dreams/?token=abc',
      '/',
      '/a/../b/',
      '/a/./b/',
      '/--delete/dreams/',
      `/${'x'.repeat(520)}`,
    ]) {
      const p = buildOfflineGlobusPlan({
        dm_model: 'cdm',
        suite: 'mass_varied',
        code: 'illustristng_arepo',
        local_destination: '/scratch/me/dreams',
        source_endpoint: 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb',
        source_path: badRemote,
        local_endpoint: 'cccccccc-1111-2222-3333-dddddddddddd',
      });
      assert.equal(p.globus_command, '', `bad remote path refused: ${badRemote}`);
      assert.ok(p.missing.includes('Collection path'));
    }

    const req = {
      dm_model: 'cdm' as const,
      suite: 'mass_varied' as const,
      code: 'illustristng_arepo' as const,
      local_destination: '/scratch/me/dreams',
      source_endpoint: 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb',
      source_path: '/from/the/docs/',
      local_endpoint: 'cccccccc-1111-2222-3333-dddddddddddd',
    };

    // Server error containing tokens/control chars (including underscore-prefixed keys & quoted values) is redacted
    const secretErr = await requestDreamsGlobusPlan(req, (async () =>
      new Response(
        JSON.stringify({
          error:
            'auth failed\nBearer supersecret.jwt.value hf_1234567890abcdef token=tokval999 client_secret=supersecret123 globus_token=gtok999 my_password=pwsecret x_api_key="spaced secret" oauth_access_token=\'single quoted\' api_key="a b"',
        }),
        { status: 401 },
      )) as typeof fetch);
    assert.equal(secretErr.source, 'offline');
    for (const leaked of [
      'supersecret.jwt.value',
      'hf_1234567890abcdef',
      'tokval999',
      'supersecret123',
      'gtok999',
      'pwsecret',
      'spaced',
      'secret"',
      'single',
      "quoted'",
      'a b',
      'b"',
    ]) {
      assert.ok(!secretErr.notice?.includes(leaked), `must redact ${leaked}: ${secretErr.notice}`);
    }
    assert.ok(secretErr.notice?.includes('[redacted]'));

    // Server echoing a different valid local_path keeps local_destination and globus_command aligned
    const redirected = await requestDreamsGlobusPlan(req, (async () =>
      new Response(
        JSON.stringify({
          local_path: '/other/dir/',
          expected_files: ['snap_090.hdf5'],
          commands: { transfer: 'globus transfer ...' },
        }),
        { status: 200 },
      )) as typeof fetch);
    assert.equal(redirected.source, 'api');
    assert.equal(redirected.local_destination, '/other/dir/');
    assert.ok(redirected.globus_command.includes('cccccccc-1111-2222-3333-dddddddddddd:/other/dir/'));
    assert.ok(!redirected.globus_command.includes('/scratch/me/dreams/'));

    // Non-object 200 JSON, undefined fetch response, and unsafe echoed local_path
    const arrReply = await requestDreamsGlobusPlan(req, (async () => new Response('[]', { status: 200 })) as typeof fetch);
    assert.equal(arrReply.source, 'offline');
    assert.ok(arrReply.notice);

    const undefRes = await requestDreamsGlobusPlan(req, (async () => undefined as unknown as Response) as typeof fetch);
    assert.equal(undefRes.source, 'offline');
    assert.ok(undefRes.notice);

    const badEcho = await requestDreamsGlobusPlan(req, (async () =>
      new Response(
        JSON.stringify({
          local_path: 'relative/escape',
          data_access_url: 'https://evil.example/public',
          expected_files: ['snap_090.hdf5', 'bad\nfile', '', 42],
          commands: { transfer: 'globus transfer ...' },
        }),
        { status: 200 },
      )) as typeof fetch);
    assert.equal(badEcho.source, 'offline');
    assert.equal(badEcho.data_access_url, DREAMS_DATA_ACCESS_URL);
    assert.match(badEcho.notice ?? '', /invalid local folder/i);

    const filteredFiles = await requestDreamsGlobusPlan(req, (async () =>
      new Response(
        JSON.stringify({
          local_path: '/scratch/me/dreams/',
          data_access_url: 'https://evil.example/public',
          expected_files: ['snap_090.hdf5', 'bad\nfile', '   ', 42],
          commands: { transfer: 'globus transfer fake:/public/' },
        }),
        { status: 200 },
      )) as typeof fetch);
    assert.equal(filteredFiles.source, 'api');
    assert.equal(filteredFiles.data_access_url, DREAMS_DATA_ACCESS_URL);
    assert.deepEqual(filteredFiles.expected_files, ['snap_090.hdf5']);
    assert.ok(!filteredFiles.globus_command.includes('fake:/public/'));
  });

  it('mounted DREAMS tab: official links, private access notice, Open Local DREAMS Folder, tooltips, copy failure reported, no title= or separators', async () => {
    await withDom(async () => {
      const browsedPaths: Array<string | undefined> = [];
      const tab = new DreamsProjectTab({
        onBrowseLocalFiles: (localPath) => browsedPaths.push(localPath),
      });
      document.body.appendChild(tab.el);
      const docs = tab.el.querySelector<HTMLAnchorElement>('[data-slot="dreams-docs-link"]')!;
      const arxiv = tab.el.querySelector<HTMLAnchorElement>('[data-slot="dreams-arxiv-link"]')!;
      assert.equal(docs.getAttribute('href'), DREAMS_DATA_ACCESS_URL);
      assert.equal(arxiv.getAttribute('href'), DREAMS_MASS_VARIED_ARXIV_URL);
      for (const a of [docs, arxiv]) {
        assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
        assert.ok(a.dataset.tooltip, 'external link carries a data-tooltip hint');
        assert.equal(a.hasAttribute('data-tip'), false, 'external link avoids legacy data-tip');
      }
      const accessNotice = tab.el.querySelector<HTMLElement>('[data-slot="dreams-access-notice"]')!;
      assert.ok(accessNotice, 'visible private access notice must render');
      assert.equal(
        accessNotice.textContent?.trim(),
        'Snapshots need per-user Globus access. HaloSight hosts derived products of 12 galaxies in the CGM tab, not the snapshots.',
      );

      const openLocalFolderBtn = tab.el.querySelector<HTMLButtonElement>(
        '[data-action="dreams-open-local-folder"]',
      )!;
      assert.ok(openLocalFolderBtn, 'Open Local DREAMS Folder button must render');
      assert.equal(openLocalFolderBtn.disabled, false, 'Open Local DREAMS Folder is enabled immediately');
      assert.equal(openLocalFolderBtn.textContent?.trim(), 'Open Local DREAMS Folder');
      assert.equal(
        openLocalFolderBtn.classList.contains('primary-btn'),
        false,
        'Open Local DREAMS Folder must not compete as a second primary CTA',
      );
      assert.equal(
        tab.el.querySelectorAll('.primary-btn').length,
        1,
        'DreamsProjectTab must have only one primary CTA (Check)',
      );
      for (const supported of ['snap_*.hdf5', '.cgs1', 'RAMSES']) {
        assert.ok(
          (tab.el.textContent ?? '').includes(supported),
          `DREAMS tab mentions supported local format ${supported}`,
        );
      }
      for (const bad of ['Option B', 'volume.cgspack', 'splats.cgssplt', 'spectra_bundle.tar.zst', 'galaxy.json']) {
        assert.ok(!(tab.el.textContent ?? '').includes(bad), `DREAMS tab must not advertise ${bad}`);
      }
      openLocalFolderBtn.click();
      assert.deepEqual(browsedPaths, [undefined], 'clicking Open Local DREAMS Folder triggers local file browsing');

      const note = tab.el.querySelector('[data-slot="dreams-info-popover"]')!.textContent ?? '';
      for (const s of ['snap_*.hdf5', 'fof_subhalo_tab_*.hdf5', 'RAMSES', 'hosts no DREAMS snapshots']) {
        assert.ok(note.includes(s), `importer note mentions ${s}`);
      }
      assert.ok(!/copy-ready/i.test(tab.el.textContent ?? ''), 'no copy-ready claim');
      // Source-level: strings only shown in states this test does not reach (errors, notices, success toasts).
      const tabSrc = readRepoFile('ui/src/components/DreamsProjectTab.ts');
      const libSrc = readRepoFile('ui/src/lib/dreamsProject.ts');
      assert.ok(!tabSrc.includes('Copied sanitized'), 'no stale copy text');
      assert.ok(!/copy-ready/i.test(tabSrc + libSrc), 'no copy-ready claim in source');
      assert.ok(!/option\s*b/i.test(tabSrc + libSrc), 'no internal Option B jargon in DREAMS source');
      assert.ok(!/\btitle=/.test(tabSrc), 'no raw title= in DreamsProjectTab.ts');
      assert.ok(!/\bdata-tip=/.test(tabSrc), 'DreamsProjectTab.ts uses data-tooltip only');
      for (const s of [tabSrc, libSrc]) assert.ok(!s.includes('\u00b7') && !s.includes('\u2022'), 'no separators in DREAMS source');
      assert.equal(tab.el.querySelectorAll('[title]').length, 0, 'no native title tooltips');
      assert.ok(!/[\u00b7\u2022]/.test(tab.el.textContent ?? ''), 'no dot separators');
      for (const b of tab.el.querySelectorAll<HTMLElement>('button')) {
        if (b.dataset.action !== 'dreams-info') {
          assert.ok(b.dataset.tooltip, `button ${b.dataset.action} has a data-tooltip`);
        }
      }

      // Fill all ids so a command exists, then make the clipboard fail: the failure is shown.
      const set = (slot: string, v: string) => {
        const el = tab.el.querySelector<HTMLInputElement>(`[data-slot="${slot}"]`)!;
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set('dreams-src-ep', 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb');
      set('dreams-src-path', '/from/the/docs/');
      set('dreams-dst-ep', 'cccccccc-1111-2222-3333-dddddddddddd');
      set('dreams-dest-input', '/scratch/me/dreams');
      openLocalFolderBtn.click();
      assert.deepEqual(browsedPaths, [undefined, '/scratch/me/dreams/']);

      const copy = tab.el.querySelector<HTMLButtonElement>('[data-action="dreams-copy-cmd"]')!;
      assert.equal(copy.disabled, false, 'copy enabled once a command exists');
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
      copy.click();
      await new Promise((r) => setTimeout(r, 10));
      const fb = tab.el.querySelector('[data-slot="dreams-feedback"]')!;
      assert.match(fb.textContent ?? '', /Copy failed/);
      assert.ok(fb.classList.contains('is-error'));
    });
  });

  it('mounted Hdf5Modal exposes the DREAMS tab and switches straight to Local Files via Open Local DREAMS Folder', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);
      try {
        const tabBtn = modal.el.querySelector<HTMLElement>('[data-sim-tab="dreams"]')!;
        const localTabBtn = modal.el.querySelector<HTMLElement>('[data-sim-tab="local"]')!;
        assert.ok(tabBtn, 'DREAMS tab button');
        assert.equal(tabBtn.textContent?.trim(), 'DREAMS');
        assert.equal(tabBtn.getAttribute('role'), 'tab');
        assert.equal(modal.el.querySelector('[data-slot="dreams-tab-host"]'), null, 'host replaced by the tab');
        const panel = modal.el.querySelector<HTMLElement>('[data-sim-pane="dreams"]')!;
        const localPanel = modal.el.querySelector<HTMLElement>('[data-sim-panel="local"]')!;
        assert.equal(panel.getAttribute('role'), 'tabpanel');
        assert.equal(panel.getAttribute('aria-labelledby'), tabBtn.id);
        assert.equal(panel.hidden, true, 'hidden until selected');

        modal.open('dreams');
        assert.equal(modal.isOpen(), true);
        assert.equal(panel.hidden, false, 'open("dreams") shows the DREAMS panel directly');
        assert.equal(localPanel.hidden, true);
        assert.equal(tabBtn.getAttribute('aria-selected'), 'true');

        // Stale pathInput.value must be cleared when browsing without a destination path.
        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!;
        pathInput.value = '/stale/previous/cutout.hdf5';

        const openLocalFolderBtn = panel.querySelector<HTMLButtonElement>(
          '[data-action="dreams-open-local-folder"]',
        )!;
        openLocalFolderBtn.click();
        assert.equal(panel.hidden, true, 'Open Local DREAMS Folder leaves the DREAMS panel');
        assert.equal(localPanel.hidden, false, 'Open Local DREAMS Folder opens Local Files immediately');
        assert.equal(localTabBtn.getAttribute('aria-selected'), 'true');
        assert.equal(pathInput.value, '', 'onBrowseLocalFiles(undefined) clears stale pathInput.value');
      } finally {
        modal.close({ silent: true });
        store.patch({ hdf5ModalOpen: false });
        await new Promise((r) => setTimeout(r, 100));
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('ScaleRail, TopHeader File menu, and CommandPalette open Hdf5Modal directly on the dreams tab', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);

      const openCalls: Array<string | undefined> = [];
      const openDreams = () => {
        openCalls.push('dreams');
        modal.open('dreams');
      };

      const rail = new ScaleRail({ onOpenDreams: openDreams });
      const header = new TopHeader({
        onRecenter: () => {},
        onExportCsv: () => {},
        onSavePng: () => {},
        onToggleHandsFree: () => {},
        onOpenDreams: openDreams,
      });
      const palette = new CommandPalette(() => {}, { onOpenDreams: openDreams });
      document.body.append(rail.el, header.el, palette.el);

      const assertModalOnDreams = () => {
        const dreamsTab = modal.el.querySelector<HTMLElement>('[data-sim-tab="dreams"]')!;
        const dreamsPane = modal.el.querySelector<HTMLElement>('[data-sim-pane="dreams"]')!;
        assert.equal(modal.isOpen(), true, 'Hdf5Modal must be open');
        assert.equal(dreamsTab.getAttribute('aria-selected'), 'true', 'dreams tab must be selected');
        assert.equal(dreamsPane.hidden, false, 'dreams pane must be visible');
      };

      try {
        // 1. ScaleRail entry point
        const railBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="open-dreams"]')!;
        assert.ok(railBtn, 'ScaleRail renders DREAMS Project entry');
        assert.equal(
          railBtn.dataset.tooltip,
          'Browse DREAMS suites (Globus access per user) or open local DREAMS snapshots',
        );
        assert.equal(railBtn.hasAttribute('title'), false, 'ScaleRail DREAMS entry has no native title=');
        assert.equal(railBtn.hasAttribute('data-tip'), false, 'ScaleRail DREAMS entry uses data-tooltip only');
        assert.equal(railBtn.textContent?.trim(), 'DREAMS Project');
        railBtn.click();
        assert.equal(openCalls.length, 1);
        assertModalOnDreams();
        modal.close({ silent: true });

        // 2. TopHeader File menu entry point right near Open Simulation
        const fileItems = Array.from(
          header.el.querySelectorAll<HTMLButtonElement>('.menu-dropdown[data-dropdown="file"] .menu-option'),
        );
        const openSimIdx = fileItems.findIndex((b) => b.dataset.cmd === 'open-hdf5');
        const dreamsMenuIdx = fileItems.findIndex((b) => b.dataset.cmd === 'open-dreams');
        assert.ok(openSimIdx >= 0 && dreamsMenuIdx === openSimIdx + 1, 'DREAMS Project sits right next to Open Simulation in File menu');
        const dreamsMenuBtn = fileItems[dreamsMenuIdx];
        assert.equal(dreamsMenuBtn.textContent?.trim(), 'DREAMS Project');
        assert.ok(dreamsMenuBtn.dataset.tooltip, 'TopHeader DREAMS Project menu item carries data-tooltip');
        assert.equal(dreamsMenuBtn.hasAttribute('title'), false, 'TopHeader DREAMS entry has no native title=');
        dreamsMenuBtn.click();
        assert.equal(openCalls.length, 2);
        assertModalOnDreams();
        modal.close({ silent: true });

        // 3. CommandPalette entry point
        store.patch({ paletteOpen: true });
        await new Promise((r) => setTimeout(r, 25));
        const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;
        input.value = 'Open DREAMS Project';
        input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        const row = Array.from(palette.el.querySelectorAll<HTMLButtonElement>('.palette-row')).find((r) =>
          (r.querySelector('.palette-row-title')?.textContent ?? '') === 'Open DREAMS Project',
        );
        assert.ok(row, 'CommandPalette lists "Open DREAMS Project"');
        row.click();
        assert.equal(openCalls.length, 3);
        assertModalOnDreams();
      } finally {
        store.patch({ paletteOpen: false, hdf5ModalOpen: false });
        modal.close({ silent: true });
        await new Promise((r) => setTimeout(r, 100));
        rail.destroy();
        header.destroy();
        palette.dispose();
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });

    // Residual source check: main.ts wires all three entry points to hdf5Modal.open('dreams').
    const mainSrc = readRepoFile('ui/src/main.ts');
    assert.equal(
      (mainSrc.match(/onOpenDreams:\s*\(\)\s*=>\s*\{\s*void hdf5Modal\.open\('dreams'\);\s*\}/g) ?? []).length,
      3,
      'main.ts must wire ScaleRail, TopHeader, and CommandPalette onOpenDreams to hdf5Modal.open("dreams")',
    );
  });

  it('ScaleRail, TopHeader, and CommandPalette fall back directly to the dreams tab when onOpenDreams is unset', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      const modal = new Hdf5Modal();
      const rail = new ScaleRail();
      const header = new TopHeader({
        onRecenter: () => {},
        onExportCsv: () => {},
        onSavePng: () => {},
        onToggleHandsFree: () => {},
      });
      const palette = new CommandPalette(() => {});
      document.body.append(modal.el, rail.el, header.el, palette.el);

      const assertDreamsOpen = () => {
        assert.equal(modal.isOpen(), true);
        assert.equal(store.get().hdf5ModalTab, 'dreams');
        assert.equal(modal.el.querySelector<HTMLElement>('[data-sim-pane="dreams"]')?.hidden, false);
        assert.equal(modal.el.querySelector<HTMLElement>('[data-sim-panel="local"]')?.hidden, true);
      };

      try {
        store.patch({ hdf5ModalOpen: false, hdf5ModalTab: 'local' });
        rail.el.querySelector<HTMLButtonElement>('[data-action="open-dreams"]')!.click();
        assertDreamsOpen();
        modal.close({ silent: true });
        store.patch({ hdf5ModalTab: 'local' });

        header.el.querySelector<HTMLButtonElement>('[data-cmd="open-dreams"]')!.click();
        assertDreamsOpen();
        modal.close({ silent: true });
        store.patch({ hdf5ModalTab: 'local' });

        store.patch({ paletteOpen: true });
        await new Promise((r) => setTimeout(r, 25));
        const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;
        input.value = 'Open DREAMS Project';
        input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        const row = Array.from(palette.el.querySelectorAll<HTMLButtonElement>('.palette-row')).find((r) =>
          (r.querySelector('.palette-row-title')?.textContent ?? '') === 'Open DREAMS Project',
        )!;
        assert.ok(row);
        row.click();
        assertDreamsOpen();
      } finally {
        store.patch({ paletteOpen: false, hdf5ModalOpen: false, hdf5ModalTab: 'local' });
        modal.close({ silent: true });
        await new Promise((r) => setTimeout(r, 100));
        rail.destroy();
        header.destroy();
        palette.dispose();
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('Hdf5Modal.open("dreams") queues only one focus rAF and Local Files recognizes RAMSES outputs and .cgs1 files', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      let rafCount = 0;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafCount += 1;
        return origRaf(cb);
      }) as typeof requestAnimationFrame;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/fs/list')) {
          return new Response(
            JSON.stringify({
              current_dir: '/scratch/dreams',
              parent_dir: '/scratch',
              entries: [
                {
                  name: 'output_00080',
                  path: '/scratch/dreams/output_00080',
                  is_dir: true,
                  size_bytes: 2048,
                  is_hdf5: false,
                  is_simulation: true,
                  is_snapshot_dir: true,
                  shard_count: 0,
                  format: 'ramses',
                },
                {
                  name: 'info_00080.txt',
                  path: '/scratch/dreams/output_00080/info_00080.txt',
                  is_dir: false,
                  size_bytes: 512,
                  is_hdf5: false,
                  is_simulation: true,
                  is_snapshot_dir: false,
                  shard_count: 1,
                  format: 'ramses',
                },
                {
                  name: 'halo.cgs1',
                  path: '/scratch/dreams/halo.cgs1',
                  is_dir: false,
                  size_bytes: 4096,
                  is_hdf5: false,
                  is_simulation: true,
                  is_snapshot_dir: false,
                  shard_count: 1,
                  format: 'cgs1',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);
      try {
        rafCount = 0;
        modal.open('dreams');
        assert.equal(rafCount, 1, 'open("dreams") must queue only a single focus rAF');

        await new Promise((r) => setTimeout(r, 30));
        const ramsesDirRow = modal.el.querySelector<HTMLElement>('[data-fs-path="/scratch/dreams/output_00080"]')!;
        const ramsesInfoRow = modal.el.querySelector<HTMLElement>('[data-fs-path="/scratch/dreams/output_00080/info_00080.txt"]')!;
        const cgs1Row = modal.el.querySelector<HTMLElement>('[data-fs-path="/scratch/dreams/halo.cgs1"]')!;
        assert.equal(ramsesDirRow.dataset.simLoadable, 'true');
        assert.equal(ramsesDirRow.querySelector('.hdf5-fs-kind-badge')?.textContent, 'RAMSES');
        assert.equal(ramsesDirRow.querySelector('[data-action="browse-snapdir"]')?.textContent, 'Files ›');
        assert.equal(ramsesInfoRow.dataset.simLoadable, 'true');
        assert.equal(ramsesInfoRow.querySelector('.hdf5-fs-kind-badge')?.textContent, 'RAMSES');
        assert.equal(cgs1Row.dataset.simLoadable, 'true');
        assert.equal(cgs1Row.querySelector('.hdf5-fs-kind-badge')?.textContent, 'CGS1');
      } finally {
        modal.close({ silent: true });
        store.patch({ hdf5ModalOpen: false, hdf5ModalTab: 'local' });
        await new Promise((r) => setTimeout(r, 100));
        modal.destroy();
        globalThis.requestAnimationFrame = origRaf;
        globalThis.fetch = origFetch;
      }
    });
  });

  it('docs-site documents DREAMS and Globus access, offline (mounted docs page)', () => {
    const d = mountDocsSite();
    try {
      const doc = d.doc;
      assert.ok(doc.querySelector('a[href="#dreams-project"]'), 'sidebar links to #dreams-project');
      const section = doc.getElementById('dreams-project');
      assert.ok(section, '#dreams-project section');
      const hrefs = Array.from(doc.querySelectorAll('a')).map((a) => a.getAttribute('href'));
      assert.ok(hrefs.includes(DREAMS_DATA_ACCESS_URL), 'links the ReadTheDocs data access page');
      assert.ok(hrefs.includes(DREAMS_MASS_VARIED_ARXIV_URL), 'links arXiv:2612.02576');
      const text = section.textContent ?? '';
      for (const s of ['Garcia, Torrey et al. 2026', 'h-peak/k-peak', 'Atomic DM', 'globus transfer', 'snapshots are not public', 'hosts no DREAMS snapshots', 'snap_*.hdf5', 'fof_subhalo_tab_*.hdf5', 'RAMSES']) {
        assert.ok(text.includes(s), `docs section mentions ${s}`);
      }
      assert.ok(!text.includes('/DREAMS/') && !text.includes('DREAMS_GLOBUS_ENDPOINT_ID'), 'no invented endpoints');
      assert.equal(doc.querySelectorAll('[title]').length, 0, 'no native title tooltips');
      assert.ok(!/[\u00b7\u2022]/.test(doc.body.textContent ?? ''), 'no dot separators');
      // Source-level: attributes, comments, <style> and error/notice strings are not in the mounted text.
      const html = readRepoFile('docs-site/index.html');
      assert.ok(!html.includes('\u00b7') && !html.includes('\u2022'), 'no separators anywhere in the page source');
      for (const cdn of ['cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com']) {
        assert.ok(!html.includes(cdn), `docs-site/index.html must not reference CDN ${cdn}`);
      }
      const external = Array.from(doc.querySelectorAll('script[src], link[href], img[src]'))
        .map((e) => e.getAttribute('src') ?? e.getAttribute('href') ?? '')
        .filter((u) => /^(https?:)?\/\//.test(u));
      assert.deepEqual(external, [], 'no CDN or remote assets');
    } finally {
      void d.close();
    }
  });
});
