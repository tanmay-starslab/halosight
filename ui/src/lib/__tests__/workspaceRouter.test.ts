import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildMainWindowUrl,
  buildToolkitUrl,
  buildWorkspaceUrl,
  hasExplicitWorkspaceInSearch,
  isPopoutSearch,
  isSplitViewActive,
  normalizeWorkspaceId,
  parsePopoutWindowFromSearch,
  parseToolkitFromSearch,
  parseWorkspaceFromSearch,
  resolveEffectiveSplitLayout,
  resolvePopoutWindowRoute,
  sanitizeSyncPayload,
  syncToolkitToUrl,
  syncWorkspaceToUrl,
  WORKSPACES,
  WORKSPACE_SYNC_CHANNEL,
  WorkspaceRouter,
  type BroadcastChannelLike,
  type WorkspaceSyncPayload,
} from '../../state/workspaceRouter';
import {
  classifyDroppedFile,
  decompressGzipBuffer,
  isGzipBuffer,
  isGzippedFitsFilename,
  isSupportedDroppedFile,
  parseSimpleFits2D,
  parseSpectrumTableText,
  pickPrimaryDroppedFile,
  spectrumTableToIonSpectrum,
} from '../fileDropRouter';

class MockBroadcastHub {
  readonly channels = new Map<string, Set<MockChannel>>();

  createFactory(): (name: string) => BroadcastChannelLike {
    return (name: string) => {
      const ch = new MockChannel(name, this);
      let set = this.channels.get(name);
      if (!set) {
        set = new Set();
        this.channels.set(name, set);
      }
      set.add(ch);
      return ch;
    };
  }

  deliver(name: string, sender: MockChannel, message: unknown): void {
    const set = this.channels.get(name);
    if (!set) return;
    for (const peer of set) {
      if (peer === sender || peer.closed) continue;
      peer.onmessage?.({ data: structuredClone(message) });
    }
  }
}

class MockChannel implements BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;

  constructor(
    readonly name: string,
    private readonly hub: MockBroadcastHub,
  ) {}

  postMessage(message: unknown): void {
    if (this.closed) return;
    this.hub.deliver(this.name, this, message);
  }

  close(): void {
    this.closed = true;
    this.hub.channels.get(this.name)?.delete(this);
  }
}

function buildMinimalFits2D(width: number, height: number, pixels: number[]): ArrayBuffer {
  const cards = [
    'SIMPLE  =                    T / standard FITS',
    'BITPIX  =                  -32 / float32',
    'NAXIS   =                    2 / 2D image',
    `NAXIS1  = ${String(width).padStart(20, ' ')} / width`,
    `NAXIS2  = ${String(height).padStart(20, ' ')} / height`,
    "OBJECT  = 'NGC-4258'           / target",
    "BUNIT   = 'Jy/beam '           / flux unit",
    'CRVAL1  =                184.7 / RA deg',
    'CRVAL2  =                 47.3 / Dec deg',
    'END',
  ];
  const headerBytes = new Uint8Array(2880);
  headerBytes.fill(0x20);
  const enc = new TextEncoder();
  cards.forEach((card, idx) => {
    headerBytes.set(enc.encode(card), idx * 80);
  });

  const dataByteLen = width * height * 4;
  const paddedDataLen = Math.ceil(dataByteLen / 2880) * 2880;
  const out = new ArrayBuffer(2880 + paddedDataLen);
  new Uint8Array(out, 0, 2880).set(headerBytes);
  const view = new DataView(out, 2880, dataByteLen);
  for (let i = 0; i < width * height; i++) {
    view.setFloat32(i * 4, pixels[i] ?? 0, false);
  }
  return out;
}

test('WORKSPACES exposes updated top-level labels and descriptions', () => {
  assert.deepEqual(
    WORKSPACES.map((w) => [w.id, w.label]),
    [
      ['cgm', '3D View'],
      ['fits', '2D Maps'],
      ['spectra', 'Spectra'],
      ['studio', 'Studio'],
    ],
  );
  assert.equal(
    WORKSPACES.find((w) => w.id === 'cgm')?.description,
    'Interactive 3D volume, multi-scale explorer, and sightline spectra',
  );
  assert.equal(
    WORKSPACES.find((w) => w.id === 'fits')?.description,
    'Live 3D-synced 2D projections, FITS/WCS imaging, contours, apertures, and PV slits',
  );
  assert.equal(
    WORKSPACES.find((w) => w.id === 'spectra')?.description,
    'Full-window 1D spectroscopy workbench and Voigt fitting',
  );
  assert.equal(
    WORKSPACES.find((w) => w.id === 'studio')?.description,
    'Workflows, agent runs, Python, HPC, and built-in labs',
  );
});

test('normalizeWorkspaceId & parseWorkspaceFromSearch handle canonical ids, aliases, and fallbacks', () => {
  assert.equal(normalizeWorkspaceId('cgm'), 'cgm');
  assert.equal(normalizeWorkspaceId('3d'), 'cgm');
  assert.equal(normalizeWorkspaceId('3d-view'), 'cgm');
  assert.equal(normalizeWorkspaceId('3D View'), 'cgm');
  assert.equal(normalizeWorkspaceId('FITS'), 'fits');
  assert.equal(normalizeWorkspaceId('maps'), 'fits');
  assert.equal(normalizeWorkspaceId('2d-maps'), 'fits');
  assert.equal(normalizeWorkspaceId('2D Maps'), 'fits');
  assert.equal(normalizeWorkspaceId('imaging'), 'fits');
  assert.equal(normalizeWorkspaceId('spectra'), 'spectra');
  assert.equal(normalizeWorkspaceId('studio'), 'studio');
  assert.equal(normalizeWorkspaceId('2d'), 'fits');
  assert.equal(normalizeWorkspaceId('1d'), 'spectra');
  assert.equal(normalizeWorkspaceId('labs'), 'studio');
  assert.equal(normalizeWorkspaceId('invalid'), null);

  assert.equal(parseWorkspaceFromSearch('?workspace=fits'), 'fits');
  assert.equal(parseWorkspaceFromSearch('?workspace=maps'), 'fits');
  assert.equal(parseWorkspaceFromSearch('?workspace=3d-view'), 'cgm');
  assert.equal(parseWorkspaceFromSearch('?theme=light&workspace=spectra'), 'spectra');
  assert.equal(parseWorkspaceFromSearch('?ws=studio'), 'studio');
  assert.equal(parseWorkspaceFromSearch('?tab=3d-view'), 'cgm');
  assert.equal(parseWorkspaceFromSearch('?tab=2d-maps'), 'fits');
  assert.equal(parseWorkspaceFromSearch('?tab=spectra'), 'spectra');
  assert.equal(parseWorkspaceFromSearch('?tab=studio'), 'studio');
  assert.equal(parseWorkspaceFromSearch('?workspace=unknown'), 'cgm');
  assert.equal(parseWorkspaceFromSearch(''), 'cgm');

  assert.equal(isPopoutSearch(''), false);
  assert.equal(isPopoutSearch('?theme=dark'), false);
  assert.equal(isPopoutSearch('?workspace=fits'), false);
  assert.equal(isPopoutSearch('?ws=studio'), false);
  assert.equal(isPopoutSearch('?tab=2d-maps'), false);
  assert.equal(isPopoutSearch('?workspace=spectra&popout=1'), true);
  assert.equal(isPopoutSearch('?workspace=studio&popout=true'), true);
  assert.equal(isPopoutSearch('?popout=yes'), true);
  assert.equal(isPopoutSearch('?workspace=fits&popout=0'), false);
  assert.equal(isPopoutSearch('?workspace=unknown'), false);
});

test('buildWorkspaceUrl and buildMainWindowUrl handle popout flags cleanly', () => {
  const url = buildWorkspaceUrl('fits', 'http://127.0.0.1:19160/?theme=light#scale=CGM&obj=tng50_0');
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('workspace'), 'fits');
  assert.equal(parsed.searchParams.get('theme'), 'light');
  assert.equal(parsed.hash, '#scale=CGM&obj=tng50_0');

  const popped = buildWorkspaceUrl('spectra', url, { popout: true });
  const parsedPop = new URL(popped);
  assert.equal(parsedPop.searchParams.get('workspace'), 'spectra');
  assert.equal(parsedPop.searchParams.get('popout'), '1');
  assert.equal(parsedPop.searchParams.get('theme'), 'light');
  assert.equal(parsedPop.hash, '#scale=CGM&obj=tng50_0');

  const mainUrl = buildMainWindowUrl(popped);
  const parsedMain = new URL(mainUrl);
  assert.equal(parsedMain.searchParams.get('workspace'), null);
  assert.equal(parsedMain.searchParams.get('popout'), null);
  assert.equal(parsedMain.searchParams.get('theme'), 'light');
  assert.equal(parsedMain.hash, '#scale=CGM&obj=tng50_0');
});

test('WorkspaceRouter BroadcastChannel syncs state safely without echo loops', () => {
  const hub = new MockBroadcastHub();
  const factory = hub.createFactory();

  const tabA = new WorkspaceRouter({
    initialWorkspace: 'cgm',
    senderId: 'tab-a',
    channelFactory: factory,
  });
  const tabB = new WorkspaceRouter({
    initialWorkspace: 'fits',
    senderId: 'tab-b',
    channelFactory: factory,
  });

  assert.equal(tabA.getPeerCount(), 1);
  assert.equal(tabB.getPeerCount(), 1);
  assert.equal(hub.channels.get(WORKSPACE_SYNC_CHANNEL)?.size, 2);

  const receivedByB: WorkspaceSyncPayload[] = [];
  const receivedByA: WorkspaceSyncPayload[] = [];

  tabB.onRemoteSync((payload) => {
    receivedByB.push(payload);
    // Re-broadcasting inside remote sync callback must be suppressed (no echo loop)
    assert.equal(tabB.isApplyingRemoteSync(), true);
    assert.equal(tabB.broadcastState(payload), false);
  });
  tabA.onRemoteSync((payload) => {
    receivedByA.push(payload);
  });

  const sent = tabA.broadcastState({
    objectId: 'tng50_subhalo_12',
    scale: 'CGM',
    theme: 'light',
    ray: { impactB: 0.35, azimuthDeg: 120, inclinationDeg: 65 },
  });
  assert.equal(sent, true);
  assert.equal(receivedByB.length, 1);
  assert.equal(receivedByA.length, 0);
  assert.equal(receivedByB[0].objectId, 'tng50_subhalo_12');
  assert.equal(receivedByB[0].theme, 'light');
  assert.deepEqual(receivedByB[0].ray, { impactB: 0.35, azimuthDeg: 120, inclinationDeg: 65 });

  tabA.disconnectChannel();
  tabB.disconnectChannel();
});

test('WorkspaceRouter handles unavailable or throwing BroadcastChannel gracefully', () => {
  const router = new WorkspaceRouter({
    initialWorkspace: 'spectra',
    channelFactory: () => {
      throw new Error('BroadcastChannel unavailable');
    },
  });
  assert.equal(router.getActive(), 'spectra');
  assert.equal(router.broadcastState({ theme: 'light' }), false);
  assert.equal(router.getPeerCount(), 0);

  assert.equal(sanitizeSyncPayload({ theme: 'invalid', scale: 'NOPE' }), null);
  const clamped = sanitizeSyncPayload({
    ray: { impactB: 5.0, azimuthDeg: -30, inclinationDeg: 250 },
  });
  assert.deepEqual(clamped?.ray, { impactB: 0.95, azimuthDeg: 330, inclinationDeg: 180 });
});

test('fileDropRouter classifies FITS, HDF5, CSV/TSV, DS9 regions, and unknown files', () => {
  const fits = classifyDroppedFile('/data/jwst/miri_cube.fits.gz');
  assert.equal(fits.category, 'fits');
  assert.equal(fits.targetWorkspace, 'fits');
  assert.equal(fits.extension, '.fits.gz');
  assert.equal(fits.supported, true);

  const reg = classifyDroppedFile('apertures.reg');
  assert.equal(reg.category, 'ds9-region');
  assert.equal(reg.targetWorkspace, 'fits');
  assert.equal(reg.supported, true);

  const hdf5 = classifyDroppedFile('snap_099.hdf5');
  assert.equal(hdf5.category, 'hdf5');
  assert.equal(hdf5.targetWorkspace, 'cgm');
  assert.equal(hdf5.supported, true);

  const cgs1 = classifyDroppedFile('/data/halos/halo_488530.cgs1');
  assert.equal(cgs1.category, 'hdf5');
  assert.equal(cgs1.targetWorkspace, 'cgm');
  assert.equal(cgs1.loader, 'hdf5-sim');
  assert.equal(cgs1.extension, '.cgs1');
  assert.equal(cgs1.supported, true);

  const csv = classifyDroppedFile('cos_g130m_spectrum.csv');
  assert.equal(csv.category, 'spectrum-table');
  assert.equal(csv.targetWorkspace, 'spectra');
  assert.equal(csv.supported, true);

  const tsv = classifyDroppedFile('hires_lya.tsv');
  assert.equal(tsv.category, 'spectrum-table');
  assert.equal(tsv.targetWorkspace, 'spectra');

  assert.equal(isSupportedDroppedFile('README.md'), false);
  const primary = pickPrimaryDroppedFile(['notes.pdf', 'halo_cutout.h5']);
  assert.equal(primary?.category, 'hdf5');
  assert.equal(primary?.filename, 'halo_cutout.h5');
});

test('parseSimpleFits2D and parseSpectrumTableText parse valid astronomy payloads', () => {
  const fitsBuf = buildMinimalFits2D(2, 2, [1.5, 2.5, 3.5, 4.5]);
  const parsedFits = parseSimpleFits2D(fitsBuf, 'fallback.fits');
  assert.ok(parsedFits);
  assert.equal(parsedFits.width, 2);
  assert.equal(parsedFits.height, 2);
  assert.equal(parsedFits.objectName, 'NGC-4258');
  assert.equal(parsedFits.bunit, 'Jy/beam');
  assert.equal(parsedFits.raDeg, 184.7);
  assert.equal(parsedFits.decDeg, 47.3);
  assert.deepEqual(Array.from(parsedFits.values), [1.5, 2.5, 3.5, 4.5]);

  const csv = [
    '# Synthetic COS spectrum',
    'vel_kms,flux_norm',
    '-200,1.00',
    '-100,0.85',
    '0,0.22',
    '100,0.92',
    '200,1.01',
  ].join('\n');
  const table = parseSpectrumTableText(csv, 'cos.csv');
  assert.ok(table);
  assert.equal(table.rowCount, 5);
  assert.equal(table.xLabel, 'vel_kms');
  assert.equal(table.yLabel, 'flux_norm');
  assert.equal(table.y[2], Math.fround(0.22));
});

test('WorkspaceRouter popOut avoids noopener null-return bug and nulls opener', () => {
  const router = new WorkspaceRouter({ initialWorkspace: 'cgm', autoConnect: false });
  const prevWindow = (globalThis as { window?: unknown }).window;

  let seenFeatures: unknown = 'UNSET';
  const fakeWin: { opener: unknown } = { opener: { sentinel: true } };
  (globalThis as { window?: unknown }).window = {
    location: { href: 'http://127.0.0.1:19160/?theme=dark' },
    open: (_url: string, _target?: string, features?: string) => {
      seenFeatures = features;
      return fakeWin;
    },
  };
  try {
    const res = router.popOut('fits');
    assert.equal(res.opened, true);
    assert.ok(!String(seenFeatures ?? '').includes('noopener'));
    assert.equal(fakeWin.opener, null);
    assert.equal(new URL(res.url).searchParams.get('workspace'), 'fits');

    // When popup is genuinely blocked, window.open returns null -> opened: false
    (globalThis as { window?: unknown }).window = {
      location: { href: 'http://127.0.0.1:19160/?theme=dark' },
      open: () => null,
    };
    const blocked = router.popOut('spectra');
    assert.equal(blocked.opened, false);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('WorkspaceRouter broadcasts bye on disconnectChannel and decrements peer count', () => {
  const hub = new MockBroadcastHub();
  const factory = hub.createFactory();

  const tabA = new WorkspaceRouter({
    initialWorkspace: 'cgm',
    senderId: 'tab-a',
    channelFactory: factory,
  });
  const tabB = new WorkspaceRouter({
    initialWorkspace: 'fits',
    senderId: 'tab-b',
    channelFactory: factory,
  });

  const peerCountsA: number[] = [];
  tabA.onPeerCountChange((count) => peerCountsA.push(count));
  assert.equal(tabA.getPeerCount(), 1);
  assert.equal(tabB.getPeerCount(), 1);

  tabB.disconnectChannel();
  assert.equal(tabA.getPeerCount(), 0);
  assert.deepEqual(peerCountsA, [0]);

  tabA.disconnectChannel();
});

test('WorkspaceRouter sends current state snapshot on hello-ack handshake', () => {
  const hub = new MockBroadcastHub();
  const factory = hub.createFactory();

  const mainTab = new WorkspaceRouter({
    initialWorkspace: 'cgm',
    senderId: 'main-tab',
    channelFactory: factory,
  });
  mainTab.setStateProvider(() => ({
    objectId: 'tng50_subhalo_99',
    scale: 'ICM',
    theme: 'light',
    ray: { impactB: 0.42, azimuthDeg: 215, inclinationDeg: 72 },
  }));

  const popoutTab = new WorkspaceRouter({
    initialWorkspace: 'spectra',
    senderId: 'popout-tab',
    autoConnect: false,
    companion: true,
  });
  const received: WorkspaceSyncPayload[] = [];
  popoutTab.onRemoteSync((payload) => {
    received.push(payload);
    assert.equal(popoutTab.isApplyingRemoteSync(), true);
  });

  popoutTab.connectChannel(factory);
  assert.equal(received.length, 1);
  assert.equal(received[0].objectId, 'tng50_subhalo_99');
  assert.equal(received[0].scale, 'ICM');
  assert.equal(received[0].theme, 'light');
  assert.deepEqual(received[0].ray, { impactB: 0.42, azimuthDeg: 215, inclinationDeg: 72 });

  mainTab.disconnectChannel();
  popoutTab.disconnectChannel();
});

test('an ordinary tab opened from a link keeps its own object and only learns which file is loaded', () => {
  const factory = new MockBroadcastHub().createFactory();
  const open = new WorkspaceRouter({ senderId: 'tab-1', channelFactory: factory });
  const file = { id: 'native-1', name: 'snap', suite: 'AREPO', redshift: 0, scale: 'CGM', boxSize: 100, unit: 'kpc', cells: 10, hdf5Path: '/d/snap.hdf5' };
  open.setStateProvider(() => ({ objectId: 'cgm-1', theme: 'light', nativeSnapshot: file as never }));
  const linked = new WorkspaceRouter({ senderId: 'tab-2', autoConnect: false });
  const received: WorkspaceSyncPayload[] = [];
  linked.onRemoteSync((payload) => received.push(payload));
  linked.connectChannel(factory);
  assert.equal(received.length, 1);
  assert.deepEqual(Object.keys(received[0]), ['nativeSnapshot']);
  open.disconnectChannel();
  linked.disconnectChannel();
});

test('two tabs show two galaxies, and each pop-out follows the window it came from', () => {
  const factory = new MockBroadcastHub().createFactory();
  const file = { id: 'native-1', name: 'snap', suite: 'AREPO', redshift: 0, scale: 'CGM', boxSize: 100, unit: 'kpc', cells: 10, hdf5Path: '/d/snap.hdf5' };
  const got: Record<string, WorkspaceSyncPayload[]> = {};
  const page = (senderId: string, group: string, companion = false) => {
    const router = new WorkspaceRouter({ senderId, group, companion, autoConnect: false });
    got[senderId] = [];
    router.onRemoteSync((payload) => got[senderId].push(payload));
    router.connectChannel(factory);
    return router;
  };
  const a = page('a', 'cgs-tab-1');
  const b = page('b', 'cgs-tab-2');
  const popA = page('pop-a', 'cgs-tab-1', true);
  const popB = page('pop-b', 'cgs-tab-2', true);
  assert.deepEqual([a, b, popA, popB].map((r) => r.getPeerCount()), [1, 1, 1, 1], 'other tabs are not counted as synced');
  assert.equal(a.hasPeer(popA.getOrigin()), true);
  assert.equal(a.hasPeer(popB.getOrigin()), false);

  a.broadcastState({ objectId: 'cgm-1', ray: { impactB: 0.4, azimuthDeg: 1, inclinationDeg: 2 } });
  popB.broadcastState({ objectId: 'cgm-2' });
  assert.deepEqual(got['pop-a'].map((p) => p.objectId), ['cgm-1']);
  assert.deepEqual(got.b.map((p) => p.objectId), ['cgm-2']);
  assert.deepEqual([got.a, got['pop-b']], [[], []]);

  // The server holds one file for all tabs, so that much is still told, and nothing else.
  b.broadcastState({ objectId: 'native-1', nativeSnapshot: file as never });
  assert.deepEqual(got.a.map((p) => Object.keys(p)), [['nativeSnapshot']]);
  const left: string[] = [];
  a.onPageLeft((origin) => left.push(origin));
  for (const r of [popB, popA, b, a]) r.disconnectChannel();
  assert.deepEqual(left, ['cgs-tab-2/pop-b', 'cgs-tab-1/pop-a', 'cgs-tab-2/b']);
});

test('a window and its pop-out that pick at the same moment settle on the later pick', () => {
  const queue: Array<() => void> = [];
  const hub = new MockBroadcastHub();
  const direct = hub.deliver.bind(hub);
  hub.deliver = (...args) => {
    queue.push(() => direct(...args));
  };
  const factory = hub.createFactory();
  const shown: Record<string, string> = {};
  const tab = (senderId: string) => {
    const router = new WorkspaceRouter({ senderId, channelFactory: factory });
    router.onRemoteSync((payload) => {
      if (payload.objectId) shown[senderId] = payload.objectId;
    });
    return (objectId: string) => {
      shown[senderId] = objectId;
      router.broadcastState({ objectId });
    };
  };
  const now = Date.now;
  try {
    const [pickA, pickB] = [tab('tab-a'), tab('tab-b')];
    Date.now = () => 1000;
    pickA('cgm-1');
    Date.now = () => 1001;
    pickB('cgm-2');
    while (queue.length) queue.shift()!();
    assert.deepEqual(shown, { 'tab-a': 'cgm-2', 'tab-b': 'cgm-2' });
  } finally {
    Date.now = now;
  }
});

test('parseSimpleFits2D rejects invalid BITPIX and excessive dimensions/pixel counts', () => {
  const makeHeaderOnlyFits = (bitpix: number, naxis1: number, naxis2: number): ArrayBuffer => {
    const cards = [
      'SIMPLE  =                    T / standard FITS',
      `BITPIX  = ${String(bitpix).padStart(20, ' ')}`,
      'NAXIS   =                    2',
      `NAXIS1  = ${String(naxis1).padStart(20, ' ')}`,
      `NAXIS2  = ${String(naxis2).padStart(20, ' ')}`,
      'END',
    ];
    const header = new Uint8Array(2880);
    header.fill(0x20);
    const enc = new TextEncoder();
    cards.forEach((c, idx) => header.set(enc.encode(c), idx * 80));
    return header.buffer;
  };

  // BITPIX = 0 previously bypassed byteLength check and tried to allocate Float32Array(naxis1 * naxis2)
  assert.equal(parseSimpleFits2D(makeHeaderOnlyFits(0, 50000, 50000)), null);
  assert.equal(parseSimpleFits2D(makeHeaderOnlyFits(24, 4, 4)), null);
  assert.equal(parseSimpleFits2D(makeHeaderOnlyFits(-32, 20000, 2)), null);
  assert.equal(parseSimpleFits2D(makeHeaderOnlyFits(8, 5000, 5000)), null);
});

test('decompressGzipBuffer round-trips gzipped 2D FITS and enforces maxBytes cap', async () => {
  assert.equal(isGzippedFitsFilename('jwst_nircam.fits.gz'), true);
  assert.equal(isGzippedFitsFilename('jwst_nircam.fits'), false);

  const rawFits = buildMinimalFits2D(2, 2, [10, 20, 30, 40]);
  assert.equal(isGzipBuffer(rawFits), false);

  if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') {
    return;
  }

  const cs = new CompressionStream('gzip');
  const compressedBuf = await new Response(new Blob([rawFits]).stream().pipeThrough(cs)).arrayBuffer();
  assert.equal(isGzipBuffer(compressedBuf), true);

  const decompressed = await decompressGzipBuffer(compressedBuf);
  assert.ok(decompressed);
  const parsed = parseSimpleFits2D(decompressed, 'jwst_nircam.fits.gz');
  assert.ok(parsed);
  assert.deepEqual(Array.from(parsed.values), [10, 20, 30, 40]);

  // Enforce maxBytes cap against gzip bombs
  const rejected = await decompressGzipBuffer(compressedBuf, 512);
  assert.equal(rejected, null);
});

test('spectrumTableToIonSpectrum converts velocity and wavelength tables to IonSpectrum', () => {
  const velTable = parseSpectrumTableText(
    ['vel_kms,flux', '-100,1.0', '-50,0.6', '0,0.2', '50,0.7', '100,1.0'].join('\n'),
    'cos_ovi.csv',
  );
  assert.ok(velTable);
  const velSpec = spectrumTableToIonSpectrum(velTable);
  assert.equal(velSpec.label, 'cos_ovi');
  assert.equal(velSpec.velocity.length, 5);
  assert.equal(velSpec.velocity[2], 0);
  assert.equal(velSpec.noisy[2], Math.fround(0.2));
  assert.ok(velSpec.ewMilliA > 0);

  const waveTable = parseSpectrumTableText(
    ['wavelength_A,flux', '1215.0,100', '1215.5,40', '1216.0,100', '1216.5,100'].join('\n'),
    'lya_obs.tsv',
  );
  assert.ok(waveTable);
  const waveSpec = spectrumTableToIonSpectrum(waveTable);
  assert.equal(waveSpec.label, 'lya_obs');
  assert.ok(Math.abs(waveSpec.wavelengthA - 1215.75) < 0.01);
  assert.equal(waveSpec.noisy.length, 4);
  // Flux > 1.5 should be auto-normalized near 1.0
  assert.ok(waveSpec.noisy[0] > 0.9 && waveSpec.noisy[0] <= 1.05);

  // Nanometer axis converts x10 to Angstroms, keeping wavelengthA and EW accurate
  const nmTable = parseSpectrumTableText(
    ['wavelength_nm,flux', '121.50,1.0', '121.55,0.4', '121.60,1.0', '121.65,1.0'].join('\n'),
    'lya_nm.csv',
  );
  assert.ok(nmTable);
  const nmSpec = spectrumTableToIonSpectrum(nmTable);
  assert.ok(Math.abs(nmSpec.wavelengthA - 1215.75) < 0.01, `expected ~1215.75 A, got ${nmSpec.wavelengthA}`);

  // Micron axis converts x10,000 to Angstroms (matches Angstrom EW identically)
  const angTable = parseSpectrumTableText(
    ['wavelength (A),flux', '12150,1.0', '12155,0.4', '12160,1.0', '12165,1.0'].join('\n'),
    'nir_ang.csv',
  );
  const umTable = parseSpectrumTableText(
    ['wavelength (um),flux', '1.2150,1.0', '1.2155,0.4', '1.2160,1.0', '1.2165,1.0'].join('\n'),
    'nir_um.csv',
  );
  const micronTable = parseSpectrumTableText(
    ['lambda [μm],flux', '1.2150,1.0', '1.2155,0.4', '1.2160,1.0', '1.2165,1.0'].join('\n'),
    'nir_micron.csv',
  );
  assert.ok(angTable && umTable && micronTable);
  const angSpec = spectrumTableToIonSpectrum(angTable);
  const umSpec = spectrumTableToIonSpectrum(umTable);
  const micronSpec = spectrumTableToIonSpectrum(micronTable);
  assert.ok(Math.abs(umSpec.wavelengthA - 12157.5) < 0.1, `expected ~12157.5 A, got ${umSpec.wavelengthA}`);
  assert.ok(Math.abs(micronSpec.wavelengthA - 12157.5) < 0.1);
  assert.ok(
    Math.abs(umSpec.ewMilliA - angSpec.ewMilliA) / angSpec.ewMilliA < 1e-3,
    `um EW ${umSpec.ewMilliA} vs A EW ${angSpec.ewMilliA}`,
  );
});

test('R17: buildWorkspaceUrl strips toolkit/tk/ws/tab and hasExplicitWorkspaceInSearch detects explicit workspace params', () => {
  const fromToolkit = buildWorkspaceUrl(
    'fits',
    'http://127.0.0.1:19160/?toolkit=cloudy&tk=radex&ws=studio&tab=spectra&theme=dark#scale=CGM',
  );
  const parsed = new URL(fromToolkit);
  assert.equal(parsed.searchParams.get('workspace'), 'fits');
  assert.equal(parsed.searchParams.get('toolkit'), null);
  assert.equal(parsed.searchParams.get('tk'), null);
  assert.equal(parsed.searchParams.get('ws'), null);
  assert.equal(parsed.searchParams.get('tab'), null);
  assert.equal(parsed.searchParams.get('theme'), 'dark');
  assert.equal(parsed.hash, '#scale=CGM');

  assert.equal(hasExplicitWorkspaceInSearch('?workspace=cgm'), true);
  assert.equal(hasExplicitWorkspaceInSearch('?ws=2d-maps'), true);
  assert.equal(hasExplicitWorkspaceInSearch('?tab=spectra'), true);
  assert.equal(hasExplicitWorkspaceInSearch('?workspace=unknown'), false);
  assert.equal(hasExplicitWorkspaceInSearch('?theme=dark'), false);
  assert.equal(hasExplicitWorkspaceInSearch(''), false);
});

test('R17: parseToolkitFromSearch, buildToolkitUrl, resolveEffectiveSplitLayout, and isSplitViewActive', () => {
  assert.equal(parseToolkitFromSearch('?toolkit=cloudy'), 'cloudy');
  assert.equal(parseToolkitFromSearch('?tk=cloudy'), 'cloudy');
  assert.equal(parseToolkitFromSearch('?workspace=fits'), null);

  const tkUrl = buildToolkitUrl(
    'cloudy',
    'http://127.0.0.1:19160/?workspace=fits&ws=studio&tab=cgm&popout=1&tk=old&theme=light#obj=tng50_0',
  );
  const parsedTk = new URL(tkUrl);
  assert.equal(parsedTk.searchParams.get('toolkit'), 'cloudy');
  assert.equal(parsedTk.searchParams.get('workspace'), null);
  assert.equal(parsedTk.searchParams.get('ws'), null);
  assert.equal(parsedTk.searchParams.get('tab'), null);
  assert.equal(parsedTk.searchParams.get('popout'), null);
  assert.equal(parsedTk.searchParams.get('tk'), null);
  assert.equal(parsedTk.searchParams.get('theme'), 'light');
  assert.equal(parsedTk.hash, '#obj=tng50_0');

  assert.equal(resolveEffectiveSplitLayout('cgm', '3d'), '3d');
  assert.equal(resolveEffectiveSplitLayout('cgm', 'split'), 'split');
  assert.equal(resolveEffectiveSplitLayout('cgm', 'spectra'), '3d');
  assert.equal(resolveEffectiveSplitLayout('spectra', '3d'), 'spectra');
  assert.equal(resolveEffectiveSplitLayout('spectra', 'split'), 'spectra');
  assert.equal(resolveEffectiveSplitLayout('fits', 'split'), 'split');
  assert.equal(resolveEffectiveSplitLayout('studio', '3d'), '3d');

  assert.equal(isSplitViewActive('cgm', 'split'), true);
  assert.equal(isSplitViewActive('cgm', '3d'), false);
  assert.equal(isSplitViewActive('fits', 'split'), false);
  assert.equal(isSplitViewActive('spectra', 'split'), false);
});

test('R17: syncWorkspaceToUrl, syncToolkitToUrl, and popOutToolkit support pushState/replaceState and safe window.open', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const calls: Array<{ method: 'push' | 'replace'; state: unknown; url: string }> = [];
  const fakeWin: { opener: unknown } = { opener: { parentSentinel: true } };
  const locationObj = {
    href: 'http://127.0.0.1:19160/?theme=dark',
  };

  (globalThis as { window?: unknown }).window = {
    location: locationObj,
    history: {
      state: { initial: true },
      replaceState: (state: unknown, _title: string, url: string) => {
        calls.push({ method: 'replace', state, url });
        locationObj.href = url;
      },
      pushState: (state: unknown, _title: string, url: string) => {
        calls.push({ method: 'push', state, url });
        locationObj.href = url;
      },
    },
    open: () => fakeWin,
  };

  try {
    syncWorkspaceToUrl('fits', { pushState: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'push');
    assert.equal(new URL(calls[0].url).searchParams.get('workspace'), 'fits');

    syncWorkspaceToUrl('spectra');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].method, 'replace');
    assert.equal(new URL(calls[1].url).searchParams.get('workspace'), 'spectra');

    syncToolkitToUrl('cloudy', { pushState: true });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].method, 'push');
    assert.equal(new URL(calls[2].url).searchParams.get('toolkit'), 'cloudy');
    assert.equal(new URL(calls[2].url).searchParams.get('workspace'), null);

    syncToolkitToUrl(null, { pushState: true });
    assert.equal(calls.length, 4);
    assert.equal(calls[3].method, 'push');
    assert.equal(new URL(calls[3].url).searchParams.get('toolkit'), null);

    const router = new WorkspaceRouter({ initialWorkspace: 'cgm', autoConnect: false });
    router.setActive('studio', { pushState: true });
    assert.equal(calls.length, 5);
    assert.equal(calls[4].method, 'push');
    assert.equal(new URL(calls[4].url).searchParams.get('workspace'), 'studio');
    // Setting the already-active workspace must not push a duplicate history entry
    router.setActive('studio', { pushState: true });
    assert.equal(calls.length, 5);

    const popped = router.popOutToolkit('cloudy');
    assert.equal(popped.opened, true);
    assert.equal(fakeWin.opener, null);
    assert.equal(new URL(popped.url).searchParams.get('toolkit'), 'cloudy');
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('R33: parsePopoutWindowFromSearch, resolvePopoutWindowRoute, and buildMainWindowUrl strip window=', () => {
  assert.equal(parsePopoutWindowFromSearch('?popout=1&window=docs-portal'), 'docs-portal');
  assert.equal(parsePopoutWindowFromSearch('?popout=1&window=%20Toolkit-Cloudy%20'), 'toolkit-cloudy');
  assert.equal(parsePopoutWindowFromSearch('?popout=1'), null);

  assert.deepEqual(resolvePopoutWindowRoute('docs-portal'), { kind: 'docs' });
  assert.deepEqual(resolvePopoutWindowRoute('terminal-workbench'), { kind: 'terminal' });
  assert.deepEqual(resolvePopoutWindowRoute('toolkit-cloudy'), { kind: 'toolkit', toolkitId: 'cloudy' });
  assert.deepEqual(resolvePopoutWindowRoute('pyneb'), { kind: 'toolkit', toolkitId: 'pyneb' });
  assert.deepEqual(resolvePopoutWindowRoute('voigt-lab'), { kind: 'lab', labId: 'voigt-lab' });
  assert.deepEqual(resolvePopoutWindowRoute('custom-1'), { kind: 'unknown', windowId: 'custom-1' });

  const mainUrl = buildMainWindowUrl(
    'http://127.0.0.1:19160/?popout=1&window=docs-portal&toolkit=cloudy&live_token=secret&code=abc&theme=dark#s=1',
  );
  const parsed = new URL(mainUrl);
  assert.equal(parsed.searchParams.get('popout'), null);
  assert.equal(parsed.searchParams.get('window'), null);
  assert.equal(parsed.searchParams.get('toolkit'), null);
  assert.equal(parsed.searchParams.get('live_token'), null);
  assert.equal(parsed.searchParams.get('code'), null);
  assert.equal(parsed.searchParams.get('theme'), 'dark');
  assert.equal(parsed.hash, '#s=1');
});

test('R18: popOut and popOutToolkit treat WebView2 null return as opened in Tauri runtime without blocking browser detection', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    const router = new WorkspaceRouter({ initialWorkspace: 'cgm', autoConnect: false });

    // 1. Standard browser: window.open returning null means pop-up blocked.
    (globalThis as { window?: unknown }).window = {
      location: {
        href: 'http://127.0.0.1:8787/',
        protocol: 'http:',
        hostname: '127.0.0.1',
        search: '',
        hash: '',
      },
      open: () => null,
    };
    assert.equal(router.popOut('spectra').opened, false);
    assert.equal(router.popOutToolkit('cloudy').opened, false);

    // 2. Windows WebView2 Tauri runtime (http://tauri.localhost + __TAURI_INTERNALS__):
    //    window.open returns null synchronously due to wry GetDeferral, but pop-out opens.
    (globalThis as { window?: unknown }).window = {
      __TAURI_INTERNALS__: {},
      location: {
        href: 'http://tauri.localhost/',
        protocol: 'http:',
        hostname: 'tauri.localhost',
        search: '',
        hash: '',
      },
      open: () => null,
    };
    const wsRes = router.popOut('spectra');
    assert.equal(wsRes.opened, true);
    assert.equal(new URL(wsRes.url).searchParams.get('workspace'), 'spectra');
    assert.equal(new URL(wsRes.url).searchParams.get('popout'), '1');

    const tkRes = router.popOutToolkit('cloudy');
    assert.equal(tkRes.opened, true);
    assert.equal(new URL(tkRes.url).searchParams.get('toolkit'), 'cloudy');

    // 3. Throwing window.open still reports opened: false even in Tauri runtime.
    (globalThis as { window?: unknown }).window = {
      __TAURI_INTERNALS__: {},
      location: {
        href: 'http://tauri.localhost/',
        protocol: 'http:',
        hostname: 'tauri.localhost',
        search: '',
        hash: '',
      },
      open: () => {
        throw new Error('blocked');
      },
    };
    assert.equal(router.popOut('spectra').opened, false);
    assert.equal(router.popOutToolkit('cloudy').opened, false);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});
