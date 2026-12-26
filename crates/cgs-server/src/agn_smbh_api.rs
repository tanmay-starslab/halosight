//! Axum HTTP handlers for Wave 52A (Issue #204 — AGN Accretion Disk, Clumpy Dusty Torus
//! IR SED, Broad-Line Reverberation Mapping & SMBH-Host Scaling Studio):
//! - `POST /api/agn/sed`: Shakura-Sunyaev thin disk + clumpy dusty torus + X-ray corona + radio jet SED.
//! - `POST /api/agn/reverberation`: Deterministic DRW continuum + BLR transfer function + ICCF lag recovery.
//! - `POST /api/agn/scaling`: SMBH-host scaling ($M_{\rm BH}\text{--}\sigma_*$, $M_{\rm BH}\text{--}M_\star$),
//!   Bondi-Hoyle accretion, Weinberger+17 mode switch, $P_{\rm jet}/L_{\rm cool}$, and $E_{\rm AGN}/E_{\rm bind}$.
//! - `GET /api/agn/benchmarks`: Curated EHT M87*/Sgr A*, GRAVITY 3C 273, Bentz+13 RM, KH13, and JWST LRD benchmarks.
//! - `POST /api/agn/export`: Export CSV or ApJ `deluxetable*` LaTeX summary tables.

use crate::{api_helpers::{is_demo, need_stars}, AppState, NoData};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::agn_smbh::{
    compute_agn_scaling_and_feedback, compute_agn_sed, compute_blr_reverberation,
    format_agn_apj_latex, format_agn_csv, get_agn_benchmarks, AgnScalingRequest, AgnSedRequest,
    BlrGeometry, ReverberationRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct AgnSedApiRequest {
    #[serde(default)]
    pub log_m_bh: Option<f64>,
    #[serde(default)]
    pub eddington_ratio: Option<f64>,
    #[serde(default)]
    pub spin_a: Option<f64>,
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub torus_covering_factor: Option<f64>,
    #[serde(default)]
    pub radio_loudness: Option<f64>,
    #[serde(default)]
    pub preset_label: Option<String>,
}

impl AgnSedApiRequest {
    fn into_core(self) -> AgnSedRequest {
        let def = AgnSedRequest::default();
        AgnSedRequest {
            log_m_bh: self.log_m_bh.unwrap_or(def.log_m_bh),
            eddington_ratio: self.eddington_ratio.unwrap_or(def.eddington_ratio),
            spin_a: self.spin_a.unwrap_or(def.spin_a),
            inclination_deg: self.inclination_deg.unwrap_or(def.inclination_deg),
            torus_covering_factor: self
                .torus_covering_factor
                .unwrap_or(def.torus_covering_factor),
            radio_loudness: self.radio_loudness.unwrap_or(def.radio_loudness),
            preset_label: self.preset_label,
        }
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct AgnReverberationApiRequest {
    #[serde(default)]
    pub log_m_bh: Option<f64>,
    #[serde(default)]
    pub log_l5100: Option<f64>,
    #[serde(default)]
    pub tau_blr_override_days: Option<f64>,
    #[serde(default)]
    pub geometry: Option<String>,
    #[serde(default)]
    pub line_species: Option<String>,
    #[serde(default)]
    pub virial_factor_f: Option<f64>,
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub n_epochs: Option<usize>,
    #[serde(default)]
    pub noise_frac: Option<f64>,
    #[serde(default)]
    pub seed: Option<u64>,
}

impl AgnReverberationApiRequest {
    fn try_into_core(self) -> Result<ReverberationRequest, String> {
        let def = ReverberationRequest::default();
        let geometry = match self.geometry.as_deref() {
            Some(raw) if !raw.trim().is_empty() => BlrGeometry::from_name(raw)
                .ok_or_else(|| format!("Unsupported BLR geometry '{raw}'"))?,
            _ => def.geometry,
        };
        Ok(ReverberationRequest {
            log_m_bh: self.log_m_bh.unwrap_or(def.log_m_bh),
            log_l5100: self.log_l5100.unwrap_or(def.log_l5100),
            tau_blr_override_days: self.tau_blr_override_days,
            geometry,
            line_species: self.line_species.unwrap_or(def.line_species),
            virial_factor_f: self.virial_factor_f.unwrap_or(def.virial_factor_f),
            inclination_deg: self.inclination_deg.unwrap_or(def.inclination_deg),
            n_epochs: self.n_epochs.unwrap_or(def.n_epochs),
            noise_frac: self.noise_frac.unwrap_or(def.noise_frac),
            seed: self.seed.unwrap_or(def.seed),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct AgnScalingApiRequest {
    #[serde(default)]
    pub log_m_bh: Option<f64>,
    #[serde(default)]
    pub log_m_star: Option<f64>,
    #[serde(default)]
    pub log_m_halo: Option<f64>,
    #[serde(default)]
    pub sigma_star_kms: Option<f64>,
    #[serde(default)]
    pub spin_a: Option<f64>,
    #[serde(default)]
    pub eddington_ratio: Option<f64>,
    #[serde(default)]
    pub ambient_ne_cm3: Option<f64>,
    #[serde(default)]
    pub ambient_temp_k: Option<f64>,
    #[serde(default)]
    pub v_rel_kms: Option<f64>,
    #[serde(default)]
    pub l_cool_override_erg_s: Option<f64>,
    #[serde(default)]
    pub use_active_snapshot: Option<bool>,
    #[serde(default)]
    pub target_label: Option<String>,
}

impl AgnScalingApiRequest {
    fn into_core(self) -> AgnScalingRequest {
        let def = AgnScalingRequest::default();
        AgnScalingRequest {
            log_m_bh: self.log_m_bh.unwrap_or(def.log_m_bh),
            log_m_star: self.log_m_star.unwrap_or(def.log_m_star),
            log_m_halo: self.log_m_halo.unwrap_or(def.log_m_halo),
            sigma_star_kms: self.sigma_star_kms.unwrap_or(def.sigma_star_kms),
            spin_a: self.spin_a.unwrap_or(def.spin_a),
            eddington_ratio: self.eddington_ratio.or(def.eddington_ratio),
            ambient_ne_cm3: self.ambient_ne_cm3.unwrap_or(def.ambient_ne_cm3),
            ambient_temp_k: self.ambient_temp_k.unwrap_or(def.ambient_temp_k),
            v_rel_kms: self.v_rel_kms.unwrap_or(def.v_rel_kms),
            l_cool_override_erg_s: self.l_cool_override_erg_s,
            use_active_snapshot: self.use_active_snapshot.unwrap_or(def.use_active_snapshot),
            target_label: self.target_label,
        }
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct AgnExportApiRequest {
    /// `"csv"` or `"latex"` (also accepts `"apj_latex"` / `"tex"`).
    #[serde(default)]
    pub format: Option<String>,
    /// `"combined"`, `"sed"`, `"reverberation"`, or `"scaling"`.
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub sed: Option<AgnSedApiRequest>,
    #[serde(default)]
    pub reverberation: Option<AgnReverberationApiRequest>,
    #[serde(default)]
    pub scaling: Option<AgnScalingApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct AgnExportApiResponse {
    pub format: String,
    pub scope: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/agn/sed`
pub async fn agn_sed_handler(Json(req): Json<AgnSedApiRequest>) -> Response {
    let core_req = req.into_core();
    let res = tokio::task::spawn_blocking(move || compute_agn_sed(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("AGN SED computation failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/agn/reverberation`
pub async fn agn_reverberation_handler(Json(req): Json<AgnReverberationApiRequest>) -> Response {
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
    let res = tokio::task::spawn_blocking(move || compute_blr_reverberation(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("BLR reverberation task failed: {e}") })),
        )
            .into_response(),
    }
}

/// The opened snapshot, with the black hole and the stars the scaling reads from it: the lab puts scaling
/// relations in the place of missing ones, and would show those as the snapshot's own.
fn scaling_snapshot(state: &AppState, wanted: bool) -> Result<Option<std::sync::Arc<crate::LoadedSnapshot>>, NoData> {
    let loaded = state.active_if(wanted)?;
    if let Some(l) = &loaded {
        need_stars(&l.snapshot, 1)?;
        if !is_demo(&l.snapshot) && l.snapshot.black_holes.as_ref().is_none_or(|b| b.is_empty()) {
            return Err(NoData::BlackHoles);
        }
    }
    Ok(loaded)
}

/// `POST /api/agn/scaling`
pub async fn agn_scaling_handler(
    State(state): State<AppState>,
    Json(req): Json<AgnScalingApiRequest>,
) -> Response {
    let core_req = req.into_core();
    let loaded_opt = match scaling_snapshot(&state, core_req.use_active_snapshot) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let snap_ref = loaded_opt.as_ref().map(|l| &l.snapshot);
        compute_agn_scaling_and_feedback(snap_ref, &core_req)
    })
    .await;

    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SMBH scaling task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/agn/benchmarks`
pub async fn agn_benchmarks_handler() -> Response {
    Json(get_agn_benchmarks()).into_response()
}

/// `POST /api/agn/export`
pub async fn agn_export_handler(
    State(state): State<AppState>,
    Json(req): Json<AgnExportApiRequest>,
) -> Response {
    let fmt_key = req
        .format
        .as_deref()
        .unwrap_or("csv")
        .trim()
        .to_ascii_lowercase();
    let is_latex = matches!(fmt_key.as_str(), "latex" | "apj_latex" | "tex");
    let format_label = if is_latex { "latex" } else { "csv" };

    let scope_key = req
        .scope
        .as_deref()
        .unwrap_or("combined")
        .trim()
        .to_ascii_lowercase();
    let include_sed = scope_key == "combined" || scope_key == "sed";
    let include_rev =
        scope_key == "combined" || scope_key == "reverberation" || scope_key == "reverb";
    let include_sc = scope_key == "combined" || scope_key == "scaling" || scope_key == "feedback";

    let sed_req = req.sed.unwrap_or_default().into_core();
    let rev_req = match req.reverberation.unwrap_or_default().try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    let sc_req = req.scaling.unwrap_or_default().into_core();

    let loaded_opt = match scaling_snapshot(&state, include_sc && sc_req.use_active_snapshot) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let sed_res = if include_sed {
            Some(compute_agn_sed(&sed_req))
        } else {
            None
        };
        let rev_res = if include_rev {
            Some(compute_blr_reverberation(&rev_req))
        } else {
            None
        };
        let sc_res = if include_sc {
            let snap_ref = loaded_opt.as_ref().map(|l| &l.snapshot);
            Some(compute_agn_scaling_and_feedback(snap_ref, &sc_req))
        } else {
            None
        };

        let content = if is_latex {
            format_agn_apj_latex(sed_res.as_ref(), rev_res.as_ref(), sc_res.as_ref())
        } else {
            format_agn_csv(sed_res.as_ref(), rev_res.as_ref(), sc_res.as_ref())
        };
        let ext = if is_latex { "tex" } else { "csv" };
        let filename = format!("cgs_agn_smbh_{scope_key}.{ext}");
        AgnExportApiResponse {
            format: format_label.to_string(),
            scope: scope_key,
            filename,
            content,
        }
    })
    .await;

    match res {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("AGN export task failed: {e}") })),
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
    async fn test_agn_smbh_all_five_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w52a-agn-smbh-test"),
        );
        let app = build_router(state);

        // 1. POST /api/agn/sed
        let req_sed = Request::builder()
            .method("POST")
            .uri("/api/agn/sed")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"log_m_bh":8.5,"eddington_ratio":0.15,"spin_a":0.9,"inclination_deg":25.0}"#,
            ))
            .unwrap();
        let resp_sed = app.clone().oneshot(req_sed).await.unwrap();
        assert_eq!(resp_sed.status(), StatusCode::OK);
        let body_sed = resp_sed.into_body().collect().await.unwrap().to_bytes();
        let json_sed: serde_json::Value = serde_json::from_slice(&body_sed).unwrap();
        assert_json_all_finite(&json_sed, "sed");
        assert!(json_sed["lambda_um"].as_array().unwrap().len() >= 200);
        assert!(json_sed["eta_radiative"].as_f64().unwrap() > 0.14);

        // 2. POST /api/agn/reverberation
        let req_rev = Request::builder()
            .method("POST")
            .uri("/api/agn/reverberation")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"log_m_bh":7.72,"log_l5100":43.55,"geometry":"keplerian_disk","line_species":"Hbeta","n_epochs":120,"seed":52001}"#,
            ))
            .unwrap();
        let resp_rev = app.clone().oneshot(req_rev).await.unwrap();
        assert_eq!(resp_rev.status(), StatusCode::OK);
        let body_rev = resp_rev.into_body().collect().await.unwrap().to_bytes();
        let json_rev: serde_json::Value = serde_json::from_slice(&body_rev).unwrap();
        assert_json_all_finite(&json_rev, "reverberation");
        assert!(json_rev["lag_recovery_rel_err"].as_f64().unwrap() < 0.10);
        assert!(json_rev["iccf"].as_array().unwrap().len() >= 100);

        // 3. POST /api/agn/scaling
        let req_sc = Request::builder()
            .method("POST")
            .uri("/api/agn/scaling")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"log_m_bh":9.0,"log_m_star":11.4,"log_m_halo":13.6,"sigma_star_kms":260.0,"spin_a":0.85,"ambient_ne_cm3":0.06,"ambient_temp_k":3e7}"#,
            ))
            .unwrap();
        let resp_sc = app.clone().oneshot(req_sc).await.unwrap();
        assert_eq!(resp_sc.status(), StatusCode::OK);
        let body_sc = resp_sc.into_body().collect().await.unwrap().to_bytes();
        let json_sc: serde_json::Value = serde_json::from_slice(&body_sc).unwrap();
        assert_json_all_finite(&json_sc, "scaling");
        assert!(json_sc["mdot_bondi_msun_yr"].as_f64().unwrap() > 0.0);
        assert!(json_sc["feedback_track"].as_array().unwrap().len() >= 20);

        // 4. GET /api/agn/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/agn/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let body_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&body_bm).unwrap();
        assert_json_all_finite(&json_bm, "benchmarks");
        assert!(json_bm["objects"].as_array().unwrap().len() >= 10);
        assert!(json_bm["references"].as_array().unwrap().len() >= 8);

        // 5. POST /api/agn/export (both CSV and ApJ LaTeX)
        for fmt in ["csv", "latex"] {
            let req_exp = Request::builder()
                .method("POST")
                .uri("/api/agn/export")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"format":"{fmt}","scope":"combined"}}"#
                )))
                .unwrap();
            let resp_exp = app.clone().oneshot(req_exp).await.unwrap();
            assert_eq!(resp_exp.status(), StatusCode::OK);
            let body_exp = resp_exp.into_body().collect().await.unwrap().to_bytes();
            let json_exp: serde_json::Value = serde_json::from_slice(&body_exp).unwrap();
            assert_json_all_finite(&json_exp, "export");
            let content = json_exp["content"].as_str().unwrap();
            assert!(!content.is_empty());
            if fmt == "latex" {
                assert!(content.contains("\\begin{deluxetable*}"));
            } else {
                assert!(content.contains("SED_SUMMARY"));
            }
        }
    }
}
