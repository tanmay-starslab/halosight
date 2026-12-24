import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExplorerHud, type ExplorerHudActions } from '../components/ExplorerHud';
import {
  dispatchSpectraCast,
  SPECTRA_CAST_EVENT,
  type SpectraCastDetail,
} from '../components/explorerHudModel';
import { publishView3dRules, VIEW3D_RULES_EVENT } from '../lib/controlGate';
import { disconnectSwipePillIndicator, syncSwipePillIndicator } from '../lib/swipePill';
import { activityStore } from '../state/activityStore';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import type { Window as HappyWindow } from 'happy-dom';
import type { IonSpectrum } from '../types';

function makeActions(overrides: Partial<ExplorerHudActions> = {}): ExplorerHudActions {
  return {
    onCameraPreset: () => {},
    onExplorerLayer: () => {},
    onShootBeam: () => {},
    onInspectInResearch: () => {},
    onSwitchToResearch: () => {},
    ...overrides,
  };
}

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

function makeCast(over: Partial<SpectraCastDetail>): SpectraCastDetail {
  return {
    objectId: 'cgm-488530',
    source: 'rust-local',
    spectra: [],
    losProfile: null,
    hostedImpactKpc: null,
    error: null,
    ...over,
  };
}

function keyEv(
  win: HappyWindow,
  key: string,
  opts?: { bubbles?: boolean; cancelable?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean },
): Event & { defaultPrevented: boolean } {
  return new win.KeyboardEvent('keydown', {
    key,
    bubbles: opts?.bubbles ?? true,
    cancelable: opts?.cancelable ?? true,
    altKey: opts?.altKey ?? false,
    ctrlKey: opts?.ctrlKey ?? false,
    metaKey: opts?.metaKey ?? false,
  }) as unknown as Event & { defaultPrevented: boolean };
}

function mockEmptyFetch(): typeof fetch {
  return (async () => ({ ok: true, status: 200, json: async () => ({}) }) as unknown as Response) as typeof fetch;
}

function saveStoreSnapshot() {
  const st = store.get();
  return {
    uiMode: st.uiMode,
    activeField: st.activeField,
    activeObject: st.activeObject,
    autoOrbit: st.autoOrbit,
    ray: { ...st.ray },
    layers: { ...st.layers },
  };
}

function restoreStoreSnapshot(snap: ReturnType<typeof saveStoreSnapshot>) {
  store.patch({
    uiMode: snap.uiMode,
    activeField: snap.activeField,
    activeObject: snap.activeObject,
    autoOrbit: snap.autoOrbit,
    ray: snap.ray,
    layers: snap.layers,
  });
}

describe('R6 Track 7 PR A — ExplorerHud keyboard, mode-switch, stale-cast & cleanup (happy-dom)', () => {
  it('supports picker ArrowDown/ArrowUp/Home/End navigation, Escape consumption, modal yield, focusout & outside click', async () => {
    await withDom(async ({ window, document }) => {
      const snap = saveStoreSnapshot();
      const origFetch = globalThis.fetch;
      globalThis.fetch = mockEmptyFetch();
      store.patch({ uiMode: 'explorer' });
      const hud = new ExplorerHud(makeActions());
      document.body.appendChild(hud.el);

      try {
        const trigger = hud.el.querySelector<HTMLButtonElement>('[data-slot="picker-trigger"]')!;
        const popover = hud.el.querySelector<HTMLElement>('[data-slot="picker-popover"]')!;
        const options = Array.from(hud.el.querySelectorAll<HTMLButtonElement>('[data-exp-stop]'));
        assert.ok(options.length >= 4);

        // ArrowDown on closed trigger opens picker and focuses selected (or first) option.
        trigger.focus();
        trigger.dispatchEvent(keyEv(window, 'ArrowDown'));
        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        assert.equal(popover.hidden, false);
        assert.ok(options.includes(document.activeElement as HTMLButtonElement));

        // End jumps to last option, ArrowDown wraps to first, ArrowUp wraps to last, Home jumps to first.
        (document.activeElement as HTMLElement).dispatchEvent(keyEv(window, 'End'));
        assert.equal(document.activeElement, options[options.length - 1]);

        options[options.length - 1].dispatchEvent(keyEv(window, 'ArrowDown'));
        assert.equal(document.activeElement, options[0]);

        options[0].dispatchEvent(keyEv(window, 'ArrowUp'));
        assert.equal(document.activeElement, options[options.length - 1]);

        options[options.length - 1].dispatchEvent(keyEv(window, 'Home'));
        assert.equal(document.activeElement, options[0]);

        // Escape inside pickerWrapEl stops propagation, consumes event, closes picker, and returns focus.
        const escInside = keyEv(window, 'Escape');
        let windowEscSawIt = false;
        const winEscProbe = () => {
          windowEscSawIt = true;
        };
        window.addEventListener('keydown', winEscProbe);
        options[0].dispatchEvent(escInside);
        window.removeEventListener('keydown', winEscProbe);
        assert.equal(escInside.defaultPrevented, true);
        assert.equal(windowEscSawIt, false);
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(popover.hidden, true);
        assert.equal(document.activeElement, trigger);

        // ArrowUp on closed trigger opens picker directly on last option.
        trigger.dispatchEvent(keyEv(window, 'ArrowUp'));
        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        assert.equal(document.activeElement, options[options.length - 1]);

        // Visible modal dialog causes Escape inside picker to yield (not close picker or consume event).
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        document.body.appendChild(dialog);
        const modalEsc = keyEv(window, 'Escape');
        options[options.length - 1].dispatchEvent(modalEsc);
        assert.equal(modalEsc.defaultPrevented, false);
        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        dialog.remove();

        // Focus moving outside pickerWrapEl closes picker; moving inside keeps it open.
        options[0].dispatchEvent(
          new window.FocusEvent('focusout', {
            bubbles: true,
            relatedTarget: options[1] as unknown as EventTarget,
          } as unknown as ConstructorParameters<typeof window.FocusEvent>[1]) as unknown as Event,
        );
        assert.equal(trigger.getAttribute('aria-expanded'), 'true');

        const outsideBtn = document.createElement('button');
        document.body.appendChild(outsideBtn);
        options[0].dispatchEvent(
          new window.FocusEvent('focusout', {
            bubbles: true,
            relatedTarget: outsideBtn as unknown as EventTarget,
          } as unknown as ConstructorParameters<typeof window.FocusEvent>[1]) as unknown as Event,
        );
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(popover.hidden, true);

        // Window Escape closes picker when open and no modal is present.
        trigger.click();
        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        const winEsc = keyEv(window, 'Escape');
        window.dispatchEvent(winEsc as unknown as Parameters<typeof window.dispatchEvent>[0]);
        assert.equal(winEsc.defaultPrevented, true);
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(document.activeElement, trigger);

        // Outside click closes picker.
        trigger.click();
        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        outsideBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event);
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        outsideBtn.remove();
      } finally {
        hud.destroy();
        restoreStoreSnapshot(snap);
        globalThis.fetch = origFetch;
      }
    });
  });

  it('supports camera toolbar ArrowLeft/ArrowRight/Home/End navigation while skipping gated buttons', async () => {
    await withDom(async ({ window, document }) => {
      const snap = saveStoreSnapshot();
      const origFetch = globalThis.fetch;
      globalThis.fetch = mockEmptyFetch();
      store.patch({ uiMode: 'explorer' });
      const hud = new ExplorerHud(makeActions());
      document.body.appendChild(hud.el);

      try {
        const faceOn = hud.el.querySelector<HTMLButtonElement>('[data-exp-cam="face-on"]')!;
        const edgeOn = hud.el.querySelector<HTMLButtonElement>('[data-exp-cam="edge-on"]')!;
        const orbitBtn = hud.el.querySelector<HTMLButtonElement>('[data-slot="orbit-btn"]')!;

        // All enabled initially: ArrowRight steps face-on -> edge-on; End jumps to orbitBtn; ArrowRight wraps to face-on.
        faceOn.focus();
        faceOn.dispatchEvent(keyEv(window, 'ArrowRight'));
        assert.equal(document.activeElement, edgeOn);

        edgeOn.dispatchEvent(keyEv(window, 'End'));
        assert.equal(document.activeElement, orbitBtn);

        orbitBtn.dispatchEvent(keyEv(window, 'ArrowRight'));
        assert.equal(document.activeElement, faceOn);

        faceOn.dispatchEvent(keyEv(window, 'ArrowLeft'));
        assert.equal(document.activeElement, orbitBtn);

        // Modified shortcuts (Alt/Ctrl/Meta) are not swallowed by the camera row handler.
        const altRight = keyEv(window, 'ArrowRight', { altKey: true });
        orbitBtn.dispatchEvent(altRight);
        assert.equal(altRight.defaultPrevented, false);
        assert.equal(document.activeElement, orbitBtn);

        // Gate all halo camera presets: only orbitBtn stays enabled and reachable.
        publishView3dRules({
          rules: { halo: 'Halo view unavailable' },
          view: {},
        });
        assert.equal(faceOn.disabled, true);
        assert.equal(orbitBtn.disabled, false);

        orbitBtn.dispatchEvent(keyEv(window, 'Home'));
        assert.equal(document.activeElement, orbitBtn);

        publishView3dRules({
          rules: { halo: null },
          view: {},
        });
        assert.equal(faceOn.disabled, false);
      } finally {
        // Clear gating so global latestView3dRules does not pollute subsequent tests.
        publishView3dRules({
          rules: { halo: null },
          view: {},
        });
        hud.destroy();
        restoreStoreSnapshot(snap);
        globalThis.fetch = origFetch;
      }
    });
  });

  it('closes open picker and stops intercepting Escape when leaving Explorer mode, and syncs entry layer on re-entry', async () => {
    await withDom(async ({ window, document }) => {
      const snap = saveStoreSnapshot();
      const origFetch = globalThis.fetch;
      globalThis.fetch = mockEmptyFetch();

      const appliedLayers: string[] = [];
      store.patch({ uiMode: 'research', activeField: 'nH' });
      const hud = new ExplorerHud(
        makeActions({
          onExplorerLayer: (layer) => appliedLayers.push(layer),
        }),
      );
      document.body.appendChild(hud.el);

      try {
        // Outside Explorer mode, selectLayer updates the pill without calling onExplorerLayer yet.
        hud.selectLayer('velocity');
        assert.deepEqual(appliedLayers, []);
        assert.equal(store.get().activeField, 'nH', 'velocity must not overwrite activeField');

        // Enter Explorer mode with activeField unchanged: keeps the velocity pick and applies it.
        store.patch({ uiMode: 'explorer' });
        assert.deepEqual(appliedLayers, ['velocity']);

        // Open picker, then leave Explorer mode: picker closes and Escape is NOT consumed in Research mode.
        const trigger = hud.el.querySelector<HTMLButtonElement>('[data-slot="picker-trigger"]')!;
        const popover = hud.el.querySelector<HTMLElement>('[data-slot="picker-popover"]')!;
        trigger.click();
        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        assert.equal(popover.hidden, false);

        store.patch({ uiMode: 'research' });
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(popover.hidden, true);

        const researchEsc = keyEv(window, 'Escape');
        window.dispatchEvent(researchEsc as unknown as Parameters<typeof window.dispatchEvent>[0]);
        assert.equal(researchEsc.defaultPrevented, false);

        // Changing activeField in Research mode causes next Explorer entry to re-derive the layer.
        store.patch({ activeField: 'T' });
        store.patch({ uiMode: 'explorer' });
        assert.deepEqual(appliedLayers, ['velocity', 'temperature']);
      } finally {
        hud.destroy();
        restoreStoreSnapshot(snap);
        globalThis.fetch = origFetch;
      }
    });
  });

  it('fires every beam along another real sightline, and the store holds exactly that one', async () => {
    await withDom(async ({ document }) => {
      const snap = saveStoreSnapshot();
      const origFetch = globalThis.fetch;
      const entries = [20, 60, 110, 150, 40].flatMap((b, i) =>
        [38, 112, 215, 304, 165].map((az) => ({ id: `s${i}-${az}`, b_kpc: b, azimuth_deg: az, inclination_deg: 64 })),
      );
      globalThis.fetch = (async () => new Response(JSON.stringify({ entries }), { status: 200 })) as typeof fetch;
      store.patch({
        uiMode: 'explorer',
        activeObject: { ...snap.activeObject, id: 'cgm-beams', baseUrl: 'https://example.test/beams/', nRays: entries.length },
      });
      const hud = new ExplorerHud(
        makeActions({ onShootBeam: () => fired.push([store.getSelectedSightlineId(), store.get().ray.impactB]) }),
      );
      const fired: Array<[string | null, number]> = [];
      document.body.appendChild(hud.el);
      try {
        for (let i = 0; i < 4; i++) {
          hud.shootStarlightBeam();
          for (let t = 0; t < 50 && fired.length <= i; t++) await new Promise((r) => setTimeout(r, 1));
        }
        assert.equal(fired.length, 4);
        assert.equal(new Set(fired.map(([sid]) => sid)).size, 4, JSON.stringify(fired));
        const halfBoxKpc = store.get().activeObject.boxSize * 0.5;
        for (const [sid, impactB] of fired) {
          const entry = entries.find((e) => e.id === sid)!;
          assert.ok(Math.abs(impactB * halfBoxKpc - entry.b_kpc) < 1e-6, 'Save / Share reads the b of the line that was cast');
        }
      } finally {
        hud.destroy();
        globalThis.fetch = origFetch;
        store.selectSightline(null);
        restoreStoreSnapshot(snap);
      }
    });
  });

  it('shows no colour scale before the picture has changed, nor for starlight', async () => {
    await withDom(async ({ window, document }) => {
      const snap = saveStoreSnapshot();
      const origFetch = globalThis.fetch;
      globalThis.fetch = mockEmptyFetch();
      store.patch({ uiMode: 'explorer' });
      const hud = new ExplorerHud(makeActions());
      document.body.appendChild(hud.el);
      const legend = (species: string) => ({ species, mode: 'integral', cmap: 'viridis', lo: 1, hi: 2, isLog: true, units: 'cm^-2' });
      const report = (drawn: string) =>
        window.dispatchEvent(
          new window.CustomEvent('cgs:view3d-rules', {
            detail: { rules: {}, view: { mode: 'integral', legend: legend(drawn), explorerLegends: { temperature: legend('T') } } },
          }) as never,
        );
      const slot = (name: string) => hud.el.querySelector<HTMLElement>(`[data-slot="${name}"]`)!;
      try {
        report('nH');
        hud.selectLayer('temperature');
        assert.equal(slot('legend-low').textContent, 'Loading');
        assert.equal(slot('legend-high').textContent, '');
        report('T');
        assert.equal(slot('legend-low').textContent, '1.0');
        assert.equal(slot('legend-high').textContent, '2.0');
        hud.selectLayer('starlight');
        assert.equal(slot('legend-strip').style.visibility, 'hidden');
        hud.selectLayer('temperature');
        assert.equal(slot('legend-strip').style.visibility, '');
      } finally {
        hud.destroy();
        globalThis.fetch = origFetch;
        restoreStoreSnapshot(snap);
      }
    });
  });

  it('keeps story card aria-label and focus consistent across tour/beam open-close and ignores stale casts', async () => {
    await withDom(async ({ document }) => {
      const snap = saveStoreSnapshot();
      const origFetch = globalThis.fetch;
      globalThis.fetch = mockEmptyFetch();
      const objA = snap.activeObject;
      const objB = { ...objA, id: 'r6-other-obj', name: 'Other Halo' };
      store.patch({ uiMode: 'explorer', activeObject: objA });

      const hud = new ExplorerHud(makeActions());
      document.body.appendChild(hud.el);

      try {
        const collapseBtn = hud.el.querySelector<HTMLButtonElement>('[data-slot="story-collapse"]')!;
        const startTourBtn = hud.el.querySelector<HTMLButtonElement>('[data-action="start-tour"]')!;
        const skipTourBtn = hud.el.querySelector<HTMLButtonElement>('[data-action="skip-tour"]')!;
        const tourNextBtn = hud.el.querySelector<HTMLButtonElement>('[data-slot="tour-next"]')!;

        // Collapse card -> aria-label switches to Expand guide card.
        collapseBtn.click();
        assert.equal(collapseBtn.getAttribute('aria-expanded'), 'false');
        assert.equal(collapseBtn.getAttribute('aria-label'), 'Expand guide card');

        // Clicking startTour auto-expands, resets aria-label, and moves focus onto tourNextBtn.
        startTourBtn.focus();
        hud.startTour();
        assert.equal(collapseBtn.getAttribute('aria-expanded'), 'true');
        assert.equal(collapseBtn.getAttribute('aria-label'), 'Collapse guide card');
        assert.equal(document.activeElement, tourNextBtn);

        // Stopping tour from inside tour panel returns focus to start-tour button.
        skipTourBtn.focus();
        skipTourBtn.click();
        assert.equal(document.activeElement, startTourBtn);

        // Fire beam on objA, switch to objB, then settle stale cast for objA: card must stay pending!
        const beamBtn = hud.el.querySelector<HTMLButtonElement>('[data-exp-beam-btn]')!;
        const beamSummary = hud.el.querySelector<HTMLElement>('[data-slot="beam-summary"]')!;
        const beamCloseBtn = hud.el.querySelector<HTMLButtonElement>('[data-action="close-beam"]')!;
        hud.shootStarlightBeam();
        assert.match(beamSummary.textContent ?? '', /Casting the beam/);

        store.patch({ activeObject: objB });
        dispatchSpectraCast(makeCast({ objectId: objA.id, spectra: [makeIon('HI_1216', 14.5, 'H I 1216')] }));
        assert.match(beamSummary.textContent ?? '', /Casting the beam/);

        // Settle cast for objB -> card populates with objB's element.
        dispatchSpectraCast(makeCast({ objectId: objB.id, spectra: [makeIon('OVI_1032', 14.8, 'O VI 1032')] }));
        assert.match(beamSummary.textContent ?? '', /Other Halo/);
        assert.match(hud.el.querySelector('[data-slot="beam-elements"]')?.textContent ?? '', /Oxygen/);

        // Late stale cast for objA arriving AFTER objB settled must NOT clobber objB readout.
        dispatchSpectraCast(makeCast({ objectId: objA.id, spectra: [makeIon('HI_1216', 15.9, 'H I 1216')] }));
        assert.match(beamSummary.textContent ?? '', /Other Halo/);
        assert.match(hud.el.querySelector('[data-slot="beam-elements"]')?.textContent ?? '', /Oxygen/);

        // Closing beam card while close button has focus returns focus to Shoot Starlight Beam button.
        beamCloseBtn.focus();
        beamCloseBtn.click();
        assert.equal(document.activeElement, beamBtn);
      } finally {
        hud.destroy();
        restoreStoreSnapshot(snap);
        globalThis.fetch = origFetch;
      }
    });
  });

  it('detaches window/element listeners, clears activity polling timer, and is idempotent/inert after destroy()', async () => {
    await withDom(async ({ window, document }) => {
      const snap = saveStoreSnapshot();
      const origFetch = globalThis.fetch;
      let pollJobs = true;
      globalThis.fetch = (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (pollJobs && u.includes('/api/tng/spectra/archive/status')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              jobs: [{ job_id: 'j1', filename: 'f.h5', sim: 'TNG50', status: 'downloading', bytes_downloaded: 10, total_bytes: 100 }],
            }),
          } as unknown as Response;
        }
        return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
      }) as typeof fetch;

      let camCalls = 0;
      let layerCalls = 0;
      let beamCalls = 0;
      let winAdded = 0;
      let winRemoved = 0;
      const w = window as unknown as Record<string, (...args: unknown[]) => unknown>;
      const origAdd = w.addEventListener.bind(window);
      const origRemove = w.removeEventListener.bind(window);
      const trackedTypes = new Set(['click', 'keydown', SPECTRA_CAST_EVENT, VIEW3D_RULES_EVENT]);
      w.addEventListener = (type: unknown, fn: unknown, opts?: unknown) => {
        if (typeof type === 'string' && trackedTypes.has(type)) winAdded += 1;
        return origAdd(type, fn, opts);
      };
      w.removeEventListener = (type: unknown, fn: unknown, opts?: unknown) => {
        if (typeof type === 'string' && trackedTypes.has(type)) winRemoved += 1;
        return origRemove(type, fn, opts);
      };

      const clearSpy = { cleared: 0, created: 0 };
      const origSetInterval = w.setInterval.bind(window);
      const origClearInterval = w.clearInterval.bind(window);
      w.setInterval = (...args: unknown[]) => {
        clearSpy.created += 1;
        return origSetInterval(...args);
      };
      w.clearInterval = (id: unknown) => {
        clearSpy.cleared += 1;
        return origClearInterval(id);
      };

      store.patch({ uiMode: 'explorer' });
      const hud = new ExplorerHud(
        makeActions({
          onCameraPreset: () => {
            camCalls += 1;
          },
          onExplorerLayer: () => {
            layerCalls += 1;
          },
          onShootBeam: () => {
            beamCalls += 1;
          },
        }),
      );
      document.body.appendChild(hud.el);
      const retainedEl = hud.el;

      try {
        assert.equal(winAdded, 4);
        assert.equal(winRemoved, 0);

        // Wait for constructor's pollNow() to settle with 1 active archive job.
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(activityStore.get().totalActiveCount, 1);
        assert.equal(clearSpy.created, 1);
        assert.equal(clearSpy.cleared, 0);

        store.patch({ uiMode: 'research' });
        assert.equal(clearSpy.cleared, 1, 'leaving Explorer mode must clear activityPollTimer');

        store.patch({ uiMode: 'explorer' });
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(clearSpy.created, 2);

        const layerCallsBeforeDestroy = layerCalls;
        hud.destroy();
        // Idempotent second destroy.
        hud.destroy();
        assert.equal(winRemoved, 4);
        assert.equal(retainedEl.isConnected, false);
        assert.equal(clearSpy.cleared, 2, 'destroy() must clear activityPollTimer');

        // Retained DOM buttons and imperative calls are inert after destroy.
        retainedEl.querySelector<HTMLButtonElement>('[data-exp-cam="face-on"]')?.click();
        retainedEl.querySelector<HTMLButtonElement>('[data-exp-layer="metals"]')?.click();
        retainedEl.querySelector<HTMLButtonElement>('[data-exp-beam-btn]')?.click();
        hud.selectLayer('temperature');
        hud.startTour();
        hud.shootStarlightBeam();
        assert.equal(camCalls, 0);
        assert.equal(layerCalls, layerCallsBeforeDestroy);
        assert.equal(beamCalls, 0);
        assert.equal(clearSpy.cleared, clearSpy.created);

        pollJobs = false;
        await activityStore.pollNow();
        assert.equal(activityStore.get().totalActiveCount, 0);
      } finally {
        // Reset activityStore snapshot so subsequent tests see 0 active jobs even on assertion failure.
        pollJobs = false;
        await activityStore.pollNow();
        w.addEventListener = origAdd;
        w.removeEventListener = origRemove;
        w.setInterval = origSetInterval;
        w.clearInterval = origClearInterval;
        restoreStoreSnapshot(snap);
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('R6 Track 7 PR A — swipePill ResizeObserver positioning & guards (happy-dom)', () => {
  // Note: swipePill.ts is strictly a ResizeObserver-backed active indicator helper with no drag or pointer capture state.
  it('positions and reuses a single indicator, hides on invalid/non-finite bounds, and guards stale ResizeObserver callbacks', async () => {
    await withDom(async ({ document }) => {
      const observers: Array<{ cb: () => void; observed: Element[]; disconnected: number }> = [];
      const OrigRO = globalThis.ResizeObserver;
      globalThis.ResizeObserver = class MockRO {
        entry: { cb: () => void; observed: Element[]; disconnected: number };
        constructor(cb: () => void) {
          this.entry = { cb, observed: [], disconnected: 0 };
          observers.push(this.entry);
        }
        observe(el: Element): void {
          this.entry.observed.push(el);
        }
        unobserve(): void {}
        disconnect(): void {
          this.entry.disconnected += 1;
        }
      } as unknown as typeof ResizeObserver;

      const setMetrics = (el: HTMLElement, left: number, top: number, width: number, height: number) => {
        Object.defineProperties(el, {
          offsetLeft: { configurable: true, get: () => left },
          offsetTop: { configurable: true, get: () => top },
          offsetWidth: { configurable: true, get: () => width },
          offsetHeight: { configurable: true, get: () => height },
        });
      };

      const container = document.createElement('div');
      const btnA = document.createElement('button');
      const btnB = document.createElement('button');
      container.append(btnA, btnB);
      document.body.appendChild(container);
      setMetrics(btnA, 4, 3, 60, 28);
      setMetrics(btnB, 68, 3, 72, 28);

      try {
        syncSwipePillIndicator(container, btnA);
        const indicator = container.querySelector<HTMLElement>(':scope > .cgs-swipe-pill-indicator')!;
        assert.ok(indicator);
        assert.equal(indicator.getAttribute('aria-hidden'), 'true');
        assert.equal(indicator.style.opacity, '1');
        assert.equal(indicator.style.width, '60px');
        assert.equal(indicator.style.height, '28px');
        assert.equal(indicator.style.transform, 'translate3d(4px, 3px, 0)');
        assert.equal(observers.length, 1);
        assert.deepEqual(observers[0].observed, [container]);

        // Re-sync reuses the indicator and the single ResizeObserver.
        syncSwipePillIndicator(container, btnB);
        assert.equal(container.querySelectorAll(':scope > .cgs-swipe-pill-indicator').length, 1);
        assert.equal(observers.length, 1);
        assert.equal(indicator.style.transform, 'translate3d(68px, 3px, 0)');

        // Resize callback repositions against latest activeEl (btnB).
        setMetrics(btnB, 80, 3, 90, 28);
        observers[0].cb();
        assert.equal(indicator.style.width, '90px');
        assert.equal(indicator.style.transform, 'translate3d(80px, 3px, 0)');

        // Non-finite metrics hide indicator instead of writing NaNpx/undefinedpx.
        setMetrics(btnB, Number.NaN, 3, 90, 28);
        syncSwipePillIndicator(container, btnB);
        assert.equal(indicator.style.opacity, '0');
        assert.equal(String(indicator.style.getPropertyValue('transform')).includes('NaN'), false);

        // Passing the indicator itself or null hides it.
        syncSwipePillIndicator(container, indicator);
        assert.equal(indicator.style.opacity, '0');
        syncSwipePillIndicator(container, null);
        assert.equal(indicator.style.opacity, '0');

        // Stale observer firing after disconnect + re-sync disconnects itself without touching active state.
        setMetrics(btnB, 80, 3, 90, 28);
        disconnectSwipePillIndicator(container);
        assert.equal(observers[0].disconnected, 1);
        syncSwipePillIndicator(container, btnA);
        assert.equal(observers.length, 2);
        observers[0].cb();
        assert.equal(observers[0].disconnected, 2);
        assert.equal(indicator.style.transform, 'translate3d(4px, 3px, 0)');

        // Disconnecting container detaches observer; second call is idempotent.
        disconnectSwipePillIndicator(container);
        disconnectSwipePillIndicator(container);
        disconnectSwipePillIndicator(null);
        assert.equal(observers[1].disconnected, 1);

        // Auto-disconnect on detached container notification.
        syncSwipePillIndicator(container, btnA);
        assert.equal(observers.length, 3);
        container.remove();
        observers[2].cb();
        assert.equal(observers[2].disconnected, 1);

        // Synchronous ResizeObserver.observe() callback does not trip the stale-observer guard.
        disconnectSwipePillIndicator(container);
        document.body.appendChild(container);
        let syncCbDisconnected = false;
        globalThis.ResizeObserver = class SyncMockRO {
          cb: () => void;
          constructor(cb: () => void) {
            this.cb = cb;
          }
          observe(): void {
            this.cb();
          }
          unobserve(): void {}
          disconnect(): void {
            syncCbDisconnected = true;
          }
        } as unknown as typeof ResizeObserver;
        syncSwipePillIndicator(container, btnB);
        assert.equal(syncCbDisconnected, false);
        assert.equal(indicator.style.transform, 'translate3d(80px, 3px, 0)');
      } finally {
        disconnectSwipePillIndicator(container);
        globalThis.ResizeObserver = OrigRO;
      }
    });
  });
});
