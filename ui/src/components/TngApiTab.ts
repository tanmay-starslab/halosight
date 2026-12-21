import '../styles/tng-salsa-banner.css';
import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import { sanitizeApiErrorText } from '../api/coreClient';
import {
  batchFetchTngCutouts,
  cleanTngApiKey,
  clearTngApiKey,
  deleteTngCacheEntry,
  fetchTngCache,
  fetchTngCutout,
  fetchTngSimulations,
  fetchTngTree,
  getTngSessionApiKey,
  isTngRememberKeyLocally,
  searchTngSubhalos,
  setTngRememberKeyLocally,
  setTngSessionApiKey,
  subscribeTngSessionApiKey,
  verifyTngApiKey,
  type CachedTngCutout,
  type TngCutoutProfile,
  type TngFetchCutoutResponse,
  type TngRedshiftPreset,
  type TngSearchCategory,
  type TngSearchFieldSpec,
  type TngSearchFilter,
  type TngSearchRow,
  type TngSimulationInfo,
  type TngSubhaloMeta,
} from '../api/client';
import { formatInlineLatexHtml, formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import {
  FALLBACK_SALSA_CATALOG,
  TngSpectraNotFoundError,
  exportTngSightlines,
  fetchTngSightlines,
  fetchTngSpectraCache,
  fetchTngSpectraCatalog,
  fetchTngSpectraFiles,
  fetchTngSpectrum,
  filterIntegralFieldsForSimulation,
  filterSalsaHostedFiles,
  formatArchiveProgress,
  formatSalsaLineSummary,
  loadLocalTngSpectra,
  matchesSalsaSightlineContext,
  normalizeTngLoadMode,
  pollTngArchiveDownload,
  preferredSimulationForConfig,
  resolveActiveCutoutPosForSelection,
  resolveEffectiveSalsaLocalPath,
  resolveReusableMatchedSightlines,
  resolveSalsaPickRequest,
  resolveSimulationSelectionForLoadMode,
  salsaArchiveSelectionKey,
  shouldAutoPopulateSalsaLocalPath,
  shouldClearSalsaLocalPathOnSelectionChange,
  snapForSalsaRedshift,
  startTngArchiveDownload,
  zTagForSalsaSnapshot,
  type ActiveTngCutoutPos,
  type CachedTngSpectrumEntry,
  type SalsaArchiveSelection,
  type SalsaSightlineMatchContext,
  type TngArchiveDownloadJob,
  type TngLoadedSalsaEvent,
  type TngLoadMode,
  type TngLoadModeInput,
  type TngSightlineEntry,
  type TngSightlineExportFormat,
  type TngSightlinePickMode,
  type TngSpectraCatalog,
  type TngSpectraFileEntry,
  type TngSpectraInspectLocalResponse,
  type TngSpectrumPayload,
} from '../lib/tngSpectraClient';

const FALLBACK_SIMULATIONS: TngSimulationInfo[] = [
  {
    name: 'TNG50-1',
    box_size_mpc_h: 35,
    box_size_mpc: 51.7,
    m_baryon_msun: 8.5e4,
    m_dm_msun: 4.5e5,
    is_dark: false,
    scale: 'CGM',
    description: 'Highest-resolution TNG cosmological box',
  },
  {
    name: 'TNG100-1',
    box_size_mpc_h: 75,
    box_size_mpc: 110.7,
    m_baryon_msun: 1.4e6,
    m_dm_msun: 7.5e6,
    is_dark: false,
    scale: 'CGM',
    description: '110.7 Mpc galaxy population box',
  },
  {
    name: 'TNG300-1',
    box_size_mpc_h: 205,
    box_size_mpc: 302.6,
    m_baryon_msun: 1.1e7,
    m_dm_msun: 5.9e7,
    is_dark: false,
    scale: 'ICM',
    description: 'Large-volume 302.6 Mpc box for groups and clusters',
  },
  {
    name: 'TNG-Cluster',
    box_size_mpc_h: 680,
    box_size_mpc: 1003.8,
    m_baryon_msun: 1.2e7,
    m_dm_msun: 6.1e7,
    is_dark: false,
    scale: 'ICM',
    description: '352 massive galaxy cluster zoom-ins',
  },
];

const FALLBACK_PRESETS: TngRedshiftPreset[] = [
  { snap: 99, redshift: 0.0, label: 'Snap 99 (z=0.0)' },
  { snap: 91, redshift: 0.1, label: 'Snap 91 (z=0.1)' },
  { snap: 84, redshift: 0.2, label: 'Snap 84 (z=0.2)' },
  { snap: 78, redshift: 0.3, label: 'Snap 78 (z=0.3)' },
  { snap: 72, redshift: 0.4, label: 'Snap 72 (z=0.4)' },
  { snap: 67, redshift: 0.5, label: 'Snap 67 (z=0.5)' },
  { snap: 59, redshift: 0.7, label: 'Snap 59 (z=0.7)' },
  { snap: 50, redshift: 1.0, label: 'Snap 50 (z=1.0)' },
  { snap: 40, redshift: 1.5, label: 'Snap 40 (z=1.5)' },
  { snap: 33, redshift: 2.0, label: 'Snap 33 (z=2.0)' },
  { snap: 25, redshift: 3.0, label: 'Snap 25 (z=3.0)' },
  { snap: 21, redshift: 4.0, label: 'Snap 21 (z=4.0)' },
  { snap: 17, redshift: 5.0, label: 'Snap 17 (z=5.0)' },
  { snap: 13, redshift: 6.0, label: 'Snap 13 (z=6.0)' },
];

const FALLBACK_SEARCH_CATEGORIES: TngSearchCategory[] = [
  { id: 'masses', label: 'Masses & Components', short_label: 'Masses' },
  { id: 'bh_agn', label: 'Black Holes & AGN', short_label: 'BH & AGN' },
  { id: 'sf_metals', label: 'Star Formation & Metals', short_label: 'SF & Metals' },
  { id: 'sizes_kinematics', label: 'Sizes & Kinematics', short_label: 'Sizes & Kin.' },
  { id: 'photometry', label: 'Optical / NIR Photometry', short_label: 'Photometry' },
  { id: 'halo_resolution', label: 'Halo, Environment & Counts', short_label: 'Halo & Counts' },
];

const FALLBACK_SEARCH_FIELDS: TngSearchFieldSpec[] = [
  { key: 'mass', category: 'masses', label: 'Total Subhalo Mass (log M_tot)', short_label: 'log M_tot', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 16, default_min: 11.5, default_max: 13.0, description: 'Total bound subhalo mass' },
  { key: 'mass_log_msun', category: 'masses', label: 'Total Mass in log10(M/Msun) (mass_log_msun)', short_label: 'mass_log_msun', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 16, default_min: 11.5, default_max: 13.0, description: 'Total mass in log10(M_tot/Msun) (mapped to upstream TNG mass)' },
  { key: 'mass_stars', category: 'masses', label: 'Stellar Mass (log M*)', short_label: 'log M*', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 14, default_min: 10.2, default_max: 11.2, description: 'Total bound stellar mass' },
  { key: 'mass_gas', category: 'masses', label: 'Gas Mass (log M_gas)', short_label: 'log M_gas', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 15, default_min: 9.5, default_max: 11.5, description: 'Total bound gas mass' },
  { key: 'mass_dm', category: 'masses', label: 'Dark Matter Mass (log M_DM)', short_label: 'log M_DM', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 5, valid_max: 16, default_min: 11.5, default_max: 13.0, description: 'Total bound DM mass' },
  { key: 'massinrad_stars', category: 'masses', label: 'Stellar Mass within 2 R_1/2,*', short_label: 'log M*(<2R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 14, default_min: 10.0, default_max: 11.2, description: 'Stellar mass within 2 R_1/2,*' },
  { key: 'massinrad_gas', category: 'masses', label: 'Gas Mass within 2 R_1/2,*', short_label: 'log M_gas(<2R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 15, default_min: 9.0, default_max: 11.0, description: 'Gas mass within 2 R_1/2,*' },
  { key: 'massinhalfrad_stars', category: 'masses', label: 'Stellar Mass within R_1/2,*', short_label: 'log M*(<R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 14, default_min: 9.8, default_max: 11.0, description: 'Stellar mass within R_1/2,*' },
  { key: 'massinhalfrad_gas', category: 'masses', label: 'Gas Mass within R_1/2,*', short_label: 'log M_gas(<R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 15, default_min: 8.5, default_max: 10.5, description: 'Gas mass within R_1/2,*' },
  { key: 'mass_bhs', category: 'bh_agn', label: 'Total BH Mass (log M_BH,tot)', short_label: 'log M_BH', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 12, default_min: 8.0, default_max: null, description: 'Total black hole mass' },
  { key: 'bhmdot', category: 'bh_agn', label: 'SMBH Accretion Rate (Mdot_BH)', short_label: 'BH Mdot', unit: '(10^10 Msun/h) / (0.978 Gyr/h)', value_kind: 'float', valid_min: 0, valid_max: 1e4, default_min: 0.001, default_max: null, description: 'Instantaneous BH accretion rate' },
  { key: 'sfr', category: 'sf_metals', label: 'Star Formation Rate (SFR)', short_label: 'SFR', unit: 'Msun/yr', value_kind: 'float', valid_min: 0, valid_max: 1e5, default_min: 0.5, default_max: 10.0, description: 'Total star formation rate' },
  { key: 'sfrinrad', category: 'sf_metals', label: 'SFR within 2 R_1/2,*', short_label: 'SFR(<2R_1/2)', unit: 'Msun/yr', value_kind: 'float', valid_min: 0, valid_max: 1e5, default_min: 0.5, default_max: null, description: 'SFR within 2 R_1/2,*' },
  { key: 'sfrinhalfrad', category: 'sf_metals', label: 'SFR within R_1/2,*', short_label: 'SFR(<R_1/2)', unit: 'Msun/yr', value_kind: 'float', valid_min: 0, valid_max: 1e5, default_min: 0.2, default_max: null, description: 'SFR within R_1/2,*' },
  { key: 'gasmetallicity', category: 'sf_metals', label: 'Gas Metallicity (Z_gas)', short_label: 'Z_gas', unit: 'mass frac', value_kind: 'float', valid_min: 0, valid_max: 1, default_min: 0.002, default_max: 0.04, description: 'Gas metallicity within 2 R_1/2,*' },
  { key: 'gasmetallicityhalfrad', category: 'sf_metals', label: 'Gas Metallicity (< R_1/2,*)', short_label: 'Z_gas,half', unit: 'mass frac', value_kind: 'float', valid_min: 0, valid_max: 1, default_min: 0.002, default_max: 0.04, description: 'Gas metallicity within R_1/2,*' },
  { key: 'gasmetallicitysfr', category: 'sf_metals', label: 'Star-Forming Gas Metallicity', short_label: 'Z_gas,SF', unit: 'mass frac', value_kind: 'float', valid_min: 0, valid_max: 1, default_min: 0.005, default_max: 0.05, description: 'Metallicity of SF gas' },
  { key: 'starmetallicity', category: 'sf_metals', label: 'Stellar Metallicity (Z*)', short_label: 'Z*', unit: 'mass frac', value_kind: 'float', valid_min: 0, valid_max: 1, default_min: 0.005, default_max: 0.04, description: 'Stellar metallicity within 2 R_1/2,*' },
  { key: 'starmetallicityhalfrad', category: 'sf_metals', label: 'Stellar Metallicity (< R_1/2,*)', short_label: 'Z*,half', unit: 'mass frac', value_kind: 'float', valid_min: 0, valid_max: 1, default_min: 0.005, default_max: 0.04, description: 'Stellar metallicity within R_1/2,*' },
  { key: 'windmass', category: 'sf_metals', label: 'Galactic Wind Mass', short_label: 'M_wind', unit: '10^10 Msun/h', value_kind: 'float', valid_min: 0, valid_max: 1e4, default_min: 0.001, default_max: null, description: 'Hydrodynamical wind particle mass' },
  { key: 'halfmassrad', category: 'sizes_kinematics', label: 'Total Half-Mass Radius (R_1/2)', short_label: 'R_1/2', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 1e6, default_min: 10, default_max: 250, description: 'Total half-mass radius' },
  { key: 'halfmassrad_stars', category: 'sizes_kinematics', label: 'Stellar Half-Mass Radius (R_1/2,*)', short_label: 'R_1/2,*', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 1e5, default_min: 1, default_max: 15, description: 'Stellar half-mass radius' },
  { key: 'halfmassrad_gas', category: 'sizes_kinematics', label: 'Gas Half-Mass Radius (R_1/2,gas)', short_label: 'R_1/2,gas', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 1e6, default_min: 5, default_max: 200, description: 'Gas half-mass radius' },
  { key: 'halfmassrad_dm', category: 'sizes_kinematics', label: 'DM Half-Mass Radius (R_1/2,DM)', short_label: 'R_1/2,DM', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 1e6, default_min: 10, default_max: 300, description: 'DM half-mass radius' },
  { key: 'vmax', category: 'sizes_kinematics', label: 'Peak Circular Velocity (V_max)', short_label: 'V_max', unit: 'km/s', value_kind: 'float', valid_min: 0, valid_max: 1e5, default_min: 120, default_max: 300, description: 'Peak rotation curve velocity' },
  { key: 'vmaxrad', category: 'sizes_kinematics', label: 'Radius of V_max (R_max)', short_label: 'R_max', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 1e6, default_min: 5, default_max: 100, description: 'Radius of V_max' },
  { key: 'veldisp', category: 'sizes_kinematics', label: '1D Velocity Dispersion (sigma_v)', short_label: 'sigma_v', unit: 'km/s', value_kind: 'float', valid_min: 0, valid_max: 1e5, default_min: 80, default_max: 350, description: '1D velocity dispersion' },
  { key: 'spin_x', category: 'sizes_kinematics', label: 'Specific Spin X (j_x)', short_label: 'j_x', unit: '(kpc/h) km/s', value_kind: 'float', valid_min: -1e7, valid_max: 1e7, default_min: null, default_max: null, description: 'Spin vector X' },
  { key: 'spin_y', category: 'sizes_kinematics', label: 'Specific Spin Y (j_y)', short_label: 'j_y', unit: '(kpc/h) km/s', value_kind: 'float', valid_min: -1e7, valid_max: 1e7, default_min: null, default_max: null, description: 'Spin vector Y' },
  { key: 'spin_z', category: 'sizes_kinematics', label: 'Specific Spin Z (j_z)', short_label: 'j_z', unit: '(kpc/h) km/s', value_kind: 'float', valid_min: -1e7, valid_max: 1e7, default_min: null, default_max: null, description: 'Spin vector Z' },
  { key: 'stellarphotometrics_u', category: 'photometry', label: 'U-band Magnitude (M_U)', short_label: 'M_U', unit: 'AB mag', value_kind: 'float', valid_min: -35, valid_max: 10, default_min: -23, default_max: -18, description: 'U-band AB mag' },
  { key: 'stellarphotometrics_b', category: 'photometry', label: 'B-band Magnitude (M_B)', short_label: 'M_B', unit: 'AB mag', value_kind: 'float', valid_min: -35, valid_max: 10, default_min: -23, default_max: -18, description: 'B-band AB mag' },
  { key: 'stellarphotometrics_v', category: 'photometry', label: 'V-band Magnitude (M_V)', short_label: 'M_V', unit: 'AB mag', value_kind: 'float', valid_min: -35, valid_max: 10, default_min: -23, default_max: -19, description: 'V-band AB mag' },
  { key: 'stellarphotometrics_k', category: 'photometry', label: 'K-band Magnitude (M_K)', short_label: 'M_K', unit: 'AB mag', value_kind: 'float', valid_min: -35, valid_max: 10, default_min: -25, default_max: -20, description: 'K-band AB mag' },
  { key: 'stellarphotometrics_g', category: 'photometry', label: 'SDSS g-band Magnitude (M_g)', short_label: 'M_g', unit: 'AB mag', value_kind: 'float', valid_min: -35, valid_max: 10, default_min: -23, default_max: -19, description: 'SDSS g-band AB mag' },
  { key: 'stellarphotometrics_r', category: 'photometry', label: 'SDSS r-band Magnitude (M_r)', short_label: 'M_r', unit: 'AB mag', value_kind: 'float', valid_min: -35, valid_max: 10, default_min: -24, default_max: -19.5, description: 'SDSS r-band AB mag' },
  { key: 'stellarphotometrics_i', category: 'photometry', label: 'SDSS i-band Magnitude (M_i)', short_label: 'M_i', unit: 'AB mag', value_kind: 'float', valid_min: -35, valid_max: 10, default_min: -24, default_max: -20, description: 'SDSS i-band AB mag' },
  { key: 'stellarphotometrics_z', category: 'photometry', label: 'SDSS z-band Magnitude (M_z)', short_label: 'M_z', unit: 'AB mag', value_kind: 'float', valid_min: -35, valid_max: 10, default_min: -24, default_max: -20, description: 'SDSS z-band AB mag' },
  { key: 'primary_flag', category: 'halo_resolution', label: 'Central / Primary Subhalo', short_label: 'Central', unit: 'flag', value_kind: 'bool', valid_min: 0, valid_max: 1, default_min: 1, default_max: 1, description: '1=central, 0=satellite' },
  { key: 'subhaloflag', category: 'halo_resolution', label: 'Cosmological Origin Flag', short_label: 'SubhaloFlag', unit: 'flag', value_kind: 'bool', valid_min: 0, valid_max: 1, default_min: 1, default_max: 1, description: '1=cosmological origin' },
  { key: 'grnr', category: 'halo_resolution', label: 'Parent FoF Group ID (GrNr)', short_label: 'FoF GrNr', unit: 'index', value_kind: 'int', valid_min: 0, valid_max: 1e9, default_min: 0, default_max: 100, description: 'Parent FoF group index' },
  { key: 'len', category: 'halo_resolution', label: 'Total Particle Count (N_tot)', short_label: 'N_tot', unit: 'particles', value_kind: 'int', valid_min: 0, valid_max: 1e11, default_min: 10000, default_max: null, description: 'Total particles' },
  { key: 'len_gas', category: 'halo_resolution', label: 'Gas Cell Count (N_gas)', short_label: 'N_gas', unit: 'cells', value_kind: 'int', valid_min: 0, valid_max: 1e11, default_min: 5000, default_max: null, description: 'Gas cell count' },
  { key: 'len_stars', category: 'halo_resolution', label: 'Star Particle Count (N_*)', short_label: 'N_*', unit: 'particles', value_kind: 'int', valid_min: 0, valid_max: 1e11, default_min: 1000, default_max: null, description: 'Star particle count' },
  { key: 'len_dm', category: 'halo_resolution', label: 'DM Particle Count (N_DM)', short_label: 'N_DM', unit: 'particles', value_kind: 'int', valid_min: 0, valid_max: 1e11, default_min: 10000, default_max: null, description: 'DM particle count' },
  { key: 'len_bhs', category: 'halo_resolution', label: 'BH Particle Count (N_BH)', short_label: 'N_BH', unit: 'particles', value_kind: 'int', valid_min: 0, valid_max: 1e6, default_min: 1, default_max: null, description: 'BH particle count' },
  { key: 'parent', category: 'halo_resolution', label: 'Subfind Parent Index', short_label: 'Parent', unit: 'index', value_kind: 'int', valid_min: 0, valid_max: 1e9, default_min: 0, default_max: 0, description: 'Subfind parent index' },
  { key: 'id', category: 'halo_resolution', label: 'Subhalo ID', short_label: 'Subhalo ID', unit: 'index', value_kind: 'int', valid_min: 0, valid_max: 1e8, default_min: 0, default_max: 10000, description: 'Subfind subhalo catalog index' },
  { key: 'massinrad', category: 'masses', label: 'Total Mass within 2 R_1/2,*', short_label: 'log M(<2R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 16, default_min: 10, default_max: 12, description: 'SubhaloMassInRad: all particles/cells within twice the stellar half-mass radius' },
  { key: 'massinrad_dm', category: 'masses', label: 'DM Mass within 2 R_1/2,*', short_label: 'log M_DM(<2R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 16, default_min: 10, default_max: 12, description: 'SubhaloMassInRadType[1]: dark matter within twice the stellar half-mass radius' },
  { key: 'massinhalfrad', category: 'masses', label: 'Total Mass within R_1/2,*', short_label: 'log M(<R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 16, default_min: 9.5, default_max: 11.5, description: 'SubhaloMassInHalfRad: all particles/cells within the stellar half-mass radius' },
  { key: 'massinhalfrad_dm', category: 'masses', label: 'DM Mass within R_1/2,*', short_label: 'log M_DM(<R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 16, default_min: 9.5, default_max: 11.5, description: 'SubhaloMassInHalfRadType[1]: dark matter within the stellar half-mass radius' },
  { key: 'massinmaxrad', category: 'masses', label: 'Total Mass within R_max', short_label: 'log M(<R_max)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 16, default_min: 10, default_max: 12, description: 'SubhaloMassInMaxRad: all particles/cells within the radius of V_max' },
  { key: 'massinmaxrad_stars', category: 'masses', label: 'Stellar Mass within R_max', short_label: 'log M*(<R_max)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 14, default_min: 9.5, default_max: 11, description: 'SubhaloMassInMaxRadType[4]: stars within the radius of V_max' },
  { key: 'massinmaxrad_gas', category: 'masses', label: 'Gas Mass within R_max', short_label: 'log M_gas(<R_max)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 15, default_min: 9, default_max: 11, description: 'SubhaloMassInMaxRadType[0]: gas within the radius of V_max' },
  { key: 'massinmaxrad_dm', category: 'masses', label: 'DM Mass within R_max', short_label: 'log M_DM(<R_max)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 16, default_min: 10, default_max: 12, description: 'SubhaloMassInMaxRadType[1]: dark matter within the radius of V_max' },
  { key: 'stellarphotometricsmassinrad', category: 'masses', label: 'Stellar Mass within R_phot', short_label: 'log M*(<R_phot)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 14, default_min: 9.5, default_max: 11, description: 'SubhaloStellarPhotometricsMassInRad: stellar mass within SubhaloStellarPhotometricsRad' },
  { key: 'massinrad_bhs', category: 'bh_agn', label: 'BH Mass within 2 R_1/2,*', short_label: 'log M_BH(<2R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 12, default_min: 7, default_max: null, description: 'SubhaloMassInRadType[5]: black hole particle mass within twice the stellar half-mass radius' },
  { key: 'massinhalfrad_bhs', category: 'bh_agn', label: 'BH Mass within R_1/2,*', short_label: 'log M_BH(<R_1/2)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 12, default_min: 7, default_max: null, description: 'SubhaloMassInHalfRadType[5]: black hole particle mass within the stellar half-mass radius' },
  { key: 'massinmaxrad_bhs', category: 'bh_agn', label: 'BH Mass within R_max', short_label: 'log M_BH(<R_max)', unit: 'log10(M/Msun)', value_kind: 'log_mass', valid_min: 4, valid_max: 12, default_min: 7, default_max: null, description: 'SubhaloMassInMaxRadType[5]: black hole particle mass within the radius of V_max' },
  { key: 'halfmassrad_bhs', category: 'bh_agn', label: 'BH Half-Mass Radius', short_label: 'R_1/2,BH', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 1e6, default_min: null, default_max: null, description: 'SubhaloHalfmassRadType[5]: comoving radius containing half the black hole particle mass' },
  { key: 'sfrinmaxrad', category: 'sf_metals', label: 'SFR within R_max', short_label: 'SFR(<R_max)', unit: 'Msun/yr', value_kind: 'float', valid_min: 0, valid_max: 1e5, default_min: 0.5, default_max: null, description: 'SubhaloSFRinMaxRad: star formation rate of gas cells within the radius of V_max' },
  { key: 'gasmetallicitymaxrad', category: 'sf_metals', label: 'Gas Metallicity (< R_max)', short_label: 'Z_gas,max', unit: 'mass frac', value_kind: 'float', valid_min: 0, valid_max: 1, default_min: 0.002, default_max: 0.04, description: 'SubhaloGasMetallicityMaxRad: mass-weighted gas metallicity within the radius of V_max' },
  { key: 'gasmetallicitysfrweighted', category: 'sf_metals', label: 'SFR-Weighted Gas Metallicity', short_label: 'Z_gas,SFR-w', unit: 'mass frac', value_kind: 'float', valid_min: 0, valid_max: 1, default_min: 0.005, default_max: 0.05, description: 'SubhaloGasMetallicitySfrWeighted: star-forming gas metallicity weighted by cell SFR' },
  { key: 'starmetallicitymaxrad', category: 'sf_metals', label: 'Stellar Metallicity (< R_max)', short_label: 'Z*,max', unit: 'mass frac', value_kind: 'float', valid_min: 0, valid_max: 1, default_min: 0.005, default_max: 0.04, description: 'SubhaloStarMetallicityMaxRad: mass-weighted stellar metallicity within the radius of V_max' },
  { key: 'stellarphotometricsrad', category: 'sizes_kinematics', label: 'Photometric Radius (R_phot, K 20.7)', short_label: 'R_phot', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 1e6, default_min: 5, default_max: 50, description: 'SubhaloStellarPhotometricsRad: radius where the K-band surface brightness drops below 20.7 mag/arcsec^2' },
  { key: 'vel_x', category: 'sizes_kinematics', label: 'Peculiar Velocity X', short_label: 'v_x', unit: 'km/s', value_kind: 'float', valid_min: -1e5, valid_max: 1e5, default_min: null, default_max: null, description: 'SubhaloVel[0]: mass-weighted peculiar velocity' },
  { key: 'vel_y', category: 'sizes_kinematics', label: 'Peculiar Velocity Y', short_label: 'v_y', unit: 'km/s', value_kind: 'float', valid_min: -1e5, valid_max: 1e5, default_min: null, default_max: null, description: 'SubhaloVel[1]: mass-weighted peculiar velocity' },
  { key: 'vel_z', category: 'sizes_kinematics', label: 'Peculiar Velocity Z', short_label: 'v_z', unit: 'km/s', value_kind: 'float', valid_min: -1e5, valid_max: 1e5, default_min: null, default_max: null, description: 'SubhaloVel[2]: mass-weighted peculiar velocity' },
  { key: 'pos_x', category: 'halo_resolution', label: 'Position X', short_label: 'x', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 7e5, default_min: null, default_max: null, description: 'SubhaloPos[0]: comoving position of the most bound particle' },
  { key: 'pos_y', category: 'halo_resolution', label: 'Position Y', short_label: 'y', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 7e5, default_min: null, default_max: null, description: 'SubhaloPos[1]: comoving position of the most bound particle' },
  { key: 'pos_z', category: 'halo_resolution', label: 'Position Z', short_label: 'z', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 7e5, default_min: null, default_max: null, description: 'SubhaloPos[2]: comoving position of the most bound particle' },
  { key: 'cm_x', category: 'halo_resolution', label: 'Centre of Mass X', short_label: 'cm_x', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 7e5, default_min: null, default_max: null, description: 'SubhaloCM[0]: comoving mass-weighted centre of mass' },
  { key: 'cm_y', category: 'halo_resolution', label: 'Centre of Mass Y', short_label: 'cm_y', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 7e5, default_min: null, default_max: null, description: 'SubhaloCM[1]: comoving mass-weighted centre of mass' },
  { key: 'cm_z', category: 'halo_resolution', label: 'Centre of Mass Z', short_label: 'cm_z', unit: 'ckpc/h', value_kind: 'float', valid_min: 0, valid_max: 7e5, default_min: null, default_max: null, description: 'SubhaloCM[2]: comoving mass-weighted centre of mass' },
  { key: 'prog_snap', category: 'halo_resolution', label: 'Main Progenitor Snapshot', short_label: 'prog_snap', unit: 'snapshot', value_kind: 'int', valid_min: -1, valid_max: 135, default_min: null, default_max: null, description: 'SubLink main progenitor snapshot (-1 if none)' },
  { key: 'prog_sfid', category: 'halo_resolution', label: 'Main Progenitor Subhalo ID', short_label: 'prog_sfid', unit: 'index', value_kind: 'int', valid_min: -1, valid_max: 1e9, default_min: null, default_max: null, description: 'SubLink main progenitor Subfind ID (-1 if none)' },
  { key: 'desc_snap', category: 'halo_resolution', label: 'Descendant Snapshot', short_label: 'desc_snap', unit: 'snapshot', value_kind: 'int', valid_min: -1, valid_max: 135, default_min: null, default_max: null, description: 'SubLink descendant snapshot (-1 if none)' },
  { key: 'desc_sfid', category: 'halo_resolution', label: 'Descendant Subhalo ID', short_label: 'desc_sfid', unit: 'index', value_kind: 'int', valid_min: -1, valid_max: 1e9, default_min: null, default_max: null, description: 'SubLink descendant Subfind ID (-1 if none)' },
];

interface ScienceSearchPreset {
  id: string;
  label: string;
  snap?: number;
  orderField: string;
  orderDesc: boolean;
  filters: TngSearchFilter[];
}

const SCIENCE_SEARCH_PRESETS: ScienceSearchPreset[] = [
  {
    id: 'mw_analogs',
    label: 'Milky Way Analogs',
    orderField: 'mass_stars',
    orderDesc: true,
    filters: [
      { field: 'mass_stars', min: 10.4, max: 10.9 },
      { field: 'sfr', min: 0.5, max: 5.0 },
      { field: 'primary_flag', eq: '1' },
    ],
  },
  {
    id: 'quenched_ellipticals',
    label: 'Quenched Ellipticals',
    orderField: 'mass_stars',
    orderDesc: true,
    filters: [
      { field: 'mass_stars', min: 11.0 },
      { field: 'sfr', max: 0.1 },
      { field: 'primary_flag', eq: '1' },
    ],
  },
  {
    id: 'highz_starbursts',
    label: 'High-z Starbursts',
    snap: 33,
    orderField: 'sfr',
    orderDesc: true,
    filters: [
      { field: 'mass_stars', min: 10.0 },
      { field: 'sfr', min: 30.0 },
    ],
  },
  {
    id: 'active_agn',
    label: 'Active AGN / SMBHs',
    orderField: 'mass_bhs',
    orderDesc: true,
    filters: [
      { field: 'mass_bhs', min: 8.5 },
      { field: 'bhmdot', min: 0.001 },
    ],
  },
  {
    id: 'metal_poor_dwarfs',
    label: 'Metal-Poor Dwarfs',
    orderField: 'mass_gas',
    orderDesc: true,
    filters: [
      { field: 'mass_stars', min: 8.0, max: 9.5 },
      { field: 'gasmetallicity', max: 0.006 },
      { field: 'len_gas', min: 1000 },
    ],
  },
  {
    id: 'cluster_centrals',
    label: 'Group / Cluster Centrals',
    orderField: 'mass',
    orderDesc: true,
    filters: [
      { field: 'mass', min: 13.5 },
      { field: 'primary_flag', eq: '1' },
    ],
  },
];

interface OptionalColSpec {
  id: string;
  label: string;
  defaultOn: boolean;
}

const OPTIONAL_COLUMNS: OptionalColSpec[] = [
  { id: 'log_mtot', label: 'log M_tot', defaultOn: true },
  { id: 'log_mgas', label: 'log M_gas', defaultOn: false },
  { id: 'log_mbh', label: 'log M_BH', defaultOn: false },
  { id: 'halfmassrad_stars', label: 'R_1/2,*', defaultOn: true },
  { id: 'vmax', label: 'V_max', defaultOn: false },
  { id: 'gasmetallicity', label: 'Z_gas', defaultOn: false },
  { id: 'counts', label: 'N_gas / N_*', defaultOn: false },
  { id: 'grnr', label: 'FoF GrNr', defaultOn: false },
];

export interface TngOpenCutoutPayload {
  path: string;
  sim: string;
  snap: number;
  subhaloId: number;
  meta: TngSubhaloMeta | null;
  cached: boolean;
  bytes: number;
  elapsedMs: number;
}

function formatSubfindLabelHtml(raw: string): string {
  const latexMap: Record<string, string> = {
    'log M*': '$\\log M_{\\star}$',
    'log M_tot': '$\\log M_{\\rm tot}$',
    'log M_gas': '$\\log M_{\\rm gas}$',
    'log M_DM': '$\\log M_{\\rm DM}$',
    'log M_BH': '$\\log M_{\\rm BH}$',
    'log M_SMBH': '$\\log M_{\\rm BH}$',
    'Z_gas': '$Z_{\\rm gas}$',
    'Z_gas,half': '$Z_{{\\rm gas},1/2}$',
    'Z_gas,SF': '$Z_{\\rm gas,SF}$',
    'Z*': '$Z_{\\star}$',
    'Z*,half': '$Z_{\\star,1/2}$',
    'R_1/2': '$R_{1/2}$',
    'R_1/2,*': '$R_{1/2,\\star}$',
    'R_1/2,gas': '$R_{1/2,{\\rm gas}}$',
    'R_1/2,DM': '$R_{1/2,{\\rm DM}}$',
    'V_max': '$V_{\\rm max}$',
    'R_max': '$R_{\\rm max}$',
    'sigma_v': '$\\sigma_v$',
    'N_gas / N_*': '$N_{\\rm gas} / N_{\\star}$',
    'N_gas': '$N_{\\rm gas}$',
    'N_*': '$N_{\\star}$',
    'N_tot': '$N_{\\rm tot}$',
    'N_DM': '$N_{\\rm DM}$',
    'N_BH': '$N_{\\rm BH}$',
  };
  const mapped = Object.prototype.hasOwnProperty.call(latexMap, raw) ? latexMap[raw] : undefined;
  if (mapped) {
    return `<span class="cgs-math">${formatInlineLatexHtml(mapped)}</span>`;
  }
  return formatMathHtml(raw);
}

let nextTngTabInstanceId = 0;

function hasSelectOption(sel: HTMLSelectElement, value: string): boolean {
  for (let i = 0; i < sel.options.length; i += 1) {
    if (sel.options[i]?.value === value) return true;
  }
  return false;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms < 10) return `${Math.max(0.1, ms).toFixed(1)} ms`;
  return `${Math.round(ms)} ms`;
}

function formatMass(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return val.toFixed(2);
}

function formatSfr(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  if (val >= 100) return val.toFixed(0);
  if (val >= 10) return val.toFixed(1);
  return val.toFixed(2);
}

function formatCompactCount(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '-';
  if (val >= 1e6) return `${(val / 1e6).toFixed(1)}M`;
  if (val >= 1e4) return `${(val / 1e3).toFixed(1)}k`;
  return String(Math.round(val));
}

function formatNumericValue(val: unknown, kind?: string): string {
  if (val === null || val === undefined) return 'N/A';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (kind === 'int') return formatCompactCount(val);
    if (kind === 'log_mass') return val.toFixed(2);
    if (Math.abs(val) > 0 && Math.abs(val) < 0.01) return val.toExponential(2);
    if (Math.abs(val) >= 100) return val.toFixed(0);
    return val.toFixed(2);
  }
  return String(val);
}

const CUTOUT_PROFILE_HINTS: Record<TngCutoutProfile, string> = {
  cgm_minimal:
    '10 gas fields (Coordinates, Density, InternalEnergy, ElectronAbundance, Masses, Velocities, GFM_Metallicity, SFR, NeutralHydrogenAbundance, GFM_Metals): ~3x smaller than Full; native H I and tracked metals. Mini snapshots lack the last two, so spectra there use solar-scaled metals and CLOUDY H I.',
  mhd_metals:
    'CGM Minimal + MagneticField (11 gas fields): MHD topology without stellar/DM overhead.',
  standard:
    'Gas + Stars + Black Holes (PartType0/4/5): Full multi-component rendering & stellar light.',
  gas_only:
    'All standard gas fields + MagneticField + NeutralHydrogenAbundance (no stars or DM).',
  full:
    'All Gas + Stars + BH + Dark Matter fields: Largest download; may take longer on massive TNG50-1 halos.',
};

interface BatchQueueEntry {
  subhaloId: number;
  sim: string;
  snap: number;
  status: 'queued' | 'fetching' | 'cached' | 'downloaded' | 'error';
  bytes: number;
  cutoutPath?: string;
  sha256Short?: string;
  error?: string;
}

function presetBadgeMeta(
  preset: string | null | undefined,
  sim: string,
  hasStars: boolean | null | undefined,
): { label: string; cls: string; isGasOnly: boolean } {
  const isDark = sim.endsWith('-Dark');
  if (isDark || preset === 'dark') {
    return { label: 'Dark Matter', cls: '', isGasOnly: false };
  }
  if (preset === 'cgm_minimal') {
    return { label: 'CGM Minimal', cls: 'is-minimal', isGasOnly: true };
  }
  if (preset === 'mhd_metals') {
    return { label: 'MHD + Metals', cls: 'is-mhd', isGasOnly: true };
  }
  if (preset === 'gas_only' || hasStars === false) {
    return { label: 'Gas Only', cls: 'is-gas-only', isGasOnly: true };
  }
  if (preset === 'full') {
    return { label: 'Full + DM', cls: 'is-full', isGasOnly: false };
  }
  return { label: 'Gas+Stars+BH', cls: 'is-standard', isGasOnly: false };
}

/**
 * Modular `"Fetch from TNG API"` tab mounted inside `Hdf5Modal`.
 * Connects to `/api/tng/simulations`, `/api/tng/search-fields`, `/api/tng/search`,
 * `/api/tng/fetch-cutout`, and `/api/tng/fetch-tree` with session-only API key handling,
 * full multi-category subhalo search builder, and preset-aware offline SSD cache reopen.
 */
export class TngApiTab {
  readonly el: HTMLElement;
  private onOpenCutout: (payload: TngOpenCutoutPayload) => Promise<void>;
  private onLoadSalsaSpectrum?: (event: TngLoadedSalsaEvent) => Promise<void> | void;

  private loadMode: TngLoadMode = 'cutout_only';
  private salsaCatalog: TngSpectraCatalog = FALLBACK_SALSA_CATALOG;
  private salsaCachedEntries: CachedTngSpectrumEntry[] = [];
  private salsaPickMode: TngSightlinePickMode = 'index';

  // 3-Mode Selector & SALSA Spectra refs
  private modeBarEl!: HTMLElement;
  private directCutoutCardEl!: HTMLElement;
  private batchCardEl!: HTMLElement;
  private searchCardEl!: HTMLElement;
  private cachedCardEl!: HTMLElement;
  private salsaCardEl!: HTMLElement;
  private salsaInfoBtn!: HTMLButtonElement;
  private salsaInfoPopoverEl!: HTMLElement;
  private salsaConfigSelect!: HTMLSelectElement;
  private salsaInstrumentSelect!: HTMLSelectElement;
  private salsaIonSelect!: HTMLSelectElement;
  private salsaPickModeSelect!: HTMLSelectElement;
  private salsaRayIndexWrapEl!: HTMLElement;
  private salsaRayIndexInput!: HTMLInputElement;
  private salsaLoadBtn!: HTMLButtonElement;
  private salsaLocalPathInput!: HTMLInputElement;
  private salsaLocalInspectBtn!: HTMLButtonElement;
  private salsaLocalLoadBtn!: HTMLButtonElement;
  private salsaDownloadArchiveBtn!: HTMLButtonElement;
  private salsaIntegralFieldSelect!: HTMLSelectElement;
  private salsaDownloadIntegralBtn!: HTMLButtonElement;
  private salsaBrowseFilesBtn!: HTMLButtonElement;
  private salsaFilesListEl!: HTMLElement;
  private salsaExportCsvBtn!: HTMLButtonElement;
  private salsaExportJsonBtn!: HTMLButtonElement;
  private salsaArchiveProgressEl!: HTMLElement;
  private salsaArchiveStatusEl!: HTMLElement;
  private salsaArchiveBytesEl!: HTMLElement;
  private salsaArchiveBarEl!: HTMLElement;
  private salsaArchiveBarFillEl!: HTMLElement;
  private salsaStatusBoxEl!: HTMLElement;
  private salsaStatusTextEl!: HTMLElement;
  private salsaCachedCountEl!: HTMLElement;
  private salsaCachedStripEl!: HTMLElement;
  private activeCutoutPos: ActiveTngCutoutPos | null = null;
  private lastMatchedSightlines: TngSightlineEntry[] = [];
  private lastMatchedSightlinesContext: SalsaSightlineMatchContext | null = null;
  private sightlineMatchEpoch = 0;
  private salsaLocalPathSelection: SalsaArchiveSelection | null = null;
  private lastSalsaSelectionKey: string | null = null;
  private archivePolling = false;
  private archivePollTimer: ReturnType<typeof setTimeout> | null = null;
  private archivePollEpoch = 0;
  private pasteSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly revokeTimers = new Map<ReturnType<typeof setTimeout>, string>();
  private metadataReqSeq = 0;
  private salsaMetadataReqSeq = 0;
  private destroyed = false;
  private readonly salsaInfoPopoverId: string;
  private readonly colsBarId: string;
  private onDocClickBound: ((e: MouseEvent) => void) | null = null;
  private onDocKeyDownBound: ((e: KeyboardEvent) => void) | null = null;
  private unsubApiKey: (() => void) | null = null;

  private simSelect!: HTMLSelectElement;
  private snapPresetSelect!: HTMLSelectElement;
  private snapNumInput!: HTMLInputElement;
  private apiKeyInput!: HTMLInputElement;
  private toggleKeyVisBtn!: HTMLButtonElement;
  private verifyKeyBtn!: HTMLButtonElement;
  private clearKeyBtn!: HTMLButtonElement;
  private rememberKeyCheckbox!: HTMLInputElement;
  private serverKeyBadgeEl!: HTMLElement;
  private keyStatusEl!: HTMLElement;
  private keyVisible = false;

  private subhaloIdInput!: HTMLInputElement;
  private fieldsPresetSelect!: HTMLSelectElement;
  private profileHintEl!: HTMLElement;
  private fetchOpenBtn!: HTMLButtonElement;
  private fetchTreeBtn!: HTMLButtonElement;
  private statusBoxEl!: HTMLElement;
  private statusTextEl!: HTMLElement;
  private progressBarEl!: HTMLElement;

  // Batch Queue refs
  private batchIdsInput!: HTMLInputElement;
  private batchAddBtn!: HTMLButtonElement;
  private batchRunBtn!: HTMLButtonElement;
  private batchClearBtn!: HTMLButtonElement;
  private batchSummaryEl!: HTMLElement;
  private batchProgressWrapEl!: HTMLElement;
  private batchProgressFillEl!: HTMLElement;
  private batchListEl!: HTMLElement;
  private batchQueue: BatchQueueEntry[] = [];
  private cachedTotalBytes = 0;

  // Multi-Category Search Builder refs
  private presetsStripEl!: HTMLElement;
  private builderBarEl!: HTMLElement;
  private filterCategorySelect!: HTMLSelectElement;
  private filterFieldSelect!: HTMLSelectElement;
  private filterMinWrapEl!: HTMLElement;
  private filterMaxWrapEl!: HTMLElement;
  private filterBoolWrapEl!: HTMLElement;
  private filterMinLabelEl!: HTMLElement;
  private filterMaxLabelEl!: HTMLElement;
  private filterMinInput!: HTMLInputElement;
  private filterMaxInput!: HTMLInputElement;
  private filterBoolSelect!: HTMLSelectElement;
  private addFilterBtn!: HTMLButtonElement;
  private chipsTrayEl!: HTMLElement;
  private sortFieldSelect!: HTMLSelectElement;
  private sortDirBtn!: HTMLButtonElement;
  private colsToggleBtn!: HTMLButtonElement;
  private colsBarEl!: HTMLElement;
  private searchBtn!: HTMLButtonElement;
  private searchCountEl!: HTMLElement;
  private searchTableHeadEl!: HTMLElement;
  private searchTableBodyEl!: HTMLElement;
  private paginationBarEl!: HTMLElement;
  private paginationInfoEl!: HTMLElement;
  private prevPageBtn!: HTMLButtonElement;
  private nextPageBtn!: HTMLButtonElement;

  private cachedCountEl!: HTMLElement;
  private cachedStripEl!: HTMLElement;

  private simulations: TngSimulationInfo[] = FALLBACK_SIMULATIONS;
  private presets: TngRedshiftPreset[] = FALLBACK_PRESETS;
  private searchCategories: TngSearchCategory[] = FALLBACK_SEARCH_CATEGORIES;
  private searchFields: TngSearchFieldSpec[] = FALLBACK_SEARCH_FIELDS;
  private cachedCutouts: CachedTngCutout[] = [];
  private searchRows: TngSearchRow[] = [];
  private totalCount = 0;
  private pageLimit = 20;
  private pageOffset = 0;
  private activePresetId: string | null = null;
  private activeFilters: TngSearchFilter[] = [
    { field: 'mass_stars', min: 10.2, max: 11.2 },
    { field: 'primary_flag', eq: '1' },
  ];
  private sortField = 'mass_stars';
  private sortDesc = true;
  private visibleOptionalCols = new Set<string>(
    OPTIONAL_COLUMNS.filter((c) => c.defaultOn).map((c) => c.id),
  );
  private hasServerKey = false;
  private busy = false;
  private metadataLoaded = false;

  constructor(opts: {
    onOpenCutout: (payload: TngOpenCutoutPayload) => Promise<void>;
    onLoadSalsaSpectrum?: (event: TngLoadedSalsaEvent) => Promise<void> | void;
  }) {
    const uid = ++nextTngTabInstanceId;
    this.salsaInfoPopoverId = `tng-salsa-info-popover-${uid}`;
    this.colsBarId = `tng-cols-bar-${uid}`;
    this.onOpenCutout = opts.onOpenCutout;
    this.onLoadSalsaSpectrum = opts.onLoadSalsaSpectrum;
    this.el = document.createElement('div');
    this.el.className = 'tng-tab-panel';
    this.el.dataset.simPanel = 'tng';
    this.el.hidden = true;
    this.render();
    this.restoreSessionKey();
  }

  private getApiKeySecrets(): string[] {
    const raw = this.apiKeyInput?.value ?? '';
    const cleaned = this.cleanApiKeyInput(raw);
    const saved = getTngSessionApiKey() ?? '';
    return [raw, raw.trim(), cleaned, saved, this.cleanApiKeyInput(saved)];
  }

  private formatSafeError(err: unknown, fallback = 'Request failed'): string {
    const raw = err instanceof Error ? err.message : String(err ?? '');
    return sanitizeApiErrorText(raw, this.getApiKeySecrets()) || fallback;
  }

  private sanitizeDetailText(raw: string, fallback = ''): string {
    return sanitizeApiErrorText(raw, this.getApiKeySecrets()) || fallback;
  }

  async refreshMetadata(): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.metadataReqSeq;
    try {
      const data = await fetchTngSimulations();
      if (this.destroyed || seq !== this.metadataReqSeq) return;
      this.simulations =
        Array.isArray(data?.simulations) && data.simulations.length > 0
          ? data.simulations
          : FALLBACK_SIMULATIONS;
      this.presets =
        Array.isArray(data?.redshift_presets) && data.redshift_presets.length > 0
          ? data.redshift_presets
          : FALLBACK_PRESETS;
      if (Array.isArray(data?.search_categories) && data.search_categories.length > 0) {
        this.searchCategories = data.search_categories;
      }
      if (Array.isArray(data?.search_fields) && data.search_fields.length > 0) {
        this.searchFields = data.search_fields;
      }
      this.hasServerKey = Boolean(data?.has_server_key);
      this.cachedCutouts = Array.isArray(data?.cached_cutouts) ? data.cached_cutouts : [];
      this.cachedTotalBytes = this.cachedCutouts.reduce((acc, c) => acc + (c.size_bytes || 0), 0);
      try {
        const cacheInfo = await fetchTngCache();
        if (this.destroyed || seq !== this.metadataReqSeq) return;
        if (Array.isArray(cacheInfo?.cached_cutouts)) {
          this.cachedCutouts = cacheInfo.cached_cutouts;
          this.cachedTotalBytes = cacheInfo.total_bytes ?? this.cachedTotalBytes;
        }
      } catch {
        // Fallback to cached_cutouts from /api/tng/simulations
      }
      if (this.destroyed || seq !== this.metadataReqSeq) return;
      this.metadataLoaded = true;
      this.populateSimulationsSelect();
      this.populatePresetsSelect();
      this.populateSearchCatalogControls();
      this.serverKeyBadgeEl.hidden = !this.hasServerKey;
      this.renderCachedCutouts();
      if (this.searchRows.length > 0) {
        this.syncSearchCacheFlags();
        this.renderSearchRows();
      }
    } catch {
      if (this.destroyed || seq !== this.metadataReqSeq) return;
      if (!this.metadataLoaded) {
        this.populateSimulationsSelect();
        this.populatePresetsSelect();
        this.populateSearchCatalogControls();
        this.renderCachedCutouts();
      }
    }
    if (!this.destroyed && seq === this.metadataReqSeq) {
      void this.refreshSalsaMetadata();
    }
  }

  private async refreshSalsaMetadata(): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.salsaMetadataReqSeq;
    try {
      const [catalog, cache] = await Promise.all([
        fetchTngSpectraCatalog({ maxRetries: 2 }).catch(() => FALLBACK_SALSA_CATALOG),
        fetchTngSpectraCache({ maxRetries: 2 }).catch(() => null),
      ]);
      if (this.destroyed || seq !== this.salsaMetadataReqSeq) return;
      this.salsaCatalog =
        catalog && typeof catalog === 'object' ? catalog : FALLBACK_SALSA_CATALOG;
      if (this.salsaCatalog.has_server_key) {
        this.hasServerKey = true;
        this.serverKeyBadgeEl.hidden = false;
      }
      if (cache && Array.isArray(cache.spectra_entries)) {
        this.salsaCachedEntries = cache.spectra_entries;
      }
      this.populateSalsaControls();
      this.renderSalsaCachedList();
    } catch {
      if (this.destroyed || seq !== this.salsaMetadataReqSeq) return;
      this.populateSalsaControls();
      this.renderSalsaCachedList();
    }
  }

  focusPrimaryInput(): void {
    if (this.destroyed) return;
    this.subhaloIdInput?.focus();
  }

  private getFieldSpec(key: string): TngSearchFieldSpec | undefined {
    return this.searchFields.find((f) => f.key === key);
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="tng-section-card" data-slot="tng-connection-bar">
        <div class="tng-card-head">
          <span class="tng-card-title">IllustrisTNG Web API Connection</span>
          <div class="tng-card-head-right">
            <span class="tng-key-badge" data-slot="tng-server-key-badge" hidden>
              ${iconSvg('shield-check', 12)}
              <span>Server key active</span>
            </span>
            <a
              class="tng-ext-link"
              href="https://www.tng-project.org/users/register/"
              target="_blank"
              rel="noopener noreferrer"
            >Get free key at tng-project.org</a>
          </div>
        </div>

        <div class="tng-conn-grid">
          <label class="tng-field">
            <span class="tng-label">Simulation</span>
            <select class="studio-select tng-select" data-slot="tng-sim-select" aria-label="IllustrisTNG simulation"></select>
          </label>
          <label class="tng-field">
            <span class="tng-label">Snapshot / Redshift</span>
            <div class="tng-snap-combo">
              <select class="studio-select tng-select" data-slot="tng-snap-preset" aria-label="Snapshot redshift preset"></select>
              <input
                type="number"
                class="studio-input mono tng-snap-num"
                data-slot="tng-snap-num"
                min="0"
                max="99"
                step="1"
                value="99"
                aria-label="Snapshot number 0 to 99"
                data-tooltip="Snapshot number (0-99)"
              />
            </div>
          </label>
        </div>

        <div class="tng-key-row">
          <div class="tng-field tng-key-field">
            <span class="tng-label">TNG API Key <span class="tng-label-sub">(saved locally when enabled, never logged or exposed in URLs)</span></span>
            <div class="tng-key-input-wrap">
              <input
                type="password"
                class="studio-input mono tng-input tng-key-input"
                data-slot="tng-api-key"
                autocomplete="off"
                spellcheck="false"
                placeholder="Paste TNG API key (optional if server key active or cutout cached)"
                aria-label="IllustrisTNG API key"
              />
              <button
                type="button"
                class="tng-eye-btn"
                data-action="tng-toggle-key-vis"
                aria-label="Show API key"
                aria-pressed="false"
                data-tooltip="Show / Hide API key"
              >${iconSvg('eye', 14)}</button>
              <button
                type="button"
                class="mini-pill-btn tng-test-key-btn"
                data-action="tng-verify-key"
                data-tooltip="Verify API key live against IllustrisTNG Web API"
              >
                ${iconSvg('shield-check', 13)}
                <span>Test Key</span>
              </button>
              <button
                type="button"
                class="mini-pill-btn tng-clear-key-btn"
                data-action="tng-clear-key"
                data-tooltip="Clear saved TNG API key from browser storage"
              >Clear saved key</button>
            </div>
          </div>
          <label class="tng-check-label" data-tooltip="Persist your TNG API key across browser sessions in localStorage; uncheck to keep for this tab session only">
            <input type="checkbox" data-slot="tng-remember-key" checked />
            <span>Remember key locally</span>
          </label>
        </div>

        <div class="tng-key-status mono" data-slot="tng-key-status" role="status" aria-live="polite" hidden></div>
      </div>

      <div class="tng-mode-bar" data-slot="tng-load-mode-bar" role="tablist" aria-label="TNG data load mode">
        <button
          type="button"
          class="tng-mode-btn is-active"
          role="tab" tabindex="0"
          aria-selected="true"
          data-tng-mode="cutout_only"
          data-mode-alias="cutout-only"
        >Cutout Only</button>
        <button
          type="button"
          class="tng-mode-btn"
          role="tab" tabindex="-1"
          aria-selected="false"
          data-tng-mode="spectra_only"
          data-mode-alias="spectra-only"
        >Spectra Only</button>
        <button
          type="button"
          class="tng-mode-btn"
          role="tab" tabindex="-1"
          aria-selected="false"
          data-tng-mode="cutout_and_spectra"
          data-mode-alias="both"
        >Cutout + Spectra</button>
      </div>

      <div class="tng-section-card tng-salsa-card" data-slot="tng-salsa-panel" hidden>
        <div class="tng-card-head">
          <div class="tng-card-head-left">
            <span class="tng-card-title">TNG SALSA Synthetic Spectra</span>
            <div class="tng-info-wrap">
              <button
                type="button"
                class="tng-info-btn"
                data-action="tng-salsa-info"
                aria-label="About IllustrisTNG SALSA spectra"
                aria-expanded="false"
                aria-controls="${escapeHtml(this.salsaInfoPopoverId)}"
              >i</button>
              <div id="${escapeHtml(this.salsaInfoPopoverId)}" class="tng-info-popover" data-slot="tng-salsa-info-popover" role="region" aria-label="About IllustrisTNG SALSA spectra" hidden>
                Official IllustrisTNG SALSA catalog (Nelson et al. 2026): 9 instruments, 22 ions, 3 sightline configs. Fetches single rays via TNG Web API or local SALSA HDF5 files, with write-through SSD cache.
              </div>
            </div>
          </div>
          <span class="tng-card-sub mono" data-slot="tng-salsa-cached-count">0 cached rays</span>
        </div>

        <div class="tng-salsa-grid">
          <label class="tng-field">
            <span class="tng-label">Sightline Config</span>
            <select class="studio-select tng-select" data-slot="tng-salsa-config" aria-label="SALSA sightline configuration"></select>
          </label>
          <label class="tng-field">
            <span class="tng-label">Instrument</span>
            <select class="studio-select tng-select" data-slot="tng-salsa-instrument" aria-label="SALSA instrument"></select>
          </label>
          <label class="tng-field">
            <span class="tng-label">Ion</span>
            <select class="studio-select tng-select" data-slot="tng-salsa-ion" aria-label="SALSA ion"></select>
          </label>
          <label class="tng-field">
            <span class="tng-label">Sightline Picker</span>
            <select class="studio-select tng-select" data-slot="tng-salsa-pick-mode" aria-label="Sightline selection mode">
              <option value="index">Ray Index</option>
              <option value="random">Random Ray</option>
              <option value="nearest">Nearest to Cutout</option>
            </select>
          </label>
          <label class="tng-field" data-slot="tng-salsa-index-wrap">
            <span class="tng-label">Ray Index</span>
            <input
              type="number"
              class="studio-input mono tng-input"
              data-slot="tng-salsa-ray-index"
              min="0"
              max="3999999"
              step="1"
              value="0"
              aria-label="SALSA sightline index"
            />
          </label>
          <div class="tng-salsa-actions">
            <button type="button" class="primary-btn tng-action-btn" data-action="tng-salsa-load">
              ${iconSvg('download', 13)}
              <span>Load SALSA Spectrum</span>
            </button>
          </div>
        </div>

        <div class="tng-salsa-local-row">
          <label class="tng-field tng-salsa-local-field">
            <span class="tng-label">Local SALSA HDF5</span>
            <input
              type="text"
              class="studio-input mono tng-input"
              data-slot="tng-salsa-local-path"
              placeholder="/path/to/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5"
              aria-label="Local SALSA HDF5 file path"
            />
          </label>
          <div class="tng-salsa-local-actions">
            <button type="button" class="mini-pill-btn" data-action="tng-salsa-local-inspect">Inspect</button>
            <button type="button" class="mini-pill-btn" data-action="tng-salsa-local-load">Load Local Ray</button>
          </div>
        </div>

        <div class="tng-salsa-archive-row" data-slot="tng-salsa-archive-row">
          <div class="tng-salsa-archive-left">
            <button
              type="button"
              class="mini-pill-btn tng-salsa-archive-btn"
              data-action="tng-salsa-download-archive"
              data-tooltip="Download full SALSA HDF5 archive into local SSD cache"
            >
              ${iconSvg('download', 12)}
              <span>Download HDF5 Archive</span>
            </button>
            <select
              class="studio-select tng-select tng-salsa-integral-select"
              data-slot="tng-salsa-integral-field"
              aria-label="SALSA line-of-sight integral product"
            ></select>
            <button
              type="button"
              class="mini-pill-btn tng-salsa-archive-btn"
              data-action="tng-salsa-download-integral"
              data-tooltip="Download line-of-sight Dispersion Measure (DM) or Faraday Rotation Measure (FRM) HDF5 file"
            >
              ${iconSvg('download', 12)}
              <span>Download DM/FRM</span>
            </button>
            <button
              type="button"
              class="mini-pill-btn tng-salsa-archive-btn"
              data-action="tng-salsa-browse-files"
              data-tooltip="List live hosted SALSA spectra and DM/FRM integral files from IllustrisTNG API"
            >
              ${iconSvg('search', 12)}
              <span>Browse Hosted Files</span>
            </button>
          </div>
          <div class="tng-salsa-export-group" data-slot="tng-salsa-export-group" role="group" aria-label="Export matched SALSA sightlines">
            <span class="tng-salsa-export-label">Export Sightlines</span>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="tng-salsa-export-csv"
              data-tooltip="Export matched sightlines as CSV"
            >CSV</button>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="tng-salsa-export-json"
              data-tooltip="Export matched sightlines and summary statistics as JSON"
            >JSON</button>
          </div>
        </div>

        <div class="tng-salsa-files-list" data-slot="tng-salsa-files-list" hidden></div>

        <div class="tng-salsa-archive-progress" data-slot="tng-salsa-archive-progress" aria-live="polite" hidden>
          <div class="tng-salsa-archive-progress-head">
            <span class="tng-salsa-archive-status mono" data-slot="tng-salsa-archive-status">Pending</span>
            <span class="tng-salsa-archive-bytes mono" data-slot="tng-salsa-archive-bytes">0 B downloaded</span>
          </div>
          <div
            class="tng-salsa-archive-track"
            data-slot="tng-salsa-archive-bar"
            role="progressbar"
            aria-label="HDF5 archive download progress"
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow="0"
          >
            <div class="tng-salsa-archive-fill" data-slot="tng-salsa-archive-bar-fill"></div>
          </div>
        </div>

        <div class="tng-status-box" data-slot="tng-salsa-status-box" role="status" aria-live="polite" hidden>
          <div class="tng-status-text mono" data-slot="tng-salsa-status-text"></div>
        </div>

        <div class="tng-cached-strip tng-salsa-cached-strip" data-slot="tng-salsa-cached-strip" hidden></div>
      </div>

      <div class="tng-section-card" data-slot="tng-direct-fetch">
        <div class="tng-card-head">
          <span class="tng-card-title">Direct Subhalo Cutout &amp; Merger Tree</span>
          <span class="tng-card-sub mono">Write-through SSD cache</span>
        </div>
        <div class="tng-direct-row">
          <label class="tng-field tng-subhalo-field">
            <span class="tng-label">Subhalo ID</span>
            <input
              type="number"
              class="studio-input mono tng-input"
              data-slot="tng-subhalo-id"
              min="0"
              max="100000000"
              step="1"
              placeholder="e.g. 488530 or 590218"
              aria-label="IllustrisTNG Subhalo ID"
            />
          </label>
          <label class="tng-field tng-preset-field">
            <span class="tng-label">Cutout Field Profile</span>
            <select class="studio-select tng-select" data-slot="tng-fields-preset" aria-label="Cutout field subset profile">
              <option value="cgm_minimal" selected>CGM Minimal (~3x smaller than Full)</option>
              <option value="mhd_metals">MHD + Metals (CGM Minimal + B-field)</option>
              <option value="standard">Standard (Gas + Stars + BH)</option>
              <option value="gas_only">Gas Only (All Gas + MHD)</option>
              <option value="full">Full All Fields (Gas + Stars + BH + DM)</option>
            </select>
          </label>
          <div class="tng-direct-actions">
            <button type="button" class="primary-btn tng-action-btn" data-action="tng-fetch-open">
              ${iconSvg('download', 13)}
              <span>Fetch &amp; Open Cutout</span>
            </button>
            <button type="button" class="mini-pill-btn tng-tree-btn" data-action="tng-fetch-tree" data-tooltip="Fetch &amp; cache SubLink Main Progenitor Branch (mpb.hdf5)">
              Fetch MPB Tree
            </button>
          </div>
        </div>

        <div class="tng-profile-hint mono" data-slot="tng-profile-hint">${escapeHtml(CUTOUT_PROFILE_HINTS.cgm_minimal)}</div>

        <div class="tng-status-box" data-slot="tng-status-box" role="status" aria-live="polite" hidden>
          <div class="tng-status-text mono" data-slot="tng-status-text"></div>
          <div class="tng-progress-track" data-slot="tng-progress-bar" aria-hidden="true" hidden>
            <div class="tng-progress-fill"></div>
          </div>
        </div>
      </div>

      <div class="tng-section-card tng-batch-card" data-slot="tng-batch-panel">
        <div class="tng-card-head">
          <span class="tng-card-title">Multi-Subhalo Batch Cutout Queue</span>
          <span class="tng-card-sub mono" data-slot="tng-batch-summary">0 queued, Sequential rate-safe prefetch</span>
        </div>
        <div class="tng-batch-controls">
          <input
            type="text"
            class="studio-input mono tng-input tng-batch-input"
            data-slot="tng-batch-ids"
            placeholder="Subhalo IDs (comma-separated, e.g. 488530, 590218, 472) or check search rows below"
            aria-label="Comma-separated Subhalo IDs for batch download"
          />
          <button type="button" class="mini-pill-btn" data-action="tng-batch-add">+ Queue IDs</button>
          <button type="button" class="primary-btn tng-batch-run-btn" data-action="tng-batch-run" disabled>
            ${iconSvg('download', 12)}
            <span>Fetch Batch (0)</span>
          </button>
          <button type="button" class="mini-pill-btn" data-action="tng-batch-clear" disabled>Clear</button>
        </div>
        <div class="tng-batch-progress" data-slot="tng-batch-progress" aria-hidden="true" hidden>
          <div class="tng-batch-progress-fill" data-slot="tng-batch-progress-fill"></div>
        </div>
        <div class="tng-batch-list" data-slot="tng-batch-list">
          <div class="tng-cached-empty">Queue multiple subhalos here (or select rows from Search Catalog) to prefetch cutouts sequentially using the selected Cutout Field Profile.</div>
        </div>
      </div>

      <div class="tng-section-card" data-slot="tng-search-panel">
        <div class="tng-card-head">
          <span class="tng-card-title">Multi-Category Subhalo Search Builder</span>
          <span class="tng-card-sub mono" data-slot="tng-search-count">${this.searchCategories.length} categories, ${this.searchFields.length} TNG Subfind fields</span>
        </div>

        <div class="tng-presets-strip" data-slot="tng-presets-strip" aria-label="Science search presets"></div>

        <div class="tng-builder-bar" data-slot="tng-builder-bar">
          <label class="tng-field">
            <span class="tng-label">Category</span>
            <select class="studio-select tng-select" data-slot="tng-filter-category" aria-label="Subhalo filter category"></select>
          </label>
          <label class="tng-field">
            <span class="tng-label">Subfind Field</span>
            <select class="studio-select tng-select" data-slot="tng-filter-field" aria-label="Subhalo filter field"></select>
          </label>
          <label class="tng-field" data-slot="tng-filter-min-wrap">
            <span class="tng-label" data-slot="tng-filter-min-label">Min</span>
            <input type="number" class="studio-input mono tng-num-input" data-slot="tng-filter-min" step="any" placeholder="Min" aria-label="Filter minimum value" />
          </label>
          <label class="tng-field" data-slot="tng-filter-max-wrap">
            <span class="tng-label" data-slot="tng-filter-max-label">Max</span>
            <input type="number" class="studio-input mono tng-num-input" data-slot="tng-filter-max" step="any" placeholder="Max" aria-label="Filter maximum value" />
          </label>
          <label class="tng-field" data-slot="tng-filter-bool-wrap" hidden>
            <span class="tng-label">Flag Value</span>
            <select class="studio-select tng-select" data-slot="tng-filter-bool" aria-label="Boolean flag value">
              <option value="1">Yes (1)</option>
              <option value="0">No (0)</option>
            </select>
          </label>
          <button type="button" class="mini-pill-btn tng-add-filter-btn" data-action="tng-add-filter" data-tooltip="Add or update filter chip">
            + Add Filter
          </button>
        </div>

        <div class="tng-chips-tray" data-slot="tng-active-chips" aria-label="Active search filters"></div>

        <div class="tng-search-toolbar">
          <div class="tng-toolbar-left">
            <select class="studio-select tng-select tng-sort-select" data-slot="tng-sort-field" aria-label="Sort results by field"></select>
            <button type="button" class="mini-pill-btn tng-sort-dir-btn" data-action="tng-sort-dir" aria-label="Sort direction: descending. Toggle sort direction" data-tooltip="Toggle sort direction">
              Desc
            </button>
            <button type="button" class="mini-pill-btn tng-cols-toggle-btn" data-action="tng-cols-toggle" aria-expanded="false" aria-controls="${escapeHtml(this.colsBarId)}" data-tooltip="Choose visible result columns">
              ${iconSvg('sliders', 12)}
              <span>Columns</span>
            </button>
          </div>
          <button type="button" class="primary-btn tng-search-btn" data-action="tng-search">
            ${iconSvg('search', 13)}
            <span>Search Catalog</span>
          </button>
        </div>

        <div id="${escapeHtml(this.colsBarId)}" class="tng-cols-bar" data-slot="tng-cols-bar" hidden></div>

        <div class="tng-table-wrap">
          <table class="tng-results-table" aria-label="IllustrisTNG catalog search results">
            <thead data-slot="tng-search-thead"></thead>
            <tbody data-slot="tng-search-tbody">
              <tr>
                <td colspan="7" class="tng-table-empty">Pick a science preset or add category filters, then click Search Catalog.</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="tng-pagination-bar" data-slot="tng-pagination-bar" hidden>
          <span class="mono" data-slot="tng-pagination-info">Showing 0 of 0</span>
          <div class="tng-pagination-actions">
            <button type="button" class="mini-pill-btn tng-page-btn" data-action="tng-page-prev">Prev</button>
            <button type="button" class="mini-pill-btn tng-page-btn" data-action="tng-page-next">Next</button>
          </div>
        </div>
      </div>

      <div class="tng-section-card tng-cache-card" data-slot="tng-cached-panel">
        <div class="tng-card-head">
          <span class="tng-card-title">Cached Local Cutouts (Offline Ready)</span>
          <div class="tng-card-head-right">
            <span class="tng-card-sub mono" data-slot="tng-cached-count">0 cutouts</span>
            <button type="button" class="hdf5-fs-pill" data-action="tng-refresh-cache" data-tooltip="Refresh cached cutouts list" aria-label="Refresh cached cutouts">
              ${iconSvg('refresh', 12)}
            </button>
          </div>
        </div>
        <div class="tng-cached-strip" data-slot="tng-cached-strip">
          <div class="tng-cached-empty">No TNG cutouts cached yet. Fetched cutouts are stored on SSD for instant offline reopen.</div>
        </div>
      </div>
    `;

    this.modeBarEl = this.el.querySelector('[data-slot="tng-load-mode-bar"]')!;
    this.directCutoutCardEl = this.el.querySelector('[data-slot="tng-direct-fetch"]')!;
    this.batchCardEl = this.el.querySelector('[data-slot="tng-batch-panel"]')!;
    this.searchCardEl = this.el.querySelector('[data-slot="tng-search-panel"]')!;
    this.cachedCardEl = this.el.querySelector('[data-slot="tng-cached-panel"]')!;
    this.salsaCardEl = this.el.querySelector('[data-slot="tng-salsa-panel"]')!;
    this.salsaInfoBtn = this.el.querySelector('[data-action="tng-salsa-info"]')!;
    this.salsaInfoPopoverEl = this.el.querySelector('[data-slot="tng-salsa-info-popover"]')!;
    this.salsaConfigSelect = this.el.querySelector('[data-slot="tng-salsa-config"]')!;
    this.salsaInstrumentSelect = this.el.querySelector('[data-slot="tng-salsa-instrument"]')!;
    this.salsaIonSelect = this.el.querySelector('[data-slot="tng-salsa-ion"]')!;
    this.salsaPickModeSelect = this.el.querySelector('[data-slot="tng-salsa-pick-mode"]')!;
    this.salsaRayIndexWrapEl = this.el.querySelector('[data-slot="tng-salsa-index-wrap"]')!;
    this.salsaRayIndexInput = this.el.querySelector('[data-slot="tng-salsa-ray-index"]')!;
    this.salsaLoadBtn = this.el.querySelector('[data-action="tng-salsa-load"]')!;
    this.salsaLocalPathInput = this.el.querySelector('[data-slot="tng-salsa-local-path"]')!;
    this.salsaLocalInspectBtn = this.el.querySelector('[data-action="tng-salsa-local-inspect"]')!;
    this.salsaLocalLoadBtn = this.el.querySelector('[data-action="tng-salsa-local-load"]')!;
    this.salsaDownloadArchiveBtn = this.el.querySelector('[data-action="tng-salsa-download-archive"]')!;
    this.salsaIntegralFieldSelect = this.el.querySelector('[data-slot="tng-salsa-integral-field"]')!;
    this.salsaDownloadIntegralBtn = this.el.querySelector('[data-action="tng-salsa-download-integral"]')!;
    this.salsaBrowseFilesBtn = this.el.querySelector('[data-action="tng-salsa-browse-files"]')!;
    this.salsaFilesListEl = this.el.querySelector('[data-slot="tng-salsa-files-list"]')!;
    this.salsaExportCsvBtn = this.el.querySelector('[data-action="tng-salsa-export-csv"]')!;
    this.salsaExportJsonBtn = this.el.querySelector('[data-action="tng-salsa-export-json"]')!;
    this.salsaArchiveProgressEl = this.el.querySelector('[data-slot="tng-salsa-archive-progress"]')!;
    this.salsaArchiveStatusEl = this.el.querySelector('[data-slot="tng-salsa-archive-status"]')!;
    this.salsaArchiveBytesEl = this.el.querySelector('[data-slot="tng-salsa-archive-bytes"]')!;
    this.salsaArchiveBarEl = this.el.querySelector('[data-slot="tng-salsa-archive-bar"]')!;
    this.salsaArchiveBarFillEl = this.el.querySelector('[data-slot="tng-salsa-archive-bar-fill"]')!;
    this.salsaStatusBoxEl = this.el.querySelector('[data-slot="tng-salsa-status-box"]')!;
    this.salsaStatusTextEl = this.el.querySelector('[data-slot="tng-salsa-status-text"]')!;
    this.salsaCachedCountEl = this.el.querySelector('[data-slot="tng-salsa-cached-count"]')!;
    this.salsaCachedStripEl = this.el.querySelector('[data-slot="tng-salsa-cached-strip"]')!;

    this.simSelect = this.el.querySelector('[data-slot="tng-sim-select"]')!;
    this.snapPresetSelect = this.el.querySelector('[data-slot="tng-snap-preset"]')!;
    this.snapNumInput = this.el.querySelector('[data-slot="tng-snap-num"]')!;
    this.apiKeyInput = this.el.querySelector('[data-slot="tng-api-key"]')!;
    this.toggleKeyVisBtn = this.el.querySelector('[data-action="tng-toggle-key-vis"]')!;
    this.verifyKeyBtn = this.el.querySelector('[data-action="tng-verify-key"]')!;
    this.clearKeyBtn = this.el.querySelector('[data-action="tng-clear-key"]')!;
    this.rememberKeyCheckbox = this.el.querySelector('[data-slot="tng-remember-key"]')!;
    this.serverKeyBadgeEl = this.el.querySelector('[data-slot="tng-server-key-badge"]')!;
    this.keyStatusEl = this.el.querySelector('[data-slot="tng-key-status"]')!;

    this.subhaloIdInput = this.el.querySelector('[data-slot="tng-subhalo-id"]')!;
    this.fieldsPresetSelect = this.el.querySelector('[data-slot="tng-fields-preset"]')!;
    this.profileHintEl = this.el.querySelector('[data-slot="tng-profile-hint"]')!;
    this.fetchOpenBtn = this.el.querySelector('[data-action="tng-fetch-open"]')!;
    this.fetchTreeBtn = this.el.querySelector('[data-action="tng-fetch-tree"]')!;
    this.statusBoxEl = this.el.querySelector('[data-slot="tng-status-box"]')!;
    this.statusTextEl = this.el.querySelector('[data-slot="tng-status-text"]')!;
    this.progressBarEl = this.el.querySelector('[data-slot="tng-progress-bar"]')!;

    this.batchIdsInput = this.el.querySelector('[data-slot="tng-batch-ids"]')!;
    this.batchAddBtn = this.el.querySelector('[data-action="tng-batch-add"]')!;
    this.batchRunBtn = this.el.querySelector('[data-action="tng-batch-run"]')!;
    this.batchClearBtn = this.el.querySelector('[data-action="tng-batch-clear"]')!;
    this.batchSummaryEl = this.el.querySelector('[data-slot="tng-batch-summary"]')!;
    this.batchProgressWrapEl = this.el.querySelector('[data-slot="tng-batch-progress"]')!;
    this.batchProgressFillEl = this.el.querySelector('[data-slot="tng-batch-progress-fill"]')!;
    this.batchListEl = this.el.querySelector('[data-slot="tng-batch-list"]')!;

    this.presetsStripEl = this.el.querySelector('[data-slot="tng-presets-strip"]')!;
    this.builderBarEl = this.el.querySelector('[data-slot="tng-builder-bar"]')!;
    this.filterCategorySelect = this.el.querySelector('[data-slot="tng-filter-category"]')!;
    this.filterFieldSelect = this.el.querySelector('[data-slot="tng-filter-field"]')!;
    this.filterMinWrapEl = this.el.querySelector('[data-slot="tng-filter-min-wrap"]')!;
    this.filterMaxWrapEl = this.el.querySelector('[data-slot="tng-filter-max-wrap"]')!;
    this.filterBoolWrapEl = this.el.querySelector('[data-slot="tng-filter-bool-wrap"]')!;
    this.filterMinLabelEl = this.el.querySelector('[data-slot="tng-filter-min-label"]')!;
    this.filterMaxLabelEl = this.el.querySelector('[data-slot="tng-filter-max-label"]')!;
    this.filterMinInput = this.el.querySelector('[data-slot="tng-filter-min"]')!;
    this.filterMaxInput = this.el.querySelector('[data-slot="tng-filter-max"]')!;
    this.filterBoolSelect = this.el.querySelector('[data-slot="tng-filter-bool"]')!;
    this.addFilterBtn = this.el.querySelector('[data-action="tng-add-filter"]')!;
    this.chipsTrayEl = this.el.querySelector('[data-slot="tng-active-chips"]')!;
    this.sortFieldSelect = this.el.querySelector('[data-slot="tng-sort-field"]')!;
    this.sortDirBtn = this.el.querySelector('[data-action="tng-sort-dir"]')!;
    this.colsToggleBtn = this.el.querySelector('[data-action="tng-cols-toggle"]')!;
    this.colsBarEl = this.el.querySelector('[data-slot="tng-cols-bar"]')!;
    this.searchBtn = this.el.querySelector('[data-action="tng-search"]')!;
    this.searchCountEl = this.el.querySelector('[data-slot="tng-search-count"]')!;
    this.searchTableHeadEl = this.el.querySelector('[data-slot="tng-search-thead"]')!;
    this.searchTableBodyEl = this.el.querySelector('[data-slot="tng-search-tbody"]')!;
    this.paginationBarEl = this.el.querySelector('[data-slot="tng-pagination-bar"]')!;
    this.paginationInfoEl = this.el.querySelector('[data-slot="tng-pagination-info"]')!;
    this.prevPageBtn = this.el.querySelector('[data-action="tng-page-prev"]')!;
    this.nextPageBtn = this.el.querySelector('[data-action="tng-page-next"]')!;

    this.cachedCountEl = this.el.querySelector('[data-slot="tng-cached-count"]')!;
    this.cachedStripEl = this.el.querySelector('[data-slot="tng-cached-strip"]')!;

    this.populateSimulationsSelect();
    this.populatePresetsSelect();
    this.populateSalsaControls();
    this.applyLoadMode();
    this.renderSciencePresets();
    this.populateSearchCatalogControls();
    this.renderActiveFilterChips();
    this.renderColumnsBar();
    this.renderSearchTableHeader();

    this.modeBarEl.querySelectorAll<HTMLButtonElement>('[data-tng-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.tngMode as TngLoadMode | undefined;
        if (!mode || mode === this.loadMode) return;
        uisfx.play('click');
        this.setLoadMode(mode);
      });
    });

    this.modeBarEl.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') {
        return;
      }
      const tabs = Array.from(
        this.modeBarEl.querySelectorAll<HTMLButtonElement>('[data-tng-mode]'),
      );
      if (tabs.length === 0) return;
      const currentIdx = tabs.findIndex(
        (t) => t === document.activeElement || t.dataset.tngMode === this.loadMode,
      );
      let nextIdx = currentIdx >= 0 ? currentIdx : 0;
      if (e.key === 'ArrowRight') nextIdx = (nextIdx + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') nextIdx = (nextIdx - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabs.length - 1;
      e.preventDefault();
      const nextTab = tabs[nextIdx];
      const nextMode = nextTab?.dataset.tngMode as TngLoadMode | undefined;
      if (nextTab && nextMode) {
        uisfx.play('click');
        this.setLoadMode(nextMode);
        nextTab.focus();
      }
    });

    this.simSelect.addEventListener('change', () => {
      this.populateSalsaConfigsForSelectedSim(true);
      this.populateSalsaIntegralFields();
      this.syncSalsaSelectionState();
    });

    this.salsaConfigSelect.addEventListener('change', () => {
      const cfgKey = this.salsaConfigSelect.value;
      const curSim = this.getSelectedSim();
      const targetSim = preferredSimulationForConfig(cfgKey, curSim, this.salsaCatalog.simulations);
      if (targetSim !== curSim && Array.from(this.simSelect.options).some((o) => o.value === targetSim)) {
        this.simSelect.value = targetSim;
        if (targetSim === 'TNG-Cluster' && this.getSelectedSnap() < 67) {
          this.snapNumInput.value = '99';
          this.snapPresetSelect.value = '99';
        }
        this.populateSalsaIntegralFields();
      }
      this.syncSalsaSelectionState();
    });

    this.salsaInstrumentSelect.addEventListener('change', () => {
      this.syncSalsaSelectionState();
    });

    this.salsaIonSelect.addEventListener('change', () => {
      this.syncSalsaSelectionState();
    });

    this.salsaLocalPathInput.addEventListener('input', () => {
      this.salsaLocalPathSelection = null;
    });

    this.salsaInfoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      uisfx.play('click');
      const nextHidden = !this.salsaInfoPopoverEl.hidden;
      this.salsaInfoPopoverEl.hidden = nextHidden;
      this.salsaInfoBtn.setAttribute('aria-expanded', String(!nextHidden));
    });

    this.salsaInfoPopoverEl.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    this.onDocClickBound = (e: MouseEvent) => {
      if (this.destroyed || this.salsaInfoPopoverEl.hidden) return;
      const target = e.target as Node | null;
      if (
        target &&
        (this.salsaInfoPopoverEl.contains(target) || this.salsaInfoBtn.contains(target))
      ) {
        return;
      }
      this.closeSalsaInfoPopover();
    };
    document.addEventListener('click', this.onDocClickBound);

    this.onDocKeyDownBound = (e: KeyboardEvent) => {
      if (this.destroyed) return;
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        this.isSalsaPopoverVisibleForInteraction() &&
        !hasOpenModalOverlay(this.getOwnOverlayScope())
      ) {
        consumeEscapeEvent(e);
        this.closeSalsaInfoPopover();
        this.salsaInfoBtn.focus();
      }
    };
    document.addEventListener('keydown', this.onDocKeyDownBound);

    this.salsaPickModeSelect.addEventListener('change', () => {
      this.salsaPickMode = (this.salsaPickModeSelect.value || 'index') as TngSightlinePickMode;
      this.salsaRayIndexWrapEl.hidden = this.salsaPickMode !== 'index';
    });

    this.salsaLoadBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.handleLoadSalsaSpectrum();
    });

    this.salsaLocalInspectBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.handleInspectLocalSalsa();
    });

    this.salsaLocalLoadBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.handleLoadLocalSalsa();
    });

    this.salsaDownloadArchiveBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.handleDownloadSalsaArchive();
    });

    this.salsaDownloadIntegralBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.handleDownloadSalsaIntegral();
    });

    this.salsaBrowseFilesBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.handleBrowseHostedSalsaFiles();
    });

    this.salsaExportCsvBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.handleExportSalsaSightlines('csv');
    });

    this.salsaExportJsonBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.handleExportSalsaSightlines('json');
    });

    this.snapPresetSelect.addEventListener('change', () => {
      const val = this.snapPresetSelect.value;
      if (val !== 'custom') {
        this.snapNumInput.value = val;
      }
      this.syncSalsaSelectionState();
    });

    this.snapNumInput.addEventListener('input', () => {
      const num = Number(this.snapNumInput.value);
      const match = this.presets.find((p) => p.snap === num);
      this.snapPresetSelect.value = match ? String(match.snap) : 'custom';
      this.syncSalsaSelectionState();
    });

    const syncApiKey = (normalizeInput: boolean) => {
      const raw = this.apiKeyInput.value;
      const cleaned = this.cleanApiKeyInput(raw);
      if (normalizeInput && raw !== cleaned && (cleaned.length > 0 || raw.trim().length === 0)) {
        this.apiKeyInput.value = cleaned;
      }
      setTngSessionApiKey(cleaned || raw, this.rememberKeyCheckbox.checked);
    };

    this.apiKeyInput.addEventListener('input', () => syncApiKey(false));
    this.apiKeyInput.addEventListener('change', () => syncApiKey(true));
    this.apiKeyInput.addEventListener('paste', () => {
      if (this.pasteSyncTimer !== null) {
        clearTimeout(this.pasteSyncTimer);
      }
      this.pasteSyncTimer = setTimeout(() => {
        this.pasteSyncTimer = null;
        if (!this.destroyed) syncApiKey(true);
      }, 0);
    });
    this.apiKeyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        syncApiKey(true);
        void this.verifyCurrentApiKey();
      }
    });

    this.rememberKeyCheckbox.addEventListener('change', () => {
      setTngRememberKeyLocally(this.rememberKeyCheckbox.checked);
      syncApiKey(false);
    });

    this.clearKeyBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.apiKeyInput.value = '';
      clearTngApiKey();
      this.setKeyStatus('Saved TNG API key cleared from browser storage.', 'info');
    });

    this.toggleKeyVisBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.keyVisible = !this.keyVisible;
      this.apiKeyInput.type = this.keyVisible ? 'text' : 'password';
      this.toggleKeyVisBtn.innerHTML = iconSvg(this.keyVisible ? 'eye-off' : 'eye', 14);
      this.toggleKeyVisBtn.setAttribute('aria-label', this.keyVisible ? 'Hide API key' : 'Show API key');
      this.toggleKeyVisBtn.setAttribute('aria-pressed', String(this.keyVisible));
    });

    this.verifyKeyBtn.addEventListener('click', () => {
      uisfx.play('click');
      syncApiKey(true);
      void this.verifyCurrentApiKey();
    });

    this.unsubApiKey = subscribeTngSessionApiKey((nextKey) => {
      if (this.destroyed) return;
      if (this.apiKeyInput.value !== nextKey) {
        this.apiKeyInput.value = nextKey;
      }
    });

    this.fetchOpenBtn.addEventListener('click', () => {
      uisfx.play('select');
      const rawId = this.subhaloIdInput.value.trim();
      const id = Number(rawId);
      if (!rawId || !Number.isInteger(id) || id < 0 || id > 100_000_000) {
        this.setStatus('Enter a valid Subhalo ID (0 to 100,000,000).', 'error');
        return;
      }
      void this.fetchAndOpenSubhalo(this.getSelectedSim(), this.getSelectedSnap(), id);
    });

    this.subhaloIdInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.fetchOpenBtn.click();
      }
    });

    this.fetchTreeBtn.addEventListener('click', () => {
      uisfx.play('click');
      const rawId = this.subhaloIdInput.value.trim();
      const id = Number(rawId);
      if (!rawId || !Number.isInteger(id) || id < 0 || id > 100_000_000) {
        this.setStatus('Enter a valid Subhalo ID before fetching its MPB merger tree.', 'error');
        return;
      }
      void this.fetchSubhaloTree(this.getSelectedSim(), this.getSelectedSnap(), id);
    });

    // Multi-Category Filter Builder listeners
    this.filterCategorySelect.addEventListener('change', () => {
      this.populateFieldsForCategory(this.filterCategorySelect.value);
    });

    this.filterFieldSelect.addEventListener('change', () => {
      this.syncBuilderInputsForField(this.filterFieldSelect.value);
    });

    this.addFilterBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.addOrUpdateFilterFromBuilder();
    });

    for (const inp of [this.filterMinInput, this.filterMaxInput]) {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.addOrUpdateFilterFromBuilder();
        }
      });
    }

    this.sortFieldSelect.addEventListener('change', () => {
      this.sortField = this.sortFieldSelect.value || 'mass_stars';
      if (this.searchRows.length > 0) {
        void this.runSearch(0);
      }
    });

    this.sortDirBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.sortDesc = !this.sortDesc;
      this.syncSortDirUi();
      if (this.searchRows.length > 0) {
        void this.runSearch(0);
      }
    });

    this.colsToggleBtn.addEventListener('click', () => {
      uisfx.play('click');
      const nextHidden = !this.colsBarEl.hidden;
      this.colsBarEl.hidden = nextHidden;
      this.colsToggleBtn.setAttribute('aria-expanded', String(!nextHidden));
    });

    this.searchBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.runSearch(0);
    });

    this.prevPageBtn.addEventListener('click', () => {
      if (this.pageOffset <= 0 || this.busy) return;
      uisfx.play('click');
      void this.runSearch(Math.max(0, this.pageOffset - this.pageLimit));
    });

    this.nextPageBtn.addEventListener('click', () => {
      if (this.busy || this.pageOffset + this.searchRows.length >= this.totalCount) return;
      uisfx.play('click');
      void this.runSearch(this.pageOffset + this.pageLimit);
    });

    this.fieldsPresetSelect.addEventListener('change', () => {
      const raw = this.fieldsPresetSelect.value || 'cgm_minimal';
      this.profileHintEl.textContent = Object.prototype.hasOwnProperty.call(CUTOUT_PROFILE_HINTS, raw)
        ? CUTOUT_PROFILE_HINTS[raw as TngCutoutProfile]
        : CUTOUT_PROFILE_HINTS.cgm_minimal;
    });

    this.batchAddBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.enqueueBatchIdsFromInput();
    });
    this.batchIdsInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.enqueueBatchIdsFromInput();
      }
    });
    this.batchRunBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.runBatchQueue();
    });
    this.batchClearBtn.addEventListener('click', () => {
      if (this.busy) return;
      uisfx.play('click');
      this.batchQueue = [];
      this.batchProgressWrapEl.hidden = true;
      this.renderBatchQueue();
      if (this.searchRows.length > 0) this.renderSearchRows();
    });

    this.el.querySelector('[data-action="tng-refresh-cache"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.refreshMetadata();
    });
  }

  private syncSortDirUi(): void {
    this.sortDirBtn.textContent = this.sortDesc ? 'Desc' : 'Asc';
    this.sortDirBtn.setAttribute(
      'aria-label',
      `Sort direction: ${this.sortDesc ? 'descending' : 'ascending'}. Toggle sort direction`,
    );
  }

  private renderSciencePresets(): void {
    this.presetsStripEl.innerHTML = '';
    const lbl = document.createElement('span');
    lbl.className = 'tng-presets-label';
    lbl.textContent = 'Presets:';
    this.presetsStripEl.appendChild(lbl);

    for (const preset of SCIENCE_SEARCH_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tng-preset-pill';
      const active = this.activePresetId === preset.id;
      if (active) {
        btn.classList.add('is-active');
      }
      btn.setAttribute('aria-pressed', String(active));
      btn.dataset.presetId = preset.id;
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        uisfx.play('select');
        this.applySciencePreset(preset);
      });
      this.presetsStripEl.appendChild(btn);
    }
  }

  private applySciencePreset(preset: ScienceSearchPreset): void {
    this.activePresetId = preset.id;
    this.activeFilters = preset.filters.map((f) => ({ ...f }));
    this.sortField = preset.orderField;
    this.sortDesc = preset.orderDesc;
    if (typeof preset.snap === 'number') {
      this.snapNumInput.value = String(preset.snap);
      const matched = this.presets.find((p) => p.snap === preset.snap);
      this.snapPresetSelect.value = matched ? String(matched.snap) : 'custom';
      this.syncSalsaSelectionState();
    }
    if (hasSelectOption(this.sortFieldSelect, this.sortField)) {
      this.sortFieldSelect.value = this.sortField;
    }
    this.syncSortDirUi();

    // Auto-enable relevant columns when presets filter on BH or metallicity
    if (preset.filters.some((f) => f.field === 'mass_bhs' || f.field === 'bhmass' || f.field === 'bhmdot')) {
      this.visibleOptionalCols.add('log_mbh');
    }
    if (preset.filters.some((f) => f.field === 'gasmetallicity')) {
      this.visibleOptionalCols.add('gasmetallicity');
    }
    if (preset.filters.some((f) => f.field === 'len_gas' || f.field === 'len_stars')) {
      this.visibleOptionalCols.add('counts');
    }
    if (preset.filters.some((f) => f.field === 'mass')) {
      this.visibleOptionalCols.add('log_mtot');
    }

    this.renderSciencePresets();
    this.renderActiveFilterChips();
    this.renderColumnsBar();
    this.renderSearchTableHeader();
    if (this.searchRows.length > 0) {
      this.renderSearchRows();
    }
  }

  private populateSearchCatalogControls(): void {
    const prevCat = this.filterCategorySelect.value || this.searchCategories[0]?.id || 'masses';
    this.filterCategorySelect.innerHTML = this.searchCategories
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label)}</option>`)
      .join('');
    if (this.searchCategories.some((c) => c.id === prevCat)) {
      this.filterCategorySelect.value = prevCat;
    }

    this.populateFieldsForCategory(this.filterCategorySelect.value);

    // Populate Sort By dropdown grouped by category
    const prevSort = this.sortField || 'mass_stars';
    const groupsHtml = this.searchCategories
      .map((cat) => {
        const catFields = this.searchFields.filter((f) => f.category === cat.id);
        if (catFields.length === 0) return '';
        return `<optgroup label="${escapeHtml(cat.label)}">${catFields
          .map((f) => `<option value="${escapeHtml(f.key)}">Sort: ${escapeHtml(f.short_label)}</option>`)
          .join('')}</optgroup>`;
      })
      .join('');
    this.sortFieldSelect.innerHTML = `
      ${groupsHtml}
      <optgroup label="Identifier">
        <option value="id">Sort: Subhalo ID</option>
      </optgroup>
    `;
    if (hasSelectOption(this.sortFieldSelect, prevSort)) {
      this.sortFieldSelect.value = prevSort;
    }
    this.syncSortDirUi();
  }

  private populateFieldsForCategory(categoryId: string): void {
    const fields = this.searchFields.filter((f) => f.category === categoryId);
    const prev = this.filterFieldSelect.value;
    this.filterFieldSelect.innerHTML = fields
      .map((f) => `<option value="${escapeHtml(f.key)}">${escapeHtml(f.label)} [${escapeHtml(f.unit)}]</option>`)
      .join('');
    if (fields.some((f) => f.key === prev)) {
      this.filterFieldSelect.value = prev;
    }
    this.syncBuilderInputsForField(this.filterFieldSelect.value);
  }

  private syncBuilderInputsForField(fieldKey: string): void {
    const spec = this.getFieldSpec(fieldKey);
    const existing = this.activeFilters.find((f) => f.field === fieldKey);
    const isBool = spec?.value_kind === 'bool';
    this.builderBarEl.classList.toggle('is-bool-field', isBool);
    this.filterMinWrapEl.hidden = isBool;
    this.filterMaxWrapEl.hidden = isBool;
    this.filterBoolWrapEl.hidden = !isBool;

    if (isBool) {
      this.filterBoolSelect.value = existing?.eq === '0' ? '0' : '1';
      return;
    }

    const unitText = spec?.unit ? ` (${spec.unit})` : '';
    this.filterMinLabelEl.innerHTML = `Min <span class="tng-builder-unit-hint">${escapeHtml(unitText)}</span>`;
    this.filterMaxLabelEl.innerHTML = `Max <span class="tng-builder-unit-hint">${escapeHtml(unitText)}</span>`;
    const step = spec?.value_kind === 'int' ? '1' : 'any';
    this.filterMinInput.step = step;
    this.filterMaxInput.step = step;
    this.filterMinInput.placeholder =
      spec?.default_min !== null && spec?.default_min !== undefined ? String(spec.default_min) : 'Min';
    this.filterMaxInput.placeholder =
      spec?.default_max !== null && spec?.default_max !== undefined ? String(spec.default_max) : 'Max';

    if (existing) {
      this.filterMinInput.value = existing.min !== undefined ? String(existing.min) : '';
      this.filterMaxInput.value = existing.max !== undefined ? String(existing.max) : '';
    } else {
      this.filterMinInput.value =
        spec?.default_min !== null && spec?.default_min !== undefined ? String(spec.default_min) : '';
      this.filterMaxInput.value =
        spec?.default_max !== null && spec?.default_max !== undefined ? String(spec.default_max) : '';
    }
  }

  private addOrUpdateFilterFromBuilder(): void {
    const fieldKey = this.filterFieldSelect.value;
    const spec = this.getFieldSpec(fieldKey);
    if (!spec) return;

    let nextFilter: TngSearchFilter;
    if (spec.value_kind === 'bool') {
      nextFilter = { field: fieldKey, eq: this.filterBoolSelect.value === '0' ? '0' : '1' };
    } else {
      const minVal = this.parseOptionalNum(this.filterMinInput);
      const maxVal = this.parseOptionalNum(this.filterMaxInput);
      if (minVal === undefined && maxVal === undefined) {
        this.setStatus(`Enter at least a Min or Max value for ${spec.short_label}.`, 'error');
        return;
      }
      if (minVal !== undefined && maxVal !== undefined && minVal > maxVal) {
        this.setStatus(`${spec.short_label}: Min (${minVal}) must be <= Max (${maxVal}).`, 'error');
        return;
      }
      nextFilter = { field: fieldKey };
      if (minVal !== undefined) nextFilter.min = minVal;
      if (maxVal !== undefined) nextFilter.max = maxVal;
    }

    const idx = this.activeFilters.findIndex((f) => f.field === fieldKey);
    if (idx >= 0) {
      this.activeFilters[idx] = nextFilter;
    } else {
      this.activeFilters.push(nextFilter);
    }
    this.activePresetId = null;
    this.renderSciencePresets();
    this.renderActiveFilterChips();
    this.renderSearchTableHeader();
    if (this.searchRows.length > 0) {
      this.renderSearchRows();
    }
  }

  private formatFilterChipHtml(filter: TngSearchFilter): string {
    const spec = this.getFieldSpec(filter.field);
    const labelHtml = formatSubfindLabelHtml(spec?.short_label ?? filter.field);
    if (spec?.value_kind === 'bool') {
      const valLabel = filter.eq === '0' ? 'No (0)' : 'Yes (1)';
      return `${labelHtml} = ${escapeHtml(valLabel)}`;
    }
    if (filter.eq !== undefined && filter.eq !== '') {
      return `${labelHtml} = ${escapeHtml(filter.eq)}`;
    }
    if (filter.min !== undefined && filter.max !== undefined) {
      return `${escapeHtml(String(filter.min))} &le; ${labelHtml} &le; ${escapeHtml(String(filter.max))}`;
    }
    if (filter.min !== undefined) {
      return `${labelHtml} &ge; ${escapeHtml(String(filter.min))}`;
    }
    if (filter.max !== undefined) {
      return `${labelHtml} &le; ${escapeHtml(String(filter.max))}`;
    }
    return labelHtml;
  }

  private renderActiveFilterChips(): void {
    this.chipsTrayEl.innerHTML = '';
    if (this.activeFilters.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'tng-chips-empty';
      empty.textContent = 'No active filters (will query top subhalos by sort order).';
      this.chipsTrayEl.appendChild(empty);
      return;
    }

    for (const filter of this.activeFilters) {
      const chip = document.createElement('span');
      chip.className = 'tng-filter-chip';
      chip.dataset.filterField = filter.field;

      const spec = this.getFieldSpec(filter.field);
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'tng-filter-chip-text';
      editBtn.dataset.tooltip = 'Click to edit this filter in the builder above';
      editBtn.setAttribute('aria-label', `Edit ${spec?.label ?? filter.field} filter`);
      editBtn.innerHTML = this.formatFilterChipHtml(filter);
      editBtn.addEventListener('click', () => {
        if (spec) {
          this.filterCategorySelect.value = spec.category;
          this.populateFieldsForCategory(spec.category);
          this.filterFieldSelect.value = spec.key;
          this.syncBuilderInputsForField(spec.key);
          if (spec.value_kind === 'bool') {
            this.filterBoolSelect.focus();
          } else {
            this.filterMinInput.focus();
          }
        }
      });

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'tng-filter-chip-rm';
      rmBtn.setAttribute('aria-label', `Remove ${filter.field} filter`);
      rmBtn.textContent = '×';
      rmBtn.addEventListener('click', () => {
        uisfx.play('click');
        this.activeFilters = this.activeFilters.filter((f) => f.field !== filter.field);
        this.activePresetId = null;
        this.renderSciencePresets();
        this.renderActiveFilterChips();
        this.renderSearchTableHeader();
        if (this.searchRows.length > 0) {
          this.renderSearchRows();
        }
      });

      chip.appendChild(editBtn);
      chip.appendChild(rmBtn);
      this.chipsTrayEl.appendChild(chip);
    }

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'tng-clear-chips-btn';
    clearBtn.textContent = 'Clear All';
    clearBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.activeFilters = [];
      this.activePresetId = null;
      this.renderSciencePresets();
      this.renderActiveFilterChips();
      this.renderSearchTableHeader();
      if (this.searchRows.length > 0) {
        this.renderSearchRows();
      }
    });
    this.chipsTrayEl.appendChild(clearBtn);
  }

  private renderColumnsBar(): void {
    this.colsBarEl.innerHTML = '';
    const title = document.createElement('span');
    title.className = 'tng-presets-label';
    title.textContent = 'Columns:';
    this.colsBarEl.appendChild(title);

    for (const col of OPTIONAL_COLUMNS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tng-col-chip';
      const isOn = this.visibleOptionalCols.has(col.id);
      if (isOn) {
        btn.classList.add('is-on');
      }
      btn.setAttribute('aria-pressed', String(isOn));
      btn.dataset.colId = col.id;
      btn.innerHTML = formatSubfindLabelHtml(col.label);
      btn.addEventListener('click', () => {
        uisfx.play('click');
        if (this.visibleOptionalCols.has(col.id)) {
          this.visibleOptionalCols.delete(col.id);
        } else {
          this.visibleOptionalCols.add(col.id);
        }
        this.renderColumnsBar();
        this.renderSearchTableHeader();
        this.renderSearchRows();
      });
      this.colsBarEl.appendChild(btn);
    }
  }

  private getExtraDisplayFieldKeys(): string[] {
    const standardCols = new Set([
      'mass_stars',
      'sfr',
      'mass',
      'mass_gas',
      'mass_bhs',
      'halfmassrad_stars',
      'vmax',
      'gasmetallicity',
      'len_gas',
      'len_stars',
      'grnr',
      'primary_flag',
    ]);
    const keys: string[] = [];
    for (const f of this.activeFilters) {
      if (!standardCols.has(f.field) && !keys.includes(f.field)) {
        keys.push(f.field);
      }
    }
    return keys.slice(0, 3);
  }

  private getActiveColumns(): Array<{ id: string; html: string }> {
    const cols: Array<{ id: string; html: string }> = [
      { id: 'select', html: 'Batch' },
      { id: 'id', html: 'SubhaloID' },
      { id: 'log_mstar', html: formatSubfindLabelHtml('log M*') },
      { id: 'sfr', html: 'SFR' },
    ];
    for (const opt of OPTIONAL_COLUMNS) {
      if (this.visibleOptionalCols.has(opt.id)) {
        cols.push({ id: opt.id, html: formatSubfindLabelHtml(opt.label) });
      }
    }
    for (const extraKey of this.getExtraDisplayFieldKeys()) {
      const spec = this.getFieldSpec(extraKey);
      cols.push({
        id: `extra:${extraKey}`,
        html: formatSubfindLabelHtml(spec?.short_label ?? extraKey),
      });
    }
    cols.push({ id: 'cache', html: 'Cache' });
    cols.push({ id: 'action', html: 'Action' });
    return cols;
  }

  private renderSearchTableHeader(): void {
    const cols = this.getActiveColumns();
    this.searchTableHeadEl.innerHTML = `<tr>${cols
      .map((c) => `<th${c.id === 'action' ? ' class="tng-col-act"' : ''}>${c.html}</th>`)
      .join('')}</tr>`;
  }

  private cleanApiKeyInput(raw: string): string {
    return cleanTngApiKey(raw);
  }

  private restoreSessionKey(): void {
    this.rememberKeyCheckbox.checked = isTngRememberKeyLocally();
    const saved = getTngSessionApiKey();
    if (saved) {
      this.apiKeyInput.value = saved;
    }
  }

  private populateSimulationsSelect(): void {
    const prev = this.simSelect.value || 'TNG50-1';
    const salsaSims = Array.isArray(this.salsaCatalog?.simulations)
      ? this.salsaCatalog.simulations
      : FALLBACK_SALSA_CATALOG.simulations;
    const selection = resolveSimulationSelectionForLoadMode(
      this.loadMode,
      this.simulations,
      salsaSims,
      prev,
    );

    const optHtml = (s: TngSimulationInfo) =>
      `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${s.box_size_mpc.toFixed(0)} Mpc)</option>`;

    const salsaOptHtml = (s: {
      name: string;
      spectra_file_count: number;
      integral_file_count: number;
    }) => {
      const intBit = s.integral_file_count > 0 ? ` + ${s.integral_file_count} DM/FRM` : '';
      return `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${s.spectra_file_count} spectra${intBit})</option>`;
    };

    if (selection.mode === 'spectra_only') {
      this.simSelect.innerHTML = `
        <optgroup label="IllustrisTNG SALSA Published Simulations (${salsaSims.length})">
          ${salsaSims.map(salsaOptHtml).join('')}
        </optgroup>
      `;
      this.simSelect.value = selection.selectedSim;
      return;
    }

    // In cutout_only and cutout_and_spectra modes, exclude spectra-only partner simulations
    // (Eagle100-1, Simba100-1) because subhalo search, merger tree, and cutout endpoints only
    // accept backend SUPPORTED_TNG_SIMULATIONS.
    const hydro = this.simulations.filter((s) => !s.is_dark);
    const dark = this.simulations.filter((s) => s.is_dark);

    this.simSelect.innerHTML = `
      <optgroup label="Full-Physics Hydrodynamic">
        ${hydro.map(optHtml).join('')}
      </optgroup>
      ${
        dark.length > 0
          ? `<optgroup label="Dark-Matter Only">${dark.map(optHtml).join('')}</optgroup>`
          : ''
      }
    `;
    this.simSelect.value = selection.selectedSim;
  }

  private populatePresetsSelect(): void {
    const currentSnap = Number(this.snapNumInput.value || 99);
    // Merge all 15 SALSA published epochs with any additional TNG presets
    const bySnap = new Map<number, TngRedshiftPreset>();
    for (const ep of this.salsaCatalog.redshifts) {
      bySnap.set(ep.tng_snapshot, {
        snap: ep.tng_snapshot,
        redshift: ep.redshift,
        label: `Snap ${ep.tng_snapshot} (z=${ep.z_tag})`,
      });
    }
    for (const p of this.presets) {
      if (!bySnap.has(p.snap)) {
        bySnap.set(p.snap, p);
      }
    }
    const merged = Array.from(bySnap.values()).sort((a, b) => b.snap - a.snap);

    this.snapPresetSelect.innerHTML = `
      ${merged
        .map((p) => `<option value="${p.snap}">${escapeHtml(p.label)}</option>`)
        .join('')}
      <option value="custom">Custom (0-99)</option>
    `;
    const matched = merged.find((p) => p.snap === currentSnap);
    this.snapPresetSelect.value = matched ? String(matched.snap) : 'custom';
  }

  private getSelectedSim(): string {
    return this.simSelect.value || 'TNG50-1';
  }

  private getSelectedSnap(): number {
    const n = Math.round(Number(this.snapNumInput.value));
    if (!Number.isFinite(n)) return 99;
    return Math.max(0, Math.min(99, n));
  }

  private getSessionApiKey(): string | undefined {
    const raw = this.apiKeyInput.value;
    const cleaned = this.cleanApiKeyInput(raw);
    if (cleaned) return cleaned;
    if (raw.trim().length > 0) return raw.trim();
    return getTngSessionApiKey();
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.fetchOpenBtn.disabled = busy;
    this.fetchTreeBtn.disabled = busy;
    this.searchBtn.disabled = busy;
    this.verifyKeyBtn.disabled = busy;
    this.batchAddBtn.disabled = busy;
    this.batchRunBtn.disabled = busy || this.batchQueue.length === 0;
    this.batchClearBtn.disabled = busy || this.batchQueue.length === 0;
    this.prevPageBtn.disabled = busy || this.pageOffset <= 0;
    this.nextPageBtn.disabled = busy || this.pageOffset + this.searchRows.length >= this.totalCount;
    this.salsaDownloadArchiveBtn.disabled = busy || this.archivePolling;
    const noIntegrals = this.getSupportedSalsaIntegralFields().length === 0;
    this.salsaIntegralFieldSelect.disabled = busy || this.archivePolling || noIntegrals;
    this.salsaDownloadIntegralBtn.disabled = busy || this.archivePolling || noIntegrals;
    this.salsaBrowseFilesBtn.disabled = busy;
    this.salsaExportCsvBtn.disabled = busy;
    this.salsaExportJsonBtn.disabled = busy;
  }

  private setKeyStatus(
    message: string,
    kind: 'info' | 'loading' | 'success' | 'error' = 'info',
  ): void {
    if (this.destroyed) return;
    this.keyStatusEl.hidden = false;
    this.keyStatusEl.dataset.statusKind = kind;
    this.keyStatusEl.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    this.keyStatusEl.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
    this.keyStatusEl.classList.toggle('is-success', kind === 'success');
    this.keyStatusEl.classList.toggle('is-error', kind === 'error');
    this.keyStatusEl.classList.toggle('is-loading', kind === 'loading');
    this.keyStatusEl.textContent = this.sanitizeDetailText(message, kind === 'error' ? 'Request failed' : '');
  }

  private async verifyCurrentApiKey(): Promise<void> {
    if (this.busy || this.destroyed) return;
    const raw = this.apiKeyInput.value;
    const cleaned = this.cleanApiKeyInput(raw);
    if (raw.trim().length > 0 && !cleaned) {
      this.setKeyStatus(
        'API key contains invalid characters. Paste the raw key from tng-project.org/users/profile/.',
        'error',
      );
      return;
    }
    if (cleaned && raw !== cleaned) {
      this.apiKeyInput.value = cleaned;
      setTngSessionApiKey(cleaned, this.rememberKeyCheckbox.checked);
    }

    this.setBusy(true);
    this.setKeyStatus('Testing API key against IllustrisTNG Web API...', 'loading');

    try {
      const res = await verifyTngApiKey(this.getSessionApiKey());
      if (this.destroyed) return;
      if (res.valid) {
        const prefix = res.key_source === 'server' ? 'Server key valid' : 'Key valid';
        const simWord = res.simulation_count === 1 ? 'simulation' : 'simulations';
        const samples =
          Array.isArray(res.sample_simulations) && res.sample_simulations.length > 0
            ? `: ${res.sample_simulations.slice(0, 5).join(', ')}${res.simulation_count > 5 ? ', ...' : ''}`
            : '';
        this.setKeyStatus(
          `${prefix} (${res.simulation_count} TNG ${simWord} accessible${samples}, ${formatLatency(res.elapsed_ms)})`,
          'success',
        );
      } else {
        const detail = this.sanitizeDetailText(
          res.detail || `API key rejected (HTTP ${res.status_code}).`,
          `API key rejected (HTTP ${res.status_code}).`,
        );
        this.setKeyStatus(detail, 'error');
      }
    } catch (err) {
      if (this.destroyed) return;
      this.setKeyStatus(this.formatSafeError(err), 'error');
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  private setStatus(
    message: string,
    kind: 'info' | 'loading' | 'success' | 'error' = 'info',
  ): void {
    if (this.destroyed) return;
    this.statusBoxEl.hidden = false;
    this.statusBoxEl.dataset.statusKind = kind;
    this.statusBoxEl.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    this.statusBoxEl.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
    this.statusBoxEl.classList.toggle('is-error', kind === 'error');
    this.statusBoxEl.classList.toggle('is-success', kind === 'success');
    this.statusTextEl.textContent = this.sanitizeDetailText(message, kind === 'error' ? 'Request failed' : '');
    this.progressBarEl.hidden = kind !== 'loading';
  }

  private parseOptionalNum(input: HTMLInputElement): number | undefined {
    const raw = input.value.trim();
    if (!raw) return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  }

  private async runSearch(offset = 0): Promise<void> {
    if (this.busy || this.destroyed) return;
    const sim = this.getSelectedSim();
    const snap = this.getSelectedSnap();
    const orderBy = `${this.sortDesc ? '-' : ''}${this.sortField || 'mass_stars'}`;

    this.setBusy(true);
    this.searchCountEl.textContent = 'Querying TNG API...';
    this.setStatus(`Searching ${sim} Snap ${snap} subhalos (${this.activeFilters.length} filters)...`, 'loading');

    try {
      const res = await searchTngSubhalos(
        {
          sim,
          snap,
          filters: this.activeFilters,
          limit: this.pageLimit,
          offset,
          order_by: orderBy,
        },
        this.getSessionApiKey(),
      );
      if (this.destroyed) return;
      const results = Array.isArray(res?.results) ? res.results : [];
      const count = typeof res?.count === 'number' && Number.isFinite(res.count) ? Math.max(0, res.count) : results.length;
      this.searchRows = results;
      this.totalCount = count;
      this.pageOffset = typeof res?.offset === 'number' && Number.isFinite(res.offset) ? Math.max(0, res.offset) : offset;
      this.searchCountEl.textContent = `${results.length} shown (${count.toLocaleString('en-US')} total), ${formatLatency(res?.elapsed_ms ?? 0)}`;
      this.renderSearchTableHeader();
      this.renderSearchRows();
      this.renderPagination();
      this.setStatus(
        `Found ${count.toLocaleString('en-US')} subhalos in ${sim} Snap ${snap} (${formatLatency(res?.elapsed_ms ?? 0)}).`,
        'success',
      );
    } catch (err) {
      if (this.destroyed) return;
      this.searchCountEl.textContent = 'Search failed';
      this.setStatus(this.formatSafeError(err), 'error');
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  private renderPagination(): void {
    if (this.totalCount === 0 || this.searchRows.length === 0) {
      this.paginationBarEl.hidden = true;
      return;
    }
    const start = this.pageOffset + 1;
    const end = this.pageOffset + this.searchRows.length;
    this.paginationBarEl.hidden = false;
    this.paginationInfoEl.textContent = `Showing ${start.toLocaleString('en-US')}-${end.toLocaleString('en-US')} of ${this.totalCount.toLocaleString('en-US')}`;
    this.prevPageBtn.disabled = this.busy || this.pageOffset <= 0;
    this.nextPageBtn.disabled = this.busy || end >= this.totalCount;
  }

  private syncSearchCacheFlags(): void {
    const cachedByKey = new Map<string, CachedTngCutout>();
    for (const c of this.cachedCutouts) {
      cachedByKey.set(`${c.sim}:${c.snap}:${c.subhalo_id}`, c);
    }
    for (const row of this.searchRows) {
      const hit = cachedByKey.get(`${row.sim}:${row.snap}:${row.id}`);
      row.cached = Boolean(hit);
      row.cached_preset = hit?.fields_preset ?? null;
    }
  }

  private renderSearchRows(): void {
    const cols = this.getActiveColumns();
    this.searchTableBodyEl.innerHTML = '';
    if (this.searchRows.length === 0) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="${cols.length}" class="tng-table-empty">No subhalos matched these filters. Try widening bounds or choosing another science preset.</td>`;
      this.searchTableBodyEl.appendChild(tr);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const row of this.searchRows) {
      const tr = document.createElement('tr');
      tr.dataset.tngSubhaloId = String(row.id);

      const cellsHtml = cols
        .map((col) => {
          if (col.id === 'select') {
            const checked = this.batchQueue.some(
              (b) => b.subhaloId === row.id && b.sim === row.sim && b.snap === row.snap,
            );
            return `<td class="tng-col-chk"><input type="checkbox" class="tng-batch-chk" data-action="tng-row-batch-chk" ${checked ? 'checked' : ''} aria-label="Queue Subhalo ${row.id} for batch download" /></td>`;
          }
          if (col.id === 'id') {
            return `<td class="mono tng-id-cell">${row.id}</td>`;
          }
          if (col.id === 'log_mstar') {
            const mstarText =
              row.log_mstar !== null
                ? formatMass(row.log_mstar)
                : row.mass_log_msun !== null
                  ? `${formatMass(row.mass_log_msun)} (tot)`
                  : 'N/A';
            return `<td class="mono">${escapeHtml(mstarText)}</td>`;
          }
          if (col.id === 'sfr') {
            return `<td class="mono">${escapeHtml(formatSfr(row.sfr))}</td>`;
          }
          if (col.id === 'log_mtot') {
            return `<td class="mono">${escapeHtml(formatMass(row.log_mtot ?? row.mass_log_msun))}</td>`;
          }
          if (col.id === 'log_mgas') {
            return `<td class="mono">${escapeHtml(formatMass(row.log_mgas))}</td>`;
          }
          if (col.id === 'log_mbh') {
            return `<td class="mono">${escapeHtml(formatMass(row.log_mbh))}</td>`;
          }
          if (col.id === 'halfmassrad_stars') {
            return `<td class="mono">${escapeHtml(formatNumericValue(row.halfmassrad_stars, 'float'))}</td>`;
          }
          if (col.id === 'vmax') {
            return `<td class="mono">${escapeHtml(formatNumericValue(row.vmax, 'float'))}</td>`;
          }
          if (col.id === 'gasmetallicity') {
            return `<td class="mono">${escapeHtml(formatNumericValue(row.gasmetallicity, 'float'))}</td>`;
          }
          if (col.id === 'counts') {
            const text =
              row.len_gas !== null && row.len_gas !== undefined
                ? `${formatCompactCount(row.len_gas)} / ${formatCompactCount(row.len_stars)}`
                : 'N/A';
            return `<td class="mono">${escapeHtml(text)}</td>`;
          }
          if (col.id === 'grnr') {
            return `<td class="mono">${row.grnr !== null && row.grnr !== undefined ? String(row.grnr) : 'N/A'}</td>`;
          }
          if (col.id.startsWith('extra:')) {
            const key = col.id.slice('extra:'.length);
            const spec = this.getFieldSpec(key);
            const val =
              row.extra_fields &&
              typeof row.extra_fields === 'object' &&
              Object.prototype.hasOwnProperty.call(row.extra_fields, key)
                ? row.extra_fields[key]
                : undefined;
            return `<td class="mono">${escapeHtml(formatNumericValue(val, spec?.value_kind))}</td>`;
          }
          if (col.id === 'cache') {
            if (!row.cached) {
              return `<td><span class="tng-cache-pill">API</span></td>`;
            }
            const tag = row.cached_preset === 'gas_only' ? 'SSD Gas' : 'SSD';
            return `<td><span class="tng-cache-pill is-hit">${tag}</span></td>`;
          }
          return `<td class="tng-col-act"><button type="button" class="hdf5-fs-inline-btn tng-row-open-btn" data-action="tng-row-open">Open</button></td>`;
        })
        .join('');

      tr.innerHTML = cellsHtml;
      tr.querySelector<HTMLInputElement>('[data-action="tng-row-batch-chk"]')?.addEventListener(
        'change',
        (ev) => {
          const chk = ev.currentTarget as HTMLInputElement;
          this.toggleBatchSubhalo(row.sim, row.snap, row.id, chk.checked);
        },
      );
      tr.querySelector<HTMLButtonElement>('[data-action="tng-row-open"]')?.addEventListener(
        'click',
        () => {
          uisfx.play('select');
          this.subhaloIdInput.value = String(row.id);
          // Since #1628 cached Standard and Gas Only cutouts no longer satisfy CGM Minimal; open them
          // instead of overwriting their stars, BHs or MagneticField with a smaller download
          const keepCached =
            (row.cached_preset === 'standard' || row.cached_preset === 'gas_only') &&
            this.fieldsPresetSelect.value === 'cgm_minimal';
          void this.fetchAndOpenSubhalo(
            row.sim,
            row.snap,
            row.id,
            keepCached ? (row.cached_preset as TngCutoutProfile) : undefined,
          );
        },
      );

      frag.appendChild(tr);
    }
    this.searchTableBodyEl.appendChild(frag);
  }

  private enqueueBatchIdsFromInput(): void {
    const raw = this.batchIdsInput.value.trim();
    if (!raw) return;
    const sim = this.getSelectedSim();
    const snap = this.getSelectedSnap();
    const tokens = raw.split(/[\s,;]+/).filter(Boolean);
    let added = 0;
    for (const tok of tokens) {
      const id = Number(tok);
      if (!Number.isInteger(id) || id < 0 || id > 100_000_000) continue;
      if (this.batchQueue.length >= 20) break;
      if (!this.batchQueue.some((b) => b.sim === sim && b.snap === snap && b.subhaloId === id)) {
        this.batchQueue.push({ subhaloId: id, sim, snap, status: 'queued', bytes: 0 });
        added += 1;
      }
    }
    if (added === 0) {
      this.setStatus('Enter valid Subhalo IDs (0 to 100,000,000), max 20 queued.', 'error');
      return;
    }
    this.batchIdsInput.value = '';
    this.renderBatchQueue();
    if (this.searchRows.length > 0) this.renderSearchRows();
  }

  private toggleBatchSubhalo(sim: string, snap: number, subhaloId: number, selected: boolean): void {
    if (selected) {
      if (
        this.batchQueue.length < 20 &&
        !this.batchQueue.some((b) => b.sim === sim && b.snap === snap && b.subhaloId === subhaloId)
      ) {
        this.batchQueue.push({ subhaloId, sim, snap, status: 'queued', bytes: 0 });
      }
    } else {
      this.batchQueue = this.batchQueue.filter(
        (b) => !(b.sim === sim && b.snap === snap && b.subhaloId === subhaloId),
      );
    }
    this.renderBatchQueue();
  }

  private renderBatchQueue(): void {
    const n = this.batchQueue.length;
    const done = this.batchQueue.filter(
      (b) => b.status === 'cached' || b.status === 'downloaded',
    ).length;
    const errs = this.batchQueue.filter((b) => b.status === 'error').length;
    const summaryParts = [`${n} queued`];
    if (done > 0) summaryParts.push(`${done} ready`);
    if (errs > 0) summaryParts.push(`${errs} failed`);
    summaryParts.push('Sequential rate-safe prefetch');
    this.batchSummaryEl.textContent = summaryParts.join(', ');

    const runLabel = this.batchRunBtn.querySelector('span');
    if (runLabel) runLabel.textContent = `Fetch Batch (${n})`;
    this.batchRunBtn.disabled = this.busy || n === 0;
    this.batchClearBtn.disabled = this.busy || n === 0;

    this.batchListEl.innerHTML = '';
    if (n === 0) {
      const empty = document.createElement('div');
      empty.className = 'tng-cached-empty';
      empty.textContent =
        'Queue multiple subhalos here (or select rows from Search Catalog) to prefetch cutouts sequentially using the selected Cutout Field Profile.';
      this.batchListEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of this.batchQueue) {
      const row = document.createElement('div');
      row.className = `tng-batch-item is-${item.status}`;
      const statusText =
        item.status === 'queued'
          ? 'Queued'
          : item.status === 'fetching'
            ? 'Fetching...'
            : item.status === 'cached'
              ? `SSD Hit (${formatBytes(item.bytes)})`
              : item.status === 'downloaded'
                ? `Saved (${formatBytes(item.bytes)})`
                : item.error || 'Failed';
      const shaBit = item.sha256Short
        ? `<span class="tng-sha-badge mono">sha:${escapeHtml(item.sha256Short)}</span>`
        : '';
      const loadBtn =
        (item.status === 'cached' || item.status === 'downloaded') && item.cutoutPath
          ? `<button type="button" class="hdf5-fs-inline-btn tng-row-open-btn" data-action="tng-batch-open">Load</button>`
          : '';
      row.innerHTML = `
        <div class="tng-batch-item-left">
          <span class="tng-cached-sim">${escapeHtml(item.sim)}</span>
          <span class="mono tng-cached-sub">Snap ${item.snap} / Sub ${item.subhaloId}</span>
          ${shaBit}
        </div>
        <div class="tng-batch-item-right">
          <span class="tng-batch-status mono is-${item.status}">${escapeHtml(statusText)}</span>
          ${loadBtn}
          <button type="button" class="tng-filter-chip-rm" data-action="tng-batch-rm" aria-label="Remove Subhalo ${item.subhaloId} from batch queue">×</button>
        </div>
      `;
      row.querySelector<HTMLButtonElement>('[data-action="tng-batch-rm"]')?.addEventListener(
        'click',
        () => {
          if (this.busy) return;
          this.toggleBatchSubhalo(item.sim, item.snap, item.subhaloId, false);
          if (this.searchRows.length > 0) this.renderSearchRows();
        },
      );
      row.querySelector<HTMLButtonElement>('[data-action="tng-batch-open"]')?.addEventListener(
        'click',
        () => {
          if (this.destroyed || !item.cutoutPath) return;
          uisfx.play('select');
          this.setStatus(
            `Opening ${item.sim} Snap ${item.snap} Subhalo ${item.subhaloId}...`,
            'loading',
          );
          void this.onOpenCutout({
            path: item.cutoutPath,
            sim: item.sim,
            snap: item.snap,
            subhaloId: item.subhaloId,
            meta: null,
            cached: true,
            bytes: item.bytes,
            elapsedMs: 1.0,
          }).catch((err) => {
            if (!this.destroyed) this.setStatus(this.formatSafeError(err), 'error');
          });
        },
      );
      frag.appendChild(row);
    }
    this.batchListEl.appendChild(frag);
  }

  private async runBatchQueue(): Promise<void> {
    if (this.busy || this.destroyed || this.batchQueue.length === 0) return;
    const profile = (this.fieldsPresetSelect.value || 'cgm_minimal') as TngCutoutProfile;
    this.setBusy(true);
    this.batchProgressWrapEl.hidden = false;
    this.batchProgressFillEl.style.width = '8%';

    // Group queued entries by (sim, snap) so /api/tng/batch-fetch handles each group cleanly
    const groups = new Map<string, BatchQueueEntry[]>();
    for (const entry of this.batchQueue) {
      entry.status = 'fetching';
      entry.error = undefined;
      const key = `${entry.sim}:${entry.snap}`;
      const list = groups.get(key) ?? [];
      list.push(entry);
      groups.set(key, list);
    }
    this.renderBatchQueue();
    this.setStatus(
      `Prefetching ${this.batchQueue.length} subhalos (${profile}) sequentially...`,
      'loading',
    );

    let completed = 0;
    let okCount = 0;
    let errCount = 0;
    const total = this.batchQueue.length;

    try {
      for (const entries of groups.values()) {
        if (this.destroyed) return;
        if (entries.length === 0) continue;
        const sim = entries[0].sim;
        const snap = entries[0].snap;
        const ids = entries.map((e) => e.subhaloId);
        const res = await batchFetchTngCutouts(
          { sim, snap, subhalo_ids: ids, cutout_profile: profile },
          this.getSessionApiKey(),
        );
        if (this.destroyed) return;
        const items = Array.isArray(res?.items) ? res.items : [];
        const byId = new Map(items.map((it) => [it.subhalo_id, it]));
        for (const entry of entries) {
          const r = byId.get(entry.subhaloId);
          if (r && r.status === 'ok') {
            entry.status = r.cached ? 'cached' : 'downloaded';
            entry.bytes = r.bytes;
            entry.cutoutPath = r.cutout_path;
            entry.sha256Short = r.sha256_short;
            okCount += 1;
          } else {
            entry.status = 'error';
            entry.error = this.sanitizeDetailText(r?.error || 'Cutout fetch failed', 'Cutout fetch failed');
            errCount += 1;
          }
          completed += 1;
        }
        const pct = Math.min(100, Math.round((completed / Math.max(1, total)) * 100));
        this.batchProgressFillEl.style.width = `${pct}%`;
        this.renderBatchQueue();
      }
      await this.refreshMetadata();
      if (this.destroyed) return;
      this.setStatus(
        `Batch prefetch finished (${profile}): ${okCount} ready, ${errCount} failed.`,
        errCount > 0 && okCount === 0 ? 'error' : 'success',
      );
    } catch (err) {
      if (this.destroyed) return;
      const msg = this.formatSafeError(err);
      for (const entry of this.batchQueue) {
        if (entry.status === 'fetching') {
          entry.status = 'error';
          entry.error = msg;
        }
      }
      this.renderBatchQueue();
      this.setStatus(msg, 'error');
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  private async fetchAndOpenSubhalo(
    sim: string,
    snap: number,
    subhaloId: number,
    presetOverride?: TngCutoutProfile,
    forceRefresh = false,
  ): Promise<void> {
    if (this.busy || this.destroyed) return;
    const preset =
      presetOverride ??
      ((this.fieldsPresetSelect.value || 'cgm_minimal') as TngCutoutProfile);

    this.setBusy(true);
    this.setStatus(
      forceRefresh
        ? `Re-fetching cutout.hdf5 (${preset}) for ${sim} Snap ${snap} Subhalo ${subhaloId}...`
        : `Fetching cutout.hdf5 (${preset}) for ${sim} Snap ${snap} Subhalo ${subhaloId}...`,
      'loading',
    );

    try {
      const res: TngFetchCutoutResponse = await fetchTngCutout(
        {
          sim,
          snap,
          subhalo_id: subhaloId,
          cutout_profile: preset,
          fields_preset: preset,
          force_refresh: forceRefresh,
          auto_open: true,
        },
        this.getSessionApiKey(),
      );
      if (this.destroyed) return;

      // cgm_minimal without GFM_Metals only comes from the mini-snapshot retry (#1628)
      const miniNote =
        res.fields_preset === 'cgm_minimal' && res.meta?.cutout_query && !res.meta.cutout_query.includes('GFM_Metals')
          ? ' Mini snapshot: solar-scaled metals, CLOUDY H I.'
          : '';
      const summary = res.cached
        ? `Loaded from SSD cache in ${formatLatency(res.elapsed_ms)} (${formatBytes(res.bytes)}).${miniNote} Opening in 3D...`
        : `Downloaded ${formatBytes(res.bytes)} (${res.fields_preset}) and cached on SSD in ${formatLatency(res.elapsed_ms)}.${miniNote} Opening in 3D...`;
      this.setStatus(summary, 'success');

      await this.refreshMetadata();
      if (this.destroyed) return;
      this.setActiveCutoutPos(res.sim, res.snap, res.meta?.pos_ckpc_h ?? null);
      await this.onOpenCutout({
        path: res.cutout_path,
        sim: res.sim,
        snap: res.snap,
        subhaloId: res.subhalo_id,
        meta: res.meta,
        cached: res.cached,
        bytes: res.bytes,
        elapsedMs: res.elapsed_ms,
      });
      if (this.destroyed) return;

      if (this.loadMode === 'cutout_and_spectra') {
        await this.fetchSalsaForSubhalo(res.sim, res.snap, res.meta?.pos_ckpc_h ?? null);
      }
    } catch (err) {
      if (this.destroyed) return;
      this.setStatus(this.formatSafeError(err), 'error');
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  private async fetchSubhaloTree(sim: string, snap: number, subhaloId: number): Promise<void> {
    if (this.busy || this.destroyed) return;
    this.setBusy(true);
    this.setStatus(
      `Fetching SubLink MPB tree (mpb.hdf5) for ${sim} Snap ${snap} Subhalo ${subhaloId}...`,
      'loading',
    );

    try {
      const res = await fetchTngTree(
        { sim, snap, subhalo_id: subhaloId },
        this.getSessionApiKey(),
      );
      if (this.destroyed) return;
      const summary = res.cached
        ? `MPB tree hit SSD cache in ${formatLatency(res.elapsed_ms)} (${formatBytes(res.bytes)}): ${res.mpb_path}`
        : `Downloaded SubLink MPB tree (${formatBytes(res.bytes)}) in ${formatLatency(res.elapsed_ms)} and cached on SSD.`;
      this.setStatus(summary, 'success');
      await this.refreshMetadata();
    } catch (err) {
      if (this.destroyed) return;
      this.setStatus(this.formatSafeError(err), 'error');
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  private renderCachedCutouts(): void {
    const n = this.cachedCutouts.length;
    const totalBytes = this.cachedTotalBytes || this.cachedCutouts.reduce((acc, c) => acc + (c.size_bytes || 0), 0);
    this.cachedCountEl.textContent =
      n > 0
        ? `${n} ${n === 1 ? 'cutout' : 'cutouts'}, ${formatBytes(totalBytes)}`
        : '0 cutouts';
    this.cachedStripEl.innerHTML = '';

    if (n === 0) {
      const empty = document.createElement('div');
      empty.className = 'tng-cached-empty';
      empty.textContent =
        'No TNG cutouts cached yet. Fetched cutouts are stored on SSD for instant offline reopen.';
      this.cachedStripEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of this.cachedCutouts) {
      const chip = document.createElement('div');
      chip.className = 'tng-cached-chip';
      chip.dataset.cachedSubhalo = `${item.sim}:${item.snap}:${item.subhalo_id}`;

      const mstarBit =
        item.meta && typeof item.meta.log_mstar === 'number'
          ? `, log M* ${item.meta.log_mstar.toFixed(2)}`
          : '';
      const mpbBadge = item.has_mpb ? `<span class="tng-mpb-badge">MPB</span>` : '';
      const shaText = item.sha256_short ?? item.meta?.sha256_short ?? null;
      const shaBadge = shaText
        ? `<span class="tng-sha-badge mono" data-tooltip="SHA-256 integrity fingerprint">sha:${escapeHtml(shaText)}</span>`
        : '';
      const presetInfo = presetBadgeMeta(
        item.fields_preset ?? item.meta?.fields_preset,
        item.sim,
        item.has_stars ?? item.meta?.has_stars,
      );
      const presetBadge = `<span class="tng-preset-badge ${presetInfo.cls}">${escapeHtml(presetInfo.label)}</span>`;
      const showRefetchStars =
        presetInfo.isGasOnly &&
        !item.sim.endsWith('-Dark') &&
        item.meta?.len_stars !== 0;
      const refetchBtnHtml = showRefetchStars
        ? `<button type="button" class="tng-refetch-stars-btn" data-action="tng-refetch-stars" data-tooltip="Re-fetch this cutout with Gas + Stars + BH (Standard preset)">Re-fetch w/ Stars</button>`
        : '';

      chip.innerHTML = `
        <div class="tng-cached-chip-meta">
          <span class="tng-cached-sim">${escapeHtml(item.sim)}</span>
          <span class="mono tng-cached-sub">Snap ${item.snap} / Sub ${item.subhalo_id}</span>
          ${presetBadge}
          ${mpbBadge}
          ${shaBadge}
        </div>
        <div class="tng-cached-chip-right">
          <span class="mono tng-cached-size">${escapeHtml(formatBytes(item.size_bytes))}${escapeHtml(mstarBit)}</span>
          ${refetchBtnHtml}
          <button type="button" class="hdf5-fs-inline-btn tng-row-open-btn" data-action="tng-open-cached">Load</button>
          <button type="button" class="tng-delete-cache-btn" data-action="tng-delete-cached" data-tooltip="Delete cached cutout from local SSD">Delete</button>
        </div>
      `;

      chip.querySelector<HTMLButtonElement>('[data-action="tng-refetch-stars"]')?.addEventListener(
        'click',
        () => {
          if (this.busy) return;
          uisfx.play('select');
          this.syncSimSnapSelectors(item.sim, item.snap);
          this.subhaloIdInput.value = String(item.subhalo_id);
          this.fieldsPresetSelect.value = 'standard';
          this.profileHintEl.textContent = CUTOUT_PROFILE_HINTS.standard;
          void this.fetchAndOpenSubhalo(item.sim, item.snap, item.subhalo_id, 'standard', true);
        },
      );

      const deleteBtn = chip.querySelector<HTMLButtonElement>('[data-action="tng-delete-cached"]');
      deleteBtn?.addEventListener(
        'click',
        () => {
          if (this.busy || this.destroyed || deleteBtn.disabled) return;
          uisfx.play('click');
          deleteBtn.disabled = true;
          void deleteTngCacheEntry(item.sim, item.snap, item.subhalo_id)
            .then(async (delRes) => {
              if (this.destroyed) return;
              this.setStatus(
                `Removed cached ${item.sim} Snap ${item.snap} Subhalo ${item.subhalo_id} (freed ${formatBytes(delRes.freed_bytes)}).`,
                'success',
              );
              await this.refreshMetadata();
            })
            .catch((err) => {
              if (this.destroyed) return;
              deleteBtn.disabled = false;
              this.setStatus(this.formatSafeError(err), 'error');
            });
        },
      );

      chip.querySelector<HTMLButtonElement>('[data-action="tng-open-cached"]')?.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          uisfx.play('select');
          this.setStatus(
            `Opening cached ${item.sim} Snap ${item.snap} Subhalo ${item.subhalo_id} from SSD...`,
            'loading',
          );
          this.syncSimSnapSelectors(item.sim, item.snap);
          this.setActiveCutoutPos(item.sim, item.snap, item.meta?.pos_ckpc_h ?? null);
          void this.onOpenCutout({
            path: item.path,
            sim: item.sim,
            snap: item.snap,
            subhaloId: item.subhalo_id,
            meta: item.meta,
            cached: true,
            bytes: item.size_bytes,
            elapsedMs: 1.0,
          })
            .then(async () => {
              if (this.destroyed) return;
              if (this.loadMode === 'cutout_and_spectra') {
                await this.fetchSalsaForSubhalo(
                  item.sim,
                  item.snap,
                  item.meta?.pos_ckpc_h ?? null,
                );
              }
            })
            .catch((err) => {
              if (!this.destroyed) this.setStatus(this.formatSafeError(err), 'error');
            });
        },
      );

      frag.appendChild(chip);
    }
    this.cachedStripEl.appendChild(frag);
  }

  // ============================================================================
  // TNG SALSA Spectra Phase 3 Controls & Handlers
  // ============================================================================

  setLoadMode(mode: TngLoadModeInput): void {
    const normalized = normalizeTngLoadMode(mode);
    this.loadMode = normalized;
    if (normalized === 'cutout_and_spectra') {
      this.salsaPickMode = 'nearest';
      this.salsaPickModeSelect.value = 'nearest';
      this.salsaRayIndexWrapEl.hidden = true;
    } else if (normalized === 'spectra_only' && this.salsaPickMode === 'nearest') {
      this.salsaPickMode = 'index';
      this.salsaPickModeSelect.value = 'index';
      this.salsaRayIndexWrapEl.hidden = false;
    }
    this.applyLoadMode();
  }

  getLoadMode(): TngLoadMode {
    return this.loadMode;
  }

  closeSalsaInfoPopover(): void {
    if (!this.salsaInfoPopoverEl.hidden) {
      this.salsaInfoPopoverEl.hidden = true;
      this.salsaInfoBtn.setAttribute('aria-expanded', 'false');
    }
  }

  dismissSalsaInfoPopover(): boolean {
    if (!this.isSalsaPopoverVisibleForInteraction()) return false;
    if (hasOpenModalOverlay(this.getOwnOverlayScope())) return false;
    this.closeSalsaInfoPopover();
    this.salsaInfoBtn.focus();
    return true;
  }

  private getOwnOverlayScope(): HTMLElement | null {
    const backdrop = this.el.closest<HTMLElement>(
      '.modal-backdrop, .vo-backdrop, .ion-zoom-backdrop, .palette-backdrop, .obs2d-ds9-overlay',
    );
    if (backdrop) return backdrop;
    const dialog = this.el.closest<HTMLElement>('[role="dialog"]');
    return dialog?.getAttribute('aria-modal') === 'true' ? dialog : null;
  }

  private isSalsaPopoverVisibleForInteraction(): boolean {
    if (this.destroyed || !this.salsaInfoPopoverEl || this.salsaInfoPopoverEl.hidden) return false;
    if (!this.el.isConnected) return false;
    const scope = this.getOwnOverlayScope();
    if (scope) {
      if (this.el.hidden) return false;
      if (scope.hidden || scope.getAttribute('aria-hidden') === 'true') return false;
      if (scope.classList.contains('modal-backdrop') && !scope.classList.contains('open')) return false;
    }
    return true;
  }

  private applyLoadMode(): void {
    this.modeBarEl.querySelectorAll<HTMLButtonElement>('[data-tng-mode]').forEach((btn) => {
      const active = btn.dataset.tngMode === this.loadMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
    });

    const isSpectraOnly = this.loadMode === 'spectra_only';
    const nearestOpt = this.salsaPickModeSelect.querySelector<HTMLOptionElement>(
      'option[value="nearest"]',
    );
    if (nearestOpt) {
      nearestOpt.disabled = isSpectraOnly;
      nearestOpt.hidden = isSpectraOnly;
    }
    if (isSpectraOnly && this.salsaPickModeSelect.value === 'nearest') {
      this.salsaPickMode = 'index';
      this.salsaPickModeSelect.value = 'index';
      this.salsaRayIndexWrapEl.hidden = false;
    }

    const showCutout = !isSpectraOnly;
    const showSalsa = this.loadMode !== 'cutout_only';

    this.salsaCardEl.hidden = !showSalsa;
    this.directCutoutCardEl.hidden = !showCutout;
    this.batchCardEl.hidden = this.loadMode !== 'cutout_only';
    this.searchCardEl.hidden = !showCutout;
    this.cachedCardEl.hidden = !showCutout;

    this.populateSimulationsSelect();
    this.populateSalsaConfigsForSelectedSim(true);
    this.populateSalsaIntegralFields();
    this.syncSalsaSelectionState();

    const fetchBtnSpan = this.fetchOpenBtn.querySelector('span');
    if (fetchBtnSpan) {
      fetchBtnSpan.textContent =
        this.loadMode === 'cutout_and_spectra'
          ? 'Fetch Cutout + SALSA'
          : 'Fetch & Open Cutout';
    }
  }

  private populateSalsaControls(): void {
    this.populateSimulationsSelect();
    this.populatePresetsSelect();
    this.populateSalsaConfigsForSelectedSim(false);
    this.populateSalsaIntegralFields();

    // Default to `idealized` + `OVI` which is hosted at z=0.0 across ALL 4 SALSA simulations
    // (TNG50-1, Eagle100-1, Simba100-1, TNG-Cluster), preventing out-of-the-box HTTP 404s.
    const prevInst = this.salsaInstrumentSelect.value || 'idealized';
    this.salsaInstrumentSelect.innerHTML = this.salsaCatalog.instruments
      .map((inst) => `<option value="${escapeHtml(inst.key)}">${escapeHtml(inst.label)}</option>`)
      .join('');
    if (this.salsaCatalog.instruments.some((i) => i.key === prevInst)) {
      this.salsaInstrumentSelect.value = prevInst;
    }

    const prevIon = this.salsaIonSelect.value || 'OVI';
    this.salsaIonSelect.innerHTML = this.salsaCatalog.ions
      .map(
        (ion) =>
          `<option value="${escapeHtml(ion.key)}">${escapeHtml(ion.label)} (${escapeHtml(ion.primary_line)})</option>`,
      )
      .join('');
    if (this.salsaCatalog.ions.some((i) => i.key === prevIon)) {
      this.salsaIonSelect.value = prevIon;
    }
  }

  private populateSalsaConfigsForSelectedSim(preferSimDefault = false): void {
    const simName = this.getSelectedSim();
    const simSpec = this.salsaCatalog.simulations.find((s) => s.name === simName);
    const allConfigs = this.salsaCatalog.sightline_configs;
    const prevCfg = this.salsaConfigSelect.value;

    // Expose ALL 3 published sightline configurations (n1000d2-fullbox, n2000d2-rndfullbox,
    // n50d2-rndzoomhalos) with clear simulation tags so zoom halos are always directly selectable.
    this.salsaConfigSelect.innerHTML = allConfigs
      .map((cfg) => {
        const supportingSims = this.salsaCatalog.simulations
          .filter((s) => s.sightline_configs.includes(cfg.key))
          .map((s) => s.name);
        const simTag =
          supportingSims.length === 1 && supportingSims[0] !== simName
            ? ` [${supportingSims[0]}]`
            : '';
        return `<option value="${escapeHtml(cfg.key)}">${escapeHtml(cfg.label)}${escapeHtml(simTag)}</option>`;
      })
      .join('');

    if (preferSimDefault && simSpec && simSpec.sightline_configs.length > 0) {
      if (simSpec.sightline_configs.includes(prevCfg)) {
        this.salsaConfigSelect.value = prevCfg;
      } else {
        this.salsaConfigSelect.value = simSpec.sightline_configs[0];
      }
      return;
    }

    if (allConfigs.some((c) => c.key === prevCfg)) {
      this.salsaConfigSelect.value = prevCfg;
    } else if (simSpec && simSpec.sightline_configs.length > 0) {
      this.salsaConfigSelect.value = simSpec.sightline_configs[0];
    }
  }

  private getSupportedSalsaIntegralFields() {
    return filterIntegralFieldsForSimulation(
      this.getSelectedSim(),
      this.salsaCatalog.integral_fields,
      this.salsaCatalog.simulations,
    );
  }

  private populateSalsaIntegralFields(): void {
    const supportedFields = this.getSupportedSalsaIntegralFields();
    const prev = this.salsaIntegralFieldSelect.value;

    if (supportedFields.length === 0) {
      this.salsaIntegralFieldSelect.innerHTML =
        '<option value="">No DM/FRM integrals for this sim</option>';
      this.salsaIntegralFieldSelect.value = '';
      this.salsaIntegralFieldSelect.disabled = true;
      this.salsaDownloadIntegralBtn.disabled = true;
      return;
    }

    this.salsaIntegralFieldSelect.innerHTML = supportedFields
      .map((f) => `<option value="${escapeHtml(f.key)}">${escapeHtml(f.label)}</option>`)
      .join('');

    if (supportedFields.some((f) => f.key === prev)) {
      this.salsaIntegralFieldSelect.value = prev;
    } else {
      this.salsaIntegralFieldSelect.value = supportedFields[0].key;
    }
    const disabled = this.busy || this.archivePolling;
    this.salsaIntegralFieldSelect.disabled = disabled;
    this.salsaDownloadIntegralBtn.disabled = disabled;
  }

  private getCurrentSalsaArchiveSelection(): SalsaArchiveSelection {
    return {
      sim: this.getSelectedSim(),
      snap: this.getSelectedSnap(),
      config: this.salsaConfigSelect.value || 'n1000d2-fullbox',
      instrument: this.salsaInstrumentSelect.value || 'idealized',
      ion: this.salsaIonSelect.value || 'OVI',
    };
  }

  private clearMatchedSightlines(): void {
    this.sightlineMatchEpoch += 1;
    this.lastMatchedSightlines = [];
    this.lastMatchedSightlinesContext = null;
  }

  private setActiveCutoutPos(
    sim: string,
    snap: number,
    pos: [number, number, number] | null,
  ): void {
    const valid =
      Array.isArray(pos) &&
      pos.length === 3 &&
      pos.every((v) => typeof v === 'number' && Number.isFinite(v));
    this.activeCutoutPos = valid
      ? { sim, snap, posCkpcH: [pos[0], pos[1], pos[2]] }
      : null;
    this.clearMatchedSightlines();
  }

  private syncSimSnapSelectors(sim: string, snap: number): void {
    let changed = false;
    if (
      this.simSelect.value !== sim &&
      Array.from(this.simSelect.options).some((o) => o.value === sim)
    ) {
      this.simSelect.value = sim;
      this.populateSalsaConfigsForSelectedSim(true);
      this.populateSalsaIntegralFields();
      changed = true;
    }
    if (this.snapNumInput.value !== String(snap)) {
      this.snapNumInput.value = String(snap);
      const matched = this.presets.find((p) => p.snap === snap);
      this.snapPresetSelect.value = matched ? String(matched.snap) : 'custom';
      changed = true;
    }
    if (changed) {
      this.syncSalsaSelectionState();
    }
  }

  private syncSalsaSelectionState(): void {
    const selection = this.getCurrentSalsaArchiveSelection();
    const key = salsaArchiveSelectionKey(selection);
    if (this.lastSalsaSelectionKey !== null && key !== this.lastSalsaSelectionKey) {
      if (
        this.salsaLocalPathSelection !== null &&
        shouldClearSalsaLocalPathOnSelectionChange(this.salsaLocalPathSelection, selection)
      ) {
        this.salsaLocalPathInput.value = '';
        this.salsaLocalPathSelection = null;
      }
      this.clearMatchedSightlines();
    }
    this.lastSalsaSelectionKey = key;

    if (
      this.lastMatchedSightlinesContext &&
      !matchesSalsaSightlineContext(this.lastMatchedSightlinesContext, {
        ...selection,
        subhaloPosCkpcH: resolveActiveCutoutPosForSelection(this.activeCutoutPos, selection),
      })
    ) {
      this.clearMatchedSightlines();
    }
  }

  private setSalsaStatus(message: string, kind: 'loading' | 'success' | 'error'): void {
    if (this.destroyed) return;
    this.salsaStatusBoxEl.hidden = false;
    this.salsaStatusBoxEl.dataset.status = kind;
    this.salsaStatusBoxEl.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    this.salsaStatusBoxEl.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
    this.salsaStatusTextEl.textContent = this.sanitizeDetailText(message, kind === 'error' ? 'Request failed' : '');
  }

  private async handleLoadSalsaSpectrum(): Promise<void> {
    if (this.busy || this.destroyed) return;
    const selection = this.getCurrentSalsaArchiveSelection();
    const { sim, snap, config, instrument, ion } = selection;
    const zTag = zTagForSalsaSnapshot(snap, this.salsaCatalog.redshifts);
    const pickMode = (this.salsaPickModeSelect.value || 'index') as TngSightlinePickMode;
    const localPath = resolveEffectiveSalsaLocalPath(
      this.salsaLocalPathInput.value,
      this.salsaLocalPathSelection,
      selection,
    );

    const resolved = resolveSalsaPickRequest({
      loadMode: this.loadMode,
      pickMode,
      rayIndexInput: this.salsaRayIndexInput.value,
      activeCutoutPosCkpcH: resolveActiveCutoutPosForSelection(this.activeCutoutPos, selection),
    });
    if (!resolved.ok || resolved.index === undefined) {
      this.setSalsaStatus(resolved.error ?? 'Invalid sightline selection.', 'error');
      return;
    }
    const indexVal = resolved.index;

    this.setBusy(true);
    this.setSalsaStatus(
      `Fetching SALSA ${sim} ${zTag ? `z=${zTag}` : `Snap ${snap}`} ${instrument} ${ion} (${String(indexVal)})...`,
      'loading',
    );
    try {
      const payload: TngSpectrumPayload = await fetchTngSpectrum(
        {
          sim,
          snap,
          z_tag: zTag,
          config,
          instrument,
          ion,
          index: indexVal,
          subhalo_pos_ckpc_h: resolved.subhaloPos,
          local_path: localPath,
        },
        this.getSessionApiKey(),
        { maxRetries: 2 },
      );
      if (this.destroyed) return;
      const firstLine = Array.isArray(payload?.lines) ? payload.lines[0] : undefined;
      const summaryBit = firstLine
        ? (() => {
            const s = formatSalsaLineSummary(firstLine);
            return `, ${s.ionLabel}: log N=${s.logNText}, EW=${s.ewText}`;
          })()
        : '';
      this.setSalsaStatus(
        `Loaded SALSA Ray #${payload.ray_index ?? '?'} (${payload.cache_hit ? 'SSD cache' : payload.source})${summaryBit}`,
        'success',
      );
      await this.refreshSalsaMetadata();
      if (this.destroyed) return;
      await this.onLoadSalsaSpectrum?.({
        mode: this.loadMode === 'cutout_and_spectra' ? 'cutout_and_spectra' : 'spectra_only',
        payload,
        sightlines: [],
      });
    } catch (err) {
      if (this.destroyed) return;
      this.setSalsaStatus(this.formatSafeError(err), 'error');
      if (err instanceof TngSpectraNotFoundError && Array.isArray(err.availableFiles) && err.availableFiles.length > 0) {
        this.renderSalsaHostedFiles(err.availableFiles, `Available hosted alternatives for ${sim}`);
      }
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  private async fetchSalsaForSubhalo(
    sim: string,
    snap: number,
    subhaloPos: [number, number, number] | null,
  ): Promise<void> {
    if (this.destroyed) return;
    const zTag = zTagForSalsaSnapshot(snap, this.salsaCatalog.redshifts);
    const config = this.salsaConfigSelect.value || 'n1000d2-fullbox';
    const instrument = this.salsaInstrumentSelect.value || 'idealized';
    const ion = this.salsaIonSelect.value || 'OVI';
    const targetSelection: SalsaArchiveSelection = { sim, snap, config, instrument, ion };
    const localPath = resolveEffectiveSalsaLocalPath(
      this.salsaLocalPathInput.value,
      this.salsaLocalPathSelection,
      targetSelection,
    );

    this.clearMatchedSightlines();
    const matchEpoch = this.sightlineMatchEpoch;

    let sightlines: TngSightlineEntry[] = [];
    let selectedIndex: number | 'random' | 'nearest' = 'random';

    if (subhaloPos) {
      const matchContext: SalsaSightlineMatchContext = {
        ...targetSelection,
        subhaloPosCkpcH: [subhaloPos[0], subhaloPos[1], subhaloPos[2]],
      };
      try {
        const slRes = await fetchTngSightlines(
          {
            sim,
            snap,
            z_tag: zTag,
            config,
            instrument,
            ion,
            subhalo_pos_ckpc_h: subhaloPos,
            max_b_kpc: 250,
            limit: 16,
            local_path: localPath,
          },
          this.getSessionApiKey(),
          { maxRetries: 2 },
        );
        if (this.destroyed || matchEpoch !== this.sightlineMatchEpoch) return;
        sightlines = Array.isArray(slRes?.sightlines) ? slRes.sightlines : [];
        this.lastMatchedSightlines = sightlines;
        this.lastMatchedSightlinesContext = matchContext;
        if (sightlines.length > 0) {
          selectedIndex = sightlines[0].ray_index;
        }
      } catch (err) {
        if (this.destroyed || matchEpoch !== this.sightlineMatchEpoch) return;
        this.setSalsaStatus(
          `Sightline geometry fallback: ${this.formatSafeError(err)}`,
          'error',
        );
      }
    } else if (this.salsaPickMode === 'index') {
      const idx = Number(this.salsaRayIndexInput.value.trim());
      if (Number.isInteger(idx) && idx >= 0) selectedIndex = idx;
    }

    try {
      const payload = await fetchTngSpectrum(
        {
          sim,
          snap,
          z_tag: zTag,
          config,
          instrument,
          ion,
          index: selectedIndex,
          subhalo_pos_ckpc_h: subhaloPos ?? undefined,
          local_path: localPath,
        },
        this.getSessionApiKey(),
        { maxRetries: 2 },
      );
      if (this.destroyed || matchEpoch !== this.sightlineMatchEpoch) return;
      this.setSalsaStatus(
        `Matched ${sightlines.length} SALSA rays, Pinned Ray #${payload.ray_index ?? '?'} (${instrument} ${ion})`,
        'success',
      );
      await this.onLoadSalsaSpectrum?.({
        mode: 'cutout_and_spectra',
        payload,
        sightlines,
      });
    } catch (err) {
      if (this.destroyed || matchEpoch !== this.sightlineMatchEpoch) return;
      this.setSalsaStatus(this.formatSafeError(err), 'error');
      if (err instanceof TngSpectraNotFoundError && Array.isArray(err.availableFiles) && err.availableFiles.length > 0) {
        this.renderSalsaHostedFiles(err.availableFiles, `Available hosted alternatives for ${sim}`);
      }
    }
  }

  private async handleInspectLocalSalsa(): Promise<void> {
    if (this.busy || this.destroyed) return;
    const path = this.salsaLocalPathInput.value.trim();
    if (!path) {
      this.setSalsaStatus('Enter a local SALSA HDF5 file path to inspect.', 'error');
      return;
    }
    this.setBusy(true);
    this.setSalsaStatus(`Inspecting ${path}...`, 'loading');
    try {
      const info = (await loadLocalTngSpectra({
        path,
        action: 'inspect',
      })) as TngSpectraInspectLocalResponse;
      if (this.destroyed) return;
      const lines = Array.isArray(info?.lineNames) ? info.lineNames.join(', ') : 'none';
      const count = typeof info?.count === 'number' ? info.count : '?';
      const sim = info?.simName ?? 'SALSA HDF5';
      const inst = info?.instrument ?? 'unknown';
      this.setSalsaStatus(
        `Inspected ${sim}, ${inst}, ${count} rays, Lines: ${lines}`,
        'success',
      );
    } catch (err) {
      if (this.destroyed) return;
      this.setSalsaStatus(this.formatSafeError(err), 'error');
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  private async handleLoadLocalSalsa(): Promise<void> {
    if (this.busy || this.destroyed) return;
    const path = this.salsaLocalPathInput.value.trim();
    if (!path) {
      this.setSalsaStatus('Enter a local SALSA HDF5 file path to load.', 'error');
      return;
    }
    const idx = Math.max(0, Math.floor(Number(this.salsaRayIndexInput.value) || 0));
    this.setBusy(true);
    this.setSalsaStatus(`Extracting Ray #${idx} from local HDF5...`, 'loading');
    try {
      const payload = (await loadLocalTngSpectra({
        path,
        action: 'extract',
        index: idx,
      })) as TngSpectrumPayload;
      if (this.destroyed) return;
      this.setSalsaStatus(
        `Loaded local SALSA Ray #${payload.ray_index ?? idx} (${payload.sim} ${payload.instrument})`,
        'success',
      );
      await this.onLoadSalsaSpectrum?.({
        mode: this.loadMode === 'cutout_and_spectra' ? 'cutout_and_spectra' : 'spectra_only',
        payload,
        sightlines: [],
      });
    } catch (err) {
      if (this.destroyed) return;
      this.setSalsaStatus(this.formatSafeError(err), 'error');
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  // ============================================================================
  // TNG SALSA Spectra Phase 4: Archive Download & Multi-Sightline Export
  // ============================================================================

  stopArchivePolling(): void {
    this.archivePollEpoch += 1;
    if (this.archivePollTimer !== null) {
      clearTimeout(this.archivePollTimer);
      this.archivePollTimer = null;
    }
    this.archivePolling = false;
    const noIntegrals = this.getSupportedSalsaIntegralFields().length === 0;
    if (this.salsaDownloadArchiveBtn) {
      this.salsaDownloadArchiveBtn.disabled = this.busy;
    }
    if (this.salsaIntegralFieldSelect) {
      this.salsaIntegralFieldSelect.disabled = this.busy || noIntegrals;
    }
    if (this.salsaDownloadIntegralBtn) {
      this.salsaDownloadIntegralBtn.disabled = this.busy || noIntegrals;
    }
  }

  private updateArchiveProgressUi(job: TngArchiveDownloadJob): void {
    const progress = formatArchiveProgress(job);
    this.salsaArchiveProgressEl.hidden = false;
    this.salsaArchiveProgressEl.dataset.status = job.status;
    this.salsaArchiveStatusEl.textContent = `${progress.statusLabel}, ${job.filename}`;
    this.salsaArchiveBytesEl.textContent = progress.bytesText;

    const pct = progress.percent;
    this.salsaArchiveBarFillEl.classList.toggle('is-indeterminate', pct === null && !progress.isTerminal);
    if (pct !== null) {
      this.salsaArchiveBarEl.setAttribute('aria-valuenow', String(pct));
      this.salsaArchiveBarFillEl.style.width = `${pct}%`;
    } else if (job.status === 'failed') {
      this.salsaArchiveBarEl.setAttribute('aria-valuenow', '0');
      this.salsaArchiveBarFillEl.style.width = '0%';
    } else {
      this.salsaArchiveBarEl.removeAttribute('aria-valuenow');
      this.salsaArchiveBarFillEl.style.width = '35%';
    }
  }

  private async handleDownloadSalsaArchive(): Promise<void> {
    if (this.busy || this.destroyed || this.archivePolling) return;
    const selection = this.getCurrentSalsaArchiveSelection();
    const { sim, snap, config, instrument, ion } = selection;
    const zTag = zTagForSalsaSnapshot(snap, this.salsaCatalog.redshifts);

    this.stopArchivePolling();
    const epoch = this.archivePollEpoch;
    this.archivePolling = true;
    this.salsaDownloadArchiveBtn.disabled = true;
    this.salsaIntegralFieldSelect.disabled = true;
    this.salsaDownloadIntegralBtn.disabled = true;
    this.setSalsaStatus(
      `Starting HDF5 archive download for ${sim} ${zTag ? `z=${zTag}` : `Snap ${snap}`} ${instrument} ${ion}...`,
      'loading',
    );

    try {
      const job = await startTngArchiveDownload(
        { sim, snap, z_tag: zTag, config, instrument, ion },
        this.getSessionApiKey(),
      );
      if (this.destroyed || epoch !== this.archivePollEpoch) return;
      this.updateArchiveProgressUi(job);

      if (job.status === 'completed') {
        this.finishArchiveDownload(job, selection);
        return;
      }
      if (job.status === 'failed') {
        this.stopArchivePolling();
        this.setSalsaStatus(this.sanitizeDetailText(job.error ?? '', 'Archive download failed.'), 'error');
        return;
      }

      this.updateActiveArchiveStatus(job);
      this.scheduleArchivePoll(job.job_id, epoch, selection);
    } catch (err) {
      if (this.destroyed || epoch !== this.archivePollEpoch) return;
      this.stopArchivePolling();
      this.setSalsaStatus(this.formatSafeError(err), 'error');
    }
  }

  private async handleDownloadSalsaIntegral(): Promise<void> {
    if (this.busy || this.destroyed || this.archivePolling) return;
    const sim = this.getSelectedSim();
    const supported = this.getSupportedSalsaIntegralFields();
    if (supported.length === 0) {
      this.setSalsaStatus(`No DM/FRM LOS integral archives are hosted for ${sim}.`, 'error');
      return;
    }
    const snap = this.getSelectedSnap();
    const zTag = zTagForSalsaSnapshot(snap, this.salsaCatalog.redshifts);
    const config = this.salsaConfigSelect.value || 'n1000d2-fullbox';
    const integralField = this.salsaIntegralFieldSelect.value || supported[0].key;

    this.stopArchivePolling();
    const epoch = this.archivePollEpoch;
    this.archivePolling = true;
    this.salsaDownloadArchiveBtn.disabled = true;
    this.salsaIntegralFieldSelect.disabled = true;
    this.salsaDownloadIntegralBtn.disabled = true;
    this.setSalsaStatus(
      `Starting ${integralField.toUpperCase()} LOS integral download for ${sim} ${zTag ? `z=${zTag}` : `Snap ${snap}`} (${config})...`,
      'loading',
    );

    try {
      const job = await startTngArchiveDownload(
        { sim, snap, z_tag: zTag, config, integral_field: integralField },
        this.getSessionApiKey(),
      );
      if (this.destroyed || epoch !== this.archivePollEpoch) return;
      this.updateArchiveProgressUi(job);

      if (job.status === 'completed') {
        this.finishArchiveDownload(job, null);
        return;
      }
      if (job.status === 'failed') {
        this.stopArchivePolling();
        this.setSalsaStatus(this.sanitizeDetailText(job.error ?? '', 'LOS integral download failed.'), 'error');
        return;
      }

      this.updateActiveArchiveStatus(job);
      this.scheduleArchivePoll(job.job_id, epoch, null);
    } catch (err) {
      if (this.destroyed || epoch !== this.archivePollEpoch) return;
      this.stopArchivePolling();
      this.setSalsaStatus(this.formatSafeError(err), 'error');
    }
  }

  private async handleBrowseHostedSalsaFiles(): Promise<void> {
    if (this.busy || this.destroyed) return;
    const sim = this.getSelectedSim();
    this.setBusy(true);
    this.setSalsaStatus(`Querying live hosted SALSA files for ${sim}...`, 'loading');
    try {
      const res = await fetchTngSpectraFiles(
        { sim, include_integrals: true, source: 'auto' },
        this.getSessionApiKey(),
        { maxRetries: 2 },
      );
      if (this.destroyed) return;
      const files = Array.isArray(res?.files) ? res.files : [];
      const totalFiles = typeof res?.total_files === 'number' ? res.total_files : files.length;
      this.renderSalsaHostedFiles(
        files,
        `${totalFiles} hosted SALSA files for ${res?.sim ?? sim}`,
      );
      this.setSalsaStatus(
        `Found ${totalFiles} hosted SALSA files for ${res?.sim ?? sim}. Click any entry to apply it.`,
        'success',
      );
    } catch (err) {
      if (this.destroyed) return;
      this.setSalsaStatus(this.formatSafeError(err), 'error');
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  private renderSalsaHostedFiles(files: TngSpectraFileEntry[], heading: string): void {
    this.salsaFilesListEl.innerHTML = '';
    if (!Array.isArray(files) || files.length === 0) {
      this.salsaFilesListEl.hidden = true;
      return;
    }
    this.salsaFilesListEl.hidden = false;

    const head = document.createElement('div');
    head.className = 'tng-salsa-files-head';
    head.innerHTML = `
      <span class="mono" data-slot="tng-salsa-files-heading">${escapeHtml(heading)}</span>
      <button type="button" class="mini-pill-btn" data-action="tng-salsa-files-close">Hide</button>
    `;
    const headingEl = head.querySelector<HTMLElement>('[data-slot="tng-salsa-files-heading"]');
    head.querySelector('[data-action="tng-salsa-files-close"]')?.addEventListener('click', () => {
      this.salsaFilesListEl.hidden = true;
    });
    this.salsaFilesListEl.appendChild(head);

    const filterInput = document.createElement('input');
    filterInput.type = 'search';
    filterInput.className = 'tng-salsa-files-filter mono';
    filterInput.placeholder = 'Filter by z, ion, instrument, config, or DM/FRM...';
    filterInput.setAttribute('aria-label', 'Filter hosted SALSA files');
    this.salsaFilesListEl.appendChild(filterInput);

    const list = document.createElement('div');
    list.className = 'tng-salsa-files-scroll';

    const renderRows = (query: string) => {
      list.innerHTML = '';
      const matched = filterSalsaHostedFiles(files, query);
      if (headingEl) {
        headingEl.textContent =
          query.trim().length > 0
            ? `${heading} (${matched.length} of ${files.length} shown)`
            : `${heading} (${files.length} shown)`;
      }
      if (matched.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'tng-salsa-files-empty mono';
        empty.textContent = `No hosted files match "${query.trim()}".`;
        list.appendChild(empty);
        return;
      }

      const frag = document.createDocumentFragment();
      for (const file of matched) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'tng-salsa-file-item mono';
        const label = file.is_integral
          ? `z=${file.z_tag}, ${file.config}, LOS ${file.ion.toUpperCase()} integral`
          : `z=${file.z_tag}, ${file.config}, ${file.instrument}, ${file.ion}`;
        const badge = file.cached_locally ? ' [SSD]' : '';
        row.textContent = `${label}${badge}`;
        row.dataset.tooltip = file.filename;
        row.addEventListener('click', () => {
          uisfx.play('select');
          if (Array.from(this.simSelect.options).some((o) => o.value === file.sim)) {
            this.simSelect.value = file.sim;
          }
          const snap = file.snapshot ?? snapForSalsaRedshift(file.z_tag, this.salsaCatalog.redshifts);
          if (snap !== null) {
            this.snapNumInput.value = String(snap);
            this.snapPresetSelect.value = hasSelectOption(this.snapPresetSelect, String(snap))
              ? String(snap)
              : 'custom';
          }
          this.populateSalsaConfigsForSelectedSim(false);
          if (Array.from(this.salsaConfigSelect.options).some((o) => o.value === file.config)) {
            this.salsaConfigSelect.value = file.config;
          }
          if (file.is_integral) {
            this.populateSalsaIntegralFields();
            if (Array.from(this.salsaIntegralFieldSelect.options).some((o) => o.value === file.ion)) {
              this.salsaIntegralFieldSelect.value = file.ion;
            }
            this.setSalsaStatus(
              `Selected ${file.filename}. Click Download DM/FRM to fetch this LOS integral archive.`,
              'success',
            );
          } else {
            if (Array.from(this.salsaInstrumentSelect.options).some((o) => o.value === file.instrument)) {
              this.salsaInstrumentSelect.value = file.instrument;
            }
            if (Array.from(this.salsaIonSelect.options).some((o) => o.value === file.ion)) {
              this.salsaIonSelect.value = file.ion;
            }
            this.setSalsaStatus(
              `Selected ${file.filename}. Click Load SALSA Spectrum to fetch.`,
              'success',
            );
          }
          this.syncSalsaSelectionState();
        });
        frag.appendChild(row);
      }
      list.appendChild(frag);
    };

    filterInput.addEventListener('input', () => {
      renderRows(filterInput.value);
    });
    filterInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (filterInput.value.length > 0) {
        filterInput.value = '';
        renderRows('');
      } else {
        this.salsaFilesListEl.hidden = true;
        this.salsaBrowseFilesBtn?.focus();
      }
    });

    renderRows('');
    this.salsaFilesListEl.appendChild(list);
  }

  private updateActiveArchiveStatus(job: TngArchiveDownloadJob): void {
    this.setSalsaStatus(
      job.status === 'pending'
        ? 'Queued HDF5 archive download...'
        : 'Downloading HDF5 archive...',
      'loading',
    );
  }

  private scheduleArchivePoll(
    jobId: string,
    epoch: number,
    requestedSelection: SalsaArchiveSelection | null,
  ): void {
    if (this.destroyed || epoch !== this.archivePollEpoch) return;
    if (this.archivePollTimer !== null) {
      clearTimeout(this.archivePollTimer);
      this.archivePollTimer = null;
    }
    this.archivePollTimer = setTimeout(() => {
      this.archivePollTimer = null;
      void this.pollArchiveJobOnce(jobId, epoch, requestedSelection);
    }, 750);
  }

  private async pollArchiveJobOnce(
    jobId: string,
    epoch: number,
    requestedSelection: SalsaArchiveSelection | null,
  ): Promise<void> {
    if (this.destroyed || epoch !== this.archivePollEpoch) return;
    try {
      const job = await pollTngArchiveDownload(jobId);
      if (this.destroyed || epoch !== this.archivePollEpoch) return;
      this.updateArchiveProgressUi(job);

      if (job.status === 'completed') {
        this.finishArchiveDownload(job, requestedSelection);
        return;
      }
      if (job.status === 'failed') {
        this.stopArchivePolling();
        this.setSalsaStatus(this.sanitizeDetailText(job.error ?? '', 'Archive download failed.'), 'error');
        return;
      }

      this.updateActiveArchiveStatus(job);
      this.scheduleArchivePoll(jobId, epoch, requestedSelection);
    } catch (err) {
      if (this.destroyed || epoch !== this.archivePollEpoch) return;
      this.stopArchivePolling();
      this.setSalsaStatus(this.formatSafeError(err), 'error');
    }
  }

  private finishArchiveDownload(
    job: TngArchiveDownloadJob,
    requestedSelection: SalsaArchiveSelection | null,
  ): void {
    this.stopArchivePolling();
    const currentSelection = this.getCurrentSalsaArchiveSelection();
    const populateLocalPath = shouldAutoPopulateSalsaLocalPath(
      job,
      requestedSelection,
      currentSelection,
    );
    if (populateLocalPath && job.local_path && requestedSelection) {
      this.salsaLocalPathInput.value = job.local_path;
      this.salsaLocalPathSelection = { ...requestedSelection };
    }
    const sourceTag = job.cache_hit ? 'SSD cache' : 'downloaded';
    const mismatchBit =
      job.local_path && !job.integral_field && !populateLocalPath
        ? ' (selection changed during download; local path left unchanged)'
        : '';
    this.setSalsaStatus(
      `Archive ready (${sourceTag}): ${job.filename} (${formatBytes(job.bytes_downloaded)})${mismatchBit}`,
      'success',
    );
    void this.refreshSalsaMetadata();
  }

  private triggerBrowserDownload(text: string, filename: string, contentType: string): void {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    const blob = new Blob([text], { type: contentType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    const timer = setTimeout(() => {
      this.revokeTimers.delete(timer);
      URL.revokeObjectURL(url);
    }, 1000);
    this.revokeTimers.set(timer, url);
  }

  private async handleExportSalsaSightlines(format: TngSightlineExportFormat): Promise<void> {
    if (this.busy || this.destroyed) return;
    const selection = this.getCurrentSalsaArchiveSelection();
    const { sim, snap, config, instrument, ion } = selection;
    const activeCutoutPosForSelection = resolveActiveCutoutPosForSelection(
      this.activeCutoutPos,
      selection,
    );
    const currentContext: SalsaSightlineMatchContext = {
      ...selection,
      subhaloPosCkpcH: activeCutoutPosForSelection,
    };
    const reusableSightlines = resolveReusableMatchedSightlines(
      this.lastMatchedSightlines,
      this.lastMatchedSightlinesContext,
      currentContext,
    );
    const localPath = resolveEffectiveSalsaLocalPath(
      this.salsaLocalPathInput.value,
      this.salsaLocalPathSelection,
      selection,
    );

    if (!reusableSightlines && !activeCutoutPosForSelection) {
      this.setSalsaStatus(
        this.activeCutoutPos
          ? `Active cutout belongs to ${this.activeCutoutPos.sim} Snap ${this.activeCutoutPos.snap}; switch back or load a cutout for ${sim} Snap ${snap} to export sightlines.`
          : 'Load a cutout or match sightlines first to export sightline tables.',
        'error',
      );
      return;
    }

    this.setBusy(true);
    this.setSalsaStatus(`Exporting SALSA sightlines as ${format.toUpperCase()}...`, 'loading');
    try {
      const result = await exportTngSightlines(
        reusableSightlines
          ? {
              format,
              sim,
              snap,
              config,
              sightlines: reusableSightlines,
            }
          : {
              format,
              sim,
              snap,
              config,
              instrument,
              ion,
              subhalo_pos_ckpc_h: activeCutoutPosForSelection ?? undefined,
              max_b_kpc: 250,
              limit: 32,
              local_path: localPath,
            },
        this.getSessionApiKey(),
      );
      if (this.destroyed) return;
      this.triggerBrowserDownload(result.text, result.filename, result.contentType);
      const countBit =
        result.json?.summary?.total_sightlines !== undefined
          ? ` (${result.json.summary.total_sightlines} sightlines)`
          : '';
      this.setSalsaStatus(
        `Exported ${format.toUpperCase()}${countBit}: ${result.filename}`,
        'success',
      );
    } catch (err) {
      if (this.destroyed) return;
      this.setSalsaStatus(this.formatSafeError(err), 'error');
    } finally {
      if (!this.destroyed) this.setBusy(false);
    }
  }

  private renderSalsaCachedList(): void {
    const n = this.salsaCachedEntries.length;
    this.salsaCachedCountEl.textContent = `${n} ${n === 1 ? 'cached ray' : 'cached rays'}`;
    this.salsaCachedStripEl.innerHTML = '';
    this.salsaCachedStripEl.hidden = n === 0;
    if (n === 0) return;

    const frag = document.createDocumentFragment();
    for (const item of this.salsaCachedEntries.slice(0, 8)) {
      const chip = document.createElement('div');
      chip.className = 'tng-cached-chip';
      chip.innerHTML = `
        <div class="tng-cached-chip-meta">
          <span class="tng-cached-sim">${escapeHtml(item.sim)}</span>
          <span class="mono tng-cached-sub">${escapeHtml(item.instrument)} / ${escapeHtml(item.ion)} / Ray #${escapeHtml(String(item.ray_index))}</span>
        </div>
        <div class="tng-cached-chip-right">
          <span class="mono tng-cached-size">${escapeHtml(formatBytes(item.size_bytes))}</span>
          <button type="button" class="hdf5-fs-inline-btn tng-row-open-btn" data-action="tng-open-salsa-cached">Load</button>
        </div>
      `;
      chip
        .querySelector<HTMLButtonElement>('[data-action="tng-open-salsa-cached"]')
        ?.addEventListener('click', () => {
          if (this.destroyed) return;
          uisfx.play('select');
          if (!hasSelectOption(this.simSelect, item.sim)) {
            this.setSalsaStatus(
              `Cached SALSA entry simulation "${item.sim}" is not available in the current selection.`,
              'error',
            );
            return;
          }
          this.simSelect.value = item.sim;
          this.populateSalsaConfigsForSelectedSim(false);
          this.populateSalsaIntegralFields();
          if (item.snap !== null) {
            this.snapNumInput.value = String(item.snap);
            this.snapPresetSelect.value = hasSelectOption(this.snapPresetSelect, String(item.snap))
              ? String(item.snap)
              : 'custom';
          }
          if (hasSelectOption(this.salsaConfigSelect, item.config)) {
            this.salsaConfigSelect.value = item.config;
          }
          if (hasSelectOption(this.salsaInstrumentSelect, item.instrument)) {
            this.salsaInstrumentSelect.value = item.instrument;
          }
          if (hasSelectOption(this.salsaIonSelect, item.ion)) {
            this.salsaIonSelect.value = item.ion;
          }
          this.salsaPickModeSelect.value = 'index';
          this.salsaRayIndexWrapEl.hidden = false;
          this.salsaRayIndexInput.value = String(item.ray_index);
          this.syncSalsaSelectionState();
          void this.handleLoadSalsaSpectrum();
        });
      frag.appendChild(chip);
    }
    this.salsaCachedStripEl.appendChild(frag);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.metadataReqSeq += 1;
    this.salsaMetadataReqSeq += 1;
    this.stopArchivePolling();
    if (this.pasteSyncTimer != null) {
      clearTimeout(this.pasteSyncTimer);
      this.pasteSyncTimer = null;
    }
    if (this.revokeTimers) {
      for (const [timer, url] of this.revokeTimers) {
        clearTimeout(timer);
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      }
      this.revokeTimers.clear();
    }
    if (this.apiKeyInput && this.keyVisible) {
      this.keyVisible = false;
      this.apiKeyInput.type = 'password';
      if (this.toggleKeyVisBtn) {
        this.toggleKeyVisBtn.innerHTML = iconSvg('eye', 14);
        this.toggleKeyVisBtn.setAttribute('aria-label', 'Show API key');
        this.toggleKeyVisBtn.setAttribute('aria-pressed', 'false');
      }
    }
    if (this.onDocClickBound) {
      document.removeEventListener('click', this.onDocClickBound);
      this.onDocClickBound = null;
    }
    if (this.onDocKeyDownBound) {
      document.removeEventListener('keydown', this.onDocKeyDownBound);
      this.onDocKeyDownBound = null;
    }
    this.unsubApiKey?.();
    this.unsubApiKey = null;
  }
}
