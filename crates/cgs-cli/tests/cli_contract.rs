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
        "--demo-cells",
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
        "--demo-cells",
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
        .skip(2)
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
    let table = cgs(&["raycast", "--demo-cells", "2000"]);
    let csv = cgs(&["raycast", "--demo-cells", "2000", "--csv"]);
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
        "--demo-cells",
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
        let out = cgs(&[&["raycast", "--demo-cells", "500"][..], &bad[..]].concat());
        assert_eq!(code(&out), 2, "{bad:?}: {}", text(&out.stderr));
    }
    for ok in [
        ["--snr", "1"],
        ["--snr", "10000"],
        ["-r", "300"],
        ["-r", "150000"],
    ] {
        let out = cgs(&[&["raycast", "--demo-cells", "500"][..], &ok[..]].concat());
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
    runs.push(vec!["maps", "--demo-cells", "2000", "--json"]);
    runs.push(vec!["camels", "--json"]);
    runs.push(vec!["voxelize", "--json"]);
    runs.push(vec!["toolkit", "grizli", "--json"]);
    for args in runs {
        let out = cgs(&args);
        assert_eq!(code(&out), 0, "{args:?}: {}", text(&out.stderr));
        serde_json::from_slice::<serde_json::Value>(&out.stdout)
            .unwrap_or_else(|e| panic!("{args:?}: stdout is not JSON: {e}"));
    }
}
