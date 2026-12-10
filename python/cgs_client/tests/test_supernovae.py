"""Unit tests for pure-Python supernova radioactive heating & light-curve scaling utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import supernovae, units
from cgs_client.supernovae import (
    AU_CM,
    C_CM_S,
    DAY_S,
    DEFAULT_BETA_ARNETT,
    DEFAULT_EJECTA_PROFILE_FACTOR,
    DEFAULT_KAPPA_CM2_G,
    EPSILON_CO56_ERG_G_S,
    EPSILON_NI56_ERG_G_S,
    KM_CM,
    MSUN_G,
    PHILLIPS_DM15_MAX,
    PHILLIPS_DM15_MIN,
    PHILLIPS_DM15_REF,
    PHILLIPS_MB_REF,
    PHILLIPS_SLOPE,
    TAU_CO56_DAYS,
    TAU_NI56_DAYS,
    arnett82_diffusion_time_days,
    ejecta_kinetic_energy_erg,
    homologous_photosphere_radius_au,
    ni56_co56_heating_rate_erg_s,
    phillips93_snia_peak_mb,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & module API consistency
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_units_module(self) -> None:
        assert C_CM_S == pytest.approx(units.C_CM_S, rel=1e-15)
        assert AU_CM == pytest.approx(units.AU_CM, rel=1e-15)
        assert KM_CM == pytest.approx(units.KM_CM, rel=1e-15)
        assert MSUN_G == pytest.approx(units.MSUN_G, rel=1e-15)
        assert DAY_S == 86_400.0
        assert TAU_NI56_DAYS == 8.77
        assert TAU_CO56_DAYS == 111.3
        assert EPSILON_NI56_ERG_G_S == 3.90e10
        assert EPSILON_CO56_ERG_G_S == 6.78e9
        assert DEFAULT_KAPPA_CM2_G == 0.1
        assert DEFAULT_BETA_ARNETT == 13.8
        assert DEFAULT_EJECTA_PROFILE_FACTOR == 0.3
        assert PHILLIPS_MB_REF == -19.3
        assert PHILLIPS_DM15_REF == 1.1
        assert PHILLIPS_SLOPE == 0.786
        assert PHILLIPS_DM15_MIN == 0.7
        assert PHILLIPS_DM15_MAX == 2.0

    def test_all_exports_exist(self) -> None:
        for name in supernovae.__all__:
            assert hasattr(supernovae, name)


# ---------------------------------------------------------------------------
# 56Ni -> 56Co -> 56Fe radioactive heating (Nadyozhin 1994; Arnett 1982)
# ---------------------------------------------------------------------------


class TestNi56Co56HeatingRate:
    def test_t0_exact_ni56_heating(self) -> None:
        for m_ni in (0.1, 0.6, 1.0, 1.4):
            expected = m_ni * MSUN_G * EPSILON_NI56_ERG_G_S
            lum = ni56_co56_heating_rate_erg_s(m_ni, 0.0)
            assert isinstance(lum, float)
            assert lum == pytest.approx(expected, rel=1e-15)

    def test_snia_peak_benchmark_at_19_days(self) -> None:
        # Canonical SN Ia: 0.6 Msun of 56Ni at t = 19 d => ~1.12e43 erg/s (~1.1-1.2e43 erg/s)
        lum = ni56_co56_heating_rate_erg_s(0.6, 19.0)
        assert isinstance(lum, float)
        assert 1.0e43 < lum < 1.3e43
        assert lum == pytest.approx(1.1224e43, rel=1e-3)

    def test_late_time_co56_exponential_decay_slope(self) -> None:
        # For t >> tau_Ni (8.77 d), L(t) ~ M_Ni * eps_Co * exp(-t / tau_Co)
        t1 = 200.0
        t2 = 400.0
        l1 = ni56_co56_heating_rate_erg_s(0.6, t1)
        l2 = ni56_co56_heating_rate_erg_s(0.6, t2)
        inferred_tau_co = -(t2 - t1) / math.log(l2 / l1)
        assert inferred_tau_co == pytest.approx(TAU_CO56_DAYS, rel=1e-7)

        # Late-time amplitude matches pure 56Co tail
        expected_tail = 0.6 * MSUN_G * EPSILON_CO56_ERG_G_S * math.exp(-t2 / TAU_CO56_DAYS)
        assert l2 == pytest.approx(expected_tail, rel=1e-12)

    def test_linearity_monotonicity_zero_mass_and_large_time(self) -> None:
        l_base = ni56_co56_heating_rate_erg_s(0.5, 25.0)
        assert ni56_co56_heating_rate_erg_s(1.5, 25.0) == pytest.approx(3.0 * l_base, rel=1e-15)
        assert ni56_co56_heating_rate_erg_s(0.0, 19.0) == 0.0

        times = (0.0, 5.0, 10.0, 19.0, 50.0, 100.0, 300.0)
        lums = [ni56_co56_heating_rate_erg_s(0.6, t) for t in times]
        assert all(lums[i] > lums[i + 1] for i in range(len(lums) - 1))

        # Integer inputs accepted and return float
        lum_int = ni56_co56_heating_rate_erg_s(1, 20)
        assert isinstance(lum_int, float)
        assert lum_int > 0.0

        # Extremely late times underflow cleanly to 0.0 without NaN/inf
        lum_ancient = ni56_co56_heating_rate_erg_s(0.6, 1.0e9)
        assert lum_ancient == 0.0
        assert math.isfinite(lum_ancient)


# ---------------------------------------------------------------------------
# Arnett (1982) photon diffusion timescale
# ---------------------------------------------------------------------------


class TestArnett82DiffusionTime:
    def test_snia_benchmark(self) -> None:
        # Typical SN Ia: M_ej = 1.4 Msun, v_ej = 10^4 km/s, kappa = 0.1 cm^2/g => ~13.43 days
        tau_m = arnett82_diffusion_time_days(1.4, 1.0e4)
        assert isinstance(tau_m, float)
        assert 13.0 <= tau_m <= 18.0
        assert tau_m == pytest.approx(13.4267, rel=1e-4)

        # Matches explicit defaults
        assert tau_m == pytest.approx(
            arnett82_diffusion_time_days(
                1.4,
                1.0e4,
                kappa_cm2_g=DEFAULT_KAPPA_CM2_G,
                beta_arnett=DEFAULT_BETA_ARNETT,
            ),
            rel=1e-15,
        )

    def test_scaling_laws(self) -> None:
        # tau_m proportional to M^(1/2) * kappa^(1/2) * v^(-1/2) * beta^(-1/2)
        t0 = arnett82_diffusion_time_days(1.4, 1.0e4, kappa_cm2_g=0.1, beta_arnett=13.8)
        assert arnett82_diffusion_time_days(
            4.0 * 1.4, 1.0e4, kappa_cm2_g=0.1, beta_arnett=13.8
        ) == pytest.approx(2.0 * t0, rel=1e-15)
        assert arnett82_diffusion_time_days(
            1.4, 1.0e4, kappa_cm2_g=0.4, beta_arnett=13.8
        ) == pytest.approx(2.0 * t0, rel=1e-15)
        assert arnett82_diffusion_time_days(
            1.4, 4.0e4, kappa_cm2_g=0.1, beta_arnett=13.8
        ) == pytest.approx(0.5 * t0, rel=1e-15)
        assert arnett82_diffusion_time_days(
            1.4, 1.0e4, kappa_cm2_g=0.1, beta_arnett=4.0 * 13.8
        ) == pytest.approx(0.5 * t0, rel=1e-15)

    def test_keyword_only_parameters(self) -> None:
        with pytest.raises(TypeError):
            arnett82_diffusion_time_days(1.4, 1.0e4, 0.1)  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Ejecta kinetic energy
# ---------------------------------------------------------------------------


class TestEjectaKineticEnergy:
    def test_snia_foe_benchmark(self) -> None:
        # Typical SN Ia: 1.4 Msun at 10^4 km/s => ~0.84e51 erg (uniform, f=0.3) or ~1.39e51 erg (RMS, f=0.5)
        e_unif = ejecta_kinetic_energy_erg(1.4, 1.0e4)
        e_rms = ejecta_kinetic_energy_erg(1.4, 1.0e4, profile_factor=0.5)
        assert isinstance(e_unif, float)
        assert isinstance(e_rms, float)
        assert e_unif == pytest.approx(0.3 * 1.4 * MSUN_G * (1.0e9**2), rel=1e-15)
        assert e_unif == pytest.approx(8.3513e50, rel=1e-4)
        assert e_rms == pytest.approx(1.3919e51, rel=1e-4)
        assert e_rms / e_unif == pytest.approx(0.5 / 0.3, rel=1e-15)

    def test_scaling_laws_and_keyword_only(self) -> None:
        e0 = ejecta_kinetic_energy_erg(1.0, 5_000.0, profile_factor=0.3)
        assert ejecta_kinetic_energy_erg(3.0, 5_000.0, profile_factor=0.3) == pytest.approx(
            3.0 * e0, rel=1e-15
        )
        assert ejecta_kinetic_energy_erg(1.0, 10_000.0, profile_factor=0.3) == pytest.approx(
            4.0 * e0, rel=1e-15
        )
        assert ejecta_kinetic_energy_erg(1.0, 5_000.0, profile_factor=0.6) == pytest.approx(
            2.0 * e0, rel=1e-15
        )

        with pytest.raises(TypeError):
            ejecta_kinetic_energy_erg(1.4, 1.0e4, 0.5)  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Homologous photosphere radius
# ---------------------------------------------------------------------------


class TestHomologousPhotosphereRadius:
    def test_benchmark_zero_time_and_linearity(self) -> None:
        # 10^4 km/s for 19 days => ~109.734 AU
        r_au = homologous_photosphere_radius_au(1.0e4, 19.0)
        expected = (1.0e4 * KM_CM * 19.0 * DAY_S) / AU_CM
        assert isinstance(r_au, float)
        assert r_au == pytest.approx(expected, rel=1e-15)
        assert r_au == pytest.approx(109.734, rel=1e-4)

        assert homologous_photosphere_radius_au(1.0e4, 0.0) == 0.0
        assert homologous_photosphere_radius_au(2.0e4, 19.0) == pytest.approx(
            2.0 * r_au, rel=1e-15
        )
        assert homologous_photosphere_radius_au(1.0e4, 38.0) == pytest.approx(
            2.0 * r_au, rel=1e-15
        )


# ---------------------------------------------------------------------------
# Phillips (1993) / Phillips et al. (1999) SN Ia peak M_B relation
# ---------------------------------------------------------------------------


class TestPhillips93SnIaPeakMb:
    def test_anchor_endpoints_and_monotonicity(self) -> None:
        assert phillips93_snia_peak_mb(1.1) == pytest.approx(-19.3, rel=1e-15)
        assert phillips93_snia_peak_mb(0.7) == pytest.approx(-19.3 + 0.786 * (-0.4), rel=1e-15)
        assert phillips93_snia_peak_mb(2.0) == pytest.approx(-19.3 + 0.786 * 0.9, rel=1e-15)
        assert isinstance(phillips93_snia_peak_mb(1), float)

        # Faster decliners (larger Delta m_15(B)) are fainter (less negative / larger M_B)
        grid = (0.7, 0.9, 1.1, 1.3, 1.6, 2.0)
        mags = [phillips93_snia_peak_mb(dm15) for dm15 in grid]
        assert all(mags[i] < mags[i + 1] for i in range(len(mags) - 1))

    @pytest.mark.parametrize("bad_dm15", (-1.0, 0.0, 0.6999, 2.0001, 3.0))
    def test_domain_bounds_enforced(self, bad_dm15: float) -> None:
        with pytest.raises(ValueError, match="delta_m15_b"):
            phillips93_snia_peak_mb(bad_dm15)


# ---------------------------------------------------------------------------
# Strict boolean / non-finite / sign / type validation guards
# ---------------------------------------------------------------------------


_BAD_VALUES: tuple[Any, ...] = (
    True,
    False,
    _FakeNumpyBool(1),
    _FakeNumpyBool(0),
    math.nan,
    math.inf,
    -math.inf,
    "1.0",
    None,
    [1.0],
    1.0 + 2.0j,
)


class TestValidationGuards:
    @pytest.mark.parametrize("bad", _BAD_VALUES)
    def test_rejects_bool_nonfinite_and_nonnumeric(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            ni56_co56_heating_rate_erg_s(bad, 10.0)
        with pytest.raises(ValueError):
            ni56_co56_heating_rate_erg_s(0.6, bad)

        with pytest.raises(ValueError):
            arnett82_diffusion_time_days(bad, 1.0e4)
        with pytest.raises(ValueError):
            arnett82_diffusion_time_days(1.4, bad)
        with pytest.raises(ValueError):
            arnett82_diffusion_time_days(1.4, 1.0e4, kappa_cm2_g=bad)
        with pytest.raises(ValueError):
            arnett82_diffusion_time_days(1.4, 1.0e4, beta_arnett=bad)

        with pytest.raises(ValueError):
            ejecta_kinetic_energy_erg(bad, 1.0e4)
        with pytest.raises(ValueError):
            ejecta_kinetic_energy_erg(1.4, bad)
        with pytest.raises(ValueError):
            ejecta_kinetic_energy_erg(1.4, 1.0e4, profile_factor=bad)

        with pytest.raises(ValueError):
            homologous_photosphere_radius_au(bad, 10.0)
        with pytest.raises(ValueError):
            homologous_photosphere_radius_au(1.0e4, bad)

        with pytest.raises(ValueError):
            phillips93_snia_peak_mb(bad)

    def test_sign_and_zero_guards(self) -> None:
        with pytest.raises(ValueError, match="m_ni56_msun"):
            ni56_co56_heating_rate_erg_s(-0.1, 10.0)
        with pytest.raises(ValueError, match="time_days"):
            ni56_co56_heating_rate_erg_s(0.6, -1.0)

        for bad_pos in (0.0, -1.0):
            with pytest.raises(ValueError, match="m_ejecta_msun"):
                arnett82_diffusion_time_days(bad_pos, 1.0e4)
            with pytest.raises(ValueError, match="v_ejecta_kms"):
                arnett82_diffusion_time_days(1.4, bad_pos)
            with pytest.raises(ValueError, match="kappa_cm2_g"):
                arnett82_diffusion_time_days(1.4, 1.0e4, kappa_cm2_g=bad_pos)
            with pytest.raises(ValueError, match="beta_arnett"):
                arnett82_diffusion_time_days(1.4, 1.0e4, beta_arnett=bad_pos)

            with pytest.raises(ValueError, match="m_ejecta_msun"):
                ejecta_kinetic_energy_erg(bad_pos, 1.0e4)
            with pytest.raises(ValueError, match="v_ejecta_kms"):
                ejecta_kinetic_energy_erg(1.4, bad_pos)
            with pytest.raises(ValueError, match="profile_factor"):
                ejecta_kinetic_energy_erg(1.4, 1.0e4, profile_factor=bad_pos)

            with pytest.raises(ValueError, match="v_phot_kms"):
                homologous_photosphere_radius_au(bad_pos, 10.0)

        with pytest.raises(ValueError, match="time_days"):
            homologous_photosphere_radius_au(1.0e4, -0.5)
