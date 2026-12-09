"""Unit tests for cgs_client.galaxy_cosmic_ray_radio_halos."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_cosmic_ray_radio_halos import (
    CASSANO13_LOG10_P0_W_HZ,
    CASSANO13_M_PIVOT_MSUN,
    CASSANO13_SLOPE,
    ERG_PER_JOULE,
    KPC_CM,
    MJY_W_M2_HZ,
    MPC_M,
    RadioHaloSummary,
    RadioRelicShockSummary,
    cassano13_radio_halo_p1p4_w_hz,
    classify_cluster_radio_source,
    radio_halo_summary,
    radio_halo_volume_emissivity_cgs,
    radio_power_from_flux_w_hz,
    radio_relic_shock_summary,
    relic_injection_index_from_mach,
    relic_mach_from_injection_index,
    relic_mach_from_integrated_index,
)


class TestCassano13RadioHaloPower:
    def test_pivot_mass_returns_normalization(self) -> None:
        p1p4 = cassano13_radio_halo_p1p4_w_hz(CASSANO13_M_PIVOT_MSUN)
        assert math.isclose(p1p4, 10.0**CASSANO13_LOG10_P0_W_HZ, rel_tol=1e-12)

    def test_steep_mass_scaling_3p77(self) -> None:
        p1 = cassano13_radio_halo_p1p4_w_hz(5.0e14)
        p2 = cassano13_radio_halo_p1p4_w_hz(1.0e15)
        assert math.isclose(p2 / p1, 2.0**CASSANO13_SLOPE, rel_tol=1e-12)

        p_low = cassano13_radio_halo_p1p4_w_hz(1.0e14)
        p_high = cassano13_radio_halo_p1p4_w_hz(1.0e15)
        assert math.isclose(p_high / p_low, 10.0**3.77, rel_tol=1e-12)

    def test_custom_parameters(self) -> None:
        p1p4 = cassano13_radio_halo_p1p4_w_hz(
            2.0e15,
            log10_p0=25.0,
            slope=4.0,
            m_pivot_msun=1.0e15,
        )
        assert math.isclose(p1p4, 10.0**25.0 * (2.0**4.0), rel_tol=1e-12)

    @pytest.mark.parametrize("bad_mass", [0.0, -1.0e14, float("nan"), float("inf")])
    def test_invalid_mass_raises_value_error(self, bad_mass: float) -> None:
        with pytest.raises(ValueError):
            cassano13_radio_halo_p1p4_w_hz(bad_mass)

    def test_invalid_optional_params_raise(self) -> None:
        with pytest.raises(ValueError):
            cassano13_radio_halo_p1p4_w_hz(1.0e15, m_pivot_msun=0.0)
        with pytest.raises(ValueError):
            cassano13_radio_halo_p1p4_w_hz(1.0e15, log10_p0=float("nan"))
        with pytest.raises(ValueError):
            cassano13_radio_halo_p1p4_w_hz(1.0e15, slope=float("inf"))

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflow"):
            cassano13_radio_halo_p1p4_w_hz(1.0e200, slope=5.0)

    def test_bool_inputs_rejected(self) -> None:
        with pytest.raises(TypeError):
            cassano13_radio_halo_p1p4_w_hz(True)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            cassano13_radio_halo_p1p4_w_hz(1.0e15, slope=False)  # type: ignore[arg-type]


class TestDSARelicSpectralIndices:
    def test_mach_3_exact_injection_and_integrated(self) -> None:
        assert math.isclose(relic_injection_index_from_mach(3.0), -0.75, rel_tol=1e-14)
        assert math.isclose(relic_mach_from_injection_index(-0.75), 3.0, rel_tol=1e-14)
        assert math.isclose(relic_mach_from_integrated_index(-1.25), 3.0, rel_tol=1e-14)

    def test_mach_2_exact(self) -> None:
        assert math.isclose(relic_injection_index_from_mach(2.0), -7.0 / 6.0, rel_tol=1e-14)
        assert math.isclose(relic_mach_from_injection_index(-7.0 / 6.0), 2.0, rel_tol=1e-14)
        assert math.isclose(relic_mach_from_integrated_index(-7.0 / 6.0 - 0.5), 2.0, rel_tol=1e-14)

    def test_strong_shock_asymptotic_limit(self) -> None:
        alpha_strong = relic_injection_index_from_mach(1.0e4)
        assert alpha_strong < -0.5
        assert math.isclose(alpha_strong, -0.5, abs_tol=1e-7)

    def test_monotonic_in_mach(self) -> None:
        machs = [1.2, 1.5, 2.0, 3.0, 5.0, 10.0]
        alphas = [relic_injection_index_from_mach(m) for m in machs]
        assert all(a1 < a2 < -0.5 for a1, a2 in zip(alphas, alphas[1:]))

    @pytest.mark.parametrize("mach", [1.1, 1.5, 2.0, 2.7, 3.0, 4.5, 10.0, 50.0])
    def test_exact_roundtrip_injection_and_integrated(self, mach: float) -> None:
        alpha_inj = relic_injection_index_from_mach(mach)
        alpha_int = alpha_inj - 0.5
        assert math.isclose(relic_mach_from_injection_index(alpha_inj), mach, rel_tol=1e-12)
        assert math.isclose(relic_mach_from_integrated_index(alpha_int), mach, rel_tol=1e-12)

    @pytest.mark.parametrize("bad_mach", [1.0, 0.5, 0.0, -3.0, float("nan"), float("inf")])
    def test_invalid_mach_raises(self, bad_mach: float) -> None:
        with pytest.raises(ValueError):
            relic_injection_index_from_mach(bad_mach)

    @pytest.mark.parametrize("bad_alpha", [-0.5, -0.4, 0.0, 1.0, float("nan"), float("-inf")])
    def test_invalid_injection_index_raises(self, bad_alpha: float) -> None:
        with pytest.raises(ValueError):
            relic_mach_from_injection_index(bad_alpha)

    @pytest.mark.parametrize("bad_alpha", [-1.0, -0.75, -0.5, 0.0, float("nan"), float("-inf")])
    def test_invalid_integrated_index_raises(self, bad_alpha: float) -> None:
        with pytest.raises(ValueError):
            relic_mach_from_integrated_index(bad_alpha)

    def test_bool_inputs_rejected(self) -> None:
        with pytest.raises(TypeError):
            relic_injection_index_from_mach(True)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            relic_mach_from_injection_index(False)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            relic_mach_from_integrated_index(True)  # type: ignore[arg-type]


class TestVolumeEmissivity:
    def test_exact_spherical_emissivity_cgs(self) -> None:
        p_w_hz = 10.0**24.5
        r_kpc = 500.0
        expected = (p_w_hz * ERG_PER_JOULE) / ((4.0 / 3.0) * math.pi * (r_kpc * KPC_CM) ** 3)
        j_cgs = radio_halo_volume_emissivity_cgs(p_w_hz, r_kpc)
        assert math.isclose(j_cgs, expected, rel_tol=1e-14)
        # Canonical giant radio halo emissivity ~ 2e-42 erg s^-1 cm^-3 Hz^-1
        assert 1.0e-42 < j_cgs < 5.0e-42

    def test_volume_scaling_r_minus_3(self) -> None:
        j1 = radio_halo_volume_emissivity_cgs(1.0e24, 500.0)
        j2 = radio_halo_volume_emissivity_cgs(1.0e24, 1000.0)
        assert math.isclose(j1 / j2, 8.0, rel_tol=1e-14)

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf")])
    def test_invalid_inputs_raise(self, bad: float) -> None:
        with pytest.raises(ValueError):
            radio_halo_volume_emissivity_cgs(bad, 500.0)
        with pytest.raises(ValueError):
            radio_halo_volume_emissivity_cgs(1.0e24, bad)

    def test_bool_rejected(self) -> None:
        with pytest.raises(TypeError):
            radio_halo_volume_emissivity_cgs(True, 500.0)  # type: ignore[arg-type]


class TestRadioPowerFromFlux:
    def test_zero_redshift_no_k_correction(self) -> None:
        flux_mjy = 10.0
        d_l_mpc = 100.0
        expected = 4.0 * math.pi * (d_l_mpc * MPC_M) ** 2 * (flux_mjy * MJY_W_M2_HZ)
        p_w_hz = radio_power_from_flux_w_hz(flux_mjy, d_l_mpc, 0.0)
        assert math.isclose(p_w_hz, expected, rel_tol=1e-14)

    def test_k_correction_redshift_dependence(self) -> None:
        p_z0 = radio_power_from_flux_w_hz(10.0, 1000.0, 0.0, alpha=-1.3)
        p_z = radio_power_from_flux_w_hz(10.0, 1000.0, 0.2, alpha=-1.3)
        assert math.isclose(p_z / p_z0, 1.2**0.3, rel_tol=1e-14)

        # alpha = -1.0 cancels (1 + z)^{-(1 + alpha)} == 1.0
        p_flat = radio_power_from_flux_w_hz(10.0, 1000.0, 0.5, alpha=-1.0)
        assert math.isclose(p_flat, p_z0, rel_tol=1e-14)

    def test_flux_and_distance_scaling(self) -> None:
        p1 = radio_power_from_flux_w_hz(5.0, 500.0, 0.1)
        p2 = radio_power_from_flux_w_hz(10.0, 1000.0, 0.1)
        assert math.isclose(p2 / p1, 2.0 * 4.0, rel_tol=1e-14)

    def test_invalid_inputs_raise(self) -> None:
        with pytest.raises(ValueError):
            radio_power_from_flux_w_hz(0.0, 100.0, 0.1)
        with pytest.raises(ValueError):
            radio_power_from_flux_w_hz(10.0, -50.0, 0.1)
        with pytest.raises(ValueError):
            radio_power_from_flux_w_hz(10.0, 100.0, -0.01)
        with pytest.raises(ValueError):
            radio_power_from_flux_w_hz(10.0, 100.0, 0.1, alpha=float("nan"))

    def test_bool_inputs_rejected(self) -> None:
        with pytest.raises(TypeError):
            radio_power_from_flux_w_hz(10.0, 100.0, False)  # type: ignore[arg-type]


class TestClassifyClusterRadioSource:
    def test_central_classifications(self) -> None:
        assert classify_cluster_radio_source(-1.3, "central") == "radio_halo"
        assert classify_cluster_radio_source(-1.5, "central") == "radio_halo"
        assert classify_cluster_radio_source(-1.51, "central") == "ultra_steep_radio_halo"
        assert classify_cluster_radio_source(-1.8) == "ultra_steep_radio_halo"

    def test_peripheral_classification(self) -> None:
        assert classify_cluster_radio_source(-1.1, "peripheral") == "radio_relic"
        assert classify_cluster_radio_source(-1.8, "peripheral") == "radio_relic"
        assert classify_cluster_radio_source(-1.2, "  PERIPHERAL ") == "radio_relic"

    def test_invalid_inputs_raise(self) -> None:
        with pytest.raises(ValueError):
            classify_cluster_radio_source(-1.3, "core")
        with pytest.raises(TypeError):
            classify_cluster_radio_source(-1.3, 123)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            classify_cluster_radio_source(float("nan"), "central")
        with pytest.raises(TypeError):
            classify_cluster_radio_source(True, "central")  # type: ignore[arg-type]


class TestSummaryDataclasses:
    def test_radio_halo_summary_and_immutability(self) -> None:
        summary = radio_halo_summary(CASSANO13_M_PIVOT_MSUN, 500.0, alpha=-1.6)
        assert isinstance(summary, RadioHaloSummary)
        assert math.isclose(summary.log10_p1p4_w_hz, CASSANO13_LOG10_P0_W_HZ, rel_tol=1e-12)
        assert summary.classification == "ultra_steep_radio_halo"
        assert summary.volume_emissivity_cgs > 0.0
        with pytest.raises(FrozenInstanceError):
            summary.radius_kpc = 600.0  # type: ignore[misc]

    def test_radio_relic_shock_summary_mach_3(self) -> None:
        summary = radio_relic_shock_summary(3.0)
        assert isinstance(summary, RadioRelicShockSummary)
        assert math.isclose(summary.compression_ratio, 3.0, rel_tol=1e-14)
        assert math.isclose(summary.electron_index_inj, 2.5, rel_tol=1e-14)
        assert math.isclose(summary.alpha_inj, -0.75, rel_tol=1e-14)
        assert math.isclose(summary.alpha_int, -1.25, rel_tol=1e-14)
        assert summary.classification == "radio_relic"
        with pytest.raises(FrozenInstanceError):
            summary.mach = 4.0  # type: ignore[misc]

    def test_radio_relic_shock_summary_invalid_mach(self) -> None:
        with pytest.raises(ValueError):
            radio_relic_shock_summary(1.0)
