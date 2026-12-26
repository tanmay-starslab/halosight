import { unitToKpcFactor } from '../api/coreClient';
import {
  APP_VERSION,
  CATALOG_OBJECTS,
  DEFAULT_B_TURB_KMS,
  EMISSION_LINE_MAP,
  ensureFullCatalogLoaded,
} from '../data/catalog';
import { clearPinnedRef, getPinnedRef, setPinnedRef, type PinnedComparisonRef } from '../state/comparison';
import { settingsStore } from '../state/settingsStore';
import { store } from '../state/store';
import { workspaceRouter, type WorkspaceId } from '../state/workspaceRouter';
import { findFirstObjectForScale, readFavoriteIds, writeFavoriteIds } from './appOrchestration';
import type { ExportContext } from '../components/ExportModal';
import type { Viewport3D, ViewportCameraPoseInput, ViewportCameraState } from '../components/Viewport3D';
import type { CgsProjectBundle } from '../components/ProjectBundleModal';
import type { SpectraPane } from '../components/SpectraPane';
import type { SplitPane } from '../components/SplitPane';
import type { CosmicObject, LayoutMode, ScaleId, SpectraControls, SpectraViewMode, ThemeMode, UiMode } from '../types';
import {
  sanitizeLayersImport,
  sanitizeProjectBundleRay,
  sanitizeSessionRenderState,
  sanitizeSpectraControlsImport,
  sanitizeTransferImport,
} from './mainLifecycleGuards';
import { normalizeDeepLinkLabId } from './deepLinks';
import { isSupportedProjectSchemaVersion } from './projectBundle';
import { getObservatoryState, setObservatoryPreset, setObservedRedshift } from './observatories';
import { requestLayerResync } from './layerSync';
import { effectiveBandFilter, filterBySelection } from './lineSelection';
import { effectiveUvLsf } from './mapSpectraRules';
import { objectR200cKpc } from './objectFilter';
import { SPECTRA_LINE_CATALOG } from '../data/catalog';
import {
  applyWorkspaceSession,
  captureWorkspaceSession,
  isPlainRecord,
  scanObjectSafety,
  type WorkspaceSessionBundleV1,
  type WorkspaceSessionRestoreSummary,
} from './workspaceSession';

function parseFiniteSessionNumber(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || /^0[xXbBoO]/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function describeUnknownValue(val: unknown): string {
  if (typeof val === 'string') return val.slice(0, 32);
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val === null) return 'null';
  return typeof val;
}

function isFiniteVec3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

export interface SessionImportHost {
  spectra: SpectraPane;
  split: SplitPane;
  viewport?: Pick<Viewport3D, 'applyCameraPose'>;
  setActiveRightTab: (spectraEl: HTMLElement, tab: SpectraViewMode) => void;
  applyAnalysisSessionState: (spectraEl: HTMLElement, state: Record<string, unknown>) => void;
  showToast: (message: string, sub?: string) => void;
}

export async function handleImportSessionAction(
  host: SessionImportHost,
  session: Record<string, unknown>,
): Promise<void> {
  if (!isPlainRecord(session)) {
    host.showToast('Session import rejected', 'Session payload must be a JSON object.');
    return;
  }
  const safetyIssue = scanObjectSafety(session);
  if (safetyIssue === 'forbidden') {
    host.showToast('Session import rejected', 'Session payload contains forbidden prototype keys.');
    return;
  }
  if (safetyIssue === 'depth') {
    host.showToast('Session import rejected', 'Session payload exceeds maximum nesting depth.');
    return;
  }
  if (session.schema !== undefined && session.schema !== 'cgs-session') {
    host.showToast(
      'Session import rejected',
      `Unsupported session schema "${describeUnknownValue(session.schema)}". Expected "cgs-session".`,
    );
    return;
  }
  if (session.schemaVersion !== undefined && session.schemaVersion !== 1) {
    host.showToast(
      'Session import rejected',
      `Unsupported session schemaVersion "${describeUnknownValue(session.schemaVersion)}". Expected 1.`,
    );
    return;
  }

  const st = store.get();
  const patch: Partial<typeof st> = {};

  if (session.theme === 'dark' || session.theme === 'light') {
    patch.theme = session.theme as ThemeMode;
  }
  if (session.layoutMode === 'split' || session.layoutMode === '3d' || session.layoutMode === 'spectra') {
    patch.layoutMode = session.layoutMode as LayoutMode;
  }
  if (typeof session.railCollapsed === 'boolean') {
    patch.railCollapsed = session.railCollapsed;
  }
  if (Object.keys(patch).length > 0) {
    store.patch(patch);
  }

  if (typeof session.splitRatio === 'number' && Number.isFinite(session.splitRatio)) {
    const normalized = session.splitRatio > 1 ? session.splitRatio / 100 : session.splitRatio;
    host.split.setRatio(normalized, true);
  }

  if (Array.isArray(session.favorites)) {
    const boundedFavorites: string[] = [];
    const seenFavs = new Set<string>();
    for (const item of session.favorites) {
      if (typeof item !== 'string') continue;
      const clean = item.trim().slice(0, 128);
      if (!clean || seenFavs.has(clean)) continue;
      seenFavs.add(clean);
      boundedFavorites.push(clean);
      if (boundedFavorites.length >= 256) break;
    }
    writeFavoriteIds(boundedFavorites);
  }

  const reqObjId = typeof session.objectId === 'string' ? session.objectId.trim() : '';
  const reqScale =
    typeof session.scale === 'string' ? (session.scale.trim().toUpperCase() as ScaleId) : null;
  const rawPinned = session.pinnedReference;
  const reqRefId =
    isPlainRecord(rawPinned) && typeof rawPinned.id === 'string'
      ? rawPinned.id.trim()
      : '';
  const findAllObjs = () => [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
  let allObjs = findAllObjs();
  const hasObj = (id: string) =>
    allObjs.some((o) => o.id === id || o.rawId === id);
  if ((reqObjId && !hasObj(reqObjId)) || (reqRefId && !hasObj(reqRefId))) {
    try {
      await ensureFullCatalogLoaded();
    } catch {
      // Proceed with currently loaded objects if deferred catalog hydration fails.
    }
    allObjs = findAllObjs();
  }
  let targetObj = reqObjId
    ? allObjs.find((o) => o.id === reqObjId || o.rawId === reqObjId) ?? null
    : null;
  if (!targetObj && reqScale && (reqScale === 'ISM' || reqScale === 'CGM' || reqScale === 'ICM' || reqScale === 'IGM')) {
    targetObj = allObjs.find((o) => o.scale === reqScale) ?? null;
  }
  if (targetObj && targetObj.id !== store.get().activeObject.id) {
    store.selectObject(targetObj);
    await store.objectReady();
  }

  if (isPlainRecord(session.ray)) {
    const r = session.ray;
    const impactB = parseFiniteSessionNumber(r.impactB);
    const azimuthDeg = parseFiniteSessionNumber(r.azimuthDeg);
    const inclinationDeg = parseFiniteSessionNumber(r.inclinationDeg);
    const rayPatch: Partial<typeof st.ray> = {};
    if (impactB !== null) rayPatch.impactB = impactB;
    if (azimuthDeg !== null) rayPatch.azimuthDeg = azimuthDeg;
    if (inclinationDeg !== null) rayPatch.inclinationDeg = inclinationDeg;

    const sid = typeof session.selectedSightlineId === 'string' ? session.selectedSightlineId : null;
    if (session.customRayActive === true) {
      store.setRayBaseId(typeof session.movedFromSightlineId === 'string' ? session.movedFromSightlineId : null);
      store.updateRay({ ...rayPatch, custom: true });
    } else if (sid) {
      store.selectSightline(sid, rayPatch);
    } else if (Object.keys(rayPatch).length > 0) {
      store.updateRay(rayPatch);
    }
  }

  // Before R and S/N: choosing an observatory sets its own.
  if (typeof session.observatoryId === 'string') setObservatoryPreset(session.observatoryId);
  if (typeof session.observedRedshift === 'number') setObservedRedshift(session.observedRedshift);
  if (session.spectraView === 'grid' || session.spectraView === 'stack') {
    host.spectra.setSpectraViewMode(session.spectraView);
  }
  // A session that stored no turbulence or estimator opens with the defaults, not with what is set now.
  const safeSpectraControls: Partial<SpectraControls> = {
    ...(isPlainRecord(session.spectraControls) ? { bTurbKms: DEFAULT_B_TURB_KMS, estimator: undefined } : {}),
    ...sanitizeSpectraControlsImport(session.spectraControls),
  };
  if (Object.keys(safeSpectraControls).length > 0) {
    store.updateSpectraControls(safeSpectraControls);
  }
  const model = isPlainRecord(session.analysis) ? session.analysis.cloudyModel : null;
  if ((model === 'c17-fg11' || model === 'c23-fg20') && host.spectra.setSelectedCloudyModel(model)) {
    void host.spectra.castRay();
  }
  const safeLayers = sanitizeLayersImport(session.layers);
  if (Object.keys(safeLayers).length > 0) {
    requestLayerResync();
    store.updateLayers(safeLayers);
  }
  const safeTransfer = sanitizeTransferImport(session.transfer);
  if (Object.keys(safeTransfer).length > 0) {
    store.updateTransfer(safeTransfer);
  }
  const safeRenderState = sanitizeSessionRenderState(session, EMISSION_LINE_MAP);
  if (Object.keys(safeRenderState).length > 0) {
    store.patch(safeRenderState);
  }

  const tabRaw = typeof session.activeTab === 'string' ? session.activeTab.toLowerCase() : '';
  if (tabRaw === 'analysis' || tabRaw === 'detectability' || tabRaw === 'spectra') {
    host.setActiveRightTab(host.spectra.el, tabRaw);
  }

  if (isPlainRecord(session.analysis) && typeof requestAnimationFrame === 'function') {
    const analysisState = session.analysis;
    requestAnimationFrame(() => {
      host.applyAnalysisSessionState(host.spectra.el, analysisState);
    });
  }

  if (rawPinned === null) {
    clearPinnedRef();
  } else if (isPlainRecord(rawPinned)) {
    const p = rawPinned;
    const refId = typeof p.id === 'string' ? p.id.trim() : '';
    const refObj = refId ? allObjs.find((o) => o.id === refId) ?? null : null;
    if (refObj) {
      const ref: PinnedComparisonRef = {
        id: refObj.id,
        label: typeof p.label === 'string' ? p.label.slice(0, 160) : refObj.name,
        suite: typeof p.suite === 'string' ? p.suite.slice(0, 120) : refObj.suite,
        scale: refObj.scale,
        bKpc: typeof p.bKpc === 'number' && Number.isFinite(p.bKpc) && p.bKpc >= 0 ? p.bKpc : 50,
        rayLabel: typeof p.rayLabel === 'string' ? p.rayLabel.slice(0, 160) : undefined,
        catalog: [],
        spectrum: null,
        pinnedAt: Date.now(),
        unit: refObj.unit,
        object: { ...refObj },
      };
      setPinnedRef(ref);
      host.spectra.hydrateAnalysisCatalogForRef(ref, refObj);
    }
  }

  if (typeof session.autoOrbit === 'boolean') {
    store.patch({ autoOrbit: session.autoOrbit });
  }

  if (isPlainRecord(session.camera) && host.viewport?.applyCameraPose) {
    const cam = session.camera;
    const pose: ViewportCameraPoseInput = {};
    if (isFiniteVec3(cam.position)) pose.position = [...cam.position];
    if (isFiniteVec3(cam.target)) pose.target = [...cam.target];
    if (isFiniteVec3(cam.up)) pose.up = [...cam.up];
    if (typeof cam.fov === 'number' && Number.isFinite(cam.fov)) pose.fov = cam.fov;
    if (cam.projection === 'persp' || cam.projection === 'ortho') pose.projection = cam.projection;
    if (typeof cam.orthoZoom === 'number' && Number.isFinite(cam.orthoZoom) && cam.orthoZoom > 0) {
      pose.orthoZoom = cam.orthoZoom;
    }
    if (typeof cam.orthoTop === 'number' && Number.isFinite(cam.orthoTop) && cam.orthoTop > 0) {
      pose.orthoTop = cam.orthoTop;
    }
    if (typeof session.autoOrbit === 'boolean') {
      pose.autoOrbit = session.autoOrbit;
    }
    host.viewport.applyCameraPose(pose);
  }

  host.showToast('Restored research session', store.get().activeObject.name);
}

export interface ProjectBundleDispatcherHost {
  spectra: SpectraPane;
  viewport?: Pick<Viewport3D, 'getCameraPose' | 'applyCameraPose'>;
  isAdaptiveLodOpen: () => boolean;
  /** The Explorer layer on screen; Starlight and Magnetic Fields have no field of their own in the store. */
  getExplorerLayer?: () => string | null;
  setAdaptiveLodOpen?: (open: boolean) => void;
  setUiMode: (mode: UiMode, opts?: { silentToast?: boolean }) => void;
  applyLayerFromParam: (rawLayer: string) => void;
  applyPaletteFromParam: (rawPalette: string) => void;
  openLabByDeepLinkId: (rawLabId: string, presetId?: string | null) => boolean;
  activateWorkspace: (ws: WorkspaceId, opts?: { updateUrl?: boolean }) => void;
  getTransferFunction2dPreset?: () => import('./transferFunction2d').TransferFunction2DPresetId | null;
  setTransferFunction2dPreset?: (presetId: import('./transferFunction2d').TransferFunction2DPresetId | null) => void;
  getEncodedTfs?: () => Record<string, string>;
  setEncodedTfs?: (tfs: Record<string, string>) => void;
}

export function createProjectBundleHandlers(host: ProjectBundleDispatcherHost): {
  captureCurrentBundle: () => CgsProjectBundle;
  applyProjectBundle: (bundle: CgsProjectBundle, opts?: { openLab?: boolean }) => Promise<void>;
  captureWorkspaceSession: () => WorkspaceSessionBundleV1;
  applyWorkspaceSession: (session: WorkspaceSessionBundleV1) => Promise<WorkspaceSessionRestoreSummary>;
} {
  const computeBundleViewportMetrics = (
    camPose: ViewportCameraState | null,
    fallbackAzDeg: number,
    fallbackElDeg: number,
    fallbackZoomKpc: number,
  ) => {
    if (!camPose) {
      return {
        azimuth_deg: Number(fallbackAzDeg.toFixed(2)),
        elevation_deg: Number(fallbackElDeg.toFixed(2)),
        zoom_kpc: fallbackZoomKpc,
      };
    }
    const dx = camPose.position[0] - camPose.target[0];
    const dy = camPose.position[1] - camPose.target[1];
    const dz = camPose.position[2] - camPose.target[2];
    const dist = Math.max(1e-6, Math.hypot(dx, dy, dz));
    const azDeg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
    const elDeg = (Math.asin(Math.max(-1, Math.min(1, dz / dist))) * 180) / Math.PI;
    const halfViewKpc = camPose.projection === 'ortho'
      ? Math.max(1e-6, (camPose.orthoTop ?? 100) / Math.max(1e-6, camPose.orthoZoom ?? 1))
      : Math.max(1e-6, dist * Math.tan((camPose.fov * Math.PI) / 360));
    return {
      azimuth_deg: Number(azDeg.toFixed(2)),
      elevation_deg: Number(elDeg.toFixed(2)),
      zoom_kpc: Number(halfViewKpc.toFixed(4)),
    };
  };

  const captureCurrentBundle = (): CgsProjectBundle => {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const halfBoxPhys = obj.boxSize * 0.5;
    const impactKpc = Math.max(0, Number((st.ray.impactB * halfBoxPhys * toKpc).toFixed(3)));
    const fallbackZoomKpc = Math.max(1e-6, Number((st.zoomHalfExtent * toKpc).toFixed(4)));
    const camPose = host.viewport?.getCameraPose?.() ?? null;
    const camMetrics = computeBundleViewportMetrics(
      camPose,
      st.ray.azimuthDeg,
      90 - st.ray.inclinationDeg,
      fallbackZoomKpc,
    );
    const activeIons = host.spectra
      .getActiveSpectra()
      .filter((s) => Number.isFinite(s.logNTotal) && s.logNTotal > 0)
      .slice(0, 6)
      .map((s) => s.ionId.split('_')[0]);
    const ions = activeIons.length > 0 ? Array.from(new Set(activeIons)) : ['HI', 'MgII', 'OVI'];

    return {
      schema_version: '1.0',
      app_version: APP_VERSION,
      title: `${obj.name} (${obj.scale}) Session`,
      author: '',
      notes: `Captured from HaloSight v${APP_VERSION} in ${st.uiMode} mode.`,
      created_utc: new Date().toISOString(),
      ui_mode: st.uiMode,
      theme: st.theme,
      dataset: {
        id: obj.id,
        simulation_code: obj.suite,
        halo_id: obj.name,
        redshift: obj.redshift,
      },
      viewport: {
        layer: (st.uiMode === 'explorer' && host.getExplorerLayer?.()) || st.activeField,
        palette: st.transfer.colormap,
        stretch: st.transfer.stretch ?? 'log',
        azimuth_deg: camMetrics.azimuth_deg,
        elevation_deg: camMetrics.elevation_deg,
        zoom_kpc: camMetrics.zoom_kpc,
        adaptive_svo_enabled: host.isAdaptiveLodOpen(),
        ...(camPose
          ? {
              camera: {
                position: [...camPose.position],
                target: [...camPose.target],
                up: [...camPose.up],
                fov: camPose.fov,
                projection: camPose.projection,
                ...(camPose.orthoZoom !== undefined ? { ortho_zoom: camPose.orthoZoom } : {}),
                ...(camPose.orthoTop !== undefined ? { ortho_top: camPose.orthoTop } : {}),
                auto_orbit: st.autoOrbit,
              },
            }
          : {}),
      },
      sightline: {
        enabled: st.layers.sightline,
        impact_kpc: impactKpc,
        angle_deg: Number(st.ray.azimuthDeg.toFixed(2)),
        ions,
      },
      active_lab: null,
      tags: [
        obj.scale.toLowerCase(),
        obj.suite.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      ].filter(Boolean),
      fingerprint: '',
    };
  };

  const applyProjectBundle = async (bundle: CgsProjectBundle, opts?: { openLab?: boolean }): Promise<void> => {
    if (!isPlainRecord(bundle)) return;
    if (scanObjectSafety(bundle) !== null) return;
    if (
      bundle.schema_version !== undefined &&
      bundle.schema_version !== null &&
      !(typeof bundle.schema_version === 'string' && bundle.schema_version.trim() === '') &&
      !isSupportedProjectSchemaVersion(bundle.schema_version)
    ) {
      return;
    }

    const modeRaw = typeof bundle.ui_mode === 'string' ? bundle.ui_mode.trim().toLowerCase() : '';
    if (modeRaw === 'explorer' || modeRaw === 'research') {
      host.setUiMode(modeRaw, { silentToast: true });
    }
    const themeRaw = typeof bundle.theme === 'string' ? bundle.theme.trim().toLowerCase() : '';
    if (themeRaw === 'dark' || themeRaw === 'light') {
      store.patch({ theme: themeRaw as ThemeMode });
    }

    const datasetRec = isPlainRecord(bundle.dataset) ? bundle.dataset : null;
    const viewportRec = isPlainRecord(bundle.viewport) ? bundle.viewport : null;
    const activeLabRec = isPlainRecord(bundle.active_lab) ? bundle.active_lab : null;

    const dsId = datasetRec && typeof datasetRec.id === 'string' ? datasetRec.id.trim() : '';
    if (dsId) {
      let targetObj = resolveSessionObject(dsId);
      if (!targetObj) {
        try {
          await ensureFullCatalogLoaded();
        } catch {
          // Proceed with loaded objects if deferred catalog hydration fails.
        }
        targetObj = resolveSessionObject(dsId);
      }
      if (targetObj && targetObj.id !== store.get().activeObject.id) {
        store.selectObject(targetObj);
        await store.objectReady();
      }
    }

    if (datasetRec && typeof datasetRec.redshift === 'number' && Number.isFinite(datasetRec.redshift)) {
      setObservedRedshift(Math.max(0, Math.min(30, datasetRec.redshift)));
    }

    if (viewportRec && typeof viewportRec.layer === 'string') {
      host.applyLayerFromParam(viewportRec.layer);
    }
    if (viewportRec && typeof viewportRec.palette === 'string') {
      host.applyPaletteFromParam(viewportRec.palette);
    }

    const rawStretch =
      viewportRec && typeof viewportRec.stretch === 'string'
        ? viewportRec.stretch.trim().toLowerCase()
        : '';
    if (rawStretch === 'log' || rawStretch === 'asinh' || rawStretch === 'linear' || rawStretch === 'sqrt') {
      store.updateTransfer({ stretch: rawStretch });
    }

    const objNow = store.get().activeObject;
    const toKpc = Math.max(1e-9, unitToKpcFactor(objNow.unit));
    const halfBoxKpc = Math.max(1e-6, objNow.boxSize * 0.5 * toKpc);
    const zoomKpc = viewportRec?.zoom_kpc;
    if (typeof zoomKpc === 'number' && Number.isFinite(zoomKpc) && zoomKpc > 0) {
      const maxHalfExtent = Math.max(1e-6, objNow.boxSize * 0.5);
      const zoomHalfExtent = Math.max(1e-6, Math.min(maxHalfExtent, zoomKpc / toKpc));
      store.patch({ zoomHalfExtent });
    }
    if (viewportRec && typeof viewportRec.adaptive_svo_enabled === 'boolean') {
      host.setAdaptiveLodOpen?.(viewportRec.adaptive_svo_enabled);
    }

    const camRec = viewportRec && isPlainRecord(viewportRec.camera) ? viewportRec.camera : null;
    if (
      camRec &&
      isFiniteVec3(camRec.position) &&
      isFiniteVec3(camRec.target) &&
      isFiniteVec3(camRec.up) &&
      typeof camRec.fov === 'number' &&
      Number.isFinite(camRec.fov) &&
      (camRec.projection === 'persp' || camRec.projection === 'ortho')
    ) {
      const dist = Math.hypot(
        camRec.position[0] - camRec.target[0],
        camRec.position[1] - camRec.target[1],
        camRec.position[2] - camRec.target[2],
      );
      const upLen = Math.hypot(camRec.up[0], camRec.up[1], camRec.up[2]);
      if (Number.isFinite(dist) && dist > 1e-9 && Number.isFinite(upLen) && upLen > 1e-9) {
        if (typeof camRec.auto_orbit === 'boolean') {
          store.patch({ autoOrbit: camRec.auto_orbit });
        }
        host.viewport?.applyCameraPose({
          position: [...camRec.position],
          target: [...camRec.target],
          up: [...camRec.up],
          fov: camRec.fov,
          projection: camRec.projection,
          ...(typeof camRec.ortho_zoom === 'number' &&
          Number.isFinite(camRec.ortho_zoom) &&
          camRec.ortho_zoom > 0
            ? { orthoZoom: camRec.ortho_zoom }
            : {}),
          ...(typeof camRec.ortho_top === 'number' &&
          Number.isFinite(camRec.ortho_top) &&
          camRec.ortho_top > 0
            ? { orthoTop: camRec.ortho_top }
            : {}),
          ...(typeof camRec.auto_orbit === 'boolean' ? { autoOrbit: camRec.auto_orbit } : {}),
        });
      }
    } else if (
      host.viewport &&
      viewportRec &&
      ((typeof viewportRec.azimuth_deg === 'number' && Number.isFinite(viewportRec.azimuth_deg)) ||
        (typeof viewportRec.elevation_deg === 'number' && Number.isFinite(viewportRec.elevation_deg)) ||
        (typeof zoomKpc === 'number' && Number.isFinite(zoomKpc) && zoomKpc > 0))
    ) {
      host.viewport.applyCameraPose({
        ...(typeof viewportRec.azimuth_deg === 'number' && Number.isFinite(viewportRec.azimuth_deg)
          ? { azimuthDeg: viewportRec.azimuth_deg }
          : {}),
        ...(typeof viewportRec.elevation_deg === 'number' && Number.isFinite(viewportRec.elevation_deg)
          ? { elevationDeg: viewportRec.elevation_deg }
          : {}),
        ...(typeof zoomKpc === 'number' && Number.isFinite(zoomKpc) && zoomKpc > 0
          ? { zoomKpc }
          : {}),
      });
    }

    const { sightlineEnabled, rayPatch } = sanitizeProjectBundleRay(bundle, halfBoxKpc);
    if (typeof sightlineEnabled === 'boolean') {
      store.updateLayers({ sightline: sightlineEnabled });
    }
    if (Object.keys(rayPatch).length > 0) {
      store.updateRay(rayPatch);
    }

    if (
      opts?.openLab &&
      activeLabRec &&
      typeof activeLabRec.lab_id === 'string' &&
      typeof requestAnimationFrame === 'function'
    ) {
      const labId = normalizeDeepLinkLabId(activeLabRec.lab_id);
      if (labId) {
        const rawPreset =
          typeof activeLabRec.preset_id === 'string' ? activeLabRec.preset_id.trim() : '';
        const presetId =
          rawPreset &&
          rawPreset.length <= 128 &&
          rawPreset.toLowerCase() !== '__proto__' &&
          rawPreset.toLowerCase() !== 'constructor' &&
          rawPreset.toLowerCase() !== 'prototype' &&
          /^[A-Za-z0-9._-]+$/.test(rawPreset)
            ? rawPreset
            : undefined;
        requestAnimationFrame(() => {
          host.openLabByDeepLinkId(labId, presetId);
        });
      }
    }
  };

  const captureCurrentWorkspaceSession = (): WorkspaceSessionBundleV1 => {
    const st = store.get();
    const s = settingsStore.get();
    const camPose = host.viewport?.getCameraPose?.() ?? null;
    return captureWorkspaceSession({
      appVersion: APP_VERSION,
      activeObject: st.activeObject,
      workspaceTab: workspaceRouter.getActive(),
      layoutMode: st.layoutMode,
      swapPanes: st.swapPanes,
      theme: st.theme,
      themePreference: s.themePreference,
      accentTheme: s.accentTheme,
      iconStyle: s.iconStyle,
      brandLogo: s.brandLogo,
      sightlineEnabled: st.layers.sightline,
      ray: st.ray,
      view: store.getViewParams(),
      colormap: st.transfer.colormap,
      activeField: st.activeField,
      ...(host.getTransferFunction2dPreset
        ? { transferFunction2dPreset: host.getTransferFunction2dPreset() }
        : {}),
      ...(host.getEncodedTfs ? { tfs: host.getEncodedTfs() } : {}),
      ...(camPose ? { camera: { ...camPose, autoOrbit: st.autoOrbit } } : {}),
      backendModeByToolkit: s.backendModeByToolkit,
    });
  };

  const resolveSessionObject = (objectId: string): CosmicObject | null => {
    if (typeof objectId !== 'string') return null;
    const clean = objectId.trim();
    if (!clean) return null;
    const allObjs = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
    return (
      allObjs.find((o) => o.id === clean) ??
      allObjs.find((o) => o.id.toLowerCase() === clean.toLowerCase()) ??
      allObjs.find((o) => o.rawId?.toLowerCase() === clean.toLowerCase()) ??
      null
    );
  };

  const applyCurrentWorkspaceSession = async (
    session: WorkspaceSessionBundleV1,
  ): Promise<WorkspaceSessionRestoreSummary> => {
    if (!resolveSessionObject(session.object.id)) {
      try {
        await ensureFullCatalogLoaded();
      } catch {
        // Proceed with scale fallback if deferred catalog hydration fails.
      }
    }
    const wanted = resolveSessionObject(session.object.id);
    if (wanted && wanted.id !== store.get().activeObject.id) {
      store.selectObject(wanted);
      await store.objectReady();
    }
    return applyWorkspaceSession(session, {
      resolveObject: resolveSessionObject,
      selectObject: (obj) => {
        if (obj.id !== store.get().activeObject.id) {
          store.selectObject(obj);
        }
      },
      setScale: (scale) => {
        const st = store.get();
        const fallbackObj = findFirstObjectForScale(scale, st.nativeSnapshots, CATALOG_OBJECTS);
        if (fallbackObj) {
          if (fallbackObj.id !== st.activeObject.id) {
            store.selectObject(fallbackObj);
          } else if (st.activeScale !== scale) {
            store.patch({ activeScale: scale, suiteFilter: 'ALL' });
          }
        } else {
          store.patch({ activeScale: scale, suiteFilter: 'ALL' });
        }
      },
      setWorkspaceTab: (tab) => {
        host.activateWorkspace(tab);
      },
      setLayoutMode: (layoutMode, swapPanes) => {
        store.patch({
          layoutMode,
          ...(typeof swapPanes === 'boolean' ? { swapPanes } : {}),
        });
      },
      setTheme: (theme, themePreference, accentTheme) => {
        store.patch({ theme });
        settingsStore.update({
          theme,
          themePreference: themePreference ?? theme,
          ...(accentTheme !== undefined ? { accentTheme } : {}),
        });
      },
      setIconAndLogoStyle: (iconStyle, brandLogo) => {
        settingsStore.update({ iconStyle, brandLogo });
      },
      setSightline: (sightline) => {
        store.updateLayers({ sightline: sightline.enabled });
        store.updateRay({
          impactB: sightline.impactB,
          azimuthDeg: sightline.azimuthDeg,
          inclinationDeg: sightline.inclinationDeg,
        });
      },
      setView: (view) => store.applyLinkedView(view),
      setColormap: (colormap, activeField) => {
        if (activeField) {
          host.applyLayerFromParam(activeField);
        }
        host.applyPaletteFromParam(colormap);
      },
      setTransferFunction2dPreset: (presetId) => {
        host.setTransferFunction2dPreset?.(presetId);
      },
      setTfs: (tfs) => {
        host.setEncodedTfs?.(tfs);
      },
      setCamera: (camera) => {
        if (typeof camera.autoOrbit === 'boolean') {
          store.patch({ autoOrbit: camera.autoOrbit });
        }
        host.viewport?.applyCameraPose({
          position: [...camera.position],
          target: [...camera.target],
          up: [...camera.up],
          fov: camera.fov,
          projection: camera.projection,
          ...(camera.orthoZoom !== undefined ? { orthoZoom: camera.orthoZoom } : {}),
          ...(camera.orthoTop !== undefined ? { orthoTop: camera.orthoTop } : {}),
          ...(typeof camera.autoOrbit === 'boolean' ? { autoOrbit: camera.autoOrbit } : {}),
        });
      },
      setBackendModeOverrides: (overrides) => {
        settingsStore.update({ backendModeByToolkit: overrides });
      },
    });
  };

  return {
    captureCurrentBundle,
    applyProjectBundle,
    captureWorkspaceSession: captureCurrentWorkspaceSession,
    applyWorkspaceSession: applyCurrentWorkspaceSession,
  };
}

export interface ExportContextHost {
  spectra: SpectraPane;
  viewport: Viewport3D;
  split: SplitPane;
  getActiveRightTab: (spectraEl: HTMLElement) => SpectraViewMode;
  readAnalysisSessionState: (spectraEl: HTMLElement) => Record<string, unknown>;
}

/** The LSF the drawn spectra were made with: R of each drawn band, null without an LSF, and the tabulated UV LSF in use. */
function drawnResolution(
  host: ExportContextHost,
  activeTab: string,
  isLocal: boolean,
): Pick<ExportContext, 'rUV' | 'rEUV' | 'rXray' | 'bands' | 'uvLsf'> {
  const c = store.get().spectraControls;
  const { lsfMode } = settingsStore.get();
  const { presetId, zObs } = getObservatoryState();
  const active = host.spectra.getActiveSpectra?.() ?? [];
  // The stored ray stays set when a spectrum is loaded over it, but a loaded one records no turbulence.
  const cast =
    host.spectra.getCastEnds?.() ||
    (host.spectra.getDrawnImpactKpc?.() != null && active.some((s) => s.bTurbKms !== undefined));
  const all = cast ? active : [];
  const picked = activeTab === 'detectability' ? all : filterBySelection(all, c.selectedLineIds, SPECTRA_LINE_CATALOG);
  const band = activeTab === 'detectability' ? 'ALL' : effectiveBandFilter(c.bandFilter, picked, picked.length < all.length);
  const shown = band === 'ALL' ? picked : picked.filter((s) => s.band === band);
  const r = (v: number): number | null => (lsfMode === 'none' ? null : v);
  return {
    rUV: r(c.rUV),
    rEUV: r(c.rEUV),
    rXray: r(c.rXray),
    bands: [...new Set(shown.map((s) => s.band))],
    uvLsf:
      c.bandFilter === 'ALL' || c.bandFilter === 'UV'
        ? effectiveUvLsf(c.uvLsf, presetId, {
            lsfMode,
            salsaFixed: false,
            hosted: !isLocal,
            zObs,
            showNoise: c.showNoise,
            uvLinesRestA: shown.filter((s) => s.band === 'UV').map((s) => s.wavelengthA),
          })
        : undefined,
  };
}

export function buildExportContext(host: ExportContextHost): ExportContext {
  const st = store.get();
  const obj = st.activeObject;
  const toKpc = unitToKpcFactor(obj.unit);
  const halfBoxPhys = obj.boxSize * 0.5;
  const bKpc = Math.max(0, st.ray.impactB * halfBoxPhys * toKpc);
  const rVirKpc = objectR200cKpc(obj);
  const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
  const activeTab = host.getActiveRightTab(host.spectra.el);

  return {
    scale: st.activeScale,
    objectId: obj.id,
    galaxyLabel: obj.name,
    suite: obj.suite,
    ionModel: host.spectra.getShownIonModel(),
    model: st.cloudyModel,
    estimator: st.spectraControls.estimator,
    // The stored ray's own b: the sliders keep the default until the first spectrum is drawn.
    bKpc: host.spectra.getDrawnImpactKpc?.() ?? bKpc,
    rVirKpc,
    redshift: obj.redshift,
    activeField: st.activeField,
    activeTab,
    theme: st.theme,
    ...drawnResolution(host, activeTab, isLocal),
    snr: st.spectraControls.snr,
    bTurbKms: st.spectraControls.bTurbKms,
    velWindow: st.spectraControls.velWindow,
    azimuthDeg: st.ray.azimuthDeg,
    inclinationDeg: st.ray.inclinationDeg,
    rayEnds: host.spectra.getCastEnds?.() ?? undefined,
    hostedBaseUrl: isLocal ? undefined : (obj.baseUrl ?? ''),
    spectraReady: () => host.spectra.whenDrawn?.() ?? Promise.resolve(),
    capture3dDataUrl: () => host.viewport.captureFrameDataUrl(5000),
    note3d: () => host.viewport.capturedIonNote?.() ?? '',
    captureRightCanvases: (themeOverride?: 'dark' | 'light') => {
      const curTab = host.getActiveRightTab(host.spectra.el);
      if (curTab === 'analysis') {
        const rendered = host.spectra.renderAnalysisExportCanvas(themeOverride);
        if (rendered && rendered.width > 0 && rendered.height > 0) {
          return [rendered];
        }
        return Array.from(host.spectra.el.querySelectorAll<HTMLCanvasElement>('.analysis-canvas')).filter(
          (c) => !c.hidden && c.width > 0 && c.height > 0,
        );
      }
      const rendered = host.spectra.renderExportCanvas(themeOverride);
      if (rendered && rendered.width > 0 && rendered.height > 0) {
        return [rendered];
      }
      const specCanvas = host.spectra.el.querySelector<HTMLCanvasElement>('.spectra-canvas');
      if (specCanvas && !specCanvas.hidden && specCanvas.width > 0 && specCanvas.height > 0) {
        return [specCanvas];
      }
      return [];
    },
    serializeSession: () => {
      const cur = store.get();
      const pinned = getPinnedRef();
      const camPose = host.viewport.getCameraPose();
      const observatory = getObservatoryState();
      return {
        schema: 'cgs-session',
        schemaVersion: 1,
        scale: cur.activeScale,
        objectId: cur.activeObject.id,
        galaxyLabel: cur.activeObject.name,
        suite: cur.activeObject.suite,
        theme: cur.theme,
        layoutMode: cur.layoutMode,
        railCollapsed: cur.railCollapsed,
        splitRatio: Number(host.split.getRatio().toFixed(4)),
        activeTab: host.getActiveRightTab(host.spectra.el),
        ray: { ...cur.ray },
        selectedSightlineId: store.getSelectedSightlineId(),
        customRayActive: store.isCustomRayActive(),
        movedFromSightlineId: store.getLinkedView().movedFrom ?? null,
        spectraControls: { ...cur.spectraControls, estimator: cur.spectraControls.estimator ?? 'auto' },
        observatoryId: observatory.presetId,
        observedRedshift: observatory.zObs,
        spectraView: host.spectra.getSpectraViewMode(),
        layers: { ...cur.layers },
        transfer: { ...cur.transfer },
        activeField: cur.activeField,
        renderMode: cur.renderMode,
        activeEmissionLine: cur.activeEmissionLine,
        autoOrbit: cur.autoOrbit,
        ...(camPose ? { camera: camPose } : {}),
        favorites: readFavoriteIds(),
        analysis: host.readAnalysisSessionState(host.spectra.el),
        pinnedReference: pinned
          ? {
              id: pinned.id,
              label: pinned.label,
              suite: pinned.suite,
              scale: pinned.scale,
              bKpc: pinned.bKpc,
              rayLabel: pinned.rayLabel,
            }
          : null,
      };
    },
    getCatalogRows: () => host.spectra.getAnalysisCatalogExportRows(),
  };
}
