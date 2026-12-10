"""Unit tests for cgs_client.bao_distances."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import bao_distances as bao
from cgs_client.bao_distances import (
    C_KMS,
    DEFAULT_H0_KMS_MPC,
    DEFAULT_N_EFF,
    DEFAULT_OMEGA_B_H2,
    DEFAULT_OMEGA_LAMBDA,
    DEFAULT_OMEGA_M,
    DEFAULT_OMEGA_M_H2,
    DEFAULT_OMEGA_NU_H2,
    DEFAULT_R_D_MPC,
    alcock_paczynski_f_ap,
    aubourg15_sound_horizon_rd_mpc,
    bao_dv_mpc,
    bao_observables,
    hubble_distance_dh_mpc,
)
from cgs_client.cosmology_utils import comoving_distance_mpc, hubble_kms_mpc

# ---------------------------------------------------------------------------
# Constants & module exports
# ---------------------------------------------------------------------------


def test_public_exports_complete() -> None:
    for name in bao.__all__:
        assert hasattr(bao, name), f"missing export {name}"


# ---------------------------------------------------------------------------
# hubble_distance_dh_mpc
# ---------------------------------------------------------------------------


def test_hubble_distance_zero_redshift_and_h0_scaling() -> None:
    dh0 = hubble_distance_dh_mpc(0.0)
    assert dh0 == pytest.approx(C_KMS / DEFAULT_H0_KMS_MPC, rel=1e-14)
    assert hubble_distance_dh_mpc(0) == pytest.approx(dh0, rel=1e-15)
    assert dh0 == pytest.approx(4430.86695, rel=1e-6)

    # D_H(z) scales strictly as 1 / H0
    dh_h70 = hubble_distance_dh_mpc(0.7, h0_kms_mpc=70.0)
    dh_h140 = hubble_distance_dh_mpc(0.7, h0_kms_mpc=140.0)
    assert dh_h70 / dh_h140 == pytest.approx(2.0, rel=1e-14)


def test_hubble_distance_monotonic_and_analytic_limits() -> None:
    redshifts = (0.0, 0.1, 0.5, 1.0, 2.33, 6.0, 10.0)
    dhs = [hubble_distance_dh_mpc(z) for z in redshifts]
    for prev, curr in zip(dhs, dhs[1:]):
        assert curr < prev

    # Exact consistency with cosmology_utils.hubble_kms_mpc
    for z in redshifts:
        expected = C_KMS / hubble_kms_mpc(
            z,
            h0=DEFAULT_H0_KMS_MPC,
            omega_m=DEFAULT_OMEGA_M,
            omega_lambda=DEFAULT_OMEGA_LAMBDA,
        )
        assert hubble_distance_dh_mpc(z) == pytest.approx(expected, rel=1e-14)

    # Einstein-de Sitter (Omega_m = 1, Omega_Lambda = 0): D_H(z) = (c/H0) (1+z)^(-3/2)
    for z in (0.0, 0.5, 2.0, 5.0):
        eds = hubble_distance_dh_mpc(z, h0_kms_mpc=70.0, omega_m=1.0, omega_lambda=0.0)
        assert eds == pytest.approx((C_KMS / 70.0) * math.pow(1.0 + z, -1.5), rel=1e-14)

    # de Sitter (Omega_m = 0, Omega_Lambda = 1): D_H(z) = c / H0 = const
    for z in (0.0, 0.5, 2.0, 10.0):
        ds = hubble_distance_dh_mpc(z, h0_kms_mpc=70.0, omega_m=0.0, omega_lambda=1.0)
        assert ds == pytest.approx(C_KMS / 70.0, rel=1e-14)


# ---------------------------------------------------------------------------
# bao_dv_mpc
# ---------------------------------------------------------------------------


def test_bao_dv_zero_and_exact_cubic_identity() -> None:
    assert bao_dv_mpc(0.0) == 0.0
    assert bao_dv_mpc(0) == 0.0

    for z in (0.01, 0.1, 0.295, 0.51, 0.706, 0.93, 1.317, 2.33, 5.0, 10.0):
        dv = bao_dv_mpc(z)
        dm = comoving_distance_mpc(
            z,
            h0=DEFAULT_H0_KMS_MPC,
            omega_m=DEFAULT_OMEGA_M,
            omega_lambda=DEFAULT_OMEGA_LAMBDA,
        )
        dh = hubble_distance_dh_mpc(z)
        assert math.pow(dv, 3.0) == pytest.approx(z * dm * dm * dh, rel=1e-13)


def test_bao_dv_low_z_and_analytic_limits() -> None:
    # Low-z limit: D_V(z) ~= (c / H0) * z
    z_small = 1.0e-4
    dv_small = bao_dv_mpc(z_small)
    assert dv_small == pytest.approx((C_KMS / DEFAULT_H0_KMS_MPC) * z_small, rel=1e-3)

    # de Sitter (Omega_m = 0, Omega_Lambda = 1): D_M = (c/H0) z, D_H = c/H0 => D_V = (c/H0) z
    for z in (0.2, 1.0, 3.0):
        dv_ds = bao_dv_mpc(z, h0_kms_mpc=70.0, omega_m=0.0, omega_lambda=1.0)
        assert dv_ds == pytest.approx((C_KMS / 70.0) * z, rel=1e-14)

    # Einstein-de Sitter (Omega_m = 1, Omega_Lambda = 0)
    for z in (0.5, 2.0):
        dm_eds = (2.0 * C_KMS / 70.0) * (1.0 - 1.0 / math.sqrt(1.0 + z))
        dh_eds = (C_KMS / 70.0) * math.pow(1.0 + z, -1.5)
        expected = math.pow(z * dm_eds * dm_eds * dh_eds, 1.0 / 3.0)
        assert bao_dv_mpc(z, h0_kms_mpc=70.0, omega_m=1.0, omega_lambda=0.0) == pytest.approx(
            expected, rel=1e-13
        )

    # H0 scaling: D_V proportional to 1 / H0
    assert bao_dv_mpc(1.0, h0_kms_mpc=60.0) / bao_dv_mpc(1.0, h0_kms_mpc=120.0) == pytest.approx(
        2.0, rel=1e-14
    )


# ---------------------------------------------------------------------------
# alcock_paczynski_f_ap
# ---------------------------------------------------------------------------


def test_alcock_paczynski_f_ap_identities_monotonicity_and_limits() -> None:
    assert alcock_paczynski_f_ap(0.0) == 0.0
    assert alcock_paczynski_f_ap(0) == 0.0

    # Low-z limit: F_AP(z) ~= z
    for z_small in (1.0e-5, 1.0e-4, 1.0e-3):
        fap_small = alcock_paczynski_f_ap(z_small)
        assert fap_small / z_small == pytest.approx(1.0, rel=2.0e-3)

    # Strictly increasing with redshift and exact F_AP(z) = D_M(z) / D_H(z)
    redshifts = (0.0, 0.1, 0.295, 0.51, 0.706, 0.93, 1.317, 2.33, 5.0)
    faps = [alcock_paczynski_f_ap(z) for z in redshifts]
    for prev, curr in zip(faps, faps[1:]):
        assert curr > prev

    for z, fap in zip(redshifts, faps):
        dm = comoving_distance_mpc(
            z,
            h0=DEFAULT_H0_KMS_MPC,
            omega_m=DEFAULT_OMEGA_M,
            omega_lambda=DEFAULT_OMEGA_LAMBDA,
        )
        dh = hubble_distance_dh_mpc(z)
        assert fap == pytest.approx(dm / dh, rel=1e-14)

    # H0 independence
    assert alcock_paczynski_f_ap(1.0, h0_kms_mpc=60.0) == pytest.approx(
        alcock_paczynski_f_ap(1.0, h0_kms_mpc=80.0), rel=1e-15
    )

    # Analytic de Sitter: F_AP(z) = z identically
    for z in (0.1, 1.0, 4.0):
        assert alcock_paczynski_f_ap(z, omega_m=0.0, omega_lambda=1.0) == pytest.approx(z, rel=1e-14)

    # Analytic Einstein-de Sitter: F_AP(z) = 2 (1+z) (sqrt(1+z) - 1)
    for z in (0.25, 1.0, 3.0):
        expected = 2.0 * (1.0 + z) * (math.sqrt(1.0 + z) - 1.0)
        assert alcock_paczynski_f_ap(z, omega_m=1.0, omega_lambda=0.0) == pytest.approx(
            expected, rel=1e-13
        )


# ---------------------------------------------------------------------------
# aubourg15_sound_horizon_rd_mpc
# ---------------------------------------------------------------------------


def test_aubourg15_sound_horizon_planck18_and_scalings() -> None:
    rd_p18 = aubourg15_sound_horizon_rd_mpc()
    # Planck 2018 benchmark: r_d ~= 147.09 +/- 0.26 Mpc (Aubourg+15 gives ~147.18 Mpc)
    assert 147.0 < rd_p18 < 147.8
    assert rd_p18 == pytest.approx(147.1822, rel=1e-4)

    # Exact Eq. (16) reproduction at default N_eff = 3.046
    assert DEFAULT_N_EFF == pytest.approx(3.046, rel=1e-15)
    ocb_h2 = DEFAULT_OMEGA_M_H2 - DEFAULT_OMEGA_NU_H2
    expected_eq16 = (
        55.154
        * math.exp(-72.3 * math.pow(DEFAULT_OMEGA_NU_H2 + 0.0006, 2.0))
        / (math.pow(ocb_h2, 0.25351) * math.pow(DEFAULT_OMEGA_B_H2, 0.12807))
    )
    assert rd_p18 == pytest.approx(expected_eq16, rel=1e-14)

    # Exact power-law scaling with omega_b_h2
    rd_ob_hi = aubourg15_sound_horizon_rd_mpc(omega_b_h2=1.1 * DEFAULT_OMEGA_B_H2)
    assert rd_ob_hi / rd_p18 == pytest.approx(math.pow(1.1, -0.12807), rel=1e-14)

    # Monotonic decrease with higher matter density and N_eff
    assert aubourg15_sound_horizon_rd_mpc(omega_m_h2=0.15) < rd_p18
    assert aubourg15_sound_horizon_rd_mpc(omega_m_h2=0.13) > rd_p18
    assert aubourg15_sound_horizon_rd_mpc(n_eff=4.046) < rd_p18
    assert aubourg15_sound_horizon_rd_mpc(n_eff=2.0) > rd_p18
    assert aubourg15_sound_horizon_rd_mpc(n_eff=0.0) > rd_p18
    # Holding omega_cb_h2 fixed, larger omega_nu_h2 suppresses r_d via exp[-72.3 (omega_nu_h2 + 0.0006)^2]
    delta_nu = 0.005
    rd_heavy_nu = aubourg15_sound_horizon_rd_mpc(
        omega_m_h2=DEFAULT_OMEGA_M_H2 + delta_nu,
        omega_nu_h2=DEFAULT_OMEGA_NU_H2 + delta_nu,
    )
    assert rd_heavy_nu < rd_p18
    assert aubourg15_sound_horizon_rd_mpc(omega_nu_h2=0.0) == pytest.approx(147.0222, rel=1e-4)


# ---------------------------------------------------------------------------
# bao_observables
# ---------------------------------------------------------------------------


def test_bao_observables_dictionary_consistency_and_desi_benchmarks() -> None:
    obs0 = bao_observables(0.0)
    assert set(obs0.keys()) == {"dm_over_rd", "dh_over_rd", "dv_over_rd", "f_ap"}
    assert obs0["dm_over_rd"] == 0.0
    assert obs0["dv_over_rd"] == 0.0
    assert obs0["f_ap"] == 0.0
    assert obs0["dh_over_rd"] == pytest.approx((C_KMS / DEFAULT_H0_KMS_MPC) / DEFAULT_R_D_MPC, rel=1e-14)

    # DESI Year 1 effective redshifts under Planck 2018 fiducial flat Lambda-CDM
    desi_benchmarks = (
        (0.295, 8.252, 25.788, 8.031, 0.3200),
        (0.510, 13.461, 22.706, 12.802, 0.5928),
        (0.930, 21.879, 17.612, 19.866, 1.2423),
        (2.330, 39.157, 8.633, 31.360, 4.5359),
    )
    for z, exp_dm, exp_dh, exp_dv, exp_fap in desi_benchmarks:
        obs = bao_observables(z)
        assert set(obs.keys()) == {"dm_over_rd", "dh_over_rd", "dv_over_rd", "f_ap"}
        assert obs["dm_over_rd"] == pytest.approx(exp_dm, rel=1e-3)
        assert obs["dh_over_rd"] == pytest.approx(exp_dh, rel=1e-3)
        assert obs["dv_over_rd"] == pytest.approx(exp_dv, rel=1e-3)
        assert obs["f_ap"] == pytest.approx(exp_fap, rel=1e-3)

        # Exact internal algebraic identities
        assert obs["dm_over_rd"] / obs["dh_over_rd"] == pytest.approx(obs["f_ap"], rel=1e-14)
        assert math.pow(obs["dv_over_rd"], 3.0) == pytest.approx(
            z * obs["dm_over_rd"] * obs["dm_over_rd"] * obs["dh_over_rd"], rel=1e-13
        )
        # Exact consistency with standalone functions
        assert obs["dh_over_rd"] == pytest.approx(hubble_distance_dh_mpc(z) / DEFAULT_R_D_MPC, rel=1e-14)
        assert obs["dv_over_rd"] == pytest.approx(bao_dv_mpc(z) / DEFAULT_R_D_MPC, rel=1e-14)
        assert obs["f_ap"] == pytest.approx(alcock_paczynski_f_ap(z), rel=1e-14)

    # Custom r_d from Aubourg+15 scales distance ratios inversely, leaves f_ap unchanged
    rd_aubourg = aubourg15_sound_horizon_rd_mpc()
    obs_default = bao_observables(0.706)
    obs_aubourg = bao_observables(0.706, r_d_mpc=rd_aubourg)
    scale = DEFAULT_R_D_MPC / rd_aubourg
    assert obs_aubourg["dm_over_rd"] / obs_default["dm_over_rd"] == pytest.approx(scale, rel=1e-14)
    assert obs_aubourg["dh_over_rd"] / obs_default["dh_over_rd"] == pytest.approx(scale, rel=1e-14)
    assert obs_aubourg["dv_over_rd"] / obs_default["dv_over_rd"] == pytest.approx(scale, rel=1e-14)
    assert obs_aubourg["f_ap"] == pytest.approx(obs_default["f_ap"], rel=1e-15)


# ---------------------------------------------------------------------------
# Strict input validation guards
# ---------------------------------------------------------------------------


class _FakeBool:
    """Minimal stand-in with __name__ == 'bool_' to test numpy.bool_ rejection."""


_FakeBool.__name__ = "bool_"


@pytest.mark.parametrize(
    "bad_val",
    [True, False, _FakeBool(), float("nan"), float("inf"), float("-inf"), "0.5", None],
)
def test_rejects_booleans_non_finite_and_non_numeric(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        hubble_distance_dh_mpc(bad_val)
    with pytest.raises(ValueError):
        hubble_distance_dh_mpc(0.5, h0_kms_mpc=bad_val)
    with pytest.raises(ValueError):
        hubble_distance_dh_mpc(0.5, omega_m=bad_val)
    with pytest.raises(ValueError):
        hubble_distance_dh_mpc(0.5, omega_lambda=bad_val)

    with pytest.raises(ValueError):
        bao_dv_mpc(bad_val)
    with pytest.raises(ValueError):
        alcock_paczynski_f_ap(bad_val)

    with pytest.raises(ValueError):
        aubourg15_sound_horizon_rd_mpc(omega_m_h2=bad_val)
    with pytest.raises(ValueError):
        aubourg15_sound_horizon_rd_mpc(omega_b_h2=bad_val)
    with pytest.raises(ValueError):
        aubourg15_sound_horizon_rd_mpc(n_eff=bad_val)
    with pytest.raises(ValueError):
        aubourg15_sound_horizon_rd_mpc(omega_nu_h2=bad_val)

    with pytest.raises(ValueError):
        bao_observables(bad_val)
    with pytest.raises(ValueError):
        bao_observables(0.5, r_d_mpc=bad_val)


def test_domain_and_sign_guards() -> None:
    # Negative redshift
    for fn in (hubble_distance_dh_mpc, bao_dv_mpc, alcock_paczynski_f_ap, bao_observables):
        with pytest.raises(ValueError, match="non-negative"):
            fn(-0.01)

    # Non-positive H0
    for bad_h0 in (0.0, -67.66):
        with pytest.raises(ValueError, match="strictly positive"):
            hubble_distance_dh_mpc(0.5, h0_kms_mpc=bad_h0)
        with pytest.raises(ValueError, match="strictly positive"):
            bao_dv_mpc(0.5, h0_kms_mpc=bad_h0)
        with pytest.raises(ValueError, match="strictly positive"):
            alcock_paczynski_f_ap(0.5, h0_kms_mpc=bad_h0)
        with pytest.raises(ValueError, match="strictly positive"):
            bao_observables(0.5, h0_kms_mpc=bad_h0)

    # Non-positive r_d_mpc
    for bad_rd in (0.0, -147.09):
        with pytest.raises(ValueError, match="strictly positive"):
            bao_observables(0.5, r_d_mpc=bad_rd)

    # Negative density parameters or non-flat cosmology
    with pytest.raises(ValueError, match="non-negative"):
        hubble_distance_dh_mpc(0.5, omega_m=-0.1, omega_lambda=1.1)
    with pytest.raises(ValueError, match="non-negative"):
        hubble_distance_dh_mpc(0.5, omega_m=1.1, omega_lambda=-0.1)
    with pytest.raises(ValueError, match="flat Lambda-CDM"):
        hubble_distance_dh_mpc(0.5, omega_m=0.3, omega_lambda=0.5)
    with pytest.raises(ValueError, match="flat Lambda-CDM"):
        bao_dv_mpc(0.5, omega_m=0.3, omega_lambda=0.8)
    with pytest.raises(ValueError, match="flat Lambda-CDM"):
        alcock_paczynski_f_ap(0.5, omega_m=0.4, omega_lambda=0.4)
    with pytest.raises(ValueError, match="flat Lambda-CDM"):
        bao_observables(0.5, omega_m=0.4, omega_lambda=0.4)

    # aubourg15_sound_horizon_rd_mpc domain guards
    with pytest.raises(ValueError, match="strictly positive"):
        aubourg15_sound_horizon_rd_mpc(omega_m_h2=0.0)
    with pytest.raises(ValueError, match="strictly positive"):
        aubourg15_sound_horizon_rd_mpc(omega_m_h2=-0.14)
    with pytest.raises(ValueError, match="strictly positive"):
        aubourg15_sound_horizon_rd_mpc(omega_b_h2=0.0)
    with pytest.raises(ValueError, match="strictly positive"):
        aubourg15_sound_horizon_rd_mpc(omega_b_h2=-0.02)
    with pytest.raises(ValueError, match="non-negative"):
        aubourg15_sound_horizon_rd_mpc(n_eff=-0.1)
    with pytest.raises(ValueError, match="non-negative"):
        aubourg15_sound_horizon_rd_mpc(omega_nu_h2=-0.001)
    with pytest.raises(ValueError, match="must not exceed omega_m_h2"):
        aubourg15_sound_horizon_rd_mpc(omega_m_h2=0.02, omega_b_h2=0.025)
    with pytest.raises(ValueError, match="must not exceed omega_m_h2"):
        aubourg15_sound_horizon_rd_mpc(omega_m_h2=0.03, omega_b_h2=0.025, omega_nu_h2=0.01)
