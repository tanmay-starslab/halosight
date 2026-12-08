"""Unit tests for ``cgs_client.xray_clusters``."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client import xray_clusters as xc

# ---------------------------------------------------------------------------
# ez_flat_lcdm
# ---------------------------------------------------------------------------


class TestEzFlatLcdm:
    def test_exact_unity_at_z_zero_flat(self) -> None:
        assert xc.ez_flat_lcdm(0.0) == 1.0
        assert xc.ez_flat_lcdm(0.0, omega_m=0.3111, omega_lambda=0.6889) == 1.0

    def test_known_redshift_values(self) -> None:
        # At z=1, omega_m=0.30, omega_lambda=0.70: sqrt(0.3*8 + 0.7) = sqrt(3.1)
        expected = math.sqrt(0.30 * 8.0 + 0.70)
        assert xc.ez_flat_lcdm(1.0) == pytest.approx(expected, rel=1e-14)

    def test_einstein_de_sitter_limit(self) -> None:
        z = 2.5
        expected = (1.0 + z) ** 1.5
        assert xc.ez_flat_lcdm(
            z, omega_m=1.0, omega_lambda=0.0
        ) == pytest.approx(expected, rel=1e-14)

    def test_de_sitter_limit(self) -> None:
        assert xc.ez_flat_lcdm(3.0, omega_m=0.0, omega_lambda=1.0) == 1.0

    def test_monotonic_increasing_with_redshift(self) -> None:
        redshifts = [0.0, 0.2, 0.5, 1.0, 2.0, 5.0]
        values = [xc.ez_flat_lcdm(z) for z in redshifts]
        assert all(a < b for a, b in zip(values, values[1:]))

    @pytest.mark.parametrize(
        "bad_z",
        [-0.01, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "0.5"],
    )
    def test_rejects_invalid_redshift(self, bad_z: Any) -> None:
        with pytest.raises(ValueError):
            xc.ez_flat_lcdm(bad_z)

    def test_rejects_invalid_omegas(self) -> None:
        with pytest.raises(ValueError):
            xc.ez_flat_lcdm(0.5, omega_m=-0.1, omega_lambda=1.1)
        with pytest.raises(ValueError):
            xc.ez_flat_lcdm(0.5, omega_m=0.3, omega_lambda=-0.1)
        with pytest.raises(ValueError):
            xc.ez_flat_lcdm(0.5, omega_m=0.0, omega_lambda=0.0)
        with pytest.raises(ValueError):
            xc.ez_flat_lcdm(0.5, omega_m=True, omega_lambda=0.7)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# vikhlinin09_m500_from_tx_msun
# ---------------------------------------------------------------------------


class TestVikhlinin09M500FromTx:
    def test_pivot_value_at_5_kev_z0_h072(self) -> None:
        m500 = xc.vikhlinin09_m500_from_tx_msun(5.0, redshift=0.0, h=0.72)
        expected = 3.02e14 / 0.72
        assert m500 == pytest.approx(expected, rel=1e-14)
        assert m500 == pytest.approx(4.194e14, rel=1e-3)

    def test_power_law_slope_alpha_153(self) -> None:
        m_low = xc.vikhlinin09_m500_from_tx_msun(2.5)
        m_high = xc.vikhlinin09_m500_from_tx_msun(5.0)
        assert m_high / m_low == pytest.approx(2.0**1.53, rel=1e-13)

    def test_h_and_redshift_evolution(self) -> None:
        m_z0 = xc.vikhlinin09_m500_from_tx_msun(6.0, redshift=0.0, h=0.70)
        m_z1 = xc.vikhlinin09_m500_from_tx_msun(6.0, redshift=1.0, h=0.70)
        ez1 = xc.ez_flat_lcdm(1.0, omega_m=0.30, omega_lambda=0.70)
        assert m_z1 / m_z0 == pytest.approx(1.0 / ez1, rel=1e-14)

        m_h1 = xc.vikhlinin09_m500_from_tx_msun(6.0, redshift=0.0, h=1.0)
        assert m_z0 / m_h1 == pytest.approx(1.0 / 0.70, rel=1e-14)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"tx_kev": 0.0},
            {"tx_kev": -5.0},
            {"tx_kev": float("nan")},
            {"tx_kev": float("inf")},
            {"tx_kev": True},
            {"tx_kev": 5.0, "redshift": -0.1},
            {"tx_kev": 5.0, "redshift": False},
            {"tx_kev": 5.0, "h": 0.0},
            {"tx_kev": 5.0, "h": -0.7},
            {"tx_kev": 5.0, "omega_m": 0.0},
            {"tx_kev": 5.0, "omega_m": 1.2},
        ],
    )
    def test_rejects_invalid_inputs(self, kwargs: dict[str, Any]) -> None:
        with pytest.raises(ValueError):
            xc.vikhlinin09_m500_from_tx_msun(**kwargs)


# ---------------------------------------------------------------------------
# vikhlinin09_m500_from_yx_msun
# ---------------------------------------------------------------------------


class TestVikhlinin09M500FromYx:
    def test_pivot_value_at_3e14_z0_h072(self) -> None:
        m500 = xc.vikhlinin09_m500_from_yx_msun(3.0e14, redshift=0.0, h=0.72)
        expected = 5.77e14 * math.sqrt(0.72)
        assert m500 == pytest.approx(expected, rel=1e-14)
        assert m500 == pytest.approx(4.896e14, rel=1e-3)

    def test_power_law_slope_alpha_057(self) -> None:
        m1 = xc.vikhlinin09_m500_from_yx_msun(1.5e14)
        m2 = xc.vikhlinin09_m500_from_yx_msun(3.0e14)
        assert m2 / m1 == pytest.approx(2.0**0.57, rel=1e-13)

    def test_redshift_and_h_scaling(self) -> None:
        m_z0 = xc.vikhlinin09_m500_from_yx_msun(4.0e14, redshift=0.0, h=0.72)
        m_z1 = xc.vikhlinin09_m500_from_yx_msun(4.0e14, redshift=1.0, h=0.72)
        ez1 = xc.ez_flat_lcdm(1.0, omega_m=0.30, omega_lambda=0.70)
        assert m_z1 / m_z0 == pytest.approx(ez1 ** (-0.4), rel=1e-14)

        m_h1 = xc.vikhlinin09_m500_from_yx_msun(4.0e14, redshift=0.0, h=1.0)
        assert m_z0 / m_h1 == pytest.approx(math.sqrt(0.72), rel=1e-14)

    def test_tx_and_yx_mass_estimators_physically_consistent(self) -> None:
        # For a 5 keV cluster with typical f_gas ~ 0.12 at z=0, h=0.72,
        # M500(T_X) and M500(Y_X) should agree to within ~10%.
        tx = 5.0
        m_tx = xc.vikhlinin09_m500_from_tx_msun(tx, redshift=0.0, h=0.72)
        yx = xc.kravtsov06_yx_msun_kev(0.12 * m_tx, tx)
        m_yx = xc.vikhlinin09_m500_from_yx_msun(yx, redshift=0.0, h=0.72)
        assert m_yx == pytest.approx(m_tx, rel=0.10)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"yx_msun_kev": 0.0},
            {"yx_msun_kev": -1e14},
            {"yx_msun_kev": float("nan")},
            {"yx_msun_kev": True},
            {"yx_msun_kev": 3e14, "redshift": -0.5},
            {"yx_msun_kev": 3e14, "h": 0.0},
            {"yx_msun_kev": 3e14, "omega_m": 1.5},
        ],
    )
    def test_rejects_invalid_inputs(self, kwargs: dict[str, Any]) -> None:
        with pytest.raises(ValueError):
            xc.vikhlinin09_m500_from_yx_msun(**kwargs)


# ---------------------------------------------------------------------------
# kravtsov06_yx_msun_kev
# ---------------------------------------------------------------------------


class TestKravtsov06Yx:
    def test_exact_product(self) -> None:
        assert xc.kravtsov06_yx_msun_kev(5.0e13, 6.0) == pytest.approx(
            3.0e14, rel=1e-15
        )

    @pytest.mark.parametrize(
        ("m_gas", "tx"),
        [
            (0.0, 5.0),
            (-1e13, 5.0),
            (1e13, 0.0),
            (1e13, -2.0),
            (float("inf"), 5.0),
            (1e13, float("nan")),
            (True, 5.0),
            (1e13, False),
        ],
    )
    def test_rejects_invalid_inputs(self, m_gas: Any, tx: Any) -> None:
        with pytest.raises(ValueError):
            xc.kravtsov06_yx_msun_kev(m_gas, tx)


# ---------------------------------------------------------------------------
# hydrostatic_beta_model_mass_msun
# ---------------------------------------------------------------------------


class TestHydrostaticBetaModelMass:
    def test_canonical_coma_like_cluster(self) -> None:
        m = xc.hydrostatic_beta_model_mass_msun(
            r_kpc=1000.0,
            temp_kev=8.0,
            r_core_kpc=250.0,
            beta=0.67,
            mu=0.59,
        )
        # Direct analytic reference
        x = 1000.0 / 250.0
        expected = (
            (3.0 * 0.67 * (8.0 * xc.KEV_ERG) * (1000.0 * xc.KPC_CM))
            / (0.59 * xc.MP_G * xc.GM_SUN_CGS)
            * (x * x / (1.0 + x * x))
        )
        assert m == pytest.approx(expected, rel=1e-14)
        # Physical sanity: ~5.7e14 M_sun
        assert 5.0e14 < m < 6.5e14

    def test_small_radius_cubic_asymptote(self) -> None:
        # For r << r_c, M(<r) proportional to r^3 => M(2r) / M(r) -> 8
        r_c = 500.0
        m1 = xc.hydrostatic_beta_model_mass_msun(0.5, 5.0, r_c)
        m2 = xc.hydrostatic_beta_model_mass_msun(1.0, 5.0, r_c)
        assert m2 / m1 == pytest.approx(8.0, rel=1e-5)

    def test_large_radius_linear_asymptote(self) -> None:
        # For r >> r_c, M(<r) proportional to r => M(2r) / M(r) -> 2
        r_c = 100.0
        m1 = xc.hydrostatic_beta_model_mass_msun(1.0e5, 5.0, r_c)
        m2 = xc.hydrostatic_beta_model_mass_msun(2.0e5, 5.0, r_c)
        assert m2 / m1 == pytest.approx(2.0, rel=1e-5)

    def test_at_core_radius_profile_factor_is_half(self) -> None:
        r_c = 200.0
        m_rc = xc.hydrostatic_beta_model_mass_msun(r_c, 5.0, r_c)
        m_iso = (3.0 * 0.67 * 5.0 * xc.KEV_ERG * r_c * xc.KPC_CM) / (
            0.59 * xc.MP_G * xc.GM_SUN_CGS
        )
        assert m_rc == pytest.approx(0.5 * m_iso, rel=1e-14)

    def test_overflow_safe_for_extreme_r_over_rc(self) -> None:
        # r / r_c = 1e200 would overflow (r/r_c)^2 if computed naively
        m = xc.hydrostatic_beta_model_mass_msun(1.0e100, 5.0, 1.0e-100)
        assert math.isfinite(m)
        assert m > 0.0

    def test_parameter_scalings(self) -> None:
        m_base = xc.hydrostatic_beta_model_mass_msun(
            500.0, 4.0, 150.0, beta=0.67, mu=0.59
        )
        assert xc.hydrostatic_beta_model_mass_msun(
            500.0, 8.0, 150.0, beta=0.67, mu=0.59
        ) == pytest.approx(2.0 * m_base, rel=1e-14)
        assert xc.hydrostatic_beta_model_mass_msun(
            500.0, 4.0, 150.0, beta=1.34, mu=0.59
        ) == pytest.approx(2.0 * m_base, rel=1e-14)
        assert xc.hydrostatic_beta_model_mass_msun(
            500.0, 4.0, 150.0, beta=0.67, mu=1.18
        ) == pytest.approx(0.5 * m_base, rel=1e-14)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"r_kpc": 0.0, "temp_kev": 5.0, "r_core_kpc": 200.0},
            {"r_kpc": -10.0, "temp_kev": 5.0, "r_core_kpc": 200.0},
            {"r_kpc": 500.0, "temp_kev": 0.0, "r_core_kpc": 200.0},
            {"r_kpc": 500.0, "temp_kev": 5.0, "r_core_kpc": -200.0},
            {"r_kpc": 500.0, "temp_kev": 5.0, "r_core_kpc": 200.0, "beta": 0.0},
            {"r_kpc": 500.0, "temp_kev": 5.0, "r_core_kpc": 200.0, "mu": -0.59},
            {"r_kpc": True, "temp_kev": 5.0, "r_core_kpc": 200.0},
            {"r_kpc": 500.0, "temp_kev": float("nan"), "r_core_kpc": 200.0},
        ],
    )
    def test_rejects_invalid_inputs(self, kwargs: dict[str, Any]) -> None:
        with pytest.raises(ValueError):
            xc.hydrostatic_beta_model_mass_msun(**kwargs)


# ---------------------------------------------------------------------------
# pratt09_lx_from_tx_erg_s
# ---------------------------------------------------------------------------


class TestPratt09LxFromTx:
    def test_pivot_value_at_5_kev_z0(self) -> None:
        assert xc.pratt09_lx_from_tx_erg_s(5.0, redshift=0.0) == pytest.approx(
            6.07e44, rel=1e-15
        )

    def test_power_law_slope_270(self) -> None:
        lx_low = xc.pratt09_lx_from_tx_erg_s(2.5)
        lx_high = xc.pratt09_lx_from_tx_erg_s(5.0)
        assert lx_high / lx_low == pytest.approx(2.0**2.70, rel=1e-13)

    def test_redshift_evolution_linear_in_ez(self) -> None:
        lx0 = xc.pratt09_lx_from_tx_erg_s(6.0, redshift=0.0)
        lx1 = xc.pratt09_lx_from_tx_erg_s(6.0, redshift=1.0)
        ez1 = xc.ez_flat_lcdm(1.0)
        assert lx1 / lx0 == pytest.approx(ez1, rel=1e-14)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"tx_kev": 0.0},
            {"tx_kev": -3.0},
            {"tx_kev": float("inf")},
            {"tx_kev": True},
            {"tx_kev": 5.0, "redshift": -0.2},
            {"tx_kev": 5.0, "omega_m": 0.0},
            {"tx_kev": 5.0, "omega_m": 1.1},
        ],
    )
    def test_rejects_invalid_inputs(self, kwargs: dict[str, Any]) -> None:
        with pytest.raises(ValueError):
            xc.pratt09_lx_from_tx_erg_s(**kwargs)


# ---------------------------------------------------------------------------
# sz_y_from_yx_mpc2
# ---------------------------------------------------------------------------


class TestSzYFromYx:
    def test_default_arnaud10_calibration(self) -> None:
        yx = 3.0e14
        expected = 0.924 * 1.416e-19 * yx
        assert xc.sz_y_from_yx_mpc2(yx) == pytest.approx(expected, rel=1e-14)
        # Order of magnitude ~ 3.9e-5 Mpc^2 for a massive cluster
        assert 3.0e-5 < xc.sz_y_from_yx_mpc2(yx) < 5.0e-5

    def test_custom_calibration_parameters(self) -> None:
        yx = 2.0e14
        val = xc.sz_y_from_yx_mpc2(yx, c_xsz=1.5e-19, y_ratio=1.0)
        assert val == pytest.approx(3.0e-5, rel=1e-14)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"yx_msun_kev": 0.0},
            {"yx_msun_kev": -1e14},
            {"yx_msun_kev": float("nan")},
            {"yx_msun_kev": False},
            {"yx_msun_kev": 3e14, "c_xsz": 0.0},
            {"yx_msun_kev": 3e14, "y_ratio": -0.9},
        ],
    )
    def test_rejects_invalid_inputs(self, kwargs: dict[str, Any]) -> None:
        with pytest.raises(ValueError):
            xc.sz_y_from_yx_mpc2(**kwargs)


# ---------------------------------------------------------------------------
# Frozen dataclasses & summary helper
# ---------------------------------------------------------------------------


class TestDataclassesAndSummary:
    def test_cluster_cosmology_frozen_and_ez(self) -> None:
        cosmo = xc.ClusterCosmology(h=0.70, omega_m=0.30, omega_lambda=0.70)
        assert cosmo.ez(0.0) == 1.0
        assert cosmo.ez(1.0) == pytest.approx(xc.ez_flat_lcdm(1.0), rel=1e-15)
        with pytest.raises(dataclasses.FrozenInstanceError):
            cosmo.h = 0.67  # type: ignore[misc]

    def test_cluster_cosmology_validation(self) -> None:
        with pytest.raises(ValueError):
            xc.ClusterCosmology(h=0.0)
        with pytest.raises(ValueError):
            xc.ClusterCosmology(omega_m=0.0, omega_lambda=0.0)
        with pytest.raises(ValueError):
            xc.ClusterCosmology(omega_m=-0.2, omega_lambda=1.2)

    def test_beta_model_profile_frozen_and_mass(self) -> None:
        prof = xc.BetaModelProfile(temp_kev=6.0, r_core_kpc=200.0, beta=0.70, mu=0.60)
        assert prof.mass_msun(800.0) == pytest.approx(
            xc.hydrostatic_beta_model_mass_msun(800.0, 6.0, 200.0, beta=0.70, mu=0.60),
            rel=1e-15,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            prof.beta = 0.8  # type: ignore[misc]

    def test_beta_model_profile_validation(self) -> None:
        with pytest.raises(ValueError):
            xc.BetaModelProfile(temp_kev=-1.0, r_core_kpc=200.0)
        with pytest.raises(ValueError):
            xc.BetaModelProfile(temp_kev=5.0, r_core_kpc=0.0)
        with pytest.raises(ValueError):
            xc.BetaModelProfile(temp_kev=5.0, r_core_kpc=200.0, beta=False)  # type: ignore[arg-type]

    def test_summarize_cluster_xray_consistency(self) -> None:
        summary = xc.summarize_cluster_xray(
            tx_kev=5.0,
            m_gas_msun=5.0e13,
            redshift=0.3,
            h=0.72,
            omega_m=0.30,
        )
        assert isinstance(summary, xc.ClusterXRaySummary)
        assert summary.ez == pytest.approx(xc.ez_flat_lcdm(0.3), rel=1e-15)
        assert summary.yx_msun_kev == pytest.approx(
            xc.kravtsov06_yx_msun_kev(5.0e13, 5.0), rel=1e-15
        )
        assert summary.m500_from_tx_msun == pytest.approx(
            xc.vikhlinin09_m500_from_tx_msun(5.0, redshift=0.3, h=0.72, omega_m=0.30),
            rel=1e-15,
        )
        assert summary.m500_from_yx_msun == pytest.approx(
            xc.vikhlinin09_m500_from_yx_msun(
                summary.yx_msun_kev, redshift=0.3, h=0.72, omega_m=0.30
            ),
            rel=1e-15,
        )
        assert summary.lx_bol_erg_s == pytest.approx(
            xc.pratt09_lx_from_tx_erg_s(5.0, redshift=0.3, omega_m=0.30),
            rel=1e-15,
        )
        assert summary.y_sz_da2_mpc2 == pytest.approx(
            xc.sz_y_from_yx_mpc2(summary.yx_msun_kev), rel=1e-15
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.tx_kev = 6.0  # type: ignore[misc]

    def test_all_exports_accessible(self) -> None:
        for name in xc.__all__:
            assert hasattr(xc, name), f"Missing export {name}"
