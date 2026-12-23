//! H I and ionization-model consistency between sightlines, 2D maps and 3D volumes.
//!
//! One rule for H I everywhere: the snapshot's own x_HI (`NeutralHydrogenAbundance`) when the
//! loader filled it, else the selected CLOUDY table. Ion maps and volumes use the selected model.

use cgs_core::ionization::{all_16_ion_densities_with_model, FixedRedshiftCloudyLut, IonId, IonizationModel};
use cgs_core::maps::{render_field_map, MapField, MapMethod, MapRequest, MapWeight};
use cgs_core::projections::ProjectionCamera;
use cgs_core::raycast::{cast_compound_periodic_ray, RaySpec, SpatialIndex};
use cgs_core::snapshot::{HiModel, HI_SOURCE_CLOUDY, HI_SOURCE_SNAPSHOT};
use cgs_core::survey::{cast_sightline_survey, SurveyConfig};
use cgs_core::volume::{
    evaluate_cell_linear_snapshot_with_lut, voxelize_cube_with, VolumeField, VolumeRequest,
};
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
        // the ray caster uses the default model (c23); the map with that table gives the same H I
        assert_eq!(IonizationModel::default(), IonizationModel::Cloudy23Fg20);
        assert!(rel(cell(&lut23), s.ion_densities[HI].max(1e-30)) < 1e-9);
        let want17 = all_16_ion_densities_with_model(s.nh_cm3, s.temp_k, s.z_zsun, z, IonizationModel::Cloudy17Fg11)[HI];
        assert!(rel(cell(&lut17), want17.max(1e-30)) < 1e-9);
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

#[test]
fn compound_ray_hi_follows_snapshot_x_hi_and_star_forming_rule() {
    let mut snap = snapshot(0.25);
    let idx = SpatialIndex::build(&snap);
    let c = snap.effective_center_kpc();
    let res = cast_compound_periodic_ray(
        &snap,
        &idx,
        [c[0] + 15.0, c[1] - 10.0, c[2] - 180.0],
        [0.0, 0.0, 1.0],
        360.0,
        snap.meta.redshift,
        false,
    );
    assert!(res.ray.samples.len() > 10, "compound ray must cross halo cells");
    for s in &res.ray.samples {
        let want = s.nh_cm3.max(1e-12) * f64::from(0.25_f32);
        assert!(
            rel(s.ion_densities[HI], want) < 1e-12,
            "compound ray H I {} vs n_H x_HI {want}",
            s.ion_densities[HI]
        );
    }

    // Star-forming cell keeps cold-phase CLOUDY table H I, matching single rays and maps.
    let sf_cell = res.ray.samples[0].cell_index;
    snap.sfr_msun_yr[sf_cell] = 1.0;
    snap.nh_cm3[sf_cell] = snap.nh_cm3[sf_cell].max(1.0);
    assert_eq!(snap.apply_eeos_cold_phase(), 1);
    let idx_sf = SpatialIndex::build(&snap);
    let res_sf = cast_compound_periodic_ray(
        &snap,
        &idx_sf,
        [c[0] + 15.0, c[1] - 10.0, c[2] - 180.0],
        [0.0, 0.0, 1.0],
        360.0,
        snap.meta.redshift,
        false,
    );
    let s_sf = res_sf
        .ray
        .samples
        .iter()
        .find(|s| s.cell_index == sf_cell)
        .expect("compound ray must still hit sf_cell");
    let lut = FixedRedshiftCloudyLut::new(
        snap.meta.redshift,
        IonizationModel::Cloudy17Fg11,
        &[IonId::HI],
    );
    let want_sf = lut.ion_number_density(
        IonId::HI,
        snap.nh_cm3[sf_cell] as f64,
        snap.temp_k[sf_cell] as f64,
        snap.metallicity_zsun[sf_cell] as f64,
    );
    assert!(
        rel(s_sf.ion_densities[HI], want_sf) < 1e-6,
        "compound ray SF cell H I {} vs cold-phase table {want_sf}",
        s_sf.ion_densities[HI]
    );
}

#[test]
fn survey_hi_and_metal_ions_match_snapshot_rule_and_selected_model() {
    let native = snapshot(0.3);
    let native_idx = SpatialIndex::build(&native);
    let cfg17 = SurveyConfig {
        n_rays: 8,
        seed: 77,
        ionization_model: IonizationModel::Cloudy17Fg11,
        ..SurveyConfig::default()
    };
    let cfg23 = SurveyConfig {
        ionization_model: IonizationModel::Cloudy23Fg20,
        ..cfg17
    };
    let s17 = cast_sightline_survey(&native, &native_idx, &cfg17);
    let s23 = cast_sightline_survey(&native, &native_idx, &cfg23);
    assert_eq!(s17.entries.len(), s23.entries.len());
    assert!(!s17.entries.is_empty());

    let mut ovi_differs = false;
    for (e17, e23) in s17.entries.iter().zip(&s23.entries) {
        // With snapshot x_HI, H I column is model-independent and matches 0.3 * N_H.
        let hi17 = e17.log_n["HI"];
        let hi23 = e23.log_n["HI"];
        assert!(
            (hi17 - hi23).abs() < 1e-9,
            "native survey H I must be model-independent: c17={hi17} vs c23={hi23}"
        );
        if e17.total_nh_cm2 > 0.0 {
            let expected_log_hi = (e17.total_nh_cm2 * 0.3).log10();
            assert!(
                (hi17 - expected_log_hi).abs() < 1e-4,
                "native survey log N(HI) {hi17} vs expected {expected_log_hi}"
            );
        }
        if (e17.log_n["OVI"] - e23.log_n["OVI"]).abs() > 1e-3 {
            ovi_differs = true;
        }
    }
    assert!(
        ovi_differs,
        "survey O VI columns must differ between c17-fg11 and c23-fg20"
    );

    // Without snapshot x_HI, survey H I follows the selected CLOUDY table.
    let table = snapshot(0.0);
    let table_idx = SpatialIndex::build(&table);
    let t17 = cast_sightline_survey(&table, &table_idx, &cfg17);
    let t23 = cast_sightline_survey(&table, &table_idx, &cfg23);
    let hi_differs = t17
        .entries
        .iter()
        .zip(&t23.entries)
        .any(|(a, b)| (a.log_n["HI"] - b.log_n["HI"]).abs() > 1e-3);
    assert!(
        hi_differs,
        "table-backed survey H I must differ between c17-fg11 and c23-fg20"
    );
}

#[test]
fn volume_cubes_honour_selected_model_and_snapshot_hi_rule() {
    let vox = |snap: &GasSnapshot, field: VolumeField, model: IonizationModel| {
        let idx = SpatialIndex::build(snap);
        voxelize_cube_with(
            snap,
            &idx,
            &VolumeRequest {
                center_kpc: [0.0, 0.0, 0.0],
                half_width_kpc: 150.0,
                resolution: 16,
                field,
                redshift: Some(snap.meta.redshift),
                model,
            },
            Default::default(),
        )
    };

    let table = snapshot(0.0);
    for field in [VolumeField::Ion(IonId::HI), VolumeField::Ion(IonId::OVI)] {
        let c17 = vox(&table, field, IonizationModel::Cloudy17Fg11);
        let c23 = vox(&table, field, IonizationModel::Cloudy23Fg20);
        let differs = c17
            .data
            .iter()
            .zip(&c23.data)
            .any(|(a, b)| a.is_finite() && b.is_finite() && (a - b).abs() > 1e-3);
        assert!(differs, "volume {field:?} must differ between c17-fg11 and c23-fg20");
    }

    // With snapshot x_HI, 3D volume H I is identical under both CLOUDY models.
    let native = snapshot(0.3);
    let h17 = vox(&native, VolumeField::Ion(IonId::HI), IonizationModel::Cloudy17Fg11);
    let h23 = vox(&native, VolumeField::Ion(IonId::HI), IonizationModel::Cloudy23Fg20);
    assert!(
        h17.data
            .iter()
            .zip(&h23.data)
            .all(|(a, b)| (a.is_nan() && b.is_nan()) || (a - b).abs() < 1e-6),
        "native snapshot H I volume must not depend on CLOUDY model"
    );
}

#[test]
fn projections_hi_matches_maps_across_cloudy23_synthetic_and_eeos() {
    use cgs_core::projections::{
        project_multi_messenger_maps, ProjectionConfig, ProjectionMapKind,
    };

    // 1. Table-backed snapshot (x_hi = 0): IonColumn(HI) alone == paired with OVI under Cloudy23Fg20,
    //    and HiColumn follows Cloudy23Fg20 (differs from Cloudy17Fg11) and matches IonColumn(HI).
    let table = snapshot(0.0);
    let cam = ProjectionCamera::from_view_name(&table, "face");
    let cfg_solo_c23 = ProjectionConfig {
        maps: vec![ProjectionMapKind::IonColumn(IonId::HI)],
        size: 32,
        half_extent_kpc: 150.0,
        camera: cam,
        ionization_model: IonizationModel::Cloudy23Fg20,
    };
    let cfg_pair_c23 = ProjectionConfig {
        maps: vec![
            ProjectionMapKind::IonColumn(IonId::HI),
            ProjectionMapKind::IonColumn(IonId::OVI),
            ProjectionMapKind::HiColumn,
            ProjectionMapKind::HiMoment1,
        ],
        ..cfg_solo_c23.clone()
    };
    let cfg_c17 = ProjectionConfig {
        ionization_model: IonizationModel::Cloudy17Fg11,
        ..cfg_pair_c23.clone()
    };
    let solo_c23 = project_multi_messenger_maps(&table, &cfg_solo_c23);
    let pair_c23 = project_multi_messenger_maps(&table, &cfg_pair_c23);
    let pair_c17 = project_multi_messenger_maps(&table, &cfg_c17);

    assert_eq!(solo_c23.maps[0].values, pair_c23.maps[0].values);
    assert_ne!(
        pair_c23.maps[2].values, pair_c17.maps[2].values,
        "HiColumn must honor Cloudy23Fg20 rather than hardcoding c17-fg11"
    );
    // HiColumn and IonColumn(HI) must agree closely pixel-by-pixel.
    for (&a, &b) in pair_c23.maps[0].values.iter().zip(&pair_c23.maps[2].values) {
        if a > 1e10 || b > 1e10 {
            assert!(rel(a as f64, b as f64) < 1e-4, "IonColumn(HI)={a} vs HiColumn={b}");
        }
    }

    // 2. Synthetic demo snapshot: HiColumn must ignore placeholder x_hi and match IonColumn(HI)
    //    (CLOUDY table, not neutral_fraction() placeholder x_hi).
    let synth = GasSnapshot::load_preset("cgm", Some(4_000)).unwrap();
    assert_eq!(synth.meta.format, SimFormat::Synthetic);
    let synth_cam = ProjectionCamera::from_view_name(&synth, "face");
    let synth_bundle = project_multi_messenger_maps(
        &synth,
        &ProjectionConfig {
            maps: vec![
                ProjectionMapKind::IonColumn(IonId::HI),
                ProjectionMapKind::HiColumn,
            ],
            size: 32,
            half_extent_kpc: 150.0,
            camera: synth_cam,
            ionization_model: IonizationModel::Cloudy23Fg20,
        },
    );
    for (&a, &b) in synth_bundle.maps[0].values.iter().zip(&synth_bundle.maps[1].values) {
        if a > 1e10 || b > 1e10 {
            assert!(
                rel(a as f64, b as f64) < 1e-4,
                "Synthetic IonColumn(HI)={a} vs HiColumn={b}"
            );
        }
    }

    // 3. eEOS star-forming cells: HiColumn must match IonColumn(HI) (cold-phase CLOUDY, not eEOS x_hi).
    let mut eeos = snapshot(0.05);
    for i in 0..eeos.len() {
        eeos.sfr_msun_yr[i] = 1.0;
        eeos.nh_cm3[i] = eeos.nh_cm3[i].max(1.0);
    }
    assert!(eeos.apply_eeos_cold_phase() > 0);
    let eeos_cam = ProjectionCamera::from_view_name(&eeos, "face");
    let eeos_bundle = project_multi_messenger_maps(
        &eeos,
        &ProjectionConfig {
            maps: vec![
                ProjectionMapKind::IonColumn(IonId::HI),
                ProjectionMapKind::HiColumn,
            ],
            size: 32,
            half_extent_kpc: 150.0,
            camera: eeos_cam,
            ionization_model: IonizationModel::Cloudy23Fg20,
        },
    );
    for (&a, &b) in eeos_bundle.maps[0].values.iter().zip(&eeos_bundle.maps[1].values) {
        if a > 1e10 || b > 1e10 {
            assert!(
                rel(a as f64, b as f64) < 1e-4,
                "eEOS IonColumn(HI)={a} vs HiColumn={b}"
            );
        }
    }
}

#[test]
fn hi_model_cloudy_overrides_snapshot_x_hi_and_reports_source() {
    let snap = snapshot(0.3);
    assert_eq!(snap.hi_source_for(HiModel::Snapshot), HI_SOURCE_SNAPSHOT);
    assert_eq!(snap.hi_source_for(HiModel::Cloudy), HI_SOURCE_CLOUDY);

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
    let idx = SpatialIndex::build(&snap);
    let rc_snap = idx.cast_ray_with_hi_model(&snap, &spec, HiModel::Snapshot);
    let rc_cloudy = idx.cast_ray_with_hi_model(&snap, &spec, HiModel::Cloudy);
    assert_eq!(rc_snap.samples.len(), rc_cloudy.samples.len());
    assert!(rc_snap.samples.len() > 20);

    let z = snap.meta.redshift;
    let mut differs = false;
    for (s_snap, s_cloudy) in rc_snap.samples.iter().zip(&rc_cloudy.samples) {
        let want_snap = s_snap.nh_cm3.max(1e-12) * f64::from(0.3_f32);
        assert!(rel(s_snap.ion_densities[HI], want_snap) < 1e-12);
        let want_cloudy = all_16_ion_densities_with_model(
            s_cloudy.nh_cm3,
            s_cloudy.temp_k,
            s_cloudy.z_zsun,
            z,
            IonizationModel::default(),
        )[HI];
        assert!(rel(s_cloudy.ion_densities[HI], want_cloudy) < 1e-9);
        // Metal ions must be identical under Snapshot vs Cloudy HiModel.
        assert!(rel(s_snap.ion_densities[IonId::OVI.index()], s_cloudy.ion_densities[IonId::OVI.index()]) < 1e-12);
        differs |= rel(s_snap.ion_densities[HI], s_cloudy.ion_densities[HI]) > 1e-2;
    }
    assert!(differs, "HiModel::Cloudy must differ from forced snapshot x_HI=0.3");
}
