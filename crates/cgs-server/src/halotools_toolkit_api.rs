//! Axum HTTP handlers for the halotools / halomod HOD & Galaxy-Halo Clustering Studio:
//! - `GET /api/toolkits/halotools/status`: Cached, bounded-timeout Dual-Engine local probe
//!   reporting native Rust engine readiness and optional local Python `halotools` / `halomod`
//!   availability.
//! - `POST /api/toolkits/halotools/run`: Evaluates the Zheng+07 5-parameter HOD, 1-halo +
//!   2-halo galaxy power spectrum $P_{gg}(k)$, projected correlation function $w_p(r_p)$,
//!   derived bias $b_g(z)$ and satellite fraction $f_{\mathrm{sat}}$, and canonical
//!   `run_halotools.py` + BibTeX exporters.

use crate::api_helpers::probe_python_with_timeout;
use crate::cosmo_igm_upstream::probe_managed_packages;
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::halotools_toolkit::{run_halotools_toolkit, HalotoolsRequest, HalotoolsResult};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// Dual-Engine availability report for the halotools / halomod toolkit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HalotoolsEngineStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_available: bool,
    pub halotools_available: bool,
    pub halotools_version: Option<String>,
    pub halomod_available: bool,
    pub halomod_version: Option<String>,
    pub external_bridge_ready: bool,
    pub env_group: Option<String>,
    pub engine_mode: String,
    pub install_command: String,
}

#[derive(Debug, Deserialize)]
struct PyProbeOutput {
    halotools: Option<String>,
    halomod: Option<String>,
}

fn fallback_native_only_status() -> HalotoolsEngineStatus {
    HalotoolsEngineStatus {
        native_engine: "cgs-core::halotools_toolkit (Rust Analytical Preview)".to_string(),
        native_available: true,
        python_available: false,
        halotools_available: false,
        halotools_version: None,
        halomod_available: false,
        halomod_version: None,
        external_bridge_ready: false,
        env_group: crate::envs::group_for_toolkit("halotools").map(str::to_string),
        engine_mode: "analytical_preview".to_string(),
        install_command: "pip install halotools halomod".to_string(),
    }
}

/// Safely probe local Python environment for optional `halotools` and `halomod` packages
/// with a strict subprocess timeout (`<= 3s`) and zero user-controlled shell interpolation.
pub async fn detect_local_engine_status_async() -> HalotoolsEngineStatus {
    const PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json
def pkg_ver(name):
    if iu.find_spec(name) is None:
        return None
    try:
        return md.version(name)
    except Exception:
        return "installed"
print(json.dumps({"halotools": pkg_ver("halotools"), "halomod": pkg_ver("halomod")}))"#;

    let probe: Option<PyProbeOutput> =
        probe_python_with_timeout("python3", &["-I", "-c", PROBE_CODE], PROBE_TIMEOUT).await;

    match probe {
        Some(p) => {
            let halotools_available = p.halotools.is_some();
            let halomod_available = p.halomod.is_some();
            let ready = halotools_available || halomod_available;
            HalotoolsEngineStatus {
                native_engine: "cgs-core::halotools_toolkit (Rust Analytical Preview)".to_string(),
                native_available: true,
                python_available: true,
                halotools_available,
                halotools_version: p.halotools,
                halomod_available,
                halomod_version: p.halomod,
                external_bridge_ready: ready,
                env_group: crate::envs::group_for_toolkit("halotools").map(str::to_string),
                engine_mode: if ready {
                    "upstream_ready".to_string()
                } else {
                    "analytical_preview".to_string()
                },
                install_command: "pip install halotools halomod".to_string(),
            }
        }
        None => fallback_native_only_status(),
    }
}

/// `GET /api/toolkits/halotools/status`
pub async fn halotools_status_handler(State(state): State<AppState>) -> Response {
    let probe = probe_managed_packages(&state, "halotools", &["halotools", "halomod"]).await;
    let halotools_version = probe.packages.get("halotools").cloned().flatten();
    let halomod_version = probe.packages.get("halomod").cloned().flatten();
    let halotools_available = halotools_version.is_some();
    let halomod_available = halomod_version.is_some();
    let ready = halotools_available || halomod_available;
    let status = HalotoolsEngineStatus {
        native_engine: "cgs-core::halotools_toolkit (Rust Analytical Preview)".to_string(),
        native_available: true,
        python_available: probe.python_available,
        halotools_available,
        halotools_version,
        halomod_available,
        halomod_version,
        external_bridge_ready: ready,
        env_group: probe.env_group.map(str::to_string),
        engine_mode: if ready {
            "upstream_ready".to_string()
        } else {
            "analytical_preview".to_string()
        },
        install_command: "pip install halotools halomod".to_string(),
    };
    (StatusCode::OK, Json(status)).into_response()
}

/// `POST /api/toolkits/halotools/run`
pub async fn halotools_run_handler(Json(req): Json<HalotoolsRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<HalotoolsResult, String> {
        run_halotools_toolkit(&req)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("halotools toolkit worker failed: {e}") })),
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
    async fn api_toolkits_halotools_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-halotools-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let body_json = serde_json::json!({
            "preset": "boss_cmass",
            "log_m_min": 13.09,
            "sigma_log_m": 0.596,
            "log_m0": 13.077,
            "log_m1": 14.00,
            "alpha": 1.013,
            "modulate_with_cen": true,
            "redshift": 0.57,
            "pi_max_mpc_h": 80.0,
            "halo_model": "tinker10"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/halotools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(val["summary"]["b_gal"].as_f64().unwrap() > 1.3);
        assert!(val["summary"]["f_sat"].as_f64().unwrap() >= 0.0);
        assert!(!val["hod_curve"].as_array().unwrap().is_empty());
        assert!(!val["power_spectrum"].as_array().unwrap().is_empty());
        assert!(!val["projected_corr"].as_array().unwrap().is_empty());
        assert!(val["run_halotools_py"]
            .as_str()
            .unwrap()
            .contains("PrebuiltHodModelFactory"));
        assert!(val["run_halotools_py"]
            .as_str()
            .unwrap()
            .contains("hod_model=\"Zheng05\""));
        assert!(val["run_halotools_py"]
            .as_str()
            .unwrap()
            .contains("\"central\": MODULATE_WITH_CEN"));
        assert!(!val["run_halotools_py"]
            .as_str()
            .unwrap()
            .contains("hod_model=\"Zheng07\""));
        assert!(val["bibtex"].as_str().unwrap().contains("Hearin2017Halotools"));

        // Out-of-range redshift returns 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/halotools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "redshift": 12.0 }).to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // GET /api/toolkits/halotools/status returns native readiness without leaking host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/halotools/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val["python_available"].is_boolean());
        assert!(
            status_val.get("python_executable").is_none(),
            "status payload must not expose raw host python_executable path"
        );
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("halotools"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn halotools_status_probe_enforces_subprocess_timeout() {
        let start = std::time::Instant::now();
        let res = super::probe_python_with_timeout::<super::PyProbeOutput>(
            "python3",
            &["-I", "-c", "import time; time.sleep(10)"],
            std::time::Duration::from_millis(120),
        )
        .await;
        assert!(res.is_none(), "hung subprocess should time out and return None");
        assert!(
            start.elapsed() < std::time::Duration::from_secs(2),
            "probe timeout should bound execution promptly"
        );
    }
}
