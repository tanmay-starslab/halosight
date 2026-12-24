import { API_BASE } from '../api/client';
import { buildToolkitUrl } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS } from '../utils/typography';

import { formatFinite } from '../utils/safeFormat';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitCsv,
  exportToolkitJson,
  exportToolkitScript,
  findMatchingColumn,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  probeToolkitEnvReady,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
import { openPopoutWindow } from '../lib/popoutWindow';
import { engineModeOf, isEngineProvenanceRecord, markQuantities, quantityNote } from '../lib/engineProvenanceLine';
export { formatFinite };
export type RockstarMassDef = 'vir' | 'm200c' | 'm500c' | 'm200b';

export interface RockstarToolkitParams {
  title: string;
  preset_id: string | null;
  log_host_mass: number;
  redshift: number;
  concentration: number;
  target_spin: number;
  n_subhalos: number;
  n_particles: number;
  fof_linking_length: number;
  fof_fraction: number;
  min_halo_particles: number;
  unbound_threshold: number;
  mass_definition: RockstarMassDef;
  include_major_merger: boolean;
  h0: number;
  omega_m: number;
  omega_l: number;
  mah_snapshots: number;
  seed: number;
}

interface RockstarPreset {
  id: string;
  name: string;
  regime: string;
  params: RockstarToolkitParams;
}

interface RockstarHalo {
  id: number;
  parent_id: number | null;
  is_subhalo: boolean;
  n_particles: number;
  bound_fraction: number;
  position_kpc: [number, number, number];
  velocity_kms: [number, number, number];
  m_vir_msun: number;
  log_m_vir: number;
  r_vir_kpc: number;
  m_200c_msun: number;
  r_200c_kpc: number;
  m_500c_msun: number;
  r_500c_kpc: number;
  v_max_kms: number;
  r_max_kpc: number;
  c_vir: number;
  v_rms_kms: number;
  spin_bullock: number;
  spin_peebles: number;
  virial_ratio: number;
  dist_from_host_kpc: number;
  vel_offset_kms: number;
}

interface RockstarParticlePreview {
  x_kpc: number;
  y_kpc: number;
  r_kpc: number;
  v_rad_kms: number;
  v_los_kms: number;
  halo_id: number;
}

interface ShmfBin {
  log_mu: number;
  cumulative_count: number;
  dn_dlog_mu: number;
  theory_cumulative: number;
}

interface MahSnapshot {
  scale_factor: number;
  redshift: number;
  lookback_time_gyr: number;
  log_m_vir: number;
  log_m_smooth: number;
  r_vir_kpc: number;
  v_max_kms: number;
  spin_bullock: number;
  accretion_rate_msun_yr: number;
  is_major_merger: boolean;
  merger_ratio: number;
}

interface ConsistentTreesSummary {
  z_half_mass: number;
  z_quarter_mass: number;
  log_m_peak: number;
  major_merger_count: number;
  phantom_steps_repaired: number;
  tidal_stripped_subhalos: number;
}

interface RockstarEngineStatus {
  native_engine: string;
  native_available: boolean;
  rockstar_available: boolean;
  consistent_trees_available: boolean;
  ytree_available: boolean;
  ytree_version: string | null;
  halotools_available: boolean;
  halotools_version: string | null;
  pynbody_available: boolean;
  pynbody_version: string | null;
  external_bridge_ready: boolean;
  engine_mode: string;
  env_group?: string | null;
  install_command: string;
}

interface RockstarToolkitResponse {
  params: RockstarToolkitParams;
  presets: RockstarPreset[];
  rho_crit_msun_kpc3: number;
  delta_vir: number;
  total_particles: number;
  fof_3d_group_count: number;
  total_halos_found: number;
  subhalo_count: number;
  subhalo_mass_fraction: number;
  shmf_slope_alpha: number;
  host_halo: RockstarHalo;
  halos: RockstarHalo[];
  particles: RockstarParticlePreview[];
  shmf: ShmfBin[];
  mah_track: MahSnapshot[];
  trees_summary: ConsistentTreesSummary;
  rockstar_cfg: string;
  run_rockstar_sh: string;
  analysis_python: string;
  bibtex: string;
  compute_ms: number;
}

export const DEFAULT_ROCKSTAR_PARAMS: RockstarToolkitParams = {
  title: 'Milky Way L* Halo (ROCKSTAR 6D)',
  preset_id: 'mw_lstar',
  log_host_mass: 12.08,
  redshift: 0.0,
  concentration: 10.5,
  target_spin: 0.036,
  n_subhalos: 12,
  n_particles: 1600,
  fof_linking_length: 0.28,
  fof_fraction: 0.70,
  min_halo_particles: 16,
  unbound_threshold: 0.50,
  mass_definition: 'vir',
  include_major_merger: false,
  h0: 0.6774,
  omega_m: 0.3089,
  omega_l: 0.6911,
  mah_snapshots: 28,
  seed: 42013,
};

export const ROCKSTAR_PRESETS: readonly { id: string; params: RockstarToolkitParams }[] = [
  { id: 'mw_lstar', params: { ...DEFAULT_ROCKSTAR_PARAMS } },
  {
    id: 'major_merger',
    params: {
      ...DEFAULT_ROCKSTAR_PARAMS,
      title: 'Major Merger 6D Phase-Space Separation',
      preset_id: 'major_merger',
      log_host_mass: 12.20,
      redshift: 0.5,
      concentration: 7.5,
      target_spin: 0.058,
      n_subhalos: 10,
      n_particles: 1800,
      include_major_merger: true,
      seed: 20131,
    },
  },
  {
    id: 'coma_cluster',
    params: {
      ...DEFAULT_ROCKSTAR_PARAMS,
      title: 'Coma-like Rich Cluster Substructure',
      preset_id: 'coma_cluster',
      log_host_mass: 14.90,
      redshift: 0.02,
      concentration: 5.2,
      target_spin: 0.032,
      n_subhalos: 18,
      n_particles: 2000,
      include_major_merger: false,
      seed: 88042,
    },
  },
  {
    id: 'dwarf_satellite',
    params: {
      ...DEFAULT_ROCKSTAR_PARAMS,
      title: 'Classical Dwarf Halo & Sub-subhalos',
      preset_id: 'dwarf_satellite',
      log_host_mass: 10.48,
      redshift: 0.0,
      concentration: 14.8,
      target_spin: 0.041,
      n_subhalos: 8,
      n_particles: 1400,
      include_major_merger: false,
      seed: 10480,
    },
  },
  {
    id: 'highz_proto',
    params: {
      ...DEFAULT_ROCKSTAR_PARAMS,
      title: 'z = 2.5 Protocluster Core Merger Tree',
      preset_id: 'highz_proto',
      log_host_mass: 12.70,
      redshift: 2.5,
      concentration: 4.2,
      target_spin: 0.049,
      n_subhalos: 14,
      n_particles: 1800,
      include_major_merger: true,
      seed: 25009,
    },
  },
];

export interface UploadedShmfPoint {
  readonly logMu: number;
  readonly logCount: number;
}

/**
 * Extract (log10(m_sub / M_host), log10 N(> m_sub / M_host)) points from an
 * uploaded SHMF table or halo catalog (including RockstarToolkitModal exportCsv()).
 */
export function extractUploadedShmfPoints(
  dataset: UploadedToolkitDataset | null | undefined,
  hostMassMsun: number,
): UploadedShmfPoint[] {
  if (!dataset || dataset.rows.length === 0) return [];

  const xShmfCol = findMatchingColumn(dataset, ['log_mu', 'log10_mu', 'mu']);
  const yShmfCol = findMatchingColumn(dataset, ['cumulative_count', 'n_gt', 'count']);
  if (xShmfCol && yShmfCol) {
    const out: UploadedShmfPoint[] = [];
    const isLogX = xShmfCol.toLowerCase().includes('log');
    const isLogY = yShmfCol.toLowerCase().includes('log');
    for (const row of dataset.rows) {
      const xr = row[xShmfCol];
      const yr = row[yShmfCol];
      if (typeof xr !== 'number' || !Number.isFinite(xr) || typeof yr !== 'number' || !Number.isFinite(yr)) {
        continue;
      }
      const logMu = isLogX ? xr : xr > 0 ? Math.log10(xr) : Number.NaN;
      const logCount = isLogY ? yr : yr > 0 ? Math.log10(yr) : Number.NaN;
      if (Number.isFinite(logMu) && Number.isFinite(logCount)) {
        out.push({ logMu, logCount });
      }
    }
    return out;
  }

  const mCol = findMatchingColumn(dataset, [
    'm_sub',
    'log_m_sub',
    'm_vir_msun',
    'log_m_vir',
    'm_vir',
    'm_200c_msun',
    'm200c_msun',
    'mass',
  ]);
  if (!mCol) return [];

  const isLogMass = mCol.toLowerCase().includes('log');
  const isSubCol = findMatchingColumn(dataset, ['is_subhalo']);
  const parentCol = findMatchingColumn(dataset, ['parent_id']);

  const toLinearMass = (raw: unknown): number | null => {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
    if (isLogMass) return 10 ** raw;
    return raw > 0 ? raw : null;
  };

  let uploadedHostMass = 0;
  const subMasses: number[] = [];
  const allMasses: number[] = [];

  for (const row of dataset.rows) {
    const mLin = toLinearMass(row[mCol]);
    if (mLin === null) continue;
    allMasses.push(mLin);

    let isHostRow = false;
    let isSubRow = true;
    if (isSubCol) {
      const flag: unknown = row[isSubCol];
      if (flag === false || flag === 0 || (typeof flag === 'string' && /^(false|0|no)$/i.test(flag.trim()))) {
        isHostRow = true;
        isSubRow = false;
      }
    } else if (parentCol && row[parentCol] === null && mCol.toLowerCase() !== 'm_sub' && mCol.toLowerCase() !== 'log_m_sub') {
      isHostRow = true;
      isSubRow = false;
    }

    if (isHostRow) {
      uploadedHostMass = Math.max(uploadedHostMass, mLin);
    } else if (isSubRow) {
      subMasses.push(mLin);
    }
  }

  let resolvedHostMass =
    uploadedHostMass > 0
      ? uploadedHostMass
      : Number.isFinite(hostMassMsun) && hostMassMsun > 0
        ? hostMassMsun
        : 0;
  if (resolvedHostMass <= 0 && allMasses.length > 0) {
    resolvedHostMass = Math.max(...allMasses);
  }
  if (resolvedHostMass <= 0 || subMasses.length === 0) return [];

  const sortedLogMus = subMasses
    .map((m) => Math.log10(m / resolvedHostMass))
    .filter((lm) => Number.isFinite(lm))
    .sort((a, b) => a - b);

  return sortedLogMus.map((logMu, idx) => ({
    logMu,
    logCount: Math.log10(sortedLogMus.length - idx),
  }));
}

function encodeBytesBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function resolveAppliedPresetParams(
  presets: readonly { id: string; params: RockstarToolkitParams }[],
  applyPresetId?: string,
): RockstarToolkitParams | null {
  if (!applyPresetId) return null;
  const matched = presets.find((p) => p.id === applyPresetId);
  return matched ? { ...matched.params } : null;
}

export interface RockstarToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

type RockstarTab = 'phase' | 'shmf' | 'mah' | 'catalog' | 'lab';
type ExportKind = 'cfg' | 'sh' | 'py' | 'bib';

const HALO_PALETTE = [
  '#38bdf8',
  '#f97316',
  '#a78bfa',
  '#22c55e',
  '#f43f5e',
  '#eab308',
  '#14b8a6',
  '#ec4899',
];

const ROCKSTAR_STYLE_ID = 'cgs-rockstar-toolkit-styles';

export function injectRockstarToolkitStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(ROCKSTAR_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = ROCKSTAR_STYLE_ID;
  style.textContent = `
    .rockstar-tk-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 200);
      background: var(--modal-scrim, rgba(5, 10, 18, 0.74));
      backdrop-filter: blur(8px);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
      font-family: ${UI_SANS};
    }
    .rockstar-tk-backdrop.is-open { display: flex; }
    .rockstar-tk-modal {
      width: min(1240px, 96vw);
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      background: var(--bg-panel, #0d1522);
      color: var(--text-primary, #e6edf7);
      border: 1px solid rgba(148, 163, 184, 0.24);
      border-radius: 14px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
      overflow: hidden;
    }
    .rockstar-tk-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 18px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.18);
      background: rgba(15, 23, 38, 0.9);
    }
    .rockstar-tk-title-wrap { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .rockstar-tk-title { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: 0.01em; }
    .rockstar-tk-sub { font-size: 12px; color: #9fb1c8; }
    .rockstar-tk-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .rockstar-tk-engine-badge {
      font-size: 11px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid rgba(56, 189, 248, 0.4);
      background: rgba(14, 116, 144, 0.22);
      color: #bae6fd;
      white-space: nowrap;
    }
    .rockstar-tk-engine-badge.is-dual {
      border-color: rgba(34, 197, 94, 0.45);
      background: rgba(21, 128, 61, 0.22);
      color: #bbf7d0;
    }
    .rockstar-tk-btn {
      appearance: none;
      min-height: 28px;
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: rgba(30, 41, 59, 0.72);
      color: #e2e8f0;
      font-size: 12px;
      font-weight: 500;
      padding: 6px 11px;
      border-radius: 8px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .rockstar-tk-btn:hover { background: rgba(51, 65, 85, 0.85); border-color: rgba(148, 163, 184, 0.5); }
    .rockstar-tk-btn.primary {
      background: #0369a1;
      border-color: #38bdf8;
      color: #f8fafc;
    }
    .rockstar-tk-btn.primary:hover { background: #075985; }
    .rockstar-tk-btn[aria-pressed="true"],
    .rockstar-tk-btn.is-active {
      background: rgba(56, 189, 248, 0.20);
      border-color: #38bdf8;
      color: #e0f2fe;
    }
    .rockstar-tk-upstream-panel {
      background: rgba(15, 23, 42, 0.78);
      border: 1px solid rgba(56, 189, 248, 0.34);
      border-radius: 10px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      font-size: 12px;
    }
    .rockstar-tk-upstream-panel[hidden] { display: none; }
    .rockstar-tk-upstream-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      color: #e2e8f0;
    }
    .rockstar-tk-upstream-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 6px;
    }
    .rockstar-tk-upstream-item {
      background: rgba(30, 41, 59, 0.72);
      border: 1px solid rgba(148, 163, 184, 0.2);
      border-radius: 7px;
      padding: 5px 8px;
    }
    .rockstar-tk-upstream-k { font-size: 10.5px; color: #94a3b8; }
    .rockstar-tk-upstream-v { font-size: 12px; font-weight: 600; color: #f8fafc; font-variant-numeric: tabular-nums; }
    .rockstar-tk-btn:focus-visible,
    .rockstar-tk-tab:focus-visible,
    .rockstar-tk-input:focus-visible,
    .rockstar-tk-select:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    .rockstar-tk-body {
      display: grid;
      grid-template-columns: 310px minmax(0, 1fr);
      min-height: 0;
      flex: 1;
      overflow: hidden;
    }
    .rockstar-tk-body.rockstar-tk-body-lab {
      grid-template-columns: 1fr;
    }
    .rockstar-tk-body.rockstar-tk-body-lab .rockstar-tk-sidebar,
    .rockstar-tk-body.rockstar-tk-body-lab .rockstar-tk-kpis,
    .rockstar-tk-body.rockstar-tk-body-lab .rockstar-tk-upstream-panel,
    .rockstar-tk-body.rockstar-tk-body-lab .rockstar-tk-status-line {
      display: none;
    }
    @media (max-width: 900px) {
      .rockstar-tk-body { grid-template-columns: 1fr; overflow-y: auto; }
    }
    .rockstar-tk-sidebar {
      padding: 14px 16px;
      border-right: 1px solid rgba(148, 163, 184, 0.16);
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
      background: rgba(11, 18, 30, 0.65);
    }
    .rockstar-tk-section-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #94a3b8;
      margin-bottom: 4px;
    }
    .rockstar-tk-field { display: flex; flex-direction: column; gap: 4px; }
    .rockstar-tk-field-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: 12px;
      color: #cbd5e1;
    }
    .rockstar-tk-val { font-variant-numeric: tabular-nums; color: #7dd3fc; font-weight: 600; }
    .rockstar-tk-input,
    .rockstar-tk-select {
      width: 100%;
      background: rgba(15, 23, 42, 0.85);
      color: #f1f5f9;
      border: 1px solid rgba(148, 163, 184, 0.28);
      border-radius: 7px;
      padding: 6px 8px;
      font-size: 12px;
    }
    .rockstar-tk-range { width: 100%; accent-color: #38bdf8; cursor: pointer; }
    .rockstar-tk-check {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: #cbd5e1;
      cursor: pointer;
    }
    .rockstar-tk-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 14px 18px;
      gap: 12px;
      overflow-y: auto;
    }
    .rockstar-tk-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
      gap: 10px;
    }
    .rockstar-tk-kpi {
      background: rgba(15, 23, 42, 0.72);
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 10px;
      padding: 9px 11px;
    }
    .rockstar-tk-kpi-label { font-size: 11px; color: #94a3b8; }
    .rockstar-tk-kpi-value {
      font-size: 16px;
      font-weight: 650;
      color: #f8fafc;
      font-variant-numeric: tabular-nums;
      margin-top: 2px;
    }
    .rockstar-tk-kpi-sub { font-size: 11px; color: #7dd3fc; margin-top: 2px; }
    .rockstar-tk-tabs {
      display: flex;
      gap: 6px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.18);
      padding-bottom: 8px;
      flex-wrap: wrap;
    }
    .rockstar-tk-tab {
      appearance: none;
      min-height: 28px;
      min-width: 24px;
      background: transparent;
      border: 1px solid transparent;
      color: #94a3b8;
      font-size: 12px;
      font-weight: 600;
      padding: 6px 12px;
      border-radius: 8px;
      cursor: pointer;
    }
    .rockstar-tk-tab[aria-selected="true"] {
      background: rgba(56, 189, 248, 0.16);
      border-color: rgba(56, 189, 248, 0.42);
      color: #e0f2fe;
    }
    .rockstar-tk-panel { display: none; flex-direction: column; gap: 10px; }
    .rockstar-tk-panel.is-active { display: flex; }
    .rockstar-tk-panel[hidden] { display: none; }
    .rockstar-tk-canvas-wrap {
      position: relative;
      background: #070d17;
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 10px;
      padding: 8px;
    }
    .rockstar-tk-canvas-skeleton {
      position: absolute;
      inset: 8px;
      z-index: 2;
      display: flex;
      align-items: center;
      padding: 12px;
      border-radius: 6px;
      background: var(--bg-panel, #070d17);
    }
    .rockstar-tk-canvas-skeleton[hidden] { display: none; }
    [data-theme='light'] .rockstar-tk-canvas-skeleton {
      background: var(--bg-canvas, #ebebe5);
    }
    .rockstar-tk-canvas { width: 100%; height: 340px; display: block; border-radius: 6px; }
    .rockstar-tk-table-wrap {
      max-height: 210px;
      overflow: auto;
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 8px;
    }
    .rockstar-tk-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .rockstar-tk-table th,
    .rockstar-tk-table td {
      padding: 6px 8px;
      text-align: right;
      border-bottom: 1px solid rgba(148, 163, 184, 0.12);
    }
    .rockstar-tk-table th:first-child,
    .rockstar-tk-table td:first-child { text-align: left; }
    .rockstar-tk-table th {
      position: sticky;
      top: 0;
      background: #111c2e;
      color: #cbd5e1;
      font-weight: 600;
    }
    .rockstar-tk-export-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .rockstar-tk-code {
      margin: 0;
      padding: 10px 12px;
      background: #060b14;
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 8px;
      color: #cbd5e1;
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.45;
      max-height: 210px;
      overflow: auto;
      white-space: pre;
    }
    .rockstar-tk-status-line {
      font-size: 11.5px;
      color: #94a3b8;
      display: flex;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    [data-theme='light'] .rockstar-tk-modal {
      background: var(--bg-panel, #fcfcf9);
      color: var(--text-primary, #111318);
      border-color: var(--border-strong, rgba(17, 19, 24, 0.22));
      box-shadow: var(--shadow-modal, 0 26px 68px rgba(15, 18, 26, 0.22));
    }
    [data-theme='light'] .rockstar-tk-header {
      background: var(--bg-surface-2, rgba(233, 233, 226, 0.94));
      border-bottom-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
    }
    [data-theme='light'] .rockstar-tk-sub,
    [data-theme='light'] .rockstar-tk-section-label,
    [data-theme='light'] .rockstar-tk-kpi-label,
    [data-theme='light'] .rockstar-tk-tab,
    [data-theme='light'] .rockstar-tk-status-line {
      color: var(--text-muted, #4b515e);
    }
    [data-theme='light'] .rockstar-tk-engine-badge {
      border-color: rgba(7, 89, 133, 0.36);
      background: rgba(14, 116, 144, 0.12);
      color: #075985;
    }
    [data-theme='light'] .rockstar-tk-engine-badge.is-dual {
      border-color: rgba(21, 128, 61, 0.38);
      background: rgba(22, 163, 74, 0.12);
      color: #166534;
    }
    [data-theme='light'] .rockstar-tk-btn {
      background: var(--bg-input, #ffffff);
      border-color: var(--border-strong, rgba(17, 19, 24, 0.25));
      color: var(--text-primary, #111318);
    }
    [data-theme='light'] .rockstar-tk-btn:hover {
      background: var(--bg-hover, rgba(17, 19, 24, 0.055));
      border-color: var(--border-strong, rgba(17, 19, 24, 0.35));
    }
    [data-theme='light'] .rockstar-tk-btn.primary {
      background: #0369a1;
      border-color: #075985;
      color: #ffffff;
    }
    [data-theme='light'] .rockstar-tk-btn.primary:hover {
      background: #075985;
    }
    [data-theme='light'] .rockstar-tk-btn[aria-pressed="true"],
    [data-theme='light'] .rockstar-tk-btn.is-active {
      background: rgba(7, 89, 133, 0.14);
      border-color: #075985;
      color: #075985;
    }
    [data-theme='light'] .rockstar-tk-upstream-panel {
      background: var(--bg-surface-2, rgba(233, 233, 226, 0.94));
      border-color: rgba(7, 89, 133, 0.36);
      color: var(--text-primary, #111318);
    }
    [data-theme='light'] .rockstar-tk-upstream-head { color: var(--text-primary, #111318); }
    [data-theme='light'] .rockstar-tk-upstream-item {
      background: var(--bg-input, #ffffff);
      border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
    }
    [data-theme='light'] .rockstar-tk-upstream-k { color: var(--text-muted, #4b515e); }
    [data-theme='light'] .rockstar-tk-upstream-v { color: var(--text-primary, #111318); }
    [data-theme='light'] .rockstar-tk-sidebar {
      background: var(--bg-surface, rgba(250, 250, 247, 0.96));
      border-right-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
    }
    [data-theme='light'] .rockstar-tk-field-head,
    [data-theme='light'] .rockstar-tk-check {
      color: var(--text-secondary, #2c313c);
    }
    [data-theme='light'] .rockstar-tk-val,
    [data-theme='light'] .rockstar-tk-kpi-sub {
      color: #075985;
    }
    [data-theme='light'] .rockstar-tk-input,
    [data-theme='light'] .rockstar-tk-select {
      background: var(--bg-input, #ffffff);
      color: var(--text-primary, #111318);
      border-color: var(--border-strong, rgba(17, 19, 24, 0.25));
    }
    [data-theme='light'] .rockstar-tk-kpi {
      background: var(--bg-surface-2, rgba(233, 233, 226, 0.94));
      border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
    }
    [data-theme='light'] .rockstar-tk-kpi-value {
      color: var(--text-primary, #111318);
    }
    [data-theme='light'] .rockstar-tk-tabs {
      border-bottom-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
    }
    [data-theme='light'] .rockstar-tk-tab[aria-selected="true"] {
      background: rgba(7, 89, 133, 0.12);
      border-color: rgba(7, 89, 133, 0.42);
      color: #075985;
    }
    [data-theme='light'] .rockstar-tk-canvas-wrap {
      background: var(--bg-canvas, #ebebe5);
      border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
    }
    [data-theme='light'] .rockstar-tk-table-wrap {
      border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
    }
    [data-theme='light'] .rockstar-tk-table th {
      background: var(--bg-surface-2, rgba(233, 233, 226, 0.94));
      color: var(--text-secondary, #2c313c);
    }
    [data-theme='light'] .rockstar-tk-table th,
    [data-theme='light'] .rockstar-tk-table td {
      border-bottom-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
    }
    [data-theme='light'] .rockstar-tk-code {
      background: var(--bg-canvas, #f3f3ef);
      border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
      color: var(--text-primary, #111318);
    }
    [data-theme='light'] .rockstar-tk-btn:focus-visible,
    [data-theme='light'] .rockstar-tk-tab:focus-visible,
    [data-theme='light'] .rockstar-tk-input:focus-visible,
    [data-theme='light'] .rockstar-tk-select:focus-visible {
      outline-color: var(--focus-ring);
    }
  `;
  document.head.appendChild(style);
}

export class RockstarToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      syncRovingTablistState(tabs, (b) => b.dataset.tab === this.activeTab);
      return bindRovingTablist(tl);
    });
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: RockstarToolkitModalOptions;
  private backdrop: HTMLDivElement | null = null;
  private params: RockstarToolkitParams = { ...DEFAULT_ROCKSTAR_PARAMS };
  private result: RockstarToolkitResponse | null = null;
  private status: RockstarEngineStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private envReady = false;
  private upstreamVersion: string | null = null;
  /** The package the last run used, once there is one. */
  private ranPackage: string | null = null;
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedRawBase64: string | null = null;
  private installBusy = false;
  private activeTab: RockstarTab = 'phase';
  private labView: LabView | null = null;
  private activeExport: ExportKind = 'cfg';
  private abortCtrl: AbortController | null = null;
  private statusAbortCtrl: AbortController | null = null;
  private requestGen = 0;
  private isOpenFlag = false;
  private previouslyFocused: HTMLElement | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;

  constructor(opts: RockstarToolkitModalOptions = {}) {
    this.opts = opts;
    injectRockstarToolkitStyles();
    this.ensureDom();
    this.el = this.backdrop!;
    this.resizeObserver = observeElementResize(
      this.backdrop?.querySelector('.rockstar-tk-main') ?? this.backdrop,
      () => {
        if (this.isOpenFlag && this.result) this.renderActiveVisual();
      },
    );
  }

  public isOpen(): boolean {
    return this.isOpenFlag;
  }

  public async open(openOpts?: { popout?: boolean; presetId?: string }): Promise<void> {
    injectRockstarToolkitStyles();
    this.ensureDom();
    if (!this.backdrop) return;

    const active = document.activeElement;
    this.previouslyFocused =
      active instanceof HTMLElement && active !== document.body ? active : null;
    this.isOpenFlag = true;
    this.backdrop.classList.add('is-open');
    this.backdrop.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (this.keydownHandler) {
      document.addEventListener('keydown', this.keydownHandler);
    }
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
    }
    const dialog = this.backdrop.querySelector<HTMLElement>('.rockstar-tk-modal') ?? this.backdrop;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');

    let applyPresetId: string | undefined;
    if (openOpts?.presetId) {
      const existing = resolveAppliedPresetParams(
        this.result?.presets ?? ROCKSTAR_PRESETS,
        openOpts.presetId,
      );
      if (existing) {
        this.params = existing;
        this.syncControlsFromParams();
      } else {
        applyPresetId = openOpts.presetId;
      }
    }

    void this.fetchStatus();
    await this.runSolve(applyPresetId);
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.statusAbortCtrl?.abort();
    this.statusAbortCtrl = null;
    this.isOpenFlag = false;
    if (this.keydownHandler) {
      document.removeEventListener('keydown', this.keydownHandler);
    }
    if (this.backdrop) {
      this.backdrop.classList.remove('is-open');
      this.backdrop.setAttribute('aria-hidden', 'true');
    }
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    this.opts.onClose?.();
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.keydownHandler) {
      document.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    this.backdrop?.remove();
    this.backdrop = null;
  }

  private ensureDom(): void {
    if (this.backdrop) return;
    const backdrop = document.createElement('div');
    backdrop.className = 'rockstar-tk-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'rockstar-tk-title');
    backdrop.setAttribute('aria-hidden', 'true');

    backdrop.innerHTML = `
      <div class="rockstar-tk-modal">
        <header class="rockstar-tk-header">
          <div class="rockstar-tk-title-wrap">
            <h2 class="rockstar-tk-title" id="rockstar-tk-title">ROCKSTAR / Consistent-Trees 6D Halo Finder</h2>
            <div class="rockstar-tk-sub">6D Phase-Space FOF Subhalo Finding, Spherical Overdensities, SHMF, and Merger-Tree MAH (Behroozi+13a,b)</div>
          </div>
          <div class="rockstar-tk-actions">
            <span class="rockstar-tk-engine-badge" data-slot="engine" role="status" aria-live="polite">Analytical Preview</span>
            <button type="button" class="rockstar-tk-btn" data-action="install-env" data-cursor="pointer" style="display:none;" data-tooltip="Install managed cgm environment (ytree, pynbody) for real upstream halo analysis">Install Managed Env (cgm)</button>
            <button type="button" class="rockstar-tk-btn" data-action="run-upstream" data-cursor="pointer" style="display:none;" data-tooltip="Run real upstream halo and merger-tree analysis in managed cgm env">Run Upstream</button>
            <button type="button" class="rockstar-tk-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Export halo and subhalo catalog as CSV">Export CSV</button>
            <button type="button" class="rockstar-tk-btn" data-action="export-json" data-cursor="pointer" data-tooltip="Export full halo catalog and engine provenance as JSON">Export JSON</button>
            <button type="button" class="rockstar-tk-btn" data-action="popout" data-cursor="pointer" aria-label="Pop out ROCKSTAR Studio in a new window">
              ${iconSvg('hex', 13)} Pop Out
            </button>
            <button type="button" class="rockstar-tk-btn" data-action="close" data-cursor="pointer" aria-label="Close ROCKSTAR">Close</button>
          </div>
        </header>
        <div class="rockstar-tk-body">
          <aside class="rockstar-tk-sidebar" aria-label="ROCKSTAR 6D halo finder parameters">
            <div>
              <div class="rockstar-tk-section-label">Astrophysics Preset</div>
              <div class="rockstar-tk-field">
                <label for="rockstar-preset" class="rockstar-tk-field-head"><span>Halo Regime</span></label>
                <select id="rockstar-preset" class="rockstar-tk-select" data-ctrl="preset" data-cursor="pointer">
                  <option value="mw_lstar">Milky Way L* Halo (z = 0.0)</option>
                  <option value="major_merger">Equal-Mass Major Merger (6D Split)</option>
                  <option value="coma_cluster">Rich Galaxy Cluster (Coma-like)</option>
                  <option value="dwarf_satellite">Classical Dwarf Halo</option>
                  <option value="highz_proto">High-z Protocluster Core (z = 2.5)</option>
                </select>
              </div>
            </div>

            <div>
              <div class="rockstar-tk-section-label">Host Halo & Cosmology</div>
              <div class="rockstar-tk-field">
                <label for="rockstar-logm" class="rockstar-tk-field-head">
                  <span>Host Mass log₁₀(M<sub>vir</sub> / M☉)</span>
                  <span class="rockstar-tk-val" data-val="log_host_mass">12.08</span>
                </label>
                <input id="rockstar-logm" class="rockstar-tk-range" type="range" min="9.5" max="15.2" step="0.05" value="12.08" data-ctrl="log_host_mass" />
              </div>
              <div class="rockstar-tk-field">
                <label for="rockstar-z" class="rockstar-tk-field-head">
                  <span>Redshift z</span>
                  <span class="rockstar-tk-val" data-val="redshift">0.00</span>
                </label>
                <input id="rockstar-z" class="rockstar-tk-range" type="range" min="0" max="5" step="0.05" value="0" data-ctrl="redshift" />
              </div>
              <div class="rockstar-tk-field">
                <label for="rockstar-cvir" class="rockstar-tk-field-head">
                  <span>NFW Concentration c<sub>vir</sub></span>
                  <span class="rockstar-tk-val" data-val="concentration">10.5</span>
                </label>
                <input id="rockstar-cvir" class="rockstar-tk-range" type="range" min="3" max="20" step="0.5" value="10.5" data-ctrl="concentration" />
              </div>
              <div class="rockstar-tk-field">
                <label for="rockstar-spin" class="rockstar-tk-field-head">
                  <span>Target Bullock Spin λ<sub>B</sub></span>
                  <span class="rockstar-tk-val" data-val="target_spin">0.036</span>
                </label>
                <input id="rockstar-spin" class="rockstar-tk-range" type="range" min="0.01" max="0.12" step="0.002" value="0.036" data-ctrl="target_spin" />
              </div>
            </div>

            <div>
              <div class="rockstar-tk-section-label">6D Phase-Space FOF Controls</div>
              <div class="rockstar-tk-field">
                <label for="rockstar-fof-l" class="rockstar-tk-field-head">
                  <span>3D Linking Length b<sub>3D</sub></span>
                  <span class="rockstar-tk-val" data-val="fof_linking_length">0.28</span>
                </label>
                <input id="rockstar-fof-l" class="rockstar-tk-range" type="range" min="0.16" max="0.42" step="0.01" value="0.28" data-ctrl="fof_linking_length" />
              </div>
              <div class="rockstar-tk-field">
                <label for="rockstar-fof-f" class="rockstar-tk-field-head">
                  <span>6D Subgroup Fraction f<sub>6D</sub></span>
                  <span class="rockstar-tk-val" data-val="fof_fraction">0.70</span>
                </label>
                <input id="rockstar-fof-f" class="rockstar-tk-range" type="range" min="0.35" max="0.90" step="0.02" value="0.70" data-ctrl="fof_fraction" />
              </div>
              <div class="rockstar-tk-field">
                <label for="rockstar-unb" class="rockstar-tk-field-head">
                  <span>Unbinding Threshold</span>
                  <span class="rockstar-tk-val" data-val="unbound_threshold">0.50</span>
                </label>
                <input id="rockstar-unb" class="rockstar-tk-range" type="range" min="0.20" max="0.80" step="0.05" value="0.50" data-ctrl="unbound_threshold" />
              </div>
              <div class="rockstar-tk-field">
                <label for="rockstar-nsubs" class="rockstar-tk-field-head">
                  <span>Injected Subhalos N<sub>sub</sub></span>
                  <span class="rockstar-tk-val" data-val="n_subhalos">12</span>
                </label>
                <input id="rockstar-nsubs" class="rockstar-tk-range" type="range" min="3" max="24" step="1" value="12" data-ctrl="n_subhalos" />
              </div>
              <div class="rockstar-tk-field">
                <label for="rockstar-mdef" class="rockstar-tk-field-head"><span>Mass Definition</span></label>
                <select id="rockstar-mdef" class="rockstar-tk-select" data-ctrl="mass_definition" data-cursor="pointer">
                  <option value="vir">Virial (Bryan &amp; Norman 1998)</option>
                  <option value="m200c">200c (200 × critical density)</option>
                  <option value="m500c">500c (500 × critical density)</option>
                  <option value="m200b">200b (200 × mean density)</option>
                </select>
              </div>
              <label class="rockstar-tk-check" for="rockstar-merger" data-cursor="pointer">
                <input id="rockstar-merger" type="checkbox" data-ctrl="include_major_merger" data-cursor="pointer" />
                <span>Include Major Merger Companion</span>
              </label>
            </div>

            <div>
              <div class="rockstar-tk-section-label">User Halo / Catalog Data</div>
              <div class="rockstar-tk-field">
                <input id="rockstar-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-ctrl="upload-file" style="display:none;" />
                <div style="display:flex;gap:6px;">
                  <button type="button" class="rockstar-tk-btn" data-action="upload-file" data-cursor="pointer" style="flex:1;">Upload CSV / FITS / JSON / HDF5</button>
                  <button type="button" class="rockstar-tk-btn" data-action="clear-upload" data-cursor="pointer" style="display:none;">Clear</button>
                </div>
                <span data-slot="upload-status" style="font-size:11px;color:var(--text-muted, #9fb1c8);">No user dataset loaded</span>
              </div>
            </div>

            <button type="button" class="rockstar-tk-btn primary" data-action="run" data-cursor="pointer">Run</button>
          </aside>

          <main class="rockstar-tk-main">
            <section class="rockstar-tk-kpis" aria-label="Primary halo summary metrics">
              <div class="rockstar-tk-kpi">
                <div class="rockstar-tk-kpi-label">Host log₁₀(M<sub>vir</sub> / M☉)</div>
                <div class="rockstar-tk-kpi-value" data-kpi="log_mvir">--</div>
                <div class="rockstar-tk-kpi-sub" data-kpi="rvir">R<sub>vir</sub> -- kpc</div>
              </div>
              <div class="rockstar-tk-kpi">
                <div class="rockstar-tk-kpi-label">R<sub>200c</sub> / R<sub>500c</sub></div>
                <div class="rockstar-tk-kpi-value" data-kpi="r200_500">--</div>
                <div class="rockstar-tk-kpi-sub" data-kpi="m200_500">M<sub>200c</sub> / M<sub>500c</sub></div>
              </div>
              <div class="rockstar-tk-kpi">
                <div class="rockstar-tk-kpi-label">Peak V<sub>max</sub> &amp; Spin λ<sub>B</sub></div>
                <div class="rockstar-tk-kpi-value" data-kpi="vmax_spin">--</div>
                <div class="rockstar-tk-kpi-sub" data-kpi="cvir_peebles">c<sub>vir</sub> --</div>
              </div>
              <div class="rockstar-tk-kpi">
                <div class="rockstar-tk-kpi-label" data-quantity="halos">6D Halos vs 3D FOF</div>
                <div class="rockstar-tk-kpi-value" data-kpi="halos_vs_3d">--</div>
                <div class="rockstar-tk-kpi-sub" data-kpi="fsub">f<sub>sub</sub> --</div>
              </div>
              <div class="rockstar-tk-kpi">
                <div class="rockstar-tk-kpi-label" data-quantity="mah_track">Formation Redshift z<sub>50</sub></div>
                <div class="rockstar-tk-kpi-value" data-kpi="z50">--</div>
                <div class="rockstar-tk-kpi-sub" data-kpi="mergers">Major mergers --</div>
              </div>
            </section>

            <section class="rockstar-tk-upstream-panel" data-slot="upstream-panel" hidden></section>

            <div class="rockstar-tk-tabs" role="tablist" aria-label="ROCKSTAR visualization views">
              <button type="button" class="rockstar-tk-tab" role="tab" id="rockstar-tab-phase" aria-controls="rockstar-panel-phase" aria-selected="true" tabindex="0" data-tab="phase" data-cursor="pointer">6D Phase-Space Map</button>
              <button type="button" class="rockstar-tk-tab" role="tab" id="rockstar-tab-shmf" aria-controls="rockstar-panel-shmf" aria-selected="false" tabindex="-1" data-tab="shmf" data-cursor="pointer" data-quantity="shmf">Subhalo Mass Function</button>
              <button type="button" class="rockstar-tk-tab" role="tab" id="rockstar-tab-mah" aria-controls="rockstar-panel-mah" aria-selected="false" tabindex="-1" data-tab="mah" data-cursor="pointer" data-quantity="mah_track">Consistent-Trees MAH</button>
              <button type="button" class="rockstar-tk-tab" role="tab" id="rockstar-tab-catalog" aria-controls="rockstar-panel-catalog" aria-selected="false" tabindex="-1" data-tab="catalog" data-cursor="pointer">Catalog &amp; Exporters</button>
              <button type="button" class="rockstar-tk-tab" role="tab" id="rockstar-tab-lab" aria-controls="rockstar-panel-lab" aria-selected="false" tabindex="-1" data-tab="lab" data-cursor="pointer" data-tooltip="Runs Rockstar or consistent-trees analysis on your halo catalog">Your data</button>
            </div>

            <section id="rockstar-panel-phase" class="rockstar-tk-panel is-active" role="tabpanel" aria-labelledby="rockstar-tab-phase" data-panel="phase">
              <div class="rockstar-tk-canvas-wrap">
                <div class="rockstar-tk-canvas-skeleton" data-slot="phase-skeleton" hidden></div>
                <canvas role="img" class="rockstar-tk-canvas" data-canvas="phase" data-cursor="crosshair" width="840" height="340" aria-label="2D spatial and radial phase-space halo map"></canvas>
              </div>
            </section>

            <section id="rockstar-panel-shmf" class="rockstar-tk-panel" role="tabpanel" aria-labelledby="rockstar-tab-shmf" data-panel="shmf">
              <div class="rockstar-tk-canvas-wrap">
                <div class="rockstar-tk-canvas-skeleton" data-slot="shmf-skeleton" hidden></div>
                <canvas role="img" class="rockstar-tk-canvas" data-canvas="shmf" data-cursor="crosshair" width="840" height="340" aria-label="Subhalo mass function cumulative distribution"></canvas>
              </div>
            </section>

            <section id="rockstar-panel-mah" class="rockstar-tk-panel" role="tabpanel" aria-labelledby="rockstar-tab-mah" data-panel="mah">
              <div class="rockstar-tk-canvas-wrap">
                <div class="rockstar-tk-canvas-skeleton" data-slot="mah-skeleton" hidden></div>
                <canvas role="img" class="rockstar-tk-canvas" data-canvas="mah" data-cursor="crosshair" width="840" height="340" aria-label="Consistent-Trees main-progenitor mass accretion history"></canvas>
              </div>
            </section>

            <section id="rockstar-panel-catalog" class="rockstar-tk-panel" role="tabpanel" aria-labelledby="rockstar-tab-catalog" data-panel="catalog">
              <div class="rockstar-tk-table-wrap">
                <table class="rockstar-tk-table" aria-label="Detected ROCKSTAR halo and subhalo catalog">
                  <thead>
                    <tr>
                      <th>ID / Type</th>
                      <th>N<sub>p</sub></th>
                      <th>log₁₀ M<sub>vir</sub></th>
                      <th>R<sub>vir</sub> (kpc)</th>
                      <th>V<sub>max</sub> (km s⁻¹)</th>
                      <th>c<sub>vir</sub></th>
                      <th>λ<sub>B</sub></th>
                      <th>f<sub>bound</sub></th>
                    </tr>
                  </thead>
                  <tbody data-slot="catalog-rows"></tbody>
                </table>
              </div>

              <div class="rockstar-tk-export-bar">
                <div class="rockstar-tk-actions">
                  <button type="button" class="rockstar-tk-btn is-active" aria-pressed="true" data-export-tab="cfg" data-cursor="pointer">rockstar.cfg</button>
                  <button type="button" class="rockstar-tk-btn" aria-pressed="false" data-export-tab="sh" data-cursor="pointer">run_rockstar.sh</button>
                  <button type="button" class="rockstar-tk-btn" aria-pressed="false" data-export-tab="py" data-cursor="pointer">Python (ytree)</button>
                  <button type="button" class="rockstar-tk-btn" aria-pressed="false" data-export-tab="bib" data-cursor="pointer">BibTeX</button>
                </div>
                <div class="rockstar-tk-actions">
                  <button type="button" class="rockstar-tk-btn" data-action="copy-export" data-cursor="pointer">Copy</button>
                  <button type="button" class="rockstar-tk-btn primary" data-action="download-export" data-cursor="pointer">Download</button>
                </div>
              </div>
              <pre class="rockstar-tk-code" data-slot="export-preview"></pre>
            </section>

            <section id="rockstar-panel-lab" class="rockstar-tk-panel" role="tabpanel" aria-labelledby="rockstar-tab-lab" data-panel="lab" hidden></section>

            <footer class="rockstar-tk-status-line" data-slot="status-line">
              <span>Ready</span>
              <span>Behroozi et al. (2013a,b)</span>
            </footer>
          </main>
        </div>
      </div>
    `;

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.close();
    });

    backdrop.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    backdrop.querySelector('[data-action="run"]')?.addEventListener('click', () => {
      void this.runSolve();
    });
    backdrop.querySelector('[data-action="install-env"]')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });
    backdrop.querySelector('[data-action="run-upstream"]')?.addEventListener('click', () => {
      void this.runUpstreamModel();
    });
    backdrop.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      this.exportCsv();
    });
    backdrop.querySelector('[data-action="export-json"]')?.addEventListener('click', () => {
      this.exportJson();
    });
    const uploadInput = backdrop.querySelector<HTMLInputElement>('[data-ctrl="upload-file"]');
    backdrop.querySelector('[data-action="upload-file"]')?.addEventListener('click', () => {
      uploadInput?.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleUploadedFile(file);
      uploadInput.value = '';
    });
    backdrop.querySelector('[data-action="clear-upload"]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.uploadedRawBase64 = null;
      this.syncUploadUi();
      this.renderResult();
    });
    backdrop.querySelector('[data-action="popout"]')?.addEventListener('click', () => this.openPopout());
    backdrop.querySelector('[data-action="copy-export"]')?.addEventListener('click', () => {
      void this.copyCurrentExport();
    });
    backdrop.querySelector('[data-action="download-export"]')?.addEventListener('click', () => {
      this.downloadCurrentExport();
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as RockstarTab;
        this.switchTab(tab);
      });
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-export-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeExport = btn.dataset.exportTab as ExportKind;
        this.renderExportPreview();
      });
    });

    this.wireControls(backdrop);

    this.keydownHandler = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && this.isOpenFlag && e.key === 'Escape') {
        consumeEscapeEvent(e);
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        this.close();
      }
    };
    document.body.appendChild(backdrop);
    this.backdrop = backdrop;
  }

  private wireControls(root: HTMLElement): void {
    const presetSel = root.querySelector<HTMLSelectElement>('[data-ctrl="preset"]');
    presetSel?.addEventListener('change', () => {
      const pid = presetSel.value;
      const found = (this.result?.presets ?? ROCKSTAR_PRESETS).find((p) => p.id === pid);
      if (found) {
        this.params = { ...found.params };
        this.syncControlsFromParams();
        void this.runSolve();
      } else {
        void this.runSolve(pid);
      }
    });

    const numKeys: (keyof RockstarToolkitParams)[] = [
      'log_host_mass',
      'redshift',
      'concentration',
      'target_spin',
      'fof_linking_length',
      'fof_fraction',
      'unbound_threshold',
      'n_subhalos',
    ];
    for (const key of numKeys) {
      const inp = root.querySelector<HTMLInputElement>(`[data-ctrl="${key}"]`);
      if (!inp) continue;
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        if (Number.isFinite(v)) {
          (this.params as unknown as Record<string, unknown>)[key] = v;
          this.updateControlReadout(key, v);
        }
      });
      inp.addEventListener('change', () => {
        void this.runSolve();
      });
    }

    const mdefSel = root.querySelector<HTMLSelectElement>('[data-ctrl="mass_definition"]');
    mdefSel?.addEventListener('change', () => {
      this.params.mass_definition = mdefSel.value as RockstarMassDef;
      void this.runSolve();
    });

    const mergerChk = root.querySelector<HTMLInputElement>('[data-ctrl="include_major_merger"]');
    mergerChk?.addEventListener('change', () => {
      this.params.include_major_merger = mergerChk.checked;
      void this.runSolve();
    });
  }

  private updateControlReadout(key: string, val: number): void {
    const span = this.backdrop?.querySelector<HTMLElement>(`[data-val="${key}"]`);
    if (!span) return;
    if (key === 'n_subhalos') {
      span.textContent = String(Math.round(val));
    } else if (key === 'target_spin') {
      span.textContent = formatFinite(val, 3);
    } else if (key === 'concentration') {
      span.textContent = formatFinite(val, 1);
    } else {
      span.textContent = formatFinite(val, 2);
    }
  }

  private syncControlsFromParams(): void {
    if (!this.backdrop) return;
    const setVal = (ctrl: string, value: string | number) => {
      const el = this.backdrop?.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-ctrl="${ctrl}"]`);
      if (el) el.value = String(value);
      if (typeof value === 'number') this.updateControlReadout(ctrl, value);
    };
    setVal('log_host_mass', this.params.log_host_mass);
    setVal('redshift', this.params.redshift);
    setVal('concentration', this.params.concentration);
    setVal('target_spin', this.params.target_spin);
    setVal('fof_linking_length', this.params.fof_linking_length);
    setVal('fof_fraction', this.params.fof_fraction);
    setVal('unbound_threshold', this.params.unbound_threshold);
    setVal('n_subhalos', this.params.n_subhalos);
    setVal('mass_definition', this.params.mass_definition);
    if (this.params.preset_id) setVal('preset', this.params.preset_id);
    const mergerChk = this.backdrop.querySelector<HTMLInputElement>('[data-ctrl="include_major_merger"]');
    if (mergerChk) mergerChk.checked = this.params.include_major_merger;
  }

  private ensureLabViewMounted(): void {
    const host = this.backdrop?.querySelector<HTMLElement>('#rockstar-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('rockstar', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.switchTab('phase'),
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

  private switchTab(tab: RockstarTab): void {
    this.activeTab = tab;
    if (!this.backdrop) return;
    const tabs = Array.from(this.backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]'));
    syncRovingTablistState(tabs, (btn) => btn.dataset.tab === tab);
    const isLab = tab === 'lab';
    this.backdrop.querySelector('.rockstar-tk-body')?.classList.toggle('rockstar-tk-body-lab', isLab);
    const badge = this.backdrop.querySelector<HTMLElement>('[data-slot="engine"]');
    if (badge) badge.hidden = isLab;
    this.backdrop.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const active = panel.dataset.panel === tab;
      panel.classList.toggle('is-active', active);
      panel.hidden = !active;
    });
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.renderActiveVisual();
  }

  private openPopout(): void {
    const baseHref = typeof window !== 'undefined' ? window.location.href : 'http://127.0.0.1/';
    const rawUrl = buildToolkitUrl('rockstar', baseHref);
    const url = new URL(rawUrl);
    url.searchParams.delete('workflow');
    url.searchParams.delete('step');
    url.searchParams.delete('lab');
    const win = openPopoutWindow(url.toString());
    if (win) {
      try {
        win.opener = null;
      } catch {
        // Cross-origin or already detached
      }
    }
  }

  private currentProvenance() {
    const s = this.status;
    const pkgLabel = this.ranPackage ?? (s?.rockstar_available
      ? 'rockstar'
      : s?.ytree_available && s?.pynbody_available
        ? 'ytree + pynbody'
        : s?.ytree_available
          ? 'ytree'
          : s?.pynbody_available
            ? 'pynbody'
            : this.envReady
              ? 'ytree + pynbody'
              : 'rockstar / ytree');
    const upstreamInstalled = Boolean(s?.external_bridge_ready || this.envReady);
    const ver = this.upstreamVersion ?? s?.ytree_version ?? s?.pynbody_version ?? null;
    return formatEngineProvenance({
      toolkitName: 'ROCKSTAR',
      packageLabel: pkgLabel,
      envGroup: 'cgm',
      activeMode: this.activeEngineMode,
      upstreamInstalled,
      upstreamVersion: ver,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    const badge = this.backdrop?.querySelector<HTMLElement>('[data-slot="engine"]');
    if (badge) {
      badge.textContent = prov.badgeText;
      badge.classList.toggle('is-dual', prov.isUpstream || prov.upstreamInstalled);
      badge.dataset.tooltip = prov.tooltip;
    }
    const installBtn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    const upstreamBtn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private async handleUploadedFile(file: File): Promise<void> {
    const st = this.backdrop?.querySelector<HTMLElement>('[data-slot="upload-status"]');
    const statusLine = this.backdrop?.querySelector<HTMLElement>('[data-slot="status-line"]');
    try {
      const ds = await parseUploadedToolkitFile(file);
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const rawB64 = rawBytes.length <= 12 * 1024 * 1024 ? encodeBytesBase64(rawBytes) : null;

      if (ds.format === 'hdf5') {
        let inspectOk = false;
        let inspectJson: Record<string, unknown> = {};
        try {
          const resp = await fetch(
            `${API_BASE}/api/toolkit-upload/inspect?toolkit=rockstar&filename=${encodeURIComponent(file.name)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: rawBytes,
            },
          );
          if (resp.ok) {
            inspectJson = (await resp.json()) as Record<string, unknown>;
            inspectOk = true;
          }
        } catch {
          inspectOk = false;
        }
        const h5pyOk = inspectJson.h5py_available === true;
        const h5Groups = Array.isArray(inspectJson.h5_groups) ? inspectJson.h5_groups : [];
        const h5Datasets = Array.isArray(inspectJson.h5_datasets) ? inspectJson.h5_datasets : [];
        if (inspectOk && h5pyOk && (h5Datasets.length > 0 || h5Groups.length > 0)) {
          const summaryText = typeof inspectJson.summary === 'string'
            ? `${file.name}: ${inspectJson.summary}`
            : ds.summary;
          this.uploadedDataset = { ...ds, summary: summaryText };
          this.uploadedRawBase64 = rawB64;
          this.syncUploadUi();
          if (statusLine) {
            statusLine.innerHTML = `<span>Inspected ${escapeHtml(summaryText)}</span><span>Behroozi et al. (2013a,b)</span>`;
          }
          this.opts.onNotify?.('Inspected HDF5 dataset', summaryText);
          this.renderResult();
          return;
        }
        this.uploadedDataset = null;
        this.uploadedRawBase64 = null;
        this.syncUploadUi();
        const rejectMsg = 'HDF5 binary tables require server h5py (managed cgm env) and cannot be plotted client-side with 0 rows; upload CSV/TSV/JSON/FITS or install the cgm env.';
        if (st) st.textContent = `Upload error: ${rejectMsg}`;
        if (statusLine) {
          statusLine.innerHTML = `<span>${escapeHtml(rejectMsg)}</span><span>Behroozi et al. (2013a,b)</span>`;
        }
        this.opts.onNotify?.('HDF5 table inspection unavailable', rejectMsg);
        return;
      }

      if (ds.rowCount === 0) {
        throw new Error(`Uploaded file ${file.name} contains 0 data rows`);
      }

      this.uploadedDataset = ds;
      this.uploadedRawBase64 = rawB64;
      this.syncUploadUi();
      if (statusLine) {
        statusLine.innerHTML = `<span>Loaded ${escapeHtml(ds.summary)}</span><span>Behroozi et al. (2013a,b)</span>`;
      }
      this.opts.onNotify?.('Loaded user dataset', ds.summary);
      await this.runSolve();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (st) st.textContent = `Upload error: ${msg}`;
      this.opts.onNotify?.('Upload failed', msg);
    }
  }

  private syncUploadUi(): void {
    const st = this.backdrop?.querySelector<HTMLElement>('[data-slot="upload-status"]');
    const clr = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (st) st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user dataset loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    const statusLine = this.backdrop?.querySelector<HTMLElement>('[data-slot="status-line"]');
    if (btn) btn.disabled = true;
    const res = await triggerToolkitEnvInstall({
      envGroup: 'cgm',
      onProgress: (txt) => {
        if (statusLine) {
          statusLine.innerHTML = `<span>Installing cgm env: ${escapeHtml(txt.slice(0, 72))}</span><span>Managed uv env</span>`;
        }
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.opts.onNotify?.('Managed cgm environment ready', 'ytree and pynbody installed for halo/merger-tree analysis');
      await this.fetchStatus();
    } else {
      if (statusLine) {
        statusLine.innerHTML = `<span>Managed env install failed: ${escapeHtml(res.error ?? 'Unknown error')}</span><span>Check server logs</span>`;
      }
      this.renderEngineBadge();
    }
  }

  private renderUpstreamPanel(): void {
    const panel = this.backdrop?.querySelector<HTMLElement>('[data-slot="upstream-panel"]');
    if (!panel) return;
    const up = this.upstreamResult;
    if (!up) {
      panel.hidden = true;
      panel.innerHTML = '';
      return;
    }

    const mode = up.engine_mode === 'upstream' ? 'upstream' : 'analytical_preview';
    const pkg = typeof up.package === 'string' && up.package ? up.package : 'rockstar / ytree';
    const ver = typeof up.version === 'string' && up.version ? ` v${up.version}` : '';
    const heading = mode === 'upstream'
      ? `Real Upstream Execution (${pkg}${ver})`
      : 'Analytical Preview (Upstream Unavailable)';
    const summaryObj =
      up.summary && typeof up.summary === 'object' && !Array.isArray(up.summary)
        ? (up.summary as Record<string, unknown>)
        : {};
    const entries = Object.entries(summaryObj).filter(([, v]) =>
      typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean',
    );
    const itemsHtml = entries
      .slice(0, 10)
      .map(([k, v]) => {
        const valText =
          typeof v === 'number'
            ? Math.abs(v) >= 1e5 || (Math.abs(v) > 0 && Math.abs(v) < 1e-3)
              ? v.toExponential(3)
              : formatFinite(v, 3)
            : String(v);
        return `<div class="rockstar-tk-upstream-item"><div class="rockstar-tk-upstream-k">${escapeHtml(k)}</div><div class="rockstar-tk-upstream-v">${escapeHtml(valText)}</div></div>`;
      })
      .join('');
    const errText = typeof up.error === 'string' && up.error ? `<div style="color:#fca5a5;">${escapeHtml(up.error)}</div>` : '';
    const warnList = Array.isArray(up.warnings)
      ? up.warnings.filter((w): w is string => typeof w === 'string' && w.length > 0)
      : [];
    const warnHtml = warnList.length > 0
      ? `<div style="font-size:11px;color:#fbbf24;">${escapeHtml(warnList.join('; '))}</div>`
      : '';

    panel.hidden = false;
    panel.innerHTML = `
      <div class="rockstar-tk-upstream-head" role="status" aria-live="polite">
        <span>${escapeHtml(heading)}</span>
        <span style="font-size:11px;opacity:0.85;">${escapeHtml(mode === 'upstream' ? 'Managed cgm env' : 'Built-in Rust fallback')}</span>
      </div>
      ${itemsHtml ? `<div class="rockstar-tk-upstream-grid">${itemsHtml}</div>` : ''}
      ${errText}
      ${warnHtml}
    `;
  }

  private setColdLoading(active: boolean): void {
    if (!this.backdrop) return;
    const slots: Array<{ slot: string; label: string }> = [
      { slot: 'phase-skeleton', label: 'Running 6D phase-space ROCKSTAR halo finder' },
      { slot: 'shmf-skeleton', label: 'Computing subhalo mass function' },
      { slot: 'mah-skeleton', label: 'Computing Consistent-Trees mass accretion history' },
    ];
    for (const { slot, label } of slots) {
      const el = this.backdrop.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (!el) continue;
      if (active) {
        el.hidden = false;
        el.innerHTML = renderSkeletonCardStack({
          label,
          cards: [
            { titleWidth: 44, lineWidths: [90, 82, 74] },
            { titleWidth: 36, lineWidths: [78, 64], compact: true },
          ],
        });
      } else {
        el.hidden = true;
        el.innerHTML = '';
      }
    }
    const tbody = this.backdrop.querySelector<HTMLElement>('[data-slot="catalog-rows"]');
    if (tbody) {
      if (active) {
        tbody.innerHTML = `<tr><td colspan="8">${renderSkeletonLines({
          label: 'Loading ROCKSTAR halo catalog',
          widths: [86, 74, 62],
          compact: true,
        })}</td></tr>`;
      } else if (tbody.innerHTML.includes('cgs-skeleton-stack')) {
        tbody.innerHTML = '';
      }
    }
  }

  private async runUpstreamModel(): Promise<void> {
    if (!this.uploadedRawBase64) return this.runSolve(undefined, true);
    const statusLine = this.backdrop?.querySelector<HTMLElement>('[data-slot="status-line"]');
    if (statusLine) {
      statusLine.innerHTML = '<span>Running upstream ROCKSTAR / ytree / pynbody analysis...</span><span>Managed cgm env</span>';
    }
    const upstreamPanel = this.backdrop?.querySelector<HTMLElement>('[data-slot="upstream-panel"]');
    if (upstreamPanel) {
      upstreamPanel.hidden = false;
      upstreamPanel.innerHTML = renderSkeletonCardStack({
        label: 'Running upstream ROCKSTAR halo analysis',
        cards: [{ titleWidth: 48, lineWidths: [86, 72], compact: true }],
      });
    }
    try {
      const body: Record<string, unknown> = {
        params: this.params,
        uploaded_rows: this.uploadedDataset?.rows.slice(0, 250) ?? [],
      };
      if (this.uploadedRawBase64 && this.uploadedDataset) {
        body.filename = this.uploadedDataset.filename;
        body.content_base64 = this.uploadedRawBase64;
      }

      const resp = await fetch(`${API_BASE}/api/toolkits/rockstar/upstream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        engine_mode?: string;
        package?: string;
        version?: string | null;
        error?: string;
      };
      this.upstreamResult = data as Record<string, unknown>;
      if (resp.ok && data.ok && data.engine_mode === 'upstream') {
        this.activeEngineMode = 'upstream';
        this.ranPackage = data.package ?? null;
        this.upstreamVersion = data.version ?? this.status?.ytree_version ?? this.status?.pynbody_version ?? null;
        this.renderEngineBadge();
        this.renderUpstreamPanel();
        if (statusLine) {
          const verTag = data.version ? ` v${data.version}` : '';
          statusLine.innerHTML = `<span>Upstream ${escapeHtml(data.package ?? 'ytree')}${escapeHtml(verTag)} completed</span><span>Behroozi et al. (2013a,b)</span>`;
        }
        return;
      }

      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      this.renderUpstreamPanel();
      if (statusLine) {
        const msg = data.error ?? 'Analytical Preview active (upstream cgm env / rockstar not installed)';
        statusLine.innerHTML = `<span>${escapeHtml(msg)}</span><span>Behroozi et al. (2013a,b)</span>`;
      }
    } catch (err) {
      this.upstreamResult = {
        ok: false,
        engine_mode: 'analytical_preview',
        error: err instanceof Error ? err.message : String(err),
      };
      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      this.renderUpstreamPanel();
      if (statusLine) {
        statusLine.innerHTML = `<span>Upstream unavailable: ${escapeHtml(err instanceof Error ? err.message : String(err))}</span><span>Analytical Preview</span>`;
      }
    }
  }

  private exportCsv(): void {
    if (!this.result) return;
    exportToolkitCsv(
      `rockstar_${this.params.preset_id ?? 'custom'}_halos.csv`,
      [
        'id',
        'parent_id',
        'is_subhalo',
        'n_particles',
        'bound_fraction',
        'm_vir_msun',
        'log_m_vir',
        'r_vir_kpc',
        'm_200c_msun',
        'r_200c_kpc',
        'v_max_kms',
        'c_vir',
        'spin_bullock',
        'spin_peebles',
      ],
      this.result.halos.map((h) => [
        h.id,
        h.parent_id,
        h.is_subhalo,
        h.n_particles,
        h.bound_fraction,
        h.m_vir_msun,
        h.log_m_vir,
        h.r_vir_kpc,
        h.m_200c_msun,
        h.r_200c_kpc,
        h.v_max_kms,
        h.c_vir,
        h.spin_bullock,
        h.spin_peebles,
      ]),
    );
    this.opts.onNotify?.('Exported ROCKSTAR CSV', `${this.result.halos.length} halos`);
  }

  private exportJson(): void {
    if (!this.result) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `rockstar_${this.params.preset_id ?? 'custom'}.json`,
      {
        toolkit: 'rockstar',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: 'cgm',
        upstream_version: this.upstreamVersion ?? this.status?.ytree_version ?? this.status?.pynbody_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.params,
      this.upstreamResult ? { result: this.result, upload_result: this.upstreamResult } : this.result,
    );
    this.opts.onNotify?.('Exported ROCKSTAR JSON', prov.badgeText);
  }

  private async fetchStatus(): Promise<void> {
    this.statusAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.statusAbortCtrl = ctrl;
    try {
      const [resp, envReady] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/rockstar/status`, { signal: ctrl.signal }),
        probeToolkitEnvReady('cgm', { signal: ctrl.signal }),
      ]);
      if (ctrl.signal.aborted) return;
      this.envReady = envReady;
      if (resp.ok) {
        this.status = (await resp.json()) as RockstarEngineStatus;
      }
      this.renderEngineBadge();
    } catch {
      this.renderEngineBadge();
    }
  }

  private async runSolve(applyPresetId?: string, requireUpstream = false): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const gen = ++this.requestGen;

    const statusLine = this.backdrop?.querySelector<HTMLElement>('[data-slot="status-line"]');
    if (statusLine) {
      statusLine.innerHTML = '<span>Running 6D phase-space FOF and Consistent-Trees solver...</span><span>Behroozi et al. (2013a,b)</span>';
    }
    if (!this.result) {
      this.setColdLoading(true);
    }

    try {
      const runBody: Record<string, unknown> = { ...this.params };
      if (this.uploadedDataset && this.uploadedDataset.rows.length > 0) {
        runBody.uploaded_rows = this.uploadedDataset.rows.slice(0, 250);
      }
      if (requireUpstream) runBody.engine_mode = 'upstream';
      const resp = await fetch(`${API_BASE}/api/toolkits/rockstar/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(runBody),
        signal: ctrl.signal,
      });
      const data = (await resp.json()) as RockstarToolkitResponse & { error?: string; upstream_version?: string };
      if (!resp.ok) throw new Error(data.error ?? `HTTP ${resp.status}`);
      if (gen !== this.requestGen) return;

      const appliedPreset = resolveAppliedPresetParams(data.presets, applyPresetId);
      if (appliedPreset) {
        this.params = appliedPreset;
        this.syncControlsFromParams();
        await this.runSolve();
        return;
      }

      this.result = data;
      this.params = { ...data.params };
      this.activeEngineMode = engineModeOf(data);
      const ran = (data as { engine_provenance?: unknown }).engine_provenance;
      this.ranPackage = isEngineProvenanceRecord(ran) && ran.kind === 'upstream' ? ran.package : null;
      this.upstreamResult = null;
      this.upstreamVersion = data.upstream_version ?? null;
      this.renderEngineBadge();
      this.renderUpstreamPanel();
      this.syncControlsFromParams();
      this.renderResult();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      this.setColdLoading(false);
      if (statusLine) {
        statusLine.innerHTML = `<span>Solver error: ${escapeHtml(String(err))}</span><span>Check local server</span>`;
      }
    }
  }

  private renderResult(): void {
    if (!this.result || !this.backdrop) return;
    this.setColdLoading(false);
    const r = this.result;
    const h = r.host_halo;

    const setKpi = (key: string, html: string) => {
      const el = this.backdrop?.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (el) el.innerHTML = html;
    };

    setKpi('log_mvir', escapeHtml(formatFinite(h.log_m_vir, 2)));
    setKpi('rvir', `R<sub>vir</sub> ${escapeHtml(formatFinite(h.r_vir_kpc, 1))} kpc (Δ<sub>vir</sub> ${escapeHtml(formatFinite(r.delta_vir, 1))})`);
    setKpi('r200_500', `${escapeHtml(formatFinite(h.r_200c_kpc, 1))} / ${escapeHtml(formatFinite(h.r_500c_kpc, 1))} kpc`);
    setKpi(
      'm200_500',
      `log₁₀ M<sub>200c</sub> ${escapeHtml(formatFinite(Math.log10(Math.max(h.m_200c_msun, 1)), 2))}, M<sub>500c</sub> ${escapeHtml(formatFinite(Math.log10(Math.max(h.m_500c_msun, 1)), 2))}`,
    );
    setKpi('vmax_spin', `${escapeHtml(formatFinite(h.v_max_kms, 1))} km s⁻¹, ${escapeHtml(formatFinite(h.spin_bullock, 3))}`);
    setKpi('cvir_peebles', `c<sub>vir</sub> ${escapeHtml(formatFinite(h.c_vir, 1))}, λ<sub>P</sub> ${escapeHtml(formatFinite(h.spin_peebles, 3))}${quantityNote(r, 'host_halo.spin_peebles')}`);
    setKpi('halos_vs_3d', `${r.total_halos_found} vs ${r.fof_3d_group_count}`);
    setKpi('fsub', `${r.subhalo_count} subhalos (f<sub>sub</sub> ${escapeHtml(formatFinite(r.subhalo_mass_fraction * 100, 1))}%)`);
    setKpi('z50', `z = ${escapeHtml(formatFinite(r.trees_summary.z_half_mass, 2))}`);
    setKpi(
      'mergers',
      `${r.trees_summary.major_merger_count} major, ${r.trees_summary.phantom_steps_repaired} repaired`,
    );

    markQuantities(this.backdrop, r);

    // Populate halo catalog table (including uploaded catalog rows when present)
    const tbody = this.backdrop.querySelector<HTMLElement>('[data-slot="catalog-rows"]');
    if (tbody) {
      const nativeRows = r.halos
        .slice(0, 24)
        .map((halo) => {
          const note = halo.id === h.id ? '' : quantityNote(r, 'halos');
          const role = halo.is_subhalo ? `Subhalo #${halo.id} (host ${halo.parent_id ?? 0})` : `Host #${halo.id}`;
          return `<tr>
            <td>${escapeHtml(role + note)}</td>
            <td>${halo.n_particles}</td>
            <td>${escapeHtml(formatFinite(halo.log_m_vir, 2))}</td>
            <td>${escapeHtml(formatFinite(halo.r_vir_kpc, 1))}</td>
            <td>${escapeHtml(formatFinite(halo.v_max_kms, 1))}</td>
            <td>${escapeHtml(formatFinite(halo.c_vir, 1))}</td>
            <td>${escapeHtml(formatFinite(halo.spin_bullock, 3))}</td>
            <td>${escapeHtml(formatFinite(halo.bound_fraction * 100, 0))}%</td>
          </tr>`;
        })
        .join('');

      let uploadedRowsHtml = '';
      if (this.uploadedDataset && this.uploadedDataset.rows.length > 0) {
        const ds = this.uploadedDataset;
        const mCol = findMatchingColumn(ds, ['log_m_vir', 'm_vir_msun', 'm_sub', 'log_m_sub', 'm_vir', 'mass']);
        const npCol = findMatchingColumn(ds, ['n_particles', 'np']);
        const rCol = findMatchingColumn(ds, ['r_vir_kpc', 'r_vir']);
        const vCol = findMatchingColumn(ds, ['v_max_kms', 'v_max']);
        const cCol = findMatchingColumn(ds, ['c_vir']);
        const sCol = findMatchingColumn(ds, ['spin_bullock', 'spin']);
        const bfCol = findMatchingColumn(ds, ['bound_fraction']);
        uploadedRowsHtml = ds.rows
          .slice(0, 12)
          .map((row, idx) => {
            const rawM = mCol ? row[mCol] : null;
            const logM =
              typeof rawM === 'number' && Number.isFinite(rawM)
                ? (mCol?.toLowerCase().includes('log') ? rawM : rawM > 0 ? Math.log10(rawM) : Number.NaN)
                : Number.NaN;
            const npVal = npCol && typeof row[npCol] === 'number' ? String(Math.round(row[npCol] as number)) : '--';
            const rVal = rCol && typeof row[rCol] === 'number' ? formatFinite(row[rCol] as number, 1) : '--';
            const vVal = vCol && typeof row[vCol] === 'number' ? formatFinite(row[vCol] as number, 1) : '--';
            const cVal = cCol && typeof row[cCol] === 'number' ? formatFinite(row[cCol] as number, 1) : '--';
            const sVal = sCol && typeof row[sCol] === 'number' ? formatFinite(row[sCol] as number, 3) : '--';
            const bfVal = bfCol && typeof row[bfCol] === 'number' ? `${formatFinite((row[bfCol] as number) * 100, 0)}%` : '--';
            return `<tr>
              <td>${escapeHtml(`Uploaded #${idx + 1}`)}</td>
              <td>${escapeHtml(npVal)}</td>
              <td>${escapeHtml(formatFinite(logM, 2))}</td>
              <td>${escapeHtml(rVal)}</td>
              <td>${escapeHtml(vVal)}</td>
              <td>${escapeHtml(cVal)}</td>
              <td>${escapeHtml(sVal)}</td>
              <td>${escapeHtml(bfVal)}</td>
            </tr>`;
          })
          .join('');
      }
      tbody.innerHTML = `${nativeRows}${uploadedRowsHtml}`;
    }

    this.renderExportPreview();
    this.renderActiveVisual();

    const statusLine = this.backdrop.querySelector<HTMLElement>('[data-slot="status-line"]');
    if (statusLine) {
      const bridgeNote = this.status?.external_bridge_ready
        ? 'Local external bridge detected'
        : 'Native Rust solver';
      statusLine.innerHTML = `<span>Solved ${r.total_particles} particles in ${escapeHtml(formatFinite(r.compute_ms, 1))} ms (${escapeHtml(bridgeNote)})</span><span>SHMF slope α = ${escapeHtml(formatFinite(r.shmf_slope_alpha, 2))}</span>`;
    }
  }

  private renderActiveVisual(): void {
    if (!this.result || this.activeTab === 'lab') return;
    if (this.activeTab === 'phase') {
      this.drawPhaseSpaceCanvas();
    } else if (this.activeTab === 'shmf') {
      this.drawShmfCanvas();
    } else if (this.activeTab === 'mah') {
      this.drawMahCanvas();
    }
  }

  private drawPhaseSpaceCanvas(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-canvas="phase"]');
    if (!canvas || !this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    const r = this.result;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070d17';
    ctx.fillRect(0, 0, w, h);

    const rVir = Math.max(r.host_halo.r_vir_kpc, 1);
    const vMax = Math.max(r.host_halo.v_max_kms, 10);

    // Left panel: 2D Spatial (x, y)
    const pad = 38;
    const halfW = Math.floor(w / 2) - 10;
    const boxSize = Math.min(halfW - pad * 1.4, h - pad * 1.8);
    const cx = pad + boxSize / 2;
    const cy = pad + boxSize / 2;
    const scaleXY = (boxSize / 2) / (1.35 * rVir);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.strokeRect(pad, pad, boxSize, boxSize);

    // Draw R_vir, R_200c, R_500c circles
    const drawCircle = (radKpc: number, color: string, dash: number[]) => {
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash(dash);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.arc(cx, cy, radKpc * scaleXY, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    };
    drawCircle(r.host_halo.r_vir_kpc, 'rgba(56, 189, 248, 0.65)', []);
    drawCircle(r.host_halo.r_200c_kpc, 'rgba(167, 139, 250, 0.55)', [5, 4]);
    drawCircle(r.host_halo.r_500c_kpc, 'rgba(34, 197, 94, 0.50)', [2, 3]);

    // Particles in 2D (x, y)
    for (const p of r.particles) {
      const px = cx + p.x_kpc * scaleXY;
      const py = cy - p.y_kpc * scaleXY;
      if (px < pad || px > pad + boxSize || py < pad || py > pad + boxSize) continue;
      if (p.halo_id < 0) {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.28)';
      } else if (p.halo_id === 0) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.45)';
      } else {
        ctx.fillStyle = HALO_PALETTE[p.halo_id % HALO_PALETTE.length];
      }
      ctx.fillRect(px - 1.3, py - 1.3, 2.6, 2.6);
    }

    // Highlight subhalo centers
    for (const halo of r.halos.slice(1, 14)) {
      const dx = halo.position_kpc[0] - r.host_halo.position_kpc[0];
      const dy = halo.position_kpc[1] - r.host_halo.position_kpc[1];
      const px = cx + dx * scaleXY;
      const py = cy - dy * scaleXY;
      if (px < pad || px > pad + boxSize || py < pad || py > pad + boxSize) continue;
      ctx.beginPath();
      ctx.strokeStyle = HALO_PALETTE[halo.id % HALO_PALETTE.length];
      ctx.lineWidth = 1.5;
      ctx.arc(px, py, Math.max(4, halo.r_vir_kpc * scaleXY * 0.45), 0, Math.PI * 2);
      ctx.stroke();
    }

    // Overlay uploaded spatial coordinates if present
    let hasUploadedSpatial = false;
    if (this.uploadedDataset && this.uploadedDataset.rows.length > 0) {
      const xCol = findMatchingColumn(this.uploadedDataset, ['x_kpc', 'x']);
      const yCol = findMatchingColumn(this.uploadedDataset, ['y_kpc', 'y']);
      if (xCol && yCol) {
        ctx.fillStyle = '#f97316';
        for (const row of this.uploadedDataset.rows) {
          const xv = row[xCol];
          const yv = row[yCol];
          if (typeof xv !== 'number' || !Number.isFinite(xv) || typeof yv !== 'number' || !Number.isFinite(yv)) continue;
          const px = cx + xv * scaleXY;
          const py = cy - yv * scaleXY;
          if (px < pad || px > pad + boxSize || py < pad || py > pad + boxSize) continue;
          hasUploadedSpatial = true;
          ctx.beginPath();
          ctx.arc(px, py, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('2D Spatial Cloud (Rvir / R200c / R500c)', pad, 22);
    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText(`Box span: ±${(1.35 * rVir).toFixed(0)} kpc`, pad, h - 12);
    if (hasUploadedSpatial) {
      ctx.fillStyle = '#f97316';
      ctx.fillText('Orange: Uploaded', pad + 6, pad + 14);
    }

    // Right panel: 6D Radial Phase-Space (r / R_vir vs v_r / V_max)
    const rx0 = Math.floor(w / 2) + 28;
    const rw = w - rx0 - 24;
    const rh = boxSize;
    const ry0 = pad;

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.strokeRect(rx0, ry0, rw, rh);

    // Zero velocity reference line
    const yZero = ry0 + rh / 2;
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.setLineDash([4, 4]);
    ctx.moveTo(rx0, yZero);
    ctx.lineTo(rx0 + rw, yZero);
    ctx.stroke();
    ctx.setLineDash([]);

    // Particles in (r / R_vir, v_r / V_max)
    for (const p of r.particles) {
      const u = (p.r_kpc / rVir) / 1.6;
      const v = p.v_rad_kms / (2.4 * vMax);
      if (u < 0 || u > 1 || v < -1 || v > 1) continue;
      const px = rx0 + u * rw;
      const py = yZero - v * (rh / 2);
      if (p.halo_id < 0) {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.28)';
      } else if (p.halo_id === 0) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.42)';
      } else {
        ctx.fillStyle = HALO_PALETTE[p.halo_id % HALO_PALETTE.length];
      }
      ctx.fillRect(px - 1.4, py - 1.4, 2.8, 2.8);
    }

    // Overlay uploaded radial phase-space coordinates if present
    let hasUploadedRadial = false;
    if (this.uploadedDataset && this.uploadedDataset.rows.length > 0) {
      const rCol = findMatchingColumn(this.uploadedDataset, ['r_kpc', 'dist_from_host_kpc', 'r']);
      const vCol = findMatchingColumn(this.uploadedDataset, ['v_rad_kms', 'vel_offset_kms', 'v_los_kms', 'v_rad']);
      if (rCol && vCol) {
        ctx.fillStyle = '#f97316';
        for (const row of this.uploadedDataset.rows) {
          const rv = row[rCol];
          const vv = row[vCol];
          if (typeof rv !== 'number' || !Number.isFinite(rv) || typeof vv !== 'number' || !Number.isFinite(vv)) continue;
          const u = (rv / rVir) / 1.6;
          const v = vv / (2.4 * vMax);
          if (u < 0 || u > 1 || v < -1 || v > 1) continue;
          hasUploadedRadial = true;
          ctx.beginPath();
          ctx.arc(rx0 + u * rw, yZero - v * (rh / 2), 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Radial Phase-Space (r / Rvir vs vr / Vmax)', rx0, 22);
    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText('r / Rvir (0 to 1.6)', rx0 + rw / 2 - 42, h - 12);
    ctx.fillText('+2.4', rx0 - 26, ry0 + 10);
    ctx.fillText('0', rx0 - 14, yZero + 4);
    ctx.fillText('\u22122.4', rx0 - 26, ry0 + rh - 2);
    if (hasUploadedRadial) {
      ctx.fillStyle = '#f97316';
      ctx.fillText('Orange: Uploaded', rx0 + 8, ry0 + 14);
    }
  }

  private drawShmfCanvas(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-canvas="shmf"]');
    if (!canvas || !this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    const bins = this.result.shmf;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070d17';
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 26;
    const padT = 34;
    const padB = 42;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.strokeRect(padL, padT, pw, ph);

    const xMin = -2.8;
    const xMax = -0.4;
    const yMin = -0.2;
    const yMax = 2.2;
    const toX = (lm: number) => padL + ((lm - xMin) / (xMax - xMin)) * pw;
    const toY = (ly: number) => padT + ph - ((ly - yMin) / (yMax - yMin)) * ph;

    // Analytical Giocoli/Springel reference curve
    ctx.beginPath();
    ctx.strokeStyle = '#94a3b8';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.6;
    let started = false;
    for (const b of bins) {
      if (b.theory_cumulative <= 0) continue;
      const ly = Math.log10(b.theory_cumulative);
      const px = toX(b.log_mu);
      const py = toY(Math.max(yMin, Math.min(yMax, ly)));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Detected ROCKSTAR 6D cumulative SHMF
    ctx.beginPath();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.4;
    started = false;
    for (const b of bins) {
      if (b.cumulative_count <= 0) continue;
      const ly = Math.log10(b.cumulative_count);
      const px = toX(b.log_mu);
      const py = toY(Math.max(yMin, Math.min(yMax, ly)));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    for (const b of bins) {
      if (b.cumulative_count <= 0) continue;
      const px = toX(b.log_mu);
      const py = toY(Math.max(yMin, Math.min(yMax, Math.log10(b.cumulative_count))));
      ctx.beginPath();
      ctx.fillStyle = '#38bdf8';
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    const uploadedShmf = extractUploadedShmfPoints(
      this.uploadedDataset,
      this.result.host_halo.m_vir_msun,
    );
    let plottedUploadedShmf = 0;
    if (uploadedShmf.length > 0) {
      ctx.fillStyle = '#f97316';
      for (const pt of uploadedShmf) {
        if (pt.logMu < xMin || pt.logMu > xMax || pt.logCount < yMin || pt.logCount > yMax) continue;
        plottedUploadedShmf += 1;
        ctx.beginPath();
        ctx.arc(toX(pt.logMu), toY(pt.logCount), 4.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText(
      `Cumulative Subhalo Mass Function (fitted slope α = ${formatFinite(this.result.shmf_slope_alpha, 2)})`,
      padL,
      20,
    );
    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_SANS}`;
    drawMathText(ctx, 'log_{10}(m_{sub} / M_{host})', padL + pw / 2 - 54, h - 12, {
      color: '#94a3b8',
      align: 'left',
    });
    ctx.fillText('log₁₀ N(> m/M)', 6, padT + 14);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('Solid: ROCKSTAR 6D', padL + pw - 140, padT + 18);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('Dashed: Springel+08', padL + pw - 140, padT + 34);
    if (plottedUploadedShmf > 0) {
      ctx.fillStyle = '#f97316';
      ctx.fillText('Orange: Uploaded Catalog', padL + pw - 140, padT + 50);
    }
  }

  private drawMahCanvas(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-canvas="mah"]');
    if (!canvas || !this.result) return;
    const track = this.result.mah_track;
    if (track.length < 2) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070d17';
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 26;
    const padT = 34;
    const padB = 42;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.strokeRect(padL, padT, pw, ph);

    const zMax = Math.max(...track.map((t) => t.redshift), 1);
    const zMin = Math.min(...track.map((t) => t.redshift), 0);
    const mVals = track.flatMap((t) => [t.log_m_vir, t.log_m_smooth]);
    const mMin = Math.floor(Math.min(...mVals) * 2) / 2 - 0.2;
    const mMax = Math.ceil(Math.max(...mVals) * 2) / 2 + 0.2;

    // Redshift runs right-to-left (early universe left -> target z right)
    const toX = (z: number) => padL + ((zMax - z) / Math.max(zMax - zMin, 0.5)) * pw;
    const toY = (lm: number) => padT + ph - ((lm - mMin) / Math.max(mMax - mMin, 0.5)) * ph;

    // Smooth Correa/Behroozi baseline
    ctx.beginPath();
    ctx.strokeStyle = '#64748b';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.6;
    track.forEach((pt, idx) => {
      const px = toX(pt.redshift);
      const py = toY(pt.log_m_smooth);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Main-progenitor Consistent-Trees MAH
    ctx.beginPath();
    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = 2.4;
    track.forEach((pt, idx) => {
      const px = toX(pt.redshift);
      const py = toY(pt.log_m_vir);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Mark major mergers
    for (const pt of track) {
      if (!pt.is_major_merger) continue;
      const px = toX(pt.redshift);
      const py = toY(pt.log_m_vir);
      ctx.beginPath();
      ctx.fillStyle = '#f97316';
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Half-mass formation redshift vertical guide
    const x50 = toX(this.result.trees_summary.z_half_mass);
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
    ctx.setLineDash([3, 3]);
    ctx.moveTo(x50, padT);
    ctx.lineTo(x50, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    // Overlay uploaded MAH track if redshift and halo mass columns exist
    let hasUploadedMah = false;
    if (this.uploadedDataset && this.uploadedDataset.rows.length > 0) {
      const zCol = findMatchingColumn(this.uploadedDataset, ['redshift', 'z']);
      const mCol = findMatchingColumn(this.uploadedDataset, ['log_m_vir', 'm_vir_msun', 'm_vir', 'mass']);
      if (zCol && mCol) {
        const isLogM = mCol.toLowerCase().includes('log');
        ctx.fillStyle = '#f97316';
        for (const row of this.uploadedDataset.rows) {
          const zv = row[zCol];
          const mv = row[mCol];
          if (typeof zv !== 'number' || !Number.isFinite(zv) || typeof mv !== 'number' || !Number.isFinite(mv)) continue;
          const lm = isLogM ? mv : mv > 0 ? Math.log10(mv) : Number.NaN;
          if (!Number.isFinite(lm) || zv < zMin || zv > zMax || lm < mMin || lm > mMax) continue;
          hasUploadedMah = true;
          ctx.beginPath();
          ctx.arc(toX(zv), toY(lm), 4.0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText(
      `Consistent-Trees Main-Progenitor MAH (z50 = ${formatFinite(this.result.trees_summary.z_half_mass, 2)})`,
      padL,
      20,
    );
    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText(`Redshift z (${formatFinite(zMax, 1)} to ${formatFinite(zMin, 1)})`, padL + pw / 2 - 58, h - 12);
    ctx.fillText('log₁₀ Mvir', 8, padT + 14);
    ctx.fillStyle = '#f97316';
    ctx.fillText(
      hasUploadedMah ? 'Orange: Major Mergers & Uploaded Track' : 'Orange dots: Major Mergers (ratio >= 1:4)',
      padL + 10,
      padT + 18,
    );
  }

  private currentExportText(): { filename: string; content: string } {
    if (!this.result) return { filename: 'rockstar.cfg', content: '' };
    switch (this.activeExport) {
      case 'cfg':
        return { filename: 'rockstar.cfg', content: this.result.rockstar_cfg };
      case 'sh':
        return { filename: 'run_rockstar.sh', content: this.result.run_rockstar_sh };
      case 'py':
        return { filename: 'analyze_rockstar_trees.py', content: this.result.analysis_python };
      case 'bib':
        return { filename: 'rockstar_consistent_trees.bib', content: this.result.bibtex };
    }
  }

  private renderExportPreview(): void {
    this.backdrop?.querySelectorAll<HTMLButtonElement>('[data-export-tab]').forEach((btn) => {
      const active = btn.dataset.exportTab === this.activeExport;
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('is-active', active);
    });
    const pre = this.backdrop?.querySelector<HTMLElement>('[data-slot="export-preview"]');
    if (!pre) return;
    pre.textContent = this.currentExportText().content;
  }

  private async copyCurrentExport(): Promise<void> {
    const { filename, content } = this.currentExportText();
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      this.opts.onNotify?.(`Copied ${filename}`, 'Ready to paste into your pipeline');
    } catch {
      this.opts.onNotify?.(`Unable to copy ${filename}`, 'Use Download instead');
    }
  }

  private downloadCurrentExport(): void {
    const { filename, content } = this.currentExportText();
    if (!content) return;
    const note = this.uploadedDataset
      ? `# Uploaded user dataset: ${this.uploadedDataset.summary}\n`
      : '';
    exportToolkitScript(filename, this.activeExport === 'bib' ? content : `${note}${content}`);
    this.opts.onNotify?.(`Downloaded ${filename}`, 'ROCKSTAR / Consistent-Trees export');
  }
}
