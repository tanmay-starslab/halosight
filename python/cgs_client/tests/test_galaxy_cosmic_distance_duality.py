"""Tests for cgs_client.galaxy_cosmic_distance_duality."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError

import pytest

from cgs_client.galaxy_cosmic_distance_duality import (
    C_KM_S,
    CURVATURE_TAYLOR_THRESHOLD,
    DISTANCE_MODULUS_ZERO_POINT_MPC,
    FULL_SKY_DEG2,
    FULL_SKY_SR,
    PLANCK18_H0_KMS_MPC,
    PLANCK18_OMEGA_K,
    PLANCK18_OMEGA_LAMBDA,
    PLANCK18_OMEGA_M,
    SR_PER_DEG2,
    DistanceDualityDiagnostic,
    DistanceDualitySnapshot,
    cosmological_time_dilation,
    differential_comoving_volume_mpc3_deg2,
    differential_comoving_volume_mpc3_sr,
    dimensionless_hubble_e,
    distance_duality_eta,
    distance_duality_snapshot,
    distance_modulus_from_dl_mpc,
    dl_mpc_from_distance_modulus,
    etherington_da_from_dl_mpc,
    etherington_dl_from_da_mpc,
    evaluate_distance_duality,
    hubble_distance_mpc,
    transverse_comoving_distance_mpc,
)


# ---------------------------------------------------------------------------
# Etherington (1933) reciprocity & distance-duality diagnostic
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("d_a", "z", "expected_dl"),
    [
        (0.0, 0.0, 0.0),
        (100.0, 0.0, 100.0),
        (1000.0, 1.0, 4000.0),
        (1700.0, 2.0, 15300.0),
        (1200.0, 5.0, 43200.0),
        (800.0, 10.0, 96800.0),
    ],
)
def test_etherington_dl_from_da_exact(d_a: float, z: float, expected_dl: float) -> None:
    assert etherington_dl_from_da_mpc(d_a, z) == pytest.approx(expected_dl, rel=1e-15, abs=0.0)


@pytest.mark.parametrize("z", [0.0, 0.05, 0.5, 1.0, 2.3, 6.0, 12.5])
@pytest.mark.parametrize("d_a", [0.0, 1e-3, 42.5, 1750.0, 5000.0])
def test_etherington_exact_roundtrip(d_a: float, z: float) -> None:
    d_l = etherington_dl_from_da_mpc(d_a, z)
    d_a_back = etherington_da_from_dl_mpc(d_l, z)
    assert d_a_back == pytest.approx(d_a, rel=1e-15, abs=0.0)

    d_l_back = etherington_dl_from_da_mpc(d_a_back, z)
    assert d_l_back == pytest.approx(d_l, rel=1e-15, abs=0.0)


@pytest.mark.parametrize("z", [0.0, 0.25, 1.0, 3.0, 8.0])
def test_distance_duality_eta_exact_unity(z: float) -> None:
    d_a = 1500.0
    d_l = etherington_dl_from_da_mpc(d_a, z)
    assert distance_duality_eta(d_l, d_a, z) == 1.0


def test_distance_duality_eta_violations() -> None:
    z = 1.5
    d_a = 1750.0
    d_l_exact = etherington_dl_from_da_mpc(d_a, z)

    # 10% photon dimming -> D_L inflated by 1.10 -> eta = 1.10
    assert distance_duality_eta(1.10 * d_l_exact, d_a, z) == pytest.approx(1.10, rel=1e-15)
    # 5% deficit -> eta = 0.95
    assert distance_duality_eta(0.95 * d_l_exact, d_a, z) == pytest.approx(0.95, rel=1e-15)


# ---------------------------------------------------------------------------
# Hubble distance & dimensionless Hubble rate E(z)
# ---------------------------------------------------------------------------


def test_hubble_distance_planck18() -> None:
    expected = C_KM_S / PLANCK18_H0_KMS_MPC
    assert hubble_distance_mpc() == pytest.approx(expected, rel=1e-15)
    assert hubble_distance_mpc(70.0) == pytest.approx(C_KM_S / 70.0, rel=1e-15)


def test_dimensionless_hubble_e_limits() -> None:
    # At z=0, E(0) = sqrt(Omega_m + Omega_k + Omega_Lambda) = 1.0 by construction
    assert dimensionless_hubble_e(0.0) == pytest.approx(1.0, rel=1e-15)
    # Einstein-de Sitter: E(z) = (1 + z)^(3/2)
    z = 3.0
    assert dimensionless_hubble_e(z, omega_m=1.0, omega_lambda=0.0) == pytest.approx(
        (1.0 + z) ** 1.5, rel=1e-15
    )
    # Open empty (Milne) universe: Omega_m=0, Omega_Lambda=0 => Omega_k=1 => E(z) = 1 + z
    assert dimensionless_hubble_e(z, omega_m=0.0, omega_lambda=0.0) == pytest.approx(
        1.0 + z, rel=1e-15
    )
    # Explicit omega_k override
    assert dimensionless_hubble_e(1.0, omega_m=0.3, omega_lambda=0.7, omega_k=0.0) == pytest.approx(
        math.sqrt(0.3 * 8.0 + 0.7), rel=1e-15
    )


def test_dimensionless_hubble_e_nonpositive_radicand_raises() -> None:
    with pytest.raises(ValueError, match="Non-positive"):
        dimensionless_hubble_e(0.0, omega_m=0.0, omega_lambda=-1.0, omega_k=0.0)


# ---------------------------------------------------------------------------
# Transverse comoving distance D_M (Hogg 1999, Eq. 16)
# ---------------------------------------------------------------------------


def test_transverse_comoving_distance_flat_exact() -> None:
    for d_c in (0.0, 10.0, 1234.567, 10000.0):
        assert transverse_comoving_distance_mpc(d_c, omega_k=0.0) == d_c


def test_transverse_comoving_distance_open_and_closed_analytic() -> None:
    h0 = 70.0
    d_h = C_KM_S / h0
    d_c = 3000.0

    # Open universe (Omega_k > 0): D_M > D_C
    ok_open = 0.25
    expected_open = (d_h / math.sqrt(ok_open)) * math.sinh(math.sqrt(ok_open) * d_c / d_h)
    dm_open = transverse_comoving_distance_mpc(d_c, omega_k=ok_open, h0_kms_mpc=h0)
    assert dm_open == pytest.approx(expected_open, rel=1e-15)
    assert dm_open > d_c

    # Closed universe (Omega_k < 0): D_M < D_C
    ok_closed = -0.25
    expected_closed = (d_h / math.sqrt(abs(ok_closed))) * math.sin(
        math.sqrt(abs(ok_closed)) * d_c / d_h
    )
    dm_closed = transverse_comoving_distance_mpc(d_c, omega_k=ok_closed, h0_kms_mpc=h0)
    assert dm_closed == pytest.approx(expected_closed, rel=1e-15)
    assert dm_closed < d_c

    # Strict geometric ordering: closed < flat < open
    assert dm_closed < d_c < dm_open


def test_transverse_comoving_distance_taylor_smoothness_across_threshold() -> None:
    """Verify zero jump and zero catastrophic cancellation around |u| = 1e-8."""
    h0 = PLANCK18_H0_KMS_MPC
    d_h = hubble_distance_mpc(h0)
    d_c = d_h  # x = D_C / D_H = 1.0 => u = Omega_k

    # Just below and just above +1e-8
    ok_below = CURVATURE_TAYLOR_THRESHOLD * (1.0 - 1e-6)
    ok_above = CURVATURE_TAYLOR_THRESHOLD * (1.0 + 1e-6)
    dm_below = transverse_comoving_distance_mpc(d_c, omega_k=ok_below, h0_kms_mpc=h0)
    dm_above = transverse_comoving_distance_mpc(d_c, omega_k=ok_above, h0_kms_mpc=h0)
    assert dm_below == pytest.approx(dm_above, rel=1e-13)
    assert dm_above > dm_below > d_c

    # Just below and just above -1e-8
    dm_neg_below = transverse_comoving_distance_mpc(d_c, omega_k=-ok_below, h0_kms_mpc=h0)
    dm_neg_above = transverse_comoving_distance_mpc(d_c, omega_k=-ok_above, h0_kms_mpc=h0)
    assert dm_neg_below == pytest.approx(dm_neg_above, rel=1e-13)
    assert dm_neg_above < dm_neg_below < d_c

    # Ultra-small curvature where naive sinh/sqrt(ok) loses precision
    tiny_ok = 1e-15
    dm_tiny = transverse_comoving_distance_mpc(d_c, omega_k=tiny_ok, h0_kms_mpc=h0)
    expected_tiny = d_c * (1.0 + tiny_ok / 6.0)
    assert dm_tiny == pytest.approx(expected_tiny, rel=1e-15)


def test_transverse_comoving_distance_zero_dc_and_overflow() -> None:
    assert transverse_comoving_distance_mpc(0.0, omega_k=0.5) == 0.0
    assert transverse_comoving_distance_mpc(0.0, omega_k=-0.5) == 0.0

    with pytest.raises(ValueError, match="overflowed"):
        transverse_comoving_distance_mpc(1.0e8, omega_k=1.0)


# ---------------------------------------------------------------------------
# Differential comoving volume (Hogg 1999, Eq. 28)
# ---------------------------------------------------------------------------


def test_differential_comoving_volume_hogg_eq28() -> None:
    z = 1.0
    d_m = 3400.0
    d_h = hubble_distance_mpc(PLANCK18_H0_KMS_MPC)
    e_z = dimensionless_hubble_e(z, omega_m=PLANCK18_OMEGA_M, omega_lambda=PLANCK18_OMEGA_LAMBDA)
    expected_sr = d_h * (d_m**2) / e_z

    dv_sr = differential_comoving_volume_mpc3_sr(z, d_m)
    dv_deg2 = differential_comoving_volume_mpc3_deg2(z, d_m)

    assert dv_sr == pytest.approx(expected_sr, rel=1e-15)
    assert dv_deg2 == pytest.approx(dv_sr * SR_PER_DEG2, rel=1e-15)
    assert dv_deg2 * FULL_SKY_DEG2 == pytest.approx(dv_sr * FULL_SKY_SR, rel=1e-14)


def test_differential_comoving_volume_einstein_de_sitter() -> None:
    """In flat EdS (Omega_m=1, Omega_Lambda=0), D_M = 2 D_H (1 - (1+z)^(-1/2))."""
    h0 = 70.0
    d_h = hubble_distance_mpc(h0)
    z = 3.0  # (1+z)^(1/2) = 2 => D_M = D_H, E(z) = 8
    d_m = 2.0 * d_h * (1.0 - (1.0 + z) ** -0.5)
    assert d_m == pytest.approx(d_h, rel=1e-15)

    dv_sr = differential_comoving_volume_mpc3_sr(
        z, d_m, h0_kms_mpc=h0, omega_m=1.0, omega_lambda=0.0
    )
    assert dv_sr == pytest.approx((d_h**3) / 8.0, rel=1e-15)


def test_differential_comoving_volume_curved_universe() -> None:
    # Open universe: Omega_m=0.3, Omega_Lambda=0.5 => Omega_k=0.2
    z = 2.0
    d_m = 4000.0
    h0 = 67.66
    e_z = math.sqrt(0.3 * 27.0 + 0.2 * 9.0 + 0.5)
    expected = (C_KM_S / h0) * (d_m**2) / e_z
    actual = differential_comoving_volume_mpc3_sr(
        z, d_m, h0_kms_mpc=h0, omega_m=0.3, omega_lambda=0.5
    )
    assert actual == pytest.approx(expected, rel=1e-15)


def test_differential_comoving_volume_zero_dm() -> None:
    assert differential_comoving_volume_mpc3_sr(0.0, 0.0) == 0.0
    assert differential_comoving_volume_mpc3_deg2(0.0, 0.0) == 0.0


# ---------------------------------------------------------------------------
# Distance modulus & exact inverse
# ---------------------------------------------------------------------------


def test_distance_modulus_anchor_points() -> None:
    assert distance_modulus_from_dl_mpc(DISTANCE_MODULUS_ZERO_POINT_MPC) == 0.0
    assert distance_modulus_from_dl_mpc(1.0) == 25.0
    assert distance_modulus_from_dl_mpc(10.0) == 30.0
    assert distance_modulus_from_dl_mpc(1000.0) == 40.0

    assert dl_mpc_from_distance_modulus(0.0) == pytest.approx(1.0e-5, rel=1e-15)
    assert dl_mpc_from_distance_modulus(25.0) == 1.0
    assert dl_mpc_from_distance_modulus(30.0) == 10.0
    assert dl_mpc_from_distance_modulus(40.0) == 1000.0


@pytest.mark.parametrize("mu", [-10.0, 0.0, 15.25, 25.0, 35.7, 44.1, 55.0])
def test_distance_modulus_roundtrip(mu: float) -> None:
    d_l = dl_mpc_from_distance_modulus(mu)
    mu_back = distance_modulus_from_dl_mpc(d_l)
    assert mu_back == pytest.approx(mu, rel=1e-14, abs=1e-14)


def test_dl_from_distance_modulus_overflow_underflow() -> None:
    with pytest.raises(ValueError, match="overflowed"):
        dl_mpc_from_distance_modulus(2000.0)
    with pytest.raises(ValueError, match="underflowed"):
        dl_mpc_from_distance_modulus(-2000.0)


# ---------------------------------------------------------------------------
# Cosmological time dilation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("dt_rest", "z", "expected"),
    [
        (0.0, 0.0, 0.0),
        (0.0, 5.0, 0.0),
        (15.0, 0.0, 15.0),
        (20.0, 0.5, 30.0),
        (10.0, 1.0, 20.0),
        (7.5, 3.0, 30.0),
    ],
)
def test_cosmological_time_dilation(dt_rest: float, z: float, expected: float) -> None:
    assert cosmological_time_dilation(dt_rest, z) == pytest.approx(expected, rel=1e-15, abs=0.0)


# ---------------------------------------------------------------------------
# Frozen dataclasses & high-level builders
# ---------------------------------------------------------------------------


def test_evaluate_distance_duality_diagnostic() -> None:
    z = 0.8
    d_a = 1580.0
    d_l = 1.02 * etherington_dl_from_da_mpc(d_a, z)

    diag = evaluate_distance_duality(d_l, d_a, z)
    assert isinstance(diag, DistanceDualityDiagnostic)
    assert diag.redshift == z
    assert diag.d_l_mpc == d_l
    assert diag.d_a_mpc == d_a
    assert diag.d_l_expected_mpc == pytest.approx(etherington_dl_from_da_mpc(d_a, z), rel=1e-15)
    assert diag.d_a_expected_mpc == pytest.approx(etherington_da_from_dl_mpc(d_l, z), rel=1e-15)
    assert diag.eta_ddr == pytest.approx(1.02, rel=1e-15)
    assert diag.delta_eta == pytest.approx(0.02, rel=1e-14)
    assert diag.distance_modulus_mag == pytest.approx(distance_modulus_from_dl_mpc(d_l), rel=1e-15)

    with pytest.raises(FrozenInstanceError):
        diag.eta_ddr = 1.0  # type: ignore[misc]


def test_distance_duality_snapshot_flat_open_closed() -> None:
    # Flat Planck 2018
    snap_flat = distance_duality_snapshot(1.0, 3400.0)
    assert isinstance(snap_flat, DistanceDualitySnapshot)
    assert snap_flat.omega_k == PLANCK18_OMEGA_K
    assert snap_flat.d_m_mpc == snap_flat.d_c_mpc
    assert snap_flat.d_a_mpc == pytest.approx(1700.0, rel=1e-15)
    assert snap_flat.d_l_mpc == pytest.approx(6800.0, rel=1e-15)
    assert snap_flat.eta_ddr == 1.0
    assert snap_flat.time_dilation_factor == 2.0
    assert snap_flat.distance_modulus_mag == pytest.approx(
        distance_modulus_from_dl_mpc(6800.0), rel=1e-15
    )
    assert snap_flat.dv_c_dz_ddeg2_mpc3_deg2 == pytest.approx(
        snap_flat.dv_c_dz_dsr_mpc3_sr * SR_PER_DEG2, rel=1e-15
    )

    with pytest.raises(FrozenInstanceError):
        snap_flat.redshift = 2.0  # type: ignore[misc]

    # Open universe
    snap_open = distance_duality_snapshot(1.0, 3400.0, omega_m=0.3, omega_lambda=0.5)
    assert snap_open.omega_k == pytest.approx(0.2, rel=1e-15)
    assert snap_open.d_m_mpc > snap_flat.d_m_mpc
    assert snap_open.eta_ddr == 1.0

    # Closed universe
    snap_closed = distance_duality_snapshot(1.0, 3400.0, omega_m=0.5, omega_lambda=0.7)
    assert snap_closed.omega_k == pytest.approx(-0.2, rel=1e-15)
    assert snap_closed.d_m_mpc < snap_flat.d_m_mpc
    assert snap_closed.eta_ddr == 1.0


def test_distance_duality_snapshot_zero_distance_and_antipode() -> None:
    snap_zero = distance_duality_snapshot(0.0, 0.0)
    assert snap_zero.d_m_mpc == 0.0
    assert snap_zero.d_a_mpc == 0.0
    assert snap_zero.d_l_mpc == 0.0
    assert snap_zero.eta_ddr == 1.0
    assert snap_zero.distance_modulus_mag is None
    assert snap_zero.dv_c_dz_dsr_mpc3_sr == 0.0
    assert snap_zero.dv_c_dz_ddeg2_mpc3_deg2 == 0.0

    # Past closed-universe antipode (sqrt(|Omega_k|) * D_C / D_H > pi)
    d_h = hubble_distance_mpc()
    with pytest.raises(ValueError, match="antipode"):
        distance_duality_snapshot(
            1.0,
            d_c_mpc=4.0 * d_h,
            omega_m=1.0,
            omega_lambda=1.0,  # Omega_k = -1.0 => arg = 4.0 > pi => sin(4.0) < 0
        )


# ---------------------------------------------------------------------------
# Strict input validation (booleans, non-numbers, NaN/inf, sign constraints)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_bool", [True, False])
def test_rejects_booleans_everywhere(bad_bool: bool) -> None:
    with pytest.raises(TypeError):
        etherington_dl_from_da_mpc(bad_bool, 1.0)
    with pytest.raises(TypeError):
        etherington_dl_from_da_mpc(100.0, bad_bool)
    with pytest.raises(TypeError):
        etherington_da_from_dl_mpc(bad_bool, 1.0)
    with pytest.raises(TypeError):
        distance_duality_eta(bad_bool, 100.0, 1.0)
    with pytest.raises(TypeError):
        distance_duality_eta(100.0, bad_bool, 1.0)
    with pytest.raises(TypeError):
        transverse_comoving_distance_mpc(bad_bool)
    with pytest.raises(TypeError):
        transverse_comoving_distance_mpc(100.0, omega_k=bad_bool)
    with pytest.raises(TypeError):
        transverse_comoving_distance_mpc(100.0, h0_kms_mpc=bad_bool)
    with pytest.raises(TypeError):
        differential_comoving_volume_mpc3_sr(bad_bool, 100.0)
    with pytest.raises(TypeError):
        differential_comoving_volume_mpc3_deg2(1.0, bad_bool)
    with pytest.raises(TypeError):
        distance_modulus_from_dl_mpc(bad_bool)
    with pytest.raises(TypeError):
        dl_mpc_from_distance_modulus(bad_bool)
    with pytest.raises(TypeError):
        cosmological_time_dilation(bad_bool, 1.0)
    with pytest.raises(TypeError):
        cosmological_time_dilation(10.0, bad_bool)


@pytest.mark.parametrize("bad_val", [math.nan, math.inf, -math.inf])
def test_rejects_non_finite_values(bad_val: float) -> None:
    with pytest.raises(ValueError):
        etherington_dl_from_da_mpc(bad_val, 1.0)
    with pytest.raises(ValueError):
        etherington_da_from_dl_mpc(100.0, bad_val)
    with pytest.raises(ValueError):
        distance_duality_eta(bad_val, 100.0, 1.0)
    with pytest.raises(ValueError):
        transverse_comoving_distance_mpc(bad_val)
    with pytest.raises(ValueError):
        transverse_comoving_distance_mpc(100.0, omega_k=bad_val)
    with pytest.raises(ValueError):
        differential_comoving_volume_mpc3_sr(bad_val, 100.0)
    with pytest.raises(ValueError):
        distance_modulus_from_dl_mpc(bad_val)
    with pytest.raises(ValueError):
        dl_mpc_from_distance_modulus(bad_val)
    with pytest.raises(ValueError):
        cosmological_time_dilation(bad_val, 1.0)


def test_rejects_domain_violations() -> None:
    # Negative redshift
    with pytest.raises(ValueError):
        etherington_dl_from_da_mpc(100.0, -0.1)
    with pytest.raises(ValueError):
        etherington_da_from_dl_mpc(100.0, -0.1)
    with pytest.raises(ValueError):
        distance_duality_eta(100.0, 100.0, -0.01)
    with pytest.raises(ValueError):
        cosmological_time_dilation(10.0, -0.5)
    with pytest.raises(ValueError):
        differential_comoving_volume_mpc3_sr(-0.1, 100.0)

    # Negative / non-positive distances and parameters
    with pytest.raises(ValueError):
        etherington_dl_from_da_mpc(-1.0, 1.0)
    with pytest.raises(ValueError):
        etherington_da_from_dl_mpc(-1.0, 1.0)
    with pytest.raises(ValueError):
        distance_duality_eta(0.0, 100.0, 1.0)
    with pytest.raises(ValueError):
        distance_duality_eta(100.0, 0.0, 1.0)
    with pytest.raises(ValueError):
        distance_duality_eta(-10.0, 100.0, 1.0)
    with pytest.raises(ValueError):
        transverse_comoving_distance_mpc(-1.0)
    with pytest.raises(ValueError):
        transverse_comoving_distance_mpc(100.0, h0_kms_mpc=0.0)
    with pytest.raises(ValueError):
        transverse_comoving_distance_mpc(100.0, h0_kms_mpc=-70.0)
    with pytest.raises(ValueError):
        differential_comoving_volume_mpc3_sr(1.0, -10.0)
    with pytest.raises(ValueError):
        differential_comoving_volume_mpc3_sr(1.0, 100.0, omega_m=-0.1)
    with pytest.raises(ValueError):
        distance_modulus_from_dl_mpc(0.0)
    with pytest.raises(ValueError):
        distance_modulus_from_dl_mpc(-5.0)
    with pytest.raises(ValueError):
        cosmological_time_dilation(-1.0, 1.0)

    # Non-numeric types
    with pytest.raises(TypeError):
        distance_modulus_from_dl_mpc("100")  # type: ignore[arg-type]
    with pytest.raises(TypeError):
        hubble_distance_mpc(None)  # type: ignore[arg-type]
