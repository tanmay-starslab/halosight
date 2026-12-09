//! Synthetic unit-style integration tests and guarded live ASU Sol dataset tests
//! for Wave 17 `cgs_core::io` (multi-file shard discovery, pure-Rust FITS 2D/3D/4D
//! parsing, 63-bit Morton spatial brick directories, and schema-agnostic field aliases).

use cgs_core::adaptive_svo::{build_adaptive_svo, AdaptiveSvoConfig};
use cgs_core::io::{
    inspect_fits_header, inspect_path_fast, load_fits_cube, load_hdf5_subvolume, morton3_decode,
    morton3_encode, morton3_from_pos, parse_fits_cube_from_bytes, resolve_snapshot_shards,
    BrickDirectory, CanonicalField, FieldAliasTable, FileFormat, PartTypeCounts,
    RecommendedLoadMode, SimCodeKind, SpatialBrick, SubvolumeFilter, CGS_IDX_MAGIC,
    FITS_BLOCK_BYTES, FITS_CARD_BYTES, HDF5_SIGNATURE,
};
use cgs_core::perf_accel::{
    brute_force_column_projection, brute_force_ray_query, inspect_hdf5_streaming_plan,
    MortonBvhIndex, StreamingPlanRequest,
};
use cgs_core::snapshot::{GasSnapshot, SimFormat};
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// Wall-clock bounds measure node load, not correctness: warn by default, fail only with CGS_PERF_ASSERT=1.
fn perf_check(ok: bool, msg: &str) {
    if ok {
        return;
    }
    assert!(std::env::var("CGS_PERF_ASSERT").as_deref() != Ok("1"), "{msg}");
    eprintln!("perf warning: {msg}");
}

fn unique_temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock after epoch")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("cgs_w17_{label}_{nanos}"));
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

fn build_synthetic_fits(cards: &[&str], payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    for &c in cards {
        let mut card = [b' '; FITS_CARD_BYTES];
        let b = c.as_bytes();
        let n = b.len().min(FITS_CARD_BYTES);
        card[..n].copy_from_slice(&b[..n]);
        out.extend_from_slice(&card);
    }
    let mut end = [b' '; FITS_CARD_BYTES];
    end[..3].copy_from_slice(b"END");
    out.extend_from_slice(&end);
    let hrem = out.len() % FITS_BLOCK_BYTES;
    if hrem != 0 {
        out.resize(out.len() + (FITS_BLOCK_BYTES - hrem), b' ');
    }
    out.extend_from_slice(payload);
    let drem = payload.len() % FITS_BLOCK_BYTES;
    if drem != 0 {
        out.resize(out.len() + (FITS_BLOCK_BYTES - drem), 0u8);
    }
    out
}

// ============================================================================
// Always-passing synthetic tests
// ============================================================================

#[test]
fn synthetic_multifile_resolution_from_dir_chunk0_and_chunk3() {
    let dir = unique_temp_dir("multifile");
    // 16 shards (0..15) so lexicographic order ("10" < "2") would fail if broken
    for idx in 0..16u32 {
        let p = dir.join(format!("snapshot_600.{idx}.hdf5"));
        let mut f = File::create(&p).unwrap();
        f.write_all(HDF5_SIGNATURE).unwrap();
        f.write_all(&vec![idx as u8; 128 + idx as usize]).unwrap();
    }
    // Real-world sidecars that must be ignored
    fs::write(dir.join("snapshot_600.0.hdf5.ewah"), b"ewah-index").unwrap();
    fs::write(dir.join("snapshot_600.cgs-idx"), b"CGSI").unwrap();

    let from_dir = resolve_snapshot_shards(&dir).unwrap();
    let from_0 = resolve_snapshot_shards(&dir.join("snapshot_600.0.hdf5")).unwrap();
    let from_3 = resolve_snapshot_shards(&dir.join("snapshot_600.3.hdf5")).unwrap();

    for set in [&from_dir, &from_0, &from_3] {
        assert_eq!(set.format, FileFormat::Hdf5);
        assert_eq!(set.display_name, "snapshot_600");
        assert!(set.is_multifile);
        assert!(set.is_contiguous_from_zero);
        assert_eq!(set.shards.len(), 16);
        assert_eq!(set.shard_indices, (0..16u32).collect::<Vec<_>>());
        assert!(set.shards[2].ends_with("snapshot_600.2.hdf5"));
        assert!(set.shards[10].ends_with("snapshot_600.10.hdf5"));
        assert!(set.shards[15].ends_with("snapshot_600.15.hdf5"));
    }
    assert_eq!(from_dir.shards, from_0.shards);
    assert_eq!(from_dir.shards, from_3.shards);

    let manifest = inspect_path_fast(&dir.join("snapshot_600.3.hdf5")).unwrap();
    assert_eq!(manifest.shard_count, 16);
    assert!(manifest.is_multifile);
    assert_eq!(manifest.recommended_mode, RecommendedLoadMode::StreamingSubbox);
    assert_eq!(manifest.format, FileFormat::Hdf5);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn synthetic_fits_3d_and_4d_degenerate_axis_parsing() {
    let dir = unique_temp_dir("fits");

    // 1) Pure 3D cube with BITPIX = 32 + BSCALE/BZERO
    let (nx, ny, nz) = (5, 4, 3);
    let mut payload32 = Vec::with_capacity(nx * ny * nz * 4);
    for z in 0..nz {
        for y in 0..ny {
            for x in 0..nx {
                let raw = (x + 10 * y + 100 * z) as i32;
                payload32.extend_from_slice(&raw.to_be_bytes());
            }
        }
    }
    let fits3d = build_synthetic_fits(
        &[
            "SIMPLE  =                    T",
            "BITPIX  =                   32",
            "NAXIS   =                    3",
            "NAXIS1  =                    5",
            "NAXIS2  =                    4",
            "NAXIS3  =                    3",
            "BSCALE  =   1.000000000000E-02",
            "BZERO   =  -1.000000000000E+00",
            "BUNIT   = 'K       '",
            "OBJECT  = 'SYNTH-3D'",
            "CTYPE1  = 'GLON-CAR'",
            "CTYPE2  = 'GLAT-CAR'",
            "CTYPE3  = 'VRAD    '",
        ],
        &payload32,
    );
    let p3d = dir.join("synth_3d.fits");
    fs::write(&p3d, &fits3d).unwrap();

    let hdr3d = inspect_fits_header(&p3d).unwrap();
    assert_eq!(hdr3d.dims_3d, [5, 4, 3]);
    assert_eq!(hdr3d.bitpix, 32);
    assert_eq!(hdr3d.unit, "K");
    assert_eq!(hdr3d.object, "SYNTH-3D");

    let cube3d = load_fits_cube(&p3d).unwrap();
    assert_eq!((cube3d.nx, cube3d.ny, cube3d.nz), (5, 4, 3));
    assert_eq!(cube3d.finite_count, 60);
    // raw(4, 3, 2) = 234 -> 234 * 0.01 - 1.0 = 1.34
    let sample = cube3d.get(4, 3, 2).unwrap();
    assert!((sample - 1.34).abs() < 1e-5, "got {sample}");
    assert!((cube3d.vmin - (-1.0)).abs() < 1e-5);
    assert!((cube3d.vmax - 1.34).abs() < 1e-5);

    // 2) 4D cube with NAXIS4 = 1 (Stokes I squeeze) and BITPIX = -32
    let mut payload4d = Vec::with_capacity(2 * 3 * 4 * 4);
    for idx in 0..(2 * 3 * 4) {
        let v = (idx as f32) * 0.25 - 1.5;
        payload4d.extend_from_slice(&v.to_be_bytes());
    }
    let fits4d = build_synthetic_fits(
        &[
            "SIMPLE  =                    T",
            "BITPIX  =                  -32",
            "NAXIS   =                    4",
            "NAXIS1  =                    2",
            "NAXIS2  =                    3",
            "NAXIS3  =                    4",
            "NAXIS4  =                    1",
            "BUNIT   = 'Jy/beam '",
            "CTYPE1  = 'RA---SIN'",
            "CTYPE2  = 'DEC--SIN'",
            "CTYPE3  = 'VOPT    '",
            "CTYPE4  = 'STOKES  '",
        ],
        &payload4d,
    );
    let cube4d = parse_fits_cube_from_bytes(&fits4d).unwrap();
    assert_eq!((cube4d.nx, cube4d.ny, cube4d.nz), (2, 3, 4));
    assert_eq!(cube4d.unit, "Jy/beam");
    assert_eq!(cube4d.ctype, ["RA---SIN", "DEC--SIN", "VOPT"]);
    assert_eq!(cube4d.finite_count, 24);
    assert!((cube4d.vmin - (-1.5)).abs() < 1e-6);
    assert!((cube4d.vmax - 4.25).abs() < 1e-6);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn synthetic_morton_brick_directory_aabb_query_and_disk_roundtrip() {
    let dir = unique_temp_dir("brick_idx");
    let dmin = [-500.0, -500.0, -500.0];
    let dmax = [500.0, 500.0, 500.0];

    // Check 63-bit Morton invertibility
    let k = morton3_encode(12345, 67890, 111111);
    assert_eq!(k >> 63, 0);
    assert_eq!(morton3_decode(k), (12345, 67890, 111111));

    let mut bricks = Vec::new();
    let mut cell_offset = 0u64;
    for iz in 0..5u32 {
        for iy in 0..5u32 {
            for ix in 0..5u32 {
                let bmin = [
                    -500.0 + ix as f32 * 200.0,
                    -500.0 + iy as f32 * 200.0,
                    -500.0 + iz as f32 * 200.0,
                ];
                let bmax = [bmin[0] + 200.0, bmin[1] + 200.0, bmin[2] + 200.0];
                let center = [bmin[0] + 100.0, bmin[1] + 100.0, bmin[2] + 100.0];
                bricks.push(SpatialBrick {
                    key: morton3_from_pos(center, dmin, dmax),
                    shard_idx: (ix + iy + iz) % 8,
                    cell_offset,
                    cell_count: 65_536,
                    bbox_min: bmin,
                    bbox_max: bmax,
                });
                cell_offset += 65_536;
            }
        }
    }

    let bdir = BrickDirectory::new(dmin, dmax, 8, bricks);
    assert_eq!(bdir.len(), 125);
    assert_eq!(bdir.total_cells, 125 * 65_536);

    // Central brick covers [-100, 100]^3 -> querying [-50, 50]^3 hits exactly 1 brick
    let central = bdir.query_frustum_aabb([-50.0, -50.0, -50.0], [50.0, 50.0, 50.0]);
    assert_eq!(central.len(), 1);
    assert_eq!(central[0].bbox_min, [-100.0, -100.0, -100.0]);

    // Write and reload .cgs-idx sidecar
    let idx_path = dir.join("snapshot_600.cgs-idx");
    bdir.write_to_file(&idx_path).unwrap();
    let raw = fs::read(&idx_path).unwrap();
    assert_eq!(&raw[..4], CGS_IDX_MAGIC);

    let loaded = BrickDirectory::read_from_file(&idx_path).unwrap();
    assert_eq!(loaded, bdir);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn synthetic_schema_alias_detection_all_major_codes() {
    let cases: &[(&[&str], &[&str], SimCodeKind, &str)] = &[
        (
            &[
                "PartType0/Coordinates",
                "PartType0/Masses",
                "PartType0/Density",
                "PartType0/InternalEnergy",
                "PartType0/ElectronAbundance",
                "PartType0/GFM_Metallicity",
                "PartType0/Velocities",
            ],
            &["Header", "PartType0", "PartType4"],
            SimCodeKind::ArepoTng,
            "PartType0/GFM_Metallicity",
        ),
        (
            &[
                "PartType0/Coordinates",
                "PartType0/Masses",
                "PartType0/Density",
                "PartType0/InternalEnergy",
                "PartType0/ElectronAbundance",
                "PartType0/Metallicity",
                "PartType0/SmoothingLength",
                "PartType0/Velocities",
            ],
            &["Header", "PartType0", "PartType4"],
            SimCodeKind::GizmoFire,
            "PartType0/Metallicity",
        ),
        (
            &[
                "PartType0/AGS-Softening",
                "PartType0/Coordinates",
                "PartType0/DelayTime",
                "PartType0/Density",
                "PartType0/Dust_Masses",
                "PartType0/Dust_Metallicity",
                "PartType0/ElectronAbundance",
                "PartType0/FractionH2",
                "PartType0/GrackleHI",
                "PartType0/GrackleHII",
                "PartType0/GrackleHM",
                "PartType0/GrackleHeI",
                "PartType0/GrackleHeII",
                "PartType0/GrackleHeIII",
                "PartType0/InternalEnergy",
                "PartType0/Masses",
                "PartType0/Metallicity",
                "PartType0/NWindLaunches",
                "PartType0/NeutralHydrogenAbundance",
                "PartType0/SmoothingLength",
                "PartType0/StarFormationRate",
                "PartType0/Velocities",
            ],
            &["Header", "PartType0", "PartType1", "PartType4", "PartType5"],
            SimCodeKind::Simba,
            "PartType0/Metallicity",
        ),
        (
            &[
                "PartType0/Coordinates",
                "PartType0/Masses",
                "PartType0/Densities",
                "PartType0/InternalEnergies",
                "PartType0/MetalMassFractions",
                "PartType0/SmoothingLengths",
            ],
            &["Header", "Units", "Cosmology", "PartType0"],
            SimCodeKind::Swift,
            "PartType0/MetalMassFractions",
        ),
        (
            &[
                "PartType0/Coordinates",
                "PartType0/Masses",
                "PartType0/Density",
                "PartType0/Temperature",
                "PartType0/SmoothedMetallicity",
            ],
            &["Header", "PartType0"],
            SimCodeKind::Eagle,
            "PartType0/SmoothedMetallicity",
        ),
    ];

    for &(fields, groups, expected_code, expected_metal) in cases {
        let detected = SimCodeKind::detect_from_hdf5_schema(fields, groups, &[]);
        assert_eq!(detected, expected_code);
        let table = FieldAliasTable::for_code(detected);
        let resolved = table.resolve_all(fields);
        assert!(resolved.has_minimum_gas_fields());
        assert_eq!(
            table.resolve_field(CanonicalField::Metallicity, fields).as_deref(),
            Some(expected_metal)
        );
    }

    let counts = PartTypeCounts {
        gas: 100,
        dm: 200,
        stars: 50,
        bh: 1,
    };
    assert_eq!(counts.total(), 351);
}

// ============================================================================
// Guarded real ASU Sol dataset integration tests
// ============================================================================

#[path = "common/sol.rs"]
mod sol;
use sol::{resolve_sol_path, sol_data_path};

#[test]
fn sol_path_rule_skips_when_unset_and_resolves_existing_files() {
    assert_eq!(resolve_sol_path(None, None, "FIRE/snapdir_600"), None);
    assert_eq!(resolve_sol_path(Some("  "), Some(""), "FIRE/snapdir_600"), None);
    let dir = unique_temp_dir("sol_rule_ok");
    fs::write(dir.join("a.hdf5"), b"x").unwrap();
    let root = dir.to_str().unwrap();
    assert_eq!(resolve_sol_path(Some(root), None, "a.hdf5"), Some(dir.join("a.hdf5")));
    let explicit = dir.join("a.hdf5");
    assert_eq!(
        resolve_sol_path(None, explicit.to_str(), "ignored/rel.hdf5"),
        Some(explicit.clone())
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
#[should_panic(expected = "real-data dataset missing")]
fn sol_path_rule_fails_on_missing_file_when_root_is_set() {
    let dir = unique_temp_dir("sol_rule_missing");
    let _ = resolve_sol_path(dir.to_str(), None, "FIRE/snapdir_600");
}

#[test]
#[ignore = "needs local HPC simulation data (set CGS_SOL_DATA_DIR)"]
fn sol_fire2_snapdir_600_resolves_all_8_shards_from_dir_and_chunk0() {
    let Some(snapdir) = sol_data_path("HALOSIGHT_TEST_FIRE2_DIR", "FIRE/snapdir_600") else {
        return;
    };
    let chunk0 = snapdir.join("snapshot_600.0.hdf5");
    assert!(chunk0.exists(), "FIRE-2 shard 0 missing: {}", chunk0.display());

    let t0 = Instant::now();
    let from_dir = resolve_snapshot_shards(&snapdir).expect("resolve FIRE-2 snapdir_600");
    let from_chunk0 = resolve_snapshot_shards(&chunk0).expect("resolve FIRE-2 snapshot_600.0.hdf5");
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

    assert_eq!(from_dir.format, FileFormat::Hdf5);
    assert_eq!(from_dir.display_name, "snapshot_600");
    assert!(from_dir.is_multifile);
    assert!(from_dir.is_contiguous_from_zero);
    assert_eq!(from_dir.shards.len(), 8);
    assert_eq!(from_dir.shard_indices, vec![0, 1, 2, 3, 4, 5, 6, 7]);
    assert_eq!(from_dir.shards, from_chunk0.shards);
    assert_eq!(from_dir.total_bytes, from_chunk0.total_bytes);
    assert!(
        from_dir.total_bytes > 8_000_000_000,
        "FIRE-2 snapdir_600 should exceed 8 GB, got {}",
        from_dir.total_bytes
    );

    let manifest = inspect_path_fast(&snapdir).expect("inspect FIRE-2 snapdir_600");
    assert_eq!(manifest.shard_count, 8);
    assert!(manifest.is_multifile);
    assert_eq!(manifest.recommended_mode, RecommendedLoadMode::StreamingSubbox);
    perf_check(
        elapsed_ms < 1500.0,
        &format!("shard resolution should be fast (<1500 ms on Lustre), took {elapsed_ms:.2} ms"),
    );
}

#[test]
#[ignore = "needs local HPC simulation data (set CGS_SOL_DATA_DIR)"]
fn sol_tng50_cutout_590218_fast_inspect() {
    let Some(path) =
        sol_data_path("HALOSIGHT_TEST_TNG50_CUTOUT", "FIRE_FINESST/cutout_590218.hdf5")
    else {
        return;
    };

    let manifest = inspect_path_fast(&path).expect("inspect TNG50-1 cutout_590218.hdf5");
    assert_eq!(manifest.format, FileFormat::Hdf5);
    assert_eq!(manifest.shard_count, 1);
    assert!(!manifest.is_multifile);
    assert_eq!(manifest.display_name, "cutout_590218");
    assert!(manifest.total_bytes > 200_000_000);
    assert_eq!(manifest.recommended_mode, RecommendedLoadMode::InCore);
    perf_check(
        manifest.inspect_ms < 1500.0,
        &format!(
            "header-only inspect should be < 1500 ms under Lustre load, took {:.2} ms",
            manifest.inspect_ms
        ),
    );
}

#[test]
#[ignore = "needs local HPC simulation data (set CGS_SOL_DATA_DIR)"]
fn sol_simba_31gb_fullbox_fast_inspect() {
    let Some(path) = sol_data_path(
        "HALOSIGHT_TEST_SIMBA_SNAP",
        "SIMBA_143_normal/snap_m50n512_143.hdf5",
    ) else {
        return;
    };

    let manifest = inspect_path_fast(&path).expect("inspect SIMBA 31 GB full box");
    assert_eq!(manifest.format, FileFormat::Hdf5);
    assert_eq!(manifest.shard_count, 1);
    assert!(!manifest.is_multifile);
    assert_eq!(manifest.display_name, "snap_m50n512_143");
    assert!(
        manifest.total_bytes > 30_000_000_000,
        "SIMBA snapshot should exceed 30 GB, got {}",
        manifest.total_bytes
    );
    assert_eq!(manifest.recommended_mode, RecommendedLoadMode::StreamingSubbox);
    perf_check(
        manifest.inspect_ms < 1500.0,
        &format!(
            "SIMBA 31 GB header-only inspect must stay < 1500 ms under Lustre load, took {:.2} ms",
            manifest.inspect_ms
        ),
    );
}

#[test]
#[ignore = "needs local HPC simulation data (set CGS_SOL_DATA_DIR)"]
fn sol_m61_fits_4d_cube_pure_rust_header_and_full_load() {
    let Some(path) = sol_data_path(
        "HALOSIGHT_TEST_M61_FITS",
        "FIRE_FINESST/J122154+042837-M61/Others/ID35_N4301_cube_pbcor_smoothed.fits",
    ) else {
        return;
    };

    // 1) Header-only fast inspection
    let t0 = Instant::now();
    let hdr = inspect_fits_header(&path).expect("inspect M61 FITS header");
    let hdr_ms = t0.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(hdr.naxis, 4);
    assert_eq!(hdr.axes, vec![71, 71, 26, 1]);
    assert_eq!(hdr.dims_3d, [71, 71, 26]);
    assert_eq!(hdr.bitpix, -32);
    assert_eq!(hdr.unit, "Jy/beam");
    assert_eq!(hdr.ctype, ["RA---SIN", "DEC--SIN", "VOPT"]);
    assert_eq!(hdr.cunit, ["deg", "deg", "m/s"]);
    perf_check(
        hdr_ms < 1500.0,
        &format!(
            "FITS header inspect should be fast (< 1500 ms under Lustre load), took {hdr_ms:.2} ms"
        ),
    );

    // 2) Unified manifest fast inspection
    let manifest = inspect_path_fast(&path).expect("inspect M61 FITS manifest");
    assert_eq!(manifest.format, FileFormat::Fits);
    assert_eq!(manifest.sim_code, SimCodeKind::FitsCube);
    assert_eq!(manifest.grid_dims, Some([71, 71, 26]));
    assert_eq!(manifest.recommended_mode, RecommendedLoadMode::DirectGrid);
    assert!(!manifest.fields.is_empty());

    // 3) Full 3D cube load (degenerate NAXIS4=1 squeezed cleanly)
    let cube = load_fits_cube(&path).expect("load M61 FITS cube");
    assert_eq!((cube.nx, cube.ny, cube.nz), (71, 71, 26));
    assert_eq!(cube.data.len(), 71 * 71 * 26);
    assert_eq!(cube.finite_count, 71 * 71 * 26);
    assert!(cube.data.iter().all(|v| v.is_finite()));
    assert!(cube.vmin < 0.0 && cube.vmax > 0.01);
    assert!(cube.vmin < cube.vmax);
    assert_eq!(cube.unit, "Jy/beam");
}

#[test]
#[ignore = "needs local HPC simulation data (set CGS_SOL_DATA_DIR)"]
fn sol_tng50_cutout_590218_bounded_subvolume_crop_150kpc() {
    let Some(path) =
        sol_data_path("HALOSIGHT_TEST_TNG50_CUTOUT", "FIRE_FINESST/cutout_590218.hdf5")
    else {
        return;
    };

    let filter = SubvolumeFilter {
        center_kpc: None,
        radius_kpc: Some(150.0),
        max_cells: None,
    };
    let (snap, stats) =
        load_hdf5_subvolume(&path, &filter).expect("stream 150 kpc subvolume from TNG50 cutout");

    assert_eq!(stats.shards_total, 1);
    assert_eq!(stats.shards_read, 1);
    assert_eq!(stats.shards_skipped, 0);
    assert!(stats.cropped_by_radius, "150 kpc crop should reject outer cutout cells");
    assert!(!stats.strided_by_budget);
    assert_eq!(stats.raw_cells_scanned, 417_504);
    assert_eq!(stats.cells_loaded, snap.len());
    assert!(
        snap.len() > 250_000 && snap.len() < 417_504,
        "expected cropped cell count strictly between 250k and 417,504, got {}",
        snap.len()
    );
    // Every loaded gas cell must lie within 150 kpc of the halo center
    for i in 0..snap.len() {
        let r = (snap.x_kpc[i].powi(2) + snap.y_kpc[i].powi(2) + snap.z_kpc[i].powi(2)).sqrt();
        assert!(
            r <= 150.5,
            "cropped cell {i} at r={r:.2} kpc exceeded 150 kpc crop radius"
        );
    }
    eprintln!(
        "[sol_tng50_150kpc] loaded {}/{} cells in {:.1} ms",
        stats.cells_loaded, stats.raw_cells_scanned, stats.elapsed_ms
    );
}

#[test]
#[ignore = "Heavy 8.4 GB 8-shard FIRE-2 streaming benchmark; run explicitly with CGS_SOL_DATA_DIR and --ignored"]
fn sol_fire2_8shard_bounded_subvolume_streaming_benchmark() {
    let Some(snapdir) = sol_data_path("HALOSIGHT_TEST_FIRE2_DIR", "FIRE/snapdir_600") else {
        return;
    };

    // 1) Fast bounded-RAM budget load across all 8 shards (58.6M gas cells -> 200k cells)
    let budget_filter = SubvolumeFilter {
        center_kpc: None,
        radius_kpc: None,
        max_cells: Some(200_000),
    };
    let (budget_snap, budget_stats) =
        load_hdf5_subvolume(&snapdir, &budget_filter).expect("bounded budget stream FIRE-2 8-shard");
    assert_eq!(budget_stats.shards_total, 8);
    assert_eq!(budget_stats.shards_read, 8);
    assert!(budget_stats.strided_by_budget);
    assert!(
        !budget_snap.is_empty() && budget_snap.len() <= 200_000,
        "budgeted FIRE-2 load should stay <= 200k cells, got {}",
        budget_snap.len()
    );
    eprintln!(
        "[sol_fire2_budget] loaded {} cells (scanned {}) across {}/{} shards in {:.1} ms",
        budget_stats.cells_loaded,
        budget_stats.raw_cells_scanned,
        budget_stats.shards_read,
        budget_stats.shards_total,
        budget_stats.elapsed_ms
    );

    // 2) Spherical 250 kpc halo crop with 250k bounded-RAM budget around auto dense center
    let halo_filter = SubvolumeFilter {
        center_kpc: None,
        radius_kpc: Some(250.0),
        max_cells: Some(250_000),
    };
    let (halo_snap, halo_stats) =
        load_hdf5_subvolume(&snapdir, &halo_filter).expect("250 kpc halo crop FIRE-2 8-shard");
    assert_eq!(halo_stats.shards_total, 8);
    assert!(halo_stats.cropped_by_radius);
    assert!(!halo_snap.is_empty() && halo_snap.len() <= 250_000);
    for i in 0..halo_snap.len() {
        let r = (halo_snap.x_kpc[i].powi(2)
            + halo_snap.y_kpc[i].powi(2)
            + halo_snap.z_kpc[i].powi(2))
        .sqrt();
        assert!(r <= 250.5, "FIRE-2 cropped cell {i} at r={r:.2} kpc > 250 kpc");
    }
    // Native GIZMO schema: detected as FIRE-2, and no SH03 eEOS clamp (FIRE-2 has none,
    // Hopkins et al. 2018, MNRAS 480, 800).
    assert_eq!(halo_snap.meta.format, SimFormat::GizmoFire);
    assert_eq!(halo_snap.meta.eeos_reconstructed_cells, 0);
    // The auto centre must be the host: the most massive uncontaminated halo (index 15286,
    // M = 1.18e12 Msun, mass.lowres = 0) of the Rockstar catalogue FIRE/halo_600.hdf5 that sits
    // next to this snapdir, at (39256.797, 41610.027, 39190.300) physical kpc. This run is not the
    // m12i of the slim cutout: no gas lies within 30 kpc of that m12i host.
    let host_kpc = [39_256.797, 41_610.027, 39_190.300];
    let c = halo_snap.meta.center_kpc;
    let off = (0..3).map(|k| (c[k] - host_kpc[k]).powi(2)).sum::<f64>().sqrt();
    assert!(off < 5.0, "FIRE-2 auto centre {c:?} is {off:.2} kpc from the host {host_kpc:?}");
    let mut nh_inner: Vec<f32> = (0..halo_snap.len())
        .filter(|&i| {
            let (x, y, z) = (halo_snap.x_kpc[i], halo_snap.y_kpc[i], halo_snap.z_kpc[i]);
            x * x + y * y + z * z < 100.0
        })
        .map(|i| halo_snap.nh_cm3[i])
        .collect();
    assert!(!nh_inner.is_empty(), "no FIRE-2 cells within 10 kpc of the auto centre");
    nh_inner.sort_by(f32::total_cmp);
    let nh_med = nh_inner[nh_inner.len() / 2];
    assert!(nh_med > 1e-2, "median n_H within 10 kpc is {nh_med:.3e} cm^-3, not a galaxy centre");
    eprintln!(
        "[sol_fire2_250kpc] centre {c:?}, {off:.2} kpc from host, median n_H(<10 kpc) {nh_med:.3e}"
    );
    eprintln!(
        "[sol_fire2_250kpc] loaded {} cells (scanned {}) across {}/{} shards in {:.1} ms",
        halo_stats.cells_loaded,
        halo_stats.raw_cells_scanned,
        halo_stats.shards_read,
        halo_stats.shards_total,
        halo_stats.elapsed_ms
    );
}

// ============================================================================
// Wave 57C: Morton BVH Ray Query Parity & Adaptive SVO Regression Tests
// ============================================================================

fn assert_morton_bvh_and_svo_invariants(snap: &GasSnapshot, label: &str, rays: &[([f32; 3], [f32; 3], f32)]) {
    assert!(!snap.is_empty(), "{label}: snapshot must not be empty");

    // 1. Wave 49B Morton BVH build & exact ray query parity vs brute-force linear scan
    let bvh = MortonBvhIndex::build(snap);
    assert_eq!(bvh.len(), snap.len());
    assert!(!bvh.nodes.is_empty());
    assert!(bvh.domain_min.iter().all(|v| v.is_finite()));
    assert!(bvh.domain_max.iter().all(|v| v.is_finite()));
    assert!(bvh.build_ms.is_finite());

    let mut total_hits = 0usize;
    for &(origin, dir, max_dist) in rays {
        let mut bvh_hits = bvh.accelerated_ray_query(origin, dir, max_dist);
        let mut brute_hits = brute_force_ray_query(snap, origin, dir, max_dist);
        bvh_hits.sort_unstable();
        brute_hits.sort_unstable();
        assert_eq!(
            bvh_hits, brute_hits,
            "{label}: Morton BVH ray query diverged from brute-force reference for origin={origin:?}, dir={dir:?}"
        );
        total_hits += bvh_hits.len();
    }
    assert!(
        total_hits > 0,
        "{label}: expected at least one gas-cell ray intersection across test rays"
    );

    // 2. Morton-coherent 2D column projection numerical parity (< 1e-5 relative error)
    let accel_map = bvh.accelerated_column_projection(snap, 24, 24, 2);
    let brute_map = brute_force_column_projection(snap, bvh.domain_min, bvh.domain_max, 24, 24, 2);
    assert_eq!(accel_map.len(), brute_map.len());
    let peak = brute_map
        .iter()
        .copied()
        .fold(0.0_f64, |acc, v| acc.max(v.abs()))
        .max(1e-30);
    for (idx, (&a, &b)) in accel_map.iter().zip(brute_map.iter()).enumerate() {
        assert!(a.is_finite() && b.is_finite(), "{label}: non-finite pixel at {idx}");
        let rel_err = (a - b).abs() / peak;
        assert!(
            rel_err < 1e-5,
            "{label}: column projection pixel {idx} diverged: accel={a}, brute={b}, rel_err={rel_err}"
        );
    }

    // 3. Wave 53A Simulation-Driven Adaptive SVO build & structural/finiteness audit
    let svo_cfg = AdaptiveSvoConfig {
        max_depth: 3,
        brick_size: 8,
        ..AdaptiveSvoConfig::default()
    };
    let svo = build_adaptive_svo(snap, None, svo_cfg);
    assert!(svo.total_nodes > 1, "{label}: SVO must subdivide beyond root");
    assert!(svo.leaf_nodes > 0, "{label}: SVO must produce leaf nodes");
    assert!(
        svo.non_empty_leaf_nodes > 0,
        "{label}: SVO must have non-empty leaves"
    );
    assert!(svo.domain_half_size_kpc.is_finite() && svo.domain_half_size_kpc > 0.0);
    assert!(svo.empty_space_skip_pct.is_finite() && (0.0..=100.0).contains(&svo.empty_space_skip_pct));
    assert!(svo.total_bricks_vram_mb.is_finite() && svo.total_bricks_vram_mb > 0.0);
    assert!(svo.memory_savings_factor.is_finite() && svo.memory_savings_factor >= 1.0);
    assert!(svo.estimated_raymarch_speedup.is_finite() && svo.estimated_raymarch_speedup >= 1.0);
    assert!(svo.build_ms.is_finite());
    for node in &svo.nodes {
        assert!(node.center_kpc.iter().all(|v| v.is_finite()));
        assert!(node.half_size_kpc.is_finite() && node.half_size_kpc > 0.0);
        assert!(node.voxel_size_kpc.is_finite() && node.voxel_size_kpc > 0.0);
    }
    eprintln!(
        "[{label}] cells={}, bvh_nodes={} ({:.1} ms), total_ray_hits={}, svo_nodes={}, non_empty_leaves={}, savings={:.2}x ({:.1} ms)",
        snap.len(),
        bvh.nodes.len(),
        bvh.build_ms,
        total_hits,
        svo.total_nodes,
        svo.non_empty_leaf_nodes,
        svo.memory_savings_factor,
        svo.build_ms
    );
}

#[test]
fn synthetic_morton_bvh_ray_parity_and_adaptive_svo() {
    let snap = GasSnapshot::load_preset("demo-cgm", Some(4_096))
        .expect("demo-cgm synthetic preset must build");
    let rays: &[([f32; 3], [f32; 3], f32)] = &[
        ([-180.0, 0.0, 0.0], [1.0, 0.0, 0.0], 360.0),
        ([0.0, -180.0, 20.0], [0.0, 1.0, 0.0], 360.0),
        ([35.0, -25.0, -180.0], [0.0, 0.0, 1.0], 360.0),
        ([-150.0, -150.0, -150.0], [1.0, 1.0, 1.0], 520.0),
    ];
    assert_morton_bvh_and_svo_invariants(&snap, "synthetic_demo_cgm", rays);
}

#[test]
#[ignore = "needs local HPC simulation data (set CGS_SOL_DATA_DIR)"]
fn sol_tng50_cutout_590218_morton_bvh_ray_parity_and_adaptive_svo() {
    let Some(path) =
        sol_data_path("HALOSIGHT_TEST_TNG50_CUTOUT", "FIRE_FINESST/cutout_590218.hdf5")
    else {
        return;
    };

    // Load a bounded 120 kpc / 25,000-cell real TNG50-1 subvolume so parity runs quickly in debug builds
    let filter = SubvolumeFilter {
        center_kpc: None,
        radius_kpc: Some(120.0),
        max_cells: Some(25_000),
    };
    let (snap, stats) =
        load_hdf5_subvolume(&path, &filter).expect("load real TNG50-1 cutout_590218 subvolume");
    assert_eq!(stats.shards_read, 1);
    assert!(snap.len() >= 1_000 && snap.len() <= 25_000);

    let rays: &[([f32; 3], [f32; 3], f32)] = &[
        ([-130.0, 0.0, 0.0], [1.0, 0.0, 0.0], 260.0),
        ([0.0, -130.0, 15.0], [0.0, 1.0, 0.0], 260.0),
        ([25.0, -20.0, -130.0], [0.0, 0.0, 1.0], 260.0),
        ([55.0, 35.0, -130.0], [0.0, 0.0, 1.0], 260.0),
        ([-120.0, -120.0, -120.0], [1.0, 1.0, 1.0], 420.0),
        ([90.0, -90.0, 40.0], [-0.7, 0.7, -0.2], 260.0),
    ];
    assert_morton_bvh_and_svo_invariants(&snap, "sol_tng50_590218", rays);
}

#[test]
#[ignore = "needs local HPC simulation data (set CGS_SOL_DATA_DIR)"]
fn sol_multi_simulation_manifest_and_streaming_plan_audit() {
    let tng_path = sol_data_path("HALOSIGHT_TEST_TNG50_CUTOUT", "FIRE_FINESST/cutout_590218.hdf5");
    let fire2_path = sol_data_path("HALOSIGHT_TEST_FIRE2_DIR", "FIRE/snapdir_600");
    let simba_path = sol_data_path(
        "HALOSIGHT_TEST_SIMBA_SNAP",
        "SIMBA_143_normal/snap_m50n512_143.hdf5",
    );
    let m61_fits_path = sol_data_path(
        "HALOSIGHT_TEST_M61_FITS",
        "FIRE_FINESST/J122154+042837-M61/Others/ID35_N4301_cube_pbcor_smoothed.fits",
    );

    // With CGS_SOL_DATA_DIR set all four are required (sol_data_path panics on a missing one).
    if [&tng_path, &fire2_path, &simba_path, &m61_fits_path].iter().all(|p| p.is_none()) {
        return;
    }

    // 1. TNG50-1 cutout inspect + streaming plan
    if let Some(tng_path) = &tng_path {
        let m = inspect_path_fast(tng_path).expect("inspect TNG50-1 cutout");
        assert_eq!(m.format, FileFormat::Hdf5);
        assert_eq!(m.shard_count, 1);
        assert!(m.inspect_ms.is_finite());

        let plan = inspect_hdf5_streaming_plan(
            &StreamingPlanRequest {
                path: Some(tng_path.to_string_lossy().into_owned()),
                ..StreamingPlanRequest::default()
            },
            None,
        );
        assert!(plan.full_load_ram_mb.is_finite() && plan.full_load_ram_mb > 0.0);
        assert!(plan.streaming_peak_ram_mb.is_finite() && plan.streaming_peak_ram_mb > 0.0);
    }

    // 2. FIRE-2 8-shard snapdir_600 inspect + streaming plan
    if let Some(fire2_path) = &fire2_path {
        let m = inspect_path_fast(fire2_path).expect("inspect FIRE-2 snapdir_600");
        assert_eq!(m.format, FileFormat::Hdf5);
        assert_eq!(m.shard_count, 8);
        assert!(m.is_multifile);
        assert!(m.inspect_ms.is_finite());

        let plan = inspect_hdf5_streaming_plan(
            &StreamingPlanRequest {
                path: Some(fire2_path.to_string_lossy().into_owned()),
                ..StreamingPlanRequest::default()
            },
            None,
        );
        assert_eq!(plan.shard_count, 8);
        assert!(plan.streaming_peak_ram_mb.is_finite() && plan.streaming_peak_ram_mb > 0.0);
    }

    // 3. SIMBA 31 GB full box inspect + streaming plan
    if let Some(simba_path) = &simba_path {
        let m = inspect_path_fast(simba_path).expect("inspect SIMBA snap_m50n512_143.hdf5");
        assert_eq!(m.format, FileFormat::Hdf5);
        assert!(m.total_bytes > 30_000_000_000);
        assert!(m.inspect_ms.is_finite());

        let plan = inspect_hdf5_streaming_plan(
            &StreamingPlanRequest {
                path: Some(simba_path.to_string_lossy().into_owned()),
                ..StreamingPlanRequest::default()
            },
            None,
        );
        assert!(plan.full_load_ram_mb.is_finite() && plan.full_load_ram_mb > 0.0);
        assert!(plan.stride_step >= 1);
    }

    // 4. M61 3D/4D FITS cube inspect + pure-Rust load check
    if let Some(m61_fits_path) = &m61_fits_path {
        let m = inspect_path_fast(m61_fits_path).expect("inspect M61 FITS cube");
        assert_eq!(m.format, FileFormat::Fits);
        assert_eq!(m.sim_code, SimCodeKind::FitsCube);
        assert_eq!(m.grid_dims, Some([71, 71, 26]));
        assert!(m.inspect_ms.is_finite());

        let cube = load_fits_cube(m61_fits_path).expect("load M61 FITS cube");
        assert_eq!(cube.finite_count, 71 * 71 * 26);
        assert!(cube.vmin.is_finite() && cube.vmax.is_finite() && cube.vmin < cube.vmax);
    }
}
