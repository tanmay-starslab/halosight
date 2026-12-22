import '../styles/multi-messenger-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { sanitizeExportFilename } from '../lib/exportUtils';
import { getCappedDpr } from '../utils/canvasHiDpi';
import { safeFixed } from '../utils/safeFormat';
import {
  evalStretchValue,
  Observatory2DInspector,
  prepareStretchContext,
  type InspectorStretchMode,
  type Map2DDescriptor,
} from './Observatory2DInspector';

import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { BINARY_ACCEPT, readPayload } from '../api/binaryPayload';
export type ProjectionMapId =
  | 'xray_soft'
  | 'xray_hard'
  | 't_sl'
  | 'compton_y'
  | 'ksz'
  | 'frb_dm'
  | 'faraday_rm'
  | 'hi_column'
  | 'hi_moment1';

export type XrayInstrumentId =
  | 'xrism_resolve'
  | 'athena_xifu'
  | 'lem'
  | 'erosita'
  | 'chandra_acis';

export type XrayLineComplexId = 'FeXXV' | 'OVII' | 'OVIII' | 'FeXVII' | 'FeXXVI';
export type ProjectionViewId = 'face' | 'edge' | 'xy';
export type MapStretchId = 'asinh' | 'log' | 'linear';
export type DemoSourceId = 'icm' | 'cgm' | 'active';

interface ProjectedMapPayload {
  kind: ProjectionMapId;
  label: string;
  unit: string;
  diverging: boolean;
  width: number;
  height: number;
  min: number;
  max: number;
  p5: number;
  p99: number;
  values: ArrayLike<number>;
}

interface ProjectionMapResponse {
  snapshot_name: string;
  source: string;
  num_cells: number;
  size: number;
  view: string;
  half_extent_kpc: number;
  pixel_scale_kpc: number;
  redshift: number;
  rvir_kpc: number;
  r500_kpc: number;
  has_bfield: boolean;
  lx_soft_erg_s: number;
  lx_hard_erg_s: number;
  y500_kpc2: number;
  t_sl_global_kev: number;
  maps: ProjectedMapPayload[];
  elapsed_ms: number;
}

interface XrayLineMarker {
  label: string;
  energy_kev: number;
  obs_energy_kev: number;
  rel_strength: number;
}

interface XrayMicrocalorimeterResponse {
  snapshot_name: string;
  source: string;
  energy_kev: number[];
  flux: number[];
  intrinsic_flux: number[];
  continuum: number[];
  instrument: XrayInstrumentId;
  instrument_label: string;
  fwhm_ev: number;
  line_complex: XrayLineComplexId;
  line_label: string;
  rest_energy_kev: number;
  redshift: number;
  line_markers: XrayLineMarker[];
  recovered_v_bulk_kms: number;
  recovered_sigma_turb_kms: number;
  true_v_bulk_kms: number;
  true_sigma_turb_kms: number;
  t_sl_kev: number;
  t_mw_kev: number;
  lx_soft_erg_s: number;
  lx_hard_erg_s: number;
  beam_dm_pc_cm3: number;
  beam_rm_rad_m2: number;
  beam_compton_y: number;
  beam_ksz_dt_uk: number;
  x_kpc: number;
  y_kpc: number;
  aperture_kpc: number;
  requested_aperture_kpc?: number;
  aperture_expansion_factor?: number;
  beam_cells: number;
  elapsed_ms: number;
}

export interface MultiMessengerModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const MAP_CATALOG: ReadonlyArray<{
  id: ProjectionMapId;
  label: string;
  shortUnit: string;
  diverging: boolean;
  cmap: 'magma' | 'viridis' | 'diverging';
}> = [
  { id: 'xray_soft', label: 'Soft X-Ray SB (0.5-2 keV)', shortUnit: 'erg/s/cm²/arcmin²', diverging: false, cmap: 'magma' },
  { id: 'xray_hard', label: 'Hard X-Ray SB (2-10 keV)', shortUnit: 'erg/s/cm²/arcmin²', diverging: false, cmap: 'magma' },
  { id: 't_sl', label: 'Mazzotta Tₛₗ', shortUnit: 'keV', diverging: false, cmap: 'magma' },
  { id: 'compton_y', label: 'tSZ Compton-y', shortUnit: 'dimensionless', diverging: false, cmap: 'viridis' },
  { id: 'ksz', label: 'Kinetic SZ ΔT_kSZ', shortUnit: 'μK', diverging: true, cmap: 'diverging' },
  { id: 'frb_dm', label: 'FRB Dispersion Measure', shortUnit: 'pc cm⁻³', diverging: false, cmap: 'viridis' },
  { id: 'faraday_rm', label: 'Faraday Rotation Measure', shortUnit: 'rad m⁻²', diverging: true, cmap: 'diverging' },
  { id: 'hi_column', label: 'H I 21 cm N(H I)', shortUnit: 'cm⁻²', diverging: false, cmap: 'viridis' },
  { id: 'hi_moment1', label: 'HI Velocity Moment-1', shortUnit: 'km s⁻¹', diverging: true, cmap: 'diverging' },
];

const INSTRUMENTS: ReadonlyArray<{ id: XrayInstrumentId; label: string; fwhm: string }> = [
  { id: 'xrism_resolve', label: 'XRISM 5 eV', fwhm: '5.0 eV' },
  { id: 'athena_xifu', label: 'X-IFU 2.5 eV', fwhm: '2.5 eV' },
  { id: 'lem', label: 'LEM 2 eV', fwhm: '2.0 eV' },
  { id: 'erosita', label: 'eROSITA 80 eV', fwhm: '80 eV' },
  { id: 'chandra_acis', label: 'ACIS 130 eV', fwhm: '130 eV' },
];

const LINE_COMPLEXES: ReadonlyArray<{ id: XrayLineComplexId; label: string }> = [
  { id: 'FeXXV', label: 'Fe XXV 6.7' },
  { id: 'OVII', label: 'O VII 0.57' },
  { id: 'OVIII', label: 'O VIII 0.65' },
  { id: 'FeXVII', label: 'Fe XVII 0.83' },
  { id: 'FeXXVI', label: 'Fe XXVI 7.0' },
];


const CMAP_MAGMA: readonly RgbStop[] = [
  [5, 4, 15],
  [44, 17, 95],
  [114, 31, 129],
  [183, 55, 121],
  [241, 96, 93],
  [254, 176, 120],
  [252, 253, 191],
];

const CMAP_VIRIDIS: readonly RgbStop[] = [
  [14, 10, 38],
  [59, 82, 139],
  [33, 145, 140],
  [94, 201, 98],
  [253, 231, 37],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

// Diverging blue -> ivory -> vermilion (colorblind-friendly diverging ramp for RM, kSZ, HI v1)
const CMAP_DIVERGING: readonly RgbStop[] = [
  [16, 62, 142],
  [65, 132, 208],
  [170, 206, 238],
  [246, 244, 236],
  [242, 176, 132],
  [218, 92, 52],
  [146, 28, 18],
];

const SOURCE_IDS = new Set<DemoSourceId>(['icm', 'cgm', 'active']);
const VIEW_IDS = new Set<ProjectionViewId>(['face', 'edge', 'xy']);
const INSTRUMENT_IDS = new Set<XrayInstrumentId>([
  'xrism_resolve',
  'athena_xifu',
  'lem',
  'erosita',
  'chandra_acis',
]);
const LINE_COMPLEX_IDS = new Set<XrayLineComplexId>([
  'FeXXV',
  'OVII',
  'OVIII',
  'FeXVII',
  'FeXXVI',
]);
const STRETCH_IDS = new Set<MapStretchId>(['asinh', 'log', 'linear']);
const MAP_IDS = new Set<ProjectionMapId>(MAP_CATALOG.map((m) => m.id));
const MAX_MAP_DIM = 4096;
const MAX_ERROR_TEXT_LEN = 240;

function finiteOr(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function isPositiveIntDim(val: unknown): val is number {
  return typeof val === 'number' && Number.isInteger(val) && val >= 1 && val <= MAX_MAP_DIM;
}

function truncateErrorText(raw: string, maxLen = MAX_ERROR_TEXT_LEN): string {
  const compact = raw.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1)}…`;
}

function formatSci(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return 'N/A';
  const abs = Math.abs(val);
  if (abs === 0) return '0';
  if (abs >= 1e4 || abs < 1e-2) {
    return val.toExponential(digits);
  }
  if (abs >= 100) return val.toFixed(1);
  if (abs >= 10) return val.toFixed(2);
  return val.toFixed(digits);
}

function formatSignedVel(val: number): string {
  if (!Number.isFinite(val)) return 'N/A';
  const sign = val >= 0 ? '+' : '';
  return `${sign}${val.toFixed(1)} km/s`;
}

function extractHttpErrorMessage(status: number, text: string): string {
  const code = Number.isFinite(status) ? Math.trunc(status) : 0;
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    if (typeof parsed?.error === 'string' && parsed.error.trim().length > 0) {
      return `HTTP ${code}: ${truncateErrorText(parsed.error)}`;
    }
  } catch {
    // Plain text error body
  }
  const clean = truncateErrorText(typeof text === 'string' ? text : '');
  return clean ? `HTTP ${code}: ${clean}` : `HTTP ${code}`;
}

export class MultiMessengerModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: MultiMessengerModalOptions;

  private openState = false;
  private source: DemoSourceId = 'icm';
  private view: ProjectionViewId = 'face';
  private gridSize: 128 | 256 = 256;
  private stretch: MapStretchId = 'asinh';
  private panelKinds: [ProjectionMapId, ProjectionMapId, ProjectionMapId, ProjectionMapId] = [
    'xray_soft',
    'compton_y',
    'frb_dm',
    'faraday_rm',
  ];
  private activePanelIdx = 0;

  private instrument: XrayInstrumentId = 'xrism_resolve';
  private lineComplex: XrayLineComplexId = 'FeXXV';

  private beamX = 0;
  private beamY = 0;
  private hoverNorm: { nx: number; ny: number } | null = null;

  private bundle: ProjectionMapResponse | null = null;
  private spectrum: XrayMicrocalorimeterResponse | null = null;
  private cachedMapCanvases: Array<{ key: string; canvas: HTMLCanvasElement; lo: number; hi: number } | null> = [
    null,
    null,
    null,
    null,
  ];
  private mapReqSeq = 0;
  private specReqSeq = 0;
  private mapAbort: AbortController | null = null;
  private specAbort: AbortController | null = null;
  private fitsAbort: AbortController | null = null;
  private fitsRevokeTimers = new Map<number, string>();
  private openRafId: number | null = null;
  private destroyed = false;
  private downloadingFits = false;
  private fitsBtnPrevHtml: string | null = null;
  private mapEmptyMsg = 'Loading map...';
  private specEmptyMsg = 'Synthesizing X-ray microcalorimeter spectrum...';

  private statusEl!: HTMLElement;
  private fitsBtnEl!: HTMLButtonElement;
  private panelCanvases: HTMLCanvasElement[] = [];
  private panelSelects: HTMLSelectElement[] = [];
  private panelReadouts: HTMLElement[] = [];
  private panelCards: HTMLElement[] = [];
  private specCanvasEl!: HTMLCanvasElement;
  private specMetaEl!: HTMLElement;
  private metricsGridEl!: HTMLElement;
  private beamStripEl!: HTMLElement;

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private _unbindBackdropGuard: (() => void) | null = null;
  private inspector!: Observatory2DInspector;
  private detachCanvases: Array<() => void> = [];

  constructor(opts: MultiMessengerModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'multimessenger-studio-modal';
    this.el.className = 'modal-backdrop mm-studio-backdrop';
    this.el.setAttribute('data-multimessenger-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.inspector = new Observatory2DInspector({
      scopeId: 'mm',
      initialStretch: 'asinh',
      enablePvSlit: false,
      isHostOpen: () => this.openState,
      getActiveMap: () => this.getActiveMapDescriptor(),
      onRedraw: () => {
        this.cachedMapCanvases = [null, null, null, null];
        this.syncHeaderButtons();
        this.redrawAllMaps();
      },
      onNotify: this.opts.onNotify,
    });

    this.render();
    this.mountInspector();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openState) return;
      if (changed?.has('cloudyModel')) {
        void this.fetchProjectionMaps();
      }
      if (changed?.has('theme') || changed?.has('colorblindSafe')) {
        this.redrawAllMaps();
        this.drawSpectrum();
        this.inspector.redrawInspectorCanvases();
      }
    });
  }

  private mountInspector(): void {
    const card = this.el.querySelector<HTMLElement>('.mm-studio-card');
    const header = this.el.querySelector<HTMLElement>('.mm-header');
    const leftCol = this.el.querySelector<HTMLElement>('.mm-left-col');
    if (card) {
      card.style.position = 'relative';
      if (header) {
        header.insertAdjacentElement('afterend', this.inspector.toolbarEl);
      }
      card.appendChild(this.inspector.ds9OverlayEl);
    }
    if (leftCol) {
      leftCol.appendChild(this.inspector.drawerEl);
    }
  }

  private getPanelMap(idx: number): ProjectedMapPayload | undefined {
    if (idx < 0 || idx >= this.panelKinds.length) return undefined;
    const kind = this.panelKinds[idx];
    if (!this.bundle || !Array.isArray(this.bundle.maps) || !kind) return undefined;
    return this.bundle.maps.find((m) => m && m.kind === kind);
  }

  private buildMapDescriptor(b: ProjectionMapResponse, m: ProjectedMapPayload): Map2DDescriptor {
    const spec = MAP_CATALOG.find((c) => c.id === m.kind);
    const redshift = finiteOr(b.redshift, 0);
    return {
      width: m.width,
      height: m.height,
      values: m.values,
      yUp: true,
      unit: spec?.shortUnit ?? m.unit,
      label: m.label,
      halfExtentKpc: finiteOr(b.half_extent_kpc, 0),
      redshift,
      distanceMpc: redshift > 1e-4 ? undefined : 20,
      diverging: Boolean(m.diverging),
    };
  }

  private getActiveMapDescriptor(): Map2DDescriptor | null {
    const b = this.bundle;
    const m = this.getPanelMap(this.activePanelIdx);
    if (!b || !m) return null;
    return this.buildMapDescriptor(b, m);
  }

  private render(): void {
    const mapOptionsHtml = (selected: ProjectionMapId) =>
      MAP_CATALOG.map(
        (m) =>
          `<option value="${m.id}"${m.id === selected ? ' selected' : ''}>${escapeHtml(m.label)}</option>`,
      ).join('');

    const panelsHtml = this.panelKinds
      .map(
        (kind, idx) => {
          const specLabel = MAP_CATALOG.find((m) => m.id === kind)?.label ?? kind;
          return `
          <div class="mm-map-panel${idx === this.activePanelIdx ? ' focused' : ''}" data-mm-panel="${idx}">
            <div class="mm-map-panel-head">
              <select class="mm-map-select" data-mm-select="${idx}" aria-label="Select projection map for panel ${idx + 1}">
                ${mapOptionsHtml(kind)}
              </select>
              <span class="mm-map-readout mono" data-mm-readout="${idx}">Click pixel to extract beam</span>
            </div>
            <div class="mm-map-canvas-wrap" data-mm-canvas-wrap="${idx}">
              <canvas
                class="mm-map-canvas"
                data-mm-canvas="${idx}"
                tabindex="0"
                role="application"
                aria-label="Sky map panel ${idx + 1}: ${escapeHtml(specLabel)}. Use arrow keys to move extraction beam, Home to center, Enter to extract."
              ></canvas>
            </div>
          </div>
        `;
        },
      )
      .join('');

    const instPillsHtml = INSTRUMENTS.map(
      (inst) => `
        <button
          type="button"
          class="mm-pill${inst.id === this.instrument ? ' active' : ''}"
          data-mm-inst="${inst.id}"
          aria-pressed="${inst.id === this.instrument}"
        >${escapeHtml(inst.label)}</button>
      `,
    ).join('');

    const linePillsHtml = LINE_COMPLEXES.map(
      (line) => `
        <button
          type="button"
          class="mm-pill${line.id === this.lineComplex ? ' active' : ''}"
          data-mm-line="${line.id}"
          aria-pressed="${line.id === this.lineComplex}"
        >${escapeHtml(line.label)}</button>
      `,
    ).join('');

    this.el.innerHTML = `
      <div
        class="mm-studio-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-mm-studio-title"
        tabindex="-1"
        data-multimessenger-dialog
      >
        <div class="mm-header">
          <div class="mm-header-left">
            <span class="mm-header-icon">${iconSvg('explainer', 15)}</span>
            <h2 id="cgs-mm-studio-title" class="mm-title">Multi-Messenger &amp; X-Ray</h2>
            <span class="mm-status mono" data-slot="mm-status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="mm-header-controls">
            <select class="mm-source-select" data-slot="mm-source" aria-label="Snapshot or demo halo">
              <option value="icm" selected>Demo ICM Cluster</option>
              <option value="cgm">Demo CGM Halo</option>
              <option value="active">Active Snapshot</option>
            </select>

            <div class="mm-seg-group" role="group" aria-label="Projection viewing orientation">
              <button type="button" class="mm-seg-btn active" data-mm-view="face" aria-pressed="true">Face-on</button>
              <button type="button" class="mm-seg-btn" data-mm-view="edge" aria-pressed="false">Edge-on</button>
              <button type="button" class="mm-seg-btn" data-mm-view="xy" aria-pressed="false">XY</button>
            </div>

            <div class="mm-seg-group" role="group" aria-label="Projection grid size">
              <button type="button" class="mm-seg-btn" data-mm-size="128" aria-pressed="false">128²</button>
              <button type="button" class="mm-seg-btn active" data-mm-size="256" aria-pressed="true">256²</button>
            </div>

            <div class="mm-seg-group" role="group" aria-label="Display stretch transfer">
              <button type="button" class="mm-seg-btn active" data-mm-stretch="asinh" aria-pressed="true">Asinh</button>
              <button type="button" class="mm-seg-btn" data-mm-stretch="log" aria-pressed="false">Log</button>
              <button type="button" class="mm-seg-btn" data-mm-stretch="linear" aria-pressed="false">Linear</button>
            </div>

            <button
              type="button"
              class="mm-fits-btn"
              data-mm-download-fits
              data-tooltip="Download active 2D map as standards-compliant FITS with WCS headers"
            >
              ${iconSvg('download', 13)}
              <span>Download FITS</span>
            </button>

            <button
              type="button"
              class="icon-btn"
              data-mm-close
              aria-label="Close Multi-Messenger and X-Ray"
              data-tooltip="Close (Esc)"
            >${iconSvg('close', 14)}</button>
          </div>
        </div>

        <div class="mm-body">
          <section class="mm-left-col" aria-label="2x2 Synchronized Multi-Messenger Sky Maps">
            <div class="mm-maps-grid">
              ${panelsHtml}
            </div>
          </section>

          <section class="mm-right-col" aria-label="Interactive X-Ray Microcalorimeter Inspector">
            <div class="mm-xray-head">
              <div class="mm-xray-title-row">
                <span class="mm-xray-title">X-Ray Microcalorimeter Inspector</span>
                <span class="mm-xray-meta mono" data-slot="mm-spec-meta">XRISM Resolve / Fe XXV</span>
              </div>
              <div class="mm-pill-row" role="group" aria-label="X-ray instrument resolution">
                ${instPillsHtml}
              </div>
              <div class="mm-pill-row" role="group" aria-label="X-ray emission line complex">
                ${linePillsHtml}
              </div>
            </div>

            <div class="mm-spec-wrap">
              <canvas
                class="mm-spec-canvas"
                data-slot="mm-spec-canvas"
                role="img"
                aria-label="X-ray microcalorimeter spectrum"
              ></canvas>
            </div>

            <div class="mm-metrics-grid" data-slot="mm-metrics-grid"></div>
            <div class="mm-beam-strip mono" data-slot="mm-beam-strip"></div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="mm-status"]')!;
    this.fitsBtnEl = this.el.querySelector('[data-mm-download-fits]')!;
    this.specCanvasEl = this.el.querySelector('[data-slot="mm-spec-canvas"]')!;
    this.specMetaEl = this.el.querySelector('[data-slot="mm-spec-meta"]')!;
    this.metricsGridEl = this.el.querySelector('[data-slot="mm-metrics-grid"]')!;
    this.beamStripEl = this.el.querySelector('[data-slot="mm-beam-strip"]')!;

    this.panelCanvases = [0, 1, 2, 3].map(
      (i) => this.el.querySelector<HTMLCanvasElement>(`[data-mm-canvas="${i}"]`)!,
    );
    this.panelSelects = [0, 1, 2, 3].map(
      (i) => this.el.querySelector<HTMLSelectElement>(`[data-mm-select="${i}"]`)!,
    );
    this.panelReadouts = [0, 1, 2, 3].map(
      (i) => this.el.querySelector<HTMLElement>(`[data-mm-readout="${i}"]`)!,
    );
    this.panelCards = [0, 1, 2, 3].map(
      (i) => this.el.querySelector<HTMLElement>(`[data-mm-panel="${i}"]`)!,
    );
  }

  private bindEvents(): void {
    this._unbindBackdropGuard = bindBackdropClickGuard(this.el, () => {
      this.close();
    });

    this.el.querySelector('[data-mm-close]')?.addEventListener('click', () => {
      this.close();
    });

    const sourceSel = this.el.querySelector<HTMLSelectElement>('[data-slot="mm-source"]');
    sourceSel?.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = sourceSel.value as DemoSourceId;
      if (!SOURCE_IDS.has(next)) return;
      uisfx.play('select');
      this.source = next;
      this.beamX = 0;
      this.beamY = 0;
      // Pick the most informative default line complex for CGM vs ICM
      if (this.source === 'cgm' && (this.lineComplex === 'FeXXV' || this.lineComplex === 'FeXXVI')) {
        this.setLineComplex('OVII', false);
      } else if (this.source === 'icm' && this.lineComplex === 'OVII') {
        this.setLineComplex('FeXXV', false);
      }
      void this.refreshMapsAndSpectrum();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.mmView as ProjectionViewId;
        if (!VIEW_IDS.has(next) || next === this.view) return;
        uisfx.play('select');
        this.view = next;
        this.syncHeaderButtons();
        void this.refreshMapsAndSpectrum();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-size]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const parsedSize = Number(btn.dataset.mmSize);
        if (parsedSize !== 128 && parsedSize !== 256) return;
        const next: 128 | 256 = parsedSize;
        if (next === this.gridSize) return;
        uisfx.play('select');
        this.gridSize = next;
        this.syncHeaderButtons();
        void this.fetchProjectionMaps();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-stretch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.mmStretch as MapStretchId;
        if (!STRETCH_IDS.has(next)) return;
        if (next === this.stretch && this.inspector.getStretch() === next) return;
        uisfx.play('click');
        this.stretch = next;
        this.inspector.setStretch(next as InspectorStretchMode, true);
        this.cachedMapCanvases = [null, null, null, null];
        this.syncHeaderButtons();
        this.redrawAllMaps();
      });
    });

    this.fitsBtnEl.addEventListener('click', () => {
      void this.downloadActiveFits();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-inst]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.mmInst as XrayInstrumentId;
        if (!INSTRUMENT_IDS.has(next) || next === this.instrument) return;
        uisfx.play('select');
        this.instrument = next;
        this.syncXrayButtons();
        void this.fetchMicrocalorimeter();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-line]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.mmLine as XrayLineComplexId;
        if (!LINE_COMPLEX_IDS.has(next) || next === this.lineComplex) return;
        uisfx.play('select');
        this.setLineComplex(next, true);
      });
    });

    this.panelSelects.forEach((sel, idx) => {
      sel.addEventListener('change', () => {
        if (this.destroyed) return;
        const next = sel.value as ProjectionMapId;
        if (!MAP_IDS.has(next)) return;
        uisfx.play('select');
        this.panelKinds[idx] = next;
        const specLabel = MAP_CATALOG.find((m) => m.id === this.panelKinds[idx])?.label ?? this.panelKinds[idx];
        this.panelCanvases[idx]?.setAttribute(
          'aria-label',
          `Sky map panel ${idx + 1}: ${specLabel}. Use arrow keys to move extraction beam, Home to center, Enter to extract.`,
        );
        this.setActivePanel(idx);
        void this.fetchProjectionMaps();
      });
    });

    this.panelCanvases.forEach((canvas, idx) => {
      canvas.addEventListener('focus', () => {
        if (this.destroyed) return;
        this.setActivePanel(idx);
      });

      canvas.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (this.destroyed) return;
        const rawHalf = this.bundle?.half_extent_kpc;
        const half = typeof rawHalf === 'number' && Number.isFinite(rawHalf) && rawHalf > 0 ? rawHalf : 200;
        const curX = finiteOr(this.beamX, 0);
        const curY = finiteOr(this.beamY, 0);
        const step = half * (ev.shiftKey ? 0.01 : 0.05);
        let moved = false;
        if (ev.key === 'ArrowLeft') {
          this.beamX = clampFinite(curX - step, -half, half, 0);
          moved = true;
        } else if (ev.key === 'ArrowRight') {
          this.beamX = clampFinite(curX + step, -half, half, 0);
          moved = true;
        } else if (ev.key === 'ArrowUp') {
          this.beamY = clampFinite(curY + step, -half, half, 0);
          moved = true;
        } else if (ev.key === 'ArrowDown') {
          this.beamY = clampFinite(curY - step, -half, half, 0);
          moved = true;
        } else if (ev.key === 'Home') {
          this.beamX = 0;
          this.beamY = 0;
          moved = true;
        } else if (ev.key === 'Enter' || ev.key === ' ') {
          moved = true;
        }
        if (moved) {
          ev.preventDefault();
          this.setActivePanel(idx);
          uisfx.play('ray');
          this.redrawAllMaps();
          this.updatePanelReadouts();
          void this.fetchMicrocalorimeter();
        }
      });
      canvas.addEventListener('pointermove', (ev) => {
        if (this.destroyed) return;
        const norm = this.canvasEventToMapNorm(canvas, ev);
        if (!norm) {
          if (this.hoverNorm !== null) {
            this.hoverNorm = null;
            this.redrawAllMaps();
            this.updatePanelReadouts();
          }
          return;
        }
        if (this.activePanelIdx !== idx) {
          this.setActivePanel(idx);
        }
        this.hoverNorm = norm;
        this.redrawAllMaps();
        this.updatePanelReadouts();
      });

      canvas.addEventListener('pointerleave', () => {
        if (this.destroyed) return;
        if (this.hoverNorm !== null) {
          this.hoverNorm = null;
          this.redrawAllMaps();
          this.updatePanelReadouts();
        }
      });

      const detach = this.inspector.attachCanvas(
        canvas,
        (cw, ch) => {
          const r = this.getMapDrawRect(cw, ch);
          return { x: r.imgX, y: r.imgY, w: r.imgSize, h: r.imgSize };
        },
        (norm) => {
          if (this.destroyed) return;
          this.setActivePanel(idx);
          if (!this.bundle) return;
          const rawHalf = this.bundle.half_extent_kpc;
          const half = typeof rawHalf === 'number' && Number.isFinite(rawHalf) && rawHalf > 0 ? rawHalf : 0;
          if (half <= 0) return;
          const nx = clampFinite(norm?.nx, 0, 1, 0.5);
          const ny = clampFinite(norm?.ny, 0, 1, 0.5);
          uisfx.play('ray');
          this.beamX = clampFinite((nx * 2 - 1) * half, -half, half, 0);
          this.beamY = clampFinite((1 - ny * 2) * half, -half, half, 0);
          this.redrawAllMaps();
          this.updatePanelReadouts();
          void this.fetchMicrocalorimeter();
        },
        () => {
          if (this.destroyed) return;
          this.setActivePanel(idx);
        },
      );
      this.detachCanvases.push(detach);
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.destroyed || !this.openState) return;
        this.redrawAllMaps();
        this.drawSpectrum();
        this.inspector.redrawInspectorCanvases();
      });
      const dialog = this.el.querySelector<HTMLElement>('[data-multimessenger-dialog]');
      if (dialog) this.ro.observe(dialog);
    }
  }

  private setLineComplex(next: XrayLineComplexId, refetch: boolean): void {
    this.lineComplex = next;
    this.syncXrayButtons();
    if (refetch) {
      void this.fetchMicrocalorimeter();
    }
  }

  private setActivePanel(idx: number): void {
    if (idx < 0 || idx >= this.panelKinds.length) return;
    const changed = this.activePanelIdx !== idx;
    this.activePanelIdx = idx;
    this.panelCards.forEach((card, i) => {
      card.classList.toggle('focused', i === idx);
    });
    if (changed) {
      this.inspector.onMapDataUpdated();
    }
  }

  private syncHeaderButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-view]').forEach((btn) => {
      const active = btn.dataset.mmView === this.view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-size]').forEach((btn) => {
      const active = Number(btn.dataset.mmSize) === this.gridSize;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const curStretch = this.inspector.getStretch();
    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-stretch]').forEach((btn) => {
      const active = btn.dataset.mmStretch === curStretch;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private syncXrayButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-inst]').forEach((btn) => {
      const active = btn.dataset.mmInst === this.instrument;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-mm-line]').forEach((btn) => {
      const active = btn.dataset.mmLine === this.lineComplex;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  private cancelPendingWork(): void {
    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
    }
    this.openRafId = null;
    this.mapReqSeq += 1;
    this.specReqSeq += 1;
    this.mapAbort?.abort();
    this.mapAbort = null;
    this.specAbort?.abort();
    this.specAbort = null;
    this.fitsAbort?.abort();
    this.fitsAbort = null;
    this.downloadingFits = false;
    if (this.fitsBtnEl && this.fitsBtnPrevHtml !== null) {
      this.fitsBtnEl.disabled = false;
      this.fitsBtnEl.innerHTML = this.fitsBtnPrevHtml;
      this.fitsBtnPrevHtml = null;
    }
  }

  private clearFitsRevokeTimers(): void {
    for (const [timerId, url] of this.fitsRevokeTimers) {
      window.clearTimeout(timerId);
      try {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      } catch {
        // Ignore teardown revoke errors
      }
    }
    this.fitsRevokeTimers.clear();
  }

  open(initialSource?: DemoSourceId): void {
    if (this.destroyed) return;
    if (initialSource && SOURCE_IDS.has(initialSource)) {
      this.source = initialSource;
      const sel = this.el.querySelector<HTMLSelectElement>('[data-slot="mm-source"]');
      if (sel) sel.value = initialSource;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        if (!this.openState) return;
        if (this.inspector.ds9OverlayEl.classList.contains('open')) return;
        this.close();
      },
    })).activate();
    uisfx.play('popover-open');
    this.syncHeaderButtons();
    this.syncXrayButtons();
    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null;
        if (this.destroyed || !this.openState) return;
        void this.refreshMapsAndSpectrum();
      });
    } else {
      void this.refreshMapsAndSpectrum();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.cancelPendingWork();
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private async refreshMapsAndSpectrum(): Promise<void> {
    await Promise.all([this.fetchProjectionMaps(), this.fetchMicrocalorimeter()]);
  }

  private clearMapsState(emptyMsg: string, statusText: string): void {
    this.bundle = null;
    this.cachedMapCanvases = [null, null, null, null];
    this.mapEmptyMsg = emptyMsg;
    if (this.statusEl) this.statusEl.textContent = statusText;
    this.redrawAllMaps();
    this.updatePanelReadouts();
    this.renderMetrics();
    this.inspector.onMapDataUpdated();
  }

  private clearSpectrumState(emptyMsg: string, metaText: string): void {
    this.spectrum = null;
    this.specEmptyMsg = emptyMsg;
    if (this.specMetaEl) this.specMetaEl.textContent = metaText;
    this.drawSpectrum();
    this.renderMetrics();
    this.redrawAllMaps();
  }

  private async fetchProjectionMaps(): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.mapReqSeq;
    this.mapAbort?.abort();
    const controller = new AbortController();
    this.mapAbort = controller;
    this.mapEmptyMsg = 'Loading map...';
    if (this.statusEl) this.statusEl.textContent = 'Computing 4-panel maps...';
    try {
      const res = await fetch(`${API_BASE}/api/projections/map`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
        signal: controller.signal,
        body: JSON.stringify({
          maps: this.panelKinds,
          size: this.gridSize,
          view: this.view,
          demo_scale: this.source,
          model: store.get().cloudyModel,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        if (this.destroyed || controller.signal.aborted || seq !== this.mapReqSeq) return;
        if (res.status === 409) {
          this.clearMapsState(
            'No active snapshot loaded',
            'No active snapshot loaded — load a snapshot or choose Demo ICM/CGM',
          );
          return;
        }
        throw new Error(extractHttpErrorMessage(res.status, text));
      }
      const data = await readPayload<ProjectionMapResponse>(res);
      if (this.destroyed || controller.signal.aborted || seq !== this.mapReqSeq) return;
      if (!data || typeof data !== 'object' || !Array.isArray(data.maps)) {
        throw new Error('Malformed projection response');
      }
      this.bundle = data;
      this.cachedMapCanvases = [null, null, null, null];
      const sourceLabel = truncateErrorText(
        typeof data.source === 'string' && data.source.trim().length > 0
          ? data.source.toUpperCase()
          : this.source.toUpperCase(),
        64,
      );
      const sizeLabel = Number.isFinite(data.size) ? String(data.size) : String(this.gridSize);
      const elapsedLabel = safeFixed(data.elapsed_ms, 1, '0.0');
      if (this.statusEl) {
        this.statusEl.textContent = `${sourceLabel} / ${sizeLabel}² / ${elapsedLabel} ms`;
      }
      this.redrawAllMaps();
      this.updatePanelReadouts();
      this.renderMetrics();
      this.inspector.onMapDataUpdated();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.mapReqSeq) return;
      const msg = truncateErrorText(err instanceof Error ? err.message : String(err));
      this.clearMapsState('Projection unavailable', `Projection error: ${msg}`);
    } finally {
      if (this.mapAbort === controller) this.mapAbort = null;
    }
  }

  private async fetchMicrocalorimeter(): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.specReqSeq;
    this.specAbort?.abort();
    const controller = new AbortController();
    this.specAbort = controller;
    const instObj = INSTRUMENTS.find((i) => i.id === this.instrument);
    const lineObj = LINE_COMPLEXES.find((l) => l.id === this.lineComplex);
    this.specEmptyMsg = 'Synthesizing X-ray microcalorimeter spectrum...';
    if (this.specMetaEl) {
      this.specMetaEl.textContent = `Synthesizing ${instObj?.label ?? this.instrument} / ${lineObj?.label ?? this.lineComplex}...`;
    }
    try {
      const res = await fetch(`${API_BASE}/api/xray/microcalorimeter`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          instrument: this.instrument,
          line_complex: this.lineComplex,
          x_kpc: finiteOr(this.beamX, 0),
          y_kpc: finiteOr(this.beamY, 0),
          view: this.view,
          demo_scale: this.source,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        if (this.destroyed || controller.signal.aborted || seq !== this.specReqSeq) return;
        if (res.status === 409) {
          this.clearSpectrumState(
            'No active snapshot loaded',
            'No active snapshot loaded — load a snapshot or choose Demo ICM/CGM',
          );
          return;
        }
        throw new Error(extractHttpErrorMessage(res.status, text));
      }
      const data = (await res.json()) as XrayMicrocalorimeterResponse;
      if (this.destroyed || controller.signal.aborted || seq !== this.specReqSeq) return;
      if (
        !data ||
        typeof data !== 'object' ||
        !Array.isArray(data.energy_kev) ||
        !Array.isArray(data.flux)
      ) {
        throw new Error('Malformed X-ray spectrum response');
      }
      this.spectrum = data;
      const sourceLabel = truncateErrorText(
        typeof data.source === 'string' && data.source.trim().length > 0
          ? data.source.toUpperCase()
          : this.source.toUpperCase(),
        64,
      );
      const instLabel = truncateErrorText(
        typeof data.instrument_label === 'string' && data.instrument_label.trim().length > 0
          ? data.instrument_label
          : instObj?.label ?? this.instrument,
        80,
      );
      const lineLabel = truncateErrorText(
        typeof data.line_label === 'string' && data.line_label.trim().length > 0
          ? data.line_label
          : lineObj?.label ?? this.lineComplex,
        80,
      );
      if (this.specMetaEl) {
        this.specMetaEl.textContent = `${sourceLabel} / ${instLabel} (${safeFixed(data.fwhm_ev, 1, 'N/A')} eV) / ${lineLabel} / ${safeFixed(data.elapsed_ms, 1, '0.0')} ms`;
      }
      this.drawSpectrum();
      this.renderMetrics();
      this.redrawAllMaps();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.specReqSeq) return;
      const msg = truncateErrorText(err instanceof Error ? err.message : String(err));
      this.clearSpectrumState('X-ray spectrum unavailable', `X-ray error: ${msg}`);
    } finally {
      if (this.specAbort === controller) this.specAbort = null;
    }
  }

  private async downloadActiveFits(): Promise<void> {
    if (this.destroyed || this.downloadingFits || !this.fitsBtnEl) return;
    this.downloadingFits = true;
    this.fitsAbort?.abort();
    const controller = new AbortController();
    this.fitsAbort = controller;
    const rawKind = this.panelKinds[this.activePanelIdx] ?? 'xray_soft';
    const mapKind: ProjectionMapId = MAP_IDS.has(rawKind) ? rawKind : 'xray_soft';
    const prevHtml = this.fitsBtnEl.innerHTML;
    this.fitsBtnPrevHtml = prevHtml;
    this.fitsBtnEl.disabled = true;
    this.fitsBtnEl.textContent = 'Exporting...';
    try {
      const res = await fetch(`${API_BASE}/api/projections/fits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          map: mapKind,
          size: this.gridSize,
          view: this.view,
          demo_scale: this.source,
          model: store.get().cloudyModel,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        if (this.destroyed || controller.signal.aborted) return;
        if (res.status === 409) {
          this.opts.onNotify?.(
            'FITS export failed',
            'No active snapshot loaded — load a snapshot or choose Demo ICM/CGM',
          );
          return;
        }
        throw new Error(extractHttpErrorMessage(res.status, text));
      }
      const blob = await res.blob();
      if (this.destroyed || controller.signal.aborted) return;
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw new Error('Blob URL downloads are unavailable');
      }
      const filename = sanitizeExportFilename(`cgs_${mapKind}.fits`, 'cgs_map.fits');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      const timerId = window.setTimeout(() => {
        this.fitsRevokeTimers.delete(timerId);
        try {
          if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke errors
        }
      }, 4000);
      this.fitsRevokeTimers.set(timerId, url);
      uisfx.play('select');
      this.opts.onNotify?.('Exported 2D FITS/WCS map', `${filename} (${this.gridSize}²)`);
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
        return;
      }
      const msg = truncateErrorText(err instanceof Error ? err.message : String(err));
      this.opts.onNotify?.('FITS export failed', msg);
    } finally {
      if (this.fitsAbort === controller) {
        this.fitsAbort = null;
        this.downloadingFits = false;
        if (this.fitsBtnEl) {
          this.fitsBtnEl.disabled = false;
          this.fitsBtnEl.innerHTML = prevHtml;
        }
        this.fitsBtnPrevHtml = null;
      }
    }
  }

  private getMapDrawRect(width: number, height: number): {
    imgX: number;
    imgY: number;
    imgSize: number;
    cbX: number;
    cbW: number;
  } {
    const padL = 8;
    const padT = 6;
    const padB = 10;
    const cbAreaW = 64;
    const availW = Math.max(40, width - padL - cbAreaW - 8);
    const availH = Math.max(40, height - padT - padB);
    const imgSize = Math.floor(Math.min(availW, availH));
    const imgX = padL + Math.floor((availW - imgSize) * 0.5);
    const imgY = padT + Math.floor((availH - imgSize) * 0.5);
    const cbX = imgX + imgSize + 8;
    return { imgX, imgY, imgSize, cbX, cbW: 10 };
  }

  private canvasEventToMapNorm(
    canvas: HTMLCanvasElement,
    ev: MouseEvent,
  ): { nx: number; ny: number } | null {
    const rect = canvas.getBoundingClientRect();
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0 ||
      !Number.isFinite(ev.clientX) ||
      !Number.isFinite(ev.clientY)
    ) {
      return null;
    }
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    const { imgX, imgY, imgSize } = this.getMapDrawRect(rect.width, rect.height);
    if (!Number.isFinite(imgSize) || imgSize <= 0) return null;
    if (x < imgX || x > imgX + imgSize || y < imgY || y > imgY + imgSize) return null;
    return {
      nx: Math.max(0, Math.min(1, (x - imgX) / imgSize)),
      ny: Math.max(0, Math.min(1, (y - imgY) / imgSize)),
    };
  }

  private redrawAllMaps(): void {
    if (this.destroyed) return;
    for (let i = 0; i < 4; i++) {
      this.drawSingleMap(i);
    }
  }

  private drawSingleMap(idx: number): void {
    const canvas = this.panelCanvases[idx];
    const wrap = canvas?.parentElement;
    if (!canvas || !wrap) return;
    const w = Math.max(120, Math.floor(finiteOr(wrap.clientWidth, 120)));
    const h = Math.max(100, Math.floor(finiteOr(wrap.clientHeight, 100)));
    const dpr = getCappedDpr();
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const st = store.get();
    const isLight = st.theme === 'light';
    const isCvd = st.colorblindSafe;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = isLight ? '#f4f4ef' : '#090b10';
    ctx.fillRect(0, 0, w, h);

    const mapData = this.getPanelMap(idx);
    const { imgX, imgY, imgSize, cbX, cbW } = this.getMapDrawRect(w, h);

    if (
      !mapData ||
      !this.bundle ||
      !isPositiveIntDim(mapData.width) ||
      !isPositiveIntDim(mapData.height) ||
      !mapData.values ||
      typeof mapData.values.length !== 'number'
    ) {
      ctx.fillStyle = isLight ? '#5a6270' : '#8b95a7';
      ctx.font = `500 11px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.mapEmptyMsg, w * 0.5, h * 0.5);
      return;
    }

    const spec = MAP_CATALOG.find((m) => m.id === mapData.kind);
    const stops: readonly RgbStop[] = mapData.diverging
      ? CMAP_DIVERGING
      : isCvd
        ? CMAP_CIVIDIS
        : spec?.cmap === 'magma'
          ? CMAP_MAGMA
          : CMAP_VIRIDIS;

    // Cache rendered 2D sky image per (kind, size, stretch/contrast/bias, cvd) so hover crosshair & beam clicks are 60 FPS
    const isHdr =
      mapData.kind === 'xray_soft' ||
      mapData.kind === 'xray_hard' ||
      mapData.kind === 'hi_column';
    const stretchMode = this.inspector.getStretch();
    const mapMin = finiteOr(mapData.min, 0);
    const mapMax = finiteOr(mapData.max, 0);
    const mapP5 = finiteOr(mapData.p5, mapMin);
    const mapP99 = finiteOr(mapData.p99, mapMax);
    const cacheKey = `${mapData.kind}|${mapData.width}|${mapData.height}|${this.inspector.getStretchCacheKey()}|${isCvd ? 1 : 0}|${mapMin}|${mapMax}`;
    let cached = this.cachedMapCanvases[idx];
    if (!cached || cached.key !== cacheKey) {
      const gw = mapData.width;
      const gh = mapData.height;
      const off = document.createElement('canvas');
      off.width = gw;
      off.height = gh;
      const offCtx = off.getContext('2d');
      const vmaxDiv = Math.max(Math.abs(mapP5), Math.abs(mapP99), 1e-38);
      const hiPos = Math.max(mapP99, mapMax * 0.15, 1e-38);
      const loPos = isHdr
        ? Math.max(mapMin, mapP5, hiPos * 1e-5)
        : Math.max(mapMin, mapP5 * 0.25);
      const baseLo = mapData.diverging ? -vmaxDiv : loPos;
      const baseHi = mapData.diverging ? vmaxDiv : Math.max(hiPos, loPos * 1.001 + 1e-38);
      const sctx = prepareStretchContext(
        mapData.values,
        baseLo,
        baseHi,
        stretchMode,
        mapData.diverging,
        isHdr,
        this.inspector.getContrast(),
        this.inspector.getBias(),
      );

      if (offCtx) {
        const imgData = offCtx.createImageData(gw, gh);
        const px = imgData.data;
        const valLen = mapData.values.length;
        for (let py = 0; py < gh; py++) {
          const srcRow = (gh - 1 - py) * gw;
          const dstRow = py * gw;
          for (let pxIdx = 0; pxIdx < gw; pxIdx++) {
            const rawIdx = srcRow + pxIdx;
            if (rawIdx >= valLen) continue;
            const rawVal = mapData.values[rawIdx];
            if (!Number.isFinite(rawVal)) continue;
            const t = evalStretchValue(sctx, rawVal);
            const [r, g, b] = sampleRgb(stops, Number.isFinite(t) ? t : 0);
            const o = (dstRow + pxIdx) * 4;
            px[o] = r;
            px[o + 1] = g;
            px[o + 2] = b;
            px[o + 3] = 255;
          }
        }
        offCtx.putImageData(imgData, 0, 0);
      }
      cached = { key: cacheKey, canvas: off, lo: sctx.lo, hi: sctx.hi };
      this.cachedMapCanvases[idx] = cached;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(cached.canvas, imgX, imgY, imgSize, imgSize);

    // Crisp image frame border
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.25)' : 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(imgX + 0.5, imgY + 0.5, imgSize - 1, imgSize - 1);

    // Subtle R_500 reference circle
    const rawHalfExt = finiteOr(this.bundle.half_extent_kpc, 0);
    const halfExt = rawHalfExt > 0 ? rawHalfExt : 1;
    const r500Kpc = finiteOr(this.bundle.r500_kpc, 0);
    const r500Frac = r500Kpc / Math.max(1e-6, halfExt);
    if (rawHalfExt > 0 && r500Frac > 0.08 && r500Frac < 0.98) {
      ctx.save();
      ctx.strokeStyle = mapData.diverging
        ? 'rgba(17, 19, 24, 0.35)'
        : 'rgba(255, 255, 255, 0.28)';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(imgX + imgSize * 0.5, imgY + imgSize * 0.5, r500Frac * imgSize * 0.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Extraction beam circle + crosshair (synchronized across all 4 panels)
    const beamNx = (finiteOr(this.beamX, 0) / Math.max(1e-6, halfExt) + 1) * 0.5;
    const beamNy = (1 - finiteOr(this.beamY, 0) / Math.max(1e-6, halfExt)) * 0.5;
    const bxPx = imgX + beamNx * imgSize;
    const byPx = imgY + beamNy * imgSize;
    const rawApKpc = this.spectrum?.aperture_kpc;
    const apKpc = typeof rawApKpc === 'number' && Number.isFinite(rawApKpc) && rawApKpc > 0 ? rawApKpc : halfExt * 0.07;
    const apPx = Math.max(5, (apKpc / Math.max(1e-6, halfExt)) * imgSize * 0.5);

    ctx.save();
    ctx.beginPath();
    ctx.rect(imgX, imgY, imgSize, imgSize);
    ctx.clip();

    if (Number.isFinite(bxPx) && Number.isFinite(byPx) && Number.isFinite(apPx)) {
      // Locked beam aperture ring
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.arc(bxPx, byPx, apPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(bxPx, byPx, apPx + 1.4, 0, Math.PI * 2);
      ctx.stroke();

      // Beam center tick
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(bxPx - 4, byPx);
      ctx.lineTo(bxPx + 4, byPx);
      ctx.moveTo(bxPx, byPx - 4);
      ctx.lineTo(bxPx, byPx + 4);
      ctx.stroke();
    }

    // Synchronized live hover crosshair
    if (this.hoverNorm && Number.isFinite(this.hoverNorm.nx) && Number.isFinite(this.hoverNorm.ny)) {
      const hx = imgX + clampFinite(this.hoverNorm.nx, 0, 1, 0.5) * imgSize;
      const hy = imgY + clampFinite(this.hoverNorm.ny, 0, 1, 0.5) * imgSize;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(imgX, hy);
      ctx.lineTo(imgX + imgSize, hy);
      ctx.moveTo(hx, imgY);
      ctx.lineTo(hx, imgY + imgSize);
      ctx.stroke();
    }
    ctx.restore();

    // Shared CARTA & DS9 Inspector overlay (WCS Grid, Planck18 scalebar, N/E compass, regions, frozen crosshair)
    this.inspector.drawMapOverlays(
      ctx,
      { x: imgX, y: imgY, w: imgSize, h: imgSize },
      this.buildMapDescriptor(this.bundle, mapData),
    );

    // Scalebar in bottom-left corner of map (hidden when Planck18 WCS Grid dual scalebar is active)
    if (!this.inspector.isWcsGridVisible() && rawHalfExt > 0) {
      const barKpc = halfExt >= 500 ? 500 : halfExt >= 100 ? 100 : halfExt >= 20 ? 20 : 5;
      const barPx = Math.max(16, Math.min(imgSize * 0.45, (barKpc / (2 * halfExt)) * imgSize));
      const sbX = imgX + 8;
      const sbY = imgY + imgSize - 10;
      ctx.fillStyle = 'rgba(8, 10, 16, 0.65)';
      ctx.fillRect(sbX - 3, sbY - 14, barPx + 22, 18);
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(sbX, sbY);
      ctx.lineTo(sbX + barPx, sbY);
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.font = `600 9.5px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${barKpc} kpc`, sbX, sbY - 2);
    }

    // Vertical colorbar on the right
    for (let cy = 0; cy < imgSize; cy++) {
      const t = 1 - cy / Math.max(1, imgSize - 1);
      const [r, g, b] = sampleRgb(stops, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, imgY + cy, cbW, 1.5);
    }
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.25)' : 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(cbX + 0.5, imgY + 0.5, cbW - 1, imgSize - 1);

    const hiDisp = cached.hi;
    const loDisp = cached.lo;
    const midDisp = mapData.diverging
      ? 0
      : isHdr && stretchMode !== 'linear' && loDisp > 0 && hiDisp > loDisp
        ? Math.sqrt(loDisp * hiDisp)
        : 0.5 * (loDisp + hiDisp);

    ctx.fillStyle = isLight ? '#2a303c' : '#cbd5e1';
    ctx.font = `500 9px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(formatSci(hiDisp, 1), cbX + cbW + 4, imgY);
    ctx.textBaseline = 'middle';
    ctx.fillText(
      mapData.diverging ? '0' : formatSci(midDisp, 1),
      cbX + cbW + 4,
      imgY + imgSize * 0.5,
    );
    ctx.textBaseline = 'bottom';
    ctx.fillText(formatSci(loDisp, 1), cbX + cbW + 4, imgY + imgSize);
  }

  private updatePanelReadouts(): void {
    if (!this.bundle) {
      const fallback = this.mapEmptyMsg === 'Loading map...' ? 'Click pixel to extract beam' : this.mapEmptyMsg;
      for (const el of this.panelReadouts) {
        if (el) el.textContent = fallback;
      }
      return;
    }
    const rawHalf = finiteOr(this.bundle.half_extent_kpc, 0);
    const half = rawHalf > 0 ? rawHalf : 1;
    const nx = clampFinite(
      this.hoverNorm ? this.hoverNorm.nx : (finiteOr(this.beamX, 0) / Math.max(1e-6, half) + 1) * 0.5,
      0,
      1,
      0.5,
    );
    const ny = clampFinite(
      this.hoverNorm ? this.hoverNorm.ny : (1 - finiteOr(this.beamY, 0) / Math.max(1e-6, half)) * 0.5,
      0,
      1,
      0.5,
    );
    for (let i = 0; i < 4; i++) {
      const m = this.getPanelMap(i);
      const el = this.panelReadouts[i];
      if (!el) continue;
      if (!m || !isPositiveIntDim(m.width) || !isPositiveIntDim(m.height) || !m.values) {
        el.textContent = 'N/A';
        continue;
      }
      const ix = Math.max(0, Math.min(m.width - 1, Math.floor(nx * m.width)));
      const iy = Math.max(0, Math.min(m.height - 1, Math.floor((1 - ny) * m.height)));
      const valIdx = iy * m.width + ix;
      const val = valIdx < m.values.length ? m.values[valIdx] : Number.NaN;
      const spec = MAP_CATALOG.find((c) => c.id === m.kind);
      const unit = spec?.shortUnit ?? m.unit;
      el.innerHTML = formatMathHtml(`${formatSci(val, 2)} ${unit === 'dimensionless' ? '' : unit}`.trim());
    }
  }

  private drawSpectrum(): void {
    const canvas = this.specCanvasEl;
    const wrap = canvas?.parentElement;
    if (this.destroyed || !canvas || !wrap) return;
    const w = Math.max(240, Math.floor(finiteOr(wrap.clientWidth, 240)));
    const h = Math.max(180, Math.floor(finiteOr(wrap.clientHeight, 180)));
    const dpr = getCappedDpr();
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const isCvd = store.get().colorblindSafe;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = isLight ? '#fbfbf7' : '#0b0e15';
    ctx.fillRect(0, 0, w, h);

    const spec = this.spectrum;
    if (
      !spec ||
      !Array.isArray(spec.energy_kev) ||
      !Array.isArray(spec.flux) ||
      spec.energy_kev.length < 2
    ) {
      ctx.fillStyle = isLight ? '#5a6270' : '#8b95a7';
      ctx.font = `500 12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.specEmptyMsg, w * 0.5, h * 0.5);
      return;
    }

    const padL = 68;
    const padR = 14;
    const padT = 28;
    const padB = 34;
    const plotW = Math.max(40, w - padL - padR);
    const plotH = Math.max(40, h - padT - padB);

    const eArr = spec.energy_kev;
    const fArr = spec.flux;
    const intrArr = Array.isArray(spec.intrinsic_flux) ? spec.intrinsic_flux : [];
    const contArr = Array.isArray(spec.continuum) ? spec.continuum : [];
    const eMin = finiteOr(eArr[0], Number.NaN);
    const eMax = finiteOr(eArr[eArr.length - 1], Number.NaN);
    const eSpan = eMax - eMin;
    if (!Number.isFinite(eMin) || !Number.isFinite(eMax) || !Number.isFinite(eSpan) || eSpan <= 0) {
      ctx.fillStyle = isLight ? '#5a6270' : '#8b95a7';
      ctx.font = `500 12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('X-ray spectrum unavailable', w * 0.5, h * 0.5);
      return;
    }

    let yMaxInst = 0;
    let yMaxIntr = 0;
    for (let i = 0; i < fArr.length; i++) {
      if (Number.isFinite(fArr[i]) && fArr[i] > yMaxInst) yMaxInst = fArr[i];
    }
    for (let i = 0; i < intrArr.length; i++) {
      if (Number.isFinite(intrArr[i]) && intrArr[i] > yMaxIntr) yMaxIntr = intrArr[i];
    }
    const yPeak = yMaxInst > 0 ? yMaxInst : yMaxIntr > 0 ? yMaxIntr : 1;
    const yTop = yPeak * 1.15;

    const instLabel = typeof spec.instrument_label === 'string' ? spec.instrument_label : String(spec.instrument);
    const lineLabel = typeof spec.line_label === 'string' ? spec.line_label : String(spec.line_complex);
    canvas.setAttribute(
      'aria-label',
      `${instLabel} (${safeFixed(spec.fwhm_ev, 1, 'N/A')} eV) spectrum of ${lineLabel}, ` +
        `peak ${formatSci(yPeak, 2)} erg s⁻¹ keV⁻¹, v_bulk ${formatSignedVel(spec.recovered_v_bulk_kms)}, ` +
        `sigma_turb ${safeFixed(spec.recovered_sigma_turb_kms, 1, 'N/A')} km/s, T_sl ${safeFixed(spec.t_sl_kev, 2, 'N/A')} keV`,
    );

    const toX = (e: number) => padL + ((e - eMin) / eSpan) * plotW;
    const toY = (f: number) => padT + plotH - (Math.max(0, f) / yTop) * plotH;

    // Subtle horizontal & vertical grid lines
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.08)' : 'rgba(255, 255, 255, 0.07)';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (g / 4) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
    }
    for (let g = 0; g <= 5; g++) {
      const gx = padL + (g / 5) * plotW;
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + plotH);
      ctx.stroke();
    }

    // Rest-energy vertical markers
    const markerColor = isLight ? 'rgba(154, 101, 8, 0.65)' : 'rgba(240, 180, 75, 0.55)';
    ctx.save();
    ctx.strokeStyle = markerColor;
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.fillStyle = isLight ? '#8a5804' : '#f0b44b';
    ctx.font = `600 10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const markers = Array.isArray(spec.line_markers) ? spec.line_markers : [];
    for (const m of markers) {
      if (!m || !Number.isFinite(m.obs_energy_kev)) continue;
      const mx = toX(m.obs_energy_kev);
      if (mx >= padL && mx <= padL + plotW) {
        ctx.beginPath();
        ctx.moveTo(mx, padT);
        ctx.lineTo(mx, padT + plotH);
        ctx.stroke();
        ctx.fillText(typeof m.label === 'string' ? m.label : '', mx, padT - 4);
      }
    }
    ctx.restore();

    const traceFiniteSeries = (ys: number[]) => {
      ctx.beginPath();
      let started = false;
      const n = Math.min(eArr.length, ys.length);
      for (let i = 0; i < n; i++) {
        const eVal = eArr[i];
        const yVal = ys[i];
        if (!Number.isFinite(eVal) || !Number.isFinite(yVal)) {
          started = false;
          continue;
        }
        const x = toX(eVal);
        const y = toY(yVal);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    };

    // Thermal bremsstrahlung continuum baseline
    ctx.save();
    ctx.strokeStyle = isLight ? 'rgba(71, 85, 105, 0.55)' : 'rgba(148, 163, 184, 0.45)';
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1.1;
    traceFiniteSeries(contArr);
    ctx.restore();

    // Intrinsic (un-convolved) line profile (clipped to plot box so narrow spikes do not squash CCD spectra)
    const intrColor = isCvd
      ? isLight
        ? '#0072B2'
        : '#56B4E9'
      : isLight
        ? 'rgba(15, 118, 110, 0.65)'
        : 'rgba(56, 189, 248, 0.55)';
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();
    ctx.strokeStyle = intrColor;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.25;
    traceFiniteSeries(intrArr);
    ctx.restore();

    // Convolved microcalorimeter instrument profile + soft gradient area fill
    const primaryStroke = isCvd
      ? isLight
        ? '#B84C00'
        : '#E69F00'
      : isLight
        ? '#b86e00'
        : '#f5b841';
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, isLight ? 'rgba(184, 110, 0, 0.24)' : 'rgba(245, 184, 65, 0.28)');
    grad.addColorStop(1, isLight ? 'rgba(184, 110, 0, 0.02)' : 'rgba(245, 184, 65, 0.01)');

    const fillCount = Math.min(eArr.length, fArr.length);
    let firstX: number | null = null;
    let lastX: number | null = null;
    ctx.beginPath();
    for (let i = 0; i < fillCount; i++) {
      const eVal = eArr[i];
      const fVal = fArr[i];
      if (!Number.isFinite(eVal) || !Number.isFinite(fVal)) continue;
      const x = toX(eVal);
      const y = toY(fVal);
      if (firstX === null) {
        firstX = x;
        ctx.moveTo(x, padT + plotH);
      }
      ctx.lineTo(x, y);
      lastX = x;
    }
    if (firstX !== null && lastX !== null) {
      ctx.lineTo(lastX, padT + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    ctx.strokeStyle = primaryStroke;
    ctx.lineWidth = 2;
    traceFiniteSeries(fArr);

    // Axes border
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.35)' : 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, padT + 0.5, plotW - 1, plotH - 1);

    // X-axis ticks (Energy keV)
    ctx.fillStyle = isLight ? '#334155' : '#94a3b8';
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let g = 0; g <= 4; g++) {
      const frac = g / 4;
      const eTick = eMin + frac * eSpan;
      const gx = padL + frac * plotW;
      ctx.fillText(eTick.toFixed(3), gx, padT + plotH + 4);
    }
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillStyle = isLight ? '#1e293b' : '#cbd5e1';
    drawMathText(ctx, 'Photon Energy [keV]', padL + plotW * 0.5, padT + plotH + 18, {
      align: 'center',
      baseline: 'top',
    });

    // Y-axis ticks (physical specific luminosity in erg s^-1 keV^-1) + rotated Y-axis title
    ctx.font = `500 9px ${UI_MONO}`;
    ctx.fillStyle = isLight ? '#334155' : '#94a3b8';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let g = 0; g <= 4; g++) {
      const frac = 1 - g / 4;
      const gy = padT + (g / 4) * plotH;
      const val = frac * yTop;
      ctx.fillText(g === 4 ? '0' : formatSci(val, 1), padL - 6, gy);
    }
    ctx.save();
    ctx.translate(12, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.fillStyle = isLight ? '#1e293b' : '#cbd5e1';
    drawMathText(ctx, 'L_E [erg s⁻¹ keV⁻¹]', 0, 0, {
      align: 'center',
      baseline: 'middle',
    });
    ctx.restore();

    // Compact legend in top-left + physical peak label in top-right of plot
    const legX = padL + 8;
    const legY = padT + 10;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = primaryStroke;
    ctx.fillRect(legX, legY - 1.5, 12, 2.5);
    ctx.fillStyle = isLight ? '#1e293b' : '#e2e8f0';
    ctx.fillText(`${instLabel} (${safeFixed(spec.fwhm_ev, 1, 'N/A')} eV)`, legX + 16, legY);

    ctx.font = `500 9.5px ${UI_MONO}`;
    ctx.fillStyle = isLight ? '#475569' : '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(`Peak ${formatSci(yPeak, 2)} erg s⁻¹ keV⁻¹`, padL + plotW - 6, legY);

    ctx.strokeStyle = intrColor;
    ctx.setLineDash([4, 2]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(legX, legY + 14);
    ctx.lineTo(legX + 12, legY + 14);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = isLight ? '#475569' : '#94a3b8';
    ctx.fillText('Intrinsic (thermal + Doppler)', legX + 16, legY + 14);
  }

  private renderMetrics(): void {
    if (!this.metricsGridEl || !this.beamStripEl) return;
    const s = this.spectrum;
    const b = this.bundle;

    const vRec = s ? formatSignedVel(s.recovered_v_bulk_kms) : 'N/A';
    const vTrue = s ? `true ${formatSignedVel(s.true_v_bulk_kms)}` : '';
    const sigRec = s && Number.isFinite(s.recovered_sigma_turb_kms) ? `${s.recovered_sigma_turb_kms.toFixed(1)} km/s` : 'N/A';
    const sigTrue = s && Number.isFinite(s.true_sigma_turb_kms) ? `true ${s.true_sigma_turb_kms.toFixed(1)} km/s` : '';
    const tslVal =
      s && Number.isFinite(s.t_sl_kev)
        ? `${s.t_sl_kev.toFixed(2)} keV`
        : b && Number.isFinite(b.t_sl_global_kev)
          ? `${b.t_sl_global_kev.toFixed(2)} keV`
          : 'N/A';
    const tmwSub = s && Number.isFinite(s.t_mw_kev) ? `T_mw ${s.t_mw_kev.toFixed(2)} keV` : '';
    const lxVal = b ? `${formatSci(b.lx_soft_erg_s, 2)} erg/s` : s ? `${formatSci(s.lx_soft_erg_s, 2)} erg/s` : 'N/A';
    const lxHardSub = b ? `2-10 keV: ${formatSci(b.lx_hard_erg_s, 2)}` : '';
    const y500Val = b ? `${formatSci(b.y500_kpc2, 2)} kpc²` : 'N/A';
    const r500Sub = b && Number.isFinite(b.r500_kpc) ? `R₅₀₀ = ${Math.round(b.r500_kpc)} kpc` : '';
    const beamPos = `(${Math.round(finiteOr(this.beamX, 0))}, ${Math.round(finiteOr(this.beamY, 0))}) kpc`;
    const expFactor = s?.aperture_expansion_factor;
    const expTag =
      typeof expFactor === 'number' && Number.isFinite(expFactor) && expFactor > 1.01
        ? ` (${expFactor.toFixed(2)}×)`
        : '';
    const beamSub =
      s && Number.isFinite(s.aperture_kpc) && Number.isFinite(s.beam_cells)
        ? `r = ${Math.round(s.aperture_kpc)} kpc${expTag}, ${s.beam_cells} cells`
        : '';

    this.metricsGridEl.innerHTML = `
      <div class="mm-metric-card">
        <div class="mm-metric-label">${formatMathHtml('Bulk Velocity v_bulk')}</div>
        <div class="mm-metric-val mono">${formatMathHtml(vRec)}</div>
        <div class="mm-metric-sub mono">${formatMathHtml(vTrue)}</div>
      </div>
      <div class="mm-metric-card">
        <div class="mm-metric-label">${formatMathHtml('Turbulence σ_turb')}</div>
        <div class="mm-metric-val mono">${formatMathHtml(sigRec)}</div>
        <div class="mm-metric-sub mono">${formatMathHtml(sigTrue)}</div>
      </div>
      <div class="mm-metric-card">
        <div class="mm-metric-label">${formatMathHtml('Mazzotta T_sl')}</div>
        <div class="mm-metric-val mono">${escapeHtml(tslVal)}</div>
        <div class="mm-metric-sub mono">${formatMathHtml(tmwSub)}</div>
      </div>
      <div class="mm-metric-card">
        <div class="mm-metric-label">${formatMathHtml('Soft X-Ray L_X (0.5-2 keV)')}</div>
        <div class="mm-metric-val mono">${formatMathHtml(lxVal)}</div>
        <div class="mm-metric-sub mono">${formatMathHtml(lxHardSub)}</div>
      </div>
      <div class="mm-metric-card">
        <div class="mm-metric-label">${formatMathHtml('Integrated SZ Y_500')}</div>
        <div class="mm-metric-val mono">${formatMathHtml(y500Val)}</div>
        <div class="mm-metric-sub mono">${formatMathHtml(r500Sub)}</div>
      </div>
      <div class="mm-metric-card">
        <div class="mm-metric-label">Extraction Beam</div>
        <div class="mm-metric-val mono">${escapeHtml(beamPos)}</div>
        <div class="mm-metric-sub mono">${escapeHtml(beamSub)}</div>
      </div>
    `;

    if (s) {
      this.beamStripEl.innerHTML = `
        <span class="mm-beam-chip"><span>DM</span><strong>${formatMathHtml(`${formatSci(s.beam_dm_pc_cm3, 2)} pc cm^-3`)}</strong></span>
        <span class="mm-beam-chip"><span>RM</span><strong>${formatMathHtml(`${formatSci(s.beam_rm_rad_m2, 2)} rad m^-2`)}</strong></span>
        <span class="mm-beam-chip"><span>${formatMathHtml('y')}</span><strong>${formatMathHtml(formatSci(s.beam_compton_y, 2))}</strong></span>
        <span class="mm-beam-chip"><span>${formatMathHtml('ΔT_kSZ')}</span><strong>${formatMathHtml(`${formatSci(s.beam_ksz_dt_uk, 2)} μK`)}</strong></span>
        <span class="mm-beam-chip"><span>${formatMathHtml('T_sl')}</span><strong>${safeFixed(s.t_sl_kev, 2, 'N/A')} keV</strong></span>
      `;
    } else {
      this.beamStripEl.textContent = 'Click any sky map pixel to extract beam multi-messenger observables.';
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.openState = false;
    this.cancelPendingWork();
    this.clearFitsRevokeTimers();
    this.el.setAttribute('aria-hidden', 'true');
    this.el.classList.remove('open');
    this._unbindBackdropGuard?.();
    this._unbindBackdropGuard = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.detachCanvases.forEach((fn) => fn());
    this.detachCanvases = [];
    this.inspector.destroy();
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }
}
