import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  augmentScriptWithUpload,
  createRealDataBridgeBar,
  resolveHonestEngineProvenance,
  type RealDataBridgeBarHandle,
  type ToolkitUploadInspectResult,
} from '../lib/toolkitRealDataBridge';
export type SkirtTabId = 'maps' | 'sed' | 'export' | 'lab';
export type SkirtExportSubTab = 'ski' | 'radmc3d_inp' | 'run_py' | 'bibtex';

interface SkirtPresetSpec {
  id: string;
  label: string;
  inclination_deg: number;
  log10_mstar_msun: number;
  sfr_msun_yr: number;
  dust_to_metal_ratio: number;
  log10_mdust_msun: number;
  scale_radius_kpc: number;
  dust_scale_height_kpc: number;
  stellar_scale_height_kpc: number;
  dust_mix: string;
  dust_beta: number;
  redshift: number;
  alma_band_um: number;
}

interface SkirtSedPoint {
  wavelength_um: number;
  k_ext_ratio: number;
  albedo: number;
  intrinsic_stellar_lsun: number;
  direct_stellar_lsun: number;
  scattered_light_lsun: number;
  attenuated_stellar_lsun: number;
  dust_emission_lsun: number;
  total_lsun: number;
  total_flux_mjy: number;
}

interface SkirtInclinationPoint {
  inclination_deg: number;
  tau_v: number;
  a_v_mag: number;
  a_fuv_mag: number;
  f_absorbed: number;
}

interface SkirtExternalEngineStatus {
  active_engine: string;
  dual_engine_mode: string;
  skirt_cli_detected: boolean;
  radmc3d_cli_detected: boolean;
  recommended_skirt_command: string;
  recommended_radmc3d_command: string;
}

interface SkirtToolkitResponse {
  preset: string;
  dust_mix: string;
  dust_mix_label: string;
  inclination_deg: number;
  log10_mstar_msun: number;
  log10_mdust_msun: number;
  sfr_msun_yr: number;
  dust_to_metal_ratio: number;
  scale_radius_kpc: number;
  dust_scale_height_kpc: number;
  stellar_scale_height_kpc: number;
  dust_beta: number;
  redshift: number;
  optical_band_um: number;
  alma_band_um: number;
  tau_v_face_on: number;
  tau_v_inclined: number;
  a_v_mag: number;
  a_v_face_on_mag: number;
  a_v_edge_on_mag: number;
  a_fuv_mag: number;
  f_absorbed: number;
  energy_balance_ratio: number;
  t_dust_k: number;
  l_bol_stellar_lsun: number;
  l_ir_lsun: number;
  v_band_scattered_fraction: number;
  alma_flux_mjy: number;
  sed: SkirtSedPoint[];
  inclination_curve: SkirtInclinationPoint[];
  map_size: number;
  fov_kpc: number;
  optical_map: number[];
  optical_map_peak_mjy_sr: number;
  alma_map: number[];
  alma_map_peak_mjy_sr: number;
  tau_v_map: number[];
  tau_v_map_peak: number;
  skirt_ski_xml: string;
  radmc3d_inp: string;
  run_radmc3d_py: string;
  bibtex: string;
  presets: SkirtPresetSpec[];
  engine_status?: SkirtExternalEngineStatus;
}

export interface SkirtToolkitModalOptions {
  onClose?: () => void;
  onNotify?: (title: string, subtitle?: string) => void;
}

const OPTICAL_STOPS: readonly RgbStop[] = [
  [8, 10, 18],
  [28, 42, 74],
  [78, 108, 152],
  [175, 196, 218],
  [248, 240, 224],
  [255, 252, 244],
];

const ALMA_STOPS: readonly RgbStop[] = [
  [12, 8, 20],
  [68, 18, 72],
  [158, 44, 62],
  [226, 114, 34],
  [248, 196, 74],
  [255, 248, 210],
];

const TAU_STOPS: readonly RgbStop[] = [
  [10, 14, 24],
  [24, 64, 96],
  [36, 134, 142],
  [108, 194, 128],
  [236, 226, 114],
];

function fmtNum(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return '--';
  if (Math.abs(val) >= 1e4 || (Math.abs(val) > 0 && Math.abs(val) < 1e-2)) {
    return val.toExponential(digits);
  }
  return val.toFixed(digits);
}

let skirtStylesInjected = false;

function ensureSkirtStyles(): void {
  if (skirtStylesInjected) return;
  skirtStylesInjected = true;
  const style = document.createElement('style');
  style.id = 'skirt-toolkit-modal-styles';
  style.textContent = `
    .skirt-backdrop { z-index: var(--z-modal, 200); }
    .skirt-card {
      width: min(1180px, 95vw);
      max-height: 91vh;
      display: flex;
      flex-direction: column;
      background: var(--bg-panel, #0e1118);
      color: var(--text-primary, #f1f5f9);
      border: 1px solid var(--border-subtle, rgba(255,255,255,0.14));
      border-radius: 12px;
      overflow: hidden;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
    }
    [data-theme="light"] .skirt-card {
      background: #ffffff;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.18);
      box-shadow: 0 20px 48px rgba(15, 23, 42, 0.18);
    }
    .skirt-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-subtle, rgba(255,255,255,0.12));
    }
    .skirt-title-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .skirt-title { margin: 0; font-size: 15px; font-weight: 650; letter-spacing: -0.01em; }
    .skirt-badge {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(245, 185, 66, 0.16);
      color: #f5b942;
      border: 1px solid rgba(245, 185, 66, 0.35);
      white-space: nowrap;
    }
    [data-theme="light"] .skirt-badge {
      background: rgba(154, 91, 4, 0.12);
      color: #854d0e;
      border-color: rgba(154, 91, 4, 0.30);
    }
    .skirt-header-actions { display: flex; align-items: center; gap: 8px; }
    .skirt-body {
      display: grid;
      grid-template-columns: 270px minmax(0, 1fr);
      min-height: 0;
      flex: 1;
      overflow: hidden;
    }
    .skirt-body.skirt-body-lab {
      grid-template-columns: 1fr;
    }
    .skirt-body.skirt-body-lab .skirt-sidebar,
    .skirt-body.skirt-body-lab .skirt-kpi-strip {
      display: none;
    }
    @media (max-width: 860px) {
      .skirt-body { grid-template-columns: 1fr; overflow-y: auto; }
    }
    .skirt-sidebar {
      padding: 12px 14px;
      border-right: 1px solid var(--border-subtle, rgba(255,255,255,0.12));
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      background: rgba(255, 255, 255, 0.02);
    }
    [data-theme="light"] .skirt-sidebar {
      background: #f8fafc;
      border-right-color: rgba(15, 23, 42, 0.12);
    }
    .skirt-field { display: flex; flex-direction: column; gap: 4px; }
    .skirt-label-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: 12px;
      color: var(--text-secondary, #cbd5e1);
    }
    [data-theme="light"] .skirt-label-row { color: #334155; }
    .skirt-val { font-family: var(--font-mono, monospace); font-size: 11.5px; font-weight: 600; }
    .skirt-select, .skirt-btn {
      font-size: 12px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(255,255,255,0.16));
      background: var(--bg-input, rgba(255,255,255,0.05));
      color: inherit;
      padding: 6px 8px;
      min-height: 24px;
    }
    .skirt-btn { min-width: 24px; }
    [data-theme="light"] .skirt-select,
    [data-theme="light"] .skirt-btn {
      background: #ffffff;
      border-color: rgba(15, 23, 42, 0.22);
      color: #0f172a;
    }
    .skirt-btn { cursor: pointer; font-weight: 550; }
    .skirt-btn:hover { border-color: #38bdf8; }
    [data-theme="light"] .skirt-btn:hover { border-color: #0369a1; }
    .skirt-btn:focus-visible,
    .skirt-select:focus-visible,
    .skirt-tab:focus-visible,
    .skirt-sidebar input[type="range"]:focus-visible,
    .skirt-code-pre:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    [data-theme="light"] .skirt-btn:focus-visible,
    [data-theme="light"] .skirt-select:focus-visible,
    [data-theme="light"] .skirt-tab:focus-visible,
    [data-theme="light"] .skirt-sidebar input[type="range"]:focus-visible,
    [data-theme="light"] .skirt-code-pre:focus-visible {
      outline-color: #0369a1;
    }
    .skirt-btn-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
    .skirt-main {
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow-y: auto;
      padding: 12px 16px;
      gap: 10px;
    }
    .skirt-kpi-strip {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 980px) {
      .skirt-kpi-strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    }
    .skirt-kpi {
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(255,255,255,0.12));
      background: rgba(255,255,255,0.03);
    }
    [data-theme="light"] .skirt-kpi {
      background: #f8fafc;
      border-color: rgba(15, 23, 42, 0.14);
    }
    .skirt-kpi-label { font-size: 11px; color: var(--text-secondary, #94a3b8); }
    [data-theme="light"] .skirt-kpi-label { color: #475569; }
    .skirt-kpi-val { font-size: 14px; font-weight: 650; font-family: var(--font-mono, monospace); margin-top: 2px; }
    .skirt-tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border-subtle, rgba(255,255,255,0.12)); padding-bottom: 8px; }
    .skirt-tab {
      padding: 6px 12px;
      min-height: 24px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary, #94a3b8);
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
    }
    [data-theme="light"] .skirt-tab { color: #475569; }
    .skirt-tab[aria-selected="true"] {
      background: rgba(56, 189, 248, 0.15);
      border-color: rgba(56, 189, 248, 0.45);
      color: #f8fafc;
    }
    [data-theme="light"] .skirt-tab[aria-selected="true"] {
      background: rgba(3, 105, 161, 0.12);
      border-color: rgba(3, 105, 161, 0.40);
      color: #0369a1;
    }
    .skirt-pane { display: none; flex-direction: column; gap: 10px; flex: 1; min-height: 0; }
    .skirt-pane.active { display: flex; }
    .skirt-map-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 980px) {
      .skirt-map-grid { grid-template-columns: 1fr; }
    }
    .skirt-plot-box {
      border: 1px solid var(--border-subtle, rgba(255,255,255,0.12));
      border-radius: 8px;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      background: rgba(255,255,255,0.02);
    }
    [data-theme="light"] .skirt-plot-box {
      background: #ffffff;
      border-color: rgba(15, 23, 42, 0.14);
    }
    .skirt-plot-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      font-weight: 600;
    }
    .skirt-canvas { width: 100%; height: 230px; display: block; border-radius: 6px; }
    .skirt-sed-grid { display: grid; grid-template-columns: 1.55fr 1fr; gap: 10px; }
    @media (max-width: 980px) {
      .skirt-sed-grid { grid-template-columns: 1fr; }
    }
    .skirt-sed-canvas { width: 100%; height: 300px; display: block; border-radius: 6px; }
    .skirt-hover-bar {
      font-size: 12px;
      font-family: var(--font-mono, monospace);
      color: var(--text-secondary, #cbd5e1);
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(255,255,255,0.10));
    }
    [data-theme="light"] .skirt-hover-bar { color: #334155; border-color: rgba(15, 23, 42, 0.14); }
    .skirt-code-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .skirt-code-pre {
      margin: 0;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(255,255,255,0.12));
      background: rgba(0, 0, 0, 0.32);
      color: #e2e8f0;
      font-family: var(--font-mono, monospace);
      font-size: 11.5px;
      line-height: 1.45;
      overflow: auto;
      max-height: 360px;
      white-space: pre;
    }
    [data-theme="light"] .skirt-code-pre {
      background: #f8fafc;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.16);
    }
    @media (prefers-reduced-motion: reduce) {
      .skirt-btn,
      .skirt-tab {
        transition: none;
        animation: none;
      }
    }
  `;
  document.head.appendChild(style);
}

export class SkirtToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private openFlag = false;
  private activeTab: SkirtTabId = 'maps';
  private exportSubTab: SkirtExportSubTab = 'ski';
  private labView: LabView | null = null;

  private preset = 'mw_spiral';
  private inclinationDeg = 60.0;
  private log10Mstar = 10.6;
  private log10Mdust: number | null = null;
  private sfr = 2.5;
  private dustToMetal = 0.30;
  private scaleRadiusKpc = 3.2;
  private dustScaleHeightKpc = 0.22;
  private stellarScaleHeightKpc = 0.55;
  private dustMix = 'themis';
  private dustBeta = 1.80;
  private redshift = 0.01;
  private almaBandUm = 870.0;
  private numPhotons = 1_000_000;

  private data: SkirtToolkitResponse | null = null;
  private upstreamExecuted = false;
  private upstreamVersion: string | null = null;
  private upstreamRunNote: string | null = null;
  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private fetchTimer: number | null = null;
  private unsubscribeStore: (() => void) | null = null;

  private kpiStripEl!: HTMLElement;
  private hoverReadoutEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private provenancePillEl!: HTMLElement;
  private engineStatusEl!: HTMLElement;
  private realBridge: RealDataBridgeBarHandle | null = null;
  private codePreEl!: HTMLElement;
  private optCanvas!: HTMLCanvasElement;
  private almaCanvas!: HTMLCanvasElement;
  private tauCanvas!: HTMLCanvasElement;
  private sedCanvas!: HTMLCanvasElement;
  private incCanvas!: HTMLCanvasElement;

  constructor(private opts: SkirtToolkitModalOptions = {}) {
    ensureSkirtStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop skirt-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubscribeStore = store.subscribe((_state, changed) => {
      if (this.openFlag && this.activeTab !== 'lab' && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawAll();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: SkirtTabId): void {
    if (tab) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    const dialog = this.el.querySelector<HTMLElement>('[role="dialog"], .skirt-card') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');
    this.syncTabs();
    if (!this.data) {
      void this.runModel();
    } else {
      requestAnimationFrame(() => this.redrawAll());
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    if (!this.openFlag) return;
    this.openFlag = false;
    this.reqSeq += 1;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.realBridge?.destroy();
    this.realBridge = null;
    this.reqSeq += 1;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
  }

  destroy(): void {
    this.close({ silent: true });
    this.dispose();
    this.el.remove();
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#skirt-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('skirt', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => {
          this.activeTab = 'maps';
          this.syncTabs();
          requestAnimationFrame(() => this.redrawAll());
        },
      });
      void this.labView.load();
    }
    if (this.labView.el.parentElement !== host) {
      host.replaceChildren(this.labView.el);
    }
  }

  private disposeLabView(): void {
    this.labView?.destroy();
    this.labView = null;
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="skirt-card" role="dialog" aria-modal="true" aria-label="SKIRT and RADMC-3D 3D Dust Radiative Transfer" tabindex="-1">
        <header class="skirt-header">
          <div class="skirt-title-row">
            <h2 class="skirt-title">SKIRT / RADMC-3D 3D Dust Radiative Transfer</h2>
            <span class="skirt-badge" data-role="provenance-pill" aria-live="polite" data-tooltip="Built-in analytical 3D dust RT preview; switches to Real Upstream when local RADMC-3D runs">Analytical Preview</span>
            <span class="skirt-val" data-role="status">Ready</span>
          </div>
          <div class="skirt-header-actions">
            <button type="button" class="skirt-btn" data-cursor="pointer" data-action="download-ski">Export .ski</button>
            <button type="button" class="skirt-btn" data-cursor="pointer" data-action="download-radmc3d">Export radmc3d.inp</button>
            <button type="button" class="icon-btn" data-cursor="pointer" data-action="close" aria-label="Close SKIRT RADMC-3D studio">${iconSvg('close', 16)}</button>
          </div>
        </header>
        <div class="skirt-body">
          <aside class="skirt-sidebar">
            <div class="skirt-field">
              <div class="skirt-label-row"><label for="skirt-preset">Galaxy Preset</label></div>
              <select id="skirt-preset" class="skirt-select" data-cursor="pointer" data-input="preset">
                <option value="mw_spiral">Milky Way Spiral (60°)</option>
                <option value="edge_on_dust_lane">NGC 891 Edge-On Dust Lane (89°)</option>
                <option value="starburst_ulirg">Arp 220 Starburst ULIRG</option>
                <option value="high_z_submm">z = 2.5 Dusty Sub-mm Galaxy</option>
                <option value="compact_quiescent">Face-On Early Spiral (15°)</option>
                <option value="custom" disabled hidden>Custom</option>
              </select>
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row">
                <label for="skirt-inc">Inclination i</label>
                <span class="skirt-val" data-readout="inclination_deg">60°</span>
              </div>
              <input id="skirt-inc" type="range" min="0" max="90" step="1" value="60" data-cursor="pointer" data-input="inclination_deg" />
              <div class="skirt-btn-row">
                <button type="button" class="skirt-btn" data-cursor="pointer" data-inc="0">0° Face</button>
                <button type="button" class="skirt-btn" data-cursor="pointer" data-inc="60">60° Disk</button>
                <button type="button" class="skirt-btn" data-cursor="pointer" data-inc="89">89° Edge</button>
              </div>
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row"><label for="skirt-mix">Dust Grain Mix</label></div>
              <select id="skirt-mix" class="skirt-select" data-cursor="pointer" data-input="dust_mix">
                <option value="themis">THEMIS (Jones+17)</option>
                <option value="zubko">Zubko+04 BARE-GR-S</option>
                <option value="draine_li">Draine &amp; Li (2007) MW</option>
              </select>
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row">
                <label for="skirt-mstar">log₁₀(M<sub>★</sub> / M<sub>⊙</sub>)</label>
                <span class="skirt-val" data-readout="log10_mstar">10.60</span>
              </div>
              <input id="skirt-mstar" type="range" min="8.5" max="11.8" step="0.05" value="10.6" data-cursor="pointer" data-input="log10_mstar" />
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row">
                <label for="skirt-sfr">SFR (M<sub>⊙</sub> yr<sup>−1</sup>)</label>
                <span class="skirt-val" data-readout="sfr">2.5</span>
              </div>
              <input id="skirt-sfr" type="range" min="0.1" max="500" step="0.1" value="2.5" data-cursor="pointer" data-input="sfr" />
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row">
                <label for="skirt-dtm">Dust-to-Metal Ratio</label>
                <span class="skirt-val" data-readout="dtm">0.30</span>
              </div>
              <input id="skirt-dtm" type="range" min="0.08" max="0.60" step="0.02" value="0.30" data-cursor="pointer" data-input="dtm" />
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row">
                <label for="skirt-rd">Disk Scale Radius R<sub>d</sub> (kpc)</label>
                <span class="skirt-val" data-readout="scale_radius_kpc">3.2</span>
              </div>
              <input id="skirt-rd" type="range" min="0.8" max="8.0" step="0.1" value="3.2" data-cursor="pointer" data-input="scale_radius_kpc" />
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row">
                <label for="skirt-zd">Dust Scale Height z<sub>d</sub> (kpc)</label>
                <span class="skirt-val" data-readout="dust_scale_height_kpc">0.22</span>
              </div>
              <input id="skirt-zd" type="range" min="0.08" max="1.0" step="0.02" value="0.22" data-cursor="pointer" data-input="dust_scale_height_kpc" />
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row">
                <label for="skirt-zstar">Stellar Scale Height z<sub>★</sub> (kpc)</label>
                <span class="skirt-val" data-readout="stellar_scale_height_kpc">0.55</span>
              </div>
              <input id="skirt-zstar" type="range" min="0.10" max="4.0" step="0.05" value="0.55" data-cursor="pointer" data-input="stellar_scale_height_kpc" />
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row">
                <label for="skirt-beta">FIR Emissivity β</label>
                <span class="skirt-val" data-readout="dust_beta">1.80</span>
              </div>
              <input id="skirt-beta" type="range" min="1.2" max="2.3" step="0.05" value="1.80" data-cursor="pointer" data-input="dust_beta" />
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row">
                <label for="skirt-redshift">Redshift z</label>
                <span class="skirt-val" data-readout="redshift">0.01</span>
              </div>
              <input id="skirt-redshift" type="range" min="0" max="6" step="0.01" value="0.01" data-cursor="pointer" data-input="redshift" />
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row"><label for="skirt-alma">ALMA Sub-mm Band</label></div>
              <select id="skirt-alma" class="skirt-select" data-cursor="pointer" data-input="alma_band_um">
                <option value="870">870 μm (ALMA Band 7)</option>
                <option value="1300">1300 μm (ALMA Band 6)</option>
                <option value="450">450 μm (ALMA Band 9)</option>
              </select>
            </div>
            <div class="skirt-field">
              <div class="skirt-label-row"><label for="skirt-nphot">MC Photon Packets</label></div>
              <select id="skirt-nphot" class="skirt-select" data-cursor="pointer" data-input="num_photons">
                <option value="200000">2 × 10⁵ (Fast)</option>
                <option value="1000000" selected>1 × 10⁶ (Standard)</option>
                <option value="5000000">5 × 10⁶ (Publication)</option>
              </select>
            </div>
          </aside>
          <section class="skirt-main">
            <div class="skirt-kpi-strip" data-role="kpi-strip"></div>
            <div class="skirt-tabs" role="tablist" aria-label="SKIRT Studio Views">
              <button type="button" id="skirt-tab-maps" class="skirt-tab" role="tab" tabindex="0" data-cursor="pointer" data-tab="maps" aria-controls="skirt-panel-maps" aria-selected="true">2D Mock Maps</button>
              <button type="button" id="skirt-tab-sed" class="skirt-tab" role="tab" tabindex="-1" data-cursor="pointer" data-tab="sed" aria-controls="skirt-panel-sed" aria-selected="false">UV-to-mm SED &amp; Inclination</button>
              <button type="button" id="skirt-tab-export" class="skirt-tab" role="tab" tabindex="-1" data-cursor="pointer" data-tab="export" aria-controls="skirt-panel-export" aria-selected="false">SKIRT .ski &amp; RADMC-3D Export</button>
              <button type="button" id="skirt-tab-lab" class="skirt-tab" role="tab" tabindex="-1" data-cursor="pointer" data-tab="lab" aria-controls="skirt-panel-lab" aria-selected="false" data-tooltip="Runs SKIRT 9 or RADMC-3D on your dust geometry or SED">Your data</button>
            </div>
            <div id="skirt-panel-maps" class="skirt-pane active" data-pane="maps" role="tabpanel" aria-labelledby="skirt-tab-maps">
              <div class="skirt-map-grid">
                <div class="skirt-plot-box">
                  <div class="skirt-plot-head">
                    <span>Optical Continuum (0.55 μm)</span>
                    <span class="skirt-val" data-role="opt-peak">--</span>
                  </div>
                  <canvas role="img" class="skirt-canvas" data-cursor="crosshair" data-canvas="optical" aria-label="Skirt optical plot"></canvas>
                </div>
                <div class="skirt-plot-box">
                  <div class="skirt-plot-head">
                    <span data-role="alma-title">ALMA Sub-mm Dust (870 μm)</span>
                    <span class="skirt-val" data-role="alma-peak">--</span>
                  </div>
                  <canvas role="img" class="skirt-canvas" data-cursor="crosshair" data-canvas="alma" aria-label="Skirt alma plot"></canvas>
                </div>
                <div class="skirt-plot-box">
                  <div class="skirt-plot-head">
                    <span>Optical Depth τ<sub>V</sub>(x, y)</span>
                    <span class="skirt-val" data-role="tau-peak">--</span>
                  </div>
                  <canvas role="img" class="skirt-canvas" data-cursor="crosshair" data-canvas="tau" aria-label="Skirt tau plot"></canvas>
                </div>
              </div>
              <div class="skirt-hover-bar" data-role="hover-readout">Hover any 2D map to inspect spatial coordinates, surface brightness, and optical depth τ<sub>V</sub>.</div>
            </div>
            <div id="skirt-panel-sed" class="skirt-pane" data-pane="sed" role="tabpanel" aria-labelledby="skirt-tab-sed">
              <div class="skirt-sed-grid">
                <div class="skirt-plot-box">
                  <div class="skirt-plot-head">
                    <span>Emergent SED (0.1 to 1000 μm)</span>
                    <span class="skirt-val">λL<sub>λ</sub> (L<sub>⊙</sub>)</span>
                  </div>
                  <canvas role="img" class="skirt-sed-canvas" data-cursor="crosshair" data-canvas="sed" aria-label="Skirt SED plot"></canvas>
                </div>
                <div class="skirt-plot-box">
                  <div class="skirt-plot-head">
                    <span>Inclination Attenuation A<sub>V</sub>(i)</span>
                    <span class="skirt-val">mag vs deg</span>
                  </div>
                  <canvas role="img" class="skirt-sed-canvas" data-cursor="crosshair" data-canvas="inc" aria-label="Skirt inc plot"></canvas>
                </div>
              </div>
            </div>
            <div id="skirt-panel-export" class="skirt-pane" data-pane="export" role="tabpanel" aria-labelledby="skirt-tab-export">
              <div class="skirt-hover-bar" data-role="engine-status">Analytical Preview active, Checking local SKIRT 9 / RADMC-3D binaries...</div>
              <div class="skirt-code-bar">
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="skirt-btn" data-cursor="pointer" data-export-tab="ski" aria-pressed="true">halosight.ski (XML)</button>
                  <button type="button" class="skirt-btn" data-cursor="pointer" data-export-tab="radmc3d_inp" aria-pressed="false">radmc3d.inp</button>
                  <button type="button" class="skirt-btn" data-cursor="pointer" data-export-tab="run_py" aria-pressed="false">run_radmc3d.py</button>
                  <button type="button" class="skirt-btn" data-cursor="pointer" data-export-tab="bibtex" aria-pressed="false">BibTeX</button>
                </div>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="skirt-btn" data-cursor="pointer" data-action="run-upstream-radmc3d">Run Upstream RADMC-3D</button>
                  <button type="button" class="skirt-btn" data-cursor="pointer" data-action="copy-code">Copy</button>
                  <button type="button" class="skirt-btn" data-cursor="pointer" data-action="download-code">Download</button>
                </div>
              </div>
              <pre class="skirt-code-pre" data-role="code-pre" tabindex="0" aria-label="Exported radiative transfer input deck preview"></pre>
            </div>
            <div id="skirt-panel-lab" class="skirt-pane" data-pane="lab" role="tabpanel" aria-labelledby="skirt-tab-lab"></div>
          </section>
        </div>
      </div>
    `;

    this.kpiStripEl = this.el.querySelector('[data-role="kpi-strip"]') as HTMLElement;
    this.hoverReadoutEl = this.el.querySelector('[data-role="hover-readout"]') as HTMLElement;
    this.statusEl = this.el.querySelector('[data-role="status"]') as HTMLElement;
    this.provenancePillEl = this.el.querySelector('[data-role="provenance-pill"]') as HTMLElement;
    this.engineStatusEl = this.el.querySelector('[data-role="engine-status"]') as HTMLElement;
    this.codePreEl = this.el.querySelector('[data-role="code-pre"]') as HTMLElement;
    this.optCanvas = this.el.querySelector('[data-canvas="optical"]') as HTMLCanvasElement;
    this.almaCanvas = this.el.querySelector('[data-canvas="alma"]') as HTMLCanvasElement;
    this.tauCanvas = this.el.querySelector('[data-canvas="tau"]') as HTMLCanvasElement;
    this.sedCanvas = this.el.querySelector('[data-canvas="sed"]') as HTMLCanvasElement;
    this.incCanvas = this.el.querySelector('[data-canvas="inc"]') as HTMLCanvasElement;

    const card = this.el.querySelector<HTMLElement>('.skirt-card');
    const bodyEl = this.el.querySelector<HTMLElement>('.skirt-body');
    if (card && bodyEl) {
      this.realBridge?.destroy();
      this.realBridge = createRealDataBridgeBar({
        toolkit: 'skirt',
        toolkitName: 'SKIRT / RADMC-3D 3D Dust Radiative Transfer',
        upstreamLabel: 'SKIRT 9 / RADMC-3D',
        envGroup: null,
        externalInstallHint: 'External binaries: conda install -c conda-forge skirt radmc3d',
        onUploadInspected: (res: ToolkitUploadInspectResult) => {
          const dp = res.detected_params;
          let changed = false;
          if (typeof dp.inclination_deg === 'number' && Number.isFinite(dp.inclination_deg)) {
            this.inclinationDeg = Math.max(0, Math.min(90, dp.inclination_deg));
            changed = true;
          }
          if (typeof dp.redshift === 'number' && Number.isFinite(dp.redshift)) {
            this.redshift = Math.max(0, Math.min(6, dp.redshift));
            changed = true;
          }
          if (typeof dp.n_photons === 'number' && Number.isFinite(dp.n_photons)) {
            this.numPhotons = Math.max(10_000, Math.min(100_000_000, Math.round(dp.n_photons)));
            const sel = this.el.querySelector<HTMLSelectElement>('[data-input="num_photons"]');
            if (sel) {
              const valStr = String(this.numPhotons);
              if (!Array.from(sel.options).some((o) => o.value === valStr)) {
                const opt = document.createElement('option');
                opt.value = valStr;
                opt.textContent = `${this.numPhotons.toLocaleString()} (Uploaded)`;
                sel.appendChild(opt);
              }
              sel.value = valStr;
            }
            changed = true;
          }
          if (typeof dp.scale_radius_kpc === 'number' && Number.isFinite(dp.scale_radius_kpc)) {
            this.scaleRadiusKpc = Math.max(0.5, Math.min(15.0, dp.scale_radius_kpc));
            changed = true;
          }
          if (typeof dp.dust_scale_height_kpc === 'number' && Number.isFinite(dp.dust_scale_height_kpc)) {
            this.dustScaleHeightKpc = Math.max(0.05, Math.min(2.5, dp.dust_scale_height_kpc));
            changed = true;
          }
          if (typeof dp.stellar_scale_height_kpc === 'number' && Number.isFinite(dp.stellar_scale_height_kpc)) {
            this.stellarScaleHeightKpc = Math.max(0.10, Math.min(4.0, dp.stellar_scale_height_kpc));
            changed = true;
          }
          if (typeof dp.log10_mdust_msun === 'number' && Number.isFinite(dp.log10_mdust_msun)) {
            this.log10Mdust = Math.max(5.0, Math.min(10.5, dp.log10_mdust_msun));
            changed = true;
          }
          if (typeof dp.dust_mix === 'string' && ['themis', 'zubko', 'draine_li'].includes(dp.dust_mix)) {
            this.dustMix = dp.dust_mix;
            changed = true;
          }
          if (changed) {
            this.setCustomPreset();
            this.syncControlsFromState();
            this.syncReadouts();
            this.scheduleRun();
          }
          if (this.data) this.renderCodePreview();
        },
        onUploadCleared: () => {
          if (this.data) this.renderCodePreview();
        },
        onEnvReady: () => {
          if (this.openFlag) void this.runModel();
        },
        onExportHandoff: () => {
          if (!this.data) return null;
          return {
            toolkit: 'skirt',
            toolkitName: 'SKIRT / RADMC-3D 3D Dust Radiative Transfer',
            provenance: this.realBridge!.getProvenance(),
            envGroup: null,
            params: {
              preset: this.preset,
              inclination_deg: this.inclinationDeg,
              log10_mstar_msun: this.log10Mstar,
              log10_mdust_msun: this.log10Mdust,
              sfr_msun_yr: this.sfr,
              dust_to_metal_ratio: this.dustToMetal,
              scale_radius_kpc: this.scaleRadiusKpc,
              dust_scale_height_kpc: this.dustScaleHeightKpc,
              stellar_scale_height_kpc: this.stellarScaleHeightKpc,
              dust_mix: this.dustMix,
              dust_beta: this.dustBeta,
              redshift: this.redshift,
              alma_band_um: this.almaBandUm,
            },
            upload: this.realBridge!.getUpload(),
            scriptFilename: 'run_radmc3d.py',
            scriptContent: augmentScriptWithUpload(
              this.data.run_radmc3d_py,
              this.realBridge!.getUpload(),
              'python',
            ),
            bibtex: this.data.bibtex,
          };
        },
        onNotify: (title, subtitle) => this.opts.onNotify?.(title, subtitle),
      });
      card.insertBefore(this.realBridge.element, bodyEl);
    }
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    this.kpiStripEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
      label: 'Loading SKIRT and RADMC-3D radiative transfer KPIs',
      cards: [
        { titleWidth: 42, lineWidths: [78, 60], compact: true },
        { titleWidth: 38, lineWidths: [72, 54], compact: true },
      ],
    })}</div>`;
    this.codePreEl.innerHTML = renderSkeletonLines({
      label: 'Loading SKIRT .ski and RADMC-3D export preview',
      widths: [58, 86, 74, 66],
      includeTitle: true,
      compact: true,
    });
  }

  private clearColdSkeletons(): void {
    this.kpiStripEl.innerHTML = '';
    this.codePreEl.textContent = 'SKIRT / RADMC-3D preview unavailable.';
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el) {
        this.close();
        return;
      }
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-action], [data-tab], [data-inc], [data-export-tab]',
      );
      if (!target) return;

      const action = target.dataset.action;
      if (action === 'close') {
        this.close();
      } else if (action === 'download-ski' && this.data) {
        downloadTextFile(this.data.skirt_ski_xml, 'halosight.ski', 'application/xml;charset=utf-8');
        this.opts.onNotify?.('Exported halosight.ski', 'SKIRT 9 XML parameter file');
      } else if (action === 'download-radmc3d' && this.data) {
        downloadTextFile(this.data.radmc3d_inp, 'radmc3d.inp');
        this.opts.onNotify?.('Exported radmc3d.inp', 'RADMC-3D parameter file');
      } else if (action === 'copy-code' && this.data) {
        const text = this.activeExportText();
        const filename = this.activeExportFilename();
        void copyTextToClipboard(text).then((ok) => {
          this.opts.onNotify?.(
            ok ? 'Copied to clipboard' : 'Copy unavailable',
            ok ? filename : 'Clipboard access denied',
          );
        });
      } else if (action === 'download-code' && this.data) {
        downloadTextFile(this.activeExportText(), this.activeExportFilename());
        this.opts.onNotify?.(`Downloaded ${this.activeExportFilename()}`);
      } else if (action === 'run-upstream-radmc3d' && this.data) {
        void this.runUpstreamRadmc3d();
      }

      if (target.dataset.tab) {
        this.activeTab = target.dataset.tab as SkirtTabId;
        this.syncTabs();
        requestAnimationFrame(() => this.redrawAll());
      }
      if (target.dataset.inc !== undefined) {
        this.inclinationDeg = Number(target.dataset.inc);
        const slider = this.el.querySelector<HTMLInputElement>('[data-input="inclination_deg"]');
        if (slider) slider.value = String(this.inclinationDeg);
        this.setCustomPreset();
        this.syncReadouts();
        this.scheduleRun();
      }
      if (target.dataset.exportTab) {
        this.exportSubTab = target.dataset.exportTab as SkirtExportSubTab;
        this.renderCodePreview();
      }
    });

    const onControlEvent = (ev: Event): void => {
      const el = ev.target as HTMLInputElement | HTMLSelectElement | null;
      const key = el?.dataset.input;
      if (!el || !key) return;
      const isSelect = el.tagName === 'SELECT';
      if (isSelect && ev.type !== 'change') return;
      if (!isSelect && ev.type !== 'input') return;

      if (key === 'preset') {
        this.applyPreset(el.value);
        return;
      }
      if (key === 'inclination_deg') this.inclinationDeg = Number(el.value);
      else if (key === 'dust_mix') this.dustMix = el.value;
      else if (key === 'log10_mstar') {
        this.log10Mstar = Number(el.value);
        this.log10Mdust = null;
      } else if (key === 'sfr') {
        this.sfr = Number(el.value);
        this.log10Mdust = null;
      } else if (key === 'dtm') {
        this.dustToMetal = Number(el.value);
        this.log10Mdust = null;
      } else if (key === 'scale_radius_kpc') this.scaleRadiusKpc = Number(el.value);
      else if (key === 'dust_scale_height_kpc') this.dustScaleHeightKpc = Number(el.value);
      else if (key === 'stellar_scale_height_kpc') this.stellarScaleHeightKpc = Number(el.value);
      else if (key === 'dust_beta') this.dustBeta = Number(el.value);
      else if (key === 'redshift') this.redshift = Math.max(0, Math.min(6, Number(el.value)));
      else if (key === 'alma_band_um') this.almaBandUm = Number(el.value);
      else if (key === 'num_photons') this.numPhotons = Number(el.value);

      this.setCustomPreset();
      this.syncReadouts();
      this.scheduleRun();
    };
    this.el.addEventListener('input', onControlEvent);
    this.el.addEventListener('change', onControlEvent);

    for (const canvas of [this.optCanvas, this.almaCanvas, this.tauCanvas]) {
      canvas.addEventListener('mousemove', (ev) => this.handleMapHover(canvas, ev));
    }
  }

  private setCustomPreset(): void {
    this.preset = 'custom';
    const select = this.el.querySelector<HTMLSelectElement>('[data-input="preset"]');
    if (select) select.value = 'custom';
  }

  private applyPreset(presetId: string): void {
    if (presetId === 'custom') return;
    this.preset = presetId;
    const found = this.data?.presets.find((p) => p.id === presetId);
    if (found) {
      this.inclinationDeg = found.inclination_deg;
      this.log10Mstar = found.log10_mstar_msun;
      this.log10Mdust = found.log10_mdust_msun;
      this.sfr = found.sfr_msun_yr;
      this.dustToMetal = found.dust_to_metal_ratio;
      this.scaleRadiusKpc = found.scale_radius_kpc;
      this.dustScaleHeightKpc = found.dust_scale_height_kpc;
      this.stellarScaleHeightKpc = found.stellar_scale_height_kpc;
      this.dustMix = found.dust_mix;
      this.dustBeta = found.dust_beta;
      this.redshift = found.redshift;
      this.almaBandUm = found.alma_band_um;
      this.syncControlsFromState();
    }
    this.syncReadouts();
    void this.runModel();
  }

  private syncControlsFromState(): void {
    const setVal = (key: string, val: string | number): void => {
      const el = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-input="${key}"]`);
      if (el) el.value = String(val);
    };
    setVal('preset', this.preset);
    setVal('inclination_deg', this.inclinationDeg);
    setVal('dust_mix', this.dustMix);
    setVal('log10_mstar', this.log10Mstar);
    setVal('sfr', this.sfr);
    setVal('dtm', this.dustToMetal);
    setVal('scale_radius_kpc', this.scaleRadiusKpc);
    setVal('dust_scale_height_kpc', this.dustScaleHeightKpc);
    setVal('stellar_scale_height_kpc', this.stellarScaleHeightKpc);
    setVal('dust_beta', this.dustBeta);
    setVal('redshift', this.redshift);
    setVal('alma_band_um', this.almaBandUm);
    setVal('num_photons', this.numPhotons);
  }

  private syncReadouts(): void {
    const setText = (key: string, text: string): void => {
      const el = this.el.querySelector<HTMLElement>(`[data-readout="${key}"]`);
      if (el) el.textContent = text;
    };
    setText('inclination_deg', `${Math.round(this.inclinationDeg)}°`);
    setText('log10_mstar', this.log10Mstar.toFixed(2));
    setText('sfr', this.sfr.toFixed(1));
    setText('dtm', this.dustToMetal.toFixed(2));
    setText('scale_radius_kpc', this.scaleRadiusKpc.toFixed(1));
    setText('dust_scale_height_kpc', this.dustScaleHeightKpc.toFixed(2));
    setText('stellar_scale_height_kpc', this.stellarScaleHeightKpc.toFixed(2));
    setText('dust_beta', this.dustBeta.toFixed(2));
    setText('redshift', this.redshift.toFixed(2));
  }

  private syncTabs(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    const isLab = this.activeTab === 'lab';
    this.el.querySelector('.skirt-body')?.classList.toggle('skirt-body-lab', isLab);
    if (this.provenancePillEl) this.provenancePillEl.hidden = isLab;
    if (this.realBridge?.element) this.realBridge.element.hidden = isLab;
    this.el.querySelectorAll<HTMLElement>('[data-pane]').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.pane === this.activeTab);
    });
    if (isLab) {
      this.ensureLabViewMounted();
    }
  }

  private scheduleRun(): void {
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.runModel();
    }, 110);
  }

  private async runModel(): Promise<void> {
    if (!this.openFlag) return;
    const seq = ++this.reqSeq;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.statusEl.textContent = 'Running...';
    if (!this.data) {
      this.renderColdSkeletons();
    }
    try {
      const payload: Record<string, unknown> = {
        preset: this.preset,
        inclination_deg: this.inclinationDeg,
        log10_mstar_msun: this.log10Mstar,
        sfr_msun_yr: this.sfr,
        dust_to_metal_ratio: this.dustToMetal,
        scale_radius_kpc: this.scaleRadiusKpc,
        dust_scale_height_kpc: this.dustScaleHeightKpc,
        stellar_scale_height_kpc: this.stellarScaleHeightKpc,
        dust_mix: this.dustMix,
        dust_beta: this.dustBeta,
        redshift: this.redshift,
        alma_band_um: this.almaBandUm,
        map_size: 48,
        num_photons: this.numPhotons,
      };
      if (this.log10Mdust !== null) {
        payload.log10_mdust_msun = this.log10Mdust;
      }
      const resp = await fetch(`${API_BASE}/api/toolkits/skirt/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(payload),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as SkirtToolkitResponse;
      if (seq !== this.reqSeq || !this.openFlag || ctrl.signal.aborted) return;
      this.data = json;
      this.upstreamExecuted = false;
      this.upstreamVersion = null;
      this.upstreamRunNote = null;
      this.statusEl.textContent = json.dust_mix_label;
      this.renderKpis();
      this.renderCodePreview();
      requestAnimationFrame(() => {
        if (this.openFlag && seq === this.reqSeq) this.redrawAll();
      });
    } catch (err) {
      if (
        seq !== this.reqSeq ||
        !this.openFlag ||
        ctrl.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      this.statusEl.textContent = 'Error';
      if (!this.data) {
        this.clearColdSkeletons();
      }
      this.opts.onNotify?.('SKIRT preview failed', err instanceof Error ? err.message : String(err));
    } finally {
      if (this.abortCtrl === ctrl) {
        this.abortCtrl = null;
      }
    }
  }

  private renderKpis(): void {
    if (!this.data) return;
    const d = this.data;
    this.kpiStripEl.innerHTML = `
      <div class="skirt-kpi">
        <div class="skirt-kpi-label">τ<sub>V</sub>(i)</div>
        <div class="skirt-kpi-val">${escapeHtml(fmtNum(d.tau_v_inclined, 2))}</div>
      </div>
      <div class="skirt-kpi">
        <div class="skirt-kpi-label">A<sub>V</sub>(i) (0°→90°)</div>
        <div class="skirt-kpi-val">${escapeHtml(fmtNum(d.a_v_mag, 2))} mag</div>
      </div>
      <div class="skirt-kpi">
        <div class="skirt-kpi-label">T<sub>dust</sub></div>
        <div class="skirt-kpi-val">${escapeHtml(fmtNum(d.t_dust_k, 1))} K</div>
      </div>
      <div class="skirt-kpi">
        <div class="skirt-kpi-label">Absorbed f<sub>abs</sub></div>
        <div class="skirt-kpi-val">${escapeHtml(fmtNum(d.f_absorbed * 100, 1))}%</div>
      </div>
      <div class="skirt-kpi">
        <div class="skirt-kpi-label">F<sub>ALMA</sub> (${Math.round(d.alma_band_um)} μm)</div>
        <div class="skirt-kpi-val">${escapeHtml(fmtNum(d.alma_flux_mjy, 2))} mJy</div>
      </div>
      <div class="skirt-kpi">
        <div class="skirt-kpi-label">L<sub>IR</sub> / L<sub>abs</sub></div>
        <div class="skirt-kpi-val">${escapeHtml(fmtNum(d.energy_balance_ratio, 3))}</div>
      </div>
    `;
    const optPeak = this.el.querySelector<HTMLElement>('[data-role="opt-peak"]');
    const almaPeak = this.el.querySelector<HTMLElement>('[data-role="alma-peak"]');
    const tauPeak = this.el.querySelector<HTMLElement>('[data-role="tau-peak"]');
    const almaTitle = this.el.querySelector<HTMLElement>('[data-role="alma-title"]');
    if (optPeak) optPeak.textContent = `${fmtNum(d.optical_map_peak_mjy_sr, 2)} MJy/sr`;
    if (almaPeak) almaPeak.textContent = `${fmtNum(d.alma_map_peak_mjy_sr, 2)} MJy/sr`;
    if (tauPeak) tauPeak.textContent = `max ${fmtNum(d.tau_v_map_peak, 2)}`;
    if (almaTitle) almaTitle.textContent = `ALMA Sub-mm Dust (${Math.round(d.alma_band_um)} μm)`;
  }

  private activeExportText(): string {
    if (!this.data) return '';
    if (this.exportSubTab === 'ski') return this.data.skirt_ski_xml;
    if (this.exportSubTab === 'radmc3d_inp') return this.data.radmc3d_inp;
    if (this.exportSubTab === 'run_py') {
      return augmentScriptWithUpload(
        this.data.run_radmc3d_py,
        this.realBridge?.getUpload() ?? null,
        'python',
      );
    }
    return this.data.bibtex;
  }

  private activeExportFilename(): string {
    if (this.exportSubTab === 'ski') return 'halosight.ski';
    if (this.exportSubTab === 'radmc3d_inp') return 'radmc3d.inp';
    if (this.exportSubTab === 'run_py') return 'run_radmc3d.py';
    return 'skirt_radmc3d.bib';
  }

  private async runUpstreamRadmc3d(): Promise<void> {
    if (!this.openFlag || !this.data) return;
    this.statusEl.textContent = 'Running RADMC-3D...';
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-rt/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: 'radmc3d',
          prefer_upstream: true,
          deck_text: this.data.radmc3d_inp,
          params: {
            engine: 'radmc3d',
            inclination_deg: this.inclinationDeg,
            redshift: this.redshift,
          },
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as {
        engine_mode?: string;
        engine_label?: string;
        summary?: string;
      };
      if (!this.openFlag) return;
      if (json.engine_mode === 'upstream') {
        this.upstreamExecuted = true;
        this.upstreamVersion = json.engine_label ?? 'radmc3d';
        this.upstreamRunNote = json.summary ?? 'Executed upstream RADMC-3D MCRT';
        this.statusEl.textContent = `Upstream: ${this.upstreamVersion}`;
        this.opts.onNotify?.('RADMC-3D upstream run complete', this.upstreamRunNote);
      } else {
        this.upstreamExecuted = false;
        this.upstreamVersion = null;
        this.upstreamRunNote =
          json.summary ?? 'radmc3d / radmc3dPy unavailable; Analytical Preview active';
        this.statusEl.textContent = this.data.dust_mix_label;
        this.opts.onNotify?.('RADMC-3D not installed locally', this.upstreamRunNote);
      }
      this.renderCodePreview();
    } catch (err) {
      if (!this.openFlag) return;
      this.statusEl.textContent = this.data.dust_mix_label;
      this.opts.onNotify?.(
        'RADMC-3D upstream run failed',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private renderCodePreview(): void {
    this.codePreEl.textContent = this.activeExportText();
    this.el.querySelectorAll<HTMLButtonElement>('[data-export-tab]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.exportTab === this.exportSubTab));
    });
    const eng = this.data?.engine_status;
    if (eng) {
      const anyCli = eng.skirt_cli_detected || eng.radmc3d_cli_detected;
      const prov = resolveHonestEngineProvenance({
        upstreamLabel: this.upstreamExecuted ? 'RADMC-3D' : 'SKIRT 9 / RADMC-3D',
        upstreamExecuted: this.upstreamExecuted,
        upstreamDetected: anyCli,
        upstreamVersion: this.upstreamVersion,
        envGroup: null,
      });
      const skirtTag = eng.skirt_cli_detected
        ? 'SKIRT 9 CLI detected (export halosight.ski)'
        : 'SKIRT 9 export ready (skirt halosight.ski)';
      const radmcTag = eng.radmc3d_cli_detected
        ? 'RADMC-3D CLI detected (upstream executable)'
        : 'RADMC-3D export ready (python3 run_radmc3d.py)';
      const noteSuffix = this.upstreamRunNote ? `, ${this.upstreamRunNote}` : '';
      this.engineStatusEl.textContent =
        `${prov.modeLabel}, ${skirtTag}, ${radmcTag}${noteSuffix}`;
      if (this.provenancePillEl) {
        this.provenancePillEl.textContent = this.upstreamExecuted
          ? `Real Upstream (${this.upstreamVersion ?? 'RADMC-3D'})`
          : 'Analytical Preview';
        this.provenancePillEl.dataset.tooltip = prov.tooltip;
      }
      this.realBridge?.setProvenance({
        upstreamExecuted: this.upstreamExecuted,
        upstreamDetected: anyCli,
        upstreamVersion: this.upstreamVersion,
      });
    } else if (this.provenancePillEl) {
      this.provenancePillEl.textContent = this.upstreamExecuted
        ? `Real Upstream (${this.upstreamVersion ?? 'RADMC-3D'})`
        : 'Analytical Preview';
    }
  }

  private redrawAll(): void {
    if (!this.data || !this.openFlag || this.activeTab === 'lab') return;
    if (this.activeTab === 'maps') {
      this.draw2dMap(this.optCanvas, this.data.optical_map, this.data.map_size, OPTICAL_STOPS, true);
      this.draw2dMap(this.almaCanvas, this.data.alma_map, this.data.map_size, ALMA_STOPS, true);
      this.draw2dMap(this.tauCanvas, this.data.tau_v_map, this.data.map_size, TAU_STOPS, false);
    } else if (this.activeTab === 'sed') {
      this.drawSedPlot();
      this.drawInclinationPlot();
    }
  }

  private draw2dMap(
    canvas: HTMLCanvasElement,
    grid: number[],
    n: number,
    stops: readonly RgbStop[],
    asinhStretch: boolean,
  ): void {
    const setup = setupHiDpiCanvas(canvas);
    if (!setup || n <= 0 || grid.length !== n * n) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, h);

    let vmax = 0;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] > vmax) vmax = grid[i];
    }
    if (vmax <= 0) vmax = 1;

    const pad = 10;
    const side = Math.min(w - 2 * pad, h - 2 * pad);
    const ox = Math.floor((w - side) / 2);
    const oy = Math.floor((h - side) / 2);

    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(n, n);
    for (let py = 0; py < n; py++) {
      for (let px = 0; px < n; px++) {
        const val = Math.max(0, grid[(n - 1 - py) * n + px]);
        const frac = asinhStretch
          ? Math.asinh((val / vmax) * 18.0) / Math.asinh(18.0)
          : Math.min(1, val / vmax);
        const [r, g, b] = sampleRgb(stops, frac);
        const idx = (py * n + px) * 4;
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, ox, oy, side, side);

    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, side, side);

    // FOV scale bar.
    if (this.data) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.fillRect(ox + 6, oy + side - 22, 86, 16);
      ctx.fillStyle = '#f8fafc';
      ctx.font = `10.5px ${UI_MONO}`;
      ctx.fillText(`FOV ${this.data.fov_kpc.toFixed(1)} kpc`, ox + 10, oy + side - 10);
    }
  }

  private handleMapHover(canvas: HTMLCanvasElement, ev: MouseEvent): void {
    if (!this.data) return;
    const rect = canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    const pad = 10;
    const side = Math.min(w - 2 * pad, h - 2 * pad);
    const ox = (w - side) / 2;
    const oy = (h - side) / 2;
    const fx = (ev.clientX - rect.left - ox) / side;
    const fy = (ev.clientY - rect.top - oy) / side;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return;

    const n = this.data.map_size;
    const ix = Math.min(n - 1, Math.max(0, Math.floor(fx * n)));
    const iy = Math.min(n - 1, Math.max(0, Math.floor((1 - fy) * n)));
    const idx = iy * n + ix;
    const xKpc = ((ix + 0.5) / n - 0.5) * this.data.fov_kpc;
    const yKpc = ((iy + 0.5) / n - 0.5) * this.data.fov_kpc;
    const optVal = this.data.optical_map[idx] ?? 0;
    const almaVal = this.data.alma_map[idx] ?? 0;
    const tauVal = this.data.tau_v_map[idx] ?? 0;
    this.hoverReadoutEl.textContent =
      `x = ${xKpc.toFixed(2)} kpc, y = ${yKpc.toFixed(2)} kpc, Optical: ${fmtNum(optVal, 2)} MJy/sr, ALMA: ${fmtNum(almaVal, 2)} MJy/sr, τ(V): ${fmtNum(tauVal, 2)}`;
  }

  private drawSedPlot(): void {
    if (!this.data) return;
    const setup = setupHiDpiCanvas(this.sedCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();
    const sed = this.data.sed;
    if (sed.length === 0) return;

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 52;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const xMin = Math.log10(0.1);
    const xMax = Math.log10(1000.0);

    let peakL = 1;
    for (const p of sed) {
      peakL = Math.max(peakL, p.intrinsic_stellar_lsun, p.total_lsun, p.dust_emission_lsun);
    }
    const yMax = Math.ceil(Math.log10(peakL) + 0.3);
    const yMin = yMax - 4.5;

    const toX = (lam: number): number => padL + ((Math.log10(lam) - xMin) / (xMax - xMin)) * pw;
    const toY = (val: number): number => {
      const lv = Math.log10(Math.max(val, 10 ** (yMin - 1)));
      return padT + (1 - (lv - yMin) / (yMax - yMin)) * ph;
    };

    // Gridlines.
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.fillStyle = theme.textSec;
    for (const lamTick of [0.1, 1, 10, 100, 1000]) {
      const x = toX(lamTick);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.fillText(`${lamTick} μm`, x - 14, padT + ph + 14);
    }
    const fmtPow10 = (exp: number): string => {
      const supMap: Record<string, string> = {
        '-': '⁻',
        '0': '⁰',
        '1': '¹',
        '2': '²',
        '3': '³',
        '4': '⁴',
        '5': '⁵',
        '6': '⁶',
        '7': '⁷',
        '8': '⁸',
        '9': '⁹',
      };
      const sup = String(exp)
        .split('')
        .map((ch) => supMap[ch] ?? ch)
        .join('');
      return `10${sup}`;
    };
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly++) {
      const y = padT + (1 - (ly - yMin) / (yMax - yMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(fmtPow10(ly), 6, y + 3);
    }

    const drawCurve = (
      accessor: (p: SkirtSedPoint) => number,
      color: string,
      width: number,
      dash: number[] = [],
    ): void => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const p of sed) {
        const v = accessor(p);
        if (v <= 10 ** (yMin - 0.5)) {
          started = false;
          continue;
        }
        const x = toX(p.wavelength_um);
        const y = Math.min(padT + ph, Math.max(padT, toY(v)));
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    drawCurve((p) => p.intrinsic_stellar_lsun, theme.textSec, 1.4, [4, 4]);
    drawCurve((p) => p.attenuated_stellar_lsun, theme.cyan, 1.8);
    drawCurve((p) => p.scattered_light_lsun, theme.violet, 1.5, [2, 3]);
    drawCurve((p) => p.dust_emission_lsun, theme.orange, 1.8);
    drawCurve((p) => p.total_lsun, theme.gold, 2.3);

    ctx.strokeStyle = theme.border;
    ctx.strokeRect(padL, padT, pw, ph);

    // Compact legend.
    const legend: Array<[string, string]> = [
      ['Total', theme.gold],
      ['Intrinsic', theme.textSec],
      ['Attenuated', theme.cyan],
      ['Scattered', theme.violet],
      ['Dust + PAH', theme.orange],
    ];
    let lx = padL + 8;
    const ly = padT + 12;
    ctx.font = `10px ${UI_SANS}`;
    for (const [label, color] of legend) {
      ctx.fillStyle = color;
      ctx.fillRect(lx, ly - 6, 10, 3);
      ctx.fillStyle = theme.text;
      ctx.fillText(label, lx + 13, ly - 1);
      lx += ctx.measureText(label).width + 24;
    }
  }

  private drawInclinationPlot(): void {
    if (!this.data) return;
    const setup = setupHiDpiCanvas(this.incCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();
    const curve = this.data.inclination_curve;
    if (curve.length === 0) return;

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 42;
    const padR = 14;
    const padT = 18;
    const padB = 34;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    let maxA = 1.0;
    for (const pt of curve) {
      maxA = Math.max(maxA, pt.a_fuv_mag, pt.a_v_mag);
    }
    maxA = Math.ceil(maxA * 1.15);

    const toX = (deg: number): number => padL + (deg / 90.0) * pw;
    const toY = (mag: number): number => padT + (1 - mag / maxA) * ph;

    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.fillStyle = theme.textSec;
    for (const deg of [0, 30, 60, 90]) {
      const x = toX(deg);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.fillText(`${deg}°`, x - 8, padT + ph + 14);
    }
    const ySteps = 4;
    for (let i = 0; i <= ySteps; i++) {
      const val = (maxA * i) / ySteps;
      const y = toY(val);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(val.toFixed(1), 6, y + 3);
    }

    const drawSeries = (getter: (p: SkirtInclinationPoint) => number, color: string): void => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      curve.forEach((pt, idx) => {
        const x = toX(pt.inclination_deg);
        const y = toY(getter(pt));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    drawSeries((p) => p.a_fuv_mag, theme.rose);
    drawSeries((p) => p.a_v_mag, theme.cyan);

    // Current inclination marker.
    const cx = toX(this.data.inclination_deg);
    const cy = toY(this.data.a_v_mag);
    ctx.strokeStyle = theme.gold;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, padT);
    ctx.lineTo(cx, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = theme.gold;
    ctx.beginPath();
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = theme.border;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.font = `10px ${UI_SANS}`;
    ctx.fillStyle = theme.rose;
    ctx.fillRect(padL + 8, padT + 8, 10, 3);
    ctx.fillStyle = theme.text;
    ctx.fillText('FUV (0.15 μm)', padL + 22, padT + 13);
    ctx.fillStyle = theme.cyan;
    ctx.fillRect(padL + 106, padT + 8, 10, 3);
    ctx.fillStyle = theme.text;
    ctx.fillText('V-band (0.55 μm)', padL + 120, padT + 13);
  }
}
