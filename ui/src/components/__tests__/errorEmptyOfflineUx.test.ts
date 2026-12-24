import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AgentDashboardModal } from '../AgentDashboardModal';
import { BlindFinderModal } from '../BlindFinderModal';
import { EmceeDynestyToolkitModal } from '../EmceeDynestyToolkitModal';
import { Hdf5Modal } from '../Hdf5Modal';
import { MhdTopologyModal } from '../MhdTopologyModal';
import { MockSpsModal } from '../MockSpsModal';
import { ScalingExplorerModal } from '../ScalingExplorerModal';
import { UniversalImporterModal } from '../UniversalImporterModal';
import { VoigtLabModal } from '../VoigtLabModal';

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

function makeNonJsonErrorResponse(status: number, textBody = '<html>502 Bad Gateway</html>'): Response {
  return {
    ok: false,
    status,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
    text: async () => textBody,
  } as unknown as Response;
}

describe('w61a error, empty-state, offline UX, and async-race hardening', () => {
  it('BlindFinderModal aborts overlapping runBlindFind requests and keeps loading=true until newest settles', async () => {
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
      const modal = Object.create(BlindFinderModal.prototype) as Record<string, unknown>;
      modal.preset = 'cos_ovi_civ';
      modal.uploadedText = null;
      modal.uploadedName = null;
      modal.sigmaThresh = 4.0;
      modal.polyOrder = 5;
      modal.maxComponents = 6;
      modal.deltaBicThreshold = 6.0;
      modal.loading = false;
      modal.errorMsg = null;
      modal.requestSeq = 0;
      modal.requestAbortCtrl = null;
      modal.result = null;
      modal.selectedSystemIdx = 0;
      modal.deblend = null;
      modal.exportBundle = null;
      modal.statusEl = { innerHTML: '' };
      modal.renderMain = () => {};
      modal.refreshExportBundle = async () => {};

      const run1 = (modal as unknown as { runBlindFind: () => Promise<void> }).runBlindFind();
      const run2 = (modal as unknown as { runBlindFind: () => Promise<void> }).runBlindFind();

      assert.equal(signals.length, 2);
      assert.equal(signals[0].aborted, true, 'first blind-find request must be aborted');
      assert.equal(signals[1].aborted, false, 'second blind-find request must remain active');
      assert.equal(modal.loading, true);

      // Older request resolves first with stale object; must be ignored and MUST NOT clear loading
      req1.resolve(
        makeJsonResponse({
          object_name: 'Stale Preset',
          matched_filter: { detections: [] },
          systems: [],
          elapsed_ms: 10,
        }),
      );
      await run1;
      assert.equal(modal.result, null, 'stale blind-find response must not overwrite result');
      assert.equal(modal.loading, true, 'stale finally block must not reset loading while newer request is in flight');

      // Newer request resolves
      req2.resolve(
        makeJsonResponse({
          object_name: 'Fresh Preset',
          matched_filter: { detections: [{ id: 1 }] },
          systems: [{ z_abs: 0.25, primary_line_ids: ['OVI_1032'] }],
          elapsed_ms: 12.3,
        }),
      );
      await run2;
      assert.equal((modal.result as unknown as { object_name: string }).object_name, 'Fresh Preset');
      assert.equal(modal.loading, false, 'latest request finally block must clear loading');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('VoigtLabModal surfaces errors in runAod, runLineIdQuery, and applyContinuumSpline and guards races', async () => {
    const origFetch = globalThis.fetch;
    const statusLog: Array<{ msg: string; tone: string }> = [];

    const modal = Object.create(VoigtLabModal.prototype) as Record<string, unknown>;
    modal.spectrumReqSeq = 0;
    modal.spectrumAbortCtrl = null;
    modal.aodReqSeq = 0;
    modal.aodAbortCtrl = null;
    modal.lineIdReqSeq = 0;
    modal.lineIdAbortCtrl = null;
    modal.jointDoublet = false;
    modal.continuumNodes = [{ x: -100, y: 1.0 }, { x: 100, y: 1.0 }];
    modal.spectrum = {
      line_id: 'OVI_1032',
      label: 'O VI 1032',
      lambda_rest_a: 1031.93,
      f_osc: 0.1325,
      vel_kms: [-100, 0, 100],
      flux_raw: [1, 0.5, 1],
      flux_norm: [1, 0.5, 1],
      flux_err: [0.05, 0.05, 0.05],
      continuum: [1, 1, 1],
    };
    modal.lineWaveInputEl = { value: '1250' };
    modal.lineZInputEl = { value: '0.2' };
    modal.lineTolInputEl = { value: '8' };
    modal.lineResultsBodyEl = { innerHTML: '' };
    modal.setStatus = (msg: string, tone = 'idle') => statusLog.push({ msg, tone });
    modal.updateCanvasHeader = () => {};
    modal.renderSummary = () => {};
    modal.drawCanvas = () => {};

    try {
      // 1. Non-2xx in runAod surfaces status error instead of silent return
      globalThis.fetch = (async () => makeJsonResponse({ error: 'AOD solver offline' }, false, 503)) as typeof fetch;
      await (modal as unknown as { runAod: () => Promise<void> }).runAod();
      assert.ok(
        statusLog.some((s) => s.msg.includes('AOD error: AOD solver offline') && s.tone === 'warn'),
        'runAod must surface non-2xx errors',
      );

      // 2. Non-2xx in runLineIdQuery renders inline error row instead of silent return
      globalThis.fetch = (async () => makeNonJsonErrorResponse(502)) as typeof fetch;
      await (modal as unknown as { runLineIdQuery: () => Promise<void> }).runLineIdQuery();
      assert.match(
        (modal.lineResultsBodyEl as { innerHTML: string }).innerHTML,
        /Line ID error: HTTP 502/,
        'runLineIdQuery must render inline error on non-2xx response',
      );

      // 3. Network failure in applyContinuumSpline surfaces status error
      globalThis.fetch = (async () => {
        throw new Error('Failed to fetch');
      }) as typeof fetch;
      await (modal as unknown as { applyContinuumSpline: (reset: boolean) => Promise<void> }).applyContinuumSpline(false);
      assert.ok(
        statusLog.some((s) => s.msg.includes('Continuum update failed: Failed to fetch') && s.tone === 'warn'),
        'applyContinuumSpline must surface network errors',
      );

      // 4. Overlapping loadDemoPreset aborts stale request and ignores stale payload
      const signals: AbortSignal[] = [];
      const req1 = deferred<Response>();
      const req2 = deferred<Response>();
      let idx = 0;
      let appliedName = '';
      modal.applyLoadedSpectrum = (d: { label: string }) => {
        appliedName = d.label;
      };
      globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        idx += 1;
        return idx === 1 ? req1.promise : req2.promise;
      }) as typeof fetch;

      const p1 = (modal as unknown as { loadDemoPreset: (p: string) => Promise<void> }).loadDemoPreset('demo_cos_ovi');
      const p2 = (modal as unknown as { loadDemoPreset: (p: string) => Promise<void> }).loadDemoPreset('demo_hires_mgii');
      assert.equal(signals[0].aborted, true);
      assert.equal(signals[1].aborted, false);

      req1.resolve(makeJsonResponse({ object_name: 'J1133+0327', label: 'Stale O VI' }));
      await p1;
      assert.equal(appliedName, '', 'stale preset must not apply');

      req2.resolve(makeJsonResponse({ object_name: 'J1133+0327', label: 'Fresh Mg II' }));
      await p2;
      assert.equal(appliedName, 'Fresh Mg II');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('UniversalImporterModal restores loadBtnEl after failed re-inspect and handles non-JSON 502 errors', async () => {
    const origFetch = globalThis.fetch;
    const statusLog: Array<{ msg: string; isError: boolean }> = [];

    const modal = Object.create(UniversalImporterModal.prototype) as Record<string, unknown>;
    modal.activeSource = { kind: 'demo', demo_id: 'swift_eagle' };
    modal.report = {
      dataset_name: 'Existing Valid Report',
      suggested_mapping: {},
      suggested_units: {},
      diagnostics: { num_gas_cells: 1000, elapsed_ms: 5 },
    };
    modal.reportSource = modal.activeSource;
    // Load is only enabled when every required field (x, y, z, density, temperature) is mapped.
    modal.currentMapping = { x: 'x', y: 'y', z: 'z', density: 'rho', temperature: 'u' };
    modal.currentUnits = { preset: 'swift' };
    modal.busy = false;
    modal.loadingSnapshot = false;
    modal.inspectReqSeq = 0;
    modal.inspectAbortCtrl = null;
    modal.loadReqSeq = 0;
    modal.loadAbortCtrl = null;
    modal.loadBtnEl = { disabled: false, textContent: 'Load into 3D' };
    modal.setStatus = (msg: string, isError: boolean) => statusLog.push({ msg, isError });

    try {
      globalThis.fetch = (async () => makeNonJsonErrorResponse(502)) as typeof fetch;

      await (modal as unknown as { runInspect: (useOverrides: boolean) => Promise<void> }).runInspect(true);
      assert.equal(modal.busy, false);
      assert.equal(
        (modal.loadBtnEl as { disabled: boolean }).disabled,
        false,
        'loadBtnEl must be re-enabled when a valid report already exists and re-inspect fails',
      );
      assert.ok(
        statusLog.some((s) => s.isError && s.msg.includes('HTTP 502') && !s.msg.includes('Unexpected token')),
        'runInspect must report HTTP 502 cleanly instead of JSON SyntaxError',
      );

      // loadIntoStudio on non-JSON 503 must also report HTTP 503 cleanly and restore button
      globalThis.fetch = (async () => makeNonJsonErrorResponse(503)) as typeof fetch;
      await (modal as unknown as { loadIntoStudio: () => Promise<void> }).loadIntoStudio();
      assert.equal(modal.loadingSnapshot, false);
      assert.equal((modal.loadBtnEl as { disabled: boolean }).disabled, false);
      assert.equal((modal.loadBtnEl as { textContent: string }).textContent, 'Load into 3D');
      assert.ok(
        statusLog.some((s) => s.isError && s.msg.includes('Load failed: HTTP 503')),
        'loadIntoStudio must report HTTP 503 cleanly on non-JSON error body',
      );

      // Switching to a different source whose inspect fails must keep loadBtnEl disabled
      // and prevent loadIntoStudio from mixing source B with source A's report.
      modal.activeSource = { kind: 'demo', demo_id: 'fire2_m12i' };
      globalThis.fetch = (async () => makeNonJsonErrorResponse(502)) as typeof fetch;
      await (modal as unknown as { runInspect: (useOverrides: boolean) => Promise<void> }).runInspect(false);
      assert.equal(modal.busy, false);
      assert.equal(
        (modal.loadBtnEl as { disabled: boolean }).disabled,
        true,
        'loadBtnEl must remain disabled when inspecting a different source fails',
      );
      let loadCalled = false;
      globalThis.fetch = (async () => {
        loadCalled = true;
        return makeNonJsonErrorResponse(500);
      }) as typeof fetch;
      await (modal as unknown as { loadIntoStudio: () => Promise<void> }).loadIntoStudio();
      assert.equal(loadCalled, false, 'loadIntoStudio must refuse to load when report belongs to a different source');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('Hdf5Modal.openPath aborts older open requests so stale snapshots never overwrite the active simulation', async () => {
    const origFetch = globalThis.fetch;
    const signals: AbortSignal[] = [];
    const req1 = deferred<Response>();
    const req2 = deferred<Response>();
    let idx = 0;

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      idx += 1;
      return idx === 1 ? req1.promise : req2.promise;
    }) as typeof fetch;

    try {
      const committed: string[] = [];
      const modal = Object.create(Hdf5Modal.prototype) as Record<string, unknown>;
      modal.openReqId = 0;
      modal.openAbortCtrl = null;
      modal.feedbackEl = {
        textContent: '',
        classList: {
          add: () => {},
          remove: () => {},
        },
      };
      modal.getSubvolumeFilter = () => ({});
      modal.inspectionOf = () => ({});
      modal.centerProblem = () => null;
      for (const name of ['claimRegionFor', 'startLoadFeedback', 'stopLoadPoll']) modal[name] = () => {};
      modal.buildCosmicObjectFromOpenResponse = (path: string) => ({
        object: { id: path, name: path, cells: 100 },
        latencyMs: 5,
      });
      modal.commitLoadedSnapshot = (obj: { name: string }) => {
        committed.push(obj.name);
      };

      const open1 = (modal as unknown as { openPath: (p: string) => Promise<void> }).openPath('/data/slow_old.hdf5');
      const open2 = (modal as unknown as { openPath: (p: string) => Promise<void> }).openPath('/data/fast_new.hdf5');

      assert.equal(signals.length, 2);
      assert.equal(signals[0].aborted, true, 'first openPath request must be aborted');
      assert.equal(signals[1].aborted, false, 'second openPath request must remain active');

      // Second finishes first, then first finishes late
      req2.resolve(makeJsonResponse({ name: 'fast_new' }));
      await open2;
      req1.resolve(makeJsonResponse({ name: 'slow_old' }));
      await open1;

      assert.deepEqual(committed, ['/data/fast_new.hdf5'], 'only the latest openPath request may commit');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('AgentDashboardModal.refreshAll surfaces errorBanner on non-2xx API responses instead of masking as empty', async () => {
    const modal = Object.create(AgentDashboardModal.prototype) as Record<string, unknown>;
    modal.apiBase = 'http://localhost:8790';
    modal.refreshSeq = 0;
    modal.refreshAbortCtrl = null;
    modal.destroyed = false;
    modal.openState = false;
    modal.loading = false;
    modal.errorBanner = '';
    modal.tasks = [];
    modal.artifacts = [];
    modal.skills = [];
    modal.automations = [];
    modal.manifest = null;
    modal.updateStatusBanner = () => {};
    modal.renderNav = () => {};
    modal.renderBody = () => {};
    modal.syncDefaultUseServerEnv = () => {};

    // Case 1: All 5 workspace endpoints return 503
    modal.fetchImpl = async (url: string) => {
      if (url.includes('/api/ai/providers') || url.includes('detect')) {
        return makeJsonResponse({}, false, 503);
      }
      return makeJsonResponse({ error: 'Service Unavailable' }, false, 503);
    };

    await (modal as unknown as { refreshAll: () => Promise<void> }).refreshAll();
    assert.match(
      modal.errorBanner as string,
      /Workspace API request failed.*HTTP 503/,
      'all-503 response must populate errorBanner',
    );

    // Case 2: Partial failure (tasks 200, artifacts 500)
    modal.fetchImpl = async (url: string) => {
      if (url.endsWith('/api/ai/artifacts')) {
        return makeJsonResponse({ error: 'boom' }, false, 500);
      }
      return makeJsonResponse({ tasks: [{ id: 't1' }], skills: [], automations: [], tools: [] }, true, 200);
    };

    await (modal as unknown as { refreshAll: () => Promise<void> }).refreshAll();
    assert.match(
      modal.errorBanner as string,
      /Some workspace endpoints failed.*artifacts \(HTTP 500\)/,
      'partial non-2xx failure must populate errorBanner while preserving loaded tasks',
    );
    assert.equal((modal.tasks as unknown[]).length, 1);

    // Case 3: HTTP 200 with malformed / non-JSON body must still surface in errorBanner
    modal.fetchImpl = async (url: string) => {
      if (url.endsWith('/api/ai/artifacts')) {
        return {
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError('Unexpected end of JSON input');
          },
          text: async () => '{truncated',
        } as unknown as Response;
      }
      return makeJsonResponse({ tasks: [{ id: 't2' }], skills: [], automations: [], tools: [] }, true, 200);
    };

    await (modal as unknown as { refreshAll: () => Promise<void> }).refreshAll();
    assert.match(
      modal.errorBanner as string,
      /Some workspace endpoints failed.*artifacts \(invalid JSON\)/,
      'HTTP 200 with malformed JSON must populate errorBanner while preserving valid endpoints',
    );
    assert.equal((modal.tasks as Array<{ id: string }>)[0]?.id, 't2');
  });

  it('ScalingExplorerModal.openSubhaloDossier aborts stale dossier fetches and ignores late responses', async () => {
    const origFetch = globalThis.fetch;
    const origRaf = globalThis.requestAnimationFrame;
    const signals: AbortSignal[] = [];
    const reqA = deferred<Response>();
    const reqB = deferred<Response>();
    let idx = 0;

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      idx += 1;
      return idx === 1 ? reqA.promise : reqB.promise;
    }) as typeof fetch;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    }) as typeof requestAnimationFrame;

    try {
      const renderedIds: number[] = [];
      const modal = Object.create(ScalingExplorerModal.prototype) as Record<string, unknown>;
      modal.suppSelectedId = null;
      modal.suppDossier = null;
      modal.suppDossierReqId = 0;
      modal.suppDossierAbortCtrl = null;
      modal.dossierDrawerEl = { hidden: true };
      modal.dossierHeadTitleEl = { textContent: '' };
      modal.dossierHeadSubEl = { textContent: '' };
      modal.dossierBodyEl = { innerHTML: '' };
      modal.syncSuppActionBar = () => {};
      modal.drawPlot = () => {};
      modal.renderSubhaloDossier = (d: { subhalo_id: number }) => {
        renderedIds.push(d.subhalo_id);
      };

      const pA = (modal as unknown as { openSubhaloDossier: (id: number) => Promise<void> }).openSubhaloDossier(101);
      const pB = (modal as unknown as { openSubhaloDossier: (id: number) => Promise<void> }).openSubhaloDossier(202);

      assert.equal(signals[0].aborted, true, 'Subhalo A dossier request must be aborted');
      assert.equal(signals[1].aborted, false, 'Subhalo B dossier request must remain active');

      reqB.resolve(makeJsonResponse({ subhalo_id: 202, groups: [] }));
      await pB;
      reqA.resolve(makeJsonResponse({ subhalo_id: 101, groups: [] }));
      await pA;

      assert.deepEqual(renderedIds, [202], 'stale Subhalo A dossier must not overwrite Subhalo B');
      assert.equal((modal.suppDossier as { subhalo_id: number }).subhalo_id, 202);
    } finally {
      globalThis.fetch = origFetch;
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  it('MockSpsModal.refreshSspComparator guards overlapping slider races and surfaces errors', async () => {
    const origFetch = globalThis.fetch;
    const signals: AbortSignal[] = [];
    const req1 = deferred<Response>();
    const req2 = deferred<Response>();
    let idx = 0;

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      idx += 1;
      return idx === 1 ? req1.promise : req2.promise;
    }) as typeof fetch;

    try {
      const modal = Object.create(MockSpsModal.prototype) as Record<string, unknown>;
      modal.sspAgeGyr = 1.0;
      modal.sspFeH = 0.0;
      modal.tauVIsm = 0.2;
      modal.tauVBc = 0.3;
      modal.includeNebular = true;
      modal.sspReqSeq = 0;
      modal.sspAbortCtrl = null;
      modal.sspData = null;
      modal.openFlag = false;
      modal.activeTab = 'spectrum';
      modal.statusEl = { textContent: '' };
      modal.renderLickTable = () => {};
      modal.drawSpectrumCanvas = () => {};

      const p1 = (modal as unknown as { refreshSspComparator: () => Promise<void> }).refreshSspComparator();
      const p2 = (modal as unknown as { refreshSspComparator: () => Promise<void> }).refreshSspComparator();

      assert.equal(signals[0].aborted, true);
      assert.equal(signals[1].aborted, false);

      req1.resolve(makeJsonResponse({ age_gyr: 0.5 }));
      await p1;
      assert.equal(modal.sspData, null, 'stale SSP response must not overwrite sspData');

      req2.resolve(makeJsonResponse({ error: 'SSP table missing' }, false, 500));
      await p2;
      assert.match(
        (modal.statusEl as { textContent: string }).textContent,
        /SSP comparator error: SSP table missing/,
        'refreshSspComparator must surface HTTP error instead of swallowing it',
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('EmceeDynestyToolkitModal.drawModelFit and MhdTopologyModal.drawTurbulenceCanvas guard empty/zero arrays cleanly', () => {
    const drawnTexts: string[] = [];
    let sawInvalidCoord = false;
    const checkFinite = (...nums: number[]) => {
      if (nums.some((n) => !Number.isFinite(n))) sawInvalidCoord = true;
    };

    const fakeCtx = {
      fillStyle: '',
      strokeStyle: '',
      font: '',
      textAlign: '',
      textBaseline: '',
      lineWidth: 1,
      setTransform: () => {},
      clearRect: () => {},
      fillRect: (x: number, y: number, w: number, h: number) => checkFinite(x, y, w, h),
      strokeRect: (x: number, y: number, w: number, h: number) => checkFinite(x, y, w, h),
      beginPath: () => {},
      moveTo: (x: number, y: number) => checkFinite(x, y),
      lineTo: (x: number, y: number) => checkFinite(x, y),
      closePath: () => {},
      fill: () => {},
      stroke: () => {},
      save: () => {},
      restore: () => {},
      rect: () => {},
      clip: () => {},
      setLineDash: () => {},
      fillText: (text: string, x: number, y: number) => {
        checkFinite(x, y);
        drawnTexts.push(text);
      },
    };

    const fakeCanvas = {
      width: 600,
      height: 300,
      style: {},
      parentElement: {
        getBoundingClientRect: () => ({ width: 600, height: 300 }),
      },
      getBoundingClientRect: () => ({ width: 600, height: 300 }),
      getContext: () => fakeCtx,
    };

    // 1. EmceeDynestyToolkitModal with empty predictive & data arrays
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).window = { devicePixelRatio: 1 };
    (globalThis as Record<string, unknown>).document = {
      documentElement: { dataset: { theme: 'dark' }, getAttribute: () => 'dark' },
    };
    try {
      const emcee = Object.create(EmceeDynestyToolkitModal.prototype) as Record<string, unknown>;
      emcee.dialog = { querySelector: () => fakeCanvas };
      (emcee as unknown as { drawModelFit: (resp: unknown) => void }).drawModelFit({
        predictive: [],
        data: [],
        xlabel: 'x',
        ylabel: 'y',
      });
      assert.equal(sawInvalidCoord, false, 'drawModelFit must not emit NaN/Infinity coordinates on empty data');
      assert.ok(
        drawnTexts.some((t) => t.includes('No finite model-fit points')),
        'drawModelFit must render empty-state text',
      );

      // 2. MhdTopologyModal with empty turb.bins = [] (must NOT show stuck 'Computing...' message)
      drawnTexts.length = 0;
      const mhd = Object.create(MhdTopologyModal.prototype) as Record<string, unknown>;
      mhd.turbCanvasEl = fakeCanvas;
      mhd.data = {
        turbulence: {
          bins: [],
          eb_ek_ratio: 0.5,
        },
      };
      (mhd as unknown as { drawTurbulencePanel: () => void }).drawTurbulencePanel();
      assert.equal(sawInvalidCoord, false);
      assert.ok(
        drawnTexts.some((t) => t.includes('No 3D FFT MHD power spectrum bins available')),
        'empty turb.bins must render empty state instead of stuck loading text',
      );
      assert.ok(
        !drawnTexts.some((t) => t.includes('Computing 3D FFT')),
        'empty turb.bins must not display Computing... loading text',
      );

      // 3. MhdTopologyModal with >=2 bins but all zero energies (allVals = [])
      drawnTexts.length = 0;
      mhd.data = {
        turbulence: {
          bins: [
            { k_kpc_inv: 0.1, e_k: 0, e_k_sol: 0, e_k_comp: 0, e_b: 0 },
            { k_kpc_inv: 0.2, e_k: 0, e_k_sol: 0, e_k_comp: 0, e_b: 0 },
          ],
          eb_ek_ratio: 0.5,
        },
      };
      (mhd as unknown as { drawTurbulencePanel: () => void }).drawTurbulencePanel();
      assert.equal(sawInvalidCoord, false, 'zero-energy bins must not emit Infinity/NaN coordinates');
      assert.ok(
        drawnTexts.some((t) => t.includes('No positive MHD spectral energy')),
        'zero-energy bins must render empty-state message',
      );
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
    }
  });
});
