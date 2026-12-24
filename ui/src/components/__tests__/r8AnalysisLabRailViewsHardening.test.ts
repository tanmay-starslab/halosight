import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CATALOG_OBJECTS, NATIVE_BENCHMARK_GALAXY } from '../../data/catalog';
import { labApi, type LabJobView, type LabManifest, type LabSession } from '../../lib/labClient';
import { activityStore, type ActivitySnapshot } from '../../state/activityStore';
import { RAIL_RECENT_KEY, RAIL_SECTIONS_KEY } from '../../state/railSections';
import { selectionStore } from '../../state/selection';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import type { CosmicObject, StudioState } from '../../types';
import { AnalysisView } from '../AnalysisView';
import { LabView } from '../LabView';
import { RailSections } from '../RailSections';

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function settle(ms = 25): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makeManifest(partial: Partial<LabManifest> = {}): LabManifest {
  return {
    id: 'test-lab',
    name: 'Test Lab',
    summary: 'Hardening test lab',
    upstream: {
      package: 'testpkg',
      import: 'testpkg',
      citation: 'Test',
      backend_id: 'test-backend',
    },
    inputs: [
      {
        id: 'dataset',
        kind: 'file',
        label: 'Dataset',
        required: false,
        extensions: ['.dat'],
        max_bytes: 1_000_000,
      },
    ],
    options: [
      {
        id: 'n_iter',
        label: 'Iterations',
        type: 'int',
        default: 10,
        min: 1,
        max: 100,
      },
    ],
    actions: [
      {
        id: 'run',
        label: 'Run',
        entry: 'adapter:run',
        timeout_s: 30,
        outputs: [],
      },
    ],
    ...partial,
  };
}

describe('R8 Track 6 — RailSections hardening', () => {
  it('cleans up click and keydown listeners on destroy() and stays idempotent', async () => {
    await withDom(async ({ window, document }) => {
      const prevObj = store.get().activeObject;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      const host = document.createElement('div');
      document.body.appendChild(host);
      let rs: RailSections | null = null;
      try {
        localStorage.clear();
        rs = new RailSections(host);
        const head = host.querySelector<HTMLButtonElement>('#rail-sec-h-recent')!;
        assert.equal(head.getAttribute('aria-expanded'), 'true');
        rs.destroy();
        rs.destroy();

        // Clicking after destroy() must not toggle DOM or persist state
        head.click();
        assert.equal(head.getAttribute('aria-expanded'), 'true');
        assert.equal(localStorage.getItem(RAIL_SECTIONS_KEY), null);

        // Arrow keys after destroy() must not move focus
        const actHead = host.querySelector<HTMLButtonElement>('#rail-sec-h-activity')!;
        head.focus();
        head.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, head);
        assert.notEqual(document.activeElement, actHead);

        // Remounting on same host must only respond once per click
        rs = new RailSections(host);
        const head2 = host.querySelector<HTMLButtonElement>('#rail-sec-h-recent')!;
        head2.click();
        assert.equal(head2.getAttribute('aria-expanded'), 'false');
        assert.equal(JSON.parse(localStorage.getItem(RAIL_SECTIONS_KEY)!).recent, false);
      } finally {
        rs?.destroy();
        store.selectObject(prevObj);
        globalThis.fetch = origFetch;
      }
    });
  });

  it('escapes live activity status when progressPct is null, clamps corrupt progress, and survives corrupt entries', async () => {
    await withDom(async ({ document }) => {
      const origGet = activityStore.get;
      const origPollNow = activityStore.pollNow;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;

      const xssStatus = '<img src=x onerror=alert(1)>';
      const fakeSnap = {
        ...origGet(),
        online: true,
        lastUpdatedMs: Date.now(),
        archiveDownloads: [
          null,
          {
            jobId: 'd1',
            filename: 'snap<script>1</script>.h5',
            sim: 'TNG',
            status: 'downloading',
            progressPct: 185,
            error: null,
          },
          {
            jobId: 'd2',
            filename: 'bad-pct.h5',
            sim: 'TNG',
            status: 'running',
            progressPct: Number.NaN,
            error: null,
          },
        ],
        agentTasks: [
          {
            id: 't1',
            title: 'Task <b>one</b>',
            status: 'queued',
            progress: Number.NaN,
          },
        ],
      } as unknown as ActivitySnapshot;

      (activityStore as unknown as { get: () => ActivitySnapshot }).get = () => fakeSnap;
      (activityStore as unknown as { pollNow: () => Promise<void> }).pollNow = async () => {};

      const host = document.createElement('div');
      document.body.appendChild(host);
      let rs: RailSections | null = null;
      try {
        // Also test direct XSS via status string when pct is null
        const xssSnap = {
          ...fakeSnap,
          archiveDownloads: [
            {
              jobId: 'd-xss',
              filename: 'a.h5',
              sim: 'TNG',
              status: 'running',
              progressPct: null,
              error: null,
            },
          ],
          agentTasks: [
            {
              id: 't-xss',
              title: 'Safe',
              status: xssStatus,
              progress: Number.NaN,
            },
          ],
        } as unknown as ActivitySnapshot;
        (activityStore as unknown as { get: () => ActivitySnapshot }).get = () => xssSnap;

        rs = new RailSections(host);
        assert.equal(host.querySelectorAll('img').length, 0, 'XSS status must never inject img elements');
        assert.equal(host.querySelectorAll('script').length, 0, 'XSS filename must never inject script elements');

        // Now switch to clamped percentage & corrupt entries
        (activityStore as unknown as { get: () => ActivitySnapshot }).get = () => fakeSnap;
        const bar = host.querySelector<HTMLElement>('#rail-sec-b-activity');
        assert.ok(bar);
        // Trigger re-render via store subscribe notification
        rs.destroy();
        rs = new RailSections(host);
        assert.equal(host.querySelectorAll('script').length, 0);
        assert.equal(host.querySelectorAll('b').length, 0);
        const pctBar = host.querySelector<HTMLElement>('[data-job="dd1"] .rail-bar > span');
        assert.equal(pctBar?.style.width, '100%');
        assert.ok((host.querySelector('[data-job="dd1"]')?.textContent ?? '').includes('100%'));
        assert.ok((host.querySelector('[data-job="dd2"]')?.textContent ?? '').includes('running'));
        assert.equal(host.querySelectorAll('[title]').length, 0);
        assert.doesNotMatch(host.textContent ?? '', /[\u00b7\u2022|]/);
      } finally {
        rs?.destroy();
        (activityStore as unknown as { get: typeof origGet }).get = origGet;
        (activityStore as unknown as { pollNow: typeof origPollNow }).pollNow = origPollNow;
        globalThis.fetch = origFetch;
      }
    });
  });

  it('guards null activeObject, unknown engineMode, corrupt localStorage, modified arrow keys, and collapsed focus', async () => {
    await withDom(async ({ window, document }) => {
      const prevState = store.get();
      const origGet = store.get.bind(store);
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;

      localStorage.setItem(RAIL_SECTIONS_KEY, '{corrupt json');
      localStorage.setItem(RAIL_RECENT_KEY, '[{"id":""},null,42,{"id":"ok","name":"Good","suite":"TNG","scale":"CGM"}]');

      (store as unknown as { get: () => unknown }).get = () => ({
        ...prevState,
        activeObject: null,
        engineMode: 'mystery-engine',
        nativeSnapshots: null,
      });

      const host = document.createElement('div');
      document.body.appendChild(host);
      let rs: RailSections | null = null;
      try {
        rs = new RailSections(host);
        const sessionText = host.querySelector('#rail-sec-b-session')?.textContent ?? '';
        assert.ok(sessionText.includes('None'));
        assert.ok(sessionText.includes('Unknown'));
        assert.equal(host.querySelectorAll('.rail-recent').length, 1);

        // Collapse recent -> ArrowDown from recent header must skip hidden .rail-recent and land on activity header
        const recentHead = host.querySelector<HTMLButtonElement>('#rail-sec-h-recent')!;
        const activityHead = host.querySelector<HTMLButtonElement>('#rail-sec-h-activity')!;
        recentHead.click();
        assert.equal(recentHead.getAttribute('aria-expanded'), 'false');
        recentHead.focus();

        // Modified ArrowDown must be ignored
        recentHead.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', ctrlKey: true, bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, recentHead);

        recentHead.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, activityHead);

        // External focus on an unrelated [data-recent] button must not be stolen on render
        const externalBtn = document.createElement('button');
        externalBtn.dataset.recent = 'ok';
        document.body.appendChild(externalBtn);
        externalBtn.focus();
        host.querySelector<HTMLButtonElement>('#rail-sec-h-session')?.click();
        assert.equal(document.activeElement, externalBtn);
      } finally {
        rs?.destroy();
        (store as unknown as { get: typeof origGet }).get = origGet;
        localStorage.clear();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('drops stale async reopen() results when superseded or after destroy()', async () => {
    await withDom(async ({ document }) => {
      const prevObj = store.get().activeObject;
      const objA = CATALOG_OBJECTS[0];
      const objB = CATALOG_OBJECTS[1];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;

      localStorage.setItem(
        RAIL_RECENT_KEY,
        JSON.stringify([
          { id: objA.id, name: objA.name, suite: objA.suite, scale: objA.scale },
          { id: objB.id, name: objB.name, suite: objB.suite, scale: objB.scale },
        ]),
      );

      // Force nativeSnapshots to miss so reopen uses catalog lookup
      const prevSnaps = store.get().nativeSnapshots;
      store.patch({ nativeSnapshots: [] });
      const host = document.createElement('div');
      document.body.appendChild(host);
      let rs: RailSections | null = null;
      try {
        rs = new RailSections(host);
        const btnA = host.querySelector<HTMLButtonElement>(`[data-recent="${objA.id}"]`)!;
        const btnB = host.querySelector<HTMLButtonElement>(`[data-recent="${objB.id}"]`)!;
        assert.ok(btnA && btnB);

        btnA.click();
        btnB.click();
        rs.destroy();
        await settle(30);
        // After destroy, pending reopen() must not throw or override state
        assert.ok(store.get().activeObject);
      } finally {
        rs?.destroy();
        store.patch({ nativeSnapshots: prevSnaps });
        store.selectObject(prevObj);
        localStorage.clear();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('R8 Track 6 — LabView hardening', () => {
  it('says optional once, and does not ask the server for a session that was never saved', async () => {
    await withDom(async ({ document }) => {
      const orig = { getLab: labApi.getLab, getSession: labApi.getSession, sessions: labApi.sessions };
      const asked: string[] = [];
      const input = (id: string, label: string, required = false) =>
        ({ id, kind: 'sed_table', label, required, extensions: ['.csv'], max_bytes: 1000 }) as unknown as LabManifest['inputs'][number];
      try {
        labApi.getLab = async () => ({
          manifest: makeManifest({
            inputs: [
              input('a', 'Photometry table (optional)'), input('b', 'Custom LAMDA datafile (.dat, optional)'),
              input('c', 'Spectrum'), input('d', 'Snapshot', true),
              { ...input('e', 'Output folder', true), extensions: [], input_kind: 'directory' },
            ],
          }),
          engine: { available: true, version: '1.0.0', python: 'python3' },
        });
        labApi.getSession = async (sid) => {
          asked.push(sid);
          return null;
        };
        labApi.sessions = async () => [];
        const mount = async () => {
          const view = new LabView('test-lab');
          document.body.appendChild(view.el);
          await view.load();
          return view;
        };
        localStorage.removeItem('halosight.lab.test-lab.session');
        let view = await mount();
        const label = (id: string) => view.el.querySelector(`[data-lab-input="${id}"] > span`)!.textContent;
        assert.deepEqual(['a', 'b', 'c', 'd'].map(label), [
          'Photometry table (optional)', 'Custom LAMDA datafile (.dat, optional)', 'Spectrum (optional)', 'Snapshot',
        ]);
        const pick = (id: string) => view.el.querySelector<HTMLButtonElement>(`[data-lab-input="${id}"] [data-lab-pick]`)!;
        assert.deepEqual([pick('d').disabled, pick('e').disabled], [false, true], 'a folder input has no file picker');
        assert.deepEqual(asked, []);
        view.destroy();
        localStorage.setItem('halosight.lab.test-lab.session', 'saved-session-1');
        view = await mount();
        assert.deepEqual(asked, ['saved-session-1']);
        view.destroy();
      } finally {
        Object.assign(labApi, orig);
      }
    });
  });

  it('rejects corrupt manifest, sanitizes corrupt session/job/table payloads, and prevents option min/max XSS', async () => {
    await withDom(async ({ document }) => {
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;
      const origJob = labApi.job;
      const origFileBlob = labApi.fileBlob;
      const origCreateObjectURL = globalThis.URL.createObjectURL;
      const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

      (globalThis.URL as unknown as { createObjectURL: () => string }).createObjectURL = () => 'blob:r8-test-img';
      (globalThis.URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};

      let view: LabView | null = null;
      try {
        // 1) Corrupt manifest
        labApi.getLab = async () => ({ manifest: {} as LabManifest, engine: null as unknown as Awaited<ReturnType<typeof labApi.getLab>>['engine'] });
        view = new LabView('corrupt-lab');
        document.body.appendChild(view.el);
        await view.load();
        assert.match(view.el.textContent ?? '', /Invalid lab manifest/);
        view.destroy();

        // 2) Corrupt option min/max XSS + corrupt session + corrupt job + corrupt table
        const xssManifest = makeManifest({
          options: [
            {
              id: 'num',
              label: 'Num',
              type: 'float',
              default: 2,
              min: '1" onmouseover="alert(1)' as unknown as number,
              max: '9" onclick="alert(2)' as unknown as number,
            },
            {
              id: 'badenum',
              label: 'Mode',
              type: 'enum',
              default: 'a',
              choices: null as unknown as string[],
            },
          ],
        });
        labApi.getLab = async () => ({
          manifest: xssManifest,
          engine: { available: true, package: 'testpkg', version: '1.0.0', python: 'python3' },
        });
        labApi.getSession = async () =>
          ({
            toolkit: 'test-lab',
            title: 123 as unknown as string,
            inputs: {
              bad1: null,
              bad2: { ref: 123, name: 'x' },
              dataset: { ref: 'ref:1', name: 'good.dat', bytes: Number.NaN, preview: 'not-array' },
            },
            options: null as unknown as Record<string, never>,
            jobs: [null, '', 'job-corrupt'],
            advanced: 'yes' as unknown as boolean,
          }) as unknown as LabSession;
        labApi.sessions = async () => 'not-an-array' as unknown as [];
        labApi.job = async () =>
          ({
            job: { job_id: 'job-corrupt', toolkit: 'test-lab', action: 'run', status: '' },
            progress: Number.NaN,
            stage: null,
            engines: [],
            artifacts: [
              null,
              { type: 'figure', path: 'fig.png', label: '$L$<img src=x onerror=alert(1)>' },
              { type: 'table', path: 'bad.json', label: 'Bad Table' },
            ],
            messages: null,
            summary: null,
            log_tail: '',
          }) as unknown as LabJobView;
        labApi.fileBlob = async (_id, path) =>
          path.endsWith('.png')
            ? new Blob(['png'], { type: 'image/png' })
            : new Blob(['{"columns":"nope"}'], { type: 'application/json' });

        localStorage.setItem('halosight.lab.test-lab.session', 'labs-corrupt-session');
        view = new LabView('test-lab');
        document.body.appendChild(view.el);
        await view.load();
        await settle(30);

        const numInput = view.el.querySelector<HTMLInputElement>('[data-lab-opt="num"]')!;
        assert.equal(numInput.getAttribute('onmouseover'), null);
        assert.equal(numInput.getAttribute('onclick'), null);
        assert.equal(numInput.getAttribute('min'), null);
        assert.equal(numInput.getAttribute('max'), null);

        // Corrupt status '' falls back to Unknown, NaN progress stays clean
        assert.equal(view.el.querySelector('[data-lab-status]')?.textContent, 'Unknown');
        // Figure card renders DOM <img> safely with no injected element inside alt
        const figCard = view.el.querySelector('[data-lab-artifact="figure"]')!;
        assert.equal(figCard.querySelectorAll('img').length, 1);
        assert.ok((figCard.querySelector('img')?.getAttribute('alt') ?? '').includes('<img'));
        // Invalid table JSON reports load error instead of throwing
        const tblCard = view.el.querySelector('[data-lab-artifact="table"]')!;
        assert.match(tblCard.textContent ?? '', /Invalid table payload/);
        // Zero raw title= and zero dot/bullet separators
        assert.equal(view.el.querySelectorAll('[title]').length, 0);
        assert.doesNotMatch(view.el.textContent ?? '', /[\u00b7\u2022]/);
      } finally {
        view?.destroy();
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
        labApi.job = origJob;
        labApi.fileBlob = origFileBlob;
        globalThis.URL.createObjectURL = origCreateObjectURL;
        globalThis.URL.revokeObjectURL = origRevokeObjectURL;
      }
    });
  });

  it('guards stale load(), recent session switch failures/races, and post-destroy notifications', async () => {
    await withDom(async ({ document }) => {
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;
      const origJob = labApi.job;

      const manifest = makeManifest({});
      const notifications: Array<{ msg: string; sub?: string }> = [];
      const slowLoad = deferred<{ manifest: LabManifest; engine: { available: boolean; version: string | null; python: string } }>();

      labApi.getLab = async () => slowLoad.promise;
      labApi.sessions = async () => [
        { id: 'sid-a', title: 'A', updated_ms: 1 },
        { id: 'sid-b', title: 'B', updated_ms: 2 },
      ];
      const slowA = deferred<LabSession | null>();
      const fastB = deferred<LabSession | null>();
      labApi.getSession = async (sid) => {
        if (sid === 'sid-a') return slowA.promise;
        if (sid === 'sid-b') return fastB.promise;
        return null;
      };
      labApi.job = async (id) => ({
        job: { job_id: id, toolkit: 'test-lab', action: 'run', status: 'succeeded' },
        progress: 1,
        stage: 'done',
        engines: [],
        artifacts: [],
        messages: [],
        summary: null,
        log_tail: '',
      });

      let view: LabView | null = null;
      try {
        // 1) Destroy while getLab() is in flight -> must not throw or render
        view = new LabView('test-lab', { onNotify: (msg, sub) => notifications.push({ msg, sub }) });
        document.body.appendChild(view.el);
        const loadP = view.load();
        view.destroy();
        slowLoad.resolve({ manifest, engine: { available: true, version: '1.0.0', python: 'python3' } });
        await loadP;
        assert.equal(notifications.length, 0);

        // 2) Recent session switch race: A (slow) then B (fast) -> B wins
        labApi.getLab = async () => ({ manifest, engine: { available: true, version: '1.0.0', python: 'python3' } });
        view = new LabView('test-lab', { onNotify: (msg, sub) => notifications.push({ msg, sub }) });
        document.body.appendChild(view.el);
        await view.load();

        const sel = view.el.querySelector<HTMLSelectElement>('[data-lab-recent]')!;
        sel.value = 'sid-a';
        sel.dispatchEvent(new Event('change'));
        sel.value = 'sid-b';
        sel.dispatchEvent(new Event('change'));

        fastB.resolve({
          toolkit: 'test-lab',
          title: 'B',
          inputs: { dataset: { ref: 'ref:b', name: 'b.dat' } },
          options: {},
          jobs: [],
          advanced: false,
        });
        await settle(20);
        assert.equal(view.el.querySelector('[data-lab-file-name]')?.textContent, 'b.dat');

        // Stale A resolves later -> must NOT overwrite B
        slowA.resolve({
          toolkit: 'test-lab',
          title: 'A',
          inputs: { dataset: { ref: 'ref:a', name: 'a.dat' } },
          options: {},
          jobs: [],
          advanced: false,
        });
        await settle(20);
        assert.equal(view.el.querySelector('[data-lab-file-name]')?.textContent, 'b.dat');

        // Rejected getSession reports notification cleanly instead of unhandled rejection
        labApi.getSession = async () => {
          throw new Error('offline session');
        };
        sel.value = 'sid-a';
        sel.dispatchEvent(new Event('change'));
        await settle(20);
        assert.ok(notifications.some((n) => n.msg === 'Session load failed' && n.sub === 'offline session'));
      } finally {
        view?.destroy();
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
        labApi.job = origJob;
      }
    });
  });

  it('does not invalidate in-flight run() or uploadFile() when a recent-session switch fails', async () => {
    await withDom(async ({ document }) => {
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;
      const origRun = labApi.run;
      const origUpload = labApi.upload;
      const origJob = labApi.job;

      const manifest = makeManifest({});
      const notifications: Array<{ msg: string; sub?: string }> = [];
      const pendingRun = deferred<{ job_id: string }>();
      const pendingUpload = deferred<{ ok: boolean; ref: string; name: string; bytes: number; preview?: string[] }>();
      const failingSession = deferred<LabSession | null>();

      labApi.getLab = async () => ({
        manifest,
        engine: { available: true, package: 'testpkg', version: '1.0.0', python: 'python3' },
      });
      labApi.sessions = async () => [{ id: 'sid-other', title: 'Other', updated_ms: 2 }];
      labApi.getSession = async (sid) => {
        if (sid === 'sid-other') return failingSession.promise;
        return null;
      };
      labApi.run = async () => pendingRun.promise;
      labApi.upload = async () => pendingUpload.promise;
      labApi.job = async (id) => ({
        job: { job_id: id, toolkit: 'test-lab', action: 'run', status: 'succeeded' },
        progress: 1,
        stage: 'done',
        engines: [],
        artifacts: [],
        messages: [],
        summary: null,
        log_tail: '',
      });

      let view: LabView | null = null;
      try {
        view = new LabView('test-lab', { onNotify: (msg, sub) => notifications.push({ msg, sub }) });
        document.body.appendChild(view.el);
        await view.load();

        // Start a run and an upload on the active session
        const runBtn = view.el.querySelector<HTMLButtonElement>('[data-lab-run="run"]')!;
        runBtn.click();
        assert.equal(view.el.querySelector<HTMLButtonElement>('[data-lab-run="run"]')?.disabled, true);

        const fileInput = view.el.querySelector<HTMLInputElement>('[data-lab-file="dataset"]')!;
        const fakeFile = new File(['abc'], 'active.dat', { type: 'text/plain' });
        Object.defineProperty(fileInput, 'files', { value: [fakeFile], configurable: true });
        fileInput.dispatchEvent(new Event('change'));

        // Trigger a recent-session switch that rejects
        const sel = view.el.querySelector<HTMLSelectElement>('[data-lab-recent]')!;
        sel.value = 'sid-other';
        sel.dispatchEvent(new Event('change'));

        failingSession.reject(new Error('network timeout'));
        await settle(20);
        assert.ok(notifications.some((n) => n.msg === 'Session load failed' && n.sub === 'network timeout'));

        // Active-session upload and run must still commit and clear busy
        pendingUpload.resolve({ ok: true, ref: 'ref:active', name: 'active.dat', bytes: 3 });
        pendingRun.resolve({ job_id: 'job-active-1' });
        await settle(30);

        assert.equal(view.el.querySelector('[data-lab-file-name]')?.textContent?.startsWith('active.dat'), true);
        assert.equal(view.el.querySelector('[data-lab-status]')?.textContent, 'Succeeded');
        assert.equal(view.el.querySelector<HTMLButtonElement>('[data-lab-run="run"]')?.disabled, false);
      } finally {
        view?.destroy();
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
        labApi.run = origRun;
        labApi.upload = origUpload;
        labApi.job = origJob;
      }
    });
  });
});

describe('R8 Track 6 — AnalysisView hardening', () => {
  it('guards hidden/destroyed Escape handling, null activeObject, null canvas context, and idempotent destroy()', async () => {
    await withDom(async ({ window, document }) => {
      selectionStore.clearAll();
      let av: AnalysisView | null = null;
      try {
        av = new AnalysisView({ onSelectSightline: () => {} });
        document.body.appendChild(av.el);

        // Zero raw title= and zero dot/pipe separators in toolbar
        assert.equal(av.el.querySelectorAll('[title]').length, 0);
        const barText = av.el.querySelector('[data-slot="analysis-bar"]')?.textContent ?? '';
        assert.doesNotMatch(barText, /[\u00b7\u2022|]/);

        // Null activeObject payload must be ignored without throwing
        assert.doesNotThrow(() => {
          av!.update({ state: { activeObject: null } } as unknown as Parameters<AnalysisView['update']>[0]);
        });

        // Hidden AnalysisView must NOT consume Escape or clear selectionStore subsets
        selectionStore.setTool('box');
        av.setVisible(false);
        const escHidden = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        window.dispatchEvent(escHidden);
        assert.equal(selectionStore.get().activeTool, 'box');

        // Visible AnalysisView DOES reset active tool on Escape
        av.setVisible(true);
        const escVisible = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        window.dispatchEvent(escVisible);
        assert.equal(selectionStore.get().activeTool, 'pointer');

        // Destroy is idempotent and subsequent lifecycle calls are safe no-ops
        av.destroy();
        av.destroy();
        assert.doesNotThrow(() => {
          av!.setVisible(true);
          av!.resize();
          av!.setLosProfile(null);
          av!.setLocalSurveyCatalog('any', null);
          av!.exportPng2x();
        });
      } finally {
        av?.destroy();
        selectionStore.clearAll();
      }
    });
  });

  it('isolates shared catalog in-flight abort so destroying view A never poisons view B', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const catDef = deferred<Response>();
      let catalogFetchCount = 0;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('catalog.json')) {
          catalogFetchCount += 1;
          return catDef.promise;
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const hostedObj: CosmicObject = {
        ...NATIVE_BENCHMARK_GALAXY,
        id: 'cgm-r8-isolation-test',
        rawId: 'r8-isolation-test',
        scale: 'CGM',
        name: 'Hosted R8 Test',
        hdf5Path: undefined,
      };

      const makeUpdate = (obj: CosmicObject) => ({
        state: {
          ...store.get(),
          activeObject: obj,
        } as StudioState,
        activeHosted: null,
        spectra: [],
        lastSource: 'hf-cloud' as const,
        lastProvenance: 'Hosted R8',
      });

      let avA: AnalysisView | null = null;
      let avB: AnalysisView | null = null;
      try {
        avA = new AnalysisView({ onSelectSightline: () => {} });
        avB = new AnalysisView({ onSelectSightline: () => {} });
        document.body.appendChild(avA.el);
        document.body.appendChild(avB.el);

        avA.setVisible(true);
        avB.setVisible(true);
        avA.update(makeUpdate(hostedObj));
        avB.update(makeUpdate(hostedObj));

        // Destroy A before the shared catalog fetch resolves
        avA.destroy();

        catDef.resolve(
          new Response(
            JSON.stringify({
              galaxy: { redshift: 0.1, R200c_kpc: 200 },
              entries: [
                {
                  sid: 's1',
                  bKpc: 45,
                  incDeg: 30,
                  ions: { OVI: 14.3 },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
        await settle(30);

        assert.equal(catalogFetchCount, 1, 'Shared catalog fetch should coalesce to one request');
        assert.equal(
          avB.getActiveCatalogEntries().length,
          1,
          'Destroying view A must not abort or poison view B receiving the shared catalog',
        );
      } finally {
        avA?.destroy();
        avB?.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts in-flight requests and clears stale LOS/obs/survey state on object switch', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;

      const objA: CosmicObject = { ...CATALOG_OBJECTS[0], id: 'r8-obj-a', name: 'Obj A' };
      const objB: CosmicObject = { ...CATALOG_OBJECTS[1], id: 'r8-obj-b', name: 'Obj B' };

      const makeUpdate = (obj: CosmicObject) => ({
        state: { ...store.get(), activeObject: obj } as StudioState,
        activeHosted: null,
        spectra: [],
        lastSource: 'synthetic' as const,
        lastProvenance: 'Test',
      });

      let av: AnalysisView | null = null;
      try {
        av = new AnalysisView({ onSelectSightline: () => {} });
        document.body.appendChild(av.el);
        av.setVisible(true);
        av.update(makeUpdate(objA));
        av.setLosProfile([
          { s_kpc: -50, log_nh: -4, log_t: 5.5, log_z: -0.5, v_los_kms: 10 },
          { s_kpc: 50, log_nh: -4.2, log_t: 5.4, log_z: -0.4, v_los_kms: -15 },
        ]);
        const losBadgeA = av.el.querySelector('[data-slot="los-source-text"]')?.textContent ?? '';
        assert.match(losBadgeA, /Simulation LOS Trace/);

        // Switching objects without losProfile must revert away from objA's SALSA LOS profile
        av.update(makeUpdate(objB));
        const losBadgeB = av.el.querySelector('[data-slot="los-source-text"]')?.textContent ?? '';
        assert.doesNotMatch(losBadgeB, /Simulation LOS Trace/);
      } finally {
        av?.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
