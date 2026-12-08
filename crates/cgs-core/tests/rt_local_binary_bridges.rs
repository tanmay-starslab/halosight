//! Wave 159 — Cross-platform mock-binary integration tests for the 4 radiative transfer
//! local-binary execution bridges (`cloudy`, `skirt`, `rascas`, `thor`).
//!
//! Each test creates a tiny fake executable script in an isolated temp directory and verifies:
//! 1. Real execution via `*_EXE` and `PATH` discovery, input-deck generation, and structured output parsing.
//! 2. Honest `"Real Upstream (<binary>)"` provenance when the binary succeeds vs `"Analytical Preview"` fallback when absent.
//! 3. Bounded wall-clock timeout enforcement (kills hung processes cleanly) and non-zero exit error handling with sanitized stderr.
//! 4. Path confinement (`read_confined_text_file` rejects traversal, separators, and symlinks escaping the isolated temp workspace).

use cgs_core::cloudy_toolkit::{
    run_cloudy_toolkit_with_mode, run_cloudy_toolkit_with_timeout, CloudyToolkitRequest,
};
use cgs_core::rascas_toolkit::{
    run_rascas_toolkit_with_mode, run_rascas_toolkit_with_timeout, RascasToolkitRequest,
};
use cgs_core::skirt_toolkit::{
    run_skirt_toolkit_with_mode, run_skirt_toolkit_with_timeout, SkirtToolkitRequest,
};
use cgs_core::subprocess_probe::{
    read_confined_text_file, sanitized_stderr_snippet, IsolatedTempDir,
};
use cgs_core::thor_toolkit::{
    run_thor_toolkit_with_mode, run_thor_toolkit_with_timeout, ThorToolkitRequest,
};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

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

    fn remove(key: &'static str) -> Self {
        let prev = std::env::var_os(key);
        std::env::remove_var(key);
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
        let script = format!("#!/bin/sh\n{unix_body}\n");
        std::fs::write(&path, script).expect("write unix mock binary");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
            .expect("chmod +x unix mock binary");
        path
    }
    #[cfg(windows)]
    {
        let _ = unix_body;
        let path = dir.join(format!("{stem}.cmd"));
        let script = format!("@echo off\r\n{windows_body}\r\n");
        std::fs::write(&path, script).expect("write windows mock binary");
        path
    }
}

// ============================================================================
// 1. CLOUDY mock-binary integration tests
// ============================================================================

#[test]
fn cloudy_mock_binary_executes_parses_handles_errors_timeout_and_fallback() {
    let _lock = env_lock().lock().unwrap_or_else(|e| e.into_inner());
    let bin_dir = IsolatedTempDir::new("w159-cloudy-mocks").unwrap();

    // 1a. Missing binary -> clean Analytical Preview fallback
    {
        let _g_exe = EnvGuard::remove("CLOUDY_EXE");
        let _g_path = EnvGuard::set("PATH", bin_dir.path());
        let req = CloudyToolkitRequest {
            prefer_upstream: true,
            ..Default::default()
        };
        let resp = run_cloudy_toolkit_with_mode(&req, true);
        assert!(!resp.external_bridge.upstream_executed);
        assert_eq!(resp.external_bridge.engine_mode, "Analytical Preview");
        assert!(resp
            .external_bridge
            .upstream_note
            .as_deref()
            .unwrap_or("")
            .contains("Analytical Preview"));
    }

    // 1b. Real mock execution: verifies halosight_cloudy.in exists, writes .ovr + .cool
    let ok_bin = write_mock_binary(
        bin_dir.path(),
        "cloudy",
        r#"if [ ! -f halosight_cloudy.in ]; then echo "missing deck" >&2; exit 2; fi
printf '#depth\tTe\tHtot\thden\teden\n1.0e18\t18000.0\t1.0e-25\t1.0e-3\t1.15e-3\n2.0e18\t22000.0\t1.0e-25\t1.0e-3\t1.25e-3\n' > halosight_cloudy.ovr
printf '#depth\tTemp\tHtot\tCtot\n1.0e18\t20000.0\t1.0e-29\t7.0e-29\n' > halosight_cloudy.cool
exit 0"#,
        "if not exist halosight_cloudy.in exit /b 2\r\n\
         echo #depth Te Htot hden eden> halosight_cloudy.ovr\r\n\
         echo 1.0e18 18000.0 1.0e-25 1.0e-3 1.15e-3>> halosight_cloudy.ovr\r\n\
         echo 2.0e18 22000.0 1.0e-25 1.0e-3 1.25e-3>> halosight_cloudy.ovr\r\n\
         echo #depth Temp Htot Ctot> halosight_cloudy.cool\r\n\
         echo 1.0e18 20000.0 1.0e-29 7.0e-29>> halosight_cloudy.cool\r\n\
         exit /b 0",
    );
    {
        let _g_exe = EnvGuard::set("CLOUDY_EXE", &ok_bin);
        let req = CloudyToolkitRequest {
            log_nh: -3.0,
            prefer_upstream: true,
            ..Default::default()
        };
        let resp = run_cloudy_toolkit_with_mode(&req, true);
        assert!(resp.external_bridge.upstream_executed);
        assert!(
            resp.external_bridge.engine_mode.starts_with("Real Upstream (cloudy"),
            "unexpected engine_mode: {}",
            resp.external_bridge.engine_mode
        );
        let log_t_eq = resp.log_t_eq.expect("log_t_eq from mock .ovr");
        assert!((log_t_eq - 20_000.0_f64.log10()).abs() < 1e-3);
        assert!((resp.electron_fraction_eval - 1.20).abs() < 1e-3);
        assert!((resp.lambda_net_eval - 6.0e-23).abs() < 1e-24);
    }

    // 1c. Non-zero exit -> Analytical Preview fallback with sanitized stderr (no host path leak)
    let fail_bin = write_mock_binary(
        bin_dir.path(),
        "cloudy_fail",
        r#"echo "fatal: /secret/host/path/atomic.dat unreadable" >&2
exit 3"#,
        "echo fatal: C:\\secret\\host\\path\\atomic.dat unreadable 1>&2\r\nexit /b 3",
    );
    {
        let _g_exe = EnvGuard::set("CLOUDY_EXE", &fail_bin);
        let req = CloudyToolkitRequest {
            prefer_upstream: true,
            ..Default::default()
        };
        let resp = run_cloudy_toolkit_with_mode(&req, true);
        assert!(!resp.external_bridge.upstream_executed);
        assert!(resp.external_bridge.engine_mode.starts_with("Analytical Preview"));
        let note = resp.external_bridge.upstream_note.as_deref().unwrap_or("");
        assert!(note.contains("status 3"), "expected exit status in note: {note}");
        assert!(
            !note.contains("/secret/host/path") && !note.contains("C:\\secret\\host\\path"),
            "stderr note must redact host paths: {note}"
        );
    }

    // 1d. Timeout enforcement -> kills hung binary promptly and falls back
    let hang_bin = write_mock_binary(
        bin_dir.path(),
        "cloudy_hang",
        "sleep 10",
        "ping -n 10 127.0.0.1 >nul",
    );
    {
        let _g_exe = EnvGuard::set("CLOUDY_EXE", &hang_bin);
        let req = CloudyToolkitRequest {
            prefer_upstream: true,
            ..Default::default()
        };
        let start = Instant::now();
        let resp = run_cloudy_toolkit_with_timeout(&req, true, Duration::from_millis(250));
        assert!(
            start.elapsed() < Duration::from_secs(4),
            "hung CLOUDY binary was not reaped promptly"
        );
        assert!(!resp.external_bridge.upstream_executed);
        assert!(resp
            .external_bridge
            .upstream_note
            .as_deref()
            .unwrap_or("")
            .contains("timed out"));
    }

    // 1e. Symlink escape confinement (Unix): rogue binary symlinks .ovr to outside file -> rejected
    #[cfg(unix)]
    {
        let outside = IsolatedTempDir::new("w159-cloudy-outside").unwrap();
        let outside_ovr = outside.path().join("outside.ovr");
        std::fs::write(
            &outside_ovr,
            "#depth\tTe\tHtot\thden\teden\n1.0e18\t99999.0\t1.0e-25\t1.0e-3\t1.0e-3\n",
        )
        .unwrap();
        let rogue_bin = write_mock_binary(
            bin_dir.path(),
            "cloudy_symlink",
            &format!("ln -s '{}' halosight_cloudy.ovr\nexit 0", outside_ovr.display()),
            "",
        );
        let _g_exe = EnvGuard::set("CLOUDY_EXE", &rogue_bin);
        let req = CloudyToolkitRequest {
            prefer_upstream: true,
            ..Default::default()
        };
        let resp = run_cloudy_toolkit_with_mode(&req, true);
        assert!(
            !resp.external_bridge.upstream_executed,
            "symlinked .ovr escaping temp dir must be rejected"
        );
    }
}

// ============================================================================
// 2. SKIRT mock-binary integration tests
// ============================================================================

#[test]
fn skirt_mock_binary_executes_parses_handles_errors_timeout_and_fallback() {
    let _lock = env_lock().lock().unwrap_or_else(|e| e.into_inner());
    let bin_dir = IsolatedTempDir::new("w159-skirt-mocks").unwrap();

    // 2a. Missing binary -> Analytical Preview fallback
    {
        let _g_exe = EnvGuard::remove("SKIRT_EXE");
        let _g_path = EnvGuard::set("PATH", bin_dir.path());
        let req = SkirtToolkitRequest {
            map_size: 16,
            prefer_upstream: true,
            ..Default::default()
        };
        let resp = run_skirt_toolkit_with_mode(&req, true);
        assert!(!resp.engine_status.upstream_executed);
        assert_eq!(resp.engine_status.engine_mode, "Analytical Preview");
        assert_eq!(resp.engine_status.active_engine, "native_rust");
    }

    // 2b. Real mock SKIRT 9 execution: verifies halosight.ski exists, emits canonical SED table
    let ok_bin = write_mock_binary(
        bin_dir.path(),
        "skirt",
        r#"if [ ! -f halosight.ski ]; then echo "missing ski" >&2; exit 2; fi
cat > halosight_halosight_inclined_sed.dat <<'EOF'
# SKIRT 9 mock SED output (wavelength_um, total_Jy)
0.10 0.005
0.55 0.042
10.0 0.120
100.0 1.850
870.0 0.095
1000.0 0.060
EOF
exit 0"#,
        "if not exist halosight.ski exit /b 2\r\n\
         echo # SKIRT 9 mock SED> halosight_halosight_inclined_sed.dat\r\n\
         echo 0.10 0.005>> halosight_halosight_inclined_sed.dat\r\n\
         echo 0.55 0.042>> halosight_halosight_inclined_sed.dat\r\n\
         echo 10.0 0.120>> halosight_halosight_inclined_sed.dat\r\n\
         echo 100.0 1.850>> halosight_halosight_inclined_sed.dat\r\n\
         echo 870.0 0.095>> halosight_halosight_inclined_sed.dat\r\n\
         echo 1000.0 0.060>> halosight_halosight_inclined_sed.dat\r\n\
         exit /b 0",
    );
    {
        let _g_exe = EnvGuard::set("SKIRT_EXE", &ok_bin);
        let req = SkirtToolkitRequest {
            map_size: 16,
            alma_band_um: 870.0,
            prefer_upstream: true,
            ..Default::default()
        };
        let resp = run_skirt_toolkit_with_mode(&req, true);
        assert!(resp.engine_status.upstream_executed);
        assert!(
            resp.engine_status.engine_mode.starts_with("Real Upstream (skirt"),
            "unexpected SKIRT engine_mode: {}",
            resp.engine_status.engine_mode
        );
        assert_eq!(resp.engine_status.dual_engine_mode, "real_upstream");
        assert!(
            (resp.alma_flux_mjy - 95.0).abs() < 1e-3,
            "expected ALMA 870um flux = 95.0 mJy from mock SKIRT output, got {}",
            resp.alma_flux_mjy
        );
        // Verify ALMA map peak tracks the renormalized imported flux
        let preview_req = SkirtToolkitRequest {
            prefer_upstream: false,
            ..req.clone()
        };
        let preview = run_skirt_toolkit_with_mode(&preview_req, false);
        let expected_scale = resp.alma_flux_mjy / preview.alma_flux_mjy;
        assert!(
            (resp.alma_map_peak_mjy_sr - preview.alma_map_peak_mjy_sr * expected_scale).abs()
                < 1e-6 * resp.alma_map_peak_mjy_sr.max(1.0),
            "ALMA map peak must remain flux-consistent with imported SKIRT flux"
        );
    }

    // 2c. Non-zero exit -> fallback
    let fail_bin = write_mock_binary(
        bin_dir.path(),
        "skirt_fail",
        "echo 'SKIRT XML parse error' >&2\nexit 4",
        "echo SKIRT XML parse error 1>&2\r\nexit /b 4",
    );
    {
        let _g_exe = EnvGuard::set("SKIRT_EXE", &fail_bin);
        let req = SkirtToolkitRequest {
            map_size: 16,
            prefer_upstream: true,
            ..Default::default()
        };
        let resp = run_skirt_toolkit_with_mode(&req, true);
        assert!(!resp.engine_status.upstream_executed);
        assert_eq!(resp.engine_status.engine_mode, "Analytical Preview");
        assert!(resp
            .engine_status
            .upstream_note
            .as_deref()
            .unwrap_or("")
            .contains("status 4"));
    }

    // 2d. Timeout -> kills hung SKIRT binary promptly and falls back
    let hang_bin = write_mock_binary(
        bin_dir.path(),
        "skirt_hang",
        "sleep 10",
        "ping -n 10 127.0.0.1 >nul",
    );
    {
        let _g_exe = EnvGuard::set("SKIRT_EXE", &hang_bin);
        let req = SkirtToolkitRequest {
            map_size: 16,
            prefer_upstream: true,
            ..Default::default()
        };
        let start = Instant::now();
        let resp = run_skirt_toolkit_with_timeout(&req, true, Duration::from_millis(250));
        assert!(start.elapsed() < Duration::from_secs(4));
        assert!(!resp.engine_status.upstream_executed);
        assert!(resp
            .engine_status
            .upstream_note
            .as_deref()
            .unwrap_or("")
            .contains("timed out"));
    }
}

// ============================================================================
// 3. RASCAS mock-binary integration tests
// ============================================================================

#[test]
fn rascas_mock_binary_executes_parses_handles_errors_timeout_and_fallback() {
    let _lock = env_lock().lock().unwrap_or_else(|e| e.into_inner());
    let bin_dir = IsolatedTempDir::new("w159-rascas-mocks").unwrap();
    let base_req = RascasToolkitRequest {
        n_spatial: 12,
        n_vel: 24,
        n_photons: 300,
        prefer_upstream: true,
        ..Default::default()
    };

    // 3a. Missing binary -> Analytical Preview fallback
    {
        let _g_r = EnvGuard::remove("RASCAS_EXE");
        let _g_c = EnvGuard::remove("COLT_EXE");
        let _g_path = EnvGuard::set("PATH", bin_dir.path());
        let res = run_rascas_toolkit_with_mode(&base_req, true).unwrap();
        assert!(!res.upstream_executed);
        assert_eq!(res.engine_mode, "Analytical Preview");
        assert_eq!(res.engine_used, "rust_native_rascas_colt_mcrt");
    }

    // 3b. Real mock RASCAS execution: verifies params_RASCAS.cfg, writes rascas_spectrum.dat
    let ok_bin = write_mock_binary(
        bin_dir.path(),
        "rascas",
        r#"if [ ! -f "$1" ]; then echo "missing cfg" >&2; exit 2; fi
cat > rascas_spectrum.dat <<'EOF'
! mock RASCAS emergent spectrum
-600.0 0.02
-250.0 0.30
0.0 0.10
250.0 1.00
600.0 0.05
EOF
exit 0"#,
        "if not exist \"%~1\" exit /b 2\r\n\
         echo ! mock RASCAS emergent spectrum> rascas_spectrum.dat\r\n\
         echo -600.0 0.02>> rascas_spectrum.dat\r\n\
         echo -250.0 0.30>> rascas_spectrum.dat\r\n\
         echo 0.0 0.10>> rascas_spectrum.dat\r\n\
         echo 250.0 1.00>> rascas_spectrum.dat\r\n\
         echo 600.0 0.05>> rascas_spectrum.dat\r\n\
         exit /b 0",
    );
    {
        let _g_r = EnvGuard::set("RASCAS_EXE", &ok_bin);
        let res = run_rascas_toolkit_with_mode(&base_req, true).unwrap();
        assert!(res.upstream_executed);
        assert_eq!(res.engine_used, "upstream_rascas");
        assert!(
            res.engine_mode.starts_with("Real Upstream (rascas"),
            "unexpected RASCAS engine_mode: {}",
            res.engine_mode
        );
    }

    // 3c. Non-zero exit -> Analytical Preview fallback with exit code
    let fail_bin = write_mock_binary(
        bin_dir.path(),
        "rascas_fail",
        "echo 'RASCAS domain dump missing' >&2\nexit 5",
        "echo RASCAS domain dump missing 1>&2\r\nexit /b 5",
    );
    {
        let _g_r = EnvGuard::set("RASCAS_EXE", &fail_bin);
        let res = run_rascas_toolkit_with_mode(&base_req, true).unwrap();
        assert!(!res.upstream_executed);
        assert_eq!(res.engine_mode, "Analytical Preview");
        assert!(res
            .upstream_note
            .as_deref()
            .unwrap_or("")
            .contains("status 5"));
    }

    // 3d. Timeout -> kills hung RASCAS binary promptly
    let hang_bin = write_mock_binary(
        bin_dir.path(),
        "rascas_hang",
        "sleep 10",
        "ping -n 10 127.0.0.1 >nul",
    );
    {
        let _g_r = EnvGuard::set("RASCAS_EXE", &hang_bin);
        let start = Instant::now();
        let res =
            run_rascas_toolkit_with_timeout(&base_req, true, Duration::from_millis(250)).unwrap();
        assert!(start.elapsed() < Duration::from_secs(4));
        assert!(!res.upstream_executed);
        assert!(res
            .upstream_note
            .as_deref()
            .unwrap_or("")
            .contains("timed out"));
    }
}

// ============================================================================
// 4. THOR mock-binary integration tests
// ============================================================================

#[test]
fn thor_mock_binary_executes_parses_handles_errors_timeout_and_fallback() {
    let _lock = env_lock().lock().unwrap_or_else(|e| e.into_inner());
    let bin_dir = IsolatedTempDir::new("w159-thor-mocks").unwrap();
    let base_req = ThorToolkitRequest {
        n_voronoi_cells: 64,
        n_photons: 200,
        prefer_upstream: true,
        ..Default::default()
    };

    // 4a. Missing binary -> Analytical Preview fallback
    {
        let _g_exe = EnvGuard::remove("THOR_EXE");
        let _g_path = EnvGuard::set("PATH", bin_dir.path());
        let res = run_thor_toolkit_with_mode(&base_req, true).unwrap();
        assert!(!res.upstream_executed);
        assert_eq!(res.engine_mode, "Analytical Preview");
        assert_eq!(res.engine_used, "halosight-rust-thor-mcrt");
    }

    // 4b. Real mock THOR execution: verifies thor_params.ini, writes thor_spectrum.dat + f_esc
    let ok_bin = write_mock_binary(
        bin_dir.path(),
        "thor",
        r#"if [ ! -f "$1" ]; then echo "missing ini" >&2; exit 2; fi
cat > thor_spectrum.dat <<'EOF'
# f_esc = 0.72
-600.0 0.01
-200.0 0.28
0.0 0.08
220.0 0.96
600.0 0.04
EOF
exit 0"#,
        "if not exist \"%~1\" exit /b 2\r\n\
         echo # f_esc = 0.72> thor_spectrum.dat\r\n\
         echo -600.0 0.01>> thor_spectrum.dat\r\n\
         echo -200.0 0.28>> thor_spectrum.dat\r\n\
         echo 0.0 0.08>> thor_spectrum.dat\r\n\
         echo 220.0 0.96>> thor_spectrum.dat\r\n\
         echo 600.0 0.04>> thor_spectrum.dat\r\n\
         exit /b 0",
    );
    {
        let _g_exe = EnvGuard::set("THOR_EXE", &ok_bin);
        let res = run_thor_toolkit_with_mode(&base_req, true).unwrap();
        assert!(res.upstream_executed);
        assert!(
            res.engine_mode.starts_with("Real Upstream (thor"),
            "unexpected THOR engine_mode: {}",
            res.engine_mode
        );
        assert!((res.diagnostics.f_esc - 0.72).abs() < 1e-6);
        assert!(
            res.diagnostics.red_peak_v_kms > 100.0 && res.diagnostics.blue_peak_v_kms < -100.0,
            "recomputed THOR peaks should reflect imported double-peaked spectrum: blue={} red={}",
            res.diagnostics.blue_peak_v_kms,
            res.diagnostics.red_peak_v_kms
        );
        assert!(
            res.diagnostics.asymmetry_index > 0.2,
            "red-dominated imported spectrum should yield positive asymmetry_index, got {}",
            res.diagnostics.asymmetry_index
        );
    }

    // 4c. Non-zero exit -> fallback
    let fail_bin = write_mock_binary(
        bin_dir.path(),
        "thor_fail",
        "echo 'CUDA device unavailable' >&2\nexit 6",
        "echo CUDA device unavailable 1>&2\r\nexit /b 6",
    );
    {
        let _g_exe = EnvGuard::set("THOR_EXE", &fail_bin);
        let res = run_thor_toolkit_with_mode(&base_req, true).unwrap();
        assert!(!res.upstream_executed);
        assert_eq!(res.engine_mode, "Analytical Preview");
        assert!(res
            .upstream_note
            .as_deref()
            .unwrap_or("")
            .contains("status 6"));
    }

    // 4d. Timeout -> kills hung THOR binary promptly
    let hang_bin = write_mock_binary(
        bin_dir.path(),
        "thor_hang",
        "sleep 10",
        "ping -n 10 127.0.0.1 >nul",
    );
    {
        let _g_exe = EnvGuard::set("THOR_EXE", &hang_bin);
        let start = Instant::now();
        let res =
            run_thor_toolkit_with_timeout(&base_req, true, Duration::from_millis(250)).unwrap();
        assert!(start.elapsed() < Duration::from_secs(4));
        assert!(!res.upstream_executed);
        assert!(res
            .upstream_note
            .as_deref()
            .unwrap_or("")
            .contains("timed out"));
    }
}

// ============================================================================
// 5. Cross-platform path confinement & stderr sanitization unit tests
// ============================================================================

#[test]
fn confined_reader_rejects_traversal_separators_symlinks_and_caps_size() {
    let dir = IsolatedTempDir::new("w159-confinement").unwrap();
    let ok_file = dir.path().join("output.dat");
    std::fs::write(&ok_file, "ABCDEFGH").unwrap();

    // Valid confined file succeeds and respects byte cap
    assert_eq!(
        read_confined_text_file(dir.path(), "output.dat", 4).as_deref(),
        Some("ABCD")
    );
    // Traversal and path separators are strictly rejected
    assert!(read_confined_text_file(dir.path(), "../output.dat", 64).is_none());
    assert!(read_confined_text_file(dir.path(), "sub/output.dat", 64).is_none());
    assert!(read_confined_text_file(dir.path(), "sub\\output.dat", 64).is_none());
    assert!(read_confined_text_file(dir.path(), "", 64).is_none());

    // Symlink escaping the isolated temp directory is rejected (Unix)
    #[cfg(unix)]
    {
        let outside = IsolatedTempDir::new("w159-confinement-outside").unwrap();
        let secret = outside.path().join("secret.dat");
        std::fs::write(&secret, "TOP_SECRET").unwrap();
        let link = dir.path().join("escape.dat");
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        assert!(
            read_confined_text_file(dir.path(), "escape.dat", 64).is_none(),
            "symlink escaping isolated workspace must be rejected"
        );
    }

    // Stderr sanitizer redacts Unix & Windows absolute paths (including quoted and key=path forms) and control chars
    let snippet = sanitized_stderr_snippet(
        b"err: '/home/alice/private/model.in' file=/var/tmp/secret/run.cfg path=\"C:\\Users\\alice\\data.dat\" failed\x07\n",
        180,
    )
    .unwrap();
    assert!(!snippet.contains("/home/alice"), "leaked quoted unix path: {snippet}");
    assert!(!snippet.contains("/var/tmp/secret"), "leaked key=unix path: {snippet}");
    assert!(!snippet.contains("C:\\Users\\alice"), "leaked quoted win path: {snippet}");
    assert!(snippet.contains("model.in"));
    assert!(snippet.contains("file=run.cfg"));
    assert!(snippet.contains("path=data.dat"));
    assert!(!snippet.contains('\x07'));
}
