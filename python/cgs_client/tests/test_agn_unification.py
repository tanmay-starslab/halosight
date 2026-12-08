"""Tests for cgs_client.agn_unification."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import agn_unification as agn


INVALID_POSITIVE_INPUTS: list[Any] = [
    0,
    0.0,
    -1.0,
    -1e45,
    math.nan,
    math.inf,
    -math.inf,
    True,
    False,
    "1e45",
    None,
]


class TestDustSublimationRadius:
    """Tests for Barvainis (1987) graphite dust sublimation radius."""

    def test_canonical_pivot_exact(self) -> None:
        r_sub = agn.dust_sublimation_radius_pc(1.0e46, t_sub_k=1500.0)
        assert r_sub == pytest.approx(1.3, rel=1e-12)

    def test_default_temperature_matches_1500k(self) -> None:
        assert agn.dust_sublimation_radius_pc(1.0e46) == pytest.approx(1.3, rel=1e-12)

    def test_luminosity_sqrt_scaling(self) -> None:
        r1 = agn.dust_sublimation_radius_pc(1.0e44)
        r2 = agn.dust_sublimation_radius_pc(1.0e46)
        assert r2 / r1 == pytest.approx(10.0, rel=1e-12)

    def test_temperature_power_law_scaling(self) -> None:
        r_1500 = agn.dust_sublimation_radius_pc(1.0e46, t_sub_k=1500.0)
        r_1800 = agn.dust_sublimation_radius_pc(1.0e46, t_sub_k=1800.0)
        expected_ratio = (1800.0 / 1500.0) ** (-2.8)
        assert r_1800 / r_1500 == pytest.approx(expected_ratio, rel=1e-12)
        assert r_1800 < r_1500

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_invalid_luminosity_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            agn.dust_sublimation_radius_pc(bad)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_invalid_temperature_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            agn.dust_sublimation_radius_pc(1.0e46, t_sub_k=bad)


class TestAlphaOx:
    """Tests for Tananbaum et al. (1979) and Just et al. (2007) alpha_ox."""

    def test_equal_luminosities_give_zero(self) -> None:
        assert agn.alpha_ox_from_luminosities(1.0e30, 1.0e30) == pytest.approx(0.0, abs=1e-15)

    def test_typical_quasar_range(self) -> None:
        # L_2keV / L_2500 = 1e-4 -> alpha_ox = -4 * 0.3838 = -1.5352
        alpha_ox = agn.alpha_ox_from_luminosities(1.0e30, 1.0e26)
        assert alpha_ox == pytest.approx(-1.5352, rel=1e-12)
        assert -1.8 <= alpha_ox <= -1.1

    def test_scale_invariance(self) -> None:
        a1 = agn.alpha_ox_from_luminosities(2.5e30, 4.0e26)
        a2 = agn.alpha_ox_from_luminosities(2.5e-15, 4.0e-19)
        assert a1 == pytest.approx(a2, rel=1e-12)

    def test_monotonic_in_xray_luminosity(self) -> None:
        a_weak = agn.alpha_ox_from_luminosities(1.0e30, 1.0e25)
        a_strong = agn.alpha_ox_from_luminosities(1.0e30, 1.0e27)
        assert a_strong > a_weak

    def test_just07_at_1e30(self) -> None:
        alpha_ox = agn.just07_alpha_ox_from_l2500(1.0e30)
        assert alpha_ox == pytest.approx(-1.495, rel=1e-12)
        assert alpha_ox == pytest.approx(-1.50, abs=0.01)

    def test_just07_slope_per_decade(self) -> None:
        a_29 = agn.just07_alpha_ox_from_l2500(1.0e29)
        a_30 = agn.just07_alpha_ox_from_l2500(1.0e30)
        a_31 = agn.just07_alpha_ox_from_l2500(1.0e31)
        assert (a_30 - a_29) == pytest.approx(-0.140, rel=1e-12)
        assert (a_31 - a_30) == pytest.approx(-0.140, rel=1e-12)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_invalid_inputs_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            agn.alpha_ox_from_luminosities(bad, 1.0e26)
        with pytest.raises(ValueError):
            agn.alpha_ox_from_luminosities(1.0e30, bad)
        with pytest.raises(ValueError):
            agn.just07_alpha_ox_from_l2500(bad)


class TestKellermannRadioLoudness:
    """Tests for Kellermann et al. (1989) radio loudness."""

    def test_radio_loud_threshold_boundary(self) -> None:
        r_eq, label_eq = agn.kellermann_radio_loudness(10.0, 1.0)
        assert r_eq == pytest.approx(10.0, rel=1e-12)
        assert label_eq == "radio-loud"

        r_below, label_below = agn.kellermann_radio_loudness(9.999, 1.0)
        assert r_below == pytest.approx(9.999, rel=1e-12)
        assert label_below == "radio-quiet"

    def test_radio_loud_and_quiet_examples(self) -> None:
        r_loud, cls_loud = agn.kellermann_radio_loudness(500.0, 2.0)
        assert r_loud == pytest.approx(250.0, rel=1e-12)
        assert cls_loud == "radio-loud"

        r_quiet, cls_quiet = agn.kellermann_radio_loudness(0.5, 2.0)
        assert r_quiet == pytest.approx(0.25, rel=1e-12)
        assert cls_quiet == "radio-quiet"

    def test_unit_invariance(self) -> None:
        r1, c1 = agn.kellermann_radio_loudness(12.0, 0.8)
        r2, c2 = agn.kellermann_radio_loudness(12.0e-26, 0.8e-26)
        assert r1 == pytest.approx(r2, rel=1e-12)
        assert c1 == c2

    def test_classify_dataclass_frozen(self) -> None:
        res = agn.classify_radio_loudness(25.0, 1.0)
        assert isinstance(res, agn.RadioLoudnessResult)
        assert res.radio_loudness_r == pytest.approx(25.0, rel=1e-12)
        assert res.classification == "radio-loud"
        assert res.f_nu_5ghz == 25.0
        assert res.f_nu_4400a == 1.0
        with pytest.raises(FrozenInstanceError):
            res.radio_loudness_r = 5.0  # type: ignore[misc]

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_invalid_fluxes_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            agn.kellermann_radio_loudness(bad, 1.0)
        with pytest.raises(ValueError):
            agn.kellermann_radio_loudness(1.0, bad)
        with pytest.raises(ValueError):
            agn.classify_radio_loudness(bad, 1.0)
        with pytest.raises(ValueError):
            agn.classify_radio_loudness(1.0, bad)


class TestBolometricCorrections:
    """Tests for Marconi et al. (2004) and Richards et al. (2006) bolometric corrections."""

    def test_marconi04_at_1e12_lsun(self) -> None:
        l_bol = 1.0e12 * agn.L_SUN_ERG_S
        kx = agn.marconi04_xray_bolometric_correction(l_bol)
        expected = 10.0**1.54
        assert kx == pytest.approx(expected, rel=1e-12)
        assert kx == pytest.approx(34.7, abs=0.1)

    def test_marconi04_polynomial_exact(self) -> None:
        # At L_bol = 1e13 L_sun -> cal_L = +1.0
        l_bol_hi = 1.0e13 * agn.L_SUN_ERG_S
        expected_hi = 10.0 ** (1.54 + 0.24 + 0.012 - 0.0015)
        assert agn.marconi04_xray_bolometric_correction(l_bol_hi) == pytest.approx(expected_hi, rel=1e-12)

        # At L_bol = 1e10 L_sun -> cal_L = -2.0
        l_bol_lo = 1.0e10 * agn.L_SUN_ERG_S
        expected_lo = 10.0 ** (1.54 - 0.48 + 0.048 + 0.012)
        assert agn.marconi04_xray_bolometric_correction(l_bol_lo) == pytest.approx(expected_lo, rel=1e-12)

    def test_marconi04_monotonic_across_agn_range(self) -> None:
        lums = [1.0e43, 1.0e44, 1.0e45, 1.0e46, 1.0e47]
        kxs = [agn.marconi04_xray_bolometric_correction(l) for l in lums]
        assert kxs == sorted(kxs)
        assert kxs[0] > 5.0
        assert kxs[-1] > 50.0

    def test_richards06_optical_bolometric_luminosity(self) -> None:
        l_bol = agn.richards06_optical_bolometric_luminosity_erg_s(1.0e45)
        assert l_bol == pytest.approx(10.3e45, rel=1e-12)
        l_bol_custom = agn.richards06_optical_bolometric_luminosity_erg_s(1.0e45, bc_5100=9.26)
        assert l_bol_custom == pytest.approx(9.26e45, rel=1e-12)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_invalid_inputs_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            agn.marconi04_xray_bolometric_correction(bad)
        with pytest.raises(ValueError):
            agn.richards06_optical_bolometric_luminosity_erg_s(bad)
        with pytest.raises(ValueError):
            agn.richards06_optical_bolometric_luminosity_erg_s(1.0e45, bc_5100=bad)


class TestFundamentalPlane:
    """Tests for Merloni, Heinz & di Matteo (2003) Fundamental Plane."""

    def test_exact_analytic_value(self) -> None:
        # log10 L_R = 0.60 * 42 + 0.78 * 8 + 7.33 = 38.77
        l_r = agn.fundamental_plane_radio_luminosity_erg_s(1.0e42, 1.0e8)
        assert l_r == pytest.approx(10.0**38.77, rel=1e-12)

    def test_xray_and_mass_scaling_exponents(self) -> None:
        l_r_base = agn.fundamental_plane_radio_luminosity_erg_s(1.0e42, 1.0e8)
        l_r_10x_lx = agn.fundamental_plane_radio_luminosity_erg_s(1.0e43, 1.0e8)
        l_r_10x_m = agn.fundamental_plane_radio_luminosity_erg_s(1.0e42, 1.0e9)
        assert math.log10(l_r_10x_lx / l_r_base) == pytest.approx(0.60, rel=1e-12)
        assert math.log10(l_r_10x_m / l_r_base) == pytest.approx(0.78, rel=1e-12)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_invalid_inputs_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            agn.fundamental_plane_radio_luminosity_erg_s(bad, 1.0e8)
        with pytest.raises(ValueError):
            agn.fundamental_plane_radio_luminosity_erg_s(1.0e42, bad)


class TestSummarizeAGNUnification:
    """Tests for AGNUnificationSummary frozen bundle."""

    def test_minimal_summary(self) -> None:
        summary = agn.summarize_agn_unification(1.0e46)
        assert isinstance(summary, agn.AGNUnificationSummary)
        assert summary.l_bol_erg_s == pytest.approx(1.0e46, rel=1e-12)
        assert summary.dust_sublimation_radius_pc == pytest.approx(1.3, rel=1e-12)
        expected_kx = agn.marconi04_xray_bolometric_correction(1.0e46)
        assert summary.xray_bolometric_correction == pytest.approx(expected_kx, rel=1e-12)
        assert summary.l_x_2_10_erg_s == pytest.approx(1.0e46 / expected_kx, rel=1e-12)
        assert summary.alpha_ox_expected is None
        assert summary.fundamental_plane_l_r_erg_s is None
        with pytest.raises(FrozenInstanceError):
            summary.l_bol_erg_s = 2.0e46  # type: ignore[misc]

    def test_full_summary_with_optional_inputs(self) -> None:
        summary = agn.summarize_agn_unification(
            1.0e46,
            m_bh_msun=1.0e9,
            l_nu_2500_erg_s_hz=1.0e30,
            t_sub_k=1500.0,
            uv_fraction=0.25,
        )
        assert summary.dust_sublimation_radius_pc == pytest.approx(1.3 * 0.5, rel=1e-12)
        assert summary.alpha_ox_expected == pytest.approx(-1.495, rel=1e-12)
        expected_lr = agn.fundamental_plane_radio_luminosity_erg_s(summary.l_x_2_10_erg_s, 1.0e9)
        assert summary.fundamental_plane_l_r_erg_s == pytest.approx(expected_lr, rel=1e-12)

    def test_invalid_uv_fraction_rejected(self) -> None:
        with pytest.raises(ValueError):
            agn.summarize_agn_unification(1.0e46, uv_fraction=1.5)
        with pytest.raises(ValueError):
            agn.summarize_agn_unification(1.0e46, uv_fraction=0.0)
        with pytest.raises(ValueError):
            agn.summarize_agn_unification(1.0e46, uv_fraction=True)  # type: ignore[arg-type]


def test_public_all_exports_exist() -> None:
    for symbol in agn.__all__:
        assert hasattr(agn, symbol)
