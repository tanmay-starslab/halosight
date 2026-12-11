//! Opt-in `HiModel::Eeos` (#1517): atomic H I of eEOS cells = SH03 cold fraction x (1 - f_H2 BR06).

use cgs_core::hih2::{cell_midplane_pressure_k_cm3, f_h2_br06};
use cgs_core::ionization::{all_16_ion_densities_with_model, IonId, IonizationModel};
use cgs_core::raycast::{RaySpec, SpatialIndex};
use cgs_core::snapshot::{sh03, HiModel, HI_SOURCE_EEOS_SH03, HI_SOURCE_SNAPSHOT};
use cgs_core::{GasSnapshot, SimFormat};

const HI: usize = 0;

fn rel(a: f64, b: f64) -> f64 {
    (a - b).abs() / a.abs().max(b.abs()).max(1e-300)
}

#[test]
fn sh03_cold_fraction_matches_hand_calculation() {
    // X_H = 0.76: mu_neutral = 4 / 3.28 = 1.2195122, mu_ionised = 4 / 6.8 = 0.5882353.
    // nh = rho_th: A = 1000, u_h = 1e8 / 0.5882353 / 1001 + 1000 / 1.2195122 = 170650.17,
    // u_c = 820, u_4 = 8200 (K/mu). T_eff = 1e4 K at mu_neutral is u_eff = u_4, so u_SH = u_4 and
    // x = (170650.17 - 8200) / (170650.17 - 820) = 0.956545.
    assert!((sh03::MU_NEUTRAL - 1.2195122).abs() < 1e-6 && (sh03::MU_IONISED - 0.5882353).abs() < 1e-6);
    let x = sh03::cold_fraction(0.13, 1.0e4, sh03::MU_NEUTRAL);
    assert!((x - 0.9565448).abs() < 1e-6, "{x}");
    // nh = 1.3 (A = 1000 * 10^-0.8 = 158.489), T_eff = 2e4 K: u_h = 1066722.1 -> x = 0.9674329.
    let x = sh03::cold_fraction(1.3, 2.0e4, sh03::MU_NEUTRAL);
    assert!((x - 0.9674329).abs() < 1e-6, "{x}");
    // u_SH = u_h gives x = 0: T_eff = mu (q u_h + (1 - q) u_4) = 1.2195122 * 56935.051 = 69432.0 K.
    assert!(sh03::cold_fraction(0.13, 69_432.5, sh03::MU_NEUTRAL) < 1e-4);
    // clamps and invalid input
    assert_eq!(sh03::cold_fraction(0.13, 1.0e3, sh03::MU_NEUTRAL), 1.0);
    assert_eq!(sh03::cold_fraction(0.13, 1.0e9, sh03::MU_NEUTRAL), 0.0);
    assert!(sh03::cold_fraction(0.0, 1.0e4, 1.0).is_nan());
}

/// Demo CGM halo re-tagged as an AREPO/TNG snapshot with `x_HI`, `n_e` and one star-forming cell.
fn tng_like(sf_nh: f32, t_eff: f32) -> (GasSnapshot, usize) {
    let mut snap = GasSnapshot::load_preset("cgm", Some(20_000)).unwrap();
    snap.meta.format = SimFormat::ArepoTng;
    snap.eeos_hi = None; // the preset pass ran as a synthetic demo
    snap.x_hi = vec![0.3; snap.len()];
    snap.sfr_msun_yr = vec![0.0; snap.len()];
    snap.ne_cm3 = snap.nh_cm3.iter().map(|n| 1.16 * n).collect();
    let c = ray(&snap).samples[0].cell_index;
    snap.sfr_msun_yr[c] = 1.0;
    snap.nh_cm3[c] = sf_nh;
    snap.temp_k[c] = t_eff;
    snap.ne_cm3[c] = 0.1 * sf_nh; // x_e = 0.1: mostly neutral
    assert_eq!(snap.apply_eeos_cold_phase(), 1);
    (snap, c)
}

fn ray(snap: &GasSnapshot) -> cgs_core::raycast::RayCastResult {
    let c = snap.effective_center_kpc();
    let spec = RaySpec {
        origin_kpc: [c[0] + 20.0, c[1] + 5.0, c[2] - 200.0],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 400.0,
        step_kpc: None,
        num_samples: None,
        redshift: Some(snap.meta.redshift),
        hubble_flow: false,
    };
    SpatialIndex::build(snap).cast_ray(snap, &spec)
}

#[test]
fn eeos_cell_atomic_hi_is_cold_fraction_times_one_minus_fh2() {
    let (snap, c) = tng_like(1.3, 2.0e4);
    let (nh, t_eff) = (1.3_f32 as f64, 2.0e4_f32 as f64);
    let mu = 4.0 / (1.0 + 3.0 * 0.76 + 4.0 * 0.76 * 0.1);
    let f_cold = sh03::cold_fraction(nh, t_eff, mu);
    let f_h2 = f_h2_br06(cell_midplane_pressure_k_cm3(nh, t_eff, 0.0));
    assert!(f_cold > 0.8 && f_cold < 1.0 && f_h2 > 0.0 && f_h2 < 1.0, "{f_cold} {f_h2}");
    assert!(rel(snap.eeos_total_neutral_fraction(c).unwrap(), f_cold) < 1e-6);
    assert!(rel(snap.eeos_atomic_hi_fraction(c).unwrap(), f_cold * (1.0 - f_h2)) < 1e-6);
    // total neutral H is kept separate from the atomic fraction
    assert!(snap.eeos_total_neutral_fraction(c).unwrap() > snap.eeos_atomic_hi_fraction(c).unwrap());
    // cells outside the eEOS carry no eEOS H I
    let other = (0..snap.len()).find(|&i| i != c).unwrap();
    assert_eq!(snap.eeos_atomic_hi_fraction(other), None);
    // a repeated cold-phase pass (already clamped to T_cold) keeps the first result
    let mut again = snap.clone();
    again.apply_eeos_cold_phase();
    assert_eq!(again.eeos_atomic_hi_fraction(c), snap.eeos_atomic_hi_fraction(c));
}

#[test]
fn defaults_do_not_move_and_eeos_is_opt_in() {
    let (snap, c) = tng_like(1.3, 2.0e4);
    let mut bare = snap.clone();
    bare.eeos_hi = None;
    let idx = SpatialIndex::build(&snap);
    let spec = RaySpec {
        origin_kpc: [snap.effective_center_kpc()[0] + 20.0, snap.effective_center_kpc()[1] + 5.0, snap.effective_center_kpc()[2] - 200.0],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 400.0,
        step_kpc: None,
        num_samples: None,
        redshift: Some(snap.meta.redshift),
        hubble_flow: false,
    };
    // default (Snapshot) and Cloudy models are bit-identical with and without the eEOS data
    for m in [HiModel::Snapshot, HiModel::Cloudy] {
        let a = idx.cast_ray_with_hi_model(&snap, &spec, m);
        let b = SpatialIndex::build(&bare).cast_ray_with_hi_model(&bare, &spec, m);
        assert_eq!(a.column_densities_cm2, b.column_densities_cm2, "{m:?}");
    }
    assert_eq!(HiModel::default(), HiModel::Snapshot);
    assert_eq!(snap.hi_source_for(HiModel::Snapshot), HI_SOURCE_SNAPSHOT);
    // Eeos changes only the eEOS cell; other cells follow the snapshot rule exactly
    let base = idx.cast_ray_with_hi_model(&snap, &spec, HiModel::Snapshot);
    let eeos = idx.cast_ray_with_hi_model(&snap, &spec, HiModel::Eeos);
    assert_eq!(snap.hi_source_for(HiModel::Eeos), HI_SOURCE_EEOS_SH03);
    assert_eq!(HiModel::from_name("eeos"), Some(HiModel::Eeos));
    assert_eq!(bare.hi_source_for(HiModel::Eeos), bare.hi_source());
    for (s0, s1) in base.samples.iter().zip(&eeos.samples) {
        if s0.cell_index == c {
            let want = s1.nh_cm3.max(1e-12) * snap.eeos_atomic_hi_fraction(c).unwrap();
            assert!(rel(s1.ion_densities[HI], want) < 1e-9);
            // metal ions are untouched
            assert_eq!(s0.ion_densities[IonId::OVI.index()], s1.ion_densities[IonId::OVI.index()]);
        } else {
            assert_eq!((s0.cell_index, s0.ion_densities[HI]), (s1.cell_index, s1.ion_densities[HI]), "cell {} eeos cell {c}", s0.cell_index);
        }
    }
    // the default eEOS H I stays the cold-phase CLOUDY table value
    if let Some(s) = base.samples.iter().find(|s| s.cell_index == c) {
        let want = all_16_ion_densities_with_model(s.nh_cm3, s.temp_k, s.z_zsun, snap.meta.redshift, IonizationModel::Cloudy17Fg11)[HI];
        assert!(rel(s.ion_densities[HI], want) < 1e-9);
    }
}

/// Memo numbers of #1517 on the public TNG50-1 subhalo 488530 slim cutout (no `SFR`, so eEOS cells
/// are the n_H >= 0.10 cm^-3 proxy). Skipped when the cutout is not on disk; set
/// `HALOSIGHT_TNG50_488530_CUTOUT` to its path.
#[test]
fn tng50_488530_cutout_reproduces_memo_numbers() {
    let path = std::env::var("HALOSIGHT_TNG50_488530_CUTOUT")
        .unwrap_or_else(|_| "/scratch/tsingh65/cgm_work/data/cutout_slim_R400_sub488530.hdf5".into());
    if !std::path::Path::new(&path).exists() {
        eprintln!("skip: {path} not found");
        return;
    }
    let snap = GasSnapshot::load_from_path(&path).expect("load cutout");
    let z = snap.meta.redshift;
    let cold = |i: usize| {
        let nh = snap.nh_cm3[i] as f64;
        let d = all_16_ion_densities_with_model(nh, 1.0e3, snap.metallicity_zsun[i] as f64, z, IonizationModel::Cloudy17Fg11);
        d[HI] / nh
    };
    // The memo's proxy: n_H >= 0.10 with a fixed X_H = 0.76 (the loader uses the per-cell X_H).
    let (mut n, mut m_h, mut m_snap, mut m_cold) = (0usize, 0.0, 0.0, 0.0);
    // Cells the loader flags (per-cell X_H): snapshot rule, cold-phase upper bound, SH03 x BR06.
    let (mut n_sf, mut s_snap, mut s_cold, mut s_eeos, mut s_total) = (0usize, 0.0, 0.0, 0.0, 0.0);
    for i in 0..snap.len() {
        let mh = snap.mass_msun[i] as f64 * snap.cell_x_h(i);
        if snap.nh_cm3[i] as f64 * 0.76 / snap.cell_x_h(i) >= 0.10 {
            n += 1;
            m_h += snap.mass_msun[i] as f64 * 0.76;
            m_snap += snap.mass_msun[i] as f64 * 0.76 * (snap.x_hi[i] as f64).min(1.0);
            m_cold += snap.mass_msun[i] as f64 * 0.76 * cold(i);
        }
        if snap.is_eeos_star_forming(i) {
            n_sf += 1;
            s_snap += mh * (snap.x_hi[i] as f64).min(1.0);
            s_cold += mh * cold(i);
            s_eeos += mh * snap.eeos_atomic_hi_fraction(i).expect("eEOS cell has SH03 data");
            s_total += mh * snap.eeos_total_neutral_fraction(i).unwrap();
        }
    }
    eprintln!("memo proxy: cells {n}, H {m_h:.3e}, snapshot HI {m_snap:.3e}, cold-phase HI {m_cold:.3e}");
    eprintln!("loader eEOS cells {n_sf}: snapshot HI {s_snap:.3e}, cold-phase HI {s_cold:.3e}, SH03 total neutral {s_total:.3e}, SH03xBR06 atomic HI {s_eeos:.3e}");
    assert!((n as i64 - 150_683).abs() <= 3, "cells {n}");
    assert!((m_snap / 2.3e9 - 1.0).abs() < 0.03, "snapshot HI {m_snap:.3e}");
    assert!((m_cold / 1.1e10 - 1.0).abs() < 0.10, "cold-phase HI {m_cold:.3e}");
    // the opt-in model sits between the snapshot rule and the cold-phase upper bound
    assert!(s_snap < s_eeos && s_eeos < s_total && s_total < s_cold, "{s_snap:.3e} {s_eeos:.3e} {s_total:.3e} {s_cold:.3e}");
}
