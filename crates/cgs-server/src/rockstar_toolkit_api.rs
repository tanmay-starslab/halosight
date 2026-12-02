//! Axum HTTP handlers for the ROCKSTAR / Consistent-Trees 6D Phase-Space Halo Finder Studio:
//! - `GET /api/toolkits/rockstar/status`: Dual-Engine local bridge probe reporting native
//!   Rust 6D FOF engine readiness, local `rockstar` / `consistent-trees` binary availability, and
//!   optional Python `ytree` / `halotools` / `pynbody` package availability (cached, <= 3s timeout).
//! - `POST /api/toolkits/rockstar/run`: Runs the 6D phase-space ROCKSTAR halo/subhalo finder,
//!   spherical overdensities, Bullock/Peebles spin, SHMF, Consistent-Trees MAH, and exporters.

use crate::pyneb_toolkit_api::{run_bounded_command, TOOLKIT_PROBE_MAX_STDOUT_BYTES};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::rockstar_toolkit::{
    detect_local_rockstar_binary, run_rockstar_toolkit, RockstarToolkitRequest,
};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const STATUS_CACHE_TTL: Duration = Duration::from_secs(60);

static STATUS_CACHE: OnceLock<tokio::sync::Mutex<Option<(Instant, RockstarEngineStatus)>>> =
    OnceLock::new();

/// Dual-Engine availability report for the ROCKSTAR / Consistent-Trees Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RockstarEngineStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub rockstar_available: bool,
    pub consistent_trees_available: bool,
    pub ytree_available: bool,
    pub ytree_version: Option<String>,
    pub halotools_available: bool,
    pub halotools_version: Option<String>,
    pub pynbody_available: bool,
    pub pynbody_version: Option<String>,
    pub external_bridge_ready: bool,
    pub engine_mode: String,
    pub install_command: String,
}

#[derive(Debug, Deserialize)]
struct PyProbeOutput {
    ytree: Option<String>,
    halotools: Option<String>,
    pynbody: Option<String>,
}

async fn probe_python_with_timeout(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<PyProbeOutput> {
    let output = run_bounded_command(program, args, timeout, TOOLKIT_PROBE_MAX_STDOUT_BYTES, 0)
        .await
        .ok()?;
    if output.stdout_truncated || !output.status.success() {
        return None;
    }
    serde_json::from_slice::<PyProbeOutput>(&output.stdout).ok()
}

/// Safely probe local ROCKSTAR / Consistent-Trees binaries and Python analysis packages
/// with a strict subprocess timeout (zero user-controlled shell interpolation).
pub async fn detect_local_engine_status_async() -> RockstarEngineStatus {
    const PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json
def pkg_ver(name):
    if iu.find_spec(name) is None:
        return None
    try:
        return md.version(name)
    except Exception:
        return "installed"
print(json.dumps({"ytree": pkg_ver("ytree"), "halotools": pkg_ver("halotools"), "pynbody": pkg_ver("pynbody")}))"#;

    let bin_status = tokio::task::spawn_blocking(detect_local_rockstar_binary)
        .await
        .unwrap_or_else(|_| cgs_core::rockstar_toolkit::RockstarBinaryStatus {
            rockstar_available: false,
            consistent_trees_available: false,
            engine_mode: "Native Rust 6D Phase-Space Engine (Instant)".to_string(),
            install_hint: "Install ROCKSTAR / Consistent-Trees or run native Rust 6D FOF"
                .to_string(),
        });
    let py = probe_python_with_timeout("python3", &["-I", "-c", PROBE_CODE], PROBE_TIMEOUT).await;

    let (ytree_version, halotools_version, pynbody_version) = match py {
        Some(p) => (p.ytree, p.halotools, p.pynbody),
        None => (None, None, None),
    };
    let ytree_available = ytree_version.is_some();
    let halotools_available = halotools_version.is_some();
    let pynbody_available = pynbody_version.is_some();
    let external_bridge_ready =
        bin_status.rockstar_available || ytree_available || halotools_available;

    let engine_mode = if bin_status.rockstar_available && bin_status.consistent_trees_available {
        "Dual-Engine Ready (Native Rust + Local ROCKSTAR & Consistent-Trees)".to_string()
    } else if bin_status.rockstar_available {
        "Dual-Engine Ready (Native Rust + Local ROCKSTAR)".to_string()
    } else if ytree_available || halotools_available {
        "Dual-Engine Ready (Native Rust + Local Python Merger-Tree Bridge)".to_string()
    } else {
        "Native Rust 6D Phase-Space Engine (Instant)".to_string()
    };

    RockstarEngineStatus {
        native_engine: "cgs-core::rockstar_toolkit (Rust 6D FOF)".to_string(),
        native_available: true,
        rockstar_available: bin_status.rockstar_available,
        consistent_trees_available: bin_status.consistent_trees_available,
        ytree_available,
        ytree_version,
        halotools_available,
        halotools_version,
        pynbody_available,
        pynbody_version,
        external_bridge_ready,
        engine_mode,
        install_command: bin_status.install_hint,
    }
}

/// `GET /api/toolkits/rockstar/status` — cached Dual-Engine readiness probe.
pub async fn rockstar_toolkit_status_handler() -> Json<RockstarEngineStatus> {
    let cache = STATUS_CACHE.get_or_init(|| tokio::sync::Mutex::new(None));
    let mut guard = cache.lock().await;
    if let Some((ts, ref cached)) = *guard {
        if ts.elapsed() < STATUS_CACHE_TTL {
            return Json(cached.clone());
        }
    }
    let fresh = detect_local_engine_status_async().await;
    *guard = Some((Instant::now(), fresh.clone()));
    Json(fresh)
}

fn validate_rockstar_request(req: &RockstarToolkitRequest) -> Result<(), String> {
    if let Some(id) = req.preset_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let lower = id.to_ascii_lowercase();
        if !matches!(
            lower.as_str(),
            "mw_lstar"
                | "major_merger"
                | "coma_cluster"
                | "dwarf_satellite"
                | "highz_proto"
                | "custom"
        ) {
            return Err(format!("Unknown ROCKSTAR preset_id '{id}'"));
        }
    }
    if !req.log_host_mass.is_finite() || req.log_host_mass <= 0.0 {
        return Err(format!(
            "log_host_mass must be a finite positive number, got {}",
            req.log_host_mass
        ));
    }
    if !req.redshift.is_finite() || req.redshift < 0.0 {
        return Err(format!(
            "redshift must be a finite non-negative number, got {}",
            req.redshift
        ));
    }
    if !req.concentration.is_finite() || req.concentration <= 0.0 {
        return Err(format!(
            "concentration must be a finite positive number, got {}",
            req.concentration
        ));
    }
    if !req.target_spin.is_finite() || req.target_spin < 0.0 {
        return Err(format!(
            "target_spin must be a finite non-negative number, got {}",
            req.target_spin
        ));
    }
    if !req.fof_linking_length.is_finite() || req.fof_linking_length <= 0.0 {
        return Err(format!(
            "fof_linking_length must be a finite positive number, got {}",
            req.fof_linking_length
        ));
    }
    if !req.fof_fraction.is_finite() || req.fof_fraction <= 0.0 || req.fof_fraction > 1.0 {
        return Err(format!(
            "fof_fraction must be finite in (0, 1], got {}",
            req.fof_fraction
        ));
    }
    if !req.unbound_threshold.is_finite() || !(0.0..=1.0).contains(&req.unbound_threshold) {
        return Err(format!(
            "unbound_threshold must be finite in [0, 1], got {}",
            req.unbound_threshold
        ));
    }
    if !req.h0.is_finite() || req.h0 <= 0.0 {
        return Err(format!("h0 must be a finite positive number, got {}", req.h0));
    }
    if !req.omega_m.is_finite() || req.omega_m < 0.0 {
        return Err(format!(
            "omega_m must be a finite non-negative number, got {}",
            req.omega_m
        ));
    }
    if !req.omega_l.is_finite() || req.omega_l < 0.0 {
        return Err(format!(
            "omega_l must be a finite non-negative number, got {}",
            req.omega_l
        ));
    }
    if req.n_particles == 0 {
        return Err("n_particles must be >= 1".to_string());
    }
    if req.min_halo_particles == 0 {
        return Err("min_halo_particles must be >= 1".to_string());
    }
    if req.mah_snapshots == 0 {
        return Err("mah_snapshots must be >= 1".to_string());
    }
    Ok(())
}

/// `POST /api/toolkits/rockstar/run` — execute native 6D ROCKSTAR FOF + Consistent-Trees MAH.
pub async fn rockstar_toolkit_run_handler(
    Json(req): Json<RockstarToolkitRequest>,
) -> Response {
    if let Err(msg) = validate_rockstar_request(&req) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
    match tokio::task::spawn_blocking(move || run_rockstar_toolkit(&req)).await {
        Ok(res) => Json(res).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("ROCKSTAR toolkit worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn api_toolkits_rockstar_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-rockstar-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let payload = serde_json::json!({
            "title": "Integration Test MW Halo",
            "log_host_mass": 12.1,
            "redshift": 0.1,
            "concentration": 10.0,
            "target_spin": 0.04,
            "n_subhalos": 10,
            "n_particles": 1200,
            "fof_linking_length": 0.28,
            "fof_fraction": 0.70,
            "min_halo_particles": 14,
            "mass_definition": "m200c",
            "include_major_merger": true
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rockstar/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(val["host_halo"]["m_vir_msun"].as_f64().unwrap() > 1e11);
        assert!(val["total_halos_found"].as_u64().unwrap() >= 1);
        assert!(val["rockstar_cfg"]
            .as_str()
            .unwrap()
            .contains("MASS_DEFINITION = \"200c\""));
        assert!(val["run_rockstar_sh"]
            .as_str()
            .unwrap()
            .contains("do_merger_tree.pl"));
        assert!(val["analysis_python"]
            .as_str()
            .unwrap()
            .contains("import ytree"));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Behroozi2013ApJ...762..109B"));
        assert!(val["bridge"].get("rockstar_binary_path").is_none());
        assert!(val["bridge"].get("consistent_trees_path").is_none());

        // High-redshift z = 7.8 must succeed without panicking
        let highz_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rockstar/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "redshift": 7.8, "n_particles": 400 }).to_string(),
            ))
            .unwrap();
        let highz_resp = app.clone().oneshot(highz_req).await.unwrap();
        assert_eq!(highz_resp.status(), StatusCode::OK);

        // GET /api/toolkits/rockstar/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/rockstar/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val.get("rockstar_binary_path").is_none());
        assert!(status_val.get("consistent_trees_path").is_none());
        assert!(status_val.get("python_executable").is_none());
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("rockstar"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn rockstar_status_probe_enforces_subprocess_timeout() {
        let start = std::time::Instant::now();
        let res = super::probe_python_with_timeout(
            "python3",
            &["-I", "-c", "import time; time.sleep(10)"],
            std::time::Duration::from_millis(120),
        )
        .await;
        assert!(res.is_none(), "hung subprocess must time out cleanly");
        assert!(start.elapsed() < std::time::Duration::from_secs(2));
    }
}
