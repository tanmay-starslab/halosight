//! What a lab window shows after Run is what the package gives when it is called directly.
//!
//! For every lab whose Run uses its package, `scripts/compare_lab_values.py` calls the package itself, in the
//! lab's own env and without any of the upstream workers, and compares. It also lists numbers that equal the
//! built-in preview's and are not declared built-in. Needs the managed envs: without `CGS_REAL_ENVS_DIR` the
//! test says so and passes.
//!
//! `CGS_REAL_ENVS_DIR=... CGS_REAL_REPORT=report.txt cargo test -p cgs-server --test labs_show_package_values`
//! takes about 15 minutes; `CGS_REAL_LABS=halox,rockstar` limits it.

use axum::{body::Body, http::Request, Router};
use cgs_server::{build_router, envs::EnvsManager, toolkit_guard::ENGINE_POLICY, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tower::ServiceExt;

/// Bodies besides the empty one: another redshift, mass definition, star formation history, potential, merger, and a bar with a stream.
const MORE: &[(&str, &str)] = &[
    ("halox", r#"{"preset_id":"cluster_survey_z05","hmf_model":"tinker08"}"#),
    ("bagpipes", r#"{"preset_id":"star_forming_z2"}"#),
    ("rockstar", r#"{"include_major_merger":true,"redshift":1.0}"#),
    ("galpy-gala", r#"{"potential":{"include_bar":true},"stream":{"enabled":true}}"#),
    ("galax", r#"{"potential":{"halo_mvir_1e12":1.3,"halo_rs_kpc":20.0},"stream":{"method":"fardal15"}}"#),
];

/// Upstream by default, but no package value can be produced here: dsps needs SSP templates nobody ships.
const NO_DATA: &[&str] = &["dsps"];

async fn run(app: &Router, slug: &str, body: &Value) -> Value {
    let req = Request::post(format!("/api/toolkits/{slug}/run"))
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap_or_default()
}

fn compare(python: &Path, slug: &str, answer: &Value, preview: &Value) -> Result<Value, String> {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/compare_lab_values.py");
    let mut child = Command::new(python)
        .arg(script)
        .arg(slug)
        .envs([("PYTHONDONTWRITEBYTECODE", "1"), ("PYTHONNOUSERSITE", "1"), ("MPLBACKEND", "Agg")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let input = json!({ "answer": answer, "preview": preview }).to_string();
    child.stdin.take().unwrap().write_all(input.as_bytes()).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    serde_json::from_slice(&out.stdout).map_err(|_| {
        let err = String::from_utf8_lossy(&out.stderr);
        err.lines().rev().take(4).collect::<Vec<_>>().join(" / ")
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn shown_values_match_a_direct_package_call() {
    let Some(root) = std::env::var_os("CGS_REAL_ENVS_DIR").map(PathBuf::from) else {
        eprintln!("skipped: set CGS_REAL_ENVS_DIR to a directory with installed managed envs");
        return;
    };
    let only = std::env::var("CGS_REAL_LABS").unwrap_or_default();
    let tmp = std::env::temp_dir().join(format!("cgs-shown-values-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let envs = EnvsManager::new(Some(root), cgs_server::envs::bundled_groups());
    let state = AppState::new(tmp.join("no-ui"), tmp.clone()).with_envs_manager(envs);
    let app = build_router(state.clone());
    let (mut report, mut bad) = (Vec::new(), Vec::new());
    for (slug, _, _) in ENGINE_POLICY.iter().filter(|p| p.2) {
        if !only.is_empty() && !only.split(',').any(|l| l.trim() == *slug) {
            continue;
        }
        let Some((_, python)) = state.envs.managed_python_for_toolkit(slug) else {
            report.push(format!("{slug}: env not installed, skipped"));
            continue;
        };
        let bodies = MORE.iter().filter(|(s, _)| s == slug).map(|(_, b)| serde_json::from_str(b).unwrap());
        for body in std::iter::once(json!({})).chain(bodies) {
            let answer = run(&app, slug, &body).await;
            let record = &answer["engine_provenance"];
            if record["kind"] != "upstream" {
                let line = format!("{slug} {body}: did not run upstream: {}", record["reason"]);
                if !NO_DATA.contains(slug) {
                    bad.push(line.clone());
                }
                report.push(line);
                continue;
            }
            let mut quiet = body.clone();
            quiet["prefer_upstream"] = json!(false);
            let preview = run(&app, slug, &quiet).await;
            report.push(format!("{slug} {body}: {} {}, {}", record["package"], record["version"], record["note"]));
            let compared = match compare(&python, slug, &answer, &preview) {
                Ok(v) => v,
                Err(e) => {
                    bad.push(format!("{slug}: no direct call: {e}"));
                    continue;
                }
            };
            for row in compared["rows"].as_array().into_iter().flatten() {
                let (shown, direct, tol) = (row[1].as_f64(), row[2].as_f64(), row[3].as_f64().unwrap_or(0.0));
                let off = match (shown, direct) {
                    (Some(s), Some(d)) => (s - d).abs() / d.abs().max(1e-300),
                    _ => f64::NAN,
                };
                let line = format!("  {}: shown {} direct {} ({off:.1e})", row[0], row[1], row[2]);
                if off.is_nan() || off > tol {
                    bad.push(format!("{slug}{line}, allowed {tol}"));
                }
                report.push(line);
            }
            let posing: Vec<&str> = compared["unlabelled"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            if !posing.is_empty() {
                bad.push(format!("{slug} {body}: built-in values not declared: {}", posing.join(", ")));
            }
        }
    }
    let _ = std::fs::remove_dir_all(tmp);
    if let Ok(path) = std::env::var("CGS_REAL_REPORT") {
        let _ = std::fs::write(path, report.join("\n") + "\n");
    }
    println!("{}", report.join("\n"));
    assert!(bad.is_empty(), "{}", bad.join("\n"));
}
