"""Unit tests for cgs_client.polarimetry (Stokes polarimetry & DCF magnetic field)."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import polarimetry
from cgs_client.polarimetry import (
    DCF_Q_OSTRIKER_2001,
    GAUSS_TO_UG,
    KM_CM,
    PHYSICAL_POLARIZATION_TOL,
    dcf_magnetic_field_ug,
    faraday_slab_depolarization,
    linear_polarization_fraction,
    polarization_angle_evpa_deg,
    rotate_stokes_qu,
    stokes_linear_intensity,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_module_all_exports_present() -> None:
    for name in polarimetry.__all__:
        assert hasattr(polarimetry, name)


def test_physical_constants_consistency() -> None:
    assert KM_CM == 1.0e5
    assert GAUSS_TO_UG == 1.0e6
    assert DCF_Q_OSTRIKER_2001 == 0.5
    assert PHYSICAL_POLARIZATION_TOL == 1.0e-12


# ---------------------------------------------------------------------------
# Stokes linear polarized intensity P = sqrt(Q^2 + U^2)
# ---------------------------------------------------------------------------


def test_stokes_linear_intensity_values_and_overflow_safety() -> None:
    assert stokes_linear_intensity(0.0, 0.0) == 0.0
    for sq in (-1.0, 1.0):
        for su in (-1.0, 1.0):
            p = stokes_linear_intensity(sq * 3.0, su * 4.0)
            assert p == pytest.approx(5.0, rel=1e-15)
            assert isinstance(p, float)

    # Integer inputs accepted
    assert stokes_linear_intensity(5, 12) == pytest.approx(13.0, rel=1e-15)

    # Overflow-safe via math.hypot (q**2 + u**2 would overflow float64)
    p_large = stokes_linear_intensity(1.0e200, 1.0e200)
    assert p_large == pytest.approx(math.sqrt(2.0) * 1.0e200, rel=1e-15)

    # Underflow-safe via math.hypot (q**2 + u**2 would underflow to 0.0)
    p_tiny = stokes_linear_intensity(3.0e-200, 4.0e-200)
    assert p_tiny == pytest.approx(5.0e-200, rel=1e-15)


# ---------------------------------------------------------------------------
# Linear polarization fraction p = sqrt(Q^2 + U^2) / I
# ---------------------------------------------------------------------------


def test_linear_polarization_fraction_regimes_and_bounds() -> None:
    assert linear_polarization_fraction(10.0, 0.0, 0.0) == 0.0
    assert linear_polarization_fraction(10.0, 3.0, 4.0) == pytest.approx(0.5, rel=1e-15)
    assert linear_polarization_fraction(5.0, -3.0, 4.0) == pytest.approx(1.0, rel=1e-15)

    # Tiny floating-point overshoot within tolerance is clamped cleanly to 1.0
    p_clamped = linear_polarization_fraction(1.0, 1.0 + 5.0e-13, 0.0)
    assert p_clamped == 1.0

    # Clearly unphysical state (p > 1 + 1e-12) rejected under strict_physical=True
    with pytest.raises(ValueError, match="physical bound"):
        linear_polarization_fraction(1.0, 0.8, 0.8)

    with pytest.raises(ValueError, match="physical bound"):
        linear_polarization_fraction(1.0, 1.0 + 1.0e-11, 0.0)

    # Noisy observational maps allowed when strict_physical=False
    p_noisy = linear_polarization_fraction(1.0, 0.8, 0.8, strict_physical=False)
    assert p_noisy == pytest.approx(math.hypot(0.8, 0.8), rel=1e-15)

    # Scale-invariant at extreme magnitudes without overflow/underflow
    assert linear_polarization_fraction(1.0e308, 6.0e307, 8.0e307) == pytest.approx(1.0, rel=1e-15)
    assert linear_polarization_fraction(1.0e-308, 6.0e-309, 8.0e-309) == pytest.approx(
        1.0, rel=1e-15
    )


# ---------------------------------------------------------------------------
# Electric Vector Position Angle (EVPA) in [0, 180) deg
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("q", "u", "expected_deg"),
    [
        (1.0, 0.0, 0.0),
        (0.0, 1.0, 45.0),
        (-1.0, 0.0, 90.0),
        (0.0, -1.0, 135.0),
        (1.0, 1.0, 22.5),
        (-1.0, 1.0, 67.5),
        (-1.0, -1.0, 112.5),
        (1.0, -1.0, 157.5),
    ],
)
def test_polarization_angle_evpa_cardinal_and_octant_values(
    q: float, u: float, expected_deg: float
) -> None:
    chi = polarization_angle_evpa_deg(q, u)
    assert chi == pytest.approx(expected_deg, abs=1e-13)
    assert 0.0 <= chi < 180.0


def test_polarization_angle_evpa_scale_invariance_and_half_open_boundary() -> None:
    # Scale invariance for any positive amplitude
    for scale in (1.0e-12, 1.0, 42.5, 1.0e12):
        assert polarization_angle_evpa_deg(scale * 3.0, scale * -4.0) == pytest.approx(
            polarization_angle_evpa_deg(3.0, -4.0), rel=1e-14
        )

    # Tiny negative U with positive Q must wrap to 0.0, never 180.0
    chi_boundary = polarization_angle_evpa_deg(1.0, -1.0e-300)
    assert chi_boundary == 0.0
    assert 0.0 <= chi_boundary < 180.0

    # Q = U = 0 is undefined and must raise ValueError
    with pytest.raises(ValueError, match="undefined"):
        polarization_angle_evpa_deg(0.0, 0.0)
    with pytest.raises(ValueError, match="undefined"):
        polarization_angle_evpa_deg(-0.0, 0.0)


# ---------------------------------------------------------------------------
# Spin-2 Stokes (Q, U) rotation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("q", "u"),
    [(1.0, 0.0), (0.0, 1.0), (-2.5, 4.1), (3.0, -4.0), (-0.7, -1.9)],
)
@pytest.mark.parametrize("delta_deg", [-215.0, -90.0, -17.3, 0.0, 23.7, 45.0, 90.0, 135.0, 180.0])
def test_rotate_stokes_qu_invariance_and_evpa_advance(
    q: float, u: float, delta_deg: float
) -> None:
    p_orig = stokes_linear_intensity(q, u)
    chi_orig = polarization_angle_evpa_deg(q, u)

    q_rot, u_rot = rotate_stokes_qu(q, u, delta_deg)
    p_rot = stokes_linear_intensity(q_rot, u_rot)
    chi_rot = polarization_angle_evpa_deg(q_rot, u_rot)

    # Polarized intensity P is strictly conserved
    assert p_rot == pytest.approx(p_orig, rel=1e-14)

    # EVPA advances by +delta_deg (mod 180 deg), accounting for wrap around 0/180
    expected_chi = (chi_orig + delta_deg) % 180.0
    angular_diff = abs(((chi_rot - expected_chi + 90.0) % 180.0) - 90.0)
    assert angular_diff == pytest.approx(0.0, abs=1e-12)


def test_rotate_stokes_qu_identities_and_composition() -> None:
    q, u = 2.75, -1.4

    # 180-degree spin-2 rotation is the exact identity
    q_180, u_180 = rotate_stokes_qu(q, u, 180.0)
    assert q_180 == pytest.approx(q, rel=1e-15)
    assert u_180 == pytest.approx(u, rel=1e-15)

    # 90-degree rotation flips (Q, U) -> (-Q, -U)
    q_90, u_90 = rotate_stokes_qu(q, u, 90.0)
    assert q_90 == pytest.approx(-q, rel=1e-14)
    assert u_90 == pytest.approx(-u, rel=1e-14)

    # 45-degree rotation maps (1, 0) -> (0, 1) (EVPA 0 -> 45 deg)
    q_45, u_45 = rotate_stokes_qu(1.0, 0.0, 45.0)
    assert q_45 == pytest.approx(0.0, abs=1e-15)
    assert u_45 == pytest.approx(1.0, rel=1e-15)

    # Inverse rotation and composition
    q_fwd, u_fwd = rotate_stokes_qu(q, u, 37.25)
    q_back, u_back = rotate_stokes_qu(q_fwd, u_fwd, -37.25)
    assert q_back == pytest.approx(q, rel=1e-14)
    assert u_back == pytest.approx(u, rel=1e-14)

    q_step1, u_step1 = rotate_stokes_qu(q, u, 19.5)
    q_step2, u_step2 = rotate_stokes_qu(q_step1, u_step1, 52.25)
    q_direct, u_direct = rotate_stokes_qu(q, u, 71.75)
    assert q_step2 == pytest.approx(q_direct, rel=1e-14)
    assert u_step2 == pytest.approx(u_direct, rel=1e-14)


# ---------------------------------------------------------------------------
# Davis-Chandrasekhar-Fermi (DCF) plane-of-sky magnetic field
# ---------------------------------------------------------------------------


def test_dcf_magnetic_field_benchmark_and_scaling() -> None:
    # Zero velocity dispersion -> 0.0 uG
    assert dcf_magnetic_field_ug(1.0e-20, 0.0, 15.0) == 0.0

    # Dense molecular cloud core benchmark:
    # n(H2) = 1e4 cm^-3, mu = 2.8 m_p -> rho = 4.68334e-20 g cm^-3
    # sigma_v = 0.5 km/s, sigma_phi = 15 deg, Q = 0.5 -> B_pos ~ 73.23 uG
    rho = 2.8 * 1.67262192369e-24 * 1.0e4
    sigma_v = 0.5
    sigma_phi = 15.0
    b_pos = dcf_magnetic_field_ug(rho, sigma_v, sigma_phi)

    expected = (
        0.5
        * math.sqrt(4.0 * math.pi * rho)
        * ((sigma_v * 1.0e5) / math.radians(sigma_phi))
        * 1.0e6
    )
    assert b_pos == pytest.approx(expected, rel=1e-15)
    assert 73.0 < b_pos < 73.5

    # Crutcher et al. (2004, ApJ, 600, 279, Eq. 2) cross-check:
    # B_pos ~ 9.3 * sqrt(n_H2) * (Delta_V_fwhm / delta_phi_deg) uG
    # where Delta_V_fwhm = sqrt(8 ln 2) * sigma_v
    delta_v_fwhm = math.sqrt(8.0 * math.log(2.0)) * sigma_v
    b_crutcher = 9.3 * math.sqrt(1.0e4) * (delta_v_fwhm / sigma_phi)
    assert b_pos == pytest.approx(b_crutcher, rel=0.01)

    # Exact power-law scalings: B ~ Q * rho^(1/2) * sigma_v / sigma_phi
    assert dcf_magnetic_field_ug(4.0 * rho, sigma_v, sigma_phi) == pytest.approx(
        2.0 * b_pos, rel=1e-15
    )
    assert dcf_magnetic_field_ug(rho, 3.0 * sigma_v, sigma_phi) == pytest.approx(
        3.0 * b_pos, rel=1e-15
    )
    assert dcf_magnetic_field_ug(rho, sigma_v, 2.0 * sigma_phi) == pytest.approx(
        0.5 * b_pos, rel=1e-15
    )
    assert dcf_magnetic_field_ug(rho, sigma_v, sigma_phi, q_factor=1.0) == pytest.approx(
        2.0 * b_pos, rel=1e-15
    )


# ---------------------------------------------------------------------------
# Burn (1966) uniform slab Faraday depolarization |sinc(2 RM lambda^2)|
# ---------------------------------------------------------------------------


def test_faraday_slab_depolarization_limits_nulls_and_symmetry() -> None:
    # Exact 1.0 at RM * lambda^2 = 0
    assert faraday_slab_depolarization(0.0, 0.21) == 1.0
    assert faraday_slab_depolarization(150.0, 0.0) == 1.0
    assert faraday_slab_depolarization(0.0, 0.0) == 1.0

    # Exact Burn slab nulls at 2 * RM * lambda^2 = n * pi
    lam = 0.21  # 21 cm HI / L-band
    for n in (1, 2, 3):
        rm_null = (n * math.pi) / (2.0 * lam * lam)
        assert faraday_slab_depolarization(rm_null, lam) == pytest.approx(0.0, abs=1e-15)
        assert faraday_slab_depolarization(-rm_null, lam) == pytest.approx(0.0, abs=1e-15)

    # Mid-point benchmark: 2 * RM * lambda^2 = pi / 2 -> |sin(pi/2)/(pi/2)| = 2 / pi
    rm_half_pi = math.pi / (4.0 * lam * lam)
    assert faraday_slab_depolarization(rm_half_pi, lam) == pytest.approx(
        2.0 / math.pi, rel=1e-15
    )

    # Even symmetry in RM sign (line-of-sight B polarity)
    for rm in (5.0, 42.3, 500.0):
        d_pos = faraday_slab_depolarization(rm, 0.15)
        d_neg = faraday_slab_depolarization(-rm, 0.15)
        assert d_pos == pytest.approx(d_neg, rel=1e-15)
        assert 0.0 <= d_pos <= 1.0

    # Small-argument Taylor regime: 1 - x^2 / 6
    rm_tiny = 1.0e-10
    x_tiny = 2.0 * rm_tiny * (1.0**2)
    assert faraday_slab_depolarization(rm_tiny, 1.0) == pytest.approx(
        1.0 - (x_tiny * x_tiny) / 6.0, rel=1e-15
    )

    # Overflowing argument returns complete depolarization 0.0 cleanly
    assert faraday_slab_depolarization(1.0e200, 1.0e100) == 0.0


# ---------------------------------------------------------------------------
# End-to-end polarimetry workflow sanity check
# ---------------------------------------------------------------------------


def test_end_to_end_faraday_rotated_stokes_and_dcf_workflow() -> None:
    # Intrinsic 20% linearly polarized synchrotron emission at EVPA = 30 deg
    i_stokes = 10.0
    p_intrinsic = 0.20 * i_stokes
    chi0_deg = 30.0
    q0 = p_intrinsic * math.cos(math.radians(2.0 * chi0_deg))
    u0 = p_intrinsic * math.sin(math.radians(2.0 * chi0_deg))

    assert linear_polarization_fraction(i_stokes, q0, u0) == pytest.approx(0.20, rel=1e-15)
    assert polarization_angle_evpa_deg(q0, u0) == pytest.approx(chi0_deg, abs=1e-13)

    # Apply Faraday rotation delta_chi = RM * lambda^2 and Burn slab depolarization
    rm_rad_m2 = 25.0
    lam_m = 0.20  # 1.5 GHz
    depol = faraday_slab_depolarization(rm_rad_m2, lam_m)
    delta_chi_deg = math.degrees(rm_rad_m2 * lam_m * lam_m)

    q_rot, u_rot = rotate_stokes_qu(q0 * depol, u0 * depol, delta_chi_deg)
    assert linear_polarization_fraction(i_stokes, q_rot, u_rot) == pytest.approx(
        0.20 * depol, rel=1e-14
    )
    assert polarization_angle_evpa_deg(q_rot, u_rot) == pytest.approx(
        (chi0_deg + delta_chi_deg) % 180.0, abs=1e-12
    )

    # Estimate plane-of-sky magnetic field from observed EVPA dispersion
    b_ug = dcf_magnetic_field_ug(1.0e-21, 1.2, 12.0)
    assert 5.0 < b_ug < 50.0


# ---------------------------------------------------------------------------
# Strict domain, sign, boolean, type, and finiteness validation
# ---------------------------------------------------------------------------

_BAD_NON_NUMERIC: tuple[Any, ...] = (True, False, _FakeNumpyBool(1), "1.0", None, object(), 1 + 2j)
_BAD_NON_FINITE: tuple[float, ...] = (math.nan, math.inf, -math.inf)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE])
def test_stokes_linear_intensity_rejects_bad_inputs(bad: Any) -> None:
    with pytest.raises(ValueError):
        stokes_linear_intensity(bad, 1.0)
    with pytest.raises(ValueError):
        stokes_linear_intensity(1.0, bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, 0.0, -1.0])
def test_linear_polarization_fraction_rejects_bad_i_stokes(bad: Any) -> None:
    with pytest.raises(ValueError):
        linear_polarization_fraction(bad, 0.0, 0.0)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE])
def test_linear_polarization_fraction_rejects_bad_qu(bad: Any) -> None:
    with pytest.raises(ValueError):
        linear_polarization_fraction(10.0, bad, 0.0)
    with pytest.raises(ValueError):
        linear_polarization_fraction(10.0, 0.0, bad)


@pytest.mark.parametrize("bad_flag", [1, 0, "true", None, _FakeNumpyBool(1)])
def test_linear_polarization_fraction_rejects_bad_strict_physical(bad_flag: Any) -> None:
    with pytest.raises(ValueError):
        linear_polarization_fraction(10.0, 1.0, 1.0, strict_physical=bad_flag)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE])
def test_polarization_angle_evpa_rejects_bad_inputs(bad: Any) -> None:
    with pytest.raises(ValueError):
        polarization_angle_evpa_deg(bad, 1.0)
    with pytest.raises(ValueError):
        polarization_angle_evpa_deg(1.0, bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE])
def test_rotate_stokes_qu_rejects_bad_inputs(bad: Any) -> None:
    with pytest.raises(ValueError):
        rotate_stokes_qu(bad, 1.0, 10.0)
    with pytest.raises(ValueError):
        rotate_stokes_qu(1.0, bad, 10.0)
    with pytest.raises(ValueError):
        rotate_stokes_qu(1.0, 0.0, bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, 0.0, -1.0])
def test_dcf_magnetic_field_rejects_bad_positive_args(bad: Any) -> None:
    with pytest.raises(ValueError):
        dcf_magnetic_field_ug(bad, 1.0, 10.0)
    with pytest.raises(ValueError):
        dcf_magnetic_field_ug(1.0e-20, 1.0, bad)
    with pytest.raises(ValueError):
        dcf_magnetic_field_ug(1.0e-20, 1.0, 10.0, q_factor=bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, -0.5])
def test_dcf_magnetic_field_rejects_bad_sigma_v(bad: Any) -> None:
    with pytest.raises(ValueError):
        dcf_magnetic_field_ug(1.0e-20, bad, 10.0)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE])
def test_faraday_slab_depolarization_rejects_bad_rm(bad: Any) -> None:
    with pytest.raises(ValueError):
        faraday_slab_depolarization(bad, 0.21)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, -0.21])
def test_faraday_slab_depolarization_rejects_bad_wavelength(bad: Any) -> None:
    with pytest.raises(ValueError):
        faraday_slab_depolarization(10.0, bad)
