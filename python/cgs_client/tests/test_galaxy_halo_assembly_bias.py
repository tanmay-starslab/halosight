"""Unit tests for cgs_client.galaxy_halo_assembly_bias."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_halo_assembly_bias import (
    DEFAULT_ALPHA_MAH,
    DEFAULT_COSMIC_FB,
    DEFAULT_OMEGA_LAMBDA,
    DEFAULT_OMEGA_M,
    FAKHOURI10_MEAN_PREFACTOR_MSUN_YR,
    FAKHOURI10_MEDIAN_PREFACTOR_MSUN_YR,
    WECHSLER02_CONCENTRATION_C1,
    HaloAccretionSnapshot,
    HaloAssemblyParams,
    HaloAssemblySummary,
    baryonic_inflow_rate_msun_yr,
    dekel13_specific_mar_gyr_inv,
    evaluate_halo_accretion_snapshot,
    fakhouri10_mean_halo_mar_msun_yr,
    fakhouri10_median_halo_mar_msun_yr,
    halo_mass_doubling_time_gyr,
    mcbride09_mah_msun,
    specific_halo_accretion_rate_gyr_inv,
    summarize_halo_assembly,
    wechsler02_alpha_from_formation_redshift,
    wechsler02_collapse_scale_factor,
    wechsler02_formation_redshift,
    wechsler02_halo_mass_history_msun,
)


class TestWechsler02MAH:
    """Tests for Wechsler et al. (2002) exponential MAH and formation redshift."""

    def test_exact_m0_at_z_zero(self) -> None:
        m0 = 1.25e12
        assert wechsler02_halo_mass_history_msun(m0, 0.0) == m0
        assert wechsler02_halo_mass_history_msun(m0, 0, alpha_mah=0.8) == m0

    def test_strictly_decreasing_with_redshift(self) -> None:
        m0 = 1.0e12
        redshifts = [0.0, 0.25, 0.5, 1.0, 2.0, 4.0, 6.0]
        masses = [wechsler02_halo_mass_history_msun(m0, z, alpha_mah=0.6) for z in redshifts]
        for earlier, later in zip(masses, masses[1:]):
            assert earlier > later > 0.0

    def test_smaller_alpha_means_earlier_formation(self) -> None:
        m0 = 1.0e12
        m_early = wechsler02_halo_mass_history_msun(m0, 2.0, alpha_mah=0.4)
        m_late = wechsler02_halo_mass_history_msun(m0, 2.0, alpha_mah=0.9)
        assert m_early > m_late

    @pytest.mark.parametrize("alpha", [0.25, 0.6, 1.0, 1.45])
    @pytest.mark.parametrize("frac", [0.05, 0.1, 0.25, 0.5, 0.75, 0.9])
    def test_formation_redshift_exact_round_trip(self, alpha: float, frac: float) -> None:
        m0 = 3.2e12
        z_f = wechsler02_formation_redshift(alpha, mass_fraction=frac)
        m_zf = wechsler02_halo_mass_history_msun(m0, z_f, alpha_mah=alpha)
        assert math.isclose(m_zf, frac * m0, rel_tol=1e-13, abs_tol=0.0)

    def test_default_z50_is_ln2_over_alpha(self) -> None:
        alpha = 0.6
        z50 = wechsler02_formation_redshift(alpha)
        assert math.isclose(z50, math.log(2.0) / alpha, rel_tol=1e-15, abs_tol=0.0)

    def test_alpha_from_formation_redshift_round_trip(self) -> None:
        for alpha in (0.3, 0.6, 1.2):
            for frac in (0.1, 0.5, 0.8):
                zf = wechsler02_formation_redshift(alpha, mass_fraction=frac)
                recovered = wechsler02_alpha_from_formation_redshift(zf, mass_fraction=frac)
                assert math.isclose(recovered, alpha, rel_tol=1e-14, abs_tol=0.0)

    def test_collapse_scale_factor_matches_wechsler_exponent(self) -> None:
        alpha = 0.6
        a_c = wechsler02_collapse_scale_factor(alpha)
        assert math.isclose(a_c, 0.3, rel_tol=1e-15)
        m0 = 1.0e12
        z = 1.5
        assert math.isclose(
            wechsler02_halo_mass_history_msun(m0, z, alpha_mah=alpha),
            m0 * math.exp(-2.0 * a_c * z),
            rel_tol=1e-15,
        )

    def test_extreme_redshift_underflows_cleanly_to_zero(self) -> None:
        assert wechsler02_halo_mass_history_msun(1.0e12, 1.0e5, alpha_mah=1.0) == 0.0


class TestMcBride09MAH:
    """Tests for McBride, Fakhouri & Ma (2009) / Correa et al. (2015) MAH."""

    def test_exact_m0_at_z_zero(self) -> None:
        m0 = 5.0e11
        assert mcbride09_mah_msun(m0, 0.0, beta=0.25, gamma=0.8) == m0

    def test_reduces_to_wechsler02_when_beta_is_zero(self) -> None:
        m0 = 2.0e12
        for z in (0.0, 0.5, 1.5, 3.0):
            assert math.isclose(
                mcbride09_mah_msun(m0, z, beta=0.0, gamma=0.65),
                wechsler02_halo_mass_history_msun(m0, z, alpha_mah=0.65),
                rel_tol=1e-14,
                abs_tol=0.0,
            )

    def test_positive_beta_boosts_mass_over_pure_exponential(self) -> None:
        m0 = 1.0e12
        z = 2.0
        m_pos = mcbride09_mah_msun(m0, z, beta=0.3, gamma=0.8)
        m_zero = mcbride09_mah_msun(m0, z, beta=0.0, gamma=0.8)
        m_neg = mcbride09_mah_msun(m0, z, beta=-0.3, gamma=0.8)
        assert m_pos > m_zero > m_neg > 0.0


class TestFakhouri10MAR:
    """Tests for Fakhouri, Ma & Boylan-Kolchin (2010) mean and median MAR."""

    def test_exact_pivot_mean_mar_at_z0(self) -> None:
        mar = fakhouri10_mean_halo_mar_msun_yr(
            1.0e12, 0.0, omega_m=DEFAULT_OMEGA_M, omega_lambda=DEFAULT_OMEGA_LAMBDA
        )
        assert mar == FAKHOURI10_MEAN_PREFACTOR_MSUN_YR
        assert mar == 46.1

    def test_exact_pivot_median_mar_at_z0(self) -> None:
        mar = fakhouri10_median_halo_mar_msun_yr(
            1.0e12, 0.0, omega_m=DEFAULT_OMEGA_M, omega_lambda=DEFAULT_OMEGA_LAMBDA
        )
        assert mar == FAKHOURI10_MEDIAN_PREFACTOR_MSUN_YR
        assert mar == 25.3

    def test_mass_scaling_exponent_1_1(self) -> None:
        mar_12 = fakhouri10_mean_halo_mar_msun_yr(1.0e12, 1.0)
        mar_13 = fakhouri10_mean_halo_mar_msun_yr(1.0e13, 1.0)
        assert math.isclose(mar_13 / mar_12, 10.0**1.1, rel_tol=1e-14)

        med_11 = fakhouri10_median_halo_mar_msun_yr(1.0e11, 2.0)
        med_12 = fakhouri10_median_halo_mar_msun_yr(1.0e12, 2.0)
        assert math.isclose(med_12 / med_11, 10.0**1.1, rel_tol=1e-14)

    def test_redshift_evolution_exact_formula(self) -> None:
        z = 2.0
        om = 0.315
        ol = 0.685
        e_z = math.sqrt(om * (1.0 + z) ** 3 + ol)
        expected_mean = 46.1 * (2.5**1.1) * (1.0 + 1.11 * z) * e_z
        expected_med = 25.3 * (2.5**1.1) * (1.0 + 1.65 * z) * e_z
        assert math.isclose(
            fakhouri10_mean_halo_mar_msun_yr(2.5e12, z, omega_m=om, omega_lambda=ol),
            expected_mean,
            rel_tol=1e-14,
        )
        assert math.isclose(
            fakhouri10_median_halo_mar_msun_yr(2.5e12, z, omega_m=om, omega_lambda=ol),
            expected_med,
            rel_tol=1e-14,
        )

    def test_mean_exceeds_median_across_redshifts(self) -> None:
        # Right-skewed halo accretion distribution: mean > median at all z >= 0.
        for z in (0.0, 0.5, 1.0, 2.0, 5.0, 10.0):
            mean_mar = fakhouri10_mean_halo_mar_msun_yr(1.0e12, z)
            med_mar = fakhouri10_median_halo_mar_msun_yr(1.0e12, z)
            assert mean_mar > med_mar > 0.0

    def test_einstein_de_sitter_omega_lambda_zero(self) -> None:
        z = 3.0
        mar = fakhouri10_mean_halo_mar_msun_yr(1.0e12, z, omega_m=1.0, omega_lambda=0.0)
        expected = 46.1 * (1.0 + 1.11 * z) * ((1.0 + z) ** 1.5)
        assert math.isclose(mar, expected, rel_tol=1e-14)


class TestSpecificMARAndBaryonicInflow:
    """Tests for sMAR, doubling time, Dekel+13 sMAR, and baryonic inflow."""

    def test_smar_and_doubling_time_are_exact_reciprocals(self) -> None:
        m_halo = 1.0e12
        mar = fakhouri10_mean_halo_mar_msun_yr(m_halo, 0.0)
        smar = specific_halo_accretion_rate_gyr_inv(mar, m_halo)
        t_double = halo_mass_doubling_time_gyr(mar, m_halo)
        assert math.isclose(smar, 0.0461, rel_tol=1e-14)
        assert math.isclose(smar * t_double, 1.0, rel_tol=1e-14)
        assert math.isclose(t_double, 1.0 / 0.0461, rel_tol=1e-14)

    def test_dekel13_specific_mar_pivot_and_scaling(self) -> None:
        assert math.isclose(dekel13_specific_mar_gyr_inv(1.0e12, 0.0), 0.030, rel_tol=1e-15)
        # At z = 2, Dekel+13 analytic sMAR is within ~30% of Fakhouri+10 mean sMAR.
        m_h = 1.0e12
        z = 2.0
        smar_d13 = dekel13_specific_mar_gyr_inv(m_h, z)
        mar_f10 = fakhouri10_mean_halo_mar_msun_yr(m_h, z)
        smar_f10 = specific_halo_accretion_rate_gyr_inv(mar_f10, m_h)
        assert 0.7 < (smar_d13 / smar_f10) < 1.3

    def test_baryonic_inflow_rate_exact_scaling(self) -> None:
        dm_mar = 46.1
        bar_full = baryonic_inflow_rate_msun_yr(dm_mar)
        assert math.isclose(bar_full, DEFAULT_COSMIC_FB * dm_mar, rel_tol=1e-15)

        bar_half = baryonic_inflow_rate_msun_yr(dm_mar, cosmic_fb=0.16, inflow_efficiency=0.5)
        assert math.isclose(bar_half, 0.5 * 0.16 * dm_mar, rel_tol=1e-15)


class TestDataclassesAndSummaries:
    """Tests for HaloAssemblyParams, HaloAccretionSnapshot, and HaloAssemblySummary."""

    def test_snapshot_and_summary_consistency(self) -> None:
        params = HaloAssemblyParams(
            m0_msun=1.0e12,
            alpha_mah=DEFAULT_ALPHA_MAH,
            inflow_efficiency=0.8,
        )
        summary = summarize_halo_assembly(params)
        assert isinstance(summary, HaloAssemblySummary)
        assert isinstance(summary.z0_snapshot, HaloAccretionSnapshot)

        assert math.isclose(summary.collapse_scale_factor, 0.3, rel_tol=1e-15)
        assert math.isclose(summary.z_form_50, math.log(2.0) / 0.6, rel_tol=1e-15)
        assert math.isclose(summary.z_form_10, math.log(10.0) / 0.6, rel_tol=1e-15)
        assert summary.z_form_10 > summary.z_form_50 > 0.0
        assert math.isclose(
            summary.wechsler_concentration_z0,
            WECHSLER02_CONCENTRATION_C1 / 0.3,
            rel_tol=1e-15,
        )

        snap0 = summary.z0_snapshot
        assert snap0.redshift == 0.0
        assert snap0.m_halo_msun == 1.0e12
        assert snap0.mass_fraction_of_m0 == 1.0
        assert snap0.mean_dm_mar_msun_yr == 46.1
        assert snap0.median_dm_mar_msun_yr == 25.3
        assert math.isclose(snap0.specific_mar_gyr_inv * snap0.mass_doubling_time_gyr, 1.0)
        assert math.isclose(
            snap0.mean_baryonic_inflow_msun_yr,
            0.8 * DEFAULT_COSMIC_FB * 46.1,
            rel_tol=1e-15,
        )

        snap_z50 = evaluate_halo_accretion_snapshot(params, summary.z_form_50)
        assert math.isclose(snap_z50.mass_fraction_of_m0, 0.5, rel_tol=1e-13)
        assert math.isclose(snap_z50.m_halo_msun, 0.5e12, rel_tol=1e-13)

    def test_dataclasses_are_frozen(self) -> None:
        params = HaloAssemblyParams(m0_msun=1.0e12)
        summary = summarize_halo_assembly(params)
        with pytest.raises(FrozenInstanceError):
            params.m0_msun = 2.0e12  # type: ignore[misc]
        with pytest.raises(FrozenInstanceError):
            summary.z_form_50 = 1.0  # type: ignore[misc]
        with pytest.raises(FrozenInstanceError):
            summary.z0_snapshot.redshift = 1.0  # type: ignore[misc]

    def test_snapshot_underflow_raises_value_error(self) -> None:
        params = HaloAssemblyParams(m0_msun=1.0e12, alpha_mah=1.0)
        with pytest.raises(ValueError, match="underflowed"):
            evaluate_halo_accretion_snapshot(params, 1.0e5)


class TestStrictInputValidation:
    """Tests for strict input validation across all public APIs."""

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1"])
    def test_positive_float_rejections(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            wechsler02_halo_mass_history_msun(bad_val, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            wechsler02_halo_mass_history_msun(1.0e12, 1.0, alpha_mah=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            wechsler02_formation_redshift(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            wechsler02_alpha_from_formation_redshift(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            wechsler02_collapse_scale_factor(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            mcbride09_mah_msun(1.0e12, 1.0, gamma=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            fakhouri10_mean_halo_mar_msun_yr(bad_val, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            fakhouri10_mean_halo_mar_msun_yr(1.0e12, 0.0, omega_m=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            fakhouri10_median_halo_mar_msun_yr(bad_val, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            specific_halo_accretion_rate_gyr_inv(bad_val, 1.0e12)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            specific_halo_accretion_rate_gyr_inv(10.0, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            halo_mass_doubling_time_gyr(bad_val, 1.0e12)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            baryonic_inflow_rate_msun_yr(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dekel13_specific_mar_gyr_inv(bad_val, 0.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_z", [-0.01, -1.0, math.nan, math.inf, -math.inf, True, False])
    def test_redshift_and_omega_lambda_rejections(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            wechsler02_halo_mass_history_msun(1.0e12, bad_z)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            mcbride09_mah_msun(1.0e12, bad_z)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            fakhouri10_mean_halo_mar_msun_yr(1.0e12, bad_z)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            fakhouri10_median_halo_mar_msun_yr(1.0e12, bad_z)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            fakhouri10_mean_halo_mar_msun_yr(1.0e12, 0.0, omega_lambda=bad_z)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dekel13_specific_mar_gyr_inv(1.0e12, bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_frac", [-0.1, 0.0, 1.0, 1.1, math.nan, math.inf, True, False])
    def test_open_unit_interval_mass_fraction_rejections(self, bad_frac: object) -> None:
        with pytest.raises(ValueError):
            wechsler02_formation_redshift(0.6, mass_fraction=bad_frac)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            wechsler02_alpha_from_formation_redshift(1.0, mass_fraction=bad_frac)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_unit", [-0.1, 0.0, 1.0001, math.nan, math.inf, True, False])
    def test_half_open_unit_interval_rejections(self, bad_unit: object) -> None:
        with pytest.raises(ValueError):
            baryonic_inflow_rate_msun_yr(46.1, cosmic_fb=bad_unit)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            baryonic_inflow_rate_msun_yr(46.1, inflow_efficiency=bad_unit)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            HaloAssemblyParams(m0_msun=1.0e12, cosmic_fb=bad_unit)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            HaloAssemblyParams(m0_msun=1.0e12, inflow_efficiency=bad_unit)  # type: ignore[arg-type]

    def test_wrong_params_type_rejected(self) -> None:
        with pytest.raises(ValueError, match="HaloAssemblyParams"):
            evaluate_halo_accretion_snapshot("bad", 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="HaloAssemblyParams"):
            summarize_halo_assembly("bad")  # type: ignore[arg-type]
