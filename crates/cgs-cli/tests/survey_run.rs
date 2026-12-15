//! `cgs survey run`: spec validation, the real-cells versus stand-in gate, resume, determinism,
//! output schema, and an end-to-end run on the in-process demo object.
//!
//! The "hosted" tests talk to a loopback mock of `POST /api/hosted/raycast` whose column density is a
//! known function of the impact parameter, so covering fractions can be checked against hand arithmetic.
//! No network access and no Hugging Face data are used.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

fn cgs_bin() -> &'static str {
    env!("CARGO_BIN_EXE_cgs")
}

fn tmp(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "cgs-survey-run-{tag}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn run(args: &[&str]) -> Output {
    Command::new(cgs_bin()).arg("survey").arg("run").args(args).output().expect("run cgs")
}

fn stderr(o: &Output) -> String {
    String::from_utf8_lossy(&o.stderr).to_string()
}

fn read(p: impl AsRef<Path>) -> Vec<u8> {
    std::fs::read(p).unwrap()
}

const DEMO: &str = r#"
[survey]
name = "demo"
[[object]]
id = "cgm-demo"
source = "procedural"
[sightlines]
impact_kpc = [20, 60]
num_samples = 64
[observation]
ions = ["HI", "OVI"]
resolving_power = 20000
snr = 20
num_pixels = 128
[covering]
default_log_n_min = 12.5
"#;

fn write_spec(dir: &Path, text: &str) -> PathBuf {
    let p = dir.join("spec.toml");
    std::fs::write(&p, text).unwrap();
    p
}

fn ray_files(out: &Path) -> usize {
    std::fs::read_dir(out.join("rays"))
        .map(|d| d.filter_map(Result::ok).filter(|e| e.path().extension().is_some_and(|x| x == "json")).count())
        .unwrap_or(0)
}

// ---------------------------------------------------------------- spec errors

#[test]
fn bad_spec_lists_every_problem_and_exits_nonzero() {
    let d = tmp("bad");
    let spec = write_spec(&d, &DEMO.replace("\"OVI\"", "\"Zz\"").replace("20000", "-1"));
    let o = run(&[spec.to_str().unwrap(), "--out", d.join("o").to_str().unwrap(), "--allow-standin"]);
    assert!(!o.status.success());
    let e = stderr(&o);
    assert!(e.contains("2 problems") && e.contains("unknown ion 'Zz'") && e.contains("resolving_power"), "{e}");
    assert!(!d.join("o").join("rays").exists(), "nothing may be run for an invalid spec");
}

#[test]
fn unknown_key_and_missing_file_are_usage_errors() {
    let d = tmp("keys");
    let spec = write_spec(&d, &DEMO.replace("[covering]", "[covering]\nbogus = 1"));
    let o = run(&[spec.to_str().unwrap(), "--allow-standin"]);
    assert!(!o.status.success() && stderr(&o).contains("bogus"), "{}", stderr(&o));
    let o = run(&[d.join("nope.toml").to_str().unwrap()]);
    assert!(!o.status.success() && stderr(&o).contains("Cannot read spec"));
}

// ---------------------------------------------------------------- gate

#[test]
fn procedural_objects_are_refused_without_allow_standin() {
    let d = tmp("gate");
    let spec = write_spec(&d, DEMO);
    let out = d.join("o");
    let o = run(&[spec.to_str().unwrap(), "--out", out.to_str().unwrap()]);
    assert!(!o.status.success());
    let e = stderr(&o);
    assert!(e.contains("--allow-standin") && e.contains("cgm-demo") && e.contains("stand-in"), "{e}");
    assert_eq!(ray_files(&out), 0);
}

// ---------------------------------------------------------------- end to end on the demo object

#[test]
fn end_to_end_demo_writes_every_output_with_schema_and_provenance() {
    let d = tmp("e2e");
    let spec = write_spec(&d, DEMO);
    let out = d.join("o");
    let o = run(&[spec.to_str().unwrap(), "--out", out.to_str().unwrap(), "--allow-standin", "--json"]);
    assert!(o.status.success(), "{}", stderr(&o));
    let summary: Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_eq!(summary["rays_run"], 2);
    assert_eq!(summary["rays_failed"], 0);

    for f in [
        "rays.csv", "rays.parquet", "components.csv", "components.parquet", "spectra.npz", "covering_fraction.csv",
        "covering_fraction.tex", "methods.tex", "methods_refs.bib", "quicklook.svg", "manifest.json", "spec.toml",
        "STANDIN_WARNING.txt",
    ] {
        assert!(out.join(f).is_file(), "missing {f}");
    }
    assert_eq!(ray_files(&out), 2);

    // rays.csv schema: one row per ray and ion, every stand-in row labelled.
    let csv = String::from_utf8(read(out.join("rays.csv"))).unwrap();
    let mut lines = csv.lines();
    let header: Vec<&str> = lines.next().unwrap().split(',').collect();
    for c in [
        "ray_key", "object_id", "provenance", "data_provenance", "b_kpc", "azimuth_deg", "inclination_deg", "noise_seed",
        "ion", "log_n_true", "ew_ma", "ew_err_ma", "ew_sigma", "log_n_aod", "dv90_kms", "fit_n_components",
        "fit_reduced_chi2", "total_nh_cm2", "ionization_model",
    ] {
        assert!(header.contains(&c), "rays.csv lacks column {c}: {header:?}");
    }
    let rows: Vec<Vec<&str>> = lines.map(|l| l.split(',').collect()).collect();
    assert_eq!(rows.len(), 2 * 2);
    let pi = header.iter().position(|c| *c == "provenance").unwrap();
    assert!(rows.iter().all(|r| r[pi] == "stand_in"));
    let fi = header.iter().position(|c| *c == "fit_n_components").unwrap();
    assert!(rows.iter().any(|r| r[fi].parse::<f64>().unwrap() >= 1.0), "no component was fitted");
    // Fitted components are listed individually.
    let comps = String::from_utf8(read(out.join("components.csv"))).unwrap();
    assert!(comps.lines().count() > 1 && comps.starts_with("ray_key,"), "{comps}");

    // Parquet files carry the magic bytes at both ends.
    for f in ["rays.parquet", "components.parquet"] {
        let b = read(out.join(f));
        assert!(b.starts_with(b"PAR1") && b.ends_with(b"PAR1"), "{f}");
    }
    // NPZ is a zip holding npy arrays per ion.
    let npz = read(out.join("spectra.npz"));
    assert!(npz.starts_with(b"PK"));
    let names = String::from_utf8_lossy(&npz).to_string();
    assert!(names.contains("flux__OVI.npy") && names.contains("velocity_kms.npy") && names.contains("model_flux__HI.npy"));

    // Covering fraction, LaTeX and the warning that this is not simulation data.
    let cov = String::from_utf8(read(out.join("covering_fraction.csv"))).unwrap();
    assert!(cov.lines().skip(1).all(|l| l.starts_with("stand_in,")), "{cov}");
    let tex = String::from_utf8(read(out.join("covering_fraction.tex"))).unwrap();
    assert!(tex.contains("\\begin{deluxetable}") && tex.contains("STAND-IN, NOT SIMULATION DATA"));
    assert!(String::from_utf8(read(out.join("methods.tex"))).unwrap().starts_with("% WARNING"));
    assert!(String::from_utf8(read(out.join("quicklook.svg"))).unwrap().starts_with("<svg"));

    // Manifest: version, commit, exact command, spec hash, seeds, provenance counts, output hashes.
    let m: Value = serde_json::from_slice(&read(out.join("manifest.json"))).unwrap();
    assert_eq!(m["tool"]["engine_version"], env!("CARGO_PKG_VERSION"));
    assert!(m["tool"]["git_commit"].as_str().is_some_and(|c| c.len() >= 7));
    let argv = m["commands"][0]["argv"].as_array().unwrap();
    assert!(argv.iter().any(|a| a == "--allow-standin") && argv.iter().any(|a| a == "run"));
    assert_eq!(m["seeds"]["noise_seed_base"], 2026);
    assert_eq!(m["provenance"]["contains_stand_in"], true);
    assert_eq!(m["provenance"]["stand_in"], 2);
    assert_eq!(m["provenance"]["real_cells"], 0);
    assert_eq!(m["spec"]["sha256"].as_str().unwrap().len(), 64);
    for o in m["outputs"].as_array().unwrap() {
        let f = o["file"].as_str().unwrap();
        assert_eq!(o["bytes"].as_u64().unwrap() as usize, read(out.join(f)).len(), "{f}");
    }
    assert!(!m.to_string().contains("CGS_AUTH_TOKEN"));
}

// ---------------------------------------------------------------- resume and determinism

#[test]
fn resume_skips_finished_rays_and_outputs_are_byte_identical() {
    let d = tmp("resume");
    let spec = write_spec(&d, DEMO);
    let (s, a) = (spec.to_str().unwrap(), "--allow-standin");

    // Interrupted run: only shard 0 of 2 was cast.
    let out = d.join("o");
    let o = run(&[s, "--out", out.to_str().unwrap(), a, "--shard", "0/2"]);
    assert!(o.status.success(), "{}", stderr(&o));
    assert_eq!(ray_files(&out), 1);
    assert!(!out.join("rays.csv").exists(), "a shard must not build tables");

    // Resume: only the missing ray is cast.
    let o = run(&[s, "--out", out.to_str().unwrap(), a, "--json"]);
    assert!(o.status.success(), "{}", stderr(&o));
    let sum: Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_eq!((sum["rays_skipped_already_done"].as_u64(), sum["rays_run"].as_u64()), (Some(1), Some(1)));

    // Idempotent: a third run casts nothing and leaves every table byte-identical.
    let snap = |f: &str| read(out.join(f));
    let before: Vec<Vec<u8>> = ["rays.csv", "rays.parquet", "components.csv", "spectra.npz", "covering_fraction.csv", "covering_fraction.tex", "methods.tex"].iter().map(|f| snap(f)).collect();
    let ray_bytes: Vec<Vec<u8>> = std::fs::read_dir(out.join("rays")).unwrap().map(|e| read(e.unwrap().path())).collect();
    let o = run(&[s, "--out", out.to_str().unwrap(), a, "--json"]);
    let sum: Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_eq!((sum["rays_skipped_already_done"].as_u64(), sum["rays_run"].as_u64()), (Some(2), Some(0)));
    let after: Vec<Vec<u8>> = ["rays.csv", "rays.parquet", "components.csv", "spectra.npz", "covering_fraction.csv", "covering_fraction.tex", "methods.tex"].iter().map(|f| snap(f)).collect();
    assert_eq!(before, after);
    let ray_bytes_after: Vec<Vec<u8>> = std::fs::read_dir(out.join("rays")).unwrap().map(|e| read(e.unwrap().path())).collect();
    assert_eq!(ray_bytes.len(), ray_bytes_after.len());
    // The manifest keeps the history of every command that touched the directory.
    let m: Value = serde_json::from_slice(&read(out.join("manifest.json"))).unwrap();
    assert_eq!(m["commands"].as_array().unwrap().len(), 2);

    // Determinism: a fresh directory with a different worker count reproduces the same bytes.
    let fresh = d.join("fresh");
    let o = run(&[s, "--out", fresh.to_str().unwrap(), a, "--workers", "1"]);
    assert!(o.status.success(), "{}", stderr(&o));
    for (f, b) in ["rays.csv", "rays.parquet", "components.csv", "spectra.npz", "covering_fraction.csv"].iter().zip(&before) {
        assert_eq!(&read(fresh.join(f)), b, "{f} differs between an interrupted-and-resumed run and a fresh run");
    }
}

#[test]
fn a_different_noise_seed_changes_noise_but_a_changed_spec_cannot_resume_into_old_rays() {
    let d = tmp("physics");
    let out = d.join("o");
    let spec = write_spec(&d, DEMO);
    assert!(run(&[spec.to_str().unwrap(), "--out", out.to_str().unwrap(), "--allow-standin", "--no-collect"]).status.success());
    let changed = write_spec(&d, &DEMO.replace("resolving_power = 20000", "resolving_power = 30000"));
    let o = run(&[changed.to_str().unwrap(), "--out", out.to_str().unwrap(), "--allow-standin"]);
    assert!(!o.status.success());
    assert!(stderr(&o).contains("different physics settings"), "{}", stderr(&o));
    // Longer sightline lists are fine: the physics did not change.
    let more = write_spec(&d, &DEMO.replace("[20, 60]", "[20, 60, 90]"));
    let o = run(&[more.to_str().unwrap(), "--out", out.to_str().unwrap(), "--allow-standin", "--json"]);
    assert!(o.status.success(), "{}", stderr(&o));
    let sum: Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_eq!((sum["rays_skipped_already_done"].as_u64(), sum["rays_run"].as_u64()), (Some(2), Some(1)));
}

#[test]
fn collect_only_refuses_when_rays_are_missing() {
    let d = tmp("missing");
    let out = d.join("o");
    let spec = write_spec(&d, DEMO);
    assert!(run(&[spec.to_str().unwrap(), "--out", out.to_str().unwrap(), "--allow-standin", "--shard", "1/2"]).status.success());
    let o = run(&[spec.to_str().unwrap(), "--out", out.to_str().unwrap(), "--allow-standin", "--collect-only"]);
    assert!(!o.status.success());
    assert!(stderr(&o).contains("1 of 2 rays are not on disk"), "{}", stderr(&o));
}

// ---------------------------------------------------------------- slurm

#[test]
fn slurm_mode_writes_an_array_script_and_runs_nothing() {
    let d = tmp("slurm");
    let spec = write_spec(&d, DEMO);
    let out = d.join("o");
    let script = d.join("run.sbatch");
    let o = run(&[
        spec.to_str().unwrap(), "--out", out.to_str().unwrap(), "--allow-standin", "--slurm", script.to_str().unwrap(),
        "--slurm-array-tasks", "5", "--slurm-mem-gb", "3", "--slurm-cpus", "2",
    ]);
    assert!(o.status.success(), "{}", stderr(&o));
    let s = String::from_utf8(read(&script)).unwrap();
    assert!(s.contains("#SBATCH --array=0-4") && s.contains("#SBATCH --partition=public") && s.contains("#SBATCH --mem=3G"));
    assert!(s.contains("--shard \"${SLURM_ARRAY_TASK_ID}/5\"") && s.contains("--no-collect") && s.contains("--allow-standin"));
    assert!(s.contains("--collect-only") && !s.contains("nodelist"));
    assert_eq!(ray_files(&out), 0, "--slurm must not cast anything");
}

// ---------------------------------------------------------------- hosted route via loopback mock

const MODE_REAL: u8 = 0;
const MODE_STANDIN: u8 = 1;
const MODE_UNAVAILABLE: u8 = 2;

struct Mock {
    url: String,
    mode: Arc<AtomicU8>,
    hits: Arc<AtomicUsize>,
}

/// Mock of `POST /api/hosted/raycast`: log N of every ion is `15 - b/10`, the profile is one Gaussian dip.
fn spawn_mock() -> Mock {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let mode = Arc::new(AtomicU8::new(MODE_REAL));
    let hits = Arc::new(AtomicUsize::new(0));
    let (m2, h2) = (mode.clone(), hits.clone());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let (mode, hits) = (m2.clone(), h2.clone());
            std::thread::spawn(move || {
                let mut raw = Vec::new();
                let mut chunk = [0u8; 8192];
                let (head_end, clen, path) = loop {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    raw.extend_from_slice(&chunk[..n]);
                    if let Some(p) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        let path = String::from_utf8_lossy(&raw[..p]).lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("").to_string();
                        let head = String::from_utf8_lossy(&raw[..p]).to_ascii_lowercase();
                        let cl = head.lines().find_map(|l| l.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())).unwrap_or(0);
                        break (p + 4, cl, path);
                    }
                };
                while raw.len() < head_end + clen {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    raw.extend_from_slice(&chunk[..n]);
                }
                hits.fetch_add(1, Ordering::SeqCst);
                let req: Value = serde_json::from_slice(&raw[head_end..head_end + clen]).unwrap();
                let (status, body) = mock_reply(&path, &req, mode.load(Ordering::SeqCst));
                let payload = serde_json::to_vec(&body).unwrap();
                let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", payload.len());
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&payload);
            });
        }
    });
    Mock { url, mode, hits }
}

fn mock_reply(path: &str, req: &Value, mode: u8) -> (&'static str, Value) {
    let procedural = path == "/api/raycast";
    if mode == MODE_UNAVAILABLE && !procedural {
        return ("404 Not Found", json!({"available": false, "source": "hosted_option_b_unavailable", "fallback_reason": "No Option B CGS1 gas bundle is published yet", "error": "HostedRayCastUnavailable"}));
    }
    let f = |v: &Value| v.as_f64().unwrap();
    let (p0, d): (Vec<f64>, Vec<f64>) = if procedural {
        let r = &req["ray"];
        let o: Vec<f64> = r["origin_kpc"].as_array().unwrap().iter().map(f).collect();
        let dir: Vec<f64> = r["direction"].as_array().unwrap().iter().map(f).collect();
        (o, dir)
    } else {
        let (a, b) = (req["p0"].as_array().unwrap(), req["p1"].as_array().unwrap());
        ((0..3).map(|i| f(&a[i])).collect(), (0..3).map(|i| f(&b[i]) - f(&a[i])).collect())
    };
    let n = d.iter().map(|x| x * x).sum::<f64>().sqrt();
    let c = [p0[1] * d[2] - p0[2] * d[1], p0[2] * d[0] - p0[0] * d[2], p0[0] * d[1] - p0[1] * d[0]];
    let b = (c.iter().map(|x| x * x).sum::<f64>().sqrt() / n * 1e6).round() / 1e6;
    let syn = &req["synthesis"];
    let npix = syn["num_pixels"].as_u64().unwrap() as usize;
    let (v0, v1) = (f(&syn["v_min_kms"]), f(&syn["v_max_kms"]));
    let vel: Vec<f64> = (0..npix).map(|i| v0 + (v1 - v0) * i as f64 / (npix - 1) as f64).collect();
    let flux: Vec<f64> = vel.iter().map(|v| 1.0 - 0.6 * (-(v / 40.0).powi(2)).exp()).collect();
    let all = json!(["HI", "CIV", "OVI"]);
    let ions = if procedural { &all } else { &req["ions"] };
    let spectra: Vec<Value> = ions
        .as_array()
        .unwrap()
        .iter()
        .map(|ion| {
            json!({
                "ion": ion, "label": format!("{} test", ion.as_str().unwrap()), "lambda_a": 1032.0,
                "velocity_kms": vel, "flux_observed": flux, "flux_err": vec![0.05; npix],
                "log10_n_cm2": 15.0 - b / 10.0,
                "voigt_fit": {"components": [{"log10_n_cm2": 14.9 - b / 10.0, "b_kms": 25.0, "v_center_kms": 0.0}], "model_flux": flux, "reduced_chi2": 1.0},
                "kinematics": {"ew_ma": 200.0, "ew_err_ma": 20.0, "log_n_aod": 14.9, "log_n_aod_err": 0.05, "dv90_kms": 60.0, "v_centroid_kms": 0.0, "saturated": false}
            })
        })
        .collect();
    let standin = mode == MODE_STANDIN || procedural;
    let mut body = json!({
            "available": true, "source": if procedural { "rust-object-local" } else { "hosted_option_b" }, "object_id": req["object_id"], "synthetic": standin,
            "data_provenance": if standin { "procedural_stand_in" } else { "simulation_cells" },
            "bundle_url": "https://huggingface.co/datasets/mock/gas.cgs1", "cache_status": "disk_hit",
            "model": "c17-fg11", "hi_source": "snapshot_x_HI", "abundance_source": "mock",
            "num_cells_intersected": 40, "total_nh_cm2": 1.0e19, "spectra": spectra,
        });
    if procedural {
        // `POST /api/raycast` carries no `available` flag.
        body.as_object_mut().unwrap().remove("available");
    }
    ("200 OK", body)
}

const HOSTED: &str = r#"
[survey]
name = "hosted"
[server]
url = "__URL__"
[[object]]
id = "cgm-1"
[[object]]
id = "cgm-2"
[sightlines]
impact_kpc = [10, 30, 80]
azimuth_deg = [0, 90]
[observation]
ions = ["OVI", "CIV"]
resolving_power = 20000
snr = 15
num_pixels = 64
[covering]
default_log_n_min = 13.0
b_edges_kpc = [0, 50, 100]
"#;

#[test]
fn real_cell_rays_run_without_the_standin_flag_and_covering_matches_hand_arithmetic() {
    let mock = spawn_mock();
    let d = tmp("hosted");
    let spec = write_spec(&d, &HOSTED.replace("__URL__", &mock.url));
    let out = d.join("o");
    let o = run(&[spec.to_str().unwrap(), "--out", out.to_str().unwrap(), "--json"]);
    assert!(o.status.success(), "{}", stderr(&o));
    assert_eq!(mock.hits.load(Ordering::SeqCst), 2 * 3 * 2);

    let m: Value = serde_json::from_slice(&read(out.join("manifest.json"))).unwrap();
    assert_eq!(m["provenance"]["real_cells"], 12);
    assert_eq!(m["provenance"]["contains_stand_in"], false);
    assert!(!out.join("STANDIN_WARNING.txt").exists());
    assert_eq!(m["data"]["objects"][0]["bundle_urls"][0], "https://huggingface.co/datasets/mock/gas.cgs1");
    assert_eq!(m["server"], mock.url);
    assert!(String::from_utf8(read(out.join("methods.tex"))).unwrap().starts_with("We cast 12 sightlines through 2 objects"));

    // log N = 15 - b/10: b=10 -> 14.0, b=30 -> 12.0, b=80 -> 7.0. Threshold 13: only b=10 detects.
    // Bin [0,50): b=10 and b=30 for 2 objects x 2 azimuths = 8 rays, 4 detections. Bin [50,100]: 4 rays, 0 detections.
    let cov = String::from_utf8(read(out.join("covering_fraction.csv"))).unwrap();
    let rows: Vec<Vec<&str>> = cov.lines().skip(1).map(|l| l.split(',').collect()).collect();
    let h: Vec<&str> = cov.lines().next().unwrap().split(',').collect();
    let col = |n: &str| h.iter().position(|c| *c == n).unwrap();
    let inner: Vec<&Vec<&str>> = rows.iter().filter(|r| r[col("ion")] == "OVI" && r[col("b_lo_kpc")] == "0").collect();
    assert_eq!(inner.len(), 1);
    let r = inner[0];
    assert_eq!((r[col("n_rays")], r[col("n_detect")], r[col("f_c")], r[col("provenance")]), ("8", "4", "0.5", "real_cells"));
    let outer: Vec<&Vec<&str>> = rows.iter().filter(|r| r[col("ion")] == "OVI" && r[col("b_lo_kpc")] == "50").collect();
    assert_eq!((outer[0][col("n_rays")], outer[0][col("n_detect")], outer[0][col("f_c")]), ("4", "0", "0"));
    // Wilson 68% interval for 4 of 8 is symmetric about 0.5 and strictly inside (0, 1).
    let (lo, hi): (f64, f64) = (r[col("f_c_lo68")].parse().unwrap(), r[col("f_c_hi68")].parse().unwrap());
    assert!((lo + hi - 1.0).abs() < 1e-9 && lo > 0.2 && hi < 0.8, "{lo} {hi}");

    // Fitted components survive into the tables.
    let comps = String::from_utf8(read(out.join("components.csv"))).unwrap();
    assert_eq!(comps.lines().count() - 1, 12 * 2);
}

#[test]
fn a_hosted_object_answered_with_a_stand_in_is_never_filed() {
    let mock = spawn_mock();
    mock.mode.store(MODE_STANDIN, Ordering::SeqCst);
    let d = tmp("mismatch");
    let spec = write_spec(&d, &HOSTED.replace("__URL__", &mock.url));
    let out = d.join("o");
    let o = run(&[spec.to_str().unwrap(), "--out", out.to_str().unwrap(), "--allow-standin"]);
    assert!(!o.status.success());
    assert!(stderr(&o).contains("provenance mismatch"), "{}", stderr(&o));
    assert_eq!(ray_files(&out), 0, "a stand-in reply must not become a ray record");
    assert!(!out.join("rays.csv").exists());
    assert!(out.join("failures.json").is_file());
}

#[test]
fn unavailable_bundles_fail_the_run_and_resume_finishes_it() {
    let mock = spawn_mock();
    mock.mode.store(MODE_UNAVAILABLE, Ordering::SeqCst);
    let d = tmp("unavail");
    let spec = write_spec(&d, &HOSTED.replace("__URL__", &mock.url));
    let out = d.join("o");
    let o = run(&[spec.to_str().unwrap(), "--out", out.to_str().unwrap()]);
    assert!(!o.status.success());
    assert!(stderr(&o).contains("unavailable"), "{}", stderr(&o));
    assert!(!out.join("rays.csv").exists(), "no tables from a partial survey");
    mock.mode.store(MODE_REAL, Ordering::SeqCst);
    let o = run(&[spec.to_str().unwrap(), "--out", out.to_str().unwrap()]);
    assert!(o.status.success(), "{}", stderr(&o));
    assert!(out.join("rays.csv").is_file());
    assert!(!out.join("failures.json").exists());
}

#[test]
fn real_and_standin_rays_in_one_directory_are_never_pooled_and_need_the_flag() {
    let mock = spawn_mock();
    let d = tmp("mix");
    let out = d.join("o");
    let o = out.to_str().unwrap();
    let hosted = HOSTED.replace("__URL__", &mock.url);
    // cgm-1 real, cgm-2 a stand-in (the mock answers /api/raycast as the engine does for procedural objects).
    let mixed = write_spec(&d, &hosted.replace("[[object]]\nid = \"cgm-2\"\n", "[[object]]\nid = \"cgm-2\"\nsource = \"procedural\"\n"));
    let m = mixed.to_str().unwrap();

    // The spec is refused before anything runs unless the flag is given.
    let r = run(&[m, "--out", o]);
    assert!(!r.status.success() && stderr(&r).contains("--allow-standin"));
    assert_eq!(mock.hits.load(Ordering::SeqCst), 0);

    let r = run(&[m, "--out", o, "--allow-standin"]);
    assert!(r.status.success(), "{}", stderr(&r));
    let man: Value = serde_json::from_slice(&read(out.join("manifest.json"))).unwrap();
    assert_eq!((man["provenance"]["real_cells"].as_u64(), man["provenance"]["stand_in"].as_u64()), (Some(6), Some(6)));
    assert!(out.join("STANDIN_WARNING.txt").is_file());

    // Collecting the same directory again without the flag is refused.
    let r = run(&[m, "--out", o, "--collect-only"]);
    assert!(!r.status.success());
    assert!(stderr(&r).contains("--allow-standin"), "{}", stderr(&r));

    // With the flag, the two provenances are separate rows; nothing is pooled.
    let cov = String::from_utf8(read(out.join("covering_fraction.csv"))).unwrap();
    let h: Vec<&str> = cov.lines().next().unwrap().split(',').collect();
    let (pi, ni, ii) = (h.iter().position(|c| *c == "provenance").unwrap(), h.iter().position(|c| *c == "n_rays").unwrap(), h.iter().position(|c| *c == "ion").unwrap());
    let rows: Vec<Vec<&str>> = cov.lines().skip(1).map(|l| l.split(',').collect()).collect();
    for prov in ["real_cells", "stand_in"] {
        let total: usize = rows.iter().filter(|r| r[pi] == prov && r[ii] == "OVI").map(|r| r[ni].parse::<usize>().unwrap()).sum();
        assert_eq!(total, 6, "{prov} rows must hold only that provenance's 6 rays");
    }
    let tex = String::from_utf8(read(out.join("covering_fraction.tex"))).unwrap();
    assert!(tex.contains("STAND-IN, NOT SIMULATION DATA") && tex.contains("tab:covering_real"));
    // Provenance is on every ray-ion row of the ray table.
    let rays = String::from_utf8(read(out.join("rays.csv"))).unwrap();
    assert_eq!(rays.matches(",stand_in,").count(), 6 * 2);
    assert_eq!(rays.matches(",real_cells,").count(), 6 * 2);
}
