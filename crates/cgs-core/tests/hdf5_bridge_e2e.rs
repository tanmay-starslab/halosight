//! End-to-end HDF5 import through `scripts/hdf5_mmap_bridge.py` on a synthetic TNG/FIRE cutout.
//!
//! The fixture is written at test time by `scripts/tests/hdf5_fixture.py` (needs python3 + h5py).
//! Without them the test prints a skip notice and returns, unless `CGS_REQUIRE_H5` is set (CI),
//! in which case the missing toolchain is a failure.

use cgs_core::io::multifile::{
    build_sidecar_index, compute_deferred_star_hsml, load_hdf5_subvolume_deferring_star_hsml,
    load_multifile_subvolume_with_bbox, store_deferred_star_hsml,
    DEFERRED_STAR_HSML_PLACEHOLDER_KPC,
};
use cgs_core::{load_hdf5_subvolume, SimFormat, SubvolumeFilter};
use std::path::{Path, PathBuf};
use std::process::Command;

// CODATA 2018 proton mass and exact SI-2019 Boltzmann constant, in CGS.
const M_P: f64 = 1.672_621_923_69e-24;
const K_B: f64 = 1.380_649e-16;
/// Bridge fallback hydrogen fraction (TNG fixture has no per-cell value).
const X_H_DEFAULT: f64 = 0.76;
/// FIRE fixture helium column, Metallicity[:, 1]; the bridge uses X_H = 1 - Z - Y.
const FIRE_HELIUM: f64 = 0.25;
/// App-wide solar metallicity convention, applied to every code (Asplund et al. 2009, as adopted
/// by Pillepich et al. 2018 for TNG). FIRE-2 papers normalise to 0.02 (Hopkins et al. 2018).
const Z_SUN: f64 = 0.0127;
const UNIT_LENGTH_CM: f64 = 3.085_677_581_491_367e21;
// Mass and velocity units are 2x the Gadget defaults on purpose (see hdf5_fixture.py).
const UNIT_MASS_G: f64 = 2.0 * 1.988_409_870_698_051e43;
const UNIT_VEL_CMS: f64 = 2.0e5;
// The SIMBA fixture has no Unit* attributes, like real SIMBA snapshots: GIZMO defaults apply.
const GIZMO_UNIT_MASS_G: f64 = 1.988_409_870_698_051e43;
const GIZMO_UNIT_VEL_CMS: f64 = 1.0e5;
const SWIFT_KERNEL_GAMMA_M4: f64 = 1.825_741_858_350_553_8; // sqrt(10 / 3)
const A: f64 = 0.5; // Redshift = 1
const H: f64 = 0.7;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// Write the fixture, or return `None` (skip) when python3/h5py is unavailable.
/// `tag` keeps the file name unique per test, since tests run in parallel and delete their file.
fn write_fixture(flavor: &str, tag: &str) -> Option<PathBuf> {
    write_fixture_with_stars(flavor, tag, 0)
}

/// [`write_fixture`] plus `n_stars` PartType4 stars without `StellarHsml`.
fn write_fixture_with_stars(flavor: &str, tag: &str, n_stars: usize) -> Option<PathBuf> {
    let ext = if flavor == "fire_snapdir" { "" } else { ".hdf5" };
    let out = std::env::temp_dir().join(format!(
        "cgs_bridge_e2e_{}_{tag}_{flavor}{ext}",
        std::process::id()
    ));
    let script = repo_root().join("scripts/tests/hdf5_fixture.py");
    let python = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into());
    let status = Command::new(&python)
        .arg(&script)
        .arg(&out)
        .arg(flavor)
        .arg(n_stars.to_string())
        .output();
    match status {
        Ok(o) if o.status.success() => Some(out),
        other => {
            let why = match other {
                Ok(o) => String::from_utf8_lossy(&o.stderr).into_owned(),
                Err(e) => e.to_string(),
            };
            assert!(
                std::env::var_os("CGS_REQUIRE_H5").is_none(),
                "CGS_REQUIRE_H5 is set but the HDF5 fixture could not be written: {why}"
            );
            eprintln!("skipping HDF5 bridge e2e test (needs {python} with numpy + h5py): {why}");
            None
        }
    }
}

fn check_flavor(flavor: &str, format_ok: fn(&SimFormat) -> bool) {
    let Some(path) = write_fixture(flavor, "units") else {
        return;
    };
    let result = load_hdf5_subvolume(&path, &SubvolumeFilter::default());
    let _ = std::fs::remove_file(&path);
    let (snap, stats) = result.expect("bridge should load the synthetic cutout");

    assert_eq!(snap.len(), 64);
    assert_eq!(stats.cells_loaded, 64);
    assert!(
        format_ok(&snap.meta.format),
        "{flavor}: got {:?}",
        snap.meta.format
    );
    assert!((snap.meta.redshift - 1.0).abs() < 1e-9);
    // Header cosmology (fixture: HubbleParam 0.7, Omega0 0.3089, OmegaLambda 0.6911) must reach
    // SnapshotMeta through the bridge's stats line, not fall back to Planck 2018.
    let cosmo = snap.meta.cosmology.expect("comoving header cosmology lost in the bridge");
    assert_eq!((cosmo.h0_kms_mpc, cosmo.omega_m), (100.0 * H, 0.3089));

    let rel = |got: f32, want: f64| ((got as f64 - want) / want).abs();
    let has_elem_block = matches!(flavor, "fire" | "simba" | "eagle" | "swift");
    let has_per_cell_xh = matches!(flavor, "fire" | "simba" | "eagle" | "swift");
    // GIZMO/EAGLE element fractions carry the per-cell X_H block (CGS1 flag 1 << 7, #1448); the
    // trailer after it (disk frame, star count) must still decode.
    let el = snap.element_abundances.as_ref();
    assert_eq!(el.is_some(), has_elem_block, "{flavor}: element block");
    if let Some(el) = el {
        assert_eq!(el.h_frac.len(), 64, "{flavor}: X_H block");
        assert_eq!(
            snap.abundance_source(),
            cgs_core::snapshot::ABUNDANCE_SOURCE_TRACKED
        );
    }
    let unit = |v: [f64; 3]| (v.iter().map(|x| x * x).sum::<f64>().sqrt() - 1.0).abs() < 1e-6;
    assert!(
        unit(snap.meta.xhat) && unit(snap.meta.lhat),
        "{flavor}: disk frame after X_H block"
    );
    assert!(
        snap.stars.as_ref().is_none_or(|s| s.is_empty()),
        "{flavor}: star trailer"
    );
    if flavor == "ramses" {
        assert_eq!(snap.meta.eeos_reconstructed_cells, 0, "ramses has no eEOS");
    }
    let (unit_mass_g, unit_vel_cms) = if flavor == "simba" {
        (GIZMO_UNIT_MASS_G, GIZMO_UNIT_VEL_CMS)
    } else {
        (UNIT_MASS_G, UNIT_VEL_CMS)
    };
    let h_coord = if flavor == "swift" { 1.0 } else { H };
    for i in 0..64 {
        let fi = i as f64;
        let ix = (i % 4) as f64;
        let iy = ((i / 4) % 4) as f64;
        let iz = (i / 16) as f64;

        // Displacement from cell 0 is rotation/recentre invariant: 10 code length steps * a / h_coord.
        let dx = snap.x_kpc[i] - snap.x_kpc[0];
        let dy = snap.y_kpc[i] - snap.y_kpc[0];
        let dz = snap.z_kpc[i] - snap.z_kpc[0];
        let got_d = ((dx * dx + dy * dy + dz * dz) as f64).sqrt();
        let want_d = 10.0 * (ix * ix + iy * iy + iz * iz).sqrt() * A / h_coord;
        assert!(
            (got_d - want_d).abs() < 1e-4,
            "{flavor} cell {i}: d={got_d} want {want_d}"
        );

        let z_frac = 0.0127 * (1.0 + fi) / 64.0;
        let x_h = if has_per_cell_xh {
            1.0 - z_frac - FIRE_HELIUM
        } else {
            X_H_DEFAULT
        };
        let rho_scale = if flavor == "swift" { 0.5 } else { 1.0 };
        let rho_cgs =
            rho_scale * 5e-7 * (1.0 + fi) * unit_mass_g / UNIT_LENGTH_CM.powi(3) * h_coord * h_coord
                / A.powi(3);
        let nh = rho_cgs * x_h / M_P;
        assert!(
            rel(snap.nh_cm3[i], nh) < 1e-5,
            "{flavor} cell {i}: nH={} want {nh}",
            snap.nh_cm3[i]
        );

        let xe = if matches!(flavor, "swift" | "ramses") {
            1.16 // no ElectronAbundance in SWIFT/RAMSES fixtures -> fully ionised fallback
        } else {
            1.0 + 0.01 * fi
        };
        let u_scale = if flavor == "swift" {
            unit_vel_cms.powi(2) / A.powi(2)
        } else {
            unit_vel_cms.powi(2)
        };
        let mu = 4.0 / (1.0 + 3.0 * x_h + 4.0 * x_h * xe);
        let temp = (2.0 / 3.0) * 100.0 * (1.0 + fi) * u_scale * mu * M_P / K_B;
        assert!(
            rel(snap.temp_k[i], temp) < 1e-5,
            "{flavor} cell {i}: T={} want {temp}",
            snap.temp_k[i]
        );

        let zsun = z_frac / Z_SUN;
        assert!(
            rel(snap.metallicity_zsun[i], zsun) < 1e-5,
            "{flavor} cell {i}: Z={}",
            snap.metallicity_zsun[i]
        );

        if snap.has_ne() {
            assert!(
                rel(snap.ne_cm3[i], nh * xe) < 1e-5,
                "{flavor} cell {i}: ne={}",
                snap.ne_cm3[i]
            );
        }

        if flavor == "simba" {
            // x_HI from NeutralHydrogenAbundance (GrackleHI = 0.5 must not be used); dust from
            // Dust_Masses = 1e-7 code mass, with the bridge's 1 Msun = 1.98847e33 g.
            assert!(
                rel(snap.x_hi[i], 0.01 * (1.0 + fi)) < 1e-6,
                "simba cell {i}: x_HI"
            );
            let dust = 1e-7 * GIZMO_UNIT_MASS_G / cgs_core::universal_import::MSUN_G / H;
            assert!(rel(snap.dust_msun[i], dust) < 1e-5, "simba cell {i}: dust");
        }

        if let Some(el) = snap.element_abundances.as_ref() {
            assert!(
                rel(el.h_frac[i], x_h) < 1e-6,
                "{flavor} cell {i}: X_H={}",
                el.h_frac[i]
            );
        }

        if matches!(flavor, "fire" | "simba" | "eagle" | "gadget4") {
            // SmoothingLength = 5 ckpc/h (SIMBA: wins over AGS-Softening = 0.5).
            assert!(
                rel(snap.hsml_kpc[i], 5.0 * A / H) < 1e-5,
                "{flavor} cell {i}: hsml={}",
                snap.hsml_kpc[i]
            );
        } else if flavor == "swift" {
            // SWIFT SmoothingLengths = 5 ckpc scaled by M4 kernel_gamma to support radius H.
            assert!(
                rel(snap.hsml_kpc[i], 5.0 * A * SWIFT_KERNEL_GAMMA_M4) < 1e-5,
                "swift cell {i}: hsml={}",
                snap.hsml_kpc[i]
            );
        } else if flavor == "ramses" {
            let mass_g = 1e-5 * unit_mass_g / H;
            let vol_cm3 = mass_g / rho_cgs;
            let r_cm = (3.0 * vol_cm3 / (4.0 * std::f64::consts::PI)).cbrt();
            let want_hsml = (2.0 * r_cm / UNIT_LENGTH_CM).max(1e-3);
            assert!(
                rel(snap.hsml_kpc[i], want_hsml) < 1e-5,
                "ramses cell {i}: hsml={} want {want_hsml}",
                snap.hsml_kpc[i]
            );
        } else if flavor == "gadget4" {
            let b_scale =
                (H / (A * A)) * (unit_mass_g / UNIT_LENGTH_CM.powi(3)).sqrt() * unit_vel_cms * 1.0e6;
            assert!(
                rel(snap.bx_ug[i], 3.0e-6 * b_scale) < 1e-5,
                "gadget4 cell {i}: bx_ug={}",
                snap.bx_ug[i]
            );
            assert!(
                rel(snap.by_ug[i], 4.0e-6 * b_scale) < 1e-5,
                "gadget4 cell {i}: by_ug={}",
                snap.by_ug[i]
            );
            assert!(
                snap.bz_ug[i].abs() < 1e-12,
                "gadget4 cell {i}: bz_ug={}",
                snap.bz_ug[i]
            );
        }
    }
}

#[test]
fn hdf5_bridge_tng_cutout_units_end_to_end() {
    check_flavor("tng", |f| matches!(f, SimFormat::ArepoTng));
}

#[test]
fn hdf5_bridge_fire_cutout_units_end_to_end() {
    check_flavor("fire", |f| matches!(f, SimFormat::GizmoFire));
}

#[test]
fn hdf5_bridge_simba_cutout_units_end_to_end() {
    check_flavor("simba", |f| matches!(f, SimFormat::Simba));
}

#[test]
fn hdf5_bridge_eagle_cutout_units_end_to_end() {
    check_flavor("eagle", |f| matches!(f, SimFormat::Eagle));
}

#[test]
fn hdf5_bridge_swift_cutout_units_end_to_end() {
    check_flavor("swift", |f| matches!(f, SimFormat::Swift));
}

#[test]
fn hdf5_bridge_ramses_cutout_units_end_to_end() {
    check_flavor("ramses", |f| matches!(f, SimFormat::Ramses));
}

#[test]
fn hdf5_bridge_gadget4_cutout_units_end_to_end() {
    assert!(SimFormat::Gadget4.uses_eeos());
    check_flavor("gadget4", |f| matches!(f, SimFormat::Gadget4));
}

/// #1412: the core loader passes `--center x,y,z` as its own argv entry, and a negative first
/// coordinate used to make the bridge's argparse exit before reading any data.
#[test]
fn hdf5_bridge_negative_center_crop_end_to_end() {
    let Some(path) = write_fixture("tng", "negative_center") else {
        return;
    };
    // Cell 0 sits at 500 ckpc/h per axis; its periodic image one box (1000 ckpc/h) down is
    // all-negative. A radius just above the 10 ckpc/h grid step keeps cell 0 and its 3 face
    // neighbours; the next cells are sqrt(2) steps away.
    let to_kpc = A / H;
    let c = (500.0 - 1000.0) * to_kpc;
    let filter = SubvolumeFilter {
        center_kpc: Some([c, c, c]),
        radius_kpc: Some(1.05 * 10.0 * to_kpc),
        max_cells: None,
    };
    let result = load_hdf5_subvolume(&path, &filter);
    let _ = std::fs::remove_file(&path);
    let (snap, stats) = result.expect("bridge should accept a negative crop centre");
    assert_eq!(snap.len(), 4);
    assert_eq!(stats.cells_loaded, 4);
}

/// Deferring the stellar 16-NN smoothing lengths and filling them later must reproduce the eager
/// load exactly: same CGS1 bytes for every gas, star and frame field.
#[test]
fn deferred_star_hsml_fill_matches_eager_load_bit_for_bit() {
    const N_STARS: usize = 600; // >= 17, so the bridge takes the scipy cKDTree branch
    let Some(path) = write_fixture_with_stars("tng", "starhsml", N_STARS) else {
        return;
    };
    let npy = std::env::temp_dir().join(format!(
        "cgs_bridge_e2e_{}_starhsml.npy",
        std::process::id()
    ));
    let filter = SubvolumeFilter::default();
    let eager = load_hdf5_subvolume(&path, &filter);
    let deferred = load_hdf5_subvolume_deferring_star_hsml(&path, &filter, None, &npy);
    let _ = std::fs::remove_file(&path);
    let (eager, _) = eager.expect("eager bridge load");
    let (mut snap, _, was_deferred, slot) = deferred.expect("deferred bridge load");
    assert!(slot.is_none(), "no cache, no slot");
    assert!(was_deferred, "fixture stars have no StellarHsml, so the kNN must be deferred");

    let stars = snap.stars.as_mut().expect("fixture has stars");
    assert_eq!(stars.len(), N_STARS);
    assert!(stars
        .hsml_kpc
        .iter()
        .all(|&h| h == DEFERRED_STAR_HSML_PLACEHOLDER_KPC));
    let filled = compute_deferred_star_hsml(&npy, stars.len());
    // A star-count mismatch is an error, never a silent partial fill.
    let mismatch = compute_deferred_star_hsml(&npy, N_STARS + 1);
    let _ = std::fs::remove_file(&npy);
    assert!(mismatch.unwrap_err().to_string().contains("bytes for"));
    stars.hsml_kpc = filled.expect("deferred star hsml");

    let eager_h = &eager.stars.as_ref().unwrap().hsml_kpc;
    assert!(eager_h.iter().any(|&h| h != DEFERRED_STAR_HSML_PLACEHOLDER_KPC));
    assert_eq!(
        snap.stars.as_ref().unwrap().hsml_kpc.iter().map(|h| h.to_bits()).collect::<Vec<_>>(),
        eager_h.iter().map(|h| h.to_bits()).collect::<Vec<_>>()
    );
    assert_eq!(snap.meta.cosmology, eager.meta.cosmology);
    assert_eq!(snap.to_cgs1_bytes().unwrap(), eager.to_cgs1_bytes().unwrap());

    // So is a missing coordinates file.
    let err = compute_deferred_star_hsml(&npy, N_STARS).unwrap_err();
    assert!(err.to_string().contains("deferred star hsml"), "{err}");
}

/// Bridge snapshot cache parity: the second open is served from the cache and gives the same
/// snapshot bytes, meta and stats as the bridge run; touching the source makes it miss again.
#[test]
fn hdf5_bridge_snapshot_cache_parity() {
    use cgs_core::derived_cache::DerivedDiskCache;
    use cgs_core::io::multifile::load_hdf5_subvolume_cached;
    let Some(path) = write_fixture("tng", "snapcache") else {
        return;
    };
    let root = std::env::temp_dir().join(format!("cgs_bridge_snapcache_{}", std::process::id()));
    let cache = DerivedDiskCache::in_dir(&root).with_max_mb(64);
    let filter = SubvolumeFilter::default();
    let fresh = load_hdf5_subvolume_cached(&path, &filter, Some(&cache)).expect("bridge run");
    assert_eq!(cache.stats().writes, 1);
    let hit = load_hdf5_subvolume_cached(&path, &filter, Some(&cache)).expect("cache hit");
    assert_eq!(cache.stats().hits, 1);
    let uncached = load_hdf5_subvolume(&path, &filter).expect("no cache");
    for (label, other) in [("hit", &hit), ("uncached", &uncached)] {
        assert_eq!(
            fresh.0.to_cgs1_bytes().unwrap(),
            other.0.to_cgs1_bytes().unwrap(),
            "{label}: snapshot arrays differ"
        );
        assert_eq!(
            serde_json::to_string(&fresh.0.meta).unwrap(),
            serde_json::to_string(&other.0.meta).unwrap(),
            "{label}: meta differs"
        );
        let strip = |s: &cgs_core::StreamingLoadStats| {
            let mut s = s.clone();
            s.elapsed_ms = 0.0;
            serde_json::to_string(&s).unwrap()
        };
        assert_eq!(strip(&fresh.1), strip(&other.1), "{label}: stats differ");
    }
    assert!(fresh.0.meta.cosmology.is_some(), "cosmology must survive the cache");
    // The fixture has no Velocities, so the bridge warns; the hit's stats (compared above) keep it.
    assert!(
        fresh.1.unit_warnings.iter().any(|w| w.contains("Velocities")),
        "unit_warnings must reach StreamingLoadStats: {:?}",
        fresh.1.unit_warnings
    );

    let f = std::fs::File::options().write(true).open(&path).unwrap();
    f.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(5))
        .unwrap();
    drop(f);
    load_hdf5_subvolume_cached(&path, &filter, Some(&cache)).expect("rerun after touch");
    assert_eq!(cache.stats().writes, 2, "touched source must not be served from the cache");

    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_dir_all(&root);
}

/// A deferred open served from the snapshot cache must restore the star coordinates under the
/// new per-open path, so the fill still gives the eager values; losing them forces a bridge run.
/// Once a fill is stored in its slot, later opens come back filled and skip the kNN.
#[test]
fn deferred_star_hsml_survives_the_snapshot_cache() {
    use cgs_core::derived_cache::DerivedDiskCache;
    const N_STARS: usize = 600;
    let Some(path) = write_fixture_with_stars("tng", "starcache", N_STARS) else {
        return;
    };
    let tmp = std::env::temp_dir();
    let pid = std::process::id();
    let root = tmp.join(format!("cgs_bridge_starcache_{pid}"));
    let cache = DerivedDiskCache::in_dir(&root).with_max_mb(64);
    let filter = SubvolumeFilter::default();
    let npy1 = tmp.join(format!("cgs_bridge_starcache_{pid}_1.npy"));
    let npy2 = tmp.join(format!("cgs_bridge_starcache_{pid}_2.npy"));

    let (fresh, _, d1, slot1) =
        load_hdf5_subvolume_deferring_star_hsml(&path, &filter, Some(&cache), &npy1).unwrap();
    assert!(d1);
    assert_eq!(cache.stats().writes, 2, "CGS1 entry plus star-coordinates entry");
    let (mut hit, _, d2, slot2) =
        load_hdf5_subvolume_deferring_star_hsml(&path, &filter, Some(&cache), &npy2).unwrap();
    assert!(d2, "a cache hit must write the coordinates to the new path");
    let slot = slot1.expect("a stored deferred run has a slot");
    assert_eq!(slot2.as_ref(), Some(&slot), "per-open coordinate paths share one slot");
    assert_eq!(cache.stats().hits, 2, "per-open coordinate paths must share one entry");
    assert_eq!(fresh.to_cgs1_bytes().unwrap(), hit.to_cgs1_bytes().unwrap());
    assert_eq!(std::fs::read(&npy1).unwrap(), std::fs::read(&npy2).unwrap());

    let stars = hit.stars.as_mut().unwrap();
    stars.hsml_kpc = compute_deferred_star_hsml(&npy2, N_STARS).unwrap();
    let (eager, _) = load_hdf5_subvolume(&path, &filter).unwrap();
    assert_eq!(hit.to_cgs1_bytes().unwrap(), eager.to_cgs1_bytes().unwrap());

    // Drop only the coordinates entry: the next deferred open must rerun the bridge.
    let coords = std::fs::read(&npy1).unwrap();
    let mut removed = 0;
    for sub in std::fs::read_dir(&root).unwrap().flatten() {
        for e in std::fs::read_dir(sub.path()).into_iter().flatten().flatten() {
            if std::fs::read(e.path()).is_ok_and(|b| b == coords) {
                std::fs::remove_file(e.path()).unwrap();
                removed += 1;
            }
        }
    }
    assert_eq!(removed, 1);
    let writes = cache.stats().writes;
    let (_, _, d3, slot3) =
        load_hdf5_subvolume_deferring_star_hsml(&path, &filter, Some(&cache), &npy2).unwrap();
    assert!(d3 && npy2.is_file());
    assert!(cache.stats().writes > writes, "a hit without coordinates must be a miss");
    assert_eq!(slot3.as_ref(), Some(&slot));

    // After the first fill is stored, the next open is a hit with the stars already filled:
    // no coordinates file, no slot, eager bytes.
    let filled = &hit.stars.as_ref().unwrap().hsml_kpc;
    store_deferred_star_hsml(&cache, &slot, filled).unwrap();
    let npy3 = tmp.join(format!("cgs_bridge_starcache_{pid}_3.npy"));
    let writes = cache.stats().writes;
    let (warm, _, d4, slot4) =
        load_hdf5_subvolume_deferring_star_hsml(&path, &filter, Some(&cache), &npy3).unwrap();
    assert!(!d4 && slot4.is_none() && !npy3.exists(), "a stored fill must not defer again");
    assert_eq!(cache.stats().writes, writes, "served from the cache, no bridge run");
    assert_eq!(warm.to_cgs1_bytes().unwrap(), eager.to_cgs1_bytes().unwrap());

    for p in [&path, &npy1, &npy2] {
        let _ = std::fs::remove_file(p);
    }
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn hdf5_bridge_periodic_center_gt_1_5_box_via_cgs_idx_and_wrapped_bbox_end_to_end() {
    use cgs_core::io::brick_index::{morton3_from_pos, BrickDirectory, SpatialBrick};
    use cgs_core::io::multifile::{
        canonical_sidecar_index_path, load_multifile_subvolume_with_bbox, resolve_snapshot_shards,
    };

    let Some(path) = write_fixture("tng", "periodic_wrap_idx") else {
        return;
    };
    // TNG fixture has BoxSize=1000 ckpc/h, a=0.5, h=0.7 -> physical box_size_kpc = 1000 * 0.5 / 0.7
    // (meta.box_size_kpc is shrunk to the subhalo cutout extent, while periodic wrapping uses Header BoxSize).
    let (full, _) = load_hdf5_subvolume(&path, &SubvolumeFilter::default()).unwrap();
    let shard_set = resolve_snapshot_shards(&path).unwrap();
    let idx_path = canonical_sidecar_index_path(&shard_set);
    let box_kpc = 1000.0_f64 * 0.5 / 0.7;
    let cx = full.meta.center_kpc[0];
    let cy = full.meta.center_kpc[1];
    let cz = full.meta.center_kpc[2];

    // Write a .cgs-idx covering the galaxy cluster near `center_kpc`
    let brick = SpatialBrick {
        key: morton3_from_pos(
            [cx as f32, cy as f32, cz as f32],
            [0.0; 3],
            [box_kpc as f32; 3],
        ),
        shard_idx: 0,
        cell_offset: 0,
        cell_count: full.len() as u32,
        bbox_min: [(cx - 50.0).max(0.0) as f32, (cy - 50.0).max(0.0) as f32, (cz - 50.0).max(0.0) as f32],
        bbox_max: [(cx + 50.0).min(box_kpc) as f32, (cy + 50.0).min(box_kpc) as f32, (cz + 50.0).min(box_kpc) as f32],
    };
    let dir = BrickDirectory::new([0.0; 3], [box_kpc as f32; 3], 1, vec![brick]);
    dir.write_to_file(&idx_path).unwrap();

    // 1. Sphere center at > 1.5 * box_kpc (`cx + 2 * box_kpc`) must wrap and NOT return empty!
    let shifted_filter = SubvolumeFilter {
        center_kpc: Some([cx + 2.0 * box_kpc, cy, cz]),
        radius_kpc: Some(60.0),
        max_cells: None,
    };
    let (shifted, stats) = load_hdf5_subvolume(&path, &shifted_filter).unwrap();
    assert!(
        !shifted.is_empty(),
        "center > 1.5*BoxSize must wrap through .cgs-idx and load gas cells"
    );
    assert!(stats.shards_read >= 1);

    // 2. load_multifile_subvolume_with_bbox with wrapped (min > max) periodic bbox forwards --bbox
    //    to the bridge instead of post-filtering disk-rotated coordinates.
    let wrapped_bbox = [
        cx + 0.9 * box_kpc,
        (cy - 40.0).rem_euclid(box_kpc),
        (cz - 40.0).rem_euclid(box_kpc),
        (cx + 40.0).rem_euclid(box_kpc),
        (cy + 40.0).rem_euclid(box_kpc),
        (cz + 40.0).rem_euclid(box_kpc),
    ];
    assert!(wrapped_bbox[0] > wrapped_bbox[3], "expected wrapped min > max bbox");
    let (bbox_snap, _) =
        load_multifile_subvolume_with_bbox(&path, &SubvolumeFilter::default(), Some(wrapped_bbox))
            .expect("wrapped periodic bbox on HDF5 must succeed");
    assert!(!bbox_snap.is_empty(), "wrapped periodic bbox must retain cells");

    let _ = std::fs::remove_file(&idx_path);
    let _ = std::fs::remove_file(&path);
}

#[test]
fn swift_native_direct_format_id_eeos_parity_and_virtual_shard_multifile() {
    use cgs_core::universal_import::{
        convert_to_gas_snapshot, inspect_parsed_dataset, load_native_snapshot_direct,
        parse_dataset_path, MPC_CM, MSUN_G, M_PROTON_G,
    };

    let python = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into());
    let dir = std::env::temp_dir().join(format!("cgs_swift_e2e_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let h5_path = dir.join("swift_eeos.hdf5");
    let json_path = dir.join("swift_eeos.swift.json");
    let shard_dir = dir.join("colibre_snap");
    let _ = std::fs::create_dir_all(&shard_dir);

    let yr_to_s = cgs_core::reionization::YR_TO_S;
    let gyr_s = 1.0e9 * yr_to_s;
    let u_m = 1.0e10 * MSUN_G;
    let u_l = MPC_CM;
    let u_rho = u_m / (u_l * u_l * u_l);
    // n_H = 0.05 cm^-3 with Z = 1.5 Z_sun: below Gadget4's 0.085 floor, above EAGLE/SWIFT's ~0.021 floor!
    let nh_target = 0.05_f64;
    let x_h = 0.76_f64;
    let a = 0.5_f64;
    let rho_code = (nh_target * M_PROTON_G / x_h) * a.powi(3) / u_rho;
    let z_mass_frac = 1.5 * cgs_core::snapshot::Z_SOLAR_MASS_FRAC;

    let script = r#"
import sys, h5py, numpy as np
h5_path, shard_dir, u_l, u_m, gyr_s, rho_code, z_frac = (
    sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]),
    float(sys.argv[5]), float(sys.argv[6]), float(sys.argv[7]),
)
def write_swift_h5(path, coords, is_virtual=False):
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 1.0
        hdr.attrs["Scale-factor"] = 0.5
        hdr.attrs["BoxSize"] = np.array([2.0, 2.0, 2.0], dtype=np.float64)
        hdr.attrs["NumFilesPerSnapshot"] = 1 if is_virtual else 2
        hdr.attrs["NumPart_ThisFile"] = np.array([len(coords), 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([8 if not is_virtual else 8, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["Cosmological run"] = 1
        f.create_group("Code").attrs["Code"] = "SWIFT"
        u = f.create_group("Units")
        u.attrs["Unit length in cgs (U_L)"] = u_l
        u.attrs["Unit mass in cgs (U_M)"] = u_m
        u.attrs["Unit time in cgs (U_t)"] = gyr_s
        c = f.create_group("Cosmology")
        c.attrs["h"] = 0.6777
        c.attrs["Omega_m"] = 0.307
        c.attrs["Omega_lambda"] = 0.693
        c.attrs["Redshift"] = 1.0
        c.attrs["Scale-factor"] = 0.5
        f.create_group("HydroScheme").attrs["Kernel function"] = "Cubic spline (M4)"
        p0 = f.create_group("PartType0")
        n = len(coords)
        p0.create_dataset("Coordinates", data=np.array(coords, dtype=np.float64))
        p0.create_dataset("Velocities", data=np.zeros((n, 3), dtype=np.float64))
        p0.create_dataset("Densities", data=np.full(n, rho_code, dtype=np.float64))
        p0.create_dataset("Temperatures", data=np.full(n, 1.0e6, dtype=np.float64))
        p0.create_dataset("Masses", data=np.full(n, 1.0e-4, dtype=np.float64))
        p0.create_dataset("SmoothingLengths", data=np.full(n, 0.002, dtype=np.float64))
        p0.create_dataset("SmoothedMetalMassFractions", data=np.full(n, z_frac, dtype=np.float64))
        p0.create_dataset("StarFormationRates", data=np.full(n, 0.25, dtype=np.float64))

write_swift_h5(h5_path, [[0.1, 0.1, 0.1], [0.9, 0.1, 0.1], [0.1, 0.9, 0.1], [0.1, 0.1, 0.9]], is_virtual=True)
# Virtual master + 2 shards in shard_dir
import os
write_swift_h5(os.path.join(shard_dir, "colibre_0010.hdf5"), [[0.5, 0.5, 0.5]], is_virtual=True)
write_swift_h5(os.path.join(shard_dir, "colibre_0010.0.hdf5"), [[0.1, 0.1, 0.1], [0.2, 0.1, 0.1], [0.1, 0.2, 0.1], [0.1, 0.1, 0.2]])
write_swift_h5(os.path.join(shard_dir, "colibre_0010.1.hdf5"), [[0.3, 0.1, 0.1], [0.4, 0.1, 0.1], [0.3, 0.2, 0.1], [0.3, 0.1, 0.2]])
"#;
    let out = std::process::Command::new(&python)
        .arg("-c")
        .arg(script)
        .arg(&h5_path)
        .arg(&shard_dir)
        .arg(u_l.to_string())
        .arg(u_m.to_string())
        .arg(gyr_s.to_string())
        .arg(rho_code.to_string())
        .arg(z_mass_frac.to_string())
        .output();
    match out {
        Ok(o) if o.status.success() => {}
        other => {
            eprintln!("skipping swift e2e test (needs python3 + h5py + numpy): {other:?}");
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
    }

    // 1. load_native_snapshot_direct reports format_id == "swift_hdf5", SimFormat::Swift, and eEOS clamps
    let (snap_h5, diag_h5) = load_native_snapshot_direct(&h5_path, None, None).unwrap();
    assert_eq!(snap_h5.meta.format, SimFormat::Swift);
    assert_eq!(diag_h5.format_id, "swift_hdf5");
    assert_eq!(snap_h5.meta.eeos_reconstructed_cells, 4);
    assert!(snap_h5.temp_k.iter().all(|&t| t < 1.0e5));
    assert!((snap_h5.metallicity_zsun[0] as f64 - 1.5).abs() < 1e-4);
    assert!((snap_h5.sfr_msun_yr[0] as f64 - 2.5).abs() < 1e-4);

    // 2. Identical .swift.json produces matching SimFormat::Swift and eEOS clamping
    let swift_json = serde_json::json!({
        "code": "SWIFT",
        "Header": { "Redshift": 1.0, "Scale-factor": 0.5, "BoxSize": [2.0, 2.0, 2.0], "Cosmological run": 1 },
        "Units": { "Unit length in cgs (U_L)": u_l, "Unit mass in cgs (U_M)": u_m, "Unit time in cgs (U_t)": gyr_s },
        "Cosmology": { "h": 0.6777, "Omega_m": 0.307, "Omega_lambda": 0.693, "Redshift": 1.0, "Scale-factor": 0.5 },
        "HydroScheme": { "Kernel function": "Cubic spline (M4)" },
        "PartType0": {
            "Coordinates": [[0.1, 0.1, 0.1], [0.9, 0.1, 0.1], [0.1, 0.9, 0.1], [0.1, 0.1, 0.9]],
            "Velocities": vec![[0.0, 0.0, 0.0]; 4],
            "Densities": vec![rho_code; 4],
            "Temperatures": vec![1.0e6; 4],
            "Masses": vec![1.0e-4; 4],
            "SmoothingLengths": vec![0.002; 4],
            "SmoothedMetalMassFractions": vec![z_mass_frac; 4],
            "StarFormationRates": vec![0.25; 4]
        }
    });
    std::fs::write(&json_path, swift_json.to_string()).unwrap();
    let raw_json = parse_dataset_path(&json_path).unwrap();
    let rep_json = inspect_parsed_dataset(&raw_json, None, None).unwrap();
    let (mut snap_json, diag_json) =
        convert_to_gas_snapshot(&raw_json, &rep_json.suggested_mapping, &rep_json.suggested_units, None)
            .unwrap();
    let _ = snap_json.apply_eeos_cold_phase();
    assert_eq!(snap_json.meta.format, SimFormat::Swift);
    assert_eq!(diag_json.format_id, "swift_hdf5");
    assert_eq!(snap_json.meta.eeos_reconstructed_cells, snap_h5.meta.eeos_reconstructed_cells);
    assert!(((snap_json.temp_k[0] - snap_h5.temp_k[0]) / snap_h5.temp_k[0]).abs() < 1e-4);
    assert!(((snap_json.sfr_msun_yr[0] - snap_h5.sfr_msun_yr[0]) / snap_h5.sfr_msun_yr[0]).abs() < 1e-4);
    assert!(((snap_json.meta.box_size_kpc - snap_h5.meta.box_size_kpc) / snap_h5.meta.box_size_kpc).abs() < 1e-5);

    // 3. SWIFT multi-file virtual .hdf5 + .0.hdf5..1.hdf5 shards load cleanly
    let (snap_multi, stats_multi) = load_hdf5_subvolume(&shard_dir, &SubvolumeFilter::default()).unwrap();
    assert_eq!(stats_multi.shards_total, 2);
    assert_eq!(stats_multi.shards_read, 2);
    assert_eq!(snap_multi.len(), 8);
    assert_eq!(snap_multi.meta.format, SimFormat::Swift);
    assert!((snap_multi.metallicity_zsun[0] as f64 - 1.5).abs() < 1e-4);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn hdf5_bridge_fire2_multishard_snapdir_with_stars_end_to_end() {
    let Some(snapdir) = write_fixture_with_stars("fire_snapdir", "snapdir", 24) else {
        return;
    };
    let result = load_hdf5_subvolume(&snapdir, &SubvolumeFilter::default());
    let _ = std::fs::remove_dir_all(&snapdir);
    let (snap, stats) = result.expect("multi-shard FIRE-2 snapdir load");
    assert_eq!(snap.meta.format, SimFormat::GizmoFire);
    assert_eq!(snap.len(), 64);
    assert_eq!(stats.shards_total, 2);
    assert_eq!(stats.shards_read, 2);
    let stars = snap.stars.as_ref().expect("PartType4 stars from shard 1");
    assert_eq!(stars.len(), 24);
    assert!(stars.age_gyr.iter().all(|&a| a.is_finite() && a > 0.0));
    assert!(stars
        .metallicity_zsun
        .iter()
        .all(|&z| (z - 1.0).abs() < 1e-4));
}

#[test]
fn hdf5_bridge_fire2_and_nonmetal_gizmo_skip_eeos_clamp_end_to_end() {
    for flavor in ["fire_dense", "fire_nonmetal"] {
        let Some(path) = write_fixture(flavor, "eeos_bypass") else {
            return;
        };
        let result = load_hdf5_subvolume(&path, &SubvolumeFilter::default());
        let _ = std::fs::remove_file(&path);
        let (snap, _) = result.expect("dense GIZMO/FIRE-2 load");
        assert_eq!(snap.meta.format, SimFormat::GizmoFire, "{flavor}");
        assert_eq!(
            snap.meta.eeos_reconstructed_cells, 0,
            "{flavor}: FIRE-2/GIZMO must bypass SH03 eEOS clamp"
        );
        assert!(
            snap.nh_cm3.iter().all(|&nh| nh >= 0.5),
            "{flavor}: expected high-density gas"
        );
        assert!(
            snap.temp_k.iter().all(|&t| (t - 120.0).abs() < 1e-3),
            "{flavor}: cold dense gas must keep 120 K without 1000 K eEOS clamp"
        );
    }
}

#[test]
fn hdf5_bridge_fire2_isolated_and_fire3_15col_end_to_end() {
    let Some(iso_path) = write_fixture_with_stars("fire_isolated", "iso", 8) else {
        return;
    };
    let iso_res = load_hdf5_subvolume(&iso_path, &SubvolumeFilter::default());
    let _ = std::fs::remove_file(&iso_path);
    let (iso_snap, _) = iso_res.expect("isolated ComovingIntegrationOn=0 FIRE-2 load");
    assert_eq!(iso_snap.meta.format, SimFormat::GizmoFire);
    let stars = iso_snap.stars.as_ref().expect("isolated FIRE-2 PartType4");
    assert_eq!(stars.len(), 8);
    assert!(stars.age_gyr.iter().all(|&a| a.is_finite() && a > 0.0));

    let Some(f3_path) = write_fixture("fire3", "f3") else {
        return;
    };
    let f3_res = load_hdf5_subvolume(&f3_path, &SubvolumeFilter::default());
    let _ = std::fs::remove_file(&f3_path);
    let (f3_snap, _) = f3_res.expect("FIRE-3 15-col Metallicity load");
    assert_eq!(f3_snap.meta.format, SimFormat::GizmoFire);
    let el = f3_snap
        .element_abundances
        .as_ref()
        .expect("FIRE-3 15-col tracked elements");
    assert_eq!(el.h_frac.len(), 64);
    assert!((el.c_frac[0] - 2e-3).abs() < 1e-6);
    assert!((el.fe_frac[0] - 1.2e-3).abs() < 1e-6);
}

#[test]
fn load_multifile_subvolume_with_bbox_offcenter_and_periodic_wrapped_hdf5() {
    let dir = std::env::temp_dir().join(format!(
        "cgs_bbox_e2e_{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("periodic_bbox.hdf5");
    let builder = dir.join("build.py");
    std::fs::write(
        &builder,
        r#"import sys
import h5py, numpy as np

out = sys.argv[1]
# BoxSize = 100 ckpc/h, a=1, h=1 -> 100 kpc periodic box.
# Dense cluster of 100 cells at (70, 70, 70) so uncropped auto-centering would shift origin to (70,70,70)
# and velocities give non-identity disk rotation. Plus 4 boundary cells near x=2 and x=98, and 2 interior cells at (12,12,12).
rng = np.random.default_rng(123)
dense_c = np.array([70.0, 70.0, 70.0]) + rng.normal(0.0, 0.5, (100, 3))
dense_v = np.column_stack([
    -(dense_c[:, 1] - 70.0) * 50.0,
    (dense_c[:, 0] - 70.0) * 50.0,
    np.full(100, 10.0),
])
edge_c = np.array([
    [98.0, 10.0, 10.0],
    [2.0, 10.0, 10.0],
    [12.0, 12.0, 12.0],
    [13.0, 12.0, 12.0],
])
edge_v = np.zeros((4, 3))
coords = np.vstack([dense_c, edge_c]).astype(np.float32)
vels = np.vstack([dense_v, edge_v]).astype(np.float32)
n = coords.shape[0]
rho = np.concatenate([np.full(100, 1e-2), np.full(4, 1e-6)]).astype(np.float32)

with h5py.File(out, "w") as f:
    h = f.create_group("Header").attrs
    h["BoxSize"] = 100.0
    h["Redshift"] = 0.0
    h["Time"] = 1.0
    h["HubbleParam"] = 1.0
    h["Omega0"] = 0.3089
    h["OmegaLambda"] = 0.6911
    h["ComovingIntegrationOn"] = 0
    h["UnitLength_in_cm"] = 3.0856775814913673e21
    h["UnitMass_in_g"] = 1.988409870698051e43
    h["UnitVelocity_in_cm_per_s"] = 1.0e5
    h["NumPart_ThisFile"] = np.array([n, 0, 0, 0, 0, 0], dtype=np.int32)
    h["NumPart_Total"] = np.array([n, 0, 0, 0, 0, 0], dtype=np.uint32)
    pt0 = f.create_group("PartType0")
    pt0.create_dataset("Coordinates", data=coords)
    pt0.create_dataset("Velocities", data=vels)
    pt0.create_dataset("Density", data=rho)
    pt0.create_dataset("InternalEnergy", data=np.full(n, 200.0, dtype=np.float32))
    pt0.create_dataset("ElectronAbundance", data=np.full(n, 1.1, dtype=np.float32))
    pt0.create_dataset("Masses", data=np.full(n, 1e-5, dtype=np.float32))
    pt0.create_dataset("GFM_Metallicity", data=np.full(n, 0.0127, dtype=np.float32))
"#,
    )
    .unwrap();

    let python = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into());
    let out = Command::new(&python).arg(&builder).arg(&path).output();
    match out {
        Ok(o) if o.status.success() => {}
        other => {
            let why = match other {
                Ok(o) => String::from_utf8_lossy(&o.stderr).into_owned(),
                Err(e) => e.to_string(),
            };
            assert!(
                std::env::var_os("CGS_REQUIRE_H5").is_none(),
                "CGS_REQUIRE_H5 is set but h5py failed: {why}"
            );
            eprintln!("skipping HDF5 bbox e2e test (needs h5py): {why}");
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
    }

    // 1. Off-center simulation-space bbox around (12..13, 12, 12) must keep ONLY those 2 cells,
    //    even though auto-centering on the dense clump at (70, 70, 70) + disk rotation would fail
    //    if bbox were applied after bridge load.
    let (off_snap, off_stats) = load_multifile_subvolume_with_bbox(
        &path,
        &SubvolumeFilter::default(),
        Some([11.0, 11.0, 11.0, 14.0, 14.0, 14.0]),
    )
    .expect("off-center simulation-space bbox must succeed");
    assert_eq!(off_snap.len(), 2, "expected the 2 off-center cells");
    assert_eq!(off_stats.cells_loaded, 2);
    assert_eq!(off_stats.raw_cells_scanned, 104);

    // 2. Periodic wrapped bbox [95..100) U [0..5] in x must succeed and keep the 2 boundary cells!
    let (wrap_snap, wrap_stats) = load_multifile_subvolume_with_bbox(
        &path,
        &SubvolumeFilter::default(),
        Some([95.0, 8.0, 8.0, 5.0, 12.0, 12.0]),
    )
    .expect("periodic wrapped bbox (min > max) must succeed for HDF5");
    assert_eq!(wrap_snap.len(), 2, "expected the 2 periodic-wrapped boundary cells");
    assert_eq!(wrap_stats.cells_loaded, 2);
    assert_eq!(wrap_stats.raw_cells_scanned, 104);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn hdf5_bridge_cgs_idx_culling_retains_stars_and_bhs_in_non_gas_shard() {
    let dir = std::env::temp_dir().join(format!(
        "cgs_r33_cgs_idx_stars_bh_{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let python = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into());
    let script = r#"
import sys, numpy as np, h5py
d = sys.argv[1]
def write_hdr(f, n_this):
    h = f.create_group("Header")
    h.attrs["BoxSize"] = 200.0
    h.attrs["Redshift"] = 0.0
    h.attrs["Time"] = 1.0
    h.attrs["HubbleParam"] = 1.0
    h.attrs["Omega0"] = 0.3
    h.attrs["OmegaLambda"] = 0.7
    h.attrs["ComovingIntegrationOn"] = 0
    h.attrs["NumFilesPerSnapshot"] = 2
    h.attrs["NumPart_ThisFile"] = np.array(n_this, dtype=np.int64)
    h.attrs["NumPart_Total"] = np.array([12, 0, 0, 0, 5, 2], dtype=np.int64)
    h.attrs["UnitLength_in_cm"] = 3.085677581491367e21
    h.attrs["UnitMass_in_g"] = 1.988409870698051e43
    h.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5

# Shard 0: PartType0 gas ONLY near (10, 10, 10)
with h5py.File(f"{d}/snap_010.0.hdf5", "w") as f:
    write_hdr(f, [12, 0, 0, 0, 0, 0])
    pt0 = f.create_group("PartType0")
    coords = np.array([[10.0 + 0.2 * i, 10.0, 10.0] for i in range(12)], dtype=np.float32)
    pt0.create_dataset("Coordinates", data=coords)
    pt0.create_dataset("Velocities", data=np.zeros((12, 3), dtype=np.float32))
    pt0.create_dataset("Masses", data=np.full(12, 1e-4, dtype=np.float32))
    pt0.create_dataset("Density", data=np.full(12, 1e-4, dtype=np.float32))
    pt0.create_dataset("InternalEnergy", data=np.full(12, 100.0, dtype=np.float32))
    pt0.create_dataset("SmoothingLength", data=np.full(12, 0.5, dtype=np.float32))

# Shard 1: PartType4 stars + PartType5 BHs near (10, 10, 10), NO PartType0 at all!
with h5py.File(f"{d}/snap_010.1.hdf5", "w") as f:
    write_hdr(f, [0, 0, 0, 0, 5, 2])
    pt4 = f.create_group("PartType4")
    pt4.create_dataset("Coordinates", data=np.array([[10.5 + 0.1 * i, 10.0, 10.0] for i in range(5)], dtype=np.float32))
    pt4.create_dataset("Velocities", data=np.zeros((5, 3), dtype=np.float32))
    pt4.create_dataset("Masses", data=np.full(5, 1e-5, dtype=np.float32))
    pt4.create_dataset("StellarFormationTime", data=np.full(5, 0.5, dtype=np.float32))
    pt4.create_dataset("StellarHsml", data=np.full(5, 0.5, dtype=np.float32))
    pt5 = f.create_group("PartType5")
    pt5.create_dataset("Coordinates", data=np.array([[10.2, 10.0, 10.0], [10.4, 10.0, 10.0]], dtype=np.float32))
    pt5.create_dataset("Velocities", data=np.zeros((2, 3), dtype=np.float32))
    pt5.create_dataset("BH_Mass", data=np.full(2, 1e-3, dtype=np.float32))
"#;
    let out = Command::new(&python)
        .arg("-c")
        .arg(script)
        .arg(&dir)
        .output();
    match out {
        Ok(o) if o.status.success() => {}
        _ => {
            if std::env::var_os("CGS_REQUIRE_H5").is_some() {
                panic!("python3+h5py required when CGS_REQUIRE_H5 is set");
            }
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
    }

    // Build .cgs-idx sidecar on multi-shard HDF5 (only shard 0 has PartType0 bricks)
    let (idx_path, bdir) = build_sidecar_index(&dir, 8).expect("build_sidecar_index on multi-shard HDF5");
    assert!(idx_path.is_file());
    assert_eq!(bdir.shard_count, 2);
    assert_eq!(bdir.total_cells, 12);

    // Sphere query triggers .cgs-idx culling to shard 0 for gas, yet must retain stars & BHs in shard 1!
    let filter = SubvolumeFilter {
        center_kpc: Some([10.0, 10.0, 10.0]),
        radius_kpc: Some(15.0),
        max_cells: None,
    };
    let (snap, stats) = load_hdf5_subvolume(&dir, &filter).expect("culled multi-shard load");
    assert_eq!(snap.len(), 12);
    assert_eq!(stats.shards_total, 2);
    assert_eq!(stats.shards_read, 1);
    assert_eq!(stats.shards_skipped, 1);
    let stars = snap
        .stars
        .as_ref()
        .expect("PartType4 stars in non-gas shard 1 must not be dropped by .cgs-idx culling");
    assert_eq!(stars.len(), 5);
    let bhs = snap
        .black_holes
        .as_ref()
        .expect("PartType5 BHs in non-gas shard 1 must not be dropped by .cgs-idx culling");
    assert_eq!(bhs.len(), 2);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn hdf5_bridge_load_multifile_subvolume_with_bbox_culls_and_crops() {
    let dir = std::env::temp_dir().join(format!(
        "cgs_r33_bbox_cull_{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let python = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into());
    let script = r#"
import sys, numpy as np, h5py
d = sys.argv[1]
for idx, base in [(0, 10.0), (1, 150.0)]:
    with h5py.File(f"{d}/snap_020.{idx}.hdf5", "w") as f:
        h = f.create_group("Header")
        h.attrs["BoxSize"] = 200.0
        h.attrs["Redshift"] = 0.0
        h.attrs["Time"] = 1.0
        h.attrs["HubbleParam"] = 1.0
        h.attrs["ComovingIntegrationOn"] = 0
        h.attrs["NumFilesPerSnapshot"] = 2
        h.attrs["NumPart_ThisFile"] = np.array([10, 0, 0, 0, 0, 0], dtype=np.int64)
        h.attrs["NumPart_Total"] = np.array([20, 0, 0, 0, 0, 0], dtype=np.int64)
        h.attrs["UnitLength_in_cm"] = 3.085677581491367e21
        h.attrs["UnitMass_in_g"] = 1.988409870698051e43
        h.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5
        pt0 = f.create_group("PartType0")
        coords = np.array([[base + 0.5 * i, base, base] for i in range(10)], dtype=np.float32)
        pt0.create_dataset("Coordinates", data=coords)
        pt0.create_dataset("Velocities", data=np.zeros((10, 3), dtype=np.float32))
        pt0.create_dataset("Masses", data=np.full(10, 1e-4, dtype=np.float32))
        pt0.create_dataset("Density", data=np.full(10, 1e-4, dtype=np.float32))
        pt0.create_dataset("InternalEnergy", data=np.full(10, 100.0, dtype=np.float32))
        pt0.create_dataset("SmoothingLength", data=np.full(10, 0.5, dtype=np.float32))
"#;
    let out = Command::new(&python)
        .arg("-c")
        .arg(script)
        .arg(&dir)
        .output();
    match out {
        Ok(o) if o.status.success() => {}
        _ => {
            if std::env::var_os("CGS_REQUIRE_H5").is_some() {
                panic!("python3+h5py required when CGS_REQUIRE_H5 is set");
            }
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
    }

    let (idx_path, bdir) = build_sidecar_index(&dir, 8).expect("build_sidecar_index");
    assert!(idx_path.is_file());
    assert_eq!(bdir.shard_count, 2);
    assert_eq!(bdir.total_cells, 20);

    // Bbox around shard 0 only: [5, 5, 5, 25, 25, 25] must cull shard 1 via .cgs-idx and crop via --bbox.
    let (snap, stats) = load_multifile_subvolume_with_bbox(
        &dir,
        &SubvolumeFilter::default(),
        Some([5.0, 5.0, 5.0, 25.0, 25.0, 25.0]),
    )
    .expect("load_multifile_subvolume_with_bbox");
    assert_eq!(snap.len(), 10);
    assert_eq!(stats.shards_total, 2);
    assert_eq!(stats.shards_read, 1);
    assert_eq!(stats.shards_skipped, 1);
    assert!(stats.cropped_by_radius);

    let _ = std::fs::remove_dir_all(&dir);
}
