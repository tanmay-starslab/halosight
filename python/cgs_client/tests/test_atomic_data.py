"""Unit tests for cgs_client.atomic_data (Morton 2003 catalog & Doppler broadening)."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.atomic_data import (
    ATOMIC_TRANSITIONS,
    TWO_KB_OVER_U_KMS2_PER_K,
    AtomicTransition,
    DoubletSaturationDiagnostic,
    decompose_doppler_b_kms,
    doublet_saturation_diagnostic,
    get_transition,
    list_transitions,
    thermal_doppler_b_kms,
    two_ion_temperature_and_turbulence,
)


class TestAtomicCatalog:
    """Verify Morton (2003) / cgs-core atomic constants and lookup helpers."""

    def test_all_16_canonical_cgm_ions_present(self) -> None:
        expected_ions = {
            "H I",
            "O I",
            "Mg II",
            "Fe II",
            "Si II",
            "C II",
            "Si III",
            "C III",
            "Si IV",
            "C IV",
            "N V",
            "O VI",
            "Ne VIII",
            "O VII",
            "O VIII",
            "Fe XVII",
        }
        present_ions = {t.ion for t in ATOMIC_TRANSITIONS}
        assert expected_ions.issubset(present_ions)
        assert list_transitions() == ATOMIC_TRANSITIONS

    @pytest.mark.parametrize(
        ("name", "ion", "lambda_rest_a", "f_osc", "gamma_s", "mass_amu"),
        [
            ("HI_1216", "H I", 1215.6701, 0.4164, 6.265e8, 1.00794),
            ("HI_1026", "H I", 1025.7223, 0.07912, 1.897e8, 1.00794),
            ("OVI_1032", "O VI", 1031.9261, 0.1325, 4.149e8, 15.9994),
            ("OVI_1038", "O VI", 1037.6167, 0.06580, 4.076e8, 15.9994),
            ("CIV_1548", "C IV", 1548.2040, 0.1899, 2.643e8, 12.0107),
            ("CIV_1551", "C IV", 1550.7810, 0.09475, 2.628e8, 12.0107),
            ("MgII_2796", "Mg II", 2796.3543, 0.6155, 2.625e8, 24.305),
            ("MgII_2803", "Mg II", 2803.5315, 0.3058, 2.595e8, 24.305),
            ("SiIV_1394", "Si IV", 1393.7602, 0.5130, 8.80e8, 28.0855),
            ("SiIV_1403", "Si IV", 1402.7729, 0.2540, 8.62e8, 28.0855),
            ("NV_1239", "N V", 1238.8210, 0.1560, 3.40e8, 14.0067),
            ("NV_1243", "N V", 1242.8040, 0.07770, 3.37e8, 14.0067),
            ("CII_1335", "C II", 1334.5323, 0.1278, 2.88e8, 12.0107),
            ("CIII_977", "C III", 977.0201, 0.7570, 1.76e9, 12.0107),
            ("SiII_1260", "Si II", 1260.4221, 1.180, 2.95e9, 28.0855),
            ("SiIII_1206", "Si III", 1206.5000, 1.630, 2.48e9, 28.0855),
            ("FeII_2600", "Fe II", 2600.1729, 0.2394, 2.70e8, 55.845),
            ("NeVIII_770", "Ne VIII", 770.4090, 0.1030, 5.79e8, 20.1797),
            ("NeVIII_780", "Ne VIII", 780.3240, 0.05050, 5.57e8, 20.1797),
            ("OVII_21.6", "O VII", 21.6019, 0.6960, 3.31e12, 15.9994),
            ("OVIII_18.97", "O VIII", 18.9689, 0.4160, 2.57e12, 15.9994),
        ],
    )
    def test_morton_and_core_constants_exact(
        self,
        name: str,
        ion: str,
        lambda_rest_a: float,
        f_osc: float,
        gamma_s: float,
        mass_amu: float,
    ) -> None:
        tr = get_transition(name)
        assert tr.name == name
        assert tr.ion == ion
        assert tr.lambda_rest_a == pytest.approx(lambda_rest_a, rel=0.0, abs=1e-12)
        assert tr.f_osc == pytest.approx(f_osc, rel=0.0, abs=1e-12)
        assert tr.gamma_s == pytest.approx(gamma_s, rel=0.0, abs=1e-12)
        assert tr.atomic_mass_amu == pytest.approx(mass_amu, rel=0.0, abs=1e-12)
        assert tr.reference

    @pytest.mark.parametrize(
        ("strong_name", "weak_name"),
        [
            ("OVI_1032", "OVI_1038"),
            ("CIV_1548", "CIV_1551"),
            ("MgII_2796", "MgII_2803"),
            ("SiIV_1394", "SiIV_1403"),
            ("NV_1239", "NV_1243"),
            ("NeVIII_770", "NeVIII_780"),
        ],
    )
    def test_resonance_doublet_2_to_1_oscillator_strength_ratios(
        self,
        strong_name: str,
        weak_name: str,
    ) -> None:
        strong = get_transition(strong_name)
        weak = get_transition(weak_name)
        assert strong.ion == weak.ion
        assert strong.lambda_rest_a < weak.lambda_rest_a
        f_ratio = strong.f_osc / weak.f_osc
        assert f_ratio == pytest.approx(2.0, rel=0.025)

    def test_transition_is_frozen_dataclass(self) -> None:
        lya = get_transition("HI_1216")
        assert isinstance(lya, AtomicTransition)
        with pytest.raises(dataclasses.FrozenInstanceError):
            lya.f_osc = 1.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        ("query", "expected_name"),
        [
            ("HI_1216", "HI_1216"),
            ("hi_1215", "HI_1216"),
            ("H I 1215.67", "HI_1216"),
            ("LyA", "HI_1216"),
            ("ly-beta", "HI_1026"),
            ("o vi 1031.93", "OVI_1032"),
            ("O VI 1038", "OVI_1038"),
            ("c-iv-1548", "CIV_1548"),
            ("Mg II 2796.35", "MgII_2796"),
            ("SiIII_1207", "SiIII_1206"),
            ("OVII_21", "OVII_21.6"),
        ],
    )
    def test_get_transition_aliases_and_normalization(self, query: str, expected_name: str) -> None:
        assert get_transition(query).name == expected_name

    def test_get_transition_errors(self) -> None:
        with pytest.raises(KeyError):
            get_transition("Unobtainium_9999")
        with pytest.raises(ValueError):
            get_transition("")
        with pytest.raises(ValueError):
            get_transition("   ")
        with pytest.raises(ValueError):
            get_transition(123)  # type: ignore[arg-type]

    def test_list_transitions_filtering(self) -> None:
        ovi = list_transitions("O VI")
        assert [t.name for t in ovi] == ["OVI_1032", "OVI_1038"]
        assert list_transitions("ovi") == ovi
        assert list_transitions("o_vi") == ovi
        assert list_transitions("NonExistentIon") == ()
        with pytest.raises(ValueError):
            list_transitions("")
        with pytest.raises(ValueError):
            list_transitions(42)  # type: ignore[arg-type]


class TestThermalAndNonThermalBroadening:
    """Verify thermal_doppler_b_kms, decompose_doppler_b_kms, and two-ion solver."""

    def test_hi_thermal_doppler_width_at_1e4_k(self) -> None:
        hi = get_transition("HI_1216")
        b_th = thermal_doppler_b_kms(1.0e4, hi.atomic_mass_amu)
        # Canonical CGM benchmark: H I at T = 10^4 K has b_th ~= 12.85 km/s (12.844 km/s using standard atomic mass).
        assert b_th == pytest.approx(12.844427, rel=1e-5)
        assert abs(b_th - 12.85) < 0.01

    def test_thermal_doppler_scaling_and_zero_temp(self) -> None:
        hi_mass = get_transition("HI_1216").atomic_mass_amu
        ovi_mass = get_transition("OVI_1032").atomic_mass_amu
        b_hi_1e4 = thermal_doppler_b_kms(1.0e4, hi_mass)
        b_hi_4e4 = thermal_doppler_b_kms(4.0e4, hi_mass)
        b_ovi_1e4 = thermal_doppler_b_kms(1.0e4, ovi_mass)

        assert b_hi_4e4 == pytest.approx(2.0 * b_hi_1e4, rel=1e-12)
        assert b_ovi_1e4 == pytest.approx(b_hi_1e4 * math.sqrt(hi_mass / ovi_mass), rel=1e-12)
        assert thermal_doppler_b_kms(0.0, hi_mass) == 0.0

    @pytest.mark.parametrize(
        ("temp_k", "mass_amu"),
        [
            (-1.0, 1.00794),
            (1.0e4, 0.0),
            (1.0e4, -12.0),
            (float("nan"), 1.0),
            (float("inf"), 1.0),
            (1.0e4, float("inf")),
            (True, 1.0),
            (1.0e4, False),
        ],
    )
    def test_thermal_doppler_invalid_inputs(self, temp_k: float, mass_amu: float) -> None:
        with pytest.raises(ValueError):
            thermal_doppler_b_kms(temp_k, mass_amu)

    def test_decompose_doppler_b_kms_quadrature_and_pure_thermal(self) -> None:
        civ = get_transition("CIV_1548")
        temp_k = 1.0e5
        b_nt_true = 14.5
        b_th_true = thermal_doppler_b_kms(temp_k, civ.atomic_mass_amu)
        b_tot = math.hypot(b_th_true, b_nt_true)

        b_th, b_nt = decompose_doppler_b_kms(b_tot, temp_k, civ.atomic_mass_amu)
        assert b_th == pytest.approx(b_th_true, rel=1e-12)
        assert b_nt == pytest.approx(b_nt_true, rel=1e-12)

        # Pure thermal limit should return b_nt == 0.0 without floating-point domain error.
        b_th_only, b_nt_zero = decompose_doppler_b_kms(b_th_true, temp_k, civ.atomic_mass_amu)
        assert b_th_only == pytest.approx(b_th_true, rel=1e-12)
        assert b_nt_zero == 0.0

    def test_decompose_doppler_b_kms_physical_and_invalid_guards(self) -> None:
        hi = get_transition("HI_1216")
        # At T = 10^4 K, H I b_th ~= 12.84 km/s; b_tot = 10.0 km/s is unphysical.
        with pytest.raises(ValueError, match="cannot be smaller than thermal Doppler width"):
            decompose_doppler_b_kms(10.0, 1.0e4, hi.atomic_mass_amu)

        with pytest.raises(ValueError):
            decompose_doppler_b_kms(-5.0, 1.0e4, hi.atomic_mass_amu)
        with pytest.raises(ValueError):
            decompose_doppler_b_kms(float("nan"), 1.0e4, hi.atomic_mass_amu)
        with pytest.raises(ValueError):
            decompose_doppler_b_kms(True, 1.0e4, hi.atomic_mass_amu)

    @pytest.mark.parametrize(
        ("ion1", "ion2", "temp_true", "b_nt_true"),
        [
            ("HI_1216", "OVI_1032", 3.0e5, 18.0),
            ("HI_1216", "CIV_1548", 2.5e4, 12.0),
            ("CIV_1548", "SiIV_1394", 8.0e4, 9.5),
            ("HI_1216", "MgII_2796", 1.2e4, 0.0),  # Pure thermal limit
            ("HI_1216", "OVI_1032", 0.0, 22.0),  # Pure turbulence limit
        ],
    )
    def test_two_ion_exact_recovery_and_order_invariance(
        self,
        ion1: str,
        ion2: str,
        temp_true: float,
        b_nt_true: float,
    ) -> None:
        t1 = get_transition(ion1)
        t2 = get_transition(ion2)
        b1 = math.sqrt(TWO_KB_OVER_U_KMS2_PER_K * temp_true / t1.atomic_mass_amu + b_nt_true**2)
        b2 = math.sqrt(TWO_KB_OVER_U_KMS2_PER_K * temp_true / t2.atomic_mass_amu + b_nt_true**2)

        temp_est, b_nt_est = two_ion_temperature_and_turbulence(
            b1, t1.atomic_mass_amu, b2, t2.atomic_mass_amu
        )
        assert temp_est == pytest.approx(temp_true, rel=1e-10, abs=1e-9)
        assert b_nt_est == pytest.approx(b_nt_true, rel=1e-10, abs=1e-9)

        # Swapping ion order must give identical results.
        temp_rev, b_nt_rev = two_ion_temperature_and_turbulence(
            b2, t2.atomic_mass_amu, b1, t1.atomic_mass_amu
        )
        assert temp_rev == pytest.approx(temp_est, rel=1e-12, abs=1e-12)
        assert b_nt_rev == pytest.approx(b_nt_est, rel=1e-12, abs=1e-12)

    def test_two_ion_non_physical_and_invalid_guards(self) -> None:
        m_hi = get_transition("HI_1216").atomic_mass_amu
        m_ovi = get_transition("OVI_1032").atomic_mass_amu

        # Degenerate masses (same element)
        with pytest.raises(ValueError, match="distinct atomic masses"):
            two_ion_temperature_and_turbulence(20.0, m_ovi, 18.0, m_ovi)

        # Heavier ion broader than lighter ion -> T < 0
        with pytest.raises(ValueError, match="cannot be broader"):
            two_ion_temperature_and_turbulence(15.0, m_hi, 25.0, m_ovi)

        # b_light / b_heavy > sqrt(m_heavy / m_light) -> b_nt^2 < 0
        with pytest.raises(ValueError, match="negative b_nt"):
            two_ion_temperature_and_turbulence(50.0, m_hi, 5.0, m_ovi)

        # Non-positive / non-finite / bool inputs
        for bad in (0.0, -10.0, float("nan"), float("inf"), True):
            with pytest.raises(ValueError):
                two_ion_temperature_and_turbulence(bad, m_hi, 15.0, m_ovi)
            with pytest.raises(ValueError):
                two_ion_temperature_and_turbulence(25.0, bad, 15.0, m_ovi)


class TestDoubletSaturationDiagnostic:
    """Verify doublet EW ratio saturation classification and input guards."""

    def test_optically_thin_partially_saturated_and_saturated_regimes(self) -> None:
        thin = doublet_saturation_diagnostic(100.0, 50.0)
        assert isinstance(thin, DoubletSaturationDiagnostic)
        assert thin.doublet_ratio == pytest.approx(2.0)
        assert thin.f_ratio == pytest.approx(2.0)
        assert thin.regime == "optically_thin"
        assert thin.is_saturated is False
        assert thin.saturation_fraction == pytest.approx(0.0)

        partial = doublet_saturation_diagnostic(150.0, 100.0)
        assert partial.doublet_ratio == pytest.approx(1.5)
        assert partial.regime == "partially_saturated"
        assert partial.is_saturated is True
        assert partial.saturation_fraction == pytest.approx(0.5)

        sat = doublet_saturation_diagnostic(200.0, 200.0)
        assert sat.doublet_ratio == pytest.approx(1.0)
        assert sat.regime == "saturated"
        assert sat.is_saturated is True
        assert sat.saturation_fraction == pytest.approx(1.0)

    def test_noisy_measurements_and_custom_f_ratio(self) -> None:
        # Measurement noise slightly above f_ratio or slightly below 1.0 stays clamped cleanly.
        noisy_thin = doublet_saturation_diagnostic(104.0, 50.0)
        assert noisy_thin.regime == "optically_thin"
        assert noisy_thin.saturation_fraction == 0.0

        noisy_sat = doublet_saturation_diagnostic(98.0, 100.0)
        assert noisy_sat.regime == "saturated"
        assert noisy_sat.saturation_fraction == 1.0

        # Exact Morton (2003) O VI f-ratio
        ovi_strong = get_transition("OVI_1032")
        ovi_weak = get_transition("OVI_1038")
        ovi_f_ratio = ovi_strong.f_osc / ovi_weak.f_osc
        diag = doublet_saturation_diagnostic(80.0 * ovi_f_ratio, 80.0, f_ratio=ovi_f_ratio)
        assert diag.regime == "optically_thin"
        assert diag.saturation_fraction == pytest.approx(0.0, abs=1e-12)

    @pytest.mark.parametrize(
        ("ew_strong", "ew_weak", "f_ratio"),
        [
            (0.0, 50.0, 2.0),
            (-10.0, 50.0, 2.0),
            (100.0, 0.0, 2.0),
            (100.0, -5.0, 2.0),
            (100.0, 50.0, 1.0),
            (100.0, 50.0, 0.5),
            (float("nan"), 50.0, 2.0),
            (100.0, float("inf"), 2.0),
            (True, 50.0, 2.0),
            (100.0, 50.0, False),
        ],
    )
    def test_doublet_saturation_invalid_inputs(
        self,
        ew_strong: float,
        ew_weak: float,
        f_ratio: float,
    ) -> None:
        with pytest.raises(ValueError):
            doublet_saturation_diagnostic(ew_strong, ew_weak, f_ratio=f_ratio)
