"""Unit tests for cgs_client.galaxy_black_hole_mergers."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_black_hole_mergers as gbh
from cgs_client.galaxy_black_hole_mergers import (
    C_CGS,
    F_YR_HZ,
    G_CGS,
    GM_SUN_CGS,
    GONZALEZ07_A_KMS,
    GONZALEZ07_B,
    GYR_S,
    INSPIRAL_STRAIN_ALPHA,
    JULIAN_YEAR_S,
    MPC_CM,
    MSUN_G,
    NANOGRAV15_A_YR,
    PC_CM,
    PLANCK18_H0_KMS_MPC,
    PTABackgroundPoint,
    SMBHBinarySummary,
    chirp_mass_msun,
    gonzalez07_nonspinning_recoil_kms,
    gw_background_omega_gw,
    keplerian_gw_frequency_hz,
    peters64_circular_coalescence_time_gyr,
    peters64_eccentricity_enhancement,
    peters64_gw_luminosity_erg_s,
    pta_characteristic_strain,
    summarize_pta_background,
    summarize_smbh_binary,
    symmetric_mass_ratio,
)


class TestPeters64EccentricityEnhancement:
    """Tests for Peters (1964, Eq. 5.4) eccentricity enhancement factor f(e)."""

    def test_circular_exact_unity(self) -> None:
        assert peters64_eccentricity_enhancement(0.0) == 1.0
        assert peters64_eccentricity_enhancement(0) == 1.0

    def test_exact_analytic_values(self) -> None:
        # At e = 0.5: e^2 = 1/4, 1 - e^2 = 3/4
        expected_half = (1.0 + 73.0 / 96.0 + 37.0 / 1536.0) / (0.75**3.5)
        assert peters64_eccentricity_enhancement(0.5) == pytest.approx(
            expected_half, rel=1e-13
        )
        # At e = 0.9: strongly enhanced (> 1000)
        f09 = peters64_eccentricity_enhancement(0.9)
        expected_09 = (1.0 + (73.0 / 24.0) * 0.81 + (37.0 / 96.0) * 0.81**2) / (
            0.19**3.5
        )
        assert f09 == pytest.approx(expected_09, rel=1e-13)
        assert f09 > 1000.0

    def test_strictly_increasing_with_eccentricity(self) -> None:
        grid = [0.0, 0.05, 0.1, 0.25, 0.5, 0.7, 0.85, 0.95, 0.99]
        vals = [peters64_eccentricity_enhancement(e) for e in grid]
        for lo, hi in zip(vals, vals[1:]):
            assert hi > lo

    @pytest.mark.parametrize(
        "bad_ecc",
        [-1e-6, -0.5, 1.0, 1.0001, float("nan"), float("inf"), float("-inf"), True, False, "0.5"],
    )
    def test_invalid_eccentricity_rejected(self, bad_ecc: object) -> None:
        with pytest.raises(ValueError):
            peters64_eccentricity_enhancement(bad_ecc)  # type: ignore[arg-type]


class TestPeters64GWLuminosity:
    """Tests for Peters (1964, Eq. 5.4) quadrupole GW luminosity."""

    def test_direct_cgs_formula_agreement(self) -> None:
        m1_msun = 1.0e8
        m2_msun = 5.0e7
        sep_pc = 0.01
        ecc = 0.3

        m1_g = m1_msun * MSUN_G
        m2_g = m2_msun * MSUN_G
        a_cm = sep_pc * PC_CM
        fe = peters64_eccentricity_enhancement(ecc)
        expected = (
            (32.0 / 5.0)
            * (G_CGS**4 / C_CGS**5)
            * (m1_g**2 * m2_g**2 * (m1_g + m2_g))
            / (a_cm**5)
            * fe
        )
        got = peters64_gw_luminosity_erg_s(m1_msun, m2_msun, sep_pc, ecc=ecc)
        assert got == pytest.approx(expected, rel=1e-12)

    def test_mass_exchange_symmetry(self) -> None:
        l12 = peters64_gw_luminosity_erg_s(3.0e8, 1.0e8, 0.02, ecc=0.4)
        l21 = peters64_gw_luminosity_erg_s(1.0e8, 3.0e8, 0.02, ecc=0.4)
        assert l12 == pytest.approx(l21, rel=1e-14)

    def test_scaling_laws(self) -> None:
        l_base = peters64_gw_luminosity_erg_s(1.0e8, 1.0e8, 0.01, ecc=0.0)
        # Separation scaling: L ~ a^-5
        l_double_a = peters64_gw_luminosity_erg_s(1.0e8, 1.0e8, 0.02, ecc=0.0)
        assert l_base / l_double_a == pytest.approx(32.0, rel=1e-13)
        # Eccentricity scaling: L(e) / L(0) = f(e)
        l_ecc = peters64_gw_luminosity_erg_s(1.0e8, 1.0e8, 0.01, ecc=0.6)
        assert l_ecc / l_base == pytest.approx(
            peters64_eccentricity_enhancement(0.6), rel=1e-13
        )
        # Scale invariance when masses and separation scale together: (rg / a) invariant
        l_scaled = peters64_gw_luminosity_erg_s(1.0e9, 1.0e9, 0.1, ecc=0.0)
        assert l_scaled == pytest.approx(l_base, rel=1e-13)

    def test_no_overflow_at_extreme_masses(self) -> None:
        lum = peters64_gw_luminosity_erg_s(1.0e12, 1.0e12, 1.0)
        assert math.isfinite(lum) and lum > 0.0

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), True, False])
    def test_invalid_inputs_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            peters64_gw_luminosity_erg_s(bad, 1.0e8, 0.01)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            peters64_gw_luminosity_erg_s(1.0e8, bad, 0.01)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            peters64_gw_luminosity_erg_s(1.0e8, 1.0e8, bad)  # type: ignore[arg-type]


class TestPeters64CircularCoalescenceTime:
    """Tests for Peters (1964, Eq. 5.10) circular coalescence time."""

    def test_final_parsec_benchmarks(self) -> None:
        # 10^8 + 10^8 M_sun at 0.01 pc merges in ~2.91e-3 Gyr (~2.91 Myr)
        t_centipc = peters64_circular_coalescence_time_gyr(1.0e8, 1.0e8, 0.01)
        assert t_centipc == pytest.approx(2.9065e-3, rel=1e-3)

        # At 1 pc, t_GW scales as a^4 => ~2.91e5 Gyr >> Hubble time (~13.8 Gyr)
        t_parsec = peters64_circular_coalescence_time_gyr(1.0e8, 1.0e8, 1.0)
        assert t_parsec > 1.0e5
        assert t_parsec / t_centipc == pytest.approx(1.0e8, rel=1e-12)

    def test_exact_energy_loss_consistency_with_luminosity(self) -> None:
        # For a circular binary, t_GW = G m1 m2 / (8 a L_GW)
        m1 = 2.5e8
        m2 = 7.5e7
        sep_pc = 0.015
        l_gw = peters64_gw_luminosity_erg_s(m1, m2, sep_pc, ecc=0.0)
        t_gyr = peters64_circular_coalescence_time_gyr(m1, m2, sep_pc)

        e_orb_abs = (GM_SUN_CGS * m1) * (m2 * MSUN_G) / (2.0 * sep_pc * PC_CM)
        t_from_lum_gyr = (e_orb_abs / (4.0 * l_gw)) / GYR_S
        assert t_gyr == pytest.approx(t_from_lum_gyr, rel=1e-12)

    def test_symmetry_and_mass_scaling(self) -> None:
        t12 = peters64_circular_coalescence_time_gyr(4.0e8, 1.0e8, 0.02)
        t21 = peters64_circular_coalescence_time_gyr(1.0e8, 4.0e8, 0.02)
        assert t12 == pytest.approx(t21, rel=1e-14)

        # Doubling both masses reduces t_GW by 2^3 = 8
        t_double_m = peters64_circular_coalescence_time_gyr(8.0e8, 2.0e8, 0.02)
        assert t12 / t_double_m == pytest.approx(8.0, rel=1e-13)

    @pytest.mark.parametrize("bad", [0.0, -5.0, float("nan"), float("inf"), True, False])
    def test_invalid_inputs_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            peters64_circular_coalescence_time_gyr(bad, 1.0e8, 0.01)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            peters64_circular_coalescence_time_gyr(1.0e8, bad, 0.01)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            peters64_circular_coalescence_time_gyr(1.0e8, 1.0e8, bad)  # type: ignore[arg-type]


class TestGonzalez07Recoil:
    """Tests for González et al. (2007, PRL 98, 091101) non-spinning recoil."""

    def test_equal_mass_exact_zero(self) -> None:
        assert gonzalez07_nonspinning_recoil_kms(1.0e8, 1.0e8) == 0.0
        assert gonzalez07_nonspinning_recoil_kms(1.0, 1.0) == 0.0

    def test_peak_near_q_036_around_175_kms(self) -> None:
        v_peak = gonzalez07_nonspinning_recoil_kms(1.0e8, 0.36e8)
        assert 174.0 < v_peak < 176.5
        # Verify q = 0.36 is near the global maximum
        assert v_peak > gonzalez07_nonspinning_recoil_kms(1.0e8, 0.2e8)
        assert v_peak > gonzalez07_nonspinning_recoil_kms(1.0e8, 0.6e8)

    def test_direct_formula_value(self) -> None:
        q = 0.25
        eta = q / ((1.0 + q) ** 2)
        expected = (
            GONZALEZ07_A_KMS
            * (eta**2)
            * math.sqrt(1.0 - 4.0 * eta)
            * (1.0 + GONZALEZ07_B * eta)
        )
        assert gonzalez07_nonspinning_recoil_kms(1.0e9, 2.5e8) == pytest.approx(
            expected, rel=1e-13
        )

    def test_symmetry_and_scale_invariance(self) -> None:
        v1 = gonzalez07_nonspinning_recoil_kms(1.0e8, 3.0e7)
        v2 = gonzalez07_nonspinning_recoil_kms(3.0e7, 1.0e8)
        v3 = gonzalez07_nonspinning_recoil_kms(1.0e10, 3.0e9)
        assert v1 == pytest.approx(v2, rel=1e-14)
        assert v1 == pytest.approx(v3, rel=1e-14)

    def test_extreme_and_near_equal_mass_stability(self) -> None:
        # Near-equal masses should remain small, positive, and finite
        v_near = gonzalez07_nonspinning_recoil_kms(1.0e8, 1.0e8 * (1.0 - 1.0e-12))
        assert math.isfinite(v_near) and v_near > 0.0 and v_near < 1.0e-6
        # Extreme mass ratio q = 1e-6 -> tiny recoil
        v_extreme = gonzalez07_nonspinning_recoil_kms(1.0e9, 1.0e3)
        assert math.isfinite(v_extreme) and 0.0 < v_extreme < 1.0e-6

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), True, False])
    def test_invalid_inputs_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            gonzalez07_nonspinning_recoil_kms(bad, 1.0e8)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            gonzalez07_nonspinning_recoil_kms(1.0e8, bad)  # type: ignore[arg-type]


class TestPTAStrainAndOmegaGW:
    """Tests for Phinney (2001) / NANOGrav 15-yr characteristic strain & Omega_GW."""

    def test_strain_exact_a_yr_at_f_yr(self) -> None:
        assert pta_characteristic_strain(F_YR_HZ) == NANOGRAV15_A_YR
        assert pta_characteristic_strain(F_YR_HZ, a_yr=1.9e-15) == 1.9e-15

    def test_strain_power_law_scaling(self) -> None:
        hc_1 = pta_characteristic_strain(1.0e-8)
        hc_2 = pta_characteristic_strain(2.0e-8)
        assert hc_2 / hc_1 == pytest.approx(2.0**INSPIRAL_STRAIN_ALPHA, rel=1e-13)

        # Custom spectral index
        hc_flat = pta_characteristic_strain(1.0e-9, a_yr=3.0e-15, alpha_strain=0.0)
        assert hc_flat == pytest.approx(3.0e-15, rel=1e-14)

    def test_omega_gw_direct_formula_and_scaling(self) -> None:
        freq = F_YR_HZ
        hc = pta_characteristic_strain(freq)
        h0_s_inv = (PLANCK18_H0_KMS_MPC * 1.0e5) / MPC_CM
        expected = (2.0 * math.pi**2 / (3.0 * h0_s_inv**2)) * (freq**2) * (hc**2)
        got = gw_background_omega_gw(freq, hc)
        assert got == pytest.approx(expected, rel=1e-13)
        # NANOGrav 15-yr fiducial Omega_GW(f_yr) is ~8e-9
        assert 5.0e-9 < got < 1.5e-8

        # For alpha = -2/3, Omega_GW(f) ~ f^2 * f^(-4/3) = f^(2/3)
        f2 = 8.0 * freq
        hc2 = pta_characteristic_strain(f2)
        got2 = gw_background_omega_gw(f2, hc2)
        assert got2 / got == pytest.approx(8.0 ** (2.0 / 3.0), rel=1e-12)

        # H0^-2 scaling
        got_h70 = gw_background_omega_gw(freq, hc, h0_kms_mpc=70.0)
        assert got_h70 / got == pytest.approx(
            (PLANCK18_H0_KMS_MPC / 70.0) ** 2, rel=1e-13
        )

    def test_omega_gw_zero_strain(self) -> None:
        assert gw_background_omega_gw(F_YR_HZ, 0.0) == 0.0

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), True, False])
    def test_strain_invalid_inputs_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            pta_characteristic_strain(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            pta_characteristic_strain(F_YR_HZ, a_yr=bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_alpha", [float("nan"), float("inf"), float("-inf"), True, False])
    def test_strain_invalid_alpha_rejected(self, bad_alpha: object) -> None:
        with pytest.raises(ValueError):
            pta_characteristic_strain(F_YR_HZ, alpha_strain=bad_alpha)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), True, False])
    def test_omega_gw_invalid_freq_and_h0_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            gw_background_omega_gw(bad, 1.0e-15)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            gw_background_omega_gw(F_YR_HZ, 1.0e-15, h0_kms_mpc=bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_hc", [-1.0e-20, float("nan"), float("inf"), True, False])
    def test_omega_gw_invalid_hc_rejected(self, bad_hc: object) -> None:
        with pytest.raises(ValueError):
            gw_background_omega_gw(F_YR_HZ, bad_hc)  # type: ignore[arg-type]


class TestAuxiliaryAndSummaries:
    """Tests for auxiliary binary helpers, frozen dataclasses, and exports."""

    def test_symmetric_mass_ratio_and_chirp_mass(self) -> None:
        assert symmetric_mass_ratio(1.0e8, 1.0e8) == pytest.approx(0.25, rel=1e-15)
        assert symmetric_mass_ratio(1.0e8, 3.0e8) == pytest.approx(3.0 / 16.0, rel=1e-15)
        # Equal-mass chirp mass: M_chirp = 2^(4/5) * 0.25^(3/5) * m = 2^(-1/5) * m
        m = 1.0e8
        assert chirp_mass_msun(m, m) == pytest.approx(m * (2.0 ** (-0.2)), rel=1e-14)

    def test_keplerian_gw_frequency(self) -> None:
        # 10^8 + 10^8 M_sun at 0.01 pc sits right in the nHz PTA band!
        f_gw = keplerian_gw_frequency_hz(1.0e8, 1.0e8, 0.01)
        assert 1.0e-9 < f_gw < 1.0e-7
        # f_GW ~ a^(-3/2)
        f_gw_4a = keplerian_gw_frequency_hz(1.0e8, 1.0e8, 0.04)
        assert f_gw / f_gw_4a == pytest.approx(8.0, rel=1e-13)

    def test_summarize_smbh_binary_frozen(self) -> None:
        summary = summarize_smbh_binary(1.0e8, 3.6e7, 0.01, ecc=0.2)
        assert isinstance(summary, SMBHBinarySummary)
        assert summary.total_mass_msun == pytest.approx(1.36e8, rel=1e-15)
        assert summary.mass_ratio == pytest.approx(0.36, rel=1e-15)
        assert summary.gw_luminosity_erg_s == pytest.approx(
            peters64_gw_luminosity_erg_s(1.0e8, 3.6e7, 0.01, ecc=0.2), rel=1e-15
        )
        assert summary.circular_coalescence_time_gyr == pytest.approx(
            peters64_circular_coalescence_time_gyr(1.0e8, 3.6e7, 0.01), rel=1e-15
        )
        assert summary.nonspinning_recoil_kms == pytest.approx(
            gonzalez07_nonspinning_recoil_kms(1.0e8, 3.6e7), rel=1e-15
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.ecc = 0.5  # type: ignore[misc]

    def test_summarize_pta_background_frozen(self) -> None:
        pt = summarize_pta_background(F_YR_HZ)
        assert isinstance(pt, PTABackgroundPoint)
        assert pt.h_c == NANOGRAV15_A_YR
        assert pt.omega_gw == pytest.approx(
            gw_background_omega_gw(F_YR_HZ, NANOGRAV15_A_YR), rel=1e-15
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            pt.h_c = 0.0  # type: ignore[misc]

    def test_constants_and_all_exports(self) -> None:
        assert JULIAN_YEAR_S == 365.25 * 86_400.0
        assert F_YR_HZ == pytest.approx(1.0 / JULIAN_YEAR_S, rel=1e-15)
        for name in gbh.__all__:
            assert hasattr(gbh, name)
