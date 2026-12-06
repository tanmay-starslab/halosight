import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { EMISSION_LINE_MAP } from '../../data/catalog';
import { createLazyModal, type ModalHandle } from '../lazyModal';
import {
  bindTauriEventSafe,
  disposeTauriListenerBag,
  findButtonByDataset,
  hasModalRelevantMutation,
  isCgmShortcutWorkspace,
  isTrustedViewportKeydownMessage,
  sanitizeLayersImport,
  sanitizeProjectBundleRay,
  sanitizeSessionRenderState,
  sanitizeSpectraControlsImport,
  sanitizeTransferImport,
  shouldAllowKeyInToolkitPopout,
  type MutationRecordLike,
  type TauriListenerBag,
} from '../mainLifecycleGuards';
import { ModalManager } from '../../state/modalManager';

const mainSrc = readFileSync(resolve(process.cwd(), 'src', 'main.ts'), 'utf8');
const modalFocusTrapSrc = readFileSync(resolve(process.cwd(), 'src', 'lib', 'modalFocusTrap.ts'), 'utf8');

describe('main.ts security, shortcuts, deep-link, modal & lifecycle hardening', () => {
  it('Finding 1: strictly verifies mounted iframe source and exact origin for cgs:keydown postMessage', () => {
    const iframeWin = { name: 'viewport-iframe' } as unknown as Window;
    const otherWin = { name: 'attacker-iframe' } as unknown as Window;

    // Valid same-origin message from mounted iframe
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'https://halosight.example', source: iframeWin },
        iframeWin,
        'https://halosight.example',
      ),
      true,
    );

    // Rejects when no iframe is mounted (WebGL2 mode / before mount)
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'https://halosight.example', source: iframeWin },
        null,
        'https://halosight.example',
      ),
      false,
    );

    // Rejects null source even if iframe exists
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'https://halosight.example', source: null },
        iframeWin,
        'https://halosight.example',
      ),
      false,
    );

    // Rejects different source window
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'https://halosight.example', source: otherWin },
        iframeWin,
        'https://halosight.example',
      ),
      false,
    );

    // Rejects sandboxed iframe origin === 'null' when host has a real origin
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'null', source: iframeWin },
        iframeWin,
        'https://halosight.example',
      ),
      false,
    );

    // Rejects empty or cross-origin messages
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: '', source: iframeWin },
        iframeWin,
        'https://halosight.example',
      ),
      false,
    );
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'https://evil.example', source: iframeWin },
        iframeWin,
        'https://halosight.example',
      ),
      false,
    );

    // Allows exact source match when host itself is file:// (origin === 'null')
    assert.equal(
      isTrustedViewportKeydownMessage({ origin: 'null', source: iframeWin }, iframeWin, 'null'),
      true,
    );

    // Tauri desktop mode: host is tauri://localhost or http://tauri.localhost while iframe is served from API_BASE (http://127.0.0.1:8790)
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'http://127.0.0.1:8790', source: iframeWin },
        iframeWin,
        'tauri://localhost',
        'http://127.0.0.1:8790/portals/unified3d/index.html?load_id=1',
        'http://127.0.0.1:8790',
      ),
      true,
    );
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'http://127.0.0.1:8790', source: iframeWin },
        iframeWin,
        'http://tauri.localhost',
        'http://127.0.0.1:8790/portals/unified3d/index.html?load_id=1',
        'http://127.0.0.1:8790',
      ),
      true,
    );
    // Rejects wrong origin or sandboxed 'null' even in Tauri desktop mode
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'https://evil.example', source: iframeWin },
        iframeWin,
        'tauri://localhost',
        'http://127.0.0.1:8790/portals/unified3d/index.html?load_id=1',
        'http://127.0.0.1:8790',
      ),
      false,
    );
    assert.equal(
      isTrustedViewportKeydownMessage(
        { origin: 'null', source: iframeWin },
        iframeWin,
        'tauri://localhost',
        'http://127.0.0.1:8790/portals/unified3d/index.html?load_id=1',
        'http://127.0.0.1:8790',
      ),
      false,
    );

    assert.match(
      mainSrc,
      /isTrustedViewportKeydownMessage\s*\(\s*ev,\s*iframe\?\.contentWindow,\s*window\.location\.origin,\s*iframe\?\.src,\s*API_BASE,?\s*\)/,
    );
  });

  it('Finding 2: store-driven lazy modals report open & clear store flags while unloaded, and store.subscribe gates noteOpened on changed keys', async () => {
    const manager = new ModalManager();
    const mountRoot = {
      isConnected: true,
      appendChild: (child: { isConnected: boolean }) => {
        child.isConnected = true;
        return child;
      },
    } as unknown as HTMLElement;

    let storeFlag = false;
    let resolveLoad!: () => void;
    let closeCalls = 0;

    class StoreDrivenStub implements ModalHandle {
      readonly el = {
        isConnected: false,
        classList: { contains: () => storeFlag },
      } as unknown as HTMLElement;
      open(): void {
        storeFlag = true;
      }
      close(): void {
        closeCalls += 1;
        storeFlag = false;
      }
      isOpen(): boolean {
        return storeFlag;
      }
    }

    const lazy = createLazyModal(
      'hdf5',
      async () => {
        await new Promise<void>((r) => {
          resolveLoad = r;
        });
        return { StoreDrivenStub };
      },
      (m) => new m.StoreDrivenStub(),
      {
        modalManager: manager,
        mountRoot,
        isOpen: () => storeFlag,
        isOpenWhenUnloaded: () => storeFlag,
        onCloseWhenUnloaded: () => {
          storeFlag = false;
        },
      },
    );

    // Simulate external store.patch({ hdf5ModalOpen: true }) before chunk has loaded
    storeFlag = true;
    manager.noteOpened('hdf5', { closeOthers: true });
    assert.equal(lazy.isLoaded(), false);
    assert.equal(lazy.isOpen(), true);

    // Pressing Escape while unloaded must dismiss and clear the store flag
    assert.equal(manager.dismissTopOnEscape(), true);
    assert.equal(storeFlag, false);
    assert.equal(lazy.isOpen(), false);
    assert.equal(closeCalls, 0);

    // Now test opening via lazy.open() and cancelling mid-load
    const openPromise = lazy.open();
    assert.equal(lazy.isOpen(), true);
    lazy.close();
    assert.equal(lazy.isOpen(), false);
    resolveLoad();
    await openPromise;
    assert.equal(storeFlag, false);

    // Verify main.ts gates store.subscribe modal sync on changed keys and catches ensureLoaded() rejections
    assert.match(mainSrc, /const storeModalChanged\s*=\s*changed\.has\('paletteOpen'\)/);
    assert.match(mainSrc, /changed\.has\('hdf5ModalOpen'\)\s*&&\s*state\.hdf5ModalOpen/);
    assert.match(mainSrc, /hdf5Modal\.ensureLoaded\(\)\.catch\(/);
    assert.match(mainSrc, /helpModal\.ensureLoaded\(\)\.catch\(/);
    assert.match(mainSrc, /isOpenWhenUnloaded:\s*\(\)\s*=>\s*store\.get\(\)\.hdf5ModalOpen/);
    assert.match(mainSrc, /isOpenWhenUnloaded:\s*\(\)\s*=>\s*store\.get\(\)\.helpModalOpen/);
  });

  it('Finding 3: bindTauriEventSafe cleans up async listeners resolved after dispose and swallows rejections', async () => {
    const bag: TauriListenerBag = { disposed: false, unlisteners: [] };
    let unsubCalled = 0;
    let resolveListen!: (fn: () => void) => void;

    const asyncListen = (_event: string, _handler: (ev: { payload?: unknown }) => void) =>
      new Promise<() => void>((res) => {
        resolveListen = res;
      });
    const rejectingListen = (_event: string, _handler: (ev: { payload?: unknown }) => void) =>
      Promise.reject(new Error('tauri bridge unavailable'));

    bindTauriEventSafe(asyncListen, 'tauri://drag-drop', () => {}, bag);
    bindTauriEventSafe(rejectingListen, 'tauri://drag-enter', () => {}, bag);

    // Dispose BEFORE asyncListen resolves (the disposal race)
    disposeTauriListenerBag(bag);
    assert.equal(bag.disposed, true);
    assert.equal(bag.unlisteners.length, 0);

    // Now resolve the promise — unsub must be invoked immediately instead of leaking
    resolveListen(() => {
      unsubCalled += 1;
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(unsubCalled, 1);
    assert.equal(bag.unlisteners.length, 0);

    // Verify main.ts wires bindTauriEventSafe, disposeTauriListenerBag, and catches ensureHdf5Modal()
    assert.match(mainSrc, /bindTauriEventSafe\(tauriListen,\s*eventName,\s*handler,\s*tauriBag\)/);
    assert.match(mainSrc, /disposeTauriListenerBag\(tauriBag\)/);
    assert.match(mainSrc, /bindTauriEventSafe\(\s*tauriListen,\s*'cgs-menu-action'/);
    assert.match(mainSrc, /ensureHdf5Modal\(\)[\s\S]*?\.catch\(\(err\)\s*=>\s*\{\s*store\.patch\(\{\s*hdf5ModalOpen:\s*false\s*\}\)/);
  });

  it('Finding 4: findButtonByDataset matches safely without CSS selector injection or DOMException', () => {
    const btns = [
      { dataset: { analysisMode: 'radial-phase' }, clicked: false },
      { dataset: { analysisMode: 'los' }, clicked: false },
      { dataset: { danger: '1' }, clicked: false },
    ] as unknown as HTMLButtonElement[];

    let receivedSelector = '';
    const fakeContainer = {
      querySelectorAll<T extends Element>(sel: string): NodeListOf<T> {
        receivedSelector = sel;
        return btns as unknown as NodeListOf<T>;
      },
    };

    // Crafted payload attempting attribute selector breakout must not match any button or alter selector
    const malicious = '"], button[data-danger="1';
    assert.equal(findButtonByDataset(fakeContainer, '[data-analysis-mode]', 'analysisMode', malicious), null);
    assert.equal(receivedSelector, '[data-analysis-mode]');

    // Valid value matches exact button
    assert.equal(findButtonByDataset(fakeContainer, '[data-analysis-mode]', 'analysisMode', 'los'), btns[1]);

    // Ensure main.ts no longer interpolates raw.mode or raw.phaseColor into querySelector
    assert.doesNotMatch(mainSrc, /\[data-analysis-mode="\$\{raw\.mode\}"\]/);
    assert.doesNotMatch(mainSrc, /\[data-phase-color="\$\{raw\.phaseColor\}"\]/);
  });

  it('Finding 5: session and project-bundle sanitizers reject NaN/invalid enums and preserve render state', () => {
    const sc = sanitizeSpectraControlsImport({
      rUV: Number.NaN,
      rEUV: 9999999,
      rXray: -50,
      snr: Infinity,
      velWindow: 'not-a-number',
      uvLsf: 'evil_lsf',
      bandFilter: 'GAMMA',
      showIntrinsic: 'yes',
      showNoise: true,
    });
    assert.equal('rUV' in sc, false);
    assert.equal(sc.rEUV, 150000);
    assert.equal(sc.rXray, 300);
    assert.equal('snr' in sc, false);
    assert.equal('velWindow' in sc, false);
    assert.equal('uvLsf' in sc, false);
    assert.equal('bandFilter' in sc, false);
    assert.equal('showIntrinsic' in sc, false);
    assert.equal(sc.showNoise, true);

    const layers = sanitizeLayersImport({
      gas: false,
      stars: 'true',
      starMix: Number.NaN,
      starMu0: 30,
      dustLaw: 'invalid-law',
      dustOpacity: 0.75,
    });
    assert.equal(layers.gas, false);
    assert.equal('stars' in layers, false);
    assert.equal('starMix' in layers, false);
    assert.equal(layers.starMu0, 28);
    assert.equal('dustLaw' in layers, false);
    assert.equal(layers.dustOpacity, 0.75);
    // the live ranges (Render Studio preset dust 1.75, mu0 slider down to 14) survive a session round trip
    const live = sanitizeLayersImport({ dustOpacity: 1.75, starMu0: 15 });
    assert.equal(live.dustOpacity, 1.75);
    assert.equal(live.starMu0, 15);
    assert.equal(sanitizeLayersImport({ dustOpacity: 9 }).dustOpacity, 2);

    const transfer = sanitizeTransferImport({
      preset: 'bogus',
      densityGain: Number.NaN,
      floor: 0.25,
      gamma: 5.0,
      colormap: 'rainbow-invalid',
      slicePos: -10,
      sliceEnabled: true,
    });
    assert.equal('preset' in transfer, false);
    assert.equal('densityGain' in transfer, false);
    assert.equal(transfer.floor, 0.25);
    assert.equal(transfer.gamma, 2.5);
    assert.equal('colormap' in transfer, false);
    assert.equal(transfer.slicePos, -0.5);
    assert.equal(transfer.sliceEnabled, true);

    const validRender = sanitizeSessionRenderState(
      { activeField: 'CIV', renderMode: 'emission', activeEmissionLine: 'Ha_6563' },
      EMISSION_LINE_MAP,
    );
    assert.deepEqual(validRender, {
      activeField: 'CIV',
      renderMode: 'emission',
      activeEmissionLine: 'Ha_6563',
    });

    const invalidRender = sanitizeSessionRenderState(
      { activeField: 'BOGUS', renderMode: 'raytrace', activeEmissionLine: 'NOPE_9999' },
      EMISSION_LINE_MAP,
    );
    assert.deepEqual(invalidRender, {});

    const badBundleRay = sanitizeProjectBundleRay(
      {
        sightline: { enabled: 'yes', impact_kpc: Number.NaN, angle_deg: Infinity },
        viewport: { elevation_deg: Number.NaN },
      },
      150,
    );
    assert.equal(badBundleRay.sightlineEnabled, undefined);
    assert.deepEqual(badBundleRay.rayPatch, {});

    const goodBundleRay = sanitizeProjectBundleRay(
      {
        sightline: { enabled: true, impact_kpc: 75, angle_deg: -30 },
        viewport: { elevation_deg: 20 },
      },
      150,
    );
    assert.equal(goodBundleRay.sightlineEnabled, true);
    assert.equal(goodBundleRay.rayPatch.impactB, 0.5);
    assert.equal(goodBundleRay.rayPatch.azimuthDeg, 330);
    assert.equal(goodBundleRay.rayPatch.inclinationDeg, 70);
  });

  it('Finding 6: global shortcuts are gated during Toolkit Popout and non-CGM workspaces', () => {
    assert.equal(shouldAllowKeyInToolkitPopout('Escape'), true);
    assert.equal(shouldAllowKeyInToolkitPopout(' '), false);
    assert.equal(shouldAllowKeyInToolkitPopout('k'), false);
    assert.equal(shouldAllowKeyInToolkitPopout('r'), false);

    assert.equal(isCgmShortcutWorkspace('cgm'), true);
    assert.equal(isCgmShortcutWorkspace('spectra'), true);
    assert.equal(isCgmShortcutWorkspace('fits'), false);
    assert.equal(isCgmShortcutWorkspace('studio'), false);

    assert.match(mainSrc, /if\s*\(document\.documentElement\.dataset\.toolkit\)/);
    assert.match(mainSrc, /const isCgmWorkspace\s*=\s*isCgmShortcutWorkspace\(workspaceRouter\.getActive\(\)\)/);
  });

  it('Finding 7: openIonZoomFromHub uses setActiveRightTab(spectra.el, "spectra") instead of non-existent data-tab="spectra"', () => {
    assert.doesNotMatch(mainSrc, /\.pane-tab\[data-tab="spectra"\]/);
    assert.match(mainSrc, /openIonZoomFromHub[\s\S]*?setActiveRightTab\(spectra\.el,\s*'spectra'\)/);
  });

  it('Finding 8: hasModalRelevantMutation ignores non-modal DOM churn and main.ts coalesces syncOpenModals via rAF', () => {
    const MODAL_WATCH_SELECTOR =
      '.modal-backdrop, .vo-backdrop, .ion-zoom-backdrop, .palette-backdrop, [role="dialog"]';

    const makeEl = (matchesModal: boolean, hasModalDescendant = false, connected = true) =>
      ({
        nodeType: 1,
        isConnected: connected,
        matches: (sel: string) => sel === MODAL_WATCH_SELECTOR && matchesModal,
        querySelector: (sel: string) =>
          sel === MODAL_WATCH_SELECTOR && hasModalDescendant ? ({} as Element) : null,
        contains: () => false,
      }) as unknown as HTMLElement;

    const tooltipEl = makeEl(false, false);
    const modalEl = makeEl(true, false);
    const wrapperWithModal = makeEl(false, true);

    const irrelevantRecords: MutationRecordLike[] = [
      { type: 'attributes', target: tooltipEl, addedNodes: [], removedNodes: [] },
      { type: 'childList', target: tooltipEl, addedNodes: [tooltipEl], removedNodes: [] },
    ];
    assert.equal(hasModalRelevantMutation(irrelevantRecords, MODAL_WATCH_SELECTOR, []), false);

    // Attribute toggle on modal backdrop IS relevant
    assert.equal(
      hasModalRelevantMutation(
        [{ type: 'attributes', target: modalEl, addedNodes: [], removedNodes: [] }],
        MODAL_WATCH_SELECTOR,
        [],
      ),
      true,
    );

    // Adding a subtree containing a modal IS relevant
    assert.equal(
      hasModalRelevantMutation(
        [{ type: 'childList', target: tooltipEl, addedNodes: [wrapperWithModal], removedNodes: [] }],
        MODAL_WATCH_SELECTOR,
        [],
      ),
      true,
    );

    // Disconnecting a tracked modal backdrop IS relevant
    const disconnectedModal = makeEl(true, false, false);
    assert.equal(
      hasModalRelevantMutation([], MODAL_WATCH_SELECTOR, [disconnectedModal]),
      true,
    );

    // Verify main.ts delegates document modal focus trap and modalFocusTrap coalesces via rAF and skips non-Tab/Escape keydown reflows
    assert.match(mainSrc, /installModalFocusTrap[\s\S]*?installDocumentModalFocusTrap\s*\(/);
    assert.match(modalFocusTrapSrc, /const scheduleSyncOpenModals\s*=/);
    assert.match(modalFocusTrapSrc, /if\s*\(e\.key !== 'Tab' && e\.key !== 'Escape'\)\s*return;/);
    assert.match(modalFocusTrapSrc, /if\s*\(stack\.length === 0 && !hasAnyPotentialOpenModal\(\)\)\s*return;/);
    assert.match(modalFocusTrapSrc, /hasModalRelevantMutation\s*\(/);
  });
});
