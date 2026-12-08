"""Unit tests for cgs_client.galaxy_cosmic_recombination."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.galaxy_cosmic_recombination import (
    PLANCK18_OMEGA_B_H2,
    PLANCK18_OMEGA_M_H2,
    PLANCK18_T_CMB0_K,
    SPEED_OF_LIGHT_KM_S,
    STANDARD_N_EFF,
    RecombinationCosmology,
    RecombinationSummary,
    acoustic_multipole_la,
    acoustic_scale_theta_star_rad,
    baryon_photon_momentum_ratio_rb,
    baryon_photon_sound_speed_c,
    baryon_to_photon_ratio_eta,
    cmb_photon_number_density_m3,
    comoving_sound_horizon_mpc,
    hu_sugiyama95_z_drag,
    hu_sugiyama95_z_star,
    matter_radiation_equality_redshift,
    photon_density_parameter_omega_gamma_h2,
    radiation_density_parameter_omega_r_h2,
    recombination_summary,
)


class TestPhotonAndBaryonDensities:
    """Tests for CMB photon density, radiation density, and eta_B."""

    def test_cmb_photon_number_density_planck18(self) -> None:
        n_gamma0 = cmb_photon_number_density_m3(PLANCK18_T_CMB0_K)
        # Canonical value: ~4.107e8 m^-3 (410.7 cm^-3) at T0 = 2.72548 K
        assert n_gamma0 == pytest.approx(4.1072e8, rel=1e-3)

    def test_baryon_to_photon_ratio_planck18(self) -> None:
        eta_b = baryon_to_photon_ratio_eta(
            PLANCK18_OMEGA_B_H2,
            t_cmb0_k=PLANCK18_T_CMB0_K,
        )
        assert eta_b == pytest.approx(6.13e-10, rel=5e-3)

    def test_baryon_to_photon_ratio_exact_scaling(self) -> None:
        eta_base = baryon_to_photon_ratio_eta(0.022, t_cmb0_k=2.725)
        eta_double_b = baryon_to_photon_ratio_eta(0.044, t_cmb0_k=2.725)
        eta_double_t = baryon_to_photon_ratio_eta(0.022, t_cmb0_k=5.45)
        assert eta_double_b == pytest.approx(2.0 * eta_base, rel=1e-12)
        assert eta_double_t == pytest.approx(eta_base / 8.0, rel=1e-12)

    def test_photon_and_radiation_density_parameters(self) -> None:
        og_h2 = photon_density_parameter_omega_gamma_h2(PLANCK18_T_CMB0_K)
        or_h2 = radiation_density_parameter_omega_r_h2(
            PLANCK18_T_CMB0_K,
            n_eff=STANDARD_N_EFF,
        )
        assert og_h2 == pytest.approx(2.473e-5, rel=1e-3)
        assert or_h2 == pytest.approx(4.182e-5, rel=1e-3)
        # Zero neutrinos recovers pure photon density
        assert radiation_density_parameter_omega_r_h2(
            PLANCK18_T_CMB0_K,
            n_eff=0.0,
        ) == pytest.approx(og_h2, rel=1e-15)
        # T^4 scaling of Omega_gamma h^2
        og_double_t = photon_density_parameter_omega_gamma_h2(2.0 * PLANCK18_T_CMB0_K)
        assert og_double_t == pytest.approx(16.0 * og_h2, rel=1e-12)

    def test_matter_radiation_equality_planck18(self) -> None:
        z_eq = matter_radiation_equality_redshift(
            PLANCK18_OMEGA_M_H2,
            t_cmb0_k=PLANCK18_T_CMB0_K,
            n_eff=STANDARD_N_EFF,
        )
        assert z_eq == pytest.approx(3403.7, rel=2e-3)


class TestBaryonPhotonFluidAcoustics:
    """Tests for R_b(z) and sound speed c_s(z) / c."""

    def test_momentum_ratio_rb_at_recombination(self) -> None:
        rb_1090 = baryon_photon_momentum_ratio_rb(
            1090.0,
            omega_b_h2=PLANCK18_OMEGA_B_H2,
            t_cmb0_k=PLANCK18_T_CMB0_K,
        )
        assert rb_1090 == pytest.approx(0.6232, rel=2e-3)

    def test_momentum_ratio_rb_scaling(self) -> None:
        rb_z0 = baryon_photon_momentum_ratio_rb(0.0)
        rb_z999 = baryon_photon_momentum_ratio_rb(999.0)
        assert rb_z999 == pytest.approx(rb_z0 / 1000.0, rel=1e-12)

    def test_sound_speed_recombination_and_radiation_limit(self) -> None:
        cs_1090 = baryon_photon_sound_speed_c(
            1090.0,
            omega_b_h2=PLANCK18_OMEGA_B_H2,
            t_cmb0_k=PLANCK18_T_CMB0_K,
        )
        assert cs_1090 == pytest.approx(0.4533, rel=2e-3)

        # Ultra-high redshift approaches exact relativistic limit 1 / sqrt(3)
        cs_rad = baryon_photon_sound_speed_c(1.0e9)
        assert cs_rad == pytest.approx(1.0 / math.sqrt(3.0), rel=1e-6)
        assert cs_rad < 1.0 / math.sqrt(3.0)

    def test_sound_speed_monotonicity(self) -> None:
        # Higher z -> lower R_b -> higher c_s / c
        redshifts = [0.0, 100.0, 1090.0, 3400.0, 1.0e5]
        speeds = [baryon_photon_sound_speed_c(z) for z in redshifts]
        assert all(s1 < s2 for s1, s2 in zip(speeds, speeds[1:]))

        # Higher Omega_b h^2 -> heavier baryon loading -> lower c_s / c
        cs_low_b = baryon_photon_sound_speed_c(1090.0, omega_b_h2=0.015)
        cs_high_b = baryon_photon_sound_speed_c(1090.0, omega_b_h2=0.030)
        assert cs_high_b < cs_low_b


class TestRecombinationAndDragRedshifts:
    """Tests for Hu & Sugiyama (1996) z_* and Eisenstein & Hu (1998) z_d."""

    def test_hu_sugiyama_z_star_planck18(self) -> None:
        z_star = hu_sugiyama95_z_star(PLANCK18_OMEGA_M_H2, PLANCK18_OMEGA_B_H2)
        # Exact Hu & Sugiyama (1996) Eq. E1 value is ~1091.78 (within 0.2% of Planck 1089.9)
        assert z_star == pytest.approx(1091.78, rel=5e-4)
        assert abs(z_star - 1089.92) / 1089.92 < 2.5e-3

    def test_eisenstein_hu_z_drag_planck18(self) -> None:
        z_drag = hu_sugiyama95_z_drag(PLANCK18_OMEGA_M_H2, PLANCK18_OMEGA_B_H2)
        # Exact Eisenstein & Hu (1998) Eq. 4 value is ~1020.78
        assert z_drag == pytest.approx(1020.78, rel=5e-4)

    @pytest.mark.parametrize(
        ("omega_m_h2", "omega_b_h2"),
        [
            (0.12, 0.020),
            (0.1424, 0.02242),
            (0.16, 0.025),
            (0.20, 0.030),
        ],
    )
    def test_z_drag_strictly_less_than_z_star(
        self,
        omega_m_h2: float,
        omega_b_h2: float,
    ) -> None:
        z_star = hu_sugiyama95_z_star(omega_m_h2, omega_b_h2)
        z_drag = hu_sugiyama95_z_drag(omega_m_h2, omega_b_h2)
        assert 900.0 < z_drag < z_star < 1200.0

    def test_pure_baryon_boundary_allowed(self) -> None:
        z_star = hu_sugiyama95_z_star(0.05, 0.05)
        z_drag = hu_sugiyama95_z_drag(0.05, 0.05)
        assert math.isfinite(z_star) and z_star > 0.0
        assert math.isfinite(z_drag) and z_drag > 0.0


class TestSoundHorizonAndAcousticScale:
    """Tests for analytical r_s(z), theta_*, and l_A."""

    def test_sound_horizon_planck18_epochs(self) -> None:
        # At Planck 2018 Recfast redshifts z_* = 1089.92, z_d = 1059.94:
        # Planck 2018 reports r_s(z_*) = 144.43 +/- 0.26 Mpc, r_s(z_d) = 147.09 +/- 0.26 Mpc.
        rs_star = comoving_sound_horizon_mpc(1089.92)
        rs_drag = comoving_sound_horizon_mpc(1059.94)
        assert rs_star == pytest.approx(144.41, rel=5e-4)
        assert rs_drag == pytest.approx(147.07, rel=5e-4)
        assert rs_drag > rs_star

    def test_sound_horizon_matches_simpson_quadrature(self) -> None:
        # Independent numerical check of:
        # r_s(z) = (c / H100) * integral_0^{1/(1+z)} c_s(a)/c / sqrt(Omega_r h^2 + Omega_m h^2 * a) da
        z_eval = 1090.0
        a_max = 1.0 / (1.0 + z_eval)
        om = PLANCK18_OMEGA_M_H2
        ob = PLANCK18_OMEGA_B_H2
        or_h2 = radiation_density_parameter_omega_r_h2(
            PLANCK18_T_CMB0_K,
            n_eff=STANDARD_N_EFF,
        )
        og_h2 = photon_density_parameter_omega_gamma_h2(PLANCK18_T_CMB0_K)
        r0 = (3.0 * ob) / (4.0 * og_h2)

        def integrand(a: float) -> float:
            cs_c = 1.0 / math.sqrt(3.0 * (1.0 + r0 * a))
            return cs_c / math.sqrt(or_h2 + om * a)

        n_steps = 2000
        h_step = a_max / n_steps
        total = integrand(0.0) + integrand(a_max)
        for i in range(1, n_steps):
            weight = 4.0 if i % 2 == 1 else 2.0
            total += weight * integrand(i * h_step)
        rs_num = (SPEED_OF_LIGHT_KM_S / 100.0) * (h_step / 3.0) * total

        rs_analytic = comoving_sound_horizon_mpc(z_eval)
        assert rs_analytic == pytest.approx(rs_num, rel=1e-10)

    def test_sound_horizon_extreme_high_redshift_stability(self) -> None:
        # At z = 1e12 (deep radiation era), r_s(z) ~ c / (sqrt(3) * H100 * sqrt(Omega_r h^2) * (1 + z))
        z_hi = 1.0e12
        or_h2 = radiation_density_parameter_omega_r_h2()
        rs_asymp = (SPEED_OF_LIGHT_KM_S / 100.0) / (
            math.sqrt(3.0 * or_h2) * (1.0 + z_hi)
        )
        rs_val = comoving_sound_horizon_mpc(z_hi)
        assert rs_val > 0.0
        assert rs_val == pytest.approx(rs_asymp, rel=1e-6)

    def test_sound_horizon_monotonicity(self) -> None:
        # Larger redshift -> smaller sound horizon
        assert comoving_sound_horizon_mpc(2000.0) < comoving_sound_horizon_mpc(1090.0)
        # Larger Omega_m h^2 -> faster expansion -> smaller sound horizon
        assert comoving_sound_horizon_mpc(1090.0, omega_m_h2=0.16) < comoving_sound_horizon_mpc(
            1090.0,
            omega_m_h2=0.12,
        )
        # Larger Omega_b h^2 -> slower sound speed -> smaller sound horizon
        assert comoving_sound_horizon_mpc(1090.0, omega_b_h2=0.030) < comoving_sound_horizon_mpc(
            1090.0,
            omega_b_h2=0.015,
        )
        # Larger N_eff -> larger radiation density -> smaller sound horizon
        assert comoving_sound_horizon_mpc(1090.0, n_eff=4.0) < comoving_sound_horizon_mpc(
            1090.0,
            n_eff=2.0,
        )

    def test_acoustic_scale_and_multipole_planck18(self) -> None:
        theta_star = acoustic_scale_theta_star_rad(144.4, 13872.0)
        l_a = acoustic_multipole_la(144.4, 13872.0)
        assert 100.0 * theta_star == pytest.approx(1.040946, rel=1e-5)
        assert l_a == pytest.approx(301.8018, rel=1e-5)
        assert l_a * theta_star == pytest.approx(math.pi, rel=1e-15)


class TestDataclassesAndSummary:
    """Tests for RecombinationCosmology and RecombinationSummary."""

    def test_cosmology_frozen_and_consistent(self) -> None:
        cosmo = RecombinationCosmology()
        with pytest.raises(FrozenInstanceError):
            cosmo.omega_b_h2 = 0.025  # type: ignore[misc]

        assert cosmo.eta_b() == baryon_to_photon_ratio_eta()
        assert cosmo.n_gamma0_m3() == cmb_photon_number_density_m3()
        assert cosmo.omega_gamma_h2() == photon_density_parameter_omega_gamma_h2()
        assert cosmo.omega_r_h2() == radiation_density_parameter_omega_r_h2()
        assert cosmo.z_eq() == matter_radiation_equality_redshift()
        assert cosmo.z_star() == hu_sugiyama95_z_star()
        assert cosmo.z_drag() == hu_sugiyama95_z_drag()
        assert cosmo.momentum_ratio_rb(1090.0) == baryon_photon_momentum_ratio_rb(1090.0)
        assert cosmo.sound_speed_c(1090.0) == baryon_photon_sound_speed_c(1090.0)
        assert cosmo.sound_horizon_mpc(1090.0) == comoving_sound_horizon_mpc(1090.0)

        as_dict = cosmo.to_dict()
        assert set(as_dict.keys()) == {"omega_m_h2", "omega_b_h2", "t_cmb0_k", "n_eff"}

    def test_summary_without_and_with_dm(self) -> None:
        summary_no_dm = recombination_summary()
        assert isinstance(summary_no_dm, RecombinationSummary)
        assert summary_no_dm.d_m_zstar_mpc is None
        assert summary_no_dm.theta_star_rad is None
        assert summary_no_dm.hundred_theta_star is None
        assert summary_no_dm.acoustic_multipole_la is None

        cosmo = RecombinationCosmology()
        summary_with_dm = cosmo.summary(d_m_zstar_mpc=13872.0)
        assert summary_with_dm.d_m_zstar_mpc == pytest.approx(13872.0)
        assert summary_with_dm.theta_star_rad is not None
        assert summary_with_dm.hundred_theta_star is not None
        assert summary_with_dm.acoustic_multipole_la is not None
        assert summary_with_dm.hundred_theta_star == pytest.approx(
            100.0 * summary_with_dm.theta_star_rad,
            rel=1e-15,
        )
        assert summary_with_dm.acoustic_multipole_la == pytest.approx(
            math.pi / summary_with_dm.theta_star_rad,
            rel=1e-15,
        )
        assert summary_with_dm.r_s_zdrag_mpc > summary_with_dm.r_s_zstar_mpc
        assert summary_with_dm.c_s_over_c_zstar > summary_with_dm.c_s_over_c_zdrag

        with pytest.raises(FrozenInstanceError):
            summary_with_dm.z_star = 1000.0  # type: ignore[misc]

        d = summary_with_dm.to_dict()
        assert d["z_star"] == summary_with_dm.z_star
        assert d["acoustic_multipole_la"] == summary_with_dm.acoustic_multipole_la


class TestInputValidation:
    """Strict input validation across all public functions and dataclasses."""

    @pytest.mark.parametrize(
        "bad_val",
        [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "0.02"],
    )
    def test_positive_inputs_rejected(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            cmb_photon_number_density_m3(bad_val)
        with pytest.raises(ValueError):
            photon_density_parameter_omega_gamma_h2(bad_val)
        with pytest.raises(ValueError):
            baryon_to_photon_ratio_eta(bad_val)
        with pytest.raises(ValueError):
            baryon_to_photon_ratio_eta(PLANCK18_OMEGA_B_H2, t_cmb0_k=bad_val)
        with pytest.raises(ValueError):
            baryon_photon_momentum_ratio_rb(1090.0, omega_b_h2=bad_val)
        with pytest.raises(ValueError):
            baryon_photon_sound_speed_c(1090.0, t_cmb0_k=bad_val)
        with pytest.raises(ValueError):
            matter_radiation_equality_redshift(bad_val)
        with pytest.raises(ValueError):
            hu_sugiyama95_z_star(bad_val, PLANCK18_OMEGA_B_H2)
        with pytest.raises(ValueError):
            hu_sugiyama95_z_star(PLANCK18_OMEGA_M_H2, bad_val)
        with pytest.raises(ValueError):
            hu_sugiyama95_z_drag(bad_val, PLANCK18_OMEGA_B_H2)
        with pytest.raises(ValueError):
            hu_sugiyama95_z_drag(PLANCK18_OMEGA_M_H2, bad_val)
        with pytest.raises(ValueError):
            acoustic_scale_theta_star_rad(bad_val, 13872.0)
        with pytest.raises(ValueError):
            acoustic_scale_theta_star_rad(144.4, bad_val)
        with pytest.raises(ValueError):
            acoustic_multipole_la(bad_val, 13872.0)
        with pytest.raises(ValueError):
            acoustic_multipole_la(144.4, bad_val)
        with pytest.raises(ValueError):
            recombination_summary(d_m_zstar_mpc=bad_val)

    @pytest.mark.parametrize(
        "bad_nonneg",
        [-0.01, -100.0, math.nan, math.inf, -math.inf, True, False, "1090"],
    )
    def test_non_negative_inputs_rejected(self, bad_nonneg: Any) -> None:
        with pytest.raises(ValueError):
            baryon_photon_momentum_ratio_rb(bad_nonneg)
        with pytest.raises(ValueError):
            baryon_photon_sound_speed_c(bad_nonneg)
        with pytest.raises(ValueError):
            comoving_sound_horizon_mpc(bad_nonneg)
        with pytest.raises(ValueError):
            radiation_density_parameter_omega_r_h2(n_eff=bad_nonneg)
        with pytest.raises(ValueError):
            RecombinationCosmology(n_eff=bad_nonneg)

    def test_baryon_exceeding_total_matter_rejected(self) -> None:
        with pytest.raises(ValueError, match="cannot exceed"):
            hu_sugiyama95_z_star(0.02, 0.03)
        with pytest.raises(ValueError, match="cannot exceed"):
            hu_sugiyama95_z_drag(0.02, 0.03)
        with pytest.raises(ValueError, match="cannot exceed"):
            comoving_sound_horizon_mpc(1090.0, omega_m_h2=0.02, omega_b_h2=0.03)
        with pytest.raises(ValueError, match="cannot exceed"):
            RecombinationCosmology(omega_m_h2=0.02, omega_b_h2=0.03)
        with pytest.raises(ValueError, match="cannot exceed"):
            recombination_summary(omega_m_h2=0.02, omega_b_h2=0.03)
