//! End-to-end generic yt format parity tests: FLASH, AMReX/BoxLib, Cholla, multi-file Gadget
//! binary, and ytdata with native `H_p0_number_density`.
//!
//! Each fixture is generated at test time by `scripts/tests/yt_formats_fixture.py` (needs python3
//! with yt + h5py + numpy), which also computes yt's `ds.ray` total-H and H I column densities
//! along a fixed ray. This test loads each dataset through `load_hdf5_subvolume` (Rust -> Python
//! bridge -> CGS1 -> `GasSnapshot`), verifies `stats.reader` and `SimFormat::YtGeneric`, and
//! checks that `SpatialIndex::cast_ray` agrees with yt's `ds.ray` within 1%.

use cgs_core::io::load_multifile_subvolume_with_bbox;
use cgs_core::ionization::IonId;
use cgs_core::raycast::{RaySpec, SpatialIndex};
use cgs_core::snapshot::HI_SOURCE_SNAPSHOT;
use cgs_core::{load_hdf5_subvolume, SimFormat, SubvolumeFilter};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

static FIXTURE_SEQ: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug, Deserialize)]
struct FixtureInfo {
    path: String,
    dataset_type: String,
    box_kpc: f64,
    ray_start_centered_kpc: [f64; 3],
    ray_end_centered_kpc: [f64; 3],
    ray_nh_cm2: f64,
    ray_nhi_cm2: Option<f64>,
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn make_fixture(kind: &str) -> Option<(PathBuf, FixtureInfo)> {
    let seq = FIXTURE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = std::env::temp_dir().join(format!(
        "cgs_yt_ray_parity_{}_{seq}_{kind}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&tmp);
    let script = repo_root().join("scripts/tests/yt_formats_fixture.py");
    let python = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into());
    let output = Command::new(&python)
        .arg(&script)
        .arg(kind)
        .arg(&tmp)
        .output();
    match output {
        Ok(o) if o.status.success() => {
            let stdout = String::from_utf8_lossy(&o.stdout);
            let line = stdout.lines().rev().find(|l| l.trim_start().starts_with('{'))?;
            let info: FixtureInfo = serde_json::from_str(line).expect("valid fixture JSON");
            Some((tmp, info))
        }
        other => {
            let _ = std::fs::remove_dir_all(&tmp);
            let why = match other {
                Ok(o) => String::from_utf8_lossy(&o.stderr).into_owned(),
                Err(e) => e.to_string(),
            };
            assert!(
                std::env::var_os("CGS_REQUIRE_YT").is_none(),
                "CGS_REQUIRE_YT is set but yt fixture '{kind}' failed: {why}"
            );
            eprintln!("skipping yt_formats_ray_parity::{kind} (needs {python} with yt + h5py): {why}");
            None
        }
    }
}

fn rel_err(a: f64, b: f64) -> f64 {
    (a - b).abs() / a.abs().max(b.abs()).max(1e-300)
}

fn cast_fixed_ray(snap: &cgs_core::GasSnapshot, info: &FixtureInfo, min_samples: usize) -> f64 {
    let s = info.ray_start_centered_kpc;
    let e = info.ray_end_centered_kpc;
    let dx = e[0] - s[0];
    let dy = e[1] - s[1];
    let dz = e[2] - s[2];
    let length_kpc = (dx * dx + dy * dy + dz * dz).sqrt();
    let spec = RaySpec {
        origin_kpc: s,
        direction: [dx / length_kpc, dy / length_kpc, dz / length_kpc],
        length_kpc,
        step_kpc: None,
        num_samples: None,
        redshift: Some(snap.meta.redshift),
        hubble_flow: false,
    };
    let rc = SpatialIndex::build(snap).cast_ray(snap, &spec);
    assert!(
        rc.samples.len() >= min_samples,
        "ray must cross >= {min_samples} cells along z, got {} samples",
        rc.samples.len()
    );
    rc.column_densities_cm2[IonId::HI.index()]
}

fn check_format_ray_parity(kind: &str, expected_format: SimFormat, max_rel_err: f64) {
    check_format_ray_parity_with_min_samples(kind, expected_format, max_rel_err, 8);
}

fn check_format_ray_parity_with_min_samples(
    kind: &str,
    expected_format: SimFormat,
    max_rel_err: f64,
    min_samples: usize,
) {
    let Some((tmp, info)) = make_fixture(kind) else {
        return;
    };
    let loaded = load_hdf5_subvolume(Path::new(&info.path), &SubvolumeFilter::default());
    let _ = std::fs::remove_dir_all(&tmp);
    let (mut snap, stats) = loaded.unwrap_or_else(|e| panic!("{kind}: bridge load failed: {e}"));

    assert_eq!(snap.meta.format, expected_format, "{kind}: SimFormat");
    let reader = stats
        .reader
        .as_deref()
        .unwrap_or_else(|| panic!("{kind}: StreamingLoadStats.reader missing"));
    assert!(
        reader.starts_with("yt ") && reader.contains(&format!("({})", info.dataset_type)),
        "{kind}: unexpected reader string: {reader:?} (expected dataset_type {})",
        info.dataset_type
    );
    assert!((snap.meta.box_size_kpc - info.box_kpc).abs() < 1e-2, "{kind}: box_size_kpc");

    if let Some(yt_nhi) = info.ray_nhi_cm2 {
        // Native H_p0_number_density from yt must reach snap.x_hi without manual overrides.
        assert_eq!(snap.hi_source(), HI_SOURCE_SNAPSHOT, "{kind}: hi_source");
        let rust_nhi = cast_fixed_ray(&snap, &info, min_samples);
        let err = rel_err(rust_nhi, yt_nhi);
        assert!(
            err < max_rel_err,
            "{kind}: N(H I) mismatch vs yt ds.ray: rust={rust_nhi:.6e}, yt={yt_nhi:.6e}, rel_err={err:.4}"
        );
    }

    // Total hydrogen column check (x_HI = 1.0 so HI column integrates n_H * dl identically to yt).
    snap.x_hi = vec![1.0; snap.len()];
    snap.sfr_msun_yr = vec![0.0; snap.len()];
    let rust_nh = cast_fixed_ray(&snap, &info, min_samples);
    let err = rel_err(rust_nh, info.ray_nh_cm2);
    assert!(
        err < max_rel_err,
        "{kind}: N(H) mismatch vs yt ds.ray: rust={rust_nh:.6e}, yt={:.6e}, rel_err={err:.4}",
        info.ray_nh_cm2
    );
}

#[test]
fn flash_astrophysical_ray_matches_yt_within_1_percent() {
    check_format_ray_parity("flash", SimFormat::YtGeneric, 0.01);
}

#[test]
fn amrex_plotfile_ray_matches_yt_within_1_percent() {
    check_format_ray_parity("amrex", SimFormat::YtGeneric, 0.01);
}

#[test]
fn cholla_hdf5_ray_matches_yt_within_1_percent() {
    check_format_ray_parity("cholla", SimFormat::YtGeneric, 0.01);
}

#[test]
fn gadget_multifile_binary_ray_matches_yt() {
    // SPH kernel deposition in yt vs nearest-cell Voronoi ray sampling in cgs-core on a 10^3
    // uniform lattice agrees well within 1% for a constant-density periodic box.
    check_format_ray_parity("gadget_multi", SimFormat::YtGeneric, 0.01);
}

#[test]
fn ytdata_native_hi_ray_matches_yt_within_1_percent() {
    check_format_ray_parity("ytdata_hi", SimFormat::YtGeneric, 0.01);
}

#[test]
fn ramses_native_amr_ray_matches_yt_within_1_percent() {
    check_format_ray_parity("ramses", SimFormat::Ramses, 0.01);
}

#[test]
fn enzo_amr_ray_matches_yt_within_1_percent() {
    check_format_ray_parity("enzo", SimFormat::Enzo, 0.01);
}

#[test]
fn ramses_binary_ray_matches_yt_within_1_percent() {
    check_format_ray_parity_with_min_samples("ramses_binary", SimFormat::Ramses, 0.01, 2);
}

#[test]
fn tipsy_binary_ray_matches_yt_within_1_percent() {
    check_format_ray_parity("tipsy", SimFormat::YtGeneric, 0.01);
}

#[test]
fn yt_periodic_flag_and_multifile_wrapped_bbox_work_end_to_end() {
    let Some((tmp, info)) = make_fixture("flash") else {
        return;
    };
    let path = Path::new(&info.path);
    let (full_snap, _) = load_hdf5_subvolume(path, &SubvolumeFilter::default())
        .expect("full periodic FLASH load");
    assert!(
        full_snap.meta.periodic,
        "uncropped periodic yt dataset must propagate CGS1_FLAG_PERIODIC"
    );
    assert_eq!(full_snap.periodic_box_kpc(), Some(info.box_kpc));

    // Wrapped periodic bbox [70, 80] U [0, 10] on an 8^3 80 kpc box selects 2 * 8 * 8 = 128 cells
    let (cropped, crop_stats) = load_multifile_subvolume_with_bbox(
        path,
        &SubvolumeFilter::default(),
        Some([70.0, 0.0, 0.0, 10.0, 80.0, 80.0]),
    )
    .expect("wrapped periodic bbox through load_multifile_subvolume_with_bbox");
    let _ = std::fs::remove_dir_all(&tmp);
    assert_eq!(cropped.len(), 128);
    assert!(crop_stats.cropped_by_radius);
    assert!(!cropped.meta.periodic, "bbox-cropped snapshot must not claim full periodicity");
    assert!(
        cropped.x_kpc.iter().all(|&x| x.abs() <= 10.0),
        "recentered x_kpc around wrapped seam must lie in [-10, 10]"
    );
}
