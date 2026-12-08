"""Tests for stellar nucleosynthesis yields and Weinberg+17 chemical equilibrium."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.galaxy_cosmic_stellar_nucleosynthesis import (
    ASPLUND09_A_FE_SOLAR,
    ASPLUND09_A_O_SOLAR,
    ASPLUND09_SOLAR_X_H,
    ATOMIC_WEIGHT_FE,
    ATOMIC_WEIGHT_O,
    SolarElementAbundance,
    TwoChannelEquilibriumSummary,
    WEINBERG17_DEFAULT_RETURN_FRACTION,
    WEINBERG17_FIDUCIAL_M_FE_CC,
    WEINBERG17_FIDUCIAL_M_FE_IA,
    WEINBERG17_FIDUCIAL_M_O_CC,
    WEINBERG17_Z_FE_SOLAR,
    WEINBERG17_Z_O_SOLAR,
    bracket_abundance_from_mass_fraction,
    evaluate_solar_element_abundance,
    evaluate_two_channel_equilibrium,
    mass_fraction_from_bracket_abundance,
    snia_fe_fraction_at_equilibrium,
    solar_mass_fraction_from_a_x,
    weinberg17_cc_abundance_evolution,
    weinberg17_equilibrium_z_cc,
    weinberg17_harmonic_depletion_time_gyr,
    weinberg17_o_fe_plateau_dex,
)


class TestSolarMassFractionFromAX:
    """Tests for spectroscopic A(X) to mass fraction Z_X conversion."""

    def test_asplund09_solar_oxygen(self) -> None:
        z_o = solar_mass_fraction_from_a_x(ASPLUND09_A_O_SOLAR, ATOMIC_WEIGHT_O)
        expected = ASPLUND09_SOLAR_X_H * ATOMIC_WEIGHT_O * (10.0 ** (ASPLUND09_A_O_SOLAR - 12.0))
        assert math.isclose(z_o, expected, rel_tol=1e-14)
        assert math.isclose(z_o, WEINBERG17_Z_O_SOLAR, rel_tol=1e-3)

    def test_asplund09_solar_iron(self) -> None:
        z_fe = solar_mass_fraction_from_a_x(ASPLUND09_A_FE_SOLAR, ATOMIC_WEIGHT_FE)
        expected = ASPLUND09_SOLAR_X_H * ATOMIC_WEIGHT_FE * (10.0 ** (ASPLUND09_A_FE_SOLAR - 12.0))
        assert math.isclose(z_fe, expected, rel_tol=1e-14)
        assert math.isclose(z_fe, WEINBERG17_Z_FE_SOLAR, rel_tol=3e-3)

    def test_custom_hydrogen_mass_fraction_and_negative_a_x(self) -> None:
        # Rare r-process element (e.g., U with A(U) = -0.54, A_wt = 238.029)
        z_u = solar_mass_fraction_from_a_x(-0.54, 238.029, hydrogen_mass_fraction_x=1.0)
        assert math.isclose(z_u, 238.029 * (10.0 ** (-12.54)), rel_tol=1e-14)

    def test_evaluate_solar_element_abundance_dataclass(self) -> None:
        rec = evaluate_solar_element_abundance(" O ", ASPLUND09_A_O_SOLAR, ATOMIC_WEIGHT_O)
        assert isinstance(rec, SolarElementAbundance)
        assert rec.element == "O"
        assert rec.a_x_12_log == ASPLUND09_A_O_SOLAR
        assert rec.atomic_weight == ATOMIC_WEIGHT_O
        assert rec.hydrogen_mass_fraction_x == ASPLUND09_SOLAR_X_H
        assert math.isclose(rec.mass_fraction, WEINBERG17_Z_O_SOLAR, rel_tol=1e-3)
        with pytest.raises(FrozenInstanceError):
            rec.element = "Fe"  # type: ignore[misc]

    @pytest.mark.parametrize("bad_x", [0.0, -0.1, 1.0001, math.nan, math.inf, True])
    def test_invalid_hydrogen_mass_fraction(self, bad_x: object) -> None:
        with pytest.raises(ValueError):
            solar_mass_fraction_from_a_x(
                8.69,
                15.999,
                hydrogen_mass_fraction_x=bad_x,  # type: ignore[arg-type]
            )

    @pytest.mark.parametrize("bad_a_x", [math.nan, math.inf, -math.inf, True, False, "8.69", 1000.0])
    def test_invalid_a_x(self, bad_a_x: object) -> None:
        with pytest.raises(ValueError):
            solar_mass_fraction_from_a_x(bad_a_x, 15.999)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_wt", [0.0, -16.0, math.nan, math.inf, True])
    def test_invalid_atomic_weight(self, bad_wt: object) -> None:
        with pytest.raises(ValueError):
            solar_mass_fraction_from_a_x(8.69, bad_wt)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_el", ["", "   ", 123, None])
    def test_invalid_element_label(self, bad_el: object) -> None:
        with pytest.raises(ValueError):
            evaluate_solar_element_abundance(
                bad_el,  # type: ignore[arg-type]
                ASPLUND09_A_O_SOLAR,
                ATOMIC_WEIGHT_O,
            )


class TestBracketAbundanceRoundTrip:
    """Tests for [X/H] <-> Z_X transformations."""

    @pytest.mark.parametrize("x_over_h", [-3.0, -1.0, -0.3, 0.0, 0.25, 0.6])
    def test_exact_round_trip(self, x_over_h: float) -> None:
        z_x = mass_fraction_from_bracket_abundance(x_over_h, WEINBERG17_Z_O_SOLAR)
        recovered = bracket_abundance_from_mass_fraction(z_x, WEINBERG17_Z_O_SOLAR)
        assert math.isclose(recovered, x_over_h, rel_tol=1e-13, abs_tol=1e-14)

    def test_solar_gives_zero_dex(self) -> None:
        assert bracket_abundance_from_mass_fraction(WEINBERG17_Z_FE_SOLAR, WEINBERG17_Z_FE_SOLAR) == 0.0
        assert mass_fraction_from_bracket_abundance(0.0, WEINBERG17_Z_FE_SOLAR) == WEINBERG17_Z_FE_SOLAR

    @pytest.mark.parametrize("bad_val", [0.0, -1e-4, math.nan, math.inf, True])
    def test_invalid_mass_fractions(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            bracket_abundance_from_mass_fraction(bad_val, WEINBERG17_Z_O_SOLAR)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            bracket_abundance_from_mass_fraction(WEINBERG17_Z_O_SOLAR, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            mass_fraction_from_bracket_abundance(0.0, bad_val)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_dex", [math.nan, math.inf, -math.inf, False, 500.0])
    def test_invalid_bracket_abundance(self, bad_dex: object) -> None:
        with pytest.raises(ValueError):
            mass_fraction_from_bracket_abundance(bad_dex, WEINBERG17_Z_O_SOLAR)  # type: ignore[arg-type]


class TestWeinberg17AnalyticalEquations:
    """Tests for Weinberg, Andrews & Freudenburg (2017) Eqs. 11-13 and two-channel yields."""

    def test_equilibrium_z_cc_eq12(self) -> None:
        # m_O,CC = 0.015, eta = 2.0, R = 0.40 => Z_eq = 0.015 / 2.6 = 0.00576923... (~solar!)
        z_eq = weinberg17_equilibrium_z_cc(WEINBERG17_FIDUCIAL_M_O_CC, 2.0)
        assert math.isclose(z_eq, 0.015 / 2.6, rel_tol=1e-14)
        # Closed-box / zero-outflow limit (eta = 0, R = 0) => Z_eq = m_CC
        assert math.isclose(
            weinberg17_equilibrium_z_cc(0.015, 0.0, return_fraction_r=0.0),
            0.015,
            rel_tol=1e-15,
        )

    def test_harmonic_depletion_time_eq11(self) -> None:
        tau_star = weinberg17_harmonic_depletion_time_gyr(2.0, 2.0, return_fraction_r=0.40)
        assert math.isclose(tau_star, 2.0 / 2.6, rel_tol=1e-14)
        # Higher outflow loading shortens enrichment timescale
        tau_high_eta = weinberg17_harmonic_depletion_time_gyr(2.0, 5.0, return_fraction_r=0.40)
        assert tau_high_eta < tau_star
        # Higher return fraction lengthens enrichment timescale
        tau_high_r = weinberg17_harmonic_depletion_time_gyr(2.0, 2.0, return_fraction_r=0.60)
        assert tau_high_r > tau_star

    def test_cc_abundance_evolution_eq13_limits_and_precision(self) -> None:
        m_o = WEINBERG17_FIDUCIAL_M_O_CC
        t_dep = 2.0
        eta = 2.0
        r_val = WEINBERG17_DEFAULT_RETURN_FRACTION
        z_eq = weinberg17_equilibrium_z_cc(m_o, eta, return_fraction_r=r_val)
        tau_star = weinberg17_harmonic_depletion_time_gyr(t_dep, eta, return_fraction_r=r_val)

        # Exact zero at t == 0 (positive zero)
        z0 = weinberg17_cc_abundance_evolution(0.0, m_o, t_dep, eta, return_fraction_r=r_val)
        assert z0 == 0.0
        assert math.copysign(1.0, z0) > 0.0

        # Early-time cancellation-free linear regime: Z(t) = Z_eq * (t / tau_*) * (1 - t/(2 tau_*) + ...)
        t_tiny = 1e-12 * tau_star
        z_tiny = weinberg17_cc_abundance_evolution(t_tiny, m_o, t_dep, eta, return_fraction_r=r_val)
        assert math.isclose(z_tiny, z_eq * 1e-12, rel_tol=1e-11)

        # Exact value at t = tau_*
        z_one_efold = weinberg17_cc_abundance_evolution(tau_star, m_o, t_dep, eta, return_fraction_r=r_val)
        assert math.isclose(z_one_efold, z_eq * (1.0 - math.exp(-1.0)), rel_tol=1e-14)

        # Monotonically approaches Z_eq
        times = [0.0, 0.1, 0.5, 1.0, 3.0, 10.0, 50.0]
        vals = [weinberg17_cc_abundance_evolution(t, m_o, t_dep, eta, return_fraction_r=r_val) for t in times]
        assert all(a < b for a, b in zip(vals[:-1], vals[1:], strict=True))
        assert math.isclose(vals[-1], z_eq, rel_tol=1e-12)

    def test_o_fe_plateau_dex(self) -> None:
        plateau = weinberg17_o_fe_plateau_dex(
            WEINBERG17_FIDUCIAL_M_O_CC,
            WEINBERG17_FIDUCIAL_M_FE_CC,
        )
        # Fiducial Weinberg+17 plateau is ~+0.45 dex (within +0.4 to +0.5 dex)
        assert 0.40 <= plateau <= 0.50
        expected = math.log10(
            (WEINBERG17_FIDUCIAL_M_O_CC / WEINBERG17_FIDUCIAL_M_FE_CC) / (WEINBERG17_Z_O_SOLAR / WEINBERG17_Z_FE_SOLAR)
        )
        assert math.isclose(plateau, expected, rel_tol=1e-14)
        # Solar yield ratio gives exact 0.0 dex
        assert weinberg17_o_fe_plateau_dex(WEINBERG17_Z_O_SOLAR, WEINBERG17_Z_FE_SOLAR) == 0.0

    def test_snia_fe_fraction_at_equilibrium(self) -> None:
        f_ia = snia_fe_fraction_at_equilibrium(
            WEINBERG17_FIDUCIAL_M_FE_CC,
            WEINBERG17_FIDUCIAL_M_FE_IA,
        )
        assert 0.0 < f_ia < 1.0
        assert math.isclose(f_ia, 0.0017 / (0.0012 + 0.0017), rel_tol=1e-15)
        assert snia_fe_fraction_at_equilibrium(0.002, 0.002) == 0.5
        # Complementarity
        f_swapped = snia_fe_fraction_at_equilibrium(
            WEINBERG17_FIDUCIAL_M_FE_IA,
            WEINBERG17_FIDUCIAL_M_FE_CC,
        )
        assert math.isclose(f_ia + f_swapped, 1.0, rel_tol=1e-15)

    def test_evaluate_two_channel_equilibrium_summary(self) -> None:
        summary = evaluate_two_channel_equilibrium(
            WEINBERG17_FIDUCIAL_M_O_CC,
            WEINBERG17_FIDUCIAL_M_FE_CC,
            WEINBERG17_FIDUCIAL_M_FE_IA,
            t_dep_gyr=2.0,
            mass_loading_eta=2.0,
        )
        assert isinstance(summary, TwoChannelEquilibriumSummary)
        assert math.isclose(summary.z_fe_total_eq, summary.z_fe_cc_eq + summary.z_fe_ia_eq, rel_tol=1e-15)
        # Exact identity: [O/Fe]_eq = [O/Fe]_CC + log10(1 - f_Fe,Ia)
        expected_o_fe_eq = summary.o_over_fe_plateau_dex + math.log10(1.0 - summary.snia_fe_fraction_eq)
        assert math.isclose(summary.o_over_fe_eq_dex, expected_o_fe_eq, rel_tol=1e-13, abs_tol=1e-14)
        # Equilibrium [O/Fe] is independent of outflow mass loading eta
        summary_high_eta = evaluate_two_channel_equilibrium(
            WEINBERG17_FIDUCIAL_M_O_CC,
            WEINBERG17_FIDUCIAL_M_FE_CC,
            WEINBERG17_FIDUCIAL_M_FE_IA,
            t_dep_gyr=2.0,
            mass_loading_eta=5.0,
        )
        assert math.isclose(summary.o_over_fe_eq_dex, summary_high_eta.o_over_fe_eq_dex, rel_tol=1e-13, abs_tol=1e-14)
        assert summary_high_eta.o_over_h_eq_dex < summary.o_over_h_eq_dex
        with pytest.raises(FrozenInstanceError):
            summary.mass_loading_eta = 3.0  # type: ignore[misc]

    @pytest.mark.parametrize("bad_r", [-0.01, 1.0, 1.2, math.nan, math.inf, True, False])
    def test_invalid_return_fraction(self, bad_r: object) -> None:
        with pytest.raises(ValueError):
            weinberg17_equilibrium_z_cc(0.015, 2.0, return_fraction_r=bad_r)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            weinberg17_harmonic_depletion_time_gyr(2.0, 2.0, return_fraction_r=bad_r)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            weinberg17_cc_abundance_evolution(1.0, 0.015, 2.0, 2.0, return_fraction_r=bad_r)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_eta", [-0.1, math.nan, math.inf, True, "2.0"])
    def test_invalid_mass_loading(self, bad_eta: object) -> None:
        with pytest.raises(ValueError):
            weinberg17_equilibrium_z_cc(0.015, bad_eta)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            weinberg17_harmonic_depletion_time_gyr(2.0, bad_eta)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_pos", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_positive_inputs(self, bad_pos: object) -> None:
        with pytest.raises(ValueError):
            weinberg17_equilibrium_z_cc(bad_pos, 2.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            weinberg17_harmonic_depletion_time_gyr(bad_pos, 2.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            weinberg17_o_fe_plateau_dex(bad_pos, 0.0012)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            weinberg17_o_fe_plateau_dex(0.015, bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            weinberg17_o_fe_plateau_dex(0.015, 0.0012, z_o_solar=bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            weinberg17_o_fe_plateau_dex(0.015, 0.0012, z_fe_solar=bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            snia_fe_fraction_at_equilibrium(bad_pos, 0.0017)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            snia_fe_fraction_at_equilibrium(0.0012, bad_pos)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_t", [-1e-6, math.nan, math.inf, True, False])
    def test_invalid_time_gyr(self, bad_t: object) -> None:
        with pytest.raises(ValueError):
            weinberg17_cc_abundance_evolution(bad_t, 0.015, 2.0, 2.0)  # type: ignore[arg-type]
