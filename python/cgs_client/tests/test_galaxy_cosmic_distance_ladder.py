"""Unit tests for ``cgs_client.galaxy_cosmic_distance_ladder``."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError
from typing import Any

import pytest

from cgs_client.galaxy_cosmic_distance_ladder import (
    CCHP_TRGB_MI_ABS_MAG,
    SHOES_CEPHEID_GAMMA_Z,
    SHOES_CEPHEID_SLOPE,
    SHOES_CEPHEID_ZP_10D,
    SHOES_WFC3_R_HVI,
    CepheidDistanceResult,
    DistanceLadderAnchor,
    MegamaserDistanceResult,
    cepheid_distance_summary,
    cepheid_leavitt_abs_mag,
    distance_modulus_from_mpc,
    distance_mpc_from_modulus,
    distance_pc_to_parallax_mas,
    inverse_variance_weighted_modulus,
    megamaser_distance_summary,
    megamaser_keplerian_distance_mpc,
    parallax_mas_to_distance_pc,
    sbf_distance_modulus,
    trgb_distance_modulus,
    wesenheit_magnitude,
)


class TestWesenheitMagnitude:
    """Tests for Madore (1982) reddening-free Wesenheit magnitude."""

    def test_default_shoes_hvi_formula(self) -> None:
        w = wesenheit_magnitude(15.2, 1.5)
        assert math.isclose(w, 15.2 - SHOES_WFC3_R_HVI * 1.5, rel_tol=0.0, abs_tol=1e-15)

    @pytest.mark.parametrize(
        ("r_coeff", "e_color"),
        [
            (0.386, 0.25),
            (0.386, 1.40),
            (1.55, 0.60),
            (3.1, 0.15),
        ],
    )
    def test_exact_dust_reddening_invariance(self, r_coeff: float, e_color: float) -> None:
        m_unreddened = 18.42
        color_unreddened = 1.18
        a_primary = r_coeff * e_color

        w_intrinsic = wesenheit_magnitude(m_unreddened, color_unreddened, r_coeff=r_coeff)
        w_reddened = wesenheit_magnitude(
            m_unreddened + a_primary,
            color_unreddened + e_color,
            r_coeff=r_coeff,
        )
        assert math.isclose(w_reddened, w_intrinsic, rel_tol=0.0, abs_tol=1e-13)

    def test_zero_r_coeff_returns_primary_mag(self) -> None:
        assert wesenheit_magnitude(21.75, 2.3, r_coeff=0.0) == 21.75

    @pytest.mark.parametrize(
        ("m_primary", "color_mag", "r_coeff"),
        [
            (True, 1.0, 0.386),
            (15.0, False, 0.386),
            (15.0, 1.0, True),
            (float("nan"), 1.0, 0.386),
            (15.0, float("inf"), 0.386),
            (15.0, 1.0, float("-inf")),
            ("15.0", 1.0, 0.386),
            (1.0, 1e308, 1e10),
        ],
    )
    def test_invalid_inputs_rejected(
        self,
        m_primary: Any,
        color_mag: Any,
        r_coeff: Any,
    ) -> None:
        with pytest.raises(ValueError):
            wesenheit_magnitude(m_primary, color_mag, r_coeff=r_coeff)


class TestCepheidLeavittAbsMag:
    """Tests for SH0ES Cepheid Leavitt-Wesenheit PLZ relation."""

    def test_exact_zeropoint_at_10d_solar(self) -> None:
        m_w = cepheid_leavitt_abs_mag(10.0, metallicity_dex=0.0)
        assert m_w == SHOES_CEPHEID_ZP_10D

    def test_longer_period_is_brighter(self) -> None:
        m_3d = cepheid_leavitt_abs_mag(3.0)
        m_10d = cepheid_leavitt_abs_mag(10.0)
        m_30d = cepheid_leavitt_abs_mag(30.0)
        m_100d = cepheid_leavitt_abs_mag(100.0)
        assert m_3d > m_10d > m_30d > m_100d
        assert math.isclose(m_100d - m_10d, SHOES_CEPHEID_SLOPE, rel_tol=0.0, abs_tol=1e-14)

    def test_metallicity_term(self) -> None:
        m_solar = cepheid_leavitt_abs_mag(10.0, metallicity_dex=0.0)
        m_metal_rich = cepheid_leavitt_abs_mag(10.0, metallicity_dex=0.2)
        m_metal_poor = cepheid_leavitt_abs_mag(10.0, metallicity_dex=-0.3)
        assert math.isclose(
            m_metal_rich - m_solar,
            0.2 * SHOES_CEPHEID_GAMMA_Z,
            rel_tol=0.0,
            abs_tol=1e-15,
        )
        assert m_metal_rich < m_solar < m_metal_poor

    def test_custom_parameters(self) -> None:
        m_w = cepheid_leavitt_abs_mag(
            100.0,
            zp_10d=-6.0,
            slope=-3.2,
            gamma_z=-0.25,
            metallicity_dex=0.4,
        )
        assert math.isclose(m_w, -6.0 - 3.2 - 0.1, rel_tol=0.0, abs_tol=1e-15)

    @pytest.mark.parametrize(
        "bad_period",
        [0.0, -10.0, float("nan"), float("inf"), True, False, "10"],
    )
    def test_invalid_period_rejected(self, bad_period: Any) -> None:
        with pytest.raises(ValueError):
            cepheid_leavitt_abs_mag(bad_period)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"zp_10d": float("nan")},
            {"slope": True},
            {"gamma_z": float("inf")},
            {"metallicity_dex": False},
        ],
    )
    def test_invalid_optional_kwargs_rejected(self, kwargs: dict[str, Any]) -> None:
        with pytest.raises(ValueError):
            cepheid_leavitt_abs_mag(10.0, **kwargs)


class TestTRGBAndDistanceModulus:
    """Tests for Freedman et al. (2019) TRGB modulus and Mpc conversions."""

    def test_trgb_default_calibration(self) -> None:
        # LMC-like: m_I^TRGB ~ 14.53, A_I ~ 0.10 -> mu ~ 18.477
        mu = trgb_distance_modulus(14.53, a_i_mag=0.10)
        assert math.isclose(mu, (14.53 - 0.10) - CCHP_TRGB_MI_ABS_MAG, rel_tol=0.0, abs_tol=1e-14)
        assert math.isclose(distance_mpc_from_modulus(mu), 0.0496, rel_tol=1e-2)

    def test_trgb_zero_extinction_default(self) -> None:
        mu = trgb_distance_modulus(25.35)
        assert math.isclose(mu, 25.35 - (-4.047), rel_tol=0.0, abs_tol=1e-14)

    def test_trgb_negative_extinction_rejected(self) -> None:
        with pytest.raises(ValueError, match="non-negative"):
            trgb_distance_modulus(25.0, a_i_mag=-0.01)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"a_i_mag": True},
            {"a_i_mag": float("nan")},
            {"m_i_abs_trgb": float("inf")},
            {"m_i_abs_trgb": False},
        ],
    )
    def test_trgb_invalid_inputs_rejected(self, kwargs: dict[str, Any]) -> None:
        with pytest.raises(ValueError):
            trgb_distance_modulus(25.0, **kwargs)

    def test_distance_mpc_known_values(self) -> None:
        assert math.isclose(distance_mpc_from_modulus(25.0), 1.0, rel_tol=0.0, abs_tol=1e-15)
        assert math.isclose(distance_mpc_from_modulus(30.0), 10.0, rel_tol=0.0, abs_tol=1e-14)
        assert math.isclose(distance_mpc_from_modulus(20.0), 0.1, rel_tol=0.0, abs_tol=1e-15)

    @pytest.mark.parametrize("d_mpc", [0.001, 0.05, 0.78, 7.576, 16.5, 100.0, 1000.0])
    def test_distance_modulus_roundtrip(self, d_mpc: float) -> None:
        mu = distance_modulus_from_mpc(d_mpc)
        d_back = distance_mpc_from_modulus(mu)
        assert math.isclose(d_back, d_mpc, rel_tol=1e-13)

    @pytest.mark.parametrize("bad_mu", [True, False, float("nan"), float("inf"), 5000.0, -5000.0])
    def test_distance_mpc_invalid_or_overflow_rejected(self, bad_mu: Any) -> None:
        with pytest.raises(ValueError):
            distance_mpc_from_modulus(bad_mu)

    @pytest.mark.parametrize("bad_d", [0.0, -1.0, True, float("nan"), float("inf")])
    def test_distance_modulus_invalid_rejected(self, bad_d: Any) -> None:
        with pytest.raises(ValueError):
            distance_modulus_from_mpc(bad_d)


class TestParallaxConversions:
    """Tests for exact parallax [mas] <-> distance [pc] conversions."""

    def test_exact_anchor_1mas_1000pc(self) -> None:
        assert parallax_mas_to_distance_pc(1.0) == 1000.0
        assert distance_pc_to_parallax_mas(1000.0) == 1.0

    @pytest.mark.parametrize("plx_mas", [0.01, 0.25, 1.0, 10.0, 768.07])
    def test_exact_roundtrip(self, plx_mas: float) -> None:
        d_pc = parallax_mas_to_distance_pc(plx_mas)
        plx_back = distance_pc_to_parallax_mas(d_pc)
        assert math.isclose(plx_back, plx_mas, rel_tol=1e-14)

    @pytest.mark.parametrize("bad_val", [0.0, -0.5, True, False, float("nan"), float("inf"), "1.0"])
    def test_invalid_inputs_rejected(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            parallax_mas_to_distance_pc(bad_val)
        with pytest.raises(ValueError):
            distance_pc_to_parallax_mas(bad_val)


class TestMegamaserKeplerianDistance:
    """Tests for Humphreys et al. (2013) geometric water-megamaser distance."""

    def test_ngc4258_benchmark(self) -> None:
        # NGC 4258-like maser disk: v ~ 1080 km/s, a ~ 8.6-9.0 km/s/yr, theta ~ 3.8 mas
        d_a90 = megamaser_keplerian_distance_mpc(1080.0, 9.0, 3.8)
        d_a86 = megamaser_keplerian_distance_mpc(1080.0, 8.6, 3.8)
        assert 7.15 <= d_a90 <= 7.25
        assert 7.45 <= d_a86 <= 7.60

    def test_exact_scaling_laws(self) -> None:
        d0 = megamaser_keplerian_distance_mpc(1000.0, 8.0, 4.0)
        assert math.isclose(
            megamaser_keplerian_distance_mpc(2000.0, 8.0, 4.0),
            4.0 * d0,
            rel_tol=1e-14,
        )
        assert math.isclose(
            megamaser_keplerian_distance_mpc(1000.0, 16.0, 4.0),
            0.5 * d0,
            rel_tol=1e-14,
        )
        assert math.isclose(
            megamaser_keplerian_distance_mpc(1000.0, 8.0, 8.0),
            0.5 * d0,
            rel_tol=1e-14,
        )

    def test_megamaser_summary_ngc4258(self) -> None:
        res = megamaser_distance_summary(1080.0, 8.6, 3.8)
        assert isinstance(res, MegamaserDistanceResult)
        assert 7.45 <= res.distance_mpc <= 7.60
        assert 0.13 <= res.disk_radius_pc <= 0.15
        assert 29.35 <= res.distance_modulus_mag <= 29.45
        assert 3.5e7 <= res.bh_mass_msun <= 4.1e7
        with pytest.raises(FrozenInstanceError):
            res.distance_mpc = 8.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        ("v_rot", "accel", "theta"),
        [
            (0.0, 9.0, 3.8),
            (-1080.0, 9.0, 3.8),
            (1080.0, 0.0, 3.8),
            (1080.0, -9.0, 3.8),
            (1080.0, 9.0, 0.0),
            (1080.0, 9.0, -3.8),
            (True, 9.0, 3.8),
            (1080.0, False, 3.8),
            (1080.0, 9.0, float("nan")),
            (1080.0, float("inf"), 3.8),
        ],
    )
    def test_invalid_inputs_rejected(self, v_rot: Any, accel: Any, theta: Any) -> None:
        with pytest.raises(ValueError):
            megamaser_keplerian_distance_mpc(v_rot, accel, theta)


class TestSBFDistanceModulus:
    """Tests for Tonry & Schneider (1988) SBF distance modulus."""

    def test_virgo_elliptical_example(self) -> None:
        mu = sbf_distance_modulus(29.5, -1.6)
        assert math.isclose(mu, 31.1, rel_tol=0.0, abs_tol=1e-14)
        assert math.isclose(distance_mpc_from_modulus(mu), 16.595869, rel_tol=1e-5)

    @pytest.mark.parametrize(
        ("m_obs", "m_abs"),
        [
            (True, -1.6),
            (29.5, False),
            (float("nan"), -1.6),
            (29.5, float("inf")),
            ("29.5", -1.6),
        ],
    )
    def test_invalid_inputs_rejected(self, m_obs: Any, m_abs: Any) -> None:
        with pytest.raises(ValueError):
            sbf_distance_modulus(m_obs, m_abs)


class TestCompositeHelpers:
    """Tests for CepheidDistanceResult and inverse-variance anchor combination."""

    def test_cepheid_distance_summary_reddening_invariance(self) -> None:
        e_vi = 0.45
        a_h = SHOES_WFC3_R_HVI * e_vi
        res_clean = cepheid_distance_summary(
            period_days=25.0,
            m_primary=22.4,
            color_mag=1.2,
            metallicity_dex=0.05,
        )
        res_dusty = cepheid_distance_summary(
            period_days=25.0,
            m_primary=22.4 + a_h,
            color_mag=1.2 + e_vi,
            metallicity_dex=0.05,
        )
        assert isinstance(res_clean, CepheidDistanceResult)
        assert math.isclose(
            res_clean.distance_modulus_mag,
            res_dusty.distance_modulus_mag,
            rel_tol=0.0,
            abs_tol=1e-13,
        )
        assert math.isclose(res_clean.distance_mpc, res_dusty.distance_mpc, rel_tol=1e-13)
        with pytest.raises(FrozenInstanceError):
            res_clean.distance_mpc = 1.0  # type: ignore[misc]

    def test_inverse_variance_weighted_modulus(self) -> None:
        a1 = DistanceLadderAnchor(
            name="NGC 4258",
            method="megamaser",
            distance_modulus_mag=29.397,
            distance_mpc=distance_mpc_from_modulus(29.397),
            sigma_mu_mag=0.032,
        )
        a2 = DistanceLadderAnchor(
            name="NGC 4258",
            method="TRGB",
            distance_modulus_mag=29.40,
            distance_mpc=distance_mpc_from_modulus(29.40),
            sigma_mu_mag=0.050,
        )
        mu_single, sig_single = inverse_variance_weighted_modulus([a1])
        assert math.isclose(mu_single, 29.397, rel_tol=0.0, abs_tol=1e-15)
        assert math.isclose(sig_single, 0.032, rel_tol=0.0, abs_tol=1e-15)

        mu_comb, sig_comb = inverse_variance_weighted_modulus([a1, a2])
        assert 29.397 < mu_comb < 29.40
        assert sig_comb < min(a1.sigma_mu_mag, a2.sigma_mu_mag)

    def test_inverse_variance_validation(self) -> None:
        with pytest.raises(ValueError, match="non-empty"):
            inverse_variance_weighted_modulus([])

        bad_sigma = DistanceLadderAnchor("X", "SBF", 31.0, 15.85, 0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            inverse_variance_weighted_modulus([bad_sigma])

        with pytest.raises(ValueError, match="DistanceLadderAnchor"):
            inverse_variance_weighted_modulus(["not-an-anchor"])  # type: ignore[list-item]
