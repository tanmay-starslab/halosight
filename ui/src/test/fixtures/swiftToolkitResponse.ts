/** Shared SWIFT toolkit /run response fixture for mounted modal tests. */
export function makeMockSwiftResponse(overrides: Record<string, unknown> = {}) {
  const nx = 36;
  const ny = 32;
  const grid = new Array(nx * ny).fill(1 / (nx * ny));
  return {
    engine_mode: 'analytical_preview',
    preset: 'flamingo_l1_m8',
    preset_label: 'FLAMINGO L1_m8 Fiducial',
    hydro_scheme: 'SPHENIX SPH (Thermal AGN)',
    agn_mode: 'thermal',
    agn_mode_label: 'Thermal Stochastic',
    redshift: 0.0,
    log_m500c_msun: 14.5,
    box_size_cmpc: 1000.0,
    log_mgas_msun: 8.13,
    snapshot_id: 'flamingo_L1_m8_0077',
    catalog_id: 'soap_L1_m8_0077',
    kpi: {
      r500c_kpc: 1180.0,
      t500c_kev: 5.1,
      target_f_gas_500c: 0.125,
      target_f_star_500c: 0.014,
      target_f_baryon_500c: 0.139,
      cosmic_f_baryon: 0.1588,
      baryon_retention_pct: 87.5,
      sfrd_at_z: 0.015,
      sfrd_peak_z: 2.0,
      log_rho_star_z0_msun_cmpc3: 8.45,
      gsmf_mstar_knee_log10: 10.74,
      agn_jet_velocity_kms: 0.0,
      n_gas_particles_r500c: 293000.0,
      gsmf_completeness_log10: 10.13,
      box_volume_cmpc3: 1.0e9,
    },
    baryon_fraction_curve: [
      { log_m500c_msun: 11.5, f_gas: 0.02, f_star: 0.01, f_baryon: 0.03, f_gas_obs_fiducial: 0.02, f_baryon_cosmic_ratio: 0.19 },
      { log_m500c_msun: 14.5, f_gas: 0.125, f_star: 0.014, f_baryon: 0.139, f_gas_obs_fiducial: 0.12, f_baryon_cosmic_ratio: 0.88 },
    ],
    radial_baryon_profile: [
      { r_over_r500c: 0.1, f_gas_cum: 0.03, f_star_cum: 0.02, f_baryon_cum: 0.05 },
      { r_over_r500c: 1.0, f_gas_cum: 0.125, f_star_cum: 0.014, f_baryon_cum: 0.139 },
    ],
    gsmf: [
      { log_mstar_msun: 8.5, log_phi_model: -1.8, log_phi_obs: -1.8 },
      { log_mstar_msun: 11.5, log_phi_model: -4.2, log_phi_obs: -4.2 },
    ],
    sfrd_history: [
      { redshift: 0.0, sfrd_model: 0.015, sfrd_md14: 0.015 },
      { redshift: 2.0, sfrd_model: 0.12, sfrd_md14: 0.12 },
    ],
    phase_diagram: {
      nx,
      ny,
      log_nh_min: -7.0,
      log_nh_max: 3.0,
      log_t_min: 1.5,
      log_t_max: 9.0,
      mass_fraction_grid: grid,
      max_cell_fraction: 1 / (nx * ny),
      breakdown: {
        igm_frac: 0.35,
        whim_icm_frac: 0.34,
        cool_ism_frac: 0.13,
        sf_eos_frac: 0.09,
        feedback_hot_frac: 0.09,
      },
    },
    run_swiftsimio_py: 'import swiftsimio as sw\nSNAPSHOT_PATH = "flamingo_L1_m8_0077.hdf5"\nprint(SNAPSHOT_PATH)\n',
    swift_params_yml: 'MetaData:\n  run_name: flamingo_L1_m8_0077\nSimulationBox:\n  box_size_cMpc: 1000.00\n',
    bibtex: '@article{Schaller2024SWIFT}',
    ...overrides,
  };
}
