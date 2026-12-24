//! Wave 159 — End-to-end Axum HTTP integration tests for local-binary execution bridges
//! across `cloudy`, `skirt`, `rascas`, and `thor`.

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use tokio::sync::Mutex;
use tower::ServiceExt;

struct TestTempDir(PathBuf);

impl TestTempDir {
    fn new(prefix: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "cgs-{prefix}-{}-{seq}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&path).expect("create test temp dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn env_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

struct EnvGuard {
    key: &'static str,
    prev: Option<OsString>,
}

impl EnvGuard {
    fn set(key: &'static str, val: impl AsRef<std::ffi::OsStr>) -> Self {
        let prev = std::env::var_os(key);
        std::env::set_var(key, val);
        Self { key, prev }
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        match &self.prev {
            Some(v) => std::env::set_var(self.key, v),
            None => std::env::remove_var(self.key),
        }
    }
}

fn write_mock_binary(dir: &Path, stem: &str, unix_body: &str, windows_body: &str) -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = windows_body;
        let path = dir.join(stem);
        std::fs::write(&path, format!("#!/bin/sh\n{unix_body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }
    #[cfg(windows)]
    {
        let _ = unix_body;
        let path = dir.join(format!("{stem}.cmd"));
        std::fs::write(&path, format!("@echo off\r\n{windows_body}\r\n")).unwrap();
        path
    }
}

async fn post_json(app: &axum::Router, uri: &str, body: serde_json::Value) -> serde_json::Value {
    let req = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK, "POST {uri} failed");
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn http_rt_bridges_execute_mock_binaries_with_honest_provenance() {
    let _lock = env_lock().lock().await;
    let work = TestTempDir::new("w159-http-rt");
    let app = build_router(AppState::new(
        work.path().join("ui"),
        work.path().join("cache"),
    ));

    // 1. SKIRT
    let skirt_bin = write_mock_binary(
        work.path(),
        "skirt",
        "cat > halosight_halosight_inclined_sed.dat <<'EOF'\n0.1 0.01\n10.0 0.2\n870.0 0.088\n1000.0 0.05\nEOF\nexit 0",
        "echo 0.1 0.01> halosight_halosight_inclined_sed.dat\r\necho 10.0 0.2>> halosight_halosight_inclined_sed.dat\r\necho 870.0 0.088>> halosight_halosight_inclined_sed.dat\r\necho 1000.0 0.05>> halosight_halosight_inclined_sed.dat\r\nexit /b 0",
    );
    {
        let _g = EnvGuard::set("SKIRT_EXE", &skirt_bin);
        let j = post_json(
            &app,
            "/api/toolkits/skirt/run",
            serde_json::json!({ "map_size": 16, "prefer_upstream": true }),
        )
        .await;
        assert_eq!(j["engine_status"]["upstream_executed"], true);
        assert!(j["engine_status"]["engine_mode"]
            .as_str()
            .unwrap_or("")
            .starts_with("Real Upstream (skirt"));
        assert!((j["alma_flux_mjy"].as_f64().unwrap() - 88.0).abs() < 1e-3);
    }

    // 2. THOR
    let thor_bin = write_mock_binary(
        work.path(),
        "thor",
        "cat > thor_spectrum.dat <<'EOF'\n# f_esc = 0.64\n-500 0.02\n-150 0.3\n0 0.1\n180 0.9\n500 0.03\nEOF\nexit 0",
        "echo # f_esc = 0.64> thor_spectrum.dat\r\necho -500 0.02>> thor_spectrum.dat\r\necho -150 0.3>> thor_spectrum.dat\r\necho 0 0.1>> thor_spectrum.dat\r\necho 180 0.9>> thor_spectrum.dat\r\necho 500 0.03>> thor_spectrum.dat\r\nexit /b 0",
    );
    {
        let _g = EnvGuard::set("THOR_EXE", &thor_bin);
        let j = post_json(
            &app,
            "/api/toolkits/thor/run",
            serde_json::json!({ "n_photons": 200, "n_voronoi_cells": 64, "prefer_upstream": true }),
        )
        .await;
        assert_eq!(j["upstream_executed"], true);
        assert!(j["engine_mode"]
            .as_str()
            .unwrap_or("")
            .starts_with("Real Upstream (thor"));
        assert!((j["diagnostics"]["f_esc"].as_f64().unwrap() - 0.64).abs() < 1e-6);
    }

    // 3. RASCAS
    let rascas_bin = write_mock_binary(
        work.path(),
        "rascas",
        "cat > rascas_spectrum.dat <<'EOF'\n-500 0.02\n-150 0.3\n0 0.1\n180 0.9\n500 0.03\nEOF\nexit 0",
        "echo -500 0.02> rascas_spectrum.dat\r\necho -150 0.3>> rascas_spectrum.dat\r\necho 0 0.1>> rascas_spectrum.dat\r\necho 180 0.9>> rascas_spectrum.dat\r\necho 500 0.03>> rascas_spectrum.dat\r\nexit /b 0",
    );
    {
        let _g = EnvGuard::set("RASCAS_EXE", &rascas_bin);
        let j = post_json(
            &app,
            "/api/toolkits/rascas/run",
            serde_json::json!({ "n_spatial": 12, "n_vel": 24, "n_photons": 300, "prefer_upstream": true }),
        )
        .await;
        assert_eq!(j["upstream_executed"], true);
        assert_eq!(j["engine_used"], "upstream_rascas");
        assert!(j["engine_mode"]
            .as_str()
            .unwrap_or("")
            .starts_with("Real Upstream (rascas"));
    }

    // 4. CLOUDY (also verifies binary_path is redacted over HTTP)
    let cloudy_bin = write_mock_binary(
        work.path(),
        "cloudy",
        "printf '#d\tTe\tH\tnH\tne\n1e18\t16000\t1e-25\t1e-3\t1.1e-3\n' > halosight_cloudy.ovr\nexit 0",
        "echo #d Te H nH ne> halosight_cloudy.ovr\r\necho 1e18 16000 1e-25 1e-3 1.1e-3>> halosight_cloudy.ovr\r\nexit /b 0",
    );
    {
        let _g = EnvGuard::set("CLOUDY_EXE", &cloudy_bin);
        let j = post_json(
            &app,
            "/api/toolkits/cloudy/run",
            serde_json::json!({ "sed": "fg11", "log_nh": -3.0, "prefer_upstream": true }),
        )
        .await;
        assert_eq!(j["external_bridge"]["upstream_executed"], true);
        assert!(j["external_bridge"]["binary_path"].is_null());
        assert!(j["external_bridge"]["engine_mode"]
            .as_str()
            .unwrap_or("")
            .starts_with("Real Upstream (cloudy"));
    }
}

/// A worker that needs 16 s to start, as Python does on a busy host, is an answer and not a 504.
#[tokio::test]
async fn slow_python_worker_starts_are_waited_for() {
    let _lock = env_lock().lock().await;
    let work = TestTempDir::new("slow-worker");
    let app = build_router(AppState::new(work.path().join("ui"), work.path().join("cache")));
    let scripts = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts");
    let slow = |name: &str| {
        let real = scripts.join(name);
        let path = work.path().join(name);
        let body = format!("import runpy, time\ntime.sleep(16)\nrunpy.run_path({real:?}, run_name='__main__')\n");
        std::fs::write(&path, body).unwrap();
        path
    };
    let _dynamics = EnvGuard::set("CGS_UPSTREAM_DYNAMICS_WORKER", slow("upstream_dynamics_worker.py"));
    let _rt = EnvGuard::set("CGS_UPSTREAM_RT_WORKER_SCRIPT", slow("upstream_rt_worker.py"));
    let _spec = EnvGuard::set("CGS_UPSTREAM_SPEC_WORKER", slow("upstream_spec_worker.py"));
    let status = |uri: &'static str| {
        let app = app.clone();
        async move {
            let started = std::time::Instant::now();
            let resp = app.oneshot(Request::get(uri).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "GET {uri}");
            assert!(started.elapsed().as_secs() >= 16, "GET {uri} did not run the slow worker");
        }
    };
    tokio::join!(
        status("/api/upstream-dynamics/status"),
        status("/api/upstream-rt/status"),
        status("/api/upstream-spec/status"),
    );
}

/// Python that takes 5 s to start is still reported as available.
#[cfg(unix)]
#[tokio::test]
async fn slow_python_is_not_reported_as_missing() {
    let _lock = env_lock().lock().await;
    let work = TestTempDir::new("slow-python");
    let app = build_router(AppState::new(work.path().join("ui"), work.path().join("cache")));
    let python = write_mock_binary(work.path(), "slow_python", "sleep 5\nexec python3 \"$@\"", "");
    let _python = EnvGuard::set("CGS_PYTHON", &python);
    let resp = app
        .oneshot(Request::get("/api/toolkit-engines?slug=radex").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(v["toolkits"][0]["python_available"], true, "{v}");
}

/// Unit tests run without the server's request limit, so its default and override are checked here.
#[tokio::test]
async fn the_server_limits_requests_to_300_s_unless_told_otherwise() {
    let _lock = env_lock().lock().await;
    let work = TestTempDir::new("request-limit");
    let limit = || AppState::new(work.path().join("ui"), work.path().join("cache")).http_request_timeout;
    let key = "CGS_HTTP_REQUEST_TIMEOUT_SECS";
    for (raw, secs) in [("", Some(300)), ("7", Some(7)), ("0", None)] {
        let _env = EnvGuard::set(key, raw);
        assert_eq!(limit(), secs.map(std::time::Duration::from_secs), "{key}={raw:?}");
    }
}
