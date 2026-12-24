import '../styles/arepo-sublink-toolkit-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS } from '../utils/typography';

import { fmtSciHtml } from '../utils/safeFormat';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { LabView } from './LabView';
import {
  augmentScriptWithUpload,
  createRealDataBridgeBar,
  resolveHonestEngineProvenance,
  type RealDataBridgeBarHandle,
  type ToolkitUploadInspectResult,
} from '../lib/toolkitRealDataBridge';
export { fmtSciHtml };
export type ArepoSublinkPresetId =
  | 'tng50_mw_analog'
  | 'tng100_quenched_elliptical'
  | 'tng300_bcg_cluster'
  | 'tng50_highz_starburst'
  | 'tng50_dwarf_disk';

export type ArepoSublinkTabId = 'voronoi' | 'smbh' | 'merger' | 'lab';
export type ArepoExportTabId = 'param' | 'sublink';

export interface VoronoiCellBin {
  log10_nh_cm3: number;
  cell_radius_kpc: number;
  cell_volume_kpc3: number;
  face_area_kpc2: number;
  mass_fraction: number;
  volume_fraction: number;
  dt_cfl_myr: number;
  dt_eulerian_myr: number;
  is_star_forming: boolean;
}

export interface SublinkMpbPoint {
  snapshot: number;
  subfind_id: number;
  redshift: number;
  lookback_time_gyr: number;
  log10_m200_msun: number;
  log10_mstar_msun: number;
  m_insitu_msun: number;
  m_exsitu_msun: number;
  f_exsitu: number;
  f_gas: number;
  log10_ssfr_yr: number;
  log10_mbh_msun: number;
  f_edd: number;
  chi_threshold: number;
  feedback_mode: string;
  e_therm_cum_erg: number;
  e_kin_cum_erg: number;
  e_bind_erg: number;
}

export interface MergerEvent {
  snapshot: number;
  redshift: number;
  lookback_time_gyr: number;
  mass_ratio: number;
  merger_class: string;
  secondary_log10_mstar: number;
  delta_m_exsitu_msun: number;
}

export interface ArepoSublinkSummary {
  r200_kpc: number;
  v200_km_s: number;
  median_cell_radius_ism_pc: number;
  median_cell_radius_cgm_kpc: number;
  min_dt_cfl_myr: number;
  galilean_speedup_factor: number;
  mdot_edd_msun_yr: number;
  chi_threshold_now: number;
  active_feedback_mode: string;
  e_therm_total_erg: number;
  e_kin_total_erg: number;
  e_bind_halo_erg: number;
  kinetic_to_binding_ratio: number;
  is_quenched: boolean;
  quenching_redshift: number | null;
  f_exsitu_final: number;
  m_insitu_final_msun: number;
  m_exsitu_final_msun: number;
  f_gas_final: number;
  log10_ssfr_final_yr: number;
  major_mergers: number;
  minor_mergers: number;
  mass_fraction_sum: number;
  volume_fraction_sum: number;
}

export interface ArepoSublinkResponse {
  preset_id: string;
  preset_label: string;
  run_name: string;
  z_final: number;
  z_start: number;
  summary: ArepoSublinkSummary;
  voronoi_bins: VoronoiCellBin[];
  mpb_track: SublinkMpbPoint[];
  mergers: MergerEvent[];
  param_arepo_txt: string;
  run_sublink_py: string;
  bibtex: string;
  engine_mode?: string;
  engine_used?: string;
  upstream_executed?: boolean;
  upstream_version?: string | null;
  provenance_note?: string;
}

export interface ArepoSublinkExternalStatus {
  toolkit: string;
  native_engine: string;
  native_available: boolean;
  arepo_available: boolean;
  arepo_version: string | null;
  illustris_python_available: boolean;
  illustris_python_version: string | null;
  external_available: boolean;
  default_engine: string;
  export_formats: string[];
  message: string;
}

export interface ArepoSublinkToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

export interface ArepoSublinkParams {
  preset: ArepoSublinkPresetId | null;
  runName: string;
  zFinal: number;
  zStart: number;
  log10M200: number;
  log10Mstar: number;
  log10Mbh: number;
  targetGasMassLog10: number;
  courantFac: number;
  meshReg: number;
  chi0: number;
  chiBeta: number;
  epsKinMax: number;
  log10FEdd: number;
  majorMergers: number;
  minorMergers: number;
  numSnapshots: number;
  numDensityBins: number;
}

export const PRESET_DEFAULTS: Record<ArepoSublinkPresetId, ArepoSublinkParams> = {
  tng50_mw_analog: {
    preset: 'tng50_mw_analog',
    runName: 'TNG50_1_MW_Analog',
    zFinal: 0.0,
    zStart: 4.0,
    log10M200: 12.1,
    log10Mstar: 10.65,
    log10Mbh: 7.45,
    targetGasMassLog10: 4.93,
    courantFac: 0.3,
    meshReg: 0.25,
    chi0: 0.002,
    chiBeta: 2.0,
    epsKinMax: 0.2,
    log10FEdd: -1.92,
    majorMergers: 1,
    minorMergers: 3,
    numSnapshots: 40,
    numDensityBins: 36,
  },
  tng100_quenched_elliptical: {
    preset: 'tng100_quenched_elliptical',
    runName: 'TNG100_1_Quenched_Elliptical',
    zFinal: 0.0,
    zStart: 4.0,
    log10M200: 13.1,
    log10Mstar: 11.25,
    log10Mbh: 8.65,
    targetGasMassLog10: 6.15,
    courantFac: 0.3,
    meshReg: 0.25,
    chi0: 0.002,
    chiBeta: 2.0,
    epsKinMax: 0.2,
    log10FEdd: -2.74,
    majorMergers: 2,
    minorMergers: 5,
    numSnapshots: 40,
    numDensityBins: 36,
  },
  tng300_bcg_cluster: {
    preset: 'tng300_bcg_cluster',
    runName: 'TNG300_1_Cluster_BCG',
    zFinal: 0.0,
    zStart: 4.0,
    log10M200: 14.55,
    log10Mstar: 11.85,
    log10Mbh: 9.55,
    targetGasMassLog10: 7.04,
    courantFac: 0.3,
    meshReg: 0.25,
    chi0: 0.002,
    chiBeta: 2.0,
    epsKinMax: 0.2,
    log10FEdd: -3.4,
    majorMergers: 4,
    minorMergers: 8,
    numSnapshots: 40,
    numDensityBins: 36,
  },
  tng50_highz_starburst: {
    preset: 'tng50_highz_starburst',
    runName: 'TNG50_1_Highz_Starburst',
    zFinal: 2.0,
    zStart: 6.0,
    log10M200: 12.2,
    log10Mstar: 10.5,
    log10Mbh: 7.7,
    targetGasMassLog10: 4.93,
    courantFac: 0.3,
    meshReg: 0.25,
    chi0: 0.002,
    chiBeta: 2.0,
    epsKinMax: 0.2,
    log10FEdd: -0.66,
    majorMergers: 2,
    minorMergers: 3,
    numSnapshots: 40,
    numDensityBins: 36,
  },
  tng50_dwarf_disk: {
    preset: 'tng50_dwarf_disk',
    runName: 'TNG50_1_Dwarf_Disk',
    zFinal: 0.0,
    zStart: 4.0,
    log10M200: 10.8,
    log10Mstar: 9.1,
    log10Mbh: 6.1,
    targetGasMassLog10: 4.93,
    courantFac: 0.3,
    meshReg: 0.25,
    chi0: 0.002,
    chiBeta: 2.0,
    epsKinMax: 0.2,
    log10FEdd: -1.46,
    majorMergers: 0,
    minorMergers: 1,
    numSnapshots: 40,
    numDensityBins: 36,
  },
};

export function isValidArepoPreset(raw: string | null | undefined): raw is ArepoSublinkPresetId {
  if (!raw) return false;
  return Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, raw);
}

/** Finite-safe scientific notation formatter for HTML KPIs. */

/** Finite-safe fixed-precision formatter returning "--" on NaN/Inf. */
export function fmtFixed(val: number, digits = 2, suffix = ''): string {
  if (!Number.isFinite(val)) return '--';
  return `${val.toFixed(digits)}${suffix}`;
}

/** Finite-safe percentage formatter. */
export function fmtPct(frac: number, digits = 1): string {
  if (!Number.isFinite(frac)) return '--';
  return `${(frac * 100).toFixed(digits)}%`;
}

export class ArepoSublinkToolkitModal {
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private openFlag = false;
  private params: ArepoSublinkParams = { ...PRESET_DEFAULTS.tng50_mw_analog };
  private activeTab: ArepoSublinkTabId = 'voronoi';
  private activeExportTab: ArepoExportTabId = 'param';
  private labView: LabView | null = null;
  private lastResponse: ArepoSublinkResponse | null = null;
  private lastStatus: ArepoSublinkExternalStatus | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;
  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private upstreamAbort: AbortController | null = null;
  private realBridge: RealDataBridgeBarHandle | null = null;
  private unbindTablist: (() => void) | null = null;
  private unbindExportTablist: (() => void) | null = null;
  private readonly onResizeBound = () => this.drawActiveCanvas();
  private readonly onKeyDownBound = (ev: KeyboardEvent) => this.handleKeydown(ev);

  constructor(private readonly opts: ArepoSublinkToolkitModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'arepo-modal-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();
    document.body.appendChild(this.el);
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(openOpts?: { presetId?: string | null }): void {
    if (openOpts?.presetId && isValidArepoPreset(openOpts.presetId)) {
      this.params = { ...PRESET_DEFAULTS[openOpts.presetId] };
      this.syncControlsFromParams();
    }

    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    uisfx.play('popover-open');

    window.addEventListener('resize', this.onResizeBound);
    document.addEventListener('keydown', this.onKeyDownBound);

    void this.fetchStatus();
    void this.runModel();
    if (this.activeTab === 'lab') {
      this.setActiveTab('lab');
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.disposeLabView();
    if (!this.openFlag) {
      this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
      return;
    }
    this.openFlag = false;
    this.reqSeq += 1;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.runAbort?.abort();
    this.runAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
    this.upstreamAbort?.abort();
    this.upstreamAbort = null;

    window.removeEventListener('resize', this.onResizeBound);
    document.removeEventListener('keydown', this.onKeyDownBound);

    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.realBridge?.destroy();
    this.realBridge = null;
    this.close({ silent: true });
    this.unbindTablist?.();
    this.unbindTablist = null;
    this.unbindExportTablist?.();
    this.unbindExportTablist = null;
    this.el.remove();
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('[data-role="lab-panel"]');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('arepo-sublink', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setActiveTab('voronoi'),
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

  private handleKeydown(ev: KeyboardEvent): void {
    if (!this.openFlag) return;
    if (!ev.defaultPrevented && ev.key === 'Escape') {
      consumeEscapeEvent(ev);
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      this.close();
    }
  }

  private renderShell(): void {
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-arepo-responsive-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-arepo-responsive-styles';
      style.textContent = `
        .arepo-mini-tab { min-height: 24px; }
        .arepo-tab { min-height: 24px; min-width: 24px; }
        .arepo-body.arepo-body-lab { grid-template-columns: 1fr; }
        .arepo-body.arepo-body-lab .arepo-controls,
        .arepo-body.arepo-body-lab .arepo-kpi-strip,
        .arepo-body.arepo-body-lab .arepo-plot-wrap,
        .arepo-body.arepo-body-lab .arepo-lower-grid { display: none; }
        @media (max-width: 1024px) {
          .arepo-lower-grid { grid-template-columns: 1fr !important; }
        }
        @media (max-width: 900px) {
          .arepo-body { grid-template-columns: 1fr !important; overflow-y: auto; }
          .arepo-controls { max-height: 320px; border-right: none !important; border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2)); }
          .arepo-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `;
      document.head.appendChild(style);
    }
    this.el.innerHTML = `
      <div class="arepo-card" role="dialog" aria-modal="true" aria-label="AREPO / SubLink Moving-Mesh Voronoi & Merger-Tree" tabindex="-1">
        <header class="arepo-header">
          <div class="arepo-title-group">
            <span class="arepo-icon">${iconSvg('history-tree')}</span>
            <div>
              <h2>AREPO / SubLink Voronoi &amp; Merger-Tree</h2>
              <span class="arepo-subtitle">Springel (2010), Rodriguez-Gomez+15, Weinberger+17, Nelson+19</span>
            </div>
          </div>
          <div class="arepo-header-actions">
            <span class="arepo-provenance-badge" data-role="provenance-pill" aria-live="polite" data-tooltip="Built-in analytical Voronoi and merger-tree preview; switches to Real Upstream when illustris_python executes">Analytical Preview</span>
            <button type="button" class="arepo-btn arepo-btn-primary" data-action="download-param" data-cursor="pointer">Export param_arepo.txt</button>
            <button type="button" class="arepo-btn" data-action="download-sublink" data-cursor="pointer">Export run_sublink.py</button>
            <button type="button" class="arepo-btn" data-action="copy-bibtex" data-cursor="pointer">Copy BibTeX</button>
            <button type="button" class="arepo-close" data-action="close" data-cursor="pointer" aria-label="Close AREPO / SubLink">&times;</button>
          </div>
        </header>

        <div class="arepo-body">
          <aside class="arepo-controls" aria-label="AREPO and SubLink Parameters">
            <div class="arepo-field">
              <label for="arepo-preset">IllustrisTNG Preset</label>
              <select id="arepo-preset" data-param="preset" data-cursor="pointer">
                <option value="tng50_mw_analog">TNG50-1 Milky Way Analog</option>
                <option value="tng100_quenched_elliptical">TNG100-1 Quenched Elliptical</option>
                <option value="tng300_bcg_cluster">TNG300-1 Cluster BCG</option>
                <option value="tng50_highz_starburst">TNG50-1 High-z Starburst</option>
                <option value="tng50_dwarf_disk">TNG50-1 Dwarf Disk</option>
                <option value="">Custom Parameters</option>
              </select>
            </div>

            <div class="arepo-field">
              <label for="arepo-run-name">Run Identifier</label>
              <input id="arepo-run-name" type="text" value="TNG50_1_MW_Analog" maxlength="48" data-param="runName" />
            </div>

            <div class="arepo-slider-group">
              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-zfinal">Target Redshift <em>z</em><sub>final</sub></label>
                  <span data-val="zFinal">0.00</span>
                </div>
                <input id="arepo-zfinal" type="range" min="0.0" max="5.0" step="0.1" value="0.0" data-param="zFinal" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-zstart">Tree Start Redshift <em>z</em><sub>start</sub></label>
                  <span data-val="zStart">4.00</span>
                </div>
                <input id="arepo-zstart" type="range" min="0.5" max="10.0" step="0.25" value="4.0" data-param="zStart" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-m200">log<sub>10</sub>(<em>M</em><sub>200c</sub> / M<sub>☉</sub>)</label>
                  <span data-val="log10M200">12.10</span>
                </div>
                <input id="arepo-m200" type="range" min="10.0" max="15.0" step="0.05" value="12.1" data-param="log10M200" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-mstar">log<sub>10</sub>(<em>M</em><sub>★</sub> / M<sub>☉</sub>)</label>
                  <span data-val="log10Mstar">10.65</span>
                </div>
                <input id="arepo-mstar" type="range" min="8.0" max="12.2" step="0.05" value="10.65" data-param="log10Mstar" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-mbh">log<sub>10</sub>(<em>M</em><sub>BH</sub> / M<sub>☉</sub>)</label>
                  <span data-val="log10Mbh">7.45</span>
                </div>
                <input id="arepo-mbh" type="range" min="5.5" max="10.2" step="0.05" value="7.45" data-param="log10Mbh" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-mtarget">log<sub>10</sub>(<em>m</em><sub>target</sub> / M<sub>☉</sub>)</label>
                  <span data-val="targetGasMassLog10">4.93</span>
                </div>
                <input id="arepo-mtarget" type="range" min="3.5" max="7.5" step="0.05" value="4.93" data-param="targetGasMassLog10" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-cfl">Courant Factor <em>C</em><sub>CFL</sub></label>
                  <span data-val="courantFac">0.30</span>
                </div>
                <input id="arepo-cfl" type="range" min="0.10" max="0.60" step="0.02" value="0.30" data-param="courantFac" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-reg">Lloyd Regularization</label>
                  <span data-val="meshReg">0.25</span>
                </div>
                <input id="arepo-reg" type="range" min="0.0" max="1.0" step="0.05" value="0.25" data-param="meshReg" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-fedd">log<sub>10</sub>(<em>f</em><sub>Edd</sub>)</label>
                  <span data-val="log10FEdd">-1.92</span>
                </div>
                <input id="arepo-fedd" type="range" min="-4.5" max="0.0" step="0.05" value="-1.92" data-param="log10FEdd" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-epskin">Kinetic Coupling <em>&epsilon;</em><sub>f,kin</sub></label>
                  <span data-val="epsKinMax">0.20</span>
                </div>
                <input id="arepo-epskin" type="range" min="0.05" max="0.40" step="0.01" value="0.20" data-param="epsKinMax" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-chi0">Weinberger Threshold <em>&chi;</em><sub>0</sub></label>
                  <span data-val="chi0">0.0020</span>
                </div>
                <input id="arepo-chi0" type="range" min="0.0005" max="0.0200" step="0.0005" value="0.002" data-param="chi0" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-chibeta">Weinberger Slope <em>&beta;</em></label>
                  <span data-val="chiBeta">2.00</span>
                </div>
                <input id="arepo-chibeta" type="range" min="0.5" max="3.5" step="0.1" value="2.0" data-param="chiBeta" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-major">Major Mergers (&mu; &ge; 1/4)</label>
                  <span data-val="majorMergers">1</span>
                </div>
                <input id="arepo-major" type="range" min="0" max="6" step="1" value="1" data-param="majorMergers" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-minor">Minor Mergers (1/10 &le; &mu; &lt; 1/4)</label>
                  <span data-val="minorMergers">3</span>
                </div>
                <input id="arepo-minor" type="range" min="0" max="10" step="1" value="3" data-param="minorMergers" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-nsnap">MPB Snapshots</label>
                  <span data-val="numSnapshots">40</span>
                </div>
                <input id="arepo-nsnap" type="range" min="16" max="100" step="4" value="40" data-param="numSnapshots" data-cursor="pointer" />
              </div>

              <div class="arepo-slider">
                <div class="arepo-slider-head">
                  <label for="arepo-nbins">Voronoi Density Bins</label>
                  <span data-val="numDensityBins">36</span>
                </div>
                <input id="arepo-nbins" type="range" min="16" max="80" step="4" value="36" data-param="numDensityBins" data-cursor="pointer" />
              </div>
            </div>

            <div class="arepo-upstream-box">
              <h4>Upstream illustris_python Runner</h4>
              <div class="arepo-field">
                <label for="arepo-upstream-basepath">IllustrisTNG Snapshot Base Path</label>
                <input id="arepo-upstream-basepath" type="text" placeholder="/path/to/TNG50-1/output" data-role="upstream-basepath" />
              </div>
              <div class="arepo-upstream-row">
                <div class="arepo-field">
                  <label for="arepo-upstream-snap">Snap Num</label>
                  <input id="arepo-upstream-snap" type="number" min="0" max="99" step="1" value="99" data-role="upstream-snapnum" />
                </div>
                <div class="arepo-field">
                  <label for="arepo-upstream-subhalo">Subhalo ID (opt)</label>
                  <input id="arepo-upstream-subhalo" type="number" min="0" step="1" placeholder="header" data-role="upstream-subhaloid" />
                </div>
              </div>
              <button type="button" class="arepo-btn" data-action="run-upstream-illustris" data-cursor="pointer">Run Upstream illustris_python</button>
              <div class="arepo-upstream-result" data-role="upstream-result" aria-live="polite"></div>
            </div>
          </aside>

          <main class="arepo-stage">
            <div class="arepo-kpi-strip" data-role="kpi"></div>

            <div class="arepo-tablist" role="tablist" aria-label="AREPO and SubLink Diagnostic Views" data-role="main-tablist">
              <button type="button" role="tab" id="arepo-tab-voronoi" aria-controls="arepo-plot-panel" aria-selected="true" tabindex="0" class="arepo-tab active" data-tab="voronoi" data-cursor="pointer">Voronoi Mesh &amp; CFL</button>
              <button type="button" role="tab" id="arepo-tab-smbh" aria-controls="arepo-plot-panel" aria-selected="false" tabindex="-1" class="arepo-tab" data-tab="smbh" data-cursor="pointer">SMBH Feedback &amp; Quenching</button>
              <button type="button" role="tab" id="arepo-tab-merger" aria-controls="arepo-plot-panel" aria-selected="false" tabindex="-1" class="arepo-tab" data-tab="merger" data-cursor="pointer">SubLink Tree &amp; Ex-Situ</button>
              <button type="button" role="tab" id="arepo-tab-lab" aria-controls="arepo-lab-panel" aria-selected="false" tabindex="-1" class="arepo-tab" data-tab="lab" data-cursor="pointer" data-tooltip="Runs illustris_python itself on your HDF5 snapshot">Your data</button>
            </div>

            <div class="arepo-plot-wrap" id="arepo-plot-panel" role="tabpanel" aria-labelledby="arepo-tab-voronoi" data-role="plot-panel">
              <canvas role="img" class="arepo-canvas" data-cursor="crosshair" aria-label="AREPO and SubLink Diagnostic Plot"></canvas>
            </div>

            <section class="arepo-lab-panel" id="arepo-lab-panel" role="tabpanel" aria-labelledby="arepo-tab-lab" data-role="lab-panel" hidden></section>

            <div class="arepo-lower-grid">
              <section class="arepo-panel">
                <h3>SubLink Merger Catalog</h3>
                <div class="arepo-table-wrap">
                  <table class="arepo-table">
                    <thead>
                      <tr>
                        <th>Redshift</th>
                        <th>Lookback (Gyr)</th>
                        <th>Class</th>
                        <th>Ratio &mu;</th>
                        <th>log<sub>10</sub>(<em>M</em><sub>★,2</sub> / M<sub>☉</sub>)</th>
                      </tr>
                    </thead>
                    <tbody data-role="mergers-body"></tbody>
                  </table>
                </div>
              </section>

              <section class="arepo-panel">
                <div class="arepo-export-head">
                  <h3>Reproducible Export</h3>
                  <div class="arepo-export-tabs" role="tablist" aria-label="Export Script Format" data-role="export-tablist">
                    <button type="button" role="tab" id="arepo-export-tab-param" aria-controls="arepo-export-panel" aria-selected="true" tabindex="0" class="arepo-mini-tab active" data-export-tab="param" data-cursor="pointer">param_arepo.txt</button>
                    <button type="button" role="tab" id="arepo-export-tab-sublink" aria-controls="arepo-export-panel" aria-selected="false" tabindex="-1" class="arepo-mini-tab" data-export-tab="sublink" data-cursor="pointer">run_sublink.py</button>
                  </div>
                </div>
                <pre class="arepo-code-pre" id="arepo-export-panel" role="tabpanel" aria-labelledby="arepo-export-tab-param" data-role="code-preview"></pre>
              </section>
            </div>
          </main>
        </div>

        <footer class="arepo-footer">
          <span data-role="engine-status" role="status" aria-live="polite">Analytical Preview\u2003Checking local AREPO and illustris_python bridge...</span>
          <span data-role="conservation-status"></span>
        </footer>
      </div>
    `;

    const card = this.el.querySelector<HTMLElement>('.arepo-card');
    const bodyEl = this.el.querySelector<HTMLElement>('.arepo-body');
    if (card && bodyEl) {
      this.realBridge?.destroy();
      this.realBridge = createRealDataBridgeBar({
        toolkit: 'arepo-sublink',
        toolkitName: 'AREPO / SubLink Voronoi & Merger-Tree',
        upstreamLabel: 'AREPO / illustris_python',
        envGroup: 'cgm',
        onUploadInspected: (res: ToolkitUploadInspectResult) => {
          const dp = res.detected_params;
          let changed = false;
          if (typeof dp.redshift === 'number' && Number.isFinite(dp.redshift)) {
            this.params.zFinal = Math.max(0, Math.min(5, dp.redshift));
            if (this.params.zStart < this.params.zFinal + 0.5) {
              this.params.zStart = Math.min(10, this.params.zFinal + 0.5);
            }
            this.params.preset = null;
            changed = true;
          }
          if (typeof dp.z_start === 'number' && Number.isFinite(dp.z_start)) {
            this.params.zStart = Math.max(this.params.zFinal + 0.5, Math.min(10, dp.z_start));
            this.params.preset = null;
            changed = true;
          }
          if (typeof dp.courant_fac === 'number' && Number.isFinite(dp.courant_fac)) {
            this.params.courantFac = Math.max(0.05, Math.min(0.8, dp.courant_fac));
            this.params.preset = null;
            changed = true;
          }
          if (
            typeof dp.target_gas_mass_msun === 'number' &&
            Number.isFinite(dp.target_gas_mass_msun) &&
            dp.target_gas_mass_msun > 0
          ) {
            this.params.targetGasMassLog10 = Math.max(
              3.5,
              Math.min(7.5, Math.log10(dp.target_gas_mass_msun)),
            );
            this.params.preset = null;
            changed = true;
          }
          if (typeof dp.chi_0 === 'number' && Number.isFinite(dp.chi_0) && dp.chi_0 > 0) {
            this.params.chi0 = Math.max(0.0005, Math.min(0.02, dp.chi_0));
            this.params.preset = null;
            changed = true;
          }
          if (typeof dp.chi_beta === 'number' && Number.isFinite(dp.chi_beta) && dp.chi_beta > 0) {
            this.params.chiBeta = Math.max(0.5, Math.min(3.5, dp.chi_beta));
            this.params.preset = null;
            changed = true;
          }
          if (
            typeof dp.eps_kin_max === 'number' &&
            Number.isFinite(dp.eps_kin_max) &&
            dp.eps_kin_max > 0
          ) {
            this.params.epsKinMax = Math.max(0.05, Math.min(0.4, dp.eps_kin_max));
            this.params.preset = null;
            changed = true;
          }
          if (changed) {
            this.syncControlsFromParams();
            this.scheduleRun();
          }
        },
        onEnvReady: () => {
          void this.fetchStatus(true);
        },
        onExportHandoff: () => {
          if (!this.lastResponse) return null;
          return {
            toolkit: 'arepo-sublink',
            toolkitName: 'AREPO / SubLink Voronoi & Merger-Tree',
            provenance: this.realBridge!.getProvenance(),
            envGroup: 'cgm',
            params: { ...this.params },
            upload: this.realBridge!.getUpload(),
            scriptFilename: 'run_sublink.py',
            scriptContent: augmentScriptWithUpload(
              this.lastResponse.run_sublink_py,
              this.realBridge!.getUpload(),
              'python',
            ),
            bibtex: this.lastResponse.bibtex,
          };
        },
        onNotify: (title, subtitle) => this.opts.onNotify?.(title, subtitle),
      });
      card.insertBefore(this.realBridge.element, bodyEl);
    }
    this.renderColdSkeletons();
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el) {
        this.close();
        return;
      }
      const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (btn) {
        const action = btn.dataset.action;
        if (action === 'close') this.close();
        if (action === 'download-param') this.downloadTextFile('param_arepo.txt', this.lastResponse?.param_arepo_txt);
        if (action === 'download-sublink') {
          const script = this.lastResponse
            ? augmentScriptWithUpload(
                this.lastResponse.run_sublink_py,
                this.realBridge?.getUpload() ?? null,
                'python',
              )
            : undefined;
          this.downloadTextFile('run_sublink.py', script);
        }
        if (action === 'copy-bibtex') void this.copyBibtex();
        if (action === 'run-upstream-illustris') void this.runUpstreamIllustris();
        return;
      }

      const mainTab = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-tab]');
      if (mainTab && mainTab.dataset.tab) {
        this.setActiveTab(mainTab.dataset.tab as ArepoSublinkTabId);
        return;
      }

      const expTab = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-export-tab]');
      if (expTab && expTab.dataset.exportTab) {
        this.setExportTab(expTab.dataset.exportTab as ArepoExportTabId);
      }
    });

    const mainTablist = this.el.querySelector<HTMLElement>('[data-role="main-tablist"]');
    this.unbindTablist = bindRovingTablist(mainTablist, '[role="tab"]');

    const exportTablist = this.el.querySelector<HTMLElement>('[data-role="export-tablist"]');
    this.unbindExportTablist = bindRovingTablist(exportTablist, '[role="tab"]');

    this.el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-param]').forEach((input) => {
      const eventName = input.tagName === 'SELECT' ? 'change' : 'input';
      input.addEventListener(eventName, () => {
        const key = input.dataset.param as keyof ArepoSublinkParams;
        if (key === 'preset') {
          const val = input.value;
          if (isValidArepoPreset(val)) {
            this.params = { ...PRESET_DEFAULTS[val] };
            this.syncControlsFromParams();
          } else {
            this.params.preset = null;
          }
          void this.runModel();
          return;
        }
        if (key === 'runName') {
          this.params.runName = input.value.trim() || 'AREPO_TNG_Run';
          this.params.preset = null;
          const presetSelect = this.el.querySelector<HTMLSelectElement>('[data-param="preset"]');
          if (presetSelect) presetSelect.value = '';
          this.scheduleRun();
          return;
        }
        const num = Number.parseFloat(input.value);
        if (!Number.isFinite(num)) return;
        // Clear preset to null whenever the user manually edits any numeric slider
        this.params.preset = null;
        const presetSelect = this.el.querySelector<HTMLSelectElement>('[data-param="preset"]');
        if (presetSelect) presetSelect.value = '';
        (this.params as unknown as Record<string, number>)[key] = num;
        if (key === 'zFinal' && this.params.zStart < this.params.zFinal + 0.5) {
          this.params.zStart = Math.min(10, this.params.zFinal + 0.5);
          const zStartInput = this.el.querySelector<HTMLInputElement>('[data-param="zStart"]');
          if (zStartInput) zStartInput.value = String(this.params.zStart);
        } else if (key === 'zStart' && this.params.zStart < this.params.zFinal + 0.5) {
          this.params.zStart = Math.min(10, this.params.zFinal + 0.5);
          input.value = String(this.params.zStart);
        }
        this.updateSliderReadouts();
        this.scheduleRun();
      });
    });
  }

  private setActiveTab(tab: ArepoSublinkTabId): void {
    this.activeTab = tab;
    const tabs = Array.from(
      this.el.querySelectorAll<HTMLButtonElement>('[data-role="main-tablist"] [role="tab"]'),
    );
    syncRovingTablistState(tabs, (t) => t.dataset.tab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.arepo-body')?.classList.toggle('arepo-body-lab', isLab);
    const pill = this.el.querySelector<HTMLElement>('[data-role="provenance-pill"]');
    if (pill) pill.hidden = isLab;
    const plotPanel = this.el.querySelector<HTMLElement>('[data-role="plot-panel"]');
    const labPanel = this.el.querySelector<HTMLElement>('[data-role="lab-panel"]');
    if (plotPanel) {
      plotPanel.hidden = isLab;
      if (!isLab) plotPanel.setAttribute('aria-labelledby', `arepo-tab-${tab}`);
    }
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.drawActiveCanvas();
  }

  private setExportTab(tab: ArepoExportTabId): void {
    this.activeExportTab = tab;
    const tabs = Array.from(
      this.el.querySelectorAll<HTMLButtonElement>('[data-role="export-tablist"] [role="tab"]'),
    );
    syncRovingTablistState(tabs, (t) => t.dataset.exportTab === tab);
    const panel = this.el.querySelector<HTMLElement>('[data-role="code-preview"]');
    panel?.setAttribute('aria-labelledby', `arepo-export-tab-${tab}`);
    this.renderExportPreview();
  }

  private syncControlsFromParams(): void {
    const presetSelect = this.el.querySelector<HTMLSelectElement>('[data-param="preset"]');
    if (presetSelect) presetSelect.value = this.params.preset ?? '';

    const runNameInput = this.el.querySelector<HTMLInputElement>('[data-param="runName"]');
    if (runNameInput) runNameInput.value = this.params.runName;

    const numericKeys: (keyof ArepoSublinkParams)[] = [
      'zFinal',
      'zStart',
      'log10M200',
      'log10Mstar',
      'log10Mbh',
      'targetGasMassLog10',
      'courantFac',
      'meshReg',
      'log10FEdd',
      'epsKinMax',
      'chi0',
      'chiBeta',
      'majorMergers',
      'minorMergers',
      'numSnapshots',
      'numDensityBins',
    ];
    for (const key of numericKeys) {
      const el = this.el.querySelector<HTMLInputElement>(`[data-param="${key}"]`);
      if (el) el.value = String(this.params[key]);
    }
    this.updateSliderReadouts();
  }

  private updateSliderReadouts(): void {
    const set = (key: string, text: string) => {
      const node = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (node) node.textContent = text;
    };
    set('zFinal', fmtFixed(this.params.zFinal, 2));
    set('zStart', fmtFixed(this.params.zStart, 2));
    set('log10M200', fmtFixed(this.params.log10M200, 2));
    set('log10Mstar', fmtFixed(this.params.log10Mstar, 2));
    set('log10Mbh', fmtFixed(this.params.log10Mbh, 2));
    set('targetGasMassLog10', fmtFixed(this.params.targetGasMassLog10, 2));
    set('courantFac', fmtFixed(this.params.courantFac, 2));
    set('meshReg', fmtFixed(this.params.meshReg, 2));
    set('log10FEdd', fmtFixed(this.params.log10FEdd, 2));
    set('epsKinMax', fmtFixed(this.params.epsKinMax, 2));
    set('chi0', fmtFixed(this.params.chi0, 4));
    set('chiBeta', fmtFixed(this.params.chiBeta, 2));
    set('majorMergers', String(Math.round(this.params.majorMergers)));
    set('minorMergers', String(Math.round(this.params.minorMergers)));
    set('numSnapshots', String(Math.round(this.params.numSnapshots)));
    set('numDensityBins', String(Math.round(this.params.numDensityBins)));
  }

  private scheduleRun(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.runModel();
    }, 90);
  }

  private async fetchStatus(refresh = false): Promise<void> {
    this.statusAbort?.abort();
    const ac = new AbortController();
    this.statusAbort = ac;
    try {
      const qs = refresh ? '?refresh=1' : '';
      const res = await fetch(`${API_BASE}/api/toolkits/arepo-sublink/status${qs}`, {
        signal: ac.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as ArepoSublinkExternalStatus;
      if (!this.openFlag || this.statusAbort !== ac) return;
      this.lastStatus = data;
      const el = this.el.querySelector<HTMLElement>('[data-role="engine-status"]');
      const anyUpstream = data.arepo_available || data.illustris_python_available;
      const prov = resolveHonestEngineProvenance({
        upstreamLabel: 'AREPO / illustris_python',
        upstreamExecuted: false,
        upstreamDetected: anyUpstream,
        upstreamVersion: data.illustris_python_version ?? data.arepo_version,
        envGroup: 'cgm',
      });
      if (el) {
        const arepoTag = data.arepo_available
          ? `AREPO${data.arepo_version ? ` ${data.arepo_version}` : ''} detected`
          : 'AREPO offline';
        const pyTag = data.illustris_python_available
          ? `illustris_python${data.illustris_python_version ? ` ${data.illustris_python_version}` : ''} detected`
          : 'illustris_python offline';
        el.textContent = `${prov.modeLabel}\u2003${arepoTag}\u2003${pyTag}`;
      }
      const pillEl = this.el.querySelector<HTMLElement>('[data-role="provenance-pill"]');
      if (pillEl) {
        pillEl.textContent = 'Analytical Preview';
        pillEl.dataset.tooltip = prov.tooltip;
      }
      this.realBridge?.setProvenance({
        upstreamExecuted: false,
        upstreamDetected: anyUpstream,
        upstreamVersion: data.illustris_python_version ?? data.arepo_version,
      });
      void this.realBridge?.refreshEnvStatus();
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
    }
  }

  private async runUpstreamIllustris(): Promise<void> {
    const baseInput = this.el.querySelector<HTMLInputElement>('[data-role="upstream-basepath"]');
    const snapInput = this.el.querySelector<HTMLInputElement>('[data-role="upstream-snapnum"]');
    const subhaloInput = this.el.querySelector<HTMLInputElement>('[data-role="upstream-subhaloid"]');
    const resultEl = this.el.querySelector<HTMLElement>('[data-role="upstream-result"]');
    const basePath = baseInput?.value.trim() ?? '';
    if (!basePath) {
      if (resultEl) resultEl.textContent = 'Enter a local IllustrisTNG basePath first.';
      return;
    }
    const snapNum = Math.max(0, Math.min(99, Math.round(Number.parseInt(snapInput?.value ?? '99', 10) || 99)));
    const subhaloRaw = subhaloInput?.value.trim() ?? '';
    const hasSubhalo = subhaloRaw.length > 0 && Number.isFinite(Number(subhaloRaw));
    const method = hasSubhalo ? 'loadSingle' : 'loadHeader';
    const kwargs: Record<string, unknown> = hasSubhalo
      ? { basePath, snapNum, subhaloID: Math.max(0, Math.round(Number(subhaloRaw))) }
      : { basePath, snapNum };

    this.upstreamAbort?.abort();
    const ac = new AbortController();
    this.upstreamAbort = ac;
    if (resultEl) resultEl.textContent = `Running illustris_python.groupcat.${method}...`;

    try {
      const startRes = await fetch(`${API_BASE}/api/upstream/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          module: 'illustris_python.groupcat',
          method,
          kwargs,
        }),
        signal: ac.signal,
      });
      if (!startRes.ok) {
        const errText = await startRes.text();
        throw new Error(errText || `HTTP ${startRes.status}`);
      }
      const started = (await startRes.json()) as { job_id?: string; status?: string; result?: unknown; error?: string };
      let finalPayload: { status?: string; result?: unknown; error?: string } = started;

      if (started.job_id && started.status !== 'succeeded' && started.status !== 'failed') {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          if (ac.signal.aborted || !this.openFlag) return;
          const pollRes = await fetch(`${API_BASE}/api/upstream/jobs/${encodeURIComponent(started.job_id)}`, {
            signal: ac.signal,
          });
          if (!pollRes.ok) break;
          finalPayload = (await pollRes.json()) as { status?: string; result?: unknown; error?: string };
          if (finalPayload.status === 'succeeded' || finalPayload.status === 'failed' || finalPayload.status === 'cancelled') {
            break;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 150));
        }
      }

      if (!this.openFlag || this.upstreamAbort !== ac) return;
      if (finalPayload.status === 'succeeded') {
        const ver = this.lastStatus?.illustris_python_version ?? null;
        this.realBridge?.setProvenance({
          upstreamExecuted: true,
          upstreamDetected: true,
          upstreamVersion: ver,
        });
        const statusEl = this.el.querySelector<HTMLElement>('[data-role="engine-status"]');
        if (statusEl) {
          statusEl.textContent = `Upstream\u2003illustris_python${ver ? ` ${ver}` : ''} executed groupcat.${method}`;
        }
        const pillEl = this.el.querySelector<HTMLElement>('[data-role="provenance-pill"]');
        if (pillEl) {
          pillEl.textContent = `Real Upstream (illustris_python${ver ? ` ${ver}` : ''})`;
        }
        if (resultEl) {
          const preview =
            typeof finalPayload.result === 'string'
              ? finalPayload.result
              : JSON.stringify(finalPayload.result ?? {}, null, 2);
          resultEl.textContent = preview.slice(0, 600);
        }
        this.opts.onNotify?.('Upstream illustris_python succeeded', `groupcat.${method} (snap ${snapNum})`);
      } else {
        const errMsg = finalPayload.error || `Upstream job ended with status ${finalPayload.status ?? 'unknown'}`;
        if (resultEl) resultEl.textContent = errMsg;
        this.opts.onNotify?.('Upstream illustris_python error', errMsg);
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      const msg = (err as Error).message;
      if (resultEl) resultEl.textContent = msg;
      this.opts.onNotify?.('Upstream illustris_python error', msg);
    }
  }

  private async runModel(): Promise<void> {
    const seq = ++this.reqSeq;
    this.runAbort?.abort();
    const ac = new AbortController();
    this.runAbort = ac;

    const payload = {
      preset: this.params.preset,
      run_name: this.params.runName,
      z_final: this.params.zFinal,
      z_start: this.params.zStart,
      log10_m200_msun: this.params.log10M200,
      log10_mstar_msun: this.params.log10Mstar,
      log10_mbh_msun: this.params.log10Mbh,
      target_gas_mass_msun: 10 ** this.params.targetGasMassLog10,
      courant_fac: this.params.courantFac,
      mesh_regularization: this.params.meshReg,
      chi_0: this.params.chi0,
      chi_beta: this.params.chiBeta,
      eps_kin_max: this.params.epsKinMax,
      f_edd_now: 10 ** this.params.log10FEdd,
      major_merger_count: Math.round(this.params.majorMergers),
      minor_merger_count: Math.round(this.params.minorMergers),
      num_snapshots: Math.round(this.params.numSnapshots),
      num_density_bins: Math.round(this.params.numDensityBins),
    };

    this.renderColdSkeletons();
    try {
      const res = await fetch(`${API_BASE}/api/toolkits/arepo-sublink/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ac.signal,
      });
      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(errBody || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as ArepoSublinkResponse;
      if (!this.openFlag || seq !== this.reqSeq) return;
      this.lastResponse = data;
      const upstreamExecuted = Boolean(
        data.upstream_executed || data.engine_mode === 'upstream',
      );
      const anyUpstream = Boolean(
        upstreamExecuted ||
          this.lastStatus?.arepo_available ||
          this.lastStatus?.illustris_python_available,
      );
      const upstreamVersion =
        data.upstream_version ??
        this.lastStatus?.illustris_python_version ??
        this.lastStatus?.arepo_version ??
        null;
      const prov = resolveHonestEngineProvenance({
        upstreamLabel: 'AREPO / illustris_python',
        upstreamExecuted,
        upstreamDetected: anyUpstream,
        upstreamVersion,
        envGroup: 'cgm',
      });
      const pillEl = this.el.querySelector<HTMLElement>('[data-role="provenance-pill"]');
      if (pillEl) {
        if (upstreamExecuted) {
          pillEl.textContent = 'Real Upstream';
        } else {
          pillEl.textContent = 'Analytical Preview';
        }
        pillEl.dataset.tooltip = prov.tooltip;
      }
      this.realBridge?.setProvenance({
        upstreamExecuted,
        upstreamDetected: anyUpstream,
        upstreamVersion:
          this.lastStatus?.illustris_python_version ?? this.lastStatus?.arepo_version ?? null,
      });
      this.renderKpis(data);
      this.renderMergersTable(data);
      this.renderExportPreview();
      this.drawActiveCanvas();
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      if (this.openFlag && seq === this.reqSeq) {
        this.clearColdSkeletons();
        this.showRunError((err as Error).message);
        this.opts.onNotify?.('AREPO / SubLink solver error', (err as Error).message);
      }
    } finally {
      if (this.runAbort === ac) {
        this.runAbort = null;
      }
    }
  }

  private renderColdSkeletons(): void {
    if (this.lastResponse) return;
    const kpiEl = this.el.querySelector<HTMLElement>('[data-role="kpi"]');
    if (kpiEl) {
      kpiEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Loading AREPO Voronoi mesh and SubLink merger-tree telemetry',
        cards: [{ titleWidth: 44, lineWidths: [78, 56], compact: true }],
      })}</div>`;
    }
    const mergersBody = this.el.querySelector<HTMLElement>('[data-role="mergers-body"]');
    if (mergersBody) {
      mergersBody.innerHTML = `<tr><td colspan="5">${renderSkeletonCardStack({
        label: 'Loading SubLink main-progenitor merger catalog',
        cards: [
          { titleWidth: 46, lineWidths: [82], compact: true },
          { titleWidth: 38, lineWidths: [72], compact: true },
        ],
      })}</td></tr>`;
    }
    const codePre = this.el.querySelector<HTMLElement>('[data-role="code-preview"]');
    if (codePre) {
      codePre.innerHTML = renderSkeletonLines({
        label: 'Generating AREPO and SubLink export scripts',
        widths: [56, 86, 74, 62],
        includeTitle: true,
      });
    }
  }

  private showRunError(msg: string): void {
    if (this.lastResponse) return;
    const cons = this.el.querySelector<HTMLElement>('[data-role="conservation-status"]');
    if (cons) cons.textContent = '';
    const kpiEl = this.el.querySelector<HTMLElement>('[data-role="kpi"]');
    if (!kpiEl) return;
    kpiEl.replaceChildren();
    const d = document.createElement('div');
    d.setAttribute('role', 'alert');
    d.dataset.role = 'run-error';
    d.style.gridColumn = '1 / -1';
    d.textContent = msg;
    kpiEl.appendChild(d);
  }

  private clearColdSkeletons(): void {
    if (this.lastResponse) return;
    const kpiEl = this.el.querySelector<HTMLElement>('[data-role="kpi"]');
    if (kpiEl) kpiEl.innerHTML = '';
    const mergersBody = this.el.querySelector<HTMLElement>('[data-role="mergers-body"]');
    if (mergersBody) mergersBody.innerHTML = '';
    const codePre = this.el.querySelector<HTMLElement>('[data-role="code-preview"]');
    if (codePre) codePre.textContent = '';
  }

  private renderKpis(data: ArepoSublinkResponse): void {
    const s = data.summary;
    const kpiEl = this.el.querySelector<HTMLElement>('[data-role="kpi"]');
    if (!kpiEl) return;
    const modeLabel = s.active_feedback_mode === 'kinetic' ? 'Kinetic (Wind)' : 'Thermal (Quasar)';
    const quenchLabel = s.is_quenched
      ? s.quenching_redshift !== null
        ? `Quenched (z = ${fmtFixed(s.quenching_redshift, 2)})`
        : 'Quenched'
      : 'Star-Forming';

    kpiEl.innerHTML = `
      <div class="arepo-kpi">
        <span class="arepo-kpi-label">ISM / CGM Cell Radius</span>
        <strong class="arepo-kpi-val">${fmtFixed(s.median_cell_radius_ism_pc, 0, ' pc')} / ${fmtFixed(s.median_cell_radius_cgm_kpc, 2, ' kpc')}</strong>
      </div>
      <div class="arepo-kpi">
        <span class="arepo-kpi-label">Galilean CFL Speedup</span>
        <strong class="arepo-kpi-val">${fmtFixed(s.galilean_speedup_factor, 2, 'x')}</strong>
      </div>
      <div class="arepo-kpi">
        <span class="arepo-kpi-label">SMBH Feedback Mode</span>
        <strong class="arepo-kpi-val">${escapeHtml(modeLabel)}</strong>
      </div>
      <div class="arepo-kpi">
        <span class="arepo-kpi-label">E<sub>kin</sub> / E<sub>bind</sub></span>
        <strong class="arepo-kpi-val">${fmtFixed(s.kinetic_to_binding_ratio, 2)}</strong>
      </div>
      <div class="arepo-kpi">
        <span class="arepo-kpi-label">Ex-Situ Fraction f<sub>exsitu</sub></span>
        <strong class="arepo-kpi-val">${fmtPct(s.f_exsitu_final, 1)}</strong>
      </div>
      <div class="arepo-kpi">
        <span class="arepo-kpi-label">Galaxy State</span>
        <strong class="arepo-kpi-val">${escapeHtml(quenchLabel)}</strong>
      </div>
    `;

    const consEl = this.el.querySelector<HTMLElement>('[data-role="conservation-status"]');
    if (consEl) {
      // Claim conservation only when this run's own fraction sums check out.
      const conserved =
        Math.abs(s.mass_fraction_sum - 1) < 1e-9 && Math.abs(s.volume_fraction_sum - 1) < 1e-9;
      consEl.innerHTML = `${conserved ? 'Mass and volume fractions sum to 1 (1e-9)<br>' : ''}R<sub>200c</sub> = ${fmtFixed(s.r200_kpc, 1, ' kpc')}\u2003E<sub>kin</sub> = ${fmtSciHtml(s.e_kin_total_erg)} erg\u2003f<sub>gas</sub> = ${fmtPct(s.f_gas_final, 1)}`;
    }
  }

  private renderMergersTable(data: ArepoSublinkResponse): void {
    const tbody = this.el.querySelector<HTMLElement>('[data-role="mergers-body"]');
    if (!tbody) return;
    if (data.mergers.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5">No major or minor mergers along this MPB</td></tr>';
      return;
    }
    tbody.innerHTML = data.mergers
      .map(
        (m) => `
      <tr>
        <td>${fmtFixed(m.redshift, 2)}</td>
        <td>${fmtFixed(m.lookback_time_gyr, 2)}</td>
        <td><span class="arepo-badge arepo-badge-${escapeHtml(m.merger_class)}">${escapeHtml(m.merger_class)}</span></td>
        <td>${fmtFixed(m.mass_ratio, 2)}</td>
        <td>${fmtFixed(m.secondary_log10_mstar, 2)}</td>
      </tr>`,
      )
      .join('');
  }

  private renderExportPreview(): void {
    const pre = this.el.querySelector<HTMLElement>('[data-role="code-preview"]');
    if (!pre || !this.lastResponse) return;
    pre.textContent =
      this.activeExportTab === 'param'
        ? this.lastResponse.param_arepo_txt
        : this.lastResponse.run_sublink_py;
  }

  private drawActiveCanvas(): void {
    if (this.activeTab === 'lab') return;
    const canvas = this.el.querySelector<HTMLCanvasElement>('.arepo-canvas');
    if (!canvas || !this.lastResponse) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(320, Math.floor(rect.width));
    const height = Math.max(220, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const bg = isLight ? '#f8fafc' : '#0b101b';
    const grid = isLight ? 'rgba(15,23,42,0.10)' : 'rgba(148,163,184,0.14)';
    const text = isLight ? '#1e293b' : '#e2e8f0';
    const muted = isLight ? '#475569' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const pad = { left: 64, right: 66, top: 30, bottom: 44 };
    const pw = width - pad.left - pad.right;
    const ph = height - pad.top - pad.bottom;

    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.top + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + pw, y);
      ctx.stroke();
    }

    // Plot frame axes (left, bottom, right)
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top);
    ctx.lineTo(pad.left, pad.top + ph);
    ctx.lineTo(pad.left + pw, pad.top + ph);
    ctx.lineTo(pad.left + pw, pad.top);
    ctx.stroke();

    if (this.activeTab === 'voronoi') {
      this.drawVoronoiPlot(ctx, this.lastResponse, pad, pw, ph, text, muted);
    } else if (this.activeTab === 'smbh') {
      this.drawSmbhPlot(ctx, this.lastResponse, pad, pw, ph, text, muted);
    } else {
      this.drawMergerPlot(ctx, this.lastResponse, pad, pw, ph, text, muted);
    }
  }

  private drawAxisTicksAndLabels(
    ctx: CanvasRenderingContext2D,
    pad: { left: number; right: number; top: number; bottom: number },
    pw: number,
    ph: number,
    opts: {
      xTicks: Array<{ frac: number; label: string }>;
      leftTicks: Array<{ frac: number; label: string }>;
      rightTicks: Array<{ frac: number; label: string }>;
      leftLabel: string;
      rightLabel: string;
      muted: string;
      rightColor: string;
    },
  ): void {
    ctx.save();
    ctx.font = `10px ${UI_SANS}`;

    // X-axis numeric ticks
    ctx.fillStyle = opts.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const t of opts.xTicks) {
      const px = pad.left + t.frac * pw;
      ctx.fillText(t.label, px, pad.top + ph + 5);
    }

    // Left Y-axis numeric ticks
    ctx.fillStyle = opts.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const t of opts.leftTicks) {
      const py = pad.top + ph - t.frac * ph;
      ctx.fillText(t.label, pad.left - 6, py);
    }

    // Right Y-axis numeric ticks
    ctx.fillStyle = opts.rightColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const t of opts.rightTicks) {
      const py = pad.top + ph - t.frac * ph;
      ctx.fillText(t.label, pad.left + pw + 6, py);
    }

    // Rotated left Y-axis label
    ctx.save();
    ctx.translate(14, pad.top + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, opts.leftLabel, 0, 0, {
      color: opts.muted,
      align: 'center',
      baseline: 'middle',
    });
    ctx.restore();

    // Rotated right Y-axis label
    ctx.save();
    ctx.translate(pad.left + pw + pad.right - 12, pad.top + ph * 0.5);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, opts.rightLabel, 0, 0, {
      color: opts.rightColor,
      align: 'center',
      baseline: 'middle',
    });
    ctx.restore();

    ctx.restore();
  }

  private drawVoronoiPlot(
    ctx: CanvasRenderingContext2D,
    data: ArepoSublinkResponse,
    pad: { left: number; right: number; top: number; bottom: number },
    pw: number,
    ph: number,
    text: string,
    muted: string,
  ): void {
    const bins = data.voronoi_bins;
    if (bins.length < 2) return;
    const xMin = bins[0].log10_nh_cm3;
    const xMax = bins[bins.length - 1].log10_nh_cm3;
    const maxFrac = Math.max(
      ...bins.map((b) => Math.max(b.mass_fraction, b.volume_fraction)),
      0.05,
    );
    const xToPx = (x: number) => pad.left + ((x - xMin) / Math.max(xMax - xMin, 1e-6)) * pw;
    const yToPx = (f: number) => pad.top + ph - (f / (maxFrac * 1.12)) * ph;

    // Star-forming density threshold vertical marker (log10(0.106) = -0.975)
    const sfX = xToPx(Math.log10(0.106));
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(sfX, pad.top);
    ctx.lineTo(sfX, pad.top + ph);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `10px ${UI_SANS}`;
    drawMathText(ctx, 'n_{H,SF} = 0.106 cm^{-3}', Math.min(sfX + 4, pad.left + pw - 118), pad.top + 28, {
      color: '#f59e0b',
      align: 'left',
    });

    // Mass fraction curve
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    bins.forEach((b, idx) => {
      const px = xToPx(b.log10_nh_cm3);
      const py = yToPx(b.mass_fraction);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Volume fraction curve
    ctx.strokeStyle = '#a78bfa';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    bins.forEach((b, idx) => {
      const px = xToPx(b.log10_nh_cm3);
      const py = yToPx(b.volume_fraction);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Cell radius log10(R_cell / kpc) on right axis
    const rLogs = bins.map((b) => Math.log10(Math.max(b.cell_radius_kpc, 1e-5)));
    const rMin = Math.min(...rLogs);
    const rMax = Math.max(...rLogs);
    const rToPx = (rl: number) => pad.top + ph - ((rl - rMin) / Math.max(rMax - rMin, 1e-6)) * ph;
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([6, 3]);
    ctx.beginPath();
    bins.forEach((b, idx) => {
      const px = xToPx(b.log10_nh_cm3);
      const py = rToPx(Math.log10(Math.max(b.cell_radius_kpc, 1e-5)));
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    const yTop = maxFrac * 1.12;
    this.drawAxisTicksAndLabels(ctx, pad, pw, ph, {
      xTicks: [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
        frac,
        label: (xMin + frac * (xMax - xMin)).toFixed(1),
      })),
      leftTicks: [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
        frac,
        label: (frac * yTop).toFixed(2),
      })),
      rightTicks: [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
        frac,
        label: (rMin + frac * (rMax - rMin)).toFixed(1),
      })),
      leftLabel: 'Mass / Volume Fraction',
      rightLabel: 'log_{10}(R_{cell} / kpc)',
      muted,
      rightColor: '#34d399',
    });

    ctx.fillStyle = text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('AREPO Moving-Mesh Voronoi Distribution (Mass, Volume, Cell Radius)', pad.left, 16);
    ctx.fillStyle = muted;
    ctx.font = `10px ${UI_SANS}`;
    drawMathText(ctx, 'log_{10}(n_{H} / cm^{-3})', pad.left + pw * 0.42, pad.top + ph + 34, {
      color: muted,
      align: 'left',
    });
    this.drawWrappedLegend(
      ctx,
      [
        { label: 'Mass Fraction', color: '#38bdf8' },
        { label: 'Volume Fraction', color: '#a78bfa' },
        { label: 'Cell Radius (dashed)', color: '#34d399' },
      ],
      pad.left + 8,
      pad.top + 14,
      Math.max(pw - 12, 80),
    );
  }

  private drawSmbhPlot(
    ctx: CanvasRenderingContext2D,
    data: ArepoSublinkResponse,
    pad: { left: number; right: number; top: number; bottom: number },
    pw: number,
    ph: number,
    text: string,
    muted: string,
  ): void {
    const track = data.mpb_track;
    if (track.length < 2) return;
    const zMin = data.z_final;
    const zMax = data.z_start;
    // Plot high-z on left -> low-z on right (cosmic time flows left to right)
    const zToPx = (z: number) => pad.left + ((zMax - z) / Math.max(zMax - zMin, 1e-6)) * pw;

    const eLogs = track.flatMap((p) => [
      Math.log10(Math.max(p.e_therm_cum_erg, 1e52)),
      Math.log10(Math.max(p.e_kin_cum_erg, 1e52)),
      Math.log10(Math.max(p.e_bind_erg, 1e52)),
    ]);
    const eMin = Math.max(52, Math.floor(Math.min(...eLogs)));
    const eMax = Math.ceil(Math.max(...eLogs)) + 0.3;
    const eToPx = (logE: number) => pad.top + ph - ((logE - eMin) / Math.max(eMax - eMin, 1e-6)) * ph;

    const drawSeries = (getter: (p: SublinkMpbPoint) => number, color: string, dash: number[] = []) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.1;
      ctx.setLineDash(dash);
      ctx.beginPath();
      track.forEach((p, idx) => {
        const px = zToPx(p.redshift);
        const py = eToPx(Math.log10(Math.max(getter(p), 10 ** eMin)));
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    };

    drawSeries((p) => p.e_therm_cum_erg, '#f59e0b');
    drawSeries((p) => p.e_kin_cum_erg, '#ef4444');
    drawSeries((p) => p.e_bind_erg, '#94a3b8', [5, 4]);

    // Gas fraction f_gas overlaid on 0..1 right axis
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    track.forEach((p, idx) => {
      const px = zToPx(p.redshift);
      const py = pad.top + ph - Math.min(Math.max(p.f_gas, 0), 1) * ph;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    this.drawAxisTicksAndLabels(ctx, pad, pw, ph, {
      xTicks: [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
        frac,
        label: (zMax - frac * (zMax - zMin)).toFixed(1),
      })),
      leftTicks: [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
        frac,
        label: (eMin + frac * (eMax - eMin)).toFixed(1),
      })),
      rightTicks: [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
        frac,
        label: frac.toFixed(2),
      })),
      leftLabel: 'log_{10}(E / erg)',
      rightLabel: 'Gas Fraction f_{gas}',
      muted,
      rightColor: '#22d3ee',
    });

    ctx.fillStyle = text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('TNG SMBH Cumulative Energy Balance & Gas-Depletion Track', pad.left, 16);
    ctx.fillStyle = muted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.fillText(`Redshift z (${zMax.toFixed(1)} to ${zMin.toFixed(1)})`, pad.left + pw * 0.38, pad.top + ph + 34);
    this.drawWrappedLegend(
      ctx,
      [
        { label: 'Thermal E', color: '#f59e0b' },
        { label: 'Kinetic Wind E', color: '#ef4444' },
        { label: 'Binding E (dashed)', color: '#94a3b8' },
        { label: 'Gas Fraction', color: '#22d3ee' },
      ],
      pad.left + 8,
      pad.top + 14,
      Math.max(pw - 12, 80),
    );
  }

  private drawMergerPlot(
    ctx: CanvasRenderingContext2D,
    data: ArepoSublinkResponse,
    pad: { left: number; right: number; top: number; bottom: number },
    pw: number,
    ph: number,
    text: string,
    muted: string,
  ): void {
    const track = data.mpb_track;
    if (track.length < 2) return;
    const zMin = data.z_final;
    const zMax = data.z_start;
    const zToPx = (z: number) => pad.left + ((zMax - z) / Math.max(zMax - zMin, 1e-6)) * pw;

    const mMin = Math.min(...track.map((p) => p.log10_mstar_msun)) - 0.3;
    const mMax = Math.max(...track.map((p) => p.log10_m200_msun)) + 0.3;
    const mToPx = (m: number) => pad.top + ph - ((m - mMin) / Math.max(mMax - mMin, 1e-6)) * ph;

    // Halo mass M200c
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    track.forEach((p, idx) => {
      const px = zToPx(p.redshift);
      const py = mToPx(p.log10_m200_msun);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Stellar mass M*
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    track.forEach((p, idx) => {
      const px = zToPx(p.redshift);
      const py = mToPx(p.log10_mstar_msun);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Ex-situ fraction f_exsitu on 0..1 right axis
    ctx.strokeStyle = '#f472b6';
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    track.forEach((p, idx) => {
      const px = zToPx(p.redshift);
      const py = pad.top + ph - Math.min(Math.max(p.f_exsitu, 0), 1) * ph;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Merger event markers along M* curve
    for (const m of data.mergers) {
      const px = zToPx(m.redshift);
      const snap = Math.min(m.snapshot, track.length - 1);
      const py = mToPx(track[snap].log10_mstar_msun);
      ctx.fillStyle = m.merger_class === 'major' ? '#ef4444' : '#fbbf24';
      ctx.beginPath();
      ctx.arc(px, py, m.merger_class === 'major' ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    this.drawAxisTicksAndLabels(ctx, pad, pw, ph, {
      xTicks: [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
        frac,
        label: (zMax - frac * (zMax - zMin)).toFixed(1),
      })),
      leftTicks: [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
        frac,
        label: (mMin + frac * (mMax - mMin)).toFixed(1),
      })),
      rightTicks: [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
        frac,
        label: frac.toFixed(2),
      })),
      leftLabel: 'log_{10}(M / M_{sun})',
      rightLabel: 'Ex-Situ Fraction f_{exsitu}',
      muted,
      rightColor: '#f472b6',
    });

    ctx.fillStyle = text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('SubLink Main-Progenitor Branch & Ex-Situ Assembly', pad.left, 16);
    ctx.fillStyle = muted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.fillText(`Redshift z (${zMax.toFixed(1)} to ${zMin.toFixed(1)})`, pad.left + pw * 0.38, pad.top + ph + 34);
    this.drawWrappedLegend(
      ctx,
      [
        { label: 'M\u2082\u2080\u2080c', color: '#64748b' },
        { label: 'M* (MPB)', color: '#38bdf8' },
        { label: 'Ex-situ Fraction (0 to 1)', color: '#f472b6' },
      ],
      pad.left + 8,
      pad.top + 14,
      Math.max(pw - 12, 80),
    );
  }

  private drawWrappedLegend(
    ctx: CanvasRenderingContext2D,
    items: Array<{ label: string; color: string }>,
    startX: number,
    startY: number,
    maxWidth: number,
  ): void {
    const gap = 14;
    const lineHeight = 14;
    let x = startX;
    let y = startY;
    for (const item of items) {
      const measured = ctx.measureText(item.label).width;
      const itemWidth = Number.isFinite(measured) && measured > 0 ? measured : item.label.length * 6;
      if (x > startX && x + itemWidth > startX + maxWidth) {
        x = startX;
        y += lineHeight;
      }
      ctx.fillStyle = item.color;
      ctx.fillText(item.label, x, y);
      x += itemWidth + gap;
    }
  }

  private downloadTextFile(filename: string, content: string | undefined): void {
    if (!content) return;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, filename);
    this.opts.onNotify?.(`Exported ${filename}`, 'Ready for external AREPO / SubLink run');
  }

  private async copyBibtex(): Promise<void> {
    const bib = this.lastResponse?.bibtex;
    if (!bib) return;
    try {
      await navigator.clipboard.writeText(bib);
      this.opts.onNotify?.('Copied BibTeX', 'Springel+10, Rodriguez-Gomez+15, Weinberger+17, Nelson+19');
    } catch {
      this.opts.onNotify?.('Clipboard unavailable', 'Select and copy BibTeX manually');
    }
  }
}
