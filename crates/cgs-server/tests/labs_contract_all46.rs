//! HTTP contract & integration tests for `/api/labs` covering all 46 canonical toolkit manifests
//! (`#2935`).
//!
//! Boots the real Axum `Router` via `cgs_server::build_router(AppState)` with isolated temporary
//! cache/labs/envs directories and verifies:
//! 1. `GET /api/labs` returns HTTP 200 with all 46 unique canonical lab IDs (no duplicates, no
//!    missing IDs, valid schema fields, ETag/304 support, no host-home path leaks).
//! 2. `GET /api/labs/<id>` returns HTTP 200 for all 46 IDs with consistent manifest fields (`id`,
//!    `name`, `upstream`, `inputs`, `options` parameters, `actions`, and `engine` status/preflight
//!    honesty).
//! 3. Unknown lab ID (`GET /api/labs/nonexistent-lab-xyz`) and invalid IDs return HTTP 404 JSON.
//! 4. Upload and input-reference path confinement rejects traversal attempts (`../etc/passwd`,
//!    absolute paths outside session/allowed roots) cleanly with 4xx (never 200 or 500).
//! 5. Session creation/listing/lookup and preflight endpoints (`/api/labs/<id>`, `/api/envs`,
//!    `/api/backends/status`, `/api/toolkit-engines`) return structured valid JSON (never 500
//!    panic) when optional dependencies or external binaries are missing.

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    Router,
};
use cgs_server::envs::EnvsManager;
use cgs_server::labs_api::{
    list_manifests, locate_toolkits_dir, validate_options, LabManifest, LAB_PREFLIGHT_CAVEATS,
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

const CANONICAL_46_LAB_IDS: [&str; 46] = [
    "agama",
    "arepo-sublink",
    "athena",
    "bagpipes",
    "camb-class",
    "cigale",
    "cloudy",
    "colossus",
    "dsps",
    "eazy-sextractor",
    "emcee-dynesty",
    "enzo-grackle",
    "galapy",
    "galax",
    "galfit",
    "galpy-gala",
    "gizmo-fire",
    "grizli",
    "halotools",
    "halox",
    "lenstronomy",
    "linetools",
    "mesa",
    "msaexp",
    "phoebe",
    "pianistpy",
    "powderday",
    "ppxf",
    "prospector",
    "pyigm",
    "pynbody-tangos",
    "pyneb",
    "radex",
    "ramses",
    "rascas",
    "rbcodes",
    "rebound",
    "rockstar",
    "skirt",
    "smart",
    "swift",
    "thor",
    "trident-yt",
    "voigtfit",
    "vpfit",
    "xspec",
];

const FORBIDDEN_HOST_PATH_MARKERS: &[&str] = &["/home/", "/Users/", "C:\\", "sys.executable"];

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock after epoch")
            .as_nanos();
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "cgs_labs_contract_all46_{label}_{}_{nanos}_{seq}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp test directory");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn build_isolated_state(label: &str) -> (AppState, TempDirGuard) {
    let guard = TempDirGuard::new(label);
    let cache_dir = guard.path().join("cache");
    let envs_dir = guard.path().join("empty_envs");
    std::fs::create_dir_all(&cache_dir).expect("create temp cache dir");
    std::fs::create_dir_all(&envs_dir).expect("create temp envs dir");
    let envs = EnvsManager::new(Some(envs_dir), Vec::new());
    let state = AppState::new(guard.path().join("no-ui"), cache_dir).with_envs_manager(envs);
    (state, guard)
}

fn build_isolated_app(label: &str) -> (Router, TempDirGuard) {
    let (state, guard) = build_isolated_state(label);
    (build_router(state), guard)
}

async fn send_request(
    app: &Router,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
    body: Body,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let mut builder = Request::builder().method(method.clone()).uri(uri);
    for (k, v) in headers {
        builder = builder.header(*k, *v);
    }
    let req = builder
        .body(body)
        .unwrap_or_else(|e| panic!("failed to build {method} {uri}: {e}"));
    let resp = app
        .clone()
        .oneshot(req)
        .await
        .unwrap_or_else(|e| panic!("oneshot failed for {method} {uri}: {e}"));
    let status = resp.status();
    let resp_headers = resp.headers().clone();
    let bytes = resp
        .into_body()
        .collect()
        .await
        .unwrap_or_else(|e| panic!("failed to read body for {method} {uri}: {e}"))
        .to_bytes()
        .to_vec();
    (status, resp_headers, bytes)
}

async fn send_json(
    app: &Router,
    method: Method,
    uri: &str,
    payload: Option<Value>,
) -> (StatusCode, axum::http::HeaderMap, Value) {
    let (headers, body) = match payload {
        Some(v) => (
            vec![("content-type", "application/json")],
            Body::from(v.to_string()),
        ),
        None => (vec![], Body::empty()),
    };
    let (status, resp_headers, bytes) = send_request(app, method.clone(), uri, &headers, body).await;
    let parsed: Value = serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        let preview = String::from_utf8_lossy(&bytes);
        panic!(
            "expected valid JSON from {method} {uri} (status {status}): {e}\nbody: {}",
            preview.chars().take(300).collect::<String>()
        );
    });
    assert_json_no_nan_or_inf(&format!("{method} {uri}"), &parsed, "$");
    (status, resp_headers, parsed)
}

fn assert_json_no_nan_or_inf(route: &str, value: &Value, path: &str) {
    match value {
        Value::Number(n) => {
            if let Some(f) = n.as_f64() {
                assert!(
                    f.is_finite(),
                    "route {route} emitted non-finite number at {path}: {n}"
                );
            }
        }
        Value::String(s) => {
            assert!(
                !matches!(
                    s.trim(),
                    "NaN" | "-NaN" | "Infinity" | "-Infinity" | "inf" | "-inf"
                ),
                "route {route} emitted non-finite string at {path}: {s:?}"
            );
        }
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                assert_json_no_nan_or_inf(route, item, &format!("{path}[{idx}]"));
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                assert_json_no_nan_or_inf(route, v, &format!("{path}.{k}"));
            }
        }
        Value::Null | Value::Bool(_) => {}
    }
}

fn assert_no_host_path_leaks(route: &str, value: &Value, path: &str) {
    match value {
        Value::String(s) => {
            for marker in FORBIDDEN_HOST_PATH_MARKERS {
                assert!(
                    !s.contains(marker),
                    "route {route} leaked host path marker {marker:?} at {path}: {s:?}"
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

fn assert_engine_object_honest(route: &str, engine: &Value, expected_env: Option<&str>) {
    let obj = engine
        .as_object()
        .unwrap_or_else(|| panic!("{route}: engine must be an object: {engine}"));
    let available = obj
        .get("available")
        .and_then(Value::as_bool)
        .unwrap_or_else(|| panic!("{route}: engine.available must be boolean: {engine}"));
    match obj.get("version") {
        Some(Value::String(ver)) => {
            assert!(
                available && !ver.trim().is_empty(),
                "{route}: version present when available={available}: {engine}"
            );
        }
        Some(Value::Null) => {
            assert!(
                !available,
                "{route}: version must not be null when available=true: {engine}"
            );
        }
        other => panic!("{route}: unexpected engine.version {other:?} in {engine}"),
    }
    let python = obj
        .get("python")
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("{route}: engine.python must be string: {engine}"));
    assert!(
        !python.trim().is_empty(),
        "{route}: engine.python must be non-empty"
    );
    assert!(
        !python.contains('/') && !python.contains('\\'),
        "{route}: engine.python must be sanitized basename, got {python:?}"
    );
    assert_eq!(
        obj.get("env").and_then(Value::as_str),
        expected_env,
        "{route}: engine.env mismatch"
    );
    assert!(
        obj.get("env_group").is_some_and(|v| v.is_null() || v.is_string()),
        "{route}: engine.env_group must be string or null"
    );
}

#[tokio::test]
async fn labs_list_and_detail_cover_all_46_canonical_manifests() {
    let toolkits_dir = locate_toolkits_dir().expect("toolkits/ dir must be discoverable");
    let loaded = list_manifests(&toolkits_dir);
    assert_eq!(
        loaded.len(),
        46,
        "expected 46 toolkit.toml manifests in {}",
        toolkits_dir.display()
    );
    for res in &loaded {
        assert!(res.is_ok(), "manifest failed validation: {res:?}");
    }

    let (app, _guard) = build_isolated_app("all46");

    // 1. GET /api/labs returns HTTP 200 with all 46 unique canonical IDs and valid schema fields.
    let (status, headers, list_body) = send_json(&app, Method::GET, "/api/labs", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_no_host_path_leaks("GET /api/labs", &list_body, "$");

    let etag = headers
        .get(header::ETAG)
        .and_then(|v| v.to_str().ok())
        .expect("GET /api/labs must return an ETag header")
        .to_string();

    let (not_mod_status, _, not_mod_bytes) = send_request(
        &app,
        Method::GET,
        "/api/labs",
        &[("if-none-match", &etag)],
        Body::empty(),
    )
    .await;
    assert_eq!(not_mod_status, StatusCode::NOT_MODIFIED);
    assert!(not_mod_bytes.is_empty());

    assert_eq!(
        list_body["errors"].as_array().map(Vec::len),
        Some(0),
        "GET /api/labs reported manifest errors: {}",
        list_body["errors"]
    );
    let caveats = list_body["preflight_caveats"]
        .as_array()
        .expect("GET /api/labs must include preflight_caveats array");
    assert_eq!(caveats.len(), LAB_PREFLIGHT_CAVEATS.len());

    let labs_arr = list_body["labs"]
        .as_array()
        .expect("GET /api/labs must include labs array");
    assert_eq!(
        labs_arr.len(),
        46,
        "expected exactly 46 labs from GET /api/labs, got {}",
        labs_arr.len()
    );

    let expected_ids: BTreeSet<&str> = CANONICAL_46_LAB_IDS.into_iter().collect();
    assert_eq!(expected_ids.len(), 46);

    let mut seen_ids = BTreeSet::new();
    let mut list_by_id: BTreeMap<String, Value> = BTreeMap::new();
    for entry in labs_arr {
        let id = entry["id"]
            .as_str()
            .expect("lab list item must have string id");
        assert!(
            seen_ids.insert(id.to_string()),
            "duplicate lab id in GET /api/labs: {id}"
        );
        let name = entry["name"]
            .as_str()
            .expect("lab list item must have string name");
        assert!(!name.trim().is_empty(), "{id}: empty name");
        let summary = entry["summary"]
            .as_str()
            .expect("lab list item must have string summary");
        assert!(!summary.trim().is_empty(), "{id}: empty summary");
        let env_str = entry["engine"]["env"].as_str();
        assert_engine_object_honest(&format!("GET /api/labs [{id}]"), &entry["engine"], env_str);
        list_by_id.insert(id.to_string(), entry.clone());
    }

    let seen_refs: BTreeSet<&str> = seen_ids.iter().map(String::as_str).collect();
    let missing: Vec<&&str> = expected_ids.difference(&seen_refs).collect();
    let extra: Vec<&&str> = seen_refs.difference(&expected_ids).collect();
    assert!(
        missing.is_empty() && extra.is_empty(),
        "GET /api/labs ID mismatch: missing={missing:?}, extra={extra:?}"
    );

    // 2. GET /api/labs/<id> returns HTTP 200 for every one of the 46 IDs with consistent fields.
    for id in CANONICAL_46_LAB_IDS {
        let route = format!("/api/labs/{id}");
        let (detail_status, _, detail) = send_json(&app, Method::GET, &route, None).await;
        assert_eq!(detail_status, StatusCode::OK, "{route}: {detail}");
        assert_no_host_path_leaks(&route, &detail, "$");

        let manifest_val = &detail["manifest"];
        let parsed: LabManifest = serde_json::from_value(manifest_val.clone())
            .unwrap_or_else(|e| panic!("{route}: manifest failed LabManifest deserialization: {e}"));
        assert_eq!(parsed.id, id);
        assert!(!parsed.name.trim().is_empty(), "{route}: empty manifest.name");
        assert!(
            !parsed.summary.trim().is_empty(),
            "{route}: empty manifest.summary"
        );
        assert!(
            !parsed.upstream.package.trim().is_empty(),
            "{route}: empty upstream.package"
        );
        assert!(
            !parsed.upstream.import.trim().is_empty(),
            "{route}: empty upstream.import"
        );
        assert!(
            !parsed.actions.is_empty(),
            "{route}: manifest must declare at least one action"
        );
        for action in &parsed.actions {
            let (entry_file, _) = action
                .entry
                .split_once(':')
                .unwrap_or_else(|| panic!("{route}: bad action entry {:?}", action.entry));
            let entry_path = toolkits_dir.join(id).join(entry_file);
            assert!(
                entry_path.is_file(),
                "{route}: action {:?} references missing entry file {}",
                action.id,
                entry_path.display()
            );
        }

        // Consistency with GET /api/labs summary row
        let list_row = &list_by_id[id];
        assert_eq!(manifest_val["name"], list_row["name"], "{route}: name mismatch");
        assert_eq!(
            manifest_val["summary"], list_row["summary"],
            "{route}: summary mismatch"
        );
        assert_eq!(
            detail["engine"]["available"], list_row["engine"]["available"],
            "{route}: engine.available mismatch vs GET /api/labs"
        );
        assert_eq!(
            detail["engine"]["version"], list_row["engine"]["version"],
            "{route}: engine.version mismatch vs GET /api/labs"
        );

        // Validate input declarations and parameter (options) schema + defaults.
        for input in &parsed.inputs {
            assert!(!input.id.trim().is_empty(), "{route}: empty input.id");
            assert!(!input.kind.trim().is_empty(), "{route}: empty input.kind");
            assert!(!input.label.trim().is_empty(), "{route}: empty input.label");
            assert!(input.max_bytes > 0, "{route}: input {} max_bytes == 0", input.id);
            for ext in &input.extensions {
                assert!(
                    ext.starts_with('.'),
                    "{route}: input {} extension {ext:?} must start with '.'",
                    input.id
                );
            }
        }
        assert!(
            !parsed.options.is_empty(),
            "{route}: manifest must declare parameter options"
        );
        for opt in &parsed.options {
            assert!(!opt.id.trim().is_empty(), "{route}: empty option.id");
            assert!(!opt.label.trim().is_empty(), "{route}: empty option.label");
            assert!(
                matches!(opt.kind.as_str(), "float" | "int" | "bool" | "enum" | "string"),
                "{route}: option {} invalid type {:?}",
                opt.id,
                opt.kind
            );
            assert!(
                !opt.default.is_null(),
                "{route}: option {} has null default",
                opt.id
            );
            if opt.kind == "enum" {
                let default_str = opt.default.as_str().unwrap_or("");
                assert!(
                    opt.choices.iter().any(|c| c == default_str),
                    "{route}: enum option {} default {:?} not in choices {:?}",
                    opt.id,
                    opt.default,
                    opt.choices
                );
            }
        }
        validate_options(&parsed, &Map::new())
            .unwrap_or_else(|e| panic!("{route}: default options failed validate_options: {e}"));

        assert_engine_object_honest(&route, &detail["engine"], parsed.env.as_deref());
        if id == "enzo-grackle" {
            assert_eq!(detail["engine"]["preflight"]["package"], "gracklepy");
            assert_eq!(detail["engine"]["preflight"]["pinned_version"], "1.2");
            assert_eq!(detail["engine"]["preflight"]["python_abi"], "cp312");
        }
    }
}

#[tokio::test]
async fn unknown_lab_id_returns_404_json() {
    let (app, _guard) = build_isolated_app("unknown_id");

    for bad_uri in [
        "/api/labs/nonexistent-lab-xyz",
        "/api/labs/NONEXISTENT_LAB",
        "/api/labs/..%2Fetc%2Fpasswd",
    ] {
        let (status, _, body) = send_json(&app, Method::GET, bad_uri, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{bad_uri}: {body}");
        assert_eq!(body["ok"], false, "{bad_uri}: {body}");
        assert!(body["error"].is_string(), "{bad_uri}: {body}");
    }
}

#[tokio::test]
async fn upload_and_input_path_confinement_rejects_traversal_with_4xx() {
    let (app, guard) = build_isolated_app("confinement");
    let sid = "contract-sess-01";
    let sessions_dir = guard.path().join("cache/labs/sessions");

    // A RAMSES output is a folder: any single file was accepted here, an .exe too, and then the run failed.
    for name in ["setup.exe", "info_00001.txt"] {
        let uri = format!("/api/labs/sessions/{sid}/inputs/snapshot?toolkit=ramses&name={name}");
        let (st, _, body) = send_request(&app, Method::POST, &uri, &[], Body::from("MZ")).await;
        let v: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST, "{name}: {v}");
        assert!(v["error"].as_str().unwrap_or("").contains("is a folder"), "{name}: {v}");
    }
    // Traversal / invalid session IDs and filenames on /api/labs/sessions/{sid}/inputs/{slot}
    let bad_uploads: [(&str, &str); 9] = [
        (
            &format!("/api/labs/sessions/{sid}/inputs/lines?toolkit=pyneb&name=../etc/passwd"),
            "accepts",
        ),
        (
            &format!(
                "/api/labs/sessions/{sid}/inputs/lines?toolkit=pyneb&name=..%2F..%2Fetc%2Fpasswd"
            ),
            "accepts",
        ),
        (
            &format!("/api/labs/sessions/{sid}/inputs/lines?toolkit=pyneb&name=/etc/passwd"),
            "accepts",
        ),
        (
            &format!("/api/labs/sessions/{sid}/inputs/lines?toolkit=pyneb&name=%2Fetc%2Fpasswd"),
            "accepts",
        ),
        (
            &format!("/api/labs/sessions/{sid}/inputs/lines?toolkit=pyneb&name=.."),
            "empty after sanitising",
        ),
        (
            &format!("/api/labs/sessions/{sid}/inputs/lines?toolkit=pyneb&name=///"),
            "empty after sanitising",
        ),
        (
            "/api/labs/sessions/..%2Fetc%2Fpasswd/inputs/lines?toolkit=pyneb&name=lines.dat",
            "session id",
        ),
        (
            "/api/labs/sessions/..%2F..%2Fescape/inputs/lines?toolkit=pyneb&name=lines.dat",
            "session id",
        ),
        (
            "/api/labs/sessions/bad/inputs/lines?toolkit=pyneb&name=lines.dat",
            "session id",
        ),
    ];
    for (uri, expected_err) in bad_uploads {
        let (status, _, body) = send_request(
            &app,
            Method::POST,
            uri,
            &[],
            Body::from("LINE OBJ1\nH1r_4861A 100\nO3_5007A 424.7\n"),
        )
        .await;
        assert!(
            status.is_client_error(),
            "expected 4xx for traversal upload {uri}, got {status} ({})",
            String::from_utf8_lossy(&body)
        );
        let parsed: Value = serde_json::from_slice(&body)
            .unwrap_or_else(|e| panic!("4xx response from {uri} must be JSON: {e}"));
        assert_eq!(parsed["ok"], false, "{uri}: {parsed}");
        let err_text = parsed["error"]
            .as_str()
            .unwrap_or_else(|| panic!("{uri}: missing string error in {parsed}"));
        assert!(
            err_text.contains(expected_err),
            "{uri}: expected error containing {expected_err:?}, got {err_text:?}"
        );
    }

    // Allowed-extension traversal upload: `sanitize_file_name` must strip directory segments
    // and write strictly inside `sessions/{sid}/inputs/` (never escaping to parent dirs).
    for (raw_name, expected_clean) in [
        ("..%2F..%2Fescape.dat", "escape.dat"),
        ("..%5C..%5Cwin_escape.dat", "win_escape.dat"),
    ] {
        let up_uri = format!("/api/labs/sessions/{sid}/inputs/lines?toolkit=pyneb&name={raw_name}");
        let (st, _, bytes) = send_request(
            &app,
            Method::POST,
            &up_uri,
            &[],
            Body::from("LINE ESC\nH1r_4861A 100\nO3_5007A 424.7\n"),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{up_uri}: {}", String::from_utf8_lossy(&bytes));
        let parsed: Value = serde_json::from_slice(&bytes).expect("valid JSON on stripped upload");
        assert_eq!(parsed["ok"], true, "{up_uri}: {parsed}");
        assert_eq!(parsed["name"], expected_clean, "{up_uri}: {parsed}");
        assert_eq!(
            parsed["ref"],
            format!("session:{sid}/lines__{expected_clean}"),
            "{up_uri}: {parsed}"
        );
        assert!(
            sessions_dir
                .join(sid)
                .join("inputs")
                .join(format!("lines__{expected_clean}"))
                .is_file(),
            "{up_uri}: confined file missing"
        );
        assert!(
            !sessions_dir.join(sid).join(expected_clean).exists()
                && !sessions_dir.join(expected_clean).exists()
                && !guard.path().join(expected_clean).exists(),
            "{up_uri}: upload escaped session inputs directory"
        );
    }

    // Traversal on /api/toolkit-upload/inspect
    for uri in [
        "/api/toolkit-upload/inspect?toolkit=arepo-sublink&filename=../etc/passwd",
        "/api/toolkit-upload/inspect?toolkit=arepo-sublink&filename=..%2Fsecret.csv",
        "/api/toolkit-upload/inspect?toolkit=arepo-sublink&filename=/etc/passwd",
        "/api/toolkit-upload/inspect?toolkit=arepo-sublink&filename=///",
    ] {
        let (status, _, body) = send_request(
            &app,
            Method::POST,
            uri,
            &[],
            Body::from("a,b\n1,2\n"),
        )
        .await;
        assert!(
            status.is_client_error(),
            "expected 4xx for {uri}, got {status}"
        );
        let parsed: Value = serde_json::from_slice(&body)
            .unwrap_or_else(|e| panic!("4xx response from {uri} must be JSON: {e}"));
        let err_text = parsed["error"]
            .as_str()
            .unwrap_or_else(|| panic!("{uri}: expected string error in {parsed}"));
        assert!(
            err_text.contains("path separators") || err_text.contains("Invalid filename"),
            "{uri}: unexpected inspect error {err_text:?}"
        );
    }

    // Legitimate confined upload succeeds and writes strictly inside <cache>/labs/sessions/<sid>/inputs/
    let valid_up_uri =
        format!("/api/labs/sessions/{sid}/inputs/lines?toolkit=pyneb&name=demo_lines.dat");
    let (ok_status, _, ok_bytes) = send_request(
        &app,
        Method::POST,
        &valid_up_uri,
        &[],
        Body::from("LINE DEMO_A\nH1r_4861A 100\nO3_5007A 424.7\n"),
    )
    .await;
    assert_eq!(ok_status, StatusCode::OK);
    let ok_json: Value = serde_json::from_slice(&ok_bytes).expect("valid JSON on upload");
    assert_eq!(ok_json["ok"], true);
    assert_eq!(ok_json["ref"], format!("session:{sid}/lines__demo_lines.dat"));
    let expected_file = sessions_dir.join(sid).join("inputs/lines__demo_lines.dat");
    assert!(
        expected_file.is_file(),
        "uploaded file must exist at {}",
        expected_file.display()
    );

    // Malformed content (non-HDF5 to arepo-sublink, non-PyNeb table to pyneb) -> 400
    let (bad_h5_status, _, bad_h5_body) = send_request(
        &app,
        Method::POST,
        &format!("/api/labs/sessions/{sid}/inputs/dataset?toolkit=arepo-sublink&name=snap.hdf5"),
        &[],
        Body::from("not an hdf5 payload"),
    )
    .await;
    assert_eq!(bad_h5_status, StatusCode::BAD_REQUEST);
    let bad_h5_json: Value = serde_json::from_slice(&bad_h5_body).unwrap();
    assert_eq!(bad_h5_json["ok"], false);
    assert!(
        bad_h5_json["error"]
            .as_str()
            .is_some_and(|e| e.contains("HDF5")),
        "unexpected HDF5 error: {bad_h5_json}"
    );

    let (bad_pyneb_status, _, bad_pyneb_body) = send_request(
        &app,
        Method::POST,
        &format!("/api/labs/sessions/{sid}/inputs/lines?toolkit=pyneb&name=broken.dat"),
        &[],
        Body::from("not a valid pyneb line table\njust prose here\n"),
    )
    .await;
    assert_eq!(bad_pyneb_status, StatusCode::BAD_REQUEST);
    let bad_pyneb_json: Value = serde_json::from_slice(&bad_pyneb_body).unwrap();
    assert_eq!(bad_pyneb_json["ok"], false);
    assert!(
        bad_pyneb_json["error"]
            .as_str()
            .is_some_and(|e| !e.is_empty()),
        "expected non-empty error for malformed PyNeb table: {bad_pyneb_json}"
    );

    // Traversal / malformed input references on POST /api/labs/run -> 4xx (never 200/500)
    let etc_passwd_expected_err = if Path::new("/etc/passwd").exists() {
        "outside allowed user data roots"
    } else {
        "does not exist"
    };
    let bad_refs = [
        ("path:/etc/passwd", etc_passwd_expected_err),
        ("/etc/passwd", "unknown input reference"),
        (
            &format!("session:{sid}/../../etc/passwd"),
            "bad file name in reference",
        ),
        ("session:../etc/passwd", "bad file name in reference"),
        (
            "path:/var/log/nonexistent_halosight_outside_root",
            "does not exist",
        ),
    ];
    for (bad_ref, expected_err) in bad_refs {
        let (status, _, body) = send_json(
            &app,
            Method::POST,
            "/api/labs/run",
            Some(json!({
                "toolkit": "pyneb",
                "action": "diagnose",
                "session_id": sid,
                "inputs": { "lines": bad_ref },
                "options": {}
            })),
        )
        .await;
        assert!(
            status.is_client_error(),
            "expected 4xx for run input ref {bad_ref:?}, got {status}: {body}"
        );
        assert_eq!(body["ok"], false, "{bad_ref}: {body}");
        let err_text = body["error"].as_str().unwrap_or("");
        assert!(
            err_text.contains(expected_err),
            "{bad_ref}: expected error containing {expected_err:?}, got {err_text:?}"
        );
    }

    // Outside-root confinement with an EXISTING allowed-extension (.dat) file outside explicit
    // CGS_DATA_ROOTS (isolated subprocess so process-global env vars never race parallel tests).
    let allowed_dir = guard.path().join("allowed_root");
    let outside_dir = guard.path().join("outside_root");
    std::fs::create_dir_all(&allowed_dir).unwrap();
    std::fs::create_dir_all(&outside_dir).unwrap();
    let sample_dat = "LINE OBJ1\nH1r_4861A 100\nO3_5007A 424.7\n";
    let inside_file = allowed_dir.join("inside.dat");
    let outside_file = outside_dir.join("escape.dat");
    std::fs::write(&inside_file, sample_dat).unwrap();
    std::fs::write(&outside_file, sample_dat).unwrap();

    let exe = std::env::current_exe().expect("locate current test executable");
    let child = std::process::Command::new(exe)
        .arg("--exact")
        .arg("outside_root_confinement_with_existing_allowed_ext_child")
        .arg("--nocapture")
        .env("CGS_CONTRACT_OUTSIDE_CHILD", "1")
        .env("CGS_DATA_ROOTS", &allowed_dir)
        .env("CGS_CONTRACT_INSIDE_FILE", &inside_file)
        .env("CGS_CONTRACT_OUTSIDE_FILE", &outside_file)
        .output()
        .expect("spawn isolated outside-root confinement child test");
    assert!(
        child.status.success(),
        "outside-root confinement child failed ({}):\nstdout:\n{}\nstderr:\n{}",
        child.status,
        String::from_utf8_lossy(&child.stdout),
        String::from_utf8_lossy(&child.stderr)
    );

    // Traversal on session PUT and job GET routes -> 4xx JSON with ok:false + error
    let (put_status, _, put_body) = send_json(
        &app,
        Method::PUT,
        "/api/labs/sessions/..%2Fetc%2Fpasswd",
        Some(json!({ "toolkit": "pyneb" })),
    )
    .await;
    assert!(put_status.is_client_error(), "got {put_status}: {put_body}");
    assert_eq!(put_body["ok"], false, "{put_body}");
    assert!(
        put_body["error"].as_str().is_some_and(|e| !e.is_empty()),
        "expected non-empty error on PUT traversal: {put_body}"
    );

    let (job_status, _, job_body) =
        send_json(&app, Method::GET, "/api/labs/jobs/..%2Fetc", None).await;
    assert!(job_status.is_client_error(), "got {job_status}: {job_body}");
    assert_eq!(job_body["ok"], false, "{job_body}");
    assert!(
        job_body["error"].as_str().is_some_and(|e| !e.is_empty()),
        "expected non-empty error on GET job traversal: {job_body}"
    );
}

#[tokio::test]
async fn outside_root_confinement_with_existing_allowed_ext_child() {
    if std::env::var_os("CGS_CONTRACT_OUTSIDE_CHILD").is_none() {
        return;
    }
    let inside_file = std::env::var("CGS_CONTRACT_INSIDE_FILE")
        .expect("CGS_CONTRACT_INSIDE_FILE must be set in child");
    let outside_file = std::env::var("CGS_CONTRACT_OUTSIDE_FILE")
        .expect("CGS_CONTRACT_OUTSIDE_FILE must be set in child");

    let (app, _guard) = build_isolated_app("outside_root_child");
    let sid = "contract-sess-02";

    // Existing .dat file outside CGS_DATA_ROOTS must be rejected specifically by confinement.
    let (out_status, _, out_body) = send_json(
        &app,
        Method::POST,
        "/api/labs/run",
        Some(json!({
            "toolkit": "pyneb",
            "action": "diagnose",
            "session_id": sid,
            "inputs": { "lines": format!("path:{outside_file}") },
            "options": {}
        })),
    )
    .await;
    assert_eq!(out_status, StatusCode::BAD_REQUEST, "{out_body}");
    assert_eq!(out_body["ok"], false, "{out_body}");
    let out_err = out_body["error"].as_str().unwrap_or("");
    assert!(
        out_err.contains("outside allowed user data roots"),
        "expected outside-root confinement error, got: {out_err:?}"
    );

    // Identical .dat file inside CGS_DATA_ROOTS passes confinement (`resolve_input_ref`) and only
    // hits the subsequent `session_id` check without spawning a background job.
    let (in_status, _, in_body) = send_json(
        &app,
        Method::POST,
        "/api/labs/run",
        Some(json!({
            "toolkit": "pyneb",
            "action": "diagnose",
            "session_id": "bad!",
            "inputs": { "lines": format!("path:{inside_file}") },
            "options": {}
        })),
    )
    .await;
    assert_eq!(in_status, StatusCode::BAD_REQUEST, "{in_body}");
    assert_eq!(in_body["ok"], false, "{in_body}");
    assert_eq!(
        in_body["error"], "bad session id",
        "inside-root .dat file should pass confinement and fail only at session_id: {in_body}"
    );
}

#[tokio::test]
async fn negative_manifest_and_run_validation_contracts() {
    // 1. Missing toolkits/ directory -> 503 Service Unavailable JSON on list, detail, and run.
    let (missing_state, _missing_guard) = build_isolated_state("missing_toolkits");
    missing_state.labs.set_toolkits_override_for_test(None);
    let missing_app = build_router(missing_state);

    for (method, uri, payload) in [
        (Method::GET, "/api/labs", None),
        (Method::GET, "/api/labs/pyneb", None),
        (
            Method::POST,
            "/api/labs/run",
            Some(json!({
                "toolkit": "pyneb",
                "action": "diagnose",
                "inputs": { "lines": "example" },
                "options": {}
            })),
        ),
    ] {
        let (st, _, body) = send_json(&missing_app, method.clone(), uri, payload).await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE, "{method} {uri}: {body}");
        assert_eq!(body["ok"], false, "{method} {uri}: {body}");
        assert!(
            body["error"]
                .as_str()
                .is_some_and(|e| e.contains("toolkits/")),
            "{method} {uri}: expected toolkits/ error, got {body}"
        );
    }

    // 2. Empty toolkits/ directory -> 200 with empty labs/errors and 404 JSON on detail.
    let (empty_state, empty_guard) = build_isolated_state("empty_toolkits");
    let empty_tk = empty_guard.path().join("empty_toolkits");
    std::fs::create_dir_all(empty_tk.join("_runtime")).unwrap();
    empty_state
        .labs
        .set_toolkits_override_for_test(Some(empty_tk));
    let empty_app = build_router(empty_state);

    let (empty_st, _, empty_body) = send_json(&empty_app, Method::GET, "/api/labs", None).await;
    assert_eq!(empty_st, StatusCode::OK, "{empty_body}");
    assert_eq!(empty_body["labs"].as_array().map(Vec::len), Some(0));
    assert_eq!(empty_body["errors"].as_array().map(Vec::len), Some(0));

    let (empty_det_st, _, empty_det_body) =
        send_json(&empty_app, Method::GET, "/api/labs/pyneb", None).await;
    assert_eq!(empty_det_st, StatusCode::NOT_FOUND, "{empty_det_body}");
    assert_eq!(empty_det_body["ok"], false);
    assert!(empty_det_body["error"].is_string());

    // 3. Broken toolkit.toml schemas -> reported in errors[] on GET /api/labs and 404 on detail.
    let (broken_state, broken_guard) = build_isolated_state("broken_toolkits");
    let broken_tk = broken_guard.path().join("broken_toolkits");
    std::fs::create_dir_all(broken_tk.join("_runtime")).unwrap();
    let broken_cases: [(&str, &str); 5] = [
        ("malformed", "id = [unclosed"),
        (
            "no-actions",
            r#"
id = "no-actions"
name = "No Actions"
summary = "Missing actions"
[upstream]
package = "pkg"
import = "pkg"
"#,
        ),
        (
            "bad-opt-type",
            r#"
id = "bad-opt-type"
name = "Bad Option Type"
summary = "Invalid option type"
[upstream]
package = "pkg"
import = "pkg"
[[options]]
id = "weird"
type = "complex"
label = "Weird"
default = 1
[[actions]]
id = "run"
label = "Run"
entry = "adapter.py:run"
"#,
        ),
        (
            "bad-opt-range",
            r#"
id = "bad-opt-range"
name = "Out Of Range Default"
summary = "Default out of bounds"
[upstream]
package = "pkg"
import = "pkg"
[[options]]
id = "ratio"
type = "float"
label = "Ratio"
default = 99.0
min = 1.0
max = 5.0
[[actions]]
id = "run"
label = "Run"
entry = "adapter.py:run"
"#,
        ),
        (
            "mismatch-id",
            r#"
id = "different-id"
name = "Mismatch ID"
summary = "Folder and declared id mismatch"
[upstream]
package = "pkg"
import = "pkg"
[[actions]]
id = "run"
label = "Run"
entry = "adapter.py:run"
"#,
        ),
    ];
    for (dir_name, toml_text) in broken_cases {
        let dir = broken_tk.join(dir_name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("toolkit.toml"), toml_text).unwrap();
    }
    broken_state
        .labs
        .set_toolkits_override_for_test(Some(broken_tk));
    let broken_app = build_router(broken_state);

    let (brk_st, _, brk_body) = send_json(&broken_app, Method::GET, "/api/labs", None).await;
    assert_eq!(brk_st, StatusCode::OK, "{brk_body}");
    assert_eq!(brk_body["labs"].as_array().map(Vec::len), Some(0));
    let errs = brk_body["errors"]
        .as_array()
        .expect("broken manifests must populate errors[]");
    assert_eq!(errs.len(), broken_cases.len(), "errors: {brk_body}");
    let err_joined = errs
        .iter()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join("\n");
    for (dir_name, _) in broken_cases {
        assert!(
            err_joined.contains(dir_name),
            "GET /api/labs errors[] missing broken lab {dir_name:?}: {errs:?}"
        );
        let (det_st, _, det_body) =
            send_json(&broken_app, Method::GET, &format!("/api/labs/{dir_name}"), None).await;
        assert_eq!(det_st, StatusCode::NOT_FOUND, "{dir_name}: {det_body}");
        assert_eq!(det_body["ok"], false, "{dir_name}: {det_body}");
        assert!(
            det_body["error"].as_str().is_some_and(|e| !e.is_empty()),
            "{dir_name}: {det_body}"
        );
    }

    // 4. POST /api/labs/run rejects unknown options, out-of-range options, missing required
    //    inputs, and unknown actions with 400 JSON.
    let (real_app, _real_guard) = build_isolated_app("run_negative");
    let invalid_run_cases: [(&str, Value, &str); 4] = [
        (
            "unknown option",
            json!({
                "toolkit": "pyneb",
                "action": "diagnose",
                "inputs": { "lines": "example" },
                "options": { "bogus_opt": 1 }
            }),
            "unknown option",
        ),
        (
            "out-of-range option",
            json!({
                "toolkit": "pyneb",
                "action": "diagnose",
                "inputs": { "lines": "example" },
                "options": { "balmer_ratio": 99.0 }
            }),
            "it must be between",
        ),
        (
            "missing required input",
            json!({
                "toolkit": "pyneb",
                "action": "diagnose",
                "inputs": {},
                "options": {}
            }),
            "is required",
        ),
        (
            "unknown action",
            json!({
                "toolkit": "pyneb",
                "action": "nonexistent_action",
                "inputs": { "lines": "example" },
                "options": {}
            }),
            "has no action",
        ),
    ];
    for (label, payload, expected_err) in invalid_run_cases {
        let (st, _, body) =
            send_json(&real_app, Method::POST, "/api/labs/run", Some(payload)).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{label}: {body}");
        assert_eq!(body["ok"], false, "{label}: {body}");
        let err_text = body["error"].as_str().unwrap_or("");
        assert!(
            err_text.contains(expected_err),
            "{label}: expected error containing {expected_err:?}, got {err_text:?}"
        );
    }
}

#[tokio::test]
async fn session_lifecycle_and_honest_preflight_on_missing_binaries_return_valid_json() {
    let (app, _guard) = build_isolated_app("session_preflight");
    let sid = "contract-sess-lifecycle";

    // Session PUT / GET / LIST roundtrip
    let (put_status, _, put_body) = send_json(
        &app,
        Method::PUT,
        &format!("/api/labs/sessions/{sid}"),
        Some(json!({
            "toolkit": "pyneb",
            "title": "Contract Test Nebula",
            "options": { "temp_diag": "[OIII] 4363/5007" }
        })),
    )
    .await;
    assert_eq!(put_status, StatusCode::OK, "{put_body}");
    assert_eq!(put_body["ok"], true);

    let (get_status, _, get_body) =
        send_json(&app, Method::GET, &format!("/api/labs/sessions/{sid}"), None).await;
    assert_eq!(get_status, StatusCode::OK, "{get_body}");
    assert_eq!(get_body["id"], sid);
    assert_eq!(get_body["toolkit"], "pyneb");
    assert_eq!(get_body["title"], "Contract Test Nebula");
    assert!(get_body["updated_ms"].is_u64());

    let (list_status, _, list_body) =
        send_json(&app, Method::GET, "/api/labs/sessions?toolkit=pyneb", None).await;
    assert_eq!(list_status, StatusCode::OK, "{list_body}");
    assert!(
        list_body["sessions"]
            .as_array()
            .is_some_and(|arr| arr.iter().any(|s| s["id"] == sid)),
        "saved session missing from list: {list_body}"
    );

    // Missing session -> 404 JSON; invalid session -> 400 JSON (never 500)
    let (missing_sess_status, _, missing_sess_body) = send_json(
        &app,
        Method::GET,
        "/api/labs/sessions/nonexistent-session-xyz",
        None,
    )
    .await;
    assert_eq!(missing_sess_status, StatusCode::NOT_FOUND);
    assert_eq!(missing_sess_body["ok"], false);

    let (bad_sess_status, _, bad_sess_body) = send_json(
        &app,
        Method::PUT,
        &format!("/api/labs/sessions/{sid}"),
        Some(json!({ "toolkit": "BAD_SLUG!" })),
    )
    .await;
    assert_eq!(bad_sess_status, StatusCode::BAD_REQUEST);
    assert_eq!(bad_sess_body["ok"], false);

    // Honest preflight endpoints on empty managed envs / missing external binaries never 500.
    for id in [
        "athena",
        "cloudy",
        "enzo-grackle",
        "rascas",
        "skirt",
        "thor",
        "vpfit",
        "xspec",
    ] {
        let (st, _, v) = send_json(&app, Method::GET, &format!("/api/labs/{id}"), None).await;
        assert_eq!(st, StatusCode::OK, "/api/labs/{id}: {v}");
        assert_no_host_path_leaks(&format!("GET /api/labs/{id}"), &v, "$");
        assert!(v["engine"]["available"].is_boolean());
    }

    let (envs_st, _, envs_v) = send_json(&app, Method::GET, "/api/envs", None).await;
    assert_eq!(envs_st, StatusCode::OK, "/api/envs: {envs_v}");
    assert!(envs_v["groups"].is_array(), "/api/envs: {envs_v}");
    assert!(envs_v["python"].is_string(), "/api/envs: {envs_v}");

    let (backends_st, _, backends_v) =
        send_json(&app, Method::GET, "/api/backends/status", None).await;
    assert_eq!(backends_st, StatusCode::OK, "/api/backends/status: {backends_v}");
    assert_no_host_path_leaks("GET /api/backends/status", &backends_v, "$");
    assert!(backends_v["packages"].is_array());

    let (engines_st, _, engines_v) =
        send_json(&app, Method::GET, "/api/toolkit-engines", None).await;
    assert_eq!(engines_st, StatusCode::OK, "/api/toolkit-engines: {engines_v}");
    assert_no_host_path_leaks("GET /api/toolkit-engines", &engines_v, "$");
    assert_eq!(engines_v["count"], 46);
    let toolkits = engines_v["toolkits"].as_array().expect("toolkits array");
    assert_eq!(toolkits.len(), 46);
    for tk in toolkits {
        let default_engine = tk["default_engine"].as_str().unwrap_or("");
        assert!(
            matches!(default_engine, "upstream" | "builtin_rust" | "unavailable"),
            "unexpected default_engine for {}: {default_engine:?}",
            tk["slug"]
        );
    }

    // Broken / failing managed Python binary for `cgm` group must produce honest `available: false`
    // JSON (never 500 panic).
    #[cfg(unix)]
    if std::env::var_os("CGS_PYTHON").is_none_or(|v| v.is_empty()) {
        use std::os::unix::fs::PermissionsExt;

        let guard_broken = TempDirGuard::new("broken_shim");
        let cache_dir = guard_broken.path().join("cache");
        let envs_root = guard_broken.path().join("envs");
        let bin_dir = envs_root.join("envs/cgm/1111111111111111-1111111111111111/venv/bin");
        std::fs::create_dir_all(&cache_dir).unwrap();
        std::fs::create_dir_all(&bin_dir).unwrap();
        let py = bin_dir.join("python");
        std::fs::write(&py, "#!/bin/sh\necho 'missing dependency' >&2\nexit 127\n").unwrap();
        std::fs::set_permissions(&py, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(
            envs_root.join("envs/cgm/current"),
            "1111111111111111-1111111111111111",
        )
        .unwrap();

        let broken_app = build_router(
            AppState::new(guard_broken.path().join("no-ui"), cache_dir)
                .with_envs_manager(EnvsManager::new(Some(envs_root), Vec::new())),
        );
        let (st, _, v) = send_json(&broken_app, Method::GET, "/api/labs/enzo-grackle", None).await;
        assert_eq!(st, StatusCode::OK, "broken shim must still return 200 JSON: {v}");
        assert_eq!(v["engine"]["available"], false);
        assert!(v["engine"]["version"].is_null());
        assert_eq!(v["engine"]["env_group"], "cgm");
        assert_eq!(v["engine"]["preflight"]["package"], "gracklepy");
        assert_no_host_path_leaks("GET /api/labs/enzo-grackle (broken shim)", &v, "$");
    }
}
