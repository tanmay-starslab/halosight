"""Tests for cgs_client.circumgalactic_profiles."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import circumgalactic_profiles as cgp
from cgs_client import cosmology_utils


def _simpson_abel_column_cm2(
    impact_param_kpc: float,
    n0_cm3: float,
    r_core_kpc: float,
    beta: float,
    n_steps: int = 4000,
) -> float:
    """Numerical Abel projection via z = scale * sinh(t), exponentially convergent for beta > 1/3."""
    scale_kpc = r_core_kpc * math.hypot(1.0, impact_param_kpc / r_core_kpc)
    # Tail decays as exp(-(3*beta - 1)*t); choose upper bound so tail < 1e-13.
    t_max = min(180.0, 32.0 / (3.0 * beta - 1.0))
    h = t_max / n_steps

    def integrand(t: float) -> float:
        z_kpc = scale_kpc * math.sinh(t)
        r_kpc = math.hypot(impact_param_kpc, z_kpc)
        n_r = cgp.beta_model_gas_density_cm3(r_kpc, n0_cm3, r_core_kpc, beta=beta)
        return n_r * scale_kpc * math.cosh(t)

    total = integrand(0.0) + integrand(t_max)
    for i in range(1, n_steps):
        weight = 4.0 if (i % 2 == 1) else 2.0
        total += weight * integrand(i * h)
    # Factor of 2 for symmetric (-inf, +inf) sightline; convert kpc -> cm.
    return 2.0 * (h / 3.0) * total * cgp.KPC_CM


class TestChen10MgIIEquivalentWidth:
    def test_matches_published_chen10_section52_joint_fit(self) -> None:
        # Chen et al. (2010, ApJ 714, 1521, Sec. 5.2, h = 0.7):
        # log10(W_r) = -1.52 * log10(rho / h^-1 kpc) - 0.20 * (M_B - M_B*) + 1.88
        for rho_hinv_kpc, delta_mb in [(10.0, 0.0), (17.5, 0.0), (50.0, -1.0), (80.0, 1.5)]:
            b_kpc = rho_hinv_kpc / 0.7
            l_ratio = math.pow(10.0, -0.4 * delta_mb)
            expected_ew = math.pow(
                10.0,
                -1.52 * math.log10(rho_hinv_kpc) - 0.20 * delta_mb + 1.88,
            )
            assert cgp.chen10_mgii_ew_angstrom(b_kpc, b_lstar_ratio=l_ratio) == pytest.approx(
                expected_ew,
                rel=1.0e-12,
            )

    def test_radial_and_luminosity_scaling(self) -> None:
        ew_25 = cgp.chen10_mgii_ew_angstrom(25.0)
        ew_50 = cgp.chen10_mgii_ew_angstrom(50.0)
        assert ew_50 / ew_25 == pytest.approx(math.pow(2.0, -1.52), rel=1.0e-12)

        ew_bright = cgp.chen10_mgii_ew_angstrom(25.0, b_lstar_ratio=2.0)
        assert ew_bright / ew_25 == pytest.approx(math.pow(2.0, 0.50), rel=1.0e-12)

        ew_combo = cgp.chen10_mgii_ew_angstrom(
            75.0,
            b_lstar_ratio=0.5,
            alpha_b=-1.2,
            log10_w0=0.2,
            luminosity_slope=0.4,
        )
        expected = math.pow(10.0, 0.2 - 1.2 * math.log10(3.0) + 0.4 * math.log10(0.5))
        assert ew_combo == pytest.approx(expected, rel=1.0e-12)

    def test_monotonic_decrease_with_impact_parameter(self) -> None:
        ews = [cgp.chen10_mgii_ew_angstrom(b) for b in (10.0, 25.0, 60.0, 150.0)]
        assert ews == sorted(ews, reverse=True)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"impact_param_kpc": 0.0},
            {"impact_param_kpc": -10.0},
            {"impact_param_kpc": float("nan")},
            {"impact_param_kpc": float("inf")},
            {"impact_param_kpc": True},
            {"impact_param_kpc": 25.0, "b_lstar_ratio": 0.0},
            {"impact_param_kpc": 25.0, "b_lstar_ratio": -1.0},
            {"impact_param_kpc": 25.0, "b_lstar_ratio": False},
            {"impact_param_kpc": 25.0, "alpha_b": float("nan")},
            {"impact_param_kpc": 25.0, "log10_w0": float("inf")},
            {"impact_param_kpc": 25.0, "luminosity_slope": True},
        ],
    )
    def test_invalid_inputs_rejected(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            cgp.chen10_mgii_ew_angstrom(**kwargs)  # type: ignore[arg-type]


class TestWerk14CoolCgmDensity:
    def test_matches_published_werk14_abstract_profile(self) -> None:
        # Werk et al. (2014, ApJ 792, 8, abstract): n_H = 10^(-4.2) * (R / R_vir)^(-0.8) cm^-3
        for r_norm in (0.1, 0.25, 0.5, 1.0, 1.5):
            expected = math.pow(10.0, -4.2) * math.pow(r_norm, -0.8)
            assert cgp.werk14_cool_cgm_nh_cm3(r_norm) == pytest.approx(expected, rel=1.0e-12)

    def test_custom_normalization_and_slope(self) -> None:
        assert cgp.werk14_cool_cgm_nh_cm3(0.125, n0_cm3=2.5e-4, beta_slope=-1.0) == pytest.approx(
            5.0e-4,
            rel=1.0e-12,
        )

    def test_monotonic_decrease_with_radius(self) -> None:
        densities = [cgp.werk14_cool_cgm_nh_cm3(x) for x in (0.1, 0.25, 0.5, 1.0)]
        assert densities == sorted(densities, reverse=True)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"r_over_rvir": 0.0},
            {"r_over_rvir": -0.2},
            {"r_over_rvir": float("nan")},
            {"r_over_rvir": True},
            {"r_over_rvir": 0.25, "n0_cm3": 0.0},
            {"r_over_rvir": 0.25, "n0_cm3": -1.0e-4},
            {"r_over_rvir": 0.25, "n0_cm3": False},
            {"r_over_rvir": 0.25, "beta_slope": float("inf")},
            {"r_over_rvir": 0.25, "beta_slope": True},
        ],
    )
    def test_invalid_inputs_rejected(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            cgp.werk14_cool_cgm_nh_cm3(**kwargs)  # type: ignore[arg-type]


class TestBetaModelGasDensityAndColumn:
    def test_central_and_core_radius_density(self) -> None:
        n0 = 1.5e-3
        rc = 12.0
        assert cgp.beta_model_gas_density_cm3(0.0, n0, rc, beta=0.5) == pytest.approx(n0, rel=1.0e-15)
        assert cgp.beta_model_gas_density_cm3(rc, n0, rc, beta=0.5) == pytest.approx(
            n0 * math.pow(2.0, -0.75),
            rel=1.0e-12,
        )

    def test_large_radius_asymptotic_and_no_overflow(self) -> None:
        n0 = 1.0e-3
        rc = 10.0
        beta = 2.0 / 3.0
        r_big = 1.0e5
        n_val = cgp.beta_model_gas_density_cm3(r_big, n0, rc, beta=beta)
        # At r >> r_c, n(r) ~ n0 * (r / r_c)^(-3*beta) = n0 * 10^(-8)
        assert n_val == pytest.approx(n0 * math.pow(r_big / rc, -3.0 * beta), rel=1.0e-7)

        # Extreme r/r_c must not overflow (u*u would overflow float64 at 1e200).
        n_extreme = cgp.beta_model_gas_density_cm3(1.0e200, n0, rc, beta=0.5)
        assert math.isfinite(n_extreme)
        assert n_extreme == pytest.approx(1.0e-3 * math.pow(10.0, -298.5), rel=1.0e-10)

    def test_column_density_closed_form_special_cases(self) -> None:
        n0 = 2.0e-3
        rc = 15.0
        b = 30.0
        rc_cm = rc * cgp.KPC_CM
        u2 = (b / rc) ** 2

        # beta = 2/3 => N(b) = pi * n0 * r_c / sqrt(1 + (b/r_c)^2)
        n_col_23 = cgp.beta_model_column_density_cm2(b, n0, rc, beta=2.0 / 3.0)
        expected_23 = math.pi * n0 * rc_cm / math.sqrt(1.0 + u2)
        assert n_col_23 == pytest.approx(expected_23, rel=1.0e-12)

        # beta = 1 => N(b) = 2 * n0 * r_c / (1 + (b/r_c)^2)
        n_col_1 = cgp.beta_model_column_density_cm2(b, n0, rc, beta=1.0)
        expected_1 = 2.0 * n0 * rc_cm / (1.0 + u2)
        assert n_col_1 == pytest.approx(expected_1, rel=1.0e-12)

    @pytest.mark.parametrize("beta", [0.4, 0.5, 2.0 / 3.0, 0.85, 1.2])
    @pytest.mark.parametrize("b_over_rc", [0.0, 0.5, 2.0, 10.0])
    def test_column_density_matches_numerical_abel_quadrature(
        self,
        beta: float,
        b_over_rc: float,
    ) -> None:
        n0 = 5.0e-4
        rc = 20.0
        b = b_over_rc * rc
        analytic = cgp.beta_model_column_density_cm2(b, n0, rc, beta=beta)
        numeric = _simpson_abel_column_cm2(b, n0, rc, beta=beta)
        assert analytic == pytest.approx(numeric, rel=1.0e-7)

    def test_column_density_large_beta_overflow_safe(self) -> None:
        # math.gamma(1.5 * 150) overflows float64 (> 1e308), so lgamma is required.
        n0 = 1.0e-3
        rc = 10.0
        beta = 150.0
        n_col = cgp.beta_model_column_density_cm2(0.0, n0, rc, beta=beta)
        assert math.isfinite(n_col)
        assert n_col > 0.0
        # Asymptotic Gamma(p - 1/2)/Gamma(p) ~ p^(-1/2) for large p = 225.
        approx_stirling = math.sqrt(math.pi / (1.5 * beta)) * n0 * rc * cgp.KPC_CM
        assert n_col == pytest.approx(approx_stirling, rel=5.0e-3)

    @pytest.mark.parametrize(
        "beta_bad",
        [1.0 / 3.0, 0.33, 0.0, -0.5, float("nan"), float("inf"), True],
    )
    def test_column_density_rejects_divergent_or_invalid_beta(self, beta_bad: object) -> None:
        with pytest.raises(ValueError):
            cgp.beta_model_column_density_cm2(10.0, 1.0e-3, 10.0, beta=beta_bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "args",
        [
            (-1.0, 1.0e-3, 10.0, 0.5),
            (10.0, 0.0, 10.0, 0.5),
            (10.0, 1.0e-3, 0.0, 0.5),
            (10.0, 1.0e-3, 10.0, 0.0),
            (True, 1.0e-3, 10.0, 0.5),
            (10.0, True, 10.0, 0.5),
            (10.0, 1.0e-3, False, 0.5),
        ],
    )
    def test_density_rejects_invalid_inputs(self, args: tuple[object, ...]) -> None:
        with pytest.raises(ValueError):
            cgp.beta_model_gas_density_cm3(*args)  # type: ignore[arg-type]


class TestCgmVirialTemperature:
    @pytest.mark.parametrize("m_halo", [1.0e11, 1.0e12, 1.0e13, 1.0e15])
    @pytest.mark.parametrize("z", [0.0, 0.5, 2.0])
    def test_matches_cosmology_utils_t200c(self, m_halo: float, z: float) -> None:
        t_cgp = cgp.cgm_virial_temperature_k(m_halo, z)
        t_cosmo = cosmology_utils.t200c_k(m_halo, z)
        assert t_cgp == pytest.approx(t_cosmo, rel=1.0e-12)

    def test_milky_way_benchmark_and_scaling_laws(self) -> None:
        t_mw = cgp.cgm_virial_temperature_k(1.0e12, 0.0)
        assert 5.0e5 < t_mw < 1.0e6

        # T_vir scales as M_halo^(2/3)
        t_13 = cgp.cgm_virial_temperature_k(1.0e13, 0.0)
        assert t_13 / t_mw == pytest.approx(math.pow(10.0, 2.0 / 3.0), rel=1.0e-12)

        # T_vir scales linearly with mu
        t_mu = cgp.cgm_virial_temperature_k(1.0e12, 0.0, mu=1.18)
        assert t_mu / t_mw == pytest.approx(2.0, rel=1.0e-12)

        # T_vir scales as delta_vir^(1/3)
        t_500 = cgp.cgm_virial_temperature_k(1.0e12, 0.0, delta_vir=500.0)
        assert t_500 / t_mw == pytest.approx(math.pow(500.0 / 200.0, 1.0 / 3.0), rel=1.0e-12)

        # Higher redshift increases rho_crit(z) -> smaller R_vir -> higher T_vir
        t_z2 = cgp.cgm_virial_temperature_k(1.0e12, 2.0)
        assert t_z2 > t_mw

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"m_halo_msun": 0.0},
            {"m_halo_msun": -1.0e12},
            {"m_halo_msun": True},
            {"m_halo_msun": 1.0e12, "redshift": -0.1},
            {"m_halo_msun": 1.0e12, "redshift": False},
            {"m_halo_msun": 1.0e12, "mu": 0.0},
            {"m_halo_msun": 1.0e12, "delta_vir": -200.0},
            {"m_halo_msun": 1.0e12, "h0_kms_mpc": 0.0},
            {"m_halo_msun": 1.0e12, "omega_m": 0.5, "omega_lambda": 0.8},
            {"m_halo_msun": 1.0e12, "omega_m": -0.1, "omega_lambda": 1.1},
        ],
    )
    def test_invalid_inputs_rejected(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            cgp.cgm_virial_temperature_k(**kwargs)  # type: ignore[arg-type]


class TestCoveringFractionWilson:
    def test_zero_and_all_detections_non_degenerate(self) -> None:
        f0, lo0, hi0 = cgp.covering_fraction_wilson(0, 10, z_score=1.0)
        assert f0 == 0.0
        assert lo0 == 0.0
        assert hi0 == pytest.approx(1.0 / 11.0, rel=1.0e-12)

        f1, lo1, hi1 = cgp.covering_fraction_wilson(10, 10, z_score=1.0)
        assert f1 == 1.0
        assert lo1 == pytest.approx(10.0 / 11.0, rel=1.0e-12)
        assert hi1 == 1.0

    def test_exact_complement_symmetry(self) -> None:
        for k, n, z in [(0, 5, 1.0), (2, 7, 1.0), (3, 12, 1.96), (9, 10, 2.576)]:
            f, lo, hi = cgp.covering_fraction_wilson(k, n, z_score=z)
            f_c, lo_c, hi_c = cgp.covering_fraction_wilson(n - k, n, z_score=z)
            assert 0.0 <= lo <= f <= hi <= 1.0
            assert f_c == pytest.approx(1.0 - f, abs=1.0e-15)
            assert lo_c == pytest.approx(1.0 - hi, abs=1.0e-15)
            assert hi_c == pytest.approx(1.0 - lo, abs=1.0e-15)

    def test_width_scales_with_z_score_and_sample_size(self) -> None:
        _, lo_68, hi_68 = cgp.covering_fraction_wilson(5, 10, z_score=1.0)
        _, lo_95, hi_95 = cgp.covering_fraction_wilson(5, 10, z_score=1.96)
        assert (hi_95 - lo_95) > (hi_68 - lo_68)

        _, lo_small, hi_small = cgp.covering_fraction_wilson(5, 10, z_score=1.0)
        _, lo_large, hi_large = cgp.covering_fraction_wilson(50, 100, z_score=1.0)
        assert (hi_large - lo_large) < (hi_small - lo_small)

    @pytest.mark.parametrize(
        "n_det,n_tot,z",
        [
            (-1, 10, 1.0),
            (11, 10, 1.0),
            (0, 0, 1.0),
            (0, -5, 1.0),
            (True, 10, 1.0),
            (1, True, 1.0),
            (1.0, 10, 1.0),
            (1, 10.0, 1.0),
            (5, 10, 0.0),
            (5, 10, -1.0),
            (5, 10, float("nan")),
            (5, 10, float("inf")),
            (5, 10, True),
        ],
    )
    def test_invalid_inputs_rejected(self, n_det: object, n_tot: object, z: object) -> None:
        with pytest.raises(ValueError):
            cgp.covering_fraction_wilson(n_det, n_tot, z_score=z)  # type: ignore[arg-type]


class TestFrozenDataclasses:
    def test_beta_model_profile_dataclass(self) -> None:
        prof = cgp.BetaModelProfile(n0_cm3=1.0e-3, r_core_kpc=15.0, beta=0.5)
        assert prof.density_cm3(15.0) == pytest.approx(
            cgp.beta_model_gas_density_cm3(15.0, 1.0e-3, 15.0, beta=0.5),
            rel=1.0e-15,
        )
        assert prof.column_density_cm2(30.0) == pytest.approx(
            cgp.beta_model_column_density_cm2(30.0, 1.0e-3, 15.0, beta=0.5),
            rel=1.0e-15,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            prof.beta = 0.7  # type: ignore[misc]
        with pytest.raises(ValueError):
            cgp.BetaModelProfile(n0_cm3=-1.0, r_core_kpc=15.0)

    def test_covering_fraction_interval_dataclass(self) -> None:
        ci = cgp.CoveringFractionInterval.from_counts(7, 10, z_score=1.0)
        assert ci.f_cov == pytest.approx(0.7, rel=1.0e-15)
        assert ci.err_low == pytest.approx(ci.f_cov - ci.lower, rel=1.0e-15)
        assert ci.err_high == pytest.approx(ci.upper - ci.f_cov, rel=1.0e-15)
        assert ci.err_low > 0.0 and ci.err_high > 0.0
        with pytest.raises(dataclasses.FrozenInstanceError):
            ci.f_cov = 0.5  # type: ignore[misc]
        with pytest.raises(ValueError):
            cgp.CoveringFractionInterval(
                n_detected=5,
                n_total=10,
                z_score=1.0,
                f_cov=0.5,
                lower=0.6,
                upper=0.8,
            )

    def test_virial_halo_state_dataclass(self) -> None:
        state = cgp.VirialHaloState.from_halo_mass(1.0e12, redshift=0.2)
        assert state.t_vir_k == pytest.approx(
            cgp.cgm_virial_temperature_k(1.0e12, redshift=0.2),
            rel=1.0e-15,
        )
        assert state.r_vir_kpc == pytest.approx(
            cosmology_utils.r200c_kpc(1.0e12, 0.2),
            rel=1.0e-12,
        )
        assert state.v_vir_kms == pytest.approx(
            cosmology_utils.v200c_kms(1.0e12, 0.2),
            rel=1.0e-12,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            state.redshift = 1.0  # type: ignore[misc]
        with pytest.raises(ValueError):
            cgp.VirialHaloState(
                m_halo_msun=-1.0,
                redshift=0.0,
                r_vir_kpc=200.0,
                v_vir_kms=150.0,
                t_vir_k=7.0e5,
            )
