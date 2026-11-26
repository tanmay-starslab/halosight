//! Direct IllustrisTNG Web API Connector & Atomic Write-Through SSD Cache.
//!
//! Proxies search queries, `cutout.hdf5` streaming downloads, and SubLink
//! `mpb.hdf5` merger-tree fetches for IllustrisTNG simulations (`TNG50-1..4`,
//! `TNG100-1..3`, `TNG300-1..3`, `TNG-Cluster`, and `-Dark` variants).
//!
//! Security & Privacy Invariants (C5):
//! - Strict allowlist of simulation names, snapshot indices (`0..=99`),
//!   subhalo IDs (`<= 100_000_000`), sort keys, and field presets.
//! - Rejects `..`, path separators, query injection, and control characters.
//! - Redirects are followed manually (up to 5 hops) ONLY to allowlisted TNG
//!   hosts (`tng-project.org`, `*.tng-project.org`) or the configured mock
//!   origin (`CGS_TNG_API_BASE` in tests). `api-key` is NEVER forwarded to any
//!   non-allowlisted host.
//! - `TNG_API_KEY` / `X-TNG-API-Key` is NEVER logged, persisted to disk,
//!   printed in `Debug`, or echoed in HTTP responses or error strings.

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime};
use tokio::io::AsyncWriteExt;

use crate::AppState;

pub const DEFAULT_TNG_API_BASE: &str = "https://www.tng-project.org/api";
pub const TNG_LITTLE_H: f64 = 0.6774;
pub const MAX_SNAPSHOT_INDEX: u32 = 99;
pub const MAX_SUBHALO_ID: u64 = 100_000_000;
const MAX_REDIRECT_HOPS: usize = 5;
const MAX_CUTOUT_BYTES: u64 = 4 * 1024 * 1024 * 1024; // 4 GiB safety cap
const MAX_TREE_BYTES: u64 = 512 * 1024 * 1024; // 512 MiB safety cap
const TNG_API_KEY_HEADER: &str = "x-tng-api-key";

static TNG_TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Standard IllustrisTNG physical cutout query string (Gas + Stars + BHs).
pub const CUTOUT_QUERY_STANDARD: &str = "gas=Coordinates,Masses,Density,InternalEnergy,ElectronAbundance,GFM_Metallicity,Velocities,MagneticField,NeutralHydrogenAbundance,StarFormationRate&stars=Coordinates,Masses,Velocities,GFM_StellarPhotometrics,GFM_StellarFormationTime&bhs=Coordinates,Masses,BH_Mass,BH_Mdot";

/// Gas-only cutout query string for lightweight CGM/ICM volumetric streaming.
pub const CUTOUT_QUERY_GAS_ONLY: &str = "gas=Coordinates,Masses,Density,InternalEnergy,ElectronAbundance,GFM_Metallicity,Velocities,MagneticField,NeutralHydrogenAbundance,StarFormationRate";

/// Full cutout query string (all gas/star/BH fields + DM kinematics).
pub const CUTOUT_QUERY_FULL: &str = "gas=all&stars=all&bhs=all&dm=Coordinates,Velocities";

/// Planck 2015 cosmology parameters shared by all IllustrisTNG runs.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct TngCosmology {
    pub name: &'static str,
    pub h: f64,
    pub omega_m: f64,
    pub omega_lambda: f64,
    pub omega_b: f64,
}

pub const TNG_COSMOLOGY: TngCosmology = TngCosmology {
    name: "Planck 2015",
    h: TNG_LITTLE_H,
    omega_m: 0.3089,
    omega_lambda: 0.6911,
    omega_b: 0.0486,
};

#[derive(Debug, Clone, Copy, Serialize)]
pub struct TngRedshiftPreset {
    pub snap: u32,
    pub redshift: f64,
    pub label: &'static str,
}

pub const TNG_REDSHIFT_PRESETS: &[TngRedshiftPreset] = &[
    TngRedshiftPreset {
        snap: 99,
        redshift: 0.0,
        label: "Snap 99 (z=0.0)",
    },
    TngRedshiftPreset {
        snap: 91,
        redshift: 0.1,
        label: "Snap 91 (z=0.1)",
    },
    TngRedshiftPreset {
        snap: 67,
        redshift: 0.5,
        label: "Snap 67 (z=0.5)",
    },
    TngRedshiftPreset {
        snap: 50,
        redshift: 1.0,
        label: "Snap 50 (z=1.0)",
    },
    TngRedshiftPreset {
        snap: 33,
        redshift: 2.0,
        label: "Snap 33 (z=2.0)",
    },
    TngRedshiftPreset {
        snap: 25,
        redshift: 3.0,
        label: "Snap 25 (z=3.0)",
    },
];

#[derive(Debug, Clone, Copy, Serialize)]
pub struct TngSimulationInfo {
    pub name: &'static str,
    pub box_size_mpc_h: f64,
    pub box_size_mpc: f64,
    pub m_baryon_msun: Option<f64>,
    pub m_dm_msun: f64,
    pub is_dark: bool,
    pub scale: &'static str,
    pub description: &'static str,
}

pub const SUPPORTED_TNG_SIMULATIONS: &[TngSimulationInfo] = &[
    TngSimulationInfo {
        name: "TNG50-1",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: Some(8.5e4),
        m_dm_msun: 4.5e5,
        is_dark: false,
        scale: "CGM",
        description: "Highest-resolution TNG cosmological box (51.7 Mpc, m_b = 8.5e4 Msun)",
    },
    TngSimulationInfo {
        name: "TNG50-2",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: Some(6.8e5),
        m_dm_msun: 3.6e6,
        is_dark: false,
        scale: "CGM",
        description: "Intermediate-resolution TNG50 box (51.7 Mpc, m_b = 6.8e5 Msun)",
    },
    TngSimulationInfo {
        name: "TNG50-3",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: Some(5.4e6),
        m_dm_msun: 2.9e7,
        is_dark: false,
        scale: "CGM",
        description: "Lower-resolution TNG50 box (51.7 Mpc, m_b = 5.4e6 Msun)",
    },
    TngSimulationInfo {
        name: "TNG50-4",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: Some(4.3e7),
        m_dm_msun: 2.3e8,
        is_dark: false,
        scale: "CGM",
        description: "Fastest TNG50 box (51.7 Mpc, m_b = 4.3e7 Msun)",
    },
    TngSimulationInfo {
        name: "TNG100-1",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: Some(1.4e6),
        m_dm_msun: 7.5e6,
        is_dark: false,
        scale: "CGM",
        description: "Flagship 110.7 Mpc galaxy population box (m_b = 1.4e6 Msun)",
    },
    TngSimulationInfo {
        name: "TNG100-2",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: Some(1.1e7),
        m_dm_msun: 6.0e7,
        is_dark: false,
        scale: "CGM",
        description: "Medium-resolution TNG100 box (110.7 Mpc, m_b = 1.1e7 Msun)",
    },
    TngSimulationInfo {
        name: "TNG100-3",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: Some(8.9e7),
        m_dm_msun: 4.8e8,
        is_dark: false,
        scale: "CGM",
        description: "Low-resolution TNG100 box (110.7 Mpc, m_b = 8.9e7 Msun)",
    },
    TngSimulationInfo {
        name: "TNG300-1",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: Some(1.1e7),
        m_dm_msun: 5.9e7,
        is_dark: false,
        scale: "ICM",
        description: "Large-volume 302.6 Mpc box for galaxy groups, clusters, and cosmic web",
    },
    TngSimulationInfo {
        name: "TNG300-2",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: Some(8.8e7),
        m_dm_msun: 4.7e8,
        is_dark: false,
        scale: "ICM",
        description: "Medium-resolution TNG300 box (302.6 Mpc, m_b = 8.8e7 Msun)",
    },
    TngSimulationInfo {
        name: "TNG300-3",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: Some(7.0e8),
        m_dm_msun: 3.8e9,
        is_dark: false,
        scale: "ICM",
        description: "Low-resolution TNG300 box (302.6 Mpc, m_b = 7.0e8 Msun)",
    },
    TngSimulationInfo {
        name: "TNG-Cluster",
        box_size_mpc_h: 680.0,
        box_size_mpc: 1003.8,
        m_baryon_msun: Some(1.2e7),
        m_dm_msun: 6.1e7,
        is_dark: false,
        scale: "ICM",
        description: "352 massive galaxy cluster zoom-ins (10^14.3 to 10^15.4 Msun)",
    },
    TngSimulationInfo {
        name: "TNG50-1-Dark",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: None,
        m_dm_msun: 5.4e5,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG50-1",
    },
    TngSimulationInfo {
        name: "TNG50-2-Dark",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: None,
        m_dm_msun: 4.3e6,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG50-2",
    },
    TngSimulationInfo {
        name: "TNG50-3-Dark",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: None,
        m_dm_msun: 3.4e7,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG50-3",
    },
    TngSimulationInfo {
        name: "TNG50-4-Dark",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: None,
        m_dm_msun: 2.7e8,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG50-4",
    },
    TngSimulationInfo {
        name: "TNG100-1-Dark",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: None,
        m_dm_msun: 8.9e6,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG100-1",
    },
    TngSimulationInfo {
        name: "TNG100-2-Dark",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: None,
        m_dm_msun: 7.1e7,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG100-2",
    },
    TngSimulationInfo {
        name: "TNG100-3-Dark",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: None,
        m_dm_msun: 5.7e8,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG100-3",
    },
    TngSimulationInfo {
        name: "TNG300-1-Dark",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: None,
        m_dm_msun: 7.0e7,
        is_dark: true,
        scale: "ICM",
        description: "Dark-matter-only counterpart of TNG300-1",
    },
    TngSimulationInfo {
        name: "TNG300-2-Dark",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: None,
        m_dm_msun: 5.6e8,
        is_dark: true,
        scale: "ICM",
        description: "Dark-matter-only counterpart of TNG300-2",
    },
    TngSimulationInfo {
        name: "TNG300-3-Dark",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: None,
        m_dm_msun: 4.5e9,
        is_dark: true,
        scale: "ICM",
        description: "Dark-matter-only counterpart of TNG300-3",
    },
    TngSimulationInfo {
        name: "TNG-Cluster-Dark",
        box_size_mpc_h: 680.0,
        box_size_mpc: 1003.8,
        m_baryon_msun: None,
        m_dm_msun: 7.3e7,
        is_dark: true,
        scale: "ICM",
        description: "Dark-matter-only counterpart of TNG-Cluster",
    },
];

/// Configuration for the IllustrisTNG Web API proxy.
/// Custom `Debug` implementation strictly redacts `server_api_key`.
#[derive(Clone)]
pub struct TngApiConfig {
    pub api_base: String,
    pub server_api_key: Option<String>,
    pub request_timeout: Duration,
    pub download_timeout: Duration,
}

impl std::fmt::Debug for TngApiConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TngApiConfig")
            .field("api_base", &self.api_base)
            .field(
                "server_api_key",
                &self.server_api_key.as_ref().map(|_| "<redacted>"),
            )
            .field("request_timeout", &self.request_timeout)
            .field("download_timeout", &self.download_timeout)
            .finish()
    }
}

impl Default for TngApiConfig {
    fn default() -> Self {
        Self {
            api_base: DEFAULT_TNG_API_BASE.to_string(),
            server_api_key: None,
            request_timeout: Duration::from_secs(30),
            download_timeout: Duration::from_secs(600),
        }
    }
}

impl TngApiConfig {
    pub fn from_env() -> Self {
        let api_base = std::env::var("CGS_TNG_API_BASE")
            .ok()
            .and_then(|raw| validate_base_url(&raw).ok())
            .unwrap_or_else(|| DEFAULT_TNG_API_BASE.to_string());

        let server_api_key = std::env::var("TNG_API_KEY")
            .ok()
            .and_then(|raw| sanitize_api_key(&raw));

        Self {
            api_base,
            server_api_key,
            ..Self::default()
        }
    }

    pub fn has_server_key(&self) -> bool {
        self.server_api_key
            .as_deref()
            .is_some_and(|k| !k.is_empty())
    }
}

/// Validate a configured TNG API base URL. Permits official `tng-project.org`
/// HTTPS endpoints and loopback HTTP endpoints (for unit/integration mock servers).
pub fn validate_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("TNG API base URL must not be empty".to_string());
    }
    if trimmed
        .bytes()
        .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return Err("TNG API base URL contains invalid characters".to_string());
    }
    if trimmed.contains("..") || trimmed.contains('?') || trimmed.contains('#') {
        return Err("TNG API base URL must not contain traversal, query, or fragment".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "TNG API base URL is not a valid URL".to_string())?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "TNG API base URL missing host".to_string())?
        .to_ascii_lowercase();
    let is_tng_https = parsed.scheme() == "https" && is_tng_official_host(&host);
    let is_loopback = (parsed.scheme() == "http" || parsed.scheme() == "https")
        && matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1" | "[::1]");
    if !is_tng_https && !is_loopback {
        return Err(
            "CGS_TNG_API_BASE must point to *.tng-project.org (https) or loopback".to_string(),
        );
    }
    Ok(trimmed.to_string())
}

fn is_tng_official_host(host_lower: &str) -> bool {
    host_lower == "tng-project.org" || host_lower.ends_with(".tng-project.org")
}

/// Validate that a redirect target URL stays strictly within official
/// `*.tng-project.org` hosts or the configured `api_base` origin.
fn validate_redirect_target(
    current_url: &reqwest::Url,
    location: &str,
    allowed_base: &reqwest::Url,
) -> Result<reqwest::Url, String> {
    let loc_trimmed = location.trim();
    if loc_trimmed.is_empty() || loc_trimmed.bytes().any(|b| b.is_ascii_control()) {
        return Err("Upstream returned an invalid redirect Location header".to_string());
    }
    let next = current_url
        .join(loc_trimmed)
        .map_err(|_| "Upstream returned an unparseable redirect URL".to_string())?;
    let host = next
        .host_str()
        .ok_or_else(|| "Redirect target missing host".to_string())?
        .to_ascii_lowercase();

    let same_base_origin = next.scheme() == allowed_base.scheme()
        && allowed_base
            .host_str()
            .is_some_and(|h| h.eq_ignore_ascii_case(&host))
        && next.port_or_known_default() == allowed_base.port_or_known_default();

    let official_tng_https = next.scheme() == "https" && is_tng_official_host(&host);

    if !same_base_origin && !official_tng_https {
        return Err("Refused redirect to non-allowlisted upstream host".to_string());
    }
    Ok(next)
}

fn sanitize_api_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 256
        || trimmed
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn resolve_api_key(headers: &HeaderMap, cfg: &TngApiConfig) -> Option<String> {
    if let Some(val) = headers
        .get(TNG_API_KEY_HEADER)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(clean) = sanitize_api_key(val) {
            return Some(clean);
        }
    }
    cfg.server_api_key.clone()
}

/// Scrub any accidental secret occurrence from an error string (defense-in-depth).
pub fn redact_secret(text: &str, secret: Option<&str>) -> String {
    match secret {
        Some(key) if !key.is_empty() => text.replace(key, "<redacted>"),
        _ => text.to_string(),
    }
}

/// Strictly validate a simulation name against the IllustrisTNG allowlist.
pub fn validate_sim(sim: &str) -> Result<&'static TngSimulationInfo, String> {
    let trimmed = sim.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('?')
        || trimmed.contains('&')
        || trimmed.contains('#')
        || trimmed.bytes().any(|b| b.is_ascii_control())
    {
        return Err("Invalid IllustrisTNG simulation name".to_string());
    }
    SUPPORTED_TNG_SIMULATIONS
        .iter()
        .find(|info| info.name == trimmed)
        .ok_or_else(|| {
            format!(
                "Unsupported simulation '{}'. Allowed runs: TNG50-1..4, TNG100-1..3, TNG300-1..3, TNG-Cluster (and -Dark variants).",
                trimmed.chars().take(32).collect::<String>()
            )
        })
}

/// Strictly validate snapshot number (`0..=99`).
pub fn validate_snap(snap: u32) -> Result<u32, String> {
    if snap > MAX_SNAPSHOT_INDEX {
        return Err(format!(
            "Invalid snapshot {snap}: IllustrisTNG snapshots must be in 0..={MAX_SNAPSHOT_INDEX}"
        ));
    }
    Ok(snap)
}

/// Strictly validate subhalo ID (`0..=100_000_000`).
pub fn validate_subhalo_id(id: u64) -> Result<u64, String> {
    if id > MAX_SUBHALO_ID {
        return Err(format!(
            "Invalid subhalo_id {id}: must be <= {MAX_SUBHALO_ID}"
        ));
    }
    Ok(id)
}

/// Strictly validate `order_by` sort key against an explicit TNG allowlist.
pub fn validate_order_by(raw: Option<&str>) -> Result<&'static str, String> {
    let key = raw.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("-mass_stars");
    match key {
        "-mass_stars" => Ok("-mass_stars"),
        "mass_stars" => Ok("mass_stars"),
        "-sfr" => Ok("-sfr"),
        "sfr" => Ok("sfr"),
        "-mass_gas" => Ok("-mass_gas"),
        "mass_gas" => Ok("mass_gas"),
        "-mass_bhs" => Ok("-mass_bhs"),
        "mass_bhs" => Ok("mass_bhs"),
        "-mass" => Ok("-mass"),
        "mass" => Ok("mass"),
        "-id" => Ok("-id"),
        "id" => Ok("id"),
        _ => Err("Invalid order_by sort field".to_string()),
    }
}

/// Validate cutout `fields_preset` and map it to the safe TNG query string.
pub fn resolve_cutout_query(preset: Option<&str>) -> Result<(&'static str, &'static str), String> {
    let clean = preset
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("standard");
    match clean {
        "standard" => Ok(("standard", CUTOUT_QUERY_STANDARD)),
        "gas_only" => Ok(("gas_only", CUTOUT_QUERY_GAS_ONLY)),
        "full" => Ok(("full", CUTOUT_QUERY_FULL)),
        _ => Err("Invalid fields_preset: expected 'standard', 'full', or 'gas_only'".to_string()),
    }
}

/// Convert `log10(M / Msun)` to IllustrisTNG API mass units (`1e10 Msun / h`, `h = 0.6774`).
#[inline]
pub fn log_msun_to_tng_mass(log_m_msun: f64) -> f64 {
    10f64.powf(log_m_msun - 10.0) * TNG_LITTLE_H
}

/// Convert IllustrisTNG API mass units (`1e10 Msun / h`) to `log10(M / Msun)`.
#[inline]
pub fn tng_mass_to_log_msun(mass_tng: f64) -> Option<f64> {
    if !mass_tng.is_finite() || mass_tng <= 0.0 {
        return None;
    }
    Some(10.0 + (mass_tng / TNG_LITTLE_H).log10())
}

/// Convert IllustrisTNG API mass units (`1e10 Msun / h`) to physical solar masses (`Msun`).
#[inline]
pub fn tng_mass_to_msun(mass_tng: f64) -> Option<f64> {
    if !mass_tng.is_finite() || mass_tng < 0.0 {
        return None;
    }
    Some(mass_tng * 1e10 / TNG_LITTLE_H)
}

/// Compute the deterministic SSD cache directory for a validated `(sim, snap, subhalo_id)`.
pub fn subhalo_cache_dir(cache_root: &Path, sim: &str, snap: u32, subhalo_id: u64) -> PathBuf {
    cache_root
        .join("tng")
        .join(sim)
        .join(format!("snap_{snap}"))
        .join(format!("sub_{subhalo_id}"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSubhaloMeta {
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub log_mstar: Option<f64>,
    #[serde(default)]
    pub log_mtot: Option<f64>,
    #[serde(default)]
    pub log_mgas: Option<f64>,
    #[serde(default)]
    pub log_mbh: Option<f64>,
    #[serde(default)]
    pub sfr: Option<f64>,
    #[serde(default)]
    pub primary_flag: Option<bool>,
    #[serde(default)]
    pub halfmassrad_stars_ckpc_h: Option<f64>,
    #[serde(default)]
    pub len_gas: Option<u64>,
    #[serde(default)]
    pub len_stars: Option<u64>,
    #[serde(default)]
    pub len_dm: Option<u64>,
    #[serde(default)]
    pub pos_ckpc_h: Option<[f64; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedTngCutout {
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    pub path: String,
    pub size_bytes: u64,
    pub has_mpb: bool,
    pub mpb_path: Option<String>,
    pub meta: Option<TngSubhaloMeta>,
}

#[derive(Debug, Serialize)]
pub struct TngSimulationsResponse {
    pub simulations: &'static [TngSimulationInfo],
    pub redshift_presets: &'static [TngRedshiftPreset],
    pub cosmology: TngCosmology,
    pub has_server_key: bool,
    pub cached_cutouts: Vec<CachedTngCutout>,
}

#[derive(Debug, Deserialize)]
pub struct TngSearchRequest {
    pub sim: String,
    pub snap: u32,
    #[serde(default)]
    pub log_mstar_min: Option<f64>,
    #[serde(default)]
    pub log_mstar_max: Option<f64>,
    #[serde(default)]
    pub sfr_min: Option<f64>,
    #[serde(default)]
    pub sfr_max: Option<f64>,
    #[serde(default)]
    pub log_mbh_min: Option<f64>,
    #[serde(default)]
    pub primary_only: Option<bool>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub order_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSearchRow {
    pub id: u64,
    pub sim: String,
    pub snap: u32,
    pub log_mstar: Option<f64>,
    pub mass_log_msun: Option<f64>,
    pub sfr: Option<f64>,
    pub log_mbh: Option<f64>,
    pub mass_gas: Option<f64>,
    pub log_mgas: Option<f64>,
    pub primary_flag: Option<bool>,
    pub cached: bool,
}

#[derive(Debug, Serialize)]
pub struct TngSearchResponse {
    pub sim: String,
    pub snap: u32,
    pub count: u64,
    pub results: Vec<TngSearchRow>,
    pub elapsed_ms: f64,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
pub struct TngFetchCutoutRequest {
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    #[serde(default)]
    pub fields_preset: Option<String>,
    #[serde(default)]
    pub force_refresh: bool,
    #[serde(default = "default_true")]
    pub auto_open: bool,
    #[serde(default)]
    pub max_cells: Option<usize>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TngFetchCutoutResponse {
    pub status: String,
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    pub fields_preset: String,
    pub cutout_path: String,
    pub meta: TngSubhaloMeta,
    pub cached: bool,
    pub bytes: u64,
    pub elapsed_ms: f64,
    pub auto_open: bool,
    pub max_cells: Option<usize>,
    pub has_mpb: bool,
}

#[derive(Debug, Deserialize)]
pub struct TngFetchTreeRequest {
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    #[serde(default)]
    pub force_refresh: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TngFetchTreeResponse {
    pub status: String,
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    pub mpb_path: String,
    pub cached: bool,
    pub bytes: u64,
    pub elapsed_ms: f64,
}

fn build_no_redirect_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("cosmic-gas-studio/{}", cgs_core::ENGINE_VERSION))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|_| "Failed to initialize TNG HTTP client".to_string())
}

enum UpstreamFailure {
    Unauthorized,
    NotFound,
    Network(String),
    UpstreamStatus(StatusCode, String),
}

impl UpstreamFailure {
    fn into_response(self) -> Response {
        match self {
            UpstreamFailure::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({
                    "error": "Invalid or missing TNG API key. Enter a session key from tng-project.org or configure TNG_API_KEY on the server."
                })),
            )
                .into_response(),
            UpstreamFailure::NotFound => (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({
                    "error": "Subhalo or snapshot not found"
                })),
            )
                .into_response(),
            UpstreamFailure::Network(msg) => (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response(),
            UpstreamFailure::UpstreamStatus(code, msg) => (
                code,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response(),
        }
    }
}

/// Issue a GET request against the IllustrisTNG API, manually following up to
/// `MAX_REDIRECT_HOPS` redirects strictly within allowlisted TNG hosts (or the
/// configured mock origin) while keeping the `api-key` header intact.
async fn tng_get_following_redirects(
    client: &reqwest::Client,
    initial_url: &str,
    base_url: &str,
    api_key: Option<&str>,
) -> Result<reqwest::Response, UpstreamFailure> {
    let allowed_base = reqwest::Url::parse(base_url)
        .map_err(|_| UpstreamFailure::Network("Invalid configured TNG API base URL".to_string()))?;
    let mut current = reqwest::Url::parse(initial_url)
        .map_err(|_| UpstreamFailure::Network("Failed to construct TNG API URL".to_string()))?;

    for _hop in 0..=MAX_REDIRECT_HOPS {
        let mut req = client.get(current.clone());
        if let Some(key) = api_key {
            req = req.header("api-key", key);
        }
        let resp = req.send().await.map_err(|e| {
            let clean = redact_secret(&e.to_string(), api_key);
            UpstreamFailure::Network(format!("IllustrisTNG Web API unreachable: {clean}"))
        })?;

        let status = resp.status();
        if status.is_redirection() {
            let Some(loc_hdr) = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            else {
                return Err(UpstreamFailure::UpstreamStatus(
                    StatusCode::BAD_GATEWAY,
                    "Upstream redirect missing Location header".to_string(),
                ));
            };
            current = validate_redirect_target(&current, loc_hdr, &allowed_base).map_err(|msg| {
                UpstreamFailure::UpstreamStatus(StatusCode::BAD_GATEWAY, msg)
            })?;
            continue;
        }

        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(UpstreamFailure::Unauthorized);
        }
        if status == reqwest::StatusCode::NOT_FOUND {
            return Err(UpstreamFailure::NotFound);
        }
        if !status.is_success() {
            let code = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            return Err(UpstreamFailure::UpstreamStatus(
                code,
                format!("IllustrisTNG API returned HTTP {}", status.as_u16()),
            ));
        }

        return Ok(resp);
    }

    Err(UpstreamFailure::UpstreamStatus(
        StatusCode::BAD_GATEWAY,
        "Too many upstream redirects from IllustrisTNG API".to_string(),
    ))
}

/// Stream a `reqwest::Response` directly into a sibling `.tmp` file and atomically
/// rename to `dest` so partial downloads never corrupt the SSD cache.
async fn stream_response_atomic(
    mut resp: reqwest::Response,
    dest: &Path,
    max_bytes: u64,
    api_key: Option<&str>,
) -> Result<u64, UpstreamFailure> {
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| {
            UpstreamFailure::UpstreamStatus(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed creating TNG cache directory: {e}"),
            )
        })?;
    }

    let seq = TNG_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let fname = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let tmp_path = dest.with_file_name(format!(".{fname}.{}.{seq}.tmp", std::process::id()));

    let mut file = tokio::fs::File::create(&tmp_path).await.map_err(|e| {
        UpstreamFailure::UpstreamStatus(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed creating temporary cache file: {e}"),
        )
    })?;

    let mut total: u64 = 0;
    let stream_res: Result<(), UpstreamFailure> = async {
        while let Some(chunk) = resp.chunk().await.map_err(|e| {
            let clean = redact_secret(&e.to_string(), api_key);
            UpstreamFailure::Network(format!("Download interrupted while streaming TNG file: {clean}"))
        })? {
            total = total.saturating_add(chunk.len() as u64);
            if total > max_bytes {
                return Err(UpstreamFailure::UpstreamStatus(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!("Downloaded TNG file exceeds safety cap ({max_bytes} bytes)"),
                ));
            }
            file.write_all(&chunk).await.map_err(|e| {
                UpstreamFailure::UpstreamStatus(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed writing TNG cache file: {e}"),
                )
            })?;
        }
        file.flush().await.map_err(|e| {
            UpstreamFailure::UpstreamStatus(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed flushing TNG cache file: {e}"),
            )
        })?;
        Ok(())
    }
    .await;

    drop(file);

    if let Err(err) = stream_res {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(err);
    }

    if total == 0 {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(UpstreamFailure::UpstreamStatus(
            StatusCode::BAD_GATEWAY,
            "IllustrisTNG API returned an empty file".to_string(),
        ));
    }

    if let Err(e) = tokio::fs::rename(&tmp_path, dest).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(UpstreamFailure::UpstreamStatus(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed committing TNG cache file atomically: {e}"),
        ));
    }

    Ok(total)
}

fn json_f64(obj: &serde_json::Map<String, Value>, key: &str) -> Option<f64> {
    obj.get(key).and_then(|v| match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|x| x.is_finite()),
        _ => None,
    })
}

fn json_u64(obj: &serde_json::Map<String, Value>, key: &str) -> Option<u64> {
    obj.get(key).and_then(|v| match v {
        Value::Number(n) => n.as_u64(),
        Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    })
}

fn json_bool(obj: &serde_json::Map<String, Value>, key: &str) -> Option<bool> {
    obj.get(key).and_then(|v| match v {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => n.as_i64().map(|i| i != 0),
        _ => None,
    })
}

fn snap_to_approx_redshift(snap: u32) -> Option<f64> {
    TNG_REDSHIFT_PRESETS
        .iter()
        .find(|p| p.snap == snap)
        .map(|p| p.redshift)
}

fn parse_subhalo_meta(sim: &str, snap: u32, subhalo_id: u64, raw: &Value) -> TngSubhaloMeta {
    let Some(obj) = raw.as_object() else {
        return TngSubhaloMeta {
            sim: sim.to_string(),
            snap,
            subhalo_id,
            redshift: snap_to_approx_redshift(snap),
            log_mstar: None,
            log_mtot: None,
            log_mgas: None,
            log_mbh: None,
            sfr: None,
            primary_flag: None,
            halfmassrad_stars_ckpc_h: None,
            len_gas: None,
            len_stars: None,
            len_dm: None,
            pos_ckpc_h: None,
        };
    };

    let log_mstar = json_f64(obj, "log_mstar")
        .or_else(|| json_f64(obj, "mass_stars").and_then(tng_mass_to_log_msun));
    let log_mtot = json_f64(obj, "mass_log_msun")
        .or_else(|| json_f64(obj, "mass").and_then(tng_mass_to_log_msun));
    let log_mgas = json_f64(obj, "log_mgas")
        .or_else(|| json_f64(obj, "mass_gas").and_then(tng_mass_to_log_msun));
    let log_mbh = json_f64(obj, "log_mbh")
        .or_else(|| json_f64(obj, "mass_bhs").and_then(tng_mass_to_log_msun))
        .or_else(|| json_f64(obj, "mass_bh").and_then(tng_mass_to_log_msun));
    let sfr = json_f64(obj, "sfr");
    let primary_flag = json_bool(obj, "primary_flag");
    let redshift = json_f64(obj, "redshift").or_else(|| snap_to_approx_redshift(snap));
    let halfmassrad_stars_ckpc_h = json_f64(obj, "halfmassrad_stars");
    let len_gas = json_u64(obj, "len_gas");
    let len_stars = json_u64(obj, "len_stars");
    let len_dm = json_u64(obj, "len_dm");
    let pos_ckpc_h = match (
        json_f64(obj, "pos_x"),
        json_f64(obj, "pos_y"),
        json_f64(obj, "pos_z"),
    ) {
        (Some(x), Some(y), Some(z)) => Some([x, y, z]),
        _ => None,
    };

    TngSubhaloMeta {
        sim: sim.to_string(),
        snap,
        subhalo_id,
        redshift,
        log_mstar,
        log_mtot,
        log_mgas,
        log_mbh,
        sfr,
        primary_flag,
        halfmassrad_stars_ckpc_h,
        len_gas,
        len_stars,
        len_dm,
        pos_ckpc_h,
    }
}

/// Enumerate all locally cached TNG cutouts under `<cache_root>/tng/<sim>/snap_<n>/sub_<id>/`.
pub fn enumerate_cached_cutouts(cache_root: &Path) -> Vec<CachedTngCutout> {
    let tng_root = cache_root.join("tng");
    let Ok(sim_dirs) = std::fs::read_dir(&tng_root) else {
        return Vec::new();
    };

    let mut found: Vec<(SystemTime, CachedTngCutout)> = Vec::new();

    for sim_entry in sim_dirs.flatten() {
        let sim_name = sim_entry.file_name().to_string_lossy().into_owned();
        if validate_sim(&sim_name).is_err() {
            continue;
        }
        let Ok(snap_dirs) = std::fs::read_dir(sim_entry.path()) else {
            continue;
        };
        for snap_entry in snap_dirs.flatten() {
            let snap_name = snap_entry.file_name().to_string_lossy().into_owned();
            let Some(snap_str) = snap_name.strip_prefix("snap_") else {
                continue;
            };
            let Ok(snap) = snap_str.parse::<u32>() else {
                continue;
            };
            if validate_snap(snap).is_err() {
                continue;
            }
            let Ok(sub_dirs) = std::fs::read_dir(snap_entry.path()) else {
                continue;
            };
            for sub_entry in sub_dirs.flatten() {
                let sub_name = sub_entry.file_name().to_string_lossy().into_owned();
                let Some(sub_str) = sub_name.strip_prefix("sub_") else {
                    continue;
                };
                let Ok(subhalo_id) = sub_str.parse::<u64>() else {
                    continue;
                };
                if validate_subhalo_id(subhalo_id).is_err() {
                    continue;
                }
                let dir = sub_entry.path();
                let cutout_path = dir.join("cutout.hdf5");
                let Ok(cutout_md) = std::fs::metadata(&cutout_path) else {
                    continue;
                };
                if !cutout_md.is_file() || cutout_md.len() == 0 {
                    continue;
                }
                let mpb_path_buf = dir.join("mpb.hdf5");
                let has_mpb = mpb_path_buf.is_file()
                    && std::fs::metadata(&mpb_path_buf)
                        .map(|m| m.len() > 0)
                        .unwrap_or(false);
                let meta: Option<TngSubhaloMeta> = std::fs::read(dir.join("meta.json"))
                    .ok()
                    .and_then(|bytes| serde_json::from_slice(&bytes).ok());

                let modified = cutout_md.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                found.push((
                    modified,
                    CachedTngCutout {
                        sim: sim_name.clone(),
                        snap,
                        subhalo_id,
                        path: cutout_path.to_string_lossy().into_owned(),
                        size_bytes: cutout_md.len(),
                        has_mpb,
                        mpb_path: if has_mpb {
                            Some(mpb_path_buf.to_string_lossy().into_owned())
                        } else {
                            None
                        },
                        meta,
                    },
                ));
            }
        }
    }

    found.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.sim.cmp(&b.1.sim))
            .then_with(|| b.1.snap.cmp(&a.1.snap))
            .then_with(|| a.1.subhalo_id.cmp(&b.1.subhalo_id))
    });
    found.into_iter().map(|(_, item)| item).collect()
}

/// `GET /api/tng/simulations`
/// Returns supported IllustrisTNG simulations, redshift presets, server key presence
/// (boolean only — never the key itself), and locally cached cutouts for 1-click offline reopen.
pub async fn tng_simulations_handler(State(state): State<AppState>) -> Json<TngSimulationsResponse> {
    let cache_root = state.cache.root().to_path_buf();
    let cached_cutouts = tokio::task::spawn_blocking(move || enumerate_cached_cutouts(&cache_root))
        .await
        .unwrap_or_default();

    Json(TngSimulationsResponse {
        simulations: SUPPORTED_TNG_SIMULATIONS,
        redshift_presets: TNG_REDSHIFT_PRESETS,
        cosmology: TNG_COSMOLOGY,
        has_server_key: state.tng_api.has_server_key(),
        cached_cutouts,
    })
}

/// Build the IllustrisTNG search query string from validated filters.
pub fn build_search_query_pairs(req: &TngSearchRequest) -> Result<Vec<(String, String)>, String> {
    let limit = req.limit.unwrap_or(20).clamp(1, 50);
    let order_by = validate_order_by(req.order_by.as_deref())?;

    let mut pairs = vec![
        ("limit".to_string(), limit.to_string()),
        ("order_by".to_string(), order_by.to_string()),
    ];

    if let Some(v) = req.log_mstar_min {
        if !v.is_finite() || !(4.0..=14.0).contains(&v) {
            return Err("log_mstar_min must be a finite value between 4.0 and 14.0".to_string());
        }
        pairs.push((
            "mass_stars__gt".to_string(),
            format!("{:.6e}", log_msun_to_tng_mass(v)),
        ));
    }
    if let Some(v) = req.log_mstar_max {
        if !v.is_finite() || !(4.0..=14.0).contains(&v) {
            return Err("log_mstar_max must be a finite value between 4.0 and 14.0".to_string());
        }
        pairs.push((
            "mass_stars__lt".to_string(),
            format!("{:.6e}", log_msun_to_tng_mass(v)),
        ));
    }
    if let (Some(lo), Some(hi)) = (req.log_mstar_min, req.log_mstar_max) {
        if lo > hi {
            return Err("log_mstar_min must be <= log_mstar_max".to_string());
        }
    }
    if let Some(v) = req.sfr_min {
        if !v.is_finite() || v < 0.0 || v > 1e5 {
            return Err("sfr_min must be a finite non-negative value".to_string());
        }
        pairs.push(("sfr__gt".to_string(), format!("{v:.6}")));
    }
    if let Some(v) = req.sfr_max {
        if !v.is_finite() || v < 0.0 || v > 1e5 {
            return Err("sfr_max must be a finite non-negative value".to_string());
        }
        pairs.push(("sfr__lt".to_string(), format!("{v:.6}")));
    }
    if let (Some(lo), Some(hi)) = (req.sfr_min, req.sfr_max) {
        if lo > hi {
            return Err("sfr_min must be <= sfr_max".to_string());
        }
    }
    if let Some(v) = req.log_mbh_min {
        if !v.is_finite() || !(4.0..=12.0).contains(&v) {
            return Err("log_mbh_min must be a finite value between 4.0 and 12.0".to_string());
        }
        pairs.push((
            "mass_bhs__gt".to_string(),
            format!("{:.6e}", log_msun_to_tng_mass(v)),
        ));
    }
    if req.primary_only == Some(true) {
        pairs.push(("primary_flag".to_string(), "1".to_string()));
    }

    Ok(pairs)
}

/// `POST /api/tng/search`
/// Queries `/api/{sim}/snapshots/{snap}/subhalos/?...` with physical-to-TNG unit
/// conversion and returns normalized subhalo rows annotated with local SSD cache status.
pub async fn tng_search_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TngSearchRequest>,
) -> Response {
    let t0 = Instant::now();
    let sim_info = match validate_sim(&req.sim) {
        Ok(s) => s,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let snap = match validate_snap(req.snap) {
        Ok(n) => n,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let query_pairs = match build_search_query_pairs(&req) {
        Ok(p) => p,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let base = &state.tng_api.api_base;
    let mut url = match reqwest::Url::parse(&format!(
        "{base}/{}/snapshots/{snap}/subhalos/",
        sim_info.name
    )) {
        Ok(u) => u,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Failed to build IllustrisTNG search URL" })),
            )
                .into_response();
        }
    };
    {
        let mut qp = url.query_pairs_mut();
        for (k, v) in &query_pairs {
            qp.append_pair(k, v);
        }
    }

    let api_key = resolve_api_key(&headers, &state.tng_api);
    let client = match build_no_redirect_client(state.tng_api.request_timeout) {
        Ok(c) => c,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let resp = match tng_get_following_redirects(&client, url.as_str(), base, api_key.as_deref())
        .await
    {
        Ok(r) => r,
        Err(fail) => return fail.into_response(),
    };

    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(e) => {
            let clean = redact_secret(&e.to_string(), api_key.as_deref());
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": format!("Failed reading TNG search response: {clean}") })),
            )
                .into_response();
        }
    };

    let payload: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": "IllustrisTNG API returned non-JSON search payload" })),
            )
                .into_response();
        }
    };

    let count = payload
        .get("count")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let raw_results = payload
        .get("results")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let cache_root = state.cache.root();
    let mut rows = Vec::with_capacity(raw_results.len());
    for item in raw_results {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(id) = json_u64(obj, "id") else {
            continue;
        };
        let dir = subhalo_cache_dir(cache_root, sim_info.name, snap, id);
        let cutout = dir.join("cutout.hdf5");
        let cached = cutout.is_file()
            && std::fs::metadata(&cutout)
                .map(|m| m.len() > 0)
                .unwrap_or(false);

        let cached_meta: Option<TngSubhaloMeta> = if cached {
            std::fs::read(dir.join("meta.json"))
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
        } else {
            None
        };

        let log_mstar = json_f64(obj, "log_mstar")
            .or_else(|| json_f64(obj, "mass_stars").and_then(tng_mass_to_log_msun))
            .or_else(|| cached_meta.as_ref().and_then(|m| m.log_mstar));
        let mass_log_msun = json_f64(obj, "mass_log_msun")
            .or_else(|| json_f64(obj, "mass").and_then(tng_mass_to_log_msun))
            .or_else(|| cached_meta.as_ref().and_then(|m| m.log_mtot));
        let sfr = json_f64(obj, "sfr").or_else(|| cached_meta.as_ref().and_then(|m| m.sfr));
        let log_mbh = json_f64(obj, "log_mbh")
            .or_else(|| json_f64(obj, "mass_bhs").and_then(tng_mass_to_log_msun))
            .or_else(|| json_f64(obj, "mass_bh").and_then(tng_mass_to_log_msun))
            .or_else(|| cached_meta.as_ref().and_then(|m| m.log_mbh));
        let mass_gas_tng = json_f64(obj, "mass_gas");
        let mass_gas = mass_gas_tng.and_then(tng_mass_to_msun);
        let log_mgas = json_f64(obj, "log_mgas")
            .or_else(|| mass_gas_tng.and_then(tng_mass_to_log_msun))
            .or_else(|| cached_meta.as_ref().and_then(|m| m.log_mgas));
        let primary_flag = json_bool(obj, "primary_flag")
            .or_else(|| cached_meta.as_ref().and_then(|m| m.primary_flag));

        rows.push(TngSearchRow {
            id,
            sim: sim_info.name.to_string(),
            snap,
            log_mstar,
            mass_log_msun,
            sfr,
            log_mbh,
            mass_gas,
            log_mgas,
            primary_flag,
            cached,
        });
    }

    tracing::info!(
        sim = sim_info.name,
        snap,
        results = rows.len(),
        elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0,
        "TNG Web API search completed"
    );

    (
        StatusCode::OK,
        Json(TngSearchResponse {
            sim: sim_info.name.to_string(),
            snap,
            count: count.max(rows.len() as u64),
            results: rows,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }),
    )
        .into_response()
}

/// `POST /api/tng/fetch-cutout`
/// Streams `cutout.hdf5` + normalized `meta.json` through the atomic SSD cache.
/// Repeat calls hit the local SSD cache in `< 5 ms` without touching upstream.
pub async fn tng_fetch_cutout_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TngFetchCutoutRequest>,
) -> Response {
    let t0 = Instant::now();
    let sim_info = match validate_sim(&req.sim) {
        Ok(s) => s,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let snap = match validate_snap(req.snap) {
        Ok(n) => n,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let subhalo_id = match validate_subhalo_id(req.subhalo_id) {
        Ok(id) => id,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let (preset_name, cutout_query) = match resolve_cutout_query(req.fields_preset.as_deref()) {
        Ok(p) => p,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let dir = subhalo_cache_dir(state.cache.root(), sim_info.name, snap, subhalo_id);
    let cutout_path = dir.join("cutout.hdf5");
    let meta_path = dir.join("meta.json");
    let mpb_path = dir.join("mpb.hdf5");
    let has_mpb = mpb_path.is_file()
        && std::fs::metadata(&mpb_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    // 1. Instant SSD cache hit (< 5 ms offline)
    if !req.force_refresh {
        if let Ok(md) = tokio::fs::metadata(&cutout_path).await {
            if md.is_file() && md.len() > 0 {
                state.inc_disk_cache_hit();
                let meta = tokio::fs::read(&meta_path)
                    .await
                    .ok()
                    .and_then(|b| serde_json::from_slice::<TngSubhaloMeta>(&b).ok())
                    .unwrap_or_else(|| {
                        parse_subhalo_meta(sim_info.name, snap, subhalo_id, &Value::Null)
                    });
                return (
                    StatusCode::OK,
                    Json(TngFetchCutoutResponse {
                        status: "ok".to_string(),
                        sim: sim_info.name.to_string(),
                        snap,
                        subhalo_id,
                        fields_preset: preset_name.to_string(),
                        cutout_path: cutout_path.to_string_lossy().into_owned(),
                        meta,
                        cached: true,
                        bytes: md.len(),
                        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                        auto_open: req.auto_open,
                        max_cells: req.max_cells,
                        has_mpb,
                    }),
                )
                    .into_response();
            }
        }
    }

    // 2. Cache miss -> fetch metadata + stream cutout.hdf5 atomically
    let api_key = resolve_api_key(&headers, &state.tng_api);
    let base = &state.tng_api.api_base;

    let meta_client = match build_no_redirect_client(state.tng_api.request_timeout) {
        Ok(c) => c,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let meta_url = format!("{base}/{}/snapshots/{snap}/subhalos/{subhalo_id}/", sim_info.name);
    let meta = match tng_get_following_redirects(&meta_client, &meta_url, base, api_key.as_deref())
        .await
    {
        Ok(r) => match r.bytes().await {
            Ok(b) => serde_json::from_slice::<Value>(&b)
                .map(|v| parse_subhalo_meta(sim_info.name, snap, subhalo_id, &v))
                .unwrap_or_else(|_| {
                    parse_subhalo_meta(sim_info.name, snap, subhalo_id, &Value::Null)
                }),
            Err(_) => parse_subhalo_meta(sim_info.name, snap, subhalo_id, &Value::Null),
        },
        Err(fail @ UpstreamFailure::Unauthorized) | Err(fail @ UpstreamFailure::NotFound) => {
            return fail.into_response();
        }
        Err(_) => parse_subhalo_meta(sim_info.name, snap, subhalo_id, &Value::Null),
    };

    let dl_client = match build_no_redirect_client(state.tng_api.download_timeout) {
        Ok(c) => c,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let cutout_url = format!(
        "{base}/{}/snapshots/{snap}/subhalos/{subhalo_id}/cutout.hdf5?{cutout_query}",
        sim_info.name
    );
    let resp = match tng_get_following_redirects(&dl_client, &cutout_url, base, api_key.as_deref())
        .await
    {
        Ok(r) => r,
        Err(fail) => return fail.into_response(),
    };

    let bytes = match stream_response_atomic(resp, &cutout_path, MAX_CUTOUT_BYTES, api_key.as_deref())
        .await
    {
        Ok(n) => n,
        Err(fail) => return fail.into_response(),
    };

    if let Ok(meta_bytes) = serde_json::to_vec_pretty(&meta) {
        let _ = state.cache.write_path_atomic(&meta_path, &meta_bytes);
    }

    state.inc_disk_cache_miss();
    state.invalidate_stats_cache();

    tracing::info!(
        sim = sim_info.name,
        snap,
        subhalo_id,
        bytes,
        cached = false,
        elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0,
        "TNG Web API cutout fetched and cached atomically"
    );

    (
        StatusCode::OK,
        Json(TngFetchCutoutResponse {
            status: "ok".to_string(),
            sim: sim_info.name.to_string(),
            snap,
            subhalo_id,
            fields_preset: preset_name.to_string(),
            cutout_path: cutout_path.to_string_lossy().into_owned(),
            meta,
            cached: false,
            bytes,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            auto_open: req.auto_open,
            max_cells: req.max_cells,
            has_mpb,
        }),
    )
        .into_response()
}

/// `POST /api/tng/fetch-tree`
/// Streams and atomically caches `/api/{sim}/snapshots/{snap}/subhalos/{id}/sublink/mpb.hdf5`.
pub async fn tng_fetch_tree_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TngFetchTreeRequest>,
) -> Response {
    let t0 = Instant::now();
    let sim_info = match validate_sim(&req.sim) {
        Ok(s) => s,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let snap = match validate_snap(req.snap) {
        Ok(n) => n,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let subhalo_id = match validate_subhalo_id(req.subhalo_id) {
        Ok(id) => id,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let dir = subhalo_cache_dir(state.cache.root(), sim_info.name, snap, subhalo_id);
    let mpb_path = dir.join("mpb.hdf5");

    if !req.force_refresh {
        if let Ok(md) = tokio::fs::metadata(&mpb_path).await {
            if md.is_file() && md.len() > 0 {
                state.inc_disk_cache_hit();
                return (
                    StatusCode::OK,
                    Json(TngFetchTreeResponse {
                        status: "ok".to_string(),
                        sim: sim_info.name.to_string(),
                        snap,
                        subhalo_id,
                        mpb_path: mpb_path.to_string_lossy().into_owned(),
                        cached: true,
                        bytes: md.len(),
                        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                    }),
                )
                    .into_response();
            }
        }
    }

    let api_key = resolve_api_key(&headers, &state.tng_api);
    let base = &state.tng_api.api_base;
    let dl_client = match build_no_redirect_client(state.tng_api.download_timeout) {
        Ok(c) => c,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let tree_url = format!(
        "{base}/{}/snapshots/{snap}/subhalos/{subhalo_id}/sublink/mpb.hdf5",
        sim_info.name
    );
    let resp = match tng_get_following_redirects(&dl_client, &tree_url, base, api_key.as_deref())
        .await
    {
        Ok(r) => r,
        Err(fail) => return fail.into_response(),
    };

    let bytes = match stream_response_atomic(resp, &mpb_path, MAX_TREE_BYTES, api_key.as_deref())
        .await
    {
        Ok(n) => n,
        Err(fail) => return fail.into_response(),
    };

    state.inc_disk_cache_miss();
    state.invalidate_stats_cache();

    tracing::info!(
        sim = sim_info.name,
        snap,
        subhalo_id,
        bytes,
        cached = false,
        elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0,
        "TNG Web API SubLink MPB tree fetched and cached atomically"
    );

    (
        StatusCode::OK,
        Json(TngFetchTreeResponse {
            status: "ok".to_string(),
            sim: sim_info.name.to_string(),
            snap,
            subhalo_id,
            mpb_path: mpb_path.to_string_lossy().into_owned(),
            cached: false,
            bytes,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        extract::Query,
        http::{header, Request},
        routing::get,
        Router,
    };
    use http_body_util::BodyExt;
    use std::collections::HashMap;
    use std::sync::{
        atomic::{AtomicUsize, Ordering as AtomicOrdering},
        Arc,
    };
    use tower::ServiceExt;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let seq = TNG_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "cgs-tng-api-test-{tag}-{}-{seq}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn strict_validation_rejects_traversal_and_invalid_inputs() {
        assert!(validate_sim("TNG50-1").is_ok());
        assert!(validate_sim("TNG100-1").is_ok());
        assert!(validate_sim("TNG300-3").is_ok());
        assert!(validate_sim("TNG-Cluster").is_ok());
        assert!(validate_sim("TNG50-1-Dark").is_ok());

        assert!(validate_sim("../etc/passwd").is_err());
        assert!(validate_sim("TNG50-1/../../secret").is_err());
        assert!(validate_sim("http://evil.com").is_err());
        assert!(validate_sim("TNG50-1?foo=bar").is_err());
        assert!(validate_sim("TNG50-1\r\nX-Injected: 1").is_err());
        assert!(validate_sim("TNG999-1").is_err());
        assert!(validate_sim("").is_err());

        assert!(validate_snap(0).is_ok());
        assert!(validate_snap(99).is_ok());
        assert!(validate_snap(100).is_err());
        assert!(validate_snap(999).is_err());

        assert!(validate_subhalo_id(0).is_ok());
        assert!(validate_subhalo_id(590_218).is_ok());
        assert!(validate_subhalo_id(MAX_SUBHALO_ID).is_ok());
        assert!(validate_subhalo_id(MAX_SUBHALO_ID + 1).is_err());

        assert!(validate_order_by(Some("-mass_stars")).is_ok());
        assert!(validate_order_by(Some("-sfr")).is_ok());
        assert!(validate_order_by(Some("-mass_stars&evil=1")).is_err());
        assert!(validate_order_by(Some("../bad")).is_err());

        assert!(validate_base_url("https://www.tng-project.org/api").is_ok());
        assert!(validate_base_url("http://127.0.0.1:19999/api").is_ok());
        assert!(validate_base_url("https://evil.example.com/api").is_err());
        assert!(validate_base_url("http://www.tng-project.org/api").is_err());
        assert!(validate_base_url("https://www.tng-project.org/api/../etc").is_err());
    }

    #[test]
    fn api_key_never_leaks_in_debug_or_redacted_errors() {
        let secret = "super_secret_tng_key_9f8e7d6c5b4a";
        let cfg = TngApiConfig {
            api_base: DEFAULT_TNG_API_BASE.to_string(),
            server_api_key: Some(secret.to_string()),
            ..TngApiConfig::default()
        };
        let dbg = format!("{cfg:?}");
        assert!(!dbg.contains(secret), "Debug output must never contain API key");
        assert!(dbg.contains("<redacted>"));

        let err = format!("upstream error echoing {secret} in header");
        let clean = redact_secret(&err, Some(secret));
        assert!(!clean.contains(secret));
        assert!(clean.contains("<redacted>"));
    }

    #[test]
    fn unit_conversions_between_log_msun_and_tng_units_are_accurate() {
        // log M* = 10.5 => M = 3.16227766e10 Msun => in 1e10 Msun/h (h = 0.6774): 3.16227766 * 0.6774 = 2.14212689
        let tng = log_msun_to_tng_mass(10.5);
        let expected = 10f64.powf(0.5) * 0.6774;
        assert!((tng - expected).abs() < 1e-12);
        assert!((tng - 2.142_126_886_9).abs() < 1e-6);

        let back = tng_mass_to_log_msun(tng).expect("positive mass");
        assert!((back - 10.5).abs() < 1e-12);

        let msun = tng_mass_to_msun(tng).expect("solar mass");
        assert!((msun - 10f64.powf(10.5)).abs() / 10f64.powf(10.5) < 1e-12);

        assert!(tng_mass_to_log_msun(0.0).is_none());
        assert!(tng_mass_to_log_msun(-1.0).is_none());
    }

    #[test]
    fn redirect_validation_blocks_untrusted_hosts() {
        let base = reqwest::Url::parse("https://www.tng-project.org/api").unwrap();
        let cur = reqwest::Url::parse(
            "https://www.tng-project.org/api/TNG50-1/snapshots/99/subhalos/488530/cutout.hdf5",
        )
        .unwrap();

        assert!(validate_redirect_target(
            &cur,
            "https://data-eu.tng-project.org/cutout/488530.hdf5?token=abc",
            &base
        )
        .is_ok());
        assert!(validate_redirect_target(&cur, "/download/488530.hdf5", &base).is_ok());
        assert!(validate_redirect_target(&cur, "https://attacker.example.org/steal", &base).is_err());
        assert!(validate_redirect_target(&cur, "http://data-eu.tng-project.org/downgrade", &base).is_err());
    }

    #[derive(Clone)]
    struct MockTngState {
        expected_key: String,
        cutout_hits: Arc<AtomicUsize>,
        tree_hits: Arc<AtomicUsize>,
    }

    async fn start_mock_tng_server(expected_key: &str) -> (String, MockTngState) {
        let st = MockTngState {
            expected_key: expected_key.to_string(),
            cutout_hits: Arc::new(AtomicUsize::new(0)),
            tree_hits: Arc::new(AtomicUsize::new(0)),
        };

        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/",
                get(
                    |State(ms): State<MockTngState>,
                     headers: HeaderMap,
                     Query(q): Query<HashMap<String, String>>| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return (
                                StatusCode::UNAUTHORIZED,
                                Json(serde_json::json!({ "detail": "Invalid API key" })),
                            )
                                .into_response();
                        }
                        assert!(q.contains_key("limit"));
                        (
                            StatusCode::OK,
                            Json(serde_json::json!({
                                "count": 2,
                                "results": [
                                    {
                                        "id": 488530,
                                        "mass_stars": log_msun_to_tng_mass(10.62),
                                        "mass_gas": log_msun_to_tng_mass(10.18),
                                        "mass_bhs": log_msun_to_tng_mass(8.15),
                                        "mass_log_msun": 12.05,
                                        "sfr": 2.41,
                                        "primary_flag": 1
                                    },
                                    {
                                        "id": 590218,
                                        "mass_stars": log_msun_to_tng_mass(10.45),
                                        "mass_gas": log_msun_to_tng_mass(9.95),
                                        "mass_bhs": log_msun_to_tng_mass(7.92),
                                        "mass_log_msun": 11.88,
                                        "sfr": 1.35,
                                        "primary_flag": 1
                                    }
                                ]
                            })),
                        )
                            .into_response()
                    },
                ),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(
                    |State(ms): State<MockTngState>, headers: HeaderMap| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        (
                            StatusCode::OK,
                            Json(serde_json::json!({
                                "id": 488530,
                                "mass_stars": log_msun_to_tng_mass(10.62),
                                "mass_gas": log_msun_to_tng_mass(10.18),
                                "mass_bhs": log_msun_to_tng_mass(8.15),
                                "mass": log_msun_to_tng_mass(12.05),
                                "sfr": 2.41,
                                "primary_flag": 1,
                                "len_gas": 182400,
                                "len_stars": 94100,
                                "len_dm": 210000,
                                "pos_x": 12345.0,
                                "pos_y": 23456.0,
                                "pos_z": 3456.0
                            })),
                        )
                            .into_response()
                    },
                ),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(
                    |State(ms): State<MockTngState>, headers: HeaderMap| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        // Test 302 redirect preserving api-key header!
                        (
                            StatusCode::FOUND,
                            [(header::LOCATION, "/data-node/cutout_stream.hdf5")],
                        )
                            .into_response()
                    },
                ),
            )
            .route(
                "/data-node/cutout_stream.hdf5",
                get(
                    |State(ms): State<MockTngState>, headers: HeaderMap| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        ms.cutout_hits.fetch_add(1, AtomicOrdering::SeqCst);
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "application/octet-stream")],
                            b"\x89HDF\r\n\x1a\nMOCK_TNG_CUTOUT_BYTES_0123456789".to_vec(),
                        )
                            .into_response()
                    },
                ),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/sublink/mpb.hdf5",
                get(
                    |State(ms): State<MockTngState>, headers: HeaderMap| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        ms.tree_hits.fetch_add(1, AtomicOrdering::SeqCst);
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "application/octet-stream")],
                            b"\x89HDF\r\n\x1a\nMOCK_SUBLINK_MPB_TREE".to_vec(),
                        )
                            .into_response()
                    },
                ),
            )
            .with_state(st.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });
        (format!("http://{addr}/api"), st)
    }

    #[tokio::test]
    async fn end_to_end_mock_tng_api_search_cutout_tree_and_ssd_cache() {
        let expected_key = "test_tng_secret_key_never_leaked";
        let (mock_base, mock_state) = start_mock_tng_server(expected_key).await;
        let cache_dir = temp_test_dir("e2e");

        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: mock_base,
                server_api_key: None,
                ..TngApiConfig::default()
            },
        );
        let router = crate::build_router(app_state);

        // 1. GET /api/tng/simulations
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tng/simulations")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let sims_json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(sims_json["has_server_key"], false);
        assert!(sims_json["simulations"].as_array().unwrap().len() >= 11);
        assert_eq!(sims_json["cached_cutouts"].as_array().unwrap().len(), 0);

        // 2. POST /api/tng/search without key -> 401 clean error, key never echoed
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/search")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "log_mstar_min": 10.2,
                            "primary_only": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
        let err_text = String::from_utf8(
            resp.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(err_text.contains("Invalid or missing TNG API key"));
        assert!(!err_text.contains(expected_key));

        // 3. POST /api/tng/search with valid X-TNG-API-Key -> normalized rows
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/search")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("X-TNG-API-Key", expected_key)
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "log_mstar_min": 10.2,
                            "log_mstar_max": 11.2,
                            "sfr_min": 0.5,
                            "primary_only": true,
                            "limit": 10
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let search_json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(search_json["results"].as_array().unwrap().len(), 2);
        assert_eq!(search_json["results"][0]["id"], 488530);
        let log_mstar = search_json["results"][0]["log_mstar"].as_f64().unwrap();
        assert!((log_mstar - 10.62).abs() < 1e-6);
        assert_eq!(search_json["results"][0]["cached"], false);

        // 4. POST /api/tng/fetch-cutout -> cache miss, follows 302 redirect, writes atomically
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("X-TNG-API-Key", expected_key)
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530,
                            "fields_preset": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let fetch1: TngFetchCutoutResponse = serde_json::from_slice(&body).unwrap();
        assert!(!fetch1.cached);
        assert!(fetch1.bytes > 20);
        assert_eq!(mock_state.cutout_hits.load(AtomicOrdering::SeqCst), 1);
        assert!(Path::new(&fetch1.cutout_path).is_file());

        // 5. Repeat POST /api/tng/fetch-cutout WITHOUT any API key -> instant SSD cache hit!
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let fetch2: TngFetchCutoutResponse = serde_json::from_slice(&body).unwrap();
        assert!(fetch2.cached);
        assert_eq!(fetch2.bytes, fetch1.bytes);
        assert_eq!(
            mock_state.cutout_hits.load(AtomicOrdering::SeqCst),
            1,
            "Cached cutout must NOT hit upstream"
        );

        // 6. POST /api/tng/fetch-tree -> miss then hit
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-tree")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("X-TNG-API-Key", expected_key)
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let tree1: TngFetchTreeResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(!tree1.cached);
        assert_eq!(mock_state.tree_hits.load(AtomicOrdering::SeqCst), 1);

        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-tree")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let tree2: TngFetchTreeResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(tree2.cached);
        assert_eq!(mock_state.tree_hits.load(AtomicOrdering::SeqCst), 1);

        // 7. GET /api/tng/simulations now lists cached cutout with has_mpb == true
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tng/simulations")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let sims_after: Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        let cached = sims_after["cached_cutouts"].as_array().unwrap();
        assert_eq!(cached.len(), 1);
        assert_eq!(cached[0]["sim"], "TNG50-1");
        assert_eq!(cached[0]["snap"], 99);
        assert_eq!(cached[0]["subhalo_id"], 488530);
        assert_eq!(cached[0]["has_mpb"], true);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }
}
