import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  AstroOrcaPanel,
  computeDagLayers,
  countPendingApprovals,
  extractNodeSbatchPreview,
  formatNodeStatusLabel,
  formatSlurmResourceSummary,
  formatWorkerStateLabel,
  isSlurmTargetedNode,
  type DagTemplate,
  type NodeSlurmStatusResponse,
  type WorkflowDag,
} from '../AstroOrcaPanel';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function sampleDag(): WorkflowDag {
  return {
    id: 'dag-0001',
    name: 'CGM Sightline-to-Voigt-to-CLOUDY Pipeline',
    description: 'End-to-end CGM sightline pipeline',
    template_id: 'cgm-sightline-voigt-cloudy',
    status: 'waiting_approval',
    worker_state: 'waiting_approval',
    topological_order: [
      'yt-ray',
      'trident-cos',
      'voigtfit-components',
      'cloudy-ionization',
      'publication-figure',
    ],
    ready_nodes: [],
    execution_log: [
      {
        timestamp_ms: 1000,
        node_id: 'voigtfit-components',
        event: 'pending_approval',
        message: 'Paused at approval gate',
      },
    ],
    created_at_ms: 1000,
    updated_at_ms: 1000,
    edges: [
      { from: 'yt-ray', to: 'trident-cos', artifact_key: 'sightline_ray_profile' },
      { from: 'trident-cos', to: 'voigtfit-components', artifact_key: 'synthetic_cos_spectrum' },
      { from: 'voigtfit-components', to: 'cloudy-ionization', artifact_key: 'voigt_component_table' },
      { from: 'voigtfit-components', to: 'publication-figure', artifact_key: 'voigt_overlay_curves' },
      { from: 'cloudy-ionization', to: 'publication-figure', artifact_key: 'cloudy_posterior_contours' },
    ],
    nodes: [
      {
        id: 'yt-ray',
        label: 'yt LightRay Extraction',
        tool: 'yt',
        role: 'Simulation Ray Worker',
        description: 'Cast sightline',
        params: {},
        status: 'completed',
        worker_state: 'completed',
        approval_gate: null,
        input_artifacts: [],
        output_artifact: {
          id: 'art-1',
          node_id: 'yt-ray',
          name: 'yt-ray-profile.json',
          kind: 'ray_profile',
          mime_type: 'application/json',
          summary: 'Extracted ray profile',
          payload: { cells: 240 },
          produced_at_ms: 1000,
        },
      },
      {
        id: 'trident-cos',
        label: 'Trident COS Spectrum',
        tool: 'trident',
        role: 'Synthetic Spectrograph Worker',
        description: 'Synthesize COS spectrum',
        params: {},
        status: 'completed',
        worker_state: 'completed',
        approval_gate: null,
        input_artifacts: [],
        output_artifact: null,
      },
      {
        id: 'voigtfit-components',
        label: 'VoigtFit Components',
        tool: 'voigtfit',
        role: 'Line Profile Fitter',
        description: 'Fit Voigt components',
        params: {},
        status: 'pending_approval',
        worker_state: 'waiting_approval',
        approval_gate: {
          required: true,
          prompt: 'Review Voigt components before CLOUDY inversion.',
          status: 'pending',
        },
        input_artifacts: [],
        output_artifact: null,
      },
      {
        id: 'cloudy-ionization',
        label: 'CLOUDY Ionization Model',
        tool: 'cloudy',
        role: 'Photoionization Solver',
        description: 'Run CLOUDY inversion',
        params: {},
        status: 'pending',
        worker_state: 'idle',
        approval_gate: null,
        input_artifacts: [],
        output_artifact: null,
      },
      {
        id: 'publication-figure',
        label: 'Publication Figure',
        tool: 'figure',
        role: 'Publication Composer',
        description: 'Assemble figure',
        params: {},
        status: 'pending',
        worker_state: 'idle',
        approval_gate: null,
        input_artifacts: [],
        output_artifact: null,
      },
    ],
  };
}

describe('AstroOrcaPanel (Phase A5 Multi-Agent Science DAG Orchestrator)', () => {
  it('computes left-to-right topological DAG layers respecting longest-path depth', () => {
    const dag = sampleDag();
    const layout = computeDagLayers(dag);

    assert.equal(layout.nodes.length, 5);
    assert.equal(layout.layerCount, 5);
    assert.equal(layout.byId.get('yt-ray')?.layer, 0);
    assert.equal(layout.byId.get('trident-cos')?.layer, 1);
    assert.equal(layout.byId.get('voigtfit-components')?.layer, 2);
    assert.equal(layout.byId.get('cloudy-ionization')?.layer, 3);
    // publication-figure depends on both voigtfit-components (layer 2) and cloudy-ionization (layer 3)
    assert.equal(layout.byId.get('publication-figure')?.layer, 4);
    assert.ok(layout.width > 1000, 'layout width should span all 5 layers');
    assert.ok(layout.height >= 144, 'layout height should fit node card plus padding');
  });

  it('formats worker states, node statuses, and pending approval counts accurately', () => {
    const dag = sampleDag();
    assert.equal(countPendingApprovals(dag), 1);
    assert.equal(countPendingApprovals(null), 0);
    assert.equal(formatWorkerStateLabel('waiting_approval'), 'Waiting Approval');
    assert.equal(formatWorkerStateLabel('completed'), 'Completed');
    assert.equal(formatNodeStatusLabel('pending_approval'), 'Pending Approval');
    assert.equal(formatNodeStatusLabel('rejected'), 'Rejected');
  });

  it('drives orchestrator API lifecycle (templates, create, run, approve, cancel) via fetch', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const templates: DagTemplate[] = [
      {
        id: 'cgm-sightline-voigt-cloudy',
        name: 'CGM Sightline-to-Voigt-to-CLOUDY Pipeline',
        domain: 'CGM Spectroscopy',
        description: 'Starter pipeline',
        nodes: [],
        edges: [],
      },
    ];
    const dag = sampleDag();
    const completedDag: WorkflowDag = {
      ...dag,
      status: 'completed',
      worker_state: 'completed',
      nodes: dag.nodes.map((n) => ({
        ...n,
        status: 'completed',
        worker_state: 'completed',
      })),
    };
    const cancelledDag: WorkflowDag = {
      ...completedDag,
      status: 'cancelled',
      worker_state: 'cancelled',
    };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, body });

      if (url.endsWith('/api/orchestrator/templates')) {
        return new Response(JSON.stringify({ templates }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags') && method === 'GET') {
        return new Response(JSON.stringify({ dags: [] }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags') && method === 'POST') {
        return new Response(JSON.stringify({ dag }), { status: 201 });
      }
      if (url.endsWith('/api/orchestrator/dags/dag-0001/run')) {
        return new Response(JSON.stringify({ dag }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags/dag-0001/nodes/voigtfit-components/approve')) {
        return new Response(JSON.stringify({ dag: completedDag }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags/dag-0001/cancel')) {
        return new Response(JSON.stringify({ dag: cancelledDag }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    };

    const counts: number[] = [];
    const panel = new AstroOrcaPanel({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
      onDagCountChange: (c) => counts.push(c),
    });

    await panel.refresh();
    assert.equal(panel.getTemplates().length, 1);
    assert.equal(panel.getDagCount(), 0);

    await panel.instantiateTemplate('cgm-sightline-voigt-cloudy');
    assert.equal(panel.getDagCount(), 1);
    assert.equal(counts[counts.length - 1], 1);

    await panel.runActiveDag();
    assert.equal(panel.getDags()[0].status, 'waiting_approval');

    await panel.decideApproval('dag-0001', 'voigtfit-components', true);
    assert.equal(panel.getDags()[0].status, 'completed');

    await panel.cancelActiveDag();
    assert.equal(panel.getDags()[0].status, 'cancelled');

    assert.ok(
      calls.some(
        (c) =>
          c.url.endsWith('/api/orchestrator/dags/dag-0001/nodes/voigtfit-components/approve') &&
          c.method === 'POST' &&
          c.body?.includes('"approved":true'),
      ),
      'should POST approval decision to node approve endpoint',
    );
  });

  it('obeys HaloSight UI invariants: zero dots/emojis, unified data-tooltip only, wired into AgentDashboardModal', () => {
    const src = readSrc('components/AstroOrcaPanel.ts');
    const modalSrc = readSrc('components/AgentDashboardModal.ts');

    assert.ok(!src.includes('\u00b7'), 'must not contain middle dot separators');
    assert.ok(!src.includes('\u2022'), 'must not contain bullet separators');
    assert.doesNotMatch(src, /\btitle="/, 'must not use native title attribute');
    assert.doesNotMatch(src, /setAttribute\(['"]title['"]/, 'must not set native title attribute');
    assert.doesNotMatch(src, /\.title\s*=/, 'must not assign .title property');
    assert.doesNotMatch(src, /data-tip=/, 'must not use data-tip alongside data-tooltip');
    assert.ok(src.includes('data-tooltip'), 'must use unified data-tooltip attributes');

    assert.ok(
      modalSrc.includes("import { AstroOrcaPanel } from './AstroOrcaPanel'"),
      'AgentDashboardModal must import AstroOrcaPanel',
    );
    assert.ok(
      modalSrc.includes("label: 'Orchestrator DAG'"),
      'AgentDashboardModal must expose Orchestrator DAG tab',
    );
    assert.ok(
      modalSrc.includes('this.orcaPanel?.unmount()'),
      'AgentDashboardModal must unmount AstroOrcaPanel when switching tabs or closing',
    );
  });

  it('prevents stale in-flight refresh from overwriting another tab after unmount()', async () => {
    let resolveTemplates!: (res: Response) => void;
    let resolveDags!: (res: Response) => void;
    const mockFetch: typeof fetch = (input) => {
      const url = String(input);
      if (url.endsWith('/api/orchestrator/templates')) {
        return new Promise<Response>((r) => {
          resolveTemplates = r;
        });
      }
      return new Promise<Response>((r) => {
        resolveDags = r;
      });
    };

    let html = '';
    let renderWrites = 0;
    const fakeContainer = {
      get innerHTML() {
        return html;
      },
      set innerHTML(val: string) {
        html = val;
        renderWrites += 1;
      },
      append() {},
    } as unknown as HTMLElement;

    const panel = new AstroOrcaPanel({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
    });

    // Kick off in-flight refresh, attach container as if mounted, then unmount on tab switch.
    const refreshPromise = panel.refresh();
    (panel as unknown as { containerEl: HTMLElement | null }).containerEl = fakeContainer;
    panel.unmount();
    fakeContainer.innerHTML = '<div data-tasks-pane>Tasks Tab</div>';
    const writesAfterTabSwitch = renderWrites;

    resolveTemplates(new Response(JSON.stringify({ templates: [] }), { status: 200 }));
    resolveDags(new Response(JSON.stringify({ dags: [] }), { status: 200 }));
    await refreshPromise;

    assert.equal(
      renderWrites,
      writesAfterTabSwitch,
      'stale refresh must not re-render into container after unmount()',
    );
    assert.equal(fakeContainer.innerHTML, '<div data-tasks-pane>Tasks Tab</div>');
  });

  it('supports Phase C4 Slurm-targeted DAG nodes: badges, resource summary, sbatch preview, and live slurm-status polling', async () => {
    const slurmNode = {
      id: 'prospector-posterior',
      label: 'Prospector Posterior',
      tool: 'prospector',
      role: 'Bayesian SFH Sampler',
      description: 'Nested sampling on HPC',
      params: {},
      execution_target: 'slurm' as const,
      slurm_spec: {
        partition: 'public',
        cpus: 16,
        mem_gb: 48,
        gpus: 1,
        gpu_type: 'a100',
        walltime: '08:00:00',
        toolkit: 'prospector',
        nodes: 1,
      },
      slurm_status: 'preview_ready',
      slurm_job_id: null,
      status: 'pending_approval' as const,
      worker_state: 'waiting_approval' as const,
      approval_gate: {
        required: true,
        prompt: 'Review sbatch script before dispatch',
        status: 'pending' as const,
      },
      input_artifacts: [],
      output_artifact: {
        id: 'art-dag-0002-prospector-sbatch',
        node_id: 'prospector-posterior',
        name: 'hs_prospector.sbatch',
        kind: 'slurm_sbatch_preview',
        mime_type: 'text/x-shellscript',
        summary: 'Validated sbatch preview',
        payload: {
          script: '#!/usr/bin/env bash\n#SBATCH --partition=public\n#SBATCH --cpus-per-task=16\n',
        },
        produced_at_ms: 2000,
      },
    };

    assert.equal(isSlurmTargetedNode(slurmNode), true);
    assert.equal(
      isSlurmTargetedNode({ execution_target: 'local', slurm_spec: null }),
      false,
    );
    const summary = formatSlurmResourceSummary(slurmNode.slurm_spec);
    assert.ok(summary.includes('partition public'));
    assert.ok(summary.includes('16 CPUs'));
    assert.ok(summary.includes('48 GB RAM'));
    assert.ok(summary.includes('1 a100 GPUs'));
    assert.ok(summary.includes('08:00:00'));

    const preview = extractNodeSbatchPreview(slurmNode);
    assert.ok(preview?.includes('#SBATCH --cpus-per-task=16'));

    const liveStatus: NodeSlurmStatusResponse = {
      dag_id: 'dag-0002',
      node_id: 'prospector-posterior',
      node_status: 'completed',
      execution_target: 'slurm',
      slurm_available: true,
      slurm_status: 'running',
      slurm_job_id: '774201',
      slurm_spec: slurmNode.slurm_spec,
      script_path: '/tmp/slurm_jobs/hs_prospector.sbatch',
      script: preview,
      queue_job: {
        job_id: '774201',
        name: 'hs_prospector',
        partition: 'public',
        state: 'RUNNING',
        elapsed: '0:10:00',
        timelimit: '08:00:00',
        nodes: 1,
        cpus: 16,
        nodelist_or_reason: 'sc029',
        log_available: true,
      },
      log_available: true,
      stdout_tail: '[HaloSight] dynesty running\n',
      stderr_tail: '',
      warnings: [],
    };

    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/api/orchestrator/dags/dag-0002/nodes/prospector-posterior/slurm-status')) {
        return new Response(JSON.stringify(liveStatus), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    };

    const panel = new AstroOrcaPanel({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
    });
    const fetched = await panel.refreshNodeSlurmStatus('dag-0002', 'prospector-posterior');
    assert.equal(fetched?.slurm_job_id, '774201');
    assert.equal(fetched?.slurm_status, 'running');
    assert.equal(
      panel.getNodeSlurmStatus('dag-0002', 'prospector-posterior')?.queue_job?.nodelist_or_reason,
      'sc029',
    );
    assert.ok(
      calls.some((u) =>
        u.endsWith('/api/orchestrator/dags/dag-0002/nodes/prospector-posterior/slurm-status'),
      ),
    );

    const src = readSrc('components/AstroOrcaPanel.ts');
    assert.ok(src.includes('data-orca-target-badge'), 'must render Slurm target badge');
    assert.ok(
      src.includes('data-orca-gate-resource-summary'),
      'must render resource summary inside approval gate',
    );
    assert.ok(
      src.includes('data-orca-gate-sbatch-preview'),
      'must render sbatch preview inside approval gate',
    );
  });
});
