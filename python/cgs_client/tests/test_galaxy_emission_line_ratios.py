"""Unit tests for cgs_client.galaxy_emission_line_ratios."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_emission_line_ratios import (
    BACKHAUS22_OHNO_ASYMPTOTE,
    CURTI17_O3N2_INVERT_OH12_MIN,
    CURTI17_OH12_MAX,
    CURTI17_OH12_MIN,
    CURTI17_POLYNOMIALS,
    KAUFFMANN03_NII_ASYMPTOTE,
    KEWLEY01_NII_ASYMPTOTE,
    KEWLEY01_SII_ASYMPTOTE,
    KEWLEY06_SII_MIN_LOG_RATIO,
    PP04_O3N2_INTERCEPT,
    BPTNiiDiagnostic,
    NebularLineIndices,
    OHNOHighZDiagnostic,
    backhaus22_ohno_agn_limit,
    classify_nii_bpt,
    classify_ohno_agn,
    classify_sii_vo87,
    curti17_log10_ratio,
    curti17_o3n2_metallicity_oh12,
    evaluate_nii_bpt,
    evaluate_ohno_diagnostic,
    evaluate_oxygen_indices,
    kauffmann03_nii_bpt_limit,
    kewley01_nii_bpt_limit,
    kewley01_sii_bpt_limit,
    kewley06_sii_seyfert_liner_limit,
    o32_index,
    pp04_o3n2_metallicity_oh12,
    r23_index,
)


class TestBptNiiDiagnostics:
    """Tests for Kauffmann+03, Kewley+01, and BPT-NII classification."""

    def test_kauffmann03_exact_values(self) -> None:
        # At x = -0.56: 0.61 / (-0.56 - 0.05) + 1.30 = 0.61 / -0.61 + 1.30 = 0.30
        assert kauffmann03_nii_bpt_limit(-0.56) == pytest.approx(0.30, rel=1e-12)
        # At x = 0.0: 0.61 / -0.05 + 1.30 = -12.2 + 1.30 = -10.9
        assert kauffmann03_nii_bpt_limit(0.0) == pytest.approx(-10.9, rel=1e-12)

    def test_kewley01_exact_values(self) -> None:
        # At x = -0.14: 0.61 / (-0.14 - 0.47) + 1.19 = -1.0 + 1.19 = 0.19
        assert kewley01_nii_bpt_limit(-0.14) == pytest.approx(0.19, rel=1e-12)
        # At x = 0.0: 0.61 / -0.47 + 1.19
        assert kewley01_nii_bpt_limit(0.0) == pytest.approx(0.61 / -0.47 + 1.19, rel=1e-12)

    def test_kauffmann03_below_kewley01_in_composite_regime(self) -> None:
        # Ka03 (asymptote 1.30) lies below Ke01 (asymptote 1.19) for -1.28 < x < 0.05
        for x in (-1.2, -1.0, -0.5, -0.2, 0.0, 0.04):
            assert kauffmann03_nii_bpt_limit(x) < kewley01_nii_bpt_limit(x)
        # For x < -1.2805, Ke01 is strictly below Ka03; classify_nii_bpt checks Ke01 first
        ke01_low = kewley01_nii_bpt_limit(-2.0)
        assert classify_nii_bpt(-2.0, ke01_low + 0.02) == "agn"
        assert classify_nii_bpt(-2.0, ke01_low - 0.02) == "star_forming"

    def test_bpt_limits_reject_asymptote_and_pole_crossing(self) -> None:
        for bad in (KAUFFMANN03_NII_ASYMPTOTE, 0.05 + 1e-9, 0.5):
            with pytest.raises(ValueError, match="asymptote"):
                kauffmann03_nii_bpt_limit(bad)

        for bad in (KEWLEY01_NII_ASYMPTOTE, 0.47 + 1e-9, 1.0):
            with pytest.raises(ValueError, match="asymptote"):
                kewley01_nii_bpt_limit(bad)

    def test_classify_nii_bpt_all_regions(self) -> None:
        # Pure star-forming galaxy
        assert classify_nii_bpt(-0.8, 0.0) == "star_forming"
        # Composite between Ka03 and Ke01 (x < 0.05)
        ka03 = kauffmann03_nii_bpt_limit(-0.3)
        ke01 = kewley01_nii_bpt_limit(-0.3)
        assert classify_nii_bpt(-0.3, ka03) == "star_forming"
        assert classify_nii_bpt(-0.3, 0.5 * (ka03 + ke01)) == "composite"
        assert classify_nii_bpt(-0.3, ke01) == "composite"
        assert classify_nii_bpt(-0.3, ke01 + 1e-3) == "agn"

        # Between Ka03 and Ke01 asymptotes: 0.05 <= x < 0.47
        ke01_mid = kewley01_nii_bpt_limit(0.2)
        assert classify_nii_bpt(0.05, -2.0) == "composite"
        assert classify_nii_bpt(0.2, ke01_mid - 0.1) == "composite"
        assert classify_nii_bpt(0.2, ke01_mid + 0.1) == "agn"

        # At or past Ke01 asymptote: x >= 0.47 is always AGN
        assert classify_nii_bpt(0.47, -5.0) == "agn"
        assert classify_nii_bpt(0.8, -10.0) == "agn"

    def test_evaluate_nii_bpt_dataclass(self) -> None:
        sf = evaluate_nii_bpt(-0.5, -0.5)
        assert isinstance(sf, BPTNiiDiagnostic)
        assert sf.classification == "star_forming"
        assert sf.kauffmann03_limit == pytest.approx(kauffmann03_nii_bpt_limit(-0.5))
        assert sf.kewley01_limit == pytest.approx(kewley01_nii_bpt_limit(-0.5))
        assert sf.pp04_oh12 == pytest.approx(PP04_O3N2_INTERCEPT)

        comp = evaluate_nii_bpt(0.1, -1.0)
        assert comp.classification == "composite"
        assert comp.kauffmann03_limit is None
        assert comp.kewley01_limit == pytest.approx(kewley01_nii_bpt_limit(0.1))

        agn = evaluate_nii_bpt(0.5, 0.8)
        assert agn.classification == "agn"
        assert agn.kauffmann03_limit is None
        assert agn.kewley01_limit is None

        with pytest.raises(dataclasses.FrozenInstanceError):
            sf.classification = "agn"  # type: ignore[misc]


class TestVo87SiiDiagnostics:
    """Tests for Kewley+01 [S II] and Kewley+06 Seyfert/LINER diagnostics."""

    def test_kewley01_sii_exact_and_asymptote(self) -> None:
        # At x = -0.40: 0.72 / (-0.40 - 0.32) + 1.30 = -1.0 + 1.30 = 0.30
        assert kewley01_sii_bpt_limit(-0.40) == pytest.approx(0.30, rel=1e-12)
        for bad in (KEWLEY01_SII_ASYMPTOTE, 0.5):
            with pytest.raises(ValueError, match="asymptote"):
                kewley01_sii_bpt_limit(bad)

    def test_kewley06_sii_seyfert_liner_limit(self) -> None:
        assert kewley06_sii_seyfert_liner_limit(0.0) == pytest.approx(0.76, rel=1e-12)
        assert kewley06_sii_seyfert_liner_limit(-0.31) == pytest.approx(1.89 * (-0.31) + 0.76, rel=1e-12)
        assert kewley06_sii_seyfert_liner_limit(0.2) == pytest.approx(1.89 * 0.2 + 0.76, rel=1e-12)
        with pytest.raises(ValueError, match="-0.31"):
            kewley06_sii_seyfert_liner_limit(KEWLEY06_SII_MIN_LOG_RATIO - 1e-6)

    def test_classify_sii_vo87_regions(self) -> None:
        assert classify_sii_vo87(-0.6, -0.2) == "star_forming"
        # High [O III]/Hb at low [S II]/Ha (< -0.31) above Ke01 -> Seyfert
        assert classify_sii_vo87(-0.5, 1.0) == "seyfert"
        # Above Ke01 and above Ke06 divider -> Seyfert
        assert classify_sii_vo87(0.0, 1.0) == "seyfert"
        # Above Ke01 and below Ke06 divider -> LINER
        assert classify_sii_vo87(0.1, 0.2) == "liner"
        # Past Ke01 asymptote (x >= 0.32)
        assert classify_sii_vo87(0.4, 2.0) == "seyfert"
        assert classify_sii_vo87(0.4, 0.0) == "liner"


class TestStrongLineMetallicityAndOxygenIndices:
    """Tests for PP04 O3N2, Pagel+79 R23/O32, and Curti+17 calibrations."""

    def test_pp04_o3n2_exact_identity_and_scaling(self) -> None:
        # Exact 8.73 when oiii_hb == nii_ha
        assert pp04_o3n2_metallicity_oh12(1.0, 1.0) == 8.73
        assert pp04_o3n2_metallicity_oh12(3.7, 3.7) == 8.73
        # Factor of 10 higher O3N2 lowers metallicity by 0.32 dex
        assert pp04_o3n2_metallicity_oh12(10.0, 1.0) == pytest.approx(8.41, rel=1e-12)
        assert pp04_o3n2_metallicity_oh12(1.0, 10.0) == pytest.approx(9.05, rel=1e-12)
        # Extreme dynamic range does not overflow intermediate division
        assert pp04_o3n2_metallicity_oh12(1e200, 1e-200) == pytest.approx(8.73 - 0.32 * 400.0, rel=1e-12)

    def test_r23_and_o32_indices(self) -> None:
        assert r23_index(2.0, 1.0, 3.0, 1.5) == pytest.approx(4.0, rel=1e-12)
        assert o32_index(1.0, 3.0, 2.0) == pytest.approx(2.0, rel=1e-12)

        indices = evaluate_oxygen_indices(2.0, 1.0, 3.0, 1.5)
        assert isinstance(indices, NebularLineIndices)
        assert indices.r23 == pytest.approx(4.0, rel=1e-12)
        assert indices.log10_r23 == pytest.approx(math.log10(4.0), rel=1e-12)
        assert indices.o32 == pytest.approx(2.0, rel=1e-12)
        assert indices.log10_o32 == pytest.approx(math.log10(2.0), rel=1e-12)

    def test_curti17_forward_and_o3n2_inversion_round_trip(self) -> None:
        # At solar metallicity (8.69), x = 0 so log10(R) == c0
        for name, coeffs in CURTI17_POLYNOMIALS.items():
            assert curti17_log10_ratio(8.69, name) == pytest.approx(coeffs[0], rel=1e-12)

        # Round-trip inversion across the monotonic O3N2 calibration range
        for oh12_true in (7.7, 8.0, 8.3, 8.69, 8.85):
            log_o3n2 = curti17_log10_ratio(oh12_true, "O3N2")
            oh12_rec = curti17_o3n2_metallicity_oh12(10.0**log_o3n2, 1.0)
            assert oh12_rec == pytest.approx(oh12_true, rel=1e-11)

        with pytest.raises(ValueError, match="calibration range"):
            curti17_log10_ratio(CURTI17_OH12_MIN - 0.01, "R23")
        with pytest.raises(ValueError, match="calibration range"):
            curti17_log10_ratio(CURTI17_OH12_MAX + 0.01, "R23")
        with pytest.raises(ValueError, match="indicator"):
            curti17_log10_ratio(8.5, "UNKNOWN")
        # O3N2 outside monotonic range
        too_high = curti17_log10_ratio(CURTI17_O3N2_INVERT_OH12_MIN, "O3N2") + 0.1
        with pytest.raises(ValueError, match="monotonic"):
            curti17_o3n2_metallicity_oh12(10.0**too_high, 1.0)


class TestBackhaus22OhnoDiagnostics:
    """Tests for JWST/high-z Backhaus+22 OHNO AGN demarcation."""

    def test_backhaus22_exact_values_and_asymptote(self) -> None:
        # At x = 0.0: 0.35 / -0.8 + 0.64 = -0.4375 + 0.64 = 0.2025
        assert backhaus22_ohno_agn_limit(0.0) == pytest.approx(0.2025, rel=1e-12)
        # At x = -0.5: 0.35 / (-1.4 - 0.8) + 0.64 = 0.35 / -2.2 + 0.64
        assert backhaus22_ohno_agn_limit(-0.5) == pytest.approx(0.35 / -2.2 + 0.64, rel=1e-12)

        # Asymptote at x = 0.8 / 2.8 = 2/7
        for bad in (BACKHAUS22_OHNO_ASYMPTOTE, 2.0 / 7.0 + 1e-9, 0.5):
            with pytest.raises(ValueError, match="asymptote"):
                backhaus22_ohno_agn_limit(bad)

    def test_classify_and_evaluate_ohno(self) -> None:
        limit_0 = backhaus22_ohno_agn_limit(0.0)
        assert classify_ohno_agn(0.0, limit_0 - 0.1) == "star_forming"
        assert classify_ohno_agn(0.0, limit_0) == "star_forming"
        assert classify_ohno_agn(0.0, limit_0 + 0.1) == "agn"
        assert classify_ohno_agn(BACKHAUS22_OHNO_ASYMPTOTE, -3.0) == "agn"
        assert classify_ohno_agn(0.5, -3.0) == "agn"

        diag_sf = evaluate_ohno_diagnostic(-0.3, 0.1)
        assert isinstance(diag_sf, OHNOHighZDiagnostic)
        assert diag_sf.classification == "star_forming"
        assert diag_sf.backhaus22_limit == pytest.approx(backhaus22_ohno_agn_limit(-0.3))

        diag_agn = evaluate_ohno_diagnostic(0.4, 0.0)
        assert diag_agn.classification == "agn"
        assert diag_agn.backhaus22_limit is None


class TestStrictInputValidation:
    """Verify strict rejection of booleans, non-finite values, and invalid fluxes."""

    @pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), "0.1"])
    def test_reject_invalid_scalars(self, bad: object) -> None:
        with pytest.raises(ValueError):
            kauffmann03_nii_bpt_limit(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            kewley01_nii_bpt_limit(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            classify_nii_bpt(bad, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            kewley06_sii_seyfert_liner_limit(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            backhaus22_ohno_agn_limit(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            pp04_o3n2_metallicity_oh12(bad, 1.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad", [0.0, -1.0, -1e-9, True, False, float("nan"), float("inf")])
    def test_reject_non_positive_fluxes_and_ratios(self, bad: object) -> None:
        with pytest.raises(ValueError):
            pp04_o3n2_metallicity_oh12(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            pp04_o3n2_metallicity_oh12(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            r23_index(bad, 1.0, 3.0, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            r23_index(1.0, 1.0, 3.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            o32_index(1.0, 3.0, bad)  # type: ignore[arg-type]

    def test_dataclass_post_init_validation(self) -> None:
        with pytest.raises(ValueError, match="classification"):
            BPTNiiDiagnostic(-0.5, 0.0, "invalid", 0.1, 0.2, 8.5)
        with pytest.raises(ValueError, match="classification"):
            OHNOHighZDiagnostic(0.0, 0.0, "composite", 0.2)
        with pytest.raises(ValueError, match="strictly positive"):
            NebularLineIndices(0.0, 0.0, 1.0, 0.0)
