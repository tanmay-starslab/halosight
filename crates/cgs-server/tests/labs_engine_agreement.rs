//! The engine a toolkit's `Run` reports equals the engine its status route predicts, for the same
//! inputs (saved backend mode, request `engine_mode` / `prefer_upstream`, env health).
//!
//! Own test binary: one test sets `CGS_UPSTREAM_WORKER_TIMEOUT_SECS` for the whole process.
//!
//! - `every_toolkit_and_mode_agree_without_upstream_envs`: all 46 toolkits x auto/upstream/preview on a
//!   server without managed envs.
//! - `stub_env_*`: a managed `radex` env whose python is a shell shim that answers the import probe and
//!   the worker, so upstream is importable and runs; covers the request variants and a worker timeout.
//! - `real_envs_*` (ignored; Slurm): the same agreement against the real managed envs in
//!   `CGS_REAL_ENVS_DIR` for the labs in `CGS_REAL_LABS`.

#![cfg(unix)] // the stub envs are /bin/sh scripts

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    Router,
};
use cgs_server::toolkit_guard::{ENGINE_POLICY, STILL_STARTING};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tower::ServiceExt;

const MODES: [&str; 3] = ["auto", "upstream", "preview"];

async fn call(app: &Router, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.map(|b| b.to_string()).unwrap_or_default()))
        .unwrap();
    match tokio::time::timeout(Duration::from_secs(900), app.clone().oneshot(req)).await {
        Err(_) => (StatusCode::GATEWAY_TIMEOUT, json!({"error": "test timeout"})),
        Ok(resp) => {
            let resp = resp.unwrap();
            let status = resp.status();
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            (status, serde_json::from_slice(&bytes).unwrap_or(json!({})))
        }
    }
}

fn scratch(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("cgs-engine-agree-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// "upstream" when the provenance record says the real package produced the result, else "builtin_rust".
/// `engine_used` is not enough: dsps names itself there after running only its cosmology.
fn ran(answer: &Value) -> &'static str {
    if answer["engine_provenance"]["kind"] == "upstream" { "upstream" } else { "builtin_rust" }
}

async fn set_mode(app: &Router, slug: &str, mode: &str) {
    let (st, v) = call(app, Method::POST, "/api/backends/mode", Some(json!({"toolkit": slug, "mode": mode}))).await;
    assert_eq!(st, StatusCode::OK, "set mode {slug}={mode}: {v}");
}

/// The status route's prediction for one toolkit and one request body (as a query).
async fn predicted(app: &Router, slug: &str, request: &Value) -> String {
    let mut q = format!("&slug={slug}");
    if let Some(m) = request["engine_mode"].as_str() {
        q.push_str(&format!("&engine_mode={m}"));
    }
    if let Some(b) = request["prefer_upstream"].as_bool() {
        q.push_str(&format!("&prefer_upstream={b}"));
    }
    let (st, all) = call(app, Method::GET, &format!("/api/toolkit-engines?x=1{q}"), None).await;
    assert_eq!(st, StatusCode::OK);
    let row = all["toolkits"].as_array().unwrap().iter().find(|r| r["slug"] == slug).unwrap().clone();
    // The status route says the same thing as the engines route.
    let (st, s) = call(app, Method::GET, &format!("/api/toolkits/{slug}/status?x=1{q}"), None).await;
    if st == StatusCode::OK && s.get("engine").is_some() {
        assert_eq!(s["engine"]["default_engine"], row["default_engine"], "{slug}: status route vs engines route");
    }
    row["default_engine"].as_str().unwrap().to_string()
}

/// `None` when the answer agrees with the prediction, else why not. One rule:
/// - predicted `upstream` or `builtin_rust`: a 200 whose engine is exactly that;
/// - predicted `unavailable` (upstream insisted on and not usable): an error, never a quiet preview.
fn disagreement(slug: &str, label: &str, predicted: &str, status: StatusCode, answer: &Value) -> Option<String> {
    let ok = if predicted == "unavailable" { !status.is_success() } else { status == StatusCode::OK && ran(answer) == predicted };
    (!ok).then(|| format!("{slug} [{label}]: status predicts {predicted}, Run answered {status} engine_used={} error={}", answer["engine_used"], answer["error"]))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn every_toolkit_and_mode_agree_without_upstream_envs() {
    let tmp = scratch("all");
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()));
    // Toolkits whose empty-body Run answers 200 (the others need a dataset or binary).
    let mut runnable = Vec::new();
    for (slug, _, _) in ENGINE_POLICY {
        let (st, _) = call(&app, Method::POST, &format!("/api/toolkits/{slug}/run"), Some(json!({}))).await;
        if st == StatusCode::OK {
            runnable.push(*slug);
        }
    }
    assert!(runnable.len() >= 30, "only {} toolkits answer an empty Run", runnable.len());
    let mut findings = Vec::new();
    for mode in MODES {
        for slug in &runnable {
            set_mode(&app, slug, mode).await;
        }
        for slug in &runnable {
            for body in [json!({}), json!({"prefer_upstream": true}), json!({"engine_mode": "upstream"})] {
                // grizli and mesa answer 422 or 400 to a field their request type does not know.
                let p = predicted(&app, slug, &body).await;
                let (st, v) = call(&app, Method::POST, &format!("/api/toolkits/{slug}/run"), Some(body.clone())).await;
                if st != StatusCode::UNPROCESSABLE_ENTITY {
                    findings.extend(disagreement(slug, &format!("{mode} {body}"), &p, st, &v));
                }
            }
        }
    }
    assert!(findings.is_empty(), "{} disagreements:\n{}", findings.len(), findings.join("\n"));
}

// ---- stub env: a managed radex env that "has" pythonradex ----

fn write_shim(root: &Path, group: &str, probe: &str, fixture: &Path, mode_file: &Path) {
    let bin = root.join(format!("envs/{group}/1111111111111111-1111111111111111/venv/bin"));
    std::fs::create_dir_all(&bin).unwrap();
    // Probe (`-c`): the package imports. Worker: slow / fail / the canned answer, chosen by the mode file.
    let shim = format!(
        r#"#!/bin/sh
case "$*" in
  *find_spec*) echo '{{"python_version":"3.12.1","packages":{probe}}}'; exit 0;;
esac
case "$(cat {mode})" in
  slow) sleep 30;;
  fail) echo "boom" >&2; exit 1;;
  *) cat {fixture};;
esac
"#,
        probe = probe,
        mode = mode_file.display(),
        fixture = fixture.display()
    );
    let py = bin.join("python");
    std::fs::write(&py, shim).unwrap();
    std::fs::set_permissions(&py, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(root.join(format!("envs/{group}/current")), "1111111111111111-1111111111111111").unwrap();
}

/// What the real worker would print, built from the built-in solver's own answer.
fn worker_fixture() -> Value {
    let resp = cgs_core::run_radex_studio(&cgs_core::RadexRunRequest::default());
    let mut v = serde_json::to_value(resp).unwrap();
    v["engine_mode"] = json!("upstream");
    v["engine_used"] = json!("upstream_pythonradex (9.9.9)");
    v["engine_label"] = json!("Upstream pythonradex");
    v["upstream_version"] = json!("9.9.9");
    v
}

fn stub_app(tag: &str, worker_mode: &str) -> Option<(Router, PathBuf, PathBuf)> {
    // An explicit CGS_PYTHON overrides managed envs by contract.
    if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.is_empty()) {
        return None;
    }
    let tmp = scratch(tag);
    let fixture = tmp.join("fixture.json");
    std::fs::write(&fixture, worker_fixture().to_string()).unwrap();
    let mode_file = tmp.join("worker_mode");
    std::fs::write(&mode_file, worker_mode).unwrap();
    let root = tmp.join("envs_root");
    write_shim(&root, "radex", r#"{"pythonradex":"9.9.9"}"#, &fixture, &mode_file);
    let envs = cgs_server::envs::EnvsManager::new(Some(root), Vec::new());
    let state = AppState::new(tmp.join("no-ui"), tmp.clone()).with_envs_manager(envs);
    Some((build_router(state), tmp, mode_file))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stub_env_radex_run_follows_the_status_prediction_in_every_mode() {
    let Some((app, _tmp, _)) = stub_app("stub-modes", "ok") else { return };
    let requests = [
        json!({}),
        json!({"engine_mode": "preview"}),
        json!({"engine_mode": "upstream"}),
        json!({"engine_mode": "auto"}),
        json!({"prefer_upstream": true}),
        json!({"prefer_upstream": false}),
    ];
    let mut findings = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for mode in MODES {
        set_mode(&app, "radex", mode).await;
        for body in &requests {
            let p = predicted(&app, "radex", body).await;
            let (st, v) = call(&app, Method::POST, "/api/toolkits/radex/run", Some(body.clone())).await;
            assert_eq!(st, StatusCode::OK, "radex {mode} {body}: {v}");
            seen.insert(p.clone());
            findings.extend(disagreement("radex", &format!("{mode} {body}"), &p, st, &v));
        }
    }
    assert!(findings.is_empty(), "{}", findings.join("\n"));
    // The matrix reached both engines, so the check cannot pass by always predicting one answer.
    assert!(seen.contains("upstream") && seen.contains("builtin_rust"), "{seen:?}");
    // The reviewed case: backend mode preview, empty body.
    set_mode(&app, "radex", "preview").await;
    let (_, v) = call(&app, Method::POST, "/api/toolkits/radex/run", Some(json!({}))).await;
    assert_eq!(ran(&v), "builtin_rust", "preview mode must not run upstream: {}", v["engine_used"]);
    assert_eq!(predicted(&app, "radex", &json!({})).await, "builtin_rust");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stub_env_slow_first_run_says_so_and_is_retryable() {
    // Process-wide; this binary's other tests use instant stubs, so two seconds are safe.
    std::env::set_var("CGS_UPSTREAM_WORKER_TIMEOUT_SECS", "2");
    let Some((app, tmp, mode_file)) = stub_app("stub-slow", "slow") else { return };

    let (st, v) = call(&app, Method::POST, "/api/toolkits/radex/run", Some(json!({}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(ran(&v), "builtin_rust");
    let reason = v["fallback_reason"].as_str().unwrap_or("");
    assert!(reason.starts_with(STILL_STARTING), "reason: {reason}");
    assert_eq!(v["retryable"], json!(true), "marker missing: {v}");

    // An interpreter too slow even for the package look-up: phoebe answered "not installed" here.
    let py = tmp.join("envs_root/envs/dyn/1111111111111111-1111111111111111/venv/bin/python");
    write_shim(&tmp.join("envs_root"), "dyn", "{}", &mode_file, &mode_file);
    std::fs::write(&py, "#!/bin/sh\nsleep 30\n").unwrap();
    let (_, v) = call(&app, Method::POST, "/api/toolkits/phoebe/run", Some(json!({}))).await;
    assert!(v["fallback_reason"].as_str().unwrap_or("").starts_with(STILL_STARTING), "{}", v["fallback_reason"]);
    assert_eq!(v["retryable"], json!(true));

    // Insisting on upstream gets an error, not a quiet preview.
    let (st, _) = call(&app, Method::POST, "/api/toolkits/radex/run", Some(json!({"engine_mode": "upstream"}))).await;
    assert!(!st.is_success(), "upstream-only Run must fail while the worker is slow, got {st}");

    // A worker that fails for another reason is not a cold start: no marker, its own reason.
    std::fs::write(&mode_file, "fail").unwrap();
    let (st, v) = call(&app, Method::POST, "/api/toolkits/radex/run", Some(json!({}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let reason = v["fallback_reason"].as_str().unwrap_or("");
    assert!(!reason.starts_with(STILL_STARTING) && !reason.is_empty(), "reason: {reason}");
    assert!(v.get("retryable").is_none(), "{v}");

    // Once the worker is warm the same Run is upstream, with no fallback and no marker.
    std::fs::write(&mode_file, "ok").unwrap();
    let (st, v) = call(&app, Method::POST, "/api/toolkits/radex/run", Some(json!({}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(ran(&v), "upstream");
    assert!(v["fallback_reason"].is_null() && v.get("retryable").is_none(), "{v}");
}

/// Labs whose upstream package only reads a file: with the package importable and no file, status must
/// not promise upstream, and a Run that insists on it gets an error naming the file. swift answered 200
/// with its analytic preview here.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stub_env_snapshot_labs_never_promise_upstream_without_a_file() {
    if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.is_empty()) {
        return;
    }
    let tmp = scratch("stub-files");
    let (fixture, mode_file) = (tmp.join("fixture.json"), tmp.join("worker_mode"));
    std::fs::write(&fixture, r#"{"engine_mode":"analytical_preview","upstream_available":true,"warnings":["Upload a snapshot"],"result":null}"#).unwrap();
    std::fs::write(&mode_file, "ok").unwrap();
    let root = tmp.join("envs_root");
    write_shim(&root, "cgm", r#"{"swiftsimio":"12.4.0","gizmo_analysis":"1.1","osyris":"3.2.1","illustris_python":"1.1.1"}"#, &fixture, &mode_file);
    let envs = cgs_server::envs::EnvsManager::new(Some(root), Vec::new());
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()).with_envs_manager(envs));
    for slug in ["swift", "gizmo-fire", "ramses", "arepo-sublink"] {
        let uri = format!("/api/toolkits/{slug}/run");
        let row = call(&app, Method::GET, &format!("/api/toolkit-engines?slug={slug}"), None).await.1["toolkits"][0].clone();
        assert_eq!((&row["upstream_importable"], &row["upstream_on_request"]), (&json!(true), &json!("unavailable")), "{row}");
        assert!(row["needs"].as_str().unwrap().contains("uploaded"), "{row}");
        assert_eq!(predicted(&app, slug, &json!({"prefer_upstream": true})).await, "builtin_rust", "{slug}");
        let (st, v) = call(&app, Method::POST, &uri, Some(json!({"prefer_upstream": true}))).await;
        assert_eq!((st, ran(&v)), (StatusCode::OK, "builtin_rust"), "{slug}: {v}");
        for (mode, body) in [("auto", json!({"engine_mode": "upstream"})), ("upstream", json!({}))] {
            set_mode(&app, slug, mode).await;
            assert_eq!(predicted(&app, slug, &body).await, "unavailable", "{slug} {mode}");
            let (st, v) = call(&app, Method::POST, &uri, Some(body.clone())).await;
            assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE, "{slug} {mode} {body}: {v}");
            assert!(!v["error"].as_str().unwrap_or("").is_empty(), "{v}");
        }
    }
}

/// Numbers these three toolkits clamp without echoing them were accepted with 200 at any value.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unechoed_out_of_range_numbers_are_400_with_the_field_name() {
    let tmp = scratch("unechoed");
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()));
    for (slug, bad, good, field) in [
        ("eazy-sextractor", json!({"eazy": {"z_min": -1e30}}), json!({"eazy": {"z_min": 0.1}}), "z_min"),
        ("emcee-dynesty", json!({"burn_in_frac": -1e30}), json!({"burn_in_frac": 0.4}), "burn_in_frac"),
        ("pynbody-tangos", json!({"align_radius_kpc": -1e30}), json!({"align_radius_kpc": 5.0}), "align_radius_kpc"),
    ] {
        let uri = format!("/api/toolkits/{slug}/run");
        let (st, v) = call(&app, Method::POST, &uri, Some(bad)).await;
        assert_eq!((st, &v["field"]), (StatusCode::BAD_REQUEST, &json!(field)), "{slug}: {v}");
        let (st, v) = call(&app, Method::POST, &uri, Some(good)).await;
        assert_eq!(st, StatusCode::OK, "{slug}: {v}");
    }
}

/// A host or env with yt but no trident: trident-yt runs upstream with yt alone, so status must say so.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stub_env_trident_yt_with_only_yt_is_importable_like_run_says() {
    if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.is_empty()) {
        return;
    }
    let tmp = scratch("stub-yt");
    let (fixture, mode_file) = (tmp.join("fixture.json"), tmp.join("worker_mode"));
    std::fs::write(&fixture, "{}").unwrap();
    std::fs::write(&mode_file, "ok").unwrap();
    let root = tmp.join("envs_root");
    write_shim(&root, "cgm", r#"{"trident":null,"yt":"4.4.4"}"#, &fixture, &mode_file);
    let envs = cgs_server::envs::EnvsManager::new(Some(root), Vec::new());
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()).with_envs_manager(envs));
    set_mode(&app, "trident-yt", "upstream").await;
    assert_eq!(predicted(&app, "trident-yt", &json!({})).await, "upstream");
    set_mode(&app, "trident-yt", "auto").await;
    assert_eq!(predicted(&app, "trident-yt", &json!({"prefer_upstream": true})).await, "upstream");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn warned_gross_clamps_are_still_400_with_the_field_name() {
    let tmp = scratch("clamp");
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()));
    for (slug, body, field) in [
        ("rebound", json!({"t_end": 1e30}), "t_end"),
        ("rebound", json!({"dt": 1e30}), "dt"),
        ("rebound", json!({"dt": -5}), "dt"),
        ("camb-class", json!({"h0": -5}), "h0"),
    ] {
        let (st, v) = call(&app, Method::POST, &format!("/api/toolkits/{slug}/run"), Some(body.clone())).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{slug} {body}: {v}");
        assert!(v["error"].as_str().unwrap_or("").contains(field) || v["field"] == field, "{slug} {body}: {v}");
    }
}

// ---- real managed envs (Slurm) ----

fn real_app() -> (Router, Vec<String>) {
    let root = PathBuf::from(std::env::var("CGS_REAL_ENVS_DIR").expect("CGS_REAL_ENVS_DIR"));
    let labs = std::env::var("CGS_REAL_LABS").unwrap_or_else(|_| "radex,lenstronomy,phoebe,bagpipes,voigtfit,camb-class".into());
    let tmp = scratch("real");
    let envs = cgs_server::envs::EnvsManager::new(Some(root), Vec::new());
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()).with_envs_manager(envs));
    (app, labs.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect())
}

fn write_report(lines: &[String]) {
    if let Ok(path) = std::env::var("CGS_REAL_REPORT") {
        let _ = std::fs::write(path, lines.join("\n") + "\n");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs CGS_REAL_ENVS_DIR with installed managed envs; run on Slurm"]
async fn real_envs_agree() {
    let (_, labs) = real_app();
    let requests = [json!({}), json!({"engine_mode": "preview"}), json!({"prefer_upstream": true}), json!({"engine_mode": "upstream"})];
    let mut findings = Vec::new();
    let mut report = Vec::new();
    for slug in &labs {
        // A fresh server per lab. In one server process voigtfit answered "not installed" after the
        // other labs had run (alone it ran upstream); that is a separate bug, see the PR notes.
        let (app, _) = real_app();
        // Warm the worker so a cold import is not what is measured here; the result is recorded.
        let (st, v) = call(&app, Method::POST, &format!("/api/toolkits/{slug}/run"), Some(json!({"prefer_upstream": true}))).await;
        report.push(format!("{slug}\twarm-up\tstatus={}\tran={}\tengine_used={}", st.as_u16(), ran(&v), v["engine_used"]));
        let mut upstream_runs = 0;
        for mode in MODES {
            set_mode(&app, slug, mode).await;
            for body in &requests {
                let p = predicted(&app, slug, body).await;
                let (st, v) = call(&app, Method::POST, &format!("/api/toolkits/{slug}/run"), Some(body.clone())).await;
                let label = format!("{mode} {body}");
                report.push(format!("{slug}\t{label}\tpredicted={p}\tstatus={}\tran={}\tengine_used={}", st.as_u16(), ran(&v), v["engine_used"]));
                if p == "upstream" && st == StatusCode::OK && ran(&v) == "upstream" {
                    upstream_runs += 1;
                }
                findings.extend(disagreement(slug, &label, &p, st, &v));
            }
        }
        set_mode(&app, slug, "auto").await;
        // Not vacuous: the real package ran in some of the cases, and not in others.
        // A lab whose status names a missing file or model data has nothing upstream to compare; its
        // cases above still check that it is never promised and never answers a required run with 200.
        let needs = call(&app, Method::GET, &format!("/api/toolkit-engines?slug={slug}"), None).await.1["toolkits"][0]["needs"].clone();
        report.push(format!("{slug}\tneeds={needs}\tupstream_runs={upstream_runs}"));
        if upstream_runs == 0 && needs.is_null() {
            findings.push(format!("{slug}: the real upstream package never ran, so nothing was compared"));
        }
    }
    write_report(&report);
    assert!(findings.is_empty(), "{} disagreements:\n{}", findings.len(), findings.join("\n"));
}

/// The numbers of an empty-body Run in the labs whose default answer changed on 2026-12-23 (managed envs of
/// that date). A change here changes what users get by default.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs CGS_REAL_ENVS_DIR with installed managed envs; run on Slurm"]
async fn real_envs_default_run_values_are_pinned() {
    let (app, _) = real_app();
    let mut bad = Vec::new();
    for (slug, pins) in [
        ("colossus", &[("/target_c200c", 4.63267), ("/target_r_sp_kpc_h", 1028.559)][..]),
        ("halotools", &[("/summary/b_gal", 1.32763), ("/power_spectrum/0/p_gg", 5898.25), ("/projected_corr/0/wp_tot", 786.411)]),
        ("pyigm", &[("/summary/l_z_lls", 1.136221), ("/summary/lambda_mfp_cddf_pmpc", 154.8706)]),
        ("emcee-dynesty", &[("/parameters/0/mcmc_median", 54.8107), ("/parameters/0/mcmc_err_plus", 2.50662)]),
        ("pyneb", &[("/te_primary_k", 8444.49), ("/ne_primary_cm3", 2949.585)]),
        ("rbcodes", &[("/measurements/ew_rest_ma", 201.2158), ("/measurements/log_n_aodm", 14.344667)]),
        ("linetools", &[("/analyses/0/ew_rest_ma", 627.1), ("/analyses/0/log_n_a", 14.506)]),
        ("camb-class", &[("/derived/ell_peak1", 220.0), ("/derived/sigma_8_z0", 0.811062), ("/derived/r_d_mpc", 147.1027)]),
        ("galfit", &[("/upstream_result/gini", 0.495504), ("/upstream_result/m20", -1.780804), ("/upstream_result/concentration", 2.732654), ("/upstream_result/rpetro_circ", 16.97602)]),
        ("galpy-gala", &[("/actions/j_r_kpc_kms", 6.98051), ("/actions/staeckel_delta_kpc", 5.72252)]),
        ("galax", &[("/summary/energy_initial_kms2", -108773.95)]),
        ("halox", &[("/summary/n_gt_1e14_h3_mpc3", 3.2972467e-5), ("/summary/growth_rate_f", 0.5273864)]),
        ("rockstar", &[("/host_halo/r_vir_kpc", 309.5019)]),
        ("pynbody-tangos", &[("/alignment/axis_ratio_ca", 0.1125765), ("/r_vmax_kpc", 9.142881)]),
        ("trident-yt", &[("/ion_summaries/0/ew_rest_ma", 2199.03), ("/ion_summaries/0/log_n_cm2", 19.018517)]),
        ("bagpipes", &[("/summary/log10_mstar_msun", 10.81437), ("/summary/hdelta_a_angstrom", -1.242005)]),
        ("voigtfit", &[("/summary/reduced_chi2", 1.033748)]),
    ] {
        let (st, v) = call(&app, Method::POST, &format!("/api/toolkits/{slug}/run"), Some(json!({}))).await;
        if st != StatusCode::OK || ran(&v) != "upstream" {
            bad.push(format!("{slug}: {st} {}", v["engine_provenance"]));
            continue;
        }
        for (ptr, want) in pins {
            let got = v.pointer(ptr).and_then(Value::as_f64).unwrap_or(f64::NAN);
            if ((got - want) / want).abs() > 1e-3 || got.is_nan() {
                bad.push(format!("{slug}{ptr}: {got}, pinned {want}"));
            }
        }
    }
    assert!(bad.is_empty(), "{}", bad.join("\n"));
}

/// Run with `CGS_UPSTREAM_WORKER_TIMEOUT_SECS=1` so the first import of the real package cannot finish.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs CGS_REAL_ENVS_DIR and CGS_UPSTREAM_WORKER_TIMEOUT_SECS=1; run on Slurm"]
async fn real_envs_cold_timeout_is_labelled_and_retryable() {
    assert_eq!(std::env::var("CGS_UPSTREAM_WORKER_TIMEOUT_SECS").as_deref(), Ok("1"));
    let (app, _) = real_app();
    let mut report = Vec::new();
    let mut timed_out = 0;
    for slug in ["radex", "lenstronomy", "phoebe"] {
        let (st, v) = call(&app, Method::POST, &format!("/api/toolkits/{slug}/run"), Some(json!({}))).await;
        assert_eq!(st, StatusCode::OK, "{slug}: {v}");
        let reason = v["fallback_reason"].as_str().unwrap_or("").to_string();
        report.push(format!("{slug}\tran={}\tretryable={}\treason={reason}", ran(&v), v["retryable"]));
        if ran(&v) == "builtin_rust" {
            assert!(reason.starts_with(STILL_STARTING), "{slug}: fell back without saying why: {reason:?} {}", v["engine_provenance"]);
            assert_eq!(v["retryable"], json!(true), "{slug}: not marked retryable");
            timed_out += 1;
        } else {
            assert!(v.get("retryable").is_none(), "{slug}: {v}");
        }
    }
    write_report(&report);
    assert!(timed_out >= 1, "no lab hit the 1 s timeout, nothing was checked");
}
