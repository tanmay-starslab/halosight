import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  AstroOrcaPanel,
  buildForkSubgraphRequest,
  collectDownstreamNodeIds,
  computeDagLayers,
  estimateGateResourceImpact,
  resolveKeyboardNextNodeId,
  type WorkflowDag,
} from '../components/AstroOrcaPanel';
import {
  ClusterWorkbenchPanel,
  extractSlurmDagNodes,
  type ClusterStatusResponse,
  type JobLogsResponse,
  type SbatchPreviewResponse,
  type SbatchSubmitResponse,
  type WorkflowDagSlurmProjection,
} from '../components/ClusterWorkbenchPanel';
import { FloatingWindowManager } from '../components/FloatingWindowManager';
import {
  WorkerSupervisorPanel,
  matchWorkerForDagHint,
  type WorkerRecord,
} from '../components/WorkerSupervisorPanel';
import { withDom } from '../test/domHarness';

const LT = String.fromCharCode(60);
const XSS_TAG = `${LT}script>window.__xss=1${LT}/script>`;

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeClusterStatus(overrides: Partial<ClusterStatusResponse> = {}): ClusterStatusResponse {
  return {
    slurm_available: true,
    binaries: { squeue: true, sinfo: true, sacct: true, sbatch: true, scancel: true },
    hostname: 'compute01',
    cpu_cores: 32,
    ram_total_mb: 262144,
    ram_available_mb: 196608,
    workspace_jobs_dir: '/tmp/slurm_jobs',
    partitions: [
      {
        name: 'htc',
        is_default: true,
        availability: 'up',
        timelimit: '04:00:00',
        nodes: 16,
        idle_nodes: 8,
        state: 'mix',
        cpus_per_node: '64',
        memory_mb: '256000',
        gres: 'none',
      },
      {
        name: 'gpu',
        availability: 'up',
        timelimit: '1-00:00:00',
        nodes: 4,
        idle_nodes: 2,
        state: 'idle',
        cpus_per_node: '64',
        memory_mb: '512000',
        gres: 'gpu:a100:4',
      },
    ],
    active_jobs: [
      {
        job_id: '7001',
        name: 'yt_proj',
        partition: 'htc',
        state: 'RUNNING',
        elapsed: '00:05:00',
        timelimit: '02:00:00',
        nodes: 1,
        cpus: 8,
        nodelist_or_reason: 'c01',
        log_available: true,
      },
    ],
    warnings: [],
    ...overrides,
  };
}

function makeWorker(overrides: Partial<WorkerRecord> = {}): WorkerRecord {
  return {
    id: 'worker-alpha',
    name: 'voigt-runner',
    role: 'spectrum_analyst',
    kind: 'python_science',
    workdir: '/tmp/slots/worker-alpha',
    status: 'running',
    heartbeat_ms: 1700000000000,
    heartbeat_age_ms: 1200,
    created_at_ms: 1699999990000,
    finished_at_ms: null,
    exit_code: null,
    error: null,
    pid: 1234,
    command_preview: 'python3 -m platform',
    stdout_tail: ['worker started'],
    artifacts: [],
    messages: [],
    ...overrides,
  };
}

function makeOrcaDag(overrides: Partial<WorkflowDag> = {}): WorkflowDag {
  return {
    id: 'dag-01',
    name: 'CGM Test DAG',
    description: 'Offline DAG test fixture',
    template_id: 'tpl-1',
    execution_mode: 'simulated',
    status: 'waiting_approval',
    worker_state: 'waiting_approval',
    topological_order: ['n1', 'n2'],
    ready_nodes: [],
    execution_log: [],
    created_at_ms: 1000,
    updated_at_ms: 2000,
    edges: [{ from: 'n1', to: 'n2', artifact_key: 'spec' }],
    nodes: [
      {
        id: 'n1',
        label: 'Ray Extract',
        tool: 'yt',
        role: 'extractor',
        description: 'Extract sightline',
        params: { impact_kpc: 30 },
        execution_target: 'local',
        status: 'completed',
        worker_state: 'completed',
        input_artifacts: [],
        output_artifact: {
          id: 'out-1',
          node_id: 'n1',
          name: 'ray.json',
          kind: 'ray',
          mime_type: 'application/json',
          summary: 'ok',
          payload: { ok: true },
          produced_at_ms: 1500,
        },
      },
      {
        id: 'n2',
        label: 'Slurm Posterior',
        tool: 'prospector',
        role: 'sampler',
        description: 'Run posterior',
        params: {},
        execution_target: 'slurm',
        slurm_spec: {
          partition: 'htc',
          cpus: 8,
          mem_gb: 32,
          gpus: 0,
          walltime: '02:00:00',
          toolkit: 'prospector',
        },
        slurm_status: 'preview_ready',
        status: 'pending_approval',
        worker_state: 'waiting_approval',
        approval_gate: {
          required: true,
          prompt: 'Confirm allocation',
          status: 'pending',
        },
        input_artifacts: [],
        output_artifact: {
          id: 'out-2',
          node_id: 'n2',
          name: 'job.sbatch',
          kind: 'slurm_sbatch_preview',
          mime_type: 'text/plain',
          summary: 'preview',
          payload: { script: '#!/usr/bin/env bash\n#SBATCH --partition=htc\n' },
          produced_at_ms: 1800,
        },
      },
    ],
    ...overrides,
  };
}

describe('ClusterWorkbenchPanel hardening & accessibility', () => {
  it('enforces destroyed lifecycle guards, avoids stale finally races, and skips post-unmount status refreshes', async () => {
    await withDom(async ({ document }) => {
      let statusCalls = 0;
      let submitResolve!: (r: Response) => void;
      let staleStatusResolve!: (r: Response) => void;
      let freshStatusResolve!: (r: Response) => void;
      let fetchCallsAfterDestroy = 0;
      let destroyed = false;
      const notifications: string[] = [];

      const previewPayload: SbatchPreviewResponse = {
        toolkit: 'yt',
        job_name: 'halosight_yt',
        partition: 'htc',
        nodes: 1,
        cpus_per_task: 16,
        mem_gb: 64,
        gpus: 0,
        walltime: '02:00:00',
        output_dir: '/tmp/slurm_jobs',
        script_filename: 'halosight_yt.sbatch',
        script: '#!/usr/bin/env bash\n',
        estimated_command: 'python3 -m yt',
        warnings: [],
      };
      const submitPayload: SbatchSubmitResponse = {
        job_id: '8888',
        job_name: 'halosight_yt',
        toolkit: 'yt',
        script_path: '/tmp/slurm_jobs/halosight_yt.sbatch',
        log_path: '/tmp/slurm_jobs/8888.out',
        err_path: '/tmp/slurm_jobs/8888.err',
        script: previewPayload.script,
      };

      const fetchImpl: typeof fetch = (input) => {
        if (destroyed) fetchCallsAfterDestroy += 1;
        const url = String(input);
        if (url.endsWith('/api/cluster/status')) {
          statusCalls += 1;
          if (statusCalls === 1) {
            // Intentionally ignore signal to verify controller-identity race guard
            return new Promise<Response>((r) => {
              staleStatusResolve = r;
            });
          }
          if (statusCalls === 2) {
            return new Promise<Response>((r) => {
              freshStatusResolve = r;
            });
          }
          return Promise.resolve(makeJsonResponse(makeClusterStatus()));
        }
        if (url.endsWith('/api/orchestrator/dags')) {
          return Promise.resolve(makeJsonResponse({ dags: [] }));
        }
        if (url.endsWith('/api/cluster/sbatch/preview')) {
          return Promise.resolve(makeJsonResponse(previewPayload));
        }
        if (url.endsWith('/api/cluster/sbatch/submit')) {
          return new Promise<Response>((r) => {
            submitResolve = r;
          });
        }
        return Promise.resolve(makeJsonResponse({}));
      };

      const host = document.createElement('div');
      document.body.appendChild(host);
      const panel = new ClusterWorkbenchPanel({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl,
        onNotify: (t) => notifications.push(t),
      });

      panel.mount(host);
      // Launch second status request while first ignores abort signal
      const pFresh = panel.refreshStatus();
      staleStatusResolve(makeJsonResponse(makeClusterStatus({ hostname: 'stale-host' })));
      await Promise.resolve();
      const refreshBtn = host.querySelector<HTMLButtonElement>('[data-cluster-refresh]');
      assert.equal(refreshBtn?.disabled, true, 'stale status finally must not clear newer loadingStatus');

      freshStatusResolve(makeJsonResponse(makeClusterStatus({ hostname: 'fresh-host' })));
      await pFresh;
      assert.ok(host.textContent?.includes('fresh-host'));
      assert.equal(host.textContent?.includes('stale-host'), false);

      // Submit while mounted, then unmount before submit resolves -> must NOT fire extra status refresh
      await panel.requestPreview();
      const confirmCb = host.querySelector<HTMLInputElement>('[data-cluster-confirm-check]')!;
      confirmCb.checked = true;
      confirmCb.dispatchEvent(new Event('change', { bubbles: true }));
      const submitPromise = panel.submitBatchJob();
      const statusCallsBeforeSubmitResolve = statusCalls;
      panel.unmount();
      submitResolve(makeJsonResponse(submitPayload));
      await submitPromise;
      assert.equal(
        statusCalls,
        statusCallsBeforeSubmitResolve,
        'submitBatchJob resolving after unmount must not trigger refreshStatus',
      );

      // Destroy blocks future mount/network calls
      panel.destroy();
      destroyed = true;
      panel.mount(host);
      assert.equal(panel.isMountedIn(host), false);
      await panel.refreshStatus();
      await panel.requestPreview();
      await panel.submitBatchJob();
      await panel.cancelJob('7001');
      await panel.loadJobLogs('7001');
      panel.focusDagNode({
        dagId: 'd1',
        dagName: 'D1',
        nodeId: 'n1',
        nodeLabel: 'N1',
        slurmJobId: '7001',
      });
      assert.equal(fetchCallsAfterDestroy, 0, 'destroyed panel must not issue network calls');
    });
  });

  it('guards malformed payloads, truncates huge logs, redacts secrets, escapes HTML, and handles extractSlurmDagNodes safely', async () => {
    await withDom(async ({ document }) => {
      const malformedDags = [
        null,
        {},
        { id: 'd1', name: 'Bad', nodes: 'not-an-array' },
        { id: 'd2', name: 'Good', nodes: [null, { id: 'n1', label: 'N1', tool: 'yt', status: 'pending', execution_target: 'slurm' }] },
      ] as unknown as WorkflowDagSlurmProjection[];
      const extracted = extractSlurmDagNodes(malformedDags);
      assert.equal(extracted.length, 1);
      assert.equal(extracted[0].dagId, 'd2');
      assert.deepEqual(extractSlurmDagNodes(null as unknown as WorkflowDagSlurmProjection[]), []);

      const secretBearer = 'Bearer ' + 'sample-auth-val-123';
      const secretQuery = 'token=' + 'sample-query-val-456';
      const secretUrl = 'https://demo:' + 'sample-pw' + '@example.invalid/api';
      const secretKv = 'api_key=' + 'sample-kv-val-789';
      let mode: 'bad_preview' | 'bad_submit' | 'huge_logs' | 'secret_error' = 'bad_preview';

      const fetchImpl: typeof fetch = (input) => {
        const url = String(input);
        if (url.endsWith('/api/cluster/status')) {
          if (mode === 'secret_error') {
            return Promise.resolve(
              makeJsonResponse(
                {
                  error: `Auth failed\n\t${secretBearer} ${secretUrl}?${secretQuery} ${secretKv} ${XSS_TAG}`,
                },
                401,
              ),
            );
          }
          return Promise.resolve(
            makeJsonResponse(
              makeClusterStatus({
                hostname: `node-${XSS_TAG}`,
                recent_jobs: 'bad' as unknown as ClusterStatusResponse['recent_jobs'],
              }),
            ),
          );
        }
        if (url.endsWith('/api/orchestrator/dags')) {
          return Promise.resolve(makeJsonResponse({ dags: [] }));
        }
        if (url.endsWith('/api/cluster/sbatch/preview')) {
          if (mode === 'bad_preview') {
            return Promise.resolve(makeJsonResponse({ warnings: 'bad' }));
          }
          return Promise.resolve(
            makeJsonResponse({
              toolkit: 'yt',
              job_name: 'halosight_yt',
              partition: 'htc',
              nodes: 1,
              cpus_per_task: 16,
              mem_gb: 64,
              gpus: 0,
              walltime: '02:00:00',
              output_dir: '/tmp',
              script_filename: '',
              script: '#!/usr/bin/env bash\n',
              estimated_command: 'yt',
              warnings: 'not-an-array',
            }),
          );
        }
        if (url.endsWith('/api/cluster/sbatch/submit')) {
          return Promise.resolve(makeJsonResponse({}));
        }
        if (url.includes('/logs')) {
          const logs: JobLogsResponse = {
            job_id: '7001',
            stdout_path: '/tmp/7001.out',
            stderr_path: null,
            stdout: 'HEAD-' + 'A'.repeat(70_000) + '-TAIL-OK',
            stderr: null as unknown as string,
            stdout_truncated: true,
            stderr_truncated: false,
            tail_lines: 200,
          };
          return Promise.resolve(makeJsonResponse(logs));
        }
        return Promise.resolve(makeJsonResponse({}));
      };

      const host = document.createElement('div');
      document.body.appendChild(host);
      const panel = new ClusterWorkbenchPanel({ fetchImpl });

      try {
        panel.mount(host);
        await panel.refreshStatus();
        assert.equal(host.querySelectorAll('script').length, 0, 'hostname must never create script element');
        assert.ok(host.textContent?.includes(XSS_TAG), 'escaped tag must render as literal text');

        // Preview missing script field errors safely
        await panel.requestPreview();
        assert.ok(host.querySelector('[role="alert"]')?.textContent?.includes('Invalid sbatch preview'));

        // Preview with malformed warnings/script_filename normalizes safely
        mode = 'bad_submit';
        await panel.requestPreview();
        assert.equal(panel.hasCurrentPreview(), true);
        assert.ok(host.textContent?.includes('job.sbatch'));

        // Submit missing job_id errors safely
        const cb = host.querySelector<HTMLInputElement>('[data-cluster-confirm-check]')!;
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        await panel.submitBatchJob();
        assert.ok(host.textContent?.includes('Invalid sbatch submit'));

        // Huge logs are tail-truncated and missing stderr is coerced cleanly
        mode = 'huge_logs';
        await panel.loadJobLogs('7001');
        const stdoutPre = host.querySelector<HTMLElement>('[aria-label="Job stdout log"]')!;
        assert.ok(stdoutPre.textContent?.includes('... (truncated)'));
        assert.ok(stdoutPre.textContent?.includes('TAIL-OK'));
        assert.ok((stdoutPre.textContent?.length ?? 0) < 65_000);

        // Error secrets & control chars are redacted and HTML is escaped
        mode = 'secret_error';
        await panel.refreshStatus();
        const alertText = host.querySelector('[role="alert"]')?.textContent ?? '';
        assert.ok(alertText.includes('[redacted]'));
        assert.equal(alertText.includes('sample-auth-val-123'), false);
        assert.equal(alertText.includes('sample-query-val-456'), false);
        assert.equal(alertText.includes('sample-pw'), false);
        assert.equal(alertText.includes('sample-kv-val-789'), false);
        assert.equal(host.querySelectorAll('script').length, 0);
      } finally {
        panel.destroy();
      }
    });
  });

  it('provides keyboard/ARIA semantics for partitions, tables, log viewer, and confirm checkbox tooltip', async () => {
    await withDom(async ({ document }) => {
      let requestedLogId = '';
      const fetchImpl: typeof fetch = (input) => {
        const url = String(input);
        if (url.endsWith('/api/cluster/status')) {
          return Promise.resolve(makeJsonResponse(makeClusterStatus()));
        }
        if (url.endsWith('/api/orchestrator/dags')) {
          return Promise.resolve(makeJsonResponse({ dags: [] }));
        }
        if (url.endsWith('/api/cluster/sbatch/preview')) {
          return Promise.resolve(
            makeJsonResponse({
              toolkit: 'yt',
              job_name: 'halosight_yt',
              partition: 'gpu',
              nodes: 1,
              cpus_per_task: 16,
              mem_gb: 64,
              gpus: 0,
              walltime: '02:00:00',
              output_dir: '/tmp',
              script_filename: 'job.sbatch',
              script: '#!/usr/bin/env bash\n',
              estimated_command: 'yt',
              warnings: ['Verify GPU count'],
            }),
          );
        }
        if (url.includes('/api/cluster/jobs/') && url.includes('/logs')) {
          requestedLogId = url.split('/jobs/')[1].split('/logs')[0];
          return Promise.resolve(
            makeJsonResponse({
              job_id: requestedLogId,
              stdout_path: '/tmp/out',
              stderr_path: '/tmp/err',
              stdout: 'ok',
              stderr: '',
              stdout_truncated: false,
              stderr_truncated: false,
              tail_lines: 200,
            }),
          );
        }
        return Promise.resolve(makeJsonResponse({}));
      };

      const host = document.createElement('div');
      document.body.appendChild(host);
      const panel = new ClusterWorkbenchPanel({ fetchImpl });

      try {
        panel.mount(host);
        await panel.refreshStatus();

        // Partition rows expose aria-pressed and toggle on Enter
        const htcRow = host.querySelector<HTMLElement>('[data-cluster-pick-part="htc"]')!;
        const gpuRow = host.querySelector<HTMLElement>('[data-cluster-pick-part="gpu"]')!;
        assert.equal(htcRow.getAttribute('aria-pressed'), 'true');
        assert.equal(gpuRow.getAttribute('aria-pressed'), 'false');
        gpuRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        assert.equal(
          host.querySelector('[data-cluster-pick-part="gpu"]')?.getAttribute('aria-pressed'),
          'true',
        );

        // Table headers carry scope="col"
        const ths = host.querySelectorAll('th');
        assert.ok(ths.length > 0);
        for (const th of ths) {
          assert.equal(th.getAttribute('scope'), 'col');
        }

        // Preview warnings carry role="status" and confirm checkbox updates submit tooltip
        await panel.requestPreview();
        const notice = host.querySelector('[data-cluster-preview-box] .cluster-wb-notice');
        assert.equal(notice?.getAttribute('role'), 'status');
        const cb = host.querySelector<HTMLInputElement>('[data-cluster-confirm-check]')!;
        const submitBtn = host.querySelector<HTMLButtonElement>('[data-cluster-submit-btn]')!;
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(submitBtn.disabled, false);
        assert.ok(submitBtn.getAttribute('data-tooltip')?.includes('submit'));
        cb.checked = false;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(submitBtn.disabled, true);
        assert.ok(submitBtn.getAttribute('data-tooltip')?.includes('Confirm'));

        // Enter in Job ID input triggers loadJobLogs and log panes are keyboard-focusable log regions
        const logInput = host.querySelector<HTMLInputElement>('[data-cluster-log-job-id]')!;
        logInput.value = '7001';
        logInput.dispatchEvent(new Event('input', { bubbles: true }));
        logInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(requestedLogId, '7001');
        const stdoutPane = host.querySelector<HTMLElement>('[aria-label="Job stdout log"]')!;
        const stderrPane = host.querySelector<HTMLElement>('[aria-label="Job stderr log"]')!;
        assert.equal(stdoutPane.tabIndex, 0);
        assert.equal(stdoutPane.getAttribute('role'), 'log');
        assert.equal(stderrPane.tabIndex, 0);
        assert.equal(stderrPane.getAttribute('role'), 'log');
      } finally {
        panel.destroy();
      }
    });
  });
});

describe('WorkerSupervisorPanel hardening & accessibility', () => {
  it('stays resilient when /api/workers/health rejects, guards blank worker IDs, and redacts secrets / escapes HTML', async () => {
    await withDom(async ({ document }) => {
      const secretBearer = 'Bearer ' + 'sample-worker-auth-01';
      const secretQuery = 'api_key=' + 'sample-worker-key-02';
      let mode: 'health_reject' | 'api_error' | 'network_throw' = 'health_reject';
      let killFetches = 0;
      let msgFetches = 0;

      const fetchFn: typeof fetch = (input) => {
        const url = String(input);
        if (url.includes('/kill')) {
          killFetches += 1;
          return Promise.resolve(makeJsonResponse({}));
        }
        if (url.includes('/message')) {
          msgFetches += 1;
          return Promise.resolve(makeJsonResponse({}));
        }
        if (url.endsWith('/api/workers/health')) {
          return Promise.reject(new Error('health endpoint down'));
        }
        if (mode === 'api_error') {
          return Promise.resolve(
            makeJsonResponse({ error: `Denied ${secretBearer} ${secretQuery} ${XSS_TAG}` }, 403),
          );
        }
        if (mode === 'network_throw') {
          return Promise.reject(
            new Error(`Fetch https://demo:sample-pw@example.invalid/api?token=sample-tok-03 failed`),
          );
        }
        return Promise.resolve(
          makeJsonResponse({
            workers: [
              makeWorker({
                name: `w-${XSS_TAG}`,
                error: `Err ${secretBearer} ${secretQuery}`,
                stdout_tail: [`line-${XSS_TAG}`],
                messages: [
                  {
                    id: 'm1',
                    sender: 'sup',
                    recipient: 'worker-alpha',
                    body: `msg-${XSS_TAG}`,
                    timestamp_ms: 1,
                    delivered: true,
                  },
                ],
              }),
            ],
          }),
        );
      };

      const host = document.createElement('div');
      document.body.appendChild(host);
      const panel = new WorkerSupervisorPanel({ fetchFn, pollIntervalMs: 0 });

      try {
        panel.mount(host);
        await new Promise((r) => setTimeout(r, 20));

        // Health rejection must not block worker list rendering
        assert.equal(panel.getWorkers().length, 1);
        assert.equal(host.querySelector('[data-worker-banner-alert]'), null);
        assert.equal(host.querySelectorAll('script').length, 0);
        assert.ok(host.textContent?.includes(XSS_TAG));

        // Detail error box is role="alert" and redacted
        const detailErr = host.querySelector('[data-worker-detail-error="worker-alpha"]')!;
        assert.equal(detailErr.getAttribute('role'), 'alert');
        assert.ok(detailErr.textContent?.includes('[redacted]'));
        assert.equal(detailErr.textContent?.includes('sample-worker-auth-01'), false);
        assert.equal(detailErr.textContent?.includes('sample-worker-key-02'), false);

        // Blank IDs do not issue fetches
        assert.equal(await panel.killWorker('   '), false);
        assert.equal(await panel.sendMessage('   ', 'sup', 'hello'), false);
        assert.equal(killFetches, 0);
        assert.equal(msgFetches, 0);
        assert.equal(matchWorkerForDagHint(null as unknown as WorkerRecord[], {}), null);

        // API error & network throw redact tokens and credentials
        mode = 'api_error';
        await panel.refreshAll(false);
        const apiAlert = host.querySelector('[data-worker-banner-alert]')?.textContent ?? '';
        assert.ok(apiAlert.includes('[redacted]'));
        assert.equal(apiAlert.includes('sample-worker-auth-01'), false);
        assert.equal(apiAlert.includes('sample-worker-key-02'), false);

        mode = 'network_throw';
        await panel.refreshAll(false);
        const netAlert = host.querySelector('[data-worker-banner-alert]')?.textContent ?? '';
        assert.ok(netAlert.includes('[redacted]'));
        assert.equal(netAlert.includes('sample-pw'), false);
        assert.equal(netAlert.includes('sample-tok-03'), false);
      } finally {
        panel.destroy();
      }
    });
  });

  it('supports Escape close with focus return on Spawn dialog, aria-expanded, and accessible log regions', async () => {
    await withDom(async ({ document }) => {
      const fetchFn: typeof fetch = (input) => {
        if (String(input).endsWith('/api/workers')) {
          return Promise.resolve(makeJsonResponse({ workers: [makeWorker()] }));
        }
        return Promise.resolve(makeJsonResponse({ ok: true, stalled: 0 }));
      };

      const host = document.createElement('div');
      document.body.appendChild(host);
      const panel = new WorkerSupervisorPanel({ fetchFn, pollIntervalMs: 0 });

      try {
        panel.mount(host);
        await new Promise((r) => setTimeout(r, 20));

        const spawnBtn = host.querySelector<HTMLButtonElement>('[data-worker-open-spawn]')!;
        assert.equal(spawnBtn.getAttribute('aria-expanded'), 'false');
        spawnBtn.click();
        assert.equal(
          host.querySelector('[data-worker-open-spawn]')?.getAttribute('aria-expanded'),
          'true',
        );

        const dialog = host.querySelector<HTMLElement>('[data-worker-spawn-dialog]')!;
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(host.querySelector('[data-worker-spawn-dialog]'), null);
        const spawnBtnAfter = host.querySelector<HTMLButtonElement>('[data-worker-open-spawn]')!;
        assert.equal(spawnBtnAfter.getAttribute('aria-expanded'), 'false');
        assert.equal(document.activeElement, spawnBtnAfter);

        const logPre = host.querySelector<HTMLElement>('[data-worker-log-tail]')!;
        assert.equal(logPre.tabIndex, 0);
        assert.equal(logPre.getAttribute('role'), 'log');
        assert.ok(logPre.getAttribute('aria-label'));

        const feed = host.querySelector<HTMLElement>('[data-worker-message-feed]')!;
        assert.equal(feed.getAttribute('role'), 'log');
        assert.equal(feed.getAttribute('aria-live'), 'polite');
        assert.ok(feed.getAttribute('aria-label'));

        // focusForDagNode after destroy is a no-op
        panel.destroy();
        panel.focusForDagNode({ nodeId: 'after-destroy', tool: 'yt' });
        assert.equal(panel.getFocusHint(), null);
      } finally {
        panel.destroy();
      }
    });
  });
});

describe('AstroOrcaPanel hardening & accessibility', () => {
  it('guards lifecycle after destroy, cleans up failed floatStudio, bounds DAG size, handles circular params, and sanitizes SVG marker IDs', async () => {
    await withDom(async ({ document }) => {
      const circular: Record<string, unknown> = { label: 'self' };
      circular.self = circular;

      const weirdDag = makeOrcaDag({
        id: 'dag (weird)#1',
        name: `DAG ${XSS_TAG}`,
        nodes: [
          ...makeOrcaDag().nodes.map((n, idx) =>
            idx === 1 ? { ...n, label: `Gate ${XSS_TAG}`, params: { cyclic: circular } } : n,
          ),
          ...Array.from({ length: 220 }, (_, i) => ({
            id: `extra-${i}`,
            label: `Extra ${i}`,
            tool: 'yt',
            role: 'worker',
            description: '',
            params: {},
            status: 'pending' as const,
            worker_state: 'idle' as const,
            input_artifacts: [],
          })),
        ],
        edges: [
          { from: 'n1', to: 'n2', artifact_key: 'spec' },
          ...Array.from({ length: 520 }, (_, i) => ({
            from: `extra-${i % 10}`,
            to: `extra-${(i % 10) + 1}`,
          })),
        ],
      });

      const secretErr = 'Bad auth Bearer sample-orca-tok-01 https://u:sample-pw@example.invalid?token=sample-qt-02';
      let failErrors = false;
      const fetchImpl: typeof fetch = (input) => {
        const url = String(input);
        if (failErrors) {
          return Promise.resolve(makeJsonResponse({ error: `${secretErr} ${XSS_TAG}` }, 500));
        }
        if (url.endsWith('/api/orchestrator/templates')) {
          return Promise.resolve(makeJsonResponse({ templates: [] }));
        }
        if (url.endsWith('/api/orchestrator/dags')) {
          // Return an object response via json() so the circular param reaches AstroOrcaPanel without JSON.stringify throwing in the mock
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ dags: [weirdDag] }),
          } as unknown as Response);
        }
        return Promise.resolve(makeJsonResponse({}));
      };

      const throwingManager = {
        openWindow() {
          throw new Error('window open failed');
        },
      } as unknown as FloatingWindowManager;

      const host = document.createElement('div');
      document.body.appendChild(host);
      const panel = new AstroOrcaPanel({
        fetchImpl,
        floatingWindowManager: throwingManager,
      });

      try {
        panel.mount(host);
        await panel.refresh();

        // Bounds enforced and circular param rendered without crashing
        assert.equal(panel.getDags()[0].nodes.length, 200);
        assert.equal(panel.getDags()[0].edges.length, 500);
        assert.ok(host.textContent?.includes('[Unserializable payload]'));
        assert.equal(host.querySelectorAll('script').length, 0);

        // SVG marker IDs contain only safe identifier characters and match marker-end references
        const marker = host.querySelector('svg marker');
        assert.ok(marker);
        const markerId = marker.getAttribute('id') ?? '';
        assert.match(markerId, /^[A-Za-z0-9_-]+$/);
        const edge = host.querySelector('[data-orca-edge="n1->n2"]')!;
        const markerEnd = edge.getAttribute('marker-end') ?? '';
        assert.ok(markerEnd.includes('orca-arrow-active-dag__weird__1'));

        // Keyboard-focusable graph canvas and scrollable pre regions
        const graphViewport = host.querySelector<HTMLElement>('[data-orca-graph]')!;
        assert.equal(graphViewport.tabIndex, 0);
        const sbatchPre = host.querySelector<HTMLElement>('[data-orca-gate-sbatch-preview="n2"]')!;
        assert.equal(sbatchPre.tabIndex, 0);
        assert.ok(sbatchPre.getAttribute('aria-label'));
        const artifactPre = host.querySelector<HTMLElement>('[data-orca-artifact-preview="out-2"]')!;
        assert.equal(artifactPre.tabIndex, 0);
        assert.ok(artifactPre.getAttribute('aria-label'));

        // Focus & cursor preserved on gate note input across re-render
        const noteInput = host.querySelector<HTMLInputElement>('[data-orca-banner-note="n2"]')!;
        noteInput.value = 'review note';
        noteInput.dispatchEvent(new Event('input', { bubbles: true }));
        noteInput.focus();
        noteInput.setSelectionRange(2, 6);
        panel.render();
        const noteAfter = host.querySelector<HTMLInputElement>('[data-orca-banner-note="n2"]')!;
        assert.equal(document.activeElement, noteAfter);
        assert.equal(noteAfter.selectionStart, 2);
        assert.equal(noteAfter.selectionEnd, 6);

        // Throwing openWindow leaves floating state clean
        assert.throws(() => panel.floatStudio(), /window open failed/);
        assert.equal(panel.isFloated(), false);

        // Error secrets redacted and XSS escaped
        failErrors = true;
        await panel.refresh();
        const errText = host.querySelector('[role="alert"]')?.textContent ?? '';
        assert.ok(errText.includes('[redacted]'));
        assert.equal(errText.includes('sample-orca-tok-01'), false);
        assert.equal(errText.includes('sample-pw'), false);
        assert.equal(errText.includes('sample-qt-02'), false);
        assert.equal(host.querySelectorAll('script').length, 0);

        // Destroy blocks future mount and floatStudio
        panel.destroy();
        assert.equal(panel.isMountedIn(host), false);
        assert.equal(panel.floatStudio(), null);
        const sentinel = document.createElement('span');
        sentinel.textContent = 'untouched';
        host.innerHTML = '';
        host.appendChild(sentinel);
        panel.mount(host);
        assert.equal(host.textContent, 'untouched');
      } finally {
        panel.destroy();
      }
    });
  });

  it('safely handles malformed DAG objects in exported pure helpers', () => {
    const partialDag = { id: 'p', name: 'Partial' } as unknown as WorkflowDag;
    assert.deepEqual(collectDownstreamNodeIds(partialDag, 'n1'), ['n1']);
    assert.equal(buildForkSubgraphRequest(partialDag, 'n1'), null);
    assert.equal(
      estimateGateResourceImpact(partialDag, {
        id: 'g',
        label: 'Gate',
        tool: 'yt',
        role: 'r',
        description: '',
        params: {},
        status: 'pending_approval',
        worker_state: 'waiting_approval',
        input_artifacts: [],
      }).downstreamNodeCount,
      0,
    );
    const layout = computeDagLayers(makeOrcaDag());
    assert.equal(resolveKeyboardNextNodeId(layout, partialDag, 'n1', 'ArrowRight'), 'n2');
    assert.equal(resolveKeyboardNextNodeId(layout, partialDag, 'n2', 'ArrowLeft'), 'n1');
  });

  it('preserves UI taste invariants across all three panel sources', () => {
    const files = [
      'components/ClusterWorkbenchPanel.ts',
      'components/WorkerSupervisorPanel.ts',
      'components/AstroOrcaPanel.ts',
    ];
    for (const rel of files) {
      const code = readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');
      assert.equal(code.includes('\u00b7'), false, `${rel} must not contain middle-dot separators`);
      assert.equal(code.includes('\u2022'), false, `${rel} must not contain bullet separators`);
      assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(code), false, `${rel} must not contain emojis`);
      assert.equal(/(?<![A-Za-z0-9_-])title\s*=\s*["'`]/.test(code), false, `${rel} must not contain raw title=`);
      assert.equal(/data-tip=/.test(code), false, `${rel} must not use data-tip`);
      assert.ok(code.includes('data-tooltip'), `${rel} must use unified data-tooltip`);
    }
  });
});
