//! End-to-end tests of `cgs survey run` through the real binary.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn cgs() -> Command {
    Command::new(env!("CARGO_BIN_EXE_cgs"))
}

fn scratch(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("cgs-survey-it-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

const DEMO_SPEC: &str = r#"
[survey]
name = "demo"
seed = 7
[[target]]
snapshot = "demo-cgm"
demo_cells = 1500
[sightlines]
b = [20.0, 80.0]
azimuth_deg = [0.0, 90.0]
[observation]
ions = ["HI", "OVI"]
instrument = "COS-G130M"
resolving_power = 18000
snr = 20
[covering]
log_n_min = 13.0
n_bins = 2
"#;

fn run(spec: &Path, out: &Path, extra: &[&str], cache: Option<&Path>) -> Output {
    let mut c = cgs();
    c.args(["survey", "run"])
        .arg(spec)
        .arg("--out")
        .arg(out)
        .args(extra);
    if let Some(cache) = cache {
        c.env("CGS_CACHE_DIR", cache);
    }
    c.output().expect("run cgs survey run")
}

fn text(o: &Output) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&o.stdout),
        String::from_utf8_lossy(&o.stderr)
    )
}

fn write_spec(dir: &Path, name: &str, body: &str) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, body).unwrap();
    p
}

fn read(p: &Path) -> String {
    std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

fn rows(csv: &str) -> Vec<Vec<String>> {
    csv.lines()
        .map(|l| l.split(',').map(str::to_string).collect())
        .collect()
}

fn ray_records(out: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(out.join("rays"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    v.sort();
    v
}

/// Seed `<cache>/hf/tng50-sub488530-viz/resolve/main/gas.cgs1` with a bundle labelled as an Arepo-TNG snapshot,
/// the layout the hosted route reads with `prefer_local`, so no network is touched.
fn seed_real_bundle(cache: &Path) -> PathBuf {
    use cgs_core::{GasSnapshot, SimFormat};
    let mut snap = GasSnapshot::generate_synthetic_cgm(1200, 7);
    snap.meta.format = SimFormat::ArepoTng;
    snap.meta.name = "tng50_sub488530_optionb".to_string();
    snap.meta.box_size_kpc = 400.0;
    snap.meta.rvir_kpc = 200.0;
    snap.meta.redshift = 0.0;
    let path = cache.join("hf/tng50-sub488530-viz/resolve/main/gas.cgs1");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, snap.to_cgs1_bytes().expect("serialize fixture")).unwrap();
    path
}

const REAL_SPEC: &str = r#"
[survey]
name = "real"
seed = 11
[[target]]
object_id = "cgm-488530"
prefer_local = true
simulation = "TNG50-1"
[sightlines]
b = [20.0, 60.0, 100.0]
[observation]
ions = ["HI", "CIV", "OVI"]
resolving_power = 18000
snr = 20
[covering]
log_n_min = 12.0
n_bins = 2
"#;

#[test]
fn stand_in_demo_is_refused_without_the_flag_and_labelled_with_it() {
    let d = scratch("gate");
    let spec = write_spec(&d, "demo.toml", DEMO_SPEC);
    let out = d.join("out");
    let refused = run(&spec, &out, &[], None);
    assert_eq!(refused.status.code(), Some(2), "{}", text(&refused));
    assert!(text(&refused).contains("stand-in"), "{}", text(&refused));
    assert!(
        !out.join("rays.csv").exists(),
        "nothing may be written for a refused run"
    );
    assert!(!out.join("rays").exists() || ray_records(&out).is_empty());

    let ok = run(&spec, &out, &["--allow-standin"], None);
    assert!(ok.status.success(), "{}", text(&ok));
    let rays = rows(&read(&out.join("rays.csv")));
    let head = &rays[0];
    let col = |n: &str| {
        head.iter()
            .position(|h| h == n)
            .unwrap_or_else(|| panic!("no column {n}: {head:?}"))
    };
    assert_eq!(rays.len() - 1, 4 * 2, "4 rays x 2 ions");
    assert!(rays[1..].iter().all(|r| r[col("validity")] == "stand_in"));
    assert!(read(&out.join("covering_fraction.csv"))
        .lines()
        .skip(1)
        .all(|l| l.starts_with("stand_in,")));
    assert!(read(&out.join("methods.tex")).contains("WARNING"));
    assert!(read(&out.join("quicklook.svg")).contains("STAND-IN RAYS INCLUDED"));
    let prov: serde_json::Value =
        serde_json::from_str(&read(&out.join("provenance.json"))).unwrap();
    assert_eq!(prov["validity"]["stand_in"], 4);
    assert_eq!(prov["validity"]["real_cells"], 0);
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn output_schema_fits_spectra_and_provenance() {
    let d = scratch("schema");
    let spec = write_spec(
        &d,
        "demo.toml",
        &format!(
            "{DEMO_SPEC}\n[attribution]\nion = \"OVI\"\nv_lo_kms = -200.0\nv_hi_kms = 200.0\n"
        ),
    );
    let out = d.join("out");
    let o = run(&spec, &out, &["--allow-standin", "--workers", "2"], None);
    assert!(o.status.success(), "{}", text(&o));

    let rays = read(&out.join("rays.csv"));
    assert_eq!(
        rays.lines().next().unwrap(),
        "ray_key,target,validity,b_value,b_kpc,azimuth_deg,inclination_deg,noise_seed,ion,lambda_a,log_n_true,ew_ma,ew_err_ma,dv90_kms,v_centroid_kms,log_n_aod,log_n_aod_err,saturated,detected,n_fit_components,fit_reduced_chi2,num_cells,total_nh_cm2,anomalies,bundle_url"
    );
    let comps = read(&out.join("components.csv"));
    assert_eq!(
        comps.lines().next().unwrap(),
        "ray_key,target,validity,b_kpc,ion,component,log_n,b_kms,v_kms,fit_reduced_chi2"
    );
    assert!(
        comps.lines().count() > 1,
        "the automatic Voigt fit must yield components"
    );
    // Component count in rays.csv matches the component rows.
    let r = rows(&rays);
    let n_fit_col = r[0].iter().position(|h| h == "n_fit_components").unwrap();
    let total_fit: usize = r[1..]
        .iter()
        .filter_map(|x| x[n_fit_col].parse::<usize>().ok())
        .sum();
    assert_eq!(total_fit, comps.lines().count() - 1);

    for f in [
        "rays.parquet",
        "components.parquet",
        "covering_fraction.parquet",
    ] {
        let b = std::fs::read(out.join(f)).unwrap();
        assert_eq!(&b[..4], b"PAR1", "{f}");
        assert_eq!(&b[b.len() - 4..], b"PAR1", "{f}");
    }
    let tex = read(&out.join("covering_fraction.tex"));
    assert!(
        tex.contains("\\begin{deluxetable}") && tex.contains("Wilson"),
        "{tex}"
    );
    let npz: Vec<_> = std::fs::read_dir(out.join("spectra")).unwrap().collect();
    assert_eq!(npz.len(), 4);
    let first = std::fs::read_dir(out.join("spectra"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let z = zip::ZipArchive::new(std::fs::File::open(first).unwrap()).unwrap();
    let names: Vec<String> = z.file_names().map(|n| n.unwrap().to_string()).collect();
    for want in [
        "HI_velocity_kms.npy",
        "OVI_flux_observed.npy",
        "OVI_flux_err.npy",
        "OVI_fit_model.npy",
    ] {
        assert!(names.iter().any(|n| n == want), "{want} in {names:?}");
    }
    let rec: serde_json::Value = serde_json::from_str(&read(&ray_records(&out)[0])).unwrap();
    assert!(
        rec["attribution"]["tau_total"].is_number(),
        "per-cell attribution stored: {rec}"
    );

    let prov: serde_json::Value =
        serde_json::from_str(&read(&out.join("provenance.json"))).unwrap();
    assert_eq!(prov["software"]["version"], env!("CARGO_PKG_VERSION"));
    assert!(prov["software"]["git_commit"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));
    assert_eq!(prov["plan"]["rays"], 4);
    assert_eq!(prov["spec"]["sha256"].as_str().unwrap().len(), 64);
    assert!(prov["command"].as_str().unwrap().contains("survey run"));
    assert_eq!(prov["settings"]["observation"]["resolving_power"], 18000.0);
    assert_eq!(prov["settings"]["ionization_model"], "c17-fg11");
    let outputs = prov["outputs"].as_array().unwrap();
    assert!(outputs
        .iter()
        .any(|o| o["file"] == "rays.csv" && o["sha256"].as_str().is_some_and(|s| s.len() == 64)));
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn resume_is_idempotent_and_recasts_only_the_missing_ray() {
    let d = scratch("resume");
    let spec = write_spec(&d, "demo.toml", DEMO_SPEC);
    let out = d.join("out");
    let first = run(&spec, &out, &["--allow-standin", "--json"], None);
    assert!(first.status.success(), "{}", text(&first));
    let j1: serde_json::Value = serde_json::from_slice(&first.stdout).unwrap();
    assert_eq!(
        (j1["cast_now"].as_u64(), j1["resumed"].as_u64()),
        (Some(4), Some(0))
    );
    let tables = read(&out.join("rays.csv"));
    let recs = ray_records(&out);
    let stamps: Vec<_> = recs
        .iter()
        .map(|p| std::fs::metadata(p).unwrap().modified().unwrap())
        .collect();

    let again = run(&spec, &out, &["--allow-standin", "--json"], None);
    let j2: serde_json::Value = serde_json::from_slice(&again.stdout).unwrap();
    assert_eq!(
        (j2["cast_now"].as_u64(), j2["resumed"].as_u64()),
        (Some(0), Some(4)),
        "{}",
        text(&again)
    );
    assert_eq!(read(&out.join("rays.csv")), tables);
    let after: Vec<_> = recs
        .iter()
        .map(|p| std::fs::metadata(p).unwrap().modified().unwrap())
        .collect();
    assert_eq!(stamps, after, "finished records must not be rewritten");

    // Simulate an interruption: one record gone, one truncated.
    std::fs::remove_file(&recs[1]).unwrap();
    std::fs::write(&recs[2], "{\"schema\": \"cgs-survey-ray/1\", \"key\"").unwrap();
    let resumed = run(&spec, &out, &["--allow-standin", "--json"], None);
    let j3: serde_json::Value = serde_json::from_slice(&resumed.stdout).unwrap();
    assert_eq!(
        (j3["cast_now"].as_u64(), j3["resumed"].as_u64()),
        (Some(2), Some(2)),
        "{}",
        text(&resumed)
    );
    assert_eq!(
        read(&out.join("rays.csv")),
        tables,
        "resumed tables are identical to the uninterrupted run"
    );

    // Editing a science setting changes every key, so old records are not reused.
    let edited = write_spec(
        &d,
        "edited.toml",
        &DEMO_SPEC.replace("snr = 20", "snr = 25"),
    );
    let e = run(&edited, &out, &["--allow-standin", "--json"], None);
    let je: serde_json::Value = serde_json::from_slice(&e.stdout).unwrap();
    assert_eq!(
        (je["cast_now"].as_u64(), je["resumed"].as_u64()),
        (Some(4), Some(0)),
        "{}",
        text(&e)
    );
    assert_ne!(read(&out.join("rays.csv")), tables);
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn tables_are_identical_for_any_worker_count_and_for_sharded_runs() {
    let d = scratch("determinism");
    let spec = write_spec(&d, "demo.toml", DEMO_SPEC);
    let (a, b, c) = (d.join("a"), d.join("b"), d.join("c"));
    assert!(run(&spec, &a, &["--allow-standin", "--workers", "1"], None)
        .status
        .success());
    assert!(run(&spec, &b, &["--allow-standin", "--workers", "4"], None)
        .status
        .success());
    for s in ["0/2", "1/2"] {
        let o = run(&spec, &c, &["--allow-standin", "--shard", s], None);
        assert!(o.status.success(), "{}", text(&o));
        assert!(
            !c.join("rays.csv").exists(),
            "a shard must not write tables"
        );
    }
    let m = run(&spec, &c, &["--allow-standin", "--aggregate-only"], None);
    assert!(m.status.success(), "{}", text(&m));
    for f in [
        "rays.csv",
        "components.csv",
        "covering_fraction.csv",
        "covering_fraction.tex",
        "methods.tex",
        "quicklook.svg",
    ] {
        assert_eq!(read(&a.join(f)), read(&b.join(f)), "{f}: workers 1 vs 4");
        assert_eq!(
            read(&a.join(f)),
            read(&c.join(f)),
            "{f}: single run vs shards + merge"
        );
    }
    // Parquet content equals for the same inputs as well (bytes include only the created_by string).
    assert_eq!(
        std::fs::read(a.join("rays.parquet")).unwrap(),
        std::fs::read(b.join("rays.parquet")).unwrap()
    );
    // Noise seeds are distinct per ray, not one shared realisation.
    let r = rows(&read(&a.join("rays.csv")));
    let sc = r[0].iter().position(|h| h == "noise_seed").unwrap();
    let mut seeds: Vec<&String> = r[1..].iter().map(|x| &x[sc]).collect();
    seeds.sort();
    seeds.dedup();
    assert_eq!(seeds.len(), 4);
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn aggregate_only_refuses_when_rays_are_missing() {
    let d = scratch("missing");
    let spec = write_spec(&d, "demo.toml", DEMO_SPEC);
    let out = d.join("out");
    let o = run(&spec, &out, &["--allow-standin", "--aggregate-only"], None);
    assert_eq!(o.status.code(), Some(1), "{}", text(&o));
    assert!(
        text(&o).contains("4 of 4 rays have no record"),
        "{}",
        text(&o)
    );
    assert!(!out.join("rays.csv").exists());
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn real_cells_pass_the_gate_without_the_flag_and_carry_a_data_hash() {
    let d = scratch("real");
    let cache = d.join("cache");
    let bundle = seed_real_bundle(&cache);
    let spec = write_spec(&d, "real.toml", REAL_SPEC);
    let out = d.join("out");
    let o = run(&spec, &out, &["--workers", "2"], Some(&cache));
    assert!(o.status.success(), "{}", text(&o));
    let r = rows(&read(&out.join("rays.csv")));
    let vc = r[0].iter().position(|h| h == "validity").unwrap();
    assert_eq!(r.len() - 1, 3 * 3);
    assert!(r[1..].iter().all(|x| x[vc] == "real_cells"));
    assert!(read(&out.join("covering_fraction.csv"))
        .lines()
        .skip(1)
        .all(|l| l.starts_with("real_cells,")));
    assert!(!read(&out.join("quicklook.svg")).contains("STAND-IN"));
    assert!(!read(&out.join("methods.tex")).contains("WARNING"));
    assert!(
        read(&out.join("methods.tex")).contains("TNG50"),
        "citations follow the simulation name"
    );
    assert!(read(&out.join("references.bib")).contains("@ARTICLE"));
    let prov: serde_json::Value =
        serde_json::from_str(&read(&out.join("provenance.json"))).unwrap();
    let want = cgs_core::sha256_hex(&std::fs::read(&bundle).unwrap());
    let data = prov["data"].as_array().unwrap();
    assert_eq!(data.len(), 1, "{prov}");
    assert_eq!(data[0]["sha256"], want.as_str());
    assert_eq!(data[0]["kind"], "hosted_bundle");
    assert_eq!(prov["validity"]["real_cells"], 3);
    assert!(
        read(&out.join("components.csv")).lines().count() > 1,
        "hosted rays carry automatic Voigt fits"
    );
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn mixed_real_and_stand_in_targets_are_refused_before_anything_is_cast() {
    let d = scratch("mixed");
    let cache = d.join("cache");
    seed_real_bundle(&cache);
    let mixed = format!("{REAL_SPEC}\n[[target]]\nsnapshot = \"demo-cgm\"\ndemo_cells = 800\n");
    let spec = write_spec(&d, "mixed.toml", &mixed);
    let out = d.join("out");
    let refused = run(&spec, &out, &[], Some(&cache));
    assert_eq!(refused.status.code(), Some(2), "{}", text(&refused));
    assert!(!out.join("rays").exists() || ray_records(&out).is_empty());
    assert!(!out.join("rays.csv").exists());

    // With the flag both are kept, labelled, and the covering table never pools them.
    let ok = run(&spec, &out, &["--allow-standin"], Some(&cache));
    assert!(ok.status.success(), "{}", text(&ok));
    let cover = read(&out.join("covering_fraction.csv"));
    assert!(
        cover.lines().any(|l| l.starts_with("real_cells,"))
            && cover.lines().any(|l| l.starts_with("stand_in,"))
    );
    let r = rows(&read(&out.join("rays.csv")));
    let vc = r[0].iter().position(|h| h == "validity").unwrap();
    assert_eq!(r[1..].iter().filter(|x| x[vc] == "real_cells").count(), 9);
    assert_eq!(r[1..].iter().filter(|x| x[vc] == "stand_in").count(), 9);
    assert!(
        read(&out.join("covering_fraction.tex")).contains("Data"),
        "mixed tables carry a Data column"
    );
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn a_synthetic_snapshot_file_is_caught_by_the_response_gate_not_just_the_preset_check() {
    // A file is not a `demo-*` preset, so only the per-response provenance check can tell it is synthetic.
    let d = scratch("synfile");
    let snap = cgs_core::GasSnapshot::generate_synthetic_cgm(1200, 3);
    let file = d.join("fake.cgs1");
    std::fs::write(&file, snap.to_cgs1_bytes().unwrap()).unwrap();
    let body = DEMO_SPEC.replace(
        "snapshot = \"demo-cgm\"\ndemo_cells = 1500",
        &format!("snapshot = \"{}\"", file.display()),
    );
    let spec = write_spec(&d, "syn.toml", &body);
    let out = d.join("out");
    let refused = run(&spec, &out, &[], None);
    assert_eq!(refused.status.code(), Some(2), "{}", text(&refused));
    assert!(
        text(&refused).contains("procedural stand-in"),
        "{}",
        text(&refused)
    );
    assert!(!out.join("rays.csv").exists());
    assert!(
        !out.join("rays").exists() || ray_records(&out).is_empty(),
        "a refused ray is not stored"
    );
    let ok = run(&spec, &out, &["--allow-standin"], None);
    assert!(ok.status.success(), "{}", text(&ok));
    assert!(read(&out.join("rays.csv"))
        .lines()
        .skip(1)
        .all(|l| l.contains(",stand_in,")));
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn stand_in_rays_already_stored_are_not_tabulated_without_the_flag() {
    // A synthetic snapshot file passes the preset pre-check, so only the aggregation gate can stop this.
    let d = scratch("stored");
    let snap = cgs_core::GasSnapshot::generate_synthetic_cgm(1200, 5);
    let file = d.join("fake.cgs1");
    std::fs::write(&file, snap.to_cgs1_bytes().unwrap()).unwrap();
    let body = DEMO_SPEC.replace(
        "snapshot = \"demo-cgm\"\ndemo_cells = 1500",
        &format!("snapshot = \"{}\"", file.display()),
    );
    let spec = write_spec(&d, "syn.toml", &body);
    let out = d.join("out");
    assert!(run(&spec, &out, &["--allow-standin"], None)
        .status
        .success());
    std::fs::remove_file(out.join("rays.csv")).unwrap();
    let o = run(&spec, &out, &["--aggregate-only"], None);
    assert_eq!(o.status.code(), Some(2), "{}", text(&o));
    assert!(
        text(&o).contains("stored rays are stand-in"),
        "{}",
        text(&o)
    );
    assert!(!out.join("rays.csv").exists());
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn unavailable_bundle_leaves_no_tables_and_no_records() {
    let d = scratch("unavail");
    let cache = d.join("cache");
    std::fs::create_dir_all(&cache).unwrap();
    let spec = write_spec(&d, "real.toml", REAL_SPEC);
    let out = d.join("out");
    let o = run(&spec, &out, &[], Some(&cache));
    assert_eq!(o.status.code(), Some(1), "{}", text(&o));
    assert!(text(&o).contains("no record"), "{}", text(&o));
    assert!(!out.join("rays.csv").exists());
    assert!(
        ray_records(&out).is_empty(),
        "an unavailable ray is never recorded"
    );
    // The same spec resumes once the bundle exists.
    seed_real_bundle(&cache);
    let again = run(&spec, &out, &[], Some(&cache));
    assert!(again.status.success(), "{}", text(&again));
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn spec_errors_exit_2_and_name_the_field() {
    let d = scratch("errors");
    let cases = [
        (
            DEMO_SPEC.replace("ions = [\"HI\", \"OVI\"]", "ions = [\"HI\", \"Foo\"]"),
            "unknown ion 'Foo'",
        ),
        (DEMO_SPEC.replace("snr = 20", "snr = -3"), "observation.snr"),
        (DEMO_SPEC.replace("snr = 20", "snr = 20\ntypo = 1"), "typo"),
        (
            DEMO_SPEC.replace("b = [20.0, 80.0]", "b = []"),
            "sightlines",
        ),
    ];
    for (i, (body, needle)) in cases.iter().enumerate() {
        let spec = write_spec(&d, &format!("e{i}.toml"), body);
        let o = run(&spec, &d.join(format!("o{i}")), &["--allow-standin"], None);
        assert_eq!(o.status.code(), Some(2), "{needle}: {}", text(&o));
        assert!(text(&o).contains(needle), "{needle} in: {}", text(&o));
    }
    let o = cgs()
        .args(["survey", "run", "/nonexistent/spec.toml"])
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(2));
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn slurm_script_mode_writes_scripts_and_never_calls_sbatch() {
    let d = scratch("slurm");
    let bin = d.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let trap = d.join("sbatch-was-called");
    let fake = bin.join("sbatch");
    std::fs::write(&fake, format!("#!/bin/sh\ntouch '{}'\n", trap.display())).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let spec = write_spec(
        &d,
        "demo.toml",
        &format!(
            "{DEMO_SPEC}\n[slurm]\ncpus = 2\nmem_gb = 8\ntime = \"00:30:00\"\narray_tasks = 3\n"
        ),
    );
    let out = d.join("out");
    let path = format!(
        "{}:{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let o = cgs()
        .env("PATH", path)
        .args(["survey", "run"])
        .arg(&spec)
        .arg("--out")
        .arg(&out)
        .args(["--slurm-script", "--allow-standin"])
        .output()
        .unwrap();
    assert!(o.status.success(), "{}", text(&o));
    assert!(!trap.exists(), "the script must be emitted, not submitted");
    let array = read(&out.join("slurm/survey_array.sbatch"));
    assert!(
        array.contains("#SBATCH --array=0-2")
            && array.contains("--cpus-per-task=2")
            && array.contains("--mem=8G"),
        "{array}"
    );
    assert!(array.contains("--time=00:30:00") && array.contains("--partition=public"));
    assert!(read(&out.join("slurm/survey_merge.sbatch")).contains("--aggregate-only"));
    assert!(!out.join("rays").exists(), "script mode casts nothing");
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn dry_run_counts_rays_without_casting() {
    let d = scratch("dry");
    let spec = write_spec(&d, "demo.toml", DEMO_SPEC);
    let o = cgs()
        .args(["survey", "run"])
        .arg(&spec)
        .arg("--out")
        .arg(d.join("out"))
        .args(["--dry-run", "--json", "--allow-standin"])
        .output()
        .unwrap();
    assert!(o.status.success(), "{}", text(&o));
    let v: serde_json::Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_eq!(v["rays"], 4);
    assert!(!d.join("out").exists());
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn legacy_survey_flags_still_work() {
    let o = cgs()
        .args([
            "survey",
            "--snapshot",
            "demo-cgm",
            "--demo-cells",
            "800",
            "--n-rays",
            "3",
            "--seed",
            "1",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(o.status.success(), "{}", text(&o));
    let v: serde_json::Value = serde_json::from_slice(&o.stdout).unwrap();
    assert!(v.is_object());
}

#[test]
fn remote_server_mode_gives_the_same_tables_and_keeps_the_token_out_of_the_record() {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    let d = scratch("remote");
    let cache = d.join("cache");
    seed_real_bundle(&cache);
    let spec = write_spec(&d, "real.toml", REAL_SPEC);
    let local = d.join("local");
    assert!(run(&spec, &local, &[], Some(&cache)).status.success());

    let probe = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);
    let mut child = cgs()
        .args([
            "serve",
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--cache-dir",
        ])
        .arg(&cache)
        .env("CGS_AUTH_TOKEN", "s3cret-token")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn cgs serve");
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut up = false;
    while Instant::now() < deadline {
        if let Ok(mut s) = TcpStream::connect(("127.0.0.1", port)) {
            let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
            let _ = write!(
                s,
                "GET /api/health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"
            );
            let mut r = String::new();
            let _ = s.read_to_string(&mut r);
            if r.starts_with("HTTP/1.1") {
                up = true;
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let remote = d.join("remote");
    let url = format!("http://127.0.0.1:{port}");
    let o = run(
        &spec,
        &remote,
        &["--url", &url, "--token", "s3cret-token", "--workers", "2"],
        None,
    );
    let _ = child.kill();
    let _ = child.wait();
    assert!(up, "server did not come up");
    assert!(o.status.success(), "{}", text(&o));
    for f in ["rays.csv", "components.csv", "covering_fraction.csv"] {
        assert_eq!(
            read(&local.join(f)),
            read(&remote.join(f)),
            "{f}: in-process vs remote server"
        );
    }
    let prov = read(&remote.join("provenance.json"));
    assert!(
        !prov.contains("s3cret-token"),
        "token leaked into provenance"
    );
    let p: serde_json::Value = serde_json::from_str(&prov).unwrap();
    assert_eq!(p["run"]["mode"], "remote");
    assert!(
        p["data"][0]["sha256"].is_null(),
        "a remote cache cannot be hashed here, and must say so"
    );
    assert!(p["data"][0]["note"].as_str().unwrap().contains("remote"));
    let _ = std::fs::remove_dir_all(&d);
}
