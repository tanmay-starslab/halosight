//! End-to-End Verification Suite for Wave 18:
//! Pure-Rust Native Voronoi Super-Resolution Raytracer & Camera-Locked Adaptive Zoom Clipmap.

use cgs_core::clipmap::{AdaptiveClipmapBrick, AdaptiveClipmapCascade, ClipmapHysteresis};
use cgs_core::raycast::SpatialIndex;
use cgs_core::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};
use cgs_core::volume::VolumeField;
use cgs_core::voronoi_render::{
    render_voronoi_frame, render_voronoi_frame_with_row_hook, LocalVoronoiIndex, VoronoiCamera,
    VoronoiField,
};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, Once};

const KPC_TO_CM: f64 = 3.085677581491367e21;

fn make_snapshot_from_cells(
    name: &str,
    box_size_kpc: f64,
    center_kpc: [f64; 3],
    cells: &[(f32, f32, f32, f32, f32, f32, f32)], // (x, y, z, nh, temp, z_met, hsml)
) -> GasSnapshot {
    let n = cells.len();
    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut nh_cm3 = Vec::with_capacity(n);
    let mut temp_k = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);
    let mut hsml_kpc = Vec::with_capacity(n);

    for &(x, y, z, nh, t, zm, h) in cells {
        x_kpc.push(x);
        y_kpc.push(y);
        z_kpc.push(z);
        nh_cm3.push(nh);
        temp_k.push(t);
        metallicity_zsun.push(zm);
        hsml_kpc.push(h);
    }

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: name.to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift: 0.0,
            box_size_kpc,
            center_kpc,
            rvir_kpc: 0.5 * box_size_kpc,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
            cosmology: None,
            vsys_kms: None,
            file_to_local_basis: None,
            sanitized_counts: Default::default(),
            gas_kernel: None,
            sf_gas: None,
        },
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms: vec![0.0; n],
        vy_kms: vec![0.0; n],
        vz_kms: vec![0.0; n],
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun: vec![1.0e4; n],
        x_hi: vec![0.0; n],
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

#[test]
fn test_analytical_uniform_box_column_density_and_weighted_means() {
    // Construct a uniform 100 kpc cubic box [-50, 50]^3 tiled with an 8x8x8 Voronoi lattice.
    // Front half (z < 0): nH = 1e-2 cm^-3, T = 1e4 K, Z = 0.2 Zsun
    // Back half  (z > 0): nH = 3e-2 cm^-3, T = 1e6 K, Z = 1.0 Zsun
    // First test uniform density everywhere (nH = 2.5e-3 cm^-3) -> exact log10 N_H across EVERY pixel!
    let box_len = 100.0_f64;
    let grid_n = 8usize;
    let dx = box_len / grid_n as f64;
    let uniform_nh = 2.5e-3_f32;
    let mut uniform_cells = Vec::with_capacity(grid_n * grid_n * grid_n);
    let mut bilayer_cells = Vec::with_capacity(grid_n * grid_n * grid_n);

    for iz in 0..grid_n {
        let z = -0.5 * box_len + (iz as f64 + 0.5) * dx;
        for iy in 0..grid_n {
            let y = -0.5 * box_len + (iy as f64 + 0.5) * dx;
            for ix in 0..grid_n {
                let x = -0.5 * box_len + (ix as f64 + 0.5) * dx;
                uniform_cells.push((x as f32, y as f32, z as f32, uniform_nh, 1.0e5, 0.5, dx as f32));
                if z < 0.0 {
                    bilayer_cells.push((x as f32, y as f32, z as f32, 1.0e-2, 1.0e4, 0.2, dx as f32));
                } else {
                    bilayer_cells.push((x as f32, y as f32, z as f32, 3.0e-2, 1.0e6, 1.0, dx as f32));
                }
            }
        }
    }

    let uniform_snap = make_snapshot_from_cells("uniform-100kpc", box_len, [0.0, 0.0, 0.0], &uniform_cells);
    let idx = LocalVoronoiIndex::build(&uniform_snap, [0.0, 0.0, 0.0], None);

    let cam = VoronoiCamera {
        eye_kpc: [0.0, 0.0, -200.0],
        target_kpc: [0.0, 0.0, 0.0],
        up: [0.0, 1.0, 0.0],
        fov_deg: 45.0,
        ortho: true,
        ortho_half_height_kpc: 48.0, // strictly inside [-50, 50] so every pixel hits full 100 kpc depth
        width: 64,
        height: 64,
        depth_start_frac: 0.0,
        depth_end_frac: 1.0,
        field: VoronoiField::ColumnDensityNh,
    };

    let frame = render_voronoi_frame(&idx, &uniform_snap, &cam, 1, None, 1)
        .expect("Uniform box render must succeed");
    assert_eq!(frame.width, 64);
    assert_eq!(frame.height, 64);
    assert_eq!(frame.values.len(), 64 * 64);
    assert_eq!(frame.stride, 1);

    let expected_log_nh = ((uniform_nh as f64) * box_len * KPC_TO_CM).log10();
    for (i, &val) in frame.values.iter().enumerate() {
        assert!(val.is_finite(), "Pixel {i} must be finite, got {val}");
        let err = (val as f64 - expected_log_nh).abs();
        assert!(
            err < 0.01,
            "Uniform box log10(N_H) error at pixel {i}: got {val:.6}, expected {expected_log_nh:.6} (err {err:.6} dex)"
        );
    }

    // Verify depth slab clipping [0.25, 0.75] gives exact 50% column density (-0.30103 dex)
    let mut slab_cam = cam.clone();
    slab_cam.depth_start_frac = 0.25;
    slab_cam.depth_end_frac = 0.75;
    let slab_frame = render_voronoi_frame(&idx, &uniform_snap, &slab_cam, 1, None, 2).unwrap();
    let expected_slab = ((uniform_nh as f64) * (0.5 * box_len) * KPC_TO_CM).log10();
    for (i, &val) in slab_frame.values.iter().enumerate() {
        assert!(
            (val as f64 - expected_slab).abs() < 0.01,
            "Slab pixel {i} mismatch: got {val:.6}, expected {expected_slab:.6}"
        );
    }

    // Verify exact mass-weighted temperature & metallicity on the two-layer slab
    let bilayer_snap = make_snapshot_from_cells("bilayer-100kpc", box_len, [0.0, 0.0, 0.0], &bilayer_cells);
    let bi_idx = LocalVoronoiIndex::build(&bilayer_snap, [0.0, 0.0, 0.0], None);

    // Mass-weighted T = (1e-2 * 1e4 + 3e-2 * 1e6) / (1e-2 + 3e-2) = 752_500 K
    let expected_log_t = ((1.0e-2_f64 * 1.0e4 + 3.0e-2 * 1.0e6) / 4.0e-2).log10();
    let mut temp_cam = cam.clone();
    temp_cam.field = VoronoiField::MassWeightedTemp;
    let temp_frame = render_voronoi_frame(&bi_idx, &bilayer_snap, &temp_cam, 1, None, 3).unwrap();
    for (i, &val) in temp_frame.values.iter().enumerate() {
        assert!(
            (val as f64 - expected_log_t).abs() < 0.01,
            "MassWeightedTemp pixel {i} mismatch: got {val:.6}, expected {expected_log_t:.6}"
        );
    }

    // Mass-weighted Z = (1e-2 * 0.2 + 3e-2 * 1.0) / (4e-2) = 0.80 Zsun
    let expected_log_z = ((1.0e-2_f64 * 0.2 + 3.0e-2 * 1.0) / 4.0e-2).log10();
    let mut z_cam = cam.clone();
    z_cam.field = VoronoiField::MassWeightedMetallicity;
    let z_frame = render_voronoi_frame(&bi_idx, &bilayer_snap, &z_cam, 1, None, 4).unwrap();
    for (i, &val) in z_frame.values.iter().enumerate() {
        assert!(
            (val as f64 - expected_log_z).abs() < 0.01,
            "MassWeightedMetallicity pixel {i} mismatch: got {val:.6}, expected {expected_log_z:.6}"
        );
    }
}

#[test]
fn test_deep_zoom_1e5x_fp32_precision_stability_50mpc_box() {
    // 50 Mpc cosmological box with dense sub-kpc cloud structure around (25_000, 25_000, 25_000) kpc
    // zoomed to half_size = 0.25 kpc (50_000 / 0.5 = 10^5x zoom!).
    let focus = [25_000.0_f64, 25_000.0_f64, 25_000.0_f64];
    let half_size = 0.25_f64;

    // Part A: GasSnapshot cells placed around 25_000 kpc with sharp left (low nH) vs right (high nH) Voronoi split
    let mut cells = Vec::new();
    let n_side = 6usize;
    let step = (2.0 * half_size) / n_side as f64;
    for iz in 0..n_side {
        let dz = -half_size + (iz as f64 + 0.5) * step;
        for iy in 0..n_side {
            let dy = -half_size + (iy as f64 + 0.5) * step;
            for ix in 0..n_side {
                let dx = -half_size + (ix as f64 + 0.5) * step;
                let (nh, temp) = if dx < 0.0 {
                    (1.0e-3_f32, 1.0e6_f32)
                } else {
                    (1.0_f32, 1.0e4_f32)
                };
                cells.push((
                    (focus[0] + dx) as f32,
                    (focus[1] + dy) as f32,
                    (focus[2] + dz) as f32,
                    nh,
                    temp,
                    0.5,
                    (step * 0.6) as f32,
                ));
            }
        }
    }
    // Add distant 50 Mpc box corners so full snapshot truly spans 50,000 kpc
    cells.push((0.0, 0.0, 0.0, 1.0e-6, 1.0e7, 0.01, 500.0));
    cells.push((50_000.0, 50_000.0, 50_000.0, 1.0e-6, 1.0e7, 0.01, 500.0));

    let snap = make_snapshot_from_cells("tng50-50mpc-deep-zoom", 50_000.0, focus, &cells);
    let local_idx = LocalVoronoiIndex::build(&snap, focus, Some(half_size));

    // Distant box-corner cells must be culled out of the local zoom index
    assert_eq!(local_idx.len(), n_side * n_side * n_side);

    let cam = VoronoiCamera {
        eye_kpc: [focus[0], focus[1], focus[2] - 2.0],
        target_kpc: focus,
        up: [0.0, 1.0, 0.0],
        fov_deg: 30.0,
        ortho: true,
        ortho_half_height_kpc: 0.24,
        width: 64,
        height: 64,
        depth_start_frac: 0.0,
        depth_end_frac: 1.0,
        field: VoronoiField::ColumnDensityNh,
    };

    let frame = render_voronoi_frame(&local_idx, &snap, &cam, 1, None, 10)
        .expect("10^5x deep-zoom projection must complete without stall");

    // Zero NaNs across all 64x64 pixels and exact analytical left/right column densities!
    let expected_left = (1.0e-3_f64 * (2.0 * half_size) * KPC_TO_CM).log10();
    let expected_right = (1.0_f64 * (2.0 * half_size) * KPC_TO_CM).log10();

    for py in 0..frame.height {
        for px in 0..frame.width {
            let val = frame.values[py * frame.width + px];
            assert!(val.is_finite(), "Deep-zoom pixel ({px},{py}) must be finite");
            // With eye at -z, target at 0, up = +y -> forward = +z, right = forward x up = (-1, 0, 0)
            // So px < 32 corresponds to +x (high nH) and px >= 32 corresponds to -x (low nH).
            if px <= 28 {
                assert!(
                    (val as f64 - expected_right).abs() < 0.01,
                    "High-density half mismatch at ({px},{py}): got {val:.5}, expected {expected_right:.5}"
                );
            } else if px >= 35 {
                assert!(
                    (val as f64 - expected_left).abs() < 0.01,
                    "Low-density half mismatch at ({px},{py}): got {val:.5}, expected {expected_left:.5}"
                );
            }
        }
    }

    // Part B: Sub-global-ULP precision test via build_from_f64_coords!
    // At 25_000 kpc, global f32 ULP is ~0.00195 kpc (~2 pc). Place two cells separated by
    // 0.0002 kpc (0.2 pc — 10x smaller than global f32 ULP!) around focus.
    // Global f32 would collapse both seeds to the exact same coordinate; zoom-frame remapping keeps them crisp!
    let sub_ulp_offset = 0.0001_f64;
    let f64_coords = vec![
        [focus[0] - sub_ulp_offset, focus[1], focus[2]],
        [focus[0] + sub_ulp_offset, focus[1], focus[2]],
    ];
    let sub_hsml = vec![0.0001_f32, 0.0001_f32];
    let sub_snap = make_snapshot_from_cells(
        "sub-ulp-test",
        50_000.0,
        focus,
        &[
            (focus[0] as f32, focus[1] as f32, focus[2] as f32, 1.0e-2, 1.0e6, 0.1, 0.0001),
            (focus[0] as f32, focus[1] as f32, focus[2] as f32, 1.0e2, 1.0e3, 2.0, 0.0001),
        ],
    );
    let sub_idx = LocalVoronoiIndex::build_from_f64_coords(
        &f64_coords,
        &sub_hsml,
        focus,
        Some(0.0005),
    );
    let sub_cam = VoronoiCamera {
        eye_kpc: [focus[0], focus[1], focus[2] - 0.002],
        target_kpc: focus,
        up: [0.0, 1.0, 0.0],
        fov_deg: 30.0,
        ortho: true,
        ortho_half_height_kpc: 0.0004,
        width: 32,
        height: 32,
        depth_start_frac: 0.0,
        depth_end_frac: 1.0,
        field: VoronoiField::SliceDensity,
    };
    let sub_frame = render_voronoi_frame(&sub_idx, &sub_snap, &sub_cam, 1, None, 11).unwrap();
    let left_val = sub_frame.values[16 * 32 + 4];
    let right_val = sub_frame.values[16 * 32 + 28];
    assert!(
        (left_val - right_val).abs() > 3.5,
        "Sub-global-ULP Voronoi boundary must remain razor-sharp after zoom-frame remapping: left={left_val}, right={right_val}"
    );
}

#[test]
fn test_atomic_cancellation_aborts_immediately() {
    let snap = GasSnapshot::generate_synthetic_cgm(25_000, 42);
    let idx = LocalVoronoiIndex::build(&snap, [0.0, 0.0, 0.0], None);
    let cam = VoronoiCamera {
        eye_kpc: [0.0, 0.0, -400.0],
        target_kpc: [0.0, 0.0, 0.0],
        up: [0.0, 1.0, 0.0],
        fov_deg: 45.0,
        ortho: false,
        ortho_half_height_kpc: 200.0,
        width: 512,
        height: 512,
        depth_start_frac: 0.0,
        depth_end_frac: 1.0,
        field: VoronoiField::ColumnDensityNh,
    };

    // 1. Pre-bumped cancel token (token = 8 > seq = 7) must return None before starting any row
    let token = Arc::new(AtomicU64::new(8));
    let rows_started = AtomicUsize::new(0);
    let res = render_voronoi_frame_with_row_hook(&idx, &snap, &cam, 1, Some(&token), 7, |_| {
        rows_started.fetch_add(1, Ordering::SeqCst);
    });
    assert!(res.is_none(), "Stale sequence must be cancelled immediately");
    assert_eq!(
        rows_started.load(Ordering::SeqCst),
        0,
        "Pre-cancelled render must abort before starting any scanline"
    );

    // 2. Deterministic concurrent mid-render cancellation synchronized via barriers
    let live_token = Arc::new(AtomicU64::new(10));
    let entered_render = Arc::new(Barrier::new(2));
    let token_bumped = Arc::new(Barrier::new(2));
    let sync_once = Once::new();

    let bumper = Arc::clone(&live_token);
    let entered_bg = Arc::clone(&entered_render);
    let bumped_bg = Arc::clone(&token_bumped);
    let handle = std::thread::spawn(move || {
        entered_bg.wait();
        bumper.store(11, Ordering::SeqCst);
        bumped_bg.wait();
    });

    let aborted = render_voronoi_frame_with_row_hook(
        &idx,
        &snap,
        &cam,
        1,
        Some(&live_token),
        10,
        |_| {
            sync_once.call_once(|| {
                entered_render.wait();
                token_bumped.wait();
            });
        },
    );
    handle.join().unwrap();
    assert!(
        aborted.is_none(),
        "Mid-render token bump must abort frame and return None"
    );
}

#[test]
fn test_progressive_strides_and_sharp_voronoi_slice_edges() {
    // 1. Progressive stride=4 vs stride=2 vs stride=1 agreement on synthetic CGM halo
    let snap = GasSnapshot::generate_synthetic_cgm(20_000, 99);
    let idx = LocalVoronoiIndex::build(&snap, [0.0, 0.0, 0.0], None);
    let cam = VoronoiCamera {
        eye_kpc: [0.0, 0.0, -350.0],
        target_kpc: [0.0, 0.0, 0.0],
        up: [0.0, 1.0, 0.0],
        fov_deg: 45.0,
        ortho: false,
        ortho_half_height_kpc: 180.0,
        width: 96,
        height: 96,
        depth_start_frac: 0.0,
        depth_end_frac: 1.0,
        field: VoronoiField::ColumnDensityNh,
    };

    let f4 = render_voronoi_frame(&idx, &snap, &cam, 4, None, 1).unwrap();
    let f2 = render_voronoi_frame(&idx, &snap, &cam, 2, None, 2).unwrap();
    let f1 = render_voronoi_frame(&idx, &snap, &cam, 1, None, 3).unwrap();

    assert_eq!((f4.width, f4.height, f4.stride), (24, 24, 4));
    assert_eq!((f2.width, f2.height, f2.stride), (48, 48, 2));
    assert_eq!((f1.width, f1.height, f1.stride), (96, 96, 1));
    assert!(f4.cells_visited > 0 && f1.cells_visited > f4.cells_visited);

    // Verify dynamic ranges and mean log10(N_H) closely agree between stride=4 and stride=1
    let mean_finite = |vals: &[f32]| -> f64 {
        let mut s = 0.0_f64;
        let mut c = 0usize;
        for &v in vals {
            if v.is_finite() {
                s += v as f64;
                c += 1;
            }
        }
        s / c.max(1) as f64
    };
    let m4 = mean_finite(&f4.values);
    let m1 = mean_finite(&f1.values);
    assert!(
        (m4 - m1).abs() < 0.15,
        "Progressive stride=4 mean ({m4:.4}) should closely agree with stride=1 mean ({m1:.4})"
    );
    assert!(f1.vmin <= f1.sigma_clip_vmin && f1.sigma_clip_vmin <= f1.sigma_clip_vmax && f1.sigma_clip_vmax <= f1.vmax);
    assert_eq!(f1.to_f32_le_bytes().len(), f1.values.len() * 4);

    // 2. Sharp Voronoi polyhedron edge test in SliceDensity and SliceTemp (zero smoothing blur!)
    // Two cells at x = -10 and x = +10 -> exact perpendicular bisector plane at x = 0.
    let two_cells = vec![
        (-10.0_f32, 0.0, 0.0, 1.0e-4, 1.0e6, 0.1, 10.0),
        (10.0_f32, 0.0, 0.0, 1.0e1, 1.0e3, 2.0, 10.0),
    ];
    let edge_snap = make_snapshot_from_cells("voronoi-edge", 40.0, [0.0, 0.0, 0.0], &two_cells);
    let edge_idx = LocalVoronoiIndex::build(&edge_snap, [0.0, 0.0, 0.0], None);

    let slice_cam = VoronoiCamera {
        eye_kpc: [0.0, 0.0, -50.0],
        target_kpc: [0.0, 0.0, 0.0],
        up: [0.0, 1.0, 0.0],
        fov_deg: 45.0,
        ortho: true,
        ortho_half_height_kpc: 9.0, // aspect=2.0 -> half_width=18.0 kpc, strictly inside [-20, 20]^3
        width: 128,
        height: 64,
        depth_start_frac: 0.0,
        depth_end_frac: 1.0,
        field: VoronoiField::SliceDensity,
    };

    let slice_n = render_voronoi_frame(&edge_idx, &edge_snap, &slice_cam, 1, None, 4).unwrap();
    // Every single pixel must be EXACTLY -4.0 or +1.0 (crystal-sharp 1-pixel Voronoi edge, zero intermediate values!)
    let mut transitions = 0usize;
    let mid_row = 32 * slice_n.width;
    for px in 0..slice_n.width {
        let v = slice_n.values[mid_row + px];
        assert!(
            (v - (-4.0)).abs() < 1e-4 || (v - 1.0).abs() < 1e-4,
            "SliceDensity must have zero smoothing blur at px={px}, got {v}"
        );
        if px > 0 && (slice_n.values[mid_row + px] - slice_n.values[mid_row + px - 1]).abs() > 4.0 {
            transitions += 1;
        }
    }
    assert_eq!(
        transitions, 1,
        "Expected exactly 1 razor-sharp Voronoi bisector transition across the scanline"
    );

    let mut slice_t_cam = slice_cam.clone();
    slice_t_cam.field = VoronoiField::SliceTemp;
    let slice_t = render_voronoi_frame(&edge_idx, &edge_snap, &slice_t_cam, 1, None, 5).unwrap();
    for px in 0..slice_t.width {
        let v = slice_t.values[mid_row + px];
        assert!(
            (v - 6.0).abs() < 1e-4 || (v - 3.0).abs() < 1e-4,
            "SliceTemp must resolve exact discrete Voronoi cell temperatures, got {v}"
        );
    }
}

#[test]
fn test_adaptive_clipmap_10x_and_100x_zoom_constant_vram_and_hysteresis() {
    let mut snap = GasSnapshot::generate_synthetic_cgm(30_000, 123);
    let focus = [30.0_f64, -20.0, 10.0]; // Off-center CGM cloud location (r = 37.4 kpc)!

    // Embed a dense off-center multiphase CGM cloud complex centered on `focus` so 10x and 100x
    // deep zooms resolve fine internal structure that is sub-voxel at 1x wide-angle scale.
    for iz in -3..=3_i32 {
        for iy in -3..=3_i32 {
            for ix in -3..=3_i32 {
                let dx = ix as f64 * 0.30;
                let dy = iy as f64 * 0.30;
                let dz = iz as f64 * 0.30;
                snap.x_kpc.push((focus[0] + dx) as f32);
                snap.y_kpc.push((focus[1] + dy) as f32);
                snap.z_kpc.push((focus[2] + dz) as f32);
                snap.vx_kms.push(0.0);
                snap.vy_kms.push(0.0);
                snap.vz_kms.push(0.0);
                snap.nh_cm3.push(0.25);
                snap.temp_k.push(1.0e4);
                snap.metallicity_zsun.push(0.5);
                snap.hsml_kpc.push(0.45);
                snap.mass_msun.push(5.0e3);
                snap.x_hi.push(0.2);
            }
        }
    }
    snap.meta.num_cells = snap.x_kpc.len();

    let spatial = SpatialIndex::build(&snap);
    let res = 64usize;

    let brick_1x = AdaptiveClipmapBrick::build(
        &snap,
        Some(&spatial),
        focus,
        100.0,
        res,
        VolumeField::NH,
        None,
    );
    let brick_10x = AdaptiveClipmapBrick::build(
        &snap,
        Some(&spatial),
        focus,
        10.0,
        res,
        VolumeField::NH,
        None,
    );
    let brick_100x = AdaptiveClipmapBrick::build(
        &snap,
        Some(&spatial),
        focus,
        1.0,
        res,
        VolumeField::NH,
        None,
    );

    // 1. Zooming 10x and 100x deeper gives exact 10x and 100x finer spatial resolution
    assert!((brick_1x.voxel_size_kpc / brick_10x.voxel_size_kpc - 10.0).abs() < 1e-9);
    assert!((brick_1x.voxel_size_kpc / brick_100x.voxel_size_kpc - 100.0).abs() < 1e-9);

    // 2. Strictly constant VRAM & brick memory across all zoom factors
    assert_eq!(brick_1x.vram_bytes(), res * res * res);
    assert_eq!(brick_10x.vram_bytes(), brick_1x.vram_bytes());
    assert_eq!(brick_100x.vram_bytes(), brick_1x.vram_bytes());
    assert_eq!(brick_10x.memory_bytes(), brick_1x.memory_bytes());
    assert_eq!(brick_100x.memory_bytes(), brick_1x.memory_bytes());

    // 3. Off-center CGM cloud is richly resolved at 10x & 100x zoom with fewer culled cells than 1x
    assert!(brick_1x.non_empty_voxels > 0);
    assert!(brick_10x.non_empty_voxels > 0);
    assert!(
        brick_100x.non_empty_voxels > (res * res * res) / 2,
        "100x zoomed brick centered on the CGM cloud must be >50% filled, got {}",
        brick_100x.non_empty_voxels
    );
    assert!(
        brick_100x.max_val > brick_1x.max_val - 0.5 && brick_100x.sample_voxel(res / 2, res / 2, res / 2).is_finite(),
        "Center voxel of 100x zoomed brick must sharply resolve the embedded dense cloud"
    );
    assert!(brick_10x.active_cells_used <= brick_1x.active_cells_used);

    // 4. Hysteresis prevents unnecessary re-voxelization on small jitter, rebuilds on large pan/zoom
    let hyst = ClipmapHysteresis::default();
    let mut dynamic_brick = brick_10x.clone();

    // Small pan (1 kpc = 10% of half_size = 10 kpc < 30%) and small zoom (1.2x < 1.8x) -> NO rebuild
    let rebuilt_small = dynamic_brick.update_if_needed(
        &snap,
        Some(&spatial),
        [focus[0] + 1.0, focus[1], focus[2]],
        12.0,
        &hyst,
        None,
    );
    assert!(!rebuilt_small, "Hysteresis should suppress rebuild for small camera jitter");
    assert_eq!(dynamic_brick.center_kpc, focus);

    // Large pan (5 kpc = 50% > 30%) -> MUST rebuild
    let new_focus = [focus[0] + 5.0, focus[1], focus[2]];
    let rebuilt_pan = dynamic_brick.update_if_needed(
        &snap,
        Some(&spatial),
        new_focus,
        10.0,
        &hyst,
        None,
    );
    assert!(rebuilt_pan, "Pan beyond 30% half_size must trigger rebuild");
    assert_eq!(dynamic_brick.center_kpc, new_focus);

    // Large zoom (2.5x deeper: 10 kpc -> 4 kpc, ratio 2.5 > 1.8) -> MUST rebuild
    let rebuilt_zoom = dynamic_brick.update_if_needed(
        &snap,
        Some(&spatial),
        new_focus,
        4.0,
        &hyst,
        None,
    );
    assert!(rebuilt_zoom, "Zoom change > 1.8x must trigger rebuild");
    assert!((dynamic_brick.half_size_kpc - 4.0).abs() < 1e-9);

    // 5. 3-level camera-locked cascade (L2..L4) off-center at constant VRAM
    let mut cascade = AdaptiveClipmapCascade::build(
        &snap,
        Some(&spatial),
        focus,
        400.0,
        80.0,
        45.0,
        32,
        VolumeField::NH,
        hyst,
        None,
    );
    let vram_before = cascade.total_vram_bytes();
    assert_eq!(vram_before, 3 * 32 * 32 * 32);
    assert!(cascade.levels[2].voxel_size_kpc < cascade.levels[1].voxel_size_kpc);
    assert!(cascade.levels[1].voxel_size_kpc < cascade.levels[0].voxel_size_kpc);

    // Zooming camera 5x closer updates cascade with strictly identical VRAM
    let updated = cascade.update_if_needed(&snap, Some(&spatial), focus, 400.0, 16.0, 45.0, None);
    assert!(updated);
    assert_eq!(cascade.total_vram_bytes(), vram_before);
}

#[test]
fn test_centered_hdf5_nonzero_meta_center_and_interior_ortho_alignment() {
    // Real HDF5 cutouts (e.g. TNG50-1) store gas cells centered at [0, 0, 0] while
    // `meta.center_kpc` records the original cosmological box coordinate (~18,000 kpc).
    // LocalVoronoiIndex must keep the AABB at [-half, +half]^3 around [0, 0, 0], NOT stretch
    // to 18,000 kpc, and an orthographic camera inside the box must still integrate the full chord.
    let box_len = 100.0_f64;
    let half = 0.5 * box_len;
    let grid_n = 6usize;
    let dx = box_len / grid_n as f64;
    let uniform_nh = 2.0e-3_f32;
    let mut cells = Vec::with_capacity(grid_n * grid_n * grid_n);
    for iz in 0..grid_n {
        let z = -half + (iz as f64 + 0.5) * dx;
        for iy in 0..grid_n {
            let y = -half + (iy as f64 + 0.5) * dx;
            for ix in 0..grid_n {
                let x = -half + (ix as f64 + 0.5) * dx;
                cells.push((x as f32, y as f32, z as f32, uniform_nh, 1.0e5, 0.5, dx as f32));
            }
        }
    }

    let snap = make_snapshot_from_cells(
        "tng50-centered-cutout",
        box_len,
        [18_250.0, 24_100.0, 12_400.0],
        &cells,
    );
    let idx = LocalVoronoiIndex::build(&snap, [0.0, 0.0, 0.0], None);

    for a in 0..3 {
        assert!(
            (idx.aabb_min_local[a] - (-half)).abs() < 1e-6,
            "aabb_min_local[{a}] = {}, expected {}",
            idx.aabb_min_local[a],
            -half
        );
        assert!(
            (idx.aabb_max_local[a] - half).abs() < 1e-6,
            "aabb_max_local[{a}] = {}, expected {}",
            idx.aabb_max_local[a],
            half
        );
    }

    // Orthographic camera positioned INSIDE the box (z = -10 kpc) must still integrate the full 100 kpc box!
    let cam = VoronoiCamera {
        eye_kpc: [0.0, 0.0, -10.0],
        target_kpc: [0.0, 0.0, 0.0],
        up: [0.0, 1.0, 0.0],
        fov_deg: 22.0,
        ortho: true,
        ortho_half_height_kpc: 40.0,
        width: 32,
        height: 32,
        depth_start_frac: 0.0,
        depth_end_frac: 1.0,
        field: VoronoiField::ColumnDensityNh,
    };
    let frame = render_voronoi_frame(&idx, &snap, &cam, 1, None, 1)
        .expect("interior ortho render must succeed");
    let expected = ((uniform_nh as f64) * box_len * KPC_TO_CM).log10();
    for (i, &val) in frame.values.iter().enumerate() {
        assert!(
            val.is_finite() && (val as f64 - expected).abs() < 0.01,
            "pixel {i}: got {val:.5}, expected {expected:.5}"
        );
    }
}

#[test]
fn test_voronoi_frame_analytic_bmag_beta_sz_h2_sfr() {
    let box_len = 100.0_f64;
    let half = 0.5 * box_len;
    let grid_n = 6usize;
    let dx = box_len / grid_n as f64;
    let nh = 1.0e-1_f32;
    let temp = 1.0e5_f32;
    let z_met = 1.0_f32;
    let mut cells = Vec::with_capacity(grid_n * grid_n * grid_n);
    for iz in 0..grid_n {
        let z = -half + (iz as f64 + 0.5) * dx;
        for iy in 0..grid_n {
            let y = -half + (iy as f64 + 0.5) * dx;
            for ix in 0..grid_n {
                let x = -half + (ix as f64 + 0.5) * dx;
                cells.push((x as f32, y as f32, z as f32, nh, temp, z_met, dx as f32));
            }
        }
    }
    let mut snap = make_snapshot_from_cells("uniform-multi-voronoi", box_len, [0.0, 0.0, 0.0], &cells);
    let n = snap.len();
    let v_cell_kpc3 = dx * dx * dx;
    let cell_mass_msun =
        ((nh as f64) * 1.67262192369e-24 / 0.76 * v_cell_kpc3 * KPC_TO_CM.powi(3)) / 1.98847e33;
    snap.mass_msun = vec![cell_mass_msun as f32; n];
    snap.vz_kms = vec![200.0; n];
    snap.bx_ug = vec![3.0; n];
    snap.by_ug = vec![4.0; n];
    snap.bz_ug = vec![0.0; n]; // |B| = 5.0 uG
    snap.ne_cm3 = vec![1.16e-1; n];
    snap.x_hi = vec![0.5; n];
    snap.sfr_msun_yr = vec![0.02; n];

    let idx = LocalVoronoiIndex::build(&snap, [0.0, 0.0, 0.0], None);
    let base_cam = |field: VoronoiField| VoronoiCamera {
        eye_kpc: [0.0, 0.0, -200.0],
        target_kpc: [0.0, 0.0, 0.0],
        up: [0.0, 1.0, 0.0],
        fov_deg: 22.0,
        ortho: true,
        ortho_half_height_kpc: 35.0,
        width: 16,
        height: 16,
        depth_start_frac: 0.0,
        depth_end_frac: 1.0,
        field,
    };

    // 1. Bmag: mass-weighted log10(|B| / uG) = log10(5.0)
    let f_bmag = render_voronoi_frame(&idx, &snap, &base_cam(VoronoiField::Bmag), 1, None, 1).unwrap();
    let exp_bmag = 5.0_f64.log10();
    for &v in &f_bmag.values {
        assert!((v as f64 - exp_bmag).abs() < 1e-3, "Bmag got {v}, expected {exp_bmag}");
    }

    // 2. PlasmaBeta: P_th / P_B = ((1.0789 n_H + n_e) * k_B * T) / (B_G^2 / 8pi)
    let f_beta = render_voronoi_frame(&idx, &snap, &base_cam(VoronoiField::PlasmaBeta), 1, None, 1).unwrap();
    let p_th = (1.0789 * (nh as f64) + 1.16e-1) * 1.380649e-16 * (temp as f64);
    let b_g = 5.0e-6_f64;
    let p_b = (b_g * b_g) / (8.0 * std::f64::consts::PI);
    let exp_beta = (p_th / p_b).clamp(1e-6, 1e10).log10();
    for &v in &f_beta.values {
        assert!((v as f64 - exp_beta).abs() < 1e-3, "PlasmaBeta got {v}, expected {exp_beta}");
    }

    // 3. ComptonY: log10( (sigma_T k_B / m_e c^2) * n_e * T * L_cm )
    let f_y = render_voronoi_frame(&idx, &snap, &base_cam(VoronoiField::ComptonY), 1, None, 1).unwrap();
    let y_pref = (6.6524587321e-25 * 1.380649e-16) / 8.1871057769e-7;
    let exp_y = (y_pref * 1.16e-1 * (temp as f64) * box_len * KPC_TO_CM).log10();
    for &v in &f_y.values {
        assert!((v as f64 - exp_y).abs() < 0.02, "ComptonY got {v}, expected {exp_y}");
    }

    // 4. Ksz: linear integrated -sigma_T * (v_los / c) * n_e * L_cm (check consistent non-zero finite value)
    let f_ksz = render_voronoi_frame(&idx, &snap, &base_cam(VoronoiField::Ksz), 1, None, 1).unwrap();
    let ksz0 = f_ksz.values[0] as f64;
    assert!(ksz0.is_finite() && ksz0.abs() > 0.0, "Ksz must be finite non-zero, got {ksz0}");
    for &v in &f_ksz.values {
        assert!(((v as f64) - ksz0).abs() / ksz0.abs() < 0.02, "Ksz pixel {v} vs {ksz0}");
    }

    // 5. H2: log10(N_H2) from uniform cold-gas cell_n_h2_cm3_br06 * L_cm
    let mut cold_snap = snap.clone();
    cold_snap.nh_cm3.fill(10.0);
    cold_snap.temp_k.fill(500.0);
    cold_snap.x_hi.fill(0.8);
    let cold_idx = LocalVoronoiIndex::build(&cold_snap, [0.0, 0.0, 0.0], None);
    let f_h2 = render_voronoi_frame(&cold_idx, &cold_snap, &base_cam(VoronoiField::H2), 1, None, 1).unwrap();
    let n_h2 = cgs_core::hih2::cell_n_h2_cm3_br06(10.0, 500.0, 0.8, z_met as f64, 0.0);
    assert!(n_h2 > 0.0, "cold dense gas must produce positive H2 density");
    let exp_h2 = (n_h2 * box_len * KPC_TO_CM).log10();
    for &v in &f_h2.values {
        assert!((v as f64 - exp_h2).abs() < 0.02, "H2 got {v}, expected {exp_h2}");
    }

    // 6. Sfr: log10(Sigma_SFR [Msun/yr/kpc^2]) = log10(rho_SFR * L_kpc)
    let f_sfr = render_voronoi_frame(&idx, &snap, &base_cam(VoronoiField::Sfr), 1, None, 1).unwrap();
    let rho_sfr = cgs_core::hih2::cell_sfr_density_msun_yr_kpc3(&snap, 0);
    let exp_sfr = (rho_sfr * box_len).max(1e-30).log10();
    for &v in &f_sfr.values {
        assert!((v as f64 - exp_sfr).abs() < 0.02, "Sfr got {v}, expected {exp_sfr}");
    }
}
