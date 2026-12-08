"""Unit tests for pure-Python molecular gas tracers (CO, [C II] 158 um, [C I])."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.molecular_gas_tracers import (
    ALPHA_CO_MW_DEFAULT,
    CI10_FREQ_REST_GHZ,
    CO10_FREQ_REST_GHZ,
    DELOOZE14_CII_CALIBRATIONS,
    HELIUM_MASS_FACTOR_DEFAULT,
    M_CARBON_G,
    M_H2_G,
    SOLOMON05_L_CO_COEFF,
    X_CO_MW_DEFAULT,
    CiTracerSummary,
    CoLineSummary,
    DeLooze14Calibration,
    alpha_co_from_x_co,
    alpha_co_metallicity_scaling,
    ci_excitation_factor_q10,
    co_line_luminosity_lsun,
    co_line_luminosity_prime,
    delooze14_sfr_from_cii_msun_yr,
    evaluate_ci_tracer,
    evaluate_co_tracer,
    molecular_gas_mass_from_ci10_msun,
    molecular_gas_mass_from_co_msun,
    x_co_from_alpha_co,
)


class TestCoLuminosity:
    """Tests for Solomon & Vanden Bout (2005) CO luminosity conversions."""

    def test_co_line_luminosity_prime_z0_exact(self) -> None:
        # S dv = 10 Jy km/s, nu_obs = 115.271 GHz, D_L = 100 Mpc, z = 0
        expected = 3.25e7 * 10.0 * (115.271**-2) * (100.0**2) * (1.0**-3)
        result = co_line_luminosity_prime(10.0, 115.271, 100.0, 0.0)
        assert math.isclose(result, expected, rel_tol=1e-12)

    def test_co_line_luminosity_prime_high_z(self) -> None:
        # High-z galaxy at z = 2.5, CO(3-2) at nu_rest = 345.796 GHz -> nu_obs = 98.799 GHz
        z = 2.5
        nu_obs = 345.796 / (1.0 + z)
        d_l = 20_500.0
        s_dv = 1.5
        expected = 3.25e7 * s_dv * (nu_obs**-2) * (d_l**2) * ((1.0 + z) ** -3)
        result = co_line_luminosity_prime(s_dv, nu_obs, d_l, z)
        assert math.isclose(result, expected, rel_tol=1e-12)

    def test_co_line_luminosity_prime_scaling_laws(self) -> None:
        base = co_line_luminosity_prime(2.0, 100.0, 50.0, 1.0)
        assert math.isclose(
            co_line_luminosity_prime(6.0, 100.0, 50.0, 1.0),
            3.0 * base,
            rel_tol=1e-12,
        )
        assert math.isclose(
            co_line_luminosity_prime(2.0, 200.0, 50.0, 1.0),
            base / 4.0,
            rel_tol=1e-12,
        )
        assert math.isclose(
            co_line_luminosity_prime(2.0, 100.0, 100.0, 1.0),
            4.0 * base,
            rel_tol=1e-12,
        )
        assert math.isclose(
            co_line_luminosity_prime(2.0, 100.0, 50.0, 3.0),
            base / 8.0,
            rel_tol=1e-12,
        )

    def test_co_line_luminosity_lsun_co10_benchmark(self) -> None:
        # Solomon & Vanden Bout (2005): L_CO(1-0) ~ 4.9e-5 L'_CO at nu_rest = 115.271 GHz
        l_prime = 1.0e10
        l_co = co_line_luminosity_lsun(l_prime, 115.271)
        ratio = l_co / l_prime
        assert math.isclose(ratio, 4.9012873e-5, rel_tol=1e-5)
        assert math.isclose(ratio, 4.9e-5, rel_tol=1e-3)

    def test_solomon05_eq1_eq3_exact_consistency(self) -> None:
        # L_CO = 1.04e-3 * S_dv * nu_rest * (1 + z)^-1 * D_L^2 (Eq. 1)
        # must match co_line_luminosity_lsun(co_line_luminosity_prime(...), nu_rest)
        s_dv = 3.7
        nu_rest = CO10_FREQ_REST_GHZ
        d_l = 12_400.0
        z = 1.65
        nu_obs = nu_rest / (1.0 + z)

        l_prime = co_line_luminosity_prime(s_dv, nu_obs, d_l, z)
        l_from_prime = co_line_luminosity_lsun(l_prime, nu_rest)
        l_eq1 = SOLOMON05_L_CO_COEFF * s_dv * nu_rest * (d_l**2) / (1.0 + z)
        assert math.isclose(l_from_prime, l_eq1, rel_tol=1e-12)

    def test_co_line_luminosity_lsun_cubic_frequency_scaling(self) -> None:
        l1 = co_line_luminosity_lsun(1.0e9, 115.271)
        l2 = co_line_luminosity_lsun(1.0e9, 2.0 * 115.271)
        assert math.isclose(l2 / l1, 8.0, rel_tol=1e-12)


class TestMolecularMassAndAlphaCo:
    """Tests for molecular gas mass, alpha_CO(Z), and alpha_CO <-> X_CO."""

    def test_molecular_gas_mass_default_mw(self) -> None:
        l_prime = 2.0e9
        mass = molecular_gas_mass_from_co_msun(l_prime)
        assert math.isclose(mass, ALPHA_CO_MW_DEFAULT * l_prime, rel_tol=1e-12)

    def test_molecular_gas_mass_higher_j_line_ratio(self) -> None:
        l_prime_co32 = 1.0e9
        r_31 = 0.5
        mass = molecular_gas_mass_from_co_msun(
            l_prime_co32,
            alpha_co=0.8,
            line_ratio_r_j1=r_31,
        )
        assert math.isclose(mass, 0.8 * (1.0e9 / 0.5), rel_tol=1e-12)

    def test_alpha_co_metallicity_scaling_solar_exact(self) -> None:
        assert alpha_co_metallicity_scaling(1.0) == ALPHA_CO_MW_DEFAULT
        assert alpha_co_metallicity_scaling(1.0, alpha_co_mw=3.2, slope_chi=-2.0) == 3.2

    def test_alpha_co_metallicity_scaling_rises_at_low_z(self) -> None:
        alpha_low_z = alpha_co_metallicity_scaling(0.5)
        alpha_solar = alpha_co_metallicity_scaling(1.0)
        alpha_high_z = alpha_co_metallicity_scaling(2.0)
        assert alpha_low_z > alpha_solar > alpha_high_z
        assert math.isclose(alpha_low_z, 4.35 * (0.5**-1.6), rel_tol=1e-12)

    def test_alpha_co_metallicity_scaling_zero_slope(self) -> None:
        assert math.isclose(
            alpha_co_metallicity_scaling(0.2, slope_chi=0.0),
            ALPHA_CO_MW_DEFAULT,
            rel_tol=1e-12,
        )

    def test_x_co_alpha_co_mw_benchmark(self) -> None:
        # Bolatto, Wolfire & Leroy (2013): X_CO = 2e20 <=> alpha_CO ~ 4.35 (He=1.36)
        alpha_from_mw_x = alpha_co_from_x_co(X_CO_MW_DEFAULT, he_factor=1.36)
        assert math.isclose(alpha_from_mw_x, 4.35, rel_tol=3e-3)

        x_from_mw_alpha = x_co_from_alpha_co(4.35, he_factor=1.36)
        assert math.isclose(x_from_mw_alpha, X_CO_MW_DEFAULT, rel_tol=3e-3)

    @pytest.mark.parametrize("he_factor", [1.0, 1.36, 1.4])
    @pytest.mark.parametrize("alpha_val", [0.8, 3.2, 4.35, 12.5])
    def test_x_co_alpha_co_exact_roundtrip(
        self,
        alpha_val: float,
        he_factor: float,
    ) -> None:
        x_val = x_co_from_alpha_co(alpha_val, he_factor=he_factor)
        recovered = alpha_co_from_x_co(x_val, he_factor=he_factor)
        assert math.isclose(recovered, alpha_val, rel_tol=1e-12)

    def test_x_co_alpha_co_helium_scaling(self) -> None:
        alpha_pure_h2 = alpha_co_from_x_co(X_CO_MW_DEFAULT, he_factor=1.0)
        alpha_with_he = alpha_co_from_x_co(X_CO_MW_DEFAULT, he_factor=1.36)
        assert math.isclose(alpha_with_he / alpha_pure_h2, 1.36, rel_tol=1e-12)


class TestDeLooze14CiiSfr:
    """Tests for De Looze et al. (2014, Table 3) [C II] 158 um SFR calibration."""

    @pytest.mark.parametrize(
        ("sample", "alpha", "beta"),
        [
            ("entire", 1.01, -6.99),
            ("starburst", 1.00, -7.06),
            ("metal_poor", 0.80, -5.73),
        ],
    )
    def test_delooze14_table3_exact(
        self,
        sample: str,
        alpha: float,
        beta: float,
    ) -> None:
        l_cii = 1.0e8
        expected = 10.0 ** (alpha * math.log10(l_cii) + beta)
        result = delooze14_sfr_from_cii_msun_yr(l_cii, sample=sample)
        assert math.isclose(result, expected, rel_tol=1e-12)

    def test_delooze14_default_is_entire(self) -> None:
        assert math.isclose(
            delooze14_sfr_from_cii_msun_yr(5.0e8),
            delooze14_sfr_from_cii_msun_yr(5.0e8, sample="entire"),
            rel_tol=1e-12,
        )

    def test_delooze14_monotonic_in_luminosity(self) -> None:
        for sample in DELOOZE14_CII_CALIBRATIONS:
            sfr_low = delooze14_sfr_from_cii_msun_yr(1.0e7, sample=sample)
            sfr_high = delooze14_sfr_from_cii_msun_yr(1.0e9, sample=sample)
            assert sfr_high > sfr_low > 0.0

    def test_delooze14_calibration_dataclass_frozen(self) -> None:
        cal = DELOOZE14_CII_CALIBRATIONS["entire"]
        assert isinstance(cal, DeLooze14Calibration)
        with pytest.raises(FrozenInstanceError):
            cal.alpha = 2.0  # type: ignore[misc]


class TestCiTracer:
    """Tests for Papadopoulos et al. (2004) [C I](1-0) excitation and mass."""

    def test_q10_canonical_30k_and_high_t_asymptote(self) -> None:
        q_30 = ci_excitation_factor_q10(30.0)
        assert 0.45 < q_30 < 0.47
        # High-T limit: g1 / (g0 + g1 + g2) = 3 / (1 + 3 + 5) = 1/3
        q_high = ci_excitation_factor_q10(1.0e6)
        assert math.isclose(q_high, 1.0 / 3.0, rel_tol=1e-4)

    def test_ci10_mass_matches_papadopoulos04_eq12(self) -> None:
        # Papadopoulos et al. (2004, Eq. 12) gives ~8.98 M_sun / (K km/s pc^2)
        # for X_CI = 3e-5, Q_10 = 0.48, including 1.36 He factor.
        m_per_lprime = molecular_gas_mass_from_ci10_msun(
            1.0,
            x_ci=3.0e-5,
            q_10=0.48,
            he_factor=HELIUM_MASS_FACTOR_DEFAULT,
        )
        pap04_coeff = 1375.8 * (CI10_FREQ_REST_GHZ**2 / 3.25e7) / (3.0 * 0.793 * 0.48)
        assert math.isclose(m_per_lprime, pap04_coeff, rel_tol=2e-3)

    def test_evaluate_ci_tracer_mass_ratio_and_immutability(self) -> None:
        summary = evaluate_ci_tracer(1.0e9, t_ex_k=30.0, x_ci=3.0e-5, he_factor=1.36)
        assert isinstance(summary, CiTracerSummary)
        expected_ratio = 1.36 * M_H2_G / (3.0e-5 * M_CARBON_G)
        assert math.isclose(
            summary.molecular_gas_mass_msun / summary.ci_mass_msun,
            expected_ratio,
            rel_tol=1e-12,
        )
        with pytest.raises(FrozenInstanceError):
            summary.t_ex_k = 40.0  # type: ignore[misc]

    def test_evaluate_co_tracer_summary_consistency(self) -> None:
        summary = evaluate_co_tracer(
            2.5,
            CO10_FREQ_REST_GHZ,
            500.0,
            0.1,
            alpha_co=4.35,
            line_ratio_r_j1=1.0,
        )
        assert isinstance(summary, CoLineSummary)
        assert math.isclose(summary.freq_obs_ghz, CO10_FREQ_REST_GHZ / 1.1, rel_tol=1e-12)
        assert math.isclose(
            summary.molecular_gas_mass_msun,
            4.35 * summary.l_prime_k_kms_pc2,
            rel_tol=1e-12,
        )
        with pytest.raises(FrozenInstanceError):
            summary.redshift = 0.2  # type: ignore[misc]


class TestInputValidation:
    """Strict validation tests across all public functions."""

    @pytest.mark.parametrize("bad", [True, False, 0.0, -1.0, math.nan, math.inf, -math.inf])
    def test_co_line_luminosity_prime_rejects_invalid_positives(self, bad: object) -> None:
        with pytest.raises(ValueError):
            co_line_luminosity_prime(bad, 115.0, 100.0, 0.1)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            co_line_luminosity_prime(1.0, bad, 100.0, 0.1)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            co_line_luminosity_prime(1.0, 115.0, bad, 0.1)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_z", [True, False, -0.01, math.nan, math.inf, -math.inf])
    def test_co_line_luminosity_prime_rejects_invalid_redshift(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            co_line_luminosity_prime(1.0, 115.0, 100.0, bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad", [True, False, 0.0, -5.0, math.nan, math.inf])
    def test_co_line_luminosity_lsun_rejects_invalid(self, bad: object) -> None:
        with pytest.raises(ValueError):
            co_line_luminosity_lsun(bad, 115.271)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            co_line_luminosity_lsun(1.0e9, bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad", [True, False, 0.0, -1.0, math.nan, math.inf])
    def test_molecular_gas_mass_rejects_invalid(self, bad: object) -> None:
        with pytest.raises(ValueError):
            molecular_gas_mass_from_co_msun(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            molecular_gas_mass_from_co_msun(1.0e9, alpha_co=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            molecular_gas_mass_from_co_msun(1.0e9, line_ratio_r_j1=bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad", [True, False, 0.0, -0.5, math.nan, math.inf])
    def test_alpha_co_metallicity_rejects_invalid(self, bad: object) -> None:
        with pytest.raises(ValueError):
            alpha_co_metallicity_scaling(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            alpha_co_metallicity_scaling(0.5, alpha_co_mw=bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_chi", [True, False, math.nan, math.inf, -math.inf])
    def test_alpha_co_metallicity_rejects_invalid_slope(self, bad_chi: object) -> None:
        with pytest.raises(ValueError):
            alpha_co_metallicity_scaling(0.5, slope_chi=bad_chi)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_he", [True, False, 0.0, 0.99, -1.36, math.nan, math.inf])
    def test_x_co_alpha_co_rejects_invalid_he_factor(self, bad_he: object) -> None:
        with pytest.raises(ValueError):
            x_co_from_alpha_co(4.35, he_factor=bad_he)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            alpha_co_from_x_co(2.0e20, he_factor=bad_he)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_sample", ["unknown", "", "ENTIRE", 123, None, True])
    def test_delooze14_rejects_invalid_sample(self, bad_sample: object) -> None:
        with pytest.raises(ValueError):
            delooze14_sfr_from_cii_msun_yr(1.0e8, sample=bad_sample)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_l", [True, False, 0.0, -1.0e8, math.nan, math.inf])
    def test_delooze14_rejects_invalid_luminosity(self, bad_l: object) -> None:
        with pytest.raises(ValueError):
            delooze14_sfr_from_cii_msun_yr(bad_l)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad", [True, False, 0.0, -10.0, math.nan, math.inf])
    def test_ci_functions_reject_invalid(self, bad: object) -> None:
        with pytest.raises(ValueError):
            ci_excitation_factor_q10(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            molecular_gas_mass_from_ci10_msun(bad)  # type: ignore[arg-type]

    def test_ci_bounds_and_underflow_guards(self) -> None:
        with pytest.raises(ValueError):
            molecular_gas_mass_from_ci10_msun(1.0e9, x_ci=1.5)
        with pytest.raises(ValueError):
            molecular_gas_mass_from_ci10_msun(1.0e9, q_10=1.2)
        with pytest.raises(ValueError):
            evaluate_ci_tracer(1.0e9, t_ex_k=1.0e-5)
