"""Tests for cgs_client.agn_broad_line_region."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.agn_broad_line_region import (
    C_KM_S,
    COATMAN17_MIN_BLUESHIFT_KMS,
    DEFAULT_GRAPHITE_T_SUB_K,
    L_EDD_PER_MSUN_ERG_S,
    PC_TO_LIGHT_DAYS,
    BLRKinematicsSummary,
    SingleEpochBHMassEstimate,
    bentz13_hbeta_blr_radius_ld,
    blr_dynamical_time_yr,
    blr_gravitational_redshift_kms,
    blr_keplerian_velocity_kms,
    coatman17_civ_bh_mass_msun,
    coatman17_civ_blueshift_corrected_fwhm_kms,
    dust_sublimation_radius_ld,
    eddington_luminosity_erg_s,
    estimate_single_epoch_bh_mass,
    summarize_blr_kinematics,
    vo09_mgii_bh_mass_msun,
    vp06_civ_bh_mass_msun,
    vp06_hbeta_bh_mass_msun,
)


class TestSingleEpochBHMassEstimators:
    """Calibration zero-points and scaling laws for Hbeta, Mg II, and C IV."""

    def test_reference_zero_points(self) -> None:
        assert math.isclose(vp06_hbeta_bh_mass_msun(1000.0, 1.0e44), 10.0**6.91, rel_tol=1e-12)
        assert math.isclose(vo09_mgii_bh_mass_msun(1000.0, 1.0e44), 10.0**6.86, rel_tol=1e-12)
        assert math.isclose(vp06_civ_bh_mass_msun(1000.0, 1.0e44), 10.0**6.66, rel_tol=1e-12)

    def test_quadratic_fwhm_scaling(self) -> None:
        for fn in (vp06_hbeta_bh_mass_msun, vo09_mgii_bh_mass_msun, vp06_civ_bh_mass_msun):
            m1 = fn(2500.0, 3.0e45)
            m2 = fn(5000.0, 3.0e45)
            assert math.isclose(m2 / m1, 4.0, rel_tol=1e-12)

    def test_luminosity_power_law_scaling(self) -> None:
        m_hb_lo = vp06_hbeta_bh_mass_msun(4000.0, 1.0e44)
        m_hb_hi = vp06_hbeta_bh_mass_msun(4000.0, 1.0e46)
        assert math.isclose(m_hb_hi / m_hb_lo, 10.0, rel_tol=1e-12)

        m_mg_lo = vo09_mgii_bh_mass_msun(4000.0, 1.0e44)
        m_mg_hi = vo09_mgii_bh_mass_msun(4000.0, 1.0e46)
        assert math.isclose(m_mg_hi / m_mg_lo, 10.0, rel_tol=1e-12)

        m_civ_lo = vp06_civ_bh_mass_msun(4000.0, 1.0e44)
        m_civ_hi = vp06_civ_bh_mass_msun(4000.0, 1.0e46)
        assert math.isclose(m_civ_hi / m_civ_lo, 10.0**1.06, rel_tol=1e-12)

    def test_typical_sdss_quasar_magnitudes(self) -> None:
        # Typical luminous quasar: FWHM = 4000 km/s, lambda L = 3e45 erg/s -> ~7e8 M_sun
        m_hb = vp06_hbeta_bh_mass_msun(4000.0, 3.0e45)
        m_mg = vo09_mgii_bh_mass_msun(4000.0, 3.0e45)
        m_civ = vp06_civ_bh_mass_msun(4000.0, 3.0e45)
        assert 5.0e8 < m_hb < 1.0e9
        assert 5.0e8 < m_mg < 1.0e9
        assert 3.0e8 < m_civ < 8.0e8
        assert math.isclose(m_hb / m_mg, 10.0**0.05, rel_tol=1e-12)


class TestBLRKinematicsAndGravitationalRedshift:
    """Gravitational redshift, Keplerian velocity, and dynamical crossing time."""

    @pytest.mark.parametrize(
        ("m_bh", "r_ld"),
        [
            (1.0e6, 2.0),
            (1.0e8, 30.0),
            (5.0e8, 120.0),
            (1.0e10, 800.0),
        ],
    )
    def test_exact_gravitational_redshift_keplerian_identity(
        self,
        m_bh: float,
        r_ld: float,
    ) -> None:
        dv_grav = blr_gravitational_redshift_kms(m_bh, r_ld)
        v_k = blr_keplerian_velocity_kms(m_bh, r_ld)
        assert dv_grav > 0.0
        assert v_k > 0.0
        assert math.isclose(dv_grav, (v_k * v_k) / C_KM_S, rel_tol=1e-13, abs_tol=0.0)

    def test_gravitational_redshift_linearity_and_inverse_radius(self) -> None:
        base = blr_gravitational_redshift_kms(1.0e8, 30.0)
        assert math.isclose(
            blr_gravitational_redshift_kms(3.5e8, 30.0) / base,
            3.5,
            rel_tol=1e-13,
        )
        assert math.isclose(
            blr_gravitational_redshift_kms(1.0e8, 90.0) / base,
            1.0 / 3.0,
            rel_tol=1e-13,
        )
        # Physical benchmark: 1e8 M_sun at 30 ld -> ~57.0 km/s
        assert 56.0 < base < 58.0

    def test_keplerian_velocity_scaling(self) -> None:
        v0 = blr_keplerian_velocity_kms(1.0e8, 30.0)
        assert math.isclose(blr_keplerian_velocity_kms(4.0e8, 30.0) / v0, 2.0, rel_tol=1e-13)
        assert math.isclose(blr_keplerian_velocity_kms(1.0e8, 120.0) / v0, 0.5, rel_tol=1e-13)
        assert 4000.0 < v0 < 4300.0

    def test_dynamical_time_yr_exact_and_scaling(self) -> None:
        # r = 36.525 ld = 0.1 light-yr; v = 0.01 c -> t_dyn = 10.0 yr exactly
        t_dyn = blr_dynamical_time_yr(36.525, C_KM_S / 100.0)
        assert math.isclose(t_dyn, 10.0, rel_tol=1e-13)

        t_double_r = blr_dynamical_time_yr(73.05, C_KM_S / 100.0)
        t_double_v = blr_dynamical_time_yr(36.525, C_KM_S / 50.0)
        assert math.isclose(t_double_r / t_dyn, 2.0, rel_tol=1e-13)
        assert math.isclose(t_double_v / t_dyn, 0.5, rel_tol=1e-13)


class TestCoatman17CIVBlueshiftCorrection:
    """Coatman et al. (2017) Eq. 4 non-virial wind blueshift FWHM correction."""

    def test_strong_outflow_reduces_inflated_fwhm(self) -> None:
        fwhm_obs = 6000.0
        # Crossover where denom == 1 is 380 / 0.41 ~= 926.829 km/s
        fwhm_927 = coatman17_civ_blueshift_corrected_fwhm_kms(fwhm_obs, 927.0)
        assert fwhm_927 < fwhm_obs

        fwhm_2500 = coatman17_civ_blueshift_corrected_fwhm_kms(fwhm_obs, 2500.0)
        expected = fwhm_obs / (0.41 * 2.5 + 0.62)
        assert math.isclose(fwhm_2500, expected, rel_tol=1e-13)
        assert fwhm_2500 < fwhm_927

    def test_zero_and_mild_redshifts(self) -> None:
        fwhm_zero = coatman17_civ_blueshift_corrected_fwhm_kms(4000.0, 0.0)
        assert math.isclose(fwhm_zero, 4000.0 / 0.62, rel_tol=1e-13)

        # Just above -1000 km/s lower domain bound (denom > 0.21)
        fwhm_edge = coatman17_civ_blueshift_corrected_fwhm_kms(4000.0, -999.0)
        expected_denom = 0.41 * (-0.999) + 0.62
        assert expected_denom > 0.21
        assert math.isclose(fwhm_edge, 4000.0 / expected_denom, rel_tol=1e-13)

    def test_blueshift_domain_guard(self) -> None:
        with pytest.raises(ValueError, match="strictly greater than -1000.0"):
            coatman17_civ_blueshift_corrected_fwhm_kms(4000.0, COATMAN17_MIN_BLUESHIFT_KMS)
        with pytest.raises(ValueError, match="strictly greater than -1000.0"):
            coatman17_civ_blueshift_corrected_fwhm_kms(4000.0, -1500.0)

    def test_corrected_civ_mass_lower_for_strong_outflow(self) -> None:
        m_raw = vp06_civ_bh_mass_msun(7000.0, 1.0e46)
        m_corr = coatman17_civ_bh_mass_msun(7000.0, 1.0e46, 2000.0)
        assert m_corr < m_raw
        denom = 0.41 * 2.0 + 0.62
        assert math.isclose(m_raw / m_corr, denom * denom, rel_tol=1e-12)


class TestRadiusLuminosityDustAndEddington:
    """Bentz et al. (2013) R-L relation, Netzer (2013) dust boundary, and L_Edd."""

    def test_bentz13_reference_and_scaling(self) -> None:
        r0 = bentz13_hbeta_blr_radius_ld(1.0e44)
        assert math.isclose(r0, 10.0**1.527, rel_tol=1e-12)
        r1 = bentz13_hbeta_blr_radius_ld(1.0e46)
        assert math.isclose(r1 / r0, 10.0 ** (2.0 * 0.533), rel_tol=1e-12)

    def test_dust_sublimation_radius_and_blr_containment(self) -> None:
        r_sub_ref = dust_sublimation_radius_ld(1.0e46, DEFAULT_GRAPHITE_T_SUB_K)
        assert math.isclose(r_sub_ref, 0.5 * PC_TO_LIGHT_DAYS, rel_tol=1e-12)

        # Scaling: L^0.5 and T_sub^-2.6
        r_sub_4l = dust_sublimation_radius_ld(4.0e46, DEFAULT_GRAPHITE_T_SUB_K)
        assert math.isclose(r_sub_4l / r_sub_ref, 2.0, rel_tol=1e-12)

        r_sub_cooler = dust_sublimation_radius_ld(1.0e46, 1500.0)
        assert math.isclose(r_sub_cooler / r_sub_ref, (1800.0 / 1500.0) ** 2.6, rel_tol=1e-12)

        # Hbeta BLR lies well inside the dust sublimation radius (L_bol ~ 9 * lambda L_5100)
        l5100 = 1.0e45
        assert bentz13_hbeta_blr_radius_ld(l5100) < dust_sublimation_radius_ld(9.0 * l5100)

    def test_eddington_luminosity(self) -> None:
        l_edd_1 = eddington_luminosity_erg_s(1.0)
        assert math.isclose(l_edd_1, L_EDD_PER_MSUN_ERG_S, rel_tol=1e-13)
        assert 1.25e38 < l_edd_1 < 1.26e38
        assert math.isclose(eddington_luminosity_erg_s(1.0e8) / l_edd_1, 1.0e8, rel_tol=1e-13)


class TestSummariesAndFrozenDataclasses:
    """High-level summary helpers and dataclass immutability."""

    def test_estimate_single_epoch_bh_mass_all_lines(self) -> None:
        hb = estimate_single_epoch_bh_mass("Hbeta", 4000.0, 1.0e45)
        assert isinstance(hb, SingleEpochBHMassEstimate)
        assert hb.line == "Hbeta"
        assert hb.r_blr_ld is not None
        assert hb.gravitational_redshift_kms is not None
        assert math.isclose(hb.log10_m_bh_msun, math.log10(hb.m_bh_msun), rel_tol=1e-13)

        mg = estimate_single_epoch_bh_mass("MgII", 4000.0, 1.0e45)
        assert mg.r_blr_ld is None
        assert mg.gravitational_redshift_kms is None

        civ = estimate_single_epoch_bh_mass("CIV", 5000.0, 1.0e46)
        civ_corr = estimate_single_epoch_bh_mass("CIV_corrected", 5000.0, 1.0e46, civ_blueshift_kms=2000.0)
        assert civ_corr.m_bh_msun < civ.m_bh_msun
        assert civ_corr.fwhm_kms < civ.fwhm_kms

        with pytest.raises(FrozenInstanceError):
            hb.m_bh_msun = 1.0  # type: ignore[misc]

    def test_estimate_single_epoch_bh_mass_error_cases(self) -> None:
        with pytest.raises(ValueError, match="required"):
            estimate_single_epoch_bh_mass("CIV_corrected", 5000.0, 1.0e46)
        with pytest.raises(ValueError, match="only valid"):
            estimate_single_epoch_bh_mass("Hbeta", 4000.0, 1.0e45, civ_blueshift_kms=500.0)
        with pytest.raises(ValueError, match="only valid"):
            estimate_single_epoch_bh_mass("MgII", 4000.0, 1.0e45, civ_blueshift_kms=500.0)
        with pytest.raises(ValueError, match="only valid"):
            estimate_single_epoch_bh_mass("CIV", 4000.0, 1.0e45, civ_blueshift_kms=500.0)
        with pytest.raises(ValueError, match="Unsupported line"):
            estimate_single_epoch_bh_mass("Halpha", 4000.0, 1.0e45)  # type: ignore[arg-type]

    def test_summarize_blr_kinematics(self) -> None:
        summary_no_dust = summarize_blr_kinematics(1.0e8, 30.0, 4000.0)
        assert isinstance(summary_no_dust, BLRKinematicsSummary)
        assert summary_no_dust.dust_sublimation_radius_ld is None
        assert summary_no_dust.within_dust_sublimation is None
        assert math.isclose(
            summary_no_dust.gravitational_redshift_z,
            summary_no_dust.gravitational_redshift_kms / C_KM_S,
            rel_tol=1e-13,
        )

        summary_dust = summarize_blr_kinematics(1.0e8, 30.0, 4000.0, l_bol_erg_s=1.0e45)
        assert summary_dust.dust_sublimation_radius_ld is not None
        assert summary_dust.within_dust_sublimation is True

        summary_outside = summarize_blr_kinematics(1.0e8, 5000.0, 4000.0, l_bol_erg_s=1.0e45)
        assert summary_outside.within_dust_sublimation is False

        with pytest.raises(FrozenInstanceError):
            summary_dust.r_blr_ld = 10.0  # type: ignore[misc]


class TestInputValidation:
    """Strict rejection of non-positive, non-finite, boolean, and non-numeric inputs."""

    @pytest.mark.parametrize(
        "bad",
        [0.0, -1.0, -1e5, float("nan"), float("inf"), float("-inf"), True, False, "1000", None],
    )
    def test_rejects_invalid_positive_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            vp06_hbeta_bh_mass_msun(bad, 1.0e44)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            vp06_hbeta_bh_mass_msun(1000.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            vo09_mgii_bh_mass_msun(bad, 1.0e44)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            vp06_civ_bh_mass_msun(bad, 1.0e44)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            blr_gravitational_redshift_kms(bad, 30.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            blr_gravitational_redshift_kms(1.0e8, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            blr_keplerian_velocity_kms(bad, 30.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            blr_dynamical_time_yr(bad, 4000.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            blr_dynamical_time_yr(30.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            coatman17_civ_blueshift_corrected_fwhm_kms(bad, 500.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            bentz13_hbeta_blr_radius_ld(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_sublimation_radius_ld(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dust_sublimation_radius_ld(1.0e45, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            eddington_luminosity_erg_s(bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "bad_blue",
        [float("nan"), float("inf"), float("-inf"), True, False, "500", None],
    )
    def test_rejects_invalid_blueshift_types(self, bad_blue: object) -> None:
        with pytest.raises(ValueError):
            coatman17_civ_blueshift_corrected_fwhm_kms(4000.0, bad_blue)  # type: ignore[arg-type]

    def test_overflow_guard(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            vp06_hbeta_bh_mass_msun(1.0e200, 1.0e44)
