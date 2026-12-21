import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { withDom } from '../../test/domHarness';
import { mountWindowDndOverlay } from '../dndOverlay';
import {
  MAX_DROPPED_FITS_BYTES,
  MAX_DROPPED_TEXT_BYTES,
  basenameOfPath,
  checkDroppedFileSize,
  classifyDroppedFile,
  decompressGzipBuffer,
  getMaxDroppedBytesForCategory,
  pickPrimaryDroppedFile,
  planMultiFileDrop,
} from '../fileDropRouter';
import {
  createWindowDndController,
  isModalDropzoneTarget,
  shouldResetOverlayOnDragLeave,
  type GlobalDropRouteHandlers,
} from '../windowDndController';

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function makeDragEvent(
  _win: Window,
  type: string,
  opts: {
    target?: EventTarget | null;
    relatedTarget?: EventTarget | null;
    clientX?: number;
    clientY?: number;
    files?: File[];
    types?: string[];
  } = {},
): DragEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as DragEvent & {
    clientX: number;
    clientY: number;
    relatedTarget: EventTarget | null;
    dataTransfer: DataTransfer;
  };
  const files = opts.files ?? [];
  const types = opts.types ?? (files.length > 0 ? ['Files'] : ['Files']);
  Object.defineProperty(ev, 'relatedTarget', { value: opts.relatedTarget ?? null, configurable: true });
  Object.defineProperty(ev, 'clientX', { value: opts.clientX ?? 0, configurable: true });
  Object.defineProperty(ev, 'clientY', { value: opts.clientY ?? 0, configurable: true });
  Object.defineProperty(ev, 'dataTransfer', {
    value: {
      types,
      files,
      items: [],
      dropEffect: 'none',
      getData: () => '',
    },
    configurable: true,
  });
  if (opts.target) {
    Object.defineProperty(ev, 'target', { value: opts.target, configurable: true });
  }
  return ev;
}

function makeFakeFile(name: string, size: number, type = ''): File {
  return {
    name,
    size,
    type,
    arrayBuffer: async () => new ArrayBuffer(0),
    text: async () => '',
  } as unknown as File;
}

function createControllerHarness(root: HTMLElement) {
  const calls = {
    activated: [] as string[],
    fits: [] as string[],
    ds9: [] as string[],
    spectra: [] as string[],
    importer: [] as string[],
    hdf5Modal: [] as Array<{ filename: string; err?: string }>,
    toasts: [] as Array<{ title: string; sub?: string }>,
  };

  const handlers: GlobalDropRouteHandlers = {
    onActivateWorkspace: (ws) => calls.activated.push(ws),
    onRouteFitsFile: async (file) => {
      calls.fits.push(file.name);
      return true;
    },
    onRouteDs9RegionFile: async (file) => {
      calls.ds9.push(file.name);
      return true;
    },
    onRouteSpectrumTableFile: async (file) => {
      calls.spectra.push(file.name);
    },
    onRouteUniversalImporterFile: (file) => {
      calls.importer.push(file.name);
    },
    onRouteNativeFitsPath: () => {},
    onRouteNativeUniversalImporterPath: () => {},
    onLoadParsedSpectrumTable: () => {},
    onLoadNativeDs9RegionText: async () => true,
  };

  const controller = createWindowDndController({
    root,
    showToast: (title, sub) => calls.toasts.push({ title, sub }),
    handlers,
    loadNativeSimulationPath: async () => {},
    openHdf5ModalPrefilled: (filename, err) => calls.hdf5Modal.push({ filename, err }),
    readNativeTextFile: async (p) => ({ filename: basenameOfPath(p), content: '' }),
    mountOverlay: async (mountRoot) => mountWindowDndOverlay(mountRoot),
    getWindowBounds: () => ({ innerWidth: 1280, innerHeight: 800 }),
  });

  return { controller, calls };
}

describe('dndOverlay HappyDOM mounting and UI invariant checks', () => {
  it('mounts idempotently with accessible region attributes and clean UI copy', async () => {
    await withDom(({ document }) => {
      const root = document.createElement('div');
      document.body.appendChild(root);

      const first = mountWindowDndOverlay(root);
      const second = mountWindowDndOverlay(root);

      assert.equal(first, second, 'mountWindowDndOverlay must reuse existing overlay node');
      assert.equal(root.querySelectorAll('[data-slot="window-dnd-overlay"]').length, 1);
      assert.equal(first.getAttribute('role'), 'region');
      assert.equal(first.getAttribute('aria-hidden'), 'true');
      assert.equal(first.classList.contains('visible'), false);
      assert.equal(first.querySelector('[title]'), null, 'no native title attributes allowed');
      assert.doesNotMatch(first.textContent ?? '', /[\u00b7\u2022|]/, 'no middle dots or pipe separators');
    });
  });

  it('rejects null or non-element roots and mounts via root.ownerDocument', async () => {
    assert.throws(
      () => mountWindowDndOverlay(null as unknown as HTMLElement),
      TypeError,
    );
    assert.throws(
      () => mountWindowDndOverlay({} as unknown as HTMLElement),
      TypeError,
    );

    await withDom(({ document }) => {
      const root = document.createElement('div');
      let createdInOwner = false;
      const fakeDoc = {
        createElement: (tag: string) => {
          createdInOwner = true;
          return document.createElement(tag);
        },
      };
      Object.defineProperty(root, 'ownerDocument', { value: fakeDoc, configurable: true });
      const overlay = mountWindowDndOverlay(root);
      assert.equal(createdInOwner, true);
      assert.equal(overlay.dataset.slot, 'window-dnd-overlay');
    });
  });
});

describe('windowDndController stuck-overlay hardening in HappyDOM', () => {
  it('recovers cleanly when child dragleave exits root with inflated dragDepth or leaves the mounted overlay', async () => {
    await withDom(async ({ document, window }) => {
      const root = document.createElement('div');
      const childA = document.createElement('div');
      const childB = document.createElement('span');
      childA.appendChild(childB);
      root.appendChild(childA);
      document.body.appendChild(root);

      const { controller } = createControllerHarness(root);
      try {
        // Enter childA -> childB -> dragDepth = 2
        controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: childA }));
        await tick(10);
        const overlay = root.querySelector<HTMLElement>('[data-slot="window-dnd-overlay"]')!;
        assert.ok(overlay);
        assert.equal(controller.isVisible(), true);
        assert.equal(overlay.classList.contains('visible'), true);
        assert.equal(overlay.getAttribute('aria-hidden'), 'false');
        assert.equal(root.classList.contains('cgs-dnd-active'), true);

        controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: childB }));
        assert.equal(controller.getDragDepth(), 2);

        // Child-to-child leave inside root decrements depth without resetting overlay
        controller.onDragLeave(
          makeDragEvent(window as unknown as Window, 'dragleave', {
            target: childA,
            relatedTarget: childB,
          }),
        );
        assert.equal(controller.getDragDepth(), 1);
        assert.equal(controller.isVisible(), true);

        // Simulate inflated depth (e.g. enter on overlay) then leaving root to document.body
        controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: overlay }));
        assert.equal(controller.getDragDepth(), 2);
        controller.onDragLeave(
          makeDragEvent(window as unknown as Window, 'dragleave', {
            target: childB,
            relatedTarget: document.body,
          }),
        );
        assert.equal(controller.isVisible(), false, 'leaving root to body must reset even when depth > 1');
        assert.equal(controller.getDragDepth(), 0);
        assert.equal(overlay.classList.contains('visible'), false);
        assert.equal(overlay.getAttribute('aria-hidden'), 'true');
        assert.equal(root.classList.contains('cgs-dnd-active'), false);

        // Leaving directly from visible overlay with relatedTarget: null inside viewport resets
        // (covers OS Escape cancel when cursor coordinates remain inside viewport)
        controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: root }));
        assert.equal(controller.isVisible(), true);
        controller.onDragLeave(
          makeDragEvent(window as unknown as Window, 'dragleave', {
            target: overlay,
            relatedTarget: null,
            clientX: 400,
            clientY: 300,
          }),
        );
        assert.equal(controller.isVisible(), false);
        assert.equal(overlay.classList.contains('visible'), false);
      } finally {
        controller.dispose();
      }
    });
  });

  it('clears overlay on drop, dragend, Escape keydown, and dispose, and resists async mount races', async () => {
    await withDom(async ({ document, window }) => {
      const root = document.createElement('div');
      document.body.appendChild(root);

      // 1. Escape & dragend & non-file drop clear overlay
      const { controller } = createControllerHarness(root);
      controller.onDragOver(makeDragEvent(window as unknown as Window, 'dragover', { target: root }));
      await tick(10);
      const overlay = root.querySelector<HTMLElement>('[data-slot="window-dnd-overlay"]')!;
      assert.equal(controller.isVisible(), true);
      assert.equal(controller.getDragDepth(), 1);

      const esc = new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      esc.preventDefault();
      controller.onKeyDown(esc as unknown as KeyboardEvent);
      assert.equal(controller.isVisible(), false);
      assert.equal(overlay.classList.contains('visible'), false);
      assert.equal(overlay.getAttribute('aria-hidden'), 'true');

      // dragend resets
      controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: root }));
      assert.equal(controller.isVisible(), true);
      controller.onDragEnd();
      assert.equal(controller.isVisible(), false);

      // empty/non-file drop resets
      controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: root }));
      await controller.onDrop(
        makeDragEvent(window as unknown as Window, 'drop', { target: root, types: ['text/plain'], files: [] }),
      );
      assert.equal(controller.isVisible(), false);

      // dispose removes overlay and ignores subsequent dragenter
      controller.dispose();
      assert.equal(root.querySelector('[data-slot="window-dnd-overlay"]'), null);
      controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: root }));
      assert.equal(controller.isVisible(), false);

      // 2. Async mount race: dispose before mount resolves removes element cleanly
      let resolveMount!: (el: HTMLElement) => void;
      const racingRoot = document.createElement('div');
      document.body.appendChild(racingRoot);
      const racingController = createWindowDndController({
        root: racingRoot,
        showToast: () => {},
        handlers: {
          onActivateWorkspace: () => {},
          onRouteFitsFile: async () => true,
          onRouteDs9RegionFile: async () => true,
          onRouteSpectrumTableFile: async () => {},
          onRouteUniversalImporterFile: () => {},
          onRouteNativeFitsPath: () => {},
          onRouteNativeUniversalImporterPath: () => {},
          onLoadParsedSpectrumTable: () => {},
          onLoadNativeDs9RegionText: async () => true,
        },
        loadNativeSimulationPath: async () => {},
        openHdf5ModalPrefilled: () => {},
        readNativeTextFile: async () => ({ filename: '', content: '' }),
        mountOverlay: () =>
          new Promise<HTMLElement>((res) => {
            resolveMount = res;
          }),
      });
      racingController.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: racingRoot }));
      racingController.dispose();
      const lateEl = mountWindowDndOverlay(racingRoot);
      resolveMount(lateEl);
      await tick(10);
      assert.equal(racingRoot.querySelector('[data-slot="window-dnd-overlay"]'), null);
    });
  });

  it('guards dragDepth underflow, non-finite inputs, cross-origin proxies, and post-dispose routing', async () => {
    // shouldResetOverlayOnDragLeave with NaN / Infinity / negative / fractional depth and undefined relatedTarget
    const insideEv = { relatedTarget: null, clientX: 200, clientY: 200 };
    const bounds = { innerWidth: 1280, innerHeight: 800 };
    assert.equal(shouldResetOverlayOnDragLeave(insideEv, Number.NaN, true, bounds), 'reset');
    assert.equal(shouldResetOverlayOnDragLeave(insideEv, Number.POSITIVE_INFINITY, true, bounds), 'reset');
    assert.equal(shouldResetOverlayOnDragLeave(insideEv, -3, true, bounds), 'reset');
    assert.equal(shouldResetOverlayOnDragLeave(insideEv, 0, true, bounds), 'reset');
    assert.equal(
      shouldResetOverlayOnDragLeave(
        { relatedTarget: undefined as unknown as EventTarget | null, clientX: 200, clientY: 200 },
        1,
        true,
        bounds,
      ),
      'keep-iframe',
    );
    assert.equal(
      shouldResetOverlayOnDragLeave(
        { relatedTarget: undefined as unknown as EventTarget | null, clientX: -10, clientY: 200 },
        2,
        true,
        bounds,
      ),
      'reset',
    );
    assert.equal(
      shouldResetOverlayOnDragLeave(
        { relatedTarget: {} as EventTarget, clientX: 200, clientY: 200 },
        Number.NaN,
        true,
        bounds,
      ),
      'reset',
    );
    assert.equal(
      shouldResetOverlayOnDragLeave(
        { relatedTarget: {} as EventTarget, clientX: 200, clientY: 200 },
        Number.POSITIVE_INFINITY,
        true,
        bounds,
      ),
      'reset',
    );
    assert.equal(
      shouldResetOverlayOnDragLeave(
        { relatedTarget: {} as EventTarget, clientX: 200, clientY: 200 },
        2.9,
        true,
        bounds,
      ),
      'decrement',
    );
    assert.equal(
      shouldResetOverlayOnDragLeave(
        { relatedTarget: {} as EventTarget, clientX: 200, clientY: 200 },
        1.2,
        true,
        bounds,
      ),
      'reset',
    );
    assert.equal(
      shouldResetOverlayOnDragLeave(null as unknown as DragEvent, 2, true, bounds),
      'reset',
    );

    // Cross-origin proxy target throwing on `in` checks
    const throwingProxy = new Proxy(
      {},
      {
        has() {
          throw new Error('Blocked a frame with origin');
        },
      },
    );
    assert.equal(isModalDropzoneTarget(throwingProxy as unknown as EventTarget), false);

    await withDom(async ({ document, window }) => {
      const root = document.createElement('div');
      document.body.appendChild(root);
      const { controller, calls } = createControllerHarness(root);

      // Null events and repeated dragleave never underflow dragDepth
      assert.doesNotThrow(() => controller.onDragEnter(null as unknown as DragEvent));
      assert.doesNotThrow(() => controller.onDragOver(null as unknown as DragEvent));
      assert.doesNotThrow(() => controller.onDragLeave(null as unknown as DragEvent));
      assert.doesNotThrow(() => controller.onDrop(null as unknown as DragEvent));
      assert.doesNotThrow(() => controller.onKeyDown(null as unknown as KeyboardEvent));
      controller.onDragLeave(makeDragEvent(window as unknown as Window, 'dragleave', { relatedTarget: root }));
      controller.onDragLeave(makeDragEvent(window as unknown as Window, 'dragleave', { relatedTarget: root }));
      assert.equal(controller.getDragDepth(), 0);
      assert.equal(controller.isVisible(), false);

      // Cross-origin relatedTarget does not throw during dragleave
      controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: root }));
      controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: root }));
      assert.equal(controller.getDragDepth(), 2);
      assert.doesNotThrow(() =>
        controller.onDragLeave(
          makeDragEvent(window as unknown as Window, 'dragleave', {
            relatedTarget: throwingProxy as unknown as EventTarget,
            clientX: 200,
            clientY: 200,
          }),
        ),
      );
      assert.equal(controller.getDragDepth(), 1);

      // resetOverlay clears stale DOM classes even if visible was already false
      controller.resetOverlay();
      await tick(10);
      const overlay = root.querySelector<HTMLElement>('[data-slot="window-dnd-overlay"]')!;
      root.classList.add('cgs-dnd-active');
      overlay.classList.add('visible');
      overlay.setAttribute('aria-hidden', 'false');
      controller.resetOverlay();
      assert.equal(root.classList.contains('cgs-dnd-active'), false);
      assert.equal(overlay.classList.contains('visible'), false);
      assert.equal(overlay.getAttribute('aria-hidden'), 'true');

      // handleNativePaths safely guards non-array / null entries
      await assert.doesNotReject(() => controller.handleNativePaths(null as unknown as string[]));
      await assert.doesNotReject(() => controller.handleNativePaths(['', '   ']));

      // Sparse/null entry inside DataTransfer.files does not throw or break valid companions
      await controller.onDrop(
        makeDragEvent(window as unknown as Window, 'drop', {
          target: root,
          files: [null as unknown as File, makeFakeFile('valid.fits', 1024)],
        }),
      );
      assert.deepEqual(calls.fits, ['valid.fits']);

      // Modal dropzone opening while visible clears both visible and dragDepth
      controller.onDragEnter(makeDragEvent(window as unknown as Window, 'dragenter', { target: root }));
      assert.equal(controller.getDragDepth(), 1);
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop open';
      const zone = document.createElement('div');
      zone.dataset.slot = 'dropzone';
      backdrop.appendChild(zone);
      root.appendChild(backdrop);
      controller.onDragOver(makeDragEvent(window as unknown as Window, 'dragover', { target: zone }));
      assert.equal(controller.isVisible(), false);
      assert.equal(controller.getDragDepth(), 0);
      controller.dispose();

      // Post-dispose async resolveNativePaths must not route or toast
      let releasePaths!: (p: string[] | null) => void;
      const postRoot = document.createElement('div');
      document.body.appendChild(postRoot);
      const postActivated: string[] = [];
      const postController = createWindowDndController({
        root: postRoot,
        showToast: () => postActivated.push('toast'),
        handlers: {
          onActivateWorkspace: (ws) => postActivated.push(ws),
          onRouteFitsFile: async () => true,
          onRouteDs9RegionFile: async () => true,
          onRouteSpectrumTableFile: async () => {},
          onRouteUniversalImporterFile: () => {},
          onRouteNativeFitsPath: () => {},
          onRouteNativeUniversalImporterPath: () => {},
          onLoadParsedSpectrumTable: () => {},
          onLoadNativeDs9RegionText: async () => true,
        },
        loadNativeSimulationPath: async () => {},
        openHdf5ModalPrefilled: () => {},
        readNativeTextFile: async () => ({ filename: '', content: '' }),
        resolveBrowserNativePaths: () =>
          new Promise<string[] | null>((res) => {
            releasePaths = res;
          }),
      });
      const pending = postController.onDrop(
        makeDragEvent(window as unknown as Window, 'drop', {
          target: postRoot,
          files: [makeFakeFile('late.fits', 1024)],
        }),
      );
      postController.dispose();
      releasePaths(['/tmp/late.fits']);
      await pending;
      assert.deepEqual(postActivated, []);
    });
  });
});

describe('fileDropRouter multi-file, unknown-extension, and large-file guard routing', () => {
  it('classifies unknown extensions, strips trailing slashes, and prioritizes FITS over companion REG', () => {
    assert.equal(basenameOfPath('/data/sims/output_00001/'), 'output_00001');
    assert.equal(classifyDroppedFile('/data/sims/output_00001/').category, 'hdf5');

    for (const bad of ['README', '.hidden', 'file.', 'archive.tar.gz', 'notes.pdf', 'binary.exe']) {
      const route = classifyDroppedFile(bad);
      assert.equal(route.category, 'unknown', bad);
      assert.equal(route.supported, false, bad);
    }

    const primary = pickPrimaryDroppedFile(['regions.reg', 'notes.pdf', 'galaxy.fits']);
    assert.equal(primary?.filename, 'galaxy.fits');
    assert.equal(primary?.category, 'fits');

    const plan = planMultiFileDrop(
      ['notes.pdf', 'regions.reg', 'snap_010.2.hdf5', 'snap_010.0.hdf5', 'galaxy.fits'],
      (n) => n,
    );
    assert.deepEqual(
      plan.routes.map((r) => r.name),
      ['galaxy.fits', 'snap_010.0.hdf5', 'regions.reg'],
    );
    assert.deepEqual(
      plan.unsupported.map((u) => u.name),
      ['notes.pdf'],
    );
    assert.equal(plan.collapsedShardGroups, 1);
  });

  it('notifies skipped unsupported files during mixed multi-file drops and pure unknown drops', async () => {
    await withDom(async ({ document, window }) => {
      const root = document.createElement('div');
      document.body.appendChild(root);
      const { controller, calls } = createControllerHarness(root);
      try {
        await controller.onDrop(
          makeDragEvent(window as unknown as Window, 'drop', {
            target: root,
            files: [makeFakeFile('notes.pdf', 512), makeFakeFile('galaxy.fits', 4096)],
          }),
        );
        assert.deepEqual(calls.fits, ['galaxy.fits']);
        assert.ok(
          calls.toasts.some((t) => /Skipped 1 unsupported file/i.test(t.title) && (t.sub ?? '').includes('notes.pdf')),
        );

        calls.toasts.length = 0;
        await controller.onDrop(
          makeDragEvent(window as unknown as Window, 'drop', {
            target: root,
            files: [makeFakeFile('unknown.xyz', 128), makeFakeFile('README', 64)],
          }),
        );
        assert.ok(
          calls.toasts.some(
            (t) =>
              t.title.includes('Drop a supported file') &&
              (t.sub ?? '').includes('unknown.xyz') &&
              (t.sub ?? '').includes('README'),
          ),
        );
      } finally {
        controller.dispose();
      }
    });
  });

  it('enforces large-file guard messaging per category without aborting valid companion files', async () => {
    assert.equal(getMaxDroppedBytesForCategory('fits'), MAX_DROPPED_FITS_BYTES);
    assert.equal(getMaxDroppedBytesForCategory('ds9-region'), MAX_DROPPED_TEXT_BYTES);
    assert.equal(getMaxDroppedBytesForCategory('spectrum-table'), MAX_DROPPED_TEXT_BYTES);
    assert.equal(getMaxDroppedBytesForCategory('universal-importer'), MAX_DROPPED_TEXT_BYTES);
    assert.equal(getMaxDroppedBytesForCategory('hdf5'), null);

    const bigFits = checkDroppedFileSize({ name: 'cube.fits', size: MAX_DROPPED_FITS_BYTES + 1024 });
    assert.equal(bigFits.allowed, false);
    assert.match(bigFits.title ?? '', /FITS file too large/);
    assert.match(bigFits.message ?? '', /128 MB/);

    const bigSpec = checkDroppedFileSize({ name: 'spec.csv', size: MAX_DROPPED_TEXT_BYTES + 1024 });
    assert.equal(bigSpec.allowed, false);
    assert.match(bigSpec.title ?? '', /Spectrum table too large/);
    assert.match(bigSpec.message ?? '', /32 MB/);

    await withDom(async ({ document, window }) => {
      const root = document.createElement('div');
      document.body.appendChild(root);
      const { controller, calls } = createControllerHarness(root);
      try {
        await controller.onDrop(
          makeDragEvent(window as unknown as Window, 'drop', {
            target: root,
            files: [
              makeFakeFile('huge_mosaic.fits', MAX_DROPPED_FITS_BYTES + 1),
              makeFakeFile('apertures.reg', 256),
            ],
          }),
        );
        assert.deepEqual(calls.fits, [], 'oversized FITS must not invoke quick 2D loader');
        assert.deepEqual(calls.ds9, ['apertures.reg'], 'valid companion file still routes');
        assert.ok(
          calls.toasts.some(
            (t) => t.title === 'FITS file too large for quick 2D loader' && /128 MB/.test(t.sub ?? ''),
          ),
        );
      } finally {
        controller.dispose();
      }
    });
  });

  it('rejects gzip-compressed payloads exceeding maxBytes cap in decompressGzipBuffer', async () => {
    if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') {
      return;
    }
    const raw = new Uint8Array(4096);
    raw.fill(65);
    const compressedStream = new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'));
    const compressedBuf = await new Response(compressedStream).arrayBuffer();
    const res = await decompressGzipBuffer(compressedBuf, 1024);
    assert.equal(res, null, 'gzip bomb exceeding maxBytes must return null');
  });
});
