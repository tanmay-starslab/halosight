// Uses HaloSight's zero-dependency node:test runner (ui/scripts/run-tests.mjs; no vitest in ui/package.json).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MAX_VOTABLE_UPLOAD_BYTES,
  MAX_VO_SESSION_BYTES,
  VoInteropModal,
  type VoInteropContext,
} from '../components/VoInteropModal';
import {
  MAX_VOIGT_UPLOAD_BYTES,
  VoigtLabModal,
  badgeForegroundForHex,
  encodeBytesToBase64,
  resolveIonAtomicConstants,
} from '../components/VoigtLabModal';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import type { IonSpectrum } from '../types';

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

function flushAsync(ms = 12): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makeScriptPayload(tag = 'script'): string {
  const lt = String.fromCharCode(60);
  return `${lt}${tag}>window.__xss=1${lt}/${tag}>`;
}

function makeImgXssPayload(): string {
  const lt = String.fromCharCode(60);
  return `${lt}img src=x onerror=window.__xss=2>`;
}

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function makeNonJsonErrorResponse(status = 502): Response {
  const lt = String.fromCharCode(60);
  return {
    ok: false,
    status,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
    text: async () => `${lt}html>${lt}body>Bad Gateway${lt}/body>${lt}/html>`,
  } as unknown as Response;
}

function makeMockSpectrum(overrides: Partial<IonSpectrum> = {}): IonSpectrum {
  return {
    ionId: 'OVI_1032',
    label: 'O VI 1032',
    band: 'UV',
    wavelengthA: 1031.93,
    velocity: new Float32Array([-100, -50, 0, 50, 100]),
    intrinsic: new Float32Array([1.0, 0.7, 0.3, 0.7, 1.0]),
    noisy: new Float32Array([0.98, 0.71, 0.32, 0.69, 1.01]),
    voigtFit: new Float32Array([1.0, 0.7, 0.3, 0.7, 1.0]),
    logNTotal: 14.3,
    ewMilliA: 120,
    components: [{ vCenter: 0, logN: 14.2, bDoppler: 20 }],
    ...overrides,
  } as IonSpectrum;
}

function makeVoContext(overrides: Partial<VoInteropContext> = {}): VoInteropContext {
  return {
    serializeSession: () => ({ activeTab: 'spectra', favorites: ['fav-1'] }),
    getActiveSpectra: () => [makeMockSpectrum()],
    getCatalogRows: () => [{ id: 's1', b_kpc: 42 }],
    getShareableUrl: () => 'https://halosight.local/?view=test',
    getCloudyModel: () => 'c17-fg11',
    ...overrides,
  };
}

function makeValidFitPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    converged: true,
    iterations: 6,
    n_data: 5,
    n_free_params: 3,
    dof: 2,
    chi2: 2.1,
    chi2_red: 1.05,
    aic: 8.1,
    bic: 9.2,
    log10_n_total: 14.25,
    log10_n_total_err: 0.04,
    resolving_power: 18000,
    elapsed_ms: 4.5,
    components: [
      {
        index: 1,
        v_center_kms: 5.0,
        v_err_kms: 1.2,
        log10_n_cm2: 14.25,
        log_n_err_dex: 0.04,
        b_kms: 22.0,
        b_err_kms: 1.5,
        fixed_v: false,
        fixed_log_n: false,
        fixed_b: false,
      },
    ],
    transitions: [
      {
        line_id: 'OVI_1032',
        label: 'O VI 1032',
        lambda_rest_a: 1031.93,
        f_osc: 0.1325,
        gamma_s: 4.149e8,
        vel_kms: [-100, -50, 0, 50, 100],
        flux_obs: [1, 0.7, 0.3, 0.7, 1],
        flux_err: [0.05, 0.05, 0.05, 0.05, 0.05],
        model_flux: [1, 0.72, 0.31, 0.72, 1],
        residuals_sigma: [0, -0.4, -0.2, -0.4, 0],
        component_fluxes: [[1, 0.72, 0.31, 0.72, 1]],
      },
    ],
    apj_latex: '\\begin{deluxetable}{l}\\end{deluxetable}',
    csv: 'component,v_center_kms\n1,5.0',
    ...overrides,
  };
}

function makeValidSpectrumPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'demo',
    object_name: 'COS-Halos Test',
    line_id: 'OVI_1032',
    label: 'O VI 1032',
    lambda_rest_a: 1031.93,
    f_osc: 0.1325,
    gamma_s: 4.149e8,
    redshift: 0.2145,
    resolving_power: 18000,
    vel_kms: [-100, -50, 0, 50, 100],
    wave_obs_a: [1252.8, 1253.0, 1253.27, 1253.5, 1253.7],
    flux_raw: [1, 0.7, 0.3, 0.7, 1],
    flux_norm: [1, 0.7, 0.3, 0.7, 1],
    flux_err: [0.05, 0.05, 0.05, 0.05, 0.05],
    continuum: [1, 1, 1, 1, 1],
    default_continuum_nodes: [
      { x: -100, y: 1 },
      { x: 100, y: 1 },
    ],
    doublet_partner: null,
    initial_components: [{ v_center_kms: 0, log10_n_cm2: 14.2, b_kms: 20 }],
    ...overrides,
  };
}

function makeValidAodPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v_min_kms: -100,
    v_max_kms: 100,
    strong: {
      line_id: 'OVI_1032',
      label: 'O VI 1032',
      lambda_rest_a: 1031.93,
      f_osc: 0.1325,
      vel_kms: [-100, -50, 0, 50, 100],
      tau_a: [0, 0.35, 1.2, 0.35, 0],
      na_v: [0, 1e12, 3e12, 1e12, 0],
      na_v_err: [1e11, 1e11, 1e11, 1e11, 1e11],
      n_a_total: 2e14,
      n_a_err: 2e13,
      log10_n_a: 14.3,
      log10_n_a_err: 0.05,
      min_flux: 0.3,
      saturated_pixels: 0,
    },
    weak: null,
    delta_na_v: null,
    saturation_excess_dex: null,
    saturation_sigma: null,
    hidden_saturation: false,
    diagnostic_label: 'Optically Thin',
    ...overrides,
  };
}

describe('VoInteropModal hardening & offline unit tests', () => {
  it('wires WAI-ARIA tab controls, status live region, aria-pressed buttons, Escape, and backdrop drag guard', async () => {
    await withDom(async ({ document, window }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => makeNonJsonErrorResponse(503)) as typeof fetch;
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();

      let closedCount = 0;
      const modal = new VoInteropModal({
        getContext: () => makeVoContext(),
        onImportSession: () => {},
        onClose: () => {
          closedCount += 1;
        },
      });
      document.body.appendChild(modal.el);

      try {
        // Tab / tabpanel ARIA pairing
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 3);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId, 'tab must specify aria-controls');
          const panel = modal.el.querySelector<HTMLElement>(`#${panelId}`);
          assert.ok(panel, `panel #${panelId} must exist`);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
        }

        // SAMP status pill has role=status; dot is aria-hidden
        const sampPill = modal.el.querySelector<HTMLElement>('[data-samp-pill]')!;
        assert.equal(sampPill.getAttribute('role'), 'status');
        assert.equal(sampPill.getAttribute('aria-live'), 'polite');
        assert.equal(sampPill.querySelector('.vo-status-dot')?.getAttribute('aria-hidden'), 'true');

        modal.open('votable');
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // applyMacroParams updates aria-pressed on VOTable kind buttons
        modal.applyMacroParams({ kind: 'catalog', outputPath: 'out.vot' });
        const catalogBtn = modal.el.querySelector<HTMLButtonElement>('[data-vot-kind="catalog"]')!;
        const compBtn = modal.el.querySelector<HTMLButtonElement>('[data-vot-kind="components"]')!;
        assert.equal(catalogBtn.getAttribute('aria-pressed'), 'true');
        assert.equal(compBtn.getAttribute('aria-pressed'), 'false');

        // Citation chip toggle preserves focus and toggles aria-pressed in place
        const surveyChip = modal.el.querySelector<HTMLButtonElement>('[data-bib-survey="COS-Halos"]')!;
        surveyChip.focus();
        surveyChip.click();
        assert.equal(surveyChip.getAttribute('aria-pressed'), 'false');
        assert.equal(surveyChip.isConnected, true);
        assert.equal(document.activeElement, surveyChip);

        // Drag starting inside dialog and releasing on backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.vo-card')!;
        card.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // IME composing Escape must NOT close
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), true);

        // Higher modal overlay blocks Escape even when dispatched on document
        const topOverlay = document.createElement('div');
        topOverlay.className = 'modal-backdrop open';
        document.body.appendChild(topOverlay);
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event);
        assert.equal(modal.isOpen(), true, 'VoInteropModal Escape must yield to higher modal overlay');
        topOverlay.remove();

        // Standard Escape closes modal
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.equal(closedCount, 1);

        // Closing again does not double-fire onClose
        modal.close();
        assert.equal(closedCount, 1);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts all in-flight fetches on close/destroy and prevents re-opening after destroy', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const signals: AbortSignal[] = [];
      const pending: Array<Deferred<Response>> = [];
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        const d = deferred<Response>();
        pending.push(d);
        return d.promise;
      }) as typeof fetch;

      const opener = document.createElement('button');
      let openerFocused = 0;
      opener.focus = () => {
        openerFocused += 1;
      };
      document.body.appendChild(opener);

      const modal = new VoInteropModal({
        getContext: () => makeVoContext(),
        onImportSession: () => {},
      });
      document.body.appendChild(modal.el);

      try {
        modal.open('votable');
        assert.ok(signals.length >= 4, 'expected votable/samp/session/citations fetches');
        modal.close({ silent: true });
        assert.equal(openerFocused, 0, 'silent close must not steal focus back to opener');
        assert.ok(signals.every((s) => s.aborted), 'close() must abort every in-flight request');

        // Resolve stale requests after close — DOM must remain free of stale data
        for (const d of pending) {
          d.resolve(
            makeJsonResponse({
              xml: '<VOTABLE>STALE</VOTABLE>',
              fields: [{ id: 'f', name: 'STALE', datatype: 'char' }],
              table_name: 'STALE',
              row_count: 1,
              field_count: 1,
              filename: 'stale.vot',
              sha256_fingerprint: 'deadbeefdeadbeefdeadbeef',
              entries: [],
              bibtex: '@article{stale}',
              methods_latex: 'STALE',
              software_latex: 'STALE',
              hub_detected: true,
              connected: true,
              peers: [],
              status_message: 'STALE',
            }),
          );
        }
        await flushAsync();
        assert.ok(!modal.el.querySelector('[data-vot-preview]')?.textContent?.includes('STALE'));

        // destroy() blocks subsequent open()
        modal.destroy();
        modal.open('session');
        assert.equal(modal.isOpen(), false);

        // dispose() also marks modal destroyed so open() is blocked
        const disposedModal = new VoInteropModal({
          getContext: () => makeVoContext(),
          onImportSession: () => {},
        });
        document.body.appendChild(disposedModal.el);
        disposedModal.dispose();
        disposedModal.open('votable');
        assert.equal(disposedModal.isOpen(), false);
        disposedModal.el.remove();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('guards NaN/Inf numeric inputs, enforces upload size limits, and safely renders errors and XSS payloads', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const capturedBodies: Array<Record<string, unknown>> = [];
      let mode: 'xss' | 'nonjson' | 'malformed' = 'xss';
      const xssScript = makeScriptPayload('script');
      const xssImg = makeImgXssPayload();

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (init?.body) {
          try {
            capturedBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          } catch {
            // ignore
          }
        }
        if (mode === 'nonjson') return makeNonJsonErrorResponse(502);
        if (mode === 'malformed') return makeJsonResponse({ unexpected: true }, true, 200);

        if (url.includes('/api/vo/votable/parse')) {
          return makeJsonResponse({ ok: true, table_name: xssScript, row_count: 2, fields: [] });
        }
        if (url.includes('/api/vo/votable')) {
          return makeJsonResponse({
            kind: 'components',
            filename: `${xssImg}.vot`,
            table_name: xssScript,
            description: xssImg,
            row_count: Number.NaN,
            field_count: 1,
            fields: [{ id: 'f1', name: xssScript, datatype: 'char', ucd: xssImg, unit: xssScript }],
            xml: `<VOTABLE>${xssScript}</VOTABLE>`,
          });
        }
        if (url.includes('/api/vo/samp/status')) {
          return makeJsonResponse({
            hub_detected: true,
            connected: true,
            hub_url: `http://127.0.0.1/${xssImg}`,
            profile_version: xssScript,
            peers: [{ client_id: xssImg, name: xssScript }],
            status_message: xssScript,
          });
        }
        if (url.includes('/api/vo/samp/broadcast')) {
          return makeJsonResponse({
            ok: false,
            hub_detected: false,
            mtype: 'table.load.votable',
            recipients_notified: 0,
            status_message: xssScript,
          });
        }
        if (url.includes('/api/vo/session/export')) {
          return makeJsonResponse({
            schema: 'cgs-session-bundle',
            schemaVersion: 1,
            bundle_version: '1.0',
            cgs_version: '0.9.4',
            created_at_utc: '2026-12-21T00:00:00Z',
            sha256_fingerprint: '0123456789abcdef0123456789abcdef',
            state: {},
          });
        }
        if (url.includes('/api/vo/session/validate')) {
          return makeJsonResponse({
            valid: true,
            integrity_verified: true,
            warnings: [],
            errors: [],
            normalized_bundle: { state: {} },
          });
        }
        return makeJsonResponse({
          entries: [{ key: 'k', category: xssImg, short_label: xssScript, bibcode: xssImg, reason: xssScript, bibtex: '' }],
          bibtex: xssScript,
          methods_latex: xssImg,
          software_latex: xssScript,
        });
      }) as typeof fetch;

      const modal = new VoInteropModal({
        getContext: () =>
          makeVoContext({
            serializeSession: () => null as unknown as Record<string, unknown>,
            getCatalogRows: () => null as unknown as Array<Record<string, string | number>>,
            getActiveSpectra: () => [
              makeMockSpectrum({
                wavelengthA: Number.NaN,
                ewMilliA: Number.POSITIVE_INFINITY,
                logNTotal: Number.NaN,
                components: [
                  { vCenter: Number.NaN, logN: 14.0, bDoppler: 20 },
                  { vCenter: 10, logN: Number.POSITIVE_INFINITY, bDoppler: -5 },
                ],
              }),
            ],
          }),
        onImportSession: async () => {},
      });
      document.body.appendChild(modal.el);

      try {
        // Inject non-finite fields via mock store read
        const origGet = store.get.bind(store);
        store.get = () => {
          const s = origGet();
          return {
            ...s,
            activeObject: { ...s.activeObject, redshift: Number.NaN, boxSize: Number.POSITIVE_INFINITY },
            ray: { ...s.ray, impactB: Number.NaN, azimuthDeg: Number.POSITIVE_INFINITY, inclinationDeg: Number.NaN },
            spectraControls: { ...s.spectraControls, rUV: Number.NaN, snr: -10 },
          };
        };

        try {
          modal.open('votable');
          await flushAsync(25);
        } finally {
          store.get = origGet;
        }

        // Verify XSS payloads never inject script or img elements
        assert.equal(modal.el.querySelectorAll('script').length, 0);
        assert.equal(modal.el.querySelectorAll('img').length, 0);

        // Verify request payload sanitized NaN/Infinity
        const votBody = capturedBodies.find((b) => b.kind === 'components');
        assert.ok(votBody);
        assert.equal(votBody.redshift, 0);
        assert.equal(votBody.impact_b_kpc, 0);
        assert.equal(votBody.resolving_power, 0);
        assert.equal(votBody.snr, 0);
        const comps = votBody.components as Array<Record<string, number>>;
        assert.equal(comps.length, 2);
        assert.equal(comps[0].rest_wavelength_a, 0);
        assert.equal(comps[0].ew_ma, 0);
        assert.equal(comps[0].v_center_kms, 0);
        assert.equal(comps[1].log_n_cm2, 0);
        assert.equal(comps[1].b_doppler_kms, 20);

        // Absorber summary skips NaN component instead of poisoning v_centroid/delta_v90
        const summary = (
          modal as unknown as { buildActiveAbsorberSummaryPayload: () => Array<Record<string, number>> }
        ).buildActiveAbsorberSummaryPayload();
        assert.equal(summary[0].v_centroid_kms, 10);
        assert.equal(summary[0].delta_v90_kms, 0);

        // Reject oversized VOTable upload BEFORE file.text()
        let votTextCalled = 0;
        const hugeVot = {
          name: 'huge.vot',
          size: MAX_VOTABLE_UPLOAD_BYTES + 1,
          text: async () => {
            votTextCalled += 1;
            return '';
          },
        } as unknown as File;
        await (
          modal as unknown as { inspectUploadedVotable: (f: File) => Promise<void> }
        ).inspectUploadedVotable(hugeVot);
        assert.equal(votTextCalled, 0);
        assert.match(modal.el.querySelector('[data-vot-parse-status]')?.textContent ?? '', /exceeds maximum allowed size/i);

        // Reject oversized session file BEFORE file.text()
        let sessTextCalled = 0;
        const hugeSess = {
          name: 'huge.cgs.json',
          size: MAX_VO_SESSION_BYTES + 1,
          text: async () => {
            sessTextCalled += 1;
            return '{}';
          },
        } as unknown as File;
        await (modal as unknown as { restoreFromFile: (f: File) => Promise<void> }).restoreFromFile(hugeSess);
        assert.equal(sessTextCalled, 0);

        // Rows sent to the server name what the spectra on screen were made with, not the settings; the session stores both settings.
        const inner = modal as unknown as {
          opts: { getContext: () => VoInteropContext };
          buildVotableRequestBody: (kind: string, format: string) => Record<string, unknown>;
          buildSessionStatePayload: () => { instrument: Record<string, unknown>; r200c_kpc: number | null };
          normalizeBundleToFlatSession: (state: Record<string, unknown>) => { spectraControls: Record<string, unknown> };
        };
        const realContext = inner.opts.getContext;
        inner.opts.getContext = () => makeVoContext({ getActiveSpectra: () => [makeMockSpectrum({ bTurbKms: 5, estimator: 'kernel_integral' })] });
        for (const kind of ['components', 'absorber_summary']) {
          const body = inner.buildVotableRequestBody(kind, 'json');
          assert.deepEqual([body.b_turb_kms, body.estimator], [5, 'kernel_integral'], kind);
        }
        const { instrument } = inner.buildSessionStatePayload();
        assert.deepEqual([instrument.b_turb_kms, instrument.estimator], [0, 'auto']);
        const restored = inner.normalizeBundleToFlatSession({ instrument: { ...instrument, b_turb_kms: 5, estimator: 'nearest_cell' } }).spectraControls;
        assert.deepEqual([restored.bTurbKms, restored.estimator], [5, 'nearest_cell']);
        const before = store.get().activeObject;
        store.selectObject({ ...before, scale: 'ICM', unit: 'Mpc', boxSize: 6, r200c: 1500 });
        assert.equal(inner.buildSessionStatePayload().r200c_kpc, 1500);
        store.selectObject({ ...before, scale: 'IGM', unit: 'Mpc', boxSize: 6, r200c: 3000 });
        assert.equal(inner.buildSessionStatePayload().r200c_kpc, null);
        store.selectObject(before);
        inner.opts.getContext = realContext;

        // Validation tolerates missing computed_sha256
        await (
          modal as unknown as { validateAndRestoreJsonText: (t: string, label: string) => Promise<void> }
        ).validateAndRestoreJsonText('{"schema":"cgs-session-bundle"}', 'paste.json');
        assert.match(modal.el.querySelector('[data-session-val-status]')?.textContent ?? '', /Restored paste\.json/);

        // Non-JSON 502 error clears stale UCD pills, lastVotable, & session hash tooltip
        assert.equal(
          modal.el.querySelector<HTMLElement>('[data-session-hash]')?.dataset.tooltip,
          '0123456789abcdef0123456789abcdef',
        );
        mode = 'nonjson';
        await (modal as unknown as { fetchVotablePreview: () => Promise<void> }).fetchVotablePreview();
        await (modal as unknown as { copyVotableXml: () => Promise<void> }).copyVotableXml();
        assert.match(
          modal.el.querySelector('[data-vo-footer-status]')?.textContent ?? '',
          /VOTable XML not loaded yet/,
        );
        await (modal as unknown as { fetchSessionBundle: () => Promise<void> }).fetchSessionBundle();
        await (modal as unknown as { broadcastSamp: (m: string) => Promise<void> }).broadcastSamp('table.load.votable');
        assert.equal(modal.el.querySelector('[data-vot-ucds]')?.innerHTML, '');
        assert.equal(modal.el.querySelector<HTMLElement>('[data-session-hash]')?.dataset.tooltip, undefined);
        assert.match(modal.el.querySelector('[data-samp-log]')?.textContent ?? '', /HTTP 502/);

        // Malformed JSON payload triggers clean fallback error instead of TypeError
        mode = 'malformed';
        await (modal as unknown as { fetchVotablePreview: () => Promise<void> }).fetchVotablePreview();
        assert.match(modal.el.querySelector('[data-vot-meta]')?.textContent ?? '', /Malformed VOTable/);
        await (modal as unknown as { fetchSampStatus: () => Promise<void> }).fetchSampStatus();
        assert.match(modal.el.querySelector('[data-samp-peers]')?.textContent ?? '', /Malformed SAMP/);
        await (modal as unknown as { fetchCitations: () => Promise<void> }).fetchCitations();
        assert.equal(modal.el.querySelector('[data-bib-list]')?.children.length, 1);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('VoigtLabModal hardening & offline unit tests', () => {
  it('hardens exported atomic lookup, badge contrast, and base64 helpers', () => {
    const fallback = resolveIonAtomicConstants('   ', Number.NaN);
    assert.ok(Number.isFinite(fallback.fOsc) && fallback.fOsc > 0);
    assert.ok(Number.isFinite(fallback.gamma) && fallback.gamma > 0);
    const nonStr = resolveIonAtomicConstants(null as unknown as string, Number.POSITIVE_INFINITY);
    assert.ok(Number.isFinite(nonStr.fOsc) && nonStr.fOsc > 0);

    assert.equal(badgeForegroundForHex('#ffffff'), '#0b0f19');
    assert.equal(badgeForegroundForHex('#000000'), '#ffffff');
    assert.equal(badgeForegroundForHex('not-a-color'), '#0b0f19');
    assert.equal(badgeForegroundForHex(null as unknown as string), '#0b0f19');

    assert.equal(encodeBytesToBase64(new Uint8Array(0)), '');
    const sample = new Uint8Array([0, 1, 2, 253, 254, 255]);
    const decoded = atob(encodeBytesToBase64(sample));
    assert.equal(decoded.length, sample.length);
    for (let i = 0; i < sample.length; i += 1) {
      assert.equal(decoded.charCodeAt(i), sample[i]);
    }
  });

  it('aborts in-flight LM fit on spectrum switch/close/destroy, cleans timers & listeners, and guards Escape', async () => {
    await withDom(async ({ document, window }) => {
      const origFetch = globalThis.fetch;
      const fitSignals: AbortSignal[] = [];
      const aodSignals: AbortSignal[] = [];
      const fitDeferreds: Array<Deferred<Response>> = [];
      const aodDeferreds: Array<Deferred<Response>> = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/voigt/fit')) {
          if (init?.signal) fitSignals.push(init.signal);
          const d = deferred<Response>();
          fitDeferreds.push(d);
          return d.promise;
        }
        if (url.includes('/api/voigt/aod')) {
          if (init?.signal) aodSignals.push(init.signal);
          const d = deferred<Response>();
          aodDeferreds.push(d);
          return d.promise;
        }
        if (url.includes('/api/voigt/line-catalog')) {
          return makeJsonResponse({ matches: [] });
        }
        return makeJsonResponse(makeValidSpectrumPayload());
      }) as typeof fetch;

      const modal = new VoigtLabModal({
        getActiveSpectra: () => [makeMockSpectrum()],
      });
      document.body.appendChild(modal.el);

      try {
        // Accessible canvas and button labels
        const canvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="vl-canvas"]')!;
        assert.equal(canvas.getAttribute('role'), 'img');
        assert.ok((canvas.getAttribute('aria-label') ?? '').length > 15);
        assert.equal(
          modal.el.querySelector('[data-vl-add-comp-side]')?.getAttribute('aria-label'),
          'Add Voigt component',
        );

        modal.openWithIonSpectrum(makeMockSpectrum());
        await flushAsync(20);
        assert.equal(modal.isOpen(), true);

        // Start fit #1, then switch spectrum — fit #1 must be aborted and ignored
        const runFit = (modal as unknown as { runLmFit: () => Promise<void> }).runLmFit.bind(modal);
        const p1 = runFit();
        assert.equal(fitSignals.length, 1);
        assert.equal(fitSignals[0].aborted, false);

        (modal as unknown as { loadActiveSightlineIon: () => void }).loadActiveSightlineIon();
        assert.equal(fitSignals[0].aborted, true, 'switching spectrum must abort in-flight LM fit');
        fitDeferreds[0].resolve(
          makeJsonResponse(
            makeValidFitPayload({
              components: [
                {
                  index: 1,
                  v_center_kms: 999,
                  v_err_kms: 1,
                  log10_n_cm2: 19.0,
                  log_n_err_dex: 0.1,
                  b_kms: 50,
                  b_err_kms: 1,
                  fixed_v: false,
                  fixed_log_n: false,
                  fixed_b: false,
                },
              ],
            }),
          ),
        );
        await p1;
        assert.notEqual(modal.el.querySelector<HTMLInputElement>('[data-comp-field="v"]')?.value, '999.0');

        // Start fit #2, then close() — fit #2 aborted, button re-enabled
        const p2 = runFit();
        assert.equal(fitSignals.length, 2);
        assert.equal(fitSignals[1].aborted, false);
        const fitBtn = modal.el.querySelector<HTMLButtonElement>('[data-vl-fit]')!;
        assert.equal(fitBtn.disabled, true);
        modal.close();
        assert.equal(fitSignals[1].aborted, true);
        assert.equal(fitBtn.disabled, false);
        fitDeferreds[1].reject(new Error('Aborted'));
        await p2;

        // Re-open and verify Escape yields to IME composition & higher modal overlay (on document capture phase too)
        modal.openWithIonSpectrum(makeMockSpectrum());
        await flushAsync(20);
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), true);

        const topOverlay = document.createElement('div');
        topOverlay.className = 'modal-backdrop open';
        document.body.appendChild(topOverlay);
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), true, 'Escape must yield when another modal overlay is open');
        topOverlay.remove();

        // Drag starting inside dialog and releasing on backdrop must NOT close
        const dialog = modal.el.querySelector<HTMLElement>('[data-voigt-lab-dialog]')!;
        dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Standalone Escape on document closes
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);

        // Spectrum switch (loadDemoPreset) aborts any in-flight AOD request
        modal.openWithIonSpectrum(makeMockSpectrum());
        await flushAsync(20);
        const aodCountBefore = aodSignals.length;
        assert.ok(aodCountBefore >= 1);
        const pendingAod = aodSignals[aodCountBefore - 1];
        assert.equal(pendingAod.aborted, false);
        const demoLoad = (modal as unknown as { loadDemoPreset: (p: 'demo_cos_ovi') => Promise<void> }).loadDemoPreset('demo_cos_ovi');
        assert.equal(pendingAod.aborted, true, 'spectrum switch must abort in-flight AOD');
        aodDeferreds[aodCountBefore - 1].reject(new Error('Aborted'));
        await demoLoad;
        await flushAsync(20);
        for (const d of aodDeferreds) {
          d.resolve(makeJsonResponse(makeValidAodPayload()));
        }

        // destroy() blocks re-open and cleans up listeners/timers
        modal.open('demo_cos_ovi');
        modal.destroy();
        assert.equal(modal.isOpen(), false);
        modal.open('demo_cos_ovi');
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps NaN/Inf/out-of-bounds inputs, blocks XSS & oversized uploads, and survives corrupt plot data', async () => {
    await withDom(async ({ document, window }) => {
      const origFetch = globalThis.fetch;
      const xssScript = makeScriptPayload('script');
      const xssImg = makeImgXssPayload();
      let mode: 'xss' | 'nonjson' | 'malformed' = 'xss';
      let lastLineIdUrl = '';

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/voigt/line-catalog')) lastLineIdUrl = url;
        if (mode === 'nonjson') return makeNonJsonErrorResponse(503);
        if (mode === 'malformed') return makeJsonResponse({ bad: true }, true, 200);
        if (url.includes('/api/voigt/line-catalog')) {
          return makeJsonResponse({
            matches: [
              {
                line: {
                  id: 'x',
                  ion: 'OVI',
                  label: `${xssScript}${xssImg}`,
                  band: 'UV',
                  lambda_rest_a: Number.NaN,
                  f_osc: Number.POSITIVE_INFINITY,
                  gamma_s: 1e8,
                  mass_amu: 16,
                  doublet_partner: null,
                  is_emission: false,
                },
                obs_wave_a: 1250,
                rest_wave_query_a: 1032,
                delta_lambda_rest_a: 0,
                delta_v_kms: Number.NaN,
                implied_z: Number.POSITIVE_INFINITY,
              },
            ],
          });
        }
        if (url.includes('/api/voigt/aod')) {
          return makeJsonResponse(
            makeValidAodPayload({
              diagnostic_label: `${xssScript}${xssImg}`,
              strong: {
                ...((makeValidAodPayload().strong as Record<string, unknown>)),
                na_v: [Number.NaN, Number.POSITIVE_INFINITY, 1e12, -1e12, 0],
                log10_n_a: Number.NaN,
                log10_n_a_err: Number.POSITIVE_INFINITY,
              },
            }),
          );
        }
        return makeJsonResponse(makeValidFitPayload());
      }) as typeof fetch;

      const modal = new VoigtLabModal({
        getActiveSpectra: () => [
          makeMockSpectrum({
            ionId: '../../evil<ion>',
            velocity: new Float32Array([100, 100, 100]), // degenerate velocity span
            noisy: new Float32Array([Number.NaN, Number.POSITIVE_INFINITY, 0.5]),
            intrinsic: new Float32Array([Number.NaN, 1.0, 0.5]),
            logNTotal: Number.NaN,
            components: [{ vCenter: Number.NaN, logN: 99, bDoppler: -5 }],
          }),
        ],
      });
      document.body.appendChild(modal.el);

      try {
        modal.openWithIonSpectrum(
          makeMockSpectrum({
            ionId: '../../evil<ion>',
            velocity: new Float32Array([100, 100, 100]),
            noisy: new Float32Array([Number.NaN, Number.POSITIVE_INFINITY, 0.5]),
            intrinsic: new Float32Array([Number.NaN, 1.0, 0.5]),
            logNTotal: Number.NaN,
            components: [{ vCenter: Number.NaN, logN: 99, bDoppler: -5 }],
          }),
        );
        await flushAsync(30);

        // Component inputs are clamped on initial ingest
        const vInp = modal.el.querySelector<HTMLInputElement>('[data-comp-field="v"]')!;
        const nInp = modal.el.querySelector<HTMLInputElement>('[data-comp-field="logn"]')!;
        const bInp = modal.el.querySelector<HTMLInputElement>('[data-comp-field="b"]')!;
        assert.equal(vInp.value, '0.0');
        assert.equal(nInp.value, '22.50');
        assert.equal(bInp.value, '0.5');

        // Editing component input clamps bounds and rejects NaN/empty
        vInp.value = '9999999';
        vInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(vInp.value, '300000.0');

        nInp.value = '2';
        nInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(nInp.value, '10.00');
        assert.match(modal.el.querySelector('[data-slot="vl-summary-grid"]')?.textContent ?? '', /10\.00/);

        bInp.value = '999';
        bInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(bInp.value, '250.0');

        bInp.value = '';
        bInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(bInp.value, '250.0');

        // XSS payloads in line-ID and AOD diagnostic label are escaped
        assert.equal(modal.el.querySelectorAll('script').length, 0);
        assert.equal(modal.el.querySelectorAll('img').length, 0);

        // Line-ID clamps Infinity and treats empty/zero tolerance as default 8.0 (not 0.2)
        const zInp = modal.el.querySelector<HTMLInputElement>('[data-slot="vl-line-z"]')!;
        const tolInp = modal.el.querySelector<HTMLInputElement>('[data-slot="vl-line-tol"]')!;
        const wInp = modal.el.querySelector<HTMLInputElement>('[data-slot="vl-line-wave"]')!;
        zInp.value = 'Infinity';
        tolInp.value = 'Infinity';
        wInp.value = '1250';
        await (modal as unknown as { runLineIdQuery: () => Promise<void> }).runLineIdQuery();
        assert.ok(lastLineIdUrl.includes('z=0') && lastLineIdUrl.includes('tol_a=8'), `unexpected URL: ${lastLineIdUrl}`);

        tolInp.value = '';
        await (modal as unknown as { runLineIdQuery: () => Promise<void> }).runLineIdQuery();
        assert.ok(lastLineIdUrl.includes('tol_a=8'), `blank tol must default to 8, got: ${lastLineIdUrl}`);

        // Preset button handles Infinity redshift cleanly
        modal.el.querySelector<HTMLButtonElement>('[data-line-preset="1215.67"]')?.click();
        assert.equal(wInp.value, '1215.67');

        // Invalid observed wavelength shows inline prompt
        wInp.value = '-5';
        await (modal as unknown as { runLineIdQuery: () => Promise<void> }).runLineIdQuery();
        assert.match(modal.el.querySelector('[data-slot="vl-lineid-tbody"]')?.textContent ?? '', /Enter observed wavelength/);

        // Oversized upload rejected BEFORE reading
        let readCalls = 0;
        const hugeFile = {
          name: 'huge.csv',
          size: MAX_VOIGT_UPLOAD_BYTES + 1,
          text: async () => {
            readCalls += 1;
            return '';
          },
          arrayBuffer: async () => {
            readCalls += 1;
            return new ArrayBuffer(0);
          },
        } as unknown as File;
        await (modal as unknown as { handleUploadedFile: (f: File) => Promise<void> }).handleUploadedFile(hugeFile);
        assert.equal(readCalls, 0);
        assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /exceeds/i);

        // Non-primary canvas click is ignored; hover handles NaN spectrum without throwing
        const canvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="vl-canvas"]')!;
        canvas.dispatchEvent(new window.MouseEvent('pointerdown', { button: 2, clientX: 100, clientY: 50 }) as unknown as Event);
        canvas.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 100, clientY: 50 }) as unknown as Event);
        await flushAsync(10);

        // Non-JSON / malformed responses surface clean warnings
        mode = 'nonjson';
        await (modal as unknown as { runAod: () => Promise<void> }).runAod();
        assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /HTTP 503/);
        await (modal as unknown as { applyContinuumSpline: (r: boolean) => Promise<void> }).applyContinuumSpline(false);
        assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /HTTP 503/);

        mode = 'malformed';
        await (modal as unknown as { runLmFit: () => Promise<void> }).runLmFit();
        assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /Malformed Voigt fit/);
        await (modal as unknown as { runAod: () => Promise<void> }).runAod();
        assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /Malformed AOD/);
        await (modal as unknown as { loadDemoPreset: (p: 'demo_cos_ovi') => Promise<void> }).loadDemoPreset('demo_cos_ovi');
        assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /Malformed spectrum/);

        // Partial/incomplete fit & AOD API shapes are rejected without mutating state
        const customFetchMap = {
          fit: makeValidFitPayload({ transitions: undefined }),
          aod: makeValidAodPayload({
            strong: { ...(makeValidAodPayload().strong as Record<string, unknown>), vel_kms: undefined },
          }),
        };
        const prevFetch = globalThis.fetch;
        globalThis.fetch = (async (input: unknown) => {
          const url = String(input);
          if (url.includes('/api/voigt/fit')) return makeJsonResponse(customFetchMap.fit);
          if (url.includes('/api/voigt/aod')) return makeJsonResponse(customFetchMap.aod);
          return makeJsonResponse(makeValidSpectrumPayload());
        }) as typeof fetch;
        try {
          await (modal as unknown as { runLmFit: () => Promise<void> }).runLmFit();
          assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /Malformed Voigt fit/);
          assert.equal((modal as unknown as { fitResult: unknown }).fitResult, null);

          // Null component entry must not mutate fitResult
          customFetchMap.fit = makeValidFitPayload({ components: [null] });
          await (modal as unknown as { runLmFit: () => Promise<void> }).runLmFit();
          assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /Malformed Voigt fit/);
          assert.equal((modal as unknown as { fitResult: unknown }).fitResult, null);

          // Null log10_n_cm2 / b_kms fall back to 14.0 / 18.0 instead of 10.0 / 1.0
          customFetchMap.fit = makeValidFitPayload({
            components: [
              {
                index: 1,
                v_center_kms: null,
                v_err_kms: null,
                log10_n_cm2: null,
                log_n_err_dex: null,
                b_kms: '',
                b_err_kms: null,
                fixed_v: false,
                fixed_log_n: false,
                fixed_b: false,
              },
            ],
          });
          await (modal as unknown as { runLmFit: () => Promise<void> }).runLmFit();
          assert.equal(modal.el.querySelector<HTMLInputElement>('[data-comp-field="logn"]')?.value, '14.00');
          assert.equal(modal.el.querySelector<HTMLInputElement>('[data-comp-field="b"]')?.value, '18.0');

          // Missing strong.vel_kms or malformed weak arrays are rejected by runAod
          await (modal as unknown as { runAod: () => Promise<void> }).runAod();
          assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /Malformed AOD/);
          customFetchMap.aod = makeValidAodPayload({
            weak: { ...(makeValidAodPayload().strong as Record<string, unknown>), vel_kms: null },
          });
          await (modal as unknown as { runAod: () => Promise<void> }).runAod();
          assert.match(modal.el.querySelector('[data-slot="vl-status"]')?.textContent ?? '', /Malformed AOD/);
        } finally {
          globalThis.fetch = prevFetch;
        }

        // exportCsv executes safely with hostile line_id
        (modal as unknown as { exportCsv: () => void }).exportCsv();
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
