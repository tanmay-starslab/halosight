//! H I and ionization-model consistency between sightlines, 2D maps and 3D volumes.
//!
//! One rule for H I everywhere: the snapshot's own x_HI (`NeutralHydrogenAbundance`) when the
//! loader filled it, else the selected CLOUDY table. Ion maps and volumes use the selected model.

use cgs_core::ionization::{all_16_ion_densities_with_model, FixedRedshiftCloudyLut, IonId, IonizationModel};
use cgs_core::maps::{render_field_map, MapField, MapMethod, MapRequest, MapWeight};
use cgs_core::projections::ProjectionCamera;
use cgs_core::raycast::{RaySpec, SpatialIndex};
use cgs_core::snapshot::{HI_SOURCE_CLOUDY, HI_SOURCE_SNAPSHOT};
use cgs_core::volume::{evaluate_cell_linear_snapshot_with_lut, VolumeField};
use cgs_core::{GasSnapshot, SimFormat};

const KPC_TO_CM: f64 = 3.085677581491367e21;
const HI: usize = 0;

/// Demo CGM halo re-tagged as loaded data, so its `x_hi` counts as snapshot output.
fn snapshot(x_hi: f32) -> GasSnapshot {
    let mut snap = GasSnapshot::load_preset("cgm", Some(20_000)).unwrap();
    snap.meta.format = SimFormat::NumpyNpz;
    snap.x_hi = vec![x_hi; snap.len()];
    // no star-forming cells: those keep the cold-phase table H I (tested below)
    snap.sfr_msun_yr = vec![0.0; snap.len()];
    snap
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

fn rel(a: f64, b: f64) -> f64 {
    (a - b).abs() / a.abs().max(b.abs()).max(1e-300)
}

#[test]
fn sightline_hi_uses_snapshot_x_hi_like_maps_and_volumes() {
    assert_eq!(IonId::HI.index(), HI);
    let snap = snapshot(0.3);
    assert_eq!(snap.hi_source(), HI_SOURCE_SNAPSHOT);
    let z = snap.meta.redshift;
    let rc = ray(&snap);
    assert!(rc.samples.len() > 20, "ray must cross the halo");
    let mut col = 0.0;
    for s in &rc.samples {
        let want = s.nh_cm3.max(1e-12) * f64::from(0.3_f32);
        assert!(rel(s.ion_densities[HI], want) < 1e-12, "ray H I {} vs n_H x_HI {want}", s.ion_densities[HI]);
        for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            let lut = FixedRedshiftCloudyLut::new(z, model, &[IonId::HI]);
            let map = evaluate_cell_linear_snapshot_with_lut(
                VolumeField::Ion(IonId::HI),
                &snap,
                s.cell_index,
                z,
                Some(&lut),
            );
            assert!(rel(map, s.ion_densities[HI]) < 1e-12, "{model:?}: map {map} vs ray {}", s.ion_densities[HI]);
        }
        col += want * s.dl_kpc * KPC_TO_CM;
    }
    assert!(rel(rc.column_densities_cm2[HI], col) < 1e-9);
}

#[test]
fn without_x_hi_maps_follow_the_selected_cloudy_model() {
    let snap = snapshot(0.0);
    assert_eq!(snap.hi_source(), HI_SOURCE_CLOUDY);
    let z = snap.meta.redshift;
    let rc = ray(&snap);
    let lut17 = FixedRedshiftCloudyLut::new(z, IonizationModel::Cloudy17Fg11, &[IonId::HI]);
    let lut23 = FixedRedshiftCloudyLut::new(z, IonizationModel::Cloudy23Fg20, &[IonId::HI]);
    let mut differs = false;
    for s in &rc.samples {
        let cell = |lut| {
            evaluate_cell_linear_snapshot_with_lut(VolumeField::Ion(IonId::HI), &snap, s.cell_index, z, Some(lut))
        };
        // the ray caster is c17; the map with the c17 table gives the same H I
        assert!(rel(cell(&lut17), s.ion_densities[HI].max(1e-30)) < 1e-9);
        let want23 = all_16_ion_densities_with_model(s.nh_cm3, s.temp_k, s.z_zsun, z, IonizationModel::Cloudy23Fg20)[HI];
        assert!(rel(cell(&lut23), want23.max(1e-30)) < 1e-9);
        differs |= rel(cell(&lut23), cell(&lut17)) > 1e-3;
    }
    assert!(differs, "c23.01/FG20 and c17.03/FG11 H I must differ somewhere on the ray");
}

#[test]
fn field_maps_honour_and_label_the_model() {
    let map = |snap: &GasSnapshot, field: &str, model| {
        render_field_map(
            snap,
            &MapRequest {
                field: MapField::from_name(field).unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::Column,
                camera: ProjectionCamera::from_view_name(snap, "face"),
                half_extent_kpc: 150.0,
                box_rvir: None,
                depth_kpc: None,
                n_pix: 32,
                deposition: Default::default(),
                model,
            },
        )
        .unwrap()
    };
    let same = |a: &[f32], b: &[f32]| a.iter().zip(b).all(|(x, y)| x == y || (x.is_nan() && y.is_nan()));

    let table = snapshot(0.0);
    for field in ["HI", "OVI"] {
        let m17 = map(&table, field, IonizationModel::Cloudy17Fg11);
        let m23 = map(&table, field, IonizationModel::Cloudy23Fg20);
        assert_eq!((m17.model, m23.model), ("c17-fg11", "c23-fg20"));
        assert_eq!(m23.model_label, "CLOUDY c23.01 / FG20");
        assert_eq!(m23.hi_source, HI_SOURCE_CLOUDY);
        assert!(!same(&m17.values, &m23.values), "{field} map ignores the model");
    }

    // with snapshot x_HI the H I map is model independent, the metal-ion map is not
    let native = snapshot(0.3);
    let h17 = map(&native, "HI", IonizationModel::Cloudy17Fg11);
    let h23 = map(&native, "HI", IonizationModel::Cloudy23Fg20);
    assert_eq!(h23.hi_source, HI_SOURCE_SNAPSHOT);
    assert!(same(&h17.values, &h23.values));
}

#[test]
fn synthetic_placeholder_x_hi_is_not_snapshot_output() {
    let snap = GasSnapshot::load_preset("cgm", Some(2_000)).unwrap();
    assert!(snap.x_hi.iter().any(|&x| x > 0.0));
    assert_eq!(snap.hi_source(), HI_SOURCE_CLOUDY);
    assert_eq!(snap.snapshot_x_hi(0), None);
}

#[test]
fn star_forming_cells_keep_the_cold_phase_table_hi() {
    // TNG's NeutralHydrogenAbundance in eEOS cells uses the effective temperature (#1517), so
    // star-forming cells take H I from the CLOUDY table at the reconstructed cold-phase T.
    let mut snap = snapshot(0.3);
    let c = ray(&snap).samples[0].cell_index;
    snap.sfr_msun_yr[c] = 1.0;
    snap.nh_cm3[c] = snap.nh_cm3[c].max(1.0);
    assert_eq!(snap.apply_eeos_cold_phase(), 1);
    assert!(snap.is_eeos_star_forming(c));
    assert_eq!(snap.snapshot_x_hi(c), None);
    assert_eq!(snap.hi_source(), HI_SOURCE_SNAPSHOT);

    let z = snap.meta.redshift;
    let lut = FixedRedshiftCloudyLut::new(z, IonizationModel::Cloudy17Fg11, &[IonId::HI]);
    let (nh, t, zm) = (snap.nh_cm3[c] as f64, snap.temp_k[c] as f64, snap.metallicity_zsun[c] as f64);
    let want = lut.ion_number_density(IonId::HI, nh, t, zm);
    assert!(want > 0.5 * nh * 0.3, "cold-phase table H I {want} should be near neutral");
    let map = evaluate_cell_linear_snapshot_with_lut(VolumeField::Ion(IonId::HI), &snap, c, z, Some(&lut));
    assert!(rel(map, want) < 1e-9, "map {map} vs table {want}");
    let s = ray(&snap).samples.into_iter().find(|s| s.cell_index == c).unwrap();
    assert!(rel(s.ion_densities[HI], want) < 1e-6, "ray {} vs table {want}", s.ion_densities[HI]);
    // the other cells still follow the snapshot
    let other = ray(&snap).samples.into_iter().find(|s| s.cell_index != c).unwrap();
    assert!(rel(other.ion_densities[HI], other.nh_cm3.max(1e-12) * f64::from(0.3_f32)) < 1e-12);
}
