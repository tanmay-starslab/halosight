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
fn test_cli_raycast_and_survey_salsa_compat_and_hi_model_flags() {
    // 1. Raycast with --hi-model cloudy and --salsa-compat (implies absorber extraction)
    let rc_compat = Command::new(cgs_bin())
        .args([
            "raycast",
            "--demo-cells",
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
            "--demo-cells",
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
            "--demo-cells",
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
            "--demo-cells",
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
            "--demo-cells",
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
            "--demo-cells",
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
