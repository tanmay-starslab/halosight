import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { AgentDashboardModal } from '../AgentDashboardModal';
import { AstroOrcaPanel, type WorkflowDag } from '../AstroOrcaPanel';
import { FloatingWindowManager } from '../FloatingWindowManager';
import { WorkerSupervisorPanel, type WorkerRecord } from '../WorkerSupervisorPanel';
import { getDefaultAiToolAllowlist, settingsStore } from '../../state/settingsStore';

function makeWorker(overrides: Partial<WorkerRecord> = {}): WorkerRecord {
  return {
    id: 'w-1',
    name: 'worker-one',
    role: 'analyst',
    kind: 'python_science',
    workdir: '/tmp/w-1',
    status: 'running',
    heartbeat_ms: 1000,
    heartbeat_age_ms: 500,
    created_at_ms: 900,
    command_preview: 'python3 -m platform',
    stdout_tail: ['ready'],
    artifacts: [],
    messages: [],
    ...overrides,
  };
}

function makeSlurmDag(id = 'dag-slurm-1'): WorkflowDag {
  return {
    id,
    name: 'Slurm Pipeline',
    description: 'Running Slurm job',
    status: 'running',
    worker_state: 'running',
    topological_order: ['n-1'],
    ready_nodes: [],
    execution_log: [],
    created_at_ms: 100,
    updated_at_ms: 200,
    edges: [],
    nodes: [
      {
        id: 'n-1',
        label: 'Prospector Run',
        tool: 'prospector',
        role: 'Sampler',
        description: 'Run on HPC',
        params: {},
        execution_target: 'slurm',
        slurm_spec: {
          partition: 'public',
          cpus: 8,
          mem_gb: 32,
          gpus: 0,
          walltime: '02:00:00',
          toolkit: 'prospector',
        },
        slurm_status: 'running',
        slurm_job_id: '55100',
        status: 'running',
        worker_state: 'running',
        input_artifacts: [],
      },
    ],
  };
}

function makeJsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ui.ai.agents hardening: WorkerSupervisorPanel', () => {
  it('does not let background polling abort in-flight mutations or overlap slow refreshes', async () => {
    await withDom(async ({ document }) => {
      let listCalls = 0;
      let resolveList!: (res: Response) => void;
      let spawnSignal: AbortSignal | undefined;
      let resolveSpawn!: (res: Response) => void;

      const fetchFn: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/workers/spawn')) {
          spawnSignal = init?.signal ?? undefined;
          return new Promise<Response>((r) => {
            resolveSpawn = r;
          });
        }
        if (url.endsWith('/api/workers')) {
          listCalls += 1;
          if (listCalls === 1) {
            return new Promise<Response>((r) => {
              resolveList = r;
            });
          }
          return Promise.resolve(makeJsonRes({ workers: [makeWorker()] }));
        }
        return Promise.resolve(makeJsonRes({ ok: true, stalled: 0 }));
      };

      const container = document.createElement('div');
      document.body.appendChild(container);
      const panel = new WorkerSupervisorPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchFn,
        pollIntervalMs: 25,
      });

      try {
        panel.mount(container);
        // Wait past several poll ticks while first list fetch is still pending.
        await new Promise((r) => setTimeout(r, 90));
        assert.equal(listCalls, 1, 'poll timer must skip overlapping ticks while refresh is in flight');

        // Start a mutation while refreshAll(true) is triggered explicitly.
        const spawnPromise = panel.spawnWorker({
          name: 'concurrent-worker',
          role: 'analyst',
          kind: 'python_science',
          launcher: 'platform',
          workdir: '',
          argsText: '',
          startIdle: false,
        });
        assert.equal(spawnSignal?.aborted, false);

        // Explicit refresh must abort only the previous refresh, never the in-flight mutation.
        const secondRefresh = panel.refreshAll(true);
        assert.equal(spawnSignal?.aborted, false, 'refreshAll must not abort in-flight spawnWorker');

        resolveList(makeJsonRes({ workers: [] }));
        await secondRefresh;

        resolveSpawn(makeJsonRes(makeWorker({ id: 'w-spawned', name: 'concurrent-worker' }), 201));
        const spawned = await spawnPromise;
        assert.equal(spawned?.id, 'w-spawned');
      } finally {
        panel.destroy();
      }
    });
  });

  it('cleans up timers/AbortControllers and resets busy state across unmount/remount and destroy', async () => {
    await withDom(async ({ document }) => {
      let spawnSignal: AbortSignal | undefined;
      let resolveSpawn!: (res: Response) => void;
      const toasts: string[] = [];
      const counts: number[] = [];

      const fetchFn: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/workers/spawn')) {
          spawnSignal = init?.signal ?? undefined;
          return new Promise<Response>((r) => {
            resolveSpawn = r;
          });
        }
        if (url.endsWith('/api/workers')) {
          return Promise.resolve(makeJsonRes({ workers: [makeWorker()] }));
        }
        return Promise.resolve(makeJsonRes({ ok: true, stalled: 0 }));
      };

      const container = document.createElement('div');
      document.body.appendChild(container);
      const panel = new WorkerSupervisorPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchFn,
        pollIntervalMs: 50,
        onStatusToast: (msg) => toasts.push(msg),
        onWorkerCountChange: (c) => counts.push(c),
      });

      try {
        panel.mount(container);
        await new Promise((r) => setTimeout(r, 15));

        const spawnPromise = panel.spawnWorker({
          name: 'slow-worker',
          role: 'analyst',
          kind: 'python_science',
          launcher: 'platform',
          workdir: '',
          argsText: '',
          startIdle: false,
        });
        assert.equal(spawnSignal?.aborted, false);

        panel.unmount();
        assert.equal(spawnSignal?.aborted, true, 'unmount must abort in-flight spawn');
        assert.equal((panel as unknown as { pollTimer: unknown }).pollTimer, null);

        // Remount immediately before the aborted promise settles: spawn button must not be stuck disabled.
        panel.mount(container);
        await new Promise((r) => setTimeout(r, 15));
        const openSpawnBtn = container.querySelector<HTMLButtonElement>('[data-worker-open-spawn]')!;
        openSpawnBtn.click();
        const submitBtn = container.querySelector<HTMLButtonElement>('[data-worker-spawn-submit]')!;
        assert.equal(submitBtn.disabled, false, 'remount after unmount must not leave spawn button stuck disabled');

        resolveSpawn(makeJsonRes(makeWorker({ id: 'w-late', name: 'slow-worker' }), 201));
        assert.equal(await spawnPromise, null);
        assert.equal(toasts.length, 0, 'late post-unmount response must not fire toast');

        // destroy stops future mounts and polling ticks.
        const countBeforeDestroy = counts.length;
        panel.destroy();
        panel.mount(container);
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(counts.length, countBeforeDestroy, 'destroy must prevent further polling/mount updates');
      } finally {
        panel.destroy();
      }
    });
  });

  it('recovers from malformed/empty API payloads and enforces worker/log/message/artifact bounds', async () => {
    await withDom(async ({ document }) => {
      let mode: 'malformed_list' | 'null_list' | 'partial_and_huge' | 'bad_health' | 'bad_workers_prop' =
        'malformed_list';

      const fetchFn: typeof fetch = (input) => {
        const url = String(input);
        if (url.endsWith('/api/workers/spawn') || url.endsWith('/kill')) {
          return Promise.resolve(makeJsonRes({}));
        }
        if (url.endsWith('/api/workers/health')) {
          if (mode === 'bad_health') {
            return Promise.resolve(new Response('{not json', { status: 200 }));
          }
          return Promise.resolve(makeJsonRes({ ok: true }));
        }
        if (mode === 'malformed_list') {
          return Promise.resolve(new Response('not-json', { status: 200 }));
        }
        if (mode === 'null_list') {
          return Promise.resolve(makeJsonRes(null));
        }
        if (mode === 'bad_workers_prop') {
          return Promise.resolve(makeJsonRes({ workers: 'bad' }));
        }
        const bigLine = 'X'.repeat(80_000);
        const workers = [
          null,
          {},
          {
            id: 'w-big',
            name: 'huge-worker',
            kind: 'unknown_kind',
            status: 'unknown_status',
            stdout_tail: [...Array.from({ length: 700 }, (_, i) => `line-${i}`), bigLine],
            artifacts: Array.from({ length: 260 }, (_, i) => ({
              name: `art-${i}.dat`,
              path: `/tmp/${i}`,
              size_bytes: 10,
              modified_at_ms: i,
            })),
            messages: Array.from({ length: 260 }, (_, i) => ({
              id: `msg-${i}`,
              sender: 'sup',
              recipient: 'w-big',
              body: `body-${i}`,
              timestamp_ms: i,
              delivered: true,
            })),
          },
          ...Array.from({ length: 250 }, (_, i) => ({ id: `w-extra-${i}`, name: `extra-${i}` })),
        ];
        return Promise.resolve(makeJsonRes({ workers }));
      };

      const container = document.createElement('div');
      document.body.appendChild(container);
      const panel = new WorkerSupervisorPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchFn,
        pollIntervalMs: 0,
      });

      try {
        panel.mount(container);
        await new Promise((r) => setTimeout(r, 15));
        assert.ok(
          container.querySelector('[data-worker-banner-alert]')?.textContent?.includes('invalid JSON'),
          'malformed worker list JSON must display error banner',
        );

        mode = 'null_list';
        await panel.refreshAll(false);
        assert.ok(
          container.querySelector('[data-worker-banner-alert]')?.textContent?.includes('unexpected payload'),
          'null worker list payload must display error banner',
        );

        mode = 'partial_and_huge';
        await panel.refreshAll(false);
        assert.equal(panel.getWorkers().length, 200, 'worker roster must be bounded to 200 entries');
        const bigWorker = panel.getWorkers()[0];
        assert.equal(bigWorker.kind, 'python_science');
        assert.equal(bigWorker.status, 'idle');
        assert.equal(bigWorker.artifacts.length, 200, 'artifacts must be bounded to 200');
        assert.equal(bigWorker.messages.length, 200, 'messages must be bounded to 200');
        assert.equal(bigWorker.messages[0].id, 'msg-60', 'messages bound must keep latest entries');
        assert.ok(bigWorker.stdout_tail.length <= 500, 'stdout_tail must be bounded to 500 lines');
        const renderedLog = container.querySelector('[data-worker-log-tail]')?.textContent ?? '';
        assert.ok(renderedLog.length <= 64_000, 'rendered stdout tail must respect char cap');
        const healthText = container.querySelector('.worker-sup-health-strip')?.textContent ?? '';
        assert.equal(
          healthText.includes('undefined'),
          false,
          'health strip missing stalled field must never render undefined',
        );

        mode = 'bad_health';
        await panel.refreshAll(false);
        assert.equal(panel.getWorkers().length, 200, 'malformed health JSON must not wipe valid worker roster');

        mode = 'bad_workers_prop';
        await panel.refreshAll(false);
        assert.equal(
          panel.getWorkers().length,
          200,
          'non-array workers payload must retain cached worker roster',
        );
        assert.ok(
          container.querySelector('[data-worker-banner-alert]')?.textContent?.includes('unexpected payload'),
          'non-array workers payload must display error banner',
        );

        const spawnInvalid = await panel.spawnWorker({
          name: 'bad-resp',
          role: 'analyst',
          kind: 'python_science',
          launcher: 'platform',
          workdir: '',
          argsText: '',
          startIdle: false,
        });
        assert.equal(spawnInvalid, null, 'invalid spawn response payload must return null');
        assert.equal(await panel.killWorker('w-big'), false, 'invalid kill response payload must return false');
      } finally {
        panel.destroy();
      }
    });
  });
});

describe('ui.ai.agents hardening: AstroOrcaPanel', () => {
  it('clears Slurm poll timer on destroy while floated, prevents post-destroy render, and avoids stale slurmStatusAbort races', async () => {
    await withDom(async ({ document }) => {
      const mgr = new FloatingWindowManager({
        broadcastChannelFactory: () => null,
        syncStore: false,
      });

      let slurmCalls = 0;
      let resolveFirst!: (res: Response) => void;
      let resolveSecond!: (res: Response) => void;
      let firstSignal: AbortSignal | undefined;

      const fetchImpl: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/orchestrator/templates')) {
          return Promise.resolve(makeJsonRes({ templates: [] }));
        }
        if (url.endsWith('/api/orchestrator/dags')) {
          return Promise.resolve(makeJsonRes({ dags: [makeSlurmDag()] }));
        }
        if (url.includes('/slurm-status')) {
          slurmCalls += 1;
          if (slurmCalls === 1) {
            firstSignal = init?.signal ?? undefined;
            return new Promise<Response>((r) => {
              resolveFirst = r;
            });
          }
          return new Promise<Response>((r) => {
            resolveSecond = r;
          });
        }
        return Promise.resolve(makeJsonRes({}));
      };

      const container = document.createElement('div');
      document.body.appendChild(container);
      const panel = new AstroOrcaPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl,
        floatingWindowManager: mgr,
      });

      try {
        panel.mount(container);
        await panel.refresh();

        // Superseded slurm-status fetch must be aborted and must not clear the newer request's loading flag.
        const p1 = panel.refreshNodeSlurmStatus('dag-slurm-1', 'n-1');
        const p2 = panel.refreshNodeSlurmStatus('dag-slurm-1', 'n-1');
        assert.equal(firstSignal?.aborted, true, 'first slurm-status request must be aborted');
        resolveFirst(makeJsonRes({ dag_id: 'dag-slurm-1', node_id: 'n-1', node_status: 'running', slurm_status: 'stale' }));
        await p1;
        assert.equal(
          (panel as unknown as { loadingSlurmStatus: boolean }).loadingSlurmStatus,
          true,
          'stale slurm-status finally must not clear loadingSlurmStatus',
        );
        resolveSecond(
          makeJsonRes({
            dag_id: 'dag-slurm-1',
            node_id: 'n-1',
            node_status: 'running',
            slurm_status: 'fresh',
            stdout_tail: 'ok',
          }),
        );
        await p2;
        assert.equal(panel.getNodeSlurmStatus('dag-slurm-1', 'n-1')?.slurm_status, 'fresh');

        // Float with running Slurm node (arms slurmPollTimer), then destroy: timer cleared & container untouched.
        panel.floatStudio();
        assert.notEqual(
          (panel as unknown as { slurmPollTimer: unknown }).slurmPollTimer,
          null,
          'running Slurm node must arm slurmPollTimer',
        );
        container.innerHTML = '<div data-marker="kept">kept</div>';
        panel.destroy();
        assert.equal(
          (panel as unknown as { slurmPollTimer: unknown }).slurmPollTimer,
          null,
          'destroy must clear slurmPollTimer even while floated',
        );
        assert.equal(
          container.innerHTML,
          '<div data-marker="kept">kept</div>',
          'destroy must not re-render into docked container during dockStudio()',
        );

        // Closing a floated window while detached must abort any in-flight slurmStatusAbort.
        const panel2 = new AstroOrcaPanel({
          apiBase: 'http://127.0.0.1:8790',
          fetchImpl,
          floatingWindowManager: mgr,
        });
        const floatHandle = panel2.floatStudio();
        assert.ok(floatHandle);
        let detachedSignal: AbortSignal | undefined;
        slurmCalls = 0;
        void panel2.refreshNodeSlurmStatus('dag-slurm-1', 'n-1');
        detachedSignal = firstSignal;
        assert.equal(detachedSignal?.aborted, false);
        floatHandle.close();
        assert.equal(
          detachedSignal?.aborted,
          true,
          'closing floated window while detached must abort in-flight slurmStatusAbort',
        );
        panel2.destroy();
      } finally {
        panel.destroy();
        mgr.dispose();
      }
    });
  });

  it('recovers from malformed DAG/template/slurm-status payloads, prunes deleted DAG caches, and truncates large previews', async () => {
    await withDom(async ({ document }) => {
      let phase = 1;
      const hugePayload = 'P'.repeat(25_000);
      const hugeTail = 'BEGIN-' + 'Z'.repeat(24_000) + '-TAIL-END';
      const dagCounts: number[] = [];

      const fetchImpl: typeof fetch = (input) => {
        const url = String(input);
        if (url.endsWith('/api/orchestrator/templates')) {
          if (phase === 3) {
            return Promise.resolve(makeJsonRes({ templates: 'bad' }));
          }
          return Promise.resolve(
            makeJsonRes({
              templates: [
                null,
                {},
                { id: 'tpl-bad', name: 'Bad Nodes Template', nodes: 'not-an-array', edges: null },
              ],
            }),
          );
        }
        if (url.endsWith('/api/orchestrator/dags')) {
          if (phase === 1 || phase === 2) {
            return Promise.resolve(
              makeJsonRes({
                dags: [
                  null,
                  {},
                  {
                    id: 'dag-1',
                    name: 'Normalized DAG',
                    nodes: [
                      null,
                      {
                        id: 'n-1',
                        label: 'Stage 1',
                        tool: 'prospector',
                        execution_target: 'slurm',
                        status: 'running',
                        input_artifacts: 'bad',
                        output_artifact: {
                          id: 'art-huge',
                          name: 'huge.json',
                          payload: { data: hugePayload },
                        },
                      },
                    ],
                    edges: 'bad',
                    topological_order: null,
                    execution_log: Array.from({ length: 280 }, (_, i) => ({
                      timestamp_ms: i,
                      message: `log-${i}`,
                    })),
                  },
                ],
              }),
            );
          }
          if (phase === 3) {
            return Promise.resolve(new Response('<html>502 Bad Gateway</html>', { status: 200 }));
          }
          return Promise.resolve(makeJsonRes({ dags: [] }));
        }
        if (url.includes('/slurm-status')) {
          if (phase === 1) {
            return Promise.resolve(
              makeJsonRes({
                dag_id: 'dag-1',
                node_id: 'n-1',
                node_status: 'running',
                slurm_status: 'running',
                stdout_tail: hugeTail,
              }),
            );
          }
          return Promise.resolve(makeJsonRes(null));
        }
        return Promise.resolve(makeJsonRes({}));
      };

      const container = document.createElement('div');
      document.body.appendChild(container);
      const panel = new AstroOrcaPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl,
        onDagCountChange: (count) => dagCounts.push(count),
      });

      try {
        panel.mount(container);
        await panel.refresh();

        assert.equal(panel.getTemplates().length, 1);
        assert.deepEqual(panel.getTemplates()[0].nodes, []);
        assert.equal(panel.getDags().length, 1);
        assert.equal(panel.getDags()[0].execution_log.length, 200, 'execution_log must be bounded to 200');
        assert.equal(panel.getDags()[0].execution_log[0].message, 'log-80');

        const artPre = container.querySelector('[data-orca-artifact-preview="art-huge"]')?.textContent ?? '';
        assert.ok(artPre.includes('... (truncated)'), 'huge artifact preview must be truncated');
        assert.ok(artPre.length < 17_000, 'artifact preview length must be bounded');

        // Seed slurm status (with huge tail) and verify tail truncation.
        const st = await panel.refreshNodeSlurmStatus('dag-1', 'n-1');
        assert.ok(st?.stdout_tail.includes('TAIL-END'), 'slurm stdout truncation must preserve tail');
        assert.ok(st && st.stdout_tail.length < 17_000, 'slurm stdout tail must be bounded');

        // Null slurm-status payload must fail gracefully without overwriting cache.
        phase = 2;
        assert.equal(await panel.refreshNodeSlurmStatus('dag-1', 'n-1'), null);
        assert.equal(
          panel.getNodeSlurmStatus('dag-1', 'n-1')?.slurm_status,
          'running',
          'invalid slurm-status payload must preserve cached entry',
        );

        // Malformed HTTP 200 payloads (non-JSON HTML or non-array templates) must surface error & retain cached state.
        phase = 3;
        const countCallsBeforeMalformed = dagCounts.length;
        await panel.refresh();
        assert.equal(panel.getTemplates().length, 1, 'malformed templates payload must retain cached templates');
        assert.equal(panel.getDags().length, 1, 'malformed dags payload must retain cached dags');
        assert.equal(
          panel.getNodeSlurmStatus('dag-1', 'n-1')?.slurm_status,
          'running',
          'malformed dags payload must not prune cached nodeSlurmStatus',
        );
        assert.equal(
          dagCounts.length,
          countCallsBeforeMalformed,
          'malformed dags payload must not emit onDagCountChange(0)',
        );
        assert.ok(
          container.querySelector('.agent-ws-status.is-error[role="alert"]')?.textContent?.includes('Failed to load'),
          'malformed list payload must display error message',
        );

        // Refreshing when dag-1 genuinely disappears must prune cached slurm status entry.
        phase = 4;
        await panel.refresh();
        assert.equal(panel.getDags().length, 0);
        assert.equal(panel.getNodeSlurmStatus('dag-1', 'n-1'), null);
      } finally {
        panel.destroy();
      }
    });
  });
});

describe('ui.ai.agents hardening: AgentDashboardModal', () => {
  it('aborts in-flight createTask and mutation fetches on close/destroy and ignores post-destroy events', async () => {
    await withDom(async ({ window, document }) => {
      const prevFormData = (globalThis as Record<string, unknown>).FormData;
      (globalThis as Record<string, unknown>).FormData = (window as unknown as { FormData: unknown }).FormData;
      let execSignal: AbortSignal | undefined;
      let resolveExec!: (res: Response) => void;
      let skillSignal: AbortSignal | undefined;
      let resolveSkill!: (res: Response) => void;
      const notices: string[] = [];

      const fetchImpl: typeof fetch = (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/ai/execute') && method === 'POST') {
          execSignal = init?.signal ?? undefined;
          return new Promise<Response>((r) => {
            resolveExec = r;
          });
        }
        if (url.endsWith('/api/ai/skills') && method === 'POST') {
          skillSignal = init?.signal ?? undefined;
          return new Promise<Response>((r) => {
            resolveSkill = r;
          });
        }
        if (url.endsWith('/api/ai/tasks') && method === 'GET') {
          return Promise.resolve(makeJsonRes({ tasks: [] }));
        }
        if (url.endsWith('/api/ai/artifacts')) {
          return Promise.resolve(makeJsonRes({ artifacts: [] }));
        }
        if (url.endsWith('/api/ai/skills')) {
          return Promise.resolve(makeJsonRes({ skills: [] }));
        }
        if (url.endsWith('/api/ai/automations')) {
          return Promise.resolve(makeJsonRes({ automations: [] }));
        }
        if (url.endsWith('/api/ai/tools')) {
          return Promise.resolve(makeJsonRes({ schema_version: '1', server: 'test', mcp_compatible: true, tools: [] }));
        }
        if (url.endsWith('/api/ai/providers/detect')) {
          return Promise.resolve(
            makeJsonRes({
              source: 'env',
              server_env_allowed: false,
              env_keys: { anthropic: false, openai: false, gemini: false, openrouter: false, tng: false },
              local_clis: [],
              ollama: { reachable: false, models: [] },
            }),
          );
        }
        return Promise.resolve(makeJsonRes({ dags: [], active_jobs: [], workers: [] }));
      };

      const modal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl,
        getToolAllowlist: () => getDefaultAiToolAllowlist(),
        onNotify: (title) => notices.push(title),
      });
      document.body.appendChild(modal.el);

      try {
        modal.open('tasks');
        await new Promise((r) => setTimeout(r, 20));

        const form = modal.el.querySelector<HTMLFormElement>('[data-task-create-form]')!;
        form.querySelector<HTMLInputElement>('input[name="title"]')!.value = 'Long raycast';
        form.querySelector<HTMLSelectElement>('select[name="tool"]')!.value = 'raycast';
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 10));

        assert.ok(execSignal, 'createTask must pass AbortSignal to fetch');
        assert.equal(execSignal.aborted, false);

        modal.close();
        assert.equal(execSignal.aborted, true, 'close() must abort in-flight createTask fetch');

        // Re-open immediately: task submit button must not remain stuck disabled.
        modal.open('tasks');
        await new Promise((r) => setTimeout(r, 15));
        const submitBtn = modal.el.querySelector<HTMLButtonElement>('[data-task-create-form] button[type="submit"]')!;
        assert.equal(submitBtn.disabled, false, 'reopened modal must reset taskBusy after abort');

        resolveExec(makeJsonRes({ ok: true, result: {} }));
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(notices.length, 0, 'aborted createTask response must not fire notification');

        // Also verify mutationAborts path (saveSkill POST) is aborted on close().
        modal.setTab('skills');
        const skillForm = modal.el.querySelectorAll<HTMLFormElement>('form')[0];
        skillForm.querySelector<HTMLInputElement>('input[name="id"]')!.value = 'abort-skill';
        skillForm.querySelector<HTMLInputElement>('input[name="title"]')!.value = 'Abort Skill';
        skillForm.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!.value = '# Test';
        skillForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 10));
        assert.ok(skillSignal, 'saveSkill must pass AbortSignal to fetch');
        assert.equal(skillSignal.aborted, false);
        modal.close();
        assert.equal(skillSignal.aborted, true, 'close() must abort in-flight mutationAborts fetch (saveSkill)');
        resolveSkill(makeJsonRes({ error: 'late' }, 500));
        await new Promise((r) => setTimeout(r, 10));
        const skillBannerText = modal.el.querySelector('.agent-ws-status.is-error')?.textContent ?? '';
        assert.equal(
          skillBannerText.includes('Failed to save skill'),
          false,
          'aborted mutation must not surface error banner',
        );

        // Destroy cleanly and ensure config/settings events do not throw or mutate detached DOM.
        modal.destroy();
        window.dispatchEvent(new window.CustomEvent('cgs:ai-config-changed'));
        const prevPolicy = settingsStore.get().aiToolPolicy;
        settingsStore.update({ aiToolPolicy: prevPolicy === 'ask' ? 'auto_readonly' : 'ask' });
        settingsStore.update({ aiToolPolicy: prevPolicy });
      } finally {
        modal.destroy();
        (globalThis as Record<string, unknown>).FormData = prevFormData;
      }
    });
  });

  it('recovers from malformed/null workspace payloads and truncates huge artifact/skill previews', async () => {
    await withDom(async ({ window, document }) => {
      const prevFormData = (globalThis as Record<string, unknown>).FormData;
      (globalThis as Record<string, unknown>).FormData = (window as unknown as { FormData: unknown }).FormData;
      const hugeText = 'A'.repeat(24_000);

      let malformedRefresh = false;

      const fetchImpl: typeof fetch = (input) => {
        const url = String(input);
        if (malformedRefresh) {
          if (url.endsWith('/api/ai/tasks')) return Promise.resolve(makeJsonRes({ tasks: 'bad' }));
          if (url.endsWith('/api/ai/artifacts')) return Promise.resolve(makeJsonRes({ artifacts: null }));
          if (url.endsWith('/api/ai/skills')) return Promise.resolve(makeJsonRes({ skills: 'bad' }));
          if (url.endsWith('/api/ai/automations')) return Promise.resolve(makeJsonRes({}));
          if (url.endsWith('/api/ai/tools')) return Promise.resolve(makeJsonRes({ tools: 'bad' }));
          if (url.endsWith('/api/ai/providers/detect')) return Promise.resolve(makeJsonRes(null));
          return Promise.resolve(makeJsonRes({}));
        }
        if (url.endsWith('/api/ai/tasks')) {
          return Promise.resolve(
            makeJsonRes({
              tasks: [
                null,
                ...Array.from({ length: 230 }, (_, i) => ({
                  id: `t-${i}`,
                  title: `Task ${i}`,
                  status: 'completed',
                  progress: 100,
                  tool_trace: [],
                })),
                { id: 't-partial', title: 'Partial Task', status: 'queued', tool_trace: 'bad', progress: Number.NaN },
              ],
            }),
          );
        }
        if (url.endsWith('/api/ai/artifacts')) {
          return Promise.resolve(
            makeJsonRes({
              artifacts: [
                null,
                { id: 'a-huge', name: 'big.txt', format: null, version: 1, content: hugeText, size_bytes: 24_000 },
              ],
            }),
          );
        }
        if (url.endsWith('/api/ai/skills')) {
          return Promise.resolve(
            makeJsonRes({
              skills: [
                null,
                { id: 's-bad', title: 'Malformed Skill', source: 'user', description: 'test', tools: 'oops', body: hugeText },
              ],
            }),
          );
        }
        if (url.endsWith('/api/ai/automations')) {
          return Promise.resolve(
            makeJsonRes({
              automations: [
                null,
                { id: 'au-bad', name: 'Bad Auto', trigger: 'manual_pipeline', enabled: true, steps: 'oops' },
              ],
            }),
          );
        }
        if (url.endsWith('/api/ai/tools')) {
          // Valid object, missing tools array: countForTab('tools') must not crash.
          return Promise.resolve(makeJsonRes({ schema_version: '1', server: 'test', mcp_compatible: true }));
        }
        if (url.endsWith('/api/ai/proxy')) {
          return Promise.resolve(makeJsonRes({ content: { unexpected: true }, latency_ms: 'nan' }));
        }
        if (url.endsWith('/api/ai/providers/detect')) {
          return Promise.resolve(makeJsonRes(null));
        }
        return Promise.resolve(makeJsonRes(null));
      };

      const modal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl,
        getToolAllowlist: () => getDefaultAiToolAllowlist(),
      });
      document.body.appendChild(modal.el);

      try {
        modal.open('tasks');
        await new Promise((r) => setTimeout(r, 25));

        const tasksCount = modal.el.querySelector('[data-agent-tab="tasks"] .agent-ws-nav-count')?.textContent;
        const toolsCount = modal.el.querySelector('[data-agent-tab="tools"] .agent-ws-nav-count')?.textContent;
        assert.equal(tasksCount, '200', 'tasks list must be bounded to 200');
        assert.equal(toolsCount, '0', 'missing manifest tools array must report 0 instead of throwing');
        const tasksText = modal.el.textContent ?? '';
        assert.ok(tasksText.includes('Partial Task'), 'newest t-partial must be retained by slice(-200)');
        assert.ok(tasksText.includes('Progress 0%'), 'NaN progress must render safely as 0%');
        assert.equal(tasksText.includes('NaN%'), false, 'NaN progress must never render NaN%');

        modal.setTab('artifacts');
        const previewBtn = modal.el.querySelector<HTMLButtonElement>('[data-preview-art="a-huge"]')!;
        previewBtn.click();
        const artPre = modal.el.querySelector('pre.agent-ws-pre')?.textContent ?? '';
        assert.ok(artPre.includes('... (truncated)'), 'huge artifact preview must be truncated');
        assert.ok(artPre.length < 17_000, 'artifact preview must be bounded');

        modal.setTab('skills');
        const skillBtn = modal.el.querySelector<HTMLButtonElement>('[data-view-skill="s-bad"]')!;
        skillBtn.click();
        const skillPre = modal.el.querySelector('pre.agent-ws-pre')?.textContent ?? '';
        assert.ok(skillPre.includes('... (truncated)'), 'huge skill body preview must be truncated');

        modal.setTab('automations');
        assert.ok(modal.el.textContent?.includes('Bad Auto'));

        // Subsequent malformed HTTP 200 list payloads must preserve previously loaded caches & surface error banner.
        malformedRefresh = true;
        await modal.refreshAll();
        assert.equal(
          modal.el.querySelector('[data-agent-tab="tasks"] .agent-ws-nav-count')?.textContent,
          '200',
          'malformed tasks payload must retain cached tasks',
        );
        assert.equal(
          modal.el.querySelector('[data-agent-tab="artifacts"] .agent-ws-nav-count')?.textContent,
          '1',
          'malformed artifacts payload must retain cached artifacts',
        );
        assert.equal(
          modal.el.querySelector('[data-agent-tab="skills"] .agent-ws-nav-count')?.textContent,
          '1',
          'malformed skills payload must retain cached skills',
        );
        assert.equal(
          modal.el.querySelector('[data-agent-tab="automations"] .agent-ws-nav-count')?.textContent,
          '1',
          'malformed automations payload must retain cached automations',
        );
        assert.ok(
          modal.el.querySelector('.agent-ws-status.is-error')?.textContent?.includes('cached state'),
          'malformed list payloads must surface error banner',
        );
        malformedRefresh = false;

        modal.setTab('tools');
        const proxyForm = modal.el.querySelectorAll<HTMLFormElement>('form')[0];
        proxyForm.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!.value = 'hello';
        proxyForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(modal.el.querySelector('.agent-ws-reply'), null, 'non-string proxy content must not crash or render [object Object]');
      } finally {
        modal.destroy();
        (globalThis as Record<string, unknown>).FormData = prevFormData;
      }
    });
  });

  it('retains newest automations past 100/200 entries and guards runAutomation artifact/run notifications', async () => {
    await withDom(async ({ document }) => {
      let autoTotal = 120;
      let runResponse: unknown = {
        ok: true,
        artifact: 'bad',
        run: { summary: 'Completed summary' },
      };
      const notices: Array<{ title: string; body?: string }> = [];

      const makeAutos = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
          id: `auto-${i}`,
          name: `Auto ${i}`,
          trigger: 'manual_pipeline',
          enabled: true,
          require_confirmation: false,
          description: '',
          steps: [{ kind: 'tool', target: 'raycast' }],
        }));

      const fetchImpl: typeof fetch = (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/ai/automations') && method === 'GET') {
          return Promise.resolve(makeJsonRes({ automations: makeAutos(autoTotal) }));
        }
        if (url.includes('/api/ai/automations/') && url.endsWith('/run') && method === 'POST') {
          return Promise.resolve(makeJsonRes(runResponse));
        }
        if (url.endsWith('/api/ai/tasks') && method === 'POST') {
          return Promise.resolve(makeJsonRes({ task: { id: 'task-pre-1' } }, 201));
        }
        if (url.endsWith('/api/ai/tasks')) return Promise.resolve(makeJsonRes({ tasks: [] }));
        if (url.endsWith('/api/ai/artifacts')) return Promise.resolve(makeJsonRes({ artifacts: [] }));
        if (url.endsWith('/api/ai/skills')) return Promise.resolve(makeJsonRes({ skills: [] }));
        if (url.endsWith('/api/ai/tools')) {
          return Promise.resolve(makeJsonRes({ schema_version: '1', server: 'test', mcp_compatible: true, tools: [] }));
        }
        if (url.endsWith('/api/ai/providers/detect')) {
          return Promise.resolve(
            makeJsonRes({
              source: 'env',
              server_env_allowed: false,
              env_keys: { anthropic: false, openai: false, gemini: false, openrouter: false, tng: false },
              local_clis: [],
              ollama: { reachable: false, models: [] },
            }),
          );
        }
        return Promise.resolve(makeJsonRes({ dags: [], active_jobs: [], workers: [] }));
      };

      const modal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl,
        getToolAllowlist: () => getDefaultAiToolAllowlist(),
        onNotify: (title, body) => notices.push({ title, body }),
      });
      document.body.appendChild(modal.el);

      try {
        modal.open('automations');
        await new Promise((r) => setTimeout(r, 25));

        assert.equal(
          modal.el.querySelector('[data-agent-tab="automations"] .agent-ws-nav-count')?.textContent,
          '120',
          'all 120 automations (including newly created ones past 100) must be retained',
        );
        assert.ok(
          modal.el.querySelector('[data-run-auto="auto-119"]'),
          'newly created automation auto-119 must be reachable in the dashboard',
        );

        // Exceeding 200 must keep the newest 200 entries (auto-15..auto-214).
        autoTotal = 215;
        await modal.refreshAll();
        assert.equal(
          modal.el.querySelector('[data-agent-tab="automations"] .agent-ws-nav-count')?.textContent,
          '200',
        );
        assert.equal(modal.el.querySelector('[data-run-auto="auto-0"]'), null);
        assert.ok(
          modal.el.querySelector('[data-run-auto="auto-214"]'),
          'newest automation auto-214 must be retained when list exceeds 200',
        );

        // Guarded runAutomation notification when artifact is malformed string.
        modal.el.querySelector<HTMLButtonElement>('[data-run-auto="auto-214"]')?.click();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(notices.length, 1);
        assert.equal(notices[0].title, 'Ran Auto 214');
        assert.equal(notices[0].body, 'Completed summary');

        // Guarded runAutomation notification when artifact is a valid record.
        runResponse = {
          ok: true,
          artifact: { id: 'a-1', name: 'pipeline.csv', version: 3 },
        };
        modal.el.querySelector<HTMLButtonElement>('[data-run-auto="auto-214"]')?.click();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(notices.length, 2);
        assert.equal(notices[1].body, 'Artifact pipeline.csv v3');
      } finally {
        modal.destroy();
      }
    });
  });
});
