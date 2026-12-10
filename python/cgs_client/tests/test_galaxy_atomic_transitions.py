"""Tests for ``cgs_client.galaxy_atomic_transitions``."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.galaxy_atomic_transitions import (
    CGM_LINE_CATALOG,
    EINSTEIN_A_PREFACTOR_A2_S,
    IAU_AIR_VACUUM_CUTOFF_ANGSTROM,
    AtomicTransition,
    air_to_vacuum_wavelength_angstrom,
    einstein_a_from_oscillator_strength_s,
    natural_lorentzian_fwhm_kms,
    observed_wavelength_angstrom,
    oscillator_strength_from_einstein_a,
    redshift_from_wavelengths,
    refractive_index_standard_air,
    vacuum_to_air_wavelength_angstrom,
)

EXPECTED_CATALOG_KEYS = {
    "HI_1215",
    "HI_1025",
    "MgII_2796",
    "MgII_2803",
    "CIV_1548",
    "CIV_1550",
    "OVI_1031",
    "OVI_1037",
    "SiIV_1393",
    "SiIV_1402",
    "SiIII_1206",
    "SiII_1260",
    "CII_1334",
    "NV_1238",
    "NV_1242",
    "NeVIII_770",
    "NeVIII_780",
}


class TestCGMLineCatalog:
    """Validate the curated CGM/IGM resonance line catalog and dataclass."""

    def test_catalog_contains_all_expected_transitions(self) -> None:
        assert set(CGM_LINE_CATALOG.keys()) == EXPECTED_CATALOG_KEYS
        assert len(CGM_LINE_CATALOG) == 17

    def test_catalog_entries_are_valid_and_key_matched(self) -> None:
        for key, tr in CGM_LINE_CATALOG.items():
            assert isinstance(tr, AtomicTransition)
            assert tr.name == key
            assert tr.lambda_vac_angstrom > 0.0
            assert tr.f_osc > 0.0
            assert tr.gamma_s > 0.0
            assert tr.g_lower > 0.0
            assert tr.g_upper > 0.0

    def test_catalog_is_immutable(self) -> None:
        with pytest.raises(TypeError):
            CGM_LINE_CATALOG["NEW_LINE"] = CGM_LINE_CATALOG["HI_1215"]  # type: ignore[index]

    def test_atomic_transition_is_frozen(self) -> None:
        lya = CGM_LINE_CATALOG["HI_1215"]
        with pytest.raises(dataclasses.FrozenInstanceError):
            lya.f_osc = 0.5  # type: ignore[misc]

    def test_lya_reference_values(self) -> None:
        lya = CGM_LINE_CATALOG["HI_1215"]
        assert lya.ion == "H I"
        assert lya.lambda_vac_angstrom == pytest.approx(1215.6701, rel=0.0, abs=1e-6)
        assert lya.f_osc == pytest.approx(0.4164, rel=0.0, abs=1e-6)
        assert lya.gamma_s == pytest.approx(6.265e8, rel=1e-4)
        assert lya.g_lower == 2.0
        assert lya.g_upper == 6.0

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"name": ""},
            {"name": "   "},
            {"ion": ""},
            {"lambda_vac_angstrom": 0.0},
            {"lambda_vac_angstrom": -1215.67},
            {"f_osc": math.nan},
            {"gamma_s": math.inf},
            {"g_lower": -2.0},
            {"g_upper": 0.0},
        ],
    )
    def test_atomic_transition_validation_rejects_invalid_values(self, kwargs: dict[str, Any]) -> None:
        base: dict[str, Any] = {
            "name": "TEST_1000",
            "ion": "H I",
            "lambda_vac_angstrom": 1000.0,
            "f_osc": 0.1,
            "gamma_s": 1.0e8,
            "g_lower": 2.0,
            "g_upper": 4.0,
        }
        base.update(kwargs)
        with pytest.raises(ValueError):
            AtomicTransition(**base)

    def test_atomic_transition_rejects_bool_fields(self) -> None:
        with pytest.raises(TypeError):
            AtomicTransition(
                name="TEST_1000",
                ion="H I",
                lambda_vac_angstrom=1000.0,
                f_osc=True,
                gamma_s=1.0e8,
                g_lower=2.0,
                g_upper=4.0,
            )


class TestEinsteinAFConversion:
    """Validate Einstein A <-> oscillator strength conversions."""

    def test_lya_einstein_a_matches_literature(self) -> None:
        a_21 = einstein_a_from_oscillator_strength_s(
            f_osc=0.4164,
            lambda_vac_angstrom=1215.6701,
            g_lower=2.0,
            g_upper=6.0,
        )
        assert a_21 == pytest.approx(6.265e8, rel=2e-3)
        assert a_21 == pytest.approx(6.2647e8, rel=5e-4)

    def test_prefactor_matches_cgs_value(self) -> None:
        assert EINSTEIN_A_PREFACTOR_A2_S == pytest.approx(6.670252e15, rel=1e-5)

    def test_single_channel_resonance_lines_match_gamma(self) -> None:
        single_channel = [
            "HI_1215",
            "MgII_2796",
            "MgII_2803",
            "CIV_1548",
            "CIV_1550",
            "OVI_1031",
            "OVI_1037",
            "SiIV_1393",
            "SiIV_1402",
            "SiIII_1206",
            "NV_1238",
            "NV_1242",
            "NeVIII_770",
            "NeVIII_780",
        ]
        for key in single_channel:
            tr = CGM_LINE_CATALOG[key]
            a_ul = einstein_a_from_oscillator_strength_s(tr.f_osc, tr.lambda_vac_angstrom, tr.g_lower, tr.g_upper)
            assert a_ul == pytest.approx(tr.gamma_s, rel=0.01), key

    def test_multi_channel_lines_have_a_less_than_total_gamma(self) -> None:
        # Upper levels of Ly-beta, Si II 1260, and C II 1334 decay via >1 channel.
        for key in ("HI_1025", "SiII_1260", "CII_1334"):
            tr = CGM_LINE_CATALOG[key]
            a_ul = einstein_a_from_oscillator_strength_s(tr.f_osc, tr.lambda_vac_angstrom, tr.g_lower, tr.g_upper)
            assert 0.0 < a_ul < tr.gamma_s, key

    def test_exact_round_trip_across_all_catalog_transitions(self) -> None:
        for key, tr in CGM_LINE_CATALOG.items():
            a_ul = einstein_a_from_oscillator_strength_s(tr.f_osc, tr.lambda_vac_angstrom, tr.g_lower, tr.g_upper)
            f_back = oscillator_strength_from_einstein_a(a_ul, tr.lambda_vac_angstrom, tr.g_lower, tr.g_upper)
            assert f_back == pytest.approx(tr.f_osc, rel=1e-13), key

    def test_scaling_relations(self) -> None:
        a1 = einstein_a_from_oscillator_strength_s(0.2, 1000.0, 2.0, 4.0)
        a_double_f = einstein_a_from_oscillator_strength_s(0.4, 1000.0, 2.0, 4.0)
        a_double_lam = einstein_a_from_oscillator_strength_s(0.2, 2000.0, 2.0, 4.0)
        a_double_gu = einstein_a_from_oscillator_strength_s(0.2, 1000.0, 2.0, 8.0)
        assert a_double_f == pytest.approx(2.0 * a1, rel=1e-14)
        assert a_double_lam == pytest.approx(0.25 * a1, rel=1e-14)
        assert a_double_gu == pytest.approx(0.5 * a1, rel=1e-14)


class TestVacuumAirConversion:
    """Validate IAU / Morton (2000) vacuum-air wavelength conversion."""

    def test_halpha_vacuum_to_air(self) -> None:
        lam_air = vacuum_to_air_wavelength_angstrom(6564.61)
        assert lam_air == pytest.approx(6562.80, abs=0.01)

    def test_oiii_5007_vacuum_to_air(self) -> None:
        lam_air = vacuum_to_air_wavelength_angstrom(5008.24)
        assert lam_air == pytest.approx(5006.84, abs=0.01)

    def test_mgii_2796_vacuum_to_air(self) -> None:
        lam_vac = CGM_LINE_CATALOG["MgII_2796"].lambda_vac_angstrom
        lam_air = vacuum_to_air_wavelength_angstrom(lam_vac)
        assert lam_air == pytest.approx(2795.528, abs=0.005)
        assert lam_air < lam_vac

    @pytest.mark.parametrize("lam_uv", [770.409, 1031.9261, 1215.6701, 1548.2041, 1999.99])
    def test_below_2000a_unchanged_per_iau_convention(self, lam_uv: float) -> None:
        assert refractive_index_standard_air(lam_uv) == 1.0
        assert vacuum_to_air_wavelength_angstrom(lam_uv) == lam_uv
        assert air_to_vacuum_wavelength_angstrom(lam_uv) == lam_uv

    @pytest.mark.parametrize(
        "lam_vac",
        [2001.0, 2796.3543, 3727.092, 4862.683, 5008.24, 6564.61, 8500.36, 12821.59, 25000.0],
    )
    def test_round_trip_vac_to_air_to_vac_sub_picometer(self, lam_vac: float) -> None:
        lam_air = vacuum_to_air_wavelength_angstrom(lam_vac)
        lam_vac_back = air_to_vacuum_wavelength_angstrom(lam_air)
        assert lam_vac_back == pytest.approx(lam_vac, abs=1e-10)

    @pytest.mark.parametrize("lam_air", [2000.0, 2795.528, 5006.84, 6562.80, 10000.0])
    def test_round_trip_air_to_vac_to_air_sub_picometer(self, lam_air: float) -> None:
        lam_vac = air_to_vacuum_wavelength_angstrom(lam_air)
        assert lam_vac > lam_air
        lam_air_back = vacuum_to_air_wavelength_angstrom(lam_vac)
        assert lam_air_back == pytest.approx(lam_air, abs=1e-10)

    def test_normal_dispersion_above_cutoff(self) -> None:
        n_2000 = refractive_index_standard_air(IAU_AIR_VACUUM_CUTOFF_ANGSTROM)
        n_5000 = refractive_index_standard_air(5000.0)
        n_10000 = refractive_index_standard_air(10000.0)
        assert n_2000 > n_5000 > n_10000 > 1.0


class TestRedshiftConversions:
    """Validate observed wavelength and spectroscopic redshift conversions."""

    def test_zero_redshift_identity(self) -> None:
        lya = CGM_LINE_CATALOG["HI_1215"].lambda_vac_angstrom
        assert observed_wavelength_angstrom(lya, 0.0) == lya
        assert redshift_from_wavelengths(lya, lya) == 0.0

    @pytest.mark.parametrize("z", [0.0, 0.05, 0.25, 1.0, 2.345, 6.5, 11.2])
    def test_exact_round_trip(self, z: float) -> None:
        lam_rest = CGM_LINE_CATALOG["CIV_1548"].lambda_vac_angstrom
        lam_obs = observed_wavelength_angstrom(lam_rest, z)
        z_back = redshift_from_wavelengths(lam_obs, lam_rest)
        assert z_back == pytest.approx(z, rel=1e-14, abs=1e-15)

    def test_slight_blueshift_allowed_in_redshift_from_wavelengths(self) -> None:
        z = redshift_from_wavelengths(1214.0, 1215.6701)
        assert -1.0 < z < 0.0


class TestNaturalLorentzianFWHM:
    """Validate natural radiative-damping Lorentzian FWHM in km/s."""

    def test_lya_natural_fwhm(self) -> None:
        lya = CGM_LINE_CATALOG["HI_1215"]
        fwhm = natural_lorentzian_fwhm_kms(lya.lambda_vac_angstrom, lya.gamma_s)
        expected = lya.gamma_s * (lya.lambda_vac_angstrom * 1e-13) / (2.0 * math.pi)
        assert fwhm == pytest.approx(expected, rel=1e-14)
        assert fwhm == pytest.approx(0.0121215, rel=1e-4)

    def test_catalog_natural_fwhms_positive_and_finite(self) -> None:
        for key, tr in CGM_LINE_CATALOG.items():
            fwhm = natural_lorentzian_fwhm_kms(tr.lambda_vac_angstrom, tr.gamma_s)
            assert math.isfinite(fwhm) and fwhm > 0.0, key

    def test_linear_scaling(self) -> None:
        base = natural_lorentzian_fwhm_kms(1000.0, 1.0e8)
        assert natural_lorentzian_fwhm_kms(2000.0, 1.0e8) == pytest.approx(2.0 * base, rel=1e-14)
        assert natural_lorentzian_fwhm_kms(1000.0, 3.0e8) == pytest.approx(3.0 * base, rel=1e-14)


class TestInputValidation:
    """Ensure strict validation rejects non-positive, non-finite, and bool inputs."""

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf])
    def test_positive_float_rejections(self, bad: float) -> None:
        with pytest.raises(ValueError):
            einstein_a_from_oscillator_strength_s(bad, 1215.67, 2.0, 6.0)
        with pytest.raises(ValueError):
            einstein_a_from_oscillator_strength_s(0.4, bad, 2.0, 6.0)
        with pytest.raises(ValueError):
            einstein_a_from_oscillator_strength_s(0.4, 1215.67, bad, 6.0)
        with pytest.raises(ValueError):
            einstein_a_from_oscillator_strength_s(0.4, 1215.67, 2.0, bad)
        with pytest.raises(ValueError):
            oscillator_strength_from_einstein_a(bad, 1215.67, 2.0, 6.0)
        with pytest.raises(ValueError):
            refractive_index_standard_air(bad)
        with pytest.raises(ValueError):
            vacuum_to_air_wavelength_angstrom(bad)
        with pytest.raises(ValueError):
            air_to_vacuum_wavelength_angstrom(bad)
        with pytest.raises(ValueError):
            observed_wavelength_angstrom(bad, 0.5)
        with pytest.raises(ValueError):
            redshift_from_wavelengths(bad, 1215.67)
        with pytest.raises(ValueError):
            redshift_from_wavelengths(2000.0, bad)
        with pytest.raises(ValueError):
            natural_lorentzian_fwhm_kms(bad, 1e8)
        with pytest.raises(ValueError):
            natural_lorentzian_fwhm_kms(1215.67, bad)

    @pytest.mark.parametrize("bad_z", [-0.01, -1.0, math.nan, math.inf, -math.inf])
    def test_redshift_nonnegative_rejection(self, bad_z: float) -> None:
        with pytest.raises(ValueError):
            observed_wavelength_angstrom(1215.67, bad_z)

    @pytest.mark.parametrize("bad_bool", [True, False])
    def test_boolean_rejections(self, bad_bool: bool) -> None:
        with pytest.raises(TypeError):
            einstein_a_from_oscillator_strength_s(bad_bool, 1215.67, 2.0, 6.0)
        with pytest.raises(TypeError):
            oscillator_strength_from_einstein_a(bad_bool, 1215.67, 2.0, 6.0)
        with pytest.raises(TypeError):
            vacuum_to_air_wavelength_angstrom(bad_bool)
        with pytest.raises(TypeError):
            air_to_vacuum_wavelength_angstrom(bad_bool)
        with pytest.raises(TypeError):
            observed_wavelength_angstrom(1215.67, bad_bool)
        with pytest.raises(TypeError):
            redshift_from_wavelengths(bad_bool, 1215.67)
        with pytest.raises(TypeError):
            natural_lorentzian_fwhm_kms(1215.67, bad_bool)

    def test_non_numeric_string_rejection(self) -> None:
        with pytest.raises(TypeError):
            vacuum_to_air_wavelength_angstrom("not-a-number")  # type: ignore[arg-type]
