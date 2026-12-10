"""Unit tests for non-parametric galaxy morphology (Conselice 2003 CAS & Lotz+04/08 Gini-M20)."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_morphology_nonparam import (
    LOTZ08_BULGE_INTERCEPT,
    LOTZ08_BULGE_SLOPE,
    LOTZ08_MERGER_INTERCEPT,
    LOTZ08_MERGER_SLOPE,
    M20_BRIGHTEST_FLUX_FRACTION,
    Lotz08Classification,
    NonParametricMorphology,
    asymmetry_index,
    classify_lotz08,
    concentration_index_c,
    evaluate_nonparam_morphology,
    gini_coefficient,
    lotz08_bulge_statistic_f,
    lotz08_merger_statistic_s,
    m20_statistic,
)


def _make_2d_grid(
    half_size: int = 4,
) -> tuple[list[float], list[float]]:
    """Build pixel coordinates on a symmetric 2D square grid."""
    xs: list[float] = []
    ys: list[float] = []
    for y in range(-half_size, half_size + 1):
        for x in range(-half_size, half_size + 1):
            xs.append(float(x))
            ys.append(float(y))
    return xs, ys


class TestConcentrationIndexC:
    """Tests for Conselice (2003, ApJS, 147, 1, Eq. 1) concentration index C."""

    def test_exact_reference_values(self) -> None:
        assert concentration_index_c(5.0, 5.0) == 0.0
        assert concentration_index_c(4.0, 8.0) == pytest.approx(5.0 * math.log10(2.0), rel=1e-12)
        assert concentration_index_c(2.0, 20.0) == pytest.approx(5.0, rel=1e-12)

    def test_canonical_sersic_profiles(self) -> None:
        # Exponential disk (n = 1): r80 / r20 ~ 3.63 -> C ~ 2.80 (2.7 - 2.9)
        c_exp = concentration_index_c(1.0, 3.63)
        assert 2.7 <= c_exp <= 2.9

        # de Vaucouleurs spheroid (n = 4): r80 / r20 ~ 11.4 -> C ~ 5.28
        c_dev = concentration_index_c(1.0, 11.4)
        assert 5.1 <= c_dev <= 5.4
        assert c_dev > c_exp

    def test_scale_invariance(self) -> None:
        c1 = concentration_index_c(2.5, 9.25)
        c2 = concentration_index_c(25.0, 92.5)
        assert c1 == pytest.approx(c2, rel=1e-12)

    @pytest.mark.parametrize(
        ("r20", "r80"),
        [
            (0.0, 5.0),
            (-1.0, 5.0),
            (5.0, 0.0),
            (5.0, -2.0),
            (6.0, 5.0),
            (math.nan, 5.0),
            (1.0, math.inf),
            (True, 2.0),
            (1.0, False),
        ],
    )
    def test_invalid_inputs_raise(self, r20: object, r80: object) -> None:
        with pytest.raises(ValueError):
            concentration_index_c(r20, r80)  # type: ignore[arg-type]


class TestGiniCoefficient:
    """Tests for Glasser (1962) / Lotz, Primack & Madau (2004, Eq. 4) Gini coefficient."""

    def test_uniform_fluxes_exact_zero(self) -> None:
        for n in (2, 5, 25):
            assert gini_coefficient([3.5] * n) == 0.0

    def test_single_pixel_flux_exact_one(self) -> None:
        assert gini_coefficient([0.0, 0.0, 10.0, 0.0]) == 1.0
        assert gini_coefficient([42.0, 0.0]) == 1.0

    def test_exact_analytic_distribution(self) -> None:
        # For [1, 2, 3, 4], n=4, total=10:
        # sum((2i - 5) * f_i) = (-3*1 - 1*2 + 1*3 + 3*4) = 10 -> G = 10 / (3 * 10) = 1/3
        assert gini_coefficient([1.0, 2.0, 3.0, 4.0]) == pytest.approx(1.0 / 3.0, rel=1e-12)

    def test_permutation_and_scale_invariance(self) -> None:
        fluxes = [0.2, 5.0, 1.3, 0.0, 8.7, 2.1]
        g_orig = gini_coefficient(fluxes)
        g_perm = gini_coefficient([8.7, 0.0, 2.1, 5.0, 0.2, 1.3])
        g_scaled = gini_coefficient([17.5 * f for f in fluxes])
        assert g_orig == pytest.approx(g_perm, rel=1e-12)
        assert g_orig == pytest.approx(g_scaled, rel=1e-12)

    def test_concentrated_higher_than_extended(self) -> None:
        xs, ys = _make_2d_grid(half_size=4)
        compact = [math.exp(-math.hypot(x, y) / 0.8) for x, y in zip(xs, ys)]
        extended = [math.exp(-math.hypot(x, y) / 4.0) for x, y in zip(xs, ys)]
        assert gini_coefficient(compact) > gini_coefficient(extended)

    @pytest.mark.parametrize(
        "bad_fluxes",
        [
            [],
            [1.0],
            [0.0, 0.0, 0.0],
            [1.0, -0.1, 2.0],
            [1.0, math.nan, 2.0],
            [1.0, math.inf, 2.0],
            [True, 2.0],
            [1.0, False],
        ],
    )
    def test_invalid_inputs_raise(self, bad_fluxes: object) -> None:
        with pytest.raises(ValueError):
            gini_coefficient(bad_fluxes)  # type: ignore[arg-type]


class TestM20Statistic:
    """Tests for Lotz, Primack & Madau (2004, Eqs. 6-8) M20 statistic."""

    def test_exact_20_percent_subset(self) -> None:
        # 12 pixels: 2 bright at r=1 (flux=10 each, sum=20), 10 faint at r=4 (flux=8 each, sum=80)
        # Total flux = 100.0; brightest 20% = the 2 bright pixels (exact 20.0).
        fluxes = [10.0, 10.0] + [8.0] * 10
        xs = [1.0, -1.0] + [4.0 * math.cos(2.0 * math.pi * k / 10.0) for k in range(10)]
        ys = [0.0, 0.0] + [4.0 * math.sin(2.0 * math.pi * k / 10.0) for k in range(10)]
        # Centroid is (0, 0). M_20_sum = 20 * 1^2 = 20; M_tot = 20 + 80 * 16 = 1300
        expected = math.log10(20.0 / 1300.0)
        assert m20_statistic(fluxes, xs, ys) == pytest.approx(expected, rel=1e-12)
        assert m20_statistic(fluxes, xs, ys, center_x=0.0, center_y=0.0) == pytest.approx(expected, rel=1e-12)

    def test_single_dominant_brightest_pixel_exceeds_20_percent(self) -> None:
        # Brightest pixel has 50% of total flux, placed at (1, 0), other pixel at (-1, 0)
        fluxes = [50.0, 50.0]
        xs = [1.0, -1.0]
        ys = [0.0, 0.0]
        # Centroid is (0, 0); brightest single pixel has M_1 = 50 * 1 = 50; M_tot = 100
        assert m20_statistic(fluxes, xs, ys) == pytest.approx(math.log10(0.5), rel=1e-12)

    def test_central_concentration_more_negative_than_double_nucleus(self) -> None:
        xs, ys = _make_2d_grid(half_size=4)
        # Smooth single central peak (with a tiny offset so r=0 doesn't zero out M_20)
        central = [math.exp(-math.hypot(x - 0.15, y - 0.15) / 1.2) for x, y in zip(xs, ys)]
        # Double-nucleus merger: two bright off-center knots at (-2.5, 0) and (+2.5, 0)
        double_nuc = [
            math.exp(-math.hypot(x + 2.5, y) / 0.8) + math.exp(-math.hypot(x - 2.5, y) / 0.8) for x, y in zip(xs, ys)
        ]
        m20_central = m20_statistic(central, xs, ys)
        m20_merger = m20_statistic(double_nuc, xs, ys)
        assert m20_central < m20_merger <= 0.0

    def test_translation_and_scale_invariance(self) -> None:
        xs, ys = _make_2d_grid(half_size=3)
        fluxes = [math.exp(-math.hypot(x - 0.2, y + 0.1) / 1.5) for x, y in zip(xs, ys)]
        base = m20_statistic(fluxes, xs, ys)
        shifted = m20_statistic(fluxes, [x + 100.0 for x in xs], [y - 50.0 for y in ys])
        scaled_coords = m20_statistic(fluxes, [3.5 * x for x in xs], [3.5 * y for y in ys])
        scaled_flux = m20_statistic([7.2 * f for f in fluxes], xs, ys)
        assert base == pytest.approx(shifted, rel=1e-12)
        assert base == pytest.approx(scaled_coords, rel=1e-12)
        assert base == pytest.approx(scaled_flux, rel=1e-12)

    def test_invalid_inputs_raise(self) -> None:
        # Mismatched lengths
        with pytest.raises(ValueError):
            m20_statistic([1.0, 2.0], [0.0], [0.0, 1.0])
        # Too few pixels
        with pytest.raises(ValueError):
            m20_statistic([1.0], [0.0], [0.0])
        # All flux at exact center -> M_tot == 0
        with pytest.raises(ValueError):
            m20_statistic([1.0, 2.0], [3.0, 3.0], [4.0, 4.0])
        # Brightest pixel (>20%) exactly at center -> m20_sum == 0
        with pytest.raises(ValueError):
            m20_statistic([50.0, 10.0, 10.0], [0.0, 2.0, -2.0], [0.0, 0.0, 0.0])
        # Negative flux / non-finite / boolean center
        with pytest.raises(ValueError):
            m20_statistic([-1.0, 2.0], [0.0, 1.0], [0.0, 0.0])
        with pytest.raises(ValueError):
            m20_statistic([1.0, 2.0], [0.0, 1.0], [0.0, 0.0], center_x=math.nan)
        with pytest.raises(ValueError):
            m20_statistic([1.0, 2.0], [0.0, 1.0], [0.0, 0.0], center_y=True)


class TestAsymmetryIndex:
    """Tests for Conselice (2003, ApJS, 147, 1, Eq. 3) asymmetry index A."""

    def test_symmetric_image_exact_zero(self) -> None:
        img = [1.0, 2.0, 5.0, 2.0, 1.0]
        rot = list(reversed(img))
        assert asymmetry_index(img, rot, background_asymmetry=0.0) == 0.0

    def test_completely_disjoint_images_exact_two(self) -> None:
        img = [10.0, 5.0, 0.0, 0.0]
        rot = [0.0, 0.0, 5.0, 10.0]
        assert asymmetry_index(img, rot) == pytest.approx(2.0, rel=1e-12)

    def test_background_asymmetry_subtraction_and_negative_sky_noise(self) -> None:
        img = [10.0, -1.0, 2.0, 3.0]
        rot = [8.0, 1.0, 2.0, 3.0]
        # sum |I - I_180| = 2 + 2 + 0 + 0 = 4; sum |I| = 10 + 1 + 2 + 3 = 16 -> raw A = 0.25
        assert asymmetry_index(img, rot, background_asymmetry=0.05) == pytest.approx(0.20, rel=1e-12)

    def test_invalid_inputs_raise(self) -> None:
        with pytest.raises(ValueError):
            asymmetry_index([], [])
        with pytest.raises(ValueError):
            asymmetry_index([1.0, 2.0], [1.0])
        with pytest.raises(ValueError):
            asymmetry_index([0.0, 0.0], [1.0, 1.0])
        with pytest.raises(ValueError):
            asymmetry_index([1.0, 2.0], [1.0, 2.0], background_asymmetry=-0.1)
        with pytest.raises(ValueError):
            asymmetry_index([1.0, math.nan], [1.0, 2.0])
        with pytest.raises(ValueError):
            asymmetry_index([True, 2.0], [1.0, 2.0])


class TestLotz08Diagnostics:
    """Tests for Lotz et al. (2008, ApJ, 672, 177) S and F statistics."""

    def test_merger_statistic_and_threshold(self) -> None:
        # Merger: G = 0.62, M20 = -1.0 -> S = 0.62 - (0.14 + 0.33) = +0.15 > 0
        s_merger, is_merger = lotz08_merger_statistic_s(0.62, -1.0)
        assert s_merger == pytest.approx(0.15, rel=1e-12)
        assert is_merger is True

        # Exact boundary S = 0 -> is_merger is False (strict S > 0)
        g_boundary = LOTZ08_MERGER_SLOPE * (-2.0) + LOTZ08_MERGER_INTERCEPT
        s_zero, is_merger_zero = lotz08_merger_statistic_s(g_boundary, -2.0)
        assert s_zero == pytest.approx(0.0, abs=1e-15)
        assert is_merger_zero is False

    def test_bulge_statistic_and_three_morphological_classes(self) -> None:
        # Early-type (elliptical): G = 0.60, M20 = -2.2
        f_early, cls_early = lotz08_bulge_statistic_f(0.60, -2.2)
        assert f_early == pytest.approx(0.60 - (LOTZ08_BULGE_SLOPE * (-2.2) + LOTZ08_BULGE_INTERCEPT), rel=1e-12)
        assert f_early > 0.0
        assert cls_early == "early_type"

        # Late-type (spiral/disk): G = 0.45, M20 = -1.7
        f_late, cls_late = lotz08_bulge_statistic_f(0.45, -1.7)
        assert f_late < 0.0
        assert cls_late == "late_type"

        # Merger: G = 0.62, M20 = -1.0
        _, cls_merger = lotz08_bulge_statistic_f(0.62, -1.0)
        assert cls_merger == "merger"

        # Exact F = 0 boundary (with S <= 0) -> early_type
        m20_val = -2.0
        g_f_zero = LOTZ08_BULGE_SLOPE * m20_val + LOTZ08_BULGE_INTERCEPT  # 0.52
        f_zero, cls_f_zero = lotz08_bulge_statistic_f(g_f_zero, m20_val)
        assert f_zero == pytest.approx(0.0, abs=1e-15)
        assert cls_f_zero == "early_type"

    def test_classify_lotz08_frozen_dataclass(self) -> None:
        res = classify_lotz08(0.60, -2.2)
        assert isinstance(res, Lotz08Classification)
        assert res.is_merger is False
        assert res.morphology_class == "early_type"
        with pytest.raises(dataclasses.FrozenInstanceError):
            res.gini = 0.5  # type: ignore[misc]

    @pytest.mark.parametrize(
        ("gini", "m20"),
        [
            (-0.01, -1.5),
            (1.01, -1.5),
            (0.5, 0.1),
            (math.nan, -1.5),
            (0.5, -math.inf),
            (True, -1.5),
            (0.5, False),
        ],
    )
    def test_invalid_inputs_raise(self, gini: object, m20: object) -> None:
        with pytest.raises(ValueError):
            lotz08_merger_statistic_s(gini, m20)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            lotz08_bulge_statistic_f(gini, m20)  # type: ignore[arg-type]


class TestEvaluateNonParamMorphology:
    """End-to-end tests for bundled non-parametric morphology evaluation."""

    def test_full_bundle_with_optional_cas(self) -> None:
        xs, ys = _make_2d_grid(half_size=3)
        fluxes = [math.exp(-math.hypot(x - 0.1, y - 0.1) / 1.2) for x, y in zip(xs, ys)]
        rotated = list(reversed(fluxes))

        result = evaluate_nonparam_morphology(
            fluxes,
            xs,
            ys,
            r20_pix=1.5,
            r80_pix=5.4,
            rotated_180_fluxes=rotated,
            background_asymmetry=0.01,
        )
        assert isinstance(result, NonParametricMorphology)
        assert 0.0 <= result.gini <= 1.0
        assert result.m20 <= 0.0
        assert result.concentration_c == pytest.approx(concentration_index_c(1.5, 5.4), rel=1e-12)
        assert result.asymmetry_a == pytest.approx(
            asymmetry_index(fluxes, rotated, background_asymmetry=0.01), rel=1e-12
        )
        assert result.morphology_class in {"merger", "early_type", "late_type"}

        with pytest.raises(dataclasses.FrozenInstanceError):
            result.m20 = -1.0  # type: ignore[misc]

    def test_optional_cas_omitted_and_partial_radii_error(self) -> None:
        xs, ys = _make_2d_grid(half_size=2)
        fluxes = [math.exp(-math.hypot(x - 0.1, y) / 1.0) for x, y in zip(xs, ys)]
        result = evaluate_nonparam_morphology(fluxes, xs, ys)
        assert result.concentration_c is None
        assert result.asymmetry_a is None
        assert M20_BRIGHTEST_FLUX_FRACTION == 0.20

        with pytest.raises(ValueError):
            evaluate_nonparam_morphology(fluxes, xs, ys, r20_pix=1.0)
        with pytest.raises(ValueError):
            evaluate_nonparam_morphology(fluxes, xs, ys, r80_pix=3.0)
