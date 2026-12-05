//! Tracked element abundances (`GFM_Metals`, FIRE-2 / EAGLE element fractions) in the live ray
//! caster, compound rays, maps and volumes (#1448). Before, only a helper with no caller used them;
//! every sightline used solar ratios x Z / Z_sun.

use cgs_core::ionization::{
    tracked_abundance_scale, tracked_number_ratio, ElementMassFractions, IonId, ALL_IONS, ION_SPECS,
};
use cgs_core::raycast::{RaySpec, SpatialIndex};
use cgs_core::snapshot::{
    ElementAbundances, ABUNDANCE_SOURCE_SOLAR_SCALED, ABUNDANCE_SOURCE_TRACKED,
};
use cgs_core::volume::{evaluate_cell_linear_snapshot_with_lut, VolumeField};
use cgs_core::{GasSnapshot, SimFormat};

/// Asplund et al. (2009, ARA&A 47, 481): present-day photosphere X = 0.7381 (Table 4),
/// log eps(C) = 8.43, log eps(O) = 8.69 (Table 1).
const ASPLUND09_X: f64 = 0.7381;
const ASPLUND09_C: f64 = 8.43;
const ASPLUND09_O: f64 = 8.69;
const M_H_AMU: f64 = 1.00794;

/// Mass fraction of an element with number ratio `n_x_over_n_h` and atomic mass `m_amu`.
fn mass_fraction(n_x_over_n_h: f64, m_amu: f64, x_h: f64) -> f64 {
    n_x_over_n_h * (m_amu / M_H_AMU) * x_h
}

#[test]
fn solar_mass_fractions_give_solar_number_ratios() {
    let (c, o) = (IonId::CIV.spec(), IonId::OVI.spec());
    let el = ElementMassFractions {
        c: mass_fraction(10f64.powf(ASPLUND09_C - 12.0), c.mass_amu, ASPLUND09_X),
        o: mass_fraction(10f64.powf(ASPLUND09_O - 12.0), o.mass_amu, ASPLUND09_X),
        ..Default::default()
    };
    let rc = tracked_number_ratio(IonId::CIV, ASPLUND09_X, el).unwrap();
    let ro = tracked_number_ratio(IonId::OVI, ASPLUND09_X, el).unwrap();
    assert!((rc.log10() - (ASPLUND09_C - 12.0)).abs() < 1e-12);
    assert!((ro.log10() - (ASPLUND09_O - 12.0)).abs() < 1e-12);
    // The table's solar ratios are Asplund (2009), so a solar cell at Z = Z_sun is unchanged ...
    for ion in [IonId::CII, IonId::CIV, IonId::OVI, IonId::OVII] {
        let s = tracked_abundance_scale(ion, 1.0, ASPLUND09_X, el);
        assert!(s.log10().abs() < 0.002, "{ion:?}: {:.4} dex", s.log10());
    }
    // ... and without a per-cell X_H the 0.76 default shifts it by log10(0.7381 / 0.76).
    let s = tracked_abundance_scale(IonId::CIV, 1.0, f64::NAN, el);
    assert!((s.log10() - (ASPLUND09_X / 0.76).log10()).abs() < 0.002);
    // H I and untracked elements are never rescaled; Z <= 0 cannot be rescaled.
    assert_eq!(
        tracked_abundance_scale(IonId::HI, 1.0, ASPLUND09_X, el),
        1.0
    );
    assert_eq!(
        tracked_abundance_scale(IonId::MgII, 1.0, ASPLUND09_X, el),
        1.0
    );
    assert_eq!(
        tracked_abundance_scale(IonId::CIV, 0.0, ASPLUND09_X, el),
        1.0
    );
}

fn snapshot() -> GasSnapshot {
    let mut snap = GasSnapshot::load_preset("cgm", Some(20_000)).unwrap();
    snap.meta.format = SimFormat::NumpyNpz;
    snap.sfr_msun_yr = vec![0.0; snap.len()];
    snap
}

/// Element fractions equal to the solar-scaled abundance times `k_c` (carbon), `k_o` (oxygen)
/// and 1 for the rest, at X_H = 0.76 (what the live path assumes).
fn with_fractions(mut snap: GasSnapshot, k_c: f64, k_o: f64) -> GasSnapshot {
    let frac = |ion: IonId, k: f64| -> Vec<f32> {
        let s = ion.spec();
        snap.metallicity_zsun
            .iter()
            .map(|&z| (k * mass_fraction(s.solar_abundance * z as f64, s.mass_amu, 0.76)) as f32)
            .collect()
    };
    let el = ElementAbundances {
        c_frac: frac(IonId::CIV, k_c),
        n_frac: frac(IonId::NV, 1.0),
        o_frac: frac(IonId::OVI, k_o),
        ne_frac: frac(IonId::NeVIII, 1.0),
        mg_frac: frac(IonId::MgII, 1.0),
        si_frac: frac(IonId::SiIV, 1.0),
        fe_frac: frac(IonId::FeII, 1.0),
        h_frac: Vec::new(), // not stored: the 0.76 the fractions were built with
    };
    snap.element_abundances = Some(el);
    snap
}

fn rel(a: f64, b: f64) -> f64 {
    (a - b).abs() / a.abs().max(b.abs()).max(1e-300)
}

#[test]
fn rays_and_maps_use_tracked_element_fractions() {
    let base = snapshot();
    let tracked = with_fractions(base.clone(), 2.0, 0.5);
    assert_eq!(base.abundance_source(), ABUNDANCE_SOURCE_SOLAR_SCALED);
    assert_eq!(tracked.abundance_source(), ABUNDANCE_SOURCE_TRACKED);

    let c = base.effective_center_kpc();
    let spec = RaySpec {
        origin_kpc: [c[0] + 20.0, c[1] + 5.0, c[2] - 200.0],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 400.0,
        step_kpc: None,
        num_samples: None,
        redshift: Some(base.meta.redshift),
        hubble_flow: false,
    };
    let index = SpatialIndex::build(&base);
    let r0 = index.cast_ray(&base, &spec);
    let r1 = index.cast_ray(&tracked, &spec);
    assert!(r0.samples.len() > 20, "ray must cross the halo");
    let col =
        |r: &cgs_core::raycast::RayCastResult, ion: IonId| r.column_densities_cm2[ion.index()];
    // f32 storage of the fractions: ~1e-7 per cell
    for (ion, k) in [
        (IonId::CIV, 2.0),
        (IonId::CII, 2.0),
        (IonId::OVI, 0.5),
        (IonId::MgII, 1.0),
        (IonId::HI, 1.0),
    ] {
        assert!(col(&r0, ion) > 0.0);
        assert!(
            rel(col(&r1, ion), k * col(&r0, ion)) < 1e-5,
            "{ion:?}: {} vs {k} x {}",
            col(&r1, ion),
            col(&r0, ion)
        );
    }

    // 2D maps and 3D volumes evaluate the same per-cell densities as the ray.
    let z = base.meta.redshift;
    let lut = cgs_core::ionization::FixedRedshiftCloudyLut::new(
        z,
        cgs_core::ionization::IonizationModel::Cloudy17Fg11,
        &ALL_IONS,
    );
    for s in r1.samples.iter().filter(|s| s.z_zsun >= 1e-6) {
        for ion in [IonId::CIV, IonId::OVI] {
            let cell = evaluate_cell_linear_snapshot_with_lut(
                VolumeField::Ion(ion),
                &tracked,
                s.cell_index,
                z,
                Some(&lut),
            );
            let ray = s.ion_densities[ion.index()];
            if ray > 1e-25 {
                assert!(
                    rel(cell, ray) < 1e-4,
                    "{ion:?} cell {}: map {cell} vs ray {ray}",
                    s.cell_index
                );
            }
        }
    }
    assert_eq!(ION_SPECS.len(), ALL_IONS.len());
}

#[test]
fn incomplete_element_arrays_fall_back_to_solar_scaled() {
    let base = snapshot();
    let mut bad = with_fractions(base.clone(), 2.0, 0.5);
    bad.element_abundances.as_mut().unwrap().fe_frac.pop();
    assert_eq!(bad.abundance_source(), ABUNDANCE_SOURCE_SOLAR_SCALED);
    let z = base.meta.redshift;
    assert_eq!(
        bad.cell_ion_densities(0, z, None),
        base.cell_ion_densities(0, z, None)
    );
}

#[test]
fn stored_per_cell_x_h_sets_the_number_ratio() {
    // n_X / n_H = (X_el / X_H)(m_H / m_X): fractions built at X_H = 0.76 but stored with X_H = 0.70
    // must raise every tracked metal by 0.76 / 0.70 and leave H I alone.
    let base = with_fractions(snapshot(), 1.0, 1.0);
    let mut xh = base.clone();
    xh.element_abundances.as_mut().unwrap().h_frac = vec![0.70; xh.len()];
    let z = base.meta.redshift;
    let i = (0..base.len())
        .find(|&i| base.cell_ion_densities(i, z, None)[IonId::CIV.index()] > 0.0)
        .unwrap();
    let (a, b) = (
        base.cell_ion_densities(i, z, None),
        xh.cell_ion_densities(i, z, None),
    );
    for ion in [IonId::CIV, IonId::OVI, IonId::MgII] {
        assert!(
            rel(b[ion.index()], a[ion.index()] * 0.76 / 0.70_f32 as f64) < 1e-6,
            "{ion:?}"
        );
    }
    assert_eq!(a[IonId::HI.index()], b[IonId::HI.index()]);
}

#[test]
fn fits_ion_export_uses_tracked_element_fractions() {
    // The FITS ion map must carry the same abundances as the in-app map and ray (#1448).
    use cgs_core::fits_export::{project_snapshot_2d_fits_field, Fits2DField, FitsProjectionAxis};
    let base = snapshot();
    let tracked = with_fractions(base.clone(), 2.0, 0.5);
    let (c, z) = (base.effective_center_kpc(), base.meta.redshift);
    let map = |s: &GasSnapshot, ion: IonId| -> f64 {
        project_snapshot_2d_fits_field(
            s,
            Fits2DField::Ion(ion),
            FitsProjectionAxis::Z,
            32,
            32,
            150.0,
            c,
            z,
        )
        .iter()
        .map(|&v| v as f64)
        .sum()
    };
    for (ion, k) in [
        (IonId::CIV, 2.0),
        (IonId::OVI, 0.5),
        (IonId::MgII, 1.0),
        (IonId::HI, 1.0),
    ] {
        let (a, b) = (map(&base, ion), map(&tracked, ion));
        assert!(a > 0.0 && rel(b, k * a) < 1e-4, "{ion:?}: {b} vs {k} x {a}");
    }
}
