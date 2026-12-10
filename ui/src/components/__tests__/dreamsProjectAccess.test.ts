import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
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

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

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
    const src = readRepoFile('ui/src/lib/dreamsProject.ts');
    for (const bad of ['/DREAMS/', 'DREAMS_GLOBUS_ENDPOINT_ID', 'YOUR_LOCAL_GLOBUS_ENDPOINT_ID']) {
      assert.ok(!src.includes(bad), `no invented ${bad}`);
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

  it('wires DREAMS Project (Globus) tab in Hdf5Modal with official links, importer notes, and zero raw title= attributes', () => {
    const hdf5Src = readRepoFile('ui/src/components/Hdf5Modal.ts');
    const tabSrc = readRepoFile('ui/src/components/DreamsProjectTab.ts');
    const libSrc = readRepoFile('ui/src/lib/dreamsProject.ts');

    assert.ok(hdf5Src.includes("import { DreamsProjectTab } from './DreamsProjectTab';"));
    assert.ok(hdf5Src.includes('data-sim-tab="dreams"'));
    assert.ok(hdf5Src.includes('<span>DREAMS</span>'));
    assert.ok(hdf5Src.includes('data-slot="dreams-tab-host"'));

    // Verify official links and compatibility note in DreamsProjectTab
    assert.ok(tabSrc.includes('DREAMS_DATA_ACCESS_URL'));
    assert.ok(tabSrc.includes('DREAMS_MASS_VARIED_ARXIV_URL'));
    assert.ok(tabSrc.includes('snap_*.hdf5'));
    assert.ok(tabSrc.includes('fof_subhalo_tab_*.hdf5'));
    assert.ok(tabSrc.includes('RAMSES'));
    assert.ok(!tabSrc.includes('Copied sanitized'), 'no stale copy text');
    assert.ok(tabSrc.includes('Copy failed'), 'clipboard failure is reported');
    assert.ok(!/copy-ready/i.test(tabSrc + libSrc), 'no copy-ready claim');

    // Zero raw HTML title= attributes and zero middle dots/bullets in DREAMS files
    assert.ok(!/\btitle=/.test(tabSrc), 'DreamsProjectTab.ts must not contain raw HTML title= attributes');
    assert.ok(!tabSrc.includes('\u00b7'), 'DreamsProjectTab.ts must not contain U+00B7 middle dot');
    assert.ok(!tabSrc.includes('\u2022'), 'DreamsProjectTab.ts must not contain U+2022 bullet');
    assert.ok(!libSrc.includes('\u00b7'), 'dreamsProject.ts must not contain U+00B7 middle dot');
    assert.ok(!libSrc.includes('\u2022'), 'dreamsProject.ts must not contain U+2022 bullet');
  });

  it('documents The DREAMS Project & Globus Data Access in docs-site/ with 100% zero-CDN offline invariant', () => {
    const html = readRepoFile('docs-site/index.html');

    assert.ok(html.includes('href="#dreams-project"'), 'Sidebar TOC must link to #dreams-project');
    assert.ok(html.includes('id="dreams-project"'), 'docs-site/index.html must contain #dreams-project section');
    assert.ok(
      html.includes('https://dreams-project.readthedocs.io/en/latest/data_access.html'),
      'docs-site must link to official DREAMS ReadTheDocs data access page',
    );
    assert.ok(
      html.includes('https://arxiv.org/abs/2612.02576'),
      'docs-site must link to Garcia, Torrey et al. 2026 arXiv:2612.02576',
    );
    assert.ok(html.includes('Garcia, Torrey et al. 2026'), 'docs-site must cite Garcia, Torrey et al. 2026');
    assert.ok(html.includes('h-peak/k-peak') && html.includes('Atomic DM'));
    assert.ok(html.includes('globus transfer'), 'docs-site must include Globus transfer CLI snippet');
    assert.ok(html.includes('datasets are private') && html.includes('hosts no DREAMS data'));
    assert.ok(!html.includes('/DREAMS/') && !html.includes('DREAMS_GLOBUS_ENDPOINT_ID'));
    assert.ok(html.includes('snap_*.hdf5') && html.includes('fof_subhalo_tab_*.hdf5'));
    assert.ok(html.includes('RAMSES'));

    // Zero-CDN, zero raw title=, zero middle dot/bullet
    assert.ok(!/\btitle=/.test(html), 'docs-site/index.html must not contain raw HTML title= attributes');
    assert.ok(!html.includes('\u00b7'), 'docs-site/index.html must not contain U+00B7');
    assert.ok(!html.includes('\u2022'), 'docs-site/index.html must not contain U+2022');
    for (const cdn of ['cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com']) {
      assert.ok(!html.includes(cdn), `docs-site/index.html must not reference CDN ${cdn}`);
    }
  });
});
