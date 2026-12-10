"""Tests for pure-Python SMBH scaling relations, sphere of influence, and BLR virial mass utilities."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError
from typing import Any

import pytest

from cgs_client import black_hole_scaling as bhs
from cgs_client import units


class TestConstants:
    def test_physical_constants_match_units_module(self) -> None:
        assert bhs.C_CM_S == units.C_CM_S
        assert bhs.G_CGS == units.G_CGS
        assert bhs.AU_CM == units.AU_CM
        assert bhs.PC_CM == units.PC_CM
        assert bhs.KM_CM == units.KM_CM
        assert math.isclose(bhs.GM_SUN_CGS, units.G_CGS * units.MSUN_G, rel_tol=1e-12)

    def test_light_day_exact_definition(self) -> None:
        assert bhs.DAY_S == 86_400.0
        assert bhs.LIGHT_DAY_CM == bhs.C_CM_S * 86_400.0
        assert math.isclose(bhs.LIGHT_DAY_CM, 2.59020683712e15, rel_tol=1e-12)

    def test_reines_volonteri_preset_params(self) -> None:
        assert bhs.RV15_AGN_PARAMS == bhs.ReinesVolonteri15Params(
            sample="agn",
            alpha=7.45,
            beta=1.05,
            m_star_ref_msun=1.0e11,
        )
        assert bhs.RV15_ELLIPTICAL_PARAMS == bhs.ReinesVolonteri15Params(
            sample="elliptical",
            alpha=8.95,
            beta=1.40,
            m_star_ref_msun=1.0e11,
        )


class TestKormendyHo13MSigma:
    def test_exact_pivot_at_200_kms(self) -> None:
        assert bhs.kormendy_ho13_m_sigma_msun(200.0) == 3.09e8

    def test_power_law_scaling(self) -> None:
        m_100 = bhs.kormendy_ho13_m_sigma_msun(100.0)
        m_200 = bhs.kormendy_ho13_m_sigma_msun(200.0)
        m_300 = bhs.kormendy_ho13_m_sigma_msun(300.0)
        assert math.isclose(m_200 / m_100, math.pow(2.0, 4.38), rel_tol=1e-12)
        assert math.isclose(m_300 / m_200, math.pow(1.5, 4.38), rel_tol=1e-12)
        assert m_100 < m_200 < m_300

    def test_accepts_int_input(self) -> None:
        assert bhs.kormendy_ho13_m_sigma_msun(200) == 3.09e8

    @pytest.mark.parametrize(
        "bad_sigma",
        [0.0, -100.0, float("nan"), float("inf"), float("-inf"), True, False, "200", None],
    )
    def test_rejects_invalid_sigma(self, bad_sigma: Any) -> None:
        with pytest.raises(ValueError):
            bhs.kormendy_ho13_m_sigma_msun(bad_sigma)


class TestKormendyHo13MBulge:
    def test_exact_pivot_at_1e11_msun(self) -> None:
        assert bhs.kormendy_ho13_m_bulge_msun(1.0e11) == 4.9e8

    def test_power_law_scaling(self) -> None:
        m_low = bhs.kormendy_ho13_m_bulge_msun(1.0e10)
        m_mid = bhs.kormendy_ho13_m_bulge_msun(1.0e11)
        m_high = bhs.kormendy_ho13_m_bulge_msun(1.0e12)
        assert math.isclose(m_mid / m_low, math.pow(10.0, 1.16), rel_tol=1e-12)
        assert math.isclose(m_high / m_mid, math.pow(10.0, 1.16), rel_tol=1e-12)

    @pytest.mark.parametrize(
        "bad_mass",
        [0.0, -1.0e10, float("nan"), float("inf"), True, False, "1e11", None],
    )
    def test_rejects_invalid_mass(self, bad_mass: Any) -> None:
        with pytest.raises(ValueError):
            bhs.kormendy_ho13_m_bulge_msun(bad_mass)


class TestReinesVolonteri15MStar:
    def test_exact_pivots_at_1e11_msun(self) -> None:
        m_agn_default = bhs.reines_volonteri15_m_star_msun(1.0e11)
        m_agn = bhs.reines_volonteri15_m_star_msun(1.0e11, sample="agn")
        m_ell = bhs.reines_volonteri15_m_star_msun(1.0e11, sample="elliptical")
        assert m_agn_default == m_agn
        assert math.isclose(m_agn, math.pow(10.0, 7.45), rel_tol=1e-14)
        assert math.isclose(m_ell, math.pow(10.0, 8.95), rel_tol=1e-14)
        assert math.isclose(math.log10(m_ell / m_agn), 1.50, abs_tol=1e-12)

    def test_power_law_slopes(self) -> None:
        m_agn_10 = bhs.reines_volonteri15_m_star_msun(1.0e10, sample="agn")
        m_agn_11 = bhs.reines_volonteri15_m_star_msun(1.0e11, sample="agn")
        assert math.isclose(math.log10(m_agn_11 / m_agn_10), 1.05, abs_tol=1e-12)

        m_ell_10 = bhs.reines_volonteri15_m_star_msun(1.0e10, sample="elliptical")
        m_ell_11 = bhs.reines_volonteri15_m_star_msun(1.0e11, sample="elliptical")
        assert math.isclose(math.log10(m_ell_11 / m_ell_10), 1.40, abs_tol=1e-12)

    @pytest.mark.parametrize("bad_sample", ["spiral", "AGN", "Elliptical", "", 1, True, None])
    def test_rejects_invalid_sample(self, bad_sample: Any) -> None:
        with pytest.raises(ValueError, match="sample"):
            bhs.reines_volonteri15_m_star_msun(1.0e11, sample=bad_sample)

    @pytest.mark.parametrize(
        "bad_mass",
        [0.0, -5.0e10, float("nan"), float("inf"), True, False, None],
    )
    def test_rejects_invalid_m_star(self, bad_mass: Any) -> None:
        with pytest.raises(ValueError):
            bhs.reines_volonteri15_m_star_msun(bad_mass)


class TestSphereOfInfluence:
    def test_canonical_1e8_msun_200_kms(self) -> None:
        r_infl = bhs.sphere_of_influence_pc(1.0e8, 200.0)
        # G * 1e8 M_sun / (200 km/s)^2 / pc = 10.752293175... pc (~10.8 pc)
        assert math.isclose(r_infl, 10.752293175090697, rel_tol=1e-12)
        assert math.isclose(r_infl, 10.8, rel_tol=5e-3)

    def test_exact_cgs_identity_and_scaling(self) -> None:
        m_bh = 6.5e9
        sigma = 320.0
        r_pc = bhs.sphere_of_influence_pc(m_bh, sigma)
        lhs = r_pc * bhs.PC_CM * (sigma * bhs.KM_CM) ** 2
        rhs = bhs.GM_SUN_CGS * m_bh
        assert math.isclose(lhs, rhs, rel_tol=1e-14)

        # Linear in M_BH, inverse-square in sigma
        assert math.isclose(
            bhs.sphere_of_influence_pc(2.0 * m_bh, sigma),
            2.0 * r_pc,
            rel_tol=1e-14,
        )
        assert math.isclose(
            bhs.sphere_of_influence_pc(m_bh, 2.0 * sigma),
            0.25 * r_pc,
            rel_tol=1e-14,
        )

    @pytest.mark.parametrize(
        ("m_bh", "sigma"),
        [
            (0.0, 200.0),
            (-1.0e8, 200.0),
            (1.0e8, 0.0),
            (1.0e8, -200.0),
            (float("nan"), 200.0),
            (1.0e8, float("inf")),
            (True, 200.0),
            (1.0e8, False),
        ],
    )
    def test_rejects_invalid_inputs(self, m_bh: Any, sigma: Any) -> None:
        with pytest.raises(ValueError):
            bhs.sphere_of_influence_pc(m_bh, sigma)


class TestBentz13AndBLRVirialMass:
    def test_bentz13_pivot_and_slope(self) -> None:
        r_44 = bhs.bentz13_blr_radius_ld(1.0e44)
        assert math.isclose(r_44, math.pow(10.0, 1.527), rel_tol=1e-14)
        assert math.isclose(r_44, 33.6511569, rel_tol=1e-6)

        r_45 = bhs.bentz13_blr_radius_ld(1.0e45)
        assert math.isclose(math.log10(r_45 / r_44), 0.533, abs_tol=1e-12)

    def test_blr_virial_mass_exact_cgs_conversion(self) -> None:
        r_ld = 33.6511569
        fwhm_kms = 4000.0
        m_bh = bhs.blr_virial_mass_msun(r_ld, fwhm_kms)

        expected = 1.12 * (r_ld * bhs.C_CM_S * 86_400.0) * ((fwhm_kms * 1.0e5) ** 2) / bhs.GM_SUN_CGS
        assert math.isclose(m_bh, expected, rel_tol=1e-14)
        # Sanity check: ~1.18e8 M_sun for a 10^44 erg/s AGN with FWHM=4000 km/s
        assert 1.1e8 < m_bh < 1.25e8

    def test_blr_virial_mass_scaling(self) -> None:
        m0 = bhs.blr_virial_mass_msun(20.0, 3000.0, virial_factor_f=1.0)
        assert math.isclose(
            bhs.blr_virial_mass_msun(40.0, 3000.0, virial_factor_f=1.0),
            2.0 * m0,
            rel_tol=1e-14,
        )
        assert math.isclose(
            bhs.blr_virial_mass_msun(20.0, 6000.0, virial_factor_f=1.0),
            4.0 * m0,
            rel_tol=1e-14,
        )
        assert math.isclose(
            bhs.blr_virial_mass_msun(20.0, 3000.0, virial_factor_f=1.12),
            1.12 * m0,
            rel_tol=1e-14,
        )

    def test_single_epoch_blr_mass_dataclass(self) -> None:
        res = bhs.single_epoch_blr_mass(1.0e44, 4000.0)
        assert isinstance(res, bhs.BLRVirialMassResult)
        assert res.lambda_l5100_erg_s == 1.0e44
        assert res.fwhm_kms == 4000.0
        assert res.virial_factor_f == bhs.DEFAULT_BLR_VIRIAL_FACTOR_F
        assert res.r_blr_ld == bhs.bentz13_blr_radius_ld(1.0e44)
        assert res.m_bh_msun == bhs.blr_virial_mass_msun(res.r_blr_ld, 4000.0)

        with pytest.raises(FrozenInstanceError):
            res.m_bh_msun = 1.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        "bad_lum",
        [0.0, -1.0e44, float("nan"), float("inf"), True, False, None],
    )
    def test_bentz13_rejects_invalid_luminosity(self, bad_lum: Any) -> None:
        with pytest.raises(ValueError):
            bhs.bentz13_blr_radius_ld(bad_lum)

    @pytest.mark.parametrize(
        ("r_ld", "fwhm", "f_vir"),
        [
            (0.0, 4000.0, 1.12),
            (30.0, -4000.0, 1.12),
            (30.0, 4000.0, 0.0),
            (30.0, 4000.0, -1.0),
            (float("nan"), 4000.0, 1.12),
            (30.0, float("inf"), 1.12),
            (True, 4000.0, 1.12),
            (30.0, 4000.0, False),
        ],
    )
    def test_blr_virial_mass_rejects_invalid_inputs(self, r_ld: Any, fwhm: Any, f_vir: Any) -> None:
        with pytest.raises(ValueError):
            bhs.blr_virial_mass_msun(r_ld, fwhm, virial_factor_f=f_vir)


class TestSMBHHardeningRadius:
    def test_equal_mass_and_sphere_of_influence_relation(self) -> None:
        m = 1.0e8
        sigma = 200.0
        a_h = bhs.smbh_hardening_radius_pc(m, m, sigma)
        r_infl_tot = bhs.sphere_of_influence_pc(2.0 * m, sigma)
        # For equal masses: mu = m/2 = M_tot/4, so a_h = G*mu/(4*sigma^2) = r_infl(M_tot)/16
        assert math.isclose(a_h, r_infl_tot / 16.0, rel_tol=1e-14)
        assert math.isclose(a_h, bhs.sphere_of_influence_pc(m, sigma) / 8.0, rel_tol=1e-14)

    def test_symmetry_and_extreme_mass_ratio_limit(self) -> None:
        a1 = bhs.smbh_hardening_radius_pc(1.0e9, 1.0e7, 250.0)
        a2 = bhs.smbh_hardening_radius_pc(1.0e7, 1.0e9, 250.0)
        assert math.isclose(a1, a2, rel_tol=1e-15)

        # When m2 << m1, mu -> m2 so a_h -> r_infl(m2, sigma) / 4
        r_infl_small = bhs.sphere_of_influence_pc(1.0e7, 250.0)
        assert math.isclose(a1, 0.25 * r_infl_small / 1.01, rel_tol=1e-12)

    def test_binary_hardening_summary_dataclass(self) -> None:
        summary = bhs.smbh_binary_hardening_summary(3.0e8, 1.0e8, 220.0)
        assert isinstance(summary, bhs.SMBHBinaryHardeningSummary)
        assert summary.m1_msun == 3.0e8
        assert summary.m2_msun == 1.0e8
        assert summary.total_mass_msun == 4.0e8
        assert math.isclose(summary.reduced_mass_msun, 0.75e8, rel_tol=1e-14)
        assert math.isclose(summary.mass_ratio, 1.0 / 3.0, rel_tol=1e-14)
        assert summary.influence_radius_pc == bhs.sphere_of_influence_pc(4.0e8, 220.0)
        assert summary.hardening_radius_pc == bhs.smbh_hardening_radius_pc(3.0e8, 1.0e8, 220.0)
        assert summary.hardening_radius_pc < summary.influence_radius_pc

        with pytest.raises(FrozenInstanceError):
            summary.hardening_radius_pc = 0.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        ("m1", "m2", "sigma"),
        [
            (0.0, 1.0e8, 200.0),
            (1.0e8, -1.0e8, 200.0),
            (1.0e8, 1.0e8, 0.0),
            (float("nan"), 1.0e8, 200.0),
            (1.0e8, float("inf"), 200.0),
            (True, 1.0e8, 200.0),
            (1.0e8, False, 200.0),
            (1.0e8, 1.0e8, True),
        ],
    )
    def test_rejects_invalid_inputs(self, m1: Any, m2: Any, sigma: Any) -> None:
        with pytest.raises(ValueError):
            bhs.smbh_hardening_radius_pc(m1, m2, sigma)


class TestDataclassValidationAndExports:
    def test_reines_volonteri_params_validation(self) -> None:
        with pytest.raises(ValueError, match="sample"):
            bhs.ReinesVolonteri15Params(sample="invalid", alpha=7.45, beta=1.05)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="alpha"):
            bhs.ReinesVolonteri15Params(sample="agn", alpha=float("nan"), beta=1.05)
        with pytest.raises(ValueError, match="m_star_ref_msun"):
            bhs.ReinesVolonteri15Params(sample="agn", alpha=7.45, beta=1.05, m_star_ref_msun=0.0)

    def test_binary_summary_rejects_mass_ratio_above_one(self) -> None:
        with pytest.raises(ValueError, match="mass_ratio"):
            bhs.SMBHBinaryHardeningSummary(
                m1_msun=1.0e8,
                m2_msun=1.0e8,
                total_mass_msun=2.0e8,
                reduced_mass_msun=0.5e8,
                mass_ratio=1.5,
                sigma_kms=200.0,
                influence_radius_pc=20.0,
                hardening_radius_pc=1.25,
            )

    def test_all_exports_exist(self) -> None:
        for name in bhs.__all__:
            assert hasattr(bhs, name), f"Missing exported symbol: {name}"
