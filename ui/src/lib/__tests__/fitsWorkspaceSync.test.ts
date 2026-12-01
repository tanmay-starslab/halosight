import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  buildLive2DMapRequest,
  formatMapUnitUnicode,
  Live2DSyncController,
  MAP_2D_AXES,
  MAP_2D_FIELDS,
  mapStoreFieldTo2DField,
  projectRayTo2DMap,
  resolveBackendMapIdentity,
} from '../fitsWorkspaceSync';

test('Live2DSyncController starts synced to 3D with XY projection and tracks store field updates', () => {
  const ctrl = new Live2DSyncController('OVI', 'xy');
  assert.equal(ctrl.isLiveSynced(), true);
  assert.deepEqual(ctrl.getSnapshot(), {
    syncWith3D: true,
    axis: 'xy',
    field: 'OVI',
    loadedFitsPath: null,
    dataSource: 'procedural-fallback',
  });

  // Changing 3D field while synced updates 2D field and triggers fetch
  const fieldRes = ctrl.onStoreFieldChanged('T');
  assert.deepEqual(fieldRes, { changed: true, shouldFetch: true });
  assert.equal(ctrl.getSnapshot().field, 'T');

  // Same field again does not re-fetch
  assert.deepEqual(ctrl.onStoreFieldChanged('T'), { changed: false, shouldFetch: false });
});

test('Live2DSyncController handles projection axis switching (xy / xz / yz)', () => {
  assert.deepEqual(
    MAP_2D_AXES.map((a) => [a.id, a.label]),
    [
      ['xy', 'XY (Face-On)'],
      ['xz', 'XZ (Edge-On)'],
      ['yz', 'YZ (Side)'],
    ],
  );

  const ctrl = new Live2DSyncController('nH', 'xy');
  assert.deepEqual(ctrl.setAxis('xz'), {
    changed: true,
    returnedFromFits: false,
    shouldFetch: true,
  });
  assert.equal(ctrl.getSnapshot().axis, 'xz');

  assert.deepEqual(ctrl.setAxis('yz'), {
    changed: true,
    returnedFromFits: false,
    shouldFetch: true,
  });
  assert.equal(ctrl.getSnapshot().axis, 'yz');

  // Selecting the same axis is a no-op
  assert.deepEqual(ctrl.setAxis('yz'), {
    changed: false,
    returnedFromFits: false,
    shouldFetch: false,
  });
});

test('Live2DSyncController pauses 3D sync on local FITS load and returns to live 3D sync on toggle', () => {
  const ctrl = new Live2DSyncController('HI', 'xy');
  ctrl.onFitsLoaded('ngc4258_jwst.fits');

  assert.equal(ctrl.isLiveSynced(), false);
  assert.equal(ctrl.getSnapshot().loadedFitsPath, 'ngc4258_jwst.fits');
  assert.equal(ctrl.getSnapshot().dataSource, 'local-fits');

  // Store field changes must NOT overwrite a loaded local FITS image
  assert.deepEqual(ctrl.onStoreFieldChanged('OVI'), { changed: false, shouldFetch: false });

  // Clicking Live 3D Sync while viewing a local FITS file returns to live 3D projection immediately
  const toggleRes = ctrl.toggleSyncWith3D('OVI');
  assert.deepEqual(toggleRes, {
    syncWith3D: true,
    returnedFromFits: true,
    shouldFetch: true,
  });
  assert.equal(ctrl.isLiveSynced(), true);
  assert.equal(ctrl.getSnapshot().loadedFitsPath, null);
  assert.equal(ctrl.getSnapshot().field, 'OVI');

  // Clicking Live 3D Sync again pauses sync without clearing map
  const pauseRes = ctrl.toggleSyncWith3D('OVI');
  assert.deepEqual(pauseRes, {
    syncWith3D: false,
    returnedFromFits: false,
    shouldFetch: false,
  });
  assert.equal(ctrl.isLiveSynced(), false);
});

test('buildLive2DMapRequest & mapStoreFieldTo2DField map 3D fields to backend /api/maps/render payloads', () => {
  assert.equal(mapStoreFieldTo2DField('nH'), 'nH');
  assert.equal(mapStoreFieldTo2DField('HI'), 'HI');
  assert.equal(mapStoreFieldTo2DField('OVI'), 'OVI');
  assert.equal(mapStoreFieldTo2DField('T'), 'T');
  assert.equal(mapStoreFieldTo2DField('Z'), 'Z');
  assert.equal(mapStoreFieldTo2DField('Pth'), 'Pth');
  assert.equal(mapStoreFieldTo2DField('EM'), 'OVII');
  assert.equal(mapStoreFieldTo2DField('Mach'), 'velsigma_los');

  const colReq = buildLive2DMapRequest('HI', 'xy', 'CGM');
  assert.equal(colReq.field, 'HI');
  assert.equal(colReq.method, 'column');
  assert.equal(colReq.view, 'xy');
  assert.equal(colReq.scale, 'CGM');
  assert.equal(colReq.demo_scale, 'cgm');

  const velReq = buildLive2DMapRequest('vel_los', 'xz', 'ICM');
  assert.equal(velReq.field, 'vel_los');
  assert.equal(velReq.method, 'weighted');
  assert.equal(velReq.view, 'xz');
  assert.equal(velReq.scale, 'ICM');
  assert.equal(velReq.demo_scale, 'icm');

  // Local HDF5 snapshots omit demo_scale so the backend renders the loaded snapshot
  const localReq = buildLive2DMapRequest('OVI', 'xy', 'CGM', 256, 2.0, true);
  assert.equal(localReq.demo_scale, undefined);

  assert.ok(MAP_2D_FIELDS.length >= 10, 'expanded 2D Maps field catalog must cover backend fields');
  assert.equal(formatMapUnitUnicode('log10(cm^-2)'), 'log₁₀(cm⁻²)');
});

test('resolveBackendMapIdentity prevents mislabeling demo or stale snapshots as catalog objects', () => {
  const catalogObj = { id: 'tng50_0', name: 'TNG50-1 Halo 0' };
  const demoId = resolveBackendMapIdentity(catalogObj, 'demo-cgm-halo', false);
  assert.equal(demoId.dataSource, 'backend-demo');
  assert.equal(demoId.displayObjectName, 'demo-cgm-halo (Demo)');

  const exactId = resolveBackendMapIdentity(catalogObj, 'TNG50-1 Halo 0', false);
  assert.equal(exactId.dataSource, 'live-backend');
  assert.equal(exactId.displayObjectName, 'TNG50-1 Halo 0');

  const localId = resolveBackendMapIdentity(
    { id: 'native-0', name: 'Local HDF5', hdf5Path: '/data/snap_099.hdf5' },
    'snap_099.hdf5',
    true,
  );
  assert.equal(localId.dataSource, 'live-backend');
  assert.equal(localId.displayObjectName, 'snap_099.hdf5');
});

test('projectRayTo2DMap projects the orthogonal ray impact vector and normalizes by map half-extent', () => {
  // At azimuth=0°, inclination=60°, ray direction is in the XY plane so the orthogonal
  // impact vector from api/client.ts lies purely along +Z: (0, 0, b).
  const xy = projectRayTo2DMap({ impactB: 0.5, azimuthDeg: 0, inclinationDeg: 60 }, 'xy');
  assert.ok(Math.abs(xy.nx) < 1e-6);
  assert.ok(Math.abs(xy.ny) < 1e-6);
  assert.equal(xy.bNorm, 0.5);
  assert.equal(xy.inBounds, true);

  const xz = projectRayTo2DMap({ impactB: 0.5, azimuthDeg: 0, inclinationDeg: 60 }, 'xz');
  assert.ok(Math.abs(xz.nx) < 1e-6);
  assert.ok(Math.abs(xz.ny - 0.5) < 1e-6);
  assert.equal(xz.inBounds, true);

  // At azimuth=90°, inclination=90°, ray is along +Z so orthogonal impact vector is (-b, 0, 0)
  const xy90 = projectRayTo2DMap({ impactB: 0.6, azimuthDeg: 90, inclinationDeg: 90 }, 'xy');
  assert.ok(Math.abs(xy90.nx - -0.6) < 1e-6);
  assert.ok(Math.abs(xy90.ny) < 1e-6);
  assert.equal(xy90.inBounds, true);

  // ICM cluster box half-extent (4000 kpc) larger than map half-extent (1000 kpc):
  // impactB=0.5 -> bKpc=2000 -> bNorm=2.0 -> off-map (inBounds=false, not clamped inside map)
  const offMap = projectRayTo2DMap(
    { impactB: 0.5, azimuthDeg: 90, inclinationDeg: 90 },
    'xy',
    4000,
    1000,
  );
  assert.ok(Math.abs(offMap.bNorm - 2.0) < 1e-6);
  assert.ok(Math.abs(offMap.nx - -2.0) < 1e-6);
  assert.equal(offMap.inBounds, false);
});

test('FitsWorkspace wires enablePvSlit: true, pvPanelEl, backend /api/maps/render, and AbortController cleanup', () => {
  const fitsWsPath = resolve(process.cwd(), 'src/components/FitsWorkspace.ts');
  const src = readFileSync(fitsWsPath, 'utf8');

  assert.ok(src.includes('enablePvSlit: true'), 'FitsWorkspace must enable PV slit extraction');
  assert.ok(src.includes('this.inspector.pvPanelEl'), 'FitsWorkspace must mount inspector.pvPanelEl');
  assert.ok(src.includes('/api/maps/render'), 'FitsWorkspace must fetch live backend 2D projections');
  assert.ok(src.includes('new AbortController()'), 'FitsWorkspace must use AbortController for live fetches');
  assert.ok(src.includes('++this.fetchGen'), 'FitsWorkspace must guard stale fetches with a monotonic generation counter');
  assert.ok(src.includes('this.fetchAbort?.abort()'), 'FitsWorkspace destroy() must abort in-flight requests');
  assert.ok(src.includes('data-action="toggle-sync-3d"'), 'FitsWorkspace must render Live 3D Sync toggle');
  assert.ok(src.includes('data-slot="axis-select"'), 'FitsWorkspace must render projection axis selector');
  assert.ok(src.includes('data-action="export-png"'), 'FitsWorkspace must provide 1-click PNG export');
  assert.ok(src.includes('data-action="export-fits"'), 'FitsWorkspace must provide 1-click FITS export');
});
