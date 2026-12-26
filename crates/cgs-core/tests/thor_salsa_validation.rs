//! Head-to-head physics verification benchmarks validating `cgs-core`'s atomic line
//! completeness, Voronoi line-of-sight column density integration, Voigt optical depth
//! profiles, and Curve-of-Growth (CoG) equivalent widths against analytic THOR/SALSA
//! (Nelson 2025, arXiv:2510.19904) reference solutions across CGM, ICM, IGM, and ISM regimes.

use cgs_core::io::temet_spectra::SALSA_LINES;
use cgs_core::ionization::{ion_number_density, NUM_IONS};
use cgs_core::linetools_toolkit::atomic_line_catalog;
use cgs_core::voigt::{AMU_G, SQRT_PI_E2_OVER_MEC};
use cgs_core::{
    absorption_path_length_dx, evaluate_voigt_transition_flux, faddeeva_voigt_h, lookup_line,
    synthesize_ion_spectrum, synthesize_ion_spectrum_scalar, GasSnapshot, IonId, RayCellSample,
    RaySpec, ScaleLinePreset, SimFormat, SnapshotMeta, SpatialIndex, SynthesisConfig,
};
use std::f64::consts::PI;

const C_LIGHT_KMS: f64 = 299_792.458;
const C_LIGHT_CMS: f64 = 2.997_924_58e10;
const K_B_CGS: f64 = 1.380_649e-16;
const E2_OVER_MEC_CGS: f64 = 0.026_540_141_6; // pi e^2 / (m_e c) [cm^2 Hz]
const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;

/// Analytic thermal + turbulent Doppler parameter `b = sqrt(2 k_B T / m + b_turb^2)` [km/s].
fn analytic_doppler_b_kms(temp_k: f64, mass_amu: f64, b_turb_kms: f64) -> f64 {
    let b_th_cms = (2.0 * K_B_CGS * temp_k / (mass_amu * AMU_G)).sqrt();
    let b_th_kms = b_th_cms * 1.0e-5;
    (b_th_kms * b_th_kms + b_turb_kms * b_turb_kms).sqrt()
}

/// Analytic SALSA Voigt optical depth `tau(v)` for a single homogeneous component:
///   tau(v) = (sqrt(pi) e^2 / (m_e c)) * (N * f * lambda_0 / b) * H(a, (v - v0) / (b (1 + v/c)))
/// where lambda_0 is in cm and b is in cm/s. The axis is linear in wavelength and H symmetric in frequency.
fn analytic_salsa_voigt_tau(
    v_kms: f64,
    v0_kms: f64,
    n_cm2: f64,
    b_kms: f64,
    lambda_a: f64,
    f_osc: f64,
    gamma_s: f64,
) -> (f64, f64, f64) {
    let lambda_cm = lambda_a * 1.0e-8;
    let b_cms = b_kms * 1.0e5;
    let tau0 = SQRT_PI_E2_OVER_MEC * f_osc * lambda_cm * n_cm2 / b_cms;
    let a = gamma_s * lambda_cm / (4.0 * PI * b_cms);
    let u = (v_kms - v0_kms) / (b_kms * (1.0 + v_kms / C_LIGHT_KMS));
    (tau0 * faddeeva_voigt_h(a, u), tau0, a)
}

/// Analytic linear (optically thin, tau_0 << 1) equivalent width [Angstrom]:
///   W_r = (pi e^2 / (m_e c^2)) * N * f * lambda_0^2
fn analytic_cog_linear_ew_a(n_cm2: f64, lambda_a: f64, f_osc: f64) -> f64 {
    let lambda_cm = lambda_a * 1.0e-8;
    let ew_cm = (E2_OVER_MEC_CGS / C_LIGHT_CMS) * n_cm2 * f_osc * lambda_cm * lambda_cm;
    ew_cm * 1.0e8
}

/// Analytic saturated flat-regime (logarithmic) equivalent width approximation [Angstrom]:
///   W_r ~= (2 * b * lambda_0 / c) * sqrt(ln(tau_0 / ln 2))
fn analytic_cog_flat_ew_a(tau0: f64, b_kms: f64, lambda_a: f64) -> f64 {
    (2.0 * b_kms * lambda_a / C_LIGHT_KMS) * (tau0 / 2.0_f64.ln()).ln().sqrt()
}

/// Analytic damping-wing (square-root, a * tau_0 >> 1) equivalent width [Angstrom]
/// (Spitzer 1978; Draine 2011 Eq. 9.27; Nelson 2025 SALSA):
///   W_r = (lambda_0^2 / c) * sqrt((e^2 / (m_e c)) * N * f * Gamma)
fn analytic_cog_damped_ew_a(n_cm2: f64, lambda_a: f64, f_osc: f64, gamma_s: f64) -> f64 {
    let lambda_cm = lambda_a * 1.0e-8;
    let e2_over_mec = E2_OVER_MEC_CGS / PI;
    let ew_cm = (lambda_cm * lambda_cm / C_LIGHT_CMS) * (e2_over_mec * n_cm2 * f_osc * gamma_s).sqrt();
    ew_cm * 1.0e8
}

/// Build a single-cell `RayCellSample` with an exact ion column density `n_ion_cm2`
/// spread over a 1 kpc path segment at velocity `v_los_kms` and temperature `temp_k`.
fn single_component_sample(
    ion: IonId,
    n_ion_cm2: f64,
    temp_k: f64,
    v_los_kms: f64,
) -> RayCellSample {
    let dl_kpc = 1.0;
    let mut ion_densities = [0.0_f64; NUM_IONS];
    ion_densities[ion.index()] = n_ion_cm2 / (dl_kpc * KPC_TO_CM);
    RayCellSample {
        s_kpc: 0.0,
        dl_kpc,
        v_los_kms,
        nh_cm3: 1.0e-3,
        temp_k,
        z_zsun: 1.0,
        cell_index: 0,
        ion_densities,
    }
}

/// Build a synthetic Cartesian grid `GasSnapshot` with uniform physical properties
/// (or a 2-zone piecewise split along z) for exact analytic Voronoi ray-integration checks.
fn build_cartesian_slab_snapshot(
    name: &str,
    nx: usize,
    ny: usize,
    nz: usize,
    half_box_kpc: f64,
    redshift: f64,
    zone_fn: impl Fn(f64, f64, f64) -> (f32, f32, f32, f32), // (nh, temp_k, z_zsun, vz_kms)
) -> GasSnapshot {
    let n = nx * ny * nz;
    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut vx_kms = vec![0.0_f32; n];
    let mut vy_kms = vec![0.0_f32; n];
    let mut vz_kms = Vec::with_capacity(n);
    let mut nh_cm3 = Vec::with_capacity(n);
    let mut temp_k = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);
    let dx = (2.0 * half_box_kpc) / (nx as f64);
    let dy = (2.0 * half_box_kpc) / (ny as f64);
    let dz = (2.0 * half_box_kpc) / (nz as f64);
    let cell_r = (dx.max(dy).max(dz) * 0.75) as f32;
    let hsml_kpc = vec![cell_r; n];
    let mass_msun = vec![1.0e5_f32; n];
    let x_hi = vec![0.0_f32; n]; // 0 -> CLOUDY equilibrium fallback

    for ix in 0..nx {
        let x = -half_box_kpc + (ix as f64 + 0.5) * dx;
        for iy in 0..ny {
            let y = -half_box_kpc + (iy as f64 + 0.5) * dy;
            for iz in 0..nz {
                let z = -half_box_kpc + (iz as f64 + 0.5) * dz;
                let (nh, t, z_sun, vz) = zone_fn(x, y, z);
                x_kpc.push(x as f32);
                y_kpc.push(y as f32);
                z_kpc.push(z as f32);
                vz_kms.push(vz);
                nh_cm3.push(nh);
                temp_k.push(t);
                metallicity_zsun.push(z_sun);
            }
        }
    }
    vx_kms.truncate(n);
    vy_kms.truncate(n);

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: name.to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift,
            box_size_kpc: 2.0 * half_box_kpc,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: half_box_kpc,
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
        x_hi,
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

/// Audit ICM X-ray lines and Cold-ISM UV/Optical lines across `LINE_ID_CATALOG`,
/// `ScaleLinePreset`, `ION_SPECS`, `SALSA_LINES`, and `linetools_toolkit::atomic_line_catalog()`.
#[test]
fn test_icm_xray_and_cold_ism_line_list_completeness_and_literature_accuracy() {
    // --- ICM X-ray resonance transitions (Verner et al. 1996 / AtomDB) ---
    let icm_expected = [
        ("OVII_21.6", 21.6019, 0.696, 3.31e12, Some(IonId::OVII)),
        ("OVIII_18.97", 18.9689, 0.416, 2.57e12, Some(IonId::OVIII)),
        ("FeXVII_15.01", 15.0140, 2.31, 2.28e13, Some(IonId::FeXVII)), // NIST ASD
        ("NeIX_13.45", 13.4471, 0.724, 8.87e12, None),
    ];

    let icm_preset_lines = ScaleLinePreset::Icm.lines();
    assert_eq!(icm_preset_lines.len(), icm_expected.len());
    assert_eq!(ScaleLinePreset::from_name("demo-icm"), Some(ScaleLinePreset::Icm));

    for (id, lam_ref, f_ref, gamma_ref, ion_opt) in icm_expected {
        let entry = lookup_line(id).unwrap_or_else(|| panic!("missing ICM X-ray line {id}"));
        assert_eq!(entry.band, "X-ray", "{id} must be classified as X-ray");
        assert!(
            (entry.lambda_rest_a - lam_ref).abs() < 1.0e-3,
            "{id} lambda_rest_a={} expected {lam_ref}",
            entry.lambda_rest_a
        );
        assert!(
            ((entry.f_osc - f_ref) / f_ref).abs() < 1.0e-3,
            "{id} f_osc={} expected {f_ref}",
            entry.f_osc
        );
        assert!(
            ((entry.gamma_s - gamma_ref) / gamma_ref).abs() < 1.0e-2,
            "{id} gamma_s={:e} expected {gamma_ref:e}",
            entry.gamma_s
        );
        assert!(
            icm_preset_lines.iter().any(|l| l.id == id),
            "{id} must be included in ScaleLinePreset::Icm"
        );
        if let Some(ion) = ion_opt {
            let spec = ion.spec();
            assert!((spec.lambda_a - lam_ref).abs() < 1.0e-3);
            assert!(((spec.f_osc - f_ref) / f_ref).abs() < 1.0e-3);
            assert_eq!(spec.band(), "X-ray");
        }
    }

    // --- Cold-ISM UV & Optical resonance transitions (Morton 2003, ApJS 149, 205) ---
    let ism_expected = [
        ("OI_1302", "OI_1302", "OI 1302", 1302.1685, 0.0480, Some(IonId::OI)),
        ("CII_1335", "CII_1334", "CII 1334", 1334.5323, 0.1278, Some(IonId::CII)),
        ("SiII_1260", "SiII_1260", "SiII 1260", 1260.4221, 1.1800, Some(IonId::SiII)),
        ("FeII_2600", "FeII_2600", "FeII 2600", 2600.1729, 0.2394, Some(IonId::FeII)),
        ("MgII_2796", "MgII_2796", "MgII 2796", 2796.3543, 0.6155, Some(IonId::MgII)),
        ("MgII_2803", "MgII_2803", "MgII 2803", 2803.5315, 0.3058, None),
        ("NaI_5892", "NaI_5891", "NaI 5891", 5891.5833, 0.6405, None),
        ("NaI_5898", "NaI_5897", "NaI 5897", 5897.5581, 0.3199, None),
    ];

    let ism_preset_lines = ScaleLinePreset::Ism.lines();
    assert_eq!(ism_preset_lines.len(), ism_expected.len());
    assert_eq!(ScaleLinePreset::from_name("demo-ism"), Some(ScaleLinePreset::Ism));
    let lt_catalog = atomic_line_catalog();

    for (cat_id, salsa_name, lt_id, lam_ref, f_ref, ion_opt) in ism_expected {
        // 1. voigt_fit::LINE_ID_CATALOG
        let entry = lookup_line(cat_id).unwrap_or_else(|| panic!("missing ISM line {cat_id}"));
        assert!(
            (entry.lambda_rest_a - lam_ref).abs() < 1.0e-3,
            "{cat_id} lambda_rest_a={} expected {lam_ref}",
            entry.lambda_rest_a
        );
        assert!(
            ((entry.f_osc - f_ref) / f_ref).abs() < 2.0e-3,
            "{cat_id} f_osc={} expected {f_ref}",
            entry.f_osc
        );
        assert!(
            ism_preset_lines.iter().any(|l| l.id == cat_id),
            "{cat_id} must be included in ScaleLinePreset::Ism"
        );

        // 2. SALSA_LINES (temet/SALSA catalog)
        let salsa = SALSA_LINES
            .iter()
            .find(|l| l.line_name == salsa_name)
            .unwrap_or_else(|| panic!("missing SALSA line {salsa_name}"));
        assert!(
            (salsa.lambda0_a - lam_ref).abs() < 1.5e-3,
            "SALSA {salsa_name} lambda0_a={} expected {lam_ref}",
            salsa.lambda0_a
        );
        assert!(
            ((salsa.f_osc - f_ref) / f_ref).abs() < 2.0e-3,
            "SALSA {salsa_name} f_osc={} expected {f_ref}",
            salsa.f_osc
        );

        // 3. linetools_toolkit::atomic_line_catalog()
        let lt = lt_catalog
            .iter()
            .find(|l| l.id == lt_id)
            .unwrap_or_else(|| panic!("missing linetools line {lt_id}"));
        assert!(
            (lt.lambda_rest_a - lam_ref).abs() < 1.0e-3,
            "linetools {lt_id} lambda_rest_a={} expected {lam_ref}",
            lt.lambda_rest_a
        );
        assert!(
            ((lt.f_osc - f_ref) / f_ref).abs() < 2.0e-3,
            "linetools {lt_id} f_osc={} expected {f_ref}",
            lt.f_osc
        );

        // 4. ionization::ION_SPECS (when part of the 16-ion CLOUDY table)
        if let Some(ion) = ion_opt {
            let spec = ion.spec();
            assert!((spec.lambda_a - lam_ref).abs() < 1.0e-4);
            assert!(((spec.f_osc - f_ref) / f_ref).abs() < 1.0e-4);
        }
    }

    // Verify 2:1 doublet oscillator strength ratios for Mg II and Na I D
    let mg_blue = lookup_line("MgII_2796").unwrap();
    let mg_red = lookup_line("MgII_2803").unwrap();
    let mg_ratio = mg_blue.f_osc / mg_red.f_osc;
    assert!(
        (mg_ratio - 2.0).abs() < 0.02,
        "Mg II doublet f_2796/f_2803 = {mg_ratio:.4}, expected ~2.0"
    );

    let na_blue = lookup_line("NaI_5892").unwrap();
    let na_red = lookup_line("NaI_5898").unwrap();
    let na_ratio = na_blue.f_osc / na_red.f_osc;
    assert!(
        (na_ratio - 2.0).abs() < 0.01,
        "Na I D doublet f_5892/f_5898 = {na_ratio:.4}, expected ~2.0"
    );

    // Every ScaleLinePreset entry must resolve cleanly
    for preset in ScaleLinePreset::ALL {
        assert_eq!(preset.lines().len(), preset.line_ids().len());
        assert!(!preset.ion_ids().is_empty());
        assert_eq!(ScaleLinePreset::from_name(preset.id()), Some(preset));
    }
}

/// Validate exact SALSA Voronoi bisector line-of-sight column density integration
/// against closed-form analytic integrals across CGM, ICM, IGM, and ISM regimes,
/// plus a two-zone piecewise cold-ISM + warm-CGM slab.
#[test]
fn test_salsa_voronoi_los_column_density_analytic_uniform_and_piecewise() {
    let regimes = [
        ("CGM", 1.0e-4_f32, 3.0e5_f32, 0.3_f32, 0.0_f64, 100.0_f64, IonId::OVI),
        ("ICM", 1.0e-3_f32, 3.0e6_f32, 0.4_f32, 0.0_f64, 400.0_f64, IonId::OVII),
        ("IGM", 1.0e-5_f32, 2.0e4_f32, 0.05_f32, 2.0_f64, 1000.0_f64, IonId::HI),
        ("ISM", 1.0_f32, 1.5e3_f32, 1.0_f32, 0.0_f64, 1.0_f64, IonId::CII),
    ];

    for (label, nh, temp_k, z_sun, redshift, half_box_kpc, ion) in regimes {
        let snap = build_cartesian_slab_snapshot(
            label,
            4,
            4,
            8,
            half_box_kpc,
            redshift,
            |_x, _y, _z| (nh, temp_k, z_sun, 25.0),
        );
        let index = SpatialIndex::build(&snap);
        let ray_len_kpc = 1.6 * half_box_kpc;
        let spec = RaySpec {
            origin_kpc: [0.0, 0.0, -0.8 * half_box_kpc],
            direction: [0.0, 0.0, 1.0],
            length_kpc: ray_len_kpc,
            step_kpc: None, // Exact SALSA Voronoi bisector stepping
            num_samples: None,
            redshift: Some(redshift),
            hubble_flow: false,
        };
        let res = index.cast_ray(&snap, &spec);

        // Exact path length conservation
        let dl_sum: f64 = res.samples.iter().map(|s| s.dl_kpc).sum();
        assert!(
            ((dl_sum - ray_len_kpc) / ray_len_kpc).abs() < 1.0e-6,
            "{label}: sum(dl)={dl_sum} vs L={ray_len_kpc}"
        );

        // Exact analytic column density N_ion = n_ion(nH, T, Z, z) * L * KPC_TO_CM
        let n_ion_analytic =
            ion_number_density(ion, nh as f64, temp_k as f64, z_sun as f64, redshift);
        let col_analytic = n_ion_analytic * ray_len_kpc * KPC_TO_CM;
        let col_measured = res.column_densities_cm2[ion.index()];
        assert!(
            col_analytic > 0.0,
            "{label}: analytic column density must be positive for {:?}",
            ion
        );
        let rel_err = (col_measured - col_analytic).abs() / col_analytic;
        assert!(
            rel_err < 1.0e-4,
            "{label} ({:?}): N_measured={col_measured:e} vs N_analytic={col_analytic:e} (rel_err={rel_err:e})",
            ion
        );
    }

    // Two-zone piecewise Voronoi slab: z < 0 is cold ISM (T=1e3 K, nH=0.5), z >= 0 is warm CGM (T=3e5 K, nH=1e-4)
    let half_box = 20.0_f64;
    let snap_2z = build_cartesian_slab_snapshot(
        "two_zone_ism_cgm",
        4,
        4,
        8,
        half_box,
        0.0,
        |_x, _y, z| {
            if z < 0.0 {
                (0.5_f32, 1.0e3_f32, 1.0_f32, -40.0_f32)
            } else {
                (1.0e-4_f32, 3.0e5_f32, 0.3_f32, 60.0_f32)
            }
        },
    );
    let idx_2z = SpatialIndex::build(&snap_2z);
    let l1 = 12.0_f64; // z in [-12, 0]
    let l2 = 16.0_f64; // z in [0, +16]
    let res_2z = idx_2z.cast_ray(
        &snap_2z,
        &RaySpec {
            origin_kpc: [0.0, 0.0, -l1],
            direction: [0.0, 0.0, 1.0],
            length_kpc: l1 + l2,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        },
    );

    for ion in [IonId::OI, IonId::CII, IonId::MgII, IonId::OVI] {
        let n1 = ion_number_density(ion, 0.5, 1.0e3, 1.0, 0.0);
        let n2 = ion_number_density(ion, 1.0e-4, 3.0e5, 0.3, 0.0);
        let col_expected = (n1 * l1 + n2 * l2) * KPC_TO_CM;
        let col_got = res_2z.column_densities_cm2[ion.index()];
        let rel_err = (col_got - col_expected).abs() / col_expected.max(1e-30);
        assert!(
            rel_err < 1.0e-3,
            "two-zone {:?}: got={col_got:e} expected={col_expected:e} rel_err={rel_err:e}",
            ion
        );
    }
}

/// Validate `cgs-core` Voigt optical depth profiles `tau(v)` and integrated optical depth
/// conservation `\int tau(v) dv = (pi e^2 / m_e c) N f lambda_0` against exact analytic SALSA
/// profiles across CGM, ICM (high damping parameter `a`), IGM, and Cold-ISM regimes.
#[test]
fn test_salsa_voigt_optical_depth_profile_and_integral_conservation_all_regimes() {
    struct RegimeCase {
        name: &'static str,
        ion: IonId,
        log10_n: f64,
        temp_k: f64,
        b_turb_kms: f64,
        v0_kms: f64,
        v_span_kms: f64,
        num_pixels: usize,
    }

    let cases = [
        RegimeCase {
            name: "CGM O VI 1032",
            ion: IonId::OVI,
            log10_n: 14.2,
            temp_k: 3.0e5,
            b_turb_kms: 12.0,
            v0_kms: -35.0,
            v_span_kms: 400.0,
            num_pixels: 2001,
        },
        RegimeCase {
            name: "CGM C IV 1548",
            ion: IonId::CIV,
            log10_n: 13.8,
            temp_k: 1.0e5,
            b_turb_kms: 10.0,
            v0_kms: 42.5,
            v_span_kms: 400.0,
            num_pixels: 2001,
        },
        RegimeCase {
            name: "ICM O VII 21.602 (X-ray)",
            ion: IonId::OVII,
            log10_n: 15.8,
            temp_k: 2.0e6,
            b_turb_kms: 60.0,
            v0_kms: 15.0,
            v_span_kms: 1200.0,
            num_pixels: 2401,
        },
        RegimeCase {
            name: "ICM Fe XVII 15.014 (X-ray large damping a)",
            ion: IonId::FeXVII,
            log10_n: 15.3,
            temp_k: 5.0e6,
            b_turb_kms: 80.0,
            v0_kms: -20.0,
            v_span_kms: 2000.0,
            num_pixels: 4001,
        },
        RegimeCase {
            name: "IGM H I 1215.67 (Lya forest)",
            ion: IonId::HI,
            log10_n: 13.3,
            temp_k: 2.0e4,
            b_turb_kms: 8.0,
            v0_kms: 10.0,
            v_span_kms: 400.0,
            num_pixels: 2001,
        },
        RegimeCase {
            name: "ISM C II 1334.53 (cold narrow)",
            ion: IonId::CII,
            log10_n: 13.6,
            temp_k: 500.0,
            b_turb_kms: 3.0,
            v0_kms: -12.0,
            v_span_kms: 120.0,
            num_pixels: 2401,
        },
        RegimeCase {
            name: "ISM Mg II 2796.35 (cold narrow)",
            ion: IonId::MgII,
            log10_n: 12.8,
            temp_k: 1.0e3,
            b_turb_kms: 4.0,
            v0_kms: 8.5,
            v_span_kms: 150.0,
            num_pixels: 2001,
        },
    ];

    for c in cases {
        let spec = c.ion.spec();
        let n_cm2 = 10.0_f64.powf(c.log10_n);
        let sample = single_component_sample(c.ion, n_cm2, c.temp_k, c.v0_kms);
        let cfg = SynthesisConfig {
            v_min_kms: -c.v_span_kms,
            v_max_kms: c.v_span_kms,
            num_pixels: c.num_pixels,
            b_turb_kms: c.b_turb_kms,
            resolving_power: None,
            lsf: None,
            redshift: 0.0,
            resolving_power_euv: None,
            resolving_power_xray: None,
            snr: None,
            noise_seed: 1,
            run_voigt_fit: false,
        };

        let sp_simd = synthesize_ion_spectrum(c.ion, std::slice::from_ref(&sample), &cfg);
        let sp_scalar = synthesize_ion_spectrum_scalar(c.ion, &[sample], &cfg);
        let b_kms = analytic_doppler_b_kms(c.temp_k, spec.mass_amu, c.b_turb_kms);

        // 1. SIMD 4-wide vs scalar exact agreement
        let max_simd_diff = sp_simd
            .tau
            .iter()
            .zip(sp_scalar.tau.iter())
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_simd_diff < 1.0e-12,
            "{}: SIMD vs scalar tau diff = {max_simd_diff:e}",
            c.name
        );

        // 2. Pixel-by-pixel comparison against analytic SALSA Voigt tau(v)
        let (_, tau0_ref, a_ref) = analytic_salsa_voigt_tau(
            c.v0_kms,
            c.v0_kms,
            n_cm2,
            b_kms,
            spec.lambda_a,
            spec.f_osc,
            spec.gamma_s,
        );
        let mut max_rel_tau_err = 0.0_f64;
        for (&v, &tau_got) in sp_simd.velocity_kms.iter().zip(sp_simd.tau.iter()) {
            let (tau_ref, _, _) = analytic_salsa_voigt_tau(
                v,
                c.v0_kms,
                n_cm2,
                b_kms,
                spec.lambda_a,
                spec.f_osc,
                spec.gamma_s,
            );
            max_rel_tau_err = max_rel_tau_err.max((tau_got - tau_ref).abs() / tau0_ref);
        }
        assert!(
            max_rel_tau_err < 1.0e-4,
            "{} (a={a_ref:.4e}): max |tau_cgs - tau_ref| / tau0 = {max_rel_tau_err:e}",
            c.name
        );

        // 3. Integrated optical depth conservation: \int tau(v) dv = (pi e^2 / m_e c) * N * f * lambda_0
        // (with v in cm/s, lambda_0 in cm -> convert dv from km/s to cm/s via 1e5).
        let dv_kms = (2.0 * c.v_span_kms) / ((c.num_pixels - 1) as f64);
        let n_pix = sp_simd.tau.len();
        let mut trap_sum = 0.5 * (sp_simd.tau[0] + sp_simd.tau[n_pix - 1]);
        for &t in &sp_simd.tau[1..n_pix - 1] {
            trap_sum += t;
        }
        let int_tau_cms = trap_sum * dv_kms * 1.0e5;
        // A line shifted to v0 is 1 + v0/c wider in wavelength.
        let expected_int_cms = E2_OVER_MEC_CGS * n_cm2 * spec.f_osc * (spec.lambda_a * 1.0e-8) * (1.0 + c.v0_kms / C_LIGHT_KMS);
        // Account for finite Lorentzian wing truncation outside [-v_span, +v_span] for off-center v0:
        // \int_{-\infty}^{-u_lo} H(a, u) du / sqrt(pi) + \int_{u_hi}^{+\infty} H(a, u) du / sqrt(pi)
        // ~= (a / pi) * (1 / u_lo + 1 / u_hi)
        let u_lo = (c.v_span_kms + c.v0_kms) / b_kms;
        let u_hi = (c.v_span_kms - c.v0_kms) / b_kms;
        let tail_frac = (a_ref / PI) * (1.0 / u_lo + 1.0 / u_hi);
        let int_rel_err = ((int_tau_cms / (1.0 - tail_frac)) - expected_int_cms).abs() / expected_int_cms;
        assert!(
            int_rel_err < 5.0e-3,
            "{}: integrated tau rel_err = {int_rel_err:e} (tail_frac={tail_frac:e})",
            c.name
        );
    }
}

/// Validate `cgs-core` Curve-of-Growth (CoG) equivalent width `W_r(N, b, Gamma)`
/// against analytic Spitzer (1978) / Draine (2011) / SALSA (Nelson 2025) limits across
/// the linear (optically thin), flat (saturated logarithmic), and square-root (damping-wing)
/// regimes, plus doublet equivalent-width ratios for Mg II 2796/2803 and Na I D 5892/5898.
#[test]
fn test_salsa_curve_of_growth_three_regimes_analytic_benchmark() {
    let make_cfg = |v_span: f64, n_pix: usize, b_turb: f64| SynthesisConfig {
        v_min_kms: -v_span,
        v_max_kms: v_span,
        num_pixels: n_pix,
        b_turb_kms: b_turb,
        resolving_power: None,
        lsf: None,
        redshift: 0.0,
        resolving_power_euv: None,
        resolving_power_xray: None,
        snr: None,
        noise_seed: 7,
        run_voigt_fit: false,
    };

    // --- Regime A: Linear (optically thin, tau_0 << 1) across CGM, ICM, IGM, ISM ---
    let linear_cases = [
        ("CGM O VI", IonId::OVI, 12.2, 3.0e5, 15.0),
        ("ICM O VII", IonId::OVII, 13.5, 2.0e6, 80.0),
        ("ICM Fe XVII", IonId::FeXVII, 13.0, 5.0e6, 100.0),
        ("IGM H I", IonId::HI, 11.8, 2.0e4, 10.0),
        ("ISM C II", IonId::CII, 11.8, 1.0e3, 6.0),
        ("ISM Mg II", IonId::MgII, 11.0, 1.0e3, 6.0),
    ];
    for (name, ion, log10_n, temp_k, b_turb) in linear_cases {
        let n_cm2 = 10.0_f64.powf(log10_n);
        let spec = ion.spec();
        let sample = single_component_sample(ion, n_cm2, temp_k, 0.0);
        let cfg = make_cfg(1500.0, 6001, b_turb);
        let sp = synthesize_ion_spectrum(ion, &[sample], &cfg);
        let ew_linear = analytic_cog_linear_ew_a(n_cm2, spec.lambda_a, spec.f_osc);
        let rel_err = (sp.ew_angstrom - ew_linear).abs() / ew_linear;
        assert!(
            rel_err < 0.02,
            "{name} linear CoG: W_cgs={:.6e} A vs W_analytic={:.6e} A (rel_err={rel_err:.4})",
            sp.ew_angstrom,
            ew_linear
        );
    }

    // --- Regime B: Flat / Saturated Logarithmic CoG (10 << tau_0 << 10^3, a * tau_0 << 1) ---
    {
        let ion = IonId::CIV;
        let spec = ion.spec();
        let temp_k = 1.0e5;
        let b_turb = 15.0;
        let b_kms = analytic_doppler_b_kms(temp_k, spec.mass_amu, b_turb);
        let n_cm2 = 10.0_f64.powf(15.6); // tau_0 ~ 145
        let (_, tau0, a) = analytic_salsa_voigt_tau(
            0.0,
            0.0,
            n_cm2,
            b_kms,
            spec.lambda_a,
            spec.f_osc,
            spec.gamma_s,
        );
        assert!(tau0 > 50.0 && tau0 < 500.0 && a * tau0 < 0.1);

        let sample = single_component_sample(ion, n_cm2, temp_k, 0.0);
        let cfg = make_cfg(400.0, 4001, b_turb);
        let sp = synthesize_ion_spectrum(ion, &[sample], &cfg);
        let ew_flat = analytic_cog_flat_ew_a(tau0, b_kms, spec.lambda_a);
        let rel_err = (sp.ew_angstrom - ew_flat).abs() / ew_flat;
        assert!(
            rel_err < 0.03,
            "C IV flat CoG (tau0={tau0:.1}): W_cgs={:.5} A vs W_flat={:.5} A (rel_err={rel_err:.4})",
            sp.ew_angstrom,
            ew_flat
        );
    }

    // --- Regime C: Square-Root / Damping-Wing CoG (a * tau_0 >> 1) ---
    // C1. Cold-ISM / CGM Damped Lyman-alpha (H I 1215.67, log N = 19.5; a * tau_0 > 200,
    //     and ±10,000 km/s = ±40.5 A captures > 98.5% of the Lorentzian damping wings).
    {
        let ion = IonId::HI;
        let spec = ion.spec();
        let n_cm2 = 10.0_f64.powf(19.5);
        let sample = single_component_sample(ion, n_cm2, 1.0e4, 0.0);
        let cfg = make_cfg(10_000.0, 8001, 10.0);
        let sp = synthesize_ion_spectrum(ion, &[sample], &cfg);
        let ew_damped =
            analytic_cog_damped_ew_a(n_cm2, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let rel_err = (sp.ew_angstrom - ew_damped).abs() / ew_damped;
        assert!(
            rel_err < 0.025,
            "H I DLA damping-wing CoG: W_cgs={:.4} A vs W_damped={:.4} A (rel_err={rel_err:.4})",
            sp.ew_angstrom,
            ew_damped
        );
    }

    // C2. ICM X-ray damping-wing regime (Fe XVII 15.014, Gamma = 2.28e13 s^-1, log N = 18.0;
    //     a * tau_0 > 200, and ±10,000 km/s = ±0.50 A captures > 98.5% of the Lorentzian wings).
    {
        let ion = IonId::FeXVII;
        let spec = ion.spec();
        let n_cm2 = 10.0_f64.powf(18.0);
        let sample = single_component_sample(ion, n_cm2, 3.0e6, 0.0);
        let cfg = make_cfg(10_000.0, 8001, 50.0);
        let sp = synthesize_ion_spectrum(ion, &[sample], &cfg);
        let ew_damped =
            analytic_cog_damped_ew_a(n_cm2, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let rel_err = (sp.ew_angstrom - ew_damped).abs() / ew_damped;
        assert!(
            rel_err < 0.03,
            "Fe XVII X-ray damping-wing CoG: W_cgs={:.5} A vs W_damped={:.5} A (rel_err={rel_err:.4})",
            sp.ew_angstrom,
            ew_damped
        );
    }

    // --- Monotonicity across 8 decades of column density ---
    let mut prev_ew = 0.0_f64;
    for log_n in [11.5, 12.5, 13.5, 14.5, 15.5, 17.0, 19.0] {
        let sample = single_component_sample(IonId::MgII, 10.0_f64.powf(log_n), 1.0e4, 0.0);
        let sp = synthesize_ion_spectrum(IonId::MgII, &[sample], &make_cfg(1000.0, 4001, 10.0));
        assert!(
            sp.ew_angstrom > prev_ew,
            "Mg II CoG must be strictly monotonic: logN={log_n}, ew={} <= prev={prev_ew}",
            sp.ew_angstrom
        );
        prev_ew = sp.ew_angstrom;
    }

    // --- Doublet Ratio Benchmark: Mg II 2796/2803 and Na I D 5892/5898 (2:1 thin -> ~1:1 saturated) ---
    let v_grid: Vec<f64> = (-1200..=1200).map(|i| (i as f64) * 0.25).collect();
    let dv = 0.25;
    for (blue_id, red_id, log_n_thin, log_n_sat) in [
        ("MgII_2796", "MgII_2803", 11.2, 14.5),
        ("NaI_5892", "NaI_5898", 10.8, 14.2),
    ] {
        let blue = lookup_line(blue_id).unwrap();
        let red = lookup_line(red_id).unwrap();

        let ew_for = |entry: &cgs_core::AtomicLineEntry, log_n: f64| -> f64 {
            let flux = evaluate_voigt_transition_flux(
                entry.lambda_rest_a,
                entry.f_osc,
                entry.gamma_s,
                &v_grid,
                &[(0.0, log_n, 12.0)],
                None,
            );
            let abs_v_kms: f64 = flux.iter().map(|&f| (1.0 - f) * dv).sum();
            abs_v_kms * entry.lambda_rest_a / C_LIGHT_KMS
        };

        let dr_thin = ew_for(blue, log_n_thin) / ew_for(red, log_n_thin);
        assert!(
            (dr_thin - 2.0).abs() < 0.04,
            "{blue_id}/{red_id} optically thin doublet ratio = {dr_thin:.4}, expected ~2.0"
        );

        let dr_sat = ew_for(blue, log_n_sat) / ew_for(red, log_n_sat);
        assert!(
            dr_sat > 1.0 && dr_sat < 1.25,
            "{blue_id}/{red_id} saturated doublet ratio = {dr_sat:.4}, expected in (1.0, 1.25)"
        );
    }
}

/// End-to-end multi-regime THOR/SALSA sightline benchmark across all four built-in
/// scale presets (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`), verifying Voronoi raycasting,
/// phase stratification, spectral synthesis, and cosmological absorption path length `dX`.
#[test]
fn test_multiregime_demo_snapshots_end_to_end_raycast_and_spectra() {
    let synth_cfg = SynthesisConfig {
        v_min_kms: -600.0,
        v_max_kms: 600.0,
        num_pixels: 601,
        b_turb_kms: 10.0,
        resolving_power: Some(20_000.0),
        lsf: None,
        redshift: 0.0,
        resolving_power_euv: Some(15_000.0),
        resolving_power_xray: Some(2_500.0),
        snr: None,
        noise_seed: 2025,
        run_voigt_fit: false,
    };

    // 1. CGM (`demo-cgm`)
    {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(4_000)).expect("demo-cgm");
        let idx = SpatialIndex::build(&snap);
        let rvir = snap.meta.rvir_kpc;
        let ray = idx.cast_ray(
            &snap,
            &RaySpec {
                origin_kpc: [0.15 * rvir, 0.0, -rvir],
                direction: [0.0, 0.0, 1.0],
                length_kpc: ScaleLinePreset::Cgm.sightline_length_kpc(rvir, snap.meta.box_size_kpc),
                step_kpc: None,
                num_samples: None,
                redshift: Some(snap.meta.redshift),
                hubble_flow: false,
            },
        );
        assert!(!ray.samples.is_empty());
        assert!(ray.column_densities_cm2[IonId::HI.index()] > 1.0e13);
        assert!(ray.column_densities_cm2[IonId::OVI.index()] > 1.0e11);
        for &ion in ScaleLinePreset::Cgm.ion_ids() {
            let sp = synthesize_ion_spectrum(ion, &ray.samples, &synth_cfg);
            assert!(sp.ew_angstrom.is_finite() && sp.ew_angstrom >= 0.0);
            assert!(sp.flux_true.iter().all(|f| f.is_finite() && *f >= 0.0 && *f <= 1.0001));
        }
    }

    // 2. ICM (`demo-icm`): hot X-ray ions (O VII, O VIII, Fe XVII) dominate over cold neutral O I
    {
        let snap = GasSnapshot::load_preset("demo-icm", Some(4_000)).expect("demo-icm");
        let idx = SpatialIndex::build(&snap);
        let rvir = snap.meta.rvir_kpc;
        let ray = idx.cast_ray(
            &snap,
            &RaySpec {
                origin_kpc: [0.1 * rvir, 0.0, -rvir],
                direction: [0.0, 0.0, 1.0],
                length_kpc: ScaleLinePreset::Icm.sightline_length_kpc(rvir, snap.meta.box_size_kpc),
                step_kpc: None,
                num_samples: None,
                redshift: Some(snap.meta.redshift),
                hubble_flow: false,
            },
        );
        assert!(!ray.samples.is_empty());
        let n_ovii = ray.column_densities_cm2[IonId::OVII.index()];
        let n_oviii = ray.column_densities_cm2[IonId::OVIII.index()];
        let n_fexvii = ray.column_densities_cm2[IonId::FeXVII.index()];
        let n_oi = ray.column_densities_cm2[IonId::OI.index()];
        // Hot TNG-Cluster ICM (T ~ 10^7-10^8 K): O VIII is strong (>10^14 cm^-2),
        // O VII is present in the cool core (>10^11 cm^-2), and Fe XVII is finite & positive.
        assert!(
            n_ovii > 1.0e11 && n_oviii > 1.0e14 && n_fexvii > 0.0,
            "ICM X-ray columns out of range: OVII={n_ovii:e}, OVIII={n_oviii:e}, FeXVII={n_fexvii:e}"
        );
        assert!(
            n_oviii > 100.0 * n_oi,
            "ICM O VIII ({n_oviii:e}) must dominate cold neutral O I ({n_oi:e})"
        );
        for &ion in ScaleLinePreset::Icm.ion_ids() {
            let sp = synthesize_ion_spectrum(ion, &ray.samples, &synth_cfg);
            assert_eq!(sp.band, "X-ray");
            assert!(sp.ew_angstrom.is_finite() && sp.ew_angstrom >= 0.0);
        }
    }

    // 3. Cold ISM (`demo-ism`): neutral/low UV ions dominate over hot X-ray Fe XVII
    {
        let snap = GasSnapshot::load_preset("demo-ism", Some(4_000)).expect("demo-ism");
        let idx = SpatialIndex::build(&snap);
        let half = 0.45 * snap.meta.box_size_kpc;
        let ray = idx.cast_ray(
            &snap,
            &RaySpec {
                origin_kpc: [0.0, 0.0, -half],
                direction: [0.0, 0.0, 1.0],
                length_kpc: 2.0 * half,
                step_kpc: None,
                num_samples: None,
                redshift: Some(snap.meta.redshift),
                hubble_flow: false,
            },
        );
        assert!(!ray.samples.is_empty());
        let n_hi = ray.column_densities_cm2[IonId::HI.index()];
        let n_cii = ray.column_densities_cm2[IonId::CII.index()];
        let n_fexvii = ray.column_densities_cm2[IonId::FeXVII.index()];
        assert!(
            n_hi > 1.0e18 && n_cii > 1.0e14,
            "ISM cold columns too low: HI={n_hi:e}, CII={n_cii:e}"
        );
        assert!(
            n_cii > 100.0 * n_fexvii,
            "ISM C II ({n_cii:e}) must dominate hot X-ray Fe XVII ({n_fexvii:e})"
        );
        for &ion in ScaleLinePreset::Ism.ion_ids() {
            let sp = synthesize_ion_spectrum(ion, &ray.samples, &synth_cfg);
            assert_eq!(sp.band, "UV");
            assert!(sp.ew_angstrom.is_finite() && sp.ew_angstrom >= 0.0);
        }
    }

    // 4. IGM / WHIM (`demo-igm`) + cosmological absorption path length dX
    {
        let snap = GasSnapshot::load_preset("demo-igm", Some(4_000)).expect("demo-igm");
        let idx = SpatialIndex::build(&snap);
        let half = 0.4 * snap.meta.box_size_kpc;
        let ray = idx.cast_ray(
            &snap,
            &RaySpec {
                origin_kpc: [0.0, 0.0, -half],
                direction: [0.0, 0.0, 1.0],
                length_kpc: 2.0 * half,
                step_kpc: None,
                num_samples: None,
                redshift: Some(snap.meta.redshift),
                hubble_flow: false,
            },
        );
        assert!(!ray.samples.is_empty());
        assert!(ray.column_densities_cm2[IonId::HI.index()] > 1.0e11);
        for &ion in ScaleLinePreset::Igm.ion_ids() {
            let sp = synthesize_ion_spectrum(ion, &ray.samples, &synth_cfg);
            assert!(sp.ew_angstrom.is_finite() && sp.ew_angstrom >= 0.0);
        }

        // Verify Planck 2018 cosmological absorption path length dX(0 -> 1) > 1.0 and additive
        let dx_01 = absorption_path_length_dx(cgs_core::cosmology::FlatLcdmCosmology::PLANCK18, 0.0, 1.0);
        let dx_005 = absorption_path_length_dx(cgs_core::cosmology::FlatLcdmCosmology::PLANCK18, 0.0, 0.5);
        let dx_051 = absorption_path_length_dx(cgs_core::cosmology::FlatLcdmCosmology::PLANCK18, 0.5, 1.0);
        assert!(
            dx_01 > 1.5 && dx_01 < 2.2,
            "dX(0->1) = {dx_01:.4} out of Planck18 range"
        );
        assert!(
            (dx_01 - (dx_005 + dx_051)).abs() < 1.0e-9,
            "dX must be strictly additive: {dx_01} vs {} + {}",
            dx_005,
            dx_051
        );
    }
}

#[test]
fn test_wave95c_asymmetric_off_center_voigt_tail_fraction() {
    // A61A-09: For an off-center damped Voigt profile at v0 != 0 inside [-v_span, +v_span],
    // the truncated Lorentzian wing integral is (a / pi) * (1 / u_lo + 1 / u_hi), NOT 2*a/(pi*u_min).
    let ion = IonId::FeXVII;
    let spec = ion.spec();
    let log_n = 16.0;
    let temp_k = 1.0e6;
    let b_turb = 10.0;
    let v_span = 600.0;
    let v0_kms = 420.0; // Strongly off-center: u_hi = 180/b, u_lo = 1020/b (5.7:1 wing asymmetry)
    let num_pixels = 8001;

    let b_kms = analytic_doppler_b_kms(temp_k, spec.mass_amu, b_turb);
    let a_ref = spec.gamma_s * (spec.lambda_a * 1.0e-8) / (4.0 * PI * b_kms * 1.0e5);
    let n_cm2 = 10.0_f64.powf(log_n);

    let sample = single_component_sample(ion, n_cm2, temp_k, v0_kms);
    let cfg = SynthesisConfig {
        v_min_kms: -v_span,
        v_max_kms: v_span,
        num_pixels,
        b_turb_kms: b_turb,
        resolving_power: None,
        lsf: None,
        redshift: 0.0,
        resolving_power_euv: None,
        resolving_power_xray: None,
        snr: None,
        noise_seed: 7,
        run_voigt_fit: false,
    };
    let sp = synthesize_ion_spectrum(ion, &[sample], &cfg);
    let dv_kms = (2.0 * v_span) / ((num_pixels - 1) as f64);
    let n_pix = sp.tau.len();
    let mut trap_sum = 0.5 * (sp.tau[0] + sp.tau[n_pix - 1]);
    for &t in &sp.tau[1..n_pix - 1] {
        trap_sum += t;
    }
    let int_tau_cms = trap_sum * dv_kms * 1.0e5;
    // A line shifted to v0 is 1 + v0/c wider in wavelength.
    let expected_int_cms = E2_OVER_MEC_CGS * n_cm2 * spec.f_osc * (spec.lambda_a * 1.0e-8) * (1.0 + v0_kms / C_LIGHT_KMS);

    let u_lo = (v_span + v0_kms) / b_kms;
    let u_hi = (v_span - v0_kms) / b_kms;
    let exact_tail = (a_ref / PI) * (1.0 / u_lo + 1.0 / u_hi);
    let old_sym_tail = 2.0 * a_ref / (PI * u_hi);

    let err_exact =
        ((int_tau_cms / (1.0 - exact_tail)) - expected_int_cms).abs() / expected_int_cms;
    let err_old =
        ((int_tau_cms / (1.0 - old_sym_tail)) - expected_int_cms).abs() / expected_int_cms;

    assert!(
        err_exact < 1.0e-4,
        "Exact asymmetric two-sided tail fraction should recover integrated tau within 1e-4, got {err_exact:e}"
    );
    assert!(
        err_exact < 0.2 * err_old,
        "Asymmetric tail correction ({err_exact:e}) must be >5x more accurate than old symmetric bound ({err_old:e})"
    );
}

/// Fe XVII 15.01 (3C, 2p6 1S0 - 2p5 3d 1P1) atomic data pinned to NIST ASD (A_ki = 2.28e13 s^-1,
/// f = 2.31, accuracy C+), consistent with the EBIT measurement f = 2.32 +/- 0.17 (Kuehn et al.
/// 2022, PRL 129, 245001), identical in the synthesis (`ION_SPECS`) and fitter (`LINE_ID_CATALOG`)
/// tables, and self-consistent: Gamma = A_ul = 6.670e15 (g_l / g_u) f / lambda[A]^2 with g_l = 1,
/// g_u = 3. The older theoretical Verner, Verner & Ferland (1996) Table 1 entry (f = 2.95,
/// A = 2.91e13) and the previous unsourced pair (f = 2.49, Gamma = 2.70e13) both fail this test.
#[test]
fn test_fexvii_atomic_data_nist_and_damping_consistency() {
    let spec = IonId::FeXVII.spec();
    let entry = lookup_line("FeXVII_15.01").expect("Fe XVII in LINE_ID_CATALOG");
    assert!((spec.f_osc - 2.31).abs() < 1.0e-9 && (spec.gamma_s - 2.28e13).abs() < 1.0);
    assert_eq!(entry.f_osc, spec.f_osc);
    assert_eq!(entry.gamma_s, spec.gamma_s);
    assert_eq!(entry.lambda_rest_a, spec.lambda_a);
    let a_ul = 6.670e15 * (1.0 / 3.0) * spec.f_osc / (spec.lambda_a * spec.lambda_a);
    let rel = (spec.gamma_s - a_ul).abs() / a_ul;
    assert!(rel < 2.0e-3, "Gamma vs A_ul(f)={a_ul:e}: rel={rel:e}");
}

/// Scale-default sightline lengths: 2 R through the halo (CGM, ICM) clamped to the box, one box
/// crossing for the cold ISM and IGM/WHIM (SALSA convention, Nelson et al. 2025, Sect. 3).
#[test]
fn test_scale_sightline_length_defaults() {
    use ScaleLinePreset::{Cgm, Icm, Igm, Ism};
    let cases = [
        (Cgm, 250.0, 35_000.0, 500.0),
        (Icm, 1_800.0, 3_000.0, 3_000.0),
        (Icm, 1_200.0, f64::NAN, 2_400.0),
        (Ism, 250.0, 2.0, 2.0),
        (Igm, 250.0, 35_000.0, 35_000.0),
        (Cgm, -1.0, 800.0, 800.0),
        (Igm, 250.0, 0.0, 0.0),
        (Cgm, f64::NAN, f64::INFINITY, 0.0),
    ];
    for (preset, r_kpc, box_kpc, want) in cases {
        let got = preset.sightline_length_kpc(r_kpc, box_kpc);
        assert_eq!(got, want, "{preset:?} R={r_kpc} box={box_kpc}");
    }
}

/// Ca II K and H carry one oscillator strength everywhere: Verner et al. (1996), 0.650 and 0.322.
/// Trapped-ion matrix elements give 0.654 (Meir et al., arXiv 1909.10516, 4.115 e a0) and 0.320
/// (Hettrich et al. 2015, arXiv 1505.02574, 2.8928 e a0): f = 303.756 D^2 / (g lambda[A]), g = 2.
#[test]
fn ca_ii_h_and_k_have_one_cited_oscillator_strength() {
    for (list_id, fit_id, lt_id, f, d_measured) in [
        ("CaII_3934", "CaII_3935", "CaII 3934", 0.650, 4.115_f64),
        ("CaII_3969", "CaII_3970", "CaII 3969", 0.322, 2.8928),
    ] {
        let line = cgs_core::line_catalog::find_line(list_id).unwrap();
        assert_eq!((line.f_osc, line.source), (f, cgs_core::line_catalog::LineSource::Verner1996));
        assert_eq!(SALSA_LINES.iter().find(|l| l.line_name == list_id).unwrap().f_osc, f);
        assert_eq!(lookup_line(fit_id).unwrap().f_osc, f);
        let lt = atomic_line_catalog().into_iter().find(|l| l.id == lt_id).unwrap();
        assert_eq!((lt.f_osc, lt.source.as_str()), (f, "Verner1996"));
        let measured = 303.756 * d_measured * d_measured / (2.0 * line.lambda_a);
        assert!((f / measured - 1.0).abs() < 0.01, "{list_id}: {f} against {measured}");
    }
}
