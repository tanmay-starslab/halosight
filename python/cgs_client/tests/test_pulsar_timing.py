"""Unit tests for pure-Python pulsar spin-down and radio dispersion-delay utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import pulsar_timing, units
from cgs_client.pulsar_timing import (
    C_KM_S,
    DEFAULT_BRAKING_INDEX,
    DEFAULT_MOMENT_OF_INERTIA_CGS,
    DIPOLE_B_SURF_COEFF_G,
    DISPERSION_CONSTANT_MS_GHZ2,
    DM_SMEARING_COEFF_MS,
    JULIAN_YEAR_S,
    characteristic_age_yr,
    dispersion_delay_ms,
    dm_channel_smearing_ms,
    light_cylinder_radius_km,
    spindown_luminosity_erg_s,
    surface_magnetic_field_gauss,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & module API consistency
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_sibling_modules(self) -> None:
        assert C_KM_S == pytest.approx(units.C_CM_S / units.KM_CM, rel=1e-15)
        assert JULIAN_YEAR_S == pytest.approx(units.JULIAN_YEAR_S, rel=1e-15)
        assert DEFAULT_BRAKING_INDEX == 3.0
        assert DEFAULT_MOMENT_OF_INERTIA_CGS == 1.0e45
        assert DIPOLE_B_SURF_COEFF_G == 3.2e19
        assert DISPERSION_CONSTANT_MS_GHZ2 == 4.148_808
        assert DM_SMEARING_COEFF_MS == 8.3e-3

    def test_all_exports_exist(self) -> None:
        for name in pulsar_timing.__all__:
            assert hasattr(pulsar_timing, name)


# ---------------------------------------------------------------------------
# Astrophysical benchmarks: Crab pulsar, millisecond pulsar, magnetar
# ---------------------------------------------------------------------------


class TestAstrophysicalBenchmarks:
    def test_crab_pulsar_spindown_diagnostics(self) -> None:
        # Crab pulsar (PSR B0531+21): P = 0.0334 s, Pdot = 4.21e-13 s/s
        p_crab = 0.0334
        pdot_crab = 4.21e-13

        tau_c = characteristic_age_yr(p_crab, pdot_crab)
        assert isinstance(tau_c, float)
        assert tau_c == pytest.approx(1257.0, rel=1e-3)
        assert tau_c == pytest.approx(1260.0, rel=5e-3)

        b_surf = surface_magnetic_field_gauss(p_crab, pdot_crab)
        assert isinstance(b_surf, float)
        assert b_surf == pytest.approx(3.7946e12, rel=1e-4)
        assert b_surf == pytest.approx(3.8e12, rel=5e-3)

        edot = spindown_luminosity_erg_s(p_crab, pdot_crab)
        assert isinstance(edot, float)
        assert edot == pytest.approx(4.4607e38, rel=1e-4)
        assert edot == pytest.approx(4.5e38, rel=1e-2)

        r_lc = light_cylinder_radius_km(p_crab)
        assert isinstance(r_lc, float)
        assert r_lc == pytest.approx(1593.63, rel=1e-4)

    def test_millisecond_pulsar_benchmark(self) -> None:
        # Canonical recycled millisecond pulsar: P = 1.5 ms, Pdot = 1e-20 s/s
        p_msp = 1.5e-3
        pdot_msp = 1.0e-20

        b_surf = surface_magnetic_field_gauss(p_msp, pdot_msp)
        assert b_surf == pytest.approx(1.23935e8, rel=1e-4)
        assert 5.0e7 < b_surf < 5.0e8

        tau_c = characteristic_age_yr(p_msp, pdot_msp)
        assert tau_c == pytest.approx(2.3766e9, rel=1e-4)

        r_lc = light_cylinder_radius_km(p_msp)
        assert r_lc == pytest.approx(71.57, rel=1e-3)

    def test_magnetar_benchmark(self) -> None:
        # Typical magnetar: P = 8.0 s, Pdot = 1.0e-10 s/s => B_surf > 1e14 G
        b_mag = surface_magnetic_field_gauss(8.0, 1.0e-10)
        assert b_mag > 1.0e14
        assert b_mag == pytest.approx(9.0510e14, rel=1e-4)


# ---------------------------------------------------------------------------
# Spin-down formulas & scaling laws
# ---------------------------------------------------------------------------


class TestSpinDownScaling:
    def test_characteristic_age_braking_index_and_scaling(self) -> None:
        p = 0.5
        pdot = 1.0e-15
        tau_dipole = characteristic_age_yr(p, pdot)
        assert tau_dipole == pytest.approx(
            characteristic_age_yr(p, pdot, braking_index=DEFAULT_BRAKING_INDEX),
            rel=1e-15,
        )
        # tau_c proportional to 1 / (n - 1)
        assert characteristic_age_yr(p, pdot, braking_index=2.0) == pytest.approx(
            2.0 * tau_dipole, rel=1e-15
        )
        assert characteristic_age_yr(p, pdot, braking_index=5.0) == pytest.approx(
            0.5 * tau_dipole, rel=1e-15
        )
        # Crab measured braking index n = 2.51 gives older age than n = 3
        assert characteristic_age_yr(p, pdot, braking_index=2.51) > tau_dipole
        # Linear in P, inverse in Pdot
        assert characteristic_age_yr(2.0 * p, pdot) == pytest.approx(2.0 * tau_dipole, rel=1e-15)
        assert characteristic_age_yr(p, 4.0 * pdot) == pytest.approx(0.25 * tau_dipole, rel=1e-15)

    def test_surface_magnetic_field_scaling(self) -> None:
        b0 = surface_magnetic_field_gauss(0.1, 1.0e-14)
        # B proportional to sqrt(P * Pdot)
        assert surface_magnetic_field_gauss(0.4, 1.0e-14) == pytest.approx(2.0 * b0, rel=1e-15)
        assert surface_magnetic_field_gauss(0.1, 9.0e-14) == pytest.approx(3.0 * b0, rel=1e-15)
        assert surface_magnetic_field_gauss(0.4, 0.25e-14) == pytest.approx(b0, rel=1e-15)

    def test_spindown_luminosity_scaling_and_inertia(self) -> None:
        e0 = spindown_luminosity_erg_s(0.1, 1.0e-14)
        assert e0 == pytest.approx(
            spindown_luminosity_erg_s(
                0.1, 1.0e-14, moment_of_inertia_cgs=DEFAULT_MOMENT_OF_INERTIA_CGS
            ),
            rel=1e-15,
        )
        # Edot proportional to I * Pdot / P^3
        assert spindown_luminosity_erg_s(0.2, 1.0e-14) == pytest.approx(e0 / 8.0, rel=1e-15)
        assert spindown_luminosity_erg_s(0.1, 3.0e-14) == pytest.approx(3.0 * e0, rel=1e-15)
        assert spindown_luminosity_erg_s(
            0.1, 1.0e-14, moment_of_inertia_cgs=1.5e45
        ) == pytest.approx(1.5 * e0, rel=1e-15)

    def test_light_cylinder_radius_scaling_and_int_input(self) -> None:
        r_1s = light_cylinder_radius_km(1)
        assert isinstance(r_1s, float)
        assert r_1s == pytest.approx(C_KM_S / (2.0 * math.pi), rel=1e-15)
        assert r_1s == pytest.approx(47_713.45, rel=1e-5)
        assert light_cylinder_radius_km(2.5) == pytest.approx(2.5 * r_1s, rel=1e-15)


# ---------------------------------------------------------------------------
# Radio dispersion delay & intra-channel smearing
# ---------------------------------------------------------------------------


class TestRadioDispersion:
    def test_dispersion_delay_exact_benchmark_and_zero_dm(self) -> None:
        # DM = 100 pc cm^-3 between 1.0 GHz and 2.0 GHz:
        # dt = 4.148808 * 100 * (1.0 - 0.25) = 311.1606 ms
        dt = dispersion_delay_ms(100.0, 1.0, 2.0)
        assert isinstance(dt, float)
        assert dt == pytest.approx(311.1606, rel=1e-15)

        # Zero DM yields exact zero delay
        assert dispersion_delay_ms(0.0, 0.4, 1.4) == 0.0

        # Integer inputs accepted and return float
        dt_int = dispersion_delay_ms(100, 1, 2)
        assert isinstance(dt_int, float)
        assert dt_int == pytest.approx(dt, rel=1e-15)

    def test_dispersion_delay_exact_additivity(self) -> None:
        # Exact telescoping additivity: dt(nu1, nu2) + dt(nu2, nu3) == dt(nu1, nu3)
        triplets = [
            (56.77, 0.4, 0.8, 1.4),
            (100.0, 0.3, 1.2, 3.0),
            (500.0, 1.1, 1.5, 2.2),
        ]
        for dm, f1, f2, f3 in triplets:
            dt_12 = dispersion_delay_ms(dm, f1, f2)
            dt_23 = dispersion_delay_ms(dm, f2, f3)
            dt_13 = dispersion_delay_ms(dm, f1, f3)
            assert dt_12 + dt_23 == pytest.approx(dt_13, rel=1e-14)

    def test_dispersion_delay_linear_in_dm(self) -> None:
        dt0 = dispersion_delay_ms(50.0, 1.2, 1.6)
        assert dispersion_delay_ms(200.0, 1.2, 1.6) == pytest.approx(4.0 * dt0, rel=1e-15)

    def test_dm_channel_smearing_scaling_and_narrow_channel_agreement(self) -> None:
        # DM = 100 pc cm^-3, nu = 1.0 GHz, bw = 1.0 MHz => 0.83 ms
        smear = dm_channel_smearing_ms(100.0, 1.0, 1.0)
        assert isinstance(smear, float)
        assert smear == pytest.approx(0.83, rel=1e-15)

        # Zero DM yields exact zero smearing
        assert dm_channel_smearing_ms(0.0, 1.4, 0.5) == 0.0

        # Scaling: linear in DM, linear in bw, inverse cube in center frequency
        assert dm_channel_smearing_ms(300.0, 1.0, 1.0) == pytest.approx(3.0 * smear, rel=1e-15)
        assert dm_channel_smearing_ms(100.0, 1.0, 4.0) == pytest.approx(4.0 * smear, rel=1e-15)
        assert dm_channel_smearing_ms(100.0, 2.0, 1.0) == pytest.approx(smear / 8.0, rel=1e-15)

        # Narrow-channel Taylor consistency with exact dispersion_delay_ms:
        # For bw = 1 MHz = 0.001 GHz around 1.4 GHz, 2 * 4.148808e-3 = 8.2976e-3 ~ 8.3e-3
        dm = 100.0
        nu_ghz = 1.4
        bw_mhz = 1.0
        half_bw_ghz = 0.5 * bw_mhz * 1.0e-3
        dt_exact = dispersion_delay_ms(dm, nu_ghz - half_bw_ghz, nu_ghz + half_bw_ghz)
        dt_approx = dm_channel_smearing_ms(dm, nu_ghz, bw_mhz)
        assert dt_approx == pytest.approx(dt_exact, rel=1e-3)


# ---------------------------------------------------------------------------
# Strict boolean, non-finite, sign, and domain validation guards
# ---------------------------------------------------------------------------


_BAD_TYPE_AND_NONFINITE: list[Any] = [
    True,
    False,
    _FakeNumpyBool(1),
    "1.0",
    None,
    math.nan,
    math.inf,
    -math.inf,
]


class TestValidationGuards:
    @pytest.mark.parametrize("bad", [*_BAD_TYPE_AND_NONFINITE, 0.0, -0.0334])
    def test_characteristic_age_rejects_bad_period_and_pdot(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            characteristic_age_yr(bad, 4.21e-13)
        with pytest.raises(ValueError):
            characteristic_age_yr(0.0334, bad)

    @pytest.mark.parametrize("bad_n", [*_BAD_TYPE_AND_NONFINITE, 1.0, 0.5, 0.0, -3.0])
    def test_characteristic_age_rejects_bad_braking_index(self, bad_n: Any) -> None:
        with pytest.raises(ValueError):
            characteristic_age_yr(0.0334, 4.21e-13, braking_index=bad_n)

    @pytest.mark.parametrize("bad", [*_BAD_TYPE_AND_NONFINITE, 0.0, -1.0])
    def test_surface_magnetic_field_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            surface_magnetic_field_gauss(bad, 1.0e-15)
        with pytest.raises(ValueError):
            surface_magnetic_field_gauss(0.5, bad)

    @pytest.mark.parametrize("bad", [*_BAD_TYPE_AND_NONFINITE, 0.0, -1.0])
    def test_spindown_luminosity_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            spindown_luminosity_erg_s(bad, 1.0e-15)
        with pytest.raises(ValueError):
            spindown_luminosity_erg_s(0.5, bad)
        with pytest.raises(ValueError):
            spindown_luminosity_erg_s(0.5, 1.0e-15, moment_of_inertia_cgs=bad)

    @pytest.mark.parametrize("bad", [*_BAD_TYPE_AND_NONFINITE, 0.0, -0.5])
    def test_light_cylinder_radius_rejects_invalid_period(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            light_cylinder_radius_km(bad)

    @pytest.mark.parametrize("bad_dm", [*_BAD_TYPE_AND_NONFINITE, -1.0e-6, -50.0])
    def test_dispersion_delay_rejects_invalid_dm(self, bad_dm: Any) -> None:
        with pytest.raises(ValueError):
            dispersion_delay_ms(bad_dm, 1.0, 2.0)

    @pytest.mark.parametrize("bad_freq", [*_BAD_TYPE_AND_NONFINITE, 0.0, -1.0])
    def test_dispersion_delay_rejects_invalid_frequencies(self, bad_freq: Any) -> None:
        with pytest.raises(ValueError):
            dispersion_delay_ms(50.0, bad_freq, 2.0)
        with pytest.raises(ValueError):
            dispersion_delay_ms(50.0, 1.0, bad_freq)

    @pytest.mark.parametrize(
        ("f_low", "f_high"),
        [(1.4, 1.4), (2.0, 1.0), (1.400001, 1.4)],
    )
    def test_dispersion_delay_rejects_low_ge_high(self, f_low: float, f_high: float) -> None:
        with pytest.raises(ValueError, match="strictly less than"):
            dispersion_delay_ms(50.0, f_low, f_high)

    @pytest.mark.parametrize("bad_dm", [*_BAD_TYPE_AND_NONFINITE, -0.1])
    def test_dm_channel_smearing_rejects_invalid_dm(self, bad_dm: Any) -> None:
        with pytest.raises(ValueError):
            dm_channel_smearing_ms(bad_dm, 1.4, 1.0)

    @pytest.mark.parametrize("bad_pos", [*_BAD_TYPE_AND_NONFINITE, 0.0, -0.5])
    def test_dm_channel_smearing_rejects_invalid_freq_and_bw(self, bad_pos: Any) -> None:
        with pytest.raises(ValueError):
            dm_channel_smearing_ms(50.0, bad_pos, 1.0)
        with pytest.raises(ValueError):
            dm_channel_smearing_ms(50.0, 1.4, bad_pos)
