"""Unit tests for cgs_client.galaxy_warm_ionized_gas."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client import galaxy_warm_ionized_gas as wig


class TestRayleighConversions:
    """Tests for exact Rayleigh <-> H-alpha CGS surface brightness conversions."""

    def test_one_rayleigh_cgs_per_sr(self) -> None:
        sb = wig.rayleigh_to_halpha_sb_cgs(1.0)
        # 1 R = (1e6 / 4pi) * (h * c / 6562.80e-8) ~= 2.40867e-7 erg s^-1 cm^-2 sr^-1
        assert math.isclose(sb, 2.408672e-7, rel_tol=1e-5)

    def test_one_rayleigh_cgs_per_arcsec2(self) -> None:
        sb_arcsec2 = wig.rayleigh_to_halpha_sb_arcsec2(1.0)
        # ~= 5.66145e-18 erg s^-1 cm^-2 arcsec^-2
        assert math.isclose(sb_arcsec2, 5.661447e-18, rel_tol=1e-5)
        assert math.isclose(
            sb_arcsec2,
            wig.rayleigh_to_halpha_sb_cgs(1.0) * wig.SR_PER_ARCSEC2,
            rel_tol=1e-15,
        )

    @pytest.mark.parametrize("intensity", [1e-4, 0.25, 1.0, 12.7, 1e5])
    def test_round_trip_cgs_sr(self, intensity: float) -> None:
        sb = wig.rayleigh_to_halpha_sb_cgs(intensity)
        recovered = wig.halpha_sb_cgs_to_rayleigh(sb)
        assert math.isclose(recovered, intensity, rel_tol=1e-14)

    @pytest.mark.parametrize("intensity", [1e-3, 1.0, 42.5, 1e4])
    def test_round_trip_arcsec2(self, intensity: float) -> None:
        sb = wig.rayleigh_to_halpha_sb_arcsec2(intensity)
        recovered = wig.halpha_sb_arcsec2_to_rayleigh(sb)
        assert math.isclose(recovered, intensity, rel_tol=1e-14)

    def test_halpha_photon_energy(self) -> None:
        # E_Ha ~= 3.0268e-12 erg (1.889 eV)
        assert math.isclose(wig.HALPHA_PHOTON_ENERGY_ERG, 3.0268265e-12, rel_tol=1e-6)


class TestEmissionMeasure:
    """Tests for Reynolds (1991) / Haffner et al. (2009) Case B EM-I_Ha relation."""

    def test_exact_benchmark_at_1R_1e4K(self) -> None:
        em = wig.emission_measure_from_halpha_rayleigh(1.0, temp_k=1.0e4)
        assert em == pytest.approx(2.75, rel=1e-15, abs=0.0)

    def test_temperature_scaling(self) -> None:
        em_1e4 = wig.emission_measure_from_halpha_rayleigh(3.5, temp_k=1.0e4)
        em_8e3 = wig.emission_measure_from_halpha_rayleigh(3.5, temp_k=8.0e3)
        expected_ratio = 0.8**0.9
        assert math.isclose(em_8e3 / em_1e4, expected_ratio, rel_tol=1e-14)

    def test_linearity_in_intensity(self) -> None:
        em1 = wig.emission_measure_from_halpha_rayleigh(2.0, temp_k=9000.0)
        em2 = wig.emission_measure_from_halpha_rayleigh(10.0, temp_k=9000.0)
        assert math.isclose(em2, 5.0 * em1, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("intensity", "temp_k"),
        [(0.5, 6000.0), (1.0, 1.0e4), (15.3, 1.2e4)],
    )
    def test_round_trip_em_rayleigh(self, intensity: float, temp_k: float) -> None:
        em = wig.emission_measure_from_halpha_rayleigh(intensity, temp_k=temp_k)
        recovered = wig.halpha_rayleigh_from_emission_measure(em, temp_k=temp_k)
        assert math.isclose(recovered, intensity, rel_tol=1e-14)


class TestDMEMFillingFactorAndDensities:
    """Tests for pulsar DM-EM filling factor, clump density, and RMS density."""

    def test_reynolds_layer_benchmark(self) -> None:
        # Classic Reynolds (1991) sightline: DM=20 pc cm^-3, EM=4 pc cm^-6, L=1000 pc
        fv = wig.volume_filling_factor_dm_em(20.0, 4.0, 1000.0)
        n_c = wig.clump_electron_density_cm3(20.0, 4.0)
        n_rms = wig.rms_electron_density_cm3(4.0, 1000.0)
        n_mean = wig.mean_electron_density_cm3(20.0, 1000.0)

        assert math.isclose(fv, 0.1, rel_tol=1e-15)
        assert math.isclose(n_c, 0.2, rel_tol=1e-15)
        assert math.isclose(n_rms, math.sqrt(0.004), rel_tol=1e-15)
        assert math.isclose(n_mean, 0.02, rel_tol=1e-15)

    def test_uniform_medium_equality_bound(self) -> None:
        # Uniform n_e = 0.05 cm^-3 over L = 500 pc -> DM = 25, EM = 1.25
        fv = wig.volume_filling_factor_dm_em(25.0, 1.25, 500.0)
        n_c = wig.clump_electron_density_cm3(25.0, 1.25)
        n_rms = wig.rms_electron_density_cm3(1.25, 500.0)
        n_mean = wig.mean_electron_density_cm3(25.0, 500.0)

        assert math.isclose(fv, 1.0, rel_tol=1e-15)
        assert math.isclose(n_c, 0.05, rel_tol=1e-15)
        assert math.isclose(n_rms, 0.05, rel_tol=1e-15)
        assert math.isclose(n_mean, 0.05, rel_tol=1e-15)

    @pytest.mark.parametrize(
        ("dm", "em", "length"),
        [
            (20.0, 4.0, 1000.0),
            (35.0, 12.5, 2500.0),
            (10.0, 0.5, 200.0),
            (150.0, 90.0, 5000.0),
            (1.2, 0.08, 400.0),
        ],
    )
    def test_exact_density_identities(self, dm: float, em: float, length: float) -> None:
        fv = wig.volume_filling_factor_dm_em(dm, em, length)
        n_c = wig.clump_electron_density_cm3(dm, em)
        n_rms = wig.rms_electron_density_cm3(em, length)
        n_mean = wig.mean_electron_density_cm3(dm, length)

        assert 0.0 < fv <= 1.0
        # Exact identity: n_e,rms = sqrt(f_v) * n_e,c to < 1e-13
        assert abs(n_rms - math.sqrt(fv) * n_c) / n_rms < 1e-13
        # Exact identity: <n_e> = f_v * n_e,c = sqrt(f_v) * n_e,rms
        assert abs(n_mean - fv * n_c) / n_mean < 1e-13
        assert abs(n_mean - math.sqrt(fv) * n_rms) / n_mean < 1e-13

    def test_cauchy_schwarz_violation_raises(self) -> None:
        # DM^2 = 400 > EM * L = 300
        with pytest.raises(ValueError, match="Cauchy-Schwarz"):
            wig.volume_filling_factor_dm_em(20.0, 0.3, 1000.0)


class TestDIGFractionAndClassification:
    """Tests for Zhang et al. (2017) / Oey et al. (2007) DIG diagnostics."""

    def test_dig_fraction_saturated_at_or_below_threshold(self) -> None:
        assert wig.dig_fraction_from_halpha_sb(1.0e37) == 1.0
        assert wig.dig_fraction_from_halpha_sb(5.0e38) == 1.0
        assert wig.dig_fraction_from_halpha_sb(1.0e39) == 1.0

    def test_dig_fraction_exact_power_law(self) -> None:
        # At 8 * 10^39 erg s^-1 kpc^-2 with beta = 1/3 -> 8^(-1/3) = 0.5
        f_dig = wig.dig_fraction_from_halpha_sb(8.0e39)
        assert math.isclose(f_dig, 0.5, rel_tol=1e-14)

    def test_dig_fraction_strictly_decreasing_above_threshold(self) -> None:
        sbs = [1.0e39, 2.0e39, 1.0e40, 1.0e41, 1.0e42]
        fracs = [wig.dig_fraction_from_halpha_sb(sb) for sb in sbs]
        for f in fracs:
            assert 0.0 < f <= 1.0
        for earlier, later in zip(fracs, fracs[1:]):
            assert later < earlier

    def test_classify_dig_vs_hii_canonical_threshold(self) -> None:
        assert wig.classify_dig_vs_hii(1.0e38) == "DIG"
        assert wig.classify_dig_vs_hii(1.0e39) == "DIG"
        assert wig.classify_dig_vs_hii(1.0001e39) == "HII"
        assert wig.classify_dig_vs_hii(1.0e41) == "HII"

    def test_classify_dig_vs_hii_custom_threshold(self) -> None:
        assert wig.classify_dig_vs_hii(2.0e39, threshold_erg_s_kpc2=5.0e39) == "DIG"
        assert wig.classify_dig_vs_hii(6.0e39, threshold_erg_s_kpc2=5.0e39) == "HII"


class TestRecombinationPower:
    """Tests for Case B recombination coefficient and Reynolds layer power budget."""

    def test_alpha_b_benchmark_and_temperature_trend(self) -> None:
        alpha_1e4 = wig.case_b_recombination_coeff_cm3_s(1.0e4)
        assert math.isclose(alpha_1e4, 2.59e-13, rel_tol=1e-15)
        assert wig.case_b_recombination_coeff_cm3_s(5.0e3) > alpha_1e4
        assert wig.case_b_recombination_coeff_cm3_s(2.0e4) < alpha_1e4

    def test_milky_way_reynolds_layer_power(self) -> None:
        # Full-disk vertical EM ~ 4.5 pc cm^-6 -> P_ion ~ 7.84e-5 erg s^-1 cm^-2
        # (Reynolds 1990 / Haffner et al. 2009: ~1e-4 erg s^-1 cm^-2)
        p_ion = wig.recombination_power_per_area_erg_s_cm2(4.5, temp_k=1.0e4)
        expected = 2.59e-13 * (4.5 * wig.PC_CM) * (13.6 * wig.EV_ERG)
        assert math.isclose(p_ion, expected, rel_tol=1e-14)
        assert 5.0e-5 < p_ion < 1.2e-4

    def test_power_scalings(self) -> None:
        p1 = wig.recombination_power_per_area_erg_s_cm2(2.0, temp_k=1.0e4, energy_per_ion_ev=13.6)
        p_2em = wig.recombination_power_per_area_erg_s_cm2(
            4.0, temp_k=1.0e4, energy_per_ion_ev=13.6
        )
        p_2e = wig.recombination_power_per_area_erg_s_cm2(
            2.0, temp_k=1.0e4, energy_per_ion_ev=27.2
        )
        p_t = wig.recombination_power_per_area_erg_s_cm2(2.0, temp_k=2.0e4, energy_per_ion_ev=13.6)

        assert math.isclose(p_2em, 2.0 * p1, rel_tol=1e-14)
        assert math.isclose(p_2e, 2.0 * p1, rel_tol=1e-14)
        assert math.isclose(p_t / p1, 2.0 ** (-0.7), rel_tol=1e-14)


class TestSummaries:
    """Tests for frozen dataclass summary helpers."""

    def test_analyze_dm_em_sightline(self) -> None:
        summary = wig.analyze_dm_em_sightline(20.0, 4.0, 1000.0, temp_k=8000.0)
        assert isinstance(summary, wig.WarmIonizedGasSightlineSummary)
        assert math.isclose(summary.volume_filling_factor, 0.1, rel_tol=1e-15)
        assert math.isclose(summary.clump_electron_density_cm3, 0.2, rel_tol=1e-15)
        assert math.isclose(
            summary.rms_electron_density_cm3,
            math.sqrt(summary.volume_filling_factor) * summary.clump_electron_density_cm3,
            rel_tol=1e-14,
        )
        assert math.isclose(
            wig.emission_measure_from_halpha_rayleigh(
                summary.halpha_intensity_rayleigh, temp_k=8000.0
            ),
            4.0,
            rel_tol=1e-14,
        )
        assert math.isclose(
            wig.halpha_sb_cgs_to_rayleigh(summary.halpha_sb_erg_s_cm2_sr),
            summary.halpha_intensity_rayleigh,
            rel_tol=1e-14,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.volume_filling_factor = 0.5  # type: ignore[misc]

    def test_analyze_dig_region(self) -> None:
        dig_summary = wig.analyze_dig_region(5.0e38)
        assert isinstance(dig_summary, wig.DIGDiagnosticSummary)
        assert dig_summary.dig_fraction == 1.0
        assert dig_summary.classification == "DIG"

        hii_summary = wig.analyze_dig_region(8.0e39)
        assert math.isclose(hii_summary.dig_fraction, 0.5, rel_tol=1e-14)
        assert hii_summary.classification == "HII"

        with pytest.raises(dataclasses.FrozenInstanceError):
            hii_summary.dig_fraction = 0.9  # type: ignore[misc]


class TestInputValidation:
    """Strict validation: reject non-positive, non-finite, boolean, and non-numeric inputs."""

    @pytest.mark.parametrize(
        "bad",
        [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1.0", None],
    )
    def test_rejects_invalid_scalars(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            wig.rayleigh_to_halpha_sb_cgs(bad)
        with pytest.raises(ValueError):
            wig.halpha_sb_cgs_to_rayleigh(bad)
        with pytest.raises(ValueError):
            wig.rayleigh_to_halpha_sb_arcsec2(bad)
        with pytest.raises(ValueError):
            wig.halpha_sb_arcsec2_to_rayleigh(bad)
        with pytest.raises(ValueError):
            wig.emission_measure_from_halpha_rayleigh(bad)
        with pytest.raises(ValueError):
            wig.emission_measure_from_halpha_rayleigh(1.0, temp_k=bad)
        with pytest.raises(ValueError):
            wig.halpha_rayleigh_from_emission_measure(bad)
        with pytest.raises(ValueError):
            wig.volume_filling_factor_dm_em(bad, 4.0, 1000.0)
        with pytest.raises(ValueError):
            wig.volume_filling_factor_dm_em(20.0, bad, 1000.0)
        with pytest.raises(ValueError):
            wig.volume_filling_factor_dm_em(20.0, 4.0, bad)
        with pytest.raises(ValueError):
            wig.clump_electron_density_cm3(bad, 4.0)
        with pytest.raises(ValueError):
            wig.clump_electron_density_cm3(20.0, bad)
        with pytest.raises(ValueError):
            wig.rms_electron_density_cm3(bad, 1000.0)
        with pytest.raises(ValueError):
            wig.rms_electron_density_cm3(4.0, bad)
        with pytest.raises(ValueError):
            wig.mean_electron_density_cm3(bad, 1000.0)
        with pytest.raises(ValueError):
            wig.mean_electron_density_cm3(20.0, bad)
        with pytest.raises(ValueError):
            wig.dig_fraction_from_halpha_sb(bad)
        with pytest.raises(ValueError):
            wig.dig_fraction_from_halpha_sb(1.0e39, sigma_0_erg_s_kpc2=bad)
        with pytest.raises(ValueError):
            wig.dig_fraction_from_halpha_sb(1.0e39, power_beta=bad)
        with pytest.raises(ValueError):
            wig.classify_dig_vs_hii(bad)
        with pytest.raises(ValueError):
            wig.classify_dig_vs_hii(1.0e39, threshold_erg_s_kpc2=bad)
        with pytest.raises(ValueError):
            wig.case_b_recombination_coeff_cm3_s(bad)
        with pytest.raises(ValueError):
            wig.recombination_power_per_area_erg_s_cm2(bad)
        with pytest.raises(ValueError):
            wig.recombination_power_per_area_erg_s_cm2(4.0, temp_k=bad)
        with pytest.raises(ValueError):
            wig.recombination_power_per_area_erg_s_cm2(4.0, energy_per_ion_ev=bad)

    def test_all_exports_exist(self) -> None:
        for name in wig.__all__:
            assert hasattr(wig, name)
