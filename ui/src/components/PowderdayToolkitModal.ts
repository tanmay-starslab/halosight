import { API_BASE } from '../api/client';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import { triggerBlobDownload } from '../lib/exportUtils';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText } from '../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../utils/typography';
import {
  augmentScriptWithUpload,
  uploadAndInspectToolkitFile,
  type ToolkitUploadInspectResult,
} from '../lib/toolkitRealDataBridge';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitJson,
  extractNumericPairs,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';

export type PowderdaySnapshotSuite = 'fire2' | 'illustris_tng' | 'gizmo_simba' | 'custom';
export type PowderdayDustLaw = 'draine_mw' | 'calzetti' | 'smc';
export type PowderdayTabId = 'sed' | 'images' | 'dust' | 'firefly' | 'lab';

export interface PowderdayToolkitRequest {
  preset_id: string;
  snapshot_suite: PowderdaySnapshotSuite;
  log10_mstar_msun: number;
  sfr_msun_yr: number;
  metallicity_z_solar: number;
  dust_to_metals_ratio: number;
  gas_fraction: number;
  r_eff_kpc: number;
  inclination_deg: number;
  redshift: number;
  dust_law: PowderdayDustLaw;
  include_nebular: boolean;
  include_pah: boolean;
  firefly_snr: number;
  n_sed_bins: number;
  image_size: number;
  seed: number;
}

export interface PowderdaySedPoint {
  wavelength_um: number;
  lambda_l_intrinsic_lsun: number;
  lambda_l_attenuated_lsun: number;
  lambda_l_dust_lsun: number;
  lambda_l_total_lsun: number;
  optical_depth_tau: number;
}

export interface DustRadialPoint {
  r_kpc: number;
  r_over_reff: number;
  t_dust_k: number;
  u_rad_field: number;
  sigma_dust_msun_pc2: number;
  tau_v_local: number;
}

export interface MockBandImage {
  band_id: string;
  label: string;
  wavelength_um: number;
  instrument: string;
  size: number;
  fov_kpc: number;
  ab_mag: number;
  flux_mjy: number;
  peak_sb_mjy_sr: number;
  half_light_r_kpc: number;
  pixels_norm: number[];
}

export interface FireflySspWeight {
  label: string;
  age_gyr: number;
  zh_dex: number;
  light_weight: number;
  mass_weight: number;
}

export interface FireflySpectrumPoint {
  wavelength_aa: number;
  flux_obs: number;
  flux_model: number;
  flux_err: number;
  residual_sigma: number;
}

export interface FireflyInversionResult {
  light_weighted_age_gyr: number;
  mass_weighted_age_gyr: number;
  true_light_age_gyr: number;
  true_mass_age_gyr: number;
  light_weighted_zh_dex: number;
  mass_weighted_zh_dex: number;
  true_zh_dex: number;
  ebv_mag: number;
  true_ebv_mag: number;
  m_star_over_l_v: number;
  reduced_chi2: number;
  snr_per_pixel: number;
  ssp_weights: FireflySspWeight[];
  spectrum: FireflySpectrumPoint[];
}

export interface PowderdaySummary {
  log10_mstar_msun: number;
  log10_mgas_msun: number;
  log10_mdust_msun: number;
  log10_l_bol_lsun: number;
  log10_l_ir_lsun: number;
  log10_l_fuv_lsun: number;
  irx_log10_lir_lfuv: number;
  a_v_mag: number;
  t_dust_mass_weighted_k: number;
  t_dust_lum_weighted_k: number;
  energy_balance_ratio: number;
  uv_beta_slope: number;
  f_pah_percent: number;
}

export interface PowderdayBridgeStatus {
  engine: string;
  native_available: boolean;
  powderday_available: boolean;
  firefly_available: boolean;
  fsps_available: boolean;
  hyperion_available?: boolean;
  powderday_version: string | null;
  firefly_version: string | null;
  bridge_mode: string;
  install_command: string;
  status_message: string;
}

/** Validation bounds matching crates/cgs-core/src/powderday_toolkit.rs `validate_request`. */
export const POWDERDAY_PARAM_BOUNDS = {
  log10_mstar_msun: [7.0, 12.5] as const,
  sfr_msun_yr: [0.01, 2000.0] as const,
  metallicity_z_solar: [0.01, 3.0] as const,
  dust_to_metals_ratio: [0.05, 0.7] as const,
  gas_fraction: [0.02, 0.9] as const,
  r_eff_kpc: [0.2, 25.0] as const,
  inclination_deg: [0.0, 90.0] as const,
  redshift: [0.0, 10.0] as const,
  firefly_snr: [5.0, 200.0] as const,
  n_sed_bins: [64, 256] as const,
  image_size: [16, 48] as const,
};

function clampFinite(val: number, lo: number, hi: number): number | null {
  if (!Number.isFinite(val)) return null;
  return Math.min(hi, Math.max(lo, val));
}

/** Flat Planck18 LCDM luminosity distance in Mpc (matches powderday_toolkit.rs). */
export function powderdayLuminosityDistanceMpc(z: number): number {
  const zEff = Math.max(z, 0.002);
  const n = 64;
  const dz = zEff / n;
  let chi = 0;
  for (let i = 0; i <= n; i += 1) {
    const zi = i * dz;
    const ez = Math.sqrt(0.315 * Math.pow(1 + zi, 3) + 0.685);
    const w = i === 0 || i === n ? 0.5 : 1.0;
    chi += w / ez;
  }
  const cOverH0Mpc = 299792.458 / 67.4;
  return (1 + zEff) * cOverH0Mpc * chi * dz;
}

/**
 * Convert uploaded SED (wavelength, y) pairs to rest-frame (lambda_um, lambda * L_lambda / L_sun).
 * Handles `flux_mjy`, `flux_ujy`, `flux_jy`, and raw `flux` (mJy) columns using Planck18 d_L(z),
 * and converts Angstrom wavelength columns to microns.
 */
export function convertUploadedSedToLambdaLLsun(
  xs: readonly number[],
  ys: readonly number[],
  xCol: string,
  yCol: string,
  redshift: number,
): { xs: number[]; ys: number[]; convertedFromFlux: boolean } {
  const xLower = xCol.toLowerCase();
  const yLower = yCol.toLowerCase();
  const isAngstrom = xLower.includes('_aa') || xLower.includes('angstrom');
  const isLuminosity = yLower.includes('lsun') || yLower.includes('lambda_l') || yLower.includes('l_lambda');
  const isUjy = yLower.includes('ujy');
  const isMjy = yLower.includes('mjy');
  const isJy = !isUjy && !isMjy && (yLower.includes('_jy') || yLower === 'jy');
  const isGenericFlux = !isLuminosity && !isUjy && !isMjy && !isJy && yLower.includes('flux');
  const convertedFromFlux = !isLuminosity && (isUjy || isMjy || isJy || isGenericFlux);

  const z = Math.max(0, Number.isFinite(redshift) ? redshift : 0);
  const dlCm = powderdayLuminosityDistanceMpc(z) * 3.085677581e24;
  const fourPiDl2 = 4 * Math.PI * dlCm * dlCm;
  const cUmS = 2.99792458e14;
  const lSunErgS = 3.828e33;

  // Scale factor from input flux density unit to erg s^-1 cm^-2 Hz^-1
  const cgsPerUnit = isUjy ? 1e-29 : isJy ? 1e-23 : 1e-26; // mJy default for flux_mjy / flux

  const outX: number[] = [];
  const outY: number[] = [];
  for (let i = 0; i < xs.length; i += 1) {
    const rawX = xs[i];
    const rawY = ys[i];
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || rawX <= 0 || rawY <= 0) continue;
    const lamUm = isAngstrom ? rawX / 1e4 : rawX;
    if (convertedFromFlux) {
      const lamRestUm = lamUm / (1 + z);
      const nuRestHz = cUmS / Math.max(lamRestUm, 1e-4);
      const fNuCgs = rawY * cgsPerUnit;
      const lNuErgSHz = (fNuCgs * fourPiDl2) / (1 + z);
      const lamLLsun = (lNuErgSHz * nuRestHz) / lSunErgS;
      if (Number.isFinite(lamLLsun) && lamLLsun > 0) {
        outX.push(lamRestUm);
        outY.push(lamLLsun);
      }
    } else {
      outX.push(lamUm);
      outY.push(rawY);
    }
  }
  return { xs: outX, ys: outY, convertedFromFlux };
}

/**
 * Inject uploaded snapshot filename and server inspection provenance into the exported
 * `run_powderday_firefly.py` script.
 */
export function buildPowderdayExportScript(
  baseScript: string,
  uploadedDataset: UploadedToolkitDataset | null,
  inspectResult: ToolkitUploadInspectResult | null,
): string {
  if (!uploadedDataset && !inspectResult) return baseScript;
  const filename = inspectResult?.filename ?? uploadedDataset?.filename ?? 'snapshot_000.hdf5';
  const safePath = JSON.stringify(filename);
  let script = baseScript.replace(
    'snapshot_path="snapshot_000.hdf5"',
    `snapshot_path=${safePath}`,
  );
  if (inspectResult) {
    script = augmentScriptWithUpload(script, inspectResult, 'python');
  } else if (uploadedDataset) {
    const header = [
      '# --- HaloSight Uploaded Dataset Provenance ---',
      `# Uploaded file: ${uploadedDataset.filename} (${uploadedDataset.format}, ${uploadedDataset.rowCount} rows)`,
      `UPLOADED_DATASET_PATH = ${safePath}`,
      '',
    ].join('\n');
    script = `${header}\n${script}`;
  }
  return script;
}

export interface PowderdayToolkitResult {
  preset_id: string;
  snapshot_suite: string;
  snapshot_suite_label: string;
  dust_law: string;
  dust_law_label: string;
  redshift: number;
  inclination_deg: number;
  summary: PowderdaySummary;
  sed: PowderdaySedPoint[];
  dust_radial_profile: DustRadialPoint[];
  mock_images: MockBandImage[];
  firefly: FireflyInversionResult;
  bridge: PowderdayBridgeStatus;
  run_powderday_firefly_py: string;
  bibtex: string;
}

export const POWDERDAY_DEFAULT_REQUEST: PowderdayToolkitRequest = {
  preset_id: 'fire2_m12i_z0',
  snapshot_suite: 'fire2',
  log10_mstar_msun: 10.6,
  sfr_msun_yr: 6.5,
  metallicity_z_solar: 0.95,
  dust_to_metals_ratio: 0.4,
  gas_fraction: 0.22,
  r_eff_kpc: 4.2,
  inclination_deg: 45.0,
  redshift: 0.05,
  dust_law: 'draine_mw',
  include_nebular: true,
  include_pah: true,
  firefly_snr: 40.0,
  n_sed_bins: 128,
  image_size: 32,
  seed: 42,
};

export const POWDERDAY_PRESET_MAP: Record<string, { label: string; request: PowderdayToolkitRequest }> = {
  fire2_m12i_z0: {
    label: 'FIRE-2 m12i Milky Way Analog (z = 0.05)',
    request: { ...POWDERDAY_DEFAULT_REQUEST },
  },
  tng50_starburst_z2: {
    label: 'IllustrisTNG50 Dusty Starburst (z = 2.0)',
    request: {
      preset_id: 'tng50_starburst_z2',
      snapshot_suite: 'illustris_tng',
      log10_mstar_msun: 10.8,
      sfr_msun_yr: 145.0,
      metallicity_z_solar: 0.7,
      dust_to_metals_ratio: 0.45,
      gas_fraction: 0.52,
      r_eff_kpc: 2.1,
      inclination_deg: 55.0,
      redshift: 2.0,
      dust_law: 'calzetti',
      include_nebular: true,
      include_pah: true,
      firefly_snr: 25.0,
      n_sed_bins: 128,
      image_size: 32,
      seed: 108,
    },
  },
  simba_smg_z3: {
    label: 'GIZMO-SIMBA Submillimeter Galaxy (z = 3.0)',
    request: {
      preset_id: 'simba_smg_z3',
      snapshot_suite: 'gizmo_simba',
      log10_mstar_msun: 11.2,
      sfr_msun_yr: 420.0,
      metallicity_z_solar: 1.15,
      dust_to_metals_ratio: 0.55,
      gas_fraction: 0.58,
      r_eff_kpc: 2.6,
      inclination_deg: 68.0,
      redshift: 3.0,
      dust_law: 'calzetti',
      include_nebular: true,
      include_pah: true,
      firefly_snr: 18.0,
      n_sed_bins: 128,
      image_size: 32,
      seed: 303,
    },
  },
  fire2_dwarf_z6: {
    label: 'FIRE-2 High-z Metal-Poor Dwarf (z = 6.2)',
    request: {
      preset_id: 'fire2_dwarf_z6',
      snapshot_suite: 'fire2',
      log10_mstar_msun: 8.8,
      sfr_msun_yr: 4.8,
      metallicity_z_solar: 0.12,
      dust_to_metals_ratio: 0.22,
      gas_fraction: 0.72,
      r_eff_kpc: 0.9,
      inclination_deg: 30.0,
      redshift: 6.2,
      dust_law: 'smc',
      include_nebular: true,
      include_pah: false,
      firefly_snr: 30.0,
      n_sed_bins: 128,
      image_size: 32,
      seed: 620,
    },
  },
};

export function buildPowderdaySedCsv(result: PowderdayToolkitResult): string {
  const header =
    'wavelength_um,lambda_L_intrinsic_Lsun,lambda_L_attenuated_Lsun,lambda_L_dust_Lsun,lambda_L_total_Lsun,optical_depth_tau';
  const rows = result.sed.map((pt) =>
    [
      pt.wavelength_um.toFixed(5),
      pt.lambda_l_intrinsic_lsun.toExponential(5),
      pt.lambda_l_attenuated_lsun.toExponential(5),
      pt.lambda_l_dust_lsun.toExponential(5),
      pt.lambda_l_total_lsun.toExponential(5),
      pt.optical_depth_tau.toFixed(5),
    ].join(','),
  );
  return [header, ...rows].join('\n');
}

export interface PowderdayToolkitModalOptions {
  onPopOut?: () => void;
  onNotify?: (message: string, sub?: string) => void;
}

const STYLE_ID = 'powderday-toolkit-modal-styles';

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.pd-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  background: rgba(5, 9, 18, 0.74);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  font-family: var(--font-sans);
}
.pd-modal-backdrop[hidden] { display: none; }
.pd-modal-card {
  width: min(1240px, 96vw);
  max-height: 92vh;
  background: #0c1220;
  color: #e6eefc;
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-radius: 14px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
}
.pd-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.18);
  background: linear-gradient(180deg, rgba(30, 41, 59, 0.55), rgba(15, 23, 42, 0.35));
}
.pd-title-wrap {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.pd-title-wrap h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.pd-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: #a9bbd4;
}
.pd-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pd-badge {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid rgba(251, 146, 60, 0.42);
  background: rgba(251, 146, 60, 0.14);
  color: #fed7aa;
}
.pd-btn {
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 600;
  min-height: 24px;
  min-width: 24px;
  padding: 6px 11px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(30, 41, 59, 0.72);
  color: #f1f5f9;
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease;
}
.pd-btn:hover {
  background: rgba(51, 65, 85, 0.9);
  border-color: rgba(251, 146, 60, 0.55);
}
.pd-btn-primary {
  background: #0369a1;
  border-color: #0284c7;
  color: #ffffff;
}
.pd-btn-primary:hover {
  background: #075985;
}
.pd-btn:focus-visible,
.pd-tab:focus-visible,
.pd-select:focus-visible,
.pd-range:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.pd-body {
  display: grid;
  grid-template-columns: 310px 1fr;
  min-height: 0;
  flex: 1;
  overflow: hidden;
}
.pd-body.pd-body-lab {
  grid-template-columns: 1fr;
}
.pd-body.pd-body-lab .pd-sidebar,
.pd-body.pd-body-lab .pd-kpi-grid,
.pd-body.pd-body-lab .pd-error-banner,
.pd-body.pd-body-lab .pd-footer {
  display: none;
}
.pd-modal-card.pd-mode-lab [data-pd-bridge],
.pd-modal-card.pd-mode-lab [data-pd-install],
.pd-modal-card.pd-mode-lab [data-pd-run-upstream] {
  display: none !important;
}
.pd-sidebar {
  padding: 14px 16px;
  border-right: 1px solid rgba(148, 163, 184, 0.18);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 11px;
  background: rgba(15, 23, 42, 0.45);
}
.pd-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pd-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: #cbd5e1;
}
.pd-field-val {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: #fdba74;
}
.pd-select, .pd-range {
  width: 100%;
}
.pd-select {
  font-family: var(--font-sans);
  font-size: 12px;
  min-height: 24px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: #111b2e;
  color: #f1f5f9;
}
.pd-check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #cbd5e1;
  cursor: pointer;
}
.pd-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow-y: auto;
  padding: 14px 18px;
  gap: 12px;
}
.pd-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
  gap: 8px;
}
.pd-kpi {
  background: rgba(15, 23, 42, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.18);
  border-radius: 10px;
  padding: 8px 10px;
}
.pd-kpi-label {
  font-size: 11px;
  color: #9fb3cc;
}
.pd-kpi-value {
  margin-top: 3px;
  font-family: var(--font-mono);
  font-size: 14px;
  font-weight: 700;
  color: #f8fafc;
}
.pd-tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.pd-tab {
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 600;
  min-height: 24px;
  min-width: 24px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(30, 41, 59, 0.5);
  color: #cbd5e1;
  cursor: pointer;
}
.pd-tab.is-active,
.pd-tab.active {
  background: rgba(234, 88, 12, 0.22);
  border-color: #fb923c;
  color: #fff7ed;
}
.pd-canvas-wrap {
  position: relative;
  width: 100%;
  min-height: 360px;
  flex: 1;
  border-radius: 12px;
  border: 1px solid rgba(148, 163, 184, 0.2);
  background: #070d18;
  overflow: hidden;
}
.pd-canvas-wrap[hidden],
.pd-lab-pane[hidden] {
  display: none;
}
.pd-lab-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: auto;
}
.pd-canvas {
  display: block;
  width: 100%;
  height: 380px;
}
.pd-skeleton-layer {
  position: absolute;
  inset: 0;
  z-index: 2;
  padding: 16px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  background: #070d18;
}
.pd-skeleton-layer[hidden] {
  display: none;
}
.pd-error-banner {
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.4;
  background: rgba(239, 68, 68, 0.16);
  border: 1px solid rgba(239, 68, 68, 0.45);
  color: #fca5a5;
}
.pd-error-banner[hidden] {
  display: none;
}
.pd-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 4px;
}
.pd-status-text {
  font-size: 12px;
  color: #9fb3cc;
}
.pd-export-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
[data-theme="light"] .pd-modal-card {
  background: #ffffff;
  color: #0f172a;
  border-color: #cbd5e1;
}
[data-theme="light"] .pd-header {
  background: linear-gradient(180deg, #f8fafc, #f1f5f9);
  border-bottom-color: #cbd5e1;
}
[data-theme="light"] .pd-title-wrap h2 {
  color: #0f172a;
}
[data-theme="light"] .pd-subtitle,
[data-theme="light"] .pd-kpi-label,
[data-theme="light"] .pd-status-text {
  color: #334155;
}
[data-theme="light"] .pd-sidebar {
  background: #f8fafc;
  border-right-color: #cbd5e1;
}
[data-theme="light"] .pd-field-row,
[data-theme="light"] .pd-check-row {
  color: #1e293b;
}
[data-theme="light"] .pd-field-val {
  color: #9a3412;
}
[data-theme="light"] .pd-select {
  background: #ffffff;
  color: #0f172a;
  border-color: #94a3b8;
}
[data-theme="light"] .pd-badge {
  background: #ffedd5;
  border-color: #c2410c;
  color: #7c2d12;
}
[data-theme="light"] .pd-btn {
  background: #f1f5f9;
  color: #0f172a;
  border-color: #94a3b8;
}
[data-theme="light"] .pd-btn:hover {
  background: #e2e8f0;
}
[data-theme="light"] .pd-btn-primary {
  background: #0369a1;
  color: #ffffff;
  border-color: #075985;
}
[data-theme="light"] .pd-btn-primary:hover {
  background: #075985;
}
[data-theme="light"] .pd-kpi {
  background: #f8fafc;
  border-color: #cbd5e1;
}
[data-theme="light"] .pd-kpi-value {
  color: #0f172a;
}
[data-theme="light"] .pd-tab {
  background: #f1f5f9;
  color: #1e293b;
  border-color: #cbd5e1;
}
[data-theme="light"] .pd-tab.is-active,
[data-theme="light"] .pd-tab.active {
  background: #ffedd5;
  border-color: #c2410c;
  color: #7c2d12;
}
[data-theme="light"] .pd-canvas-wrap {
  background: #ffffff;
  border-color: #cbd5e1;
}
[data-theme="light"] .pd-skeleton-layer {
  background: #ffffff;
}
[data-theme="light"] .pd-error-banner {
  background: #fee2e2;
  border-color: #f87171;
  color: #991b1b;
}
@media (max-width: 880px) {
  .pd-body { grid-template-columns: 1fr; }
  .pd-sidebar { border-right: none; border-bottom: 1px solid rgba(148, 163, 184, 0.2); max-height: 280px; }
}
@media (prefers-reduced-motion: reduce) {
  .pd-btn, .pd-tab { transition: none; animation: none; }
}
`;
  document.head.appendChild(style);
}

export class PowderdayToolkitModal {
  public readonly el: HTMLDivElement;
  private readonly backdrop: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly canvasSkeletonEl: HTMLDivElement;
  private readonly errorBannerEl: HTMLDivElement;
  private readonly kpiContainer: HTMLDivElement;
  private readonly statusText: HTMLDivElement;
  private readonly bridgeBadge: HTMLSpanElement;
  private readonly options: PowderdayToolkitModalOptions;

  private req: PowderdayToolkitRequest = { ...POWDERDAY_DEFAULT_REQUEST };
  private result: PowderdayToolkitResult | null = null;
  private bridgeStatus: PowderdayBridgeStatus | null = null;
  private rtUpstreamAvailable = false;
  private rtUpstreamVersion: string | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedInspectResult: ToolkitUploadInspectResult | null = null;
  private preUploadReq: PowderdayToolkitRequest | null = null;
  private uploadedSedOverlay: { xs: number[]; ys: number[] } | null = null;
  private installBusy = false;
  private activeTab: PowderdayTabId = 'sed';
  private labView: LabView | null = null;
  private isOpen = false;
  private runTimer: number | null = null;
  private runAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;
  private runRequestSeq = 0;
  private resizeObserver: ResizeObserver | null = null;
  private readonly focusTrap: ModalFocusTrap;
  private unbindTablist: (() => void) | null = null;

  constructor(options: PowderdayToolkitModalOptions = {}) {
    ensureStyles();
    this.options = options;

    this.backdrop = document.createElement('div');
    this.el = this.backdrop;
    this.backdrop.className = 'pd-modal-backdrop';
    this.backdrop.hidden = true;
    this.backdrop.setAttribute('aria-hidden', 'true');
    this.backdrop.setAttribute('role', 'dialog');
    this.backdrop.setAttribute('aria-modal', 'true');
    this.backdrop.setAttribute('aria-label', 'Powderday and Firefly Dust Radiative Transfer');

    const iconMarkup = getToolkitGlassIcon('powderday', 30);

    this.backdrop.innerHTML = `
      <div class="pd-modal-card">
        <div class="pd-header">
          <div class="pd-title-wrap">
            <span class="pd-icon">${iconMarkup}</span>
            <div>
              <h2>Powderday / Firefly Dust-RT &amp; Spectral Inversion</h2>
              <p class="pd-subtitle">Hydro-Snapshot FSPS SEDs, 3D Dust Radiative Equilibrium, Multi-Band Mock Images, Firefly Full-Spectrum Inversion</p>
            </div>
          </div>
          <div class="pd-header-actions">
            <span class="pd-badge" data-pd-bridge data-tooltip="Engine provenance status">Analytical Preview</span>
            <button type="button" class="pd-btn" data-cursor="pointer" data-pd-install style="display:none;" data-tooltip="Install powderday radiative-transfer backend package">Install powderday</button>
            <button type="button" class="pd-btn" data-cursor="pointer" data-pd-run-upstream style="display:none;" data-tooltip="Execute with real upstream powderday radiative transfer">Run Upstream</button>
            <button type="button" class="pd-btn" data-cursor="pointer" data-pd-popout data-tooltip="Open Powderday/Firefly in a standalone workspace window">Pop Out</button>
            <button type="button" class="pd-btn" data-cursor="pointer" data-pd-close data-tooltip="Close Powderday/Firefly">Close</button>
          </div>
        </div>
        <div class="pd-body">
          <aside class="pd-sidebar">
            <div class="pd-field">
              <div class="pd-field-row"><label for="pd-preset-select">Hydro-Snapshot Preset</label></div>
              <select id="pd-preset-select" class="pd-select" data-cursor="pointer" data-pd-preset>
                ${Object.entries(POWDERDAY_PRESET_MAP)
                  .map(([id, p]) => `<option value="${id}">${p.label}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="pd-field">
              <div class="pd-field-row"><label for="pd-suite-select">Simulation Suite</label></div>
              <select id="pd-suite-select" class="pd-select" data-cursor="pointer" data-pd-suite>
                <option value="fire2">FIRE-2 (GIZMO)</option>
                <option value="illustris_tng">IllustrisTNG (AREPO)</option>
                <option value="gizmo_simba">GIZMO-SIMBA</option>
                <option value="custom">Custom Hydro Snapshot</option>
              </select>
            </div>
            <div class="pd-field">
              <div class="pd-field-row"><label for="pd-dust-law-select">Dust Attenuation Law</label></div>
              <select id="pd-dust-law-select" class="pd-select" data-cursor="pointer" data-pd-dust-law>
                <option value="draine_mw">Draine MW (Rv = 3.1)</option>
                <option value="calzetti">Calzetti+2000 (Rv = 4.05)</option>
                <option value="smc">SMC Bar (Rv = 2.74)</option>
              </select>
            </div>
            ${this.sliderHtml('log10_mstar_msun', 'Stellar Mass log<sub>10</sub>(M<sub>&#9737;</sub>)', 7.0, 12.5, 0.1, this.req.log10_mstar_msun, '10.60')}
            ${this.sliderHtml('sfr_msun_yr', 'Star Formation Rate (M<sub>&#9737;</sub> / yr)', 0.01, 2000, 0.5, this.req.sfr_msun_yr, '6.50')}
            ${this.sliderHtml('metallicity_z_solar', 'Metallicity (Z / Z<sub>&#9737;</sub>)', 0.01, 3.0, 0.05, this.req.metallicity_z_solar, '0.95')}
            ${this.sliderHtml('dust_to_metals_ratio', 'Dust-to-Metals Ratio (DTM)', 0.05, 0.70, 0.01, this.req.dust_to_metals_ratio, '0.40')}
            ${this.sliderHtml('gas_fraction', 'Cold Gas Fraction f<sub>gas</sub>', 0.02, 0.90, 0.01, this.req.gas_fraction, '0.22')}
            ${this.sliderHtml('r_eff_kpc', 'Effective Radius R<sub>eff</sub> (kpc)', 0.2, 25.0, 0.1, this.req.r_eff_kpc, '4.20')}
            ${this.sliderHtml('inclination_deg', 'Inclination (deg)', 0, 90, 1, this.req.inclination_deg, '45')}
            ${this.sliderHtml('redshift', 'Redshift z', 0.0, 10.0, 0.05, this.req.redshift, '0.05')}
            ${this.sliderHtml('firefly_snr', 'Firefly Optical S/N per pixel', 5, 200, 1, this.req.firefly_snr, '40')}
            ${this.sliderHtml('n_sed_bins', 'SED Wavelength Bins', 64, 256, 16, this.req.n_sed_bins, String(this.req.n_sed_bins))}
            ${this.sliderHtml('image_size', 'Mock Image Grid (px)', 16, 48, 4, this.req.image_size, String(this.req.image_size))}
            <div class="pd-field">
              <div class="pd-field-row"><label for="pd-seed-input">PRNG Seed</label></div>
              <input id="pd-seed-input" class="pd-select" type="number" min="1" max="999999999" step="1" data-pd-seed value="${this.req.seed}" />
            </div>
            <label class="pd-check-row" data-cursor="pointer">
              <input type="checkbox" data-cursor="pointer" data-pd-nebular checked />
              <span>Include FSPS/CLOUDY Nebular Lines</span>
            </label>
            <label class="pd-check-row" data-cursor="pointer">
              <input type="checkbox" data-cursor="pointer" data-pd-pah checked />
              <span>Include Draine &amp; Li PAH Bands</span>
            </label>
            <button type="button" class="pd-btn pd-btn-primary" data-cursor="pointer" data-pd-run data-tooltip="Re-run 3D dust radiative transfer and Firefly inversion">Run Powderday / Firefly</button>
            <div class="pd-field">
              <div class="pd-field-row"><label for="pd-upload-input">User SED / Snapshot (CSV / FITS / JSON / HDF5)</label></div>
              <input id="pd-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-pd-file style="display:none;" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="pd-btn" data-cursor="pointer" data-pd-upload style="flex:1;" data-tooltip="Upload observed SED or hydro snapshot table">Upload Data</button>
                <button type="button" class="pd-btn" data-cursor="pointer" data-pd-clear-upload style="display:none;">Clear</button>
              </div>
              <div class="pd-status-text" data-pd-upload-status>No user dataset loaded</div>
            </div>
          </aside>
          <section class="pd-main">
            <div class="pd-error-banner" data-pd-error role="alert" hidden></div>
            <div class="pd-kpi-grid" data-pd-kpis></div>
            <div class="pd-tabs" role="tablist" aria-label="Powderday output views">
              <button type="button" id="pd-tab-sed" class="pd-tab is-active active" data-cursor="pointer" data-pd-tab="sed" role="tab" aria-selected="true" aria-controls="pd-tabpanel" tabindex="0">Panchromatic Dust-RT SED</button>
              <button type="button" id="pd-tab-images" class="pd-tab" data-cursor="pointer" data-pd-tab="images" role="tab" aria-selected="false" aria-controls="pd-tabpanel" tabindex="-1">Mock Images (UV / Opt / JWST / ALMA)</button>
              <button type="button" id="pd-tab-dust" class="pd-tab" data-cursor="pointer" data-pd-tab="dust" role="tab" aria-selected="false" aria-controls="pd-tabpanel" tabindex="-1">3D Dust Temperature T(r)</button>
              <button type="button" id="pd-tab-firefly" class="pd-tab" data-cursor="pointer" data-pd-tab="firefly" role="tab" aria-selected="false" aria-controls="pd-tabpanel" tabindex="-1">Firefly Full-Spectrum Inversion</button>
              <button type="button" id="pd-tab-lab" class="pd-tab" data-cursor="pointer" data-pd-tab="lab" role="tab" aria-selected="false" aria-controls="pd-panel-lab" tabindex="-1" data-tooltip="Runs powderday radiative transfer on your snapshot or parameters_model.py">Your data</button>
            </div>
            <div id="pd-tabpanel" class="pd-canvas-wrap" role="tabpanel" aria-labelledby="pd-tab-sed">
              <div class="pd-skeleton-layer" data-pd-canvas-skeleton hidden></div>
              <canvas role="img" class="pd-canvas" data-cursor="crosshair" data-pd-canvas aria-label="Powderday diagnostic plot"></canvas>
            </div>
            <div id="pd-panel-lab" class="pd-lab-pane" role="tabpanel" aria-labelledby="pd-tab-lab" tabindex="0" hidden></div>
            <div class="pd-footer">
              <div class="pd-status-text" data-pd-status role="status" aria-live="polite">Ready for 3D dust radiative transfer and Firefly spectral inversion.</div>
              <div class="pd-export-row">
                <button type="button" class="pd-btn" data-cursor="pointer" data-pd-export-csv data-tooltip="Download panchromatic SED table as CSV">Export CSV</button>
                <button type="button" class="pd-btn" data-cursor="pointer" data-pd-export-json data-tooltip="Download full Powderday/Firefly JSON result">Export JSON</button>
                <button type="button" class="pd-btn" data-cursor="pointer" data-pd-export-py data-tooltip="Download canonical run_powderday_firefly.py script">Export Python</button>
                <button type="button" class="pd-btn" data-cursor="pointer" data-pd-export-bib data-tooltip="Copy BibTeX citations for Powderday and Firefly">Copy BibTeX</button>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.canvas = this.backdrop.querySelector('[data-pd-canvas]') as HTMLCanvasElement;
    this.canvasSkeletonEl = this.backdrop.querySelector('[data-pd-canvas-skeleton]') as HTMLDivElement;
    this.errorBannerEl = this.backdrop.querySelector('[data-pd-error]') as HTMLDivElement;
    this.kpiContainer = this.backdrop.querySelector('[data-pd-kpis]') as HTMLDivElement;
    this.statusText = this.backdrop.querySelector('[data-pd-status]') as HTMLDivElement;
    this.bridgeBadge = this.backdrop.querySelector('[data-pd-bridge]') as HTMLSpanElement;

    this.focusTrap = new ModalFocusTrap(this.backdrop, { onEscape: () => this.close() });
    document.body.appendChild(this.backdrop);
    this.renderColdSkeletons();
    this.bindEvents();
  }

  private renderColdSkeletons(): void {
    this.errorBannerEl.textContent = '';
    this.errorBannerEl.hidden = true;
    this.kpiContainer.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
      label: 'Loading Powderday dust radiative transfer and Firefly KPIs',
      cards: [
        { titleWidth: 44, lineWidths: [78, 60], compact: true },
        { titleWidth: 38, lineWidths: [72, 54], compact: true },
      ],
    })}</div>`;
    this.canvasSkeletonEl.innerHTML = renderSkeletonCardStack({
      label: 'Loading Powderday panchromatic SED and Firefly inversion diagnostics',
      cards: [
        { titleWidth: 46, lineWidths: [84, 68], compact: true },
        { titleWidth: 40, lineWidths: [76, 58], compact: true },
      ],
    });
    this.canvasSkeletonEl.hidden = false;
  }

  private clearColdSkeletons(errorMessage?: string): void {
    this.canvasSkeletonEl.innerHTML = '';
    this.canvasSkeletonEl.hidden = true;
    if (!this.result) {
      this.kpiContainer.innerHTML = '';
    }
    if (errorMessage) {
      this.errorBannerEl.textContent = errorMessage;
      this.errorBannerEl.hidden = false;
    } else {
      this.errorBannerEl.textContent = '';
      this.errorBannerEl.hidden = true;
    }
  }

  private sliderHtml(
    key: string,
    label: string,
    min: number,
    max: number,
    step: number,
    value: number,
    display: string,
  ): string {
    const inputId = `pd-range-${key}`;
    return `
      <div class="pd-field">
        <div class="pd-field-row">
          <label for="${inputId}">${label}</label>
          <span class="pd-field-val" data-pd-val="${key}">${display}</span>
        </div>
        <input id="${inputId}" class="pd-range" type="range" data-cursor="pointer" data-pd-range="${key}" min="${min}" max="${max}" step="${step}" value="${value}" />
      </div>
    `;
  }

  private bindEvents(): void {
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });

    this.backdrop.querySelector('[data-pd-close]')?.addEventListener('click', () => this.close());
    this.backdrop.querySelector('[data-pd-popout]')?.addEventListener('click', () => {
      this.options.onPopOut?.();
    });

    const presetSel = this.backdrop.querySelector('[data-pd-preset]') as HTMLSelectElement | null;
    presetSel?.addEventListener('change', () => {
      const entry = POWDERDAY_PRESET_MAP[presetSel.value];
      if (entry) {
        this.req = { ...entry.request };
        this.syncControlsFromRequest();
        this.scheduleRun();
      }
    });

    const suiteSel = this.backdrop.querySelector('[data-pd-suite]') as HTMLSelectElement | null;
    suiteSel?.addEventListener('change', () => {
      this.req.snapshot_suite = suiteSel.value as PowderdaySnapshotSuite;
      this.scheduleRun();
    });

    const dustSel = this.backdrop.querySelector('[data-pd-dust-law]') as HTMLSelectElement | null;
    dustSel?.addEventListener('change', () => {
      this.req.dust_law = dustSel.value as PowderdayDustLaw;
      this.scheduleRun();
    });

    this.backdrop.querySelectorAll<HTMLInputElement>('[data-pd-range]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.pdRange as keyof PowderdayToolkitRequest;
        const val = Number(input.value);
        if (!Number.isFinite(val)) return;
        const isInt =
          key === 'inclination_deg' ||
          key === 'firefly_snr' ||
          key === 'n_sed_bins' ||
          key === 'image_size';
        (this.req as unknown as Record<string, number>)[key] = isInt ? Math.round(val) : val;
        const valEl = this.backdrop.querySelector(`[data-pd-val="${key}"]`);
        if (valEl) valEl.textContent = isInt ? String(Math.round(val)) : val.toFixed(2);
        this.scheduleRun();
      });
    });

    const seedInp = this.backdrop.querySelector<HTMLInputElement>('[data-pd-seed]');
    seedInp?.addEventListener('change', () => {
      const parsed = Math.max(1, Math.floor(Number(seedInp.value) || 42));
      this.req.seed = parsed;
      seedInp.value = String(parsed);
      this.scheduleRun();
    });

    const nebCb = this.backdrop.querySelector('[data-pd-nebular]') as HTMLInputElement | null;
    nebCb?.addEventListener('change', () => {
      this.req.include_nebular = nebCb.checked;
      this.scheduleRun();
    });

    const pahCb = this.backdrop.querySelector('[data-pd-pah]') as HTMLInputElement | null;
    pahCb?.addEventListener('change', () => {
      this.req.include_pah = pahCb.checked;
      this.scheduleRun();
    });

    this.backdrop.querySelector('[data-pd-run]')?.addEventListener('click', () => {
      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      void this.runSolver();
    });
    this.backdrop.querySelector('[data-pd-install]')?.addEventListener('click', () => {
      void this.installPowderdayBackend();
    });
    this.backdrop.querySelector('[data-pd-run-upstream]')?.addEventListener('click', () => {
      void this.runUpstreamPowderday();
    });
    this.backdrop.querySelector('[data-pd-upload]')?.addEventListener('click', () => {
      const inp = this.backdrop.querySelector<HTMLInputElement>('[data-pd-file]');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    });
    this.backdrop.querySelector<HTMLInputElement>('[data-pd-file]')?.addEventListener('change', (ev) => {
      const file = (ev.target as HTMLInputElement).files?.[0];
      if (file) void this.handleUploadedFile(file);
    });
    this.backdrop.querySelector('[data-pd-clear-upload]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.uploadedInspectResult = null;
      this.uploadedSedOverlay = null;
      if (this.preUploadReq) {
        this.req = { ...this.preUploadReq };
        this.preUploadReq = null;
        this.syncControlsFromRequest();
      }
      this.syncUploadUi();
      void this.runSolver();
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-pd-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.pdTab as PowderdayTabId;
        this.switchTab(tab);
      });
    });

    this.backdrop.querySelector('[data-pd-export-csv]')?.addEventListener('click', () => {
      if (!this.result) return;
      triggerBlobDownload(
        new Blob([buildPowderdaySedCsv(this.result)], { type: 'text/csv;charset=utf-8' }),
        `powderday_${this.result.preset_id}_sed.csv`,
      );
    });

    this.backdrop.querySelector('[data-pd-export-json]')?.addEventListener('click', () => {
      if (!this.result) return;
      const prov = this.currentProvenance();
      exportToolkitJson(
        `powderday_${this.result.preset_id}.json`,
        {
          toolkit: 'powderday',
          engine_mode: prov.mode,
          engine_label: prov.badgeText,
          env_group: null,
          upstream_version: this.rtUpstreamVersion ?? this.bridgeStatus?.powderday_version ?? null,
          uploaded_file: this.uploadedDataset?.filename ?? null,
          uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
        },
        this.req,
        {
          analytical_preview: this.result,
          upstream: this.upstreamResult,
        },
      );
    });

    this.backdrop.querySelector('[data-pd-export-py]')?.addEventListener('click', () => {
      if (!this.result) return;
      const script = buildPowderdayExportScript(
        this.result.run_powderday_firefly_py,
        this.uploadedDataset,
        this.uploadedInspectResult,
      );
      triggerBlobDownload(
        new Blob([script], { type: 'text/x-python;charset=utf-8' }),
        'run_powderday_firefly.py',
      );
    });

    this.backdrop.querySelector('[data-pd-export-bib]')?.addEventListener('click', () => {
      if (!this.result) return;
      void navigator.clipboard?.writeText(this.result.bibtex);
      this.statusText.textContent = 'Copied Powderday + Firefly + FSPS BibTeX citations to clipboard.';
    });

    this.bindTablist();
    this.syncTabState();
  }

  private bindTablist(): void {
    this.unbindTablist?.();
    this.unbindTablist = bindRovingTablist(this.backdrop.querySelector<HTMLElement>('[role="tablist"]'));
  }

  private ensureLabViewMounted(): void {
    const host = this.backdrop.querySelector<HTMLElement>('#pd-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('powderday', {
        onNotify: this.options.onNotify,
        onOpenBuiltin: () => this.switchTab('sed'),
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

  private switchTab(tab: PowderdayTabId): void {
    this.activeTab = tab;
    this.syncTabState();
    const isLab = tab === 'lab';
    this.backdrop.querySelector('.pd-body')?.classList.toggle('pd-body-lab', isLab);
    this.backdrop.querySelector('.pd-modal-card')?.classList.toggle('pd-mode-lab', isLab);
    const builtinPanel = this.backdrop.querySelector<HTMLElement>('#pd-tabpanel');
    const labPanel = this.backdrop.querySelector<HTMLElement>('#pd-panel-lab');
    if (builtinPanel) builtinPanel.hidden = isLab;
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.renderCanvas();
  }

  private syncTabState(): void {
    const tabs = Array.from(this.backdrop.querySelectorAll<HTMLButtonElement>('[data-pd-tab]'));
    syncRovingTablistState(tabs, (tab) => tab.dataset.pdTab === this.activeTab);
    for (const tab of tabs) {
      tab.classList.toggle('is-active', tab.dataset.pdTab === this.activeTab);
    }
    const panel = this.backdrop.querySelector<HTMLElement>('#pd-tabpanel');
    if (panel && this.activeTab !== 'lab') {
      panel.setAttribute('aria-labelledby', `pd-tab-${this.activeTab}`);
    }
  }

  private syncControlsFromRequest(): void {
    const presetSel = this.backdrop.querySelector('[data-pd-preset]') as HTMLSelectElement | null;
    if (presetSel && POWDERDAY_PRESET_MAP[this.req.preset_id]) {
      presetSel.value = this.req.preset_id;
    }
    const suiteSel = this.backdrop.querySelector('[data-pd-suite]') as HTMLSelectElement | null;
    if (suiteSel) suiteSel.value = this.req.snapshot_suite;
    const dustSel = this.backdrop.querySelector('[data-pd-dust-law]') as HTMLSelectElement | null;
    if (dustSel) dustSel.value = this.req.dust_law;
    const nebCb = this.backdrop.querySelector('[data-pd-nebular]') as HTMLInputElement | null;
    if (nebCb) nebCb.checked = this.req.include_nebular;
    const pahCb = this.backdrop.querySelector('[data-pd-pah]') as HTMLInputElement | null;
    if (pahCb) pahCb.checked = this.req.include_pah;

    this.backdrop.querySelectorAll<HTMLInputElement>('[data-pd-range]').forEach((input) => {
      const key = input.dataset.pdRange as keyof PowderdayToolkitRequest;
      const val = Number((this.req as unknown as Record<string, number>)[key]);
      if (Number.isFinite(val)) {
        input.value = String(val);
        const valEl = this.backdrop.querySelector(`[data-pd-val="${key}"]`);
        const isInt =
          key === 'inclination_deg' ||
          key === 'firefly_snr' ||
          key === 'n_sed_bins' ||
          key === 'image_size';
        if (valEl) valEl.textContent = isInt ? String(Math.round(val)) : val.toFixed(2);
      }
    });
    const seedInp = this.backdrop.querySelector<HTMLInputElement>('[data-pd-seed]');
    if (seedInp) seedInp.value = String(this.req.seed);
  }

  private scheduleRun(): void {
    if (this.runTimer !== null) window.clearTimeout(this.runTimer);
    this.runTimer = window.setTimeout(() => {
      this.runTimer = null;
      void this.runSolver();
    }, 140);
  }

  public open(presetId?: string): void {
    if (presetId) {
      const normalized = presetId.trim().toLowerCase();
      const matchedEntry = Object.entries(POWDERDAY_PRESET_MAP).find(
        ([id]) => id.toLowerCase() === normalized,
      );
      if (matchedEntry) {
        this.req = { ...matchedEntry[1].request };
        this.syncControlsFromRequest();
      }
    }
    // ModalFocusTrap captures document.activeElement on activate() and restores focus safely on close.
    const openerBeforeOpen = typeof document !== 'undefined' ? document.activeElement : null;
    void openerBeforeOpen;
    this.isOpen = true;
    this.backdrop.hidden = false;
    this.backdrop.setAttribute('aria-hidden', 'false');
    this.bindTablist();
    this.syncTabState();
    this.focusTrap.activate({ focusFirst: false });
    if (!this.resizeObserver) {
      this.resizeObserver = observeElementResize(this.canvas.parentElement ?? this.canvas, () => {
        if (this.isOpen) this.renderCanvas();
      });
    }
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
      this.backdrop.querySelector<HTMLButtonElement>('#pd-tab-lab')?.focus();
    } else {
      const closeBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-pd-close]');
      closeBtn?.focus();
    }
    void this.fetchBridgeStatus();
    void this.runSolver();
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public close(opts?: { silent?: boolean }): void {
    this.unbindTablist?.();
    this.unbindTablist = null;
    this.disposeLabView();
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
      this.runTimer = null;
    }
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.runRequestSeq += 1;
    this.isOpen = false;
    this.backdrop.hidden = true;
    this.backdrop.setAttribute('aria-hidden', 'true');
    this.focusTrap.deactivate({ restoreFocus: !opts?.silent });
  }

  public destroy(): void {
    this.disposeLabView();
    this.close();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unbindTablist?.();
    this.unbindTablist = null;
    this.focusTrap.destroy();
    this.backdrop.remove();
  }

  private currentProvenance() {
    const pdInstalled = Boolean(this.bridgeStatus?.powderday_available || this.rtUpstreamAvailable);
    const ffInstalled = Boolean(this.bridgeStatus?.firefly_available);
    const installed = pdInstalled || ffInstalled;
    const pkgLabel =
      pdInstalled && ffInstalled
        ? 'powderday, firefly'
        : ffInstalled && !pdInstalled
          ? 'firefly'
          : 'powderday';
    const upstreamVersion = pdInstalled
      ? (this.rtUpstreamVersion ?? this.bridgeStatus?.powderday_version ?? null)
      : ffInstalled
        ? (this.bridgeStatus?.firefly_version ?? null)
        : null;
    return formatEngineProvenance({
      toolkitName: 'Powderday / Firefly',
      packageLabel: pkgLabel,
      envGroup: null,
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    this.bridgeBadge.textContent = prov.badgeText;
    this.bridgeBadge.dataset.tooltip = prov.tooltip;
    const installBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-pd-install]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    const pdRunnable = Boolean(this.bridgeStatus?.powderday_available || this.rtUpstreamAvailable);
    const runUpstreamBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-pd-run-upstream]');
    if (runUpstreamBtn) {
      runUpstreamBtn.style.display = pdRunnable ? 'inline-block' : 'none';
    }
  }

  private syncUploadUi(): void {
    const st = this.backdrop.querySelector<HTMLElement>('[data-pd-upload-status]');
    const clr = this.backdrop.querySelector<HTMLButtonElement>('[data-pd-clear-upload]');
    if (st) {
      if (this.uploadedInspectResult) {
        const dsCount = this.uploadedInspectResult.h5_datasets?.length ?? 0;
        const extra = dsCount > 0 ? ` (${dsCount} HDF5 datasets)` : '';
        st.textContent = `${this.uploadedInspectResult.filename}${extra}`;
      } else {
        st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user dataset loaded';
      }
    }
    if (clr) clr.style.display = this.uploadedDataset || this.uploadedInspectResult ? 'inline-block' : 'none';
  }

  private applyClampedMetadata(meta: Record<string, unknown>): void {
    const applyNum = (
      raw: unknown,
      key: keyof typeof POWDERDAY_PARAM_BOUNDS,
    ) => {
      if (typeof raw !== 'number') return;
      const [lo, hi] = POWDERDAY_PARAM_BOUNDS[key];
      const clamped = clampFinite(raw, lo, hi);
      if (clamped !== null) {
        (this.req as unknown as Record<string, number>)[key] = clamped;
      }
    };
    applyNum(meta.log10_mstar_msun, 'log10_mstar_msun');
    applyNum(meta.sfr_msun_yr, 'sfr_msun_yr');
    applyNum(meta.metallicity_z_solar, 'metallicity_z_solar');
    applyNum(meta.dust_to_metals_ratio, 'dust_to_metals_ratio');
    applyNum(meta.gas_fraction, 'gas_fraction');
    applyNum(meta.r_eff_kpc, 'r_eff_kpc');
    applyNum(meta.inclination_deg, 'inclination_deg');
    applyNum(meta.firefly_snr, 'firefly_snr');
    // Honor both `redshift` and FITS `Z` keyword (`meta.z`)
    const zVal = typeof meta.redshift === 'number' ? meta.redshift : meta.z;
    applyNum(zVal, 'redshift');
  }

  private async handleUploadedFile(file: File): Promise<void> {
    try {
      if (!this.preUploadReq) {
        this.preUploadReq = { ...this.req };
      }
      const lowerName = file.name.toLowerCase();
      const isBinaryContainer =
        lowerName.endsWith('.hdf5') ||
        lowerName.endsWith('.h5') ||
        lowerName.endsWith('.fits') ||
        lowerName.endsWith('.fit') ||
        lowerName.endsWith('.fits.gz');

      this.uploadedInspectResult = null;
      if (isBinaryContainer) {
        try {
          const inspected = await uploadAndInspectToolkitFile('powderday', file);
          this.uploadedInspectResult = inspected;
          if (inspected.detected_params) {
            this.applyClampedMetadata(inspected.detected_params);
          }
        } catch {
          // Fall back to client-side parsing when inspect endpoint is unavailable
        }
      }

      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.applyClampedMetadata(ds.metadata as Record<string, unknown>);

      const pairs = extractNumericPairs(
        ds,
        ['wavelength_um', 'wave_um', 'wavelength_aa', 'wavelength', 'lambda_um', 'lambda'],
        ['lambda_l_total_lsun', 'lambda_l_lsun', 'flux_mjy', 'flux_ujy', 'flux_jy', 'flux'],
      );
      if (pairs && pairs.xs.length >= 2) {
        const converted = convertUploadedSedToLambdaLLsun(
          pairs.xs,
          pairs.ys,
          pairs.xCol,
          pairs.yCol,
          this.req.redshift,
        );
        this.uploadedSedOverlay =
          converted.xs.length >= 2 ? { xs: converted.xs, ys: converted.ys } : null;
      } else {
        this.uploadedSedOverlay = null;
      }

      this.syncControlsFromRequest();
      this.syncUploadUi();
      const summary = this.uploadedInspectResult
        ? `${this.uploadedInspectResult.filename} (${this.uploadedInspectResult.format}, ${this.uploadedInspectResult.h5_datasets?.length ?? 0} datasets)`
        : ds.summary;
      this.statusText.textContent = `Loaded ${summary}`;
      this.options.onNotify?.('Loaded Powderday dataset', summary);
      await this.runSolver();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statusText.textContent = `Upload failed: ${msg}`;
    }
  }

  private async installPowderdayBackend(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.backdrop.querySelector<HTMLButtonElement>('[data-pd-install]');
    if (btn) btn.disabled = true;
    const res = await triggerToolkitEnvInstall({
      envGroup: null,
      backendId: 'powderday',
      onProgress: (line) => {
        this.statusText.textContent = `Installing powderday: ${line.slice(0, 72)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.options.onNotify?.('Installed powderday backend', 'Re-probing environment...');
      await this.fetchBridgeStatus(true);
    } else {
      this.statusText.textContent = `Install failed: ${res.error ?? 'Unknown error'}`;
      this.renderEngineBadge();
    }
  }

  private async runUpstreamPowderday(): Promise<void> {
    this.statusText.textContent = 'Running upstream powderday radiative transfer...';
    const dgr = Math.min(
      0.2,
      Math.max(1e-5, this.req.dust_to_metals_ratio * 0.0142 * this.req.metallicity_z_solar),
    );
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-rt/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: 'powderday',
          prefer_upstream: true,
          params: {
            engine: 'powderday',
            model_name: this.req.preset_id,
            redshift: this.req.redshift,
            inclination_deg: this.req.inclination_deg,
            dust_to_gas_ratio: dgr,
          },
        }),
      });
      const out = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      if (resp.ok && out.engine_mode === 'upstream') {
        this.upstreamResult = out;
        this.activeEngineMode = 'upstream';
        this.rtUpstreamAvailable = true;
        if (typeof out.upstream_version === 'string' && out.upstream_version.length > 0) {
          this.rtUpstreamVersion = out.upstream_version;
        }
        // Merge upstream emergent_spectrum into this.result SED if available
        const spec = Array.isArray(out.emergent_spectrum)
          ? (out.emergent_spectrum as Array<{
              coord?: number;
              flux_intrinsic?: number;
              flux_emergent?: number;
            }>)
          : [];
        if (this.result && spec.length >= 2) {
          const peakLum = Math.max(
            ...this.result.sed.map((p) => p.lambda_l_total_lsun),
            1e9,
          );
          const mergedSed: PowderdaySedPoint[] = spec
            .filter(
              (pt) =>
                typeof pt.coord === 'number' &&
                Number.isFinite(pt.coord) &&
                pt.coord > 0 &&
                typeof pt.flux_emergent === 'number' &&
                Number.isFinite(pt.flux_emergent),
            )
            .map((pt) => {
              const total = Math.max(1e-10, (pt.flux_emergent ?? 0) * peakLum);
              const intr = Math.max(1e-10, (pt.flux_intrinsic ?? pt.flux_emergent ?? 0) * peakLum);
              return {
                wavelength_um: pt.coord!,
                lambda_l_intrinsic_lsun: intr,
                lambda_l_attenuated_lsun: total,
                lambda_l_dust_lsun: Math.max(0, total - intr),
                lambda_l_total_lsun: total,
                optical_depth_tau: 0,
              };
            });
          if (mergedSed.length >= 2) {
            this.result = {
              ...this.result,
              sed: mergedSed,
              run_powderday_firefly_py:
                typeof out.reproducible_script === 'string' && out.reproducible_script.length > 0
                  ? out.reproducible_script
                  : this.result.run_powderday_firefly_py,
            };
          }
        }
        this.renderEngineBadge();
        this.renderKpis();
        this.renderCanvas();
        const note =
          typeof out.provenance_note === 'string' && out.provenance_note.length > 0
            ? out.provenance_note
            : 'Real Upstream powderday radiative transfer completed.';
        this.statusText.textContent = note;
        return;
      }
    } catch {
      // Fall through to honest Analytical Preview
    }
    this.activeEngineMode = 'analytical_preview';
    this.renderEngineBadge();
    this.statusText.textContent = 'Upstream powderday unavailable; Analytical Preview active.';
  }

  private async fetchBridgeStatus(refresh = false): Promise<void> {
    this.statusAbortController?.abort();
    const ctrl = new AbortController();
    this.statusAbortController = ctrl;
    const qs = refresh ? '?refresh=true' : '';
    try {
      const [resp, rtResp] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/powderday/status${qs}`, { signal: ctrl.signal }),
        fetch(`${API_BASE}/api/upstream-rt/status${qs}`, { signal: ctrl.signal }).catch(() => null),
      ]);
      if (ctrl.signal.aborted) return;
      if (resp.ok) {
        this.bridgeStatus = (await resp.json()) as PowderdayBridgeStatus;
      }
      if (rtResp && rtResp.ok) {
        const rt = (await rtResp.json().catch(() => null)) as {
          engines?: Array<{ id: string; available: boolean; version?: string | null }>;
        } | null;
        const pdEng = rt?.engines?.find((e) => e.id === 'powderday');
        if (pdEng) {
          this.rtUpstreamAvailable = pdEng.available;
          this.rtUpstreamVersion = pdEng.version ?? null;
        }
      }
      this.renderEngineBadge();
    } catch {
      this.renderEngineBadge();
    }
  }

  private async runSolver(): Promise<void> {
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const reqSeq = ++this.runRequestSeq;

    this.statusText.textContent = 'Running 3D dust radiative transfer and Firefly chi-squared inversion...';
    if (!this.result) {
      this.renderColdSkeletons();
    } else {
      this.errorBannerEl.textContent = '';
      this.errorBannerEl.hidden = true;
    }
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/powderday/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: controller.signal,
      });
      if (reqSeq !== this.runRequestSeq || controller.signal.aborted) return;
      if (!resp.ok) {
        const err = await resp.text();
        if (reqSeq !== this.runRequestSeq || controller.signal.aborted) return;
        const msg = `Solver error: ${err}`;
        this.statusText.textContent = msg;
        this.clearColdSkeletons(msg);
        return;
      }
      const payload = (await resp.json()) as PowderdayToolkitResult;
      if (reqSeq !== this.runRequestSeq || controller.signal.aborted) return;
      this.result = payload;
      this.clearColdSkeletons();
      this.renderKpis();
      this.renderCanvas();
      const s = this.result.summary;
      const ff = this.result.firefly;
      this.statusText.textContent =
        `Solved ${this.result.snapshot_suite_label} at z = ${this.result.redshift.toFixed(2)}, ` +
        `Energy Balance = ${s.energy_balance_ratio.toFixed(4)}, ` +
        `Firefly Age (LW/MW) = ${ff.light_weighted_age_gyr.toFixed(2)} / ${ff.mass_weighted_age_gyr.toFixed(2)} Gyr, ` +
        `Reduced Chi2 = ${ff.reduced_chi2.toFixed(2)}`;
    } catch (err) {
      if (reqSeq !== this.runRequestSeq || controller.signal.aborted) return;
      const msg = `Request failed: ${err instanceof Error ? err.message : String(err)}`;
      this.statusText.textContent = msg;
      this.clearColdSkeletons(msg);
    } finally {
      if (this.runAbortController === controller) {
        this.runAbortController = null;
      }
    }
  }

  private renderKpis(): void {
    if (!this.result) return;
    const s = this.result.summary;
    const ff = this.result.firefly;
    const cards: Array<[string, string]> = [
      ['Dust Mass log<sub>10</sub>(M<sub>dust</sub>)', `${s.log10_mdust_msun.toFixed(2)} dex`],
      ['Equilibrium T<sub>dust</sub> (M / L)', `${s.t_dust_mass_weighted_k.toFixed(1)} / ${s.t_dust_lum_weighted_k.toFixed(1)} K`],
      ['Attenuation A<sub>V</sub> / IRX', `${s.a_v_mag.toFixed(2)} mag / ${s.irx_log10_lir_lfuv.toFixed(2)}`],
      ['Firefly Age (LW / MW)', `${ff.light_weighted_age_gyr.toFixed(2)} / ${ff.mass_weighted_age_gyr.toFixed(2)} Gyr`],
      ['Firefly [Z/H] / E(B-V)', `${ff.light_weighted_zh_dex >= 0 ? '+' : ''}${ff.light_weighted_zh_dex.toFixed(2)} / ${ff.ebv_mag.toFixed(2)}`],
      ['M<sub>*</sub> / L<sub>V</sub> &amp; Chi<sup>2</sup><sub>&nu;</sub>', `${ff.m_star_over_l_v.toFixed(2)} / ${ff.reduced_chi2.toFixed(2)}`],
    ];
    this.kpiContainer.innerHTML = cards
      .map(
        ([label, val]) =>
          `<div class="pd-kpi"><div class="pd-kpi-label">${label}</div><div class="pd-kpi-value">${val}</div></div>`,
      )
      .join('');
  }

  private isLightTheme(): boolean {
    return document.documentElement.getAttribute('data-theme') === 'light';
  }

  private renderCanvas(): void {
    if (this.activeTab === 'lab' || !this.result) return;
    const prep = prepareHiDpiCanvas(this.canvas);
    if (!prep) return;
    const { ctx, w: width, h: height } = prep;
    const light = this.isLightTheme();

    ctx.fillStyle = light ? '#ffffff' : '#070d18';
    ctx.fillRect(0, 0, width, height);

    if (this.activeTab === 'sed') {
      this.drawSedPlot(ctx, width, height, light);
    } else if (this.activeTab === 'images') {
      this.drawMockImages(ctx, width, height, light);
    } else if (this.activeTab === 'dust') {
      this.drawDustRadialPlot(ctx, width, height, light);
    } else {
      this.drawFireflyPlot(ctx, width, height, light);
    }
  }

  private drawSedPlot(ctx: CanvasRenderingContext2D, w: number, h: number, light: boolean): void {
    const res = this.result!;
    const pad = { l: 64, r: 24, t: 32, b: 46 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xMin = Math.log10(0.09);
    const xMax = Math.log10(2000.0);
    let yMax = -Infinity;
    for (const pt of res.sed) {
      const v = Math.max(pt.lambda_l_intrinsic_lsun, pt.lambda_l_total_lsun);
      if (v > 0) yMax = Math.max(yMax, Math.log10(v));
    }
    if (!Number.isFinite(yMax)) yMax = 11.0;
    yMax = Math.ceil(yMax + 0.4);
    const yMin = yMax - 5.5;

    const toX = (lam: number) => pad.l + ((Math.log10(lam) - xMin) / (xMax - xMin)) * pw;
    const toY = (val: number) => {
      const ly = Math.log10(Math.max(val, 10 ** (yMin - 1)));
      return pad.t + ph - ((ly - yMin) / (yMax - yMin)) * ph;
    };

    const gridColor = light ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.16)';
    const textColor = light ? '#0f172a' : '#e2e8f0';
    const subColor = light ? '#475569' : '#94a3b8';

    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (const lamTick of [0.1, 0.3, 1, 3, 10, 30, 100, 300, 1000]) {
      const x = toX(lamTick);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = subColor;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(lamTick), x, pad.t + ph + 16);
    }

    for (let yt = Math.ceil(yMin); yt <= Math.floor(yMax); yt += 1) {
      const y = pad.t + ph - ((yt - yMin) / (yMax - yMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.fillStyle = subColor;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(String(yt), pad.l - 8, y + 4);
    }

    // Highlight canonical observed-frame bands shifted to rest-frame wavelength lambda_obs / (1 + z)
    const zShift = 1 + Math.max(0, res.redshift);
    const bandMarks: Array<[number, string]> = [
      [0.15, 'FUV'],
      [0.62, 'SDSS r'],
      [4.4, 'JWST'],
      [870, 'ALMA'],
    ];
    for (const [lamObs, lbl] of bandMarks) {
      const lamRest = lamObs / zShift;
      if (lamRest < 0.09 || lamRest > 2000) continue;
      const x = toX(lamRest);
      ctx.strokeStyle = light ? 'rgba(194, 65, 12, 0.3)' : 'rgba(251, 146, 60, 0.35)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = light ? '#9a3412' : '#fdba74';
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(lbl, x, pad.t + 12);
    }

    const drawCurve = (getter: (p: PowderdaySedPoint) => number, color: string, widthPx: number, dash: number[] = []) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = widthPx;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const pt of res.sed) {
        const v = getter(pt);
        if (v <= 0) continue;
        const x = toX(pt.wavelength_um);
        const y = Math.min(pad.t + ph, Math.max(pad.t, toY(v)));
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

    drawCurve((p) => p.lambda_l_intrinsic_lsun, light ? '#2563eb' : '#60a5fa', 1.6, [5, 4]);
    drawCurve((p) => p.lambda_l_attenuated_lsun, light ? '#0d9488' : '#2dd4bf', 1.8);
    drawCurve((p) => p.lambda_l_dust_lsun, light ? '#d97706' : '#fb923c', 2.0);
    drawCurve((p) => p.lambda_l_total_lsun, light ? '#0f172a' : '#f8fafc', 2.4);

    if (this.uploadedSedOverlay && this.uploadedSedOverlay.xs.length > 0) {
      ctx.fillStyle = light ? '#dc2626' : '#f43f5e';
      for (let i = 0; i < this.uploadedSedOverlay.xs.length; i += 1) {
        const lam = this.uploadedSedOverlay.xs[i];
        const val = this.uploadedSedOverlay.ys[i];
        if (lam <= 0 || val <= 0) continue;
        const x = toX(lam);
        const y = Math.min(pad.t + ph, Math.max(pad.t, toY(val)));
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Axis labels
    ctx.fillStyle = textColor;
    ctx.font = `12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Rest Wavelength (um)', pad.l + pw / 2, h - 10);
    ctx.save();
    ctx.translate(16, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_{10}(λ L_{λ} / L_{⊙})', 0, 0);
    ctx.restore();

    // Legend (wraps cleanly on narrow canvases)
    const legend: Array<[string, string]> = [
      ['Total Emergent SED', light ? '#0f172a' : '#f8fafc'],
      ['Intrinsic FSPS + Nebular', light ? '#2563eb' : '#60a5fa'],
      ['Dust-Attenuated Stellar', light ? '#0d9488' : '#2dd4bf'],
      ['3D Dust + PAH Re-Emission', light ? '#d97706' : '#fb923c'],
    ];
    if (this.uploadedSedOverlay && this.uploadedSedOverlay.xs.length > 0) {
      legend.push(['Uploaded SED', light ? '#dc2626' : '#f43f5e']);
    }
    let lx = pad.l + 8;
    let ly = 14;
    const maxLx = w - pad.r;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const [label, col] of legend) {
      const itemW = ctx.measureText(label).width + 26;
      if (lx > pad.l + 8 && lx + itemW > maxLx) {
        lx = pad.l + 8;
        ly += 14;
      }
      ctx.fillStyle = col;
      ctx.fillRect(lx, ly - 4, 12, 3);
      ctx.fillStyle = textColor;
      ctx.fillText(label, lx + 16, ly);
      lx += itemW;
    }
  }

  private drawMockImages(ctx: CanvasRenderingContext2D, w: number, h: number, light: boolean): void {
    const images = this.result!.mock_images;
    const cols = 4;
    const margin = 16;
    const gap = 14;
    const cellW = Math.floor((w - margin * 2 - gap * (cols - 1)) / cols);
    const imgSide = Math.min(cellW, h - 96);
    const topY = 34;

    const textColor = light ? '#0f172a' : '#f1f5f9';
    const subColor = light ? '#334155' : '#9fb3cc';

    const palettes: Record<string, (v: number) => [number, number, number]> = {
      uv_fuv: (v) => [Math.round(35 + 185 * v), Math.round(50 + 180 * v), Math.round(110 + 145 * Math.sqrt(v))],
      opt_r: (v) => [Math.round(25 + 230 * Math.sqrt(v)), Math.round(22 + 205 * v), Math.round(30 + 145 * v * v)],
      jwst_f444w: (v) => [Math.round(35 + 220 * Math.pow(v, 0.7)), Math.round(20 + 165 * v), Math.round(12 + 70 * v * v)],
      alma_b7: (v) => [Math.round(40 + 215 * Math.pow(v, 0.6)), Math.round(12 + 105 * v), Math.round(18 + 65 * v * v)],
    };

    images.forEach((img, idx) => {
      const x0 = margin + idx * (cellW + gap) + Math.floor((cellW - imgSide) / 2);
      const y0 = topY;

      ctx.fillStyle = textColor;
      ctx.font = `bold 12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(img.instrument, x0 + imgSide / 2, y0 - 10);

      const n = img.size;
      const pxW = imgSide / n;
      const cmap = palettes[img.band_id] ?? palettes.opt_r;
      for (let iy = 0; iy < n; iy++) {
        for (let ix = 0; ix < n; ix++) {
          const val = Math.pow(Math.max(0, Math.min(1, img.pixels_norm[iy * n + ix] ?? 0)), 0.65);
          const [r, g, b] = cmap(val);
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(x0 + ix * pxW, y0 + iy * pxW, Math.ceil(pxW), Math.ceil(pxW));
        }
      }

      ctx.strokeStyle = light ? '#94a3b8' : 'rgba(148, 163, 184, 0.4)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x0, y0, imgSide, imgSide);

      ctx.fillStyle = subColor;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'center';
      drawMathText(ctx, `m_{AB} = ${img.ab_mag.toFixed(1)}, ${img.flux_mjy.toFixed(2)} mJy`, x0 + imgSide / 2, y0 + imgSide + 18);
      ctx.fillText(`R50 = ${img.half_light_r_kpc.toFixed(2)} kpc, FoV ${img.fov_kpc.toFixed(1)} kpc`, x0 + imgSide / 2, y0 + imgSide + 34);
    });
  }

  private drawDustRadialPlot(ctx: CanvasRenderingContext2D, w: number, h: number, light: boolean): void {
    const pts = this.result!.dust_radial_profile;
    const pad = { l: 60, r: 64, t: 30, b: 46 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const rMax = pts[pts.length - 1]?.r_over_reff ?? 5.0;
    const tMax = Math.ceil((Math.max(...pts.map((p) => p.t_dust_k)) + 5) / 5) * 5;
    const tMin = Math.max(0, Math.floor((Math.min(...pts.map((p) => p.t_dust_k)) - 5) / 5) * 5);
    const sigMax = Math.max(...pts.map((p) => p.sigma_dust_msun_pc2), 1e-3);

    const toX = (r: number) => pad.l + (r / rMax) * pw;
    const toYt = (t: number) => pad.t + ph - ((t - tMin) / Math.max(1, tMax - tMin)) * ph;
    const toYs = (s: number) => pad.t + ph - (Math.log10(Math.max(s, sigMax * 1e-3) / (sigMax * 1e-3)) / 3.0) * ph;

    const textColor = light ? '#0f172a' : '#e2e8f0';
    const subColor = light ? '#475569' : '#94a3b8';

    const logSigMax = Math.log10(sigMax);
    const logSigMin = logSigMax - 3.0;
    ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 5; i++) {
      const y = pad.t + (i / 5) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      const tVal = tMax - (i / 5) * (tMax - tMin);
      ctx.fillStyle = light ? '#c2410c' : '#fb923c';
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(`${tVal.toFixed(0)} K`, pad.l - 8, y + 4);

      // Right-hand Y-axis ticks for log10(Sigma_dust [M_sun / pc^2])
      const logSigVal = logSigMax - (i / 5) * (logSigMax - logSigMin);
      ctx.fillStyle = light ? '#0284c7' : '#38bdf8';
      ctx.textAlign = 'left';
      drawMathText(ctx, `10^{${logSigVal.toFixed(1)}}`, pad.l + pw + 6, y + 4);
    }

    // Right-hand Y-axis unit label
    ctx.save();
    ctx.translate(w - 10, pad.t + ph / 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = light ? '#0284c7' : '#38bdf8';
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    drawMathText(ctx, 'M_{⊙} / pc^{2}', 0, 0);
    ctx.restore();

    // T_dust(r) curve
    ctx.strokeStyle = light ? '#c2410c' : '#fb923c';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const x = toX(p.r_over_reff);
      const y = toYt(p.t_dust_k);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Sigma_dust(r) curve
    ctx.strokeStyle = light ? '#0284c7' : '#38bdf8';
    ctx.lineWidth = 2.0;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const x = toX(p.r_over_reff);
      const y = Math.min(pad.t + ph, Math.max(pad.t, toYs(p.sigma_dust_msun_pc2)));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = textColor;
    ctx.font = `12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Galactocentric Radius (r / Reff)', pad.l + pw / 2, h - 10);
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillStyle = light ? '#c2410c' : '#fb923c';
    ctx.textAlign = 'left';
    const leg1 = 'Solid: Equilibrium T_{dust}(r) [K]';
    const leg2 = 'Dashed: Σ_{dust}(r) [M_{⊙}/pc^{2}]';
    drawMathText(ctx, leg1, pad.l + 8, 16);
    const leg1W = ctx.measureText('Solid: Equilibrium Tdust(r) [K]').width + 18;
    const leg2W = ctx.measureText('Dashed: Sdust(r) [Msun/pc2]').width;
    ctx.fillStyle = light ? '#0284c7' : '#38bdf8';
    if (pad.l + 8 + leg1W + leg2W <= pad.l + pw) {
      drawMathText(ctx, leg2, pad.l + 8 + leg1W, 16);
    } else {
      drawMathText(ctx, leg2, pad.l + 8, 28);
    }
    ctx.fillStyle = subColor;
    for (let rt = 0; rt <= 5; rt++) {
      ctx.textAlign = 'center';
      ctx.fillText(String(rt), toX(rt), pad.t + ph + 16);
    }
  }

  private drawFireflyPlot(ctx: CanvasRenderingContext2D, w: number, h: number, light: boolean): void {
    const ff = this.result!.firefly;
    const spec = ff.spectrum;
    const splitX = Math.floor(w * 0.64);
    const pad = { l: 54, r: 16, t: 30, b: 44 };
    const pw = splitX - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const minLam = spec[0]?.wavelength_aa ?? 3500;
    const maxLam = spec[spec.length - 1]?.wavelength_aa ?? 7500;
    const maxF = Math.max(...spec.map((p) => Math.max(p.flux_obs, p.flux_model)), 1.5);
    const minF = Math.min(...spec.map((p) => Math.min(p.flux_obs, p.flux_model)), 0.1);

    const toX = (lam: number) => pad.l + ((lam - minLam) / Math.max(1, maxLam - minLam)) * pw;
    const toY = (f: number) => pad.t + ph - ((f - minF) / Math.max(0.1, maxF - minF)) * ph;

    const textColor = light ? '#0f172a' : '#e2e8f0';
    const subColor = light ? '#475569' : '#94a3b8';
    const gridColor = light ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.16)';

    // Horizontal grid lines and Y-axis ticks for optical spectrum
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (i / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      const fVal = maxF - (i / 4) * (maxF - minF);
      ctx.fillStyle = subColor;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(fVal.toFixed(2), pad.l - 6, y + 4);
    }
    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = textColor;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Normalized Flux', 0, 0);
    ctx.restore();

    // Observed spectrum
    ctx.strokeStyle = light ? 'rgba(51, 65, 85, 0.55)' : 'rgba(148, 163, 184, 0.65)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    spec.forEach((p, idx) => {
      const x = toX(p.wavelength_aa);
      const y = toY(p.flux_obs);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Firefly best-fit model
    ctx.strokeStyle = light ? '#c2410c' : '#fb923c';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    spec.forEach((p, idx) => {
      const x = toX(p.wavelength_aa);
      const y = toY(p.flux_model);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.font = `bold 12px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Firefly Optical Fit (3500 to 7500 A)', pad.l, 16);
    // Observed vs Model legend
    ctx.font = `10.5px ${UI_SANS}`;
    const obsLbl = 'Observed';
    const modLbl = 'Firefly Model';
    const modX = pad.l + pw - ctx.measureText(modLbl).width;
    const obsX = modX - ctx.measureText(obsLbl).width - 28;
    if (obsX > pad.l + 190) {
      ctx.fillStyle = light ? 'rgba(51, 65, 85, 0.75)' : 'rgba(148, 163, 184, 0.85)';
      ctx.fillRect(obsX - 14, 11, 10, 2);
      ctx.fillText(obsLbl, obsX, 16);
      ctx.fillStyle = light ? '#c2410c' : '#fb923c';
      ctx.fillRect(modX - 14, 11, 10, 2.5);
      ctx.fillText(modLbl, modX, 16);
    }
    ctx.fillStyle = textColor;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Rest Wavelength (Angstrom)', pad.l + pw / 2, h - 10);
    ctx.fillStyle = subColor;
    for (const lamTick of [3500, 4500, 5500, 6500, 7500]) {
      ctx.fillText(String(lamTick), toX(lamTick), pad.t + ph + 16);
    }

    // Right panel: SSP light vs mass weights bar chart
    const bx = splitX + 12;
    const bw = w - bx - 16;
    ctx.fillStyle = textColor;
    ctx.font = `bold 12px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('SSP Weights (Light vs Mass)', bx, 18);

    const rowH = Math.floor((ph - 16) / Math.max(1, ff.ssp_weights.length));
    ff.ssp_weights.forEach((wt, idx) => {
      const ry = pad.t + idx * rowH;
      ctx.fillStyle = subColor;
      ctx.font = `10.5px ${UI_SANS}`;
      ctx.fillText(wt.label, bx, ry + 11);

      const barY = ry + 16;
      const maxBarW = Math.max(40, bw - 10);
      ctx.fillStyle = light ? '#0284c7' : '#38bdf8';
      ctx.fillRect(bx, barY, Math.max(2, wt.light_weight * maxBarW), 7);
      ctx.fillStyle = light ? '#c2410c' : '#fb923c';
      ctx.fillRect(bx, barY + 9, Math.max(2, wt.mass_weight * maxBarW), 7);
    });

    ctx.font = `10.5px ${UI_MONO}`;
    const lightLbl = 'Blue: Light-Weighted';
    const massLbl = 'Orange: Mass-Weighted';
    const lightW = ctx.measureText(lightLbl).width + 12;
    const massW = ctx.measureText(massLbl).width;
    ctx.fillStyle = light ? '#0284c7' : '#38bdf8';
    ctx.textAlign = 'left';
    if (lightW + massW <= bw) {
      ctx.fillText(lightLbl, bx, h - 10);
      ctx.fillStyle = light ? '#c2410c' : '#fb923c';
      ctx.fillText(massLbl, bx + lightW, h - 10);
    } else {
      ctx.fillText(lightLbl, bx, h - 22);
      ctx.fillStyle = light ? '#c2410c' : '#fb923c';
      ctx.fillText(massLbl, bx, h - 8);
    }
  }
}
