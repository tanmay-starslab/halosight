//! Exit-code, output-shape and edge-case contract of the `cgs` binary.

use std::process::{Command, Output};

fn cgs(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_cgs"))
        .args(args)
        .output()
        .unwrap_or_else(|e| panic!("run cgs {args:?}: {e}"))
}

fn code(out: &Output) -> i32 {
    out.status.code().expect("exit code")
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[test]
fn radial_stats_never_reports_zero_column_rays_as_log_n_zero() {
    let bins = "0,50,100,150,200,250,300,350,400";
    let base = [
        "radial-stats",
        "--snapshot", "demo-cgm", "--demo-cells",
        "20000",
        "--bins",
        bins,
        "--rays-per-bin",
        "16",
        "--ion",
        "OVI",
    ];
    let out = cgs(&[&base[..], &["--json"]].concat());
    assert_eq!(code(&out), 0, "{}", text(&out.stderr));
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).expect("json");
    let mut quantiles = 0;
    for bin in v["bins"].as_array().expect("bins") {
        for key in ["median_log_n", "p25_log_n", "p75_log_n"] {
            if let Some(x) = bin[key].as_f64() {
                quantiles += 1;
                assert!(x > 5.0, "placeholder log N {x} in {key}: {bin}");
            }
        }
    }
    assert!(quantiles > 0, "demo halo produced no finite quantiles: {v}");

    let table = text(&cgs(&base).stdout);
    for row in table.lines().skip(2) {
        let med = row.split_whitespace().nth(2).unwrap_or("");
        assert!(med == "---" || med.parse::<f64>().unwrap() > 5.0, "{row}");
        assert!(!row.contains("[0.00") && !row.contains(" 0.00]"), "{row}");
    }
}

#[test]
fn radial_stats_accepts_negative_threshold() {
    let out = cgs(&[
        "radial-stats",
        "--snapshot", "demo-cgm", "--demo-cells",
        "2000",
        "--threshold",
        "-5",
        "--json",
    ]);
    assert_eq!(code(&out), 0, "{}", text(&out.stderr));
}

/// Last five whitespace columns of each table row, keyed by ion label.
fn table_rows(stdout: &str) -> Vec<(String, Vec<String>)> {
    stdout
        .lines()
        .skip(4)
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let toks: Vec<&str> = l.split_whitespace().collect();
            let (label, cols) = toks.split_at(toks.len() - 5);
            (
                label.join(" "),
                cols.iter().map(|s| s.to_string()).collect(),
            )
        })
        .collect()
}

#[test]
fn raycast_table_and_csv_report_the_same_kinematics() {
    let table = cgs(&["raycast", "--snapshot", "demo-cgm", "--demo-cells", "2000"]);
    let csv = cgs(&["raycast", "--snapshot", "demo-cgm", "--demo-cells", "2000", "--csv"]);
    assert_eq!(code(&table), 0, "{}", text(&table.stderr));
    assert_eq!(code(&csv), 0, "{}", text(&csv.stderr));
    let rows = table_rows(&text(&table.stdout));
    let csv_text = text(&csv.stdout);
    let csv_rows: Vec<Vec<&str>> = csv_text
        .lines()
        .skip(1)
        .map(|l| l.split(',').collect())
        .collect();
    assert_eq!(rows.len(), csv_rows.len());
    for ((label, cols), c) in rows.iter().zip(&csv_rows) {
        assert_eq!(label, c[0]);
        // table: log N, EW [mA], v_cen, dv90; csv: log10_n_cm2, ew_ma, ..., v_centroid_kms, dv90_kms
        for (t, k) in [(1, 3), (2, 5), (3, 6)] {
            let a: f64 = cols[t].parse().unwrap();
            let b: f64 = c[k].parse().unwrap();
            assert!(
                (a - b).abs() <= 0.051,
                "{label} column {t}: table {a} vs csv {b}"
            );
        }
    }
}

#[test]
fn raycast_empty_sightline_warns_and_prints_no_placeholder_column() {
    let args = [
        "raycast",
        "--snapshot", "demo-cgm", "--demo-cells",
        "2000",
        "--origin",
        "5000,5000,5000",
    ];
    let out = cgs(&args);
    assert_eq!(code(&out), 0, "{}", text(&out.stderr));
    assert!(
        text(&out.stderr).contains("crosses no gas cells"),
        "{}",
        text(&out.stderr)
    );
    let stdout = text(&out.stdout);
    assert!(
        stdout.lines().next().unwrap().ends_with("log10(N_H) = ---"),
        "{stdout}"
    );
    for (label, cols) in table_rows(&stdout) {
        assert_eq!(cols[0], "---", "{label} printed log N {}", cols[0]);
    }
    let csv = text(&cgs(&[&args[..], &["--csv"]].concat()).stdout);
    for line in csv.lines().skip(1) {
        let f: Vec<&str> = line.split(',').collect();
        assert_eq!((f[2], f[7]), ("", ""), "log N and log N_AOD must be blank: {line}");
    }
}

#[test]
fn raycast_rejects_snr_and_resolving_power_outside_the_synthesis_range() {
    for bad in [
        ["--snr", "0.5"],
        ["--snr", "1e5"],
        ["-r", "0.001"],
        ["-r", "200000"],
        ["-r", "100"],
    ] {
        let out = cgs(&[&["raycast", "--snapshot", "demo-cgm", "--demo-cells", "500"][..], &bad[..]].concat());
        assert_eq!(code(&out), 2, "{bad:?}: {}", text(&out.stderr));
    }
    for ok in [
        ["--snr", "1"],
        ["--snr", "10000"],
        ["-r", "300"],
        ["-r", "150000"],
    ] {
        let out = cgs(&[&["raycast", "--snapshot", "demo-cgm", "--demo-cells", "500"][..], &ok[..]].concat());
        assert_eq!(code(&out), 0, "{ok:?}: {}", text(&out.stderr));
    }
}

#[test]
fn json_mode_errors_use_the_envelope_and_usage_exit_code() {
    for args in [
        &["raycast", "--json", "--snr", "0.01"][..],
        &["raycast", "--json", "--length", "abc"][..],
    ] {
        let out = cgs(args);
        assert_eq!(code(&out), 2, "{args:?}");
        let env: serde_json::Value = serde_json::from_slice(&out.stderr).unwrap_or_else(|e| {
            panic!("{args:?}: stderr is not JSON ({e}): {}", text(&out.stderr))
        });
        assert_eq!(env["ok"], false);
        assert_eq!(env["exit_code"], 2);
    }
}

#[test]
fn toolkit_request_errors_exit_2_on_every_dispatch_path() {
    for args in [
        &["grizli", "--z-min", "5", "--z-max", "1"][..],
        &["halox", "--n-mass-bins", "3"][..],
        &["toolkit", "grizli", "--payload", r#"{"z_min":5,"z_max":1}"#][..],
    ] {
        let out = cgs(args);
        assert_eq!(code(&out), 2, "{args:?}: {}", text(&out.stderr));
    }
}

#[test]
fn negative_values_parse_without_equals_sign() {
    for args in [
        &["dsps", "--lg-z-solar", "-0.5", "--json"][..],
        &["dsps", "--lg-q-drop", "-2", "--json"][..],
        &["dsps", "--lg-eps-ms", "-0.3", "--json"][..],
    ] {
        let out = cgs(args);
        assert_eq!(code(&out), 0, "{args:?}: {}", text(&out.stderr));
    }
    // The angle now reaches the toolkit, whose own range check ([0, 360]) answers.
    let out = cgs(&["grizli", "--pa", "-45,45", "--json"]);
    assert_eq!(code(&out), 2);
    assert!(
        text(&out.stderr).contains("position_angles_deg"),
        "{}",
        text(&out.stderr)
    );
}

#[test]
fn every_untested_subcommand_runs_with_defaults_and_emits_json() {
    let toolkits = [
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
    let mut runs: Vec<Vec<&str>> = toolkits.iter().map(|t| vec![*t, "--json"]).collect();
    runs.push(vec!["maps", "--snapshot", "demo-cgm", "--demo-cells", "2000", "--json"]);
    runs.push(vec!["camels", "--json"]);
    runs.push(vec!["voxelize", "--snapshot", "demo-cgm", "--json"]);
    runs.push(vec!["toolkit", "grizli", "--json"]);
    for args in runs {
        let out = cgs(&args);
        assert_eq!(code(&out), 0, "{args:?}: {}", text(&out.stderr));
        serde_json::from_slice::<serde_json::Value>(&out.stdout)
            .unwrap_or_else(|e| panic!("{args:?}: stdout is not JSON: {e}"));
    }
}

#[test]
fn toolkit_payload_rejects_unknown_keys_with_exit_2() {
    let out = cgs(&["toolkit", "grizli", "--payload", r#"{"zmin":1.0}"#]);
    assert_eq!(code(&out), 2, "{}", text(&out.stderr));
    let err = text(&out.stderr);
    assert!(err.contains("zmin") && err.contains("grizli"), "{err}");

    let out_json = cgs(&[
        "toolkit",
        "grizli",
        "--payload",
        r#"{"zmin":1.0}"#,
        "--json",
    ]);
    assert_eq!(code(&out_json), 2, "{}", text(&out_json.stderr));
    let env: serde_json::Value =
        serde_json::from_slice(&out_json.stderr).expect("json error envelope");
    assert_eq!(env["ok"], false);
    assert_eq!(env["exit_code"], 2);
}

#[test]
fn maps_text_mode_prints_min_max_and_writes_out_fits() {
    let tmp = std::env::temp_dir().join(format!(
        "cgs-cli-maps-contract-{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&tmp);
    let fits_path = tmp.join("map.fits");

    let out = cgs(&[
        "maps",
        "--snapshot", "demo-cgm", "--demo-cells",
        "500",
        "--model",
        "c23-fg20",
        "--half-extent-kpc",
        "150",
        "--depth-fac",
        "1.5",
        "--scale",
        "CGM",
        "--right",
        "1,0,0",
        "--up",
        "0,1,0",
        "--los",
        "0,0,1",
        "--out",
        fits_path.to_str().unwrap(),
    ]);
    assert_eq!(code(&out), 0, "{}", text(&out.stderr));
    let stdout = text(&out.stdout);
    assert!(stdout.contains("model=c23-fg20"), "{stdout}");
    assert!(stdout.contains("min=") && stdout.contains("max="), "{stdout}");
    assert!(stdout.contains("Wrote:"), "{stdout}");
    let fits_bytes = std::fs::read(&fits_path).expect("read fits output");
    assert!(fits_bytes.starts_with(b"SIMPLE  =                    T"));

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn raycast_empty_sightline_json_nulls_zero_column_and_hubble_flow_flag_works() {
    let empty = cgs(&[
        "raycast",
        "--snapshot", "demo-cgm", "--demo-cells",
        "500",
        "--origin",
        "5000,5000,5000",
        "--json",
    ]);
    assert_eq!(code(&empty), 0, "{}", text(&empty.stderr));
    let v: serde_json::Value = serde_json::from_slice(&empty.stdout).expect("raycast json");
    for sp in v["spectra"].as_array().expect("spectra") {
        assert!(sp["log10_n_cm2"].is_null(), "expected null log10_n_cm2: {sp}");
    }
    for kin in v["kinematics"].as_array().expect("kinematics") {
        assert!(kin["log_n_aod"].is_null(), "expected null log_n_aod: {kin}");
    }
    for col in v["column_densities_cm2"].as_array().expect("column_densities_cm2") {
        assert_eq!(col.as_f64(), Some(0.0));
    }

    let no_hf = cgs(&[
        "raycast",
        "--snapshot", "demo-cgm", "--demo-cells",
        "2000",
        "--origin",
        "25,0,0",
        "--length",
        "400",
        "--num-samples",
        "256",
        "--json",
    ]);
    let with_hf = cgs(&[
        "raycast",
        "--snapshot", "demo-cgm", "--demo-cells",
        "2000",
        "--origin",
        "25,0,0",
        "--length",
        "400",
        "--num-samples",
        "256",
        "--hubble-flow",
        "--json",
    ]);
    assert_eq!(code(&no_hf), 0, "{}", text(&no_hf.stderr));
    assert_eq!(code(&with_hf), 0, "{}", text(&with_hf.stderr));
    let j0: serde_json::Value = serde_json::from_slice(&no_hf.stdout).expect("no_hf json");
    let j1: serde_json::Value = serde_json::from_slice(&with_hf.stdout).expect("with_hf json");
    let v0 = j0["kinematics"][0]["v_centroid_kms"].as_f64().unwrap();
    let v1 = j1["kinematics"][0]["v_centroid_kms"].as_f64().unwrap();
    assert!(
        (v1 - v0).abs() > 0.2,
        "expected --hubble-flow to shift HI v_centroid_kms: {v0} vs {v1}"
    );
}

#[test]
fn cgs_cache_dir_is_honored_by_non_serve_subcommands() {
    let base = std::env::temp_dir().join(format!(
        "cgs-cli-cache-dir-contract-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&base);
    let cache_dir = base.join("cache");
    std::fs::create_dir_all(&cache_dir).expect("create cache dir");
    std::fs::write(
        cache_dir.join("backends_modes.json"),
        r#"{"modes":{"pyneb":"preview"}}"#,
    )
    .expect("write backends_modes.json");

    let out = Command::new(env!("CARGO_BIN_EXE_cgs"))
        .args(["backends", "--json"])
        .env("CGS_CACHE_DIR", &cache_dir)
        .env("HOME", "/nonexistent-home-for-cgs-cache-test")
        .env_remove("XDG_CACHE_HOME")
        .output()
        .expect("run cgs backends");
    assert_eq!(code(&out), 0, "{}", text(&out.stderr));
    let body: serde_json::Value =
        serde_json::from_slice(&out.stdout).expect("backends json");
    assert_eq!(
        body["modes"]["pyneb"], "preview",
        "expected CGS_CACHE_DIR modes to be loaded: {body}"
    );

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn serve_warns_on_missing_ui_dir_and_non_loopback_without_token_and_names_bind_addr() {
    let listener = std::net::TcpListener::bind("0.0.0.0:0").expect("bind ephemeral port");
    let port = listener.local_addr().expect("local addr").port();

    let tmp_cache = std::env::temp_dir().join(format!(
        "cgs-cli-serve-warn-contract-{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&tmp_cache);

    let out = Command::new(env!("CARGO_BIN_EXE_cgs"))
        .args([
            "serve",
            "--host",
            "0.0.0.0",
            "--port",
            &port.to_string(),
            "--ui-dir",
            "/nonexistent-cgs-ui-dir-contract",
            "--cache-dir",
            tmp_cache.to_str().unwrap(),
        ])
        .env_remove("CGS_AUTH_TOKEN")
        .output()
        .expect("run cgs serve");

    drop(listener);
    let _ = std::fs::remove_dir_all(&tmp_cache);

    assert_eq!(code(&out), 1, "{}", text(&out.stderr));
    let stderr = text(&out.stderr);
    assert!(stderr.contains("--ui-dir"), "missing ui-dir warning: {stderr}");
    assert!(stderr.contains("CGS_AUTH_TOKEN"), "missing auth token warning: {stderr}");
    assert!(
        stderr.contains(&format!("0.0.0.0:{port}")),
        "bind error should name address 0.0.0.0:{port}: {stderr}"
    );
}

#[test]
fn cli_two_point_raycast_fits_exports_and_envs_labs_contract() {
    let base = std::env::temp_dir().join(format!("cgs-cli-parity-contract-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).expect("create temp dir");

    // 1. Two-point raycast + 1D FITS spectrum export + honest engine provenance
    let spec_fits = base.join("ovi_spec.fits");
    let ray_out = cgs(&[
        "raycast",
        "--snapshot", "demo-cgm", "--demo-cells",
        "512",
        "--p0",
        "-25,0,-100",
        "--p1",
        "25,0,100",
        "--export-ion",
        "OVI",
        "--out",
        spec_fits.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(code(&ray_out), 0, "{}", text(&ray_out.stderr));
    let ray_json: serde_json::Value = serde_json::from_slice(&ray_out.stdout).expect("ray json");
    assert_eq!(ray_json["engine"]["kind"], "builtin");
    assert_eq!(ray_json["ray"]["p0_kpc"], serde_json::json!([-25.0, 0.0, -100.0]));
    assert_eq!(ray_json["ray"]["p1_kpc"], serde_json::json!([25.0, 0.0, 100.0]));
    let spec_bytes = std::fs::read(&spec_fits).expect("read spectrum fits");
    assert!(spec_bytes.starts_with(b"SIMPLE  =                    T"));

    // 2. 2D FITS 4.0 WCS export (--fits-2d) & 3D FITS cube export (voxelize --out)
    let map_fits = base.join("map2d.fits");
    let map_out = cgs(&[
        "maps",
        "--snapshot", "demo-cgm", "--demo-cells",
        "512",
        "--n-pix",
        "16",
        "--fits-2d",
        "--ra-deg",
        "180.0",
        "--dec-deg",
        "25.0",
        "--out",
        map_fits.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(code(&map_out), 0, "{}", text(&map_out.stderr));
    let map_bytes = std::fs::read(&map_fits).expect("read 2d fits");
    assert!(map_bytes.starts_with(b"SIMPLE  =                    T"));
    let map_hdr = String::from_utf8_lossy(&map_bytes[..2880]);
    assert!(map_hdr.contains("X-KPC"), "expected physical kpc WCS: {map_hdr}");
    assert!(
        map_hdr.contains("POST /api/export/fits-2d"),
        "expected /api/export/fits-2d provenance: {map_hdr}"
    );

    let cube_fits = base.join("cube.fits");
    let vox_out = cgs(&[
        "voxelize",
        "--snapshot", "demo-cgm", "--demo-cells",
        "512",
        "--resolution",
        "16",
        "--out",
        cube_fits.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(code(&vox_out), 0, "{}", text(&vox_out.stderr));
    let cube_bytes = std::fs::read(&cube_fits).expect("read 3d fits");
    assert!(cube_bytes.starts_with(b"SIMPLE  =                    T"));
    let cube_hdr = String::from_utf8_lossy(&cube_bytes[..2880]);
    assert!(cube_hdr.contains("NAXIS   =                    3"), "expected 3D FITS: {cube_hdr}");

    // 3. Managed envs status & real-tool labs list / inspect
    let envs_out = cgs(&["envs", "status", "--json"]);
    assert_eq!(code(&envs_out), 0, "{}", text(&envs_out.stderr));
    let envs_json: serde_json::Value = serde_json::from_slice(&envs_out.stdout).expect("envs json");
    assert!(envs_json["groups"].as_array().is_some_and(|g| !g.is_empty()));

    let labs_out = cgs(&["labs", "list", "--json"]);
    assert_eq!(code(&labs_out), 0, "{}", text(&labs_out.stderr));
    let labs_json: serde_json::Value = serde_json::from_slice(&labs_out.stdout).expect("labs json");
    assert!(labs_json["labs"].as_array().is_some_and(|l| l.iter().any(|x| x["id"] == "pyneb")));

    let pyneb_out = cgs(&["labs", "inspect", "pyneb", "--json"]);
    assert_eq!(code(&pyneb_out), 0, "{}", text(&pyneb_out.stderr));
    let pyneb_json: serde_json::Value =
        serde_json::from_slice(&pyneb_out.stdout).expect("pyneb inspect json");
    assert_eq!(pyneb_json["manifest"]["id"], "pyneb");
    assert!(pyneb_json["engine"]["available"].is_boolean());

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn thor_cli_subflags_status_python_preset_line_infall_and_errors() {
    let st = cgs(&["thor", "--status", "--json"]);
    assert_eq!(code(&st), 0, "{}", text(&st.stderr));
    let st_json: serde_json::Value = serde_json::from_slice(&st.stdout).expect("thor status json");
    assert_eq!(st_json["toolkit_id"], "thor");
    assert_eq!(st_json["native_available"], true);

    let py = cgs(&["thor", "--python"]);
    assert_eq!(code(&py), 0, "{}", text(&py.stderr));
    assert!(text(&py.stdout).contains("THOR_CONFIG"));

    let preset = cgs(&["thor", "--preset", "mgii_galactic_wind", "--photons", "200", "--json"]);
    assert_eq!(code(&preset), 0, "{}", text(&preset.stderr));
    let preset_json: serde_json::Value = serde_json::from_slice(&preset.stdout).expect("preset json");
    assert_eq!(preset_json["preset_id"], "mgii_galactic_wind");
    assert_eq!(preset_json["line"], "mgii");

    let custom = cgs(&[
        "thor",
        "--line",
        "civ",
        "--v-exp",
        "-150",
        "--no-core-skipping",
        "--photons",
        "200",
        "--json",
    ]);
    assert_eq!(code(&custom), 0, "{}", text(&custom.stderr));
    let custom_json: serde_json::Value = serde_json::from_slice(&custom.stdout).expect("custom json");
    assert_eq!(custom_json["line"], "civ");
    assert_eq!(custom_json["request"]["core_skipping"], false);
    assert!((custom_json["request"]["v_exp_kms"].as_f64().unwrap() - (-150.0)).abs() < 1e-6);

    let bad = cgs(&["thor", "--line", "not_a_real_line"]);
    assert_ne!(code(&bad), 0, "invalid --line must fail");
}

#[test]
fn powderday_cli_subflags_status_and_invalid_preset() {
    // 1. --status --json
    let st_out = cgs(&["powderday", "--status", "--json"]);
    assert_eq!(code(&st_out), 0, "{}", text(&st_out.stderr));
    let st_json: serde_json::Value =
        serde_json::from_slice(&st_out.stdout).expect("powderday status json");
    assert_eq!(st_json["native_available"], true);
    assert!(st_json["install_command"]
        .as_str()
        .unwrap_or("")
        .contains("powderday"));

    // 2. Full sub-flag parameterization
    let run_out = cgs(&[
        "powderday",
        "--preset",
        "tng50_starburst_z2",
        "--log10-mstar",
        "10.7",
        "--sfr",
        "85.0",
        "--metallicity",
        "0.8",
        "--dtm",
        "0.42",
        "--inclination",
        "60.0",
        "--dust-law",
        "calzetti",
        "--firefly-snr",
        "35.0",
        "--json",
    ]);
    assert_eq!(code(&run_out), 0, "{}", text(&run_out.stderr));
    let run_json: serde_json::Value =
        serde_json::from_slice(&run_out.stdout).expect("powderday run json");
    assert_eq!(run_json["preset_id"], "tng50_starburst_z2");
    assert_eq!(run_json["dust_law"], "calzetti");
    assert!((run_json["inclination_deg"].as_f64().unwrap() - 60.0).abs() < 1e-6);

    // 3. Invalid preset returns non-zero exit code
    let bad_out = cgs(&["powderday", "--preset", "nonexistent_preset_xyz", "--json"]);
    assert_ne!(code(&bad_out), 0, "expected invalid preset to fail");
}

#[test]
fn raycast_json_reports_hi_model_and_source() {
    let out_default = cgs(&["raycast", "--snapshot", "demo-cgm", "--demo-cells", "2000", "--json"]);
    assert_eq!(code(&out_default), 0, "{}", text(&out_default.stderr));
    let j_default: serde_json::Value =
        serde_json::from_slice(&out_default.stdout).expect("raycast json");
    assert_eq!(j_default["hi_model"], "snapshot");
    assert_eq!(j_default["hi_source"], "cloudy_table");
    assert_eq!(j_default["abundance_source"], "solar_scaled_Z");

    let out_cloudy = cgs(&[
        "raycast",
        "--snapshot", "demo-cgm", "--demo-cells",
        "2000",
        "--hi-model",
        "cloudy",
        "--json",
    ]);
    assert_eq!(code(&out_cloudy), 0, "{}", text(&out_cloudy.stderr));
    let j_cloudy: serde_json::Value =
        serde_json::from_slice(&out_cloudy.stdout).expect("raycast cloudy json");
    assert_eq!(j_cloudy["hi_model"], "cloudy");
    assert_eq!(j_cloudy["hi_source"], "cloudy_table");

    let out_bad = cgs(&["raycast", "--hi-model", "invalid", "--json"]);
    assert_ne!(code(&out_bad), 0, "invalid --hi-model must fail");
}

#[test]
fn survey_cast_and_absorber_catalog_json_csv_and_export_contract() {
    let base = std::env::temp_dir().join(format!(
        "cgs-cli-survey-contract-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).expect("create temp dir");

    // 1. Monte Carlo sightline survey with --model c23-fg20 + --out CSV + --json
    let survey_csv = base.join("survey.csv");
    let out = cgs(&[
        "survey",
        "--snapshot", "demo-cgm", "--demo-cells",
        "512",
        "--n-rays",
        "6",
        "--b-min",
        "10",
        "--b-max",
        "120",
        "--seed",
        "7",
        "--model",
        "c23-fg20",
        "--out",
        survey_csv.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(code(&out), 0, "{}", text(&out.stderr));
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).expect("survey json");
    assert_eq!(v["n_rays"], 6);
    assert_eq!(v["model"], "c23-fg20");
    assert_eq!(v["engine"]["kind"], "builtin");
    assert_eq!(v["exported"]["format"], "CSV");
    let csv_body = std::fs::read_to_string(&survey_csv).expect("read survey csv");
    assert!(csv_body.starts_with("id,orientation,b_kpc,"), "{csv_body}");
    assert_eq!(csv_body.lines().count(), 7);

    // 2. SPICE absorber catalog (--absorbers --ions HI,OVI --json + --csv)
    let abs_out = cgs(&[
        "survey",
        "--snapshot", "demo-cgm", "--demo-cells",
        "512",
        "--n-rays",
        "6",
        "--seed",
        "7",
        "--absorbers",
        "--ions",
        "HI,OVI",
        "--radial-bins",
        "3",
        "--json",
    ]);
    assert_eq!(code(&abs_out), 0, "{}", text(&abs_out.stderr));
    let av: serde_json::Value = serde_json::from_slice(&abs_out.stdout).expect("absorbers json");
    assert_eq!(av["engine"]["kind"], "builtin");
    assert!(av["catalog"].is_array());

    let abs_csv = cgs(&[
        "survey",
        "--snapshot", "demo-cgm", "--demo-cells",
        "512",
        "--n-rays",
        "4",
        "--absorbers",
        "--ions",
        "HI",
        "--csv",
    ]);
    assert_eq!(code(&abs_csv), 0, "{}", text(&abs_csv.stderr));
    assert!(text(&abs_csv.stdout).contains("ion"), "{}", text(&abs_csv.stdout));

    // 3. Invalid bounds exit with usage code 2 and JSON envelope
    let bad = cgs(&[
        "survey",
        "--snapshot", "demo-cgm", "--demo-cells",
        "256",
        "--b-min",
        "100",
        "--b-max",
        "50",
        "--json",
    ]);
    assert_eq!(code(&bad), 2, "{}", text(&bad.stderr));
    let env: serde_json::Value = serde_json::from_slice(&bad.stderr).expect("error envelope");
    assert_eq!(env["ok"], false);
    assert_eq!(env["exit_code"], 2);

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn inspect_real_cgs_snap_and_missing_file_contract() {
    let base = std::env::temp_dir().join(format!(
        "cgs-cli-inspect-contract-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).expect("create temp dir");

    let snap = cgs_core::GasSnapshot::generate_synthetic_cgm(256, 42);
    let snap_path = base.join("halo.cgs-snap");
    std::fs::write(&snap_path, snap.to_cgs1_bytes().expect("cgs1 bytes")).expect("write snap");

    let out = cgs(&["inspect", snap_path.to_str().unwrap(), "--json"]);
    assert_eq!(code(&out), 0, "{}", text(&out.stderr));
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).expect("inspect json");
    assert!(v.is_object(), "expected JSON object: {v}");

    let txt = cgs(&["inspect", snap_path.to_str().unwrap()]);
    assert_eq!(code(&txt), 0, "{}", text(&txt.stderr));
    assert!(text(&txt.stdout).contains("Snapshot:"), "{}", text(&txt.stdout));

    let missing = cgs(&["inspect", "/nonexistent/halosight-missing.cgs-snap", "--json"]);
    assert_eq!(code(&missing), 1, "{}", text(&missing.stderr));
    let env: serde_json::Value = serde_json::from_slice(&missing.stderr).expect("error envelope");
    assert_eq!(env["ok"], false);
    assert_eq!(env["exit_code"], 1);

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn voxelize_full_fields_raycast_model_absorbers_maps_exported_backends_mode_and_toolkit_upstream() {
    let base = std::env::temp_dir().join(format!(
        "cgs-cli-full-parity-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).expect("create temp dir");

    // 1. Voxelize ion field (OVI) with --model c23-fg20, --center, --out FITS, --json
    let cube_fits = base.join("ovi_cube.fits");
    let vox = cgs(&[
        "voxelize",
        "--snapshot", "demo-cgm", "--demo-cells",
        "512",
        "--field",
        "OVI",
        "--model",
        "c23-fg20",
        "--center",
        "10,-5,2",
        "--resolution",
        "16",
        "--out",
        cube_fits.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(code(&vox), 0, "{}", text(&vox.stderr));
    let vj: serde_json::Value = serde_json::from_slice(&vox.stdout).expect("vox json");
    assert_eq!(vj["field"], "OVI");
    assert_eq!(vj["model"], "c23-fg20");
    assert_eq!(vj["center_kpc"], serde_json::json!([10.0, -5.0, 2.0]));
    assert_eq!(vj["exported"]["format"], "FITS 4.0 WCS (3D)");
    assert!(std::fs::read(&cube_fits)
        .expect("read fits")
        .starts_with(b"SIMPLE  =                    T"));

    // Also test Mach field
    let vox_mach = cgs(&[
        "voxelize",
        "--snapshot", "demo-cgm", "--demo-cells",
        "256",
        "--field",
        "Mach",
        "--resolution",
        "16",
        "--json",
    ]);
    assert_eq!(code(&vox_mach), 0, "{}", text(&vox_mach.stderr));
    let vmj: serde_json::Value = serde_json::from_slice(&vox_mach.stdout).expect("mach json");
    assert_eq!(vmj["field"], "Mach");

    // 2. Raycast with --model c23-fg20 and --absorbers
    let rc = cgs(&[
        "raycast",
        "--snapshot", "demo-cgm", "--demo-cells",
        "512",
        "--model",
        "c23-fg20",
        "--absorbers",
        "--json",
    ]);
    assert_eq!(code(&rc), 0, "{}", text(&rc.stderr));
    let rcj: serde_json::Value = serde_json::from_slice(&rc.stdout).expect("raycast json");
    assert_eq!(rcj["model"], "c23-fg20");
    assert!(rcj["absorbers"].is_array());

    // Radial-stats with --model c23-fg20
    let rs = cgs(&[
        "radial-stats",
        "--snapshot", "demo-cgm", "--demo-cells",
        "512",
        "--rays-per-bin",
        "2",
        "--bins",
        "0,100,200",
        "--model",
        "c23-fg20",
        "--json",
    ]);
    assert_eq!(code(&rs), 0, "{}", text(&rs.stderr));

    // 3. Maps --out --json reports exported metadata
    let map_json_out = base.join("map.json");
    let mp = cgs(&[
        "maps",
        "--snapshot", "demo-cgm", "--demo-cells",
        "256",
        "--n-pix",
        "16",
        "--out",
        map_json_out.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(code(&mp), 0, "{}", text(&mp.stderr));
    let mpj: serde_json::Value = serde_json::from_slice(&mp.stdout).expect("maps json");
    assert_eq!(mpj["exported"]["format"], "JSON");

    // 4. Backends --set and --reset persist in isolated CGS_CACHE_DIR
    let cache_dir = base.join("cache");
    std::fs::create_dir_all(&cache_dir).expect("cache dir");
    let set_out = Command::new(env!("CARGO_BIN_EXE_cgs"))
        .args(["backends", "--set", "pyneb=preview", "--json"])
        .env("CGS_CACHE_DIR", &cache_dir)
        .output()
        .expect("backends --set");
    assert_eq!(code(&set_out), 0, "{}", text(&set_out.stderr));
    let sj: serde_json::Value = serde_json::from_slice(&set_out.stdout).expect("set json");
    assert_eq!(sj["ok"], true);
    assert_eq!(sj["modes"]["pyneb"], "preview");

    let reset_out = Command::new(env!("CARGO_BIN_EXE_cgs"))
        .args(["backends", "--reset", "--json"])
        .env("CGS_CACHE_DIR", &cache_dir)
        .output()
        .expect("backends --reset");
    assert_eq!(code(&reset_out), 0, "{}", text(&reset_out.stderr));
    let rj: serde_json::Value = serde_json::from_slice(&reset_out.stdout).expect("reset json");
    assert_eq!(rj["ok"], true);
    assert!(rj["modes"].as_object().is_some_and(|m| m.is_empty()));

    // 5. Toolkit list --json exposes upstream_toolkits, and unsupported --upstream exits 2
    let tlist = cgs(&["toolkit", "list", "--json"]);
    assert_eq!(code(&tlist), 0, "{}", text(&tlist.stderr));
    let tlj: serde_json::Value = serde_json::from_slice(&tlist.stdout).expect("toolkit list json");
    assert!(tlj["upstream_toolkits"]
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v == "pyigm")));

    let bad_up = cgs(&["toolkit", "grizli", "--upstream", "--json"]);
    assert_eq!(code(&bad_up), 2, "{}", text(&bad_up.stderr));
    let bue: serde_json::Value = serde_json::from_slice(&bad_up.stderr).expect("error envelope");
    assert_eq!(bue["ok"], false);
    assert_eq!(bue["exit_code"], 2);

    let _ = std::fs::remove_dir_all(&base);
}

/// No command makes gas up for a snapshot that was not named, and a missing file is named in plain words.
#[test]
fn a_snapshot_must_be_named() {
    for command in ["raycast", "radial-stats", "maps", "voxelize", "survey"] {
        let out = cgs(&[command, "--json"]);
        assert_eq!(code(&out), 2, "{command}: {}", text(&out.stderr));
        assert!(text(&out.stderr).contains("--snapshot FILE"), "{command}: {}", text(&out.stderr));
        assert!(out.stdout.is_empty(), "{command}");
    }
    let out = cgs(&["maps", "--scale", "icm", "--json"]);
    assert_eq!(code(&out), 2, "a scale is no request for the demo of that scale");

    let out = cgs(&["raycast", "--snapshot", "no_such_folder/gone.npz"]);
    let err = text(&out.stderr);
    assert_ne!(code(&out), 0);
    assert!(err.contains("gone.npz' was not found") && !err.contains("os error"), "{err}");

    let out = cgs(&["raycast", "--snapshot", "demo-cgm", "--demo-cells", "500", "--json"]);
    assert_eq!(code(&out), 0);
    assert!(text(&out.stderr).contains("is demo gas, not a simulation"), "{}", text(&out.stderr));
}

/// Rates estimated from gas density are called that on the screen and in every file the command writes.
#[test]
fn an_estimated_star_formation_rate_is_named_in_the_output() {
    let says = |bytes: &[u8]| String::from_utf8_lossy(bytes).contains(cgs_core::SFR_ESTIMATE);
    for estimated in [false, true] {
        let mut snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(500)).unwrap();
        snap.meta.format = cgs_core::SimFormat::ArepoTng;
        if estimated {
            snap.sfr_msun_yr.clear();
        }
        let base = std::env::temp_dir().join(format!("cgs-sfr-{estimated}-{}", std::process::id()));
        let path = base.with_extension("cgs-snap");
        std::fs::write(&path, snap.to_cgs1_bytes().unwrap()).unwrap();
        for (command, exts) in [("maps", &["csv", "fits", "json"][..]), ("voxelize", &["fits", "json"][..])] {
            for ext in exts {
                let file = base.with_extension(ext);
                let size = if command == "maps" { "--n-pix" } else { "--resolution" };
                let out = cgs(&[command, "--snapshot", path.to_str().unwrap(), "--field", "SFR", size, "16", "--out", file.to_str().unwrap()]);
                assert_eq!(code(&out), 0, "{command} {ext}: {}", text(&out.stderr));
                assert_eq!(says(&out.stdout), estimated, "{command} on the screen");
                assert_eq!(says(&std::fs::read(&file).unwrap()), estimated, "{command} {ext}");
                let _ = std::fs::remove_file(&file);
            }
        }
        let _ = std::fs::remove_file(&path);
    }
}

/// A cube of stars or of the magnetic field of a file that holds neither is an error, not a cube of gas.
#[test]
fn voxelize_refuses_what_the_file_does_not_hold() {
    let mut snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(500)).unwrap();
    snap.meta.format = cgs_core::SimFormat::ArepoTng;
    snap.stars = None;
    (snap.bx_ug, snap.by_ug, snap.bz_ug) = (Vec::new(), Vec::new(), Vec::new());
    let path = std::env::temp_dir().join(format!("cgs-gas-only-{}.cgs-snap", std::process::id()));
    std::fs::write(&path, snap.to_cgs1_bytes().unwrap()).unwrap();
    for (field, want) in [("nH", 0), ("stars", 2), ("Bmag", 2)] {
        let out = cgs(&["voxelize", "--snapshot", path.to_str().unwrap(), "--field", field, "--resolution", "16", "--json"]);
        assert_eq!(code(&out), want, "{field}: {}", text(&out.stderr));
    }
    let _ = std::fs::remove_file(&path);
}
