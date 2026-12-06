import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  computeClientCacheLimits,
  getClientCacheLimits,
  synthesize16IonSpectra,
  syncServerCacheQuota,
} from '../../api/client';
import { getObservatoryState, setObservedRedshift } from '../../lib/observatories';
import {
  computeAngularDiameterDistanceMpc,
  computeKpcPerArcsec,
  computeVirialRadiusScale,
  getCosmologyPresetSpec,
  getInstrumentPresetSpec,
  settingsStore,
} from '../../state/settingsStore';
import { store } from '../../state/store';
import type { IonSpectrum } from '../../types';
import { CloudyToolkitModal } from '../CloudyToolkitModal';
import { ExportModal } from '../ExportModal';
import { IonZoomModal } from '../IonZoomModal';
import { RemoteComputeModal } from '../RemoteComputeModal';
import { SettingsModal } from '../SettingsModal';
import { SpectraPane } from '../SpectraPane';

const UI_SRC = resolve(process.cwd(), 'src');

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_SRC, relPath), 'utf8');
}

function makeFakeSpan() {
  const classes = new Set<string>();
  return {
    textContent: '',
    hidden: false,
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      toggle: (c: string, force?: boolean) => {
        const next = force !== undefined ? force : !classes.has(c);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
      contains: (c: string) => classes.has(c),
    },
  };
}

describe('Wave 59C Zero-Dead-Controls & Interactive Parity UI Hardening', () => {
  it('Finding 1: Spectra & Physics settings wire defaultInstrument, lsfMode, velocityFrame, ionizationTable, continuumOrder, and cosmologyPreset', () => {
    const prevSettings = settingsStore.get();
    const prevSpectra = { ...store.get().spectraControls };
    const prevObs = getObservatoryState();

    try {
      // 1a. defaultInstrument updates spectraControls and observatory preset
      settingsStore.update({ defaultInstrument: 'HIRES', lsfMode: 'instrument' });
      assert.equal(store.get().spectraControls.rUV, getInstrumentPresetSpec('HIRES').rUV);
      assert.equal(store.get().spectraControls.snr, getInstrumentPresetSpec('HIRES').snr);
      assert.equal(getObservatoryState().presetId, 'keck-hires');

      settingsStore.update({ defaultInstrument: 'COS_G130M', lsfMode: 'instrument' });
      assert.equal(store.get().spectraControls.uvLsf, 'cos_g130m_lp4');
      assert.equal(getObservatoryState().presetId, 'hst-cos');

      // 1b. lsfMode = 'gaussian' clears tabulated uvLsf; lsfMode = 'none' bypasses LSF in SpectraPane.reconvolveSpectra
      settingsStore.update({ lsfMode: 'gaussian' });
      assert.equal(store.get().spectraControls.uvLsf, undefined);

      const n = 41;
      const vel = new Float32Array(n);
      const intrinsic = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        vel[i] = -200 + i * 10;
        intrinsic[i] = i === 20 ? 0.1 : 1.0;
      }
      const mockSpec: IonSpectrum = {
        ionId: 'OVI',
        label: 'O VI 1032',
        wavelengthA: 1031.926,
        band: 'UV',
        velocity: vel,
        intrinsic,
        voigtFit: new Float32Array(intrinsic),
        noisy: new Float32Array(intrinsic),
        logNTotal: 14.2,
        ewMilliA: 120,
        components: [],
      };

      const pane = Object.create(SpectraPane.prototype) as Record<string, unknown>;
      pane.spectra = [mockSpec];
      pane.lastNoiseSeed = 1n;
      pane.anomaliesDerived = false;

      settingsStore.update({ lsfMode: 'none' });
      (pane.reconvolveSpectra as (st: ReturnType<typeof store.get>) => void).call(pane, store.get());
      const bypassed = (pane.spectra as IonSpectrum[])[0];
      assert.ok(
        Math.abs(bypassed.voigtFit[20] - 0.1) < 1e-6,
        'lsfMode=none must bypass LSF convolution and preserve intrinsic trough',
      );

      settingsStore.update({ lsfMode: 'gaussian' });
      store.updateSpectraControls({ rUV: 5000 });
      pane.spectra = [mockSpec];
      (pane.reconvolveSpectra as (st: ReturnType<typeof store.get>) => void).call(pane, store.get());
      const convolved = (pane.spectra as IonSpectrum[])[0];
      assert.ok(
        convolved.voigtFit[20] > 0.25,
        'lsfMode=gaussian must convolve intrinsic profile with Gaussian LSF',
      );

      // 1c. continuumOrder & velocityFrame wire into IonZoomModal
      settingsStore.update({ continuumOrder: 4, velocityFrame: 'observed' });
      setObservedRedshift(1.0);
      const zoom = Object.create(IonZoomModal.prototype) as Record<string, unknown>;
      zoom.context = {
        spec: mockSpec,
        state: store.get(),
        rayLabel: 'test',
      };
      zoom.activeModelFlux = new Float32Array(intrinsic);
      zoom.residualsNorm = new Float32Array(n);
      zoom.compareLsfStats = null;
      zoom.compareLsfFlux = new Float32Array(0);
      zoom.xAxisMode = 'vel';
      const hudEl = makeFakeSpan();
      zoom.hudEl = hudEl;
      (zoom.updateHoverHud as (v: number) => void).call(zoom, 50);
      assert.ok(
        hudEl.textContent.includes('v_obs = +100.0 km/s'),
        `observed frame should scale velocity by (1+z) and label v_obs, got: ${hudEl.textContent}`,
      );

      settingsStore.update({ velocityFrame: 'rest' });
      (zoom.updateHoverHud as (v: number) => void).call(zoom, 50);
      assert.ok(
        hudEl.textContent.includes('v = +50.0 km/s'),
        `rest frame should show unscaled v, got: ${hudEl.textContent}`,
      );

      // 1d. ionizationTable wires into CloudyToolkitModal (real 'fg11'/'fg20'/'cie' SEDs)
      const cloudy = Object.create(CloudyToolkitModal.prototype) as Record<string, unknown>;
      cloudy.params = { sed: 'fg11', include_cmb: true, log_t_eval: 5.5, constant_temperature_log: null };
      const fakeSedEl = { value: 'fg11' };
      const fakeCmbEl = { checked: true };
      cloudy.el = {
        querySelector: (sel: string) =>
          sel.includes('sed') ? fakeSedEl : sel.includes('include_cmb') ? fakeCmbEl : null,
      };
      (cloudy.applyIonizationTableDefault as (t: 'fg11' | 'fg20' | 'cie') => void).call(cloudy, 'fg20');
      assert.equal((cloudy.params as { sed: string }).sed, 'fg20');
      assert.equal(fakeSedEl.value, 'fg20');
      assert.equal((cloudy.params as { include_cmb: boolean }).include_cmb, true);
      assert.equal((cloudy.params as { constant_temperature_log: number | null }).constant_temperature_log, null);

      (cloudy.applyIonizationTableDefault as (t: 'fg11' | 'fg20' | 'cie') => void).call(cloudy, 'cie');
      assert.equal((cloudy.params as { sed: string }).sed, 'cie', 'CIE must use dedicated cie SED, not fg11');
      assert.equal(fakeSedEl.value, 'cie');
      assert.equal((cloudy.params as { include_cmb: boolean }).include_cmb, false);
      assert.equal(fakeCmbEl.checked, false);
      assert.equal((cloudy.params as { constant_temperature_log: number | null }).constant_temperature_log, 5.5);

      (cloudy.applyIonizationTableDefault as (t: 'fg11' | 'fg20' | 'cie') => void).call(cloudy, 'fg11');
      assert.equal((cloudy.params as { sed: string }).sed, 'fg11');
      assert.equal(fakeSedEl.value, 'fg11');
      assert.equal((cloudy.params as { include_cmb: boolean }).include_cmb, true);

      // 1e. cosmologyPreset resolves distinct H0/omegaM specs and produces distinct D_A, kpc/arcsec, and R_vir scales
      assert.equal(getCosmologyPresetSpec('planck18').H0, 67.36);
      assert.equal(getCosmologyPresetSpec('wmap9').H0, 69.32);
      assert.equal(getCosmologyPresetSpec('tng').H0, 67.74);
      const dAPlanck = computeAngularDiameterDistanceMpc(0.5, 'planck18');
      const dAWmap = computeAngularDiameterDistanceMpc(0.5, 'wmap9');
      assert.ok(dAPlanck > 1200 && dAPlanck < 1400, `Planck18 D_A(z=0.5) expected ~1290 Mpc, got ${dAPlanck}`);
      assert.ok(Math.abs(dAPlanck - dAWmap) > 10, 'Planck18 and WMAP9 must produce distinct D_A(z=0.5)');
      assert.ok(computeKpcPerArcsec(0.5, 'planck18') > 5.5 && computeKpcPerArcsec(0.5, 'planck18') < 7.0);
      assert.ok(computeVirialRadiusScale('wmap9', 0, 'planck18') < 1.0, 'Higher H0 in WMAP9 gives smaller R_200c');

      // 1f. bypassLsf on synthetic path preserves intrinsic profile
      const activeObj = store.get().activeObject;
      const activeRay = store.get().ray;
      const lowRCtrl = { ...store.get().spectraControls, rUV: 3000, rEUV: 3000, rXray: 500 };
      const synBypass = synthesize16IonSpectra(activeObj, activeRay, lowRCtrl, true);
      const synConv = synthesize16IonSpectra(activeObj, activeRay, lowRCtrl, false);
      const maxBypassDiff = Math.max(
        ...Array.from(synBypass[0].voigtFit, (v, i) => Math.abs(v - synBypass[0].intrinsic[i])),
      );
      assert.ok(maxBypassDiff < 1e-6, `bypassLsf=true synthetic voigtFit must equal intrinsic, diff=${maxBypassDiff}`);
      const maxConvDiff = Math.max(
        ...Array.from(synConv[0].voigtFit, (v, i) => Math.abs(v - synConv[0].intrinsic[i])),
      );
      assert.ok(maxConvDiff > 1e-4, 'bypassLsf=false synthetic voigtFit must be LSF-convolved');

      // 1g. settingsStore initial constructor sync includes defaultInstrument & lsfMode
      const settingsSrc = readUi('state/settingsStore.ts');
      assert.match(settingsSrc, /'defaultInstrument'[\s\S]{0,60}'lsfMode'/);
    } finally {
      settingsStore.update({
        defaultInstrument: prevSettings.defaultInstrument,
        lsfMode: prevSettings.lsfMode,
        velocityFrame: prevSettings.velocityFrame,
        ionizationTable: prevSettings.ionizationTable,
        continuumOrder: prevSettings.continuumOrder,
        cosmologyPreset: prevSettings.cosmologyPreset,
      });
      store.updateSpectraControls(prevSpectra);
      setObservedRedshift(prevObs.zObs);
    }
  });

  it('Finding 2: Data, Cache & HPC settings wire cacheQuotaMb to client LRU ceilings and slurmPartition/slurmCores to RemoteComputeModal', () => {
    const prev = settingsStore.get();
    try {
      settingsStore.update({ cacheQuotaMb: 256 });
      const low = getClientCacheLimits();
      assert.equal(low.quotaMb, 256);
      assert.equal(low.maxBytes, 256 * 1024 * 1024);
      assert.deepEqual(low, computeClientCacheLimits(256));

      settingsStore.update({ cacheQuotaMb: 4096 });
      const high = getClientCacheLimits();
      assert.equal(high.quotaMb, 4096);
      assert.equal(high.maxBytes, 4096 * 1024 * 1024);
      assert.ok(high.binMax > low.binMax && high.catalogMax > low.catalogMax);
      assert.equal(typeof syncServerCacheQuota, 'function');

      // Verify RemoteComputeModal seeds and subscribes to slurmPartition & slurmCores
      const rcmSrc = readUi('components/RemoteComputeModal.ts');
      assert.match(rcmSrc, /cpus:\s*s\.slurmCores/);
      assert.match(rcmSrc, /partition:\s*s\.slurmPartition/);
      assert.match(rcmSrc, /settingsStore\.subscribe/);
      assert.ok(typeof RemoteComputeModal === 'function');
    } finally {
      settingsStore.update({
        cacheQuotaMb: prev.cacheQuotaMb,
        slurmPartition: prev.slurmPartition,
        slurmCores: prev.slurmCores,
      });
    }
  });

  it('Finding 3: ExportModal.open() clears stale 3D/spectra capture even when activeMode !== figure', () => {
    const src = readUi('components/ExportModal.ts');
    const openIdx = src.indexOf('open(initialMode?: ExportModalMode): void');
    assert.ok(openIdx >= 0, 'ExportModal.open() must exist');
    const openBlock = src.slice(openIdx, openIdx + 700);
    assert.match(openBlock, /this\.previewReqId\+\+;/);
    assert.match(openBlock, /this\.cached3dDataUrl = null;/);
    assert.match(openBlock, /this\.cached3dImg = null;/);
    assert.match(openBlock, /this\.cachedRightCanvases = \[\];/);
  });

  it('Finding 4: ExportModal footer status spans remain visible across non-matching tabs', () => {
    const modal = Object.create(ExportModal.prototype) as Record<string, unknown>;
    const figPanel = { hidden: false };
    const ensPanel = { hidden: false };
    const sesPanel = { hidden: false };
    const scrPanel = { hidden: false };
    const figStatus = makeFakeSpan();
    const sesStatus = makeFakeSpan();
    const catStatus = makeFakeSpan();
    const dlBtn = { className: '', style: { height: '', padding: '' } };

    modal.activeMode = 'ensemble';
    modal.figurePanelEl = figPanel;
    modal.ensemblePanelEl = ensPanel;
    modal.sessionPanelEl = sesPanel;
    modal.scriptPanelEl = scrPanel;
    modal.figureStatusEl = figStatus;
    modal.sessionStatusEl = sesStatus;
    modal.catalogStatusEl = catStatus;
    modal.downloadPngBtn = dlBtn;
    modal.el = {
      querySelector: () => null,
      querySelectorAll: () => [],
    };

    (modal.syncModeUI as () => void).call(modal);

    // Calling setSessionStatus from the 'ensemble' tab must unhide sessionStatusEl and hide the other two
    (modal.setSessionStatus as (t: string, tone?: string) => void).call(modal, 'Invalid JSON schema', 'error');
    assert.equal(sesStatus.textContent, 'Invalid JSON schema');
    assert.equal(sesStatus.hidden, false, 'sessionStatusEl must be visible on non-session tab');
    assert.equal(figStatus.hidden, true);
    assert.equal(catStatus.hidden, true);

    // Calling setFigureStatus from the 'ensemble' tab must unhide figureStatusEl and hide sessionStatusEl
    (modal.setFigureStatus as (t: string, tone?: string) => void).call(modal, 'Copied verified NASA ADS BibTeX', 'ok');
    assert.equal(figStatus.textContent, 'Copied verified NASA ADS BibTeX');
    assert.equal(figStatus.hidden, false, 'figureStatusEl must be visible on non-figure tab');
    assert.equal(sesStatus.hidden, true);
    assert.equal(catStatus.hidden, true);

    // Calling setCatalogStatus must unhide catalogStatusEl and hide figureStatusEl
    (modal.setCatalogStatus as (t: string, tone?: string) => void).call(modal, 'Exported 10 sightlines', 'ok');
    assert.equal(catStatus.hidden, false);
    assert.equal(figStatus.hidden, true);
    assert.equal(sesStatus.hidden, true);
  });

  it('Finding 5: SpectraPane.getVisibleSpectra() ignores hidden bandFilter in detectability mode', () => {
    const prevControls = { ...store.get().spectraControls };
    try {
      const uvSpec = { ionId: 'OVI', band: 'UV' } as IonSpectrum;
      const xraySpec = { ionId: 'OVII', band: 'X-ray' } as IonSpectrum;
      const pane = Object.create(SpectraPane.prototype) as Record<string, unknown>;
      pane.spectra = [uvSpec, xraySpec];

      store.updateSpectraControls({ bandFilter: 'UV' });

      pane.viewMode = 'spectra';
      const inSpectra = (pane.getVisibleSpectra as () => IonSpectrum[]).call(pane);
      assert.equal(inSpectra.length, 1);
      assert.equal(inSpectra[0].ionId, 'OVI');

      pane.viewMode = 'detectability';
      const inDetect = (pane.getVisibleSpectra as () => IonSpectrum[]).call(pane);
      assert.equal(inDetect.length, 2, 'Detectability mode must include all ions regardless of hidden bandFilter');
      assert.deepEqual(
        inDetect.map((s) => s.ionId),
        ['OVI', 'OVII'],
      );
    } finally {
      store.updateSpectraControls(prevControls);
    }
  });

  it('Finding 6: SettingsModal.destroy() unsubscribes settingsStore and dispose() delegates to destroy()', () => {
    let settingsUnsubCount = 0;
    let storeUnsubCount = 0;
    let focusTrapDestroyed = 0;
    let elRemoved = 0;
    let closedSilent = false;

    const modal = Object.create(SettingsModal.prototype) as Record<string, unknown>;
    modal.close = (opts?: { silent?: boolean }) => {
      closedSilent = Boolean(opts?.silent);
    };
    modal._focusTrap = { destroy: () => focusTrapDestroyed++ };
    modal.unsubSettings = () => settingsUnsubCount++;
    modal.unsubStore = () => storeUnsubCount++;
    modal.el = { remove: () => elRemoved++ };

    (modal.dispose as () => void).call(modal);

    assert.equal(closedSilent, true);
    assert.equal(settingsUnsubCount, 1, 'unsubSettings must be invoked during teardown');
    assert.equal(storeUnsubCount, 1, 'unsubStore must be invoked during teardown');
    assert.equal(focusTrapDestroyed, 1, '_focusTrap.destroy() must be invoked during dispose/destroy');
    assert.equal(elRemoved, 1, 'el.remove() must be invoked during dispose/destroy');
    assert.equal(modal.unsubSettings, null);
    assert.equal(modal.unsubStore, null);
    assert.equal(modal._focusTrap, null);
  });

  it('Finding 7: SettingsModal.runLocalProviderDetection() does not prematurely re-enable button when aborted by a newer probe', async () => {
    const prevFetch = globalThis.fetch;
    const resolvers: Array<() => void> = [];

    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        resolvers.push(() =>
          resolve({
            ok: true,
            status: 200,
            json: async () => ({
              env_keys: { anthropic: false, openai: false, gemini: false, openrouter: false, tng: false },
              ollama: { reachable: false, models: [] },
              local_clis: [],
            }),
          } as unknown as Response),
        );
      });
    }) as typeof fetch;

    try {
      const detectBtn = { disabled: false };
      const statusEl = { textContent: '' };
      const modal = Object.create(SettingsModal.prototype) as Record<string, unknown>;
      modal.detectAbort = null;
      modal.lastDetected = null;
      modal.renderDetectedBadges = () => {};
      modal.el = {
        querySelector: (sel: string) => {
          if (sel.includes('detect-local-ai')) return detectBtn;
          if (sel.includes('ai-detect-status')) return statusEl;
          return null;
        },
      };

      const p1 = (modal.runLocalProviderDetection as () => Promise<void>).call(modal);
      assert.equal(detectBtn.disabled, true);

      // Trigger a second probe while the first is still in flight (aborts p1)
      const p2 = (modal.runLocalProviderDetection as () => Promise<void>).call(modal);
      await p1;

      assert.equal(
        detectBtn.disabled,
        true,
        'aborted first probe must NOT prematurely re-enable detectBtn while second probe is in flight',
      );

      // Resolve the second probe
      resolvers[1]?.();
      await p2;
      assert.equal(detectBtn.disabled, false, 'completing active probe must re-enable detectBtn');
      assert.equal(modal.detectAbort, null);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
