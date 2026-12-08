"""Tests for cgs_client.galaxy_cosmic_pair_fractions."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client import galaxy_cosmic_pair_fractions as gpf
from cgs_client.galaxy_cosmic_pair_fractions import (
    DEFAULT_MEAN_MASS_RATIO_MU,
    DEFAULT_MERGER_PROBABILITY_C_MERG,
    DEFAULT_PAIR_FRACTION_F0,
    DEFAULT_PAIR_FRACTION_SLOPE_M,
    DEFAULT_SNYDER17_SLOPE_ALPHA,
    DEFAULT_SNYDER17_T0_GYR,
    GYR_S,
    MPC_KM,
    PLANCK20_H0_KMS_MPC,
    PLANCK20_OMEGA_LAMBDA,
    PLANCK20_OMEGA_M,
    CosmicMergerEpochState,
    CumulativeMergerSummary,
    MergerEvolutionCosmology,
    PairFractionModel,
    cosmic_dt_dz_gyr,
    cosmic_merger_epoch_state,
    cumulative_merger_summary,
    cumulative_mergers_between_redshifts,
    merger_mass_accretion_fraction,
    merger_rate_per_galaxy_gyr_inv,
    powerlaw_pair_fraction,
    snyder17_pair_observability_time_gyr,
    volumetric_merger_rate_gyr_mpc3,
)


class TestPowerlawPairFraction:
    """Tests for powerlaw_pair_fraction."""

    def test_exact_f0_at_zero_redshift(self) -> None:
        assert powerlaw_pair_fraction(0.0) == DEFAULT_PAIR_FRACTION_F0
        assert powerlaw_pair_fraction(0.0, f0=0.042, slope_m=3.1) == 0.042
        assert powerlaw_pair_fraction(0.0, f0=0.042, slope_m=-1.5, clamp=False) == 0.042

    def test_powerlaw_scaling(self) -> None:
        assert math.isclose(
            powerlaw_pair_fraction(1.0, f0=0.025, slope_m=2.0),
            0.025 * 4.0,
            rel_tol=1e-14,
        )
        assert math.isclose(
            powerlaw_pair_fraction(2.0, f0=0.02, slope_m=2.5),
            0.02 * (3.0**2.5),
            rel_tol=1e-14,
        )
        # Negative slope decreases monotonically with redshift.
        f1 = powerlaw_pair_fraction(1.0, f0=0.2, slope_m=-1.5)
        f3 = powerlaw_pair_fraction(3.0, f0=0.2, slope_m=-1.5)
        assert 0.0 < f3 < f1 < 0.2

    def test_clamping_and_unclamped_behavior(self) -> None:
        # With f0=0.025, m=2.0, saturation occurs at z = sqrt(40) - 1 ~= 5.3246.
        assert powerlaw_pair_fraction(6.0, f0=0.025, slope_m=2.0, clamp=True) == 1.0
        assert powerlaw_pair_fraction(1e12, f0=0.025, slope_m=2.0, clamp=True) == 1.0
        assert powerlaw_pair_fraction(0.0, f0=1.5, clamp=True) == 1.0
        assert powerlaw_pair_fraction(0.0, f0=1.5, clamp=False) == 1.5
        unclamped = powerlaw_pair_fraction(6.0, f0=0.025, slope_m=2.0, clamp=False)
        assert math.isclose(unclamped, 0.025 * 49.0, rel_tol=1e-14)
        assert unclamped > 1.0

    def test_underflow_and_overflow_handling(self) -> None:
        assert powerlaw_pair_fraction(1e10, f0=0.025, slope_m=-100.0, clamp=True) == 0.0
        assert powerlaw_pair_fraction(1e10, f0=0.025, slope_m=-100.0, clamp=False) == 0.0
        with pytest.raises(ValueError, match="overflows"):
            powerlaw_pair_fraction(1e10, f0=0.025, slope_m=100.0, clamp=False)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"redshift": -0.01},
            {"redshift": math.nan},
            {"redshift": math.inf},
            {"redshift": True},
            {"redshift": 1.0, "f0": 0.0},
            {"redshift": 1.0, "f0": -0.02},
            {"redshift": 1.0, "f0": math.nan},
            {"redshift": 1.0, "f0": False},
            {"redshift": 1.0, "slope_m": math.inf},
            {"redshift": 1.0, "slope_m": True},
            {"redshift": 1.0, "clamp": 1},  # type: ignore[dict-item]
        ],
    )
    def test_validation(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            powerlaw_pair_fraction(**kwargs)  # type: ignore[arg-type]


class TestSnyder17ObservabilityTime:
    """Tests for snyder17_pair_observability_time_gyr."""

    def test_exact_t0_at_zero_redshift(self) -> None:
        assert snyder17_pair_observability_time_gyr(0.0) == DEFAULT_SNYDER17_T0_GYR
        assert snyder17_pair_observability_time_gyr(0.0, t0_gyr=1.8, slope_alpha=-1.5) == 1.8

    def test_redshift_evolution_values(self) -> None:
        assert math.isclose(snyder17_pair_observability_time_gyr(1.0), 0.6, rel_tol=1e-14)
        assert math.isclose(snyder17_pair_observability_time_gyr(2.0), 2.4 / 9.0, rel_tol=1e-14)
        assert math.isclose(snyder17_pair_observability_time_gyr(3.0), 0.15, rel_tol=1e-14)
        # Shorter at higher redshift for default alpha = -2.0.
        times = [snyder17_pair_observability_time_gyr(z) for z in (0.0, 0.5, 1.0, 2.0, 4.0, 6.0)]
        assert all(t_lo > t_hi > 0.0 for t_lo, t_hi in zip(times, times[1:]))

    def test_custom_slopes(self) -> None:
        assert math.isclose(
            snyder17_pair_observability_time_gyr(4.0, t0_gyr=1.0, slope_alpha=0.0),
            1.0,
            rel_tol=1e-14,
        )
        assert math.isclose(
            snyder17_pair_observability_time_gyr(1.0, t0_gyr=1.0, slope_alpha=1.0),
            2.0,
            rel_tol=1e-14,
        )

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"redshift": -0.1},
            {"redshift": math.nan},
            {"redshift": True},
            {"redshift": 1.0, "t0_gyr": 0.0},
            {"redshift": 1.0, "t0_gyr": -1.0},
            {"redshift": 1.0, "t0_gyr": False},
            {"redshift": 1.0, "slope_alpha": math.inf},
            {"redshift": 1.0, "slope_alpha": True},
        ],
    )
    def test_validation(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            snyder17_pair_observability_time_gyr(**kwargs)  # type: ignore[arg-type]


class TestMergerRates:
    """Tests for per-galaxy and volumetric merger rates."""

    def test_per_galaxy_merger_rate_values(self) -> None:
        # At z=0 with defaults: R = 0.6 * 0.025 / 2.4 = 0.00625 Gyr^-1.
        r0 = merger_rate_per_galaxy_gyr_inv(DEFAULT_PAIR_FRACTION_F0, DEFAULT_SNYDER17_T0_GYR)
        assert math.isclose(r0, 0.00625, rel_tol=1e-15)
        assert merger_rate_per_galaxy_gyr_inv(0.0, 1.0) == 0.0
        assert math.isclose(
            merger_rate_per_galaxy_gyr_inv(0.2, 0.5, c_merg=1.0),
            0.4,
            rel_tol=1e-15,
        )

    def test_volumetric_merger_rate_values(self) -> None:
        gamma = volumetric_merger_rate_gyr_mpc3(1.0e-3, 0.25)
        assert math.isclose(gamma, 2.5e-4, rel_tol=1e-15)
        assert volumetric_merger_rate_gyr_mpc3(1.0e-3, 0.0) == 0.0

    @pytest.mark.parametrize(
        "pair_fraction,t_obs_gyr,c_merg",
        [
            (-0.01, 1.0, 0.6),
            (1.01, 1.0, 0.6),
            (math.nan, 1.0, 0.6),
            (True, 1.0, 0.6),
            (0.1, 0.0, 0.6),
            (0.1, -0.5, 0.6),
            (0.1, math.inf, 0.6),
            (0.1, False, 0.6),
            (0.1, 1.0, 0.0),
            (0.1, 1.0, -0.2),
            (0.1, 1.0, 1.01),
            (0.1, 1.0, True),
        ],
    )
    def test_per_galaxy_validation(self, pair_fraction: object, t_obs_gyr: object, c_merg: object) -> None:
        with pytest.raises(ValueError):
            merger_rate_per_galaxy_gyr_inv(
                pair_fraction,  # type: ignore[arg-type]
                t_obs_gyr,  # type: ignore[arg-type]
                c_merg=c_merg,  # type: ignore[arg-type]
            )

    @pytest.mark.parametrize(
        "n_gal,rate",
        [
            (0.0, 0.1),
            (-1e-3, 0.1),
            (math.nan, 0.1),
            (True, 0.1),
            (1e-3, -0.01),
            (1e-3, math.inf),
            (1e-3, False),
        ],
    )
    def test_volumetric_validation(self, n_gal: object, rate: object) -> None:
        with pytest.raises(ValueError):
            volumetric_merger_rate_gyr_mpc3(
                n_gal,  # type: ignore[arg-type]
                rate,  # type: ignore[arg-type]
            )


class TestCosmicDtDzAndCumulativeMergers:
    """Tests for cosmic_dt_dz_gyr and cumulative_mergers_between_redshifts."""

    def test_dt_dz_at_z0_equals_hubble_time(self) -> None:
        t_h = MPC_KM / (PLANCK20_H0_KMS_MPC * GYR_S)
        dt_dz_0 = cosmic_dt_dz_gyr(0.0)
        assert math.isclose(dt_dz_0, t_h, rel_tol=1e-14)
        assert 14.4 < dt_dz_0 < 14.5

    def test_dt_dz_eds_closed_form(self) -> None:
        h0 = 70.0
        t_h = MPC_KM / (h0 * GYR_S)
        for z in (0.0, 0.5, 2.0, 5.0):
            expected = t_h * ((1.0 + z) ** -2.5)
            got = cosmic_dt_dz_gyr(z, h0_kms_mpc=h0, omega_m=1.0, omega_lambda=0.0)
            assert math.isclose(got, expected, rel_tol=1e-14)

    def test_zero_width_interval_is_exact_zero(self) -> None:
        for z in (0.0, 0.5, 2.0, 6.0):
            assert cumulative_mergers_between_redshifts(z, z) == 0.0

    def test_eds_closed_form_matches_quadrature_to_machine_precision(self) -> None:
        # In Einstein-de Sitter (Omega_m=1, Omega_Lambda=0) with unclamped f_pair:
        # N(z1, z2) = (c_merg * f0 * t_H / t0) * int_{u1}^{u2} exp(p * u) du
        # where p = m - alpha - 1.5.
        h0 = 70.0
        t_h = MPC_KM / (h0 * GYR_S)
        f0 = 0.025
        m = 2.0
        t0 = 2.4
        alpha = -2.0
        c_merg = 0.6
        p = m - alpha - 1.5  # = 2.5

        z1, z2 = 0.2, 4.0
        u1, u2 = math.log1p(z1), math.log1p(z2)
        expected = (c_merg * f0 * t_h / t0) * (math.exp(p * u2) - math.exp(p * u1)) / p
        got = cumulative_mergers_between_redshifts(
            z1,
            z2,
            f0=f0,
            slope_m=m,
            t0_gyr=t0,
            t_slope_alpha=alpha,
            c_merg=c_merg,
            h0_kms_mpc=h0,
            omega_m=1.0,
            omega_lambda=0.0,
            clamp_pair_fraction=False,
        )
        assert math.isclose(got, expected, rel_tol=1e-14)

    def test_constant_rate_eds_matches_elapsed_time(self) -> None:
        # With slope_m=0 and t_slope_alpha=0, R(z) = R0 is constant so N = R0 * Delta_t.
        h0 = 67.66
        t_h = MPC_KM / (h0 * GYR_S)
        z1, z2 = 0.0, 3.0
        delta_t_eds = (2.0 / 3.0) * t_h * ((1.0 + z1) ** -1.5 - (1.0 + z2) ** -1.5)
        r0 = merger_rate_per_galaxy_gyr_inv(0.05, 1.5, c_merg=0.6)
        got = cumulative_mergers_between_redshifts(
            z1,
            z2,
            f0=0.05,
            slope_m=0.0,
            t0_gyr=1.5,
            t_slope_alpha=0.0,
            c_merg=0.6,
            h0_kms_mpc=h0,
            omega_m=1.0,
            omega_lambda=0.0,
        )
        assert math.isclose(got, r0 * delta_t_eds, rel_tol=1e-14)

    @pytest.mark.parametrize(
        "z1,z2,z3",
        [
            (0.0, 1.0, 3.0),
            (0.5, 2.0, 5.0),
            # Crosses the default saturation redshift z_sat = sqrt(40) - 1 ~= 5.324555.
            (0.0, 3.0, 8.0),
            (2.0, 5.324555320336759, 10.0),
            (1.0, 6.0, 12.0),
        ],
    )
    def test_additivity_to_better_than_1e12(self, z1: float, z2: float, z3: float) -> None:
        n12 = cumulative_mergers_between_redshifts(z1, z2)
        n23 = cumulative_mergers_between_redshifts(z2, z3)
        n13 = cumulative_mergers_between_redshifts(z1, z3)
        assert math.isclose(n12 + n23, n13, rel_tol=1e-13, abs_tol=1e-13)
        assert abs((n12 + n23) - n13) < 1e-12

    def test_clamping_effect_above_and_below_saturation(self) -> None:
        # Below z_sat ~= 5.3246, clamped and unclamped must agree identically.
        n_clamped_lo = cumulative_mergers_between_redshifts(0.0, 4.0, clamp_pair_fraction=True)
        n_unclamped_lo = cumulative_mergers_between_redshifts(0.0, 4.0, clamp_pair_fraction=False)
        assert math.isclose(n_clamped_lo, n_unclamped_lo, rel_tol=1e-14)

        # Above z_sat, clamped must be strictly smaller than unclamped.
        n_clamped_hi = cumulative_mergers_between_redshifts(0.0, 8.0, clamp_pair_fraction=True)
        n_unclamped_hi = cumulative_mergers_between_redshifts(0.0, 8.0, clamp_pair_fraction=False)
        assert 0.0 < n_clamped_hi < n_unclamped_hi

    def test_physical_monotonicity_and_scaling(self) -> None:
        n01 = cumulative_mergers_between_redshifts(0.0, 1.0)
        n03 = cumulative_mergers_between_redshifts(0.0, 3.0)
        n06 = cumulative_mergers_between_redshifts(0.0, 6.0)
        assert 0.0 < n01 < n03 < n06
        # Linear in c_merg and inverse in t0_gyr.
        n_half_c = cumulative_mergers_between_redshifts(0.0, 3.0, c_merg=0.3)
        n_double_t0 = cumulative_mergers_between_redshifts(0.0, 3.0, t0_gyr=4.8)
        assert math.isclose(n_half_c, 0.5 * n03, rel_tol=1e-14)
        assert math.isclose(n_double_t0, 0.5 * n03, rel_tol=1e-14)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"z_low": -0.1, "z_high": 1.0},
            {"z_low": 2.0, "z_high": 1.0},
            {"z_low": math.nan, "z_high": 1.0},
            {"z_low": 0.0, "z_high": math.inf},
            {"z_low": True, "z_high": 1.0},
            {"z_low": 0.0, "z_high": False},
            {"z_low": 0.0, "z_high": 1.0, "f0": 0.0},
            {"z_low": 0.0, "z_high": 1.0, "t0_gyr": -2.4},
            {"z_low": 0.0, "z_high": 1.0, "c_merg": 0.0},
            {"z_low": 0.0, "z_high": 1.0, "c_merg": 1.2},
            {"z_low": 0.0, "z_high": 1.0, "h0_kms_mpc": 0.0},
            {"z_low": 0.0, "z_high": 1.0, "omega_m": 0.0},
            {"z_low": 0.0, "z_high": 1.0, "omega_lambda": -0.1},
            {"z_low": 0.0, "z_high": 1.0, "clamp_pair_fraction": "yes"},
            # Bouncing/loitering closed cosmology where E(z)^2 <= 0 at intermediate z.
            {"z_low": 0.0, "z_high": 2.0, "omega_m": 0.05, "omega_lambda": 2.5},
        ],
    )
    def test_validation(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            cumulative_mergers_between_redshifts(**kwargs)  # type: ignore[arg-type]


class TestMassAccretionAndDataclasses:
    """Tests for merger_mass_accretion_fraction, dataclasses, and summary builders."""

    def test_mass_accretion_fraction(self) -> None:
        assert merger_mass_accretion_fraction(0.0) == 0.0
        assert math.isclose(
            merger_mass_accretion_fraction(1.5),
            1.5 * DEFAULT_MEAN_MASS_RATIO_MU,
            rel_tol=1e-15,
        )
        assert math.isclose(
            merger_mass_accretion_fraction(2.0, mean_mass_ratio_mu=0.35),
            0.7,
            rel_tol=1e-15,
        )

    @pytest.mark.parametrize(
        "n_mergers,mu",
        [
            (-0.1, 0.5),
            (math.nan, 0.5),
            (True, 0.5),
            (1.0, 0.0),
            (1.0, -0.2),
            (1.0, 1.01),
            (1.0, False),
        ],
    )
    def test_mass_accretion_validation(self, n_mergers: object, mu: object) -> None:
        with pytest.raises(ValueError):
            merger_mass_accretion_fraction(
                n_mergers,  # type: ignore[arg-type]
                mean_mass_ratio_mu=mu,  # type: ignore[arg-type]
            )

    def test_cosmology_dataclass(self) -> None:
        cosmo = MergerEvolutionCosmology()
        assert cosmo.h0_kms_mpc == PLANCK20_H0_KMS_MPC
        assert cosmo.omega_m == PLANCK20_OMEGA_M
        assert cosmo.omega_lambda == PLANCK20_OMEGA_LAMBDA
        assert math.isclose(cosmo.omega_k, 0.0, abs_tol=1e-15)

        curved = MergerEvolutionCosmology(h0_kms_mpc=70.0, omega_m=0.3, omega_lambda=0.6)
        assert math.isclose(curved.omega_k, 0.1, rel_tol=1e-15)

        with pytest.raises(FrozenInstanceError):
            cosmo.h0_kms_mpc = 70.0  # type: ignore[misc]

        with pytest.raises(ValueError):
            MergerEvolutionCosmology(omega_m=0.0)

    def test_pair_fraction_model_dataclass(self) -> None:
        model = PairFractionModel()
        assert model.f0 == DEFAULT_PAIR_FRACTION_F0
        assert model.slope_m == DEFAULT_PAIR_FRACTION_SLOPE_M
        assert model.t0_gyr == DEFAULT_SNYDER17_T0_GYR
        assert model.t_slope_alpha == DEFAULT_SNYDER17_SLOPE_ALPHA
        assert model.c_merg == DEFAULT_MERGER_PROBABILITY_C_MERG
        assert model.clamp_pair_fraction is True

        with pytest.raises(FrozenInstanceError):
            model.f0 = 0.05  # type: ignore[misc]

        with pytest.raises(ValueError):
            PairFractionModel(c_merg=1.5)

    def test_cosmic_merger_epoch_state_consistency(self) -> None:
        z = 2.0
        n_gal = 1.5e-3
        state = cosmic_merger_epoch_state(z, n_gal)
        assert isinstance(state, CosmicMergerEpochState)
        assert state.redshift == z
        assert math.isclose(state.pair_fraction, powerlaw_pair_fraction(z), rel_tol=1e-15)
        assert math.isclose(state.t_obs_gyr, snyder17_pair_observability_time_gyr(z), rel_tol=1e-15)
        expected_rate = merger_rate_per_galaxy_gyr_inv(state.pair_fraction, state.t_obs_gyr)
        assert math.isclose(state.merger_rate_gyr_inv, expected_rate, rel_tol=1e-15)
        assert math.isclose(
            state.volumetric_merger_rate_gyr_mpc3,
            volumetric_merger_rate_gyr_mpc3(n_gal, expected_rate),
            rel_tol=1e-15,
        )
        with pytest.raises(FrozenInstanceError):
            state.redshift = 1.0  # type: ignore[misc]

    def test_cumulative_merger_summary_consistency(self) -> None:
        summary = cumulative_merger_summary(0.0, 3.0, mean_mass_ratio_mu=0.45)
        assert isinstance(summary, CumulativeMergerSummary)
        n_expected = cumulative_mergers_between_redshifts(0.0, 3.0)
        assert math.isclose(summary.n_mergers, n_expected, rel_tol=1e-15)
        assert math.isclose(
            summary.mass_accretion_fraction,
            merger_mass_accretion_fraction(n_expected, mean_mass_ratio_mu=0.45),
            rel_tol=1e-15,
        )
        # Lookback time to z=3 in Planck 2020 is ~11.6 Gyr.
        assert 11.4 < summary.lookback_delta_t_gyr < 11.8
        assert math.isclose(
            summary.mean_merger_rate_gyr_inv,
            summary.n_mergers / summary.lookback_delta_t_gyr,
            rel_tol=1e-15,
        )

        # Zero-width summary has exact 0.0 for all integrated quantities.
        zero_summary = cumulative_merger_summary(1.5, 1.5)
        assert zero_summary.n_mergers == 0.0
        assert zero_summary.mass_accretion_fraction == 0.0
        assert zero_summary.lookback_delta_t_gyr == 0.0
        assert zero_summary.mean_merger_rate_gyr_inv == 0.0

        with pytest.raises(FrozenInstanceError):
            summary.n_mergers = 0.0  # type: ignore[misc]

    def test_module_all_exports(self) -> None:
        for name in gpf.__all__:
            assert hasattr(gpf, name)
