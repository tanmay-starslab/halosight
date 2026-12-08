"""Unit tests for ``cgs_client.galaxy_color_diagnostics``."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.galaxy_color_diagnostics import (
    ARNOUTS13_INTERCEPT,
    ARNOUTS13_NUV_R_MIN,
    ARNOUTS13_R_K_MAX,
    ARNOUTS13_SLOPE,
    BELL04_INTERCEPT,
    WHITAKER11_INTERCEPT,
    WHITAKER11_SLOPE,
    WHITAKER11_U_V_MIN,
    WHITAKER11_V_J_MAX,
    WILLIAMS09_OFFSET_HIGH_Z,
    WILLIAMS09_OFFSET_LOW_Z,
    WILLIAMS09_OFFSET_MID_Z,
    WILLIAMS09_SLOPE,
    WILLIAMS09_U_V_MIN,
    WILLIAMS09_V_J_MAX,
    AbsoluteMagnitudeSummary,
    NUVrKClassification,
    ReddeningVector,
    UVJClassification,
    absolute_mag_from_apparent,
    arnouts13_nuvrk_classify,
    arnouts13_nuvrk_evaluate,
    arnouts13_nuvrk_quiescent,
    bell04_red_sequence_u_minus_v,
    color_reddening_shift,
    color_reddening_vector,
    distance_modulus_mag,
    evaluate_absolute_mag,
    powerlaw_k_correction_from_beta_mag,
    powerlaw_k_correction_mag,
    whitaker11_uvj_quiescent,
    williams09_uvj_classify,
    williams09_uvj_diagonal_offset,
    williams09_uvj_evaluate,
)


# ---------------------------------------------------------------------------
# Williams et al. (2009) UVJ classification
# ---------------------------------------------------------------------------


class TestWilliams09UVJ:
    """Tests for Williams et al. (2009, ApJ, 691, 1879, Eqs. 4–6)."""

    @pytest.mark.parametrize(
        ("z", "expected_offset"),
        [
            (0.0, WILLIAMS09_OFFSET_LOW_Z),
            (0.25, WILLIAMS09_OFFSET_LOW_Z),
            (0.4999, WILLIAMS09_OFFSET_LOW_Z),
            (0.5, WILLIAMS09_OFFSET_MID_Z),
            (0.75, WILLIAMS09_OFFSET_MID_Z),
            (0.9999, WILLIAMS09_OFFSET_MID_Z),
            (1.0, WILLIAMS09_OFFSET_HIGH_Z),
            (2.5, WILLIAMS09_OFFSET_HIGH_Z),
        ],
    )
    def test_diagonal_offset_bins(self, z: float, expected_offset: float) -> None:
        assert williams09_uvj_diagonal_offset(z) == pytest.approx(expected_offset)

    def test_quiescent_galaxy(self) -> None:
        assert williams09_uvj_classify(1.9, 1.0, redshift=0.5) == "quiescent"
        assert williams09_uvj_classify(2.0, 1.2, redshift=0.2) == "quiescent"
        assert williams09_uvj_classify(1.6, 1.1, redshift=1.5) == "quiescent"

    def test_unreddened_star_forming_galaxy(self) -> None:
        assert williams09_uvj_classify(0.7, 0.4, redshift=0.5) == "star_forming"
        # Redder than U-V = 1.3 but below the diagonal with V-J < 1.6
        assert williams09_uvj_classify(1.4, 1.3, redshift=0.5) == "star_forming"

    def test_dusty_star_forming_galaxy(self) -> None:
        # High U-V and high V-J > 1.6 -> dusty_star_forming
        assert williams09_uvj_classify(2.0, 1.8, redshift=0.5) == "dusty_star_forming"
        assert williams09_uvj_classify(1.5, 1.65, redshift=1.2) == "dusty_star_forming"
        assert williams09_uvj_classify(2.4, 1.6, redshift=0.2) == "dusty_star_forming"

    def test_redshift_evolution_shifts_classification(self) -> None:
        # At V-J = 1.0:
        #   z < 0.5:  diagonal = 0.88 + 0.69 = 1.57
        #   0.5<=z<1: diagonal = 0.88 + 0.59 = 1.47
        #   z >= 1.0: diagonal = 0.88 + 0.49 = 1.37
        assert williams09_uvj_classify(1.52, 1.0, redshift=0.3) == "star_forming"
        assert williams09_uvj_classify(1.52, 1.0, redshift=0.7) == "quiescent"
        assert williams09_uvj_classify(1.42, 1.0, redshift=0.7) == "star_forming"
        assert williams09_uvj_classify(1.42, 1.0, redshift=1.2) == "quiescent"

    def test_strict_boundary_inequalities(self) -> None:
        # Exact U - V == 1.3 is NOT quiescent
        assert williams09_uvj_classify(WILLIAMS09_U_V_MIN, 0.5, redshift=1.0) == "star_forming"
        # Exact V - J == 1.6 with U - V > 1.3 is dusty_star_forming, not quiescent
        assert (
            williams09_uvj_classify(2.2, WILLIAMS09_V_J_MAX, redshift=1.0)
            == "dusty_star_forming"
        )
        # Exactly on the diagonal is NOT quiescent
        vj = 1.0
        uv_on_diag = WILLIAMS09_SLOPE * vj + WILLIAMS09_OFFSET_MID_Z
        assert williams09_uvj_classify(uv_on_diag, vj, redshift=0.5) == "star_forming"

    def test_evaluate_returns_frozen_dataclass(self) -> None:
        res = williams09_uvj_evaluate(1.9, 1.0, redshift=0.7)
        assert isinstance(res, UVJClassification)
        assert res.category == "quiescent"
        assert res.diagonal_offset == pytest.approx(0.59)
        assert res.diagonal_margin == pytest.approx(1.9 - (0.88 * 1.0 + 0.59))
        with pytest.raises(FrozenInstanceError):
            res.category = "star_forming"  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Whitaker et al. (2011) UVJ quiescent criterion
# ---------------------------------------------------------------------------


class TestWhitaker11UVJ:
    """Tests for Whitaker et al. (2011, ApJ, 735, 86, Eq. 14)."""

    def test_quiescent_interior(self) -> None:
        assert whitaker11_uvj_quiescent(1.9, 1.0, redshift=1.0) is True
        assert whitaker11_uvj_quiescent(1.4, 0.5, redshift=2.5) is True

    def test_outside_cuts(self) -> None:
        # Fails U - V > 1.3
        assert whitaker11_uvj_quiescent(1.25, 0.4) is False
        # Fails V - J < 1.5
        assert whitaker11_uvj_quiescent(2.1, 1.55) is False
        # Fails diagonal U - V > 0.8 * (V - J) + 0.7 (0.8 * 1.2 + 0.7 = 1.66)
        assert whitaker11_uvj_quiescent(1.60, 1.2) is False

    def test_strict_boundaries(self) -> None:
        assert whitaker11_uvj_quiescent(WHITAKER11_U_V_MIN, 0.4) is False
        assert whitaker11_uvj_quiescent(2.2, WHITAKER11_V_J_MAX) is False
        vj = 1.0
        uv_on_diag = WHITAKER11_SLOPE * vj + WHITAKER11_INTERCEPT
        assert whitaker11_uvj_quiescent(uv_on_diag, vj) is False

    def test_narrower_vj_cut_than_williams09(self) -> None:
        # At V-J = 1.55, U-V = 2.1, z = 1.0: Williams+09 quiescent, Whitaker+11 False
        assert williams09_uvj_classify(2.1, 1.55, redshift=1.0) == "quiescent"
        assert whitaker11_uvj_quiescent(2.1, 1.55, redshift=1.0) is False


# ---------------------------------------------------------------------------
# Arnouts et al. (2013) NUVrK classification
# ---------------------------------------------------------------------------


class TestArnouts13NUVrK:
    """Tests for Arnouts et al. (2013, A&A, 558, A67, Section 2.1, Eq. 1)."""

    def test_three_populations(self) -> None:
        assert arnouts13_nuvrk_classify(5.0, 0.6) == "quiescent"
        assert arnouts13_nuvrk_quiescent(5.0, 0.6) is True
        assert arnouts13_nuvrk_classify(2.0, 0.4) == "star_forming"
        assert arnouts13_nuvrk_quiescent(2.0, 0.4) is False
        assert arnouts13_nuvrk_classify(4.8, 1.5) == "dusty_star_forming"
        assert arnouts13_nuvrk_quiescent(4.8, 1.5) is False

    def test_strict_boundaries(self) -> None:
        assert arnouts13_nuvrk_classify(ARNOUTS13_NUV_R_MIN, 0.2) == "star_forming"
        assert arnouts13_nuvrk_classify(5.5, ARNOUTS13_R_K_MAX) == "dusty_star_forming"
        rk = 0.8
        nuvr_on_diag = ARNOUTS13_SLOPE * rk + ARNOUTS13_INTERCEPT
        assert arnouts13_nuvrk_classify(nuvr_on_diag, rk) == "star_forming"

    def test_evaluate_returns_frozen_dataclass(self) -> None:
        res = arnouts13_nuvrk_evaluate(5.0, 0.6)
        assert isinstance(res, NUVrKClassification)
        assert res.category == "quiescent"
        assert res.diagonal_margin == pytest.approx(5.0 - (1.37 * 0.6 + 3.2))
        with pytest.raises(FrozenInstanceError):
            res.category = "star_forming"  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Bell et al. (2004) red-sequence color-magnitude separator
# ---------------------------------------------------------------------------


class TestBell04RedSequence:
    """Tests for Bell et al. (2004, ApJ, 608, 752, Eq. 2)."""

    def test_pivot_point_h1(self) -> None:
        # At h = 1.0, M_V = -20, z = 0: U - V = 1.15 exactly
        assert bell04_red_sequence_u_minus_v(-20.0, redshift=0.0, h=1.0) == pytest.approx(
            BELL04_INTERCEPT
        )

    def test_redshift_and_luminosity_trends(self) -> None:
        # Higher redshift -> bluer separator
        c_z0 = bell04_red_sequence_u_minus_v(-21.0, redshift=0.0, h=0.7)
        c_z1 = bell04_red_sequence_u_minus_v(-21.0, redshift=1.0, h=0.7)
        assert c_z1 - c_z0 == pytest.approx(-0.31)

        # Brighter galaxy (more negative M_V) -> redder separator
        c_faint = bell04_red_sequence_u_minus_v(-19.0, redshift=0.5, h=0.7)
        c_bright = bell04_red_sequence_u_minus_v(-22.0, redshift=0.5, h=0.7)
        assert c_bright - c_faint == pytest.approx(0.24)

    def test_explicit_formula_h07(self) -> None:
        mv = -21.0
        z = 0.6
        h = 0.7
        expected = 1.15 - 0.31 * z - 0.08 * (mv - 5.0 * math.log10(h) + 20.0)
        assert bell04_red_sequence_u_minus_v(mv, redshift=z, h=h) == pytest.approx(expected)


# ---------------------------------------------------------------------------
# Power-law K-corrections (Hogg et al. 2002)
# ---------------------------------------------------------------------------


class TestPowerlawKCorrection:
    """Tests for Hogg et al. (2002) exact AB-magnitude power-law K-corrections."""

    @pytest.mark.parametrize("alpha_nu", [-2.5, -1.0, -0.5, 0.0, 1.5])
    def test_zero_redshift_is_exact_zero(self, alpha_nu: float) -> None:
        k = powerlaw_k_correction_mag(0.0, alpha_nu=alpha_nu)
        assert k == 0.0
        assert math.copysign(1.0, k) == 1.0  # never -0.0

    @pytest.mark.parametrize("z", [0.0, 0.1, 0.5, 1.0, 3.0, 10.0])
    def test_alpha_minus_one_is_exact_zero(self, z: float) -> None:
        k = powerlaw_k_correction_mag(z, alpha_nu=-1.0)
        assert k == 0.0
        assert math.copysign(1.0, k) == 1.0

    def test_known_values(self) -> None:
        # Flat F_nu (alpha_nu = 0): K(z) = -2.5 * log10(1 + z)
        assert powerlaw_k_correction_mag(1.0, alpha_nu=0.0) == pytest.approx(
            -2.5 * math.log10(2.0)
        )
        # Default alpha_nu = -0.5: K(z) = -1.25 * log10(1 + z)
        assert powerlaw_k_correction_mag(3.0) == pytest.approx(-1.25 * math.log10(4.0))

    @pytest.mark.parametrize("z", [0.0, 0.5, 2.0, 6.0])
    def test_beta_minus_one_is_exact_zero(self, z: float) -> None:
        k = powerlaw_k_correction_from_beta_mag(z, -1.0)
        assert k == 0.0
        assert math.copysign(1.0, k) == 1.0

    @pytest.mark.parametrize("z", [0.0, 0.3, 1.0, 4.0, 9.0])
    @pytest.mark.parametrize("beta", [-3.0, -2.2, -2.0, -1.0, 0.0, 1.5])
    def test_beta_alpha_exact_equivalence(self, z: float, beta: float) -> None:
        k_beta = powerlaw_k_correction_from_beta_mag(z, beta)
        k_alpha = powerlaw_k_correction_mag(z, alpha_nu=-(beta + 2.0))
        assert k_beta == pytest.approx(k_alpha, abs=1e-15, rel=1e-15)


# ---------------------------------------------------------------------------
# Dust reddening color shift & vector
# ---------------------------------------------------------------------------


class TestDustReddening:
    """Tests for dust reddening color shifts and two-color reddening vectors."""

    def test_single_color_shift(self) -> None:
        # Bluer band 1 (k_U = 4.9, k_V = 3.1) -> positive reddening shift
        assert color_reddening_shift(0.25, 4.9, 3.1) == pytest.approx(0.45)
        # Zero E(B-V) -> exact 0.0
        zero = color_reddening_shift(0.0, 4.9, 3.1)
        assert zero == 0.0
        assert math.copysign(1.0, zero) == 1.0
        # Equal extinction curves -> exact 0.0
        assert color_reddening_shift(0.5, 3.1, 3.1) == 0.0
        # Reversed band order -> negative shift
        assert color_reddening_shift(0.2, 1.0, 3.1) == pytest.approx(-0.42)

    def test_reddening_vector(self) -> None:
        # Representative UVJ extinction curve values (k_U, k_V, k_J)
        vec = color_reddening_vector(0.3, k_y1=4.8, k_y2=3.1, k_x1=3.1, k_x2=0.9)
        assert isinstance(vec, ReddeningVector)
        assert vec.delta_color_y == pytest.approx(0.3 * 1.7)
        assert vec.delta_color_x == pytest.approx(0.3 * 2.2)
        assert vec.slope_dy_dx == pytest.approx(1.7 / 2.2)
        with pytest.raises(FrozenInstanceError):
            vec.ebv_mag = 0.5  # type: ignore[misc]

    def test_reddening_vector_vertical_slope_none(self) -> None:
        vec = color_reddening_vector(0.2, k_y1=4.8, k_y2=3.1, k_x1=2.0, k_x2=2.0)
        assert vec.delta_color_x == 0.0
        assert vec.slope_dy_dx is None


# ---------------------------------------------------------------------------
# Distance modulus & absolute magnitude inversion
# ---------------------------------------------------------------------------


class TestAbsoluteMagnitude:
    """Tests for distance modulus and apparent-to-absolute magnitude inversion."""

    def test_10_pc_identity(self) -> None:
        # D_L = 10 pc = 1e-5 Mpc -> mu = 0.0, so M == m_app identically
        assert distance_modulus_mag(1e-5) == 0.0
        assert absolute_mag_from_apparent(18.25, 1e-5) == 18.25

    @pytest.mark.parametrize(
        ("dl_mpc", "expected_mu"),
        [
            (1e-5, 0.0),
            (1.0, 25.0),
            (10.0, 30.0),
            (100.0, 35.0),
            (1000.0, 40.0),
        ],
    )
    def test_distance_modulus_decades(self, dl_mpc: float, expected_mu: float) -> None:
        assert distance_modulus_mag(dl_mpc) == pytest.approx(expected_mu)

    def test_k_correction_and_extinction_signs(self) -> None:
        # M = m - mu - K - A_ext
        m_abs = absolute_mag_from_apparent(
            22.0, 1000.0, k_corr_mag=0.35, a_ext_mag=0.15
        )
        assert m_abs == pytest.approx(22.0 - 40.0 - 0.35 - 0.15)

    def test_evaluate_absolute_mag_summary(self) -> None:
        summary = evaluate_absolute_mag(21.5, 100.0, k_corr_mag=-0.2, a_ext_mag=0.1)
        assert isinstance(summary, AbsoluteMagnitudeSummary)
        assert summary.distance_modulus_mag == pytest.approx(35.0)
        assert summary.absolute_mag == pytest.approx(21.5 - 35.0 - (-0.2) - 0.1)
        with pytest.raises(FrozenInstanceError):
            summary.absolute_mag = -20.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Strict input validation
# ---------------------------------------------------------------------------


class TestInputValidation:
    """Tests for strict type, finiteness, and domain validation."""

    @pytest.mark.parametrize("bad", [True, False, "1.0", None])
    def test_rejects_booleans_and_non_numbers(self, bad: object) -> None:
        with pytest.raises(TypeError):
            williams09_uvj_classify(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            williams09_uvj_classify(1.5, 1.0, redshift=bad)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            whitaker11_uvj_quiescent(1.5, bad)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            arnouts13_nuvrk_classify(bad, 0.5)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            bell04_red_sequence_u_minus_v(-20.0, h=bad)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            powerlaw_k_correction_mag(bad)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            powerlaw_k_correction_from_beta_mag(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            color_reddening_shift(bad, 4.0, 3.0)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            absolute_mag_from_apparent(20.0, bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("nonfinite", [math.nan, math.inf, -math.inf])
    def test_rejects_nonfinite(self, nonfinite: float) -> None:
        with pytest.raises(ValueError):
            williams09_uvj_classify(nonfinite, 1.0)
        with pytest.raises(ValueError):
            whitaker11_uvj_quiescent(1.5, nonfinite)
        with pytest.raises(ValueError):
            arnouts13_nuvrk_classify(4.0, nonfinite)
        with pytest.raises(ValueError):
            bell04_red_sequence_u_minus_v(nonfinite)
        with pytest.raises(ValueError):
            powerlaw_k_correction_mag(1.0, alpha_nu=nonfinite)
        with pytest.raises(ValueError):
            powerlaw_k_correction_from_beta_mag(nonfinite, -2.0)
        with pytest.raises(ValueError):
            color_reddening_shift(0.1, nonfinite, 3.0)
        with pytest.raises(ValueError):
            absolute_mag_from_apparent(nonfinite, 10.0)

    def test_rejects_out_of_domain(self) -> None:
        with pytest.raises(ValueError):
            williams09_uvj_classify(1.5, 1.0, redshift=-0.01)
        with pytest.raises(ValueError):
            whitaker11_uvj_quiescent(1.5, 1.0, redshift=-0.1)
        with pytest.raises(ValueError):
            bell04_red_sequence_u_minus_v(-20.0, redshift=-0.5)
        with pytest.raises(ValueError):
            bell04_red_sequence_u_minus_v(-20.0, h=0.0)
        with pytest.raises(ValueError):
            bell04_red_sequence_u_minus_v(-20.0, h=-0.7)
        with pytest.raises(ValueError):
            powerlaw_k_correction_mag(-0.1)
        with pytest.raises(ValueError):
            powerlaw_k_correction_from_beta_mag(-0.1, -2.0)
        with pytest.raises(ValueError):
            color_reddening_shift(-0.01, 4.9, 3.1)
        with pytest.raises(ValueError):
            color_reddening_vector(-0.01, k_y1=4.8, k_y2=3.1, k_x1=3.1, k_x2=0.9)
        with pytest.raises(ValueError):
            distance_modulus_mag(0.0)
        with pytest.raises(ValueError):
            distance_modulus_mag(-10.0)
        with pytest.raises(ValueError):
            absolute_mag_from_apparent(20.0, 0.0)

    def test_accepts_integers(self) -> None:
        assert williams09_uvj_classify(2, 1, redshift=1) == "quiescent"
        assert whitaker11_uvj_quiescent(2, 1, redshift=1) is True
        assert arnouts13_nuvrk_classify(5, 1) == "quiescent"
        assert powerlaw_k_correction_mag(0, alpha_nu=-1) == 0.0
        assert powerlaw_k_correction_from_beta_mag(0, -1) == 0.0
        assert color_reddening_shift(1, 5, 3) == 2.0
        assert absolute_mag_from_apparent(25, 1) == 0.0
