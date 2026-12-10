import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { MhdTopologyModal } from '../components/MhdTopologyModal';
import { PerfProfilerModal } from '../components/PerfProfilerModal';
import { VoInteropModal } from '../components/VoInteropModal';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 174H VO Interop, Scale Ladder, Perf Profiler & MHD Topology modals Pro-Studio UX', () => {
  it('VoInteropModal wires shared shimmer skeletons, semantic pointer cursors, and WCAG targets', () => {
    const src = readUiFile('src/components/VoInteropModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-vo-tab="votable" data-cursor="pointer"/);
    assert.match(src, /data-vo-tab="session" data-cursor="pointer"/);
    assert.match(src, /data-vo-tab="bibtex" data-cursor="pointer"/);
    assert.match(src, /data-vo-close data-cursor="pointer"/);
    assert.match(src, /data-samp-refresh data-cursor="pointer"/);
    assert.match(src, /data-samp-send="table\.load\.votable" data-cursor="pointer"/);
    assert.match(src, /data-vot-kind="components" data-cursor="pointer"/);
    assert.match(src, /data-bib-survey="\$\{escapeHtml\(s\.id\)\}" data-cursor="pointer"/);
    assert.match(src, /data-bib-module="\$\{escapeHtml\(m\.id\)\}" data-cursor="pointer"/);
    assert.match(src, /label: 'Loading IVOA VOTable 1\.4 XML'/);
    assert.match(src, /label: 'Checking local IVOA SAMP 1\.3 hub'/);
    assert.match(src, /label: 'Building reproducible session bundle'/);
    assert.match(src, /label: 'Loading verified ADS references'/);
    assert.match(src, /min-height: 28px;/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);

    assert.doesNotMatch(src, />Loading IVOA VOTable 1\.4 XML\.\.\.</);
    assert.doesNotMatch(src, />Building session bundle\.\.\.</);
    assert.doesNotMatch(src, />Generating methods paragraph\.\.\.</);
    assert.doesNotMatch(src, />Generating BibTeX\.\.\.</);
  });

  it('VoInteropModal.fetchVotablePreview renders an accessible shimmer skeleton on cold load', async () => {
    const origFetch = globalThis.fetch;
    let resolveFetch!: (res: Response) => void;
    const pendingFetch = new Promise<Response>((res) => {
      resolveFetch = res;
    });
    globalThis.fetch = (async () => pendingFetch) as typeof fetch;

    try {
      const modal = Object.create(VoInteropModal.prototype) as Record<string, unknown>;
      modal.abortCtrls = new Map<string, AbortController>();
      modal.reqSeqs = new Map<string, number>();
      modal.lastVotable = null;
      modal.votableKind = 'components';
      modal.votMetaEl = { textContent: '' };
      modal.votUcdRowEl = { innerHTML: '' };
      modal.votPreviewEl = { innerHTML: '', textContent: '' };
      modal.buildVotableRequestBody = () => ({ kind: 'components', response_format: 'json' });

      const req = (
        modal as unknown as { fetchVotablePreview: () => Promise<void> }
      ).fetchVotablePreview();

      const previewHtml = (modal.votPreviewEl as { innerHTML: string }).innerHTML;
      assert.match(previewHtml, /class="cgs-skeleton-stack"/);
      assert.match(previewHtml, /role="status"/);
      assert.match(previewHtml, /aria-busy="true"/);
      assert.match(previewHtml, /aria-label="Loading IVOA VOTable 1\.4 XML"/);

      resolveFetch(
        new Response(
          JSON.stringify({
            kind: 'components',
            filename: 'components.vot',
            table_name: 'Voigt Components',
            description: 'Test',
            row_count: 1,
            field_count: 1,
            fields: [{ id: 'f1', name: 'ion', datatype: 'char' }],
            xml: '<VOTABLE version="1.4"></VOTABLE>',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await req;
      assert.equal((modal.votPreviewEl as { textContent: string }).textContent, '<VOTABLE version="1.4"></VOTABLE>');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('ScaleLadderModal wires shimmer skeletons, crosshair viewport canvas, and semantic pointer cursors', () => {
    const src = readUiFile('src/components/ScaleLadderModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-slot="viewport-canvas" data-cursor="crosshair"/);
    assert.match(src, /data-rung-id="\$\{escapeHtml\(rung\.id\)\}"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /data-sl-mode="explorer" data-cursor="pointer"/);
    assert.match(src, /data-sl-mode="research" data-cursor="pointer"/);
    assert.match(src, /data-action="close" data-cursor="pointer"/);
    assert.match(src, /data-action="prev-rung" data-cursor="pointer"/);
    assert.match(src, /data-action="next-rung" data-cursor="pointer"/);
    assert.match(src, /data-slot="scrubber"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /data-jump-scale="\$\{workbenchScale\}"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /data-launch-action="\$\{escapeHtml\(btn\.action\)\}"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /label: 'Loading astronomical unit conversions'/);
    assert.match(src, /label: 'Loading cosmic scale regime details'/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('PerfProfilerModal wires shimmer skeletons, crosshair canvases, and semantic cursors', () => {
    const src = readUiFile('src/components/PerfProfilerModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-canvas="latency" data-cursor="crosshair"/);
    assert.match(src, /data-canvas="bench-speedup" data-cursor="crosshair"/);
    assert.match(src, /data-canvas="bench-throughput" data-cursor="crosshair"/);
    assert.match(src, /data-canvas="memory-donut" data-cursor="crosshair"/);
    assert.match(src, /data-canvas="memory-stacked" data-cursor="crosshair"/);
    assert.match(src, /data-canvas="hdf5-plan" data-cursor="crosshair"/);
    assert.match(src, /data-tab="telemetry" data-cursor="pointer"/);
    assert.match(src, /data-tab="benchmarks" data-cursor="pointer"/);
    assert.match(src, /data-tab="memory" data-cursor="pointer"/);
    assert.match(src, /data-tab="hdf5" data-cursor="pointer"/);
    assert.match(src, /data-action="close"[\s\S]*?data-cursor="pointer"/);
    assert.match(src, /label: 'Loading endpoint family latencies'/);
    assert.match(src, /label: 'Loading cache tier utilization'/);
    assert.match(src, /label: 'Computing HDF5 streaming field plan'/);
    assert.match(src, /label: 'Running 5-stage pure-Rust engine benchmark'/);
    assert.match(src, /label: 'Running adaptive spatial SVO benchmark'/);
    assert.doesNotMatch(src, /Loading server memory telemetry\.\.\./);
  });

  it('PerfProfilerModal.fetchHdf5Plan renders an accessible shimmer skeleton on cold load', async () => {
    const origFetch = globalThis.fetch;
    let resolveFetch!: (res: Response) => void;
    const pendingFetch = new Promise<Response>((res) => {
      resolveFetch = res;
    });
    globalThis.fetch = (async () => pendingFetch) as typeof fetch;

    try {
      const tbody = { innerHTML: '' };
      const modal = Object.create(PerfProfilerModal.prototype) as Record<string, unknown>;
      modal.openFlag = true;
      modal.hdf5Plan = null;
      modal.hdf5PlanAbortCtrl = null;
      modal.hdf5PlanSeq = 0;
      modal.plannerPath = '';
      modal.plannerPreset = 'tng50-1';
      modal.plannerBudgetMb = 1024;
      modal.plannerSubboxPct = 15;
      modal.plannerFields = new Set(['coordinates']);
      modal.options = {};
      modal.el = {
        querySelector: (sel: string) => (sel === '[data-slot="plan-fields-tbody"]' ? tbody : null),
      };
      modal.updateHdf5PlanDom = () => {};
      modal.redrawVisibleCharts = () => {};

      const req = (modal as unknown as { fetchHdf5Plan: () => Promise<void> }).fetchHdf5Plan();

      assert.match(tbody.innerHTML, /class="cgs-skeleton-stack"/);
      assert.match(tbody.innerHTML, /role="status"/);
      assert.match(tbody.innerHTML, /aria-busy="true"/);
      assert.match(tbody.innerHTML, /aria-label="Computing HDF5 streaming field plan"/);

      resolveFetch(
        new Response(
          JSON.stringify({
            dataset_name: 'TNG50-1',
            source_kind: 'preset',
            sim_code: 'Arepo',
            format: 'hdf5',
            shard_count: 16,
            total_disk_gb: 12,
            estimated_total_cells: 1000,
            target_loaded_cells: 150,
            subbox_fraction: 0.15,
            ram_budget_mb: 1024,
            optimal_chunk_cells: 4096,
            stride_step: 1,
            estimated_chunks: 1,
            full_load_ram_mb: 100,
            streaming_peak_ram_mb: 20,
            ram_savings_pct: 80,
            first_frame_speedup_x: 4,
            recommended_mode: 'streaming',
            inspect_ms: 1.2,
            fields: [],
            notes: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await req;
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('PerfProfilerModal clears loading skeletons when benchmark or HDF5 plan requests fail', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('fail', { status: 503 })) as typeof fetch;

    try {
      const benchTbody = { innerHTML: '' };
      const svoTbody = { innerHTML: '' };
      const planTbody = { innerHTML: '' };
      const modal = Object.create(PerfProfilerModal.prototype) as Record<string, unknown>;
      modal.openFlag = true;
      modal.benchRunning = false;
      modal.svoBenchRunning = false;
      modal.selectedCells = 16384;
      modal.selectedSvoDepth = 4;
      modal.benchmark = null;
      modal.svoBenchmark = null;
      modal.hdf5Plan = null;
      modal.hdf5PlanAbortCtrl = null;
      modal.hdf5PlanSeq = 0;
      modal.plannerPath = '';
      modal.plannerPreset = 'tng50-1';
      modal.plannerBudgetMb = 1024;
      modal.plannerSubboxPct = 15;
      modal.plannerFields = new Set(['coordinates']);
      modal.options = {};
      modal.el = {
        querySelector: (sel: string) => {
          if (sel === '[data-slot="bench-tbody"]') return benchTbody;
          if (sel === '[data-slot="svo-tbody"]') return svoTbody;
          if (sel === '[data-slot="plan-fields-tbody"]') return planTbody;
          return null;
        },
      };

      await (modal as unknown as { runBenchmark: () => Promise<void> }).runBenchmark();
      assert.doesNotMatch(benchTbody.innerHTML, /aria-busy="true"/);
      assert.match(benchTbody.innerHTML, /Benchmark failed/);

      await (modal as unknown as { runSvoBenchmark: () => Promise<void> }).runSvoBenchmark();
      assert.doesNotMatch(svoTbody.innerHTML, /aria-busy="true"/);
      assert.match(svoTbody.innerHTML, /SVO benchmark failed/);

      await (modal as unknown as { fetchHdf5Plan: () => Promise<void> }).fetchHdf5Plan();
      assert.doesNotMatch(planTbody.innerHTML, /aria-busy="true"/);
      assert.match(planTbody.innerHTML, /Streaming plan unavailable/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('MhdTopologyModal wires shimmer skeletons, crosshair/orbit cursors, and setElementCursor', () => {
    const src = readUiFile('src/components/MhdTopologyModal.ts');

    assert.match(
      src,
      /import \{ lockGlobalCursor, setElementCursor \} from '\.\.\/lib\/cursorState';/,
    );
    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-mhd-lic-canvas data-cursor="crosshair"/);
    assert.match(src, /data-mhd-rm-canvas data-cursor="crosshair"/);
    assert.match(src, /data-mhd-turb-canvas data-cursor="crosshair"/);
    assert.match(src, /data-mhd-radial-canvas data-cursor="crosshair"/);
    assert.match(src, /data-mhd-close data-cursor="pointer"/);
    assert.match(src, /data-mhd-p4="radial" data-cursor="pointer"/);
    assert.match(src, /data-mhd-p4="streamlines3d" data-cursor="pointer"/);
    assert.match(src, /setElementCursor\(this\.radialCanvasEl,/);
    assert.match(src, /lockGlobalCursor\('grabbing'\)/);
    assert.match(src, /lockGlobalCursor\(null\)/);
    assert.match(src, /label: 'Computing 3D MHD topology metrics'/);
    assert.match(src, /data-mhd-skeleton="lic"/);
    assert.doesNotMatch(src, /Loading 2D LIC magnetic drapery map\.\.\./);
  });

  it('MhdTopologyModal.fetchAll renders shimmer skeletons on cold load and hides overlays on resolve', async () => {
    const origFetch = globalThis.fetch;
    const origRaf = globalThis.requestAnimationFrame;
    let resolveFetch!: (res: Response) => void;
    const pendingFetch = new Promise<Response>((res) => {
      resolveFetch = res;
    });
    globalThis.fetch = (async () => pendingFetch) as typeof fetch;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    }) as typeof requestAnimationFrame;

    try {
      const skeletonOverlays = [
        { hidden: false, style: { display: 'flex' } },
        { hidden: false, style: { display: 'flex' } },
      ];
      const modal = Object.create(MhdTopologyModal.prototype) as Record<string, unknown>;
      modal.abortCtrl = null;
      modal.reqSeq = 0;
      modal.data = null;
      modal.rmData = null;
      modal.source = 'demo_turbulent_dynamo';
      modal.axis = 'z';
      modal.gridSize = 32;
      modal.rmBand = 'vla_ls';
      modal.sightlineNx = 0.5;
      modal.sightlineNy = 0.5;
      modal.statusEl = { textContent: '' };
      modal.kpiEl = { innerHTML: '' };
      modal.el = {
        querySelectorAll: (sel: string) => (sel === '[data-mhd-skeleton]' ? skeletonOverlays : []),
      };
      modal.renderKpis = () => {};
      modal.updateLicReadout = () => {};
      modal.redrawAll = () => {};

      const req = (modal as unknown as { fetchAll: () => Promise<void> }).fetchAll();

      const kpiHtml = (modal.kpiEl as { innerHTML: string }).innerHTML;
      assert.match(kpiHtml, /class="cgs-skeleton-stack"/);
      assert.match(kpiHtml, /role="status"/);
      assert.match(kpiHtml, /aria-busy="true"/);
      assert.match(kpiHtml, /aria-label="Computing 3D MHD topology metrics"/);
      assert.equal(skeletonOverlays[0].hidden, false);

      resolveFetch(
        new Response(
          JSON.stringify({
            source: 'demo_turbulent_dynamo',
            snapshot_name: 'Dynamo',
            num_cells: 1000,
            has_bfield: true,
            lic: {},
            streamlines: {},
            turbulence: { grid_n: 32 },
            rm_synthesis: {},
            elapsed_ms: 12,
            csv: '',
            apj_latex: '',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await req;
      assert.equal(skeletonOverlays[0].hidden, true);
      assert.equal(skeletonOverlays[0].style.display, 'none');
    } finally {
      globalThis.fetch = origFetch;
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  it('preserves reduced-motion, dark/light skeleton contrast, and contextual cursor CSS rules', () => {
    const skeletonCss = readUiFile('src/styles/nonblocking-loading.css');
    const cursorCss = readUiFile('src/styles/contextual-cursors.css');

    assert.match(skeletonCss, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(skeletonCss, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
    assert.match(skeletonCss, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
    assert.match(cursorCss, /\[data-cursor="grab"\]/);
    assert.match(cursorCss, /\[data-cursor="grabbing"\]/);
  });
});
