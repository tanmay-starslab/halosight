//! Wave 169B core astrophysics numerical & physical conservation invariants.
//!
//! Verifies:
//! 1. CLOUDY / Ionization Fraction LUT interpolation (`ionization.rs`):
//!    - `f_ion(n_H, T, Z, z) in [0, 1]` across all 16 ions and both embedded models
//!    - Zero NaN/Inf on extreme, out-of-bounds, subnormal, and non-finite inputs
//!    - Smooth clamping at table boundaries without wrap-around or index panics
//!    - Exact parity across 4D LUT, `FixedRedshiftCloudyLut`, and `ExternalCloudyGridTable`
//! 2. 2D Projection / Column-Density & Mass Conservation (`maps.rs`, `projections.rs`, `sph_deposit.rs`):
//!    - 3D/2D SPH kernel normalization & NaN/sign safety
//!    - Total projected column / mass integral matches 3D cell sum (`Exact` & `Fast`)
//!    - Strict non-negativity of density / column / Compton-y / DM maps
//!    - 90-degree cyclic axis permutation (`x <-> y <-> z`) and in-plane rotation invariance
//! 3. Cosmology / Virial / Halo Scaling (`cosmology.rs`):
//!    - Strict monotonicity of `d_L(z)`, `D_C(z)`, `t_lb(z)`, `H(z)`, `rho_crit(z)` on `z in [0, 20]`
//!    - Exact Etherington distance-duality `D_A(z) = d_L(z) / (1 + z)^2`
//!    - Virial scaling (`R_200c`, `T_200c`, Bryan & Norman `Delta_vir`)
//!    - Safe handling of `z = 0`, extreme `z` up to `f64::MAX`, non-finite inputs, and degenerate cosmologies

use cgs_core::cosmology::{
    FlatLcdmCosmology, G_KPC_KMS2_MSUN, virial_temperature_from_v_kms,
};
use cgs_core::ionization::{
    ALL_IONS, ElementMassFractions, ExternalCloudyGridTable, FixedRedshiftCloudyLut, IonId,
    IonizationModel, NH_MAX, NH_MIN, REDSHIFT_GRID, T_MAX, T_MIN, Z_MAX, Z_MIN,
    all_16_ion_densities_with_elements, all_16_ion_densities_with_model, ion_fraction_cloudy,
    ion_fraction_cloudy_with_model, ion_number_density_with_model, log10_ion_fraction,
    log10_ion_fraction_with_model, tracked_abundance_scale,
};
use cgs_core::maps::{MapField, MapMethod, MapRequest, MapWeight, render_field_map};
use cgs_core::projections::{
    ProjectionCamera, ProjectionConfig, ProjectionMapKind, project_multi_messenger_maps_with,
};
use cgs_core::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};
use cgs_core::sph_deposit::{
    Deposition, SphKernel, kernel_3d, projected_cubic_spline_weight, projected_kernel,
};
use cgs_core::volume::VolumeField;

const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
const KPC2_TO_CM2: f64 = KPC_TO_CM * KPC_TO_CM;
const MSUN_G: f64 = 1.988_409_870_698_051e33;
const PROTON_MASS_G: f64 = 1.672_621_923_69e-24;
const X_H: f64 = 0.76;

fn assert_rel_close(label: &str, got: f64, expected: f64, rel_tol: f64) {
    assert!(
        got.is_finite() && expected.is_finite(),
        "{label}: non-finite value (got={got}, expected={expected})"
    );
    let denom = expected.abs().max(1.0e-30);
    let rel = (got - expected).abs() / denom;
    assert!(
        rel <= rel_tol,
        "{label}: got={got:.12e}, expected={expected:.12e}, rel={rel:.3e} > tol={rel_tol:.1e}"
    );
}

// ============================================================================
// 1. CLOUDY / IONIZATION FRACTION LUT INVARIANTS
// ============================================================================

#[test]
fn ionization_lut_bounds_and_extreme_inputs_all_ions_and_models() {
    let models = [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20];
    let nh_grid = [
        1.0e-10, 1.0e-8, 1.0e-6, 1.0e-4, 1.0e-2, 1.0, 1.0e2, 1.0e4, 1.0e6,
    ];
    let temp_grid = [
        1.0e1, 1.0e2, 1.0e3, 1.0e4, 5.0e4, 3.0e5, 1.0e6, 1.0e7, 1.0e9, 1.0e10,
    ];
    let z_met_grid = [0.0, 1.0e-4, 0.01, 0.3, 1.0, 3.0, 10.0];
    let redshift_grid = [0.0, 0.25, 1.0, 2.5, 5.0, 10.0, 20.0];

    for &model in &models {
        for &z in &redshift_grid {
            let fixed_lut = FixedRedshiftCloudyLut::new(z, model, &ALL_IONS);
            for &nh in &nh_grid {
                for &temp in &temp_grid {
                    for &z_met in &z_met_grid {
                        let dens_4d = all_16_ion_densities_with_model(nh, temp, z_met, z, model);
                        let dens_3d = fixed_lut.all_16_ion_densities(nh, temp, z_met);

                        for (idx, &ion) in ALL_IONS.iter().enumerate() {
                            let f = ion_fraction_cloudy_with_model(ion, nh, temp, z_met, z, model);
                            assert!(
                                f.is_finite() && (0.0..=1.0).contains(&f),
                                "{model:?} {ion:?} out of [0,1]: f={f} at (nH={nh:.1e}, T={temp:.1e}, Z={z_met}, z={z})"
                            );

                            let n_ion =
                                ion_number_density_with_model(ion, nh, temp, z_met, z, model);
                            assert!(
                                n_ion.is_finite() && n_ion >= 0.0,
                                "{model:?} {ion:?} invalid density {n_ion} at (nH={nh:.1e}, T={temp:.1e}, Z={z_met}, z={z})"
                            );
                            assert!(
                                dens_4d[idx].is_finite() && dens_4d[idx] >= 0.0,
                                "{model:?} {ion:?} invalid batch4d density {}",
                                dens_4d[idx]
                            );
                            assert!(
                                dens_3d[idx].is_finite() && dens_3d[idx] >= 0.0,
                                "{model:?} {ion:?} invalid fixed3d density {}",
                                dens_3d[idx]
                            );

                            // 4D LUT and pre-sliced 3D FixedRedshiftCloudyLut must agree to ~1e-12.
                            if n_ion > 1.0e-30 {
                                assert_rel_close(
                                    &format!("{model:?} {ion:?} 4D vs 3D"),
                                    dens_3d[idx],
                                    dens_4d[idx],
                                    1.0e-11,
                                );
                            }
                            if z_met == 0.0 && ion.spec().scales_with_z {
                                assert_eq!(
                                    n_ion, 0.0,
                                    "metal ion {ion:?} must have zero density at Z=0"
                                );
                            }
                        }
                    }
                }
            }
        }

        // Physical ionization-state sanity checks at CGM conditions (n_H = 1e-4 cm^-3, Z = 0.3 Zsun, z = 0).
        let f_hi_cold = ion_fraction_cloudy_with_model(IonId::HI, 1.0, 1.0e3, 1.0, 0.0, model);
        let f_hi_hot = ion_fraction_cloudy_with_model(IonId::HI, 1.0e-4, 1.0e7, 1.0, 0.0, model);
        assert!(
            f_hi_cold > 0.5 && f_hi_hot < 1.0e-6,
            "{model:?} H I should be mostly neutral in cold dense gas ({f_hi_cold}) and ionized at 1e7 K ({f_hi_hot})"
        );
        let f_ovi_peak =
            ion_fraction_cloudy_with_model(IonId::OVI, 1.0e-4, 3.0e5, 0.3, 0.0, model);
        let f_ovi_cold =
            ion_fraction_cloudy_with_model(IonId::OVI, 1.0e-4, 1.0e3, 0.3, 0.0, model);
        assert!(
            f_ovi_peak > 0.05 && f_ovi_peak > f_ovi_cold * 100.0,
            "{model:?} O VI should peak near 3e5 K ({f_ovi_peak}) vs 1e3 K ({f_ovi_cold})"
        );
    }
}

#[test]
fn ionization_lut_smooth_boundary_clamping_and_external_table_parity() {
    for &model in &[IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
        let ext = ExternalCloudyGridTable::from_embedded_fallback(model);
        let nh_min = 10.0_f64.powf(NH_MIN);
        let nh_max = 10.0_f64.powf(NH_MAX);
        let z_min = 10.0_f64.powf(Z_MIN);
        let z_max = 10.0_f64.powf(Z_MAX);
        let t_min = 10.0_f64.powf(T_MIN);
        let t_max = 10.0_f64.powf(T_MAX);
        let red_min = REDSHIFT_GRID[0];
        let red_max = *REDSHIFT_GRID.last().unwrap();

        for &ion in &ALL_IONS {
            // Below-min and above-max clamping on every axis must equal the exact boundary
            // value (no index panic, no wrap-around).
            let at_nh_lo = ion_fraction_cloudy_with_model(ion, nh_min, 1.0e5, 1.0, 0.5, model);
            let below_nh =
                ion_fraction_cloudy_with_model(ion, nh_min * 1.0e-4, 1.0e5, 1.0, 0.5, model);
            assert_eq!(below_nh, at_nh_lo, "{model:?} {ion:?} nH lower clamp");

            let at_nh_hi = ion_fraction_cloudy_with_model(ion, nh_max, 1.0e5, 1.0, 0.5, model);
            let above_nh =
                ion_fraction_cloudy_with_model(ion, nh_max * 1.0e4, 1.0e5, 1.0, 0.5, model);
            assert_eq!(above_nh, at_nh_hi, "{model:?} {ion:?} nH upper clamp");

            let at_t_lo = ion_fraction_cloudy_with_model(ion, 1.0e-3, t_min, 1.0, 0.5, model);
            let below_t =
                ion_fraction_cloudy_with_model(ion, 1.0e-3, t_min * 1.0e-2, 1.0, 0.5, model);
            assert_eq!(below_t, at_t_lo, "{model:?} {ion:?} T lower clamp");

            let at_t_hi = ion_fraction_cloudy_with_model(ion, 1.0e-3, t_max, 1.0, 0.5, model);
            let above_t =
                ion_fraction_cloudy_with_model(ion, 1.0e-3, t_max * 1.0e2, 1.0, 0.5, model);
            assert_eq!(above_t, at_t_hi, "{model:?} {ion:?} T upper clamp");

            let at_z_lo = ion_fraction_cloudy_with_model(ion, 1.0e-3, 1.0e5, z_min, 0.5, model);
            let below_z =
                ion_fraction_cloudy_with_model(ion, 1.0e-3, 1.0e5, z_min * 1.0e-3, 0.5, model);
            assert_eq!(below_z, at_z_lo, "{model:?} {ion:?} Z lower clamp");

            let at_z_hi = ion_fraction_cloudy_with_model(ion, 1.0e-3, 1.0e5, z_max, 0.5, model);
            let above_z =
                ion_fraction_cloudy_with_model(ion, 1.0e-3, 1.0e5, z_max * 100.0, 0.5, model);
            assert_eq!(above_z, at_z_hi, "{model:?} {ion:?} Z upper clamp");

            let at_red_lo =
                ion_fraction_cloudy_with_model(ion, 1.0e-3, 1.0e5, 1.0, red_min, model);
            let below_red =
                ion_fraction_cloudy_with_model(ion, 1.0e-3, 1.0e5, 1.0, -5.0, model);
            assert_eq!(below_red, at_red_lo, "{model:?} {ion:?} redshift lower clamp");

            let at_red_hi =
                ion_fraction_cloudy_with_model(ion, 1.0e-3, 1.0e5, 1.0, red_max, model);
            let above_red =
                ion_fraction_cloudy_with_model(ion, 1.0e-3, 1.0e5, 1.0, 20.0, model);
            assert_eq!(above_red, at_red_hi, "{model:?} {ion:?} redshift upper clamp");

            // ExternalCloudyGridTable parity against embedded LUT across interior + boundary points.
            for &(nh, t, z_met, red) in &[
                (1.0e-4, 3.0e5, 0.3, 0.0),
                (1.0e-2, 2.0e4, 1.0, 1.25),
                (1.0e-10, 1.0e1, 0.0, 20.0),
                (1.0e6, 1.0e10, 10.0, 0.0),
            ] {
                let f_emb = ion_fraction_cloudy_with_model(ion, nh, t, z_met, red, model);
                let f_ext = ext.eval_fraction(ion, nh, t, z_met, red);
                assert!(f_ext.is_finite() && (0.0..=1.0).contains(&f_ext));
                if f_emb > 1.0e-10 || f_ext > 1.0e-10 {
                    assert_rel_close(
                        &format!("{model:?} {ion:?} ext vs emb"),
                        f_ext,
                        f_emb,
                        1.0e-10,
                    );
                }
            }
        }
    }
}

#[test]
fn ionization_lut_nonfinite_and_subnormal_metallicity_guards() {
    let bad_vals = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        0.0,
        -1.0,
        -1.0e10,
    ];
    for &bad in &bad_vals {
        for &ion in &[IonId::HI, IonId::CIV, IonId::OVI, IonId::OVIII] {
            let f1 = ion_fraction_cloudy(ion, bad, 1.0e5, 1.0, 0.0);
            let f2 = ion_fraction_cloudy(ion, 1.0e-3, bad, 1.0, 0.0);
            let f3 = ion_fraction_cloudy(ion, 1.0e-3, 1.0e5, bad, 0.0);
            let f4 = ion_fraction_cloudy(ion, 1.0e-3, 1.0e5, 1.0, bad);
            for f in [f1, f2, f3, f4] {
                assert!(f.is_finite() && (0.0..=1.0).contains(&f));
            }
            assert_eq!(f1, 0.0, "non-positive/non-finite nH must yield 0.0");
            assert_eq!(f2, 0.0, "non-positive/non-finite T must yield 0.0");

            let lf = log10_ion_fraction(ion, bad, 0.0, 5.0, 0.0);
            assert!(!lf.is_nan() && lf <= 0.0);
            let lf2 = log10_ion_fraction_with_model(
                ion,
                -3.0,
                0.0,
                5.0,
                bad,
                IonizationModel::Cloudy23Fg20,
            );
            assert!(!lf2.is_nan() && lf2 <= 0.0);
        }
    }

    // Subnormal metallicity with tracked element abundances must never produce NaN/Inf.
    let el = ElementMassFractions {
        o: 5.0e-3,
        c: 2.0e-3,
        ..ElementMassFractions::default()
    };
    for &z_sub in &[0.0, 1.0e-320, f64::MIN_POSITIVE, f64::NAN, f64::INFINITY] {
        let dens = all_16_ion_densities_with_elements(
            1.0e-4,
            3.0e5,
            z_sub,
            0.0,
            IonizationModel::Cloudy17Fg11,
            0.76,
            Some(el),
        );
        for (idx, &d) in dens.iter().enumerate() {
            assert!(
                d.is_finite() && d >= 0.0,
                "tracked element density for ion {idx} at Z={z_sub:e} was invalid: {d}"
            );
        }
        let scale = tracked_abundance_scale(IonId::OVI, z_sub, 0.76, el);
        assert!(
            scale.is_finite() && scale > 0.0,
            "tracked_abundance_scale at Z={z_sub:e} was invalid: {scale}"
        );
    }
}

// ============================================================================
// 2. 2D PROJECTION / COLUMN-DENSITY & MASS CONSERVATION INVARIANTS
// ============================================================================

#[test]
fn sph_deposit_kernel_normalization_and_nan_safety() {
    let n_steps = 4096usize;
    let dq = 1.0 / (n_steps as f64);

    for kernel in [SphKernel::CubicSpline, SphKernel::WendlandC2] {
        // 3D normalization: int_0^1 4*pi*q^2 W(q) dq == 1
        let mut int_3d = 0.0;
        // 2D projected normalization: int_0^1 2*pi*r Sigma(r) dr == 1
        let mut int_2d = 0.0;
        let mut prev_proj = f64::INFINITY;
        for i in 0..n_steps {
            let q = (i as f64 + 0.5) * dq;
            let w3 = kernel_3d(kernel, q);
            let s2 = projected_kernel(kernel, q);
            assert!(w3.is_finite() && w3 >= 0.0);
            assert!(s2.is_finite() && s2 >= 0.0);
            assert!(
                s2 <= prev_proj + 1.0e-12,
                "{kernel:?} projected_kernel must be monotonically non-increasing"
            );
            prev_proj = s2;
            int_3d += 4.0 * std::f64::consts::PI * q * q * w3 * dq;
            int_2d += 2.0 * std::f64::consts::PI * q * s2 * dq;
        }
        assert_rel_close(&format!("{kernel:?} 3D norm"), int_3d, 1.0, 1.0e-6);
        assert_rel_close(&format!("{kernel:?} 2D projected norm"), int_2d, 1.0, 1.0e-5);

        // NaN, Inf, and out-of-support inputs must return 0.0 without NaN.
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1.0, 2.5, -1.5] {
            assert_eq!(
                projected_kernel(kernel, bad),
                0.0,
                "{kernel:?} projected_kernel({bad}) must be 0.0"
            );
        }
        assert_eq!(kernel_3d(kernel, f64::NAN), 0.0);
        assert_eq!(kernel_3d(kernel, -0.5), 0.0);
        assert_eq!(kernel_3d(kernel, 1.0), 0.0);
    }

    // projected_cubic_spline_weight symmetry, bounds, and NaN/negative out-of-support safety.
    assert_eq!(projected_cubic_spline_weight(0.0), 1.0);
    assert_eq!(projected_cubic_spline_weight(f64::NAN), 0.0);
    assert_eq!(projected_cubic_spline_weight(f64::INFINITY), 0.0);
    assert_eq!(projected_cubic_spline_weight(-2.0), 0.0);
    assert_eq!(projected_cubic_spline_weight(1.0), 0.0);
    assert_rel_close(
        "projected_cubic_spline_weight symmetry",
        projected_cubic_spline_weight(-0.37),
        projected_cubic_spline_weight(0.37),
        1.0e-15,
    );
}

fn build_conservation_test_snapshot() -> GasSnapshot {
    // 9 asymmetric 3D gas cells well inside [-40, +40] kpc (box half-extent = 100 kpc),
    // spanning cool/warm/hot CGM phases so H I, O VI, n_H, Compton-y, and DM are all active.
    let coords: &[[f32; 3]] = &[
        [-22.0, -14.0, 8.0],
        [-11.0, 17.5, -19.0],
        [-4.5, -6.0, 24.0],
        [3.0, 9.0, -5.0],
        [15.0, -18.0, 12.0],
        [26.0, 6.5, -14.0],
        [-18.0, 21.0, 16.0],
        [8.5, 23.0, -21.0],
        [0.0, -25.0, -8.0],
    ];
    let n = coords.len();
    let nh: Vec<f32> = vec![
        1.2e-3, 3.5e-4, 8.0e-4, 2.0e-3, 5.0e-4, 1.5e-3, 6.0e-4, 4.0e-4, 9.0e-4,
    ];
    let temp: Vec<f32> = vec![
        2.5e5, 3.2e5, 1.5e4, 4.0e5, 1.8e6, 2.8e5, 6.0e5, 3.0e5, 2.0e4,
    ];
    let met: Vec<f32> = vec![0.4, 0.3, 0.8, 0.5, 0.25, 0.6, 0.35, 0.45, 0.7];
    let mass: Vec<f32> = vec![
        1.5e6, 2.2e6, 1.0e6, 3.0e6, 4.0e6, 1.8e6, 2.5e6, 2.8e6, 1.2e6,
    ];
    let hsml: Vec<f32> = vec![6.0, 7.5, 5.0, 8.0, 9.0, 6.5, 7.0, 8.5, 5.5];

    GasSnapshot {
        meta: SnapshotMeta {
            name: "w169b-conservation-test".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift: 0.0,
            box_size_kpc: 200.0,
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 100.0,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
            cosmology: None,
            vsys_kms: Some([0.0, 0.0, 0.0]),
            file_to_local_basis: None,
            sanitized_counts: Default::default(),
            gas_kernel: None,
            sf_gas: None,
        },
        x_kpc: coords.iter().map(|c| c[0]).collect(),
        y_kpc: coords.iter().map(|c| c[1]).collect(),
        z_kpc: coords.iter().map(|c| c[2]).collect(),
        vx_kms: vec![0.0; n],
        vy_kms: vec![0.0; n],
        vz_kms: vec![0.0; n],
        nh_cm3: nh,
        temp_k: temp,
        metallicity_zsun: met,
        mass_msun: mass,
        hsml_kpc: hsml,
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        x_hi: Vec::new(),
        element_abundances: None,
        stars: None,
        black_holes: None,
    }
}

fn permute_snapshot_xyz_to_yzx(snap: &GasSnapshot) -> GasSnapshot {
    // Cyclic 90-degree axis permutation: (x', y', z') = (y, z, x), det = +1.
    let mut p = snap.clone();
    p.x_kpc = snap.y_kpc.clone();
    p.y_kpc = snap.z_kpc.clone();
    p.z_kpc = snap.x_kpc.clone();
    p.vx_kms = snap.vy_kms.clone();
    p.vy_kms = snap.vz_kms.clone();
    p.vz_kms = snap.vx_kms.clone();
    p
}

#[test]
fn projection_2d_column_and_mass_conservation_exact_and_fast() {
    let snap = build_conservation_test_snapshot();
    let half_extent_kpc = 100.0;
    let n_pix = 64usize;
    let camera = ProjectionCamera::from_basis(
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        "xy",
    );

    // Exact 3D totals directly from snapshot cells:
    // total_H_atoms = sum_i n_H,i * V_i [cm^3]
    // total_OVI_ions = sum_i n_OVI,i * V_i [cm^3]
    let mut total_h_3d = 0.0_f64;
    let mut total_ovi_3d = 0.0_f64;
    let mut total_hi_3d = 0.0_f64;
    for i in 0..snap.len() {
        let nh = snap.nh_cm3[i] as f64;
        let t = snap.temp_k[i] as f64;
        let z_met = snap.metallicity_zsun[i] as f64;
        let h_atoms = (snap.mass_msun[i] as f64) * MSUN_G * X_H / PROTON_MASS_G;
        let vol_cm3 = h_atoms / nh;
        total_h_3d += h_atoms;
        total_ovi_3d += ion_number_density_with_model(
            IonId::OVI,
            nh,
            t,
            z_met,
            0.0,
            IonizationModel::Cloudy17Fg11,
        ) * vol_cm3;
        total_hi_3d += ion_number_density_with_model(
            IonId::HI,
            nh,
            t,
            z_met,
            0.0,
            IonizationModel::Cloudy17Fg11,
        ) * vol_cm3;
    }
    assert!(total_h_3d > 0.0 && total_ovi_3d > 0.0 && total_hi_3d > 0.0);

    // 1. maps::render_field_map conservation across Fast, Exact(CubicSpline), Exact(WendlandC2).
    for (dep, tol) in [
        (Deposition::Exact(SphKernel::CubicSpline), 1.0e-5),
        (Deposition::Exact(SphKernel::WendlandC2), 1.0e-5),
        (Deposition::Fast, 1.0e-5),
    ] {
        for (field, expected_3d, label) in [
            (MapField::Cell(VolumeField::NH), total_h_3d, "N_H"),
            (
                MapField::Cell(VolumeField::Ion(IonId::OVI)),
                total_ovi_3d,
                "N_OVI",
            ),
            (
                MapField::Cell(VolumeField::Ion(IonId::HI)),
                total_hi_3d,
                "N_HI",
            ),
        ] {
            let map = render_field_map(
                &snap,
                &MapRequest {
                    field,
                    weight: MapWeight::None,
                    method: MapMethod::Column,
                    camera,
                    half_extent_kpc,
                    box_rvir: None,
                    depth_kpc: None,
                    n_pix,
                    deposition: dep,
                    model: IonizationModel::Cloudy17Fg11,
                },
            )
            .expect("render_field_map must succeed");

            let pix_area_cm2 = map.pixel_scale_kpc * map.pixel_scale_kpc * KPC2_TO_CM2;
            let mut integral_2d = 0.0_f64;
            let mut active_pixels = 0usize;
            for &v in &map.values {
                if v.is_finite() {
                    let lin = 10.0_f64.powf(v as f64);
                    assert!(lin >= 0.0 && lin.is_finite(), "negative/non-finite pixel");
                    integral_2d += lin * pix_area_cm2;
                    active_pixels += 1;
                }
            }
            assert!(active_pixels > 0);
            assert_rel_close(
                &format!("maps {label} conservation ({dep:?})"),
                integral_2d,
                expected_3d,
                tol,
            );
        }
    }

    // 2. projections::project_multi_messenger_maps_with conservation & non-negativity.
    let cfg = ProjectionConfig {
        maps: vec![
            ProjectionMapKind::HiColumn,
            ProjectionMapKind::IonColumn(IonId::OVI),
            ProjectionMapKind::ComptonY,
            ProjectionMapKind::FrbDm,
        ],
        size: 64,
        half_extent_kpc,
        camera,
        ionization_model: IonizationModel::Cloudy17Fg11,
    };
    for dep in [
        Deposition::Exact(SphKernel::CubicSpline),
        Deposition::Fast,
    ] {
        let bundle = project_multi_messenger_maps_with(&snap, &cfg, dep);
        let pix_area_cm2 = bundle.pixel_scale_kpc * bundle.pixel_scale_kpc * KPC2_TO_CM2;
        for m in &bundle.maps {
            for &v in &m.values {
                assert!(
                    v.is_finite() && v >= 0.0,
                    "projection map {:?} ({dep:?}) has invalid pixel {v}",
                    m.kind
                );
            }
            let sum_lin: f64 = m.values.iter().map(|&v| v as f64).sum();
            match m.kind.as_str() {
                "hi_column" => {
                    assert_rel_close(
                        &format!("projections HiColumn ({dep:?})"),
                        sum_lin * pix_area_cm2,
                        total_hi_3d,
                        1.0e-4,
                    );
                }
                "n_ovi" => {
                    assert_rel_close(
                        &format!("projections OVI ({dep:?})"),
                        sum_lin * pix_area_cm2,
                        total_ovi_3d,
                        1.0e-4,
                    );
                }
                _ => {
                    assert!(sum_lin > 0.0, "{} integral must be positive", m.kind);
                }
            }
        }
    }
}

#[test]
fn projection_90deg_axis_permutation_and_inplane_rotation_invariance() {
    let snap_xyz = build_conservation_test_snapshot();
    let snap_yzx = permute_snapshot_xyz_to_yzx(&snap_xyz);
    let snap_zxy = permute_snapshot_xyz_to_yzx(&snap_yzx);

    let n_pix = 64usize;
    let half_extent_kpc = 100.0;

    // Projecting snap_xyz along +z, snap_yzx along +y, and snap_zxy along +x with matching
    // permuted camera bases must produce identical 2D column maps pixel-for-pixel!
    let cam_xy = ProjectionCamera::from_basis(
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        "xy",
    );
    let cam_zx = ProjectionCamera::from_basis(
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        "zx",
    );
    let cam_yz = ProjectionCamera::from_basis(
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        "yz",
    );

    let req = |cam: ProjectionCamera| MapRequest {
        field: MapField::Cell(VolumeField::NH),
        weight: MapWeight::None,
        method: MapMethod::Column,
        camera: cam,
        half_extent_kpc,
        box_rvir: None,
        depth_kpc: None,
        n_pix,
        deposition: Deposition::Exact(SphKernel::CubicSpline),
        model: IonizationModel::Cloudy17Fg11,
    };

    let m_xyz = render_field_map(&snap_xyz, &req(cam_xy)).unwrap();
    let m_yzx = render_field_map(&snap_yzx, &req(cam_zx)).unwrap();
    let m_zxy = render_field_map(&snap_zxy, &req(cam_yz)).unwrap();

    for p in 0..(n_pix * n_pix) {
        let a = m_xyz.values[p];
        let b = m_yzx.values[p];
        let c = m_zxy.values[p];
        assert_eq!(a.is_finite(), b.is_finite(), "pixel {p} mask mismatch xyz vs yzx");
        assert_eq!(a.is_finite(), c.is_finite(), "pixel {p} mask mismatch xyz vs zxy");
        if a.is_finite() {
            assert!(
                (a - b).abs() < 1.0e-5,
                "pixel {p} value mismatch xyz={a} vs yzx={b}"
            );
            assert!(
                (a - c).abs() < 1.0e-5,
                "pixel {p} value mismatch xyz={a} vs zxy={c}"
            );
        }
    }

    // Orthogonal axis projections of the SAME snapshot along x, y, and z must conserve the
    // exact same total projected hydrogen mass / column integral.
    let integral = |cam: ProjectionCamera| -> f64 {
        let m = render_field_map(&snap_xyz, &req(cam)).unwrap();
        let pix_area_cm2 = m.pixel_scale_kpc * m.pixel_scale_kpc * KPC2_TO_CM2;
        m.values
            .iter()
            .filter(|v| v.is_finite())
            .map(|&v| 10.0_f64.powf(v as f64) * pix_area_cm2)
            .sum()
    };
    let int_z = integral(cam_xy);
    let int_y = integral(cam_zx);
    let int_x = integral(cam_yz);
    assert_rel_close("orthogonal projection mass z vs y", int_z, int_y, 1.0e-5);
    assert_rel_close("orthogonal projection mass z vs x", int_z, int_x, 1.0e-5);

    // 90-degree in-plane rotation of camera around LOS: right' = up, up' = -right
    // maps (u', v') = (v, -u), so pixel (ix', iy') corresponds to (ix = n-1-iy', iy = ix').
    let cam_rot90 = ProjectionCamera::from_basis(
        [0.0, 1.0, 0.0],
        [-1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
        "rot90",
    );
    let m_rot = render_field_map(&snap_xyz, &req(cam_rot90)).unwrap();
    for iy_r in 0..n_pix {
        for ix_r in 0..n_pix {
            let ix_orig = n_pix - 1 - iy_r;
            let iy_orig = ix_r;
            let v_orig = m_xyz.values[iy_orig * n_pix + ix_orig];
            let v_rot = m_rot.values[iy_r * n_pix + ix_r];
            assert_eq!(
                v_orig.is_finite(),
                v_rot.is_finite(),
                "90deg rotation mask mismatch at ({ix_r}, {iy_r})"
            );
            if v_orig.is_finite() {
                assert!(
                    (v_orig - v_rot).abs() < 1.0e-4,
                    "90deg rotation value mismatch at ({ix_r}, {iy_r}): orig={v_orig} vs rot={v_rot}"
                );
            }
        }
    }
}

// ============================================================================
// 3. COSMOLOGY / VIRIAL / HALO SCALING INVARIANTS
// ============================================================================

fn test_cosmologies() -> [(&'static str, FlatLcdmCosmology); 7] {
    [
        ("PLANCK18", FlatLcdmCosmology::PLANCK18),
        ("WMAP9", FlatLcdmCosmology::WMAP9),
        ("TNG_PLANCK15", FlatLcdmCosmology::TNG_PLANCK15),
        ("FIRE2", FlatLcdmCosmology::FIRE2),
        ("SIMBA", FlatLcdmCosmology::SIMBA),
        ("CONCORDANCE_H70", FlatLcdmCosmology::CONCORDANCE_H70),
        (
            "EinsteinDeSitter",
            FlatLcdmCosmology {
                h0_kms_mpc: 70.0,
                omega_m: 1.0,
                omega_l: 0.0,
            },
        ),
    ]
}

#[test]
fn cosmology_strict_monotonicity_z0_to_z20() {
    let zs: Vec<f64> = (0..=200).map(|i| i as f64 * 0.1).collect();

    for (name, cosmo) in test_cosmologies() {
        let t0 = cosmo.cosmic_age_gyr(0.0);
        assert!(t0.is_finite() && t0 > 5.0 && t0 < 20.0, "{name} t0={t0}");
        assert_rel_close(&format!("{name} H(0)"), cosmo.hubble_kms_mpc(0.0), cosmo.h0_kms_mpc, 1.0e-15);
        assert_eq!(cosmo.comoving_distance_mpc(0.0), 0.0);
        assert_eq!(cosmo.angular_diameter_distance_mpc(0.0), 0.0);
        assert_eq!(cosmo.lookback_time_gyr(0.0), 0.0);

        let mut prev_h = cosmo.hubble_kms_mpc(0.0);
        let mut prev_rho = cosmo.rho_crit_msun_kpc3(0.0);
        let mut prev_dc = 0.0_f64;
        let mut prev_dl = 0.0_f64;
        let mut prev_tlb = 0.0_f64;
        let mut prev_age = t0;
        let mut prev_da_hi = f64::INFINITY;

        for &z in &zs[1..] {
            let h = cosmo.hubble_kms_mpc(z);
            let rho = cosmo.rho_crit_msun_kpc3(z);
            let dc = cosmo.comoving_distance_mpc(z);
            let dl = cosmo.luminosity_distance_mpc(z);
            let da = cosmo.angular_diameter_distance_mpc(z);
            let tlb = cosmo.lookback_time_gyr(z);
            let age = cosmo.cosmic_age_gyr(z);

            assert!(h > prev_h, "{name} H(z) not strictly increasing at z={z}");
            assert!(rho > prev_rho, "{name} rho_crit(z) not strictly increasing at z={z}");
            assert!(dc > prev_dc, "{name} D_C(z) not strictly increasing at z={z}");
            assert!(dl > prev_dl, "{name} d_L(z) not strictly increasing at z={z}");
            assert!(tlb > prev_tlb && tlb < t0, "{name} t_lb(z) not strictly increasing at z={z}");
            assert!(age < prev_age && age > 0.0, "{name} t(z) not strictly decreasing at z={z}");
            assert_rel_close(&format!("{name} t(z)+t_lb(z)=t(0) at z={z}"), age + tlb, t0, 1.0e-14);
            assert!(da > 0.0 && da.is_finite());
            if z >= 2.5 {
                assert!(da < prev_da_hi, "{name} D_A(z) should decrease beyond turnover at z={z}");
                prev_da_hi = da;
            }

            prev_h = h;
            prev_rho = rho;
            prev_dc = dc;
            prev_dl = dl;
            prev_tlb = tlb;
            prev_age = age;
        }
    }
}

#[test]
fn cosmology_etherington_distance_duality_exact() {
    let zs = [
        1.0e-5, 1.0e-4, 1.0e-3, 0.01, 0.05, 0.25, 0.5, 1.0, 1.6, 2.5, 5.0, 10.0, 15.0, 20.0,
    ];
    let mut dl_batch = Vec::new();
    let mut age_batch = Vec::new();

    for (name, cosmo) in test_cosmologies() {
        cosmo.luminosity_distances_mpc_into(&zs, &mut dl_batch);
        cosmo.cosmic_ages_gyr_into(&zs, &mut age_batch);

        for (i, &z) in zs.iter().enumerate() {
            let dc = cosmo.comoving_distance_mpc(z);
            let da = cosmo.angular_diameter_distance_mpc(z);
            let dl = cosmo.luminosity_distance_mpc(z);
            let zp1 = 1.0 + z;

            // Exact Etherington reciprocity: d_L(z) = (1+z)^2 D_A(z) = (1+z) D_C(z).
            assert_rel_close(
                &format!("{name} Etherington d_A = d_L/(1+z)^2 at z={z}"),
                da,
                dl / (zp1 * zp1),
                1.0e-13,
            );
            assert_rel_close(
                &format!("{name} D_C = d_L/(1+z) at z={z}"),
                dc,
                dl / zp1,
                1.0e-13,
            );
            // Batch routines must be bit-identical to scalar routines.
            assert_eq!(dl_batch[i].to_bits(), dl.to_bits());
            assert_eq!(age_batch[i].to_bits(), cosmo.cosmic_age_gyr(z).to_bits());
        }
    }
}

#[test]
fn cosmology_virial_scaling_and_extreme_nonfinite_guards() {
    let p18 = FlatLcdmCosmology::PLANCK18;

    // 1. Exact virial scaling: R_200c ~ M^(1/3) E(z)^(-2/3), T_200c ~ M^(2/3) E(z)^(2/3).
    let m0 = 1.0e12;
    let m1 = 8.0e12; // 8x mass -> 2x radius, 4x temperature
    for &z in &[0.0, 1.0, 3.0, 10.0] {
        let r0 = p18.r200c_kpc(m0, z);
        let r1 = p18.r200c_kpc(m1, z);
        let t0 = p18.t200c_k(m0, z);
        let t1 = p18.t200c_k(m1, z);
        assert_rel_close(&format!("R200 M^(1/3) at z={z}"), r1 / r0, 2.0, 1.0e-14);
        assert_rel_close(&format!("T200 M^(2/3) at z={z}"), t1 / t0, 4.0, 1.0e-14);

        let v200 = (G_KPC_KMS2_MSUN * m0 / r0).sqrt();
        assert_rel_close(
            &format!("T200 == virial_temperature_from_v_kms at z={z}"),
            t0,
            virial_temperature_from_v_kms(v200),
            1.0e-14,
        );

        let ez = p18.e_z(z);
        assert_rel_close(
            &format!("R200 E(z)^(-2/3) at z={z}"),
            r0 / p18.r200c_kpc(m0, 0.0),
            ez.powf(-2.0 / 3.0),
            1.0e-14,
        );
    }

    // Bryan & Norman Delta_vir(z) increases monotonically toward 18*pi^2 at high z.
    let eighteen_pi2 = 18.0 * std::f64::consts::PI * std::f64::consts::PI;
    let mut prev_dv = p18.bryan_norman_delta_vir(0.0);
    assert!(prev_dv > 90.0 && prev_dv < 110.0);
    for &z in &[0.5, 1.0, 2.0, 5.0, 10.0, 20.0] {
        let dv = p18.bryan_norman_delta_vir(z);
        assert!(dv > prev_dv && dv <= eighteen_pi2 + 1.0e-12);
        prev_dv = dv;
    }
    assert_rel_close(
        "Delta_vir(z=20) approaches 18*pi^2",
        p18.bryan_norman_delta_vir(20.0),
        eighteen_pi2,
        1.0e-3,
    );

    // 2. Extreme redshift & non-finite input safety (zero NaN/Inf, no horizon collapse).
    let dc_z20 = p18.comoving_distance_mpc(20.0);
    let dc_max = p18.comoving_distance_mpc(f64::MAX);
    assert!(
        dc_max.is_finite() && dc_max > dc_z20,
        "D_C(f64::MAX) must converge to finite particle horizon > D_C(20), got {dc_max} vs {dc_z20}"
    );

    for &z in &[
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        -100.0,
        -1.0e-6,
        0.0,
        1.0e50,
        1.0e150,
        1.0e305,
        f64::MAX,
    ] {
        assert!(p18.e_z_sq(z).is_finite() && p18.e_z_sq(z) >= 0.0);
        assert!(p18.e_z(z).is_finite() && p18.e_z(z) >= 0.0);
        assert!(p18.hubble_kms_mpc(z).is_finite() && p18.hubble_kms_mpc(z) >= 0.0);
        assert!(p18.dx_dz(z).is_finite() && p18.dx_dz(z) >= 0.0);
        assert!(p18.comoving_distance_mpc(z).is_finite() && p18.comoving_distance_mpc(z) >= 0.0);
        assert!(
            p18.angular_diameter_distance_mpc(z).is_finite()
                && p18.angular_diameter_distance_mpc(z) >= 0.0
        );
        assert!(
            p18.luminosity_distance_mpc(z).is_finite() && p18.luminosity_distance_mpc(z) >= 0.0
        );
        assert!(p18.cosmic_age_gyr(z).is_finite() && p18.cosmic_age_gyr(z) >= 0.0);
        assert!(p18.lookback_time_gyr(z).is_finite() && p18.lookback_time_gyr(z) >= 0.0);
        assert!(p18.rho_crit_msun_kpc3(z).is_finite() && p18.rho_crit_msun_kpc3(z) >= 0.0);
        assert!(p18.bryan_norman_delta_vir(z).is_finite() && p18.bryan_norman_delta_vir(z) > 0.0);
        assert!(p18.r200c_kpc(1.0e12, z).is_finite() && p18.r200c_kpc(1.0e12, z) >= 0.0);
        assert!(p18.t200c_k(1.0e12, z).is_finite() && p18.t200c_k(1.0e12, z) >= 0.0);
        assert!(
            p18.r_vir_bryan_norman_kpc(1.0e12, z).is_finite()
                && p18.r_vir_bryan_norman_kpc(1.0e12, z) >= 0.0
        );
        assert!(
            p18.t_vir_bryan_norman_k(1.0e12, z).is_finite()
                && p18.t_vir_bryan_norman_k(1.0e12, z) >= 0.0
        );
    }

    // 3. Degenerate cosmologies must return finite non-negative values (never bogus 1e16 K).
    for deg in [
        FlatLcdmCosmology { h0_kms_mpc: 0.0, omega_m: 0.3, omega_l: 0.7 },
        FlatLcdmCosmology { h0_kms_mpc: f64::NAN, omega_m: 0.3, omega_l: 0.7 },
        FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: 0.0, omega_l: 0.0 },
        FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: -0.3, omega_l: 0.7 },
    ] {
        assert!(deg.t_hubble_gyr().is_finite() && deg.t_hubble_gyr() >= 0.0);
        assert!(deg.rho_crit_msun_kpc3(0.0).is_finite());
        assert!(deg.bryan_norman_delta_vir(0.0).is_finite() && deg.bryan_norman_delta_vir(0.0) > 0.0);
        if deg.h0_kms_mpc == 0.0 || deg.h0_kms_mpc.is_nan() || (deg.omega_m == 0.0 && deg.omega_l == 0.0) {
            assert_eq!(deg.t200c_k(1.0e12, 0.0), 0.0);
            assert_eq!(deg.t_vir_bryan_norman_k(1.0e12, 0.0), 0.0);
        }
    }

    for &bad_v in &[f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX] {
        assert_eq!(virial_temperature_from_v_kms(bad_v), 0.0);
    }
}
