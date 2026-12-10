"""Unit tests for :mod:`cgs_client.galaxy_angular_momentum`."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_angular_momentum import (
    FALL_DISK_ALPHA,
    FALL_DISK_J0_DEX,
    FALL_ELLIPTICAL_ALPHA,
    FALL_ELLIPTICAL_J0_DEX,
    FALL_M_PIVOT_MSUN,
    FALL_RELATIONS,
    G_KPC_KMS2_PER_MSUN,
    SERSIC_N_MAX,
    SERSIC_N_MIN,
    AngularMomentumProfile,
    FallRelationParams,
    angular_momentum_retention_fj,
    disk_stability_q_from_j,
    exponential_disk_specific_j_kpc_kms,
    halo_specific_j_bullock01_kpc_kms,
    romanowsky_fall12_j_star_kpc_kms,
    sersic_specific_j_factor_kn,
    sersic_specific_j_kpc_kms,
    summarize_galaxy_angular_momentum,
)


class TestConstants:
    """Verify physical constants and scaling table values."""

    def test_g_astrophysical_units(self) -> None:
        assert math.isclose(G_KPC_KMS2_PER_MSUN, 4.30091727e-6, rel_tol=1e-7)

    def test_fall_relations_catalog(self) -> None:
        assert set(FALL_RELATIONS.keys()) == {"disk", "elliptical"}
        assert FALL_RELATIONS["disk"].j0_dex == FALL_DISK_J0_DEX == 3.24
        assert FALL_RELATIONS["disk"].alpha == FALL_DISK_ALPHA == 0.67
        assert FALL_RELATIONS["elliptical"].j0_dex == FALL_ELLIPTICAL_J0_DEX == 2.54
        assert FALL_RELATIONS["elliptical"].alpha == FALL_ELLIPTICAL_ALPHA == 0.67
        assert FALL_RELATIONS["disk"].m_pivot_msun == FALL_M_PIVOT_MSUN == 1.0e11


class TestExponentialDiskSpecificJ:
    """Tests for razor-thin exponential disk j_d = 2 R_d v_flat."""

    def test_milky_way_benchmark(self) -> None:
        j_mw = exponential_disk_specific_j_kpc_kms(3.0, 220.0)
        assert math.isclose(j_mw, 1320.0, rel_tol=1e-12)

    def test_linearity_in_radius_and_velocity(self) -> None:
        base = exponential_disk_specific_j_kpc_kms(2.5, 150.0)
        assert math.isclose(
            exponential_disk_specific_j_kpc_kms(5.0, 150.0), 2.0 * base, rel_tol=1e-12
        )
        assert math.isclose(
            exponential_disk_specific_j_kpc_kms(2.5, 300.0), 2.0 * base, rel_tol=1e-12
        )

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "3"])
    def test_invalid_inputs_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            exponential_disk_specific_j_kpc_kms(bad, 220.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            exponential_disk_specific_j_kpc_kms(3.0, bad)  # type: ignore[arg-type]


class TestSersicSpecificJFactorKn:
    """Tests for Romanowsky & Fall (2012) Eq. 14 k_n."""

    def test_canonical_sersic_indices(self) -> None:
        k1 = sersic_specific_j_factor_kn(1.0)
        k4 = sersic_specific_j_factor_kn(4.0)
        assert math.isclose(k1, 1.241, rel_tol=1e-12)
        assert math.isclose(k1, 1.24, abs_tol=0.005)
        assert math.isclose(k4, 2.258, rel_tol=1e-12)
        assert math.isclose(k4, 2.26, abs_tol=0.005)

    def test_bounds_and_monotonicity(self) -> None:
        ns = [SERSIC_N_MIN, 1.0, 2.0, 4.0, 6.0, SERSIC_N_MAX]
        ks = [sersic_specific_j_factor_kn(n) for n in ns]
        assert all(a < b for a, b in zip(ks, ks[1:]))
        assert math.isclose(ks[0], 1.15 + 0.029 * 0.5 + 0.062 * 0.25, rel_tol=1e-12)
        assert math.isclose(ks[-1], 1.15 + 0.029 * 10.0 + 0.062 * 100.0, rel_tol=1e-12)

    def test_sersic_specific_j_consistency_with_exponential_disk(self) -> None:
        # For an exponential disk (n = 1), R_e = 1.67835 R_d, so k_1 R_e v_s ~ 2.08 R_d v_s ~ 2 R_d v_flat.
        r_d = 3.0
        r_e = 1.67835 * r_d
        v_flat = 220.0
        j_sersic = sersic_specific_j_kpc_kms(1.0, v_flat, r_e)
        j_exact = exponential_disk_specific_j_kpc_kms(r_d, v_flat)
        assert math.isclose(j_sersic, j_exact, rel_tol=0.05)

    @pytest.mark.parametrize("bad_n", [0.49, 0.0, -1.0, 10.01, math.nan, math.inf, True, False, "1"])
    def test_invalid_sersic_n_rejected(self, bad_n: object) -> None:
        with pytest.raises(ValueError):
            sersic_specific_j_factor_kn(bad_n)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad", [0.0, -5.0, math.nan, math.inf, True, False])
    def test_sersic_specific_j_rejects_bad_kinematics(self, bad: object) -> None:
        with pytest.raises(ValueError):
            sersic_specific_j_kpc_kms(1.0, bad, 5.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sersic_specific_j_kpc_kms(1.0, 200.0, bad)  # type: ignore[arg-type]


class TestRomanowskyFall12Scaling:
    """Tests for Romanowsky & Fall (2012) / Fall & Romanowsky (2018) j*-M*."""

    def test_pivot_mass_values_and_morphology_offset(self) -> None:
        j_disk = romanowsky_fall12_j_star_kpc_kms(1.0e11, morphology="disk")
        j_ell = romanowsky_fall12_j_star_kpc_kms(1.0e11, morphology="elliptical")
        assert math.isclose(j_disk, 10.0**3.24, rel_tol=1e-12)
        assert math.isclose(j_ell, 10.0**2.54, rel_tol=1e-12)
        ratio = j_disk / j_ell
        assert math.isclose(ratio, 10.0**0.70, rel_tol=1e-12)
        assert 4.9 < ratio < 5.1

    def test_default_morphology_is_disk(self) -> None:
        assert romanowsky_fall12_j_star_kpc_kms(5.0e10) == romanowsky_fall12_j_star_kpc_kms(
            5.0e10, morphology="disk"
        )

    def test_power_law_slope_alpha(self) -> None:
        j_low = romanowsky_fall12_j_star_kpc_kms(1.0e10, morphology="disk")
        j_high = romanowsky_fall12_j_star_kpc_kms(1.0e11, morphology="disk")
        slope = math.log10(j_high / j_low) / math.log10(1.0e11 / 1.0e10)
        assert math.isclose(slope, 0.67, rel_tol=1e-12)

        # Constant offset factor across all stellar masses because alpha is identical.
        for mass in (1.0e9, 3.0e10, 5.0e11):
            r = romanowsky_fall12_j_star_kpc_kms(
                mass, morphology="disk"
            ) / romanowsky_fall12_j_star_kpc_kms(mass, morphology="elliptical")
            assert math.isclose(r, 10.0**0.70, rel_tol=1e-12)

    @pytest.mark.parametrize("bad_mass", [0.0, -1.0e10, math.nan, math.inf, True, False, "1e11"])
    def test_invalid_mass_rejected(self, bad_mass: object) -> None:
        with pytest.raises(ValueError):
            romanowsky_fall12_j_star_kpc_kms(bad_mass)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_morph", ["spiral", "S0", "Disk", "", None, 1, True])
    def test_invalid_morphology_rejected(self, bad_morph: object) -> None:
        with pytest.raises(ValueError):
            romanowsky_fall12_j_star_kpc_kms(1.0e11, morphology=bad_morph)  # type: ignore[arg-type]


class TestHaloSpecificJAndRetention:
    """Tests for Bullock et al. (2001) halo j and retention fraction f_j."""

    def test_bullock01_formula_and_milky_way_halo(self) -> None:
        lam = 0.035
        r_vir = 250.0
        v_vir = 160.0
        j_halo = halo_specific_j_bullock01_kpc_kms(lam, r_vir, v_vir)
        assert math.isclose(j_halo, math.sqrt(2.0) * lam * r_vir * v_vir, rel_tol=1e-12)
        assert math.isclose(j_halo, 1979.898987322333, rel_tol=1e-12)

    def test_retention_fj_physical_regimes(self) -> None:
        j_halo = halo_specific_j_bullock01_kpc_kms(0.035, 250.0, 160.0)
        j_mw_disk = exponential_disk_specific_j_kpc_kms(3.0, 220.0)
        f_j_disk = angular_momentum_retention_fj(j_mw_disk, j_halo)
        assert 0.6 <= f_j_disk <= 1.0

        j_ell = romanowsky_fall12_j_star_kpc_kms(1.0e11, morphology="elliptical")
        f_j_ell = angular_momentum_retention_fj(j_ell, j_halo)
        assert 0.1 <= f_j_ell <= 0.2

    @pytest.mark.parametrize("bad", [0.0, -0.05, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_halo_and_retention_inputs_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            halo_specific_j_bullock01_kpc_kms(bad, 250.0, 160.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            halo_specific_j_bullock01_kpc_kms(0.035, bad, 160.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            halo_specific_j_bullock01_kpc_kms(0.035, 250.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            angular_momentum_retention_fj(bad, 2000.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            angular_momentum_retention_fj(1320.0, bad)  # type: ignore[arg-type]


class TestDiskStabilityQ:
    """Tests for Obreschkow et al. (2016) Eq. 4 stability parameter q."""

    def test_milky_way_like_disk_q(self) -> None:
        j_mw = 1320.0
        m_disk = 6.0e10
        sigma_gas = 10.0
        q = disk_stability_q_from_j(j_mw, m_disk, sigma_gas)
        expected = (j_mw * sigma_gas) / (G_KPC_KMS2_PER_MSUN * m_disk)
        assert math.isclose(q, expected, rel_tol=1e-12)
        assert 0.04 < q < 0.06

    def test_dwarf_disk_has_higher_q_than_massive_disk(self) -> None:
        q_mw = disk_stability_q_from_j(1320.0, 6.0e10, 10.0)
        q_dwarf = disk_stability_q_from_j(200.0, 1.0e9, 10.0)
        assert q_dwarf > q_mw

    def test_scaling_dependencies(self) -> None:
        base = disk_stability_q_from_j(1000.0, 5.0e10, 10.0)
        assert math.isclose(
            disk_stability_q_from_j(2000.0, 5.0e10, 10.0), 2.0 * base, rel_tol=1e-12
        )
        assert math.isclose(
            disk_stability_q_from_j(1000.0, 5.0e10, 20.0), 2.0 * base, rel_tol=1e-12
        )
        assert math.isclose(
            disk_stability_q_from_j(1000.0, 1.0e11, 10.0), 0.5 * base, rel_tol=1e-12
        )

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False, "10"])
    def test_invalid_q_inputs_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            disk_stability_q_from_j(bad, 5.0e10, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            disk_stability_q_from_j(1000.0, bad, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            disk_stability_q_from_j(1000.0, 5.0e10, bad)  # type: ignore[arg-type]


class TestDataclassesAndSummary:
    """Tests for frozen dataclasses and summarize_galaxy_angular_momentum."""

    def test_fall_relation_params_frozen_and_validated(self) -> None:
        params = FallRelationParams(morphology="disk", j0_dex=3.24, alpha=0.67)
        with pytest.raises(FrozenInstanceError):
            params.alpha = 0.7  # type: ignore[misc]
        with pytest.raises(ValueError):
            FallRelationParams(morphology="disk", j0_dex=3.24, alpha=0.67, m_pivot_msun=-1.0)
        with pytest.raises(ValueError):
            FallRelationParams(morphology="disk", j0_dex=3.24, alpha=0.67, scatter_dex=-0.1)

    def test_summarize_without_and_with_stability_q(self) -> None:
        prof = summarize_galaxy_angular_momentum(1320.0, 0.035, 250.0, 160.0)
        assert isinstance(prof, AngularMomentumProfile)
        assert prof.stability_q is None
        assert math.isclose(
            prof.retention_fj, prof.j_star_kpc_kms / prof.j_halo_kpc_kms, rel_tol=1e-12
        )

        prof_q = summarize_galaxy_angular_momentum(
            1320.0,
            0.035,
            250.0,
            160.0,
            m_disk_msun=6.0e10,
            sigma_gas_kms=10.0,
        )
        assert prof_q.stability_q is not None
        assert math.isclose(
            prof_q.stability_q,
            disk_stability_q_from_j(1320.0, 6.0e10, 10.0),
            rel_tol=1e-12,
        )

        with pytest.raises(FrozenInstanceError):
            prof_q.retention_fj = 1.0  # type: ignore[misc]

    def test_summarize_partial_stability_args_rejected(self) -> None:
        with pytest.raises(ValueError):
            summarize_galaxy_angular_momentum(1320.0, 0.035, 250.0, 160.0, m_disk_msun=6.0e10)
        with pytest.raises(ValueError):
            summarize_galaxy_angular_momentum(1320.0, 0.035, 250.0, 160.0, sigma_gas_kms=10.0)
