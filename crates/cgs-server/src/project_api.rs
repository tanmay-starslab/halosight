//! Axum HTTP handlers for Wave 60C (Issue #258 — Studio Project Bundler `.cgsproj.json`,
//! Shareable Deep-Link URLs & Workspace Reproducibility Manager):
//! - `GET /api/project/templates`: Return the 5 curated reproducible starter project templates.
//! - `POST /api/project/validate`: Validate & normalize a `.cgsproj.json` bundle, verifying
//!   its deterministic integrity fingerprint and returning its compact deep-link query and
//!   JOSS / ApJ reproducibility snippets.
//! - `POST /api/project/export-citation`: Export a reproducibility card as Markdown, BibTeX,
//!   or plain-text Methods paragraph.

use crate::api_helpers::{bad_request, internal_error, truncate_error_value};
use axum::{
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

const MAX_PROJECT_TAGS: usize = 128;
const MAX_PROJECT_IONS: usize = 64;
const MAX_PROJECT_ID_CHARS: usize = 160;
const MAX_PROJECT_SCHEMA_CHARS: usize = 32;
const MAX_PROJECT_META_CHARS: usize = 64;
const MAX_PROJECT_TAG_CHARS: usize = 64;
const MAX_PROJECT_ION_CHARS: usize = 32;
const MAX_PROJECT_FINGERPRINT_CHARS: usize = 128;
const MAX_PROJECT_FORMAT_ERROR_CHARS: usize = 32;

fn validate_no_nul_or_control(field: &str, value: &str, max_chars: usize) -> Result<(), String> {
    if value.contains('\0') {
        return Err(format!("Invalid {field}: contains NUL byte"));
    }
    let trimmed = value.trim();
    if trimmed.chars().any(char::is_control) {
        return Err(format!("Invalid {field}: control characters are not permitted"));
    }
    if trimmed.chars().count() > max_chars {
        return Err(format!(
            "Invalid {field}: exceeds maximum length ({max_chars} chars)"
        ));
    }
    Ok(())
}

fn validate_project_identifier(field: &str, value: &str, max_chars: usize) -> Result<(), String> {
    validate_no_nul_or_control(field, value, max_chars)?;
    let trimmed = value.trim();
    if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') {
        return Err(format!(
            "Invalid {field}: path traversal ('..') and slashes are not permitted"
        ));
    }
    Ok(())
}

/// Enforce safety and resource bounds on caller-supplied [`CgsProjectBundle`] metadata before
/// normalization/citation export while leaving semantic empty/tamper checks to `cgs-core`.
fn validate_project_bundle_input(bundle: &CgsProjectBundle) -> Result<(), String> {
    validate_no_nul_or_control("schema_version", &bundle.schema_version, MAX_PROJECT_SCHEMA_CHARS)?;
    validate_no_nul_or_control("app_version", &bundle.app_version, MAX_PROJECT_META_CHARS)?;
    validate_no_nul_or_control("created_utc", &bundle.created_utc, MAX_PROJECT_META_CHARS)?;
    if bundle.title.contains('\0') {
        return Err("Invalid title: contains NUL byte".to_string());
    }
    if bundle.author.contains('\0') {
        return Err("Invalid author: contains NUL byte".to_string());
    }
    if bundle.notes.contains('\0') {
        return Err("Invalid notes: contains NUL byte".to_string());
    }
    validate_no_nul_or_control("ui_mode", &bundle.ui_mode, MAX_PROJECT_SCHEMA_CHARS)?;
    validate_no_nul_or_control("theme", &bundle.theme, MAX_PROJECT_SCHEMA_CHARS)?;
    validate_project_identifier("dataset.id", &bundle.dataset.id, MAX_PROJECT_ID_CHARS)?;
    validate_no_nul_or_control(
        "dataset.simulation_code",
        &bundle.dataset.simulation_code,
        MAX_PROJECT_ID_CHARS,
    )?;
    validate_no_nul_or_control(
        "dataset.halo_id",
        &bundle.dataset.halo_id,
        MAX_PROJECT_ID_CHARS,
    )?;
    validate_no_nul_or_control(
        "viewport.layer",
        &bundle.viewport.layer,
        MAX_PROJECT_ION_CHARS,
    )?;
    validate_no_nul_or_control(
        "viewport.palette",
        &bundle.viewport.palette,
        MAX_PROJECT_META_CHARS,
    )?;
    validate_no_nul_or_control(
        "viewport.stretch",
        &bundle.viewport.stretch,
        MAX_PROJECT_SCHEMA_CHARS,
    )?;
    if let Some(lab) = &bundle.active_lab {
        validate_project_identifier("active_lab.lab_id", &lab.lab_id, MAX_PROJECT_ID_CHARS)?;
        if let Some(preset_id) = &lab.preset_id {
            validate_project_identifier("active_lab.preset_id", preset_id, MAX_PROJECT_ID_CHARS)?;
        }
    }
    if bundle.tags.len() > MAX_PROJECT_TAGS {
        return Err(format!(
            "Invalid tags: exceeds maximum count ({MAX_PROJECT_TAGS})"
        ));
    }
    for tag in &bundle.tags {
        validate_no_nul_or_control("tags entry", tag, MAX_PROJECT_TAG_CHARS)?;
    }
    if bundle.sightline.ions.len() > MAX_PROJECT_IONS {
        return Err(format!(
            "Invalid sightline.ions: exceeds maximum count ({MAX_PROJECT_IONS})"
        ));
    }
    for ion in &bundle.sightline.ions {
        validate_no_nul_or_control("sightline.ions entry", ion, MAX_PROJECT_ION_CHARS)?;
    }
    validate_no_nul_or_control(
        "fingerprint",
        &bundle.fingerprint,
        MAX_PROJECT_FINGERPRINT_CHARS,
    )?;
    Ok(())
}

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
        Err(e) => internal_error(format!("Project templates failed: {e}")),
    }
}

/// `POST /api/project/validate`
pub async fn project_validate_handler(Json(input): Json<ProjectValidateApiInput>) -> Response {
    let bundle = input.into_bundle();
    if let Err(msg) = validate_project_bundle_input(&bundle) {
        return bad_request(msg);
    }
    let res = tokio::task::spawn_blocking(move || validate_and_normalize_bundle(bundle)).await;

    match res {
        Ok(report) => Json(report).into_response(),
        Err(e) => internal_error(format!("Project validation failed: {e}")),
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
        return bad_request(format!(
            "Unsupported citation export format '{}'. Supported: markdown, md, bibtex, bib, methods, text, txt",
            truncate_error_value(&fmt_key, MAX_PROJECT_FORMAT_ERROR_CHARS)
        ));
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
    if let Err(msg) = validate_project_bundle_input(&bundle) {
        return bad_request(msg);
    }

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
        Ok(Err(msg)) => bad_request(format!("Invalid project bundle: {msg}")),
        Err(e) => internal_error(format!("Citation export failed: {e}")),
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

    #[test]
    fn slugify_filename_strips_traversal_controls_and_caps_length() {
        assert_eq!(super::slugify_filename(""), "cgs_project");
        assert_eq!(super::slugify_filename("___"), "cgs_project");
        assert_eq!(super::slugify_filename("../../etc/passwd"), "etc_passwd");
        assert_eq!(super::slugify_filename("a\0b\nc/d"), "a_b_c_d");
        let long = super::slugify_filename(&"alpha_".repeat(20));
        assert!(long.len() <= 40, "{long}");
        assert!(!long.ends_with('_'), "{long}");
    }

    #[tokio::test]
    async fn validate_and_export_reject_traversal_control_chars_and_unbounded_lists() {
        let tmp_dir = crate::test_temp::unique_test_dir("cgs-r7-project-edges");
        let app = build_router(AppState::new("nonexistent-ui-dir", &tmp_dir));

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/project/templates")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let tpl: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        let base_bundle = tpl["templates"][0]["bundle"].clone();

        // Multiline research notes without NUL remain valid
        let mut multiline = base_bundle.clone();
        multiline["notes"] = serde_json::json!("Line 1\nLine 2");
        multiline.as_object_mut().unwrap().remove("fingerprint");
        let (st, ok_rep) = post_json(&app, "/api/project/validate", multiline.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{ok_rep}");
        assert_eq!(ok_rep["valid"], true, "{ok_rep}");

        let mut bad_bundles: Vec<serde_json::Value> = Vec::new();
        for bad_id in [
            "../secret",
            "cgm/488530",
            "cgm\\488530",
            "cgm\0id",
            "cgm\nid",
            &"a".repeat(161),
        ] {
            let mut b = base_bundle.clone();
            b["dataset"]["id"] = serde_json::json!(bad_id);
            bad_bundles.push(b);
        }
        for bad_lab in ["../lab", "a/b", "lab\0x"] {
            let mut b = base_bundle.clone();
            b["active_lab"] = serde_json::json!({ "lab_id": bad_lab, "preset_id": "ok" });
            bad_bundles.push(b);
        }
        for bad_preset in ["../preset", "a\\b", "preset\nx"] {
            let mut b = base_bundle.clone();
            b["active_lab"] = serde_json::json!({ "lab_id": "outflows-lab", "preset_id": bad_preset });
            bad_bundles.push(b);
        }
        let mut nul_notes = base_bundle.clone();
        nul_notes["notes"] = serde_json::json!("ok\0nul");
        bad_bundles.push(nul_notes);

        let mut too_many_tags = base_bundle.clone();
        too_many_tags["tags"] = serde_json::json!((0..129).map(|i| format!("t{i}")).collect::<Vec<_>>());
        bad_bundles.push(too_many_tags);

        let mut bad_tag = base_bundle.clone();
        bad_tag["tags"] = serde_json::json!(["ok", "bad\ntag"]);
        bad_bundles.push(bad_tag);

        let mut too_many_ions = base_bundle.clone();
        too_many_ions["sightline"]["ions"] =
            serde_json::json!((0..65).map(|i| format!("I{i}")).collect::<Vec<_>>());
        bad_bundles.push(too_many_ions);

        let mut long_fp = base_bundle.clone();
        long_fp["fingerprint"] = serde_json::json!("f".repeat(129));
        bad_bundles.push(long_fp);

        for b in bad_bundles {
            let (st_v, rep_v) = post_json(&app, "/api/project/validate", b.to_string()).await;
            assert_eq!(st_v, StatusCode::BAD_REQUEST, "{b}: {rep_v}");
            assert!(rep_v["error"].is_string(), "{rep_v}");

            let (st_e, rep_e) = post_json(
                &app,
                "/api/project/export-citation",
                serde_json::json!({ "format": "bibtex", "bundle": b }).to_string(),
            )
            .await;
            assert_eq!(st_e, StatusCode::BAD_REQUEST, "{b}: {rep_e}");
            assert!(rep_e["error"].is_string(), "{rep_e}");
        }

        // Oversize / control-char format string is truncated and stripped in the 400 error
        let huge_fmt = format!("bad\n{}", "z".repeat(200));
        let (st_f, rep_f) = post_json(
            &app,
            "/api/project/export-citation",
            serde_json::json!({ "format": huge_fmt }).to_string(),
        )
        .await;
        assert_eq!(st_f, StatusCode::BAD_REQUEST, "{rep_f}");
        let msg = rep_f["error"].as_str().unwrap();
        assert!(!msg.contains('\n'), "{msg}");
        assert!(!msg.contains(&"z".repeat(100)), "{msg}");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
