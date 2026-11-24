//! `tng50-viz/2` Dynamic Local-HDF5 Volume Server (`/api/local-viz/*`).
//!
//! Exposes the currently loaded Rust `GasSnapshot` (or any requested catalog object)
//! as a valid `schema: "tng50-viz/2"` manifest + on-demand gzipped `L0/L1/L2` gas cubes
//! (`n^3` u8) and `S0/S1/S2` star cubes (`4*n^3` RGBA8) so the exact `viewer3d.js` +
//! `raymarch.js` WebGL2 engine can render local HDF5 snapshots natively.

use crate::AppState;
use axum::{
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    snapshot::GasSnapshot,
    volume::{
        quantize_log10_raymarch, voxelize_multilevel, MultilevelVolumeRequest, VolumeField,
        MULTILEVEL_HALF_FRACTIONS,
    },
};
use flate2::{write::GzEncoder, Compression};
use serde::Deserialize;
use std::io::Write;
use std::sync::Arc;

pub const DEFAULT_LOCAL_VIZ_N: usize = 128;
pub const VELOCITY_VMAX_KMS: f64 = 500.0;
pub const STARS_VMIN: f64 = 0.0;
pub const STARS_VMAX: f64 = 8.5;
const LOCAL_VIZ_CACHE_LIMIT: usize = 24;

#[derive(Debug, Clone)]
pub struct CachedLocalVizLevels {
    pub levels_gz: [Vec<u8>; 3],
}

pub type LocalVizCacheMap =
    std::collections::HashMap<(u64, String, usize), Arc<CachedLocalVizLevels>>;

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
    proj_vmin: f64,
    proj_vmax: f64,
    vol_window: [f64; 2],
}

const GAS_FIELD_SPECS: &[FieldSpec] = &[
    FieldSpec {
        key: "nH",
        label: "nH",
        units: "cm^-3",
        kind: "density",
        vmin: -7.5,
        vmax: 2.0,
        cmap: "tng_dusk",
        proj_kind: "column",
        proj_vmin: 17.0,
        proj_vmax: 22.5,
        vol_window: [-6.0, 0.5],
    },
    FieldSpec {
        key: "T",
        label: "T",
        units: "K",
        kind: "mass_weighted",
        vmin: 3.5,
        vmax: 8.0,
        cmap: "inferno",
        proj_kind: "weighted_mean",
        proj_vmin: 4.0,
        proj_vmax: 7.5,
        vol_window: [4.0, 7.2],
    },
    FieldSpec {
        key: "Z",
        label: "Z",
        units: "Zsun",
        kind: "mass_weighted",
        vmin: -3.0,
        vmax: 1.0,
        cmap: "viridis",
        proj_kind: "weighted_mean",
        proj_vmin: -2.0,
        proj_vmax: 0.5,
        vol_window: [-2.0, 0.5],
    },
    FieldSpec {
        key: "HI",
        label: "H I",
        units: "cm^-3",
        kind: "density",
        vmin: -10.5,
        vmax: 1.5,
        cmap: "tng_ice",
        proj_kind: "column",
        proj_vmin: 14.0,
        proj_vmax: 21.5,
        vol_window: [-7.0, 0.5],
    },
    FieldSpec {
        key: "MgII",
        label: "Mg II",
        units: "cm^-3",
        kind: "density",
        vmin: -14.0,
        vmax: -2.0,
        cmap: "magma",
        proj_kind: "column",
        proj_vmin: 11.5,
        proj_vmax: 16.5,
        vol_window: [-10.5, -4.0],
    },
    FieldSpec {
        key: "SiII",
        label: "Si II",
        units: "cm^-3",
        kind: "density",
        vmin: -14.0,
        vmax: -2.0,
        cmap: "magma",
        proj_kind: "column",
        proj_vmin: 11.5,
        proj_vmax: 16.5,
        vol_window: [-10.5, -4.0],
    },
    FieldSpec {
        key: "CII",
        label: "C II",
        units: "cm^-3",
        kind: "density",
        vmin: -14.0,
        vmax: -2.0,
        cmap: "viridis",
        proj_kind: "column",
        proj_vmin: 11.5,
        proj_vmax: 16.5,
        vol_window: [-10.5, -4.0],
    },
    FieldSpec {
        key: "SiIII",
        label: "Si III",
        units: "cm^-3",
        kind: "density",
        vmin: -14.0,
        vmax: -2.0,
        cmap: "viridis",
        proj_kind: "column",
        proj_vmin: 11.5,
        proj_vmax: 16.5,
        vol_window: [-10.5, -4.0],
    },
    FieldSpec {
        key: "CIII",
        label: "C III",
        units: "cm^-3",
        kind: "density",
        vmin: -14.0,
        vmax: -2.0,
        cmap: "viridis",
        proj_kind: "column",
        proj_vmin: 12.0,
        proj_vmax: 16.5,
        vol_window: [-10.5, -4.0],
    },
    FieldSpec {
        key: "SiIV",
        label: "Si IV",
        units: "cm^-3",
        kind: "density",
        vmin: -14.0,
        vmax: -2.0,
        cmap: "inferno",
        proj_kind: "column",
        proj_vmin: 11.5,
        proj_vmax: 16.0,
        vol_window: [-10.5, -4.5],
    },
    FieldSpec {
        key: "CIV",
        label: "C IV",
        units: "cm^-3",
        kind: "density",
        vmin: -14.0,
        vmax: -2.0,
        cmap: "inferno",
        proj_kind: "column",
        proj_vmin: 12.0,
        proj_vmax: 16.0,
        vol_window: [-10.5, -4.5],
    },
    FieldSpec {
        key: "NV",
        label: "N V",
        units: "cm^-3",
        kind: "density",
        vmin: -14.0,
        vmax: -2.0,
        cmap: "inferno",
        proj_kind: "column",
        proj_vmin: 11.5,
        proj_vmax: 15.5,
        vol_window: [-10.5, -5.0],
    },
    FieldSpec {
        key: "OVI",
        label: "O VI",
        units: "cm^-3",
        kind: "density",
        vmin: -13.5,
        vmax: -3.0,
        cmap: "inferno",
        proj_kind: "column",
        proj_vmin: 12.5,
        proj_vmax: 15.8,
        vol_window: [-10.0, -5.0],
    },
    FieldSpec {
        key: "NeVIII",
        label: "Ne VIII",
        units: "cm^-3",
        kind: "density",
        vmin: -14.0,
        vmax: -3.5,
        cmap: "magma",
        proj_kind: "column",
        proj_vmin: 12.0,
        proj_vmax: 15.5,
        vol_window: [-10.5, -5.5],
    },
    FieldSpec {
        key: "OVII",
        label: "O VII",
        units: "cm^-3",
        kind: "density",
        vmin: -13.5,
        vmax: -3.0,
        cmap: "magma",
        proj_kind: "column",
        proj_vmin: 13.0,
        proj_vmax: 16.5,
        vol_window: [-10.0, -5.0],
    },
];

fn field_spec_by_key(key: &str) -> Option<&'static FieldSpec> {
    GAS_FIELD_SPECS
        .iter()
        .find(|s| s.key.eq_ignore_ascii_case(key))
}

fn clamp_n(n: Option<usize>) -> usize {
    n.unwrap_or(DEFAULT_LOCAL_VIZ_N).clamp(16, 256)
}

/// Ensure there is an active snapshot in `state.loaded` (or switch to requested `object_id` if provided).
async fn ensure_active_snapshot(
    state: &AppState,
    q: &LocalVizQuery,
) -> Result<(Arc<crate::LoadedSnapshot>, u64), Box<Response>> {
    if let Some(oid) = q.object_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let oid_owned = oid.to_string();
        let scale = q.scale.clone();
        let suite = q.suite.clone();
        let box_size = q.box_size;
        let state_clone = state.clone();
        let res = tokio::task::spawn_blocking(move || {
            let entry = state_clone.get_or_build_object_snapshot(
                &oid_owned,
                scale.as_deref(),
                suite.as_deref(),
                box_size,
            );
            let ver = state_clone.set_loaded_snapshot_arc(Arc::clone(&entry));
            (entry, ver)
        })
        .await;
        return res.map_err(|e| {
            Box::new(
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("Object snapshot worker failed: {e}") })),
                )
                    .into_response(),
            )
        });
    }

    if let Some(existing) = state.loaded.read().ok().and_then(|g| g.clone()) {
        return Ok((existing, state.current_snapshot_version()));
    }

    // Lazily bootstrap the default TNG50-like Milky Way CGM preset so Local 3D renders immediately.
    let state_clone = state.clone();
    let res = tokio::task::spawn_blocking(move || {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(60_000))
            .unwrap_or_else(|| GasSnapshot::generate_for_object("cgm-488530", Some("CGM"), Some("TNG50-1"), Some(492.8), 60_000));
        let _ = state_clone.load_snapshot_blocking(snap, "demo-cgm".to_string());
        let loaded = state_clone
            .loaded
            .read()
            .ok()
            .and_then(|g| g.clone())
            .expect("snapshot was just loaded");
        (loaded, state_clone.current_snapshot_version())
    })
    .await;

    res.map_err(|e| {
        Box::new(
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Default snapshot bootstrap failed: {e}") })),
            )
                .into_response(),
        )
    })
}

/// `GET /api/local-viz/manifest_v2.json`
pub async fn manifest_v2_handler(
    State(state): State<AppState>,
    Query(q): Query<LocalVizQuery>,
) -> Response {
    let (loaded, ver) = match ensure_active_snapshot(&state, &q).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let n = clamp_n(q.n);
    let meta = &loaded.snapshot.meta;
    let half_l0 = (meta.box_size_kpc * 0.5).max(1.0);
    let half_l1 = half_l0 * MULTILEVEL_HALF_FRACTIONS[1];
    let half_l2 = half_l0 * MULTILEVEL_HALF_FRACTIONS[2];
    let raw_gas_bytes = n * n * n;
    let raw_star_bytes = 4 * n * n * n;

    let query_suffix = if n != DEFAULT_LOCAL_VIZ_N {
        format!("?n={n}&v={ver}")
    } else {
        format!("?v={ver}")
    };

    let level_obj = |half: f64, r_mask: Option<f64>| {
        serde_json::json!({
            "half_kpc": half,
            "n": n,
            "voxel_kpc": (2.0 * half) / (n as f64),
            "r_mask_kpc": r_mask,
        })
    };

    let levels = serde_json::json!({
        "L0": level_obj(half_l0, Some(half_l0)),
        "L1": level_obj(half_l1, None),
        "L2": level_obj(half_l2, None),
        "S0": level_obj(half_l0, Some(half_l0)),
        "S1": level_obj(half_l1, None),
        "S2": level_obj(half_l2, None),
    });

    let mut gas_fields = serde_json::Map::new();
    for spec in GAS_FIELD_SPECS {
        let mut cubes = serde_json::Map::new();
        for lvl in ["L0", "L1", "L2"] {
            cubes.insert(
                lvl.to_string(),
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
        gas_fields.insert(
            spec.key.to_string(),
            serde_json::json!({
                "label": spec.label,
                "units": spec.units,
                "kind": spec.kind,
                "encoding": "log10-u8",
                "vmin": spec.vmin,
                "vmax": spec.vmax,
                "cmap": spec.cmap,
                "proj": {
                    "kind": spec.proj_kind,
                    "vmin": spec.proj_vmin,
                    "vmax": spec.proj_vmax
                },
                "vol_window": spec.vol_window,
                "cubes": cubes
            }),
        );
    }

    // Add linear velocity components vx, vy, vz so all 5 velocity views work in viewer3d.js
    for (vkey, comp) in [("vx", "x"), ("vy", "y"), ("vz", "z")] {
        let mut cubes = serde_json::Map::new();
        for lvl in ["L0", "L1", "L2"] {
            cubes.insert(
                lvl.to_string(),
                serde_json::json!({
                    "vmin": -VELOCITY_VMAX_KMS,
                    "vmax": VELOCITY_VMAX_KMS,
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
                "vmin": -VELOCITY_VMAX_KMS,
                "vmax": VELOCITY_VMAX_KMS,
                "cmap": "vel_rdbu",
                "cubes": cubes
            }),
        );
    }

    let mut star_cubes = serde_json::Map::new();
    for lvl in ["S0", "S1", "S2"] {
        star_cubes.insert(
            lvl.to_string(),
            serde_json::json!({
                "vmin": STARS_VMIN,
                "vmax": STARS_VMAX,
                "raw_bytes": raw_star_bytes,
                "gz": {
                    "path": format!("stars/{lvl}/gri.rgba.gz{query_suffix}")
                }
            }),
        );
    }

    let manifest = serde_json::json!({
        "schema": "tng50-viz/2",
        "created": "2026-11-24T00:00:00Z",
        "generator": {
            "deposit": "cgs-core.volume/1",
            "vizpack": "cgs-server.local_viz/1",
            "gas": "cgs-core.multilevel/1",
            "stars": "cgs-core.stars_gri/1",
            "snapshot_version": ver
        },
        "galaxy": {
            "sim": meta.format,
            "snapshot": 99,
            "redshift": meta.redshift,
            "subhalo_id": meta.name,
            "TNG_H": 0.6774,
            "center_kpc": [0.0, 0.0, 0.0],
            "R200c_kpc": meta.rvir_kpc.max(1.0),
            "Lhat": [0.0, 0.0, 1.0],
            "xhat": [1.0, 0.0, 0.0],
            "yhat": [0.0, 1.0, 0.0]
        },
        "frame": {
            "name": "disk",
            "origin": "galaxy.center_kpc",
            "units": "physical kpc",
            "rows": [
                [1.0, 0.0, 0.0],
                [0.0, 1.0, 0.0],
                [0.0, 0.0, 1.0]
            ]
        },
        "order": "x-fastest: index = i + n*(j + n*k); voxel centre = -half_kpc + (i + 0.5) * voxel_kpc",
        "kernel": {
            "name": "cubic_spline",
            "support": "h",
            "h_min_voxels": 1.2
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
        "levels": levels,
        "gas": {
            "levels": ["L0", "L1", "L2"],
            "fields": gas_fields,
            "vectors": {
                "v": {
                    "components": ["vx", "vy", "vz"],
                    "units": "km/s",
                    "frame": "disk",
                    "V": VELOCITY_VMAX_KMS
                }
            }
        },
        "stars": {
            "levels": ["S0", "S1", "S2"],
            "bands": ["i", "r", "g"],
            "display": {
                "Q": 8.0,
                "mu0": 21.5,
                "mu_zero": 36.57212566588,
                "balance": [1.0, 1.0, 1.0]
            },
            "cubes": star_cubes
        },
        "luts": {
            "path": "luts/luts.json",
            "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
            "names": ["tng_dusk", "tng_ice", "magma", "inferno", "viridis", "cividis", "grey"]
        }
    });

    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    (StatusCode::OK, headers, Json(manifest)).into_response()
}

fn gzip_fast(raw: &[u8]) -> Result<Vec<u8>, std::io::Error> {
    let mut enc = GzEncoder::new(Vec::with_capacity(raw.len() / 4), Compression::fast());
    enc.write_all(raw)?;
    enc.finish()
}

/// Transpose `[ix * n * n + iy * n + iz]` -> x-fastest `[ix + n * (iy + n * iz)]`
/// and remap quantization from `[src_lo, src_hi]` to manifest `[dst_lo, dst_hi]`.
fn transpose_and_remap_gas(
    src: &[u8],
    n: usize,
    src_lo: f32,
    src_hi: f32,
    dst_lo: f32,
    dst_hi: f32,
    is_linear_vel: bool,
) -> Vec<u8> {
    let n2 = n * n;
    let mut lut = [0u8; 256];
    let src_span = (src_hi - src_lo).max(1e-6);
    if is_linear_vel {
        let v_cap = dst_hi.max(1e-3);
        for (q, slot) in lut.iter_mut().enumerate().skip(1) {
            let v = src_lo + ((q - 1) as f32) * src_span / 254.0;
            let t = ((v.clamp(-v_cap, v_cap) + v_cap) / (2.0 * v_cap)).clamp(0.0, 1.0);
            *slot = 1u8.saturating_add((t * 254.0).round() as u8);
        }
    } else {
        for (q, slot) in lut.iter_mut().enumerate().skip(1) {
            let v = src_lo + ((q - 1) as f32) * src_span / 254.0;
            *slot = quantize_log10_raymarch(v, dst_lo, dst_hi);
        }
    }

    let mut out = vec![0u8; n * n2];
    for ix in 0..n {
        let src_x = ix * n2;
        for iy in 0..n {
            let src_xy = src_x + iy * n;
            let dst_xy = ix + n * iy;
            for iz in 0..n {
                out[dst_xy + n2 * iz] = lut[src[src_xy + iz] as usize];
            }
        }
    }
    out
}

/// Transpose `stars_gri` `[ix*n*n + iy*n + iz]` -> x-fastest `[ix + n*(iy + n*iz)]`,
/// reorder channels from `(g, r, i, dust)` to `raymarch.js` `(i, r, g, A)`, and remap to `[STARS_VMIN, STARS_VMAX]`.
fn transpose_and_remap_stars(src: &[u8], n: usize, src_lo: f32, src_hi: f32) -> Vec<u8> {
    let n2 = n * n;
    let mut lut = [0u8; 256];
    let src_span = (src_hi - src_lo).max(1e-6);
    for (q, slot) in lut.iter_mut().enumerate().skip(1) {
        let v = src_lo + ((q - 1) as f32) * src_span / 254.0;
        *slot = quantize_log10_raymarch(v, STARS_VMIN as f32, STARS_VMAX as f32);
    }

    let mut out = vec![0u8; 4 * n * n2];
    for ix in 0..n {
        let src_x = ix * n2;
        for iy in 0..n {
            let src_xy = src_x + iy * n;
            let dst_xy = ix + n * iy;
            for iz in 0..n {
                let s = (src_xy + iz) * 4;
                let d = (dst_xy + n2 * iz) * 4;
                let qg = lut[src[s] as usize];
                let qr = lut[src[s + 1] as usize];
                let qi = lut[src[s + 2] as usize];
                // raymarch.js expects R=i, G=r, B=g; A=255 where any band is non-empty
                out[d] = qi;
                out[d + 1] = qr;
                out[d + 2] = qg;
                out[d + 3] = if (qi | qr | qg) != 0 { 255 } else { 0 };
            }
        }
    }
    out
}

async fn get_or_compute_cached_levels(
    state: &AppState,
    loaded: Arc<crate::LoadedSnapshot>,
    ver: u64,
    field: VolumeField,
    canonical_key: String,
    n: usize,
) -> Result<Arc<CachedLocalVizLevels>, Box<Response>> {
    let cache_key = (ver, canonical_key.clone(), n);
    if let Ok(guard) = state.local_viz_cache.read() {
        if let Some(hit) = guard.get(&cache_key) {
            return Ok(Arc::clone(hit));
        }
    }

    let half_width_kpc = (loaded.snapshot.meta.box_size_kpc * 0.5).max(1.0);
    let counters = state.counters.clone();
    let key_for_worker = canonical_key.clone();

    let computed = tokio::task::spawn_blocking(move || -> Result<CachedLocalVizLevels, String> {
        let ml_req = MultilevelVolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc,
            resolution: n,
            field,
            redshift: None,
        };
        let mv = voxelize_multilevel(&loaded.snapshot, &loaded.index, &ml_req);
        if let Ok(mut c) = counters.write() {
            c.last_voxelize_ms = Some(mv.elapsed_ms);
            c.total_voxelizations += 1;
        }
        if mv.levels.len() < 3 {
            return Err("Multilevel voxelizer returned fewer than 3 levels".to_string());
        }

        let is_stars = field == VolumeField::StarsGri;
        let is_vel = matches!(field, VolumeField::Vx | VolumeField::Vy | VolumeField::Vz);
        let (dst_lo, dst_hi) = if is_vel {
            (-VELOCITY_VMAX_KMS as f32, VELOCITY_VMAX_KMS as f32)
        } else if let Some(spec) = field_spec_by_key(&key_for_worker) {
            (spec.vmin as f32, spec.vmax as f32)
        } else {
            (mv.lo, mv.hi)
        };

        let mut gz_levels: Vec<Vec<u8>> = Vec::with_capacity(3);
        for lvl in &mv.levels[..3] {
            let remapped = if is_stars {
                transpose_and_remap_stars(&lvl.data, n, lvl.lo, lvl.hi)
            } else {
                transpose_and_remap_gas(&lvl.data, n, lvl.lo, lvl.hi, dst_lo, dst_hi, is_vel)
            };
            let gz = gzip_fast(&remapped).map_err(|e| format!("gzip error: {e}"))?;
            gz_levels.push(gz);
        }

        let [g0, g1, g2]: [Vec<u8>; 3] = gz_levels
            .try_into()
            .map_err(|_| "expected 3 gzipped levels".to_string())?;
        Ok(CachedLocalVizLevels {
            levels_gz: [g0, g1, g2],
        })
    })
    .await;

    let entry = match computed {
        Ok(Ok(levels)) => Arc::new(levels),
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

    if let Ok(mut guard) = state.local_viz_cache.write() {
        if guard.len() >= LOCAL_VIZ_CACHE_LIMIT {
            if let Some(evict) = guard.keys().next().cloned() {
                guard.remove(&evict);
            }
        }
        guard.insert(cache_key, Arc::clone(&entry));
    }

    Ok(entry)
}

/// `GET /api/local-viz/gas/{level}/{file}` (e.g. `gas/L0/nH.u8.gz`)
pub async fn gas_cube_handler(
    State(state): State<AppState>,
    AxumPath((level, file)): AxumPath<(String, String)>,
    Query(q): Query<LocalVizQuery>,
) -> Response {
    let level_idx = match level.as_str() {
        "L0" => 0usize,
        "L1" => 1usize,
        "L2" => 2usize,
        _ => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": format!("Unknown gas level '{level}'") })),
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
            Json(serde_json::json!({ "error": format!("Unknown gas field '{field_name}'") })),
        )
            .into_response();
    };

    let (loaded, ver) = match ensure_active_snapshot(&state, &q).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let n = clamp_n(q.n);
    let canonical = field_spec_by_key(field_name)
        .map(|s| s.key.to_string())
        .unwrap_or_else(|| field.canonical_name());

    let levels = match get_or_compute_cached_levels(&state, loaded, ver, field, canonical, n).await {
        Ok(l) => l,
        Err(resp) => return *resp,
    };

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    (StatusCode::OK, headers, levels.levels_gz[level_idx].clone()).into_response()
}

/// `GET /api/local-viz/stars/{level}/{file}` (e.g. `stars/S0/gri.rgba.gz`)
pub async fn stars_cube_handler(
    State(state): State<AppState>,
    AxumPath((level, file)): AxumPath<(String, String)>,
    Query(q): Query<LocalVizQuery>,
) -> Response {
    let level_idx = match level.as_str() {
        "S0" => 0usize,
        "S1" => 1usize,
        "S2" => 2usize,
        _ => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": format!("Unknown star level '{level}'") })),
            )
                .into_response();
        }
    };

    if !file.starts_with("gri") {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Unknown star cube '{file}'") })),
        )
            .into_response();
    }

    let (loaded, ver) = match ensure_active_snapshot(&state, &q).await {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let n = clamp_n(q.n);
    let levels = match get_or_compute_cached_levels(
        &state,
        loaded,
        ver,
        VolumeField::StarsGri,
        "stars_gri".to_string(),
        n,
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
    (StatusCode::OK, headers, levels.levels_gz[level_idx].clone()).into_response()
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
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=3600"),
            );
            (StatusCode::OK, headers, bytes).into_response()
        }
        Err(_) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Asset not found: {rel}") })),
        )
            .into_response(),
    }
}
