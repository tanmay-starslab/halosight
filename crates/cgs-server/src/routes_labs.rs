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
            post(regions_api::regions_stats_handler),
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
            post(regions_api::regions_contours_handler),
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
}
