import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { AgentDashboardModal } from '../AgentDashboardModal';
import { ArchiveCollectorModal } from '../ArchiveCollectorModal';
import { IonZoomModal } from '../IonZoomModal';
import { MacroRecorderModal } from '../MacroRecorderModal';
import { PerfProfilerModal } from '../PerfProfilerModal';
import { VoInteropModal } from '../VoInteropModal';

const UI_SRC = resolve(process.cwd(), 'src');

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_SRC, relPath), 'utf8');
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (val: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe('UX & Workflow modals XSS, race cancellation, listener cleanup & WCAG focus hardening', () => {
  it('Finding 1: MacroRecorderModal escapes batch.output_csv and sanitizes target_count in previewMetaEl', () => {
    const modal = Object.create(MacroRecorderModal.prototype) as Record<string, unknown>;
    const previewMetaEl = { innerHTML: '' };
    const previewScrollEl = {
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    modal.activeTab = 'batch';
    modal.batchFormat = 'python';
    modal.batchSweepParam = 'subhalo_id';
    modal.batchTargetsRaw = '472, 1280';
    modal.batchOutputCsv = '"><img src=x onerror=alert(1)>.csv';
    modal.batchPlan = {
      target_count: '3' as unknown as number,
      output_csv: '"><img src=x onerror=alert(1)>.csv',
      python_script: 'print("ok")',
      ipynb_json: '{}',
    };
    modal.previewMetaEl = previewMetaEl;
    modal.previewScrollEl = previewScrollEl;

    (modal.renderRightColumn as () => void).call(modal);

    assert.ok(
      !previewMetaEl.innerHTML.includes('<img'),
      'batch.output_csv must be HTML-escaped before interpolating into previewMetaEl.innerHTML',
    );
    assert.ok(
      previewMetaEl.innerHTML.includes('&lt;img src=x onerror=alert(1)&gt;.csv'),
      'escaped batch.output_csv should appear in previewMetaEl.innerHTML',
    );
    assert.ok(
      previewMetaEl.innerHTML.includes('3 targets -&gt;') ||
        previewMetaEl.innerHTML.includes('3 targets ->'),
      'sanitized numeric target_count should appear in previewMetaEl.innerHTML',
    );
  });

  it('Finding 2: IonZoomModal escapes spectrum ionId and label in thermal partner selector and table', () => {
    const src = readUi('components/IonZoomModal.ts');
    assert.match(
      src,
      /<option value="\$\{escapeHtml\(c\.spec\.ionId\)\}"\$\{sel\}>\$\{escapeHtml\(c\.spec\.label\)\} \(\$\{cnt\}\)<\/option>/,
      'thermalPartnerSelectEl option value and label must use escapeHtml()',
    );

    const modal = Object.create(IonZoomModal.prototype) as Record<string, unknown>;
    const tableTitleEl = { textContent: '' };
    const tableMetaEl = { textContent: '' };
    const tableHeadEl = { innerHTML: '' };
    const tableBodyEl = { innerHTML: '' };
    const tableFootEl = { innerHTML: '' };
    const copyThermalLatexBtn = { disabled: false };

    modal.thermalLightLabel = '<script>alert(1)</script> 1215';
    modal.thermalHeavyLabel = '<img src=x onerror=alert(2)> 1031';
    modal.thermalMatches = [];
    modal.tableTitleEl = tableTitleEl;
    modal.tableMetaEl = tableMetaEl;
    modal.tableHeadEl = tableHeadEl;
    modal.tableBodyEl = tableBodyEl;
    modal.tableFootEl = tableFootEl;
    modal.copyThermalLatexBtn = copyThermalLatexBtn;

    (modal.renderThermalTable as (pal: unknown) => void).call(modal, {});

    assert.ok(!tableHeadEl.innerHTML.includes('<script>'), 'lightShort must be escaped in tableHeadEl');
    assert.ok(!tableHeadEl.innerHTML.includes('<img'), 'heavyShort must be escaped in tableHeadEl');
    assert.ok(!tableBodyEl.innerHTML.includes('<script>'), 'thermalLightLabel must be escaped in tableBodyEl');
    assert.ok(!tableBodyEl.innerHTML.includes('<img'), 'thermalHeavyLabel must be escaped in tableBodyEl');
    assert.ok(tableBodyEl.innerHTML.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  });

  it('Finding 3: ArchiveCollectorModal aborts superseded cone searches, ignores stale responses, and removes duplicate go-crossmatch fetch', async () => {
    const src = readUi('components/ArchiveCollectorModal.ts');
    assert.ok(
      !/data-action="go-crossmatch"[\s\S]{0,160}this\.setTab\('crossmatch'\);\s*void this\.runCrossmatch\(\);/.test(src),
      'go-crossmatch click handler must not invoke runCrossmatch() twice after setTab("crossmatch")',
    );
    const fetchCalls = src.match(/\bfetch\s*\(/g) ?? [];
    const signalPasses = src.match(/signal:\s*(?:ctrl|controller)\.signal/g) ?? [];
    assert.equal(
      signalPasses.length,
      fetchCalls.length,
      `All ${fetchCalls.length} fetch() calls in ArchiveCollectorModal must pass an AbortController signal`,
    );

    const origFetch = globalThis.fetch;
    const signals: AbortSignal[] = [];
    const req1 = deferred<Response>();
    const req2 = deferred<Response>();
    let callIdx = 0;

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      callIdx += 1;
      if (callIdx === 1) return req1.promise;
      if (callIdx === 2) return req2.promise;
      return makeJsonResponse({ providers: [], presets: [], cached_datasets: [] });
    }) as typeof fetch;

    try {
      const modal = Object.create(ArchiveCollectorModal.prototype) as Record<string, unknown>;
      modal.openState = true;
      modal.opAborts = new Map<string, AbortController>();
      modal.opGenerations = new Map<string, number>();
      modal.busyOps = new Set<AbortController>();
      modal.busyGeneration = 0;
      modal.busy = false;
      modal.errorMsg = null;
      modal.selectedProviderId = 'simbad';
      modal.selectedPresetId = 'cos_halos';
      modal.raDeg = 150;
      modal.decDeg = 2;
      modal.radiusArcmin = 10;
      modal.maxRows = 50;
      modal.preferOffline = true;
      modal.activeTable = null;
      modal.adqlText = '';
      modal.ingestName = '';
      modal.crossmatchResult = null;
      modal.statusEl = { textContent: '' };
      modal.renderBody = () => {};
      modal.refreshProviders = async () => {};

      const p1 = (modal.runConeSearch as () => Promise<void>).call(modal);
      const p2 = (modal.runConeSearch as () => Promise<void>).call(modal);

      assert.equal(signals.length, 2);
      assert.equal(signals[0].aborted, true, 'first cone search must be aborted when superseded');
      assert.equal(signals[1].aborted, false, 'second cone search should remain active');

      // Resolve newer request first, then stale request
      req2.resolve(
        makeJsonResponse({
          title: 'Newer Table',
          adql: 'SELECT 2',
          row_count: 12,
          provider_name: 'SIMBAD',
          source_mode: 'offline_mirror',
          elapsed_ms: 4.2,
          columns: [],
          rows: [],
          citation: '',
          cache_key: 'new',
        }),
      );
      await p2;
      assert.equal((modal.activeTable as { title: string }).title, 'Newer Table');

      req1.resolve(
        makeJsonResponse({
          title: 'Stale Table',
          adql: 'SELECT 1',
          row_count: 1,
          provider_name: 'SIMBAD',
          source_mode: 'offline_mirror',
          elapsed_ms: 1.0,
          columns: [],
          rows: [],
          citation: '',
          cache_key: 'stale',
        }),
      );
      await p1;
      assert.equal(
        (modal.activeTable as { title: string }).title,
        'Newer Table',
        'stale cone search response must not overwrite newer activeTable',
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('Finding 4: VoInteropModal aborts superseded VOTable and citation fetches and ignores stale results', async () => {
    const origFetch = globalThis.fetch;
    const signals: AbortSignal[] = [];
    const req1 = deferred<Response>();
    const req2 = deferred<Response>();
    let callIdx = 0;

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      callIdx += 1;
      return callIdx === 1 ? req1.promise : req2.promise;
    }) as typeof fetch;

    try {
      const modal = Object.create(VoInteropModal.prototype) as Record<string, unknown>;
      modal.openState = true;
      modal.abortCtrls = new Map<string, AbortController>();
      modal.reqSeqs = new Map<string, number>();
      modal.votableKind = 'components';
      modal.lastVotable = null;
      modal.votMetaEl = { textContent: '' };
      modal.votUcdRowEl = { innerHTML: '' };
      modal.votPreviewEl = { textContent: '' };
      modal.buildVotableRequestBody = () => ({ kind: 'components' });

      const p1 = (modal.fetchVotablePreview as () => Promise<void>).call(modal);
      const p2 = (modal.fetchVotablePreview as () => Promise<void>).call(modal);

      assert.equal(signals[0].aborted, true, 'older VOTable request must be aborted');
      assert.equal(signals[1].aborted, false);

      req2.resolve(
        makeJsonResponse({
          table_name: 'newer_tbl',
          row_count: 5,
          field_count: 1,
          filename: 'newer.vot',
          fields: [{ name: 'v', ucd: 'phys.veloc', unit: 'km/s' }],
          xml: '<VOTABLE>newer</VOTABLE>',
        }),
      );
      await p2;
      req1.resolve(
        makeJsonResponse({
          table_name: 'stale_tbl',
          row_count: 1,
          field_count: 1,
          filename: 'stale.vot',
          fields: [{ name: 'v', ucd: 'phys.veloc', unit: 'km/s' }],
          xml: '<VOTABLE>stale</VOTABLE>',
        }),
      );
      await p1;

      assert.equal((modal.lastVotable as { filename: string }).filename, 'newer.vot');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('Finding 5: PerfProfilerModal aborts superseded hdf5-plan/telemetry fetches and unsubscribes store in destroy()', async () => {
    const src = readUi('components/PerfProfilerModal.ts');
    assert.match(src, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    assert.match(src, /this\.unsubStore\?\.\(\)/);

    const origFetch = globalThis.fetch;
    const signals: AbortSignal[] = [];
    const req1 = deferred<Response>();
    const req2 = deferred<Response>();
    let callIdx = 0;

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      callIdx += 1;
      return callIdx === 1 ? req1.promise : req2.promise;
    }) as typeof fetch;

    try {
      let unsubCalled = 0;
      const modal = Object.create(PerfProfilerModal.prototype) as Record<string, unknown>;
      modal.openFlag = true;
      modal.hdf5PlanAbortCtrl = null;
      modal.hdf5PlanSeq = 0;
      modal.telemetryAbortCtrl = null;
      modal.telemetrySeq = 0;
      modal.hdf5Plan = null;
      modal.plannerPath = '';
      modal.plannerPreset = 'tng50-1';
      modal.plannerBudgetMb = 1024;
      modal.plannerSubboxPct = 15;
      modal.plannerFields = new Set(['coordinates']);
      modal.options = {};
      modal.updateHdf5PlanDom = () => {};
      modal.redrawVisibleCharts = () => {};
      modal.stopAutoRefresh = () => {};
      modal.unsubStore = () => {
        unsubCalled += 1;
      };
      modal.resizeObserver = { disconnect: () => {} };
      modal.el = { remove: () => {} };

      const p1 = (modal.fetchHdf5Plan as () => Promise<void>).call(modal);
      const p2 = (modal.fetchHdf5Plan as () => Promise<void>).call(modal);

      assert.equal(signals[0].aborted, true, 'first hdf5-plan request must be aborted');
      assert.equal(signals[1].aborted, false);

      req2.resolve(makeJsonResponse({ dataset_name: 'NewerPlan' }));
      await p2;
      req1.resolve(makeJsonResponse({ dataset_name: 'StalePlan' }));
      await p1;

      assert.equal((modal.hdf5Plan as { dataset_name: string }).dataset_name, 'NewerPlan');

      // Slow telemetry poll must not be aborted by auto-refresh timer ticks (skipIfInFlight: true)
      const slowPoll = deferred<Response>();
      const nextPoll = deferred<Response>();
      let telemetryCalls = 0;
      const telemetrySignals: AbortSignal[] = [];
      globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        if (init?.signal) telemetrySignals.push(init.signal);
        telemetryCalls += 1;
        return telemetryCalls === 1 ? slowPoll.promise : nextPoll.promise;
      }) as typeof fetch;

      modal.telemetry = null;
      modal.updateTelemetryDom = () => {};
      modal.renderCapabilitiesRow = () => {};
      modal.updateMemoryDom = () => {};
      modal.el = {
        querySelector: () => null,
        remove: () => {},
      };

      const poll1 = (modal.fetchTelemetry as (opts?: { skipIfInFlight?: boolean }) => Promise<void>).call(modal);
      await (modal.fetchTelemetry as (opts?: { skipIfInFlight?: boolean }) => Promise<void>).call(modal, {
        skipIfInFlight: true,
      });

      assert.equal(telemetryCalls, 1, 'auto-refresh tick must skip while a slow telemetry poll is in flight');
      assert.equal(telemetrySignals[0].aborted, false, 'active slow telemetry poll must not be aborted');

      slowPoll.resolve(makeJsonResponse({ rss_source: 'slow-ok' }));
      await poll1;
      assert.equal((modal.telemetry as { rss_source: string }).rss_source, 'slow-ok');
      assert.equal(modal.telemetryAbortCtrl, null, 'telemetryAbortCtrl must clear after poll completes');

      const poll2 = (modal.fetchTelemetry as (opts?: { skipIfInFlight?: boolean }) => Promise<void>).call(modal, {
        skipIfInFlight: true,
      });
      assert.equal(telemetryCalls, 2, 'next auto-refresh tick must proceed after prior poll finishes');
      nextPoll.resolve(makeJsonResponse({ rss_source: 'next-ok' }));
      await poll2;
      assert.equal((modal.telemetry as { rss_source: string }).rss_source, 'next-ok');

      assert.match(
        src,
        /fetchTelemetry\(\{\s*skipIfInFlight:\s*true\s*\}\)/,
        'startAutoRefresh must pass skipIfInFlight: true to fetchTelemetry',
      );

      (modal.destroy as () => void).call(modal);
      assert.equal(unsubCalled, 1, 'destroy() must invoke unsubStore()');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('Finding 6: AgentDashboardModal aborts stale refreshAll(), skips closed DOM updates, and unsubscribes settingsStore in destroy()', async () => {
    const src = readUi('components/AgentDashboardModal.ts');
    assert.match(src, /this\.unsubSettings\s*=\s*settingsStore\.subscribe\(/);
    assert.match(src, /this\.unsubSettings\?\.\(\)/);

    const signals: AbortSignal[] = [];
    const req1 = deferred<Response>();
    const req2 = deferred<Response>();
    let batch = 0;
    let renderCalls = 0;
    let unsubCalled = 0;

    const modal = Object.create(AgentDashboardModal.prototype) as Record<string, unknown>;
    modal.apiBase = '';
    modal.openState = true;
    modal.destroyed = false;
    modal.refreshAbortCtrl = null;
    modal.refreshSeq = 0;
    modal.loading = false;
    modal.errorBanner = '';
    modal.tasks = [];
    modal.artifacts = [];
    modal.skills = [];
    modal.automations = [];
    modal.manifest = null;
    modal.updateStatusBanner = () => {};
    modal.renderNav = () => {
      renderCalls += 1;
    };
    modal.renderBody = () => {
      renderCalls += 1;
    };
    modal.syncDefaultUseServerEnv = () => {};
    modal.unsubSettings = () => {
      unsubCalled += 1;
    };
    modal.el = { remove: () => {} };
    modal.fetchImpl = async (input: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      if (input.includes('/api/ai/tasks')) {
        batch += 1;
        return batch === 1 ? req1.promise : req2.promise;
      }
      return makeJsonResponse({});
    };

    const p1 = (modal.refreshAll as () => Promise<void>).call(modal);
    const p2 = (modal.refreshAll as () => Promise<void>).call(modal);

    assert.equal(signals[0].aborted, true, 'first refreshAll batch must be aborted when superseded');

    req2.resolve(makeJsonResponse({ tasks: [{ id: 'new-task' }] }));
    await p2;
    assert.deepEqual(modal.tasks, [{ id: 'new-task' }]);
    const rendersAfterNew = renderCalls;

    req1.resolve(makeJsonResponse({ tasks: [{ id: 'stale-task' }] }));
    await p1;
    assert.deepEqual(modal.tasks, [{ id: 'new-task' }], 'stale refreshAll must not overwrite tasks');
    assert.equal(renderCalls, rendersAfterNew, 'stale refreshAll must not trigger extra DOM renders');

    (modal.destroy as () => void).call(modal);
    assert.equal(unsubCalled, 1, 'destroy() must unsubscribe settingsStore');
  });

  it('Findings 7 & 8: aria-hidden, tabindex="-1", open/close focus restoration, and macroStore destroy cleanup', () => {
    const macroSrc = readUi('components/MacroRecorderModal.ts');
    assert.match(macroSrc, /this\.el\.setAttribute\('aria-hidden',\s*'true'\)/);
    assert.match(macroSrc, /this\.el\.setAttribute\('aria-hidden',\s*'false'\)/);
    assert.match(macroSrc, /class="mrm-card"[^>]*tabindex="-1"/);
    assert.match(macroSrc, /this\.unsubMacroStore\s*=\s*macroStore\.subscribe\(/);
    assert.match(macroSrc, /\bdestroy\s*\(\s*\)\s*:\s*void/);
    assert.match(macroSrc, /this\.unsubMacroStore\?\.\(\)/);
    assert.match(macroSrc, /opener\.focus\(\)/);

    const hdf5Src = readUi('components/Hdf5Modal.ts');
    assert.match(hdf5Src, /this\.el\.setAttribute\('aria-hidden',\s*'true'\)/);
    assert.match(hdf5Src, /this\.el\.setAttribute\('aria-hidden',\s*open \? 'false' : 'true'\)/);
    assert.match(hdf5Src, /opener\.focus\(\)/);

    const ionSrc = readUi('components/IonZoomModal.ts');
    assert.match(ionSrc, /class="ion-zoom-card"[\s\S]{0,120}tabindex="-1"/);
    assert.match(ionSrc, /\.ion-zoom-card'\)?\?\.focus\(/);
    assert.match(ionSrc, /opener\.focus\(\)/);

    const voSrc = readUi('components/VoInteropModal.ts');
    assert.match(voSrc, /class="vo-card"[^>]*tabindex="-1"/);
    assert.match(voSrc, /\.vo-card'\)?\?\.focus\(/);
    assert.match(voSrc, /opener\.focus\(\)/);

    const scaleSrc = readUi('components/ScaleLadderModal.ts');
    assert.match(scaleSrc, /class="sl-card"[^>]*tabindex="-1"/);
    assert.match(scaleSrc, /\.sl-card'\)?\?\.focus\(/);
    assert.match(scaleSrc, /opener\.focus\(\)/);
  });
});
