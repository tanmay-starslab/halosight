import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAskAgentHandlers, type AskAgentDispatcherHost } from '../askAgentDispatcher';
import { store } from '../../state/store';
import { CATALOG_OBJECTS, TRANSFER_PRESETS } from '../../data/catalog';
import type { HostedSightlineEntry } from '../../api/coreClient';
import type { TransferPresetId } from '../../types';

const ENTRIES: HostedSightlineEntry[] = [
  { id: 'face_b050_a000', orientation: 'face-on', b_kpc: 50, logN: { OVI: 14.6 } },
  { id: 'edge_b100_a090', orientation: 'edge-on', b_kpc: 100, logN: { OVI: 14.1 } },
];

function makeHost() {
  const selected: string[] = [];
  const tab = { current: 'spectra' };
  const host = {
    spectra: {
      el: {},
      getActiveAnalysisCatalogEntries: () => ENTRIES,
      hasHostedSightline: (sid: string) => ENTRIES.some((e) => e.id === sid),
      selectHostedSightline: ({ sid }: { sid?: string }) => {
        selected.push(sid ?? '');
        if (sid && ENTRIES.some((e) => e.id === sid)) store.selectSightline(sid);
      },
    },
    viewport: { setCameraPreset: () => {} },
    getActiveRightTab: () => tab.current,
    setActiveRightTab: (_el: unknown, t: string) => void (tab.current = t),
    showToast: () => {},
  } as unknown as AskAgentDispatcherHost;
  return { host, selected, tab };
}

/** Top-level store keys whose JSON differs between two states. */
function diffKeys(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  return Object.keys({ ...a, ...b }).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/** Everything the snapshot promises to restore, read through public store APIs. */
function observable() {
  const st = store.get();
  return {
    objectId: st.activeObject.id,
    scale: st.activeScale,
    sid: store.getSelectedSightlineId(),
    custom: store.isCustomRayActive(),
    matchNearest: store.shouldMatchNearestSightline(),
    ray: { ...st.ray },
    spectraControls: { ...st.spectraControls },
    transfer: { ...st.transfer },
    layoutMode: st.layoutMode,
    renderMode: st.renderMode,
    activeField: st.activeField,
    activeEmissionLine: st.activeEmissionLine,
  };
}

const remote = (o: (typeof CATALOG_OBJECTS)[number]) => !o.hdf5Path && !o.id.startsWith('native-');

describe('snapshotAskState', () => {
  it('restores object, sightline, instrument, transfer and view after several tool calls', async () => {
    const a = CATALOG_OBJECTS.find((o) => remote(o) && o.scale === 'CGM')!;
    const b = CATALOG_OBJECTS.find((o) => remote(o) && o.scale !== a.scale)!;
    assert.ok(a && b, 'catalog has remote objects on two scales');
    store.selectObject(a);
    store.selectSightline('face_b050_a000', { impactB: 0.3, azimuthDeg: 10, inclinationDeg: 70 });
    store.updateSpectraControls({ rUV: 20000, snr: 30 });
    store.patch({ layoutMode: 'spectra', renderMode: 'volume', searchQuery: 'tng', zoomHalfExtent: 123 });
    const before = observable();
    const beforeAll = JSON.parse(JSON.stringify(store.get())) as Record<string, unknown>;
    assert.equal(before.sid, 'face_b050_a000');

    const { host, selected, tab } = makeHost();
    const h = createAskAgentHandlers(host);
    const snap = h.snapshotAskState();
    assert.equal(snap.changed(), false);

    const tf = Object.keys(TRANSFER_PRESETS).find((k) => k !== before.transfer.preset) as TransferPresetId;
    assert.equal((await h.handleAskToolCall('select_galaxy', { id: b.id })).ok, true);
    assert.equal((await h.handleAskToolCall('set_instrument', { R: { uv: 60000 }, snr: 50, vhw: 800 })).ok, true);
    await h.handleAskToolCall('request_sightline', { orientation: 'edge-on', b_kpc: 80, azimuth_deg: 45 });
    await h.handleAskToolCall('show_3d', { tf, mode: 'slice' });
    await h.handleAskToolCall('set_view', { tab: 'detectability' });
    assert.equal(tab.current, 'detectability');
    const after = observable();
    assert.notEqual(after.objectId, before.objectId);
    assert.notEqual(after.layoutMode, before.layoutMode);
    assert.equal(snap.changed(), true);

    const selectedBeforeRestore = selected.length;
    snap.restore();
    assert.deepEqual(observable(), before);
    assert.equal(snap.changed(), false);
    assert.equal(tab.current, 'spectra');
    // telemetry is live renderer output, not user state.
    assert.deepEqual(diffKeys(JSON.parse(JSON.stringify(store.get())), beforeAll).filter((k) => k !== 'telemetry'), []);
    assert.equal(selected.length, selectedBeforeRestore, 'after an object switch the pane catalog is stale, so only the store is used');
  });

  it('re-selects a hosted sightline through the pane when the object did not change', async () => {
    store.selectSightline('face_b050_a000');
    const before = observable();
    const { host, selected } = makeHost();
    const h = createAskAgentHandlers(host);
    const snap = h.snapshotAskState();
    await h.handleAskToolCall('select_sightline', { id: 'edge_b100_a090' });
    assert.equal(store.getSelectedSightlineId(), 'edge_b100_a090');
    snap.restore();
    assert.deepEqual(observable(), before);
    assert.equal(selected.at(-1), 'face_b050_a000');
  });

  it('restores a custom ray without inventing a sightline id', async () => {
    const a = CATALOG_OBJECTS.find((o) => remote(o) && o.scale === 'CGM')!;
    store.selectObject(a);
    store.updateRay({ impactB: 0.4, azimuthDeg: 30, inclinationDeg: 60, custom: true });
    const before = observable();
    assert.equal(before.custom, true);
    const { host } = makeHost();
    const h = createAskAgentHandlers(host);
    const snap = h.snapshotAskState();
    await h.handleAskToolCall('select_sightline', { id: 'edge_b100_a090' });
    assert.equal(store.getSelectedSightlineId(), 'edge_b100_a090');
    snap.restore();
    assert.deepEqual(observable(), before);
  });

  it('reports no change for read-only tools', async () => {
    const { host } = makeHost();
    const h = createAskAgentHandlers(host);
    const snap = h.snapshotAskState();
    await h.handleAskToolCall('list_galaxies', {});
    await h.handleAskToolCall('search_sightlines', { query: { ion: 'OVI' } });
    assert.equal(snap.changed(), false);
  });
});
