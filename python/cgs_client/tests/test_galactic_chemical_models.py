"""Tests for analytical galactic chemical evolution models."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.galactic_chemical_models import (
    SOLAR_METALLICITY_ASPLUND09,
    TYPICAL_TRUE_YIELD,
    ChemicalEvolutionModelResult,
    ClosedBoxSummary,
    accreting_box_metallicity,
    closed_box_mean_stellar_metallicity,
    closed_box_metallicity,
    effective_yield,
    evaluate_chemical_model,
    evaluate_closed_box,
    gdwarf_cumulative_fraction,
    leaky_box_metallicity,
)


# ---------------------------------------------------------------------------
# Closed-box ISM metallicity
# ---------------------------------------------------------------------------


class TestClosedBoxMetallicity:
    def test_pristine_gas_fraction_is_exact_positive_zero(self) -> None:
        z = closed_box_metallicity(1.0, 0.01)
        assert z == 0.0
        assert math.copysign(1.0, z) == 1.0

    def test_exact_analytic_benchmarks(self) -> None:
        y = 0.015
        assert closed_box_metallicity(math.exp(-1.0), y) == pytest.approx(y, rel=1e-14)
        assert closed_box_metallicity(0.1, y) == pytest.approx(
            y * math.log(10.0), rel=1e-14
        )
        assert closed_box_metallicity(0.5, y) == pytest.approx(
            y * math.log(2.0), rel=1e-14
        )

    def test_near_unity_precision(self) -> None:
        eps = 1e-12
        y = 0.01
        z = closed_box_metallicity(1.0 - eps, y)
        # -ln(1 - eps) = eps + eps^2 / 2 + ...
        assert z == pytest.approx(y * eps, rel=1e-11)

    def test_monotonicity_and_yield_linearity(self) -> None:
        y = TYPICAL_TRUE_YIELD
        fgs = [0.95, 0.7, 0.4, 0.2, 0.05]
        zs = [closed_box_metallicity(fg, y) for fg in fgs]
        assert all(a < b for a, b in zip(zs, zs[1:]))
        assert closed_box_metallicity(0.3, 2.5 * y) == pytest.approx(
            2.5 * closed_box_metallicity(0.3, y), rel=1e-14
        )

    def test_accepts_int_inputs(self) -> None:
        assert closed_box_metallicity(1, 1) == 0.0

    @pytest.mark.parametrize("bad_fg", [0.0, -0.1, 1.0001, float("nan"), float("inf"), float("-inf"), True, False, "0.5"])
    def test_invalid_gas_fraction_raises(self, bad_fg: object) -> None:
        with pytest.raises(ValueError):
            closed_box_metallicity(bad_fg, 0.01)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_y", [0.0, -0.01, float("nan"), float("inf"), True, False, None])
    def test_invalid_yield_raises(self, bad_y: object) -> None:
        with pytest.raises(ValueError):
            closed_box_metallicity(0.5, bad_y)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Closed-box mean stellar metallicity
# ---------------------------------------------------------------------------


class TestClosedBoxMeanStellarMetallicity:
    def test_exact_analytic_values(self) -> None:
        y = 0.02
        # At fg = 0.5: <Z_*> = y * (1 - ln(2))
        assert closed_box_mean_stellar_metallicity(0.5, y) == pytest.approx(
            y * (1.0 - math.log(2.0)), rel=1e-14
        )
        # At fg = 1/e: <Z_*> = y * (1 - 1 / (e - 1))
        fg_e = math.exp(-1.0)
        expected = y * (1.0 - 1.0 / (math.e - 1.0))
        assert closed_box_mean_stellar_metallicity(fg_e, y) == pytest.approx(
            expected, rel=1e-14
        )

    def test_taylor_regime_near_unity(self) -> None:
        y = 0.015
        for eps in (1e-7, 1e-9, 1e-12):
            z_star = closed_box_mean_stellar_metallicity(1.0 - eps, y)
            assert z_star > 0.0
            assert z_star == pytest.approx(y * eps / 2.0, rel=1e-6)

    def test_continuity_across_taylor_boundary(self) -> None:
        y = 0.01
        below = closed_box_mean_stellar_metallicity(1.0 - 0.999e-6, y)
        above = closed_box_mean_stellar_metallicity(1.0 - 1.001e-6, y)
        assert below == pytest.approx(above, rel=3e-3)
        assert below < above

    def test_asymptotic_limit_as_gas_depleted(self) -> None:
        y = 0.012
        assert closed_box_mean_stellar_metallicity(1e-12, y) == pytest.approx(
            y, rel=1e-10
        )
        assert closed_box_mean_stellar_metallicity(1e-100, y) == pytest.approx(
            y, rel=1e-15
        )

    def test_metal_conservation_identity(self) -> None:
        """Closed-box metal conservation: fg * Z_ISM + (1 - fg) * <Z_*> = y * (1 - fg)."""
        y = 0.0134
        for fg in (1e-4, 0.05, 0.2, 0.5, 0.85, 1.0 - 1e-7):
            z_ism = closed_box_metallicity(fg, y)
            z_star = closed_box_mean_stellar_metallicity(fg, y)
            lhs = fg * z_ism + (1.0 - fg) * z_star
            rhs = y * (1.0 - fg)
            assert lhs == pytest.approx(rhs, rel=1e-12)
            assert 0.0 < z_star < z_ism
            assert z_star < y

    @pytest.mark.parametrize("bad_fg", [0.0, 1.0, -0.5, 1.2, float("nan"), float("inf"), True, False])
    def test_invalid_gas_fraction_raises(self, bad_fg: object) -> None:
        with pytest.raises(ValueError):
            closed_box_mean_stellar_metallicity(bad_fg, 0.01)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Leaky-box metallicity
# ---------------------------------------------------------------------------


class TestLeakyBoxMetallicity:
    def test_reduces_identically_to_closed_box_when_eta_zero(self) -> None:
        y = 0.012
        for fg in (0.05, 0.25, 0.5, 0.9, 1.0):
            assert leaky_box_metallicity(fg, y, 0.0) == closed_box_metallicity(fg, y)

    def test_pristine_gas_fraction_is_exact_zero(self) -> None:
        z = leaky_box_metallicity(1.0, 0.01, 5.0)
        assert z == 0.0
        assert math.copysign(1.0, z) == 1.0

    def test_mass_loading_suppression(self) -> None:
        fg = 0.2
        y = 0.01
        z_closed = closed_box_metallicity(fg, y)
        assert leaky_box_metallicity(fg, y, 1.0) == pytest.approx(
            z_closed / 2.0, rel=1e-14
        )
        assert leaky_box_metallicity(fg, y, 3.0) == pytest.approx(
            z_closed / 4.0, rel=1e-14
        )

    @pytest.mark.parametrize("bad_eta", [-1e-6, -2.0, float("nan"), float("inf"), True, False])
    def test_invalid_mass_loading_raises(self, bad_eta: object) -> None:
        with pytest.raises(ValueError):
            leaky_box_metallicity(0.5, 0.01, bad_eta)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Accreting-box metallicity (Larson 1972)
# ---------------------------------------------------------------------------


class TestAccretingBoxMetallicity:
    def test_zero_stellar_mass_returns_infall_metallicity(self) -> None:
        assert accreting_box_metallicity(0.0, 0.01) == 0.0
        assert accreting_box_metallicity(0.0, 0.01, z_infall=0.002) == 0.002

    def test_exact_analytic_value(self) -> None:
        y = 0.015
        z_in = 0.001
        expected = z_in + y * (1.0 - math.exp(-1.0))
        assert accreting_box_metallicity(1.0, y, z_infall=z_in) == pytest.approx(
            expected, rel=1e-14
        )

    def test_small_mu_cancellation_free_precision(self) -> None:
        mu = 1e-12
        y = 0.01
        z = accreting_box_metallicity(mu, y)
        assert z == pytest.approx(y * mu, rel=1e-11)

    def test_asymptotic_saturation(self) -> None:
        y = 0.01
        z_in = 0.002
        assert accreting_box_metallicity(100.0, y, z_infall=z_in) == pytest.approx(
            z_in + y, rel=1e-14
        )
        assert accreting_box_metallicity(1e6, y, z_infall=z_in) == pytest.approx(
            z_in + y, rel=1e-15
        )

    @pytest.mark.parametrize("bad_mu", [-0.1, float("nan"), float("inf"), True, False])
    def test_invalid_stellar_to_gas_ratio_raises(self, bad_mu: object) -> None:
        with pytest.raises(ValueError):
            accreting_box_metallicity(bad_mu, 0.01)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_zin", [-1e-5, float("nan"), float("inf"), True, False])
    def test_invalid_z_infall_raises(self, bad_zin: object) -> None:
        with pytest.raises(ValueError):
            accreting_box_metallicity(1.0, 0.01, z_infall=bad_zin)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Effective yield diagnostic
# ---------------------------------------------------------------------------


class TestEffectiveYield:
    def test_closed_box_recovers_true_yield(self) -> None:
        y = 0.014
        for fg in (0.01, 0.1, 0.3, 0.7, 0.999):
            z = closed_box_metallicity(fg, y)
            assert effective_yield(z, fg) == pytest.approx(y, rel=1e-13)

    def test_leaky_box_effective_yield_is_reduced(self) -> None:
        y = 0.014
        eta = 2.5
        fg = 0.25
        z = leaky_box_metallicity(fg, y, eta)
        y_eff = effective_yield(z, fg)
        assert y_eff == pytest.approx(y / (1.0 + eta), rel=1e-14)
        assert y_eff < y

    def test_edmunds_theorem_accreting_box_pristine_infall(self) -> None:
        """Edmunds (1990): pristine infall always depresses y_eff < y."""
        y = 0.01
        for fg in (0.05, 0.2, 0.5, 0.8):
            mu = (1.0 - fg) / fg
            z = accreting_box_metallicity(mu, y, z_infall=0.0)
            assert effective_yield(z, fg) < y

    def test_zero_metallicity_gives_zero_effective_yield(self) -> None:
        assert effective_yield(0.0, 0.4) == 0.0

    @pytest.mark.parametrize("bad_z", [-0.001, float("nan"), float("inf"), True, False])
    def test_invalid_metallicity_raises(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            effective_yield(bad_z, 0.5)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_fg", [0.0, 1.0, -0.2, 1.5, float("nan"), True])
    def test_invalid_gas_fraction_raises(self, bad_fg: object) -> None:
        with pytest.raises(ValueError):
            effective_yield(0.01, bad_fg)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# G-dwarf cumulative metallicity distribution
# ---------------------------------------------------------------------------


class TestGDwarfCumulativeFraction:
    def test_boundary_values_and_clamping(self) -> None:
        fg = 0.2
        y = 0.01
        z_final = closed_box_metallicity(fg, y)
        assert gdwarf_cumulative_fraction(0.0, fg, y) == 0.0
        assert gdwarf_cumulative_fraction(z_final, fg, y) == pytest.approx(
            1.0, rel=1e-14
        )
        assert gdwarf_cumulative_fraction(2.0 * z_final, fg, y) == 1.0
        assert gdwarf_cumulative_fraction(100.0 * y, fg, y) == 1.0

    def test_classic_solar_neighborhood_gdwarf_excess(self) -> None:
        """At fg = 0.2, closed-box predicts ~41.4% of stars with Z <= 0.25 Z_final."""
        fg = 0.2
        y = 0.01
        z_final = closed_box_metallicity(fg, y)
        frac = gdwarf_cumulative_fraction(0.25 * z_final, fg, y)
        expected = (1.0 - 5.0 ** (-0.25)) / 0.8
        assert frac == pytest.approx(expected, rel=1e-14)
        assert 0.41 < frac < 0.42

    def test_small_z_precision(self) -> None:
        fg = 0.3
        y = 0.01
        z = 1e-12 * y
        frac = gdwarf_cumulative_fraction(z, fg, y)
        assert frac == pytest.approx((z / y) / (1.0 - fg), rel=1e-11)

    def test_monotonically_increasing(self) -> None:
        fg = 0.15
        y = 0.01
        z_final = closed_box_metallicity(fg, y)
        zs = [k * 0.1 * z_final for k in range(11)]
        fs = [gdwarf_cumulative_fraction(z, fg, y) for z in zs]
        assert all(a < b for a, b in zip(fs, fs[1:]))

    @pytest.mark.parametrize("bad_fg", [0.0, 1.0, -0.1, 1.1, float("nan"), True])
    def test_invalid_final_gas_fraction_raises(self, bad_fg: object) -> None:
        with pytest.raises(ValueError):
            gdwarf_cumulative_fraction(0.005, bad_fg, 0.01)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_z", [-1e-6, float("nan"), float("inf"), False])
    def test_invalid_metallicity_raises(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            gdwarf_cumulative_fraction(bad_z, 0.2, 0.01)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Frozen dataclasses & high-level evaluators
# ---------------------------------------------------------------------------


class TestDataclassesAndEvaluators:
    def test_constants_are_sensible(self) -> None:
        assert SOLAR_METALLICITY_ASPLUND09 == pytest.approx(0.0134)
        assert TYPICAL_TRUE_YIELD > 0.0

    def test_evaluate_closed_box_and_immutability(self) -> None:
        summary = evaluate_closed_box(0.25, 0.012)
        assert isinstance(summary, ClosedBoxSummary)
        assert summary.ism_metallicity == pytest.approx(
            closed_box_metallicity(0.25, 0.012), rel=1e-14
        )
        assert summary.mean_stellar_metallicity == pytest.approx(
            closed_box_mean_stellar_metallicity(0.25, 0.012), rel=1e-14
        )
        assert summary.effective_yield_value == pytest.approx(0.012, rel=1e-14)
        assert summary.stellar_mass_fraction == pytest.approx(0.75, rel=1e-14)
        with pytest.raises(FrozenInstanceError):
            summary.gas_fraction = 0.5  # type: ignore[misc]

    def test_evaluate_chemical_model_all_variants(self) -> None:
        y = 0.01
        fg = 0.2

        res_closed = evaluate_chemical_model("closed_box", fg, y)
        assert isinstance(res_closed, ChemicalEvolutionModelResult)
        assert res_closed.stellar_to_gas_ratio == pytest.approx(4.0, rel=1e-14)
        assert res_closed.yield_retention_ratio == pytest.approx(1.0, rel=1e-14)

        res_leaky = evaluate_chemical_model(
            "leaky_box", fg, y, mass_loading_eta=3.0
        )
        assert res_leaky.yield_retention_ratio == pytest.approx(0.25, rel=1e-14)
        assert res_leaky.ism_metallicity == pytest.approx(
            res_closed.ism_metallicity / 4.0, rel=1e-14
        )

        res_acc = evaluate_chemical_model(
            "accreting_box", fg, y, z_infall=0.001
        )
        assert res_acc.ism_metallicity == pytest.approx(
            accreting_box_metallicity(4.0, y, z_infall=0.001), rel=1e-14
        )
        assert res_acc.effective_yield_value is not None
        assert res_acc.yield_retention_ratio is not None

        with pytest.raises(FrozenInstanceError):
            res_acc.ism_metallicity = 0.0  # type: ignore[misc]

    def test_evaluate_chemical_model_at_pristine_gas_fraction(self) -> None:
        res = evaluate_chemical_model("closed_box", 1.0, 0.01)
        assert res.ism_metallicity == 0.0
        assert res.stellar_to_gas_ratio == 0.0
        assert res.effective_yield_value is None
        assert res.yield_retention_ratio is None

    def test_evaluate_chemical_model_rejects_inconsistent_params(self) -> None:
        with pytest.raises(ValueError):
            evaluate_chemical_model("unknown_box", 0.5, 0.01)
        with pytest.raises(ValueError):
            evaluate_chemical_model("closed_box", 0.5, 0.01, mass_loading_eta=1.0)
        with pytest.raises(ValueError):
            evaluate_chemical_model("closed_box", 0.5, 0.01, z_infall=0.001)
        with pytest.raises(ValueError):
            evaluate_chemical_model("leaky_box", 0.5, 0.01, z_infall=0.001)
        with pytest.raises(ValueError):
            evaluate_chemical_model("accreting_box", 0.5, 0.01, mass_loading_eta=1.0)

    def test_dataclass_direct_post_init_validation(self) -> None:
        with pytest.raises(ValueError):
            ClosedBoxSummary(
                gas_fraction=1.0,
                true_yield=0.01,
                ism_metallicity=0.0,
                mean_stellar_metallicity=0.0,
                effective_yield_value=0.01,
                stellar_mass_fraction=0.5,
            )
        with pytest.raises(ValueError):
            ChemicalEvolutionModelResult(
                model="invalid",
                gas_fraction=0.5,
                stellar_to_gas_ratio=1.0,
                true_yield=0.01,
                ism_metallicity=0.007,
                effective_yield_value=0.01,
                yield_retention_ratio=1.0,
            )
