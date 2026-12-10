"""Unit tests for pure-Python high-redshift Ly-alpha emitter diagnostics."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

import cgs_client.galaxy_lya_emitters as lya
from cgs_client.galaxy_lya_emitters import (
    CASE_B_LYA_HA_RATIO,
    DEFAULT_LAE_EW_THRESHOLD_ANGSTROM,
    IZOTOV18_VSEP_C0,
    IZOTOV18_VSEP_C1,
    IZOTOV18_VSEP_C2,
    KENNICUTT_EVANS12_HA_C_ERG_S_PER_SFR,
    SPEED_OF_LIGHT_KMS,
    LyaEmitterDiagnostics,
    LyaPeakDiagnostics,
    evaluate_lya_emitter,
    evaluate_lya_peak_diagnostics,
    is_classical_lae,
    lya_escape_fraction_from_balmer,
    lya_intrinsic_sfr_msun_yr,
    lya_rest_ew_angstrom,
    lya_surface_brightness_dimming,
    lya_velocity_offset_kms,
    verhamme18_lyc_escape_from_vsep,
)


class TestRestEwAndLaeClassification:
    """Tests for rest-frame Ly-alpha EW and classical LAE selection."""

    def test_zero_redshift_exact(self) -> None:
        assert lya_rest_ew_angstrom(45.5, 0.0) == 45.5
        assert lya_rest_ew_angstrom(0.0, 0.0) == 0.0
        assert lya_rest_ew_angstrom(-12.25, 0.0) == -12.25

    def test_high_redshift_scaling(self) -> None:
        assert math.isclose(lya_rest_ew_angstrom(140.0, 6.0), 20.0, rel_tol=1e-12)
        assert math.isclose(lya_rest_ew_angstrom(100.0, 3.0), 25.0, rel_tol=1e-12)
        assert math.isclose(lya_rest_ew_angstrom(-30.0, 2.0), -10.0, rel_tol=1e-12)

    def test_is_classical_lae_boundary_and_custom_threshold(self) -> None:
        assert is_classical_lae(DEFAULT_LAE_EW_THRESHOLD_ANGSTROM) is True
        assert is_classical_lae(20.0) is True
        assert is_classical_lae(55.0) is True
        assert is_classical_lae(19.9999) is False
        assert is_classical_lae(0.0) is False
        assert is_classical_lae(-15.0) is False
        assert is_classical_lae(15.0, threshold_angstrom=10.0) is True
        assert is_classical_lae(15.0, threshold_angstrom=25.0) is False

    @pytest.mark.parametrize("bad_ew", [math.nan, math.inf, -math.inf, True, False, "20"])
    def test_rest_ew_invalid_ew_obs(self, bad_ew: object) -> None:
        with pytest.raises(ValueError):
            lya_rest_ew_angstrom(bad_ew, 3.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_z", [-0.01, -1.0, math.nan, math.inf, True, False])
    def test_rest_ew_invalid_redshift(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            lya_rest_ew_angstrom(100.0, bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_thr", [0.0, -20.0, math.nan, math.inf, True, False])
    def test_is_classical_lae_invalid_threshold(self, bad_thr: object) -> None:
        with pytest.raises(ValueError):
            is_classical_lae(30.0, threshold_angstrom=bad_thr)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_ew", [math.nan, math.inf, -math.inf, True, False])
    def test_is_classical_lae_invalid_ew(self, bad_ew: object) -> None:
        with pytest.raises(ValueError):
            is_classical_lae(bad_ew)  # type: ignore[arg-type]


class TestCaseBEscapeFractionAndSfr:
    """Tests for Case B L_Lya/L_Ha escape fraction and intrinsic SFR."""

    def test_escape_fraction_exact_unity_at_case_b(self) -> None:
        l_ha = 1.0e41
        l_lya = CASE_B_LYA_HA_RATIO * l_ha
        assert lya_escape_fraction_from_balmer(l_lya, l_ha) == 1.0

    def test_escape_fraction_typical_and_unclamped(self) -> None:
        l_ha = 2.0e41
        l_lya_5pct = 0.05 * 8.7 * l_ha
        assert math.isclose(
            lya_escape_fraction_from_balmer(l_lya_5pct, l_ha), 0.05, rel_tol=1e-12
        )
        # Empirical ratio > 1 (e.g. collisional excitation / anisotropic scattering)
        l_lya_high = 10.0 * l_ha
        assert math.isclose(
            lya_escape_fraction_from_balmer(l_lya_high, l_ha), 10.0 / 8.7, rel_tol=1e-12
        )

    def test_escape_fraction_custom_case_b_ratio(self) -> None:
        assert lya_escape_fraction_from_balmer(8.1e42, 1.0e42, case_b_ratio=8.1) == 1.0

    def test_intrinsic_sfr_case_b_calibration(self) -> None:
        # 1 Msun/yr corresponds to 8.7 * 1.86e41 = 1.6182e42 erg/s at f_esc = 1
        l_unit_sfr = CASE_B_LYA_HA_RATIO * KENNICUTT_EVANS12_HA_C_ERG_S_PER_SFR
        assert math.isclose(l_unit_sfr, 1.6182e42, rel_tol=1e-12)
        assert math.isclose(lya_intrinsic_sfr_msun_yr(l_unit_sfr), 1.0, rel_tol=1e-12)
        # Inverse scaling with f_esc_lya
        assert math.isclose(
            lya_intrinsic_sfr_msun_yr(l_unit_sfr, f_esc_lya=0.2), 5.0, rel_tol=1e-12
        )

    def test_escape_fraction_and_sfr_round_trip(self) -> None:
        l_ha_int = 5.0e41
        f_esc_true = 0.15
        l_lya_obs = f_esc_true * CASE_B_LYA_HA_RATIO * l_ha_int

        f_esc = lya_escape_fraction_from_balmer(l_lya_obs, l_ha_int)
        sfr_from_lya = lya_intrinsic_sfr_msun_yr(l_lya_obs, f_esc_lya=f_esc)
        sfr_from_ha = l_ha_int / KENNICUTT_EVANS12_HA_C_ERG_S_PER_SFR
        assert math.isclose(f_esc, f_esc_true, rel_tol=1e-12)
        assert math.isclose(sfr_from_lya, sfr_from_ha, rel_tol=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -1.0e41, math.nan, math.inf, True, False])
    def test_escape_fraction_validation(self, bad: object) -> None:
        with pytest.raises(ValueError):
            lya_escape_fraction_from_balmer(bad, 1.0e41)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            lya_escape_fraction_from_balmer(1.0e42, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            lya_escape_fraction_from_balmer(1.0e42, 1.0e41, case_b_ratio=bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_fesc", [0.0, -0.1, 1.0001, 2.0, math.nan, math.inf, True, False])
    def test_sfr_invalid_f_esc(self, bad_fesc: object) -> None:
        with pytest.raises(ValueError):
            lya_intrinsic_sfr_msun_yr(1.0e42, f_esc_lya=bad_fesc)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_pos", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_sfr_invalid_positive_args(self, bad_pos: object) -> None:
        with pytest.raises(ValueError):
            lya_intrinsic_sfr_msun_yr(bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            lya_intrinsic_sfr_msun_yr(1.0e42, case_b_ratio=bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            lya_intrinsic_sfr_msun_yr(1.0e42, c_ha_erg_s_per_sfr=bad_pos)  # type: ignore[arg-type]


class TestVerhamme18LycEscapeFromVsep:
    """Tests for Izotov+18 Eq. 2 / Verhamme+18 LyC escape from peak separation."""

    def test_analytic_values(self) -> None:
        for v_sep in (150.0, 200.0, 250.0, 300.0, 400.0, 500.0):
            expected = (
                IZOTOV18_VSEP_C2 / (v_sep**2)
                - IZOTOV18_VSEP_C1 / v_sep
                + IZOTOV18_VSEP_C0
            )
            assert math.isclose(
                verhamme18_lyc_escape_from_vsep(v_sep), expected, rel_tol=1e-12
            )

    def test_physical_leakage_regimes(self) -> None:
        # Narrow peak separation (<= 250 km/s) -> high LyC leakage
        f_150 = verhamme18_lyc_escape_from_vsep(150.0)
        f_200 = verhamme18_lyc_escape_from_vsep(200.0)
        f_250 = verhamme18_lyc_escape_from_vsep(250.0)
        # Wide peak separation (>= 500 km/s) -> low LyC leakage
        f_500 = verhamme18_lyc_escape_from_vsep(500.0)

        assert f_150 > f_200 > f_250 > f_500
        assert f_150 > 0.80
        assert f_250 > 0.15
        assert f_500 < 0.02

    def test_clamping_and_extreme_separations(self) -> None:
        # Very narrow separations saturate cleanly at 1.0 without overflow
        assert verhamme18_lyc_escape_from_vsep(139.0) == 1.0
        assert verhamme18_lyc_escape_from_vsep(100.0) == 1.0
        assert verhamme18_lyc_escape_from_vsep(1.0e-200) == 1.0
        # Always bounded in [0, 1]
        for v_sep in (1.0, 50.0, 140.0, 300.0, 615.0, 1000.0, 1.0e6):
            val = verhamme18_lyc_escape_from_vsep(v_sep)
            assert 0.0 <= val <= 1.0

    @pytest.mark.parametrize("bad_v", [0.0, -100.0, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_v_sep(self, bad_v: object) -> None:
        with pytest.raises(ValueError):
            verhamme18_lyc_escape_from_vsep(bad_v)  # type: ignore[arg-type]


class TestVelocityOffsetAndSurfaceBrightnessDimming:
    """Tests for systemic Ly-alpha velocity offset and Tolman dimming."""

    def test_velocity_offset_zero_at_systemic(self) -> None:
        assert lya_velocity_offset_kms(0.0, 0.0) == 0.0
        assert lya_velocity_offset_kms(3.5, 3.5) == 0.0

    def test_velocity_offset_outflow_and_inflow(self) -> None:
        # Redshifted peak -> positive offset (galactic outflow)
        dv_outflow = lya_velocity_offset_kms(3.004, 3.0)
        assert math.isclose(dv_outflow, SPEED_OF_LIGHT_KMS * 0.001, rel_tol=1e-12)
        assert dv_outflow > 0.0

        # Blueshifted peak -> negative offset (inflow)
        dv_inflow = lya_velocity_offset_kms(2.996, 3.0)
        assert math.isclose(dv_inflow, -SPEED_OF_LIGHT_KMS * 0.001, rel_tol=1e-12)
        assert dv_inflow < 0.0

    @pytest.mark.parametrize("bad_z", [-0.1, math.nan, math.inf, True, False])
    def test_velocity_offset_validation(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            lya_velocity_offset_kms(bad_z, 2.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            lya_velocity_offset_kms(2.0, bad_z)  # type: ignore[arg-type]

    def test_surface_brightness_dimming_exact_at_z_zero(self) -> None:
        assert lya_surface_brightness_dimming(1.5e-16, 0.0) == 1.5e-16
        assert lya_surface_brightness_dimming(0.0, 0.0) == 0.0

    def test_surface_brightness_dimming_tolman_law(self) -> None:
        sb0 = 1.0e-15
        assert math.isclose(lya_surface_brightness_dimming(sb0, 1.0), sb0 / 16.0, rel_tol=1e-12)
        assert math.isclose(lya_surface_brightness_dimming(sb0, 3.0), sb0 / 256.0, rel_tol=1e-12)
        assert math.isclose(lya_surface_brightness_dimming(sb0, 6.0), sb0 / 2401.0, rel_tol=1e-12)
        assert lya_surface_brightness_dimming(0.0, 5.0) == 0.0

    @pytest.mark.parametrize("bad", [-1.0e-17, math.nan, math.inf, True, False])
    def test_surface_brightness_dimming_validation(self, bad: object) -> None:
        with pytest.raises(ValueError):
            lya_surface_brightness_dimming(bad, 2.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            lya_surface_brightness_dimming(1.0e-17, bad)  # type: ignore[arg-type]


class TestDiagnosticDataclassesAndEvaluators:
    """Tests for frozen dataclasses and high-level evaluators."""

    def test_evaluate_lya_peak_diagnostics_single_and_double_peak(self) -> None:
        single = evaluate_lya_peak_diagnostics(3.004, 3.0)
        assert isinstance(single, LyaPeakDiagnostics)
        assert single.z_sys == 3.0
        assert single.z_lya == 3.004
        assert math.isclose(single.v_offset_kms, SPEED_OF_LIGHT_KMS * 0.001, rel_tol=1e-12)
        assert single.v_peak_sep_kms is None
        assert single.f_esc_lyc is None

        double = evaluate_lya_peak_diagnostics(3.002, 3.0, v_peak_sep_kms=200.0)
        assert double.v_peak_sep_kms == 200.0
        assert double.f_esc_lyc is not None
        assert math.isclose(
            double.f_esc_lyc, verhamme18_lyc_escape_from_vsep(200.0), rel_tol=1e-12
        )

        with pytest.raises(FrozenInstanceError):
            double.z_sys = 4.0  # type: ignore[misc]

    def test_evaluate_lya_emitter_with_f_esc_and_kinematics(self) -> None:
        diag = evaluate_lya_emitter(
            ew_obs_angstrom=240.0,
            redshift=5.0,
            l_lya_obs_erg_s=3.2364e42,
            f_esc_lya=0.2,
            z_lya=5.004,
            v_peak_sep_kms=220.0,
        )
        assert isinstance(diag, LyaEmitterDiagnostics)
        assert math.isclose(diag.ew_rest_angstrom, 40.0, rel_tol=1e-12)
        assert diag.is_classical_lae is True
        assert diag.f_esc_lya == 0.2
        assert math.isclose(diag.sfr_lya_msun_yr, 10.0, rel_tol=1e-12)
        assert diag.v_offset_kms is not None
        assert diag.v_offset_kms > 0.0
        assert diag.v_peak_sep_kms == 220.0
        assert diag.f_esc_lyc is not None
        assert diag.f_esc_lyc > 0.25

        with pytest.raises(FrozenInstanceError):
            diag.redshift = 6.0  # type: ignore[misc]

    def test_evaluate_lya_emitter_from_balmer_including_super_unity(self) -> None:
        l_ha = 1.86e41  # 1 Msun/yr intrinsic
        l_lya = 10.0 * l_ha  # empirical f_esc = 10 / 8.7 > 1
        diag = evaluate_lya_emitter(
            ew_obs_angstrom=60.0,
            redshift=2.0,
            l_lya_obs_erg_s=l_lya,
            l_ha_intrinsic_erg_s=l_ha,
        )
        assert math.isclose(diag.ew_rest_angstrom, 20.0, rel_tol=1e-12)
        assert diag.is_classical_lae is True
        assert math.isclose(diag.f_esc_lya, 10.0 / 8.7, rel_tol=1e-12)
        assert math.isclose(diag.sfr_lya_msun_yr, 1.0, rel_tol=1e-12)
        assert diag.v_offset_kms is None
        assert diag.v_peak_sep_kms is None
        assert diag.f_esc_lyc is None

    def test_evaluate_lya_emitter_rejects_both_f_esc_and_l_ha(self) -> None:
        with pytest.raises(ValueError, match="at most one"):
            evaluate_lya_emitter(
                ew_obs_angstrom=100.0,
                redshift=3.0,
                l_lya_obs_erg_s=1.0e42,
                f_esc_lya=0.1,
                l_ha_intrinsic_erg_s=1.0e41,
            )

    def test_module_all_exports(self) -> None:
        for name in lya.__all__:
            assert hasattr(lya, name)
