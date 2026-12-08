"""Unit tests for ``cgs_client.galaxy_cosmic_xray_binaries_ulx``."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.galaxy_cosmic_xray_binaries_ulx import (
    DEFAULT_DISK_R_IN_RG,
    DEFAULT_KING09_MDOT_CRIT,
    DEFAULT_MU_E,
    DEFAULT_SLIM_DISK_COEFF_A,
    HLX_LUMINOSITY_THRESHOLD_ERG_S,
    L_EDD_HYDROGEN_PER_MSUN_ERG_S,
    SPHERIZATION_COEFF,
    ULX_LUMINOSITY_THRESHOLD_ERG_S,
    ULXAccretionState,
    ULXParameters,
    classify_ulx_regime,
    eddington_luminosity_erg_s,
    gravitational_radius_cm,
    imbh_min_mass_eddington_msun,
    king09_beaming_factor,
    slim_disk_eddington_luminosity_ratio,
    spherization_radius_rg,
    ulx_accretion_state,
    ulx_apparent_luminosity_erg_s,
)

INVALID_POSITIVE_VALUES: list[Any] = [
    0.0,
    -1.0,
    -1e-12,
    float("nan"),
    float("inf"),
    float("-inf"),
    True,
    False,
    "10.0",
    None,
]


class TestPhysicalBaselines:
    """Verify Eddington luminosity and gravitational radius baselines."""

    def test_eddington_luminosity_hydrogen_and_solar(self) -> None:
        l_edd_h = eddington_luminosity_erg_s(1.0, mu_e=1.0)
        assert l_edd_h == pytest.approx(L_EDD_HYDROGEN_PER_MSUN_ERG_S, rel=1e-12)
        assert l_edd_h == pytest.approx(1.257e38, rel=1e-3)

        l_edd_solar = eddington_luminosity_erg_s(1.0)
        assert l_edd_solar == pytest.approx(DEFAULT_MU_E * l_edd_h, rel=1e-12)
        assert l_edd_solar == pytest.approx(1.471e38, rel=1e-3)

    def test_eddington_luminosity_linear_in_mass(self) -> None:
        l1 = eddington_luminosity_erg_s(1.0)
        l10 = eddington_luminosity_erg_s(10.0)
        assert l10 == pytest.approx(10.0 * l1, rel=1e-12)

    def test_gravitational_radius_solar_mass(self) -> None:
        rg_1 = gravitational_radius_cm(1.0)
        assert rg_1 == pytest.approx(1.476625e5, rel=1e-5)
        assert gravitational_radius_cm(10.0) == pytest.approx(10.0 * rg_1, rel=1e-12)


class TestSlimDiskLuminosityRatio:
    """Tests for Shakura-Sunyaev / Poutanen et al. slim-disk radiative output."""

    def test_sub_eddington_linear(self) -> None:
        for mdot in (1e-4, 0.1, 0.5, 1.0):
            assert slim_disk_eddington_luminosity_ratio(mdot) == pytest.approx(mdot, rel=1e-12)

    def test_continuity_at_eddington(self) -> None:
        eps = 1e-9
        left = slim_disk_eddington_luminosity_ratio(1.0 - eps)
        at_one = slim_disk_eddington_luminosity_ratio(1.0)
        right = slim_disk_eddington_luminosity_ratio(1.0 + eps)
        assert at_one == pytest.approx(1.0, rel=1e-12)
        assert left == pytest.approx(at_one, abs=1e-8)
        assert right == pytest.approx(at_one, abs=1e-8)

    def test_super_eddington_logarithmic(self) -> None:
        mdot = 30.0
        expected = 1.0 + DEFAULT_SLIM_DISK_COEFF_A * math.log(mdot)
        assert slim_disk_eddington_luminosity_ratio(mdot) == pytest.approx(expected, rel=1e-12)

        custom = slim_disk_eddington_luminosity_ratio(math.e, coeff_a=0.75)
        assert custom == pytest.approx(1.75, rel=1e-12)

    def test_strictly_monotonically_increasing(self) -> None:
        grid = [0.01, 0.2, 0.8, 1.0, 1.5, 5.0, 10.0, 30.0, 100.0]
        vals = [slim_disk_eddington_luminosity_ratio(m) for m in grid]
        assert all(a < b for a, b in zip(vals[:-1], vals[1:], strict=True))

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_validation(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            slim_disk_eddington_luminosity_ratio(bad)
        with pytest.raises(ValueError):
            slim_disk_eddington_luminosity_ratio(10.0, coeff_a=bad)


class TestKing09BeamingFactor:
    """Tests for King (2009, Eq. 8) geometric funnel beaming factor."""

    def test_unbeamed_below_and_at_critical(self) -> None:
        for mdot in (0.1, 1.0, 5.0, DEFAULT_KING09_MDOT_CRIT):
            assert king09_beaming_factor(mdot) == 1.0

    def test_continuity_at_mdot_crit(self) -> None:
        eps = 1e-9
        crit = DEFAULT_KING09_MDOT_CRIT
        assert king09_beaming_factor(crit - eps) == 1.0
        assert king09_beaming_factor(crit) == 1.0
        assert king09_beaming_factor(crit + eps) == pytest.approx(1.0, rel=1e-8)

    def test_beamed_inverse_square_scaling(self) -> None:
        mdot = 30.0
        expected = (8.5 / 30.0) ** 2
        b = king09_beaming_factor(mdot)
        assert 0.0 < b < 1.0
        assert b == pytest.approx(expected, rel=1e-12)
        assert b == pytest.approx(72.25 / 900.0, rel=1e-12)

    def test_custom_mdot_crit(self) -> None:
        assert king09_beaming_factor(5.0, mdot_crit=5.0) == 1.0
        assert king09_beaming_factor(10.0, mdot_crit=5.0) == pytest.approx(0.25, rel=1e-12)

    def test_monotonically_decreasing_above_crit(self) -> None:
        grid = [8.5, 10.0, 20.0, 50.0, 100.0]
        vals = [king09_beaming_factor(m) for m in grid]
        assert all(a > b for a, b in zip(vals[:-1], vals[1:], strict=True))

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_validation(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            king09_beaming_factor(bad)
        with pytest.raises(ValueError):
            king09_beaming_factor(20.0, mdot_crit=bad)


class TestULXApparentLuminosity:
    """Tests for apparent isotropic-equivalent ULX luminosity."""

    def test_stellar_bh_and_ns_ulx_benchmarks(self) -> None:
        # 10 Msun black hole at mdot = 30 easily exceeds 1e40 erg/s.
        l_bh = ulx_apparent_luminosity_erg_s(10.0, 30.0)
        assert l_bh > 1.0e40
        assert classify_ulx_regime(l_bh) == "ulx"

        # 1.4 Msun neutron star at mdot = 30 reaches well into the ULX regime,
        # and at mdot = 35 exceeds 1e40 erg/s.
        l_ns_30 = ulx_apparent_luminosity_erg_s(1.4, 30.0)
        assert l_ns_30 > ULX_LUMINOSITY_THRESHOLD_ERG_S
        assert classify_ulx_regime(l_ns_30) == "ulx"
        assert ulx_apparent_luminosity_erg_s(1.4, 35.0) > 1.0e40

        # Strongly super-Eddington 10 Msun BH can appear hyperluminous (HLX).
        l_hlx = ulx_apparent_luminosity_erg_s(10.0, 45.0)
        assert l_hlx >= HLX_LUMINOSITY_THRESHOLD_ERG_S
        assert classify_ulx_regime(l_hlx) == "hlx_hyperluminous"

    def test_exact_formula_identity(self) -> None:
        m_msun = 7.5
        mdot = 22.0
        l_edd = eddington_luminosity_erg_s(m_msun, mu_e=1.15)
        l_ratio = slim_disk_eddington_luminosity_ratio(mdot, coeff_a=0.7)
        b = king09_beaming_factor(mdot, mdot_crit=8.0)
        expected = l_edd * l_ratio / b
        got = ulx_apparent_luminosity_erg_s(
            m_msun,
            mdot,
            coeff_a=0.7,
            mdot_crit=8.0,
            mu_e=1.15,
        )
        assert got == pytest.approx(expected, rel=1e-12)

    def test_monotonic_in_mass_and_mdot(self) -> None:
        masses = [1.4, 5.0, 10.0, 30.0]
        l_by_m = [ulx_apparent_luminosity_erg_s(m, 20.0) for m in masses]
        assert all(a < b for a, b in zip(l_by_m[:-1], l_by_m[1:], strict=True))

        mdots = [0.2, 1.0, 5.0, 8.5, 15.0, 40.0]
        l_by_mdot = [ulx_apparent_luminosity_erg_s(10.0, m) for m in mdots]
        assert all(a < b for a, b in zip(l_by_mdot[:-1], l_by_mdot[1:], strict=True))

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_validation(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            ulx_apparent_luminosity_erg_s(bad, 20.0)
        with pytest.raises(ValueError):
            ulx_apparent_luminosity_erg_s(10.0, bad)
        with pytest.raises(ValueError):
            ulx_apparent_luminosity_erg_s(10.0, 20.0, coeff_a=bad)
        with pytest.raises(ValueError):
            ulx_apparent_luminosity_erg_s(10.0, 20.0, mdot_crit=bad)
        with pytest.raises(ValueError):
            ulx_apparent_luminosity_erg_s(10.0, 20.0, mu_e=bad)


class TestSpherizationRadius:
    """Tests for Shakura-Sunyaev / Poutanen et al. spherization radius."""

    def test_floors_at_inner_edge_for_low_mdot(self) -> None:
        mdot_turn = DEFAULT_DISK_R_IN_RG / SPHERIZATION_COEFF
        assert spherization_radius_rg(0.1) == pytest.approx(DEFAULT_DISK_R_IN_RG, rel=1e-12)
        assert spherization_radius_rg(mdot_turn) == pytest.approx(DEFAULT_DISK_R_IN_RG, rel=1e-12)

    def test_linear_scaling_in_super_eddington_regime(self) -> None:
        for mdot in (1.0, 5.0, 20.0, 100.0):
            assert spherization_radius_rg(mdot) == pytest.approx((27.0 / 4.0) * mdot, rel=1e-12)

    def test_custom_inner_radius(self) -> None:
        # Rapidly spinning Kerr BH ISCO near 1.24 r_g
        assert spherization_radius_rg(0.1, r_in_rg=1.24) == pytest.approx(1.24, rel=1e-12)
        assert spherization_radius_rg(1.0, r_in_rg=1.24) == pytest.approx(6.75, rel=1e-12)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_validation(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            spherization_radius_rg(bad)
        with pytest.raises(ValueError):
            spherization_radius_rg(10.0, r_in_rg=bad)


class TestClassificationAndIMBHMass:
    """Tests for ULX/HLX classification and isotropic Eddington IMBH mass."""

    def test_classify_ulx_regime_boundaries(self) -> None:
        assert classify_ulx_regime(1.0e37) == "normal_xrb"
        assert classify_ulx_regime(9.99999e38) == "normal_xrb"
        assert classify_ulx_regime(1.0e39) == "ulx"
        assert classify_ulx_regime(2.5e40) == "ulx"
        assert classify_ulx_regime(9.99999e40) == "ulx"
        assert classify_ulx_regime(1.0e41) == "hlx_hyperluminous"
        assert classify_ulx_regime(1.0e42) == "hlx_hyperluminous"

    def test_imbh_min_mass_round_trip_and_benchmark(self) -> None:
        for mass in (1.4, 10.0, 500.0):
            l_edd = eddington_luminosity_erg_s(mass, mu_e=DEFAULT_MU_E)
            assert imbh_min_mass_eddington_msun(l_edd) == pytest.approx(mass, rel=1e-12)

        # HLX at 1e41 erg/s requires M_min ~ 680 Msun if isotropic and Eddington-limited.
        m_min = imbh_min_mass_eddington_msun(1.0e41)
        assert m_min == pytest.approx(680.0, rel=1e-2)

        # Higher mu_e increases L_Edd(1 Msun), lowering M_min proportionally.
        m_min_h = imbh_min_mass_eddington_msun(1.0e41, mu_e=1.0)
        assert m_min == pytest.approx(m_min_h / DEFAULT_MU_E, rel=1e-12)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_validation(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            classify_ulx_regime(bad)
        with pytest.raises(ValueError):
            imbh_min_mass_eddington_msun(bad)
        with pytest.raises(ValueError):
            imbh_min_mass_eddington_msun(1.0e40, mu_e=bad)


class TestDataclassesAndStateEvaluation:
    """Tests for ULXParameters, ULXAccretionState, and ulx_accretion_state."""

    def test_state_internal_consistency(self) -> None:
        params = ULXParameters(m_compact_msun=10.0, mdot_over_mdot_edd=30.0)
        state = ulx_accretion_state(params)

        assert isinstance(state, ULXAccretionState)
        assert state.m_compact_msun == 10.0
        assert state.mdot_over_mdot_edd == 30.0
        assert state.true_luminosity_erg_s == pytest.approx(
            state.eddington_luminosity_erg_s * state.true_luminosity_ratio,
            rel=1e-12,
        )
        assert state.apparent_luminosity_erg_s == pytest.approx(
            state.true_luminosity_erg_s / state.beaming_factor,
            rel=1e-12,
        )
        assert state.apparent_luminosity_erg_s == pytest.approx(
            ulx_apparent_luminosity_erg_s(10.0, 30.0),
            rel=1e-12,
        )
        assert state.spherization_radius_cm == pytest.approx(
            state.spherization_radius_rg * gravitational_radius_cm(10.0),
            rel=1e-12,
        )
        assert state.imbh_min_mass_msun == pytest.approx(
            imbh_min_mass_eddington_msun(state.apparent_luminosity_erg_s),
            rel=1e-12,
        )
        assert state.regime == "ulx"

    def test_frozen_immutability(self) -> None:
        params = ULXParameters(m_compact_msun=10.0, mdot_over_mdot_edd=20.0)
        state = ulx_accretion_state(params)
        with pytest.raises(FrozenInstanceError):
            params.m_compact_msun = 20.0  # type: ignore[misc]
        with pytest.raises(FrozenInstanceError):
            state.regime = "normal_xrb"  # type: ignore[misc]

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_VALUES)
    def test_ulx_parameters_validation(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            ULXParameters(m_compact_msun=bad, mdot_over_mdot_edd=10.0)
        with pytest.raises(ValueError):
            ULXParameters(m_compact_msun=10.0, mdot_over_mdot_edd=bad)
        with pytest.raises(ValueError):
            ULXParameters(m_compact_msun=10.0, mdot_over_mdot_edd=10.0, coeff_a=bad)
        with pytest.raises(ValueError):
            ULXParameters(m_compact_msun=10.0, mdot_over_mdot_edd=10.0, mdot_crit=bad)
        with pytest.raises(ValueError):
            ULXParameters(m_compact_msun=10.0, mdot_over_mdot_edd=10.0, r_in_rg=bad)
        with pytest.raises(ValueError):
            ULXParameters(m_compact_msun=10.0, mdot_over_mdot_edd=10.0, mu_e=bad)

    def test_ulx_accretion_state_rejects_wrong_type(self) -> None:
        with pytest.raises(ValueError):
            ulx_accretion_state("not_params")  # type: ignore[arg-type]
