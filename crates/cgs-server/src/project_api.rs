//! Axum HTTP handlers for Wave 60C (Issue #258 — Studio Project Bundler `.cgsproj.json`,
//! Shareable Deep-Link URLs & Workspace Reproducibility Manager):
//! - `GET /api/project/templates`: Return the 5 curated reproducible starter project templates.
//! - `POST /api/project/validate`: Validate & normalize a `.cgsproj.json` bundle, verifying
//!   its deterministic integrity fingerprint and returning its compact deep-link query and
//!   JOSS / ApJ reproducibility snippets.
//! - `POST /api/project/export-citation`: Export a reproducibility card as Markdown, BibTeX,
//!   or plain-text Methods paragraph.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::project_bundle::{
    builtin_project_templates, halosight_software_bibtex, validate_and_normalize_bundle,
    CgsProjectBundle,
    ProjectTemplateEntry, PROJECT_BUNDLE_SCHEMA_VERSION,
};
use cgs_core::ENGINE_VERSION;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
pub struct ProjectTemplatesApiResponse {
    pub schema_version: String,
    pub app_version: String,
    pub count: usize,
    pub templates: Vec<ProjectTemplateEntry>,
}

/// Accepts either a raw `CgsProjectBundle` JSON payload OR a wrapped `{ "bundle": ... }`.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum ProjectValidateApiInput {
    Wrapped { bundle: Box<CgsProjectBundle> },
    Direct(Box<CgsProjectBundle>),
}

impl ProjectValidateApiInput {
    fn into_bundle(self) -> CgsProjectBundle {
        match self {
            Self::Wrapped { bundle } => *bundle,
            Self::Direct(bundle) => *bundle,
        }
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ProjectExportCitationApiRequest {
    /// `"markdown"` (or `"md"`), `"bibtex"` (or `"bib"`), or `"methods"` (`"text"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub bundle: Option<CgsProjectBundle>,
}

#[derive(Debug, Serialize)]
pub struct ProjectExportCitationApiResponse {
    pub format: String,
    pub filename: String,
    pub fingerprint: String,
    pub short_fnv1a: String,
    pub suite_citation_key: String,
    pub content: String,
}

fn slugify_filename(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_sep = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_sep = false;
        } else if !prev_sep && !out.is_empty() {
            out.push('_');
            prev_sep = true;
        }
        if out.len() >= 40 {
            break;
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() {
        "cgs_project".to_string()
    } else {
        trimmed.to_string()
    }
}

/// `GET /api/project/templates`
pub async fn project_templates_handler() -> Response {
    let res = tokio::task::spawn_blocking(|| {
        let templates = builtin_project_templates();
        ProjectTemplatesApiResponse {
            schema_version: PROJECT_BUNDLE_SCHEMA_VERSION.to_string(),
            app_version: ENGINE_VERSION.to_string(),
            count: templates.len(),
            templates,
        }
    })
    .await;

    match res {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Project templates failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/project/validate`
pub async fn project_validate_handler(Json(input): Json<ProjectValidateApiInput>) -> Response {
    let bundle = input.into_bundle();
    let res = tokio::task::spawn_blocking(move || validate_and_normalize_bundle(bundle)).await;

    match res {
        Ok(report) => Json(report).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Project validation failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/project/export-citation`
pub async fn project_export_citation_handler(
    Json(req): Json<ProjectExportCitationApiRequest>,
) -> Response {
    let fmt_key = req
        .format
        .as_deref()
        .unwrap_or("markdown")
        .trim()
        .to_ascii_lowercase();
    if !matches!(
        fmt_key.as_str(),
        "" | "markdown" | "md" | "bibtex" | "bib" | "methods" | "text" | "txt"
    ) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unsupported citation export format '{fmt_key}'. Supported: markdown, md, bibtex, bib, methods, text, txt")
            })),
        )
            .into_response();
    }
    let Some(bundle) = req.bundle else {
        // No project supplied (e.g. the AI `export_citations` tool): cite the software only,
        // never a dataset the caller did not name.
        let bib = halosight_software_bibtex(ENGINE_VERSION, None);
        let (format, ext, content) = match fmt_key.as_str() {
            "bibtex" | "bib" => ("bibtex", "bib", bib),
            "methods" | "text" | "txt" => (
                "methods",
                "txt",
                format!("Analysis used HaloSight v{ENGINE_VERSION} (Singh et al., JOSS in prep.). No project bundle was supplied, so no dataset or simulation suite is cited."),
            ),
            _ => (
                "markdown",
                "md",
                format!("# HaloSight Citation\n\nNo project bundle was supplied, so only the software is cited.\n\n```bibtex\n{bib}\n```\n"),
            ),
        };
        return Json(ProjectExportCitationApiResponse {
            format: format.to_string(),
            filename: format!("cgs_halosight_citation.{ext}"),
            fingerprint: String::new(),
            short_fnv1a: String::new(),
            suite_citation_key: String::new(),
            content,
        })
        .into_response();
    };

    let res = tokio::task::spawn_blocking(move || {
        let report = validate_and_normalize_bundle(bundle);
        if !report.valid {
            return Err(report.errors.join(" "));
        }
        let slug = slugify_filename(&report.normalized.title);
        let (format, ext, content) = match fmt_key.as_str() {
            "bibtex" | "bib" => ("bibtex", "bib", report.reproducibility.bibtex),
            "methods" | "text" | "txt" => ("methods", "txt", report.reproducibility.methods_text),
            _ => ("markdown", "md", report.reproducibility.markdown),
        };
        Ok(ProjectExportCitationApiResponse {
            format: format.to_string(),
            filename: format!("cgs_{slug}_reproducibility.{ext}"),
            fingerprint: report.computed_fingerprint,
            short_fnv1a: report.short_fnv1a,
            suite_citation_key: report.reproducibility.suite_citation_key,
            content,
        })
    })
    .await;

    match res {
        Ok(Ok(resp)) => Json(resp).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": format!("Invalid project bundle: {msg}") })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Citation export failed: {e}") })),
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

    #[tokio::test]
    async fn test_project_bundler_api_routes_roundtrip() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w60c-project-api-test"),
        );
        let app = build_router(state);

        // 1. GET /api/project/templates -> 5 curated templates
        let req_tpl = Request::builder()
            .method("GET")
            .uri("/api/project/templates")
            .body(Body::empty())
            .unwrap();
        let resp_tpl = app.clone().oneshot(req_tpl).await.unwrap();
        assert_eq!(resp_tpl.status(), StatusCode::OK);
        let bytes_tpl = resp_tpl.into_body().collect().await.unwrap().to_bytes();
        let json_tpl: serde_json::Value = serde_json::from_slice(&bytes_tpl).unwrap();
        assert_eq!(json_tpl["count"].as_u64(), Some(5));
        let templates = json_tpl["templates"].as_array().unwrap();
        assert_eq!(templates.len(), 5);

        // 2. POST /api/project/validate with first template bundle
        let first_bundle = templates[0]["bundle"].clone();
        let req_val = Request::builder()
            .method("POST")
            .uri("/api/project/validate")
            .header("content-type", "application/json")
            .body(Body::from(first_bundle.to_string()))
            .unwrap();
        let resp_val = app.clone().oneshot(req_val).await.unwrap();
        assert_eq!(resp_val.status(), StatusCode::OK);
        let bytes_val = resp_val.into_body().collect().await.unwrap().to_bytes();
        let json_val: serde_json::Value = serde_json::from_slice(&bytes_val).unwrap();
        assert_eq!(json_val["valid"].as_bool(), Some(true));
        assert_eq!(json_val["fingerprint_verified"].as_bool(), Some(true));
        assert_eq!(json_val["tamper_detected"].as_bool(), Some(false));
        assert!(json_val["deep_link_query"]
            .as_str()
            .unwrap()
            .starts_with("?mode="));

        // 3. POST /api/project/validate with tampered bundle
        let mut tampered = first_bundle.clone();
        tampered["title"] = serde_json::json!("Tampered Title Without New Hash");
        let req_tamper = Request::builder()
            .method("POST")
            .uri("/api/project/validate")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({ "bundle": tampered }).to_string(),
            ))
            .unwrap();
        let resp_tamper = app.clone().oneshot(req_tamper).await.unwrap();
        assert_eq!(resp_tamper.status(), StatusCode::OK);
        let bytes_tamper = resp_tamper.into_body().collect().await.unwrap().to_bytes();
        let json_tamper: serde_json::Value = serde_json::from_slice(&bytes_tamper).unwrap();
        assert_eq!(json_tamper["valid"].as_bool(), Some(false));
        assert_eq!(json_tamper["tamper_detected"].as_bool(), Some(true));

        // 4. POST /api/project/export-citation (markdown + bibtex)
        for (fmt, expected_ext, marker) in [
            ("markdown", ".md", "# HaloSight Reproducibility Card"),
            ("bibtex", ".bib", "@software{HaloSight_v"),
        ] {
            let body = serde_json::json!({
                "format": fmt,
                "bundle": first_bundle,
            });
            let req_exp = Request::builder()
                .method("POST")
                .uri("/api/project/export-citation")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let resp_exp = app.clone().oneshot(req_exp).await.unwrap();
            assert_eq!(resp_exp.status(), StatusCode::OK);
            let bytes_exp = resp_exp.into_body().collect().await.unwrap().to_bytes();
            let json_exp: serde_json::Value = serde_json::from_slice(&bytes_exp).unwrap();
            assert!(json_exp["filename"]
                .as_str()
                .unwrap()
                .ends_with(expected_ext));
            assert!(json_exp["content"].as_str().unwrap().contains(marker));
        }
    }

    async fn post_json(app: &axum::Router, uri: &str, body: String) -> (StatusCode, serde_json::Value) {
        let req = Request::builder()
            .method("POST")
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(body))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    /// Audit r1: empty input must not become a valid, verified TNG50 Subhalo 488530 project.
    #[tokio::test]
    async fn empty_or_unsigned_project_bundles_are_not_reported_as_verified() {
        let app = build_router(AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r1-project-empty"),
        ));

        for body in ["{}", "[]", r#"{"bundle":{}}"#] {
            let (status, rep) = post_json(&app, "/api/project/validate", body.to_string()).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            assert_eq!(rep["valid"], false, "{body}: {rep}");
            assert_eq!(rep["fingerprint_verified"], false, "{body}");
            assert_eq!(rep["fingerprint_status"], "absent", "{body}");
            assert_eq!(rep["normalized"]["dataset"]["id"], "", "{body}");
            assert_eq!(rep["normalized"]["dataset"]["simulation_code"], "", "{body}");
            let errors = rep["errors"].to_string();
            assert!(errors.contains("dataset.id"), "{body}: {errors}");
            let text = rep.to_string();
            assert!(!text.contains("488530") && !text.contains("Nelson2019"), "{body}: {text}");
        }

        // A template with its fingerprint removed and the title edited is valid but unverified.
        let (_, tpl) = {
            let req = Request::builder()
                .uri("/api/project/templates")
                .body(Body::empty())
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            ((), serde_json::from_slice::<serde_json::Value>(&bytes).unwrap())
        };
        let mut unsigned = tpl["templates"][0]["bundle"].clone();
        unsigned.as_object_mut().unwrap().remove("fingerprint");
        unsigned["title"] = serde_json::json!("Edited title");
        let (status, rep) = post_json(&app, "/api/project/validate", unsigned.to_string()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(rep["valid"], true, "{rep}");
        assert_eq!(rep["fingerprint_verified"], false);
        assert_eq!(rep["fingerprint_status"], "absent");
        assert_eq!(rep["tamper_detected"], false);

        // An unknown suite is not cited as TNG50.
        let mut other = unsigned.clone();
        other["dataset"] = serde_json::json!({ "id": "my-run", "simulation_code": "Custom SPH run", "halo_id": "h1" });
        let (status, rep) = post_json(&app, "/api/project/validate", other.to_string()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(rep["reproducibility"]["suite_citation_key"], "");
        let bib = rep["reproducibility"]["bibtex"].as_str().unwrap();
        assert!(!bib.contains("Nelson2019"), "{bib}");
        let methods = rep["reproducibility"]["methods_text"].as_str().unwrap();
        assert!(!methods.contains("follow ."), "{methods}");

        // Malformed JSON is a client error.
        let (status, _) = post_json(&app, "/api/project/validate", "{not json".to_string()).await;
        assert!(status.is_client_error(), "{status}");
    }

    /// Malformed and oversized bodies are refused with a JSON error, never parsed as a project.
    #[tokio::test]
    async fn malformed_and_oversized_project_bodies_return_json_errors() {
        let app = build_router(AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r1-project-limits"),
        ));
        for uri in ["/api/project/validate", "/api/project/export-citation"] {
            let (status, json) = post_json(&app, uri, "{not json".to_string()).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}: {json}");
            assert!(json["error"].is_string(), "{uri}: {json}");

            // axum's default 2 MiB body limit applies to these routes
            let big = format!(r#"{{"notes":"{}"}}"#, "x".repeat(3 * 1024 * 1024));
            let (status, json) = post_json(&app, uri, big).await;
            assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{uri}: {json}");
            assert!(json["error"].is_string(), "{uri}: {json}");
        }
    }

    #[tokio::test]
    async fn export_citation_without_bundle_cites_software_only_and_rejects_invalid_bundles() {
        let app = build_router(AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r1-project-cite"),
        ));
        // No bundle (the AI export_citations tool sends only a format): software only.
        for fmt in ["bibtex", "markdown", "methods"] {
            let body = serde_json::json!({ "format": fmt }).to_string();
            let (status, json) = post_json(&app, "/api/project/export-citation", body).await;
            assert_eq!(status, StatusCode::OK, "{fmt}: {json}");
            let content = json["content"].as_str().unwrap();
            assert!(content.contains("HaloSight"), "{fmt}: {content}");
            assert!(!content.contains("488530") && !content.contains("TNG") && !content.contains("Nelson"), "{fmt}: {content}");
            assert_eq!(json["suite_citation_key"], "");
            assert_eq!(json["fingerprint"], "");
        }
        // An empty or invalid bundle is refused instead of filled in.
        let (status, json) =
            post_json(&app, "/api/project/export-citation", r#"{"format":"bibtex","bundle":{}}"#.to_string()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
        assert!(json["error"].as_str().unwrap().contains("dataset.id"), "{json}");
    }
}
