import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { ChemEvoModal } from '../ChemEvoModal';
import { CosmicRaysModal } from '../CosmicRaysModal';
import { JwstAlmaModal } from '../JwstAlmaModal';
import { LssBaoModal } from '../LssBaoModal';
import { LyaMcrtModal } from '../LyaMcrtModal';
import { MultiSimCompareModal } from '../MultiSimCompareModal';
import { ProtoDiskModal } from '../ProtoDiskModal';
import { StarforgeGmcModal } from '../StarforgeGmcModal';
import { StellarEvoModal } from '../StellarEvoModal';
import { StellarWindModal } from '../StellarWindModal';
import { SubstructureLabModal } from '../SubstructureLabModal';
import { withDom } from '../../test/domHarness';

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

const ASTRO_LAB_MODALS = [
  { file: 'components/StellarEvoModal.ts', timer: 'fetchTimer' },
  { file: 'components/StellarWindModal.ts', timer: 'fetchTimer' },
  { file: 'components/NeutronStarModal.ts', timer: 'fetchTimer' },
  { file: 'components/XrayBinaryModal.ts', timer: 'fetchTimer' },
  { file: 'components/GrbAfterglowModal.ts', timer: 'fetchTimer' },
  { file: 'components/BlazarNeutrinoModal.ts', timer: 'fetchTimer' },
  { file: 'components/GwSmbhModal.ts', timer: 'fetchTimer' },
  { file: 'components/PdrAstrochemModal.ts', timer: 'fetchTimer' },
  { file: 'components/ProtoDiskModal.ts', timer: 'fetchTimer' },
  { file: 'components/HabitabilityEbmModal.ts', timer: 'fetchTimer' },
  { file: 'components/CosmicRaysModal.ts', timer: 'debounceTimer' },
  { file: 'components/ReionizationModal.ts', timer: 'fetchTimer' },
  { file: 'components/CmbSpectraModal.ts', timer: 'fetchTimer' },
  { file: 'components/LssBaoModal.ts', timer: 'fetchTimer' },
  { file: 'components/TransientsModal.ts', timer: 'fetchTimer' },
  { file: 'components/StarforgeGmcModal.ts', timer: 'sliderTimer' },
  { file: 'components/ChemEvoModal.ts', timer: 'sliderDebounce' },
] as const;

describe('Astrophysics labs UI modals hardening (XSS, AbortController, races, leaks, a11y)', () => {
  it('escapes HTML in ProtoDiskModal.renderKpis() co_line_label before inserting <sup>12</sup>CO', () => {
    const modal = Object.create(ProtoDiskModal.prototype) as Record<string, unknown>;
    const kpiStripEl = { innerHTML: '' };
    const contBadge = { textContent: '' };
    const mom1Badge = { innerHTML: '' };
    const toomreBadge = { innerHTML: '' };
    const kinkCutBadge = { innerHTML: '' };
    const slots: Record<string, unknown> = {
      '[data-slot="cont-badge"]': contBadge,
      '[data-slot="mom1-badge"]': mom1Badge,
      '[data-slot="toomre-badge"]': toomreBadge,
      '[data-slot="kink-cut-badge"]': kinkCutBadge,
    };
    modal.kpiStripEl = kpiStripEl;
    modal.el = { querySelector: (sel: string) => slots[sel] ?? null };

    const payload = {
      snowlines: [
        { formula: 'H2O', radius_au: 2.5 },
        { formula: 'CO', radius_au: 30.0 },
      ],
      planet_gaps: [
        {
          gap_depth_ratio: 0.2,
          kanagawa_k: 45,
          radius_au: 50,
          st_1mm_at_ring: 0.05,
          pinte_kink_dv_kms: 0.35,
        },
      ],
      q_toomre_min: 3.1,
      q_toomre_min_r_au: 70,
      t_1au_k: 180,
      max_kink_dv_kms: 0.35,
      co_line_label: '12CO (2-1) <img src=x onerror=alert(1)>',
      total_flux_mjy: 410,
      peak_intensity_mjy_beam: 12.3,
      peak_tb_k: 42,
      beam_fwhm_arcsec: 0.035,
      beam_fwhm_au: 5.0,
      wavelength_mm: 1.25,
      v_los_max_kms: 4.5,
    };

    (modal.renderKpis as (d: unknown) => void)(payload);

    assert.ok(kpiStripEl.innerHTML.includes('<sup>12</sup>CO'), 'KPI strip must render superscript 12CO');
    assert.ok(!kpiStripEl.innerHTML.includes('<img'), 'KPI strip must not inject raw <img tag');
    assert.ok(kpiStripEl.innerHTML.includes('&lt;img'), 'KPI strip must HTML-escape co_line_label');

    assert.ok(mom1Badge.innerHTML.includes('<sup>12</sup>CO'), 'mom1 badge must render superscript 12CO');
    assert.ok(!mom1Badge.innerHTML.includes('<img'), 'mom1 badge must not inject raw <img tag');
    assert.ok(mom1Badge.innerHTML.includes('&lt;img'), 'mom1 badge must HTML-escape co_line_label');
  });

  it('aborts superseded ProtoDiskModal.refreshAll() and ignores stale non-AbortError rejections', async () => {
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
      const modal = Object.create(ProtoDiskModal.prototype) as Record<string, unknown>;
      modal.reqSeq = 0;
      modal.abortCtrl = null;
      modal.benchmarks = { presets: [] };
      modal.statusEl = { textContent: '' };
      modal.buildRequestPayload = () => ({ preset: 'hd163296' });
      modal.renderKpis = () => {};
      modal.renderGapTable = () => {};
      modal.renderSnowlineTable = () => {};
      modal.renderBenchmarksTable = () => {};
      modal.redrawActiveTab = () => {};

      const p1 = (modal.refreshAll as (loadBench: boolean) => Promise<void>)(false);
      const p2 = (modal.refreshAll as (loadBench: boolean) => Promise<void>)(false);

      assert.equal(signals.length, 2);
      assert.equal(signals[0].aborted, true, 'First request signal must be aborted on supersede');
      assert.equal(signals[1].aborted, false, 'Second request signal must remain active');

      req2.resolve(makeJsonResponse({ preset_name: 'HD 163296 (DSHARP)', elapsed_ms: 4.2 }));
      await p2;
      assert.equal((modal.statusEl as { textContent: string }).textContent, 'HD 163296, 4.2 ms');

      // Stale call #1 rejects with a generic error after call #2 succeeded
      req1.reject(new Error('stale timeout'));
      await p1;
      assert.equal(
        (modal.statusEl as { textContent: string }).textContent,
        'HD 163296, 4.2 ms',
        'Stale rejection must not clobber newer status text',
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('guards StellarEvoModal.refreshAll() after await resp.json() against mid-parse superseding calls', async () => {
    const origFetch = globalThis.fetch;
    const json1 = deferred<unknown>();
    const json2 = deferred<unknown>();
    let callIdx = 0;

    globalThis.fetch = (async () => {
      callIdx += 1;
      const d = callIdx === 1 ? json1 : json2;
      return {
        ok: true,
        status: 200,
        json: () => d.promise,
      } as unknown as Response;
    }) as typeof fetch;

    try {
      const modal = Object.create(StellarEvoModal.prototype) as Record<string, unknown>;
      modal.reqSeq = 0;
      modal.abortCtrl = null;
      modal.benchmarks = { clusters: [] };
      modal.data = null;
      modal.statusEl = { textContent: '' };
      modal.opts = {};
      modal.buildPayload = () => ({ preset: 'pleiades' });
      modal.renderKpis = () => {};
      modal.renderBadges = () => {};
      modal.renderBenchmarkTables = () => {};
      modal.redrawActiveTab = () => {};

      const p1 = (modal.refreshAll as (loadBench: boolean) => Promise<void>)(false);
      // Let p1 advance past await Promise.all(promises) into await resps[0].json()
      await Promise.resolve();
      await Promise.resolve();

      const p2 = (modal.refreshAll as (loadBench: boolean) => Promise<void>)(false);
      json2.resolve({ isochrone: [1, 2, 3], elapsed_ms: 2.5 });
      await p2;
      assert.deepEqual((modal.data as { isochrone: number[] }).isochrone, [1, 2, 3]);

      // Now stale json1 resolves late — must NOT overwrite modal.data
      json1.resolve({ isochrone: [999], elapsed_ms: 99.9 });
      await p1;
      assert.deepEqual(
        (modal.data as { isochrone: number[] }).isochrone,
        [1, 2, 3],
        'Stale post-json payload must not overwrite newer data',
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('guards StarforgeGmcModal and ChemEvoModal catch blocks with sequence checks', async () => {
    const origFetch = globalThis.fetch;
    const origWindow = (globalThis as Record<string, unknown>).window;
    const clearedTimers: number[] = [];
    (globalThis as Record<string, unknown>).window = {
      clearTimeout: (id: number) => clearedTimers.push(id),
    };

    try {
      // StarforgeGmcModal: stale non-AbortError rejection must not overwrite status
      const sfReq1 = deferred<Response>();
      const sfReq2 = deferred<Response>();
      let sfCall = 0;
      globalThis.fetch = (async () => {
        sfCall += 1;
        return sfCall === 1 ? sfReq1.promise : sfReq2.promise;
      }) as typeof fetch;

      const sf = Object.create(StarforgeGmcModal.prototype) as Record<string, unknown>;
      sf.reqSeq = 0;
      sf.abortCtrl = null;
      sf.sliderTimer = 77;
      sf.openState = true;
      sf.presetId = 'm2e4_solar';
      sf.tOverTff = 1.0;
      sf.statusEl = { textContent: '' };
      sf.opts = {};
      sf.renderDataPanels = () => {};
      sf.redrawActiveCanvas = () => {};
      sf.el = { classList: { remove: () => {} }, setAttribute: () => {} };

      const sfp1 = (sf.fetchAnalysis as () => Promise<void>)();
      const sfp2 = (sf.fetchAnalysis as () => Promise<void>)();
      sfReq2.resolve(makeJsonResponse({ elapsed_ms: 3.1 }));
      // Stub requestAnimationFrame
      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = (() => 1) as typeof requestAnimationFrame;
      try {
        await sfp2;
        assert.equal((sf.statusEl as { textContent: string }).textContent, '3.1 ms');
        sfReq1.reject(new Error('stale failure'));
        await sfp1;
        assert.equal((sf.statusEl as { textContent: string }).textContent, '3.1 ms');
      } finally {
        globalThis.requestAnimationFrame = origRaf;
      }

      // ChemEvoModal.close() clears sliderDebounce, aborts abortCtrl, and disconnects ResizeObserver
      let roDisc = 0;
      const ctrl = new AbortController();
      const ce = Object.create(ChemEvoModal.prototype) as Record<string, unknown>;
      ce.openState = true;
      ce.sliderDebounce = 88;
      ce.abortCtrl = ctrl;
      ce.reqSeq = 0;
      ce.ro = { disconnect: () => { roDisc += 1; } };
      ce.opts = {};
      ce.el = { classList: { remove: () => {} }, setAttribute: () => {} };

      (ce.close as (opts?: { silent?: boolean }) => void)({ silent: true });
      assert.equal(ctrl.signal.aborted, true, 'ChemEvoModal.close() must abort in-flight fetch');
      assert.ok(clearedTimers.includes(88), 'ChemEvoModal.close() must clear pending sliderDebounce');
      assert.equal(roDisc, 1, 'ChemEvoModal.close() must disconnect ResizeObserver');
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });

  it('toggles aria-hidden and cleans up timer, fetch, ResizeObserver, and store listener on CosmicRaysModal', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const clearedTimers: number[] = [];
    (globalThis as Record<string, unknown>).window = {
      clearTimeout: (id: number) => clearedTimers.push(id),
    };

    try {
      const attrs: Record<string, string> = {};
      let roDisconnected = 0;
      let storeUnsubbed = 0;
      const ctrl = new AbortController();

      const cr = Object.create(CosmicRaysModal.prototype) as Record<string, unknown>;
      cr.openState = true;
      cr.debounceTimer = 123;
      cr.abortCtrl = ctrl;
      cr.benchAbortCtrl = null;
      cr.fetchSeq = 1;
      cr.resizeObserver = { disconnect: () => { roDisconnected += 1; } };
      cr.unsubStore = () => { storeUnsubbed += 1; };
      cr.opts = {};
      cr.el = {
        classList: { add: () => {}, remove: () => {} },
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
      };

      (cr.close as (opts?: { silent?: boolean }) => void)({ silent: true });
      assert.equal(attrs['aria-hidden'], 'true', 'CosmicRaysModal.close() must set aria-hidden="true"');
      assert.ok(clearedTimers.includes(123), 'CosmicRaysModal.close() must clear debounceTimer');
      assert.equal(ctrl.signal.aborted, true, 'CosmicRaysModal.close() must abort active AbortController');
      assert.equal(roDisconnected, 1, 'CosmicRaysModal.close() must disconnect ResizeObserver');

      (cr.destroy as () => void)();
      assert.equal(storeUnsubbed, 1, 'CosmicRaysModal.destroy() must unsubscribe from store');
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });

  it('marks cached modals dirty on close when a debounced or in-flight request is canceled and recomputes on reopen', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origRaf = globalThis.requestAnimationFrame;
    const clearedTimers: number[] = [];
    (globalThis as Record<string, unknown>).window = {
      clearTimeout: (id: number) => clearedTimers.push(id),
    };
    globalThis.requestAnimationFrame = (() => 1) as typeof requestAnimationFrame;

    try {
      const cases = [
        { name: 'StellarEvoModal', Ctor: StellarEvoModal, hasBenchmarks: true },
        { name: 'LssBaoModal', Ctor: LssBaoModal, hasBenchmarks: true },
        { name: 'ProtoDiskModal', Ctor: ProtoDiskModal, hasBenchmarks: true },
        { name: 'StellarWindModal', Ctor: StellarWindModal, hasBenchmarks: false },
      ];

      for (const { name, Ctor, hasBenchmarks } of cases) {
        const modal = Object.create(Ctor.prototype) as Record<string, unknown>;
        let refreshCalls = 0;
        let redrawCalls = 0;
        const ctrl = new AbortController();

        modal.openFlag = true;
        modal.needsRefresh = false;
        modal.data = { cached: true };
        if (hasBenchmarks) {
          modal.benchmarks = { cached: true };
        }
        modal.fetchTimer = 42;
        modal.abortCtrl = ctrl;
        modal.benchAbortCtrl = null;
        modal.reqSeq = 1;
        modal.resizeObserver = null;
        modal.opts = {};
        modal.el = {
          classList: { add: () => {}, remove: () => {} },
          setAttribute: () => {},
          querySelector: () => null,
        };
        modal.attachResizeObserver = () => {};
        modal.detachResizeObserver = () => {};
        modal.syncTabButtons = () => {};
        modal.refreshAll = async () => {
          refreshCalls += 1;
        };
        modal.redrawActiveTab = () => {
          redrawCalls += 1;
        };

        (modal.close as (opts?: { silent?: boolean }) => void)({ silent: true });
        assert.equal(ctrl.signal.aborted, true, `${name}: close() must abort pending request`);
        assert.equal(modal.needsRefresh, true, `${name}: close() must mark modal dirty when canceling pending work`);

        (modal.open as () => void)();
        assert.equal(refreshCalls, 1, `${name}: reopen after canceled request must recompute even with cached data`);
        assert.equal(modal.needsRefresh, false, `${name}: open() must clear needsRefresh after scheduling refresh`);
        assert.equal(redrawCalls, 0, `${name}: open() should refresh instead of only redrawing stale data`);

        // Closing when nothing is pending must NOT mark dirty
        (modal.close as (opts?: { silent?: boolean }) => void)({ silent: true });
        assert.equal(modal.needsRefresh, false, `${name}: idle close() must not mark modal dirty`);
      }
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  it('enforces AbortController, timer cleanup, ResizeObserver disconnect, store unsubscribe, and aria-hidden across all 17 astro lab modals', () => {
    for (const { file, timer } of ASTRO_LAB_MODALS) {
      const src = readUi(file);
      assert.match(src, /new AbortController\(\)/, `${file}: must instantiate AbortController`);
      assert.match(src, /signal:\s*ctrl\.signal/, `${file}: must pass signal: ctrl.signal to compute fetches`);
      assert.match(src, /this\.unsubStore\s*=\s*store\.subscribe\(/, `${file}: must save store.subscribe() unsubscribe handle`);
      assert.match(src, /this\.unsubStore\?\.\(\)/, `${file}: must invoke unsubStore() on teardown`);
      assert.match(src, /\bdestroy\s*\(\s*\)\s*:\s*void/, `${file}: must expose destroy(): void`);
      assert.match(src, /\.disconnect\(\)/, `${file}: must disconnect ResizeObserver`);
      assert.match(
        src,
        new RegExp(`window\\.clearTimeout\\(this\\.${timer}\\)`),
        `${file}: must clear ${timer}`,
      );
      assert.match(src, /cancelPendingRequests\(/, `${file}: must cancel pending timer/fetches on close/destroy`);
      assert.match(src, /setAttribute\('aria-hidden',\s*'true'\)/, `${file}: must set aria-hidden="true"`);
      assert.match(src, /setAttribute\('aria-hidden',\s*'false'\)/, `${file}: must set aria-hidden="false"`);
    }
  });

  it('aborts in-flight fetches on close() and suppresses post-close DOM updates and error toasts in LyaMcrt, MultiSimCompare, JwstAlma, and SubstructureLab', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      const recordedSignals: AbortSignal[] = [];
      let pendingRejects: Array<(err: unknown) => void> = [];
      let pendingResolves: Array<(resp: Response) => void> = [];

      globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
        if (init?.signal) recordedSignals.push(init.signal);
        return new Promise<Response>((res, rej) => {
          pendingResolves.push(res);
          pendingRejects.push(rej);
        });
      }) as typeof fetch;

      try {
        // 1. LyaMcrtModal
        recordedSignals.length = 0;
        pendingRejects = [];
        pendingResolves = [];
        const lya = new LyaMcrtModal();
        document.body.appendChild(lya.el);
        lya.open();
        assert.equal(recordedSignals.length, 2, 'LyaMcrtModal must pass AbortSignals to benchmarks and run fetches');
        assert.ok(recordedSignals.every((s) => !s.aborted));
        lya.close({ silent: true });
        assert.ok(recordedSignals.every((s) => s.aborted), 'LyaMcrtModal.close() must abort in-flight fetches');
        const statusBefore = (lya as unknown as { statusEl: HTMLElement }).statusEl.textContent;
        for (const rej of pendingRejects) rej(new Error('late network error'));
        for (const res of pendingResolves) res(makeJsonResponse({}));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal((lya as unknown as { result: unknown }).result, null);
        assert.equal((lya as unknown as { statusEl: HTMLElement }).statusEl.textContent, statusBefore);
        lya.destroy();

        // 2. MultiSimCompareModal
        recordedSignals.length = 0;
        pendingRejects = [];
        pendingResolves = [];
        const compareNotices: string[] = [];
        const msc = new MultiSimCompareModal({ onNotify: (msg) => compareNotices.push(msg) });
        document.body.appendChild(msc.el);
        msc.open();
        assert.equal(recordedSignals.length, 2, 'one size request per side');
        msc.close({ silent: true });
        assert.ok(recordedSignals.every((sig) => sig.aborted), 'MultiSimCompareModal.close() must abort comparison fetch');
        for (const rej of pendingRejects) rej(new Error('late compare failure'));
        await new Promise((r) => setTimeout(r, 15));
        assert.deepEqual(compareNotices, [], 'MultiSimCompareModal must not toast after close()');
        msc.destroy();

        // 3. JwstAlmaModal
        recordedSignals.length = 0;
        pendingRejects = [];
        const ja = new JwstAlmaModal();
        document.body.appendChild(ja.el);
        ja.open();
        assert.equal(recordedSignals.length, 1);
        ja.close({ silent: true });
        assert.equal(recordedSignals[0].aborted, true, 'JwstAlmaModal.close() must abort analysis fetch');
        for (const rej of pendingRejects) rej(new Error('late jwst error'));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal((ja as unknown as { data: unknown }).data, null);
        ja.destroy();

        // 4. SubstructureLabModal
        recordedSignals.length = 0;
        pendingRejects = [];
        const subNotices: string[] = [];
        const sub = new SubstructureLabModal({ onNotify: (msg) => subNotices.push(msg) });
        document.body.appendChild(sub.el);
        sub.open();
        assert.equal(recordedSignals.length, 1);
        sub.close({ silent: true });
        assert.equal(recordedSignals[0].aborted, true, 'SubstructureLabModal.close() must abort analysis fetch');
        for (const rej of pendingRejects) rej(new Error('late substructure failure'));
        await new Promise((r) => setTimeout(r, 15));
        assert.deepEqual(subNotices, [], 'SubstructureLabModal must not toast after close()');
        sub.destroy();
      } finally {
        globalThis.fetch = prevFetch;
      }
    });
  });
});
