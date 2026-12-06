//! Regression tests for Issue #335: verify that every audited spatial module in `cgs-core`
//! uses `GasSnapshot::effective_center_kpc()` rather than raw `meta.center_kpc` on
//! bridge-recentered snapshots (cells centered near `[0, 0, 0]` while `meta.center_kpc` holds
//! the large cosmological box coordinate like `[25000, 12000, 31000]`).

use cgs_core::adaptive_svo::{AdaptiveSvo, AdaptiveSvoConfig};
use cgs_core::agn_smbh::{compute_agn_scaling_and_feedback, AgnScalingRequest};
use cgs_core::chem_evo::extract_snapshot_metal_budget;
use cgs_core::cosmic_rays::{analyze_cosmic_rays, CosmicRayTransportRequest};
use cgs_core::dust_pol::{synthesize_dust_polarization, DustPolRequest};
use cgs_core::frb_tomography::raytrace_snapshot_halo_profile;
use cgs_core::galaxy_props::{compute_galaxy_kinematics, GalaxyKinematicsRequest};
use cgs_core::hih2::{compute_hih2_and_ks, HiH2Request};
use cgs_core::lya_mcrt::{run_lya_snapshot_mcrt, LyaSnapshotRequest};
use cgs_core::mhd_topology::{analyze_mhd_topology, MhdAnalysisRequest};
use cgs_core::ml_phase_space::extract_samples_from_snapshot;
use cgs_core::mock_sps::{synthesize_mock_sps, MockSpsRequest, SpsGalaxyPreset};
use cgs_core::outflows::{analyze_outflows, OutflowAnalysisRequest};
use cgs_core::radio::{compute_synchrotron_maps, SynchrotronRequest};
use cgs_core::raycast::SpatialIndex;
use cgs_core::selection::{
    evaluate_subsets, voxelize_subset_mask, SelectionField, SelectionPredicate, SubsetOp,
    SubsetSpec,
};
use cgs_core::shocks::{
    analyze_rps, analyze_shocks, detect_xray_cavities_from_snapshot, RpsAnalysisRequest,
    ShockAnalysisRequest, XrayCavityRequest,
};
use cgs_core::snapshot::{GasSnapshot, StarParticles};
use cgs_core::transients::extract_snapshot_ism_environment;
use cgs_core::voronoi_render::LocalVoronoiIndex;
use cgs_core::xrism_sz::{
    compute_xrism_sz_hydrostatic, XrismClusterPreset, XrismSzHydrostaticRequest,
};

const BRIDGE_BOX_CENTER: [f64; 3] = [25_000.0, 12_000.0, 31_000.0];

fn make_local_and_bridge_pair(n_cells: usize, seed: u64) -> (GasSnapshot, GasSnapshot) {
    let mut local = GasSnapshot::generate_synthetic_cgm(n_cells, seed);
    local.meta.center_kpc = [0.0, 0.0, 0.0];

    let mut bridged = local.clone();
    bridged.meta.center_kpc = BRIDGE_BOX_CENTER;
    (local, bridged)
}

fn attach_synthetic_stars(snap: &mut GasSnapshot) {
    let n = 64usize;
    let mut x = Vec::with_capacity(n);
    let mut y = Vec::with_capacity(n);
    let mut z = Vec::with_capacity(n);
    let mut vx = Vec::with_capacity(n);
    let mut vy = Vec::with_capacity(n);
    let mut vz = Vec::with_capacity(n);
    let mut mass = Vec::with_capacity(n);
    let mut age = Vec::with_capacity(n);
    let mut metal = Vec::with_capacity(n);
    let mut hsml = Vec::with_capacity(n);
    for i in 0..n {
        let theta = std::f64::consts::TAU * (i as f64) / (n as f64);
        let r = 1.5 + 0.15 * (i % 10) as f64;
        x.push((r * theta.cos()) as f32);
        y.push((r * theta.sin()) as f32);
        z.push((((i % 5) as f64 - 2.0) * 0.2) as f32);
        vx.push((-180.0 * theta.sin()) as f32);
        vy.push((180.0 * theta.cos()) as f32);
        vz.push(5.0_f32);
        mass.push(1.0e7_f32);
        age.push(0.05_f32);
        metal.push(1.0_f32);
        hsml.push(0.5_f32);
    }
    snap.stars = Some(StarParticles {
        x_kpc: x,
        y_kpc: y,
        z_kpc: z,
        vx_kms: vx,
        vy_kms: vy,
        vz_kms: vz,
        mass_msun: mass,
        age_gyr: age,
        metallicity_zsun: metal,
        hsml_kpc: hsml,
        lum_g: Vec::new(),
        lum_r: Vec::new(),
        lum_i: Vec::new(),
    });
}

#[test]
fn adaptive_svo_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 101);
    let svo_local = AdaptiveSvo::build(&local, AdaptiveSvoConfig::default());
    let svo_bridged = AdaptiveSvo::build(&bridged, AdaptiveSvoConfig::default());
    assert_eq!(svo_local.domain_center_kpc, [0.0, 0.0, 0.0]);
    assert_eq!(svo_bridged.domain_center_kpc, svo_local.domain_center_kpc);
    assert!(
        (svo_bridged.domain_half_size_kpc - svo_local.domain_half_size_kpc).abs() < 1e-6,
        "bridge SVO domain half-size should match local"
    );
}

#[test]
fn agn_smbh_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 102);
    let req = AgnScalingRequest::default();
    let res_local = compute_agn_scaling_and_feedback(Some(&local), &req);
    let res_bridged = compute_agn_scaling_and_feedback(Some(&bridged), &req);
    assert_eq!(res_bridged.from_active_snapshot, res_local.from_active_snapshot);
    assert!((res_local.ambient_ne_cm3 - res_bridged.ambient_ne_cm3).abs() < 1e-12);
    assert!((res_local.ambient_temp_k - res_bridged.ambient_temp_k).abs() < 1e-6);
}

#[test]
fn chem_evo_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 103);
    let res_local = extract_snapshot_metal_budget(&local, "local");
    let res_bridged = extract_snapshot_metal_budget(&bridged, "bridged");
    assert!(res_bridged.m_z_ism_gas_msun > 0.0 || res_bridged.m_z_cgm_cool_msun > 0.0);
    assert!((res_local.m_z_ism_gas_msun - res_bridged.m_z_ism_gas_msun).abs() < 1e-6);
    assert!((res_local.m_z_cgm_hot_msun - res_bridged.m_z_cgm_hot_msun).abs() < 1e-6);
}

#[test]
fn cosmic_rays_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 104);
    let req = CosmicRayTransportRequest::default();
    let res_local = analyze_cosmic_rays(&req, Some((&local, "local")));
    let res_bridged = analyze_cosmic_rays(&req, Some((&bridged, "bridged")));
    assert_eq!(res_local.shells.len(), res_bridged.shells.len());
    for (a, b) in res_local.shells.iter().zip(res_bridged.shells.iter()) {
        assert!((a.p_cr_cgs - b.p_cr_cgs).abs() <= 1e-12 * a.p_cr_cgs.abs().max(1.0));
        assert!((a.nh_cm3 - b.nh_cm3).abs() <= 1e-12 * a.nh_cm3.abs().max(1.0));
    }
}

#[test]
fn dust_pol_centers_on_bridge_snapshot() {
    use cgs_core::dust_pol::DustPolPreset;
    let (local, bridged) = make_local_and_bridge_pair(512, 105);
    let req = DustPolRequest {
        map_size: 24,
        ..DustPolRequest::from_preset(DustPolPreset::ActiveSnapshot)
    };
    let res_local = synthesize_dust_polarization(Some(&local), &req);
    let res_bridged = synthesize_dust_polarization(Some(&bridged), &req);
    assert_eq!(res_local.preset_id, "active_snapshot");
    assert_eq!(res_bridged.preset_id, "active_snapshot");
    assert!(
        res_local.stokes_i_mjy_sr.iter().any(|&v| v > 0.0),
        "ActiveSnapshot synthesis should produce non-zero Stokes I"
    );
    assert_eq!(res_local.mean_nh_cm3.len(), res_bridged.mean_nh_cm3.len());
    for (a, b) in res_local.mean_nh_cm3.iter().zip(res_bridged.mean_nh_cm3.iter()) {
        assert!((a - b).abs() <= 1e-9 * a.abs().max(1.0));
    }
}

#[test]
fn frb_tomography_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 106);
    let idx_local = SpatialIndex::build(&local);
    let idx_bridged = SpatialIndex::build(&bridged);
    let grid = [0.2, 0.5, 1.0];
    let res_local = raytrace_snapshot_halo_profile(&local, &idx_local, "local", &grid, 4, 1.4);
    let res_bridged =
        raytrace_snapshot_halo_profile(&bridged, &idx_bridged, "bridged", &grid, 4, 1.4);
    assert_eq!(res_local.bins.len(), res_bridged.bins.len());
    for (a, b) in res_local.bins.iter().zip(res_bridged.bins.iter()) {
        assert!((a.dm_pc_cm3 - b.dm_pc_cm3).abs() < 1e-9);
    }
}

#[test]
fn galaxy_props_and_hih2_center_on_bridge_snapshot() {
    let (mut local, mut bridged) = make_local_and_bridge_pair(512, 107);
    attach_synthetic_stars(&mut local);
    attach_synthetic_stars(&mut bridged);

    let kin_local = compute_galaxy_kinematics(&local, &GalaxyKinematicsRequest::default());
    let kin_bridged = compute_galaxy_kinematics(&bridged, &GalaxyKinematicsRequest::default());
    assert!(kin_bridged.r_half_star_kpc > 0.0);
    for k in 0..3 {
        assert!((kin_local.center_kpc[k] - kin_bridged.center_kpc[k]).abs() < 1e-6);
    }
    assert!((kin_local.r_half_star_kpc - kin_bridged.r_half_star_kpc).abs() < 1e-9);
    assert!((kin_local.circ_above_07_frac - kin_bridged.circ_above_07_frac).abs() < 1e-9);
    assert!((kin_local.kappa_rot - kin_bridged.kappa_rot).abs() < 1e-9);

    // Missing-stars path must also center near [0, 0, 0] and match local parity
    let mut local_no_stars = local.clone();
    local_no_stars.stars = None;
    let mut bridged_no_stars = bridged.clone();
    bridged_no_stars.stars = None;
    let kin_local_ns = compute_galaxy_kinematics(&local_no_stars, &GalaxyKinematicsRequest::default());
    let kin_bridged_ns =
        compute_galaxy_kinematics(&bridged_no_stars, &GalaxyKinematicsRequest::default());
    for k in 0..3 {
        assert!(kin_bridged_ns.center_kpc[k].abs() < 1.0);
        assert!((kin_local_ns.center_kpc[k] - kin_bridged_ns.center_kpc[k]).abs() < 1e-9);
    }

    let hih2_local = compute_hih2_and_ks(&local, &HiH2Request::default());
    let hih2_bridged = compute_hih2_and_ks(&bridged, &HiH2Request::default());
    assert!(hih2_bridged.m_hi_msun + hih2_bridged.m_h2_msun > 0.0);
    assert!((hih2_local.m_hi_msun - hih2_bridged.m_hi_msun).abs() < 1e-6);
    assert!((hih2_local.m_h2_msun - hih2_bridged.m_h2_msun).abs() < 1e-6);
    assert!(!hih2_bridged.radial_profile.is_empty());
    assert_eq!(
        hih2_local.radial_profile.len(),
        hih2_bridged.radial_profile.len()
    );
    for (a, b) in hih2_local
        .radial_profile
        .iter()
        .zip(hih2_bridged.radial_profile.iter())
    {
        assert!((a.sigma_gas_msun_pc2 - b.sigma_gas_msun_pc2).abs() <= 1e-9 * a.sigma_gas_msun_pc2.abs().max(1.0));
        assert!((a.f_h2 - b.f_h2).abs() < 1e-9);
    }
}

#[test]
fn lya_mcrt_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 108);
    let req = LyaSnapshotRequest {
        n_photons: 64,
        n_shells: 8,
        seed: 42,
        ..LyaSnapshotRequest::default()
    };
    let res_local = run_lya_snapshot_mcrt(&local, &req).expect("local lya mcrt");
    let res_bridged = run_lya_snapshot_mcrt(&bridged, &req).expect("bridged lya mcrt");
    assert!((res_local.f_esc_lya - res_bridged.f_esc_lya).abs() < 1e-9);
    assert!((res_local.delta_v_peak_kms - res_bridged.delta_v_peak_kms).abs() < 1e-9);
}

#[test]
fn mhd_topology_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 109);
    let req = MhdAnalysisRequest {
        grid_n: 16,
        half_extent_kpc: Some(120.0),
        ..MhdAnalysisRequest::default()
    };
    let res_local = analyze_mhd_topology(&local, &req);
    let res_bridged = analyze_mhd_topology(&bridged, &req);
    assert!((res_local.turbulence.mean_beta - res_bridged.turbulence.mean_beta).abs() < 1e-9);
}

#[test]
fn ml_phase_space_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 110);
    let samples_local = extract_samples_from_snapshot(&local, 256, 7);
    let samples_bridged = extract_samples_from_snapshot(&bridged, 256, 7);
    assert_eq!(samples_local.len(), samples_bridged.len());
    for (a, b) in samples_local.iter().zip(samples_bridged.iter()) {
        assert!((a.vr_kms - b.vr_kms).abs() < 1e-9);
        assert!((a.x_kpc - b.x_kpc).abs() < 1e-9);
    }
}

#[test]
fn mock_sps_centers_on_bridge_snapshot() {
    let (mut local, mut bridged) = make_local_and_bridge_pair(512, 111);
    attach_synthetic_stars(&mut local);
    attach_synthetic_stars(&mut bridged);
    let req = MockSpsRequest {
        preset: SpsGalaxyPreset::ActiveSnapshot,
        image_size: 24,
        ..MockSpsRequest::default()
    };
    let res_local = synthesize_mock_sps(&req, Some(&local));
    let res_bridged = synthesize_mock_sps(&req, Some(&bridged));
    assert!(res_bridged.used_active_snapshot);
    assert_eq!(res_local.used_active_snapshot, res_bridged.used_active_snapshot);
    assert!(
        res_bridged.sfr_100myr_msun_yr > 0.0,
        "young snapshot stars (age=0.05 Gyr) must contribute non-zero SFR_100Myr"
    );
    assert!(res_bridged.total_mstar_msun > 0.0);
    assert!((res_local.total_mstar_msun - res_bridged.total_mstar_msun).abs() <= 1e-6 * res_local.total_mstar_msun.max(1.0));
    assert!((res_local.sfr_100myr_msun_yr - res_bridged.sfr_100myr_msun_yr).abs() <= 1e-9 * res_local.sfr_100myr_msun_yr.max(1.0));
    assert_eq!(res_local.radial_bins.len(), res_bridged.radial_bins.len());
    assert!(!res_bridged.radial_bins.is_empty());
    assert_eq!(res_local.rgb_observed, res_bridged.rgb_observed);
}

#[test]
fn outflows_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 112);
    let req = OutflowAnalysisRequest::default();
    let res_local = analyze_outflows(&local, &req, "local");
    let res_bridged = analyze_outflows(&bridged, &req, "bridged");
    assert!((res_local.loading.sfr_msun_yr - res_bridged.loading.sfr_msun_yr).abs() < 1e-9);
    assert!((res_local.loading.m_star_msun - res_bridged.loading.m_star_msun).abs() < 1e-6);
    assert!(!res_bridged.loading.bins.is_empty());
    assert_eq!(res_local.loading.bins.len(), res_bridged.loading.bins.len());
    assert!(
        res_bridged
            .loading
            .bins
            .iter()
            .any(|b| b.v_out_mass_weighted_kms > 0.0 || b.edot_out_total_erg_s > 0.0),
        "bridge snapshot must populate outflow shells around effective center"
    );
    assert!(
        (res_local.loading.ref_mdot_out_msun_yr - res_bridged.loading.ref_mdot_out_msun_yr).abs()
            <= 1e-9 * res_local.loading.ref_mdot_out_msun_yr.abs().max(1.0)
    );
    for (a, b) in res_local
        .loading
        .bins
        .iter()
        .zip(res_bridged.loading.bins.iter())
    {
        assert!((a.v_out_mass_weighted_kms - b.v_out_mass_weighted_kms).abs() < 1e-9);
        assert!(
            (a.edot_out_total_erg_s - b.edot_out_total_erg_s).abs()
                <= 1e-9 * a.edot_out_total_erg_s.abs().max(1.0)
        );
    }
}

#[test]
fn radio_synchrotron_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 113);
    let req = SynchrotronRequest::default();
    let res_local = compute_synchrotron_maps(&local, &req);
    let res_bridged = compute_synchrotron_maps(&bridged, &req);
    assert!(res_bridged.total_flux_jy > 0.0);
    assert!(
        (res_local.total_flux_jy - res_bridged.total_flux_jy).abs()
            <= 1e-9 * res_local.total_flux_jy.abs().max(1.0)
    );
}

#[test]
fn selection_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 114);
    assert!(
        (SelectionField::RadiusKpc.evaluate_cell(&local, 0)
            - SelectionField::RadiusKpc.evaluate_cell(&bridged, 0))
        .abs()
            < 1e-9
    );

    let spec = SubsetSpec {
        id: "inner".into(),
        name: "Inner CGM".into(),
        color: "#38bdf8".into(),
        predicates: vec![SelectionPredicate::Range1D {
            field: SelectionField::RadiusKpc,
            min: 0.0,
            max: 150.0,
        }],
        combine_op: SubsetOp::Union,
        enabled: true,
    };
    let eval_local = evaluate_subsets(&local, std::slice::from_ref(&spec), None);
    let eval_bridged = evaluate_subsets(&bridged, std::slice::from_ref(&spec), None);
    assert!(eval_bridged.combined.cell_count > 0);
    assert_eq!(eval_local.combined.cell_count, eval_bridged.combined.cell_count);
    assert_eq!(eval_local.preview_cloud_xyz, eval_bridged.preview_cloud_xyz);

    let vol_local = voxelize_subset_mask(&local, &eval_local.selected_mask, 24);
    let vol_bridged = voxelize_subset_mask(&bridged, &eval_bridged.selected_mask, 24);
    assert_eq!(vol_bridged.center_kpc, [0.0, 0.0, 0.0]);
    assert_eq!(vol_local.selected_voxels, vol_bridged.selected_voxels);
    assert!(vol_bridged.selected_voxels > 0);
}

#[test]
fn shocks_rps_and_cavities_center_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 115);

    let shock_req = ShockAnalysisRequest {
        map_size: Some(24),
        ..ShockAnalysisRequest::default()
    };
    let s_local = analyze_shocks(&local, None, &shock_req, "local");
    let s_bridged = analyze_shocks(&bridged, None, &shock_req, "bridged");
    assert!(
        (s_local.e_diss_total_erg_s - s_bridged.e_diss_total_erg_s).abs()
            <= 1e-9 * s_local.e_diss_total_erg_s.abs().max(1.0)
    );

    let rps_req = RpsAnalysisRequest {
        radial_bins: Some(12),
        ..RpsAnalysisRequest::default()
    };
    let r_local = analyze_rps(&local, &rps_req, "local");
    let r_bridged = analyze_rps(&bridged, &rps_req, "bridged");
    assert!((r_local.r_strip_kpc - r_bridged.r_strip_kpc).abs() < 1e-9);
    assert!(!r_bridged.radial_profile.is_empty());
    assert_eq!(
        r_local.radial_profile.len(),
        r_bridged.radial_profile.len()
    );
    assert!(
        r_bridged
            .radial_profile
            .iter()
            .any(|b| b.gas_mass_msun > 0.0 && b.p_rest_dyn_cm2 > 0.0),
        "bridge snapshot must populate RPS radial profile around effective center"
    );
    for (a, b) in r_local
        .radial_profile
        .iter()
        .zip(r_bridged.radial_profile.iter())
    {
        assert!(
            (a.sigma_gas_msun_kpc2 - b.sigma_gas_msun_kpc2).abs()
                <= 1e-9 * a.sigma_gas_msun_kpc2.abs().max(1.0)
        );
        assert!(
            (a.p_rest_dyn_cm2 - b.p_rest_dyn_cm2).abs()
                <= 1e-9 * a.p_rest_dyn_cm2.abs().max(1.0)
        );
        assert!(
            (a.p_ram_over_p_rest - b.p_ram_over_p_rest).abs()
                <= 1e-9 * a.p_ram_over_p_rest.abs().max(1.0)
        );
    }

    let cav_req = XrayCavityRequest {
        map_size: Some(24),
        ..XrayCavityRequest::default()
    };
    let c_local = detect_xray_cavities_from_snapshot(&local, &cav_req, "local");
    let c_bridged = detect_xray_cavities_from_snapshot(&bridged, &cav_req, "bridged");
    assert_eq!(c_local.cavities.len(), c_bridged.cavities.len());
}

#[test]
fn transients_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 116);
    let env_local = extract_snapshot_ism_environment(&local);
    let env_bridged = extract_snapshot_ism_environment(&bridged);
    assert!((env_local.median_nh_cm3 - env_bridged.median_nh_cm3).abs() < 1e-12);
    assert!((env_local.median_temp_k - env_bridged.median_temp_k).abs() < 1e-6);
}

#[test]
fn voronoi_render_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(256, 117);
    let v_local = LocalVoronoiIndex::build(&local, [0.0, 0.0, 0.0], None);
    let v_bridged = LocalVoronoiIndex::build(&bridged, [0.0, 0.0, 0.0], None);
    assert_eq!(v_local.aabb_min_local, v_bridged.aabb_min_local);
    assert_eq!(v_local.aabb_max_local, v_bridged.aabb_max_local);
}

#[test]
fn xrism_sz_centers_on_bridge_snapshot() {
    let (local, bridged) = make_local_and_bridge_pair(512, 118);
    let req = XrismSzHydrostaticRequest {
        preset: XrismClusterPreset::ActiveSnapshot,
        map_size: 24,
        ..XrismSzHydrostaticRequest::default()
    };
    let res_local = compute_xrism_sz_hydrostatic(Some(&local), &req);
    let res_bridged = compute_xrism_sz_hydrostatic(Some(&bridged), &req);
    assert!((res_local.kt_kev - res_bridged.kt_kev).abs() < 1e-9);
    assert_eq!(res_local.compton_y_map.len(), res_bridged.compton_y_map.len());
    for (a, b) in res_local
        .compton_y_map
        .iter()
        .zip(res_bridged.compton_y_map.iter())
    {
        assert!((a - b).abs() <= 1e-9 * a.abs().max(1.0));
    }
}
