"""Tests for cgs_client.galaxy_cosmic_interstellar_shocks."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError

import pytest

from cgs_client import galaxy_cosmic_interstellar_shocks as mod
from cgs_client.galaxy_cosmic_interstellar_shocks import (
    DEFAULT_COOLING_COLUMN_100KMS_CM2,
    DEFAULT_COOLING_COLUMN_SLOPE,
    DEFAULT_MU_H,
    DEFAULT_V_CRIT_DISSOC_KMS,
    DOPITA96_HBETA_FLUX_100KMS_CGS,
    DOPITA96_HBETA_VELOCITY_SLOPE,
    KM_CM,
    MHD_SHOCK_C_TYPE,
    MHD_SHOCK_J_TYPE,
    MIN_ALFVEN_MACH,
    PC_CM,
    PROTON_MASS_G,
    InterstellarShockParams,
    InterstellarShockSummary,
    classify_mhd_shock_type,
    dopita96_radiative_shock_hbeta_flux_cgs,
    interstellar_shock_summary,
    isothermal_shock_compression,
    magnetized_isothermal_compression,
    radiative_cooling_column_cm2,
    shock_kinetic_energy_flux_cgs,
)


class TestIsothermalShockCompression:
    """Tests for isothermal_shock_compression."""

    def test_exact_square_scaling(self) -> None:
        assert isothermal_shock_compression(2.0) == pytest.approx(4.0, rel=1e-15)
        assert isothermal_shock_compression(10.0) == pytest.approx(100.0, rel=1e-15)
        assert isothermal_shock_compression(30.0) == pytest.approx(900.0, rel=1e-15)

    def test_unity_limit_approaching_one_from_above(self) -> None:
        eps = 1.0e-9
        r = isothermal_shock_compression(1.0 + eps)
        assert r > 1.0
        assert r == pytest.approx(1.0 + 2.0 * eps, rel=1e-8)

    def test_integer_input_returns_float(self) -> None:
        r = isothermal_shock_compression(5)
        assert isinstance(r, float)
        assert r == 25.0

    @pytest.mark.parametrize(
        "bad_mach",
        [1.0, 0.999999, 0.0, -5.0, float("nan"), float("inf"), float("-inf"), True, False, "10"],
    )
    def test_invalid_inputs_raise(self, bad_mach: object) -> None:
        with pytest.raises(ValueError):
            isothermal_shock_compression(bad_mach)  # type: ignore[arg-type]

    def test_overflow_raises(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            isothermal_shock_compression(1.0e200)


class TestMagnetizedIsothermalCompression:
    """Tests for magnetized_isothermal_compression (Draine 2011, Eq. 36.44)."""

    def test_exact_sqrt2_scaling(self) -> None:
        assert magnetized_isothermal_compression(1.0) == pytest.approx(math.sqrt(2.0), rel=1e-15)
        assert magnetized_isothermal_compression(10.0) == pytest.approx(
            10.0 * math.sqrt(2.0), rel=1e-15
        )
        assert magnetized_isothermal_compression(math.sqrt(2.0)) == pytest.approx(2.0, rel=1e-15)

    def test_approaching_minimum_alfven_mach_from_above(self) -> None:
        ma = math.nextafter(MIN_ALFVEN_MACH, math.inf)
        r = magnetized_isothermal_compression(ma)
        assert r > 1.0
        assert r == pytest.approx(1.0, abs=1e-12)

    def test_magnetic_pressure_caps_strong_isothermal_compression(self) -> None:
        # Typical WNM/CNM radiative shock: M_s = 30, M_A = 10 -> r_mag << r_iso
        r_iso = isothermal_shock_compression(30.0)
        r_mag = magnetized_isothermal_compression(10.0)
        assert r_iso == pytest.approx(900.0)
        assert r_mag == pytest.approx(10.0 * math.sqrt(2.0))
        assert r_mag < r_iso

    @pytest.mark.parametrize(
        "bad_mach",
        [
            MIN_ALFVEN_MACH,
            0.7,
            0.5,
            0.0,
            -2.0,
            float("nan"),
            float("inf"),
            float("-inf"),
            True,
            False,
            "2.0",
        ],
    )
    def test_invalid_inputs_raise(self, bad_mach: object) -> None:
        with pytest.raises(ValueError):
            magnetized_isothermal_compression(bad_mach)  # type: ignore[arg-type]

    def test_overflow_raises(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            magnetized_isothermal_compression(1.5e308)


class TestShockKineticEnergyFlux:
    """Tests for shock_kinetic_energy_flux_cgs."""

    def test_reference_value_100kms_1cm3(self) -> None:
        expected = 0.5 * DEFAULT_MU_H * PROTON_MASS_G * 1.0 * (100.0 * KM_CM) ** 3
        actual = shock_kinetic_energy_flux_cgs(1.0, 100.0)
        assert actual == pytest.approx(expected, rel=1e-15)
        assert actual == pytest.approx(1.170835346583e-3, rel=1e-12)

    def test_linear_density_and_cubic_velocity_scaling(self) -> None:
        f1 = shock_kinetic_energy_flux_cgs(1.0, 100.0)
        f_n = shock_kinetic_energy_flux_cgs(10.0, 100.0)
        f_v = shock_kinetic_energy_flux_cgs(1.0, 200.0)
        f_mu = shock_kinetic_energy_flux_cgs(1.0, 100.0, mu_h=2.8)
        assert f_n == pytest.approx(10.0 * f1, rel=1e-14)
        assert f_v == pytest.approx(8.0 * f1, rel=1e-14)
        assert f_mu == pytest.approx(2.0 * f1, rel=1e-14)

    @pytest.mark.parametrize(
        "bad_val",
        [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "1.0"],
    )
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            shock_kinetic_energy_flux_cgs(bad_val, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            shock_kinetic_energy_flux_cgs(1.0, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            shock_kinetic_energy_flux_cgs(1.0, 100.0, mu_h=bad_val)  # type: ignore[arg-type]

    def test_overflow_raises(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            shock_kinetic_energy_flux_cgs(1.0, 1.0e150)


class TestDopita96HbetaFlux:
    """Tests for dopita96_radiative_shock_hbeta_flux_cgs (Dopita & Sutherland 1996, Eq. 3.3)."""

    def test_exact_pivot_100kms_1cm3(self) -> None:
        assert dopita96_radiative_shock_hbeta_flux_cgs(1.0, 100.0) == DOPITA96_HBETA_FLUX_100KMS_CGS
        assert dopita96_radiative_shock_hbeta_flux_cgs(1.0, 100.0) == 7.44e-6

    def test_fast_shock_scaling(self) -> None:
        f_200 = dopita96_radiative_shock_hbeta_flux_cgs(1.0, 200.0)
        expected_200 = 7.44e-6 * (2.0**DOPITA96_HBETA_VELOCITY_SLOPE)
        assert f_200 == pytest.approx(expected_200, rel=1e-15)

        f_500_n10 = dopita96_radiative_shock_hbeta_flux_cgs(10.0, 500.0)
        expected_500 = 7.44e-6 * (5.0**2.41) * 10.0
        assert f_500_n10 == pytest.approx(expected_500, rel=1e-15)

    def test_hbeta_is_subdominant_fraction_of_shock_kinetic_flux(self) -> None:
        for v_kms in (150.0, 250.0, 500.0):
            f_hb = dopita96_radiative_shock_hbeta_flux_cgs(1.0, v_kms)
            f_sh = shock_kinetic_energy_flux_cgs(1.0, v_kms)
            frac = f_hb / f_sh
            assert 1.0e-4 < frac < 0.05

    @pytest.mark.parametrize(
        "bad_val",
        [0.0, -5.0, float("nan"), float("inf"), float("-inf"), True, False, "200"],
    )
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            dopita96_radiative_shock_hbeta_flux_cgs(bad_val, 200.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dopita96_radiative_shock_hbeta_flux_cgs(1.0, bad_val)  # type: ignore[arg-type]

    def test_overflow_raises(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            dopita96_radiative_shock_hbeta_flux_cgs(1.0, 1.0e200)


class TestRadiativeCoolingColumn:
    """Tests for radiative_cooling_column_cm2 (Hollenbach & McKee 1979; Draine & McKee 1993)."""

    def test_pivot_and_power_law_scaling(self) -> None:
        assert radiative_cooling_column_cm2(100.0) == pytest.approx(
            DEFAULT_COOLING_COLUMN_100KMS_CM2, rel=1e-15
        )
        n_200 = radiative_cooling_column_cm2(200.0)
        assert n_200 == pytest.approx(1.0e18 * (2.0**DEFAULT_COOLING_COLUMN_SLOPE), rel=1e-15)

        n_60 = radiative_cooling_column_cm2(60.0)
        n_1000 = radiative_cooling_column_cm2(1000.0)
        assert n_60 < 1.0e18 < n_200 < n_1000
        assert n_1000 == pytest.approx(1.0e18 * (10.0**4.2), rel=1e-14)

    def test_custom_normalization_and_slope(self) -> None:
        n_custom = radiative_cooling_column_cm2(
            200.0, n_cool_100kms_cm2=2.0e18, power_slope=4.0
        )
        assert n_custom == pytest.approx(2.0e18 * 16.0, rel=1e-15)

    @pytest.mark.parametrize(
        "bad_val",
        [0.0, -10.0, float("nan"), float("inf"), float("-inf"), True, False, "100"],
    )
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            radiative_cooling_column_cm2(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            radiative_cooling_column_cm2(100.0, n_cool_100kms_cm2=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            radiative_cooling_column_cm2(100.0, power_slope=bad_val)  # type: ignore[arg-type]

    def test_overflow_raises(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            radiative_cooling_column_cm2(1.0e100)


class TestClassifyMhdShockType:
    """Tests for classify_mhd_shock_type (Draine & McKee 1993)."""

    def test_c_type_below_both_thresholds(self) -> None:
        assert classify_mhd_shock_type(25.0, 100.0) == MHD_SHOCK_C_TYPE
        assert classify_mhd_shock_type(25.0, 100.0) == "c_type_continuous"
        assert classify_mhd_shock_type(15.0, 30.0, v_crit_dissoc_kms=50.0) == MHD_SHOCK_C_TYPE

    def test_j_type_above_or_equal_to_ion_magnetosonic_speed(self) -> None:
        assert classify_mhd_shock_type(30.0, 30.0, v_crit_dissoc_kms=50.0) == MHD_SHOCK_J_TYPE
        assert classify_mhd_shock_type(35.0, 30.0, v_crit_dissoc_kms=50.0) == "j_type_jump"

    def test_j_type_above_or_equal_to_dissociation_speed(self) -> None:
        assert classify_mhd_shock_type(50.0, 200.0) == MHD_SHOCK_J_TYPE
        assert classify_mhd_shock_type(80.0, 200.0) == MHD_SHOCK_J_TYPE

    def test_custom_v_crit_dissoc(self) -> None:
        assert classify_mhd_shock_type(45.0, 200.0, v_crit_dissoc_kms=40.0) == MHD_SHOCK_J_TYPE
        assert classify_mhd_shock_type(45.0, 200.0, v_crit_dissoc_kms=60.0) == MHD_SHOCK_C_TYPE

    @pytest.mark.parametrize(
        "bad_val",
        [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "50"],
    )
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            classify_mhd_shock_type(bad_val, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            classify_mhd_shock_type(25.0, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            classify_mhd_shock_type(
                25.0,
                100.0,
                v_crit_dissoc_kms=bad_val,  # type: ignore[arg-type]
            )


class TestDataclassesAndSummary:
    """Tests for InterstellarShockParams, InterstellarShockSummary, and summary helper."""

    def test_params_defaults_and_frozen(self) -> None:
        p = InterstellarShockParams()
        assert p.mu_h == DEFAULT_MU_H
        assert p.n_cool_100kms_cm2 == DEFAULT_COOLING_COLUMN_100KMS_CM2
        assert p.cooling_power_slope == DEFAULT_COOLING_COLUMN_SLOPE
        assert p.v_crit_dissoc_kms == DEFAULT_V_CRIT_DISSOC_KMS
        with pytest.raises(FrozenInstanceError):
            p.mu_h = 2.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"mu_h": 0.0},
            {"mu_h": True},
            {"n_cool_100kms_cm2": -1.0},
            {"cooling_power_slope": float("nan")},
            {"v_crit_dissoc_kms": float("inf")},
        ],
    )
    def test_params_validation(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            InterstellarShockParams(**kwargs)  # type: ignore[arg-type]

    def test_summary_fast_j_type_magnetically_cushioned_shock(self) -> None:
        s = interstellar_shock_summary(
            n_h_cm3=1.0,
            v_shock_kms=200.0,
            mach_sonic=20.0,
            mach_alfven=10.0,
            v_ion_magnetosonic_kms=150.0,
        )
        assert isinstance(s, InterstellarShockSummary)
        assert s.isothermal_compression == pytest.approx(400.0, rel=1e-15)
        assert s.magnetized_compression == pytest.approx(10.0 * math.sqrt(2.0), rel=1e-15)
        assert s.effective_compression == s.magnetized_compression
        assert s.is_magnetically_cushioned is True
        assert s.kinetic_energy_flux_cgs == pytest.approx(
            shock_kinetic_energy_flux_cgs(1.0, 200.0), rel=1e-15
        )
        assert s.hbeta_flux_cgs == pytest.approx(
            dopita96_radiative_shock_hbeta_flux_cgs(1.0, 200.0), rel=1e-15
        )
        assert s.hbeta_radiative_efficiency == pytest.approx(
            s.hbeta_flux_cgs / s.kinetic_energy_flux_cgs, rel=1e-15
        )
        assert s.cooling_column_cm2 == pytest.approx(
            radiative_cooling_column_cm2(200.0), rel=1e-15
        )
        assert s.cooling_length_pc == pytest.approx(
            (s.cooling_column_cm2 / 1.0) / PC_CM, rel=1e-15
        )
        assert s.mhd_shock_type == MHD_SHOCK_J_TYPE

        with pytest.raises(FrozenInstanceError):
            s.mhd_shock_type = MHD_SHOCK_C_TYPE  # type: ignore[misc]

    def test_summary_c_type_weakly_magnetized_shock(self) -> None:
        s = interstellar_shock_summary(
            n_h_cm3=100.0,
            v_shock_kms=25.0,
            mach_sonic=2.0,
            mach_alfven=10.0,
            v_ion_magnetosonic_kms=100.0,
            params=InterstellarShockParams(v_crit_dissoc_kms=45.0),
        )
        assert s.isothermal_compression == pytest.approx(4.0)
        assert s.magnetized_compression == pytest.approx(10.0 * math.sqrt(2.0))
        assert s.effective_compression == s.isothermal_compression
        assert s.is_magnetically_cushioned is False
        assert s.mhd_shock_type == MHD_SHOCK_C_TYPE

    def test_summary_invalid_params_type_raises(self) -> None:
        with pytest.raises(ValueError, match="InterstellarShockParams"):
            interstellar_shock_summary(
                1.0,
                100.0,
                10.0,
                5.0,
                80.0,
                params={"mu_h": 1.4},  # type: ignore[arg-type]
            )

    def test_dunder_all_exports_exist(self) -> None:
        for name in mod.__all__:
            assert hasattr(mod, name), f"Missing exported symbol: {name}"
