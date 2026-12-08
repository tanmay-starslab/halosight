"""Unit tests for pure-Python GRB prompt emission and jet collimation physics."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError

import pytest

from cgs_client.galaxy_cosmic_grb_prompt import (
    AMATI02_E_PIVOT_ERG,
    AMATI02_NORM_KEV,
    AMATI02_SLOPE,
    FRAIL01_E_ISO_REF_ERG,
    FRAIL01_THETA_REF_RAD,
    MPC_CM,
    GrbPromptSummary,
    amati02_ep_rest_kev,
    frail01_jet_opening_angle_deg,
    grb_beaming_factor,
    grb_collimated_energy_erg,
    grb_e_iso_erg,
    grb_prompt_summary,
    grb_rest_t90_and_class,
)


class TestGrbEIso:
    def test_exact_formula_and_redshift_factor(self) -> None:
        fluence = 1.0e-5
        d_l_mpc = 1000.0
        d_l_cm = d_l_mpc * MPC_CM

        e_iso_z0 = grb_e_iso_erg(fluence, d_l_mpc, 0.0)
        expected_z0 = 4.0 * math.pi * d_l_cm * d_l_cm * fluence
        assert e_iso_z0 == pytest.approx(expected_z0, rel=1e-14)

        e_iso_z1 = grb_e_iso_erg(fluence, d_l_mpc, 1.0)
        assert e_iso_z1 == pytest.approx(0.5 * e_iso_z0, rel=1e-14)

        e_iso_z3 = grb_e_iso_erg(fluence, d_l_mpc, 3.0)
        assert e_iso_z3 == pytest.approx(0.25 * e_iso_z0, rel=1e-14)

    def test_scalings_fluence_distance_kcorr(self) -> None:
        base = grb_e_iso_erg(2.0e-5, 5000.0, 1.0, k_corr=1.0)
        assert grb_e_iso_erg(6.0e-5, 5000.0, 1.0, k_corr=1.0) == pytest.approx(3.0 * base, rel=1e-14)
        assert grb_e_iso_erg(2.0e-5, 10000.0, 1.0, k_corr=1.0) == pytest.approx(4.0 * base, rel=1e-14)
        assert grb_e_iso_erg(2.0e-5, 5000.0, 1.0, k_corr=1.35) == pytest.approx(1.35 * base, rel=1e-14)

    def test_canonical_long_grb_order_of_magnitude(self) -> None:
        # Typical luminous z=1 long GRB: S_gamma ~ 1e-4 erg/cm^2, D_L ~ 6700 Mpc -> E_iso ~ 2.7e53 erg
        e_iso = grb_e_iso_erg(1.0e-4, 6700.0, 1.0)
        assert 2.0e53 < e_iso < 3.5e53

    @pytest.mark.parametrize("bad_fluence", [0.0, -1.0e-5, math.nan, math.inf, -math.inf, True, False, "1e-5"])
    def test_invalid_fluence(self, bad_fluence: object) -> None:
        with pytest.raises(ValueError):
            grb_e_iso_erg(bad_fluence, 1000.0, 1.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_dl", [0.0, -100.0, math.nan, math.inf, True, False])
    def test_invalid_luminosity_distance(self, bad_dl: object) -> None:
        with pytest.raises(ValueError):
            grb_e_iso_erg(1.0e-5, bad_dl, 1.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_z", [-0.01, -1.0, math.nan, math.inf, True, False])
    def test_invalid_redshift(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            grb_e_iso_erg(1.0e-5, 1000.0, bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_k", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_k_corr(self, bad_k: object) -> None:
        with pytest.raises(ValueError):
            grb_e_iso_erg(1.0e-5, 1000.0, 1.0, k_corr=bad_k)  # type: ignore[arg-type]


class TestGrbBeamingAndCollimatedEnergy:
    def test_exact_isotropic_and_sixty_deg(self) -> None:
        assert grb_beaming_factor(90.0) == 1.0
        assert grb_beaming_factor(60.0) == pytest.approx(0.5, rel=1e-14)

    def test_small_angle_cancellation_free(self) -> None:
        # At 1e-6 deg, 1 - cos(theta) suffers total floating-point cancellation (0.0),
        # whereas 2 sin^2(theta/2) matches theta^2 / 2 to machine precision.
        theta_deg = 1.0e-6
        theta_rad = math.radians(theta_deg)
        f_b = grb_beaming_factor(theta_deg)
        assert f_b > 0.0
        assert f_b == pytest.approx(0.5 * theta_rad * theta_rad, rel=1e-12)

    def test_monotonicity(self) -> None:
        angles = [0.1, 1.0, 3.0, 10.0, 30.0, 60.0, 90.0]
        factors = [grb_beaming_factor(a) for a in angles]
        assert all(a < b for a, b in zip(factors, factors[1:]))
        assert all(0.0 < f <= 1.0 for f in factors)

    def test_collimated_energy_frail01_scale_and_limits(self) -> None:
        e_iso = 1.0e53
        assert grb_collimated_energy_erg(e_iso, 90.0) == e_iso
        # For theta_j = 8 deg, f_b ~ 9.73e-3 -> E_gamma ~ 9.7e50 erg (~1e51 erg standard reservoir)
        e_gamma = grb_collimated_energy_erg(e_iso, 8.0)
        assert 9.0e50 < e_gamma < 1.1e51
        assert e_gamma == pytest.approx(grb_beaming_factor(8.0) * e_iso, rel=1e-14)

    @pytest.mark.parametrize("bad_angle", [0.0, -5.0, 90.0001, 180.0, math.nan, math.inf, True, False])
    def test_invalid_jet_angle(self, bad_angle: object) -> None:
        with pytest.raises(ValueError):
            grb_beaming_factor(bad_angle)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            grb_collimated_energy_erg(1.0e52, bad_angle)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_e", [0.0, -1.0e52, math.nan, math.inf, True, False])
    def test_invalid_collimated_e_iso(self, bad_e: object) -> None:
        with pytest.raises(ValueError):
            grb_collimated_energy_erg(bad_e, 5.0)  # type: ignore[arg-type]


class TestAmati02Relation:
    def test_exact_at_pivot(self) -> None:
        assert amati02_ep_rest_kev(AMATI02_E_PIVOT_ERG) == AMATI02_NORM_KEV
        assert amati02_ep_rest_kev(5.0e51, norm_kev=120.0, slope_m=0.5, e_pivot_erg=5.0e51) == 120.0

    def test_power_law_scaling(self) -> None:
        ep_52 = amati02_ep_rest_kev(1.0e52)
        ep_54 = amati02_ep_rest_kev(1.0e54)
        assert ep_54 / ep_52 == pytest.approx(100.0**AMATI02_SLOPE, rel=1e-14)
        assert ep_54 == pytest.approx(95.0 * (100.0**0.52), rel=1e-14)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"e_iso_erg": 0.0},
            {"e_iso_erg": -1.0e52},
            {"e_iso_erg": math.nan},
            {"e_iso_erg": True},
            {"e_iso_erg": 1.0e52, "norm_kev": 0.0},
            {"e_iso_erg": 1.0e52, "slope_m": 0.0},
            {"e_iso_erg": 1.0e52, "slope_m": -0.5},
            {"e_iso_erg": 1.0e52, "e_pivot_erg": 0.0},
            {"e_iso_erg": 1.0e52, "norm_kev": False},
        ],
    )
    def test_invalid_amati_inputs(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            amati02_ep_rest_kev(**kwargs)  # type: ignore[arg-type]


class TestFrail01JetOpeningAngle:
    def test_reference_parameters(self) -> None:
        theta_ref = frail01_jet_opening_angle_deg(
            t_jet_days=1.0,
            e_iso_erg=FRAIL01_E_ISO_REF_ERG,
            redshift=1.0,
            n_ism_cm3=0.1,
            eta_gamma=0.2,
        )
        assert theta_ref == pytest.approx(math.degrees(FRAIL01_THETA_REF_RAD), rel=1e-14)
        assert theta_ref == pytest.approx(3.26585947, rel=1e-6)

    def test_exact_power_law_exponents(self) -> None:
        base = frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, n_ism_cm3=0.1, eta_gamma=0.2)

        # t_j^(3/8): 256^(3/8) = 8
        assert frail01_jet_opening_angle_deg(256.0, 1.0e53, 1.0) == pytest.approx(8.0 * base, rel=1e-14)
        # ((1+z)/2)^(-3/8): z=0 -> (1/2)^(-3/8) = 2^(3/8)
        assert frail01_jet_opening_angle_deg(1.0, 1.0e53, 0.0) == pytest.approx(
            base * (2.0**0.375), rel=1e-14
        )
        # E_iso^(-1/8): 256^(-1/8) = 1/2
        assert frail01_jet_opening_angle_deg(1.0, 256.0e53, 1.0) == pytest.approx(0.5 * base, rel=1e-14)
        # n^(1/8): 256^(1/8) = 2
        assert frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, n_ism_cm3=25.6) == pytest.approx(
            2.0 * base, rel=1e-14
        )
        # eta^(1/8): eta=1.0 (upper boundary allowed) -> 5^(1/8)
        assert frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, eta_gamma=1.0) == pytest.approx(
            base * (5.0**0.125), rel=1e-14
        )

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"t_jet_days": 0.0, "e_iso_erg": 1.0e53, "redshift": 1.0},
            {"t_jet_days": -1.0, "e_iso_erg": 1.0e53, "redshift": 1.0},
            {"t_jet_days": 1.0, "e_iso_erg": 0.0, "redshift": 1.0},
            {"t_jet_days": 1.0, "e_iso_erg": 1.0e53, "redshift": -0.1},
            {"t_jet_days": 1.0, "e_iso_erg": 1.0e53, "redshift": 1.0, "n_ism_cm3": 0.0},
            {"t_jet_days": 1.0, "e_iso_erg": 1.0e53, "redshift": 1.0, "eta_gamma": 0.0},
            {"t_jet_days": 1.0, "e_iso_erg": 1.0e53, "redshift": 1.0, "eta_gamma": 1.01},
            {"t_jet_days": True, "e_iso_erg": 1.0e53, "redshift": 1.0},
            {"t_jet_days": 1.0, "e_iso_erg": 1.0e53, "redshift": 1.0, "eta_gamma": True},
            {"t_jet_days": math.nan, "e_iso_erg": 1.0e53, "redshift": 1.0},
        ],
    )
    def test_invalid_frail01_inputs(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            frail01_jet_opening_angle_deg(**kwargs)  # type: ignore[arg-type]


class TestGrbRestT90AndClass:
    def test_short_and_long_boundary_observer_frame(self) -> None:
        t_rest_short, cls_short = grb_rest_t90_and_class(1.999, 0.5)
        assert t_rest_short == pytest.approx(1.999 / 1.5, rel=1e-14)
        assert cls_short == "short_grb"

        t_rest_boundary, cls_boundary = grb_rest_t90_and_class(2.0, 0.0)
        assert t_rest_boundary == 2.0
        assert cls_boundary == "long_grb"

        # High-z long GRB: T90_rest < 2 s, but observer-frame T90_obs >= 2 s -> "long_grb"
        t_rest_highz, cls_highz = grb_rest_t90_and_class(3.0, 4.0)
        assert t_rest_highz == pytest.approx(0.6, rel=1e-14)
        assert cls_highz == "long_grb"

    @pytest.mark.parametrize("bad_t90", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_t90(self, bad_t90: object) -> None:
        with pytest.raises(ValueError):
            grb_rest_t90_and_class(bad_t90, 1.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_z", [-0.5, math.nan, math.inf, True, False])
    def test_invalid_z(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            grb_rest_t90_and_class(10.0, bad_z)  # type: ignore[arg-type]


class TestGrbPromptSummary:
    def test_summary_from_jet_angle_is_frozen_and_consistent(self) -> None:
        summary = grb_prompt_summary(
            fluence_erg_cm2=1.0e-4,
            luminosity_distance_mpc=6700.0,
            redshift=1.0,
            t90_obs_s=30.0,
            jet_half_angle_deg=5.0,
            k_corr=1.1,
        )
        assert isinstance(summary, GrbPromptSummary)
        assert summary.t90_rest_s == pytest.approx(15.0, rel=1e-14)
        assert summary.duration_class == "long_grb"
        assert summary.e_iso_erg == pytest.approx(
            grb_e_iso_erg(1.0e-4, 6700.0, 1.0, k_corr=1.1), rel=1e-14
        )
        assert summary.beaming_factor == pytest.approx(grb_beaming_factor(5.0), rel=1e-14)
        assert summary.e_gamma_erg == pytest.approx(
            summary.beaming_factor * summary.e_iso_erg, rel=1e-14
        )
        assert summary.ep_rest_amati_kev == pytest.approx(
            amati02_ep_rest_kev(summary.e_iso_erg), rel=1e-14
        )

        with pytest.raises(FrozenInstanceError):
            summary.redshift = 2.0  # type: ignore[misc]

    def test_summary_from_t_jet_days(self) -> None:
        summary = grb_prompt_summary(
            fluence_erg_cm2=5.0e-5,
            luminosity_distance_mpc=6700.0,
            redshift=1.0,
            t90_obs_s=0.5,
            t_jet_days=2.0,
        )
        expected_theta = frail01_jet_opening_angle_deg(2.0, summary.e_iso_erg, 1.0)
        assert summary.jet_half_angle_deg == pytest.approx(expected_theta, rel=1e-14)
        assert summary.duration_class == "short_grb"
        assert summary.e_gamma_erg == pytest.approx(
            grb_collimated_energy_erg(summary.e_iso_erg, expected_theta), rel=1e-14
        )

    def test_summary_mutual_exclusivity_and_unphysical_inferred_angle(self) -> None:
        with pytest.raises(ValueError, match="exactly one"):
            grb_prompt_summary(1.0e-5, 1000.0, 1.0, 10.0)
        with pytest.raises(ValueError, match="exactly one"):
            grb_prompt_summary(1.0e-5, 1000.0, 1.0, 10.0, jet_half_angle_deg=5.0, t_jet_days=1.0)
        # Extreme t_jet_days yielding inferred theta_j > 90 deg must fail validation
        with pytest.raises(ValueError, match="90"):
            grb_prompt_summary(1.0e-9, 100.0, 0.1, 10.0, t_jet_days=1.0e6)
