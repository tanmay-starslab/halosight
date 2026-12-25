//! Wave 149 adversarial numerical edge-case & robustness tests for `cgs-core`.
//!
//! Stress-tests physics kernels against:
//! - empty snapshots (0 cells)
//! - 1-cell snapshots
//! - degenerate bounding boxes (coincident cells, zero/negative/NaN box_size)
//! - NaN / +Inf / -Inf / subnormal values
//! - zero / negative densities, temperatures, metallicities, masses, hsml
//! - extreme redshifts (z = 0, z = 15, negative, NaN, Inf)
//! - zero-length / negative-length / NaN / zero-direction rays

use cgs_core::absorbers::{spice_extract, SpiceConfig};
use cgs_core::cosmology::FlatLcdmCosmology;
use cgs_core::emissivity::{
    emissivity_cgs, log10_emissivity, log10_surface_brightness, surface_brightness_cgs,
};
use cgs_core::ionization::{
    ion_fraction, ion_number_density, FixedRedshiftCloudyLut, IonId, IonizationModel, ALL_IONS,
};
use cgs_core::maps::{render_field_map, MapField, MapMethod, MapRequest, MapWeight};
use cgs_core::mhd_topology::{
    analyze_mhd_topology, compute_mhd_turbulence, deposit_mhd_grid, run_rm_synthesis,
    MhdAnalysisRequest, RmRadioBand,
};
use cgs_core::phase_space::{build_nfw_caustic_curve, nfw_escape_velocity_kms, RheeZone};
use cgs_core::projections::{
    project_multi_messenger_maps, ProjectionCamera, ProjectionConfig, ProjectionMapKind,
};
use cgs_core::raycast::{RayCellSample, RaySpec, SpatialIndex};
use cgs_core::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};
use cgs_core::sph_deposit::Deposition;
use cgs_core::voigt::{
    apply_photon_noise, convolve_lsf, faddeeva_voigt_h, synthesize_all_16_ions,
    synthesize_ion_spectrum, voigt_profile_batch4, voigt_profile_slice, SynthesisConfig,
};
use cgs_core::volume::{
    cooling_lambda_cgs, evaluate_cell_field, evaluate_cell_linear_snapshot, voxelize_cube,
    VolumeField, VolumeRequest,
};

fn make_meta(name: &str, num_cells: usize, redshift: f64, box_size_kpc: f64, rvir_kpc: f64) -> SnapshotMeta {
    SnapshotMeta {
        name: name.to_string(),
        format: SimFormat::Synthetic,
        num_cells,
        redshift,
        box_size_kpc,
        periodic: false,
        periodic_origin_kpc: None,
        crop_radius_kpc: None,
        center_kpc: [0.0, 0.0, 0.0],
        rvir_kpc,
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
    }
}

fn empty_snapshot() -> GasSnapshot {
    GasSnapshot {
        meta: make_meta("empty", 0, 0.0, 0.0, 0.0),
        x_kpc: vec![],
        y_kpc: vec![],
        z_kpc: vec![],
        vx_kms: vec![],
        vy_kms: vec![],
        vz_kms: vec![],
        nh_cm3: vec![],
        temp_k: vec![],
        metallicity_zsun: vec![],
        hsml_kpc: vec![],
        mass_msun: vec![],
        x_hi: vec![],
        bx_ug: vec![],
        by_ug: vec![],
        bz_ug: vec![],
        ne_cm3: vec![],
        sfr_msun_yr: vec![],
        dust_msun: vec![],
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn one_cell_snapshot(
    pos: [f32; 3],
    vel: [f32; 3],
    nh: f32,
    temp: f32,
    z_met: f32,
    hsml: f32,
    mass: f32,
    redshift: f64,
    with_bfield: Option<[f32; 3]>,
    with_ne: Option<f32>,
) -> GasSnapshot {
    GasSnapshot {
        meta: make_meta("one_cell", 1, redshift, 100.0, 50.0),
        x_kpc: vec![pos[0]],
        y_kpc: vec![pos[1]],
        z_kpc: vec![pos[2]],
        vx_kms: vec![vel[0]],
        vy_kms: vec![vel[1]],
        vz_kms: vec![vel[2]],
        nh_cm3: vec![nh],
        temp_k: vec![temp],
        metallicity_zsun: vec![z_met],
        hsml_kpc: vec![hsml],
        mass_msun: vec![mass],
        x_hi: vec![0.0],
        bx_ug: with_bfield.map(|b| vec![b[0]]).unwrap_or_default(),
        by_ug: with_bfield.map(|b| vec![b[1]]).unwrap_or_default(),
        bz_ug: with_bfield.map(|b| vec![b[2]]).unwrap_or_default(),
        ne_cm3: with_ne.map(|v| vec![v]).unwrap_or_default(),
        sfr_msun_yr: vec![],
        dust_msun: vec![],
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

fn degenerate_bbox_snapshot() -> GasSnapshot {
    // 8 cells all at the exact same point (0, 0, 0), with box_size_kpc = 0.0
    let n = 8;
    GasSnapshot {
        meta: make_meta("degenerate_bbox", n, 0.0, 0.0, 0.0),
        x_kpc: vec![0.0; n],
        y_kpc: vec![0.0; n],
        z_kpc: vec![0.0; n],
        vx_kms: vec![10.0; n],
        vy_kms: vec![-5.0; n],
        vz_kms: vec![2.0; n],
        nh_cm3: vec![1e-3; n],
        temp_k: vec![1e5; n],
        metallicity_zsun: vec![0.3; n],
        hsml_kpc: vec![0.0; n],
        mass_msun: vec![1e5; n],
        x_hi: vec![0.0; n],
        bx_ug: vec![1.0; n],
        by_ug: vec![0.0; n],
        bz_ug: vec![0.0; n],
        ne_cm3: vec![1e-3; n],
        sfr_msun_yr: vec![],
        dust_msun: vec![],
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

fn adversarial_cells_snapshot() -> GasSnapshot {
    // Mix of clean, zero, negative, NaN, +Inf, -Inf, and subnormal cell fields
    let sub = f32::from_bits(1);
    GasSnapshot {
        meta: make_meta("adversarial", 7, 15.0, f64::NAN, -10.0),
        x_kpc: vec![0.0, 5.0, -5.0, 10.0, -10.0, 1.0, 2.0],
        y_kpc: vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        z_kpc: vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        vx_kms: vec![0.0, f32::NAN, f32::INFINITY, f32::NEG_INFINITY, sub, -100.0, 50.0],
        vy_kms: vec![0.0, 10.0, f32::NAN, 0.0, sub, 0.0, 0.0],
        vz_kms: vec![0.0, 0.0, 0.0, f32::NAN, sub, 0.0, 0.0],
        nh_cm3: vec![1e-3, 0.0, -1.0, f32::NAN, f32::INFINITY, f32::NEG_INFINITY, sub],
        temp_k: vec![1e5, 0.0, -500.0, f32::NAN, f32::INFINITY, f32::NEG_INFINITY, sub],
        metallicity_zsun: vec![0.5, 0.0, -0.5, f32::NAN, f32::INFINITY, f32::NEG_INFINITY, sub],
        hsml_kpc: vec![5.0, 0.0, -2.0, f32::NAN, f32::INFINITY, f32::NEG_INFINITY, sub],
        mass_msun: vec![1e6, 0.0, -1e4, f32::NAN, f32::INFINITY, f32::NEG_INFINITY, sub],
        x_hi: vec![0.0, 0.0, -1.0, f32::NAN, f32::INFINITY, 2.0, sub],
        bx_ug: vec![1.0, 0.0, -1.0, f32::NAN, f32::INFINITY, f32::NEG_INFINITY, sub],
        by_ug: vec![0.0; 7],
        bz_ug: vec![0.0; 7],
        ne_cm3: vec![1e-3, 0.0, -1.0, f32::NAN, f32::INFINITY, f32::NEG_INFINITY, sub],
        sfr_msun_yr: vec![0.0, 0.0, -1.0, f32::NAN, f32::INFINITY, 0.0, sub],
        dust_msun: vec![0.0, 0.0, -1.0, f32::NAN, f32::INFINITY, 0.0, sub],
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

#[test]
fn stress_raycast_empty_1cell_degenerate_and_adversarial() {
    // 1. Empty snapshot
    let empty = empty_snapshot();
    let idx_empty = SpatialIndex::build(&empty);
    assert_eq!(idx_empty.num_cells, 0);
    assert!(idx_empty.nearest_cell([0.0, 0.0, 0.0]).is_none());
    assert!(idx_empty.nearest_k([0.0, 0.0, 0.0], 5).is_empty());
    assert!(idx_empty.within_radius([0.0, 0.0, 0.0], 10.0).is_empty());

    let base_ray = RaySpec {
        origin_kpc: [-50.0, 0.0, 0.0],
        direction: [1.0, 0.0, 0.0],
        length_kpc: 100.0,
        step_kpc: None,
        num_samples: None,
        redshift: Some(0.0),
        hubble_flow: true,
    };
    let res = idx_empty.cast_ray(&empty, &base_ray);
    assert!(res.samples.is_empty());
    assert!(res.total_nh_cm2.is_finite() && res.total_nh_cm2 == 0.0);

    // 2. 1-cell snapshot at z=0 and z=15
    for z in [0.0, 15.0] {
        let one = one_cell_snapshot(
            [0.0, 0.0, 0.0],
            [10.0, -20.0, 5.0],
            1e-3,
            1e5,
            0.3,
            10.0,
            1e6,
            z,
            Some([2.0, 0.0, 0.0]),
            Some(1.16e-3),
        );
        let idx = SpatialIndex::build(&one);
        assert!(idx.nearest_cell([0.0, 0.0, 0.0]).is_some());
        assert!(idx.nearest_cell([f32::NAN, 0.0, 0.0]).is_none());
        assert!(idx.nearest_k([f32::NAN, 0.0, 0.0], 1).is_empty());
        assert!(idx.nearest_k([f32::INFINITY, 0.0, 0.0], 1).is_empty());

        let mut ray = base_ray.clone();
        ray.redshift = Some(z);
        let r = idx.cast_ray(&one, &ray);
        assert!(r.total_nh_cm2.is_finite() && r.total_nh_cm2 >= 0.0);
        assert!(r.multi_messenger.dm_pc_cm3.is_finite());
        assert!(r.multi_messenger.rm_rad_m2.is_finite());
        assert!(r.multi_messenger.compton_y.is_finite());
        assert!(r.multi_messenger.ksz_b.is_finite());
        assert!(r.multi_messenger.ksz_dt_uk.is_finite());
        for c in r.column_densities_cm2 {
            assert!(c.is_finite() && c >= 0.0);
        }

        // Zero-length, negative-length, NaN, zero-direction rays
        for bad_ray in [
            RaySpec { length_kpc: 0.0, ..ray.clone() },
            RaySpec { length_kpc: -10.0, ..ray.clone() },
            RaySpec { length_kpc: f64::NAN, ..ray.clone() },
            RaySpec { length_kpc: f64::INFINITY, ..ray.clone() },
            RaySpec { direction: [0.0, 0.0, 0.0], ..ray.clone() },
            RaySpec { direction: [f64::NAN, 1.0, 0.0], ..ray.clone() },
            RaySpec { origin_kpc: [f64::INFINITY, 0.0, 0.0], ..ray.clone() },
            RaySpec { step_kpc: Some(0.0), ..ray.clone() },
            RaySpec { step_kpc: Some(-1.0), ..ray.clone() },
            RaySpec { step_kpc: Some(f64::NAN), ..ray.clone() },
            RaySpec { step_kpc: Some(1e-30), ..ray.clone() },
        ] {
            let br = idx.cast_ray(&one, &bad_ray);
            assert!(br.total_nh_cm2.is_finite());
            assert!(br.multi_messenger.dm_pc_cm3.is_finite());
        }
    }

    // 3. Degenerate bounding box (8 coincident cells, hsml=0, box_size=0)
    let degen = degenerate_bbox_snapshot();
    let idx_degen = SpatialIndex::build(&degen);
    let r_degen = idx_degen.cast_ray(&degen, &base_ray);
    assert!(r_degen.total_nh_cm2.is_finite() && r_degen.total_nh_cm2 >= 0.0);
    let r_degen_per = idx_degen.cast_ray_periodic(&degen, &base_ray);
    assert!(r_degen_per.total_nh_cm2.is_finite() && r_degen_per.total_nh_cm2 >= 0.0);

    // 4. Adversarial cell values (NaN/Inf/neg/zero/subnormal)
    let adv = adversarial_cells_snapshot();
    let idx_adv = SpatialIndex::build(&adv);
    let r_adv = idx_adv.cast_ray(&adv, &base_ray);
    assert!(r_adv.total_nh_cm2.is_finite() && r_adv.total_nh_cm2 >= 0.0, "total_nh_cm2={}", r_adv.total_nh_cm2);
    assert!(r_adv.multi_messenger.dm_pc_cm3.is_finite() && r_adv.multi_messenger.dm_pc_cm3 >= 0.0, "dm={}", r_adv.multi_messenger.dm_pc_cm3);
    assert!(r_adv.multi_messenger.rm_rad_m2.is_finite(), "rm={}", r_adv.multi_messenger.rm_rad_m2);
    assert!(r_adv.multi_messenger.compton_y.is_finite() && r_adv.multi_messenger.compton_y >= 0.0, "y={}", r_adv.multi_messenger.compton_y);
    assert!(r_adv.multi_messenger.ksz_b.is_finite(), "ksz_b={}", r_adv.multi_messenger.ksz_b);
    assert!(r_adv.multi_messenger.ksz_dt_uk.is_finite(), "ksz_dt={}", r_adv.multi_messenger.ksz_dt_uk);
    for (k, c) in r_adv.column_densities_cm2.iter().enumerate() {
        assert!(c.is_finite() && *c >= 0.0, "ion {k} col={c}");
    }

    // 5. Snapshot with NaN/Inf coordinates
    let nan_pos = one_cell_snapshot(
        [f32::NAN, f32::INFINITY, f32::NEG_INFINITY],
        [0.0; 3],
        1e-3,
        1e5,
        0.3,
        5.0,
        1e5,
        0.0,
        None,
        None,
    );
    let idx_nan_pos = SpatialIndex::build(&nan_pos);
    let r_nan_pos = idx_nan_pos.cast_ray(&nan_pos, &base_ray);
    assert!(r_nan_pos.total_nh_cm2.is_finite());
}

#[test]
fn stress_voigt_profiles_and_synthesis() {
    let sub = f64::from_bits(1);
    let vals = [
        0.0,
        -0.0,
        sub,
        -sub,
        1e-15,
        1.0,
        1e5,
        1e160,
        f64::MAX,
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ];
    for &a in &vals {
        for &u in &vals {
            let h = faddeeva_voigt_h(a, u);
            assert!(h.is_finite() && h >= 0.0, "faddeeva_voigt_h({a}, {u}) = {h}");
        }
        // Mixed finite + extreme in batch4
        let batch = voigt_profile_batch4([0.0, f64::NAN, f64::INFINITY, 1e160], a);
        for (i, &v) in batch.iter().enumerate() {
            assert!(v.is_finite() && v >= 0.0, "batch4[{i}] for a={a} = {v}");
        }
        let mut out = vec![0.0; vals.len()];
        voigt_profile_slice(&vals, a, &mut out);
        for (i, &v) in out.iter().enumerate() {
            assert!(v.is_finite() && v >= 0.0, "slice[{i}] for a={a} = {v}");
        }
    }

    // Spectrum synthesis with empty, 1-cell, and adversarial samples
    let cfg = SynthesisConfig::default();
    let empty_spec = synthesize_ion_spectrum(IonId::OVI, &[], &cfg);
    assert!(empty_spec.flux_observed.iter().all(|v| v.is_finite()));

    let adv_sample = RayCellSample {
        s_kpc: 0.0,
        dl_kpc: f64::NAN,
        v_los_kms: f64::INFINITY,
        nh_cm3: -1.0,
        temp_k: f64::NAN,
        z_zsun: -0.5,
        cell_index: 0,
        ion_densities: [f64::NAN; 16],
    };
    let adv_sample2 = RayCellSample {
        s_kpc: 1.0,
        dl_kpc: 1.0,
        v_los_kms: 0.0,
        nh_cm3: 1e-3,
        temp_k: 0.0,
        z_zsun: 0.3,
        cell_index: 1,
        ion_densities: [1e-6; 16],
    };
    for s in [
        synthesize_ion_spectrum(IonId::HI, &[adv_sample.clone(), adv_sample2.clone()], &cfg),
        synthesize_ion_spectrum(
            IonId::OVI,
            std::slice::from_ref(&adv_sample2),
            &SynthesisConfig {
                v_min_kms: 0.0,
                v_max_kms: 0.0,
                num_pixels: 1,
                b_turb_kms: -5.0,
                resolving_power: Some(0.0),
                redshift: 15.0,
                ..SynthesisConfig::default()
            },
        ),
    ] {
        assert!(s.flux_observed.iter().all(|v| v.is_finite()));
        assert!(s.tau.iter().all(|v| v.is_finite()));
        assert!(s.ew_angstrom.is_finite());
        assert!(s.v_centroid_kms.is_finite());
        assert!(s.dv90_kms.is_finite());
    }
    let all16 = synthesize_all_16_ions(&[adv_sample, adv_sample2], &cfg);
    assert_eq!(all16.len(), 16);
    for sp in &all16 {
        assert!(sp.flux_observed.iter().all(|v| v.is_finite()));
    }

    // LSF convolution & photon noise edge cases
    assert!(convolve_lsf(&[], 2.0, 20000.0).is_empty());
    assert!(convolve_lsf(&[1.0], 0.0, 20000.0).iter().all(|v| v.is_finite()));
    assert!(convolve_lsf(&[1.0, 0.5, 1.0], f64::NAN, 20000.0).iter().all(|v| v.is_finite()));
    assert!(convolve_lsf(&[1.0, 0.5, 1.0], 2.0, f64::NAN).iter().all(|v| v.is_finite()));
    assert!(convolve_lsf(&[1.0, 0.5, 1.0], 2.0, -100.0).iter().all(|v| v.is_finite()));

    for snr in [0.0, -10.0, f64::NAN, f64::INFINITY] {
        let (noisy, err) = apply_photon_noise(&[1.0, 0.5, 0.0], snr, 42);
        assert!(noisy.iter().all(|v| v.is_finite()), "noisy non-finite for snr={snr}");
        assert!(err.iter().all(|v| v.is_finite()), "err non-finite for snr={snr}");
    }
}

#[test]
fn stress_cloudy_and_emissivity() {
    let sub = f64::from_bits(1);
    let extremes = [0.0, -1.0, sub, 1e-12, 1e6, f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
    let redshifts = [0.0, 15.0, -1.0, f64::NAN, f64::INFINITY];

    for &z in &redshifts {
        let lut = FixedRedshiftCloudyLut::new(z, IonizationModel::Cloudy17Fg11, &ALL_IONS);
        for &nh in &extremes {
            for &t in &extremes {
                for &zm in &[0.0, -1.0, 1.0, f64::NAN, f64::INFINITY] {
                    let f_ovi = ion_fraction(IonId::OVI, nh, t, z);
                    assert!(f_ovi.is_finite() && (0.0..=1.0).contains(&f_ovi), "f_ovi={f_ovi} ({nh},{t},{zm},{z})");
                    let n_ovi = ion_number_density(IonId::OVI, nh, t, zm, z);
                    assert!(n_ovi.is_finite() && n_ovi >= 0.0, "n_ovi={n_ovi} ({nh},{t},{zm},{z})");
                    let n_lut = lut.ion_number_density(IonId::OVI, nh, t, zm);
                    assert!(n_lut.is_finite() && n_lut >= 0.0, "n_lut={n_lut} ({nh},{t},{zm},{z})");
                }
            }
        }
    }

    for &x in &extremes {
        for &z in &redshifts {
            let le = log10_emissivity(0, x, x, x);
            assert!(le.is_finite(), "log10_emissivity({x})={le}");
            let e = emissivity_cgs(0, x, x, x);
            assert!(e.is_finite() && e >= 0.0, "emissivity_cgs({x})={e}");
            let sb = surface_brightness_cgs(x, z);
            assert!(sb.is_finite() && sb >= 0.0, "surface_brightness_cgs({x}, {z})={sb}");
            let lsb = log10_surface_brightness(x, z);
            assert!(lsb.is_finite(), "log10_surface_brightness({x}, {z})={lsb}");
        }
    }
    // Out-of-bounds line_idx
    assert!(emissivity_cgs(999, -2.0, 0.0, 5.0).is_finite());
}

#[test]
fn stress_cosmology_extremes() {
    let sub = f64::from_bits(1);
    let zs = [0.0, 15.0, -1.0, sub, 1e10, f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
    let cosmos = [
        FlatLcdmCosmology::PLANCK18,
        FlatLcdmCosmology { h0_kms_mpc: 0.0, omega_m: 0.3, omega_l: 0.7 },
        FlatLcdmCosmology { h0_kms_mpc: -70.0, omega_m: 0.0, omega_l: 0.0 },
        FlatLcdmCosmology { h0_kms_mpc: f64::NAN, omega_m: f64::NAN, omega_l: f64::NAN },
        FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: 1.0, omega_l: 0.0 },
    ];
    for c in cosmos {
        for &z in &zs {
            let dl = c.luminosity_distance_mpc(z);
            assert!(dl.is_finite() && dl >= 0.0, "dL({c:?}, {z}) = {dl}");
            let age = c.cosmic_age_gyr(z);
            assert!(age.is_finite() && age >= 0.0, "age({c:?}, {z}) = {age}");
            let ez = c.e_z(z);
            assert!(ez.is_finite() && ez >= 0.0, "e_z({c:?}, {z}) = {ez}");
            let dvir = c.bryan_norman_delta_vir(z);
            assert!(dvir.is_finite() && dvir > 0.0, "delta_vir({c:?}, {z}) = {dvir}");
            for &m in &[0.0, -1.0, 1e12, f64::NAN, f64::INFINITY] {
                let r200 = c.r200c_kpc(m, z);
                assert!(r200.is_finite() && r200 >= 0.0, "r200c({c:?}, {m}, {z}) = {r200}");
                let t200 = c.t200c_k(m, z);
                assert!(t200.is_finite() && t200 >= 0.0, "t200c({c:?}, {m}, {z}) = {t200}");
                let rvir = c.r_vir_bryan_norman_kpc(m, z);
                assert!(rvir.is_finite() && rvir >= 0.0, "rvir({c:?}, {m}, {z}) = {rvir}");
                let tvir = c.t_vir_bryan_norman_k(m, z);
                assert!(tvir.is_finite() && tvir >= 0.0, "tvir({c:?}, {m}, {z}) = {tvir}");
            }
        }
        for &t in &[-1.0, 0.0, 0.5, 13.8, 100.0, f64::NAN, f64::INFINITY] {
            let z_inv = c.redshift_from_cosmic_age(t);
            assert!(z_inv.is_finite() && z_inv >= 0.0, "z(t={t}) = {z_inv}");
        }
    }
}

#[test]
fn stress_maps_and_projections() {
    let snaps = [
        empty_snapshot(),
        one_cell_snapshot([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], 1e-3, 1e5, 0.3, 5.0, 1e6, 0.0, None, None),
        one_cell_snapshot([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], 1e-3, 1e5, 0.3, 5.0, 1e6, 15.0, None, None),
        degenerate_bbox_snapshot(),
        adversarial_cells_snapshot(),
    ];
    for snap in &snaps {
        for (field, method) in [
            (MapField::Cell(VolumeField::NH), MapMethod::Column),
            (MapField::Cell(VolumeField::T), MapMethod::Weighted),
            (MapField::Cell(VolumeField::T), MapMethod::Slice { thickness_kpc: 0.0 }),
            (MapField::Cell(VolumeField::T), MapMethod::Slice { thickness_kpc: f64::NAN }),
            (MapField::Cell(VolumeField::NH), MapMethod::MaxIp),
            (MapField::Cell(VolumeField::NH), MapMethod::MinIp),
            (MapField::VelSigmaLos, MapMethod::Weighted),
            (MapField::XraySoftSb, MapMethod::Column),
            (MapField::Cell(VolumeField::Ion(IonId::OVI)), MapMethod::Column),
        ] {
            let req = MapRequest {
                field,
                weight: MapWeight::Mass,
                method,
                camera: ProjectionCamera::from_basis([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], "xy"),
                half_extent_kpc: 50.0,
                box_rvir: None,
                depth_kpc: None,
                n_pix: 16,
                deposition: Deposition::Fast,
                model: IonizationModel::Cloudy17Fg11,
            };
            let map = render_field_map(snap, &req).expect("render_field_map should not error");
            assert!(map.min.is_finite() || map.cells_used == 0 || map.values.iter().all(|v| !v.is_finite()));
            // No +/-Inf values should leak into map.values (NaN is the documented empty-pixel sentinel)
            for &v in &map.values {
                assert!(!v.is_infinite(), "Inf leaked in map {} ({:?}): {v}", snap.meta.name, field);
            }
        }

        // Multi-messenger projections
        let pcfg = ProjectionConfig {
            maps: vec![
                ProjectionMapKind::XraySoftSb,
                ProjectionMapKind::ComptonY,
                ProjectionMapKind::FrbDm,
                ProjectionMapKind::FaradayRm,
                ProjectionMapKind::Ksz,
            ],
            size: 16,
            half_extent_kpc: 50.0,
            camera: ProjectionCamera::from_basis([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], "xy"),
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let proj = project_multi_messenger_maps(snap, &pcfg);
        for m in &proj.maps {
            for &v in &m.values {
                assert!(!v.is_infinite(), "Inf leaked in projection {} ({:?})", snap.meta.name, m.kind);
            }
        }
    }
}

#[test]
fn stress_volume_rendering_and_cell_fields() {
    let sub = f64::from_bits(1);
    let extremes = [0.0, -1.0, sub, 1e-3, 1e6, f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
    for &t in &extremes {
        for &z in &[0.0, -1.0, 1.0, f64::NAN, f64::INFINITY] {
            let lam = cooling_lambda_cgs(t, z);
            assert!(lam.is_finite() && lam > 0.0, "cooling_lambda_cgs({t}, {z}) = {lam}");
        }
    }

    let fields = [
        VolumeField::NH,
        VolumeField::T,
        VolumeField::Z,
        VolumeField::Vx,
        VolumeField::Pth,
        VolumeField::K,
        VolumeField::EM,
        VolumeField::Tcool,
        VolumeField::Mach,
        VolumeField::Bmag,
        VolumeField::PlasmaBeta,
        VolumeField::ComptonY,
        VolumeField::Ksz,
        VolumeField::H2,
        VolumeField::Sfr,
        VolumeField::Ion(IonId::OVI),
        VolumeField::SbLine(0),
        VolumeField::StarsGri,
    ];
    for &f in &fields {
        for &x in &[0.0, -10.0, sub, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let val = evaluate_cell_field(f, x, x, x, x, x, x, x);
            assert!(val.is_finite(), "evaluate_cell_field({f:?}, {x}) = {val}");
        }
    }

    let snaps = [
        empty_snapshot(),
        one_cell_snapshot([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], 1e-3, 1e5, 0.3, 5.0, 1e6, 0.0, None, None),
        degenerate_bbox_snapshot(),
        adversarial_cells_snapshot(),
    ];
    for snap in &snaps {
        if !snap.is_empty() {
            for &f in &fields {
                for cid in 0..snap.len() {
                    let v = evaluate_cell_linear_snapshot(f, snap, cid, 0.0);
                    assert!(v.is_finite(), "evaluate_cell_linear_snapshot({f:?}, {}, cid={cid}) = {v}", snap.meta.name);
                }
            }
        }
        let idx = SpatialIndex::build(snap);
        for &hw in &[50.0, 0.0, -10.0, f64::NAN] {
            for &res in &[8usize, 1, 0] {
                let req = VolumeRequest {
                    center_kpc: [0.0, 0.0, 0.0],
                    half_width_kpc: hw,
                    resolution: res,
                    field: VolumeField::NH,
                    redshift: Some(15.0),
                    model: IonizationModel::Cloudy17Fg11,
                };
                let cube = voxelize_cube(snap, &idx, &req);
                for &v in &cube.data {
                    assert!(!v.is_infinite(), "Inf in cube for {} hw={hw} res={res}", snap.meta.name);
                }
                let _u8 = cube.to_u8_quantized();
            }
        }
    }
}

#[test]
fn stress_absorbers_and_phase_space() {
    let cfg = SpiceConfig::default();
    assert!(spice_extract(&[], IonId::OVI, &cfg).is_empty());

    let bad_samples = vec![
        RayCellSample {
            s_kpc: 0.0,
            dl_kpc: 0.0,
            v_los_kms: f64::NAN,
            nh_cm3: -1.0,
            temp_k: 0.0,
            z_zsun: f64::NAN,
            cell_index: 0,
            ion_densities: [f64::NAN; 16],
        },
        RayCellSample {
            s_kpc: 1.0,
            dl_kpc: 1.0,
            v_los_kms: f64::INFINITY,
            nh_cm3: f64::INFINITY,
            temp_k: f64::NEG_INFINITY,
            z_zsun: -1.0,
            cell_index: 1,
            ion_densities: [1e-5; 16],
        },
    ];
    let abs = spice_extract(&bad_samples, IonId::OVI, &cfg);
    for a in &abs {
        assert!(a.log_n.is_finite());
        assert!(a.v_los_kms.is_finite());
        assert!(a.sigma_v_kms.is_finite());
        assert!(a.log_t.is_finite());
        assert!(a.log_nh.is_finite());
        assert!(a.log_z.is_finite());
    }

    // Phase space
    for &x in &[0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let _z = RheeZone::classify(x, x);
        let v = nfw_escape_velocity_kms(x, x, x, x);
        assert!(v.is_finite() && v >= 0.0, "nfw_escape_velocity_kms({x}) = {v}");
        let curve = build_nfw_caustic_curve(x, x, x, x, 0);
        for pt in &curve {
            assert!(pt.v_esc_kms.is_finite(), "caustic v_esc non-finite for x={x}");
            assert!(pt.v_esc_over_sigma.is_finite(), "caustic v_esc/sigma non-finite for x={x}");
            assert!(pt.r_kpc.is_finite(), "caustic r_kpc non-finite for x={x}");
        }
    }
}

#[test]
fn stress_mhd_topology() {
    let snaps = [
        empty_snapshot(),
        one_cell_snapshot([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], 1e-3, 1e5, 0.3, 5.0, 1e6, 0.0, Some([1.0, 0.0, 0.0]), Some(1e-3)),
        degenerate_bbox_snapshot(),
        adversarial_cells_snapshot(),
    ];
    for snap in &snaps {
        let cube = deposit_mhd_grid(snap, 8, Some(50.0));
        assert!(cube.bx_ug.iter().all(|v| v.is_finite()), "bx non-finite in {}", snap.meta.name);
        assert!(cube.by_ug.iter().all(|v| v.is_finite()), "by non-finite in {}", snap.meta.name);
        assert!(cube.bz_ug.iter().all(|v| v.is_finite()), "bz non-finite in {}", snap.meta.name);
        assert!(cube.nh_cm3.iter().all(|v| v.is_finite()), "nh non-finite in {}", snap.meta.name);
        assert!(cube.temp_k.iter().all(|v| v.is_finite()), "temp non-finite in {}", snap.meta.name);

        let turb = compute_mhd_turbulence(&cube);
        assert!(turb.solenoidal_fraction.is_finite(), "turb solenoidal non-finite in {}", snap.meta.name);
        assert!(turb.compressive_fraction.is_finite(), "turb compressive non-finite in {}", snap.meta.name);

        let req = MhdAnalysisRequest {
            grid_n: 8,
            lic_size: 16,
            lic_kernel_len: 8,
            num_streamlines: 4,
            half_extent_kpc: Some(50.0),
            ..MhdAnalysisRequest::default()
        };
        let res = analyze_mhd_topology(snap, &req);
        assert!(res.lic.size >= 16);
        assert!(res.turbulence.solenoidal_fraction.is_finite());
        assert!(res.rm_synthesis.phi_rad_m2.iter().all(|v| v.is_finite()));
    }

    // RM synthesis with empty channels
    let rm_res = run_rm_synthesis(&[], RmRadioBand::VlaLs, Some(0.0), Some(0), 0.5, 0.5, 0.0, 0.0, 0.0);
    assert!(rm_res.phi_rad_m2.iter().all(|v| v.is_finite()));
}

#[test]
fn stress_voronoi_render_extremes() {
    use cgs_core::voronoi_render::{
        render_voronoi_frame, LocalVoronoiIndex, VoronoiCamera, VoronoiField,
    };

    let snaps = [
        empty_snapshot(),
        one_cell_snapshot([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], 1e-3, 1e5, 0.3, 5.0, 1e6, 0.0, None, None),
        degenerate_bbox_snapshot(),
        adversarial_cells_snapshot(),
    ];
    for snap in &snaps {
        let index = LocalVoronoiIndex::build(snap, [0.0, 0.0, 0.0], Some(50.0));
        for cam in [
            VoronoiCamera {
                eye_kpc: [0.0, 0.0, 100.0],
                target_kpc: [0.0, 0.0, 0.0],
                up: [0.0, 1.0, 0.0],
                fov_deg: 45.0,
                ortho: false,
                ortho_half_height_kpc: 50.0,
                width: 16,
                height: 16,
                depth_start_frac: 0.0,
                depth_end_frac: 1.0,
                field: VoronoiField::ColumnDensityNh,
            },
            // Degenerate camera: eye == target, fov = 0, up = [0,0,0], ortho_half_height = 0
            VoronoiCamera {
                eye_kpc: [0.0, 0.0, 0.0],
                target_kpc: [0.0, 0.0, 0.0],
                up: [0.0, 0.0, 0.0],
                fov_deg: 0.0,
                ortho: true,
                ortho_half_height_kpc: 0.0,
                width: 8,
                height: 8,
                depth_start_frac: 0.5,
                depth_end_frac: 0.5,
                field: VoronoiField::MassWeightedTemp,
            },
        ] {
            if let Some(frame) = render_voronoi_frame(&index, snap, &cam, 1, None, 0) {
                for &v in &frame.values {
                    assert!(!v.is_infinite(), "Inf in voronoi frame for {}", snap.meta.name);
                }
            }
        }
    }
}

#[test]
fn stress_voigt_fit_and_aod_extremes() {
    use cgs_core::voigt_fit::{
        compute_aod_profile, evaluate_voigt_transition_flux, fit_voigt_lm,
        normalize_continuum_nodes, AodRequest, AodTransitionInput, ContinuumNode,
        TransitionSpectrumInput, VoigtComponentGuess, VoigtLmRequest,
    };

    // evaluate_voigt_transition_flux with degenerate params
    let flux = evaluate_voigt_transition_flux(
        1215.67,
        0.4164,
        6.265e8,
        &[-100.0, 0.0, 100.0, f64::NAN],
        &[(f64::NAN, 0.0, f64::INFINITY)],
        Some(0.0),
    );
    assert!(flux.iter().all(|v| v.is_finite()), "voigt transition flux non-finite: {flux:?}");

    // normalize_continuum_nodes with empty/1-point/NaN
    let c0 = normalize_continuum_nodes(&[], &[], &[], &[]);
    assert!(c0.continuum.is_empty());
    let c1 = normalize_continuum_nodes(
        &[0.0],
        &[1.0],
        &[0.1],
        &[ContinuumNode { x: 0.0, y: 0.0 }],
    );
    assert!(c1.flux_norm.iter().all(|v| v.is_finite()));
    let c2 = normalize_continuum_nodes(
        &[0.0, 1.0],
        &[f64::NAN, 1.0],
        &[0.1, 0.1],
        &[ContinuumNode { x: 0.0, y: f64::NAN }],
    );
    assert!(c2.continuum.iter().all(|v| v.is_finite()));

    // fit_voigt_lm with empty/1-pixel/all-NaN transitions (must return Err or finite Ok, never panic)
    for req in [
        VoigtLmRequest {
            transitions: vec![],
            resolving_power: None,
            lsf: None,
            redshift: None,
            initial_components: vec![],
            max_iterations: Some(5),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: None,
        },
        VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI 1032".to_string()),
                label: None,
                lambda_rest_a: Some(1031.9261),
                f_osc: Some(0.1325),
                gamma_s: Some(4.17e8),
                vel_kms: vec![-10.0, 0.0, 10.0],
                flux: vec![f64::NAN, 0.0, f64::INFINITY],
                flux_err: vec![0.0, -1.0, f64::NAN],
                resolving_power: Some(f64::NAN),
                lsf: None,
                redshift: Some(15.0),
            }],
            resolving_power: Some(20000.0),
            lsf: None,
            redshift: Some(15.0),
            initial_components: vec![VoigtComponentGuess {
                log10_n_cm2: 14.0,
                b_kms: 0.0,
                v_center_kms: 0.0,
                fix_log_n: false,
                fix_b: false,
                fix_v: false,
                fixed: false,
                tie_v_to: None,
                tie_b_to: None,
            }],
            max_iterations: Some(5),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: None,
        },
    ] {
        if let Ok(res) = fit_voigt_lm(&req) {
            assert!(res.chi2_red.is_finite());
            for c in &res.components {
                assert!(c.log10_n_cm2.is_finite() && c.b_kms.is_finite() && c.v_center_kms.is_finite());
            }
        }
    }

    // AOD profile with zero/negative/NaN flux
    let aod_req = AodRequest {
        strong: AodTransitionInput {
            line_id: Some("OVI 1032".to_string()),
            label: Some("O VI 1032".to_string()),
            lambda_rest_a: Some(1031.9261),
            f_osc: Some(0.1325),
            vel_kms: vec![-20.0, 0.0, 20.0],
            flux: vec![0.0, -0.5, f64::NAN],
            flux_err: vec![0.0, 0.1, f64::NAN],
        },
        weak: None,
        v_min_kms: None,
        v_max_kms: None,
    };
    if let Ok(aod) = compute_aod_profile(&aod_req) {
        assert!(aod.strong.n_a_total.is_finite());
        assert!(aod.strong.tau_a.iter().all(|v| v.is_finite()));
    }
}

#[test]
fn stress_toolkit_analytical_previews() {
    use cgs_core::camb_class_toolkit::{run_camb_class_toolkit, CambClassRequest};
    use cgs_core::cloudy_toolkit::{run_cloudy_toolkit, CloudyToolkitRequest};
    use cgs_core::colossus_toolkit::{run_colossus_toolkit, ColossusToolkitRequest};
    use cgs_core::lenstronomy_toolkit::{run_lenstronomy_toolkit, LenstronomyToolkitRequest};
    use cgs_core::prospector_toolkit::{run_prospector_studio, ProspectorRunRequest};
    use cgs_core::pyneb_toolkit::{run_pyneb_toolkit, PynebToolkitRequest};
    use cgs_core::radex_toolkit::{run_radex_studio, RadexRunRequest};
    use cgs_core::xspec_toolkit::{run_xspec_toolkit, XspecToolkitRequest};

    // 1. Cloudy toolkit at z=0, z=15, and adversarial NaN/Inf
    for z in [0.0, 15.0, -1.0, f64::NAN, f64::INFINITY] {
        let res = run_cloudy_toolkit(&CloudyToolkitRequest {
            redshift: z,
            log_nh: if z.is_nan() { f64::NAN } else { -3.0 },
            log_z_sun: if z.is_infinite() { f64::NEG_INFINITY } else { -0.5 },
            log_t_eval: 5.0,
            ..Default::default()
        });
        assert!(res.t_cool_myr.is_finite(), "cloudy t_cool non-finite at z={z}");
        assert!(res.cooling_curve.iter().all(|p| p.lambda_cool.is_finite() && p.lambda_net.is_finite()));
    }

    // 2. CAMB/CLASS toolkit at z=0, z=15, and NaN
    for z in [0.0, 15.0, f64::NAN] {
        let req = CambClassRequest {
            redshift_pk: z,
            ..Default::default()
        };
        if let Ok(res) = run_camb_class_toolkit(&req) {
            assert!(res.derived.sigma_8_z.is_finite(), "camb sigma_8_z non-finite at z={z}");
            assert!(res.derived.h_z_kms_mpc.is_finite(), "camb h_z non-finite at z={z}");
        }
    }

    // 3. Colossus toolkit at z=0, z=15, and NaN
    for z in [0.0, 15.0, f64::NAN] {
        let req = ColossusToolkitRequest {
            redshift: z,
            ..Default::default()
        };
        if let Ok(res) = run_colossus_toolkit(&req) {
            assert!(res.omega_m.is_finite(), "colossus omega_m non-finite at z={z}");
        }
    }

    // 4. Lenstronomy toolkit at z=0, z=15, and NaN
    for (zl, zs) in [(0.0, 0.0), (0.5, 15.0), (15.0, 0.5), (f64::NAN, f64::INFINITY)] {
        let req = LenstronomyToolkitRequest {
            z_lens: zl,
            z_source: zs,
            ..Default::default()
        };
        if let Ok(res) = run_lenstronomy_toolkit(&req) {
            assert!(res.summary.total_magnification.is_finite());
        }
    }

    // 5. Prospector toolkit at z=0, z=15, and NaN
    for z in [0.0, 15.0, f64::NAN] {
        let req = ProspectorRunRequest {
            redshift: z,
            ..Default::default()
        };
        let res = run_prospector_studio(&req);
        assert!(res.derived.log_mass_msun.is_finite(), "prospector log_mass_msun non-finite at z={z}");
    }

    // 6. XSPEC toolkit at z=0, z=15, and NaN
    for z in [0.0, 15.0, f64::NAN] {
        let mut req = XspecToolkitRequest::default();
        if let Some(p) = req.params.as_mut() {
            p.apec_kt_kev = if z.is_nan() { f64::NAN } else { 2.0 };
        }
        if let Ok(res) = run_xspec_toolkit(&req) {
            assert!(res.fit_stats.chi2_reduced.is_finite(), "xspec chi2_reduced non-finite at z={z}");
        }
    }

    // 7. PyNeb toolkit with extreme line ratios
    for r in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        let req = PynebToolkitRequest {
            ratio_o3_4363_5007: r,
            ..Default::default()
        };
        let res = run_pyneb_toolkit(&req);
        assert!(res.te_primary_k.is_finite(), "pyneb te_primary_k non-finite for r={r}");
        assert!(res.ne_primary_cm3.is_finite(), "pyneb ne_primary_cm3 non-finite for r={r}");
    }

    // 8. RADEX toolkit with extreme Tkin, nH2
    for (tk, nh2) in [(0.0, 0.0), (-50.0, -1.0), (f64::NAN, f64::INFINITY)] {
        let req = RadexRunRequest {
            t_kin_k: tk,
            log_n_h2: nh2,
            ..Default::default()
        };
        let res = run_radex_studio(&req);
        assert!(res.summary.total_cooling_erg_s_mol.is_finite(), "radex cooling non-finite for ({tk},{nh2})");
    }
}
