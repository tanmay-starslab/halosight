"""Unit tests for pure-Python analytic dark-matter halo and CGM/ICM gas profiles."""

from __future__ import annotations

import math
from typing import Callable

import pytest

from cgs_client.halo_profiles import (
    DEFAULT_BETA,
    G_KPC_KMS2_MSUN,
    NFW_X_MAX,
    beta_model_ne_cm3,
    beta_model_projected_sb_ratio,
    hernquist_density_msun_kpc3,
    hernquist_enclosed_mass_msun,
    nfw_circular_velocity_kms,
    nfw_density_msun_kpc3,
    nfw_enclosed_mass_msun,
    nfw_escape_velocity_kms,
    nfw_f,
    nfw_v_max_kms,
)


def _simpson_integrate(fn: Callable[[float], float], a: float, b: float, n: int = 2000) -> float:
    """Composite Simpson's rule on [a, b] with even subinterval count n."""
    assert n > 0 and n % 2 == 0
    h = (b - a) / n
    total = fn(a) + fn(b)
    for i in range(1, n):
        coeff = 4.0 if (i % 2 == 1) else 2.0
        total += coeff * fn(a + i * h)
    return total * (h / 3.0)


# ---------------------------------------------------------------------------
# NFW profile tests
# ---------------------------------------------------------------------------


class TestNfwProfile:
    def test_nfw_f_exact_and_small_c_stability(self) -> None:
        assert nfw_f(0.0) == 0.0
        for c in (0.1, 1.0, 5.0, 10.0, 50.0, 100.0):
            expected = math.log(1.0 + c) - c / (1.0 + c)
            assert nfw_f(c) == pytest.approx(expected, rel=1e-14)

        # Small-c asymptotic: f(c) = c^2 / 2 - 2 c^3 / 3 + ...
        c_tiny = 1.0e-8
        assert nfw_f(c_tiny) == pytest.approx(0.5 * c_tiny * c_tiny, rel=1e-7)

        # Continuity across the Taylor switch at c = 1e-4
        f_below = nfw_f(9.999e-5)
        f_above = nfw_f(1.0001e-4)
        assert f_below < f_above
        assert abs(f_above - f_below) / f_above < 1e-3

    @pytest.mark.parametrize(
        ("m200c", "r200c", "conc"),
        [
            (1.0e12, 210.0, 10.0),
            (1.0e14, 1000.0, 4.5),
            (5.0e10, 80.0, 15.0),
            (2.5e15, 2500.0, 3.2),
        ],
    )
    def test_nfw_enclosed_mass_exact_at_r200c(self, m200c: float, r200c: float, conc: float) -> None:
        assert nfw_enclosed_mass_msun(0.0, m200c, r200c, conc) == 0.0
        assert nfw_enclosed_mass_msun(r200c, m200c, r200c, conc) == m200c

    def test_nfw_density_radial_integral_matches_enclosed_mass(self) -> None:
        m200c = 1.2e12
        r200c = 220.0
        conc = 9.5

        def shell_integrand(r: float) -> float:
            if r == 0.0:
                return 0.0
            return 4.0 * math.pi * r * r * nfw_density_msun_kpc3(r, m200c, r200c, conc)

        for r_upper in (10.0, 50.0, r200c, 2.0 * r200c):
            m_num = _simpson_integrate(shell_integrand, 0.0, r_upper, n=4000)
            m_ana = nfw_enclosed_mass_msun(r_upper, m200c, r200c, conc)
            assert m_num == pytest.approx(m_ana, rel=1e-9)

    def test_nfw_density_asymptotic_slopes(self) -> None:
        m200c, r200c, conc = 1.0e12, 200.0, 10.0
        r_s = r200c / conc

        # Inner slope r << r_s: rho ~ r^-1
        rho_in1 = nfw_density_msun_kpc3(1e-4 * r_s, m200c, r200c, conc)
        rho_in2 = nfw_density_msun_kpc3(2e-4 * r_s, m200c, r200c, conc)
        assert rho_in1 / rho_in2 == pytest.approx(2.0, rel=1e-3)

        # Outer slope r >> r_s: rho ~ r^-3
        rho_out1 = nfw_density_msun_kpc3(1e4 * r_s, m200c, r200c, conc)
        rho_out2 = nfw_density_msun_kpc3(2e4 * r_s, m200c, r200c, conc)
        assert rho_out1 / rho_out2 == pytest.approx(8.0, rel=1e-3)

    def test_nfw_v_max_peak_and_virial_velocity(self) -> None:
        # Verify NFW_X_MAX solves ln(1 + x) = x(1 + 2x) / (1 + x)^2
        lhs = math.log1p(NFW_X_MAX)
        rhs = NFW_X_MAX * (1.0 + 2.0 * NFW_X_MAX) / ((1.0 + NFW_X_MAX) ** 2)
        assert lhs == pytest.approx(rhs, rel=1e-14)
        assert NFW_X_MAX == pytest.approx(2.16258, abs=1e-5)

        m200c, r200c, conc = 1.0e12, 210.0, 10.0
        r_s = r200c / conc
        r_max = NFW_X_MAX * r_s

        v_max = nfw_v_max_kms(m200c, r200c, conc)
        v_at_rmax = nfw_circular_velocity_kms(r_max, m200c, r200c, conc)
        assert v_max == pytest.approx(v_at_rmax, rel=1e-14)

        # Strictly peaks at r_max
        assert v_max > nfw_circular_velocity_kms(r_max * 0.99, m200c, r200c, conc)
        assert v_max > nfw_circular_velocity_kms(r_max * 1.01, m200c, r200c, conc)
        assert v_max > nfw_circular_velocity_kms(r_s, m200c, r200c, conc)
        assert v_max > nfw_circular_velocity_kms(r200c, m200c, r200c, conc)

        # Exact boundary values for v_c
        assert nfw_circular_velocity_kms(0.0, m200c, r200c, conc) == 0.0
        v200c = math.sqrt(G_KPC_KMS2_MSUN * m200c / r200c)
        assert nfw_circular_velocity_kms(r200c, m200c, r200c, conc) == pytest.approx(v200c, rel=1e-14)

    def test_nfw_escape_velocity_relations_and_asymptotic_limit(self) -> None:
        m200c, r200c, conc = 1.0e12, 210.0, 10.0
        r_s = r200c / conc

        # Central escape velocity is finite and continuous as r -> 0+
        v_esc_0 = nfw_escape_velocity_kms(0.0, m200c, r200c, conc)
        expected_v_esc_0 = math.sqrt(2.0 * G_KPC_KMS2_MSUN * m200c / (r_s * nfw_f(conc)))
        assert v_esc_0 == pytest.approx(expected_v_esc_0, rel=1e-14)
        assert nfw_escape_velocity_kms(1e-8 * r_s, m200c, r200c, conc) == pytest.approx(v_esc_0, rel=1e-7)

        # v_esc(r) > sqrt(2) * v_c(r) for all finite r > 0, approaching sqrt(2) as r -> inf
        sqrt2 = math.sqrt(2.0)
        prev_ratio = float("inf")
        for mult in (0.1, 1.0, 10.0, 1e3, 1e6, 1e12):
            r = mult * r_s
            v_c = nfw_circular_velocity_kms(r, m200c, r200c, conc)
            v_esc = nfw_escape_velocity_kms(r, m200c, r200c, conc)
            ratio = v_esc / v_c
            assert ratio >= sqrt2
            assert ratio < prev_ratio
            prev_ratio = ratio
        assert prev_ratio == pytest.approx(sqrt2, rel=2e-2)

        # Numerical check: dPhi/dr = G M(<r) / r^2 where Phi(r) = -0.5 * v_esc(r)^2
        r0 = 2.5 * r_s
        dr = 1e-4 * r_s
        phi_minus = -0.5 * nfw_escape_velocity_kms(r0 - dr, m200c, r200c, conc) ** 2
        phi_plus = -0.5 * nfw_escape_velocity_kms(r0 + dr, m200c, r200c, conc) ** 2
        dphi_dr = (phi_plus - phi_minus) / (2.0 * dr)
        g_expected = G_KPC_KMS2_MSUN * nfw_enclosed_mass_msun(r0, m200c, r200c, conc) / (r0 * r0)
        assert dphi_dr == pytest.approx(g_expected, rel=1e-8)


# ---------------------------------------------------------------------------
# Hernquist (1990) profile tests
# ---------------------------------------------------------------------------


class TestHernquistProfile:
    @pytest.mark.parametrize(("m_tot", "a_kpc"), [(5.0e10, 3.0), (1.0e11, 5.5), (2.0e9, 0.8)])
    def test_hernquist_exact_half_mass_radius(self, m_tot: float, a_kpc: float) -> None:
        assert hernquist_enclosed_mass_msun(0.0, m_tot, a_kpc) == 0.0
        r_half = (1.0 + math.sqrt(2.0)) * a_kpc
        assert hernquist_enclosed_mass_msun(r_half, m_tot, a_kpc) == pytest.approx(0.5 * m_tot, rel=1e-14)
        # Approaches total mass at large radii without overflow
        assert hernquist_enclosed_mass_msun(1e12 * a_kpc, m_tot, a_kpc) == pytest.approx(m_tot, rel=1e-10)
        assert hernquist_enclosed_mass_msun(1e200, m_tot, a_kpc) == pytest.approx(m_tot, rel=1e-14)

    def test_hernquist_density_radial_integral_matches_enclosed_mass(self) -> None:
        m_tot = 6.0e10
        a_kpc = 4.0

        def shell_integrand(r: float) -> float:
            if r == 0.0:
                return 0.0
            return 4.0 * math.pi * r * r * hernquist_density_msun_kpc3(r, m_tot, a_kpc)

        for r_upper in (1.0, a_kpc, (1.0 + math.sqrt(2.0)) * a_kpc, 50.0):
            m_num = _simpson_integrate(shell_integrand, 0.0, r_upper, n=4000)
            m_ana = hernquist_enclosed_mass_msun(r_upper, m_tot, a_kpc)
            assert m_num == pytest.approx(m_ana, rel=1e-9)

    def test_hernquist_density_asymptotic_slopes(self) -> None:
        m_tot, a_kpc = 1.0e11, 5.0
        # Inner slope r << a: rho ~ r^-1
        rho_in1 = hernquist_density_msun_kpc3(1e-4 * a_kpc, m_tot, a_kpc)
        rho_in2 = hernquist_density_msun_kpc3(2e-4 * a_kpc, m_tot, a_kpc)
        assert rho_in1 / rho_in2 == pytest.approx(2.0, rel=1e-3)

        # Outer slope r >> a: rho ~ r^-4
        rho_out1 = hernquist_density_msun_kpc3(1e4 * a_kpc, m_tot, a_kpc)
        rho_out2 = hernquist_density_msun_kpc3(2e4 * a_kpc, m_tot, a_kpc)
        assert rho_out1 / rho_out2 == pytest.approx(16.0, rel=1e-3)


# ---------------------------------------------------------------------------
# Cavaliere & Fusco-Femiano (1976) beta-model tests
# ---------------------------------------------------------------------------


class TestBetaModelProfile:
    def test_beta_model_ne_exact_points_and_scaling(self) -> None:
        n0 = 1.5e-2
        r_c = 120.0
        assert DEFAULT_BETA == pytest.approx(2.0 / 3.0)
        assert beta_model_ne_cm3(0.0, n0, r_c) == n0
        # At r = r_c with beta = 2/3: n_e = n0 * 2^(-1) = n0 / 2
        assert beta_model_ne_cm3(r_c, n0, r_c) == pytest.approx(0.5 * n0, rel=1e-14)
        # General beta: n_e(r_c) = n0 * 2^(-3 beta / 2)
        assert beta_model_ne_cm3(r_c, n0, r_c, beta=0.8) == pytest.approx(n0 * (2.0 ** (-1.2)), rel=1e-14)
        # No overflow for extreme radii
        assert beta_model_ne_cm3(1e200, n0, r_c) == 0.0

    @pytest.mark.parametrize("beta", [0.5, 2.0 / 3.0, 0.8, 1.0])
    def test_beta_model_abel_projection_numerical_parity(self, beta: float) -> None:
        n0 = 1.0e-2
        r_c = 100.0
        assert beta_model_projected_sb_ratio(0.0, r_c, beta=beta) == 1.0

        def projected_emissivity(b: float) -> float:
            # S_X(b) = 2 int_0^inf n_e^2(sqrt(b^2 + l^2)) dl
            # Substitute l = r_c * tan(theta), theta in [0, pi/2), dl = r_c / cos^2(theta) dtheta
            eps = 1.0e-12

            def integrand(theta: float) -> float:
                c = math.cos(theta)
                if c <= eps:
                    return 0.0
                ell = r_c * math.tan(theta)
                r = math.hypot(b, ell)
                ne = beta_model_ne_cm3(r, n0, r_c, beta=beta)
                return 2.0 * ne * ne * (r_c / (c * c))

            return _simpson_integrate(integrand, 0.0, 0.5 * math.pi - 1e-8, n=4000)

        sx_0 = projected_emissivity(0.0)
        for b in (25.0, r_c, 3.0 * r_c):
            ratio_num = projected_emissivity(b) / sx_0
            ratio_ana = beta_model_projected_sb_ratio(b, r_c, beta=beta)
            assert ratio_num == pytest.approx(ratio_ana, rel=1e-7)

    def test_beta_model_projected_sb_default_beta(self) -> None:
        r_c = 150.0
        # For beta = 2/3, exponent is 1/2 - 2 = -3/2
        assert beta_model_projected_sb_ratio(r_c, r_c) == pytest.approx(2.0 ** (-1.5), rel=1e-14)
        assert beta_model_projected_sb_ratio(1e200, r_c) == 0.0


# ---------------------------------------------------------------------------
# Strict input validation tests
# ---------------------------------------------------------------------------


class TestInputValidation:
    @pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf"), True, False, "1.0", None])
    def test_rejects_non_finite_bool_and_non_numeric(self, bad: object) -> None:
        with pytest.raises(ValueError):
            nfw_f(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nfw_density_msun_kpc3(bad, 1e12, 200.0, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nfw_enclosed_mass_msun(bad, 1e12, 200.0, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nfw_circular_velocity_kms(bad, 1e12, 200.0, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nfw_escape_velocity_kms(bad, 1e12, 200.0, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nfw_v_max_kms(bad, 200.0, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hernquist_density_msun_kpc3(bad, 1e11, 5.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hernquist_enclosed_mass_msun(bad, 1e11, 5.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            beta_model_ne_cm3(bad, 1e-2, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            beta_model_projected_sb_ratio(bad, 100.0)  # type: ignore[arg-type]

    def test_rejects_negative_and_zero_domain_violations(self) -> None:
        with pytest.raises(ValueError):
            nfw_f(-0.1)

        # Density requires r > 0
        with pytest.raises(ValueError):
            nfw_density_msun_kpc3(0.0, 1e12, 200.0, 10.0)
        with pytest.raises(ValueError):
            nfw_density_msun_kpc3(-1.0, 1e12, 200.0, 10.0)
        with pytest.raises(ValueError):
            hernquist_density_msun_kpc3(0.0, 1e11, 5.0)
        with pytest.raises(ValueError):
            hernquist_density_msun_kpc3(-1.0, 1e11, 5.0)

        # Negative radii rejected everywhere
        with pytest.raises(ValueError):
            nfw_enclosed_mass_msun(-1.0, 1e12, 200.0, 10.0)
        with pytest.raises(ValueError):
            nfw_circular_velocity_kms(-1.0, 1e12, 200.0, 10.0)
        with pytest.raises(ValueError):
            nfw_escape_velocity_kms(-1.0, 1e12, 200.0, 10.0)
        with pytest.raises(ValueError):
            hernquist_enclosed_mass_msun(-1.0, 1e11, 5.0)
        with pytest.raises(ValueError):
            beta_model_ne_cm3(-1.0, 1e-2, 100.0)
        with pytest.raises(ValueError):
            beta_model_projected_sb_ratio(-1.0, 100.0)

        # Non-positive scale/mass/concentration/density parameters
        with pytest.raises(ValueError):
            nfw_enclosed_mass_msun(10.0, 0.0, 200.0, 10.0)
        with pytest.raises(ValueError):
            nfw_enclosed_mass_msun(10.0, 1e12, 0.0, 10.0)
        with pytest.raises(ValueError):
            nfw_enclosed_mass_msun(10.0, 1e12, 200.0, 0.0)
        with pytest.raises(ValueError):
            nfw_v_max_kms(-1e12, 200.0, 10.0)
        with pytest.raises(ValueError):
            nfw_v_max_kms(1e12, -200.0, 10.0)
        with pytest.raises(ValueError):
            nfw_v_max_kms(1e12, 200.0, -5.0)
        with pytest.raises(ValueError):
            hernquist_enclosed_mass_msun(5.0, 0.0, 3.0)
        with pytest.raises(ValueError):
            hernquist_enclosed_mass_msun(5.0, 1e10, 0.0)
        with pytest.raises(ValueError):
            beta_model_ne_cm3(10.0, 0.0, 100.0)
        with pytest.raises(ValueError):
            beta_model_ne_cm3(10.0, 1e-2, 0.0)
        with pytest.raises(ValueError):
            beta_model_ne_cm3(10.0, 1e-2, 100.0, beta=0.0)
        with pytest.raises(ValueError):
            beta_model_projected_sb_ratio(10.0, 0.0)

        # Non-convergent beta <= 1/6 in Abel projection
        with pytest.raises(ValueError):
            beta_model_projected_sb_ratio(10.0, 100.0, beta=1.0 / 6.0)
        with pytest.raises(ValueError):
            beta_model_projected_sb_ratio(10.0, 100.0, beta=0.1)

    def test_accepts_integer_inputs(self) -> None:
        assert nfw_f(10) == pytest.approx(nfw_f(10.0), rel=1e-15)
        assert nfw_enclosed_mass_msun(200, 10**12, 200, 10) == float(10**12)
        assert hernquist_enclosed_mass_msun(5, 10**10, 5) == pytest.approx(0.25e10, rel=1e-14)
        assert beta_model_ne_cm3(0, 1, 100, beta=1) == 1.0
        assert beta_model_projected_sb_ratio(0, 100, beta=1) == 1.0
