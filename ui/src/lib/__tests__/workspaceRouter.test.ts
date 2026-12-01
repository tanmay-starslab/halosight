import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildWorkspaceUrl,
  normalizeWorkspaceId,
  parseWorkspaceFromSearch,
  sanitizeSyncPayload,
  WORKSPACE_SYNC_CHANNEL,
  WorkspaceRouter,
  type BroadcastChannelLike,
  type WorkspaceSyncPayload,
} from '../../state/workspaceRouter';
import {
  classifyDroppedFile,
  isSupportedDroppedFile,
  parseSimpleFits2D,
  parseSpectrumTableText,
  pickPrimaryDroppedFile,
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

test('normalizeWorkspaceId & parseWorkspaceFromSearch handle canonical ids, aliases, and fallbacks', () => {
  assert.equal(normalizeWorkspaceId('cgm'), 'cgm');
  assert.equal(normalizeWorkspaceId('FITS'), 'fits');
  assert.equal(normalizeWorkspaceId('spectra'), 'spectra');
  assert.equal(normalizeWorkspaceId('studio'), 'studio');
  assert.equal(normalizeWorkspaceId('2d'), 'fits');
  assert.equal(normalizeWorkspaceId('1d'), 'spectra');
  assert.equal(normalizeWorkspaceId('labs'), 'studio');
  assert.equal(normalizeWorkspaceId('invalid'), null);

  assert.equal(parseWorkspaceFromSearch('?workspace=fits'), 'fits');
  assert.equal(parseWorkspaceFromSearch('?theme=light&workspace=spectra'), 'spectra');
  assert.equal(parseWorkspaceFromSearch('?ws=studio'), 'studio');
  assert.equal(parseWorkspaceFromSearch('?workspace=unknown'), 'cgm');
  assert.equal(parseWorkspaceFromSearch(''), 'cgm');
});

test('buildWorkspaceUrl preserves existing query parameters and hash fragment', () => {
  const url = buildWorkspaceUrl('fits', 'http://127.0.0.1:19160/?theme=light#scale=CGM&obj=tng50_0');
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('workspace'), 'fits');
  assert.equal(parsed.searchParams.get('theme'), 'light');
  assert.equal(parsed.hash, '#scale=CGM&obj=tng50_0');

  const updated = buildWorkspaceUrl('spectra', url);
  const parsed2 = new URL(updated);
  assert.equal(parsed2.searchParams.get('workspace'), 'spectra');
  assert.equal(parsed2.searchParams.get('theme'), 'light');
  assert.equal(parsed2.hash, '#scale=CGM&obj=tng50_0');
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
