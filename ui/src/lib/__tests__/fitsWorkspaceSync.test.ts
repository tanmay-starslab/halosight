import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  buildLive2DMapRequest,
  formatMapUnitAscii,
  formatMapUnitUnicode,
  isIon2DField,
  isMap2DFieldId,
  Live2DSyncController,
  MAP_2D_AXES,
  MAP_2D_FIELDS,
  mapIonToStoreField,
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
    unsyncedStoreField: null,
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
  // No proxy quantities (audit c4 edge-2d-spectra finding 6).
  assert.equal(mapStoreFieldTo2DField('EM'), null);
  assert.equal(mapStoreFieldTo2DField('Mach'), null);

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
  assert.ok(src.includes('hideExportFitsButton: true'), 'FitsWorkspace must hide duplicate toolbar Export FITS button');
  assert.ok(src.includes("changed.has('engineMode')"), 'FitsWorkspace must refresh when engineMode changes');
  assert.ok(!src.includes("st.engineMode === 'rust-local' || Boolean(obj.hdf5Path)"), 'FitsWorkspace must not misclassify catalog galaxies as local snapshots in rust-local mode');
});

test('formatMapUnitAscii converts Unicode display units into strict 7-bit FITS ASCII', () => {
  assert.equal(formatMapUnitAscii('log₁₀(cm⁻²)'), 'log10(cm^-2)');
  assert.equal(formatMapUnitAscii('log₁₀(Z/Z☉)'), 'log10(Z/Zsun)');
  assert.equal(formatMapUnitAscii('log₁₀(K cm⁻³)'), 'log10(K cm^-3)');
  assert.equal(formatMapUnitAscii('km/s'), 'km/s');
  assert.equal(formatMapUnitAscii(''), 'dimensionless');
  for (const field of MAP_2D_FIELDS) {
    const ascii = formatMapUnitAscii(field.unit);
    assert.ok(/^[\x20-\x7e]+$/.test(ascii), `Expected strict 7-bit ASCII for ${field.id}, got ${ascii}`);
  }
});

test('mapIonToStoreField maps Spectra ions/labels to 3D FieldId', () => {
  assert.equal(mapIonToStoreField('OVI_1032'), 'OVI');
  assert.equal(mapIonToStoreField('O VI'), 'OVI');
  assert.equal(mapIonToStoreField('HI_1216'), 'HI');
  assert.equal(mapIonToStoreField('MgII_2796'), 'MgII');
  assert.equal(mapIonToStoreField('CIV_1548'), 'CIV');
  assert.equal(mapIonToStoreField('NeVIII_770'), 'NeVIII');
  assert.equal(mapIonToStoreField('OVII_21.6'), 'OVII');
  assert.equal(mapIonToStoreField('OVIII_18.97'), 'OVIII');
  assert.equal(mapIonToStoreField('SiIV_1394'), null);
});

test('projectRayTo2DMap returns 2D projected impact radius and ray trajectory across XY/XZ/YZ', () => {
  const ray = { impactB: 0.5, azimuthDeg: 0, inclinationDeg: 60 };
  const xy = projectRayTo2DMap(ray, 'xy');
  assert.ok(Math.abs(xy.bProjNorm - Math.hypot(xy.nx, xy.ny)) < 1e-9);
  assert.ok(Math.abs(xy.bProjNorm) < 1e-6, 'At az=0, inc=60, closest approach projects to center in XY');
  assert.ok(Math.hypot(xy.dirX, xy.dirY) > 0.9, '3D ray trajectory lies in XY plane at az=0');
  assert.ok(Math.hypot(xy.endNx - xy.startNx, xy.endNy - xy.startNy) > 1.5);

  const xz = projectRayTo2DMap(ray, 'xz');
  assert.ok(Math.abs(xz.bProjNorm - 0.5) < 1e-6);
  assert.ok(Math.abs(xz.bProjNorm - Math.hypot(xz.nx, xz.ny)) < 1e-9);

  // resolveBackendMapIdentity must not label built-in demo snapshots as live-backend even if isLocalSnapshot is true
  const demoSnap = resolveBackendMapIdentity({ id: 'native-0', name: 'Local' }, 'demo-cgm-halo', true);
  assert.equal(demoSnap.dataSource, 'backend-demo');
});

test('SpectraPane & Observatory2DInspector parity checks for audit37 fixes', () => {
  const spectraSrc = readFileSync(resolve(process.cwd(), 'src/components/SpectraPane.ts'), 'utf8');
  assert.ok(spectraSrc.includes("c.uvLsf ?? ''"), 'SpectraPane must include uvLsf in cast & LSF keys');
  assert.ok(spectraSrc.includes('!hasTabulatedUvLsf'), 'SpectraPane must not overwrite COS tabulated LSF with Gaussian reconvolution');
  assert.ok(spectraSrc.includes('setObservedRedshift(state.activeObject.redshift)'), 'SpectraPane must sync zObs on activeObject switch');
  assert.ok(spectraSrc.includes('Number.isFinite(obsZ) ? obsZ'), 'SpectraPane must preserve explicit zObs = 0');

  const obsSrc = readFileSync(resolve(process.cwd(), 'src/components/Observatory2DInspector.ts'), 'utf8');
  assert.ok(obsSrc.includes('toNormAndPix(ev, true)'), 'Observatory2DInspector must clamp out-of-bounds drag releases');
  assert.ok(obsSrc.includes('formatMapUnitAscii('), 'Observatory2DInspector must export strict ASCII BUNIT');
  assert.ok(obsSrc.includes("map?.pvSource === 'none'"), 'Observatory2DInspector must block bogus PV requests on 2D FITS');
  assert.ok(obsSrc.includes("source_mode: 'snapshot'"), 'Observatory2DInspector must route 2D projection PV slits to snapshot mode');
  assert.ok(obsSrc.includes('st.transfer.colormap'), 'Observatory2DInspector PV diagram must honor active store colormap');
});

test('hosted entropy K map is labelled in keV cm^2 (#1496: K = k_B T n_e^(-2/3) in keV cm^2, as the catalog)', async () => {
  const { MAP_2D_FIELD_BY_ID } = await import('../fitsFieldMeta');
  assert.equal(MAP_2D_FIELD_BY_ID.K.unit, 'log₁₀(keV cm²)');
});

test('fitsWorkspaceSync helpers handle null, missing, and non-finite inputs safely', () => {
  assert.equal(formatMapUnitUnicode(null as unknown as string), '');
  assert.equal(formatMapUnitUnicode(undefined as unknown as string), '');
  assert.equal(formatMapUnitAscii(null as unknown as string), 'dimensionless');
  assert.equal(formatMapUnitAscii(undefined as unknown as string), 'dimensionless');
  assert.equal(mapIonToStoreField(null as unknown as string), null);
  assert.equal(mapIonToStoreField(undefined as unknown as string), null);
  assert.equal(isMap2DFieldId({ toString: null } as unknown as string), false);
  assert.equal(isMap2DFieldId('__proto__'), false);
  assert.equal(isIon2DField(null as unknown as string), false);
  assert.equal(isIon2DField(undefined as unknown as string), false);

  const req = buildLive2DMapRequest(
    'bogus' as unknown as 'nH',
    'zz' as unknown as 'xy',
    undefined,
    Number.NaN,
    Number.NaN,
    false,
    undefined,
    '   ',
    undefined,
    Number.NaN,
  );
  assert.equal(req.field, 'nH');
  assert.equal(req.view, 'xy');
  assert.equal(req.n_pix, 256);
  assert.equal(req.width_rvir, 2.0);
  assert.equal('model' in req, false);

  const idNull = resolveBackendMapIdentity(
    null as unknown as { id: string; name: string },
    '   ',
    false,
  );
  assert.equal(idNull.dataSource, 'backend-demo');
  assert.equal(idNull.displayObjectName, 'Unknown Object (Backend Demo)');
  assert.equal(idNull.snapshotName, null);

  const rayNull = projectRayTo2DMap(null as unknown as { impactB: number; azimuthDeg: number; inclinationDeg: number }, 'xy');
  assert.equal(rayNull.bNorm, 0);
  assert.equal(rayNull.inBounds, true);
  assert.ok(Number.isFinite(rayNull.nx) && Number.isFinite(rayNull.ny));

  const rayOverflow = projectRayTo2DMap(
    { impactB: 0.5, azimuthDeg: 90, inclinationDeg: 90 },
    'xy',
    1e308,
    1e-308,
  );
  assert.equal(Number.isFinite(rayOverflow.bNorm), true);
  assert.equal(rayOverflow.bNorm, 0.5);
});

test('Live2DSyncController stale async request guards, subscriptions, and dispose cleanup', () => {
  const ctrl = new Live2DSyncController(null as unknown as 'OVI', 'bad' as unknown as 'xy');
  assert.deepEqual(ctrl.getSnapshot(), {
    syncWith3D: true,
    axis: 'xy',
    field: 'OVI',
    loadedFitsPath: null,
    dataSource: 'procedural-fallback',
    unsyncedStoreField: null,
  });

  // Malformed mutations are safely ignored
  ctrl.onFitsLoaded('   ');
  assert.equal(ctrl.getSnapshot().loadedFitsPath, null);
  assert.equal(ctrl.isLiveSynced(), true);
  assert.deepEqual(ctrl.setAxis('invalid' as unknown as 'xy'), {
    changed: false,
    returnedFromFits: false,
    shouldFetch: false,
  });
  assert.deepEqual(ctrl.setField('__proto__' as unknown as 'nH'), {
    changed: false,
    returnedFromFits: false,
    shouldFetch: false,
  });
  ctrl.setDataSource('not-a-source' as unknown as 'live-backend');
  assert.equal(ctrl.getSnapshot().dataSource, 'procedural-fallback');
  assert.deepEqual(ctrl.onStoreFieldChanged(null as unknown as 'HI'), {
    changed: false,
    shouldFetch: false,
  });

  // Monotonic request tokens invalidate superseded async fetches
  const t1 = ctrl.beginRequest();
  assert.equal(ctrl.isRequestCurrent(t1), true);
  const t2 = ctrl.beginRequest();
  assert.equal(ctrl.isRequestCurrent(t1), false);
  assert.equal(ctrl.isRequestCurrent(t2), true);

  ctrl.setAxis('xz');
  assert.equal(ctrl.isRequestCurrent(t2), false);

  const t3 = ctrl.beginRequest();
  ctrl.onFitsLoaded('obs.fits');
  assert.equal(ctrl.isRequestCurrent(t3), false);

  const t4 = ctrl.beginRequest();
  ctrl.invalidateRequests();
  assert.equal(ctrl.isRequestCurrent(t4), false);

  // Subscriptions: idempotent unsubscribe, throwing listener isolation, unsubscribe-during-emit
  const seen: string[] = [];
  let unsubB: () => void = () => {};
  const unsubA = ctrl.subscribe((snap) => {
    seen.push(`A:${snap.field}`);
    unsubB();
  });
  unsubB = ctrl.subscribe((snap) => {
    seen.push(`B:${snap.field}`);
  });
  const unsubThrow = ctrl.subscribe(() => {
    throw new Error('listener boom');
  });

  ctrl.toggleSyncWith3D('HI');
  assert.deepEqual(seen, ['A:HI']);
  unsubA();
  unsubA(); // idempotent
  unsubThrow();

  const afterUnsub: string[] = [];
  ctrl.subscribe((snap) => {
    afterUnsub.push(`${snap.field}:${snap.unsyncedStoreField ?? 'synced'}`);
  });
  // Unsynced 3D field notifies subscribers without claiming a map field change / fetch
  assert.deepEqual(ctrl.onStoreFieldChanged('EM'), { changed: false, shouldFetch: false });
  assert.deepEqual(afterUnsub, ['HI:EM']);

  const t5 = ctrl.beginRequest();
  const disposedSnap = ctrl.getSnapshot();
  ctrl.dispose();
  assert.equal(ctrl.isRequestCurrent(t5), false);
  assert.equal(ctrl.beginRequest(), 0);
  assert.equal(ctrl.isRequestCurrent(0), false);
  assert.deepEqual(ctrl.setField('T'), { changed: false, returnedFromFits: false, shouldFetch: false });
  assert.deepEqual(ctrl.setAxis('yz'), { changed: false, returnedFromFits: false, shouldFetch: false });
  ctrl.setDataSource('live-backend');
  ctrl.onFitsLoaded('post-dispose.fits');
  assert.deepEqual(ctrl.toggleSyncWith3D('OVI'), {
    syncWith3D: disposedSnap.syncWith3D,
    returnedFromFits: false,
    shouldFetch: false,
  });
  assert.deepEqual(ctrl.onStoreFieldChanged('OVI'), { changed: false, shouldFetch: false });
  assert.deepEqual(ctrl.getSnapshot(), disposedSnap);
  assert.deepEqual(afterUnsub, ['HI:EM']);

  const postDispose: string[] = [];
  const noopUnsub = ctrl.subscribe(() => postDispose.push('should-not-fire'));
  ctrl.setAxis('yz');
  noopUnsub();
  assert.deepEqual(postDispose, []);
});
