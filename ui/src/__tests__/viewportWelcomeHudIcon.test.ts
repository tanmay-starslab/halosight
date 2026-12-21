import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

import { iconSvg, mountIconSprite, type IconName } from '../components/IconSprite';
import { WelcomeCard } from '../components/WelcomeCard';
import {
  beamCardState,
  buildActivityChipReadout,
  buildBeamReadout,
  buildLayerLegendReadout,
  explorerEntryLayer,
  nextPickerOptionIndex,
  resolveLayerLegend,
  wireExplorerEntry,
  type SpectraCastDetail,
} from '../components/explorerHudModel';
import {
  Viewport3D,
  sanitizeViewportCameraState,
  type ViewportCameraState,
} from '../components/Viewport3D';
import { CATALOG_OBJECTS } from '../data/catalog';
import { WELCOME_KEY } from '../lib/firstRun';
import type { ActivitySnapshot } from '../state/activityStore';
import { settingsStore } from '../state/settings';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import type { IonSpectrum, LosProfileSample, UiMode } from '../types';

function makeIon(ionId: string, logN: number, label = ionId): IonSpectrum {
  const empty = new Float32Array(0);
  return {
    ionId,
    label,
    band: 'UV',
    wavelengthA: 1216,
    velocity: empty,
    intrinsic: empty,
    noisy: empty,
    voigtFit: empty,
    logNTotal: logN,
    ewMilliA: 0,
    components: [],
  } as unknown as IonSpectrum;
}

function makeCast(over: Partial<SpectraCastDetail> = {}): SpectraCastDetail {
  return {
    objectId: 'obj-1',
    source: 'rust-local',
    spectra: [],
    losProfile: null,
    hostedImpactKpc: null,
    error: null,
    ...over,
  };
}

function currentLoadId(iframe: HTMLIFrameElement): number {
  try {
    const raw = new URL(iframe.src, 'http://localhost:5173').searchParams.get('load_id');
    const n = Number(raw);
    return Number.isFinite(n) ? n : 1;
  } catch {
    return 1;
  }
}

function attachIframeWin(iframe: HTMLIFrameElement): { postMessage: (msg: unknown) => void } {
  const existing = iframe.contentWindow as unknown as { postMessage?: (msg: unknown) => void } | null;
  if (existing && typeof existing.postMessage === 'function') {
    return existing as { postMessage: (msg: unknown) => void };
  }
  const winStub = { postMessage: () => {} };
  Object.defineProperty(iframe, 'contentWindow', { value: winStub, configurable: true });
  return winStub;
}

function dispatchTrusted(
  win: Window,
  iframe: HTMLIFrameElement,
  data: Record<string, unknown>,
): void {
  const source = attachIframeWin(iframe);
  const payload = 'loadId' in data ? data : { ...data, loadId: currentLoadId(iframe) };
  win.dispatchEvent(
    new win.MessageEvent('message', {
      data: payload,
      origin: win.location.origin,
      source: source as never,
    }) as never,
  );
}

describe('IconSprite hardening', () => {
  it('mounts every sprite symbol once with unique ids and valid 16x16 viewBox', async () => {
    await withDom(({ document }) => {
      mountIconSprite();
      mountIconSprite();
      const sprites = document.querySelectorAll('#cgs-icon-sprite');
      assert.equal(sprites.length, 1);

      const symbols = Array.from(document.querySelectorAll('#cgs-icon-sprite symbol'));
      assert.equal(symbols.length, 42);
      const ids = new Set<string>();
      for (const sym of symbols) {
        assert.ok(sym.id.startsWith('cgs-'));
        assert.equal(ids.has(sym.id), false, `duplicate symbol id ${sym.id}`);
        ids.add(sym.id);
        assert.equal(sym.getAttribute('viewBox'), '0 0 16 16');
        const iconName = sym.id.slice('cgs-'.length) as IconName;
        const markup = iconSvg(iconName, 16);
        assert.ok(markup.includes(`href="#cgs-${iconName}"`), `valid icon ${iconName} must render`);
      }
    });
  });

  it('rejects unknown, prototype-key, and injection icon names without touching the sprite', async () => {
    await withDom(({ document }) => {
      const lt = String.fromCharCode(60);
      const gt = String.fromCharCode(62);
      const scriptPayload = `close">${lt}script${gt}alert(1)${lt}/script${gt}`;
      for (const bad of ['', 'not-a-real-icon', '__proto__', 'constructor', 'toString', scriptPayload, null, 42]) {
        assert.equal(iconSvg(bad as unknown as IconName), '');
      }
      assert.equal(document.getElementById('cgs-icon-sprite'), null);
    });
  });

  it('normalizes non-finite, zero, negative, and oversized sizes and sanitizes extraClass', async () => {
    await withDom(() => {
      assert.match(iconSvg('settings', Number.NaN), /width="14" height="14"/);
      assert.match(iconSvg('settings', Number.POSITIVE_INFINITY), /width="14" height="14"/);
      assert.match(iconSvg('settings', 0), /width="14" height="14"/);
      assert.match(iconSvg('settings', -12), /width="14" height="14"/);
      assert.match(iconSvg('settings', 0.5), /width="1" height="1"/);
      assert.match(iconSvg('settings', 9999), /width="512" height="512"/);
      assert.match(iconSvg('settings', '18' as unknown as number), /width="14" height="14"/);

      const lt = String.fromCharCode(60);
      const injectedClass = `good-cls bad"onclick="alert(1) ${lt}img`;
      const svg = iconSvg('search', 16, injectedClass);
      assert.match(svg, /class="cgs-icon good-cls"/);
      assert.equal(svg.includes('onclick'), false);
      assert.equal(svg.includes(`${lt}img`), false);
      assert.match(iconSvg('search', 16, null as unknown as string), /class="cgs-icon"/);
    });
  });

  it('no-ops cleanly when document.body is missing', () => {
    const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    try {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: {
          body: null,
          getElementById: () => null,
          createElement: () => {
            throw new Error('should not allocate when body is null');
          },
        },
      });
      assert.doesNotThrow(() => mountIconSprite());
      assert.ok(iconSvg('settings').includes('#cgs-settings'));
    } finally {
      if (origDoc) Object.defineProperty(globalThis, 'document', origDoc);
      else delete (globalThis as { document?: unknown }).document;
    }
  });
});

describe('WelcomeCard hardening', () => {
  it('handles non-Element event targets, unknown data-action, Escape flags, and idempotent destroy/dismiss', async () => {
    await withDom(({ window, document }) => {
      localStorage.clear();
      const calls: string[] = [];
      const prevObj = store.get().activeObject;
      const otherObj = CATALOG_OBJECTS.find((o) => o.id !== prevObj.id)!;
      const card = new WelcomeCard({
        onOpenGalaxy: () => calls.push('open-galaxy'),
        onLoadFile: () => calls.push('load-file'),
        onTryExample: () => calls.push('try-example'),
      });
      document.body.appendChild(card.el);
      const retainedEl = card.el;

      // Dispatching click with a Text node target or unknown action must not throw or dismiss.
      const textNode = document.createTextNode('label');
      card.el.appendChild(textNode);
      assert.doesNotThrow(() => {
        textNode.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event);
      });
      const unknownBtn = document.createElement('button');
      unknownBtn.dataset.action = 'unknown-action';
      card.el.appendChild(unknownBtn);
      unknownBtn.click();
      assert.equal(card.el.isConnected, true);
      assert.equal(localStorage.getItem(WELCOME_KEY), null);

      // Composing or already-prevented Escape must not dismiss.
      const composingEsc = new window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      card.el.dispatchEvent(composingEsc as unknown as Event);
      assert.equal(card.el.isConnected, true);

      const preventedEsc = new window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      preventedEsc.preventDefault();
      card.el.dispatchEvent(preventedEsc as unknown as Event);
      assert.equal(card.el.isConnected, true);

      // Valid action fires callback once; double click & post-destroy interactions are inert.
      const openBtn = card.el.querySelector<HTMLButtonElement>('[data-action="open-galaxy"]')!;
      openBtn.click();
      openBtn.click();
      card.destroy();
      card.destroy();
      localStorage.clear();
      card.dismiss();
      assert.equal(localStorage.getItem(WELCOME_KEY), null, 'dismiss() after destroy() must be a no-op');
      assert.equal(retainedEl.isConnected, false);
      assert.deepEqual(calls, ['open-galaxy']);

      // Store update after destroy must not throw or re-dismiss.
      store.selectObject(otherObj);
      store.selectObject(prevObj);
      assert.equal(localStorage.getItem(WELCOME_KEY), null);
    });
  });

  it('prevents default and stops propagation on active Escape keypress', async () => {
    await withDom(({ window, document }) => {
      localStorage.clear();
      const card = new WelcomeCard({
        onOpenGalaxy: () => {},
        onLoadFile: () => {},
        onTryExample: () => {},
      });
      document.body.appendChild(card.el);
      let parentSawEsc = false;
      const onParent = () => {
        parentSawEsc = true;
      };
      document.body.addEventListener('keydown', onParent);
      try {
        const esc = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        card.el.querySelector<HTMLButtonElement>('.welcome-action')!.dispatchEvent(esc as unknown as Event);
        assert.equal(esc.defaultPrevented, true);
        assert.equal(parentSawEsc, false);
        assert.equal(card.el.isConnected, false);
        assert.equal(localStorage.getItem(WELCOME_KEY), 'dismissed');
      } finally {
        document.body.removeEventListener('keydown', onParent);
      }
    });
  });
});

describe('explorerHudModel defensive bounds & prototype guards', () => {
  it('guards resolveLayerLegend and buildLayerLegendReadout against prototype keys and bad inputs', () => {
    const view = {
      mode: 'integral',
      legend: { species: 'nH', mode: 'integral', cmap: 'viridis', lo: 18, hi: 21, isLog: true, units: 'cm^-2' },
      explorerLegends: {
        density: { species: 'nH', mode: 'integral', cmap: 'viridis', lo: 18, hi: 21, isLog: true, units: 'cm^-2' },
      },
    };
    assert.equal(resolveLayerLegend('toString' as never, view), null);
    assert.equal(resolveLayerLegend('__proto__' as never, view), null);
    assert.equal(resolveLayerLegend('constructor' as never, view), null);
    assert.equal(resolveLayerLegend('density', null), null);

    assert.equal(
      buildLayerLegendReadout('density', {
        mode: 'integral',
        legend: { species: 'nH', mode: 'integral', cmap: '   ', lo: 18, hi: 21, isLog: true, units: 'cm^-2' },
      }).hasData,
      false,
    );
    assert.equal(
      buildLayerLegendReadout('density', {
        mode: 'integral',
        legend: { species: 'nH', mode: 'integral', cmap: 'viridis', lo: Number.NaN, hi: 21, isLog: true, units: 'cm^-2' },
      }).hasData,
      false,
    );
    assert.equal(
      buildLayerLegendReadout('density', {
        mode: 'integral',
        legend: {
          species: 'nH',
          mode: 'integral',
          cmap: 'viridis',
          lo: 18,
          hi: 21,
          isLog: true,
          units: null as unknown as string,
          words: ['low', 123] as unknown as [string, string],
        },
      }).hasData,
      true,
    );
  });

  it('clamps non-finite counts and percentages in buildActivityChipReadout', () => {
    const hiddenNaN = buildActivityChipReadout({
      isOpen: false,
      totalActiveCount: Number.NaN,
      archiveDownloads: [],
      agentTasks: [],
    });
    assert.equal(hiddenNaN.visible, false);
    assert.equal(hiddenNaN.busy, false);

    const hiddenInf = buildActivityChipReadout({
      isOpen: false,
      totalActiveCount: Number.POSITIVE_INFINITY,
      archiveDownloads: [],
      agentTasks: [],
    });
    assert.equal(hiddenInf.visible, false);

    const clamped = buildActivityChipReadout({
      isOpen: false,
      totalActiveCount: 1.9,
      archiveDownloads: [
        {
          jobId: 'j1',
          filename: 'snap.h5',
          sim: '  ',
          snapshot: 99,
          zTag: null,
          status: 'downloading',
          bytesDownloaded: 150,
          totalBytes: 100,
          progressPct: 145,
          cacheHit: false,
          error: null,
          updatedAtMs: 0,
        },
      ],
      agentTasks: [],
    });
    assert.equal(clamped.visible, true);
    assert.equal(clamped.progressPct, 100);
    assert.equal(clamped.label, 'Archive (100%)');

    const badTask = buildActivityChipReadout({
      isOpen: false,
      totalActiveCount: 1,
      archiveDownloads: [],
      agentTasks: [
        {
          id: 't1',
          title: '   ',
          status: 'running',
          progress: Number.NaN,
          skillId: null,
          automationId: null,
          summary: '',
          updatedAtMs: 0,
        },
      ],
    });
    assert.equal(badTask.label, 'Task');
    assert.equal(badTask.progressPct, null);

    assert.equal(buildActivityChipReadout(null as unknown as ActivitySnapshot).visible, false);
  });

  it('bounds nextPickerOptionIndex and explorerEntryLayer safely for NaN/Inf/out-of-range inputs', () => {
    assert.equal(nextPickerOptionIndex(0, Number.NaN, 'End'), -1);
    assert.equal(nextPickerOptionIndex(0, Number.POSITIVE_INFINITY, 'ArrowDown'), -1);
    assert.equal(nextPickerOptionIndex(0, 0.5, 'Home'), -1);
    assert.equal(nextPickerOptionIndex(Number.NaN, 5, 'ArrowDown'), 0);
    assert.equal(nextPickerOptionIndex(Number.NaN, 5, 'ArrowUp'), 4);
    assert.equal(nextPickerOptionIndex(99, 5, 'ArrowUp'), 4);
    assert.equal(nextPickerOptionIndex(99, 5, 'ArrowDown'), 0);
    assert.equal(nextPickerOptionIndex(2.9, 5, 'ArrowDown'), 3);

    assert.equal(explorerEntryLayer('__proto__' as never, 'T', 'nH'), 'temperature');
    assert.equal(explorerEntryLayer('toString' as never, 'OVI', 'nH'), 'density');
  });

  it('handles malformed spectra, prototype ion prefixes, temperature overflow, and sync mount throws', async () => {
    const r = buildBeamReadout(
      makeCast({
        source: 'constructor' as never,
        spectra: [
          null as unknown as IonSpectrum,
          makeIon('toString_123', 19.0),
          makeIon('HI_1216', 14.5, ''),
          makeIon('OVI_1032', 15.2, 'O VI 1032'),
        ],
        losProfile: [
          null as unknown as LosProfileSample,
          { s_kpc: 0, log_nh: -2, log_t: 4.0, log_z: 0, v_los_kms: 0 },
          { s_kpc: 1, log_nh: -2, log_t: 400, log_z: 0, v_los_kms: 0 },
          { s_kpc: 2, log_nh: -2, log_t: Number.POSITIVE_INFINITY, log_z: 0, v_los_kms: 0 },
        ],
      }),
      -3,
    );
    assert.deepEqual(r.chips, []);
    assert.equal(r.sourceLabel, '');
    assert.equal(r.temperature, '10,000 K');

    const capped = buildBeamReadout(
      makeCast({
        spectra: [makeIon('HI_1216', 14.5, ''), makeIon('OVI_1032', 15.2, 'O VI 1032')],
      }),
      2,
    );
    assert.equal(capped.chips[0].name, 'Oxygen');
    assert.equal(capped.chips[1].tooltip, 'HI_1216: log N = 14.50');

    let fallbacks = 0;
    const listeners: Array<(s: { uiMode: UiMode }, changed: Set<string>) => void> = [];
    wireExplorerEntry({
      subscribe: (fn) => listeners.push(fn),
      onEnter: () => {},
      mount: () => {
        throw new Error('sync boom');
      },
      fallback: () => {
        fallbacks += 1;
      },
    });
    listeners[0]({ uiMode: 'explorer' }, new Set(['uiMode']));
    assert.equal(fallbacks, 1);

    assert.equal(beamCardState(false, makeCast({ objectId: '' }), ''), 'pending');
    assert.equal(
      beamCardState(false, makeCast({ error: 'err', spectra: null as unknown as IonSpectrum[] }), 'obj-1'),
      'error',
    );
  });
});

describe('Viewport3D hardening (offline happy-dom, no GPU)', () => {
  it('sanitizeViewportCameraState rejects overflow/empty fov strings and clamps finite values', () => {
    assert.equal(
      sanitizeViewportCameraState({
        position: [1e308, 0, 0],
        target: [-1e308, 0, 0],
        up: [0, 1, 0],
        fov: 30,
        projection: 'persp',
      }),
      null,
    );
    const nullFov = sanitizeViewportCameraState({
      position: [0, 0, 10],
      target: [0, 0, 0],
      up: [0, 1, 0],
      fov: null,
      projection: 'persp',
    });
    assert.equal(nullFov?.fov, 22);
    const emptyFov = sanitizeViewportCameraState({
      position: [0, 0, 10],
      target: [0, 0, 0],
      up: [0, 1, 0],
      fov: '   ',
      projection: 'ortho',
      orthoZoom: 500,
    });
    assert.equal(emptyFov?.fov, 22);
    assert.equal(emptyFov?.projection, 'ortho');
    assert.equal(emptyFov?.orthoZoom, 200);
  });

  it('guards NaN LOD progress, NaN/Inf telemetry, NaN flyTo durationMs, Escape on brightness popover, and idempotent dispose', async () => {
    await withDom(async ({ window, document }) => {
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;
      let rafCalls = 0;
      globalThis.requestAnimationFrame = () => {
        rafCalls += 1;
        return rafCalls;
      };
      globalThis.cancelAnimationFrame = () => {};

      const prevSettings = settingsStore.get();
      const vp = new Viewport3D();
      document.body.appendChild(vp.el);

      try {
        const iframe = vp.el.querySelector<HTMLIFrameElement>('iframe')!;
        dispatchTrusted(window, iframe, {
          type: 'cgs-unified3d-ready',
          webgl2: true,
          hasVolumeData: true,
        });

        // NaN LOD progress must clamp to 0 (bar width 8%), never NaN%.
        dispatchTrusted(window, iframe, {
          type: 'cgs:lod-stage',
          stage: 'streaming_128',
          label: 'Streaming',
          tooltip: 'Loading',
          progress: Number.NaN,
          settled: false,
        });
        const barFill = vp.el.querySelector<HTMLElement>('.cgs-lod-hud-bar > i');
        assert.ok(barFill);
        assert.equal(barFill.style.width, '8%');

        // NaN/Inf telemetry must normalize to finite >= 0 numbers.
        const telemetrySeen: Array<{ fps: number; frameMs: number; renderer: string }> = [];
        const offTelemetry = vp.onTelemetry((d) => telemetrySeen.push(d));
        dispatchTrusted(window, iframe, {
          type: 'cgs:telemetry',
          fps: Number.NaN,
          frameMs: Number.POSITIVE_INFINITY,
          renderer: 'TestGL',
        });
        offTelemetry();
        assert.equal(telemetrySeen.length, 1);
        assert.equal(telemetrySeen[0].fps, 0);
        assert.equal(telemetrySeen[0].frameMs, 0);

        // NaN/Inf flyTo durationMs must not loop forever; falls back to finite duration.
        const targetPose: ViewportCameraState = {
          position: [0, 0, 12],
          target: [0, 0, 0],
          up: [0, 1, 0],
          fov: 25,
          projection: 'persp',
        };
        dispatchTrusted(window, iframe, {
          type: 'cgs:camera-pose-changed',
          pose: { position: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 25, projection: 'persp' },
        });
        vp.flyToCameraPose(targetPose, { durationMs: Number.NaN });
        assert.equal(rafCalls, 1);
        vp.cancelCameraFlyTo();

        // Escape on viewport root closes open brightness popover and returns focus to toggle button.
        const brightBtn = vp.el.querySelector<HTMLButtonElement>('[data-brightness-toggle]')!;
        const brightPop = vp.el.querySelector<HTMLElement>('[data-brightness-popover]')!;
        brightBtn.click();
        assert.equal(brightPop.hidden, false);
        assert.equal(brightBtn.getAttribute('aria-expanded'), 'true');
        brightBtn.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(brightPop.hidden, true);
        assert.equal(brightBtn.getAttribute('aria-expanded'), 'false');
        assert.equal(document.activeElement, brightBtn);

        // NaN/Inf timeoutMs on waitForReady / captureFrameDataUrl / invalid selectRoi / setLocalResolution do not throw.
        assert.doesNotThrow(() => vp.selectRoi(Number.NaN, 0, 0.5, 0.5));
        assert.doesNotThrow(() => vp.setLocalResolution(64 as 128));
        const customRayHits: string[] = [];
        vp.onCustomRay((ray) => customRayHits.push(ray.id));
        vp.setEmptyState('no-data');
        assert.ok(vp.el.querySelector('[data-slot="v3d-empty-state"]'));

        // Idempotent dispose clears emptyStateEl, customRayListeners, and makes post-dispose calls inert.
        vp.dispose();
        vp.dispose();
        assert.equal(vp.el.querySelector('[data-slot="v3d-empty-state"]'), null);
        assert.equal(vp.getEmptyState(), null);
        assert.equal(await vp.waitForReady(Number.NaN), false);
        assert.equal(await vp.captureFrameDataUrl(Number.NaN), null);
        assert.equal(await vp.ensureRenderStudioPanel(true), null);
        dispatchTrusted(window, iframe, {
          type: 'cgs:custom-ray',
          id: 'after-dispose',
          p0: [0, 0, 0],
          p1: [1, 1, 1],
        });
        assert.deepEqual(customRayHits, []);
        vp.setPaneVisible(true);
        vp.setTelemetrySubscribed(true, 'late');
      } finally {
        vp.dispose();
        settingsStore.update({
          viewportExposure: prevSettings.viewportExposure,
          uiBrightness: prevSettings.uiBrightness,
        });
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
      }
    });
  });

  it('ignores ROI events with non-finite coordinates and sanitizes Infinity fallback values', async () => {
    await withDom(async ({ window, document }) => {
      const vp = new Viewport3D();
      document.body.appendChild(vp.el);
      const seen: Array<Record<string, unknown>> = [];
      const off = vp.onRoiSelected((r) => seen.push(r as unknown as Record<string, unknown>));
      try {
        const iframe = vp.el.querySelector<HTMLIFrameElement>('iframe')!;
        dispatchTrusted(window, iframe, {
          type: 'cgs:roi-selected',
          nx0: Number.POSITIVE_INFINITY,
          ny0: 0,
          nx1: 0.5,
          ny1: 0.5,
        });
        assert.equal(seen.length, 0);

        dispatchTrusted(window, iframe, {
          type: 'cgs:roi-selected',
          x0: Number.POSITIVE_INFINITY,
          y0: Number.NaN,
          x1: 12,
          y1: 24,
          nx0: -0.2,
          ny0: -0.1,
          nx1: 0.2,
          ny1: 0.3,
          depthBounds: [Number.POSITIVE_INFINITY, Number.NaN],
          fov: null,
        });
        assert.equal(seen.length, 1);
        assert.equal(seen[0].x0, 0);
        assert.equal(seen[0].y0, 0);
        assert.deepEqual(seen[0].depthBounds, [0, 1]);
        assert.equal(seen[0].fov, undefined);
      } finally {
        off();
        vp.dispose();
      }
    });
  });
});
