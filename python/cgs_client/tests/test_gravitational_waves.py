"""Unit tests for pure-Python Peters (1964) quadrupole gravitational-wave utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import gravitational_waves, units
from cgs_client.gravitational_waves import (
    AU_CM,
    C_CM_S,
    G_CGS,
    GM_SUN_CGS,
    GYR_S,
    ISCO_GW_FREQ_1MSUN_HZ,
    MPC_CM,
    PC_CM,
    SOLAR_GRAVITATIONAL_RADIUS_CM,
    chirp_mass_msun,
    gw_characteristic_strain_h0,
    isco_gw_frequency_hz,
    peters_coalescence_time_gyr,
    peters_gw_luminosity_erg_s,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & module API consistency
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_units_module(self) -> None:
        assert C_CM_S == units.C_CM_S
        assert G_CGS == units.G_CGS
        assert GM_SUN_CGS == pytest.approx(units.G_CGS * units.MSUN_G, rel=1e-15)
        assert AU_CM == units.AU_CM
        assert PC_CM == pytest.approx(units.PC_CM, rel=1e-15)
        assert MPC_CM == pytest.approx(units.MPC_CM, rel=1e-15)
        assert GYR_S == units.GYR_S
        assert SOLAR_GRAVITATIONAL_RADIUS_CM == pytest.approx(1.476_625_038e5, rel=1e-8)
        assert ISCO_GW_FREQ_1MSUN_HZ == pytest.approx(4397.185, rel=1e-5)

    def test_all_exports_exist(self) -> None:
        for name in gravitational_waves.__all__:
            assert hasattr(gravitational_waves, name)


# ---------------------------------------------------------------------------
# Chirp mass
# ---------------------------------------------------------------------------


class TestChirpMass:
    def test_gw170817_bns_benchmark(self) -> None:
        # GW170817-like 1.4 + 1.4 Msun BNS => M_c = 2^(-1/5) * 1.4 ~ 1.21877 Msun (~1.219 Msun)
        mc = chirp_mass_msun(1.4, 1.4)
        assert isinstance(mc, float)
        assert mc == pytest.approx(math.pow(2.0, -0.2) * 1.4, rel=1e-15)
        assert mc == pytest.approx(1.219, rel=1e-3)

    def test_gw150914_bbh_benchmark(self) -> None:
        # GW150914: 36 + 29 Msun BBH => M_c ~ 28.0956 Msun (~28.1 Msun)
        mc = chirp_mass_msun(36.0, 29.0)
        expected = math.pow(36.0 * 29.0, 3.0 / 5.0) / math.pow(65.0, 1.0 / 5.0)
        assert mc == pytest.approx(expected, rel=1e-15)
        assert mc == pytest.approx(28.1, rel=1e-3)

    def test_equal_mass_identity(self) -> None:
        factor = math.pow(2.0, -1.0 / 5.0)
        assert factor == pytest.approx(0.870_550_563_296_124_1, rel=1e-15)
        for m in (0.5, 1.4, 10.0, 30.0, 1.0e8):
            assert chirp_mass_msun(m, m) == pytest.approx(factor * m, rel=1e-15)

    def test_exact_symmetry_and_linear_scaling(self) -> None:
        assert chirp_mass_msun(36.0, 29.0) == chirp_mass_msun(29.0, 36.0)
        assert chirp_mass_msun(1.4, 10.0) == chirp_mass_msun(10.0, 1.4)

        mc0 = chirp_mass_msun(12, 8)
        assert isinstance(mc0, float)
        assert chirp_mass_msun(120.0, 80.0) == pytest.approx(10.0 * mc0, rel=1e-15)

    def test_extreme_smbh_no_overflow(self) -> None:
        mc = chirp_mass_msun(1.0e10, 5.0e9)
        assert math.isfinite(mc)
        assert mc == pytest.approx(chirp_mass_msun(10.0, 5.0) * 1.0e9, rel=1e-14)


# ---------------------------------------------------------------------------
# Schwarzschild ISCO quadrupole GW frequency
# ---------------------------------------------------------------------------


class TestIscoGwFrequency:
    def test_one_msun_and_gw170817_gw150914(self) -> None:
        # 1 Msun at z = 0 => ~4397 Hz
        f1 = isco_gw_frequency_hz(1.0)
        assert isinstance(f1, float)
        assert f1 == pytest.approx(4397.185, rel=1e-5)

        # GW170817 (M_tot = 2.8 Msun, z = 0) => ~1570 Hz
        f_bns = isco_gw_frequency_hz(2.8)
        assert f_bns == pytest.approx(1570.423, rel=1e-4)
        assert f_bns == pytest.approx(1570.0, rel=1e-3)

        # GW150914 (M_tot = 65 Msun, z = 0.09) => ~62.06 Hz observer frame
        f_bbh_rest = isco_gw_frequency_hz(65.0)
        f_bbh_obs = isco_gw_frequency_hz(65.0, redshift=0.09)
        assert f_bbh_rest == pytest.approx(67.649, rel=1e-4)
        assert f_bbh_obs == pytest.approx(f_bbh_rest / 1.09, rel=1e-15)

    def test_mass_and_redshift_scaling(self) -> None:
        f0 = isco_gw_frequency_hz(10, redshift=0)
        assert isinstance(f0, float)
        assert isco_gw_frequency_hz(20.0, redshift=0.0) == pytest.approx(0.5 * f0, rel=1e-15)
        assert isco_gw_frequency_hz(10.0, redshift=1.0) == pytest.approx(0.5 * f0, rel=1e-15)
        assert isco_gw_frequency_hz(10.0, redshift=3.0) == pytest.approx(0.25 * f0, rel=1e-15)


# ---------------------------------------------------------------------------
# Peters (1964) circular coalescence timescale
# ---------------------------------------------------------------------------


class TestPetersCoalescenceTime:
    def test_direct_cgs_formula_and_bns_benchmark(self) -> None:
        m1_msun = 1.4
        m2_msun = 1.4
        a0_au = 0.01  # ~2.15 R_sun

        m1_g = m1_msun * units.MSUN_G
        m2_g = m2_msun * units.MSUN_G
        a0_cm = a0_au * units.AU_CM
        expected_s = (
            (5.0 / 256.0)
            * math.pow(units.C_CM_S, 5.0)
            * math.pow(a0_cm, 4.0)
            / (math.pow(units.G_CGS, 3.0) * m1_g * m2_g * (m1_g + m2_g))
        )
        expected_gyr = expected_s / units.GYR_S

        tau = peters_coalescence_time_gyr(m1_msun, m2_msun, a0_au)
        assert isinstance(tau, float)
        assert tau == pytest.approx(expected_gyr, rel=1e-13)
        assert tau == pytest.approx(0.58517, rel=1e-4)

    def test_separation_a0_fourth_power_and_mass_scaling(self) -> None:
        t0 = peters_coalescence_time_gyr(10.0, 15.0, 0.1)
        # tau_gw proportional to a0^4: 2x separation => 16x merger time
        assert peters_coalescence_time_gyr(10.0, 15.0, 0.2) == pytest.approx(16.0 * t0, rel=1e-14)
        assert peters_coalescence_time_gyr(10.0, 15.0, 0.05) == pytest.approx(
            t0 / 16.0, rel=1e-14
        )
        # Uniform mass scaling by factor k => k^-3 merger time
        assert peters_coalescence_time_gyr(20.0, 30.0, 0.1) == pytest.approx(t0 / 8.0, rel=1e-14)

    def test_exact_mass_symmetry(self) -> None:
        assert peters_coalescence_time_gyr(36.0, 29.0, 0.05) == peters_coalescence_time_gyr(
            29.0, 36.0, 0.05
        )
        assert peters_coalescence_time_gyr(1.2, 2.5, 0.02) == peters_coalescence_time_gyr(
            2.5, 1.2, 0.02
        )


# ---------------------------------------------------------------------------
# Sky-averaged quadrupole strain amplitude h0
# ---------------------------------------------------------------------------


class TestGwCharacteristicStrain:
    def test_gw150914_and_gw170817_benchmarks(self) -> None:
        mc_150914 = chirp_mass_msun(36.0, 29.0)
        h_150914 = gw_characteristic_strain_h0(mc_150914, 100.0, 410.0, redshift=0.09)
        assert isinstance(h_150914, float)
        assert h_150914 == pytest.approx(1.88e-21, rel=1e-2)

        mc_170817 = chirp_mass_msun(1.4, 1.4)
        h_170817 = gw_characteristic_strain_h0(mc_170817, 100.0, 40.0, redshift=0.0098)
        assert h_170817 == pytest.approx(9.1e-23, rel=2e-2)

    def test_direct_cgs_formula_and_redshift_equivalence(self) -> None:
        mc = 25.0
        f_gw = 50.0
        d_l_mpc = 500.0
        z = 0.25

        mc_z_g = (1.0 + z) * mc * units.MSUN_G
        d_l_cm = d_l_mpc * units.MPC_CM
        expected = (
            (4.0 / d_l_cm)
            * math.pow(units.G_CGS * mc_z_g / (units.C_CM_S * units.C_CM_S), 5.0 / 3.0)
            * math.pow(math.pi * f_gw / units.C_CM_S, 2.0 / 3.0)
        )
        h0 = gw_characteristic_strain_h0(mc, f_gw, d_l_mpc, redshift=z)
        assert h0 == pytest.approx(expected, rel=1e-14)

        # Redshifted chirp mass equivalence: h0(M_c, f, d_L, z) == h0((1+z)M_c, f, d_L, 0)
        h0_equiv = gw_characteristic_strain_h0((1.0 + z) * mc, f_gw, d_l_mpc, redshift=0.0)
        assert h0 == pytest.approx(h0_equiv, rel=1e-15)

    def test_scaling_laws_chirp_mass_freq_distance(self) -> None:
        h0 = gw_characteristic_strain_h0(10.0, 100.0, 100.0, redshift=0.0)
        # h0 proportional to M_{c,z}^{5/3}
        assert gw_characteristic_strain_h0(80.0, 100.0, 100.0) == pytest.approx(
            h0 * math.pow(8.0, 5.0 / 3.0), rel=1e-14
        )
        # h0 proportional to (1+z)^{5/3}
        assert gw_characteristic_strain_h0(10.0, 100.0, 100.0, redshift=1.0) == pytest.approx(
            h0 * math.pow(2.0, 5.0 / 3.0), rel=1e-14
        )
        # h0 proportional to f_gw^{2/3}
        assert gw_characteristic_strain_h0(10.0, 800.0, 100.0) == pytest.approx(
            h0 * 4.0, rel=1e-14
        )
        # h0 proportional to d_L^{-1}
        assert gw_characteristic_strain_h0(10.0, 100.0, 250.0) == pytest.approx(
            h0 * (100.0 / 250.0), rel=1e-15
        )


# ---------------------------------------------------------------------------
# Peters (1964) quadrupole GW luminosity & energy-balance consistency
# ---------------------------------------------------------------------------


class TestPetersGwLuminosity:
    def test_earth_sun_benchmark_and_direct_cgs_formula(self) -> None:
        # Earth-Sun system: M_sun + 3.003e-6 M_sun at 1 AU => ~196 W (~1.96e9 erg/s)
        m_earth_msun = 3.003_489_596e-6
        lum = peters_gw_luminosity_erg_s(1.0, m_earth_msun, 1.0)
        assert isinstance(lum, float)
        assert lum == pytest.approx(1.96e9, rel=1e-2)

        # Direct CGS check
        m1_g = 36.0 * units.MSUN_G
        m2_g = 29.0 * units.MSUN_G
        a_cm = 0.01 * units.AU_CM
        expected = (
            (32.0 / 5.0)
            * (math.pow(units.G_CGS, 4.0) / math.pow(units.C_CM_S, 5.0))
            * (m1_g * m1_g * m2_g * m2_g * (m1_g + m2_g))
            / math.pow(a_cm, 5.0)
        )
        assert peters_gw_luminosity_erg_s(36.0, 29.0, 0.01) == pytest.approx(expected, rel=1e-13)

    def test_separation_minus_fifth_power_mass_scaling_and_symmetry(self) -> None:
        l0 = peters_gw_luminosity_erg_s(10.0, 20.0, 0.1)
        # L_gw proportional to a^-5: 2x separation => 1/32 luminosity
        assert peters_gw_luminosity_erg_s(10.0, 20.0, 0.2) == pytest.approx(l0 / 32.0, rel=1e-14)
        assert peters_gw_luminosity_erg_s(10.0, 20.0, 0.05) == pytest.approx(32.0 * l0, rel=1e-14)
        # Uniform mass scaling by factor k => k^5 luminosity
        assert peters_gw_luminosity_erg_s(20.0, 40.0, 0.1) == pytest.approx(32.0 * l0, rel=1e-14)
        # Exact symmetry in (m1, m2)
        assert peters_gw_luminosity_erg_s(10.0, 20.0, 0.1) == peters_gw_luminosity_erg_s(
            20.0, 10.0, 0.1
        )

    def test_energy_balance_identity_with_coalescence_time(self) -> None:
        # Exact Peters (1964) circular orbit identity:
        # tau_gw = G m1 m2 / (8 a L_gw)
        for m1, m2, a_au in (
            (1.4, 1.4, 0.01),
            (36.0, 29.0, 0.05),
            (1.0e6, 5.0e5, 10.0),
        ):
            tau_s = peters_coalescence_time_gyr(m1, m2, a_au) * GYR_S
            lum = peters_gw_luminosity_erg_s(m1, m2, a_au)
            m1_g = m1 * units.MSUN_G
            m2_g = m2 * units.MSUN_G
            a_cm = a_au * AU_CM
            expected_tau_s = (G_CGS * m1_g * m2_g) / (8.0 * a_cm * lum)
            assert tau_s == pytest.approx(expected_tau_s, rel=1e-13)


# ---------------------------------------------------------------------------
# Strict input validation guards (booleans, non-finite, non-real, sign/domain)
# ---------------------------------------------------------------------------


_INVALID_REAL_VALUES: tuple[Any, ...] = (
    True,
    False,
    _FakeNumpyBool(1),
    _FakeNumpyBool(0),
    None,
    "1.4",
    1.0 + 2.0j,
    [1.4],
    float("nan"),
    float("inf"),
    float("-inf"),
)

_NON_POSITIVE_VALUES: tuple[float, ...] = (0.0, -0.0, -1.0e-12, -10.0)


class TestValidationGuards:
    @pytest.mark.parametrize("bad", _INVALID_REAL_VALUES + _NON_POSITIVE_VALUES)
    def test_chirp_mass_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            chirp_mass_msun(bad, 1.4)
        with pytest.raises(ValueError):
            chirp_mass_msun(1.4, bad)

    @pytest.mark.parametrize("bad", _INVALID_REAL_VALUES + _NON_POSITIVE_VALUES)
    def test_isco_frequency_rejects_invalid_mass(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            isco_gw_frequency_hz(bad)

    @pytest.mark.parametrize("bad", _INVALID_REAL_VALUES + (-1.0e-12, -0.5, -1.0))
    def test_isco_frequency_rejects_invalid_redshift(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            isco_gw_frequency_hz(2.8, redshift=bad)

    @pytest.mark.parametrize("bad", _INVALID_REAL_VALUES + _NON_POSITIVE_VALUES)
    def test_peters_coalescence_time_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            peters_coalescence_time_gyr(bad, 1.4, 0.01)
        with pytest.raises(ValueError):
            peters_coalescence_time_gyr(1.4, bad, 0.01)
        with pytest.raises(ValueError):
            peters_coalescence_time_gyr(1.4, 1.4, bad)

    @pytest.mark.parametrize("bad", _INVALID_REAL_VALUES + _NON_POSITIVE_VALUES)
    def test_strain_h0_rejects_invalid_positive_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            gw_characteristic_strain_h0(bad, 100.0, 40.0)
        with pytest.raises(ValueError):
            gw_characteristic_strain_h0(1.2, bad, 40.0)
        with pytest.raises(ValueError):
            gw_characteristic_strain_h0(1.2, 100.0, bad)

    @pytest.mark.parametrize("bad", _INVALID_REAL_VALUES + (-1.0e-12, -0.1, -2.0))
    def test_strain_h0_rejects_invalid_redshift(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            gw_characteristic_strain_h0(1.2, 100.0, 40.0, redshift=bad)

    @pytest.mark.parametrize("bad", _INVALID_REAL_VALUES + _NON_POSITIVE_VALUES)
    def test_peters_luminosity_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            peters_gw_luminosity_erg_s(bad, 1.4, 0.01)
        with pytest.raises(ValueError):
            peters_gw_luminosity_erg_s(1.4, bad, 0.01)
        with pytest.raises(ValueError):
            peters_gw_luminosity_erg_s(1.4, 1.4, bad)
