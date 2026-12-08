"""Unit tests for pure-Python synchrotron and IC-CMB radio-halo physics."""

from __future__ import annotations

import math

import pytest

from cgs_client.synchrotron_ic import (
    A_RAD_CGS,
    C_CM_S,
    E_CHARGE_ESU,
    GHZ_HZ,
    M_E_G,
    MYR_S,
    SIGMA_T_CM2,
    T_CMB_0_K,
    UG_TO_G,
    cmb_equivalent_b_field_ug,
    combined_radiative_cooling_myr,
    ic_cmb_to_synchrotron_ratio,
    synchrotron_critical_freq_ghz,
    synchrotron_spectral_index_from_p,
    thomson_ic_scattered_energy_ev,
)


def test_synchrotron_critical_freq_ghz_reference_and_scaling() -> None:
    # Rybicki & Lightman (1979): gamma = 1e4, B = 1 uG, alpha = 90 deg -> ~0.420 GHz.
    nu_ref = synchrotron_critical_freq_ghz(1.0e4, 1.0)
    expected = (
        (3.0 * E_CHARGE_ESU * UG_TO_G) / (4.0 * math.pi * M_E_G * C_CM_S) * 1.0e8 / GHZ_HZ
    )
    assert nu_ref == pytest.approx(expected, rel=1e-15)
    assert nu_ref == pytest.approx(0.420, rel=1e-3)

    # Exact scaling: nu_c proportional to gamma^2 * B * sin(alpha).
    assert synchrotron_critical_freq_ghz(2.0e4, 1.0) == pytest.approx(4.0 * nu_ref, rel=1e-15)
    assert synchrotron_critical_freq_ghz(1.0e4, 5.0) == pytest.approx(5.0 * nu_ref, rel=1e-15)
    assert synchrotron_critical_freq_ghz(
        1.0e4, 1.0, pitch_angle_deg=30.0
    ) == pytest.approx(0.5 * nu_ref, rel=1e-15)
    assert synchrotron_critical_freq_ghz(
        1.0e4, 1.0, pitch_angle_deg=150.0
    ) == pytest.approx(0.5 * nu_ref, rel=1e-15)

    # Zero field or parallel/antiparallel pitch angle yields exact zero frequency.
    assert synchrotron_critical_freq_ghz(1.0e4, 0.0) == 0.0
    assert synchrotron_critical_freq_ghz(1.0e4, 1.0, pitch_angle_deg=0.0) == 0.0
    assert synchrotron_critical_freq_ghz(1.0e4, 1.0, pitch_angle_deg=180.0) == 0.0


def test_cmb_equivalent_b_field_ug_reference_and_redshift_scaling() -> None:
    b_cmb_0 = cmb_equivalent_b_field_ug(0.0)
    assert b_cmb_0 == pytest.approx(3.2392, rel=1e-4)
    assert 3.23 < b_cmb_0 < 3.25

    # Exact energy density equivalence: B_CMB^2 / (8 pi) == a_rad * T_0^4 * (1 + z)^4.
    for z in (0.0, 0.2, 0.5, 1.0, 2.0, 5.0):
        b_cmb_z = cmb_equivalent_b_field_ug(z)
        assert b_cmb_z == pytest.approx(b_cmb_0 * (1.0 + z) ** 2, rel=1e-15)

        b_g = b_cmb_z * UG_TO_G
        u_b = (b_g * b_g) / (8.0 * math.pi)
        u_cmb = A_RAD_CGS * (T_CMB_0_K * (1.0 + z)) ** 4
        assert u_b == pytest.approx(u_cmb, rel=1e-14)

    # Custom T_0 scaling: B_CMB proportional to T_0^2.
    assert cmb_equivalent_b_field_ug(0.0, t0_k=2.0 * T_CMB_0_K) == pytest.approx(
        4.0 * b_cmb_0, rel=1e-15
    )


@pytest.mark.parametrize("redshift", [0.0, 0.3, 1.0, 2.5])
def test_ic_cmb_to_synchrotron_ratio_unity_and_scaling(redshift: float) -> None:
    b_cmb = cmb_equivalent_b_field_ug(redshift)

    # Exact equality u_CMB / u_B = 1.0 at B = B_CMB(z).
    assert ic_cmb_to_synchrotron_ratio(b_cmb, redshift) == pytest.approx(1.0, rel=1e-15)

    # Exact B^-2 scaling.
    assert ic_cmb_to_synchrotron_ratio(2.0 * b_cmb, redshift) == pytest.approx(0.25, rel=1e-15)
    assert ic_cmb_to_synchrotron_ratio(0.5 * b_cmb, redshift) == pytest.approx(4.0, rel=1e-15)

    # Exact (1 + z)^4 scaling at fixed B.
    r0 = ic_cmb_to_synchrotron_ratio(1.0, 0.0)
    rz = ic_cmb_to_synchrotron_ratio(1.0, redshift)
    assert rz == pytest.approx(r0 * (1.0 + redshift) ** 4, rel=1e-14)


def test_combined_radiative_cooling_myr_shorter_than_synchrotron_only() -> None:
    gamma_e = 1.0e4
    b_ug = 1.0
    redshift = 0.0

    t_rad = combined_radiative_cooling_myr(gamma_e, b_ug, redshift)

    # Compute synchrotron-only cooling time (B_CMB -> 0 limit) and IC-only (B -> 0).
    b_g = b_ug * UG_TO_G
    t_sync_only_myr = (6.0 * math.pi * M_E_G * C_CM_S) / (
        SIGMA_T_CM2 * gamma_e * b_g * b_g
    ) / MYR_S
    t_ic_only_myr = combined_radiative_cooling_myr(gamma_e, 0.0, redshift)

    # Combined cooling time must be strictly shorter than either channel alone.
    assert 0.0 < t_rad < t_sync_only_myr
    assert t_rad < t_ic_only_myr

    # Exact rate-addition identity: 1/t_rad = 1/t_sync + 1/t_ic.
    assert (1.0 / t_rad) == pytest.approx(
        (1.0 / t_sync_only_myr) + (1.0 / t_ic_only_myr), rel=1e-15
    )

    # At B = B_CMB(z), combined cooling time is exactly half the synchrotron-only cooling time.
    b_cmb = cmb_equivalent_b_field_ug(redshift)
    t_rad_eq = combined_radiative_cooling_myr(gamma_e, b_cmb, redshift)
    t_ic_eq = combined_radiative_cooling_myr(gamma_e, 0.0, redshift)
    assert t_rad_eq == pytest.approx(0.5 * t_ic_eq, rel=1e-15)

    # Exact inverse-gamma scaling and faster cooling at higher redshift.
    assert combined_radiative_cooling_myr(2.0 * gamma_e, b_ug, redshift) == pytest.approx(
        0.5 * t_rad, rel=1e-15
    )
    assert combined_radiative_cooling_myr(gamma_e, b_ug, 1.0) < t_rad


def test_thomson_ic_scattered_energy_ev_cmb_to_soft_xray() -> None:
    # gamma_e = 1e3 electrons upscattering 6.3e-4 eV CMB photons -> 0.84 keV = 840 eV.
    e_out = thomson_ic_scattered_energy_ev(1.0e3, 6.3e-4)
    assert e_out == pytest.approx(840.0, rel=1e-15)
    assert e_out / 1.0e3 == pytest.approx(0.84, rel=1e-15)

    # Exact gamma^2 and seed-energy linearity.
    assert thomson_ic_scattered_energy_ev(2.0e3, 6.3e-4) == pytest.approx(4.0 * e_out, rel=1e-15)
    assert thomson_ic_scattered_energy_ev(1.0e3, 1.26e-3) == pytest.approx(2.0 * e_out, rel=1e-15)


@pytest.mark.parametrize(
    ("p", "expected_alpha"),
    [
        (1.0, 0.0),
        (2.0, 0.5),
        (2.4, 0.7),
        (3.0, 1.0),
        (4.0, 1.5),
    ],
)
def test_synchrotron_spectral_index_from_p(p: float, expected_alpha: float) -> None:
    assert synchrotron_spectral_index_from_p(p) == pytest.approx(expected_alpha, rel=1e-15)


@pytest.mark.parametrize(
    "bad_val",
    [True, False, float("nan"), float("inf"), float("-inf"), "1.0", None],
)
def test_rejects_booleans_non_finite_and_non_real(bad_val: object) -> None:
    with pytest.raises(ValueError):
        synchrotron_critical_freq_ghz(bad_val, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        synchrotron_critical_freq_ghz(1.0e4, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        synchrotron_critical_freq_ghz(1.0e4, 1.0, pitch_angle_deg=bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cmb_equivalent_b_field_ug(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cmb_equivalent_b_field_ug(0.0, t0_k=bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        ic_cmb_to_synchrotron_ratio(bad_val, 0.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        ic_cmb_to_synchrotron_ratio(1.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        combined_radiative_cooling_myr(bad_val, 1.0, 0.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        combined_radiative_cooling_myr(1.0e4, bad_val, 0.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        combined_radiative_cooling_myr(1.0e4, 1.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        thomson_ic_scattered_energy_ev(bad_val, 6.3e-4)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        thomson_ic_scattered_energy_ev(1.0e3, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        synchrotron_spectral_index_from_p(bad_val)  # type: ignore[arg-type]


def test_domain_and_sign_guards() -> None:
    # gamma_e < 1 rejected everywhere it is accepted.
    for bad_gamma in (-5.0, 0.0, 0.999):
        with pytest.raises(ValueError, match="gamma_e"):
            synchrotron_critical_freq_ghz(bad_gamma, 1.0)
        with pytest.raises(ValueError, match="gamma_e"):
            combined_radiative_cooling_myr(bad_gamma, 1.0, 0.0)
        with pytest.raises(ValueError, match="gamma_e"):
            thomson_ic_scattered_energy_ev(bad_gamma, 6.3e-4)

    # Negative magnetic field rejected; zero rejected for ratio denominator.
    with pytest.raises(ValueError, match="b_ug"):
        synchrotron_critical_freq_ghz(1.0e4, -0.1)
    with pytest.raises(ValueError, match="b_ug"):
        combined_radiative_cooling_myr(1.0e4, -0.1, 0.0)
    with pytest.raises(ValueError, match="b_ug"):
        ic_cmb_to_synchrotron_ratio(0.0, 0.0)
    with pytest.raises(ValueError, match="b_ug"):
        ic_cmb_to_synchrotron_ratio(-1.0, 0.0)

    # Pitch angle outside [0, 180] rejected.
    with pytest.raises(ValueError, match="pitch_angle_deg"):
        synchrotron_critical_freq_ghz(1.0e4, 1.0, pitch_angle_deg=-0.1)
    with pytest.raises(ValueError, match="pitch_angle_deg"):
        synchrotron_critical_freq_ghz(1.0e4, 1.0, pitch_angle_deg=180.1)

    # Negative redshift and non-positive T_0 rejected.
    with pytest.raises(ValueError, match="redshift"):
        cmb_equivalent_b_field_ug(-0.01)
    with pytest.raises(ValueError, match="t0_k"):
        cmb_equivalent_b_field_ug(0.0, t0_k=0.0)
    with pytest.raises(ValueError, match="t0_k"):
        cmb_equivalent_b_field_ug(0.0, t0_k=-2.7)
    with pytest.raises(ValueError, match="redshift"):
        ic_cmb_to_synchrotron_ratio(1.0, -0.5)
    with pytest.raises(ValueError, match="redshift"):
        combined_radiative_cooling_myr(1.0e4, 1.0, -0.1)

    # Non-positive seed photon energy rejected.
    with pytest.raises(ValueError, match="seed_photon_ev"):
        thomson_ic_scattered_energy_ev(1.0e3, 0.0)
    with pytest.raises(ValueError, match="seed_photon_ev"):
        thomson_ic_scattered_energy_ev(1.0e3, -1.0e-4)

    # Electron power-law slope p <= 1/3 rejected.
    for bad_p in (-2.0, 0.0, 1.0 / 3.0):
        with pytest.raises(ValueError, match="electron_index_p"):
            synchrotron_spectral_index_from_p(bad_p)


def test_float64_overflow_guards() -> None:
    with pytest.raises(ValueError, match="overflowed"):
        synchrotron_critical_freq_ghz(1.0e200, 1.0)
    with pytest.raises(ValueError, match="overflowed"):
        cmb_equivalent_b_field_ug(1.0e200)
    with pytest.raises(ValueError, match="overflowed"):
        ic_cmb_to_synchrotron_ratio(1.0e-200, 0.0)
    with pytest.raises(ValueError, match="overflowed"):
        thomson_ic_scattered_energy_ev(1.0e200, 1.0)
