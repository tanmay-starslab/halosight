"""Tests for cgs_client.galaxy_cosmic_star_formation_budget."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_cosmic_star_formation_budget import (
    CHABRIER_IMF_SCALE,
    CHABRIER_RETURN_FRACTION,
    DEFAULT_EBL_MEAN_REDSHIFT_FACTOR,
    DEFAULT_EBL_RADIATIVE_EFFICIENCY,
    DEFAULT_METAL_YIELD,
    DEFAULT_Z_MAX,
    JULIAN_YEAR_S,
    MPC_KM,
    PLANCK20_H0_KMS_MPC,
    PLANCK20_OMEGA_B,
    PLANCK20_OMEGA_LAMBDA,
    PLANCK20_OMEGA_M,
    SALPETER_IMF_SCALE,
    SALPETER_RETURN_FRACTION,
    CosmicBudgetCosmology,
    CosmicStarFormationBudget,
    cosmic_critical_density_msun_mpc3,
    cosmic_dt_dz_yr,
    cosmic_ebl_bolometric_intensity_nw_m2_sr,
    cosmic_metal_density_msun_mpc3,
    cosmic_star_formation_budget,
    cosmic_stellar_baryon_fraction,
    cosmic_stellar_mass_density_msun_mpc3,
    madau_dickinson14_sfrd,
    madau_fragos17_mean_metallicity_zsolar,
)


class TestMadauDickinson14SFRD:
    """Tests for madau_dickinson14_sfrd."""

    @pytest.mark.parametrize("z", [0.0, 0.5, 1.0, 1.86, 2.0, 4.0, 8.0, 15.0])
    def test_matches_direct_formula(self, z: float) -> None:
        u = 1.0 + z
        expected_salp = 0.015 * (u**2.7) / (1.0 + (u / 2.9) ** 5.6)
        assert madau_dickinson14_sfrd(z, imf_scale=SALPETER_IMF_SCALE) == pytest.approx(expected_salp, rel=1e-14)
        assert madau_dickinson14_sfrd(z) == pytest.approx(CHABRIER_IMF_SCALE * expected_salp, rel=1e-14)

    def test_peak_around_cosmic_noon(self) -> None:
        z_peak = 2.9 * ((2.7 / 2.9) ** (1.0 / 5.6)) - 1.0
        assert 1.85 < z_peak < 1.88
        psi_peak = madau_dickinson14_sfrd(z_peak)
        assert psi_peak > madau_dickinson14_sfrd(z_peak - 0.05)
        assert psi_peak > madau_dickinson14_sfrd(z_peak + 0.05)
        assert psi_peak > madau_dickinson14_sfrd(0.0)
        assert psi_peak > madau_dickinson14_sfrd(5.0)

    def test_linear_in_imf_scale(self) -> None:
        z = 2.2
        base = madau_dickinson14_sfrd(z, imf_scale=1.0)
        scaled = madau_dickinson14_sfrd(z, imf_scale=0.66)
        assert scaled == pytest.approx(0.66 * base, rel=1e-14)

    def test_high_redshift_overflow_safe_and_power_law(self) -> None:
        # Asymptotic power law: psi(z) ~ (1+z)^(-2.9) for z >> 2
        psi_100 = madau_dickinson14_sfrd(100.0)
        psi_200 = madau_dickinson14_sfrd(200.0)
        expected_ratio = ((1.0 + 200.0) / (1.0 + 100.0)) ** (-2.9)
        assert (psi_200 / psi_100) == pytest.approx(expected_ratio, rel=1e-6)

        for z_huge in (1e3, 1e6, 1e50, 1e200, 1e300):
            val = madau_dickinson14_sfrd(z_huge)
            assert math.isfinite(val)
            assert val >= 0.0
        assert madau_dickinson14_sfrd(1e300) == 0.0

    @pytest.mark.parametrize("bad_z", [-1e-9, -1.0, math.nan, math.inf, -math.inf, True, False, "1"])
    def test_invalid_redshift_rejected(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            madau_dickinson14_sfrd(bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_imf", [0.0, -0.5, math.nan, math.inf, True, False, None])
    def test_invalid_imf_scale_rejected(self, bad_imf: object) -> None:
        with pytest.raises(ValueError):
            madau_dickinson14_sfrd(1.0, imf_scale=bad_imf)  # type: ignore[arg-type]


class TestMadauFragos17Metallicity:
    """Tests for madau_fragos17_mean_metallicity_zsolar."""

    @pytest.mark.parametrize("z", [0.0, 0.5, 1.0, 2.0, 4.0, 6.0, 10.0])
    def test_exact_formula(self, z: float) -> None:
        expected = 10.0 ** (0.153 - 0.074 * (z**1.34))
        assert madau_fragos17_mean_metallicity_zsolar(z) == pytest.approx(expected, rel=1e-14)

    def test_monotonically_decreasing(self) -> None:
        redshifts = [0.0, 0.25, 0.5, 1.0, 2.0, 3.5, 6.0, 10.0, 15.0]
        vals = [madau_fragos17_mean_metallicity_zsolar(z) for z in redshifts]
        for lo, hi in zip(vals, vals[1:]):
            assert lo > hi > 0.0

    def test_extreme_redshift_overflow_safe(self) -> None:
        for z_huge in (1e5, 1e50, 1e250, 1e300):
            val = madau_fragos17_mean_metallicity_zsolar(z_huge)
            assert math.isfinite(val)
            assert val == 0.0

    @pytest.mark.parametrize("bad_z", [-0.1, math.nan, math.inf, -math.inf, True, False, "0"])
    def test_invalid_redshift_rejected(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            madau_fragos17_mean_metallicity_zsolar(bad_z)  # type: ignore[arg-type]


class TestCosmologyHelpers:
    """Tests for cosmic_critical_density_msun_mpc3 and cosmic_dt_dz_yr."""

    def test_critical_density_textbook_value(self) -> None:
        # Standard value at h=1 (H0 = 100 km/s/Mpc): 2.775366e11 M_sun Mpc^-3
        rho_c_100 = cosmic_critical_density_msun_mpc3(100.0)
        assert rho_c_100 == pytest.approx(2.775366e11, rel=1e-5)

        rho_c_planck = cosmic_critical_density_msun_mpc3(PLANCK20_H0_KMS_MPC)
        assert rho_c_planck == pytest.approx(rho_c_100 * (PLANCK20_H0_KMS_MPC / 100.0) ** 2, rel=1e-14)

    def test_dt_dz_at_z0_is_hubble_time(self) -> None:
        t_h_yr = MPC_KM / (PLANCK20_H0_KMS_MPC * JULIAN_YEAR_S)
        assert cosmic_dt_dz_yr(0.0) == pytest.approx(t_h_yr, rel=1e-14)
        # ~14.45 Gyr for H0 = 67.66 km/s/Mpc
        assert 1.44e10 < cosmic_dt_dz_yr(0.0) < 1.45e10

    def test_dt_dz_curved_and_invalid_e2(self) -> None:
        # Open universe: omega_m=0.3, omega_lambda=0.0 => omega_k=0.7
        dt_open = cosmic_dt_dz_yr(1.0, omega_m=0.3, omega_lambda=0.0)
        assert dt_open > 0.0 and math.isfinite(dt_open)

        # Unphysical closed universe where omega_m*(1+z)^3 + omega_k*(1+z)^2 + omega_lambda <= 0
        # For omega_m=0.1, omega_lambda=5.0, omega_k=-4.1 at z=1 (a=2):
        # 0.1*8 - 4.1*4 + 5.0 = 0.8 - 16.4 + 5.0 = -10.6 < 0
        with pytest.raises(ValueError, match="strictly positive"):
            cosmic_dt_dz_yr(1.0, omega_m=0.1, omega_lambda=5.0)

    @pytest.mark.parametrize("bad_h0", [0.0, -70.0, math.nan, math.inf, True, False])
    def test_invalid_h0_rejected(self, bad_h0: object) -> None:
        with pytest.raises(ValueError):
            cosmic_critical_density_msun_mpc3(bad_h0)  # type: ignore[arg-type]


class TestCosmicStellarMassDensity:
    """Tests for cosmic_stellar_mass_density_msun_mpc3."""

    def test_chabrier_z0_matches_madau_dickinson14(self) -> None:
        # Madau & Dickinson (2014, Fig. 11): ~3e8 M_sun Mpc^-3 for Chabrier
        rho_0 = cosmic_stellar_mass_density_msun_mpc3(0.0)
        assert 2.8e8 <= rho_0 <= 4.0e8

    def test_salpeter_z0_matches_madau_dickinson14(self) -> None:
        # Madau & Dickinson (2014, §4.1): ~5.8e8 M_sun Mpc^-3 for Salpeter, H0=70, Om=0.3, OL=0.7
        rho_0_salp = cosmic_stellar_mass_density_msun_mpc3(
            0.0,
            return_fraction_r=SALPETER_RETURN_FRACTION,
            imf_scale=SALPETER_IMF_SCALE,
            h0_kms_mpc=70.0,
            omega_m=0.3,
            omega_lambda=0.7,
        )
        assert rho_0_salp == pytest.approx(5.8e8, rel=0.05)

    def test_matches_independent_simpson_quadrature(self) -> None:
        z_lo, z_hi = 0.5, 12.0
        n = 4000  # even
        h = (z_hi - z_lo) / n

        def integrand(zp: float) -> float:
            return madau_dickinson14_sfrd(zp) * cosmic_dt_dz_yr(zp)

        total = integrand(z_lo) + integrand(z_hi)
        for i in range(1, n):
            zp = z_lo + i * h
            total += (4.0 if i % 2 == 1 else 2.0) * integrand(zp)
        simpson_val = (1.0 - CHABRIER_RETURN_FRACTION) * (h / 3.0) * total

        gl_val = cosmic_stellar_mass_density_msun_mpc3(z_lo, z_max=z_hi)
        assert gl_val == pytest.approx(simpson_val, rel=1e-10)

    def test_additivity_over_redshift_intervals(self) -> None:
        full = cosmic_stellar_mass_density_msun_mpc3(0.0, z_max=20.0)
        low = cosmic_stellar_mass_density_msun_mpc3(0.0, z_max=2.0)
        high = cosmic_stellar_mass_density_msun_mpc3(2.0, z_max=20.0)
        assert (low + high) == pytest.approx(full, rel=1e-13)

    def test_fundamental_theorem_of_calculus_derivative(self) -> None:
        z = 1.5
        dz = 1e-5
        rho_minus = cosmic_stellar_mass_density_msun_mpc3(z - dz)
        rho_plus = cosmic_stellar_mass_density_msun_mpc3(z + dz)
        neg_drho_dz = -(rho_plus - rho_minus) / (2.0 * dz)
        expected = (1.0 - CHABRIER_RETURN_FRACTION) * madau_dickinson14_sfrd(z) * cosmic_dt_dz_yr(z)
        assert neg_drho_dz == pytest.approx(expected, rel=1e-8)

    def test_monotonicity_and_scalings(self) -> None:
        r0 = cosmic_stellar_mass_density_msun_mpc3(0.0)
        r1 = cosmic_stellar_mass_density_msun_mpc3(1.0)
        r3 = cosmic_stellar_mass_density_msun_mpc3(3.0)
        r6 = cosmic_stellar_mass_density_msun_mpc3(6.0)
        assert r0 > r1 > r3 > r6 > 0.0

        # Strictly increasing with z_max
        assert cosmic_stellar_mass_density_msun_mpc3(0.0, z_max=10.0) < cosmic_stellar_mass_density_msun_mpc3(
            0.0, z_max=20.0
        )

        # Linear scaling with (1 - R), imf_scale, and 1 / H0
        r_no_return = cosmic_stellar_mass_density_msun_mpc3(0.0, return_fraction_r=0.0)
        assert r0 == pytest.approx((1.0 - CHABRIER_RETURN_FRACTION) * r_no_return, rel=1e-14)

        r_h0_70 = cosmic_stellar_mass_density_msun_mpc3(0.0, h0_kms_mpc=70.0)
        assert r_h0_70 == pytest.approx(r0 * (PLANCK20_H0_KMS_MPC / 70.0), rel=1e-14)

    def test_very_large_z_max_is_finite(self) -> None:
        rho_1e6 = cosmic_stellar_mass_density_msun_mpc3(0.0, z_max=1e6)
        rho_20 = cosmic_stellar_mass_density_msun_mpc3(0.0, z_max=20.0)
        assert math.isfinite(rho_1e6)
        assert rho_1e6 > rho_20
        # Almost all stellar mass forms below z = 20
        assert (rho_1e6 - rho_20) / rho_1e6 < 1e-3

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"redshift": -0.1},
            {"redshift": 20.0, "z_max": 20.0},
            {"redshift": 25.0, "z_max": 20.0},
            {"redshift": math.nan},
            {"redshift": True},
            {"redshift": 0.0, "z_max": 0.0},
            {"redshift": 0.0, "z_max": math.inf},
            {"redshift": 0.0, "return_fraction_r": -0.01},
            {"redshift": 0.0, "return_fraction_r": 1.0},
            {"redshift": 0.0, "return_fraction_r": 1.5},
            {"redshift": 0.0, "return_fraction_r": False},
            {"redshift": 0.0, "imf_scale": 0.0},
            {"redshift": 0.0, "h0_kms_mpc": -67.66},
            {"redshift": 0.0, "omega_m": 0.0},
            {"redshift": 0.0, "omega_lambda": -0.1},
            {"redshift": 0.0, "omega_m": 0.1, "omega_lambda": 5.0},
        ],
    )
    def test_invalid_inputs_rejected(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            cosmic_stellar_mass_density_msun_mpc3(**kwargs)  # type: ignore[arg-type]


class TestMetalBaryonAndEBLBudgets:
    """Tests for metal density, stellar baryon fraction, and EBL intensity."""

    def test_metal_density_formula_and_return_fraction_invariance(self) -> None:
        rho_star = 3.0e8
        rho_z = cosmic_metal_density_msun_mpc3(rho_star, yield_y=0.030, return_fraction_r=0.41)
        assert rho_z == pytest.approx((0.030 / 0.59) * rho_star, rel=1e-14)

        # Total metals produced depends on integral(psi dt) = rho_star / (1 - R),
        # so changing R in both rho_star and rho_Z leaves rho_Z invariant.
        rho_star_r0 = cosmic_stellar_mass_density_msun_mpc3(0.0, return_fraction_r=0.0)
        rho_star_r41 = cosmic_stellar_mass_density_msun_mpc3(0.0, return_fraction_r=0.41)
        rho_z_r0 = cosmic_metal_density_msun_mpc3(rho_star_r0, return_fraction_r=0.0)
        rho_z_r41 = cosmic_metal_density_msun_mpc3(rho_star_r41, return_fraction_r=0.41)
        assert rho_z_r0 == pytest.approx(rho_z_r41, rel=1e-14)

    def test_stellar_baryon_fraction_z0_calibration(self) -> None:
        rho_star_0 = cosmic_stellar_mass_density_msun_mpc3(0.0)
        f_star_b = cosmic_stellar_baryon_fraction(rho_star_0)
        # ~4.8% for Chabrier + Planck 2020 (~5% cosmic baryon fraction in stars)
        assert 0.04 <= f_star_b <= 0.08

        # Exact inverse scaling with omega_b and H0^2
        f_double_ob = cosmic_stellar_baryon_fraction(rho_star_0, omega_b=2.0 * PLANCK20_OMEGA_B)
        assert f_double_ob == pytest.approx(0.5 * f_star_b, rel=1e-14)

    def test_ebl_bolometric_intensity_z0_calibration(self) -> None:
        rho_star_0 = cosmic_stellar_mass_density_msun_mpc3(0.0)
        i_ebl = cosmic_ebl_bolometric_intensity_nw_m2_sr(rho_star_0)
        # Matches observed optical + IR EBL (~20 - 80 nW m^-2 sr^-1)
        assert 20.0 <= i_ebl <= 80.0

        # Exact scaling with eps_rad_c2 and mean_redshift_factor
        i_2x = cosmic_ebl_bolometric_intensity_nw_m2_sr(
            rho_star_0,
            eps_rad_c2=2.0 * DEFAULT_EBL_RADIATIVE_EFFICIENCY,
            mean_redshift_factor=DEFAULT_EBL_MEAN_REDSHIFT_FACTOR,
        )
        assert i_2x == pytest.approx(2.0 * i_ebl, rel=1e-14)

        i_half = cosmic_ebl_bolometric_intensity_nw_m2_sr(
            rho_star_0,
            eps_rad_c2=DEFAULT_EBL_RADIATIVE_EFFICIENCY,
            mean_redshift_factor=2.0 * DEFAULT_EBL_MEAN_REDSHIFT_FACTOR,
        )
        assert i_half == pytest.approx(0.5 * i_ebl, rel=1e-14)

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_metal_baryon_ebl_inputs_rejected(self, bad: object) -> None:
        with pytest.raises(ValueError):
            cosmic_metal_density_msun_mpc3(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cosmic_metal_density_msun_mpc3(1e8, yield_y=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cosmic_stellar_baryon_fraction(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cosmic_stellar_baryon_fraction(1e8, omega_b=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cosmic_stellar_baryon_fraction(1e8, h0_kms_mpc=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cosmic_ebl_bolometric_intensity_nw_m2_sr(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cosmic_ebl_bolometric_intensity_nw_m2_sr(1e8, eps_rad_c2=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            cosmic_ebl_bolometric_intensity_nw_m2_sr(
                1e8,
                mean_redshift_factor=bad,  # type: ignore[arg-type]
            )

    def test_omega_b_gt_one_and_return_fraction_bounds_rejected(self) -> None:
        with pytest.raises(ValueError):
            cosmic_stellar_baryon_fraction(1e8, omega_b=1.01)
        with pytest.raises(ValueError):
            cosmic_metal_density_msun_mpc3(1e8, return_fraction_r=1.0)
        with pytest.raises(ValueError):
            cosmic_metal_density_msun_mpc3(1e8, return_fraction_r=-0.1)


class TestBudgetDataclasses:
    """Tests for CosmicBudgetCosmology, CosmicStarFormationBudget, and summary function."""

    def test_cosmology_dataclass_frozen_and_omega_k(self) -> None:
        cosmo = CosmicBudgetCosmology()
        assert cosmo.h0_kms_mpc == PLANCK20_H0_KMS_MPC
        assert cosmo.omega_m == PLANCK20_OMEGA_M
        assert cosmo.omega_lambda == PLANCK20_OMEGA_LAMBDA
        assert cosmo.omega_b == PLANCK20_OMEGA_B
        assert cosmo.omega_k == pytest.approx(0.0, abs=1e-15)

        with pytest.raises(FrozenInstanceError):
            cosmo.h0_kms_mpc = 70.0  # type: ignore[misc]

        with pytest.raises(ValueError):
            CosmicBudgetCosmology(omega_b=1.5)

    def test_budget_summary_matches_individual_functions(self) -> None:
        z = 0.5
        budget = cosmic_star_formation_budget(z)
        assert isinstance(budget, CosmicStarFormationBudget)
        assert budget.redshift == z
        assert budget.sfrd_msun_yr_mpc3 == pytest.approx(madau_dickinson14_sfrd(z), rel=1e-15)
        assert budget.mean_metallicity_zsolar == pytest.approx(madau_fragos17_mean_metallicity_zsolar(z), rel=1e-15)
        rho_star = cosmic_stellar_mass_density_msun_mpc3(z)
        assert budget.rho_star_msun_mpc3 == pytest.approx(rho_star, rel=1e-15)
        assert budget.rho_metal_msun_mpc3 == pytest.approx(cosmic_metal_density_msun_mpc3(rho_star), rel=1e-15)
        assert budget.stellar_baryon_fraction == pytest.approx(cosmic_stellar_baryon_fraction(rho_star), rel=1e-15)
        assert budget.ebl_bolometric_intensity_nw_m2_sr == pytest.approx(
            cosmic_ebl_bolometric_intensity_nw_m2_sr(rho_star), rel=1e-15
        )
        assert budget.imf_scale == CHABRIER_IMF_SCALE
        assert budget.return_fraction_r == CHABRIER_RETURN_FRACTION
        assert budget.yield_y == DEFAULT_METAL_YIELD
        assert budget.z_max == DEFAULT_Z_MAX

        with pytest.raises(FrozenInstanceError):
            budget.redshift = 1.0  # type: ignore[misc]
