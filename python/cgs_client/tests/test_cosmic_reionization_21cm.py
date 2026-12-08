"""Unit tests for cgs_client.cosmic_reionization_21cm."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.cosmic_reionization_21cm import (
    DEFAULT_OMEGA_B_H2,
    DEFAULT_OMEGA_M_H2,
    DEFAULT_T_CMB0_K,
    DEFAULT_Z_DECOUPLE,
    FURLANETTO06_OMEGA_B_H2_REF,
    FURLANETTO06_OMEGA_M_H2_REF,
    FURLANETTO06_TB_PREFACTOR_MK,
    HI_21CM_REST_FREQ_MHZ,
    SPEED_OF_LIGHT_KMS,
    WF_COUPLING_PREFACTOR,
    DelayWedgeGeometry,
    EoR21cmState,
    adiabatic_igm_gas_temp_k,
    build_delay_wedge_geometry,
    delay_spectrum_horizon_slope,
    differential_brightness_temp_mk,
    evaluate_eor_21cm_state,
    hi_21cm_observed_freq_mhz,
    redshift_from_hi_21cm_freq_mhz,
    spin_temperature_k,
    wouthuysen_field_coupling_x_alpha,
)


class TestFrequencyRedshiftMapping:
    def test_z8_observed_frequency(self) -> None:
        freq = hi_21cm_observed_freq_mhz(8.0)
        assert freq == pytest.approx(157.82286130777777, rel=1e-12)
        assert freq == pytest.approx(157.82, abs=1e-2)

    def test_z0_rest_frequency(self) -> None:
        assert hi_21cm_observed_freq_mhz(0.0) == pytest.approx(
            HI_21CM_REST_FREQ_MHZ, rel=1e-15
        )
        assert redshift_from_hi_21cm_freq_mhz(HI_21CM_REST_FREQ_MHZ) == 0.0

    @pytest.mark.parametrize("z", [0.0, 0.5, 6.0, 8.0, 12.5, 20.0, 150.0, 1100.0])
    def test_exact_round_trip(self, z: float) -> None:
        nu = hi_21cm_observed_freq_mhz(z)
        z_rec = redshift_from_hi_21cm_freq_mhz(nu)
        assert z_rec == pytest.approx(z, rel=1e-12, abs=1e-12)

    @pytest.mark.parametrize("bad_z", [-0.1, -10.0, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_redshift_rejected(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            hi_21cm_observed_freq_mhz(bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "bad_nu",
        [
            0.0,
            -100.0,
            HI_21CM_REST_FREQ_MHZ + 1e-6,
            2000.0,
            math.nan,
            math.inf,
            True,
            False,
        ],
    )
    def test_invalid_frequency_rejected(self, bad_nu: object) -> None:
        with pytest.raises(ValueError):
            redshift_from_hi_21cm_freq_mhz(bad_nu)  # type: ignore[arg-type]


class TestSpinTemperature:
    def test_zero_coupling_equals_cmb_exact(self) -> None:
        t_cmb = 27.2548
        assert spin_temperature_k(t_cmb, 5.0, 0.0, 0.0) == t_cmb
        assert spin_temperature_k(t_cmb, 500.0, 0.0, 0.0, t_color_k=100.0) == t_cmb

    def test_strong_coupling_approaches_kinetic_temp(self) -> None:
        t_s = spin_temperature_k(50.0, 10.0, 1e8, 0.0)
        assert t_s == pytest.approx(10.0, rel=1e-7)

        t_s_alpha = spin_temperature_k(50.0, 10.0, 0.0, 1e8)
        assert t_s_alpha == pytest.approx(10.0, rel=1e-7)

        # Extreme coupling does not overflow IEEE-754 float64
        t_s_huge = spin_temperature_k(50.0, 12.5, 1e250, 1e250)
        assert t_s_huge == pytest.approx(12.5, rel=1e-12)

    def test_distinct_color_temperature(self) -> None:
        # Pure Ly-alpha coupling drives T_S -> T_c rather than T_K
        t_s = spin_temperature_k(50.0, 10.0, 0.0, 1e9, t_color_k=25.0)
        assert t_s == pytest.approx(25.0, rel=1e-7)

    @pytest.mark.parametrize(
        ("t_cmb", "t_k", "t_c", "x_c", "x_a"),
        [
            (50.0, 6.0, 6.0, 0.1, 10.0),
            (30.0, 500.0, 450.0, 2.0, 5.0),
            (27.25, 27.25, 27.25, 1.0, 1.0),
            (40.0, 15.0, 80.0, 0.5, 0.5),
            (10.0, 1000.0, 5.0, 1e-4, 1e4),
        ],
    )
    def test_spin_temp_bounded_by_component_temps(
        self, t_cmb: float, t_k: float, t_c: float, x_c: float, x_a: float
    ) -> None:
        t_s = spin_temperature_k(t_cmb, t_k, x_c, x_a, t_color_k=t_c)
        assert min(t_cmb, t_k, t_c) <= t_s <= max(t_cmb, t_k, t_c)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"t_cmb_k": 0.0, "t_kinetic_k": 10.0, "x_coll": 1.0, "x_alpha": 1.0},
            {"t_cmb_k": -5.0, "t_kinetic_k": 10.0, "x_coll": 1.0, "x_alpha": 1.0},
            {"t_cmb_k": 30.0, "t_kinetic_k": 0.0, "x_coll": 1.0, "x_alpha": 1.0},
            {"t_cmb_k": 30.0, "t_kinetic_k": 10.0, "x_coll": -0.1, "x_alpha": 1.0},
            {"t_cmb_k": 30.0, "t_kinetic_k": 10.0, "x_coll": 1.0, "x_alpha": -1.0},
            {"t_cmb_k": 30.0, "t_kinetic_k": 10.0, "x_coll": 1.0, "x_alpha": 1.0, "t_color_k": 0.0},
            {"t_cmb_k": True, "t_kinetic_k": 10.0, "x_coll": 1.0, "x_alpha": 1.0},
            {"t_cmb_k": 30.0, "t_kinetic_k": math.nan, "x_coll": 1.0, "x_alpha": 1.0},
        ],
    )
    def test_invalid_spin_temp_inputs(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            spin_temperature_k(**kwargs)  # type: ignore[arg-type]


class TestDifferentialBrightnessTemp:
    def test_exact_zero_when_tspin_equals_tcmb_or_xhi_zero_or_void(self) -> None:
        z = 9.0
        t_cmb_z = DEFAULT_T_CMB0_K * (1.0 + z)
        assert differential_brightness_temp_mk(z, 1.0, t_cmb_z) == 0.0
        assert differential_brightness_temp_mk(z, 0.0, 500.0) == 0.0
        assert differential_brightness_temp_mk(z, 1.0, 500.0, overdensity_delta=-1.0) == 0.0

    def test_absorption_when_tspin_below_tcmb(self) -> None:
        z = 17.0
        t_cmb_z = DEFAULT_T_CMB0_K * (1.0 + z)
        t_k = adiabatic_igm_gas_temp_k(z)
        assert t_k < t_cmb_z
        dt_b = differential_brightness_temp_mk(z, 1.0, t_k)
        assert dt_b < -200.0  # Deep Cosmic Dawn absorption trough

    def test_saturated_emission_at_z9(self) -> None:
        # Reference Furlanetto et al. (2006) cosmology gives ~27.0 mK
        dt_b_ref = differential_brightness_temp_mk(
            9.0,
            1.0,
            1e9,
            overdensity_delta=0.0,
            omega_b_h2=FURLANETTO06_OMEGA_B_H2_REF,
            omega_m_h2=FURLANETTO06_OMEGA_M_H2_REF,
        )
        assert dt_b_ref == pytest.approx(FURLANETTO06_TB_PREFACTOR_MK, rel=1e-6)

        # Planck 2018 defaults also yield ~27.0 mK
        dt_b_planck = differential_brightness_temp_mk(9.0, 1.0, 1e9)
        expected = (
            27.0
            * (DEFAULT_OMEGA_B_H2 / 0.023)
            * math.sqrt(0.15 / DEFAULT_OMEGA_M_H2)
        )
        assert dt_b_planck == pytest.approx(expected, rel=1e-6)
        assert 26.5 < dt_b_planck < 27.5

    def test_linear_scaling_in_xhi_and_overdensity(self) -> None:
        base = differential_brightness_temp_mk(8.0, 0.5, 500.0, overdensity_delta=0.0)
        doubled_xhi = differential_brightness_temp_mk(8.0, 1.0, 500.0, overdensity_delta=0.0)
        doubled_rho = differential_brightness_temp_mk(8.0, 0.5, 500.0, overdensity_delta=1.0)
        assert doubled_xhi == pytest.approx(2.0 * base, rel=1e-12)
        assert doubled_rho == pytest.approx(2.0 * base, rel=1e-12)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"redshift": -1.0, "x_hi": 1.0, "t_spin_k": 100.0},
            {"redshift": 8.0, "x_hi": -0.01, "t_spin_k": 100.0},
            {"redshift": 8.0, "x_hi": 1.01, "t_spin_k": 100.0},
            {"redshift": 8.0, "x_hi": 1.0, "t_spin_k": 0.0},
            {"redshift": 8.0, "x_hi": 1.0, "t_spin_k": 100.0, "overdensity_delta": -1.01},
            {"redshift": 8.0, "x_hi": 1.0, "t_spin_k": 100.0, "omega_b_h2": 0.0},
            {"redshift": 8.0, "x_hi": 1.0, "t_spin_k": 100.0, "omega_m_h2": -0.1},
            {"redshift": 8.0, "x_hi": 1.0, "t_spin_k": 100.0, "t_cmb0_k": 0.0},
            {"redshift": 8.0, "x_hi": True, "t_spin_k": 100.0},
            {"redshift": 8.0, "x_hi": 1.0, "t_spin_k": math.inf},
        ],
    )
    def test_invalid_brightness_temp_inputs(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            differential_brightness_temp_mk(**kwargs)  # type: ignore[arg-type]


class TestWouthuysenFieldCoupling:
    def test_zero_intensity_gives_zero_coupling(self) -> None:
        assert wouthuysen_field_coupling_x_alpha(0.0, 15.0) == 0.0

    def test_exact_furlanetto06_formula(self) -> None:
        z = 19.0
        j_alpha = 1e-21
        x_a = wouthuysen_field_coupling_x_alpha(j_alpha, z, s_alpha=0.8)
        expected = WF_COUPLING_PREFACTOR * 0.8 * j_alpha / (1.0 + z)
        assert x_a == pytest.approx(expected, rel=1e-14)

    def test_critical_intensity_unit_coupling(self) -> None:
        z = 17.0
        j_crit = (1.0 + z) / WF_COUPLING_PREFACTOR
        assert wouthuysen_field_coupling_x_alpha(j_crit, z) == pytest.approx(1.0, rel=1e-14)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"j_alpha_cgs": -1e-21, "redshift": 15.0},
            {"j_alpha_cgs": 1e-21, "redshift": -1.0},
            {"j_alpha_cgs": 1e-21, "redshift": 15.0, "s_alpha": 0.0},
            {"j_alpha_cgs": 1e-21, "redshift": 15.0, "s_alpha": -0.5},
            {"j_alpha_cgs": False, "redshift": 15.0},
            {"j_alpha_cgs": math.nan, "redshift": 15.0},
        ],
    )
    def test_invalid_wf_inputs(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            wouthuysen_field_coupling_x_alpha(**kwargs)  # type: ignore[arg-type]


class TestDelaySpectrumHorizonSlope:
    def test_exact_formula_and_eor_magnitude(self) -> None:
        z = 8.0
        d_c = 9200.0
        h_z = 1050.0
        slope = delay_spectrum_horizon_slope(z, d_c, h_z)
        expected = (d_c * h_z) / (SPEED_OF_LIGHT_KMS * (1.0 + z))
        assert slope == pytest.approx(expected, rel=1e-14)
        assert 3.0 < slope < 4.5

    def test_monotonicity_with_dc_h_and_redshift(self) -> None:
        s1 = delay_spectrum_horizon_slope(8.0, 9000.0, 1000.0)
        s2 = delay_spectrum_horizon_slope(8.0, 9500.0, 1000.0)
        s3 = delay_spectrum_horizon_slope(8.0, 9000.0, 1200.0)
        s4 = delay_spectrum_horizon_slope(10.0, 9000.0, 1000.0)
        assert s2 > s1 > 0.0
        assert s3 > s1 > 0.0
        assert s4 < s1

    @pytest.mark.parametrize(
        ("z", "dc", "hz"),
        [
            (-1.0, 9000.0, 1000.0),
            (8.0, 0.0, 1000.0),
            (8.0, -10.0, 1000.0),
            (8.0, 9000.0, 0.0),
            (8.0, 9000.0, -50.0),
            (True, 9000.0, 1000.0),
            (8.0, math.inf, 1000.0),
        ],
    )
    def test_invalid_horizon_slope_inputs(
        self, z: object, dc: object, hz: object
    ) -> None:
        with pytest.raises(ValueError):
            delay_spectrum_horizon_slope(z, dc, hz)  # type: ignore[arg-type]


class TestAdiabaticIgmGasTemp:
    def test_continuity_at_decoupling(self) -> None:
        z_dec = DEFAULT_Z_DECOUPLE
        t_at = adiabatic_igm_gas_temp_k(z_dec, z_decouple=z_dec)
        t_cmb_at = DEFAULT_T_CMB0_K * (1.0 + z_dec)
        assert t_at == pytest.approx(t_cmb_at, rel=1e-14)

        eps = 1e-8
        t_left = adiabatic_igm_gas_temp_k(z_dec - eps, z_decouple=z_dec)
        t_right = adiabatic_igm_gas_temp_k(z_dec + eps, z_decouple=z_dec)
        assert t_left == pytest.approx(t_at, rel=1e-8)
        assert t_right == pytest.approx(t_at, rel=1e-8)

    def test_cmb_locked_above_decoupling(self) -> None:
        z = 300.0
        t_k = adiabatic_igm_gas_temp_k(z, z_decouple=150.0)
        assert t_k == pytest.approx(DEFAULT_T_CMB0_K * (1.0 + z), rel=1e-14)

    def test_cooler_than_cmb_during_cosmic_dawn(self) -> None:
        for z in (10.0, 17.0, 30.0, 100.0):
            t_k = adiabatic_igm_gas_temp_k(z)
            t_cmb = DEFAULT_T_CMB0_K * (1.0 + z)
            assert 0.0 < t_k < t_cmb

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"redshift": -0.5},
            {"redshift": 20.0, "z_decouple": -10.0},
            {"redshift": 20.0, "t_cmb0_k": 0.0},
            {"redshift": True},
            {"redshift": math.nan},
        ],
    )
    def test_invalid_adiabatic_temp_inputs(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            adiabatic_igm_gas_temp_k(**kwargs)  # type: ignore[arg-type]


class TestFrozenDataclassesAndHelpers:
    def test_evaluate_eor_21cm_state_cosmic_dawn_pipeline(self) -> None:
        z = 17.0
        t_k = adiabatic_igm_gas_temp_k(z)
        x_alpha = wouthuysen_field_coupling_x_alpha(1e-19, z)
        state = evaluate_eor_21cm_state(
            redshift=z,
            x_hi=1.0,
            t_kinetic_k=t_k,
            x_coll=0.05,
            x_alpha=x_alpha,
        )
        assert isinstance(state, EoR21cmState)
        assert state.observed_freq_mhz == pytest.approx(hi_21cm_observed_freq_mhz(z))
        assert state.t_kinetic_k < state.t_spin_k < state.t_cmb_k
        assert state.delta_tb_mk < 0.0

        with pytest.raises(FrozenInstanceError):
            state.redshift = 10.0  # type: ignore[misc]

    def test_delay_wedge_geometry_and_eor_window(self) -> None:
        geom = build_delay_wedge_geometry(
            8.0, 9200.0, 1050.0, beam_angle_rad=math.pi / 6.0
        )
        assert isinstance(geom, DelayWedgeGeometry)
        assert geom.beam_slope == pytest.approx(0.5 * geom.horizon_slope, rel=1e-14)
        k_hor = geom.k_parallel_horizon(0.1)
        assert k_hor == pytest.approx(0.1 * geom.horizon_slope, rel=1e-14)
        assert geom.is_in_eor_window(0.1, k_hor + 0.05)
        assert not geom.is_in_eor_window(0.1, k_hor - 0.05)
        assert not geom.is_in_eor_window(0.1, k_hor + 0.05, k_parallel_buffer=0.1)

        with pytest.raises(FrozenInstanceError):
            geom.horizon_slope = 1.0  # type: ignore[misc]

        with pytest.raises(ValueError):
            build_delay_wedge_geometry(8.0, 9200.0, 1050.0, beam_angle_rad=2.0)
