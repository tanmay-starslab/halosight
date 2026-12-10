"""Tests for cgs_client.galaxy_radio_hi."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_radio_hi as hi


class TestConstantsAndExports:
    def test_all_exports_exist(self) -> None:
        for name in hi.__all__:
            assert hasattr(hi, name), f"Missing exported symbol {name}"

    def test_physical_constants(self) -> None:
        assert math.isclose(hi.HI_REST_FREQ_MHZ, 1420.405751768, rel_tol=1e-12)
        assert math.isclose(hi.HI_REST_WAVELENGTH_CM, 21.106114054160, rel_tol=1e-12)
        assert hi.HI_MASS_FLUX_COEFF == 2.356e5
        assert hi.HI_TB_TO_NHI_COEFF == 1.8224e18
        assert hi.WANG16_SLOPE == 0.506
        assert hi.WANG16_INTERCEPT == -3.293
        assert hi.WANG16_INTRINSIC_SCATTER_DEX == 0.06
        assert hi.DEFAULT_HE_FACTOR == 1.36


class TestHIMassAndFlux:
    def test_exact_anchor_at_unit_flux_and_distance(self) -> None:
        assert hi.hi_mass_from_flux_msun(1.0, 1.0) == 2.356e5
        assert hi.hi_mass_from_flux_msun(1.0, 1.0, redshift=0.0) == 2.356e5

    def test_redshift_and_distance_scaling(self) -> None:
        m0 = hi.hi_mass_from_flux_msun(2.5, 10.0, redshift=0.0)
        assert math.isclose(m0, 2.356e5 * 100.0 * 2.5, rel_tol=1e-14)

        m_z = hi.hi_mass_from_flux_msun(2.5, 10.0, redshift=0.25)
        assert math.isclose(m_z, m0 / 1.25, rel_tol=1e-14)

        # Quadratic distance scaling
        m_2d = hi.hi_mass_from_flux_msun(2.5, 20.0, redshift=0.0)
        assert math.isclose(m_2d, 4.0 * m0, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("s_int", "d_l", "z"),
        [
            (1.0, 1.0, 0.0),
            (0.05, 45.2, 0.01),
            (12.3, 180.0, 0.042),
            (1e-3, 1500.0, 0.3),
            (250.0, 3.5, 0.0),
        ],
    )
    def test_mass_flux_round_trip(self, s_int: float, d_l: float, z: float) -> None:
        m_hi = hi.hi_mass_from_flux_msun(s_int, d_l, redshift=z)
        s_back = hi.hi_flux_from_mass_jy_kms(m_hi, d_l, redshift=z)
        assert math.isclose(s_back, s_int, rel_tol=1e-13)

        m_back = hi.hi_mass_from_flux_msun(s_back, d_l, redshift=z)
        assert math.isclose(m_back, m_hi, rel_tol=1e-13)

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "1.0"])
    def test_invalid_mass_flux_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            hi.hi_mass_from_flux_msun(bad, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.hi_mass_from_flux_msun(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.hi_flux_from_mass_jy_kms(bad, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.hi_flux_from_mass_jy_kms(1e9, bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_z", [-0.01, -1.0, float("nan"), float("inf"), True, False])
    def test_invalid_redshift(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            hi.hi_mass_from_flux_msun(1.0, 10.0, redshift=bad_z)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.hi_flux_from_mass_jy_kms(1e9, 10.0, redshift=bad_z)  # type: ignore[arg-type]

    def test_overflow_rejected(self) -> None:
        with pytest.raises(ValueError):
            hi.hi_mass_from_flux_msun(1.0, 1e200)


class TestColumnDensityAndTb:
    def test_draine11_anchor(self) -> None:
        assert hi.hi_column_density_from_tb_cm2(1.0) == 1.8224e18
        assert math.isclose(hi.integrated_tb_from_nhi_k_kms(1.8224e18), 1.0, rel_tol=1e-15)

    @pytest.mark.parametrize("int_tb", [0.1, 1.0, 55.0, 500.0, 1.2e4])
    def test_tb_nhi_round_trip(self, int_tb: float) -> None:
        n_hi = hi.hi_column_density_from_tb_cm2(int_tb)
        tb_back = hi.integrated_tb_from_nhi_k_kms(n_hi)
        assert math.isclose(tb_back, int_tb, rel_tol=1e-14)

    @pytest.mark.parametrize("bad", [0.0, -5.0, float("nan"), float("inf"), True, False])
    def test_invalid_tb_or_nhi(self, bad: object) -> None:
        with pytest.raises(ValueError):
            hi.hi_column_density_from_tb_cm2(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.integrated_tb_from_nhi_k_kms(bad)  # type: ignore[arg-type]


class TestWang16SizeMass:
    def test_wang16_1e10_msun_anchor(self) -> None:
        d_hi = hi.wang16_hi_diameter_kpc(1.0e10)
        expected = 10.0 ** (0.506 * 10.0 - 3.293)
        assert math.isclose(d_hi, expected, rel_tol=1e-14)
        assert math.isclose(d_hi, 58.47900841444812, rel_tol=1e-12)
        assert math.isclose(d_hi, 58.5, rel_tol=1e-3)

    @pytest.mark.parametrize("m_hi", [1e7, 1e8, 1e9, 1e10, 5e10])
    def test_wang16_round_trip_default(self, m_hi: float) -> None:
        d_hi = hi.wang16_hi_diameter_kpc(m_hi)
        m_back = hi.wang16_hi_mass_from_diameter_msun(d_hi)
        assert math.isclose(m_back, m_hi, rel_tol=1e-13)

    def test_wang16_round_trip_custom_parameters(self) -> None:
        m_hi = 3.2e9
        d_hi = hi.wang16_hi_diameter_kpc(m_hi, slope=0.50, intercept=-3.25)
        m_back = hi.wang16_hi_mass_from_diameter_msun(d_hi, slope=0.50, intercept=-3.25)
        assert math.isclose(m_back, m_hi, rel_tol=1e-13)

    def test_wang16_monotonicity(self) -> None:
        masses = [1e7, 1e8, 1e9, 1e10, 1e11]
        diameters = [hi.wang16_hi_diameter_kpc(m) for m in masses]
        assert all(d1 < d2 for d1, d2 in zip(diameters, diameters[1:]))

    @pytest.mark.parametrize("bad", [0.0, -1e9, float("nan"), float("inf"), True, False])
    def test_wang16_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            hi.wang16_hi_diameter_kpc(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.wang16_hi_mass_from_diameter_msun(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.wang16_hi_diameter_kpc(1e9, slope=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.wang16_hi_mass_from_diameter_msun(20.0, slope=bad)  # type: ignore[arg-type]

    def test_wang16_overflow_rejected(self) -> None:
        with pytest.raises(ValueError):
            hi.wang16_hi_diameter_kpc(1e10, slope=100.0)
        with pytest.raises(ValueError):
            hi.wang16_hi_mass_from_diameter_msun(1e10, slope=1e-3)


class TestHIDeficiency:
    def test_deficiency_signs_and_values(self) -> None:
        # Normal galaxy
        assert hi.hi_deficiency_dex(1e10, 1e10) == 0.0
        # H I-deficient cluster galaxy (10x stripped -> +1.0 dex)
        assert math.isclose(hi.hi_deficiency_dex(1e10, 1e9), 1.0, rel_tol=1e-14)
        # H I-rich galaxy (2x richer -> -log10(2) dex)
        assert math.isclose(hi.hi_deficiency_dex(1e9, 2e9), -math.log10(2.0), rel_tol=1e-14)

    def test_deficiency_antisymmetry(self) -> None:
        d_ab = hi.hi_deficiency_dex(4.5e9, 1.2e9)
        d_ba = hi.hi_deficiency_dex(1.2e9, 4.5e9)
        assert math.isclose(d_ab, -d_ba, rel_tol=1e-14)

    @pytest.mark.parametrize("bad", [0.0, -1e8, float("nan"), float("inf"), True, False])
    def test_deficiency_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            hi.hi_deficiency_dex(bad, 1e9)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.hi_deficiency_dex(1e9, bad)  # type: ignore[arg-type]


class TestW50RotationVelocity:
    def test_edge_on_zero_redshift_no_turbulence(self) -> None:
        assert math.isclose(hi.w50_rotation_velocity_kms(400.0, 90.0), 200.0, rel_tol=1e-14)

    def test_inclined_redshift_and_turbulence(self) -> None:
        # W50_obs = 330, z = 0.1 -> W50_rest = 300; W_turb = 20 -> 280; sin(30 deg) = 0.5 -> 280
        v_rot = hi.w50_rotation_velocity_kms(
            330.0,
            30.0,
            redshift=0.1,
            turbulent_width_kms=20.0,
        )
        assert math.isclose(v_rot, 280.0, rel_tol=1e-14)

    def test_inclination_and_turbulence_monotonicity(self) -> None:
        v_30 = hi.w50_rotation_velocity_kms(300.0, 30.0)
        v_60 = hi.w50_rotation_velocity_kms(300.0, 60.0)
        v_90 = hi.w50_rotation_velocity_kms(300.0, 90.0)
        assert v_30 > v_60 > v_90

        v_no_turb = hi.w50_rotation_velocity_kms(300.0, 60.0, turbulent_width_kms=0.0)
        v_turb = hi.w50_rotation_velocity_kms(300.0, 60.0, turbulent_width_kms=15.0)
        assert v_no_turb > v_turb

    @pytest.mark.parametrize("bad_inc", [0.0, -15.0, 90.001, 180.0, float("nan"), float("inf"), True])
    def test_invalid_inclination(self, bad_inc: object) -> None:
        with pytest.raises(ValueError):
            hi.w50_rotation_velocity_kms(300.0, bad_inc)  # type: ignore[arg-type]

    def test_turbulent_width_must_be_less_than_rest_frame_w50(self) -> None:
        # Equal to rest-frame width
        with pytest.raises(ValueError):
            hi.w50_rotation_velocity_kms(100.0, 60.0, turbulent_width_kms=100.0)
        # Exceeds rest-frame width after (1+z) correction even though W50_obs > W_turb
        with pytest.raises(ValueError):
            hi.w50_rotation_velocity_kms(105.0, 60.0, redshift=0.1, turbulent_width_kms=100.0)
        # Negative turbulent width
        with pytest.raises(ValueError):
            hi.w50_rotation_velocity_kms(200.0, 60.0, turbulent_width_kms=-5.0)

    @pytest.mark.parametrize("bad", [0.0, -200.0, float("nan"), float("inf"), True, False])
    def test_invalid_w50(self, bad: object) -> None:
        with pytest.raises(ValueError):
            hi.w50_rotation_velocity_kms(bad, 60.0)  # type: ignore[arg-type]


class TestAtomicGasFraction:
    def test_default_helium_factor_and_bounds(self) -> None:
        f_hi = hi.atomic_gas_fraction(1e9, 1e10)
        expected = (1.36 * 1e9) / (1e10 + 1.36 * 1e9)
        assert math.isclose(f_hi, expected, rel_tol=1e-14)
        assert 0.0 < f_hi < 1.0

    def test_equal_masses_with_unit_he_factor(self) -> None:
        assert math.isclose(hi.atomic_gas_fraction(1e9, 1e9, he_factor=1.0), 0.5, rel_tol=1e-15)

    def test_extreme_large_masses_no_overflow(self) -> None:
        f_hi = hi.atomic_gas_fraction(1e308, 1e308, he_factor=1.36)
        assert math.isclose(f_hi, 1.36 / 2.36, rel_tol=1e-14)

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), True, False])
    def test_invalid_gas_fraction_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            hi.atomic_gas_fraction(bad, 1e10)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.atomic_gas_fraction(1e9, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hi.atomic_gas_fraction(1e9, 1e10, he_factor=bad)  # type: ignore[arg-type]


class TestHIObservationSummary:
    def test_minimal_summary_and_immutability(self) -> None:
        summary = hi.summarize_hi_observation(10.0, 20.0)
        assert isinstance(summary, hi.HIObservationSummary)
        assert math.isclose(summary.m_hi_msun, hi.hi_mass_from_flux_msun(10.0, 20.0), rel_tol=1e-14)
        assert math.isclose(summary.d_hi_kpc, hi.wang16_hi_diameter_kpc(summary.m_hi_msun), rel_tol=1e-14)
        assert summary.hi_deficiency_dex is None
        assert summary.v_rot_kms is None
        assert summary.atomic_gas_fraction is None

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.m_hi_msun = 0.0  # type: ignore[misc]

    def test_full_summary(self) -> None:
        summary = hi.summarize_hi_observation(
            12.5,
            35.0,
            redshift=0.008,
            m_star_msun=2.5e10,
            m_hi_expected_msun=5.0e9,
            w50_obs_kms=320.0,
            inclination_deg=55.0,
            turbulent_width_kms=10.0,
        )
        expected_m_hi = hi.hi_mass_from_flux_msun(12.5, 35.0, redshift=0.008)
        assert math.isclose(summary.m_hi_msun, expected_m_hi, rel_tol=1e-14)
        assert math.isclose(summary.d_hi_kpc, hi.wang16_hi_diameter_kpc(expected_m_hi), rel_tol=1e-14)
        assert summary.hi_deficiency_dex is not None
        assert math.isclose(
            summary.hi_deficiency_dex,
            hi.hi_deficiency_dex(5.0e9, expected_m_hi),
            rel_tol=1e-14,
        )
        assert summary.v_rot_kms is not None
        assert math.isclose(
            summary.v_rot_kms,
            hi.w50_rotation_velocity_kms(320.0, 55.0, redshift=0.008, turbulent_width_kms=10.0),
            rel_tol=1e-14,
        )
        assert summary.atomic_gas_fraction is not None
        assert math.isclose(
            summary.atomic_gas_fraction,
            hi.atomic_gas_fraction(expected_m_hi, 2.5e10),
            rel_tol=1e-14,
        )

    def test_mismatched_kinematic_arguments_raise(self) -> None:
        with pytest.raises(ValueError, match="w50_obs_kms and inclination_deg"):
            hi.summarize_hi_observation(10.0, 20.0, w50_obs_kms=300.0)
        with pytest.raises(ValueError, match="w50_obs_kms and inclination_deg"):
            hi.summarize_hi_observation(10.0, 20.0, inclination_deg=60.0)
