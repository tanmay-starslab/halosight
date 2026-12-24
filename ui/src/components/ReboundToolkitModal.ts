import { API_BASE } from '../api/client';
import {
  buildCsvContent,
  copyTextToClipboard,
  downloadJsonFile,
  downloadTextFile,
  type CsvCellValue,
} from '../lib/exportUtils';
import {
  formatEngineProvenance,
  triggerToolkitEnvInstall,
} from '../lib/toolkitRealTools';
import { store } from '../state/store';
import { buildToolkitUrl } from '../state/workspaceRouter';
import { prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { getPlotTheme } from '../utils/plotTheme';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { openPopoutWindow } from '../lib/popoutWindow';
export type ReboundIntegrator = 'whfast' | 'velocity_verlet';
export type ReboundEngineMode = 'auto' | 'upstream' | 'preview';
export type ReboundPresetId =
  | 'exoplanet_resonant'
  | 'kozai_lidov_triple'
  | 'binary_smbh_disk'
  | 'solar_system_giants';

export interface CustomBodyInput {
  name: string;
  color?: string;
  mass: number;
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  a?: number;
  e?: number;
  inc_deg?: number;
  omega_deg?: number;
  big_omega_deg?: number;
  true_anom_deg?: number;
}

export interface ReboundToolkitParams {
  preset: ReboundPresetId;
  integrator: ReboundIntegrator;
  t_end: number;
  dt: number;
  n_samples: number;
  softening: number;
  perturber_inclination_deg: number;
  perturber_eccentricity: number;
  mass_ratio_scale: number;
  enable_megno: boolean;
  custom_bodies?: CustomBodyInput[];
  tracked_body_index?: number;
  engine_mode?: ReboundEngineMode;
}

interface ReboundPresetInfo {
  id: ReboundPresetId;
  name: string;
  regime: string;
  params: ReboundToolkitParams;
}

interface OrbitalElements {
  a: number;
  e: number;
  inc_deg: number;
  omega_deg: number;
  big_omega_deg: number;
  kozai_integral: number;
}

interface BodyTrajectory {
  name: string;
  color: string;
  mass: number;
  x: number[];
  y: number[];
  z: number[];
  final_elements: OrbitalElements | null;
  a_series: number[];
  e_series: number[];
  inc_deg_series: number[];
  omega_deg_series: number[];
  big_omega_deg_series: number[];
}

interface ReboundDiagnostics {
  total_steps: number;
  effective_dt: number;
  energy_initial: number;
  energy_final: number;
  max_rel_energy_error: number;
  rms_rel_energy_error: number;
  angmom_initial: number;
  angmom_final: number;
  max_rel_angmom_error: number;
  megno_final: number;
  megno_mean_final: number;
  chaos_regime: string;
  lyapunov_time: number | null;
  tracked_body_name: string;
  kozai_e_min: number;
  kozai_e_max: number;
  kozai_inc_min_deg: number;
  kozai_inc_max_deg: number;
}

export interface ReboundExternalBridgeStatus {
  available: boolean;
  python_path: string | null;
  rebound_version: string | null;
  engine_mode: string;
  install_hint: string;
  env_group?: string | null;
}

export interface ReboundToolkitResponse {
  preset: ReboundPresetId;
  preset_label: string;
  integrator: ReboundIntegrator;
  integrator_label: string;
  length_unit: string;
  time_unit: string;
  mass_unit: string;
  t_end: number;
  dt: number;
  times: number[];
  rel_energy_error: number[];
  rel_angmom_error: number[];
  megno_series: number[];
  megno_mean_series: number[];
  bodies: BodyTrajectory[];
  diagnostics: ReboundDiagnostics;
  run_rebound_py: string;
  bibtex: string;
  presets: ReboundPresetInfo[];
  external_bridge?: ReboundExternalBridgeStatus;
  elapsed_ms: number;
  execution_mode?: string;
  tracked_body_index?: number;
  warnings?: string[];
}

export const DEFAULT_REBOUND_PARAMS: ReboundToolkitParams = {
  preset: 'exoplanet_resonant',
  integrator: 'whfast',
  t_end: 40.0,
  dt: 0.01,
  n_samples: 180,
  softening: 0.0,
  perturber_inclination_deg: 2.5,
  perturber_eccentricity: 0.05,
  mass_ratio_scale: 1.0,
  enable_megno: true,
};

export function formatSci(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return 'N/A';
  if (n === 0) return '0.00';
  const abs = Math.abs(n);
  const sign = n < 0 ? '\u2212' : '';
  if (abs >= 1e-2 && abs < 1e4) {
    return `${sign}${abs.toFixed(digits)}`;
  }
  const exp = Math.floor(Math.log10(abs));
  const mant = abs / Math.pow(10, exp);
  const expSign = exp < 0 ? `\u2212${Math.abs(exp)}` : `${exp}`;
  return `${sign}${mant.toFixed(digits)}e${expSign}`;
}

export function formatFinite(n: number | null | undefined, digits = 3): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 'N/A';
  return n < 0 ? `\u2212${Math.abs(n).toFixed(digits)}` : n.toFixed(digits);
}

function optFiniteNum(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : undefined;
}

function normalizeCustomBodyRow(row: Record<string, unknown>, idx: number): CustomBodyInput {
  const lowerMap: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    lowerMap[k.trim().toLowerCase()] = v;
  }
  const mass = optFiniteNum(lowerMap.mass ?? lowerMap.m);
  if (mass === undefined || mass < 0) {
    throw new Error(`Row ${idx + 1}: missing or invalid non-negative 'mass' column`);
  }
  const nameRaw = lowerMap.name ?? lowerMap.body ?? lowerMap.id;
  const name = typeof nameRaw === 'string' && nameRaw.trim().length > 0
    ? nameRaw.trim()
    : `Body ${idx}`;
  const colorRaw = lowerMap.color;
  const color = typeof colorRaw === 'string' && colorRaw.trim().length > 0
    ? colorRaw.trim()
    : undefined;

  const body: CustomBodyInput = { name, mass };
  if (color) body.color = color;

  const x = optFiniteNum(lowerMap.x);
  const y = optFiniteNum(lowerMap.y);
  const z = optFiniteNum(lowerMap.z);
  const vx = optFiniteNum(lowerMap.vx);
  const vy = optFiniteNum(lowerMap.vy);
  const vz = optFiniteNum(lowerMap.vz);
  if (
    x !== undefined || y !== undefined || z !== undefined ||
    vx !== undefined || vy !== undefined || vz !== undefined
  ) {
    body.x = x ?? 0;
    body.y = y ?? 0;
    body.z = z ?? 0;
    body.vx = vx ?? 0;
    body.vy = vy ?? 0;
    body.vz = vz ?? 0;
  } else {
    const a = optFiniteNum(lowerMap.a ?? lowerMap.semi_major_axis);
    if (a !== undefined) {
      body.a = a;
      body.e = optFiniteNum(lowerMap.e ?? lowerMap.ecc ?? lowerMap.eccentricity) ?? 0;
      body.inc_deg = optFiniteNum(lowerMap.inc_deg ?? lowerMap.inc ?? lowerMap.i) ?? 0;
      body.omega_deg = optFiniteNum(lowerMap.omega_deg ?? lowerMap.omega) ?? 0;
      body.big_omega_deg = optFiniteNum(lowerMap.big_omega_deg ?? lowerMap.lan ?? lowerMap.node_deg) ?? 0;
      body.true_anom_deg = optFiniteNum(lowerMap.true_anom_deg ?? lowerMap.f ?? lowerMap.nu) ?? 0;
    } else if (idx > 0) {
      throw new Error(
        `Row ${idx + 1} (${name}): provide Cartesian (x, y, z, vx, vy, vz) or Keplerian (a, e, ...) columns`,
      );
    }
  }
  return body;
}

/**
 * Parse a user-uploaded CSV, TSV, or JSON file of N-body initial conditions.
 * Supports Cartesian `(name, mass, x, y, z, vx, vy, vz)` and Keplerian `(name, mass, a, e, inc_deg, ...)` tables.
 */
export function parseCustomBodiesText(filename: string, text: string): CustomBodyInput[] {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Uploaded file is empty');
  }

  let rows: Array<Record<string, unknown>> = [];
  const lowerName = filename.toLowerCase();
  if (lowerName.endsWith('.json') || trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Invalid JSON in ${filename}: ${(err as Error).message}`);
    }
    const arr = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).bodies)
        ? (parsed as Record<string, unknown>).bodies as unknown[]
        : null);
    if (!arr) {
      throw new Error('JSON must be an array of body objects or an object with a "bodies" array');
    }
    rows = arr.map((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`JSON entry ${idx + 1} must be an object`);
      }
      return item as Record<string, unknown>;
    });
  } else {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));
    if (lines.length < 3) {
      throw new Error('CSV/TSV must include a header row and at least 2 body rows');
    }
    const delim = lines[0].includes('\t') ? '\t' : ',';
    const headers = lines[0].split(delim).map((h) => h.trim().replace(/^["']|["']$/g, ''));
    for (let r = 1; r < lines.length; r++) {
      const cells = lines[r].split(delim).map((c) => c.trim().replace(/^["']|["']$/g, ''));
      const obj: Record<string, unknown> = {};
      headers.forEach((h, cIdx) => {
        if (h) obj[h] = cells[cIdx] ?? '';
      });
      rows.push(obj);
    }
  }

  if (rows.length < 2) {
    throw new Error(`Need at least 2 bodies for N-body integration, got ${rows.length}`);
  }
  if (rows.length > 64) {
    throw new Error(`Custom N-body upload supports at most 64 bodies, got ${rows.length}`);
  }
  const bodies = rows.map((row, idx) => normalizeCustomBodyRow(row, idx));
  if (bodies[0].mass <= 0) {
    throw new Error('Primary body (row 1) must have mass > 0');
  }
  return bodies;
}

/**
 * Build an RFC-4180 CSV containing time-series conservation residuals, MEGNO,
 * Cartesian trajectories, and osculating orbital elements for all integrated bodies.
 */
export function buildReboundCsvExport(resp: ReboundToolkitResponse): string {
  const headers: string[] = [
    `t_${resp.time_unit}`,
    'rel_energy_error',
    'rel_angmom_error',
    'megno_mean',
  ];
  const safeNames = resp.bodies.map((b, idx) =>
    (b.name || `body_${idx}`).replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '') || `body_${idx}`,
  );
  resp.bodies.forEach((b, idx) => {
    const p = safeNames[idx];
    headers.push(`${p}_x_${resp.length_unit}`, `${p}_y_${resp.length_unit}`, `${p}_z_${resp.length_unit}`);
    if (b.a_series.length > 0) {
      headers.push(
        `${p}_a_${resp.length_unit}`,
        `${p}_e`,
        `${p}_inc_deg`,
        `${p}_omega_deg`,
        `${p}_big_omega_deg`,
      );
    }
  });

  const rows: CsvCellValue[][] = [];
  for (let i = 0; i < resp.times.length; i++) {
    const row: CsvCellValue[] = [
      resp.times[i],
      resp.rel_energy_error[i] ?? 0,
      resp.rel_angmom_error[i] ?? 0,
      resp.megno_mean_series[i] ?? 0,
    ];
    for (const b of resp.bodies) {
      row.push(b.x[i] ?? '', b.y[i] ?? '', b.z[i] ?? '');
      if (b.a_series.length > 0) {
        row.push(
          b.a_series[i] ?? '',
          b.e_series[i] ?? '',
          b.inc_deg_series[i] ?? '',
          b.omega_deg_series[i] ?? '',
          b.big_omega_deg_series[i] ?? '',
        );
      }
    }
    rows.push(row);
  }
  const csv = buildCsvContent(headers, rows);
  return isReliable(resp.diagnostics) ? csv : `# ${reboundWarnings(resp)[0]}\n${csv}`;
}

/** 0.001 is the loosest energy error the engine's own tests accept. Past it the orbit is a numerical accident. */
function isReliable(d: ReboundDiagnostics): boolean {
  return d.max_rel_energy_error < 1e-3;
}

/** The warnings shown in the window and written into the files. */
function reboundWarnings(resp: ReboundToolkitResponse): string[] {
  const warnings = [...(resp.warnings ?? [])];
  if (!isReliable(resp.diagnostics)) {
    warnings.unshift(
      `This orbit is not reliable: energy drifted by ${formatSci(resp.diagnostics.max_rel_energy_error, 2)} of its starting value (it should stay below 0.001). Use a shorter timestep or span.`,
    );
  }
  return warnings;
}

/**
 * Build a JSON export bundle with full trajectories, osculating elements,
 * diagnostics, warnings, and explicit execution provenance.
 */
export function buildReboundJsonExport(resp: ReboundToolkitResponse): Record<string, unknown> {
  return {
    toolkit: 'rebound',
    provenance: {
      execution_mode: resp.execution_mode ?? 'analytical_preview',
      engine_mode: resp.external_bridge?.engine_mode ?? 'Analytical Preview',
      rebound_version: resp.external_bridge?.rebound_version ?? null,
      env_group: resp.external_bridge?.env_group ?? 'dyn',
      preset: resp.preset,
      preset_label: resp.preset_label,
      integrator: resp.integrator,
      integrator_label: resp.integrator_label,
    },
    units: {
      length: resp.length_unit,
      time: resp.time_unit,
      mass: resp.mass_unit,
    },
    t_end: resp.t_end,
    dt: resp.dt,
    tracked_body_index: resp.tracked_body_index ?? 1,
    warnings: reboundWarnings(resp),
    diagnostics: resp.diagnostics,
    times: resp.times,
    rel_energy_error: resp.rel_energy_error,
    rel_angmom_error: resp.rel_angmom_error,
    megno_series: resp.megno_series,
    megno_mean_series: resp.megno_mean_series,
    bodies: resp.bodies,
  };
}

export interface ReboundToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const STYLE_ID = 'rebound-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.rebound-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim, rgba(6, 7, 10, 0.68));
  padding: 18px;
}
.rebound-tk-backdrop.open {
  display: flex;
}
.rebound-tk-backdrop.popout {
  padding: 0;
  background: var(--bg-canvas, #090a0d);
}
.rebound-tk-card {
  width: min(1340px, 96vw);
  height: min(890px, 94vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface-solid, #111216);
  color: var(--text-primary, #f4f5f7);
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.18));
  border-radius: 14px;
  box-shadow: var(--shadow-modal, 0 28px 72px rgba(0, 0, 0, 0.8));
  overflow: hidden;
  font-family: var(--font-sans, ${UI_SANS});
}
.rebound-tk-backdrop.popout .rebound-tk-card {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.rebound-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  background: var(--bg-chrome, rgba(15, 16, 21, 0.96));
  flex-wrap: wrap;
}
.rebound-tk-header-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.rebound-tk-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-primary, #f4f5f7);
}
.rebound-tk-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.12));
  background: var(--bg-surface, rgba(255, 255, 255, 0.04));
  color: var(--text-secondary, #c0c6d2);
}
.rebound-tk-badge.local {
  border-color: rgba(16, 185, 129, 0.45);
  color: #34d399;
}
.rebound-tk-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.rebound-tk-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  min-width: 24px;
  height: 30px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.14));
  background: var(--bg-surface, rgba(255, 255, 255, 0.04));
  color: var(--text-primary, #f4f5f7);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.rebound-tk-btn:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.09));
}
.rebound-tk-btn:focus-visible,
.rebound-tk-select:focus-visible,
.rebound-tk-range:focus-visible,
.rebound-tk-tab:focus-visible,
.rebound-tk-check:focus-visible {
  outline: 2px solid var(--accent-primary-text, #38bdf8);
  outline-offset: 2px;
}
.rebound-tk-body {
  display: grid;
  grid-template-columns: 310px 1fr;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.rebound-tk-body.rebound-tk-body-lab {
  grid-template-columns: 1fr;
}
.rebound-tk-body.rebound-tk-body-lab .rebound-tk-sidebar,
.rebound-tk-body.rebound-tk-body-lab .rebound-tk-kpi-grid,
.rebound-tk-body.rebound-tk-body-lab .rebound-tk-banner {
  display: none;
}
@media (max-width: 900px) {
  .rebound-tk-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
.rebound-tk-sidebar {
  padding: 14px;
  border-right: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.rebound-tk-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.rebound-tk-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary, #c0c6d2);
}
.rebound-tk-val {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11.5px;
  color: var(--text-primary, #f4f5f7);
}
.rebound-tk-select {
  min-height: 24px;
  height: 32px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.14));
  background: var(--bg-canvas, #0b0d12);
  color: var(--text-primary, #f4f5f7);
  font-size: 12px;
}
.rebound-tk-range {
  width: 100%;
  accent-color: var(--accent-primary, #38bdf8);
}
.rebound-tk-check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary, #c0c6d2);
}
.rebound-tk-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 12px 14px;
  gap: 10px;
  overflow-y: auto;
}
.rebound-tk-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}
.rebound-tk-kpi {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  background: var(--bg-surface, rgba(255, 255, 255, 0.03));
}
.rebound-tk-kpi-label {
  font-size: 11px;
  color: var(--text-muted, #9299a8);
}
.rebound-tk-kpi-value {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 13.5px;
  font-weight: 600;
  margin-top: 2px;
  color: var(--text-primary, #f4f5f7);
}
.rebound-tk-tablist {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  padding-bottom: 6px;
}
.rebound-tk-tab {
  min-height: 24px;
  min-width: 24px;
  padding: 5px 12px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary, #c0c6d2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.rebound-tk-tab[aria-selected="true"] {
  background: var(--bg-surface, rgba(56, 189, 248, 0.14));
  border-color: rgba(56, 189, 248, 0.35);
  color: var(--text-primary, #f4f5f7);
}
.rebound-tk-panel {
  display: none;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-height: 0;
}
.rebound-tk-panel.active {
  display: flex;
}
.rebound-tk-panel[hidden] {
  display: none;
}
.rebound-tk-plots {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  min-height: 290px;
}
@media (max-width: 1000px) {
  .rebound-tk-plots {
    grid-template-columns: 1fr;
  }
}
.rebound-tk-plot-box {
  position: relative;
  border-radius: 9px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-canvas, #0d1017);
  min-height: 270px;
  overflow: hidden;
}
.rebound-tk-canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.rebound-tk-table-wrap {
  flex: none;
  border-radius: 9px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  overflow-x: auto;
}
.rebound-tk-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.rebound-tk-table th,
.rebound-tk-table td {
  padding: 6px 10px;
  text-align: right;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.06));
  font-family: var(--font-mono, ${UI_MONO});
}
.rebound-tk-table th:first-child,
.rebound-tk-table td:first-child {
  text-align: left;
  font-family: var(--font-sans, ${UI_SANS});
}
.rebound-tk-table th {
  color: var(--text-muted, #9299a8);
  font-weight: 600;
}
.rebound-tk-pre {
  margin: 0;
  padding: 12px;
  border-radius: 9px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-canvas, #0c0e14);
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-primary, #f4f5f7);
  overflow: auto;
  max-height: 360px;
  white-space: pre;
}
.rebound-tk-status {
  font-size: 11.5px;
  color: var(--text-muted, #9299a8);
}
.rebound-tk-banner {
  display: none;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.4;
}
.rebound-tk-banner.visible {
  display: block;
}
.rebound-tk-banner.warn {
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.4);
  color: #fbbf24;
}
.rebound-tk-banner.error {
  background: rgba(244, 63, 94, 0.14);
  border: 1px solid rgba(244, 63, 94, 0.45);
  color: #fda4af;
}
.rebound-tk-upload-row {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}
.rebound-tk-upload-meta {
  font-size: 11px;
  color: var(--text-muted, #9299a8);
  line-height: 1.35;
}
.rebound-tk-btn.install {
  border-color: rgba(56, 189, 248, 0.45);
  color: #7dd3fc;
}
[data-theme="light"] .rebound-tk-card {
  background: #f8fafc;
  color: #0f172a;
  border-color: #cbd5e1;
}
[data-theme="light"] .rebound-tk-btn,
[data-theme="light"] .rebound-tk-select {
  background: #ffffff;
  color: #0f172a;
  border-color: #94a3b8;
}
[data-theme="light"] .rebound-tk-kpi,
[data-theme="light"] .rebound-tk-plot-box,
[data-theme="light"] .rebound-tk-pre {
  background: #ffffff;
  color: #0f172a;
  border-color: #cbd5e1;
}
[data-theme="light"] .rebound-tk-tab {
  color: #334155;
}
[data-theme="light"] .rebound-tk-tab[aria-selected="true"] {
  background: #e0f2fe;
  border-color: #0284c7;
  color: #0c4a6e;
}
[data-theme="light"] .rebound-tk-banner.error {
  background: #fee2e2;
  border-color: #f87171;
  color: #991b1b;
}
[data-theme="light"] .rebound-tk-banner.warn {
  background: #fef3c7;
  border-color: #f59e0b;
  color: #78350f;
}
@media (prefers-reduced-motion: reduce) {
  .rebound-tk-btn,
  .rebound-tk-tab {
    transition: none;
    animation: none;
  }
}
`;
  document.head.appendChild(style);
}

function prepCanvas(
  canvas: HTMLCanvasElement,
): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  return prepareHiDpiCanvas(canvas, { minSize: 12 });
}

function downloadText(filename: string, content: string): void {
  downloadTextFile(content, filename);
}

type ActiveTab = 'orbits' | 'conservation' | 'export' | 'lab';

export class ReboundToolkitModal {
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private openFlag = false;
  private popoutFlag = false;
  private previousFocus: HTMLElement | null = null;
  private params: ReboundToolkitParams = { ...DEFAULT_REBOUND_PARAMS, engine_mode: 'auto' };
  private data: ReboundToolkitResponse | null = null;
  private bridgeStatus: ReboundExternalBridgeStatus | null = null;
  private customSourceName: string | null = null;
  private activeTab: ActiveTab = 'orbits';
  private labView: LabView | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private statusAbortCtrl: AbortController | null = null;
  private installAbortCtrl: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  private orbitCanvas!: HTMLCanvasElement;
  private elemCanvas!: HTMLCanvasElement;
  private energyCanvas!: HTMLCanvasElement;
  private megnoCanvas!: HTMLCanvasElement;
  private statusEl!: HTMLElement;
  private engineBadgeEl!: HTMLElement;
  private installBtnEl!: HTMLButtonElement;
  private warningsEl!: HTMLElement;
  private errorEl!: HTMLElement;
  private trackedSelectEl!: HTMLSelectElement;
  private uploadMetaEl!: HTMLElement;
  private clearUploadBtnEl!: HTMLButtonElement;
  private kpiEl!: HTMLElement;
  private elemTableBody!: HTMLElement;
  private pyPre!: HTMLElement;
  private bibPre!: HTMLElement;

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && e.key === 'Escape' && this.openFlag && !this.popoutFlag) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(private opts: ReboundToolkitModalOptions = {}) {
    ensureStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop rebound-tk-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && this.activeTab !== 'lab' && changed.has('theme')) {
        this.drawAllPlots();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(options?: { popout?: boolean; presetId?: string }): void {
    if (options?.popout) {
      this.popoutFlag = true;
      this.el.classList.add('popout');
    }
    if (this.openFlag) return;
    this.previousFocus =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.openFlag = true;
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDown);
    }
    uisfx.play('popover-open');
    this.attachResizeObserver();
    if (options?.presetId) {
      this.applyPresetById(options.presetId);
    }
    void this.fetchBridgeStatus();
    void this.runSimulation();
    if (this.activeTab === 'lab') {
      this.setActiveTab('lab', true);
    } else {
      this.el.querySelector<HTMLElement>('#rebound-preset-select')?.focus();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.statusAbortCtrl?.abort();
    this.statusAbortCtrl = null;
    this.installAbortCtrl?.abort();
    this.installAbortCtrl = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown);
    }
    if (!opts?.silent) {
      uisfx.play('popover-close');
      this.opts.onClose?.();
    }
    if (this.previousFocus && document.contains(this.previousFocus)) {
      this.previousFocus.focus();
    }
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="rebound-tk-card" role="dialog" aria-modal="true" aria-labelledby="rebound-tk-heading">
        <header class="rebound-tk-header">
          <div class="rebound-tk-header-left">
            <h2 id="rebound-tk-heading" class="rebound-tk-title">REBOUND Symplectic N-Body</h2>
            <span class="rebound-tk-badge" data-slot="engine">Analytical Preview</span>
            <button type="button" class="rebound-tk-btn install" data-cursor="pointer" data-action="install-env" hidden>Install Managed Env (dyn)</button>
            <span class="rebound-tk-status" data-slot="status" aria-live="polite">Ready</span>
          </div>
          <div class="rebound-tk-actions">
            <button type="button" class="rebound-tk-btn" data-cursor="pointer" data-action="export-csv">Export CSV</button>
            <button type="button" class="rebound-tk-btn" data-cursor="pointer" data-action="export-json">Export JSON</button>
            <button type="button" class="rebound-tk-btn" data-cursor="pointer" data-action="export-py">Export run_rebound.py</button>
            <button type="button" class="rebound-tk-btn" data-cursor="pointer" data-action="copy-bibtex">Copy BibTeX</button>
            <button type="button" class="rebound-tk-btn" data-cursor="pointer" data-action="popout">Pop Out</button>
            <button type="button" class="rebound-tk-btn" data-cursor="pointer" data-action="close" aria-label="Close REBOUND">${iconSvg('close', 14)} Close</button>
          </div>
        </header>

        <div class="rebound-tk-body">
          <aside class="rebound-tk-sidebar" aria-label="N-Body Simulation Parameters">
            <div class="rebound-tk-field">
              <label for="rebound-engine-select" class="rebound-tk-label-row">Execution Engine</label>
              <select id="rebound-engine-select" class="rebound-tk-select" data-cursor="pointer" data-ctrl="engine_mode">
                <option value="auto">Auto (Upstream REBOUND if installed)</option>
                <option value="upstream">Upstream REBOUND (managed dyn env)</option>
                <option value="preview">Analytical Preview (Native Rust)</option>
              </select>
            </div>

            <div class="rebound-tk-field">
              <label for="rebound-preset-select" class="rebound-tk-label-row">Astrophysical System</label>
              <select id="rebound-preset-select" class="rebound-tk-select" data-cursor="pointer" data-ctrl="preset">
                <option value="exoplanet_resonant">Resonant Exoplanets (1:2:4)</option>
                <option value="kozai_lidov_triple">Hierarchical Triple (Kozai-Lidov)</option>
                <option value="binary_smbh_disk">Binary SMBH &amp; Circumbinary Disk</option>
                <option value="solar_system_giants">Outer Solar System Giants</option>
              </select>
            </div>

            <div class="rebound-tk-field">
              <label class="rebound-tk-label-row" for="rebound-ic-upload">Custom N-Body Initial Conditions</label>
              <div class="rebound-tk-upload-row">
                <input id="rebound-ic-upload" type="file" accept=".csv,.tsv,.txt,.json" hidden data-ctrl="ic_file" />
                <button type="button" class="rebound-tk-btn" data-cursor="pointer" data-action="upload-ic">Upload CSV/JSON</button>
                <button type="button" class="rebound-tk-btn" data-cursor="pointer" data-action="clear-ic" hidden>Use Preset</button>
              </div>
              <div class="rebound-tk-upload-meta" data-slot="upload-meta">Columns: name, mass, x, y, z, vx, vy, vz (or a, e, inc_deg)</div>
            </div>

            <div class="rebound-tk-field">
              <label for="rebound-integrator-select" class="rebound-tk-label-row">Symplectic Integrator</label>
              <select id="rebound-integrator-select" class="rebound-tk-select" data-cursor="pointer" data-ctrl="integrator">
                <option value="whfast">WHFast (Wisdom-Holman Jacobi DKD)</option>
                <option value="velocity_verlet">Velocity-Verlet (Cartesian Leapfrog)</option>
              </select>
            </div>

            <div class="rebound-tk-field">
              <label for="rebound-tracked-select" class="rebound-tk-label-row">Tracked Secular Body</label>
              <select id="rebound-tracked-select" class="rebound-tk-select" data-cursor="pointer" data-ctrl="tracked_body_index">
                <option value="">Preset Default</option>
              </select>
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-tend">Integration Span</label>
                <span class="rebound-tk-val" data-val="t_end">40.0</span>
              </div>
              <input id="rebound-tend" class="rebound-tk-range" type="range" data-cursor="pointer" min="1" max="5000" step="1" value="40" data-ctrl="t_end" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-dt">Symplectic Timestep (dt)</label>
                <span class="rebound-tk-val" data-val="dt">0.010</span>
              </div>
              <input id="rebound-dt" class="rebound-tk-range" type="range" data-cursor="pointer" min="0.001" max="2.0" step="0.001" value="0.01" data-ctrl="dt" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-inc">Perturber Inclination (deg)</label>
                <span class="rebound-tk-val" data-val="perturber_inclination_deg">2.5</span>
              </div>
              <input id="rebound-inc" class="rebound-tk-range" type="range" data-cursor="pointer" min="0" max="180" step="0.01" value="2.5" data-ctrl="perturber_inclination_deg" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-ecc">Perturber Eccentricity</label>
                <span class="rebound-tk-val" data-val="perturber_eccentricity">0.05</span>
              </div>
              <input id="rebound-ecc" class="rebound-tk-range" type="range" data-cursor="pointer" min="0" max="0.95" step="0.001" value="0.05" data-ctrl="perturber_eccentricity" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-mass-scale">Companion Mass Scale</label>
                <span class="rebound-tk-val" data-val="mass_ratio_scale">1.00</span>
              </div>
              <input id="rebound-mass-scale" class="rebound-tk-range" type="range" data-cursor="pointer" min="0.2" max="5.0" step="0.1" value="1.0" data-ctrl="mass_ratio_scale" />
            </div>

            <div class="rebound-tk-field">
              <div class="rebound-tk-label-row">
                <label for="rebound-softening">Plummer Softening</label>
                <span class="rebound-tk-val" data-val="softening">0.000</span>
              </div>
              <input id="rebound-softening" class="rebound-tk-range" type="range" data-cursor="pointer" min="0" max="0.1" step="0.002" value="0" data-ctrl="softening" />
            </div>

            <label class="rebound-tk-check-row" data-cursor="pointer" for="rebound-megno-toggle">
              <input id="rebound-megno-toggle" class="rebound-tk-check" type="checkbox" data-cursor="pointer" checked data-ctrl="enable_megno" />
              <span>Integrate Variational MEGNO Chaos Indicator</span>
            </label>
          </aside>

          <section class="rebound-tk-main" aria-label="Simulation Diagnostics and Plots">
            <div class="rebound-tk-banner error" role="alert" data-slot="error"></div>
            <div class="rebound-tk-banner warn" role="status" data-slot="warnings"></div>
            <div class="rebound-tk-kpi-grid" data-slot="kpis"></div>

            <div class="rebound-tk-tablist" role="tablist" aria-label="REBOUND Studio Views">
              <button type="button" class="rebound-tk-tab" data-cursor="pointer" role="tab" id="rebound-tab-orbits" aria-selected="true" tabindex="0" aria-controls="rebound-panel-orbits" data-tab="orbits">Orbits &amp; Elements</button>
              <button type="button" class="rebound-tk-tab" data-cursor="pointer" role="tab" id="rebound-tab-conservation" aria-selected="false" tabindex="-1" aria-controls="rebound-panel-conservation" data-tab="conservation">Conservation &amp; MEGNO</button>
              <button type="button" class="rebound-tk-tab" data-cursor="pointer" role="tab" id="rebound-tab-export" aria-selected="false" tabindex="-1" aria-controls="rebound-panel-export" data-tab="export">Python &amp; BibTeX</button>
              <button type="button" class="rebound-tk-tab" data-cursor="pointer" role="tab" id="rebound-tab-lab" aria-selected="false" tabindex="-1" aria-controls="rebound-panel-lab" data-tab="lab" data-tooltip="Runs rebound N-body integration on your initial conditions or parameters">Your data</button>
            </div>

            <div id="rebound-panel-orbits" class="rebound-tk-panel active" role="tabpanel" aria-labelledby="rebound-tab-orbits">
              <div class="rebound-tk-plots">
                <div class="rebound-tk-plot-box">
                  <canvas role="img" class="rebound-tk-canvas" data-cursor="crosshair" data-canvas="orbit" aria-label="Orbital Plane Trajectory Plot"></canvas>
                </div>
                <div class="rebound-tk-plot-box">
                  <canvas role="img" class="rebound-tk-canvas" data-cursor="crosshair" data-canvas="elements" aria-label="Eccentricity and Inclination Time Series"></canvas>
                </div>
              </div>
              <div class="rebound-tk-table-wrap">
                <table class="rebound-tk-table">
                  <thead>
                    <tr>
                      <th>Body</th>
                      <th>Mass</th>
                      <th>a</th>
                      <th>e</th>
                      <th>i (deg)</th>
                      <th>&omega; (deg)</th>
                      <th>&Omega; (deg)</th>
                      <th>Kozai H</th>
                    </tr>
                  </thead>
                  <tbody data-slot="elem-table"></tbody>
                </table>
              </div>
            </div>

            <div id="rebound-panel-conservation" class="rebound-tk-panel" role="tabpanel" aria-labelledby="rebound-tab-conservation">
              <div class="rebound-tk-plots">
                <div class="rebound-tk-plot-box">
                  <canvas role="img" class="rebound-tk-canvas" data-cursor="crosshair" data-canvas="energy" aria-label="Relative Energy and Angular Momentum Conservation"></canvas>
                </div>
                <div class="rebound-tk-plot-box">
                  <canvas role="img" class="rebound-tk-canvas" data-cursor="crosshair" data-canvas="megno" aria-label="MEGNO Chaos Indicator Time Series"></canvas>
                </div>
              </div>
            </div>

            <div id="rebound-panel-export" class="rebound-tk-panel" role="tabpanel" aria-labelledby="rebound-tab-export">
              <pre class="rebound-tk-pre" data-slot="py-preview"></pre>
              <pre class="rebound-tk-pre" data-slot="bib-preview"></pre>
            </div>
            <div id="rebound-panel-lab" class="rebound-tk-panel" role="tabpanel" aria-labelledby="rebound-tab-lab" hidden></div>
          </section>
        </div>
      </div>
    `;

    this.orbitCanvas = this.el.querySelector('[data-canvas="orbit"]')!;
    this.elemCanvas = this.el.querySelector('[data-canvas="elements"]')!;
    this.energyCanvas = this.el.querySelector('[data-canvas="energy"]')!;
    this.megnoCanvas = this.el.querySelector('[data-canvas="megno"]')!;
    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.engineBadgeEl = this.el.querySelector('[data-slot="engine"]')!;
    this.installBtnEl = this.el.querySelector('[data-action="install-env"]')!;
    this.warningsEl = this.el.querySelector('[data-slot="warnings"]')!;
    this.errorEl = this.el.querySelector('[data-slot="error"]')!;
    this.trackedSelectEl = this.el.querySelector('[data-ctrl="tracked_body_index"]')!;
    this.uploadMetaEl = this.el.querySelector('[data-slot="upload-meta"]')!;
    this.clearUploadBtnEl = this.el.querySelector('[data-action="clear-ic"]')!;
    this.kpiEl = this.el.querySelector('[data-slot="kpis"]')!;
    this.elemTableBody = this.el.querySelector('[data-slot="elem-table"]')!;
    this.pyPre = this.el.querySelector('[data-slot="py-preview"]')!;
    this.bibPre = this.el.querySelector('[data-slot="bib-preview"]')!;
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    this.kpiEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
      label: 'Loading REBOUND symplectic integration KPIs',
      cards: [
        { titleWidth: 42, lineWidths: [76, 58], compact: true },
        { titleWidth: 38, lineWidths: [70, 52], compact: true },
      ],
    })}</div>`;
    this.elemTableBody.innerHTML = `<tr><td colspan="8">${renderSkeletonLines({
      label: 'Loading REBOUND osculating orbital elements table',
      widths: [78, 64, 72],
      compact: true,
    })}</td></tr>`;
    this.pyPre.innerHTML = renderSkeletonLines({
      label: 'Loading REBOUND Python integration script',
      widths: [56, 84, 72, 64],
      includeTitle: true,
      compact: true,
    });
    this.bibPre.innerHTML = renderSkeletonLines({
      label: 'Loading REBOUND BibTeX citations',
      widths: [48, 78, 66],
      compact: true,
    });
  }

  private clearColdSkeletons(): void {
    this.kpiEl.innerHTML = '';
    this.elemTableBody.innerHTML = '';
    this.pyPre.textContent = 'REBOUND Python export unavailable.';
    this.bibPre.textContent = 'REBOUND BibTeX unavailable.';
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el && !this.popoutFlag) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="popout"]')?.addEventListener('click', () => {
      const url = new URL(buildToolkitUrl('rebound'));
      url.searchParams.delete('workflow');
      url.searchParams.delete('step');
      url.searchParams.delete('lab');
      const win = openPopoutWindow(url.toString());
      if (win) win.opener = null;
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      if (!this.data) return;
      const csv = buildReboundCsvExport(this.data);
      downloadTextFile(csv, `rebound_${this.data.preset}_trajectories.csv`, 'text/csv;charset=utf-8');
      this.opts.onNotify?.('Exported CSV', 'Trajectories, orbital elements, and conservation logs downloaded');
    });

    this.el.querySelector('[data-action="export-json"]')?.addEventListener('click', () => {
      if (!this.data) return;
      const bundle = buildReboundJsonExport(this.data);
      downloadJsonFile(bundle, `rebound_${this.data.preset}_diagnostics.json`);
      this.opts.onNotify?.('Exported JSON', 'Full simulation diagnostics and provenance downloaded');
    });

    this.el.querySelector('[data-action="export-py"]')?.addEventListener('click', () => {
      if (!this.data) return;
      downloadText('run_rebound.py', this.data.run_rebound_py);
      this.opts.onNotify?.('Exported run_rebound.py', 'REBOUND Python script downloaded');
    });

    this.installBtnEl.addEventListener('click', () => {
      void this.installManagedEnv();
    });

    const icInput = this.el.querySelector<HTMLInputElement>('[data-ctrl="ic_file"]');
    this.el.querySelector('[data-action="upload-ic"]')?.addEventListener('click', () => {
      icInput?.click();
    });
    icInput?.addEventListener('change', () => {
      const file = icInput.files?.[0];
      if (!file) return;
      void file.text().then((text) => {
        try {
          const bodies = parseCustomBodiesText(file.name, text);
          this.params.custom_bodies = bodies;
          this.params.tracked_body_index = undefined;
          this.customSourceName = file.name;
          this.uploadMetaEl.textContent = `Loaded ${bodies.length} bodies from ${file.name}`;
          this.clearUploadBtnEl.hidden = false;
          this.clearErrorBanner();
          this.scheduleRun();
        } catch (err) {
          this.showErrorBanner((err as Error).message || 'Failed to parse custom initial conditions');
        } finally {
          icInput.value = '';
        }
      });
    });

    this.clearUploadBtnEl.addEventListener('click', () => {
      this.params.custom_bodies = undefined;
      this.params.tracked_body_index = undefined;
      this.customSourceName = null;
      this.uploadMetaEl.textContent = 'Columns: name, mass, x, y, z, vx, vy, vz (or a, e, inc_deg)';
      this.clearUploadBtnEl.hidden = true;
      this.scheduleRun();
    });

    this.el.querySelector('[data-action="copy-bibtex"]')?.addEventListener('click', () => {
      if (!this.data) return;
      void copyTextToClipboard(this.data.bibtex).then((ok) => {
        this.opts.onNotify?.(
          ok ? 'Copied BibTeX' : 'Copy unavailable',
          ok ? 'Rein & Liu (2012), Rein & Tamayo (2015)' : 'Clipboard access denied',
        );
      });
    });

    // Tab switching + WAI-ARIA Left/Right/Home/End keyboard navigation
    const tabButtons = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]'));
    tabButtons.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as ActiveTab;
        this.setActiveTab(next);
      });
      btn.addEventListener('keydown', (e) => {
        let nextIdx = -1;
        if (e.key === 'ArrowRight') {
          nextIdx = (idx + 1) % tabButtons.length;
        } else if (e.key === 'ArrowLeft') {
          nextIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
        } else if (e.key === 'Home') {
          nextIdx = 0;
        } else if (e.key === 'End') {
          nextIdx = tabButtons.length - 1;
        }
        if (nextIdx >= 0) {
          e.preventDefault();
          const target = tabButtons[nextIdx];
          this.setActiveTab(target.dataset.tab as ActiveTab, true);
        }
      });
    });

    // Engine mode selector
    const engineSel = this.el.querySelector<HTMLSelectElement>('[data-ctrl="engine_mode"]');
    engineSel?.addEventListener('change', () => {
      this.params.engine_mode = engineSel.value as ReboundEngineMode;
      this.scheduleRun();
    });

    // Preset selector
    const presetSel = this.el.querySelector<HTMLSelectElement>('[data-ctrl="preset"]');
    presetSel?.addEventListener('change', () => {
      this.params.custom_bodies = undefined;
      this.params.tracked_body_index = undefined;
      this.customSourceName = null;
      this.uploadMetaEl.textContent = 'Columns: name, mass, x, y, z, vx, vy, vz (or a, e, inc_deg)';
      this.clearUploadBtnEl.hidden = true;
      this.applyPresetById(presetSel.value);
      this.scheduleRun();
    });

    // Integrator selector
    const intSel = this.el.querySelector<HTMLSelectElement>('[data-ctrl="integrator"]');
    intSel?.addEventListener('change', () => {
      this.params.integrator = intSel.value as ReboundIntegrator;
      this.scheduleRun();
    });

    // Tracked secular body selector
    this.trackedSelectEl.addEventListener('change', () => {
      const raw = this.trackedSelectEl.value;
      const idx = raw === '' ? undefined : Number(raw);
      this.params.tracked_body_index = Number.isInteger(idx) && (idx as number) >= 1 ? idx : undefined;
      this.scheduleRun();
    });

    // Sliders
    const numericCtrls: Array<keyof ReboundToolkitParams> = [
      't_end',
      'dt',
      'perturber_inclination_deg',
      'perturber_eccentricity',
      'mass_ratio_scale',
      'softening',
    ];
    for (const key of numericCtrls) {
      const input = this.el.querySelector<HTMLInputElement>(`[data-ctrl="${key}"]`);
      input?.addEventListener('input', () => {
        const v = Number(input.value);
        if (Number.isFinite(v)) {
          (this.params as unknown as Record<string, number>)[key] = v;
          this.syncControlReadouts();
          this.scheduleRun();
        }
      });
    }

    const megnoCheck = this.el.querySelector<HTMLInputElement>('[data-ctrl="enable_megno"]');
    megnoCheck?.addEventListener('change', () => {
      this.params.enable_megno = megnoCheck.checked;
      this.scheduleRun();
    });
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#rebound-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('rebound', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setActiveTab('orbits'),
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

  private setActiveTab(tab: ActiveTab, focusTab = false): void {
    this.activeTab = tab;
    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      const isSelected = btn.dataset.tab === tab;
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      btn.setAttribute('tabindex', isSelected ? '0' : '-1');
      if (isSelected && focusTab) {
        btn.focus();
      }
    });
    const isLab = tab === 'lab';
    this.el.querySelector('.rebound-tk-body')?.classList.toggle('rebound-tk-body-lab', isLab);
    if (this.engineBadgeEl) this.engineBadgeEl.hidden = isLab;
    const panels: Record<ActiveTab, string> = {
      orbits: '#rebound-panel-orbits',
      conservation: '#rebound-panel-conservation',
      export: '#rebound-panel-export',
      lab: '#rebound-panel-lab',
    };
    (Object.keys(panels) as ActiveTab[]).forEach((k) => {
      const panel = this.el.querySelector<HTMLElement>(panels[k]);
      if (panel) {
        const active = k === tab;
        panel.classList.toggle('active', active);
        panel.hidden = !active;
      }
    });
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.drawAllPlots();
  }

  private applyPresetById(id: string): void {
    const presetMap: Record<ReboundPresetId, Partial<ReboundToolkitParams>> = {
      exoplanet_resonant: {
        preset: 'exoplanet_resonant',
        integrator: 'whfast',
        t_end: 40,
        dt: 0.01,
        softening: 0.0,
        perturber_inclination_deg: 2.5,
        perturber_eccentricity: 0.05,
        mass_ratio_scale: 1.0,
      },
      kozai_lidov_triple: {
        preset: 'kozai_lidov_triple',
        integrator: 'whfast',
        t_end: 250,
        dt: 0.025,
        softening: 0.0,
        perturber_inclination_deg: 72.0,
        perturber_eccentricity: 0.2,
        mass_ratio_scale: 1.0,
      },
      binary_smbh_disk: {
        preset: 'binary_smbh_disk',
        integrator: 'velocity_verlet',
        t_end: 180,
        dt: 0.05,
        softening: 0.01,
        perturber_inclination_deg: 8.0,
        perturber_eccentricity: 0.25,
        mass_ratio_scale: 1.0,
      },
      solar_system_giants: {
        preset: 'solar_system_giants',
        integrator: 'whfast',
        t_end: 200,
        dt: 0.05,
        softening: 0.0,
        perturber_inclination_deg: 1.77,
        perturber_eccentricity: 0.056,
        mass_ratio_scale: 1.0,
      },
    };
    const patch = presetMap[id as ReboundPresetId];
    if (!patch) return;
    this.params = { ...this.params, ...patch };
    this.syncControlsFromParams();
  }

  private syncControlsFromParams(): void {
    const setVal = (ctrl: string, val: string) => {
      const el = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-ctrl="${ctrl}"]`);
      if (el) el.value = val;
    };
    setVal('preset', this.params.preset);
    setVal('integrator', this.params.integrator);
    setVal('t_end', String(this.params.t_end));
    setVal('dt', String(this.params.dt));
    setVal('perturber_inclination_deg', String(this.params.perturber_inclination_deg));
    setVal('perturber_eccentricity', String(this.params.perturber_eccentricity));
    setVal('mass_ratio_scale', String(this.params.mass_ratio_scale));
    setVal('softening', String(this.params.softening));
    const megnoCheck = this.el.querySelector<HTMLInputElement>('[data-ctrl="enable_megno"]');
    if (megnoCheck) megnoCheck.checked = this.params.enable_megno;
    this.syncControlReadouts();
  }

  private syncControlReadouts(): void {
    const unitT = this.data?.time_unit ?? (this.params.preset === 'binary_smbh_disk' ? 'kyr' : 'yr');
    const unitL = this.data?.length_unit ?? (this.params.preset === 'binary_smbh_disk' ? 'pc' : 'AU');
    const setText = (slot: string, text: string) => {
      const el = this.el.querySelector(`[data-val="${slot}"]`);
      if (el) el.textContent = text;
    };
    const incDigits = Math.abs(this.params.perturber_inclination_deg * 10 - Math.round(this.params.perturber_inclination_deg * 10)) > 1e-6 ? 2 : 1;
    const eccDigits = Math.abs(this.params.perturber_eccentricity * 100 - Math.round(this.params.perturber_eccentricity * 100)) > 1e-6 ? 3 : 2;
    setText('t_end', `${this.params.t_end.toFixed(1)} ${unitT}`);
    setText('dt', `${this.params.dt.toFixed(3)} ${unitT}`);
    setText('perturber_inclination_deg', `${this.params.perturber_inclination_deg.toFixed(incDigits)}\u00b0`);
    setText('perturber_eccentricity', this.params.perturber_eccentricity.toFixed(eccDigits));
    setText('mass_ratio_scale', `${this.params.mass_ratio_scale.toFixed(2)}x`);
    setText('softening', `${this.params.softening.toFixed(3)} ${unitL}`);
  }

  private scheduleRun(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.runSimulation();
    }, 110);
  }

  private updateEngineBadge(
    bridge: ReboundExternalBridgeStatus | null,
    executionMode?: string,
  ): void {
    const activeMode = executionMode === 'upstream' ? 'upstream' : 'analytical_preview';
    const prov = formatEngineProvenance({
      toolkitName: 'REBOUND',
      packageLabel: 'rebound',
      envGroup: bridge?.env_group ?? 'dyn',
      activeMode,
      upstreamInstalled: Boolean(bridge?.available),
      upstreamVersion: bridge?.rebound_version ?? null,
    });
    this.engineBadgeEl.textContent = prov.badgeText;
    this.engineBadgeEl.classList.toggle('local', prov.isUpstream || prov.upstreamInstalled);
    this.engineBadgeEl.dataset.tooltip = prov.tooltip;
    this.installBtnEl.hidden = !prov.installVisible;
    this.installBtnEl.textContent = prov.installLabel;
  }

  private async fetchBridgeStatus(): Promise<void> {
    this.statusAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.statusAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/rebound/status`, {
        signal: ctrl.signal,
      });
      if (!resp.ok) return;
      const status = (await resp.json()) as ReboundExternalBridgeStatus;
      if (!this.openFlag) return;
      this.bridgeStatus = status;
      this.updateEngineBadge(status, this.data?.execution_mode);
    } catch {
      // Non-fatal; runSimulation will still update provenance
    }
  }

  private async installManagedEnv(): Promise<void> {
    this.installAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.installAbortCtrl = ctrl;
    this.installBtnEl.disabled = true;
    try {
      const res = await triggerToolkitEnvInstall({
        envGroup: this.bridgeStatus?.env_group ?? 'dyn',
        apiBase: API_BASE,
        signal: ctrl.signal,
        onProgress: (msg) => {
          this.statusEl.textContent = msg;
        },
      });
      if (res.cancelled || !this.openFlag) return;
      if (res.ok) {
        this.opts.onNotify?.('Managed env ready', "Installed HaloSight 'dyn' environment with REBOUND");
        await this.fetchBridgeStatus();
        void this.runSimulation();
      } else {
        this.showErrorBanner(res.error ?? "Failed to install managed 'dyn' environment");
      }
    } finally {
      this.installBtnEl.disabled = false;
    }
  }

  private showErrorBanner(message: string): void {
    this.errorEl.textContent = message;
    this.errorEl.classList.add('visible');
  }

  private clearErrorBanner(): void {
    this.errorEl.textContent = '';
    this.errorEl.classList.remove('visible');
  }

  private clearStaleResultsOnError(message: string): void {
    this.data = null;
    this.showErrorBanner(message);
    this.warningsEl.textContent = '';
    this.warningsEl.classList.remove('visible');
    this.clearColdSkeletons();
    const theme = getPlotTheme();
    for (const canvas of [this.orbitCanvas, this.elemCanvas, this.energyCanvas, this.megnoCanvas]) {
      const prep = prepCanvas(canvas);
      if (!prep) continue;
      const { ctx, w, h } = prep;
      ctx.fillStyle = theme.panelBg;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = theme.textMuted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.fillText('Simulation unavailable (see error banner above)', 14, 24);
    }
  }

  private async runSimulation(): Promise<void> {
    const seq = ++this.reqSeq;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.statusEl.textContent = 'Integrating...';
    if (!this.data) {
      this.renderColdSkeletons();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/rebound/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.params),
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try {
          const errJson = (await resp.json()) as { error?: string };
          if (typeof errJson?.error === 'string' && errJson.error.trim().length > 0) {
            detail = errJson.error.trim();
          }
        } catch {
          // Non-JSON error body
        }
        throw new Error(detail);
      }
      const json = (await resp.json()) as ReboundToolkitResponse;
      if (seq !== this.reqSeq || !this.openFlag) return;
      this.data = json;
      this.clearErrorBanner();
      this.updateDomFromResponse(json);
      this.drawAllPlots();
      const modeLabel = json.execution_mode === 'upstream' ? 'Upstream REBOUND' : 'Analytical Preview';
      this.statusEl.textContent = `${modeLabel}: ${json.diagnostics.total_steps} steps in ${json.elapsed_ms.toFixed(1)} ms`;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || seq !== this.reqSeq) return;
      const msg = (err as Error)?.message?.trim() || 'Integration failed';
      this.statusEl.textContent = 'Integration failed';
      this.clearStaleResultsOnError(msg);
    }
  }

  private updateDomFromResponse(resp: ReboundToolkitResponse): void {
    const bridge = resp.external_bridge ?? this.bridgeStatus;
    if (bridge) {
      this.bridgeStatus = bridge;
    }
    this.updateEngineBadge(bridge, resp.execution_mode);

    const d = resp.diagnostics;
    const reliable = isReliable(d);
    const warnings = reboundWarnings(resp);
    if (warnings.length > 0) {
      this.warningsEl.textContent = warnings.join(' ');
      this.warningsEl.classList.add('visible');
    } else {
      this.warningsEl.textContent = '';
      this.warningsEl.classList.remove('visible');
    }

    // Populate tracked secular body selector from integrated non-primary bodies
    const activeTracked = resp.tracked_body_index ?? (resp.bodies.length > 1 ? 1 : 0);
    const bodyOptions = resp.bodies
      .map((b, idx) => (idx > 0
        ? `<option value="${idx}"${idx === activeTracked ? ' selected' : ''}>${escapeHtml(b.name)}</option>`
        : ''))
      .join('');
    this.trackedSelectEl.innerHTML = bodyOptions || '<option value="">N/A</option>';

    if (this.customSourceName && this.params.custom_bodies) {
      this.uploadMetaEl.textContent = `Loaded ${this.params.custom_bodies.length} bodies from ${this.customSourceName}`;
    }

    this.syncControlReadouts();

    const lyapText = !reliable
      ? '--'
      : d.lyapunov_time !== null && Number.isFinite(d.lyapunov_time)
        ? `${formatSci(d.lyapunov_time, 2)} ${escapeHtml(resp.time_unit)}`
        : 'Regular';

    this.kpiEl.innerHTML = `
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">Max |dE / E0|</div>
        <div class="rebound-tk-kpi-value">${escapeHtml(formatSci(d.max_rel_energy_error, 2))}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">Max |dL / L0|</div>
        <div class="rebound-tk-kpi-value">${escapeHtml(formatSci(d.max_rel_angmom_error, 2))}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">MEGNO &lt;Y&gt;</div>
        <div class="rebound-tk-kpi-value">${reliable ? escapeHtml(formatFinite(d.megno_mean_final, 2)) : '--'}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">Dynamical Regime</div>
        <div class="rebound-tk-kpi-value">${reliable ? escapeHtml(d.chaos_regime) : 'Not reliable'}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">Lyapunov Timescale</div>
        <div class="rebound-tk-kpi-value">${lyapText}</div>
      </div>
      <div class="rebound-tk-kpi">
        <div class="rebound-tk-kpi-label">${escapeHtml(d.tracked_body_name)} e Range</div>
        <div class="rebound-tk-kpi-value">${reliable ? `${escapeHtml(formatFinite(d.kozai_e_min, 3))} to ${escapeHtml(formatFinite(d.kozai_e_max, 3))}` : '--'}</div>
      </div>
    `;

    this.elemTableBody.innerHTML = resp.bodies
      .map((b) => {
        const el = b.final_elements;
        const cell = (n: number, digits: number) => (reliable ? escapeHtml(formatFinite(n, digits)) : '--');
        return `<tr>
          <td><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(b.color)};margin-right:6px;"></span>${escapeHtml(b.name)}</td>
          <td>${escapeHtml(formatSci(b.mass, 2))}</td>
          <td>${el ? cell(el.a, 3) : 'Central'}</td>
          <td>${el ? cell(el.e, 4) : 'N/A'}</td>
          <td>${el ? cell(el.inc_deg, 2) : 'N/A'}</td>
          <td>${el ? cell(el.omega_deg, 1) : 'N/A'}</td>
          <td>${el ? cell(el.big_omega_deg, 1) : 'N/A'}</td>
          <td>${el ? cell(el.kozai_integral, 3) : 'N/A'}</td>
        </tr>`;
      })
      .join('');

    this.pyPre.textContent = resp.run_rebound_py;
    this.bibPre.textContent = resp.bibtex;
  }

  private attachResizeObserver(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => {
      if (this.activeTab !== 'lab') this.drawAllPlots();
    });
    this.resizeObserver.observe(this.el);
  }

  private drawAllPlots(): void {
    if (!this.data || this.activeTab === 'lab') return;
    if (this.activeTab === 'orbits') {
      this.drawOrbitPlot(this.data);
      this.drawElementsPlot(this.data);
    } else if (this.activeTab === 'conservation') {
      this.drawEnergyPlot(this.data);
      this.drawMegnoPlot(this.data);
    }
  }

  private drawOrbitPlot(resp: ReboundToolkitResponse): void {
    const prep = prepCanvas(this.orbitCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    let maxR = 1.0;
    for (const b of resp.bodies) {
      for (let i = 0; i < b.x.length; i++) {
        const rx = Math.abs(b.x[i]);
        const ry = Math.abs(b.y[i]);
        if (Number.isFinite(rx) && rx > maxR) maxR = rx;
        if (Number.isFinite(ry) && ry > maxR) maxR = ry;
      }
    }
    maxR *= 1.15;

    const cx = w * 0.5;
    const cy = h * 0.52;
    const scale = Math.min(w - 64, h - 68) / (2 * maxR);

    // Coordinate crosshairs
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(24, cy);
    ctx.lineTo(w - 24, cy);
    ctx.moveTo(cx, 32);
    ctx.lineTo(cx, h - 24);
    ctx.stroke();

    // Draw orbital trails and final body positions
    for (const b of resp.bodies) {
      if (b.x.length < 2) continue;
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < b.x.length; i++) {
        const px = cx + b.x[i] * scale;
        const py = cy - b.y[i] * scale;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      const last = b.x.length - 1;
      const fx = cx + b.x[last] * scale;
      const fy = cy - b.y[last] * scale;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(fx, fy, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText(`Orbital Plane (x-y, ${resp.length_unit})`, 14, 20);
    ctx.fillStyle = theme.textMuted;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`Span \u00b1${maxR.toFixed(1)} ${resp.length_unit}`, w - 135, 20);
  }

  private drawElementsPlot(resp: ReboundToolkitResponse): void {
    const prep = prepCanvas(this.elemCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const trackedIdx =
      resp.tracked_body_index !== undefined &&
      resp.tracked_body_index >= 1 &&
      resp.tracked_body_index < resp.bodies.length
        ? resp.tracked_body_index
        : 1;
    const tracked = resp.bodies.length > trackedIdx ? resp.bodies[trackedIdx] : null;
    if (!tracked || tracked.e_series.length < 2) return;

    const padL = 52;
    const padR = 50;
    const padT = 34;
    const padB = 34;
    const pw = Math.max(20, w - padL - padR);
    const ph = Math.max(20, h - padT - padB);

    const tMax = Math.max(resp.t_end, 1e-6);
    const eMax = Math.max(0.1, ...tracked.e_series) * 1.1;
    const iMax = Math.max(10, ...tracked.inc_deg_series) * 1.1;

    ctx.strokeStyle = theme.border;
    ctx.strokeRect(padL, padT, pw, ph);

    // Eccentricity curve (left axis)
    ctx.strokeStyle = theme.energy;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < tracked.e_series.length; i++) {
      const x = padL + (resp.times[i] / tMax) * pw;
      const y = padT + ph - (tracked.e_series[i] / eMax) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Inclination curve (right axis)
    ctx.strokeStyle = theme.megnoRef;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < tracked.inc_deg_series.length; i++) {
      const x = padL + (resp.times[i] / tMax) * pw;
      const y = padT + ph - (tracked.inc_deg_series[i] / iMax) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = theme.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText(`Secular Elements: ${tracked.name}`, padL, 20);
    ctx.fillStyle = theme.energy;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`e (max ${eMax.toFixed(2)})`, padL, h - 10);
    ctx.fillStyle = theme.megnoRef;
    ctx.fillText(`i deg (max ${iMax.toFixed(1)})`, padL + 130, h - 10);
    ctx.fillStyle = theme.textMuted;
    ctx.fillText(`Time (${resp.time_unit})`, w - padR - 72, h - 10);
  }

  private drawEnergyPlot(resp: ReboundToolkitResponse): void {
    const prep = prepCanvas(this.energyCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 20;
    const padT = 34;
    const padB = 34;
    const pw = Math.max(20, w - padL - padR);
    const ph = Math.max(20, h - padT - padB);

    const logE = resp.rel_energy_error.map((v) => Math.log10(Math.max(Math.abs(v), 1e-16)));
    const logL = resp.rel_angmom_error.map((v) => Math.log10(Math.max(Math.abs(v), 1e-16)));
    const yMin = -16;
    const yMax = -1;
    const tMax = Math.max(resp.t_end, 1e-6);

    ctx.strokeStyle = theme.border;
    ctx.strokeRect(padL, padT, pw, ph);

    const drawSeries = (arr: number[], color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const x = padL + (resp.times[i] / tMax) * pw;
        const clamped = Math.max(yMin, Math.min(yMax, arr[i]));
        const y = padT + ph - ((clamped - yMin) / (yMax - yMin)) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    drawSeries(logE, theme.energy);
    drawSeries(logL, theme.angmom);

    ctx.fillStyle = theme.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Symplectic Conservation (log\u2081\u2080 |\u0394E/E\u2080|, |\u0394L/L\u2080|)', padL, 20);
    ctx.fillStyle = theme.energy;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText('Energy |\u0394E/E\u2080|', padL, h - 10);
    ctx.fillStyle = theme.angmom;
    ctx.fillText('AngMom |\u0394L/L\u2080|', padL + 115, h - 10);
    ctx.fillStyle = theme.textMuted;
    ctx.fillText('-1', 28, padT + 10);
    ctx.fillText('-16', 22, padT + ph);
  }

  private drawMegnoPlot(resp: ReboundToolkitResponse): void {
    const prep = prepCanvas(this.megnoCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 52;
    const padR = 20;
    const padT = 34;
    const padB = 34;
    const pw = Math.max(20, w - padL - padR);
    const ph = Math.max(20, h - padT - padB);

    const vals = resp.megno_mean_series;
    const yMin = Math.min(0, ...vals);
    const yMax = Math.max(4, ...vals) * 1.1;
    const tMax = Math.max(resp.t_end, 1e-6);

    ctx.strokeStyle = theme.border;
    ctx.strokeRect(padL, padT, pw, ph);

    // Reference line <Y> = 2 (quasi-periodic regular threshold)
    const y2 = padT + ph - ((2.0 - yMin) / (yMax - yMin)) * ph;
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = theme.megnoRef;
    ctx.beginPath();
    ctx.moveTo(padL, y2);
    ctx.lineTo(padL + pw, y2);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = theme.megno;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < vals.length; i++) {
      const x = padL + (resp.times[i] / tMax) * pw;
      const y = padT + ph - ((vals[i] - yMin) / (yMax - yMin)) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = theme.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('MEGNO Chaos Indicator <Y(t)>', padL, 20);
    ctx.fillStyle = theme.megnoRef;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText('Regular limit <Y> = 2', padL, h - 10);
    ctx.fillStyle = theme.textMuted;
    ctx.fillText(`Time (${resp.time_unit})`, w - padR - 72, h - 10);
  }

  destroy(): void {
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close({ silent: true });
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.statusAbortCtrl?.abort();
    this.statusAbortCtrl = null;
    this.installAbortCtrl?.abort();
    this.installAbortCtrl = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown);
    }
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
