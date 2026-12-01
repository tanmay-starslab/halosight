import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { MlPhaseSpaceModal } from '../MlPhaseSpaceModal';
import { ProjectBundleModal } from '../ProjectBundleModal';
import { VoInteropModal } from '../VoInteropModal';
import { AgnSmbhModal } from '../AgnSmbhModal';
import { TransientsModal } from '../TransientsModal';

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

describe('Science modals race cancellation, AbortController & dispose cleanup', () => {
  it('enforces AbortController, sequence guards, store unsubscribe, and ResizeObserver dispose across all 10 canvas science modals', () => {
    const canvasModals = [
      { file: 'components/MlPhaseSpaceModal.ts', roField: 'resizeObserver' },
      { file: 'components/AgnSmbhModal.ts', roField: 'resizeObs' },
      { file: 'components/CmbSpectraModal.ts', roField: 'resizeObserver' },
      { file: 'components/CosmoEvolutionModal.ts', roField: 'resizeObserver' },
      { file: 'components/DiskIsmModal.ts', roField: 'ro' },
      { file: 'components/ExoplanetSpecModal.ts', roField: 'resizeObserver' },
      { file: 'components/GwSmbhModal.ts', roField: 'resizeObserver' },
      { file: 'components/ReionizationModal.ts', roField: 'resizeObserver' },
      { file: 'components/TransientsModal.ts', roField: 'resizeObserver' },
      { file: 'components/XrismSzModal.ts', roField: 'resizeObserver' },
    ];

    for (const { file, roField } of canvasModals) {
      const src = readUi(file);
      assert.match(src, /this\.unsubStore\s*=\s*store\.subscribe\(/, `${file}: must store store.subscribe() unsubscribe handle`);
      assert.match(src, /\bdispose\s*\(\s*\)\s*:\s*void/, `${file}: missing dispose(): void`);
      assert.match(src, new RegExp(`this\\.${roField}\\?\\.disconnect\\(\\)`), `${file}: dispose() must disconnect ${roField}`);
      assert.match(src, /this\.unsubStore\?\.\(\)/, `${file}: dispose() must call unsubStore()`);
      assert.match(src, /new AbortController\(\)/, `${file}: must use AbortController for compute fetches`);
      assert.match(src, /signal:\s*ctrl\.signal/, `${file}: must pass ctrl.signal to compute fetches`);
    }
  });

  it('guards all 7 VoInteropModal fetch() calls with AbortController signals and sequence checks', () => {
    const src = readUi('components/VoInteropModal.ts');
    const fetchCalls = src.match(/\bfetch\s*\(/g) ?? [];
    assert.equal(fetchCalls.length, 7, `Expected 7 fetch() calls in VoInteropModal.ts, found ${fetchCalls.length}`);
    const signalPasses = src.match(/signal:\s*ctrl\.signal/g) ?? [];
    assert.equal(signalPasses.length, 7, `Expected all 7 fetch() calls in VoInteropModal.ts to pass signal: ctrl.signal, found ${signalPasses.length}`);
    assert.match(src, /\bdispose\s*\(\s*\)\s*:\s*void/, 'VoInteropModal must expose dispose(): void');
    assert.match(src, /abortAllRequests\s*\(\s*\)/, 'VoInteropModal must abort in-flight requests on close/dispose');
  });

  it('aborts stale MlPhaseSpaceModal.refreshAnomaliesOnly() when superseded or disposed', async () => {
    const origFetch = globalThis.fetch;
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { clearTimeout: () => {} };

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
      let roDisconnected = 0;
      let storeUnsubbed = 0;
      const modal = Object.create(MlPhaseSpaceModal.prototype) as Record<string, unknown>;
      modal.openState = true;
      modal.preset = 'cgm_multiphase';
      modal.scaling = 'zscore';
      modal.outlierPrior = 0.05;
      modal.anomReqSeq = 0;
      modal.anomDebounceTimer = null;
      modal.abortCtrl = null;
      modal.anomAbortCtrl = null;
      modal.anomalyResult = null;
      modal.result = {
        n_samples: 1,
        chosen_k: 3,
        points: [{ bayesian_outlier_prob: 0.1, isolation_score: 0.1, sigma_deviation: 0.5, is_flagged_anomaly: false }],
        top_anomalies: [],
        flagged_anomaly_count: 0,
        outlier_prior: 0.05,
      };
      modal.statusTextEl = { textContent: '' };
      modal.resizeObserver = { disconnect: () => { roDisconnected += 1; } };
      modal.unsubStore = () => { storeUnsubbed += 1; };
      modal.activeObjectContext = () => ({});
      modal.renderKpis = () => {};
      modal.renderAnomalyTable = () => {};
      modal.redrawAll = () => {};

      const p1 = (modal.refreshAnomaliesOnly as () => Promise<void>)();
      modal.outlierPrior = 0.2;
      const p2 = (modal.refreshAnomaliesOnly as () => Promise<void>)();

      assert.equal(signals.length, 2);
      assert.equal(signals[0].aborted, true, 'First anomaly request must be aborted by second call');
      assert.equal(signals[1].aborted, false, 'Second anomaly request should still be active');

      // Resolve stale request #1 even though aborted; sequence guard must ignore it
      req1.resolve(
        makeJsonResponse({
          per_point_outlier_prob: [0.99],
          per_point_isolation_score: [0.99],
          per_point_sigma: [5.0],
          top_anomalies: [],
          flagged_count: 1,
          elapsed_ms: 1.0,
        }),
      );
      await p1;
      assert.equal(modal.anomalyResult, null, 'Stale anomaly response must not overwrite state');

      // Resolve fresh request #2
      req2.resolve(
        makeJsonResponse({
          per_point_outlier_prob: [0.15],
          per_point_isolation_score: [0.2],
          per_point_sigma: [1.1],
          top_anomalies: [],
          flagged_count: 0,
          elapsed_ms: 2.0,
        }),
      );
      await p2;
      assert.equal(
        (modal.anomalyResult as { flagged_count: number } | null)?.flagged_count,
        0,
        'Fresh anomaly response should be applied',
      );

      // Verify dispose() cleans up observer, store subscription, and aborts in-flight work
      (modal.dispose as () => void)();
      assert.equal(roDisconnected, 1, 'dispose() must disconnect ResizeObserver');
      assert.equal(storeUnsubbed, 1, 'dispose() must unsubscribe from store');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });

  it('prevents stale ProjectBundleModal validation from clobbering draftBundle after user edit or close', async () => {
    const origFetch = globalThis.fetch;
    const signals: AbortSignal[] = [];
    const req1 = deferred<Response>();

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return req1.promise;
    }) as typeof fetch;

    try {
      const modal = Object.create(ProjectBundleModal.prototype) as Record<string, unknown>;
      modal.openFlag = true;
      modal.draftAbortCtrl = null;
      modal.draftGeneration = 0;
      modal.latestReport = null;
      modal.draftBundle = { title: 'Original Title', author: 'A', notes: '', fingerprint: '' };
      modal.renderValidationState = () => {};
      modal.renderLiveSummary = () => {};
      modal.setStatus = () => {};

      const p1 = (modal.validateDraftWithServer as (announce?: boolean) => Promise<unknown>)(false);
      assert.equal(signals.length, 1);
      assert.equal(signals[0].aborted, false);

      // Simulate user editing the draft while validation is in flight
      (modal.invalidateDraftRequests as () => number)();
      (modal.draftBundle as { title: string }).title = 'User Edited Title';
      assert.equal(signals[0].aborted, true, 'User edit must abort in-flight validation');

      // Stale validation resolves with old title — must NOT clobber draftBundle
      req1.resolve(
        makeJsonResponse({
          valid: true,
          errors: [],
          warnings: [],
          computed_fingerprint: 'abcdef123456',
          short_fnv1a: '1234',
          fingerprint_status: 'ok',
          tamper_detected: false,
          deep_link_query: '?x=1',
          reproducibility: { methods_text: '', bibtex: '' },
          normalized: { schema_version: '1.0', title: 'Stale Server Title', author: 'A', notes: '', fingerprint: 'old' },
        }),
      );
      const res = await p1;
      assert.deepEqual(res, { status: 'aborted' }, 'Stale validation must return aborted status');
      assert.equal(
        (modal.draftBundle as { title: string }).title,
        'User Edited Title',
        'Stale validation must never clobber user-edited draftBundle',
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('does not fall back to stale latestReport when ProjectBundleModal export/save validation is aborted', async () => {
    const origFetch = globalThis.fetch;
    const req = deferred<Response>();

    globalThis.fetch = (async () => req.promise) as typeof fetch;

    try {
      let notifyCount = 0;
      let statusCount = 0;
      const modal = Object.create(ProjectBundleModal.prototype) as Record<string, unknown>;
      modal.openFlag = true;
      modal.draftAbortCtrl = null;
      modal.draftGeneration = 0;
      modal.latestReport = {
        valid: true,
        errors: [],
        warnings: [],
        computed_fingerprint: 'stale123456',
        short_fnv1a: 'stale',
        fingerprint_status: 'ok',
        tamper_detected: false,
        deep_link_query: '?stale=1',
        reproducibility: { methods_text: '', bibtex: '', markdown: '' },
        normalized: { schema_version: '1.0', title: 'Stale Validated Bundle', author: 'A', notes: '', fingerprint: 'stale123456' },
      };
      modal.draftBundle = { schema_version: '1.0', title: 'Edited Draft', author: 'A', notes: '', fingerprint: '' };
      modal.recentProjects = [];
      modal.opts = {
        onNotify: () => {
          notifyCount += 1;
        },
      };
      modal.renderValidationState = () => {};
      modal.renderLiveSummary = () => {};
      modal.renderRecentProjects = () => {};
      modal.setStatus = () => {
        statusCount += 1;
      };

      const savePromise = (modal.saveCurrentToLocalLibrary as () => Promise<void>)();
      // Abort by closing / invalidating while validation is in flight
      modal.openFlag = false;
      (modal.invalidateDraftRequests as () => number)();
      req.reject(new DOMException('Aborted', 'AbortError'));
      await savePromise;

      assert.equal(
        (modal.recentProjects as unknown[]).length,
        0,
        'Aborted saveCurrentToLocalLibrary must not save stale latestReport',
      );
      assert.equal(notifyCount, 0, 'Aborted saveCurrentToLocalLibrary must not notify success');
      assert.equal(statusCount, 0, 'Aborted saveCurrentToLocalLibrary must not set ok status');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('marks cached science modals dirty when closing aborts an in-flight refresh and recomputes on reopen', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origRaf = globalThis.requestAnimationFrame;
    (globalThis as Record<string, unknown>).window = { clearTimeout: () => {} };
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    }) as typeof requestAnimationFrame;

    try {
      let refreshCalls = 0;
      const ctrl = new AbortController();
      const modal = Object.create(TransientsModal.prototype) as Record<string, unknown>;
      modal.openFlag = true;
      modal.activeTab = 'lightcurves';
      modal.loading = true;
      modal.fetchTimer = null;
      modal.abortCtrl = ctrl;
      modal.reqSeq = 1;
      modal.needsRefresh = false;
      // Cached results from previous parameters already exist
      modal.lcData = { elapsed_ms: 1 };
      modal.snrData = { elapsed_ms: 1 };
      modal.benchmarks = { entries: [] };
      modal.opts = {};
      modal.el = {
        classList: { add: () => {}, remove: () => {} },
        setAttribute: () => {},
      };
      modal.syncTabButtons = () => {};
      modal.redrawActiveTab = () => {};
      modal.refreshAll = async () => {
        refreshCalls += 1;
      };

      (modal.close as (opts?: { silent?: boolean }) => void)({ silent: true });
      assert.equal(ctrl.signal.aborted, true, 'close() must abort in-flight refresh');
      assert.equal(modal.loading, false, 'close() must clear loading flag when aborting');
      assert.equal(modal.needsRefresh, true, 'close() must mark modal dirty when aborting an in-flight refresh');

      (modal.open as () => void)();
      assert.equal(refreshCalls, 1, 'reopen must recompute when previous refresh was aborted even if cached data exists');
      assert.equal(modal.needsRefresh, false, 'reopen must clear needsRefresh flag');

      // Closing when idle (no in-flight refresh) must NOT mark dirty
      (modal.close as (opts?: { silent?: boolean }) => void)({ silent: true });
      assert.equal(modal.needsRefresh, false, 'close() with no pending refresh must not force unnecessary recompute');
      (modal.open as () => void)();
      assert.equal(refreshCalls, 1, 'reopen when clean must reuse cached data');
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
      globalThis.requestAnimationFrame = origRaf;
    }

    // Structural check: all 8 cache-based science modals track dirty state on cancel
    const cachedModals = [
      'components/CmbSpectraModal.ts',
      'components/CosmoEvolutionModal.ts',
      'components/ExoplanetSpecModal.ts',
      'components/GwSmbhModal.ts',
      'components/MlPhaseSpaceModal.ts',
      'components/ReionizationModal.ts',
      'components/TransientsModal.ts',
      'components/XrismSzModal.ts',
    ];
    for (const file of cachedModals) {
      const src = readUi(file);
      assert.match(src, /needs(?:Cluster)?Refresh/, `${file} must track dirty state when aborting a refresh on close`);
      assert.match(src, /cancelPendingRequests\(true\)/, `${file} close/dispose must mark pending refreshes dirty`);
    }
  });

  it('aborts all in-flight VoInteropModal requests on dispose() and ignores stale responses', async () => {
    const origFetch = globalThis.fetch;
    const signals: AbortSignal[] = [];
    const votReq = deferred<Response>();

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return votReq.promise;
    }) as typeof fetch;

    try {
      const modal = Object.create(VoInteropModal.prototype) as Record<string, unknown>;
      modal.openState = true;
      modal.votableKind = 'components';
      modal.lastVotable = null;
      modal.abortCtrls = new Map();
      modal.reqSeqs = new Map();
      modal.votMetaEl = { textContent: '' };
      modal.votUcdRowEl = { innerHTML: '' };
      modal.votPreviewEl = { textContent: '' };
      modal.buildVotableRequestBody = () => ({ kind: 'components' });

      const p = (modal.fetchVotablePreview as () => Promise<void>)();
      assert.equal(signals.length, 1);
      assert.equal(signals[0].aborted, false);

      (modal.dispose as () => void)();
      assert.equal(signals[0].aborted, true, 'dispose() must abort in-flight VoInteropModal fetches');

      votReq.resolve(
        makeJsonResponse({
          table_name: 'stale',
          row_count: 1,
          field_count: 1,
          filename: 'stale.vot',
          fields: [],
          xml: '<VOTABLE/>',
        }),
      );
      await p;
      assert.equal(modal.lastVotable, null, 'Aborted VOTable response must not mutate lastVotable');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('aborts in-flight compute fetch and disconnects ResizeObserver/store on AgnSmbhModal.dispose()', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { clearTimeout: () => {} };
    try {
      let roDisconnected = 0;
      let storeUnsubbed = 0;
      const ctrl = new AbortController();
      const modal = Object.create(AgnSmbhModal.prototype) as Record<string, unknown>;
      modal.openState = true;
      modal.debounceTimer = null;
      modal.reqSeq = 1;
      modal.abortCtrl = ctrl;
      modal.resizeObs = { disconnect: () => { roDisconnected += 1; } };
      modal.unsubStore = () => { storeUnsubbed += 1; };

      (modal.dispose as () => void)();
      assert.equal(ctrl.signal.aborted, true, 'dispose() must abort in-flight AgnSmbhModal fetch');
      assert.equal(roDisconnected, 1, 'dispose() must disconnect ResizeObserver');
      assert.equal(storeUnsubbed, 1, 'dispose() must unsubscribe store listener');
      assert.equal(modal.reqSeq, 2, 'dispose() must increment reqSeq to invalidate stale responses');
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });
});
