"""Unit tests for ``cgs_client.spectra_utils`` (AOD, EW, and Doppler utilities)."""

from __future__ import annotations

import json
import math
import random

import pytest

from cgs_client.spectra_utils import (
    AOD_PREFACTOR_CM2_KMS_A,
    SPEED_OF_LIGHT_KMS,
    AodColumnResult,
    EquivalentWidthResult,
    apparent_optical_depth_column,
    rest_equivalent_width_ma,
    velocity_to_wavelength_a,
    wavelength_to_velocity_kms,
)


def _linspace(start: float, stop: float, num: int) -> list[float]:
    if num < 2:
        raise ValueError("num must be >= 2")
    step = (stop - start) / (num - 1)
    return [start + i * step for i in range(num)]


class TestDopplerConversions:
    """Tests for wavelength_to_velocity_kms and velocity_to_wavelength_a."""

    @pytest.mark.parametrize("redshift", [0.0, 0.25, 1.5, 3.2])
    @pytest.mark.parametrize(
        "velocity_kms",
        [-150_000.0, -50_000.0, -500.0, -12.5, 0.0, 12.5, 500.0, 50_000.0, 150_000.0],
    )
    def test_relativistic_scalar_roundtrip(
        self, redshift: float, velocity_kms: float
    ) -> None:
        rest_lam = 1215.6701  # H I Ly-alpha
        lam_obs = velocity_to_wavelength_a(velocity_kms, rest_lam, redshift=redshift)
        v_back = wavelength_to_velocity_kms(lam_obs, rest_lam, redshift=redshift)
        assert v_back == pytest.approx(velocity_kms, rel=1e-12, abs=1e-9)

    def test_relativistic_sequence_roundtrip(self) -> None:
        rest_lam = 1031.9261  # O VI 1032
        z = 0.42
        vels = [-80_000.0, -300.0, 0.0, 250.0, 80_000.0]
        lams = velocity_to_wavelength_a(vels, rest_lam, redshift=z)
        assert isinstance(lams, list)
        assert len(lams) == len(vels)
        vels_back = wavelength_to_velocity_kms(lams, rest_lam, redshift=z)
        assert isinstance(vels_back, list)
        assert vels_back == pytest.approx(vels, rel=1e-12, abs=1e-9)

    def test_line_center_is_zero_velocity(self) -> None:
        rest_lam = 1548.204
        z = 0.75
        lam_center = rest_lam * (1.0 + z)
        assert wavelength_to_velocity_kms(lam_center, rest_lam, redshift=z) == 0.0
        assert (
            wavelength_to_velocity_kms(
                lam_center, rest_lam, redshift=z, relativistic=False
            )
            == 0.0
        )
        assert velocity_to_wavelength_a(0.0, rest_lam, redshift=z) == pytest.approx(
            lam_center, rel=1e-15
        )

    def test_non_relativistic_roundtrip_and_divergence_at_high_v(self) -> None:
        rest_lam = 1215.6701
        v_low = 100.0
        lam_rel_low = velocity_to_wavelength_a(v_low, rest_lam, relativistic=True)
        lam_nonrel_low = velocity_to_wavelength_a(v_low, rest_lam, relativistic=False)
        # At 100 km/s, (v/c)^2 ~ 1.1e-7 -> formulas agree closely.
        assert lam_rel_low == pytest.approx(lam_nonrel_low, rel=1e-6)

        v_high = 0.2 * SPEED_OF_LIGHT_KMS  # exact 0.2 c
        lam_rel = velocity_to_wavelength_a(v_high, rest_lam, relativistic=True)
        lam_nonrel = velocity_to_wavelength_a(v_high, rest_lam, relativistic=False)
        # Exact relativistic factor sqrt((1+0.2)/(1-0.2)) = sqrt(1.5) != 1.2
        assert lam_rel == pytest.approx(rest_lam * math.sqrt(1.5), rel=1e-12)
        assert lam_nonrel == pytest.approx(rest_lam * 1.2, rel=1e-12)
        assert abs(lam_rel - lam_nonrel) / rest_lam > 0.02

        # Non-relativistic inverse is exact for non-relativistic forward.
        assert wavelength_to_velocity_kms(
            lam_nonrel, rest_lam, relativistic=False
        ) == pytest.approx(v_high, rel=1e-12)

    def test_doppler_validation_errors(self) -> None:
        with pytest.raises(ValueError, match="rest_wavelength_a"):
            wavelength_to_velocity_kms(1215.67, 0.0)
        with pytest.raises(ValueError, match="redshift"):
            wavelength_to_velocity_kms(1215.67, 1215.67, redshift=-1.0)
        with pytest.raises(ValueError, match="wavelength_a"):
            wavelength_to_velocity_kms(-10.0, 1215.67)
        with pytest.raises(ValueError, match=r"\|v\| < c"):
            velocity_to_wavelength_a(SPEED_OF_LIGHT_KMS, 1215.67, relativistic=True)
        with pytest.raises(ValueError, match=r"\|v\| < c"):
            velocity_to_wavelength_a(-SPEED_OF_LIGHT_KMS, 1215.67, relativistic=True)
        with pytest.raises(ValueError, match="v > -c"):
            velocity_to_wavelength_a(-SPEED_OF_LIGHT_KMS, 1215.67, relativistic=False)
        with pytest.raises(ValueError, match="finite"):
            wavelength_to_velocity_kms(float("nan"), 1215.67)
        with pytest.raises(ValueError, match="numeric sequence"):
            wavelength_to_velocity_kms("1215.67", 1215.67)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="finite real number"):
            velocity_to_wavelength_a(True, 1215.67)  # type: ignore[arg-type]


class TestApparentOpticalDepthColumn:
    """Tests for Savage & Sembach (1991) AOD column density integration."""

    def test_aod_prefactor_matches_savage_sembach_1991(self) -> None:
        # Savage & Sembach (1991, ApJ, 379, 245, Eq. 8): 3.768e14 cm^-2 (km/s)^-1 A
        assert AOD_PREFACTOR_CM2_KMS_A == pytest.approx(3.767885e14, rel=1e-5)

    @pytest.mark.parametrize(
        ("rest_wavelength_a", "f_osc", "log_n_true", "sigma_v_kms"),
        [
            (1031.9261, 0.1325, 13.8, 25.0),  # O VI 1032
            (1548.2040, 0.1899, 13.5, 18.0),  # C IV 1548
            (1215.6701, 0.4164, 13.0, 30.0),  # H I Ly-alpha (optically thin)
        ],
    )
    def test_exact_analytical_gaussian_aod_recovery(
        self,
        rest_wavelength_a: float,
        f_osc: float,
        log_n_true: float,
        sigma_v_kms: float,
    ) -> None:
        """Recover true N from a synthetic optically thin Gaussian tau(v) within < 0.5%."""
        n_true = 10.0**log_n_true
        coeff = AOD_PREFACTOR_CM2_KMS_A / (f_osc * rest_wavelength_a)
        tau_0 = n_true / (coeff * math.sqrt(2.0 * math.pi) * sigma_v_kms)
        assert tau_0 < 1.0  # optically thin regime

        vel = _linspace(-6.0 * sigma_v_kms, 6.0 * sigma_v_kms, 601)
        flux = [math.exp(-tau_0 * math.exp(-0.5 * (v / sigma_v_kms) ** 2)) for v in vel]
        flux_err = [0.01 for _ in vel]

        res = apparent_optical_depth_column(
            vel,
            flux,
            flux_err,
            rest_wavelength_a=rest_wavelength_a,
            f_osc=f_osc,
        )
        assert isinstance(res, AodColumnResult)
        assert not res.saturated
        assert res.saturated_pixel_count == 0
        assert res.pixel_count == len(vel)

        rel_err = abs(res.column_density_cm2 - n_true) / n_true
        assert rel_err < 0.005  # strictly < 0.5% (in practice < 1e-5)
        assert res.log10_column_density == pytest.approx(log_n_true, abs=1e-4)
        assert res.column_density_err_cm2 is not None and res.column_density_err_cm2 > 0
        assert res.log10_column_density_err is not None
        assert res.log10_column_density_err == pytest.approx(
            res.column_density_err_cm2 / (res.column_density_cm2 * math.log(10.0)),
            rel=1e-12,
        )

    def test_velocity_windowing_and_descending_input(self) -> None:
        rest_lam = 1031.9261
        f_osc = 0.1325
        sigma_v = 20.0
        tau_0 = 0.3
        vel = _linspace(-200.0, 200.0, 401)
        # Put a second absorption component outside [-80, 80] that should be excluded.
        flux = [
            math.exp(
                -tau_0 * math.exp(-0.5 * (v / sigma_v) ** 2)
                - 0.8 * math.exp(-0.5 * ((v - 150.0) / 10.0) ** 2)
            )
            for v in vel
        ]
        flux_err = [0.02 for _ in vel]

        res_asc = apparent_optical_depth_column(
            vel,
            flux,
            flux_err,
            rest_wavelength_a=rest_lam,
            f_osc=f_osc,
            v_min=-80.0,
            v_max=80.0,
        )
        res_desc = apparent_optical_depth_column(
            list(reversed(vel)),
            list(reversed(flux)),
            list(reversed(flux_err)),
            rest_wavelength_a=rest_lam,
            f_osc=f_osc,
            v_min=-80.0,
            v_max=80.0,
        )
        assert res_asc.v_min_kms == pytest.approx(-80.0)
        assert res_asc.v_max_kms == pytest.approx(80.0)
        assert res_desc.column_density_cm2 == pytest.approx(
            res_asc.column_density_cm2, rel=1e-12
        )
        assert res_desc.column_density_err_cm2 == pytest.approx(
            res_asc.column_density_err_cm2, rel=1e-12
        )

        # Verify excluded component at v=+150 km/s did not contaminate the result.
        expected_n = (
            (AOD_PREFACTOR_CM2_KMS_A / (f_osc * rest_lam))
            * tau_0
            * math.sqrt(2.0 * math.pi)
            * sigma_v
        )
        assert abs(res_asc.column_density_cm2 - expected_n) / expected_n < 0.005

    def test_saturation_flagging_and_floor_clamping(self) -> None:
        vel = _linspace(-50.0, 50.0, 101)
        # Core pixels drop to 0.0 and -0.02 (noisy black core).
        flux = [1.0 for _ in vel]
        flux[49] = 5e-4
        flux[50] = 0.0
        flux[51] = -0.02
        flux_err = [0.01 for _ in vel]

        floor = 1e-3
        res = apparent_optical_depth_column(
            vel,
            flux,
            flux_err,
            rest_wavelength_a=1215.6701,
            f_osc=0.4164,
            flux_floor=floor,
        )
        assert res.saturated is True
        assert res.saturated_pixel_count == 3
        expected_tau_max = -math.log(floor)
        assert res.tau_a[49] == pytest.approx(expected_tau_max, rel=1e-12)
        assert res.tau_a[50] == pytest.approx(expected_tau_max, rel=1e-12)
        assert res.tau_a[51] == pytest.approx(expected_tau_max, rel=1e-12)
        assert math.isfinite(res.column_density_cm2)
        assert res.column_density_err_cm2 is not None
        assert math.isfinite(res.column_density_err_cm2)

    def test_aod_error_propagation_exact_and_monte_carlo(self) -> None:
        """Check exact trapezoidal error formula and Monte Carlo agreement."""
        rest_lam = 1548.204
        f_osc = 0.1899
        vel = _linspace(-40.0, 40.0, 81)  # dv = 1.0 km/s
        f_const = 0.7
        sigma_f = 0.02
        flux = [f_const for _ in vel]
        flux_err = [sigma_f for _ in vel]

        res = apparent_optical_depth_column(
            vel, flux, flux_err, rest_wavelength_a=rest_lam, f_osc=f_osc
        )

        # Analytical trapezoidal weights on uniform dv=1.0 grid with n=81:
        # endpoints have w=0.5 (2 of them), interior points have w=1.0 (79 of them).
        coeff = AOD_PREFACTOR_CM2_KMS_A / (f_osc * rest_lam)
        sigma_n_pix = coeff * (sigma_f / f_const)
        expected_sigma_n = sigma_n_pix * math.sqrt(2 * (0.5**2) + 79 * (1.0**2))
        assert res.column_density_err_cm2 == pytest.approx(expected_sigma_n, rel=1e-12)

        # Monte Carlo check with small noise (first-order propagation holds accurately).
        rng = random.Random(42)
        draws: list[float] = []
        for _ in range(400):
            noisy_flux = [f_const + rng.gauss(0.0, sigma_f) for _ in vel]
            draw_res = apparent_optical_depth_column(
                vel, noisy_flux, None, rest_wavelength_a=rest_lam, f_osc=f_osc
            )
            draws.append(draw_res.column_density_cm2)
        mean_n = math.fsum(draws) / len(draws)
        mc_std = math.sqrt(
            math.fsum((x - mean_n) ** 2 for x in draws) / (len(draws) - 1)
        )
        assert mc_std == pytest.approx(expected_sigma_n, rel=0.12)

    def test_non_positive_column_and_serialization(self) -> None:
        vel = [-20.0, -10.0, 0.0, 10.0, 20.0]
        flux = [1.02, 1.01, 1.03, 1.01, 1.02]  # above continuum -> negative N_a
        res = apparent_optical_depth_column(
            vel, flux, None, rest_wavelength_a=1215.6701, f_osc=0.4164
        )
        assert res.column_density_cm2 < 0.0
        assert res.log10_column_density is None
        assert res.log10_column_density_err is None
        assert res.column_density_err_cm2 is None
        assert res.n_a_profile_err is None

        payload = res.to_dict()
        roundtripped = json.loads(json.dumps(payload))
        assert roundtripped["column_density_cm2"] == pytest.approx(
            res.column_density_cm2
        )
        assert roundtripped["log10_column_density"] is None

    def test_aod_validation_errors(self) -> None:
        vel = [-10.0, 0.0, 10.0]
        flux = [1.0, 0.8, 1.0]
        with pytest.raises(ValueError, match="equal length"):
            apparent_optical_depth_column(
                vel, [1.0, 0.8], rest_wavelength_a=1215.67, f_osc=0.4164
            )
        with pytest.raises(ValueError, match="flux_err"):
            apparent_optical_depth_column(
                vel, flux, [0.01, -0.01, 0.01], rest_wavelength_a=1215.67, f_osc=0.4164
            )
        with pytest.raises(ValueError, match="flux_floor"):
            apparent_optical_depth_column(
                vel, flux, rest_wavelength_a=1215.67, f_osc=0.4164, flux_floor=0.0
            )
        with pytest.raises(ValueError, match="v_min"):
            apparent_optical_depth_column(
                vel,
                flux,
                rest_wavelength_a=1215.67,
                f_osc=0.4164,
                v_min=5.0,
                v_max=-5.0,
            )
        with pytest.raises(ValueError, match="At least 2 pixels"):
            apparent_optical_depth_column(
                vel,
                flux,
                rest_wavelength_a=1215.67,
                f_osc=0.4164,
                v_min=100.0,
                v_max=200.0,
            )


class TestRestEquivalentWidth:
    """Tests for rest_equivalent_width_ma."""

    @pytest.mark.parametrize(
        ("depth", "sigma_a", "redshift"),
        [
            (0.4, 0.15, 0.0),
            (0.7, 0.25, 0.5),
            (0.25, 0.08, 2.3),
        ],
    )
    def test_exact_gaussian_ew_recovery_and_redshift_scaling(
        self, depth: float, sigma_a: float, redshift: float
    ) -> None:
        """Recover analytical EW for a Gaussian line and verify (1 + z) scaling."""
        lam0 = 1548.204
        # Build rest-frame line, then shift to observed frame by (1 + z).
        lam_rest = _linspace(lam0 - 8.0 * sigma_a, lam0 + 8.0 * sigma_a, 801)
        flux = [
            1.0 - depth * math.exp(-0.5 * ((lam - lam0) / sigma_a) ** 2)
            for lam in lam_rest
        ]
        flux_err = [0.01 for _ in lam_rest]

        lam_obs = [lam * (1.0 + redshift) for lam in lam_rest]

        res_rest_frame = rest_equivalent_width_ma(
            lam_rest, flux, flux_err, redshift=0.0
        )
        res_redshifted = rest_equivalent_width_ma(
            lam_obs, flux, flux_err, redshift=redshift
        )

        expected_ew_rest_ma = 1000.0 * depth * math.sqrt(2.0 * math.pi) * sigma_a
        assert isinstance(res_redshifted, EquivalentWidthResult)
        assert res_redshifted.ew_rest_ma == pytest.approx(expected_ew_rest_ma, rel=1e-4)
        assert res_redshifted.ew_obs_ma == pytest.approx(
            expected_ew_rest_ma * (1.0 + redshift), rel=1e-4
        )
        # Rest-frame EW, rest-frame error, and S/N are invariant under (1 + z) shift.
        assert res_redshifted.ew_rest_ma == pytest.approx(
            res_rest_frame.ew_rest_ma, rel=1e-12
        )
        assert res_redshifted.ew_rest_err_ma == pytest.approx(
            res_rest_frame.ew_rest_err_ma, rel=1e-12
        )
        assert res_redshifted.significance == pytest.approx(
            res_rest_frame.significance, rel=1e-12
        )

    def test_ew_error_propagation_and_significance(self) -> None:
        lam = _linspace(1214.0, 1217.0, 301)  # dlam = 0.01 A
        flux = [0.9 for _ in lam]  # constant 10% absorption over 3 A -> W_obs = 300 mA
        sigma_f = 0.02
        flux_err = [sigma_f for _ in lam]
        z = 0.25

        res = rest_equivalent_width_ma(lam, flux, flux_err, redshift=z)
        assert res.ew_obs_ma == pytest.approx(300.0, rel=1e-12)
        assert res.ew_rest_ma == pytest.approx(300.0 / 1.25, rel=1e-12)

        # Uniform grid dlam = 0.01 A, n = 301: 2 endpoints (w = 0.005), 299 interior (w = 0.01).
        dlam = 0.01
        expected_err_obs_ma = (
            1000.0
            * sigma_f
            * math.sqrt(2 * (0.5 * dlam) ** 2 + 299 * (dlam**2))
        )
        assert res.ew_obs_err_ma == pytest.approx(expected_err_obs_ma, rel=1e-12)
        assert res.ew_rest_err_ma == pytest.approx(
            expected_err_obs_ma / 1.25, rel=1e-12
        )
        assert res.significance == pytest.approx(
            res.ew_rest_ma / res.ew_rest_err_ma, rel=1e-12
        )

    def test_ew_windowing_descending_and_no_error(self) -> None:
        lam = _linspace(1210.0, 1220.0, 201)
        flux = [
            0.5 if 1214.0 <= x <= 1216.0 else 1.0
            for x in lam
        ]
        res_asc = rest_equivalent_width_ma(
            lam, flux, None, redshift=0.0, lam_min=1214.0, lam_max=1216.0
        )
        res_desc = rest_equivalent_width_ma(
            list(reversed(lam)),
            list(reversed(flux)),
            None,
            redshift=0.0,
            lam_min=1214.0,
            lam_max=1216.0,
        )
        assert res_asc.ew_rest_ma == pytest.approx(1000.0, rel=1e-12)
        assert res_desc.ew_rest_ma == pytest.approx(res_asc.ew_rest_ma, rel=1e-12)
        assert res_asc.ew_rest_err_ma is None
        assert res_asc.significance is None

        # Zero flux_err -> significance is None (avoids division by zero).
        res_zero_err = rest_equivalent_width_ma(
            lam, flux, [0.0 for _ in lam], lam_min=1214.0, lam_max=1216.0
        )
        assert res_zero_err.ew_rest_err_ma == 0.0
        assert res_zero_err.significance is None

        payload = res_asc.to_dict()
        roundtripped = json.loads(json.dumps(payload))
        assert roundtripped["ew_rest_ma"] == pytest.approx(res_asc.ew_rest_ma)

    def test_ew_validation_errors(self) -> None:
        lam = [1215.0, 1216.0, 1217.0]
        flux = [1.0, 0.8, 1.0]
        with pytest.raises(ValueError, match="redshift"):
            rest_equivalent_width_ma(lam, flux, redshift=-1.0)
        with pytest.raises(ValueError, match="lam_min"):
            rest_equivalent_width_ma(lam, flux, lam_min=1217.0, lam_max=1215.0)
        with pytest.raises(ValueError, match="positive"):
            rest_equivalent_width_ma([0.0, 1216.0], [1.0, 0.8])
        with pytest.raises(ValueError, match="equal length"):
            rest_equivalent_width_ma(lam, [1.0, 0.8])
        with pytest.raises(ValueError, match="non-negative"):
            rest_equivalent_width_ma(lam, flux, [0.01, -0.02, 0.01])


class TestEndToEndConsistency:
    """Cross-check Doppler conversion, AOD, and linear-COG EW consistency."""

    def test_optically_thin_aod_matches_linear_curve_of_growth(self) -> None:
        """In the optically thin limit, N_AOD agrees with N_COG from W_r."""
        rest_lam = 1548.204
        f_osc = 0.1899
        z = 0.65
        n_true = 1.0e12  # very optically thin (tau_0 << 0.05)
        sigma_v = 25.0

        coeff = AOD_PREFACTOR_CM2_KMS_A / (f_osc * rest_lam)
        tau_0 = n_true / (coeff * math.sqrt(2.0 * math.pi) * sigma_v)

        vel = _linspace(-150.0, 150.0, 601)
        lam_obs = velocity_to_wavelength_a(vel, rest_lam, redshift=z)
        flux = [math.exp(-tau_0 * math.exp(-0.5 * (v / sigma_v) ** 2)) for v in vel]

        # Recover velocity from observed wavelength and run both AOD and EW.
        vel_from_lam = wavelength_to_velocity_kms(lam_obs, rest_lam, redshift=z)
        aod = apparent_optical_depth_column(
            vel_from_lam, flux, None, rest_wavelength_a=rest_lam, f_osc=f_osc
        )
        ew = rest_equivalent_width_ma(lam_obs, flux, None, redshift=z)

        # Linear curve of growth: N = (m_e * c^2) / (pi * e^2 * f * lam0^2) * W_r(A)
        # Note (m_e * c^2)/(pi * e^2) * 1e8 = AOD_PREFACTOR_CM2_KMS_A * SPEED_OF_LIGHT_KMS
        n_from_ew = (
            (AOD_PREFACTOR_CM2_KMS_A * SPEED_OF_LIGHT_KMS)
            / (f_osc * rest_lam * rest_lam)
            * (ew.ew_rest_ma / 1000.0)
        )
        assert aod.column_density_cm2 == pytest.approx(n_true, rel=1e-4)
        assert n_from_ew == pytest.approx(n_true, rel=0.01)
