import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SedFitterModal, type SedFitterTabId } from '../components/SedFitterModal';
import {
  computeScaleBarLayout,
  formatTimeSeriesFieldUnits,
  TimeSeriesStudioModal,
} from '../components/TimeSeriesStudioModal';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const OPEN_SCRIPT = String.fromCharCode(60) + 'script>';
const CLOSE_SCRIPT = String.fromCharCode(60) + '/script>';

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function makeSedPreset(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'star_forming_spiral',
    name: 'Star-Forming Spiral',
    redshift: 0.25,
    dust_law: 'calzetti2000',
    include_agn: false,
    snr: 20,
    photometry: [
      { band: 'F115W', flux_ujy: 12.4, flux_err_ujy: 0.8, lambda_eff_um: 1.15, width_um: 0.22 },
      { band: 'F150W', flux_ujy: 18.2, flux_err_ujy: 1.1, lambda_eff_um: 1.5, width_um: 0.32 },
      { band: 'F200W', flux_ujy: 25.0, flux_err_ujy: 1.4, lambda_eff_um: 1.99, width_um: 0.46 },
    ],
    ...overrides,
  };
}

function makeSedResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    redshift: 0.25,
    cosmic_age_gyr: 10.6,
    luminosity_distance_mpc: 1260,
    dust_law: 'calzetti2000',
    include_agn: true,
    apply_igm: true,
    n_walkers: 32,
    n_steps: 420,
    burn_steps: 147,
    n_posterior_draws: 8736,
    acceptance_fraction: 0.42,
    chi2_best: 4.1,
    dof: 3,
    reduced_chi2: 1.37,
    log_likelihood_best: -2.05,
    best_fit_log_sfr: 0.55,
    best_fit_mass_weighted_age_gyr: 2.3,
    posteriors: [
      {
        name: 'log_mstar',
        label: 'log M*',
        unit: 'Msun',
        p16: 9.8,
        p50: 10.0,
        p84: 10.2,
        mean: 10.0,
        std: 0.2,
        map_value: 10.01,
        r_hat: 1.01,
      },
      {
        name: 'log_sfr',
        label: 'log SFR',
        unit: 'Msun/yr',
        p16: 0.4,
        p50: 0.55,
        p84: 0.7,
        mean: 0.55,
        std: 0.15,
        map_value: 0.56,
        r_hat: 1.02,
      },
      {
        name: 'a_v',
        label: 'Av',
        unit: 'mag',
        p16: 0.3,
        p50: 0.5,
        p84: 0.7,
        mean: 0.5,
        std: 0.2,
        map_value: 0.48,
        r_hat: 1.01,
      },
    ],
    band_residuals: [
      {
        band: 'F115W',
        survey: 'JWST',
        lambda_eff_um: 1.15,
        width_um: 0.22,
        flux_obs_ujy: 12.4,
        flux_err_ujy: 0.8,
        flux_model_ujy: 12.1,
        ab_mag_obs: 21.2,
        ab_mag_model: 21.22,
        residual_sigma: 0.37,
      },
      {
        band: 'F150W',
        survey: 'JWST',
        lambda_eff_um: 1.5,
        width_um: 0.32,
        flux_obs_ujy: 18.2,
        flux_err_ujy: 1.1,
        flux_model_ujy: 18.5,
        ab_mag_obs: 20.8,
        ab_mag_model: 20.78,
        residual_sigma: -0.27,
      },
      {
        band: 'F200W',
        survey: 'JWST',
        lambda_eff_um: 1.99,
        width_um: 0.46,
        flux_obs_ujy: 25.0,
        flux_err_ujy: 1.4,
        flux_model_ujy: 24.4,
        ab_mag_obs: 20.4,
        ab_mag_model: 20.43,
        residual_sigma: 0.43,
      },
    ],
    sed_curve: [
      {
        lambda_obs_um: 0.5,
        lambda_rest_um: 0.4,
        flux_total_ujy: 5.0,
        flux_stellar_ujy: 4.5,
        flux_dust_ujy: 0.3,
        flux_agn_ujy: 0.2,
        flux_p16_ujy: 4.4,
        flux_p84_ujy: 5.6,
        igm_transmission: 1.0,
      },
      {
        lambda_obs_um: 2.0,
        lambda_rest_um: 1.6,
        flux_total_ujy: 24.0,
        flux_stellar_ujy: 20.0,
        flux_dust_ujy: 2.5,
        flux_agn_ujy: 1.5,
        flux_p16_ujy: 21.0,
        flux_p84_ujy: 27.0,
        igm_transmission: 1.0,
      },
    ],
    samples: [
      { log_mstar: 9.9, log_sfr: 0.4, a_v: 0.35, age_gyr: 1.8, log_z_zsun: -0.1, tau_gyr: 1.2, f_agn: 0.05 },
      { log_mstar: 10.0, log_sfr: 0.55, a_v: 0.5, age_gyr: 2.3, log_z_zsun: 0.0, tau_gyr: 1.5, f_agn: 0.08 },
      { log_mstar: 10.1, log_sfr: 0.7, a_v: 0.65, age_gyr: 2.8, log_z_zsun: 0.1, tau_gyr: 1.8, f_agn: 0.11 },
    ],
    csv_export: 'param,p50\nlog_mstar,10.0\n',
    latex_export: '\\begin{tabular}{cc}log M* & 10.0\\\\\\end{tabular}',
    ...overrides,
  };
}

function makeTsEpoch(idx: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    epoch_idx: idx,
    snap_num: 50 + idx * 10,
    redshift: 2.0 - idx,
    scale_factor: 1 / (3.0 - idx),
    lookback_gyr: 10.5 - idx * 3.0,
    label: `snap ${50 + idx * 10}`,
    applied_center_kpc: [0, 0, 0],
    num_cells: 128,
    ...overrides,
  };
}

function makeTsMetrics(idx: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    epoch_idx: idx,
    snap_num: 50 + idx * 10,
    redshift: 2.0 - idx,
    lookback_gyr: 10.5 - idx * 3.0,
    log_mstar: 10.2 + idx * 0.1,
    sfr_msun_yr: 8.5 - idx * 1.2,
    central_ne_cm3: 0.04,
    t_sl_kev: 0.9,
    k0_kev_cm2: 14.0,
    log_n_ovi: 14.2 + idx * 0.05,
    log_n_hi: 19.0,
    frb_dm_pc_cm3: 120 + idx * 10,
    compton_y: 1.2e-6,
    ...overrides,
  };
}

function makeTsManifest(epochsCount = 2, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const epochs = Array.from({ length: epochsCount }, (_, i) => makeTsEpoch(i));
  const metricEpochs = Array.from({ length: epochsCount }, (_, i) => makeTsMetrics(i));
  return {
    sequence: {
      sequence_id: 'ts-offline-seq',
      title: 'Offline CGM Evolution',
      source_kind: 'demo',
      grid_size: 4,
      half_extent_kpc: 100,
      scale_bar_kpc: 50,
      recenter_mpb: true,
      epochs,
      metric_track: { epochs: metricEpochs },
    },
    active_field: 'nh',
    active_field_label: 'n_H',
    active_field_units: 'log10(cm^-3)',
    active_view: 'edge',
    locked_joint_bounds: [-6, -1],
    cached_frames: 1,
    max_cached_frames: 12,
    cache_hits: 0,
    cache_misses: 1,
    cache_evictions: 0,
    elapsed_ms: 2,
    ...overrides,
  };
}

function makeTsFrame(t: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sequence_id: 'ts-offline-seq',
    t_float: t,
    epoch_low: 0,
    epoch_high: 1,
    alpha: t,
    snap_num_interp: 50 + t * 10,
    redshift: 2.0 - t,
    lookback_gyr: 10.5 - t * 3.0,
    field: 'nh',
    field_label: 'n_H',
    field_units: 'log10(cm^-3)',
    view: 'edge',
    size: 4,
    half_extent_kpc: 100,
    scale_bar_kpc: 50,
    locked_joint_bounds: [-6, -1],
    values: Array.from({ length: 16 }, (_, i) => -5 + i * 0.2),
    metrics: makeTsMetrics(0),
    cached_frames: 1,
    max_cached_frames: 12,
    cache_hits: 0,
    cache_misses: 1,
    cache_evictions: 0,
    elapsed_ms: 2,
    ...overrides,
  };
}

describe('SedFitterModal hardening', () => {
  it('manages ARIA tablist semantics, Escape close, focus restoration, and roving tab navigation', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      globalThis.fetch = (async (url: string) => {
        if (String(url).includes('/api/sed-fitter/presets')) {
          return makeJsonResponse({ presets: [makeSedPreset()] });
        }
        return makeJsonResponse(makeSedResult());
      }) as typeof fetch;

      const opener = document.createElement('button');
      opener.textContent = 'Open SED Fitter';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new SedFitterModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushMicrotasks(8);

        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.equal(modal.el.classList.contains('open'), true);

        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog);
        assert.equal(dialog.getAttribute('aria-modal'), 'true');

        // Tablist must contain only tab roles (status lives outside tablist).
        const tablist = modal.el.querySelector<HTMLElement>('[role="tablist"]');
        assert.ok(tablist);
        assert.equal(tablist.querySelector('[role="status"]'), null);
        const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 3);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId);
          const panel = modal.el.querySelector(`#${panelId}`);
          assert.ok(panel);
          assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
        }

        // Distinct descriptive canvas labels and th scope="col".
        const sedCanvas = modal.el.querySelector('[data-el="sed-canvas"]');
        const cornerCanvas = modal.el.querySelector('[data-el="corner-canvas"]');
        assert.ok(sedCanvas?.getAttribute('aria-label'));
        assert.ok(cornerCanvas?.getAttribute('aria-label'));
        assert.notEqual(sedCanvas?.getAttribute('aria-label'), cornerCanvas?.getAttribute('aria-label'));
        const headers = Array.from(modal.el.querySelectorAll('th'));
        assert.ok(headers.length > 0);
        for (const th of headers) {
          assert.equal(th.getAttribute('scope'), 'col');
        }

        // Roving tabindex ArrowRight & End/Home navigation.
        tabs[0].focus();
        tabs[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');

        // Re-entrant open switches tab without closing.
        modal.open('photometry' as SedFitterTabId);
        assert.equal(tabs[2].getAttribute('aria-selected'), 'true');

        // Escape closes modal and restores focus.
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        await flushMicrotasks(4);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(document.activeElement, opener);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('guards backdrop drag closes, aborts in-flight preset fetch on close, and ignores stale run responses', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      const signals: Array<{ url: string; signal: AbortSignal }> = [];
      const pendingFirstRuns: Array<(r: Response) => void> = [];
      let runCount = 0;

      globalThis.fetch = ((url: string, init?: RequestInit) => {
        const s = String(url);
        if (init?.signal) signals.push({ url: s, signal: init.signal });
        if (s.includes('/api/sed-fitter/presets')) {
          return new Promise<Response>(() => {});
        }
        if (s.includes('/api/sed-fitter/run')) {
          runCount += 1;
          if (runCount === 1) {
            return new Promise<Response>((resolve) => {
              pendingFirstRuns.push(resolve);
            });
          }
          return Promise.resolve(makeJsonResponse(makeSedResult({ reduced_chi2: 2.5 })));
        }
        return Promise.resolve(makeJsonResponse({}, false, 404));
      }) as typeof fetch;

      const notifications: Array<{ msg: string; sub?: string }> = [];
      const modal = new SedFitterModal({ onNotify: (msg, sub) => notifications.push({ msg, sub }) });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushMicrotasks(2);
        assert.equal(signals.length, 1);
        assert.ok(signals[0].url.includes('/presets'));
        assert.equal(signals[0].signal.aborted, false);

        // Close aborts in-flight presets fetch and emits no error notification.
        modal.close({ silent: true });
        await flushMicrotasks(2);
        assert.equal(signals[0].signal.aborted, true);
        assert.equal(notifications.length, 0);

        // Re-open with presets stubbed immediately, test drag-safe backdrop close & stale response.
        globalThis.fetch = ((url: string, init?: RequestInit) => {
          const s = String(url);
          if (init?.signal) signals.push({ url: s, signal: init.signal });
          if (s.includes('/api/sed-fitter/presets')) {
            return Promise.resolve(makeJsonResponse({ presets: [makeSedPreset()] }));
          }
          if (s.includes('/api/sed-fitter/run')) {
            runCount += 1;
            if (runCount === 1) {
              return new Promise<Response>((resolve) => {
                pendingFirstRuns.push(resolve);
              });
            }
            return Promise.resolve(makeJsonResponse(makeSedResult({ reduced_chi2: 3.21 })));
          }
          return Promise.resolve(makeJsonResponse({}, false, 404));
        }) as typeof fetch;

        modal.open();
        await flushMicrotasks(4);

        const card = modal.el.querySelector<HTMLElement>('.sed-card')!;
        // Drag starting inside card and ending on backdrop must NOT close.
        card.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Trigger a second run before the first resolves; first resolving later must not overwrite.
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await flushMicrotasks(6);
        assert.match(modal.el.querySelector('[data-el="status"]')!.textContent ?? '', /3\.21/);

        assert.equal(pendingFirstRuns.length, 1);
        pendingFirstRuns[0](makeJsonResponse(makeSedResult({ reduced_chi2: 9.99 })));
        await flushMicrotasks(4);
        assert.match(modal.el.querySelector('[data-el="status"]')!.textContent ?? '', /3\.21/);

        // Clean backdrop click closes.
        modal.el.click();
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('clamps numeric inputs, restores invalid entries, and validates delegated photometry edits', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      const runPayloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        if (String(url).includes('/api/sed-fitter/presets')) {
          return makeJsonResponse({ presets: [makeSedPreset()] });
        }
        if (String(url).includes('/api/sed-fitter/run')) {
          runPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          return makeJsonResponse(makeSedResult());
        }
        return makeJsonResponse({}, false, 404);
      }) as typeof fetch;

      const modal = new SedFitterModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushMicrotasks(8);

        const zInput = modal.el.querySelector<HTMLInputElement>('[data-el="redshift"]')!;
        const walkersInput = modal.el.querySelector<HTMLInputElement>('[data-el="walkers"]')!;
        const stepsInput = modal.el.querySelector<HTMLInputElement>('[data-el="steps"]')!;
        const dustSelect = modal.el.querySelector<HTMLSelectElement>('[data-el="dust"]')!;

        // Out-of-bounds clamping and non-finite restoration.
        zInput.value = '99';
        zInput.dispatchEvent(new Event('change'));
        assert.equal(zInput.value, '18.00');
        zInput.value = '';
        zInput.dispatchEvent(new Event('change'));
        assert.equal(zInput.value, '18.00');
        zInput.value = '-5';
        zInput.dispatchEvent(new Event('change'));
        assert.equal(zInput.value, '0.001'); // preserves min="0.001" validity

        walkersInput.value = '5';
        walkersInput.dispatchEvent(new Event('change'));
        assert.equal(walkersInput.value, '16');
        walkersInput.value = '33';
        walkersInput.dispatchEvent(new Event('change'));
        assert.equal(walkersInput.value, '34');
        walkersInput.value = '999';
        walkersInput.dispatchEvent(new Event('change'));
        assert.equal(walkersInput.value, '64');
        walkersInput.value = 'abc';
        walkersInput.dispatchEvent(new Event('change'));
        assert.equal(walkersInput.value, '64');

        stepsInput.value = '10';
        stepsInput.dispatchEvent(new Event('change'));
        assert.equal(stepsInput.value, '120');
        stepsInput.value = '5000';
        stepsInput.dispatchEvent(new Event('change'));
        assert.equal(stepsInput.value, '1500');
        stepsInput.value = '';
        stepsInput.dispatchEvent(new Event('change'));
        assert.equal(stepsInput.value, '1500');

        dustSelect.value = 'invalid_law';
        dustSelect.dispatchEvent(new Event('change'));
        assert.equal(dustSelect.value, 'calzetti2000');

        // Delegated photometry input bounds restoration & valid update.
        const fluxInput = modal.el.querySelector<HTMLInputElement>('input[data-phot-idx="0"][data-phot-field="flux"]')!;
        const initialFlux = fluxInput.value;
        fluxInput.value = '-12';
        fluxInput.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(fluxInput.value, initialFlux);

        fluxInput.value = '42.5';
        fluxInput.dispatchEvent(new Event('change', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await flushMicrotasks(6);

        const lastPayload = runPayloads[runPayloads.length - 1];
        assert.equal(lastPayload.n_walkers, 64);
        assert.equal(lastPayload.n_steps, 1500);
        const phot = lastPayload.photometry as Array<{ flux_ujy: number }>;
        assert.equal(phot[0].flux_ujy, 42.5);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('escapes untrusted preset/error text, survives malformed/non-finite/large payloads, and cleans up on destroy()', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      const prevCreateUrl = URL.createObjectURL;
      const prevRevokeUrl = URL.revokeObjectURL;
      const downloads: string[] = [];
      URL.createObjectURL = (() => {
        downloads.push('blob');
        return 'blob:sed-test';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;

      const xssPreset = makeSedPreset({
        id: `p_${OPEN_SCRIPT}1${CLOSE_SCRIPT}`,
        name: `Unsafe ${OPEN_SCRIPT}alert(1)${CLOSE_SCRIPT}`,
      });

      const largeCurve = Array.from({ length: 10000 }, (_, i) => ({
        lambda_obs_um: 0.2 + i * 0.002,
        lambda_rest_um: 0.16 + i * 0.0016,
        flux_total_ujy: i % 50 === 0 ? Number.NaN : 1 + (i % 10),
        flux_stellar_ujy: 1,
        flux_dust_ujy: i % 40 === 0 ? Number.POSITIVE_INFINITY : 0.5,
        flux_agn_ujy: 0.3,
        flux_p16_ujy: 0.8,
        flux_p84_ujy: 1.5,
        igm_transmission: 1.0,
      }));

      let mode: 'large' | 'empty' | 'nullItems' | 'extremeSamples' | 'null' | 'arrayBody' | 'err500' = 'large';
      globalThis.fetch = (async (url: string) => {
        if (String(url).includes('/api/sed-fitter/presets')) {
          return makeJsonResponse({ presets: [null, { bad: true }, xssPreset] });
        }
        if (mode === 'large') {
          return makeJsonResponse(
            makeSedResult({
              redshift: Number.NaN,
              reduced_chi2: Number.POSITIVE_INFINITY,
              acceptance_fraction: Number.NaN,
              dof: Number.NaN,
              n_posterior_draws: Number.NaN,
              sed_curve: largeCurve,
              samples: [],
              csv_export: '',
              latex_export: '',
            }),
          );
        }
        if (mode === 'empty') {
          return makeJsonResponse({
            redshift: 0.5,
            dust_law: 'smc',
            include_agn: false,
            apply_igm: true,
            posteriors: null,
            band_residuals: null,
            sed_curve: null,
            samples: null,
            csv_export: '',
            latex_export: '',
          });
        }
        if (mode === 'nullItems') {
          return makeJsonResponse(
            makeSedResult({
              posteriors: [null, 'bad'],
              band_residuals: [null, 42],
              sed_curve: [null],
              samples: [null],
            }),
          );
        }
        if (mode === 'extremeSamples') {
          return makeJsonResponse(
            makeSedResult({
              samples: [
                { log_mstar: -1e308, log_sfr: -1e308, a_v: 0, age_gyr: 1, log_z_zsun: 0, tau_gyr: 1, f_agn: 0 },
                { log_mstar: 1e308, log_sfr: 1e308, a_v: 1, age_gyr: 2, log_z_zsun: 0, tau_gyr: 1, f_agn: 0 },
              ],
            }),
          );
        }
        if (mode === 'null') {
          return makeJsonResponse(null, true, 200);
        }
        if (mode === 'arrayBody') {
          return makeJsonResponse([], true, 200);
        }
        return makeJsonResponse(
          { error: `Boom ${OPEN_SCRIPT}x${CLOSE_SCRIPT}\n${'A'.repeat(400)}` },
          false,
          500,
        );
      }) as typeof fetch;

      const baselineSubs = (store as unknown as { listeners: Set<unknown> }).listeners.size;
      const modal = new SedFitterModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushMicrotasks(8);

        assert.equal(modal.el.querySelectorAll('script').length, 0);
        const statusText = modal.el.querySelector('[data-el="status"]')!.textContent ?? '';
        assert.doesNotMatch(statusText, /\bNaN\b|\bInfinity\b/);

        // Switch to posteriors tab to exercise empty-sample corner plot safely.
        modal.open('posteriors');
        await flushMicrotasks(4);

        // Empty exports must not trigger Blob downloads.
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')!.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-latex"]')!.click();
        assert.equal(downloads.length, 0);

        // Null arrays in response must not throw.
        mode = 'empty';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await flushMicrotasks(6);

        // [null]/non-object array entries in posteriors, band_residuals, sed_curve, samples must not throw.
        mode = 'nullItems';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await flushMicrotasks(6);

        // Extreme floats (+/-1e308) in corner plot samples must not throw or write counts[NaN].
        mode = 'extremeSamples';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await flushMicrotasks(6);

        // JSON null body or [] array body on 200 OK renders clean error.
        mode = 'null';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await flushMicrotasks(6);
        assert.match(modal.el.querySelector('[data-el="status"]')!.textContent ?? '', /Malformed SED fitter response/);

        mode = 'arrayBody';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await flushMicrotasks(6);
        assert.match(modal.el.querySelector('[data-el="status"]')!.textContent ?? '', /Malformed SED fitter response/);

        // HTTP 500 error strips newlines, caps length, and never injects <script>.
        mode = 'err500';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await flushMicrotasks(6);
        const errText = modal.el.querySelector('[data-el="status"]')!.textContent ?? '';
        assert.equal(modal.el.querySelectorAll('script').length, 0);
        assert.ok(errText.length <= 248);
        assert.equal(errText.includes('\n'), false);

        // Idempotent destroy cleans up store subscription, DOM, and canvases.
        modal.destroy();
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        assert.equal((store as unknown as { listeners: Set<unknown> }).listeners.size, baselineSubs);
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
        URL.createObjectURL = prevCreateUrl;
        URL.revokeObjectURL = prevRevokeUrl;
      }
    });
  });
});

describe('TimeSeriesStudioModal hardening', () => {
  it('injects styles per fresh document, guards IME/Escape, backdrop drag, and releases listeners on close/destroy', async () => {
    const checkFreshDoc = async () => {
      await withDom(async ({ window, document }) => {
        assert.equal(document.getElementById('cgs-timeseries-studio-styles'), null);
        const prevFetch = globalThis.fetch;
        globalThis.fetch = (async (url: string) => {
          if (String(url).includes('/api/timeseries/open')) {
            return makeJsonResponse(makeTsManifest(2));
          }
          return makeJsonResponse(makeTsFrame(0));
        }) as typeof fetch;

        const opener = document.createElement('button');
        document.body.appendChild(opener);
        opener.focus();

        const baselineSubs = (store as unknown as { listeners: Set<unknown> }).listeners.size;
        const modal = new TimeSeriesStudioModal();
        document.body.appendChild(modal.el);
        try {
          assert.ok(document.getElementById('cgs-timeseries-studio-styles'));
          modal.open();
          modal.open(); // re-entrant open is a no-op
          await flushMicrotasks(8);

          // IME composition Escape must NOT close.
          const select = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
          select.focus();
          select.dispatchEvent(
            new window.KeyboardEvent('keydown', {
              key: 'Escape',
              bubbles: true,
              cancelable: true,
              isComposing: true,
            }) as unknown as Event,
          );
          assert.equal(modal.isOpen(), true);

          // Drag from inside dialog onto backdrop must NOT close.
          const card = modal.el.querySelector<HTMLElement>('.ts-card')!;
          card.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
          modal.el.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }) as unknown as Event);
          modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
          assert.equal(modal.isOpen(), true);

          // aria-pressed and aria-current track UI state.
          const tempBtn = modal.el.querySelector<HTMLButtonElement>('[data-field="temp"]')!;
          tempBtn.click();
          await flushMicrotasks(4);
          assert.equal(tempBtn.getAttribute('aria-pressed'), 'true');
          assert.equal(
            modal.el.querySelector<HTMLButtonElement>('[data-field="nh"]')?.getAttribute('aria-pressed'),
            'false',
          );
          assert.equal(
            modal.el.querySelector<HTMLButtonElement>('[data-epoch-idx="0"]')?.getAttribute('aria-current'),
            'step',
          );

          // Non-composing Escape closes and restores focus.
          select.dispatchEvent(
            new window.KeyboardEvent('keydown', {
              key: 'Escape',
              bubbles: true,
              cancelable: true,
            }) as unknown as Event,
          );
          await flushMicrotasks(4);
          assert.equal(modal.isOpen(), false);
          assert.equal(document.activeElement, opener);

          // Re-open and verify clean destroy idempotency and store listener cleanup.
          modal.open();
          await flushMicrotasks(4);
          modal.destroy();
          modal.destroy();
          assert.equal(modal.el.isConnected, false);
          assert.equal((store as unknown as { listeners: Set<unknown> }).listeners.size, baselineSubs);
          modal.open();
          assert.equal(modal.isOpen(), false);
        } finally {
          modal.destroy();
          globalThis.fetch = prevFetch;
        }
      });
    };

    await checkFreshDoc();
    await checkFreshDoc();
  });

  it('survives malformed/XSS/non-finite manifest & frame payloads, single-epoch playback, and sparkline capture errors', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      let openPayload: unknown = makeTsManifest(1, {
        locked_joint_bounds: [Number.NaN, Number.POSITIVE_INFINITY],
        cached_frames: Number.NaN,
        max_cached_frames: Number.NaN,
        sequence: {
          sequence_id: 'bad-seq',
          title: `Bad ${OPEN_SCRIPT}1${CLOSE_SCRIPT}`,
          source_kind: 'demo',
          grid_size: 4,
          half_extent_kpc: 100,
          scale_bar_kpc: 50,
          recenter_mpb: true,
          epochs: [
            makeTsEpoch(0, {
              epoch_idx: `0" onclick="${OPEN_SCRIPT}`,
              snap_num: `10"${OPEN_SCRIPT}`,
              redshift: Number.NaN,
              lookback_gyr: Number.POSITIVE_INFINITY,
            }),
          ],
          metric_track: {
            epochs: [
              makeTsMetrics(0, {
                sfr_msun_yr: Number.NaN,
                log_n_ovi: Number.POSITIVE_INFINITY,
                central_ne_cm3: Number.NaN,
                t_sl_kev: Number.NaN,
                frb_dm_pc_cm3: Number.NaN,
                compton_y: Number.NaN,
              }),
            ],
          },
        },
      });
      let framePayload: unknown = makeTsFrame(Number.NaN, {
        size: 99999,
        values: [],
        metrics: null,
        locked_joint_bounds: [Number.NaN, Number.NaN],
      });

      const notifications: Array<{ msg: string; sub?: string }> = [];
      globalThis.fetch = (async (url: string) => {
        if (String(url).includes('/api/timeseries/open')) {
          return makeJsonResponse(openPayload);
        }
        return makeJsonResponse(framePayload);
      }) as typeof fetch;

      const modal = new TimeSeriesStudioModal({
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushMicrotasks(8);

        assert.equal(modal.el.querySelectorAll('script').length, 0);
        const text = modal.el.textContent ?? '';
        assert.doesNotMatch(text, /\bNaN\b|\bInfinity\b/);

        // 1-epoch sequence must not enter playing state.
        const playBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="play-pause"]')!;
        playBtn.click();
        assert.equal(playBtn.textContent?.trim(), 'Play');

        // Local drawer toggles aria-hidden and rejects empty/comma-only input.
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        presetSel.value = 'local';
        presetSel.dispatchEvent(new Event('change'));
        assert.equal(modal.el.querySelector('[data-slot="local-drawer"]')?.getAttribute('aria-hidden'), 'false');
        const localInput = modal.el.querySelector<HTMLInputElement>('[data-slot="local-input"]')!;
        localInput.value = ' , , ';
        modal.el.querySelector<HTMLButtonElement>('[data-action="load-local"]')!.click();
        assert.ok(notifications.some((n) => n.msg.includes('snapshot directory')));

        // Sparkline pointer scrubbing survives throwing setPointerCapture and pointercancel.
        const sparkWrap = modal.el.querySelector<HTMLElement>('[data-spark-wrap="0"]')!;
        sparkWrap.setPointerCapture = () => {
          throw new Error('no active pointer');
        };
        sparkWrap.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: Number.NaN }) as unknown as Event);
        sparkWrap.dispatchEvent(new window.MouseEvent('pointercancel', { bubbles: true }) as unknown as Event);

        // FPS clamps out-of-range values and restores invalid ones.
        const fpsSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="fps-select"]')!;
        fpsSel.value = 'bad';
        fpsSel.dispatchEvent(new Event('change'));
        assert.equal(fpsSel.value, '12');

        // [null]/non-object array entries in epochs and metric_track.epochs must not throw.
        openPayload = makeTsManifest(1, {
          sequence: {
            sequence_id: 'null-items-seq',
            title: 'Null Elements Sequence',
            source_kind: 'demo',
            grid_size: 4,
            half_extent_kpc: 100,
            scale_bar_kpc: 50,
            recenter_mpb: true,
            epochs: [null, 'bad', makeTsEpoch(0)],
            metric_track: { epochs: [null, 123, makeTsMetrics(0)] },
          },
        });
        framePayload = makeTsFrame(0);
        presetSel.value = 'evolving_cgm_outflow';
        presetSel.dispatchEvent(new Event('change'));
        await flushMicrotasks(8);

        // JSON array body ([]) for manifest or frame is rejected cleanly as malformed.
        openPayload = [];
        presetSel.value = 'cluster_merger_shock';
        presetSel.dispatchEvent(new Event('change'));
        await flushMicrotasks(8);
        assert.match(modal.el.querySelector('[data-slot="status-pill"]')!.textContent ?? '', /Malformed time-series manifest/);

        openPayload = makeTsManifest(1);
        framePayload = [];
        presetSel.value = 'evolving_cgm_outflow';
        presetSel.dispatchEvent(new Event('change'));
        await flushMicrotasks(8);
        assert.match(modal.el.querySelector('[data-slot="status-pill"]')!.textContent ?? '', /Malformed epoch frame response/);

        // Malformed manifest (null) renders safe error copy without throwing.
        openPayload = null;
        framePayload = null;
        presetSel.value = 'cluster_merger_shock';
        presetSel.dispatchEvent(new Event('change'));
        await flushMicrotasks(8);
        assert.match(modal.el.querySelector('[data-slot="status-pill"]')!.textContent ?? '', /Malformed time-series manifest/);

        // Pure helper sanity checks.
        assert.equal(formatTimeSeriesFieldUnits('log10(cm^-3)'), 'log\u2081\u2080(cm\u207b\u00b3)');
        assert.equal(computeScaleBarLayout(Number.NaN, 50, 400), null);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('aborts GIF export cleanly when getContext returns null or frame API returns error JSON', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      let frameMode: 'ok' | 'errJson' = 'errJson';
      globalThis.fetch = (async (url: string) => {
        if (String(url).includes('/api/timeseries/open')) {
          return makeJsonResponse(makeTsManifest(2));
        }
        if (frameMode === 'errJson') {
          return makeJsonResponse({ error: `Bad frame ${OPEN_SCRIPT}x${CLOSE_SCRIPT}` }, true, 200);
        }
        return makeJsonResponse(makeTsFrame(0));
      }) as typeof fetch;

      const notifications: Array<{ msg: string; sub?: string }> = [];
      const modal = new TimeSeriesStudioModal({
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushMicrotasks(8);

        const res = await modal.exportAnimatedGif();
        assert.equal(res, null);
        assert.ok(notifications.some((n) => n.msg === 'GIF export failed'));
        assert.equal(
          modal.el.querySelector<HTMLButtonElement>('[data-action="export-gif"]')?.disabled,
          false,
        );

        // Null 2D context on scratch canvas fails gracefully and re-enables export buttons.
        frameMode = 'ok';
        const origCreate = document.createElement.bind(document);
        let first = true;
        document.createElement = ((tag: string) => {
          const el = origCreate(tag);
          if (tag.toLowerCase() === 'canvas' && first) {
            first = false;
            (el as HTMLCanvasElement).getContext = () => null;
          }
          return el;
        }) as typeof document.createElement;

        const res2 = await modal.exportAnimatedGif();
        assert.equal(res2, null);
        assert.equal(
          modal.el.querySelector<HTMLButtonElement>('[data-action="export-gif"]')?.disabled,
          false,
        );
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });
});
