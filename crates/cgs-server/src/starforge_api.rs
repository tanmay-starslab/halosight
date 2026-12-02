//! Axum HTTP handlers for Wave 52B (Issue #209 — STARFORGE Sub-pc GMC & Individual Star-Formation Lab):
//! - `POST /api/starforge/analyze` — Run GMC column map, `PartType5` protostar/jet catalog,
//!   IMF vs Chabrier (2005) / Kroupa (2001) KS & $\chi^2$, log-normal + power-law $N$-PDF,
//!   exact virial state $\alpha_{\rm vir}$, $\mathrm{SFE}(t)$, and feedback budget.
//! - `GET /api/starforge/presets` — Return all 5 calibrated STARFORGE cloud presets, scale ladder
//!   placement, native GIZMO/STARFORGE `PartType0`/`PartType5` schema spec, and `starforge-tools` guide.
//! - `POST /api/starforge/export` — Export CSV, ApJ `deluxetable*` LaTeX, and Auto-BibTeX (CC-BY 4.0).

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::starforge_gmc::{
    analyze_starforge_gmc, builtin_starforge_presets, default_starforge_schema_inspection,
    format_starforge_apj_latex, format_starforge_bibtex, format_starforge_csv,
    starforge_data_guide, starforge_scale_ladder, ScaleLadderTier, StarforgeAnalyzeRequest,
    StarforgeCloudPreset, StarforgeDataGuide, StarforgePresetId, StarforgeSchemaInspection,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
pub struct StarforgePresetsResponse {
    pub presets: Vec<StarforgeCloudPreset>,
    pub scale_ladder: Vec<ScaleLadderTier>,
    pub schema_inspection: StarforgeSchemaInspection,
    pub data_guide: StarforgeDataGuide,
}

#[derive(Debug, Deserialize, Default)]
pub struct StarforgeExportRequest {
    #[serde(flatten)]
    pub analyze: StarforgeAnalyzeRequest,
    /// Export format: `"csv"`, `"latex"`, `"bibtex"`, or `"all"` (default).
    #[serde(default)]
    pub format: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct StarforgeExportResponse {
    pub preset_id: String,
    pub format: String,
    pub filename: String,
    pub csv: Option<String>,
    pub apj_latex: Option<String>,
    pub bibtex: Option<String>,
    pub attribution: String,
}

/// `GET /api/starforge/presets` — List calibrated STARFORGE cloud presets & scale placement.
pub async fn starforge_presets_handler() -> Response {
    Json(StarforgePresetsResponse {
        presets: builtin_starforge_presets(),
        scale_ladder: starforge_scale_ladder(),
        schema_inspection: default_starforge_schema_inspection(),
        data_guide: starforge_data_guide(),
    })
    .into_response()
}

fn validate_starforge_request(req: &StarforgeAnalyzeRequest) -> Result<(), String> {
    if let Some(id) = req.preset_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if StarforgePresetId::from_str_loose(id).is_none() {
            return Err(format!("Unknown STARFORGE cloud preset '{id}'"));
        }
    }
    if let Some(t) = req.t_over_tff {
        if !t.is_finite() || t <= 0.0 {
            return Err(format!("t_over_tff must be a finite positive number, got {t}"));
        }
    }
    if let Some(a) = req.alpha_vir_override {
        if !a.is_finite() || a <= 0.0 {
            return Err(format!(
                "alpha_vir_override must be a finite positive number, got {a}"
            ));
        }
    }
    if let Some(g) = req.grid_size {
        if g == 0 || g > 512 {
            return Err(format!("grid_size must be in 1..=512, got {g}"));
        }
    }
    Ok(())
}

/// `POST /api/starforge/analyze` — Compute full STARFORGE Sub-pc GMC physics diagnostics.
pub async fn starforge_analyze_handler(Json(req): Json<StarforgeAnalyzeRequest>) -> Response {
    if let Err(msg) = validate_starforge_request(&req) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
    let res = tokio::task::spawn_blocking(move || analyze_starforge_gmc(&req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("STARFORGE GMC analysis task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/starforge/export` — Generate CSV, ApJ `deluxetable*` LaTeX, and Auto-BibTeX.
pub async fn starforge_export_handler(Json(req): Json<StarforgeExportRequest>) -> Response {
    if let Err(msg) = validate_starforge_request(&req.analyze) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
    let fmt = req
        .format
        .as_deref()
        .unwrap_or("all")
        .trim()
        .to_ascii_lowercase();
    if !matches!(
        fmt.as_str(),
        "" | "csv" | "latex" | "tex" | "apj" | "bibtex" | "bib" | "all"
    ) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unsupported export format '{fmt}'. Supported: csv, latex, tex, apj, bibtex, bib, all")
            })),
        )
            .into_response();
    }
    let analyze_req = req.analyze;
    let res = tokio::task::spawn_blocking(move || {
        let analysis = analyze_starforge_gmc(&analyze_req);
        let preset_id = analysis.preset.id.clone();
        let (csv, apj_latex, bibtex, filename) = match fmt.as_str() {
            "csv" => (
                Some(format_starforge_csv(&analysis)),
                None,
                None,
                format!("starforge_{preset_id}.csv"),
            ),
            "latex" | "tex" | "apj" => (
                None,
                Some(format_starforge_apj_latex(&analysis)),
                None,
                format!("starforge_{preset_id}.tex"),
            ),
            "bibtex" | "bib" => (
                None,
                None,
                Some(format_starforge_bibtex()),
                format!("starforge_{preset_id}.bib"),
            ),
            _ => (
                Some(format_starforge_csv(&analysis)),
                Some(format_starforge_apj_latex(&analysis)),
                Some(format_starforge_bibtex()),
                format!("starforge_{preset_id}_bundle.json"),
            ),
        };
        StarforgeExportResponse {
            preset_id,
            format: fmt,
            filename,
            csv,
            apj_latex,
            bibtex,
            attribution: "CC-BY 4.0: Dávid Guszejnov, Mike Grudić, and the STARFORGE Project"
                .to_string(),
        }
    })
    .await;

    match res {
        Ok(payload) => Json(payload).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("STARFORGE export task failed: {e}") })),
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

    fn assert_no_nan_or_inf(value: &serde_json::Value) {
        match value {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    assert!(f.is_finite(), "Found non-finite float in JSON: {f}");
                }
            }
            serde_json::Value::Array(arr) => {
                for item in arr {
                    assert_no_nan_or_inf(item);
                }
            }
            serde_json::Value::Object(map) => {
                for (k, v) in map {
                    if let serde_json::Value::String(s) = v {
                        assert!(
                            s != "NaN" && s != "Infinity" && s != "-Infinity",
                            "Found NaN/Inf string at key {k}: {s}"
                        );
                    }
                    assert_no_nan_or_inf(v);
                }
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn test_starforge_http_endpoints_and_no_nan_inf() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w52b-starforge-test"),
        );
        let app = build_router(state);

        // 1. GET /api/starforge/presets
        let req_p = Request::builder()
            .method("GET")
            .uri("/api/starforge/presets")
            .body(Body::empty())
            .unwrap();
        let resp_p = app.clone().oneshot(req_p).await.unwrap();
        assert_eq!(resp_p.status(), StatusCode::OK);
        let p_bytes = resp_p.into_body().collect().await.unwrap().to_bytes();
        let p_json: serde_json::Value = serde_json::from_slice(&p_bytes).unwrap();
        assert_no_nan_or_inf(&p_json);
        assert_eq!(p_json["presets"].as_array().unwrap().len(), 5);
        assert!(p_json["scale_ladder"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["is_starforge"] == true));

        // 2. POST /api/starforge/analyze across all 5 presets
        for preset in [
            "m2e4_fiducial",
            "m2e4_no_jets",
            "m2e5_massive",
            "low_z_01zsun",
            "strong_b_magnetized",
        ] {
            let body_str = format!(
                r#"{{"preset_id":"{preset}","t_over_tff":1.25,"grid_size":48}}"#
            );
            let req_a = Request::builder()
                .method("POST")
                .uri("/api/starforge/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp_a = app.clone().oneshot(req_a).await.unwrap();
            assert_eq!(resp_a.status(), StatusCode::OK);
            let a_bytes = resp_a.into_body().collect().await.unwrap().to_bytes();
            let a_text = std::str::from_utf8(&a_bytes).unwrap();
            assert!(!a_text.contains("NaN") && !a_text.contains("Infinity"));
            let a_json: serde_json::Value = serde_json::from_slice(&a_bytes).unwrap();
            assert_no_nan_or_inf(&a_json);
            assert_eq!(a_json["preset"]["id"], preset);
            assert!(a_json["virial"]["alpha_vir"].as_f64().unwrap() > 0.0);
            assert!(a_json["imf"]["bins"].as_array().unwrap().len() >= 10);
            assert!(a_json["npdf"]["bins"].as_array().unwrap().len() >= 15);
            assert!(a_json["sfe_timeline"].as_array().unwrap().len() >= 20);
        }

        // 3. POST /api/starforge/export
        let req_e = Request::builder()
            .method("POST")
            .uri("/api/starforge/export")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset_id":"m2e4_fiducial","t_over_tff":1.3,"format":"all"}"#,
            ))
            .unwrap();
        let resp_e = app.oneshot(req_e).await.unwrap();
        assert_eq!(resp_e.status(), StatusCode::OK);
        let e_bytes = resp_e.into_body().collect().await.unwrap().to_bytes();
        let e_json: serde_json::Value = serde_json::from_slice(&e_bytes).unwrap();
        assert_no_nan_or_inf(&e_json);
        assert!(e_json["csv"].as_str().unwrap().contains("SECTION: imf_bins"));
        assert!(e_json["apj_latex"].as_str().unwrap().contains("deluxetable*"));
        assert!(e_json["bibtex"].as_str().unwrap().contains("Grudic2021"));
        assert!(e_json["bibtex"].as_str().unwrap().contains("Grudic2022"));
        assert!(e_json["bibtex"].as_str().unwrap().contains("Guszejnov2021"));
        assert!(e_json["bibtex"].as_str().unwrap().contains("Guszejnov2022"));
    }
}
