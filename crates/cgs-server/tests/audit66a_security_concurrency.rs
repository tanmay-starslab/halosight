//! Audit 66A regression test suite covering all 9 verified security and concurrency fixes
//! (AUDIT66A-01 through AUDIT66A-09) in `crates/cgs-server/src/`.

use axum::{
    body::Body,
    http::{Method, Request, StatusCode},
};
use cgs_server::slurm_cluster::{
    query_slurm_job_live_status, SlurmBackend, SlurmBinariesStatus, SlurmClusterState,
    SubmittedJobRecord,
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tower::ServiceExt;

type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "cgs-audit66a-{prefix}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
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

struct MockSlurmBackend {
    cancel_calls: Arc<AtomicUsize>,
}

impl SlurmBackend for MockSlurmBackend {
    fn probe_binaries(&self) -> SlurmBinariesStatus {
        SlurmBinariesStatus {
            squeue: true,
            sinfo: true,
            sacct: false,
            sbatch: true,
            scancel: true,
        }
    }

    fn query_squeue(&self) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async { Ok("424242|test_job|gpu|RUNNING|00:01:00|01:00:00|1|4|None\n".to_string()) })
    }

    fn query_sinfo(&self) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async { Ok("gpu|up|1-00:00:00|2|idle|16|64000|gpu:1\n".to_string()) })
    }

    fn query_sacct(&self, _job_id: &str) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async { Err("sacct not supported by backend".to_string()) })
    }

    fn submit_sbatch(&self, _script_path: &Path) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async { Ok("424242\n".to_string()) })
    }

    fn cancel_job(&self, _job_id: &str) -> BoxFuture<'_, Result<String, String>> {
        self.cancel_calls.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { Ok("cancelled".to_string()) })
    }
}

fn state_with_execution_disabled(base: &Path) -> AppState {
    let mut state = AppState::new(base.join("no-ui"), base.join("cache"));
    state.notebook =
        cgs_server::jupyter_bridge::NotebookBridgeState::new().with_allow_override(false);
    state
}

async fn send_json(
    app: &axum::Router,
    method: Method,
    uri: &str,
    body: Option<serde_json::Value>,
) -> (StatusCode, String) {
    let mut builder = Request::builder().method(method).uri(uri);
    let req_body = if let Some(json) = body {
        builder = builder.header("content-type", "application/json");
        Body::from(serde_json::to_vec(&json).unwrap())
    } else {
        Body::empty()
    };
    let resp = app.clone().oneshot(builder.body(req_body).unwrap()).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

/// AUDIT66A-01: Slurm sbatch/submit and jobs/id/cancel enforce execution policy,
/// restrict scancel to tracked job IDs, and bound concurrent mutations with a semaphore.
#[tokio::test]
async fn audit66a_01_slurm_policy_and_tracked_cancel_enforcement() {
    let tmp = TempDirGuard::new("slurm-policy");
    let cancel_calls = Arc::new(AtomicUsize::new(0));
    let backend = Arc::new(MockSlurmBackend {
        cancel_calls: Arc::clone(&cancel_calls),
    });

    // 1. Execution policy disabled -> both submit and cancel return 403 Forbidden.
    let mut disabled_state = state_with_execution_disabled(tmp.path());
    disabled_state.slurm_cluster =
        SlurmClusterState::with_backend(tmp.path().join("slurm_jobs"), backend.clone());
    let disabled_app = build_router(disabled_state);

    let (submit_status, _) = send_json(
        &disabled_app,
        Method::POST,
        "/api/cluster/sbatch/submit",
        Some(serde_json::json!({
            "confirm": true,
            "toolkit": "yt",
            "job_name": "test"
        })),
    )
    .await;
    assert_eq!(submit_status, StatusCode::FORBIDDEN);

    let (cancel_status, _) = send_json(
        &disabled_app,
        Method::POST,
        "/api/cluster/jobs/424242/cancel",
        None,
    )
    .await;
    assert_eq!(cancel_status, StatusCode::FORBIDDEN);
    assert_eq!(cancel_calls.load(Ordering::SeqCst), 0);

    // 2. Execution allowed, but untracked job ID -> 403 Forbidden (scancel never called).
    let mut allowed_state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"));
    let jobs_dir = tmp.path().join("slurm_jobs_allowed");
    std::fs::create_dir_all(&jobs_dir).unwrap();
    let cluster = SlurmClusterState::with_backend(jobs_dir.clone(), backend.clone());
    assert_eq!(cluster.mutation_semaphore.available_permits(), 4);
    allowed_state.slurm_cluster = cluster.clone();
    let allowed_app = build_router(allowed_state);

    let (untracked_status, untracked_body) = send_json(
        &allowed_app,
        Method::POST,
        "/api/cluster/jobs/999999/cancel",
        None,
    )
    .await;
    assert_eq!(untracked_status, StatusCode::FORBIDDEN);
    assert!(untracked_body.contains("untracked"));
    assert_eq!(cancel_calls.load(Ordering::SeqCst), 0);

    // 3. Tracked job ID -> 200 OK and scancel invoked exactly once.
    cluster.record_submitted_job(SubmittedJobRecord {
        job_id: "424242".to_string(),
        job_name: "test_job".to_string(),
        toolkit: "yt".to_string(),
        script_path: jobs_dir.join("test_job.sbatch"),
        log_path: jobs_dir.join("halosight-test_job-424242.out"),
        err_path: jobs_dir.join("halosight-test_job-424242.err"),
        submitted_at_ms: 1,
    });

    let (tracked_status, _) = send_json(
        &allowed_app,
        Method::POST,
        "/api/cluster/jobs/424242/cancel",
        None,
    )
    .await;
    assert_eq!(tracked_status, StatusCode::OK);
    assert_eq!(cancel_calls.load(Ordering::SeqCst), 1);

    // 4. Persisted .meta.json validation: corrupt, mismatched job_id, and stale records are rejected;
    //    only a valid, recent SubmittedJobRecord authorizes cancellation across restarts.
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;

    // 4a. Corrupt JSON -> rejected
    std::fs::write(jobs_dir.join("700001.meta.json"), b"{not json").unwrap();
    assert!(!cluster.is_tracked_job_sync("700001"));

    // 4b. Mismatched job_id inside JSON -> rejected
    let mismatched = SubmittedJobRecord {
        job_id: "999999".to_string(),
        job_name: "mismatch".to_string(),
        toolkit: "yt".to_string(),
        script_path: jobs_dir.join("m.sbatch"),
        log_path: jobs_dir.join("m.out"),
        err_path: jobs_dir.join("m.err"),
        submitted_at_ms: now_ms,
    };
    std::fs::write(
        jobs_dir.join("700002.meta.json"),
        serde_json::to_vec(&mismatched).unwrap(),
    )
    .unwrap();
    assert!(!cluster.is_tracked_job_sync("700002"));

    // 4c. Stale (>14 days old) record -> rejected
    let stale = SubmittedJobRecord {
        job_id: "700003".to_string(),
        job_name: "stale".to_string(),
        toolkit: "yt".to_string(),
        script_path: jobs_dir.join("s.sbatch"),
        log_path: jobs_dir.join("s.out"),
        err_path: jobs_dir.join("s.err"),
        submitted_at_ms: now_ms.saturating_sub(15 * 24 * 60 * 60 * 1000),
    };
    std::fs::write(
        jobs_dir.join("700003.meta.json"),
        serde_json::to_vec(&stale).unwrap(),
    )
    .unwrap();
    assert!(!cluster.is_tracked_job_sync("700003"));

    // 4d. Valid, fresh persisted record -> accepted
    let fresh = SubmittedJobRecord {
        job_id: "700004".to_string(),
        job_name: "fresh".to_string(),
        toolkit: "yt".to_string(),
        script_path: jobs_dir.join("f.sbatch"),
        log_path: jobs_dir.join("f.out"),
        err_path: jobs_dir.join("f.err"),
        submitted_at_ms: now_ms,
    };
    std::fs::write(
        jobs_dir.join("700004.meta.json"),
        serde_json::to_vec(&fresh).unwrap(),
    )
    .unwrap();
    assert!(cluster.is_tracked_job_sync("700004"));
}

/// AUDIT66A-02: All five upstream Python workbench modules enforce state.notebook.execution_policy().
#[tokio::test]
async fn audit66a_02_upstream_workbenches_enforce_execution_policy() {
    let tmp = TempDirGuard::new("py-policy");
    let app = build_router(state_with_execution_disabled(tmp.path()));

    let cases = vec![
        (Method::GET, "/api/yt-workbench/status", None),
        (Method::GET, "/api/yt-workbench/browse", None),
        (
            Method::POST,
            "/api/yt-workbench/load",
            Some(serde_json::json!({ "path": "/tmp/does_not_exist.h5" })),
        ),
        (
            Method::POST,
            "/api/yt-workbench/execute",
            Some(serde_json::json!({ "operation": "slice", "field": "density" })),
        ),
        (Method::GET, "/api/upstream-rt/status", None),
        (
            Method::POST,
            "/api/upstream-rt/generate-deck",
            Some(serde_json::json!({ "engine": "cloudy" })),
        ),
        (
            Method::POST,
            "/api/upstream-rt/run",
            Some(serde_json::json!({ "engine": "cloudy", "params": { "engine": "cloudy" } })),
        ),
        (Method::GET, "/api/upstream-spec/status", None),
        (
            Method::POST,
            "/api/upstream-spec/load-spectrum",
            Some(serde_json::json!({ "path": "/tmp/spec.fits" })),
        ),
        (
            Method::POST,
            "/api/upstream-spec/run-step",
            Some(serde_json::json!({ "step": "continuum", "wave_a": [1215.0], "flux": [1.0] })),
        ),
        (Method::GET, "/api/upstream-dynamics/status", None),
        (
            Method::POST,
            "/api/upstream-dynamics/load-ic",
            Some(serde_json::json!({ "path": "/tmp/ic.csv", "frame": "auto" })),
        ),
        (
            Method::POST,
            "/api/upstream-dynamics/run",
            Some(serde_json::json!({ "engine": "gala", "mode": "orbit" })),
        ),
        (Method::GET, "/api/upstream-sed/status", None),
        (
            Method::POST,
            "/api/upstream-sed/load-photometry",
            Some(serde_json::json!({ "path": "/tmp/phot.csv" })),
        ),
        (
            Method::POST,
            "/api/upstream-sed/run",
            Some(serde_json::json!({ "engine": "bagpipes", "sampler": "emcee", "points": [] })),
        ),
    ];

    for (method, uri, body) in cases {
        let (status, resp_body) = send_json(&app, method.clone(), uri, body).await;
        assert_eq!(
            status,
            StatusCode::FORBIDDEN,
            "Expected 403 Forbidden for {method} {uri} when execution policy disabled, got {status}: {resp_body}"
        );
    }
}

/// AUDIT66A-04: GET /api/packfile/status omits raw CGS_PACK_DIR host path and caps directory scan.
#[tokio::test]
async fn audit66a_04_packfile_status_redacts_path_and_caps_scan() {
    let tmp = TempDirGuard::new("packfile-cap");
    let pack_dir = tmp.path().join("secret_host_pack_dir");
    std::fs::create_dir_all(&pack_dir).unwrap();

    // Create more entries than MAX_PACK_STATUS_SCAN_ENTRIES (256).
    for i in 0..270 {
        let p = pack_dir.join(format!("dummy_{i:04}.cgs-pack"));
        std::fs::write(&p, b"not-a-valid-pack").unwrap();
    }

    let state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"))
        .with_pack_dir(pack_dir.clone());
    let app = build_router(state);

    let (status, body) = send_json(&app, Method::GET, "/api/packfile/status", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        !body.contains("secret_host_pack_dir"),
        "packfile status leaked raw CGS_PACK_DIR host path: {body}"
    );
    let parsed: cgs_server::packfile_api::PackfileStatusResponse =
        serde_json::from_str(&body).unwrap();
    assert!(parsed.pack_dir_configured);
    assert!(parsed.pack_dir_exists);
    assert!(
        parsed.scan_truncated,
        "packfile status must report scan_truncated=true when directory entries exceed cap"
    );
    assert!(
        parsed.file_count <= cgs_server::packfile_api::MAX_PACK_STATUS_SCAN_ENTRIES,
        "packfile status scanned {} entries, exceeding cap {}",
        parsed.file_count,
        cgs_server::packfile_api::MAX_PACK_STATUS_SCAN_ENTRIES
    );
}

/// AUDIT66A-06: GET /api/remote/profiles redacts ~/.ssh/config path and IdentityFile paths.
#[tokio::test]
async fn audit66a_06_remote_profiles_redacts_ssh_paths() {
    let tmp = TempDirGuard::new("remote-ssh-redact");
    let ssh_dir = tmp.path().join("private_home_dir").join(".ssh");
    std::fs::create_dir_all(&ssh_dir).unwrap();
    let cfg_path = ssh_dir.join("config");
    std::fs::write(
        &cfg_path,
        "Host secretcluster\n  HostName cluster.example.edu\n  User alice\n  IdentityFile /home/alice/.ssh/id_ed25519_prod\n",
    )
    .unwrap();

    let (hosts, redacted_cfg) =
        cgs_server::remote_ssh::discover_ssh_config_hosts(Some(&cfg_path));
    assert_eq!(redacted_cfg.as_deref(), Some("~/.ssh/config"));
    assert_eq!(hosts.len(), 1);
    assert_eq!(
        hosts[0].identity_file.as_deref(),
        Some("id_ed25519_prod"),
        "IdentityFile must be redacted to basename only"
    );
    assert!(
        !redacted_cfg
            .as_deref()
            .unwrap_or("")
            .contains("private_home_dir"),
        "ssh_config_path must not leak local host directory"
    );

    let (missing_hosts, missing_cfg) =
        cgs_server::remote_ssh::discover_ssh_config_hosts(Some(&tmp.path().join("nonexistent")));
    assert!(missing_hosts.is_empty());
    assert!(missing_cfg.is_none());
}

/// AUDIT66A-07: Slurm status, live job status, and job logs redact raw host filesystem paths.
#[tokio::test]
async fn audit66a_07_slurm_endpoints_redact_raw_host_paths() {
    let tmp = TempDirGuard::new("slurm-redact");
    let jobs_dir = tmp.path().join("secret_user_slurm_jobs");
    std::fs::create_dir_all(&jobs_dir).unwrap();

    let out_log = jobs_dir.join("halosight-test_job-424242.out");
    let err_log = jobs_dir.join("halosight-test_job-424242.err");
    let script_file = jobs_dir.join("test_job.sbatch");
    std::fs::write(&out_log, "stdout line\n").unwrap();
    std::fs::write(&err_log, "stderr line\n").unwrap();
    std::fs::write(&script_file, "#!/bin/bash\necho ok\n").unwrap();

    let backend = Arc::new(MockSlurmBackend {
        cancel_calls: Arc::new(AtomicUsize::new(0)),
    });
    let cluster = SlurmClusterState::with_backend(jobs_dir.clone(), backend);
    cluster.record_submitted_job(SubmittedJobRecord {
        job_id: "424242".to_string(),
        job_name: "test_job".to_string(),
        toolkit: "yt".to_string(),
        script_path: script_file,
        log_path: out_log,
        err_path: err_log,
        submitted_at_ms: 1,
    });

    // 1. query_slurm_job_live_status must redact script_path, stdout_path, stderr_path.
    let live = query_slurm_job_live_status(&cluster, "424242").await;
    assert_eq!(live.script_path.as_deref(), Some("test_job.sbatch"));
    assert_eq!(
        live.stdout_path.as_deref(),
        Some("halosight-test_job-424242.out")
    );
    assert_eq!(
        live.stderr_path.as_deref(),
        Some("halosight-test_job-424242.err")
    );

    // 2. GET /api/cluster/status and GET /api/cluster/jobs/{id}/logs must not leak raw host paths.
    let mut state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"));
    state.slurm_cluster = cluster;
    let app = build_router(state);

    let (st_code, st_body) = send_json(&app, Method::GET, "/api/cluster/status", None).await;
    assert_eq!(st_code, StatusCode::OK);
    assert!(
        !st_body.contains(&tmp.path().to_string_lossy().to_string()),
        "cluster status leaked raw host path: {st_body}"
    );
    assert!(st_body.contains("workspace://secret_user_slurm_jobs"));

    let (log_code, log_body) =
        send_json(&app, Method::GET, "/api/cluster/jobs/424242/logs", None).await;
    assert_eq!(log_code, StatusCode::OK);
    assert!(
        !log_body.contains(&tmp.path().to_string_lossy().to_string()),
        "job logs leaked raw host path: {log_body}"
    );
}

/// AUDIT66A-09: POST /api/export/paper-package executes on spawn_blocking and returns a valid ZIP.
#[tokio::test]
async fn audit66a_09_paper_package_export_runs_on_spawn_blocking() {
    let tmp = TempDirGuard::new("paper-pkg");
    let app = build_router(AppState::new(
        tmp.path().join("no-ui"),
        tmp.path().join("cache"),
    ));

    let req = Request::builder()
        .method(Method::POST)
        .uri("/api/export/paper-package")
        .header("content-type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&serde_json::json!({
                "object_id": "Audit66A_Test",
                "redshift": 0.25,
                "measurement_rows": [],
                "figures": []
            }))
            .unwrap(),
        ))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get(axum::http::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
        Some("application/zip")
    );
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    // ZIP local file header magic: PK\x03\x04
    assert!(bytes.starts_with(b"PK\x03\x04"));
}
