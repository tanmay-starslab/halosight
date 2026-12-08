//! SSRF-safe Observational Spectrum Archive Fetcher (`obs_archive_api`).
//!
//! Exposes:
//! - `GET  /api/obs-archive/catalog`: Curated benchmark quasar/galaxy absorption targets
//!   (COS-Halos, COS-Dwarfs, KODIAQ/Keck HIRES, SQUAD/VLT UVES, SDSS DR17 QSOs) with
//!   ICRS coordinates, redshifts, instrument metadata, spectral resolution `R`, and allowlisted URLs.
//! - `POST /api/obs-archive/fetch`: Allowlisted HTTPS fetcher (`skyserver.sdss.org`,
//!   `dr17.sdss.org`, `mast.stsci.edu`, `archive.eso.org`, `dataportal.eso.org`,
//!   `koa.ipac.caltech.edu`) with `Policy::none()` redirects, 16 MiB bounded response cap,
//!   SHA-256 disk cache, FITS/CSV/JSON 1D spectrum conversion into HaloSight's native 1D spectrum
//!   JSON format, and offline curated spectral loader fallback.

use crate::AppState;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::derived_cache::sha256_hex;
use cgs_core::voigt::faddeeva_voigt_h;
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Strict host allowlist for outbound observational spectrum archive fetches.
pub const ALLOWED_OBS_ARCHIVE_HOSTS: &[&str] = &[
    "skyserver.sdss.org",
    "dr17.sdss.org",
    "data.sdss.org",
    "mast.stsci.edu",
    "archive.stsci.edu",
    "archive.eso.org",
    "dataportal.eso.org",
    "koa.ipac.caltech.edu",
];

/// Hard cap on fetched or decompressed upstream spectrum payloads (16 MiB).
pub const MAX_OBS_FETCH_BYTES: usize = 16 * 1024 * 1024;
const MAX_REDIRECT_HOPS: usize = 2;
const MAX_SPECTRUM_PIXELS: usize = 262_144;
const C_KMS: f64 = 299_792.458;
const FITS_BLOCK_BYTES: usize = 2880;
const FITS_CARD_BYTES: usize = 80;
/// Large uncertainty assigned to masked/invalid pixels (e.g. `IVAR <= 0.0`) so they never
/// artificially inflate median S/N.
const MASKED_FLUX_ERR: f64 = 1e6;
static CACHE_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn obs_archive_cache_dir(state: &AppState) -> PathBuf {
    state.cache.root().join("obs_archive")
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Curated observational benchmark target metadata returned by `GET /api/obs-archive/catalog`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsArchiveTarget {
    pub id: String,
    pub name: String,
    pub survey: String,
    pub archive: String,
    pub ra_deg: f64,
    pub dec_deg: f64,
    pub z_qso: f64,
    pub z_abs: f64,
    pub instrument: String,
    pub grating: String,
    pub resolution_r: f64,
    pub snr_median: f64,
    pub wavelength_min_a: f64,
    pub wavelength_max_a: f64,
    pub featured_line: String,
    pub rest_wavelength_a: f64,
    pub band: String,
    pub fetch_url: String,
    pub citation: String,
    pub bibcode: String,
    pub description: String,
}

#[derive(Debug, Serialize)]
pub struct ObsArchiveCatalogResponse {
    pub targets: Vec<ObsArchiveTarget>,
    pub allowlisted_hosts: Vec<String>,
    pub max_fetch_bytes: usize,
    pub cache_dir: String,
}

#[derive(Debug, Deserialize)]
pub struct ObsArchiveFetchRequest {
    #[serde(default)]
    pub target_id: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub rest_wavelength_a: Option<f64>,
    #[serde(default)]
    pub z_abs: Option<f64>,
    #[serde(default)]
    pub vel_window_kms: Option<f64>,
    #[serde(default)]
    pub prefer_offline: bool,
    #[serde(default)]
    pub bypass_cache: bool,
}

/// HaloSight native 1D observational spectrum payload ready for the 1D Spectra workspace.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsNativeSpectrum1D {
    pub ion_id: String,
    pub label: String,
    pub band: String,
    pub wavelength_a: f64,
    pub wavelength_grid_a: Vec<f64>,
    pub velocity_kms: Vec<f64>,
    pub flux: Vec<f64>,
    pub flux_err: Vec<f64>,
    pub continuum: Vec<f64>,
    pub ew_milli_a: f64,
    pub snr_median: f64,
    pub n_pixels: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsArchiveFetchResponse {
    pub target_id: String,
    pub name: String,
    pub survey: String,
    pub archive: String,
    pub instrument: String,
    pub resolution_r: f64,
    pub ra_deg: Option<f64>,
    pub dec_deg: Option<f64>,
    pub z_qso: Option<f64>,
    pub z_abs: f64,
    pub featured_line: String,
    pub rest_wavelength_a: f64,
    pub source_mode: String,
    pub cache_hit: bool,
    pub cache_key: String,
    pub format_detected: String,
    pub notice: Option<String>,
    pub citation: String,
    pub bibcode: String,
    pub elapsed_ms: f64,
    pub spectrum: ObsNativeSpectrum1D,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedObsEnvelope {
    updated_at_ms: u64,
    response: ObsArchiveFetchResponse,
}

/// Curated real public benchmark targets spanning COS-Halos, COS-Dwarfs, KODIAQ, SQUAD, and SDSS DR17.
pub fn curated_obs_archive_targets() -> Vec<ObsArchiveTarget> {
    vec![
        ObsArchiveTarget {
            id: "cos_halos_j0910_p1014".into(),
            name: "SDSS J0910+1014 (COS-Halos)".into(),
            survey: "COS-Halos".into(),
            archive: "MAST".into(),
            ra_deg: 137.6242,
            dec_deg: 10.2370,
            z_qso: 0.463,
            z_abs: 0.1427,
            instrument: "HST/COS".into(),
            grating: "G130M + G160M".into(),
            resolution_r: 18_000.0,
            snr_median: 14.0,
            wavelength_min_a: 1135.0,
            wavelength_max_a: 1795.0,
            featured_line: "O VI 1032".into(),
            rest_wavelength_a: 1031.9261,
            band: "UV".into(),
            fetch_url: "https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:HLSP/cos-halos/j0910+1014/hlsp_cos-halos_hst_cos_j0910+1014_g130m-g160m_v1_spec.fits".into(),
            citation: "Tumlinson et al. (2013), ApJ, 777, 59".into(),
            bibcode: "2013ApJ...777...59T".into(),
            description: "Star-forming L* galaxy CGM sightline at b = 40 kpc with strong O VI and H I absorption.".into(),
        },
        ObsArchiveTarget {
            id: "cos_halos_j0943_p0531".into(),
            name: "SDSS J0943+0531 (COS-Halos)".into(),
            survey: "COS-Halos".into(),
            archive: "MAST".into(),
            ra_deg: 145.8817,
            dec_deg: 5.5254,
            z_qso: 0.564,
            z_abs: 0.2284,
            instrument: "HST/COS".into(),
            grating: "G130M + G160M".into(),
            resolution_r: 18_000.0,
            snr_median: 12.5,
            wavelength_min_a: 1135.0,
            wavelength_max_a: 1795.0,
            featured_line: "H I 1216".into(),
            rest_wavelength_a: 1215.6701,
            band: "UV".into(),
            fetch_url: "https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:HLSP/cos-halos/j0943+0531/hlsp_cos-halos_hst_cos_j0943+0531_g130m-g160m_v1_spec.fits".into(),
            citation: "Tumlinson et al. (2013), ApJ, 777, 59".into(),
            bibcode: "2013ApJ...777...59T".into(),
            description: "L* CGM sightline showing multi-component Ly-alpha and metal-line absorption.".into(),
        },
        ObsArchiveTarget {
            id: "cos_halos_j1016_p4706".into(),
            name: "SDSS J1016+4706 (COS-Halos)".into(),
            survey: "COS-Halos".into(),
            archive: "MAST".into(),
            ra_deg: 154.0942,
            dec_deg: 47.1121,
            z_qso: 0.822,
            z_abs: 0.2520,
            instrument: "HST/COS".into(),
            grating: "G130M + G160M".into(),
            resolution_r: 18_000.0,
            snr_median: 15.5,
            wavelength_min_a: 1135.0,
            wavelength_max_a: 1795.0,
            featured_line: "Si III 1207".into(),
            rest_wavelength_a: 1206.500,
            band: "UV".into(),
            fetch_url: "https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:HLSP/cos-halos/j1016+4706/hlsp_cos-halos_hst_cos_j1016+4706_g130m-g160m_v1_spec.fits".into(),
            citation: "Werk et al. (2014), ApJ, 792, 8".into(),
            bibcode: "2014ApJ...792....8W".into(),
            description: "Cool photoionized CGM absorber with prominent Si III 1206.5 and C III 977 absorption.".into(),
        },
        ObsArchiveTarget {
            id: "cos_dwarfs_j0820_p2334".into(),
            name: "SDSS J0820+2334 (COS-Dwarfs)".into(),
            survey: "COS-Dwarfs".into(),
            archive: "MAST".into(),
            ra_deg: 125.1846,
            dec_deg: 23.5806,
            z_qso: 0.470,
            z_abs: 0.0149,
            instrument: "HST/COS".into(),
            grating: "G130M + G160M".into(),
            resolution_r: 18_000.0,
            snr_median: 16.0,
            wavelength_min_a: 1135.0,
            wavelength_max_a: 1795.0,
            featured_line: "C IV 1548".into(),
            rest_wavelength_a: 1548.195,
            band: "UV".into(),
            fetch_url: "https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:HLSP/cos-dwarfs/j0820+2334/hlsp_cos-dwarfs_hst_cos_j0820+2334_g130m-g160m_v1_spec.fits".into(),
            citation: "Bordoloi et al. (2014), ApJ, 796, 136".into(),
            bibcode: "2014ApJ...796..136B".into(),
            description: "Dwarf-galaxy CGM sightline probing C IV 1548/1550 within 0.5 R_vir.".into(),
        },
        ObsArchiveTarget {
            id: "cos_dwarfs_j1059_p1441".into(),
            name: "SDSS J1059+1441 (COS-Dwarfs)".into(),
            survey: "COS-Dwarfs".into(),
            archive: "MAST".into(),
            ra_deg: 164.9396,
            dec_deg: 14.6956,
            z_qso: 0.631,
            z_abs: 0.0024,
            instrument: "HST/COS".into(),
            grating: "G130M + G160M".into(),
            resolution_r: 18_000.0,
            snr_median: 13.5,
            wavelength_min_a: 1135.0,
            wavelength_max_a: 1795.0,
            featured_line: "H I 1216".into(),
            rest_wavelength_a: 1215.6701,
            band: "UV".into(),
            fetch_url: "https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:HLSP/cos-dwarfs/j1059+1441/hlsp_cos-dwarfs_hst_cos_j1059+1441_g130m-g160m_v1_spec.fits".into(),
            citation: "Bordoloi et al. (2014), ApJ, 796, 136".into(),
            bibcode: "2014ApJ...796..136B".into(),
            description: "Low-mass dwarf halo sightline with clean narrow H I and Si II components.".into(),
        },
        ObsArchiveTarget {
            id: "kodiaq_j1435_p5359".into(),
            name: "J1435+5359 (KODIAQ / Keck HIRES)".into(),
            survey: "KODIAQ".into(),
            archive: "KOA".into(),
            ra_deg: 218.7504,
            dec_deg: 53.9983,
            z_qso: 2.635,
            z_abs: 2.3427,
            instrument: "Keck/HIRES".into(),
            grating: "Echelle (C1 decker)".into(),
            resolution_r: 45_000.0,
            snr_median: 32.0,
            wavelength_min_a: 3150.0,
            wavelength_max_a: 5980.0,
            featured_line: "C IV 1548".into(),
            rest_wavelength_a: 1548.195,
            band: "UV".into(),
            fetch_url: "https://koa.ipac.caltech.edu/Datasets/KODIAQ/DR2/J143500+535953/J143500+535953_f.fits".into(),
            citation: "O'Meara et al. (2017), AJ, 154, 114".into(),
            bibcode: "2017AJ....154..114O".into(),
            description: "High-resolution Keck/HIRES echelle spectrum resolving narrow z = 2.34 C IV kinematics.".into(),
        },
        ObsArchiveTarget {
            id: "kodiaq_q0956_p122".into(),
            name: "Q0956+122 (KODIAQ / Keck HIRES)".into(),
            survey: "KODIAQ".into(),
            archive: "KOA".into(),
            ra_deg: 149.7183,
            dec_deg: 12.0469,
            z_qso: 3.306,
            z_abs: 3.0960,
            instrument: "Keck/HIRES".into(),
            grating: "Echelle (C5 decker)".into(),
            resolution_r: 36_000.0,
            snr_median: 28.0,
            wavelength_min_a: 3450.0,
            wavelength_max_a: 6100.0,
            featured_line: "Si IV 1394".into(),
            rest_wavelength_a: 1393.755,
            band: "UV".into(),
            fetch_url: "https://koa.ipac.caltech.edu/Datasets/KODIAQ/DR2/J095852+120245/J095852+120245_f.fits".into(),
            citation: "O'Meara et al. (2017), AJ, 154, 114".into(),
            bibcode: "2017AJ....154..114O".into(),
            description: "High-redshift Lyman-limit system with resolved Si IV and O VI velocity structure.".into(),
        },
        ObsArchiveTarget {
            id: "squad_he0940_m1050".into(),
            name: "HE 0940-1050 (SQUAD / VLT UVES)".into(),
            survey: "UVES SQUAD".into(),
            archive: "ESO".into(),
            ra_deg: 145.7254,
            dec_deg: -11.0728,
            z_qso: 3.093,
            z_abs: 2.3210,
            instrument: "VLT/UVES".into(),
            grating: "DIC1 390+580".into(),
            resolution_r: 50_000.0,
            snr_median: 85.0,
            wavelength_min_a: 3050.0,
            wavelength_max_a: 9460.0,
            featured_line: "C IV 1548".into(),
            rest_wavelength_a: 1548.195,
            band: "UV".into(),
            fetch_url: "https://dataportal.eso.org/dataPortal/file/ADP.2019-03-12T05:26:44.438".into(),
            citation: "Murphy et al. (2019), MNRAS, 482, 3458".into(),
            bibcode: "2019MNRAS.482.3458M".into(),
            description: "Ultra-high S/N VLT/UVES benchmark quasar from UVES SQUAD DR1.".into(),
        },
        ObsArchiveTarget {
            id: "squad_q1101_m264".into(),
            name: "Q1101-264 (SQUAD / VLT UVES)".into(),
            survey: "UVES SQUAD".into(),
            archive: "ESO".into(),
            ra_deg: 165.8608,
            dec_deg: -26.7536,
            z_qso: 2.145,
            z_abs: 1.8389,
            instrument: "VLT/UVES".into(),
            grating: "DIC1 346+580".into(),
            resolution_r: 50_000.0,
            snr_median: 70.0,
            wavelength_min_a: 3050.0,
            wavelength_max_a: 8500.0,
            featured_line: "Mg II 2796".into(),
            rest_wavelength_a: 2796.352,
            band: "Optical".into(),
            fetch_url: "https://dataportal.eso.org/dataPortal/file/ADP.2019-03-12T05:26:44.543".into(),
            citation: "Murphy et al. (2019), MNRAS, 482, 3458".into(),
            bibcode: "2019MNRAS.482.3458M".into(),
            description: "Classic sub-DLA absorber at z = 1.8389 with finely resolved Mg II and Fe II kinematics.".into(),
        },
        ObsArchiveTarget {
            id: "sdss_j0927_p2943".into(),
            name: "SDSS J0927+2943 (SDSS DR17 QSO)".into(),
            survey: "SDSS DR17".into(),
            archive: "SDSS".into(),
            ra_deg: 141.8027,
            dec_deg: 29.7289,
            z_qso: 0.6973,
            z_abs: 0.4120,
            instrument: "SDSS/eBOSS".into(),
            grating: "Optical R = 2000".into(),
            resolution_r: 2_000.0,
            snr_median: 24.0,
            wavelength_min_a: 3600.0,
            wavelength_max_a: 10350.0,
            featured_line: "Mg II 2796".into(),
            rest_wavelength_a: 2796.352,
            band: "Optical".into(),
            fetch_url: "https://dr17.sdss.org/sas/dr17/eboss/spectro/redux/v5_13_2/spectra/lite/11376/spec-11376-58430-0084.fits".into(),
            citation: "Abdurro'uf et al. (2022), ApJS, 259, 35".into(),
            bibcode: "2022ApJS..259...35A".into(),
            description: "SDSS DR17 quasar sightline (plate 11376, MJD 58430, fiber 0084) with intervening Mg II 2796/2803 doublet absorption.".into(),
        },
    ]
}

fn find_curated_target(id: &str) -> Option<ObsArchiveTarget> {
    let trimmed = id.trim();
    curated_obs_archive_targets()
        .into_iter()
        .find(|t| t.id.eq_ignore_ascii_case(trimmed))
}

/// Strictly validate an outbound observational spectrum archive URL against the HTTPS host allowlist.
/// Rejects non-HTTPS schemes, embedded credentials, non-443 ports, IP literals, and any host not
/// in `ALLOWED_OBS_ARCHIVE_HOSTS`.
pub fn validate_obs_archive_url(raw: &str) -> Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Archive URL must not be empty".into());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("Invalid archive URL: {e}"))?;

    if parsed.scheme() != "https" {
        return Err(format!(
            "Only HTTPS archive URLs are permitted (got '{}')",
            parsed.scheme()
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Archive URLs with embedded credentials are forbidden".into());
    }
    if let Some(port) = parsed.port() {
        if port != 443 {
            return Err(format!("Non-standard HTTPS port {port} is forbidden"));
        }
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Archive URL is missing a host".to_string())?
        .to_ascii_lowercase();

    if !ALLOWED_OBS_ARCHIVE_HOSTS
        .iter()
        .any(|allowed| *allowed == host)
    {
        return Err(format!(
            "Host '{host}' is not in the observational archive allowlist ({})",
            ALLOWED_OBS_ARCHIVE_HOSTS.join(", ")
        ));
    }

    Ok(parsed)
}

fn build_obs_archive_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("HaloSight-ObsArchiveFetcher/1.0")
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(crate::security::global_ip_dns_resolver())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Failed to construct SSRF-safe HTTP client: {e}"))
}

struct FallibleOnceCache<T: 'static> {
    cell: OnceLock<T>,
    init_lock: std::sync::Mutex<()>,
}

impl<T: 'static> FallibleOnceCache<T> {
    const fn new() -> Self {
        Self {
            cell: OnceLock::new(),
            init_lock: std::sync::Mutex::new(()),
        }
    }

    fn get_or_try_init<E, F>(&self, init: F) -> Result<&T, E>
    where
        F: FnOnce() -> Result<T, E>,
    {
        if let Some(val) = self.cell.get() {
            return Ok(val);
        }
        let _guard = self.init_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(val) = self.cell.get() {
            return Ok(val);
        }
        let val = init()?;
        Ok(self.cell.get_or_init(|| val))
    }
}

fn obs_archive_http_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: FallibleOnceCache<reqwest::Client> = FallibleOnceCache::new();
    CLIENT.get_or_try_init(build_obs_archive_http_client)
}

#[derive(Debug, PartialEq, Eq)]
enum FetchError {
    SsrfBlocked(String),
    TooLarge,
    HttpStatus(u16),
    Transport(String),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FetchError::SsrfBlocked(msg) => write!(f, "SSRF blocked: {msg}"),
            FetchError::TooLarge => write!(
                f,
                "Upstream spectrum exceeded maximum allowed size ({MAX_OBS_FETCH_BYTES} bytes)"
            ),
            FetchError::HttpStatus(code) => write!(f, "Upstream archive returned HTTP {code}"),
            FetchError::Transport(msg) => write!(f, "Upstream transport error: {msg}"),
        }
    }
}

/// Incrementally read an HTTP response body up to `max_bytes`, checking `Content-Length` upfront
/// and aborting mid-stream if accumulated bytes would exceed `max_bytes`.
async fn read_bounded_body(
    mut resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, FetchError> {
    if let Some(content_len) = resp.content_length() {
        if content_len > max_bytes as u64 {
            return Err(FetchError::TooLarge);
        }
    }
    let initial_cap = resp
        .content_length()
        .map(|n| (n as usize).min(max_bytes).min(64 * 1024))
        .unwrap_or(16 * 1024);
    let mut buf = Vec::with_capacity(initial_cap);
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| FetchError::Transport(e.to_string()))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(FetchError::TooLarge);
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// Perform an HTTP GET using a `Policy::none()` client, manually validating any 3xx redirect
/// target with `validate_url` (up to `MAX_REDIRECT_HOPS`), and reading at most `max_bytes`.
async fn fetch_with_policy<F>(
    client: &reqwest::Client,
    initial_url: reqwest::Url,
    max_bytes: usize,
    validate_url: F,
) -> Result<Vec<u8>, FetchError>
where
    F: Fn(&str) -> Result<reqwest::Url, String>,
{
    let mut current = initial_url;
    for hop in 0..=MAX_REDIRECT_HOPS {
        let resp = client
            .get(current.clone())
            .send()
            .await
            .map_err(|e| FetchError::Transport(e.to_string()))?;

        let status = resp.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECT_HOPS {
                return Err(FetchError::SsrfBlocked(
                    "Exceeded maximum allowlisted redirect hops".into(),
                ));
            }
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| {
                    FetchError::SsrfBlocked("Redirect response missing Location header".into())
                })?;
            let resolved = current
                .join(loc)
                .map_err(|e| FetchError::SsrfBlocked(format!("Invalid redirect URL: {e}")))?;
            current = validate_url(resolved.as_str()).map_err(FetchError::SsrfBlocked)?;
            continue;
        }
        if !status.is_success() {
            return Err(FetchError::HttpStatus(status.as_u16()));
        }
        return read_bounded_body(resp, max_bytes).await;
    }
    Err(FetchError::SsrfBlocked(
        "Redirect loop terminated".into(),
    ))
}

fn read_cached_obs(cache_dir: &Path, cache_key: &str) -> Option<ObsArchiveFetchResponse> {
    let path = cache_dir.join(format!("{cache_key}.json"));
    let raw = std::fs::read_to_string(path).ok()?;
    let env: CachedObsEnvelope = serde_json::from_str(&raw).ok()?;
    // Guard against cache poisoning: never serve synthetic/offline fallback entries as live cache.
    if env.response.source_mode != "live_archive" {
        return None;
    }
    Some(env.response)
}

fn write_cached_obs(cache_dir: &Path, cache_key: &str, response: &ObsArchiveFetchResponse) {
    // Only genuine live archive responses may be persisted under the live cache key.
    if response.source_mode != "live_archive" {
        return;
    }
    if std::fs::create_dir_all(cache_dir).is_err() {
        return;
    }
    let env = CachedObsEnvelope {
        updated_at_ms: now_unix_ms(),
        response: response.clone(),
    };
    if let Ok(json) = serde_json::to_string(&env) {
        let seq = CACHE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = cache_dir.join(format!(
            "{cache_key}.{}.{seq}.json.tmp",
            std::process::id()
        ));
        let final_path = cache_dir.join(format!("{cache_key}.json"));
        if std::fs::write(&tmp, json).is_ok() && std::fs::rename(&tmp, final_path).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

/// Raw parsed 1D spectrum columns before velocity/continuum conversion.
#[derive(Debug, Clone)]
struct ParsedSpectrumColumns {
    wavelength_a: Vec<f64>,
    flux: Vec<f64>,
    flux_err: Option<Vec<f64>>,
    format: &'static str,
}

fn maybe_gunzip(raw: &[u8], max_bytes: usize) -> Result<Vec<u8>, String> {
    if raw.len() >= 2 && raw[0] == 0x1f && raw[1] == 0x8b {
        let decoder = GzDecoder::new(raw);
        let mut limited = decoder.take((max_bytes as u64).saturating_add(1));
        let mut out = Vec::new();
        limited
            .read_to_end(&mut out)
            .map_err(|e| format!("Failed to gunzip spectrum payload: {e}"))?;
        if out.len() > max_bytes {
            return Err("Decompressed gzip spectrum exceeds 16 MiB cap".into());
        }
        Ok(out)
    } else {
        Ok(raw.to_vec())
    }
}

fn parse_fits_card_value(card: &str) -> Option<String> {
    let eq = card.find('=')?;
    let rhs = &card[eq + 1..];
    let trimmed = rhs.trim_start();
    if let Some(rest) = trimmed.strip_prefix('\'') {
        if let Some(end_q) = rest.find('\'') {
            return Some(rest[..end_q].trim().to_string());
        }
    }
    let before_comment = trimmed.split('/').next().unwrap_or(trimmed).trim();
    Some(before_comment.to_string())
}

fn parse_fits_tform(tform: &str) -> Option<(usize, char)> {
    let t = tform.trim();
    if t.is_empty() {
        return None;
    }
    let idx = t.find(|c: char| !c.is_ascii_digit())?;
    let repeat: usize = if idx == 0 {
        1
    } else {
        t[..idx].parse().ok()?
    };
    let code = (t.as_bytes()[idx] as char).to_ascii_uppercase();
    Some((repeat, code))
}

fn fits_type_size(code: char) -> Option<usize> {
    match code {
        'L' | 'B' | 'A' => Some(1),
        'I' => Some(2),
        'J' | 'E' => Some(4),
        'K' | 'D' | 'C' | 'P' => Some(8),
        'M' | 'Q' => Some(16),
        _ => None,
    }
}

/// Compute the exact byte width of a FITS BINTABLE column given its repeat count and TFORM code
/// (FITS 4.0 Table 18), including bit arrays (`X`), complex (`C`, `M`), and variable-length array
/// descriptors (`P`, `Q`). Returns `None` for unrecognized codes so callers fail closed instead
/// of silently corrupting subsequent column offsets.
fn fits_tform_byte_width(repeat: usize, code: char) -> Option<usize> {
    match code {
        'L' | 'B' | 'A' => Some(repeat),
        'X' => Some(repeat.div_ceil(8)),
        'I' => repeat.checked_mul(2),
        'J' | 'E' => repeat.checked_mul(4),
        'K' | 'D' | 'C' | 'P' => repeat.checked_mul(8),
        'M' | 'Q' => repeat.checked_mul(16),
        _ => None,
    }
}

/// Convert a raw error or inverse-variance (`IVAR`) sample into a positive 1-sigma flux error.
/// Non-positive or non-finite `IVAR` (masked pixels) and non-positive/non-finite errors map to
/// `MASKED_FLUX_ERR` so masked pixels never inflate S/N.
fn convert_err_or_ivar(raw: f64, is_ivar: bool) -> f64 {
    if !raw.is_finite() {
        return MASKED_FLUX_ERR;
    }
    if is_ivar {
        if raw > 0.0 {
            let sigma = 1.0 / raw.sqrt();
            if sigma.is_finite() {
                sigma
            } else {
                MASKED_FLUX_ERR
            }
        } else {
            MASKED_FLUX_ERR
        }
    } else if raw > 0.0 {
        raw
    } else {
        MASKED_FLUX_ERR
    }
}

fn read_fits_scalar_f64(bytes: &[u8], code: char) -> Option<f64> {
    match code {
        'E' if bytes.len() >= 4 => {
            Some(f32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64)
        }
        'D' if bytes.len() >= 8 => Some(f64::from_be_bytes([
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ])),
        'I' if bytes.len() >= 2 => Some(i16::from_be_bytes([bytes[0], bytes[1]]) as f64),
        'J' if bytes.len() >= 4 => {
            Some(i32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64)
        }
        'K' if bytes.len() >= 8 => Some(i64::from_be_bytes([
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ]) as f64),
        'B' if !bytes.is_empty() => Some(bytes[0] as f64),
        _ => None,
    }
}

/// Convert a FITS `CUNIT1` or `TUNIT{col}` wavelength unit string to a multiplicative scale
/// factor into Angstroms (`1e-10 m`). Defaults to `1.0` when unspecified or already Angstroms.
fn wavelength_unit_scale_to_angstrom(unit: Option<&str>) -> f64 {
    let Some(raw) = unit else {
        return 1.0;
    };
    let u = raw.trim().to_ascii_lowercase();
    match u.as_str() {
        "m" | "meter" | "meters" | "metre" | "metres" => 1.0e10,
        "um" | "µm" | "μm" | "micron" | "microns" | "micrometer" | "micrometers"
        | "micrometre" | "micrometres" => 1.0e4,
        "nm" | "nanometer" | "nanometers" | "nanometre" | "nanometres" => 10.0,
        _ => 1.0,
    }
}

/// Return multiplicative scale from flux density `TUNIT{col}` to `Jy` when stored as `f_nu`
/// (`Jy`, `mJy`, `uJy`, `nJy`); returns `None` if already `f_lambda` or unspecified.
fn flux_unit_scale_to_jy(unit: Option<&str>) -> Option<f64> {
    let u = unit?.trim().to_ascii_lowercase();
    match u.as_str() {
        "jy" | "jansky" => Some(1.0),
        "mjy" | "millijansky" => Some(1.0e-3),
        "ujy" | "µjy" | "μjy" | "microjansky" => Some(1.0e-6),
        "njy" | "nanojansky" => Some(1.0e-9),
        _ => None,
    }
}

/// Convert `f_nu [Jy]` at `lambda_a [Angstrom]` to `f_lambda [erg s^-1 cm^-2 A^-1]`.
#[inline]
fn convert_jy_to_flam(f_nu_jy: f64, lambda_a: f64) -> f64 {
    if lambda_a.is_finite() && lambda_a > 0.0 {
        2.997_924_58e-5 * f_nu_jy / (lambda_a * lambda_a)
    } else {
        f_nu_jy
    }
}

/// Pure-Rust parser for 1D FITS spectra (both 1D primary IMAGE HDUs with WCS CRVAL1/CDELT1
/// and BINTABLE extensions such as SDSS spec / HST COS x1d / JWST EXTRACT1D / msaexp SPEC1D / UVES / HIRES tables).
fn parse_fits_1d_spectrum(data: &[u8]) -> Result<ParsedSpectrumColumns, String> {
    if data.len() < FITS_BLOCK_BYTES || !data.starts_with(b"SIMPLE  =") {
        return Err("Not a valid FITS file".into());
    }
    let mut offset = 0usize;
    let mut hdu_index = 0usize;
    let mut primary_sdqflags: Option<u32> = None;

    while offset
        .checked_add(FITS_BLOCK_BYTES)
        .is_some_and(|end| end <= data.len())
        && hdu_index < 256
    {
        let mut cards: Vec<(String, String)> = Vec::new();
        let mut found_end = false;
        let mut header_end = offset;

        while header_end
            .checked_add(FITS_BLOCK_BYTES)
            .is_some_and(|end| end <= data.len())
        {
            let block = &data[header_end..header_end + FITS_BLOCK_BYTES];
            header_end += FITS_BLOCK_BYTES;
            for chunk in block.as_chunks::<FITS_CARD_BYTES>().0 {
                let key = String::from_utf8_lossy(&chunk[..8]).trim().to_string();
                if key == "END" {
                    found_end = true;
                    break;
                }
                let card = String::from_utf8_lossy(chunk);
                if let Some(val) = parse_fits_card_value(&card) {
                    cards.push((key, val));
                }
            }
            if found_end {
                break;
            }
        }
        if !found_end {
            break;
        }

        let get_str = |k: &str| -> Option<&str> {
            cards.iter().find(|(ck, _)| ck == k).map(|(_, v)| v.as_str())
        };
        let get_i64 = |k: &str| -> Option<i64> { get_str(k)?.parse().ok() };
        let get_f64 = |k: &str| -> Option<f64> { get_str(k)?.parse().ok() };

        let xtension = get_str("XTENSION").unwrap_or("IMAGE");
        if hdu_index == 0 {
            primary_sdqflags = get_i64("SDQFLAGS").filter(|&v| v >= 0).map(|v| v as u32);
        }
        let bitpix = get_i64("BITPIX").unwrap_or(8);
        let naxis = get_i64("NAXIS").unwrap_or(0).max(0) as usize;
        const MAX_FITS_NAXIS: usize = 999;
        if naxis > MAX_FITS_NAXIS {
            return Err(format!(
                "FITS HDU {hdu_index} declares NAXIS={naxis}, exceeding FITS 4.0 standard limit ({MAX_FITS_NAXIS})"
            ));
        }
        let naxis1 = get_i64("NAXIS1").unwrap_or(0).max(0) as usize;
        let naxis2 = get_i64("NAXIS2").unwrap_or(0).max(0) as usize;
        let pcount = get_i64("PCOUNT").unwrap_or(0).max(0) as usize;
        let gcount = get_i64("GCOUNT").unwrap_or(1).max(1) as usize;

        let mut payload_elems = if naxis == 0 { 0usize } else { 1usize };
        for ax in 1..=naxis {
            let key = format!("NAXIS{ax}");
            let dim = get_i64(&key).unwrap_or(0).max(0) as usize;
            payload_elems = payload_elems.saturating_mul(dim);
        }
        let elem_bytes = (bitpix.unsigned_abs() as usize) / 8;
        let data_bytes = payload_elems
            .saturating_add(pcount)
            .saturating_mul(gcount)
            .saturating_mul(elem_bytes);
        let padded_bytes = data_bytes
            .div_ceil(FITS_BLOCK_BYTES)
            .saturating_mul(FITS_BLOCK_BYTES);
        let payload_end = header_end.saturating_add(data_bytes).min(data.len());
        let payload = &data[header_end..payload_end];

        // Case 1: 1D Primary Image HDU
        if (hdu_index == 0 || xtension == "IMAGE") && naxis == 1 && naxis1 >= 4 {
            let crval1 = get_f64("CRVAL1").unwrap_or(0.0);
            let cdelt1 = get_f64("CDELT1")
                .or_else(|| get_f64("CD1_1"))
                .unwrap_or(1.0);
            let crpix1 = get_f64("CRPIX1").unwrap_or(1.0);
            let bscale = get_f64("BSCALE").unwrap_or(1.0);
            let bzero = get_f64("BZERO").unwrap_or(0.0);
            let wave_scale = wavelength_unit_scale_to_angstrom(get_str("CUNIT1"));
            let is_log = get_i64("DC-FLAG").unwrap_or(0) == 1
                || get_str("CTYPE1")
                    .map(|s| s.to_ascii_uppercase().contains("LOG"))
                    .unwrap_or(false);
            let code = match bitpix {
                -32 => Some('E'),
                -64 => Some('D'),
                16 => Some('I'),
                32 => Some('J'),
                _ => None,
            };
            if let Some(c) = code {
                let bpp = fits_type_size(c).unwrap_or(4);
                let n = naxis1.min(MAX_SPECTRUM_PIXELS).min(payload.len() / bpp);
                let mut wave = Vec::with_capacity(n);
                let mut flux = Vec::with_capacity(n);
                for i in 0..n {
                    if let Some(raw_v) = read_fits_scalar_f64(&payload[i * bpp..(i + 1) * bpp], c) {
                        let coord = crval1 + ((i as f64 + 1.0) - crpix1) * cdelt1;
                        let w = (if is_log { 10.0_f64.powf(coord) } else { coord }) * wave_scale;
                        let f = raw_v * bscale + bzero;
                        if w.is_finite() && f.is_finite() {
                            wave.push(w);
                            flux.push(f);
                        }
                    }
                }
                if wave.len() >= 4 {
                    return Ok(ParsedSpectrumColumns {
                        wavelength_a: wave,
                        flux,
                        flux_err: None,
                        format: "fits",
                    });
                }
            }
        }

        // Case 2: BINTABLE extension (SDSS spec, HST/COS x1d, UVES, HIRES)
        if xtension == "BINTABLE" && naxis == 2 && naxis1 > 0 && naxis2 > 0 {
            type BintableColSpec = (String, usize, usize, char, Option<String>, f64, f64);
            let tfields = get_i64("TFIELDS").unwrap_or(0).max(0) as usize;
            let mut col_offset = 0usize;
            let mut cols: Vec<BintableColSpec> = Vec::new();
            let mut layout_valid = true;
            for col_idx in 1..=tfields {
                let name = get_str(&format!("TTYPE{col_idx}"))
                    .unwrap_or("")
                    .to_ascii_uppercase();
                let form = get_str(&format!("TFORM{col_idx}")).unwrap_or("");
                let unit = get_str(&format!("TUNIT{col_idx}")).map(|s| s.to_string());
                let tscal = get_f64(&format!("TSCAL{col_idx}")).unwrap_or(1.0);
                let tzero = get_f64(&format!("TZERO{col_idx}")).unwrap_or(0.0);
                let Some((repeat, code)) = parse_fits_tform(form) else {
                    layout_valid = false;
                    break;
                };
                let Some(byte_width) = fits_tform_byte_width(repeat, code) else {
                    layout_valid = false;
                    break;
                };
                let Some(next_offset) = col_offset.checked_add(byte_width) else {
                    layout_valid = false;
                    break;
                };
                if next_offset > naxis1 {
                    layout_valid = false;
                    break;
                }
                cols.push((name, col_offset, repeat, code, unit, tscal, tzero));
                col_offset = next_offset;
            }
            if !layout_valid {
                offset = header_end.saturating_add(padded_bytes);
                hdu_index += 1;
                continue;
            }

            let find_col = |candidates: &[&str]| {
                candidates.iter().find_map(|cand| {
                    cols.iter()
                        .find(|(name, _, _, code, _, _, _)| {
                            matches!(code, 'E' | 'D' | 'I' | 'J' | 'K' | 'B') && name == cand
                        })
                        .cloned()
                })
            };

            let wave_col = find_col(&["WAVELENGTH", "WAVE", "LAMBDA", "LAM", "LOGLAM"]);
            let flux_col = find_col(&["FLUX", "NORMFLUX", "FLUX_NORM", "FLAM", "SPEC", "SURF_BRIGHT"]);
            let err_col = find_col(&[
                "FLUX_ERROR",
                "ERROR",
                "FLUX_ERR",
                "ERR",
                "FULL_ERR",
                "SB_ERROR",
                "SIGMA",
                "IVAR",
            ]);
            let dq_col = find_col(&["DQ", "FLAGS", "MASK"]);
            let dq_wgt_col = find_col(&["DQ_WGT", "VALID"]);
            let sdqflags = get_i64("SDQFLAGS")
                .filter(|&v| v >= 0)
                .map(|v| v as u32)
                .or(primary_sdqflags)
                .unwrap_or(0xFFFF);

            if let (
                Some((w_name, w_off, w_rep, w_code, w_unit, w_tscal, w_tzero)),
                Some((_, f_off, f_rep, f_code, f_unit, f_tscal, f_tzero)),
            ) = (wave_col, flux_col)
            {
                let is_loglam = w_name == "LOGLAM";
                let wave_scale = wavelength_unit_scale_to_angstrom(w_unit.as_deref());
                let flux_jy_scale = flux_unit_scale_to_jy(f_unit.as_deref());
                let w_sz = fits_type_size(w_code).unwrap_or(4);
                let f_sz = fits_type_size(f_code).unwrap_or(4);
                let mut wave = Vec::new();
                let mut flux = Vec::new();
                let has_err_or_dq = err_col.is_some() || dq_col.is_some() || dq_wgt_col.is_some();
                let mut err_vec = has_err_or_dq.then(Vec::new);

                let check_masked = |base: usize, elem_idx: usize, expected_rep: usize| -> bool {
                    let bad_dq = if let Some((_, dq_off, dq_rep, dq_code, _, dq_sc, dq_zr)) = &dq_col {
                        if *dq_rep == expected_rep {
                            let sz = fits_type_size(*dq_code).unwrap_or(2);
                            elem_idx
                                .checked_mul(sz)
                                .and_then(|off| base.checked_add(*dq_off)?.checked_add(off))
                                .and_then(|pos| payload.get(pos..pos.checked_add(sz)?))
                                .and_then(|sl| read_fits_scalar_f64(sl, *dq_code))
                                .is_some_and(|raw| {
                                    let dq_val = (raw * dq_sc + dq_zr).max(0.0) as u32;
                                    (dq_val & sdqflags) != 0
                                })
                        } else {
                            false
                        }
                    } else {
                        false
                    };
                    let bad_wgt = if let Some((_, wg_off, wg_rep, wg_code, _, wg_sc, wg_zr)) = &dq_wgt_col {
                        if *wg_rep == expected_rep {
                            let sz = fits_type_size(*wg_code).unwrap_or(4);
                            elem_idx
                                .checked_mul(sz)
                                .and_then(|off| base.checked_add(*wg_off)?.checked_add(off))
                                .and_then(|pos| payload.get(pos..pos.checked_add(sz)?))
                                .and_then(|sl| read_fits_scalar_f64(sl, *wg_code))
                                .is_some_and(|raw| {
                                    let wgt = raw * wg_sc + wg_zr;
                                    !wgt.is_finite() || wgt <= 0.0
                                })
                        } else {
                            false
                        }
                    } else {
                        false
                    };
                    bad_dq || bad_wgt
                };

                if w_rep > 1 && f_rep == w_rep {
                    // Vector-per-row layout (single-row or multi-row e.g. HST/COS x1d FUVA+FUVB)
                    for row in 0..naxis2 {
                        if wave.len() >= MAX_SPECTRUM_PIXELS {
                            break;
                        }
                        let Some(base) = row.checked_mul(naxis1) else {
                            break;
                        };
                        if base >= payload.len() {
                            break;
                        }
                        for i in 0..w_rep {
                            if wave.len() >= MAX_SPECTRUM_PIXELS {
                                break;
                            }
                            let Some(ws) = i
                                .checked_mul(w_sz)
                                .and_then(|off| base.checked_add(w_off)?.checked_add(off))
                            else {
                                break;
                            };
                            let Some(ws_end) = ws.checked_add(w_sz) else {
                                break;
                            };
                            let Some(fs) = i
                                .checked_mul(f_sz)
                                .and_then(|off| base.checked_add(f_off)?.checked_add(off))
                            else {
                                break;
                            };
                            let Some(fs_end) = fs.checked_add(f_sz) else {
                                break;
                            };
                            let (Some(w_slice), Some(f_slice)) =
                                (payload.get(ws..ws_end), payload.get(fs..fs_end))
                            else {
                                break;
                            };
                            if let (Some(wv_raw), Some(fv_raw)) = (
                                read_fits_scalar_f64(w_slice, w_code),
                                read_fits_scalar_f64(f_slice, f_code),
                            ) {
                                let wv = wv_raw * w_tscal + w_tzero;
                                let mut fv = fv_raw * f_tscal + f_tzero;
                                let w =
                                    (if is_loglam { 10.0_f64.powf(wv) } else { wv }) * wave_scale;
                                if let Some(jy_s) = flux_jy_scale {
                                    fv = convert_jy_to_flam(fv * jy_s, w);
                                }
                                if w.is_finite() && fv.is_finite() {
                                    wave.push(w);
                                    flux.push(fv);
                                    if let Some(ev) = &mut err_vec {
                                        let masked = check_masked(base, i, w_rep);
                                        let e_val = if masked {
                                            MASKED_FLUX_ERR
                                        } else if let Some((
                                            e_name,
                                            e_off,
                                            e_rep,
                                            e_code,
                                            _,
                                            e_sc,
                                            e_zr,
                                        )) = &err_col
                                        {
                                            if *e_rep == w_rep {
                                                let e_sz = fits_type_size(*e_code).unwrap_or(4);
                                                let e_slice = i
                                                    .checked_mul(e_sz)
                                                    .and_then(|off| {
                                                        base.checked_add(*e_off)?.checked_add(off)
                                                    })
                                                    .and_then(|es| {
                                                        payload.get(es..es.checked_add(e_sz)?)
                                                    });
                                                let mut sigma = if let Some(slice) = e_slice {
                                                    read_fits_scalar_f64(slice, *e_code)
                                                        .map(|raw_e| {
                                                            convert_err_or_ivar(
                                                                raw_e * e_sc + e_zr,
                                                                e_name == "IVAR",
                                                            )
                                                        })
                                                        .unwrap_or(MASKED_FLUX_ERR)
                                                } else {
                                                    MASKED_FLUX_ERR
                                                };
                                                if let Some(jy_s) = flux_jy_scale {
                                                    if sigma < MASKED_FLUX_ERR * 0.5 {
                                                        sigma = convert_jy_to_flam(sigma * jy_s, w);
                                                    }
                                                }
                                                sigma
                                            } else {
                                                0.05 * fv.abs().max(1e-12)
                                            }
                                        } else {
                                            0.05 * fv.abs().max(1e-12)
                                        };
                                        ev.push(e_val);
                                    }
                                }
                            }
                        }
                    }
                } else if w_rep == 1 && f_rep == 1 {
                    // Scalar-per-row layout (e.g. SDSS spec, JWST EXTRACT1D, msaexp SPEC1D)
                    let n_rows = naxis2.min(MAX_SPECTRUM_PIXELS);
                    for row in 0..n_rows {
                        let Some(base) = row.checked_mul(naxis1) else {
                            break;
                        };
                        let Some(ws) = base.checked_add(w_off) else {
                            break;
                        };
                        let Some(ws_end) = ws.checked_add(w_sz) else {
                            break;
                        };
                        let Some(fs) = base.checked_add(f_off) else {
                            break;
                        };
                        let Some(fs_end) = fs.checked_add(f_sz) else {
                            break;
                        };
                        let (Some(w_slice), Some(f_slice)) =
                            (payload.get(ws..ws_end), payload.get(fs..fs_end))
                        else {
                            break;
                        };
                        if let (Some(wv_raw), Some(fv_raw)) = (
                            read_fits_scalar_f64(w_slice, w_code),
                            read_fits_scalar_f64(f_slice, f_code),
                        ) {
                            let wv = wv_raw * w_tscal + w_tzero;
                            let mut fv = fv_raw * f_tscal + f_tzero;
                            let w = (if is_loglam { 10.0_f64.powf(wv) } else { wv }) * wave_scale;
                            if let Some(jy_s) = flux_jy_scale {
                                fv = convert_jy_to_flam(fv * jy_s, w);
                            }
                            if w.is_finite() && fv.is_finite() {
                                wave.push(w);
                                flux.push(fv);
                                if let Some(ev) = &mut err_vec {
                                    let masked = check_masked(base, 0, 1);
                                    let e_val = if masked {
                                        MASKED_FLUX_ERR
                                    } else if let Some((
                                        e_name,
                                        e_off,
                                        e_rep,
                                        e_code,
                                        _,
                                        e_sc,
                                        e_zr,
                                    )) = &err_col
                                    {
                                        if *e_rep == 1 {
                                            let e_sz = fits_type_size(*e_code).unwrap_or(4);
                                            let e_slice = base
                                                .checked_add(*e_off)
                                                .and_then(|es| payload.get(es..es.checked_add(e_sz)?));
                                            let mut sigma = if let Some(slice) = e_slice {
                                                read_fits_scalar_f64(slice, *e_code)
                                                    .map(|raw_e| {
                                                        convert_err_or_ivar(
                                                            raw_e * e_sc + e_zr,
                                                            e_name == "IVAR",
                                                        )
                                                    })
                                                    .unwrap_or(MASKED_FLUX_ERR)
                                            } else {
                                                MASKED_FLUX_ERR
                                            };
                                            if let Some(jy_s) = flux_jy_scale {
                                                if sigma < MASKED_FLUX_ERR * 0.5 {
                                                    sigma = convert_jy_to_flam(sigma * jy_s, w);
                                                }
                                            }
                                            sigma
                                        } else {
                                            0.05 * fv.abs().max(1e-12)
                                        }
                                    } else {
                                        0.05 * fv.abs().max(1e-12)
                                    };
                                    ev.push(e_val);
                                }
                            }
                        }
                    }
                }

                if wave.len() >= 4 {
                    let flux_err = err_vec.filter(|e| e.len() == wave.len());
                    return Ok(ParsedSpectrumColumns {
                        wavelength_a: wave,
                        flux,
                        flux_err,
                        format: "fits",
                    });
                }
            }
        }

        offset = header_end.saturating_add(padded_bytes);
        hdu_index += 1;
    }

    Err("FITS file did not contain a recognizable 1D spectrum HDU".into())
}

fn parse_json_1d_spectrum(text: &str) -> Result<ParsedSpectrumColumns, String> {
    let val: serde_json::Value =
        serde_json::from_str(text).map_err(|e| format!("Invalid JSON spectrum: {e}"))?;

    if let Some(obj) = val.as_object() {
        let extract_arr = |keys: &[&str]| -> Option<(String, Vec<f64>)> {
            for &k in keys {
                if let Some(arr) = obj.get(k).and_then(|v| v.as_array()) {
                    let nums: Vec<f64> = arr.iter().filter_map(|v| v.as_f64()).collect();
                    if nums.len() >= 4 {
                        return Some((k.to_string(), nums));
                    }
                }
            }
            None
        };

        let (w_key, mut wave) = extract_arr(&[
            "wavelength_a",
            "wavelength_grid_a",
            "wavelength",
            "wave",
            "lambda",
            "loglam",
        ])
        .ok_or_else(|| "JSON spectrum missing wavelength array".to_string())?;
        if w_key == "loglam" {
            for w in &mut wave {
                *w = 10.0_f64.powf(*w);
            }
        }
        let (_, flux) = extract_arr(&["flux", "norm_flux", "flux_norm", "flam"])
            .ok_or_else(|| "JSON spectrum missing flux array".to_string())?;
        let flux_err = extract_arr(&["flux_err", "error", "err", "sigma", "ivar"]).map(|(k, v)| {
            let is_ivar = k == "ivar";
            v.into_iter()
                .map(|raw| convert_err_or_ivar(raw, is_ivar))
                .collect::<Vec<f64>>()
        });
        let n = wave.len().min(flux.len()).min(MAX_SPECTRUM_PIXELS);
        wave.truncate(n);
        let mut flux = flux;
        flux.truncate(n);
        let flux_err = flux_err.and_then(|mut e| {
            if e.len() >= n {
                e.truncate(n);
                Some(e)
            } else {
                None
            }
        });
        return Ok(ParsedSpectrumColumns {
            wavelength_a: wave,
            flux,
            flux_err,
            format: "json",
        });
    }

    if let Some(arr) = val.as_array() {
        let mut wave = Vec::new();
        let mut flux = Vec::new();
        let mut err = Vec::new();
        let mut has_err = false;
        for row in arr.iter().take(MAX_SPECTRUM_PIXELS) {
            let Some(obj) = row.as_object() else {
                continue;
            };
            let w = obj
                .get("wavelength_a")
                .or_else(|| obj.get("wavelength"))
                .or_else(|| obj.get("wave"))
                .or_else(|| obj.get("lambda"))
                .and_then(|v| v.as_f64())
                .or_else(|| obj.get("loglam").and_then(|v| v.as_f64()).map(|l| 10.0_f64.powf(l)));
            let f = obj
                .get("flux")
                .or_else(|| obj.get("norm_flux"))
                .and_then(|v| v.as_f64());
            if let (Some(wv), Some(fv)) = (w, f) {
                if wv.is_finite() && fv.is_finite() {
                    wave.push(wv);
                    flux.push(fv);
                    if let Some(ev) = obj
                        .get("flux_err")
                        .or_else(|| obj.get("error"))
                        .and_then(|v| v.as_f64())
                    {
                        has_err = true;
                        err.push(convert_err_or_ivar(ev, false));
                    } else if let Some(iv) = obj.get("ivar").and_then(|v| v.as_f64()) {
                        has_err = true;
                        err.push(convert_err_or_ivar(iv, true));
                    } else {
                        err.push(MASKED_FLUX_ERR);
                    }
                }
            }
        }
        if wave.len() >= 4 {
            return Ok(ParsedSpectrumColumns {
                wavelength_a: wave,
                flux,
                flux_err: if has_err { Some(err) } else { None },
                format: "json",
            });
        }
    }

    Err("JSON payload did not contain a 1D spectrum".into())
}

fn parse_csv_1d_spectrum(text: &str) -> Result<ParsedSpectrumColumns, String> {
    let mut wave_col: Option<usize> = None;
    let mut flux_col: Option<usize> = None;
    let mut err_col: Option<usize> = None;
    let mut err_is_ivar = false;
    let mut is_loglam = false;
    let mut wave = Vec::new();
    let mut flux = Vec::new();
    let mut err = Vec::new();
    let mut has_err = false;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let parts: Vec<&str> = if line.contains(',') {
            line.split(',').map(str::trim).collect()
        } else if line.contains('\t') {
            line.split('\t').map(str::trim).collect()
        } else {
            line.split_whitespace().collect()
        };
        if parts.len() < 2 {
            continue;
        }
        // Detect header row if first two cells are non-numeric
        if parts[0].parse::<f64>().is_err() && parts[1].parse::<f64>().is_err() {
            for (i, h) in parts.iter().enumerate() {
                let hl = h.to_ascii_lowercase();
                if wave_col.is_none()
                    && (hl.contains("wave")
                        || hl.contains("lam")
                        || hl == "x"
                        || hl == "angstrom")
                {
                    wave_col = Some(i);
                    is_loglam = hl.contains("loglam");
                } else if flux_col.is_none()
                    && (hl.contains("flux") || hl == "y" || hl == "spec")
                {
                    flux_col = Some(i);
                } else if err_col.is_none()
                    && (hl.contains("err") || hl.contains("sig") || hl.contains("ivar"))
                {
                    err_col = Some(i);
                    err_is_ivar = hl.contains("ivar");
                }
            }
            continue;
        }

        let wi = wave_col.unwrap_or(0);
        let fi = flux_col.unwrap_or(1);
        let ei = err_col.or(if parts.len() >= 3 { Some(2) } else { None });
        if wi >= parts.len() || fi >= parts.len() {
            continue;
        }
        if let (Ok(wv), Ok(fv)) = (parts[wi].parse::<f64>(), parts[fi].parse::<f64>()) {
            let w = if is_loglam { 10.0_f64.powf(wv) } else { wv };
            if w.is_finite() && fv.is_finite() {
                wave.push(w);
                flux.push(fv);
                if let Some(e_idx) = ei {
                    if let Some(Ok(ev)) = parts.get(e_idx).map(|s| s.parse::<f64>()) {
                        has_err = true;
                        err.push(convert_err_or_ivar(ev, err_is_ivar));
                    } else {
                        err.push(MASKED_FLUX_ERR);
                    }
                }
            }
        }
        if wave.len() >= MAX_SPECTRUM_PIXELS {
            break;
        }
    }

    if wave.len() < 4 {
        return Err("CSV/ASCII payload did not contain at least 4 valid spectrum rows".into());
    }
    let flux_err = if has_err && err.len() == wave.len() {
        Some(err)
    } else {
        None
    };
    Ok(ParsedSpectrumColumns {
        wavelength_a: wave,
        flux,
        flux_err,
        format: "csv",
    })
}

fn parse_spectrum_bytes(raw: &[u8]) -> Result<ParsedSpectrumColumns, String> {
    let bytes = maybe_gunzip(raw, MAX_OBS_FETCH_BYTES)?;
    if bytes.starts_with(b"SIMPLE  =") {
        return parse_fits_1d_spectrum(&bytes);
    }
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| "Upstream payload is neither FITS nor valid UTF-8 text".to_string())?;
    let trimmed = text.trim_start();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        return parse_json_1d_spectrum(trimmed);
    }
    parse_csv_1d_spectrum(trimmed)
}

/// Convert raw parsed wavelength/flux columns into HaloSight's native 1D spectrum JSON structure
/// centered on `rest_wavelength_a * (1 + z_abs)` within `±vel_window_kms`.
fn build_native_spectrum(
    parsed: ParsedSpectrumColumns,
    ion_id: String,
    label: String,
    band: String,
    rest_wavelength_a: f64,
    z_abs: f64,
    vel_window_kms: f64,
) -> ObsNativeSpectrum1D {
    let mut rows: Vec<(f64, f64, f64)> = Vec::with_capacity(parsed.wavelength_a.len());
    let has_err = parsed.flux_err.is_some();
    for i in 0..parsed.wavelength_a.len().min(parsed.flux.len()) {
        let w = parsed.wavelength_a[i];
        let f = parsed.flux[i];
        let e = parsed
            .flux_err
            .as_ref()
            .and_then(|v| v.get(i).copied())
            .unwrap_or(0.05);
        if w.is_finite() && f.is_finite() && w > 0.0 {
            rows.push((w, f, if e.is_finite() && e > 0.0 { e } else { 0.05 }));
        }
    }
    rows.sort_by(|a, b| a.0.total_cmp(&b.0));

    let obs_center_a = rest_wavelength_a * (1.0 + z_abs);
    let in_window: Vec<(f64, f64, f64)> = rows
        .iter()
        .copied()
        .filter(|(w, _, _)| {
            let v = C_KMS * (w - obs_center_a) / obs_center_a;
            v.abs() <= vel_window_kms
        })
        .collect();

    // If the fetched spectrum spans a different wavelength range than obs_center_a, keep all rows
    // and center velocity at the median wavelength so the spectrum is always visible.
    let (active_rows, center_a, eff_rest_a) = if in_window.len() >= 8 {
        (in_window, obs_center_a, rest_wavelength_a)
    } else {
        let mid = rows
            .get(rows.len() / 2)
            .map(|r| r.0)
            .unwrap_or(obs_center_a);
        (rows, mid, mid / (1.0 + z_abs).max(1e-6))
    };

    // Continuum normalization when raw flux is not already normalized around 1.0
    let mut sorted_f: Vec<f64> = active_rows.iter().map(|r| r.1).collect();
    sorted_f.sort_by(|a, b| a.total_cmp(b));
    let p85 = sorted_f
        .get(((sorted_f.len() as f64) * 0.85) as usize)
        .copied()
        .unwrap_or(1.0);
    let max_f = sorted_f.last().copied().unwrap_or(1.0);
    let scale = if p85 > 0.0 && (max_f > 1.8 || p85 < 0.2) {
        p85
    } else {
        1.0
    };

    let n = active_rows.len();
    let mut wavelength_grid_a = Vec::with_capacity(n);
    let mut velocity_kms = Vec::with_capacity(n);
    let mut flux = Vec::with_capacity(n);
    let mut flux_err = Vec::with_capacity(n);
    let mut continuum = Vec::with_capacity(n);
    let mut snr_samples = Vec::with_capacity(n);

    for (w, f, e) in active_rows {
        let nf = f / scale;
        let is_masked = has_err && e >= MASKED_FLUX_ERR * 0.5;
        let ne = if !has_err {
            0.05
        } else if is_masked {
            MASKED_FLUX_ERR
        } else {
            (e / scale).max(1e-4)
        };
        wavelength_grid_a.push(w);
        velocity_kms.push(C_KMS * (w - center_a) / center_a);
        flux.push(nf);
        flux_err.push(ne);
        continuum.push(1.0);
        if ne > 0.0 && !is_masked {
            snr_samples.push((nf.abs() / ne).clamp(0.5, 500.0));
        }
    }

    // Unbiased trapezoidal rest-frame equivalent width [mÅ]:
    // W_r = sum(0.5 * ((1 - F_{i-1}) + (1 - F_i)) * dlambda_rest_i) without per-pixel clipping.
    let mut ew_vel = 0.0_f64;
    for i in 1..n {
        let dv = (velocity_kms[i] - velocity_kms[i - 1]).abs();
        let d0 = 1.0 - flux[i - 1];
        let d1 = 1.0 - flux[i];
        ew_vel += 0.5 * (d0 + d1) * dv;
    }
    let ew_milli_a = (ew_vel / C_KMS) * eff_rest_a * 1000.0;

    snr_samples.sort_by(|a, b| a.total_cmp(b));
    let snr_median = snr_samples
        .get(snr_samples.len() / 2)
        .copied()
        .unwrap_or(15.0);

    ObsNativeSpectrum1D {
        ion_id,
        label,
        band,
        wavelength_a: eff_rest_a,
        wavelength_grid_a,
        velocity_kms,
        flux,
        flux_err,
        continuum,
        ew_milli_a,
        snr_median,
        n_pixels: n,
    }
}

/// Offline curated spectral loader fallback: generates a physically faithful, instrument-convolved
/// benchmark absorption spectrum (exact Weideman Faddeeva Voigt components + Gaussian LSF for `R`
/// + deterministic photon noise at `snr_median`) when upstream archives are unreachable or offline.
fn synthesize_curated_benchmark_spectrum(
    target: &ObsArchiveTarget,
    rest_wavelength_a: f64,
    z_abs: f64,
    vel_window_kms: f64,
) -> ObsNativeSpectrum1D {
    let n_pix: usize = 321;
    let v_min = -vel_window_kms.clamp(200.0, 2000.0);
    let v_max = -v_min;
    let dv = (v_max - v_min) / ((n_pix - 1) as f64);

    // Target-specific multi-component Voigt parameters: (v_center_kms, b_kms, tau_0, damping_a)
    let components: &[(f64, f64, f64, f64)] = match target.id.as_str() {
        "cos_halos_j0910_p1014" => &[(-28.0, 32.0, 1.35, 0.004), (44.0, 24.0, 0.72, 0.003)],
        "cos_halos_j0943_p0531" => &[(-65.0, 22.0, 1.85, 0.012), (18.0, 35.0, 3.40, 0.020), (112.0, 19.0, 0.65, 0.005)],
        "cos_halos_j1016_p4706" => &[(-14.0, 26.0, 1.55, 0.006), (52.0, 18.0, 0.58, 0.004)],
        "cos_dwarfs_j0820_p2334" => &[(-18.0, 24.0, 0.92, 0.004), (36.0, 20.0, 0.44, 0.003)],
        "cos_dwarfs_j1059_p1441" => &[(-8.0, 19.0, 1.60, 0.008), (42.0, 15.0, 0.48, 0.004)],
        "kodiaq_j1435_p5359" => &[(-48.0, 9.5, 1.45, 0.003), (-6.0, 7.2, 2.20, 0.004), (31.0, 11.0, 0.88, 0.003)],
        "kodiaq_q0956_p122" => &[(-34.0, 11.0, 1.15, 0.003), (12.0, 8.8, 1.75, 0.004), (74.0, 13.5, 0.52, 0.003)],
        "squad_he0940_m1050" => &[(-52.0, 6.8, 1.10, 0.002), (-12.0, 5.4, 2.65, 0.003), (24.0, 8.2, 1.35, 0.002), (68.0, 7.5, 0.46, 0.002)],
        "squad_q1101_m264" => &[(-38.0, 6.5, 1.95, 0.004), (4.0, 7.8, 3.10, 0.005), (49.0, 9.2, 0.78, 0.003)],
        "sdss_j0927_p2943" => &[(-20.0, 48.0, 1.25, 0.006), (85.0, 55.0, 0.42, 0.005)],
        _ => &[(0.0, 25.0, 1.25, 0.005)],
    };

    let mut velocity_kms = Vec::with_capacity(n_pix);
    let mut intrinsic = Vec::with_capacity(n_pix);
    for i in 0..n_pix {
        let v = v_min + (i as f64) * dv;
        velocity_kms.push(v);
        let mut tau = 0.0_f64;
        for &(vc, b, tau0, a) in components {
            let u = (v - vc) / b.max(1.0);
            tau += tau0 * faddeeva_voigt_h(a, u);
        }
        intrinsic.push((-tau).exp().clamp(0.0, 1.0));
    }

    // Convolve with Gaussian LSF matching target resolution R
    let fwhm_kms = C_KMS / target.resolution_r.max(500.0);
    let sigma_pix = (fwhm_kms / 2.354_820_045_03) / dv.max(1e-6);
    let convolved = if sigma_pix > 0.25 {
        let half_w = (sigma_pix * 4.0).ceil() as isize;
        let mut kernel = Vec::with_capacity((2 * half_w + 1) as usize);
        let mut ksum = 0.0;
        for k in -half_w..=half_w {
            let x = (k as f64) / sigma_pix;
            let w = (-0.5 * x * x).exp();
            kernel.push(w);
            ksum += w;
        }
        for w in &mut kernel {
            *w /= ksum;
        }
        let mut out = vec![1.0; n_pix];
        for (i, slot) in out.iter_mut().enumerate().take(n_pix) {
            let mut acc = 0.0;
            for (ki, &kw) in kernel.iter().enumerate() {
                let idx = (i as isize + ki as isize - half_w).clamp(0, (n_pix - 1) as isize) as usize;
                acc += intrinsic[idx] * kw;
            }
            *slot = acc;
        }
        out
    } else {
        intrinsic
    };

    // Deterministic Box-Muller photon noise matching target SNR
    let mut rng_state = target
        .id
        .bytes()
        .fold(0x9e37_79b9_7f4a_7c15_u64, |acc, b| {
            acc.wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(b as u64)
        });
    let mut next_f64 = || -> f64 {
        rng_state = rng_state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = rng_state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^= z >> 31;
        ((z >> 11) as f64) * (1.0 / ((1_u64 << 53) as f64))
    };
    let sigma_noise = (1.0 / target.snr_median.max(3.0)).clamp(0.005, 0.25);

    let obs_center_a = rest_wavelength_a * (1.0 + z_abs);
    let mut wavelength_grid_a = Vec::with_capacity(n_pix);
    let mut flux = Vec::with_capacity(n_pix);
    let mut flux_err = Vec::with_capacity(n_pix);
    let mut continuum = Vec::with_capacity(n_pix);

    for i in 0..n_pix {
        let u1: f64 = next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2: f64 = next_f64();
        let z0 = (-2.0_f64 * u1.ln()).sqrt() * (2.0 * PI * u2).cos();
        let err = (sigma_noise * (0.4 + 0.6 * convolved[i].max(0.05)).sqrt()).max(0.004);
        let noisy = (convolved[i] + z0 * err).clamp(-0.15, 1.35);
        wavelength_grid_a.push(obs_center_a * (1.0 + velocity_kms[i] / C_KMS));
        flux.push(noisy);
        flux_err.push(err);
        continuum.push(1.0);
    }

    // Unbiased trapezoidal rest-frame equivalent width [mÅ] without per-pixel clipping
    let mut ew_vel = 0.0_f64;
    for i in 1..n_pix {
        let d0 = 1.0 - flux[i - 1];
        let d1 = 1.0 - flux[i];
        ew_vel += 0.5 * (d0 + d1) * dv;
    }
    let ew_milli_a = (ew_vel / C_KMS) * rest_wavelength_a * 1000.0;

    ObsNativeSpectrum1D {
        ion_id: format!("obs_{}", target.id),
        label: format!("{} ({})", target.name, target.featured_line),
        band: target.band.clone(),
        wavelength_a: rest_wavelength_a,
        wavelength_grid_a,
        velocity_kms,
        flux,
        flux_err,
        continuum,
        ew_milli_a,
        snr_median: target.snr_median,
        n_pixels: n_pix,
    }
}

const OBS_ARCHIVE_CATALOG_CACHE_CONTROL: &str = "private, no-cache";

/// `GET /api/obs-archive/catalog`
pub async fn obs_archive_catalog_handler(
    State(_state): State<AppState>,
    req_headers: HeaderMap,
) -> Response {
    static CACHED: OnceLock<(axum::body::Bytes, String)> = OnceLock::new();
    let (bytes, etag) = CACHED.get_or_init(|| {
        let payload = ObsArchiveCatalogResponse {
            targets: curated_obs_archive_targets(),
            allowlisted_hosts: ALLOWED_OBS_ARCHIVE_HOSTS
                .iter()
                .map(|h| (*h).to_string())
                .collect(),
            max_fetch_bytes: MAX_OBS_FETCH_BYTES,
            cache_dir: "cache://obs-archive".to_string(),
        };
        let raw = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());
        let etag = crate::compute_sha256_etag(&raw);
        (axum::body::Bytes::from(raw), etag)
    });
    crate::bytes_sha256_etag_response(
        &req_headers,
        bytes.clone(),
        etag,
        OBS_ARCHIVE_CATALOG_CACHE_CONTROL,
    )
}

/// `POST /api/obs-archive/fetch`
pub async fn obs_archive_fetch_handler(
    State(state): State<AppState>,
    Json(req): Json<ObsArchiveFetchRequest>,
) -> Response {
    let t0 = Instant::now();
    let trimmed_target_id = req
        .target_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let trimmed_url = req.url.as_deref().map(str::trim).filter(|s| !s.is_empty());

    if trimmed_target_id.is_some() && trimmed_url.is_some() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Provide either 'target_id' or a custom 'url', not both"
            })),
        )
            .into_response();
    }

    let curated = trimmed_target_id.and_then(find_curated_target);

    if let Some(tid) = trimmed_target_id {
        if curated.is_none() {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Unknown curated target_id '{tid}'")
                })),
            )
                .into_response();
        }
    }

    let raw_url = match trimmed_url {
        Some(u) => u.to_string(),
        None => match &curated {
            Some(t) => t.fetch_url.clone(),
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": "Provide either a curated target_id or an allowlisted HTTPS url"
                    })),
                )
                    .into_response();
            }
        },
    };

    // Always enforce strict HTTPS + host allowlist before any cache or network access.
    let validated_url = match validate_obs_archive_url(&raw_url) {
        Ok(u) => u,
        Err(msg) => {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let rest_wavelength_a = req
        .rest_wavelength_a
        .filter(|v| v.is_finite() && *v > 10.0)
        .or_else(|| curated.as_ref().map(|t| t.rest_wavelength_a))
        .unwrap_or(1215.6701);
    let z_abs = req
        .z_abs
        .filter(|v| v.is_finite() && *v >= 0.0 && *v < 15.0)
        .or_else(|| curated.as_ref().map(|t| t.z_abs))
        .unwrap_or(0.0);
    let vel_window_kms = req
        .vel_window_kms
        .filter(|v| v.is_finite())
        .unwrap_or(650.0)
        .clamp(200.0, 2000.0);

    let cache_key = sha256_hex(
        format!(
            "obs-v1|{}|{}|{:.4}|{:.6}|{:.1}",
            curated.as_ref().map(|t| t.id.as_str()).unwrap_or("custom"),
            validated_url.as_str(),
            rest_wavelength_a,
            z_abs,
            vel_window_kms
        )
        .as_bytes(),
    );
    let cache_dir = obs_archive_cache_dir(&state);

    if !req.bypass_cache && !req.prefer_offline {
        let dir_read = cache_dir.clone();
        let key_read = cache_key.clone();
        let cached_opt = tokio::task::spawn_blocking(move || read_cached_obs(&dir_read, &key_read))
            .await
            .ok()
            .flatten();
        if let Some(mut cached) = cached_opt {
            cached.cache_hit = true;
            cached.source_mode = "disk_cache".into();
            cached.elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            return (StatusCode::OK, Json(cached)).into_response();
        }
    }

    let offline_env = std::env::var("CGS_OBS_ARCHIVE_OFFLINE_ONLY").ok().as_deref() == Some("1");
    let fallback_notice: Option<String>;

    if !req.prefer_offline && !offline_env {
        let client = match obs_archive_http_client() {
            Ok(c) => c,
            Err(msg) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
        };
        match fetch_with_policy(client, validated_url.clone(), MAX_OBS_FETCH_BYTES, validate_obs_archive_url).await {
            Ok(bytes) => {
                let (
                    target_id,
                    name,
                    survey,
                    archive,
                    instrument,
                    resolution_r,
                    ra_deg,
                    dec_deg,
                    z_qso,
                    featured_line,
                    band,
                    citation,
                    bibcode,
                ) = match &curated {
                    Some(t) => (
                        t.id.clone(),
                        t.name.clone(),
                        t.survey.clone(),
                        t.archive.clone(),
                        t.instrument.clone(),
                        t.resolution_r,
                        Some(t.ra_deg),
                        Some(t.dec_deg),
                        Some(t.z_qso),
                        t.featured_line.clone(),
                        t.band.clone(),
                        t.citation.clone(),
                        t.bibcode.clone(),
                    ),
                    None => (
                        format!("custom_{}", cache_key.get(..10).unwrap_or(&cache_key)),
                        validated_url
                            .path_segments()
                            .and_then(|mut s| s.next_back())
                            .filter(|s| !s.is_empty())
                            .unwrap_or("Observed Spectrum")
                            .to_string(),
                        "Custom Archive URL".into(),
                        validated_url.host_str().unwrap_or("archive").to_string(),
                        "Public Archive".into(),
                        18_000.0,
                        None,
                        None,
                        None,
                        format!("{:.1} A", rest_wavelength_a),
                        if rest_wavelength_a < 3000.0 {
                            "UV".into()
                        } else {
                            "Optical".into()
                        },
                        format!(
                            "Fetched from {}",
                            validated_url.host_str().unwrap_or("archive")
                        ),
                        String::new(),
                    ),
                };

                let spec_id = format!("obs_{target_id}");
                let spec_label = format!("{name} ({featured_line})");
                let parse_result = tokio::task::spawn_blocking(move || {
                    let parsed = parse_spectrum_bytes(&bytes)?;
                    let format_detected = parsed.format.to_string();
                    let spectrum = build_native_spectrum(
                        parsed,
                        spec_id,
                        spec_label,
                        band,
                        rest_wavelength_a,
                        z_abs,
                        vel_window_kms,
                    );
                    Ok::<_, String>((format_detected, spectrum))
                })
                .await
                .map_err(|e| format!("Spectrum parse worker panicked: {e}"))
                .and_then(|r| r);

                match parse_result {
                    Ok((format_detected, spectrum)) => {
                        let response = ObsArchiveFetchResponse {
                            target_id,
                            name,
                            survey,
                            archive,
                            instrument,
                            resolution_r,
                            ra_deg,
                            dec_deg,
                            z_qso,
                            z_abs,
                            featured_line,
                            rest_wavelength_a,
                            source_mode: "live_archive".into(),
                            cache_hit: false,
                            cache_key: cache_key.clone(),
                            format_detected,
                            notice: None,
                            citation,
                            bibcode,
                            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                            spectrum,
                        };
                        let dir_write = cache_dir.clone();
                        let key_write = cache_key.clone();
                        let resp_write = response.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            write_cached_obs(&dir_write, &key_write, &resp_write);
                        })
                        .await;
                        return (StatusCode::OK, Json(response)).into_response();
                    }
                    Err(parse_err) => {
                        fallback_notice = Some(format!(
                            "Upstream payload could not be parsed as 1D spectrum ({parse_err}); served offline curated spectrum."
                        ));
                    }
                }
            }
            Err(FetchError::TooLarge) => {
                return (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(serde_json::json!({
                        "error": FetchError::TooLarge.to_string()
                    })),
                )
                    .into_response();
            }
            Err(FetchError::SsrfBlocked(msg)) => {
                return (
                    StatusCode::FORBIDDEN,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
            Err(err) => {
                fallback_notice = Some(format!(
                    "Upstream archive unreachable ({err}); served offline curated benchmark spectrum."
                ));
            }
        }
    } else if req.prefer_offline {
        fallback_notice = Some("Offline curated mode selected.".into());
    } else {
        fallback_notice = Some("Server running in offline archive mode.".into());
    }

    // Offline curated spectral loader fallback for curated targets
    if let Some(target) = curated {
        let spectrum =
            synthesize_curated_benchmark_spectrum(&target, rest_wavelength_a, z_abs, vel_window_kms);
        let response = ObsArchiveFetchResponse {
            target_id: target.id.clone(),
            name: target.name.clone(),
            survey: target.survey.clone(),
            archive: target.archive.clone(),
            instrument: target.instrument.clone(),
            resolution_r: target.resolution_r,
            ra_deg: Some(target.ra_deg),
            dec_deg: Some(target.dec_deg),
            z_qso: Some(target.z_qso),
            z_abs,
            featured_line: target.featured_line.clone(),
            rest_wavelength_a,
            source_mode: "offline_curated".into(),
            cache_hit: false,
            cache_key: cache_key.clone(),
            format_detected: "curated".into(),
            notice: fallback_notice,
            citation: target.citation,
            bibcode: target.bibcode,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            spectrum,
        };
        // Never persist synthetic `offline_curated` fallbacks under the live disk cache key,
        // preserving true provenance so synthetic data can never poison live fetches.
        return (StatusCode::OK, Json(response)).into_response();
    }

    (
        StatusCode::BAD_GATEWAY,
        Json(serde_json::json!({
            "error": fallback_notice.unwrap_or_else(|| "Unable to fetch custom archive URL".into())
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{header, Request},
        routing::get,
        Router,
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_state() -> (AppState, PathBuf) {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "cgs-obs-archive-test-{}-{nanos}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        (AppState::new(dir.clone(), dir.clone()), dir)
    }

    fn test_router(state: AppState) -> Router {
        Router::new()
            .route("/api/obs-archive/catalog", get(obs_archive_catalog_handler))
            .route(
                "/api/obs-archive/fetch",
                axum::routing::post(obs_archive_fetch_handler),
            )
            .with_state(state)
    }

    #[test]
    fn ssrf_allowlist_accepts_only_curated_https_hosts() {
        for host in ALLOWED_OBS_ARCHIVE_HOSTS {
            let url = format!("https://{host}/path/spec.fits");
            assert!(
                validate_obs_archive_url(&url).is_ok(),
                "Expected allowlisted host {host} to pass"
            );
        }

        // Reject HTTP, non-allowlisted hosts, subdomains, loopback, metadata IP, credentials, ports
        let bad_urls = [
            "http://mast.stsci.edu/spec.fits",
            "file:///etc/passwd",
            "https://evil.example.com/spec.fits",
            "https://mast.stsci.edu.evil.com/spec.fits",
            "https://127.0.0.1/spec.fits",
            "https://169.254.169.254/latest/meta-data/",
            "https://localhost/spec.fits",
            "https://user:pass@mast.stsci.edu/spec.fits",
            "https://mast.stsci.edu:8443/spec.fits",
        ];
        for bad in bad_urls {
            assert!(
                validate_obs_archive_url(bad).is_err(),
                "Expected SSRF URL '{bad}' to be rejected"
            );
        }
    }

    #[tokio::test]
    async fn catalog_endpoint_returns_curated_benchmark_surveys() {
        let (state, dir) = test_state();
        let app = test_router(state);
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/obs-archive/catalog")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let targets = json["targets"].as_array().unwrap();
        assert!(targets.len() >= 8);
        assert_eq!(json["max_fetch_bytes"].as_u64(), Some(16 * 1024 * 1024));
        assert_eq!(json["cache_dir"].as_str(), Some("cache://obs-archive"));
        assert!(
            !json["cache_dir"]
                .as_str()
                .unwrap_or("")
                .contains(&dir.display().to_string()),
            "raw host cache_dir path must be redacted"
        );

        let surveys: Vec<&str> = targets
            .iter()
            .filter_map(|t| t["survey"].as_str())
            .collect();
        assert!(surveys.contains(&"COS-Halos"));
        assert!(surveys.contains(&"COS-Dwarfs"));
        assert!(surveys.contains(&"KODIAQ"));
        assert!(surveys.contains(&"UVES SQUAD"));
        assert!(surveys.contains(&"SDSS DR17"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn fetch_endpoint_rejects_ssrf_url_with_403() {
        let (state, dir) = test_state();
        let app = test_router(state);
        let payload = serde_json::json!({
            "url": "https://169.254.169.254/latest/meta-data/",
            "prefer_offline": true
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/obs-archive/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn fetch_endpoint_offline_curated_never_poisons_live_disk_cache() {
        let (state, dir) = test_state();
        let app = test_router(state.clone());
        let payload = serde_json::json!({
            "target_id": "cos_halos_j0910_p1014",
            "prefer_offline": true
        });
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/obs-archive/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let body1 = resp1.into_body().collect().await.unwrap().to_bytes();
        let parsed1: ObsArchiveFetchResponse = serde_json::from_slice(&body1).unwrap();
        assert_eq!(parsed1.source_mode, "offline_curated");
        assert!(!parsed1.cache_hit);
        assert!(parsed1.spectrum.n_pixels >= 100);
        assert!(parsed1.spectrum.ew_milli_a > 50.0);

        // Offline curated fallback must NEVER be persisted into the live disk cache.
        let cache_dir = obs_archive_cache_dir(&state);
        assert!(
            read_cached_obs(&cache_dir, &parsed1.cache_key).is_none(),
            "Synthetic offline_curated fallback must not be written to live disk cache"
        );

        // Even if a stale poisoned offline_curated file existed on disk, read_cached_obs rejects it.
        let _ = std::fs::create_dir_all(&cache_dir);
        let poisoned = CachedObsEnvelope {
            updated_at_ms: now_unix_ms(),
            response: parsed1.clone(),
        };
        std::fs::write(
            cache_dir.join(format!("{}.json", parsed1.cache_key)),
            serde_json::to_string(&poisoned).unwrap(),
        )
        .unwrap();
        assert!(
            read_cached_obs(&cache_dir, &parsed1.cache_key).is_none(),
            "Poisoned offline_curated cache entry must never be served as live disk_cache"
        );

        // A genuine live_archive entry IS cached and served on subsequent live requests.
        let mut live_resp = parsed1.clone();
        live_resp.source_mode = "live_archive".into();
        live_resp.notice = None;
        write_cached_obs(&cache_dir, &live_resp.cache_key, &live_resp);
        assert!(read_cached_obs(&cache_dir, &live_resp.cache_key).is_some());

        let live_payload = serde_json::json!({
            "target_id": "cos_halos_j0910_p1014",
            "prefer_offline": false
        });
        let resp2 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/obs-archive/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(live_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let body2 = resp2.into_body().collect().await.unwrap().to_bytes();
        let parsed2: ObsArchiveFetchResponse = serde_json::from_slice(&body2).unwrap();
        assert_eq!(parsed2.source_mode, "disk_cache");
        assert!(parsed2.cache_hit);
        assert_eq!(parsed2.spectrum.n_pixels, parsed1.spectrum.n_pixels);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn mock_http_fetch_enforces_size_cap_redirects_and_parsers() {
        // Spin up a local mock HTTP server to test real reqwest streaming, size cap,
        // redirect blocking, and CSV/JSON/FITS parsing without any internet access.
        let mock_app = Router::new()
            .route(
                "/spec.csv",
                get(|| async {
                    "wavelength,flux,error\n1178.0,1.0,0.05\n1179.0,0.82,0.04\n1180.0,0.45,0.03\n1181.0,0.91,0.05\n1182.0,1.0,0.05\n"
                }),
            )
            .route(
                "/spec.json",
                get(|| async {
                    Json(serde_json::json!({
                        "wavelength_a": [1214.0, 1215.0, 1215.67, 1216.2, 1217.0],
                        "flux": [1.0, 0.85, 0.30, 0.88, 1.0],
                        "flux_err": [0.04, 0.04, 0.03, 0.04, 0.04]
                    }))
                }),
            )
            .route(
                "/oversized",
                get(|| async { vec![b'A'; 4096] }),
            )
            .route(
                "/redirect-evil",
                get(|| async {
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "https://evil.example.com/secret")],
                    )
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let client = build_obs_archive_http_client().expect("SSRF-safe HTTP client must build");
        let allow_localhost = move |raw: &str| -> Result<reqwest::Url, String> {
            let u = reqwest::Url::parse(raw).map_err(|e| e.to_string())?;
            if u.host_str() == Some("127.0.0.1") {
                Ok(u)
            } else {
                Err(format!("Blocked redirect to non-local host {:?}", u.host_str()))
            }
        };

        // 1. CSV fetch + parse
        let csv_url = reqwest::Url::parse(&format!("http://{addr}/spec.csv")).unwrap();
        let csv_bytes = fetch_with_policy(&client, csv_url, 1024 * 1024, allow_localhost)
            .await
            .unwrap();
        let parsed_csv = parse_spectrum_bytes(&csv_bytes).unwrap();
        assert_eq!(parsed_csv.format, "csv");
        assert_eq!(parsed_csv.wavelength_a.len(), 5);

        // 2. JSON fetch + parse
        let json_url = reqwest::Url::parse(&format!("http://{addr}/spec.json")).unwrap();
        let json_bytes = fetch_with_policy(&client, json_url, 1024 * 1024, allow_localhost)
            .await
            .unwrap();
        let parsed_json = parse_spectrum_bytes(&json_bytes).unwrap();
        assert_eq!(parsed_json.format, "json");
        assert_eq!(parsed_json.flux.len(), 5);

        // 3. Bounded size cap rejection (cap = 1024 bytes, body = 4096 bytes)
        let big_url = reqwest::Url::parse(&format!("http://{addr}/oversized")).unwrap();
        let big_err = fetch_with_policy(&client, big_url, 1024, allow_localhost)
            .await
            .unwrap_err();
        assert_eq!(big_err, FetchError::TooLarge);

        // 4. Redirect to non-allowlisted host is blocked by Policy::none() + validator
        let redir_url = reqwest::Url::parse(&format!("http://{addr}/redirect-evil")).unwrap();
        let redir_err = fetch_with_policy(&client, redir_url, 1024 * 1024, allow_localhost)
            .await
            .unwrap_err();
        assert!(matches!(redir_err, FetchError::SsrfBlocked(_)));

        server_handle.abort();
    }

    #[test]
    fn fits_1d_primary_image_parser_extracts_wavelength_and_flux() {
        let mut header = [b' '; FITS_BLOCK_BYTES];
        let cards = [
            "SIMPLE  =                    T / Primary FITS",
            "BITPIX  =                  -32 / IEEE float32",
            "NAXIS   =                    1 / 1D spectrum",
            "NAXIS1  =                    6 / pixels",
            "CRVAL1  =              1214.00 / Angstrom",
            "CDELT1  =                 0.50 / Angstrom per pixel",
            "CRPIX1  =                  1.0 / Reference pixel",
            "END",
        ];
        for (i, card) in cards.iter().enumerate() {
            let bytes = card.as_bytes();
            header[i * FITS_CARD_BYTES..i * FITS_CARD_BYTES + bytes.len()].copy_from_slice(bytes);
        }
        let fluxes: [f32; 6] = [1.0, 0.9, 0.5, 0.4, 0.85, 1.0];
        let mut payload = vec![0u8; FITS_BLOCK_BYTES];
        for (i, &val) in fluxes.iter().enumerate() {
            payload[i * 4..(i + 1) * 4].copy_from_slice(&val.to_be_bytes());
        }
        let mut fits_bytes = Vec::with_capacity(FITS_BLOCK_BYTES * 2);
        fits_bytes.extend_from_slice(&header);
        fits_bytes.extend_from_slice(&payload);

        let parsed = parse_spectrum_bytes(&fits_bytes).unwrap();
        assert_eq!(parsed.format, "fits");
        assert_eq!(parsed.wavelength_a.len(), 6);
        assert!((parsed.wavelength_a[0] - 1214.0).abs() < 1e-6);
        assert!((parsed.wavelength_a[2] - 1215.0).abs() < 1e-6);
        assert!((parsed.flux[3] - 0.4).abs() < 1e-5);
    }

    #[test]
    fn fits_bintable_handles_all_tform_offsets_and_masked_ivar() {
        // Primary empty HDU
        let mut primary = [b' '; FITS_BLOCK_BYTES];
        for (i, card) in [
            "SIMPLE  =                    T / Primary FITS",
            "BITPIX  =                    8 / byte",
            "NAXIS   =                    0 / no primary image",
            "EXTEND  =                    T / extensions follow",
            "END",
        ]
        .iter()
        .enumerate()
        {
            let b = card.as_bytes();
            primary[i * FITS_CARD_BYTES..i * FITS_CARD_BYTES + b.len()].copy_from_slice(b);
        }

        // BINTABLE with preceding X (12 bits -> 2 bytes), C (8 bytes), P (8 bytes),
        // followed by LOGLAM (1E = 4B), FLUX (1E = 4B), IVAR (1E = 4B) -> NAXIS1 = 30 bytes
        let naxis1: usize = 2 + 8 + 8 + 4 + 4 + 4;
        let n_rows: usize = 6;
        let mut ext_hdr = [b' '; FITS_BLOCK_BYTES];
        let ext_cards = [
            "XTENSION= 'BINTABLE'           / binary table extension",
            "BITPIX  =                    8 / 8-bit bytes",
            "NAXIS   =                    2 / 2-dimensional binary table",
            "NAXIS1  =                   30 / width of table in bytes",
            "NAXIS2  =                    6 / number of rows in table",
            "PCOUNT  =                    0 / size of special data area",
            "GCOUNT  =                    1 / one data group",
            "TFIELDS =                    6 / number of fields in each row",
            "TTYPE1  = 'MASKBITS'           / bit mask",
            "TFORM1  = '12X     '           / 12 bits = 2 bytes",
            "TTYPE2  = 'COMPLEX '           / single complex",
            "TFORM2  = '1C      '           / 8 bytes",
            "TTYPE3  = 'VARRAY  '           / 32-bit descriptor",
            "TFORM3  = '1PE(10) '           / 8 bytes",
            "TTYPE4  = 'LOGLAM  '           / log10 wavelength",
            "TFORM4  = '1E      '           / 4 bytes",
            "TTYPE5  = 'FLUX    '           / flux",
            "TFORM5  = '1E      '           / 4 bytes",
            "TTYPE6  = 'IVAR    '           / inverse variance",
            "TFORM6  = '1E      '           / 4 bytes",
            "END",
        ];
        for (i, card) in ext_cards.iter().enumerate() {
            let b = card.as_bytes();
            ext_hdr[i * FITS_CARD_BYTES..i * FITS_CARD_BYTES + b.len()].copy_from_slice(b);
        }

        let mut payload = vec![0u8; FITS_BLOCK_BYTES];
        let waves_a = [3940.0_f64, 3941.0, 3942.0, 3943.0, 3944.0, 3945.0];
        let fluxes = [1.0_f32, 0.9, 0.5, 0.6, 0.95, 1.0];
        // Include masked pixels with IVAR = 0.0 and IVAR = -4.0 alongside valid IVAR = 100.0 (sigma = 0.1)
        let ivars = [100.0_f32, 0.0, 100.0, -4.0, 100.0, 100.0];
        for row in 0..n_rows {
            let base = row * naxis1;
            let loglam = waves_a[row].log10() as f32;
            payload[base + 18..base + 22].copy_from_slice(&loglam.to_be_bytes());
            payload[base + 22..base + 26].copy_from_slice(&fluxes[row].to_be_bytes());
            payload[base + 26..base + 30].copy_from_slice(&ivars[row].to_be_bytes());
        }

        let mut fits_bytes = Vec::with_capacity(FITS_BLOCK_BYTES * 3);
        fits_bytes.extend_from_slice(&primary);
        fits_bytes.extend_from_slice(&ext_hdr);
        fits_bytes.extend_from_slice(&payload);

        let parsed = parse_spectrum_bytes(&fits_bytes).expect("BINTABLE should parse cleanly");
        assert_eq!(parsed.format, "fits");
        assert_eq!(parsed.wavelength_a.len(), 6);
        assert!((parsed.wavelength_a[0] - 3940.0).abs() < 1e-2);
        let errs = parsed.flux_err.as_ref().expect("IVAR column should produce flux_err");
        assert!((errs[0] - 0.1).abs() < 1e-4, "IVAR=100 -> sigma=0.1, got {}", errs[0]);
        assert!(errs[1] >= 1e5, "IVAR=0 must map to masked/large error, got {}", errs[1]);
        assert!(errs[3] >= 1e5, "IVAR<0 must map to masked/large error, got {}", errs[3]);

        let native = build_native_spectrum(
            parsed,
            "obs_test".into(),
            "Test".into(),
            "Optical".into(),
            2796.352,
            0.412,
            650.0,
        );
        assert!(
            native.snr_median < 50.0,
            "Masked IVAR<=0 pixels must not inflate snr_median toward 500 (got {})",
            native.snr_median
        );
    }

    #[test]
    fn csv_ivar_converts_to_sigma_and_ew_is_unbiased_on_noisy_continuum() {
        // Symmetric zero-mean noise around continuum F = 1.0 with IVAR = 400 (sigma = 0.05) and a masked IVAR = 0 pixel
        let csv = "\
wavelength,flux,ivar
1214.0,1.05,400.0
1214.5,0.95,400.0
1215.0,1.08,0.0
1215.5,0.92,400.0
1216.0,1.04,400.0
1216.5,0.96,400.0
1217.0,1.00,400.0
";
        let parsed = parse_spectrum_bytes(csv.as_bytes()).expect("CSV with ivar should parse");
        let errs = parsed.flux_err.as_ref().expect("CSV ivar should produce flux_err");
        assert!((errs[0] - 0.05).abs() < 1e-6, "IVAR=400 -> sigma=0.05, got {}", errs[0]);
        assert!(errs[2] >= 1e5, "CSV IVAR=0 must map to masked/large error, got {}", errs[2]);

        let native = build_native_spectrum(
            parsed,
            "obs_csv_ivar".into(),
            "CSV IVAR".into(),
            "UV".into(),
            1215.6701,
            0.0,
            650.0,
        );
        assert!(
            native.snr_median > 10.0 && native.snr_median < 30.0,
            "Expected median S/N ~20 from IVAR=400, got {}",
            native.snr_median
        );
        assert!(
            native.ew_milli_a.abs() < 20.0,
            "Unbiased W_r on zero-mean noisy continuum should be ~0 mA, got {} mA",
            native.ew_milli_a
        );
    }

    #[test]
    fn curated_targets_use_allowlisted_direct_spectrum_urls_and_shared_client() {
        let targets = curated_obs_archive_targets();
        assert!(!targets.is_empty());
        for t in &targets {
            validate_obs_archive_url(&t.fetch_url).unwrap_or_else(|e| {
                panic!("Curated target '{}' URL must be allowlisted: {e}", t.id)
            });
            assert!(
                !t.fetch_url.contains("SqlSearch"),
                "Curated target '{}' must point at a 1D spectrum, not a SQL metadata query",
                t.id
            );
            assert!(
                !t.fetch_url.contains("/datalink/links"),
                "Curated target '{}' must point at a direct FITS spectrum, not a DataLink XML document",
                t.id
            );
        }
        let c1 = obs_archive_http_client().expect("shared HTTP client should initialize");
        let c2 = obs_archive_http_client().expect("shared HTTP client should be reused");
        assert!(std::ptr::eq(c1, c2), "obs_archive_http_client must reuse OnceLock instance");
    }

    #[test]
    fn fallible_once_cache_retries_after_transient_init_error() {
        static TEST_CACHE: FallibleOnceCache<u64> = FallibleOnceCache::new();
        let first = TEST_CACHE.get_or_try_init(|| Err::<u64, _>("transient tls error"));
        assert!(first.is_err(), "transient failure should propagate");

        let second = TEST_CACHE
            .get_or_try_init(|| Ok::<u64, &str>(42))
            .expect("retry after transient failure must succeed");
        assert_eq!(*second, 42);

        let third = TEST_CACHE
            .get_or_try_init(|| Err::<u64, _>("must not re-run after Ok"))
            .expect("cached Ok value must be reused");
        assert!(std::ptr::eq(second, third));
    }

    #[test]
    fn fits_multirow_vector_bintable_tunit_and_non_utf8_card_safe() {
        // Primary empty HDU with an injected non-UTF-8 card in the first 8 bytes (must not panic)
        let mut primary = [b' '; FITS_BLOCK_BYTES];
        for (i, card) in [
            "SIMPLE  =                    T / Primary FITS",
            "BITPIX  =                    8 / byte",
            "NAXIS   =                    0 / no primary image",
            "EXTEND  =                    T / extensions follow",
        ]
        .iter()
        .enumerate()
        {
            let b = card.as_bytes();
            primary[i * FITS_CARD_BYTES..i * FITS_CARD_BYTES + b.len()].copy_from_slice(b);
        }
        // Card 4: invalid UTF-8 bytes in keyword area [&chunk[..8]]
        let bad_off = 4 * FITS_CARD_BYTES;
        primary[bad_off..bad_off + 8].copy_from_slice(&[0xFF, 0xFE, b'X', 0x80, 0x81, b' ', b' ', b' ']);
        primary[bad_off + 8..bad_off + 12].copy_from_slice(b"= 42");
        let end_off = 5 * FITS_CARD_BYTES;
        primary[end_off..end_off + 3].copy_from_slice(b"END");

        // Multi-row vector BINTABLE (2 rows: FUVA + FUVB, 4 pixels each) with TUNIT1 = 'nm'
        let n_pix = 4usize;
        let naxis1 = n_pix * 4 * 3; // 4E WAVELENGTH + 4E FLUX + 4E ERROR = 48 bytes/row
        let n_rows = 2usize;
        let mut ext_hdr = [b' '; FITS_BLOCK_BYTES];
        let ext_cards = [
            "XTENSION= 'BINTABLE'           / HST/COS x1d style",
            "BITPIX  =                    8 / binary data",
            "NAXIS   =                    2 / 2D table",
            &format!("NAXIS1  =                   {naxis1}"),
            &format!("NAXIS2  =                    {n_rows}"),
            "PCOUNT  =                    0",
            "GCOUNT  =                    1",
            "TFIELDS =                    3",
            "TTYPE1  = 'WAVELENGTH'",
            "TFORM1  = '4E      '",
            "TUNIT1  = 'nm      '",
            "TTYPE2  = 'FLUX    '",
            "TFORM2  = '4E      '",
            "TTYPE3  = 'ERROR   '",
            "TFORM3  = '4E      '",
            "END",
        ];
        for (i, card) in ext_cards.iter().enumerate() {
            let b = card.as_bytes();
            ext_hdr[i * FITS_CARD_BYTES..i * FITS_CARD_BYTES + b.len()].copy_from_slice(b);
        }

        // Row 0 (FUVA, in nm): 130.0..130.3 nm -> 1300..1303 A
        // Row 1 (FUVB, in nm): 115.0..115.3 nm -> 1150..1153 A
        let mut payload = vec![0u8; FITS_BLOCK_BYTES];
        let rows_data: [([f32; 4], [f32; 4], [f32; 4]); 2] = [
            ([130.0, 130.1, 130.2, 130.3], [1.0, 0.9, 0.8, 1.1], [0.05, 0.05, 0.05, 0.05]),
            ([115.0, 115.1, 115.2, 115.3], [1.2, 1.1, 0.7, 1.0], [0.04, 0.04, 0.04, 0.04]),
        ];
        for (r, (waves, fluxes, errs)) in rows_data.iter().enumerate() {
            let base = r * naxis1;
            for i in 0..n_pix {
                payload[base + i * 4..base + (i + 1) * 4].copy_from_slice(&waves[i].to_be_bytes());
                payload[base + 16 + i * 4..base + 16 + (i + 1) * 4]
                    .copy_from_slice(&fluxes[i].to_be_bytes());
                payload[base + 32 + i * 4..base + 32 + (i + 1) * 4]
                    .copy_from_slice(&errs[i].to_be_bytes());
            }
        }

        let mut fits_bytes = Vec::with_capacity(FITS_BLOCK_BYTES * 3);
        fits_bytes.extend_from_slice(&primary);
        fits_bytes.extend_from_slice(&ext_hdr);
        fits_bytes.extend_from_slice(&payload);

        let parsed = parse_spectrum_bytes(&fits_bytes).expect("Multi-row vector BINTABLE should parse");
        assert_eq!(parsed.wavelength_a.len(), 8);
        assert!((parsed.wavelength_a[0] - 1300.0).abs() < 1e-3);
        assert!((parsed.wavelength_a[4] - 1150.0).abs() < 1e-3);
        assert_eq!(parsed.flux_err.as_ref().map(Vec::len), Some(8));
    }

    #[test]
    fn fits_1d_image_converts_cunit1_to_angstroms() {
        for (cunit, crval, cdelt, expected0, expected1) in [
            ("m", 1.215e-7_f64, 1.0e-10_f64, 1215.0_f64, 1216.0_f64),
            ("um", 0.1215_f64, 0.0001_f64, 1215.0_f64, 1216.0_f64),
            ("micron", 0.1215_f64, 0.0001_f64, 1215.0_f64, 1216.0_f64),
            ("nm", 121.5_f64, 0.1_f64, 1215.0_f64, 1216.0_f64),
        ] {
            let mut header = [b' '; FITS_BLOCK_BYTES];
            let cards = [
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    1",
                "NAXIS1  =                    4",
                &format!("CRVAL1  = {crval:.12e}"),
                &format!("CDELT1  = {cdelt:.12e}"),
                "CRPIX1  =                  1.0",
                &format!("CUNIT1  = '{cunit}'"),
                "END",
            ];
            for (i, card) in cards.iter().enumerate() {
                let b = card.as_bytes();
                header[i * FITS_CARD_BYTES..i * FITS_CARD_BYTES + b.len()].copy_from_slice(b);
            }
            let mut payload = vec![0u8; FITS_BLOCK_BYTES];
            for (i, val) in [1.0f32, 0.9, 0.8, 1.0].iter().enumerate() {
                payload[i * 4..(i + 1) * 4].copy_from_slice(&val.to_be_bytes());
            }
            let mut fits_bytes = Vec::with_capacity(FITS_BLOCK_BYTES * 2);
            fits_bytes.extend_from_slice(&header);
            fits_bytes.extend_from_slice(&payload);

            let parsed = parse_spectrum_bytes(&fits_bytes).expect("1D FITS with CUNIT1 should parse");
            assert!(
                (parsed.wavelength_a[0] - expected0).abs() < 1e-4,
                "CUNIT1={cunit}: got {}, expected {expected0}",
                parsed.wavelength_a[0]
            );
            assert!(
                (parsed.wavelength_a[1] - expected1).abs() < 1e-4,
                "CUNIT1={cunit}: got {}, expected {expected1}",
                parsed.wavelength_a[1]
            );
        }
    }

    #[test]
    fn fits_bintable_rejects_overflowing_tform_offsets_without_panic() {
        let mut primary = [b' '; FITS_BLOCK_BYTES];
        for (i, card) in [
            "SIMPLE  =                    T",
            "BITPIX  =                    8",
            "NAXIS   =                    0",
            "EXTEND  =                    T",
            "END",
        ]
        .iter()
        .enumerate()
        {
            let b = card.as_bytes();
            primary[i * FITS_CARD_BYTES..i * FITS_CARD_BYTES + b.len()].copy_from_slice(b);
        }

        // Test both scalar-per-row (1E) and vector-per-row (4E) after a huge TFORM1
        for (tform_wf, naxis1) in [("1E", 16usize), ("4E", 64usize)] {
            let mut ext_hdr = [b' '; FITS_BLOCK_BYTES];
            let cards = [
                "XTENSION= 'BINTABLE'",
                "BITPIX  =                    8",
                "NAXIS   =                    2",
                &format!("NAXIS1  = {naxis1:>20}"),
                "NAXIS2  =                    4",
                "PCOUNT  =                    0",
                "GCOUNT  =                    1",
                "TFIELDS =                    3",
                "TTYPE1  = 'PAD     '",
                "TFORM1  = '18446744073709551613B'",
                "TTYPE2  = 'WAVELENGTH'",
                &format!("TFORM2  = '{tform_wf}'"),
                "TTYPE3  = 'FLUX    '",
                &format!("TFORM3  = '{tform_wf}'"),
                "END",
            ];
            for (i, card) in cards.iter().enumerate() {
                let b = card.as_bytes();
                ext_hdr[i * FITS_CARD_BYTES..i * FITS_CARD_BYTES + b.len()].copy_from_slice(b);
            }
            let payload = vec![0u8; FITS_BLOCK_BYTES];
            let mut fits_bytes = Vec::with_capacity(FITS_BLOCK_BYTES * 3);
            fits_bytes.extend_from_slice(&primary);
            fits_bytes.extend_from_slice(&ext_hdr);
            fits_bytes.extend_from_slice(&payload);

            assert!(
                parse_spectrum_bytes(&fits_bytes).is_err(),
                "overflowing TFORM1 layout ({tform_wf}) should be rejected cleanly"
            );
        }

        // Also ensure saturating padded_bytes (offset == usize::MAX) does not overflow
        // `offset + FITS_BLOCK_BYTES` on the next HDU loop iteration.
        let mut huge_hdr = [b' '; FITS_BLOCK_BYTES];
        for (i, card) in [
            "SIMPLE  =                    T",
            "BITPIX  =                   64",
            "NAXIS   =                    2",
            "NAXIS1  =  4611686018427387904",
            "NAXIS2  =                    8",
            "END",
        ]
        .iter()
        .enumerate()
        {
            let b = card.as_bytes();
            huge_hdr[i * FITS_CARD_BYTES..i * FITS_CARD_BYTES + b.len()].copy_from_slice(b);
        }
        assert!(
            parse_spectrum_bytes(&huge_hdr).is_err(),
            "saturating HDU payload size should terminate cleanly without offset overflow"
        );
    }

    #[tokio::test]
    async fn obs_archive_allows_canonical_redirect_hosts_and_rejects_mixed_target_and_url() {
        assert!(validate_obs_archive_url("https://data.sdss.org/sas/dr17/eboss/spectro/redux/v5_13_2/spectra/lite/spec.fits").is_ok());
        assert!(validate_obs_archive_url("https://archive.stsci.edu/pub/hlsp/cos-halos/spec.fits").is_ok());

        let tmp = std::env::temp_dir().join(format!(
            "cgs-w72g-obs-archive-mixed-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = crate::build_router(state);

        let mixed_req = serde_json::json!({
            "target_id": "cos_halos_j0910_p1014",
            "url": "https://data.sdss.org/sas/dr17/spec.fits",
            "prefer_offline": true
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/obs-archive/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(mixed_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: serde_json::Value = serde_json::from_slice(
            &http_body_util::BodyExt::collect(resp.into_body())
                .await
                .unwrap()
                .to_bytes(),
        )
        .unwrap();
        assert!(
            body["error"]
                .as_str()
                .unwrap_or("")
                .contains("not both"),
            "expected mixed target_id+url rejection, got: {body}"
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn parse_fits_spectrum_bytes_rejects_excessive_naxis_without_hanging() {
        // Craft a valid 2880-byte FITS primary header declaring NAXIS = 9999999999.
        let mut header = vec![b' '; FITS_BLOCK_BYTES];
        let cards = [
            "SIMPLE  =                    T",
            "BITPIX  =                  -32",
            "NAXIS   =           9999999999",
            "END",
        ];
        for (idx, card) in cards.iter().enumerate() {
            let start = idx * 80;
            header[start..start + card.len()].copy_from_slice(card.as_bytes());
        }
        let err = parse_spectrum_bytes(&header)
            .expect_err("NAXIS > 999 must be rejected immediately");
        assert!(
            err.contains("NAXIS") && err.contains("999"),
            "unexpected error message: {err}"
        );
    }

    #[tokio::test]
    async fn obs_archive_catalog_supports_rfc9110_etag_and_304() {
        use axum::http::header;

        let (state, dir) = test_state();
        let app = test_router(state);

        // 1. Initial GET -> 200 OK with deterministic quoted strong ETag and non-empty JSON body
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/obs-archive/catalog")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(
            r1.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r1.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let etag = r1
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("GET /api/obs-archive/catalog must emit ETag")
            .to_string();
        assert!(etag.starts_with('"') && etag.ends_with('"') && etag.len() == 34);
        let b1 = r1.into_body().collect().await.unwrap().to_bytes();
        let v1: serde_json::Value = serde_json::from_slice(&b1).unwrap();
        assert!(v1["targets"].as_array().is_some_and(|a| a.len() >= 8));

        // 2. Conditional GET with matching If-None-Match (exact, weak list, *) -> 304 Not Modified
        for inm in [etag.clone(), format!("\"other\", W/{etag}"), "*".to_string()] {
            let r_304 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/obs-archive/catalog")
                        .header(header::IF_NONE_MATCH, inm)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r_304.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(
                r_304
                    .headers()
                    .get(header::ETAG)
                    .and_then(|v| v.to_str().ok()),
                Some(etag.as_str())
            );
            assert_eq!(
                r_304
                    .headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some("private, no-cache")
            );
            assert_eq!(
                r_304
                    .headers()
                    .get("x-cgs-cache")
                    .and_then(|v| v.to_str().ok()),
                Some("HIT")
            );
            assert!(r_304
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .is_empty());
        }

        // 3. Conditional GET with non-matching If-None-Match -> 200 OK with full JSON body
        let r_miss = app
            .oneshot(
                Request::builder()
                    .uri("/api/obs-archive/catalog")
                    .header(header::IF_NONE_MATCH, "\"stale\"")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_miss.status(), StatusCode::OK);
        assert_eq!(
            r_miss.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
            Some(etag.as_str())
        );
        assert_eq!(
            r_miss.into_body().collect().await.unwrap().to_bytes(),
            b1
        );

        let _ = std::fs::remove_dir_all(dir);
    }
}
