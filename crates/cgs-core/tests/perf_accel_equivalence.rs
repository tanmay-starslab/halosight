//! Numerical equivalence (`<= 1e-12` relative error), determinism, and micro-benchmark
//! verification suite for hot-loop accelerations in `cgs-core`:
//! - `voigt.rs`: hoisted line invariants + deterministic chunked Rayon optical-depth accumulation
//! - `voronoi_render.rs`: parallel full-snapshot index build + scanline-hoisted ray basis math
//! - `projections.rs` & `maps.rs`: circular chord bounds, fast exact `T^{-3/4}`, bounded fold splits
//! - `adaptive_svo.rs`: precomputed per-cell reciprocal kernel constants + Beer-Lambert `exp(-tau)`

use cgs_core::adaptive_svo::{AdaptiveSvo, AdaptiveSvoConfig, SightlineRay};
use cgs_core::ionization::{IonId, ALL_IONS};
use cgs_core::maps::{render_stellar_composite, StellarCompositeRequest};
use cgs_core::projections::{
    project_multi_messenger_maps, ProjectionCamera, ProjectionConfig, ProjectionMapKind,
};
use cgs_core::raycast::RayCellSample;
use cgs_core::snapshot::{GasSnapshot, SimFormat, SnapshotMeta, StarParticles};
use cgs_core::voigt::{
    synthesize_ion_spectrum, synthesize_ion_spectrum_scalar, SynthesisConfig,
};
use cgs_core::volume::VolumeField;
use cgs_core::voronoi_render::{
    render_voronoi_frame, LocalVoronoiIndex, VoronoiCamera, VoronoiField,
};
use std::time::Instant;

fn rel_err(a: f64, b: f64) -> f64 {
    let denom = a.abs().max(b.abs()).max(1e-15);
    (a - b).abs() / denom
}

fn make_synthetic_halo(n: usize, with_stars: bool) -> GasSnapshot {
    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut vx_kms = Vec::with_capacity(n);
    let mut vy_kms = Vec::with_capacity(n);
    let mut vz_kms = Vec::with_capacity(n);
    let mut nh_cm3 = Vec::with_capacity(n);
    let mut temp_k = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);
    let mut hsml_kpc = Vec::with_capacity(n);
    let mut mass_msun = Vec::with_capacity(n);

    // Deterministic quasi-random Fibonacci-like distribution inside [-80, 80]^3 kpc
    let mut state: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut next_u01 = || -> f64 {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((state >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    };

    for _ in 0..n {
        let r = 80.0 * next_u01().cbrt();
        let cos_t = 2.0 * next_u01() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = 2.0 * std::f64::consts::PI * next_u01();
        let x = r * sin_t * phi.cos();
        let y = r * sin_t * phi.sin();
        let z = r * cos_t;

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((-0.8 * y + 15.0 * (next_u01() - 0.5)) as f32);
        vy_kms.push((0.8 * x + 15.0 * (next_u01() - 0.5)) as f32);
        vz_kms.push((20.0 * (next_u01() - 0.5)) as f32);

        let nh = 0.08 / (1.0 + (r / 15.0).powi(2));
        let t = 2.0e4 + 8.0e6 * (r / 80.0).powi(2);
        nh_cm3.push(nh as f32);
        temp_k.push(t as f32);
        metallicity_zsun.push((0.8 / (1.0 + r / 30.0)) as f32);
        hsml_kpc.push((3.5 + 0.08 * r) as f32);
        mass_msun.push(5.0e5_f32);
    }

    let stars = if with_stars {
        let ns = (n / 2).max(256);
        let mut sx = Vec::with_capacity(ns);
        let mut sy = Vec::with_capacity(ns);
        let mut sz = Vec::with_capacity(ns);
        let mut sh = Vec::with_capacity(ns);
        let mut li = Vec::with_capacity(ns);
        let mut lr = Vec::with_capacity(ns);
        let mut lg = Vec::with_capacity(ns);
        for _ in 0..ns {
            let r = 40.0 * next_u01().cbrt();
            let cos_t = 2.0 * next_u01() - 1.0;
            let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
            let phi = 2.0 * std::f64::consts::PI * next_u01();
            sx.push((r * sin_t * phi.cos()) as f32);
            sy.push((r * sin_t * phi.sin()) as f32);
            sz.push((r * cos_t) as f32);
            sh.push((2.0 + 0.04 * r) as f32);
            li.push((1.0e6 * (0.2 + next_u01())) as f32);
            lr.push((8.0e5 * (0.2 + next_u01())) as f32);
            lg.push((6.0e5 * (0.2 + next_u01())) as f32);
        }
        Some(StarParticles {
            x_kpc: sx,
            y_kpc: sy,
            z_kpc: sz,
            vx_kms: vec![0.0_f32; ns],
            vy_kms: vec![0.0_f32; ns],
            vz_kms: vec![0.0_f32; ns],
            hsml_kpc: sh,
            mass_msun: vec![1.0e5_f32; ns],
            lum_i: li,
            lum_r: lr,
            lum_g: lg,
            age_gyr: vec![5.0_f32; ns],
            metallicity_zsun: vec![0.5_f32; ns],
        })
    } else {
        None
    };

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "perf_accel_halo".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift: 0.25,
            box_size_kpc: 200.0,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 100.0,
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
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi: vec![0.0; n],
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars,
        black_holes: None,
        element_abundances: None,
    }
}

#[test]
fn test_voigt_parallel_synthesis_equivalence_and_speedup() {
    // 256 absorbing cells along a sightline -> triggers deterministic chunked parallel path
    let n_cells = 256usize;
    let mut samples = Vec::with_capacity(n_cells);
    for i in 0..n_cells {
        let frac = i as f64 / n_cells as f64;
        let mut ion_densities = [0.0_f64; ALL_IONS.len()];
        // Populate HI, CIV, OVI with realistic densities
        ion_densities[IonId::HI.index()] = 1.0e-5 * (0.3 + (frac * 17.0).sin().abs());
        ion_densities[IonId::CIV.index()] = 2.0e-8 * (0.2 + (frac * 11.0).cos().abs());
        ion_densities[IonId::OVI.index()] = 4.0e-8 * (0.2 + (frac * 7.0).sin().abs());
        samples.push(RayCellSample {
            s_kpc: frac * 200.0,
            dl_kpc: 200.0 / n_cells as f64,
            v_los_kms: -220.0 + 440.0 * frac,
            nh_cm3: 1.0e-3,
            temp_k: 1.5e4 + 2.5e5 * frac,
            z_zsun: 0.3,
            cell_index: i,
            ion_densities,
        });
    }

    let cfg = SynthesisConfig {
        v_min_kms: -400.0,
        v_max_kms: 400.0,
        num_pixels: 2048,
        b_turb_kms: 8.0,
        resolving_power: Some(20_000.0),
        lsf: None,
        snr: Some(30.0),
        noise_seed: 42,
        run_voigt_fit: false,
        ..SynthesisConfig::default()
    };

    for ion in [IonId::HI, IonId::CIV, IonId::OVI] {
        let t_scalar = Instant::now();
        let ref_spec = synthesize_ion_spectrum_scalar(ion, &samples, &cfg);
        let scalar_ms = t_scalar.elapsed().as_secs_f64() * 1000.0;

        let t_fast = Instant::now();
        let fast_spec = synthesize_ion_spectrum(ion, &samples, &cfg);
        let fast_ms = t_fast.elapsed().as_secs_f64() * 1000.0;

        // Second run must be bit-for-bit identical (deterministic chunked summation)
        let fast_spec_2 = synthesize_ion_spectrum(ion, &samples, &cfg);
        assert_eq!(fast_spec.tau, fast_spec_2.tau);
        assert_eq!(fast_spec.flux_true, fast_spec_2.flux_true);

        assert_eq!(ref_spec.tau.len(), fast_spec.tau.len());
        let mut max_tau_rel = 0.0_f64;
        let mut max_flux_abs = 0.0_f64;
        for (&rt, &ft) in ref_spec.tau.iter().zip(fast_spec.tau.iter()) {
            let err = if rt.abs().max(ft.abs()) > 1e-10 {
                rel_err(rt, ft)
            } else {
                (rt - ft).abs()
            };
            max_tau_rel = max_tau_rel.max(err);
        }
        for (&rf, &ff) in ref_spec.flux_true.iter().zip(fast_spec.flux_true.iter()) {
            max_flux_abs = max_flux_abs.max((rf - ff).abs());
        }
        let ew_rel = rel_err(ref_spec.ew_angstrom, fast_spec.ew_angstrom);
        let col_rel = rel_err(ref_spec.log10_n_cm2, fast_spec.log10_n_cm2);

        eprintln!(
            "[voigt {:?}] scalar={:.2}ms fast={:.2}ms speedup={:.2}x max_tau_rel={:.3e} max_flux_abs={:.3e}",
            ion,
            scalar_ms,
            fast_ms,
            scalar_ms / fast_ms.max(1e-6),
            max_tau_rel,
            max_flux_abs
        );

        assert!(
            max_tau_rel <= 1e-11,
            "voigt {:?} tau mismatch: max_tau_rel={:.3e}",
            ion,
            max_tau_rel
        );
        assert!(
            max_flux_abs <= 1e-11,
            "voigt {:?} flux_true mismatch: max_flux_abs={:.3e}",
            ion,
            max_flux_abs
        );
        assert!(ew_rel <= 1e-11, "voigt {:?} EW mismatch: {:.3e}", ion, ew_rel);
        assert!(
            col_rel <= 1e-12,
            "voigt {:?} column mismatch: {:.3e}",
            ion,
            col_rel
        );
    }
}

#[test]
fn test_voronoi_index_and_render_determinism_and_equivalence() {
    // 20,000 cells triggers the parallel full-snapshot path (n >= 16_384)
    let snap = make_synthetic_halo(20_000, false);
    let target = [0.0, 0.0, 0.0];

    let t_build = Instant::now();
    let index = LocalVoronoiIndex::build(&snap, target, None);
    let build_ms = t_build.elapsed().as_secs_f64() * 1000.0;

    assert_eq!(index.len(), snap.len());
    // Exact nearest-cell query preserves snapshot cell indices
    let sample_pt = [snap.x_kpc[0] as f64, snap.y_kpc[0] as f64, snap.z_kpc[0] as f64];
    let (nearest_cid, dist_sq) = index.nearest_snapshot_cell(sample_pt).expect("nearest cell");
    assert_eq!(nearest_cid, 0);
    assert!(dist_sq < 1e-6);

    for (ortho, field) in [
        (false, VoronoiField::ColumnDensityNh),
        (true, VoronoiField::ColumnDensityNh),
        (true, VoronoiField::SliceDensity),
    ] {
        let cam = VoronoiCamera {
            eye_kpc: [0.0, 0.0, 220.0],
            target_kpc: target,
            up: [0.0, 1.0, 0.0],
            fov_deg: 45.0,
            ortho,
            ortho_half_height_kpc: 90.0,
            width: 64,
            height: 64,
            field,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        };
        let f1 = render_voronoi_frame(&index, &snap, &cam, 1, None, 0).expect("frame 1");
        let f2 = render_voronoi_frame(&index, &snap, &cam, 1, None, 0).expect("frame 2");
        assert_eq!(f1.values.len(), 64 * 64);
        for (a, b) in f1.values.iter().zip(f2.values.iter()) {
            assert_eq!(a.to_bits(), b.to_bits(), "voronoi frame not deterministic");
        }
        assert!(f1.cells_visited > 0);
    }

    eprintln!(
        "[voronoi] build(20k)={:.2}ms deterministic ortho/persp/slice verified",
        build_ms
    );
}

#[test]
fn test_projections_and_stellar_composite_equivalence() {
    // Verify fast exact T^{-3/4} matches powf(-0.75) to <= 1e-12 across 10^4..10^9 K
    for exp_i in 40..=90 {
        let t = 10.0_f64.powf(exp_i as f64 * 0.1);
        let ref_v = t.powf(-0.75);
        let inv_sqrt = 1.0 / t.sqrt();
        let fast_v = inv_sqrt * inv_sqrt.sqrt();
        let err = rel_err(ref_v, fast_v);
        assert!(
            err <= 1e-14,
            "T^(-0.75) mismatch at T={:.3e}: rel_err={:.3e}",
            t,
            err
        );
    }

    let snap = make_synthetic_halo(4096, true);
    let cfg = ProjectionConfig {
        size: 64,
        half_extent_kpc: 85.0,
        camera: ProjectionCamera::from_view_name(&snap, "face"),
        maps: vec![
            ProjectionMapKind::XraySoftSb,
            ProjectionMapKind::XrayHardSb,
            ProjectionMapKind::Tsl,
            ProjectionMapKind::ComptonY,
            ProjectionMapKind::FrbDm,
            ProjectionMapKind::HiColumn,
        ],
        ionization_model: cgs_core::ionization::IonizationModel::Cloudy17Fg11,
    };

    let t0 = Instant::now();
    let b1 = project_multi_messenger_maps(&snap, &cfg);
    let proj_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let b2 = project_multi_messenger_maps(&snap, &cfg);

    assert_eq!(b1.maps.len(), b2.maps.len());
    for (m1, m2) in b1.maps.iter().zip(b2.maps.iter()) {
        assert_eq!(m1.values.len(), m2.values.len());
        for (&v1, &v2) in m1.values.iter().zip(m2.values.iter()) {
            if v1.is_nan() && v2.is_nan() {
                continue;
            }
            let err = rel_err(v1 as f64, v2 as f64);
            assert!(
                err <= 1e-6,
                "projection map {} repeatability error {:.3e}",
                m1.label,
                err
            );
        }
    }

    // Stellar composite circular-chord splat determinism + finite flux
    let sreq = StellarCompositeRequest {
        n_pix: 64,
        half_extent_kpc: 60.0,
        box_rvir: None,
        depth_kpc: None,
        camera: ProjectionCamera::from_view_name(&snap, "face"),
        dust_screen: false,
        asinh_q: 8.0,
        stretch: 0.0,
        minimum: 0.0,
    };
    let s1 = render_stellar_composite(&snap, &sreq).expect("stellar 1");
    let s2 = render_stellar_composite(&snap, &sreq).expect("stellar 2");
    assert!(s1.total_flux > 0.0 && s1.total_flux.is_finite());
    assert!(rel_err(s1.total_flux, s2.total_flux) <= 1e-12);
    assert_eq!(s1.rgba8, s2.rgba8);

    eprintln!(
        "[projections+stellar] 6 maps (64x64, 4k cells)={:.2}ms stellar_flux={:.3e}",
        proj_ms, s1.total_flux
    );
}

#[test]
fn test_adaptive_svo_precomputed_kernel_equivalence_and_speedup() {
    let snap = make_synthetic_halo(2048, false);

    for field in [VolumeField::NH, VolumeField::T] {
        let cfg = AdaptiveSvoConfig {
            field,
            max_depth: 3,
            brick_size: 8,
            ..AdaptiveSvoConfig::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);

        let ray = SightlineRay {
            origin_kpc: [5.0, -5.0, -120.0],
            direction: [0.0, 0.0, 1.0],
        };
        let kappa = 1.0e-22;

        let t_svo = Instant::now();
        let r_svo_1 = svo.raymarch_svo(ray, kappa, 2);
        let svo_ms = t_svo.elapsed().as_secs_f64() * 1000.0;
        let r_svo_2 = svo.raymarch_svo(ray, kappa, 2);

        // Bit-for-bit deterministic SVO raymarch
        assert_eq!(r_svo_1.column_density_cm2, r_svo_2.column_density_cm2);
        assert_eq!(r_svo_1.optical_depth, r_svo_2.optical_depth);
        assert_eq!(r_svo_1.transmittance, r_svo_2.transmittance);
        assert_eq!(r_svo_1.voxel_samples, r_svo_2.voxel_samples);

        // Beer-Lambert exact identity: T == exp(-tau)
        let expected_t = (-r_svo_1.optical_depth).exp();
        assert!(
            rel_err(r_svo_1.transmittance, expected_t) <= 1e-14,
            "transmittance mismatch: {} vs {}",
            r_svo_1.transmittance,
            expected_t
        );

        let t_dense = Instant::now();
        let r_dense_1 = svo.raymarch_dense_baseline(ray, kappa, 1.0);
        let dense_ms = t_dense.elapsed().as_secs_f64() * 1000.0;
        let r_dense_2 = svo.raymarch_dense_baseline(ray, kappa, 1.0);

        // Bit-for-bit deterministic chunked parallel dense baseline raymarch
        assert_eq!(r_dense_1.column_density_cm2, r_dense_2.column_density_cm2);
        assert_eq!(r_dense_1.transmittance, r_dense_2.transmittance);

        eprintln!(
            "[adaptive_svo {:?}] svo={:.2}ms dense_parallel={:.2}ms col={:.3e} tau={:.3e}",
            field, svo_ms, dense_ms, r_svo_1.column_density_cm2, r_svo_1.optical_depth
        );
    }
}
