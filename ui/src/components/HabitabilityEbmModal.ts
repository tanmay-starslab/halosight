import '../styles/habitability-ebm-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { downloadTextFile as triggerDownload } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme, type PlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { safeFixed } from '../utils/safeFormat';
export type HabitabilityTabId = 'hz' | 'snowball' | 'seasonal' | 'benchmarks';
export type HabitabilityPresetId =
  | 'earth_modern'
  | 'trappist1e'
  | 'proxima_cen_b'
  | 'kepler_186f'
  | 'toi_700d';
export type EbmStartStateId = 'warm' | 'cold';

interface HabitabilityPresetSpec {
  id: HabitabilityPresetId;
  name: string;
  short_label: string;
  spectral_type: string;
  t_eff_k: number;
  l_star_lsun: number;
  m_star_msun: number;
  semi_major_axis_au: number;
  eccentricity: number;
  obliquity_deg: number;
  planet_mass_mearth: number;
  planet_radius_rearth: number;
  pco2_bar: number;
  diffusion_w_m2_k: number;
  tidal_q: number;
  age_gyr: number;
  reference: string;
  notes: string;
}

interface KopparapuHzBoundaries {
  t_eff_k: number;
  l_star_lsun: number;
  s_recent_venus: number;
  s_runaway_gh: number;
  s_moist_gh: number;
  s_max_gh: number;
  s_early_mars: number;
  d_recent_venus_au: number;
  d_runaway_gh_au: number;
  d_moist_gh_au: number;
  d_max_gh_au: number;
  d_early_mars_au: number;
}

interface HzBoundaryCurvePoint {
  t_eff_k: number;
  s_recent_venus: number;
  s_runaway_gh: number;
  s_moist_gh: number;
  s_max_gh: number;
  s_early_mars: number;
}

interface HzReferencePlanet {
  id: string;
  name: string;
  category: string;
  t_eff_k: number;
  s_earth: number;
  semi_major_axis_au: number;
  m_star_msun: number;
  tau_lock_gyr: number;
  esi: number;
}

interface EbmLatitudeBand {
  lat_deg: number;
  sin_lat: number;
  weight: number;
  insolation_w_m2: number;
  t_warm_k: number;
  t_cold_k: number;
  t_active_k: number;
  albedo_active: number;
  absorbed_w_m2: number;
  olr_w_m2: number;
  meridional_div_w_m2: number;
  is_habitable: boolean;
  is_ice_covered: boolean;
}

interface HysteresisPoint {
  s_earth: number;
  t_warm_k: number;
  t_cold_k: number;
  f_hab_warm: number;
  f_hab_cold: number;
  ice_lat_warm_deg: number;
  ice_lat_cold_deg: number;
}

interface SeasonalHeatmap {
  n_lat: number;
  n_season: number;
  lat_deg: number[];
  season_phase: number[];
  temp_k: number[];
  t_min_k: number;
  t_max_k: number;
  seasonal_swing_k: number;
}

interface TidalLockCurvePoint {
  m_star_msun: number;
  t_eff_k: number;
  l_star_lsun: number;
  d_inner_au: number;
  d_mid_au: number;
  d_outer_au: number;
  tau_inner_gyr: number;
  tau_mid_gyr: number;
  tau_outer_gyr: number;
}

interface EsiBreakdown {
  esi_total: number;
  esi_interior: number;
  esi_surface: number;
  bulk_density_earth: number;
  escape_velocity_earth: number;
  surface_gravity_g: number;
}

interface HabitabilityBenchmarkRow {
  preset_id: HabitabilityPresetId;
  name: string;
  spectral_type: string;
  t_eff_k: number;
  semi_major_axis_au: number;
  s_earth: number;
  pco2_bar: number;
  hz_status: string;
  t_global_k: number;
  f_hab: number;
  ice_lat_deg: number;
  tau_lock_gyr: number;
  is_tidally_locked: boolean;
  esi: number;
  habitability_verdict: string;
  reference: string;
}

interface HabitabilityBibtexRef {
  key: string;
  citation: string;
  bibtex: string;
}

interface HabitabilityBenchmarksBundle {
  presets: HabitabilityPresetSpec[];
  reference_planets: HzReferencePlanet[];
  hz_curves: HzBoundaryCurvePoint[];
  tidal_curves: TidalLockCurvePoint[];
  bibtex_refs: HabitabilityBibtexRef[];
}

interface HabitabilityResult {
  preset_id: HabitabilityPresetId;
  preset_name: string;
  spectral_type: string;
  t_eff_k: number;
  l_star_lsun: number;
  m_star_msun: number;
  semi_major_axis_au: number;
  orbital_period_days: number;
  eccentricity: number;
  obliquity_deg: number;
  planet_mass_mearth: number;
  planet_radius_rearth: number;
  pco2_bar: number;
  diffusion_w_m2_k: number;
  tidal_q: number;
  start_state: EbmStartStateId;
  s_circ_earth: number;
  s_eff_earth: number;
  t_eq_k: number;
  hz_boundaries: KopparapuHzBoundaries;
  hz_status: string;
  hz_in_conservative: boolean;
  hz_in_optimistic: boolean;
  albedo_ocean_eff: number;
  albedo_ice_eff: number;
  olr_a_eff_w_m2: number;
  co2_forcing_w_m2: number;
  t_global_active_k: number;
  t_global_warm_k: number;
  t_global_cold_k: number;
  t_equator_k: number;
  t_pole_k: number;
  bond_albedo_active: number;
  f_hab_active: number;
  f_hab_warm: number;
  f_hab_cold: number;
  ice_lat_active_deg: number;
  ice_lat_warm_deg: number;
  climate_state: string;
  is_bistable: boolean;
  s_freeze_earth: number;
  s_melt_earth: number;
  hysteresis_width_s: number;
  tau_lock_gyr: number;
  tau_lock_myr: number;
  is_tidally_locked: boolean;
  tidal_regime: string;
  esi: EsiBreakdown;
  habitability_verdict: string;
  latitude_bands: EbmLatitudeBand[];
  hysteresis_curve: HysteresisPoint[];
  seasonal_heatmap: SeasonalHeatmap;
  hz_curves: HzBoundaryCurvePoint[];
  reference_planets: HzReferencePlanet[];
  tidal_curves: TidalLockCurvePoint[];
  benchmark_scorecard: HabitabilityBenchmarkRow[];
  elapsed_ms: number;
}

export interface HabitabilityEbmModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
function prepCanvas(
  canvas: HTMLCanvasElement | null | undefined,
): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width < 12 ||
    rect.height < 12
  ) {
    return null;
  }
  const rawDpr = window.devicePixelRatio;
  const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(rawDpr, 2) : 1;
  const pw = Math.round(rect.width * dpr);
  const ph = Math.round(rect.height * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: rect.width, h: rect.height };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outerR: number,
  innerR: number,
): void {
  let rot = (Math.PI / 2) * 3;
  const step = Math.PI / spikes;
  ctx.beginPath();
  ctx.moveTo(cx, cy - outerR);
  for (let i = 0; i < spikes; i++) {
    ctx.lineTo(cx + Math.cos(rot) * outerR, cy + Math.sin(rot) * outerR);
    rot += step;
    ctx.lineTo(cx + Math.cos(rot) * innerR, cy + Math.sin(rot) * innerR);
    rot += step;
  }
  ctx.closePath();
}

function drawLegendBox(
  ctx: CanvasRenderingContext2D,
  th: PlotTheme,
  x: number,
  y: number,
  items: { label: string; color: string; dashed?: boolean; marker?: 'circle' | 'star' | 'box' }[],
): void {
  ctx.save();
  ctx.font = `500 10.5px ${UI_SANS}`;
  const lineH = 16;
  const padX = 8;
  const padY = 6;
  let maxTextW = 0;
  for (const it of items) {
    maxTextW = Math.max(maxTextW, ctx.measureText(it.label).width);
  }
  const boxW = padX * 2 + 22 + maxTextW;
  const boxH = padY * 2 + items.length * lineH;

  ctx.fillStyle = th.isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(16, 18, 22, 0.88)';
  ctx.strokeStyle = th.border;
  ctx.lineWidth = 1;
  drawRoundedRect(ctx, x, y, boxW, boxH, 6);
  ctx.fill();
  ctx.stroke();

  items.forEach((it, idx) => {
    const cy = y + padY + idx * lineH + lineH * 0.5;
    ctx.strokeStyle = it.color;
    ctx.fillStyle = it.color;
    if (it.marker === 'star') {
      drawStar(ctx, x + padX + 7, cy, 5, 5, 2.3);
      ctx.fill();
    } else if (it.marker === 'circle') {
      ctx.beginPath();
      ctx.arc(x + padX + 7, cy, 3.4, 0, Math.PI * 2);
      ctx.fill();
    } else if (it.marker === 'box') {
      ctx.globalAlpha = 0.28;
      ctx.fillRect(x + padX + 1, cy - 4, 13, 8);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + padX + 1, cy - 4, 13, 8);
    } else {
      ctx.lineWidth = 2;
      ctx.setLineDash(it.dashed ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(x + padX, cy);
      ctx.lineTo(x + padX + 15, cy);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = th.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(it.label, x + padX + 20, cy);
  });
  ctx.restore();
}

function fmtSuperExp(exp: number): string {
  if (!Number.isFinite(exp)) return '--';
  const map: Record<string, string> = {
    '-': '\u207b',
    '0': '\u2070',
    '1': '\u00b9',
    '2': '\u00b2',
    '3': '\u00b3',
    '4': '\u2074',
    '5': '\u2075',
    '6': '\u2076',
    '7': '\u2077',
    '8': '\u2078',
    '9': '\u2079',
  };
  return `10${String(Math.round(exp))
    .split('')
    .map((c) => map[c] ?? c)
    .join('')}`;
}

function fmtTauLock(tauGyr: number): string {
  if (!Number.isFinite(tauGyr) || tauGyr < 0) return 'N/A';
  if (tauGyr < 1e-3) return `${(tauGyr * 1e6).toFixed(1)} kyr`;
  if (tauGyr < 1.0) return `${(tauGyr * 1000.0).toFixed(tauGyr < 0.01 ? 2 : 1)} Myr`;
  if (tauGyr < 100.0) return `${tauGyr.toFixed(2)} Gyr`;
  return `${tauGyr.toFixed(0)} Gyr`;
}

function fmtPco2(bar: number): string {
  if (!Number.isFinite(bar) || bar <= 0) return '--';
  if (bar < 0.005) return `${Math.round(bar * 1e6)} ppm`;
  if (bar < 0.1) return `${(bar * 1000).toFixed(1)} mbar`;
  return `${bar.toFixed(2)} bar`;
}

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function formatErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += raw[i];
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return 'Request failed';
  return trimmed.length > 180 ? `${trimmed.slice(0, 177)}...` : trimmed;
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

const PARAM_BOUNDS: Readonly<Record<string, readonly [number, number]>> = {
  tEff: [2500, 7200],
  logL: [-3.5, 1.0],
  logA: [-1.7, 0.4],
  obliquity: [0, 90],
  ecc: [0, 0.4],
  logPco2: [-4.0, 1.0],
  diffusion: [0.1, 1.2],
  tidalQ: [10, 500],
};

function isHabTabId(value: string | undefined): value is HabitabilityTabId {
  return value === 'hz' || value === 'snowball' || value === 'seasonal' || value === 'benchmarks';
}

function isHabPresetId(value: string | undefined): value is HabitabilityPresetId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, value);
}

function climateTempColor(tempK: number): [number, number, number] {
  // Perceptual ice-blue (<268 K) -> ocean-teal (273-295 K) -> amber (315 K) -> crimson (>345 K)
  const stops: [number, [number, number, number]][] = [
    [200, [24, 34, 88]],
    [245, [48, 98, 178]],
    [268, [120, 198, 240]],
    [274, [38, 152, 160]],
    [292, [58, 186, 128]],
    [310, [238, 188, 72]],
    [332, [235, 108, 52]],
    [365, [178, 28, 56]],
  ];
  if (!Number.isFinite(tempK) || tempK <= stops[0][0]) return stops[0][1];
  const last = stops[stops.length - 1];
  if (tempK >= last[0]) return last[1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (tempK >= t0 && tempK <= t1) {
      const f = (tempK - t0) / Math.max(t1 - t0, 1e-6);
      return [
        Math.round(c0[0] + f * (c1[0] - c0[0])),
        Math.round(c0[1] + f * (c1[1] - c0[1])),
        Math.round(c0[2] + f * (c1[2] - c0[2])),
      ];
    }
  }
  return last[1];
}

interface PresetParams {
  t_eff_k: number;
  l_star_lsun: number;
  m_star_msun: number;
  semi_major_axis_au: number;
  eccentricity: number;
  obliquity_deg: number;
  planet_mass_mearth: number;
  planet_radius_rearth: number;
  pco2_bar: number;
  diffusion_w_m2_k: number;
  tidal_q: number;
}

const PRESET_DEFAULTS: Record<HabitabilityPresetId, PresetParams> = {
  earth_modern: {
    t_eff_k: 5778.0,
    l_star_lsun: 1.0,
    m_star_msun: 1.0,
    semi_major_axis_au: 1.0,
    eccentricity: 0.0167,
    obliquity_deg: 23.44,
    planet_mass_mearth: 1.0,
    planet_radius_rearth: 1.0,
    pco2_bar: 0.0004,
    diffusion_w_m2_k: 0.44,
    tidal_q: 100.0,
  },
  trappist1e: {
    t_eff_k: 2566.0,
    l_star_lsun: 0.000553,
    m_star_msun: 0.0898,
    semi_major_axis_au: 0.02925,
    eccentricity: 0.0051,
    obliquity_deg: 0.5,
    planet_mass_mearth: 0.692,
    planet_radius_rearth: 0.92,
    pco2_bar: 1.0,
    diffusion_w_m2_k: 0.5,
    tidal_q: 100.0,
  },
  proxima_cen_b: {
    t_eff_k: 3042.0,
    l_star_lsun: 0.00155,
    m_star_msun: 0.1221,
    semi_major_axis_au: 0.04856,
    eccentricity: 0.02,
    obliquity_deg: 1.0,
    planet_mass_mearth: 1.07,
    planet_radius_rearth: 1.08,
    pco2_bar: 0.5,
    diffusion_w_m2_k: 0.48,
    tidal_q: 100.0,
  },
  kepler_186f: {
    t_eff_k: 3755.0,
    l_star_lsun: 0.059,
    m_star_msun: 0.544,
    semi_major_axis_au: 0.432,
    eccentricity: 0.04,
    obliquity_deg: 10.0,
    planet_mass_mearth: 1.44,
    planet_radius_rearth: 1.17,
    pco2_bar: 5.0,
    diffusion_w_m2_k: 0.44,
    tidal_q: 100.0,
  },
  toi_700d: {
    t_eff_k: 3480.0,
    l_star_lsun: 0.023,
    m_star_msun: 0.415,
    semi_major_axis_au: 0.1633,
    eccentricity: 0.032,
    obliquity_deg: 2.0,
    planet_mass_mearth: 1.57,
    planet_radius_rearth: 1.144,
    pco2_bar: 0.1,
    diffusion_w_m2_k: 0.46,
    tidal_q: 100.0,
  },
};

export class HabitabilityEbmModal {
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
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: HabitabilityTabId = 'hz';

  private preset: HabitabilityPresetId = 'earth_modern';
  private tEffK = 5778.0;
  private logLStar = 0.0;
  private mStarMsun = 1.0;
  private logAxisAu = 0.0;
  private eccentricity = 0.0167;
  private obliquityDeg = 23.44;
  private planetMass = 1.0;
  private planetRadius = 1.0;
  private logPco2Bar = Math.log10(0.0004);
  private diffusionD = 0.44;
  private tidalQ = 100.0;
  private startState: EbmStartStateId = 'warm';

  private showRefPlanets = true;
  private showColdOverlay = true;
  private showFreezeContour = true;

  private data: HabitabilityResult | null = null;
  private benchmarks: HabitabilityBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private startStateSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;

  private hzCanvas!: HTMLCanvasElement;
  private latTempCanvas!: HTMLCanvasElement;
  private hystCanvas!: HTMLCanvasElement;
  private fluxCanvas!: HTMLCanvasElement;
  private seasonCanvas!: HTMLCanvasElement;
  private tidalCanvas!: HTMLCanvasElement;

  private benchBodyEl!: HTMLElement;
  private esiCardEl!: HTMLElement;
  private refsCardEl!: HTMLElement;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private benchAbortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private drawRafId: number | null = null;
  private resizeRafId: number | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: HabitabilityEbmModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop hab-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.renderActiveTabVisuals();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(): void {
    if (this.openFlag) return;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.attachResizeObserver();
    if (!this.benchmarks) {
      void this.loadBenchmarks();
    }
    void this.fetchAnalysis();
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.cancelPendingRequests();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.detachResizeObserver();
    this.opts.onClose?.();
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.openFlag = false;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this.unsubStore?.();
    this.unsubStore = null;
  }

  dispose(): void {
    this.destroy();
  }

  private scheduleDraw(): void {
    if (this.drawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawRafId);
      this.drawRafId = null;
    }
    if (typeof requestAnimationFrame !== 'function') {
      this.renderActiveTabVisuals();
      return;
    }
    this.drawRafId = requestAnimationFrame(() => {
      this.drawRafId = null;
      this.renderActiveTabVisuals();
    });
  }

  private cancelPendingRequests(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    if (this.drawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawRafId);
      this.drawRafId = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.benchAbortCtrl?.abort();
    this.benchAbortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq += 1;
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="hab-card" role="dialog" aria-modal="true" aria-label="Habitable Zones, 1D Climate EBM and Snowball Lab" tabindex="-1">
        <div class="hab-header">
          <div class="hab-header-left">
            <span class="hab-header-icon" aria-hidden="true">${iconSvg('star', 14)}</span>
            <h2 class="hab-title">Habitable Zones, 1D Climate EBM &amp; Snowball Lab</h2>
            <span class="hab-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="hab-header-controls">
            <div class="hab-select-wrap">
              <label class="hab-ctrl-label" for="hab-preset-select">Planet</label>
              <select id="hab-preset-select" class="hab-select" data-cursor="pointer" data-slot="preset-select">
                <option value="earth_modern">Earth (1.00 AU, G2V)</option>
                <option value="trappist1e">TRAPPIST-1e (0.029 AU, M8V)</option>
                <option value="proxima_cen_b">Proxima Centauri b (0.049 AU, M5.5V)</option>
                <option value="kepler_186f">Kepler-186f (0.432 AU, M1V)</option>
                <option value="toi_700d">TOI-700 d (0.163 AU, M2V)</option>
              </select>
            </div>
            <button class="hab-btn" type="button" data-cursor="pointer" data-action="export-csv" data-tooltip="Download 1D climate EBM latitude bands and hysteresis table as CSV">CSV</button>
            <button class="hab-btn" type="button" data-cursor="pointer" data-action="export-latex" data-tooltip="Download ApJ deluxetable* LaTeX habitability scorecard">ApJ LaTeX</button>
            <button class="hab-btn" type="button" data-cursor="pointer" data-action="export-bibtex" data-tooltip="Download ADS BibTeX references">BibTeX</button>
            <button class="hab-btn" type="button" data-cursor="pointer" data-action="reset" data-tooltip="Reset sliders to active planet preset">Reset</button>
            <button class="hab-close-btn" type="button" data-cursor="pointer" data-action="close" aria-label="Close Lab">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="hab-tabs" role="tablist" aria-label="Planetary Habitability and Climate Views">
          <button id="hab-tab-hz" class="hab-tab-btn active" type="button" role="tab" tabindex="0" aria-selected="true" aria-controls="hab-panel-hz" data-cursor="pointer" data-tab="hz">
            1. Kopparapu+13 Habitable Zone &amp; Planets
          </button>
          <button id="hab-tab-snowball" class="hab-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" aria-controls="hab-panel-snowball" data-cursor="pointer" data-tab="snowball">
            2. Snowball Earth Hysteresis &amp; Bifurcation
          </button>
          <button id="hab-tab-seasonal" class="hab-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" aria-controls="hab-panel-seasonal" data-cursor="pointer" data-tab="seasonal">
            3. Seasonal Obliquity &amp; Tidal-Locking Map
          </button>
          <button id="hab-tab-benchmarks" class="hab-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" aria-controls="hab-panel-benchmarks" data-cursor="pointer" data-tab="benchmarks">
            4. Habitability Benchmarks &amp; ESI Scorecard
          </button>
        </div>

        <div class="hab-body">
          <aside class="hab-sidebar" aria-label="Host Star, Orbital, and Climate Parameters">
            <div class="hab-section-head">Host Star &amp; Orbital Geometry</div>

            <div class="hab-slider-row">
              <div class="hab-slider-head">
                <span>Stellar T<sub>eff</sub></span>
                <span class="mono" data-val="tEff">5778 K</span>
              </div>
              <input type="range" data-cursor="pointer" min="2500" max="7200" step="20" value="5778" data-param="tEff" aria-label="Host Star Effective Temperature" />
            </div>

            <div class="hab-slider-row">
              <div class="hab-slider-head">
                <span>Luminosity log<sub>10</sub>(L / L<sub>&#9737;</sub>)</span>
                <span class="mono" data-val="logL">0.00 dex</span>
              </div>
              <input type="range" data-cursor="pointer" min="-3.5" max="1.0" step="0.02" value="0.0" data-param="logL" aria-label="Log10 Stellar Luminosity" />
            </div>

            <div class="hab-slider-row">
              <div class="hab-slider-head">
                <span>Semi-Major Axis a</span>
                <span class="mono" data-val="logA">1.000 AU</span>
              </div>
              <input type="range" data-cursor="pointer" min="-1.70" max="0.40" step="0.005" value="0.0" data-param="logA" aria-label="Log10 Orbital Semi-Major Axis" />
            </div>

            <div class="hab-slider-row">
              <div class="hab-slider-head">
                <span>Axial Obliquity &#952;<sub>obl</sub></span>
                <span class="mono" data-val="obliquity">23.4&deg;</span>
              </div>
              <input type="range" data-cursor="pointer" min="0" max="90" step="0.5" value="23.44" data-param="obliquity" aria-label="Planetary Axial Obliquity" />
            </div>

            <div class="hab-slider-row">
              <div class="hab-slider-head">
                <span>Eccentricity e</span>
                <span class="mono" data-val="ecc">0.017</span>
              </div>
              <input type="range" data-cursor="pointer" min="0" max="0.40" step="0.005" value="0.0167" data-param="ecc" aria-label="Orbital Eccentricity" />
            </div>

            <div class="hab-section-head">1D Climate EBM &amp; Atmosphere</div>

            <div class="hab-slider-row">
              <div class="hab-slider-head">
                <span>Greenhouse pCO<sub>2</sub></span>
                <span class="mono" data-val="logPco2">400 ppm</span>
              </div>
              <input type="range" data-cursor="pointer" min="-4.0" max="1.0" step="0.05" value="-3.3979" data-param="logPco2" aria-label="Log10 Atmospheric CO2 Partial Pressure" />
            </div>

            <div class="hab-slider-row">
              <div class="hab-slider-head">
                <span>Heat Diffusion D</span>
                <span class="mono" data-val="diffusion">0.44 W m<sup>-2</sup> K<sup>-1</sup></span>
              </div>
              <input type="range" data-cursor="pointer" min="0.10" max="1.20" step="0.02" value="0.44" data-param="diffusion" aria-label="Meridional Heat Diffusion Coefficient" />
            </div>

            <div class="hab-slider-row">
              <div class="hab-slider-head">
                <span>Tidal Factor Q<sub>p</sub></span>
                <span class="mono" data-val="tidalQ">100</span>
              </div>
              <input type="range" data-cursor="pointer" min="10" max="500" step="10" value="100" data-param="tidalQ" aria-label="Planetary Tidal Dissipation Factor" />
            </div>

            <div class="hab-field-row">
              <label class="hab-field-label" for="hab-start-state">Initial Climate Branch</label>
              <select id="hab-start-state" class="hab-select hab-select-full" data-cursor="pointer" data-slot="start-state">
                <option value="warm">Warm-Start (Temperate Ocean)</option>
                <option value="cold">Cold-Start (Snowball Glaciation)</option>
              </select>
            </div>

            <div class="hab-toggles">
              <label class="hab-check" data-cursor="pointer">
                <input type="checkbox" data-cursor="pointer" checked data-toggle="ref-planets" />
                <span>Overlay Solar System &amp; Exoplanets</span>
              </label>
              <label class="hab-check" data-cursor="pointer">
                <input type="checkbox" data-cursor="pointer" checked data-toggle="cold-overlay" />
                <span>Show Warm vs. Cold Branch Profile</span>
              </label>
              <label class="hab-check" data-cursor="pointer">
                <input type="checkbox" data-cursor="pointer" checked data-toggle="freeze-contour" />
                <span>Show 273 K Freezing Contour</span>
              </label>
            </div>

            <div class="hab-physics-box">
              <div class="hab-physics-title">1D Radiative-Diffusive Climate Engine</div>
              <div class="hab-physics-line">Kopparapu+13/14 4th-order S<sub>eff</sub>(T<sub>eff</sub>) HZ limits across 2600 to 7200 K.</div>
              <div class="hab-physics-line">48-band finite-volume implicit Budyko-Sellers-North EBM PDE with smooth ice-albedo feedback &amp; CO<sub>2</sub> OLR forcing.</div>
            </div>
          </aside>

          <main class="hab-main">
            <div class="hab-kpi-strip" data-slot="kpi-strip"></div>

            <section id="hab-panel-hz" class="hab-panel active" role="tabpanel" aria-labelledby="hab-tab-hz" data-panel="hz">
              <div class="hab-grid-2">
                <div class="hab-canvas-card">
                  <div class="hab-card-head">
                    <span class="hab-card-title">Kopparapu+13 Habitable Zone (T<sub>eff</sub> vs. Instellation S / S<sub>&#8853;</sub>)</span>
                    <span class="hab-badge mono" data-slot="badge-hz">Conservative HZ</span>
                  </div>
                  <div class="hab-canvas-wrap hab-tall-wrap">
                    <canvas role="img" class="hab-canvas" data-cursor="crosshair" data-canvas="hz" aria-label="Habitability Ebm hz plot"></canvas>
                  </div>
                </div>
                <div class="hab-canvas-card">
                  <div class="hab-card-head">
                    <span class="hab-card-title">1D EBM Surface Temperature T(&#966;) &amp; Ice Caps</span>
                    <span class="hab-badge mono" data-slot="badge-lat">48 Bands</span>
                  </div>
                  <div class="hab-canvas-wrap hab-tall-wrap">
                    <canvas role="img" class="hab-canvas" data-cursor="crosshair" data-canvas="lat-temp" aria-label="Habitability Ebm lat temp plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <section id="hab-panel-snowball" class="hab-panel" role="tabpanel" aria-labelledby="hab-tab-snowball" data-panel="snowball">
              <div class="hab-grid-2">
                <div class="hab-canvas-card">
                  <div class="hab-card-head">
                    <span class="hab-card-title">Snowball Hysteresis Bifurcation T<sub>global</sub>(S / S<sub>&#8853;</sub>)</span>
                    <span class="hab-badge mono" data-slot="badge-hyst">Bistable Loop</span>
                  </div>
                  <div class="hab-canvas-wrap hab-tall-wrap">
                    <canvas role="img" class="hab-canvas" data-cursor="crosshair" data-canvas="hyst" aria-label="Habitability Ebm hyst plot"></canvas>
                  </div>
                </div>
                <div class="hab-canvas-card">
                  <div class="hab-card-head">
                    <span class="hab-card-title">Albedo &#945;(&#966;) &amp; Absorbed vs. OLR Flux Balance</span>
                    <span class="hab-badge mono" data-slot="badge-flux">Energy Balance</span>
                  </div>
                  <div class="hab-canvas-wrap hab-tall-wrap">
                    <canvas role="img" class="hab-canvas" data-cursor="crosshair" data-canvas="flux" aria-label="Habitability Ebm flux plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <section id="hab-panel-seasonal" class="hab-panel" role="tabpanel" aria-labelledby="hab-tab-seasonal" data-panel="seasonal">
              <div class="hab-grid-2">
                <div class="hab-canvas-card">
                  <div class="hab-card-head">
                    <span class="hab-card-title">2D Seasonal Temperature Map T(&#966;, t / P<sub>orb</sub>)</span>
                    <span class="hab-badge mono" data-slot="badge-season">48 x 24 PDE</span>
                  </div>
                  <div class="hab-canvas-wrap hab-tall-wrap">
                    <canvas role="img" class="hab-canvas" data-cursor="crosshair" data-canvas="season" aria-label="Habitability Ebm season plot"></canvas>
                  </div>
                </div>
                <div class="hab-canvas-card">
                  <div class="hab-card-head">
                    <span class="hab-card-title">Tidal-Locking Timescale &#964;<sub>lock</sub> vs. Stellar Mass M<sub>&#9733;</sub></span>
                    <span class="hab-badge mono" data-slot="badge-tidal">M-Dwarf Wall</span>
                  </div>
                  <div class="hab-canvas-wrap hab-tall-wrap">
                    <canvas role="img" class="hab-canvas" data-cursor="crosshair" data-canvas="tidal" aria-label="Habitability Ebm tidal plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <section id="hab-panel-benchmarks" class="hab-panel" role="tabpanel" aria-labelledby="hab-tab-benchmarks" data-panel="benchmarks">
              <div class="hab-table-card">
                <div class="hab-card-head">
                  <span class="hab-card-title">Curated Habitable-Zone Exoplanets &amp; Earth Similarity Index (Click Row to Load)</span>
                  <span class="hab-badge mono">5 Benchmarks</span>
                </div>
                <div class="hab-table-scroll">
                  <table class="hab-table">
                    <thead>
                      <tr>
                        <th>Planet</th>
                        <th>SpT</th>
                        <th>a (AU)</th>
                        <th>S / S<sub>&#8853;</sub></th>
                        <th>pCO<sub>2</sub></th>
                        <th>HZ Classification</th>
                        <th>T<sub>global</sub> (K)</th>
                        <th>f<sub>hab</sub></th>
                        <th>&#966;<sub>ice</sub></th>
                        <th>&#964;<sub>lock</sub></th>
                        <th>ESI</th>
                        <th>Verdict</th>
                      </tr>
                    </thead>
                    <tbody data-slot="bench-body"></tbody>
                  </table>
                </div>
              </div>

              <div class="hab-grid-2">
                <div class="hab-diag-card" data-slot="esi-card"></div>
                <div class="hab-diag-card" data-slot="refs-card"></div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]') as HTMLElement;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]') as HTMLSelectElement;
    this.startStateSelect = this.el.querySelector('[data-slot="start-state"]') as HTMLSelectElement;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]') as HTMLElement;

    this.hzCanvas = this.el.querySelector('[data-canvas="hz"]') as HTMLCanvasElement;
    this.latTempCanvas = this.el.querySelector('[data-canvas="lat-temp"]') as HTMLCanvasElement;
    this.hystCanvas = this.el.querySelector('[data-canvas="hyst"]') as HTMLCanvasElement;
    this.fluxCanvas = this.el.querySelector('[data-canvas="flux"]') as HTMLCanvasElement;
    this.seasonCanvas = this.el.querySelector('[data-canvas="season"]') as HTMLCanvasElement;
    this.tidalCanvas = this.el.querySelector('[data-canvas="tidal"]') as HTMLCanvasElement;

    this.benchBodyEl = this.el.querySelector('[data-slot="bench-body"]') as HTMLElement;
    this.esiCardEl = this.el.querySelector('[data-slot="esi-card"]') as HTMLElement;
    this.refsCardEl = this.el.querySelector('[data-slot="refs-card"]') as HTMLElement;
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    this.kpiStripEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
      label: 'Loading 1D climate EBM KPI metrics',
      cards: [{ titleWidth: 44, lineWidths: [82, 60], compact: true }],
    })}</div>`;
    this.benchBodyEl.innerHTML = `<tr><td colspan="12">${renderSkeletonLines({
      label: 'Loading habitable-zone exoplanet benchmarks',
      widths: [60, 86, 70],
      includeTitle: true,
      compact: true,
    })}</td></tr>`;
    this.esiCardEl.innerHTML = renderSkeletonLines({
      label: 'Loading Earth Similarity Index breakdown',
      widths: [54, 82, 68, 76],
      includeTitle: true,
      compact: true,
    });
    this.refsCardEl.innerHTML = renderSkeletonLines({
      label: 'Loading astrophysical habitability literature citations',
      widths: [60, 88, 72],
      includeTitle: true,
      compact: true,
    });
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="reset"]')?.addEventListener('click', () => {
      this.applyPreset(this.preset);
      this.scheduleFetch(0);
    });
    this.el
      .querySelector('[data-action="export-csv"]')
      ?.addEventListener('click', () => void this.handleExport('csv'));
    this.el
      .querySelector('[data-action="export-latex"]')
      ?.addEventListener('click', () => void this.handleExport('latex'));
    this.el
      .querySelector('[data-action="export-bibtex"]')
      ?.addEventListener('click', () => void this.handleExport('bibtex'));

    this.presetSelect?.addEventListener('change', () => {
      const next = this.presetSelect.value;
      if (!isHabPresetId(next)) return;
      this.applyPreset(next);
      this.scheduleFetch(0);
    });

    this.startStateSelect?.addEventListener('change', () => {
      const next = this.startStateSelect.value;
      if (next !== 'warm' && next !== 'cold') return;
      this.startState = next;
      this.scheduleFetch(0);
    });

    this.el.querySelectorAll<HTMLButtonElement>('.hab-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        if (!isHabTabId(tab) || tab === this.activeTab) return;
        this.activeTab = tab;
        syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('.hab-tab-btn')), (b) => b.dataset.tab === tab);
        this.el.querySelectorAll<HTMLElement>('.hab-panel').forEach((p) => {
          p.classList.toggle('active', p.dataset.panel === tab);
        });
        uisfx.play('click');
        this.scheduleDraw();
      });
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-param]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const p = inp.dataset.param;
        if (!p) return;
        const raw = Number(inp.value);
        if (!Number.isFinite(raw)) return;
        const bounds = PARAM_BOUNDS[p];
        const v = bounds ? clampFinite(raw, bounds[0], bounds[1], bounds[0]) : raw;
        if (v !== raw) inp.value = String(v);
        if (p === 'tEff') this.tEffK = v;
        else if (p === 'logL') this.logLStar = v;
        else if (p === 'logA') this.logAxisAu = v;
        else if (p === 'obliquity') this.obliquityDeg = v;
        else if (p === 'ecc') this.eccentricity = v;
        else if (p === 'logPco2') this.logPco2Bar = v;
        else if (p === 'diffusion') this.diffusionD = v;
        else if (p === 'tidalQ') this.tidalQ = v;
        this.syncSliderReadouts();
        this.scheduleFetch(85);
      });
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-toggle]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const t = chk.dataset.toggle;
        if (t === 'ref-planets') this.showRefPlanets = chk.checked;
        else if (t === 'cold-overlay') this.showColdOverlay = chk.checked;
        else if (t === 'freeze-contour') this.showFreezeContour = chk.checked;
        this.renderActiveTabVisuals();
      });
    });
  }

  private applyPreset(presetId: HabitabilityPresetId): void {
    const safeId: HabitabilityPresetId = isHabPresetId(presetId) ? presetId : 'earth_modern';
    this.preset = safeId;
    const p = PRESET_DEFAULTS[safeId];
    this.tEffK = p.t_eff_k;
    this.logLStar = Math.log10(Math.max(p.l_star_lsun, 1e-5));
    this.mStarMsun = p.m_star_msun;
    this.logAxisAu = Math.log10(Math.max(p.semi_major_axis_au, 0.01));
    this.eccentricity = p.eccentricity;
    this.obliquityDeg = p.obliquity_deg;
    this.planetMass = p.planet_mass_mearth;
    this.planetRadius = p.planet_radius_rearth;
    this.logPco2Bar = Math.log10(Math.max(p.pco2_bar, 1e-5));
    this.diffusionD = p.diffusion_w_m2_k;
    this.tidalQ = p.tidal_q;
    this.startState = 'warm';
    if (this.presetSelect) this.presetSelect.value = safeId;
    if (this.startStateSelect) this.startStateSelect.value = 'warm';
    this.syncSlidersFromState();
  }

  private syncSlidersFromState(): void {
    const set = (param: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (el) el.value = String(val);
    };
    set('tEff', this.tEffK);
    set('logL', this.logLStar);
    set('logA', this.logAxisAu);
    set('obliquity', this.obliquityDeg);
    set('ecc', this.eccentricity);
    set('logPco2', this.logPco2Bar);
    set('diffusion', this.diffusionD);
    set('tidalQ', this.tidalQ);
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setHtml = (key: string, html: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (el) el.innerHTML = html;
    };
    const aAu = Math.pow(10, this.logAxisAu);
    const pco2 = Math.pow(10, this.logPco2Bar);
    setHtml('tEff', `${Math.round(this.tEffK)} K`);
    setHtml('logL', `${this.logLStar.toFixed(2)} dex`);
    setHtml('logA', `${aAu < 0.1 ? aAu.toFixed(4) : aAu.toFixed(3)} AU`);
    setHtml('obliquity', `${this.obliquityDeg.toFixed(1)}&deg;`);
    setHtml('ecc', this.eccentricity.toFixed(3));
    setHtml('logPco2', escapeHtml(fmtPco2(pco2)));
    setHtml('diffusion', `${this.diffusionD.toFixed(2)} W m<sup>-2</sup> K<sup>-1</sup>`);
    setHtml('tidalQ', `${Math.round(this.tidalQ)}`);
  }

  private buildRequestPayload(): Record<string, unknown> {
    const safeLogL = clampFinite(this.logLStar, -3.5, 1.0, 0.0);
    const safeLogA = clampFinite(this.logAxisAu, -1.7, 0.4, 0.0);
    const safeLogPco2 = clampFinite(this.logPco2Bar, -4.0, 1.0, Math.log10(0.0004));
    return {
      preset: isHabPresetId(this.preset) ? this.preset : 'earth_modern',
      t_eff_k: clampFinite(this.tEffK, 2500, 7200, 5778.0),
      l_star_lsun: Math.pow(10, safeLogL),
      m_star_msun: clampFinite(this.mStarMsun, 0.05, 5.0, 1.0),
      semi_major_axis_au: Math.pow(10, safeLogA),
      eccentricity: clampFinite(this.eccentricity, 0, 0.4, 0.0167),
      obliquity_deg: clampFinite(this.obliquityDeg, 0, 90, 23.44),
      planet_mass_mearth: clampFinite(this.planetMass, 0.05, 20.0, 1.0),
      planet_radius_rearth: clampFinite(this.planetRadius, 0.2, 5.0, 1.0),
      pco2_bar: Math.pow(10, safeLogPco2),
      diffusion_w_m2_k: clampFinite(this.diffusionD, 0.1, 1.2, 0.44),
      tidal_q: clampFinite(this.tidalQ, 10, 500, 100.0),
      start_state: this.startState === 'cold' ? 'cold' : 'warm',
    };
  }

  private scheduleFetch(delayMs: number): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.fetchAnalysis();
    }, delayMs);
  }

  private async loadBenchmarks(): Promise<void> {
    this.benchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/habitability/benchmarks`, { signal: ctrl.signal });
      if (!resp.ok) return;
      const bench = (await resp.json()) as HabitabilityBenchmarksBundle;
      if (ctrl.signal.aborted || !bench || typeof bench !== 'object') return;
      this.benchmarks = bench;
      if (this.data) this.renderBenchmarksTab();
    } catch {
      // Non-blocking background metadata load
    } finally {
      if (this.benchAbortCtrl === ctrl) this.benchAbortCtrl = null;
    }
  }

  private async fetchAnalysis(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    if (this.statusEl) this.statusEl.textContent = 'Solving EBM...';
    if (!this.data) {
      this.renderColdSkeletons();
    }
    try {
      const resp = await fetch(`${API_BASE}/api/habitability/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildRequestPayload()),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as HabitabilityResult;
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (!json || typeof json !== 'object') {
        throw new Error('Invalid habitability analysis payload');
      }
      this.data = json;
      if (this.statusEl) {
        this.statusEl.textContent = `${safeFixed(json.elapsed_ms, 1, '--')} ms\u2003${typeof json.climate_state === 'string' ? json.climate_state : '--'}`;
      }
      this.renderKpis();
      this.renderBadges();
      this.renderBenchmarksTab();
      this.renderActiveTabVisuals();
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err) || seq !== this.reqSeq) return;
      if (this.statusEl) this.statusEl.textContent = 'Error';
      if (!this.data) {
        if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
        if (this.benchBodyEl) {
          this.benchBodyEl.innerHTML = `<tr><td colspan="12">Habitability EBM scorecard unavailable.</td></tr>`;
        }
        if (this.esiCardEl) this.esiCardEl.innerHTML = '';
        if (this.refsCardEl) this.refsCardEl.innerHTML = '';
      }
      this.opts.onNotify?.('Habitability EBM analysis failed', formatErrorMessage(err));
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/habitability/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ format, params: this.buildRequestPayload() }),
      });
      if (ctrl.signal.aborted) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const out = (await resp.json()) as { filename?: unknown; content?: unknown };
      if (ctrl.signal.aborted) return;
      if (
        !out ||
        typeof out.content !== 'string' ||
        typeof out.filename !== 'string' ||
        !out.filename.trim()
      ) {
        throw new Error('Invalid export payload');
      }
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : format === 'latex'
            ? 'application/x-tex;charset=utf-8'
            : 'application/x-bibtex;charset=utf-8';
      triggerDownload(out.content, out.filename, mime);
      this.opts.onNotify?.('Exported habitability table', out.filename);
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err)) return;
      this.opts.onNotify?.('Export failed', formatErrorMessage(err));
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.openFlag || !this.data) return;
      if (this.resizeRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.resizeRafId);
      }
      if (typeof requestAnimationFrame === 'function') {
        this.resizeRafId = requestAnimationFrame(() => {
          this.resizeRafId = null;
          if (this.openFlag && this.data) this.renderActiveTabVisuals();
        });
      } else {
        this.renderActiveTabVisuals();
      }
    });
    const main = this.el.querySelector('.hab-main');
    if (main) this.resizeObserver.observe(main);
  }

  private detachResizeObserver(): void {
    if (this.resizeRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private renderBadges(): void {
    const d = this.data;
    if (!d) return;
    const setBadge = (slot: string, txt: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = txt;
    };
    setBadge('badge-hz', d.hz_in_conservative ? 'Conservative HZ' : d.hz_in_optimistic ? 'Optimistic HZ' : 'Outside HZ');
    setBadge('badge-lat', `Tmean ${safeFixed(d.t_global_active_k, 1, '--')} K\u2003Ice ${safeFixed(d.ice_lat_active_deg, 0, '--')} deg`);
    setBadge(
      'badge-hyst',
      d.is_bistable
        ? `Bistable: Sfreeze ${safeFixed(d.s_freeze_earth, 2, '--')} / Smelt ${safeFixed(d.s_melt_earth, 2, '--')}`
        : `Monostable\u2003Sfreeze ${safeFixed(d.s_freeze_earth, 2, '--')}`,
    );
    setBadge('badge-flux', `Bond alpha ${safeFixed(d.bond_albedo_active, 2, '--')}\u2003CO2 +${safeFixed(d.co2_forcing_w_m2, 1, '--')} W/m2`);
    setBadge(
      'badge-season',
      `Obl ${safeFixed(d.obliquity_deg, 0, '--')} deg\u2003Swing ${safeFixed(d.seasonal_heatmap?.seasonal_swing_k, 1, '--')} K`,
    );
    setBadge('badge-tidal', `${fmtTauLock(d.tau_lock_gyr)}\u2003${d.is_tidally_locked ? 'Locked' : 'Unlocked'}`);
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d || !this.kpiStripEl) return;
    const tAct = d.t_global_active_k;
    const tClass =
      Number.isFinite(tAct) && tAct >= 273.15 && tAct <= 325.0
        ? 'hab-kpi-good'
        : Number.isFinite(tAct) && (tAct < 255.0 || tAct > 340.0)
          ? 'hab-kpi-warn'
          : 'hab-kpi-accent';
    const fHabPct =
      typeof d.f_hab_active === 'number' && Number.isFinite(d.f_hab_active)
        ? `${(d.f_hab_active * 100).toFixed(0)}%`
        : '--';
    const esiTotal = d.esi?.esi_total;
    const esiClass = typeof esiTotal === 'number' && Number.isFinite(esiTotal) && esiTotal >= 0.80 ? 'hab-kpi-good' : 'hab-kpi-accent';
    const tidalClass = d.is_tidally_locked ? 'hab-kpi-warn' : 'hab-kpi-good';

    this.kpiStripEl.innerHTML = `
      <div class="hab-kpi ${tClass}">
        <span class="hab-kpi-label">Global Mean T<sub>surf</sub></span>
        <span class="hab-kpi-val mono">${escapeHtml(safeFixed(d.t_global_active_k, 1, '--'))} K</span>
        <span class="hab-kpi-sub">Warm ${escapeHtml(safeFixed(d.t_global_warm_k, 0, '--'))} K / Snowball ${escapeHtml(safeFixed(d.t_global_cold_k, 0, '--'))} K</span>
      </div>
      <div class="hab-kpi ${Number.isFinite(d.f_hab_active) && d.f_hab_active >= 0.5 ? 'hab-kpi-good' : 'hab-kpi-warn'}">
        <span class="hab-kpi-label">Habitable Ocean f<sub>hab</sub></span>
        <span class="hab-kpi-val mono">${escapeHtml(fHabPct)}</span>
        <span class="hab-kpi-sub">Ice line |&#966;| = ${escapeHtml(safeFixed(d.ice_lat_active_deg, 1, '--'))}&deg;</span>
      </div>
      <div class="hab-kpi ${d.hz_in_conservative ? 'hab-kpi-good' : 'hab-kpi-accent'}">
        <span class="hab-kpi-label">Instellation S / S<sub>&#8853;</sub></span>
        <span class="hab-kpi-val mono">${escapeHtml(safeFixed(d.s_eff_earth, 3, '--'))}</span>
        <span class="hab-kpi-sub">${escapeHtml(typeof d.hz_status === 'string' ? d.hz_status : '--')}</span>
      </div>
      <div class="hab-kpi hab-kpi-accent">
        <span class="hab-kpi-label">Snowball Bifurcation</span>
        <span class="hab-kpi-val mono">${escapeHtml(safeFixed(d.s_freeze_earth, 2, '--'))} to ${escapeHtml(safeFixed(d.s_melt_earth, 2, '--'))}</span>
        <span class="hab-kpi-sub">${d.is_bistable ? 'Bistable hysteresis active' : 'Single equilibrium branch'}</span>
      </div>
      <div class="hab-kpi ${tidalClass}">
        <span class="hab-kpi-label">Tidal Lock &#964;<sub>lock</sub></span>
        <span class="hab-kpi-val mono">${escapeHtml(fmtTauLock(d.tau_lock_gyr))}</span>
        <span class="hab-kpi-sub">${d.is_tidally_locked ? 'Tidally Locked' : 'Free Rotator'}</span>
      </div>
      <div class="hab-kpi ${esiClass}">
        <span class="hab-kpi-label">Earth Similarity Index</span>
        <span class="hab-kpi-val mono">${escapeHtml(safeFixed(esiTotal, 3, '--'))}</span>
        <span class="hab-kpi-sub">${escapeHtml(typeof d.habitability_verdict === 'string' ? d.habitability_verdict : '--')}</span>
      </div>
    `;
  }

  private renderActiveTabVisuals(): void {
    if (!this.data) return;
    if (this.activeTab === 'hz') {
      this.drawHzDiagram();
      this.drawLatTempPlot();
    } else if (this.activeTab === 'snowball') {
      this.drawHysteresisPlot();
      this.drawFluxAlbedoPlot();
    } else if (this.activeTab === 'seasonal') {
      this.drawSeasonalHeatmap();
      this.drawTidalLockPlot();
    }
  }

  private drawHzDiagram(): void {
    const d = this.data;
    if (!d) return;
    const prep = prepCanvas(this.hzCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 60, r: 22, t: 24, b: 48 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(pad.l, pad.t, pw, ph);

    // X-axis: log10(S / S_earth) reversed from 2.6 (left, hot) to 0.14 (right, cold)
    const logSMax = Math.log10(2.6);
    const logSMin = Math.log10(0.14);
    const tMin = 2400;
    const tMax = 7200;

    const xOfS = (s: number) => {
      const ls = Math.log10(Math.max(s, 0.05));
      return pad.l + ((logSMax - ls) / (logSMax - logSMin)) * pw;
    };
    const yOfT = (t: number) => pad.t + ((tMax - t) / (tMax - tMin)) * ph;

    // Grid lines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    const sTicks = [2.0, 1.5, 1.0, 0.7, 0.5, 0.35, 0.25, 0.18];
    for (const st of sTicks) {
      const x = xOfS(st);
      if (x >= pad.l && x <= pad.l + pw) {
        ctx.beginPath();
        ctx.moveTo(x, pad.t);
        ctx.lineTo(x, pad.t + ph);
        ctx.stroke();
      }
    }
    for (let tv = 3000; tv <= 7000; tv += 1000) {
      const y = yOfT(tv);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const curves = Array.isArray(d.hz_curves)
      ? d.hz_curves.filter((pt) => pt && Number.isFinite(pt.t_eff_k))
      : [];
    if (curves.length > 1) {
      // Optimistic HZ band (Recent Venus to Early Mars)
      const optValid = curves.filter(
        (pt) =>
          Number.isFinite(pt.s_recent_venus) &&
          pt.s_recent_venus > 0 &&
          Number.isFinite(pt.s_early_mars) &&
          pt.s_early_mars > 0,
      );
      if (optValid.length > 1) {
        ctx.beginPath();
        optValid.forEach((pt, idx) => {
          const x = xOfS(pt.s_recent_venus);
          const y = yOfT(pt.t_eff_k);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        for (let i = optValid.length - 1; i >= 0; i--) {
          ctx.lineTo(xOfS(optValid[i].s_early_mars), yOfT(optValid[i].t_eff_k));
        }
        ctx.closePath();
        ctx.fillStyle = th.isLight ? 'rgba(20, 184, 166, 0.14)' : 'rgba(45, 212, 191, 0.14)';
        ctx.fill();
      }

      // Conservative HZ band (Runaway GH to Maximum GH)
      const consValid = curves.filter(
        (pt) =>
          Number.isFinite(pt.s_runaway_gh) &&
          pt.s_runaway_gh > 0 &&
          Number.isFinite(pt.s_max_gh) &&
          pt.s_max_gh > 0,
      );
      if (consValid.length > 1) {
        ctx.beginPath();
        consValid.forEach((pt, idx) => {
          const x = xOfS(pt.s_runaway_gh);
          const y = yOfT(pt.t_eff_k);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        for (let i = consValid.length - 1; i >= 0; i--) {
          ctx.lineTo(xOfS(consValid[i].s_max_gh), yOfT(consValid[i].t_eff_k));
        }
        ctx.closePath();
        ctx.fillStyle = th.isLight ? 'rgba(4, 120, 87, 0.22)' : 'rgba(74, 222, 128, 0.22)';
        ctx.fill();
      }

      const drawBound = (
        getter: (pt: HzBoundaryCurvePoint) => number,
        color: string,
        dashed: boolean,
        width: number,
      ) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.setLineDash(dashed ? [5, 4] : []);
        ctx.beginPath();
        let started = false;
        for (const pt of curves) {
          const val = getter(pt);
          if (!Number.isFinite(val) || val <= 0) {
            started = false;
            continue;
          }
          const x = xOfS(val);
          const y = yOfT(pt.t_eff_k);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };

      drawBound((p) => p.s_recent_venus, th.rose, true, 1.8);
      drawBound((p) => p.s_runaway_gh, th.orange, false, 2.2);
      drawBound((p) => p.s_moist_gh, th.amber, true, 1.4);
      drawBound((p) => p.s_max_gh, th.cyan, false, 2.2);
      drawBound((p) => p.s_early_mars, th.violet, true, 1.8);
    }

    // Reference Solar System + Exoplanet markers
    if (this.showRefPlanets && Array.isArray(d.reference_planets)) {
      const labelOffsets: Record<string, [number, number]> = {
        venus: [-8, -10],
        earth_modern: [9, -10],
        mars: [-9, 1],
        trappist1e: [8, -10],
        proxima_cen_b: [8, 12],
        kepler_186f: [8, -10],
        toi_700d: [8, -10],
      };
      for (const rp of d.reference_planets) {
        if (!rp || !Number.isFinite(rp.s_earth) || rp.s_earth <= 0 || !Number.isFinite(rp.t_eff_k)) {
          continue;
        }
        const x = xOfS(rp.s_earth);
        const y = yOfT(rp.t_eff_k);
        const isSolar = rp.category === 'Solar System';
        ctx.fillStyle = isSolar ? th.amber : th.cyan;
        ctx.strokeStyle = th.bg;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, y, 4.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const [ox, oy] = labelOffsets[rp.id] ?? [8, -9];
        ctx.fillStyle = th.text;
        ctx.font = `600 10.5px ${UI_SANS}`;
        ctx.textAlign = ox < 0 ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(rp.name ?? ''), x + ox, y + oy);
      }
    }

    // Active Planet star marker
    if (Number.isFinite(d.s_eff_earth) && d.s_eff_earth > 0 && Number.isFinite(d.t_eff_k)) {
      const ax = xOfS(d.s_eff_earth);
      const ay = yOfT(d.t_eff_k);
      ctx.fillStyle = th.accent;
      ctx.strokeStyle = th.text;
      ctx.lineWidth = 1.5;
      drawStar(ctx, ax, ay, 5, 8.5, 3.8);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();

    // Axes border and labels
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const st of sTicks) {
      const x = xOfS(st);
      if (x >= pad.l + 8 && x <= pad.l + pw - 8) {
        ctx.fillText(st >= 1 ? st.toFixed(1) : st.toFixed(2), x, pad.t + ph + 6);
      }
    }

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let tv = 3000; tv <= 7000; tv += 1000) {
      ctx.fillText(`${tv}`, pad.l - 7, yOfT(tv));
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Effective Stellar Flux S / S\u2295 (Hotter Left -> Cooler Right)', pad.l + pw * 0.5, h - 6);

    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Host Star Effective Temperature Teff (K)', 0, 0);
    ctx.restore();

    drawLegendBox(ctx, th, pad.l + pw - 168, pad.t + 10, [
      { label: 'Recent Venus', color: th.rose, dashed: true },
      { label: 'Runaway GH (Inner)', color: th.orange },
      { label: 'Moist Greenhouse', color: th.amber, dashed: true },
      { label: 'Max GH (Outer)', color: th.cyan },
      { label: 'Early Mars', color: th.violet, dashed: true },
      { label: 'Conservative HZ', color: th.emerald, marker: 'box' },
      { label: 'Active Planet', color: th.accent, marker: 'star' },
    ]);
  }

  private drawLatTempPlot(): void {
    const d = this.data;
    if (!d) return;
    const prep = prepCanvas(this.latTempCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 24, b: 48 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(pad.l, pad.t, pw, ph);

    const bands = Array.isArray(d.latitude_bands)
      ? d.latitude_bands.filter((b) => b && Number.isFinite(b.lat_deg))
      : [];
    let tMin = 200;
    let tMax = 350;
    for (const b of bands) {
      if (Number.isFinite(b.t_warm_k)) {
        tMin = Math.min(tMin, b.t_warm_k - 10);
        tMax = Math.max(tMax, b.t_warm_k + 15);
      }
      if (Number.isFinite(b.t_cold_k)) {
        tMin = Math.min(tMin, b.t_cold_k - 10);
        tMax = Math.max(tMax, b.t_cold_k + 15);
      }
      if (Number.isFinite(b.t_active_k)) {
        tMin = Math.min(tMin, b.t_active_k - 10);
        tMax = Math.max(tMax, b.t_active_k + 15);
      }
    }
    tMin = Math.floor(tMin / 20) * 20;
    tMax = Math.ceil(tMax / 20) * 20;

    const xOfLat = (lat: number) => pad.l + ((lat + 90) / 180) * pw;
    const yOfT = (t: number) => pad.t + ((tMax - t) / Math.max(tMax - tMin, 1)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const lat of [-90, -60, -30, 0, 30, 60, 90]) {
      const x = xOfLat(lat);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    }
    const tStep = tMax - tMin > 220 ? 40 : 20;
    for (let tv = tMin; tv <= tMax; tv += tStep) {
      const y = yOfT(tv);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Liquid-water habitable temperature band (273.15 K to 373.15 K)
    const yFreeze = yOfT(273.15);
    const yBoil = yOfT(373.15);
    const yIce = yOfT(268.0);
    ctx.fillStyle = th.isLight ? 'rgba(4, 120, 87, 0.11)' : 'rgba(74, 222, 128, 0.11)';
    ctx.fillRect(pad.l, Math.max(pad.t, yBoil), pw, Math.max(0, yFreeze - Math.max(pad.t, yBoil)));

    // Ice-cap zone (< 268 K)
    ctx.fillStyle = th.isLight ? 'rgba(2, 132, 199, 0.10)' : 'rgba(125, 211, 252, 0.10)';
    ctx.fillRect(pad.l, Math.min(pad.t + ph, yIce), pw, Math.max(0, pad.t + ph - yIce));

    // Reference 273.15 K freezing line
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 1.3;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.l, yFreeze);
    ctx.lineTo(pad.l + pw, yFreeze);
    ctx.stroke();
    ctx.setLineDash([]);

    // Active ice-line vertical markers if partial ice
    if (d.ice_lat_active_deg > 2 && d.ice_lat_active_deg < 88) {
      ctx.strokeStyle = th.ice;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 3]);
      for (const sgn of [-1, 1]) {
        const xl = xOfLat(sgn * d.ice_lat_active_deg);
        ctx.beginPath();
        ctx.moveTo(xl, pad.t);
        ctx.lineTo(xl, pad.t + ph);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    const drawCurve = (getter: (b: EbmLatitudeBand) => number, color: string, dashed: boolean, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dashed ? [5, 4] : []);
      ctx.beginPath();
      let started = false;
      for (const b of bands) {
        const val = getter(b);
        if (!Number.isFinite(val)) {
          started = false;
          continue;
        }
        const x = xOfLat(b.lat_deg);
        const y = yOfT(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    if (this.showColdOverlay) {
      drawCurve((b) => b.t_warm_k, th.orange, d.start_state !== 'warm', d.start_state === 'warm' ? 2.6 : 1.7);
      drawCurve((b) => b.t_cold_k, th.cyan, d.start_state !== 'cold', d.start_state === 'cold' ? 2.6 : 1.7);
    } else {
      drawCurve((b) => b.t_active_k, d.start_state === 'warm' ? th.orange : th.cyan, false, 2.6);
    }

    // Annotate freezing threshold
    ctx.fillStyle = th.emerald;
    ctx.font = `600 10px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('H2O Freezing (273.15 K)', pad.l + 8, yFreeze - 4);

    ctx.restore();

    // Border & ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const lat of [-90, -60, -30, 0, 30, 60, 90]) {
      ctx.fillText(`${lat}\u00b0`, xOfLat(lat), pad.t + ph + 6);
    }

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let tv = tMin; tv <= tMax; tv += tStep) {
      ctx.fillText(`${tv}`, pad.l - 7, yOfT(tv));
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Planetary Latitude \u03c6 (South Pole -90\u00b0 to North Pole +90\u00b0)', pad.l + pw * 0.5, h - 6);

    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Annual-Mean Surface Temperature T(\u03c6) (K)', 0, 0);
    ctx.restore();

    drawLegendBox(ctx, th, pad.l + 10, pad.t + 10, [
      { label: `Warm-Start (${safeFixed(d.t_global_warm_k, 1, '--')} K)`, color: th.orange, dashed: d.start_state !== 'warm' },
      { label: `Cold-Start (${safeFixed(d.t_global_cold_k, 1, '--')} K)`, color: th.cyan, dashed: d.start_state !== 'cold' },
      { label: 'Habitable Water Band', color: th.emerald, marker: 'box' },
      { label: 'Polar / Ice-Cap Zone', color: th.ice, marker: 'box' },
    ]);
  }

  private drawHysteresisPlot(): void {
    const d = this.data;
    if (!d) return;
    const prep = prepCanvas(this.hystCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 24, b: 48 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(pad.l, pad.t, pw, ph);

    const sMin = 0.55;
    const sMax = 1.35;
    const hyst = Array.isArray(d.hysteresis_curve)
      ? d.hysteresis_curve.filter((pt) => pt && Number.isFinite(pt.s_earth))
      : [];
    let tMin = 200;
    let tMax = 350;
    for (const pt of hyst) {
      if (Number.isFinite(pt.t_cold_k)) {
        tMin = Math.min(tMin, pt.t_cold_k - 10);
        tMax = Math.max(tMax, pt.t_cold_k + 15);
      }
      if (Number.isFinite(pt.t_warm_k)) {
        tMin = Math.min(tMin, pt.t_warm_k - 10);
        tMax = Math.max(tMax, pt.t_warm_k + 15);
      }
    }
    tMin = Math.floor(tMin / 20) * 20;
    tMax = Math.ceil(tMax / 20) * 20;

    const xOfS = (s: number) => pad.l + ((s - sMin) / (sMax - sMin)) * pw;
    const yOfT = (t: number) => pad.t + ((tMax - t) / Math.max(tMax - tMin, 1)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let sv = 0.6; sv <= 1.31; sv += 0.1) {
      const x = xOfS(sv);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    }
    const tStep = tMax - tMin > 220 ? 40 : 20;
    for (let tv = tMin; tv <= tMax; tv += tStep) {
      const y = yOfT(tv);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Bistable hysteresis shaded region between S_freeze and S_melt
    if (
      Number.isFinite(d.s_melt_earth) &&
      Number.isFinite(d.s_freeze_earth) &&
      d.s_melt_earth > d.s_freeze_earth + 0.02
    ) {
      const x1 = xOfS(d.s_freeze_earth);
      const x2 = xOfS(d.s_melt_earth);
      ctx.fillStyle = th.isLight ? 'rgba(109, 40, 217, 0.10)' : 'rgba(192, 132, 252, 0.12)';
      ctx.fillRect(x1, pad.t, x2 - x1, ph);

      ctx.strokeStyle = th.violet;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x1, pad.t);
      ctx.lineTo(x1, pad.t + ph);
      ctx.moveTo(x2, pad.t);
      ctx.lineTo(x2, pad.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = th.violet;
      ctx.font = `600 10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('Bistable Hysteresis Zone', 0.5 * (x1 + x2), pad.t + 8);
    }

    // 273.15 K line
    const y273 = yOfT(273.15);
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.l, y273);
    ctx.lineTo(pad.l + pw, y273);
    ctx.stroke();
    ctx.setLineDash([]);

    // Warm branch (orange)
    ctx.strokeStyle = th.orange;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    let warmStarted = false;
    for (const pt of hyst) {
      if (!Number.isFinite(pt.t_warm_k)) {
        warmStarted = false;
        continue;
      }
      const x = xOfS(pt.s_earth);
      const y = yOfT(pt.t_warm_k);
      if (!warmStarted) {
        ctx.moveTo(x, y);
        warmStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Cold (Snowball) branch (cyan)
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    let coldStarted = false;
    for (const pt of hyst) {
      if (!Number.isFinite(pt.t_cold_k)) {
        coldStarted = false;
        continue;
      }
      const x = xOfS(pt.s_earth);
      const y = yOfT(pt.t_cold_k);
      if (!coldStarted) {
        ctx.moveTo(x, y);
        coldStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Active planet state marker (clamped horizontally inside view with callout if outside)
    if (Number.isFinite(d.s_eff_earth) && Number.isFinite(d.t_global_active_k)) {
      const sClamped = Math.max(sMin + 0.01, Math.min(sMax - 0.01, d.s_eff_earth));
      const px = xOfS(sClamped);
      const py = yOfT(d.t_global_active_k);
      ctx.fillStyle = th.accent;
      ctx.strokeStyle = th.text;
      ctx.lineWidth = 1.5;
      drawStar(ctx, px, py, 5, 8.5, 3.8);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let sv = 0.6; sv <= 1.31; sv += 0.1) {
      ctx.fillText(sv.toFixed(1), xOfS(sv), pad.t + ph + 6);
    }

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let tv = tMin; tv <= tMax; tv += tStep) {
      ctx.fillText(`${tv}`, pad.l - 7, yOfT(tv));
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Relative Stellar Instellation S / S\u2295', pad.l + pw * 0.5, h - 6);

    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Global-Mean Surface Temperature Tglobal (K)', 0, 0);
    ctx.restore();

    drawLegendBox(ctx, th, pad.l + 10, pad.t + ph - 82, [
      { label: `Warm Branch (Sfreeze = ${safeFixed(d.s_freeze_earth, 2, '--')})`, color: th.orange },
      { label: `Cold Snowball Branch (Smelt = ${safeFixed(d.s_melt_earth, 2, '--')})`, color: th.cyan },
      { label: 'Bistable Hysteresis Loop', color: th.violet, marker: 'box' },
      { label: `Active State (${safeFixed(d.t_global_active_k, 1, '--')} K)`, color: th.accent, marker: 'star' },
    ]);
  }

  private drawFluxAlbedoPlot(): void {
    const d = this.data;
    if (!d) return;
    const prep = prepCanvas(this.fluxCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    // Split vertically: Top = Absorbed vs OLR Flux (W m^-2), Bottom = Albedo alpha(phi)
    const padL = 58;
    const padR = 22;
    const gap = 26;
    const topH = Math.round((h - 76 - gap) * 0.62);
    const botH = h - 76 - gap - topH;
    const topY = 22;
    const botY = topY + topH + gap;
    const pw = w - padL - padR;
    if (pw <= 0 || topH <= 0 || botH <= 0) return;

    const bands = Array.isArray(d.latitude_bands)
      ? d.latitude_bands.filter((b) => b && Number.isFinite(b.lat_deg))
      : [];
    const xOfLat = (lat: number) => padL + ((lat + 90) / 180) * pw;

    // --- Top Panel: Absorbed Solar Flux vs OLR ---
    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, topY, pw, topH);

    let fMax = 320;
    for (const b of bands) {
      if (Number.isFinite(b.absorbed_w_m2)) fMax = Math.max(fMax, b.absorbed_w_m2 * 1.12);
      if (Number.isFinite(b.olr_w_m2)) fMax = Math.max(fMax, b.olr_w_m2 * 1.12);
    }
    fMax = Math.ceil(fMax / 50) * 50;
    const yOfF = (f: number) => topY + ((fMax - f) / Math.max(fMax, 1)) * topH;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const lat of [-90, -60, -30, 0, 30, 60, 90]) {
      const x = xOfLat(lat);
      ctx.beginPath();
      ctx.moveTo(x, topY);
      ctx.lineTo(x, topY + topH);
      ctx.stroke();
    }
    for (let fv = 0; fv <= fMax; fv += 100) {
      const y = yOfF(fv);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, topY, pw, topH);
    ctx.clip();

    // Fill energy surplus/deficit between Absorbed and OLR
    const fluxBands = bands.filter((b) => Number.isFinite(b.absorbed_w_m2) && Number.isFinite(b.olr_w_m2));
    if (fluxBands.length > 0) {
      ctx.beginPath();
      fluxBands.forEach((b, idx) => {
        const x = xOfLat(b.lat_deg);
        const y = yOfF(b.absorbed_w_m2);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = fluxBands.length - 1; i >= 0; i--) {
        ctx.lineTo(xOfLat(fluxBands[i].lat_deg), yOfF(fluxBands[i].olr_w_m2));
      }
      ctx.closePath();
      ctx.fillStyle = th.isLight ? 'rgba(217, 119, 6, 0.13)' : 'rgba(245, 158, 11, 0.13)';
      ctx.fill();

      // Absorbed flux curve
      ctx.strokeStyle = th.amber;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      fluxBands.forEach((b, idx) => {
        const x = xOfLat(b.lat_deg);
        const y = yOfF(b.absorbed_w_m2);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // OLR curve
      ctx.strokeStyle = th.rose;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      fluxBands.forEach((b, idx) => {
        const x = xOfLat(b.lat_deg);
        const y = yOfF(b.olr_w_m2);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, topY, pw, topH);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let fv = 0; fv <= fMax; fv += 100) {
      ctx.fillText(`${fv}`, padL - 7, yOfF(fv));
    }

    ctx.save();
    ctx.translate(14, topY + topH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.text;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Flux (W m\u207b\u00b2)', 0, 0);
    ctx.restore();

    drawLegendBox(ctx, th, padL + pw - 165, topY + 8, [
      { label: 'Absorbed S(1 - \u03b1)', color: th.amber },
      { label: 'Outgoing OLR (A + BT)', color: th.rose },
    ]);

    // --- Bottom Panel: Planetary Albedo alpha(phi) ---
    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, botY, pw, botH);

    const yOfAlb = (a: number) => botY + ((0.75 - a) / 0.60) * botH;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const lat of [-90, -60, -30, 0, 30, 60, 90]) {
      const x = xOfLat(lat);
      ctx.beginPath();
      ctx.moveTo(x, botY);
      ctx.lineTo(x, botY + botH);
      ctx.stroke();
    }
    for (const av of [0.2, 0.4, 0.6]) {
      const y = yOfAlb(av);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, botY, pw, botH);
    ctx.clip();

    // Area under albedo curve
    const albBands = bands.filter((b) => Number.isFinite(b.albedo_active));
    if (albBands.length > 0) {
      ctx.beginPath();
      albBands.forEach((b, idx) => {
        const x = xOfLat(b.lat_deg);
        const y = yOfAlb(b.albedo_active);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.lineTo(xOfLat(90), botY + botH);
      ctx.lineTo(xOfLat(-90), botY + botH);
      ctx.closePath();
      ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.14)' : 'rgba(56, 189, 248, 0.16)';
      ctx.fill();

      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      albBands.forEach((b, idx) => {
        const x = xOfLat(b.lat_deg);
        const y = yOfAlb(b.albedo_active);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, botY, pw, botH);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const av of [0.2, 0.4, 0.6]) {
      ctx.fillText(av.toFixed(1), padL - 7, yOfAlb(av));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const lat of [-90, -60, -30, 0, 30, 60, 90]) {
      ctx.fillText(`${lat}\u00b0`, xOfLat(lat), botY + botH + 6);
    }

    ctx.save();
    ctx.translate(14, botY + botH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.text;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Albedo \u03b1(\u03c6)', 0, 0);
    ctx.restore();

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Planetary Latitude \u03c6 (deg)', padL + pw * 0.5, h - 6);
  }

  private drawSeasonalHeatmap(): void {
    const d = this.data;
    if (!d) return;
    const prep = prepCanvas(this.seasonCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 64, t: 24, b: 48 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const hm = d.seasonal_heatmap;
    if (!hm || !Array.isArray(hm.temp_k) || pw <= 0 || ph <= 0) return;
    const nLat = Number.isFinite(hm.n_lat) ? Math.floor(hm.n_lat) : 0;
    const nSea = Number.isFinite(hm.n_season) ? Math.floor(hm.n_season) : 0;
    if (nLat <= 0 || nSea <= 0) return;
    const cellW = pw / nSea;
    const cellH = ph / nLat;

    // Draw 48 x 24 heatmap cells (South at bottom, North at top)
    for (let i = 0; i < nLat; i++) {
      const y = pad.t + ((nLat - 1 - i) / nLat) * ph;
      for (let s = 0; s < nSea; s++) {
        const x = pad.l + (s / nSea) * pw;
        const temp = hm.temp_k[i * nSea + s];
        if (!Number.isFinite(temp)) continue;
        const [r, g, b] = climateTempColor(temp);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(x, y, Math.ceil(cellW + 0.6), Math.ceil(cellH + 0.6));
      }
    }

    // 273.15 K Freezing contour highlight
    if (this.showFreezeContour) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 1.6;
      for (let i = 0; i < nLat - 1; i++) {
        for (let s = 0; s < nSea; s++) {
          const t0 = hm.temp_k[i * nSea + s];
          const t1 = hm.temp_k[(i + 1) * nSea + s];
          if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 === t0) continue;
          if ((t0 < 273.15 && t1 >= 273.15) || (t0 >= 273.15 && t1 < 273.15)) {
            const frac = (273.15 - t0) / (t1 - t0);
            const latIdx = i + frac;
            const y = pad.t + ((nLat - 0.5 - latIdx) / nLat) * ph;
            const x0 = pad.l + (s / nSea) * pw;
            const x1 = pad.l + ((s + 1) / nSea) * pw;
            ctx.beginPath();
            ctx.moveTo(x0, y);
            ctx.lineTo(x1, y);
            ctx.stroke();
          }
        }
      }
    }

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Axis ticks
    ctx.fillStyle = th.textSec;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const seasonLabels: [number, string][] = [
      [0.0, '0.0 (Eqx)'],
      [0.25, '0.25 (N Sum)'],
      [0.5, '0.50 (Eqx)'],
      [0.75, '0.75 (S Sum)'],
      [1.0, '1.0'],
    ];
    for (const [f, lbl] of seasonLabels) {
      ctx.fillText(lbl, pad.l + f * pw, pad.t + ph + 6);
    }

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const lat of [-90, -60, -30, 0, 30, 60, 90]) {
      const y = pad.t + ((90 - lat) / 180) * ph;
      ctx.fillText(`${lat}\u00b0`, pad.l - 7, y);
    }

    // Colorbar on the right
    const cbX = pad.l + pw + 12;
    const cbW = 14;
    const tLo = 200;
    const tHi = 365;
    for (let py = 0; py < ph; py++) {
      const f = 1 - py / Math.max(ph - 1, 1);
      const tVal = tLo + f * (tHi - tLo);
      const [r, g, b] = climateTempColor(tVal);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, pad.t + py, cbW, 1.5);
    }
    ctx.strokeStyle = th.border;
    ctx.strokeRect(cbX, pad.t, cbW, ph);
    ctx.fillStyle = th.textSec;
    ctx.font = `500 9.8px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const tv of [210, 240, 273, 300, 330, 360]) {
      const y = pad.t + ((tHi - tv) / (tHi - tLo)) * ph;
      ctx.fillText(`${tv} K`, cbX + cbW + 4, y);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`Orbital Season Phase t / Porb (Porb = ${safeFixed(d.orbital_period_days, 1, '--')} d)`, pad.l + pw * 0.5, h - 6);

    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Latitude \u03c6 (deg)', 0, 0);
    ctx.restore();
  }

  private drawTidalLockPlot(): void {
    const d = this.data;
    if (!d) return;
    const prep = prepCanvas(this.tidalCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 64, r: 22, t: 24, b: 48 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(pad.l, pad.t, pw, ph);

    const logMMin = Math.log10(0.075);
    const logMMax = Math.log10(1.45);
    const logTMin = -6.0; // 1 kyr
    const logTMax = 3.5; // ~3000 Gyr

    const xOfM = (m: number) =>
      pad.l + ((Math.log10(Math.max(m, 0.05)) - logMMin) / (logMMax - logMMin)) * pw;
    const yOfTau = (tauGyr: number) =>
      pad.t + ((logTMax - Math.log10(Math.max(tauGyr, 1e-7))) / (logTMax - logTMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    const mTicks = [0.1, 0.2, 0.3, 0.5, 0.8, 1.0, 1.3];
    for (const mt of mTicks) {
      const x = xOfM(mt);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    }
    for (let e = -6; e <= 3; e++) {
      const y = yOfTau(Math.pow(10, e));
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Tidally locked zone (< 4.5 Gyr)
    const ySolarAge = yOfTau(4.5);
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.08)' : 'rgba(251, 113, 133, 0.10)';
    ctx.fillRect(pad.l, ySolarAge, pw, pad.t + ph - ySolarAge);

    // Conservative HZ tidal-locking band (tau_inner to tau_outer)
    const tc = Array.isArray(d.tidal_curves)
      ? d.tidal_curves.filter(
          (pt) =>
            pt &&
            Number.isFinite(pt.m_star_msun) &&
            pt.m_star_msun > 0 &&
            Number.isFinite(pt.tau_outer_gyr) &&
            pt.tau_outer_gyr > 0 &&
            Number.isFinite(pt.tau_inner_gyr) &&
            pt.tau_inner_gyr > 0 &&
            Number.isFinite(pt.tau_mid_gyr) &&
            pt.tau_mid_gyr > 0,
        )
      : [];
    if (tc.length > 1) {
      ctx.beginPath();
      tc.forEach((pt, idx) => {
        const x = xOfM(pt.m_star_msun);
        const y = yOfTau(pt.tau_outer_gyr);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = tc.length - 1; i >= 0; i--) {
        ctx.lineTo(xOfM(tc[i].m_star_msun), yOfTau(tc[i].tau_inner_gyr));
      }
      ctx.closePath();
      ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.18)' : 'rgba(56, 189, 248, 0.20)';
      ctx.fill();

      // Mid-HZ tidal-locking curve
      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      tc.forEach((pt, idx) => {
        const x = xOfM(pt.m_star_msun);
        const y = yOfTau(pt.tau_mid_gyr);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // 4.5 Gyr threshold line
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.l, ySolarAge);
    ctx.lineTo(pad.l + pw, ySolarAge);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = th.rose;
    ctx.font = `600 10px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('Tidally Locked within 4.5 Gyr (M-Dwarf Wall)', pad.l + 8, ySolarAge + 5);

    // Plot curated benchmark planets
    if (this.showRefPlanets && Array.isArray(d.reference_planets)) {
      for (const rp of d.reference_planets) {
        if (
          !rp ||
          rp.id === 'venus' ||
          rp.id === 'mars' ||
          !Number.isFinite(rp.m_star_msun) ||
          rp.m_star_msun <= 0 ||
          !Number.isFinite(rp.tau_lock_gyr) ||
          rp.tau_lock_gyr <= 0
        ) {
          continue;
        }
        const x = xOfM(rp.m_star_msun);
        const y = yOfTau(rp.tau_lock_gyr);
        ctx.fillStyle = rp.id === 'earth_modern' ? th.emerald : th.amber;
        ctx.strokeStyle = th.bg;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x, y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = th.text;
        ctx.font = `600 10px ${UI_SANS}`;
        ctx.textAlign = rp.m_star_msun > 0.7 ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        const dx = rp.m_star_msun > 0.7 ? -8 : 8;
        ctx.fillText(String(rp.name ?? ''), x + dx, y - 4);
      }
    }

    // Active planet star marker
    if (
      Number.isFinite(d.m_star_msun) &&
      d.m_star_msun > 0 &&
      Number.isFinite(d.tau_lock_gyr) &&
      d.tau_lock_gyr > 0
    ) {
      const ax = xOfM(d.m_star_msun);
      const ay = yOfTau(d.tau_lock_gyr);
      ctx.fillStyle = th.accent;
      ctx.strokeStyle = th.text;
      ctx.lineWidth = 1.5;
      drawStar(ctx, ax, ay, 5, 8.5, 3.8);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const mt of mTicks) {
      ctx.fillText(`${mt}`, xOfM(mt), pad.t + ph + 6);
    }

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let e = -6; e <= 3; e += 1) {
      if (e % 2 === 0 || e === 3 || e === -5) {
        ctx.fillText(fmtSuperExp(e), pad.l - 7, yOfTau(Math.pow(10, e)));
      }
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Host Star Mass M\u2605 / M\u2609 (Log Scale)', pad.l + pw * 0.5, h - 6);

    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Tidal-Locking Timescale \u03c4lock (Gyr)', 0, 0);
    ctx.restore();

    drawLegendBox(ctx, th, pad.l + 10, pad.t + 10, [
      { label: 'HZ Tidal-Lock Envelope', color: th.cyan, marker: 'box' },
      { label: 'Mid-HZ Track (1 M\u2295)', color: th.cyan },
      { label: '4.5 Gyr Lock Threshold', color: th.rose, dashed: true },
      { label: 'Active Planet', color: th.accent, marker: 'star' },
    ]);
  }

  private renderBenchmarksTab(): void {
    const d = this.data;
    if (!d) return;

    if (this.benchBodyEl) {
      const scorecard = Array.isArray(d.benchmark_scorecard) ? d.benchmark_scorecard : [];
      this.benchBodyEl.innerHTML = scorecard
        .map((row) => {
          const active = row.preset_id === d.preset_id ? 'hab-row-highlight' : '';
          const fHab = typeof row.f_hab === 'number' && Number.isFinite(row.f_hab) ? row.f_hab : 0;
          const pillCls =
            fHab >= 0.50 ? 'hab-pill-good' : fHab > 0.05 ? 'hab-pill-warn' : 'hab-pill-cold';
          const axisFmt =
            typeof row.semi_major_axis_au === 'number' && Number.isFinite(row.semi_major_axis_au)
              ? row.semi_major_axis_au < 0.1
                ? row.semi_major_axis_au.toFixed(4)
                : row.semi_major_axis_au.toFixed(3)
              : '--';
          const fHabFmt =
            typeof row.f_hab === 'number' && Number.isFinite(row.f_hab)
              ? `${(row.f_hab * 100).toFixed(0)}%`
              : '--';
          return `
          <tr class="hab-row-click ${active}" data-cursor="pointer" data-load-preset="${escapeHtml(typeof row.preset_id === 'string' ? row.preset_id : '')}" tabindex="0" role="button" aria-pressed="${Boolean(active)}">
            <td><strong>${escapeHtml(typeof row.name === 'string' ? row.name : '--')}</strong></td>
            <td class="mono">${escapeHtml(typeof row.spectral_type === 'string' ? row.spectral_type : '--')}</td>
            <td class="mono">${escapeHtml(axisFmt)}</td>
            <td class="mono">${escapeHtml(safeFixed(row.s_earth, 3, '--'))}</td>
            <td class="mono">${escapeHtml(fmtPco2(row.pco2_bar))}</td>
            <td>${escapeHtml(typeof row.hz_status === 'string' ? row.hz_status : '--')}</td>
            <td class="mono">${escapeHtml(safeFixed(row.t_global_k, 1, '--'))}</td>
            <td class="mono">${escapeHtml(fHabFmt)}</td>
            <td class="mono">${escapeHtml(safeFixed(row.ice_lat_deg, 1, '--'))}&deg;</td>
            <td class="mono">${escapeHtml(fmtTauLock(row.tau_lock_gyr))}</td>
            <td class="mono"><strong>${escapeHtml(safeFixed(row.esi, 3, '--'))}</strong></td>
            <td><span class="hab-pill ${pillCls}">${escapeHtml(typeof row.habitability_verdict === 'string' ? row.habitability_verdict : '--')}</span></td>
          </tr>
        `;
        })
        .join('');

      this.benchBodyEl.querySelectorAll<HTMLTableRowElement>('tr[data-load-preset]').forEach((tr) => {
        const activate = () => {
          const id = tr.dataset.loadPreset;
          if (!isHabPresetId(id)) return;
          this.applyPreset(id);
          this.scheduleFetch(0);
        };
        tr.addEventListener('click', activate);
        tr.addEventListener('keydown', (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        });
      });
    }

    if (this.esiCardEl) {
      const hz = d.hz_boundaries;
      const esi = d.esi;
      const deltaTgh =
        Number.isFinite(d.t_global_active_k) && Number.isFinite(d.t_eq_k)
          ? d.t_global_active_k - d.t_eq_k
          : NaN;
      this.esiCardEl.innerHTML = `
      <div class="hab-diag-head">
        <span class="hab-diag-title">Active Planet ESI &amp; Kopparapu+13 Orbital Limits</span>
        <span class="hab-badge mono">${escapeHtml(typeof d.preset_name === 'string' ? d.preset_name : '--')}</span>
      </div>
      <div class="hab-diag-grid">
        <div class="hab-diag-stat">
          <span class="hab-diag-k">Total Earth Similarity Index</span>
          <span class="hab-diag-v mono">${escapeHtml(safeFixed(esi?.esi_total, 3, '--'))} (Int ${escapeHtml(safeFixed(esi?.esi_interior, 3, '--'))} / Surf ${escapeHtml(safeFixed(esi?.esi_surface, 3, '--'))})</span>
        </div>
        <div class="hab-diag-stat">
          <span class="hab-diag-k">Surface Gravity &amp; Density</span>
          <span class="hab-diag-v mono">${escapeHtml(safeFixed(esi?.surface_gravity_g, 2, '--'))} g\u2003${escapeHtml(safeFixed(esi?.bulk_density_earth, 2, '--'))} &#961;<sub>&#8853;</sub></span>
        </div>
        <div class="hab-diag-stat">
          <span class="hab-diag-k">Conservative HZ (Runaway to Max GH)</span>
          <span class="hab-diag-v mono">${escapeHtml(safeFixed(hz?.d_runaway_gh_au, 4, '--'))} to ${escapeHtml(safeFixed(hz?.d_max_gh_au, 4, '--'))} AU</span>
        </div>
        <div class="hab-diag-stat">
          <span class="hab-diag-k">Optimistic HZ (Recent Venus to Early Mars)</span>
          <span class="hab-diag-v mono">${escapeHtml(safeFixed(hz?.d_recent_venus_au, 4, '--'))} to ${escapeHtml(safeFixed(hz?.d_early_mars_au, 4, '--'))} AU</span>
        </div>
        <div class="hab-diag-stat">
          <span class="hab-diag-k">Radiative Eq. T<sub>eq</sub> vs. Greenhouse</span>
          <span class="hab-diag-v mono">${escapeHtml(safeFixed(d.t_eq_k, 1, '--'))} K (&#916;T<sub>GH</sub> = ${escapeHtml(safeFixed(deltaTgh, 1, '--'))} K)</span>
        </div>
        <div class="hab-diag-stat">
          <span class="hab-diag-k">Equator vs. Pole Temperature</span>
          <span class="hab-diag-v mono">${escapeHtml(safeFixed(d.t_equator_k, 1, '--'))} K eq / ${escapeHtml(safeFixed(d.t_pole_k, 1, '--'))} K pole</span>
        </div>
      </div>
    `;
    }

    if (this.refsCardEl) {
      const refs = Array.isArray(this.benchmarks?.bibtex_refs) ? this.benchmarks.bibtex_refs : [];
      this.refsCardEl.innerHTML = `
      <div class="hab-diag-head">
        <span class="hab-diag-title">Primary Astrophysical Literature (ADS BibTeX)</span>
      </div>
      <div class="hab-refs-list">
        ${
          refs.length > 0
            ? refs
                .map(
                  (r) =>
                    `<div class="hab-ref-item"><strong>${escapeHtml(typeof r?.key === 'string' ? r.key : '')}</strong>${escapeHtml(typeof r?.citation === 'string' ? r.citation : '')}</div>`,
                )
                .join('')
            : renderSkeletonLines({
                label: 'Loading astrophysical habitability literature citations',
                widths: [64, 88, 72],
                compact: true,
              })
        }
      </div>
    `;
    }
  }

}
