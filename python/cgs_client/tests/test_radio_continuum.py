"""Unit tests for cgs_client.radio_continuum."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client import radio_continuum
from cgs_client.radio_21cm import rayleigh_jeans_tb_to_flux_jy
from cgs_client.radio_continuum import (
    ALPHA_FREE_FREE_THIN,
    ALPHA_SYNCHROTRON_DEFAULT,
    C_M_S,
    FARADAY_RM_COEFF_RAD_M2,
    FIR_RADIO_BANDWIDTH_HZ,
    JY_W_M2_HZ,
    MPC_M,
    MURPHY11_RADIO_SFR_COEFF,
    FaradaySlab,
    RadioContinuumDiagnostics,
    RadioContinuumObservation,
    condon92_thermal_fraction,
    faraday_rotation_angle_rad,
    faraday_rotation_measure_rad_m2,
    fir_radio_q_ir,
    murphy11_radio_sfr_msun_yr,
    radio_brightness_temperature_k,
    radio_k_corrected_luminosity_w_hz,
    summarize_radio_continuum,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_module_all_exports_present() -> None:
    for name in radio_continuum.__all__:
        assert hasattr(radio_continuum, name)


# ---------------------------------------------------------------------------
# Rayleigh-Jeans synthesized-beam brightness temperature
# ---------------------------------------------------------------------------


def test_radio_brightness_temperature_benchmark_and_scaling() -> None:
    # Standard radio-astronomy benchmark: ~1.222e6 K for 1 Jy at 1 GHz in 1" x 1" beam
    tb_unit = radio_brightness_temperature_k(1.0, 1.0, 1.0, 1.0)
    assert tb_unit == pytest.approx(1.22212e6, rel=1e-4)

    # Linear in flux, inverse-square in frequency, inverse in beam area
    assert radio_brightness_temperature_k(2.5, 1.0, 1.0, 1.0) == pytest.approx(
        2.5 * tb_unit, rel=1e-14
    )
    assert radio_brightness_temperature_k(1.0, 2.0, 1.0, 1.0) == pytest.approx(
        tb_unit / 4.0, rel=1e-14
    )
    assert radio_brightness_temperature_k(1.0, 1.0, 2.0, 3.0) == pytest.approx(
        tb_unit / 6.0, rel=1e-14
    )
    # Symmetry between major and minor axes
    assert radio_brightness_temperature_k(1.0, 1.4, 4.0, 2.0) == pytest.approx(
        radio_brightness_temperature_k(1.0, 1.4, 2.0, 4.0), rel=1e-15
    )


def test_radio_brightness_temperature_round_trips_with_radio_21cm() -> None:
    flux_jy = 0.05
    freq_ghz = 1.42
    beam_arcsec = 6.0
    tb_k = radio_brightness_temperature_k(flux_jy, freq_ghz, beam_arcsec, beam_arcsec)
    flux_recovered = rayleigh_jeans_tb_to_flux_jy(tb_k, freq_ghz, beam_arcsec)
    assert flux_recovered == pytest.approx(flux_jy, rel=1e-14)


# ---------------------------------------------------------------------------
# K-corrected rest-frame radio spectral luminosity
# ---------------------------------------------------------------------------


def test_radio_k_corrected_luminosity_benchmark_and_scaling() -> None:
    # At z = 0, L_nu = 4 pi D_L^2 S_nu
    expected_z0 = 4.0 * math.pi * (10.0 * MPC_M) ** 2 * (1.0 * JY_W_M2_HZ)
    l_z0 = radio_k_corrected_luminosity_w_hz(1.0, 10.0, 0.0)
    assert l_z0 == pytest.approx(expected_z0, rel=1e-14)

    # Linear in flux and quadratic in D_L
    assert radio_k_corrected_luminosity_w_hz(3.0, 10.0, 0.0) == pytest.approx(
        3.0 * l_z0, rel=1e-14
    )
    assert radio_k_corrected_luminosity_w_hz(1.0, 20.0, 0.0) == pytest.approx(
        4.0 * l_z0, rel=1e-14
    )

    # K-correction factor (1 + z)^{-(1 + alpha)}
    z = 1.0
    assert radio_k_corrected_luminosity_w_hz(1.0, 10.0, z, alpha=-1.0) == pytest.approx(
        l_z0, rel=1e-14
    )
    assert radio_k_corrected_luminosity_w_hz(1.0, 10.0, z, alpha=-0.8) == pytest.approx(
        l_z0 * (2.0 ** (-0.2)), rel=1e-14
    )
    assert radio_k_corrected_luminosity_w_hz(1.0, 10.0, z, alpha=0.0) == pytest.approx(
        0.5 * l_z0, rel=1e-14
    )


# ---------------------------------------------------------------------------
# Murphy et al. (2011) 1.4 GHz radio SFR calibration
# ---------------------------------------------------------------------------


def test_murphy11_radio_sfr_calibration_and_scaling() -> None:
    assert MURPHY11_RADIO_SFR_COEFF == pytest.approx(6.35e-22, rel=1e-15)
    # 1 M_sun yr^-1 corresponds to L_1.4GHz = 1 / 6.35e-22 ~ 1.5748e21 W Hz^-1
    l_unit_sfr = 1.0 / 6.35e-22
    assert murphy11_radio_sfr_msun_yr(l_unit_sfr) == pytest.approx(1.0, rel=1e-15)
    assert murphy11_radio_sfr_msun_yr(10.0 * l_unit_sfr) == pytest.approx(10.0, rel=1e-15)
    # CGS conversion check: 1e29 erg s^-1 Hz^-1 = 1e22 W Hz^-1 -> 6.35 M_sun yr^-1
    assert murphy11_radio_sfr_msun_yr(1.0e22) == pytest.approx(6.35, rel=1e-15)


# ---------------------------------------------------------------------------
# FIR-radio correlation q_IR (Helou+85 / Bell 2003 / Ivison+10)
# ---------------------------------------------------------------------------


def test_fir_radio_q_ir_star_forming_benchmark_and_scaling() -> None:
    # Typical star-forming galaxy (SFR = 1 M_sun yr^-1):
    # L_IR ~ 2.577e36 W (~6.7e9 L_sun), L_1.4 ~ 1.575e21 W Hz^-1 -> q_IR ~ 2.64
    q_sfg = fir_radio_q_ir(2.577e36, 1.575e21)
    assert q_sfg == pytest.approx(2.64, abs=0.01)

    # Logarithmic shifts: 10x L_IR -> +1, 10x L_1.4 -> -1, 10x both -> unchanged
    assert fir_radio_q_ir(2.577e37, 1.575e21) == pytest.approx(q_sfg + 1.0, rel=1e-14)
    assert fir_radio_q_ir(2.577e36, 1.575e22) == pytest.approx(q_sfg - 1.0, rel=1e-14)
    assert fir_radio_q_ir(2.577e37, 1.575e22) == pytest.approx(q_sfg, rel=1e-14)

    # Zero point: L_IR = 3.75e12 * L_1.4 -> q_IR = 0.0
    assert fir_radio_q_ir(FIR_RADIO_BANDWIDTH_HZ * 1.0e21, 1.0e21) == pytest.approx(
        0.0, abs=1e-14
    )


# ---------------------------------------------------------------------------
# Condon (1992) thermal free-free fraction
# ---------------------------------------------------------------------------


def test_condon92_thermal_fraction_exact_reference_and_monotonicity() -> None:
    # Exact value at 1.0 GHz
    assert condon92_thermal_fraction(1.0) == 0.10
    assert condon92_thermal_fraction(1.0, thermal_frac_1ghz=0.25) == 0.25

    # Monotonically increasing with frequency when alpha_nt < -0.1
    freqs = [0.15, 0.4, 1.0, 1.4, 3.0, 5.0, 10.0, 30.0, 100.0]
    fracs = [condon92_thermal_fraction(f) for f in freqs]
    assert all(0.0 < f < 1.0 for f in fracs)
    assert all(a < b for a, b in zip(fracs, fracs[1:]))

    # Analytical spot check at 1.4 GHz and 10 GHz
    expected_1p4 = 1.0 / (1.0 + 9.0 * (1.4 ** (-0.7)))
    expected_10 = 1.0 / (1.0 + 9.0 * (10.0 ** (-0.7)))
    assert condon92_thermal_fraction(1.4) == pytest.approx(expected_1p4, rel=1e-14)
    assert condon92_thermal_fraction(10.0) == pytest.approx(expected_10, rel=1e-14)

    # Constant when alpha_nt == alpha_th (-0.1)
    assert condon92_thermal_fraction(
        5.0, thermal_frac_1ghz=0.2, alpha_nt=ALPHA_FREE_FREE_THIN
    ) == pytest.approx(0.2, rel=1e-14)

    # Monotonically decreasing when alpha_nt > -0.1
    assert condon92_thermal_fraction(10.0, alpha_nt=0.5) < condon92_thermal_fraction(
        1.0, alpha_nt=0.5
    )

    # Overflow/underflow numerical stability at extreme frequencies
    assert condon92_thermal_fraction(1.0e-300, alpha_nt=-5.0) == 0.0
    assert condon92_thermal_fraction(1.0e300, alpha_nt=-5.0) == 1.0


# ---------------------------------------------------------------------------
# Faraday rotation measure & polarization rotation angle
# ---------------------------------------------------------------------------


def test_faraday_rotation_measure_and_angle() -> None:
    assert FARADAY_RM_COEFF_RAD_M2 == pytest.approx(0.8119, rel=1e-4)

    # Unit slab: n_e = 1 cm^-3, B_parallel = 1 uG, L = 1 pc -> ~0.8119 rad m^-2
    rm_unit = faraday_rotation_measure_rad_m2(1.0, 1.0, 1.0)
    assert rm_unit == pytest.approx(0.8119, rel=1e-4)

    # Zero magnetic field -> zero RM; negative B_parallel -> negative RM
    assert faraday_rotation_measure_rad_m2(1.0, 0.0, 100.0) == 0.0
    rm_pos = faraday_rotation_measure_rad_m2(0.03, 2.5, 1000.0)
    rm_neg = faraday_rotation_measure_rad_m2(0.03, -2.5, 1000.0)
    assert rm_pos > 0.0
    assert rm_neg == pytest.approx(-rm_pos, rel=1e-15)

    # Linear scaling in n_e, B_parallel, and L
    assert faraday_rotation_measure_rad_m2(0.06, 2.5, 1000.0) == pytest.approx(
        2.0 * rm_pos, rel=1e-14
    )
    assert faraday_rotation_measure_rad_m2(0.03, 5.0, 1000.0) == pytest.approx(
        2.0 * rm_pos, rel=1e-14
    )
    assert faraday_rotation_measure_rad_m2(0.03, 2.5, 2000.0) == pytest.approx(
        2.0 * rm_pos, rel=1e-14
    )

    # Faraday rotation angle: Delta chi = RM * (c / nu)^2
    freq_ghz = 1.4
    lam_m = C_M_S / (freq_ghz * 1.0e9)
    angle = faraday_rotation_angle_rad(rm_pos, freq_ghz)
    assert angle == pytest.approx(rm_pos * lam_m * lam_m, rel=1e-14)
    assert faraday_rotation_angle_rad(0.0, freq_ghz) == 0.0
    assert faraday_rotation_angle_rad(-rm_pos, freq_ghz) == pytest.approx(-angle, rel=1e-15)
    # Inverse-square scaling in frequency
    assert faraday_rotation_angle_rad(rm_pos, 2.0 * freq_ghz) == pytest.approx(
        angle / 4.0, rel=1e-14
    )


# ---------------------------------------------------------------------------
# Frozen dataclasses and summary helper
# ---------------------------------------------------------------------------


def test_radio_continuum_observation_and_summary() -> None:
    obs = RadioContinuumObservation(
        flux_jy=0.01,
        freq_ghz=1.4,
        luminosity_distance_mpc=100.0,
        redshift=0.023,
        theta_maj_arcsec=5.0,
        theta_min_arcsec=4.0,
    )
    assert obs.alpha == ALPHA_SYNCHROTRON_DEFAULT

    with pytest.raises(dataclasses.FrozenInstanceError):
        obs.flux_jy = 0.02  # type: ignore[misc]

    diag = summarize_radio_continuum(obs)
    assert isinstance(diag, RadioContinuumDiagnostics)
    assert diag.brightness_temperature_k == pytest.approx(
        obs.brightness_temperature_k(), rel=1e-15
    )
    assert diag.luminosity_w_hz == pytest.approx(obs.k_corrected_luminosity_w_hz(), rel=1e-15)
    assert diag.luminosity_1p4ghz_w_hz == pytest.approx(diag.luminosity_w_hz, rel=1e-15)
    assert diag.sfr_1p4ghz_msun_yr == pytest.approx(
        murphy11_radio_sfr_msun_yr(diag.luminosity_1p4ghz_w_hz), rel=1e-15
    )
    assert diag.thermal_fraction == pytest.approx(
        condon92_thermal_fraction(1.4 * (1.0 + 0.023)), rel=1e-15
    )
    assert diag.q_ir is None

    # With L_IR provided and non-1.4 GHz observing frequency
    obs_3ghz = RadioContinuumObservation(
        flux_jy=0.005,
        freq_ghz=3.0,
        luminosity_distance_mpc=100.0,
        redshift=0.023,
        theta_maj_arcsec=2.0,
        theta_min_arcsec=2.0,
        alpha=-0.8,
    )
    diag_3ghz = summarize_radio_continuum(obs_3ghz, l_ir_w=2.5e37)
    assert diag_3ghz.luminosity_1p4ghz_w_hz == pytest.approx(
        diag_3ghz.luminosity_w_hz * ((1.4 / 3.0) ** (-0.8)), rel=1e-14
    )
    assert diag_3ghz.q_ir is not None
    assert diag_3ghz.q_ir == pytest.approx(
        fir_radio_q_ir(2.5e37, diag_3ghz.luminosity_1p4ghz_w_hz), rel=1e-15
    )

    with pytest.raises(TypeError, match="RadioContinuumObservation"):
        summarize_radio_continuum("not-an-obs")  # type: ignore[arg-type]


def test_faraday_slab_dataclass() -> None:
    slab = FaradaySlab(n_e_cm3=0.05, b_parallel_ug=-3.0, path_length_pc=500.0)
    assert slab.rotation_measure_rad_m2() == pytest.approx(
        faraday_rotation_measure_rad_m2(0.05, -3.0, 500.0), rel=1e-15
    )
    assert slab.rotation_angle_rad(1.4) == pytest.approx(
        faraday_rotation_angle_rad(slab.rotation_measure_rad_m2(), 1.4), rel=1e-15
    )
    with pytest.raises(dataclasses.FrozenInstanceError):
        slab.b_parallel_ug = 1.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Strict boolean, non-finite, type, and domain validation guards
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_val",
    [True, False, _FakeNumpyBool(1), float("nan"), float("inf"), float("-inf"), "1.0", None],
)
def test_boolean_non_finite_and_type_guards(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        radio_brightness_temperature_k(bad_val, 1.4, 5.0, 5.0)
    with pytest.raises(ValueError):
        radio_brightness_temperature_k(1.0, bad_val, 5.0, 5.0)
    with pytest.raises(ValueError):
        radio_brightness_temperature_k(1.0, 1.4, bad_val, 5.0)
    with pytest.raises(ValueError):
        radio_brightness_temperature_k(1.0, 1.4, 5.0, bad_val)

    with pytest.raises(ValueError):
        radio_k_corrected_luminosity_w_hz(bad_val, 100.0, 0.1)
    with pytest.raises(ValueError):
        radio_k_corrected_luminosity_w_hz(1.0, bad_val, 0.1)
    with pytest.raises(ValueError):
        radio_k_corrected_luminosity_w_hz(1.0, 100.0, bad_val)
    with pytest.raises(ValueError):
        radio_k_corrected_luminosity_w_hz(1.0, 100.0, 0.1, alpha=bad_val)

    with pytest.raises(ValueError):
        murphy11_radio_sfr_msun_yr(bad_val)

    with pytest.raises(ValueError):
        fir_radio_q_ir(bad_val, 1.0e21)
    with pytest.raises(ValueError):
        fir_radio_q_ir(1.0e36, bad_val)

    with pytest.raises(ValueError):
        condon92_thermal_fraction(bad_val)
    with pytest.raises(ValueError):
        condon92_thermal_fraction(1.4, thermal_frac_1ghz=bad_val)
    with pytest.raises(ValueError):
        condon92_thermal_fraction(1.4, alpha_nt=bad_val)

    with pytest.raises(ValueError):
        faraday_rotation_measure_rad_m2(bad_val, 1.0, 10.0)
    with pytest.raises(ValueError):
        faraday_rotation_measure_rad_m2(1.0, bad_val, 10.0)
    with pytest.raises(ValueError):
        faraday_rotation_measure_rad_m2(1.0, 1.0, bad_val)

    with pytest.raises(ValueError):
        faraday_rotation_angle_rad(bad_val, 1.4)
    with pytest.raises(ValueError):
        faraday_rotation_angle_rad(10.0, bad_val)


def test_domain_guards() -> None:
    # Brightness temperature
    with pytest.raises(ValueError, match="flux_jy"):
        radio_brightness_temperature_k(0.0, 1.4, 5.0, 5.0)
    with pytest.raises(ValueError, match="flux_jy"):
        radio_brightness_temperature_k(-1.0, 1.4, 5.0, 5.0)
    with pytest.raises(ValueError, match="freq_ghz"):
        radio_brightness_temperature_k(1.0, 0.0, 5.0, 5.0)
    with pytest.raises(ValueError, match="theta_maj_arcsec"):
        radio_brightness_temperature_k(1.0, 1.4, 0.0, 5.0)
    with pytest.raises(ValueError, match="theta_min_arcsec"):
        radio_brightness_temperature_k(1.0, 1.4, 5.0, -1.0)

    # K-corrected luminosity
    with pytest.raises(ValueError, match="flux_jy"):
        radio_k_corrected_luminosity_w_hz(0.0, 100.0, 0.1)
    with pytest.raises(ValueError, match="luminosity_distance_mpc"):
        radio_k_corrected_luminosity_w_hz(1.0, 0.0, 0.1)
    with pytest.raises(ValueError, match="redshift"):
        radio_k_corrected_luminosity_w_hz(1.0, 100.0, -0.01)

    # Murphy+11 SFR and FIR-radio q_IR
    with pytest.raises(ValueError, match="l_1p4ghz_w_hz"):
        murphy11_radio_sfr_msun_yr(0.0)
    with pytest.raises(ValueError, match="l_ir_w"):
        fir_radio_q_ir(0.0, 1.0e21)
    with pytest.raises(ValueError, match="l_1p4ghz_w_hz"):
        fir_radio_q_ir(1.0e36, -1.0e21)

    # Condon+92 thermal fraction
    with pytest.raises(ValueError, match="freq_ghz"):
        condon92_thermal_fraction(0.0)
    with pytest.raises(ValueError, match="thermal_frac_1ghz"):
        condon92_thermal_fraction(1.4, thermal_frac_1ghz=0.0)
    with pytest.raises(ValueError, match="thermal_frac_1ghz"):
        condon92_thermal_fraction(1.4, thermal_frac_1ghz=1.0)
    with pytest.raises(ValueError, match="thermal_frac_1ghz"):
        condon92_thermal_fraction(1.4, thermal_frac_1ghz=-0.1)
    with pytest.raises(ValueError, match="thermal_frac_1ghz"):
        condon92_thermal_fraction(1.4, thermal_frac_1ghz=1.2)

    # Faraday RM and angle
    with pytest.raises(ValueError, match="n_e_cm3"):
        faraday_rotation_measure_rad_m2(0.0, 1.0, 10.0)
    with pytest.raises(ValueError, match="path_length_pc"):
        faraday_rotation_measure_rad_m2(1.0, 1.0, 0.0)
    with pytest.raises(ValueError, match="freq_ghz"):
        faraday_rotation_angle_rad(10.0, 0.0)
    with pytest.raises(ValueError, match="freq_ghz"):
        faraday_rotation_angle_rad(10.0, -1.4)

    # Dataclass validation
    with pytest.raises(ValueError, match="thermal_fraction"):
        RadioContinuumDiagnostics(
            brightness_temperature_k=100.0,
            luminosity_w_hz=1.0e21,
            luminosity_1p4ghz_w_hz=1.0e21,
            sfr_1p4ghz_msun_yr=1.0,
            thermal_fraction=1.5,
        )
    with pytest.raises(ValueError, match="n_e_cm3"):
        FaradaySlab(n_e_cm3=-0.1, b_parallel_ug=2.0, path_length_pc=100.0)


def test_outputs_always_finite_floats() -> None:
    vals = [
        radio_brightness_temperature_k(0.5, 1.4, 5.0, 3.0),
        radio_k_corrected_luminosity_w_hz(0.5, 250.0, 0.05),
        murphy11_radio_sfr_msun_yr(2.0e21),
        fir_radio_q_ir(3.0e36, 2.0e21),
        condon92_thermal_fraction(5.0),
        faraday_rotation_measure_rad_m2(0.02, -4.0, 1500.0),
        faraday_rotation_angle_rad(-40.0, 1.4),
    ]
    for v in vals:
        assert isinstance(v, float)
        assert math.isfinite(v)
