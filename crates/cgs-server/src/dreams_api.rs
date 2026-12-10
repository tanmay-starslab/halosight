//! Axum HTTP handlers for The DREAMS Project (*DaRk mattEr with AI and siMulationS*)
//! and the DREAMS Mass-Varied Suite (`arXiv:2612.02576`, Garcia, Torrey et al. 2026):
//! - `GET /api/dreams/catalog`: Returns full DREAMS suite catalog, DM models, Globus access
//!   instructions, and `arXiv:2612.02576` reference.
//! - `POST /api/dreams/globus-plan`: Validates suite/dm_model/sim_type/local_path (rejecting
//!   shell metacharacters, flag injection, and path traversal) and returns a safe Globus CLI
//!   transfer plan.
//! - `POST /api/dreams/scaling-reconstruct`: Runs the Mass-Varied zoom-in -> full-box scaling
//!   relation reconstruction (illustrative analytic curves; uncertainty is reported as not provided).

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::dreams_suite::{
    build_dreams_globus_plan, dreams_catalog, reconstruct_dreams_scaling_relation, DreamsCode,
    DreamsDmModel, DreamsGlobusPlanRequest, DreamsScalingReconstructRequest,
    DreamsScalingRelation, DreamsSimType,
};
use serde::Deserialize;

/// `GET /api/dreams/catalog`
pub async fn dreams_catalog_handler() -> Response {
    (StatusCode::OK, Json(dreams_catalog())).into_response()
}

/// Request payload for `POST /api/dreams/globus-plan`.
#[derive(Debug, Deserialize, Default)]
pub struct DreamsGlobusPlanApiRequest {
    /// Optional canonical suite ID (e.g. `"dreams_mass_varied_tng"`) or simulation type alias.
    #[serde(default)]
    pub suite: Option<String>,
    /// Simulation type (`MW_ZoomIn`, `Dwarf_ZoomIn`, `MassVaried_ZoomIn`, `CosmoBox`).
    #[serde(default)]
    pub sim_type: Option<String>,
    /// Dark matter model (`CDM`, `WDM`, `h-peak/k-peak`, `ETHOS`, `AtomicDM`).
    #[serde(default)]
    pub dm_model: Option<String>,
    /// Hydro/N-body code (`IllustrisTNG (Arepo)`, `RAMSES`, `N-body`).
    #[serde(default)]
    pub code: Option<String>,
    /// Realization / box identifier (e.g. `"box_0"`).
    #[serde(default)]
    pub box_idx: Option<String>,
    /// Destination directory on the user's local Globus endpoint.
    #[serde(default)]
    pub local_path: Option<String>,
    /// Optional user local Globus endpoint UUID.
    #[serde(default)]
    pub local_endpoint_id: Option<String>,
}

fn parse_suite_or_sim_type(
    suite: Option<&str>,
    sim_type: Option<&str>,
) -> Result<(DreamsSimType, Option<DreamsCode>), String> {
    let from_suite = match suite.map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(raw) => {
            let lower = raw.to_ascii_lowercase();
            match lower.as_str() {
                "dreams_mass_varied_tng" => {
                    Some((DreamsSimType::MassVariedZoomIn, Some(DreamsCode::IllustrisTngArepo)))
                }
                "dreams_mw_zooms_tng" => {
                    Some((DreamsSimType::MwZoomIn, Some(DreamsCode::IllustrisTngArepo)))
                }
                "dreams_dwarf_zooms_tng" => {
                    Some((DreamsSimType::DwarfZoomIn, Some(DreamsCode::IllustrisTngArepo)))
                }
                "dreams_mw_zooms_ramses" => {
                    Some((DreamsSimType::MwZoomIn, Some(DreamsCode::Ramses)))
                }
                "dreams_cosmobox_nbody" => {
                    Some((DreamsSimType::CosmoBox, Some(DreamsCode::NBody)))
                }
                _ => {
                    let parsed = DreamsSimType::from_name(raw).ok_or_else(|| {
                        format!(
                            "Unsupported DREAMS suite '{raw}' (expected MW_ZoomIn, Dwarf_ZoomIn, MassVaried_ZoomIn, CosmoBox, or a catalog suite_id)"
                        )
                    })?;
                    Some((parsed, None))
                }
            }
        }
    };

    let from_sim_type = match sim_type.map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(raw) => {
            let parsed = DreamsSimType::from_name(raw).ok_or_else(|| {
                format!(
                    "Unsupported DREAMS sim_type '{raw}' (expected MW_ZoomIn, Dwarf_ZoomIn, MassVaried_ZoomIn, or CosmoBox)"
                )
            })?;
            Some(parsed)
        }
    };

    match (from_suite, from_sim_type) {
        (Some((s_suite, code_hint)), Some(s_explicit)) => {
            if s_suite != s_explicit {
                return Err(format!(
                    "Conflicting DREAMS suite ('{}') and sim_type ('{}')",
                    s_suite.label(),
                    s_explicit.label()
                ));
            }
            Ok((s_explicit, code_hint))
        }
        (Some((s_suite, code_hint)), None) => Ok((s_suite, code_hint)),
        (None, Some(s_explicit)) => Ok((s_explicit, None)),
        (None, None) => Ok((DreamsSimType::MassVariedZoomIn, None)),
    }
}

impl DreamsGlobusPlanApiRequest {
    fn try_into_core(self) -> Result<DreamsGlobusPlanRequest, String> {
        let (sim_type, code_hint) =
            parse_suite_or_sim_type(self.suite.as_deref(), self.sim_type.as_deref())?;

        let dm_model = match self.dm_model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => DreamsDmModel::from_name(raw).ok_or_else(|| {
                format!(
                    "Unsupported DREAMS dm_model '{raw}' (expected CDM, WDM, h-peak/k-peak, ETHOS, or AtomicDM)"
                )
            })?,
            None => DreamsDmModel::Cdm,
        };

        let code = match self.code.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => DreamsCode::from_name(raw).ok_or_else(|| {
                format!(
                    "Unsupported DREAMS code '{raw}' (expected IllustrisTNG (Arepo), RAMSES, or N-body)"
                )
            })?,
            None => code_hint.unwrap_or(DreamsCode::IllustrisTngArepo),
        };

        let defaults = DreamsGlobusPlanRequest::default();
        Ok(DreamsGlobusPlanRequest {
            sim_type,
            dm_model,
            code,
            box_idx: self.box_idx.unwrap_or(defaults.box_idx),
            local_path: self.local_path.unwrap_or(defaults.local_path),
            local_endpoint_id: self.local_endpoint_id,
        })
    }
}

/// `POST /api/dreams/globus-plan`
pub async fn dreams_globus_plan_handler(Json(req): Json<DreamsGlobusPlanApiRequest>) -> Response {
    let core_req = match req.try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    match build_dreams_globus_plan(&core_req) {
        Ok(plan) => (StatusCode::OK, Json(plan)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

/// Request payload for `POST /api/dreams/scaling-reconstruct`.
#[derive(Debug, Deserialize, Default)]
pub struct DreamsScalingReconstructApiRequest {
    #[serde(default)]
    pub relation: Option<String>,
    #[serde(default)]
    pub dm_model: Option<String>,
    #[serde(default)]
    pub m_wdm_kev: Option<f64>,
    #[serde(default)]
    pub a_sn1: Option<f64>,
    #[serde(default)]
    pub a_sn2: Option<f64>,
    #[serde(default)]
    pub a_agn1: Option<f64>,
    #[serde(default)]
    pub z: Option<f64>,
    #[serde(default)]
    pub n_zoom_halos: Option<usize>,
    #[serde(default)]
    pub n_bins: Option<usize>,
    #[serde(default)]
    pub log10_x_min: Option<f64>,
    #[serde(default)]
    pub log10_x_max: Option<f64>,
}

impl DreamsScalingReconstructApiRequest {
    fn try_into_core(self) -> Result<DreamsScalingReconstructRequest, String> {
        let relation = match self.relation.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => DreamsScalingRelation::from_name(raw).ok_or_else(|| {
                format!(
                    "Unsupported DREAMS scaling relation '{raw}' (expected mstar_mhalo, zgas_mstar, fgas_mhalo, or mhi_mstar)"
                )
            })?,
            None => DreamsScalingRelation::MstarMhalo,
        };

        let dm_model = match self.dm_model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => DreamsDmModel::from_name(raw).ok_or_else(|| {
                format!(
                    "Unsupported DREAMS dm_model '{raw}' (expected CDM, WDM, h-peak/k-peak, ETHOS, or AtomicDM)"
                )
            })?,
            None => DreamsDmModel::Cdm,
        };

        let defaults = DreamsScalingReconstructRequest::default();
        Ok(DreamsScalingReconstructRequest {
            relation,
            dm_model,
            m_wdm_kev: self
                .m_wdm_kev
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(defaults.m_wdm_kev),
            a_sn1: self
                .a_sn1
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(defaults.a_sn1),
            a_sn2: self
                .a_sn2
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(defaults.a_sn2),
            a_agn1: self
                .a_agn1
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(defaults.a_agn1),
            z: self
                .z
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(defaults.z),
            n_zoom_halos: self.n_zoom_halos.unwrap_or(defaults.n_zoom_halos),
            n_bins: self.n_bins.unwrap_or(defaults.n_bins),
            log10_x_min: self.log10_x_min.filter(|v| v.is_finite()),
            log10_x_max: self.log10_x_max.filter(|v| v.is_finite()),
        })
    }
}

/// `POST /api/dreams/scaling-reconstruct`
pub async fn dreams_scaling_reconstruct_handler(
    Json(req): Json<DreamsScalingReconstructApiRequest>,
) -> Response {
    let core_req = match req.try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    match tokio::task::spawn_blocking(move || reconstruct_dreams_scaling_relation(&core_req)).await
    {
        Ok(result) => (StatusCode::OK, Json(result)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("DREAMS scaling reconstruction task failed: {err}")
            })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn assert_json_all_finite(val: &serde_json::Value, path: &str) {
        match val {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    assert!(f.is_finite(), "Non-finite number at {path}: {f}");
                }
            }
            serde_json::Value::String(s) => {
                assert!(
                    s != "NaN" && s != "Infinity" && s != "-Infinity",
                    "Non-finite string sentinel at {path}: {s}"
                );
            }
            serde_json::Value::Array(arr) => {
                for (i, item) in arr.iter().enumerate() {
                    assert_json_all_finite(item, &format!("{path}[{i}]"));
                }
            }
            serde_json::Value::Object(map) => {
                for (k, v) in map {
                    assert_json_all_finite(v, &format!("{path}.{k}"));
                }
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn test_dreams_catalog_route_http_200() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w107a-dreams-catalog"),
        );
        let app = build_router(state);

        let req = Request::builder()
            .method("GET")
            .uri("/api/dreams/catalog")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_json_all_finite(&json, "dreams-catalog");
        assert_eq!(json["mass_varied_arxiv_id"], "arXiv:2612.02576");
        assert_eq!(
            json["data_access_url"],
            "https://dreams-project.readthedocs.io/en/latest/data_access.html"
        );
        assert_eq!(json["dm_models"].as_array().unwrap().len(), 5);
        assert_eq!(json["sim_types"].as_array().unwrap().len(), 4);
        assert_eq!(json["codes"].as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn test_dreams_globus_plan_valid_and_shell_injection_rejected() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w107a-dreams-globus"),
        );
        let app = build_router(state);

        // Valid Globus plan
        let ok_req = Request::builder()
            .method("POST")
            .uri("/api/dreams/globus-plan")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"sim_type":"MassVaried_ZoomIn","dm_model":"WDM","box_idx":"box_12","local_path":"/data/dreams/wdm_12"}"#,
            ))
            .unwrap();
        let ok_resp = app.clone().oneshot(ok_req).await.unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let ok_bytes = ok_resp.into_body().collect().await.unwrap().to_bytes();
        let ok_json: serde_json::Value = serde_json::from_slice(&ok_bytes).unwrap();
        assert_eq!(ok_json["commands"]["login"], "globus login");
        assert!(ok_json["commands"]["transfer"]
            .as_str()
            .unwrap()
            .contains("--recursive --label \"HaloSight DREAMS\""));

        // Security tests: reject shell metacharacters, path traversal, flag injection
        let malicious_payloads = [
            r#"{"sim_type":"MassVaried_ZoomIn","dm_model":"CDM","local_path":"/data/dreams; rm -rf /"}"#,
            r#"{"sim_type":"MassVaried_ZoomIn","dm_model":"CDM","local_path":"/data/$(whoami)/dreams"}"#,
            r#"{"sim_type":"MassVaried_ZoomIn","dm_model":"CDM","local_path":"/data/../../etc/passwd"}"#,
            r#"{"sim_type":"MassVaried_ZoomIn","dm_model":"CDM","box_idx":"box_0 | id","local_path":"/data/dreams"}"#,
            r#"{"sim_type":"MassVaried_ZoomIn","dm_model":"CDM","box_idx":"--delete","local_path":"/data/dreams"}"#,
            r#"{"sim_type":"MassVaried_ZoomIn","dm_model":"CDM","local_endpoint_id":"abc;whoami","local_path":"/data/dreams"}"#,
            r#"{"suite":"MassVaried_ZoomIn;id","dm_model":"CDM","local_path":"/data/dreams"}"#,
        ];

        for payload in malicious_payloads {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/dreams/globus-plan")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(
                bad_resp.status(),
                StatusCode::BAD_REQUEST,
                "Expected 400 Bad Request for malicious payload: {payload}"
            );
        }
    }

    #[tokio::test]
    async fn test_dreams_scaling_reconstruct_route_http_200_and_400() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w107a-dreams-scaling"),
        );
        let app = build_router(state);

        for rel in ["mstar_mhalo", "zgas_mstar", "fgas_mhalo", "mhi_mstar"] {
            let body = format!(
                r#"{{"relation":"{rel}","dm_model":"WDM","m_wdm_kev":3.0,"a_sn1":1.2,"a_sn2":1.0,"a_agn1":0.8,"z":0.5,"n_zoom_halos":1024,"n_bins":16}}"#
            );
            let req = Request::builder()
                .method("POST")
                .uri("/api/dreams/scaling-reconstruct")
                .header("content-type", "application/json")
                .body(Body::from(body))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "relation {rel} should return 200");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, rel);
            assert_eq!(json["relation_id"], rel);
            assert_eq!(json["points"].as_array().unwrap().len(), 16);
            assert_eq!(json["uncertainty_status"], "not_provided");
            assert!(json["points"][0].get("sigma_total").is_none());
        }

        // Invalid relation -> 400
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/dreams/scaling-reconstruct")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"relation":"unknown_rel"}"#))
            .unwrap();
        let bad_resp = app.oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_dreams_routes_sit_behind_host_origin_guard() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w107a-dreams-guard"),
        );
        let app = build_router(state);
        for (method, uri) in [
            ("GET", "/api/dreams/catalog"),
            ("POST", "/api/dreams/globus-plan"),
            ("POST", "/api/dreams/scaling-reconstruct"),
        ] {
            let req = Request::builder()
                .method(method)
                .uri(uri)
                .header("origin", "https://evil.example")
                .header("content-type", "application/json")
                .body(Body::from("{}"))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "{uri} must reject foreign Origin");
        }
    }
}
