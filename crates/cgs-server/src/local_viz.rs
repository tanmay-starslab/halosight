//! `tng50-viz/2` Dynamic Local-HDF5 Volume Server (`/api/local-viz/*`).
//!
//! Exposes the currently loaded Rust `GasSnapshot` (or any requested catalog object)
//! as a valid `schema: "tng50-viz/2"` manifest + on-demand gzipped 5-level `L0..L4`
//! gas cubes (`n^3` u8, x-fastest) and `S0..S4` star+dust cubes (`4*n^3` RGBA8,
//! `R=q_i, G=q_r, B=q_g, A=q_dust` in `0..=254`) so the exact `viewer3d.js` +
//! `raymarch.js` WebGL2 engine renders local HDF5 snapshots with web-portal parity.

use crate::cache::LruTtlCache;
use crate::AppState;
use axum::{
    body::Bytes,
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    ionization::IonizationModel,
    snapshot::GasSnapshot,
    stretch::{compute_stretch_limits, StretchMode},
    volume::{
        data_driven_velocity_cap_kms, evaluate_cell_linear_snapshot_with_lut,
        voxelize_single_level_with_stretch_and_bounds, MultilevelVolumeRequest, VolumeField,
        MULTILEVEL_HALF_FRACTIONS, STARS_LEVEL_BOUNDS,
    },
};
use flate2::{write::GzEncoder, Compression};
use serde::Deserialize;
use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use sysinfo::System;
use tokio::sync::Notify;

pub const FAST_LOCAL_VIZ_N: usize = 128;
pub const HIGH_RES_LOCAL_VIZ_N: usize = 256;
pub const DEFAULT_LOCAL_VIZ_N: usize = HIGH_RES_LOCAL_VIZ_N;
pub const VELOCITY_VMAX_KMS: f64 = 600.0;
pub const LOCAL_VIZ_CACHE_MAX_ENTRIES: usize = 160;
pub const LOCAL_VIZ_CACHE_MAX_BYTES: usize = 1024 * 1024 * 1024;
pub const LOCAL_VIZ_CACHE_TTL: Duration = Duration::from_secs(30 * 60);

/// Auto-select web-parity `256^3` voxel resolution on servers with `>= 8` logical cores and
/// `>= 16 GiB` RAM, falling back to `128^3` on constrained hosts. Always overridable via
/// `CGS_LOCAL_VIZ_N` (clamped to `[16, 256]`).
pub fn default_local_viz_n() -> usize {
    if let Ok(raw) = std::env::var("CGS_LOCAL_VIZ_N") {
        if let Ok(parsed) = raw.trim().parse::<usize>() {
            return parsed.clamp(16, 256);
        }
    }
    static AUTO_N: OnceLock<usize> = OnceLock::new();
    *AUTO_N.get_or_init(|| {
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1);
        let total_ram_bytes = System::new().map_or(0, |mut sys| {
            sys.refresh_memory();
            sys.total_memory()
        });
        if cores >= 8 && total_ram_bytes >= 16 * 1024 * 1024 * 1024 {
            HIGH_RES_LOCAL_VIZ_N
        } else {
            FAST_LOCAL_VIZ_N
        }
    })
}

#[derive(Debug, Clone)]
pub struct CachedLocalVizLevel {
    pub gz: Bytes,
    pub z1: f32,
    pub z2: f32,
    pub stretch: StretchMode,
}

/// Per-level local-viz cache key: `(snapshot_or_object_version, canonical_field_key, n, level_idx)`.
pub type LocalVizCacheKey = (u64, String, usize, usize);
/// Bounded LRU + TTL cache storing individual gzipped level cubes (`L0..L4` or `S0..S4`) with stretch metadata.
pub type LocalVizCache = LruTtlCache<LocalVizCacheKey, Arc<CachedLocalVizLevel>>;
/// Deduplication key for background `L1..L4` / `S1..S4` prewarming tasks.
pub type LocalVizPrewarmKey = (u64, String, usize);
/// Single-flight deduplication map for in-progress level computations, scoped per `AppState`.
pub type LocalVizInflightLevels = Arc<Mutex<HashMap<LocalVizCacheKey, Arc<Notify>>>>;

pub fn new_local_viz_cache() -> LocalVizCache {
    LruTtlCache::new(
        LOCAL_VIZ_CACHE_MAX_ENTRIES,
        LOCAL_VIZ_CACHE_MAX_BYTES,
        LOCAL_VIZ_CACHE_TTL,
    )
}

pub fn new_local_viz_inflight() -> LocalVizInflightLevels {
    Arc::new(Mutex::new(HashMap::new()))
}

#[derive(Debug, Deserialize)]
pub struct LocalVizQuery {
    #[serde(default)]
    pub n: Option<usize>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default)]
    pub stretch: Option<String>,
    /// CLOUDY ionization grid for ion fields (`c23-fg20` default, `c17-fg11`, or an alias).
    #[serde(default)]
    pub model: Option<String>,
}

struct FieldSpec {
    key: &'static str,
    label: &'static str,
    units: &'static str,
    kind: &'static str,
    vmin: f64,
    vmax: f64,
    cmap: &'static str,
    proj_kind: &'static str,
    proj_weight: Option<&'static str>,
    proj_units: &'static str,
    proj_vmin: f64,
    proj_vmax: f64,
    vol_window: [f64; 2],
}

/// Exact `portals/cgm/data/viz/manifest_v2.json` field specifications.
const GAS_FIELD_SPECS: &[FieldSpec] = &[
    FieldSpec {
        key: "nH",
        label: "n_H",
        units: "cm^-3",
        kind: "density",
        vmin: -6.0,
        vmax: 0.7,
        cmap: "tng_dusk",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 19.3,
        proj_vmax: 22.5,
        vol_window: [-4.4, 0.7],
    },
    FieldSpec {
        key: "rho",
        label: "rho",
        units: "Msun kpc^-3",
        kind: "density",
        vmin: 0.0,
        vmax: 10.0,
        cmap: "tng_dusk",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "Msun kpc^-2",
        proj_vmin: 4.0,
        proj_vmax: 9.0,
        vol_window: [2.0, 9.0],
    },
    FieldSpec {
        key: "T",
        label: "T",
        units: "K",
        kind: "mass_weighted",
        vmin: 3.9,
        vmax: 7.6,
        cmap: "inferno",
        proj_kind: "weighted_mean",
        proj_weight: Some("nH"),
        proj_units: "K",
        proj_vmin: 5.2,
        proj_vmax: 6.6,
        vol_window: [6.0, 7.6],
    },
    FieldSpec {
        key: "Z",
        label: "Z",
        units: "Zsun",
        kind: "mass_weighted",
        vmin: -2.8,
        vmax: 0.7,
        cmap: "cividis",
        proj_kind: "weighted_mean",
        proj_weight: Some("nH"),
        proj_units: "Zsun",
        proj_vmin: -1.1,
        proj_vmax: 0.5,
        vol_window: [-0.4, 0.7],
    },
    FieldSpec {
        key: "HI",
        label: "H I",
        units: "cm^-3",
        kind: "density",
        vmin: -12.3,
        vmax: -0.6,
        cmap: "tng_ice",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 13.5,
        proj_vmax: 21.9,
        vol_window: [-10.5, -0.6],
    },
    FieldSpec {
        key: "MgII",
        label: "Mg II",
        units: "cm^-3",
        kind: "density",
        vmin: -24.9,
        vmax: -4.5,
        cmap: "tng_ice",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 8.1,
        proj_vmax: 17.7,
        vol_window: [-15.3, -4.5],
    },
    FieldSpec {
        key: "SiII",
        label: "Si II",
        units: "cm^-3",
        kind: "density",
        vmin: -25.2,
        vmax: -4.3,
        cmap: "tng_ice",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 8.9,
        proj_vmax: 17.9,
        vol_window: [-13.3, -4.3],
    },
    FieldSpec {
        key: "CII",
        label: "C II",
        units: "cm^-3",
        kind: "density",
        vmin: -24.0,
        vmax: -2.9,
        cmap: "tng_ice",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 10.6,
        proj_vmax: 19.1,
        vol_window: [-12.9, -2.9],
    },
    FieldSpec {
        key: "SiIII",
        label: "Si III",
        units: "cm^-3",
        kind: "density",
        vmin: -23.5,
        vmax: -3.5,
        cmap: "tng_ice",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 10.0,
        proj_vmax: 18.2,
        vol_window: [-16.7, -3.5],
    },
    FieldSpec {
        key: "CIII",
        label: "C III",
        units: "cm^-3",
        kind: "density",
        vmin: -20.5,
        vmax: -2.6,
        cmap: "viridis",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 11.4,
        proj_vmax: 18.6,
        vol_window: [-15.8, -2.6],
    },
    FieldSpec {
        key: "SiIV",
        label: "Si IV",
        units: "cm^-3",
        kind: "density",
        vmin: -22.5,
        vmax: -3.8,
        cmap: "viridis",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 9.9,
        proj_vmax: 17.2,
        vol_window: [-16.1, -3.8],
    },
    FieldSpec {
        key: "CIV",
        label: "C IV",
        units: "cm^-3",
        kind: "density",
        vmin: -19.3,
        vmax: -4.7,
        cmap: "viridis",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 11.8,
        proj_vmax: 15.9,
        vol_window: [-12.6, -4.7],
    },
    FieldSpec {
        key: "NV",
        label: "N V",
        units: "cm^-3",
        kind: "density",
        vmin: -17.5,
        vmax: -6.4,
        cmap: "viridis",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 12.3,
        proj_vmax: 15.0,
        vol_window: [-12.0, -6.4],
    },
    FieldSpec {
        key: "OVI",
        label: "O VI",
        units: "cm^-3",
        kind: "density",
        vmin: -16.2,
        vmax: -5.6,
        cmap: "magma",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 13.8,
        proj_vmax: 15.6,
        vol_window: [-10.6, -5.6],
    },
    FieldSpec {
        key: "NeVIII",
        label: "Ne VIII",
        units: "cm^-3",
        kind: "density",
        vmin: -17.3,
        vmax: -5.9,
        cmap: "magma",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 13.6,
        proj_vmax: 15.3,
        vol_window: [-10.3, -5.9],
    },
    FieldSpec {
        key: "OVII",
        label: "O VII",
        units: "cm^-3",
        kind: "density",
        vmin: -14.6,
        vmax: -4.4,
        cmap: "magma",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 15.1,
        proj_vmax: 16.9,
        vol_window: [-8.3, -4.4],
    },
    FieldSpec {
        key: "OVIII",
        label: "O VIII",
        units: "cm^-3",
        kind: "density",
        vmin: -14.6,
        vmax: -4.4,
        cmap: "magma",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 14.5,
        proj_vmax: 16.8,
        vol_window: [-8.3, -4.4],
    },
    FieldSpec {
        key: "Pth",
        label: "P_th / k_B",
        units: "K cm^-3",
        kind: "mass_weighted",
        vmin: -1.0,
        vmax: 7.0,
        cmap: "inferno",
        proj_kind: "weighted_mean",
        proj_weight: Some("rho"),
        proj_units: "K cm^-3",
        proj_vmin: 0.5,
        proj_vmax: 5.5,
        vol_window: [1.0, 6.0],
    },
    FieldSpec {
        key: "K",
        label: "K",
        units: "keV cm^2",
        kind: "mass_weighted",
        vmin: -1.0,
        vmax: 4.0,
        cmap: "viridis",
        proj_kind: "weighted_mean",
        proj_weight: Some("rho"),
        proj_units: "keV cm^2",
        proj_vmin: 0.0,
        proj_vmax: 3.5,
        vol_window: [0.5, 3.5],
    },
    FieldSpec {
        key: "Bmag",
        label: "|B|",
        units: "uG",
        kind: "mass_weighted",
        vmin: -3.0,
        vmax: 2.0,
        cmap: "magma",
        proj_kind: "weighted_mean",
        proj_weight: Some("nH"),
        proj_units: "uG",
        proj_vmin: -1.8,
        proj_vmax: 1.2,
        vol_window: [-1.5, 1.2],
    },
    FieldSpec {
        key: "PlasmaBeta",
        label: "Plasma beta",
        units: "Pth/PB",
        kind: "mass_weighted",
        vmin: -2.0,
        vmax: 5.5,
        cmap: "viridis",
        proj_kind: "weighted_mean",
        proj_weight: Some("nH"),
        proj_units: "Pth/PB",
        proj_vmin: -0.5,
        proj_vmax: 4.0,
        vol_window: [-0.5, 4.0],
    },
    FieldSpec {
        key: "ComptonY",
        label: "Compton-y",
        units: "kpc^-1",
        kind: "mass_weighted",
        vmin: -13.0,
        vmax: -4.5,
        cmap: "inferno",
        proj_kind: "weighted_mean",
        proj_weight: Some("nH"),
        proj_units: "kpc^-1",
        proj_vmin: -11.5,
        proj_vmax: -5.5,
        vol_window: [-11.5, -5.5],
    },
    FieldSpec {
        key: "Ksz",
        label: "kSZ",
        units: "cm^-3 km/s",
        kind: "mass_weighted",
        vmin: -4.0,
        vmax: 4.0,
        cmap: "tng_vel",
        proj_kind: "weighted_mean",
        proj_weight: Some("nH"),
        proj_units: "cm^-3 km/s",
        proj_vmin: -2.0,
        proj_vmax: 2.0,
        vol_window: [-2.0, 2.0],
    },
    FieldSpec {
        key: "H2",
        label: "H2",
        units: "cm^-3",
        kind: "density",
        vmin: -8.0,
        vmax: 1.5,
        cmap: "tng_ice",
        proj_kind: "column",
        proj_weight: None,
        proj_units: "cm^-2",
        proj_vmin: 17.5,
        proj_vmax: 22.5,
        vol_window: [-4.5, 1.0],
    },
    FieldSpec {
        key: "SFR",
        label: "SFR",
        units: "Msun yr^-1 kpc^-3",
        kind: "mass_weighted",
        vmin: -7.5,
        vmax: 0.5,
        cmap: "inferno",
        proj_kind: "weighted_mean",
        proj_weight: Some("nH"),
        proj_units: "Msun yr^-1 kpc^-3",
        proj_vmin: -6.0,
        proj_vmax: -0.5,
        vol_window: [-5.5, 0.0],
    },
];

fn field_spec_by_key(key: &str) -> Option<&'static FieldSpec> {
    GAS_FIELD_SPECS
        .iter()
        .find(|s| s.key.eq_ignore_ascii_case(key))
}

fn clamp_n(n: Option<usize>) -> usize {
    n.unwrap_or_else(default_local_viz_n).clamp(16, 256)
}

/// Deterministic cache version key for catalog-synthesized objects (high bit set so it never
/// collides with `AppState::snapshot_version` sequential IDs 1, 2, 3, ...).
fn object_cache_version(
    object_id: &str,
    scale: Option<&str>,
    suite: Option<&str>,
    box_size: Option<f64>,
) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let feed = |h: &mut u64, bytes: &[u8]| {
        for &b in bytes {
            *h ^= u64::from(b);
            *h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
        *h ^= 0xff;
        *h = h.wrapping_mul(0x0000_0100_0000_01b3);
    };
    feed(&mut h, object_id.trim().as_bytes());
    feed(&mut h, scale.map(str::trim).unwrap_or("").as_bytes());
    feed(&mut h, suite.map(str::trim).unwrap_or("").as_bytes());
    let bk = box_size
        .filter(|b| b.is_finite() && *b > 0.0)
        .unwrap_or(0.0);
    feed(&mut h, format!("{bk:.6}").as_bytes());
    h | (1u64 << 63)
}

fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Resolve the requested catalog object (without clobbering any open local HDF5 snapshot or
/// wiping `local_viz_cache`), or fall back to the active loaded local snapshot.
async fn ensure_active_snapshot(
    state: &AppState,
    q: &LocalVizQuery,
) -> Result<(Arc<crate::LoadedSnapshot>, u64), Box<Response>> {
    if let Some(bs) = q.box_size {
        if !bs.is_finite() || bs <= 0.0 {
            return Err(Box::new(crate::api_helpers::bad_request(format!(
                "Query parameter 'box_size' must be a finite positive number, got {bs}"
            ))));
        }
    }
    if q.n == Some(0) {
        return Err(Box::new(crate::api_helpers::bad_request(
            "Query parameter 'n' must be >= 1",
        )));
    }
    if let Some(oid) = q.object_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let ver = object_cache_version(oid, q.scale.as_deref(), q.suite.as_deref(), q.box_size);
        let entry = state
            .get_or_build_object_snapshot_async(
                oid,
                q.scale.as_deref(),
                q.suite.as_deref(),
                q.box_size,
            )
            .await
            .map_err(|e| Box::new(e.into_response()))?;
        return Ok((entry, ver));
    }

    if let Some(existing) = state.loaded.read().ok().and_then(|g| g.clone()) {
        let ver = if existing.version != 0 {
            existing.version
        } else {
            state.current_snapshot_version()
        };
        return Ok((existing, ver));
    }

    // Never a demo in its place: the page asks for the file the user opened, and draws the answer under that name.
    Err(Box::new(crate::NoData::Snapshot.into_response()))
}

/// `GET /api/local-viz/manifest_v2.json`
pub async fn manifest_v2_handler(
    State(state): State<AppState>,
    Query(q): Query<LocalVizQuery>,
) -> Response {
    let model = match crate::routes_spectra::resolve_ionization_model(q.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let (loaded, ver) = match ensure_active_snapshot(&state, &q).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let n = clamp_n(q.n);
    let stretch_mode = q
        .stretch
        .as_deref()
        .and_then(StretchMode::from_name)
        .unwrap_or(StretchMode::Manifest);
    let meta = &loaded.snapshot.meta;
    let half_l0 = (meta.view_extent_kpc() * 0.5).max(1.0);
    let raw_gas_bytes = n * n * n;
    let raw_star_bytes = 4 * n * n * n;

    let mut qparts: Vec<String> = Vec::with_capacity(8);
    qparts.push(format!("n={n}"));
    if stretch_mode != StretchMode::Manifest {
        qparts.push(format!("stretch={}", stretch_mode.as_str()));
    }
    // Always name the model: a cube URL cached by a browser before the default model changed
    // must not come back as the new default's cube.
    qparts.push(format!("model={}", model.id()));
    qparts.push(format!("v={ver}"));
    if let Some(oid) = q.object_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        qparts.push(format!("object_id={}", encode_query_component(oid)));
        if let Some(sc) = q.scale.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            qparts.push(format!("scale={}", encode_query_component(sc)));
        }
        if let Some(su) = q.suite.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            qparts.push(format!("suite={}", encode_query_component(su)));
        }
        if let Some(bs) = q.box_size.filter(|b| b.is_finite() && *b > 0.0) {
            qparts.push(format!("box_size={bs}"));
        }
    }
    let query_suffix = format!("?{}", qparts.join("&"));

    let level_obj = |half: f64, r_mask: Option<f64>| {
        serde_json::json!({
            "half_kpc": half,
            "n": n,
            "voxel_kpc": (2.0 * half) / (n as f64),
            "r_mask_kpc": r_mask,
        })
    };

    let mut levels_map = serde_json::Map::new();
    for (i, &frac) in MULTILEVEL_HALF_FRACTIONS.iter().enumerate() {
        let half = half_l0 * frac;
        let r_mask = if i == 0 { Some(half_l0) } else { None };
        levels_map.insert(format!("L{i}"), level_obj(half, r_mask));
    }
    for (i, &frac) in MULTILEVEL_HALF_FRACTIONS.iter().enumerate() {
        let half = half_l0 * frac;
        let r_mask = if i == 0 { Some(half_l0) } else { None };
        levels_map.insert(format!("S{i}"), level_obj(half, r_mask));
    }

    let mut gas_fields = serde_json::Map::new();
    for spec in GAS_FIELD_SPECS {
        if VolumeField::from_name(spec.key).is_some_and(|f| crate::api_helpers::need_field(&loaded.snapshot, f).is_err()) {
            continue;
        }
        let mut cubes = serde_json::Map::new();
        for i in 0..MULTILEVEL_HALF_FRACTIONS.len() {
            let lvl = format!("L{i}");
            cubes.insert(
                lvl.clone(),
                serde_json::json!({
                    "vmin": spec.vmin,
                    "vmax": spec.vmax,
                    "raw_bytes": raw_gas_bytes,
                    "gz": {
                        "path": format!("gas/{lvl}/{}.u8.gz{query_suffix}", spec.key)
                    }
                }),
            );
        }
        let mut proj = serde_json::json!({
            "kind": spec.proj_kind,
            "units": spec.proj_units,
            "vmin": spec.proj_vmin,
            "vmax": spec.proj_vmax
        });
        if let Some(w) = spec.proj_weight {
            proj["weight"] = serde_json::Value::String(w.to_string());
        }
        let sfr_estimate = VolumeField::from_name(spec.key).and_then(|f| f.sfr_estimate(&loaded.snapshot));
        let mut entry = serde_json::json!({
                "label": sfr_estimate.unwrap_or(spec.label),
                "units": spec.units,
                "kind": spec.kind,
                "encoding": "log10-u8",
                "vmin": spec.vmin,
                "vmax": spec.vmax,
                "cmap": spec.cmap,
                "proj": proj,
                "vol_window": spec.vol_window,
                "cubes": cubes
        });
        if let Some(note) = sfr_estimate {
            entry["sfr_estimate"] = note.into();
        }
        gas_fields.insert(spec.key.to_string(), entry);
    }

    // Data-driven linear velocity components vx, vy, vz and within-voxel velocity dispersions
    // sigvx, sigvy, sigvz (derived from snapshot velocities so cluster-scale halos are not clipped).
    let v_cap_kms = data_driven_velocity_cap_kms(&loaded.snapshot);
    for (vkey, comp) in [("vx", "x"), ("vy", "y"), ("vz", "z")] {
        let mut cubes = serde_json::Map::new();
        for i in 0..MULTILEVEL_HALF_FRACTIONS.len() {
            let lvl = format!("L{i}");
            cubes.insert(
                lvl.clone(),
                serde_json::json!({
                    "vmin": -v_cap_kms,
                    "vmax": v_cap_kms,
                    "raw_bytes": raw_gas_bytes,
                    "gz": {
                        "path": format!("gas/{lvl}/{vkey}.u8.gz{query_suffix}")
                    }
                }),
            );
        }
        gas_fields.insert(
            vkey.to_string(),
            serde_json::json!({
                "label": vkey,
                "units": "km/s",
                "kind": "velocity",
                "encoding": "linear",
                "component": comp,
                "frame": "disk",
                "vmin": -v_cap_kms,
                "vmax": v_cap_kms,
                "cmap": "tng_vel",
                "proj": {
                    "kind": "weighted_mean",
                    "weight": "rho",
                    "units": "km/s",
                    "vmin": -v_cap_kms,
                    "vmax": v_cap_kms
                },
                "cubes": cubes
            }),
        );
    }
    for (skey, comp) in [("sigvx", "x"), ("sigvy", "y"), ("sigvz", "z")] {
        let mut cubes = serde_json::Map::new();
        for i in 0..MULTILEVEL_HALF_FRACTIONS.len() {
            let lvl = format!("L{i}");
            cubes.insert(
                lvl.clone(),
                serde_json::json!({
                    "vmin": 0.0,
                    "vmax": v_cap_kms,
                    "raw_bytes": raw_gas_bytes,
                    "gz": {
                        "path": format!("gas/{lvl}/{skey}.u8.gz{query_suffix}")
                    }
                }),
            );
        }
        gas_fields.insert(
            skey.to_string(),
            serde_json::json!({
                "label": skey,
                "units": "km/s",
                "kind": "velocity_dispersion",
                "encoding": "linear",
                "component": comp,
                "frame": "disk",
                "vmin": 0.0,
                "vmax": v_cap_kms,
                "cmap": "inferno",
                "cubes": cubes
            }),
        );
    }

    // no levels is how the 3D view learns that an object has no stars
    let has_stars = crate::api_helpers::need_stars(&loaded.snapshot, 1).is_ok();
    let mut star_cubes = serde_json::Map::new();
    for (i, &(vmin, vmax)) in STARS_LEVEL_BOUNDS.iter().enumerate().filter(|_| has_stars) {
        let lvl = format!("S{i}");
        star_cubes.insert(
            lvl.clone(),
            serde_json::json!({
                "vmin": vmin,
                "vmax": vmax,
                "raw_bytes": raw_star_bytes,
                "gz": {
                    "path": format!("stars/{lvl}/gri.rgba.gz{query_suffix}")
                }
            }),
        );
    }

    let src_low = loaded.source.to_ascii_lowercase();
    let is_fits_grid = src_low.ends_with(".fits")
        || src_low.ends_with(".fit")
        || src_low.ends_with(".fts")
        || meta.name.contains("(FITS ");
    let is_catalog_synth = q
        .object_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    let num_cells = loaded.snapshot.len();
    let num_stars = loaded.snapshot.stars.as_ref().map_or(0, |s| s.len());
    let has_real_stars = num_stars > 0;
    let has_raw_particles = num_cells > 0 && !is_fits_grid && !is_catalog_synth;
    let default_grid_n = default_local_viz_n();

    let manifest = serde_json::json!({
        "schema": "tng50-viz/2",
        "created": "2026-11-24T00:00:00Z",
        "ionization_model": model.id(),
        "ionization_model_label": model.label(),
        "hi_source": loaded.snapshot.hi_source(),
        "cold_phase": loaded.snapshot.cold_phase(),
        "generator": {
            "deposit": "cgs-core.volume/2",
            "vizpack": "cgs-server.local_viz/2",
            "gas": "cgs-core.multilevel/2",
            "stars": "cgs-core.stars_gri/2",
            "snapshot_version": ver
        },
        "galaxy": {
            "sim": meta.format,
            "snapshot": 99,
            "redshift": meta.redshift,
            "subhalo_id": meta.name,
            "TNG_H": 0.6774,
            "center_kpc": meta.center_kpc,
            "R200c_kpc": meta.rvir_kpc.max(1.0),
            "Lhat": meta.lhat,
            "xhat": meta.xhat,
            "yhat": meta.yhat,
            "num_cells": num_cells,
            "num_stars": num_stars,
            "has_real_stars": has_real_stars,
            "grid_n": n,
            "default_grid_n": default_grid_n,
            "lod_levels": MULTILEVEL_HALF_FRACTIONS.len(),
            "is_fits_grid": is_fits_grid,
            "has_raw_particles": has_raw_particles
        },
        "frame": {
            "name": "disk",
            "origin": "galaxy.center_kpc",
            "units": "physical kpc",
            "rows": [
                meta.xhat,
                meta.yhat,
                meta.lhat
            ]
        },
        "order": "x-fastest: index = i + n*(j + n*k); voxel centre = -half_kpc + (i + 0.5) * voxel_kpc",
        "kernel": {
            "name": "cubic_spline",
            "support": "h",
            "h_gas": "2.0*(3*m/(4*pi*rho))**(1/3)",
            "h_min_voxels": 1.0,
            "h_min_voxels_gas": 2.0,
            "k_max": 16
        },
        "encoding": {
            "type": "log10-u8",
            "empty": 0,
            "q_min": 1,
            "q_max": 255
        },
        "formats": {
            "gz": {
                "level": 1
            }
        },
        "levels": levels_map,
        "gas": {
            "levels": ["L0", "L1", "L2", "L3", "L4"],
            "fields": gas_fields,
            "vectors": {
                "v": {
                    "components": ["vx", "vy", "vz"],
                    "units": "km/s",
                    "frame": "disk",
                    "V": v_cap_kms
                }
            }
        },
        "stars": {
            "levels": if has_stars { &["S0", "S1", "S2", "S3", "S4"][..] } else { &[] },
            "bands": ["i", "r", "g"],
            "display": {
                "Q": 8.0,
                "mu0": 21.5,
                "mu_zero": 36.57212566588,
                "balance": [1.0, 1.0, 1.0],
                "formula": "lupton2004"
            },
            "cubes": star_cubes
        },
        "luts": {
            "path": "luts/luts.json",
            "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
            "names": ["tng_dusk", "tng_ice", "tng_vel", "magma", "inferno", "viridis", "cividis", "grey"]
        }
    });

    // Compute representative log10(nH) stretch limits for manifest x-cgs-z1/z2 headers
    let (z1, z2) = compute_local_viz_stretch_bounds(
        &loaded.snapshot,
        VolumeField::NH,
        "nH",
        stretch_mode,
        model,
    )
    .unwrap_or((GAS_FIELD_SPECS[0].vmin as f32, GAS_FIELD_SPECS[0].vmax as f32));

    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        "x-cgs-stretch",
        HeaderValue::from_static(stretch_mode.as_str()),
    );
    let _ = HeaderValue::from_str(&format!("{z1:.6}")).map(|v| headers.insert("x-cgs-z1", v));
    let _ = HeaderValue::from_str(&format!("{z2:.6}")).map(|v| headers.insert("x-cgs-z2", v));
    (StatusCode::OK, headers, Json(manifest)).into_response()
}

fn gzip_fast(raw: &[u8]) -> Result<Vec<u8>, std::io::Error> {
    let mut enc = GzEncoder::new(Vec::with_capacity(raw.len() / 4), Compression::fast());
    enc.write_all(raw)?;
    enc.finish()
}

fn build_cache_field_key(
    canonical_key: &str,
    field: VolumeField,
    stretch: StretchMode,
    model: IonizationModel,
) -> String {
    let mut key = if stretch == StretchMode::Manifest {
        canonical_key.to_string()
    } else {
        format!("{canonical_key}:{}", stretch.as_str())
    };
    // The unsuffixed key has always meant a c17-fg11 cube; keep it so, whatever the default
    // model is, so a cube cached before the default changed is never served as c23-fg20.
    if matches!(field, VolumeField::Ion(_)) && model != IonizationModel::Cloudy17Fg11 {
        key.push_str(":model=");
        key.push_str(model.id());
    }
    key
}

fn compute_local_viz_stretch_bounds(
    snapshot: &GasSnapshot,
    field: VolumeField,
    canonical_key: &str,
    stretch: StretchMode,
    model: IonizationModel,
) -> Option<(f32, f32)> {
    if field == VolumeField::StarsGri {
        return None;
    }
    if field.is_linear_velocity() {
        let v_cap = data_driven_velocity_cap_kms(snapshot) as f32;
        return Some((-v_cap, v_cap));
    }
    if field.is_velocity_dispersion() {
        let v_cap = data_driven_velocity_cap_kms(snapshot) as f32;
        return Some((0.0, v_cap));
    }
    let manifest_bounds =
        field_spec_by_key(canonical_key).map(|spec| (spec.vmin as f32, spec.vmax as f32));
    if stretch == StretchMode::Manifest {
        return manifest_bounds;
    }
    let n_cells = snapshot.len();
    if n_cells == 0 {
        return manifest_bounds;
    }
    let max_samples = 200_000usize;
    let stride = (n_cells / max_samples).max(1);
    let mut values = Vec::with_capacity(n_cells.min(max_samples));
    if field == VolumeField::NH {
        for idx in (0..n_cells).step_by(stride) {
            let v = snapshot.nh_cm3[idx];
            if v.is_finite() && v > 0.0 {
                values.push(v.log10());
            }
        }
    } else {
        let z_red = snapshot.meta.redshift;
        let cloudy_lut = match field {
            VolumeField::Ion(ion) => Some(cgs_core::ionization::FixedRedshiftCloudyLut::new(
                z_red,
                model,
                &[ion],
            )),
            _ => None,
        };
        for idx in (0..n_cells).step_by(stride) {
            let lin = evaluate_cell_linear_snapshot_with_lut(
                field,
                snapshot,
                idx,
                z_red,
                cloudy_lut.as_ref(),
            );
            let val = if lin > 1e-55 && lin.is_finite() {
                lin.log10()
            } else {
                continue;
            };
            if val.is_finite() {
                values.push(val as f32);
            }
        }
    }
    if values.is_empty() {
        manifest_bounds
    } else {
        Some(compute_stretch_limits(&values, stretch, manifest_bounds))
    }
}

fn compute_single_level_gz(
    loaded: &crate::LoadedSnapshot,
    field: VolumeField,
    canonical_key: &str,
    n: usize,
    level_idx: usize,
    stretch: StretchMode,
    model: IonizationModel,
) -> Result<(CachedLocalVizLevel, f64), String> {
    let half_width_kpc = (loaded.snapshot.meta.view_extent_kpc() * 0.5).max(1.0);
    let is_stars = field == VolumeField::StarsGri;
    let is_vel = field.is_linear_velocity();
    let is_sig = field.is_velocity_dispersion();
    let effective_stretch = if is_stars || is_vel || is_sig {
        StretchMode::Manifest
    } else {
        stretch
    };
    let fixed_gas_bounds = if is_stars {
        None
    } else if is_vel {
        let v_cap = data_driven_velocity_cap_kms(&loaded.snapshot) as f32;
        Some((-v_cap, v_cap))
    } else if is_sig {
        let v_cap = data_driven_velocity_cap_kms(&loaded.snapshot) as f32;
        Some((0.0, v_cap))
    } else {
        field_spec_by_key(canonical_key).map(|spec| (spec.vmin as f32, spec.vmax as f32))
    };
    let global_stretch_bounds = if effective_stretch != StretchMode::Manifest {
        compute_local_viz_stretch_bounds(&loaded.snapshot, field, canonical_key, effective_stretch, model)
    } else {
        None
    };
    let fixed_star_bounds = if is_stars {
        Some(&STARS_LEVEL_BOUNDS)
    } else {
        None
    };

    let ml_req = MultilevelVolumeRequest {
        center_kpc: [0.0, 0.0, 0.0],
        half_width_kpc,
        resolution: n,
        field,
        redshift: None,
        model,
    };
    let (lvl, elapsed_ms) = voxelize_single_level_with_stretch_and_bounds(
        &loaded.snapshot,
        &loaded.index,
        &ml_req,
        level_idx,
        fixed_gas_bounds,
        fixed_star_bounds,
        effective_stretch,
        global_stretch_bounds,
    )
    .ok_or_else(|| format!("Invalid voxel level index {level_idx}"))?;
    let gz = Bytes::from(gzip_fast(&lvl.data).map_err(|e| format!("gzip error: {e}"))?);
    Ok((
        CachedLocalVizLevel {
            gz,
            z1: lvl.lo,
            z2: lvl.hi,
            stretch: effective_stretch,
        },
        elapsed_ms,
    ))
}

struct PrewarmGuard {
    state: AppState,
    key: LocalVizPrewarmKey,
}

impl Drop for PrewarmGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = self.state.local_viz_prewarming.lock() {
            set.remove(&self.key);
        }
    }
}

struct InflightGuard {
    inflight: LocalVizInflightLevels,
    key: LocalVizCacheKey,
    notify: Arc<Notify>,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        let mut map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&self.key);
        drop(map);
        self.notify.notify_waiters();
    }
}

enum InflightSlot {
    Leader(InflightGuard),
    Follower(std::pin::Pin<Box<tokio::sync::futures::OwnedNotified>>),
}

fn acquire_inflight_slot(
    inflight: &LocalVizInflightLevels,
    key: &LocalVizCacheKey,
) -> InflightSlot {
    let mut map = inflight.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = map.get(key) {
        // Pin and register the waiter while still holding `map` so a leader dropping
        // `InflightGuard` immediately after key lookup cannot lose our wakeup.
        let mut notified = Box::pin(Arc::clone(existing).notified_owned());
        notified.as_mut().enable();
        InflightSlot::Follower(notified)
    } else {
        let notify = Arc::new(Notify::new());
        map.insert(key.clone(), Arc::clone(&notify));
        InflightSlot::Leader(InflightGuard {
            inflight: Arc::clone(inflight),
            key: key.clone(),
            notify,
        })
    }
}

fn derived_query_for_level(
    loaded: &crate::LoadedSnapshot,
    field: VolumeField,
    cache_field_key: &str,
    n: usize,
    level_idx: usize,
) -> String {
    if field == VolumeField::StarsGri {
        let num_stars = loaded.snapshot.stars.as_ref().map_or(0, |s| s.len());
        format!(
            "local_viz|field={cache_field_key}|n={n}|lvl={level_idx}|box={:.4}|stars={num_stars}",
            loaded.snapshot.meta.view_extent_kpc()
        )
    } else {
        format!(
            "local_viz|field={cache_field_key}|n={n}|lvl={level_idx}|box={:.4}",
            loaded.snapshot.meta.view_extent_kpc()
        )
    }
}

/// Maximum number of concurrent background level-prewarm tasks allowed across the server.
/// Keeps speculative prewarming from flooding the Tokio blocking pool or exhausting RAM.
pub const MAX_CONCURRENT_LOCAL_VIZ_PREWARMS: usize = 2;

/// Spawn a deduplicated, concurrency-bounded background prewarm task for the remaining levels
/// (`L1..L4` or `S1,S2,S0,S3,S4`) so `L0` streams to the WebGL2 renderer immediately while finer
/// zoom levels + star cubes warm up in memory and in persistent `derived_cache` disk LRU without
/// duplicating work or saturating the Tokio blocking pool.
#[allow(clippy::too_many_arguments)]
fn maybe_spawn_prewarm_levels(
    state: &AppState,
    loaded: Arc<crate::LoadedSnapshot>,
    ver: u64,
    field: VolumeField,
    canonical_key: String,
    n: usize,
    stretch: StretchMode,
    model: IonizationModel,
) {
    let levels_order: &'static [usize] = if field == VolumeField::StarsGri {
        // viewPlan requests S1 first, then S2, then S0 (wide) / S3 / S4 (zoom)
        &[1, 2, 0, 3, 4]
    } else {
        &[1, 2, 3, 4]
    };
    let cache_field_key = build_cache_field_key(&canonical_key, field, stretch, model);
    let all_warm = state.local_viz_cache.read().ok().is_some_and(|cache| {
        levels_order
            .iter()
            .all(|&li| cache.contains_fresh(&(ver, cache_field_key.clone(), n, li)))
    });
    if !all_warm {
        // Prewarming is purely speculative: if all concurrency permits are already busy,
        // skip spawning another detached task rather than queuing unbounded work.
        let Ok(prewarm_permit) = Arc::clone(&state.local_viz_prewarm_sem).try_acquire_owned()
        else {
            return;
        };
        let prewarm_key: LocalVizPrewarmKey = (ver, cache_field_key.clone(), n);
        let should_spawn = state
            .local_viz_prewarming
            .lock()
            .ok()
            .is_some_and(|mut inflight| inflight.insert(prewarm_key.clone()));
        if should_spawn {
            let prewarm_gen = state.local_viz_prewarm_gen.load(Ordering::Acquire);
            let state_bg = state.clone();
            let loaded_bg = Arc::clone(&loaded);
            let canonical_bg = canonical_key.clone();
            tokio::spawn(async move {
                let _permit = prewarm_permit;
                let _guard = PrewarmGuard {
                    state: state_bg.clone(),
                    key: prewarm_key,
                };
                let is_local_snapshot = (ver & (1u64 << 63)) == 0;
                for &li in levels_order {
                    if state_bg.local_viz_prewarm_gen.load(Ordering::Acquire) != prewarm_gen {
                        break;
                    }
                    if is_local_snapshot && state_bg.current_snapshot_version() != ver {
                        break;
                    }
                    let level_key = (ver, cache_field_key.clone(), n, li);
                    let already_cached = state_bg
                        .local_viz_cache
                        .read()
                        .ok()
                        .is_some_and(|c| c.contains_fresh(&level_key));
                    if already_cached {
                        continue;
                    }
                    // Skip if an active HTTP request is already computing this exact level
                    let inflight_guard = {
                        let Ok(mut map) = state_bg.local_viz_inflight.lock() else {
                            continue;
                        };
                        if map.contains_key(&level_key) {
                            continue;
                        }
                        let notify = Arc::new(Notify::new());
                        map.insert(level_key.clone(), Arc::clone(&notify));
                        InflightGuard {
                            inflight: Arc::clone(&state_bg.local_viz_inflight),
                            key: level_key.clone(),
                            notify,
                        }
                    };

                    // Check persistent derived disk LRU cache and compute inside spawn_blocking
                    // so multi-MB disk reads never block Tokio async worker threads.
                    let loaded_w = Arc::clone(&loaded_bg);
                    let canonical_w = canonical_bg.clone();
                    let cache_field_key_w = cache_field_key.clone();
                    let derived_cache_w = Arc::clone(&state_bg.derived_cache);
                    let counters_w = state_bg.counters.clone();
                    let computed = tokio::task::spawn_blocking(move || {
                        let derived_query = derived_query_for_level(
                            &loaded_w,
                            field,
                            &cache_field_key_w,
                            n,
                            li,
                        );
                        let derived_key =
                            AppState::derived_cache_key_for_snapshot(&loaded_w, &derived_query);
                        if let Some(raw_disk) = derived_cache_w.get(&derived_key) {
                            if let Some(decoded) = decode_derived_level(&raw_disk, stretch) {
                                return Ok::<CachedLocalVizLevel, String>(decoded);
                            }
                        }
                        let (entry, elapsed_ms) = compute_single_level_gz(
                            &loaded_w,
                            field,
                            &canonical_w,
                            n,
                            li,
                            stretch,
                            model,
                        )?;
                        let blob = encode_derived_level(&entry);
                        let _ = derived_cache_w.put(&derived_key, &blob);
                        counters_w.set_last_voxelize_ms(elapsed_ms);
                        counters_w.add_voxelizations(1);
                        Ok::<CachedLocalVizLevel, String>(entry)
                    })
                    .await;

                    if let Ok(Ok(entry)) = computed {
                        let gen_valid =
                            state_bg.local_viz_prewarm_gen.load(Ordering::Acquire) == prewarm_gen;
                        if gen_valid
                            && (!is_local_snapshot || state_bg.current_snapshot_version() == ver)
                        {
                            let byte_size = entry.gz.len();
                            let entry_arc = Arc::new(entry);
                            if let Ok(mut cache) = state_bg.local_viz_cache.write() {
                                let evicted = cache.insert(level_key, entry_arc, byte_size);
                                if evicted > 0 {
                                    state_bg.add_local_viz_evictions(evicted as u64);
                                }
                            }
                        }
                    }
                    drop(inflight_guard);
                }
            });
        }
    }
}

const DERIVED_VIZ_MAGIC: &[u8; 4] = b"CGDV";

fn encode_derived_level(entry: &CachedLocalVizLevel) -> Vec<u8> {
    let mut out = Vec::with_capacity(12 + entry.gz.len());
    out.extend_from_slice(DERIVED_VIZ_MAGIC);
    out.extend_from_slice(&entry.z1.to_le_bytes());
    out.extend_from_slice(&entry.z2.to_le_bytes());
    out.extend_from_slice(&entry.gz);
    out
}

fn decode_derived_level(raw: &[u8], stretch: StretchMode) -> Option<CachedLocalVizLevel> {
    if raw.len() < 13 || &raw[0..4] != DERIVED_VIZ_MAGIC {
        return None;
    }
    let z1 = f32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]);
    let z2 = f32::from_le_bytes([raw[8], raw[9], raw[10], raw[11]]);
    Some(CachedLocalVizLevel {
        gz: Bytes::copy_from_slice(&raw[12..]),
        z1,
        z2,
        stretch,
    })
}

fn should_trigger_prewarm(field: VolumeField, level_idx: usize) -> bool {
    level_idx == 0 || (field == VolumeField::StarsGri && level_idx == 1)
}

#[allow(clippy::too_many_arguments)]
async fn get_or_compute_cached_level(
    state: &AppState,
    loaded: Arc<crate::LoadedSnapshot>,
    ver: u64,
    field: VolumeField,
    canonical_key: String,
    n: usize,
    level_idx: usize,
    stretch: StretchMode,
    model: IonizationModel,
) -> Result<(Arc<CachedLocalVizLevel>, &'static str), Box<Response>> {
    crate::api_helpers::need_field(&loaded.snapshot, field).map_err(|e| Box::new(e.into_response()))?;
    let loaded = if field == VolumeField::StarsGri {
        crate::star_hsml::ensure(state, loaded).await?
    } else {
        loaded
    };
    let cache_field_key = build_cache_field_key(&canonical_key, field, stretch, model);
    let cache_key: LocalVizCacheKey = (ver, cache_field_key.clone(), n, level_idx);

    loop {
        let (hit, expired_evicted) =
            crate::cache::lookup_rwlock_cache(&state.local_viz_cache, &cache_key);
        if expired_evicted > 0 {
            state.add_local_viz_evictions(expired_evicted as u64);
        }
        if let Some(entry) = hit {
            state.inc_local_viz_hit();
            if should_trigger_prewarm(field, level_idx) {
                maybe_spawn_prewarm_levels(state, loaded, ver, field, canonical_key, n, stretch, model);
            }
            return Ok((entry, "HIT"));
        }

        // Single-flight coalescing: if a prewarm or sibling request is already computing this
        // exact `(ver, field, n, level_idx)` cube, await its completion instead of duplicating CPU.
        let _inflight_guard = match acquire_inflight_slot(&state.local_viz_inflight, &cache_key) {
            InflightSlot::Follower(notified) => {
                notified.await;
                continue;
            }
            InflightSlot::Leader(guard) => guard,
        };

        // Re-check in-memory cache in case a sibling populated it right before we took the slot
        let (hit, expired_evicted) =
            crate::cache::lookup_rwlock_cache(&state.local_viz_cache, &cache_key);
        if expired_evicted > 0 {
            state.add_local_viz_evictions(expired_evicted as u64);
        }
        if let Some(entry) = hit {
            state.inc_local_viz_hit();
            if should_trigger_prewarm(field, level_idx) {
                maybe_spawn_prewarm_levels(state, loaded, ver, field, canonical_key, n, stretch, model);
            }
            return Ok((entry, "HIT"));
        }

        // Check persistent derived disk LRU cache (<cache_dir>/derived/) and fall back to
        // voxelization inside a single `spawn_blocking` task so multi-MB disk reads never block
        // Tokio async worker threads.
        let loaded_for_worker = Arc::clone(&loaded);
        let counters = state.counters.clone();
        let key_for_worker = canonical_key.clone();
        let cache_field_key_w = cache_field_key.clone();
        let derived_cache = Arc::clone(&state.derived_cache);

        let computed = tokio::task::spawn_blocking(
            move || -> Result<(CachedLocalVizLevel, bool), String> {
                let derived_query = derived_query_for_level(
                    &loaded_for_worker,
                    field,
                    &cache_field_key_w,
                    n,
                    level_idx,
                );
                let derived_key =
                    AppState::derived_cache_key_for_snapshot(&loaded_for_worker, &derived_query);
                if let Some(raw_disk) = derived_cache.get(&derived_key) {
                    if let Some(decoded) = decode_derived_level(&raw_disk, stretch) {
                        return Ok((decoded, true));
                    }
                }
                let (entry, elapsed_ms) = compute_single_level_gz(
                    &loaded_for_worker,
                    field,
                    &key_for_worker,
                    n,
                    level_idx,
                    stretch,
                    model,
                )?;
                let blob = encode_derived_level(&entry);
                let _ = derived_cache.put(&derived_key, &blob);
                counters.set_last_voxelize_ms(elapsed_ms);
                counters.add_voxelizations(1);
                Ok((entry, false))
            },
        )
        .await;

        let (entry, cache_status) = match computed {
            Ok(Ok((e, true))) => {
                state.inc_disk_cache_hit();
                (Arc::new(e), "DISK-HIT")
            }
            Ok(Ok((e, false))) => {
                state.inc_local_viz_miss();
                (Arc::new(e), "MISS")
            }
            Ok(Err(msg)) => {
                return Err(Box::new(
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": msg })),
                    )
                        .into_response(),
                ));
            }
            Err(e) => {
                return Err(Box::new(
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": format!("local-viz worker failed: {e}") })),
                    )
                        .into_response(),
                ));
            }
        };

        let byte_size = entry.gz.len();
        if let Ok(mut guard) = state.local_viz_cache.write() {
            let evicted = guard.insert(cache_key, Arc::clone(&entry), byte_size);
            if evicted > 0 {
                state.add_local_viz_evictions(evicted as u64);
            }
        }

        if should_trigger_prewarm(field, level_idx) {
            maybe_spawn_prewarm_levels(state, loaded, ver, field, canonical_key, n, stretch, model);
        }

        return Ok((entry, cache_status));
    }
}

/// `GET /api/local-viz/gas/{level}/{file}` (e.g. `gas/L0/nH.u8.gz` .. `gas/L4/nH.u8.gz`)
pub async fn gas_cube_handler(
    State(state): State<AppState>,
    AxumPath((level, file)): AxumPath<(String, String)>,
    Query(q): Query<LocalVizQuery>,
) -> Response {
    let model = match crate::routes_spectra::resolve_ionization_model(q.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let level_idx = match level.as_str() {
        "L0" => 0usize,
        "L1" => 1usize,
        "L2" => 2usize,
        "L3" => 3usize,
        "L4" => 4usize,
        _ => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({
                    "error": format!(
                        "Unknown gas level '{}'",
                        crate::api_helpers::truncate_error_value(&level, 64)
                    )
                })),
            )
                .into_response();
        }
    };

    let field_raw = file
        .strip_suffix(".u8.gz")
        .or_else(|| file.strip_suffix(".gz"))
        .unwrap_or(&file);
    let field_name = field_raw.split('.').next().unwrap_or(field_raw);

    let Some(field) = VolumeField::from_name(field_name) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown gas field '{}'",
                    crate::api_helpers::truncate_error_value(field_name, 64)
                )
            })),
        )
            .into_response();
    };

    let (loaded, ver) = match ensure_active_snapshot(&state, &q).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let hi_source = loaded.snapshot.hi_source();
    let cold_phase = loaded.snapshot.cold_phase();
    let sfr_estimate = field.sfr_estimate(&loaded.snapshot);
    let n = clamp_n(q.n);
    let requested_stretch = q
        .stretch
        .as_deref()
        .and_then(StretchMode::from_name)
        .unwrap_or(StretchMode::Manifest);
    let stretch_mode = if field == VolumeField::StarsGri || field.is_linear_encoding() {
        StretchMode::Manifest
    } else {
        requested_stretch
    };
    let canonical = field_spec_by_key(field_name)
        .map(|s| s.key.to_string())
        .unwrap_or_else(|| field.canonical_name());

    let (level_entry, cache_status) = match get_or_compute_cached_level(
        &state,
        loaded,
        ver,
        field,
        canonical,
        n,
        level_idx,
        stretch_mode,
        model,
    )
    .await
    {
        Ok(l) => l,
        Err(resp) => return *resp,
    };

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert("x-cgs-precompressed", HeaderValue::from_static("1"));
    headers.insert("x-cgs-cache", HeaderValue::from_static(cache_status));
    headers.insert(
        "x-cgs-stretch",
        HeaderValue::from_static(level_entry.stretch.as_str()),
    );
    headers.insert(
        "x-cgs-ionization-model",
        HeaderValue::from_static(model.id()),
    );
    headers.insert("x-cgs-hi-source", HeaderValue::from_static(hi_source));
    let _ = HeaderValue::from_str(&cold_phase).map(|v| headers.insert("x-cgs-cold-phase", v));
    crate::api_helpers::insert_sfr_estimate(&mut headers, sfr_estimate);
    let _ = HeaderValue::from_str(&format!("{:.6}", level_entry.z1))
        .map(|v| headers.insert("x-cgs-z1", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", level_entry.z2))
        .map(|v| headers.insert("x-cgs-z2", v));
    (StatusCode::OK, headers, level_entry.gz.clone()).into_response()
}

/// `GET /api/local-viz/stars/{level}/{file}` (e.g. `stars/S0/gri.rgba.gz` .. `stars/S4/gri.rgba.gz`)
pub async fn stars_cube_handler(
    State(state): State<AppState>,
    AxumPath((level, file)): AxumPath<(String, String)>,
    Query(q): Query<LocalVizQuery>,
) -> Response {
    let level_idx = match level.as_str() {
        "S0" => 0usize,
        "S1" => 1usize,
        "S2" => 2usize,
        "S3" => 3usize,
        "S4" => 4usize,
        _ => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({
                    "error": format!(
                        "Unknown star level '{}'",
                        crate::api_helpers::truncate_error_value(&level, 64)
                    )
                })),
            )
                .into_response();
        }
    };

    if !file.starts_with("gri") {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown star cube '{}'",
                    crate::api_helpers::truncate_error_value(&file, 64)
                )
            })),
        )
            .into_response();
    }

    let (loaded, ver) = match ensure_active_snapshot(&state, &q).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let n = clamp_n(q.n);
    let (level_entry, cache_status) = match get_or_compute_cached_level(
        &state,
        loaded,
        ver,
        VolumeField::StarsGri,
        "stars_gri".to_string(),
        n,
        level_idx,
        StretchMode::Manifest,
        IonizationModel::default(),
    )
    .await
    {
        Ok(l) => l,
        Err(resp) => return *resp,
    };

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert("x-cgs-precompressed", HeaderValue::from_static("1"));
    headers.insert("x-cgs-cache", HeaderValue::from_static(cache_status));
    (StatusCode::OK, headers, level_entry.gz.clone()).into_response()
}

/// Serve `/api/local-viz/luts/luts.json`, `cloudy_emissivity_z0.bin`, and `cloudy_emissivity_meta.json`
/// directly from the bundled `portals/cgm/data/` assets.
pub async fn luts_json_handler(State(state): State<AppState>) -> Response {
    serve_cgm_data_file(&state, "luts/luts.json", "application/json").await
}

pub async fn cloudy_bin_handler(State(state): State<AppState>) -> Response {
    serve_cgm_data_file(
        &state,
        "cloudy_emissivity_z0.bin",
        "application/octet-stream",
    )
    .await
}

pub async fn cloudy_meta_handler(State(state): State<AppState>) -> Response {
    serve_cgm_data_file(&state, "cloudy_emissivity_meta.json", "application/json").await
}

async fn serve_cgm_data_file(
    state: &AppState,
    rel: &str,
    content_type: &'static str,
) -> Response {
    let path = state.portals_dir.join("cgm").join("data").join(rel);
    match tokio::fs::File::open(&path).await {
        Ok(file) => {
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=3600"),
            );
            if let Ok(meta) = file.metadata().await {
                if let Ok(len_val) = HeaderValue::from_str(&meta.len().to_string()) {
                    headers.insert(header::CONTENT_LENGTH, len_val);
                }
            }
            let stream = tokio_util::io::ReaderStream::with_capacity(file, 64 * 1024);
            (StatusCode::OK, headers, axum::body::Body::from_stream(stream)).into_response()
        }
        Err(_) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Asset not found: {rel}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_default_local_viz_n_in_valid_range() {
        let n = default_local_viz_n();
        assert!((16..=256).contains(&n));
        assert_eq!(clamp_n(Some(128)), 128);
        assert_eq!(clamp_n(Some(256)), 256);
        assert_eq!(clamp_n(Some(512)), 256);
        assert_eq!(clamp_n(Some(8)), 16);
    }

    #[test]
    fn test_should_trigger_prewarm_levels() {
        assert!(should_trigger_prewarm(VolumeField::NH, 0));
        assert!(!should_trigger_prewarm(VolumeField::NH, 1));
        assert!(should_trigger_prewarm(VolumeField::StarsGri, 0));
        assert!(should_trigger_prewarm(VolumeField::StarsGri, 1));
        assert!(!should_trigger_prewarm(VolumeField::StarsGri, 2));
    }

    #[tokio::test]
    async fn test_local_viz_prewarm_isolated_across_concurrent_app_states() {
        use std::time::Instant;

        let pid = std::process::id();
        let tmp_a = std::env::temp_dir().join(format!("cgs_local_viz_iso_a_{pid}"));
        let tmp_b = std::env::temp_dir().join(format!("cgs_local_viz_iso_b_{pid}"));
        let _ = std::fs::remove_dir_all(&tmp_a);
        let _ = std::fs::remove_dir_all(&tmp_b);

        let state_a = AppState::new("ui/dist", &tmp_a);
        let state_b = AppState::new("ui/dist", &tmp_b);

        let snap_a = GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
        let snap_b = GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
        let _ = state_a.load_snapshot_blocking(snap_a, "demo-cgm".to_string());
        let _ = state_b.load_snapshot_blocking(snap_b, "demo-cgm".to_string());

        let ver_a = state_a.current_snapshot_version();
        let ver_b = state_b.current_snapshot_version();
        assert_eq!(ver_a, ver_b, "Both fresh AppState instances should share the same snapshot_version");
        let ver = ver_a;

        // 1. Deterministically hold (ver, "nH", 16, 1..5) in-flight on state_a.
        // With a process-global inflight map, state_b's prewarm would skip all four levels
        // and never populate state_b.local_viz_cache.
        {
            let mut inflight_a = state_a.local_viz_inflight.lock().unwrap();
            for li in 1..5 {
                inflight_a.insert((ver, "nH".to_string(), 16, li), Arc::new(Notify::new()));
            }
        }

        let loaded_b = state_b.loaded.read().unwrap().as_ref().cloned().unwrap();
        let res_b = get_or_compute_cached_level(
            &state_b,
            loaded_b,
            ver,
            VolumeField::NH,
            "nH".to_string(),
            16,
            0,
            StretchMode::Manifest,
            IonizationModel::default(),
        )
        .await;
        assert!(res_b.is_ok(), "state_b L0 computation should succeed");

        let deadline = Instant::now() + Duration::from_secs(15);
        let b_warm = loop {
            let warm = {
                let cache = state_b.local_viz_cache.read().unwrap();
                (1..5).all(|li| cache.contains_fresh(&(ver, "nH".to_string(), 16, li)))
            };
            if warm || Instant::now() >= deadline {
                break warm;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        };
        assert!(
            b_warm,
            "state_b background prewarm must populate L1..L4 even while state_a holds identical inflight keys"
        );

        // 2. Release state_a's synthetic holds and run state_a + a third concurrent AppState
        // simultaneously on the exact same (ver, "nH", 16) key.
        state_a.local_viz_inflight.lock().unwrap().clear();

        let tmp_c = std::env::temp_dir().join(format!("cgs_local_viz_iso_c_{pid}"));
        let _ = std::fs::remove_dir_all(&tmp_c);
        let state_c = AppState::new("ui/dist", &tmp_c);
        let snap_c = GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
        let _ = state_c.load_snapshot_blocking(snap_c, "demo-cgm".to_string());
        assert_eq!(state_c.current_snapshot_version(), ver);

        let loaded_a = state_a.loaded.read().unwrap().as_ref().cloned().unwrap();
        let loaded_c = state_c.loaded.read().unwrap().as_ref().cloned().unwrap();
        let (res_a, res_c) = tokio::join!(
            get_or_compute_cached_level(
                &state_a,
                loaded_a,
                ver,
                VolumeField::NH,
                "nH".to_string(),
                16,
                0,
                StretchMode::Manifest,
                IonizationModel::default(),
            ),
            get_or_compute_cached_level(
                &state_c,
                loaded_c,
                ver,
                VolumeField::NH,
                "nH".to_string(),
                16,
                0,
                StretchMode::Manifest,
                IonizationModel::default(),
            ),
        );
        assert!(res_a.is_ok(), "state_a L0 computation should succeed");
        assert!(res_c.is_ok(), "state_c L0 computation should succeed");

        let deadline = Instant::now() + Duration::from_secs(15);
        let both_warm = loop {
            let a_ok = {
                let cache = state_a.local_viz_cache.read().unwrap();
                (1..5).all(|li| cache.contains_fresh(&(ver, "nH".to_string(), 16, li)))
            };
            let c_ok = {
                let cache = state_c.local_viz_cache.read().unwrap();
                (1..5).all(|li| cache.contains_fresh(&(ver, "nH".to_string(), 16, li)))
            };
            if (a_ok && c_ok) || Instant::now() >= deadline {
                break a_ok && c_ok;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        };
        assert!(
            both_warm,
            "Concurrent AppState instances with identical (ver, field, n) must both prewarm L1..L4"
        );

        let _ = std::fs::remove_dir_all(&tmp_a);
        let _ = std::fs::remove_dir_all(&tmp_b);
        let _ = std::fs::remove_dir_all(&tmp_c);
    }

    #[tokio::test]
    async fn test_inflight_follower_does_not_hang_when_leader_drops_immediately() {
        let inflight = new_local_viz_inflight();
        let key: LocalVizCacheKey = (42, "nH".to_string(), 16, 0);

        let leader_guard = match acquire_inflight_slot(&inflight, &key) {
            InflightSlot::Leader(guard) => guard,
            InflightSlot::Follower(_) => panic!("first caller must become leader"),
        };

        let follower_a = match acquire_inflight_slot(&inflight, &key) {
            InflightSlot::Follower(notified) => notified,
            InflightSlot::Leader(_) => panic!("second caller must become follower"),
        };
        let follower_b = match acquire_inflight_slot(&inflight, &key) {
            InflightSlot::Follower(notified) => notified,
            InflightSlot::Leader(_) => panic!("third caller must become follower"),
        };

        // Drop the leader's InflightGuard immediately after followers looked up the key
        // and released the lock, BEFORE either follower polls its `notified` future.
        drop(leader_guard);

        tokio::time::timeout(Duration::from_secs(60), async {
            follower_a.await;
            follower_b.await;
        })
        .await
        .expect("followers must not deadlock when leader drops InflightGuard before await");

        assert!(inflight.lock().unwrap().is_empty());
        assert!(matches!(
            acquire_inflight_slot(&inflight, &key),
            InflightSlot::Leader(_)
        ));
    }

    #[test]
    fn test_cached_local_viz_level_gz_clone_is_zero_copy() {
        let payload = vec![0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4, 5, 6, 7, 8];
        let level = CachedLocalVizLevel {
            gz: Bytes::from(payload.clone()),
            z1: -3.5,
            z2: 1.5,
            stretch: StretchMode::Manifest,
        };
        let cloned_bytes = level.gz.clone();
        assert_eq!(cloned_bytes.as_ref(), payload.as_slice());
        // Bytes::clone increments the atomic refcount without copying the underlying buffer
        assert_eq!(
            level.gz.as_ptr(),
            cloned_bytes.as_ptr(),
            "CachedLocalVizLevel::gz clone must be O(1) zero-copy Bytes refcount share"
        );

        let encoded = encode_derived_level(&level);
        let decoded = decode_derived_level(&encoded, StretchMode::Manifest)
            .expect("round-trip decode_derived_level");
        assert_eq!(decoded.gz.as_ref(), payload.as_slice());
        assert_eq!(decoded.z1, level.z1);
        assert_eq!(decoded.z2, level.z2);
    }

    #[tokio::test]
    async fn ensure_active_snapshot_version_is_pinned_and_cold_start_does_not_rewipe_cache() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-local-viz-ver-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let state = AppState::new(tmp.clone(), tmp.join("cache"));

        // 1. Cold-start race: set_loaded_snapshot_if_empty installs only once and never wipes
        //    local_viz_cache on a losing concurrent caller.
        let snap1 = GasSnapshot::generate_for_object("cgm-a", Some("CGM"), None, Some(200.0), 128);
        let idx1 = cgs_core::SpatialIndex::build(&snap1);
        let cand1 = Arc::new(crate::LoadedSnapshot {
            snapshot: snap1,
            index: idx1,
            source: "cold-1".to_string(),
            version: 0,
        });
        let (first_active, v1) = state.set_loaded_snapshot_if_empty(cand1);
        assert_eq!(first_active.version, v1);
        assert!(v1 > 1);

        // Insert a dummy entry into local_viz_cache to prove a losing cold-start does not wipe it.
        {
            let mut cache = state.local_viz_cache.write().unwrap();
            cache.insert(
                (v1, "rho".to_string(), 16, 0),
                Arc::new(CachedLocalVizLevel {
                    gz: Bytes::from_static(b"dummy"),
                    z1: 0.0,
                    z2: 1.0,
                    stretch: StretchMode::Manifest,
                }),
                64,
            );
        }

        let snap2 = GasSnapshot::generate_for_object("cgm-b", Some("CGM"), None, Some(200.0), 128);
        let idx2 = cgs_core::SpatialIndex::build(&snap2);
        let cand2 = Arc::new(crate::LoadedSnapshot {
            snapshot: snap2,
            index: idx2,
            source: "cold-2".to_string(),
            version: 0,
        });
        let (second_active, v2_same) = state.set_loaded_snapshot_if_empty(cand2);
        assert!(Arc::ptr_eq(&first_active, &second_active));
        assert_eq!(v2_same, v1);
        assert_eq!(
            state.local_viz_cache.read().unwrap().len(),
            1,
            "losing cold-start must not wipe local_viz_cache"
        );

        // 2. Torn-read immunity: swapping in a new snapshot bumps state.snapshot_version to v_new,
        //    but the previously read Arc<LoadedSnapshot> keeps its immutable `version == v1`.
        let snap3 = GasSnapshot::generate_for_object("cgm-c", Some("CGM"), None, Some(200.0), 128);
        let _ = state.load_snapshot_blocking(snap3, "swap-3".to_string());
        let v_new = state.current_snapshot_version();
        assert!(v_new > v1);
        assert_eq!(first_active.version, v1, "old snapshot must retain its original version");

        let empty_query = LocalVizQuery {
            n: None,
            object_id: None,
            scale: None,
            suite: None,
            box_size: None,
            stretch: None,
            model: None,
        };
        let (active_after, active_ver) =
            ensure_active_snapshot(&state, &empty_query).await.unwrap();
        assert_eq!(active_ver, v_new);
        assert_eq!(active_after.version, v_new);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// After a restart the page still names the file it had open. The answer must be "nothing is open", not a demo galaxy.
    #[tokio::test]
    async fn no_open_snapshot_is_an_error_never_a_demo() {
        let tmp = crate::test_temp::unique_test_dir("cgs-local-viz-none-open");
        let state = AppState::new("ui/dist", &tmp);
        let empty: LocalVizQuery = serde_json::from_value(serde_json::json!({})).unwrap();
        let resp = manifest_v2_handler(State(state.clone()), Query(empty)).await;
        assert_eq!(resp.status(), StatusCode::CONFLICT);
        assert!(state.loaded.read().unwrap().is_none(), "nor is one left behind as the opened snapshot");
    }

    #[tokio::test]
    async fn prewarm_respects_concurrency_cap_and_generation_invalidation() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-prewarm-cap-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let state = AppState::new("ui/dist", &tmp);

        let snap = GasSnapshot::generate_for_object("cgm-cap", Some("CGM"), None, Some(200.0), 64);
        let idx = cgs_core::SpatialIndex::build(&snap);
        let loaded = Arc::new(crate::LoadedSnapshot {
            snapshot: snap,
            index: idx,
            source: "cap-test".to_string(),
            version: 1,
        });

        // Exhaust all prewarm permits -> speculative prewarm must be skipped cleanly.
        let mut held_permits = Vec::new();
        for _ in 0..MAX_CONCURRENT_LOCAL_VIZ_PREWARMS {
            held_permits.push(
                Arc::clone(&state.local_viz_prewarm_sem)
                    .try_acquire_owned()
                    .expect("permit should be available"),
            );
        }

        let catalog_ver = (1u64 << 63) | 42;
        maybe_spawn_prewarm_levels(
            &state,
            Arc::clone(&loaded),
            catalog_ver,
            VolumeField::NH,
            "nH".to_string(),
            16,
            StretchMode::Manifest,
            IonizationModel::default(),
        );
        assert!(
            state.local_viz_prewarming.lock().unwrap().is_empty(),
            "prewarm must not queue or spawn when concurrency semaphore is saturated"
        );

        // Clearing caches bumps `local_viz_prewarm_gen` so even catalog/object prewarms are invalidated.
        let gen_before = state.local_viz_prewarm_gen.load(Ordering::Acquire);
        let _ = state.load_snapshot_blocking(loaded.snapshot.clone(), "invalidate".to_string());
        let gen_after = state.local_viz_prewarm_gen.load(Ordering::Acquire);
        assert!(
            gen_after > gen_before,
            "snapshot change must bump local_viz_prewarm_gen to invalidate catalog prewarms"
        );

        drop(held_permits);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn set_loaded_snapshot_if_empty_does_not_clobber_mid_recenter_detach() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-recenter-detach-guard-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let state = AppState::new("ui/dist", &tmp);

        let user_snap = GasSnapshot::generate_for_object("user-hdf5", Some("CGM"), None, Some(200.0), 64);
        let _ = state.load_snapshot_blocking(user_snap, "user-hdf5".to_string());
        let ver_before = state.current_snapshot_version();
        assert!(ver_before > 0);

        // Simulate `recenter_loaded_snapshot_if_version` detaching the snapshot out of `state.loaded`.
        let detached = state.loaded.write().unwrap().take();
        assert!(detached.is_some());
        assert!(state.loaded.read().unwrap().is_none());

        // A concurrent cold-start fallback (`demo-cgm`) must NOT install into `state.loaded`
        // or bump `snapshot_version` while a previously-loaded snapshot is detached.
        let demo_snap = GasSnapshot::generate_for_object("demo-cgm", Some("CGM"), None, Some(200.0), 32);
        let demo_idx = cgs_core::SpatialIndex::build(&demo_snap);
        let demo_candidate = Arc::new(crate::LoadedSnapshot {
            snapshot: demo_snap,
            index: demo_idx,
            source: "demo-cgm".to_string(),
            version: 0,
        });
        let (_returned, ver) = state.set_loaded_snapshot_if_empty(demo_candidate);
        assert_eq!(ver, 0, "mid-recenter fallback must not claim a snapshot version");
        assert!(
            state.loaded.read().unwrap().is_none(),
            "cold-start fallback must not clobber detached snapshot slot during recenter"
        );
        assert_eq!(
            state.current_snapshot_version(),
            ver_before,
            "snapshot_version must remain untouched so recenter CAS succeeds"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn serve_cgm_data_file_streams_asset_with_content_length_and_404s_missing() {
        use http_body_util::BodyExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-local-viz-stream-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let data_dir = tmp.join("portals").join("cgm").join("data");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::write(data_dir.join("meta.json"), br#"{"ok":true}"#).unwrap();

        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        state.portals_dir = tmp.join("portals");

        let ok_resp = serve_cgm_data_file(&state, "meta.json", "application/json").await;
        assert_eq!(ok_resp.status(), StatusCode::OK);
        assert_eq!(
            ok_resp.headers().get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()),
            Some("11")
        );
        let body = ok_resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], br#"{"ok":true}"#);

        let missing_resp = serve_cgm_data_file(&state, "missing.json", "application/json").await;
        assert_eq!(missing_resp.status(), StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn local_viz_manifest_and_gas_cube_honour_selected_cloudy_model() {
        use http_body_util::BodyExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-local-viz-model-parity-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let state = AppState::new("ui/dist", &tmp);
        let snap = GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
        let _ = state.load_snapshot_blocking(snap, "demo-cgm".to_string());

        // 1. manifest_v2 propagates model=c23-fg20 into cube URLs and reports ionization_model
        let m23 = manifest_v2_handler(
            State(state.clone()),
            Query(LocalVizQuery {
                n: Some(16),
                object_id: None,
                scale: None,
                suite: None,
                box_size: None,
                stretch: None,
                model: Some("c23-fg20".to_string()),
            }),
        )
        .await;
        assert_eq!(m23.status(), StatusCode::OK);
        let m23_json: serde_json::Value =
            serde_json::from_slice(&m23.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(m23_json["ionization_model"], "c23-fg20");
        assert_eq!(m23_json["hi_source"], "cloudy_table");
        let ovi_path = m23_json["gas"]["fields"]["OVI"]["cubes"]["L0"]["gz"]["path"]
            .as_str()
            .unwrap();
        assert!(
            ovi_path.contains("model=c23-fg20"),
            "manifest gas cube path must propagate model=c23-fg20, got {ovi_path}"
        );

        // 2. Invalid model returns 400
        let bad = manifest_v2_handler(
            State(state.clone()),
            Query(LocalVizQuery {
                n: Some(16),
                object_id: None,
                scale: None,
                suite: None,
                box_size: None,
                stretch: None,
                model: Some("not-a-model".to_string()),
            }),
        )
        .await;
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        // 3. gas_cube_handler for OVI returns distinct bytes and proper headers for c17-fg11 vs c23-fg20
        let r17 = gas_cube_handler(
            State(state.clone()),
            AxumPath(("L0".to_string(), "OVI.u8.gz".to_string())),
            Query(LocalVizQuery {
                n: Some(16),
                object_id: None,
                scale: None,
                suite: None,
                box_size: None,
                stretch: None,
                model: Some("c17-fg11".to_string()),
            }),
        )
        .await;
        assert_eq!(r17.status(), StatusCode::OK);
        assert_eq!(
            r17.headers()
                .get("x-cgs-ionization-model")
                .and_then(|v| v.to_str().ok()),
            Some("c17-fg11")
        );
        assert_eq!(
            r17.headers()
                .get("x-cgs-hi-source")
                .and_then(|v| v.to_str().ok()),
            Some("cloudy_table")
        );
        let b17 = r17.into_body().collect().await.unwrap().to_bytes();

        let r23 = gas_cube_handler(
            State(state.clone()),
            AxumPath(("L0".to_string(), "OVI.u8.gz".to_string())),
            Query(LocalVizQuery {
                n: Some(16),
                object_id: None,
                scale: None,
                suite: None,
                box_size: None,
                stretch: None,
                model: Some("c23-fg20".to_string()),
            }),
        )
        .await;
        assert_eq!(r23.status(), StatusCode::OK);
        assert_eq!(
            r23.headers()
                .get("x-cgs-ionization-model")
                .and_then(|v| v.to_str().ok()),
            Some("c23-fg20")
        );
        let b23 = r23.into_body().collect().await.unwrap().to_bytes();
        assert_ne!(
            b17, b23,
            "local-viz OVI cube must differ between c17-fg11 and c23-fg20 (no cache collision)"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn manifest_v2_exposes_rho_velsigma_oviii_pth_k_and_data_driven_velocity_cap() {
        use http_body_util::BodyExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-local-viz-1496-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let state = AppState::new("ui/dist", &tmp);
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(2_000)).unwrap();
        // Inject cluster-scale velocities to verify u8 range is data-driven, not clipped to ±600 km/s.
        snap.vz_kms[0] = 1400.0;
        snap.vz_kms[1] = -1350.0;
        let _ = state.load_snapshot_blocking(snap, "demo-cluster-vel".to_string());

        let m_resp = manifest_v2_handler(
            State(state.clone()),
            Query(LocalVizQuery {
                n: Some(16),
                object_id: None,
                scale: None,
                suite: None,
                box_size: None,
                stretch: None,
                model: None,
            }),
        )
        .await;
        assert_eq!(m_resp.status(), StatusCode::OK);
        let m_json: serde_json::Value =
            serde_json::from_slice(&m_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();

        let fields = m_json["gas"]["fields"].as_object().unwrap();
        for key in [
            "rho", "OVIII", "Pth", "K", "vx", "vy", "vz", "sigvx", "sigvy", "sigvz",
        ] {
            assert!(
                fields.contains_key(key),
                "manifest_v2.json must list gas.fields.{key}"
            );
        }
        let vx_vmax = fields["vx"]["vmax"].as_f64().unwrap();
        let vx_vmin = fields["vx"]["vmin"].as_f64().unwrap();
        assert!(
            vx_vmax >= 1450.0 && (vx_vmin + vx_vmax).abs() < 1e-6,
            "velocity u8 range must be data-driven around cluster velocity, got [{vx_vmin}, {vx_vmax}]"
        );
        assert_eq!(fields["sigvz"]["encoding"].as_str(), Some("linear"));
        assert_eq!(fields["sigvz"]["vmin"].as_f64(), Some(0.0));
        assert_eq!(fields["sigvz"]["vmax"].as_f64(), Some(vx_vmax));

        // Verify all new cubes are served cleanly by gas_cube_handler
        for fname in ["rho.u8.gz", "OVIII.u8.gz", "Pth.u8.gz", "K.u8.gz", "sigvz.u8.gz"] {
            let r = gas_cube_handler(
                State(state.clone()),
                AxumPath(("L0".to_string(), fname.to_string())),
                Query(LocalVizQuery {
                    n: Some(16),
                    object_id: None,
                    scale: None,
                    suite: None,
                    box_size: None,
                    stretch: None,
                    model: None,
                }),
            )
            .await;
            assert_eq!(r.status(), StatusCode::OK, "failed to serve {fname}");
            let body = r.into_body().collect().await.unwrap().to_bytes();
            assert!(!body.is_empty(), "{fname} returned empty gzip payload");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
