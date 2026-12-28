//! Centralized Astrophysical Science Lab router mounting for `cgs-server`.
//!
//! Adding a new Science Lab in a future wave only requires:
//! 1. Adding `pub mod <lab>_api;` to `crates/cgs-server/src/lib.rs`
//! 2. Mounting its `.route(...)` entries inside [`mount_science_lab_routes`] below.

use crate::{
    agn_smbh_api, bayesian_api, blazar_neutrino_api, blind_finder_api, catalog_api, chem_evo_api,
    cmb_api, compare_api,
    cosmo_evo_api, cosmic_rays_api, dm_halos_api, dust_pol_api, exoplanet_api, fits_export_api,
    frb_api,
    galactic_dynamics_api, galaxy_props_api, grb_afterglow_api,
    gw_smbh_api, habitability_api, history_api, igm_eor_api, interop_api, lensing_api, lss_bao_api, lya_mcrt_api,
    macro_api, mhd_api, movie_api, ml_phase_space_api, mock_sps_api, morph_env_api, nebular_sed_api,
    neutron_star_api, obs_api, outflows_api, paper_package_api, pdr_astrochem_api, project_api, proto_disk_api,
    radio_api, regions_api, reionization_api, selection_api, shocks_api, starforge_api,
    stellar_evo_api, stellar_wind_api, substructure_api,
    svo_api, synthetic_ifu_api, tap_archive_api, timeseries_api, tng_api, tng_spectra,
    transients_api, universal_import_api, vo_api, voigt_api, xray_binary_api, xray_maps_api,
    xrism_sz_api, AppState,
};
use axum::{
    routing::{delete, get, post},
    Router,
};

/// Mount all astrophysical Science Lab, catalog, archive, and multi-messenger API routes.
pub fn mount_science_lab_routes(
    router: Router<AppState>,
    fits_2d_export_sem: std::sync::Arc<tokio::sync::Semaphore>,
) -> Router<AppState> {
    router
        // Galaxy Properties, Morphology & Environment
        .route(
            "/api/analysis/galaxy-kinematics",
            post(galaxy_props_api::galaxy_kinematics_handler),
        )
        .route("/api/analysis/hih2", post(galaxy_props_api::hih2_handler))
        .route(
            "/api/analysis/morphology",
            post(morph_env_api::morphology_analysis_handler),
        )
        .route(
            "/api/analysis/environment",
            post(morph_env_api::environment_analysis_handler),
        )
        // Catalogs, Merger Trees, Observational Benchmarks & Interop
        .route(
            "/api/catalog/inspect",
            post(catalog_api::catalog_inspect_handler),
        )
        .route("/api/catalog/load", post(catalog_api::catalog_load_handler))
        .route(
            "/api/catalog/columns",
            get(catalog_api::catalog_columns_handler),
        )
        .route(
            "/api/catalog/query",
            post(catalog_api::catalog_query_handler),
        )
        .route(
            "/api/catalog/subhalo/{id}",
            get(catalog_api::catalog_subhalo_dossier_handler),
        )
        .route(
            "/api/catalog/clear",
            post(catalog_api::catalog_clear_handler),
        )
        .route(
            "/api/history/load",
            post(history_api::history_load_handler),
        )
        .route(
            "/api/history/active",
            get(history_api::history_active_handler),
        )
        .route("/api/obs/surveys", get(obs_api::obs_surveys_handler))
        .route("/api/obs/upload", post(obs_api::obs_upload_handler))
        .route(
            "/api/obs/crossmatch",
            post(obs_api::obs_crossmatch_handler),
        )
        .route(
            "/api/trident/load-lightray",
            post(interop_api::trident_load_lightray_handler),
        )
        .route("/api/ifu/load", post(interop_api::ifu_load_handler))
        .route("/api/ifu/moments", post(interop_api::ifu_moments_handler))
        .route("/api/ifu/spaxel", post(interop_api::ifu_spaxel_handler))
        .route(
            "/api/volume/push-raw",
            post(interop_api::volume_push_raw_handler),
        )
        // Universal Importer, Columnar Arrow IPC & TNG / TAP Archives
        .route(
            "/api/import/formats",
            get(universal_import_api::import_formats_handler),
        )
        // Uploads arrive base64-encoded in JSON; axum's 2 MB default would reject them silently.
        .route(
            "/api/import/inspect",
            post(universal_import_api::import_inspect_handler).layer(
                axum::extract::DefaultBodyLimit::max(universal_import_api::MAX_IMPORT_BODY_BYTES),
            ),
        )
        .route(
            "/api/import/load",
            post(universal_import_api::import_load_handler).layer(
                axum::extract::DefaultBodyLimit::max(universal_import_api::MAX_IMPORT_BODY_BYTES),
            ),
        )
        .route(
            "/api/import/columnar/export",
            post(universal_import_api::columnar_export_handler),
        )
        .route(
            "/api/import/columnar/inspect",
            post(universal_import_api::columnar_inspect_handler),
        )
        .route(
            "/api/tng/simulations",
            get(tng_api::tng_simulations_handler),
        )
        .route(
            "/api/tng/search-fields",
            get(tng_api::tng_search_fields_handler),
        )
        .route(
            "/api/tng/verify-key",
            post(tng_api::tng_verify_key_handler),
        )
        .route("/api/tng/search", post(tng_api::tng_search_handler))
        .route(
            "/api/tng/fetch-cutout",
            post(tng_api::tng_fetch_cutout_handler),
        )
        .route(
            "/api/tng/fetch-tree",
            post(tng_api::tng_fetch_tree_handler),
        )
        .route("/api/tng/cache", get(tng_api::tng_cache_list_handler))
        .route(
            "/api/tng/cache/{sim}/{snap}/{subhalo_id}",
            delete(tng_api::tng_cache_delete_handler),
        )
        .route(
            "/api/tng/batch-fetch",
            post(tng_api::tng_batch_fetch_handler),
        )
        // IllustrisTNG SALSA Synthetic Absorption Spectra API
        .route(
            "/api/tng/spectra/catalog",
            get(tng_spectra::tng_spectra_catalog_handler),
        )
        .route(
            "/api/tng/spectra/files",
            get(tng_spectra::tng_spectra_files_handler),
        )
        .route(
            "/api/tng/spectra/fetch",
            post(tng_spectra::tng_spectra_fetch_handler),
        )
        .route(
            "/api/tng/spectra/sightlines",
            post(tng_spectra::tng_spectra_sightlines_handler),
        )
        .route(
            "/api/tng/spectra/load-local",
            post(tng_spectra::tng_spectra_load_local_handler),
        )
        .route(
            "/api/tng/spectra/cache",
            get(tng_spectra::tng_spectra_cache_handler),
        )
        .route(
            "/api/tng/spectra/download-archive",
            post(tng_spectra::tng_spectra_download_archive_handler),
        )
        .route(
            "/api/tng/spectra/download-archive/{job_id}",
            get(tng_spectra::tng_spectra_download_archive_status_handler),
        )
        .route(
            "/api/tng/spectra/archive/status",
            get(tng_spectra::tng_spectra_archive_status_list_handler),
        )
        .route(
            "/api/tng/spectra/export-sightlines",
            post(tng_spectra::tng_spectra_export_sightlines_handler),
        )
        .route(
            "/api/archive/providers",
            get(tap_archive_api::archive_providers_handler),
        )
        .route(
            "/api/archive/cone-search",
            post(tap_archive_api::archive_cone_search_handler),
        )
        .route(
            "/api/archive/adql",
            post(tap_archive_api::archive_adql_handler),
        )
        .route(
            "/api/archive/crossmatch-pairs",
            post(tap_archive_api::archive_crossmatch_pairs_handler),
        )
        .route(
            "/api/archive/ingest",
            post(tap_archive_api::archive_ingest_handler),
        )
        // X-Ray Maps, XRISM / SZ Hydrostatic, Shocks & Cavities
        .route(
            "/api/projections/map",
            post(xray_maps_api::projections_map_handler),
        )
        .route(
            "/api/projections/fits",
            post(xray_maps_api::projections_fits_handler),
        )
        .route(
            "/api/projections/column-stats",
            post(xray_maps_api::projections_column_stats_handler),
        )
        .route(
            "/api/xray/microcalorimeter",
            post(xray_maps_api::xray_microcalorimeter_handler),
        )
        .route(
            "/api/xrism/spectrum",
            post(xrism_sz_api::xrism_spectrum_handler),
        )
        .route(
            "/api/xrism/sz-hydrostatic",
            post(xrism_sz_api::xrism_sz_hydrostatic_handler),
        )
        .route(
            "/api/xrism/benchmarks",
            get(xrism_sz_api::xrism_benchmarks_handler),
        )
        .route(
            "/api/xrism/export",
            post(xrism_sz_api::xrism_export_handler),
        )
        .route(
            "/api/shocks/analyze",
            post(shocks_api::shocks_analyze_handler),
        )
        .route("/api/rps/analyze", post(shocks_api::rps_analyze_handler))
        .route(
            "/api/xray/cavities",
            post(shocks_api::xray_cavities_handler),
        )
        // Gravitational Waves, Transients, Mock SPS & Protoplanetary Disks
        .route("/api/gw/analyze", post(gw_smbh_api::gw_analyze_handler))
        .route(
            "/api/gw/benchmarks",
            get(gw_smbh_api::gw_benchmarks_handler),
        )
        .route("/api/gw/export", post(gw_smbh_api::gw_export_handler))
        .route(
            "/api/transients/lightcurve",
            post(transients_api::transients_lightcurve_handler),
        )
        .route(
            "/api/transients/snr-feedback",
            post(transients_api::transients_snr_feedback_handler),
        )
        .route(
            "/api/transients/benchmarks",
            get(transients_api::transients_benchmarks_handler),
        )
        .route(
            "/api/transients/export",
            post(transients_api::transients_export_handler),
        )
        .route(
            "/api/sps/mock-image",
            post(mock_sps_api::sps_mock_image_handler),
        )
        .route(
            "/api/sps/indices",
            post(mock_sps_api::sps_indices_handler),
        )
        .route(
            "/api/sps/benchmarks",
            get(mock_sps_api::sps_benchmarks_handler),
        )
        .route("/api/sps/export", post(mock_sps_api::sps_export_handler))
        .route(
            "/api/proto-disk/synthesize",
            post(proto_disk_api::proto_disk_synthesize_handler),
        )
        .route(
            "/api/proto-disk/benchmarks",
            get(proto_disk_api::proto_disk_benchmarks_handler),
        )
        .route(
            "/api/proto-disk/export",
            post(proto_disk_api::proto_disk_export_handler),
        )
        // Exoplanet JWST Spectroscopy & Large-Scale Structure (BAO / RSD / HMF)
        .route(
            "/api/exoplanet/analyze",
            post(exoplanet_api::exoplanet_analyze_handler),
        )
        .route(
            "/api/exoplanet/benchmarks",
            get(exoplanet_api::exoplanet_benchmarks_handler),
        )
        .route(
            "/api/exoplanet/export",
            post(exoplanet_api::exoplanet_export_handler),
        )
        .route("/api/lss/analyze", post(lss_bao_api::lss_analyze_handler))
        .route(
            "/api/lss/benchmarks",
            get(lss_bao_api::lss_benchmarks_handler),
        )
        .route("/api/lss/export", post(lss_bao_api::lss_export_handler))
        // Time Series, Radio, MHD & Dust Polarization
        .route(
            "/api/timeseries/open",
            post(timeseries_api::timeseries_open_handler),
        )
        .route(
            "/api/timeseries/manifest",
            get(timeseries_api::timeseries_manifest_handler),
        )
        .route(
            "/api/timeseries/frame",
            post(timeseries_api::timeseries_frame_handler),
        )
        .route(
            "/api/radio/synchrotron",
            post(radio_api::radio_synchrotron_handler),
        )
        .route("/api/radio/fits", post(radio_api::radio_fits_handler))
        .route("/api/radio/hi21cm", post(radio_api::radio_hi21cm_handler))
        .route("/api/mhd/analyze", post(mhd_api::mhd_analyze_handler))
        .route("/api/mhd/lic-slice", post(mhd_api::mhd_lic_slice_handler))
        .route(
            "/api/mhd/streamlines",
            post(mhd_api::mhd_streamlines_handler),
        )
        .route(
            "/api/mhd/turbulence",
            post(mhd_api::mhd_turbulence_handler),
        )
        .route(
            "/api/mhd/rm-synthesis",
            post(mhd_api::mhd_rm_synthesis_handler),
        )
        .route(
            "/api/dust-pol/analyze",
            post(dust_pol_api::dust_pol_analyze_handler),
        )
        .route(
            "/api/dust-pol/synthesize",
            post(dust_pol_api::dust_pol_synthesize_handler),
        )
        .route(
            "/api/dust-pol/hro-dcf",
            post(dust_pol_api::dust_pol_hro_dcf_handler),
        )
        .route(
            "/api/dust-pol/benchmarks",
            get(dust_pol_api::dust_pol_benchmarks_handler),
        )
        .route(
            "/api/dust-pol/export",
            post(dust_pol_api::dust_pol_export_handler),
        )
        // Regions, Selection Masks, Voigt Fitting, Blind Finder & VO / Macros
        .route(
            "/api/regions/stats",
            post(regions_api::regions_stats_handler)
                .layer(axum::extract::DefaultBodyLimit::max(regions_api::MAX_STATS_BODY_BYTES)),
        )
        .route(
            "/api/regions/pv-slice",
            post(regions_api::regions_pv_slice_handler),
        )
        .route(
            "/api/regions/ds9-io",
            post(regions_api::regions_ds9_io_handler),
        )
        .route(
            "/api/regions/contours",
            post(regions_api::regions_contours_handler)
                .layer(axum::extract::DefaultBodyLimit::max(regions_api::MAX_JSON_BODY_BYTES)),
        )
        .route(
            "/api/selection/evaluate",
            post(selection_api::selection_evaluate_handler),
        )
        .route(
            "/api/selection/mask-volume",
            post(selection_api::selection_mask_volume_handler),
        )
        .route(
            "/api/selection/export",
            post(selection_api::selection_export_handler),
        )
        .route("/api/voigt/fit", post(voigt_api::voigt_fit_handler))
        .route("/api/voigt/sensitivity", post(voigt_api::voigt_sensitivity_handler))
        .route("/api/voigt/influence", post(voigt_api::voigt_influence_handler))
        .route("/api/voigt/aod", post(voigt_api::voigt_aod_handler))
        .route(
            "/api/voigt/parse-spectrum",
            post(voigt_api::voigt_parse_spectrum_handler),
        )
        .route(
            "/api/voigt/line-catalog",
            get(voigt_api::voigt_line_catalog_handler),
        )
        .route(
            "/api/spectra/blind-find",
            post(blind_finder_api::blind_find_handler),
        )
        .route(
            "/api/spectra/auto-deblend",
            post(blind_finder_api::auto_deblend_handler),
        )
        .route(
            "/api/spectra/finder-presets",
            get(blind_finder_api::finder_presets_handler),
        )
        .route(
            "/api/spectra/finder-export",
            post(blind_finder_api::finder_export_handler),
        )
        .route("/api/vo/votable", post(vo_api::vo_votable_handler))
        .route("/api/export/votable", post(vo_api::vo_votable_handler))
        .route(
            "/api/vo/votable/parse",
            post(vo_api::vo_votable_parse_handler),
        )
        .route("/api/vo/samp/status", get(vo_api::vo_samp_status_handler))
        .route("/api/samp/status", get(vo_api::vo_samp_status_handler))
        .route(
            "/api/vo/samp/broadcast",
            post(vo_api::vo_samp_broadcast_handler),
        )
        .route(
            "/api/vo/samp/send",
            post(vo_api::vo_samp_broadcast_handler),
        )
        .route(
            "/api/samp/broadcast",
            post(vo_api::vo_samp_broadcast_handler),
        )
        .route(
            "/api/vo/samp/staged/{id}",
            get(vo_api::vo_samp_staged_handler),
        )
        .route("/api/vo/temp/{id}", get(vo_api::vo_samp_staged_handler))
        .route(
            "/api/vo/session/export",
            post(vo_api::vo_session_export_handler),
        )
        .route(
            "/api/session/export",
            post(vo_api::vo_session_export_handler),
        )
        .route(
            "/api/session/bundle",
            post(vo_api::vo_session_export_handler),
        )
        .route(
            "/api/vo/session/validate",
            post(vo_api::vo_session_validate_handler),
        )
        .route(
            "/api/session/validate",
            post(vo_api::vo_session_validate_handler),
        )
        .route("/api/vo/citations", post(vo_api::vo_citations_handler))
        .route("/api/session/bibtex", post(vo_api::vo_citations_handler))
        .route(
            "/api/macro/compile-python",
            post(macro_api::macro_compile_python_handler),
        )
        .route(
            "/api/macro/compile-ipynb",
            post(macro_api::macro_compile_ipynb_handler),
        )
        .route(
            "/api/macro/validate",
            post(macro_api::macro_validate_handler),
        )
        .route(
            "/api/macro/batch-plan",
            post(macro_api::macro_batch_plan_handler),
        )
        // Lensing, Ly-alpha MCRT, Nebular SED, FRB & IGM / EoR
        .route(
            "/api/lensing/analyze",
            post(lensing_api::lensing_analyze_handler),
        )
        .route(
            "/api/lensing/raytrace",
            post(lensing_api::lensing_raytrace_handler),
        )
        .route(
            "/api/lensing/fits",
            post(lensing_api::lensing_fits_handler),
        )
        .route(
            "/api/phase-space/analyze",
            post(lensing_api::phase_space_analyze_handler),
        )
        .route(
            "/api/lya-mcrt/run-shell",
            post(lya_mcrt_api::lya_mcrt_run_shell_handler),
        )
        .route(
            "/api/lya-mcrt/run-snapshot",
            post(lya_mcrt_api::lya_mcrt_run_snapshot_handler),
        )
        .route(
            "/api/lya-mcrt/benchmarks",
            get(lya_mcrt_api::lya_mcrt_benchmarks_handler),
        )
        .route(
            "/api/lya-mcrt/export",
            post(lya_mcrt_api::lya_mcrt_export_handler),
        )
        .route(
            "/api/nebular-sed/analyze",
            post(nebular_sed_api::nebular_sed_analyze_handler),
        )
        .route(
            "/api/nebular/bpt",
            post(nebular_sed_api::nebular_bpt_handler),
        )
        .route(
            "/api/nebular/sed",
            post(nebular_sed_api::nebular_sed_only_handler),
        )
        .route(
            "/api/nebular/fits",
            post(nebular_sed_api::nebular_fits_handler),
        )
        .route("/api/frb/macquart", post(frb_api::frb_macquart_handler))
        .route(
            "/api/frb/halo-profile",
            post(frb_api::frb_halo_profile_handler),
        )
        .route("/api/frb/catalog", get(frb_api::frb_catalog_handler))
        .route("/api/frb/export", post(frb_api::frb_export_handler))
        .route("/api/igm/lya-p1d", post(igm_eor_api::igm_lya_p1d_handler))
        .route(
            "/api/igm/eor-21cm",
            post(igm_eor_api::igm_eor_21cm_handler),
        )
        .route(
            "/api/igm/benchmarks",
            get(igm_eor_api::igm_benchmarks_handler),
        )
        .route("/api/igm/export", post(igm_eor_api::igm_export_handler))
        .route(
            "/api/igm-eor/analyze",
            post(igm_eor_api::igm_eor_analyze_handler),
        )
        // Bayesian Inference, ML Phase-Space, Outflows, AGN, Cosmic Rays & Chem Evo
        .route(
            "/api/bayesian/infer",
            post(bayesian_api::bayesian_infer_handler),
        )
        .route(
            "/api/bayes/infer-absorber",
            post(bayesian_api::bayesian_infer_handler),
        )
        .route(
            "/api/bayesian/model-compare",
            post(bayesian_api::bayesian_model_compare_handler),
        )
        .route(
            "/api/bayes/model-compare",
            post(bayesian_api::bayesian_model_compare_handler),
        )
        .route(
            "/api/bayesian/presets",
            get(bayesian_api::bayesian_presets_handler),
        )
        .route(
            "/api/bayes/presets",
            get(bayesian_api::bayesian_presets_handler),
        )
        .route(
            "/api/bayesian/export",
            post(bayesian_api::bayesian_export_handler),
        )
        .route(
            "/api/bayes/export",
            post(bayesian_api::bayesian_export_handler),
        )
        .route(
            "/api/ml/cluster",
            post(ml_phase_space_api::ml_cluster_handler),
        )
        .route(
            "/api/ml/anomalies",
            post(ml_phase_space_api::ml_anomalies_handler),
        )
        .route(
            "/api/ml/export",
            post(ml_phase_space_api::ml_export_handler),
        )
        .route(
            "/api/outflows/analyze",
            post(outflows_api::outflows_analyze_handler),
        )
        .route(
            "/api/outflows/loading",
            post(outflows_api::outflows_loading_handler),
        )
        .route(
            "/api/outflows/bernoulli",
            post(outflows_api::outflows_bernoulli_handler),
        )
        .route(
            "/api/outflows/down-the-barrel",
            post(outflows_api::outflows_dtb_handler),
        )
        .route(
            "/api/outflows/benchmarks",
            get(outflows_api::outflows_benchmarks_handler),
        )
        .route("/api/agn/sed", post(agn_smbh_api::agn_sed_handler))
        .route(
            "/api/agn/reverberation",
            post(agn_smbh_api::agn_reverberation_handler),
        )
        .route("/api/agn/scaling", post(agn_smbh_api::agn_scaling_handler))
        .route(
            "/api/agn/benchmarks",
            get(agn_smbh_api::agn_benchmarks_handler),
        )
        .route("/api/agn/export", post(agn_smbh_api::agn_export_handler))
        .route(
            "/api/cr/transport",
            post(cosmic_rays_api::cr_transport_handler),
        )
        .route(
            "/api/cr/gamma-calorimetry",
            post(cosmic_rays_api::cr_gamma_calorimetry_handler),
        )
        .route(
            "/api/cr/benchmarks",
            get(cosmic_rays_api::cr_benchmarks_handler),
        )
        .route("/api/cr/export", post(cosmic_rays_api::cr_export_handler))
        .route("/api/chem/evolve", post(chem_evo_api::chem_evolve_handler))
        .route(
            "/api/chem/metal-budget",
            post(chem_evo_api::chem_metal_budget_handler),
        )
        .route(
            "/api/chem/benchmarks",
            get(chem_evo_api::chem_benchmarks_handler),
        )
        .route(
            "/api/chem/export",
            post(chem_evo_api::chem_export_handler),
        )
        // Dark Matter Halos, Substructure, STARFORGE, SVO & Multi-Sim Compare
        .route(
            "/api/substructure/analyze",
            post(substructure_api::substructure_analyze_handler),
        )
        .route(
            "/api/substructure/shmf",
            post(substructure_api::substructure_shmf_handler),
        )
        .route(
            "/api/substructure/tbtf",
            post(substructure_api::substructure_tbtf_handler),
        )
        .route(
            "/api/substructure/planes",
            post(substructure_api::substructure_planes_handler),
        )
        .route(
            "/api/substructure/benchmarks",
            get(substructure_api::substructure_benchmarks_handler),
        )
        .route(
            "/api/dm-halos/analyze",
            post(dm_halos_api::dm_halos_analyze_handler),
        )
        .route(
            "/api/dm/decompose",
            post(dm_halos_api::dm_decompose_handler),
        )
        .route(
            "/api/dm/fit-profiles",
            post(dm_halos_api::dm_halos_analyze_handler),
        )
        .route("/api/dm/rar", post(dm_halos_api::dm_rar_handler))
        .route(
            "/api/dm/sparc-benchmarks",
            get(dm_halos_api::dm_sparc_benchmarks_handler),
        )
        .route(
            "/api/starforge/presets",
            get(starforge_api::starforge_presets_handler),
        )
        .route(
            "/api/starforge/analyze",
            post(starforge_api::starforge_analyze_handler),
        )
        .route(
            "/api/starforge/export",
            post(starforge_api::starforge_export_handler),
        )
        .route(
            "/api/volume/svo-manifest",
            post(svo_api::svo_manifest_handler),
        )
        .route(
            "/api/volume/svo-bricks",
            post(svo_api::svo_bricks_handler),
        )
        .route(
            "/api/volume/svo-zoom-plan",
            post(svo_api::svo_zoom_plan_handler),
        )
        .route("/api/svo/benchmark", post(svo_api::svo_benchmark_handler))
        .route(
            "/api/compare/multisim",
            post(compare_api::multisim_compare_handler),
        )
        .route(
            "/api/compare/multi-sim",
            post(compare_api::multisim_compare_handler),
        )
        .route(
            "/api/compare/dual-volume",
            post(compare_api::dual_volume_compare_handler),
        )
        // Wave 59B: Cosmic Dawn, JWST High-z UVLF & Reionization Lab
        .route(
            "/api/reionization/analyze",
            post(reionization_api::reionization_analyze_handler),
        )
        .route(
            "/api/reionization/benchmarks",
            get(reionization_api::reionization_benchmarks_handler),
        )
        .route(
            "/api/reionization/export",
            post(reionization_api::reionization_export_handler),
        )
        // Wave 60A: Neutron Star EoS (Relativistic TOV & Lambda), NICER M-R & Pulsar Observatory
        .route(
            "/api/neutron-star/analyze",
            post(neutron_star_api::neutron_star_analyze_handler),
        )
        .route(
            "/api/neutron-star/benchmarks",
            get(neutron_star_api::neutron_star_benchmarks_handler),
        )
        .route(
            "/api/neutron-star/export",
            post(neutron_star_api::neutron_star_export_handler),
        )
        // Wave 60B: Stellar Evolution, Gaia DR3 Isochrones & Kepler/TESS Asteroseismology Studio
        .route(
            "/api/stellar-evo/analyze",
            post(stellar_evo_api::stellar_evo_analyze_handler),
        )
        .route(
            "/api/stellar-evo/benchmarks",
            get(stellar_evo_api::stellar_evo_benchmarks_handler),
        )
        .route(
            "/api/stellar-evo/export",
            post(stellar_evo_api::stellar_evo_export_handler),
        )
        // Wave 60C: Studio Project Bundler (.cgsproj.json), Deep Links & Reproducibility
        .route(
            "/api/project/templates",
            get(project_api::project_templates_handler),
        )
        .route(
            "/api/project/validate",
            post(project_api::project_validate_handler),
        )
        .route(
            "/api/project/export-citation",
            post(project_api::project_export_citation_handler),
        )
        // Wave 61A: CMB Temperature, Polarization (TT/TE/EE/BB) & Lensing Power Spectra Studio
        .route("/api/cmb/analyze", post(cmb_api::cmb_analyze_handler))
        .route("/api/cmb/benchmarks", get(cmb_api::cmb_benchmarks_handler))
        .route("/api/cmb/export", post(cmb_api::cmb_export_handler))
        // Wave 61B: Multi-Snapshot Cosmological Assembly, Halo Gas-Cycle & Redshift Time-Slider Studio
        .route(
            "/api/cosmo-evo/analyze",
            post(cosmo_evo_api::cosmo_evo_analyze_handler),
        )
        .route(
            "/api/cosmo-evo/benchmarks",
            get(cosmo_evo_api::cosmo_evo_benchmarks_handler),
        )
        .route(
            "/api/cosmo-evo/scan-dir",
            post(cosmo_evo_api::cosmo_evo_scan_dir_handler),
        )
        .route(
            "/api/cosmo-evo/export",
            post(cosmo_evo_api::cosmo_evo_export_handler),
        )
        // Wave 62A: Galactic Dynamics, 3D Milky Way Orbits, Tidal Streams & Gaia DR3 Actions
        .route(
            "/api/galactic-dynamics/integrate",
            post(galactic_dynamics_api::galactic_dynamics_integrate_handler),
        )
        .route(
            "/api/galactic-dynamics/benchmarks",
            get(galactic_dynamics_api::galactic_dynamics_benchmarks_handler),
        )
        .route(
            "/api/galactic-dynamics/export",
            post(galactic_dynamics_api::galactic_dynamics_export_handler),
        )
        // Wave 62B: Relativistic Black Hole X-Ray Binaries, Fe K-alpha Spin & HID Hysteresis Observatory
        .route(
            "/api/xray-binary/analyze",
            post(xray_binary_api::xray_binary_analyze_handler),
        )
        .route(
            "/api/xray-binary/benchmarks",
            get(xray_binary_api::xray_binary_benchmarks_handler),
        )
        .route(
            "/api/xray-binary/export",
            post(xray_binary_api::xray_binary_export_handler),
        )
        // Wave 63A: Gamma-Ray Bursts (GRBs), Relativistic Structured-Jet Afterglows & Synchrotron Closure Observatory
        .route(
            "/api/grb/analyze",
            post(grb_afterglow_api::grb_analyze_handler),
        )
        .route(
            "/api/grb/benchmarks",
            get(grb_afterglow_api::grb_benchmarks_handler),
        )
        .route(
            "/api/grb/export",
            post(grb_afterglow_api::grb_export_handler),
        )
        // Wave 63B: Parker Transonic Stellar Winds, Magnetospheres & Exoplanet XUV Photoevaporation
        .route(
            "/api/stellar-wind/analyze",
            post(stellar_wind_api::stellar_wind_analyze_handler),
        )
        .route(
            "/api/stellar-wind/benchmarks",
            get(stellar_wind_api::stellar_wind_benchmarks_handler),
        )
        .route(
            "/api/stellar-wind/export",
            post(stellar_wind_api::stellar_wind_export_handler),
        )
        // Wave 64A: Multi-Messenger Blazar & Seyfert Neutrino Observatory (IceCube / Fermi-LAT / CTA)
        .route(
            "/api/blazar-neutrino/analyze",
            post(blazar_neutrino_api::blazar_neutrino_analyze_handler),
        )
        .route(
            "/api/blazar-neutrino/benchmarks",
            get(blazar_neutrino_api::blazar_neutrino_benchmarks_handler),
        )
        .route(
            "/api/blazar-neutrino/export",
            post(blazar_neutrino_api::blazar_neutrino_export_handler),
        )
        // Wave 64B: Astrochemistry, Non-LTE LVG CO SLED & PDR/XDR Line-Ratio Studio
        .route(
            "/api/pdr/analyze",
            post(pdr_astrochem_api::pdr_analyze_handler),
        )
        .route(
            "/api/pdr/benchmarks",
            get(pdr_astrochem_api::pdr_benchmarks_handler),
        )
        .route(
            "/api/pdr/export",
            post(pdr_astrochem_api::pdr_export_handler),
        )
        // Wave 65A: Pure-Rust Standard FITS 4.0 WCS 2D/3D Exporter (DS9 / CARTA / Astropy)
        // Bounded 256 MiB body limit guarded by a pre-body 2-slot concurrency middleware (AUDIT53B-05)
        // so concurrent 4096x4096 JSON uploads cannot spike RSS before semaphore admission.
        .route(
            "/api/export/fits-2d",
            post(fits_export_api::export_fits_2d_handler)
                .layer(axum::extract::DefaultBodyLimit::max(
                    fits_export_api::MAX_FITS_2D_BODY_BYTES,
                ))
                .layer(axum::middleware::from_fn_with_state(
                    fits_2d_export_sem,
                    fits_export_api::fits_2d_concurrency_guard_middleware,
                )),
        )
        // c5: offline camera-path movie, one PNG frame per request, MP4 via ffmpeg when present
        .route(
            "/api/movie/frame",
            post(movie_api::movie_frame_handler)
                .layer(axum::extract::DefaultBodyLimit::max(movie_api::MAX_MOVIE_FRAME_BYTES)),
        )
        .route("/api/movie/finish", post(movie_api::movie_finish_handler))
        .route("/api/movie/mp4", get(movie_api::movie_mp4_handler))
        .route("/api/movie/frames", get(movie_api::movie_frames_handler))
        .route("/api/movie/encoder", get(movie_api::movie_encoder_handler))
        .route(
            "/api/movie/job",
            axum::routing::delete(movie_api::movie_delete_handler),
        )
        .route(
            "/api/export/fits-cube",
            post(fits_export_api::export_fits_cube_handler),
        )
        // Wave 74H: One-Click Reproducible Astrophysics Paper Package (.zip)
        .route(
            "/api/export/paper-package",
            post(paper_package_api::export_paper_package_handler)
                .layer(axum::extract::DefaultBodyLimit::max(
                    paper_package_api::MAX_PAPER_PACKAGE_BODY_BYTES,
                ))
                .layer(axum::middleware::from_fn(
                    paper_package_api::limit_paper_package_concurrency,
                )),
        )
        // Wave 65B: Planetary Habitability, Kopparapu+13 HZ, 1D Climate EBM & Tidal-Locking Studio
        .route(
            "/api/habitability/analyze",
            post(habitability_api::habitability_analyze_handler),
        )
        .route(
            "/api/habitability/benchmarks",
            get(habitability_api::habitability_benchmarks_handler),
        )
        .route(
            "/api/habitability/export",
            post(habitability_api::habitability_export_handler),
        )
        // Wave 87C: Multi-Instrument Synthetic IFU Spectroscopy Data-Cube Engine (MUSE, KCWI, NIRSpec, XRISM)
        .route(
            "/api/science/synthetic-ifu/instruments",
            get(synthetic_ifu_api::instruments_handler),
        )
        .route(
            "/api/science/synthetic-ifu",
            post(synthetic_ifu_api::synthesize_handler),
        )
        .route(
            "/api/science/synthetic-ifu/fits",
            post(synthetic_ifu_api::fits_handler),
        )
        .route("/api/science/ppv/fits", post(synthetic_ifu_api::ppv_fits_handler))
        .route(
            "/api/toolkit-upload/inspect",
            post(toolkit_upload_api::toolkit_upload_inspect_handler).layer(
                axum::extract::DefaultBodyLimit::max(toolkit_upload_api::MAX_TOOLKIT_UPLOAD_BYTES),
            ),
        )
}


pub mod toolkit_upload_api {
    // Bounded, path-safe user dataset upload & inspection endpoint for RT and simulation toolkits.
    //
    // `POST /api/toolkit-upload/inspect?toolkit=<id>&filename=<name>`
    // - Accepts raw file bytes up to [`MAX_TOOLKIT_UPLOAD_BYTES`] (64 MiB).
    // - Validates toolkit slug, sanitizes filename, checks extension allowlist, and writes the
    //   uploaded file into `<cache_dir>/toolkit_uploads/<toolkit>/<upload_id>/<safe_filename>`.
    // - Never leaks raw host filesystem paths in responses; returns an opaque `upload_ref`
    //   (`upload://<toolkit>/<upload_id>/<safe_filename>`) plus SHA-256 checksum.
    // - Performs real format inspection:
    //   - HDF5 (`.hdf5`, `.h5`): validates HDF5 magic signature and invokes bounded read-only
    //     `h5py` inspection in the managed `cgm` env (or fallback Python) when available.
    //   - FITS (`.fits`, `.fit`, `.fits.gz`): parses real 80-byte FITS HDU header cards in Rust
    //     (with bounded gzip decompression for `.fits.gz`).
    //   - CSV / TSV / ASCII / native input decks (`.in`, `.ovr`, `.ski`, `.inp`, `.cfg`, `.nml`,
    //     `.par`, `.param`, `.dat`, `.txt`): parses columns, row counts, and native parameters.

    use crate::backends_api::resolve_python_executable;
    use crate::envs::isolate_managed_python;
    use crate::upstream_runner::configure_sanitized_python_env;
    use crate::AppState;
    use axum::{
        body::Bytes,
        extract::{Query, State},
        http::StatusCode,
        response::{IntoResponse, Response},
        Json,
    };
    use flate2::read::GzDecoder;
    use serde::{Deserialize, Serialize};
    use serde_json::{Map, Value};
    use std::io::Read;
    use std::path::{Path, PathBuf};
    use std::process::Stdio;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use tokio::process::Command;

    /// Maximum upload size accepted by `POST /api/toolkit-upload/inspect` (64 MiB).
    pub const MAX_TOOLKIT_UPLOAD_BYTES: usize = 64 * 1024 * 1024;
    /// Maximum decompressed bytes read from a `.fits.gz` stream for header inspection (2 MiB).
    const MAX_GZIP_FITS_INSPECT_BYTES: usize = 2 * 1024 * 1024;
    /// Timeout for bounded read-only `h5py` HDF5 header inspection.
    const HDF5_INSPECT_TIMEOUT: Duration = Duration::from_secs(10);
    /// Total retained disk budget across `<cache_dir>/toolkit_uploads`.
    const MAX_TOOLKIT_UPLOADS_TOTAL_BYTES: u64 = 128 * 1024 * 1024;
    /// Maximum retained upload directories under `<cache_dir>/toolkit_uploads`.
    const MAX_TOOLKIT_UPLOADS_COUNT: usize = 32;
    /// Retention TTL for staged uploads under `<cache_dir>/toolkit_uploads`.
    const TOOLKIT_UPLOAD_TTL: Duration = Duration::from_secs(3600);

    static UPLOAD_SEQ: AtomicU64 = AtomicU64::new(1);

    const ALLOWED_TOOLKITS: &[&str] = &[
        "athena",
        "cloudy",
        "skirt",
        "radmc3d",
        "rascas",
        "powderday",
        "arepo-sublink",
        "gizmo-fire",
        "ramses",
        "rockstar",
        "colossus",
    ];

    const ALLOWED_EXTENSIONS: &[&str] = &[
        ".athdf", ".hdf5", ".h5", ".fits", ".fit", ".fits.gz", ".csv", ".ecsv", ".tsv", ".json",
        ".dat", ".txt", ".in", ".ovr", ".ski", ".inp", ".cfg", ".nml", ".par", ".param", ".ini",
        ".mhd",
    ];

    #[derive(Debug, Deserialize)]
    pub struct UploadInspectQuery {
        pub toolkit: String,
        pub filename: String,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct Hdf5DatasetInfo {
        pub path: String,
        pub shape: Vec<usize>,
        pub dtype: String,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct FitsHduInfo {
        pub index: usize,
        pub extname: Option<String>,
        pub bitpix: Option<i64>,
        pub naxis: Option<i64>,
        pub dims: Vec<i64>,
        pub cards: Map<String, Value>,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct ToolkitUploadInspectResponse {
        pub upload_ref: String,
        pub toolkit: String,
        pub filename: String,
        pub format: String,
        pub bytes: usize,
        pub sha256: String,
        pub inspection_engine: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub h5py_available: Option<bool>,
        pub summary: String,
        pub detected_params: Map<String, Value>,
        pub h5_groups: Vec<String>,
        pub h5_datasets: Vec<Hdf5DatasetInfo>,
        pub fits_hdus: Vec<FitsHduInfo>,
        pub table_columns: Vec<String>,
        pub row_count: usize,
        pub preview_lines: Vec<String>,
        pub warnings: Vec<String>,
    }

    fn bad_request(msg: impl Into<String>) -> Response {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg.into() })),
        )
            .into_response()
    }

    /// Sanitize a user-supplied filename into a safe single path component.
    pub fn sanitize_upload_filename(raw: &str) -> Result<String, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("Missing filename.".to_string());
        }
        if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
            return Err("Filename must not contain path separators or parent segments.".to_string());
        }
        let clean: String = trimmed
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
            .collect();
        if clean.is_empty() || clean.starts_with('.') || clean.len() > 160 {
            return Err("Invalid filename after sanitization.".to_string());
        }
        let lower = clean.to_ascii_lowercase();
        if !ALLOWED_EXTENSIONS.iter().any(|ext| lower.ends_with(ext)) {
            return Err(format!(
                "Unsupported file extension for '{}'. Supported: {}",
                clean,
                ALLOWED_EXTENSIONS.join(", ")
            ));
        }
        Ok(clean)
    }

    fn classify_format(filename_lower: &str) -> &'static str {
        if filename_lower.ends_with(".hdf5")
            || filename_lower.ends_with(".h5")
            || filename_lower.ends_with(".athdf")
        {
            "hdf5"
        } else if filename_lower.ends_with(".fits.gz") {
            "fits_gz"
        } else if filename_lower.ends_with(".fits") || filename_lower.ends_with(".fit") {
            "fits"
        } else if filename_lower.ends_with(".csv") || filename_lower.ends_with(".ecsv") {
            "csv"
        } else if filename_lower.ends_with(".tsv") {
            "tsv"
        } else if filename_lower.ends_with(".json") {
            "json"
        } else if filename_lower.ends_with(".in") {
            "cloudy_in"
        } else if filename_lower.ends_with(".ovr") {
            "cloudy_ovr"
        } else if filename_lower.ends_with(".ski") {
            "skirt_ski"
        } else if filename_lower.ends_with(".inp") {
            "radmc3d_inp"
        } else if filename_lower.ends_with(".cfg") || filename_lower.ends_with(".nml") {
            "rascas_cfg"
        } else if filename_lower.ends_with(".param")
            || filename_lower.ends_with(".par")
            || filename_lower.ends_with(".ini")
            || filename_lower.ends_with(".mhd")
        {
            "param_file"
        } else {
            "ascii_table"
        }
    }

    fn next_upload_id() -> String {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let seq = UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
        format!("up-{ts}-{seq}")
    }

    fn dir_size_and_mtime(dir: &Path) -> (u64, SystemTime) {
        let mut total = 0u64;
        let mut latest = std::fs::metadata(dir)
            .and_then(|m| m.modified())
            .unwrap_or(UNIX_EPOCH);
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Ok(meta) = entry.metadata() {
                    if let Ok(mtime) = meta.modified() {
                        if mtime > latest {
                            latest = mtime;
                        }
                    }
                    if meta.is_file() {
                        total = total.saturating_add(meta.len());
                    } else if meta.is_dir() {
                        let (sub_bytes, sub_mtime) = dir_size_and_mtime(&path);
                        total = total.saturating_add(sub_bytes);
                        if sub_mtime > latest {
                            latest = sub_mtime;
                        }
                    }
                }
            }
        }
        (total, latest)
    }

    /// Prune expired and excess upload directories under `<cache_dir>/toolkit_uploads`
    /// so unreferenced uploads never accumulate unboundedly on disk.
    pub fn prune_toolkit_uploads(
        uploads_root: &Path,
        max_total_bytes: u64,
        max_entries: usize,
        max_age: Duration,
    ) {
        let Ok(toolkit_dirs) = std::fs::read_dir(uploads_root) else {
            return;
        };
        let now = SystemTime::now();
        let mut retained: Vec<(SystemTime, PathBuf, u64)> = Vec::new();
        let mut total_bytes: u64 = 0;

        for tk_entry in toolkit_dirs.flatten() {
            let tk_path = tk_entry.path();
            if !tk_path.is_dir() {
                continue;
            }
            let Ok(upload_dirs) = std::fs::read_dir(&tk_path) else {
                continue;
            };
            for up_entry in upload_dirs.flatten() {
                let up_path = up_entry.path();
                if !up_path.is_dir() {
                    continue;
                }
                let (bytes, mtime) = dir_size_and_mtime(&up_path);
                let age = now.duration_since(mtime).unwrap_or_default();
                if age >= max_age {
                    let _ = std::fs::remove_dir_all(&up_path);
                    continue;
                }
                total_bytes = total_bytes.saturating_add(bytes);
                retained.push((mtime, up_path, bytes));
            }
            if std::fs::read_dir(&tk_path)
                .map(|mut it| it.next().is_none())
                .unwrap_or(false)
            {
                let _ = std::fs::remove_dir(&tk_path);
            }
        }

        // Oldest-first eviction to respect both total disk quota and entry count.
        retained.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let mut remaining_count = retained.len();
        for (_, up_path, bytes) in retained {
            if total_bytes <= max_total_bytes && remaining_count <= max_entries {
                break;
            }
            let _ = std::fs::remove_dir_all(&up_path);
            total_bytes = total_bytes.saturating_sub(bytes);
            remaining_count = remaining_count.saturating_sub(1);
            if let Some(parent) = up_path.parent() {
                if std::fs::read_dir(parent)
                    .map(|mut it| it.next().is_none())
                    .unwrap_or(false)
                {
                    let _ = std::fs::remove_dir(parent);
                }
            }
        }
    }

    /// Parse a single-quoted FITS string value, decoding doubled quotes (`''` -> `'`).
    fn parse_fits_quoted_string(raw_val: &str) -> String {
        let Some(rest) = raw_val.strip_prefix('\'') else {
            return raw_val.split('/').next().unwrap_or("").trim().to_string();
        };
        let mut out = String::new();
        let mut chars = rest.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next();
                    out.push('\'');
                } else {
                    break;
                }
            } else {
                out.push(ch);
            }
        }
        out.trim().to_string()
    }

    /// Parse a FITS 80-byte card block (primary HDU) in pure Rust.
    pub fn parse_fits_primary_header(bytes: &[u8]) -> Result<FitsHduInfo, String> {
        if bytes.len() < 80 {
            return Err("File is too short to be a valid FITS file (< 80 bytes).".to_string());
        }
        if !bytes.starts_with(b"SIMPLE  =") {
            return Err("Not a valid FITS file: missing 'SIMPLE  =' primary header card.".to_string());
        }

        let mut cards = Map::new();
        let mut bitpix: Option<i64> = None;
        let mut naxis: Option<i64> = None;
        let mut extname: Option<String> = None;
        let mut dims_map: Vec<(usize, i64)> = Vec::new();
        let mut found_end = false;

        let max_cards = (bytes.len() / 80).min(1024);
        for i in 0..max_cards {
            let card = &bytes[i * 80..(i + 1) * 80];
            // Slice raw 80-byte FITS columns before lossy UTF-8 conversion so invalid bytes
            // expanding to U+FFFD cannot shift byte offsets 8/10 across char boundaries.
            let key_lossy = String::from_utf8_lossy(&card[..8]);
            let key = key_lossy.trim();
            if key == "END" {
                found_end = true;
                break;
            }
            if key.is_empty() || key == "COMMENT" || key == "HISTORY" || &card[8..10] != b"= " {
                continue;
            }
            let raw_val_lossy = String::from_utf8_lossy(&card[10..]);
            let raw_val = raw_val_lossy.trim();
            let val_str = parse_fits_quoted_string(raw_val);

            if key == "BITPIX" {
                let parsed = val_str.parse::<i64>().map_err(|_| {
                    format!("Malformed FITS header: invalid BITPIX value '{val_str}'.")
                })?;
                if !matches!(parsed, 8 | 16 | 32 | 64 | -32 | -64) {
                    return Err(format!(
                        "Malformed FITS header: unsupported BITPIX={parsed} (expected 8, 16, 32, 64, -32, or -64)."
                    ));
                }
                bitpix = Some(parsed);
            } else if key == "NAXIS" {
                let parsed = val_str.parse::<i64>().map_err(|_| {
                    format!("Malformed FITS header: invalid NAXIS value '{val_str}'.")
                })?;
                if !(0..=999).contains(&parsed) {
                    return Err(format!(
                        "Malformed FITS header: NAXIS={parsed} must be in 0..=999."
                    ));
                }
                naxis = Some(parsed);
            } else if let Some(axis_s) = key.strip_prefix("NAXIS") {
                if let (Ok(axis_idx), Ok(dim_val)) = (axis_s.parse::<usize>(), val_str.parse::<i64>()) {
                    if dim_val < 0 {
                        return Err(format!(
                            "Malformed FITS header: negative dimension NAXIS{axis_idx}={dim_val}."
                        ));
                    }
                    dims_map.push((axis_idx, dim_val));
                }
            } else if key == "EXTNAME" && !val_str.is_empty() {
                extname = Some(val_str.clone());
            }

            if matches!(
                key,
                "OBJECT"
                    | "TELESCOP"
                    | "INSTRUME"
                    | "BUNIT"
                    | "CTYPE1"
                    | "CTYPE2"
                    | "CTYPE3"
                    | "CUNIT1"
                    | "CUNIT2"
                    | "CUNIT3"
                    | "CRPIX1"
                    | "CRPIX2"
                    | "CRPIX3"
                    | "CRVAL1"
                    | "CRVAL2"
                    | "CRVAL3"
                    | "CDELT1"
                    | "CDELT2"
                    | "CDELT3"
                    | "CD1_1"
                    | "CD1_2"
                    | "CD2_1"
                    | "CD2_2"
                    | "RESTFRQ"
                    | "RESTWAV"
                    | "REDSHIFT"
                    | "Z"
            ) {
                if let Ok(num) = val_str.parse::<f64>() {
                    if num.is_finite() {
                        cards.insert(key.to_string(), Value::from(num));
                        continue;
                    }
                }
                if !val_str.is_empty() {
                    cards.insert(key.to_string(), Value::from(val_str));
                }
            }
        }

        if !found_end {
            return Err("Malformed FITS header: missing END card within first 1024 cards.".to_string());
        }

        dims_map.sort_by_key(|(idx, _)| *idx);
        let dims = dims_map.into_iter().map(|(_, v)| v).collect();

        Ok(FitsHduInfo {
            index: 0,
            extname,
            bitpix,
            naxis,
            dims,
            cards,
        })
    }

    fn truncate_preview_line(line: &str, max_bytes: usize) -> String {
        let trimmed = line.trim_end();
        if trimmed.len() <= max_bytes {
            return trimmed.to_string();
        }
        let mut end = max_bytes;
        while end > 0 && !trimmed.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}...", &trimmed[..end])
    }

    fn inspect_text_content(
        text: &str,
        format: &str,
    ) -> (Vec<String>, usize, Vec<String>, Map<String, Value>, String) {
        let lines: Vec<&str> = text.lines().collect();
        let preview_lines: Vec<String> = lines
            .iter()
            .take(12)
            .map(|l| truncate_preview_line(l, 200))
            .collect();

        let mut detected = Map::new();
        let mut columns: Vec<String> = Vec::new();
        let mut data_rows: usize = 0;

        if matches!(format, "csv" | "tsv" | "ascii_table" | "cloudy_ovr") {
            let delim = if format == "tsv" {
                '\t'
            } else if format == "csv" {
                ','
            } else {
                ' '
            };
            for raw in &lines {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if trimmed.starts_with('#') {
                    if columns.is_empty() {
                        let header = trimmed.trim_start_matches('#').trim();
                        let parts: Vec<String> = if delim == ' ' {
                            header.split_whitespace().map(|s| s.to_string()).collect()
                        } else {
                            header
                                .split(delim)
                                .map(|s| s.trim().to_string())
                                .filter(|s| !s.is_empty())
                                .collect()
                        };
                        if !parts.is_empty() {
                            columns = parts;
                        }
                    }
                    continue;
                }
                let parts: Vec<&str> = if delim == ' ' {
                    trimmed.split_whitespace().collect()
                } else {
                    trimmed.split(delim).map(|s| s.trim()).collect()
                };
                let is_numeric_row = !parts.is_empty() && parts[0].parse::<f64>().is_ok();
                if columns.is_empty() && !is_numeric_row {
                    columns = parts
                        .iter()
                        .map(|s| s.trim_matches('"').to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                } else if is_numeric_row {
                    data_rows += 1;
                }
            }
        }

        // Native parameter extraction for RT / simulation input decks
        let mut comment_sed_hint: Option<&'static str> = None;
        let mut hubble_param: Option<f64> = None;
        let mut ref_gas_part_mass_code: Option<f64> = None;
        let mut ski_in_source = false;
        let mut ski_in_medium = false;
        let extract_xml_attr = |line: &str, lower_line: &str, attr_lower: &str| -> Option<String> {
            let needle = format!("{attr_lower}=\"");
            let idx = lower_line.find(&needle)?;
            let rest = &line[idx + needle.len()..];
            let end = rest.find('"')?;
            Some(rest[..end].trim().to_string())
        };
        let parse_leading_f64 = |raw: &str| -> Option<f64> {
            let token = raw.split_whitespace().next()?;
            let v = token.parse::<f64>().ok()?;
            v.is_finite().then_some(v)
        };
        let parse_length_kpc = |raw: &str| -> Option<f64> {
            let mut parts = raw.split_whitespace();
            let val = parts.next()?.parse::<f64>().ok()?;
            if !val.is_finite() || val <= 0.0 {
                return None;
            }
            let unit = parts.next().unwrap_or("pc").to_ascii_lowercase();
            match unit.as_str() {
                "kpc" => Some(val),
                "mpc" => Some(val * 1000.0),
                _ => Some(val / 1000.0),
            }
        };
        for raw in &lines {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed.starts_with('%') {
                continue;
            }
            if trimmed.starts_with('#') || trimmed.starts_with('!') {
                // HaloSight's own exported FG11/FG20 inline `interpolate` decks identify their
                // UVB prescription in leading comments (e.g. `# FG11 ...` / `# FG20 ...`).
                let comment_lower = trimmed.to_ascii_lowercase();
                if comment_sed_hint.is_none() {
                    if comment_lower.contains("fg20")
                        || comment_lower.contains("faucher-giguere (2020)")
                        || comment_lower.contains("faucher-giguere 2020")
                    {
                        comment_sed_hint = Some("fg20");
                    } else if comment_lower.contains("fg11")
                        || comment_lower.contains("fg_uvb_dec11")
                    {
                        comment_sed_hint = Some("fg11");
                    }
                }
                continue;
            }
            let lower = trimmed.to_ascii_lowercase();
            if format == "skirt_ski" {
                if lower.contains("<geometricsource") || lower.contains("<sourcesystem") {
                    ski_in_source = true;
                    ski_in_medium = false;
                } else if lower.contains("</geometricsource>") || lower.contains("</sourcesystem>") {
                    ski_in_source = false;
                } else if lower.contains("<geometricmedium") || lower.contains("<mediumsystem") {
                    ski_in_medium = true;
                    ski_in_source = false;
                } else if lower.contains("</geometricmedium>") || lower.contains("</mediumsystem>") {
                    ski_in_medium = false;
                }
            }
            let tokens: Vec<&str> = trimmed.split_whitespace().collect();
            let has_linear = tokens.iter().any(|t| t.eq_ignore_ascii_case("linear"));
            let has_log = tokens.iter().any(|t| t.eq_ignore_ascii_case("log"));

            // CLOUDY .in commands
            if lower.starts_with("hden ") && tokens.len() >= 2 {
                if let Ok(v) = tokens[1].parse::<f64>() {
                    if v.is_finite() {
                        let log_nh = if has_linear {
                            if v > 0.0 { Some(v.log10()) } else { None }
                        } else {
                            Some(v)
                        };
                        if let Some(val) = log_nh {
                            detected.insert("log_nh".to_string(), Value::from(val));
                        }
                    }
                }
            } else if lower.starts_with("metals ") && tokens.len() >= 2 {
                if let Ok(v) = tokens[1].parse::<f64>() {
                    if v.is_finite() {
                        // In CLOUDY, `metals <val> log` is log10(Z/Z_sun), while `metals <val> linear`
                        // (or a positive bare scale factor without `log`) is linear Z/Z_sun.
                        let log_z = if has_linear || (!has_log && v > 0.0) {
                            if v > 0.0 { Some(v.log10()) } else { None }
                        } else {
                            Some(v)
                        };
                        if let Some(val) = log_z {
                            detected.insert("log_z_sun".to_string(), Value::from(val));
                        }
                    }
                }
            } else if lower.starts_with("ionization parameter ") && tokens.len() >= 3 {
                if let Ok(v) = tokens[2].parse::<f64>() {
                    if v.is_finite() {
                        let log_u = if has_linear {
                            if v > 0.0 { Some(v.log10()) } else { None }
                        } else {
                            Some(v)
                        };
                        if let Some(val) = log_u {
                            detected.insert("log_u".to_string(), Value::from(val));
                        }
                    }
                }
            } else if lower.starts_with("cmb") {
                detected.insert("include_cmb".to_string(), Value::from(true));
                if let Some(pos) = tokens.iter().position(|t| t.eq_ignore_ascii_case("redshift")) {
                    if let Some(z_s) = tokens.get(pos + 1) {
                        if let Ok(z) = z_s.parse::<f64>() {
                            if z.is_finite() {
                                detected.insert("redshift".to_string(), Value::from(z));
                            }
                        }
                    }
                }
            } else if lower.starts_with("table hm12") {
                detected.insert("sed".to_string(), Value::from("hm12"));
                if let Some(pos) = tokens.iter().position(|t| t.eq_ignore_ascii_case("redshift")) {
                    if let Some(z_s) = tokens.get(pos + 1) {
                        if let Ok(z) = z_s.parse::<f64>() {
                            if z.is_finite() {
                                detected.insert("redshift".to_string(), Value::from(z));
                            }
                        }
                    }
                }
            } else if lower.starts_with("table fg20") {
                detected.insert("sed".to_string(), Value::from("fg20"));
            } else if lower.starts_with("table fg11") {
                detected.insert("sed".to_string(), Value::from("fg11"));
            } else if lower.starts_with("table agn") || lower.starts_with("agn ") {
                detected.insert("sed".to_string(), Value::from("agn_power_law"));
                if let Some(idx) = lower.find("a(ox)") {
                    let rest = &trimmed[idx + "a(ox)".len()..];
                    if let Some((_, rhs)) = rest.split_once('=') {
                        let num_s = rhs
                            .trim()
                            .split(|c: char| c.is_whitespace() || c == ',')
                            .next()
                            .unwrap_or("");
                        if let Ok(aox) = num_s.parse::<f64>() {
                            if aox.is_finite() {
                                detected.insert("agn_alpha_ox".to_string(), Value::from(aox));
                            }
                        }
                    }
                }
            } else if lower.starts_with("interpolate ") {
                if !detected.contains_key("sed") {
                    if let Some(hint) = comment_sed_hint {
                        detected.insert("sed".to_string(), Value::from(hint));
                    }
                }
            } else if lower.starts_with("blackbody") {
                detected.insert("sed".to_string(), Value::from("blackbody"));
                if tokens.len() >= 2 {
                    if let Ok(t) = tokens[1].parse::<f64>() {
                        if t.is_finite() {
                            detected.insert("blackbody_temp_k".to_string(), Value::from(t));
                        }
                    }
                }
            } else if lower.starts_with("coronal") {
                detected.insert("sed".to_string(), Value::from("cie"));
                if tokens.len() >= 2 {
                    if let Ok(t) = tokens[1].parse::<f64>() {
                        if t.is_finite() {
                            let log_t = if has_linear || (!has_log && t > 20.0) {
                                if t > 0.0 { Some(t.log10()) } else { None }
                            } else {
                                Some(t)
                            };
                            if let Some(val) = log_t {
                                detected.insert("log_t_eval".to_string(), Value::from(val));
                            }
                        }
                    }
                }
            } else if lower.starts_with("constant temperature ") && tokens.len() >= 3 {
                if let Ok(t) = tokens[2].parse::<f64>() {
                    if t.is_finite() {
                        let log_t = if has_linear || (!has_log && t > 20.0) {
                            if t > 0.0 { Some(t.log10()) } else { None }
                        } else {
                            Some(t)
                        };
                        if let Some(val) = log_t {
                            detected.insert(
                                "constant_temperature_log".to_string(),
                                Value::from(val),
                            );
                        }
                    }
                }
            } else if lower.starts_with("stop column density") && tokens.len() >= 4 {
                if let Ok(v) = tokens[3].parse::<f64>() {
                    if v.is_finite() {
                        detected.insert("stop_column_density".to_string(), Value::from(v));
                    }
                }
            } else if lower.starts_with("stop temperature") && tokens.len() >= 3 {
                if let Ok(v) = tokens[2].parse::<f64>() {
                    if v.is_finite() {
                        detected.insert("stop_temperature_k".to_string(), Value::from(v));
                    }
                }
            } else if lower.starts_with("cosmic rays") {
                detected.insert("cosmic_rays".to_string(), Value::from(true));
            } else if lower.starts_with("grains") {
                detected.insert("grains".to_string(), Value::from(true));
            }

            // Key = Value style (RADMC-3D radmc3d.inp, RASCAS .cfg/.nml, AREPO param.txt, Athena++ athinput / PLUTO pluto.ini)
            let kv: Option<(&str, &str)> = if let Some((k, v)) = trimmed.split_once('=') {
                Some((k.trim(), v.trim().trim_matches('"').trim_matches('\'')))
            } else if tokens.len() >= 2 && (format == "param_file" || format == "ascii_table") {
                Some((tokens[0], tokens[1]))
            } else {
                None
            };
            if let Some((k, v_raw)) = kv {
                let v_clean = v_raw.split(['#', '!', '%']).next().unwrap_or("").trim();
                let k_lower = k.to_ascii_lowercase();
                if k_lower == "cosmo" {
                    if v_clean.eq_ignore_ascii_case(".true.") || v_clean.eq_ignore_ascii_case("true") {
                        detected.insert("cosmo_enabled".to_string(), Value::from(true));
                    } else if v_clean.eq_ignore_ascii_case(".false.") || v_clean.eq_ignore_ascii_case("false") {
                        detected.insert("cosmo_enabled".to_string(), Value::from(false));
                    }
                } else if k_lower == "rt" {
                    if v_clean.eq_ignore_ascii_case(".true.") || v_clean.eq_ignore_ascii_case("true") {
                        detected.insert("rt_enabled".to_string(), Value::from(true));
                    } else if v_clean.eq_ignore_ascii_case(".false.") || v_clean.eq_ignore_ascii_case("false") {
                        detected.insert("rt_enabled".to_string(), Value::from(false));
                    }
                } else if k_lower == "riemann" {
                    if v_clean.eq_ignore_ascii_case("hlld") {
                        detected.insert("mhd_enabled".to_string(), Value::from(true));
                    } else if v_clean.eq_ignore_ascii_case("hllc") {
                        detected.insert("mhd_enabled".to_string(), Value::from(false));
                    }
                } else if k_lower == "m_refine" {
                    if let Some(first_tok) = v_clean.split(',').next() {
                        if let Ok(num) = first_tok.trim().parse::<f64>() {
                            if num.is_finite() && num > 0.0 {
                                detected.insert("m_refine".to_string(), Value::from(num));
                            }
                        }
                    }
                } else if k_lower == "jeans_refine" {
                    if let Some(first_tok) = v_clean.split(',').next() {
                        if let Ok(num) = first_tok.trim().parse::<u64>() {
                            if num >= 1 {
                                detected.insert("jeans_ncells".to_string(), Value::from(num));
                            }
                        }
                    }
                } else if let Ok(num) = v_clean.parse::<f64>() {
                    if num.is_finite() {
                        match k_lower.as_str() {
                            "redshift" | "z" | "z_final" => {
                                detected.insert("redshift".to_string(), Value::from(num));
                            }
                            "aout" => {
                                if num > 0.0 && num <= 1.0 {
                                    detected.insert("redshift".to_string(), Value::from((1.0 / num - 1.0).max(0.0)));
                                }
                            }
                            "boxlen" => {
                                if num > 0.0 {
                                    detected.insert("box_len_mpc_h".to_string(), Value::from(num));
                                }
                            }
                            "levelmin" => {
                                if num >= 1.0 {
                                    detected.insert("levelmin".to_string(), Value::from(num as u64));
                                }
                            }
                            "levelmax" => {
                                if num >= 2.0 {
                                    detected.insert("levelmax".to_string(), Value::from(num as u64));
                                }
                            }
                            "t2_star" => {
                                if num > 0.0 {
                                    detected.insert("t_floor_k".to_string(), Value::from(num));
                                }
                            }
                            "g_star" => {
                                if num > 0.0 {
                                    detected.insert("gamma_poly".to_string(), Value::from(num));
                                }
                            }
                            "n_star" => {
                                if num > 0.0 {
                                    detected.insert("n_star_cm3".to_string(), Value::from(num));
                                }
                            }
                            "eps_star" => {
                                if num > 0.0 {
                                    detected.insert("eps_star_base".to_string(), Value::from(num));
                                }
                            }
                            "timemax" => {
                                if num > 0.0 && num <= 1.0 && !detected.contains_key("redshift") {
                                    let z = (1.0 / num - 1.0).max(0.0);
                                    detected.insert("redshift".to_string(), Value::from(z));
                                }
                            }
                            "timebegin" => {
                                if num > 0.0 && num <= 1.0 {
                                    let z_start = (1.0 / num - 1.0).max(0.0);
                                    detected.insert("z_start".to_string(), Value::from(z_start));
                                }
                            }
                            "hubbleparam" | "hubble_param" => {
                                if num > 0.0 && num <= 2.0 {
                                    hubble_param = Some(num);
                                    detected.insert("hubble_param".to_string(), Value::from(num));
                                }
                            }
                            "courantfac" | "courant_fac" => {
                                detected.insert("courant_fac".to_string(), Value::from(num));
                            }
                            "targetgasmass" | "target_gas_mass_msun" => {
                                if num > 0.0 {
                                    detected.insert("target_gas_mass_msun".to_string(), Value::from(num));
                                }
                            }
                            "referencegaspartmass" => {
                                // AREPO internal mass unit is 1e10 Msun/h; converted after loop once HubbleParam is known
                                if num > 0.0 {
                                    ref_gas_part_mass_code = Some(num);
                                    detected.insert(
                                        "reference_gas_part_mass_code".to_string(),
                                        Value::from(num),
                                    );
                                }
                            }
                            "quasarthreshold" => {
                                if num > 0.0 {
                                    detected.insert("chi_0".to_string(), Value::from(num));
                                }
                            }
                            "quasarthresholdpower" => {
                                if num > 0.0 {
                                    detected.insert("chi_beta".to_string(), Value::from(num));
                                }
                            }
                            "radiofeedbackfactor" => {
                                if num > 0.0 {
                                    detected.insert("eps_kin_max".to_string(), Value::from(num));
                                }
                            }
                            "nphot" | "n_photons" | "nbundle" | "nphotonpackets" => {
                                detected.insert("n_photons".to_string(), Value::from(num as u64));
                            }
                            "nphot_scat" => {
                                detected
                                    .entry("n_photons".to_string())
                                    .or_insert_with(|| Value::from(num as u64));
                            }
                            "tau_dust" | "tau_dust_target" => {
                                detected.insert("tau_dust".to_string(), Value::from(num));
                            }
                            "log_nhi_cm2" | "log_nhi" => {
                                detected.insert("log_nhi_cm2".to_string(), Value::from(num));
                            }
                            "v_exp" | "v_exp_kms" => {
                                detected.insert("v_exp_kms".to_string(), Value::from(num));
                            }
                            "v_turb" | "v_turb_kms" => {
                                detected.insert("v_turb_kms".to_string(), Value::from(num));
                            }
                            "temperature_k" | "temp_k" => {
                                detected.insert("temperature_k".to_string(), Value::from(num));
                            }
                            "inclination" | "inclination_deg" => {
                                detected.insert("inclination_deg".to_string(), Value::from(num));
                            }
                            "nx1" if num >= 16.0 => {
                                detected.insert("nx1".to_string(), Value::from(num.round() as u64));
                            }
                            "nx2" if num >= 1.0 => {
                                detected.insert("nx2".to_string(), Value::from(num.round() as u64));
                            }
                            "gamma" if (1.05..=2.5).contains(&num) => {
                                detected.insert("gamma".to_string(), Value::from(num));
                            }
                            "cfl_number" | "cfl" if (0.05..=0.8).contains(&num) => {
                                detected.insert("cfl".to_string(), Value::from(num));
                            }
                            "tlim" | "tstop" | "t_end" if (0.005..=2.5).contains(&num) => {
                                detected.insert("t_end".to_string(), Value::from(num));
                            }
                            "nlim" | "max_steps" if (1.0..=2000.0).contains(&num) => {
                                detected.insert("max_steps".to_string(), Value::from(num.round() as u64));
                            }
                            "b0" | "b0_field" if (-5.0..=5.0).contains(&num) => {
                                detected.insert("b0".to_string(), Value::from(num));
                            }
                            "amp" | "perturbation" if (0.0..=5.0).contains(&num) => {
                                detected.insert("perturbation".to_string(), Value::from(num));
                            }
                            _ => {}
                        }
                    }
                } else if !v_clean.is_empty() {
                    match k_lower.as_str() {
                        "preset" | "preset_id" | "problem_id" => {
                            detected.insert("preset".to_string(), Value::from(v_clean));
                        }
                        "solver" => {
                            detected.insert("riemann_solver".to_string(), Value::from(v_clean.to_ascii_lowercase()));
                        }
                        _ => {}
                    }
                }
            }

            // SKIRT .ski XML attributes and tags (halosight.ski round-trip)
            if format == "skirt_ski" {
                if let Some(raw) = extract_xml_attr(trimmed, &lower, "inclination") {
                    if let Some(inc) = parse_leading_f64(&raw) {
                        if (0.0..=90.0).contains(&inc) {
                            detected.insert("inclination_deg".to_string(), Value::from(inc));
                        }
                    }
                }
                if let Some(raw) = extract_xml_attr(trimmed, &lower, "redshift") {
                    if let Some(z) = parse_leading_f64(&raw) {
                        if (0.0..=6.0).contains(&z) {
                            detected.insert("redshift".to_string(), Value::from(z));
                        }
                    }
                }
                if let Some(raw) = extract_xml_attr(trimmed, &lower, "numpackets") {
                    if let Some(n) = parse_leading_f64(&raw) {
                        if n >= 1.0 {
                            detected.insert("n_photons".to_string(), Value::from(n as u64));
                        }
                    }
                }
                if lower.contains("<expdiskgeometry") {
                    if let Some(raw_len) = extract_xml_attr(trimmed, &lower, "scalelength") {
                        if let Some(len_kpc) = parse_length_kpc(&raw_len) {
                            if ski_in_source || !detected.contains_key("scale_radius_kpc") {
                                let r_kpc = if ski_in_medium && !ski_in_source {
                                    len_kpc / 1.25
                                } else {
                                    len_kpc
                                };
                                detected.insert("scale_radius_kpc".to_string(), Value::from(r_kpc));
                            }
                        }
                    }
                    if let Some(raw_h) = extract_xml_attr(trimmed, &lower, "scaleheight") {
                        if let Some(h_kpc) = parse_length_kpc(&raw_h) {
                            if ski_in_medium {
                                detected
                                    .insert("dust_scale_height_kpc".to_string(), Value::from(h_kpc));
                            } else if ski_in_source {
                                detected.insert(
                                    "stellar_scale_height_kpc".to_string(),
                                    Value::from(h_kpc),
                                );
                            }
                        }
                    }
                }
                if lower.contains("massmaterialnormalization") {
                    if let Some(raw_m) = extract_xml_attr(trimmed, &lower, "mass") {
                        if let Some(m_msun) = parse_leading_f64(&raw_m) {
                            if m_msun > 0.0 {
                                detected.insert(
                                    "log10_mdust_msun".to_string(),
                                    Value::from(m_msun.log10()),
                                );
                            }
                        }
                    }
                }
                if lower.contains("<themisdustmix") {
                    detected.insert("dust_mix".to_string(), Value::from("themis"));
                } else if lower.contains("<zubkodustmix") {
                    detected.insert("dust_mix".to_string(), Value::from("zubko"));
                } else if lower.contains("<drainelidustmix") {
                    detected.insert("dust_mix".to_string(), Value::from("draine_li"));
                }
            }
        }

        // Convert AREPO ReferenceGasPartMass (1e10 Msun/h) -> physical Msun using HubbleParam (default TNG h = 0.6774)
        if let Some(code_mass) = ref_gas_part_mass_code {
            let h = hubble_param.unwrap_or(0.6774);
            let msun = (code_mass * 1.0e10) / h;
            if msun.is_finite() && msun > 0.0 {
                detected.insert("target_gas_mass_msun".to_string(), Value::from(msun));
            }
        }

        let row_count = if data_rows > 0 { data_rows } else { lines.len() };
        let summary = if !columns.is_empty() && data_rows > 0 {
            format!(
                "{} ({} rows, {} columns)",
                format.to_ascii_uppercase(),
                data_rows,
                columns.len()
            )
        } else if !detected.is_empty() {
            format!(
                "{} ({} lines, {} parameters detected)",
                format.to_ascii_uppercase(),
                lines.len(),
                detected.len()
            )
        } else {
            format!("{} ({} lines)", format.to_ascii_uppercase(), lines.len())
        };

        (columns, row_count, preview_lines, detected, summary)
    }

    const H5PY_INSPECT_SCRIPT: &str = r#"import json, sys
try:
    import h5py
except Exception as exc:
    print(json.dumps({"h5py_available": False, "error": str(exc)}))
    sys.exit(0)

path = sys.argv[1]
groups = []
datasets = []
header_attrs = {}
athena_attrs = {}

def _scalar(val):
    if hasattr(val, "tolist"):
        val = val.tolist()
    if isinstance(val, (bytes, bytearray)):
        return val.decode("utf-8", errors="replace")
    if isinstance(val, (int, float, str, bool)):
        return val
    if isinstance(val, list) and len(val) <= 16:
        return [_scalar(v) for v in val]
    return str(val)[:120]

try:
    with h5py.File(path, "r") as f:
        groups = [str(k) for k in list(f.keys())[:32]]
        if "Header" in f:
            hdr = f["Header"].attrs
            for key in ("Redshift", "Time", "BoxSize", "HubbleParam", "Omega0", "OmegaLambda", "NumPart_Total", "NumFilesPerSnapshot"):
                if key in hdr:
                    header_attrs[key] = _scalar(hdr[key])
        for key in ("Time", "NumCycles", "RootGridSize", "RootGridX1", "RootGridX2", "RootGridX3", "MeshBlockSize", "NumMeshBlocks", "VariableNames", "DatasetNames", "Coordinates", "MaxLevel"):
            if key in f.attrs:
                athena_attrs[key] = _scalar(f.attrs[key])
        def _visit(name, obj):
            if len(datasets) >= 24:
                return
            if isinstance(obj, h5py.Dataset):
                datasets.append({
                    "path": str(name),
                    "shape": [int(x) for x in obj.shape],
                    "dtype": str(obj.dtype),
                })
        f.visititems(_visit)
except Exception as exc:
    print(json.dumps({"h5py_available": True, "open_error": str(exc)}))
    sys.exit(0)

print(json.dumps({
    "h5py_available": True,
    "groups": groups,
    "datasets": datasets,
    "header_attrs": header_attrs,
    "athena_attrs": athena_attrs,
}))
"#;

    enum Hdf5InspectOutcome {
        Inspected {
            groups: Vec<String>,
            datasets: Vec<Hdf5DatasetInfo>,
            detected: Map<String, Value>,
            warnings: Vec<String>,
        },
        MalformedFile(String),
        H5pyUnavailable {
            warnings: Vec<String>,
        },
    }

    async fn inspect_hdf5_with_python(
        state: &AppState,
        path: &Path,
    ) -> Hdf5InspectOutcome {
        let mut warnings = Vec::new();
        let (py_exe, group) = match state.envs.managed_python_for_group("cgm") {
            Some(exe) => (exe, Some("cgm")),
            None => (PathBuf::from(resolve_python_executable()), None),
        };

        let mut cmd = Command::new(&py_exe);
        cmd.arg("-I")
            .arg("-c")
            .arg(H5PY_INSPECT_SCRIPT)
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        configure_sanitized_python_env(&mut cmd);
        isolate_managed_python(&mut cmd, group);
        crate::security::prepare_isolated_subprocess(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(err) => {
                warnings.push(format!(
                    "HDF5 signature verified; h5py probe could not spawn ({err})."
                ));
                return Hdf5InspectOutcome::H5pyUnavailable { warnings };
            }
        };
        let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

        const HDF5_INSPECT_MAX_STDOUT_BYTES: usize = 2 * 1024 * 1024;
        const HDF5_INSPECT_MAX_STDERR_BYTES: usize = 64 * 1024;
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let io_fut = async {
            let read_out = async {
                match stdout_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(
                        s,
                        HDF5_INSPECT_MAX_STDOUT_BYTES,
                    )
                    .await
                    .unwrap_or_else(|_| (Vec::new(), false)),
                    None => (Vec::new(), false),
                }
            };
            let read_err = async {
                match stderr_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(
                        s,
                        HDF5_INSPECT_MAX_STDERR_BYTES,
                    )
                    .await
                    .map(|(b, _)| b)
                    .unwrap_or_default(),
                    None => Vec::new(),
                }
            };
            let ((out_buf, out_truncated), _err_buf, status) =
                tokio::join!(read_out, read_err, child.wait());
            (status, out_buf, out_truncated)
        };

        let (status, stdout_bytes, stdout_truncated) =
            match tokio::time::timeout(HDF5_INSPECT_TIMEOUT, io_fut).await {
                Ok((Ok(status), out_buf, out_truncated)) => {
                    pg_guard.disarm();
                    (status, out_buf, out_truncated)
                }
                Ok((Err(err), _, _)) => {
                    pg_guard.disarm();
                    warnings.push(format!(
                        "HDF5 signature verified; h5py probe failed ({err})."
                    ));
                    return Hdf5InspectOutcome::H5pyUnavailable { warnings };
                }
                Err(_) => {
                    pg_guard.kill_now();
                    let _ = child.start_kill();
                    let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                    pg_guard.disarm();
                    warnings.push("HDF5 signature verified; h5py inspection timed out after 10s.".to_string());
                    return Hdf5InspectOutcome::H5pyUnavailable { warnings };
                }
            };

        if !status.success() || stdout_truncated {
            warnings.push(
                "HDF5 signature verified; h5py inspection returned a non-zero exit status.".to_string(),
            );
            return Hdf5InspectOutcome::H5pyUnavailable { warnings };
        }

        let Ok(val) = serde_json::from_slice::<Value>(&stdout_bytes) else {
            warnings.push("HDF5 signature verified; h5py inspection produced unreadable output.".to_string());
            return Hdf5InspectOutcome::H5pyUnavailable { warnings };
        };

        let h5py_ok = val
            .get("h5py_available")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !h5py_ok {
            warnings.push(
                "HDF5 signature verified; install the managed cgm environment (h5py) to inspect internal datasets and Header attributes."
                    .to_string(),
            );
            return Hdf5InspectOutcome::H5pyUnavailable { warnings };
        }

        if let Some(open_err) = val.get("open_error").and_then(Value::as_str) {
            return Hdf5InspectOutcome::MalformedFile(format!(
                "Malformed or truncated HDF5 file: {open_err}"
            ));
        }

        let groups: Vec<String> = val
            .get("groups")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(ToString::to_string)
                    .collect()
            })
            .unwrap_or_default();

        let datasets: Vec<Hdf5DatasetInfo> = val
            .get("datasets")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let path = item.get("path")?.as_str()?.to_string();
                        let dtype = item.get("dtype")?.as_str()?.to_string();
                        let shape = item
                            .get("shape")?
                            .as_array()?
                            .iter()
                            .filter_map(Value::as_u64)
                            .map(|n| n as usize)
                            .collect();
                        Some(Hdf5DatasetInfo { path, shape, dtype })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let mut detected = Map::new();
        if let Some(hdr) = val.get("header_attrs").and_then(Value::as_object) {
            if let Some(z) = hdr.get("Redshift").and_then(Value::as_f64) {
                if z.is_finite() {
                    detected.insert("redshift".to_string(), Value::from(z));
                }
            }
            if let Some(b) = hdr.get("BoxSize").and_then(Value::as_f64) {
                if b.is_finite() {
                    detected.insert("box_size".to_string(), Value::from(b));
                }
            }
            if let Some(h) = hdr.get("HubbleParam").and_then(Value::as_f64) {
                if h.is_finite() {
                    detected.insert("hubble_param".to_string(), Value::from(h));
                }
            }
            if let Some(npt) = hdr.get("NumPart_Total") {
                detected.insert("num_part_total".to_string(), npt.clone());
            }
        }
        if let Some(ath) = val.get("athena_attrs").and_then(Value::as_object) {
            if let Some(t) = ath.get("Time").and_then(Value::as_f64) {
                if t.is_finite() {
                    detected.insert("time_code".to_string(), Value::from(t));
                }
            }
            if let Some(cyc) = ath.get("NumCycles").and_then(Value::as_u64) {
                detected.insert("cycle".to_string(), Value::from(cyc));
            }
            if let Some(nmb) = ath.get("NumMeshBlocks").and_then(Value::as_u64) {
                detected.insert("num_meshblocks".to_string(), Value::from(nmb));
            }
            if let Some(coords) = ath.get("Coordinates").and_then(Value::as_str) {
                detected.insert("coordinates".to_string(), Value::from(coords));
            }
            if let Some(rgs) = ath.get("RootGridSize").and_then(Value::as_array) {
                detected.insert("root_grid_size".to_string(), Value::Array(rgs.clone()));
                if let Some(nx1) = rgs.first().and_then(Value::as_u64) {
                    detected.insert("nx1".to_string(), Value::from(nx1));
                }
                if let Some(nx2) = rgs.get(1).and_then(Value::as_u64) {
                    detected.insert("nx2".to_string(), Value::from(nx2));
                }
            }
            if let Some(vars) = ath.get("VariableNames") {
                detected.insert("variable_names".to_string(), vars.clone());
            }
        }

        Hdf5InspectOutcome::Inspected {
            groups,
            datasets,
            detected,
            warnings,
        }
    }

    /// `POST /api/toolkit-upload/inspect?toolkit=<id>&filename=<name>`
    pub async fn toolkit_upload_inspect_handler(
        State(state): State<AppState>,
        Query(query): Query<UploadInspectQuery>,
        body: Bytes,
    ) -> Response {
        let toolkit = query.toolkit.trim().to_ascii_lowercase();
        if !ALLOWED_TOOLKITS.contains(&toolkit.as_str()) {
            return bad_request(format!(
                "Unsupported toolkit '{}'. Expected one of: {}",
                crate::api_helpers::truncate_error_value(&toolkit, 64),
                ALLOWED_TOOLKITS.join(", ")
            ));
        }

        let safe_name = match sanitize_upload_filename(&query.filename) {
            Ok(name) => name,
            Err(msg) => return bad_request(msg),
        };

        if body.is_empty() {
            return bad_request("Uploaded file is empty.");
        }
        if body.len() > MAX_TOOLKIT_UPLOAD_BYTES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(serde_json::json!({
                    "error": format!(
                        "Uploaded file exceeds the {} MiB limit.",
                        MAX_TOOLKIT_UPLOAD_BYTES / (1024 * 1024)
                    )
                })),
            )
                .into_response();
        }

        let lower = safe_name.to_ascii_lowercase();
        let format = classify_format(&lower).to_string();
        let sha256 = cgs_core::derived_cache::sha256_hex(&body);
        let upload_id = next_upload_id();

        // Evict expired or over-quota staged uploads before storing the incoming file.
        let uploads_root = state.cache.root().join("toolkit_uploads");
        prune_toolkit_uploads(
            &uploads_root,
            MAX_TOOLKIT_UPLOADS_TOTAL_BYTES.saturating_sub(body.len() as u64),
            MAX_TOOLKIT_UPLOADS_COUNT.saturating_sub(1),
            TOOLKIT_UPLOAD_TTL,
        );

        // Persist into confined cache directory before any external inspection.
        let dir = uploads_root.join(&toolkit).join(&upload_id);
        if let Err(err) = std::fs::create_dir_all(&dir) {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to prepare upload directory: {err}") })),
            )
                .into_response();
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        let file_path = dir.join(&safe_name);
        if let Err(err) = std::fs::write(&file_path, &body) {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to store uploaded file: {err}") })),
            )
                .into_response();
        }

        let upload_ref = format!("upload://{toolkit}/{upload_id}/{safe_name}");

        let mut h5_groups = Vec::new();
        let mut h5_datasets = Vec::new();
        let mut fits_hdus = Vec::new();
        let mut table_columns = Vec::new();
        let mut row_count = 0usize;
        let mut preview_lines = Vec::new();
        let mut detected_params = Map::new();
        let mut warnings = Vec::new();
        let mut h5py_available: Option<bool> = None;
        let inspection_engine: String;
        let summary: String;

        match format.as_str() {
            "hdf5" => {
                const HDF5_MAGIC: &[u8; 8] = b"\x89HDF\r\n\x1a\n";
                if body.len() < 8 || &body[..8] != HDF5_MAGIC {
                    let _ = std::fs::remove_dir_all(&dir);
                    return bad_request(
                        "Not a valid HDF5 file: missing standard 8-byte HDF5 magic signature.",
                    );
                }
                if body.len() < 48 {
                    let _ = std::fs::remove_dir_all(&dir);
                    return bad_request(
                        "Malformed or truncated HDF5 file: shorter than minimum 48-byte superblock.",
                    );
                }
                if body[8] > 3 {
                    let _ = std::fs::remove_dir_all(&dir);
                    return bad_request(format!(
                        "Malformed HDF5 file: invalid superblock version {} (expected 0..=3).",
                        body[8]
                    ));
                }
                match inspect_hdf5_with_python(&state, &file_path).await {
                    Hdf5InspectOutcome::Inspected {
                        groups,
                        datasets,
                        detected,
                        warnings: mut mut_warns,
                    } => {
                        h5py_available = Some(true);
                        h5_groups = groups;
                        h5_datasets = datasets;
                        detected_params = detected;
                        warnings.append(&mut mut_warns);
                        inspection_engine = "h5py".to_string();
                        summary = format!(
                            "HDF5 verified ({} top-level groups, {} datasets inspected)",
                            h5_groups.len(),
                            h5_datasets.len()
                        );
                    }
                    Hdf5InspectOutcome::MalformedFile(msg) => {
                        let _ = std::fs::remove_dir_all(&dir);
                        return bad_request(msg);
                    }
                    Hdf5InspectOutcome::H5pyUnavailable {
                        warnings: mut mut_warns,
                    } => {
                        h5py_available = Some(false);
                        warnings.append(&mut mut_warns);
                        inspection_engine = "magic_header_only".to_string();
                        summary = "HDF5 signature verified (install managed cgm env for h5py inspection)"
                            .to_string();
                    }
                }
            }
            "fits" | "fits_gz" => {
                let header_bytes: Vec<u8> = if format == "fits_gz" {
                    let mut dec = GzDecoder::new(&body[..]).take(MAX_GZIP_FITS_INSPECT_BYTES as u64);
                    let mut out = Vec::new();
                    if let Err(err) = dec.read_to_end(&mut out) {
                        let _ = std::fs::remove_dir_all(&dir);
                        return bad_request(format!("Failed to decompress .fits.gz: {err}"));
                    }
                    out
                } else {
                    body.to_vec()
                };
                match parse_fits_primary_header(&header_bytes) {
                    Ok(hdu) => {
                        if let Some(z) = hdu
                            .cards
                            .get("REDSHIFT")
                            .or_else(|| hdu.cards.get("Z"))
                            .and_then(Value::as_f64)
                        {
                            detected_params.insert("redshift".to_string(), Value::from(z));
                        }
                        let dim_str = if hdu.dims.is_empty() {
                            "0D".to_string()
                        } else {
                            hdu.dims
                                .iter()
                                .map(|d| d.to_string())
                                .collect::<Vec<_>>()
                                .join("x")
                        };
                        summary = format!(
                            "FITS primary HDU verified (NAXIS={}, dims={}, BITPIX={})",
                            hdu.naxis.unwrap_or(0),
                            dim_str,
                            hdu.bitpix.unwrap_or(0)
                        );
                        fits_hdus.push(hdu);
                        inspection_engine = "native_fits_header".to_string();
                    }
                    Err(msg) => {
                        let _ = std::fs::remove_dir_all(&dir);
                        return bad_request(msg);
                    }
                }
            }
            "json" => {
                let text = match std::str::from_utf8(&body) {
                    Ok(s) => s,
                    Err(err) => {
                        let _ = std::fs::remove_dir_all(&dir);
                        return bad_request(format!("Invalid UTF-8 in JSON file: {err}"));
                    }
                };
                let parsed: Value = match serde_json::from_str(text) {
                    Ok(v) => v,
                    Err(err) => {
                        let _ = std::fs::remove_dir_all(&dir);
                        return bad_request(format!("Malformed JSON file: {err}"));
                    }
                };
                preview_lines = text
                    .lines()
                    .take(12)
                    .map(|l| truncate_preview_line(l, 200))
                    .collect();
                match &parsed {
                    Value::Object(obj) => {
                        table_columns = obj.keys().take(64).cloned().collect();
                        if let Some(z) = obj
                            .get("redshift")
                            .or_else(|| obj.get("z"))
                            .and_then(Value::as_f64)
                            .filter(|v| v.is_finite())
                        {
                            detected_params.insert("redshift".to_string(), Value::from(z));
                        }
                        row_count = obj
                            .values()
                            .find_map(|v| v.as_array().map(Vec::len))
                            .unwrap_or(1);
                        summary = format!(
                            "JSON object verified ({} top-level keys, {} rows)",
                            obj.len(),
                            row_count
                        );
                    }
                    Value::Array(arr) => {
                        row_count = arr.len();
                        if let Some(Value::Object(first)) = arr.first() {
                            table_columns = first.keys().take(64).cloned().collect();
                        }
                        summary = format!(
                            "JSON array verified ({} records, {} columns)",
                            arr.len(),
                            table_columns.len()
                        );
                    }
                    _ => {
                        row_count = 1;
                        summary = "JSON scalar value verified".to_string();
                    }
                }
                inspection_engine = "native_json_parser".to_string();
            }
            _ => {
                let text = match std::str::from_utf8(&body) {
                    Ok(s) => s.to_string(),
                    Err(_) => {
                        warnings.push("File contained non-UTF-8 bytes; decoded lossily.".to_string());
                        String::from_utf8_lossy(&body).into_owned()
                    }
                };
                let (cols, rows, prev, detected, sum) = inspect_text_content(&text, &format);
                table_columns = cols;
                row_count = rows;
                preview_lines = prev;
                detected_params = detected;
                summary = sum;
                inspection_engine = "native_text_parser".to_string();
            }
        }

        (
            StatusCode::OK,
            Json(ToolkitUploadInspectResponse {
                upload_ref,
                toolkit,
                filename: safe_name,
                format,
                bytes: body.len(),
                sha256,
                inspection_engine,
                h5py_available,
                summary,
                detected_params,
                h5_groups,
                h5_datasets,
                fits_hdus,
                table_columns,
                row_count,
                preview_lines,
                warnings,
            }),
        )
            .into_response()
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use crate::{build_router, AppState};
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        fn make_test_hdf5_bytes(tmp: &Path, name: &str) -> Vec<u8> {
            let h5_fixture = tmp.join(name);
            // The server's own interpreter: it is the one that will open the fixture.
            let python = resolve_python_executable();
            let has_iso_h5py = std::process::Command::new(&python)
                .args(["-I", "-c", "import h5py"])
                .status()
                .is_ok_and(|s| s.success());
            if has_iso_h5py {
                let script = format!(
                    "import h5py\nwith h5py.File({h5_fixture:?}, 'w') as f:\n    f.create_group('Header').attrs['Redshift'] = 0.0\n"
                );
                if std::process::Command::new(&python)
                    .args(["-I", "-c", &script])
                    .status()
                    .is_ok_and(|s| s.success())
                {
                    if let Ok(bytes) = std::fs::read(&h5_fixture) {
                        return bytes;
                    }
                }
            }
            let mut buf = b"\x89HDF\r\n\x1a\n".to_vec();
            buf.extend_from_slice(&[0u8; 64]);
            buf
        }

        fn make_minimal_fits(naxis1: i64, naxis2: i64, object: &str) -> Vec<u8> {
            let mut block = Vec::new();
            let mut push_card = |s: &str| {
                let mut card = [b' '; 80];
                let b = s.as_bytes();
                let n = b.len().min(80);
                card[..n].copy_from_slice(&b[..n]);
                block.extend_from_slice(&card);
            };
            push_card("SIMPLE  =                    T / standard FITS");
            push_card("BITPIX  =                  -32 / float32");
            push_card("NAXIS   =                    2 / 2D image");
            push_card(&format!("NAXIS1  = {:>20}", naxis1));
            push_card(&format!("NAXIS2  = {:>20}", naxis2));
            push_card(&format!("OBJECT  = '{}'", object));
            push_card("REDSHIFT=                2.350");
            push_card("END");
            while block.len() % 2880 != 0 {
                block.push(b' ');
            }
            block
        }

        #[tokio::test]
        async fn upload_inspect_parses_cloudy_in_and_fits_and_rejects_bad_paths() {
            let tmp = crate::test_temp::unique_test_dir("toolkit-upload-inspect");
            let state = AppState::new(tmp.clone(), tmp.join("ui"));
            let app = build_router(state);

            // 1. CLOUDY .in deck
            let deck = "title CGM Test\nhden -3.20\nmetals -0.75\ntable HM12 redshift 0.35\nstop column density 19.2\ncosmic rays background\n";
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=cloudy&filename=cgm_test.in")
                .body(Body::from(deck))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let raw = String::from_utf8_lossy(&bytes);
            let val: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(val["toolkit"], "cloudy");
            assert_eq!(val["format"], "cloudy_in");
            assert_eq!(val["detected_params"]["log_nh"], -3.2);
            assert_eq!(val["detected_params"]["log_z_sun"], -0.75);
            assert_eq!(val["detected_params"]["redshift"], 0.35);
            assert_eq!(val["detected_params"]["sed"], "hm12");
            assert_eq!(val["detected_params"]["cosmic_rays"], true);
            assert_eq!(val["sha256"].as_str().unwrap().len(), 64);
            assert!(!raw.contains(&tmp.to_string_lossy().to_string()));

            // 2. Real FITS primary HDU
            let fits_bytes = make_minimal_fits(64, 64, "MUSE_LYA_HALO");
            let fits_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=rascas&filename=muse_cube.fits")
                .body(Body::from(fits_bytes))
                .unwrap();
            let fits_resp = app.clone().oneshot(fits_req).await.unwrap();
            assert_eq!(fits_resp.status(), StatusCode::OK);
            let fval: Value =
                serde_json::from_slice(&fits_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(fval["format"], "fits");
            assert_eq!(fval["fits_hdus"][0]["naxis"], 2);
            assert_eq!(fval["fits_hdus"][0]["dims"], serde_json::json!([64, 64]));
            assert_eq!(fval["detected_params"]["redshift"], 2.35);

            // 3. Invalid HDF5 magic bytes -> 400
            let bad_h5 = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=gizmo-fire&filename=fake.hdf5")
                .body(Body::from("not an hdf5 file"))
                .unwrap();
            assert_eq!(
                app.clone().oneshot(bad_h5).await.unwrap().status(),
                StatusCode::BAD_REQUEST
            );

            // 4. Path traversal filename -> 400
            let traversal = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=arepo-sublink&filename=..%2Fsecret.csv")
                .body(Body::from("a,b\n1,2\n"))
                .unwrap();
            assert_eq!(
                app.clone().oneshot(traversal).await.unwrap().status(),
                StatusCode::BAD_REQUEST
            );

            // 5. RAMSES .nml namelist inspection
            let nml_deck = "&RUN_PARAMS\ncosmo=.false.\nrt=.true.\n/\n&AMR_PARAMS\nlevelmin=7\nlevelmax=16\nboxlen=0.060000\n/\n&HYDRO_PARAMS\nriemann='hlld'\n/\n&PHYSICS_PARAMS\nT2_star=100.0\ng_star=2.0\nn_star=50.0\neps_star=0.02\n/\n&REFINE_PARAMS\nm_refine=8.0, 8.0\njeans_refine=8, 8\n/\n";
            let nml_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=ramses&filename=ramses.nml")
                .body(Body::from(nml_deck))
                .unwrap();
            let nml_resp = app.clone().oneshot(nml_req).await.unwrap();
            assert_eq!(nml_resp.status(), StatusCode::OK);
            let nml_val: Value =
                serde_json::from_slice(&nml_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(nml_val["toolkit"], "ramses");
            assert_eq!(nml_val["detected_params"]["cosmo_enabled"], false);
            assert_eq!(nml_val["detected_params"]["rt_enabled"], true);
            assert_eq!(nml_val["detected_params"]["mhd_enabled"], true);
            assert_eq!(nml_val["detected_params"]["levelmin"], 7);
            assert_eq!(nml_val["detected_params"]["levelmax"], 16);
            assert_eq!(nml_val["detected_params"]["box_len_mpc_h"], 0.06);
            assert_eq!(nml_val["detected_params"]["t_floor_k"], 100.0);
            assert_eq!(nml_val["detected_params"]["jeans_ncells"], 8);

            // 6. Unknown toolkit -> 400
            let bad_tk = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=unknown&filename=data.csv")
                .body(Body::from("a,b\n1,2\n"))
                .unwrap();
            assert_eq!(
                app.clone().oneshot(bad_tk).await.unwrap().status(),
                StatusCode::BAD_REQUEST
            );

            // 6. SKIRT halosight.ski round-trip inspection
            let skirt_resp = cgs_core::skirt_toolkit::run_skirt_toolkit(
                &cgs_core::skirt_toolkit::SkirtToolkitRequest {
                    inclination_deg: 72.5,
                    redshift: 0.42,
                    scale_radius_kpc: 4.0,
                    dust_scale_height_kpc: 0.30,
                    stellar_scale_height_kpc: 0.70,
                    log10_mdust_msun: Some(8.25),
                    dust_mix: "zubko".to_string(),
                    num_photons: 2_500_000,
                    map_size: 16,
                    ..Default::default()
                },
            );
            let ski_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=skirt&filename=halosight.ski")
                .body(Body::from(skirt_resp.skirt_ski_xml))
                .unwrap();
            let ski_res = app.clone().oneshot(ski_req).await.unwrap();
            assert_eq!(ski_res.status(), StatusCode::OK);
            let ski_val: Value =
                serde_json::from_slice(&ski_res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(ski_val["format"], "skirt_ski");
            assert_eq!(ski_val["detected_params"]["inclination_deg"], 72.5);
            assert!((ski_val["detected_params"]["redshift"].as_f64().unwrap() - 0.42).abs() < 1e-3);
            assert_eq!(ski_val["detected_params"]["n_photons"], 2_500_000);
            assert!((ski_val["detected_params"]["scale_radius_kpc"].as_f64().unwrap() - 4.0).abs() < 1e-2);
            assert!((ski_val["detected_params"]["dust_scale_height_kpc"].as_f64().unwrap() - 0.30).abs() < 1e-2);
            assert!((ski_val["detected_params"]["stellar_scale_height_kpc"].as_f64().unwrap() - 0.70).abs() < 1e-2);
            assert!((ski_val["detected_params"]["log10_mdust_msun"].as_f64().unwrap() - 8.25).abs() < 1e-2);
            assert_eq!(ski_val["detected_params"]["dust_mix"], "zubko");

            // 7. RADMC-3D radmc3d.inp inspection
            let inp_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=radmc3d&filename=radmc3d.inp")
                .body(Body::from(skirt_resp.radmc3d_inp))
                .unwrap();
            let inp_res = app.clone().oneshot(inp_req).await.unwrap();
            assert_eq!(inp_res.status(), StatusCode::OK);
            let inp_val: Value =
                serde_json::from_slice(&inp_res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(inp_val["detected_params"]["n_photons"], 2_500_000);

            // 8. COLOSSUS HDF5 inspection (valid HDF5 superblock / real file when h5py available)
            let h5_bytes = make_test_hdf5_bytes(&tmp, "colossus_fixture.hdf5");
            let col_h5_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=colossus&filename=halo_catalog.hdf5")
                .body(Body::from(h5_bytes))
                .unwrap();
            let col_h5_res = app.clone().oneshot(col_h5_req).await.unwrap();
            assert_eq!(col_h5_res.status(), StatusCode::OK);
            let col_h5_val: Value =
                serde_json::from_slice(&col_h5_res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(col_h5_val["toolkit"], "colossus");
            assert_eq!(col_h5_val["format"], "hdf5");

            // 9. Athena++ .athdf magic check + athinput / pluto.ini parameter extraction
            let athdf_bytes = make_test_hdf5_bytes(&tmp, "athdf_fixture.athdf");
            let athdf_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=athena&filename=blast.out1.00010.athdf")
                .body(Body::from(athdf_bytes))
                .unwrap();
            let athdf_resp = app.clone().oneshot(athdf_req).await.unwrap();
            assert_eq!(athdf_resp.status(), StatusCode::OK);
            let aval: Value =
                serde_json::from_slice(&athdf_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(aval["format"], "hdf5");
            assert_eq!(aval["toolkit"], "athena");

            let athinput_body = "<job>\nproblem_id = brio_wu_mhd\n<time>\ncfl_number = 0.35\nnlim = 750\ntlim = 0.15\n<mesh>\nnx1 = 256\nnx2 = 1\n<hydro>\ngamma = 2.0\n<problem>\nb0 = 0.75\namp = 0.05\n";
            let ath_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=athena&filename=athinput.mhd")
                .body(Body::from(athinput_body))
                .unwrap();
            let ath_resp = app.clone().oneshot(ath_req).await.unwrap();
            assert_eq!(ath_resp.status(), StatusCode::OK);
            let pval: Value =
                serde_json::from_slice(&ath_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(pval["detected_params"]["nx1"], 256);
            assert_eq!(pval["detected_params"]["gamma"], 2.0);
            assert_eq!(pval["detected_params"]["cfl"], 0.35);
            assert_eq!(pval["detected_params"]["t_end"], 0.15);
            assert_eq!(pval["detected_params"]["max_steps"], 750);
            assert_eq!(pval["detected_params"]["b0"], 0.75);
            assert_eq!(pval["detected_params"]["perturbation"], 0.05);
            assert_eq!(pval["detected_params"]["preset"], "brio_wu_mhd");

            // 10. Positive gizmo-fire uploads: CSV table, FITS header, and valid HDF5 signature
            let csv_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=gizmo-fire&filename=fire2_halos.csv")
                .body(Body::from("snapnum,redshift,mvir\n600,0.0,1.1e12\n172,2.0,2.5e11\n"))
                .unwrap();
            let csv_resp = app.clone().oneshot(csv_req).await.unwrap();
            assert_eq!(csv_resp.status(), StatusCode::OK);
            let csv_val: Value = serde_json::from_slice(
                &csv_resp.into_body().collect().await.unwrap().to_bytes(),
            )
            .unwrap();
            assert_eq!(csv_val["toolkit"], "gizmo-fire");
            assert_eq!(csv_val["format"], "csv");
            assert_eq!(csv_val["row_count"], 2);
            assert_eq!(
                csv_val["table_columns"],
                serde_json::json!(["snapnum", "redshift", "mvir"])
            );

            let gf_fits = make_minimal_fits(128, 128, "FIRE2_M12F_Z2");
            let gf_fits_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=gizmo-fire&filename=fire2_proj.fits")
                .body(Body::from(gf_fits))
                .unwrap();
            let gf_fits_resp = app.clone().oneshot(gf_fits_req).await.unwrap();
            assert_eq!(gf_fits_resp.status(), StatusCode::OK);
            let gf_fits_val: Value = serde_json::from_slice(
                &gf_fits_resp.into_body().collect().await.unwrap().to_bytes(),
            )
            .unwrap();
            assert_eq!(gf_fits_val["toolkit"], "gizmo-fire");
            assert_eq!(gf_fits_val["format"], "fits");
            assert_eq!(gf_fits_val["detected_params"]["redshift"], 2.35);

            let valid_h5 = make_test_hdf5_bytes(&tmp, "snapshot_600_fixture.hdf5");
            let h5_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=gizmo-fire&filename=snapshot_600.hdf5")
                .body(Body::from(valid_h5))
                .unwrap();
            let h5_resp = app.oneshot(h5_req).await.unwrap();
            assert_eq!(h5_resp.status(), StatusCode::OK);
            let h5_val: Value = serde_json::from_slice(
                &h5_resp.into_body().collect().await.unwrap().to_bytes(),
            )
            .unwrap();
            assert_eq!(h5_val["toolkit"], "gizmo-fire");
            assert_eq!(h5_val["format"], "hdf5");
            assert_eq!(h5_val["sha256"].as_str().unwrap().len(), 64);
            assert!(h5_val["upload_ref"]
                .as_str()
                .unwrap()
                .starts_with("upload://gizmo-fire/"));
        }

        #[test]
        fn cloudy_in_upload_roundtrip_fg11_fg20_agn_blackbody_and_linear_units() {
            use cgs_core::cloudy_toolkit::{
                generate_cloudy_in_deck, CloudySedKind, CloudyToolkitRequest,
            };

            // 1. HaloSight's own exported FG11 deck
            let fg11_req = CloudyToolkitRequest {
                sed: CloudySedKind::Fg11,
                redshift: 0.45,
                log_nh: -2.75,
                log_z_sun: -0.6,
                stop_column_density: 19.25,
                stop_temperature_k: 120.0,
                include_cmb: true,
                cosmic_rays: true,
                grains: true,
                ..Default::default()
            };
            let fg11_deck = generate_cloudy_in_deck(&fg11_req, -1.85);
            let (_, _, _, det_fg11, _) = inspect_text_content(&fg11_deck, "cloudy_in");
            assert_eq!(det_fg11.get("sed").and_then(Value::as_str), Some("fg11"));
            assert!((det_fg11["log_nh"].as_f64().unwrap() - (-2.75)).abs() < 1e-6);
            assert!((det_fg11["log_z_sun"].as_f64().unwrap() - (-0.6)).abs() < 1e-6);
            assert!((det_fg11["log_u"].as_f64().unwrap() - (-1.85)).abs() < 1e-6);
            assert!((det_fg11["redshift"].as_f64().unwrap() - 0.45).abs() < 1e-6);
            assert!((det_fg11["stop_column_density"].as_f64().unwrap() - 19.25).abs() < 1e-6);
            assert!((det_fg11["stop_temperature_k"].as_f64().unwrap() - 120.0).abs() < 1e-6);
            assert_eq!(det_fg11["cosmic_rays"].as_bool(), Some(true));
            assert_eq!(det_fg11["grains"].as_bool(), Some(true));

            // 2. HaloSight's own exported FG20 deck
            let fg20_deck = generate_cloudy_in_deck(
                &CloudyToolkitRequest {
                    sed: CloudySedKind::Fg20,
                    redshift: 1.5,
                    ..Default::default()
                },
                -1.2,
            );
            let (_, _, _, det_fg20, _) = inspect_text_content(&fg20_deck, "cloudy_in");
            assert_eq!(det_fg20.get("sed").and_then(Value::as_str), Some("fg20"));
            assert!((det_fg20["redshift"].as_f64().unwrap() - 1.5).abs() < 1e-6);
            assert!((det_fg20["log_u"].as_f64().unwrap() - (-1.2)).abs() < 1e-6);

            // 3. HaloSight's own exported AGN power-law deck
            let agn_deck = generate_cloudy_in_deck(
                &CloudyToolkitRequest {
                    sed: CloudySedKind::AgnPowerLaw,
                    agn_alpha_ox: -1.15,
                    ..Default::default()
                },
                -1.5,
            );
            let (_, _, _, det_agn, _) = inspect_text_content(&agn_deck, "cloudy_in");
            assert_eq!(
                det_agn.get("sed").and_then(Value::as_str),
                Some("agn_power_law")
            );
            assert!((det_agn["agn_alpha_ox"].as_f64().unwrap() - (-1.15)).abs() < 1e-6);

            // 4. Linear qualifiers on hden, metals, ionization parameter
            let linear_deck = "blackbody 55000 K\nhden 0.01 linear\nmetals 0.1 linear\nionization parameter 0.01 linear\nstop temperature 250 K linear\n";
            let (_, _, _, det_lin, _) = inspect_text_content(linear_deck, "cloudy_in");
            assert_eq!(det_lin.get("sed").and_then(Value::as_str), Some("blackbody"));
            assert!((det_lin["blackbody_temp_k"].as_f64().unwrap() - 55_000.0).abs() < 1e-6);
            assert!((det_lin["log_nh"].as_f64().unwrap() - (-2.0)).abs() < 1e-6);
            assert!((det_lin["log_z_sun"].as_f64().unwrap() - (-1.0)).abs() < 1e-6);
            assert!((det_lin["log_u"].as_f64().unwrap() - (-2.0)).abs() < 1e-6);
            assert!((det_lin["stop_temperature_k"].as_f64().unwrap() - 250.0).abs() < 1e-6);
        }

        #[tokio::test]
        async fn upload_inspect_round_trips_arepo_reference_gas_part_mass_and_timemax() {
            let tmp = crate::test_temp::unique_test_dir("toolkit-upload-arepo-param");
            let state = AppState::new(tmp.clone(), tmp.join("ui"));
            let app = build_router(state);

            for (preset, expected_msun, expected_z) in [
                (cgs_core::arepo_sublink_toolkit::ArepoSublinkPreset::Tng50MwAnalog, 8.5e4, 0.0),
                (cgs_core::arepo_sublink_toolkit::ArepoSublinkPreset::Tng300BcgCluster, 1.1e7, 0.0),
                (cgs_core::arepo_sublink_toolkit::ArepoSublinkPreset::Tng50HighzStarburst, 8.5e4, 2.0),
            ] {
                let req_cfg = preset.default_request();
                let res_cfg = cgs_core::arepo_sublink_toolkit::run_arepo_sublink_toolkit(&req_cfg)
                    .expect("preset run");
                let http_req = Request::builder()
                    .method("POST")
                    .uri("/api/toolkit-upload/inspect?toolkit=arepo-sublink&filename=param_arepo.txt")
                    .body(Body::from(res_cfg.param_arepo_txt))
                    .unwrap();
                let resp = app.clone().oneshot(http_req).await.unwrap();
                assert_eq!(resp.status(), StatusCode::OK);
                let val: Value =
                    serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes())
                        .unwrap();
                let got_msun = val["detected_params"]["target_gas_mass_msun"]
                    .as_f64()
                    .expect("target_gas_mass_msun detected");
                let rel_err = (got_msun - expected_msun).abs() / expected_msun;
                assert!(
                    rel_err < 0.01,
                    "Preset {:?} ReferenceGasPartMass round-trip mismatch: got {got_msun}, expected {expected_msun}",
                    preset
                );
                let got_z = val["detected_params"]["redshift"]
                    .as_f64()
                    .expect("redshift from TimeMax detected");
                assert!(
                    (got_z - expected_z).abs() < 1e-3,
                    "Preset {:?} TimeMax -> redshift mismatch: got {got_z}, expected {expected_z}",
                    preset
                );
            }
        }

        #[tokio::test]
        async fn upload_inspect_handles_multibyte_utf8_preview_truncation_and_non_ascii_fits_cards() {
            let tmp = crate::test_temp::unique_test_dir("toolkit-upload-utf8");
            let state = AppState::new(tmp.clone(), tmp.join("ui"));
            let app = build_router(state);

            // 1. Multi-byte UTF-8 characters (`Å`, `μ`, `α`, `—`) crossing byte 200 in CSV preview line.
            let prefix = "a".repeat(199);
            let csv = format!("col1,col2\n{prefix}Åμα—trailing_data,42.5\n");
            let csv_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=cloudy&filename=utf8_boundary.csv")
                .body(Body::from(csv))
                .unwrap();
            let csv_resp = app.clone().oneshot(csv_req).await.unwrap();
            assert_eq!(csv_resp.status(), StatusCode::OK);
            let csv_val: Value =
                serde_json::from_slice(&csv_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            let preview = csv_val["preview_lines"]
                .as_array()
                .expect("preview_lines array");
            assert_eq!(preview.len(), 2);
            let second_line = preview[1].as_str().expect("second preview line");
            assert!(second_line.ends_with("..."));
            assert!(second_line.len() <= 203);
            assert!(second_line.starts_with(&prefix));

            // 2. FITS primary header with non-ASCII / invalid UTF-8 bytes in bytes 0..10 of a card.
            let mut fits_bytes = make_minimal_fits(16, 16, "HALO_UTF8");
            // Insert a card before END (at card index 7) with invalid UTF-8 in bytes 0..10.
            let mut bad_card = [b' '; 80];
            bad_card[0..10].copy_from_slice(&[0xFF, 0xFE, b'K', b'E', b'Y', 0x80, b' ', b' ', 0xC3, b' ']);
            bad_card[10..17].copy_from_slice(b"ignored");
            let end_offset = 7 * 80;
            fits_bytes.splice(end_offset..end_offset, bad_card);
            // Keep FITS 2880-byte block alignment
            while !fits_bytes.len().is_multiple_of(2880) {
                fits_bytes.push(b' ');
            }

            let parsed = parse_fits_primary_header(&fits_bytes).expect("FITS parse must not fail or panic");
            assert_eq!(parsed.naxis, Some(2));
            assert_eq!(parsed.dims, vec![16, 16]);

            let fits_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=rascas&filename=nonascii_card.fits")
                .body(Body::from(fits_bytes))
                .unwrap();
            let fits_resp = app.oneshot(fits_req).await.unwrap();
            assert_eq!(fits_resp.status(), StatusCode::OK);
            let fits_val: Value =
                serde_json::from_slice(&fits_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(fits_val["fits_hdus"][0]["dims"], serde_json::json!([16, 16]));
            assert_eq!(fits_val["detected_params"]["redshift"], 2.35);
        }

        #[test]
        fn prune_toolkit_uploads_evicts_expired_and_over_quota_uploads() {
            let tmp = crate::test_temp::unique_test_dir("toolkit-upload-prune");
            let uploads_root = tmp.join("toolkit_uploads");
            let tk_dir = uploads_root.join("cloudy");

            let d1 = tk_dir.join("up-1");
            let d2 = tk_dir.join("up-2");
            let d3 = tk_dir.join("up-3");
            std::fs::create_dir_all(&d1).unwrap();
            std::fs::write(d1.join("a.csv"), vec![b'a'; 600]).unwrap();
            std::thread::sleep(Duration::from_millis(15));

            std::fs::create_dir_all(&d2).unwrap();
            std::fs::write(d2.join("b.csv"), vec![b'b'; 600]).unwrap();
            std::thread::sleep(Duration::from_millis(15));

            std::fs::create_dir_all(&d3).unwrap();
            std::fs::write(d3.join("c.csv"), vec![b'c'; 600]).unwrap();

            // 1. Quota cap of 1250 bytes + max_entries 10 should evict oldest (up-1) only.
            prune_toolkit_uploads(&uploads_root, 1250, 10, Duration::from_secs(3600));
            assert!(!d1.exists(), "oldest upload exceeding byte quota must be evicted");
            assert!(d2.exists(), "newer upload within quota must remain");
            assert!(d3.exists(), "newest upload within quota must remain");

            // 2. Count cap of 1 should evict up-2 and keep up-3.
            prune_toolkit_uploads(&uploads_root, 10_000, 1, Duration::from_secs(3600));
            assert!(!d2.exists(), "older upload exceeding count cap must be evicted");
            assert!(d3.exists(), "newest upload within count cap must remain");

            // 3. TTL expiration (max_age = 0) should evict remaining upload and empty toolkit dir.
            prune_toolkit_uploads(&uploads_root, 10_000, 10, Duration::ZERO);
            assert!(!d3.exists(), "expired upload must be evicted");
            assert!(!tk_dir.exists(), "empty toolkit dir must be cleaned up");
        }

        #[tokio::test]
        async fn upload_inspect_handles_non_utf8_fits_cards_and_multibyte_text_preview_without_panicking() {
            let tmp = crate::test_temp::unique_test_dir("toolkit-upload-utf8-bounds");
            let state = AppState::new(tmp.clone(), tmp.join("ui"));
            let app = build_router(state);

            // 1. FITS header with multi-byte UTF-8 and invalid UTF-8 bytes straddling byte indices 8 and 10
            let mut fits_bytes = Vec::new();
            let mut push_raw_card = |raw: &[u8]| {
                let mut card = [b' '; 80];
                let n = raw.len().min(80);
                card[..n].copy_from_slice(&raw[..n]);
                fits_bytes.extend_from_slice(&card);
            };
            push_raw_card(b"SIMPLE  =                    T / standard FITS");
            // Multi-byte UTF-8 'é' (0xC3 0xA9) straddling byte index 8
            push_raw_card(b"AAAAAAA\xc3\xa9=                    1 / straddles 8");
            // Invalid UTF-8 byte 0xFF at index 7 (expands to 3-byte U+FFFD under lossy decode)
            push_raw_card(b"BBBBBBB\xff=                    2 / invalid at 7");
            // Multi-byte UTF-8 'λ' (0xCE 0xBB) straddling byte index 10
            push_raw_card(b"CCCCCCCC=\xce\xbb                   3 / straddles 10");
            // Valid cards after malformed cards must still parse cleanly
            push_raw_card(b"BITPIX  =                  -32 / float32");
            push_raw_card(b"NAXIS   =                    2 / 2D image");
            push_raw_card(b"NAXIS1  =                   32");
            push_raw_card(b"NAXIS2  =                   16");
            push_raw_card(b"OBJECT  = 'HALO_\xff_TEST'");
            push_raw_card(b"END");
            while !fits_bytes.len().is_multiple_of(2880) {
                fits_bytes.push(b' ');
            }

            // Direct unit check
            let hdu = parse_fits_primary_header(&fits_bytes)
                .expect("FITS header with non-ASCII card bytes must not panic");
            assert_eq!(hdu.bitpix, Some(-32));
            assert_eq!(hdu.naxis, Some(2));
            assert_eq!(hdu.dims, vec![32, 16]);

            // HTTP endpoint check
            let fits_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=rascas&filename=non_ascii.fits")
                .body(Body::from(fits_bytes))
                .unwrap();
            let fits_resp = app.clone().oneshot(fits_req).await.unwrap();
            assert_eq!(fits_resp.status(), StatusCode::OK);
            let fval: Value =
                serde_json::from_slice(&fits_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(fval["fits_hdus"][0]["dims"], serde_json::json!([32, 16]));

            // 2. Text upload with multi-byte UTF-8 straddling byte offset 200
            let line_angstrom = format!("{}Å_rest_of_line", "a".repeat(199));
            let line_emdash = format!("{}—_rest_of_line", "b".repeat(198));
            let csv_utf8 = format!("col1,col2\n{line_angstrom},1\n{line_emdash},2\n");
            let text_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=cloudy&filename=multibyte_preview.csv")
                .body(Body::from(csv_utf8))
                .unwrap();
            let text_resp = app.clone().oneshot(text_req).await.unwrap();
            assert_eq!(text_resp.status(), StatusCode::OK);
            let tval: Value =
                serde_json::from_slice(&text_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            let previews = tval["preview_lines"].as_array().expect("preview_lines array");
            assert_eq!(previews[1].as_str().unwrap(), format!("{}...", "a".repeat(199)));
            assert_eq!(previews[2].as_str().unwrap(), format!("{}...", "b".repeat(198)));

            // 3. Non-UTF-8 text upload where lossy U+FFFD straddles byte offset 200
            let mut raw_non_utf8 = vec![b'x'; 199];
            raw_non_utf8.push(0xFF);
            raw_non_utf8.extend_from_slice(b",tail\n");
            let raw_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=cloudy&filename=lossy_preview.csv")
                .body(Body::from(raw_non_utf8))
                .unwrap();
            let raw_resp = app.oneshot(raw_req).await.unwrap();
            assert_eq!(raw_resp.status(), StatusCode::OK);
            let rval: Value =
                serde_json::from_slice(&raw_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(
                rval["preview_lines"][0].as_str().unwrap(),
                format!("{}...", "x".repeat(199))
            );
        }
    }
}
