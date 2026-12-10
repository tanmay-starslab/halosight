"""Tests for pure-Python X-ray He-like triplet diagnostics and ionization parameter xi."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client import galaxy_xray_photoionization_lines as xpl
from cgs_client.galaxy_xray_photoionization_lines import (
    AU_CM,
    DEFAULT_OVII_N_CRIT_CM3,
    DEFAULT_OVII_R0,
    G_RATIO_HYBRID_MIN,
    G_RATIO_PHOTOIONIZED_MIN,
    HE_LIKE_TRIPLET_PARAMS,
    PC_CM,
    HeLikeTripletParams,
    HeLikeTripletSummary,
    he_like_density_from_r_ratio_cm3,
    he_like_g_ratio,
    he_like_r_ratio,
    he_like_r_ratio_from_density,
    he_like_triplet_summary,
    radius_from_xray_xi_pc,
    xray_ionization_parameter_xi,
)


class TestConstantsAndTable:
    def test_physical_constants(self) -> None:
        assert AU_CM == 1.495_978_707e13
        assert math.isclose(PC_CM, (648_000.0 / math.pi) * AU_CM, rel_tol=1e-15)
        assert math.isclose(PC_CM, 3.0856775814913673e18, rel_tol=1e-12)
        assert DEFAULT_OVII_R0 == 3.95
        assert DEFAULT_OVII_N_CRIT_CM3 == 3.1e10
        assert G_RATIO_PHOTOIONIZED_MIN == 4.0
        assert G_RATIO_HYBRID_MIN == 1.5

    def test_all_exports_exist(self) -> None:
        for name in xpl.__all__:
            assert hasattr(xpl, name), f"Missing exported symbol: {name}"

    def test_triplet_table_contents_and_monotonic_trends(self) -> None:
        expected_ions = ("OVII", "NeIX", "MgXI", "SiXIII")
        assert set(HE_LIKE_TRIPLET_PARAMS.keys()) == set(expected_ions)

        ordered = [HE_LIKE_TRIPLET_PARAMS[ion] for ion in expected_ions]
        for entry in ordered:
            assert isinstance(entry, HeLikeTripletParams)
            assert entry.r0 > 0.0
            assert entry.n_crit_cm3 > 0.0
            assert entry.lambda_r_angstrom < entry.lambda_i_angstrom < entry.lambda_f_angstrom

        # Monotonic Z-scaling: Z increases, R0 decreases, n_crit increases, wavelengths decrease.
        assert [e.atomic_number for e in ordered] == [8, 10, 12, 14]
        assert all(a.r0 > b.r0 for a, b in zip(ordered, ordered[1:]))
        assert all(a.n_crit_cm3 < b.n_crit_cm3 for a, b in zip(ordered, ordered[1:]))
        assert all(a.lambda_r_angstrom > b.lambda_r_angstrom for a, b in zip(ordered, ordered[1:]))

        # O VII defaults match table entry exactly.
        ovii = HE_LIKE_TRIPLET_PARAMS["OVII"]
        assert ovii.r0 == DEFAULT_OVII_R0
        assert ovii.n_crit_cm3 == DEFAULT_OVII_N_CRIT_CM3

    def test_triplet_table_is_frozen(self) -> None:
        with pytest.raises(TypeError):
            HE_LIKE_TRIPLET_PARAMS["CV"] = HE_LIKE_TRIPLET_PARAMS["OVII"]  # type: ignore[index]
        with pytest.raises(FrozenInstanceError):
            HE_LIKE_TRIPLET_PARAMS["OVII"].r0 = 4.0  # type: ignore[misc]


class TestXRayIonizationParameterXi:
    def test_analytical_value(self) -> None:
        # L_ion = 1e44 erg/s, n_H = 1e4 cm^-3, r = 1e18 cm => xi = 1e4 erg cm s^-1
        xi = xray_ionization_parameter_xi(1.0e44, 1.0e4, 1.0e18)
        assert math.isclose(xi, 1.0e4, rel_tol=1e-15)

    def test_scaling_relations(self) -> None:
        base = xray_ionization_parameter_xi(1.0e43, 1.0e5, 2.0e18)
        assert math.isclose(xray_ionization_parameter_xi(2.0e43, 1.0e5, 2.0e18), 2.0 * base, rel_tol=1e-15)
        assert math.isclose(xray_ionization_parameter_xi(1.0e43, 2.0e5, 2.0e18), 0.5 * base, rel_tol=1e-15)
        assert math.isclose(xray_ionization_parameter_xi(1.0e43, 1.0e5, 4.0e18), 0.25 * base, rel_tol=1e-15)

    @pytest.mark.parametrize(
        ("l_ion", "n_h", "xi_target"),
        [
            (1.0e44, 1.0e4, 1.0e2),
            (3.5e45, 2.0e6, 5.0e3),
            (1.0e42, 1.0e2, 10.0),
            (1.0e46, 1.0e8, 1.0e4),
            (5.0e40, 1.0, 0.5),
        ],
    )
    def test_exact_round_trip_pc_cm(self, l_ion: float, n_h: float, xi_target: float) -> None:
        r_pc = radius_from_xray_xi_pc(l_ion, n_h, xi_target)
        assert r_pc > 0.0
        xi_recovered = xray_ionization_parameter_xi(l_ion, n_h, r_pc * PC_CM)
        assert math.isclose(xi_recovered, xi_target, rel_tol=1e-13)

        r_pc_recovered = radius_from_xray_xi_pc(l_ion, n_h, xi_recovered)
        assert math.isclose(r_pc_recovered, r_pc, rel_tol=1e-13)

    def test_radius_analytical_benchmark(self) -> None:
        # At r = 1 pc, L = 1e44 erg/s, n_H = 1e4 cm^-3
        xi_1pc = 1.0e44 / (1.0e4 * PC_CM * PC_CM)
        r_pc = radius_from_xray_xi_pc(1.0e44, 1.0e4, xi_1pc)
        assert math.isclose(r_pc, 1.0, rel_tol=1e-14)

    @pytest.mark.parametrize("bad", [0.0, -1.0, True, False, float("nan"), float("inf"), float("-inf"), "1e44", None])
    def test_xi_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            xray_ionization_parameter_xi(bad, 1.0e4, 1.0e18)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            xray_ionization_parameter_xi(1.0e44, bad, 1.0e18)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            xray_ionization_parameter_xi(1.0e44, 1.0e4, bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad", [0.0, -1.0, True, False, float("nan"), float("inf"), float("-inf"), "100", None])
    def test_radius_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            radius_from_xray_xi_pc(bad, 1.0e4, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            radius_from_xray_xi_pc(1.0e44, bad, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            radius_from_xray_xi_pc(1.0e44, 1.0e4, bad)  # type: ignore[arg-type]

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError):
            xray_ionization_parameter_xi(1.0e300, 1.0e-100, 1.0e-100)
        with pytest.raises(ValueError):
            radius_from_xray_xi_pc(1.0e300, 1.0e-100, 1.0e-100)


class TestHeLikeGRatio:
    @pytest.mark.parametrize(
        ("f_flux", "i_flux", "r_flux", "expected_g", "expected_mech"),
        [
            (3.5, 1.5, 1.0, 5.0, "photoionized"),
            (3.0001, 1.0, 1.0, 4.0001, "photoionized"),
            (3.0, 1.0, 1.0, 4.0, "hybrid_photo_collisional"),
            (1.5, 1.0, 1.0, 2.5, "hybrid_photo_collisional"),
            (1.0, 0.5, 1.0, 1.5, "hybrid_photo_collisional"),
            (0.9999, 0.5, 1.0, 1.4999, "collisionally_ionized"),
            (0.6, 0.4, 1.0, 1.0, "collisionally_ionized"),
        ],
    )
    def test_ratio_and_classification_boundaries(
        self,
        f_flux: float,
        i_flux: float,
        r_flux: float,
        expected_g: float,
        expected_mech: str,
    ) -> None:
        g_val, mech = he_like_g_ratio(f_flux, i_flux, r_flux)
        assert math.isclose(g_val, expected_g, rel_tol=1e-14)
        assert mech == expected_mech

    def test_flux_scale_invariance(self) -> None:
        g1, m1 = he_like_g_ratio(3.2, 1.3, 1.0)
        g2, m2 = he_like_g_ratio(3.2e-14, 1.3e-14, 1.0e-14)
        assert math.isclose(g1, g2, rel_tol=1e-14)
        assert m1 == m2 == "photoionized"

    @pytest.mark.parametrize("bad", [0.0, -1.0, True, False, float("nan"), float("inf"), "1.0", None])
    def test_rejects_invalid_fluxes(self, bad: object) -> None:
        with pytest.raises(ValueError):
            he_like_g_ratio(bad, 1.0, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            he_like_g_ratio(1.0, bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            he_like_g_ratio(1.0, 1.0, bad)  # type: ignore[arg-type]


class TestHeLikeRRatioAndDensity:
    def test_r_ratio_basic_and_scale_invariance(self) -> None:
        assert math.isclose(he_like_r_ratio(3.95, 1.0), 3.95, rel_tol=1e-15)
        assert math.isclose(he_like_r_ratio(3.95e-13, 1.0e-13), 3.95, rel_tol=1e-14)

    @pytest.mark.parametrize("bad", [0.0, -2.0, True, False, float("nan"), float("inf"), "2.0", None])
    def test_r_ratio_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            he_like_r_ratio(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            he_like_r_ratio(1.0, bad)  # type: ignore[arg-type]

    def test_r_from_density_exact_limits(self) -> None:
        assert he_like_r_ratio_from_density(0.0) == DEFAULT_OVII_R0
        assert math.isclose(
            he_like_r_ratio_from_density(DEFAULT_OVII_N_CRIT_CM3),
            0.5 * DEFAULT_OVII_R0,
            rel_tol=1e-15,
        )
        assert math.isclose(
            he_like_r_ratio_from_density(3.0 * DEFAULT_OVII_N_CRIT_CM3),
            0.25 * DEFAULT_OVII_R0,
            rel_tol=1e-15,
        )

    def test_density_from_r_exact_limits(self) -> None:
        assert he_like_density_from_r_ratio_cm3(DEFAULT_OVII_R0) == 0.0
        assert math.isclose(
            he_like_density_from_r_ratio_cm3(0.5 * DEFAULT_OVII_R0),
            DEFAULT_OVII_N_CRIT_CM3,
            rel_tol=1e-15,
        )

    @pytest.mark.parametrize("ion", ["OVII", "NeIX", "MgXI", "SiXIII"])
    @pytest.mark.parametrize("scale", [0.0, 1.0e-3, 0.1, 0.5, 1.0, 5.0, 100.0, 1.0e4])
    def test_exact_round_trip_all_ions(self, ion: str, scale: float) -> None:
        params = HE_LIKE_TRIPLET_PARAMS[ion]
        n_e = scale * params.n_crit_cm3
        r_val = he_like_r_ratio_from_density(n_e, r0=params.r0, n_crit_cm3=params.n_crit_cm3)
        n_e_back = he_like_density_from_r_ratio_cm3(r_val, r0=params.r0, n_crit_cm3=params.n_crit_cm3)
        if n_e == 0.0:
            assert n_e_back == 0.0
        else:
            assert math.isclose(n_e_back, n_e, rel_tol=1e-12)

    def test_r_decreases_monotonically_with_density(self) -> None:
        densities = [0.0, 1.0e8, 1.0e9, 1.0e10, 3.1e10, 1.0e11, 1.0e12, 1.0e13]
        ratios = [he_like_r_ratio_from_density(ne) for ne in densities]
        assert all(a > b for a, b in zip(ratios, ratios[1:]))

    @pytest.mark.parametrize("bad_ne", [-1.0, -1.0e-10, True, False, float("nan"), float("inf"), "1e10", None])
    def test_r_from_density_rejects_invalid_ne(self, bad_ne: object) -> None:
        with pytest.raises(ValueError):
            he_like_r_ratio_from_density(bad_ne)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_param", [0.0, -1.0, True, False, float("nan"), float("inf"), None])
    def test_density_functions_reject_invalid_r0_and_ncrit(self, bad_param: object) -> None:
        with pytest.raises(ValueError):
            he_like_r_ratio_from_density(1.0e10, r0=bad_param)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            he_like_r_ratio_from_density(1.0e10, n_crit_cm3=bad_param)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            he_like_density_from_r_ratio_cm3(2.0, r0=bad_param)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            he_like_density_from_r_ratio_cm3(2.0, n_crit_cm3=bad_param)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "bad_r",
        [0.0, -1.0, DEFAULT_OVII_R0 + 1.0e-9, 5.0, True, False, float("nan"), float("inf"), "2.0", None],
    )
    def test_density_from_r_rejects_out_of_domain_r(self, bad_r: object) -> None:
        with pytest.raises(ValueError):
            he_like_density_from_r_ratio_cm3(bad_r)  # type: ignore[arg-type]


class TestHeLikeTripletSummary:
    def test_finite_density_regime_ovii(self) -> None:
        # r=1.0, i=2.0, f=3.95 => G = (3.95 + 2.0)/1.0 = 5.95 (photoionized)
        # R = 3.95 / 2.0 = R0 / 2 => n_e = n_c = 3.1e10 cm^-3
        summary = he_like_triplet_summary("OVII", r_flux=1.0, i_flux=2.0, f_flux=3.95)
        assert isinstance(summary, HeLikeTripletSummary)
        assert summary.ion == "OVII"
        assert summary.r_flux == 1.0
        assert summary.i_flux == 2.0
        assert summary.f_flux == 3.95
        assert math.isclose(summary.g_ratio, 5.95, rel_tol=1e-15)
        assert summary.mechanism == "photoionized"
        assert math.isclose(summary.r_ratio, 1.975, rel_tol=1e-15)
        assert summary.r0 == DEFAULT_OVII_R0
        assert summary.n_crit_cm3 == DEFAULT_OVII_N_CRIT_CM3
        assert summary.in_low_density_limit is False
        assert summary.n_e_cm3 is not None
        assert math.isclose(summary.n_e_cm3, DEFAULT_OVII_N_CRIT_CM3, rel_tol=1e-14)

    def test_low_density_limit_at_exact_r0_and_above_r0(self) -> None:
        # Exact R == R0 => low-density limit, n_e_cm3 is None
        s_eq = he_like_triplet_summary("OVII", r_flux=1.0, i_flux=1.0, f_flux=3.95)
        assert s_eq.in_low_density_limit is True
        assert s_eq.n_e_cm3 is None
        assert s_eq.mechanism == "photoionized"

        # R > R0 (e.g. noisy flux measurement above theoretical R0) => low-density limit
        s_above = he_like_triplet_summary("NeIX", r_flux=2.0, i_flux=1.0, f_flux=4.0)
        assert s_above.r_ratio == 4.0
        assert s_above.in_low_density_limit is True
        assert s_above.n_e_cm3 is None
        assert s_above.mechanism == "hybrid_photo_collisional"

    @pytest.mark.parametrize("ion", ["OVII", "NeIX", "MgXI", "SiXIII"])
    def test_summary_all_tabulated_ions(self, ion: str) -> None:
        params = HE_LIKE_TRIPLET_PARAMS[ion]
        # Choose f/i = 0.5 * R0 so n_e == n_crit exactly
        s = he_like_triplet_summary(ion, r_flux=5.0, i_flux=2.0, f_flux=params.r0)
        assert s.ion == ion
        assert s.mechanism == "collisionally_ionized"
        assert s.in_low_density_limit is False
        assert s.n_e_cm3 is not None
        assert math.isclose(s.n_e_cm3, params.n_crit_cm3, rel_tol=1e-14)

    def test_summary_is_frozen(self) -> None:
        s = he_like_triplet_summary("MgXI", r_flux=1.0, i_flux=1.0, f_flux=1.5)
        with pytest.raises(FrozenInstanceError):
            s.g_ratio = 9.0  # type: ignore[misc]

    @pytest.mark.parametrize("bad_ion", ["ovii", "O VII", "CV", "", 8, True, None])
    def test_summary_rejects_invalid_ion(self, bad_ion: object) -> None:
        with pytest.raises(ValueError):
            he_like_triplet_summary(bad_ion, 1.0, 1.0, 2.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_flux", [0.0, -1.0, True, False, float("nan"), float("inf"), None])
    def test_summary_rejects_invalid_fluxes(self, bad_flux: object) -> None:
        with pytest.raises(ValueError):
            he_like_triplet_summary("OVII", bad_flux, 1.0, 2.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            he_like_triplet_summary("OVII", 1.0, bad_flux, 2.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            he_like_triplet_summary("OVII", 1.0, 1.0, bad_flux)  # type: ignore[arg-type]
