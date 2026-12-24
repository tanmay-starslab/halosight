//! Any-line synthesis: the 16-ion spectra stay bit for bit what they were, and a line of the
//! `halosight-v1` list is synthesised with the density, the labels and the limits it should have.
//!
//! The fixture `tests/data/line_synthesis/golden_16_ions.tsv` was written by this file at the
//! commit before `voigt.rs` was split (`CGS_WRITE_GOLDEN=1 cargo test -p cgs-core --test
//! line_synthesis`). The ion densities are inputs of that ray, so the pin does not depend on
//! which ionisation model is the default.
//!
//! The Voigt kernel, the flux and the noise call libm (`exp`, `ln`, `cos`), whose last bit
//! differs between C libraries: the unsplit code itself gives other bits on another glibc. So
//! each row holds a hash of the bits and three sums. The sums must match to 1e-11 everywhere;
//! where the math library is the one the fixture was made with (its fingerprint is in the
//! header) every hash must match too. `voigt::tests::line_params_match_the_frozen_ion_lines` compares
//! the split loop with the old one bit for bit in the same binary on every platform.

use cgs_core::ionization::{
    all_16_ion_densities_with_model, IonId, IonizationModel, ALL_IONS, ALL_IONIZATION_MODELS,
};
use cgs_core::line_catalog::{find_line, line_catalog, LineSpec};
use cgs_core::raycast::{RayCellSample, RaySpec, SpatialIndex};
use cgs_core::snapshot::ElementAbundances;
use cgs_core::stage_table::stage_table;
use cgs_core::voigt::{
    line_density_source, line_number_densities, resolve_lines, synthesize_ion_spectrum,
    synthesize_ion_spectrum_scalar, synthesize_line_spectrum, synthesize_lines, IonSpectrum,
    LineDensities, LineDensitySource, LineSpectrum, SynthesisConfig, LINE_ABUNDANCE_HYDROGEN,
    LINE_ABUNDANCE_SOLAR_SCALED, LINE_ABUNDANCE_TRACKED, MAX_LINES_PER_REQUEST,
    SQRT_PI_E2_OVER_MEC,
};
use cgs_core::{GasSnapshot, HiModel, SimFormat};
use std::fmt::Write as _;

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/data/line_synthesis/golden_16_ions.tsv"
);

/// Deterministic ray: `n` cells spanning cold dense to hot diffuse gas, densities from the
/// explicit c17-fg11 table (an input here, not the model under test).
fn ray(n: usize) -> Vec<RayCellSample> {
    let mut state = 0x9E37_79B9_7F4A_7C15_u64;
    let mut unit = move || {
        // SplitMix64, mapped to [0, 1).
        state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    };
    (0..n)
        .map(|i| {
            let nh_cm3 = 10f64.powf(-5.5 + 5.0 * unit());
            let temp_k = 10f64.powf(3.8 + 2.6 * unit());
            let z_zsun = 10f64.powf(-1.5 + 1.8 * unit());
            RayCellSample {
                s_kpc: i as f64 * 2.0,
                dl_kpc: 0.5 + 3.0 * unit(),
                v_los_kms: -250.0 + 500.0 * unit(),
                nh_cm3,
                temp_k,
                z_zsun,
                cell_index: i,
                ion_densities: all_16_ion_densities_with_model(
                    nh_cm3,
                    temp_k,
                    z_zsun,
                    0.1,
                    IonizationModel::Cloudy17Fg11,
                ),
            }
        })
        .collect()
}

fn fnv(values: &[f64]) -> u64 {
    values.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, v| {
        v.to_bits()
            .to_le_bytes()
            .iter()
            .fold(h, |h, b| (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3))
    })
}

/// Hash of what libm returns for 262,144 arguments per function: equal on two machines whose
/// `exp`, `exp_m1`, `ln`, `log10`, `sin`, `cos` and `powf` round the same way. Two C libraries
/// that differ in one result in ten thousand still differ here.
fn libm_fingerprint() -> u64 {
    let values: Vec<f64> = (0..262_144)
        .flat_map(|i| {
            let x = 1.0e-3 + 1.9073e-4 * i as f64;
            [
                (-x).exp(),
                (-x).exp_m1(),
                x.ln(),
                x.log10(),
                x.sin(),
                x.cos(),
                10f64.powf(-x),
            ]
        })
        .collect();
    fnv(&values)
}

/// `(sum x, sum (i + 1) x, sum x^2)` of an array.
fn sums(values: &[f64]) -> [f64; 3] {
    let mut s = [0.0; 3];
    for (i, &x) in values.iter().enumerate() {
        s[0] += x;
        s[1] += (i + 1) as f64 * x;
        s[2] += x * x;
    }
    s
}

fn rows(case: &str, mode: &str, s: &IonSpectrum, out: &mut String) {
    for (field, values) in [
        ("tau", &s.tau[..]),
        ("flux_true", &s.flux_true[..]),
        ("flux_lsf", &s.flux_lsf[..]),
        ("flux_observed", &s.flux_observed[..]),
        ("flux_err", &s.flux_err[..]),
        (
            "scalars",
            &[
                s.log10_n_cm2,
                s.ew_angstrom,
                s.v_centroid_kms,
                s.dv90_kms,
                s.lambda_a,
            ][..],
        ),
    ] {
        let sum = sums(values);
        writeln!(
            out,
            "{case}\t{}\t{mode}\t{field}\t{}\t{:016x}\t{:?}\t{:?}\t{:?}",
            s.name,
            values.len(),
            fnv(values),
            sum[0],
            sum[1],
            sum[2]
        )
        .unwrap();
    }
}

fn current() -> String {
    let noisy = SynthesisConfig {
        num_pixels: 401,
        b_turb_kms: 8.0,
        redshift: 0.2,
        snr: Some(15.0),
        noise_seed: 7,
        resolving_power_euv: Some(3000.0),
        resolving_power_xray: Some(1200.0),
        ..SynthesisConfig::default()
    };
    // The fixture was written when the default was 5 km/s; the pin is the arithmetic, not the default.
    let clean = SynthesisConfig {
        snr: None,
        b_turb_kms: 5.0,
        ..SynthesisConfig::default()
    };
    let (short, long) = (ray(48), ray(240));
    // The long ray takes the chunked parallel branch, whose summation order follows the
    // thread count: fix it.
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(4)
        .build()
        .unwrap();
    let mut out = format!(
        "# libm {:016x}\ncase\tion\tmode\tfield\tlen\tfnv1a64\tsum\tsum_weighted\tsum_squares\n",
        libm_fingerprint()
    );
    for (case, samples, cfg) in [
        ("short_clean", &short, &clean),
        ("short_noisy", &short, &noisy),
        ("long_noisy", &long, &noisy),
    ] {
        for ion in ALL_IONS {
            let simd = pool.install(|| synthesize_ion_spectrum(ion, samples, cfg));
            rows(case, "simd", &simd, &mut out);
            rows(
                case,
                "scalar",
                &synthesize_ion_spectrum_scalar(ion, samples, cfg),
                &mut out,
            );
        }
    }
    out
}

#[test]
fn sixteen_ion_spectra_are_bit_identical_to_the_pinned_fixture() {
    let now = current();
    if std::env::var_os("CGS_WRITE_GOLDEN").is_some() {
        std::fs::create_dir_all(std::path::Path::new(FIXTURE).parent().unwrap()).unwrap();
        std::fs::write(FIXTURE, &now).unwrap();
        return;
    }
    let pinned = std::fs::read_to_string(FIXTURE)
        .expect("golden fixture")
        .replace("\r\n", "\n");
    assert_eq!(pinned.lines().count(), 2 + 3 * 16 * 2 * 6);
    assert_eq!(now.lines().count(), pinned.lines().count());
    // The ray must absorb: a pin of sixteen flat spectra would prove nothing.
    let absorbing = ALL_IONS
        .iter()
        .filter(|&&ion| {
            synthesize_ion_spectrum(ion, &ray(48), &SynthesisConfig::default()).ew_angstrom > 1e-3
        })
        .count();
    assert!(absorbing >= 8, "only {absorbing} of 16 ions absorb");
    let same_libm = pinned.lines().next() == now.lines().next();
    println!(
        "golden fixture: {}",
        if same_libm { "same math library, comparing bits" } else { "other math library, comparing sums to 1e-11" }
    );
    for (a, b) in pinned.lines().zip(now.lines()).skip(2) {
        if same_libm {
            assert_eq!(a, b, "16-ion synthesis changed");
        }
        let (a, b): (Vec<&str>, Vec<&str>) = (a.split('\t').collect(), b.split('\t').collect());
        assert_eq!(a[..5], b[..5], "row order and array length");
        // The scales come from the pinned sums themselves: every array here is non-negative
        // apart from noise of order 0.1 on a flux of order 1.
        for k in 6..9 {
            let (want, got): (f64, f64) = (a[k].parse().unwrap(), b[k].parse().unwrap());
            let len: f64 = a[4].parse().unwrap();
            let scale = want.abs().max(if k == 7 { len * len } else { len } * 1e-9);
            assert!(
                (got - want).abs() <= 1e-11 * scale,
                "16-ion synthesis changed: {} {} {} {} column {k}: {got:e} against {want:e}",
                a[0],
                a[1],
                a[2],
                a[3]
            );
        }
    }
}

const KPC_TO_CM: f64 = 3.085677581491367e21;
const C_KMS: f64 = 299_792.458;
const C23: IonizationModel = IonizationModel::Cloudy23Fg20;
const C17: IonizationModel = IonizationModel::Cloudy17Fg11;

fn snapshot() -> GasSnapshot {
    let mut snap = GasSnapshot::load_preset("cgm", Some(20_000)).unwrap();
    snap.meta.format = SimFormat::NumpyNpz;
    snap.sfr_msun_yr = vec![0.0; snap.len()];
    snap
}

/// A sightline through the preset halo with the 16-ion densities of `model`, built the way
/// the ray routes build them (table, snapshot H I, tracked abundances).
fn halo_ray(snap: &GasSnapshot, model: IonizationModel) -> (Vec<RayCellSample>, f64) {
    let c = snap.effective_center_kpc();
    let z = snap.meta.redshift;
    let spec = RaySpec {
        origin_kpc: [c[0] + 20.0, c[1] + 5.0, c[2] - 200.0],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 400.0,
        step_kpc: None,
        num_samples: None,
        redshift: Some(z),
        hubble_flow: false,
    };
    let mut samples = SpatialIndex::build(snap).cast_ray(snap, &spec).samples;
    assert!(samples.len() > 20, "ray must cross the halo");
    for s in &mut samples {
        s.ion_densities = all_16_ion_densities_with_model(s.nh_cm3, s.temp_k, s.z_zsun, z, model);
        snap.apply_hi_model(s.cell_index, &mut s.ion_densities, HiModel::Snapshot);
        snap.apply_tracked_abundances(s.cell_index, &mut s.ion_densities);
    }
    (samples, z)
}

fn line(id: &str) -> &'static LineSpec {
    find_line(id).unwrap_or_else(|| panic!("{id} is not in the line list"))
}

fn one(
    id: &str,
    model: IonizationModel,
    samples: &[RayCellSample],
    snap: Option<&GasSnapshot>,
    z: f64,
    cfg: &SynthesisConfig,
) -> LineSpectrum {
    let resolved = resolve_lines(&[id.to_string()], None, model).unwrap();
    synthesize_lines(&resolved, model, samples, snap, z, cfg)
        .pop()
        .unwrap()
}

fn clean() -> SynthesisConfig {
    SynthesisConfig {
        snr: None,
        resolving_power: None,
        ..SynthesisConfig::default()
    }
}

/// `(f lambda^2)` ratio of two lines: the equivalent-width ratio [Angstrom] when both are thin.
fn thin_ratio(a: &LineSpec, b: &LineSpec) -> f64 {
    (a.f_osc * a.lambda_a * a.lambda_a) / (b.f_osc * b.lambda_a * b.lambda_a)
}

#[test]
fn a_line_of_an_engine_ion_has_the_column_of_that_ion_under_either_model() {
    let snap = snapshot();
    let mut identical_atoms = 0;
    for model in ALL_IONIZATION_MODELS {
        let (samples, z) = halo_ray(&snap, model);
        for ion in ALL_IONS {
            let spec = ion.spec();
            let nearest = line_catalog()
                .iter()
                .filter(|l| l.ion() == spec.name)
                .min_by(|a, b| {
                    (a.lambda_a - spec.lambda_a)
                        .abs()
                        .total_cmp(&(b.lambda_a - spec.lambda_a).abs())
                })
                .unwrap();
            assert_eq!(
                line_density_source(nearest, model),
                Ok(LineDensitySource::EngineIon(ion))
            );
            let ion_spec = synthesize_ion_spectrum(ion, &samples, &clean());
            let line_spec = one(nearest.id, model, &samples, Some(&snap), z, &clean());
            assert_eq!(
                line_spec.log10_n_cm2.to_bits(),
                ion_spec.log10_n_cm2.to_bits(),
                "{} column under {}",
                nearest.id,
                model.id()
            );
            assert_eq!(line_spec.ion_model, model.id());
            assert_eq!(line_spec.density_source, "engine_ion");
            // Where the list and ION_SPECS hold the same four numbers the spectra are the
            // same bits; the other eight differ in the last printed digit of lambda, f or gamma.
            if (nearest.lambda_a, nearest.f_osc, nearest.gamma_s, nearest.mass_amu)
                == (spec.lambda_a, spec.f_osc, spec.gamma_s, spec.mass_amu)
            {
                identical_atoms += 1;
                assert_eq!(line_spec.tau, ion_spec.tau, "{}", nearest.id);
                assert_eq!(line_spec.flux_true, ion_spec.flux_true, "{}", nearest.id);
                assert_eq!(line_spec.ew_angstrom, ion_spec.ew_angstrom, "{}", nearest.id);
            } else {
                let rel = (line_spec.ew_angstrom - ion_spec.ew_angstrom).abs()
                    / ion_spec.ew_angstrom.max(1e-30);
                assert!(rel < 5e-3, "{}: EW differs by {rel:e}", nearest.id);
            }
        }
    }
    assert_eq!(identical_atoms, 2 * 8, "8 of the 16 engine lines are identical in the list");
}

#[test]
fn doublet_partners_share_the_column_and_obey_the_curve_of_growth() {
    let snap = snapshot();
    let (base, z) = halo_ray(&snap, C23);
    for (strong, weak, ion) in [
        ("OVI_1031", "OVI_1037", IonId::OVI),
        ("CIV_1548", "CIV_1550", IonId::CIV),
        ("MgII_2796", "MgII_2803", IonId::MgII),
        ("NV_1238", "NV_1242", IonId::NV),
        ("NeVIII_770", "NeVIII_780", IonId::NeVIII),
    ] {
        let thin = thin_ratio(line(strong), line(weak));
        assert!((1.9..2.1).contains(&thin), "{strong}: f lambda^2 ratio {thin}");
        let col: f64 = base
            .iter()
            .map(|s| s.ion_densities[ion.index()] * s.dl_kpc * KPC_TO_CM)
            .sum();
        assert!(col > 0.0, "{strong}: the ray has no {ion:?}");
        let ratio_at = |target_col: f64| {
            let mut samples = base.clone();
            for s in &mut samples {
                s.ion_densities[ion.index()] *= target_col / col;
            }
            let a = one(strong, C23, &samples, Some(&snap), z, &clean());
            let b = one(weak, C23, &samples, Some(&snap), z, &clean());
            assert_eq!(a.log10_n_cm2.to_bits(), b.log10_n_cm2.to_bits());
            assert!((a.log10_n_cm2 - target_col.log10()).abs() < 1e-9);
            (a.ew_angstrom / b.ew_angstrom, a.ew_angstrom)
        };
        // Weak: the ratio approaches f lambda^2 from below. A real ray cannot be made exactly
        // thin (cells under 1e7 cm^-2 or tau_0 1e-7 are dropped, and Mg II is already at
        // tau_0 of a few hundredths here), so the exact limit is checked on one cloud below.
        let (r_thin, w_thin) = ratio_at(1e12);
        assert!(r_thin > 1.7 && r_thin < thin * 1.03, "{strong}: weak ratio {r_thin} against {thin}");
        // Saturated: the ratio falls toward 1 and the width grows far slower than the column.
        let (r_mid, w_mid) = ratio_at(1e14);
        let (r_sat, w_sat) = ratio_at(1e17);
        assert!(r_thin > r_mid && r_mid > r_sat, "{strong}: {r_thin} {r_mid} {r_sat}");
        assert!((1.0..1.35).contains(&r_sat), "{strong}: saturated ratio {r_sat}");
        assert!(w_sat > w_mid && w_mid > w_thin);
        assert!(w_sat / w_mid < 100.0, "{strong}: 1000 times the column, {} times the width", w_sat / w_mid);
    }
}

#[test]
fn one_cloud_follows_the_flat_part_of_the_curve_of_growth() {
    // One cell, no blending. Saturated: W / lambda = (2 b / c) sqrt(ln tau_0)
    // (1 + 0.2886 / ln tau_0), the flat part with its first correction (e.g. Draine 2011, sec. 9.3).
    let l = line("SII_1259");
    let cfg = SynthesisConfig { b_turb_kms: 20.0, v_min_kms: -300.0, v_max_kms: 300.0, ..clean() };
    let cell = RayCellSample {
        s_kpc: 0.0,
        dl_kpc: 1.0,
        v_los_kms: 0.0,
        nh_cm3: 1e-2,
        temp_k: 1.0e4,
        z_zsun: 1.0,
        cell_index: 0,
        ion_densities: [0.0; 16],
    };
    let cells = [cell];
    let source = line_density_source(l, C23).unwrap();
    let b_kms = (2.0 * 1.380649e-16 * 1.0e4 / (l.mass_amu * 1.66053906660e-24)).sqrt() / 1e5;
    let b_kms = (b_kms * b_kms + 20.0 * 20.0).sqrt();
    let width = |tau0: f64| {
        let n_col = tau0 * (b_kms * 1e5) / (SQRT_PI_E2_OVER_MEC * l.f_osc * l.lambda_a * 1e-8);
        let densities = LineDensities {
            n_cm3: vec![n_col / KPC_TO_CM],
            abundance_source: LINE_ABUNDANCE_SOLAR_SCALED,
            notes: vec![],
        };
        (n_col, synthesize_line_spectrum(l, source, C23, &densities, &cells, &cfg))
    };
    // Thin limit: W = (pi e^2 / m_e c^2) N f lambda^2, to first order in tau_0.
    let (n_thin, thin) = width(1e-3);
    let w_thin = std::f64::consts::PI.sqrt() * SQRT_PI_E2_OVER_MEC * n_thin * l.f_osc
        * (l.lambda_a * 1e-8)
        / (C_KMS * 1e5)
        * l.lambda_a;
    assert!(
        (thin.ew_angstrom / w_thin - 1.0).abs() < 1e-3,
        "thin: W {} against {w_thin}",
        thin.ew_angstrom
    );
    // Every stage-table ion obeys both limits of the curve of growth with its own f, lambda
    // and mass: thin W = (pi e^2 / m_e c^2) N f lambda^2, saturated W grows as sqrt(ln tau_0).
    for id in [
        "NII_1083", "NIII_989", "OII_834", "OIII_832", "OIV_787", "OV_629", "NeVII_465",
        "MgX_609", "SiXII_499", "SII_1259", "SIII_1012", "SIV_748", "SV_786", "SVI_933",
    ] {
        let l = line(id);
        let src = line_density_source(l, C23).unwrap();
        assert!(matches!(src, LineDensitySource::StageTable(_)), "{id}");
        let b = (2.0 * 1.380649e-16 * 1.0e4 / (l.mass_amu * 1.66053906660e-24)).sqrt() / 1e5;
        let b = (b * b + 20.0 * 20.0).sqrt();
        let at = |tau0: f64| {
            let n_col = tau0 * (b * 1e5) / (SQRT_PI_E2_OVER_MEC * l.f_osc * l.lambda_a * 1e-8);
            let densities = LineDensities {
                n_cm3: vec![n_col / KPC_TO_CM],
                abundance_source: LINE_ABUNDANCE_SOLAR_SCALED,
                notes: vec![],
            };
            let ew = synthesize_line_spectrum(l, src, C23, &densities, &cells, &cfg).ew_angstrom;
            (n_col, ew)
        };
        let (n, w) = at(1e-3);
        let expected = std::f64::consts::PI.sqrt() * SQRT_PI_E2_OVER_MEC * n * l.f_osc
            * (l.lambda_a * 1e-8)
            / (C_KMS * 1e5)
            * l.lambda_a;
        assert!((w / expected - 1.0).abs() < 1e-3, "{id} thin: {w} against {expected}");
        // tau_0 = 30: saturated, and still below the damping part for every line here
        // (at tau_0 = 300 the wings of S IV 748 already add 4%).
        let (_, w_sat) = at(30.0);
        let ln_tau = 30.0_f64.ln();
        let flat = l.lambda_a * (2.0 * b / C_KMS) * ln_tau.sqrt() * (1.0 + 0.2886 / ln_tau);
        assert!((w_sat / flat - 1.0).abs() < 0.02, "{id} saturated: {w_sat} against {flat}");
    }
    // Thin doublet ratio: f lambda^2 (1.99 for O VI, 2.01 for C IV), not a round 2.
    for (strong, weak) in [
        ("OVI_1031", "OVI_1037"),
        ("CIV_1548", "CIV_1550"),
        ("MgX_609", "MgX_624"),
        ("SVI_933", "SVI_944"),
        ("SiXII_499", "SiXII_520"),
    ] {
        let (a, b) = (line(strong), line(weak));
        let ew = |l: &'static LineSpec| {
            let densities = LineDensities {
                n_cm3: vec![1.0e10 / KPC_TO_CM],
                abundance_source: LINE_ABUNDANCE_SOLAR_SCALED,
                notes: vec![],
            };
            let src = line_density_source(l, C23).unwrap();
            synthesize_line_spectrum(l, src, C23, &densities, &cells, &cfg).ew_angstrom
        };
        let (ratio, expected) = (ew(a) / ew(b), thin_ratio(a, b));
        assert!((ratio / expected - 1.0).abs() < 5e-4, "{strong}: {ratio} against {expected}");
        assert!((expected - 2.0).abs() > 2e-3, "{strong}: the list's f lambda^2 ratio is not 2");
    }
    let mut last = thin.ew_angstrom;
    for tau0 in [30.0_f64, 300.0, 3000.0] {
        let (n_col, s) = width(tau0);
        assert!((s.log10_n_cm2 - n_col.log10()).abs() < 1e-9);
        let ln_tau = tau0.ln();
        let expected =
            l.lambda_a * (2.0 * b_kms / C_KMS) * ln_tau.sqrt() * (1.0 + 0.2886 / ln_tau);
        assert!(
            (s.ew_angstrom / expected - 1.0).abs() < 0.02,
            "tau0 {tau0}: W {} against {expected}",
            s.ew_angstrom
        );
        assert!(s.ew_angstrom > last);
        last = s.ew_angstrom;
    }
}

#[test]
fn stage_table_lines_use_the_table_fraction_and_say_where_the_abundance_comes_from() {
    let snap = snapshot();
    let (samples, z) = halo_ray(&snap, C23);
    let table = stage_table();
    // (line, GASS10 n_X / n_H); the preset snapshot tracks no elements.
    let label = LINE_ABUNDANCE_SOLAR_SCALED;
    for (id, solar) in [
        ("SII_1259", 10f64.powf(-4.88)),
        ("SVI_933", 10f64.powf(-4.88)),
        ("NIII_989", IonId::NV.spec().solar_abundance),
        ("OIV_787", IonId::OVI.spec().solar_abundance),
        ("MgX_609", IonId::MgII.spec().solar_abundance),
        ("NeIX_13", IonId::NeVIII.spec().solar_abundance),
        ("NaI_5891", 10f64.powf(-5.76)),
        ("AlII_1670", 10f64.powf(-5.55)),
        ("PV_1117", 10f64.powf(-6.59)),
        ("ArI_1048", 10f64.powf(-5.60)),
        ("CaII_3934", 10f64.powf(-5.66)),
        ("TiII_3384", 10f64.powf(-7.05)),
        ("CrII_2056", 10f64.powf(-6.36)),
        ("MnII_2576", 10f64.powf(-6.57)),
        ("ZnII_2026", 10f64.powf(-7.44)),
    ] {
        let l = line(id);
        let row = table.row(l.element, l.stage).unwrap();
        assert_eq!(line_density_source(l, C23), Ok(LineDensitySource::StageTable(row)));
        let expected: f64 = samples
            .iter()
            .map(|s| {
                s.nh_cm3
                    * solar
                    * s.z_zsun
                    * table.fraction(row, s.nh_cm3, s.temp_k, s.z_zsun, z)
                    * s.dl_kpc
                    * KPC_TO_CM
            })
            .sum();
        assert!(expected > 1e3, "{id}: the ray holds no such ion ({expected:e} cm^-2)");
        let s = one(id, C23, &samples, Some(&snap), z, &clean());
        assert!(
            (s.log10_n_cm2 - expected.log10()).abs() < 1e-9,
            "{id}: log N {} against {}",
            s.log10_n_cm2,
            expected.log10()
        );
        assert_eq!(s.abundance_source, label, "{id}");
        assert_eq!((s.density_source.as_str(), s.ion_model.as_str()), ("stage_table", "c23-fg20"));
        assert_eq!(s.atomic_source, l.source.citation());
        assert_eq!((s.line_id.as_str(), s.line_list.as_str()), (id, "halosight-v1"));
        assert_eq!(s.velocity_kms.len(), s.flux_observed.len());
    }
    // Provenance notes follow the line, not the request.
    let notes = |id: &str| one(id, C23, &samples, Some(&snap), z, &clean()).notes;
    assert!(notes("OIV_787").contains(&"gamma_lower_limit".to_string()));
    assert!(notes("MgX_609").contains(&"no_dust_depletion".to_string()));
    for (id, strong) in [("MgX_609", false), ("NaI_5891", false), ("ZnII_2026", false), ("AlII_1670", true),
        ("CaII_3934", true), ("TiII_3384", true), ("CrII_2056", true), ("MnII_2576", true),
        ("FeII_1608", true)]
    {
        let n = notes(id);
        assert!(n.contains(&"no_dust_depletion".to_string()), "{id}");
        assert_eq!(n.contains(&"strongly_depleted".to_string()), strong, "{id}");
    }
    for (id, low) in [("TiII_3384", true), ("CrII_2056", true), ("ZnII_2026", true), ("CrIII_1030", false),
        ("MnII_2576", false), ("FeII_1608", false)]
    {
        assert_eq!(notes(id).contains(&"below_chianti_warm_gas".to_string()), low, "{id}");
    }
    assert!(notes("HI_1025").contains(&"multiplet_mean".to_string()));
    assert!(notes("HI_1025").contains(&"density_follows_hi_source".to_string()));
    assert!(!notes("OIV_787").contains(&"density_follows_hi_source".to_string()));
    assert!(notes("SII_1259").is_empty());
    assert_eq!(
        one("HI_1025", C23, &samples, Some(&snap), z, &clean()).abundance_source,
        LINE_ABUNDANCE_HYDROGEN
    );
}

#[test]
fn tracked_elements_rescale_stage_table_lines_exactly_as_they_rescale_the_16_ions() {
    let base = snapshot();
    // Oxygen at half and carbon at twice the solar-scaled abundance, the rest unchanged.
    let mut tracked = base.clone();
    let frac = |ion: IonId, k: f64| -> Vec<f32> {
        let s = ion.spec();
        base.metallicity_zsun
            .iter()
            .map(|&z| (k * s.solar_abundance * z as f64 * (s.mass_amu / 1.00794) * 0.76) as f32)
            .collect()
    };
    tracked.element_abundances = Some(ElementAbundances {
        c_frac: frac(IonId::CIV, 2.0),
        n_frac: frac(IonId::NV, 1.0),
        o_frac: frac(IonId::OVI, 0.5),
        ne_frac: frac(IonId::NeVIII, 1.0),
        mg_frac: frac(IonId::MgII, 1.0),
        si_frac: frac(IonId::SiIV, 1.0),
        fe_frac: frac(IonId::FeII, 1.0),
        h_frac: Vec::new(),
    });
    let (s0, z) = halo_ray(&base, C23);
    let (s1, _) = halo_ray(&tracked, C23);
    for (id, k, label) in [
        ("OIV_787", 0.5, LINE_ABUNDANCE_TRACKED),
        ("OVI_1037", 0.5, LINE_ABUNDANCE_TRACKED),
        ("CIV_1550", 2.0, LINE_ABUNDANCE_TRACKED),
        ("NIII_989", 1.0, LINE_ABUNDANCE_TRACKED),
        ("SII_1259", 1.0, LINE_ABUNDANCE_SOLAR_SCALED),
        ("HI_1025", 1.0, LINE_ABUNDANCE_HYDROGEN),
    ] {
        let a = one(id, C23, &s0, Some(&base), z, &clean());
        let b = one(id, C23, &s1, Some(&tracked), z, &clean());
        assert!(a.log10_n_cm2 > 6.0, "{id}: no column");
        // f32 storage of the fractions: about 1e-7 per cell.
        assert!(
            (b.log10_n_cm2 - a.log10_n_cm2 - f64::log10(k)).abs() < 1e-5,
            "{id}: {} against {} + log {k}",
            b.log10_n_cm2,
            a.log10_n_cm2
        );
        assert_eq!(b.abundance_source, label, "{id}");
    }
    // Without the snapshot the same samples cannot be rescaled, and the label says so.
    let no_snap = line_number_densities(
        line("OIV_787"),
        line_density_source(line("OIV_787"), C23).unwrap(),
        &s1,
        None,
        z,
    );
    assert_eq!(no_snap.abundance_source, LINE_ABUNDANCE_SOLAR_SCALED);
}

#[test]
fn a_line_the_model_cannot_provide_is_refused_with_the_reason() {
    let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    // Engine ions: every ground-level line under either model.
    for model in ALL_IONIZATION_MODELS {
        assert_eq!(resolve_lines(&ids(&["OVI_1037", "HI_1025", "CIV_1550"]), None, model).unwrap().len(), 3);
    }
    assert!(resolve_lines(&ids(&["SII_1259"]), Some("halosight-v1"), C23).is_ok());
    // A stage only the c23 table holds: refused under c17, naming the model that has it.
    let err = resolve_lines(&ids(&["OVI_1037", "SII_1259"]), None, C17).unwrap_err();
    assert!(err.contains("SII_1259") && err.contains("model=c23-fg20") && err.contains("c17-fg11"), "{err}");
    // An excited lower level under either model.
    for model in ALL_IONIZATION_MODELS {
        let err = resolve_lines(&ids(&["CII_1335"]), None, model).unwrap_err();
        assert!(err.contains("excited level"), "{err}");
    }
    // Ten elements scaled from the solar ratio: c23 only.
    assert!(resolve_lines(&ids(&["NaI_5891", "ZnII_2026"]), None, C23).is_ok());
    // Ni II is in the table but rests on one estimated rate: refused under either model.
    for model in ALL_IONIZATION_MODELS {
        let err = resolve_lines(&ids(&["NiII_1741"]), None, model).unwrap_err();
        assert!(err.contains("charge exchange of Ni III with H"), "{err}");
    }
    let err = resolve_lines(&ids(&["NaI_5891"]), None, C17).unwrap_err();
    assert!(err.contains("model=c23-fg20"), "{err}");
    // Unknown ids name the ion's real lines; nothing is guessed.
    let err = resolve_lines(&ids(&["OVI_1038"]), None, C23).unwrap_err();
    assert!(err.contains("OVI_1031") && err.contains("OVI_1037"), "{err}");
    assert!(resolve_lines(&ids(&["XyZ_1"]), None, C23).unwrap_err().contains("GET /api/lines"));
    assert!(resolve_lines(&ids(&["OVI_1031", "OVI_1031"]), None, C23).unwrap_err().contains("twice"));
    assert!(resolve_lines(&ids(&["OVI_1031"]), Some("trident"), C23).unwrap_err().contains("halosight-v1"));
    let many: Vec<String> = line_catalog().iter().map(|l| l.id.to_string()).collect();
    assert!(many.len() > MAX_LINES_PER_REQUEST);
    assert!(resolve_lines(&many[..MAX_LINES_PER_REQUEST + 1], None, C23).unwrap_err().contains("at most 64"));
    assert!(resolve_lines(&[], None, C23).unwrap().is_empty());
    // The catalogue as a whole: how many lines each model can synthesise.
    let count = |m| line_catalog().iter().filter(|l| line_density_source(l, m).is_ok()).count();
    let (n17, n23) = (count(C17), count(C23));
    println!("synthesisable lines: c17-fg11 {n17}, c23-fg20 {n23}, list {}", line_catalog().len());
    let excited = line_catalog().iter().filter(|l| !l.from_ground_level()).count();
    assert_eq!((n17, n23, excited, line_catalog().len()), (114, 272, 40, 320));
}

#[test]
fn line_noise_is_seeded_per_line_and_the_instrument_settings_apply() {
    let snap = snapshot();
    let (samples, z) = halo_ray(&snap, C23);
    let cfg = SynthesisConfig { snr: Some(10.0), noise_seed: 99, ..SynthesisConfig::default() };
    let a = one("OVI_1037", C23, &samples, Some(&snap), z, &cfg);
    let again = one("OVI_1037", C23, &samples, Some(&snap), z, &cfg);
    assert_eq!(a.flux_observed, again.flux_observed, "same seed, same noise");
    let other_seed = one("OVI_1037", C23, &samples, Some(&snap), z, &SynthesisConfig { noise_seed: 100, ..cfg.clone() });
    assert_ne!(a.flux_observed, other_seed.flux_observed);
    assert_eq!(a.flux_lsf, other_seed.flux_lsf, "the seed changes the noise only");
    assert_ne!(a.flux_observed, a.flux_lsf);
    // A lower resolving power broadens the line without changing its true flux or column.
    let low_r = one("OVI_1037", C23, &samples, Some(&snap), z, &SynthesisConfig { resolving_power: Some(2000.0), ..cfg.clone() });
    assert_eq!(a.flux_true, low_r.flux_true);
    let depth = |f: &[f64]| f.iter().fold(1.0_f64, |m, v| m.min(*v));
    assert!(depth(&low_r.flux_lsf) > depth(&a.flux_lsf));
    // The velocity window and pixel count are the request's.
    let window = one("OVI_1037", C23, &samples, Some(&snap), z, &SynthesisConfig { v_min_kms: -300.0, v_max_kms: 300.0, num_pixels: 301, ..cfg.clone() });
    assert_eq!(window.velocity_kms.len(), 301);
    assert_eq!((window.velocity_kms[0], window.velocity_kms[300]), (-300.0, 300.0));
    // EUV and X-ray lines take their own resolving power.
    assert_eq!(one("MgX_609", C23, &samples, Some(&snap), z, &cfg).band, "EUV");
    assert_eq!(one("NeIX_13", C23, &samples, Some(&snap), z, &cfg).band, "X-ray");
}

#[test]
fn the_default_model_is_c23_fg20_and_c17_fg11_stays_selectable() {
    assert_eq!(IonizationModel::default(), C23);
    assert!(C23.info().is_default && !C17.info().is_default);
    // What a ray cast gives with no model named is the c23-fg20 table; c17-fg11 is a different
    // table (the golden fixture above pins its bits).
    println!("log10 N [cm^-2] on the standard preset rays: c17-fg11, c23-fg20, difference");
    let mut shifted = 0;
    for preset in ["cgm", "icm", "ism", "igm"] {
        let mut snap = GasSnapshot::load_preset(preset, Some(20_000)).unwrap();
        snap.meta.format = SimFormat::NumpyNpz;
        snap.sfr_msun_yr = vec![0.0; snap.len()];
        let c = snap.effective_center_kpc();
        let half = 0.5 * snap.meta.view_extent_kpc();
        let z = snap.meta.redshift;
        let spec = RaySpec {
            origin_kpc: [c[0] + 0.1 * half, c[1] + 0.025 * half, c[2] - half],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 2.0 * half,
            step_kpc: None,
            num_samples: None,
            redshift: Some(z),
            hubble_flow: false,
        };
        let cast = SpatialIndex::build(&snap).cast_ray(&snap, &spec);
        assert!(cast.samples.len() > 5, "{preset}: the ray crosses {} cells", cast.samples.len());
        let columns = |model: IonizationModel| {
            let mut col = [0.0_f64; 16];
            for s in &cast.samples {
                let mut d =
                    all_16_ion_densities_with_model(s.nh_cm3, s.temp_k, s.z_zsun, z, model);
                snap.apply_hi_model(s.cell_index, &mut d, HiModel::Snapshot);
                snap.apply_tracked_abundances(s.cell_index, &mut d);
                for (c, n) in col.iter_mut().zip(d) {
                    *c += n * s.dl_kpc * KPC_TO_CM;
                }
            }
            col
        };
        let (c17, c23) = (columns(C17), columns(C23));
        for ion in ALL_IONS {
            let i = ion.index();
            // The cast itself used the default model.
            let cast_col: f64 = cast
                .samples
                .iter()
                .map(|s| s.ion_densities[i] * s.dl_kpc * KPC_TO_CM)
                .sum();
            // (Long rays pre-slice the table in redshift, so equal to rounding, not to the bit.)
            assert!(
                (cast_col - c23[i]).abs() <= 1e-9 * c23[i].abs(),
                "{preset} {ion:?}: the cast gave {cast_col:e}, the c23-fg20 table {:e}",
                c23[i]
            );
            let (a, b) = (c17[i].max(1e-30).log10(), c23[i].max(1e-30).log10());
            println!("{preset:<4} {:<7} {a:7.3} {b:7.3} {:+.3}", ion.spec().name, b - a);
            shifted += usize::from(c17[i] > 0.0 && (b - a).abs() > 1e-3);
        }
    }
    assert!(shifted >= 16, "the two tables differ on only {shifted} ion and ray pairs");
}

/// A ray of 512 or more cells and a batch of rays read a table pre-sliced in redshift. It must be
/// the default model's too, or a long ray would carry c17-fg11 numbers under a c23-fg20 label.
#[test]
fn long_and_batched_rays_read_the_default_models_table() {
    let (n, z, ovi) = (600, 0.3, IonId::OVI.index());
    let mut snap = GasSnapshot::generate_synthetic_cgm(n, 3);
    for i in 0..n {
        (snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]) = (0.0, 0.0, i as f32);
    }
    let spec = |x: f64| RaySpec {
        origin_kpc: [x, 0.0, -0.5],
        direction: [0.0, 0.0, 1.0],
        length_kpc: n as f64,
        step_kpc: None,
        num_samples: None,
        redshift: Some(z),
        hubble_flow: false,
    };
    let index = SpatialIndex::build(&snap);
    let long = index.cast_ray(&snap, &spec(0.01));
    let batch = index.cast_rays_batch(&snap, &[spec(0.01), spec(0.02)]);
    assert!(long.samples.len() >= 512, "the ray crosses {} cells", long.samples.len());
    for rc in [&long, &batch[0]] {
        let column = |model: Option<IonizationModel>| -> f64 {
            rc.samples
                .iter()
                .map(|s| {
                    let n_ion = match model {
                        None => s.ion_densities[ovi],
                        Some(m) => all_16_ion_densities_with_model(s.nh_cm3, s.temp_k, s.z_zsun, z, m)[ovi],
                    };
                    n_ion * s.dl_kpc
                })
                .sum()
        };
        let (cast, c17, c23) = (column(None), column(Some(C17)), column(Some(C23)));
        assert!((cast / c23 - 1.0).abs() < 1e-9, "cast {cast:e}, c23-fg20 {c23:e}");
        assert!((cast / c17 - 1.0).abs() > 1e-3, "c17-fg11 {c17:e} is not told apart from {cast:e}");
    }
}
