import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  WORKER_KIND_LABELS,
  WORKER_STATUS_LABELS,
  WorkerSupervisorPanel,
  buildSpawnWorkerPayload,
  canKillWorker,
  canMessageWorker,
  formatHeartbeatAge,
  parseArgvTokens,
  type WorkerHealthResponse,
  type WorkerListResponse,
  type WorkerRecord,
} from '../WorkerSupervisorPanel';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function makeWorker(overrides: Partial<WorkerRecord> = {}): WorkerRecord {
  return {
    id: 'worker-1',
    name: 'cgm-voigt-01',
    role: 'spectrum_analyst',
    kind: 'python_science',
    workdir: '/tmp/slots/worker-1',
    status: 'running',
    heartbeat_ms: 1700000000000,
    heartbeat_age_ms: 2500,
    created_at_ms: 1699999990000,
    finished_at_ms: null,
    exit_code: null,
    error: null,
    pid: 4242,
    command_preview: 'python3 -u -m platform',
    stdout_tail: ['worker ready', 'fitted HI 1215'],
    artifacts: [],
    messages: [],
    ...overrides,
  };
}

describe('WorkerSupervisorPanel (Phase C2 Astro-Orca Worker Runtime)', () => {
  it('formats heartbeat ages cleanly across ms, seconds, minutes, and hours', () => {
    assert.equal(formatHeartbeatAge(-10), '0s ago');
    assert.equal(formatHeartbeatAge(420), '420ms ago');
    assert.equal(formatHeartbeatAge(5200), '5s ago');
    assert.equal(formatHeartbeatAge(65000), '1m 5s ago');
    assert.equal(formatHeartbeatAge(120000), '2m ago');
    assert.equal(formatHeartbeatAge(3660000), '1h 1m ago');
  });

  it('parses argv tokens and builds validated spawn payloads for python, slurm, and cli kinds', () => {
    assert.deepEqual(parseArgvTokens('  --mode   run  --verbose '), [
      '--mode',
      'run',
      '--verbose',
    ]);
    assert.deepEqual(parseArgvTokens('   '), []);

    const pyMod = buildSpawnWorkerPayload({
      name: '  voigt-1 ',
      role: 'analyst',
      kind: 'python_science',
      launcher: 'astropy',
      workdir: '/scratch/user/run1',
      argsText: '--check',
      startIdle: false,
    });
    assert.equal(pyMod.name, 'voigt-1');
    assert.equal(pyMod.module, 'astropy');
    assert.equal(pyMod.script_path, undefined);
    assert.equal(pyMod.workdir, '/scratch/user/run1');
    assert.deepEqual(pyMod.args, ['--check']);

    const pyScript = buildSpawnWorkerPayload({
      name: 'voigt-script',
      role: 'analyst',
      kind: 'python_science',
      launcher: '/scratch/user/fit.py',
      workdir: '',
      argsText: '',
      startIdle: false,
    });
    assert.equal(pyScript.script_path, '/scratch/user/fit.py');
    assert.equal(pyScript.module, undefined);

    const slurmBatch = buildSpawnWorkerPayload({
      name: 'slurm-1',
      role: 'hpc',
      kind: 'slurm_job',
      launcher: '/scratch/user/job.sh',
      workdir: '',
      argsText: '',
      startIdle: false,
    });
    assert.equal(slurmBatch.launcher, 'sbatch');
    assert.equal(slurmBatch.script_path, '/scratch/user/job.sh');

    const idleSlot = buildSpawnWorkerPayload({
      name: 'idle-slot',
      role: '',
      kind: 'cli_agent',
      launcher: 'git',
      workdir: '',
      argsText: 'status',
      startIdle: true,
    });
    assert.equal(idleSlot.role, 'science_worker');
    assert.equal(idleSlot.start_idle, true);
    assert.equal(idleSlot.launcher, undefined);
  });

  it('exposes accurate kill/message capability predicates and status/kind labels', () => {
    assert.equal(canKillWorker('idle'), true);
    assert.equal(canKillWorker('running'), true);
    assert.equal(canKillWorker('stalled'), true);
    assert.equal(canKillWorker('completed'), false);
    assert.equal(canKillWorker('failed'), false);
    assert.equal(canKillWorker('killed'), false);

    assert.equal(canMessageWorker('running'), true);
    assert.equal(canMessageWorker('stalled'), true);
    assert.equal(canMessageWorker('idle'), true);
    assert.equal(canMessageWorker('killed'), false);

    assert.equal(WORKER_KIND_LABELS.python_science, 'Python Science');
    assert.equal(WORKER_KIND_LABELS.slurm_job, 'Slurm Job');
    assert.equal(WORKER_KIND_LABELS.cli_agent, 'CLI Agent');
    assert.equal(WORKER_STATUS_LABELS.stalled, 'Stalled');
  });

  it('enforces UI invariants: zero dot separators, zero emojis, unified data-tooltip only, no localStorage, wired into AgentDashboardModal', () => {
    const panelCode = readSrc('components/WorkerSupervisorPanel.ts');
    const panelNoComments = panelCode
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const modalCode = readSrc('components/AgentDashboardModal.ts');

    assert.ok(!panelCode.includes('\u00b7'), 'must not contain middle-dot separators');
    assert.ok(!panelCode.includes('\u2022'), 'must not contain bullet separators');
    assert.ok(!panelNoComments.includes('title='), 'must not use raw HTML title= attributes');
    assert.ok(!panelNoComments.includes("setAttribute('title'"), 'must not set raw title attributes');
    assert.ok(!panelNoComments.includes('data-tip'), 'must use unified data-tooltip instead of data-tip');
    assert.ok(panelNoComments.includes('data-tooltip'), 'must use unified data-tooltip attributes');
    assert.ok(!panelNoComments.includes('localStorage'), 'must not touch localStorage');

    assert.ok(
      modalCode.includes("import { WorkerSupervisorPanel } from './WorkerSupervisorPanel'"),
      'AgentDashboardModal must import WorkerSupervisorPanel',
    );
    assert.ok(
      modalCode.includes("id: 'workers'"),
      'AgentDashboardModal must register the Workers tab',
    );
    assert.ok(
      modalCode.includes('this.workerPanel?.unmount()'),
      'AgentDashboardModal must unmount WorkerSupervisorPanel on tab switch or close',
    );
    assert.ok(
      modalCode.includes('this.workerPanel?.destroy()'),
      'AgentDashboardModal must destroy WorkerSupervisorPanel on modal destroy',
    );
  });

  it('executes refreshAll, spawnWorker, sendMessage, and killWorker against mocked API endpoints', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    let currentWorkers: WorkerRecord[] = [makeWorker()];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      calls.push({ url, method });

      if (url.endsWith('/api/workers') && method === 'GET') {
        const body: WorkerListResponse = {
          workers: currentWorkers,
          total: currentWorkers.length,
          running: currentWorkers.filter((w) => w.status === 'running').length,
          stalled: currentWorkers.filter((w) => w.status === 'stalled').length,
          idle: currentWorkers.filter((w) => w.status === 'idle').length,
          completed: 0,
          failed: 0,
          killed: currentWorkers.filter((w) => w.status === 'killed').length,
          stall_threshold_ms: 30000,
        };
        return new Response(JSON.stringify(body), { status: 200 });
      }
      if (url.endsWith('/api/workers/health') && method === 'GET') {
        const health: WorkerHealthResponse = {
          ok: true,
          total: currentWorkers.length,
          running: currentWorkers.filter((w) => w.status === 'running').length,
          stalled: 0,
          idle: currentWorkers.filter((w) => w.status === 'idle').length,
          completed: 0,
          failed: 0,
          killed: currentWorkers.filter((w) => w.status === 'killed').length,
          stall_threshold_ms: 30000,
          stalled_workers: [],
          checked_at_ms: 1700000005000,
        };
        return new Response(JSON.stringify(health), { status: 200 });
      }
      if (url.endsWith('/api/workers/spawn') && method === 'POST') {
        const created = makeWorker({ id: 'worker-2', name: 'slurm-probe', kind: 'slurm_job' });
        currentWorkers = [created, ...currentWorkers];
        return new Response(JSON.stringify(created), { status: 201 });
      }
      if (url.includes('/message') && method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            worker_id: 'worker-2',
            status: 'running',
            message: {
              id: 'wmsg-1',
              sender: 'supervisor',
              recipient: 'worker-2',
              body: 'checkpoint now',
              timestamp_ms: 1700000006000,
              delivered: true,
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/kill') && method === 'POST') {
        currentWorkers = currentWorkers.map((w) =>
          w.id === 'worker-2' ? { ...w, status: 'killed' } : w,
        );
        const killed = currentWorkers.find((w) => w.id === 'worker-2')!;
        return new Response(JSON.stringify(killed), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    };

    const counts: number[] = [];
    const panel = new WorkerSupervisorPanel({
      apiBase: 'http://127.0.0.1:8787',
      fetchFn: mockFetch,
      pollIntervalMs: 0,
      onWorkerCountChange: (c) => counts.push(c),
    });

    await panel.refreshAll();
    assert.equal(panel.getWorkers().length, 1);
    assert.equal(panel.getHealth()?.ok, true);
    assert.equal(counts[counts.length - 1], 1);

    const created = await panel.spawnWorker({
      name: 'slurm-probe',
      role: 'hpc',
      kind: 'slurm_job',
      launcher: 'squeue',
      workdir: '',
      argsText: '',
      startIdle: false,
    });
    assert.equal(created?.id, 'worker-2');
    assert.equal(panel.getWorkers().length, 2);

    const msgOk = await panel.sendMessage('worker-2', 'supervisor', 'checkpoint now');
    assert.equal(msgOk, true);

    const killOk = await panel.killWorker('worker-2');
    assert.equal(killOk, true);
    assert.equal(panel.getWorkers().find((w) => w.id === 'worker-2')?.status, 'killed');

    assert.ok(calls.some((c) => c.url.endsWith('/api/workers/spawn') && c.method === 'POST'));
    assert.ok(calls.some((c) => c.url.endsWith('/api/workers/worker-2/message') && c.method === 'POST'));
    assert.ok(calls.some((c) => c.url.endsWith('/api/workers/worker-2/kill') && c.method === 'POST'));

    panel.destroy();
  });

  it('supports quote-aware parseArgvTokens, kind-default launcher switching, and focus-safe polling (C2-UX-01..03)', () => {
    // C2-UX-03: quote-aware argv tokenizer
    assert.deepEqual(parseArgvTokens('squeue -o "%i %j %T" --me'), [
      'squeue',
      '-o',
      '%i %j %T',
      '--me',
    ]);
    assert.deepEqual(parseArgvTokens("cgs --prompt 'fit Ly-a blue wing'"), [
      'cgs',
      '--prompt',
      'fit Ly-a blue wing',
    ]);
    assert.deepEqual(parseArgvTokens('arg1 "two \\"quoted\\" words" three\\ space'), [
      'arg1',
      'two "quoted" words',
      'three space',
    ]);

    const panelSrc = readSrc('components/WorkerSupervisorPanel.ts');
    // C2-UX-01: focus-preserving silent polling and scrollTop restoration
    assert.ok(panelSrc.includes('isUserEditingInsidePanel'));
    assert.ok(panelSrc.includes('patchLiveRegionsWithoutLosingFocus'));
    assert.ok(panelSrc.includes('prevLogScrollTop'));
    // C2-UX-02: default launcher reset when switching worker kind
    assert.ok(panelSrc.includes('DEFAULT_LAUNCHER_BY_KIND'));
  });

  it('DOM behavioral: uses sibling select button with ARIA semantics without hijacking child button Enter/Space, patches message feed & status during focus-safe polling, and aborts/suppresses mutations after unmount()', async () => {
    await withDom(async ({ document }) => {
      let currentWorkers: WorkerRecord[] = [
        makeWorker({
          id: 'worker-1',
          name: 'voigt-01',
          status: 'running',
          stdout_tail: ['line 1'],
          messages: [
            {
              id: 'm1',
              sender: 'supervisor',
              recipient: 'worker-1',
              body: 'initial ping',
              timestamp_ms: 1,
              delivered: true,
            },
          ],
        }),
        makeWorker({
          id: 'worker-2',
          name: 'cloudy-02',
          status: 'idle',
        }),
      ];

      let spawnAbortSignal: AbortSignal | undefined;
      let holdSpawn = false;
      let resolveSpawn!: (res: Response) => void;
      const toasts: string[] = [];
      const attached: string[] = [];

      const fetchFn: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/workers')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                workers: currentWorkers,
                total: currentWorkers.length,
                running: currentWorkers.filter((w) => w.status === 'running').length,
                stalled: 0,
                idle: currentWorkers.filter((w) => w.status === 'idle').length,
                completed: 0,
                failed: 0,
                killed: currentWorkers.filter((w) => w.status === 'killed').length,
                stall_threshold_ms: 30000,
              }),
              { status: 200 },
            ),
          );
        }
        if (url.endsWith('/api/workers/health')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                ok: true,
                total: currentWorkers.length,
                running: currentWorkers.filter((w) => w.status === 'running').length,
                stalled: 0,
                idle: currentWorkers.filter((w) => w.status === 'idle').length,
                completed: 0,
                failed: 0,
                killed: currentWorkers.filter((w) => w.status === 'killed').length,
                stall_threshold_ms: 30000,
                stalled_workers: [],
                checked_at_ms: 10,
              }),
              { status: 200 },
            ),
          );
        }
        if (url.endsWith('/api/workers/spawn')) {
          spawnAbortSignal = init?.signal ?? undefined;
          if (holdSpawn) {
            return new Promise<Response>((resolve) => {
              resolveSpawn = resolve;
            });
          }
        }
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      };

      const container = document.createElement('div');
      document.body.appendChild(container);
      const panel = new WorkerSupervisorPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchFn,
        pollIntervalMs: 60_000,
        onStatusToast: (msg) => toasts.push(msg),
        onAttachTerminal: (w) => attached.push(w.id),
      });

      try {
        panel.mount(container);
        await new Promise((r) => setTimeout(r, 20));

        // 1. Sibling select button has button ARIA semantics and child buttons are NOT nested inside it
        const card2 = container.querySelector<HTMLElement>('[data-worker-card="worker-2"]')!;
        assert.equal(card2.getAttribute('tabindex'), null, 'card <article> must not trap focus');
        const selectBtn2 = card2.querySelector<HTMLButtonElement>('[data-worker-select="worker-2"]')!;
        assert.equal(selectBtn2.tagName, 'BUTTON');
        assert.equal(selectBtn2.getAttribute('aria-pressed'), 'false');
        assert.ok(selectBtn2.getAttribute('aria-label')?.includes('cloudy-02'));
        const attachBtn2 = card2.querySelector<HTMLButtonElement>('[data-worker-attach-terminal="worker-2"]')!;
        assert.equal(selectBtn2.contains(attachBtn2), false, 'child button must not be nested in select button');

        // Enter/Space keydown on child Attach Terminal button does NOT get hijacked by card selection
        attachBtn2.focus();
        const keyEv = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        attachBtn2.dispatchEvent(keyEv);
        assert.equal(keyEv.defaultPrevented, false, 'keydown on child button must not be prevented by card');
        assert.equal(panel.getSelectedWorkerId(), 'worker-1', 'keydown on child button must not hijack selection');

        // 2. Focus-safe background polling patches message feed & inspector status without losing composer focus
        const msgInput = container.querySelector<HTMLInputElement>('[data-worker-message-input]')!;
        msgInput.focus();
        msgInput.value = 'draft directive';
        msgInput.dispatchEvent(new Event('input', { bubbles: true }));

        currentWorkers = [
          makeWorker({
            id: 'worker-1',
            name: 'voigt-01',
            status: 'stalled',
            stdout_tail: ['line 1', 'line 2'],
            messages: [
              {
                id: 'm1',
                sender: 'supervisor',
                recipient: 'worker-1',
                body: 'initial ping',
                timestamp_ms: 1,
                delivered: true,
              },
              {
                id: 'm2',
                sender: 'worker-1',
                recipient: 'supervisor',
                body: 'new live reply',
                timestamp_ms: 2,
                delivered: true,
              },
            ],
          }),
          currentWorkers[1],
        ];
        await panel.refreshAll(true);

        const msgInputAfter = container.querySelector<HTMLInputElement>('[data-worker-message-input]')!;
        assert.equal(msgInputAfter, msgInput, 'message input element must remain mounted');
        assert.equal(document.activeElement, msgInput, 'focus on message input must be preserved');
        assert.equal(msgInputAfter.value, 'draft directive');
        const feedText = container.querySelector('[data-worker-message-feed]')?.textContent ?? '';
        assert.ok(feedText.includes('new live reply'), 'patchLiveRegionsWithoutLosingFocus must update message feed');
        const detailStatus = container.querySelector('[data-worker-detail-status="worker-1"]')?.textContent ?? '';
        assert.equal(detailStatus, 'Stalled', 'patchLiveRegionsWithoutLosingFocus must update inspector status');

        // 3. Spawn dialog works and unmount() aborts in-flight spawnWorker & suppresses post-unmount toast/refresh
        holdSpawn = true;
        const spawnPromise = panel.spawnWorker({
          name: 'late-worker',
          role: 'analyst',
          kind: 'python_science',
          launcher: 'platform',
          workdir: '',
          argsText: '',
          startIdle: false,
        });
        assert.equal(spawnAbortSignal?.aborted, false);
        panel.unmount();
        assert.equal(spawnAbortSignal?.aborted, true, 'unmount() must abort in-flight mutation fetch');
        assert.equal((panel as unknown as { pollTimer: unknown }).pollTimer, null, 'unmount() must clear pollTimer');

        resolveSpawn(new Response(JSON.stringify(makeWorker({ id: 'worker-late', name: 'late-worker' })), { status: 201 }));
        const spawnResult = await spawnPromise;
        assert.equal(spawnResult, null, 'aborted/post-unmount spawn must return null');
        assert.equal(toasts.length, 0, 'post-unmount spawn must not fire onStatusToast');
      } finally {
        panel.destroy();
      }
    });
  });
});
