"""Unit tests for ``cgs_client.galaxy_uv_continuum_escape``."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_uv_continuum_escape import (
    CHISHOLM22_FESC_BETA_SLOPE,
    CHISHOLM22_FESC_COEFF,
    DEFAULT_C_HA_ERG_PER_PHOTON,
    DEFAULT_F1500_OVER_F900_INT,
    FLURY22_STRONG_LEAKER_FESC,
    LLS_NHI_THRESHOLD_CM2,
    LYMAN_LIMIT_WAVELENGTH_ANGSTROM,
    SIGMA_HI_912_CM2,
    LyCEscapeSummary,
    PicketFenceResult,
    chisholm22_lyc_fesc_from_beta,
    f_esc_rel_from_flux_ratio,
    ionizing_emissivity_product,
    lyman_limit_tau_from_nhi,
    picket_fence_diagnostics,
    picket_fence_lyc_escape,
    relative_to_absolute_lyc_fesc,
    summarize_lyc_escape,
    xi_ion_from_halpha_and_uv,
)


class TestConstants:
    def test_physical_constants(self) -> None:
        assert math.isclose(LYMAN_LIMIT_WAVELENGTH_ANGSTROM, 911.75, rel_tol=1e-6)
        assert math.isclose(SIGMA_HI_912_CM2, 6.304e-18, rel_tol=1e-12)
        assert math.isclose(LLS_NHI_THRESHOLD_CM2, 1.5862944162436548e17, rel_tol=1e-12)
        assert DEFAULT_F1500_OVER_F900_INT == 3.0
        assert math.isclose(DEFAULT_C_HA_ERG_PER_PHOTON, 1.37e-12, rel_tol=1e-12)
        assert math.isclose(CHISHOLM22_FESC_COEFF, 1.3e-4, rel_tol=1e-12)
        assert math.isclose(CHISHOLM22_FESC_BETA_SLOPE, -1.22, rel_tol=1e-12)
        assert FLURY22_STRONG_LEAKER_FESC == 0.05


class TestPicketFenceLycEscape:
    def test_zero_covering_zero_dust_is_exact_one(self) -> None:
        assert picket_fence_lyc_escape(0.0, 10.0, dust_attenuation_912_mag=0.0) == 1.0
        assert picket_fence_lyc_escape(0.0, 0.0) == 1.0

    def test_optically_thick_clouds_zero_dust_is_exact_one_minus_cf(self) -> None:
        for cf in (0.1, 0.25, 0.5, 0.75, 0.9, 1.0):
            assert picket_fence_lyc_escape(cf, 1000.0, dust_attenuation_912_mag=0.0) == 1.0 - cf

    def test_uniform_shell_zero_dust_is_exact_exp_minus_tau(self) -> None:
        for tau in (0.0, 0.5, 1.0, 2.5, 10.0):
            assert picket_fence_lyc_escape(1.0, tau, dust_attenuation_912_mag=0.0) == math.exp(-tau)

    def test_dust_attenuation_scales_exponentially(self) -> None:
        # A_912 = 2.5 mag corresponds to exactly 10^(-1) = 0.1 transmission.
        f_dust_free = picket_fence_lyc_escape(0.6, 2.0, dust_attenuation_912_mag=0.0)
        f_dusty = picket_fence_lyc_escape(0.6, 2.0, dust_attenuation_912_mag=2.5)
        assert math.isclose(f_dusty, 0.1 * f_dust_free, rel_tol=1e-14)

    def test_monotonicity_in_parameters(self) -> None:
        assert picket_fence_lyc_escape(0.3, 2.0) > picket_fence_lyc_escape(0.7, 2.0)
        assert picket_fence_lyc_escape(0.5, 0.5) > picket_fence_lyc_escape(0.5, 3.0)
        assert picket_fence_lyc_escape(0.5, 1.0, dust_attenuation_912_mag=0.2) > (
            picket_fence_lyc_escape(0.5, 1.0, dust_attenuation_912_mag=1.0)
        )

    def test_extreme_tau_and_dust_underflow_gracefully(self) -> None:
        assert picket_fence_lyc_escape(1.0, 1e6) == 0.0
        assert picket_fence_lyc_escape(0.5, 1.0, dust_attenuation_912_mag=1e4) == 0.0

    def test_picket_fence_diagnostics_dataclass(self) -> None:
        res = picket_fence_diagnostics(0.7, 1.5, dust_attenuation_912_mag=0.5)
        assert isinstance(res, PicketFenceResult)
        assert dataclasses.is_dataclass(res)
        expected_hi = 0.3 + 0.7 * math.exp(-1.5)
        expected_dust = 10.0 ** (-0.4 * 0.5)
        assert math.isclose(res.hi_transmission, expected_hi, rel_tol=1e-14)
        assert math.isclose(res.dust_transmission, expected_dust, rel_tol=1e-14)
        assert math.isclose(
            res.f_esc_lyc,
            picket_fence_lyc_escape(0.7, 1.5, dust_attenuation_912_mag=0.5),
            rel_tol=1e-15,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            res.f_esc_lyc = 0.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        ("cf", "tau", "a912"),
        [
            (-0.01, 1.0, 0.0),
            (1.01, 1.0, 0.0),
            (0.5, -0.1, 0.0),
            (0.5, 1.0, -0.1),
            (math.nan, 1.0, 0.0),
            (0.5, math.inf, 0.0),
            (0.5, 1.0, math.inf),
            (True, 1.0, 0.0),
            (0.5, False, 0.0),
            (0.5, 1.0, True),
        ],
    )
    def test_invalid_inputs_raise(self, cf: object, tau: object, a912: object) -> None:
        with pytest.raises(ValueError):
            picket_fence_lyc_escape(
                cf,  # type: ignore[arg-type]
                tau,  # type: ignore[arg-type]
                dust_attenuation_912_mag=a912,  # type: ignore[arg-type]
            )


class TestRelativeToAbsoluteLycFesc:
    def test_zero_dust_is_exact_identity(self) -> None:
        assert relative_to_absolute_lyc_fesc(0.23, 0.0) == 0.23
        assert relative_to_absolute_lyc_fesc(0.0, 0.0) == 0.0

    def test_zero_fesc_rel_is_exact_zero(self) -> None:
        assert relative_to_absolute_lyc_fesc(0.0, 1.5) == 0.0

    def test_known_attenuation_conversion(self) -> None:
        # A_1500 = 2.5 mag -> factor 0.1
        assert math.isclose(relative_to_absolute_lyc_fesc(0.4, 2.5), 0.04, rel_tol=1e-14)
        # A_1500 = 1.0 mag -> factor 10^(-0.4)
        assert math.isclose(
            relative_to_absolute_lyc_fesc(0.5, 1.0),
            0.5 * (10.0**-0.4),
            rel_tol=1e-14,
        )

    def test_extreme_attenuation_underflows_to_zero(self) -> None:
        assert relative_to_absolute_lyc_fesc(0.5, 1e4) == 0.0

    @pytest.mark.parametrize(
        ("f_rel", "a1500"),
        [
            (-0.1, 0.5),
            (0.2, -0.5),
            (math.nan, 0.5),
            (0.2, math.inf),
            (True, 0.5),
            (0.2, False),
        ],
    )
    def test_invalid_inputs_raise(self, f_rel: object, a1500: object) -> None:
        with pytest.raises(ValueError):
            relative_to_absolute_lyc_fesc(
                f_rel,  # type: ignore[arg-type]
                a1500,  # type: ignore[arg-type]
            )


class TestFEscRelFromFluxRatio:
    def test_identity_when_obs_equals_int_and_no_igm(self) -> None:
        assert f_esc_rel_from_flux_ratio(3.0) == 1.0

    def test_steidel_high_z_example(self) -> None:
        # Observed F1500/F900 = 30, intrinsic = 3.0, T_IGM = 0.4 -> f_esc,rel = 3 / (30 * 0.4) = 0.25
        val = f_esc_rel_from_flux_ratio(30.0, f1500_over_f900_int=3.0, igm_transmission_900=0.4)
        assert math.isclose(val, 0.25, rel_tol=1e-14)

    def test_lower_igm_transmission_increases_inferred_fesc_rel(self) -> None:
        f_clear = f_esc_rel_from_flux_ratio(20.0, igm_transmission_900=1.0)
        f_opaque = f_esc_rel_from_flux_ratio(20.0, igm_transmission_900=0.5)
        assert math.isclose(f_opaque, 2.0 * f_clear, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("obs", "intrinsic", "t_igm"),
        [
            (0.0, 3.0, 1.0),
            (-5.0, 3.0, 1.0),
            (10.0, 0.0, 1.0),
            (10.0, -3.0, 1.0),
            (10.0, 3.0, 0.0),
            (10.0, 3.0, -0.2),
            (10.0, 3.0, 1.05),
            (math.nan, 3.0, 1.0),
            (10.0, math.inf, 1.0),
            (True, 3.0, 1.0),
            (10.0, 3.0, True),
        ],
    )
    def test_invalid_inputs_raise(self, obs: object, intrinsic: object, t_igm: object) -> None:
        with pytest.raises(ValueError):
            f_esc_rel_from_flux_ratio(
                obs,  # type: ignore[arg-type]
                f1500_over_f900_int=intrinsic,  # type: ignore[arg-type]
                igm_transmission_900=t_igm,  # type: ignore[arg-type]
            )


class TestChisholm22LycFescFromBeta:
    def test_blue_beta_predicts_about_15_percent(self) -> None:
        f_blue = chisholm22_lyc_fesc_from_beta(-2.5)
        expected = 1.3e-4 * (10.0 ** (-1.22 * -2.5))
        assert math.isclose(f_blue, expected, rel_tol=1e-14)
        assert 0.14 < f_blue < 0.16

    def test_red_beta_predicts_below_1_percent(self) -> None:
        f_red = chisholm22_lyc_fesc_from_beta(-1.5)
        expected = 1.3e-4 * (10.0 ** (-1.22 * -1.5))
        assert math.isclose(f_red, expected, rel_tol=1e-14)
        assert 0.0 < f_red < 0.01

    def test_monotonic_decreasing_with_redder_beta(self) -> None:
        betas = (-3.0, -2.5, -2.0, -1.5, -1.0, 0.0)
        vals = [chisholm22_lyc_fesc_from_beta(b) for b in betas]
        for left, right in zip(vals, vals[1:]):
            assert left > right

    def test_clamping_upper_and_lower_bounds(self) -> None:
        # Ultra-blue beta where raw relation exceeds 1.0
        assert chisholm22_lyc_fesc_from_beta(-3.5, clamp=True) == 1.0
        assert chisholm22_lyc_fesc_from_beta(-3.5, clamp=False) > 1.0
        # Extreme negative beta does not overflow when clamped
        assert chisholm22_lyc_fesc_from_beta(-1000.0, clamp=True) == 1.0
        with pytest.raises(ValueError):
            chisholm22_lyc_fesc_from_beta(-1000.0, clamp=False)
        # Extreme positive beta stays strictly positive in (0, 1] when clamped
        tiny = chisholm22_lyc_fesc_from_beta(1000.0, clamp=True)
        assert 0.0 < tiny < 1e-300
        with pytest.raises(ValueError):
            chisholm22_lyc_fesc_from_beta(1000.0, clamp=False)

    @pytest.mark.parametrize("bad_beta", [math.nan, math.inf, -math.inf, True, False, "blue"])
    def test_invalid_beta_raises(self, bad_beta: object) -> None:
        with pytest.raises(ValueError):
            chisholm22_lyc_fesc_from_beta(bad_beta)  # type: ignore[arg-type]

    def test_invalid_clamp_type_raises(self) -> None:
        with pytest.raises(ValueError):
            chisholm22_lyc_fesc_from_beta(-2.0, clamp=1)  # type: ignore[arg-type]


class TestXiIonFromHalphaAndUv:
    def test_typical_high_z_galaxy_log10_xi_ion(self) -> None:
        # Typical z ~ 4-5 star-forming galaxy: L_Ha = 1e42 erg/s, L_nu_1500 = 2.5e28 erg/s/Hz
        xi = xi_ion_from_halpha_and_uv(1.0e42, 2.5e28)
        log10_xi = math.log10(xi)
        assert 25.2 <= log10_xi <= 25.5
        expected = (1.0e42 / 1.37e-12) / 2.5e28
        assert math.isclose(xi, expected, rel_tol=1e-14)

    def test_nonzero_f_esc_increases_xi_ion_by_one_minus_fesc(self) -> None:
        xi_0 = xi_ion_from_halpha_and_uv(1.0e42, 3.0e28, f_esc_lyc=0.0)
        xi_20 = xi_ion_from_halpha_and_uv(1.0e42, 3.0e28, f_esc_lyc=0.2)
        assert math.isclose(xi_20, xi_0 / 0.8, rel_tol=1e-14)

    def test_custom_c_ha(self) -> None:
        xi_default = xi_ion_from_halpha_and_uv(1.0e42, 3.0e28)
        xi_double_c = xi_ion_from_halpha_and_uv(
            1.0e42, 3.0e28, c_ha_erg_per_photon=2.0 * DEFAULT_C_HA_ERG_PER_PHOTON
        )
        assert math.isclose(xi_double_c, 0.5 * xi_default, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("l_ha", "l_nu", "f_esc", "c_ha"),
        [
            (0.0, 1e28, 0.0, 1.37e-12),
            (-1e42, 1e28, 0.0, 1.37e-12),
            (1e42, 0.0, 0.0, 1.37e-12),
            (1e42, -1e28, 0.0, 1.37e-12),
            (1e42, 1e28, -0.01, 1.37e-12),
            (1e42, 1e28, 1.0, 1.37e-12),
            (1e42, 1e28, 1.2, 1.37e-12),
            (1e42, 1e28, 0.1, 0.0),
            (1e42, 1e28, 0.1, -1e-12),
            (math.nan, 1e28, 0.0, 1.37e-12),
            (1e42, math.inf, 0.0, 1.37e-12),
            (True, 1e28, 0.0, 1.37e-12),
            (1e42, 1e28, False, 1.37e-12),
        ],
    )
    def test_invalid_inputs_raise(
        self, l_ha: object, l_nu: object, f_esc: object, c_ha: object
    ) -> None:
        with pytest.raises(ValueError):
            xi_ion_from_halpha_and_uv(
                l_ha,  # type: ignore[arg-type]
                l_nu,  # type: ignore[arg-type]
                f_esc_lyc=f_esc,  # type: ignore[arg-type]
                c_ha_erg_per_photon=c_ha,  # type: ignore[arg-type]
            )


class TestLymanLimitTauFromNhi:
    def test_lls_threshold_is_exact_one(self) -> None:
        tau = lyman_limit_tau_from_nhi(LLS_NHI_THRESHOLD_CM2)
        assert math.isclose(tau, 1.0, rel_tol=1e-15)
        assert tau == 1.0

    def test_zero_column_density_is_exact_zero(self) -> None:
        assert lyman_limit_tau_from_nhi(0.0) == 0.0

    def test_dla_is_extremely_optically_thick(self) -> None:
        tau_dla = lyman_limit_tau_from_nhi(2.0e20)
        assert math.isclose(tau_dla, 2.0e20 * 6.304e-18, rel_tol=1e-14)
        assert tau_dla > 1000.0

    def test_custom_cross_section(self) -> None:
        assert math.isclose(
            lyman_limit_tau_from_nhi(1.0e17, sigma_912_cm2=5.0e-18),
            0.5,
            rel_tol=1e-14,
        )

    @pytest.mark.parametrize(
        ("n_hi", "sigma"),
        [
            (-1.0, 6.304e-18),
            (1e17, 0.0),
            (1e17, -6.304e-18),
            (math.nan, 6.304e-18),
            (math.inf, 6.304e-18),
            (True, 6.304e-18),
            (1e17, False),
        ],
    )
    def test_invalid_inputs_raise(self, n_hi: object, sigma: object) -> None:
        with pytest.raises(ValueError):
            lyman_limit_tau_from_nhi(
                n_hi,  # type: ignore[arg-type]
                sigma_912_cm2=sigma,  # type: ignore[arg-type]
            )


class TestIonizingEmissivityAndSummary:
    def test_ionizing_emissivity_product(self) -> None:
        # f_esc = 0.1, log10(xi_ion) = 25.5 -> log10(f_esc * xi_ion) = 24.5
        xi = 10.0**25.5
        prod = ionizing_emissivity_product(0.1, xi)
        assert math.isclose(math.log10(prod), 24.5, abs_tol=1e-12)
        assert ionizing_emissivity_product(0.0, xi) == 0.0

    def test_summarize_lyc_escape_full(self) -> None:
        summary = summarize_lyc_escape(
            0.12,
            l_ha_intrinsic_erg_s=1.0e42,
            l_nu_1500_erg_s_hz=2.5e28,
            uv_slope_beta=-2.5,
        )
        assert isinstance(summary, LyCEscapeSummary)
        assert summary.f_esc_lyc == 0.12
        assert summary.is_strong_leaker is True
        assert summary.xi_ion_hz_per_erg is not None
        assert summary.log10_xi_ion is not None
        assert summary.f_esc_xi_ion_hz_per_erg is not None
        assert summary.log10_f_esc_xi_ion is not None
        assert math.isclose(
            summary.f_esc_xi_ion_hz_per_erg,
            0.12 * summary.xi_ion_hz_per_erg,
            rel_tol=1e-14,
        )
        assert summary.uv_slope_beta == -2.5
        assert summary.f_esc_chisholm22 is not None
        assert math.isclose(
            summary.f_esc_chisholm22,
            chisholm22_lyc_fesc_from_beta(-2.5),
            rel_tol=1e-15,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.f_esc_lyc = 0.5  # type: ignore[misc]

    def test_summarize_lyc_escape_minimal_and_zero_fesc(self) -> None:
        weak = summarize_lyc_escape(0.049)
        assert weak.is_strong_leaker is False
        assert weak.xi_ion_hz_per_erg is None
        assert weak.f_esc_chisholm22 is None

        boundary = summarize_lyc_escape(0.05)
        assert boundary.is_strong_leaker is True

        zero_leaker = summarize_lyc_escape(
            0.0,
            l_ha_intrinsic_erg_s=1.0e42,
            l_nu_1500_erg_s_hz=2.5e28,
        )
        assert zero_leaker.f_esc_xi_ion_hz_per_erg == 0.0
        assert zero_leaker.log10_f_esc_xi_ion is None

    def test_summarize_mismatched_halpha_uv_raises(self) -> None:
        with pytest.raises(ValueError):
            summarize_lyc_escape(0.1, l_ha_intrinsic_erg_s=1.0e42)
        with pytest.raises(ValueError):
            summarize_lyc_escape(0.1, l_nu_1500_erg_s_hz=2.5e28)
