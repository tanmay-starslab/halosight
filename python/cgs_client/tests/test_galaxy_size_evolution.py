"""Tests for cgs_client.galaxy_size_evolution."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

import cgs_client.galaxy_size_evolution as gse
from cgs_client.galaxy_size_evolution import (
    ARCSEC_PER_RADIAN,
    BARRO13_COMPACT_LOG10_SIGMA15_THRESHOLD,
    EXP_DISK_RE_OVER_RD,
    KRAVTSOV13_HALF_MASS_RATIO,
    MMW98_DEFAULT_SPIN_LAMBDA,
    VANDERWEL14_EARLY_A0_KPC,
    VANDERWEL14_EARLY_ALPHA,
    VANDERWEL14_EARLY_BETA_Z,
    VANDERWEL14_LATE_A0_KPC,
    VANDERWEL14_LATE_ALPHA,
    VANDERWEL14_LATE_BETA_Z,
    VANDERWEL14_PIVOT_MASS_MSUN,
    GalaxySizeProfile,
    MMW98DiskSizes,
    SizeMassRelationParams,
    angular_diameter_size_arcsec,
    barro13_compactness_sigma15,
    effective_stellar_surface_density_msun_kpc2,
    evaluate_galaxy_size_profile,
    is_compact_galaxy,
    kravtsov13_half_mass_radius_kpc,
    mmw98_disk_half_mass_radius_kpc,
    mmw98_disk_scale_length_kpc,
    mmw98_disk_sizes,
    vanderwel14_effective_radius_kpc,
    vanderwel14_params,
)


class TestVanDerWel14SizeMassRedshift:
    """Tests for van der Wel et al. (2014, ApJ 788, 28, Table 1 & §4)."""

    def test_pivot_mass_z0_values(self) -> None:
        r_late = vanderwel14_effective_radius_kpc(VANDERWEL14_PIVOT_MASS_MSUN, 0.0, galaxy_type="late")
        r_early = vanderwel14_effective_radius_kpc(VANDERWEL14_PIVOT_MASS_MSUN, 0.0, galaxy_type="early")
        assert r_late == pytest.approx(VANDERWEL14_LATE_A0_KPC, rel=1e-12)
        assert r_early == pytest.approx(VANDERWEL14_EARLY_A0_KPC, rel=1e-12)
        assert r_late == pytest.approx(8.9, rel=1e-12)
        assert r_early == pytest.approx(5.6, rel=1e-12)

    def test_default_galaxy_type_is_late(self) -> None:
        assert vanderwel14_effective_radius_kpc(5.0e10, 0.5) == pytest.approx(
            vanderwel14_effective_radius_kpc(5.0e10, 0.5, galaxy_type="late"),
            rel=1e-12,
        )

    def test_early_type_more_compact_and_faster_evolution(self) -> None:
        r_late_z0 = vanderwel14_effective_radius_kpc(5.0e10, 0.0, galaxy_type="late")
        r_early_z0 = vanderwel14_effective_radius_kpc(5.0e10, 0.0, galaxy_type="early")
        r_late_z2 = vanderwel14_effective_radius_kpc(5.0e10, 2.0, galaxy_type="late")
        r_early_z2 = vanderwel14_effective_radius_kpc(5.0e10, 2.0, galaxy_type="early")

        # Early-type galaxies are more compact than late-type at M* = 5e10 Msun.
        assert r_early_z0 < r_late_z0
        assert r_early_z2 < r_late_z2

        # Early-type galaxies shrink faster with redshift: (1+z)^-1.48 vs (1+z)^-0.75.
        late_shrink_ratio = r_late_z2 / r_late_z0
        early_shrink_ratio = r_early_z2 / r_early_z0
        assert late_shrink_ratio == pytest.approx(3.0 ** (-VANDERWEL14_LATE_BETA_Z), rel=1e-12)
        assert early_shrink_ratio == pytest.approx(3.0 ** (-VANDERWEL14_EARLY_BETA_Z), rel=1e-12)
        assert early_shrink_ratio < late_shrink_ratio

    def test_mass_power_law_scaling(self) -> None:
        m1 = 1.0e10
        m2 = 1.0e11
        z = 1.0
        ratio_late = vanderwel14_effective_radius_kpc(m2, z, galaxy_type="late") / vanderwel14_effective_radius_kpc(
            m1, z, galaxy_type="late"
        )
        ratio_early = vanderwel14_effective_radius_kpc(m2, z, galaxy_type="early") / vanderwel14_effective_radius_kpc(
            m1, z, galaxy_type="early"
        )
        assert ratio_late == pytest.approx(10.0**VANDERWEL14_LATE_ALPHA, rel=1e-12)
        assert ratio_early == pytest.approx(10.0**VANDERWEL14_EARLY_ALPHA, rel=1e-12)
        assert ratio_early > ratio_late

    def test_params_dataclass(self) -> None:
        p_late = vanderwel14_params("late")
        p_early = vanderwel14_params("early")
        assert isinstance(p_late, SizeMassRelationParams)
        assert p_late == SizeMassRelationParams("late", 8.9, 0.22, 0.75, 5.0e10)
        assert p_early == SizeMassRelationParams("early", 5.6, 0.75, 1.48, 5.0e10)
        with pytest.raises(dataclasses.FrozenInstanceError):
            p_late.a0_kpc = 10.0  # type: ignore[misc]


class TestMMW98AndKravtsov13:
    """Tests for Mo, Mao & White (1998) disk sizes and Kravtsov (2013) halo relation."""

    def test_mmw98_disk_scale_length_exact(self) -> None:
        r_vir = 200.0
        expected = (1.0 / math.sqrt(2.0)) * MMW98_DEFAULT_SPIN_LAMBDA * r_vir
        assert mmw98_disk_scale_length_kpc(r_vir) == pytest.approx(expected, rel=1e-12)

    def test_mmw98_linear_scalings(self) -> None:
        base = mmw98_disk_scale_length_kpc(250.0, 0.035, j_d_over_m_d=1.0)
        assert mmw98_disk_scale_length_kpc(500.0, 0.035, j_d_over_m_d=1.0) == pytest.approx(2.0 * base, rel=1e-12)
        assert mmw98_disk_scale_length_kpc(250.0, 0.070, j_d_over_m_d=1.0) == pytest.approx(2.0 * base, rel=1e-12)
        assert mmw98_disk_scale_length_kpc(250.0, 0.035, j_d_over_m_d=0.5) == pytest.approx(0.5 * base, rel=1e-12)

    def test_exponential_disk_half_mass_identity(self) -> None:
        # For an exponential surface density profile Sigma(r) ~ exp(-r / R_d),
        # M(<r)/M_tot = 1 - (1 + r/R_d) exp(-r/R_d) = 1/2 at r/R_d = 1.67834699...
        x = EXP_DISK_RE_OVER_RD
        assert (1.0 + x) * math.exp(-x) == pytest.approx(0.5, abs=1e-15)
        assert x == pytest.approx(1.67834699, rel=1e-8)

        r_d = mmw98_disk_scale_length_kpc(200.0, 0.04, j_d_over_m_d=0.8)
        r_e = mmw98_disk_half_mass_radius_kpc(200.0, 0.04, j_d_over_m_d=0.8)
        assert r_e == pytest.approx(EXP_DISK_RE_OVER_RD * r_d, rel=1e-12)

    def test_mmw98_disk_sizes_dataclass(self) -> None:
        sizes = mmw98_disk_sizes(220.0, 0.035, j_d_over_m_d=0.9)
        assert isinstance(sizes, MMW98DiskSizes)
        assert sizes.scale_length_kpc == pytest.approx(
            mmw98_disk_scale_length_kpc(220.0, 0.035, j_d_over_m_d=0.9), rel=1e-12
        )
        assert sizes.half_mass_radius_kpc == pytest.approx(
            mmw98_disk_half_mass_radius_kpc(220.0, 0.035, j_d_over_m_d=0.9), rel=1e-12
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            sizes.scale_length_kpc = 1.0  # type: ignore[misc]

    def test_kravtsov13_half_mass_radius(self) -> None:
        assert kravtsov13_half_mass_radius_kpc(200.0) == pytest.approx(3.0, rel=1e-12)
        assert kravtsov13_half_mass_radius_kpc(200.0, ratio=0.02) == pytest.approx(4.0, rel=1e-12)
        assert KRAVTSOV13_HALF_MASS_RATIO == pytest.approx(0.015, rel=1e-12)


class TestSurfaceDensityCompactnessAndAngularSize:
    """Tests for Sigma_e, Barro+13 Sigma_1.5, compactness flag, and angular size."""

    def test_effective_surface_density_exact(self) -> None:
        m_star = 1.0e11
        r_eff = 2.0
        expected = m_star / (2.0 * math.pi * r_eff**2)
        assert effective_stellar_surface_density_msun_kpc2(m_star, r_eff) == pytest.approx(expected, rel=1e-12)
        # Halving R_e increases Sigma_e by 4x.
        assert effective_stellar_surface_density_msun_kpc2(m_star, 1.0) == pytest.approx(4.0 * expected, rel=1e-12)

    def test_barro13_compactness_sigma15_and_threshold(self) -> None:
        assert barro13_compactness_sigma15(1.0e11, 4.0) == pytest.approx(1.0e11 / 8.0, rel=1e-12)

        # Boundary at log10(Sigma_1.5) == 10.3 with R_e = 1.0 kpc -> M* = 10^10.3 Msun.
        m_boundary = 10.0**BARRO13_COMPACT_LOG10_SIGMA15_THRESHOLD
        assert is_compact_galaxy(m_boundary, 1.0) is True
        assert is_compact_galaxy(m_boundary * 1.0001, 1.0) is True
        assert is_compact_galaxy(m_boundary * 0.9999, 1.0) is False

        # Custom threshold check.
        assert is_compact_galaxy(1.0e10, 1.0, log10_sigma15_threshold=9.9) is True
        assert is_compact_galaxy(1.0e10, 1.0, log10_sigma15_threshold=10.1) is False

    def test_physical_compactness_z2_quiescent_vs_z0_disk(self) -> None:
        # Massive quiescent galaxy at z=2 (10^11 Msun) should be compact (Barro+13).
        r_e_z2_early = vanderwel14_effective_radius_kpc(1.0e11, 2.0, galaxy_type="early")
        assert is_compact_galaxy(1.0e11, r_e_z2_early) is True

        # Local late-type galaxy at z=0 (5e10 Msun, R_e = 8.9 kpc) should not be compact.
        r_e_z0_late = vanderwel14_effective_radius_kpc(5.0e10, 0.0, galaxy_type="late")
        assert is_compact_galaxy(5.0e10, r_e_z0_late) is False

    def test_angular_diameter_size_canonical_1kpc_at_206_2648_mpc(self) -> None:
        # 1 kpc at D_A = 206.2648 Mpc subtends 1.0 arcsec.
        theta = angular_diameter_size_arcsec(1.0, 206.2648)
        assert theta == pytest.approx(1.0, rel=1e-6)

        # Exact radian-to-arcsec calibration.
        d_a_exact_mpc = ARCSEC_PER_RADIAN / 1000.0
        assert angular_diameter_size_arcsec(1.0, d_a_exact_mpc) == pytest.approx(1.0, rel=1e-12)
        assert angular_diameter_size_arcsec(5.0, d_a_exact_mpc) == pytest.approx(5.0, rel=1e-12)
        assert angular_diameter_size_arcsec(1.0, 2.0 * d_a_exact_mpc) == pytest.approx(0.5, rel=1e-12)

    def test_evaluate_galaxy_size_profile(self) -> None:
        profile = evaluate_galaxy_size_profile(
            1.0e11,
            2.0,
            galaxy_type="early",
            angular_diameter_distance_mpc=1700.0,
        )
        assert isinstance(profile, GalaxySizeProfile)
        expected_re = vanderwel14_effective_radius_kpc(1.0e11, 2.0, galaxy_type="early")
        assert profile.r_eff_kpc == pytest.approx(expected_re, rel=1e-12)
        assert profile.sigma_e_msun_kpc2 == pytest.approx(
            effective_stellar_surface_density_msun_kpc2(1.0e11, expected_re), rel=1e-12
        )
        assert profile.sigma15_msun_kpc15 == pytest.approx(
            barro13_compactness_sigma15(1.0e11, expected_re), rel=1e-12
        )
        assert profile.log10_sigma15 == pytest.approx(math.log10(profile.sigma15_msun_kpc15), rel=1e-12)
        assert profile.is_compact is True
        assert profile.angular_size_arcsec == pytest.approx(
            angular_diameter_size_arcsec(expected_re, 1700.0), rel=1e-12
        )

        profile_no_da = evaluate_galaxy_size_profile(5.0e10, 0.0, galaxy_type="late")
        assert profile_no_da.angular_size_arcsec is None
        assert profile_no_da.is_compact is False
        with pytest.raises(dataclasses.FrozenInstanceError):
            profile_no_da.r_eff_kpc = 1.0  # type: ignore[misc]


class TestInputValidation:
    """Strict validation tests rejecting booleans, non-finite, and out-of-range inputs."""

    @pytest.mark.parametrize("bad_pos", [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "10", None])
    def test_positive_inputs_rejected(self, bad_pos: Any) -> None:
        with pytest.raises(ValueError):
            vanderwel14_effective_radius_kpc(bad_pos, 0.5)
        with pytest.raises(ValueError):
            mmw98_disk_scale_length_kpc(bad_pos)
        with pytest.raises(ValueError):
            mmw98_disk_scale_length_kpc(200.0, bad_pos)
        with pytest.raises(ValueError):
            mmw98_disk_scale_length_kpc(200.0, 0.035, j_d_over_m_d=bad_pos)
        with pytest.raises(ValueError):
            kravtsov13_half_mass_radius_kpc(bad_pos)
        with pytest.raises(ValueError):
            kravtsov13_half_mass_radius_kpc(200.0, ratio=bad_pos)
        with pytest.raises(ValueError):
            effective_stellar_surface_density_msun_kpc2(bad_pos, 2.0)
        with pytest.raises(ValueError):
            effective_stellar_surface_density_msun_kpc2(1.0e10, bad_pos)
        with pytest.raises(ValueError):
            barro13_compactness_sigma15(bad_pos, 2.0)
        with pytest.raises(ValueError):
            barro13_compactness_sigma15(1.0e10, bad_pos)
        with pytest.raises(ValueError):
            is_compact_galaxy(bad_pos, 2.0)
        with pytest.raises(ValueError):
            is_compact_galaxy(1.0e10, bad_pos)
        with pytest.raises(ValueError):
            angular_diameter_size_arcsec(bad_pos, 200.0)
        with pytest.raises(ValueError):
            angular_diameter_size_arcsec(1.0, bad_pos)

    @pytest.mark.parametrize("bad_z", [-0.01, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "0", None])
    def test_redshift_validation(self, bad_z: Any) -> None:
        with pytest.raises(ValueError):
            vanderwel14_effective_radius_kpc(5.0e10, bad_z)
        with pytest.raises(ValueError):
            evaluate_galaxy_size_profile(5.0e10, bad_z)

    @pytest.mark.parametrize("bad_type", ["spiral", "quiescent", "LATE", "EARLY", "", None, 1, True])
    def test_galaxy_type_validation(self, bad_type: Any) -> None:
        with pytest.raises(ValueError):
            vanderwel14_params(bad_type)
        with pytest.raises(ValueError):
            vanderwel14_effective_radius_kpc(5.0e10, 0.0, galaxy_type=bad_type)

    @pytest.mark.parametrize("bad_thresh", [float("nan"), float("inf"), float("-inf"), True, False, "10.3", None])
    def test_compactness_threshold_validation(self, bad_thresh: Any) -> None:
        with pytest.raises(ValueError):
            is_compact_galaxy(1.0e11, 2.0, log10_sigma15_threshold=bad_thresh)

    def test_module_all_exports_exist(self) -> None:
        for name in gse.__all__:
            assert hasattr(gse, name)
