//! End-to-end HDF5 import through `scripts/hdf5_mmap_bridge.py` on a synthetic TNG/FIRE cutout.
//!
//! The fixture is written at test time by `scripts/tests/hdf5_fixture.py` (needs python3 + h5py).
//! Without them the test prints a skip notice and returns, unless `CGS_REQUIRE_H5` is set (CI),
//! in which case the missing toolchain is a failure.

use cgs_core::io::multifile::{
    compute_deferred_star_hsml, load_hdf5_subvolume_deferring_star_hsml,
    store_deferred_star_hsml, DEFERRED_STAR_HSML_PLACEHOLDER_KPC,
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

        if matches!(flavor, "fire" | "simba" | "eagle") {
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
    check_flavor("swift", |f| matches!(f, SimFormat::Gadget4));
}

#[test]
fn hdf5_bridge_ramses_cutout_units_end_to_end() {
    check_flavor("ramses", |f| matches!(f, SimFormat::Ramses));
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
