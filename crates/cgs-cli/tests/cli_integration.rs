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
        vec!["raycast", "--snapshot", "demo-cgm", "--demo-cells", "0"],
        vec!["raycast", "--snapshot", "demo-cgm", "--demo-cells", "50000001"],
        vec!["radial-stats", "--snapshot", "demo-cgm", "--demo-cells", "0"],
        vec!["serve", "--snapshot", "demo-cgm", "--demo-cells", "0"],
        vec!["raycast", "--snapshot", "demo-cgm", "--demo-cells", "256", "--direction", "0,0,0"],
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
        "health",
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

#[test]
fn test_cli_health_local_remote_auth_and_errors() {
    // 1. Local text and --json health checks
    let local_txt = Command::new(cgs_bin())
        .args(["health"])
        .output()
        .expect("run cgs health");
    assert!(
        local_txt.status.success(),
        "cgs health failed: {}",
        String::from_utf8_lossy(&local_txt.stderr)
    );
    let txt = String::from_utf8_lossy(&local_txt.stdout);
    assert!(txt.contains("HaloSight Health: ok (local)"), "stdout: {txt}");
    assert!(txt.contains("c17-fg11, c23-fg20"), "stdout: {txt}");

    let local_json = Command::new(cgs_bin())
        .args(["health", "--json"])
        .output()
        .expect("run cgs health --json");
    assert!(
        local_json.status.success(),
        "cgs health --json failed: {}",
        String::from_utf8_lossy(&local_json.stderr)
    );
    let lj: serde_json::Value =
        serde_json::from_slice(&local_json.stdout).expect("valid local health json");
    assert_eq!(lj["status"], "ok");
    assert_eq!(lj["mode"], "local");
    assert_eq!(lj["engine"], "cgs-core-rust");
    assert_eq!(lj["ions"], 16);

    // 2. Invalid URL scheme exits with usage code 2 + JSON error envelope
    let bad_url = Command::new(cgs_bin())
        .args(["health", "--url", "ftp://127.0.0.1:8790", "--json"])
        .output()
        .expect("run cgs health invalid url");
    assert_eq!(bad_url.status.code(), Some(2));
    let env: serde_json::Value =
        serde_json::from_slice(&bad_url.stderr).expect("json error envelope");
    assert_eq!(env["ok"], false);
    assert_eq!(env["exit_code"], 2);

    // 3. Unreachable port exits with runtime code 1 + JSON error envelope
    let closed_probe = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
    let closed_port = closed_probe.local_addr().unwrap().port();
    drop(closed_probe);
    let unreachable = Command::new(cgs_bin())
        .args([
            "health",
            "--url",
            &format!("http://127.0.0.1:{closed_port}"),
            "--timeout-ms",
            "500",
            "--json",
        ])
        .output()
        .expect("run cgs health unreachable");
    assert_eq!(unreachable.status.code(), Some(1));
    let uenv: serde_json::Value =
        serde_json::from_slice(&unreachable.stderr).expect("unreachable error envelope");
    assert_eq!(uenv["ok"], false);
    assert_eq!(uenv["exit_code"], 1);

    // 4. Live remote probe against `cgs serve` with auth token
    let probe = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
    let port = probe.local_addr().unwrap().port();
    drop(probe);
    let tmp_cache = std::env::temp_dir().join(format!(
        "cgs-cli-health-serve-cache-{}",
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
        ])
        .env("CGS_AUTH_TOKEN", "test-health-token-w159")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn cgs serve for health probe");

    let url = format!("http://127.0.0.1:{port}");
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut remote_ok = false;
    while Instant::now() < deadline {
        let out = Command::new(cgs_bin())
            .args([
                "health",
                "--url",
                &url,
                "--token",
                "test-health-token-w159",
                "--timeout-ms",
                "1000",
                "--json",
            ])
            .output()
            .expect("run cgs health --url");
        if out.status.success() {
            let rj: serde_json::Value =
                serde_json::from_slice(&out.stdout).expect("remote health json");
            assert_eq!(rj["status"], "ok");
            assert_eq!(rj["mode"], "remote");
            assert_eq!(rj["url"], format!("{url}/api/health"));
            assert!(rj["latency_ms"].as_f64().is_some());
            remote_ok = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&tmp_cache);
    assert!(remote_ok, "cgs health --url did not succeed against live cgs serve");
}

#[test]
fn raycast_lines_synthesises_named_lines_and_refuses_what_the_model_lacks() {
    let run = |args: &[&str]| {
        Command::new(cgs_bin())
            .args(["raycast", "--snapshot", "demo-cgm", "--demo-cells", "4096"])
            .args(args)
            .output()
            .expect("run cgs raycast --lines")
    };
    let ok = run(&["--model", "c23-fg20", "--lines", "OVI_1037, SII_1259", "--json"]);
    assert!(ok.status.success(), "{}", String::from_utf8_lossy(&ok.stderr));
    let v: serde_json::Value = serde_json::from_slice(&ok.stdout).expect("json");
    let lines = v["line_spectra"].as_array().expect("line_spectra");
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["line_id"], "OVI_1037");
    assert_eq!(lines[0]["density_source"], "engine_ion");
    assert_eq!(lines[1]["line_id"], "SII_1259");
    assert_eq!(lines[1]["density_source"], "stage_table");
    assert_eq!(lines[1]["abundance_source"], "solar_scaled");
    assert_eq!(lines[1]["ion_model"], "c23-fg20");
    assert!(lines[1]["atomic_source"].as_str().unwrap().contains("Morton 2003"));
    // O VI 1037 has the column of the engine's O VI 1032.
    let ovi = v["spectra"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "OVI")
        .expect("OVI in spectra");
    assert_eq!(lines[0]["log10_n_cm2"], ovi["log10_n_cm2"]);

    // The table lists the lines with their labels.
    let table = run(&["--model", "c23-fg20", "--lines", "SII_1259"]);
    let text = String::from_utf8_lossy(&table.stdout);
    assert!(text.contains("SII_1259") && text.contains("solar_scaled"), "{text}");

    // Without --lines the JSON has no line_spectra key.
    let plain = run(&["--json"]);
    let v: serde_json::Value = serde_json::from_slice(&plain.stdout).expect("json");
    assert!(v.get("line_spectra").is_none());

    // No --model is c23-fg20; --model c17-fg11 gives the c17 numbers, not the cast's.
    let columns = |args: &[&str]| -> (String, Vec<serde_json::Value>) {
        let out = run(args);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let v: serde_json::Value = serde_json::from_slice(&out.stdout).expect("json");
        let cols = v["spectra"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["log10_n_cm2"].clone())
            .collect();
        (v["model"].as_str().unwrap().to_string(), cols)
    };
    let (default_model, default_cols) = columns(&["--json"]);
    let (c23_model, c23_cols) = columns(&["--model", "c23-fg20", "--json"]);
    let (c17_model, c17_cols) = columns(&["--model", "c17-fg11", "--json"]);
    assert_eq!((default_model.as_str(), c23_model.as_str(), c17_model.as_str()), ("c23-fg20", "c23-fg20", "c17-fg11"));
    assert_eq!(default_cols, c23_cols);
    assert_ne!(c17_cols, c23_cols, "c17-fg11 must not return the c23-fg20 columns");

    // A stage the c17 table lacks is a usage error that names the model that has it.
    let refused = run(&["--model", "c17-fg11", "--lines", "SII_1259", "--json"]);
    assert!(!refused.status.success());
    let err = String::from_utf8_lossy(&refused.stderr);
    assert!(err.contains("SII_1259") && err.contains("model=c23-fg20"), "{err}");
    let unknown = run(&["--lines", "OVI_1038"]);
    assert!(!unknown.status.success());
    assert!(String::from_utf8_lossy(&unknown.stderr).contains("OVI_1037"));
}

#[test]
fn test_cli_raycast_and_survey_salsa_compat_and_hi_model_flags() {
    // 1. Raycast with --hi-model cloudy and --salsa-compat (implies absorber extraction)
    let rc_compat = Command::new(cgs_bin())
        .args([
            "raycast",
            "--snapshot", "demo-cgm", "--demo-cells",
            "512",
            "--hi-model",
            "cloudy",
            "--salsa-compat",
            "--json",
        ])
        .output()
        .expect("run cgs raycast --hi-model cloudy --salsa-compat --json");
    assert!(
        rc_compat.status.success(),
        "cgs raycast --salsa-compat failed: {}",
        String::from_utf8_lossy(&rc_compat.stderr)
    );
    let rj: serde_json::Value =
        serde_json::from_slice(&rc_compat.stdout).expect("valid raycast compat json");
    assert_eq!(rj["hi_model"], "cloudy");
    assert_eq!(rj["hi_source"], "cloudy_table");
    assert_eq!(rj["salsa_compat"], true);
    assert!(rj["absorbers"].is_array());

    // 2. Raycast tabular output with --salsa-compat prints salsa_compat tag
    let rc_tab = Command::new(cgs_bin())
        .args([
            "raycast",
            "--snapshot", "demo-cgm", "--demo-cells",
            "512",
            "--salsa-compat",
        ])
        .output()
        .expect("run cgs raycast --salsa-compat tabular");
    assert!(
        rc_tab.status.success(),
        "cgs raycast --salsa-compat tabular failed: {}",
        String::from_utf8_lossy(&rc_tab.stderr)
    );
    let tab_out = String::from_utf8_lossy(&rc_tab.stdout);
    assert!(tab_out.contains("salsa_compat=true"), "stdout: {tab_out}");

    // 3. Survey with --salsa-compat (implies --absorbers) passes spice.salsa_compat=true
    let sv_compat = Command::new(cgs_bin())
        .args([
            "survey",
            "--snapshot", "demo-cgm", "--demo-cells",
            "512",
            "--n-rays",
            "4",
            "--seed",
            "11",
            "--ions",
            "HI,OVI",
            "--salsa-compat",
            "--json",
        ])
        .output()
        .expect("run cgs survey --salsa-compat --json");
    assert!(
        sv_compat.status.success(),
        "cgs survey --salsa-compat failed: {}",
        String::from_utf8_lossy(&sv_compat.stderr)
    );
    let sj: serde_json::Value =
        serde_json::from_slice(&sv_compat.stdout).expect("valid survey compat json");
    assert_eq!(sj["spice"]["salsa_compat"], true);
    assert!(sj["catalog"].is_array());

    // 4. Survey with --absorbers (without --salsa-compat) defaults to salsa_compat=false
    let sv_default = Command::new(cgs_bin())
        .args([
            "survey",
            "--snapshot", "demo-cgm", "--demo-cells",
            "512",
            "--n-rays",
            "4",
            "--seed",
            "11",
            "--absorbers",
            "--ions",
            "HI",
            "--json",
        ])
        .output()
        .expect("run cgs survey --absorbers --json");
    assert!(
        sv_default.status.success(),
        "cgs survey --absorbers failed: {}",
        String::from_utf8_lossy(&sv_default.stderr)
    );
    let sdj: serde_json::Value =
        serde_json::from_slice(&sv_default.stdout).expect("valid survey default json");
    assert_eq!(sdj["spice"]["salsa_compat"], false);
}

#[test]
fn test_cli_map_volume_aliases_inspect_backends_and_toolkit_e2e() {
    let base = std::env::temp_dir().join(format!("cgs-cli-e2e-w159-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).expect("create temp dir");

    // 1. `cgs map` alias for `cgs maps`
    let map_fits = base.join("alias_map.fits");
    let map_out = Command::new(cgs_bin())
        .args([
            "map",
            "--snapshot", "demo-cgm", "--demo-cells",
            "512",
            "--field",
            "nH",
            "--n-pix",
            "16",
            "--deposition",
            "exact_cubic",
            "--out",
            map_fits.to_str().unwrap(),
            "--json",
        ])
        .output()
        .expect("run cgs map alias");
    assert!(
        map_out.status.success(),
        "cgs map failed: {}",
        String::from_utf8_lossy(&map_out.stderr)
    );
    let mj: serde_json::Value =
        serde_json::from_slice(&map_out.stdout).expect("valid map alias json");
    assert_eq!(mj["width"], 16);
    assert_eq!(mj["height"], 16);
    assert_eq!(mj["deposition"], "exact_cubic");
    assert!(std::fs::read(&map_fits)
        .expect("read alias map fits")
        .starts_with(b"SIMPLE  =                    T"));

    // 2. `cgs volume` alias for `cgs voxelize`
    let vol_fits = base.join("alias_vol.fits");
    let vol_out = Command::new(cgs_bin())
        .args([
            "volume",
            "--snapshot", "demo-cgm", "--demo-cells",
            "512",
            "--field",
            "OVI",
            "--resolution",
            "16",
            "--out",
            vol_fits.to_str().unwrap(),
            "--json",
        ])
        .output()
        .expect("run cgs volume alias");
    assert!(
        vol_out.status.success(),
        "cgs volume failed: {}",
        String::from_utf8_lossy(&vol_out.stderr)
    );
    let vj: serde_json::Value =
        serde_json::from_slice(&vol_out.stdout).expect("valid volume alias json");
    assert_eq!(vj["field"], "OVI");
    assert_eq!(vj["resolution"], 16);
    assert!(std::fs::read(&vol_fits)
        .expect("read alias volume fits")
        .starts_with(b"SIMPLE  =                    T"));

    // 3. `cgs inspect` on a real `.cgs-snap`
    let snap = cgs_core::GasSnapshot::generate_synthetic_cgm(256, 7);
    let snap_path = base.join("w159_inspect.cgs-snap");
    std::fs::write(&snap_path, snap.to_cgs1_bytes().expect("cgs1 bytes")).expect("write snap");
    let insp_out = Command::new(cgs_bin())
        .args(["inspect", snap_path.to_str().unwrap(), "--json"])
        .output()
        .expect("run cgs inspect --json");
    assert!(
        insp_out.status.success(),
        "cgs inspect --json failed: {}",
        String::from_utf8_lossy(&insp_out.stderr)
    );
    let ij: serde_json::Value =
        serde_json::from_slice(&insp_out.stdout).expect("valid inspect json");
    assert!(ij.is_object(), "expected inspect json object: {ij}");

    // 4. `cgs backends` in isolated CGS_CACHE_DIR
    let cache_dir = base.join("cache");
    std::fs::create_dir_all(&cache_dir).expect("create cache dir");
    let be_out = Command::new(cgs_bin())
        .args(["backends", "--json"])
        .env("CGS_CACHE_DIR", &cache_dir)
        .output()
        .expect("run cgs backends --json");
    assert!(
        be_out.status.success(),
        "cgs backends --json failed: {}",
        String::from_utf8_lossy(&be_out.stderr)
    );
    let bj: serde_json::Value =
        serde_json::from_slice(&be_out.stdout).expect("valid backends json");
    assert!(bj["toolkit_count"].as_u64().unwrap_or(0) > 0);

    // 5. `cgs toolkit` list, status, and execution
    let tk_list = Command::new(cgs_bin())
        .args(["toolkit", "list", "--json"])
        .output()
        .expect("run cgs toolkit list --json");
    assert!(tk_list.status.success());
    let tlj: serde_json::Value =
        serde_json::from_slice(&tk_list.stdout).expect("valid toolkit list json");
    assert!(tlj["toolkits"].as_array().is_some_and(|a| a.len() >= 46));

    let tk_status = Command::new(cgs_bin())
        .args(["toolkit", "pyigm", "--status", "--json"])
        .output()
        .expect("run cgs toolkit pyigm --status --json");
    assert!(
        tk_status.status.success(),
        "cgs toolkit pyigm --status failed: {}",
        String::from_utf8_lossy(&tk_status.stderr)
    );
    let tsj: serde_json::Value =
        serde_json::from_slice(&tk_status.stdout).expect("valid toolkit status json");
    assert!(tsj.is_object());

    let tk_bad = Command::new(cgs_bin())
        .args(["toolkit", "not-a-real-toolkit", "--json"])
        .output()
        .expect("run cgs toolkit invalid slug");
    assert_eq!(tk_bad.status.code(), Some(2));

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn test_cli_remote_gzip_and_cache_header_observability() {
    use flate2::{write::GzEncoder, Compression};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback mock server");
    let addr = listener.local_addr().expect("mock local addr");
    let base_url = format!("http://{addr}");

    // Serve 5 requests:
    // 1. GET /api/backends/status (human-readable, HIT)
    // 2. GET /api/backends/status?refresh=true (--json, MISS)
    // 3. GET /api/toolkits/pyigm/status (human-readable, HIT)
    // 4. GET /api/toolkits/pyigm/status?refresh=true (--json, MISS)
    // 5. GET /api/health (human-readable, HIT)
    let server = std::thread::spawn(move || {
        let mut seen = Vec::new();
        for _ in 0..5 {
            let (mut stream, _) = listener.accept().expect("accept client");
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).expect("read http request");
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let first_line = req.lines().next().unwrap_or("").to_string();
            let has_gzip = req.lines().any(|line| {
                let lower = line.to_ascii_lowercase();
                lower.starts_with("accept-encoding:") && lower.contains("gzip")
            });
            let is_refresh = first_line.contains("?refresh=true");
            seen.push((first_line.clone(), has_gzip));

            let cache_val = if is_refresh { "MISS" } else { "HIT" };
            let payload = if first_line.contains("/api/backends/status") {
                serde_json::json!({
                    "python_version": "3.11.9",
                    "python_executable": "/opt/cgs/venv/bin/python",
                    "env_type": "uv",
                    "installed_packages": 12,
                    "total_packages": 46,
                    "toolkit_count": 46,
                    "probe_duration_ms": 18,
                    "padding": "HaloSight-backends-gzip-wire-reduction-".repeat(24)
                })
            } else if first_line.contains("/api/toolkits/pyigm/status") {
                serde_json::json!({
                    "toolkit_id": "pyigm",
                    "available": true,
                    "backend": "python_bridge",
                    "refresh_seen": is_refresh,
                    "padding": "HaloSight-toolkit-gzip-wire-reduction-".repeat(24)
                })
            } else {
                serde_json::json!({
                    "status": "ok",
                    "engine": "halosight-cgs-server",
                    "version": "0.8.2"
                })
            };

            let raw = serde_json::to_vec(&payload).expect("serialize payload");
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&raw).expect("gzip encode");
            let gz = enc.finish().expect("gzip finish");

            let resp_head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nx-cgs-cache: {cache_val}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                gz.len()
            );
            stream.write_all(resp_head.as_bytes()).expect("write resp head");
            stream.write_all(&gz).expect("write resp body");
        }
        seen
    });

    // 1. `cgs backends --url ...` human-readable output surfaces cache: HIT and decoded fields
    let be_text = Command::new(cgs_bin())
        .args(["backends", "--url", &base_url])
        .output()
        .expect("run cgs backends --url");
    assert!(
        be_text.status.success(),
        "cgs backends --url failed: {}",
        String::from_utf8_lossy(&be_text.stderr)
    );
    let be_stdout = String::from_utf8_lossy(&be_text.stdout);
    assert!(be_stdout.contains("cache: HIT"), "stdout: {be_stdout}");
    assert!(be_stdout.contains("3.11.9"), "stdout: {be_stdout}");
    assert!(be_stdout.contains("12/46"), "stdout: {be_stdout}");

    // 2. `cgs backends --url ... --refresh --json` forwards ?refresh=true and surfaces remote.cache = MISS
    let be_json = Command::new(cgs_bin())
        .args(["backends", "--url", &base_url, "--refresh", "--json"])
        .output()
        .expect("run cgs backends --url --refresh --json");
    assert!(
        be_json.status.success(),
        "cgs backends --url --refresh --json failed: {}",
        String::from_utf8_lossy(&be_json.stderr)
    );
    let bj: serde_json::Value =
        serde_json::from_slice(&be_json.stdout).expect("parse backends remote json");
    assert_eq!(bj["toolkit_count"], 46);
    assert_eq!(bj["remote"]["cache"], "MISS");
    assert_eq!(
        bj["remote"]["url"],
        format!("{base_url}/api/backends/status?refresh=true")
    );

    // 3. `cgs toolkit pyigm --status --url ...` human-readable output surfaces cache: HIT
    let tk_text = Command::new(cgs_bin())
        .args(["toolkit", "pyigm", "--status", "--url", &base_url])
        .output()
        .expect("run cgs toolkit pyigm --status --url");
    assert!(
        tk_text.status.success(),
        "cgs toolkit pyigm --status --url failed: {}",
        String::from_utf8_lossy(&tk_text.stderr)
    );
    let tk_stdout = String::from_utf8_lossy(&tk_text.stdout);
    assert!(tk_stdout.contains("cache: HIT"), "stdout: {tk_stdout}");
    assert!(tk_stdout.contains("\"toolkit_id\": \"pyigm\""), "stdout: {tk_stdout}");

    // 4. `cgs toolkit pyigm --status --refresh --url ... --json` forwards ?refresh=true and MISS
    let tk_json = Command::new(cgs_bin())
        .args([
            "toolkit",
            "pyigm",
            "--status",
            "--refresh",
            "--url",
            &base_url,
            "--json",
        ])
        .output()
        .expect("run cgs toolkit pyigm --status --refresh --url --json");
    assert!(
        tk_json.status.success(),
        "cgs toolkit --status --refresh --url --json failed: {}",
        String::from_utf8_lossy(&tk_json.stderr)
    );
    let tj: serde_json::Value =
        serde_json::from_slice(&tk_json.stdout).expect("parse toolkit remote json");
    assert_eq!(tj["toolkit_id"], "pyigm");
    assert_eq!(tj["refresh_seen"], true);
    assert_eq!(tj["remote"]["cache"], "MISS");
    assert_eq!(
        tj["remote"]["url"],
        format!("{base_url}/api/toolkits/pyigm/status?refresh=true")
    );

    // 5. `cgs health --url ...` decodes gzipped response and surfaces cache: HIT
    let hl_text = Command::new(cgs_bin())
        .args(["health", "--url", &base_url])
        .output()
        .expect("run cgs health --url");
    assert!(
        hl_text.status.success(),
        "cgs health --url failed: {}",
        String::from_utf8_lossy(&hl_text.stderr)
    );
    let hl_stdout = String::from_utf8_lossy(&hl_text.stdout);
    assert!(
        hl_stdout.contains("HaloSight Health: ok (remote)"),
        "stdout: {hl_stdout}"
    );
    assert!(hl_stdout.contains("cache: HIT"), "stdout: {hl_stdout}");

    let seen = server.join().expect("join mock server");
    assert_eq!(seen.len(), 5);
    for (req_line, has_gzip) in &seen {
        assert!(
            *has_gzip,
            "remote cgs request did not send Accept-Encoding: gzip: {req_line}"
        );
    }
    assert!(seen[0].0.starts_with("GET /api/backends/status HTTP/"));
    assert!(seen[1].0.starts_with("GET /api/backends/status?refresh=true HTTP/"));
    assert!(seen[2].0.starts_with("GET /api/toolkits/pyigm/status HTTP/"));
    assert!(seen[3]
        .0
        .starts_with("GET /api/toolkits/pyigm/status?refresh=true HTTP/"));
    assert!(seen[4].0.starts_with("GET /api/health HTTP/"));
}

#[test]
fn hosted_raycast_b_list_sweep_e2e_mock_server_json_csv_and_validation() {
    use flate2::{write::GzEncoder, Compression};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    // 1. CLI rejects conflicting flags and negative --b-list values
    let conflict = Command::new(cgs_bin())
        .args(["raycast", "hosted", "--b-list", "15,30", "--b-kpc", "20"])
        .output()
        .expect("run conflicting flags");
    assert!(
        !conflict.status.success(),
        "expected non-zero exit for --b-list + --b-kpc conflict"
    );

    let negative = Command::new(cgs_bin())
        .args(["raycast", "hosted", "--b-list", "15,-5"])
        .output()
        .expect("run negative b-list");
    assert!(
        !negative.status.success(),
        "expected non-zero exit for negative --b-list entry"
    );

    // 2. End-to-end loopback mock server sweep returning gzip 200 OK + 404 HostedRayCastUnavailable
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback mock");
    let addr = listener.local_addr().expect("mock addr");
    let base_url = format!("http://{addr}");

    let server = std::thread::spawn(move || {
        let mut request_count = 0usize;
        for idx in 0..2 {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut raw = Vec::new();
            let mut chunk = [0u8; 4096];
            let header_end = loop {
                let n = stream.read(&mut chunk).expect("read hdr");
                assert!(n > 0);
                raw.extend_from_slice(&chunk[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let hdr_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
            let content_len: usize = hdr_text
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|v| v.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            while raw.len() < header_end + content_len {
                let n = stream.read(&mut chunk).expect("read body");
                assert!(n > 0);
                raw.extend_from_slice(&chunk[..n]);
            }
            assert!(
                hdr_text.lines().any(|l| {
                    let lower = l.to_ascii_lowercase();
                    lower.starts_with("accept-encoding:") && lower.contains("gzip")
                }),
                "expected Accept-Encoding: gzip"
            );
            request_count += 1;

            let (status_line, payload) = if idx == 0 {
                (
                    "HTTP/1.1 200 OK",
                    serde_json::json!({
                        "available": true,
                        "source": "hosted_option_b",
                        "object_id": "cgm-488530",
                        "cache_status": "disk_hit",
                        "oracle_proxied": false,
                        "num_cells_intersected": 28,
                        "total_nh_cm2": 1.0e19,
                        "total_ms": 2.4,
                        "spectra": [
                            {
                                "label": "HI 1216",
                                "log10_n_cm2": 17.50,
                                "kinematics": { "ew_ma": 320.5, "v_centroid_kms": 4.0, "dv90_kms": 55.0 }
                            }
                        ]
                    }),
                )
            } else {
                (
                    "HTTP/1.1 404 Not Found",
                    serde_json::json!({
                        "available": false,
                        "source": "hosted_option_b_unavailable",
                        "object_id": "cgm-488530",
                        "fallback_reason": "No CGS1 bundle for second ray",
                        "error": "HostedRayCastUnavailable"
                    }),
                )
            };

            let raw_json = serde_json::to_vec(&payload).expect("serialize");
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&raw_json).expect("gzip write");
            let gz = enc.finish().expect("gzip finish");

            let resp_head = format!(
                "{status_line}\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nx-cgs-cache: HIT\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                gz.len()
            );
            stream.write_all(resp_head.as_bytes()).expect("write hdr");
            stream.write_all(&gz).expect("write body");
        }
        request_count
    });

    let csv_out = std::env::temp_dir().join(format!(
        "cgs-cli-int-b-sweep-{}-{}.csv",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));

    let out = Command::new(cgs_bin())
        .args([
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--url",
            &base_url,
            "--b-list",
            "15,60",
            "--csv-out",
            csv_out.to_str().expect("utf8 path"),
            "--json",
        ])
        .output()
        .expect("run cgs raycast hosted --b-list");

    assert!(
        out.status.success(),
        "cgs raycast hosted --b-list failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let arr: serde_json::Value =
        serde_json::from_slice(&out.stdout).expect("parse sweep JSON array");
    let rows = arr.as_array().expect("JSON array output");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["b_kpc"], 15.0);
    assert_eq!(rows[0]["status"], "ok");
    assert_eq!(rows[0]["provenance"], "hosted_option_b/disk_hit");
    assert_eq!(rows[0]["ions"][0]["log10_n_cm2"], 17.5);
    assert_eq!(rows[1]["b_kpc"], 60.0);
    assert_eq!(rows[1]["status"], "unavailable");
    assert_eq!(rows[1]["http_status"], 404);

    let csv_body = std::fs::read_to_string(&csv_out).expect("read csv output");
    let csv_lines: Vec<&str> = csv_body.lines().collect();
    assert_eq!(csv_lines.len(), 3);
    assert!(csv_lines[0].starts_with("b_kpc,azimuth_deg,object_id,status,provenance,"));
    assert!(csv_lines[0].contains("HI_1216_log10_n_cm2,HI_1216_ew_ma"));
    assert!(csv_lines[1].starts_with("15.000,,cgm-488530,ok,hosted_option_b/disk_hit"));
    assert!(csv_lines[2].starts_with("60.000,,cgm-488530,unavailable,hosted_option_b_unavailable"));
    let _ = std::fs::remove_file(&csv_out);

    assert_eq!(server.join().expect("join mock"), 2);
}

#[test]
fn hosted_raycast_2d_azimuth_radial_grid_sweep_e2e_mock_server_json_csv_and_table() {
    use flate2::{write::GzEncoder, Compression};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    // 1. CLI rejects conflicting flags and non-finite --azimuth-list values
    for bad_args in [
        vec![
            "raycast",
            "hosted",
            "--azimuth-list",
            "0,45,90",
            "--azimuth-deg",
            "30",
        ],
        vec![
            "raycast",
            "hosted",
            "--azimuth-list",
            "0,45,90",
            "--p0",
            "0,0,-100",
            "--p1",
            "0,0,100",
        ],
        vec!["raycast", "hosted", "--azimuth-list", "0,NaN"],
        vec!["raycast", "hosted", "--azimuth-list", ""],
    ] {
        let res = Command::new(cgs_bin())
            .args(&bad_args)
            .output()
            .expect("run invalid azimuth-list args");
        assert!(
            !res.status.success(),
            "expected non-zero exit for {bad_args:?}"
        );
    }

    // 2. End-to-end 2x3 Cartesian grid sweep (b_list=15,60 x azimuth_list=0,45,90)
    // Run twice against mock server: once with --json + --csv-out, once human-readable table (12 total requests)
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback mock");
    let addr = listener.local_addr().expect("mock addr");
    let base_url = format!("http://{addr}");

    let server = std::thread::spawn(move || {
        let mut request_count = 0usize;
        for idx in 0..12 {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut raw = Vec::new();
            let mut chunk = [0u8; 4096];
            let header_end = loop {
                let n = stream.read(&mut chunk).expect("read hdr");
                assert!(n > 0);
                raw.extend_from_slice(&chunk[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let hdr_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
            let content_len: usize = hdr_text
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|v| v.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            while raw.len() < header_end + content_len {
                let n = stream.read(&mut chunk).expect("read body");
                assert!(n > 0);
                raw.extend_from_slice(&chunk[..n]);
            }
            assert!(hdr_text.lines().any(|l| {
                let lower = l.to_ascii_lowercase();
                lower.starts_with("accept-encoding:") && lower.contains("gzip")
            }));
            request_count += 1;

            let local_idx = idx % 6;
            let payload = serde_json::json!({
                "available": true,
                "source": "hosted_option_b",
                "object_id": "cgm-488530",
                "cache_status": "disk_hit",
                "oracle_proxied": false,
                "num_cells_intersected": 25 + local_idx,
                "total_nh_cm2": 1.0e19,
                "total_ms": 2.1,
                "spectra": [
                    {
                        "label": "HI 1216",
                        "log10_n_cm2": 17.2 + 0.1 * (local_idx as f64),
                        "kinematics": { "ew_ma": 250.0 + 15.0 * (local_idx as f64), "v_centroid_kms": 0.0, "dv90_kms": 45.0 }
                    }
                ]
            });

            let raw_json = serde_json::to_vec(&payload).expect("serialize");
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&raw_json).expect("gzip write");
            let gz = enc.finish().expect("gzip finish");

            let resp_head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nx-cgs-cache: HIT\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                gz.len()
            );
            stream.write_all(resp_head.as_bytes()).expect("write hdr");
            stream.write_all(&gz).expect("write body");
        }
        request_count
    });

    let csv_out = std::env::temp_dir().join(format!(
        "cgs-cli-int-2d-grid-{}-{}.csv",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));

    // Run 1: --json + --csv-out
    let out_json = Command::new(cgs_bin())
        .args([
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--url",
            &base_url,
            "--b-list",
            "15,60",
            "--azimuth-list",
            "0,45,90",
            "--csv-out",
            csv_out.to_str().expect("utf8 path"),
            "--json",
        ])
        .output()
        .expect("run 2D grid sweep --json");
    assert!(
        out_json.status.success(),
        "2D grid sweep --json failed: {}",
        String::from_utf8_lossy(&out_json.stderr)
    );
    let arr: serde_json::Value =
        serde_json::from_slice(&out_json.stdout).expect("parse 2D sweep JSON");
    let rows = arr.as_array().expect("JSON array");
    assert_eq!(rows.len(), 6);
    let expected = [
        (15.0, 0.0),
        (15.0, 45.0),
        (15.0, 90.0),
        (60.0, 0.0),
        (60.0, 45.0),
        (60.0, 90.0),
    ];
    for (i, &(exp_b, exp_az)) in expected.iter().enumerate() {
        assert_eq!(rows[i]["b_kpc"], exp_b);
        assert_eq!(rows[i]["azimuth_deg"], exp_az);
        assert_eq!(rows[i]["status"], "ok");
    }

    let csv_body = std::fs::read_to_string(&csv_out).expect("read 2D csv");
    let csv_lines: Vec<&str> = csv_body.lines().collect();
    assert_eq!(csv_lines.len(), 7, "header + 6 rows: {csv_body}");
    assert!(csv_lines[0].starts_with("b_kpc,azimuth_deg,object_id,status,provenance,"));
    assert!(csv_lines[1].starts_with("15.000,0.000,cgm-488530,ok,hosted_option_b/disk_hit"));
    assert!(csv_lines[6].starts_with("60.000,90.000,cgm-488530,ok,hosted_option_b/disk_hit"));
    let _ = std::fs::remove_file(&csv_out);

    // Run 2: human-readable table
    let out_table = Command::new(cgs_bin())
        .args([
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--url",
            &base_url,
            "--b-list",
            "15,60",
            "--azimuth-list",
            "0,45,90",
        ])
        .output()
        .expect("run 2D grid sweep table");
    assert!(
        out_table.status.success(),
        "2D grid sweep table failed: {}",
        String::from_utf8_lossy(&out_table.stderr)
    );
    let table_text = String::from_utf8_lossy(&out_table.stdout);
    assert!(
        table_text.contains(
            "Hosted Option B Azimuthal-Radial Grid Sweep: cgm-488530 (6 sightlines: 6 ok, 0 unavailable)"
        ),
        "unexpected table header: {table_text}"
    );
    assert!(table_text.contains("az [deg]"));
    assert!(table_text.contains("45.0"));
    assert!(table_text.contains("90.0"));

    assert_eq!(server.join().expect("join mock"), 12);
}

#[test]
fn hosted_raycast_3d_inclination_grid_sweep_e2e_mock_server_and_summary_json() {
    use flate2::{write::GzEncoder, Compression};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    // 1. CLI rejects conflicting flags, invalid --inclination-list values, and missing --summary-json parent dir
    for bad_args in [
        vec![
            "raycast",
            "hosted",
            "--inclination-list",
            "0,30,60,90",
            "--inclination-deg",
            "45",
        ],
        vec![
            "raycast",
            "hosted",
            "--inclination-list",
            "0,30,60,90",
            "--p0",
            "0,0,-100",
            "--p1",
            "0,0,100",
        ],
        vec!["raycast", "hosted", "--inclination-list", "0,NaN"],
        vec!["raycast", "hosted", "--inclination-list", ""],
    ] {
        let res = Command::new(cgs_bin())
            .args(&bad_args)
            .output()
            .expect("run invalid inclination-list args");
        assert!(
            !res.status.success(),
            "expected non-zero exit for {bad_args:?}"
        );
    }

    let missing_summary = std::env::temp_dir()
        .join(format!(
            "cgs-cli-int-no-parent-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ))
        .join("summary.json");
    let bad_summary_res = Command::new(cgs_bin())
        .args([
            "raycast",
            "hosted",
            "--inclination-list",
            "30,90",
            "--summary-json",
            missing_summary.to_str().expect("utf8 path"),
        ])
        .output()
        .expect("run missing summary-json parent");
    assert!(!bad_summary_res.status.success());
    let stderr = String::from_utf8_lossy(&bad_summary_res.stderr);
    assert!(
        stderr.contains("does not exist"),
        "expected clear missing parent dir error, got: {stderr}"
    );

    // 2. End-to-end 2x2x2 = 8-sightline 3D Cartesian grid sweep
    // Run twice against mock server (16 total requests): once --json + --csv-out + --summary-json, once table + --summary-json
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback mock");
    let addr = listener.local_addr().expect("mock addr");
    let base_url = format!("http://{addr}");

    let server = std::thread::spawn(move || {
        let mut request_count = 0usize;
        for idx in 0..16 {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut raw = Vec::new();
            let mut chunk = [0u8; 4096];
            let header_end = loop {
                let n = stream.read(&mut chunk).expect("read hdr");
                assert!(n > 0);
                raw.extend_from_slice(&chunk[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let hdr_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
            let content_len: usize = hdr_text
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|v| v.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            while raw.len() < header_end + content_len {
                let n = stream.read(&mut chunk).expect("read body");
                assert!(n > 0);
                raw.extend_from_slice(&chunk[..n]);
            }
            request_count += 1;

            let local_idx = idx % 8;
            let payload = serde_json::json!({
                "available": true,
                "source": "hosted_option_b",
                "object_id": "cgm-488530",
                "cache_status": "disk_hit",
                "oracle_proxied": false,
                "num_cells_intersected": 20 + local_idx,
                "total_nh_cm2": 1.0e19,
                "total_ms": 1.9,
                "spectra": [
                    {
                        "label": "HI 1216",
                        "log10_n_cm2": 17.0 + 0.1 * (local_idx as f64),
                        "kinematics": { "ew_ma": 220.0 + 10.0 * (local_idx as f64), "v_centroid_kms": 0.0, "dv90_kms": 42.0 }
                    }
                ]
            });

            let raw_json = serde_json::to_vec(&payload).expect("serialize");
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&raw_json).expect("gzip write");
            let gz = enc.finish().expect("gzip finish");

            let resp_head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nx-cgs-cache: HIT\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                gz.len()
            );
            stream.write_all(resp_head.as_bytes()).expect("write hdr");
            stream.write_all(&gz).expect("write body");
        }
        request_count
    });

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let csv_out = std::env::temp_dir().join(format!(
        "cgs-cli-int-3d-grid-{}-{nanos}.csv",
        std::process::id()
    ));
    let summary_json_out = std::env::temp_dir().join(format!(
        "cgs-cli-int-3d-summary-{}-{nanos}.json",
        std::process::id()
    ));

    // Run 1: --json + --csv-out + --summary-json
    let out_json = Command::new(cgs_bin())
        .args([
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--url",
            &base_url,
            "--b-list",
            "15,60",
            "--azimuth-list",
            "0,90",
            "--inclination-list",
            "30,90",
            "--csv-out",
            csv_out.to_str().expect("utf8 path"),
            "--summary-json",
            summary_json_out.to_str().expect("utf8 path"),
            "--json",
        ])
        .output()
        .expect("run 3D grid sweep --json");
    assert!(
        out_json.status.success(),
        "3D grid sweep --json failed: {}",
        String::from_utf8_lossy(&out_json.stderr)
    );

    let arr: serde_json::Value =
        serde_json::from_slice(&out_json.stdout).expect("parse 3D sweep JSON");
    let rows = arr.as_array().expect("JSON array");
    assert_eq!(rows.len(), 8);
    let expected = [
        (15.0, 0.0, 30.0),
        (15.0, 0.0, 90.0),
        (15.0, 90.0, 30.0),
        (15.0, 90.0, 90.0),
        (60.0, 0.0, 30.0),
        (60.0, 0.0, 90.0),
        (60.0, 90.0, 30.0),
        (60.0, 90.0, 90.0),
    ];
    for (i, &(exp_b, exp_az, exp_inc)) in expected.iter().enumerate() {
        assert_eq!(rows[i]["b_kpc"], exp_b);
        assert_eq!(rows[i]["azimuth_deg"], exp_az);
        assert_eq!(rows[i]["inclination_deg"], exp_inc);
        assert_eq!(rows[i]["status"], "ok");
    }

    let disk_json: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(&summary_json_out).expect("read --summary-json"),
    )
    .expect("parse --summary-json");
    assert_eq!(disk_json, arr);

    let csv_body = std::fs::read_to_string(&csv_out).expect("read 3D csv");
    let csv_lines: Vec<&str> = csv_body.lines().collect();
    assert_eq!(csv_lines.len(), 9, "header + 8 rows: {csv_body}");
    assert!(csv_lines[0]
        .starts_with("b_kpc,azimuth_deg,inclination_deg,object_id,status,provenance,"));
    assert!(csv_lines[1].starts_with("15.000,0.000,30.000,cgm-488530,ok,hosted_option_b/disk_hit"));
    assert!(csv_lines[8].starts_with("60.000,90.000,90.000,cgm-488530,ok,hosted_option_b/disk_hit"));
    let _ = std::fs::remove_file(&csv_out);

    // Run 2: human-readable table + --summary-json
    let out_table = Command::new(cgs_bin())
        .args([
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--url",
            &base_url,
            "--b-list",
            "15,60",
            "--azimuth-list",
            "0,90",
            "--inclination-list",
            "30,90",
            "--summary-json",
            summary_json_out.to_str().expect("utf8 path"),
        ])
        .output()
        .expect("run 3D grid sweep table");
    assert!(
        out_table.status.success(),
        "3D grid sweep table failed: {}",
        String::from_utf8_lossy(&out_table.stderr)
    );
    let table_text = String::from_utf8_lossy(&out_table.stdout);
    assert!(
        table_text.contains(
            "Hosted Option B 3D Sightline Grid Sweep: cgm-488530 (8 sightlines: 8 ok, 0 unavailable)"
        ),
        "unexpected 3D table header: {table_text}"
    );
    assert!(table_text.contains("inc [deg]"));
    assert!(table_text.contains("30.0"));
    assert!(table_text.contains("90.0"));
    assert!(table_text.contains("Summary JSON written:"));
    let _ = std::fs::remove_file(&summary_json_out);

    assert_eq!(server.join().expect("join mock"), 16);
}

#[test]
fn test_cli_health_check_etag_and_refresh_200_to_304() {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock etag server");
    let addr = listener.local_addr().expect("mock local addr");
    let base_url = format!("http://{addr}");

    // Two CLI invocations, 5 HTTP requests each = 10 total requests:
    //   Run 1 (`--url <base_url> --check-etag --json`):
    //     1. GET /api/health
    //     2. GET /api/backends/status                      -> 200 + ETag + HIT
    //     3. GET /api/backends/status (If-None-Match)      -> 304 + 0 B
    //     4. GET /api/envs                                 -> 200 + ETag + MISS
    //     5. GET /api/envs (If-None-Match)                 -> 304 + 0 B
    //   Run 2 (`--server <base_url>/api/health --check-etag --refresh`):
    //     6. GET /api/health
    //     7. GET /api/backends/status?refresh=true         -> 200 + ETag + MISS
    //     8. GET /api/backends/status (If-None-Match)      -> 304 + 0 B
    //     9. GET /api/envs                                 -> 200 + ETag + MISS
    //    10. GET /api/envs (If-None-Match)                 -> 304 + 0 B
    let server = std::thread::spawn(move || {
        let mut seen = Vec::new();
        for _ in 0..10 {
            let (mut stream, _) = listener.accept().expect("accept client");
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).expect("read http request");
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let first_line = req.lines().next().unwrap_or("").to_string();
            let if_none_match = req.lines().find_map(|line| {
                let (k, v) = line.split_once(':')?;
                if k.eq_ignore_ascii_case("if-none-match") {
                    Some(v.trim().to_string())
                } else {
                    None
                }
            });
            seen.push((first_line.clone(), if_none_match.clone()));

            if first_line.starts_with("GET /api/health ") {
                let body = serde_json::json!({
                    "status": "ok",
                    "engine": "cgs-core-rust",
                    "version": "0.8.2",
                    "uptime_secs": 125
                })
                .to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(resp.as_bytes()).expect("write health");
            } else if first_line.starts_with("GET /api/backends/status") {
                let etag = "W/\"backends-v1-abc\"";
                if if_none_match.as_deref() == Some(etag) {
                    let resp = format!(
                        "HTTP/1.1 304 Not Modified\r\nETag: {etag}\r\nCache-Control: private, no-cache\r\nConnection: close\r\n\r\n"
                    );
                    stream.write_all(resp.as_bytes()).expect("write backends 304");
                } else {
                    let cache = if first_line.contains("?refresh=true") {
                        "MISS"
                    } else {
                        "HIT"
                    };
                    let body = serde_json::json!({
                        "installed_packages": 12,
                        "total_packages": 46
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nETag: {etag}\r\nx-cgs-cache: {cache}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    stream.write_all(resp.as_bytes()).expect("write backends 200");
                }
            } else if first_line.starts_with("GET /api/envs") {
                let etag = "W/\"envs-v1-xyz\"";
                if if_none_match.as_deref() == Some(etag) {
                    let resp = format!(
                        "HTTP/1.1 304 Not Modified\r\nETag: {etag}\r\nCache-Control: private, no-cache\r\nConnection: close\r\n\r\n"
                    );
                    stream.write_all(resp.as_bytes()).expect("write envs 304");
                } else {
                    let body = serde_json::json!({
                        "envs": [],
                        "default_env": "system"
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nETag: {etag}\r\nx-cgs-cache: MISS\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    stream.write_all(resp.as_bytes()).expect("write envs 200");
                }
            } else {
                panic!("unexpected request: {first_line}");
            }
        }
        seen
    });

    // Run 1: `--json` with `--check-etag`
    let out_json = Command::new(cgs_bin())
        .args(["health", "--url", &base_url, "--check-etag", "--json"])
        .output()
        .expect("run cgs health --check-etag --json");
    assert!(
        out_json.status.success(),
        "cgs health --check-etag --json failed: {}",
        String::from_utf8_lossy(&out_json.stderr)
    );
    let j: serde_json::Value =
        serde_json::from_slice(&out_json.stdout).expect("parse health etag json");
    assert_eq!(j["uptime_secs"], 125);
    assert_eq!(j["etag_diagnostics"]["refresh"], false);
    assert_eq!(j["etag_diagnostics"]["all_revalidated_304"], true);
    assert_eq!(j["etag_diagnostics"]["revalidated_count"], 2);
    assert_eq!(j["etag_diagnostics"]["total_count"], 2);
    let probes = j["etag_diagnostics"]["probes"]
        .as_array()
        .expect("probes array");
    assert_eq!(probes.len(), 2);
    assert_eq!(probes[0]["endpoint"], "/api/backends/status");
    assert_eq!(probes[0]["status"], 200);
    assert_eq!(probes[0]["etag"], "W/\"backends-v1-abc\"");
    assert_eq!(probes[0]["x_cgs_cache"], "HIT");
    assert!(probes[0]["body_bytes"].as_u64().unwrap_or(0) > 0);
    assert_eq!(probes[0]["conditional_status"], 304);
    assert_eq!(probes[0]["conditional_body_bytes"], 0);
    assert_eq!(probes[0]["revalidated_304"], true);

    assert_eq!(probes[1]["endpoint"], "/api/envs");
    assert_eq!(probes[1]["status"], 200);
    assert_eq!(probes[1]["etag"], "W/\"envs-v1-xyz\"");
    assert_eq!(probes[1]["x_cgs_cache"], "MISS");
    assert!(probes[1]["body_bytes"].as_u64().unwrap_or(0) > 0);
    assert_eq!(probes[1]["conditional_status"], 304);
    assert_eq!(probes[1]["conditional_body_bytes"], 0);
    assert_eq!(probes[1]["revalidated_304"], true);

    // Run 2: human-readable with `--server <base_url>/api/health --check-etag --refresh`
    let health_endpoint = format!("{base_url}/api/health");
    let out_text = Command::new(cgs_bin())
        .args([
            "health",
            "--server",
            &health_endpoint,
            "--check-etag",
            "--refresh",
        ])
        .output()
        .expect("run cgs health --server --check-etag --refresh");
    assert!(
        out_text.status.success(),
        "cgs health --server --check-etag --refresh failed: {}",
        String::from_utf8_lossy(&out_text.stderr)
    );
    let stdout = String::from_utf8_lossy(&out_text.stdout);
    assert!(stdout.contains("Uptime:    125s (2m 5s)"), "stdout: {stdout}");
    assert!(
        stdout.contains("ETag/304:  2/2 revalidated (304 Not Modified) [refresh]"),
        "stdout: {stdout}"
    );
    assert!(
        stdout.contains("/api/backends/status: 200 -> 304 OK"),
        "stdout: {stdout}"
    );
    assert!(stdout.contains("cache=MISS"), "stdout: {stdout}");
    assert!(stdout.contains("/api/envs: 200 -> 304 OK"), "stdout: {stdout}");
    assert!(stdout.contains("-> 0 B"), "stdout: {stdout}");

    let seen = server.join().expect("join mock etag server");
    assert_eq!(seen.len(), 10);
    assert!(seen[1].0.starts_with("GET /api/backends/status HTTP/"));
    assert_eq!(seen[2].1.as_deref(), Some("W/\"backends-v1-abc\""));
    assert_eq!(seen[4].1.as_deref(), Some("W/\"envs-v1-xyz\""));
    assert!(seen[6].0.starts_with("GET /api/backends/status?refresh=true HTTP/"));
    assert!(seen[7].0.starts_with("GET /api/backends/status HTTP/"));
    assert_eq!(seen[7].1.as_deref(), Some("W/\"backends-v1-abc\""));
    assert_eq!(seen[9].1.as_deref(), Some("W/\"envs-v1-xyz\""));
}
