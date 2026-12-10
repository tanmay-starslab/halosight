"""Unit tests for pure-Python analytic galactic disk and halo potential utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import cosmology_utils, galactic_potentials, orbital_dynamics, units
from cgs_client.galactic_potentials import (
    G_KPC_KMS2_MSUN,
    KPC_PER_KMS_TO_GYR,
    isochrone_potential_kms2,
    isochrone_radial_period_gyr,
    logarithmic_halo_v_circ_kms,
    miyamoto_nagai_midplane_v_circ_kms,
    miyamoto_nagai_potential_kms2,
    miyamoto_nagai_vertical_accel_kms2_kpc,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & module API consistency
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_sibling_modules(self) -> None:
        assert G_KPC_KMS2_MSUN == pytest.approx(cosmology_utils.G_KPC_KMS2_MSUN, rel=1e-15)
        assert KPC_PER_KMS_TO_GYR == pytest.approx(orbital_dynamics.KPC_PER_KMS_TO_GYR, rel=1e-15)
        expected_kpc_per_kms_to_gyr = units.KPC_CM / (units.KM_CM * units.GYR_S)
        assert KPC_PER_KMS_TO_GYR == pytest.approx(expected_kpc_per_kms_to_gyr, rel=1e-14)

    def test_all_exports_exist(self) -> None:
        for name in galactic_potentials.__all__:
            assert hasattr(galactic_potentials, name)


# ---------------------------------------------------------------------------
# Miyamoto-Nagai potential, circular velocity & vertical acceleration
# ---------------------------------------------------------------------------


class TestMiyamotoNagaiPotential:
    @pytest.mark.parametrize(
        ("r_cyl", "z_kpc", "b_kpc"),
        [
            (0.0, 0.0, 1.5),
            (3.0, 0.0, 1.5),
            (0.0, 4.0, 1.5),
            (5.0, 2.5, 0.8),
            (8.2, -1.7, 2.0),
        ],
    )
    def test_a_zero_reduces_exactly_to_plummer_sphere(
        self,
        r_cyl: float,
        z_kpc: float,
        b_kpc: float,
    ) -> None:
        m_disk = 5.0e10
        phi = miyamoto_nagai_potential_kms2(r_cyl, z_kpc, m_disk, 0.0, b_kpc)
        expected_plummer = -(G_KPC_KMS2_MSUN * m_disk) / math.sqrt(
            r_cyl * r_cyl + z_kpc * z_kpc + b_kpc * b_kpc
        )
        assert isinstance(phi, float)
        assert phi == pytest.approx(expected_plummer, rel=1e-15)

    @pytest.mark.parametrize(
        ("r_cyl", "z_kpc", "a_kpc"),
        [
            (0.0, 0.0, 3.0),
            (4.0, 0.0, 3.0),
            (4.0, 2.0, 3.0),
            (4.0, -2.0, 3.0),
            (12.0, 0.5, 6.5),
        ],
    )
    def test_b_zero_reduces_exactly_to_kuzmin_thin_disk(
        self,
        r_cyl: float,
        z_kpc: float,
        a_kpc: float,
    ) -> None:
        m_disk = 6.5e10
        phi = miyamoto_nagai_potential_kms2(r_cyl, z_kpc, m_disk, a_kpc, 0.0)
        expected_kuzmin = -(G_KPC_KMS2_MSUN * m_disk) / math.hypot(r_cyl, a_kpc + abs(z_kpc))
        assert isinstance(phi, float)
        assert phi == pytest.approx(expected_kuzmin, rel=1e-15)

    def test_symmetry_origin_scaling_and_far_field_kepler_limit(self) -> None:
        m_disk = 6.5e10
        a_kpc = 3.5
        b_kpc = 0.53

        # Even symmetry in z
        for r_cyl, z_kpc in ((0.0, 1.0), (8.2, 0.3), (15.0, 5.0)):
            assert miyamoto_nagai_potential_kms2(
                r_cyl, z_kpc, m_disk, a_kpc, b_kpc
            ) == pytest.approx(
                miyamoto_nagai_potential_kms2(r_cyl, -z_kpc, m_disk, a_kpc, b_kpc),
                rel=1e-15,
            )

        # Finite central well depth Phi(0, 0) = -G M / (a + b)
        phi_origin = miyamoto_nagai_potential_kms2(0.0, 0.0, m_disk, a_kpc, b_kpc)
        assert phi_origin == pytest.approx(-(G_KPC_KMS2_MSUN * m_disk) / (a_kpc + b_kpc), rel=1e-15)

        # Linear scaling in mass & integer inputs accepted
        phi_1 = miyamoto_nagai_potential_kms2(8, 1, 10_000_000_000, 3, 1)
        phi_2 = miyamoto_nagai_potential_kms2(8.0, 1.0, 2.0e10, 3.0, 1.0)
        assert isinstance(phi_1, float)
        assert phi_2 == pytest.approx(2.0 * phi_1, rel=1e-15)

        # Far-field Keplerian limit: r >> a, b => Phi -> -G M / r
        r_far = 1.0e6
        z_far = 2.0e6
        r_sph = math.hypot(r_far, z_far)
        phi_far = miyamoto_nagai_potential_kms2(r_far, z_far, m_disk, a_kpc, b_kpc)
        assert phi_far == pytest.approx(-(G_KPC_KMS2_MSUN * m_disk) / r_sph, rel=1e-5)


class TestMiyamotoNagaiMidplaneVCirc:
    @pytest.mark.parametrize(
        ("r_cyl", "a_kpc", "b_kpc"),
        [
            (1.5, 3.5, 0.53),
            (8.2, 3.5, 0.53),
            (20.0, 6.5, 0.26),
            (4.0, 0.0, 2.0),  # Plummer sphere limit
            (6.0, 4.0, 0.0),  # Kuzmin thin disk limit
        ],
    )
    def test_exact_finite_difference_radial_derivative(
        self,
        r_cyl: float,
        a_kpc: float,
        b_kpc: float,
    ) -> None:
        m_disk = 6.5e10
        h = 1.0e-5 * r_cyl
        phi_plus = miyamoto_nagai_potential_kms2(r_cyl + h, 0.0, m_disk, a_kpc, b_kpc)
        phi_minus = miyamoto_nagai_potential_kms2(r_cyl - h, 0.0, m_disk, a_kpc, b_kpc)
        dphi_dr = (phi_plus - phi_minus) / (2.0 * h)

        v_c = miyamoto_nagai_midplane_v_circ_kms(r_cyl, m_disk, a_kpc, b_kpc)
        assert isinstance(v_c, float)
        assert v_c * v_c == pytest.approx(r_cyl * dphi_dr, rel=1e-9)

    def test_origin_peak_mass_scaling_and_keplerian_tail(self) -> None:
        m_disk = 6.5e10
        a_kpc = 3.5
        b_kpc = 0.53

        # Zero at R = 0
        assert miyamoto_nagai_midplane_v_circ_kms(0.0, m_disk, a_kpc, b_kpc) == 0.0

        # Exact peak of v_c(R) occurs at R_peak = sqrt(2) * (a + b)
        r_peak = math.sqrt(2.0) * (a_kpc + b_kpc)
        v_peak = miyamoto_nagai_midplane_v_circ_kms(r_peak, m_disk, a_kpc, b_kpc)
        assert v_peak > miyamoto_nagai_midplane_v_circ_kms(0.99 * r_peak, m_disk, a_kpc, b_kpc)
        assert v_peak > miyamoto_nagai_midplane_v_circ_kms(1.01 * r_peak, m_disk, a_kpc, b_kpc)

        # Milky Way-like disk at R = 8.2 kpc gives realistic ~160-180 km/s
        v_solar = miyamoto_nagai_midplane_v_circ_kms(8.2, m_disk, a_kpc, b_kpc)
        assert 150.0 < v_solar < 190.0

        # Mass scaling: v_c proportional to sqrt(M)
        assert miyamoto_nagai_midplane_v_circ_kms(8.2, 4.0 * m_disk, a_kpc, b_kpc) == pytest.approx(
            2.0 * v_solar, rel=1e-15
        )

        # Far-field Keplerian limit (also verifies no overflow at very large R)
        r_far = 1.0e8
        v_far = miyamoto_nagai_midplane_v_circ_kms(r_far, m_disk, a_kpc, b_kpc)
        assert v_far == pytest.approx(math.sqrt(G_KPC_KMS2_MSUN * m_disk / r_far), rel=1e-7)


class TestMiyamotoNagaiVerticalAccel:
    @pytest.mark.parametrize(
        ("r_cyl", "z_kpc", "a_kpc", "b_kpc"),
        [
            (0.0, 0.5, 3.5, 0.53),
            (8.2, 0.3, 3.5, 0.53),
            (8.2, -1.2, 3.5, 0.53),
            (15.0, 4.0, 6.5, 0.26),
            (3.0, 2.0, 0.0, 1.5),  # Plummer limit
            (5.0, 1.5, 3.0, 0.0),  # Kuzmin off-midplane
            (5.0, -1.5, 3.0, 0.0),  # Kuzmin negative z
        ],
    )
    def test_exact_finite_difference_vertical_derivative(
        self,
        r_cyl: float,
        z_kpc: float,
        a_kpc: float,
        b_kpc: float,
    ) -> None:
        m_disk = 6.5e10
        h = 1.0e-5 * max(1.0, abs(z_kpc))
        phi_plus = miyamoto_nagai_potential_kms2(r_cyl, z_kpc + h, m_disk, a_kpc, b_kpc)
        phi_minus = miyamoto_nagai_potential_kms2(r_cyl, z_kpc - h, m_disk, a_kpc, b_kpc)
        expected_az = -(phi_plus - phi_minus) / (2.0 * h)

        az = miyamoto_nagai_vertical_accel_kms2_kpc(r_cyl, z_kpc, m_disk, a_kpc, b_kpc)
        assert isinstance(az, float)
        assert az == pytest.approx(expected_az, rel=1e-9)

    def test_odd_symmetry_restoring_sign_and_midplane_zero(self) -> None:
        m_disk = 6.5e10
        a_kpc = 3.5
        b_kpc = 0.53

        # Zero at midplane (including -0.0 and Kuzmin b = 0)
        assert miyamoto_nagai_vertical_accel_kms2_kpc(8.2, 0.0, m_disk, a_kpc, b_kpc) == 0.0
        assert miyamoto_nagai_vertical_accel_kms2_kpc(8.2, -0.0, m_disk, a_kpc, b_kpc) == 0.0
        assert miyamoto_nagai_vertical_accel_kms2_kpc(8.2, 0.0, m_disk, a_kpc, 0.0) == 0.0

        # Odd symmetry and restoring direction
        for r_cyl, z_pos in ((0.0, 0.2), (8.2, 0.5), (12.0, 3.0)):
            az_pos = miyamoto_nagai_vertical_accel_kms2_kpc(r_cyl, z_pos, m_disk, a_kpc, b_kpc)
            az_neg = miyamoto_nagai_vertical_accel_kms2_kpc(r_cyl, -z_pos, m_disk, a_kpc, b_kpc)
            assert az_pos < 0.0
            assert az_neg > 0.0
            assert az_neg == pytest.approx(-az_pos, rel=1e-15)

    def test_kuzmin_thin_disk_midplane_jump_matches_gauss_law(self) -> None:
        # For a Kuzmin disk (b = 0), Sigma(R) = a M / [2 pi (R^2 + a^2)^(3/2)],
        # so lim_{z->0+} a_z = -2 pi G Sigma(R) = -G M a / (R^2 + a^2)^(3/2).
        m_disk = 5.0e10
        a_kpc = 3.0
        r_cyl = 4.0
        az_above = miyamoto_nagai_vertical_accel_kms2_kpc(r_cyl, 1.0e-12, m_disk, a_kpc, 0.0)
        expected = -(G_KPC_KMS2_MSUN * m_disk * a_kpc) / math.pow(
            r_cyl * r_cyl + a_kpc * a_kpc, 1.5
        )
        assert az_above == pytest.approx(expected, rel=1e-10)


# ---------------------------------------------------------------------------
# Cored logarithmic halo
# ---------------------------------------------------------------------------


class TestLogarithmicHaloVCirc:
    def test_exact_values_and_asymptotic_regimes(self) -> None:
        v_0 = 220.0
        r_core = 5.0

        # Zero at r = 0
        assert logarithmic_halo_v_circ_kms(0.0, v_0, r_core) == 0.0

        # At r = r_core, v_c = v_0 / sqrt(2)
        assert logarithmic_halo_v_circ_kms(r_core, v_0, r_core) == pytest.approx(
            v_0 / math.sqrt(2.0), rel=1e-15
        )

        # Solid-body linear regime at r << r_core: v_c ~ v_0 * (r / r_core)
        r_small = 1.0e-5 * r_core
        assert logarithmic_halo_v_circ_kms(r_small, v_0, r_core) == pytest.approx(
            v_0 * (r_small / r_core), rel=1e-9
        )

        # Flat asymptotic regime at r >> r_core: v_c -> v_0 (including huge r without overflow)
        assert logarithmic_halo_v_circ_kms(1.0e5 * r_core, v_0, r_core) == pytest.approx(
            v_0, rel=1e-9
        )
        assert logarithmic_halo_v_circ_kms(1.0e150, v_0, r_core) == pytest.approx(v_0, rel=1e-15)

    def test_monotonicity_and_scaling(self) -> None:
        radii = (0.0, 0.5, 1.0, 5.0, 10.0, 50.0, 200.0)
        vels = [logarithmic_halo_v_circ_kms(r, 200.0, 4.0) for r in radii]
        assert all(a < b for a, b in zip(vels, vels[1:]))
        assert all(v < 200.0 for v in vels)

        # Linear scaling in v_0 and integer inputs accepted
        v1 = logarithmic_halo_v_circ_kms(10, 150, 5)
        v2 = logarithmic_halo_v_circ_kms(10.0, 300.0, 5.0)
        assert isinstance(v1, float)
        assert v2 == pytest.approx(2.0 * v1, rel=1e-15)


# ---------------------------------------------------------------------------
# Hénon isochrone potential & radial period
# ---------------------------------------------------------------------------


class TestIsochronePotentialAndPeriod:
    def test_central_potential_kepler_limit_and_monotonicity(self) -> None:
        m_total = 1.0e12
        b_kpc = 3.0

        # Central potential Phi(0) = -G M / (2 b)
        phi_0 = isochrone_potential_kms2(0.0, m_total, b_kpc)
        assert isinstance(phi_0, float)
        assert phi_0 == pytest.approx(-(G_KPC_KMS2_MSUN * m_total) / (2.0 * b_kpc), rel=1e-15)

        # Kepler limit as b -> 0+: Phi(r) -> -G M / r
        r_kpc = 10.0
        phi_kepler_limit = isochrone_potential_kms2(r_kpc, m_total, 1.0e-10)
        expected_kepler = -(G_KPC_KMS2_MSUN * m_total) / r_kpc
        assert phi_kepler_limit == pytest.approx(expected_kepler, rel=1e-10)

        # Monotonically increasing (less negative) with radius
        radii = (0.0, 1.0, 3.0, 10.0, 50.0, 200.0)
        phis = [isochrone_potential_kms2(r, m_total, b_kpc) for r in radii]
        assert all(a < b < 0.0 for a, b in zip(phis, phis[1:]))

        # Linear scaling in total mass
        assert isochrone_potential_kms2(10.0, 2.0 * m_total, b_kpc) == pytest.approx(
            2.0 * isochrone_potential_kms2(10.0, m_total, b_kpc), rel=1e-15
        )

    def test_radial_period_kepler_equivalence_and_energy_scaling(self) -> None:
        # In the Kepler limit (b -> 0), a circular orbit at radius r has
        # v_c = sqrt(G M / r), E = -G M / (2 r), and T_r = T_orb = 2 pi r / v_c.
        m_total = 1.0e12
        r_kpc = 50.0
        v_c = math.sqrt(G_KPC_KMS2_MSUN * m_total / r_kpc)
        energy = -0.5 * v_c * v_c
        t_r = isochrone_radial_period_gyr(energy, m_total)
        t_orb = orbital_dynamics.circular_orbital_period_gyr(r_kpc, v_c)
        assert isinstance(t_r, float)
        assert t_r == pytest.approx(t_orb, rel=1e-15)

        # Exact energy scaling: T_r proportional to (-E)^(-3/2)
        # 4x deeper binding energy => 4^(-3/2) = 1/8x radial period
        t_deeper = isochrone_radial_period_gyr(4.0 * energy, m_total)
        assert t_deeper == pytest.approx(t_r / 8.0, rel=1e-15)

        # Linear scaling in total mass
        t_double_mass = isochrone_radial_period_gyr(energy, 2.0 * m_total)
        assert t_double_mass == pytest.approx(2.0 * t_r, rel=1e-15)

        # Integer inputs accepted
        t_int = isochrone_radial_period_gyr(-10_000, 100_000_000_000)
        assert isinstance(t_int, float)
        assert t_int > 0.0


# ---------------------------------------------------------------------------
# Input validation & domain guards
# ---------------------------------------------------------------------------


_BAD_REAL_VALUES: tuple[Any, ...] = (
    float("nan"),
    float("inf"),
    float("-inf"),
    True,
    False,
    _FakeNumpyBool(1),
    None,
    "10.0",
    1.0 + 0.0j,
)

_BAD_NON_NEGATIVE_VALUES: tuple[Any, ...] = (
    -1.0,
    -1.0e-12,
    *_BAD_REAL_VALUES,
)

_BAD_POSITIVE_VALUES: tuple[Any, ...] = (
    0.0,
    -0.0,
    *_BAD_NON_NEGATIVE_VALUES,
)

_BAD_NEGATIVE_VALUES: tuple[Any, ...] = (
    0.0,
    -0.0,
    1.0e-12,
    100.0,
    *_BAD_REAL_VALUES,
)


class TestValidationGuards:
    @pytest.mark.parametrize("bad", _BAD_NON_NEGATIVE_VALUES)
    def test_miyamoto_nagai_potential_rejects_invalid_r_a_b(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            miyamoto_nagai_potential_kms2(bad, 0.5, 6.5e10, 3.5, 0.53)
        with pytest.raises(ValueError):
            miyamoto_nagai_potential_kms2(8.2, 0.5, 6.5e10, bad, 0.53)
        with pytest.raises(ValueError):
            miyamoto_nagai_potential_kms2(8.2, 0.5, 6.5e10, 3.5, bad)

    @pytest.mark.parametrize("bad", _BAD_REAL_VALUES)
    def test_miyamoto_nagai_potential_rejects_invalid_z(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            miyamoto_nagai_potential_kms2(8.2, bad, 6.5e10, 3.5, 0.53)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_miyamoto_nagai_potential_rejects_invalid_mass(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            miyamoto_nagai_potential_kms2(8.2, 0.5, bad, 3.5, 0.53)

    def test_miyamoto_nagai_rejects_both_scales_zero(self) -> None:
        with pytest.raises(ValueError, match="a_kpc or b_kpc"):
            miyamoto_nagai_potential_kms2(8.2, 0.5, 6.5e10, 0.0, 0.0)
        with pytest.raises(ValueError, match="a_kpc or b_kpc"):
            miyamoto_nagai_midplane_v_circ_kms(8.2, 6.5e10, 0.0, 0.0)
        with pytest.raises(ValueError, match="a_kpc or b_kpc"):
            miyamoto_nagai_vertical_accel_kms2_kpc(8.2, 0.5, 6.5e10, 0.0, 0.0)

    @pytest.mark.parametrize("bad", _BAD_NON_NEGATIVE_VALUES)
    def test_miyamoto_nagai_v_circ_rejects_invalid_r_a_b(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            miyamoto_nagai_midplane_v_circ_kms(bad, 6.5e10, 3.5, 0.53)
        with pytest.raises(ValueError):
            miyamoto_nagai_midplane_v_circ_kms(8.2, 6.5e10, bad, 0.53)
        with pytest.raises(ValueError):
            miyamoto_nagai_midplane_v_circ_kms(8.2, 6.5e10, 3.5, bad)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_miyamoto_nagai_v_circ_rejects_invalid_mass(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            miyamoto_nagai_midplane_v_circ_kms(8.2, bad, 3.5, 0.53)

    @pytest.mark.parametrize("bad", _BAD_NON_NEGATIVE_VALUES)
    def test_miyamoto_nagai_vertical_accel_rejects_invalid_r_a_b(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            miyamoto_nagai_vertical_accel_kms2_kpc(bad, 0.5, 6.5e10, 3.5, 0.53)
        with pytest.raises(ValueError):
            miyamoto_nagai_vertical_accel_kms2_kpc(8.2, 0.5, 6.5e10, bad, 0.53)
        with pytest.raises(ValueError):
            miyamoto_nagai_vertical_accel_kms2_kpc(8.2, 0.5, 6.5e10, 3.5, bad)

    @pytest.mark.parametrize("bad", _BAD_REAL_VALUES)
    def test_miyamoto_nagai_vertical_accel_rejects_invalid_z(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            miyamoto_nagai_vertical_accel_kms2_kpc(8.2, bad, 6.5e10, 3.5, 0.53)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_miyamoto_nagai_vertical_accel_rejects_invalid_mass(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            miyamoto_nagai_vertical_accel_kms2_kpc(8.2, 0.5, bad, 3.5, 0.53)

    @pytest.mark.parametrize("bad", _BAD_NON_NEGATIVE_VALUES)
    def test_logarithmic_halo_rejects_invalid_r(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            logarithmic_halo_v_circ_kms(bad, 220.0, 5.0)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_logarithmic_halo_rejects_invalid_v0_and_rcore(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            logarithmic_halo_v_circ_kms(8.2, bad, 5.0)
        with pytest.raises(ValueError):
            logarithmic_halo_v_circ_kms(8.2, 220.0, bad)

    @pytest.mark.parametrize("bad", _BAD_NON_NEGATIVE_VALUES)
    def test_isochrone_potential_rejects_invalid_r(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            isochrone_potential_kms2(bad, 1.0e12, 3.0)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_isochrone_potential_rejects_invalid_mass_and_b(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            isochrone_potential_kms2(8.2, bad, 3.0)
        with pytest.raises(ValueError):
            isochrone_potential_kms2(8.2, 1.0e12, bad)

    @pytest.mark.parametrize("bad", _BAD_NEGATIVE_VALUES)
    def test_isochrone_radial_period_rejects_non_negative_or_invalid_energy(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            isochrone_radial_period_gyr(bad, 1.0e12)

    @pytest.mark.parametrize("bad", _BAD_POSITIVE_VALUES)
    def test_isochrone_radial_period_rejects_invalid_mass(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            isochrone_radial_period_gyr(-2.0e4, bad)
