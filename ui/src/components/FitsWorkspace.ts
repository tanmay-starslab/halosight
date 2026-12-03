import { hashSeed } from '../utils/sharedHelpers';
import {
  API_BASE,
  fetchVolumeCube,
  formatPhysicalLength,
  getCanonicalUnit,
  getPhysicalRayBounds,
  unitToKpcFactor,
} from '../api/client';
import { lut } from '../engine/colormaps';
import {
  decompressGzipBuffer,
  isGzipBuffer,
  isGzippedFitsFilename,
  MAX_DROPPED_FITS_BYTES,
  MAX_DROPPED_TEXT_BYTES,
  parseSimpleFits2D,
  type ParsedSimpleFits2D,
} from '../lib/fileDropRouter';
import {
  buildLive2DMapRequest,
  formatMapUnitUnicode,
  getVolume2DUnit,
  isMap2DAxisId,
  isMap2DFieldId,
  Live2DSyncController,
  MAP_2D_AXES,
  MAP_2D_FIELD_BY_ID,
  MAP_2D_FIELDS,
  map2DFieldToVolumeField,
  projectRayTo2DMap,
  resolveBackendMapIdentity,
  type Map2DAxisId,
  type Map2DFieldId,
} from '../lib/fitsWorkspaceSync';
import {
  clampSliceIndex,
  computeVolumeProjection2D,
  computeVolumeSlice2D,
  formatVolume2DProvenance,
  type Volume2DDisplayMode,
} from '../lib/volume2dProjection';
import { syncSwipePillIndicator } from '../lib/swipePill';
import { store } from '../state/store';
import type { CosmicObject, FieldId, VolumeCube } from '../types';
import { isValidImageDataDimensions } from '../utils/canvasHiDpi';
import { escapeHtml, formatSciUnicode } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import {
  renderControlGlassIcon,
  type RenderGlassIconName,
} from '../icons/renderGlassIcons';
import {
  evalStretchValue,
  type Map2DDescriptor,
  Observatory2DInspector,
  planck18KpcPerArcsec,
  prepareStretchContext,
} from './Observatory2DInspector';

function axisGlassIcon(axis: Map2DAxisId): RenderGlassIconName {
  if (axis === 'xz') return 'map-axis-xz';
  if (axis === 'yz') return 'map-axis-yz';
  return 'map-axis-xy';
}

export interface FitsWorkspaceStatusSnapshot {
  axis: 'XY' | 'XZ' | 'YZ';
  fieldLabel: string;
  liveSync: boolean;
  pvSlitActive: boolean;
}

export interface FitsWorkspaceOptions {
  onOpenIfuViewer?: (initialPath?: string) => void;
  onNotify?: (message: string, sub?: string) => void;
  onFitsChange?: (fitsPath: string | null) => void;
  onStatusChange?: (status: FitsWorkspaceStatusSnapshot) => void;
}

interface BackendFieldMapResponse {
  snapshot_name?: string;
  field?: string;
  unit?: string;
  log?: boolean;
  width: number;
  height: number;
  half_extent_kpc?: number;
  p5?: number;
  p99?: number;
  values: Array<number | null>;
}

let fitsWorkspaceStylesInjected = false;
function ensureFitsWorkspaceStyles(): void {
  if (fitsWorkspaceStylesInjected || typeof document === 'undefined') return;
  fitsWorkspaceStylesInjected = true;
  if (document.getElementById('cgs-fits-workspace-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-fits-workspace-styles';
  style.textContent = `
    .cgs-fits-workspace {
      display: none;
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      flex-direction: column;
      background: var(--bg-canvas);
      position: relative;
      overflow: hidden;
    }
    .cgs-fits-workspace.active {
      display: flex;
    }
    .cgs-fits-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      padding: 6px 12px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .cgs-fits-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 220px;
    }
    .cgs-fits-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cgs-fits-meta {
      font-size: 11.5px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cgs-fits-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .cgs-fits-select,
    .cgs-fits-btn,
    .cgs-fits-sync-pill {
      height: 26px;
      padding: 0 9px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .cgs-fits-btn:hover,
    .cgs-fits-select:hover,
    .cgs-fits-sync-pill:hover {
      background: var(--bg-hover);
      border-color: var(--border-strong);
    }
    .cgs-fits-btn:focus-visible,
    .cgs-fits-select:focus-visible,
    .cgs-fits-sync-pill:focus-visible {
      outline: 2px solid var(--accent, #38bdf8);
      outline-offset: 1px;
    }
    .cgs-fits-sync-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--text-muted);
      flex-shrink: 0;
    }
    .cgs-fits-sync-pill.is-synced {
      border-color: rgba(34, 197, 94, 0.45);
      background: rgba(34, 197, 94, 0.12);
      color: var(--text-primary);
    }
    .cgs-fits-sync-pill.is-synced .cgs-fits-sync-dot {
      background: #22c55e;
      box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.24);
    }
    [data-theme='light'] .cgs-fits-sync-pill.is-synced {
      border-color: rgba(21, 128, 61, 0.45);
      background: rgba(21, 128, 61, 0.10);
      color: #0f172a;
    }
    [data-theme='light'] .cgs-fits-sync-pill.is-synced .cgs-fits-sync-dot {
      background: #15803d;
      box-shadow: 0 0 0 2px rgba(21, 128, 61, 0.20);
    }
    .cgs-fits-sync-pill.is-loading .cgs-fits-sync-dot {
      background: #38bdf8;
    }
    .cgs-fits-action-sep {
      display: inline-block;
      width: 1px;
      height: 15px;
      background: var(--border-hairline);
      flex-shrink: 0;
    }
    .cgs-fits-axis-group {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .cgs-fits-slice-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 26px;
      padding: 0 8px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-secondary);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .cgs-fits-slice-group[hidden] {
      display: none;
    }
    .cgs-fits-slice-label {
      min-width: 68px;
      color: var(--text-secondary);
    }
    .cgs-fits-slice-slider {
      width: 78px;
      height: 4px;
      accent-color: var(--accent, #38bdf8);
      cursor: pointer;
    }
    .cgs-fits-glass-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      line-height: 0;
    }
    .cgs-fits-btn .hs-render-glass-icon,
    .cgs-fits-sync-pill .hs-render-glass-icon {
      flex-shrink: 0;
      display: block;
    }
    .cgs-fits-body {
      flex: 1 1 auto;
      min-height: 0;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      position: relative;
    }
    .cgs-fits-body > .obs2d-pv-panel {
      flex-shrink: 0;
      height: clamp(148px, 24vh, 220px);
      min-height: 140px;
      margin: 0 10px 8px;
    }
    .cgs-fits-body > .obs2d-pv-panel.visible {
      height: 168px;
      min-height: 136px;
    }
    @media (max-height: 760px) {
      .cgs-fits-body > .obs2d-pv-panel.visible {
        height: 136px;
        min-height: 112px;
      }
    }
    @media (max-height: 680px) {
      .cgs-fits-body > .obs2d-pv-panel.visible {
        height: 112px;
        min-height: 96px;
      }
    }
    .cgs-fits-body > .obs2d-drawer {
      flex-shrink: 0;
      margin: 0 10px 10px;
    }
    .cgs-fits-canvas-stage {
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--bg-canvas);
      padding: 8px 10px;
      overflow: hidden;
    }
    .cgs-fits-canvas {
      display: block;
      width: 100%;
      height: 100%;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: #060911;
    }
    [data-theme='light'] .cgs-fits-canvas {
      background: #0d1522;
    }
    .cgs-fits-workspace.is-loading .cgs-fits-canvas {
      opacity: 0.72;
      transition: opacity 140ms ease;
    }
    @media (max-width: 1320px) {
      .cgs-fits-header {
        padding: 5px 10px;
        gap: 6px 8px;
      }
      .cgs-fits-select,
      .cgs-fits-btn,
      .cgs-fits-sync-pill {
        height: 25px;
        padding: 0 7px;
        font-size: 11px;
      }
      .cgs-fits-canvas-stage {
        padding: 6px 8px;
      }
      .cgs-fits-body > .obs2d-drawer {
        margin: 0 8px 8px;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .cgs-fits-select,
      .cgs-fits-btn,
      .cgs-fits-sync-pill,
      .cgs-fits-workspace.is-loading .cgs-fits-canvas {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}


function buildHaloProjectionMap(
  obj: CosmicObject,
  field: Map2DFieldId,
  axis: Map2DAxisId,
): Map2DDescriptor {
  const size = 192;
  const values = new Float32Array(size * size);
  const seed = hashSeed(`${obj.id}:${field}:${axis}`);
  const rng = (idx: number) => {
    const x = Math.sin(seed * 0.0001 + idx * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  };

  const clumps: Array<{ cx: number; cy: number; sig: number; amp: number }> = [];
  for (let k = 0; k < 14; k++) {
    const angle = rng(k * 4 + 1) * Math.PI * 2;
    const rad = 0.08 + rng(k * 4 + 2) * 0.42;
    clumps.push({
      cx: Math.cos(angle) * rad,
      cy: Math.sin(angle) * rad,
      sig: 0.04 + rng(k * 4 + 3) * 0.11,
      amp: 0.35 + rng(k * 4 + 4) * 1.15,
    });
  }

  const phiFil = rng(99) * Math.PI;
  const cosF = Math.cos(phiFil);
  const sinF = Math.sin(phiFil);
  const axisFlattenY = axis === 'xz' ? 2.15 : axis === 'yz' ? 1.65 : 1.0;

  for (let iy = 0; iy < size; iy++) {
    const y = (iy / (size - 1)) * 2 - 1;
    for (let ix = 0; ix < size; ix++) {
      const x = (ix / (size - 1)) * 2 - 1;
      const ys = y * axisFlattenY;
      const r2 = x * x + ys * ys;
      const r = Math.sqrt(r2);

      // Core halo + filamentary inflows + satellite clumps
      const core = Math.exp(-r / 0.28) * 2.4 + Math.exp(-r2 / 0.55) * 0.8;
      const uRot = x * cosF + y * sinF;
      const vRot = -x * sinF + y * cosF;
      const filament =
        Math.exp(-(vRot * vRot) / (0.018 + 0.02 * Math.abs(uRot))) *
        Math.exp(-r2 / 0.9) *
        0.55;

      let clumpSum = 0;
      for (let k = 0; k < clumps.length; k++) {
        const c = clumps[k];
        const dx = x - c.cx;
        const dy = y - c.cy;
        clumpSum += c.amp * Math.exp(-(dx * dx + dy * dy) / (2 * c.sig * c.sig));
      }

      let val: number;
      if (field === 'T') {
        val = 4.6 + 1.55 * Math.exp(-r2 / 0.42) + 0.45 * filament - 0.35 * Math.min(1.5, clumpSum);
      } else if (field === 'Z') {
        val = -1.6 + 1.4 * Math.exp(-r / 0.35) + 0.35 * clumpSum;
      } else if (field === 'Pth') {
        val = 1.4 + 2.3 * Math.exp(-r / 0.30) + 0.4 * filament + 0.35 * clumpSum;
      } else if (field === 'K') {
        val = 1.2 + 1.8 * Math.min(1.4, r) - 0.4 * clumpSum;
      } else if (field === 'vel_los') {
        const rot = 185 * (x / (0.24 + r)) * Math.exp(-r2 / 1.1);
        const inflow = 42 * Math.sin(uRot * 3.1) * filament;
        val = rot + inflow;
      } else if (field === 'velsigma_los') {
        val = 38 + 95 * Math.exp(-r2 / 0.38) + 28 * filament + 18 * clumpSum;
      } else if (field === 'OVI' || field === 'CIV') {
        const shell = Math.exp(-Math.pow((r - 0.34) / 0.22, 2)) * 1.35;
        val = 12.6 + shell + 0.7 * filament + 0.38 * clumpSum;
      } else if (field === 'OVII' || field === 'OVIII') {
        val = 13.8 + 1.9 * Math.exp(-r2 / 0.35) + 0.35 * filament;
      } else if (field === 'HI' || field === 'MgII') {
        val = 14.2 + 2.5 * core + 1.1 * filament + 1.25 * clumpSum;
      } else {
        val = 18.4 + 1.45 * core + 0.65 * filament + 0.7 * clumpSum;
      }
      values[iy * size + ix] = val;
    }
  }

  const meta = MAP_2D_FIELD_BY_ID[field] ?? MAP_2D_FIELD_BY_ID.nH;
  const halfExtentKpc = Math.max(10, obj.boxSize * 0.5);
  const demoScale: 'cgm' | 'icm' = obj.scale === 'ICM' ? 'icm' : 'cgm';
  return {
    width: size,
    height: size,
    values,
    yUp: true,
    unit: meta.unit,
    label: `${obj.name} | ${meta.label} (${axis.toUpperCase()})`,
    halfExtentKpc,
    redshift: obj.redshift,
    raDeg: 185.0 + (seed % 40) * 0.15,
    decDeg: 12.0 + ((seed >> 8) % 30) * 0.12,
    diverging: meta.signed,
    projectionAxis: axis,
    pvSource: 'snapshot',
    pvSnapshot: {
      view: axis,
      field,
      scale: obj.scale,
      demoScale,
      halfExtentKpc,
    },
  };
}

export class FitsWorkspace {
  readonly el: HTMLElement;
  private readonly opts: FitsWorkspaceOptions;
  private active = false;
  private readonly syncCtrl: Live2DSyncController;
  private loadedFits: ParsedSimpleFits2D | null = null;
  private currentMap: Map2DDescriptor | null = null;
  private referenceMap: Map2DDescriptor | null = null;
  private fallbackBlinkRefMap: { key: string; map: Map2DDescriptor } | null = null;
  private blinkFrameIdx = 0;
  private inspector: Observatory2DInspector;
  private canvasEl!: HTMLCanvasElement;
  private titleEl!: HTMLElement;
  private metaEl!: HTMLElement;
  private syncBtnEl!: HTMLButtonElement;
  private syncLabelEl!: HTMLElement;
  private axisIconEl!: HTMLElement;
  private axisGroupEl!: HTMLElement;
  private fieldSelectEl!: HTMLSelectElement;
  private ytModeSelectEl!: HTMLSelectElement;
  private sliceOffsetGroupEl!: HTMLElement;
  private sliceOffsetLabelEl!: HTMLElement;
  private sliceOffsetSliderEl!: HTMLInputElement;
  private fileInputEl!: HTMLInputElement;
  private ytMode: Volume2DDisplayMode = 'column';
  private ytModePinnedByUser = false;
  private sliceOffsetFrac = 0.5;
  private activeVolumeCube: VolumeCube | null = null;
  private activeWeightCube: VolumeCube | null = null;
  private activeVolumeMeta: {
    objId: string;
    field: Map2DFieldId;
    dim: number;
    source: VolumeCube['source'];
  } | null = null;
  private readonly volumeCubeCache = new Map<string, VolumeCube>();
  private detachCanvas: (() => void) | null = null;
  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private fetchAbort: AbortController | null = null;
  private fetchGen = 0;
  private loading = false;
  private needsRefresh = true;
  private rafId: number | null = null;
  private destroyed = false;
  private rasterCache: {
    map: Map2DDescriptor;
    key: string;
    canvas: HTMLCanvasElement;
    stretchLo: number;
    stretchHi: number;
  } | null = null;

  constructor(opts: FitsWorkspaceOptions = {}) {
    ensureFitsWorkspaceStyles();
    this.opts = opts;
    this.syncCtrl = new Live2DSyncController(store.get().activeField, 'xy');

    this.el = document.createElement('section');
    this.el.id = 'cgs-ws-panel-fits';
    this.el.className = 'cgs-fits-workspace';
    this.el.setAttribute('role', 'tabpanel');
    this.el.setAttribute('aria-labelledby', 'cgs-ws-tab-fits');
    this.el.setAttribute('aria-label', '2D Maps Workspace');
    this.el.dataset.workspacePanel = 'fits';

    this.inspector = new Observatory2DInspector({
      scopeId: 'ws-fits',
      initialStretch: 'zscale',
      enablePvSlit: true,
      hideExportFitsButton: true,
      isHostOpen: () => this.active,
      getActiveMap: () => this.getDisplayMap(),
      blinkFrameCount: 2,
      onBlinkStep: (frameIdx) => {
        this.blinkFrameIdx = frameIdx;
        this.updateHeaderMeta();
      },
      onRedraw: () => this.redrawCanvas(),
      onToolChange: () => this.emitStatusChange(),
      onNotify: this.opts.onNotify,
    });

    this.render();
    this.syncToolbarUi();

    this.unsubStore = store.subscribe((st, changed) => {
      if (this.syncCtrl.isLiveSynced()) {
        let needsFetch = false;
        if (changed.has('activeField')) {
          const res = this.syncCtrl.onStoreFieldChanged(st.activeField);
          if (res.changed) {
            this.syncToolbarUi();
            needsFetch = true;
          }
        }
        if (changed.has('activeObject') || changed.has('activeScale') || changed.has('engineMode')) {
          needsFetch = true;
        }
        if (needsFetch) {
          if (this.active) {
            this.refreshFromActiveObject();
          } else {
            this.needsRefresh = true;
          }
          return;
        }
        if (changed.has('ray') && this.active) {
          this.redrawCanvas();
        }
      }

      if (
        this.active &&
        (changed.has('theme') || changed.has('colorblindSafe') || changed.has('transfer'))
      ) {
        this.redrawCanvas();
        this.inspector.redrawInspectorCanvases();
      }
    });
  }

  private render(): void {
    const snap = this.syncCtrl.getSnapshot();
    const axisPillsHtml = MAP_2D_AXES.map((a) => {
      const shortAxis = a.id.toUpperCase();
      const checked = a.id === snap.axis;
      return `<button
        type="button"
        class="cgs-fits-axis-btn"
        role="radio"
        aria-checked="${checked ? 'true' : 'false'}"
        tabindex="${checked ? '0' : '-1'}"
        data-axis="${a.id}"
        data-tooltip="Project 2D map onto the ${escapeHtml(a.label)} plane"
      >${shortAxis}</button>`;
    }).join('');
    const fieldOptionsHtml = MAP_2D_FIELDS.map(
      (f) =>
        `<option value="${f.id}"${f.id === snap.field ? ' selected' : ''}>${escapeHtml(f.label)}</option>`,
    ).join('');

    this.el.innerHTML = `
      <div class="cgs-fits-header">
        <div class="cgs-fits-title-group">
          <span class="cgs-fits-title" data-slot="fits-title">2D Maps</span>
          <span class="cgs-fits-meta" data-slot="fits-meta">Live 3D Sync</span>
        </div>
        <div class="cgs-fits-actions">
          <button
            type="button"
            class="cgs-fits-sync-pill is-synced"
            data-action="toggle-sync-3d"
            aria-pressed="true"
            data-tooltip="Live 3D Sync: automatically tracks the active 3D object, field, and sightline. Click while viewing a local FITS file to return to live 3D projection."
          >
            <span class="cgs-fits-sync-dot" aria-hidden="true"></span>
            ${renderControlGlassIcon('map-live-sync', 18)}
            <span data-slot="sync-label">3D Sync</span>
          </button>
          <span class="cgs-fits-axis-group">
            <span class="cgs-fits-glass-icon" data-slot="axis-icon">${renderControlGlassIcon(axisGlassIcon(snap.axis), 18)}</span>
            <div
              class="cgs-fits-axis-pills cgs-swipe-pills"
              data-slot="axis-select"
              role="radiogroup"
              aria-label="2D projection axis"
            >
              ${axisPillsHtml}
            </div>
          </span>
          <select
            class="cgs-fits-select"
            data-slot="field-select"
            aria-label="2D projection field"
            data-tooltip="Select physical field or ion column density for 2D projection"
          >
            ${fieldOptionsHtml}
          </select>
          <select
            class="cgs-fits-select"
            data-slot="yt-mode-select"
            aria-label="2D yt projection or slice mode"
            data-tooltip="Choose yt 2D map mode: Column Projection (LOS integral), Density-Weighted Projection, or 1-voxel SlicePlot"
          >
            <option value="column">Projection (Column)</option>
            <option value="density_weighted">Density-Weighted</option>
            <option value="slice">Slice (yt)</option>
          </select>
          <span class="cgs-fits-slice-group" data-slot="slice-offset-group" hidden>
            <span class="cgs-fits-slice-label" data-slot="slice-offset-label">Slice 128/256</span>
            <input
              type="range"
              class="cgs-fits-slice-slider"
              data-slot="slice-offset-slider"
              min="0"
              max="100"
              step="1"
              value="50"
              aria-label="Slice depth offset"
              data-tooltip="Scrub 1-voxel yt.SlicePlot depth plane through the 3D simulation volume"
            />
          </span>
          <span class="cgs-fits-action-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="cgs-fits-btn"
            data-action="open-fits-file"
            data-tooltip="Open local 2D FITS image (.fits, .fits.gz) or DS9 region file (.reg)"
          >${renderControlGlassIcon('map-open-fits', 18)}<span>Open</span></button>
          <button
            type="button"
            class="cgs-fits-btn"
            data-action="open-ifu-cube"
            data-tooltip="Launch 3D MUSE and KCWI IFU emission cube viewer"
          >${renderControlGlassIcon('map-ifu-cube', 18)}<span>IFU</span></button>
          <span class="cgs-fits-action-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="cgs-fits-btn"
            data-action="export-fits"
            data-tooltip="Export active 2D map as FITS with WCS headers"
          >${renderControlGlassIcon('export-fits', 18)}<span>FITS</span></button>
          <button
            type="button"
            class="cgs-fits-btn"
            data-action="export-png"
            data-tooltip="Save 2D map canvas as a high-resolution PNG image"
          >${renderControlGlassIcon('export-png', 18)}<span>PNG</span></button>
          <input type="file" data-slot="fits-file-input" accept=".fits,.fit,.fts,.fits.gz,.reg" hidden />
        </div>
      </div>
      <div class="cgs-fits-body" data-slot="fits-body">
        <div class="cgs-fits-canvas-stage" data-slot="canvas-stage">
          <canvas class="cgs-fits-canvas" data-slot="fits-canvas" role="img" aria-label="2D projected field and FITS map canvas"></canvas>
        </div>
      </div>
    `;

    this.titleEl = this.el.querySelector('[data-slot="fits-title"]')!;
    this.metaEl = this.el.querySelector('[data-slot="fits-meta"]')!;
    this.syncBtnEl = this.el.querySelector('[data-action="toggle-sync-3d"]')!;
    this.syncLabelEl = this.el.querySelector('[data-slot="sync-label"]')!;
    this.axisIconEl = this.el.querySelector('[data-slot="axis-icon"]')!;
    this.axisGroupEl = this.el.querySelector('[data-slot="axis-select"]')!;
    this.fieldSelectEl = this.el.querySelector('[data-slot="field-select"]')!;
    this.ytModeSelectEl = this.el.querySelector('[data-slot="yt-mode-select"]')!;
    this.sliceOffsetGroupEl = this.el.querySelector('[data-slot="slice-offset-group"]')!;
    this.sliceOffsetLabelEl = this.el.querySelector('[data-slot="slice-offset-label"]')!;
    this.sliceOffsetSliderEl = this.el.querySelector('[data-slot="slice-offset-slider"]')!;
    this.fileInputEl = this.el.querySelector('[data-slot="fits-file-input"]')!;
    this.canvasEl = this.el.querySelector('[data-slot="fits-canvas"]')!;

    const headerEl = this.el.querySelector('.cgs-fits-header')!;
    const bodyEl = this.el.querySelector('[data-slot="fits-body"]')!;

    headerEl.insertAdjacentElement('afterend', this.inspector.toolbarEl);
    bodyEl.appendChild(this.inspector.pvPanelEl);
    bodyEl.appendChild(this.inspector.drawerEl);
    this.el.appendChild(this.inspector.ds9OverlayEl);

    this.detachCanvas = this.inspector.attachCanvas(this.canvasEl, (w, h) => this.computeMapRect(w, h));

    this.syncBtnEl.addEventListener('click', () => {
      uisfx.play('select');
      this.toggleLiveSync();
    });

    const selectAxis = (nextAxis: string | undefined): void => {
      if (!nextAxis || !isMap2DAxisId(nextAxis)) return;
      uisfx.play('select');
      const res = this.syncCtrl.setAxis(nextAxis);
      if (res.returnedFromFits) {
        this.loadedFits = null;
        this.opts.onFitsChange?.(null);
      }
      this.syncToolbarUi();
      if (res.shouldFetch) {
        this.refreshFromActiveObject();
      }
    };

    this.axisGroupEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-axis]');
      selectAxis(btn?.dataset.axis);
    });

    this.axisGroupEl.addEventListener('keydown', (e) => {
      const radios = Array.from(
        this.axisGroupEl.querySelectorAll<HTMLButtonElement>('[role="radio"][data-axis]'),
      );
      if (radios.length === 0) return;
      const currentIdx = radios.findIndex(
        (b) => b === document.activeElement || b.getAttribute('aria-checked') === 'true',
      );
      const baseIdx = currentIdx >= 0 ? currentIdx : 0;
      let nextIdx = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        nextIdx = (baseIdx + 1) % radios.length;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        nextIdx = (baseIdx - 1 + radios.length) % radios.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = radios.length - 1;
      }
      if (nextIdx < 0) return;
      e.preventDefault();
      const targetBtn = radios[nextIdx];
      targetBtn.focus();
      selectAxis(targetBtn.dataset.axis);
    });

    this.fieldSelectEl.addEventListener('change', () => {
      const nextField = this.fieldSelectEl.value;
      if (!isMap2DFieldId(nextField)) return;
      uisfx.play('select');
      const res = this.syncCtrl.setField(nextField);
      if (res.returnedFromFits) {
        this.loadedFits = null;
        this.opts.onFitsChange?.(null);
      }
      this.syncToolbarUi();
      if (res.shouldFetch) {
        this.refreshFromActiveObject();
      }
    });

    this.ytModeSelectEl.addEventListener('change', () => {
      const nextMode = this.ytModeSelectEl.value;
      if (nextMode !== 'column' && nextMode !== 'density_weighted' && nextMode !== 'slice') return;
      uisfx.play('select');
      this.ytMode = nextMode;
      this.ytModePinnedByUser = true;
      this.syncToolbarUi();
      const st = store.get();
      const snapNow = this.syncCtrl.getSnapshot();
      const hasCachedPrimary =
        this.activeVolumeCube !== null &&
        this.activeVolumeMeta !== null &&
        this.activeVolumeMeta.objId === st.activeObject.id &&
        this.activeVolumeMeta.field === snapNow.field;
      const volFieldNow = map2DFieldToVolumeField(snapNow.field);
      const effectiveWeight =
        nextMode === 'density_weighted'
          ? (volFieldNow === 'nH' ? this.activeVolumeCube : this.activeWeightCube)
          : null;
      const needsWeight = nextMode === 'density_weighted' && effectiveWeight === null;
      if (hasCachedPrimary && !needsWeight && !this.loadedFits) {
        this.applyVolumeCubeMap(
          st.activeObject,
          snapNow.field,
          snapNow.axis,
          this.activeVolumeCube!,
          effectiveWeight,
        );
      } else {
        this.refreshFromActiveObject();
      }
    });

    this.sliceOffsetSliderEl.addEventListener('input', () => {
      const pct = Number(this.sliceOffsetSliderEl.value);
      if (!Number.isFinite(pct)) return;
      this.sliceOffsetFrac = Math.max(0, Math.min(1, pct / 100));
      this.updateSliceOffsetLabel();
      if (this.ytMode === 'slice' && this.activeVolumeCube && !this.loadedFits) {
        const st = store.get();
        const snapNow = this.syncCtrl.getSnapshot();
        this.applyVolumeCubeMap(st.activeObject, snapNow.field, snapNow.axis, this.activeVolumeCube, null);
      }
    });

    this.el.querySelector('[data-action="open-fits-file"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.fileInputEl.click();
    });

    this.el.querySelector('[data-action="open-ifu-cube"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      this.opts.onOpenIfuViewer?.();
    });

    const exportFitsBtn = this.el.querySelector<HTMLButtonElement>('[data-action="export-fits"]');
    exportFitsBtn?.addEventListener('click', () => {
      uisfx.play('click');
      void this.inspector.exportActiveMapFits(exportFitsBtn);
    });

    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.exportCanvasPng();
    });

    this.fileInputEl.addEventListener('change', () => {
      const file = this.fileInputEl.files?.[0];
      this.fileInputEl.value = '';
      if (!file) return;
      if (file.name.toLowerCase().endsWith('.reg')) {
        void this.loadDs9RegionsFile(file);
      } else {
        void this.loadFitsFile(file);
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.active) {
          this.redrawCanvas();
        }
      });
      this.ro.observe(this.canvasEl);
    }
  }

  toggleLiveSync(): void {
    const res = this.syncCtrl.toggleSyncWith3D(store.get().activeField);
    if (res.returnedFromFits) {
      this.loadedFits = null;
      this.opts.onFitsChange?.(null);
      this.opts.onNotify?.('Live 3D Sync Restored', 'Returned from local FITS to live 3D projection');
    }
    this.syncToolbarUi();
    if (res.shouldFetch) {
      this.refreshFromActiveObject();
    } else {
      // Pausing Live 3D Sync must cancel any in-flight /api/maps/render request so it cannot overwrite the paused map
      this.fetchAbort?.abort();
      this.fetchAbort = null;
      ++this.fetchGen;
      this.setLoading(false);
      if (this.active) {
        this.updateHeaderMeta();
        this.redrawCanvas();
      }
    }
  }

  getStatusSnapshot(): FitsWorkspaceStatusSnapshot {
    const snap = this.syncCtrl.getSnapshot();
    const axis = snap.axis.toUpperCase() as 'XY' | 'XZ' | 'YZ';
    const fieldLabel = MAP_2D_FIELD_BY_ID[snap.field]?.label ?? snap.field;
    return {
      axis,
      fieldLabel,
      liveSync: this.syncCtrl.isLiveSynced(),
      pvSlitActive: this.inspector.getTool() === 'slit',
    };
  }

  togglePvSlit(): void {
    const nextTool = this.inspector.getTool() === 'slit' ? 'cursor' : 'slit';
    this.inspector.setTool(nextTool);
  }

  private emitStatusChange(): void {
    this.opts.onStatusChange?.(this.getStatusSnapshot());
  }

  private syncToolbarUi(): void {
    const snap = this.syncCtrl.getSnapshot();
    const isSynced = this.syncCtrl.isLiveSynced();
    this.syncBtnEl.classList.toggle('is-synced', isSynced);
    this.syncBtnEl.classList.toggle('is-loading', this.loading);
    this.syncBtnEl.setAttribute('aria-pressed', String(isSynced));
    if (snap.loadedFitsPath) {
      this.syncLabelEl.textContent = '3D Sync';
    } else {
      this.syncLabelEl.textContent = isSynced ? '3D Sync' : 'Paused';
    }
    if (this.axisIconEl) {
      const iconName = axisGlassIcon(snap.axis);
      if (this.axisIconEl.dataset.axisIcon !== iconName) {
        this.axisIconEl.dataset.axisIcon = iconName;
        this.axisIconEl.innerHTML = renderControlGlassIcon(iconName, 18);
      }
    }
    let activeAxisBtn: HTMLButtonElement | null = null;
    this.axisGroupEl.querySelectorAll<HTMLButtonElement>('[data-axis]').forEach((btn) => {
      const isSelected = btn.dataset.axis === snap.axis;
      btn.setAttribute('aria-checked', String(isSelected));
      btn.tabIndex = isSelected ? 0 : -1;
      if (isSelected) activeAxisBtn = btn;
    });
    syncSwipePillIndicator(this.axisGroupEl, activeAxisBtn);
    if (this.fieldSelectEl.value !== snap.field) {
      this.fieldSelectEl.value = snap.field;
    }
    if (this.ytModeSelectEl) {
      if (this.ytModeSelectEl.value !== this.ytMode) {
        this.ytModeSelectEl.value = this.ytMode;
      }
      this.ytModeSelectEl.disabled = snap.loadedFitsPath !== null;
    }
    if (this.sliceOffsetGroupEl) {
      const showSliceSlider =
        this.ytMode === 'slice' && this.activeVolumeCube !== null && snap.loadedFitsPath === null;
      this.sliceOffsetGroupEl.hidden = !showSliceSlider;
      this.updateSliceOffsetLabel();
    }
    this.emitStatusChange();
  }

  private updateSliceOffsetLabel(): void {
    if (!this.sliceOffsetLabelEl) return;
    const dim = this.activeVolumeMeta?.dim ?? this.activeVolumeCube?.dim ?? 256;
    const idx = clampSliceIndex(Math.round(this.sliceOffsetFrac * (dim - 1)), dim);
    this.sliceOffsetLabelEl.textContent = `Slice ${idx}/${dim}`;
  }

  setActive(next: boolean): void {
    if (this.active === next) return;
    this.active = next;
    this.el.classList.toggle('active', next);
    if (next) {
      if (
        (this.syncCtrl.isLiveSynced() && (this.needsRefresh || !this.currentMap)) ||
        (!this.currentMap && !this.loadedFits)
      ) {
        this.refreshFromActiveObject();
      }
      this.inspector.resumeBlink();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
      }
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        if (this.destroyed || !this.active) return;
        this.syncToolbarUi();
        this.redrawCanvas();
        this.inspector.redrawInspectorCanvases();
      });
    } else {
      this.inspector.pauseBlink();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.loading) {
        this.fetchAbort?.abort();
        this.fetchAbort = null;
        ++this.fetchGen;
        this.setLoading(false);
        this.needsRefresh = true;
      }
    }
  }

  isActive(): boolean {
    return this.active;
  }

  getActiveFitsPath(): string | null {
    return this.syncCtrl.getSnapshot().loadedFitsPath;
  }

  isLiveSynced(): boolean {
    return this.syncCtrl.isLiveSynced();
  }

  getProjectionAxis(): Map2DAxisId {
    return this.syncCtrl.getSnapshot().axis;
  }

  getProjectionField(): Map2DFieldId {
    return this.syncCtrl.getSnapshot().field;
  }

  private exportCanvasPng(): void {
    const desc = this.currentMap;
    if (!desc) {
      this.opts.onNotify?.('No 2D map loaded', 'Render a map before exporting PNG');
      return;
    }
    try {
      this.redrawCanvas();
      const st = store.get();
      const isLight = st.theme === 'light';
      const scale = 2;
      const baseW = 960;
      const baseH = 760;

      const off = document.createElement('canvas');
      off.width = baseW * scale;
      off.height = baseH * scale;
      const ctx = off.getContext('2d');
      if (!ctx) throw new Error('Could not initialize 2D export context');

      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      const bg = isLight ? '#ffffff' : '#060911';
      const ink = isLight ? '#0f172a' : '#f1f5f9';
      const muted = isLight ? '#475569' : '#94a3b8';
      const axisStroke = isLight ? 'rgba(15, 23, 42, 0.38)' : 'rgba(226, 232, 240, 0.35)';

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, baseW, baseH);

      // Header
      ctx.fillStyle = ink;
      ctx.font = '600 15px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`HaloSight 2D FITS Map: ${desc.label || '2D Map'}`, 24, 16);

      // Plot geometry (leaving margins for coordinate axes and right colorbar)
      const padL = 76;
      const padR = 112;
      const padT = 52;
      const padB = 64;
      const availW = baseW - padL - padR;
      const availH = baseH - padT - padB;
      const aspect = desc.width / Math.max(1, desc.height);
      let mapW = availW;
      let mapH = mapW / aspect;
      if (mapH > availH) {
        mapH = availH;
        mapW = mapH * aspect;
      }
      const mapX = Math.round(padL + (availW - mapW) * 0.5);
      const mapY = Math.round(padT + (availH - mapH) * 0.5);
      const mapRect = { x: mapX, y: mapY, w: Math.round(mapW), h: Math.round(mapH) };

      if (this.rasterCache && this.rasterCache.map === desc) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this.rasterCache.canvas, mapRect.x, mapRect.y, mapRect.w, mapRect.h);
      }

      this.drawSightlineOverlay(ctx, mapRect);
      this.inspector.drawMapOverlays(ctx, mapRect, desc);

      // Coordinate axis frame and ticks
      ctx.strokeStyle = axisStroke;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(mapRect.x + 0.5, mapRect.y + 0.5, mapRect.w - 1, mapRect.h - 1);

      const hasPhys = typeof desc.halfExtentKpc === 'number' && Number.isFinite(desc.halfExtentKpc) && desc.halfExtentKpc > 0;
      const xMin = hasPhys ? -desc.halfExtentKpc! : 0;
      const xMax = hasPhys ? desc.halfExtentKpc! : desc.width;
      const yMin = hasPhys ? -desc.halfExtentKpc! : 0;
      const yMax = hasPhys ? desc.halfExtentKpc! : desc.height;
      const coordUnit = hasPhys ? 'kpc' : 'px';

      ctx.fillStyle = muted;
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      const nTicks = 4;
      for (let i = 0; i <= nTicks; i++) {
        const frac = i / nTicks;
        // X-axis ticks
        const tx = mapRect.x + frac * mapRect.w;
        const xv = xMin + frac * (xMax - xMin);
        ctx.beginPath();
        ctx.moveTo(tx, mapRect.y + mapRect.h);
        ctx.lineTo(tx, mapRect.y + mapRect.h + 5);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(Math.abs(xv) >= 10 ? xv.toFixed(0) : xv.toFixed(1), tx, mapRect.y + mapRect.h + 8);

        // Y-axis ticks
        const ty = mapRect.y + (1 - frac) * mapRect.h;
        const yv = yMin + frac * (yMax - yMin);
        ctx.beginPath();
        ctx.moveTo(mapRect.x - 5, ty);
        ctx.lineTo(mapRect.x, ty);
        ctx.stroke();
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(Math.abs(yv) >= 10 ? yv.toFixed(0) : yv.toFixed(1), mapRect.x - 8, ty);
      }

      // Axis titles
      ctx.fillStyle = ink;
      ctx.font = '600 12px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`X (${coordUnit})`, mapRect.x + mapRect.w * 0.5, mapRect.y + mapRect.h + 28);
      ctx.save();
      ctx.translate(22, mapRect.y + mapRect.h * 0.5);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`Y (${coordUnit})`, 0, 0);
      ctx.restore();

      // Quantitative colorbar with active colormap + min/max ticks + physical units
      const cmapName = st.colorblindSafe
        ? 'cividis'
        : desc.diverging
          ? 'coolwarm'
          : st.transfer.colormap || 'inferno';
      const table = lut(cmapName);
      const cbX = mapRect.x + mapRect.w + 18;
      const cbW = 14;
      const cbY = mapRect.y;
      const cbH = mapRect.h;
      for (let i = 0; i < cbH; i++) {
        const u = 1 - i / Math.max(1, cbH - 1);
        const lutIdx = Math.max(0, Math.min(255, Math.round(u * 255))) * 4;
        ctx.fillStyle = `rgb(${table[lutIdx]},${table[lutIdx + 1]},${table[lutIdx + 2]})`;
        ctx.fillRect(cbX, cbY + i, cbW, 1);
      }
      ctx.strokeStyle = axisStroke;
      ctx.strokeRect(cbX + 0.5, cbY + 0.5, cbW - 1, cbH - 1);

      let vLo: number;
      let vHi: number;
      if (
        this.rasterCache &&
        this.rasterCache.map === desc &&
        Number.isFinite(this.rasterCache.stretchLo) &&
        Number.isFinite(this.rasterCache.stretchHi) &&
        this.rasterCache.stretchHi > this.rasterCache.stretchLo
      ) {
        vLo = this.rasterCache.stretchLo;
        vHi = this.rasterCache.stretchHi;
      } else {
        let rawLo = Infinity;
        let rawHi = -Infinity;
        for (let i = 0; i < desc.values.length; i++) {
          const v = desc.values[i];
          if (v === null || !Number.isFinite(v)) continue;
          if (v < rawLo) rawLo = v;
          if (v > rawHi) rawHi = v;
        }
        if (!Number.isFinite(rawLo) || !Number.isFinite(rawHi) || rawHi <= rawLo) {
          rawLo = 0;
          rawHi = 1;
        }
        const sctx = prepareStretchContext(
          desc.values,
          rawLo,
          rawHi,
          this.inspector.getStretch(),
          Boolean(desc.diverging),
          false,
          this.inspector.getContrast(),
          this.inspector.getBias(),
        );
        vLo = Number.isFinite(sctx.lo) ? sctx.lo : rawLo;
        vHi = Number.isFinite(sctx.hi) && sctx.hi > vLo ? sctx.hi : rawHi;
      }
      const fmtCb = (v: number) =>
        Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-2 && v !== 0)
          ? formatSciUnicode(v, 1)
          : v.toFixed(Math.abs(v) >= 100 ? 0 : 1);

      ctx.fillStyle = muted;
      ctx.font = '10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(fmtCb(vHi), cbX + cbW + 6, cbY);
      ctx.textBaseline = 'middle';
      ctx.fillText(fmtCb((vLo + vHi) * 0.5), cbX + cbW + 6, cbY + cbH * 0.5);
      ctx.textBaseline = 'bottom';
      ctx.fillText(fmtCb(vLo), cbX + cbW + 6, cbY + cbH);

      if (desc.unit) {
        ctx.save();
        ctx.fillStyle = ink;
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
        ctx.translate(cbX + cbW + 58, cbY + cbH * 0.5);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(desc.unit, 0, 0);
        ctx.restore();
      }

      const dataUrl = off.toDataURL('image/png');
      const slug = (desc.label || '2d_map')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 36) || '2d_map';
      const filename = `halosight_${slug}_2x.png`;
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.opts.onNotify?.('Exported 2x HiDPI 2D Map PNG', filename);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('PNG export failed', msg);
    }
  }

  async loadFitsFile(file: File): Promise<boolean> {
    try {
      if (file.size > MAX_DROPPED_FITS_BYTES) {
        const limitMb = Math.round(MAX_DROPPED_FITS_BYTES / (1024 * 1024));
        this.opts.onNotify?.(
          'FITS file too large for quick 2D loader',
          `${file.name} exceeds ${limitMb} MB — open in IFU Cube for streaming`,
        );
        return false;
      }
      let buf = await file.arrayBuffer();
      if (isGzippedFitsFilename(file.name) || isGzipBuffer(buf)) {
        const decompressed = await decompressGzipBuffer(buf, MAX_DROPPED_FITS_BYTES);
        if (!decompressed) {
          this.opts.onNotify?.(
            'Unable to decompress FITS file',
            `${file.name} exceeds size limit or uses unsupported compression`,
          );
          return false;
        }
        buf = decompressed;
      }
      const parsed = parseSimpleFits2D(buf, file.name);
      if (!parsed) {
        this.opts.onNotify?.(
          'FITS file routed to 2D Maps Workspace',
          `${file.name} (multi-extension or unsupported FITS can be opened in IFU Cube)`,
        );
        return false;
      }
      this.fetchAbort?.abort();
      this.fetchAbort = null;
      ++this.fetchGen;
      this.setLoading(false);
      this.needsRefresh = false;
      this.loadedFits = parsed;
      this.syncCtrl.onFitsLoaded(file.name);
      this.syncToolbarUi();
      this.opts.onFitsChange?.(file.name);
      const fitsRedshift = parsed.redshift ?? store.get().activeObject.redshift;
      let halfExtentKpc = Math.max(10, Math.max(parsed.width, parsed.height) * 0.25);
      if (parsed.pixScaleKpc && parsed.pixScaleKpc > 0) {
        halfExtentKpc = Math.max(0.1, Math.max(parsed.width, parsed.height) * 0.5 * parsed.pixScaleKpc);
      } else if (parsed.pixScaleArcsec && parsed.pixScaleArcsec > 0) {
        const kpcPerArcsec = planck18KpcPerArcsec(fitsRedshift, 20);
        halfExtentKpc = Math.max(
          0.1,
          Math.max(parsed.width, parsed.height) * 0.5 * parsed.pixScaleArcsec * kpcPerArcsec,
        );
      }
      this.setActiveMap({
        width: parsed.width,
        height: parsed.height,
        values: parsed.values,
        yUp: true,
        unit: formatMapUnitUnicode(parsed.bunit),
        label: parsed.objectName,
        halfExtentKpc,
        redshift: fitsRedshift,
        raDeg: parsed.raDeg,
        decDeg: parsed.decDeg,
        pvSource: 'none',
        wcs: parsed.wcs,
      });
      this.updateHeaderMeta();
      this.inspector.onMapDataUpdated();
      this.redrawCanvas();
      this.opts.onNotify?.('Loaded 2D FITS Image', `${parsed.objectName} (${parsed.width} x ${parsed.height})`);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('Failed to read FITS file', msg);
      return false;
    }
  }

  async loadDs9RegionsFile(file: File): Promise<boolean> {
    try {
      if (file.size > MAX_DROPPED_TEXT_BYTES) {
        const limitMb = Math.round(MAX_DROPPED_TEXT_BYTES / (1024 * 1024));
        this.opts.onNotify?.('DS9 region file too large', `${file.name} exceeds ${limitMb} MB limit`);
        return false;
      }
      const text = await file.text();
      const imported = this.inspector.importDs9Text(text, { notify: false });
      if (!imported) {
        this.opts.onNotify?.('No valid DS9 regions found', file.name);
        return false;
      }
      this.opts.onNotify?.('Imported DS9 Regions', file.name);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('Failed to read DS9 region file', msg);
      return false;
    }
  }

  private setLoading(next: boolean): void {
    this.loading = next;
    this.el.classList.toggle('is-loading', next);
    this.syncBtnEl?.classList.toggle('is-loading', next);
  }

  private async getOrFetchVolumeCube(
    obj: CosmicObject,
    field: FieldId,
    signal: AbortSignal,
  ): Promise<VolumeCube> {
    const cacheKey = `${obj.id}:${field}`;
    const cached = this.volumeCubeCache.get(cacheKey);
    if (cached) {
      // Refresh LRU insertion order
      this.volumeCubeCache.delete(cacheKey);
      this.volumeCubeCache.set(cacheKey, cached);
      return cached;
    }
    const cube = await fetchVolumeCube({
      engineMode: 'hf-cloud',
      object: obj,
      field,
      center: [0, 0, 0],
      halfExtent: Math.max(1e-3, obj.boxSize * 0.5),
      lodLevel: 4,
      signal,
    });
    if (cube.source !== 'synthetic') {
      this.volumeCubeCache.set(cacheKey, cube);
      while (this.volumeCubeCache.size > 3) {
        const oldestKey = this.volumeCubeCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.volumeCubeCache.delete(oldestKey);
      }
    }
    return cube;
  }

  private applyVolumeCubeMap(
    obj: CosmicObject,
    field: Map2DFieldId,
    axis: Map2DAxisId,
    cube: VolumeCube,
    weightCube: VolumeCube | null,
  ): void {
    const dim = cube.dim;
    const kpcScale = unitToKpcFactor(getCanonicalUnit(obj));
    const boxKpc = Math.max(1e-3, obj.boxSize * kpcScale);
    const halfExtentKpc = boxKpc * 0.5;
    const voxelKpc = boxKpc / Math.max(1, dim);
    const physicalRange: [number, number] = [cube.minVal, cube.maxVal];
    const sliceIdx = clampSliceIndex(Math.round(this.sliceOffsetFrac * (dim - 1)), dim);

    const res =
      this.ytMode === 'slice'
        ? computeVolumeSlice2D(cube.data, dim, dim, dim, axis, sliceIdx, physicalRange)
        : computeVolumeProjection2D(
            cube.data,
            dim,
            dim,
            dim,
            axis,
            this.ytMode,
            voxelKpc,
            physicalRange,
            this.ytMode === 'density_weighted' && weightCube ? weightCube.data : null,
            {
              sliceIndex: sliceIdx,
              weightPhysicalRange:
                this.ytMode === 'density_weighted' && weightCube
                  ? [weightCube.minVal, weightCube.maxVal]
                  : physicalRange,
            },
          );

    const meta = MAP_2D_FIELD_BY_ID[field] ?? MAP_2D_FIELD_BY_ID.nH;
    const provenance = formatVolume2DProvenance(dim, this.ytMode, cube.source);
    const unitLabel = getVolume2DUnit(field, this.ytMode);
    const modeTag =
      this.ytMode === 'slice'
        ? `Slice k=${res.sliceIndex}`
        : this.ytMode === 'density_weighted'
          ? 'Density-Weighted'
          : 'Column';

    this.activeVolumeCube = cube;
    this.activeWeightCube = weightCube;
    this.activeVolumeMeta = { objId: obj.id, field, dim, source: cube.source };
    this.syncCtrl.setDataSource('volume-cube');
    this.setActiveMap({
      width: res.width,
      height: res.height,
      values: res.values,
      yUp: true,
      unit: unitLabel,
      label: `${obj.name} | ${meta.label} (${axis.toUpperCase()} ${modeTag})`,
      halfExtentKpc,
      redshift: obj.redshift,
      diverging: meta.signed,
      projectionAxis: axis,
      volumeMode: this.ytMode,
      sliceIndex: this.ytMode === 'slice' ? res.sliceIndex : undefined,
      volumeProvenance: provenance,
      pvSource: 'snapshot',
      pvSnapshot: {
        view: axis,
        field,
        scale: obj.scale,
        demoScale: obj.scale === 'ICM' ? 'icm' : 'cgm',
        halfExtentKpc,
      },
    });
    this.syncToolbarUi();
    this.updateHeaderMeta();
    this.inspector.onMapDataUpdated();
    if (this.active) {
      this.redrawCanvas();
      this.inspector.redrawInspectorCanvases();
    }
  }

  private refreshFromActiveObject(): void {
    if (this.loadedFits) return;
    this.needsRefresh = false;
    const st = store.get();
    const obj = st.activeObject;
    const snap = this.syncCtrl.getSnapshot();
    const field = snap.field;
    const axis = snap.axis;
    const meta = MAP_2D_FIELD_BY_ID[field] ?? MAP_2D_FIELD_BY_ID.nH;

    if (!this.ytModePinnedByUser) {
      const autoMode: Volume2DDisplayMode = meta.extensive ? 'column' : 'density_weighted';
      if (this.ytMode !== autoMode) {
        this.ytMode = autoMode;
        this.syncToolbarUi();
      }
    }

    // Seed procedural map immediately if nothing is rendered yet so canvas is never blank
    if (!this.currentMap) {
      this.syncCtrl.setDataSource('procedural-fallback');
      this.setActiveMap(buildHaloProjectionMap(obj, field, axis));
      this.updateHeaderMeta();
      this.inspector.onMapDataUpdated();
      if (this.active) {
        this.redrawCanvas();
      }
    }

    const gen = ++this.fetchGen;
    this.fetchAbort?.abort();
    const ctrl = new AbortController();
    this.fetchAbort = ctrl;
    this.setLoading(true);

    // Only objects backed by a loaded local HDF5 snapshot omit demo_scale; catalog objects
    // in rust-local mode still request their matching scale demo unless the backend has that object loaded.
    const isLocalSnapshot = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const volField = map2DFieldToVolumeField(field);

    const runBackendMapsRender = async (): Promise<void> => {
      const reqBody = buildLive2DMapRequest(
        field,
        axis,
        obj.scale,
        256,
        2.0,
        isLocalSnapshot,
        this.ytMode,
      );
      const res = await fetch(`${API_BASE}/api/maps/render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const resp = (await res.json()) as BackendFieldMapResponse;
      if (ctrl.signal.aborted || gen !== this.fetchGen || this.loadedFits) return;
      const w = Number(resp.width);
      const h = Number(resp.height);
      if (
        !Number.isInteger(w) ||
        !Number.isInteger(h) ||
        w <= 0 ||
        h <= 0 ||
        w > 4096 ||
        h > 4096 ||
        !Array.isArray(resp.values) ||
        resp.values.length < w * h
      ) {
        throw new Error('Invalid backend 2D map payload');
      }
      const halfExtent =
        Number.isFinite(resp.half_extent_kpc) && (resp.half_extent_kpc ?? 0) > 0
          ? (resp.half_extent_kpc as number)
          : Math.max(10, obj.boxSize * 0.5);
      const unitLabel = formatMapUnitUnicode(resp.unit || meta.unit);
      const identity = resolveBackendMapIdentity(obj, resp.snapshot_name, isLocalSnapshot);
      const backendModeTag =
        reqBody.method === 'slice'
          ? 'Slice'
          : reqBody.method === 'weighted'
            ? 'Density-Weighted'
            : reqBody.method === 'maxip'
              ? 'Max'
              : 'Column';

      this.activeVolumeCube = null;
      this.activeWeightCube = null;
      this.activeVolumeMeta = null;
      this.syncCtrl.setDataSource(identity.dataSource);
      this.setActiveMap({
        width: w,
        height: h,
        values: resp.values,
        yUp: true,
        unit: unitLabel,
        label: `${identity.displayObjectName} | ${meta.label} (${axis.toUpperCase()} ${backendModeTag})`,
        halfExtentKpc: halfExtent,
        redshift: obj.redshift,
        diverging: meta.signed,
        projectionAxis: axis,
        pvSource: 'snapshot',
        pvSnapshot: {
          view: axis,
          field,
          scale: obj.scale,
          demoScale: reqBody.demo_scale,
          halfExtentKpc: halfExtent,
        },
      });
      this.syncToolbarUi();
      this.updateHeaderMeta();
      this.inspector.onMapDataUpdated();
      if (this.active) {
        this.redrawCanvas();
        this.inspector.redrawInspectorCanvases();
      }
    };

    const runPipeline = async (): Promise<void> => {
      // Wave 92A: When viewing any catalog halo without a local HDF5 snapshot loaded,
      // compute crisp yt-grade ProjectionPlot / SlicePlot directly from the real 256^3 volume cube.
      if (!isLocalSnapshot && volField !== null) {
        try {
          const isWeighted = this.ytMode === 'density_weighted';
          const needSeparateWeight = isWeighted && volField !== 'nH';
          const [primaryCube, fetchedWeightCube] = needSeparateWeight
            ? await Promise.all([
                this.getOrFetchVolumeCube(obj, volField, ctrl.signal),
                this.getOrFetchVolumeCube(obj, 'nH', ctrl.signal).catch(() => null),
              ])
            : [await this.getOrFetchVolumeCube(obj, volField, ctrl.signal), null];

          if (ctrl.signal.aborted || gen !== this.fetchGen || this.loadedFits) return;

          if (primaryCube.source !== 'synthetic') {
            if (isWeighted) {
              const weightCube = volField === 'nH' ? primaryCube : fetchedWeightCube;
              if (weightCube && weightCube.source !== 'synthetic') {
                this.applyVolumeCubeMap(obj, field, axis, primaryCube, weightCube);
                return;
              }
              // Required real nH weight cube unavailable: do not publish an unweighted mean labeled Density-Weighted.
            } else {
              this.applyVolumeCubeMap(obj, field, axis, primaryCube, null);
              return;
            }
          }
        } catch (err) {
          if (ctrl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            return;
          }
          // Fall through cleanly to /api/maps/render if volume cube fetch failed.
        }
      }

      await runBackendMapsRender();
    };

    void runPipeline()
      .catch(() => {
        if (ctrl.signal.aborted || gen !== this.fetchGen || this.loadedFits) return;
        this.activeVolumeCube = null;
        this.activeWeightCube = null;
        this.activeVolumeMeta = null;
        this.syncCtrl.setDataSource('procedural-fallback');
        this.setActiveMap(buildHaloProjectionMap(obj, field, axis));
        this.syncToolbarUi();
        this.updateHeaderMeta();
        this.inspector.onMapDataUpdated();
        if (this.active) {
          this.redrawCanvas();
          this.inspector.redrawInspectorCanvases();
        }
      })
      .finally(() => {
        if (gen === this.fetchGen) {
          this.setLoading(false);
        }
      });
  }

  private setActiveMap(next: Map2DDescriptor): void {
    if (this.currentMap && this.currentMap.label !== next.label) {
      this.referenceMap = this.currentMap;
    }
    this.currentMap = next;
  }

  private getBlinkReferenceMap(): Map2DDescriptor | null {
    if (this.referenceMap) return this.referenceMap;
    if (!this.currentMap) return null;
    const st = store.get();
    const snap = this.syncCtrl.getSnapshot();
    const altAxis: Map2DAxisId = snap.axis === 'xy' ? 'xz' : 'xy';
    const key = `${st.activeObject.id}:${snap.field}:${altAxis}`;
    if (!this.fallbackBlinkRefMap || this.fallbackBlinkRefMap.key !== key) {
      this.fallbackBlinkRefMap = {
        key,
        map: buildHaloProjectionMap(st.activeObject, snap.field, altAxis),
      };
    }
    return this.fallbackBlinkRefMap.map;
  }

  private getDisplayMap(): Map2DDescriptor | null {
    if (this.blinkFrameIdx === 1 && this.inspector?.isBlinking()) {
      return this.getBlinkReferenceMap() ?? this.currentMap;
    }
    return this.currentMap;
  }

  private updateHeaderMeta(): void {
    const desc = this.getDisplayMap();
    if (!desc) return;
    const snap = this.syncCtrl.getSnapshot();
    this.titleEl.textContent = desc.label;
    const sourceBadge =
      snap.dataSource === 'local-fits'
        ? `FITS: ${snap.loadedFitsPath ?? 'local'}`
        : snap.dataSource === 'volume-cube'
          ? (desc.volumeProvenance ??
              formatVolume2DProvenance(
                this.activeVolumeMeta?.dim ?? 256,
                this.ytMode,
                this.activeVolumeMeta?.source ?? 'hf-cloud',
              ))
          : snap.dataSource === 'live-backend'
            ? 'Live Backend Projection'
            : snap.dataSource === 'backend-demo'
              ? 'Backend Demo Projection'
              : 'Procedural Projection';
    const metaParts = [
      sourceBadge,
      `${desc.width} x ${desc.height}`,
      desc.unit,
    ];
    if (desc.raDeg !== undefined && desc.decDeg !== undefined) {
      metaParts.push(`RA ${desc.raDeg.toFixed(2)} deg Dec ${desc.decDeg.toFixed(2)} deg`);
    }
    this.metaEl.textContent = metaParts.join(' | ');
  }

  private computeMapRect(w: number, h: number): { x: number; y: number; w: number; h: number } {
    const pad = 20;
    const availW = Math.max(32, w - pad * 2);
    const availH = Math.max(32, h - pad * 2);
    const desc = this.getDisplayMap();
    const aspect = desc ? desc.width / Math.max(1, desc.height) : 1;
    let rw = availW;
    let rh = rw / aspect;
    if (rh > availH) {
      rh = availH;
      rw = rh * aspect;
    }
    return {
      x: Math.floor((w - rw) * 0.5),
      y: Math.floor((h - rh) * 0.5),
      w: Math.max(16, Math.floor(rw)),
      h: Math.max(16, Math.floor(rh)),
    };
  }

  private drawSightlineOverlay(
    ctx: CanvasRenderingContext2D,
    mapRect: { x: number; y: number; w: number; h: number },
  ): void {
    if (!this.syncCtrl.isLiveSynced() || !this.currentMap) return;
    const st = store.get();
    const axis = this.syncCtrl.getSnapshot().axis;
    const bounds = getPhysicalRayBounds(st.activeObject);
    const objectHalfBoxKpc = bounds.halfBox * bounds.toKpc;
    const mapHalfExtentKpc = this.currentMap.halfExtentKpc;
    const proj = projectRayTo2DMap(st.ray, axis, objectHalfBoxKpc, mapHalfExtentKpc);

    const cx = mapRect.x + mapRect.w * 0.5;
    const cy = mapRect.y + mapRect.h * 0.5;
    const halfW = mapRect.w * 0.5;
    const halfH = mapRect.h * 0.5;
    const rx = cx + proj.nx * halfW;
    const ry = cy - proj.ny * halfH;
    // Use the 2D projected impact-parameter distance so the dashed ring always agrees with the reticle
    const ringRadius = Math.hypot(rx - cx, ry - cy);
    const sx = cx + proj.startNx * halfW;
    const sy = cy - proj.startNy * halfH;
    const ex = cx + proj.endNx * halfW;
    const ey = cy - proj.endNy * halfH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(mapRect.x, mapRect.y, mapRect.w, mapRect.h);
    ctx.clip();

    // Projected 3D ray trajectory line across the active 2D plane
    if (Math.hypot(proj.dirX, proj.dirY) > 1e-4) {
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.restore();
    }

    // Dashed projected impact-parameter ring passing through the projected closest-approach reticle
    if (ringRadius > 4) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Impact-parameter radial guide from halo center to projected closest-approach point
    if (ringRadius > 2) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(rx, ry);
      ctx.stroke();
      ctx.restore();
    }

    // Halo center tiny cross
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - 4, cy);
    ctx.lineTo(cx + 4, cy);
    ctx.moveTo(cx, cy - 4);
    ctx.lineTo(cx, cy + 4);
    ctx.stroke();

    // High-contrast sightline crosshair reticle (only when piercing point is within map bounds)
    if (proj.inBounds) {
      ctx.strokeStyle = 'rgba(6, 9, 17, 0.85)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(rx, ry, 6.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(rx, ry, 6.5, 0, Math.PI * 2);
      ctx.moveTo(rx - 11, ry);
      ctx.lineTo(rx - 3.5, ry);
      ctx.moveTo(rx + 3.5, ry);
      ctx.lineTo(rx + 11, ry);
      ctx.moveTo(rx, ry - 11);
      ctx.lineTo(rx, ry - 3.5);
      ctx.moveTo(rx, ry + 3.5);
      ctx.lineTo(rx, ry + 11);
      ctx.stroke();
    }

    // Compact physical impact-parameter tag (show projected b when foreshortened on this plane)
    const bPhys = st.ray.impactB * bounds.halfBox;
    const foreshortened = proj.bNorm > 1e-4 && Math.abs(proj.bProjNorm - proj.bNorm) > 0.02;
    const bProjPhys = foreshortened ? bPhys * (proj.bProjNorm / proj.bNorm) : bPhys;
    const baseTag = foreshortened
      ? `Sightline b = ${formatPhysicalLength(bPhys, bounds.unit, true)} (b_proj = ${formatPhysicalLength(bProjPhys, bounds.unit, true)})`
      : `Sightline b = ${formatPhysicalLength(bPhys, bounds.unit, true)}`;
    const tag = proj.inBounds ? baseTag : `${baseTag} (off-map)`;
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const textW = ctx.measureText(tag).width;
    const padX = 6;
    const boxW = textW + padX * 2;
    const boxH = 18;
    let tx = proj.inBounds ? rx + 12 : mapRect.x + 8;
    let ty = proj.inBounds ? ry - 22 : mapRect.y + 8;
    if (tx + boxW > mapRect.x + mapRect.w - 6) tx = rx - boxW - 12;
    if (tx < mapRect.x + 6) tx = mapRect.x + 6;
    if (ty < mapRect.y + 6) ty = proj.inBounds ? ry + 10 : mapRect.y + 8;
    if (ty + boxH > mapRect.y + mapRect.h - 6) ty = mapRect.y + mapRect.h - boxH - 6;

    const isLight = st.theme === 'light';
    ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(6, 11, 20, 0.82)';
    ctx.strokeStyle = isLight ? 'rgba(3, 105, 161, 0.72)' : 'rgba(56, 189, 248, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(tx, ty, boxW, boxH, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isLight ? '#0f172a' : '#e0f2fe';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, tx + padX, ty + boxH * 0.5);
    ctx.restore();
  }

  redrawCanvas(): void {
    const desc = this.getDisplayMap();
    if (!desc) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvasEl.width !== Math.round(cssW * dpr) || this.canvasEl.height !== Math.round(cssH * dpr)) {
      this.canvasEl.width = Math.round(cssW * dpr);
      this.canvasEl.height = Math.round(cssH * dpr);
    }

    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;
    const st = store.get();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    try {
      const isLight = st.theme === 'light';
      ctx.fillStyle = isLight ? '#f4f5f7' : '#060911';
      ctx.fillRect(0, 0, cssW, cssH);

      const mapRect = this.computeMapRect(cssW, cssH);
      const { width, height, values } = desc;
      if (!isValidImageDataDimensions(width, height)) return;

      const cmapName = st.colorblindSafe
        ? 'cividis'
        : desc.diverging
          ? 'coolwarm'
          : st.transfer.colormap || 'inferno';
      const cacheKey = `${this.inspector.getStretchCacheKey()}|${cmapName}`;

      let offscreen: HTMLCanvasElement | null = null;
      if (
        this.rasterCache &&
        this.rasterCache.map === desc &&
        this.rasterCache.key === cacheKey
      ) {
        offscreen = this.rasterCache.canvas;
      } else {
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = 0; i < values.length; i++) {
          const v = values[i];
          if (v === null || !Number.isFinite(v)) continue;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
          lo = 0;
          hi = 1;
        }

        const sctx = prepareStretchContext(
          values,
          lo,
          hi,
          this.inspector.getStretch(),
          Boolean(desc.diverging),
          false,
          this.inspector.getContrast(),
          this.inspector.getBias(),
        );

        const table = lut(cmapName);

        const nextCanvas = document.createElement('canvas');
        nextCanvas.width = width;
        nextCanvas.height = height;
        const octx = nextCanvas.getContext('2d');
        if (octx) {
          const img = octx.createImageData(width, height);
          const data = img.data;
          for (let iy = 0; iy < height; iy++) {
            const srcRow = desc.yUp ? height - 1 - iy : iy;
            for (let ix = 0; ix < width; ix++) {
              const val = values[srcRow * width + ix];
              const pxIdx = (iy * width + ix) * 4;
              if (val === null || !Number.isFinite(val)) {
                data[pxIdx] = 12;
                data[pxIdx + 1] = 16;
                data[pxIdx + 2] = 24;
                data[pxIdx + 3] = 255;
              } else {
                const u = evalStretchValue(sctx, val);
                const lutIdx = Math.max(0, Math.min(255, Math.round(u * 255))) * 4;
                data[pxIdx] = table[lutIdx];
                data[pxIdx + 1] = table[lutIdx + 1];
                data[pxIdx + 2] = table[lutIdx + 2];
                data[pxIdx + 3] = 255;
              }
            }
          }
          octx.putImageData(img, 0, 0);
          offscreen = nextCanvas;
          this.rasterCache = {
            map: desc,
            key: cacheKey,
            canvas: nextCanvas,
            stretchLo: sctx.lo,
            stretchHi: sctx.hi,
          };
        }
      }

      if (offscreen) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(offscreen, mapRect.x, mapRect.y, mapRect.w, mapRect.h);
      }

      ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.28)' : 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(mapRect.x + 0.5, mapRect.y + 0.5, mapRect.w - 1, mapRect.h - 1);

      this.drawSightlineOverlay(ctx, mapRect);
      this.inspector.drawMapOverlays(ctx, mapRect, desc);
    } finally {
      ctx.restore();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.rasterCache = null;
    this.activeVolumeCube = null;
    this.activeWeightCube = null;
    this.activeVolumeMeta = null;
    this.volumeCubeCache.clear();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    ++this.fetchGen;
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    this.detachCanvas?.();
    this.ro?.disconnect();
    this.unsubStore?.();
    this.inspector.destroy();
  }
}
