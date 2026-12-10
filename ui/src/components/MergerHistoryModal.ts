import {
  fetchActiveAssemblyHistory,
  fetchTngSimulations,
  loadAssemblyHistory,
  type AssemblyHistory,
  type CachedTngCutout,
  type HistoryDemoPreset,
  type MergerEvent,
  type MpbPoint,
  type TreeNode,
} from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { escapeCsvCell, triggerBlobDownload } from '../lib/exportUtils';
import { ModalFocusTrap } from '../lib/modalFocusTrap';

function csvFiniteFixed(value: unknown, digits: number): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '';
}

function csvFiniteExp(value: unknown, digits: number): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toExponential(digits) : '';
}

export function sanitizeMergerHistoryFilenamePart(raw: string, fallback = 'sim'): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || fallback;
}

export function buildMergerHistoryMpbCsv(h: AssemblyHistory): string {
  const lines: string[] = [
    'sim_name,subhalo_id,source_kind,snap_num,redshift,lookback_gyr,subfind_id,m200c_msun,mstar_msun,mstar_insitu_msun,mstar_exsitu_msun,mgas_msun,sfr_msun_yr,ssfr_yr_inv,z_gas_zsun,rhalf_star_kpc,mbh_msun,mdot_bh_msun_yr,eddington_ratio,chi_kin_threshold,cum_egy_therm_erg,cum_egy_kin_erg',
  ];
  for (const p of h.mpb) {
    lines.push(
      [
        escapeCsvCell(h.meta.sim_name),
        escapeCsvCell(h.meta.subhalo_id),
        escapeCsvCell(h.meta.source_kind),
        escapeCsvCell(p.snap_num),
        escapeCsvCell(csvFiniteFixed(p.redshift, 5)),
        escapeCsvCell(csvFiniteFixed(p.lookback_gyr, 5)),
        escapeCsvCell(p.subfind_id),
        escapeCsvCell(csvFiniteExp(p.m200c_msun, 4)),
        escapeCsvCell(csvFiniteExp(p.mstar_msun, 4)),
        escapeCsvCell(csvFiniteExp(p.mstar_insitu_msun, 4)),
        escapeCsvCell(csvFiniteExp(p.mstar_exsitu_msun, 4)),
        escapeCsvCell(csvFiniteExp(p.mgas_msun, 4)),
        escapeCsvCell(csvFiniteExp(p.sfr_msun_yr, 4)),
        escapeCsvCell(csvFiniteExp(p.ssfr_yr_inv, 4)),
        escapeCsvCell(csvFiniteFixed(p.z_gas_zsun, 4)),
        escapeCsvCell(csvFiniteFixed(p.rhalf_star_kpc, 4)),
        escapeCsvCell(csvFiniteExp(p.mbh_msun, 4)),
        escapeCsvCell(csvFiniteExp(p.mdot_bh_msun_yr, 4)),
        escapeCsvCell(csvFiniteExp(p.eddington_ratio, 4)),
        escapeCsvCell(csvFiniteExp(p.chi_kin_threshold, 4)),
        escapeCsvCell(csvFiniteExp(p.cum_egy_therm_erg, 4)),
        escapeCsvCell(csvFiniteExp(p.cum_egy_kin_erg, 4)),
      ].join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

export function buildMergerHistoryMergersCsv(h: AssemblyHistory): string {
  const lines: string[] = [
    'sim_name,subhalo_id,source_kind,merger_id,snap_num,redshift,t_lb_gyr,classification,mass_ratio,m1_msun,m2_msun,progenitor_subfind_id,gas_frac_progenitor,is_wet',
  ];
  for (const m of h.mergers) {
    lines.push(
      [
        escapeCsvCell(h.meta.sim_name),
        escapeCsvCell(h.meta.subhalo_id),
        escapeCsvCell(h.meta.source_kind),
        escapeCsvCell(m.merger_id),
        escapeCsvCell(m.snap_num),
        escapeCsvCell(csvFiniteFixed(m.redshift, 5)),
        escapeCsvCell(csvFiniteFixed(m.t_lb_gyr, 5)),
        escapeCsvCell(m.classification),
        escapeCsvCell(csvFiniteFixed(m.mass_ratio, 4)),
        escapeCsvCell(csvFiniteExp(m.m1_msun, 4)),
        escapeCsvCell(csvFiniteExp(m.m2_msun, 4)),
        escapeCsvCell(m.progenitor_subfind_id),
        escapeCsvCell(csvFiniteFixed(m.gas_frac_progenitor, 4)),
        escapeCsvCell(m.is_wet),
      ].join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}
export interface MergerHistoryModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface DagLayoutNode {
  node: TreeNode;
  x: number;
  y: number;
  r: number;
  merger: MergerEvent | null;
}

interface TimelinePin {
  merger: MergerEvent;
  px: number;
  py: number;
}

const CMAP_PLASMA: readonly [number, number, number][] = [
  [54, 18, 134],
  [139, 34, 165],
  [208, 76, 114],
  [248, 149, 64],
  [246, 233, 66],
];

const CMAP_VIRIDIS_LIGHT: readonly [number, number, number][] = [
  [68, 1, 84],
  [59, 82, 139],
  [33, 145, 140],
  [94, 184, 78],
  [196, 158, 16],
];

const CMAP_CIVIDIS: readonly [number, number, number][] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

function sampleGasFracColor(fgas: number, isLight: boolean, isCvd: boolean): string {
  const t = Math.max(0, Math.min(1, Number.isFinite(fgas) ? fgas : 0));
  const stops = isCvd ? CMAP_CIVIDIS : isLight ? CMAP_VIRIDIS_LIGHT : CMAP_PLASMA;
  const scaled = t * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  const r = Math.round(a[0] + (b[0] - a[0]) * frac);
  const g = Math.round(a[1] + (b[1] - a[1]) * frac);
  const bl = Math.round(a[2] + (b[2] - a[2]) * frac);
  return `rgb(${r}, ${g}, ${bl})`;
}

function safeLog10(v: number, floor = -16): number {
  if (!Number.isFinite(v) || v <= 0) return floor;
  const lg = Math.log10(v);
  return Number.isFinite(lg) ? Math.max(floor, lg) : floor;
}

function formatMassLog(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return 'N/A';
  return `10^${Math.log10(v).toFixed(2)} M☉`;
}

function formatSciErg(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '0';
  return `10^${Math.log10(v).toFixed(1)} erg`;
}

/** Planck 2015 lookback time approximation for top redshift ticks (matches Rust exact integrator). */
const Z_TICK_REF: readonly { z: number; tLb: number; label: string }[] = [
  { z: 0, tLb: 0.0, label: 'z=0' },
  { z: 0.2, tLb: 2.50, label: '0.2' },
  { z: 0.5, tLb: 5.19, label: '0.5' },
  { z: 1.0, tLb: 7.93, label: '1.0' },
  { z: 2.0, tLb: 10.51, label: '2.0' },
  { z: 4.0, tLb: 12.23, label: '4.0' },
];

let stylesInjected = false;
function ensureMergerHistoryStyles(): void {
  if (stylesInjected || typeof document === 'undefined') return;
  stylesInjected = true;
  if (document.getElementById('cgs-merger-history-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-merger-history-styles';
  style.textContent = `
    .mh-backdrop {
      align-items: center;
      padding: 18px;
      z-index: var(--z-modal, 200);
    }
    .mh-card {
      width: min(1320px, calc(100vw - 36px));
      height: min(800px, calc(var(--vh, 100vh) - 36px));
      max-height: calc(var(--vh, 100vh) - 36px);
      background: rgba(14, 18, 26, 0.97);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.56);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
    }
    [data-theme='light'] .mh-card {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.18);
      box-shadow: 0 20px 56px rgba(17, 19, 24, 0.22);
    }
    [data-theme='light'] .mh-milestones {
      background: #f2f0ea;
    }
    [data-theme='light'] .mh-badge-card {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.12);
    }
    [data-theme='light'] .mh-preset-group,
    [data-theme='light'] .mh-action-btn,
    [data-theme='light'] .mh-loader-drawer,
    [data-theme='light'] .mh-event-card {
      background: #f2f0ea;
      border-color: rgba(17, 19, 24, 0.14);
    }
    [data-theme='light'] .mh-preset-btn.active {
      background: #ffffff;
      color: #111318;
      box-shadow: 0 1px 2px rgba(17, 19, 24, 0.1);
    }
    .mh-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 14px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      flex-wrap: nowrap;
    }
    .mh-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
    }
    .mh-header-icon {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--gold) 14%, transparent);
      color: var(--gold);
      flex-shrink: 0;
    }
    .mh-title {
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.015em;
      margin: 0;
      white-space: nowrap;
    }
    .mh-subtitle {
      font-size: 11.5px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mh-header-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: nowrap;
      flex-shrink: 0;
    }
    @media (max-width: 1120px) {
      .mh-header {
        flex-wrap: wrap;
      }
      .mh-header-controls {
        flex-wrap: wrap;
      }
    }
    .mh-preset-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 8px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
    }
    .mh-preset-btn {
      font-size: 11.5px;
      font-weight: 500;
      padding: 4px 9px;
      border-radius: 6px;
      color: var(--text-secondary);
      transition: background-color 120ms ease, color 120ms ease;
      white-space: nowrap;
    }
    .mh-preset-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .mh-preset-btn.active {
      background: color-mix(in srgb, var(--gold) 18%, var(--bg-panel));
      color: var(--text-primary);
      font-weight: 600;
    }
    .mh-action-btn {
      font-size: 11.5px;
      font-weight: 500;
      padding: 4px 9px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
      transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
    }
    .mh-action-btn:hover {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }
    .mh-action-btn.active {
      border-color: var(--gold);
      color: var(--text-primary);
    }
    .mh-loader-drawer {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      flex-wrap: wrap;
      flex-shrink: 0;
    }
    .mh-loader-drawer[hidden] {
      display: none;
    }
    .mh-path-input {
      flex: 1 1 260px;
      min-width: 180px;
      height: 28px;
      padding: 0 9px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-panel);
      color: var(--text-primary);
      font-size: 12px;
    }
    .mh-cached-select {
      height: 28px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-panel);
      color: var(--text-primary);
      font-size: 11.5px;
      max-width: 240px;
    }
    .mh-loader-status {
      font-size: 11px;
      color: var(--text-muted);
    }
    .mh-loader-status.is-error {
      color: #f87171;
    }
    [data-theme='light'] .mh-loader-status.is-error {
      color: #b91c1c;
    }
    .mh-milestones {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 8px;
      padding: 8px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-elevated) 55%, var(--bg-panel));
      flex-shrink: 0;
    }
    .mh-badge-card {
      padding: 6px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .mh-badge-label {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mh-badge-val {
      font-size: 13px;
      font-weight: 650;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mh-badge-sub {
      font-size: 10.5px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mh-badge-card.is-gold {
      border-color: color-mix(in srgb, var(--gold) 45%, var(--border-hairline));
    }
    .mh-badge-card.is-kinetic {
      border-color: color-mix(in srgb, #a855f7 48%, var(--border-hairline));
    }
    .mh-badge-card.is-quenched {
      border-color: color-mix(in srgb, #ef4444 45%, var(--border-hairline));
    }
    .mh-workspace {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 3fr) minmax(290px, 2fr);
      overflow: hidden;
    }
    .mh-col-left {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      border-right: 1px solid var(--border-hairline);
      padding: 8px 12px 10px;
      gap: 6px;
    }
    .mh-col-right {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 8px 12px 10px;
      gap: 6px;
    }
    .mh-pane-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
      min-height: 20px;
    }
    .mh-pane-title {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .mh-pane-readout {
      font-size: 11px;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mh-canvas-wrap {
      flex: 1 1 auto;
      min-height: 0;
      position: relative;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas, #0b0e14);
      overflow: hidden;
    }
    [data-theme='light'] .mh-canvas-wrap {
      background: #fdfcf9;
    }
    .mh-canvas {
      display: block;
      width: 100%;
      height: 100%;
      cursor: crosshair;
    }
    .mh-event-card {
      flex-shrink: 0;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .mh-event-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-weight: 600;
    }
    .mh-event-tag {
      font-size: 10px;
      font-weight: 650;
      padding: 1px 6px;
      border-radius: 999px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .mh-event-tag.is-major {
      background: color-mix(in srgb, #f59e0b 24%, transparent);
      color: #fbbf24;
    }
    [data-theme='light'] .mh-event-tag.is-major {
      color: #92400e;
    }
    .mh-event-tag.is-minor {
      background: color-mix(in srgb, #14b8a6 22%, transparent);
      color: #2dd4bf;
    }
    [data-theme='light'] .mh-event-tag.is-minor {
      color: #0f766e;
    }
    .mh-event-tag.is-mini {
      background: color-mix(in srgb, var(--text-muted) 20%, transparent);
      color: var(--text-secondary);
    }
    .mh-event-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 4px 10px;
      font-size: 11px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
    }
    .mh-event-grid strong {
      color: var(--text-primary);
      font-weight: 600;
    }
    .mh-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 14px;
      border-top: 1px solid var(--border-hairline);
      font-size: 11px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    @media (max-width: 1040px) {
      .mh-milestones {
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 6px;
        padding: 6px 10px;
      }
      .mh-badge-val {
        font-size: 12px;
      }
      .mh-workspace {
        grid-template-columns: minmax(0, 1.35fr) minmax(260px, 1fr);
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .mh-preset-btn,
      .mh-action-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class MergerHistoryModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: MergerHistoryModalOptions;

  private subtitleEl!: HTMLElement;
  private milestonesEl!: HTMLElement;
  private loaderDrawerEl!: HTMLElement;
  private pathInputEl!: HTMLInputElement;
  private cachedSelectEl!: HTMLSelectElement;
  private loaderStatusEl!: HTMLElement;
  private timelineReadoutEl!: HTMLElement;
  private dagReadoutEl!: HTMLElement;
  private timelineWrapEl!: HTMLElement;
  private timelineCanvasEl!: HTMLCanvasElement;
  private dagWrapEl!: HTMLElement;
  private dagCanvasEl!: HTMLCanvasElement;
  private eventCardEl!: HTMLElement;

  private openState = false;
  private history: AssemblyHistory | null = null;
  private loading = false;

  // Synchronized hover & selection state
  private hoverLookbackGyr: number | null = null;
  private hoverMpbIdx: number | null = null;
  private selectedMergerId: number | null = null;
  private hoveredMergerId: number | null = null;
  private hoveredDagNodeId: number | null = null;

  // Cached hit-test geometry from latest renders
  private timelinePins: TimelinePin[] = [];
  private timelinePlotX = { left: 54, right: 500, tMax: 13.0 };
  private dagLayoutNodes: DagLayoutNode[] = [];

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(opts: MergerHistoryModalOptions = {}) {
    ensureMergerHistoryStyles();
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'merger-history-modal';
    this.el.className = 'modal-backdrop mh-backdrop';
    this.el.setAttribute('data-merger-history-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.drawAll();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="mh-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-merger-history-title"
        tabindex="-1"
        data-merger-history-dialog
      >
        <div class="mh-header">
          <div class="mh-title-group">
            <span class="mh-header-icon">${iconSvg('history-tree', 15)}</span>
            <h2 id="cgs-merger-history-title" class="mh-title">Cosmic Assembly History &amp; Merger Tree</h2>
            <span class="mh-subtitle mono" data-slot="mh-subtitle">Loading SubLink history...</span>
          </div>
          <div class="mh-header-controls">
            <div class="mh-preset-group" role="group" aria-label="Assembly history presets">
              <button type="button" class="mh-preset-btn active" data-mh-preset="mw_starforming" aria-pressed="true" data-tooltip="TNG50-1 Subhalo 488530 Milky Way-like star-forming disk">MW Disk (488530)</button>
              <button type="button" class="mh-preset-btn" data-mh-preset="quenched_elliptical" aria-pressed="false" data-tooltip="TNG50-1 Subhalo 342447 SMBH kinetic-mode quenched elliptical">Elliptical (342447)</button>
              <button type="button" class="mh-preset-btn" data-mh-preset="cluster_bcg" aria-pressed="false" data-tooltip="TNG-Cluster BCG rich multi-merger hierarchical DAG">Cluster BCG</button>
            </div>
            <button type="button" class="mh-action-btn" data-mh-toggle-loader aria-expanded="false" data-tooltip="Load local mpb.hdf5 / tree_extended.hdf5 or cached TNG tree">
              ${iconSvg('folder', 12)}<span>Load HDF5</span>
            </button>
            <button type="button" class="mh-action-btn" data-mh-export-csv data-tooltip="Export Main Progenitor Branch (MPB) timeline as RFC-4180 CSV">
              ${iconSvg('download', 12)}<span>MPB CSV</span>
            </button>
            <button type="button" class="mh-action-btn" data-mh-export-mergers-csv data-tooltip="Export merger catalog as RFC-4180 CSV">
              ${iconSvg('download', 12)}<span>Mergers CSV</span>
            </button>
            <button type="button" class="mh-action-btn" data-mh-export-png data-tooltip="Export high-resolution 3-track timeline and merger DAG PNG">
              <span>Export PNG</span>
            </button>
            <button type="button" class="icon-btn" data-mh-close aria-label="Close Cosmic History Explorer" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="mh-loader-drawer" data-slot="mh-loader-drawer" hidden>
          <input
            type="text"
            class="mh-path-input mono"
            data-slot="mh-path-input"
            placeholder="/path/to/mpb.hdf5 or tree_extended.0.hdf5 (SubLink / LHaloTree / CAESAR)"
            aria-label="Local merger tree HDF5 file path"
          />
          <button type="button" class="mh-action-btn" data-mh-load-path>Load Path</button>
          <select class="mh-cached-select mono" data-slot="mh-cached-select" aria-label="Cached TNG SubLink mpb.hdf5">
            <option value="">Cached TNG Trees (0)</option>
          </select>
          <span class="mh-loader-status mono" data-slot="mh-loader-status" role="status" aria-live="polite"></span>
        </div>

        <div class="mh-milestones" data-slot="mh-milestones"></div>

        <div class="mh-workspace">
          <section class="mh-col-left" aria-label="Synchronized Cosmic Assembly Timeline">
            <div class="mh-pane-bar">
              <span class="mh-pane-title">Cosmic Evolution Timeline (3 Synchronized Tracks)</span>
              <span class="mh-pane-readout mono" data-slot="mh-timeline-readout">Hover timeline to inspect epoch</span>
            </div>
            <div class="mh-canvas-wrap" data-slot="mh-timeline-wrap">
              <canvas role="img" class="mh-canvas" data-slot="mh-timeline-canvas" aria-label="Merger History mh timeline plot"></canvas>
            </div>
          </section>

          <section class="mh-col-right" aria-label="Interactive SubLink Merger Tree DAG">
            <div class="mh-pane-bar">
              <span class="mh-pane-title">SubLink Merger Tree DAG</span>
              <span class="mh-pane-readout mono" data-slot="mh-dag-readout">${formatMathHtml('Radius: log M★ | Color: f_gas')}</span>
            </div>
            <div class="mh-canvas-wrap" data-slot="mh-dag-wrap">
              <canvas role="img" class="mh-canvas" data-slot="mh-dag-canvas" aria-label="Merger History mh dag plot"></canvas>
            </div>
            <div class="mh-event-card" data-slot="mh-event-card"></div>
          </section>
        </div>

        <div class="mh-footer">
          <span class="mono">${formatMathHtml('Planck 2015 flat-ΛCDM (H_0=67.74, Ω_m=0.3089) | Weinberger+17 χ(M_BH)=min[0.002(M_BH/10^8 M_sun)^2, 0.1]')}</span>
          <span class="mono">Click merger pin or DAG node to lock readout | Esc to close</span>
        </div>
      </div>
    `;

    this.subtitleEl = this.el.querySelector('[data-slot="mh-subtitle"]')!;
    this.milestonesEl = this.el.querySelector('[data-slot="mh-milestones"]')!;
    this.loaderDrawerEl = this.el.querySelector('[data-slot="mh-loader-drawer"]')!;
    this.pathInputEl = this.el.querySelector('[data-slot="mh-path-input"]')!;
    this.cachedSelectEl = this.el.querySelector('[data-slot="mh-cached-select"]')!;
    this.loaderStatusEl = this.el.querySelector('[data-slot="mh-loader-status"]')!;
    this.timelineReadoutEl = this.el.querySelector('[data-slot="mh-timeline-readout"]')!;
    this.dagReadoutEl = this.el.querySelector('[data-slot="mh-dag-readout"]')!;
    this.timelineWrapEl = this.el.querySelector('[data-slot="mh-timeline-wrap"]')!;
    this.timelineCanvasEl = this.el.querySelector('[data-slot="mh-timeline-canvas"]')!;
    this.dagWrapEl = this.el.querySelector('[data-slot="mh-dag-wrap"]')!;
    this.dagCanvasEl = this.el.querySelector('[data-slot="mh-dag-canvas"]')!;
    this.eventCardEl = this.el.querySelector('[data-slot="mh-event-card"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    this.el.querySelector('[data-mh-close]')?.addEventListener('click', () => this.close());

    this.el.querySelectorAll<HTMLButtonElement>('[data-mh-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.mhPreset as HistoryDemoPreset;
        if (preset) {
          uisfx.play('select');
          void this.loadPreset(preset);
        }
      });
    });

    const toggleLoaderBtn = this.el.querySelector<HTMLButtonElement>('[data-mh-toggle-loader]');
    toggleLoaderBtn?.addEventListener('click', () => {
      const nextOpen = Boolean(this.loaderDrawerEl.hidden);
      this.loaderDrawerEl.hidden = !nextOpen;
      toggleLoaderBtn.classList.toggle('active', nextOpen);
      toggleLoaderBtn.setAttribute('aria-expanded', String(nextOpen));
      uisfx.play(nextOpen ? 'popover-open' : 'popover-close');
      if (nextOpen) {
        void this.refreshCachedTngTrees();
        requestAnimationFrame(() => this.pathInputEl.focus());
      }
      requestAnimationFrame(() => this.drawAll());
    });

    this.el.querySelector('[data-mh-load-path]')?.addEventListener('click', () => {
      void this.loadCustomPath();
    });

    this.pathInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.loadCustomPath();
      }
    });

    this.cachedSelectEl.addEventListener('change', () => {
      const val = this.cachedSelectEl.value;
      if (!val) return;
      const [sim, snapStr, subStr] = val.split('|');
      const snap = Number(snapStr);
      const subhalo_id = Number(subStr);
      if (sim && Number.isFinite(snap) && Number.isFinite(subhalo_id)) {
        void this.loadCachedTng(sim, snap, subhalo_id);
      }
    });

    this.el.querySelector('[data-mh-export-csv]')?.addEventListener('click', () => this.exportMpbCsv());
    this.el.querySelector('[data-mh-export-mergers-csv]')?.addEventListener('click', () => this.exportMergersCsv());
    this.el.querySelector('[data-mh-export-png]')?.addEventListener('click', () => this.exportPng());

    // Timeline hover & click
    this.timelineCanvasEl.addEventListener('mousemove', (e) => this.handleTimelinePointer(e, false));
    this.timelineCanvasEl.addEventListener('click', (e) => this.handleTimelinePointer(e, true));
    this.timelineCanvasEl.addEventListener('mouseleave', () => {
      this.hoverLookbackGyr = null;
      this.hoverMpbIdx = null;
      this.hoveredMergerId = null;
      this.syncTimelineReadout();
      this.drawAll();
    });

    // DAG hover & click
    this.dagCanvasEl.addEventListener('mousemove', (e) => this.handleDagPointer(e, false));
    this.dagCanvasEl.addEventListener('click', (e) => this.handleDagPointer(e, true));
    this.dagCanvasEl.addEventListener('mouseleave', () => {
      this.hoveredDagNodeId = null;
      this.hoveredMergerId = null;
      this.hoverLookbackGyr = null;
      this.hoverMpbIdx = null;
      this.syncTimelineReadout();
      this.drawAll();
    });

    this.ro = new ResizeObserver(() => {
      if (this.openState) this.drawAll();
    });
    this.ro.observe(this.timelineWrapEl);
    this.ro.observe(this.dagWrapEl);
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialPreset?: HistoryDemoPreset): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');

    if (initialPreset) {
      void this.loadPreset(initialPreset);
    } else if (!this.history) {
      void this.loadActive();
    } else {
      requestAnimationFrame(() => this.drawAll());
    }
  }

  close(opts: { silent?: boolean } = {}): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private setPresetButtons(active: HistoryDemoPreset | 'custom'): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-mh-preset]').forEach((btn) => {
      const isAct = btn.dataset.mhPreset === active;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', String(isAct));
    });
  }

  private async refreshCachedTngTrees(): Promise<void> {
    try {
      const resp = await fetchTngSimulations();
      const withMpb: CachedTngCutout[] = resp.cached_cutouts.filter((c) => c.has_mpb);
      this.cachedSelectEl.innerHTML = '';
      const def = document.createElement('option');
      def.value = '';
      def.textContent = `Cached TNG Trees (${withMpb.length})`;
      this.cachedSelectEl.appendChild(def);
      for (const c of withMpb) {
        const opt = document.createElement('option');
        opt.value = `${c.sim}|${c.snap}|${c.subhalo_id}`;
        opt.textContent = `${c.sim} Snap ${c.snap} Sub ${c.subhalo_id}`;
        this.cachedSelectEl.appendChild(opt);
      }
    } catch {
      // Offline or TNG cache unavailable
    }
  }

  private async loadActive(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.subtitleEl.textContent = 'Loading SubLink assembly history...';
    try {
      const hist = await fetchActiveAssemblyHistory();
      this.applyHistory(hist, this.inferPreset(hist));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.subtitleEl.textContent = `Failed to load history: ${msg}`;
    } finally {
      this.loading = false;
    }
  }

  async loadPreset(preset: HistoryDemoPreset): Promise<void> {
    this.setPresetButtons(preset);
    this.loading = true;
    this.subtitleEl.textContent = 'Loading preset merger tree...';
    try {
      const hist = await loadAssemblyHistory({ demo_preset: preset });
      this.applyHistory(hist, preset);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.subtitleEl.textContent = `Error: ${msg}`;
    } finally {
      this.loading = false;
    }
  }

  private async loadCustomPath(): Promise<void> {
    const raw = this.pathInputEl.value.trim();
    if (!raw) {
      this.loaderStatusEl.classList.add('is-error');
      this.loaderStatusEl.textContent = 'Enter a local .hdf5 or .json merger tree path';
      return;
    }
    this.loaderStatusEl.classList.remove('is-error');
    this.loaderStatusEl.textContent = 'Extracting SubLink / LHaloTree...';
    try {
      const hist = await loadAssemblyHistory({ path: raw });
      this.applyHistory(hist, 'custom');
      this.loaderStatusEl.textContent = `Loaded ${hist.meta.n_snaps} snaps, ${hist.meta.n_mergers_total} mergers`;
      uisfx.play('select');
      this.opts.onNotify?.('Loaded merger tree', `${hist.meta.sim_name} Subhalo ${hist.meta.subhalo_id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.loaderStatusEl.classList.add('is-error');
      this.loaderStatusEl.textContent = msg;
    }
  }

  private async loadCachedTng(sim: string, snap: number, subhalo_id: number): Promise<void> {
    this.loaderStatusEl.classList.remove('is-error');
    this.loaderStatusEl.textContent = `Loading cached ${sim} Sub ${subhalo_id}...`;
    try {
      const hist = await loadAssemblyHistory({ cached_tng: { sim, snap, subhalo_id } });
      this.applyHistory(hist, 'custom');
      this.loaderStatusEl.textContent = `Loaded cached ${sim} Sub ${subhalo_id}`;
      uisfx.play('select');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.loaderStatusEl.classList.add('is-error');
      this.loaderStatusEl.textContent = msg;
    }
  }

  private inferPreset(hist: AssemblyHistory): HistoryDemoPreset | 'custom' {
    if (hist.meta.source_kind !== 'demo_sublink') return 'custom';
    if (hist.meta.subhalo_id === 488530) return 'mw_starforming';
    if (hist.meta.subhalo_id === 342447) return 'quenched_elliptical';
    if (hist.meta.sim_name === 'TNG-Cluster') return 'cluster_bcg';
    return 'custom';
  }

  private applyHistory(hist: AssemblyHistory, preset: HistoryDemoPreset | 'custom'): void {
    this.history = hist;
    this.setPresetButtons(preset);
    this.hoverLookbackGyr = null;
    this.hoverMpbIdx = null;
    this.hoveredMergerId = null;
    this.hoveredDagNodeId = null;

    // Default selection: latest major merger if present, else largest merger
    const major = [...hist.mergers]
      .filter((m) => m.classification === 'major')
      .sort((a, b) => a.t_lb_gyr - b.t_lb_gyr)[0];
    this.selectedMergerId = major?.merger_id ?? hist.mergers[0]?.merger_id ?? null;

    this.subtitleEl.textContent = `${hist.meta.sim_name} | SubfindID ${hist.meta.subhalo_id} | ${hist.meta.n_snaps} snaps | ${hist.dag_nodes.length} DAG nodes`;
    this.dagReadoutEl.innerHTML = formatMathHtml(`${hist.dag_nodes.length} nodes | ${hist.meta.n_mergers_total} mergers | Color: f_gas`);
    const mergersCsvBtn = this.el.querySelector<HTMLButtonElement>('[data-mh-export-mergers-csv]');
    if (mergersCsvBtn) {
      mergersCsvBtn.disabled = hist.mergers.length === 0;
    }
    this.renderMilestones();
    this.renderEventCard();
    this.syncTimelineReadout();
    requestAnimationFrame(() => this.drawAll());
  }

  private renderMilestones(): void {
    const h = this.history;
    if (!h) {
      this.milestonesEl.innerHTML = '';
      return;
    }
    const m = h.meta;
    const lmmVal =
      m.last_major_merger_t_lb_gyr !== null && m.last_major_merger_z !== null
        ? `${m.last_major_merger_t_lb_gyr.toFixed(2)} Gyr`
        : 'None';
    const lmmSub =
      m.last_major_merger_z !== null ? `z = ${m.last_major_merger_z.toFixed(2)}` : 'No major merger';

    const kinVal =
      m.kinetic_switch_z !== null ? `z = ${m.kinetic_switch_z.toFixed(2)}` : 'Thermal Mode';
    const kinSub =
      m.kinetic_switch_t_lb_gyr !== null
        ? `t_lb = ${m.kinetic_switch_t_lb_gyr.toFixed(2)} Gyr`
        : 'λ_Edd > χ(M_BH)';

    const qVal = m.quenching_z !== null ? `z = ${m.quenching_z.toFixed(2)}` : 'Star-Forming';
    const qSub =
      m.quenching_t_lb_gyr !== null
        ? `t_lb = ${m.quenching_t_lb_gyr.toFixed(2)} Gyr`
        : 'log sSFR > -11';

    const exPct = `${(m.final_ex_situ_frac * 100).toFixed(1)}%`;

    this.milestonesEl.innerHTML = `
      <div class="mh-badge-card${m.n_major_mergers > 0 ? ' is-gold' : ''}">
        <span class="mh-badge-label">Major Mergers</span>
        <span class="mh-badge-val mono">${m.n_major_mergers} Major</span>
        <span class="mh-badge-sub mono">${m.n_minor_mergers} minor | ${m.n_mergers_total} total</span>
      </div>
      <div class="mh-badge-card">
        <span class="mh-badge-label">Last Major Merger</span>
        <span class="mh-badge-val mono">${escapeHtml(lmmVal)}</span>
        <span class="mh-badge-sub mono">${formatMathHtml(lmmSub)}</span>
      </div>
      <div class="mh-badge-card${m.kinetic_switch_z !== null ? ' is-kinetic' : ''}">
        <span class="mh-badge-label">AGN Kinetic Switch</span>
        <span class="mh-badge-val mono">${formatMathHtml(kinVal)}</span>
        <span class="mh-badge-sub mono">${formatMathHtml(kinSub)}</span>
      </div>
      <div class="mh-badge-card${m.quenching_z !== null ? ' is-quenched' : ''}">
        <span class="mh-badge-label">Quenching Epoch</span>
        <span class="mh-badge-val mono">${formatMathHtml(qVal)}</span>
        <span class="mh-badge-sub mono">${formatMathHtml(qSub)}</span>
      </div>
      <div class="mh-badge-card">
        <span class="mh-badge-label">Ex-Situ Stellar Frac</span>
        <span class="mh-badge-val mono">${escapeHtml(exPct)}</span>
        <span class="mh-badge-sub mono">In-situ ${(100 - m.final_ex_situ_frac * 100).toFixed(1)}%</span>
      </div>
    `;
  }

  private activeHighlightMerger(): MergerEvent | null {
    if (!this.history) return null;
    const id = this.hoveredMergerId ?? this.selectedMergerId;
    if (id === null) return null;
    return this.history.mergers.find((m) => m.merger_id === id) ?? null;
  }

  private renderEventCard(): void {
    const h = this.history;
    if (!h) {
      this.eventCardEl.innerHTML = '';
      return;
    }

    // Show hovered DAG non-merger node if explicitly hovering one without merger match
    if (this.hoveredDagNodeId !== null && this.hoveredMergerId === null) {
      const dn = h.dag_nodes.find((n) => n.node_id === this.hoveredDagNodeId);
      if (dn) {
        const roleLabel = dn.is_mpb ? 'Main Progenitor Branch' : `Progenitor Branch (Depth ${dn.branch_depth})`;
        this.eventCardEl.innerHTML = `
          <div class="mh-event-head">
            <span>${escapeHtml(roleLabel)}</span>
            <span class="mh-event-tag is-mini mono">Snap ${dn.snap_num}</span>
          </div>
          <div class="mh-event-grid mono">
            <span>${formatMathHtml('z')} = <strong>${dn.redshift.toFixed(2)}</strong></span>
            <span>${formatMathHtml('t_lb')} = <strong>${dn.lookback_gyr.toFixed(2)} Gyr</strong></span>
            <span>SubfindID <strong>${dn.subfind_id}</strong></span>
            <span>${formatMathHtml('M_*')} <strong>${formatMathHtml(formatMassLog(dn.mstar_msun))}</strong></span>
            <span>${formatMathHtml('f_gas')} <strong>${(dn.gas_frac * 100).toFixed(0)}%</strong></span>
            <span>Type <strong>${dn.gas_frac > 0.2 ? 'Gas-Rich' : 'Gas-Poor'}</strong></span>
          </div>
        `;
        return;
      }
    }

    const ev = this.activeHighlightMerger();
    if (!ev) {
      const last = h.mpb[h.mpb.length - 1];
      this.eventCardEl.innerHTML = `
        <div class="mh-event-head">
          <span>Main Progenitor Root (${formatMathHtml(`z = ${last ? last.redshift.toFixed(2) : '0.00'}`)})</span>
          <span class="mh-event-tag is-mini">MPB Only</span>
        </div>
        <div class="mh-event-grid mono">
          <span>SubfindID <strong>${h.meta.subhalo_id}</strong></span>
          <span>${formatMathHtml('M_*')} <strong>${last ? formatMathHtml(formatMassLog(last.mstar_msun)) : 'N/A'}</strong></span>
          <span>${formatMathHtml('M_BH')} <strong>${last ? formatMathHtml(formatMassLog(last.mbh_msun)) : 'N/A'}</strong></span>
        </div>
      `;
      return;
    }

    const clsClass =
      ev.classification === 'major'
        ? 'is-major'
        : ev.classification === 'minor'
          ? 'is-minor'
          : 'is-mini';
    const clsText =
      ev.classification === 'major'
        ? 'Major Merger'
        : ev.classification === 'minor'
          ? 'Minor Merger'
          : 'Mini Merger';

    this.eventCardEl.innerHTML = `
      <div class="mh-event-head">
        <span>Merger #${ev.merger_id} (SubfindID ${ev.progenitor_subfind_id})</span>
        <span class="mh-event-tag ${clsClass}">${clsText} | ${ev.is_wet ? 'Wet' : 'Dry'}</span>
      </div>
      <div class="mh-event-grid mono">
        <span>${formatMathHtml('z')} = <strong>${ev.redshift.toFixed(2)}</strong></span>
        <span>${formatMathHtml('t_lb')} = <strong>${ev.t_lb_gyr.toFixed(2)} Gyr</strong></span>
        <span>${formatMathHtml('μ = M_2/M_1')} <strong>${ev.mass_ratio.toFixed(3)}</strong></span>
        <span>${formatMathHtml('M_1')} <strong>${formatMathHtml(formatMassLog(ev.m1_msun))}</strong></span>
        <span>${formatMathHtml('M_2')} <strong>${formatMathHtml(formatMassLog(ev.m2_msun))}</strong></span>
        <span>${formatMathHtml('f_gas,2')} <strong>${(ev.gas_frac_progenitor * 100).toFixed(0)}%</strong></span>
      </div>
    `;
  }

  private syncTimelineReadout(): void {
    const h = this.history;
    if (!h || h.mpb.length === 0) {
      this.timelineReadoutEl.textContent = 'No assembly history loaded';
      return;
    }
    const pt: MpbPoint =
      this.hoverMpbIdx !== null && h.mpb[this.hoverMpbIdx]
        ? h.mpb[this.hoverMpbIdx]
        : h.mpb[h.mpb.length - 1];
    const logMstar = safeLog10(pt.mstar_msun, 0).toFixed(2);
    const logSsfr = safeLog10(pt.ssfr_yr_inv, -14).toFixed(1);
    const logLam = safeLog10(pt.eddington_ratio, -6).toFixed(1);
    this.timelineReadoutEl.textContent = `Snap ${pt.snap_num} | z=${pt.redshift.toFixed(2)} | t=${pt.lookback_gyr.toFixed(2)} Gyr | M★=${logMstar} | sSFR=${logSsfr} | λ=${logLam}`;
  }

  private handleTimelinePointer(e: MouseEvent, isClick: boolean): void {
    const h = this.history;
    if (!h || h.mpb.length === 0) return;
    const rect = this.timelineCanvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    // 1. Check merger pin proximity first
    let hitPin: TimelinePin | null = null;
    let bestPinDist = 14;
    for (const pin of this.timelinePins) {
      const d = Math.hypot(mx - pin.px, my - pin.py);
      if (d < bestPinDist) {
        bestPinDist = d;
        hitPin = pin;
      }
    }

    const { left, right, tMax } = this.timelinePlotX;
    const span = Math.max(1, right - left);
    const frac = Math.max(0, Math.min(1, (mx - left) / span));
    const tLb = tMax * (1 - frac);

    if (hitPin) {
      this.hoveredMergerId = hitPin.merger.merger_id;
      this.hoverLookbackGyr = hitPin.merger.t_lb_gyr;
      if (isClick) {
        this.selectedMergerId = hitPin.merger.merger_id;
        uisfx.play('select');
      }
    } else {
      this.hoveredMergerId = null;
      this.hoverLookbackGyr = tLb;
    }

    // Nearest MPB point in lookback time
    let bestIdx = 0;
    let bestDt = Infinity;
    const targetT = this.hoverLookbackGyr ?? tLb;
    for (let i = 0; i < h.mpb.length; i++) {
      const dt = Math.abs(h.mpb[i].lookback_gyr - targetT);
      if (dt < bestDt) {
        bestDt = dt;
        bestIdx = i;
      }
    }
    this.hoverMpbIdx = bestIdx;
    this.hoveredDagNodeId = hitPin ? hitPin.merger.progenitor_node_id : h.mpb[bestIdx].subhalo_id;

    this.syncTimelineReadout();
    this.renderEventCard();
    this.drawAll();
  }

  private handleDagPointer(e: MouseEvent, isClick: boolean): void {
    const h = this.history;
    if (!h || this.dagLayoutNodes.length === 0) return;
    const rect = this.dagCanvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    let hit: DagLayoutNode | null = null;
    let bestDist = 16;
    for (const dn of this.dagLayoutNodes) {
      const d = Math.hypot(mx - dn.x, my - dn.y);
      if (d < Math.max(bestDist, dn.r + 5)) {
        bestDist = d;
        hit = dn;
      }
    }

    if (!hit) {
      this.hoveredDagNodeId = null;
      this.hoveredMergerId = null;
      this.hoverLookbackGyr = null;
      this.hoverMpbIdx = null;
      this.syncTimelineReadout();
      this.renderEventCard();
      this.drawAll();
      return;
    }

    this.hoveredDagNodeId = hit.node.node_id;
    this.hoverLookbackGyr = hit.merger ? hit.merger.t_lb_gyr : hit.node.lookback_gyr;

    if (hit.merger) {
      this.hoveredMergerId = hit.merger.merger_id;
      if (isClick) {
        this.selectedMergerId = hit.merger.merger_id;
        uisfx.play('select');
      }
    } else {
      this.hoveredMergerId = null;
    }

    // Sync MPB hover index to same lookback time
    let bestIdx = 0;
    let bestDt = Infinity;
    for (let i = 0; i < h.mpb.length; i++) {
      const dt = Math.abs(h.mpb[i].lookback_gyr - this.hoverLookbackGyr);
      if (dt < bestDt) {
        bestDt = dt;
        bestIdx = i;
      }
    }
    this.hoverMpbIdx = bestIdx;

    this.syncTimelineReadout();
    this.renderEventCard();
    this.drawAll();
  }

  private drawAll(): void {
    this.drawTimeline();
    this.drawDag();
  }

  private getThemeColors() {
    const st = store.get();
    const isLight = st.theme === 'light';
    const isCvd = st.colorblindSafe;
    return {
      isLight,
      isCvd,
      bg: isLight ? '#fdfcf9' : '#0b0e14',
      panelBg: isLight ? '#f7f5ef' : '#10151f',
      grid: isLight ? 'rgba(17, 19, 24, 0.09)' : 'rgba(226, 232, 240, 0.08)',
      axis: isLight ? 'rgba(17, 19, 24, 0.34)' : 'rgba(226, 232, 240, 0.28)',
      text: isLight ? '#181a20' : '#e6ebf3',
      muted: isLight ? '#555b66' : '#8d99ae',
      crosshair: isLight ? 'rgba(180, 118, 0, 0.72)' : 'rgba(246, 193, 92, 0.75)',
      m200: isCvd ? '#E69F00' : isLight ? '#b46900' : '#f4b942',
      mstar: isLight ? '#1e293b' : '#f1f5f9',
      insituFill: isLight ? 'rgba(59, 130, 246, 0.16)' : 'rgba(96, 165, 250, 0.18)',
      exsituFill: isLight ? 'rgba(217, 119, 6, 0.22)' : 'rgba(245, 158, 11, 0.24)',
      mgas: isCvd ? '#56B4E9' : isLight ? '#0d7c86' : '#38bdf8',
      sfr: isCvd ? '#0072B2' : isLight ? '#0369a1' : '#38bdf8',
      ssfr: isCvd ? '#D55E00' : isLight ? '#c23645' : '#fb7185',
      sfmsBand: isLight ? 'rgba(22, 163, 74, 0.10)' : 'rgba(74, 222, 128, 0.10)',
      quenchLine: isLight ? 'rgba(185, 28, 28, 0.65)' : 'rgba(248, 113, 113, 0.7)',
      mbh: isCvd ? '#CC79A7' : isLight ? '#7c3aed' : '#c084fc',
      lambda: isCvd ? '#E69F00' : isLight ? '#b45309' : '#fbbf24',
      chi: isCvd ? '#009E73' : isLight ? '#0f766e' : '#34d399',
      kineticBand: isLight ? 'rgba(147, 51, 234, 0.10)' : 'rgba(168, 85, 247, 0.14)',
      majorPin: isLight ? '#b45309' : '#fbbf24',
      minorPin: isLight ? '#0f766e' : '#2dd4bf',
      spine: isLight ? '#1f2937' : '#e2e8f0',
    };
  }

  private drawTimeline(exportCtx?: CanvasRenderingContext2D, forcedW?: number, forcedH?: number): void {
    const h = this.history;
    const w = forcedW ?? Math.max(300, Math.floor(this.timelineWrapEl.clientWidth));
    const ht = forcedH ?? Math.max(300, Math.floor(this.timelineWrapEl.clientHeight));

    let ctx: CanvasRenderingContext2D | null = exportCtx ?? null;
    if (!ctx) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (this.timelineCanvasEl.width !== Math.round(w * dpr) || this.timelineCanvasEl.height !== Math.round(ht * dpr)) {
        this.timelineCanvasEl.width = Math.round(w * dpr);
        this.timelineCanvasEl.height = Math.round(ht * dpr);
      }
      ctx = this.timelineCanvasEl.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const c = this.getThemeColors();
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, ht);

    if (!h || h.mpb.length === 0) {
      ctx.fillStyle = c.muted;
      ctx.font = '12px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No assembly history loaded', w * 0.5, ht * 0.5);
      return;
    }

    const padL = 52;
    const padR = 46;
    const padTop = 24;
    const padBot = 30;
    const trackGap = 14;
    const plotW = Math.max(120, w - padL - padR);
    const totalTrackH = Math.max(180, ht - padTop - padBot - trackGap * 2);
    const trackH = totalTrackH / 3;

    const tMax = Math.max(12.6, Math.ceil((h.mpb[0].lookback_gyr + 0.3) * 2) / 2);
    if (!exportCtx) {
      this.timelinePlotX = { left: padL, right: padL + plotW, tMax };
    }
    const xOfT = (tLb: number) => padL + (1 - Math.max(0, Math.min(tMax, tLb)) / tMax) * plotW;

    const tracks = [
      { y0: padTop, y1: padTop + trackH, title: '1. Mass Assembly [log₁₀ M/M☉]' },
      { y0: padTop + trackH + trackGap, y1: padTop + trackH * 2 + trackGap, title: '2. Star Formation & Quenching' },
      { y0: padTop + (trackH + trackGap) * 2, y1: padTop + trackH * 3 + trackGap * 2, title: '3. SMBH Growth & Weinberger+17 Feedback Mode' },
    ];

    // Draw top Redshift z ticks
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = c.muted;
    for (const zt of Z_TICK_REF) {
      if (zt.tLb > tMax) continue;
      const x = xOfT(zt.tLb);
      ctx.fillText(zt.label, x, padTop - 8);
      ctx.strokeStyle = c.grid;
      ctx.lineWidth = 1;
      for (const tr of tracks) {
        ctx.beginPath();
        ctx.moveTo(x, tr.y0);
        ctx.lineTo(x, tr.y1);
        ctx.stroke();
      }
    }

    // Track backgrounds & borders
    for (const tr of tracks) {
      ctx.fillStyle = c.panelBg;
      ctx.fillRect(padL, tr.y0, plotW, tr.y1 - tr.y0);
      ctx.strokeStyle = c.axis;
      ctx.lineWidth = 1;
      ctx.strokeRect(padL, tr.y0, plotW, tr.y1 - tr.y0);
    }

    // =========================================================================
    // TRACK 1: Mass Assembly (M200c, Mstar + In-Situ/Ex-Situ shading, Mgas) + Merger Pins
    // =========================================================================
    {
      const tr = tracks[0];
      const m200Vals = h.mpb.map((p) => safeLog10(p.m200c_msun, 7));
      const mstarVals = h.mpb.map((p) => safeLog10(p.mstar_msun, 7));
      const mgasVals = h.mpb.map((p) => safeLog10(p.mgas_msun, 7));
      const insituVals = h.mpb.map((p) => safeLog10(p.mstar_insitu_msun, 6.5));
      const exsituVals = h.mpb.map((p) => safeLog10(p.mstar_exsitu_msun, 6.5));

      let yMin = Math.min(...mstarVals, ...mgasVals, ...m200Vals);
      let yMax = Math.max(...mstarVals, ...mgasVals, ...m200Vals);
      yMin = Math.floor(Math.max(7.0, yMin - 0.3));
      yMax = Math.ceil(yMax + 0.5);
      const innerTop = tr.y0 + 20;
      const innerBot = tr.y1 - 4;
      const yOf = (v: number) => innerBot - ((v - yMin) / Math.max(0.5, yMax - yMin)) * (innerBot - innerTop);

      // Horizontal grid & left Y labels
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      const step = yMax - yMin > 5 ? 2 : 1;
      for (let v = Math.ceil(yMin); v <= yMax; v += step) {
        const y = yOf(v);
        if (y < innerTop - 2 || y > innerBot + 2) continue;
        ctx.strokeStyle = c.grid;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillStyle = c.muted;
        ctx.fillText(String(v), padL - 6, y + 3);
      }

      // Shaded Ex-Situ band between log(M_insitu) and log(M_star)
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, innerTop - 4, plotW, tr.y1 - (innerTop - 4));
      ctx.clip();

      // In-situ fill down to bottom
      ctx.beginPath();
      h.mpb.forEach((p, idx) => {
        const x = xOfT(p.lookback_gyr);
        const y = yOf(Math.max(yMin, insituVals[idx]));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.lineTo(xOfT(h.mpb[h.mpb.length - 1].lookback_gyr), tr.y1);
      ctx.lineTo(xOfT(h.mpb[0].lookback_gyr), tr.y1);
      ctx.closePath();
      ctx.fillStyle = c.insituFill;
      ctx.fill();

      // Ex-situ contribution wedge between M_insitu and M_star
      ctx.beginPath();
      h.mpb.forEach((p, idx) => {
        const x = xOfT(p.lookback_gyr);
        const y = yOf(Math.max(yMin, mstarVals[idx]));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let idx = h.mpb.length - 1; idx >= 0; idx--) {
        const x = xOfT(h.mpb[idx].lookback_gyr);
        const y = yOf(Math.max(yMin, insituVals[idx]));
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = c.exsituFill;
      ctx.fill();

      // Ex-situ dashed line
      ctx.strokeStyle = c.m200;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      h.mpb.forEach((p, idx) => {
        const x = xOfT(p.lookback_gyr);
        const y = yOf(Math.max(yMin, exsituVals[idx]));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      // M200c, Mgas, Mstar lines
      const drawLine = (vals: number[], stroke: string, width: number) => {
        ctx!.strokeStyle = stroke;
        ctx!.lineWidth = width;
        ctx!.beginPath();
        h.mpb.forEach((p, idx) => {
          const x = xOfT(p.lookback_gyr);
          const y = yOf(vals[idx]);
          if (idx === 0) ctx!.moveTo(x, y);
          else ctx!.lineTo(x, y);
        });
        ctx!.stroke();
      };
      drawLine(m200Vals, c.m200, 1.9);
      drawLine(mgasVals, c.mgas, 1.7);
      drawLine(mstarVals, c.mstar, 2.2);

      // Merger pins along Track 1
      const pins: TimelinePin[] = [];
      const activeEvId = this.hoveredMergerId ?? this.selectedMergerId;
      for (const m of h.mergers) {
        if (m.classification === 'mini') continue;
        const x = xOfT(m.t_lb_gyr);
        const isMajor = m.classification === 'major';
        const isSel = m.merger_id === activeEvId;
        const pinColor = isMajor ? c.majorPin : c.minorPin;

        ctx.strokeStyle = pinColor;
        ctx.globalAlpha = isSel ? 0.95 : 0.55;
        ctx.lineWidth = isSel ? 2.0 : 1.2;
        ctx.setLineDash(isMajor ? [] : [3, 2]);
        ctx.beginPath();
        ctx.moveTo(x, tr.y0 + 18);
        ctx.lineTo(x, tr.y1);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;

        const py = tr.y0 + (isMajor ? 22 : 30);
        ctx.fillStyle = pinColor;
        ctx.beginPath();
        ctx.arc(x, py, isSel ? 5.2 : isMajor ? 4.2 : 3.2, 0, Math.PI * 2);
        ctx.fill();
        if (isSel) {
          ctx.strokeStyle = c.text;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        pins.push({ merger: m, px: x, py });
      }
      if (!exportCtx) {
        this.timelinePins = pins;
      }
      ctx.restore();

      // Track 1 title & inline legend
      ctx.font = '600 10.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = c.text;
      ctx.fillText(tr.title, padL + 8, tr.y0 + 13);

      const legendItems: [string, string][] = [
        ['M₂₀₀c', c.m200],
        ['M★', c.mstar],
        ['M_gas', c.mgas],
        ['Major', c.majorPin],
        ['Minor', c.minorPin],
      ];
      let lx = padL + plotW - 6;
      ctx.font = '10px system-ui, -apple-system, sans-serif';
      for (let i = legendItems.length - 1; i >= 0; i--) {
        const [lbl, col] = legendItems[i];
        ctx.fillStyle = col;
        const drawnW = drawMathText(ctx, lbl, lx, tr.y0 + 13, { align: 'right' });
        lx -= drawnW + 10;
      }
    }

    // =========================================================================
    // TRACK 2: Star Formation Rate & Specific SFR + SFMS Band + Quenching Epoch
    // =========================================================================
    {
      const tr = tracks[1];
      const sfrVals = h.mpb.map((p) => safeLog10(p.sfr_msun_yr, -2.5));
      const ssfrVals = h.mpb.map((p) => safeLog10(p.ssfr_yr_inv, -13.2));

      const sfrMin = Math.floor(Math.min(-1.5, ...sfrVals) - 0.2);
      const sfrMax = Math.ceil(Math.max(1.5, ...sfrVals) + 0.3);
      const ssfrMin = -13.2;
      const ssfrMax = -8.4;

      const innerTop = tr.y0 + 20;
      const innerBot = tr.y1 - 4;
      const ySfr = (v: number) => innerBot - ((v - sfrMin) / Math.max(1, sfrMax - sfrMin)) * (innerBot - innerTop);
      const ySsfr = (v: number) => innerBot - ((v - ssfrMin) / (ssfrMax - ssfrMin)) * (innerBot - innerTop);

      // Left axis ticks (log SFR)
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      for (let v = Math.ceil(sfrMin); v <= sfrMax; v += Math.max(1, Math.round((sfrMax - sfrMin) / 4))) {
        const y = ySfr(v);
        if (y < innerTop - 2 || y > innerBot + 2) continue;
        ctx.strokeStyle = c.grid;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillStyle = c.sfr;
        ctx.fillText(String(v), padL - 6, y + 3);
      }

      // Right axis ticks (log sSFR)
      ctx.textAlign = 'left';
      for (const sv of [-13, -12, -11, -10, -9]) {
        const y = ySsfr(sv);
        if (y < innerTop - 2 || y > innerBot + 2) continue;
        ctx.fillStyle = c.ssfr;
        ctx.fillText(String(sv), padL + plotW + 6, y + 3);
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, innerTop - 4, plotW, tr.y1 - (innerTop - 4));
      ctx.clip();

      // SFMS shaded band (log sSFR in [-10.5, -9.2])
      const sfmsTop = ySsfr(-9.2);
      const sfmsBot = ySsfr(-10.5);
      ctx.fillStyle = c.sfmsBand;
      ctx.fillRect(padL, sfmsTop, plotW, sfmsBot - sfmsTop);

      // Quenching threshold line at log sSFR = -11
      const yQuench = ySsfr(-11.0);
      ctx.strokeStyle = c.quenchLine;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, yQuench);
      ctx.lineTo(padL + plotW, yQuench);
      ctx.stroke();
      ctx.setLineDash([]);

      // Quenching epoch marker
      if (h.meta.quenching_t_lb_gyr !== null && h.meta.quenching_z !== null) {
        const qx = xOfT(h.meta.quenching_t_lb_gyr);
        ctx.strokeStyle = c.quenchLine;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(qx, tr.y0);
        ctx.lineTo(qx, tr.y1);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = c.ssfr;
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = qx > padL + plotW - 95 ? 'right' : 'left';
        ctx.fillText(
          `Quenched z=${h.meta.quenching_z.toFixed(2)}`,
          qx + (qx > padL + plotW - 95 ? -5 : 5),
          tr.y1 - 8,
        );
      }

      // log SFR curve
      ctx.strokeStyle = c.sfr;
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      h.mpb.forEach((p, idx) => {
        const x = xOfT(p.lookback_gyr);
        const y = ySfr(sfrVals[idx]);
        if (idx === 0) ctx!.moveTo(x, y);
        else ctx!.lineTo(x, y);
      });
      ctx.stroke();

      // log sSFR curve
      ctx.strokeStyle = c.ssfr;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      h.mpb.forEach((p, idx) => {
        const x = xOfT(p.lookback_gyr);
        const y = ySsfr(ssfrVals[idx]);
        if (idx === 0) ctx!.moveTo(x, y);
        else ctx!.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();

      ctx.font = '600 10.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = c.text;
      ctx.fillText(tr.title, padL + 8, tr.y0 + 13);

      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      ctx.fillStyle = c.ssfr;
      ctx.fillText('log sSFR (R)', padL + plotW - 6, tr.y0 + 13);
      const rW = ctx.measureText('log sSFR (R)').width;
      ctx.fillStyle = c.sfr;
      ctx.fillText('log SFR (L)', padL + plotW - 16 - rW, tr.y0 + 13);
    }

    // =========================================================================
    // TRACK 3: SMBH Growth, Eddington Ratio vs. Weinberger+17 chi(M_BH), Kinetic Band
    // =========================================================================
    {
      const tr = tracks[2];
      const lamVals = h.mpb.map((p) => safeLog10(p.eddington_ratio, -5.5));
      const chiVals = h.mpb.map((p) => safeLog10(p.chi_kin_threshold, -5.5));
      const mbhVals = h.mpb.map((p) => safeLog10(p.mbh_msun, 5.5));

      const lamMin = -5.2;
      const lamMax = 0.3;
      const bhMin = Math.floor(Math.min(6.0, ...mbhVals) - 0.2);
      const bhMax = Math.ceil(Math.max(8.5, ...mbhVals) + 0.3);

      const innerTop = tr.y0 + 20;
      const innerBot = tr.y1 - 4;
      const yLam = (v: number) => innerBot - ((v - lamMin) / (lamMax - lamMin)) * (innerBot - innerTop);
      const yBh = (v: number) => innerBot - ((v - bhMin) / Math.max(1, bhMax - bhMin)) * (innerBot - innerTop);

      // Left axis ticks (log lambda_Edd / chi)
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      for (const lv of [-5, -4, -3, -2, -1, 0]) {
        const y = yLam(lv);
        if (y < innerTop - 2 || y > innerBot + 2) continue;
        ctx.strokeStyle = c.grid;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillStyle = c.lambda;
        ctx.fillText(String(lv), padL - 6, y + 3);
      }

      // Right axis ticks (log M_BH)
      ctx.textAlign = 'left';
      for (let bv = Math.ceil(bhMin); bv <= bhMax; bv += Math.max(1, Math.round((bhMax - bhMin) / 4))) {
        const y = yBh(bv);
        if (y < innerTop - 2 || y > innerBot + 2) continue;
        ctx.fillStyle = c.mbh;
        ctx.fillText(String(bv), padL + plotW + 6, y + 3);
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, innerTop - 4, plotW, tr.y1 - (innerTop - 4));
      ctx.clip();

      // Kinetic Feedback Mode shaded band
      if (h.meta.kinetic_switch_t_lb_gyr !== null) {
        const kx = xOfT(h.meta.kinetic_switch_t_lb_gyr);
        ctx.fillStyle = c.kineticBand;
        ctx.fillRect(kx, tr.y0, padL + plotW - kx, tr.y1 - tr.y0);
        ctx.strokeStyle = c.mbh;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(kx, tr.y0);
        ctx.lineTo(kx, tr.y1);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = c.mbh;
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'left';
        ctx.fillText(
          `Kinetic Mode (z<${(h.meta.kinetic_switch_z ?? 0).toFixed(2)})`,
          Math.min(kx + 5, padL + plotW - 135),
          tr.y1 - 8,
        );
      }

      // log M_BH curve
      ctx.strokeStyle = c.mbh;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      h.mpb.forEach((p, idx) => {
        const x = xOfT(p.lookback_gyr);
        const y = yBh(mbhVals[idx]);
        if (idx === 0) ctx!.moveTo(x, y);
        else ctx!.lineTo(x, y);
      });
      ctx.stroke();

      // Weinberger+17 chi(M_BH) dashed threshold curve
      ctx.strokeStyle = c.chi;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      h.mpb.forEach((p, idx) => {
        const x = xOfT(p.lookback_gyr);
        const y = yLam(chiVals[idx]);
        if (idx === 0) ctx!.moveTo(x, y);
        else ctx!.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      // Eddington ratio lambda_Edd curve
      ctx.strokeStyle = c.lambda;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      h.mpb.forEach((p, idx) => {
        const x = xOfT(p.lookback_gyr);
        const y = yLam(lamVals[idx]);
        if (idx === 0) ctx!.moveTo(x, y);
        else ctx!.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();

      // Cumulative feedback energy badge
      const last = h.mpb[h.mpb.length - 1];
      ctx.font = '600 10.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = c.text;
      ctx.fillText(tr.title, padL + 8, tr.y0 + 13);

      ctx.font = '10px system-ui, -apple-system, sans-serif';
      const egyText = `E_kin ${formatSciErg(last.cum_egy_kin_erg)} | E_th ${formatSciErg(last.cum_egy_therm_erg)}`;
      ctx.fillStyle = c.muted;
      drawMathText(ctx, egyText, padL + plotW - 6, tr.y0 + 13, { align: 'right' });
    }

    // Bottom Lookback Time X-axis labels
    const botY = tracks[2].y1;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = c.muted;
    for (let t = 0; t <= Math.floor(tMax); t += 2) {
      const x = xOfT(t);
      ctx.fillText(String(t), x, botY + 13);
    }
    ctx.font = '600 10.5px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = c.text;
    ctx.fillText('Lookback Time [Gyr]', padL + plotW * 0.5, ht - 5);

    // Synchronized vertical hover crosshair across all 3 tracks
    if (this.hoverLookbackGyr !== null && !exportCtx) {
      const hx = xOfT(this.hoverLookbackGyr);
      ctx.save();
      ctx.strokeStyle = c.crosshair;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, tracks[0].y0);
      ctx.lineTo(hx, tracks[2].y1);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawDag(exportCtx?: CanvasRenderingContext2D, forcedW?: number, forcedH?: number): void {
    const h = this.history;
    const w = forcedW ?? Math.max(240, Math.floor(this.dagWrapEl.clientWidth));
    const ht = forcedH ?? Math.max(260, Math.floor(this.dagWrapEl.clientHeight));

    let ctx: CanvasRenderingContext2D | null = exportCtx ?? null;
    if (!ctx) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (this.dagCanvasEl.width !== Math.round(w * dpr) || this.dagCanvasEl.height !== Math.round(ht * dpr)) {
        this.dagCanvasEl.width = Math.round(w * dpr);
        this.dagCanvasEl.height = Math.round(ht * dpr);
      }
      ctx = this.dagCanvasEl.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const c = this.getThemeColors();
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, ht);

    if (!h || h.dag_nodes.length === 0) {
      ctx.fillStyle = c.muted;
      ctx.font = '12px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No merger tree nodes available', w * 0.5, ht * 0.5);
      return;
    }

    const padL = 42;
    const padR = 16;
    const padTop = 30;
    const padBot = 38;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(140, ht - padTop - padBot);

    const tMax = Math.max(12.6, Math.ceil((h.mpb[0]?.lookback_gyr ?? 12.6) * 2) / 2);
    // High-z (high t_lb) at top, z=0 (t_lb=0) at bottom
    const yOfT = (tLb: number) => padTop + (1 - Math.max(0, Math.min(tMax, tLb)) / tMax) * plotH;

    // Horizontal redshift guide lines
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    for (const zt of Z_TICK_REF) {
      if (zt.tLb > tMax) continue;
      const y = yOfT(zt.tLb);
      ctx.strokeStyle = c.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillStyle = c.muted;
      ctx.fillText(zt.label, padL - 6, y + 3);
    }

    // Build layout positions: MPB on center spine; incoming merger branches fan out cleanly left/right
    const spineX = padL + plotW * 0.5;
    const nodePos = new Map<number, { x: number; y: number; r: number }>();
    const mergerByProg = new Map<number, MergerEvent>();
    for (const m of h.mergers) {
      mergerByProg.set(m.progenitor_node_id, m);
    }

    const nodeRadius = (mstar: number, isMpb: boolean) => {
      const lm = safeLog10(mstar, 7.5);
      const norm = Math.max(0, Math.min(1, (lm - 8.0) / 4.2));
      return (isMpb ? 4.2 : 3.2) + norm * (isMpb ? 6.2 : 5.2);
    };

    // Place MPB nodes first
    for (const n of h.dag_nodes) {
      if (n.is_mpb) {
        nodePos.set(n.node_id, {
          x: spineX,
          y: yOfT(n.lookback_gyr),
          r: nodeRadius(n.mstar_msun, true),
        });
      }
    }

    // Group non-MPB nodes by tracing up to their depth-1 merger root
    const nodeById = new Map<number, TreeNode>();
    for (const n of h.dag_nodes) nodeById.set(n.node_id, n);

    const branchRootOf = new Map<number, number>();
    for (const m of h.mergers) {
      branchRootOf.set(m.progenitor_node_id, m.progenitor_node_id);
    }

    const resolveBranchRoot = (id: number): number | null => {
      let cur: number | null = id;
      let guard = 0;
      while (cur !== null && guard < 40) {
        guard += 1;
        if (branchRootOf.has(cur)) return branchRootOf.get(cur)!;
        const nd = nodeById.get(cur);
        if (!nd || nd.is_mpb || nd.parent_node_id === null) return null;
        cur = nd.parent_node_id;
      }
      return null;
    };

    // Assign alternating left/right lane offsets to mergers ordered by lookback time
    const sortedMergers = [...h.mergers].sort((a, b) => a.t_lb_gyr - b.t_lb_gyr);
    const branchLaneOffset = new Map<number, number>();
    sortedMergers.forEach((m, idx) => {
      const side = idx % 2 === 0 ? -1 : 1;
      const tier = Math.floor(idx / 2) % 3;
      const mag = (0.22 + tier * 0.13) * plotW;
      branchLaneOffset.set(m.progenitor_node_id, side * Math.min(plotW * 0.44, mag));
    });

    for (const n of h.dag_nodes) {
      if (n.is_mpb) continue;
      const bRoot = resolveBranchRoot(n.node_id);
      const baseOff = bRoot !== null ? (branchLaneOffset.get(bRoot) ?? plotW * 0.25) : plotW * 0.25;
      const depthBoost = n.branch_depth >= 2 ? Math.sign(baseOff) * plotW * 0.1 : 0;
      const mInfo = bRoot !== null ? mergerByProg.get(bRoot) : undefined;
      const dtFromMerge = mInfo ? Math.max(0, n.lookback_gyr - mInfo.t_lb_gyr) : 0.5;
      const flare = 0.65 + 0.35 * Math.min(1, dtFromMerge / 2.2);
      const x = Math.max(padL + 12, Math.min(w - padR - 12, spineX + baseOff * flare + depthBoost));
      nodePos.set(n.node_id, {
        x,
        y: yOfT(n.lookback_gyr),
        r: nodeRadius(n.mstar_msun, false),
      });
    }

    const activeEv = this.activeHighlightMerger();
    const activeBranchRoot = activeEv?.progenitor_node_id ?? null;

    // Draw edges (secondary branches first, bold MPB spine on top)
    for (const e of h.dag_edges) {
      if (e.is_mpb) continue;
      const pFrom = nodePos.get(e.from_node_id);
      const pTo = nodePos.get(e.to_node_id);
      if (!pFrom || !pTo) continue;
      const bRoot = resolveBranchRoot(e.from_node_id);
      const isHighlight = activeBranchRoot !== null && bRoot === activeBranchRoot;
      const mEv = mergerByProg.get(e.from_node_id);
      const isMajor = mEv?.classification === 'major';
      const isMinor = mEv?.classification === 'minor';

      ctx.strokeStyle = isHighlight
        ? isMajor
          ? c.majorPin
          : c.minorPin
        : isMajor
          ? c.majorPin
          : isMinor
            ? c.minorPin
            : c.axis;
      ctx.globalAlpha = isHighlight ? 1.0 : e.is_merger ? 0.78 : 0.45;
      ctx.lineWidth = isHighlight ? 2.6 : isMajor ? 1.9 : 1.3;
      ctx.beginPath();
      ctx.moveTo(pFrom.x, pFrom.y);
      const midY = 0.5 * (pFrom.y + pTo.y);
      ctx.bezierCurveTo(pFrom.x, midY, pTo.x, midY, pTo.x, pTo.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Bold MPB spine edges
    ctx.strokeStyle = c.spine;
    ctx.lineWidth = 2.6;
    for (const e of h.dag_edges) {
      if (!e.is_mpb) continue;
      const pFrom = nodePos.get(e.from_node_id);
      const pTo = nodePos.get(e.to_node_id);
      if (!pFrom || !pTo) continue;
      ctx.beginPath();
      ctx.moveTo(pFrom.x, pFrom.y);
      ctx.lineTo(pTo.x, pTo.y);
      ctx.stroke();
    }

    // Synchronized horizontal hover epoch band on DAG
    if (this.hoverLookbackGyr !== null && !exportCtx) {
      const hy = yOfT(this.hoverLookbackGyr);
      ctx.save();
      ctx.strokeStyle = c.crosshair;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, hy);
      ctx.lineTo(w - padR, hy);
      ctx.stroke();
      ctx.restore();
    }

    // Draw nodes + Major/Minor badges
    const layoutList: DagLayoutNode[] = [];
    for (const n of h.dag_nodes) {
      const pos = nodePos.get(n.node_id);
      if (!pos) continue;
      const mEv = mergerByProg.get(n.node_id) ?? null;
      const bRoot = n.is_mpb ? null : resolveBranchRoot(n.node_id);
      const isHighlight =
        n.node_id === this.hoveredDagNodeId ||
        (activeBranchRoot !== null && bRoot === activeBranchRoot);

      ctx.fillStyle = sampleGasFracColor(n.gas_frac, c.isLight, c.isCvd);
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, isHighlight ? pos.r + 1.4 : pos.r, 0, Math.PI * 2);
      ctx.fill();

      if (mEv && mEv.classification === 'major') {
        ctx.strokeStyle = c.majorPin;
        ctx.lineWidth = isHighlight ? 2.6 : 2.0;
        ctx.stroke();
      } else if (mEv && mEv.classification === 'minor') {
        ctx.strokeStyle = c.minorPin;
        ctx.lineWidth = isHighlight ? 2.2 : 1.6;
        ctx.stroke();
      } else if (isHighlight || n.is_mpb) {
        ctx.strokeStyle = isHighlight ? c.crosshair : c.bg;
        ctx.lineWidth = isHighlight ? 2.0 : 1.1;
        ctx.stroke();
      }

      layoutList.push({ node: n, x: pos.x, y: pos.y, r: pos.r, merger: mEv });
    }

    // Second pass: draw Major/Minor ratio badges cleanly above all nodes
    for (const item of layoutList) {
      const mEv = item.merger;
      if (!mEv || (mEv.classification !== 'major' && mEv.classification !== 'minor')) continue;
      const badgeColor = mEv.classification === 'major' ? c.majorPin : c.minorPin;
      const tag = `${mEv.classification === 'major' ? 'M' : 'm'} ${mEv.mass_ratio.toFixed(2)}`;
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const onLeft = item.x < spineX;
      const tw = ctx.measureText(tag).width;
      const tx = onLeft ? item.x - (item.r + 5) : item.x + (item.r + 5);
      const pillX = onLeft ? tx - tw - 3 : tx - 3;
      ctx.fillStyle = c.bg;
      ctx.globalAlpha = 0.9;
      ctx.fillRect(pillX, item.y - 6.5, tw + 6, 12.5);
      ctx.globalAlpha = 1;
      ctx.textAlign = onLeft ? 'right' : 'left';
      ctx.fillStyle = badgeColor;
      ctx.fillText(tag, tx, item.y + 3);
    }

    if (!exportCtx) {
      this.dagLayoutNodes = layoutList;
    }

    // Header label (High-z top -> z=0 Root bottom)
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = c.muted;
    ctx.textAlign = 'left';
    ctx.fillText('High-z Progenitors', padL + 4, 16);
    ctx.textAlign = 'right';
    ctx.fillText(`Root SubfindID ${h.meta.subhalo_id}`, w - padR, 16);

    // Compact f_gas colorbar at bottom of DAG canvas
    const barW = Math.min(160, plotW * 0.56);
    const barH = 7;
    const barX = padL + (plotW - barW) * 0.5;
    const barY = ht - 18;
    for (let i = 0; i < barW; i++) {
      ctx.fillStyle = sampleGasFracColor(i / Math.max(1, barW - 1), c.isLight, c.isCvd);
      ctx.fillRect(barX + i, barY, 1.5, barH);
    }
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 0.8;
    ctx.strokeRect(barX, barY, barW, barH);

    ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = c.muted;
    ctx.textAlign = 'right';
    ctx.fillText('Dry (0)', barX - 5, barY + 6.5);
    ctx.textAlign = 'left';
    drawMathText(ctx, 'Wet (1) f_{gas}', barX + barW + 5, barY + 6.5, { align: 'left', size: 10, color: c.muted });
  }

  private exportMpbCsv(): void {
    const h = this.history;
    if (!h) return;

    const simSlug = sanitizeMergerHistoryFilenamePart(h.meta.sim_name, 'sim');
    const subId = Number.isFinite(h.meta.subhalo_id) ? String(Math.trunc(h.meta.subhalo_id)) : '0';
    const filename = `halosight_history_${simSlug}_sub${subId}_mpb.csv`;

    const mpbCsv = buildMergerHistoryMpbCsv(h);
    triggerBlobDownload(new Blob([mpbCsv], { type: 'text/csv;charset=utf-8' }), filename);

    uisfx.play('click');
    this.opts.onNotify?.('Exported MPB timeline CSV', `${h.mpb.length} snaps | ${filename}`);
  }

  private exportMergersCsv(): void {
    const h = this.history;
    if (!h || h.mergers.length === 0) return;

    const simSlug = sanitizeMergerHistoryFilenamePart(h.meta.sim_name, 'sim');
    const subId = Number.isFinite(h.meta.subhalo_id) ? String(Math.trunc(h.meta.subhalo_id)) : '0';
    const filename = `halosight_history_${simSlug}_sub${subId}_mergers.csv`;

    const mergersCsv = buildMergerHistoryMergersCsv(h);
    triggerBlobDownload(new Blob([mergersCsv], { type: 'text/csv;charset=utf-8' }), filename);

    uisfx.play('click');
    this.opts.onNotify?.('Exported merger catalog CSV', `${h.mergers.length} mergers | ${filename}`);
  }

  private exportPng(): void {
    const h = this.history;
    if (!h) return;
    const outW = 1320;
    const outH = 740;
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = outW * scale;
    canvas.height = outH * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const c = this.getThemeColors();
    ctx.scale(scale, scale);
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, outW, outH);

    // Header title banner
    ctx.fillStyle = c.text;
    ctx.font = '600 16px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(
      `Cosmic Assembly History & Merger Tree | ${h.meta.sim_name} SubfindID ${h.meta.subhalo_id}`,
      18,
      28,
    );

    // Left timeline (790px)
    ctx.save();
    ctx.translate(10, 42);
    this.drawTimeline(ctx, 790, outH - 54);
    ctx.restore();

    // Right DAG (500px)
    ctx.save();
    ctx.translate(810, 42);
    this.drawDag(ctx, 500, outH - 54);
    ctx.restore();

    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `halosight_merger_tree_${h.meta.sim_name.toLowerCase()}_sub${h.meta.subhalo_id}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    uisfx.play('click');
    this.opts.onNotify?.('Saved Merger Tree PNG', `${outW * scale}x${outH * scale}px`);
  }

  dispose(): void {
    this.ro?.disconnect();
    this.unsubStore?.();
  }

  destroy(): void {
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
