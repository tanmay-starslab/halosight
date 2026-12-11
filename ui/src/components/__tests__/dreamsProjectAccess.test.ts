import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { mountDocsSite } from '../../test/docsSite';
import { DreamsProjectTab } from '../DreamsProjectTab';
import { Hdf5Modal } from '../Hdf5Modal';
import {
  DREAMS_DATA_ACCESS_URL,
  DREAMS_DM_MODELS,
  DREAMS_MASS_VARIED_ARXIV_URL,
  DREAMS_MASS_VARIED_CITATION,
  DREAMS_SIMULATION_CODES,
  DREAMS_SUITES,
  buildOfflineGlobusPlan,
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

  it('mounted DREAMS tab: official links, importer notes, tooltips, copy failure reported, no title= or separators', async () => {
    await withDom(async () => {
      const tab = new DreamsProjectTab();
      document.body.appendChild(tab.el);
      const docs = tab.el.querySelector<HTMLAnchorElement>('[data-slot="dreams-docs-link"]')!;
      const arxiv = tab.el.querySelector<HTMLAnchorElement>('[data-slot="dreams-arxiv-link"]')!;
      assert.equal(docs.getAttribute('href'), DREAMS_DATA_ACCESS_URL);
      assert.equal(arxiv.getAttribute('href'), DREAMS_MASS_VARIED_ARXIV_URL);
      for (const a of [docs, arxiv]) {
        assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
        assert.ok(a.dataset.tip, 'external link carries a tooltip hint');
      }
      const note = tab.el.querySelector('[data-slot="dreams-info-popover"]')!.textContent ?? '';
      for (const s of ['snap_*.hdf5', 'fof_subhalo_tab_*.hdf5', 'RAMSES', 'hosts no DREAMS data']) {
        assert.ok(note.includes(s), `importer note mentions ${s}`);
      }
      assert.ok(!/copy-ready/i.test(tab.el.textContent ?? ''), 'no copy-ready claim');
      // Source-level: strings only shown in states this test does not reach (errors, notices, success toasts).
      const tabSrc = readRepoFile('ui/src/components/DreamsProjectTab.ts');
      const libSrc = readRepoFile('ui/src/lib/dreamsProject.ts');
      assert.ok(!tabSrc.includes('Copied sanitized'), 'no stale copy text');
      assert.ok(!/copy-ready/i.test(tabSrc + libSrc), 'no copy-ready claim in source');
      assert.ok(!/\btitle=/.test(tabSrc), 'no raw title= in DreamsProjectTab.ts');
      for (const s of [tabSrc, libSrc]) assert.ok(!s.includes('\u00b7') && !s.includes('\u2022'), 'no separators in DREAMS source');
      assert.equal(tab.el.querySelectorAll('[title]').length, 0, 'no native title tooltips');
      assert.ok(!/[\u00b7\u2022]/.test(tab.el.textContent ?? ''), 'no dot separators');
      for (const b of tab.el.querySelectorAll<HTMLElement>('button')) {
        if (b.dataset.action !== 'dreams-info') assert.ok(b.dataset.tip, `button ${b.dataset.action} has a tooltip`);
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

  it('mounted Hdf5Modal exposes the DREAMS tab and panel', async () => {
    await withDom(async () => {
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);
      const tabBtn = modal.el.querySelector<HTMLElement>('[data-sim-tab="dreams"]')!;
      assert.ok(tabBtn, 'DREAMS tab button');
      assert.equal(tabBtn.textContent?.trim(), 'DREAMS');
      assert.equal(tabBtn.getAttribute('role'), 'tab');
      assert.equal(modal.el.querySelector('[data-slot="dreams-tab-host"]'), null, 'host replaced by the tab');
      const panel = modal.el.querySelector<HTMLElement>('[data-sim-pane="dreams"]')!;
      assert.equal(panel.getAttribute('role'), 'tabpanel');
      assert.equal(panel.getAttribute('aria-labelledby'), tabBtn.id);
      assert.equal(panel.hidden, true, 'hidden until selected');
      modal.open();
      tabBtn.click();
      assert.equal(panel.hidden, false, 'selecting DREAMS shows the panel');
      assert.equal(tabBtn.getAttribute('aria-selected'), 'true');
      modal.close({ silent: true });
      await new Promise((r) => setTimeout(r, 100));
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
      for (const s of ['Garcia, Torrey et al. 2026', 'h-peak/k-peak', 'Atomic DM', 'globus transfer', 'datasets are private', 'hosts no DREAMS data', 'snap_*.hdf5', 'fof_subhalo_tab_*.hdf5', 'RAMSES']) {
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
