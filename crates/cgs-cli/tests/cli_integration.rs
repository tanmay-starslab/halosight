use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

fn cgs_bin() -> &'static str {
    env!("CARGO_BIN_EXE_cgs")
}

#[test]
fn test_cli_bench_tabular_and_json() {
    let tabular = Command::new(cgs_bin())
        .args(["bench", "--cells", "256", "--resolution", "16"])
        .output()
        .expect("run cgs bench tabular");
    assert!(
        tabular.status.success(),
        "cgs bench failed: {}",
        String::from_utf8_lossy(&tabular.stderr)
    );
    let stdout = String::from_utf8_lossy(&tabular.stdout);
    assert!(stdout.contains("HaloSight"), "stdout: {stdout}");
    assert!(stdout.contains("Derived Cache:"), "stdout: {stdout}");

    let json_out = Command::new(cgs_bin())
        .args(["bench", "--cells", "256", "--resolution", "16", "--json"])
        .output()
        .expect("run cgs bench --json");
    assert!(
        json_out.status.success(),
        "cgs bench --json failed: {}",
        String::from_utf8_lossy(&json_out.stderr)
    );
    let parsed: serde_json::Value =
        serde_json::from_slice(&json_out.stdout).expect("valid JSON benchmark report");
    assert_eq!(parsed["cells"], 256);
    assert_eq!(parsed["voxelization"]["resolution"], 16);
    assert_eq!(parsed["voigt"]["ions"], 16);
}

#[test]
fn test_cli_raycast_negative_origin_and_direction_modes() {
    // Regression test: negative leading coordinates must not be rejected by clap.
    let tabular = Command::new(cgs_bin())
        .args([
            "raycast",
            "--snapshot",
            "demo-cgm",
            "--demo-cells",
            "512",
            "--origin",
            "-25,0,-200",
            "--direction",
            "-1,0,0",
            "--length",
            "200",
        ])
        .output()
        .expect("run cgs raycast tabular with negative coords");
    assert!(
        tabular.status.success(),
        "cgs raycast negative coords failed: {}",
        String::from_utf8_lossy(&tabular.stderr)
    );
    let tab_stdout = String::from_utf8_lossy(&tabular.stdout);
    assert!(tab_stdout.contains("OVI"), "stdout: {tab_stdout}");

    let json_fit = Command::new(cgs_bin())
        .args([
            "raycast",
            "--snapshot",
            "demo-cgm",
            "--demo-cells",
            "512",
            "--origin",
            "-15,5,-150",
            "--direction",
            "0,0,1",
            "--length",
            "300",
            "--fit",
            "--json",
        ])
        .output()
        .expect("run cgs raycast --fit --json");
    assert!(
        json_fit.status.success(),
        "cgs raycast --fit --json failed: {}",
        String::from_utf8_lossy(&json_fit.stderr)
    );
    let parsed: serde_json::Value =
        serde_json::from_slice(&json_fit.stdout).expect("valid raycast JSON");
    assert!(
        parsed["spectra"].is_array() || parsed["ions"].is_array(),
        "unexpected raycast JSON schema: {parsed}"
    );
}

#[test]
fn test_cli_raycast_and_demo_cells_validation_errors() {
    // --demo-cells 0 rejected in raycast, radial-stats, and serve
    for args in [
        vec!["raycast", "--demo-cells", "0"],
        vec!["raycast", "--demo-cells", "50000001"],
        vec!["radial-stats", "--demo-cells", "0"],
        vec!["serve", "--demo-cells", "0"],
        vec!["raycast", "--demo-cells", "256", "--direction", "0,0,0"],
    ] {
        let out = Command::new(cgs_bin())
            .args(&args)
            .output()
            .expect("run invalid cli invocation");
        assert!(
            !out.status.success(),
            "expected failure for args {:?}, but succeeded with stdout: {}",
            args,
            String::from_utf8_lossy(&out.stdout)
        );
    }
}

#[test]
fn test_cli_radial_stats_formats_and_invalid_ion() {
    for (flag, needle) in [
        (None, "OVI"),
        (Some("--csv"), "b_min_kpc"),
        (Some("--latex"), "\\begin{deluxetable}"),
    ] {
        let mut cmd = Command::new(cgs_bin());
        cmd.args([
            "radial-stats",
            "--snapshot",
            "demo-cgm",
            "--demo-cells",
            "512",
            "--ion",
            "OVI",
            "--bins",
            "0,75,150",
            "--rays-per-bin",
            "4",
        ]);
        if let Some(f) = flag {
            cmd.arg(f);
        }
        let out = cmd.output().expect("run cgs radial-stats");
        assert!(
            out.status.success(),
            "cgs radial-stats {:?} failed: {}",
            flag,
            String::from_utf8_lossy(&out.stderr)
        );
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            stdout.contains(needle),
            "expected '{needle}' in radial-stats {:?} output, got:\n{stdout}",
            flag
        );
    }

    let bad_ion = Command::new(cgs_bin())
        .args([
            "radial-stats",
            "--snapshot",
            "demo-cgm",
            "--demo-cells",
            "256",
            "--ion",
            "NotAnIon99",
            "--rays-per-bin",
            "2",
        ])
        .output()
        .expect("run cgs radial-stats invalid ion");
    assert!(!bad_ion.status.success(), "invalid ion must exit non-zero");
}

#[test]
fn test_cli_serve_starts_with_portals_dir_and_responds_health() {
    // Pick an available loopback port
    let probe = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral probe port");
    let port = probe.local_addr().expect("probe local addr").port();
    drop(probe);

    let tmp_cache = std::env::temp_dir().join(format!(
        "cgs-cli-serve-test-cache-{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&tmp_cache);

    let mut child = Command::new(cgs_bin())
        .args([
            "serve",
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--snapshot",
            "demo-cgm",
            "--demo-cells",
            "256",
            "--cache-dir",
            tmp_cache.to_str().unwrap(),
            "--portals-dir",
            "portals",
        ])
        .env("RUST_LOG", "debug")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn cgs serve");

    let deadline = Instant::now() + Duration::from_secs(10);
    let mut healthy = false;
    while Instant::now() < deadline {
        if let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)) {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let _ = write!(
                stream,
                "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
            );
            let mut resp = String::new();
            if stream.read_to_string(&mut resp).is_ok() && resp.starts_with("HTTP/1.1 200") {
                healthy = true;
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&tmp_cache);

    assert!(healthy, "cgs serve did not respond 200 on /api/health");
}

#[test]
fn test_cli_completions_bash_zsh_fish_include_all_core_and_toolkit_subcommands() {
    let expected_core = [
        "serve",
        "build-index",
        "bench",
        "raycast",
        "radial-stats",
        "toolkit",
        "maps",
        "camels",
        "voxelize",
        "survey",
        "inspect",
        "completions",
        "backends",
        "cluster",
        "orchestrator",
        "envs",
        "labs",
    ];
    let expected_toolkits = [
        "agama",
        "dsps",
        "galapy",
        "galax",
        "grizli",
        "halox",
        "linetools",
        "msaexp",
        "pianistpy",
        "powderday",
        "pyigm",
        "rascas",
        "rbcodes",
        "smart",
        "thor",
        "voigtfit",
    ];

    for (shell, marker) in [
        ("bash", "complete -F _cgs_completions"),
        ("zsh", "#compdef cgs"),
        ("fish", "complete -c cgs"),
    ] {
        let out = Command::new(cgs_bin())
            .args(["completions", shell])
            .output()
            .unwrap_or_else(|e| panic!("failed to run cgs completions {shell}: {e}"));
        assert!(
            out.status.success(),
            "cgs completions {shell} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            stdout.contains(marker),
            "cgs completions {shell} missing marker '{marker}'"
        );
        for cmd_name in expected_core.iter().chain(expected_toolkits.iter()) {
            assert!(
                stdout.contains(cmd_name),
                "cgs completions {shell} missing subcommand '{cmd_name}'"
            );
        }
        assert!(
            stdout.contains("clear-cache"),
            "cgs completions {shell} missing nested subcommand 'clear-cache' under 'envs'"
        );

        // Validate generated bash script syntax directly with `bash -n` on Unix hosts
        // (on Windows, `bash` on PATH often resolves to the unconfigured WSL stub).
        if shell == "bash" && cfg!(unix) {
            match Command::new("bash")
                .arg("-n")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
            {
                Ok(mut child) => {
                    child
                        .stdin
                        .as_mut()
                        .expect("bash stdin")
                        .write_all(&out.stdout)
                        .expect("write bash completion script to stdin");
                    let check = child.wait_with_output().expect("wait for bash -n");
                    assert!(
                        check.status.success(),
                        "generated bash completion script has syntax errors: {}",
                        String::from_utf8_lossy(&check.stderr)
                    );
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => panic!("failed to spawn bash -n: {e}"),
            }
        }
    }

    let invalid = Command::new(cgs_bin())
        .args(["completions", "invalid-shell"])
        .output()
        .expect("run cgs completions invalid-shell");
    assert!(
        !invalid.status.success(),
        "invalid shell must exit non-zero"
    );
}

#[test]
fn cgs_smart_flags_status_python_and_error_exit() {
    // 1. --status --json
    let st_out = Command::new(cgs_bin())
        .args(["smart", "--status", "--json"])
        .output()
        .expect("run cgs smart --status --json");
    assert!(
        st_out.status.success(),
        "cgs smart --status --json failed: {}",
        String::from_utf8_lossy(&st_out.stderr)
    );
    let st_val: serde_json::Value =
        serde_json::from_slice(&st_out.stdout).expect("valid status JSON");
    assert_eq!(st_val["toolkit_id"], "smart");
    assert_eq!(st_val["native_available"], true);

    // 2. --python with explicit preset/z/walkers/steps/seed
    let py_out = Command::new(cgs_bin())
        .args([
            "smart",
            "--preset",
            "local_ulirg_arp220",
            "--z",
            "0.018",
            "--walkers",
            "8",
            "--steps",
            "100",
            "--seed",
            "77",
            "--python",
        ])
        .output()
        .expect("run cgs smart --python");
    assert!(
        py_out.status.success(),
        "cgs smart --python failed: {}",
        String::from_utf8_lossy(&py_out.stderr)
    );
    let py_src = String::from_utf8_lossy(&py_out.stdout);
    assert!(py_src.contains("PRESET_ID = \"local_ulirg_arp220\""));
    assert!(py_src.contains("SEED = 77"));

    // 3. Invalid preset returns non-zero exit code
    let bad_out = Command::new(cgs_bin())
        .args(["smart", "--preset", "nonexistent_preset"])
        .output()
        .expect("run cgs smart with invalid preset");
    assert!(
        !bad_out.status.success(),
        "expected non-zero exit for unknown SMART preset"
    );
}

#[test]
fn cli_rascas_subflags_status_python_cfg_and_invalid_args() {
    let status_out = Command::new(cgs_bin())
        .args(["rascas", "--status"])
        .output()
        .expect("run cgs rascas --status");
    assert!(
        status_out.status.success(),
        "cgs rascas --status failed: {}",
        String::from_utf8_lossy(&status_out.stderr)
    );
    let status_txt = String::from_utf8_lossy(&status_out.stdout);
    assert!(status_txt.contains("rascas") || status_txt.contains("RASCAS"));

    let py_out = Command::new(cgs_bin())
        .args(["rascas", "--python", "--line", "civ", "--instrument", "kcwi_medium"])
        .output()
        .expect("run cgs rascas --python");
    assert!(
        py_out.status.success(),
        "cgs rascas --python failed: {}",
        String::from_utf8_lossy(&py_out.stderr)
    );
    let py_txt = String::from_utf8_lossy(&py_out.stdout);
    assert!(py_txt.contains("synthesize_mock_ifu_cube"));
    assert!(py_txt.contains("LINE_KEY = \"civ\""));

    let cfg_out = Command::new(cgs_bin())
        .args(["rascas", "--cfg", "--line", "mgii"])
        .output()
        .expect("run cgs rascas --cfg");
    assert!(
        cfg_out.status.success(),
        "cgs rascas --cfg failed: {}",
        String::from_utf8_lossy(&cfg_out.stderr)
    );
    let cfg_txt = String::from_utf8_lossy(&cfg_out.stdout);
    assert!(cfg_txt.contains("[RASCAS]"));
    assert!(cfg_txt.contains("MgII-2796-2803"));

    let bad_out = Command::new(cgs_bin())
        .args(["rascas", "--line", "invalid_line"])
        .output()
        .expect("run cgs rascas invalid line");
    assert!(
        !bad_out.status.success(),
        "invalid --line must exit non-zero"
    );
}
