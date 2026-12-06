//! Dual-Engine msaexp JWST NIRSpec MSA Spectroscopy & Redshift Fitting Studio
//! (Brammer 2022, Zenodo, gbrammer/msaexp; Jakobsen et al. 2022, A&A, 661, A80;
//! Ferruit et al. 2022, A&A, 661, A81).
//!
//! Provides a self-contained, physically authentic native Rust JWST NIRSpec MSA
//! spectroscopy engine paired with canonical `run_msaexp.py` script export,
//! BibTeX citations, and a safe, cached, bounded-timeout local Python `msaexp`
//! bridge probe via `subprocess_probe`:
//!
//! - **JWST NIRSpec MSA Grating Dispersion & Wavelength-Dependent LSF `R(lambda)`**:
//!   PRISM/CLEAR (`0.60-5.30 um`), G140M/F100LP (`0.97-1.88 um`),
//!   G235M/F170LP (`1.66-3.17 um`), and G395M/F290LP (`2.87-5.27 um`) with
//!   compact-source shutter LSF scaling (`lsf_scale`).
//! - **2D MSA Trace Simulation & Horne (1986) 1D Optimal Extraction**:
//!   Synthesizes a 2D rectified cross-dispersion trace and performs inverse-variance
//!   optimal 1D spectral extraction (or ingests user-supplied 1D spectra).
//! - **Continuum + Emission-Line Spline/Gaussian Joint Template Fitting (`z = 0..15`)**:
//!   Jointly fits a smooth B-spline continuum (with IGM Gunn-Peterson Ly-alpha
//!   break attenuation) and LSF-convolved nebular emission lines (Ly-alpha, [OII],
//!   H-beta, [OIII]4959/5007, H-alpha, [NII], [SII], Pa-alpha) across `z_min..z_max`,
//!   yielding `z_spec`, normalized `p(z)` posterior, Balmer decrement `E(B-V)`, and
//!   a full emission-line flux / EW / SNR table.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Speed of light in `km/s`.
const C_KMS: f64 = 299_792.458;
/// Speed of light in `Angstrom/s` (used for f_nu [uJy] <-> f_lambda [erg/s/cm^2/A]).
const C_ANGSTROM_S: f64 = 2.997_924_58e18;
/// FWHM = 2 * sqrt(2 * ln 2) * sigma.
const FWHM_TO_SIGMA: f64 = 2.354_820_045_030_949_3;
/// Intrinsic Case B Balmer ratio H-alpha / H-beta (T_e = 10^4 K, n_e = 100 cm^-3).
const BALMER_INTRINSIC_HA_HB: f64 = 2.86;
/// CCM89 (R_V = 3.1) differential attenuation k(H-beta) - k(H-alpha) = 3.609 - 2.535.
const CCM89_K_HB_MINUS_K_HA: f64 = 1.074;

const MAX_PRESET_ID_LEN: usize = 64;
const MAX_CUSTOM_POINTS: usize = 4_096;
const MIN_CUSTOM_POINTS: usize = 16;
/// Wavelength domain of the `nirspec_lsf_r` model (um); custom pixels outside it are dropped.
const LSF_DOMAIN_UM: (f64, f64) = (0.55, 5.5);
/// Coarse redshift step in units of the narrowest line sigma in ln(lambda).
const COARSE_STEP_SIGMA: f64 = 1.0;
/// Hard cap on the coarse grid (bounds runtime; a warning is emitted when it binds).
const MAX_Z_GRID: usize = 40_000;
/// Maximum number of deepest coarse local minima refined on a fine sub-grid.
const MAX_REFINED_MINIMA: usize = 48;
/// Grid points in the adaptive posterior window around the best minimum.
const N_POSTERIOR_WINDOW: usize = 201;
/// The posterior window grows until both edges have at least this delta chi2.
const WINDOW_EDGE_DCHI2: f64 = 25.0;
/// Two solutions are distinct when separated by more than this many line sigmas.
const ALT_SEPARATION_SIGMA: f64 = 5.0;
/// A competing solution within this delta chi2 (3 sigma for one parameter) flags the fit as ambiguous.
const AMBIGUOUS_DCHI2: f64 = 9.0;
/// Coarse-grid points kept in the returned p(z) curve (per-bin minima).
const MAX_PZ_COARSE_POINTS: usize = 800;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, MsaexpBridgeStatus)>>> = OnceLock::new();

/// Parsed 1D JWST NIRSpec spectrum `(wave_um, flux_ujy, err_ujy)`.
pub type JwstSpectrum1D = (Vec<f64>, Vec<f64>, Vec<f64>);

/// Parse a JWST NIRSpec `x1d.fits` (`EXTRACT1D`) or `msaexp` `*_spec.fits` (`SPEC1D`)
/// binary FITS (or `.fits.gz`) payload into `(wave_um, flux_ujy, err_ujy)` vectors
/// ready for `msaexp_toolkit` template fitting.
pub fn parse_jwst_fits_spectrum(raw_bytes: &[u8]) -> Result<JwstSpectrum1D, String> {
    let parsed = crate::voigt_fit::parse_observed_spectrum(raw_bytes, Some("jwst_spec.fits"), None, None, None)?;
    let n = parsed.wave_obs_a.len().min(parsed.flux_raw.len());
    if n < MIN_CUSTOM_POINTS {
        return Err(format!(
            "JWST FITS spectrum has only {n} pixels (minimum {MIN_CUSTOM_POINTS})"
        ));
    }
    let mut wave_um = Vec::with_capacity(n);
    let mut flux_ujy = Vec::with_capacity(n);
    let mut err_ujy = Vec::with_capacity(n);
    for i in 0..n {
        let lam_a = parsed.wave_obs_a[i];
        let lam_um = lam_a * 1.0e-4;
        // Convert f_lambda [erg/s/cm^2/A] -> f_nu [uJy]: f_nu_ujy = f_lam * lam_A^2 / 2.99792458e-11
        let flam = parsed.flux_raw[i];
        let f_ujy = flam * (lam_a * lam_a) / 2.997_924_58e-11;
        let e_raw = parsed.flux_err.get(i).copied().unwrap_or(0.05);
        let e_ujy = if e_raw >= crate::voigt_fit::MASKED_FLUX_ERR * 0.5 {
            1.0e6
        } else {
            (e_raw * parsed.continuum.get(i).copied().unwrap_or(1.0).abs())
                * (lam_a * lam_a)
                / 2.997_924_58e-11
        };
        if lam_um.is_finite() && f_ujy.is_finite() && e_ujy.is_finite() {
            wave_um.push(lam_um);
            flux_ujy.push(f_ujy);
            err_ujy.push(e_ujy.max(1e-12));
        }
    }
    if wave_um.len() < MIN_CUSTOM_POINTS {
        return Err("JWST FITS spectrum yielded too few finite pixels".into());
    }
    Ok((wave_um, flux_ujy, err_ujy))
}

/// Parse a CSV / TSV / whitespace-delimited 1D JWST NIRSpec spectrum into
/// `(wave_um, flux_ujy, err_ujy)`.
///
/// Accepts 2-column `(wave, flux)` or 3+-column `(wave, flux, err, ...)` tables
/// with optional `#` comments and header rows (including HaloSight's own exported
/// `wave_um,flux_ujy,err_ujy,...` CSV). Wavelengths with median `> 100` are treated
/// as Angstroms and converted to microns; rows are sorted by ascending wavelength.
pub fn parse_jwst_csv_spectrum(text: &str) -> Result<JwstSpectrum1D, String> {
    let mut rows: Vec<(f64, f64, Option<f64>)> = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let tokens: Vec<&str> = if line.contains(',') {
            line.split(',').map(str::trim).filter(|s| !s.is_empty()).collect()
        } else {
            line.split_whitespace().collect()
        };
        if tokens.len() < 2 {
            continue;
        }
        let Ok(w) = tokens[0].parse::<f64>() else {
            continue; // skip header row
        };
        let Ok(f) = tokens[1].parse::<f64>() else {
            continue;
        };
        let e = tokens.get(2).and_then(|t| t.parse::<f64>().ok());
        if w.is_finite() && w > 0.0 && f.is_finite() {
            rows.push((w, f, e.filter(|v| v.is_finite() && *v > 0.0)));
        }
    }
    if rows.len() < MIN_CUSTOM_POINTS {
        return Err(format!(
            "CSV/ASCII spectrum has only {} valid numeric rows (minimum {MIN_CUSTOM_POINTS})",
            rows.len()
        ));
    }
    rows.sort_by(|a, b| a.0.total_cmp(&b.0));
    rows.dedup_by(|a, b| (a.0 - b.0).abs() <= 1e-12);
    if rows.len() < MIN_CUSTOM_POINTS {
        return Err(format!(
            "CSV/ASCII spectrum has only {} unique wavelength points (minimum {MIN_CUSTOM_POINTS})",
            rows.len()
        ));
    }
    if rows.len() > MAX_CUSTOM_POINTS {
        return Err(format!(
            "CSV/ASCII spectrum has {} points (maximum {MAX_CUSTOM_POINTS})",
            rows.len()
        ));
    }
    let median_w = rows[rows.len() / 2].0;
    let wave_scale = if median_w > 100.0 { 1.0e-4 } else { 1.0 };

    let mut wave_um = Vec::with_capacity(rows.len());
    let mut flux_ujy = Vec::with_capacity(rows.len());
    let mut err_ujy = Vec::with_capacity(rows.len());
    for (w, f, e_opt) in rows {
        let e = e_opt.unwrap_or_else(|| (f.abs() * 0.05).max(1e-3));
        wave_um.push(w * wave_scale);
        flux_ujy.push(f);
        err_ujy.push(e.max(1e-9));
    }
    Ok((wave_um, flux_ujy, err_ujy))
}

/// JWST NIRSpec MSA disperser / filter combination.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NirspecGrating {
    #[default]
    PrismClear,
    G140mF100lp,
    G235mF170lp,
    G395mF290lp,
}

impl NirspecGrating {
    /// Canonical STScI disperser/filter label.
    pub fn label(self) -> &'static str {
        match self {
            Self::PrismClear => "PRISM/CLEAR",
            Self::G140mF100lp => "G140M/F100LP",
            Self::G235mF170lp => "G235M/F170LP",
            Self::G395mF290lp => "G395M/F290LP",
        }
    }

    /// Canonical snake_case slug.
    pub fn slug(self) -> &'static str {
        match self {
            Self::PrismClear => "prism_clear",
            Self::G140mF100lp => "g140m_f100lp",
            Self::G235mF170lp => "g235m_f170lp",
            Self::G395mF290lp => "g395m_f290lp",
        }
    }

    /// Wavelength coverage `[lambda_min_um, lambda_max_um]` in microns.
    pub fn wave_bounds_um(self) -> (f64, f64) {
        match self {
            Self::PrismClear => (0.60, 5.30),
            Self::G140mF100lp => (0.97, 1.88),
            Self::G235mF170lp => (1.66, 3.17),
            Self::G395mF290lp => (2.87, 5.27),
        }
    }

    /// Native pixel count across the NIRSpec MSA detector for this disperser
    /// (~435 pixels for PRISM/CLEAR, ~1661 pixels for medium-resolution gratings).
    pub fn n_pixels(self) -> usize {
        match self {
            Self::PrismClear => 435,
            Self::G140mF100lp => 1661,
            Self::G235mF170lp => 1661,
            Self::G395mF290lp => 1661,
        }
    }

    /// Parse a grating identifier case-insensitively (e.g. `prism`, `PRISM/CLEAR`, `g235m`).
    pub fn from_str_loose(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "prism" | "prism_clear" | "prism/clear" | "prism-clear" => Some(Self::PrismClear),
            "g140m" | "g140m_f100lp" | "g140m/f100lp" | "g140m-f100lp" => Some(Self::G140mF100lp),
            "g235m" | "g235m_f170lp" | "g235m/f170lp" | "g235m-f170lp" => Some(Self::G235mF170lp),
            "g395m" | "g395m_f290lp" | "g395m/f290lp" | "g395m-f290lp" => Some(Self::G395mF290lp),
            _ => None,
        }
    }
}

/// Evaluate the wavelength-dependent JWST NIRSpec MSA spectral resolving power
/// `R(lambda) = lambda / FWHM_LSF(lambda)` for a given grating and compact-source
/// shutter scaling factor `lsf_scale` (`1.0` = uniform illumination STScI JDox
/// `jwst_nirspec_*_disp.fits` curve; `1.3-1.8` = compact point-source under-filling
/// the 0.20" MSA shutter).
///
/// Curves are linearly interpolated from the embedded STScI JWST NIRSpec dispersion
/// reference tables (`jwst_nirspec_prism_disp.fits`, `jwst_nirspec_g140m_disp.fits`,
/// `jwst_nirspec_g235m_disp.fits`, `jwst_nirspec_g395m_disp.fits`), identical to the
/// tables loaded by `gbrammer/msaexp` (`SpectrumSampler(...).spec["R"]`).
pub fn nirspec_lsf_r(grating: NirspecGrating, wave_um: f64, lsf_scale: f64) -> f64 {
    let table = match grating {
        NirspecGrating::PrismClear => crate::msaexp_disp_data::PRISM_DISP,
        NirspecGrating::G140mF100lp => crate::msaexp_disp_data::G140M_DISP,
        NirspecGrating::G235mF170lp => crate::msaexp_disp_data::G235M_DISP,
        NirspecGrating::G395mF290lp => crate::msaexp_disp_data::G395M_DISP,
    };
    let (r_base, _) = crate::msaexp_disp_data::interp_disp(table, wave_um);
    (r_base * lsf_scale).max(15.0)
}

/// Generate the native JWST NIRSpec MSA wavelength grid in microns for `grating`.
///
/// Uses the embedded STScI `DLDS(lambda)` dispersion curve for `PRISM/CLEAR`
/// (non-linear prism dispersion, 435 native pixels) and linear dispersion across
/// 1661 native pixels for the medium-resolution gratings (`G140M`, `G235M`, `G395M`).
pub fn nirspec_wave_grid_um(grating: NirspecGrating) -> Vec<f64> {
    let (wmin, wmax) = grating.wave_bounds_um();
    let n = grating.n_pixels();
    match grating {
        NirspecGrating::PrismClear => {
            // Non-linear PRISM dispersion: integrate STScI DLDS(lambda) [um/pix]
            let mut raw = Vec::with_capacity(n);
            let mut w = wmin;
            raw.push(w);
            for _ in 1..n {
                let (_, dlds) =
                    crate::msaexp_disp_data::interp_disp(crate::msaexp_disp_data::PRISM_DISP, w);
                w += dlds.max(0.002);
                raw.push(w);
            }
            let last = *raw.last().unwrap_or(&wmax);
            let span = (last - wmin).max(1e-6);
            raw.into_iter()
                .map(|val| wmin + (val - wmin) * (wmax - wmin) / span)
                .collect()
        }
        _ => {
            // Medium-resolution gratings have nearly linear dispersion in wavelength
            (0..n)
                .map(|i| wmin + (wmax - wmin) * (i as f64) / ((n - 1) as f64))
                .collect()
        }
    }
}

/// Canonical rest-frame nebular emission line definition.
#[derive(Debug, Clone, Copy)]
struct EmissionLineSpec {
    name: &'static str,
    label: &'static str,
    rest_wave_um: f64,
    /// Fiducial relative line luminosity (normalized to H-alpha = 1.0) for mock synthesis.
    fiducial_rel_flux: f64,
}

/// Extended vacuum rest-frame nebular emission-line catalog aligned with
/// `gbrammer/msaexp` (`msaexp/data/linelist.ecsv`) and NIST ASD vacuum wavelengths.
const N_LINES: usize = 32;

const EMISSION_LINES: [EmissionLineSpec; N_LINES] = [
    // Rest-UV
    EmissionLineSpec {
        name: "lya",
        label: "Ly-alpha",
        rest_wave_um: 0.121_567,
        fiducial_rel_flux: 0.45,
    },
    EmissionLineSpec {
        name: "civ_1549",
        label: "CIV 1549",
        rest_wave_um: 0.154_948,
        fiducial_rel_flux: 0.08,
    },
    EmissionLineSpec {
        name: "heii_1640",
        label: "HeII 1640",
        rest_wave_um: 0.164_039,
        fiducial_rel_flux: 0.04,
    },
    EmissionLineSpec {
        name: "oiii_1663",
        label: "OIII]1663",
        rest_wave_um: 0.166_585,
        fiducial_rel_flux: 0.03,
    },
    EmissionLineSpec {
        name: "ciii_1908",
        label: "CIII]1908",
        rest_wave_um: 0.190_873,
        fiducial_rel_flux: 0.12,
    },
    EmissionLineSpec {
        name: "mgii_2799",
        label: "MgII 2799",
        rest_wave_um: 0.279_994,
        fiducial_rel_flux: 0.06,
    },
    // Blue optical (Balmer series + [OII]/[NeIII]/[OIII]4363/HeI/HeII)
    EmissionLineSpec {
        name: "oii_3727",
        label: "[OII]3727",
        rest_wave_um: 0.372_848,
        fiducial_rel_flux: 0.42,
    },
    EmissionLineSpec {
        name: "neiii_3869",
        label: "[NeIII]3869",
        rest_wave_um: 0.386_986,
        fiducial_rel_flux: 0.14,
    },
    EmissionLineSpec {
        name: "hei_3889",
        label: "HeI+H8 3889",
        rest_wave_um: 0.388_975,
        fiducial_rel_flux: 0.05,
    },
    EmissionLineSpec {
        name: "hepsilon",
        label: "H-epsilon",
        rest_wave_um: 0.397_120,
        fiducial_rel_flux: 0.06,
    },
    EmissionLineSpec {
        name: "hdelta",
        label: "H-delta",
        rest_wave_um: 0.410_290,
        fiducial_rel_flux: 0.09,
    },
    EmissionLineSpec {
        name: "hgamma",
        label: "H-gamma",
        rest_wave_um: 0.434_168,
        fiducial_rel_flux: 0.16,
    },
    EmissionLineSpec {
        name: "oiii_4363",
        label: "[OIII]4363",
        rest_wave_um: 0.436_444,
        fiducial_rel_flux: 0.04,
    },
    EmissionLineSpec {
        name: "heii_4686",
        label: "HeII 4686",
        rest_wave_um: 0.468_687,
        fiducial_rel_flux: 0.02,
    },
    EmissionLineSpec {
        name: "hbeta",
        label: "H-beta",
        rest_wave_um: 0.486_268,
        fiducial_rel_flux: 0.35,
    },
    EmissionLineSpec {
        name: "oiii_4959",
        label: "[OIII]4959",
        rest_wave_um: 0.496_030,
        fiducial_rel_flux: 0.58,
    },
    EmissionLineSpec {
        name: "oiii_5007",
        label: "[OIII]5007",
        rest_wave_um: 0.500_824,
        fiducial_rel_flux: 1.72,
    },
    // Red optical
    EmissionLineSpec {
        name: "hei_5876",
        label: "HeI 5876",
        rest_wave_um: 0.587_725,
        fiducial_rel_flux: 0.04,
    },
    EmissionLineSpec {
        name: "oi_6300",
        label: "[OI]6300",
        rest_wave_um: 0.630_205,
        fiducial_rel_flux: 0.03,
    },
    EmissionLineSpec {
        name: "nii_6548",
        label: "[NII]6548",
        rest_wave_um: 0.654_986,
        fiducial_rel_flux: 0.06,
    },
    EmissionLineSpec {
        name: "halpha",
        label: "H-alpha",
        rest_wave_um: 0.656_461,
        fiducial_rel_flux: 1.00,
    },
    EmissionLineSpec {
        name: "nii_6583",
        label: "[NII]6583",
        rest_wave_um: 0.658_527,
        fiducial_rel_flux: 0.18,
    },
    // [SII] doublet as two lines (vacuum 6718.29 / 6732.67 A, NIST ASD), as in msaexp's line list;
    // the single 0.672548 um entry was the doublet mean labelled as 6716.
    EmissionLineSpec {
        name: "sii_6716",
        label: "[SII]6716",
        rest_wave_um: 0.671_829,
        fiducial_rel_flux: 0.08,
    },
    EmissionLineSpec {
        name: "sii_6731",
        label: "[SII]6731",
        rest_wave_um: 0.673_267,
        fiducial_rel_flux: 0.06,
    },
    EmissionLineSpec {
        name: "ariii_7136",
        label: "[ArIII]7136",
        rest_wave_um: 0.713_777,
        fiducial_rel_flux: 0.03,
    },
    // Rest-NIR ([SIII], HeI 10830, Paschen & Brackett series)
    EmissionLineSpec {
        name: "siii_9069",
        label: "[SIII]9069",
        rest_wave_um: 0.907_110,
        fiducial_rel_flux: 0.08,
    },
    EmissionLineSpec {
        name: "siii_9532",
        label: "[SIII]9532",
        rest_wave_um: 0.953_320,
        fiducial_rel_flux: 0.20,
    },
    EmissionLineSpec {
        name: "hei_10830",
        label: "HeI 10830",
        rest_wave_um: 1.083_330,
        fiducial_rel_flux: 0.10,
    },
    EmissionLineSpec {
        name: "pa_gamma",
        label: "Pa-gamma",
        rest_wave_um: 1.094_109,
        fiducial_rel_flux: 0.04,
    },
    EmissionLineSpec {
        name: "pa_beta",
        label: "Pa-beta",
        rest_wave_um: 1.282_159,
        fiducial_rel_flux: 0.08,
    },
    EmissionLineSpec {
        name: "pa_alpha",
        label: "Pa-alpha",
        rest_wave_um: 1.875_610,
        fiducial_rel_flux: 0.16,
    },
    EmissionLineSpec {
        name: "br_gamma",
        label: "Br-gamma",
        rest_wave_um: 2.166_120,
        fiducial_rel_flux: 0.02,
    },
];

/// Input request for `POST /api/toolkits/msaexp/run`.
#[derive(Debug, Clone, Serialize)]
pub struct MsaexpToolkitRequest {
    /// Preset identifier (`jades_gs_z14`, `gn_z11`, `glass_z7_oiii`, `ceers_z2_balmer`, `cosmos_z08_pa_alpha`, or `custom`).
    pub preset_id: String,
    /// JWST NIRSpec MSA grating / filter combination.
    pub grating: NirspecGrating,
    /// True redshift used when synthesizing a mock JWST NIRSpec MSA observation (`0.05..=15.0`).
    pub true_redshift: f64,
    /// Redshift grid lower bound for template fitting (`0.0..=14.9`).
    pub z_min: f64,
    /// Redshift grid upper bound for template fitting (`0.1..=15.0`).
    pub z_max: f64,
    /// Continuum signal-to-noise ratio per pixel in synthetic mode (`2.0..=200.0`).
    pub snr_continuum: f64,
    /// Continuum flux normalization in microJanskys (`0.05..=500.0`).
    pub continuum_ujy: f64,
    /// Emission-line equivalent width scale factor (`0.0..=10.0`; `1.0` = typical star-forming galaxy).
    pub line_strength: f64,
    /// Nebular dust reddening `E(B-V)` in magnitudes (`0.0..=2.0`) applied via CCM89 attenuation.
    pub dust_ebv: f64,
    /// Intrinsic nebular velocity dispersion `sigma_v` in `km/s` (`10.0..=600.0`).
    pub velocity_disp_kms: f64,
    /// Compact-source NIRSpec MSA LSF resolution scale (`0.5..=2.5`, default `1.3`).
    pub lsf_scale: f64,
    /// Number of continuum B-spline knots (`3..=12`, default `6`).
    pub n_spline: usize,
    /// Deterministic PRNG seed for reproducible mock observations.
    pub seed: u64,
    /// Optional custom 1D observed wavelength array in microns (overrides mock synthesis when provided).
    pub custom_wave_um: Option<Vec<f64>>,
    /// Optional custom 1D flux density array in microJanskys.
    pub custom_flux_ujy: Option<Vec<f64>>,
    /// Optional custom 1D 1-sigma flux uncertainty array in microJanskys.
    pub custom_err_ujy: Option<Vec<f64>>,
}

impl Default for MsaexpToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "glass_z7_oiii".to_string(),
            grating: NirspecGrating::PrismClear,
            true_redshift: 7.20,
            z_min: 0.1,
            z_max: 15.0,
            snr_continuum: 18.0,
            continuum_ujy: 0.45,
            line_strength: 1.6,
            dust_ebv: 0.12,
            velocity_disp_kms: 85.0,
            lsf_scale: 1.3,
            n_spline: 6,
            seed: 42,
            custom_wave_um: None,
            custom_flux_ujy: None,
            custom_err_ujy: None,
        }
    }
}

impl<'de> Deserialize<'de> for MsaexpToolkitRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize)]
        struct RawMsaexpToolkitRequest {
            preset_id: Option<String>,
            grating: Option<NirspecGrating>,
            true_redshift: Option<f64>,
            z_min: Option<f64>,
            z_max: Option<f64>,
            snr_continuum: Option<f64>,
            continuum_ujy: Option<f64>,
            line_strength: Option<f64>,
            dust_ebv: Option<f64>,
            velocity_disp_kms: Option<f64>,
            lsf_scale: Option<f64>,
            n_spline: Option<usize>,
            seed: Option<u64>,
            custom_wave_um: Option<Vec<f64>>,
            custom_flux_ujy: Option<Vec<f64>>,
            custom_err_ujy: Option<Vec<f64>>,
        }

        let raw = RawMsaexpToolkitRequest::deserialize(deserializer)?;
        let mut req = match raw.preset_id.as_deref() {
            Some(id) => match msaexp_preset_request(id) {
                Ok(preset) => preset,
                Err(_) => Self {
                    preset_id: id.to_string(),
                    ..Default::default()
                },
            },
            None => Self::default(),
        };

        if let Some(v) = raw.grating {
            req.grating = v;
        }
        if let Some(v) = raw.true_redshift {
            req.true_redshift = v;
        }
        if let Some(v) = raw.z_min {
            req.z_min = v;
        }
        if let Some(v) = raw.z_max {
            req.z_max = v;
        }
        if let Some(v) = raw.snr_continuum {
            req.snr_continuum = v;
        }
        if let Some(v) = raw.continuum_ujy {
            req.continuum_ujy = v;
        }
        if let Some(v) = raw.line_strength {
            req.line_strength = v;
        }
        if let Some(v) = raw.dust_ebv {
            req.dust_ebv = v;
        }
        if let Some(v) = raw.velocity_disp_kms {
            req.velocity_disp_kms = v;
        }
        if let Some(v) = raw.lsf_scale {
            req.lsf_scale = v;
        }
        if let Some(v) = raw.n_spline {
            req.n_spline = v;
        }
        if let Some(v) = raw.seed {
            req.seed = v;
        }
        if raw.custom_wave_um.is_some() {
            req.custom_wave_um = raw.custom_wave_um;
        }
        if raw.custom_flux_ujy.is_some() {
            req.custom_flux_ujy = raw.custom_flux_ujy;
        }
        if raw.custom_err_ujy.is_some() {
            req.custom_err_ujy = raw.custom_err_ujy;
        }
        Ok(req)
    }
}

/// Canonical curated msaexp JWST NIRSpec MSA preset IDs.
pub const MSAEXP_PRESET_IDS: &[&str] = &[
    "glass_z7_oiii",
    "jades_gs_z14",
    "gn_z11",
    "ceers_z2_balmer",
    "cosmos_z08_pa_alpha",
];

/// Resolve a curated msaexp preset ID into a fully populated [`MsaexpToolkitRequest`].
pub fn msaexp_preset_request(preset_id: &str) -> Result<MsaexpToolkitRequest, String> {
    match preset_id.trim().to_ascii_lowercase().as_str() {
        "glass_z7_oiii" => Ok(MsaexpToolkitRequest::default()),
        "jades_gs_z14" => Ok(MsaexpToolkitRequest {
            preset_id: "jades_gs_z14".to_string(),
            grating: NirspecGrating::PrismClear,
            true_redshift: 14.32,
            z_min: 6.0,
            z_max: 15.0,
            snr_continuum: 14.0,
            continuum_ujy: 0.25,
            line_strength: 0.6,
            dust_ebv: 0.04,
            velocity_disp_kms: 70.0,
            lsf_scale: 1.3,
            n_spline: 5,
            seed: 14,
            ..Default::default()
        }),
        "gn_z11" => Ok(MsaexpToolkitRequest {
            preset_id: "gn_z11".to_string(),
            grating: NirspecGrating::PrismClear,
            true_redshift: 10.60,
            z_min: 4.0,
            z_max: 15.0,
            snr_continuum: 20.0,
            continuum_ujy: 0.60,
            line_strength: 0.9,
            dust_ebv: 0.05,
            velocity_disp_kms: 90.0,
            lsf_scale: 1.3,
            n_spline: 6,
            seed: 11,
            ..Default::default()
        }),
        "ceers_z2_balmer" => Ok(MsaexpToolkitRequest {
            preset_id: "ceers_z2_balmer".to_string(),
            grating: NirspecGrating::G235mF170lp,
            true_redshift: 2.55,
            z_min: 1.5,
            z_max: 3.5,
            snr_continuum: 25.0,
            continuum_ujy: 1.20,
            line_strength: 2.0,
            dust_ebv: 0.35,
            velocity_disp_kms: 95.0,
            lsf_scale: 1.2,
            n_spline: 5,
            seed: 23,
            ..Default::default()
        }),
        "cosmos_z08_pa_alpha" => Ok(MsaexpToolkitRequest {
            preset_id: "cosmos_z08_pa_alpha".to_string(),
            grating: NirspecGrating::G395mF290lp,
            true_redshift: 0.85,
            z_min: 0.2,
            z_max: 2.0,
            snr_continuum: 28.0,
            continuum_ujy: 2.40,
            line_strength: 2.2,
            dust_ebv: 0.65,
            velocity_disp_kms: 110.0,
            lsf_scale: 1.15,
            n_spline: 5,
            seed: 85,
            ..Default::default()
        }),
        other => Err(format!(
            "Unknown msaexp preset '{other}'. Valid presets: {}",
            MSAEXP_PRESET_IDS.join(", ")
        )),
    }
}

/// Single wavelength sample of the 1D optimally extracted spectrum and best-fit model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MsaexpSpectrumPoint {
    pub wave_um: f64,
    pub flux_ujy: f64,
    pub err_ujy: f64,
    pub model_ujy: f64,
    pub continuum_ujy: f64,
    pub lsf_r: f64,
    pub lsf_fwhm_um: f64,
}

/// Single point on the spectroscopic redshift posterior curve `p(z)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MsaexpRedshiftPoint {
    pub z: f64,
    pub chi2: f64,
    pub pdf: f64,
}

/// Fitted emission-line measurement row.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MsaexpLineMeasurement {
    pub name: String,
    pub label: String,
    pub rest_wave_um: f64,
    pub obs_wave_um: f64,
    pub in_coverage: bool,
    /// Integrated line flux in `10^-18 erg s^-1 cm^-2`.
    pub flux_1e18_cgs: f64,
    /// 1-sigma flux uncertainty in `10^-18 erg s^-1 cm^-2`.
    pub flux_err_1e18_cgs: f64,
    pub snr: f64,
    /// Rest-frame equivalent width in Angstroms.
    pub ew_rest_angstrom: f64,
    /// Total observed FWHM (intrinsic + LSF) in `km/s`.
    pub fwhm_kms: f64,
    /// Local continuum flux density in microJanskys.
    pub continuum_ujy: f64,
}

/// Downsampled 2D rectified NIRSpec MSA cutout for trace visualization.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MsaexpTrace2D {
    pub n_spatial: usize,
    pub n_wave: usize,
    pub spatial_arcsec: Vec<f64>,
    pub wave_um: Vec<f64>,
    /// Row-major `n_spatial x n_wave` 2D flux density normalized to peak SNR.
    pub image_snr: Vec<f64>,
    /// Optimal extraction spatial profile weights `P(y)` (length `n_spatial`).
    pub extraction_profile: Vec<f64>,
    /// True when the 2D image is an illustration built from a 1D input spectrum, not data.
    #[serde(default)]
    pub synthetic_from_1d: bool,
}

/// Balmer decrement & dust attenuation summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MsaexpBalmerSummary {
    pub available: bool,
    pub ha_hb_ratio: Option<f64>,
    /// 1-sigma uncertainty on the ratio from the joint line-flux covariance.
    #[serde(default)]
    pub ha_hb_ratio_err: Option<f64>,
    pub ebv_mag: Option<f64>,
    /// 1-sigma uncertainty on `E(B-V)` (first-order propagation, before the `>= 0` clip).
    #[serde(default)]
    pub ebv_err_mag: Option<f64>,
    pub av_mag: Option<f64>,
    #[serde(default)]
    pub av_err_mag: Option<f64>,
    pub note: String,
}

/// Summary of the Dual-Engine local Python `msaexp` bridge probe.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MsaexpBridgeStatus {
    pub native_available: bool,
    pub native_engine: String,
    pub python_bridge_available: bool,
    pub msaexp_version: Option<String>,
    pub astropy_version: Option<String>,
    pub install_command: String,
    pub note: String,
}

/// Full structured output returned by `POST /api/toolkits/msaexp/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MsaexpToolkitResult {
    pub preset_id: String,
    pub grating: NirspecGrating,
    pub grating_label: String,
    pub engine_used: String,
    pub z_spec: f64,
    pub z_err: f64,
    pub z_true_input: Option<f64>,
    pub chi2_min: f64,
    pub reduced_chi2: f64,
    pub dof: usize,
    pub n_lines_detected: usize,
    pub wave_min_um: f64,
    pub wave_max_um: f64,
    pub median_lsf_r: f64,
    pub balmer: MsaexpBalmerSummary,
    pub spectrum: Vec<MsaexpSpectrumPoint>,
    pub pz_curve: Vec<MsaexpRedshiftPoint>,
    pub lines: Vec<MsaexpLineMeasurement>,
    pub trace_2d: MsaexpTrace2D,
    pub run_msaexp_py: String,
    pub bibtex: String,
    /// `ok` | `ambiguous` | `single_line` | `no_detection`.
    #[serde(default)]
    pub z_quality: String,
    #[serde(default)]
    pub z_quality_note: String,
    /// Best competing redshift solution and its delta chi2 above the global minimum.
    #[serde(default)]
    pub z_alt: Option<f64>,
    #[serde(default)]
    pub dchi2_alt: Option<f64>,
    /// Number of coarse redshift grid points searched.
    #[serde(default)]
    pub z_grid_points: usize,
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// Simple deterministic xorshift64* PRNG for reproducible synthetic NIRSpec noise.
struct DetRng(u64);

impl DetRng {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_add(0x9E37_79B9_7F4A_7C15).max(1))
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// CCM89 (R_V = 3.1) attenuation curve `k(lambda)` for rest-frame wavelength `wave_um`
/// (Cardelli, Clayton & Mathis 1989, ApJ 345, 245, Eqs. 2a-5b).
fn ccm89_k_lambda(wave_um: f64) -> f64 {
    let w = wave_um.clamp(0.10, 5.0);
    let x = 1.0 / w; // inverse microns
    if x < 1.1 {
        // Near-IR power law (Eqs. 2a-2b)
        let a = 0.574 * x.powf(1.61);
        let b = -0.527 * x.powf(1.61);
        (3.1 * a + b).max(0.05)
    } else if x < 3.3 {
        // Optical / NIR polynomial (Eqs. 3a-3b)
        let y = x - 1.82;
        let a = 1.0
            + 0.17699 * y
            - 0.50447 * y.powi(2)
            - 0.02427 * y.powi(3)
            + 0.72085 * y.powi(4)
            + 0.01979 * y.powi(5)
            - 0.77530 * y.powi(6)
            + 0.32999 * y.powi(7);
        let b = 1.41338 * y
            + 2.28305 * y.powi(2)
            + 1.07233 * y.powi(3)
            - 5.38434 * y.powi(4)
            - 0.62251 * y.powi(5)
            + 5.30260 * y.powi(6)
            - 2.09002 * y.powi(7);
        (3.1 * a + b).max(0.1)
    } else if x <= 8.0 {
        // Mid/Near-UV (3.3 <= x <= 8.0 um^-1, Eqs. 4a-4b)
        let (fa, fb) = if x >= 5.9 {
            let dx = x - 5.9;
            (
                -0.04473 * dx.powi(2) - 0.009779 * dx.powi(3),
                0.2130 * dx.powi(2) + 0.1207 * dx.powi(3),
            )
        } else {
            (0.0, 0.0)
        };
        let a = 1.752 - 0.316 * x - 0.104 / ((x - 4.67).powi(2) + 0.341) + fa;
        let b = -3.090 + 1.825 * x + 1.206 / ((x - 4.62).powi(2) + 0.263) + fb;
        (3.1 * a + b).max(0.1)
    } else {
        // Far-UV (8.0 < x <= 10.0 um^-1, Eqs. 5a-5b)
        let dx = x - 8.0;
        let a = -1.073 - 0.628 * dx + 0.137 * dx.powi(2) - 0.070 * dx.powi(3);
        let b = 13.670 + 4.257 * dx - 0.420 * dx.powi(2) + 0.374 * dx.powi(3);
        (3.1 * a + b).max(0.1)
    }
}

/// Convert integrated line flux `F_line` in `10^-18 erg s^-1 cm^-2` to Gaussian
/// peak flux density in microJanskys given observed wavelength `wave_um` and
/// Gaussian width `sigma_um`.
///
/// Using `f_nu [erg/s/cm^2/Hz] = (lambda^2 / c) * f_lambda` and `1 uJy = 1e-29 erg/s/cm^2/Hz`:
/// `integral f_nu(lambda) dlambda [uJy * um]` relates to `F_line [1e-18 erg/s/cm^2]` via:
/// `F_line [1e-18 cgs] = (c / lambda_obs^2) * integral(f_nu dlambda) * 1e-11`
/// where `c / lambda_obs^2` with `lambda_obs` in Angstroms and `dlambda` in Angstroms.
fn line_flux_1e18_to_area_ujy_um(flux_1e18: f64, obs_wave_um: f64) -> f64 {
    // f_lambda [erg/s/cm^2/A] = 1e-29 * f_nu[uJy] * C_ANGSTROM_S / lambda_A^2
    // F_line [1e-18 cgs] = (C_ANGSTROM_S * 1e-15 / wave_um^2) * area_ujy_um
    let conv = (C_ANGSTROM_S * 1.0e-15) / (obs_wave_um * obs_wave_um).max(1e-6);
    flux_1e18 / conv
}

fn area_ujy_um_to_line_flux_1e18(area_ujy_um: f64, obs_wave_um: f64) -> f64 {
    let conv = (C_ANGSTROM_S * 1.0e-15) / (obs_wave_um * obs_wave_um).max(1e-6);
    area_ujy_um * conv
}

/// Curated astrophysical preset metadata + full default request for the `msaexp` toolkit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MsaexpPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: MsaexpToolkitRequest,
}

/// Curated JWST NIRSpec MSA presets matching the HaloSight UI studio and CLI.
pub fn msaexp_presets() -> Vec<MsaexpPreset> {
    vec![
        MsaexpPreset {
            id: "glass_z7_oiii".to_string(),
            name: "GLASS-z7 [OIII] Emitter".to_string(),
            summary: "PRISM/CLEAR z = 7.20 extreme [OIII]4959/5007 + H-beta + [OII]3727 emitter"
                .to_string(),
            request: MsaexpToolkitRequest::default(),
        },
        MsaexpPreset {
            id: "jades_gs_z14".to_string(),
            name: "JADES-GS-z14-0".to_string(),
            summary: "PRISM/CLEAR z = 14.32 Cosmic Dawn Lyman-alpha break at 1.86 um".to_string(),
            request: MsaexpToolkitRequest {
                preset_id: "jades_gs_z14".to_string(),
                grating: NirspecGrating::PrismClear,
                true_redshift: 14.32,
                z_min: 6.0,
                z_max: 15.0,
                snr_continuum: 14.0,
                continuum_ujy: 0.25,
                line_strength: 0.6,
                dust_ebv: 0.04,
                velocity_disp_kms: 70.0,
                lsf_scale: 1.3,
                n_spline: 5,
                seed: 14,
                ..Default::default()
            },
        },
        MsaexpPreset {
            id: "gn_z11".to_string(),
            name: "GN-z11".to_string(),
            summary: "PRISM/CLEAR z = 10.60 luminous reionization-era galaxy with Ly-alpha break"
                .to_string(),
            request: MsaexpToolkitRequest {
                preset_id: "gn_z11".to_string(),
                grating: NirspecGrating::PrismClear,
                true_redshift: 10.6,
                z_min: 4.0,
                z_max: 15.0,
                snr_continuum: 20.0,
                continuum_ujy: 0.6,
                line_strength: 0.9,
                dust_ebv: 0.05,
                velocity_disp_kms: 90.0,
                lsf_scale: 1.3,
                n_spline: 6,
                seed: 11,
                ..Default::default()
            },
        },
        MsaexpPreset {
            id: "ceers_z2_balmer".to_string(),
            name: "CEERS-z2.55 Balmer Disk".to_string(),
            summary: "G235M/F170LP z = 2.55 H-beta + [OIII] + H-alpha + [NII] + [SII] Balmer decrement"
                .to_string(),
            request: MsaexpToolkitRequest {
                preset_id: "ceers_z2_balmer".to_string(),
                grating: NirspecGrating::G235mF170lp,
                true_redshift: 2.55,
                z_min: 1.5,
                z_max: 3.5,
                snr_continuum: 25.0,
                continuum_ujy: 1.2,
                line_strength: 2.0,
                dust_ebv: 0.35,
                velocity_disp_kms: 95.0,
                lsf_scale: 1.2,
                n_spline: 5,
                seed: 23,
                ..Default::default()
            },
        },
        MsaexpPreset {
            id: "cosmos_z08_pa_alpha".to_string(),
            name: "COSMOS-z0.85 Pa-alpha".to_string(),
            summary: "G395M/F290LP z = 0.85 dusty star-forming galaxy with Paschen-alpha at 3.47 um"
                .to_string(),
            request: MsaexpToolkitRequest {
                preset_id: "cosmos_z08_pa_alpha".to_string(),
                grating: NirspecGrating::G395mF290lp,
                true_redshift: 0.85,
                z_min: 0.2,
                z_max: 2.0,
                snr_continuum: 28.0,
                continuum_ujy: 2.4,
                line_strength: 2.2,
                dust_ebv: 0.65,
                velocity_disp_kms: 110.0,
                lsf_scale: 1.15,
                n_spline: 5,
                seed: 85,
                ..Default::default()
            },
        },
    ]
}

/// Look up a curated `msaexp` preset by ID.
pub fn try_msaexp_preset_request(preset_id: &str) -> Option<MsaexpToolkitRequest> {
    msaexp_presets()
        .into_iter()
        .find(|p| p.id == preset_id)
        .map(|p| p.request)
}

/// Validate preset identifier against shell/script injection.
fn validate_preset_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > MAX_PRESET_ID_LEN {
        return Err(format!(
            "preset_id must be 1..={MAX_PRESET_ID_LEN} characters"
        ));
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("preset_id may only contain ASCII alphanumeric, '_', or '-'".to_string());
    }
    Ok(())
}

/// Validate all request parameters strictly (rejecting NaN, Inf, and out-of-bounds values).
pub fn validate_request(req: &MsaexpToolkitRequest) -> Result<(), String> {
    validate_preset_id(&req.preset_id)?;

    let check = |name: &str, v: f64, lo: f64, hi: f64| -> Result<(), String> {
        if !v.is_finite() || v < lo || v > hi {
            return Err(format!("{name} must be finite and within [{lo}, {hi}]"));
        }
        Ok(())
    };

    check("true_redshift", req.true_redshift, 0.05, 15.0)?;
    check("z_min", req.z_min, 0.0, 14.9)?;
    check("z_max", req.z_max, 0.1, 15.0)?;
    if req.z_max <= req.z_min + 0.05 {
        return Err("z_max must be at least 0.05 greater than z_min".to_string());
    }
    check("snr_continuum", req.snr_continuum, 2.0, 200.0)?;
    check("continuum_ujy", req.continuum_ujy, 0.05, 500.0)?;
    check("line_strength", req.line_strength, 0.0, 10.0)?;
    check("dust_ebv", req.dust_ebv, 0.0, 2.0)?;
    check("velocity_disp_kms", req.velocity_disp_kms, 10.0, 600.0)?;
    check("lsf_scale", req.lsf_scale, 0.5, 2.5)?;
    if req.n_spline < 3 || req.n_spline > 12 {
        return Err("n_spline must be within [3, 12]".to_string());
    }

    if req.custom_wave_um.is_some()
        || req.custom_flux_ujy.is_some()
        || req.custom_err_ujy.is_some()
    {
        let (Some(w), Some(f), Some(e)) = (
            req.custom_wave_um.as_ref(),
            req.custom_flux_ujy.as_ref(),
            req.custom_err_ujy.as_ref(),
        ) else {
            return Err(
                "custom_wave_um, custom_flux_ujy, and custom_err_ujy must all be provided together"
                    .to_string(),
            );
        };
        if w.len() < MIN_CUSTOM_POINTS || w.len() > MAX_CUSTOM_POINTS {
            return Err(format!(
                "custom spectrum length must be within [{MIN_CUSTOM_POINTS}, {MAX_CUSTOM_POINTS}]"
            ));
        }
        if f.len() != w.len() || e.len() != w.len() {
            return Err(
                "custom_wave_um, custom_flux_ujy, and custom_err_ujy must have equal lengths"
                    .to_string(),
            );
        }
        // Pixels outside the R(lambda) domain are dropped (with a warning) in `run_msaexp_toolkit`.
        for i in 0..w.len() {
            if !w[i].is_finite() || w[i] <= 0.0 || w[i] > 100.0 {
                return Err(format!("custom_wave_um[{i}] must be finite and within (0, 100] um"));
            }
            if !f[i].is_finite() || f[i].abs() > 1e12 {
                return Err(format!(
                    "custom_flux_ujy[{i}] must be finite and within [-1e12, 1e12] uJy"
                ));
            }
            if !e[i].is_finite() || !(1e-9..=1e12).contains(&e[i]) {
                return Err(format!(
                    "custom_err_ujy[{i}] must be finite and within [1e-9, 1e12] uJy"
                ));
            }
            if i > 0 && w[i] <= w[i - 1] {
                return Err("custom_wave_um must be strictly increasing".to_string());
            }
        }
    }

    Ok(())
}

/// Inoue et al. (2014, MNRAS, 442, 1805, Table 2) Lyman-series LAF & DLA
/// coefficients for transitions `n = 2..=40`: `(lambda_A, A_LAF1, A_LAF2, A_LAF3, A_DLA1, A_DLA2)`.
const INOUE14_LYMAN_SERIES: &[(f64, f64, f64, f64, f64, f64)] = &[
    (1215.670, 1.68976e-02, 2.35379e-03, 1.02611e-04, 1.61698e-04, 5.38995e-05),
    (1025.720, 4.69229e-03, 6.53625e-04, 2.84940e-05, 1.54539e-04, 5.15129e-05),
    (972.537, 2.23898e-03, 3.11884e-04, 1.35962e-05, 1.49767e-04, 4.99222e-05),
    (949.743, 1.31901e-03, 1.83735e-04, 8.00974e-06, 1.46031e-04, 4.86769e-05),
    (937.803, 8.70656e-04, 1.21280e-04, 5.28707e-06, 1.42893e-04, 4.76312e-05),
    (930.748, 6.17843e-04, 8.60640e-05, 3.75186e-06, 1.40159e-04, 4.67196e-05),
    (926.226, 4.60924e-04, 6.42055e-05, 2.79897e-06, 1.37714e-04, 4.59048e-05),
    (923.150, 3.56887e-04, 4.97135e-05, 2.16720e-06, 1.35495e-04, 4.51650e-05),
    (920.963, 2.84278e-04, 3.95992e-05, 1.72628e-06, 1.33452e-04, 4.44841e-05),
    (919.352, 2.31771e-04, 3.22851e-05, 1.40743e-06, 1.31561e-04, 4.38536e-05),
    (918.129, 1.92348e-04, 2.67936e-05, 1.16804e-06, 1.29785e-04, 4.32617e-05),
    (917.181, 1.62155e-04, 2.25878e-05, 9.84689e-07, 1.28117e-04, 4.27056e-05),
    (916.429, 1.38498e-04, 1.92925e-05, 8.41033e-07, 1.26540e-04, 4.21799e-05),
    (915.824, 1.19611e-04, 1.66615e-05, 7.26340e-07, 1.25041e-04, 4.16804e-05),
    (915.329, 1.04314e-04, 1.45306e-05, 6.33446e-07, 1.23614e-04, 4.12046e-05),
    (914.919, 9.17397e-05, 1.27791e-05, 5.57091e-07, 1.22248e-04, 4.07494e-05),
    (914.576, 8.12784e-05, 1.13219e-05, 4.93564e-07, 1.20938e-04, 4.03127e-05),
    (914.286, 7.25069e-05, 1.01000e-05, 4.40299e-07, 1.19681e-04, 3.98938e-05),
    (914.039, 6.50549e-05, 9.06198e-06, 3.95047e-07, 1.18469e-04, 3.94896e-05),
    (913.826, 5.86816e-05, 8.17421e-06, 3.56345e-07, 1.17298e-04, 3.90995e-05),
    (913.641, 5.31918e-05, 7.40949e-06, 3.23008e-07, 1.16167e-04, 3.87225e-05),
    (913.480, 4.84261e-05, 6.74563e-06, 2.94068e-07, 1.15071e-04, 3.83572e-05),
    (913.339, 4.42740e-05, 6.16726e-06, 2.68854e-07, 1.14011e-04, 3.80037e-05),
    (913.215, 4.06311e-05, 5.65981e-06, 2.46733e-07, 1.12983e-04, 3.76609e-05),
    (913.104, 3.73821e-05, 5.20723e-06, 2.27003e-07, 1.11972e-04, 3.73241e-05),
    (913.006, 3.45377e-05, 4.81102e-06, 2.09731e-07, 1.11002e-04, 3.70005e-05),
    (912.918, 3.19891e-05, 4.45601e-06, 1.94255e-07, 1.10051e-04, 3.66836e-05),
    (912.839, 2.97110e-05, 4.13867e-06, 1.80421e-07, 1.09125e-04, 3.63749e-05),
    (912.768, 2.76635e-05, 3.85346e-06, 1.67987e-07, 1.08220e-04, 3.60734e-05),
    (912.703, 2.58178e-05, 3.59636e-06, 1.56779e-07, 1.07337e-04, 3.57789e-05),
    (912.645, 2.41479e-05, 3.36374e-06, 1.46638e-07, 1.06473e-04, 3.54909e-05),
    (912.592, 2.26347e-05, 3.15296e-06, 1.37450e-07, 1.05629e-04, 3.52096e-05),
    (912.543, 2.12567e-05, 2.96100e-06, 1.29081e-07, 1.04802e-04, 3.49340e-05),
    (912.499, 1.99967e-05, 2.78549e-06, 1.21430e-07, 1.03991e-04, 3.46636e-05),
    (912.458, 1.88476e-05, 2.62543e-06, 1.14452e-07, 1.03198e-04, 3.43994e-05),
    (912.420, 1.77928e-05, 2.47850e-06, 1.08047e-07, 1.02420e-04, 3.41402e-05),
    (912.385, 1.68222e-05, 2.34330e-06, 1.02153e-07, 1.01657e-04, 3.38856e-05),
    (912.353, 1.59286e-05, 2.21882e-06, 9.67268e-08, 1.00908e-04, 3.36359e-05),
    (912.324, 1.50996e-05, 2.10334e-06, 9.16925e-08, 1.00168e-04, 3.33895e-05),
];

/// Evaluate the published Inoue et al. (2014, MNRAS, 442, 1805, DOI:10.1093/mnras/stu936)
/// analytic IGM transmission `exp(-tau_IGM)` at observed wavelength `wave_um` (microns)
/// for source redshift `z`, matching `eazy.igm.Inoue14` / `msaexp.resample_numba.compute_igm`.
pub fn inoue14_igm_transmission(wave_um: f64, z: f64) -> f64 {
    if z <= 0.0 || !wave_um.is_finite() || wave_um <= 0.0 {
        return 1.0;
    }
    let wi = wave_um * 1.0e4; // observed wavelength in Angstroms
    let one_plus_z = 1.0 + z;
    if wi >= 1215.670 * one_plus_z {
        return 1.0;
    }

    const Z1_LAF: f64 = 1.2;
    const Z2_LAF: f64 = 4.7;
    const Z1_DLA: f64 = 2.0;
    const LAM_L: f64 = 911.8;

    let mut tau = 0.0_f64;

    // 1. Lyman series (n = 2..40): LAF + DLA (Inoue+ 2014 Eqs. 20-21 & Table 2)
    for &(lsj, alaf1, alaf2, alaf3, adla1, adla2) in INOUE14_LYMAN_SERIES {
        if wi < lsj * one_plus_z {
            let x = wi / lsj;
            if wi < lsj * (1.0 + Z1_LAF) {
                tau += alaf1 * x.powf(1.2);
            } else if wi < lsj * (1.0 + Z2_LAF) {
                tau += alaf2 * x.powf(3.7);
            } else {
                tau += alaf3 * x.powf(5.5);
            }

            if wi < lsj * (1.0 + Z1_DLA) {
                tau += adla1 * x * x;
            } else {
                tau += adla2 * x * x * x;
            }
        }
    }

    // 2. Lyman continuum (lambda_obs < 911.8 * (1 + z)): DLA + LAF (Inoue+ 2014 Eqs. 25-29)
    if wi < LAM_L * one_plus_z {
        let xl = wi / LAM_L;
        // LC DLA
        if z < Z1_DLA {
            tau += 0.2113 * one_plus_z.powi(2)
                - 0.07661 * one_plus_z.powf(2.3) * xl.powf(-0.3)
                - 0.1347 * xl.powi(2);
        } else if wi >= LAM_L * (1.0 + Z1_DLA) {
            tau += 0.04696 * one_plus_z.powi(3)
                - 0.01779 * one_plus_z.powf(3.3) * xl.powf(-0.3)
                - 0.02916 * xl.powi(3);
        } else {
            tau += 0.6340
                + 0.04696 * one_plus_z.powi(3)
                - 0.01779 * one_plus_z.powf(3.3) * xl.powf(-0.3)
                - 0.1347 * xl.powi(2)
                - 0.2905 * xl.powf(-0.3);
        }

        // LC LAF
        if z < Z1_LAF {
            tau += 0.3248 * (xl.powf(1.2) - one_plus_z.powf(-0.9) * xl.powf(2.1));
        } else if z < Z2_LAF {
            if wi >= LAM_L * (1.0 + Z1_LAF) {
                tau += 2.545e-2 * (one_plus_z.powf(1.6) * xl.powf(2.1) - xl.powf(3.7));
            } else {
                tau += 2.545e-2 * one_plus_z.powf(1.6) * xl.powf(2.1)
                    + 0.3248 * xl.powf(1.2)
                    - 0.2496 * xl.powf(2.1);
            }
        } else if wi > LAM_L * (1.0 + Z2_LAF) {
            tau += 5.221e-4 * (one_plus_z.powf(3.4) * xl.powf(2.1) - xl.powf(5.5));
        } else if wi >= LAM_L * (1.0 + Z1_LAF) {
            tau += 5.221e-4 * one_plus_z.powf(3.4) * xl.powf(2.1)
                + 0.2182 * xl.powf(2.1)
                - 2.545e-2 * xl.powf(3.7);
        } else {
            tau += 5.221e-4 * one_plus_z.powf(3.4) * xl.powf(2.1)
                + 0.3248 * xl.powf(1.2)
                - 3.140e-2 * xl.powf(2.1);
        }
    }

    (-tau.max(0.0)).exp()
}

/// Evaluate IGM Lyman-alpha forest & Lyman-continuum transmission at observed `wave_um`
/// for redshift `z` using Inoue et al. (2014, MNRAS, 442, 1805).
fn igm_lyman_transmission(wave_um: f64, z: f64) -> f64 {
    inoue14_igm_transmission(wave_um, z)
}

/// Abramowitz & Stegun (1964) Eq. 7.1.26 error function `erf(x)` (max error < 1.5e-7).
#[inline]
fn erf_approx(x: f64) -> f64 {
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();
    let t = 1.0 / (1.0 + 0.327_591_1 * ax);
    let y = 1.0
        - (((((1.061_405_429 * t - 1.453_152_027) * t + 1.421_413_741) * t - 0.284_496_736) * t
            + 0.254_829_592)
            * t)
            * (-ax * ax).exp();
    sign * y
}

/// Pixel bin edges `[w_lo, w_hi]` for pixel `i` on a strictly increasing wavelength grid.
#[inline]
fn pixel_bin_edges(wave: &[f64], i: usize) -> (f64, f64) {
    let n = wave.len();
    if n <= 1 {
        return (wave[0] - 0.5e-3, wave[0] + 0.5e-3);
    }
    let w_lo = if i == 0 {
        wave[0] - 0.5 * (wave[1] - wave[0])
    } else {
        0.5 * (wave[i - 1] + wave[i])
    };
    let w_hi = if i + 1 == n {
        wave[n - 1] + 0.5 * (wave[n - 1] - wave[n - 2])
    } else {
        0.5 * (wave[i] + wave[i + 1])
    };
    (w_lo, w_hi)
}

/// Pixel-bin-averaged unit-area Gaussian:
/// `(1 / dw_i) * int_{w_lo}^{w_hi} N(w; mu, sigma) dw`.
/// Strictly conserves integrated line flux even when `dw >> sigma` on undersampled gratings.
#[inline]
/// Evaluate bin-averaged unit-area Gaussian using precomputed `inv_dw = 1.0 / (w_hi - w_lo).max(1e-12)`.
fn bin_averaged_gaussian_inv_dw(
    w_lo: f64,
    w_hi: f64,
    inv_dw: f64,
    mu: f64,
    inv_sqrt2_sig: f64,
) -> f64 {
    let cdf_hi = 0.5 * erf_approx((w_hi - mu) * inv_sqrt2_sig);
    let cdf_lo = 0.5 * erf_approx((w_lo - mu) * inv_sqrt2_sig);
    ((cdf_hi - cdf_lo) * inv_dw).max(0.0)
}

#[inline]
fn bin_averaged_gaussian(w_lo: f64, w_hi: f64, mu: f64, inv_sqrt2_sig: f64) -> f64 {
    let inv_dw = 1.0 / (w_hi - w_lo).max(1e-12);
    bin_averaged_gaussian_inv_dw(w_lo, w_hi, inv_dw, mu, inv_sqrt2_sig)
}

/// Synthesize a 2D rectified NIRSpec MSA cutout and perform Horne (1986) optimal
/// 1D spectral extraction.
fn synthesize_and_extract_1d(
    req: &MsaexpToolkitRequest,
) -> (Vec<f64>, Vec<f64>, Vec<f64>, MsaexpTrace2D) {
    let wave = nirspec_wave_grid_um(req.grating);
    let n_w = wave.len();
    let z = req.true_redshift;

    // 1. True noiseless 1D spectrum (continuum + Balmer/Lyman breaks + emission lines)
    let mut f_true = vec![0.0_f64; n_w];
    let mut sigma_1d_target = vec![0.0_f64; n_w];

    let pivot_um = 0.5 * (wave[0] + wave[n_w - 1]);
    let inv_pivot_um = 1.0 / pivot_um;
    let one_plus_z = 1.0 + z;
    let inv_one_plus_z = 1.0 / one_plus_z;
    let inv_nm1 = 1.0 / ((n_w - 1) as f64);
    let base_err = (req.continuum_ujy / req.snr_continuum).max(1e-4);
    let neg_04_ebv_ln10 = -0.4 * req.dust_ebv * std::f64::consts::LN_10;
    // Power-law UV/optical continuum slope beta ~ -1.8 for high-z, redder for dusty low-z
    let beta_nu = (0.25 + 0.55 * req.dust_ebv - 0.03 * z).clamp(-0.35, 1.4);

    for i in 0..n_w {
        let w = wave[i];
        let w_rest = w * inv_one_plus_z;
        let k_lam = ccm89_k_lambda(w_rest);
        let dust_atten = (neg_04_ebv_ln10 * k_lam).exp();
        let igm = igm_lyman_transmission(w, z);
        // Gentle Balmer break around rest 0.3646 um
        let balmer_break = if w_rest < 0.3646 { 0.82 } else { 1.0 };
        let cont =
            req.continuum_ujy * (w * inv_pivot_um).powf(beta_nu) * dust_atten * igm * balmer_break;
        f_true[i] = cont.max(0.0);

        // Wavelength-dependent noise floor (slight sensitivity roll-off at detector edges)
        let frac = (i as f64) * inv_nm1;
        let x_edge = 2.0 * frac - 1.0;
        let x2 = x_edge * x_edge;
        let edge_penalty = 1.0 + 0.55 * x2 * x2;
        sigma_1d_target[i] = base_err * edge_penalty;
    }

    // Add LSF-convolved nebular emission lines (only over local +/-6*sigma wavelength window)
    // Fiducial H-alpha flux scaled from continuum_ujy and line_strength
    let fiducial_ha_flux_1e18 = req.continuum_ujy * req.line_strength * 4.5;
    let vel_over_c = req.velocity_disp_kms / C_KMS;
    for line in EMISSION_LINES {
        let obs_w = line.rest_wave_um * one_plus_z;
        if obs_w < wave[0] || obs_w > wave[n_w - 1] {
            continue;
        }
        // Dust attenuation at line rest wavelength
        let k_line = ccm89_k_lambda(line.rest_wave_um);
        let atten = (neg_04_ebv_ln10 * k_line).exp();
        // Suppress Ly-alpha strongly at z > 8 due to neutral IGM damping wing
        let lya_esc = if line.name == "lya" && z > 7.5 {
            0.08
        } else {
            1.0
        };
        let line_flux = fiducial_ha_flux_1e18 * line.fiducial_rel_flux * atten * lya_esc;
        if line_flux <= 0.0 {
            continue;
        }

        let r_eff = nirspec_lsf_r(req.grating, obs_w, req.lsf_scale);
        let sig_lsf = obs_w / (FWHM_TO_SIGMA * r_eff);
        let sig_vel = obs_w * vel_over_c;
        let sig_tot = (sig_lsf * sig_lsf + sig_vel * sig_vel).sqrt().max(1e-5);

        let area_ujy_um = line_flux_1e18_to_area_ujy_um(line_flux, obs_w);
        let inv_sqrt2_sig = 1.0 / (std::f64::consts::SQRT_2 * sig_tot);
        let half_win = 6.0 * sig_tot;
        let i_lo = wave
            .partition_point(|&w| w < obs_w - half_win)
            .saturating_sub(1);
        let i_hi = (wave.partition_point(|&w| w <= obs_w + half_win) + 1).min(n_w);

        for (i, slot) in f_true.iter_mut().enumerate().take(i_hi).skip(i_lo) {
            let (w_lo, w_hi) = pixel_bin_edges(&wave, i);
            if w_hi >= obs_w - half_win && w_lo <= obs_w + half_win {
                *slot += area_ujy_um * bin_averaged_gaussian(w_lo, w_hi, obs_w, inv_sqrt2_sig);
            }
        }
    }

    // 2. Build 2D rectified MSA cutout (15 spatial rows, 0.1"/pix) & Horne (1986) optimal extraction
    let n_spatial: usize = 15;
    let center_row = (n_spatial - 1) as f64 * 0.5;
    let spatial_arcsec: Vec<f64> = (0..n_spatial)
        .map(|row| (row as f64 - center_row) * 0.10)
        .collect();

    // Spatial Gaussian profile P(y) normalized so sum_y P(y) = 1
    let psf_sigma_pix = 1.35_f64;
    let mut profile: Vec<f64> = (0..n_spatial)
        .map(|row| {
            let dy = (row as f64 - center_row) / psf_sigma_pix;
            (-0.5 * dy * dy).exp()
        })
        .collect();
    let prof_sum: f64 = profile.iter().sum();
    for p in &mut profile {
        *p /= prof_sum;
    }
    let prof_sq_sum: f64 = profile.iter().map(|p| p * p).sum();

    let mut rng = DetRng::new(req.seed);
    let mut flux_1d = vec![0.0_f64; n_w];
    let mut err_1d = vec![0.0_f64; n_w];

    // Downsample 2D trace to <= 120 columns for compact JSON & smooth canvas rendering
    let n_2d_cols = n_w.min(120);
    let mut trace_wave = Vec::with_capacity(n_2d_cols);
    let mut image_snr = vec![0.0_f64; n_spatial * n_2d_cols];

    let mut col_map = Vec::with_capacity(n_2d_cols);
    for c in 0..n_2d_cols {
        let idx = (c * (n_w - 1)) / (n_2d_cols - 1).max(1);
        col_map.push(idx);
        trace_wave.push(wave[idx]);
    }

    // Stream directly into downsampled `image_snr` without allocating full `n_spatial * n_w` buffer.
    let mut next_c = 0usize;
    let mut col_snr_buf = [0.0_f64; 15];

    for i in 0..n_w {
        // Per-pixel 2D variance chosen so Horne optimal extraction yields err_1d == sigma_1d_target
        let var_2d = (sigma_1d_target[i] * sigma_1d_target[i]) * prof_sq_sum;
        let sig_2d = var_2d.sqrt().max(1e-6);
        let inv_sig_2d = 1.0 / sig_2d;
        let f_true_i = f_true[i];
        let capture_col = next_c < n_2d_cols && col_map[next_c] == i;

        let mut num = 0.0_f64;
        let mut den = 0.0_f64;
        for row in 0..n_spatial {
            let p = profile[row];
            // Include slight shot noise from bright emission lines
            let signal = p * f_true_i;
            let pix_var = var_2d + 0.04 * signal.abs() * sig_2d;
            let pix_sig = pix_var.sqrt();
            let d_pix = signal + pix_sig * rng.next_normal();
            let inv_v = 1.0 / pix_var;
            num += p * d_pix * inv_v;
            den += p * p * inv_v;
            if capture_col {
                col_snr_buf[row] = (d_pix * inv_sig_2d).clamp(-6.0, 25.0);
            }
        }
        let inv_den = 1.0 / den.max(1e-18);
        flux_1d[i] = num * inv_den;
        err_1d[i] = inv_den.sqrt();

        while next_c < n_2d_cols && col_map[next_c] == i {
            for (row, &snr_val) in col_snr_buf.iter().enumerate() {
                image_snr[row * n_2d_cols + next_c] = snr_val;
            }
            next_c += 1;
        }
    }

    let trace_2d = MsaexpTrace2D {
        n_spatial,
        n_wave: n_2d_cols,
        spatial_arcsec,
        wave_um: trace_wave,
        image_snr,
        extraction_profile: profile,
        synthetic_from_1d: false,
    };

    (wave, flux_1d, err_1d, trace_2d)
}

/// Narrowest emission-line Gaussian sigma in ln(lambda) over the observed window:
/// LSF sigma at the highest R in the window, in quadrature with the velocity dispersion.
fn min_line_sigma_ln(wave: &[f64], grating: NirspecGrating, lsf_scale: f64, velocity_disp_kms: f64) -> f64 {
    let r_max = wave
        .iter()
        .map(|&w| nirspec_lsf_r(grating, w, lsf_scale))
        .fold(0.0_f64, f64::max);
    let s_lsf = 1.0 / (FWHM_TO_SIGMA * r_max.max(1.0));
    let s_vel = velocity_disp_kms / C_KMS;
    (s_lsf * s_lsf + s_vel * s_vel).sqrt()
}

/// 16th and 84th percentiles of `p(z) ~ exp(-(chi2 - chi2_min) / 2)` on sorted `(z, chi2)` points
/// (trapezoid CDF, linear interpolation inside the crossing interval).
fn posterior_quantiles(pts: &[(f64, f64)], chi2_min: f64) -> (f64, f64) {
    if pts.len() < 2 {
        let z = pts.first().map_or(0.0, |p| p.0);
        return (z, z);
    }
    let pdf: Vec<f64> = pts.iter().map(|&(_, c)| (-0.5 * (c - chi2_min).max(0.0)).exp()).collect();
    let mut cdf = vec![0.0_f64; pts.len()];
    for i in 1..pts.len() {
        cdf[i] = cdf[i - 1] + 0.5 * (pts[i].0 - pts[i - 1].0) * (pdf[i] + pdf[i - 1]);
    }
    let total = cdf[pts.len() - 1];
    if total <= 0.0 {
        return (pts[0].0, pts[pts.len() - 1].0);
    }
    let quantile = |q: f64| -> f64 {
        let target = q * total;
        let i = cdf.partition_point(|&c| c < target).clamp(1, pts.len() - 1);
        let span = cdf[i] - cdf[i - 1];
        let t = if span > 0.0 { (target - cdf[i - 1]) / span } else { 0.0 };
        pts[i - 1].0 + t * (pts[i].0 - pts[i - 1].0)
    };
    (quantile(0.158_655_25), quantile(0.841_344_75))
}

/// Build a synthetic 2D trace preview from a custom 1D spectrum for visualization.
fn build_trace_2d_from_1d(wave: &[f64], flux: &[f64], err: &[f64]) -> MsaexpTrace2D {
    let n_w = wave.len();
    let n_spatial = 15usize;
    let center_row = (n_spatial - 1) as f64 * 0.5;
    let spatial_arcsec: Vec<f64> = (0..n_spatial)
        .map(|row| (row as f64 - center_row) * 0.10)
        .collect();
    let mut profile: Vec<f64> = (0..n_spatial)
        .map(|row| {
            let dy = (row as f64 - center_row) / 1.35;
            (-0.5 * dy * dy).exp()
        })
        .collect();
    let prof_sum: f64 = profile.iter().sum();
    for p in &mut profile {
        *p /= prof_sum;
    }

    let n_2d_cols = n_w.min(120);
    let mut trace_wave = Vec::with_capacity(n_2d_cols);
    let mut image_snr = vec![0.0_f64; n_spatial * n_2d_cols];
    for c in 0..n_2d_cols {
        let idx = (c * (n_w - 1)) / (n_2d_cols - 1).max(1);
        trace_wave.push(wave[idx]);
        let snr_1d = (flux[idx] / err[idx].max(1e-9)).clamp(-6.0, 25.0);
        for row in 0..n_spatial {
            image_snr[row * n_2d_cols + c] = (snr_1d * profile[row] * 3.5).clamp(-6.0, 25.0);
        }
    }

    MsaexpTrace2D {
        n_spatial,
        n_wave: n_2d_cols,
        spatial_arcsec,
        wave_um: trace_wave,
        image_snr,
        extraction_profile: profile,
        synthetic_from_1d: true,
    }
}

/// Evaluate `k`-th cubic B-spline-like smooth radial basis function across `[0, 1]`.
#[inline]
fn spline_basis(t: f64, k: usize, n_basis: usize) -> f64 {
    if n_basis <= 1 {
        return 1.0;
    }
    let u = (t * ((n_basis - 1) as f64) - (k as f64)).abs();
    if u < 1.0 {
        1.0 - 1.5 * u * u + 0.75 * u * u * u
    } else if u < 2.0 {
        let v = 2.0 - u;
        0.25 * v * v * v
    } else {
        0.0
    }
}

/// Compute lower-triangular Cholesky factor `L` (`A = L L^T`) with diagonal ridge floor into `l_out`.
fn cholesky_factor_into(a_in: &[f64], n: usize, l_out: &mut [f64]) {
    l_out[..n * n].fill(0.0);
    for i in 0..n {
        let i_off = i * n;
        for j in 0..=i {
            let j_off = j * n;
            let mut sum = a_in[i_off + j];
            for (&lik, &ljk) in l_out[i_off..i_off + j]
                .iter()
                .zip(l_out[j_off..j_off + j].iter())
            {
                sum -= lik * ljk;
            }
            if i == j {
                l_out[i_off + j] = sum.max(1e-12).sqrt();
            } else {
                l_out[i_off + j] = sum / l_out[j_off + j].max(1e-12);
            }
        }
    }
}

/// Solve `L L^T x = b` given precomputed Cholesky factor `l`, using scratch `y_buf` and writing `x_out`.
fn cholesky_solve_into(l: &[f64], b_in: &[f64], n: usize, y_buf: &mut [f64], x_out: &mut [f64]) {
    for i in 0..n {
        let i_off = i * n;
        let mut sum = b_in[i];
        for (&lik, &yk) in l[i_off..i_off + i].iter().zip(y_buf[..i].iter()) {
            sum -= lik * yk;
        }
        y_buf[i] = sum / l[i_off + i].max(1e-12);
    }
    for i in (0..n).rev() {
        let mut sum = y_buf[i];
        for k in (i + 1)..n {
            sum -= l[k * n + i] * x_out[k];
        }
        x_out[i] = sum / l[i * n + i].max(1e-12);
    }
}

/// Solve symmetric positive-definite linear system `A x = b` via Cholesky decomposition
/// with diagonal Tikhonov ridge fallback, reusing workspace buffers.
fn solve_spd_into(
    a_in: &[f64],
    b_in: &[f64],
    n: usize,
    l_buf: &mut [f64],
    y_buf: &mut [f64],
    x_out: &mut [f64],
) {
    if n == 0 {
        return;
    }
    cholesky_factor_into(a_in, n, l_buf);
    cholesky_solve_into(l_buf, b_in, n, y_buf, x_out);
}

/// Full inverse (row-major `n x n`) of a small SPD matrix via one Cholesky factorization.
fn spd_inverse(a_in: &[f64], n: usize) -> Vec<f64> {
    let mut inv = vec![0.0_f64; n * n];
    if n == 0 {
        return inv;
    }
    let mut l = vec![0.0_f64; n * n];
    cholesky_factor_into(a_in, n, &mut l);
    let mut y = vec![0.0_f64; n];
    let mut x = vec![0.0_f64; n];
    let mut e = vec![0.0_f64; n];
    for i in 0..n {
        e[i] = 1.0;
        cholesky_solve_into(&l, &e, n, &mut y, &mut x);
        for j in 0..n {
            inv[j * n + i] = x[j];
        }
        e[i] = 0.0;
    }
    inv
}

/// Invert a small symmetric positive-definite matrix to obtain parameter variances via a single Cholesky factorization.
#[cfg(test)]
fn spd_diag_inverse(a_in: &[f64], n: usize) -> Vec<f64> {
    let mut diag = vec![0.0_f64; n];
    if n == 0 {
        return diag;
    }
    let mut l = vec![0.0_f64; n * n];
    cholesky_factor_into(a_in, n, &mut l);
    let mut y = vec![0.0_f64; n];
    let mut x = vec![0.0_f64; n];
    let mut e = vec![0.0_f64; n];
    for i in 0..n {
        e[i] = 1.0;
        cholesky_solve_into(&l, &e, n, &mut y, &mut x);
        diag[i] = x[i].max(0.0);
        e[i] = 0.0;
    }
    diag
}

/// Precomputed redshift-invariant spectrum & B-spline data for fast multi-z fitting.
struct MsaexpFitContext {
    n_w: usize,
    n_spline: usize,
    wmin: f64,
    wmax: f64,
    /// Flat row-major `[n_spline][n_w]` unattenuated B-spline basis values.
    raw_spline: Vec<f64>,
    /// Per-spline non-zero pixel support `[lo, hi)` for sparse continuum evaluation.
    spline_bounds: Vec<(usize, usize)>,
    /// Precomputed pixel bin edges `(w_lo, w_hi, inv_dw)` for fast multi-z line integration.
    bin_edges: Vec<(f64, f64, f64)>,
    /// Per-pixel `1.0 / (err[i]^2).max(1e-18)`.
    inv_var: Vec<f64>,
    /// Per-pixel `1.0 / err[i].max(1e-9)`.
    inv_err: Vec<f64>,
    /// Per-pixel `flux[i] * inv_var[i]`.
    yw: Vec<f64>,
    /// Unattenuated continuum normal matrix `S^T W S` (`n_spline x n_spline`).
    base_spline_ata: Vec<f64>,
    /// Unattenuated continuum RHS `S^T W y` (`n_spline`).
    base_spline_aty: Vec<f64>,
}

impl MsaexpFitContext {
    fn new(wave: &[f64], flux: &[f64], err: &[f64], n_spline: usize) -> Self {
        let n_w = wave.len();
        let wmin = wave[0];
        let wmax = wave[n_w - 1];
        let inv_wspan = 1.0 / (wmax - wmin).max(1e-6);

        let mut raw_spline = vec![0.0_f64; n_spline * n_w];
        let mut spline_bounds = vec![(n_w, 0usize); n_spline];
        let mut bin_edges = Vec::with_capacity(n_w);
        let mut inv_var = Vec::with_capacity(n_w);
        let mut inv_err = Vec::with_capacity(n_w);
        let mut yw = Vec::with_capacity(n_w);

        for i in 0..n_w {
            let (w_lo, w_hi) = pixel_bin_edges(wave, i);
            bin_edges.push((w_lo, w_hi, 1.0 / (w_hi - w_lo).max(1e-12)));
            let iv = 1.0 / (err[i] * err[i]).max(1e-18);
            inv_var.push(iv);
            inv_err.push(1.0 / err[i].max(1e-9));
            yw.push(flux[i] * iv);
            let t = (wave[i] - wmin) * inv_wspan;
            for k in 0..n_spline {
                let val = spline_basis(t, k, n_spline);
                raw_spline[k * n_w + i] = val;
                if val != 0.0 {
                    let bnd = &mut spline_bounds[k];
                    if i < bnd.0 {
                        bnd.0 = i;
                    }
                    if i + 1 > bnd.1 {
                        bnd.1 = i + 1;
                    }
                }
            }
        }

        let mut base_spline_ata = vec![0.0_f64; n_spline * n_spline];
        let mut base_spline_aty = vec![0.0_f64; n_spline];
        for i in 0..n_w {
            let iv = inv_var[i];
            let ywi = yw[i];
            for a in 0..n_spline {
                let ba = raw_spline[a * n_w + i];
                if ba == 0.0 {
                    continue;
                }
                base_spline_aty[a] += ba * ywi;
                let ba_iv = ba * iv;
                for b in a..n_spline {
                    let bb = raw_spline[b * n_w + i];
                    if bb != 0.0 {
                        base_spline_ata[a * n_spline + b] += ba_iv * bb;
                    }
                }
            }
        }
        for a in 0..n_spline {
            for b in 0..a {
                base_spline_ata[a * n_spline + b] = base_spline_ata[b * n_spline + a];
            }
        }

        Self {
            n_w,
            n_spline,
            wmin,
            wmax,
            raw_spline,
            spline_bounds,
            bin_edges,
            inv_var,
            inv_err,
            yw,
            base_spline_ata,
            base_spline_aty,
        }
    }
}

/// Reusable scratch buffers across all trial redshifts in `run_msaexp_toolkit`.
struct MsaexpFitWorkspace {
    ata: Vec<f64>,
    aty: Vec<f64>,
    chol_l: Vec<f64>,
    chol_y: Vec<f64>,
    coeffs: Vec<f64>,
    sub_a: Vec<f64>,
    sub_b: Vec<f64>,
    sub_x: Vec<f64>,
    active_mask: Vec<bool>,
    keep: Vec<usize>,
    /// Sparse Gaussian values for up to `N_LINES` active emission lines, concatenated in `line_vals`.
    line_vals: Vec<f64>,
    /// Per active line: `(line_idx, i_lo, i_hi, val_offset)`.
    line_meta: Vec<(usize, usize, usize, usize)>,
    model_buf: Vec<f64>,
    /// Per-pixel Inoue+ (2014) IGM transmission buffer for pixels blueward of Ly-alpha.
    igm_buf: Vec<f64>,
}

impl MsaexpFitWorkspace {
    fn new(n_w: usize, n_spline: usize) -> Self {
        let max_basis = n_spline + EMISSION_LINES.len();
        Self {
            ata: vec![0.0_f64; max_basis * max_basis],
            aty: vec![0.0_f64; max_basis],
            chol_l: vec![0.0_f64; max_basis * max_basis],
            chol_y: vec![0.0_f64; max_basis],
            coeffs: vec![0.0_f64; max_basis],
            sub_a: vec![0.0_f64; max_basis * max_basis],
            sub_b: vec![0.0_f64; max_basis],
            sub_x: vec![0.0_f64; max_basis],
            active_mask: vec![true; max_basis],
            keep: Vec::with_capacity(max_basis),
            line_vals: Vec::with_capacity(n_w),
            line_meta: Vec::with_capacity(EMISSION_LINES.len()),
            model_buf: vec![0.0_f64; n_w],
            igm_buf: vec![1.0_f64; n_w],
        }
    }
}

struct FitEval {
    chi2: f64,
    n_params: usize,
    model: Vec<f64>,
    continuum: Vec<f64>,
    /// Fitted line areas `[uJy * um]` and 1-sigma errors for each canonical line.
    line_areas: [f64; N_LINES],
    line_area_errs: [f64; N_LINES],
    /// Line-area covariance `[uJy um]^2` (continuum marginalised), indexed like `EMISSION_LINES`.
    line_cov: [[f64; N_LINES]; N_LINES],
    line_in_cov: [bool; N_LINES],
}

/// Fit the joint B-spline continuum (with IGM break) + LSF-convolved Gaussian emission lines
/// at a trial redshift `z`, reusing precomputed `ctx` and scratch `ws`.
#[allow(clippy::too_many_arguments)]
fn fit_at_redshift(
    z: f64,
    wave: &[f64],
    flux: &[f64],
    grating: NirspecGrating,
    lsf_scale: f64,
    velocity_disp_kms: f64,
    ctx: &MsaexpFitContext,
    ws: &mut MsaexpFitWorkspace,
    compute_full_outputs: bool,
) -> FitEval {
    let n_w = ctx.n_w;
    let n_spline = ctx.n_spline;
    let wmin = ctx.wmin;
    let wmax = ctx.wmax;

    // Identify which of the emission lines fall inside the observed wavelength window
    ws.line_meta.clear();
    ws.line_vals.clear();
    let mut line_in_cov = [false; N_LINES];
    let one_plus_z = 1.0 + z;
    let vel_over_c = velocity_disp_kms / C_KMS;
    for (idx, line) in EMISSION_LINES.iter().enumerate() {
        let obs_w = line.rest_wave_um * one_plus_z;
        if obs_w >= wmin + 0.002 && obs_w <= wmax - 0.002 {
            let r_eff = nirspec_lsf_r(grating, obs_w, lsf_scale);
            let sig_lsf = obs_w / (FWHM_TO_SIGMA * r_eff);
            let sig_vel = obs_w * vel_over_c;
            let sig_tot = (sig_lsf * sig_lsf + sig_vel * sig_vel).sqrt().max(1e-5);
            let edge_margin = (3.0 * sig_tot).max(0.002);
            if obs_w < wmin + edge_margin || obs_w > wmax - edge_margin {
                continue;
            }
            line_in_cov[idx] = true;
            let inv_sqrt2_sig = 1.0 / (std::f64::consts::SQRT_2 * sig_tot);
            let half_win = 6.0 * sig_tot;
            let win_lo = obs_w - half_win;
            let win_hi = obs_w + half_win;
            let i_lo = wave.partition_point(|&w| w < win_lo).saturating_sub(1);
            let i_hi = (wave.partition_point(|&w| w <= win_hi) + 1).min(n_w);
            let val_off = ws.line_vals.len();
            for &(w_lo, w_hi, inv_dw) in &ctx.bin_edges[i_lo..i_hi] {
                if w_hi >= win_lo && w_lo <= win_hi {
                    ws.line_vals.push(bin_averaged_gaussian_inv_dw(
                        w_lo,
                        w_hi,
                        inv_dw,
                        obs_w,
                        inv_sqrt2_sig,
                    ));
                } else {
                    ws.line_vals.push(0.0);
                }
            }
            ws.line_meta.push((idx, i_lo, i_hi, val_off));
        }
    }

    let n_lines = ws.line_meta.len();
    let n_basis = n_spline + n_lines;

    // Inoue et al. (2014) IGM transmission for pixels blueward of Ly-alpha (0.121567 * (1 + z))
    let lya_obs = 0.121_567 * one_plus_z;
    let lya_idx = if z > 0.0 && lya_obs > wmin {
        let idx = wave.partition_point(|&w| w < lya_obs);
        for (i, slot) in ws.igm_buf[..idx].iter_mut().enumerate() {
            *slot = inoue14_igm_transmission(wave[i], z);
        }
        idx
    } else {
        0
    };

    // Assemble normal equations: ATA = B^T W B + ridge * I, ATy = B^T W y
    ws.ata[..n_basis * n_basis].fill(0.0);
    ws.aty[..n_basis].fill(0.0);

    // 1. Continuum-continuum block: copy precomputed unattenuated block, then adjust only pixels < lya_idx
    for a in 0..n_spline {
        ws.aty[a] = ctx.base_spline_aty[a];
        for b in a..n_spline {
            ws.ata[a * n_basis + b] = ctx.base_spline_ata[a * n_spline + b];
        }
    }
    for i in 0..lya_idx {
        let igm = ws.igm_buf[i];
        let d_igm = igm - 1.0;
        let d_igm2 = igm * igm - 1.0;
        let iv_d = ctx.inv_var[i] * d_igm2;
        let yw_d = ctx.yw[i] * d_igm;
        for a in 0..n_spline {
            let ba = ctx.raw_spline[a * n_w + i];
            if ba == 0.0 {
                continue;
            }
            ws.aty[a] += ba * yw_d;
            let ba_iv = ba * iv_d;
            for b in a..n_spline {
                let bb = ctx.raw_spline[b * n_w + i];
                if bb != 0.0 {
                    ws.ata[a * n_basis + b] += ba_iv * bb;
                }
            }
        }
    }

    // 2. Emission-line RHS, continuum-line cross block, and line-line block (only over [i_lo, i_hi) support!)
    for c_a in 0..n_lines {
        let (_, lo_a, hi_a, off_a) = ws.line_meta[c_a];
        let col_a = n_spline + c_a;
        let vals_a = &ws.line_vals[off_a..off_a + (hi_a - lo_a)];

        let mut aty_a = 0.0_f64;
        let mut diag_a = 0.0_f64;
        for (k_i, &ga) in vals_a.iter().enumerate() {
            if ga == 0.0 {
                continue;
            }
            let i = lo_a + k_i;
            aty_a += ga * ctx.yw[i];
            let ga_iv = ga * ctx.inv_var[i];
            diag_a += ga_iv * ga;
            let igm = if i < lya_idx { ws.igm_buf[i] } else { 1.0 };
            let ga_iv_igm = ga_iv * igm;
            for s in 0..n_spline {
                let bs = ctx.raw_spline[s * n_w + i];
                if bs != 0.0 {
                    ws.ata[s * n_basis + col_a] += bs * ga_iv_igm;
                }
            }
        }
        ws.aty[col_a] = aty_a;
        ws.ata[col_a * n_basis + col_a] = diag_a;

        // Off-diagonal line-line overlaps (only where windows intersect)
        for c_b in (c_a + 1)..n_lines {
            let (_, lo_b, hi_b, off_b) = ws.line_meta[c_b];
            let ov_lo = lo_a.max(lo_b);
            let ov_hi = hi_a.min(hi_b);
            if ov_lo >= ov_hi {
                continue;
            }
            let col_b = n_spline + c_b;
            let mut sum = 0.0_f64;
            for i in ov_lo..ov_hi {
                let ga = ws.line_vals[off_a + (i - lo_a)];
                let gb = ws.line_vals[off_b + (i - lo_b)];
                if ga != 0.0 && gb != 0.0 {
                    sum += ga * gb * ctx.inv_var[i];
                }
            }
            ws.ata[col_a * n_basis + col_b] = sum;
        }
    }

    for a in 0..n_basis {
        for b in 0..a {
            ws.ata[a * n_basis + b] = ws.ata[b * n_basis + a];
        }
        // Small Tikhonov regularization for numerical stability when knots fall blueward of Ly-alpha break
        ws.ata[a * n_basis + a] += 1e-6;
    }

    solve_spd_into(
        &ws.ata,
        &ws.aty,
        n_basis,
        &mut ws.chol_l,
        &mut ws.chol_y,
        &mut ws.coeffs,
    );

    // Enforce physical non-negativity on emission-line amplitudes and re-solve active set once
    let mut clamped_any = false;
    for mask in ws.active_mask.iter_mut().take(n_basis) {
        *mask = true;
    }
    for c_idx in n_spline..n_basis {
        if ws.coeffs[c_idx] < 0.0 {
            ws.active_mask[c_idx] = false;
            ws.coeffs[c_idx] = 0.0;
            clamped_any = true;
        }
    }
    if clamped_any {
        ws.keep.clear();
        for k in 0..n_basis {
            if ws.active_mask[k] {
                ws.keep.push(k);
            }
        }
        let m = ws.keep.len();
        for ri in 0..m {
            let a = ws.keep[ri];
            ws.sub_b[ri] = ws.aty[a];
            for ci in 0..m {
                let b = ws.keep[ci];
                ws.sub_a[ri * m + ci] = ws.ata[a * n_basis + b];
            }
        }
        solve_spd_into(
            &ws.sub_a,
            &ws.sub_b,
            m,
            &mut ws.chol_l,
            &mut ws.chol_y,
            &mut ws.sub_x,
        );
        ws.coeffs[..n_basis].fill(0.0);
        for ri in 0..m {
            let a = ws.keep[ri];
            ws.coeffs[a] = if a >= n_spline {
                ws.sub_x[ri].max(0.0)
            } else {
                ws.sub_x[ri]
            };
        }
    }

    // Evaluate continuum into model_buf over each spline's compact non-zero support
    ws.model_buf[..n_w].fill(0.0);
    for k in 0..n_spline {
        let ck = ws.coeffs[k];
        if ck == 0.0 {
            continue;
        }
        let (s_lo, s_hi) = ctx.spline_bounds[k];
        if s_lo >= s_hi {
            continue;
        }
        let s_col = &ctx.raw_spline[k * n_w + s_lo..k * n_w + s_hi];
        for (dst, &sv) in ws.model_buf[s_lo..s_hi].iter_mut().zip(s_col.iter()) {
            *dst += ck * sv;
        }
    }
    for (slot, &igm) in ws.model_buf[..lya_idx].iter_mut().zip(ws.igm_buf[..lya_idx].iter()) {
        *slot *= igm;
    }

    let continuum = if compute_full_outputs {
        ws.model_buf[..n_w].to_vec()
    } else {
        Vec::new()
    };

    // Add emission lines only over their sparse [i_lo, i_hi) support windows
    for c_a in 0..n_lines {
        let amp = ws.coeffs[n_spline + c_a];
        if amp == 0.0 {
            continue;
        }
        let (_, lo_a, hi_a, off_a) = ws.line_meta[c_a];
        let vals_a = &ws.line_vals[off_a..off_a + (hi_a - lo_a)];
        for (k_i, &ga) in vals_a.iter().enumerate() {
            ws.model_buf[lo_a + k_i] += amp * ga;
        }
    }

    // Evaluate chi^2
    let mut chi2 = 0.0_f64;
    for i in 0..n_w {
        let resid = (flux[i] - ws.model_buf[i]) * ctx.inv_err[i];
        chi2 += resid * resid;
    }
    if !chi2.is_finite() {
        chi2 = 1.0e30;
    }

    let model = if compute_full_outputs {
        ws.model_buf[..n_w].to_vec()
    } else {
        Vec::new()
    };

    let mut line_areas = [0.0_f64; N_LINES];
    let mut line_area_errs = [0.0_f64; N_LINES];
    let mut line_cov = [[0.0_f64; N_LINES]; N_LINES];
    if compute_full_outputs {
        let cov = spd_inverse(&ws.ata, n_basis);
        for (col_a, &(line_a, _, _, _)) in ws.line_meta.iter().enumerate() {
            let ka = n_spline + col_a;
            line_areas[line_a] = ws.coeffs[ka].max(0.0);
            line_area_errs[line_a] = cov[ka * n_basis + ka].max(0.0).sqrt().max(1e-9);
            for (col_b, &(line_b, _, _, _)) in ws.line_meta.iter().enumerate() {
                line_cov[line_a][line_b] = cov[ka * n_basis + n_spline + col_b];
            }
        }
    }

    FitEval {
        chi2,
        n_params: n_basis,
        model,
        continuum,
        line_areas,
        line_area_errs,
        line_cov,
        line_in_cov,
    }
}

/// Compute Balmer decrement `E(B-V)` and `A_V` from fitted H-alpha and H-beta fluxes,
/// propagating the joint fit covariance `cov(F_Ha, F_Hb)` [`(1e-18 cgs)^2`] to first order.
fn compute_balmer_summary(lines: &[MsaexpLineMeasurement], cov_ha_hb_1e18: f64) -> MsaexpBalmerSummary {
    let ha = lines.iter().find(|l| l.name == "halpha");
    let hb = lines.iter().find(|l| l.name == "hbeta");
    match (ha, hb) {
        (Some(ha), Some(hb))
            if ha.in_coverage
                && hb.in_coverage
                && ha.flux_1e18_cgs > 0.0
                && hb.flux_1e18_cgs > 0.0
                && ha.snr >= 2.0
                && hb.snr >= 2.0 =>
        {
            let ratio = ha.flux_1e18_cgs / hb.flux_1e18_cgs;
            let ebv_raw = (2.5 / CCM89_K_HB_MINUS_K_HA) * (ratio / BALMER_INTRINSIC_HA_HB).log10();
            // d ln R = dF_a/F_a - dF_b/F_b, so var(ln R) includes the -2 cov term.
            let var_ln_ratio = (ha.flux_err_1e18_cgs / ha.flux_1e18_cgs).powi(2)
                + (hb.flux_err_1e18_cgs / hb.flux_1e18_cgs).powi(2)
                - 2.0 * cov_ha_hb_1e18 / (ha.flux_1e18_cgs * hb.flux_1e18_cgs);
            let sig_ln_ratio = var_ln_ratio.max(0.0).sqrt();
            let ebv_err = 2.5 / (CCM89_K_HB_MINUS_K_HA * std::f64::consts::LN_10) * sig_ln_ratio;
            let ebv = ebv_raw.clamp(0.0, 3.0);
            let av = 3.1 * ebv;
            MsaexpBalmerSummary {
                available: true,
                ha_hb_ratio: Some(ratio),
                ha_hb_ratio_err: Some(ratio * sig_ln_ratio),
                ebv_mag: Some(ebv),
                ebv_err_mag: Some(ebv_err),
                av_mag: Some(av),
                av_err_mag: Some(3.1 * ebv_err),
                note: format!(
                    "Case B (H-alpha/H-beta)_0 = 2.86, CCM89 R_V = 3.1; observed ratio = {:.2} +/- {:.2}{}",
                    ratio,
                    ratio * sig_ln_ratio,
                    if ebv_raw < 0.0 { "; ratio below Case B, E(B-V) clipped to 0" } else { "" }
                ),
            }
        }
        _ => MsaexpBalmerSummary {
            available: false,
            ha_hb_ratio: None,
            ha_hb_ratio_err: None,
            ebv_mag: None,
            ebv_err_mag: None,
            av_mag: None,
            av_err_mag: None,
            note: "H-alpha and H-beta not both detected at SNR >= 2 within the grating window."
                .to_string(),
        },
    }
}

/// Generate a canonical reproducible `run_msaexp.py` script using `gbrammer/msaexp`.
pub fn generate_run_msaexp_py(req: &MsaexpToolkitRequest, z_spec: f64) -> String {
    format!(
        r#"#!/usr/bin/env python3
"""Canonical JWST NIRSpec MSA extraction & redshift fitting script (gbrammer/msaexp).

Generated by HaloSight Dual-Engine msaexp Toolkit
Preset: {preset_id} | Grating: {grating_label} | Best-fit z_spec = {z_spec:.4}
"""

import matplotlib
matplotlib.use("Agg")
import msaexp.spectrum

# 1. msaexp SPEC1D file (replace with your own *.spec.fits; columns wave [um], flux, err [uJy])
SPECTRUM_FILE = "{preset_id}_{grating_slug}_spec.fits"
GRATING = "{grating_label}"

# 2. Configure redshift grid & joint spline + emission-line template fit
Z_MIN = {z_min:.3}
Z_MAX = {z_max:.3}
N_SPLINE = {n_spline}
SCALE_DISP = {lsf_scale:.2}  # compact-source MSA shutter LSF scaling
VEL_WIDTH_KMS = {vel:.1}

if __name__ == "__main__":
    print(f"Fitting {{SPECTRUM_FILE}} ({{GRATING}}) across z = {{Z_MIN:.2f}}..{{Z_MAX:.2f}}")
    # msaexp >= 0.9 returns (Figure, astropy Table, dict); the best redshift is data["z"]
    fig, sp, data = msaexp.spectrum.fit_redshift(
        SPECTRUM_FILE,
        z0=[Z_MIN, Z_MAX],
        nspline=N_SPLINE,
        scale_disp=SCALE_DISP,
        vel_width=VEL_WIDTH_KMS,
        is_prism=(GRATING == "PRISM/CLEAR"),
    )
    z_best = float(data["z"])
    print(f"Best-fit spectroscopic redshift z_spec = {{z_best:.5f}}")
"#,
        preset_id = req.preset_id,
        grating_label = req.grating.label(),
        grating_slug = req.grating.slug(),
        z_spec = z_spec,
        z_min = req.z_min,
        z_max = req.z_max,
        n_spline = req.n_spline,
        lsf_scale = req.lsf_scale,
        vel = req.velocity_disp_kms,
    )
}

/// Canonical BibTeX references for `msaexp` and JWST NIRSpec MSA.
pub fn msaexp_bibtex() -> String {
    r#"@software{Brammer2022msaexp,
  author       = {{Brammer}, Gabriel},
  title        = {{msaexp: NIRSpec analyis tools}},
  year         = 2023,
  publisher    = {Zenodo},
  doi          = {10.5281/zenodo.7299500},
  url          = {https://github.com/gbrammer/msaexp}
}

@article{Jakobsen2022NIRSpec,
  author       = {{Jakobsen}, P. and {Ferruit}, P. and {Alves de Oliveira}, C. and others},
  title        = {{The Near-Infrared Spectrograph (NIRSpec) on the James Webb Space Telescope. I. Overview of the instrument and its capabilities}},
  journal      = {\aap},
  year         = 2022,
  volume       = 661,
  pages        = {A80},
  doi          = {10.1051/0004-6361/202142663}
}

@article{Ferruit2022NIRSpecMSA,
  author       = {{Ferruit}, P. and {Jakobsen}, P. and {Giardino}, G. and others},
  title        = {{The Near-Infrared Spectrograph (NIRSpec) on the James Webb Space Telescope. II. Multi-object spectroscopy (MOS)}},
  journal      = {\aap},
  year         = 2022,
  volume       = 661,
  pages        = {A81},
  doi          = {10.1051/0004-6361/202142673}
}

@article{Inoue2014IGM,
  author       = {{Inoue}, Akio K. and {Shimizu}, Ikkoh and {Iwata}, Ikuru and {Tanaka}, Masayuki},
  title        = {{An updated analytic model for attenuation by the intergalactic medium}},
  journal      = {\mnras},
  year         = 2014,
  volume       = 442,
  number       = 2,
  pages        = {1805--1820},
  doi          = {10.1093/mnras/stu936}
}"#
    .to_string()
}

/// Execute the native Rust `msaexp` JWST NIRSpec MSA spectroscopy & redshift-fitting engine.
pub fn run_msaexp_toolkit(req: &MsaexpToolkitRequest) -> Result<MsaexpToolkitResult, String> {
    validate_request(req)?;
    let mut warnings: Vec<String> = Vec::new();

    let (wave, flux, err, trace_2d, z_true_input) = if let (Some(w), Some(f), Some(e)) = (
        req.custom_wave_um.as_ref(),
        req.custom_flux_ujy.as_ref(),
        req.custom_err_ujy.as_ref(),
    ) {
        // Keep every pixel inside the domain of the R(lambda) model; drop the rest with a warning.
        let keep: Vec<usize> = (0..w.len())
            .filter(|&i| (LSF_DOMAIN_UM.0..=LSF_DOMAIN_UM.1).contains(&w[i]))
            .collect();
        if keep.len() < MIN_CUSTOM_POINTS {
            return Err(format!(
                "only {} custom pixels lie within the NIRSpec R(lambda) domain [{:.2}, {:.2}] um (minimum {MIN_CUSTOM_POINTS})",
                keep.len(),
                LSF_DOMAIN_UM.0,
                LSF_DOMAIN_UM.1
            ));
        }
        if keep.len() < w.len() {
            warnings.push(format!(
                "Dropped {} of {} pixels outside [{:.2}, {:.2}] um.",
                w.len() - keep.len(),
                w.len(),
                LSF_DOMAIN_UM.0,
                LSF_DOMAIN_UM.1
            ));
        }
        let (w, f, e): (Vec<f64>, Vec<f64>, Vec<f64>) =
            (keep.iter().map(|&i| w[i]).collect(), keep.iter().map(|&i| f[i]).collect(), keep.iter().map(|&i| e[i]).collect());
        let (g_min, g_max) = req.grating.wave_bounds_um();
        let n_out = w.iter().filter(|&&x| x < g_min || x > g_max).count();
        if n_out > 0 {
            warnings.push(format!(
                "{n_out} pixels lie outside the nominal {} coverage [{g_min:.2}, {g_max:.2}] um; R(lambda) is extrapolated there.",
                req.grating.label()
            ));
        }
        let trace = build_trace_2d_from_1d(&w, &f, &e);
        (w, f, e, trace, None)
    } else {
        let (w, f, e, trace) = synthesize_and_extract_1d(req);
        (w, f, e, trace, Some(req.true_redshift))
    };

    let fit_ctx = MsaexpFitContext::new(&wave, &flux, &err, req.n_spline);
    let mut fit_ws = MsaexpFitWorkspace::new(wave.len(), req.n_spline);

    let chi2_at = |z: f64, ws: &mut MsaexpFitWorkspace| -> f64 {
        fit_at_redshift(
            z,
            &wave,
            &flux,
            req.grating,
            req.lsf_scale,
            req.velocity_disp_kms,
            &fit_ctx,
            ws,
            false,
        )
        .chi2
    };

    // 1. Coarse scan, uniform in ln(1+z), with the step tied to the narrowest line sigma
    //    so a line can never fall between two grid points.
    let sig_ln = min_line_sigma_ln(&wave, req.grating, req.lsf_scale, req.velocity_disp_kms);
    let ln_min = (1.0 + req.z_min).ln();
    let ln_max = (1.0 + req.z_max).ln();
    let n_coarse = (((ln_max - ln_min) / (COARSE_STEP_SIGMA * sig_ln)).ceil() as usize + 1)
        .clamp(64, MAX_Z_GRID);
    let step_ln = (ln_max - ln_min) / ((n_coarse - 1) as f64);
    if step_ln > 1.01 * COARSE_STEP_SIGMA * sig_ln {
        warnings.push(format!(
            "Redshift grid capped at {MAX_Z_GRID} points: step {:.1} line sigma. Narrow z_min..z_max for a complete search.",
            step_ln / sig_ln
        ));
    }
    let coarse_z: Vec<f64> = (0..n_coarse)
        .map(|k| (ln_min + step_ln * k as f64).exp() - 1.0)
        .collect();
    let coarse_chi2: Vec<f64> = coarse_z.iter().map(|&z| chi2_at(z, &mut fit_ws)).collect();

    // 2. Refine the deepest coarse local minima (up to MAX_REFINED_MINIMA) so competing
    //    line identifications are never missed even when a high-SNR line falls mid-step on the coarse grid.
    let mut minima: Vec<usize> = (0..n_coarse)
        .filter(|&k| {
            let c = coarse_chi2[k];
            (k == 0 || c < coarse_chi2[k - 1]) && (k + 1 == n_coarse || c <= coarse_chi2[k + 1])
        })
        .collect();
    minima.sort_by(|&a, &b| coarse_chi2[a].total_cmp(&coarse_chi2[b]));
    minima.truncate(MAX_REFINED_MINIMA);
    let mut refined: Vec<(f64, f64)> = Vec::with_capacity(minima.len() * 21);
    let mut solutions: Vec<(f64, f64)> = Vec::with_capacity(minima.len());
    for &k in &minima {
        let lc = (1.0 + coarse_z[k]).ln();
        let mut best = (coarse_z[k], coarse_chi2[k]);
        for s in 0..=20 {
            let l = (lc - step_ln + step_ln * (s as f64) / 10.0).clamp(ln_min, ln_max);
            let z = l.exp() - 1.0;
            let c = chi2_at(z, &mut fit_ws);
            refined.push((z, c));
            if c < best.1 {
                best = (z, c);
            }
        }
        solutions.push(best);
    }
    let (mut z_best, mut chi2_min) = solutions
        .iter()
        .copied()
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .unwrap_or((coarse_z[0], coarse_chi2[0]));

    // 3. Fine p(z) around the best minimum. The window adapts until both edges are
    //    excluded (delta chi2 >= WINDOW_EDGE_DCHI2) and the peak spans >= 10 grid steps,
    //    so z_err is the posterior width and not a grid-spacing artifact.
    let mut half = 6.0 * sig_ln;
    let mut window: Vec<(f64, f64)> = Vec::new();
    let (mut z16, mut z84) = (z_best, z_best);
    for _ in 0..12 {
        let center = (1.0 + z_best).ln();
        let lo = (center - half).max(ln_min);
        let hi = (center + half).min(ln_max);
        let dl = (hi - lo) / ((N_POSTERIOR_WINDOW - 1) as f64);
        window = (0..N_POSTERIOR_WINDOW)
            .map(|i| {
                let z = (lo + dl * i as f64).exp() - 1.0;
                (z, chi2_at(z, &mut fit_ws))
            })
            .collect();
        if let Some(&(z, c)) = window.iter().min_by(|a, b| a.1.total_cmp(&b.1)) {
            if c < chi2_min {
                chi2_min = c;
                z_best = z;
            }
        }
        (z16, z84) = posterior_quantiles(&window, chi2_min);
        let open_lo = lo > ln_min && window[0].1 - chi2_min < WINDOW_EDGE_DCHI2;
        let open_hi = hi < ln_max && window[N_POSTERIOR_WINDOW - 1].1 - chi2_min < WINDOW_EDGE_DCHI2;
        let width_ln = 0.5 * ((1.0 + z84).ln() - (1.0 + z16).ln());
        if open_lo || open_hi {
            half *= 3.0;
        } else if width_ln < 10.0 * dl && half > 1e-9 {
            half = (8.0 * width_ln).max(1e-9);
        } else {
            break;
        }
    }
    let z_err = 0.5 * (z84 - z16);

    // Best competing solution: lowest refined minimum separated by > ALT_SEPARATION_SIGMA line sigmas.
    let ln_best = (1.0 + z_best).ln();
    let alt = solutions
        .iter()
        .copied()
        .filter(|&(z, _)| ((1.0 + z).ln() - ln_best).abs() > ALT_SEPARATION_SIGMA * sig_ln)
        .min_by(|a, b| a.1.total_cmp(&b.1));

    // Full evaluation at z_best
    let best_fit = fit_at_redshift(
        z_best,
        &wave,
        &flux,
        req.grating,
        req.lsf_scale,
        req.velocity_disp_kms,
        &fit_ctx,
        &mut fit_ws,
        true,
    );
    chi2_min = best_fit.chi2;

    // p(z) curve for display: coarse grid binned to its per-bin minimum (keeps every dip),
    // plus refined and posterior-window points.
    let bin = n_coarse.div_ceil(MAX_PZ_COARSE_POINTS).max(1);
    let mut pz_raw: Vec<(f64, f64)> = coarse_z
        .chunks(bin)
        .zip(coarse_chi2.chunks(bin))
        .filter_map(|(zs, cs)| {
            zs.iter()
                .copied()
                .zip(cs.iter().copied())
                .min_by(|a, b| a.1.total_cmp(&b.1))
        })
        .chain(refined)
        .chain(window)
        .collect();
    pz_raw.push((z_best, chi2_min));
    pz_raw.sort_by(|a, b| a.0.total_cmp(&b.0));
    pz_raw.dedup_by(|a, b| (a.0 - b.0).abs() < 1e-12);

    let chi2_min_safe = if chi2_min.is_finite() { chi2_min } else { 0.0 };
    let mut unnorm_pdf: Vec<f64> = pz_raw
        .iter()
        .map(|&(_, c2)| {
            if c2.is_finite() {
                (-0.5 * (c2 - chi2_min_safe).max(0.0)).exp()
            } else {
                0.0
            }
        })
        .collect();
    let mut area = 0.0;
    for i in 1..pz_raw.len() {
        let dz = (pz_raw[i].0 - pz_raw[i - 1].0).max(0.0);
        area += 0.5 * dz * (unnorm_pdf[i] + unnorm_pdf[i - 1]);
    }
    let norm = if area > 1e-30 { 1.0 / area } else { 1.0 };
    for p in &mut unnorm_pdf {
        *p *= norm;
    }

    let pz_curve: Vec<MsaexpRedshiftPoint> = pz_raw
        .into_iter()
        .zip(unnorm_pdf)
        .map(|((z, chi2), pdf)| MsaexpRedshiftPoint { z, chi2, pdf })
        .collect();

    // 4. Build 1D spectrum output
    let mut lsf_r_vals = Vec::with_capacity(wave.len());
    let mut spectrum = Vec::with_capacity(wave.len());
    for i in 0..wave.len() {
        let r = nirspec_lsf_r(req.grating, wave[i], req.lsf_scale);
        lsf_r_vals.push(r);
        spectrum.push(MsaexpSpectrumPoint {
            wave_um: wave[i],
            flux_ujy: flux[i],
            err_ujy: err[i],
            model_ujy: best_fit.model[i],
            continuum_ujy: best_fit.continuum[i],
            lsf_r: r,
            lsf_fwhm_um: wave[i] / r,
        });
    }
    lsf_r_vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median_lsf_r = lsf_r_vals[lsf_r_vals.len() / 2];

    // 5. Build emission-line table
    let mut lines = Vec::with_capacity(EMISSION_LINES.len());
    let mut n_lines_detected = 0usize;
    for (idx, spec) in EMISSION_LINES.iter().enumerate() {
        let obs_w = spec.rest_wave_um * (1.0 + z_best);
        let in_cov = best_fit.line_in_cov[idx];
        let r_eff = nirspec_lsf_r(req.grating, obs_w, req.lsf_scale);
        let fwhm_lsf_kms = C_KMS / r_eff;
        let fwhm_vel_kms = FWHM_TO_SIGMA * req.velocity_disp_kms;
        let fwhm_kms = (fwhm_lsf_kms * fwhm_lsf_kms + fwhm_vel_kms * fwhm_vel_kms).sqrt();

        let (flux_1e18, flux_err_1e18, snr, ew_rest, cont_local) = if in_cov {
            let f18 = area_ujy_um_to_line_flux_1e18(best_fit.line_areas[idx], obs_w);
            let e18 = area_ujy_um_to_line_flux_1e18(best_fit.line_area_errs[idx], obs_w).max(1e-6);
            let snr_val = (f18 / e18).max(0.0);
            if snr_val >= 3.0 {
                n_lines_detected += 1;
            }
            // Local continuum at nearest wavelength pixel
            let nearest = wave
                .iter()
                .enumerate()
                .min_by(|(_, a), (_, b)| {
                    ((*a) - obs_w)
                        .abs()
                        .partial_cmp(&((*b) - obs_w).abs())
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .map(|(i, _)| i)
                .unwrap_or(0);
            let c_ujy = best_fit.continuum[nearest].max(1e-4);
            // EW_obs [um] = area_ujy_um / c_ujy => EW_rest [A] = (area / c_ujy) * 1e4 / (1 + z)
            let ew_r = ((best_fit.line_areas[idx] / c_ujy) * 1.0e4 / (1.0 + z_best))
                .clamp(0.0, 50_000.0);
            (f18, e18, snr_val, ew_r, c_ujy)
        } else {
            (0.0, 0.0, 0.0, 0.0, 0.0)
        };

        lines.push(MsaexpLineMeasurement {
            name: spec.name.to_string(),
            label: spec.label.to_string(),
            rest_wave_um: spec.rest_wave_um,
            obs_wave_um: obs_w,
            in_coverage: in_cov,
            flux_1e18_cgs: flux_1e18,
            flux_err_1e18_cgs: flux_err_1e18,
            snr,
            ew_rest_angstrom: ew_rest,
            fwhm_kms,
            continuum_ujy: cont_local,
        });
    }

    let ha_i = EMISSION_LINES.iter().position(|l| l.name == "halpha").unwrap_or(0);
    let hb_i = EMISSION_LINES.iter().position(|l| l.name == "hbeta").unwrap_or(0);
    let conv = |w_um: f64| area_ujy_um_to_line_flux_1e18(1.0, w_um);
    let cov_ha_hb_1e18 = best_fit.line_cov[ha_i][hb_i]
        * conv(EMISSION_LINES[ha_i].rest_wave_um * (1.0 + z_best))
        * conv(EMISSION_LINES[hb_i].rest_wave_um * (1.0 + z_best));
    let balmer = compute_balmer_summary(&lines, cov_ha_hb_1e18);

    let dchi2_alt = alt.map(|(_, c)| (c - chi2_min).max(0.0));
    let (z_quality, z_quality_note) = if n_lines_detected == 0 {
        (
            "no_detection",
            "No emission line at SNR >= 3: the redshift is not constrained by lines.".to_string(),
        )
    } else if n_lines_detected == 1 {
        let label = lines.iter().find(|l| l.snr >= 3.0).map_or("", |l| l.label.as_str());
        (
            "single_line",
            format!("Only {label} is detected: z depends on the line identification."),
        )
    } else if let (Some((z_a, _)), Some(d)) = (alt, dchi2_alt.filter(|&d| d < AMBIGUOUS_DCHI2)) {
        (
            "ambiguous",
            format!("A second solution at z = {z_a:.4} is within delta chi2 = {d:.1}."),
        )
    } else {
        ("ok", format!("{n_lines_detected} lines at SNR >= 3."))
    };
    let dof = wave.len().saturating_sub(best_fit.n_params).max(1);
    let reduced_chi2 = chi2_min / (dof as f64);

    let run_msaexp_py = generate_run_msaexp_py(req, z_best);
    let bibtex = msaexp_bibtex();

    Ok(MsaexpToolkitResult {
        preset_id: req.preset_id.clone(),
        grating: req.grating,
        grating_label: req.grating.label().to_string(),
        engine_used: "rust-msaexp-native".to_string(),
        z_spec: z_best,
        z_err,
        z_true_input,
        chi2_min,
        reduced_chi2,
        dof,
        n_lines_detected,
        wave_min_um: wave[0],
        wave_max_um: wave[wave.len() - 1],
        median_lsf_r,
        balmer,
        spectrum,
        pz_curve,
        lines,
        trace_2d,
        run_msaexp_py,
        bibtex,
        z_quality: z_quality.to_string(),
        z_quality_note,
        z_alt: alt.map(|(z, _)| z),
        dchi2_alt,
        z_grid_points: n_coarse,
        warnings,
    })
}

/// Probe whether local Python has `msaexp` (and `astropy`) installed using a
/// bounded-timeout subprocess (`subprocess_probe`), cached for 60 seconds.
/// Never leaks raw host filesystem paths in the returned payload.
pub fn detect_local_msaexp_bridge() -> MsaexpBridgeStatus {
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref cached)) = *guard {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let status = probe_local_msaexp_uncached();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

fn probe_local_msaexp_uncached() -> MsaexpBridgeStatus {
    let mut msaexp_version: Option<String> = None;
    let mut astropy_version: Option<String> = None;

    for python_bin in ["python3", "python"] {
        let mut cmd = Command::new(python_bin);
        cmd.args([
            "-c",
            "import json\n\
             out = {}\n\
             for mod in ('msaexp', 'astropy'):\n\
                 try:\n\
                     m = __import__(mod)\n\
                     out[mod] = str(getattr(m, '__version__', 'installed'))\n\
                 except Exception:\n\
                     out[mod] = None\n\
             print(json.dumps(out))",
        ]);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    msaexp_version = val
                        .get("msaexp")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    astropy_version = val
                        .get("astropy")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    break;
                }
            }
        }
    }

    let python_bridge_available = msaexp_version.is_some();
    let note = if python_bridge_available {
        "Native Rust engine runs in this panel. Local msaexp detected: the SED Workbench runs upstream spectrum.fit_redshift on 1D spectra, and run_msaexp.py runs it on a SPEC1D file."
            .to_string()
    } else {
        "Native Rust engine runs in this panel. Install msaexp to run upstream spectrum.fit_redshift from the SED Workbench or run_msaexp.py."
            .to_string()
    };

    MsaexpBridgeStatus {
        native_available: true,
        native_engine: "rust-msaexp-native".to_string(),
        python_bridge_available,
        msaexp_version,
        astropy_version,
        install_command: "pip install msaexp astropy".to_string(),
        note,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nirspec_lsf_curves_are_physical_and_monotonic_where_expected() {
        let r_prism_115 = nirspec_lsf_r(NirspecGrating::PrismClear, 1.15, 1.0);
        let r_prism_500 = nirspec_lsf_r(NirspecGrating::PrismClear, 5.00, 1.0);
        assert!(r_prism_115 > 25.0 && r_prism_115 < 45.0);
        assert!(r_prism_500 > 240.0 && r_prism_500 < 360.0);

        let r_g235_lo = nirspec_lsf_r(NirspecGrating::G235mF170lp, 1.70, 1.0);
        let r_g235_hi = nirspec_lsf_r(NirspecGrating::G235mF170lp, 3.10, 1.0);
        assert!(r_g235_hi > r_g235_lo);
        assert!(r_g235_lo > 650.0 && r_g235_hi < 1400.0);
    }

    #[test]
    fn msaexp_recovers_high_z_prism_redshift_and_oiii_lines() {
        let req = MsaexpToolkitRequest {
            preset_id: "glass_z7_oiii".to_string(),
            grating: NirspecGrating::PrismClear,
            true_redshift: 7.20,
            z_min: 0.2,
            z_max: 14.5,
            snr_continuum: 20.0,
            continuum_ujy: 0.50,
            line_strength: 1.8,
            dust_ebv: 0.10,
            velocity_disp_kms: 80.0,
            lsf_scale: 1.3,
            n_spline: 6,
            seed: 42,
            custom_wave_um: None,
            custom_flux_ujy: None,
            custom_err_ujy: None,
        };
        let res = run_msaexp_toolkit(&req).expect("msaexp run should succeed");
        assert!(
            (res.z_spec - 7.20).abs() < 0.08,
            "expected z_spec ~ 7.20, got {}",
            res.z_spec
        );
        assert!(res.z_err.is_finite() && res.z_err > 0.0);
        assert!(res.reduced_chi2.is_finite() && res.reduced_chi2 < 3.0);
        assert!(res.n_lines_detected >= 2);
        let oiii5007 = res.lines.iter().find(|l| l.name == "oiii_5007").unwrap();
        assert!(oiii5007.in_coverage);
        assert!(oiii5007.snr > 5.0, "expected strong [OIII]5007 detection");
        assert_eq!(res.trace_2d.n_spatial, 15);
        assert!(!res.pz_curve.is_empty());
    }

    #[test]
    fn msaexp_recovers_g235m_redshift_and_balmer_decrement_ebv() {
        let req = MsaexpToolkitRequest {
            preset_id: "ceers_z2_balmer".to_string(),
            grating: NirspecGrating::G235mF170lp,
            true_redshift: 2.55,
            z_min: 1.5,
            z_max: 3.5,
            snr_continuum: 25.0,
            continuum_ujy: 1.2,
            line_strength: 2.0,
            dust_ebv: 0.35,
            velocity_disp_kms: 95.0,
            lsf_scale: 1.2,
            n_spline: 5,
            seed: 7,
            custom_wave_um: None,
            custom_flux_ujy: None,
            custom_err_ujy: None,
        };
        let res = run_msaexp_toolkit(&req).expect("g235m balmer run should succeed");
        assert!(
            (res.z_spec - 2.55).abs() < 0.02,
            "expected z_spec ~ 2.55, got {}",
            res.z_spec
        );
        assert!(res.balmer.available, "H-alpha & H-beta should both be in G235M at z=2.55");
        let ebv = res.balmer.ebv_mag.unwrap();
        assert!(
            (ebv - 0.35).abs() < 0.25,
            "expected E(B-V) near 0.35, got {ebv}"
        );
    }

    #[test]
    fn msaexp_rejects_invalid_and_non_finite_inputs() {
        let bad = MsaexpToolkitRequest {
            true_redshift: f64::NAN,
            ..Default::default()
        };
        assert!(run_msaexp_toolkit(&bad).is_err());

        let bad2 = MsaexpToolkitRequest {
            z_min: 5.0,
            z_max: 4.0,
            ..Default::default()
        };
        assert!(run_msaexp_toolkit(&bad2).is_err());

        let bad3 = MsaexpToolkitRequest {
            preset_id: "bad\"\nimport os".to_string(),
            ..Default::default()
        };
        assert!(run_msaexp_toolkit(&bad3).is_err());

        // Custom spectra with too few pixels inside the R(lambda) domain must be rejected
        let oob_wave: Vec<f64> = (0..24).map(|i| 10.0 + (i as f64) * 0.4).collect();
        let oob_flux = vec![1.0; oob_wave.len()];
        let oob_err = vec![0.1; oob_wave.len()];
        let bad_oob = MsaexpToolkitRequest {
            grating: NirspecGrating::PrismClear,
            custom_wave_um: Some(oob_wave),
            custom_flux_ujy: Some(oob_flux),
            custom_err_ujy: Some(oob_err),
            ..Default::default()
        };
        let err = run_msaexp_toolkit(&bad_oob).unwrap_err();
        assert!(
            err.contains("R(lambda) domain"),
            "expected R(lambda) domain error, got: {err}"
        );

        // An in-band custom wavelength subset for G235M/F170LP (1.66..3.17 um) must succeed
        let sub_wave: Vec<f64> = (0..32).map(|i| 1.80 + (i as f64) * 0.03).collect();
        let sub_flux = vec![0.8; sub_wave.len()];
        let sub_err = vec![0.05; sub_wave.len()];
        let ok_sub = MsaexpToolkitRequest {
            grating: NirspecGrating::G235mF170lp,
            z_min: 1.5,
            z_max: 3.5,
            custom_wave_um: Some(sub_wave),
            custom_flux_ujy: Some(sub_flux),
            custom_err_ujy: Some(sub_err),
            ..Default::default()
        };
        let sub_res = run_msaexp_toolkit(&ok_sub).expect("in-band custom subset should succeed");
        assert_eq!(sub_res.spectrum.len(), 32);
    }

    #[test]
    fn ccm89_uv_curve_is_continuous_across_3030_angstrom_and_presets_resolve() {
        let k_opt = ccm89_k_lambda(0.3031);
        let k_uv = ccm89_k_lambda(0.3029);
        assert!(
            (k_uv - k_opt).abs() < 0.05,
            "CCM89 must be continuous at x=3.3 (3030 A): k_opt={k_opt}, k_uv={k_uv}"
        );
        assert!(
            ccm89_k_lambda(0.25) > ccm89_k_lambda(0.35),
            "UV 2500 A must be more attenuated than 3500 A"
        );
        let ceers = try_msaexp_preset_request("ceers_z2_balmer").expect("ceers preset must exist");
        assert_eq!(ceers.grating, NirspecGrating::G235mF170lp);
        assert!((ceers.true_redshift - 2.55).abs() < 1.0e-9);
        assert!(try_msaexp_preset_request("nonexistent_preset").is_none());
    }

    #[test]
    fn perf_b19_spd_diag_inverse_and_workspace_parity() {
        // 3x3 SPD matrix [[4, 1, 0], [1, 3, 1], [0, 1, 2]] => det = 18, inv diag = [5/18, 8/18, 11/18]
        let a = [4.0, 1.0, 0.0, 1.0, 3.0, 1.0, 0.0, 1.0, 2.0];
        let diag = spd_diag_inverse(&a, 3);
        assert!((diag[0] - 5.0 / 18.0).abs() < 1.0e-12);
        assert!((diag[1] - 8.0 / 18.0).abs() < 1.0e-12);
        assert!((diag[2] - 11.0 / 18.0).abs() < 1.0e-12);

        // High-z spectrum exercises piecewise IGM Lyman-alpha break adjustment path
        let req = MsaexpToolkitRequest {
            true_redshift: 7.5,
            z_min: 5.0,
            z_max: 10.0,
            ..Default::default()
        };
        let res = run_msaexp_toolkit(&req).expect("high-z msaexp run should succeed");
        assert!(
            (res.z_spec - 7.5).abs() < 0.05,
            "expected z_spec near 7.5, got {}",
            res.z_spec
        );
    }

    #[test]
    fn deserialize_expands_preset_and_applies_explicit_overrides() {
        let jades: MsaexpToolkitRequest =
            serde_json::from_str(r#"{"preset_id":"jades_gs_z14"}"#).expect("valid preset JSON");
        assert_eq!(jades.preset_id, "jades_gs_z14");
        assert!((jades.true_redshift - 14.32).abs() < 1e-9);
        assert!((jades.z_min - 6.0).abs() < 1e-9);
        assert!((jades.snr_continuum - 14.0).abs() < 1e-9);
        assert_eq!(jades.seed, 14);

        let ceers_override: MsaexpToolkitRequest = serde_json::from_str(
            r#"{"preset_id":"ceers_z2_balmer","snr_continuum":40.0,"dust_ebv":0.15}"#,
        )
        .expect("valid preset + override JSON");
        assert_eq!(ceers_override.preset_id, "ceers_z2_balmer");
        assert_eq!(ceers_override.grating, NirspecGrating::G235mF170lp);
        assert!((ceers_override.true_redshift - 2.55).abs() < 1e-9);
        assert!((ceers_override.snr_continuum - 40.0).abs() < 1e-9);
        assert!((ceers_override.dust_ebv - 0.15).abs() < 1e-9);
    }

    #[test]
    fn a56a_15_bin_averaged_gaussian_conserves_flux_on_undersampled_grating() {
        // G235M has dw ~ 0.00291 um; at lsf_scale = 2.5, v_disp = 20 km/s, sigma_tot ~ 0.00043 um
        // (dw / sigma_tot ~ 6.8). Point sampling lost 98.3% flux between pixels and overshot 270% on-pixel.
        let wave = nirspec_wave_grid_um(NirspecGrating::G235mF170lp);
        let mid = wave.len() / 2;
        let obs_w_on_pix = wave[mid];
        let obs_w_mid_pix = 0.5 * (wave[mid] + wave[mid + 1]);

        for &obs_w in &[obs_w_on_pix, obs_w_mid_pix] {
            let r_eff = nirspec_lsf_r(NirspecGrating::G235mF170lp, obs_w, 2.5);
            let sig_lsf = obs_w / (FWHM_TO_SIGMA * r_eff);
            let sig_vel = obs_w * (20.0 / C_KMS);
            let sig_tot = (sig_lsf * sig_lsf + sig_vel * sig_vel).sqrt();
            let inv_sqrt2_sig = 1.0 / (std::f64::consts::SQRT_2 * sig_tot);

            let mut integral = 0.0;
            for i in 0..wave.len() {
                let (w_lo, w_hi) = pixel_bin_edges(&wave, i);
                integral += bin_averaged_gaussian(w_lo, w_hi, obs_w, inv_sqrt2_sig) * (w_hi - w_lo);
            }
            assert!(
                (integral - 1.0).abs() < 1.0e-5,
                "bin-averaged Gaussian must conserve unit area at obs_w={obs_w:.5} (got {integral:.8})"
            );
        }
    }

    #[test]
    fn a56a_28_custom_flux_bounds_prevent_overflow() {
        let wave = nirspec_wave_grid_um(NirspecGrating::PrismClear);
        let n = wave.len();
        let bad_flux = MsaexpToolkitRequest {
            custom_wave_um: Some(wave.clone()),
            custom_flux_ujy: Some(vec![1.0e200; n]),
            custom_err_ujy: Some(vec![1.0; n]),
            ..Default::default()
        };
        assert!(
            run_msaexp_toolkit(&bad_flux).is_err(),
            "extreme custom_flux_ujy (> 1e12) must be rejected"
        );

        let bad_err = MsaexpToolkitRequest {
            custom_wave_um: Some(wave),
            custom_flux_ujy: Some(vec![1.0; n]),
            custom_err_ujy: Some(vec![1.0e-20; n]),
            ..Default::default()
        };
        assert!(
            run_msaexp_toolkit(&bad_err).is_err(),
            "sub-1e-9 custom_err_ujy must be rejected"
        );
    }

    #[test]
    fn wave103d_msaexp_spline_streaming_2d_and_fit_golden_parity() {
        // 1. Verify division-free spline_basis matches exact center/h definition to <= 1e-12
        for &n_basis in &[4usize, 8, 14] {
            let h = 1.0 / ((n_basis - 1) as f64);
            for k in 0..n_basis {
                let center = (k as f64) * h;
                for step in 0..=40 {
                    let t = (step as f64) / 40.0;
                    let got = spline_basis(t, k, n_basis);
                    let u = (t - center).abs() / h;
                    let expected = if u < 1.0 {
                        1.0 - 1.5 * u * u + 0.75 * u * u * u
                    } else if u < 2.0 {
                        let v = 2.0 - u;
                        0.25 * v * v * v
                    } else {
                        0.0
                    };
                    assert!(
                        (got - expected).abs() <= 1e-12,
                        "spline_basis parity mismatch: n={n_basis}, k={k}, t={t}, got={got}, expected={expected}"
                    );
                }
            }
        }

        // 2. Verify full msaexp synthesis + multi-z redshift recovery & precomputed bin-edge fit
        let req = MsaexpToolkitRequest {
            grating: NirspecGrating::PrismClear,
            true_redshift: 7.45,
            z_min: 6.8,
            z_max: 8.2,
            n_spline: 6,
            seed: 4242,
            ..Default::default()
        };
        let res = run_msaexp_toolkit(&req).expect("msaexp toolkit run should succeed");
        assert!(
            (res.z_spec - req.true_redshift).abs() < 0.05,
            "recovered z={} should track true z={}",
            res.z_spec,
            req.true_redshift
        );
        assert_eq!(res.trace_2d.image_snr.len(), res.trace_2d.n_spatial * res.trace_2d.n_wave);
        assert!(res.trace_2d.image_snr.iter().all(|v| v.is_finite()));
        assert!(res.chi2_min.is_finite() && res.chi2_min > 0.0);
    }

    fn ceers() -> MsaexpToolkitRequest {
        msaexp_preset_request("ceers_z2_balmer").unwrap()
    }

    /// Audit r2 regression: on z 0.1-15 the old 320-point grid stepped ~18 line sigmas and
    /// reported a z whose chi2 was far above the truth's (16/30 wrong). The search must now
    /// always return the global minimum, recover z whenever >= 2 lines are in coverage, and
    /// flag every remaining (single-line) degeneracy.
    #[test]
    fn zsearch_wide_grid_finds_global_minimum_g235m_sweep() {
        let base = ceers();
        for k in 0..30 {
            let zt = 1.6 + 5.6 * (k as f64) / 29.0;
            let wide = MsaexpToolkitRequest { true_redshift: zt, z_min: 0.1, z_max: 15.0, ..base.clone() };
            let res = run_msaexp_toolkit(&wide).unwrap();
            let near = MsaexpToolkitRequest { z_min: zt - 0.05, z_max: zt + 0.05, ..wide.clone() };
            let truth = run_msaexp_toolkit(&near).unwrap();
            assert!(
                // 0.01 absorbs sub-step differences between the two fine posterior grids.
                res.chi2_min <= truth.chi2_min + 0.01,
                "zt={zt:.4}: reported z={:.4} chi2={:.2} but chi2 near truth is {:.2}",
                res.z_spec,
                res.chi2_min,
                truth.chi2_min
            );
            let correct = (res.z_spec - zt).abs() / (1.0 + zt) < 1e-3;
            // [OIII]5007 leaves G235M at z = 5.33; beyond that only [OII] remains.
            if zt < 5.3 {
                assert!(correct, "zt={zt:.4}: got z={:.4} ({})", res.z_spec, res.z_quality);
            }
            if !correct {
                assert_ne!(res.z_quality, "ok", "zt={zt:.4}: wrong z={:.4} reported as ok", res.z_spec);
            }
        }
    }

    #[test]
    fn zsearch_prism_default_grid_recovers_audit_cases() {
        for zt in [9.0085, 11.754] {
            let req = MsaexpToolkitRequest { true_redshift: zt, ..Default::default() };
            let res = run_msaexp_toolkit(&req).unwrap();
            assert!(
                (res.z_spec - zt).abs() / (1.0 + zt) < 2e-3,
                "PRISM zt={zt}: got {}",
                res.z_spec
            );
            assert!(res.z_grid_points > 1000, "coarse grid must resolve PRISM lines");
        }
    }

    /// z_err used to be the coarse grid spacing or a floor at R(2 um); it must now be the
    /// posterior width, independent of z_min..z_max, and calibrated against seed scatter.
    #[test]
    fn z_err_is_grid_invariant_and_calibrated() {
        let base = ceers();
        let errs: Vec<f64> = [(0.1, 15.0), (2.4, 2.7), (2.5, 2.6)]
            .iter()
            .map(|&(lo, hi)| run_msaexp_toolkit(&MsaexpToolkitRequest { z_min: lo, z_max: hi, ..base.clone() }).unwrap().z_err)
            .collect();
        for e in &errs {
            assert!((e / errs[0] - 1.0).abs() < 0.02, "G235M z_err not grid invariant: {errs:?}");
        }
        let floor = 3.55 / (10.0 * nirspec_lsf_r(NirspecGrating::G235mF170lp, 2.0, base.lsf_scale));
        assert!((errs[0] - floor).abs() > 0.1 * floor, "z_err must not equal the removed floor");

        let prism: Vec<f64> = [(0.1, 15.0), (7.0, 7.4)]
            .iter()
            .map(|&(lo, hi)| run_msaexp_toolkit(&MsaexpToolkitRequest { z_min: lo, z_max: hi, ..Default::default() }).unwrap().z_err)
            .collect();
        assert!((prism[1] / prism[0] - 1.0).abs() < 0.02, "PRISM z_err not grid invariant: {prism:?}");

        let covered = (1..=20u64)
            .filter(|&seed| {
                let res = run_msaexp_toolkit(&MsaexpToolkitRequest { seed, ..base.clone() }).unwrap();
                (res.z_spec - base.true_redshift).abs() < 2.0 * res.z_err
            })
            .count();
        assert!(covered >= 16, "z within 2 z_err for only {covered}/20 seeds");
    }

    #[test]
    fn noise_only_and_single_line_spectra_are_flagged() {
        for seed in 1..=4u64 {
            let req = MsaexpToolkitRequest { line_strength: 0.0, seed, z_min: 0.1, z_max: 15.0, ..ceers() };
            let res = run_msaexp_toolkit(&req).unwrap();
            assert_ne!(res.z_quality, "ok", "noise-only seed {seed} reported ok: {}", res.z_quality_note);
            assert!(!res.z_quality_note.is_empty());
        }
        // One isolated emission line on a flat continuum (G395M).
        let n = 600;
        let wave: Vec<f64> = (0..n).map(|i| 2.90 + 2.35 * (i as f64) / ((n - 1) as f64)).collect();
        let mut rng = DetRng::new(11);
        let sig = 4.0 / (FWHM_TO_SIGMA * nirspec_lsf_r(NirspecGrating::G395mF290lp, 4.0, 1.3));
        let flux: Vec<f64> = wave
            .iter()
            .map(|&w| 1.0 + 6.0 * (-0.5 * ((w - 4.0) / sig).powi(2)).exp() + 0.05 * rng.next_normal())
            .collect();
        let req = MsaexpToolkitRequest {
            preset_id: "custom".to_string(),
            grating: NirspecGrating::G395mF290lp,
            z_min: 0.1,
            z_max: 15.0,
            custom_wave_um: Some(wave),
            custom_flux_ujy: Some(flux),
            custom_err_ujy: Some(vec![0.05; n]),
            ..Default::default()
        };
        let res = run_msaexp_toolkit(&req).unwrap();
        assert_ne!(
            res.z_quality,
            "ok",
            "single-line spectrum reported ok (z={}, note={}, alt={:?}, dchi2_alt={:?}, lines={:?})",
            res.z_spec,
            res.z_quality_note,
            res.z_alt,
            res.dchi2_alt,
            res.lines
                .iter()
                .filter(|l| l.snr >= 2.5)
                .map(|l| (l.name.as_str(), l.snr))
                .collect::<Vec<_>>()
        );
        assert!(res.trace_2d.synthetic_from_1d, "2D trace from 1D input must be flagged");
        assert!(!run_msaexp_toolkit(&ceers()).unwrap().trace_2d.synthetic_from_1d);
    }

    /// Balmer E(B-V) now carries a propagated 1-sigma error; it must cover the injected
    /// E(B-V) = 0.35 at the expected rate over independent noise draws.
    #[test]
    fn balmer_ebv_uncertainty_covers_input_across_seeds() {
        let base = ceers();
        let mut covered = 0;
        for seed in 1..=20u64 {
            let res = run_msaexp_toolkit(&MsaexpToolkitRequest { seed, ..base.clone() }).unwrap();
            let b = &res.balmer;
            assert!(b.available, "seed {seed}: Balmer decrement unavailable");
            let (ebv, err) = (b.ebv_mag.unwrap(), b.ebv_err_mag.unwrap());
            assert!(err > 0.0 && err.is_finite());
            assert!((b.av_err_mag.unwrap() - 3.1 * err).abs() < 1e-12);
            assert!(b.ha_hb_ratio_err.unwrap() > 0.0);
            if (ebv - base.dust_ebv).abs() < 2.0 * err {
                covered += 1;
            }
        }
        assert!(covered >= 16, "E(B-V) within 2 sigma for only {covered}/20 seeds");
    }

    #[test]
    fn custom_pixels_outside_nominal_coverage_are_kept_and_out_of_domain_dropped() {
        let n = 400;
        let wave: Vec<f64> = (0..n).map(|i| 2.70 + 2.95 * (i as f64) / ((n - 1) as f64)).collect();
        let req = MsaexpToolkitRequest {
            preset_id: "custom".to_string(),
            grating: NirspecGrating::G395mF290lp,
            z_min: 0.1,
            z_max: 8.0,
            custom_flux_ujy: Some(vec![1.0; n]),
            custom_err_ujy: Some(vec![0.1; n]),
            custom_wave_um: Some(wave.clone()),
            ..Default::default()
        };
        let res = run_msaexp_toolkit(&req).unwrap();
        let n_in = wave.iter().filter(|&&w| w <= LSF_DOMAIN_UM.1).count();
        assert_eq!(res.spectrum.len(), n_in);
        assert!(res.warnings.iter().any(|w| w.starts_with("Dropped")), "{:?}", res.warnings);
        assert!(res.warnings.iter().any(|w| w.contains("extrapolated")), "{:?}", res.warnings);
        assert!(res.wave_min_um < 2.87);
    }

    #[test]
    fn exported_script_matches_msaexp_api_and_bibtex_is_correct() {
        let res = run_msaexp_toolkit(&ceers()).unwrap();
        let py = &res.run_msaexp_py;
        assert!(py.contains("fig, sp, data = msaexp.spectrum.fit_redshift("), "{py}");
        assert!(py.contains("z_best = float(data[\"z\"])"));
        assert!(!py.contains("zgrid"), "old 3-array unpacking must be gone");
        let bib = &res.bibtex;
        assert!(bib.contains("II. Multi-object spectroscopy (MOS)"));
        assert!(!bib.contains("exoplanet"));
        assert!(bib.contains("year         = 2023"));
        let sii: Vec<_> = res.lines.iter().filter(|l| l.name.starts_with("sii_")).collect();
        assert_eq!(sii.len(), 2);
        assert!((sii[0].rest_wave_um - 0.671_829).abs() < 1e-6 && (sii[1].rest_wave_um - 0.673_267).abs() < 1e-6);
    }

    #[test]
    fn stsci_dispersion_curves_match_reference_fits_for_every_disperser() {
        // Reference values from STScI jwst_nirspec_*_disp.fits (identical to msaexp 0.9.20 SpectrumSampler.spec["R"]).
        let prism_ref = [
            (0.60, 63.98),
            (1.00, 31.82),
            (1.20, 30.09),
            (1.50, 33.62),
            (2.00, 48.67),
            (2.50, 71.59),
            (3.40, 129.58),
            (5.00, 285.80),
        ];
        for (w, expected) in prism_ref {
            let got = nirspec_lsf_r(NirspecGrating::PrismClear, w, 1.0);
            assert!(
                ((got - expected) / expected).abs() < 0.005,
                "PRISM R({w} um): got {got:.2}, expected STScI {expected:.2}"
            );
        }

        let g140m_ref = [(1.0, 712.50), (1.4, 999.60), (1.8, 1289.46)];
        for (w, expected) in g140m_ref {
            let got = nirspec_lsf_r(NirspecGrating::G140mF100lp, w, 1.0);
            assert!(
                ((got - expected) / expected).abs() < 0.002,
                "G140M R({w} um): got {got:.2}, expected STScI {expected:.2}"
            );
        }

        let g235m_ref = [(1.7, 722.15), (2.35, 1000.33), (3.1, 1324.58)];
        for (w, expected) in g235m_ref {
            let got = nirspec_lsf_r(NirspecGrating::G235mF170lp, w, 1.0);
            assert!(
                ((got - expected) / expected).abs() < 0.002,
                "G235M R({w} um): got {got:.2}, expected STScI {expected:.2}"
            );
        }

        let g395m_ref = [(2.9, 732.68), (3.95, 1000.00), (5.2, 1321.45)];
        for (w, expected) in g395m_ref {
            let got = nirspec_lsf_r(NirspecGrating::G395mF290lp, w, 1.0);
            assert!(
                ((got - expected) / expected).abs() < 0.002,
                "G395M R({w} um): got {got:.2}, expected STScI {expected:.2}"
            );
        }
    }

    #[test]
    fn native_nirspec_pixel_counts_and_extended_line_list() {
        assert_eq!(NirspecGrating::PrismClear.n_pixels(), 435);
        assert_eq!(nirspec_wave_grid_um(NirspecGrating::PrismClear).len(), 435);
        for g in [
            NirspecGrating::G140mF100lp,
            NirspecGrating::G235mF170lp,
            NirspecGrating::G395mF290lp,
        ] {
            assert_eq!(g.n_pixels(), 1661);
            assert_eq!(nirspec_wave_grid_um(g).len(), 1661);
        }

        assert!(EMISSION_LINES.len() >= 30);
        for req_name in [
            "lya",
            "civ_1549",
            "ciii_1908",
            "mgii_2799",
            "oii_3727",
            "neiii_3869",
            "hdelta",
            "hgamma",
            "oiii_4363",
            "hbeta",
            "oiii_4959",
            "oiii_5007",
            "nii_6548",
            "halpha",
            "nii_6583",
            "sii_6716",
            "sii_6731",
            "siii_9069",
            "siii_9532",
            "hei_10830",
            "pa_beta",
            "pa_alpha",
            "br_gamma",
        ] {
            assert!(
                EMISSION_LINES.iter().any(|l| l.name == req_name),
                "missing expected msaexp line {req_name}"
            );
        }
    }

    #[test]
    fn inoue14_igm_matches_published_model_and_has_no_ad_hoc_floor() {
        // Reference values from Inoue et al. (2014, MNRAS 442, 1805) / msaexp compute_igm
        let cases = [
            (0.5, 0.0800 * 1.5, 8.573712e-01),
            (0.5, 0.1100 * 1.5, 9.756245e-01),
            (2.0, 0.0800 * 3.0, 5.570370e-01),
            (2.0, 0.1100 * 3.0, 9.085425e-01),
            (3.0, 0.0900 * 4.0, 5.463458e-01),
            (3.0, 0.1100 * 4.0, 7.579250e-01),
            (5.0, 0.0800 * 6.0, 2.553245e-03),
            (5.0, 0.1100 * 6.0, 2.894893e-01),
            (7.0, 0.0900 * 8.0, 4.687187e-05),
            (7.0, 0.1100 * 8.0, 4.055059e-03),
            (7.0, 0.1250 * 8.0, 1.0),
        ];
        for (z, w_obs_um, expected) in cases {
            let got = inoue14_igm_transmission(w_obs_um, z);
            assert!(
                ((got - expected) / expected.max(1e-30)).abs() < 1e-4,
                "Inoue14(z={z}, w_obs={w_obs_um} um): got {got:.6e}, expected {expected:.6e}"
            );
        }
        // At z = 10, transmission below Ly-alpha must drop far below the old ad-hoc 0.01 / 0.005 floors.
        let t_z10_lyaf = inoue14_igm_transmission(0.1100 * 11.0, 10.0);
        assert!(t_z10_lyaf < 1e-10, "expected deep z=10 IGM trough, got {t_z10_lyaf:e}");
        let bib = msaexp_bibtex();
        assert!(bib.contains("Inoue2014IGM") && bib.contains("10.1093/mnras/stu936"));
    }

    #[test]
    fn parse_jwst_csv_spectrum_parses_microns_and_angstroms() {
        let mut csv = String::from("# HaloSight export\nwave_um,flux_ujy,err_ujy\n");
        for i in 0..30 {
            csv.push_str(&format!("{:.4},{:.4},{:.4}\n", 1.0 + i as f64 * 0.05, 0.5, 0.02));
        }
        let (w, f, e) = parse_jwst_csv_spectrum(&csv).expect("valid CSV should parse");
        assert_eq!(w.len(), 30);
        assert!((w[0] - 1.0).abs() < 1e-9 && (f[0] - 0.5).abs() < 1e-9 && (e[0] - 0.02).abs() < 1e-9);

        // Angstrom wavelengths (> 100) auto-convert to microns
        let mut ang = String::new();
        for i in 0..24 {
            ang.push_str(&format!("{:.1} {:.4} {:.4}\n", 10000.0 + i as f64 * 500.0, 1.2, 0.05));
        }
        let (wa, _, _) = parse_jwst_csv_spectrum(&ang).expect("Angstrom ASCII should parse");
        assert!((wa[0] - 1.0).abs() < 1e-9);

        assert!(parse_jwst_csv_spectrum("1.0,2.0,0.1\n").is_err());
    }

    /// Executes the exported `run_msaexp.py` against real msaexp on a SPEC1D file written
    /// from the native mock. Runs only when `CGS_MSAEXP_PYTHON` points at a Python with
    /// msaexp installed (upstream takes ~30-100 s), e.g.
    /// `CGS_MSAEXP_PYTHON=/path/to/venv/bin/python cargo test -p cgs-core --lib msaexp_toolkit::tests::exported_script_runs`.
    #[test]
    fn exported_script_runs_on_upstream_msaexp_when_available() {
        let Ok(python) = std::env::var("CGS_MSAEXP_PYTHON") else {
            eprintln!("skipped: CGS_MSAEXP_PYTHON not set");
            return;
        };
        let req = MsaexpToolkitRequest { z_min: 2.4, z_max: 2.7, ..ceers() };
        let res = run_msaexp_toolkit(&req).unwrap();
        let dir = std::env::temp_dir().join(format!("cgs-msaexp-script-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let spec_name = format!("{}_{}_spec.fits", req.preset_id, req.grating.slug());
        let payload = serde_json::json!({
            "wave_um": res.spectrum.iter().map(|p| p.wave_um).collect::<Vec<_>>(),
            "flux_ujy": res.spectrum.iter().map(|p| p.flux_ujy).collect::<Vec<_>>(),
            "err_ujy": res.spectrum.iter().map(|p| p.err_ujy).collect::<Vec<_>>(),
            "grating": req.grating.label(),
            "path": dir.join(&spec_name).to_string_lossy(),
        });
        let scripts = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts");
        let writer = format!(
            "import sys, json; sys.path.insert(0, {scripts:?}); import upstream_sed_worker as w; p = json.loads(sys.stdin.read()); w.write_msaexp_spec1d(p['path'], p['wave_um'], p['flux_ujy'], p['err_ujy'], p['grating'])",
            scripts = scripts.to_string_lossy()
        );
        let mut child = std::process::Command::new(&python)
            .args(["-c", &writer])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        use std::io::Write;
        child.stdin.take().unwrap().write_all(payload.to_string().as_bytes()).unwrap();
        assert!(child.wait().unwrap().success(), "SPEC1D writer failed");
        std::fs::write(dir.join("run_msaexp.py"), &res.run_msaexp_py).unwrap();
        let out = std::process::Command::new(&python)
            .arg("run_msaexp.py")
            .current_dir(&dir)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success(), "run_msaexp.py failed: {}", String::from_utf8_lossy(&out.stderr));
        let z: f64 = stdout
            .lines()
            .find_map(|l| l.strip_prefix("Best-fit spectroscopic redshift z_spec = "))
            .expect("script must print z_spec")
            .trim()
            .parse()
            .unwrap();
        assert!((z - req.true_redshift).abs() < 0.005, "upstream z = {z}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
