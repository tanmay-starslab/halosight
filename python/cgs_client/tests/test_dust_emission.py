"""Unit tests for cgs_client.dust_emission."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client import blackbody_sed
from cgs_client.dust_emission import (
    C_CM_S,
    CM_TO_UM,
    DEFAULT_DUST_BETA,
    DEFAULT_KAPPA0_CM2_G,
    DEFAULT_NU0_GHZ,
    DEFAULT_T_CMB0_K,
    GHZ_TO_HZ,
    H_PLANCK_ERG_S,
    KB_ERG_K,
    MJY_TO_CGS,
    MPC_CM,
    MSUN_G,
    DustEmissionSummary,
    DustOpacityModel,
    cmb_heated_dust_temp_k,
    dust_mass_from_submm_flux_msun,
    dust_opacity_cm2_g,
    modified_blackbody_flux_mjy,
    modified_blackbody_peak_wavelength_um,
    planck_b_nu_cgs,
    summarize_dust_emission,
)


class TestPlanckBNu:
    """Tests for overflow-safe Planck spectral radiance B_nu(T)."""

    def test_matches_blackbody_sed_across_grid(self) -> None:
        freqs_hz = [1.0e8, 1.0e11, 3.527e11, 1.0e12, 3.0e13, 5.0e14]
        temps_k = [2.7255, 20.0, 50.0, 5800.0]
        for freq in freqs_hz:
            for temp in temps_k:
                val = planck_b_nu_cgs(freq, temp)
                ref = blackbody_sed.planck_b_nu_cgs(freq, temp)
                assert val == pytest.approx(ref, rel=1.0e-13, abs=0.0)

    def test_rayleigh_jeans_limit_and_small_x_guard(self) -> None:
        # Very low frequency where x = h nu / (k_B T) < 1e-12
        freq_hz = 1.0e-2
        temp_k = 1.0e3
        x = (H_PLANCK_ERG_S * freq_hz) / (KB_ERG_K * temp_k)
        assert x < 1.0e-12
        rj = (2.0 * freq_hz * freq_hz * KB_ERG_K * temp_k) / (C_CM_S * C_CM_S)
        assert planck_b_nu_cgs(freq_hz, temp_k) == pytest.approx(rj, rel=1.0e-11)

    def test_wien_underflow_returns_zero_cleanly(self) -> None:
        # x > 700 must return 0.0 without OverflowError
        assert planck_b_nu_cgs(1.0e17, 10.0) == 0.0
        assert planck_b_nu_cgs(1.0e25, 2.7255) == 0.0

    def test_monotonic_in_temperature(self) -> None:
        freq_hz = 352.7e9
        b1 = planck_b_nu_cgs(freq_hz, 10.0)
        b2 = planck_b_nu_cgs(freq_hz, 30.0)
        b3 = planck_b_nu_cgs(freq_hz, 100.0)
        assert 0.0 < b1 < b2 < b3

    def test_stefan_boltzmann_integral(self) -> None:
        # Integral of B_nu(T) dnu from 0 to inf equals sigma_SB * T^4 / pi
        temp_k = 35.0
        n_steps = 4000
        nu_max = 30.0 * (KB_ERG_K * temp_k / H_PLANCK_ERG_S)
        dnu = nu_max / n_steps
        integral = sum(planck_b_nu_cgs((i + 0.5) * dnu, temp_k) * dnu for i in range(n_steps))
        expected = (blackbody_sed.SIGMA_SB_CGS * math.pow(temp_k, 4.0)) / math.pi
        assert integral == pytest.approx(expected, rel=1.0e-5)


class TestDustOpacity:
    """Tests for power-law dust opacity kappa_nu and DustOpacityModel."""

    def test_reference_frequency_returns_kappa0(self) -> None:
        nu0_hz = DEFAULT_NU0_GHZ * GHZ_TO_HZ
        assert dust_opacity_cm2_g(nu0_hz) == pytest.approx(DEFAULT_KAPPA0_CM2_G, rel=1.0e-15)

    def test_power_law_scaling(self) -> None:
        nu1 = 200.0e9
        nu2 = 400.0e9
        beta = 1.8
        k1 = dust_opacity_cm2_g(nu1, beta=beta)
        k2 = dust_opacity_cm2_g(nu2, beta=beta)
        assert k2 / k1 == pytest.approx(math.pow(2.0, beta), rel=1.0e-14)

    def test_beta_zero_is_constant(self) -> None:
        assert dust_opacity_cm2_g(100.0e9, kappa0_cm2_g=1.25, beta=0.0) == 1.25
        assert dust_opacity_cm2_g(900.0e9, kappa0_cm2_g=1.25, beta=0.0) == 1.25

    def test_opacity_model_dataclass(self) -> None:
        default_model = DustOpacityModel()
        assert default_model.kappa0_cm2_g == DEFAULT_KAPPA0_CM2_G
        assert default_model.nu0_ghz == DEFAULT_NU0_GHZ
        assert default_model.beta == DEFAULT_DUST_BETA

        model = DustOpacityModel(kappa0_cm2_g=0.85, nu0_ghz=350.0, beta=2.0)
        freq_hz = 700.0e9
        assert model.opacity_cm2_g(freq_hz) == pytest.approx(0.85 * 4.0, rel=1.0e-15)
        with pytest.raises(FrozenInstanceError):
            model.beta = 1.5  # type: ignore[misc]


class TestModifiedBlackbodyFluxAndMass:
    """Tests for optically thin MBB flux density and dust mass inversion."""

    @pytest.mark.parametrize("redshift", [0.0, 0.5, 2.0, 6.0, 10.0])
    @pytest.mark.parametrize("include_cmb_contrast", [True, False])
    def test_exact_round_trip_flux_and_mass(
        self, redshift: float, include_cmb_contrast: bool
    ) -> None:
        m_dust_in = 3.5e8
        freq_obs_ghz = 250.0
        # Ensure T_d > T_CMB(z) even at z = 10 (T_CMB(10) ~ 30 K)
        temp_dust_k = 45.0
        d_l_mpc = 5.0e4 if redshift > 0.0 else 100.0

        flux_mjy = modified_blackbody_flux_mjy(
            freq_obs_ghz,
            m_dust_in,
            temp_dust_k,
            d_l_mpc,
            redshift=redshift,
            beta=1.8,
            include_cmb_contrast=include_cmb_contrast,
        )
        assert flux_mjy > 0.0

        m_dust_out = dust_mass_from_submm_flux_msun(
            flux_mjy,
            freq_obs_ghz,
            temp_dust_k,
            d_l_mpc,
            redshift=redshift,
            beta=1.8,
            include_cmb_contrast=include_cmb_contrast,
        )
        assert m_dust_out == pytest.approx(m_dust_in, rel=1.0e-14)

    def test_z0_direct_formula_benchmark(self) -> None:
        freq_obs_ghz = DEFAULT_NU0_GHZ
        m_dust = 1.0e8
        temp_dust_k = 25.0
        d_l_mpc = 100.0

        flux_mjy = modified_blackbody_flux_mjy(
            freq_obs_ghz,
            m_dust,
            temp_dust_k,
            d_l_mpc,
            redshift=0.0,
            include_cmb_contrast=False,
        )
        b_nu = planck_b_nu_cgs(freq_obs_ghz * GHZ_TO_HZ, temp_dust_k)
        expected_cgs = (m_dust * MSUN_G * DEFAULT_KAPPA0_CM2_G * b_nu) / ((d_l_mpc * MPC_CM) ** 2)
        expected_mjy = expected_cgs / MJY_TO_CGS
        assert flux_mjy == pytest.approx(expected_mjy, rel=1.0e-14)

    def test_linearity_in_mass_and_inverse_square_distance(self) -> None:
        s1 = modified_blackbody_flux_mjy(350.0, 1.0e8, 30.0, 500.0, redshift=1.0)
        s2 = modified_blackbody_flux_mjy(350.0, 2.5e8, 30.0, 500.0, redshift=1.0)
        s3 = modified_blackbody_flux_mjy(350.0, 1.0e8, 30.0, 1000.0, redshift=1.0)
        assert s2 == pytest.approx(2.5 * s1, rel=1.0e-14)
        assert s3 == pytest.approx(0.25 * s1, rel=1.0e-14)

    def test_high_z_cmb_contrast_suppression_and_equilibrium_zero(self) -> None:
        z = 6.0
        t_cmb_z = DEFAULT_T_CMB0_K * (1.0 + z)
        # Dust at T_d = 25 K at z = 6 has strong CMB contrast suppression
        s_with_cmb = modified_blackbody_flux_mjy(
            230.0, 1.0e8, 25.0, 5.9e4, redshift=z, include_cmb_contrast=True
        )
        s_no_cmb = modified_blackbody_flux_mjy(
            230.0, 1.0e8, 25.0, 5.9e4, redshift=z, include_cmb_contrast=False
        )
        assert 0.0 < s_with_cmb < s_no_cmb

        # Dust in thermal equilibrium with the CMB (T_d == T_CMB(z)) has zero contrast
        s_eq = modified_blackbody_flux_mjy(
            230.0, 1.0e8, t_cmb_z, 5.9e4, redshift=z, include_cmb_contrast=True
        )
        assert s_eq == 0.0

    def test_mass_inversion_rejects_td_le_tcmb(self) -> None:
        z = 6.0
        t_cmb_z = DEFAULT_T_CMB0_K * (1.0 + z)
        with pytest.raises(ValueError, match="must exceed T_CMB"):
            dust_mass_from_submm_flux_msun(
                1.0, 230.0, t_cmb_z, 5.9e4, redshift=z, include_cmb_contrast=True
            )
        with pytest.raises(ValueError, match="must exceed T_CMB"):
            dust_mass_from_submm_flux_msun(
                1.0, 230.0, t_cmb_z - 1.0, 5.9e4, redshift=z, include_cmb_contrast=True
            )

    def test_mass_inversion_rejects_wien_underflow(self) -> None:
        with pytest.raises(ValueError, match="underflowed to zero"):
            dust_mass_from_submm_flux_msun(
                1.0, 1.0e8, 10.0, 100.0, redshift=0.0, include_cmb_contrast=False
            )


class TestCMBHeatedDustTemp:
    """Tests for da Cunha et al. (2013, Eq. 12) CMB dust heating."""

    def test_exact_z0_identity(self) -> None:
        for t0 in [2.7255, 18.0, 35.0, 100.0]:
            assert cmb_heated_dust_temp_k(t0, 0.0) == t0

    def test_thermodynamic_cmb_floor(self) -> None:
        for z in [0.0, 0.1, 2.0, 6.0, 15.0, 50.0]:
            t_cmb_z = DEFAULT_T_CMB0_K * (1.0 + z)
            # Dust starting at T_CMB,0 tracks T_CMB(z) exactly
            t_min = cmb_heated_dust_temp_k(DEFAULT_T_CMB0_K, z)
            assert t_min == pytest.approx(t_cmb_z, rel=1.0e-14)
            assert t_min >= t_cmb_z * (1.0 - 1.0e-15)
            # Warmer dust always exceeds T_CMB(z)
            t_warm = cmb_heated_dust_temp_k(20.0, z)
            assert t_warm >= t_cmb_z

    def test_dacunha13_benchmark(self) -> None:
        # Direct analytic evaluation for T_d0 = 18 K, beta = 2.0, z = 6
        t0 = 18.0
        beta = 2.0
        z = 6.0
        p = 4.0 + beta
        expected = math.pow(
            math.pow(t0, p) + math.pow(DEFAULT_T_CMB0_K, p) * (math.pow(1.0 + z, p) - 1.0),
            1.0 / p,
        )
        got = cmb_heated_dust_temp_k(t0, z, beta=beta)
        assert got == pytest.approx(expected, rel=1.0e-14)

    def test_overflow_and_cancellation_stability(self) -> None:
        # Huge redshift & beta would overflow naive (1+z)^(4+beta)
        z_huge = 1.0e10
        t_huge = cmb_heated_dust_temp_k(25.0, z_huge, beta=500.0)
        assert math.isfinite(t_huge)
        assert t_huge == pytest.approx(DEFAULT_T_CMB0_K * (1.0 + z_huge), rel=1.0e-12)

        # Tiny redshift avoids cancellation
        t_tiny = cmb_heated_dust_temp_k(20.0, 1.0e-14, beta=1.8)
        assert math.isfinite(t_tiny)
        assert t_tiny >= 20.0

    def test_rejects_t0_below_tcmb0(self) -> None:
        with pytest.raises(ValueError, match="must be >= t_cmb0_k"):
            cmb_heated_dust_temp_k(2.0, 3.0)


class TestModifiedBlackbodyPeakWavelength:
    """Tests for exact F_nu MBB peak wavelength."""

    def test_beta_zero_reproduces_exact_wien_fnu_peak(self) -> None:
        # Exact root of x * exp(x) / (exp(x) - 1) = 3 is 2.8214393721220787
        x_wien_fnu = 2.821_439_372_122_078_7
        temp_k = 30.0
        lam_um = modified_blackbody_peak_wavelength_um(temp_k, beta=0.0)
        x_from_lam = (H_PLANCK_ERG_S * C_CM_S * CM_TO_UM) / (lam_um * KB_ERG_K * temp_k)
        assert x_from_lam == pytest.approx(x_wien_fnu, rel=1.0e-14)

    @pytest.mark.parametrize("beta", [0.0, 1.0, 1.5, 1.8, 2.0, 2.5])
    def test_numerical_maximum_of_fnu(self, beta: float) -> None:
        temp_k = 35.0
        lam_peak_um = modified_blackbody_peak_wavelength_um(temp_k, beta=beta)
        nu_peak_hz = (C_CM_S * CM_TO_UM) / lam_peak_um

        def f_nu(nu_hz: float) -> float:
            return math.pow(nu_hz, beta) * planck_b_nu_cgs(nu_hz, temp_k)

        f_peak = f_nu(nu_peak_hz)
        assert f_peak > f_nu(nu_peak_hz * (1.0 - 1.0e-5))
        assert f_peak > f_nu(nu_peak_hz * (1.0 + 1.0e-5))

    def test_inverse_temperature_scaling_and_beta_monotonicity(self) -> None:
        lam_20 = modified_blackbody_peak_wavelength_um(20.0, beta=1.8)
        lam_40 = modified_blackbody_peak_wavelength_um(40.0, beta=1.8)
        assert lam_20 == pytest.approx(2.0 * lam_40, rel=1.0e-14)

        lam_b0 = modified_blackbody_peak_wavelength_um(30.0, beta=0.0)
        lam_b1 = modified_blackbody_peak_wavelength_um(30.0, beta=1.0)
        lam_b2 = modified_blackbody_peak_wavelength_um(30.0, beta=2.0)
        assert lam_b0 > lam_b1 > lam_b2 > 0.0

    def test_large_beta_stability(self) -> None:
        lam_um = modified_blackbody_peak_wavelength_um(30.0, beta=1000.0)
        expected = (H_PLANCK_ERG_S * C_CM_S * CM_TO_UM) / (1003.0 * KB_ERG_K * 30.0)
        assert lam_um == pytest.approx(expected, rel=1.0e-14)


class TestSummarizeDustEmission:
    """Tests for DustEmissionSummary and summarize_dust_emission."""

    def test_summary_consistency_and_immutability(self) -> None:
        model = DustOpacityModel(kappa0_cm2_g=0.77, nu0_ghz=352.7, beta=1.8)
        summary = summarize_dust_emission(
            240.0,
            2.0e8,
            35.0,
            4.5e4,
            redshift=5.0,
            opacity_model=model,
            include_cmb_contrast=True,
        )
        assert isinstance(summary, DustEmissionSummary)
        assert summary.freq_rest_ghz == pytest.approx(240.0 * 6.0, rel=1.0e-15)
        assert summary.temp_cmb_k == pytest.approx(DEFAULT_T_CMB0_K * 6.0, rel=1.0e-15)
        assert summary.peak_wavelength_obs_um == pytest.approx(
            summary.peak_wavelength_rest_um * 6.0, rel=1.0e-15
        )
        assert 0.0 < summary.cmb_contrast_factor < 1.0
        assert summary.flux_obs_mjy == pytest.approx(
            modified_blackbody_flux_mjy(240.0, 2.0e8, 35.0, 4.5e4, redshift=5.0),
            rel=1.0e-15,
        )
        with pytest.raises(FrozenInstanceError):
            summary.redshift = 1.0  # type: ignore[misc]

    def test_summary_without_cmb_contrast(self) -> None:
        summary = summarize_dust_emission(
            350.0, 1.0e8, 30.0, 100.0, redshift=0.0, include_cmb_contrast=False
        )
        assert summary.cmb_contrast_factor == 1.0


class TestInputValidation:
    """Strict input validation: reject booleans, non-finite, and out-of-domain values."""

    @pytest.mark.parametrize("bad", [True, False, "10", None, math.nan, math.inf, -math.inf])
    def test_rejects_bad_types_and_non_finite(self, bad: object) -> None:
        with pytest.raises(ValueError):
            planck_b_nu_cgs(bad, 30.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            planck_b_nu_cgs(350.0e9, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_opacity_cm2_g(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cmb_heated_dust_temp_k(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cmb_heated_dust_temp_k(30.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            modified_blackbody_peak_wavelength_um(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            modified_blackbody_peak_wavelength_um(30.0, beta=bad)  # type: ignore[arg-type]

    def test_rejects_non_positive_and_negative_domains(self) -> None:
        with pytest.raises(ValueError):
            planck_b_nu_cgs(0.0, 30.0)
        with pytest.raises(ValueError):
            planck_b_nu_cgs(350.0e9, -5.0)
        with pytest.raises(ValueError):
            dust_opacity_cm2_g(350.0e9, beta=-0.1)
        with pytest.raises(ValueError):
            dust_opacity_cm2_g(350.0e9, kappa0_cm2_g=0.0)
        with pytest.raises(ValueError):
            dust_opacity_cm2_g(350.0e9, nu0_ghz=-1.0)
        with pytest.raises(ValueError):
            modified_blackbody_flux_mjy(350.0, 0.0, 30.0, 100.0)
        with pytest.raises(ValueError):
            modified_blackbody_flux_mjy(350.0, 1.0e8, 30.0, 0.0)
        with pytest.raises(ValueError):
            modified_blackbody_flux_mjy(350.0, 1.0e8, 30.0, 100.0, redshift=-0.01)
        with pytest.raises(ValueError):
            dust_mass_from_submm_flux_msun(0.0, 350.0, 30.0, 100.0)
        with pytest.raises(ValueError):
            cmb_heated_dust_temp_k(30.0, -0.5)
        with pytest.raises(ValueError):
            modified_blackbody_peak_wavelength_um(0.0)
        with pytest.raises(ValueError):
            DustOpacityModel(beta=-1.0)

    def test_rejects_invalid_bool_and_model_flags(self) -> None:
        with pytest.raises(ValueError, match="must be a bool"):
            modified_blackbody_flux_mjy(
                350.0, 1.0e8, 30.0, 100.0, include_cmb_contrast=1  # type: ignore[arg-type]
            )
        with pytest.raises(ValueError, match="must be a bool"):
            dust_mass_from_submm_flux_msun(
                1.0, 350.0, 30.0, 100.0, include_cmb_contrast=0  # type: ignore[arg-type]
            )
        with pytest.raises(ValueError, match="DustOpacityModel"):
            summarize_dust_emission(
                350.0, 1.0e8, 30.0, 100.0, opacity_model="default"  # type: ignore[arg-type]
            )
