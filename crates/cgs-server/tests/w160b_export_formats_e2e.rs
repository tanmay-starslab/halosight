//! Wave 160B: End-to-End Data-Export Format Quality & Regression Tests.
//!
//! Verifies all HaloSight export pipelines:
//! - FITS 2D/3D exports (`POST /api/export/fits-2d`, `POST /api/export/fits-cube`, `fits_export`, `fits_writer`):
//!   valid FITS 4.0 headers, WCS/BUNIT compliance (`dimensionless` -> `""`), 2880-byte alignment, zero `±Inf` leaks.
//! - Spectrum 1D FITS & ASCII exports (`POST /api/spectra/export`): valid headers, finite values, zero `NaN`/`Inf` in ASCII.
//! - Blind finder absorber table CSV & ApJ `deluxetable*` LaTeX exports (`POST /api/spectra/finder-export`):
//!   RFC-4180 CSV escaping, comment newline sanitization, complete LaTeX escaping, zero `NaN`/`Inf` leaks.
//! - BibTeX citation exports (`POST /api/session/bibtex`, `POST /api/project/export-citation`,
//!   `POST /api/export/paper-package`, `vo_interop`, `pdr_astrochem`): balanced braces, valid LaTeX accents,
//!   no broken `{"u}`/`{'e}` escapes, newline-safe `%` comments.

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use cgs_core::{
    blind_finder::{
        format_blind_finder_apj_latex, format_blind_finder_csv, AutoDeblendResult,
        DeblendedComponent, FinderExportPayload,
    },
    fits_export::{
        inspect_fits_header, read_fits_f32_pixels, write_fits_2d, write_fits_3d, FitsWcsMetadata,
        FITS_BLOCK_BYTES,
    },
    io::fits_writer::{
        write_image_fits_2d, write_spectrum_fits_1d, ImageFitsMeta, SpectrumExportMeta,
    },
    pdr_astrochem::pdr_bibtex_refs,
    vo_interop::{generate_citations, CitationContext},
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use tower::ServiceExt;

fn test_app(tag: &str) -> axum::Router {
    let dir = std::env::temp_dir().join(format!(
        "cgs-w160b-{tag}-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::create_dir_all(&dir);
    let state = AppState::new("nonexistent-ui-dir", dir);
    build_router(state)
}

fn assert_bibtex_balanced_and_clean(bib: &str, label: &str) {
    assert!(
        bib.contains('@'),
        "{label}: expected at least one BibTeX @entry"
    );
    let mut depth: i32 = 0;
    for ch in bib.chars() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                assert!(depth >= 0, "{label}: unmatched closing brace in BibTeX");
            }
            _ => {}
        }
    }
    assert_eq!(depth, 0, "{label}: unbalanced braces in BibTeX");
    // Guard against Rust non-raw string literal bugs where \"u -> "u or \'e -> 'e
    assert!(
        !bib.contains("{\"u}") && !bib.contains("{\"o}") && !bib.contains("{\"a}"),
        "{label}: malformed umlaut escape missing backslash in BibTeX"
    );
    assert!(
        !bib.contains("{'e}") && !bib.contains("{'o}") && !bib.contains("{'a}"),
        "{label}: malformed acute accent escape missing backslash in BibTeX"
    );
}

#[test]
fn fits_2d_3d_and_spectrum_writers_never_leak_infinities_or_dimensionless_bunit() {
    // 1. write_fits_2d maps ±Inf to canonical FITS IEEE NaN (never ±Inf)
    let data_2d = vec![1.0_f32, f32::INFINITY, f32::NEG_INFINITY, f32::NAN];
    let meta = FitsWcsMetadata {
        bunit: "Dimensionless".to_string(),
        ..FitsWcsMetadata::default()
    };
    let bytes_2d = write_fits_2d(&data_2d, 2, 2, &meta).expect("write_fits_2d");
    assert_eq!(bytes_2d.len() % FITS_BLOCK_BYTES, 0);
    let (summary_2d, pixels_2d) = read_fits_f32_pixels(&bytes_2d).expect("read_fits_f32_pixels 2D");
    assert_eq!(summary_2d.bunit, "");
    assert_eq!(pixels_2d[0], 1.0);
    assert!(pixels_2d[1].is_nan(), "+Inf must be sanitized to NaN");
    assert!(pixels_2d[2].is_nan(), "-Inf must be sanitized to NaN");
    assert!(pixels_2d[3].is_nan(), "NaN must remain NaN");
    assert!(
        pixels_2d.iter().all(|v| !v.is_infinite()),
        "2D FITS must never contain ±Inf"
    );

    // 2. write_fits_3d maps ±Inf to NaN
    let data_3d = vec![
        0.5_f32,
        f32::INFINITY,
        -2.0,
        f32::NEG_INFINITY,
        1.0,
        2.0,
        3.0,
        4.0,
    ];
    let bytes_3d = write_fits_3d(&data_3d, 2, 2, 2, &meta).expect("write_fits_3d");
    assert_eq!(bytes_3d.len() % FITS_BLOCK_BYTES, 0);
    let (_, pixels_3d) = read_fits_f32_pixels(&bytes_3d).expect("read_fits_f32_pixels 3D");
    assert!(
        pixels_3d.iter().all(|v| !v.is_infinite()),
        "3D FITS must never contain ±Inf"
    );

    // 3. write_image_fits_2d default & explicit "dimensionless" BUNIT normalized to ""
    let default_meta = ImageFitsMeta::default();
    assert_eq!(default_meta.bunit, "");
    let img_meta = ImageFitsMeta {
        bunit: "dimensionless".to_string(),
        ..ImageFitsMeta::default()
    };
    let img_bytes = write_image_fits_2d(&[1.0_f32, f32::INFINITY, -1.0, 2.0], 2, 2, &img_meta);
    assert_eq!(img_bytes.len() % FITS_BLOCK_BYTES, 0);
    let (img_summary, img_pixels) =
        read_fits_f32_pixels(&img_bytes).expect("read_fits_f32_pixels image");
    assert_eq!(img_summary.bunit, "");
    assert!(img_pixels.iter().all(|v| !v.is_infinite()));

    // 4. write_spectrum_fits_1d guards f64 -> f32 overflow (|val| > f32::MAX must not become ±Inf)
    let spec_bytes = write_spectrum_fits_1d(
        &[-100.0, 0.0, 100.0],
        &[1.0, 1e300, -1e300],
        &[0.05, 0.05, 0.05],
        &[0.0, 1.0, 0.0],
        &SpectrumExportMeta::default(),
    )
    .expect("write_spectrum_fits_1d");
    assert_eq!(spec_bytes.len() % FITS_BLOCK_BYTES, 0);
    let (_, spec_pixels) = read_fits_f32_pixels(&spec_bytes).expect("read_fits_f32_pixels 1D");
    assert!(
        spec_pixels.iter().all(|v| !v.is_infinite()),
        "1D spectrum FITS must never contain ±Inf even on f64->f32 overflow"
    );
}

#[tokio::test]
async fn api_fits_2d_3d_and_spectrum_exports_are_valid_and_finite() {
    let app = test_app("fits-and-spectra");

    // 1. POST /api/export/fits-2d (projected)
    let resp_2d = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/export/fits-2d")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "field": "nH",
                        "object_id": "demo-cgm",
                        "axis": "z",
                        "nx": 32,
                        "ny": 32
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_2d.status(), StatusCode::OK);
    let bytes_2d = resp_2d.into_body().collect().await.unwrap().to_bytes();
    let (sum_2d, pix_2d) = read_fits_f32_pixels(&bytes_2d).expect("valid 2D FITS");
    assert_eq!(sum_2d.naxis, 2);
    assert_eq!(sum_2d.axes, vec![32, 32]);
    assert_eq!(sum_2d.bunit, "cm^-2");
    assert_eq!(sum_2d.ctype, vec!["X-KPC", "Y-KPC"]);
    assert!(pix_2d.iter().all(|v| v.is_finite()));

    // 2. POST /api/export/fits-cube (3D)
    let resp_3d = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/export/fits-cube")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "field": "T",
                        "object_id": "demo-cgm",
                        "grid_n": 16
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_3d.status(), StatusCode::OK);
    let bytes_3d = resp_3d.into_body().collect().await.unwrap().to_bytes();
    let (sum_3d, pix_3d) = read_fits_f32_pixels(&bytes_3d).expect("valid 3D FITS");
    assert_eq!(sum_3d.naxis, 3);
    assert_eq!(sum_3d.axes, vec![16, 16, 16]);
    assert_eq!(sum_3d.ctype, vec!["X-KPC", "Y-KPC", "Z-KPC"]);
    assert!(pix_3d.iter().all(|v| v.is_finite()));

    // 3. POST /api/spectra/export (ASCII)
    let resp_ascii = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/spectrum/export")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "format": "ascii",
                        "object": "QSO_J1234",
                        "ion": "OVI_1032",
                        "lambda_rest_a": 1031.9261,
                        "redshift": 0.25,
                        "vel_kms": [-100.0, 0.0, 100.0],
                        "flux": [1.0, 0.45, 0.98],
                        "error": [0.04, 0.04, 0.04],
                        "tau": [0.0, 0.80, 0.02]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_ascii.status(), StatusCode::OK);
    let ascii_text = String::from_utf8(
        resp_ascii
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec(),
    )
    .unwrap();
    assert!(ascii_text.contains("v_kms\tlambda_rest_A\tlambda_obs_A\tflux\terror\ttau"));
    assert!(!ascii_text.contains("NaN") && !ascii_text.contains("inf"));

    // 4. POST /api/spectra/export (FITS)
    let resp_spec_fits = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/spectrum/export")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "format": "fits",
                        "object": "QSO_J1234",
                        "ion": "OVI_1032",
                        "lambda_rest_a": 1031.9261,
                        "redshift": 0.25,
                        "vel_kms": [-100.0, 0.0, 100.0],
                        "flux": [1.0, 0.45, 0.98]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_spec_fits.status(), StatusCode::OK);
    let spec_bytes = resp_spec_fits.into_body().collect().await.unwrap().to_bytes();
    let spec_hdr = inspect_fits_header(&spec_bytes).expect("valid 1D spectrum FITS");
    assert_eq!(spec_hdr.naxis, 2);
    assert_eq!(spec_hdr.axes, vec![3, 4]);
    assert_eq!(spec_hdr.ctype[0], "VELO");
    assert_eq!(spec_hdr.cunit[0], "km/s");
}

#[test]
fn blind_finder_csv_and_latex_escape_special_chars_and_guard_non_finite() {
    let payload = FinderExportPayload {
        object_name: "QSO_100% & $test\nINJECTED,ROW".to_string(),
        instrument: "COS/G130M\r\nEVIL".to_string(),
        systems: vec![],
        deblend: Some(AutoDeblendResult {
            object_name: "QSO_100%".to_string(),
            ion: "O_VI, \"1032\" & 50%".to_string(),
            redshift: 0.25,
            line_ids: vec!["OVI_1032".to_string()],
            resolving_power: Some(18_000.0),
            optimal_n_comp: 1,
            delta_bic_threshold: 6.0,
            n_pix: 100,
            chi2: 98.0,
            chi2_red: 1.05,
            bic: 42.3,
            aic: 39.0,
            log10_n_total: 14.2,
            log10_n_total_err: 0.05,
            converged: true,
            bic_curve: vec![],
            bic_null: None,
            components: vec![DeblendedComponent {
                index: 1,
                v_center_kms: 12.5,
                v_err_kms: f64::NAN,
                log10_n_cm2: 14.2,
                log_n_err_dex: 0.05,
                b_kms: f64::INFINITY,
                b_err_kms: 2.0,
                ew_rest_ma: 85.0,
                ew_rest_err_ma: 5.0,
                z_comp: 0.25004,
                is_saturated: false,
            }],
            transitions: vec![],
            warnings: vec![],
            column: None,
            elapsed_ms: 1.2,
        }),
    };

    let csv = format_blind_finder_csv(&payload);
    // Comment header must NOT break into an unprefixed line
    for line in csv.lines().take(2) {
        assert!(
            line.starts_with('#'),
            "comment line breakout detected: {line}"
        );
    }
    // RFC-4180 escaped ion cell
    assert!(
        csv.contains("\"O_VI, \"\"1032\"\" & 50%\""),
        "expected RFC-4180 escaped ion field in CSV: {csv}"
    );
    // Zero NaN/inf leaks
    assert!(
        !csv.contains("NaN") && !csv.contains("inf") && !csv.contains("Inf"),
        "non-finite float leaked into CSV: {csv}"
    );

    let tex = format_blind_finder_apj_latex(&payload);
    // All LaTeX special characters in object_name and ion must be escaped
    assert!(tex.contains("QSO\\_100\\% \\& \\$test INJECTED,ROW"));
    assert!(tex.contains("O\\_VI, \"1032\" \\& 50\\%"));
    assert!(!tex.contains("NaN") && !tex.contains("inf") && !tex.contains("Inf"));
    assert!(tex.contains("\\nodata"));
}

#[test]
fn bibtex_registries_have_valid_syntax_and_proper_latex_accents() {
    let ctx = CitationContext {
        suite: "TNG50-1".to_string(),
        scale: "cgm".to_string(),
        galaxy_label: "TNG50-Sub488530".to_string(),
        redshift: 0.25,
        cloudy_model: "fg20".to_string(),
        render_mode: "volumetric".to_string(),
        active_overlays: vec!["xray".to_string(), "sz".to_string()],
        active_modules: vec!["kinematics".to_string(), "voigt".to_string()],
        include_vo_interop: true,
    };
    let bundle = generate_citations(&ctx);
    assert_bibtex_balanced_and_clean(&bundle.bibtex, "vo_interop::generate_citations");
    assert!(
        bundle.bibtex.contains(r#"R{\"u}diger"#),
        "Pillepich2018 must preserve escaped LaTeX umlaut"
    );

    for r in pdr_bibtex_refs() {
        assert_bibtex_balanced_and_clean(&r.bibtex, &r.key);
    }
    let pdr_all: String = pdr_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(pdr_all.contains(r#"Sch{\"o}ier"#));
    assert!(pdr_all.contains(r#"Bern{\'e}"#));
    assert!(pdr_all.contains(r#"Alarc{\'o}n"#));
}

#[tokio::test]
async fn paper_package_default_bibtex_sanitizes_comment_newlines() {
    let app = test_app("paper-pkg-bib");
    let resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/export/paper-package")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "object_id": "tng50_test",
                        "galaxy_label": "Halo\n@INJECTED{bad,",
                        "scale": "CGM",
                        "suite": "TNG50\r\nSuite",
                        "redshift": 0.2,
                        "active_toolkits": ["CLOUDY\nc17"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let zip_bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let zip_str = String::from_utf8_lossy(&zip_bytes);
    // Stored ZIP contains references.bib verbatim; verify comment line did not break out
    assert!(
        !zip_str.contains("\n@INJECTED{bad,"),
        "newline injection must not break out of BibTeX comment line"
    );
}
