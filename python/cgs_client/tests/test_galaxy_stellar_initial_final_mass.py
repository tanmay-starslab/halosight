"""Unit tests for cgs_client.galaxy_stellar_initial_final_mass."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import galaxy_stellar_initial_final_mass as ifmr
from cgs_client.galaxy_stellar_initial_final_mass import (
    CHANDRASEKHAR_LIMIT_MSUN,
    CUMMINGS18_BREAK_1_MSUN,
    CUMMINGS18_BREAK_2_MSUN,
    CUMMINGS18_M_INIT_MAX_MSUN,
    CUMMINGS18_M_INIT_MIN_MSUN,
    KALIRAI08_M_INIT_MAX_MSUN,
    KALIRAI08_M_INIT_MIN_MSUN,
    MADAU14_RETURN_FRACTION_CHABRIER,
    MADAU14_RETURN_FRACTION_SALPETER,
    InstantaneousRecyclingSummary,
    StellarRemnantSummary,
    cummings18_wd_final_mass_msun,
    formed_mass_from_surviving_msun,
    kalirai08_wd_final_mass_msun,
    remnant_type_from_initial_mass,
    stellar_ejecta_mass_msun,
    stellar_return_fraction,
    summarize_instantaneous_recycling,
    summarize_stellar_remnant,
    surviving_stellar_mass_msun,
)


class TestKalirai08IFMR:
    """Tests for Kalirai et al. (2008, ApJ, 676, 594, Eq. 2)."""

    @pytest.mark.parametrize(
        ("m_init", "expected"),
        [
            (0.8, 0.109 * 0.8 + 0.394),
            (1.0, 0.503),
            (3.0, 0.109 * 3.0 + 0.394),
            (8.0, 1.266),
        ],
    )
    def test_known_values(self, m_init: float, expected: float) -> None:
        result = kalirai08_wd_final_mass_msun(m_init)
        assert math.isclose(result, expected, rel_tol=1e-12, abs_tol=1e-12)
        assert result < CHANDRASEKHAR_LIMIT_MSUN

    def test_strictly_monotonic_and_sub_chandrasekhar(self) -> None:
        masses = [0.8 + 0.2 * i for i in range(37)]  # 0.8 to 8.0
        wd_masses = [kalirai08_wd_final_mass_msun(m) for m in masses]
        assert all(a < b for a, b in zip(wd_masses[:-1], wd_masses[1:]))
        assert all(0.0 < m_wd < CHANDRASEKHAR_LIMIT_MSUN for m_wd in wd_masses)

    @pytest.mark.parametrize(
        "bad_mass",
        [
            0.799,
            8.001,
            0.0,
            -1.0,
            math.nan,
            math.inf,
            -math.inf,
            True,
            False,
            "1.0",
            None,
        ],
    )
    def test_invalid_inputs_raise(self, bad_mass: Any) -> None:
        with pytest.raises(ValueError):
            kalirai08_wd_final_mass_msun(bad_mass)


class TestCummings18IFMR:
    """Tests for Cummings et al. (2018, ApJ, 866, 21, Eqs. 4--6)."""

    @pytest.mark.parametrize(
        ("m_init", "expected"),
        [
            (0.83, 0.080 * 0.83 + 0.489),
            (1.0, 0.569),
            (2.0, 0.649),
            (2.85, 0.187 * 2.85 + 0.184),
            (3.2, 0.187 * 3.2 + 0.184),
            (3.60, 0.107 * 3.60 + 0.471),
            (5.0, 1.006),
            (7.20, 1.2414),
        ],
    )
    def test_known_values_all_segments(self, m_init: float, expected: float) -> None:
        result = cummings18_wd_final_mass_msun(m_init)
        assert math.isclose(result, expected, rel_tol=1e-12, abs_tol=1e-12)
        assert result < CHANDRASEKHAR_LIMIT_MSUN

    def test_near_continuity_across_breakpoints(self) -> None:
        eps = 1e-9
        left_1 = cummings18_wd_final_mass_msun(CUMMINGS18_BREAK_1_MSUN - eps)
        right_1 = cummings18_wd_final_mass_msun(CUMMINGS18_BREAK_1_MSUN)
        assert abs(left_1 - right_1) < 1e-4

        left_2 = cummings18_wd_final_mass_msun(CUMMINGS18_BREAK_2_MSUN - eps)
        right_2 = cummings18_wd_final_mass_msun(CUMMINGS18_BREAK_2_MSUN)
        assert abs(left_2 - right_2) < 2e-3

    def test_monotonicity_and_sub_chandrasekhar(self) -> None:
        # Strictly increasing within each segment
        seg1 = [0.83, 1.2, 2.0, 2.84]
        seg2 = [2.85, 3.1, 3.4, 3.59]
        seg3 = [3.60, 4.5, 6.0, 7.20]
        for seg in (seg1, seg2, seg3):
            vals = [cummings18_wd_final_mass_msun(m) for m in seg]
            assert all(a < b for a, b in zip(vals[:-1], vals[1:]))

        # Monotonically increasing across a representative full-domain grid
        grid = [0.83, 1.0, 1.5, 2.0, 2.5, 2.85, 3.0, 3.3, 3.60, 4.0, 5.0, 6.0, 7.20]
        grid_vals = [cummings18_wd_final_mass_msun(m) for m in grid]
        assert all(a < b for a, b in zip(grid_vals[:-1], grid_vals[1:]))
        assert all(0.0 < m_wd < CHANDRASEKHAR_LIMIT_MSUN for m_wd in grid_vals)

    def test_agrees_reasonably_with_kalirai08_on_overlap(self) -> None:
        for m_init in (1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0):
            m_k = kalirai08_wd_final_mass_msun(m_init)
            m_c = cummings18_wd_final_mass_msun(m_init)
            assert abs(m_c - m_k) / m_k < 0.16

    @pytest.mark.parametrize(
        "bad_mass",
        [
            0.829,
            7.201,
            0.0,
            -2.0,
            math.nan,
            math.inf,
            -math.inf,
            True,
            False,
            "2.0",
            None,
        ],
    )
    def test_invalid_inputs_raise(self, bad_mass: Any) -> None:
        with pytest.raises(ValueError):
            cummings18_wd_final_mass_msun(bad_mass)


class TestEjectaAndReturnFraction:
    """Tests for single-star ejecta mass and return fraction."""

    def test_basic_values_and_conservation(self) -> None:
        m_init = 1.0
        m_rem = kalirai08_wd_final_mass_msun(m_init)
        m_ej = stellar_ejecta_mass_msun(m_init, m_rem)
        r_frac = stellar_return_fraction(m_init, m_rem)

        assert math.isclose(m_ej, 0.497, rel_tol=1e-12)
        assert math.isclose(r_frac, 0.497, rel_tol=1e-12)
        assert math.isclose(m_rem + m_ej, m_init, rel_tol=1e-12)
        assert 0.0 <= r_frac < 1.0

    def test_equal_masses_give_zero_ejecta(self) -> None:
        assert stellar_ejecta_mass_msun(2.5, 2.5) == 0.0
        assert stellar_return_fraction(2.5, 2.5) == 0.0

    def test_higher_mass_wd_progenitor_returns_larger_fraction(self) -> None:
        r_1 = stellar_return_fraction(1.0, cummings18_wd_final_mass_msun(1.0))
        r_6 = stellar_return_fraction(6.0, cummings18_wd_final_mass_msun(6.0))
        assert r_6 > r_1

    @pytest.mark.parametrize(
        ("m_init", "m_rem"),
        [
            (1.0, 1.01),
            (1.0, 0.0),
            (1.0, -0.5),
            (0.0, 0.0),
            (-1.0, 0.5),
            (math.nan, 0.5),
            (1.0, math.inf),
            (True, 0.5),
            (2.0, True),
        ],
    )
    def test_invalid_inputs_raise(self, m_init: Any, m_rem: Any) -> None:
        with pytest.raises(ValueError):
            stellar_ejecta_mass_msun(m_init, m_rem)
        with pytest.raises(ValueError):
            stellar_return_fraction(m_init, m_rem)


class TestRemnantTypeClassification:
    """Tests for remnant_type_from_initial_mass."""

    @pytest.mark.parametrize(
        ("m_init", "expected"),
        [
            (0.1, "main_sequence_long_lived"),
            (0.7999, "main_sequence_long_lived"),
            (0.8, "white_dwarf"),
            (1.0, "white_dwarf"),
            (7.9999, "white_dwarf"),
            (8.0, "neutron_star"),
            (12.0, "neutron_star"),
            (19.9999, "neutron_star"),
            (20.0, "black_hole"),
            (50.0, "black_hole"),
        ],
    )
    def test_canonical_regimes(self, m_init: float, expected: str) -> None:
        assert remnant_type_from_initial_mass(m_init) == expected

    def test_custom_thresholds(self) -> None:
        assert remnant_type_from_initial_mass(9.0, m_wd_max=10.0, m_ns_max=25.0) == "white_dwarf"
        assert remnant_type_from_initial_mass(10.0, m_wd_max=10.0, m_ns_max=25.0) == "neutron_star"
        assert remnant_type_from_initial_mass(25.0, m_wd_max=10.0, m_ns_max=25.0) == "black_hole"

    @pytest.mark.parametrize(
        ("m_init", "m_wd_max", "m_ns_max"),
        [
            (0.0, 8.0, 20.0),
            (-1.0, 8.0, 20.0),
            (math.nan, 8.0, 20.0),
            (True, 8.0, 20.0),
            (2.0, 0.8, 20.0),
            (2.0, 0.5, 20.0),
            (2.0, 8.0, 8.0),
            (2.0, 12.0, 10.0),
            (2.0, math.inf, 20.0),
            (2.0, 8.0, False),
        ],
    )
    def test_invalid_inputs_raise(self, m_init: Any, m_wd_max: Any, m_ns_max: Any) -> None:
        with pytest.raises(ValueError):
            remnant_type_from_initial_mass(m_init, m_wd_max=m_wd_max, m_ns_max=m_ns_max)


class TestInstantaneousRecycling:
    """Tests for Madau & Dickinson (2014) instantaneous recycling relations."""

    def test_chabrier_and_salpeter_defaults(self) -> None:
        m_formed = 1.0e10
        m_surv_chab = surviving_stellar_mass_msun(m_formed)
        assert math.isclose(
            m_surv_chab,
            (1.0 - MADAU14_RETURN_FRACTION_CHABRIER) * m_formed,
            rel_tol=1e-12,
        )
        assert math.isclose(m_surv_chab, 5.9e9, rel_tol=1e-12)

        m_surv_salp = surviving_stellar_mass_msun(
            m_formed,
            return_fraction_r=MADAU14_RETURN_FRACTION_SALPETER,
        )
        assert math.isclose(m_surv_salp, 7.3e9, rel_tol=1e-12)
        assert m_surv_salp > m_surv_chab

    def test_zero_return_fraction_is_identity(self) -> None:
        assert surviving_stellar_mass_msun(1.23e9, return_fraction_r=0.0) == 1.23e9
        assert formed_mass_from_surviving_msun(1.23e9, return_fraction_r=0.0) == 1.23e9

    @pytest.mark.parametrize("m_formed", [1.0, 1e6, 5.4e10, 1e12])
    @pytest.mark.parametrize("r_frac", [0.0, 0.27, 0.41, 0.55])
    def test_exact_round_trip(self, m_formed: float, r_frac: float) -> None:
        m_surv = surviving_stellar_mass_msun(m_formed, return_fraction_r=r_frac)
        recovered = formed_mass_from_surviving_msun(m_surv, return_fraction_r=r_frac)
        assert math.isclose(recovered, m_formed, rel_tol=1e-12)

        m_surv_2 = surviving_stellar_mass_msun(recovered, return_fraction_r=r_frac)
        assert math.isclose(m_surv_2, m_surv, rel_tol=1e-12)

    @pytest.mark.parametrize(
        ("mass", "r_frac"),
        [
            (0.0, 0.41),
            (-1e9, 0.41),
            (math.nan, 0.41),
            (math.inf, 0.41),
            (True, 0.41),
            (1e9, -0.01),
            (1e9, 1.0),
            (1e9, 1.2),
            (1e9, math.nan),
            (1e9, False),
        ],
    )
    def test_invalid_inputs_raise(self, mass: Any, r_frac: Any) -> None:
        with pytest.raises(ValueError):
            surviving_stellar_mass_msun(mass, return_fraction_r=r_frac)
        with pytest.raises(ValueError):
            formed_mass_from_surviving_msun(mass, return_fraction_r=r_frac)


class TestSummariesAndExports:
    """Tests for summary dataclasses and module exports."""

    def test_summarize_stellar_remnant_white_dwarf_cummings18(self) -> None:
        summary = summarize_stellar_remnant(2.0)
        assert isinstance(summary, StellarRemnantSummary)
        assert summary.remnant_type == "white_dwarf"
        assert summary.ifmr_model == "cummings18"
        assert summary.m_remnant_msun is not None
        assert summary.m_ejecta_msun is not None
        assert summary.return_fraction is not None
        assert math.isclose(summary.m_remnant_msun, 0.649, rel_tol=1e-12)
        assert math.isclose(summary.m_remnant_msun + summary.m_ejecta_msun, 2.0, rel_tol=1e-12)

        with pytest.raises(FrozenInstanceError):
            summary.m_init_msun = 3.0  # type: ignore[misc]

    def test_summarize_stellar_remnant_edge_and_non_wd(self) -> None:
        # 7.5 M_sun is WD, outside Cummings+18 (<=7.20) but inside Kalirai+08 (<=8.0)
        s_c = summarize_stellar_remnant(7.5, ifmr="cummings18")
        assert s_c.remnant_type == "white_dwarf"
        assert s_c.m_remnant_msun is None
        assert s_c.ifmr_model is None

        s_k = summarize_stellar_remnant(7.5, ifmr="kalirai08")
        assert s_k.remnant_type == "white_dwarf"
        assert s_k.ifmr_model == "kalirai08"
        assert s_k.m_remnant_msun is not None
        assert math.isclose(s_k.m_remnant_msun, kalirai08_wd_final_mass_msun(7.5), rel_tol=1e-12)

        s_ms = summarize_stellar_remnant(0.5)
        assert s_ms.remnant_type == "main_sequence_long_lived"
        assert s_ms.m_remnant_msun is None

        s_ns = summarize_stellar_remnant(12.0)
        assert s_ns.remnant_type == "neutron_star"
        assert s_ns.m_remnant_msun is None

        s_bh = summarize_stellar_remnant(30.0)
        assert s_bh.remnant_type == "black_hole"
        assert s_bh.m_remnant_msun is None

        with pytest.raises(ValueError):
            summarize_stellar_remnant(2.0, ifmr="unknown")

    def test_summarize_instantaneous_recycling(self) -> None:
        summary = summarize_instantaneous_recycling(1.0e10)
        assert isinstance(summary, InstantaneousRecyclingSummary)
        assert math.isclose(summary.surviving_mass_msun, 5.9e9, rel_tol=1e-12)
        assert math.isclose(summary.returned_mass_msun, 4.1e9, rel_tol=1e-12)
        assert math.isclose(
            summary.surviving_mass_msun + summary.returned_mass_msun,
            summary.formed_mass_msun,
            rel_tol=1e-12,
        )
        with pytest.raises(FrozenInstanceError):
            summary.return_fraction_r = 0.27  # type: ignore[misc]

    def test_domain_constants_and_all_exports(self) -> None:
        assert KALIRAI08_M_INIT_MIN_MSUN == 0.8
        assert KALIRAI08_M_INIT_MAX_MSUN == 8.0
        assert CUMMINGS18_M_INIT_MIN_MSUN == 0.83
        assert CUMMINGS18_M_INIT_MAX_MSUN == 7.20
        for name in ifmr.__all__:
            assert hasattr(ifmr, name)
