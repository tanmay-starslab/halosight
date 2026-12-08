"""Tests for SMBH merger ISCO frequency, Berti+09 QNM ringdown, and GW energy module."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_cosmic_gravitational_wave_memory import (
    BERTI09_F1,
    BERTI09_F2,
    BERTI09_F3,
    BERTI09_Q1,
    BERTI09_Q2,
    BERTI09_Q3,
    C_CGS,
    GM_SUN_CGS,
    G_CGS,
    ISCO_SPECIFIC_BINDING_ENERGY,
    MSUN_G,
    SOLAR_GRAV_TIME_S,
    MergerRingdownSummary,
    QnmRingdownSummary,
    berti09_qnm_220_frequency_hz,
    berti09_qnm_220_quality_factor,
    classify_gw_detector_band,
    evaluate_merger_ringdown,
    evaluate_qnm_ringdown,
    gw_isco_frequency_hz,
    nonspinning_radiated_energy_fraction,
    qnm_damping_time_s,
)


def test_physical_constants_consistency() -> None:
    assert math.isclose(MSUN_G, GM_SUN_CGS / G_CGS, rel_tol=1e-15)
    assert math.isclose(SOLAR_GRAV_TIME_S, GM_SUN_CGS / (C_CGS**3), rel_tol=1e-15)
    assert math.isclose(SOLAR_GRAV_TIME_S, 4.92549095e-6, rel_tol=1e-6)
    assert math.isclose(ISCO_SPECIFIC_BINDING_ENERGY, 1.0 - math.sqrt(8.0 / 9.0), rel_tol=1e-15)


def test_gw_isco_frequency_canonical_benchmarks() -> None:
    # 1 Msun at z=0: ~4397.1 Hz
    f_1msun = gw_isco_frequency_hz(1.0)
    assert math.isclose(f_1msun, 4397.105, rel_tol=1e-4)

    # 60 Msun BBH at z=0: ~73.3 Hz (LIGO/Virgo/KAGRA audio band)
    f_60 = gw_isco_frequency_hz(60.0)
    assert math.isclose(f_60, 73.285, rel_tol=1e-3)
    assert classify_gw_detector_band(f_60) == "ground_audio_band"

    # 1e6 Msun SMBH at z=0: ~4.40 mHz (LISA sweet spot)
    f_1e6 = gw_isco_frequency_hz(1.0e6)
    assert math.isclose(f_1e6, 4.3971e-3, rel_tol=1e-3)
    assert classify_gw_detector_band(f_1e6) == "lisa_millihertz"

    # 1e10 Msun ultra-massive SMBH at z=0: ~0.44 uHz (PTA nanohertz band)
    f_1e10 = gw_isco_frequency_hz(1.0e10)
    assert classify_gw_detector_band(f_1e10) == "pta_nanohertz"


def test_gw_isco_frequency_scaling_with_mass_and_redshift() -> None:
    f0 = gw_isco_frequency_hz(1.0e5, redshift=0.0)
    f_double_m = gw_isco_frequency_hz(2.0e5, redshift=0.0)
    assert math.isclose(f_double_m, 0.5 * f0, rel_tol=1e-12)

    z = 2.5
    fz = gw_isco_frequency_hz(1.0e5, redshift=z)
    assert math.isclose(fz, f0 / (1.0 + z), rel_tol=1e-12)


def test_berti09_qnm_220_frequency_schwarzschild_and_kerr() -> None:
    # Schwarzschild (a_f = 0): M_f * omega_220 = f1 + f2 = 0.3683
    m_omega_schw = BERTI09_F1 + BERTI09_F2
    assert math.isclose(m_omega_schw, 0.3683, rel_tol=1e-12)

    f_schw = berti09_qnm_220_frequency_hz(10.0, 0.0)
    expected_schw = m_omega_schw / (2.0 * math.pi * SOLAR_GRAV_TIME_S * 10.0)
    assert math.isclose(f_schw, expected_schw, rel_tol=1e-12)

    # Monotonic rise with spin a_f -> 1
    spins = [0.0, 0.3, 0.68, 0.9, 0.99, 0.999]
    freqs = [berti09_qnm_220_frequency_hz(1.0e6, a) for a in spins]
    for low, high in zip(freqs, freqs[1:]):
        assert high > low

    # GW150914-like remnant: M_f ~ 62 Msun, a_f ~ 0.68, z ~ 0.09 -> ~251 Hz
    f_gw150914 = berti09_qnm_220_frequency_hz(62.0, 0.68, redshift=0.09)
    assert 245.0 < f_gw150914 < 258.0
    assert classify_gw_detector_band(f_gw150914) == "ground_audio_band"

    # Exact (1 + z)^-1 redshifting and M_f^-1 scaling
    f_z0 = berti09_qnm_220_frequency_hz(5.0e6, 0.7, redshift=0.0)
    f_z3 = berti09_qnm_220_frequency_hz(5.0e6, 0.7, redshift=3.0)
    assert math.isclose(f_z3, f_z0 / 4.0, rel_tol=1e-12)

    # QNM frequency is always higher than Schwarzschild ISCO frequency for same mass
    for spin in [0.0, 0.5, 0.95]:
        assert berti09_qnm_220_frequency_hz(1.0e6, spin) > gw_isco_frequency_hz(1.0e6)


def test_berti09_qnm_220_quality_factor() -> None:
    # Schwarzschild (a_f = 0): Q_220 = q1 + q2 = 2.1187
    q0 = berti09_qnm_220_quality_factor(0.0)
    assert math.isclose(q0, BERTI09_Q1 + BERTI09_Q2, rel_tol=1e-12)
    assert math.isclose(q0, 2.1187, rel_tol=1e-6)

    # Rapid increase for high Kerr spin
    q_mid = berti09_qnm_220_quality_factor(0.68)
    q_high = berti09_qnm_220_quality_factor(0.99)
    assert q_high > q_mid > q0
    assert q_high > 14.0

    # Direct formula check
    a_f = 0.85
    expected = BERTI09_Q1 + BERTI09_Q2 * ((1.0 - a_f) ** BERTI09_Q3)
    assert math.isclose(berti09_qnm_220_quality_factor(a_f), expected, rel_tol=1e-12)


def test_qnm_damping_time_s() -> None:
    # Exact identity tau = Q / (pi * f)
    freq = 250.0
    q_val = 3.2
    tau = qnm_damping_time_s(freq, q_val)
    assert math.isclose(tau, q_val / (math.pi * freq), rel_tol=1e-12)

    # GW150914-like damping time ~4 ms
    f_gw = berti09_qnm_220_frequency_hz(62.0, 0.68, redshift=0.09)
    q_gw = berti09_qnm_220_quality_factor(0.68)
    tau_gw = qnm_damping_time_s(f_gw, q_gw)
    assert 3.5e-3 < tau_gw < 4.6e-3

    # Cosmological time dilation: tau_obs(z) = (1 + z) * tau_src
    z = 1.5
    f_src = berti09_qnm_220_frequency_hz(1.0e6, 0.7, redshift=0.0)
    f_obs = berti09_qnm_220_frequency_hz(1.0e6, 0.7, redshift=z)
    q_val = berti09_qnm_220_quality_factor(0.7)
    assert math.isclose(
        qnm_damping_time_s(f_obs, q_val),
        (1.0 + z) * qnm_damping_time_s(f_src, q_val),
        rel_tol=1e-12,
    )


def test_nonspinning_radiated_energy_fraction() -> None:
    # Equal-mass binary (eta = 0.25)
    e_eq = nonspinning_radiated_energy_fraction(30.0, 30.0)
    expected_eq = ISCO_SPECIFIC_BINDING_ENERGY * 0.25 + 0.346 * (0.25**2) + 0.211 * (0.25**3)
    assert math.isclose(e_eq, expected_eq, rel_tol=1e-12)
    assert 0.035 < e_eq < 0.05

    # Symmetry under m1 <-> m2
    assert math.isclose(
        nonspinning_radiated_energy_fraction(40.0, 10.0),
        nonspinning_radiated_energy_fraction(10.0, 40.0),
        rel_tol=1e-15,
    )

    # Scale invariance under (m1, m2) -> (k * m1, k * m2)
    assert math.isclose(
        nonspinning_radiated_energy_fraction(36.0, 29.0),
        nonspinning_radiated_energy_fraction(3.6e7, 2.9e7),
        rel_tol=1e-15,
    )

    # Extreme mass-ratio limit: E_rad / M_tot -> (1 - sqrt(8/9)) * eta
    m1, m2 = 1.0e6, 1.0
    eta = (m1 * m2) / ((m1 + m2) ** 2)
    e_emri = nonspinning_radiated_energy_fraction(m1, m2)
    assert math.isclose(e_emri / eta, ISCO_SPECIFIC_BINDING_ENERGY, rel_tol=1e-4)

    # Monotonic increase toward equal mass
    e_10to1 = nonspinning_radiated_energy_fraction(10.0, 1.0)
    e_3to1 = nonspinning_radiated_energy_fraction(3.0, 1.0)
    assert e_eq > e_3to1 > e_10to1 > 0.0


@pytest.mark.parametrize(
    ("freq_hz", "expected_band"),
    [
        (9.99e-11, "out_of_band"),
        (1.0e-10, "pta_nanohertz"),
        (1.0e-8, "pta_nanohertz"),
        (9.99e-7, "pta_nanohertz"),
        (1.0e-6, "out_of_band"),
        (5.0e-6, "out_of_band"),
        (9.99e-6, "out_of_band"),
        (1.0e-5, "lisa_millihertz"),
        (3.0e-3, "lisa_millihertz"),
        (0.999, "lisa_millihertz"),
        (1.0, "ground_audio_band"),
        (100.0, "ground_audio_band"),
        (1.0e4, "ground_audio_band"),
        (1.0001e4, "out_of_band"),
    ],
)
def test_classify_gw_detector_band_boundaries(freq_hz: float, expected_band: str) -> None:
    assert classify_gw_detector_band(freq_hz) == expected_band


def test_evaluate_qnm_ringdown_and_immutability() -> None:
    summary = evaluate_qnm_ringdown(1.0e6, 0.7, redshift=1.0)
    assert isinstance(summary, QnmRingdownSummary)
    assert summary.m_final_msun == 1.0e6
    assert summary.spin_af == 0.7
    assert summary.redshift == 1.0
    assert math.isclose(
        summary.dimensionless_omega_220,
        BERTI09_F1 + BERTI09_F2 * ((1.0 - 0.7) ** BERTI09_F3),
        rel_tol=1e-12,
    )
    assert math.isclose(
        summary.freq_220_hz,
        berti09_qnm_220_frequency_hz(1.0e6, 0.7, redshift=1.0),
        rel_tol=1e-12,
    )
    assert math.isclose(
        summary.quality_factor_220,
        berti09_qnm_220_quality_factor(0.7),
        rel_tol=1e-12,
    )
    assert math.isclose(
        summary.damping_time_s,
        qnm_damping_time_s(summary.freq_220_hz, summary.quality_factor_220),
        rel_tol=1e-12,
    )
    assert summary.detector_band == "lisa_millihertz"

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.spin_af = 0.5  # type: ignore[misc]


def test_evaluate_merger_ringdown_bbh_and_smbh() -> None:
    # Stellar BBH (GW150914-like)
    bbh = evaluate_merger_ringdown(36.0, 29.0, spin_af=0.68, redshift=0.09)
    assert isinstance(bbh, MergerRingdownSummary)
    assert math.isclose(bbh.m_total_msun, 65.0, rel_tol=1e-15)
    assert math.isclose(bbh.symmetric_mass_ratio_eta, (36.0 * 29.0) / (65.0**2), rel_tol=1e-15)
    assert math.isclose(bbh.m_final_msun + bbh.radiated_energy_msun, bbh.m_total_msun, rel_tol=1e-15)
    assert bbh.isco_detector_band == "ground_audio_band"
    assert bbh.qnm_detector_band == "ground_audio_band"
    assert bbh.qnm_220_freq_hz > bbh.isco_freq_hz

    # Equal-mass 1e6 Msun SMBH merger at z=2 in LISA band
    smbh = evaluate_merger_ringdown(5.0e5, 5.0e5, redshift=2.0)
    assert smbh.isco_detector_band == "lisa_millihertz"
    assert smbh.qnm_detector_band == "lisa_millihertz"
    assert math.isclose(smbh.symmetric_mass_ratio_eta, 0.25, rel_tol=1e-15)

    with pytest.raises(dataclasses.FrozenInstanceError):
        smbh.redshift = 0.0  # type: ignore[misc]


@pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "10", None])
def test_validation_rejects_invalid_positive_inputs(bad_val: object) -> None:
    with pytest.raises(ValueError):
        gw_isco_frequency_hz(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        berti09_qnm_220_frequency_hz(bad_val, 0.5)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        qnm_damping_time_s(bad_val, 2.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        qnm_damping_time_s(100.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nonspinning_radiated_energy_fraction(bad_val, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nonspinning_radiated_energy_fraction(10.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        classify_gw_detector_band(bad_val)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_spin", [-0.001, 1.0, 1.5, math.nan, math.inf, -math.inf, True, False, "0.5", None])
def test_validation_rejects_invalid_spin(bad_spin: object) -> None:
    with pytest.raises(ValueError):
        berti09_qnm_220_frequency_hz(100.0, bad_spin)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        berti09_qnm_220_quality_factor(bad_spin)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        evaluate_qnm_ringdown(100.0, bad_spin)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        evaluate_merger_ringdown(30.0, 30.0, spin_af=bad_spin)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_z", [-0.01, -1.0, math.nan, math.inf, -math.inf, True, False, "0.0", None])
def test_validation_rejects_invalid_redshift(bad_z: object) -> None:
    with pytest.raises(ValueError):
        gw_isco_frequency_hz(60.0, redshift=bad_z)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        berti09_qnm_220_frequency_hz(60.0, 0.5, redshift=bad_z)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        evaluate_qnm_ringdown(60.0, 0.5, redshift=bad_z)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        evaluate_merger_ringdown(30.0, 30.0, redshift=bad_z)  # type: ignore[arg-type]
