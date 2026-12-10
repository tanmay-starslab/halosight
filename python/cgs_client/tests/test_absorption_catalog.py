"""Unit tests for pure-Python CGM/IGM absorber catalog statistics utilities."""

from __future__ import annotations

import math

import pytest

from cgs_client import absorption_catalog as ac


# ---------------------------------------------------------------------------
# cluster_components_by_velocity
# ---------------------------------------------------------------------------


class TestClusterComponentsByVelocity:
    def test_empty_and_singleton(self) -> None:
        assert ac.cluster_components_by_velocity([]) == []
        assert ac.cluster_components_by_velocity([42.5]) == [[0]]

    def test_two_systems_and_index_preservation(self) -> None:
        # Unsorted velocities belonging to two systems: near 0 km/s and near +300 km/s.
        velocities = [310.0, -20.0, 290.0, 15.0, -50.0, 350.0]
        clusters = ac.cluster_components_by_velocity(velocities, link_kms=100.0)
        assert clusters == [[1, 3, 4], [0, 2, 5]]

    def test_friends_of_friends_transitive_chaining(self) -> None:
        # 0 -> 80 -> 160 are linked transitively with link_kms=100 even though 160 - 0 > 100.
        velocities = [160.0, 0.0, 80.0, 300.0]
        clusters = ac.cluster_components_by_velocity(velocities, link_kms=100.0)
        assert clusters == [[0, 1, 2], [3]]

    def test_exact_boundary_and_duplicates(self) -> None:
        velocities = [0.0, 100.0, 200.0001, 0.0]
        clusters = ac.cluster_components_by_velocity(velocities, link_kms=100.0)
        assert clusters == [[0, 1, 3], [2]]

    def test_custom_link_length(self) -> None:
        velocities = [-15.0, 0.0, 30.0, 80.0]
        assert ac.cluster_components_by_velocity(velocities, link_kms=25.0) == [[0, 1], [2], [3]]
        assert ac.cluster_components_by_velocity(velocities, link_kms=50.0) == [[0, 1, 2, 3]]

    @pytest.mark.parametrize("bad_link", [0.0, -10.0, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_link_kms_rejected(self, bad_link: object) -> None:
        with pytest.raises(ValueError):
            ac.cluster_components_by_velocity([0.0, 10.0], link_kms=bad_link)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "bad_vels",
        [
            [0.0, math.nan],
            [0.0, math.inf],
            [0.0, -math.inf],
            [True, 10.0],
            [0.0, False],
            "123",
            b"123",
        ],
    )
    def test_invalid_velocities_rejected(self, bad_vels: object) -> None:
        with pytest.raises(ValueError):
            ac.cluster_components_by_velocity(bad_vels)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# absorption_path_length_dx
# ---------------------------------------------------------------------------


class TestAbsorptionPathLengthDx:
    def test_zero_interval_returns_zero(self) -> None:
        assert ac.absorption_path_length_dx(0.0, 0.0) == 0.0
        assert ac.absorption_path_length_dx(2.5, 2.5) == 0.0

    @pytest.mark.parametrize("z", [0.1, 0.5, 1.0, 2.0, 3.5, 5.0])
    def test_einstein_de_sitter_exact_analytical(self, z: float) -> None:
        # Omega_m = 1, Omega_Lambda = 0 => Delta X(0, z) = (2/3) * [(1 + z)^(3/2) - 1]
        expected = (2.0 / 3.0) * (math.pow(1.0 + z, 1.5) - 1.0)
        got = ac.absorption_path_length_dx(0.0, z, omega_m=1.0, omega_lambda=0.0)
        assert got == pytest.approx(expected, rel=1.0e-12)

    def test_einstein_de_sitter_nonzero_zmin(self) -> None:
        z_lo, z_hi = 1.2, 3.8
        expected = (2.0 / 3.0) * (math.pow(1.0 + z_hi, 1.5) - math.pow(1.0 + z_lo, 1.5))
        got = ac.absorption_path_length_dx(z_lo, z_hi, omega_m=1.0, omega_lambda=0.0)
        assert got == pytest.approx(expected, rel=1.0e-12)

    def test_de_sitter_exact_analytical(self) -> None:
        # Omega_m = 0, Omega_Lambda = 1 => integral (1+z)^2 dz = [(1+z_hi)^3 - (1+z_lo)^3] / 3
        z_lo, z_hi = 0.4, 2.1
        expected = (math.pow(1.0 + z_hi, 3.0) - math.pow(1.0 + z_lo, 3.0)) / 3.0
        got = ac.absorption_path_length_dx(z_lo, z_hi, omega_m=0.0, omega_lambda=1.0)
        assert got == pytest.approx(expected, rel=1.0e-14)

    def test_additivity_planck2018(self) -> None:
        dx_01 = ac.absorption_path_length_dx(0.0, 1.0)
        dx_13 = ac.absorption_path_length_dx(1.0, 3.0)
        dx_03 = ac.absorption_path_length_dx(0.0, 3.0)
        assert dx_01 > 0.0
        assert dx_13 > dx_01
        assert dx_01 + dx_13 == pytest.approx(dx_03, rel=1.0e-12)

    def test_small_interval_matches_integrand(self) -> None:
        z = 1.5
        dz = 1.0e-5
        e_z = math.sqrt(ac.DEFAULT_OMEGA_M * math.pow(1.0 + z, 3.0) + ac.DEFAULT_OMEGA_LAMBDA)
        expected = ((1.0 + z) * (1.0 + z) / e_z) * dz
        got = ac.absorption_path_length_dx(z, z + dz)
        assert got == pytest.approx(expected, rel=1.0e-4)

    @pytest.mark.parametrize(
        ("z_min", "z_max", "om", "ol"),
        [
            (-0.1, 1.0, 0.3111, 0.6889),
            (2.0, 1.0, 0.3111, 0.6889),
            (0.0, math.nan, 0.3111, 0.6889),
            (0.0, math.inf, 0.3111, 0.6889),
            (True, 1.0, 0.3111, 0.6889),
            (0.0, False, 0.3111, 0.6889),
            (0.0, 1.0, 0.3, 0.5),  # non-flat
            (0.0, 1.0, -0.1, 1.1),
            (0.0, 1.0, True, 0.0),
        ],
    )
    def test_domain_and_type_guards(self, z_min: object, z_max: object, om: object, ol: object) -> None:
        with pytest.raises(ValueError):
            ac.absorption_path_length_dx(
                z_min,  # type: ignore[arg-type]
                z_max,  # type: ignore[arg-type]
                omega_m=om,  # type: ignore[arg-type]
                omega_lambda=ol,  # type: ignore[arg-type]
            )


# ---------------------------------------------------------------------------
# line_incidence_rate
# ---------------------------------------------------------------------------


class TestLineIncidenceRate:
    def test_zero_systems(self) -> None:
        rate, err = ac.line_incidence_rate(0, 10.0)
        assert rate == 0.0
        assert err == 0.0

    def test_known_values(self) -> None:
        rate, err = ac.line_incidence_rate(25, 100.0)
        assert rate == pytest.approx(0.25, rel=1.0e-15)
        assert err == pytest.approx(0.05, rel=1.0e-15)

    @pytest.mark.parametrize("bad_n", [-1, 1.5, math.nan, True, False, "5"])
    def test_invalid_n_systems_rejected(self, bad_n: object) -> None:
        with pytest.raises(ValueError):
            ac.line_incidence_rate(bad_n, 10.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_path", [0.0, -5.0, math.nan, math.inf, True, False])
    def test_invalid_total_path_rejected(self, bad_path: object) -> None:
        with pytest.raises(ValueError):
            ac.line_incidence_rate(5, bad_path)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# column_density_distribution_cddf
# ---------------------------------------------------------------------------


class TestColumnDensityDistributionCddf:
    def test_bin_counts_and_conservation_identity(self) -> None:
        edges = [13.0, 14.0, 15.0, 16.0]
        # 12.9 (below), 13.0 (bin 0), 13.5 (bin 0), 14.0 (bin 1), 15.99 (bin 2), 16.0 (upper edge excluded)
        log_ns = [12.9, 13.0, 13.5, 14.0, 15.99, 16.0]
        total_dx = 12.5
        bins = ac.column_density_distribution_cddf(log_ns, edges, total_dx)

        assert len(bins) == 3
        assert [b["count"] for b in bins] == [2, 1, 1]
        for idx, entry in enumerate(bins):
            lo, hi = edges[idx], edges[idx + 1]
            expected_dn = math.pow(10.0, hi) - math.pow(10.0, lo)
            assert entry["log_n_min"] == lo
            assert entry["log_n_max"] == hi
            assert entry["log_n_center"] == pytest.approx(0.5 * (lo + hi), rel=1.0e-15)
            assert entry["delta_n"] == pytest.approx(expected_dn, rel=1.0e-14)
            # Conservation identity: f(N, X) * Delta N * Delta X == Delta N_count
            assert float(entry["f_n_x"]) * float(entry["delta_n"]) * total_dx == pytest.approx(
                float(entry["count"]), rel=1.0e-14
            )
            assert float(entry["f_n_x_err"]) == pytest.approx(
                math.sqrt(float(entry["count"])) / (expected_dn * total_dx), rel=1.0e-14
            )

    def test_empty_catalog_produces_zero_bins(self) -> None:
        bins = ac.column_density_distribution_cddf([], [13.0, 14.0, 15.5], 5.0)
        assert len(bins) == 2
        for entry in bins:
            assert entry["count"] == 0
            assert entry["f_n_x"] == 0.0
            assert entry["f_n_x_err"] == 0.0

    @pytest.mark.parametrize(
        ("log_ns", "edges", "dx"),
        [
            ([14.0], [13.0], 1.0),  # fewer than 2 edges
            ([14.0], [14.0, 14.0], 1.0),  # duplicate edge
            ([14.0], [15.0, 14.0], 1.0),  # decreasing edges
            ([14.0], [13.0, 15.0], 0.0),  # zero dx
            ([14.0], [13.0, 15.0], -1.0),  # negative dx
            ([14.0], [13.0, 15.0], True),  # bool dx
            ([math.nan], [13.0, 15.0], 1.0),
            ([True], [13.0, 15.0], 1.0),
            ([14.0], [13.0, math.inf], 1.0),
            ([14.0], [13.0, 400.0], 1.0),  # 10**400 overflow
            ("14", [13.0, 15.0], 1.0),
        ],
    )
    def test_invalid_inputs_rejected(self, log_ns: object, edges: object, dx: object) -> None:
        with pytest.raises(ValueError):
            ac.column_density_distribution_cddf(
                log_ns,  # type: ignore[arg-type]
                edges,  # type: ignore[arg-type]
                dx,  # type: ignore[arg-type]
            )


# ---------------------------------------------------------------------------
# omega_ion_mass_density
# ---------------------------------------------------------------------------


class TestOmegaIonMassDensity:
    def test_dla_omega_hi_sanity_check(self) -> None:
        # 60 DLAs with log N_HI = 21.0 over Delta X = 1000 => Omega_HI ~ 8.5e-4 (~1e-3).
        log_n_hi = [21.0] * 60
        omega_hi = ac.omega_ion_mass_density(log_n_hi, total_dx=1000.0, atomic_mass_amu=1.00794)
        assert 5.0e-4 < omega_hi < 2.0e-3

    def test_exact_algebraic_formula_and_scalings(self) -> None:
        log_ns = [14.0, 15.0]
        dx = 20.0
        mass_amu = 12.011  # C IV
        h0 = 70.0

        got = ac.omega_ion_mass_density(log_ns, dx, mass_amu, h0_kms_mpc=h0)

        h0_s_inv = (h0 * 1.0e5) / ac.MPC_CM
        sum_n = math.pow(10.0, 14.0) + math.pow(10.0, 15.0)
        # Equivalent simplified form: (8 * pi * G * m_ion) / (3 * c * H0) * (sum_N / dX)
        expected = ((8.0 * math.pi * ac.G_CGS * mass_amu * ac.AMU_G) / (3.0 * ac.C_CGS * h0_s_inv)) * (sum_n / dx)
        assert got == pytest.approx(expected, rel=1.0e-14)

        # Scaling checks: linear in mass, inverse in dx and H0.
        assert ac.omega_ion_mass_density(log_ns, dx, 2.0 * mass_amu, h0_kms_mpc=h0) == pytest.approx(
            2.0 * got, rel=1.0e-14
        )
        assert ac.omega_ion_mass_density(log_ns, 2.0 * dx, mass_amu, h0_kms_mpc=h0) == pytest.approx(
            0.5 * got, rel=1.0e-14
        )
        assert ac.omega_ion_mass_density(log_ns, dx, mass_amu, h0_kms_mpc=2.0 * h0) == pytest.approx(
            0.5 * got, rel=1.0e-14
        )

    def test_empty_catalog_returns_zero(self) -> None:
        assert ac.omega_ion_mass_density([], total_dx=10.0, atomic_mass_amu=1.00794) == 0.0

    @pytest.mark.parametrize(
        ("log_ns", "dx", "mass_amu", "h0"),
        [
            ([20.0], 0.0, 1.0, 67.66),
            ([20.0], -5.0, 1.0, 67.66),
            ([20.0], 10.0, 0.0, 67.66),
            ([20.0], 10.0, -1.0, 67.66),
            ([20.0], 10.0, 1.0, 0.0),
            ([20.0], 10.0, 1.0, -67.66),
            ([20.0], True, 1.0, 67.66),
            ([20.0], 10.0, True, 67.66),
            ([20.0], 10.0, 1.0, False),
            ([math.nan], 10.0, 1.0, 67.66),
            ([math.inf], 10.0, 1.0, 67.66),
            ([True], 10.0, 1.0, 67.66),
            ([400.0], 10.0, 1.0, 67.66),  # 10**400 overflow
            ("20", 10.0, 1.0, 67.66),
        ],
    )
    def test_invalid_inputs_rejected(self, log_ns: object, dx: object, mass_amu: object, h0: object) -> None:
        with pytest.raises(ValueError):
            ac.omega_ion_mass_density(
                log_ns,  # type: ignore[arg-type]
                dx,  # type: ignore[arg-type]
                mass_amu,  # type: ignore[arg-type]
                h0_kms_mpc=h0,  # type: ignore[arg-type]
            )


def test_public_exports() -> None:
    expected = {
        "AMU_G",
        "C_CGS",
        "DEFAULT_H0_KMS_MPC",
        "DEFAULT_OMEGA_LAMBDA",
        "DEFAULT_OMEGA_M",
        "G_CGS",
        "MPC_CM",
        "absorption_path_length_dx",
        "cluster_components_by_velocity",
        "column_density_distribution_cddf",
        "line_incidence_rate",
        "omega_ion_mass_density",
    }
    assert expected.issubset(set(ac.__all__))
