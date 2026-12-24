//! Wave 47-Tests — Comprehensive Dual-Engine Toolkits Server Integration Contract Test Suite
//! (`Closes #683`).
//!
//! Boots the real Axum `Router` via `cgs_server::build_router(AppState)` in-process and exercises
//! ALL 30 merged Dual-Engine toolkit API route pairs (`/status` | `/bridge` | `/engines` and `/run`)
//! via `tower::ServiceExt::oneshot`, verifying:
//! 1. Discovery endpoints return HTTP 200 JSON and NEVER leak raw host filesystem paths
//!    (`/home/`, `/Users/`, `/usr/bin/`, `C:\`, `sys.executable`).
//! 2. Default/preset `/run` requests return HTTP 200 JSON with valid finite scientific outputs
//!    (no `NaN`/`Infinity` tokens, no `null` elements inside numeric arrays, and non-zero finite
//!    numeric fields present).
//! 3. Malformed, empty, wrong-type, and missing-content-type requests to every `/run` route return
//!    clean 4xx responses (never HTTP 500 or panic).
//! 4. Auth middleware enforcement when `AppState::with_auth_token(...)` is configured: every
//!    discovery and `/run` route returns HTTP 401 without a valid `Authorization: Bearer` token,
//!    and succeeds with the valid Bearer token.

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    Router,
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

/// Specification for a merged Dual-Engine toolkit API route pair.
struct ToolkitContractSpec {
    name: &'static str,
    discovery_route: &'static str,
    run_route: &'static str,
    default_payload: fn() -> Value,
}

fn empty_object() -> Value {
    json!({})
}

/// All 30 merged Dual-Engine toolkits mounted under `/api/toolkits/*`.
fn all_toolkits() -> Vec<ToolkitContractSpec> {
    vec![
        ToolkitContractSpec {
            name: "arepo-sublink",
            discovery_route: "/api/toolkits/arepo-sublink/status",
            run_route: "/api/toolkits/arepo-sublink/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "athena",
            discovery_route: "/api/toolkits/athena/status",
            run_route: "/api/toolkits/athena/run",
            default_payload: || json!({ "preset": "brio_wu_mhd", "riemann_solver": "hlld", "nx": 64 }),
        },
        ToolkitContractSpec {
            name: "bagpipes",
            discovery_route: "/api/toolkits/bagpipes/status",
            run_route: "/api/toolkits/bagpipes/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "camb-class",
            discovery_route: "/api/toolkits/camb-class/status",
            run_route: "/api/toolkits/camb-class/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "cigale",
            discovery_route: "/api/toolkits/cigale/status",
            run_route: "/api/toolkits/cigale/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "cloudy",
            discovery_route: "/api/toolkits/cloudy/status",
            run_route: "/api/toolkits/cloudy/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "colossus",
            discovery_route: "/api/toolkits/colossus/status",
            run_route: "/api/toolkits/colossus/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "dsps",
            discovery_route: "/api/toolkits/dsps/status",
            run_route: "/api/toolkits/dsps/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "eazy-sextractor",
            discovery_route: "/api/toolkits/eazy-sextractor/engines",
            run_route: "/api/toolkits/eazy-sextractor/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "emcee-dynesty",
            discovery_route: "/api/toolkits/emcee-dynesty/status",
            run_route: "/api/toolkits/emcee-dynesty/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "enzo-grackle",
            discovery_route: "/api/toolkits/enzo-grackle/status",
            run_route: "/api/toolkits/enzo-grackle/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "galax",
            discovery_route: "/api/toolkits/galax/status",
            run_route: "/api/toolkits/galax/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "galfit",
            discovery_route: "/api/toolkits/galfit/status",
            run_route: "/api/toolkits/galfit/run",
            default_payload: || json!({ "preset": "exp_disk_n1", "width": 32, "height": 32, "max_iter": 20 }),
        },
        ToolkitContractSpec {
            name: "galapy",
            discovery_route: "/api/toolkits/galapy/status",
            run_route: "/api/toolkits/galapy/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "galpy-gala",
            discovery_route: "/api/toolkits/galpy-gala/status",
            run_route: "/api/toolkits/galpy-gala/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "gizmo-fire",
            discovery_route: "/api/toolkits/gizmo-fire/status",
            run_route: "/api/toolkits/gizmo-fire/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "grizli",
            discovery_route: "/api/toolkits/grizli/status",
            run_route: "/api/toolkits/grizli/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "halotools",
            discovery_route: "/api/toolkits/halotools/status",
            run_route: "/api/toolkits/halotools/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "halox",
            discovery_route: "/api/toolkits/halox/status",
            run_route: "/api/toolkits/halox/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "lenstronomy",
            discovery_route: "/api/toolkits/lenstronomy/status",
            run_route: "/api/toolkits/lenstronomy/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "linetools",
            discovery_route: "/api/toolkits/linetools/status",
            run_route: "/api/toolkits/linetools/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "mesa",
            discovery_route: "/api/toolkits/mesa/status",
            run_route: "/api/toolkits/mesa/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "msaexp",
            discovery_route: "/api/toolkits/msaexp/status",
            run_route: "/api/toolkits/msaexp/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "phoebe",
            discovery_route: "/api/toolkits/phoebe/status",
            run_route: "/api/toolkits/phoebe/run",
            default_payload: || json!({ "preset": "eccentric_eb", "n_phases": 64 }),
        },
        ToolkitContractSpec {
            name: "ppxf",
            discovery_route: "/api/toolkits/ppxf/status",
            run_route: "/api/toolkits/ppxf/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "prospector",
            discovery_route: "/api/toolkits/prospector/bridge",
            run_route: "/api/toolkits/prospector/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "pyigm",
            discovery_route: "/api/toolkits/pyigm/status",
            run_route: "/api/toolkits/pyigm/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "pynbody-tangos",
            discovery_route: "/api/toolkits/pynbody-tangos/status",
            run_route: "/api/toolkits/pynbody-tangos/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "pyneb",
            discovery_route: "/api/toolkits/pyneb/status",
            run_route: "/api/toolkits/pyneb/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "radex",
            discovery_route: "/api/toolkits/radex/status",
            run_route: "/api/toolkits/radex/run",
            default_payload: || json!({ "preset": "starburst_ulirg" }),
        },
        ToolkitContractSpec {
            name: "ramses",
            discovery_route: "/api/toolkits/ramses/status",
            run_route: "/api/toolkits/ramses/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "rascas",
            discovery_route: "/api/toolkits/rascas/status",
            run_route: "/api/toolkits/rascas/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "rbcodes",
            discovery_route: "/api/toolkits/rbcodes/status",
            run_route: "/api/toolkits/rbcodes/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "rebound",
            discovery_route: "/api/toolkits/rebound/status",
            run_route: "/api/toolkits/rebound/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "rockstar",
            discovery_route: "/api/toolkits/rockstar/status",
            run_route: "/api/toolkits/rockstar/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "skirt",
            discovery_route: "/api/toolkits/skirt/engines",
            run_route: "/api/toolkits/skirt/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "smart",
            discovery_route: "/api/toolkits/smart/status",
            run_route: "/api/toolkits/smart/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "swift",
            discovery_route: "/api/toolkits/swift/status",
            run_route: "/api/toolkits/swift/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "thor",
            discovery_route: "/api/toolkits/thor/status",
            run_route: "/api/toolkits/thor/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "trident-yt",
            discovery_route: "/api/toolkits/trident-yt/status",
            run_route: "/api/toolkits/trident-yt/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "voigtfit",
            discovery_route: "/api/toolkits/voigtfit/status",
            run_route: "/api/toolkits/voigtfit/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "vpfit",
            discovery_route: "/api/toolkits/vpfit/bridge",
            run_route: "/api/toolkits/vpfit/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "xspec",
            discovery_route: "/api/toolkits/xspec/status",
            run_route: "/api/toolkits/xspec/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "pianistpy",
            discovery_route: "/api/toolkits/pianistpy/status",
            run_route: "/api/toolkits/pianistpy/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "powderday",
            discovery_route: "/api/toolkits/powderday/status",
            run_route: "/api/toolkits/powderday/run",
            default_payload: empty_object,
        },
        ToolkitContractSpec {
            name: "agama",
            discovery_route: "/api/toolkits/agama/status",
            run_route: "/api/toolkits/agama/run",
            default_payload: empty_object,
        },
    ]
}

const FORBIDDEN_HOST_PATH_MARKERS: &[&str] = &[
    "/home/",
    "/Users/",
    "/usr/bin/",
    "C:\\",
    "sys.executable",
];

fn unique_temp_cache_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock after epoch")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "cgs_w47_toolkits_contract_{label}_{}_{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("create temp toolkits contract cache dir");
    dir
}

fn build_test_app(label: &str, auth_token: Option<&str>) -> (Router, PathBuf) {
    let cache_dir = unique_temp_cache_dir(label);
    let state = AppState::new("nonexistent-ui-dir", &cache_dir)
        .with_auth_token(auth_token.unwrap_or(""));
    (build_router(state), cache_dir)
}

async fn send_raw_request(
    app: &Router,
    method: Method,
    uri: &str,
    content_type: Option<&str>,
    auth_header: Option<&str>,
    body: Body,
) -> (StatusCode, String) {
    let mut builder = Request::builder().method(method.clone()).uri(uri);
    if let Some(ct) = content_type {
        builder = builder.header(header::CONTENT_TYPE, ct);
    }
    if let Some(auth) = auth_header {
        builder = builder.header(header::AUTHORIZATION, auth);
    }
    let req = builder
        .body(body)
        .unwrap_or_else(|e| panic!("failed to build request {method} {uri}: {e}"));

    let resp = app
        .clone()
        .oneshot(req)
        .await
        .unwrap_or_else(|e| panic!("oneshot failed for {method} {uri}: {e}"));
    let status = resp.status();
    let bytes = resp
        .into_body()
        .collect()
        .await
        .unwrap_or_else(|e| panic!("failed to collect response body for {method} {uri}: {e}"))
        .to_bytes();
    let text = std::str::from_utf8(&bytes)
        .unwrap_or_else(|e| panic!("non-UTF-8 response from {method} {uri} ({status}): {e}"))
        .to_string();
    (status, text)
}

/// Recursively audit a JSON value for host filesystem path leaks.
fn assert_no_host_path_leaks(route: &str, value: &Value, path: &str) {
    match value {
        Value::String(s) => {
            for marker in FORBIDDEN_HOST_PATH_MARKERS {
                assert!(
                    !s.contains(marker),
                    "route {route} leaked forbidden host path marker {marker:?} at {path}: {s:?}"
                );
            }
        }
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                assert_no_host_path_leaks(route, item, &format!("{path}[{idx}]"));
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                assert_no_host_path_leaks(route, v, &format!("{path}.{k}"));
            }
        }
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}

/// Recursively audit a JSON value for finite scientific numeric integrity:
/// - No non-finite numbers (`NaN` / `Infinity`).
/// - No non-finite numeric sentinel strings (`"NaN"`, `"Infinity"`, etc.).
/// - No `null` holes inside numeric arrays (e.g. `[1.0, null, 2.0]` where a NaN was serialized as null).
///
/// Returns the total count of finite numeric values observed.
fn audit_finite_scientific_json(route: &str, value: &Value, path: &str) -> usize {
    match value {
        Value::Number(n) => {
            if let Some(f) = n.as_f64() {
                assert!(
                    f.is_finite(),
                    "route {route} emitted non-finite number at {path}: {n}"
                );
            }
            1
        }
        Value::String(s) => {
            let trimmed = s.trim();
            assert!(
                !matches!(
                    trimmed,
                    "NaN" | "-NaN" | "Infinity" | "-Infinity" | "inf" | "-inf"
                ),
                "route {route} emitted non-finite sentinel string at {path}: {s:?}"
            );
            0
        }
        Value::Array(items) => {
            let has_number = items.iter().any(Value::is_number);
            let all_null = !items.is_empty() && items.iter().all(Value::is_null);
            assert!(
                !all_null,
                "route {route} emitted all-null array (possible non-finite serialization) at {path}"
            );
            let mut count = 0;
            for (idx, item) in items.iter().enumerate() {
                let child = format!("{path}[{idx}]");
                if has_number {
                    assert!(
                        !item.is_null(),
                        "route {route} emitted null inside numeric array at {child}"
                    );
                }
                count += audit_finite_scientific_json(route, item, &child);
            }
            count
        }
        Value::Object(map) => {
            let mut count = 0;
            for (k, v) in map {
                count += audit_finite_scientific_json(route, v, &format!("{path}.{k}"));
            }
            count
        }
        Value::Null | Value::Bool(_) => 0,
    }
}

#[tokio::test]
async fn toolkits_discovery_endpoints_return_200_json_without_host_path_leaks() {
    let (app, cache_dir) = build_test_app("discovery", None);
    let toolkits = all_toolkits();
    assert_eq!(toolkits.len(), 46, "expected all 46 merged Dual-Engine toolkits");

    for tk in &toolkits {
        let (status, raw) = send_raw_request(
            &app,
            Method::GET,
            tk.discovery_route,
            None,
            None,
            Body::empty(),
        )
        .await;

        assert_eq!(
            status,
            StatusCode::OK,
            "toolkit '{}' discovery route {} returned {status}: {raw}",
            tk.name,
            tk.discovery_route
        );

        for marker in FORBIDDEN_HOST_PATH_MARKERS {
            assert!(
                !raw.contains(marker),
                "toolkit '{}' discovery route {} raw body leaked host path marker {marker:?}: {raw}",
                tk.name,
                tk.discovery_route
            );
        }

        let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|e| {
            panic!(
                "toolkit '{}' discovery route {} returned invalid JSON: {e}\nbody: {raw}",
                tk.name, tk.discovery_route
            )
        });
        assert!(
            parsed.is_object(),
            "toolkit '{}' discovery route {} must return a JSON object, got: {parsed}",
            tk.name,
            tk.discovery_route
        );
        assert_no_host_path_leaks(tk.discovery_route, &parsed, "$");
        audit_finite_scientific_json(tk.discovery_route, &parsed, "$");
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn toolkits_default_run_endpoints_return_200_with_valid_finite_scientific_outputs() {
    let (app, cache_dir) = build_test_app("default_run", None);

    for tk in all_toolkits() {
        let payload = (tk.default_payload)();
        let (status, raw) = send_raw_request(
            &app,
            Method::POST,
            tk.run_route,
            Some("application/json"),
            None,
            Body::from(payload.to_string()),
        )
        .await;

        assert_eq!(
            status,
            StatusCode::OK,
            "toolkit '{}' run route {} with default payload {payload} returned {status}: {raw}",
            tk.name,
            tk.run_route
        );
        assert!(
            !raw.contains(":NaN") && !raw.contains(":Infinity") && !raw.contains(":-Infinity"),
            "toolkit '{}' run route {} emitted raw non-finite JSON token",
            tk.name,
            tk.run_route
        );

        let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|e| {
            let preview: String = raw.chars().take(300).collect();
            panic!(
                "toolkit '{}' run route {} returned invalid JSON: {e}\npreview: {preview}",
                tk.name, tk.run_route
            )
        });
        assert!(
            parsed.is_object(),
            "toolkit '{}' run route {} must return a JSON object",
            tk.name,
            tk.run_route
        );

        // Every run states which engine produced the numbers. Only pyneb and rbcodes can run the
        // upstream package, and only when asked to, so a default run is never upstream.
        let engine_used = parsed["engine_used"].as_str().unwrap_or_default();
        assert!(
            !engine_used.is_empty(),
            "toolkit '{}' run route {} has no engine_used string",
            tk.name,
            tk.run_route
        );
        assert!(
            !matches!(engine_used, "external_pyneb" | "python_rbcodes_bridge"),
            "toolkit '{}' default run reported upstream engine {engine_used}",
            tk.name
        );

        let numeric_count = audit_finite_scientific_json(tk.run_route, &parsed, "$");
        assert!(
            numeric_count > 0,
            "toolkit '{}' run route {} returned zero finite numeric scientific outputs: {parsed}",
            tk.name,
            tk.run_route
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn toolkits_malformed_empty_and_invalid_json_return_4xx_never_500() {
    let (app, cache_dir) = build_test_app("invalid_json", None);

    // Syntactically malformed, truncated, empty, or wrong Content-Type payloads must ALWAYS
    // return a clean 4xx client error on every toolkit `/run` endpoint.
    let strict_4xx_cases: &[(&str, Option<&str>, &str)] = &[
        ("malformed_json", Some("application/json"), "{invalid json"),
        ("truncated_json", Some("application/json"), "{\"preset\":"),
        ("empty_body", Some("application/json"), ""),
        ("missing_content_type", None, "{}"),
    ];

    // Valid JSON with non-object top-level shape: strongly-typed handlers return 422 (4xx),
    // while permissive `Json<Value>` preset-merging handlers may return 4xx or fall back to
    // defaults with 200 — in all cases they must never panic or return 5xx.
    let wrong_shape_cases: &[(&str, &str)] = &[
        ("wrong_json_array", "[1, 2, 3]"),
        ("wrong_json_string", "\"not-an-object\""),
    ];

    for tk in all_toolkits() {
        for &(case_name, content_type, raw_body) in strict_4xx_cases {
            let (status, resp_body) = send_raw_request(
                &app,
                Method::POST,
                tk.run_route,
                content_type,
                None,
                Body::from(raw_body.to_string()),
            )
            .await;

            assert!(
                status.is_client_error(),
                "toolkit '{}' route {} case '{case_name}' expected 4xx, got {status} (body: {resp_body})",
                tk.name,
                tk.run_route
            );
            assert!(
                !status.is_server_error(),
                "toolkit '{}' route {} case '{case_name}' must never return 5xx (got {status})",
                tk.name,
                tk.run_route
            );
        }

        for &(case_name, raw_body) in wrong_shape_cases {
            let (status, resp_body) = send_raw_request(
                &app,
                Method::POST,
                tk.run_route,
                Some("application/json"),
                None,
                Body::from(raw_body.to_string()),
            )
            .await;

            assert!(
                status.is_client_error() || status == StatusCode::OK,
                "toolkit '{}' route {} case '{case_name}' expected 4xx or graceful 200, got {status} (body: {resp_body})",
                tk.name,
                tk.run_route
            );
            assert!(
                !status.is_server_error(),
                "toolkit '{}' route {} case '{case_name}' must never return 5xx (got {status})",
                tk.name,
                tk.run_route
            );
            if matches!(tk.name, "bagpipes" | "prospector") {
                assert_eq!(
                    status,
                    StatusCode::BAD_REQUEST,
                    "toolkit '{}' route {} case '{case_name}' must return 400 BAD_REQUEST (got {status}: {resp_body})",
                    tk.name,
                    tk.run_route
                );
            }
        }
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn toolkits_auth_middleware_enforces_bearer_token_when_configured() {
    const TEST_TOKEN: &str = "w47-toolkits-contract-secret-token";
    let (app, cache_dir) = build_test_app("auth_guard", Some(TEST_TOKEN));
    let valid_bearer = format!("Bearer {TEST_TOKEN}");
    let wrong_bearer = "Bearer wrong-token-value";

    for tk in all_toolkits() {
        // 1. Discovery route without auth -> 401
        let (status, _) = send_raw_request(
            &app,
            Method::GET,
            tk.discovery_route,
            None,
            None,
            Body::empty(),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNAUTHORIZED,
            "toolkit '{}' discovery {} must reject missing Bearer token with 401",
            tk.name,
            tk.discovery_route
        );

        // 2. Discovery route with wrong Bearer token -> 401
        let (status, _) = send_raw_request(
            &app,
            Method::GET,
            tk.discovery_route,
            None,
            Some(wrong_bearer),
            Body::empty(),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNAUTHORIZED,
            "toolkit '{}' discovery {} must reject invalid Bearer token with 401",
            tk.name,
            tk.discovery_route
        );

        // 3. Discovery route with valid Bearer token -> 200
        let (status, raw) = send_raw_request(
            &app,
            Method::GET,
            tk.discovery_route,
            None,
            Some(&valid_bearer),
            Body::empty(),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::OK,
            "toolkit '{}' discovery {} must allow valid Bearer token (got {status}: {raw})",
            tk.name,
            tk.discovery_route
        );

        // 4. Run route without auth -> 401
        let payload = (tk.default_payload)().to_string();
        let (status, _) = send_raw_request(
            &app,
            Method::POST,
            tk.run_route,
            Some("application/json"),
            None,
            Body::from(payload.clone()),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNAUTHORIZED,
            "toolkit '{}' run {} must reject missing Bearer token with 401",
            tk.name,
            tk.run_route
        );

        // 5. Run route with wrong Bearer token -> 401
        let (status, _) = send_raw_request(
            &app,
            Method::POST,
            tk.run_route,
            Some("application/json"),
            Some(wrong_bearer),
            Body::from(payload.clone()),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNAUTHORIZED,
            "toolkit '{}' run {} must reject invalid Bearer token with 401",
            tk.name,
            tk.run_route
        );

        // 6. Run route with valid Bearer token -> 200
        let (status, raw) = send_raw_request(
            &app,
            Method::POST,
            tk.run_route,
            Some("application/json"),
            Some(&valid_bearer),
            Body::from(payload),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::OK,
            "toolkit '{}' run {} must allow valid Bearer token (got {status}: {raw})",
            tk.name,
            tk.run_route
        );
    }

    // Also verify /api/toolkits/colossus/upstream auth + structured provenance + no host path leak
    let (status_unauth, _) = send_raw_request(
        &app,
        Method::POST,
        "/api/toolkits/colossus/upstream",
        Some("application/json"),
        None,
        Body::from("{}"),
    )
    .await;
    assert_eq!(status_unauth, StatusCode::UNAUTHORIZED);

    let (status_up, raw_up) = send_raw_request(
        &app,
        Method::POST,
        "/api/toolkits/colossus/upstream",
        Some("application/json"),
        Some(&valid_bearer),
        Body::from(r#"{"omega_m":0.3153,"redshift":0.2}"#),
    )
    .await;
    assert!(
        status_up == StatusCode::OK || status_up == StatusCode::BAD_REQUEST,
        "unexpected status from /api/toolkits/colossus/upstream: {status_up} {raw_up}"
    );
    let parsed_up: Value = serde_json::from_str(&raw_up).expect("upstream JSON response");
    assert_eq!(parsed_up["toolkit"], "colossus");
    assert!(
        parsed_up["engine_mode"] == "upstream" || parsed_up["engine_mode"] == "analytical_preview"
    );
    assert!(
        !raw_up.contains(&cache_dir.to_string_lossy().to_string()),
        "upstream response must never leak cache_dir host paths"
    );

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn toolkits_secondary_status_upstream_and_upload_routes_contract() {
    const TEST_TOKEN: &str = "w47-secondary-routes-secret-token";
    let (app, cache_dir) = build_test_app("secondary_routes", Some(TEST_TOKEN));
    let valid_bearer = format!("Bearer {TEST_TOKEN}");

    // 1. All 4 /status aliases
    let status_aliases = [
        "/api/toolkits/prospector/status",
        "/api/toolkits/vpfit/status",
        "/api/toolkits/skirt/status",
        "/api/toolkits/eazy-sextractor/status",
    ];
    for route in status_aliases {
        let (unauth, _) = send_raw_request(&app, Method::GET, route, None, None, Body::empty()).await;
        assert_eq!(unauth, StatusCode::UNAUTHORIZED, "{route} must enforce auth");

        let (status, raw) = send_raw_request(&app, Method::GET, route, None, Some(&valid_bearer), Body::empty()).await;
        assert_eq!(status, StatusCode::OK, "{route} returned {status}: {raw}");
        for marker in FORBIDDEN_HOST_PATH_MARKERS {
            assert!(!raw.contains(marker), "{route} leaked host path {marker}: {raw}");
        }
        let parsed: Value = serde_json::from_str(&raw).expect("valid status JSON");
        assert!(parsed.is_object(), "{route} must return JSON object");
        assert_no_host_path_leaks(route, &parsed, "$");
        audit_finite_scientific_json(route, &parsed, "$");
    }

    // 2. All 6 /upstream routes
    let upstream_routes = [
        ("/api/toolkits/colossus/upstream", r#"{"omega_m":0.3153,"redshift":0.2}"#),
        ("/api/toolkits/camb-class/upstream", r#"{"h":0.674,"omega_b_h2":0.0224}"#),
        ("/api/toolkits/cigale/upstream", r#"{"redshift":0.5,"av_mag":0.4}"#),
        ("/api/toolkits/halotools/upstream", r#"{"redshift":0.1}"#),
        ("/api/toolkits/pyigm/upstream", r#"{"redshift":2.0}"#),
        ("/api/toolkits/voigtfit/upstream", r#"{}"#),
    ];
    for (route, valid_body) in upstream_routes {
        let (unauth, _) = send_raw_request(
            &app,
            Method::POST,
            route,
            Some("application/json"),
            None,
            Body::from("{}"),
        )
        .await;
        assert_eq!(unauth, StatusCode::UNAUTHORIZED, "{route} must enforce auth");

        // Malformed JSON -> 4xx
        let (bad_status, _) = send_raw_request(
            &app,
            Method::POST,
            route,
            Some("application/json"),
            Some(&valid_bearer),
            Body::from("{bad"),
        )
        .await;
        assert!(bad_status.is_client_error(), "{route} malformed JSON expected 4xx, got {bad_status}");

        // Non-object JSON -> 4xx
        let (arr_status, _) = send_raw_request(
            &app,
            Method::POST,
            route,
            Some("application/json"),
            Some(&valid_bearer),
            Body::from("[1,2,3]"),
        )
        .await;
        assert!(arr_status.is_client_error(), "{route} array JSON expected 4xx, got {arr_status}");

        // Valid payload -> structured JSON response (never 500 internal error, no host path leak)
        let (status, raw) = send_raw_request(
            &app,
            Method::POST,
            route,
            Some("application/json"),
            Some(&valid_bearer),
            Body::from(valid_body.to_string()),
        )
        .await;
        assert!(
            matches!(
                status,
                StatusCode::OK | StatusCode::BAD_REQUEST | StatusCode::SERVICE_UNAVAILABLE | StatusCode::BAD_GATEWAY
            ),
            "unexpected status from {route}: {status} {raw}"
        );
        for marker in FORBIDDEN_HOST_PATH_MARKERS {
            assert!(!raw.contains(marker), "{route} leaked host path {marker}: {raw}");
        }
        let parsed: Value = serde_json::from_str(&raw).expect("valid upstream JSON");
        assert!(parsed.is_object(), "{route} must return JSON object");
        assert_no_host_path_leaks(route, &parsed, "$");
        audit_finite_scientific_json(route, &parsed, "$");
    }

    // 3. All 4 /upload routes
    let upload_cases = [
        (
            "/api/toolkits/lenstronomy/upload",
            r#"{"filename":"evil.exe","content_base64":"AAAA"}"#,
            r#"{"filename":"lens.json","content_base64":"eyJ0aGV0YV9lIjogMS4yfQ=="}"#,
        ),
        (
            "/api/toolkits/mesa/upload",
            r#"{"filename":"history.data","content":"   "}"#,
            r#"{"filename":"history.csv","content":"star_age,log_L,log_Teff,star_mass\n1.0e6,0.0,3.76,1.0\n4.5e9,0.0,3.76,1.0\n"}"#,
        ),
        (
            "/api/toolkits/phoebe/upload",
            r#"{"filename":"evil.exe","content":"phase,flux\n0.0,1.0\n"}"#,
            r#"{"filename":"lc.csv","content":"phase,flux\n0.0,0.92\n0.25,1.00\n0.5,0.97\n"}"#,
        ),
        (
            "/api/toolkits/radex/upload",
            r#"{"filename":"evil.exe","content_base64":"AAAA"}"#,
            r#"{"filename":"sled.csv","content_base64":"al91cCxmcmVxX2doeiwgdF9yX2sKMSwxMTUuMjcxLDEyLjUK"}"#,
        ),
    ];
    for (route, bad_payload, valid_payload) in upload_cases {
        let (unauth, _) = send_raw_request(
            &app,
            Method::POST,
            route,
            Some("application/json"),
            None,
            Body::from(valid_payload.to_string()),
        )
        .await;
        assert_eq!(unauth, StatusCode::UNAUTHORIZED, "{route} must enforce auth");

        let (bad_status, bad_raw) = send_raw_request(
            &app,
            Method::POST,
            route,
            Some("application/json"),
            Some(&valid_bearer),
            Body::from(bad_payload.to_string()),
        )
        .await;
        assert!(
            bad_status.is_client_error(),
            "{route} invalid upload expected 4xx, got {bad_status}: {bad_raw}"
        );

        let (status, raw) = send_raw_request(
            &app,
            Method::POST,
            route,
            Some("application/json"),
            Some(&valid_bearer),
            Body::from(valid_payload.to_string()),
        )
        .await;
        assert!(
            !status.is_server_error() || status == StatusCode::BAD_GATEWAY || status == StatusCode::SERVICE_UNAVAILABLE,
            "{route} valid upload panicked/500: {status} {raw}"
        );
        for marker in FORBIDDEN_HOST_PATH_MARKERS {
            assert!(!raw.contains(marker), "{route} leaked host path {marker}: {raw}");
        }
        let parsed: Value = serde_json::from_str(&raw).expect("valid upload JSON");
        assert!(parsed.is_object(), "{route} must return JSON object");
        assert_no_host_path_leaks(route, &parsed, "$");
        audit_finite_scientific_json(route, &parsed, "$");
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn toolkits_run_endpoints_handle_out_of_range_and_large_grid_bounds_safely() {
    let (app, cache_dir) = build_test_app("bounds_guard", None);
    let extreme_payload = json!({
        "redshift": -99.0,
        "z_lens": -5.0,
        "z_source": -1.0,
        "nx": 999_999_999usize,
        "ny": 999_999_999usize,
        "width": 999_999usize,
        "height": 999_999usize,
        "num_points": 999_999_999usize,
        "n_phases": 999_999_999usize,
        "n_walkers": 999_999_999usize,
        "n_steps": 999_999_999usize,
        "n_samples": 999_999_999usize,
        "n_particles": 999_999_999usize,
        "grid_size": 999_999usize,
        "levelmax": 999u32,
        "max_iter": 999_999usize,
        "t_kin_k": -50.0,
        "exposure_ks": -10.0,
        "initial_mass_msun": -5.0,
        "dt": -1.0
    });

    for tk in all_toolkits() {
        let (status, raw) = send_raw_request(
            &app,
            Method::POST,
            tk.run_route,
            Some("application/json"),
            None,
            Body::from(extreme_payload.to_string()),
        )
        .await;

        assert!(
            status == StatusCode::OK || status.is_client_error(),
            "toolkit '{}' route {} with extreme/out-of-range bounds expected 200 (clamped) or 4xx, got {status}: {raw}",
            tk.name,
            tk.run_route
        );
        assert!(
            !raw.contains(":NaN") && !raw.contains(":Infinity") && !raw.contains(":-Infinity"),
            "toolkit '{}' route {} emitted non-finite JSON token under extreme bounds",
            tk.name,
            tk.run_route
        );
        let parsed: Value = serde_json::from_str(&raw).expect("extreme bounds response must be JSON");
        assert!(parsed.is_object(), "toolkit '{}' extreme response must be JSON object", tk.name);
        audit_finite_scientific_json(tk.run_route, &parsed, "$");
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[cfg(unix)]
#[tokio::test]
async fn toolkits_inline_status_handlers_honor_managed_python_and_invalidate_cache() {
    use std::os::unix::fs::PermissionsExt;

    if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.is_empty()) {
        // Explicit CGS_PYTHON intentionally overrides managed env lookups per EnvsManager contract.
        return;
    }

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let base = std::env::temp_dir().join(format!("cgs_managed_py_test_{stamp}"));
    let ui_dir = base.join("ui");
    let cache_dir = base.join("cache");
    let envs_root = base.join("envs_root");
    std::fs::create_dir_all(&ui_dir).unwrap();
    std::fs::create_dir_all(&cache_dir).unwrap();
    std::fs::create_dir_all(&envs_root).unwrap();

    let write_shim = |group: &str, name: &str, script_body: &str| {
        let bin_dir = envs_root
            .join("envs")
            .join(group)
            .join(name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let py_path = bin_dir.join("python");
        std::fs::write(&py_path, script_body).unwrap();
        let mut perms = std::fs::metadata(&py_path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&py_path, perms).unwrap();
        std::fs::write(envs_root.join("envs").join(group).join("current"), name).unwrap();
    };

    let sed_v1 = r#"#!/bin/sh
if echo "$*" | grep -q "bagpipes"; then
  echo "1.91.0-managed"
  exit 0
fi
if echo "$*" | grep -q "prospect"; then
  echo '{"prospect":"1.91.0-managed","fsps":true,"dynesty":true}'
  exit 0
fi
exit 1
"#;
    let cgm_v1 = r#"#!/bin/sh
if echo "$*" | grep -q "VoigtFit"; then
  echo "3.91.0-managed"
  exit 0
fi
exit 1
"#;

    write_shim("sed", "1111111111111111-1111111111111111", sed_v1);
    write_shim("cgm", "1111111111111111-1111111111111111", cgm_v1);

    let envs = cgs_server::envs::EnvsManager::new(Some(envs_root.clone()), Vec::new());
    let state = AppState::new(ui_dir, cache_dir).with_envs_manager(envs);
    let managed_bag = state.envs.managed_python_for_toolkit("bagpipes");
    let app = build_router(state);

    let (st_bag, raw_bag) = send_raw_request(&app, Method::GET, "/api/toolkits/bagpipes/status", None, None, Body::empty()).await;
    assert_eq!(st_bag, StatusCode::OK, "bagpipes status: {raw_bag}");
    let bag_json: Value = serde_json::from_str(&raw_bag).unwrap();
    assert_eq!(
        bag_json["external_available"], true,
        "bagpipes status failed: raw={raw_bag}, managed={managed_bag:?}"
    );
    assert_eq!(bag_json["external_version"], "1.91.0-managed");
    assert!(bag_json["python_executable"].is_null());

    let (st_pros, raw_pros) = send_raw_request(&app, Method::GET, "/api/toolkits/prospector/bridge", None, None, Body::empty()).await;
    assert_eq!(st_pros, StatusCode::OK, "prospector bridge: {raw_pros}");
    let pros_json: Value = serde_json::from_str(&raw_pros).unwrap();
    assert_eq!(pros_json["external_available"], true);
    assert_eq!(pros_json["prospect_version"], "1.91.0-managed");
    assert_eq!(pros_json["python_executable"], "python");

    let (st_vp, raw_vp) = send_raw_request(&app, Method::GET, "/api/toolkits/vpfit/bridge", None, None, Body::empty()).await;
    assert_eq!(st_vp, StatusCode::OK, "vpfit bridge: {raw_vp}");
    let vp_json: Value = serde_json::from_str(&raw_vp).unwrap();
    assert_eq!(vp_json["voigtfit"]["available"], true);
    assert_eq!(vp_json["voigtfit"]["executable_path"], "python3 (VoigtFit 3.91.0-managed)");

    // Switch managed env pointers to v2 -> cache keys must invalidate immediately!
    let sed_v2 = r#"#!/bin/sh
if echo "$*" | grep -q "bagpipes"; then
  echo "2.02.0-managed"
  exit 0
fi
if echo "$*" | grep -q "prospect"; then
  echo '{"prospect":"2.02.0-managed","fsps":true,"dynesty":true}'
  exit 0
fi
exit 1
"#;
    let cgm_v2 = r#"#!/bin/sh
if echo "$*" | grep -q "VoigtFit"; then
  echo "4.02.0-managed"
  exit 0
fi
exit 1
"#;
    write_shim("sed", "2222222222222222-2222222222222222", sed_v2);
    write_shim("cgm", "2222222222222222-2222222222222222", cgm_v2);

    let (_, raw_bag2) = send_raw_request(&app, Method::GET, "/api/toolkits/bagpipes/status", None, None, Body::empty()).await;
    let bag_json2: Value = serde_json::from_str(&raw_bag2).unwrap();
    assert_eq!(bag_json2["external_version"], "2.02.0-managed");

    let (_, raw_pros2) = send_raw_request(&app, Method::GET, "/api/toolkits/prospector/bridge", None, None, Body::empty()).await;
    let pros_json2: Value = serde_json::from_str(&raw_pros2).unwrap();
    assert_eq!(pros_json2["prospect_version"], "2.02.0-managed");

    let (_, raw_vp2) = send_raw_request(&app, Method::GET, "/api/toolkits/vpfit/bridge", None, None, Body::empty()).await;
    let vp_json2: Value = serde_json::from_str(&raw_vp2).unwrap();
    assert_eq!(vp_json2["voigtfit"]["executable_path"], "python3 (VoigtFit 4.02.0-managed)");

    let _ = std::fs::remove_dir_all(&base);
}

// ---- generic input fuzz (every numeric parameter of every toolkit) and status/engine agreement ----

use cgs_server::toolkit_guard::ENGINE_POLICY;
use serde_json::Map;
use std::time::Duration;


fn fuzz_app() -> Router {
    let tmp = std::env::temp_dir().join(format!("cgs-fuzz-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    // `fuzz_call` has its own limit; the server's 300 s one is not under test here.
    build_router(AppState::new(tmp.join("no-ui"), tmp.clone()).with_http_request_timeout(None))
}

async fn fuzz_call(app: &Router, method: Method, uri: &str, body: Option<String>) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.unwrap_or_default()))
        .unwrap();
    let fut = app.clone().oneshot(req);
    // Hang guard: the engines route probes 46 toolkits and took over 40 s with 4 busy processes per core.
    match tokio::time::timeout(Duration::from_secs(600), fut).await {
        Err(_) => (StatusCode::GATEWAY_TIMEOUT, json!({"error": "fuzz timeout"})),
        Ok(resp) => {
            let resp = resp.unwrap();
            let status = resp.status();
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let v = serde_json::from_slice(&bytes).unwrap_or(json!({"raw": String::from_utf8_lossy(&bytes[..bytes.len().min(200)])}));
            (status, v)
        }
    }
}

fn fuzz_numeric_keys(resp: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |m: &Map<String, Value>| {
        for (k, v) in m {
            if v.is_number() && !out.contains(k) {
                out.push(k.clone());
            }
        }
    };
    for k in ["config", "request", "params", "inputs"] {
        if let Some(m) = resp.get(k).and_then(Value::as_object) {
            add(m);
        }
    }
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn every_numeric_parameter_rejects_absurd_values_with_a_field_message() {
    let app = fuzz_app();
    let only = std::env::var("FUZZ_ONLY").ok();
    let mut findings: Vec<String> = Vec::new();
    let mut checked = 0usize;
    for (slug, _, _) in ENGINE_POLICY {
        if only.as_deref().is_some_and(|o| o != *slug) {
            continue;
        }
        let (st, base) = fuzz_call(&app, Method::POST, &format!("/api/toolkits/{slug}/run"), Some("{}".into())).await;
        if st != StatusCode::OK {
            continue; // needs a dataset or binary: nothing declared to fuzz
        }
        for key in fuzz_numeric_keys(&base) {
            for (label, raw) in [("negative", "-1000000000"), ("huge", "1e30"), ("nonfinite", "1e999")] {
                checked += 1;
                let body = format!("{{\"{key}\": {raw}}}");
                let (st, v) = fuzz_call(&app, Method::POST, &format!("/api/toolkits/{slug}/run"), Some(body)).await;
                let err = v.get("error").and_then(Value::as_str).unwrap_or("");
                let names_field = err.split(|c: char| !(c.is_alphanumeric() || c == '_')).any(|w| w == key) || v.get("field").and_then(Value::as_str) == Some(&key);
                let ok = st.is_client_error() && !err.is_empty() && (names_field || label == "nonfinite");
                if !ok {
                    findings.push(format!("{slug}\t{key}\t{label}\t{}\t{}", st.as_u16(), err.chars().take(100).collect::<String>()));
                }
            }
        }
    }
    let report = std::env::var("FUZZ_REPORT").unwrap_or_else(|_| "/tmp/fuzz_report.tsv".into());
    let _ = std::fs::write(&report, format!("checked\t{checked}\nfindings\t{}\n{}\n", findings.len(), findings.join("\n")));
    assert!(findings.is_empty(), "{} of {checked} fuzz cases failed, see {report}:\n{}", findings.len(), findings.iter().take(40).cloned().collect::<Vec<_>>().join("\n"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn status_engine_block_matches_the_engines_route_for_all_46() {
    let app = fuzz_app();
    let (st, all) = fuzz_call(&app, Method::GET, "/api/toolkit-engines", None).await;
    assert_eq!(st, StatusCode::OK);
    let rows = all["toolkits"].as_array().unwrap();
    assert_eq!(rows.len(), 46);
    for row in rows {
        let slug = row["slug"].as_str().unwrap();
        let (st, s) = fuzz_call(&app, Method::GET, &format!("/api/toolkits/{slug}/status"), None).await;
        if st != StatusCode::OK {
            continue; // a few toolkits have no status route; the engines route still covers them
        }
        assert_eq!(&s["engine"], row, "{slug}: status engine block differs from /api/toolkit-engines");
    }
}
