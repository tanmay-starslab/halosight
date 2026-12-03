import { triggerBlobDownload } from '../lib/exportUtils';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { API_BASE } from '../api/client';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist } from '../lib/rovingTablist';
export type GalaxIntegratorKind = 'yoshida4' | 'leapfrog';
export type GalaxStreamMethod = 'chen25' | 'fardal15';

export interface GalaxPotentialConfig {
  bulge_mass_1e10: number;
  bulge_a_kpc: number;
  disk_mass_1e10: number;
  disk_a_kpc: number;
  disk_b_kpc: number;
  halo_mvir_1e12: number;
  halo_rs_kpc: number;
  halo_c_vir: number;
  halo_qy: number;
  halo_qz: number;
}

export interface GalaxInitialPhaseSpace {
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
}

export interface GalaxStreamConfig {
  enabled: boolean;
  method: GalaxStreamMethod;
  progenitor_mass_msun: number;
  n_particles: number;
  seed: number;
}

export interface GalaxToolkitRequest {
  preset_id: string;
  potential: GalaxPotentialConfig;
  initial: GalaxInitialPhaseSpace;
  integrator: GalaxIntegratorKind;
  t_total_gyr: number;
  n_steps: number;
  stream: GalaxStreamConfig;
  compute_gradients: boolean;
}

export interface GalaxOrbitPoint {
  t_gyr: number;
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  r_cyl_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
  energy_kms2: number;
  lz_kpc_kms: number;
  rel_energy_drift: number;
  rel_lz_drift: number;
}

export interface GalaxGradientPoint {
  t_gyr: number;
  dr_dmvir_kpc_per_1e12: number;
  dr_drs_kpc_per_kpc: number;
  dv_dmvir_kms_per_1e12: number;
  dv_drs_kms_per_kpc: number;
  dpos_dmvir: [number, number, number];
  dpos_drs: [number, number, number];
}

export interface GalaxRotationCurvePoint {
  r_kpc: number;
  v_total_kms: number;
  v_bulge_kms: number;
  v_disk_kms: number;
  v_halo_kms: number;
}

export interface GalaxStreamParticle {
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  r_cyl_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
  t_release_gyr: number;
  leading: boolean;
}

export interface GalaxOrbitSummary {
  r_peri_kpc: number;
  r_apo_kpc: number;
  eccentricity: number;
  z_max_kpc: number;
  energy_initial_kms2: number;
  lz_initial_kpc_kms: number;
  max_rel_energy_drift: number;
  max_rel_lz_drift: number;
  is_bound: boolean;
  axisymmetric_exact: boolean;
  final_dr_dmvir_kpc_per_1e12: number;
  final_dr_drs_kpc_per_kpc: number;
  final_dv_dmvir_kms_per_1e12: number;
  final_dv_drs_kms_per_kpc: number;
  final_dpos_dmvir: [number, number, number];
  final_dpos_drs: [number, number, number];
  stream_length_kpc: number;
}

export interface GalaxBridgeStatus {
  native_available: boolean;
  native_engine: string;
  python_available: boolean;
  python_version: string | null;
  galax_installed: boolean;
  galax_version: string | null;
  jax_installed: boolean;
  jax_version: string | null;
  diffrax_installed: boolean;
  diffrax_version: string | null;
  unxt_installed: boolean;
  unxt_version: string | null;
  install_command: string;
  probe_note: string;
}

export interface GalaxToolkitResponse {
  engine: string;
  preset_id: string;
  integrator: GalaxIntegratorKind;
  stream_method: GalaxStreamMethod;
  potential: GalaxPotentialConfig;
  initial: GalaxInitialPhaseSpace;
  t_total_gyr: number;
  n_steps: number;
  summary: GalaxOrbitSummary;
  orbit: GalaxOrbitPoint[];
  gradients: GalaxGradientPoint[];
  rotation_curve: GalaxRotationCurvePoint[];
  stream_particles: GalaxStreamParticle[];
  run_galax_py: string;
  bibtex: string;
  runtime_ms: number;
}

export const GALAX_PRESET_IDS = [
  'gd1_chen25',
  'solar_circle',
  'pal5_fardal15',
  'sgr_triaxial',
  'orphan_chenab',
] as const;

export type GalaxPresetId = (typeof GALAX_PRESET_IDS)[number];

const PRESET_CONFIGS: Record<GalaxPresetId, { label: string; request: GalaxToolkitRequest }> = {
  gd1_chen25: {
    label: 'GD-1 Stream (Chen+25)',
    request: {
      preset_id: 'gd1_chen25',
      potential: {
        bulge_mass_1e10: 0.5,
        bulge_a_kpc: 0.6,
        disk_mass_1e10: 6.8,
        disk_a_kpc: 3.0,
        disk_b_kpc: 0.28,
        halo_mvir_1e12: 1.0,
        halo_rs_kpc: 16.0,
        halo_c_vir: 12.5,
        halo_qy: 1.0,
        halo_qz: 1.0,
      },
      initial: {
        x_kpc: -14.4,
        y_kpc: 0.0,
        z_kpc: 6.2,
        vx_kms: -42.0,
        vy_kms: -195.0,
        vz_kms: -55.0,
      },
      integrator: 'yoshida4',
      t_total_gyr: 1.5,
      n_steps: 800,
      stream: {
        enabled: true,
        method: 'chen25',
        progenitor_mass_msun: 20000,
        n_particles: 120,
        seed: 42,
      },
      compute_gradients: true,
    },
  },
  solar_circle: {
    label: 'Solar Circle (Yoshida4)',
    request: {
      preset_id: 'solar_circle',
      potential: {
        bulge_mass_1e10: 0.5,
        bulge_a_kpc: 0.6,
        disk_mass_1e10: 6.8,
        disk_a_kpc: 3.0,
        disk_b_kpc: 0.28,
        halo_mvir_1e12: 1.0,
        halo_rs_kpc: 16.0,
        halo_c_vir: 12.5,
        halo_qy: 1.0,
        halo_qz: 1.0,
      },
      initial: {
        x_kpc: 8.122,
        y_kpc: 0.0,
        z_kpc: 0.025,
        vx_kms: 11.1,
        vy_kms: 232.24,
        vz_kms: 7.25,
      },
      integrator: 'yoshida4',
      t_total_gyr: 1.5,
      n_steps: 800,
      stream: {
        enabled: false,
        method: 'chen25',
        progenitor_mass_msun: 20000,
        n_particles: 120,
        seed: 42,
      },
      compute_gradients: true,
    },
  },
  pal5_fardal15: {
    label: 'Palomar 5 (Fardal+15)',
    request: {
      preset_id: 'pal5_fardal15',
      potential: {
        bulge_mass_1e10: 0.5,
        bulge_a_kpc: 0.6,
        disk_mass_1e10: 6.8,
        disk_a_kpc: 3.0,
        disk_b_kpc: 0.28,
        halo_mvir_1e12: 1.0,
        halo_rs_kpc: 16.0,
        halo_c_vir: 12.5,
        halo_qy: 1.0,
        halo_qz: 1.0,
      },
      initial: {
        x_kpc: 8.0,
        y_kpc: 0.2,
        z_kpc: 16.5,
        vx_kms: -52.0,
        vy_kms: -128.0,
        vz_kms: -18.0,
      },
      integrator: 'yoshida4',
      t_total_gyr: 2.0,
      n_steps: 1000,
      stream: {
        enabled: true,
        method: 'fardal15',
        progenitor_mass_msun: 25000,
        n_particles: 120,
        seed: 42,
      },
      compute_gradients: true,
    },
  },
  sgr_triaxial: {
    label: 'Sagittarius Triaxial Halo',
    request: {
      preset_id: 'sgr_triaxial',
      potential: {
        bulge_mass_1e10: 0.5,
        bulge_a_kpc: 0.6,
        disk_mass_1e10: 6.8,
        disk_a_kpc: 3.0,
        disk_b_kpc: 0.28,
        halo_mvir_1e12: 1.15,
        halo_rs_kpc: 18.0,
        halo_c_vir: 12.5,
        halo_qy: 0.92,
        halo_qz: 0.85,
      },
      initial: {
        x_kpc: 17.5,
        y_kpc: 2.5,
        z_kpc: -6.5,
        vx_kms: 230.0,
        vy_kms: -35.0,
        vz_kms: 195.0,
      },
      integrator: 'yoshida4',
      t_total_gyr: 3.0,
      n_steps: 1200,
      stream: {
        enabled: true,
        method: 'chen25',
        progenitor_mass_msun: 400000000,
        n_particles: 160,
        seed: 77,
      },
      compute_gradients: true,
    },
  },
  orphan_chenab: {
    label: 'Orphan-Chenab (Leapfrog)',
    request: {
      preset_id: 'orphan_chenab',
      potential: {
        bulge_mass_1e10: 0.5,
        bulge_a_kpc: 0.6,
        disk_mass_1e10: 6.8,
        disk_a_kpc: 3.0,
        disk_b_kpc: 0.28,
        halo_mvir_1e12: 1.05,
        halo_rs_kpc: 15.5,
        halo_c_vir: 12.5,
        halo_qy: 1.0,
        halo_qz: 0.9,
      },
      initial: {
        x_kpc: -18.0,
        y_kpc: 12.0,
        z_kpc: 14.0,
        vx_kms: 85.0,
        vy_kms: 165.0,
        vz_kms: -110.0,
      },
      integrator: 'leapfrog',
      t_total_gyr: 2.5,
      n_steps: 1200,
      stream: {
        enabled: true,
        method: 'chen25',
        progenitor_mass_msun: 5000000,
        n_particles: 140,
        seed: 99,
      },
      compute_gradients: true,
    },
  },
};

export function defaultGalaxRequest(): GalaxToolkitRequest {
  const base = PRESET_CONFIGS.gd1_chen25.request;
  return {
    ...base,
    potential: { ...base.potential },
    initial: { ...base.initial },
    stream: { ...base.stream },
  };
}

export function fmtGalaxFinite(value: number | undefined | null, digits = 2): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
  const rounded = value.toFixed(digits);
  return rounded.startsWith('-') ? `\u2212${rounded.slice(1)}` : rounded;
}

export function fmtGalaxSci(value: number | undefined | null, digits = 1): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
  if (value === 0) return '0';
  const s = value.toExponential(digits);
  return s.startsWith('-') ? `\u2212${s.slice(1)}` : s;
}

export interface GalaxToolkitModalOptions {
  onClose?: () => void;
  onPopOut?: () => void;
}

type GalaxTabId = 'orbits' | 'conservation' | 'gradients' | 'export';

let galaxStylesInjected = false;
function injectGalaxStyles(): void {
  if (galaxStylesInjected || typeof document === 'undefined') return;
  galaxStylesInjected = true;
  if (document.getElementById('galax-toolkit-styles')) return;
  const style = document.createElement('style');
  style.id = 'galax-toolkit-styles';
  style.textContent = `
    .galax-tk-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal);
      display: none;
      align-items: center;
      justify-content: center;
      background: rgba(2, 6, 23, 0.72);
      backdrop-filter: blur(6px);
      padding: 16px;
    }
    .galax-tk-backdrop.open {
      display: flex;
    }
    .galax-tk-dialog {
      width: min(1240px, 96vw);
      height: min(860px, 92vh);
      display: flex;
      flex-direction: column;
      background: var(--bg-surface, #0f172a);
      color: var(--text-primary, #f1f5f9);
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.24));
      border-radius: 12px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
      overflow: hidden;
      font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
    }
    .galax-tk-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.22));
      background: var(--bg-elevated, rgba(15, 23, 42, 0.92));
      flex-wrap: wrap;
    }
    .galax-tk-title-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .galax-tk-title {
      margin: 0;
      font-size: 15px;
      font-weight: 700;
      color: var(--text-primary, #f1f5f9);
    }
    .galax-tk-badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: rgba(56, 189, 248, 0.16);
      color: #7dd3fc;
      border: 1px solid rgba(56, 189, 248, 0.35);
    }
    .galax-tk-badge.bridge-ready {
      background: rgba(16, 185, 129, 0.18);
      color: #6ee7b7;
      border-color: rgba(16, 185, 129, 0.42);
    }
    .galax-tk-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .galax-tk-btn {
      height: 30px;
      padding: 0 11px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.28));
      background: var(--bg-canvas, rgba(15, 23, 42, 0.72));
      color: var(--text-primary, #f1f5f9);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .galax-tk-btn:hover {
      background: var(--bg-hover, rgba(56, 189, 248, 0.14));
    }
    .galax-tk-btn.primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    .galax-tk-btn.primary:hover {
      background: #075985;
    }
    .galax-tk-btn:focus-visible,
    .galax-tk-tab:focus-visible,
    .galax-tk-input:focus-visible,
    .galax-tk-select:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    .galax-tk-body {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 300px 1fr;
      overflow: hidden;
    }
    @media (max-width: 900px) {
      .galax-tk-body {
        grid-template-columns: 1fr;
        overflow-y: auto;
      }
    }
    .galax-tk-sidebar {
      padding: 12px 14px;
      border-right: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2));
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      background: var(--bg-canvas, rgba(15, 23, 42, 0.55));
    }
    .galax-tk-section-title {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-secondary, #94a3b8);
      margin-top: 4px;
    }
    .galax-tk-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .galax-tk-field-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .galax-tk-label {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-secondary, #cbd5e1);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .galax-tk-input,
    .galax-tk-select {
      height: 28px;
      padding: 0 8px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.3));
      background: var(--bg-surface, #0f172a);
      color: var(--text-primary, #f1f5f9);
      font-size: 12px;
      font-family: var(--font-mono, ui-monospace, monospace);
    }
    .galax-tk-check {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      color: var(--text-primary, #e2e8f0);
      cursor: pointer;
    }
    .galax-tk-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 12px 14px;
      gap: 10px;
      overflow-y: auto;
    }
    .galax-tk-kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(126px, 1fr));
      gap: 8px;
    }
    .galax-tk-kpi {
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.22));
      background: rgba(15, 23, 42, 0.68);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .galax-tk-kpi-lbl {
      font-size: 10.5px;
      font-weight: 600;
      color: var(--text-secondary, #94a3b8);
    }
    .galax-tk-kpi-val {
      font-size: 13.5px;
      font-weight: 700;
      color: var(--text-primary, #f8fafc);
      font-family: var(--font-mono, ui-monospace, monospace);
    }
    .galax-tk-tabs {
      display: flex;
      align-items: center;
      gap: 6px;
      border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2));
      padding-bottom: 8px;
      flex-wrap: wrap;
    }
    .galax-tk-tab {
      height: 28px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.25));
      background: transparent;
      color: var(--text-secondary, #cbd5e1);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .galax-tk-tab[aria-selected="true"] {
      background: rgba(14, 165, 233, 0.2);
      border-color: #38bdf8;
      color: #e0f2fe;
    }
    .galax-tk-panel {
      display: none;
      flex: 1 1 auto;
      min-height: 300px;
      flex-direction: column;
      gap: 10px;
    }
    .galax-tk-panel.active {
      display: flex;
    }
    .galax-tk-canvas-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      flex: 1 1 auto;
      min-height: 320px;
    }
    @media (max-width: 960px) {
      .galax-tk-canvas-row {
        grid-template-columns: 1fr;
      }
    }
    .galax-tk-canvas-card {
      border-radius: 8px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.24));
      background: rgba(2, 6, 23, 0.72);
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-height: 300px;
    }
    .galax-tk-canvas-title {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-secondary, #cbd5e1);
    }
    .galax-tk-canvas-wrap {
      position: relative;
      flex: 1 1 auto;
      min-height: 250px;
      width: 100%;
    }
    .galax-tk-canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
    .galax-tk-code {
      margin: 0;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.25));
      background: rgba(2, 6, 23, 0.85);
      color: #e2e8f0;
      font-family: var(--font-mono, ui-monospace, monospace);
      font-size: 11.5px;
      line-height: 1.45;
      overflow: auto;
      max-height: 260px;
      white-space: pre;
    }
    .galax-tk-export-bar {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .galax-tk-error {
      display: none;
      padding: 8px 10px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      background: rgba(239, 68, 68, 0.16);
      border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fecaca;
    }
    .galax-tk-error.visible {
      display: block;
    }
    .galax-tk-grad-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      font-family: var(--font-mono, ui-monospace, monospace);
    }
    .galax-tk-grad-table th,
    .galax-tk-grad-table td {
      padding: 6px 8px;
      border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2));
      text-align: left;
    }
    .galax-tk-grad-table th {
      color: var(--text-secondary, #94a3b8);
      font-weight: 600;
    }
    [data-theme="light"] .galax-tk-badge {
      background: #e0f2fe;
      color: #075985;
      border-color: #7dd3fc;
    }
    [data-theme="light"] .galax-tk-badge.bridge-ready {
      background: #d1fae5;
      color: #065f46;
      border-color: #6ee7b7;
    }
    [data-theme="light"] .galax-tk-kpi {
      background: #f8fafc;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .galax-tk-tab[aria-selected="true"] {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    [data-theme="light"] .galax-tk-canvas-card {
      background: #ffffff;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .galax-tk-code {
      background: #f8fafc;
      color: #0f172a;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .galax-tk-error {
      background: #fee2e2;
      color: #991b1b;
      border-color: #fca5a5;
    }
    @media (prefers-reduced-motion: reduce) {
      .galax-tk-backdrop,
      .galax-tk-btn,
      .galax-tk-tab {
        transition: none !important;
        animation: none !important;
      }
    }
  `;
  document.head.appendChild(style);
}

export class GalaxToolkitModal {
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
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: GalaxToolkitModalOptions;
  private backdrop: HTMLDivElement | null = null;
  private mounted = false;
  private openState = false;
  private activeTab: GalaxTabId = 'orbits';
  private request: GalaxToolkitRequest = defaultGalaxRequest();
  private lastResult: GalaxToolkitResponse | null = null;
  private bridgeStatus: GalaxBridgeStatus | null = null;

  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private resizeObservers: ResizeObserver[] = [];
  private previousFocus: HTMLElement | null = null;
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && this.openState && e.key === 'Escape') {
      consumeEscapeEvent(e);
      this.close();
    }
  };

  constructor(opts: GalaxToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'galax-tk-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(): void {
    injectGalaxStyles();
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      this.previousFocus = document.activeElement;
    }
    if (!this.mounted) {
      this.mount();
    }
    if (!this.backdrop) return;
    this.openState = true;
    this.backdrop.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.backdrop.setAttribute('aria-hidden', 'false');
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', this.handleKeyDown);
    }
    void this.fetchBridgeStatus();
    if (!this.lastResult) {
      void this.runSimulation();
    } else {
      this.redrawCanvases();
    }
      this._bindRovingTablists();
  }

  public close(): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate();
    this.abortPendingRequests();
    this.openState = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.handleKeyDown);
    }
    if (this.backdrop) {
      this.backdrop.classList.remove('open');
      this.backdrop.setAttribute('aria-hidden', 'true');
    }
    if (this.previousFocus && typeof this.previousFocus.focus === 'function') {
      this.previousFocus.focus();
    }
    this.previousFocus = null;
    this.opts.onClose?.();
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.handleKeyDown);
    }
    this.abortPendingRequests();
    for (const obs of this.resizeObservers) obs.disconnect();
    this.resizeObservers = [];
    this.backdrop?.remove();
    this.backdrop = null;
    this.mounted = false;
    this.openState = false;
  }

  private abortPendingRequests(): void {
    this.runAbort?.abort();
    this.runAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
  }

  private mount(): void {
    const backdrop = this.el;

    const presetOptions = GALAX_PRESET_IDS.map(
      (id) => `<option value="${id}">${escapeHtml(PRESET_CONFIGS[id].label)}</option>`,
    ).join('');

    backdrop.innerHTML = `
      <div class="galax-tk-dialog" role="dialog" aria-modal="true" aria-labelledby="galax-tk-heading">
        <div class="galax-tk-header">
          <div class="galax-tk-title-wrap"><span aria-hidden="true" style="flex-shrink:0;display:inline-flex;">${getToolkitGlassIcon('galax', 30)}</span>
            <h2 id="galax-tk-heading" class="galax-tk-title">galax Differentiable Galactic Dynamics</h2>
            <span class="galax-tk-badge" data-galax-badge>Rust Symplectic Dual Engine</span>
          </div>
          <div class="galax-tk-header-actions">
            <button type="button" class="galax-tk-btn primary" data-galax-run data-tooltip="Integrate orbit, tidal stream spray, and forward-mode gradients">Run Integration</button>
            <button type="button" class="galax-tk-btn" data-galax-popout data-tooltip="Open galax studio in a dedicated browser window">Pop Out</button>
            <button type="button" class="galax-tk-btn" data-galax-close data-tooltip="Close galax studio (Escape)" aria-label="Close">Close</button>
          </div>
        </div>

        <div class="galax-tk-body">
          <aside class="galax-tk-sidebar">
            <div class="galax-tk-field">
              <label class="galax-tk-label" for="galax-preset">Preset Scenario</label>
              <select id="galax-preset" class="galax-tk-select" data-galax-preset>${presetOptions}</select>
            </div>

            <div class="galax-tk-field-row">
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-integrator">Integrator</label>
                <select id="galax-integrator" class="galax-tk-select" data-galax-integrator>
                  <option value="yoshida4">Yoshida4 (4th)</option>
                  <option value="leapfrog">Leapfrog (2nd)</option>
                </select>
              </div>
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-spray-method">Stream Spray</label>
                <select id="galax-spray-method" class="galax-tk-select" data-galax-spray-method>
                  <option value="chen25">Chen+25</option>
                  <option value="fardal15">Fardal+15</option>
                </select>
              </div>
            </div>

            <div class="galax-tk-section-title">Milky Way Composite Potential</div>
            <div class="galax-tk-field-row">
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-mvir">M<sub>vir</sub> (10<sup>12</sup> M&#9737;)</label>
                <input id="galax-mvir" class="galax-tk-input" type="number" step="0.05" min="0.05" max="20" data-galax-field="halo_mvir_1e12">
              </div>
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-rs">R<sub>s</sub> (kpc)</label>
                <input id="galax-rs" class="galax-tk-input" type="number" step="0.5" min="1" max="120" data-galax-field="halo_rs_kpc">
              </div>
            </div>
            <div class="galax-tk-field-row">
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-qy">Halo q<sub>y</sub></label>
                <input id="galax-qy" class="galax-tk-input" type="number" step="0.02" min="0.5" max="1.5" data-galax-field="halo_qy">
              </div>
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-qz">Halo q<sub>z</sub></label>
                <input id="galax-qz" class="galax-tk-input" type="number" step="0.02" min="0.5" max="1.5" data-galax-field="halo_qz">
              </div>
            </div>
            <div class="galax-tk-field-row">
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-mdisk">M<sub>disk</sub> (10<sup>10</sup> M&#9737;)</label>
                <input id="galax-mdisk" class="galax-tk-input" type="number" step="0.2" min="0" max="50" data-galax-field="disk_mass_1e10">
              </div>
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-mbulge">M<sub>bulge</sub> (10<sup>10</sup> M&#9737;)</label>
                <input id="galax-mbulge" class="galax-tk-input" type="number" step="0.1" min="0" max="20" data-galax-field="bulge_mass_1e10">
              </div>
            </div>

            <div class="galax-tk-section-title">Integration &amp; Tidal Stream</div>
            <div class="galax-tk-field-row">
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-ttot">Duration (Gyr)</label>
                <input id="galax-ttot" class="galax-tk-input" type="number" step="0.1" min="0.05" max="10" data-galax-field="t_total_gyr">
              </div>
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-nsteps">Steps</label>
                <input id="galax-nsteps" class="galax-tk-input" type="number" step="100" min="50" max="4000" data-galax-field="n_steps">
              </div>
            </div>
            <div class="galax-tk-field-row">
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-mprog">M<sub>prog</sub> (M&#9737;)</label>
                <input id="galax-mprog" class="galax-tk-input" type="number" step="5000" min="100" max="100000000000" data-galax-field="progenitor_mass_msun">
              </div>
              <div class="galax-tk-field">
                <label class="galax-tk-label" for="galax-npart">Stream N (even)</label>
                <input id="galax-npart" class="galax-tk-input" type="number" step="20" min="2" max="240" data-galax-field="n_particles">
              </div>
            </div>

            <label class="galax-tk-check">
              <input type="checkbox" data-galax-stream-enabled checked>
              Enable mock tidal stellar stream spray
            </label>
            <label class="galax-tk-check">
              <input type="checkbox" data-galax-grad-enabled checked>
              Compute forward-mode &part;(orbit)/&part;(M<sub>vir</sub>, R<sub>s</sub>)
            </label>
          </aside>

          <section class="galax-tk-main">
            <div class="galax-tk-error" role="alert" data-galax-error></div>

            <div class="galax-tk-kpi-grid" data-galax-kpis>
              <div class="galax-tk-kpi"><span class="galax-tk-kpi-lbl">r<sub>peri</sub> / r<sub>apo</sub> (kpc)</span><span class="galax-tk-kpi-val" data-kpi="rperi_apo">--</span></div>
              <div class="galax-tk-kpi"><span class="galax-tk-kpi-lbl">Eccentricity e</span><span class="galax-tk-kpi-val" data-kpi="ecc">--</span></div>
              <div class="galax-tk-kpi"><span class="galax-tk-kpi-lbl">max |&Delta;E / E<sub>0</sub>|</span><span class="galax-tk-kpi-val" data-kpi="edrift">--</span></div>
              <div class="galax-tk-kpi"><span class="galax-tk-kpi-lbl">max |&Delta;L<sub>z</sub> / L<sub>z,0</sub>|</span><span class="galax-tk-kpi-val" data-kpi="lzdrift">--</span></div>
              <div class="galax-tk-kpi"><span class="galax-tk-kpi-lbl">|&part;r / &part;M<sub>vir</sub>| (kpc/10<sup>12</sup>M&#9737;)</span><span class="galax-tk-kpi-val" data-kpi="drmvir">--</span></div>
              <div class="galax-tk-kpi"><span class="galax-tk-kpi-lbl">|&part;r / &part;R<sub>s</sub>| (kpc/kpc)</span><span class="galax-tk-kpi-val" data-kpi="drrs">--</span></div>
            </div>

            <div class="galax-tk-tabs" role="tablist" aria-label="galax views">
              <button type="button" class="galax-tk-tab" role="tab" aria-selected="true" data-galax-tab="orbits">XY / RZ Orbit &amp; Stream</button>
              <button type="button" class="galax-tk-tab" role="tab" aria-selected="false" data-galax-tab="conservation">Energy Drift &amp; Rotation Curve</button>
              <button type="button" class="galax-tk-tab" role="tab" aria-selected="false" data-galax-tab="gradients">Autodiff Gradients</button>
              <button type="button" class="galax-tk-tab" role="tab" aria-selected="false" data-galax-tab="export">Python / JAX &amp; Export</button>
            </div>

            <div class="galax-tk-panel active" data-galax-panel="orbits">
              <div class="galax-tk-canvas-row">
                <div class="galax-tk-canvas-card">
                  <div class="galax-tk-canvas-title">Galactocentric XY Projection (Orbit + Leading/Trailing Stream)</div>
                  <div class="galax-tk-canvas-wrap"><canvas class="galax-tk-canvas" data-galax-canvas="xy"></canvas></div>
                </div>
                <div class="galax-tk-canvas-card">
                  <div class="galax-tk-canvas-title">Meridional RZ Projection (Cylindrical R vs Vertical z)</div>
                  <div class="galax-tk-canvas-wrap"><canvas class="galax-tk-canvas" data-galax-canvas="rz"></canvas></div>
                </div>
              </div>
            </div>

            <div class="galax-tk-panel" data-galax-panel="conservation">
              <div class="galax-tk-canvas-row">
                <div class="galax-tk-canvas-card">
                  <div class="galax-tk-canvas-title">Symplectic Conservation: log<sub>10</sub>|&Delta;E/E<sub>0</sub>| and log<sub>10</sub>|&Delta;L<sub>z</sub>/L<sub>z,0</sub>|</div>
                  <div class="galax-tk-canvas-wrap"><canvas class="galax-tk-canvas" data-galax-canvas="drift"></canvas></div>
                </div>
                <div class="galax-tk-canvas-card">
                  <div class="galax-tk-canvas-title">Composite Milky Way Rotation Curve v<sub>c</sub>(R)</div>
                  <div class="galax-tk-canvas-wrap"><canvas class="galax-tk-canvas" data-galax-canvas="rotcurve"></canvas></div>
                </div>
              </div>
            </div>

            <div class="galax-tk-panel" data-galax-panel="gradients">
              <div class="galax-tk-canvas-card">
                <div class="galax-tk-canvas-title">Forward-Mode Analytic Parameter Sensitivities |&part;r/&part;M<sub>vir</sub>| and |&part;r/&part;R<sub>s</sub>|</div>
                <div class="galax-tk-canvas-wrap"><canvas class="galax-tk-canvas" data-galax-canvas="grad"></canvas></div>
              </div>
              <table class="galax-tk-grad-table" data-galax-grad-table>
                <thead>
                  <tr>
                    <th>Parameter &theta;</th>
                    <th>&part;x / &part;&theta;</th>
                    <th>&part;y / &part;&theta;</th>
                    <th>&part;z / &part;&theta;</th>
                    <th>|&part;r / &part;&theta;|</th>
                    <th>|&part;v / &part;&theta;|</th>
                  </tr>
                </thead>
                <tbody data-galax-grad-tbody></tbody>
              </table>
            </div>

            <div class="galax-tk-panel" data-galax-panel="export">
              <div class="galax-tk-export-bar">
                <button type="button" class="galax-tk-btn" data-galax-export="csv" data-tooltip="Download orbit and forward-mode gradient table as CSV">Download CSV</button>
                <button type="button" class="galax-tk-btn" data-galax-export="json" data-tooltip="Download full simulation payload as JSON">Download JSON</button>
                <button type="button" class="galax-tk-btn" data-galax-export="py" data-tooltip="Download runnable Python/JAX galax reproduction script">Download run_galax.py</button>
                <button type="button" class="galax-tk-btn" data-galax-export="bib" data-tooltip="Download BibTeX citations for galax, Chen+25, Fardal+15, Yoshida4">Download BibTeX</button>
              </div>
              <div class="galax-tk-section-title">Canonical Python / JAX galax Script</div>
              <pre class="galax-tk-code" data-galax-py-code># Run integration to generate script...</pre>
              <div class="galax-tk-section-title">BibTeX References</div>
              <pre class="galax-tk-code" data-galax-bib-code></pre>
            </div>
          </section>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);
    this.backdrop = backdrop;
    this.mounted = true;

    this.syncInputsFromRequest();
    this.bindEvents();
    this.bindCanvasResizeObservers();
  }

  private bindEvents(): void {
    const root = this.backdrop;
    if (!root) return;

    root.addEventListener('click', (ev) => {
      if (ev.target === root) this.close();
    });

    root.querySelector('[data-galax-close]')?.addEventListener('click', () => this.close());
    root.querySelector('[data-galax-run]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.readRequestFromInputs();
      void this.runSimulation();
    });
    root.querySelector('[data-galax-popout]')?.addEventListener('click', () => {
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('galax');
      }
    });

    const presetSel = root.querySelector<HTMLSelectElement>('[data-galax-preset]');
    presetSel?.addEventListener('change', () => {
      const id = presetSel.value as GalaxPresetId;
      if (PRESET_CONFIGS[id]) {
        const src = PRESET_CONFIGS[id].request;
        this.request = {
          ...src,
          potential: { ...src.potential },
          initial: { ...src.initial },
          stream: { ...src.stream },
        };
        this.syncInputsFromRequest();
        void this.runSimulation();
      }
    });

    root.querySelectorAll<HTMLButtonElement>('[data-galax-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.galaxTab as GalaxTabId;
        this.switchTab(tab);
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-galax-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.galaxExport;
        if (kind === 'csv') this.exportCsv();
        else if (kind === 'json') this.exportJson();
        else if (kind === 'py') this.exportPython();
        else if (kind === 'bib') this.exportBibtex();
      });
    });
  }

  private bindCanvasResizeObservers(): void {
    const root = this.backdrop;
    if (!root) return;
    root.querySelectorAll<HTMLElement>('.galax-tk-canvas-wrap').forEach((wrap) => {
      const obs = observeElementResize(wrap, () => {
        if (this.openState && this.lastResult) {
          this.redrawCanvases();
        }
      });
      if (obs) this.resizeObservers.push(obs);
    });
  }

  private switchTab(tab: GalaxTabId): void {
    this.activeTab = tab;
    const root = this.backdrop;
    if (!root) return;
    root.querySelectorAll<HTMLButtonElement>('[data-galax-tab]').forEach((btn) => {
      btn.setAttribute('aria-selected', btn.dataset.galaxTab === tab ? 'true' : 'false');
    });
    root.querySelectorAll<HTMLElement>('[data-galax-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.galaxPanel === tab);
    });
    if (this.lastResult) {
      requestAnimationFrame(() => this.redrawCanvases());
    }
  }

  private syncInputsFromRequest(): void {
    const root = this.backdrop;
    if (!root) return;
    const setVal = (sel: string, val: string | number) => {
      const el = root.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.value = String(val);
    };
    setVal('[data-galax-preset]', this.request.preset_id);
    setVal('[data-galax-integrator]', this.request.integrator);
    setVal('[data-galax-spray-method]', this.request.stream.method);
    setVal('[data-galax-field="halo_mvir_1e12"]', this.request.potential.halo_mvir_1e12);
    setVal('[data-galax-field="halo_rs_kpc"]', this.request.potential.halo_rs_kpc);
    setVal('[data-galax-field="halo_qy"]', this.request.potential.halo_qy);
    setVal('[data-galax-field="halo_qz"]', this.request.potential.halo_qz);
    setVal('[data-galax-field="disk_mass_1e10"]', this.request.potential.disk_mass_1e10);
    setVal('[data-galax-field="bulge_mass_1e10"]', this.request.potential.bulge_mass_1e10);
    setVal('[data-galax-field="t_total_gyr"]', this.request.t_total_gyr);
    setVal('[data-galax-field="n_steps"]', this.request.n_steps);
    setVal('[data-galax-field="progenitor_mass_msun"]', this.request.stream.progenitor_mass_msun);
    setVal('[data-galax-field="n_particles"]', this.request.stream.n_particles);

    const streamChk = root.querySelector<HTMLInputElement>('[data-galax-stream-enabled]');
    if (streamChk) streamChk.checked = this.request.stream.enabled;
    const gradChk = root.querySelector<HTMLInputElement>('[data-galax-grad-enabled]');
    if (gradChk) gradChk.checked = this.request.compute_gradients;
  }

  private readRequestFromInputs(): void {
    const root = this.backdrop;
    if (!root) return;
    const num = (sel: string, fallback: number): number => {
      const el = root.querySelector<HTMLInputElement>(sel);
      if (!el) return fallback;
      const v = Number(el.value);
      return Number.isFinite(v) ? v : fallback;
    };
    const integ = root.querySelector<HTMLSelectElement>('[data-galax-integrator]')?.value;
    if (integ === 'yoshida4' || integ === 'leapfrog') this.request.integrator = integ;
    const method = root.querySelector<HTMLSelectElement>('[data-galax-spray-method]')?.value;
    if (method === 'chen25' || method === 'fardal15') this.request.stream.method = method;

    this.request.potential.halo_mvir_1e12 = num('[data-galax-field="halo_mvir_1e12"]', 1.0);
    this.request.potential.halo_rs_kpc = num('[data-galax-field="halo_rs_kpc"]', 16.0);
    this.request.potential.halo_qy = num('[data-galax-field="halo_qy"]', 1.0);
    this.request.potential.halo_qz = num('[data-galax-field="halo_qz"]', 1.0);
    this.request.potential.disk_mass_1e10 = num('[data-galax-field="disk_mass_1e10"]', 6.8);
    this.request.potential.bulge_mass_1e10 = num('[data-galax-field="bulge_mass_1e10"]', 0.5);
    this.request.t_total_gyr = num('[data-galax-field="t_total_gyr"]', 1.5);
    this.request.n_steps = Math.round(num('[data-galax-field="n_steps"]', 800));
    this.request.stream.progenitor_mass_msun = num('[data-galax-field="progenitor_mass_msun"]', 20000);
    let np = Math.round(num('[data-galax-field="n_particles"]', 120));
    if (np % 2 !== 0) np += 1;
    this.request.stream.n_particles = Math.max(2, Math.min(240, np));

    const streamChk = root.querySelector<HTMLInputElement>('[data-galax-stream-enabled]');
    if (streamChk) this.request.stream.enabled = streamChk.checked;
    const gradChk = root.querySelector<HTMLInputElement>('[data-galax-grad-enabled]');
    if (gradChk) this.request.compute_gradients = gradChk.checked;
  }

  private setError(msg: string | null): void {
    const el = this.backdrop?.querySelector<HTMLElement>('[data-galax-error]');
    if (!el) return;
    if (!msg) {
      el.textContent = '';
      el.classList.remove('visible');
    } else {
      el.textContent = msg;
      el.classList.add('visible');
    }
  }

  private async fetchBridgeStatus(): Promise<void> {
    this.statusAbort?.abort();
    const ctrl = new AbortController();
    this.statusAbort = ctrl;
    const gen = ++this.statusRequestGen;

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/galax/status`, {
        signal: ctrl.signal,
      });
      if (!resp.ok || gen !== this.statusRequestGen) return;
      const data = (await resp.json()) as GalaxBridgeStatus;
      if (gen !== this.statusRequestGen) return;
      this.bridgeStatus = data;
      this.renderBridgeBadge();
    } catch {
      // Aborted or offline; keep native badge.
    }
  }

  private renderBridgeBadge(): void {
    const badge = this.backdrop?.querySelector<HTMLElement>('[data-galax-badge]');
    if (!badge || !this.bridgeStatus) return;
    const s = this.bridgeStatus;
    if (s.galax_installed && s.jax_installed) {
      badge.textContent = `Rust + JAX galax ${s.galax_version ?? ''} (Py ${s.python_version ?? ''})`.trim();
      badge.classList.add('bridge-ready');
    } else {
      badge.textContent = s.python_version
        ? `Rust Symplectic Dual Engine (Python ${s.python_version})`
        : 'Rust Symplectic Dual Engine';
      badge.classList.remove('bridge-ready');
    }
  }

  private async runSimulation(): Promise<void> {
    this.runAbort?.abort();
    const ctrl = new AbortController();
    this.runAbort = ctrl;
    const gen = ++this.runRequestGen;
    this.setError(null);

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/galax/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.request),
        signal: ctrl.signal,
      });
      const payload = (await resp.json()) as GalaxToolkitResponse & { error?: string };
      if (gen !== this.runRequestGen) return;
      if (!resp.ok) {
        this.setError(payload.error || `galax request failed (${resp.status})`);
        return;
      }
      this.lastResult = payload;
      this.renderResults();
    } catch (err) {
      if (gen !== this.runRequestGen) return;
      if ((err as Error)?.name === 'AbortError') return;
      this.setError(`Failed to run galax simulation: ${(err as Error)?.message ?? 'network error'}`);
    }
  }

  private renderResults(): void {
    const res = this.lastResult;
    const root = this.backdrop;
    if (!res || !root) return;

    const setKpi = (key: string, text: string) => {
      const el = root.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (el) el.textContent = text;
    };

    const s = res.summary;
    setKpi('rperi_apo', `${fmtGalaxFinite(s.r_peri_kpc, 1)} / ${fmtGalaxFinite(s.r_apo_kpc, 1)}`);
    setKpi('ecc', fmtGalaxFinite(s.eccentricity, 3));
    setKpi('edrift', fmtGalaxSci(s.max_rel_energy_drift, 1));
    setKpi('lzdrift', fmtGalaxSci(s.max_rel_lz_drift, 1));
    setKpi('drmvir', fmtGalaxFinite(s.final_dr_dmvir_kpc_per_1e12, 2));
    setKpi('drrs', fmtGalaxFinite(s.final_dr_drs_kpc_per_kpc, 3));

    const pyEl = root.querySelector<HTMLElement>('[data-galax-py-code]');
    if (pyEl) pyEl.textContent = res.run_galax_py;
    const bibEl = root.querySelector<HTMLElement>('[data-galax-bib-code]');
    if (bibEl) bibEl.textContent = res.bibtex;

    const tbody = root.querySelector<HTMLElement>('[data-galax-grad-tbody]');
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td>M<sub>vir</sub> (10<sup>12</sup> M&#9737;)</td>
          <td>${fmtGalaxFinite(s.final_dpos_dmvir[0], 3)}</td>
          <td>${fmtGalaxFinite(s.final_dpos_dmvir[1], 3)}</td>
          <td>${fmtGalaxFinite(s.final_dpos_dmvir[2], 3)}</td>
          <td>${fmtGalaxFinite(s.final_dr_dmvir_kpc_per_1e12, 3)}</td>
          <td>${fmtGalaxFinite(s.final_dv_dmvir_kms_per_1e12, 2)}</td>
        </tr>
        <tr>
          <td>R<sub>s</sub> (kpc)</td>
          <td>${fmtGalaxFinite(s.final_dpos_drs[0], 3)}</td>
          <td>${fmtGalaxFinite(s.final_dpos_drs[1], 3)}</td>
          <td>${fmtGalaxFinite(s.final_dpos_drs[2], 3)}</td>
          <td>${fmtGalaxFinite(s.final_dr_drs_kpc_per_kpc, 3)}</td>
          <td>${fmtGalaxFinite(s.final_dv_drs_kms_per_kpc, 2)}</td>
        </tr>
      `;
    }

    this.redrawCanvases();
  }

  private getCanvasPalette() {
    const isLight =
      typeof document !== 'undefined' &&
      document.documentElement.getAttribute('data-theme') === 'light';
    return {
      bg: isLight ? '#ffffff' : '#020617',
      grid: isLight ? '#e2e8f0' : 'rgba(148, 163, 184, 0.16)',
      axis: isLight ? '#475569' : '#94a3b8',
      text: isLight ? '#0f172a' : '#e2e8f0',
      orbit: isLight ? '#0284c7' : '#38bdf8',
      leading: isLight ? '#d97706' : '#fbbf24',
      trailing: isLight ? '#7c3aed' : '#c084fc',
      energy: isLight ? '#059669' : '#34d399',
      lz: isLight ? '#dc2626' : '#f87171',
      gradM: isLight ? '#0369a1' : '#38bdf8',
      gradRs: isLight ? '#b45309' : '#fbbf24',
    };
  }

  private redrawCanvases(): void {
    if (!this.lastResult || !this.backdrop) return;
    if (this.activeTab === 'orbits') {
      this.drawOrbitXY();
      this.drawOrbitRZ();
    } else if (this.activeTab === 'conservation') {
      this.drawConservationDrift();
      this.drawRotationCurve();
    } else if (this.activeTab === 'gradients') {
      this.drawGradients();
    }
  }

  private drawOrbitXY(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-galax-canvas="xy"]');
    const res = this.lastResult;
    if (!canvas || !res || res.orbit.length < 2) return;
    const prep = prepareHiDpiCanvas(canvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    let maxCoord = 12;
    for (const p of res.orbit) {
      maxCoord = Math.max(maxCoord, Math.abs(p.x_kpc), Math.abs(p.y_kpc));
    }
    for (const sp of res.stream_particles) {
      maxCoord = Math.max(maxCoord, Math.abs(sp.x_kpc), Math.abs(sp.y_kpc));
    }
    maxCoord *= 1.12;

    const pad = 38;
    const size = Math.min(w - 2 * pad, h - 2 * pad);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const scale = (size * 0.5) / maxCoord;
    const mapX = (x: number) => cx + x * scale;
    const mapY = (y: number) => cy - y * scale;

    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, cy);
    ctx.lineTo(w - pad, cy);
    ctx.moveTo(cx, pad);
    ctx.lineTo(cx, h - pad);
    ctx.stroke();

    // Galactic center marker
    ctx.fillStyle = pal.axis;
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();

    // Orbit path
    ctx.strokeStyle = pal.orbit;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    res.orbit.forEach((p, idx) => {
      const px = mapX(p.x_kpc);
      const py = mapY(p.y_kpc);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Stream particles
    for (const sp of res.stream_particles) {
      ctx.fillStyle = sp.leading ? pal.leading : pal.trailing;
      ctx.beginPath();
      ctx.arc(mapX(sp.x_kpc), mapY(sp.y_kpc), 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Axis labels (Unicode only, zero raw LaTeX)
    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText(`x (kpc) [\u00b1${maxCoord.toFixed(0)}]`, w * 0.5 - 38, h - 10);
    ctx.fillText('y (kpc)', 8, 16);
    if (res.stream_particles.length > 0) {
      ctx.fillStyle = pal.leading;
      ctx.fillText('Leading', w - 115, 16);
      ctx.fillStyle = pal.trailing;
      ctx.fillText('Trailing', w - 58, 16);
    }
  }

  private drawOrbitRZ(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-galax-canvas="rz"]');
    const res = this.lastResult;
    if (!canvas || !res || res.orbit.length < 2) return;
    const prep = prepareHiDpiCanvas(canvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    let rMax = 10;
    let zMax = 6;
    for (const p of res.orbit) {
      rMax = Math.max(rMax, p.r_cyl_kpc);
      zMax = Math.max(zMax, Math.abs(p.z_kpc));
    }
    for (const sp of res.stream_particles) {
      rMax = Math.max(rMax, sp.r_cyl_kpc);
      zMax = Math.max(zMax, Math.abs(sp.z_kpc));
    }
    rMax *= 1.12;
    zMax *= 1.15;

    const padL = 44;
    const padR = 16;
    const padT = 22;
    const padB = 34;
    const pw = Math.max(10, w - padL - padR);
    const ph = Math.max(10, h - padT - padB);
    const mapR = (r: number) => padL + (r / rMax) * pw;
    const mapZ = (z: number) => padT + ph * 0.5 - (z / zMax) * (ph * 0.5);

    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, padT + ph * 0.5);
    ctx.lineTo(w - padR, padT + ph * 0.5);
    ctx.stroke();

    ctx.strokeStyle = pal.orbit;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    res.orbit.forEach((p, idx) => {
      const px = mapR(p.r_cyl_kpc);
      const py = mapZ(p.z_kpc);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    for (const sp of res.stream_particles) {
      ctx.fillStyle = sp.leading ? pal.leading : pal.trailing;
      ctx.beginPath();
      ctx.arc(mapR(sp.r_cyl_kpc), mapZ(sp.z_kpc), 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText(`R (kpc) [0..${rMax.toFixed(0)}]`, padL + pw * 0.35, h - 10);
    ctx.fillText(`z (\u00b1${zMax.toFixed(0)} kpc)`, 8, 16);
  }

  private drawConservationDrift(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-galax-canvas="drift"]');
    const res = this.lastResult;
    if (!canvas || !res || res.orbit.length < 2) return;
    const prep = prepareHiDpiCanvas(canvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 48;
    const padR = 16;
    const padT = 26;
    const padB = 34;
    const pw = Math.max(10, w - padL - padR);
    const ph = Math.max(10, h - padT - padB);
    const tMax = Math.max(res.t_total_gyr, 0.05);
    const yMin = -16;
    const yMax = -1;

    const mapT = (t: number) => padL + (t / tMax) * pw;
    const mapY = (val: number) => {
      const lv = Math.max(yMin, Math.min(yMax, Math.log10(Math.max(val, 1e-16))));
      return padT + ((yMax - lv) / (yMax - yMin)) * ph;
    };

    const superDigits: Record<string, string> = {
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
    const fmtPow10 = (e: number) =>
      `10${String(e)
        .split('')
        .map((ch) => superDigits[ch] ?? ch)
        .join('')}`;

    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let exp = -15; exp <= -3; exp += 3) {
      const yy = padT + ((yMax - exp) / (yMax - yMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, yy);
      ctx.lineTo(w - padR, yy);
      ctx.stroke();
      ctx.fillStyle = pal.axis;
      ctx.font = `10px ${UI_MONO}`;
      ctx.fillText(fmtPow10(exp), 6, yy + 3);
    }

    // Energy drift curve
    ctx.strokeStyle = pal.energy;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    res.orbit.forEach((p, idx) => {
      const px = mapT(p.t_gyr);
      const py = mapY(p.rel_energy_drift);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Lz drift curve
    ctx.strokeStyle = pal.lz;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    res.orbit.forEach((p, idx) => {
      const px = mapT(p.t_gyr);
      const py = mapY(p.rel_lz_drift);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    ctx.font = `11px ${UI_SANS}`;
    ctx.fillStyle = pal.energy;
    ctx.fillText('|\u0394E/E\u2080|', padL + 6, 16);
    ctx.fillStyle = pal.lz;
    ctx.fillText('|\u0394Lz/Lz\u2080|', padL + 74, 16);
    ctx.fillStyle = pal.text;
    ctx.fillText('Time t (Gyr)', padL + pw * 0.4, h - 10);
  }

  private drawRotationCurve(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-galax-canvas="rotcurve"]');
    const res = this.lastResult;
    if (!canvas || !res || res.rotation_curve.length < 2) return;
    const prep = prepareHiDpiCanvas(canvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 46;
    const padR = 16;
    const padT = 26;
    const padB = 34;
    const pw = Math.max(10, w - padL - padR);
    const ph = Math.max(10, h - padT - padB);
    const rMax = res.rotation_curve[res.rotation_curve.length - 1].r_kpc;
    let vMax = 260;
    for (const pt of res.rotation_curve) vMax = Math.max(vMax, pt.v_total_kms * 1.1);

    const mapR = (r: number) => padL + (r / rMax) * pw;
    const mapV = (v: number) => padT + ph - (v / vMax) * ph;

    const series: Array<{ key: keyof GalaxRotationCurvePoint; color: string; label: string }> = [
      { key: 'v_total_kms', color: pal.orbit, label: 'Total' },
      { key: 'v_halo_kms', color: pal.trailing, label: 'NFW Halo' },
      { key: 'v_disk_kms', color: pal.leading, label: 'Disk' },
      { key: 'v_bulge_kms', color: pal.energy, label: 'Bulge' },
    ];

    series.forEach((s, sIdx) => {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = sIdx === 0 ? 2.1 : 1.3;
      ctx.beginPath();
      res.rotation_curve.forEach((pt, idx) => {
        const px = mapR(pt.r_kpc);
        const py = mapV(pt[s.key]);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      ctx.fillStyle = s.color;
      ctx.font = `11px ${UI_SANS}`;
      ctx.fillText(s.label, padL + sIdx * 66, 16);
    });

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText('Radius R (kpc)', padL + pw * 0.36, h - 10);
    ctx.fillText(`${vMax.toFixed(0)}`, 6, padT + 8);
  }

  private drawGradients(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-galax-canvas="grad"]');
    const res = this.lastResult;
    if (!canvas || !res || res.gradients.length < 2) return;
    const prep = prepareHiDpiCanvas(canvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 48;
    const padR = 16;
    const padT = 26;
    const padB = 34;
    const pw = Math.max(10, w - padL - padR);
    const ph = Math.max(10, h - padT - padB);
    const tMax = Math.max(res.t_total_gyr, 0.05);
    let yMax = 1e-3;
    for (const g of res.gradients) {
      yMax = Math.max(yMax, g.dr_dmvir_kpc_per_1e12, g.dr_drs_kpc_per_kpc);
    }
    yMax *= 1.15;

    const mapT = (t: number) => padL + (t / tMax) * pw;
    const mapY = (v: number) => padT + ph - (v / yMax) * ph;

    ctx.strokeStyle = pal.gradM;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    res.gradients.forEach((g, idx) => {
      const px = mapT(g.t_gyr);
      const py = mapY(g.dr_dmvir_kpc_per_1e12);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    ctx.strokeStyle = pal.gradRs;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    res.gradients.forEach((g, idx) => {
      const px = mapT(g.t_gyr);
      const py = mapY(g.dr_drs_kpc_per_kpc);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    ctx.font = `11px ${UI_SANS}`;
    ctx.fillStyle = pal.gradM;
    drawMathText(ctx, '|\u2202r/\u2202M_{vir}|', padL + 6, 16, { color: pal.gradM, align: 'left' });
    ctx.fillStyle = pal.gradRs;
    drawMathText(ctx, '|\u2202r/\u2202R_{s}|', padL + 100, 16, { color: pal.gradRs, align: 'left' });
    ctx.fillStyle = pal.text;
    ctx.fillText('Time t (Gyr)', padL + pw * 0.42, h - 10);
    ctx.fillText(yMax.toFixed(1), 6, padT + 8);
  }

  private exportCsv(): void {
    const res = this.lastResult;
    if (!res) return;
    const lines = [
      't_gyr,x_kpc,y_kpc,z_kpc,r_cyl_kpc,vx_kms,vy_kms,vz_kms,energy_kms2,lz_kpc_kms,rel_energy_drift,dr_dmvir,dr_drs',
    ];
    res.orbit.forEach((p, idx) => {
      const g = res.gradients[idx];
      lines.push(
        [
          p.t_gyr,
          p.x_kpc,
          p.y_kpc,
          p.z_kpc,
          p.r_cyl_kpc,
          p.vx_kms,
          p.vy_kms,
          p.vz_kms,
          p.energy_kms2,
          p.lz_kpc_kms,
          p.rel_energy_drift,
          g ? g.dr_dmvir_kpc_per_1e12 : 0,
          g ? g.dr_drs_kpc_per_kpc : 0,
        ].join(','),
      );
    });
    triggerBlobDownload(
      new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }),
      `galax_${res.preset_id}_orbit.csv`,
    );
  }

  private exportJson(): void {
    const res = this.lastResult;
    if (!res) return;
    triggerBlobDownload(
      new Blob([JSON.stringify(res, null, 2)], { type: 'application/json;charset=utf-8' }),
      `galax_${res.preset_id}.json`,
    );
  }

  private exportPython(): void {
    const res = this.lastResult;
    if (!res) return;
    triggerBlobDownload(
      new Blob([res.run_galax_py], { type: 'text/x-python;charset=utf-8' }),
      `run_galax_${res.preset_id}.py`,
    );
  }

  private exportBibtex(): void {
    const res = this.lastResult;
    if (!res) return;
    triggerBlobDownload(
      new Blob([res.bibtex], { type: 'application/x-bibtex;charset=utf-8' }),
      'galax_citations.bib',
    );
  }
}
