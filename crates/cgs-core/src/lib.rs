//! HaloSight — Pure-Rust Astrophysical Core Engine (`cgs-core`).
//!
//! Modules:
//! - [`snapshot`]: Native simulation snapshot loader (`.cgs-snap`, `.npz`, HDF5 via zero-copy bridge),
//!   Springel & Hernquist (2003) eEOS cold-phase reconstruction, and synthetic benchmark halos.
//! - [`ionization`]: 16-ion atomic data, exact CLOUDY c17.03 4D CIE + PIE ionization
//!   equilibrium tables, 2D phase slices (`ion_fraction_slice`), 16-ion point evaluation
//!   (`evaluate_all_ion_fractions`), and CIE/PIE ion-ratio diagnostics
//!   (`compute_cloudy_ion_ratio`).
//! - [`line_catalog`]: The cited `halosight-v1` absorption line list (Morton 2003, Verner et al.
//!   1996, NIST ASD per line), covering every line of Trident's and temet's lists.
//! - [`raycast`]: Multi-core KD-tree Voronoi/SPH native 3D ray caster.
//! - [`voigt`]: Exact FP64 Faddeeva/Voigt profile synthesizer, Gaussian LSF convolver,
//!   deterministic photon noise, and multi-component Voigt fitter.
//! - [`stage_table`]: Every ionisation stage of the CLOUDY c23.01 / FG20 grid (H to Zn, and H2),
//!   keyed by element and stage, read like the 16-ion table.
//! - [`kinematics`]: Observational absorption-line kinematics ($W_r$, $\sigma(W_r)$, $\Delta v_{90}$,
//!   $v_{05}$, $v_{95}$, $v_{\mathrm{cen}}$, $\log_{10} N_{\mathrm{AOD}}$, saturation flag; full &
//!   windowed via `compute_windowed_kinematics`) and exact Voigt Curve-of-Growth solver
//!   (`curve_of_growth_ew_ma`, `compute_cog_curves`).
//! - [`emissivity`]: Scientifically exact CLOUDY c17.03 12-line volume emissivity & surface
//!   brightness engine (`Ha_6563` through `FeXXV_1.85`).
//! - [`volume`]: Dynamic on-demand $N^3$ voxelizer with TEMET derived thermodynamic fields
//!   (`Pth`, `K`, `EM`, `tcool`, `Mach`) and exact CLOUDY c17.03 line emission cubes.
//! - [`atlas`]: Unified 4-scale Hugging Face Atlas registry (ISM, CGM, ICM, IGM) + disk cache.
//! - [`io`]: Pure-Rust multi-format, multi-file shard discovery, FITS 2D/3D/4D cube parser,
//!   schema-agnostic field alias table, and 63-bit Morton spatial brick directory (`.cgs-idx`).

pub mod absorbers;
pub mod adaptive_svo;
pub mod agama_toolkit;
pub mod agn_smbh;
pub mod arepo_sublink_toolkit;
pub mod athena_toolkit;
pub mod atlas;
pub mod bagpipes_toolkit;
pub mod bayesian_absorber;
pub mod blazar_neutrino;
pub mod blind_finder;
pub mod camb_class_toolkit;
pub mod camels_suite;
pub mod catalog;
pub mod chem_evo;
pub mod cigale_toolkit;
pub mod clipmap;
pub mod cloudy_toolkit;
pub mod cmb_spectra;
pub mod colossus_toolkit;
pub mod column_stats;
pub mod columnar_ipc;
pub mod compare;
pub mod cos_lsf;
pub mod cosmo_evolution;
pub mod cosmology;
pub mod cosmic_rays;
pub mod derived_cache;
pub mod diagnostics;
pub mod dm_halos;
pub mod dreams_suite;
pub mod dsps_toolkit;
pub mod dust_pol;
pub mod eazy_sextractor_toolkit;
pub mod emcee_dynesty_toolkit;
pub mod emissivity;
pub mod environment;
pub mod enzo_grackle_toolkit;
pub mod exoplanet_spec;
pub mod fits_export;
pub mod frame;
pub mod frb_tomography;
pub mod galactic_dynamics;
pub mod galaxy_props;
pub mod galax_toolkit;
pub mod galfit_toolkit;
pub mod galapy_toolkit;
pub mod galpy_toolkit;
pub mod gaussian_splat;
pub mod gizmo_fire_toolkit;
pub mod grb_afterglow;
mod grid_deposit;
pub mod grizli_toolkit;
pub mod gw_smbh;
pub mod habitability_ebm;
pub mod halotools_toolkit;
pub mod halox_toolkit;
pub mod hih2;
pub mod igm_eor;
pub mod io;
pub mod ionization;
pub mod jwst_nebular;
pub mod kinematics;
pub mod kernel_ray;
pub mod lensing;
pub mod lenstronomy_toolkit;
pub mod line_catalog;
pub mod linetools_toolkit;
pub mod lss_bao;
pub mod lya_mcrt;
pub mod macro_recorder;
pub mod maps;
pub mod maps_export;
pub mod maps_sky;
pub mod maps_support;
pub mod particle_maps;
pub mod bricked;
pub mod bricked_map;
pub mod native_pack;
pub mod ppv;
pub(crate) mod math_util;
pub mod merger_tree;
pub mod mesa_toolkit;
pub mod mhd_topology;
pub mod ml_phase_space;
pub mod mock_sps;
pub mod morphology;
mod msaexp_disp_data;
pub mod msaexp_toolkit;
pub mod multisim_compare;
pub mod nebular_sed;
pub mod neutron_star;
pub mod obs_benchmarks;
pub mod outflows;
pub mod packfile;
pub mod pdr_astrochem;
pub mod perf_accel;
pub mod phase_space;
pub mod phoebe_toolkit;
pub mod pianistpy_toolkit;
pub mod powderday_toolkit;
pub mod ppxf_toolkit;
pub mod profiles;
pub mod project_bundle;
pub mod projections;
pub mod prospector_toolkit;
pub mod proto_disk;
pub mod pyigm_toolkit;
pub mod pynbody_toolkit;
pub mod pyneb_toolkit;
pub mod radex_toolkit;
pub mod radio;
pub mod ramses_toolkit;
pub mod rascas_toolkit;
pub mod raycast;
pub mod rbcodes_toolkit;
pub mod rebound_toolkit;
pub mod regions;
pub mod reionization;
pub mod rockstar_toolkit;
pub mod roi;
pub mod sed_fitter;
pub mod selection;
pub mod shocks;
pub mod skirt_toolkit;
pub mod smart_toolkit;
pub(crate) mod subprocess_probe;
pub use subprocess_probe::{
    path_free_binary_label, probe_external_binary, run_bounded_command_timeout,
    run_bounded_command_until, BoundedProbeError, BoundedProbeOutput,
    DEFAULT_PROBE_MAX_STDERR_BYTES, DEFAULT_PROBE_MAX_STDOUT_BYTES,
};
pub mod snapshot;
#[cfg(test)]
#[path = "../tests/common/sol.rs"]
pub(crate) mod sol_test;
pub mod sph_deposit;
pub mod stage_table;
pub mod starforge_gmc;
pub mod stellar_evo;
pub mod stellar_wind;
pub mod stretch;
pub mod substructure;
pub mod survey;
pub mod swift_toolkit;
pub mod synthetic_ifu;
pub mod tau_attribution;
pub mod tap_archive;
pub(crate) mod text_util;
pub mod thor_toolkit;
pub mod timeseries;
pub mod transients;
pub mod trident_yt_toolkit;
pub mod universal_import;
pub mod vo_interop;
mod transmission;
pub mod voigt;
pub mod voigt_fit;
pub mod voigtfit_toolkit;
pub mod volume;
pub mod voronoi_render;
pub mod vpfit_toolkit;
pub mod xray;
pub mod xray_binary;
pub mod xrism_sz;
pub mod xspec_toolkit;

pub use absorbers::{
    default_log_n_min, spice_extract, spice_extract_ions, spice_extract_ions_with_report,
    spice_extract_with_report, Absorber, LogNMin, NonFiniteCellPolicy, SpiceConfig,
    SpiceExtractReport,
};
pub use adaptive_svo::{
    build_adaptive_svo, AdaptiveSvo, AdaptiveSvoConfig, BrickPool, BrickStreamPlan, CameraFrustum,
    GhostApronBrick, IgmZoomLodPlan, IgmZoomRequest, RefinementHotspot, RefinementMode,
    SelectedBrickEntry, SightlineRay, SliceBrickBox, SvoLevelStat, SvoMidplaneSlice, SvoNode,
    SvoRaymarchResult, WireframeBrick3D, ZoomScaleRegime, BRICK_VRAM_BYTES_PER_VOXEL,
};
pub use agn_smbh::{
    bentz13_r_blr_days, bondi_hoyle_accretion, builtin_rm_anchors, compute_agn_scaling_and_feedback,
    compute_agn_sed, compute_blr_reverberation, compute_iccf, dust_sublimation_radius_pc,
    eddington_luminosity_erg_s, eddington_mdot_msun_yr as agn_eddington_mdot_msun_yr,
    format_agn_apj_latex, format_agn_csv, get_agn_benchmarks, gravitational_radius_cm,
    jwst_highz_overmassive_m_mstar, kerr_r_isco_rg, kerr_radiative_efficiency,
    kormendy_ho_m_bulge, kormendy_ho_m_sigma, lusso_risaliti_alpha_ox, reines_volonteri_m_mstar,
    weinberger17_chi_kin, AgnBandPhotometry, AgnBenchmarkObject, AgnBenchmarksBundle,
    AgnBibtexRef, AgnScalingRequest, AgnScalingResult, AgnSedRequest, AgnSedResult,
    BentzAnchorPoint, BlrGeometry, FeedbackRegimePoint, IccfPoint, ReverberationRequest,
    ReverberationResult, ScalingTrackPoint, SpinEfficiencyPoint, TransferFunctionPoint,
    L_EDD_PER_MSUN_CGS,
};
pub use atlas::{
    AtlasEntry, AtlasRegistry, AtlasScale, DiskCache, DiskCacheEntryStatus, DiskCacheRead,
    DiskPruneReport,
};
pub use bagpipes_toolkit::{
    bagpipes_bibtex, calzetti_k_lambda, cosmic_age_gyr as bagpipes_cosmic_age_gyr,
    detect_local_bagpipes_engine, detect_local_bagpipes_engine_with_python,
    dust_attenuation_ratio as bagpipes_dust_attenuation_ratio, generate_bagpipes_python_script,
    luminosity_distance_mpc as bagpipes_luminosity_distance_mpc,
    redshift_from_cosmic_age as bagpipes_redshift_from_cosmic_age, run_bagpipes_studio,
    BagpipesDustLaw, BagpipesEngineStatus, BagpipesPhotometryPoint, BagpipesPosteriorParam,
    BagpipesRunRequest, BagpipesRunResult, BagpipesSfhKind, BagpipesSfhPoint,
    BagpipesSpectrumPoint, BagpipesSummary,
};
pub use bayesian_absorber::{
    builtin_absorber_presets, censored_ion_log_likelihood, compare_absorber_models, erfc_approx,
    format_bayesian_apj_latex, format_bayesian_csv, infer_absorber, jeffreys_scale_label,
    ln_half_erfc, log10_ionization_param, log10_uvb_phi_h, nested_sample_box,
    synthesize_single_phase_columns, synthesize_two_phase_columns, AbsorberModelKind,
    AbsorberPreset, BayesianInferRequest, BayesianInferResult, CornerPair2D, GenericNestedOutput,
    IonConstraint, IonPredictiveCheck, McmcDiagnostics, ModelCompareRequest, ModelComparisonResult,
    NestedEvidenceResult, ObsCensorFlag, ParameterPosterior, ParameterTrace, PriorBounds,
};
pub use blazar_neutrino::{
    analyze_blazar_neutrino, apparent_superluminal_beta, blazar_bibtex_refs,
    blazar_luminosity_distance_mpc, build_benchmark_scorecard, build_blazar_sequence_track,
    builtin_blazar_sequence_catalog, builtin_neutrino_obs_points, builtin_sensitivities,
    dominguez11_ebl_tau, ebl_horizon_redshift, format_blazar_apj_latex, format_blazar_bibtex,
    format_blazar_csv, get_blazar_benchmarks, icecube_effective_area_m2, internal_gamma_gamma_tau,
    relativistic_doppler_factor, BlazarBenchmarkRow, BlazarBenchmarksBundle, BlazarBibtexRef,
    BlazarNeutrinoRequest, BlazarNeutrinoResult, BlazarPreset, BlazarPresetSpec, BlazarSedPoint,
    BlazarSequencePoint, BlazarSequenceTrackPoint, DopplerBeamingPoint, EblHorizonPoint,
    InstrumentSensitivitySeries, JetPowerBudget, NeutrinoObsPoint, NeutrinoSpectrumPoint,
    SensitivityCurvePoint, N_DOPPLER_BINS, N_HORIZON_BINS, N_NU_BINS, N_SED_BINS,
};
pub use blind_finder::{
    auto_deblend_voigt, build_benchmark_spectrum, builtin_finder_presets, detect_absorption_lines,
    estimate_continuum, format_blind_finder_apj_latex, format_blind_finder_csv,
    identify_doublet_systems, inject_line_components, parse_blind_spectrum_text, run_blind_finder,
    synthesize_active_sightline_spectrum, synthesize_flat_noise_spectrum, AutoDeblendRequest,
    AutoDeblendResult, BenchmarkSpectrum, BicModelPoint, BlindFindRequest, BlindFindResult,
    CandidateAbsorberSystem, ContinuumConfig, ContinuumEstimate, DeblendedComponent, DetectedLine,
    DoubletRatioCheck, FinderExportPayload, FinderPresetInfo, MatchedFilterResult,
    MatchedSystemLine, DEFAULT_CONTINUUM_POLY_ORDER, DEFAULT_DELTA_BIC_THRESHOLD,
    DEFAULT_FILTER_SCALES_KMS, DEFAULT_MAX_BIC_COMPONENTS, DEFAULT_SIGMA_THRESH,
};
pub use camels_suite::{
    analyze_camels_suite, format_camels_apj_latex, format_camels_csv, CamelsAnalyzeRequest,
    CamelsAnalyzeResult, CamelsParamsResolved, CamelsPkPoint, CamelsRadialPoint, CamelsSetKind,
    CamelsSuite, CamelsSuitePrediction, CamelsSuiteSummary, CAMELS_H, CAMELS_OMEGA_B,
};
pub use dreams_suite::{
    build_dreams_globus_plan, dreams_catalog, reconstruct_dreams_scaling_relation,
    scan_local_dreams_dir, validate_safe_box_idx, validate_safe_endpoint_id,
    validate_safe_local_path, wdm_log10_half_mode_mass, DreamsCatalog, DreamsCode, DreamsCodeInfo,
    DreamsDmModel, DreamsDmModelInfo, DreamsError, DreamsGlobusAccessPlan, DreamsGlobusCommands,
    DreamsGlobusGuide, DreamsGlobusPlanRequest, DreamsLocalScanReport, DreamsReference,
    DreamsScalingParamsResolved, DreamsScalingPoint, DreamsScalingReconstructRequest,
    DreamsScalingReconstructResult, DreamsScalingRelation, DreamsScalingSummary, DreamsSimType,
    DreamsSimTypeInfo, DreamsSuiteEntry, DREAMS_DATA_ACCESS_URL, DREAMS_FB_COSMIC,
    DREAMS_GLOBUS_COLLECTION_PLACEHOLDER, DREAMS_LOCAL_ENDPOINT_PLACEHOLDER,
    DREAMS_MASS_VARIED_ARXIV_ID, DREAMS_MASS_VARIED_ARXIV_URL,
};
pub use catalog::{
    build_demo_tng50_bundle, detect_catalog_family, enrich_column_metadata, load_csv_catalog,
    parse_csv_catalog_str, BinnedMedianPoint, CatalogColumn, CatalogColumnDtype,
    CatalogColumnMeta, CatalogColumnsOverview, CatalogFamily, CatalogTable, ColumnFilter,
    DossierFamilyGroup, DossierField, JoinMode, JoinedCatalogStore, JoinedCatalogSummary,
    ScatterPoint, ScatterQueryRequest, ScatterQueryResponse, SubhaloDossier,
};
pub use chem_evo::{
    builtin_chem_benchmarks, evolve_chemical_model, extract_snapshot_metal_budget,
    format_chem_apj_latex, format_chem_csv, maoz_mannucci_dtd, peeples14_benchmark,
    resolve_chem_params, AlphaKneeSummary, ChemBenchmarksBundle, ChemEvoPreset, ChemEvoRequest,
    ChemEvoResult, ChemEvoStep, ChemPresetInfo, JwstNoGalaxyPoint, MetalBudgetResult,
    Peeples14Benchmark, ResolvedChemParams, SequenceBandPoint, SnapshotAbundancePoint,
};
pub use cigale_toolkit::{
    generate_pcigale_ini, luminosity_distance_mpc as cigale_luminosity_distance_mpc,
    run_cigale_sed, CigaleAgnModel, CigaleBandFlux, CigaleDustModel, CigaleEnergySummary,
    CigalePreset, CigaleRequest, CigaleResponse, CigaleSedPoint, CIGALE_BIBTEX,
};
pub use clipmap::{AdaptiveClipmapBrick, AdaptiveClipmapCascade, ClipmapHysteresis};
pub use cmb_spectra::{
    analyze_cmb_spectra, builtin_act_dr6_lensing_bandpowers, builtin_act_dr6_tt_bandpowers,
    builtin_bb_forecasts, builtin_bicep_keck_bk18_bandpowers, builtin_planck18_ee_bandpowers,
    builtin_planck18_lensing_bandpowers, builtin_planck18_te_bandpowers,
    builtin_planck18_tt_bandpowers, builtin_spt3g_tt_bandpowers, cmb_bibtex_refs,
    compute_acoustic_geometry, compute_preset_scorecard, format_cmb_apj_latex, format_cmb_bibtex,
    format_cmb_csv, get_cmb_benchmarks, hu_sugiyama_z_star, CmbAcousticGeometry,
    CmbBandpowerPoint, CmbBenchmarksBundle, CmbBibtexRef, CmbCosmoParams, CmbForecastPoint,
    CmbPeakMarker, CmbPreset, CmbPresetScorecardRow, CmbPresetSpec, CmbSpectraRequest,
    CmbSpectraResult, CmbSpectrumPoint, BK18_R_UPPER_95, CMB_L_MAX,
    MNU_EV_PER_OMEGA_NU_H2, NEFF_RAD_FACTOR, OMEGA_GAMMA_H2, PLANCK18_AS, PLANCK18_LN10_AS,
    PLANCK18_TAU_REIO, T_CMB_K,
};
pub use columnar_ipc::{
    columnar_from_gas_snapshot, decode_columnar_stream, encode_columnar_stream,
    inspect_columnar_bytes, is_columnar_ipc_bytes, ColumnarArray, ColumnarBatch, ColumnarDtype,
    ColumnarField, ColumnarInspectReport, ColumnarIpcError, ColumnarSchema, ColumnarTable,
    NumericColumnarData, ARROW_IPC_CONTINUATION, CGS_ARROW_MAGIC, CGS_ARROW_VERSION,
};
pub use compare::{
    compare_cubes, compare_cubes_with_units, estimate_subpixel_shift_2d, filter_foreground_voxels,
    foreground_zscale_bounds, locked_joint_bounds, locked_joint_foreground_bounds, CompareMode,
    CompareResult, CompareUnitFamily, SubpixelShift2D,
};
pub use cosmo_evolution::{
    analyze_cosmo_evolution, behroozi19_shmr_efficiency, bryan_norman_delta_vir,
    build_shmr_benchmark_curve, compute_preset_comparison, cosmo_e_z, cosmo_evo_bibtex_refs,
    cosmic_time_gyr, dekel_birnboim_f_cold, fakhouri10_mdot_msun_yr, format_cosmo_evo_apj_latex,
    format_cosmo_evo_bibtex, format_cosmo_evo_csv, get_cosmo_evo_benchmarks, hubble_gyr_inv,
    moster18_shmr_efficiency, peeples14_reference_budget, popesso23_log10_sfr,
    redshift_from_cosmic_time_gyr, rho_crit_msun_kpc3 as cosmo_rho_crit_msun_kpc3,
    scan_snapshot_sequence, scan_snapshot_sequence_under_roots, speagle14_log10_sfr,
    virial_radius_kpc, virial_temp_k, virial_velocity_kms, CosmoEvoBenchmarksBundle,
    CosmoEvoBibtexRef, CosmoEvoPreset, CosmoEvoPresetSpec, CosmoEvoRequest, CosmoEvoResult,
    CosmoEvoStep, Peeples14ReferenceBudget, PresetComparisonRow as CosmoEvoComparisonRow,
    ShmrBenchmarkCurvePoint, SnapshotScanResult, SnapshotSequenceEntry, COSMO_F_BARYON,
    COSMO_METAL_YIELD_Y, COSMO_N_STEPS, COSMO_RECYCLING_R, DEFAULT_LOG10_M_SHOCK,
};
pub use cosmic_rays::{
    alfven_speed_kms, analytical_pure_diffusion_ecr, analyze_cosmic_rays, builtin_cr_benchmarks,
    builtin_cr_presets, builtin_fermi_lat_galaxies, compute_gamma_calorimetry,
    coulomb_loss_rate_cgs, disk_calorimetric_fraction, effective_sound_speed_kms,
    format_cosmic_rays_apj_latex, format_cosmic_rays_csv, get_cr_preset, hadronic_loss_rate_cgs,
    sn_cr_injection_erg_s, solve_spherical_cr_profile, thermal_sound_speed_kms, CosmicRaySummary,
    CosmicRayTransportRequest, CosmicRayTransportResult, CrBenchmarksBundle, CrHaloPresetId,
    CrHaloPresetSpec, CrRadialShell, CrSpectrumPoint, CrTransportMode, CtaSensitivityPoint,
    FermiGalaxyBenchmark, GammaCalorimetryRequest, GammaCalorimetryResult, IonRadialShiftBin,
    IonShiftSummary,
};
pub use derived_cache::{
    sha256_file_hex, sha256_hex, DerivedCacheKey, DerivedCacheStats, DerivedDiskCache,
    DEFAULT_DERIVED_CACHE_MAX_MB,
};
pub use diagnostics::{
    compute_ray_lut_out_of_range, flag_compound_ray_anomalies,
    flag_compound_ray_anomalies_with_model, flag_sightline_anomalies,
    flag_sightline_anomalies_with_model, lut_boundary_anomaly, spice_non_finite_anomaly,
    AnomalyFlag, AnomalyKind, AnomalySeverity, LutOutOfRange, LutOutOfRangeAcc, ProvenanceCapsule,
    SightlineDiagnostics,
};
pub use dm_halos::{
    analyze_dm_halos, bic_evidence_label, build_di_cintio14_curve, build_dutton_maccio14_curve,
    build_mcgaugh16_rar_curve, builtin_dm_templates, burkert_density_msun_kpc3,
    burkert_enclosed_mass_msun, burkert_v_circ_kms, classify_cusp_core, compute_inner_log_slope,
    compute_rar, core_nfw_density_msun_kpc3, core_nfw_enclosed_mass_msun, core_nfw_n_from_tsf,
    core_nfw_v_circ_kms, decompose_rotation_curve, di_cintio14_inner_slope,
    dutton_maccio14_c200c, einasto_density_msun_kpc3, einasto_enclosed_mass_msun,
    einasto_v_circ_kms, extract_rotation_curve_from_snapshot, find_dm_template,
    format_dm_halos_apj_latex, format_dm_halos_csv, m200c_from_r200c_msun, nfw_density_msun_kpc3,
    nfw_enclosed_mass_msun, nfw_g, nfw_params, nfw_v_circ_kms, parse_sparc_table,
    r200c_from_m200c_kpc, rar_mcgaugh16_ms2, rho_crit_dm_msun_kpc3, sparc_benchmarks_bundle,
    sparc_rar_binned_locus, synthesize_dm_galaxy_curve, DecomposedCurvePoint,
    DmHaloAnalysisRequest, DmHaloAnalysisResult, DmModelFit, DmProfileKind, FitParamEstimate,
    RarCurvePoint, RarDataPoint, RarResult, RelationPoint, RotationCurvePoint,
    SparcBenchmarksBundle, SparcGalaxyTemplate, SparcRarBin, DEFAULT_UPSILON_BULGE,
    DEFAULT_UPSILON_DISK, KMS2_PER_KPC_TO_MS2, RAR_G_DAGGER_MS2, RAR_INTRINSIC_SCATTER_DEX,
    READ16_ETA, READ16_KAPPA,
};
pub use dust_pol::{
    circular_angle_dispersion_rad, compute_hro_and_dcf, compute_hro_xi, crutcher12_b_max_ug,
    dcf_field_ug, dust_opacity_cgs, dust_pol_bibtex_refs, format_dust_pol_apj_latex,
    format_dust_pol_bibtex, format_dust_pol_csv, get_dust_pol_benchmarks, hro_relative_angle_deg,
    integrate_stokes_los, planck_b_nu_cgs, rat_alignment_efficiency, st21_field_ug,
    synthesize_dust_polarization, wrap_axial_rad, BandSpecInfo, CrutcherCurvePoint,
    DcfDensityShell, DustPolBenchmarksBundle, DustPolBibtexRef, DustPolPreset, DustPolPresetSpec,
    DustPolRequest, DustPolSynthResult, HroAngleHistBin, HroColumnBin, HroDcfAnalysisResult,
    LosDustSample, LosStokesOutput, PolarimetricBand, PolarimetricObsBenchmark, ZeemanObsPoint,
    ZeemanSightlinePoint, CRUTCHER12_ALPHA, CRUTCHER12_B0_UG, CRUTCHER12_N0_CM3, DCF_Q_FACTOR,
    HRO_TRANSITION_LOG10_NH,
};
pub use emissivity::{
    emissivity_cgs, evaluate_all_emissivities, evaluate_all_emissivities_at_z,
    evaluate_all_emissivities_at_z_with_model, line_index_by_id, log10_emissivity,
    log10_surface_brightness, surface_brightness_cgs, CloudyEmissivitiesResponse,
    EmissionLinePrediction, EmissionLineSpec, CLOUDY_C23_EMISSIVITY_PROVENANCE, CLOUDY_PROVENANCE,
    CM_PER_KPC, EMISSION_LINES, LOG10_4PI_ARCSEC2_PER_SR,
};
pub use enzo_grackle_toolkit::{
    detect_local_enzo_grackle_status, evaluate_grackle_rates, free_fall_time_myr,
    generate_enzo_param, generate_run_grackle_py, jeans_mass_and_length, run_enzo_grackle_toolkit,
    sanitize_identifier as enzo_sanitize_identifier,
    sanitize_version_string as enzo_sanitize_version_string, solve_primordial_9species,
    validate_request as validate_enzo_grackle_request, AmrLevelDiagnostic, CollapseTrackPoint,
    CoolingCurvePoint, EnzoGrackleEngineStatus, EnzoGracklePreset, EnzoGrackleRequest,
    EnzoGrackleResponse, EnzoGrackleSummary, PrimordialSpeciesFractions, ENZO_GRACKLE_BIBTEX,
};
pub use environment::{
    analyze_environment, classify_tweb_from_grid, compute_delta_n, deposit_snapshot_cic,
    eigenvalues_sym3x3, tidal_shear_qr, CosmicWebClass, CosmicWebFractions, DisperseCompass,
    EnvironmentAnalysisResponse, TWebGridResult,
};
pub use fits_export::{
    fits_simcode_label, inspect_fits_header, project_snapshot_2d_fits_field, read_fits_f32_pixels,
    write_fits_2d, write_fits_3d, write_fits_image_extension_2d, Fits2DField, FitsHeaderSummary,
    FitsProjectionAxis, FitsWcsMetadata, FITS_BLOCK_BYTES, FITS_CARDS_PER_BLOCK, FITS_CARD_BYTES,
    FITS_DEFAULT_ORIGIN,
};
pub use frb_tomography::{
    analytical_halo_ne_cm3, builtin_frb_catalog, compute_analytical_halo_curve,
    compute_halo_profile_analysis, compute_macquart_analysis, emission_measure_to_sm,
    format_frb_apj_latex, format_frb_csv, frb_bibtex_entries, integrate_macquart_pdf,
    integrate_spherical_los, macquart_mean_dm_cosmic, macquart_pdf_eval, macquart_quantiles,
    raytrace_single_chord, raytrace_snapshot_halo_profile, scattering_timescale_ms,
    solve_macquart_pdf, synthesize_demo_frb_cgm_snapshot, BaryonPartitionPosterior,
    ChordFrbIntegral, FeedbackRegime, ForegroundHaloExcessPoint, HaloImpactBin, HaloProfileCurve,
    HaloProfileRequest, HaloProfileResult, LocalizedFrbEntry, MacquartAnalysisResult,
    MacquartCurvePoint, MacquartPdfParams, MacquartQuantiles, MacquartRequest, PdfSamplePoint,
    ReferenceConstraintBox,
};
pub use galactic_dynamics::{
    build_lindblad_boundary, build_rotation_curve, compute_gaia_benchmarks,
    cylindrical_kinematics, eilers19_rotation_curve, format_galactic_dynamics_apj_latex,
    format_galactic_dynamics_bibtex, format_galactic_dynamics_csv, galactic_dynamics_bibtex_refs,
    get_galactic_dynamics_benchmarks, integrate_galactic_orbit, specific_lz, yoshida4_step,
    EilersObsPoint, GaiaHaloBenchmark, GalacticBenchmarksBundle, GalacticBibtexRef,
    GalacticDynamicsRequest, GalacticDynamicsResult, GalacticPreset, GalacticPresetSpec,
    LindbladBoundaryPoint, MilkyWayPotential, OrbitDiagnostics, OrbitPoint, RotationCurveSample,
    TidalStreamParticle, DEFAULT_A_BULGE_KPC, DEFAULT_A_DISK_KPC, DEFAULT_B_DISK_KPC,
    DEFAULT_M_BULGE_MSUN, DEFAULT_M_DISK_MSUN, DEFAULT_M_VIR_HALO_MSUN, DEFAULT_Q_Z_HALO,
    DEFAULT_R_S_HALO_KPC, G_GALDYN, KMS_TO_KPC_PER_GYR, R_SUN_KPC, Z_SUN_KPC,
};
pub use galaxy_props::{
    compute_galaxy_kinematics, compute_reduced_inertia_shape, infer_m200c_from_rvir,
    nfw_enclosed_mass, orthonormal_disk_basis, symmetric_3x3_eigenvalues,
    synthesize_demo_disk_bulge_stars, CircularityBin, GalaxyKinematicsRequest,
    GalaxyKinematicsResult, RotationCurveBin, CIRC_HIST_BINS, CIRC_HIST_MAX, CIRC_HIST_MIN,
    G_KPC_KMS2_PER_MSUN,
};
pub use galfit_toolkit::{
    add_exp_disk_component, add_sersic_component, build_gaussian_psf_1d, compute_radial_profile,
    classify_lotz08_morphology, compute_statmorph_diagnostics, convolve_gaussian_psf,
    detect_external_galfit_bridge, detect_external_galfit_bridge_with_python,
    estimate_border_sky, estimate_initial_sersic, fit_galfit_2d_lm, flux_to_mag,
    galfit_statmorph_bibtex, generate_galfit_feedme, generate_run_statmorph_py,
    ln_gamma as galfit_ln_gamma, mag_to_flux, render_galfit_model, run_galfit_toolkit,
    sersic_bn_exact, sersic_ie_from_flux, synthesize_preset_cutout, ExpDiskComponent,
    ExternalMorphologyBridgeStatus, GalfitFitStats, GalfitModelSpec, GalfitPreset,
    GalfitToolkitRequest, GalfitToolkitResponse, RadialProfilePoint as GalfitRadialProfilePoint,
    SersicComponent, SersicUncertainties, StatmorphDiagnostics, DEFAULT_MAG_ZEROPOINT,
    EXP_DISK_RE_OVER_RS, MAX_CUTOUT_DIM, MIN_CUTOUT_DIM,
};
pub use gaussian_splat::{
    normalize_quat_f64, quat_from_axis_angle, quat_to_rotation_matrix, read_splat_pack,
    read_splat_pack_prefix, read_splat_pack_prefix_with_limits, read_splat_pack_with_limits,
    render_beer_lambert_map, render_optically_thin_map, rotation_matrix_from_euler_zyx,
    sort_splats_by_importance, splats_from_snapshot, write_splat_pack, write_splat_pack_to_bytes,
    AstroGaussianSplat, BeerLambertMapResult, OpticallyThinMapResult, ProjectedGaussian2D,
    ProjectionGridSpec, SnapshotSplatConfig, SplatError, SplatPackHeader, SplatPackLimits,
    SplatPhase, DEFAULT_CUTOFF_SIGMA, DEFAULT_MAX_SPLAT_COUNT, MIN_SCALE_KPC,
    SPLAT_PACK_HEADER_SIZE, SPLAT_PACK_MAGIC, SPLAT_PACK_VERSION, SPLAT_RECORD_BYTES,
};
pub use grb_afterglow::{
    analyze_grb_afterglow, beaming_factor_fb, blandford_mckee_gamma, blastwave_gamma_at_time,
    build_closure_table, build_closure_tracks, builtin_amati_catalog, builtin_gw170817_obs_points,
    builtin_observatories, compute_synchrotron_state, deceleration_time_days, ebl_optical_depth,
    format_grb_apj_latex, format_grb_bibtex, format_grb_csv, get_grb_benchmarks, grb_bibtex_refs,
    grb_luminosity_distance_mpc, integrate_structured_jet_fluxes, jet_angular_energy_and_gamma0,
    jet_break_time_days, non_relativistic_time_days, ssc_fnu_mjy, synchrotron_fnu_mjy,
    AmatiGrbPoint, ClosureRelationEntry, ClosureTrackPoint, GrbAfterglowRequest,
    GrbAfterglowResult, GrbBenchmarkRow, GrbBenchmarksBundle, GrbBibtexRef, GrbLightCurvePoint,
    GrbPreset, GrbPresetSpec, GrbSedPoint, Gw170817ObsPoint, JetAngularPoint, JetStructureKind,
    MediumKind, ObservatorySensitivity, SynchrotronState, NU_GEV_1GEV, NU_OPTICAL_R, NU_RADIO_3GHZ,
    NU_SUBMM_100GHZ, NU_VHE_1TEV, NU_XRAY_1KEV,
};
pub use gw_smbh::{
    analyze_gw_smbh_binary, chirp_mass_msun, circular_gw_freq_hz, compute_hardening_evolution,
    compute_recoil_and_counterpart, format_gw_smbh_apj_latex, format_gw_smbh_bibtex,
    format_gw_smbh_csv, get_gw_smbh_benchmarks, gw_smbh_bibtex_refs, kormendy_ho_sigma_kms,
    lisa_hn, lisa_sn_hz_inv, lvk_hn, lvk_sn_hz_inv, matched_filter_snr,
    peters_coalescence_time_circular_s, peters_coalescence_time_s, peters_de_dlna,
    peters_eccentricity_enhancement, peters_local_hardening_time_s, phenoma_characteristic_strain,
    phenoma_frequencies_hz, planck18_comoving_distance_mpc, planck18_e_z,
    planck18_lookback_time_gyr, planck18_luminosity_distance_mpc, pta_hn, sgwb_hc,
    symmetric_mass_ratio, EmLightcurvePoint, GwBenchmarksBundle, GwBibtexRef,
    GwSmbhAnalysisRequest, GwSmbhAnalysisResult, GwSmbhPreset, GwSmbhPresetSpec,
    HardeningSummary, HardeningTrackPoint, HorizonMapGrid, InspiralFreqPoint,
    NanogravFreeSpectrumBin, PtaSgwbBenchmarkPoint, RecoilCounterpartSummary, StrainSpectrumPoint,
    NANOGRAV15_A_YR,
};
pub use habitability_ebm::{
    analyze_habitability, build_hz_boundary_curves, build_tidal_lock_curves,
    builtin_hz_reference_planets, classify_hz_status, co2_radiative_forcing_w_m2,
    earth_similarity_index, effective_albedos_for_teff, effective_olr_a,
    format_habitability_apj_latex, format_habitability_bibtex, format_habitability_csv,
    get_habitability_benchmarks, habitability_bibtex_refs, kopparapu13_hz_boundaries,
    surface_albedo, tidal_locking_timescale_gyr, EbmLatitudeBand, EbmStartState, EsiBreakdown,
    HabitabilityBenchmarkRow, HabitabilityBenchmarksBundle, HabitabilityBibtexRef,
    HabitabilityPreset, HabitabilityPresetSpec, HabitabilityRequest, HabitabilityResult,
    HysteresisPoint, HzBoundaryCurvePoint, HzReferencePlanet, KopparapuHzBoundaries,
    SeasonalHeatmap, TidalLockCurvePoint, ALBEDO_ICE_G2V, ALBEDO_OCEAN_G2V, DT_ICE_WIDTH_K,
    EBM_N_HYST, EBM_N_LAT, EBM_N_SEASON, HZ_N_TEFF, OCEAN_HEAT_CAPACITY_J_M2_K, OLR_A0_W_M2,
    OLR_B_W_M2_K, PCO2_EARTH_BAR, SOLAR_CONSTANT_W_M2, TIDAL_N_MASS, T_BOIL_K, T_EARTH_REF_K,
    T_FREEZE_K, T_ICE_MID_K,
};
pub use hih2::{
    cell_midplane_pressure_k_cm3, cell_n_h2_cm3_br06, cell_sfr_density_msun_yr_kpc3,
    cell_sfr_msun_yr, compute_hih2_and_ks, default_ks_reference_lines, f_h2_br06, f_h2_gk11,
    f_h2_k13, sfr_estimate, H2Model, HiH2RadialBin, HiH2Request, HiH2Result, KennicuttSchmidtPixel,
    KsReferenceLine, BR06_ALPHA, BR06_P0_K_CM3, SFR_ESTIMATE, SFR_ESTIMATE_FILE,
};
pub use igm_eor::{
    comoving_distance_mpc as igm_comoving_distance_mpc, compute_3d_power_spectra,
    compute_eor_21cm_analysis, compute_lya_forest_analysis, compute_raw_p1d_modes,
    differential_brightness_temp_mk, empirical_tau_eff_target, empirical_thermal_state,
    fft_1d_radix2, fft_3d_radix2, fit_thermal_state_tdelta, foreground_wedge_slope,
    format_igm_eor_apj_latex, format_igm_eor_csv, get_igm_eor_benchmarks, hubble_kms_mpc,
    mean_nh_cm3, rescale_tau_bisection, t_cmb_k, velocity_to_comoving_k_factor, BibtexReference,
    BubbleSizeBin, BubbleSizeDistribution, Complex64, DarkGapBin, DarkGapStats, Eor21cmRequest,
    Eor21cmResult, Eor21cmUpperLimit, EorLimitScorecard, FluxPdfBin, HeiiHiOpacityStats,
    IgmEorBenchmarksBundle, LyaForestRequest, LyaForestResult, LyaP1dBin, P1dBenchmarkDataset,
    P1dBenchmarkPoint, P1dScorecard, Power21cmCylindrical, Power21cmSphericalBin,
    SampleSkewerPreview, Ska1LowSensitivityPoint, SpinTempRegime, TauEffBenchmarkPoint,
    TauEffEvolutionPoint, ThermalStateFit, DARK_GAP_FLUX_THRESHOLD,
};
pub use mock_sps::{
    ab_sb_to_fnu_cgs_per_arcsec2, charlot_fall_tau, charlot_fall_transmission,
    classify_kauffmann03, compute_lick_indices, compute_ssp_indices,
    convolve_gaussian_2d_separable, default_optical_wave_grid, fnu_cgs_to_ab_mag,
    format_sps_apj_latex, format_sps_bibtex, format_sps_csv, get_sps_benchmarks, lupton_asinh_rgb,
    sps_bibtex_refs, sps_kpc_per_arcsec, sps_luminosity_distance_mpc, ssp_mass_to_light_v,
    ssp_spectrum_flambda, synthesize_mock_sps, FilterBandSpec, KauffmannLocusPoint, LickIndices,
    MockSpsRequest, MockSpsResult, SpsBenchmarksBundle, SpsBibtexRef, SpsGalaxyPreset,
    SpsIndicesRequest, SpsIndicesResult, SpsPhotometrySummary, SpsPresetSpec, SpsRadialBin,
    SpsSfhBin, SpsSpaxelSample, SpsSpectrumPoint, SurveyGradientBenchmark, TelescopeId,
    TelescopeSpec, CF00_BIRTH_CLOUD_GYR, CF00_DEFAULT_POWER_N, SPS_WAVE_MAX_A, SPS_WAVE_MIN_A,
};
pub use morphology::{
    analyze_image_morphology, analyze_optical_morphology, generate_preset_gri_cutout,
    is_lotz08_merger, is_williams09_quiescent, lotz08_merger_stat, sersic_bn,
    synthesize_sersic_image, GalaxyPhotometry, MorphologyAnalysisResponse,
    OpticalMorphologyMetrics, OpticalView, PopulationGalaxyPoint, SersicProfileResult,
};
pub use multisim_compare::{
    compare_two_snapshots, meta_from_loaded_snapshot, synthesize_suite_snapshot, CompareField,
    CompareScaleMode, CompareView, CoveringFractionBin, IonCoveringComparison, MatchedRadialBin,
    MultiSimCompareRequest, MultiSimCompareResult, MultiSimScorecard, PhaseSpaceDiff,
    ResolvedSimMeta, SimTargetSpec, DEFAULT_COMPARE_GRID, DEFAULT_PHASE_BINS,
};
pub use nebular_sed::{
    analyze_nebular_and_sed, balmer_decrement_to_ebv, build_bpt_curves, calzetti2000_k,
    cardelli1989_k, classify_bpt_nii, classify_whan, compute_broadband_sed, compute_nebular_bpt,
    export_nebular_map_fits, format_nebular_apj_latex, format_nebular_csv,
    generate_demo_nebular_disk, generate_demo_starburst_ulirg, kauffmann03_nii_curve,
    kewley01_nii_curve, kewley01_oi_curve, kewley01_sii_curve, kewley06_oi_seyfert_liner,
    kewley06_sii_seyfert_liner, luminosity_distance_mpc, metallicity_marino13_o3n2,
    metallicity_pp04_n2, metallicity_pp04_o3n2, metallicity_r23, schawinski07_nii_seyfert_liner,
    BptClass, BptCurvePoint, BptDemarcationCurves, BptFractions, BptSpaxelPoint, DustLaw,
    MetallicityGradientSummary, MetallicityRadialBin, NebularBptResult, NebularFitsLayer,
    NebularSedAnalysisResult, NebularSedRequest, SedFilterPhotometry, SedResult,
    CASE_B_HA_HB_RATIO, L_HA_PER_SFR_CGS, SOLAR_OH,
};
pub use ionization::{
    all_16_ion_densities, all_16_ion_densities_with_model, compute_cloudy_ion_ratio,
    compute_cloudy_ion_ratio_with_model, evaluate_all_ion_fractions,
    evaluate_all_ion_fractions_with_model, evaluate_all_lines_surface_brightness,
    evaluate_line_emissivity,
    evaluate_line_emissivity_with_table, halpha_case_b_eff_alpha_cgs, hydrogen_case_b_alpha_cgs,
    ion_fraction, ion_fraction_cloudy, ion_fraction_cloudy_with_model, ion_fraction_slice,
    ion_fraction_slice_with_model, ion_fraction_with_model, ion_number_density,
    ion_number_density_with_model, ionization_model_catalog, load_cloudy_grid_table_or_fallback,
    load_external_cloudy_grid_table, log10_ion_fraction, log10_ion_fraction_with_model,
    hii_fraction_c23, oii_oiii_nii_fractions_c23, surface_brightness_from_emissivity, tolman_sb_dimming_factor, AtomicEmissionLine,
    AtomicEmissionLineSpec, CloudyGridProvenance, CloudyIonFractionsResponse, CloudyIonRatio,
    CloudyIonSlice, ExternalCloudyGridTable, IonFractionPoint, IonId, IonSpec, IonizationModel,
    IonizationModelInfo, LineEmissivityEvaluation, ALL_ATOMIC_EMISSION_LINES,
    ALL_IONIZATION_MODELS, ALL_IONS, ATOMIC_ARCSEC2_PER_SR, ATOMIC_CM_PER_KPC,
    CLOUDY_C23_FG20_PROVENANCE, CLOUDY_ION_PROVENANCE, EXTERNAL_CLOUDY_BIN_MAGIC,
    ION_FRACTION_SOURCE_CLOUDY, ION_FRACTION_SOURCE_OII_OIII_APPROX,
    TABLE_SOURCE_EMBEDDED_C17_FG11, TABLE_SOURCE_EMBEDDED_C23_FG20,
    TABLE_SOURCE_EXTERNAL_C17_FG11, TABLE_SOURCE_EXTERNAL_C23_FG20, TABLE_SOURCE_EXTERNAL_RAW_U8,
};
pub use kinematics::{
    compute_azimuthal_profile, compute_cog_curves, compute_kinematics,
    compute_kinematics_with_continuum_err, compute_radial_ensemble_stats, compute_velocity_xcorr,
    compute_windowed_kinematics, curve_of_growth_ew_ma, decompose_thermal_turbulent,
    fit_legendre_continuum, fold_azimuth_deg, format_radial_ensemble_csv,
    format_radial_ensemble_latex, ion_atomic_mass_amu, wilson_ci68, AzimuthalBin,
    AzimuthalProfileResult, CogCurve, CogResponse, ContinuumFitResult, EnsembleSightlineSample,
    RadialEnsembleBin, RadialEnsembleStats, SpectrumKinematics, ThermalDecompResult,
    ThermalRegime, VelocityXcorrResult, AOD_CONST, COG_GRID_POINTS, COG_LOG_N_MAX, COG_LOG_N_MIN,
    C_KMS, DEFAULT_AZIMUTHAL_BINS, DEFAULT_COG_B_KMS, TWO_KB_OVER_MP_KMS2_PER_K,
};
pub use lenstronomy_toolkit::{
    detect_local_lenstronomy_bridge, q_pa_to_e1_e2, run_lenstronomy_toolkit, CurvePoint2D,
    H0DelayPoint, LensEval, LensedImageSolution, LensingCosmologySummary,
    LenstronomyExternalBridgeStatus, LenstronomyPreset, LenstronomySummary,
    LenstronomyToolkitRequest, LenstronomyToolkitResponse, LENSTRONOMY_BIBTEX,
};
pub use line_catalog::{find_line, line_catalog, GammaKind, LineSource, LineSpec, LINE_LIST_ID};
pub use lensing::{
    build_analytical_sis_sigma, comoving_distance_mpc, compute_lensing_cosmology,
    compute_lensing_from_sigma, compute_lensing_maps, export_lensing_fits, format_delta_sigma_csv,
    format_lensing_apj_latex, nfw_delta_sigma_msun_pc2, nfw_scale_params, nfw_sigma_msun_kpc2,
    raytrace_mock_source, rho_crit_planck18_msun_kpc3, solve_lensing_fft_2d, DeltaSigmaBin,
    LensedArcResult, LensingAnalysisRequest, LensingCosmology, LensingFitsLayer,
    LensingMapsResult, MockSourceParams, ARCSEC_PER_RAD, C_LIGHT_KMS, G_KPC_KMS2_MSUN,
    PLANCK18_H0_KMS_MPC, PLANCK18_OMEGA_L, PLANCK18_OMEGA_M,
};
pub use lss_bao::{
    analyze_lss_bao, baryonic_suppression_factor, desi_y1_bao_benchmarks, format_lss_bao_apj_latex,
    format_lss_bao_bibtex, format_lss_bao_csv, fsigma8_benchmarks, get_lss_benchmarks,
    lss_bao_bibtex_refs, lss_preset_spec, spherical_bessel_j0, tinker08_f_sigma,
    tinker10_halo_bias, top_hat_window, BaryonModel, BaryonModelSpec, CosmologyParams,
    DesiBaoPoint, Eh98Params, Fsigma8BenchmarkPoint, GrowthCurvePoint, HmfPoint, LssBaoRequest,
    LssBaoResult, LssBenchmarksBundle, LssBibtexRef, LssPreset, LssPresetSpec, PkPoint, XiPoint,
    PLANCK18_RD_ERR_MPC, PLANCK18_RD_MPC,
};
pub use lya_mcrt::{
    builtin_lya_benchmarks, classify_lyc_regime, compute_core_skip_xcrit,
    format_lya_mcrt_apj_latex, format_lya_mcrt_csv, izotov18_fesc_lyc, lya_sigma0_cm2,
    run_lya_shell_mcrt, run_lya_snapshot_mcrt, thermal_velocity_kms, voigt_damping_a,
    LyaBenchmarksBundle, LyaMcrtResult, LyaShellRequest, LyaSnapshotRequest,
    LyaSurfaceBrightnessBin, LycLeakerPoint, MuseHaloBenchmarkPoint, PhotonTrajectorySummary,
    RadialGasShell, ScatteringHistBin, DEFAULT_DUST_ALBEDO, LYA_LAMBDA0_A, LYA_NU0_HZ,
};
pub use macro_recorder::{
    build_demo_cgm_pipeline, compile_batch_plan, compile_ipynb, compile_python,
    compute_pipeline_fingerprint, is_valid_py_ident, lift_parameters, py_float_literal,
    py_string_literal, py_value_literal, safe_py_ident, stamp_pipeline, validate_pipeline,
    BatchPlanResult, BatchSweepRequest, CompileOptions, CompiledNotebook, CompiledPython,
    MacroParam, MacroParamKind, MacroPipeline, MacroStep, MacroStepKind, MacroValidationReport,
    NotebookCellPreview, MACRO_SCHEMA_VERSION, MAX_BATCH_TARGETS, MAX_MACRO_STEPS,
    NBFORMAT_MAJOR, NBFORMAT_MINOR,
};
pub use merger_tree::{
    build_assembly_history_from_raw, build_demo_assembly_history, detect_kinetic_switch_epoch,
    detect_quenching_epoch, eddington_mdot_msun_yr, parse_sublink_json,
    planck15_lookback_time_gyr, tng_snap_to_redshift, weinberger17_chi_threshold, AssemblyHistory,
    AssemblyMeta, MergerClass, MergerEvent, MpbPoint, RawSublinkNode, RawSublinkPayload, TreeEdge,
    TreeNode, TNG_SNAP_REDSHIFTS,
};
pub use mhd_topology::{
    analyze_mhd_topology, compute_lic_2d, compute_mhd_lic_slice, compute_mhd_turbulence,
    deposit_mhd_grid, format_mhd_apj_latex, format_mhd_csv, generate_demo_mhd_cluster,
    generate_demo_mhd_dynamo, helmholtz_hodge_fractions, run_rm_synthesis,
    synthesize_burn_slab_channels, synthesize_faraday_thin_channels,
    synthesize_sightline_rm_channels, trace_3d_streamlines, trace_rk4_streamline_fn,
    FaradayComplexity, LicOverlayMode, LicSliceResult, MagneticStreamline, MhdAnalysisRequest,
    MhdAnalysisResult, MhdCube3D, RadialMhdBin, RmChannelInput, RmCleanComponent, RmRadioBand,
    RmSynthesisResult, SliceAxis, StreamlineVertex, StreamlinesResult, TurbulenceResult,
    TurbulenceSpectrumBin, RM_PREFACTOR,
};
pub use ml_phase_space::{
    adjusted_rand_index, approx_cooling_lambda_cgs, classify_anomaly_reason,
    compute_bayesian_outlier_probabilities, compute_calinski_harabasz,
    compute_isolation_forest_scores, compute_landmark_diffusion_embedding, compute_log10_tcool_tff,
    compute_pca, compute_silhouette_score, convex_hull_2d, estimate_dbscan_eps,
    extract_samples_from_snapshot, fit_dbscan, fit_gmm, fit_kmeans, format_ml_apj_latex,
    format_ml_csv, generate_synthetic_ml_dataset, infer_astrophysical_phase_label,
    isolation_c_factor, jacobi_symmetric_eigen, resolve_features, run_ml_anomaly_detection,
    run_ml_cluster_analysis, standardize_features, ClusterAlgorithm, ClusterAstrophysicsSummary,
    DbscanFit, GasFeatureSample, GmmCovariance, GmmFit, KMeansFit, KSweepPoint, MlAnomalyRequest,
    MlAnomalyResult, MlClusterRequest, MlClusterResult, MlDatasetPreset, MlEmbeddedPoint,
    MlFeatureId, PcaFeatureLoading, PcaResult, RankedAnomalyRecord, ScalingMode,
    StandardizedMatrix,
};
pub use obs_benchmarks::{
    builtin_obs_surveys, crossmatch_observations, crossmatch_observations_with_meta,
    filter_survey_points, parse_obs_table, parse_obs_table_with_meta, two_sample_ks,
    CrossmatchResult, ObsDomain, ObsEnvelopeBand, ObsLimitFlag, ObsPoint, ObsSurvey, ObsTableMeta,
};
pub use outflows::{
    adiabatic_sound_speed_kms, analyze_outflows, bernoulli_speed_pos_kms,
    build_demo_outflow_snapshot, builtin_outflow_benchmarks, compute_bernoulli_diagnostics,
    compute_loading_profiles, evaluate_bernoulli, format_outflows_apj_latex, format_outflows_csv,
    halo_escape_velocity_kms, halo_potential_abs_kms2, invert_doublet_covering_fraction,
    isothermal_cs2_kms2, mean_molecular_weight, specific_enthalpy_kms2, synthesize_down_the_barrel,
    BernoulliDiagnosticsResult, DownTheBarrelResult, DtbIonId, DtbIonSpec, LoadingProfileResult,
    ObsOutflowGalaxyPoint, OutflowAnalysisRequest, OutflowBenchmarksBundle, OutflowDemoPreset,
    OutflowScalingSeries, OutflowsAnalysisResult, RadialLoadingBin, ScalingCurvePoint,
    ThermalPhase3, ThermalPhase4, ALL_DTB_IONS,
};
pub use packfile::{
    crc32_ieee, CompressionCodec, PackDtype, PackKey, PackTocEntry, PackfileError, PackfileHeader,
    PackfileLimits, PackfileReader, PackfileVerifyReport, PackfileWriter, BRICK_DIM,
    COARSE_PREVIEW_DIM, DEFAULT_MAX_ENTRY_COMPRESSED_BYTES, DEFAULT_MAX_ENTRY_RAW_BYTES,
    DEFAULT_MAX_PACKFILE_ENTRIES, DEFAULT_MAX_TOC_BYTES, MAX_KEY_PART_BYTES, PACKFILE_HEADER_SIZE,
    PACKFILE_MAGIC, PACKFILE_VERSION,
};
pub use pdr_astrochem::{
    analyze_pdr_astrochem, bakes_tielens_pe_efficiency, builtin_co_sled_templates,
    builtin_pdr_obs_benchmarks, co_einstein_a_s_inv, co_level_energy_k, co_transition_freq_ghz,
    compute_pdr_benchmark_scorecard, draine_bertoldi_h2_shielding, dust_temperature_k,
    format_pdr_apj_latex, format_pdr_bibtex, format_pdr_csv, get_pdr_benchmarks,
    lvg_escape_probability, pdr_bibtex_refs, solve_lvg_co_sled, visser09_co_shielding,
    CoSledTemplate, CoSledTransition, PdrAstrochemRequest, PdrAstrochemResult, PdrBenchmarkRow,
    PdrBenchmarksBundle, PdrBibtexRef, PdrDepthSlab, PdrObsBenchmarkPoint, PdrPreset,
    PdrPresetSpec, ALPHA_CO_MW_FIDUCIAL, CO_B0_GHZ, CO_D0_GHZ, CO_DIPOLE_DEBYE, CO_N_LEVELS,
    CO_N_TRANSITIONS, PDR_AV_MAX, PDR_AV_MIN, PDR_N_SLABS, T_CMB_Z0_K,
};
pub use perf_accel::{
    brute_force_column_projection, brute_force_ray_query, clamp_benchmark_cells,
    fft1d_radix2_inplace, inspect_hdf5_streaming_plan, morton3d_decode, morton3d_encode,
    morton3d_from_pos, ray_aabb_hit, rayon_thread_count, run_engine_benchmark, ApiFamily,
    BenchmarkReport, BenchmarkStage, BvhNode, EndpointFamilyLatency, EndpointLatencyTracker,
    FieldRamPlan, Hdf5StreamingPlan, MortonBvhIndex, StreamingPlanRequest, DEFAULT_BVH_LEAF_SIZE,
    MAX_BENCHMARK_CELLS, MIN_BENCHMARK_CELLS, MORTON3D_MAX_COORD,
};
pub use phase_space::{
    analyze_phase_space, build_nfw_caustic_curve, build_rhee17_zone_polygons,
    format_phase_space_apj_latex, format_phase_space_csv, nfw_escape_velocity_kms, CausticPoint,
    PhaseSpaceRequest, PhaseSpaceResult, PhaseSpaceSatellite, RheeZone, RheeZonePolygon,
    RheeZoneStats,
};
pub use profiles::{
    classify_cool_core, compute_radial_profiles, compute_virial_reference_profile,
    electron_density_cm3, infer_m200c_from_r200c, infer_r200c_from_m200c, nfw_concentration_c200,
    nfw_enclosed_fraction, rho_crit_msun_kpc3, CoolCoreScorecard, HaloReferenceMeta,
    RadialProfileRequest, RadialProfileResult, RadialProfileSector, RadialShellBin,
    DEFAULT_PROFILE_BINS, MAX_PROFILE_BINS, MIN_PROFILE_BINS,
};
pub use project_bundle::{
    build_deeplink_query, build_reproducibility_card, builtin_project_templates,
    compute_bundle_fingerprint, compute_bundle_fnv1a_hex, fnv1a_64_hex, halosight_software_bibtex,
    parse_deeplink_query,
    validate_and_normalize_bundle, CgsProjectBundle, DeepLinkParams, ProjectActiveLabSpec,
    ProjectDatasetSpec, ProjectReproducibilityCard, ProjectSightlineSpec, ProjectTemplateEntry,
    ProjectValidationReport, ProjectViewportSpec, PROJECT_BUNDLE_SCHEMA_VERSION,
};
pub use raycast::{
    absorption_path_length_dx, advance_redshift_comoving, advance_redshift_proper,
    cast_compound_periodic_ray, CompoundRayResult, CompoundRaySegment, LosSample,
    MultiMessengerIntegrals, RayCastResult, RayCellSample, RaySpec, SpatialIndex, MAX_LOS_SAMPLES,
};
pub use regions::{
    compute_auto_contour_levels, compute_region_stats, compute_region_stats_f32, compute_region_stats_with,
    decimate_minmax_envelope, extract_iso_contours, extract_pv_slice,
    extract_pv_slice_with_distance, format_ds9_regions, format_ds9_regions_with_meta,
    parse_ds9_regions, planck18_angular_diameter_distance_mpc, slit_position_angle_deg,
    smooth_grid_gaussian, wcs_kpc_per_arcsec, wcs_kpc_per_arcsec_or_distance, wcs_scale_info,
    DecimatedProfile, Ds9RegionFile, Ds9RegionMeta, IsoContourLevel, PvSliceResult, PvSlit,
    RadialProfilePoint, Region2D, RegionStats, WcsScaleInfo,
};
pub use roi::{
    cast_ion_bundle_from_snapshot, cast_ion_bundle_from_snapshot_with_model, compute_bundle_summary, compute_histogram_from_values,
    compute_roi_3d_histogram, extract_roi_3d_histogram_from_snapshot, sigma_clipped_mean_std,
    sorted_quantile, BundleSummary, HistogramDist, RayBundleResult, RoiBox, RoiHistogramResult,
};
pub use selection::{
    combine_masks, evaluate_subsets, export_subset_csv, export_subset_json, invert_mask,
    parse_ion_id, point_in_polygon_2d, voxelize_subset_mask, IonColumnContribution, LosParcelInput,
    PerSubsetSummary, SelectionField, SelectionPredicate, SubsetEvalResult, SubsetMaskVolume,
    SubsetOp, SubsetSpec, SubsetSummary,
};
pub use shocks::{
    analyze_rps, analyze_shocks, build_demo_cgm_outflow_snapshot, build_demo_icm_merger_snapshot,
    build_demo_jellyfish_snapshot, detect_demo_cluster_cavities, detect_xray_cavities_from_map,
    detect_xray_cavities_from_snapshot, kang07_cr_efficiency, kang07_thermal_efficiency,
    rankine_hugoniot_mach_from_pressure_ratio, synthesize_beta_cluster_cavity_map, BetaModelFit,
    DetectedXrayCavity, RpsAnalysisRequest, RpsAnalysisResult, RpsRadialBin, ShockAnalysisRequest,
    ShockAnalysisResult, ShockSpectrumBin, SyntheticCavitySpec, XrayCavityRequest,
    XrayCavityResult,
};
pub use starforge_gmc::{
    analyze_starforge_gmc, au_to_pc, builtin_starforge_presets, chabrier2005_pdf,
    chabrier2005_unnorm, compute_npdf_analysis, crossing_time_myr,
    default_starforge_schema_inspection, find_starforge_preset, format_gmc_length,
    format_starforge_apj_latex, format_starforge_bibtex, format_starforge_csv, freefall_time_myr,
    inspect_starforge_schema, jeans_mass_msun, kroupa2001_pdf, kroupa2001_unnorm,
    ks_test_against_imf, molecular_sound_speed_kms, pc_to_au, sigma_1d_from_virial,
    starforge_data_guide, starforge_scale_ladder, virial_parameter, FeedbackBudget,
    FeedbackChannel, GmcColumnMap, ImfAnalysis, ImfBin, NpdfAnalysis, NpdfBin, ProtostarStage,
    ScaleLadderTier, SfeTimePoint, StarforgeAnalyzeRequest, StarforgeAnalyzeResult,
    StarforgeCloudPreset, StarforgeDataGuide, StarforgePresetId, StarforgeSchemaInspection,
    StarforgeSinkParticle, VirialStateSummary, G_PC_KMS2_PER_MSUN, PC_TO_AU,
};
pub use stellar_evo::{
    analyze_stellar_evo, builtin_gaia_cluster_members, builtin_seismic_giant_benchmarks,
    compute_cluster_comparison, compute_cmd_rms_mag, compute_evolutionary_track, compute_isochrone,
    compute_phase_timings, evaluate_star_at_age, feh_to_z, format_stellar_evo_apj_latex,
    format_stellar_evo_bibtex, format_stellar_evo_csv, gaia_bc_g, gaia_bp_rp_intrinsic,
    get_stellar_evo_benchmarks, main_sequence_lifetime_gyr, seismic_delta_nu_uhz,
    seismic_delta_pi1_s, seismic_nu_max_uhz, stefan_boltzmann_teff_k, stellar_evo_bibtex_refs,
    turnoff_mass_msun, white_dwarf_mass_msun, white_dwarf_radius_rsun, zams_luminosity_lsun,
    zams_radius_rsun, zams_teff_k, AsteroseismologyResult, ClusterComparisonRow, EvolutionaryPhase,
    EvolutionaryTrack, GaiaClusterPreset, GaiaClusterSpec, GaiaMemberStar, MassLifetimePoint,
    PhaseTimings, SeismicGiantBenchmark, SeismicModePeak, SeismicPsdPoint, SeismicTargetMode,
    SolarAnchorConstants, StellarEvoBenchmarksBundle, StellarEvoBibtexRef, StellarEvoRequest,
    StellarEvoResult, StellarStatePoint, BINARY_EQUAL_MASS_DMAG, DELTA_NU_SUN_UHZ,
    GAIA_AG_PER_EBV, GAIA_E_BPRP_PER_EBV, LOG_G_SUN, M_BOL_SUN, NU_MAX_SUN_UHZ, SOLAR_AGE_GYR,
    SOLAR_TAU_MS_GYR, T_EFF_SUN_K, Z_SUN,
};
pub use io::{
    build_abs_spectra_api_path, build_abs_spectra_filename, build_integral_api_path,
    build_integral_filename, build_local_combined_filename, build_voronoi_sightline_api_path,
    build_voronoi_sightline_filename, ckpc_h_to_physical_kpc, filter_snapshot_subvolume,
    format_spectrum_ascii, load_hdf5_subvolume, load_multifile_subvolume, map_temet_line_to_ion,
    match_uniform_fullbox_rays, obs_ew_to_rest_ew_angstrom, obs_wave_grid_to_velocity_kms,
    obs_wave_to_velocity_kms, parse_salsa_filename, parse_temet_spectrum_json,
    periodic_impact_parameter_2d_kpc, periodic_min_image, salsa_epoch_by_redshift,
    salsa_epoch_by_tng_snapshot, salsa_instrument_spec, salsa_integral_field_spec, salsa_ion_spec,
    salsa_line_spec, salsa_registry_catalog, salsa_sightline_config_spec, salsa_simulation_spec,
    temet_line_rest_wavelength_a, temet_payload_to_ion_spectra, temet_ray_to_cutout_rayspec,
    uniform_fullbox_ray_index, uniform_fullbox_ray_pos, write_image_fits_2d, write_spectrum_fits_1d,
    CutoutRayGeometry, ImageFitsMeta, ParsedSalsaFilename, SalsaEpochSpec, SalsaInstrumentSpec,
    SalsaIntegralFieldSpec, SalsaIonSpec, SalsaLineSpec, SalsaRegistryCatalog,
    SalsaSightlineConfigSpec, SalsaSimulationSpec, SpectrumExportMeta, StreamingLoadStats,
    SubvolumeFilter, TemetConvertedLine, TemetLineRawData, TemetSingleSpectrumPayload,
    UniformGridRayMatch, SALSA_FULLBOX_TILES_PER_DIM, SALSA_INSTRUMENTS, SALSA_INTEGRAL_FIELDS,
    SALSA_IONS, SALSA_LINES, SALSA_REDSHIFTS, SALSA_SIGHTLINE_CONFIGS, SALSA_SIMULATIONS,
    TNG_LITTLE_H,
};
pub use projections::{
    export_projected_map_fits, project_multi_messenger_maps, ProjectedMap, ProjectionBundleResult,
    ProjectionCamera, ProjectionConfig, ProjectionMapKind,
};
pub use exoplanet_spec::{
    analyze_exoplanet_spectrum, brightness_temperature_k, compute_mean_molecular_weight,
    exoplanet_bibtex_refs, format_exoplanet_apj_latex, format_exoplanet_bibtex,
    format_exoplanet_csv, get_exoplanet_benchmarks, guillot_temperature_k,
    molecular_cross_section_cm2, planck_b_lambda_cgs, pressure_scale_height_km,
    surface_gravity_cgs, BackgroundGas, ExoplanetBenchmarksBundle, ExoplanetBibtexRef,
    ExoplanetObsBenchmark, ExoplanetPreset, ExoplanetPresetSpec, ExoplanetSpecRequest,
    ExoplanetSpecResult, GasSpecies, JwstInstrument, MockJwstDataPoint, SpeciesBreakdownCurve,
    SpectralPoint, TpLayerPoint, TransitSnPoint,
};
pub use neutron_star::{
    analyze_neutron_star, binary_lambda_tilde, builtin_nicer_gw_constraints, builtin_pulsar_catalog,
    compute_eos_curve, compute_love_k2_and_lambda, compute_mr_sequence, dispersion_delay_ms,
    emg_pulse_profile, format_neutron_star_apj_latex, format_neutron_star_bibtex,
    format_neutron_star_csv, get_neutron_star_benchmarks, interpolate_star_at_mass,
    neutron_star_bibtex_refs, pulsar_char_age_yr, pulsar_death_line_pdot, pulsar_dipole_b_gauss,
    pulsar_spindown_edot_erg_s, scattering_tau_ms, solve_target_mass_star, solve_tov_star,
    solve_tov_star_with_profile, DispersedWaterfallGrid, DispersionSweepPoint, EosComparisonCurve,
    EosCurvePoint, EosPreset, EosPresetSpec, EosScorecardRow, InteriorProfilePoint,
    NeutronStarBenchmarksBundle, NeutronStarBibtexRef, NeutronStarRequest, NeutronStarResult,
    NicerContourConstraint, PiecewisePolytropeEos, PulsarCatalogEntry, ScatteredPulsePoint,
    TovStarSolution, BUCHDAHL_COMPACTNESS_LIMIT, B_QED_GAUSS, CAUSAL_R_OVER_GM_LIMIT,
    GW170817_LAMBDA14_UPPER, HEAVY_PULSAR_MASS_BOUND_MSUN,
};
pub use reionization::{
    alpha_b_case_b_cm3_s, analyze_reionization, builtin_radio_21cm_experiments,
    builtin_uvlf_obs_points, builtin_xhi_obs_constraints, clumping_factor_at_z, cosmic_age_gyr,
    effective_sigma_uv, evaluate_uvlf, f_esc_at_z, format_reionization_apj_latex,
    format_reionization_bibtex, format_reionization_csv, get_reionization_benchmarks,
    hubble_0_s_inv, hubble_z_s_inv, integrate_rho_uv_cgs_mpc3, kappa_hh_10_cm3_s, m_uv_to_l_uv_cgs,
    mean_nh_comoving_cm3, mean_nh_comoving_mpc3, recombination_time_s, reionization_bibtex_refs,
    uv_dust_attenuation_mag, uvlf_base_params, uvlf_intrinsic_raw, Global21cmPoint,
    PresetComparisonRow, Radio21cmExperiment, ReionizationBenchmarksBundle, ReionizationBibtexRef,
    ReionizationHistoryPoint, ReionizationPreset, ReionizationPresetSpec, ReionizationRequest,
    ReionizationResult, UvlfCurvePoint, UvlfModelKind, UvlfObsPoint, UvlfRedshiftSlice,
    XhiObsConstraint, PLANCK18_TAU_E, PLANCK18_TAU_E_ERR,
};
pub use athena_toolkit::{
    detect_athena_pluto_bridge, generate_athinput, generate_pluto_ini, run_athena_studio,
    sanitize_identifier as sanitize_athena_identifier, validate_and_clamp_request,
    AthenaPlutoBridgeStatus, AthenaProblemPreset, AthenaRunRequest, AthenaRunResponse,
    ConservationDiagnostics, Grid2DSnapshot, Profile1DSample, RiemannSolverKind, SlopeLimiterKind,
    ATHENA_PLUTO_BIBTEX,
};
pub use phoebe_toolkit::{
    compute_observed_comparison, detect_phoebe_bridge, detect_phoebe_bridge_with_python,
    detect_phoebe_bridge_with_python_refresh, eggleton_roche_radius, generate_run_phoebe_py,
    limb_darkened_obscured_fraction,
    parse_observed_phoebe_table, phoebe_bibtex, roche_potential, run_phoebe_toolkit,
    sanitize_identifier as sanitize_phoebe_identifier, solve_kepler_equation, solve_x_l1,
    solve_x_l2, solve_x_l3, validate_and_clamp_request as validate_phoebe_request,
    BinaryMorphology, ObservedLcPoint, ObservedLcResidual, ObservedRvPoint, ObservedRvResidual,
    ParsedObservedPhoebeData, PhoebeBridgeStatus, PhoebeDerivedMetrics, PhoebeLightCurvePoint,
    PhoebeObservedComparison, PhoebePassband, PhoebeRocheGeometry, PhoebeRunRequest,
    PhoebeRunResponse, PhoebeRvPoint, RocheContourPoint,
};
pub use prospector_toolkit::{
    compute_sfh_bins, detect_prospector_bridge, detect_prospector_bridge_with_python,
    generate_run_prospector_py, kriek_conroy_tau,
    prospector_age_of_universe_gyr, prospector_luminosity_distance_mpc, run_prospector_studio,
    ObservedPhotometryPoint, ProspectorBridgeStatus, ProspectorDerivedProperties,
    ProspectorPhotometryBand, ProspectorPosteriorParam, ProspectorRunRequest,
    ProspectorRunResponse, ProspectorSedPoint, ProspectorSfhBin, ProspectorSfhModel,
    PROSPECTOR_BIBTEX,
};
pub use proto_disk::{
    convolve_gaussian_2d, dust_radial_drift_ms, format_proto_disk_apj_latex,
    format_proto_disk_bibtex, format_proto_disk_csv, get_proto_disk_benchmarks,
    kanagawa15_gap_depth, kanagawa15_k_param, kanagawa16_gap_width_au, keplerian_omega_s_inv,
    keplerian_velocity_kms, lbp_sigma_c_cgs, lbp_sigma_g0_cgs, midplane_temp_1au_k,
    midplane_temp_k, oberg11_co_ratios, pinte18_kink_amplitude_kms, preset_spec,
    proto_disk_bibtex_refs, scale_height_au, snowline_radius_au, sound_speed_cgs,
    stokes_number_epstein, synthesize_proto_disk, toomre_q, AlmaBand, DiskObsBenchmark,
    DiskRadialPoint, PlanetGapDiagnostic, PlanetSpec, ProtoDiskBenchmarksBundle,
    ProtoDiskBibtexRef, ProtoDiskPreset, ProtoDiskPresetSpec, ProtoDiskRequest, ProtoDiskResult,
    SnowlineInfo, VelocityKinkProfilePoint, T_SNOW_CO2_K, T_SNOW_CO_K, T_SNOW_H2O_K, T_SNOW_N2_K,
};
pub use radex_toolkit::{
    compute_observed_sled_comparison, compute_radiation_temperature_k, detect_radex_bridge,
    detect_radex_bridge_with_python, einstein_a_linear_rotor, escape_probability,
    generate_radex_inp, generate_run_despotic_py, probe_radex_binary, rotational_energy_k,
    run_radex_studio, transition_freq_ghz, ObservedSledComparison, ObservedSledPoint,
    ObservedSledResidual, RadexBridgeStatus, RadexGeometry, RadexMolecule, RadexRunRequest,
    RadexRunResponse, RadexSummaryMetrics, RadexTransitionResult, RADEX_DESPOTIC_BIBTEX,
};
pub use radio::{
    compute_hi21cm_profile, compute_synchrotron_maps, export_radio_map_fits, format_hi21cm_csv,
    format_radio_apj_latex, generate_demo_radio_disk, generate_demo_radio_icm,
    sparc_reference_points, synchrotron_prefactor_cgs, BFieldQuiver, BtfrResult, CreModel,
    Hi21cmProfileResult, Hi21cmRequest, RadioBand, RadioFitsLayer, SparcGalaxyPoint,
    SynchrotronMapResult, SynchrotronRequest, BTFR_INTERCEPT, BTFR_SCATTER_DEX, BTFR_SLOPE,
};
pub use sed_fitter::{
    builtin_broadband_filters, builtin_sed_presets, delayed_tau_sfr_and_mw_age,
    dust_attenuation_ratio, evaluate_sed_flux_components_ujy, find_broadband_filter,
    format_sed_apj_latex, format_sed_csv, madau1995_igm_transmission, run_sed_mcmc,
    surviving_mass_fraction, synthesize_mock_photometry, ujy_to_ab_mag, BroadbandFilter,
    DustLaw as SedDustLaw, PhotometryBandInput, SedBandResidual, SedCurvePoint, SedFitterRequest,
    SedFitterResult, SedModelParams, SedPosteriorSample, SedPosteriorSummary, SedPresetSpec,
    SedPriorBounds,
};
pub use xray::{
    extract_beam_cells, extract_beam_cells_with_options, synthesize_xray_microcalorimeter,
    XrayBeamCell, XrayBeamExtraction, XrayInstrument, XrayLineComplex, XrayLineComponent,
    XrayLineMarker, XrayMicrocalorimeterSpectrum, XraySynthesisConfig,
};
pub use xray_binary::{
    analyze_xray_binary, bhxrb_eddington_lum_erg_s, bhxrb_kerr_efficiency, bhxrb_kerr_horizon_rg,
    bhxrb_kerr_isco_rg, bhxrb_preset_spec, bhxrb_rg_cm, bhxrb_rg_km,
    builtin_fundamental_plane_anchors, disk_inner_temp_kev, format_xray_binary_apj_latex,
    format_xray_binary_bibtex, format_xray_binary_csv, fundamental_plane_log10_lr,
    get_xray_binary_benchmarks, ism_photoelectric_sigma_cm2, kerr_disk_redshift_factor,
    xray_binary_bibtex_refs, BhxrbPreset, BhxrbPresetSpec, BhxrbScorecardRow, BroadbandSedPoint,
    BhxrbRadialPoint, FeLineBin, FundamentalPlaneAnchor, HidTrackPoint, KerrSpinPoint,
    XrayBinaryBenchmarksBundle, XrayBinaryBibtexRef, XrayBinaryRequest, XrayBinaryResult,
    BHXRB_L_EDD_PER_MSUN, DISK_COLOR_FACTOR_FCOL, FE_KA_REST_KEV, HID_JET_LINE_HR,
};
pub use jwst_nebular::{
    analyze_jwst_nebular, balmer_decrement_ebv, calzetti00_k_lambda, cardelli89_k_lambda,
    classify_bpt_nii as jwst_classify_bpt_nii, classify_vo87_oi, classify_vo87_sii,
    classify_whan as jwst_classify_whan, compute_direct_te_metallicity,
    compute_strong_line_metallicity, deredden_flux, direct_te_oiii_k, doublet_electron_density,
    dust_k_lambda, electron_density_oii, electron_density_sii, format_jwst_nebular_apj_latex,
    format_jwst_nebular_csv, get_jwst_nebular_presets, jwst_highz_bpt_nii_curve,
    jwst_highz_bpt_shift, kauffmann03_bpt_nii, kewley01_bpt_nii, kewley01_vo87_oi,
    kewley01_vo87_sii, kewley06_sy_liner_oi, kewley06_sy_liner_sii, oii_ratio_from_ne,
    sample_diagnostic_curves, schawinski07_sy_liner_nii, sii_ratio_from_ne, BenchmarkPlotPoint,
    BptNiiClass, CurvePoint, DensityRegime, DiagnosticClassification, DiagnosticCurves,
    DirectTeResult, DustExtinctionResult, DustLaw as JwstDustLaw, ElectronDensityEstimate,
    JwstNebularAnalysisResult, JwstNebularPresetId, JwstNebularPresetSpec, JwstNebularRequest,
    NebularLineFluxes, StrongLineMetallicity, Vo87Class, WhanClass, BALMER_CASE_B_HA_HB,
    OIII_5007_4959_RATIO,
};
pub use xrism_sz::{
    analytical_beta_model_compton_y, cie_fe_k_emissivities, compute_hse_mass_profile,
    compute_xrism_sz_hydrostatic, format_xrism_sz_apj_latex, format_xrism_sz_csv,
    get_xrism_sz_benchmarks, icm_sound_speed_kms, integrate_compton_y_los, ln_gamma,
    non_thermal_pressure_fraction, polytropic_hydrostatic_profile, synthesize_xrism_fe_k_spectrum,
    tsz_delta_t_k, tsz_dimensionless_frequency, tsz_null_frequency_ghz, tsz_spectral_distortion_gx,
    ClusterScalingPoint, HydrostaticBiasBenchmark, ScalingRelationBandPoint,
    XrismBenchmarksBundle, XrismBibtexRef, XrismClusterPreset, XrismClusterPresetSpec,
    XrismFeLineInfo, XrismRadialProfileBin, XrismSpectrumRequest, XrismSpectrumResult,
    XrismSzHydrostaticRequest, XrismSzHydrostaticResult, XrismTurbulenceBenchmark,
    FE25_W_KEV, FE25_X_KEV, FE25_Y_KEV, FE25_Z_KEV, FE26_LYA1_KEV, FE26_LYA2_KEV, TSZ_NULL_X0,
    XRISM_RESOLVE_FWHM_EV, XRISM_T_CMB_K,
};
pub use snapshot::{
    BlackHoleParticles, GasSnapshot, HiModel, SfGasModel, SfGasRecord, SimFormat, SnapshotError, SnapshotMeta,
    StarParticles, SIMBA_ISM_NH_THRESHOLD_CM3, SIMBA_ISM_TCOLD_K, CGS1_FLAG_BFIELD,
    CGS1_FLAG_BLACK_HOLES, CGS1_FLAG_DUST, CGS1_FLAG_NE, CGS1_FLAG_SFR,
    CGS1_FLAG_STAR_KINEMATICS, CGS1_VERSION_LATEST,
};
pub use stretch::{
    apply_contrast_bias, asinh_stretch, compute_stretch_limits, histogram_equalize, log_stretch,
    minmax_limits, percentile_limits, quantize_with_stretch, quantize_with_stretch_and_transfer,
    sqrt_stretch, zscale_limits, StretchMode,
};
pub use stellar_wind::{
    analyze_stellar_wind, compute_benchmark_rows, erkaev07_k_tide, format_stellar_wind_apj_latex,
    format_stellar_wind_bibtex, format_stellar_wind_csv, fulton_valley_radius_rearth,
    get_stellar_wind_benchmarks, isothermal_sound_speed_cgs, parker_residual, parker_rhs,
    parker_sonic_radius_cgs, planet_radius_rearth, solve_parker_mach, stellar_wind_bibtex_refs,
    stellar_xuv_luminosity_cgs, xuv_saturation_time_gyr, FultonPopulationPoint, ParkerSpiralArm,
    PhotoevapTrackPoint, ResolvedStellarWindParams, StellarWindBenchmarkRow,
    StellarWindBenchmarksBundle, StellarWindBibtexRef, StellarWindPreset, StellarWindPresetSpec,
    StellarWindRequest, StellarWindResult, StellarWindSummary, ValleyCurvePoint, WindRadialPoint,
};
pub use substructure::{
    analyze_substructure, classical_mw_dsphs, compute_plane_of_satellites, compute_radial_bins,
    compute_satellite_lf, compute_shmf, compute_tbtf, compute_toi_plane, enrich_custom_subhalos,
    fit_shmf_powerlaw_mle, format_substructure_apj_latex, format_substructure_csv,
    generate_synthetic_subhalos, get_substructure_benchmarks, is_tbtf_massive_failure,
    jacobi_eigen_sym3x3, mstar_to_mv, shmr_behroozi19_mstar, shmr_moster13_mstar, subhalo_vc_kms,
    BenchmarkCurvePoint, ClassicalDsphPoint, McHistBin, PhysicsMode, PlaneOfSatellitesResult,
    RadialSubstructureBin, SatLfPoint, SatMvPoint, SatelliteLfResult, SatellitePlanePoint,
    ShmfBin, ShmfResult, ShmrPoint, SubhaloInput, SubhaloRecord, SubhaloVcCurve,
    SubstructureAnalysisResult, SubstructureBenchmarks, SubstructurePreset, SubstructureRequest,
    TbtfResult, VmaxFuncPoint, DEFAULT_MC_REALIZATIONS, MAX_MC_REALIZATIONS,
    TBTF_VMAX_THRESHOLD_KMS,
};
pub use survey::{
    cast_sightline_survey, cast_survey_absorber_catalog, compute_cddf,
    compute_kinematic_alignments, format_absorber_catalog_csv, format_cddf_csv,
    gehrels_poisson_ci68, AbsorberCatalogRow, CddfBin, IonCatalogSummary, IonPairAlignment,
    IonRadialBinSummary, SurveyAbsorberCatalogConfig, SurveyAbsorberCatalogResult, SurveyConfig,
    SurveyRayAbsorbers, SurveyRayEntry, SurveyResult, DEFAULT_ABSORBER_RADIAL_BINS,
    DEFAULT_CDDF_BIN_WIDTH_DEX, DEFAULT_KINEMATIC_MATCH_DS_KPC, DEFAULT_SURVEY_RAYS,
    DEFAULT_SURVEY_SEED, MAX_ABSORBER_RADIAL_BINS, MAX_SURVEY_RAYS, MIN_SURVEY_RAYS,
};
pub use timeseries::{
    build_synthetic_epoch_snapshot, compute_locked_global_bounds, compute_metrics_from_snapshot,
    discover_local_epoch_paths, interpolate_frames, interpolate_volume_cubes, recenter_snapshot,
    render_epoch_2d_frame, sort_epochs_chronologically, CachedEpochFrame, EpochDescriptor,
    EpochMetrics, FrameCacheKey, TimeSeriesField, TimeSeriesFrameCache, TimeSeriesFrameRequest,
    TimeSeriesFrameResponse, TimeSeriesManifestResponse, TimeSeriesMetricTrack,
    TimeSeriesOpenRequest, TimeSeriesPreset, TimeSeriesSequence, TimeSeriesSession, TimeSeriesView,
    DEFAULT_GRID_SIZE, DEFAULT_MAX_CACHED_FRAMES, MAX_CACHED_FRAMES, MIN_CACHED_FRAMES,
};
pub use transients::{
    arnett_diffusion_lum_erg_s, arnett_tau_m_days, build_hills_mass_plane_curve,
    builtin_at2017gfo_photometry, builtin_tde_benchmarks, compute_kilonova_diagnostics,
    compute_snr_feedback, compute_tde_diagnostics, compute_transient_lightcurve,
    extract_snapshot_ism_environment, format_transients_apj_latex, format_transients_bibtex,
    format_transients_csv, gamma_ray_trapping_days, get_transients_benchmarks,
    kilonova_component_state, kilonova_r_process_eps_cgs, kilonova_thermalization_eff,
    kim_ostriker_p_term_msun_kms, main_sequence_radius_rsun, popov_sn_iip_plateau,
    radioactive_ni56_co56_lum_erg_s, rubin_lsst_filter_bands, schwarzschild_radius_cm,
    sedov_taylor_radius_pc, snr_shell_formation_time_yr, tde_fallback_time_days,
    tde_hills_mass_kerr_msun, tde_hills_mass_schwarzschild_msun, tde_mdot_peak_msun_yr,
    tde_tidal_radius_cm, transient_luminosity_distance_mpc, transients_bibtex_refs,
    At2017gfoObsPoint, HillsPlaneCurvePoint, KilonovaDiagnostics, LightcurvePoint,
    SnapshotIsmEnvironment, SnrDensityScalingPoint, SnrEvolutionPoint, SnrFeedbackRequest,
    SnrFeedbackResult, TdeDiagnostics, TdeFallbackPoint, TdeObsBenchmark, TransientBibtexRef,
    TransientFilterBand, TransientKind, TransientLightcurveRequest, TransientLightcurveResult,
    TransientPresetSpec, TransientsBenchmarksBundle, EPS_CO56_CGS, EPS_NI56_CGS,
    KO15_P_TERM_FIDUCIAL_MSUN_KMS, SEDOV_XI0, TAU_CO56_DAYS, TAU_NI56_DAYS,
    TRANSIENT_L_EDD_PER_MSUN_CGS,
};
pub use universal_import::{
    align_thermal_unit_to_mapping, apply_inferred_units_from_strings, convert_to_gas_snapshot, detect_dataset_format,
    generate_demo_fixture_bytes, import_formats_catalog, infer_cosmic_scale,
    inspect_parsed_dataset, internal_energy_to_temp_k, load_demo_raw_dataset, parse_astropy_ecsv,
    parse_dataset_bytes, parse_dataset_path, parse_delimited_table, parse_enzo_dataset,
    parse_gadget_swift_json, parse_ramses_dataset, parse_ramses_info, parse_tipsy_binary,
    rho_cgs_to_nh_cm3, sniff_tipsy_header, suggest_schema_mapping, temp_k_to_internal_energy_cgs,
    write_tipsy_binary, BFieldUnit, DatasetFormat, DemoFixtureInfo, DensityUnit, DiscoveredColumn,
    FormatDetectionResult, Histogram1D, ImportDiagnostics, ImportFormatsCatalog,
    ImportInspectionReport, LengthUnit, MassUnit, MetallicityUnit, ParsedRawDataset,
    RamsesInfoHeader, SchemaMapping, SupportedFormatInfo, ThermalUnit, TipsyDarkParticle,
    TipsyGasParticle, TipsyHeader, TipsyStarParticle, UnitConversionSpec, UnitPreset,
    UnitPresetInfo, UniversalImportError, VelocityUnit,
};
pub use swift_toolkit::{
    detect_swift_bridge_status, generate_swift_bibtex, generate_swift_params_yml,
    generate_swiftsimio_script, list_swift_presets, run_swift_toolkit,
    validate_request as validate_swift_request, AgnMode, BaryonFractionPoint, GasPhaseDiagram,
    GsmfPoint, PhaseBreakdown, RadialBaryonPoint, SfrdPoint, SwiftBridgeStatus, SwiftKpiSummary,
    SwiftPresetId, SwiftPresetMeta, SwiftToolkitRequest, SwiftToolkitResult,
};
pub use mesa_toolkit::{
    detect_mesa_bridge, generate_mesa_inlist, generate_mesa_run_script, main_sequence_lifetime_yr,
    mesa_preset_request, run_mesa_toolkit, sanitize_mesa_identifier, stefan_boltzmann_log_teff,
    surface_gravity_log_g, zams_conv_core_fraction, zams_log_l_lsun, zams_log_r_rsun,
    MesaBridgeStatus, MesaPhase, MesaPhaseMarker, MesaResolvedConfig, MesaSummary,
    MesaToolkitRequest, MesaToolkitResult, MesaTrackPoint, MesaWindScheme, LOG_G_SUN_CGS,
    LOG_T_EFF_SUN, MESA_BIBTEX, T_EFF_SUN_K as MESA_T_EFF_SUN_K, Z_SUN_ASPLUND09,
};
pub use gizmo_fire_toolkit::{
    compute_fire2_loading_factors, compute_virial_properties, detect_gizmo_fire_bridge,
    detect_gizmo_fire_bridge_with_python, evaluate_ks_point, generate_fire_studio_script,
    generate_gizmo_analysis_script, gizmo_fire_bibtex, gizmo_fire_presets,
    nfw_escape_velocity_kms as gizmo_nfw_escape_velocity_kms,
    resolve_python_executable_from_env_vars, run_gizmo_fire_toolkit,
    sanitize_identifier as gizmo_sanitize_identifier, GizmoFireBridgeStatus, GizmoFirePreset,
    GizmoFirePresetSpec, GizmoFireRequest, GizmoFireResolvedConfig, GizmoFireResult,
    GizmoFireSummary, GizmoKsPoint, GizmoRadialProfilePoint, GizmoSfhPoint,
};
pub use trident_yt_toolkit::{
    canonical_bibtex as trident_yt_bibtex, generate_salsa_catalog_script,
    generate_yt_trident_script, run_trident_yt_toolkit, validate_request as validate_trident_yt_request,
    InstrumentLsf, InstrumentSpec, IonSightlineSummary, PreviewMap2D, RaySample,
    SalsaAbsorberPreview, SalsaConfig, SimCode, SimCodeMeta, SyntheticSpectrumPreview,
    TridentYtRequest, TridentYtResult, YtPlotConfig, YtPlotType,
};
pub use halotools_toolkit::{
    canonical_bibtex as halotools_bibtex, generate_halotools_script, halotools_preset_request,
    run_halotools_toolkit, validate_request as validate_halotools_request, HaloModelFamily,
    HalotoolsRequest, HalotoolsResult, HalotoolsSummary, HodMassPoint, HodPresetMeta,
    HodSurveyPreset, PowerSpectrumPoint, ProjectedCorrPoint,
};
pub use vo_interop::{
    absorber_summary_rows_from_spectra, build_absorber_summary_votable,
    build_catalog_table_votable, build_dynamic_catalog_votable, build_radial_profiles_votable,
    build_samp_message, build_voigt_components_votable, build_xmlrpc_call, build_xmlrpc_response,
    compute_session_fingerprint, escape_xml, export_session_bundle, generate_citations,
    infer_column_ucd_unit, parse_samp_lockfile, parse_votable_xml, parse_xmlrpc_response,
    unescape_xml, validate_loopback_samp_url, validate_session_bundle, voigt_rows_from_spectra,
    write_votable_xml, AbsorberSummaryRow, BibtexEntry, CgsSessionBundleV1, CitationContext,
    CitationsBundle, SampLockfile, SessionCameraState, SessionInstrumentState,
    SessionSightlineState, SessionStatePayload, SessionValidationReport, VoigtComponentRow,
    VotableCoosys, VotableDatatype, VotableDocument, VotableField, VotableParam, XmlRpcValue,
    SESSION_BUNDLE_SCHEMA, SESSION_BUNDLE_VERSION, VOTABLE_VERSION, VOTABLE_XMLNS,
};
pub use voigt::{
    convolve_lsf, faddeeva_voigt_h, fit_voigt_components, fit_voigt_components_with_lsf,
    fit_voigt_components_with_lsf_at_z,
    snr_per_pixel, synthesize_all_16_ions, synthesize_all_16_ions_scalar, synthesize_ion_spectrum,
    synthesize_ion_spectrum_scalar, voigt_profile_batch4, voigt_profile_scalar,
    voigt_profile_slice, IonSpectrum, SynthesisConfig, VoigtComponent, VoigtFitResult,
};
pub use voigt_fit::{
    build_demo_spectrum, compute_aod_profile, decode_base64, evaluate_voigt_transition_flux,
    evaluate_voigt_transition_flux_with_lsf, evaluate_voigt_transition_flux_with_lsf_at_z,
    fit_voigt_lm, format_voigt_apj_latex,
    format_voigt_csv, identify_lines_at_wavelength,
    lookup_line, normalize_continuum_nodes, parse_ascii_spectrum, parse_fits_1d_spectrum,
    parse_observed_spectrum, AodLineProfile, AodRequest, AodResult, AodTransitionInput,
    AtomicLineEntry, ContinuumNode, ContinuumNormResult, FittedVoigtComponent, LineIdMatch,
    ParsedDoubletPartner, ParsedObservedSpectrum, ScaleLinePreset, TransitionFitOutput,
    TransitionSpectrumInput, VoigtComponentGuess, VoigtLmRequest, VoigtLmResult, LINE_ID_CATALOG,
};
pub use volume::{
    voxelize_cube, voxelize_cube_raw, voxelize_multilevel, voxelize_multilevel_with_bounds,
    voxelize_multilevel_with_stretch, voxelize_single_level_with_bounds,
    voxelize_single_level_with_stretch, voxelize_single_level_with_stretch_and_bounds,
    MultilevelLevel, MultilevelVolume, MultilevelVolumeRequest, VolumeCube, VolumeField,
    VolumeRequest, MULTILEVEL_HALF_FRACTIONS,
};
pub use voronoi_render::{
    render_voronoi_frame, LocalVoronoiIndex, VoronoiCamera, VoronoiField, VoronoiFrame,
};
pub use skirt_toolkit::{
    builtin_skirt_presets, detect_local_rt_engines, run_skirt_toolkit, SkirtExternalEngineStatus,
    SkirtInclinationPoint, SkirtPresetSpec, SkirtSedPoint, SkirtToolkitRequest,
    SkirtToolkitResponse, SKIRT_RADMC3D_BIBTEX,
};
pub use subprocess_probe::python_env_cache_key;
pub use vpfit_toolkit::{
    builtin_vpfit_presets, evaluate_vpfit_studio, format_voigtfit_py, format_vpfit_f26,
    lookup_vpfit_ion, recover_thermal_turbulent, supported_vpfit_ions, synthesize_ion_flux,
    thermal_turbulent_b_kms, vpfit_bibtex, VpfitBridgeStatus, VpfitComponentInput,
    VpfitExternalToolStatus, VpfitIonSpec, VpfitIonSpectrumResult, VpfitObservedIon,
    VpfitPresetSpec, VpfitRequest, VpfitResolvedComponent, VpfitResult, VpfitTieGroup,
    VpfitTransitionSpec, MAX_VPFIT_COMPONENTS, MAX_VPFIT_IONS, MAX_VPFIT_OBSERVED_PIXELS,
    MAX_VPFIT_TIE_GROUPS,
};

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
