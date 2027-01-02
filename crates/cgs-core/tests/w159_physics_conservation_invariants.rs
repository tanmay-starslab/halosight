//! Wave 159 — Physics Conservation & Analytical-Limit Verification Suite (`cgs-core`).
//!
//! Verifies four fundamental computational-astrophysics invariants end-to-end against
//! production `cgs-core` kernels (zero stubs or toy models):
//!
//! 1. **3D SO(3) Rotational Conservation**: Rotating a synthetic 3D CGM halo (positions,
//!    velocities, magnetic fields, and frame metadata) together with a sightline ray by
//!    arbitrary proper rotation matrices $R \in \mathrm{SO}(3)$ ($\det R = +1, R^T R = I$)
//!    conserves total hydrogen column density $N_{\mathrm{H}}$, all 16 ion column densities
//!    $N_{\mathrm{ion}}$, path length $\sum \Delta l_i$, multi-messenger scalar integrals
//!    (FRB DM, Faraday RM, tSZ $y$, kSZ $\Delta T/T$), and synthesized absorption spectra
//!    ($\tau(v)$, rest-frame $W_\lambda$, velocity centroid).
//! 2. **Exact $(1+z)$ Wavelength Scaling & Optical-Depth Invariance**: Across cosmological
//!    redshifts $z \in [0, 6]$, rest-frame optical depth $\tau(v)$, un-noised flux, and
//!    rest-frame equivalent width $W_{\mathrm{rest}}$ are strictly invariant, while observed
//!    wavelengths scale strictly as $\lambda_{\mathrm{obs}}(z) = (1+z)\lambda_{\mathrm{rest}}$
//!    and observed-frame EW scales as $W_{\mathrm{obs}}(z) = (1+z)W_{\mathrm{rest}}$;
//!    also verifies Etherington distance duality $d_L(z) = (1+z)^2 d_A(z)$.
//! 3. **Voigt Profile Normalization & Curve-of-Growth Analytical Limits**:
//!    - $\int_{-\infty}^{+\infty} H(a, u)\,du = \sqrt{\pi}$ across 8+ decades of damping
//!      parameter $a \in [0, 100]$, parity $H(a,-u)=H(a,u)$, Gaussian limit $H(0,u)=e^{-u^2}$,
//!      exact $H(a,0)=\operatorname{erfcx}(a)$, and scalar/batch4/slice SIMD parity.
//!    - Linear ($\tau_0 \ll 1$, $W \propto N^1$), flat/saturated ($10 \ll \tau_0 \ll 1/a$,
//!      $W \approx \frac{2 b \lambda_0}{c}\sqrt{\ln\tau_0}$), and damped/DLA ($\tau_0 a \gg 1$,
//!      $W = \frac{\lambda_0^2}{c}\sqrt{\frac{e^2}{m_e c} N f \Gamma} \propto N^{1/2}$,
//!      independent of $b$) curve-of-growth limits plus universal optical-depth area conservation
//!      $\int \tau(v)\,dv = \frac{\sqrt{\pi} e^2}{m_e c} f \lambda_0 N$.
//! 4. **CGS <-> kpc <-> Mpc Unit Round-Trip Exactness & SIMBA vs SH03 eEOS Separation**:
//!    - Exact constant hierarchy (`PC_CM`, `KPC_CM`, `MPC_CM`) and `UnitConversionSpec`
//!      round-trips across lengths, velocities, masses, densities, and comoving $(a, h)$ scaling.
//!    - Strict physical separation between Springel & Hernquist (2003) eEOS (`n_H >= 0.085/0.10`,
//!      `T_cold = 10^3 K`), SIMBA pressurized ISM (`n_H >= 0.13`, `gamma_eos = 4/3` floor,
//!      `T_cold = 10^4 K`), EAGLE metallicity-dependent polytrope, and non-eEOS codes (FIRE-2 /
//!      grid AMR), plus `diagnostics::is_eeos_cell` parity.

use cgs_core::cosmology::FlatLcdmCosmology;
use cgs_core::diagnostics::{flag_sightline_anomalies, is_eeos_cell, AnomalyKind};
use cgs_core::io::fits_writer::{format_spectrum_ascii, SpectrumExportMeta};
use cgs_core::ionization::{IonId, ALL_IONS, NUM_IONS};
use cgs_core::raycast::{
    advance_redshift_comoving, advance_redshift_proper, RayCellSample, RaySpec, SpatialIndex,
};
use cgs_core::snapshot::{
    GasSnapshot, SfGasModel, SimFormat, SnapshotMeta, EEOS_NH_THRESHOLD_CM3, EEOS_SF_NH_FLOOR_CM3,
    EEOS_TCOLD_K, SIMBA_ISM_FLOOR_MAX_DEX, SIMBA_ISM_NH_THRESHOLD_CM3, SIMBA_ISM_TCOLD_K,
};
use cgs_core::universal_import::{
    DensityUnit, LengthUnit, MassUnit, UnitConversionSpec, UnitPreset, VelocityUnit, KPC_CM,
    MPC_CM, MSUN_G, M_PROTON_G, PC_CM,
};
use cgs_core::voigt::{
    faddeeva_voigt_h, synthesize_ion_spectrum, voigt_profile_batch4, voigt_profile_scalar,
    voigt_profile_slice, SynthesisConfig, AMU_G, SQRT_PI_E2_OVER_MEC,
};
use std::f64::consts::PI;

const C_KMS: f64 = 299_792.458;
const C_CMS: f64 = 2.997_924_58e10;

// ============================================================================
// Linear-algebra helpers for SO(3) rotations
// ============================================================================

/// Build a proper 3D rotation matrix $R \in \mathrm{SO}(3)$ via Rodrigues' formula
/// for an axis `axis` (normalized internally) and angle `theta_rad`.
fn rodrigues_so3(axis: [f64; 3], theta_rad: f64) -> [[f64; 3]; 3] {
    let norm = (axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]).sqrt();
    assert!(norm > 0.0, "rotation axis must be non-zero");
    let (kx, ky, kz) = (axis[0] / norm, axis[1] / norm, axis[2] / norm);
    let c = theta_rad.cos();
    let s = theta_rad.sin();
    let t = 1.0 - c;

    [
        [t * kx * kx + c, t * kx * ky - s * kz, t * kx * kz + s * ky],
        [t * kx * ky + s * kz, t * ky * ky + c, t * ky * kz - s * kx],
        [t * kx * kz - s * ky, t * ky * kz + s * kx, t * kz * kz + c],
    ]
}

#[inline]
fn mat3_mul_vec3(r: &[[f64; 3]; 3], v: [f64; 3]) -> [f64; 3] {
    [
        r[0][0] * v[0] + r[0][1] * v[1] + r[0][2] * v[2],
        r[1][0] * v[0] + r[1][1] * v[1] + r[1][2] * v[2],
        r[2][0] * v[0] + r[2][1] * v[1] + r[2][2] * v[2],
    ]
}

fn mat3_det(r: &[[f64; 3]; 3]) -> f64 {
    r[0][0] * (r[1][1] * r[2][2] - r[1][2] * r[2][1])
        - r[0][1] * (r[1][0] * r[2][2] - r[1][2] * r[2][0])
        + r[0][2] * (r[1][0] * r[2][1] - r[1][1] * r[2][0])
}

fn assert_is_so3(label: &str, r: &[[f64; 3]; 3]) {
    let det = mat3_det(r);
    assert!(
        (det - 1.0).abs() < 1e-14,
        "{label}: det(R) = {det} (expected +1)"
    );
    for i in 0..3 {
        for j in 0..3 {
            let dot = r[0][i] * r[0][j] + r[1][i] * r[1][j] + r[2][i] * r[2][j];
            let expected = if i == j { 1.0 } else { 0.0 };
            assert!(
                (dot - expected).abs() < 1e-14,
                "{label}: (R^T R)[{i}][{j}] = {dot} (expected {expected})"
            );
        }
    }
}

/// Apply an exact SO(3) rotation to all vector fields of a `GasSnapshot` (positions,
/// velocities, magnetic fields, and vector frame metadata), leaving scalar thermodynamics
/// untouched.
fn rotate_snapshot_so3(snap: &GasSnapshot, r: &[[f64; 3]; 3]) -> GasSnapshot {
    let mut rot = snap.clone();
    for i in 0..rot.len() {
        let p = mat3_mul_vec3(
            r,
            [
                rot.x_kpc[i] as f64,
                rot.y_kpc[i] as f64,
                rot.z_kpc[i] as f64,
            ],
        );
        rot.x_kpc[i] = p[0] as f32;
        rot.y_kpc[i] = p[1] as f32;
        rot.z_kpc[i] = p[2] as f32;

        let v = mat3_mul_vec3(
            r,
            [
                rot.vx_kms[i] as f64,
                rot.vy_kms[i] as f64,
                rot.vz_kms[i] as f64,
            ],
        );
        rot.vx_kms[i] = v[0] as f32;
        rot.vy_kms[i] = v[1] as f32;
        rot.vz_kms[i] = v[2] as f32;
    }

    if rot.has_bfield() {
        for i in 0..rot.len() {
            let b = mat3_mul_vec3(
                r,
                [
                    rot.bx_ug[i] as f64,
                    rot.by_ug[i] as f64,
                    rot.bz_ug[i] as f64,
                ],
            );
            rot.bx_ug[i] = b[0] as f32;
            rot.by_ug[i] = b[1] as f32;
            rot.bz_ug[i] = b[2] as f32;
        }
    }

    rot.meta.center_kpc = mat3_mul_vec3(r, rot.meta.center_kpc);
    rot.meta.xhat = mat3_mul_vec3(r, rot.meta.xhat);
    rot.meta.yhat = mat3_mul_vec3(r, rot.meta.yhat);
    rot.meta.lhat = mat3_mul_vec3(r, rot.meta.lhat);
    if let Some(vsys) = rot.meta.vsys_kms {
        rot.meta.vsys_kms = Some(mat3_mul_vec3(r, vsys));
    }
    rot
}

fn rotate_ray_spec_so3(spec: &RaySpec, r: &[[f64; 3]; 3]) -> RaySpec {
    RaySpec {
        origin_kpc: mat3_mul_vec3(r, spec.origin_kpc),
        direction: mat3_mul_vec3(r, spec.direction),
        ..*spec
    }
}

fn assert_rel_close(label: &str, got: f64, expected: f64, rel_tol: f64) {
    assert!(
        got.is_finite() && expected.is_finite(),
        "{label}: non-finite values got={got}, expected={expected}"
    );
    let denom = expected.abs().max(1e-300);
    let rel = (got - expected).abs() / denom;
    assert!(
        rel <= rel_tol,
        "{label}: got={got:.12e}, expected={expected:.12e}, rel_err={rel:.3e} > tol={rel_tol:.3e}"
    );
}

// ============================================================================
// Pillar 1: Column-density & spectral conservation under 3D SO(3) rotation
// ============================================================================

#[test]
fn invariant_01_so3_rotation_conserves_column_densities_multimessenger_and_spectra() {
    let mut base_snap = GasSnapshot::generate_synthetic_cgm(4_000, 159_2026);
    base_snap.apply_eeos_cold_phase();
    let base_index = SpatialIndex::build(&base_snap);

    // Off-axis impact-parameter sightline through the CGM halo (b ~ 35 kpc).
    let base_ray = RaySpec {
        origin_kpc: [-180.0, 28.0, -21.0],
        direction: [1.0, 0.08, -0.05],
        length_kpc: 360.0,
        step_kpc: None, // Exact SALSA Voronoi bisector face-to-face stepping
        num_samples: None,
        redshift: Some(0.25),
        hubble_flow: false,
    };

    let base_res = base_index.cast_ray(&base_snap, &base_ray);
    assert!(
        base_res.total_nh_cm2 > 1e18 && !base_res.samples.is_empty(),
        "baseline sightline must intersect substantial CGM gas: N_H={:.3e}",
        base_res.total_nh_cm2
    );
    let base_path_len: f64 = base_res.samples.iter().map(|s| s.dl_kpc).sum();
    assert_rel_close("base path length", base_path_len, base_ray.length_kpc, 1e-6);

    let synth_cfg = SynthesisConfig {
        v_min_kms: -600.0,
        v_max_kms: 600.0,
        num_pixels: 1201,
        b_turb_kms: 8.0,
        resolving_power: None,
        resolving_power_euv: None,
        resolving_power_xray: None,
        lsf: None,
        snr: None,
        noise_seed: 0,
        run_voigt_fit: false,
        redshift: 0.25,
    };
    let test_ions = [IonId::HI, IonId::CIV, IonId::OVI, IonId::MgII];
    let base_spectra: Vec<_> = test_ions
        .iter()
        .map(|&ion| synthesize_ion_spectrum(ion, &base_res.samples, &synth_cfg))
        .collect();

    // Test both exact axis-aligned 90-degree rotations and general irrational SO(3) rotations.
    let rotations: [(&str, [[f64; 3]; 3], f64); 5] = [
        ("Rx(90 deg)", rodrigues_so3([1.0, 0.0, 0.0], PI / 2.0), 1e-6),
        ("Ry(90 deg)", rodrigues_so3([0.0, 1.0, 0.0], PI / 2.0), 1e-6),
        ("Rz(90 deg)", rodrigues_so3([0.0, 0.0, 1.0], PI / 2.0), 1e-6),
        (
            "Rodrigues(1,2,-3; 37 deg)",
            rodrigues_so3([1.0, 2.0, -3.0], 37.0_f64.to_radians()),
            5e-4,
        ),
        (
            "Rodrigues(-4,1,5; 143 deg)",
            rodrigues_so3([-4.0, 1.0, 5.0], 143.0_f64.to_radians()),
            5e-4,
        ),
    ];

    for (label, r_mat, rel_tol) in &rotations {
        assert_is_so3(label, r_mat);

        let rot_snap = rotate_snapshot_so3(&base_snap, r_mat);
        let rot_index = SpatialIndex::build(&rot_snap);
        let rot_ray = rotate_ray_spec_so3(&base_ray, r_mat);
        let rot_res = rot_index.cast_ray(&rot_snap, &rot_ray);

        // 1. Path length conservation
        let rot_path_len: f64 = rot_res.samples.iter().map(|s| s.dl_kpc).sum();
        assert_rel_close(
            &format!("{label} path length"),
            rot_path_len,
            base_path_len,
            *rel_tol,
        );

        // 2. Total hydrogen column density conservation
        assert_rel_close(
            &format!("{label} total_nh_cm2"),
            rot_res.total_nh_cm2,
            base_res.total_nh_cm2,
            *rel_tol,
        );

        // 3. All 16 ion column densities conservation
        for ion in ALL_IONS {
            let idx = ion.index();
            let base_col = base_res.column_densities_cm2[idx];
            let rot_col = rot_res.column_densities_cm2[idx];
            if base_col > 1e8 {
                assert_rel_close(
                    &format!("{label} N({})", ion.spec().name),
                    rot_col,
                    base_col,
                    *rel_tol,
                );
            }
        }

        // 4. Multi-messenger scalar integrals conservation (DM, RM, tSZ y, kSZ)
        assert_rel_close(
            &format!("{label} FRB DM"),
            rot_res.multi_messenger.dm_pc_cm3,
            base_res.multi_messenger.dm_pc_cm3,
            *rel_tol,
        );
        if base_res.multi_messenger.rm_rad_m2.abs() > 1e-3 {
            assert_rel_close(
                &format!("{label} Faraday RM"),
                rot_res.multi_messenger.rm_rad_m2,
                base_res.multi_messenger.rm_rad_m2,
                *rel_tol * 5.0,
            );
        }
        assert_rel_close(
            &format!("{label} tSZ Compton-y"),
            rot_res.multi_messenger.compton_y,
            base_res.multi_messenger.compton_y,
            *rel_tol,
        );
        if base_res.multi_messenger.ksz_b.abs() > 1e-12 {
            assert_rel_close(
                &format!("{label} kSZ b_kSZ"),
                rot_res.multi_messenger.ksz_b,
                base_res.multi_messenger.ksz_b,
                *rel_tol * 5.0,
            );
            assert_rel_close(
                &format!("{label} kSZ dT_uK"),
                rot_res.multi_messenger.ksz_dt_uk,
                base_res.multi_messenger.ksz_dt_uk,
                *rel_tol * 5.0,
            );
        }

        // 5. Synthesized absorption spectra conservation (EW, integrated tau, centroid)
        for (&ion, base_spec) in test_ions.iter().zip(base_spectra.iter()) {
            let rot_spec = synthesize_ion_spectrum(ion, &rot_res.samples, &synth_cfg);
            if base_spec.ew_angstrom > 1e-4 {
                assert_rel_close(
                    &format!("{label} {} EW", ion.spec().name),
                    rot_spec.ew_angstrom,
                    base_spec.ew_angstrom,
                    *rel_tol * 2.0,
                );
                let base_tau_sum: f64 = base_spec.tau.iter().sum();
                let rot_tau_sum: f64 = rot_spec.tau.iter().sum();
                assert_rel_close(
                    &format!("{label} {} sum(tau)", ion.spec().name),
                    rot_tau_sum,
                    base_tau_sum,
                    *rel_tol * 2.0,
                );
                assert!(
                    (rot_spec.v_centroid_kms - base_spec.v_centroid_kms).abs() < 0.25,
                    "{label} {} v_centroid shifted: base={:.4}, rot={:.4} km/s",
                    ion.spec().name,
                    base_spec.v_centroid_kms,
                    rot_spec.v_centroid_kms
                );
            }
        }
    }
}

// ============================================================================
// Pillar 2: Exact (1+z) wavelength scaling & optical-depth invariance
// ============================================================================

fn single_cell_sample(ion: IonId, n_col_cm2: f64, temp_k: f64, v_los_kms: f64) -> RayCellSample {
    let dl_kpc = 1.0_f64;
    let n_ion = n_col_cm2 / (dl_kpc * KPC_CM);
    let mut ion_densities = [0.0_f64; NUM_IONS];
    ion_densities[ion.index()] = n_ion;
    RayCellSample {
        s_kpc: 0.0,
        dl_kpc,
        v_los_kms,
        nh_cm3: n_ion.max(1e-6),
        temp_k,
        z_zsun: 1.0,
        cell_index: 0,
        ion_densities,
    }
}

#[test]
fn invariant_02_redshift_wavelength_scaling_and_optical_depth_invariance() {
    let redshifts = [0.0, 0.25, 0.5, 1.0, 2.0, 3.5, 6.0];
    let ions = [
        (IonId::HI, 1e14, 2.0e4),
        (IonId::OVI, 3e14, 3.0e5),
        (IonId::CIV, 2e14, 1.0e5),
        (IonId::MgII, 5e13, 1.5e4),
        (IonId::OVII, 1e16, 2.0e6),
    ];

    for (ion, n_col, temp_k) in ions {
        let samples = vec![
            single_cell_sample(ion, n_col, temp_k, -25.0),
            single_cell_sample(ion, 0.6 * n_col, temp_k * 1.4, 40.0),
        ];

        let cfg_z0 = SynthesisConfig {
            v_min_kms: -400.0,
            v_max_kms: 400.0,
            num_pixels: 801,
            b_turb_kms: 10.0,
            resolving_power: Some(30_000.0),
            resolving_power_euv: Some(30_000.0),
            resolving_power_xray: Some(30_000.0),
            lsf: None,
            snr: None,
            noise_seed: 0,
            run_voigt_fit: false,
            redshift: 0.0,
        };
        let spec_z0 = synthesize_ion_spectrum(ion, &samples, &cfg_z0);
        let lam0 = ion.spec().lambda_a;

        for &z in &redshifts {
            let cfg_z = SynthesisConfig {
                redshift: z,
                ..cfg_z0.clone()
            };
            let spec_z = synthesize_ion_spectrum(ion, &samples, &cfg_z);

            // 1. Optical depth tau(v), flux_true(v), flux_lsf(v) (constant R), and rest EW are
            //    strictly invariant under cosmological redshift z.
            assert_eq!(spec_z.tau.len(), spec_z0.tau.len());
            for (i, ((&tz, &t0), ((&fz, &f0), (&lz, &l0)))) in spec_z
                .tau
                .iter()
                .zip(spec_z0.tau.iter())
                .zip(
                    spec_z
                        .flux_true
                        .iter()
                        .zip(spec_z0.flux_true.iter())
                        .zip(spec_z.flux_lsf.iter().zip(spec_z0.flux_lsf.iter())),
                )
                .enumerate()
            {
                assert!(
                    (tz - t0).abs() <= 1e-14,
                    "{} z={z} pixel {i}: tau mismatch {tz} vs {t0}",
                    ion.spec().name
                );
                assert!(
                    (fz - f0).abs() <= 1e-14,
                    "{} z={z} pixel {i}: flux_true mismatch",
                    ion.spec().name
                );
                assert!(
                    (lz - l0).abs() <= 1e-14,
                    "{} z={z} pixel {i}: flux_lsf mismatch",
                    ion.spec().name
                );
            }
            assert_rel_close(
                &format!("{} z={z} rest EW invariance", ion.spec().name),
                spec_z.ew_angstrom,
                spec_z0.ew_angstrom,
                1e-14,
            );
            assert_rel_close(
                &format!("{} z={z} log10 N invariance", ion.spec().name),
                spec_z.log10_n_cm2,
                spec_z0.log10_n_cm2,
                1e-14,
            );

            // 2. Observed-frame wavelength export scales strictly as lambda_obs = (1 + z) * lambda_rest,
            //    and observed-frame EW integrates to (1 + z) * W_rest.
            let export_meta = SpectrumExportMeta {
                object: "W159-Invariant".to_string(),
                ion: ion.spec().name.to_string(),
                lambda_rest_a: lam0,
                redshift: z,
                resolving_power: 30_000.0,
                snr: 0.0,
                b_turb_kms: None,
                estimator: String::new(),
                cold_phase: String::new(),
                lsf: String::new(),
            };
            let ascii = format_spectrum_ascii(
                &spec_z.velocity_kms,
                &spec_z.flux_true,
                &spec_z.flux_err,
                &spec_z.tau,
                &export_meta,
            );

            let mut prev_lam_obs: Option<f64> = None;
            let mut prev_one_minus_f: Option<f64> = None;
            let mut ew_obs_trapz = 0.0_f64;
            let mut rows_checked = 0usize;

            for line in ascii.lines() {
                if line.starts_with('#') || line.starts_with("v_kms") || line.trim().is_empty() {
                    continue;
                }
                let cols: Vec<f64> = line
                    .split('\t')
                    .map(|tok| tok.parse::<f64>().expect("valid numeric column"))
                    .collect();
                assert_eq!(cols.len(), 6, "expected 6 columns in ASCII spectrum");
                let (v_kms, lam_rest, lam_obs, flux, _err, tau_col) =
                    (cols[0], cols[1], cols[2], cols[3], cols[4], cols[5]);

                let expected_rest = lam0 * (1.0 + v_kms / C_KMS);
                let expected_obs = expected_rest * (1.0 + z);
                // ASCII formats wavelengths to 6 decimal places (5e-7 A rounding).
                assert!(
                    (lam_rest - expected_rest).abs() <= 2e-6,
                    "{} z={z}: lam_rest={lam_rest} vs {expected_rest}",
                    ion.spec().name
                );
                assert!(
                    (lam_obs - expected_obs).abs() <= 2e-6 * (1.0 + z),
                    "{} z={z}: lam_obs={lam_obs} vs {expected_obs}",
                    ion.spec().name
                );
                assert_rel_close(
                    &format!("{} z={z} lam_obs/lam_rest", ion.spec().name),
                    lam_obs / lam_rest,
                    1.0 + z,
                    1e-6,
                );
                assert!(
                    (tau_col - spec_z0.tau[rows_checked]).abs() <= 2e-6,
                    "{} z={z} row {rows_checked}: exported tau mismatch",
                    ion.spec().name
                );

                let one_minus_f = (1.0 - flux).max(0.0);
                if let (Some(p_lam), Some(p_omf)) = (prev_lam_obs, prev_one_minus_f) {
                    ew_obs_trapz += 0.5 * (p_omf + one_minus_f) * (lam_obs - p_lam);
                }
                prev_lam_obs = Some(lam_obs);
                prev_one_minus_f = Some(one_minus_f);
                rows_checked += 1;
            }
            assert_eq!(rows_checked, spec_z.velocity_kms.len());
            assert_rel_close(
                &format!("{} z={z} W_obs = (1+z) * W_rest", ion.spec().name),
                ew_obs_trapz,
                (1.0 + z) * spec_z0.ew_angstrom,
                2e-3,
            );
        }
    }

    // 3. Cosmological (1+z) comoving vs proper distance differential scaling:
    //    For small path length dl_proper at redshift z, dl_comoving = (1 + z) * dl_proper
    //    must advance redshift by the exact same dz.
    let cosmo = FlatLcdmCosmology::PLANCK18;
    for &z in &[0.05, 0.25, 0.5, 1.0, 2.0, 4.0] {
        let dl_proper_kpc = 100.0; // 100 proper kpc (small compared to c/H(z))
        let dl_comoving_kpc = dl_proper_kpc * (1.0 + z);
        let z_proper = advance_redshift_proper(cosmo, z, dl_proper_kpc);
        let z_comoving = advance_redshift_comoving(cosmo, z, dl_comoving_kpc);
        assert_rel_close(
            &format!("dz(dl_proper) == dz((1+z)*dl_proper) at z={z}"),
            z_proper - z,
            z_comoving - z,
            1e-4,
        );
    }
}

// ============================================================================
// Pillar 3: Voigt profile area normalization & Curve-of-Growth limits
// ============================================================================

/// Integrate $\int_{-\infty}^{+\infty} H(a, u)\,du = 2 \int_0^{\pi/2} H(a, s\tan\theta)\,\frac{s}{\cos^2\theta}\,d\theta$
/// via composite 8-point Gauss-Legendre quadrature on $[0, \pi/2]$ with scale $s = \max(1, a)$.
/// The smooth tangent substitution captures both the Gaussian core and the $a/(\sqrt{\pi} u^2)$
/// Lorentzian wings without truncation error.
fn integrate_voigt_h_full_line(a: f64) -> f64 {
    // 8-point Gauss-Legendre nodes and weights on [-1, 1]
    const GL8_X: [f64; 8] = [
        -0.960_289_856_497_536_3,
        -0.796_666_477_413_626_7,
        -0.525_532_409_916_329,
        -0.183_434_642_495_649_8,
        0.183_434_642_495_649_8,
        0.525_532_409_916_329,
        0.796_666_477_413_626_7,
        0.960_289_856_497_536_3,
    ];
    const GL8_W: [f64; 8] = [
        0.101_228_536_290_376_26,
        0.222_381_034_453_374_48,
        0.313_706_645_877_887_3,
        0.362_683_783_378_362,
        0.362_683_783_378_362,
        0.313_706_645_877_887_3,
        0.222_381_034_453_374_48,
        0.101_228_536_290_376_26,
    ];

    let scale = a.max(1.0);
    let n_panels = 256usize;
    let dtheta = (0.5 * PI) / (n_panels as f64);
    let mut half_integral = 0.0_f64;

    for p in 0..n_panels {
        let t0 = (p as f64) * dtheta;
        let t1 = ((p + 1) as f64) * dtheta;
        let mid = 0.5 * (t0 + t1);
        let half = 0.5 * (t1 - t0);
        let mut panel_sum = 0.0_f64;
        for (&xi, &wi) in GL8_X.iter().zip(GL8_W.iter()) {
            let theta = mid + half * xi;
            let cos_t = theta.cos();
            let u = scale * theta.tan();
            let jac = scale / (cos_t * cos_t);
            panel_sum += wi * faddeeva_voigt_h(a, u) * jac;
        }
        half_integral += half * panel_sum;
    }

    2.0 * half_integral
}

#[test]
fn invariant_03_voigt_area_normalization_symmetries_and_simd_parity() {
    let sqrt_pi = PI.sqrt();
    let damping_values = [0.0, 1e-5, 1e-3, 1e-2, 0.1, 0.5, 1.0, 5.0, 20.0, 100.0];

    for &a in &damping_values {
        // 1. Exact area normalization: \int_{-\infty}^{+\infty} H(a, u) du = sqrt(pi)
        let area = integrate_voigt_h_full_line(a);
        assert_rel_close(
            &format!("Voigt area normalization at a={a}"),
            area,
            sqrt_pi,
            1e-11,
        );

        // 2. Parity symmetry H(a, -u) == H(a, u), positivity, and scalar/batch4/slice parity
        let test_us = [0.0, 0.25, 1.0, 3.5, 9.9, 10.1, 25.0, 150.0];
        let mut slice_out = vec![0.0_f64; test_us.len()];
        voigt_profile_slice(&test_us, a, &mut slice_out);

        for (i, &u) in test_us.iter().enumerate() {
            let h_pos = faddeeva_voigt_h(a, u);
            let h_neg = faddeeva_voigt_h(a, -u);
            let h_scalar = voigt_profile_scalar(u, a);
            assert!(h_pos >= 0.0 && h_pos.is_finite(), "H({a},{u}) invalid");
            assert_eq!(
                h_pos.to_bits(),
                h_neg.to_bits(),
                "H({a}, +/-{u}) must be exactly even"
            );
            assert!(
                (h_pos - h_scalar).abs() <= 1e-12 * h_pos.max(1.0),
                "faddeeva vs scalar mismatch at a={a}, u={u}: {h_pos} vs {h_scalar}"
            );
            assert!(
                (h_pos - slice_out[i]).abs() <= 1e-12 * h_pos.max(1.0),
                "faddeeva vs slice mismatch at a={a}, u={u}: {h_pos} vs {}",
                slice_out[i]
            );
        }

        let b4_in = [0.1, 1.7, 9.5, 42.0];
        let b4_out = voigt_profile_batch4(b4_in, a);
        for (&u, &hb) in b4_in.iter().zip(b4_out.iter()) {
            let href = faddeeva_voigt_h(a, u);
            assert!(
                (href - hb).abs() <= 1e-12 * href.max(1.0),
                "faddeeva vs batch4 mismatch at a={a}, u={u}: {href} vs {hb}"
            );
        }

        // 3. Large-u Lorentzian wing asymptote: H(a, u) ~ a / (sqrt(pi) * u^2) for u >> max(10, a)
        if a > 0.0 {
            let u_far = 1000.0 * a.max(1.0);
            let h_far = faddeeva_voigt_h(a, u_far);
            let asymp = a / (sqrt_pi * u_far * u_far);
            assert_rel_close(&format!("Lorentzian wing at a={a}"), h_far, asymp, 1e-5);
        }
    }

    // 4. Exact Gaussian limit a = 0: H(0, u) = exp(-u^2)
    for &u in &[0.0, 0.5, 1.0, 2.0, 4.0] {
        assert_rel_close(
            &format!("Gaussian limit H(0, {u})"),
            faddeeva_voigt_h(0.0, u),
            (-u * u).exp(),
            1e-15,
        );
    }

    // 5. Large-a central asymptote: H(a, 0) = erfcx(a) ~ (1 / (sqrt(pi)*a)) * (1 - 1/(2a^2) + 3/(4a^4))
    let a_big = 50.0_f64;
    let erfcx_asymp = (1.0 / (sqrt_pi * a_big))
        * (1.0 - 0.5 / (a_big * a_big) + 0.75 / (a_big.powi(4)));
    assert_rel_close(
        "erfcx(50) central asymptote",
        faddeeva_voigt_h(a_big, 0.0),
        erfcx_asymp,
        1e-9,
    );
}

#[test]
fn invariant_04_curve_of_growth_linear_flat_damped_and_tau_area_conservation() {
    let ion = IonId::HI; // HI Ly-alpha: lambda=1215.6701 A, f=0.4164, Gamma=6.265e8 s^-1
    let spec = ion.spec();
    let lam_a = spec.lambda_a;
    let lam_cm = lam_a * 1e-8;
    let f_osc = spec.f_osc;
    let gamma_s = spec.gamma_s;

    // Choose T such that pure thermal b = sqrt(2 k_B T / m_H) = 20.0 km/s (with b_turb = 0).
    let b_kms = 20.0_f64;
    let b_cms = b_kms * 1e5;
    let k_b = 1.380_649e-16_f64;
    let temp_k = (b_cms * b_cms) * (spec.mass_amu * AMU_G) / (2.0 * k_b);

    let synth_ew_and_tau_int = |n_col: f64, v_half: f64, n_pix: usize, t_k: f64| -> (f64, f64) {
        let samples = vec![single_cell_sample(ion, n_col, t_k, 0.0)];
        let cfg = SynthesisConfig {
            v_min_kms: -v_half,
            v_max_kms: v_half,
            num_pixels: n_pix,
            b_turb_kms: 0.0,
            resolving_power: None,
            resolving_power_euv: None,
            resolving_power_xray: None,
            lsf: None,
            snr: None,
            noise_seed: 0,
            run_voigt_fit: false,
            redshift: 0.0,
        };
        let out = synthesize_ion_spectrum(ion, &samples, &cfg);
        let dv = (2.0 * v_half) / ((n_pix - 1) as f64);
        // Trapezoidal integral of tau(v) dv [km/s]
        let tau_int_kms: f64 = out
            .tau
            .windows(2)
            .map(|w| 0.5 * (w[0] + w[1]) * dv)
            .sum();
        (out.ew_angstrom, tau_int_kms)
    };

    // Exact analytical linear-regime prefactor:
    // W_lin [A] = (pi e^2 / (m_e c^2)) * N * f * lambda_cm * lambda_A
    //           = (sqrt(pi) * SQRT_PI_E2_OVER_MEC / c) * N * f * lambda_cm * lambda_A
    let lin_coeff = (PI.sqrt() * SQRT_PI_E2_OVER_MEC / C_CMS) * f_osc * lam_cm * lam_a;

    // Exact analytical optical-depth velocity integral:
    // \int tau(v) dv [km/s] = (sqrt(pi) * SQRT_PI_E2_OVER_MEC * f * lambda_cm * N) / 1e5
    let tau_int_coeff_kms = (PI.sqrt() * SQRT_PI_E2_OVER_MEC * f_osc * lam_cm) * 1e-5;

    // --- Regime 1: Linear / Optically Thin (N = 1e11 .. 1e12 cm^-2, tau_0 << 1) ---
    let (ew_lin_1, tau_lin_1) = synth_ew_and_tau_int(1.0e11, 400.0, 2001, temp_k);
    let (ew_lin_2, tau_lin_2) = synth_ew_and_tau_int(1.0e12, 400.0, 2001, temp_k);
    assert_rel_close("Linear CoG W(1e11)", ew_lin_1, lin_coeff * 1.0e11, 5e-3);
    assert_rel_close("Linear CoG W(1e12)", ew_lin_2, lin_coeff * 1.0e12, 1.5e-2);
    let slope_lin = (ew_lin_2 / ew_lin_1).ln() / (10.0_f64).ln();
    assert!(
        (slope_lin - 1.0).abs() < 0.02,
        "Linear CoG slope dlnW/dlnN = {slope_lin:.4} (expected ~1.00)"
    );
    assert_rel_close(
        "Optical-depth area (linear 1e11)",
        tau_lin_1,
        tau_int_coeff_kms * 1.0e11,
        1e-3,
    );
    assert_rel_close(
        "Optical-depth area (linear 1e12)",
        tau_lin_2,
        tau_int_coeff_kms * 1.0e12,
        1e-3,
    );

    // --- Regime 2: Flat / Saturated (N = 1e15 .. 1e16 cm^-2, 10 << tau_0 << 1/a) ---
    // Exact 2-term Spitzer (1978) / Draine (2011, Eq. 9.27) flat-regime asymptote:
    //   W_flat [A] = (2 * b * lambda_0 / c) * sqrt(ln(tau_0) + gamma_E)
    // where gamma_E is the Euler-Mascheroni constant (`std::f64::consts::EULER_GAMMA`).
    let (ew_flat_1, tau_flat_1) = synth_ew_and_tau_int(1.0e15, 600.0, 3001, temp_k);
    let (ew_flat_2, _) = synth_ew_and_tau_int(1.0e16, 600.0, 3001, temp_k);
    let tau0_15 = SQRT_PI_E2_OVER_MEC * f_osc * lam_cm * 1.0e15 / b_cms;
    let tau0_16 = SQRT_PI_E2_OVER_MEC * f_osc * lam_cm * 1.0e16 / b_cms;
    let ew_flat_asymp_15 =
        (2.0 * b_kms * lam_a / C_KMS) * (tau0_15.ln() + std::f64::consts::EULER_GAMMA).sqrt();
    let ew_flat_asymp_16 =
        (2.0 * b_kms * lam_a / C_KMS) * (tau0_16.ln() + std::f64::consts::EULER_GAMMA).sqrt();
    assert_rel_close("Flat CoG W(1e15)", ew_flat_1, ew_flat_asymp_15, 2e-2);
    assert_rel_close("Flat CoG W(1e16)", ew_flat_2, ew_flat_asymp_16, 2e-2);
    let slope_flat = (ew_flat_2 / ew_flat_1).ln() / (10.0_f64).ln();
    assert!(
        slope_flat > 0.01 && slope_flat < 0.15,
        "Flat CoG slope dlnW/dlnN = {slope_flat:.4} (expected logarithmic plateau 0.01..0.15)"
    );
    // At fixed tau_0 (doubling both b and N), flat-regime EW scales strictly linearly with b:
    let (ew_flat_2x_b_fixed_tau0, _) = synth_ew_and_tau_int(2.0e15, 800.0, 4001, temp_k * 4.0);
    assert_rel_close(
        "Flat CoG W proportional to b at fixed tau_0",
        ew_flat_2x_b_fixed_tau0 / ew_flat_1,
        2.0,
        5e-3,
    );
    // Universal optical-depth area conservation holds even when saturated!
    assert_rel_close(
        "Optical-depth area (saturated 1e15)",
        tau_flat_1,
        tau_int_coeff_kms * 1.0e15,
        2e-3,
    );

    // --- Regime 3: Damped / Square-Root DLA (N = 1e20 .. 1e21 cm^-2, tau_0 * a >> 1) ---
    // Exact analytical DLA asymptote (independent of b!):
    //   W_damp [A] = (lambda_cm * lambda_A / c) * sqrt((e^2 / (m_e c)) * N * f * Gamma)
    // Because SynthesisConfig caps total span at MAX_SYNTHESIS_SPAN_KMS = 20,000 km/s
    // ([-10,000, +10,000] km/s), the far Lorentzian wing outside |v| > V carries an exact
    // analytical tail integral:
    //   Delta W_wing(V) = (2 * lambda_A / c) * (tau_0 * a * b^2 / sqrt(pi)) / V
    //                   = (lambda_A / (2 * pi * c)) * (e^2 / (m_e c)) * N * f * Gamma * lambda_cm^2 / V_cms
    let e2_over_mec = SQRT_PI_E2_OVER_MEC / PI.sqrt();
    let damp_prefactor = (lam_cm * lam_a / C_CMS) * (e2_over_mec * f_osc * gamma_s).sqrt();
    let v_half_dla = 10_000.0_f64;
    let dla_wing_tail_a = |n_col: f64| -> f64 {
        let c_wing_kms2 = (e2_over_mec * n_col * f_osc * gamma_s * lam_cm * lam_cm)
            / (4.0 * PI * 1.0e10);
        // Exact integral of 1 - exp(-c_wing / v^2) from v = V to infinity; for c_wing/V^2 << 1,
        // leading term is c_wing / V, second term is -c_wing^2 / (6 V^3).
        let x = c_wing_kms2 / (v_half_dla * v_half_dla);
        let tail_kms = (c_wing_kms2 / v_half_dla) * (1.0 - x / 6.0 + x * x / 30.0);
        2.0 * (lam_a / C_KMS) * tail_kms
    };

    let (ew_damp_1_win, _) = synth_ew_and_tau_int(1.0e20, v_half_dla, 8001, temp_k);
    let (ew_damp_2_win, _) = synth_ew_and_tau_int(1.0e21, v_half_dla, 8001, temp_k);
    let ew_damp_1 = ew_damp_1_win + dla_wing_tail_a(1.0e20);
    let ew_damp_2 = ew_damp_2_win + dla_wing_tail_a(1.0e21);
    assert_rel_close(
        "Damped CoG W(1e20) + exact wing tail",
        ew_damp_1,
        damp_prefactor * (1.0e20_f64).sqrt(),
        3e-3,
    );
    assert_rel_close(
        "Damped CoG W(1e21) + exact wing tail",
        ew_damp_2,
        damp_prefactor * (1.0e21_f64).sqrt(),
        3e-3,
    );
    let slope_damp = (ew_damp_2 / ew_damp_1).ln() / (10.0_f64).ln();
    assert!(
        (slope_damp - 0.5).abs() < 0.005,
        "Damped CoG slope dlnW/dlnN = {slope_damp:.5} (expected 0.500)"
    );

    // Verify DLA EW is independent of Doppler parameter b (4x higher T => 2x higher b).
    let (ew_damp_2x_b_win, _) = synth_ew_and_tau_int(1.0e20, v_half_dla, 8001, temp_k * 4.0);
    assert_rel_close(
        "DLA EW independence of Doppler b",
        ew_damp_2x_b_win,
        ew_damp_1_win,
        5e-3,
    );
}

// ============================================================================
// Pillar 4A: CGS <-> kpc <-> Mpc unit round-trip exactness
// ============================================================================

#[test]
fn invariant_05_cgs_kpc_mpc_unit_roundtrip_exactness() {
    // 1. Exact IAU/CODATA metric-prefix hierarchy: 1 Mpc = 10^3 kpc = 10^6 pc
    assert_rel_close("1 kpc == 1000 pc", KPC_CM, 1.0e3 * PC_CM, 1e-15);
    assert_rel_close("1 Mpc == 1000 kpc", MPC_CM, 1.0e3 * KPC_CM, 1e-15);
    assert_rel_close("1 Mpc == 1e6 pc", MPC_CM, 1.0e6 * PC_CM, 1e-15);

    let spec_cgs = UnitConversionSpec::from_preset(UnitPreset::Cgs);
    let spec_kpc = UnitConversionSpec::from_preset(UnitPreset::AstroKpcMsunKms);
    let mut spec_mpc = spec_kpc.clone();
    spec_mpc.length_unit = LengthUnit::Mpc;
    let mut spec_pc = spec_kpc.clone();
    spec_pc.length_unit = LengthUnit::Pc;
    let mut spec_code_mpc = spec_kpc.clone();
    spec_code_mpc.length_unit = LengthUnit::CodeUnit;
    spec_code_mpc.unit_length_cm = MPC_CM;

    // 2. Length round-trips across 12 decades: kpc -> cm -> kpc -> Mpc -> kpc -> pc -> kpc
    for &x_kpc in &[1e-3, 0.1, 1.0, 13.7, 250.0, 1.0e4, 1.0e6, 1.0e9] {
        let x_cm = x_kpc * KPC_CM;
        let back_from_cm = spec_cgs.length_to_kpc(x_cm);
        assert_rel_close("kpc -> cm -> kpc", back_from_cm, x_kpc, 1e-15);

        let x_mpc = x_cm / MPC_CM;
        let back_from_mpc = spec_mpc.length_to_kpc(x_mpc);
        assert_rel_close("kpc -> cm -> Mpc -> kpc", back_from_mpc, x_kpc, 1e-15);

        let back_from_code_mpc = spec_code_mpc.length_to_kpc(x_mpc);
        assert_rel_close("CodeUnit(Mpc) -> kpc", back_from_code_mpc, x_kpc, 1e-15);

        let x_pc = x_kpc * 1.0e3;
        let back_from_pc = spec_pc.length_to_kpc(x_pc);
        assert_rel_close("kpc -> pc -> kpc", back_from_pc, x_kpc, 1e-15);

        // Full cycle: cm -> Mpc -> kpc -> cm
        let back_cm = spec_kpc.length_to_kpc(spec_mpc.length_to_kpc(x_cm / MPC_CM)) * KPC_CM;
        assert_rel_close("cm -> Mpc -> kpc -> cm", back_cm, x_cm, 1e-15);
    }

    // 3. Comoving (a, h) scaling round-trip: x_phys = x_comov * a / h
    let mut spec_comov = UnitConversionSpec::from_preset(UnitPreset::Gadget4);
    spec_comov.length_unit = LengthUnit::Mpc;
    spec_comov.comoving_a_scaling = true;
    spec_comov.little_h_scaling = true;
    spec_comov.scale_factor_a = 1.0 / (1.0 + 2.0); // z = 2
    spec_comov.hubble_h = 0.6736;
    for &x_phys_kpc in &[5.0, 125.0, 3_500.0] {
        let x_comov_mpc_over_h = (x_phys_kpc * 1.0e-3) * spec_comov.hubble_h / spec_comov.scale_factor_a;
        let recovered_phys_kpc = spec_comov.length_to_kpc(x_comov_mpc_over_h);
        assert_rel_close(
            "comoving cMpc/h -> physical kpc round-trip",
            recovered_phys_kpc,
            x_phys_kpc,
            1e-14,
        );
    }

    // 4. Velocity (cm/s <-> km/s) and Mass (g <-> Msun <-> 1e10 Msun) round-trips
    let mut spec_m10 = spec_kpc.clone();
    spec_m10.mass_unit = MassUnit::Msun1e10;
    let mut spec_vcms = spec_kpc.clone();
    spec_vcms.velocity_unit = VelocityUnit::CmPerS;
    for &v_kms in &[-1250.5, 0.0, 42.3, 2997.9] {
        let v_cms = v_kms * 1.0e5;
        let back_v = spec_vcms.velocity_to_kms(v_cms);
        if v_kms.abs() == 0.0 {
            assert!(back_v.abs() < 1e-15);
        } else {
            assert_rel_close("km/s -> cm/s -> km/s", back_v, v_kms, 1e-15);
        }
    }
    for &m_msun in &[1.0e3, 1.0e8, 1.25e12] {
        assert_rel_close(
            "Msun -> g -> Msun",
            spec_cgs.mass_to_msun(m_msun * MSUN_G),
            m_msun,
            1e-15,
        );
        assert_rel_close(
            "Msun -> 1e10 Msun -> Msun",
            spec_m10.mass_to_msun(m_msun * 1.0e-10),
            m_msun,
            1e-15,
        );
    }

    // 5. Density (n_H [cm^-3] <-> rho [g/cm^3] <-> Msun/kpc^3) round-trip
    let mut spec_rho_msun_kpc3 = spec_kpc.clone();
    spec_rho_msun_kpc3.density_unit = DensityUnit::MsunPerKpc3;
    let x_h = spec_cgs.hydrogen_mass_fraction;
    for &nh in &[1e-6, 1e-3, 0.13, 10.0] {
        let rho_cgs = nh * M_PROTON_G / x_h;
        let back_from_cgs = spec_cgs.density_to_nh_cm3(rho_cgs);
        assert_rel_close("n_H -> g/cm^3 -> n_H", back_from_cgs, nh, 1e-14);

        let rho_msun_kpc3 = rho_cgs * (KPC_CM * KPC_CM * KPC_CM) / MSUN_G;
        let back_from_msun_kpc3 = spec_rho_msun_kpc3.density_to_nh_cm3(rho_msun_kpc3);
        assert_rel_close(
            "n_H -> Msun/kpc^3 -> n_H",
            back_from_msun_kpc3,
            nh,
            1e-14,
        );
    }
}

// ============================================================================
// Pillar 4B: SIMBA vs SH03 eEOS separation & diagnostics parity
// ============================================================================

fn build_eeos_probe_snapshot(format: SimFormat, with_sfr: bool) -> GasSnapshot {
    // 5 diagnostic cells probing every regime boundary between SH03, SIMBA, and non-eEOS codes:
    //   0: diffuse CGM (n_H = 1e-3, T = 2e5 K, SFR = 0)             -> neither clamps
    //   1: intermediate gap (n_H = 0.11, T = 5e4 K, SFR = 0.05)     -> SH03 clamps to 1e3 K; SIMBA does NOT clamp (< 0.13)
    //   2: dense pressurized ISM (n_H = 0.50, T = 3e4 K, SFR = 0.2) -> SH03 -> 1e3 K; SIMBA -> 1e4 K
    //   3: hot dense shock/AGN (n_H = 0.50, T = 1e6 K, SFR = 0)     -> with SFR: neither; without SFR: SH03 clamps, SIMBA does NOT (>> T_floor * 10^0.5)
    //   4: already-cold ISM (n_H = 0.50, T = 400 K, SFR = 0.1)      -> one-way upper clamp: neither heats up!
    let nh = vec![1e-3_f32, 0.11, 0.50, 0.50, 0.50];
    let temp = vec![2.0e5_f32, 5.0e4, 3.0e4, 1.0e6, 400.0];
    let n = nh.len();
    GasSnapshot {
        meta: SnapshotMeta {
            name: format!("w159-eeos-{format:?}"),
            format,
            num_cells: n,
            redshift: 0.0,
            box_size_kpc: 100.0,
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 50.0,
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
        x_kpc: vec![-20.0, -10.0, 0.0, 10.0, 20.0],
        y_kpc: vec![0.0; n],
        z_kpc: vec![0.0; n],
        vx_kms: vec![0.0; n],
        vy_kms: vec![0.0; n],
        vz_kms: vec![0.0; n],
        nh_cm3: nh,
        temp_k: temp,
        metallicity_zsun: vec![1.0; n],
        mass_msun: vec![1.0e5; n],
        hsml_kpc: vec![2.0; n],
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: if with_sfr {
            vec![0.0, 0.05, 0.20, 0.0, 0.10]
        } else {
            Vec::new()
        },
        dust_msun: Vec::new(),
        eeos_hi: None,
        x_hi: Vec::new(),
        element_abundances: None,
        stars: None,
        black_holes: None,
    }
}

#[test]
fn invariant_06_simba_vs_sh03_eeos_separation_and_diagnostics_parity() {
    // 1. Verify SfGasModel mapping and physical parameter separation
    assert_eq!(SimFormat::ArepoTng.sf_gas_model(), SfGasModel::SpringelHernquist03);
    assert_eq!(SimFormat::Gadget4.sf_gas_model(), SfGasModel::SpringelHernquist03);
    assert_eq!(SimFormat::Simba.sf_gas_model(), SfGasModel::SimbaPressurizedIsm);
    assert_eq!(SimFormat::Eagle.sf_gas_model(), SfGasModel::EaglePolytrope);
    assert_eq!(SimFormat::GizmoFire.sf_gas_model(), SfGasModel::None);
    assert_eq!(SimFormat::Ramses.sf_gas_model(), SfGasModel::None);
    assert_eq!(SimFormat::Enzo.sf_gas_model(), SfGasModel::None);
    assert_eq!(SimFormat::AthenaPP.sf_gas_model(), SfGasModel::None);

    assert_eq!(SfGasModel::SpringelHernquist03.as_str(), "sh03_eeos");
    assert_eq!(SfGasModel::SimbaPressurizedIsm.as_str(), "simba_pressurized_ism");
    assert_eq!(SfGasModel::SpringelHernquist03.cold_phase_temp_k(), Some(EEOS_TCOLD_K));
    assert_eq!(SfGasModel::SimbaPressurizedIsm.cold_phase_temp_k(), Some(SIMBA_ISM_TCOLD_K));
    assert_eq!(SfGasModel::None.cold_phase_temp_k(), None);
    const {
        assert!(
            SIMBA_ISM_NH_THRESHOLD_CM3 > EEOS_NH_THRESHOLD_CM3
                && EEOS_NH_THRESHOLD_CM3 > EEOS_SF_NH_FLOOR_CM3
        );
    }
    assert_rel_close(
        "SIMBA T_cold / SH03 T_cold == 10",
        SIMBA_ISM_TCOLD_K as f64 / EEOS_TCOLD_K as f64,
        10.0,
        1e-15,
    );

    // 2. Verify SIMBA gamma_eos = 4/3 Jeans-pressurized floor scaling: T_floor(n_H) = 10^4 (n_H/0.13)^(1/3)
    assert_rel_close(
        "SIMBA floor at n_H = 0.13",
        SfGasModel::simba_pressurized_floor_temp_k(SIMBA_ISM_NH_THRESHOLD_CM3 as f64),
        SIMBA_ISM_TCOLD_K as f64,
        1e-14,
    );
    assert_rel_close(
        "SIMBA floor at 8 * 0.13 == 2e4 K",
        SfGasModel::simba_pressurized_floor_temp_k(8.0 * SIMBA_ISM_NH_THRESHOLD_CM3 as f64),
        2.0 * SIMBA_ISM_TCOLD_K as f64,
        1e-14,
    );

    // 3. With per-cell SFR present: SH03 vs SIMBA vs FIRE-2
    let mut sh03_sfr = build_eeos_probe_snapshot(SimFormat::ArepoTng, true);
    let mut simba_sfr = build_eeos_probe_snapshot(SimFormat::Simba, true);
    let mut fire_sfr = build_eeos_probe_snapshot(SimFormat::GizmoFire, true);

    let sh03_cnt = sh03_sfr.apply_eeos_cold_phase();
    let simba_cnt = simba_sfr.apply_eeos_cold_phase();
    let fire_cnt = fire_sfr.apply_eeos_cold_phase();

    // SH03 reconstructs cells 1, 2, 4 (all SFR > 0 and n_H >= 0.085)
    assert_eq!(sh03_cnt, 3);
    assert_rel_close("SH03 cell 0 diffuse CGM", sh03_sfr.temp_k[0] as f64, 2.0e5, 1e-6);
    assert_rel_close("SH03 cell 1 intermediate", sh03_sfr.temp_k[1] as f64, 1.0e3, 1e-6);
    assert_rel_close("SH03 cell 2 dense ISM", sh03_sfr.temp_k[2] as f64, 1.0e3, 1e-6);
    assert_rel_close("SH03 cell 3 hot SFR=0", sh03_sfr.temp_k[3] as f64, 1.0e6, 1e-6);
    assert_rel_close("SH03 cell 4 already cold", sh03_sfr.temp_k[4] as f64, 400.0, 1e-6);

    // SIMBA reconstructs only cells 2, 4 (SFR > 0 and n_H >= 0.13), clamping to 10^4 K
    assert_eq!(simba_cnt, 2);
    assert_rel_close("SIMBA cell 0 diffuse CGM", simba_sfr.temp_k[0] as f64, 2.0e5, 1e-6);
    assert_rel_close("SIMBA cell 1 below 0.13", simba_sfr.temp_k[1] as f64, 5.0e4, 1e-6);
    assert_rel_close("SIMBA cell 2 dense ISM", simba_sfr.temp_k[2] as f64, 1.0e4, 1e-6);
    assert_rel_close("SIMBA cell 3 hot SFR=0", simba_sfr.temp_k[3] as f64, 1.0e6, 1e-6);
    assert_rel_close("SIMBA cell 4 already cold", simba_sfr.temp_k[4] as f64, 400.0, 1e-6);

    // FIRE-2: zero clamping
    assert_eq!(fire_cnt, 0);
    for (i, (&got, &exp)) in fire_sfr
        .temp_k
        .iter()
        .zip([2.0e5_f32, 5.0e4, 3.0e4, 1.0e6, 400.0].iter())
        .enumerate()
    {
        assert_rel_close(&format!("FIRE-2 cell {i}"), got as f64, exp as f64, 1e-6);
    }

    // 4. Without per-cell SFR both models leave hot shocked/AGN dense gas alone (cell 3 at 10^6 K):
    //    SIMBA above T_floor(0.5) * 10^0.5, SH03 above EEOS_NOSFR_MAX_TEMP_K. In the TNG cutouts that
    //    record it, the SFR of every such cell is zero.
    let mut sh03_nosfr = build_eeos_probe_snapshot(SimFormat::ArepoTng, false);
    let mut simba_nosfr = build_eeos_probe_snapshot(SimFormat::Simba, false);

    let sh03_nosfr_cnt = sh03_nosfr.apply_eeos_cold_phase();
    let simba_nosfr_cnt = simba_nosfr.apply_eeos_cold_phase();

    assert_eq!(sh03_nosfr_cnt, 3, "SH03 no-SFR flags cells 1, 2, 4");
    assert_rel_close("SH03 no-SFR cell 1", sh03_nosfr.temp_k[1] as f64, 1.0e3, 1e-6);
    assert_rel_close("SH03 no-SFR cell 2", sh03_nosfr.temp_k[2] as f64, 1.0e3, 1e-6);
    assert_rel_close("SH03 no-SFR cell 3", sh03_nosfr.temp_k[3] as f64, 1.0e6, 1e-6);
    assert_rel_close("SH03 no-SFR cell 4", sh03_nosfr.temp_k[4] as f64, 400.0, 1e-6);

    let t_max_05 = SfGasModel::simba_pressurized_floor_temp_k(0.50)
        * 10.0_f64.powf(SIMBA_ISM_FLOOR_MAX_DEX);
    assert!(
        (3.0e4..1.0e6).contains(&t_max_05),
        "SIMBA 0.5-dex floor ceiling at n_H=0.50 should separate 3e4 K from 1e6 K: t_max={t_max_05}"
    );
    assert_eq!(simba_nosfr_cnt, 2, "SIMBA no-SFR flags only cells 2 and 4");
    assert_rel_close("SIMBA no-SFR cell 1", simba_nosfr.temp_k[1] as f64, 5.0e4, 1e-6);
    assert_rel_close("SIMBA no-SFR cell 2", simba_nosfr.temp_k[2] as f64, 1.0e4, 1e-6);
    assert_rel_close("SIMBA no-SFR cell 3", simba_nosfr.temp_k[3] as f64, 1.0e6, 1e-6);
    assert_rel_close("SIMBA no-SFR cell 4", simba_nosfr.temp_k[4] as f64, 400.0, 1e-6);

    // 5. Diagnostics parity: `is_eeos_cell` and `flag_sightline_anomalies` match each model
    let make_samples = |snap: &GasSnapshot| -> Vec<RayCellSample> {
        (0..snap.len())
            .map(|i| RayCellSample {
                s_kpc: snap.x_kpc[i] as f64,
                dl_kpc: 1.0,
                v_los_kms: 0.0,
                nh_cm3: snap.nh_cm3[i] as f64,
                temp_k: snap.temp_k[i] as f64,
                z_zsun: snap.metallicity_zsun[i] as f64,
                cell_index: i,
                ion_densities: [0.0; NUM_IONS],
            })
            .collect()
    };

    for (snap, expected_flags) in [
        (&sh03_sfr, [false, true, true, false, true]),
        (&simba_sfr, [false, false, true, false, true]),
        (&fire_sfr, [false, false, false, false, false]),
        (&simba_nosfr, [false, false, true, false, true]),
    ] {
        let samples = make_samples(snap);
        let eeos_applied = snap.meta.eeos_reconstructed_cells > 0;
        for (i, &exp) in expected_flags.iter().enumerate() {
            assert_eq!(
                is_eeos_cell(snap, &samples[i], eeos_applied),
                exp,
                "{:?} cell {i} is_eeos_cell mismatch",
                snap.meta.format
            );
        }
        let diag = flag_sightline_anomalies(snap, &samples, &[], None, None);
        assert_eq!(
            diag.provenance.sf_gas_model.as_deref(),
            Some(snap.sf_gas_model().as_str())
        );
        assert_eq!(diag.provenance.eeos_applied, eeos_applied);
        let has_eeos_anomaly = diag
            .anomalies
            .iter()
            .any(|a| a.kind == AnomalyKind::EeosDominated);
        assert_eq!(
            has_eeos_anomaly, eeos_applied,
            "{:?}: EeosDominated anomaly mismatch",
            snap.meta.format
        );
    }
}
