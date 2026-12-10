import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readLocalTextFile } from '../../api/coreClient';
import {
  MAX_DROPPED_TEXT_BYTES,
  classifyDroppedFile,
  getFolderDropRejectionMessage,
  isBrowserDirectoryEntry,
  parseSpectrumTableText,
  planMultiFileDrop,
} from '../fileDropRouter';
import { MAX_UPLOAD_BYTES } from '../../components/UniversalImporterModal';
import {
  createWindowDndController,
  type GlobalDropRouteHandlers,
} from '../windowDndController';

interface ListenerRecord {
  capture: boolean;
  fn: (ev: StubEvent) => unknown;
}

class StubElement {
  readonly listeners = new Map<string, ListenerRecord[]>();
  readonly classes = new Set<string>();
  readonly attrs = new Map<string, string>();
  readonly children: StubElement[] = [];
  parentElement: StubElement | null = null;
  removed = false;

  constructor(
    readonly selectorMatches: string[] = [],
    readonly openModalHasDropzone = false,
  ) {}

  classList = {
    add: (...names: string[]) => names.forEach((n) => this.classes.add(n)),
    remove: (...names: string[]) => names.forEach((n) => this.classes.delete(n)),
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classes.has(name);
      if (next) this.classes.add(name);
      else this.classes.delete(name);
      return next;
    },
    contains: (name: string) => this.classes.has(name),
  };

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }

  remove(): void {
    this.removed = true;
  }

  appendChild(child: StubElement): StubElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  addEventListener(type: string, fn: (ev: StubEvent) => unknown, capture = false): void {
    const list = this.listeners.get(type) ?? [];
    list.push({ capture, fn });
    this.listeners.set(type, list);
  }

  closest(selector: string): StubElement | null {
    const parts = selector.split(',').map((s) => s.trim());
    let cur: StubElement | null = this;
    while (cur) {
      if (parts.some((p) => cur!.selectorMatches.includes(p))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector: string): StubElement | null {
    if (selector.includes('.modal-backdrop.open') && this.openModalHasDropzone) {
      return this;
    }
    return null;
  }
}

class StubEvent {
  defaultPrevented = false;
  propagationStopped = false;
  dataTransfer: unknown;
  target: EventTarget | null;
  relatedTarget: EventTarget | null;
  clientX: number;
  clientY: number;
  key?: string;

  constructor(init: {
    target?: EventTarget | null;
    relatedTarget?: EventTarget | null;
    clientX?: number;
    clientY?: number;
    dataTransfer?: unknown;
    key?: string;
  }) {
    this.target = init.target ?? null;
    this.relatedTarget = init.relatedTarget ?? null;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.dataTransfer = init.dataTransfer ?? null;
    this.key = init.key;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }
}

async function dispatchThroughWindowAndTarget(
  winCaptureHandler: (ev: DragEvent) => unknown,
  target: StubElement,
  type: string,
  event: StubEvent,
): Promise<void> {
  await winCaptureHandler(event as unknown as DragEvent);
  if (event.propagationStopped) return;
  const bubbleListeners = (target.listeners.get(type) ?? []).filter((l) => !l.capture);
  for (const listener of bubbleListeners) {
    await listener.fn(event);
    if (event.propagationStopped) break;
  }
}

function makeDeps(overrides: Partial<Parameters<typeof createWindowDndController>[0]> = {}) {
  const calls = {
    activated: [] as string[],
    fitsFiles: [] as string[],
    ds9Files: [] as string[],
    spectrumFiles: [] as string[],
    importerFiles: [] as string[],
    nativeFits: [] as string[],
    nativeSim: [] as string[],
    nativeImporter: [] as string[],
    loadedSpectra: [] as Array<{ filename: string; rows: number }>,
    loadedDs9Text: [] as Array<{ filename: string; text: string }>,
    prefilledHdf5: [] as Array<{ filename: string; error?: string }>,
    toasts: [] as Array<{ message: string; sub?: string }>,
    order: [] as string[],
  };

  const root = new StubElement();
  const overlayEl = new StubElement();

  const handlers: GlobalDropRouteHandlers = {
    onActivateWorkspace: (ws) => {
      calls.activated.push(ws);
    },
    onRouteFitsFile: async (file) => {
      calls.order.push(`fits:${file.name}`);
      calls.fitsFiles.push(file.name);
      return true;
    },
    onRouteDs9RegionFile: async (file) => {
      calls.order.push(`ds9:${file.name}`);
      calls.ds9Files.push(file.name);
      return true;
    },
    onRouteSpectrumTableFile: async (file) => {
      calls.spectrumFiles.push(file.name);
    },
    onRouteUniversalImporterFile: (file) => {
      calls.importerFiles.push(file.name);
    },
    onRouteNativeFitsPath: (fullPath) => {
      calls.nativeFits.push(fullPath);
    },
    onRouteNativeUniversalImporterPath: (fullPath) => {
      calls.nativeImporter.push(fullPath);
    },
    onLoadParsedSpectrumTable: (table) => {
      calls.loadedSpectra.push({ filename: table.filename, rows: table.rowCount });
    },
    onLoadNativeDs9RegionText: async (text, filename) => {
      calls.loadedDs9Text.push({ filename, text });
      return true;
    },
  };

  const controller = createWindowDndController({
    root: root as unknown as HTMLElement,
    showToast: (message, sub) => calls.toasts.push({ message, sub }),
    handlers,
    loadNativeSimulationPath: async (fullPath) => {
      calls.nativeSim.push(fullPath);
    },
    openHdf5ModalPrefilled: (filename, errorMessage) => {
      calls.prefilledHdf5.push({ filename, error: errorMessage });
    },
    readNativeTextFile: async (fullPath) => ({
      filename: fullPath.split('/').pop() || fullPath,
      content: '',
    }),
    mountOverlay: async () => overlayEl as unknown as HTMLElement,
    getWindowBounds: () => ({ innerWidth: 1280, innerHeight: 800 }),
    ...overrides,
  });

  return { controller, calls, root, overlayEl };
}

describe('fileDropRouter UniversalImporter, multi-file, and folder classification', () => {
  it('classifies UniversalImporter formats as supported with loader universal-importer', () => {
    for (const sample of ['h258.tipsy', 'info_00042.txt', 'DD0036.enzo', 'table.ipac', 'cat.tbl', 'halo.std']) {
      const route = classifyDroppedFile(sample);
      assert.equal(route.supported, true, sample);
      assert.equal(route.loader, 'universal-importer', sample);
      assert.equal(route.category, 'universal-importer', sample);
    }

    const ramsesDir = classifyDroppedFile('/data/sims/output_00001');
    assert.equal(ramsesDir.supported, true);
    assert.equal(ramsesDir.category, 'hdf5');
    assert.equal(ramsesDir.loader, 'hdf5-sim');
  });

  it('orders multi-file FITS + DS9 region drops with FITS first and collapses HDF5 shards', () => {
    const plan = planMultiFileDrop(['regions.reg', 'map.fits'], (n) => n);
    assert.deepEqual(
      plan.routes.map((r) => r.name),
      ['map.fits', 'regions.reg'],
    );
    assert.deepEqual(
      plan.routes.map((r) => r.route.category),
      ['fits', 'ds9-region'],
    );

    const shardPlan = planMultiFileDrop(
      ['/sim/snap_099.2.hdf5', '/sim/snap_099.0.hdf5', '/sim/snap_099.1.hdf5'],
      (n) => n,
    );
    assert.equal(shardPlan.collapsedShardGroups, 1);
    assert.deepEqual(
      shardPlan.routes.map((r) => r.item),
      ['/sim/snap_099.0.hdf5'],
    );
  });

  it('detects directory entries via webkitGetAsEntry and 0-byte fallback with clear rejection message', () => {
    assert.equal(
      isBrowserDirectoryEntry(
        { name: 'output_00001', size: 0, type: '' },
        { webkitGetAsEntry: () => ({ isDirectory: true }) },
      ),
      true,
    );
    assert.equal(
      isBrowserDirectoryEntry(
        { name: 'empty', size: 0, type: '' },
        { webkitGetAsEntry: () => ({ isDirectory: false }) },
      ),
      false,
    );
    assert.equal(
      isBrowserDirectoryEntry({ name: 'DD0001', size: 0, type: '' }, null),
      true,
    );

    const msg = getFolderDropRejectionMessage('output_00001');
    assert.match(msg, /output_00001/);
    assert.match(msg, /0-byte directory/i);
    assert.match(msg, /local path/i);
  });
});

describe('windowDndController P1/P2 fixes', () => {
  it('does not intercept or stopPropagation on drops aimed at UniversalImporterModal or ProjectBundleModal dropzones', async () => {
    const { controller, calls } = makeDeps();

    const uimpBackdrop = new StubElement(['.modal-backdrop.open']);
    const uimpDropZone = new StubElement(['[data-slot="drop-zone"]']);
    uimpBackdrop.appendChild(uimpDropZone);

    let modalReceivedFile: string | null = null;
    uimpDropZone.addEventListener('drop', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const dt = ev.dataTransfer as { files?: Array<{ name: string }> } | null;
      modalReceivedFile = dt?.files?.[0]?.name ?? null;
    });

    const droppedTipsy = { name: 'h258.tipsy', size: 1024, type: '' };
    const dropEv = new StubEvent({
      target: uimpDropZone as unknown as EventTarget,
      dataTransfer: { types: ['Files'], files: [droppedTipsy], getData: () => '' },
    });

    await dispatchThroughWindowAndTarget(controller.onDrop, uimpDropZone, 'drop', dropEv);
    assert.equal(modalReceivedFile, 'h258.tipsy');
    assert.deepEqual(calls.importerFiles, [], 'global window drop must not hijack modal dropzone');

    // Verify capture phase itself did not set propagationStopped before modal handler ran
    const probeZone = new StubElement(['[data-slot="dropzone"]']);
    const probeEv = new StubEvent({
      target: probeZone as unknown as EventTarget,
      dataTransfer: { types: ['Files'], files: [{ name: 'proj.cgsproj.json', size: 512 }], getData: () => '' },
    });
    await controller.onDrop(probeEv as unknown as DragEvent);
    assert.equal(probeEv.propagationStopped, false);
    assert.equal(probeEv.defaultPrevented, false);
  });

  it('does not show global DnD overlay when an open modal dropzone is present', () => {
    const openRoot = new StubElement([], true);
    const { controller } = makeDeps({ root: openRoot as unknown as HTMLElement });
    const ev = new StubEvent({
      target: openRoot as unknown as EventTarget,
      dataTransfer: { types: ['Files'], files: [] },
    });
    controller.onDragEnter(ev as unknown as DragEvent);
    assert.equal(controller.isVisible(), false);
    assert.equal(openRoot.classes.has('cgs-dnd-active'), false);
  });

  it('loads native spectrum tables and DS9 regions from disk in handleNativePaths instead of only switching tabs', async () => {
    const { controller, calls } = makeDeps({
      readNativeTextFile: async (fullPath) => {
        if (fullPath.endsWith('.csv')) {
          return {
            filename: 'spec.csv',
            content: 'vel_kms,flux\n-200,1.0\n-100,0.6\n0,0.2\n100,0.8\n200,1.0\n',
          };
        }
        return {
          filename: 'regions.reg',
          content: '# Region file format: DS9 version 4.1\nfk5\ncircle(53.16,-27.79,5")\n',
        };
      },
    });

    await controller.handleNativePaths(['/tmp/spec.csv']);
    assert.deepEqual(calls.activated, ['spectra']);
    assert.deepEqual(calls.loadedSpectra, [{ filename: 'spec.csv', rows: 5 }]);

    await controller.handleNativePaths(['/tmp/regions.reg']);
    assert.deepEqual(calls.activated, ['spectra', 'fits']);
    assert.equal(calls.loadedDs9Text.length, 1);
    assert.equal(calls.loadedDs9Text[0].filename, 'regions.reg');
    assert.match(calls.loadedDs9Text[0].text, /circle/);
  });

  it('routes readLocalTextFile through GET /api/fs/read', async () => {
    const origFetch = globalThis.fetch;
    let requestedUrl = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          path: '/tmp/spec.csv',
          filename: 'spec.csv',
          size_bytes: 12,
          content: 'a,b\n1,2\n',
        }),
      } as unknown as Response;
    }) as typeof fetch;

    try {
      const res = await readLocalTextFile('/tmp/spec.csv');
      assert.match(requestedUrl, /\/api\/fs\/read\?path=%2Ftmp%2Fspec\.csv$/);
      assert.equal(res.filename, 'spec.csv');
      assert.equal(res.content, 'a,b\n1,2\n');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('routes multi-file browser drops (FITS + REG sequentially), UniversalImporter formats, and rejects 0-byte folders', async () => {
    const { controller, calls } = makeDeps();

    // 1. Multi-file FITS + REG (REG listed first, must await FITS before REG)
    const regFile = { name: 'apertures.reg', size: 128, type: '' };
    const fitsFile = { name: 'cutout.fits', size: 4096, type: '' };
    await controller.onDrop(
      new StubEvent({
        dataTransfer: { types: ['Files'], files: [regFile, fitsFile], getData: () => '' },
      }) as unknown as DragEvent,
    );
    assert.deepEqual(calls.order, ['fits:cutout.fits', 'ds9:apertures.reg']);

    // 2. UniversalImporter format (.tipsy) opens UniversalImporterModal
    const tipsyFile = { name: 'h258.tipsy', size: 2048, type: '' };
    await controller.onDrop(
      new StubEvent({
        dataTransfer: { types: ['Files'], files: [tipsyFile], getData: () => '' },
      }) as unknown as DragEvent,
    );
    assert.deepEqual(calls.importerFiles, ['h258.tipsy']);

    // 3. 0-byte folder drop is rejected with clear folder/path message
    const folderFile = { name: 'output_00001', size: 0, type: '' };
    await controller.onDrop(
      new StubEvent({
        dataTransfer: {
          types: ['Files'],
          files: [folderFile],
          items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }],
          getData: () => '',
        },
      }) as unknown as DragEvent,
    );
    assert.ok(calls.toasts.some((t) => t.message.includes('Folder drop requires local path')));
    assert.ok(calls.prefilledHdf5.some((p) => p.filename === 'output_00001' && /0-byte directory/i.test(p.error ?? '')));
  });

  it('syncs cgs-dnd-active on root and ignores interior iframe dragleave(relatedTarget: null)', () => {
    const { controller, root } = makeDeps();

    controller.onDragEnter(
      new StubEvent({
        target: root as unknown as EventTarget,
        dataTransfer: { types: ['Files'], files: [] },
      }) as unknown as DragEvent,
    );
    assert.equal(controller.isVisible(), true);
    assert.equal(root.classes.has('cgs-dnd-active'), true);

    // Crossing over the 3D iframe fires dragleave with relatedTarget: null inside viewport bounds
    controller.onDragLeave(
      new StubEvent({
        relatedTarget: null,
        clientX: 450,
        clientY: 320,
      }) as unknown as DragEvent,
    );
    assert.equal(controller.isVisible(), true);
    assert.equal(root.classes.has('cgs-dnd-active'), true);

    // Leaving viewport edge resets overlay and clears cgs-dnd-active
    controller.onDragLeave(
      new StubEvent({
        relatedTarget: null,
        clientX: 0,
        clientY: 0,
      }) as unknown as DragEvent,
    );
    assert.equal(controller.isVisible(), false);
    assert.equal(root.classes.has('cgs-dnd-active'), false);
  });

  it('routes .ecsv and 3D spatial/gas CSV catalogs to UniversalImporterModal in cgm instead of 1D Spectra', async () => {
    // 1. .ecsv classifies directly to UniversalImporter in cgm workspace
    const ecsvRoute = classifyDroppedFile('cgm_multiphase_clouds.ecsv');
    assert.equal(ecsvRoute.category, 'universal-importer');
    assert.equal(ecsvRoute.targetWorkspace, 'cgm');
    assert.equal(ecsvRoute.loader, 'universal-importer');

    // 2. MAX_DROPPED_TEXT_BYTES matches UniversalImporterModal MAX_UPLOAD_BYTES (32 MiB)
    assert.equal(MAX_DROPPED_TEXT_BYTES, MAX_UPLOAD_BYTES);

    // 3. parseSpectrumTableText rejects ECSV headers and 3D x,y,z,n_H,T_K gas catalogs
    const ecsvText = [
      '# %ECSV 1.0',
      '# ---',
      '# datatype:',
      '# - {name: x, unit: kpc, datatype: float64}',
      'x,y,z,n_H,T_K',
      '1,2,3,0.01,1e4',
      '4,5,6,0.02,2e4',
      '7,8,9,0.03,3e4',
      '10,11,12,0.04,4e4',
    ].join('\n');
    assert.equal(parseSpectrumTableText(ecsvText, 'cgm_multiphase_clouds.ecsv'), null);

    const gasCsv = [
      'x,y,z,n_H,T_K',
      '1,2,3,0.01,1e4',
      '4,5,6,0.02,2e4',
      '7,8,9,0.03,3e4',
      '10,11,12,0.04,4e4',
    ].join('\n');
    assert.equal(parseSpectrumTableText(gasCsv, 'clouds.csv'), null);

    // 4. Native drop of cgm_multiphase_clouds.ecsv and 3D clouds.csv never switches to 'spectra'
    const { controller, calls } = makeDeps({
      readNativeTextFile: async () => ({
        filename: 'clouds.csv',
        content: gasCsv,
      }),
    });

    await controller.handleNativePaths(['/tmp/cgm_multiphase_clouds.ecsv']);
    await controller.handleNativePaths(['/tmp/clouds.csv']);
    assert.deepEqual(calls.activated, ['cgm', 'cgm']);
    assert.deepEqual(calls.loadedSpectra, []);
    assert.deepEqual(calls.nativeImporter, ['/tmp/cgm_multiphase_clouds.ecsv', '/tmp/clouds.csv']);
  });
});

describe('drop failure isolation', () => {
  it('keeps routing later files in a multi-file native drop when one entry throws', async () => {
    const { controller, calls } = makeDeps({
      loadNativeSimulationPath: async () => {
        throw new Error('disk gone');
      },
    });
    await controller.handleNativePaths(['/data/snap_001.hdf5', '/data/cutout.fits']);
    assert.deepEqual(calls.nativeFits, ['/data/cutout.fits']);
    assert.ok(calls.toasts.some((t) => t.message === 'Could not open snap_001.hdf5' && t.sub === 'disk gone'));
  });

  it('reports a failing browser drop as a toast instead of an unhandled rejection', async () => {
    const { controller, calls } = makeDeps({
      resolveBrowserNativePaths: async () => {
        throw new Error('router chunk failed');
      },
    });
    await controller.onDrop(
      new StubEvent({
        dataTransfer: { types: ['Files'], files: [{ name: 'a.fits', size: 10, type: '' }], getData: () => '' },
      }) as unknown as DragEvent,
    );
    assert.ok(calls.toasts.some((t) => t.message === 'Could not open a.fits' && t.sub === 'router chunk failed'));
  });
});
