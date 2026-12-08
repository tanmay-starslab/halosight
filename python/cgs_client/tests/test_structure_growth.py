"""Unit tests for cgs_client.structure_growth."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import structure_growth as sg


class _FakeNumpyBool:
    """Minimal stand-in with __name__ == 'bool_' to test bool-like rejection."""


_FakeNumpyBool.__name__ = "bool_"


class TestEvolvingDensityParams:
    """Tests for omega_m_of_z and omega_lambda_of_z."""

    @pytest.mark.parametrize(
        "z",
        [0.0, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 100.0, 1000.0, 1.0e120],
    )
    def test_flat_sum_unity(self, z: float) -> None:
        om = sg.omega_m_of_z(z)
        ol = sg.omega_lambda_of_z(z)
        assert math.isclose(om + ol, 1.0, rel_tol=1.0e-14, abs_tol=1.0e-14)
        assert 0.0 < om <= 1.0
        assert 0.0 <= ol < 1.0

    def test_present_day_values(self) -> None:
        assert math.isclose(sg.omega_m_of_z(0.0), sg.DEFAULT_OMEGA_M0, rel_tol=1.0e-14)
        assert math.isclose(
            sg.omega_lambda_of_z(0.0), sg.DEFAULT_OMEGA_LAMBDA0, rel_tol=1.0e-14
        )

    def test_monotonic_evolution_and_high_z_limit(self) -> None:
        redshifts = [0.0, 0.25, 0.5, 1.0, 2.0, 5.0, 20.0, 100.0]
        om_vals = [sg.omega_m_of_z(z) for z in redshifts]
        ol_vals = [sg.omega_lambda_of_z(z) for z in redshifts]
        for i in range(len(redshifts) - 1):
            assert om_vals[i] < om_vals[i + 1]
            assert ol_vals[i] > ol_vals[i + 1]
        assert math.isclose(sg.omega_m_of_z(1000.0), 1.0, rel_tol=1.0e-8)
        assert sg.omega_lambda_of_z(1000.0) < 1.0e-8

    def test_matter_dark_energy_equality(self) -> None:
        z_eq = math.pow(sg.DEFAULT_OMEGA_LAMBDA0 / sg.DEFAULT_OMEGA_M0, 1.0 / 3.0) - 1.0
        assert math.isclose(sg.omega_m_of_z(z_eq), 0.5, rel_tol=1.0e-14)
        assert math.isclose(sg.omega_lambda_of_z(z_eq), 0.5, rel_tol=1.0e-14)

    @pytest.mark.parametrize("z", [0.0, 0.5, 2.0, 100.0])
    def test_einstein_de_sitter(self, z: float) -> None:
        assert sg.omega_m_of_z(z, omega_m0=1.0, omega_lambda0=0.0) == 1.0
        assert sg.omega_lambda_of_z(z, omega_m0=1.0, omega_lambda0=0.0) == 0.0


class TestLinearGrowthFactorCPT92:
    """Tests for linear_growth_factor_cpt92."""

    def test_normalized_z0_is_exact_unity(self) -> None:
        assert sg.linear_growth_factor_cpt92(0.0) == 1.0
        assert sg.linear_growth_factor_cpt92(0.0, omega_m0=0.27, omega_lambda0=0.73) == 1.0

    @pytest.mark.parametrize("z", [0.0, 0.2, 0.5, 1.0, 3.0, 10.0, 100.0])
    @pytest.mark.parametrize("normalized", [True, False])
    def test_einstein_de_sitter_exact_identity(self, z: float, normalized: bool) -> None:
        expected = 1.0 / (1.0 + z)
        got = sg.linear_growth_factor_cpt92(
            z,
            omega_m0=1.0,
            omega_lambda0=0.0,
            normalized_z0=normalized,
        )
        assert math.isclose(got, expected, rel_tol=1.0e-14, abs_tol=1.0e-15)

    def test_strict_monotone_decrease_with_redshift(self) -> None:
        redshifts = [0.0, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 50.0]
        d_norm = [sg.linear_growth_factor_cpt92(z, normalized_z0=True) for z in redshifts]
        d_unnorm = [sg.linear_growth_factor_cpt92(z, normalized_z0=False) for z in redshifts]
        for i in range(len(redshifts) - 1):
            assert d_norm[i] > d_norm[i + 1] > 0.0
            assert d_unnorm[i] > d_unnorm[i + 1] > 0.0

    def test_unnormalized_suppression_and_ratio(self) -> None:
        g0 = sg.linear_growth_factor_cpt92(0.0, normalized_z0=False)
        assert 0.77 < g0 < 0.80
        for z in [0.5, 1.0, 3.0, 10.0]:
            d_norm = sg.linear_growth_factor_cpt92(z, normalized_z0=True)
            d_unnorm = sg.linear_growth_factor_cpt92(z, normalized_z0=False)
            assert math.isclose(d_norm, d_unnorm / g0, rel_tol=1.0e-14)
        # Dark energy suppresses late-time growth, so normalized D(z) > 1/(1+z) for z > 0.
        assert sg.linear_growth_factor_cpt92(1.0) > 0.5
        # At high z, unnormalized D(z) -> 1/(1+z).
        assert math.isclose(
            sg.linear_growth_factor_cpt92(1000.0, normalized_z0=False) * 1001.0,
            1.0,
            rel_tol=1.0e-6,
        )


class TestGrowthRateF:
    """Tests for growth_rate_f."""

    def test_present_day_and_high_z_limit(self) -> None:
        f0 = sg.growth_rate_f(0.0)
        assert math.isclose(f0, math.pow(sg.DEFAULT_OMEGA_M0, 0.55), rel_tol=1.0e-14)
        assert 0.50 < f0 < 0.55
        assert math.isclose(sg.growth_rate_f(1000.0), 1.0, rel_tol=1.0e-8)

    def test_monotonic_increase_with_z(self) -> None:
        redshifts = [0.0, 0.3, 1.0, 3.0, 10.0]
        vals = [sg.growth_rate_f(z) for z in redshifts]
        for i in range(len(redshifts) - 1):
            assert vals[i] < vals[i + 1] <= 1.0

    def test_einstein_de_sitter_and_custom_gamma(self) -> None:
        assert sg.growth_rate_f(0.0, omega_m0=1.0, omega_lambda0=0.0) == 1.0
        assert sg.growth_rate_f(2.0, omega_m0=1.0, omega_lambda0=0.0, gamma_linder=0.68) == 1.0
        f_gr = sg.growth_rate_f(0.0, gamma_linder=0.55)
        f_dgp = sg.growth_rate_f(0.0, gamma_linder=0.68)
        assert f_dgp < f_gr


class TestTophatWindowFourier:
    """Tests for tophat_window_fourier."""

    def test_exact_zero_and_even_symmetry(self) -> None:
        assert sg.tophat_window_fourier(0.0) == 1.0
        for x in [1.0e-6, 5.0e-3, 1.0e-2, 0.5, 2.0, 10.0]:
            assert math.isclose(
                sg.tophat_window_fourier(-x),
                sg.tophat_window_fourier(x),
                rel_tol=1.0e-14,
                abs_tol=1.0e-15,
            )

    def test_continuity_across_taylor_threshold(self) -> None:
        x_lo = 1.0e-2 - 1.0e-10
        x_hi = 1.0e-2 + 1.0e-10
        w_lo = sg.tophat_window_fourier(x_lo)
        w_hi = sg.tophat_window_fourier(x_hi)
        assert math.isclose(w_lo, w_hi, rel_tol=1.0e-10, abs_tol=1.0e-10)
        # Direct Taylor check at x = 1e-2 vs trigonometric evaluation.
        taylor_val = 1.0 - (1.0e-2**2) / 10.0 + (1.0e-2**4) / 280.0
        trig_val = sg.tophat_window_fourier(1.0e-2)
        assert math.isclose(taylor_val, trig_val, rel_tol=1.0e-11, abs_tol=1.0e-11)

    def test_known_first_zero_and_large_x_stability(self) -> None:
        # First positive root of tan(x) = x.
        x_zero = 4.493409457909064
        assert abs(sg.tophat_window_fourier(x_zero)) < 1.0e-14
        assert math.isfinite(sg.tophat_window_fourier(1.0e120))
        assert abs(sg.tophat_window_fourier(1.0e120)) < 1.0e-200
        assert sg.tophat_window_fourier(1.0e200) == 0.0


class TestPressSchechterMultiplicity:
    """Tests for press_schechter_multiplicity."""

    def test_peak_value_at_sigma_equals_delta_c(self) -> None:
        expected = math.sqrt(2.0 / math.pi) * math.exp(-0.5)
        at_peak = sg.press_schechter_multiplicity(sg.DEFAULT_DELTA_C)
        assert math.isclose(at_peak, expected, rel_tol=1.0e-14)
        assert sg.press_schechter_multiplicity(0.5 * sg.DEFAULT_DELTA_C) < at_peak
        assert sg.press_schechter_multiplicity(2.0 * sg.DEFAULT_DELTA_C) < at_peak

    def test_numerical_normalization_integral_equals_one(self) -> None:
        # Integrate f_PS(sigma) d ln(sigma^-1) = integral f_PS(exp(-u)) du = 1.
        u_min, u_max = -12.0, 4.0
        n_steps = 4000
        du = (u_max - u_min) / n_steps
        total = 0.0
        for i in range(n_steps):
            u_mid = u_min + (i + 0.5) * du
            sigma = math.exp(-u_mid)
            total += sg.press_schechter_multiplicity(sigma) * du
        assert math.isclose(total, 1.0, rel_tol=1.0e-5)

    def test_high_nu_exponential_cutoff_and_underflow(self) -> None:
        f_mid = sg.press_schechter_multiplicity(0.5)
        f_rare = sg.press_schechter_multiplicity(0.2)
        assert f_mid > f_rare > 0.0
        assert sg.press_schechter_multiplicity(1.0e-300) == 0.0


class TestShethTormenMultiplicity:
    """Tests for sheth_tormen_multiplicity."""

    def test_positivity_and_high_nu_exponential_cutoff(self) -> None:
        sigmas = [0.2, 0.4, 0.8, 1.5, 3.0, 10.0]
        vals = [sg.sheth_tormen_multiplicity(s) for s in sigmas]
        assert all(v > 0.0 and math.isfinite(v) for v in vals)
        # Exponential suppression for rare (small-sigma, high-nu) peaks.
        assert sg.sheth_tormen_multiplicity(0.15) < sg.sheth_tormen_multiplicity(0.4)
        # Clean underflow and huge-sigma stability.
        assert sg.sheth_tormen_multiplicity(1.0e-300) == 0.0
        assert math.isfinite(sg.sheth_tormen_multiplicity(1.0e300))

    def test_reduces_identically_to_press_schechter(self) -> None:
        for sigma in [0.3, 0.8, 1.686, 4.0]:
            f_ps = sg.press_schechter_multiplicity(sigma)
            f_st = sg.sheth_tormen_multiplicity(
                sigma, a_st=0.5, a_small=1.0, p_st=0.0
            )
            assert math.isclose(f_st, f_ps, rel_tol=1.0e-14)

    def test_more_massive_halos_than_press_schechter(self) -> None:
        # At high peak height (small sigma), a=0.707 < 1 boosts f_ST above f_PS.
        for sigma in [0.2, 0.3, 0.4]:
            assert sg.sheth_tormen_multiplicity(sigma) > sg.press_schechter_multiplicity(
                sigma
            )

    def test_numerical_normalization(self) -> None:
        u_min, u_max = -25.0, 4.0
        n_steps = 6000
        du = (u_max - u_min) / n_steps
        total = 0.0
        for i in range(n_steps):
            u_mid = u_min + (i + 0.5) * du
            sigma = math.exp(-u_mid)
            total += sg.sheth_tormen_multiplicity(sigma) * du
        # With canonical rounded A = 0.3222, integral is ~1.00005.
        assert math.isclose(total, 1.0, rel_tol=1.0e-3)


class TestValidationGuards:
    """Strict boolean, non-finite, type, sign, and domain validation guards."""

    @pytest.mark.parametrize(
        "bad_val",
        [True, False, _FakeNumpyBool(), float("nan"), float("inf"), float("-inf"), "1.0", None],
    )
    def test_rejects_bad_numeric_inputs(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            sg.omega_m_of_z(bad_val)
        with pytest.raises(ValueError):
            sg.omega_lambda_of_z(bad_val)
        with pytest.raises(ValueError):
            sg.linear_growth_factor_cpt92(bad_val)
        with pytest.raises(ValueError):
            sg.growth_rate_f(bad_val)
        with pytest.raises(ValueError):
            sg.tophat_window_fourier(bad_val)
        with pytest.raises(ValueError):
            sg.press_schechter_multiplicity(bad_val)
        with pytest.raises(ValueError):
            sg.sheth_tormen_multiplicity(bad_val)

    def test_cosmology_domain_errors(self) -> None:
        with pytest.raises(ValueError, match="non-negative"):
            sg.omega_m_of_z(-0.01)
        with pytest.raises(ValueError, match="non-negative"):
            sg.omega_lambda_of_z(-1.0)
        with pytest.raises(ValueError, match="non-negative"):
            sg.linear_growth_factor_cpt92(-0.1)
        with pytest.raises(ValueError, match="non-negative"):
            sg.growth_rate_f(-0.1)
        with pytest.raises(ValueError, match="strictly positive"):
            sg.omega_m_of_z(0.0, omega_m0=0.0, omega_lambda0=1.0)
        with pytest.raises(ValueError, match="non-negative"):
            sg.omega_m_of_z(0.0, omega_m0=1.0, omega_lambda0=-0.0001)
        with pytest.raises(ValueError, match="flat Lambda-CDM"):
            sg.omega_m_of_z(0.0, omega_m0=0.3, omega_lambda0=0.5)
        with pytest.raises(ValueError, match="bool"):
            sg.linear_growth_factor_cpt92(0.5, normalized_z0=1)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="strictly positive"):
            sg.growth_rate_f(0.5, gamma_linder=0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sg.growth_rate_f(0.5, gamma_linder=-0.55)

    def test_multiplicity_domain_errors(self) -> None:
        for bad_sigma in [0.0, -0.5]:
            with pytest.raises(ValueError, match="strictly positive"):
                sg.press_schechter_multiplicity(bad_sigma)
            with pytest.raises(ValueError, match="strictly positive"):
                sg.sheth_tormen_multiplicity(bad_sigma)

        with pytest.raises(ValueError, match="strictly positive"):
            sg.press_schechter_multiplicity(1.0, delta_c=0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sg.sheth_tormen_multiplicity(1.0, delta_c=-1.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sg.sheth_tormen_multiplicity(1.0, a_st=0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sg.sheth_tormen_multiplicity(1.0, a_small=0.0)
        with pytest.raises(ValueError, match="non-negative"):
            sg.sheth_tormen_multiplicity(1.0, p_st=-0.1)
        with pytest.raises(ValueError, match="strictly less than 0.5"):
            sg.sheth_tormen_multiplicity(1.0, p_st=0.5)
        with pytest.raises(ValueError, match="strictly less than 0.5"):
            sg.sheth_tormen_multiplicity(1.0, p_st=0.7)

    def test_dunder_all_exports(self) -> None:
        for name in sg.__all__:
            assert hasattr(sg, name)
