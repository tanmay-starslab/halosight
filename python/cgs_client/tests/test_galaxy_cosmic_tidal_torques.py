"""Unit tests for cgs_client.galaxy_cosmic_tidal_torques."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.galaxy_cosmic_tidal_torques import (
    BULLOCK01_LAMBDA0,
    BULLOCK01_SIGMA_LN,
    G_CGS,
    KM_CM,
    KPC_CM,
    MSUN_G,
    HaloSpinSummary,
    SpinPopulationFractions,
    bullock01_high_spin_fraction,
    bullock01_spin_cdf,
    bullock01_spin_mean_and_mode,
    bullock01_spin_parameter,
    bullock01_spin_pdf,
    evaluate_halo_spin,
    evaluate_spin_population_fractions,
    nfw_energy_factor_fc,
    peebles69_spin_parameter,
    peebles_from_bullock_spin,
)


def _simpson_integrate(
    func: Any,
    a: float,
    b: float,
    n_intervals: int,
) -> float:
    """Composite Simpson's rule on [a, b] with an even number of intervals."""
    assert n_intervals % 2 == 0 and n_intervals >= 2
    h = (b - a) / n_intervals
    total = func(a) + func(b)
    for i in range(1, n_intervals):
        x = a + i * h
        total += (4.0 if i % 2 == 1 else 2.0) * func(x)
    return total * h / 3.0


class TestPeebles69SpinParameter:
    """Tests for peebles69_spin_parameter."""

    def test_sis_exact_identity_with_bullock01(self) -> None:
        """For a virialized singular isothermal sphere, lambda_P == lambda'."""
        m_halo_msun = 1.0e12
        r_vir_kpc = 200.0
        j_specific_kpc_kms = 1500.0

        m_g = m_halo_msun * MSUN_G
        r_cm = r_vir_kpc * KPC_CM
        v_vir_cms = math.sqrt(G_CGS * m_g / r_cm)
        v_vir_kms = v_vir_cms / KM_CM

        # Virialized SIS binding energy: |E| = (1/2) M V_vir^2 = G M^2 / (2 R_vir)
        abs_energy_erg = 0.5 * m_g * v_vir_cms * v_vir_cms
        j_total_cgs = m_g * (j_specific_kpc_kms * KPC_CM * KM_CM)

        lam_p = peebles69_spin_parameter(j_total_cgs, abs_energy_erg, m_halo_msun)
        lam_b = bullock01_spin_parameter(j_specific_kpc_kms, r_vir_kpc, v_vir_kms)

        assert lam_p == pytest.approx(lam_b, rel=1e-12, abs=0.0)

    def test_scaling_laws(self) -> None:
        """lambda_P scales as J * |E|^(1/2) * M^(-5/2)."""
        j0 = 1.0e74
        e0 = 1.0e59
        m0 = 1.0e12
        base = peebles69_spin_parameter(j0, e0, m0)

        assert peebles69_spin_parameter(2.0 * j0, e0, m0) == pytest.approx(
            2.0 * base, rel=1e-12
        )
        assert peebles69_spin_parameter(j0, 4.0 * e0, m0) == pytest.approx(
            2.0 * base, rel=1e-12
        )
        assert peebles69_spin_parameter(j0, e0, 4.0 * m0) == pytest.approx(
            base / 32.0, rel=1e-12
        )

    @pytest.mark.parametrize("m_halo_msun", [1.0e8, 1.0e12, 1.0e15])
    def test_extreme_halo_masses_no_overflow(self, m_halo_msun: float) -> None:
        """Log-space evaluation handles dwarf through cluster masses cleanly."""
        r_vir_kpc = 200.0 * (m_halo_msun / 1.0e12) ** (1.0 / 3.0)
        m_g = m_halo_msun * MSUN_G
        r_cm = r_vir_kpc * KPC_CM
        v_cms = math.sqrt(G_CGS * m_g / r_cm)
        abs_e = 0.5 * m_g * v_cms * v_cms
        # Choose J so that lambda_P == 0.035 identically
        target = 0.035
        j_cgs = target * math.sqrt(2.0) * m_g * r_cm * v_cms

        lam_p = peebles69_spin_parameter(j_cgs, abs_e, m_halo_msun)
        assert lam_p == pytest.approx(target, rel=1e-12)


class TestBullock01SpinParameter:
    """Tests for bullock01_spin_parameter."""

    def test_milky_way_halo_benchmark(self) -> None:
        """Typical MW-mass halo yields lambda' ~ 0.035."""
        lam = bullock01_spin_parameter(
            j_specific_kpc_kms=1500.0,
            r_vir_kpc=200.0,
            v_vir_kms=150.0,
        )
        expected = 1500.0 / (math.sqrt(2.0) * 200.0 * 150.0)
        assert lam == pytest.approx(expected, rel=1e-14)
        assert 0.03 < lam < 0.04

    def test_homogeneity(self) -> None:
        """Scaling j, R_vir, V_vir consistently preserves lambda'."""
        lam1 = bullock01_spin_parameter(1000.0, 150.0, 120.0)
        lam2 = bullock01_spin_parameter(6000.0, 300.0, 360.0)
        assert lam1 == pytest.approx(lam2, rel=1e-14)


class TestPeeblesFromBullockAndNFWFc:
    """Tests for peebles_from_bullock_spin and nfw_energy_factor_fc."""

    def test_sis_exact_identity(self) -> None:
        """For a singular isothermal sphere (f_c == 1.0), lambda_P == lambda'."""
        for lam in (0.01, 0.035, 0.08, 0.15):
            assert peebles_from_bullock_spin(lam, 1.0) == lam

    def test_nfw_fc_c10_benchmark(self) -> None:
        """Mo, Mao & White (1998) Eq. 23 benchmark at c = 10: f_c ~ 1.2537."""
        fc10 = nfw_energy_factor_fc(10.0)
        expected = (
            5.0
            * (1.0 - 1.0 / 121.0 - 2.0 * math.log(11.0) / 11.0)
            / (math.log(11.0) - 10.0 / 11.0) ** 2
        )
        assert fc10 == pytest.approx(expected, rel=1e-14)
        assert fc10 == pytest.approx(1.2536542794, rel=1e-9)
        lam_p = peebles_from_bullock_spin(0.035, fc10)
        assert lam_p == pytest.approx(0.035 * math.sqrt(fc10), rel=1e-14)
        assert lam_p > 0.035

    def test_nfw_fc_monotonic_and_small_c_limit(self) -> None:
        """f_c(c) approaches 2/3 as c -> 0+ and increases monotonically with c."""
        assert nfw_energy_factor_fc(1.0e-7) == pytest.approx(2.0 / 3.0, rel=1e-6)
        # Smooth continuity across the c = 1e-3 Taylor boundary
        fc_below = nfw_energy_factor_fc(9.999e-4)
        fc_above = nfw_energy_factor_fc(1.0001e-3)
        assert fc_below == pytest.approx(fc_above, rel=1e-5)

        cs = [0.01, 1.0, 5.0, 10.0, 20.0, 50.0]
        fcs = [nfw_energy_factor_fc(c) for c in cs]
        assert all(fcs[i] < fcs[i + 1] for i in range(len(fcs) - 1))


class TestBullock01SpinDistribution:
    """Tests for PDF, CDF, high-spin survival fraction, mean, and mode."""

    @pytest.mark.parametrize(
        ("lambda0", "sigma_ln"),
        [(0.035, 0.50), (0.042, 0.55), (0.025, 0.35)],
    )
    def test_pdf_normalizes_to_unity(self, lambda0: float, sigma_ln: float) -> None:
        """Numerical quadrature of int_0^inf p(lambda) dlambda == 1.0 to < 1e-8."""
        # Change of variables u = ln(lambda) => dlambda = lambda du
        # Cover +/- 10 sigma_ln around ln(lambda0)
        u_min = math.log(lambda0) - 10.0 * sigma_ln
        u_max = math.log(lambda0) + 10.0 * sigma_ln
        integral_u = _simpson_integrate(
            lambda u: math.exp(u)
            * bullock01_spin_pdf(math.exp(u), lambda0=lambda0, sigma_ln=sigma_ln),
            u_min,
            u_max,
            n_intervals=2000,
        )
        assert abs(integral_u - 1.0) < 1e-8

    def test_pdf_direct_lambda_quadrature_normalizes_to_unity(self) -> None:
        """Direct Simpson quadrature in lambda-space normalizes to 1.0 to < 1e-8."""
        # Split into sub-intervals to resolve the peak near lambda ~ 0.027
        edges = [1e-6, 0.005, 0.02, 0.06, 0.2, 1.0, 5.0]
        total = 0.0
        for a, b in zip(edges[:-1], edges[1:]):
            total += _simpson_integrate(
                lambda x: bullock01_spin_pdf(x),
                a,
                b,
                n_intervals=2000,
            )
        assert abs(total - 1.0) < 1e-8

    def test_pdf_first_moment_matches_exact_mean(self) -> None:
        """Numerical integral of lambda * p(lambda) dlambda matches exact mean."""
        mean_exact, mode_exact = bullock01_spin_mean_and_mode()
        u_min = math.log(BULLOCK01_LAMBDA0) - 10.0 * BULLOCK01_SIGMA_LN
        u_max = math.log(BULLOCK01_LAMBDA0) + 10.0 * BULLOCK01_SIGMA_LN
        mean_num = _simpson_integrate(
            lambda u: (math.exp(u) ** 2) * bullock01_spin_pdf(math.exp(u)),
            u_min,
            u_max,
            n_intervals=2000,
        )
        assert mean_num == pytest.approx(mean_exact, rel=1e-8)

        # Verify PDF peaks strictly at the exact mode
        p_mode = bullock01_spin_pdf(mode_exact)
        assert p_mode > bullock01_spin_pdf(mode_exact * (1.0 - 1e-4))
        assert p_mode > bullock01_spin_pdf(mode_exact * (1.0 + 1e-4))

    @pytest.mark.parametrize(
        ("lambda0", "sigma_ln"),
        [(0.035, 0.50), (0.04, 0.60), (0.02, 0.25)],
    )
    def test_cdf_and_high_spin_at_median_and_complementarity(
        self, lambda0: float, sigma_ln: float
    ) -> None:
        """Exact 0.5 at lambda == lambda0 and exact cdf + high_spin == 1.0."""
        assert bullock01_spin_cdf(lambda0, lambda0=lambda0, sigma_ln=sigma_ln) == 0.5
        assert (
            bullock01_high_spin_fraction(lambda0, lambda0=lambda0, sigma_ln=sigma_ln)
            == 0.5
        )

        for factor in (0.05, 0.2, 0.5, 1.0, 2.0, 5.0, 15.0):
            x = lambda0 * factor
            cdf = bullock01_spin_cdf(x, lambda0=lambda0, sigma_ln=sigma_ln)
            surv = bullock01_high_spin_fraction(x, lambda0=lambda0, sigma_ln=sigma_ln)
            assert cdf + surv == pytest.approx(1.0, rel=0.0, abs=1e-15)
            assert 0.0 <= cdf <= 1.0
            assert 0.0 <= surv <= 1.0

    def test_cdf_derivative_matches_pdf(self) -> None:
        """dF/dlambda == p(lambda) via central finite differences."""
        for lam in (0.015, 0.035, 0.07, 0.12):
            eps = lam * 1e-6
            deriv = (
                bullock01_spin_cdf(lam + eps) - bullock01_spin_cdf(lam - eps)
            ) / (2.0 * eps)
            assert deriv == pytest.approx(bullock01_spin_pdf(lam), rel=1e-7)

    def test_monotonicity_and_tail_precision(self) -> None:
        """CDF increases monotonically; survival fraction decreases and stays positive in tail."""
        grid = [0.005, 0.015, 0.035, 0.07, 0.15, 0.5]
        cdfs = [bullock01_spin_cdf(x) for x in grid]
        survs = [bullock01_high_spin_fraction(x) for x in grid]

        assert all(cdfs[i] < cdfs[i + 1] for i in range(len(cdfs) - 1))
        assert all(survs[i] > survs[i + 1] for i in range(len(survs) - 1))
        # Extreme high-spin tail remains strictly positive and accurate
        assert bullock01_high_spin_fraction(0.5) > 0.0

        # Fiducial LSB (lambda >= 0.07) and compact (lambda <= 0.015) fractions
        lsb_frac = bullock01_high_spin_fraction(0.07)
        compact_frac = bullock01_spin_cdf(0.015)
        assert 0.08 < lsb_frac < 0.09
        assert 0.04 < compact_frac < 0.05

    @pytest.mark.parametrize(
        ("lambda0", "sigma_ln"),
        [(0.035, 0.50), (0.042, 0.55), (0.05, 0.10), (0.03, 0.80)],
    )
    def test_mean_median_mode_ordering(self, lambda0: float, sigma_ln: float) -> None:
        """Exact log-normal ordering: mode < median (lambda0) < mean."""
        mean_val, mode_val = bullock01_spin_mean_and_mode(lambda0, sigma_ln)
        assert mean_val == pytest.approx(
            lambda0 * math.exp(0.5 * sigma_ln * sigma_ln), rel=1e-14
        )
        assert mode_val == pytest.approx(
            lambda0 * math.exp(-sigma_ln * sigma_ln), rel=1e-14
        )
        assert mode_val < lambda0 < mean_val


class TestSummaryEvaluators:
    """Tests for frozen dataclasses and high-level evaluators."""

    def test_evaluate_halo_spin_regimes_and_serialization(self) -> None:
        """HaloSpinSummary classifies compact, normal, and LSB haloes and is frozen."""
        # Normal disk (lambda' ~ 0.0354)
        normal = evaluate_halo_spin(1500.0, 200.0, 150.0, nfw_fc=nfw_energy_factor_fc(10.0))
        assert isinstance(normal, HaloSpinSummary)
        assert normal.regime == "normal_disk"
        assert normal.lambda_peebles > normal.lambda_bullock
        assert normal.spin_cdf + normal.high_spin_fraction == pytest.approx(
            1.0, abs=1e-15
        )
        as_dict = normal.to_dict()
        assert as_dict["regime"] == "normal_disk"
        assert as_dict["lambda_bullock"] == normal.lambda_bullock

        # Frozen check
        with pytest.raises(dataclasses.FrozenInstanceError):
            normal.regime = "mutated"  # type: ignore[misc]

        # Compact low-spin halo (lambda' ~ 0.007)
        compact = evaluate_halo_spin(300.0, 200.0, 150.0)
        assert compact.regime == "compact_low_spin"
        assert compact.lambda_peebles == compact.lambda_bullock

        # High-spin LSB / UDG halo (lambda' ~ 0.094)
        lsb = evaluate_halo_spin(4000.0, 200.0, 150.0)
        assert lsb.regime == "lsb_high_spin"

    def test_evaluate_spin_population_fractions(self) -> None:
        """Population fractions partition unity and obey mode < median < mean."""
        pop = evaluate_spin_population_fractions()
        assert isinstance(pop, SpinPopulationFractions)
        assert pop.mode_spin < pop.median_spin < pop.mean_spin
        assert (
            pop.compact_fraction + pop.normal_fraction + pop.lsb_fraction
            == pytest.approx(1.0, abs=1e-15)
        )
        assert pop.compact_fraction > 0.0
        assert pop.normal_fraction > 0.8
        assert pop.lsb_fraction > 0.0

        as_dict = pop.to_dict()
        assert as_dict["median_spin"] == BULLOCK01_LAMBDA0

        with pytest.raises(dataclasses.FrozenInstanceError):
            pop.lambda0 = 0.05  # type: ignore[misc]


class TestInputValidation:
    """Strict input validation: positive finite numbers only, reject booleans."""

    @pytest.mark.parametrize(
        "bad",
        [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, None, "0.035"],
    )
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            peebles69_spin_parameter(bad, 1e59, 1e12)
        with pytest.raises(ValueError):
            peebles69_spin_parameter(1e74, bad, 1e12)
        with pytest.raises(ValueError):
            peebles69_spin_parameter(1e74, 1e59, bad)

        with pytest.raises(ValueError):
            bullock01_spin_parameter(bad, 200.0, 150.0)
        with pytest.raises(ValueError):
            bullock01_spin_parameter(1500.0, bad, 150.0)
        with pytest.raises(ValueError):
            bullock01_spin_parameter(1500.0, 200.0, bad)

        with pytest.raises(ValueError):
            nfw_energy_factor_fc(bad)

        with pytest.raises(ValueError):
            peebles_from_bullock_spin(bad, 1.0)
        with pytest.raises(ValueError):
            peebles_from_bullock_spin(0.035, bad)

        with pytest.raises(ValueError):
            bullock01_spin_pdf(bad)
        with pytest.raises(ValueError):
            bullock01_spin_pdf(0.035, lambda0=bad)
        with pytest.raises(ValueError):
            bullock01_spin_pdf(0.035, sigma_ln=bad)

        with pytest.raises(ValueError):
            bullock01_spin_cdf(bad)
        with pytest.raises(ValueError):
            bullock01_spin_cdf(0.035, lambda0=bad)
        with pytest.raises(ValueError):
            bullock01_spin_cdf(0.035, sigma_ln=bad)

        with pytest.raises(ValueError):
            bullock01_high_spin_fraction(bad)
        with pytest.raises(ValueError):
            bullock01_high_spin_fraction(0.035, lambda0=bad)
        with pytest.raises(ValueError):
            bullock01_high_spin_fraction(0.035, sigma_ln=bad)

        with pytest.raises(ValueError):
            bullock01_spin_mean_and_mode(lambda0=bad)
        with pytest.raises(ValueError):
            bullock01_spin_mean_and_mode(sigma_ln=bad)

    def test_rejects_inverted_thresholds(self) -> None:
        with pytest.raises(ValueError, match="compact_threshold"):
            evaluate_halo_spin(
                1500.0, 200.0, 150.0, compact_threshold=0.07, lsb_threshold=0.07
            )
        with pytest.raises(ValueError, match="compact_threshold"):
            evaluate_spin_population_fractions(
                compact_threshold=0.08, lsb_threshold=0.05
            )
