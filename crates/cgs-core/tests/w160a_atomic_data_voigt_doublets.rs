//! Wave 160A: Atomic Data & Voigt Doublet Optical-Depth Verification Suite.
//!
//! Audits every canonical CGM/IGM/WHIM resonance transition's rest wavelength
//! $\lambda_0$, oscillator strength $f$, and natural radiative damping constant
//! $\Gamma$ across `voigt_fit::LINE_ID_CATALOG`, `ionization::ION_SPECS`, and
//! `linetools_toolkit::atomic_line_catalog()` against Morton (2003, ApJS 149, 205),
//! Cashman et al. (2017, ApJS 230, 8), and Verner et al. (1996, ADNDT 64, 1).
//!
//! Also verifies:
//! 1. First-principles Einstein $A_{ul}$ vs. total radiative damping $\Gamma = \sum_k A_{uk}$
//!    (catching single-branch omissions on multi-branch fine-structure transitions).
//! 2. Exact 2:1 doublet optical-depth and equivalent-width ratios in the optically thin
//!    limit for C IV, O VI, Mg II, Si IV, and N V, plus saturation & damping-wing
//!    curve-of-growth behavior.

use cgs_core::ionization::{IonId, ION_SPECS};
use cgs_core::linetools_toolkit::find_transition_by_id;
use cgs_core::voigt_fit::{evaluate_voigt_transition_flux, LINE_ID_CATALOG};
use std::f64::consts::PI;

/// Exact CGS constant $8 \pi^2 e^2 / (m_e c)$ in $\text{\AA}^2\,\text{s}^{-1}$
/// (CODATA 2018: $e = 4.8032047126\times 10^{-10}\,\text{esu}$,
/// $m_e = 9.1093837015\times 10^{-28}\,\text{g}$, $c = 2.99792458\times 10^{10}\,\text{cm/s}$).
const EIGHT_PI2_E2_OVER_MEC_A2_S: f64 = 6.670_252e15;

/// Reference atomic parameters (Morton 2003, ApJS 149, 205 Table 2;
/// Verner et al. 1996, ADNDT 64, 1 for O VII / O VIII).
struct AtomicRef {
    catalog_id: &'static str,
    linetools_id: Option<&'static str>,
    ion_id: Option<IonId>,
    lambda_rest_a: f64,
    f_osc: f64,
    gamma_s: f64,
    /// Statistical weight ratio $g_l / g_u$ for the absorption transition.
    gl_over_gu: f64,
    /// True if the upper level decays exclusively to the ground state ($\Gamma = A_{ul}$).
    single_branch: bool,
}

const AUDITED_RESONANCE_LINES: &[AtomicRef] = &[
    // --- H I Lyman series (Morton 2003) ---
    AtomicRef {
        catalog_id: "HI_1216",
        linetools_id: Some("HI 1215"),
        ion_id: Some(IonId::HI),
        lambda_rest_a: 1215.6701,
        f_osc: 0.4164,
        gamma_s: 6.265e8,
        gl_over_gu: 2.0 / 6.0,
        single_branch: true,
    },
    AtomicRef {
        catalog_id: "HI_1026",
        linetools_id: Some("HI 1025"),
        ion_id: None,
        lambda_rest_a: 1025.7223,
        f_osc: 0.07912,
        gamma_s: 1.897e8,
        gl_over_gu: 2.0 / 6.0,
        single_branch: false,
    },
    AtomicRef {
        catalog_id: "HI_973",
        linetools_id: Some("HI 972"),
        ion_id: None,
        lambda_rest_a: 972.5368,
        f_osc: 0.02900,
        gamma_s: 8.127e7,
        gl_over_gu: 2.0 / 6.0,
        single_branch: false,
    },
    AtomicRef {
        catalog_id: "HI_950",
        linetools_id: Some("HI 949"),
        ion_id: None,
        lambda_rest_a: 949.7431,
        f_osc: 0.01394,
        gamma_s: 4.204e7,
        gl_over_gu: 2.0 / 6.0,
        single_branch: false,
    },
    // --- C IV 1548/1550 Li-like doublet (Morton 2003) ---
    AtomicRef {
        catalog_id: "CIV_1548",
        linetools_id: Some("CIV 1548"),
        ion_id: Some(IonId::CIV),
        lambda_rest_a: 1548.2040,
        f_osc: 0.1899,
        gamma_s: 2.643e8,
        gl_over_gu: 2.0 / 4.0,
        single_branch: true,
    },
    AtomicRef {
        catalog_id: "CIV_1551",
        linetools_id: Some("CIV 1550"),
        ion_id: None,
        lambda_rest_a: 1550.7810,
        f_osc: 0.09475,
        gamma_s: 2.628e8,
        gl_over_gu: 1.0, // g_l = 2, g_u = 2
        single_branch: true,
    },
    // --- O VI 1032/1038 Li-like doublet (Morton 2003) ---
    AtomicRef {
        catalog_id: "OVI_1032",
        linetools_id: Some("OVI 1031"),
        ion_id: Some(IonId::OVI),
        lambda_rest_a: 1031.9261,
        f_osc: 0.1325,
        gamma_s: 4.149e8,
        gl_over_gu: 2.0 / 4.0,
        single_branch: true,
    },
    AtomicRef {
        catalog_id: "OVI_1038",
        linetools_id: Some("OVI 1037"),
        ion_id: None,
        lambda_rest_a: 1037.6167,
        f_osc: 0.06580,
        gamma_s: 4.076e8,
        gl_over_gu: 1.0, // g_l = 2, g_u = 2
        single_branch: true,
    },
    // --- Mg II 2796/2803 Na-like doublet (Morton 2003) ---
    AtomicRef {
        catalog_id: "MgII_2796",
        linetools_id: Some("MgII 2796"),
        ion_id: Some(IonId::MgII),
        lambda_rest_a: 2796.3543,
        f_osc: 0.6155,
        gamma_s: 2.625e8,
        gl_over_gu: 2.0 / 4.0,
        single_branch: true,
    },
    AtomicRef {
        catalog_id: "MgII_2803",
        linetools_id: Some("MgII 2803"),
        ion_id: None,
        lambda_rest_a: 2803.5315,
        f_osc: 0.3058,
        gamma_s: 2.595e8,
        gl_over_gu: 1.0, // g_l = 2, g_u = 2
        single_branch: true,
    },
    // --- Si IV 1393/1402 Na-like doublet (Morton 2003) ---
    AtomicRef {
        catalog_id: "SiIV_1394",
        linetools_id: Some("SiIV 1393"),
        ion_id: Some(IonId::SiIV),
        lambda_rest_a: 1393.7602,
        f_osc: 0.5130,
        gamma_s: 8.80e8,
        gl_over_gu: 2.0 / 4.0,
        single_branch: true,
    },
    AtomicRef {
        catalog_id: "SiIV_1403",
        linetools_id: Some("SiIV 1402"),
        ion_id: None,
        lambda_rest_a: 1402.7729,
        f_osc: 0.2540,
        gamma_s: 8.62e8,
        gl_over_gu: 1.0, // g_l = 2, g_u = 2
        single_branch: true,
    },
    // --- N V 1238/1242 Li-like doublet (Morton 2003) ---
    AtomicRef {
        catalog_id: "NV_1239",
        linetools_id: Some("NV 1238"),
        ion_id: Some(IonId::NV),
        lambda_rest_a: 1238.8210,
        f_osc: 0.1560,
        gamma_s: 3.40e8,
        gl_over_gu: 2.0 / 4.0,
        single_branch: true,
    },
    AtomicRef {
        catalog_id: "NV_1243",
        linetools_id: Some("NV 1242"),
        ion_id: None,
        lambda_rest_a: 1242.8040,
        f_osc: 0.07770,
        gamma_s: 3.37e8,
        gl_over_gu: 1.0, // g_l = 2, g_u = 2
        single_branch: true,
    },
    // --- Si II multiplet (Morton 2003 Table 2; multi-branch decays to 2P^o_{1/2,3/2}) ---
    AtomicRef {
        catalog_id: "SiII_1260",
        linetools_id: Some("SiII 1260"),
        ion_id: Some(IonId::SiII),
        lambda_rest_a: 1260.4221,
        f_osc: 1.180,
        gamma_s: 2.95e9,
        gl_over_gu: 2.0 / 4.0,
        single_branch: false,
    },
    AtomicRef {
        catalog_id: "SiII_1193",
        linetools_id: Some("SiII 1193"),
        ion_id: None,
        lambda_rest_a: 1193.2897,
        f_osc: 0.582,
        gamma_s: 4.07e9,
        gl_over_gu: 1.0, // g_l = 2, g_u = 2
        single_branch: false,
    },
    AtomicRef {
        catalog_id: "SiII_1190",
        linetools_id: Some("SiII 1190"),
        ion_id: None,
        lambda_rest_a: 1190.4158,
        f_osc: 0.292,
        gamma_s: 4.08e9,
        gl_over_gu: 2.0 / 4.0,
        single_branch: false,
    },
    AtomicRef {
        catalog_id: "SiII_1527",
        linetools_id: Some("SiII 1526"),
        ion_id: None,
        lambda_rest_a: 1526.7070,
        f_osc: 0.133,
        gamma_s: 1.13e9,
        gl_over_gu: 1.0, // g_l = 2, g_u = 2
        single_branch: false,
    },
    AtomicRef {
        catalog_id: "SiII_1808",
        linetools_id: None,
        ion_id: None,
        lambda_rest_a: 1808.0129,
        f_osc: 0.00208,
        gamma_s: 2.38e6,
        gl_over_gu: 2.0 / 4.0,
        single_branch: false,
    },
    // --- Si III 1206 (Morton 2003) ---
    AtomicRef {
        catalog_id: "SiIII_1206",
        linetools_id: Some("SiIII 1206"),
        ion_id: Some(IonId::SiIII),
        lambda_rest_a: 1206.5000,
        f_osc: 1.630,
        gamma_s: 2.48e9,
        gl_over_gu: 1.0 / 3.0,
        single_branch: true,
    },
    // --- C II 1334 / 1036 (Morton 2003; multi-branch decays to 2P^o_{1/2,3/2}) ---
    AtomicRef {
        catalog_id: "CII_1335",
        linetools_id: Some("CII 1334"),
        ion_id: Some(IonId::CII),
        lambda_rest_a: 1334.5323,
        f_osc: 0.1278,
        gamma_s: 2.88e8,
        gl_over_gu: 2.0 / 4.0,
        single_branch: false,
    },
    AtomicRef {
        catalog_id: "CII_1036",
        linetools_id: Some("CII 1036"),
        ion_id: None,
        lambda_rest_a: 1036.3367,
        f_osc: 0.1180,
        gamma_s: 2.20e9,
        gl_over_gu: 1.0, // g_l = 2, g_u = 2
        single_branch: false,
    },
    // --- C III 977 (Morton 2003) ---
    AtomicRef {
        catalog_id: "CIII_977",
        linetools_id: Some("CIII 977"),
        ion_id: Some(IonId::CIII),
        lambda_rest_a: 977.0201,
        f_osc: 0.7570,
        gamma_s: 1.76e9,
        gl_over_gu: 1.0 / 3.0,
        single_branch: true,
    },
    // --- O VII He-alpha & O VIII Ly-alpha X-ray resonance lines (Verner et al. 1996) ---
    AtomicRef {
        catalog_id: "OVII_21.6",
        linetools_id: None,
        ion_id: Some(IonId::OVII),
        lambda_rest_a: 21.6019,
        f_osc: 0.696,
        gamma_s: 3.31e12,
        gl_over_gu: 1.0 / 3.0,
        single_branch: true,
    },
    AtomicRef {
        catalog_id: "OVIII_18.97",
        linetools_id: None,
        ion_id: Some(IonId::OVIII),
        lambda_rest_a: 18.9689,
        f_osc: 0.416,
        gamma_s: 2.57e12,
        gl_over_gu: 2.0 / 6.0,
        single_branch: true,
    },
];

fn find_catalog_entry(id: &str) -> &'static cgs_core::voigt_fit::AtomicLineEntry {
    LINE_ID_CATALOG
        .iter()
        .find(|e| e.id == id)
        .unwrap_or_else(|| panic!("Missing LINE_ID_CATALOG entry for {id}"))
}

#[test]
fn morton_2003_and_verner_1996_line_id_catalog_audit() {
    for r in AUDITED_RESONANCE_LINES {
        let entry = find_catalog_entry(r.catalog_id);
        let d_lam = (entry.lambda_rest_a - r.lambda_rest_a).abs();
        assert!(
            d_lam < 1e-3,
            "{}: lambda_rest_a={} differs from reference {} by {d_lam:.5} A",
            r.catalog_id,
            entry.lambda_rest_a,
            r.lambda_rest_a
        );
        let rel_f = (entry.f_osc - r.f_osc).abs() / r.f_osc;
        assert!(
            rel_f < 1e-2,
            "{}: f_osc={} differs from reference {} (rel={rel_f:.4})",
            r.catalog_id,
            entry.f_osc,
            r.f_osc
        );
        let rel_g = (entry.gamma_s - r.gamma_s).abs() / r.gamma_s;
        assert!(
            rel_g < 0.02,
            "{}: gamma_s={:.3e} differs from reference {:.3e} (rel={rel_g:.4})",
            r.catalog_id,
            entry.gamma_s,
            r.gamma_s
        );
    }
}

#[test]
fn quantum_einstein_a_and_multibranch_damping_invariants() {
    for r in AUDITED_RESONANCE_LINES {
        let entry = find_catalog_entry(r.catalog_id);
        let a_ul = EIGHT_PI2_E2_OVER_MEC_A2_S / (entry.lambda_rest_a * entry.lambda_rest_a)
            * r.gl_over_gu
            * entry.f_osc;
        let ratio = entry.gamma_s / a_ul;
        if r.single_branch {
            assert!(
                (ratio - 1.0).abs() < 0.015,
                "{}: single-branch transition must have Gamma == A_ul, got Gamma={:.4e}, A_ul={:.4e} (ratio={ratio:.4})",
                r.catalog_id,
                entry.gamma_s,
                a_ul
            );
        } else {
            assert!(
                ratio > 1.10,
                "{}: multi-branch transition must have Gamma > 1.10 * A_ul (missing lower fine-structure/Balmer branch!), got Gamma={:.4e}, A_ul={:.4e} (ratio={ratio:.4})",
                r.catalog_id,
                entry.gamma_s,
                a_ul
            );
        }
    }

    // Also verify Si II 1304.3702 in linetools_toolkit (multi-branch decay to 2P^o_{1/2,3/2}).
    let siii_1304 = find_transition_by_id("SiII 1304").expect("SiII 1304 in linetools catalog");
    let a_1304 = EIGHT_PI2_E2_OVER_MEC_A2_S / (siii_1304.lambda_rest_a * siii_1304.lambda_rest_a)
        * siii_1304.f_osc; // g_l / g_u = 2 / 2 = 1
    assert!(
        (siii_1304.gamma_s_inv - 1.01e9).abs() / 1.01e9 < 0.02,
        "SiII 1304 gamma_s_inv={:.3e} must match Morton (2003) 1.01e9 s^-1",
        siii_1304.gamma_s_inv
    );
    assert!(
        siii_1304.gamma_s_inv / a_1304 > 2.8,
        "SiII 1304 must include 1309.28 A decay branch (Gamma/A_1304 ~ 3.0), got {:.3}",
        siii_1304.gamma_s_inv / a_1304
    );
}

#[test]
fn cross_catalog_atomic_data_parity() {
    for r in AUDITED_RESONANCE_LINES {
        let vf = find_catalog_entry(r.catalog_id);

        if let Some(ion_id) = r.ion_id {
            let spec = ION_SPECS[ion_id as usize];
            assert!(
                (spec.lambda_a - vf.lambda_rest_a).abs() < 1e-4,
                "{}: ION_SPECS lambda={} vs LINE_ID_CATALOG lambda={}",
                r.catalog_id,
                spec.lambda_a,
                vf.lambda_rest_a
            );
            assert!(
                (spec.f_osc - vf.f_osc).abs() / vf.f_osc < 1e-3,
                "{}: ION_SPECS f_osc={} vs LINE_ID_CATALOG f_osc={}",
                r.catalog_id,
                spec.f_osc,
                vf.f_osc
            );
            assert!(
                (spec.gamma_s - vf.gamma_s).abs() / vf.gamma_s < 1e-3,
                "{}: ION_SPECS gamma_s={:.3e} vs LINE_ID_CATALOG gamma_s={:.3e}",
                r.catalog_id,
                spec.gamma_s,
                vf.gamma_s
            );
        }

        if let Some(lt_id) = r.linetools_id {
            let lt = find_transition_by_id(lt_id)
                .unwrap_or_else(|| panic!("Missing linetools_toolkit entry for {lt_id}"));
            assert!(
                (lt.lambda_rest_a - vf.lambda_rest_a).abs() < 1e-3,
                "{}: linetools lambda={} vs LINE_ID_CATALOG lambda={}",
                lt_id,
                lt.lambda_rest_a,
                vf.lambda_rest_a
            );
            assert!(
                (lt.f_osc - vf.f_osc).abs() / vf.f_osc < 1e-2,
                "{}: linetools f_osc={} vs LINE_ID_CATALOG f_osc={}",
                lt_id,
                lt.f_osc,
                vf.f_osc
            );
            assert!(
                (lt.gamma_s_inv - vf.gamma_s).abs() / vf.gamma_s < 0.015,
                "{}: linetools gamma_s_inv={:.3e} vs LINE_ID_CATALOG gamma_s={:.3e}",
                lt_id,
                lt.gamma_s_inv,
                vf.gamma_s
            );
        }
    }
}

#[test]
fn optically_thin_doublet_2_to_1_optical_depth_and_ew_ratios() {
    let doublets = [
        ("C IV", "CIV_1548", "CIV_1551"),
        ("O VI", "OVI_1032", "OVI_1038"),
        ("Mg II", "MgII_2796", "MgII_2803"),
        ("Si IV", "SiIV_1394", "SiIV_1403"),
        ("N V", "NV_1239", "NV_1243"),
    ];

    // Fine velocity grid spanning +/- 200 km/s with 0.5 km/s step (centered at v = 0).
    let n_pix = 801usize;
    let dv = 0.5_f64;
    let vel: Vec<f64> = (0..n_pix).map(|i| -200.0 + (i as f64) * dv).collect();
    let center = n_pix / 2;
    assert_eq!(vel[center], 0.0);

    // Optically thin column density log10(N / cm^-2) = 11.0, Doppler b = 20 km/s.
    let components = [(0.0_f64, 11.0_f64, 20.0_f64)];
    let c_kms = 299_792.458_f64;

    for (name, blue_id, red_id) in doublets {
        let blue = find_catalog_entry(blue_id);
        let red = find_catalog_entry(red_id);

        let f_blue = evaluate_voigt_transition_flux(
            blue.lambda_rest_a,
            blue.f_osc,
            blue.gamma_s,
            &vel,
            &components,
            None,
        );
        let f_red = evaluate_voigt_transition_flux(
            red.lambda_rest_a,
            red.f_osc,
            red.gamma_s,
            &vel,
            &components,
            None,
        );

        let tau_blue: Vec<f64> = f_blue.iter().map(|&f| -f.ln()).collect();
        let tau_red: Vec<f64> = f_red.iter().map(|&f| -f.ln()).collect();

        // Confirm optically thin regime (tau_0 << 1).
        assert!(
            tau_blue[center] > 1e-4 && tau_blue[center] < 0.02,
            "{name}: expected optically thin peak tau in (1e-4, 0.02), got {}",
            tau_blue[center]
        );

        // Exact analytic optical-depth ratio in velocity space: (f_b * lambda_b) / (f_r * lambda_r).
        let expected_tau_ratio =
            (blue.f_osc * blue.lambda_rest_a) / (red.f_osc * red.lambda_rest_a);
        assert!(
            (expected_tau_ratio - 2.0).abs() < 0.03,
            "{name}: expected 2:1 doublet f*lambda ratio near 2.0, got {expected_tau_ratio:.5}"
        );

        let peak_ratio = tau_blue[center] / tau_red[center];
        assert!(
            (peak_ratio - expected_tau_ratio).abs() / expected_tau_ratio < 1e-3,
            "{name}: peak tau ratio {peak_ratio:.6} != expected {expected_tau_ratio:.6}"
        );

        // Velocity-integrated optical depth ratio is independent of b and damping a.
        let int_tau_blue: f64 = tau_blue.iter().sum::<f64>() * dv;
        let int_tau_red: f64 = tau_red.iter().sum::<f64>() * dv;
        let int_tau_ratio = int_tau_blue / int_tau_red;
        assert!(
            (int_tau_ratio - expected_tau_ratio).abs() / expected_tau_ratio < 1e-4,
            "{name}: integrated tau ratio {int_tau_ratio:.6} != expected {expected_tau_ratio:.6}"
        );

        // Rest-frame wavelength equivalent width W = int (1 - F) d(lambda) = (lambda_0 / c) int (1 - F) dv.
        let ew_blue_a: f64 = f_blue.iter().map(|&f| 1.0 - f).sum::<f64>() * dv * (blue.lambda_rest_a / c_kms);
        let ew_red_a: f64 = f_red.iter().map(|&f| 1.0 - f).sum::<f64>() * dv * (red.lambda_rest_a / c_kms);
        let expected_ew_ratio = (blue.f_osc * blue.lambda_rest_a * blue.lambda_rest_a)
            / (red.f_osc * red.lambda_rest_a * red.lambda_rest_a);
        let ew_ratio = ew_blue_a / ew_red_a;
        assert!(
            (ew_ratio - expected_ew_ratio).abs() / expected_ew_ratio < 1e-2,
            "{name}: optically thin EW ratio {ew_ratio:.5} != expected {expected_ew_ratio:.5}"
        );
        assert!(
            (ew_ratio - 2.0).abs() < 0.03,
            "{name}: optically thin EW ratio {ew_ratio:.5} must be ~2:1"
        );
    }
}

#[test]
fn doublet_curve_of_growth_saturation_and_damping_regimes() {
    let doublets = [
        ("C IV", "CIV_1548", "CIV_1551"),
        ("Mg II", "MgII_2796", "MgII_2803"),
    ];

    // Wide grid so damping wings at log N = 19.5 are captured accurately.
    let dv = 2.0_f64;
    let vel: Vec<f64> = (-2000..=2000).map(|k| (k as f64) * dv).collect();
    let c_kms = 299_792.458_f64;

    for (name, blue_id, red_id) in doublets {
        let blue = find_catalog_entry(blue_id);
        let red = find_catalog_entry(red_id);

        let measure_ew_ratio = |log_n: f64| -> f64 {
            let comps = [(0.0_f64, log_n, 20.0_f64)];
            let fb = evaluate_voigt_transition_flux(
                blue.lambda_rest_a,
                blue.f_osc,
                blue.gamma_s,
                &vel,
                &comps,
                None,
            );
            let fr = evaluate_voigt_transition_flux(
                red.lambda_rest_a,
                red.f_osc,
                red.gamma_s,
                &vel,
                &comps,
                None,
            );
            let wb: f64 = fb.iter().map(|&f| 1.0 - f).sum::<f64>() * dv * (blue.lambda_rest_a / c_kms);
            let wr: f64 = fr.iter().map(|&f| 1.0 - f).sum::<f64>() * dv * (red.lambda_rest_a / c_kms);
            wb / wr
        };

        // 1. Saturated flat part of the curve of growth: DR compresses from ~2.0 toward 1.0.
        let dr_sat = measure_ew_ratio(15.0);
        assert!(
            dr_sat > 1.0 && dr_sat < 1.35,
            "{name}: saturated flat-CoG doublet ratio should compress into (1.0, 1.35), got {dr_sat:.4}"
        );

        // 2. Damping-wing regime: W_lambda ~ lambda^2 * sqrt(N * f * Gamma / (pi c)) => DR -> sqrt(2).
        let dr_damp = measure_ew_ratio(19.5);
        let expected_damp = ((blue.f_osc * blue.gamma_s) / (red.f_osc * red.gamma_s)).sqrt()
            * (blue.lambda_rest_a / red.lambda_rest_a).powi(2);
        // Sanity check that Voigt damping parameter a = Gamma * lambda / (4 pi b) is positive.
        assert!(blue.gamma_s * blue.lambda_rest_a * 1e-8 / (4.0 * PI * 20.0e5) > 0.0);
        assert!(
            (dr_damp - expected_damp).abs() / expected_damp < 0.03,
            "{name}: damping-wing doublet ratio {dr_damp:.4} should approach sqrt(2)={expected_damp:.4}"
        );
    }
}

/// Exact pins for every atomic value changed in commits 2ef1266ff (2026-12-05) and ad943c192
/// (Wave 160A, 2026-12-07), checked against Morton (2003, ApJS 149, 205) Table 2. Each row
/// quotes the Morton row verbatim (vacuum lambda [A], E_low, E_up [cm^-1], g_l, g_u, A, Gamma
/// [s^-1], f). Gamma is Morton's tabulated total for the upper level, not a sum of rounded A values.
///
/// Source used: the CDS machine-readable Table 2 as mirrored by linetools
/// (`linetools/data/lines/morton03_table2.dat`, last changed in commit 95c48be9e09a,
/// sha256 5cac1008c2b2694a4279e31272619fe607e323a8a5e61ea4985a8a6b0d6b127c).
/// Columns: (LINE_ID_CATALOG id, lambda_vac, f, Gamma, Morton Table 2 row).
#[rustfmt::skip]
const MORTON_2003_LINE_ID_PINS: &[(&str, f64, f64, f64, &str)] = &[
    ("CIV_1548", 1548.2040, 0.1899, 2.643e8, "C IV 1548.204 0. 64590.99 2 4 2.642E+08 2.643E+08 1.899E-01"),
    ("CIV_1551", 1550.7810, 0.09475, 2.628e8, "C IV 1550.781 0. 64483.65 2 2 2.628E+08 2.628E+08 9.475E-02"),
    ("OVI_1032", 1031.9261, 0.1325, 4.149e8, "O VI 1031.9261 0. 96906.164 2 4 4.149E+08 4.149E+08 1.325E-01"),
    ("OVI_1038", 1037.6167, 0.0658, 4.076e8, "O VI 1037.6167 0. 96374.702 2 2 4.076E+08 4.076E+08 6.580E-02"),
    ("SiIV_1403", 1402.7729, 0.254, 8.62e8, "Si IV 1402.7729 0. 71287.376 2 2 8.61E+08 8.62E+08 2.54E-01"),
    ("SiII_1260", 1260.4221, 1.18, 2.95e9, "Si II 1260.4221 0. 79338.50 2 4 2.47E+09 2.95E+09 1.18E+00"),
    ("SiII_1193", 1193.2897, 0.582, 4.07e9, "Si II 1193.2897 0. 83801.95 2 2 2.73E+09 4.07E+09 5.82E-01"),
    ("SiII_1190", 1190.4158, 0.292, 4.08e9, "Si II 1190.4158 0. 84004.26 2 4 6.86E+08 4.08E+09 2.92E-01"),
    ("SiII_1527", 1526.7070, 0.133, 1.13e9, "Si II 1526.7070 0. 65500.4538 2 2 3.80E+08 1.13E+09 1.33E-01"),
    ("SiII_1808", 1808.0129, 0.00208, 2.38e6, "Si II 1808.0129 0. 55309.3404 2 4 2.12E+06 2.38E+06 2.08E-03"),
    ("CII_1036", 1036.3367, 0.1180, 2.20e9, "C II 1036.3367 0. 96493.74 2 2 7.34E+08 2.20E+09 1.18E-01"),
    ("FeII_1608", 1608.4511, 0.0577, 2.74e8, "Fe II 1608.4511 62171.615 10 8 1.86E+08 2.74E+08 5.77E-02"),
    ("ZnII_2026", 2026.1370, 0.501, 4.07e8, "Zn II 2026.1370 49355.003 2 4 4.07E+08 4.07E+08 5.01E-01"),
    // Gamma equals Zn II 2026's by coincidence; the old 2.68e8 was Fe II 2344's Gamma.
    ("CrII_2056", 2056.2569, 0.103, 4.07e8, "Cr II 2056.2569 0. 48632.055 6 8 1.22E+08 4.07E+08 1.03E-01"),
];

/// Same check for `linetools_toolkit` rows whose Gamma changed in ad943c192.
/// Columns: (linetools id, lambda_vac, f, Gamma, Morton Table 2 row).
#[rustfmt::skip]
const MORTON_2003_LINETOOLS_PINS: &[(&str, f64, f64, f64, &str)] = &[
    ("CII 1036", 1036.3367, 0.1180, 2.200e9, "C II 1036.3367 0. 96493.74 2 2 7.34E+08 2.20E+09 1.18E-01"),
    ("SiII 1260", 1260.4221, 1.1800, 2.950e9, "Si II 1260.4221 0. 79338.50 2 4 2.47E+09 2.95E+09 1.18E+00"),
    ("SiII 1193", 1193.2897, 0.5820, 4.070e9, "Si II 1193.2897 0. 83801.95 2 2 2.73E+09 4.07E+09 5.82E-01"),
    ("SiII 1190", 1190.4158, 0.2920, 4.080e9, "Si II 1190.4158 0. 84004.26 2 4 6.86E+08 4.08E+09 2.92E-01"),
    ("SiII 1526", 1526.7070, 0.1330, 1.130e9, "Si II 1526.7070 0. 65500.4538 2 2 3.80E+08 1.13E+09 1.33E-01"),
    ("SiII 1304", 1304.3702, 0.0863, 1.010e9, "Si II 1304.3702 0. 76665.35 2 2 3.39E+08 1.01E+09 8.63E-02"),
    ("SiIII 1206", 1206.5000, 1.6300, 2.480e9, "Si III 1206.500 0. 82884.41 1 3 2.48E+09 2.48E+09 1.63E+00"),
];

#[test]
fn morton_2003_table2_exact_pins_for_dec_5_to_7_changes() {
    for &(id, lam, f, gamma, row) in MORTON_2003_LINE_ID_PINS {
        let e = find_catalog_entry(id);
        assert_eq!(
            e.lambda_rest_a, lam,
            "{id} lambda; Morton (2003) Table 2: {row}"
        );
        assert_eq!(e.f_osc, f, "{id} f; Morton (2003) Table 2: {row}");
        assert_eq!(e.gamma_s, gamma, "{id} Gamma; Morton (2003) Table 2: {row}");
    }
    for &(id, lam, f, gamma, row) in MORTON_2003_LINETOOLS_PINS {
        let t = find_transition_by_id(id).unwrap_or_else(|| panic!("{id} missing from linetools"));
        assert_eq!(
            t.lambda_rest_a, lam,
            "{id} lambda; Morton (2003) Table 2: {row}"
        );
        assert_eq!(t.f_osc, f, "{id} f; Morton (2003) Table 2: {row}");
        assert_eq!(
            t.gamma_s_inv, gamma,
            "{id} Gamma; Morton (2003) Table 2: {row}"
        );
        assert_eq!(
            t.source, "Morton2003",
            "{id} source label must name Morton (2003)"
        );
    }

    // outflows.rs C IV red line moved to Morton's 1550.781 A; the stored separation must
    // follow dv = c (lambda_red - lambda_blue) / lambda_blue (outflows.rs field doc).
    let civ = cgs_core::outflows::DtbIonId::CIV.spec();
    assert_eq!(
        civ.lambda_red_ang, 1550.7810,
        "C IV 1550.781 0. 64483.65 2 2 2.628E+08 2.628E+08 9.475E-02"
    );
    assert_eq!(civ.lambda_blue_ang, 1548.2040);
    let dv = 299_792.458 * (civ.lambda_red_ang - civ.lambda_blue_ang) / civ.lambda_blue_ang;
    assert!(
        (dv - civ.doublet_sep_kms).abs() < 0.005,
        "C IV doublet dv={dv:.4} vs stored {}",
        civ.doublet_sep_kms
    );
}
