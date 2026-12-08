"""Unit tests for cgs_client.galaxy_cosmic_grb_afterglow."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_cosmic_grb_afterglow import (
    C_CM_S,
    D28_CM,
    DAY_S,
    E52_ERG,
    AfterglowSpectrumSnapshot,
    BlastWaveState,
    ClosureRelation,
    JetBreakSummary,
    afterglow_closure_indices,
    afterglow_flux_density_mjy,
    afterglow_spectrum_snapshot,
    beaming_corrected_energy_erg,
    blastwave_lorentz_factor,
    blastwave_radius_cm,
    blastwave_state,
    jet_break_summary,
    jet_break_time_days,
    synchrotron_nu_c_hz,
    synchrotron_nu_m_hz,
    synchrotron_peak_flux_mjy,
)


class TestBlandfordMcKeeHydrodynamics:
    """Tests for Blandford-McKee self-similar shock radius and Lorentz factor."""

    def test_ism_fiducial_values(self) -> None:
        r_cm = blastwave_radius_cm(E52_ERG, 1.0, 1.0, medium="ism", redshift=0.0)
        gamma = blastwave_lorentz_factor(E52_ERG, 1.0, 1.0, medium="ism", redshift=0.0)
        assert r_cm == pytest.approx(3.907e17, rel=2e-3)
        assert gamma == pytest.approx(6.141, rel=2e-3)

    def test_wind_fiducial_values(self) -> None:
        r_cm = blastwave_radius_cm(E52_ERG, 1.0, 1.0, medium="wind", redshift=0.0)
        gamma = blastwave_lorentz_factor(E52_ERG, 1.0, 1.0, medium="wind", redshift=0.0)
        assert r_cm == pytest.approx(2.032e17, rel=2e-3)
        assert gamma == pytest.approx(4.428, rel=2e-3)

    @pytest.mark.parametrize("medium", ["ism", "wind"])
    @pytest.mark.parametrize("redshift", [0.0, 1.0, 3.5])
    def test_observer_time_relation_identity(self, medium: str, redshift: float) -> None:
        t_obs_days = 0.75
        r_cm = blastwave_radius_cm(
            3.0 * E52_ERG,
            t_obs_days,
            0.4,
            medium=medium,  # type: ignore[arg-type]
            redshift=redshift,
        )
        gamma = blastwave_lorentz_factor(
            3.0 * E52_ERG,
            t_obs_days,
            0.4,
            medium=medium,  # type: ignore[arg-type]
            redshift=redshift,
        )
        t_src_expected = (t_obs_days * DAY_S) / (1.0 + redshift)
        t_src_from_hydro = r_cm / (4.0 * C_CM_S * gamma * gamma)
        assert t_src_from_hydro == pytest.approx(t_src_expected, rel=1e-12)

    def test_ism_scaling_exponents(self) -> None:
        r0 = blastwave_radius_cm(E52_ERG, 1.0, 1.0, medium="ism")
        g0 = blastwave_lorentz_factor(E52_ERG, 1.0, 1.0, medium="ism")

        # Energy scaling: R ~ E^(1/4), Gamma ~ E^(1/8)
        assert blastwave_radius_cm(16.0 * E52_ERG, 1.0, 1.0, medium="ism") == pytest.approx(2.0 * r0, rel=1e-12)
        assert blastwave_lorentz_factor(256.0 * E52_ERG, 1.0, 1.0, medium="ism") == pytest.approx(2.0 * g0, rel=1e-12)

        # Density scaling: R ~ n^(-1/4), Gamma ~ n^(-1/8)
        assert blastwave_radius_cm(E52_ERG, 1.0, 16.0, medium="ism") == pytest.approx(0.5 * r0, rel=1e-12)
        assert blastwave_lorentz_factor(E52_ERG, 1.0, 256.0, medium="ism") == pytest.approx(0.5 * g0, rel=1e-12)

        # Time scaling: R ~ t^(1/4), Gamma ~ t^(-3/8)
        assert blastwave_radius_cm(E52_ERG, 16.0, 1.0, medium="ism") == pytest.approx(2.0 * r0, rel=1e-12)
        assert blastwave_lorentz_factor(E52_ERG, 256.0, 1.0, medium="ism") == pytest.approx(g0 / 8.0, rel=1e-12)

    def test_wind_scaling_exponents(self) -> None:
        r0 = blastwave_radius_cm(E52_ERG, 1.0, 1.0, medium="wind")
        g0 = blastwave_lorentz_factor(E52_ERG, 1.0, 1.0, medium="wind")

        # Energy scaling: R ~ E^(1/2), Gamma ~ E^(1/4)
        assert blastwave_radius_cm(4.0 * E52_ERG, 1.0, 1.0, medium="wind") == pytest.approx(2.0 * r0, rel=1e-12)
        assert blastwave_lorentz_factor(16.0 * E52_ERG, 1.0, 1.0, medium="wind") == pytest.approx(2.0 * g0, rel=1e-12)

        # Wind parameter scaling: R ~ A_*^(-1/2), Gamma ~ A_*^(-1/4)
        assert blastwave_radius_cm(E52_ERG, 1.0, 4.0, medium="wind") == pytest.approx(0.5 * r0, rel=1e-12)
        assert blastwave_lorentz_factor(E52_ERG, 1.0, 16.0, medium="wind") == pytest.approx(0.5 * g0, rel=1e-12)

        # Time scaling: R ~ t^(1/2), Gamma ~ t^(-1/4)
        assert blastwave_radius_cm(E52_ERG, 4.0, 1.0, medium="wind") == pytest.approx(2.0 * r0, rel=1e-12)
        assert blastwave_lorentz_factor(E52_ERG, 16.0, 1.0, medium="wind") == pytest.approx(0.5 * g0, rel=1e-12)

    def test_blastwave_state_dataclass_and_magnetic_field(self) -> None:
        st = blastwave_state(E52_ERG, 1.0, 1.0, eps_b=0.01, medium="ism", redshift=1.0)
        assert isinstance(st, BlastWaveState)
        assert st.t_src_s == pytest.approx(0.5 * DAY_S, rel=1e-12)
        assert st.ambient_number_density_cm3 == pytest.approx(1.0, rel=1e-12)
        assert st.magnetic_field_gauss > 0.0
        with pytest.raises(FrozenInstanceError):
            st.lorentz_factor = 10.0  # type: ignore[misc]


class TestSynchrotronCharacteristicQuantities:
    """Tests for nu_m, nu_c, and F_{nu,max} in ISM and wind media."""

    def test_spn98_ism_benchmarks(self) -> None:
        # Sari, Piran & Narayan (1998) Eq. (11) fiducial benchmarks at E52=1, n0=1, t_d=1, z=0, d28=1
        nu_m = synchrotron_nu_m_hz(E52_ERG, 1.0, 0.1, 0.01, p=2.5, medium="ism", redshift=0.0)
        nu_c = synchrotron_nu_c_hz(E52_ERG, 1.0, 1.0, 0.01, medium="ism", redshift=0.0)
        f_max = synchrotron_peak_flux_mjy(E52_ERG, 1.0, 0.01, D28_CM, t_obs_days=1.0, medium="ism", redshift=0.0)

        # SPN98: nu_m ~ 5.7e14 * eps_e^2 * eps_B^(1/2) -> 5.7e11 Hz (p=2.5)
        assert nu_m == pytest.approx(5.798e11, rel=2e-3)
        # SPN98: nu_c ~ 2.7e12 * eps_B^(-3/2) -> 2.7e15 Hz
        assert nu_c == pytest.approx(2.687e15, rel=2e-3)
        # SPN98: F_max ~ 110 * eps_B^(1/2) -> 11.0 mJy
        assert f_max == pytest.approx(11.019, rel=2e-3)

    @pytest.mark.parametrize("medium", ["ism", "wind"])
    def test_nu_m_independent_of_density(self, medium: str) -> None:
        nu_low = synchrotron_nu_m_hz(
            E52_ERG,
            1.0,
            0.1,
            0.01,
            p=2.4,
            medium=medium,  # type: ignore[arg-type]
            density_param=0.01,
        )
        nu_high = synchrotron_nu_m_hz(
            E52_ERG,
            1.0,
            0.1,
            0.01,
            p=2.4,
            medium=medium,  # type: ignore[arg-type]
            density_param=100.0,
        )
        assert nu_low == pytest.approx(nu_high, rel=1e-12)

    @pytest.mark.parametrize("medium", ["ism", "wind"])
    def test_nu_m_temporal_and_microphysical_scalings(self, medium: str) -> None:
        nu0 = synchrotron_nu_m_hz(
            E52_ERG,
            1.0,
            0.1,
            0.01,
            p=2.5,
            medium=medium,  # type: ignore[arg-type]
        )
        # nu_m ~ t^(-3/2)
        nu_t = synchrotron_nu_m_hz(
            E52_ERG,
            4.0,
            0.1,
            0.01,
            p=2.5,
            medium=medium,  # type: ignore[arg-type]
        )
        assert nu_t == pytest.approx(nu0 / 8.0, rel=1e-12)
        # nu_m ~ eps_e^2 * eps_B^(1/2) * E^(1/2)
        nu_scaled = synchrotron_nu_m_hz(
            4.0 * E52_ERG,
            1.0,
            0.2,
            0.04,
            p=2.5,
            medium=medium,  # type: ignore[arg-type]
        )
        assert nu_scaled == pytest.approx(nu0 * 2.0 * 4.0 * 2.0, rel=1e-12)

    def test_nu_c_opposite_time_evolution_ism_vs_wind(self) -> None:
        # ISM: nu_c ~ t^(-1/2) (decreases with time)
        nu_c_ism_1 = synchrotron_nu_c_hz(E52_ERG, 1.0, 1.0, 0.01, medium="ism")
        nu_c_ism_4 = synchrotron_nu_c_hz(E52_ERG, 4.0, 1.0, 0.01, medium="ism")
        assert nu_c_ism_4 == pytest.approx(0.5 * nu_c_ism_1, rel=1e-12)

        # Wind: nu_c ~ t^(+1/2) (increases with time)
        nu_c_wind_1 = synchrotron_nu_c_hz(E52_ERG, 1.0, 1.0, 0.01, medium="wind")
        nu_c_wind_4 = synchrotron_nu_c_hz(E52_ERG, 4.0, 1.0, 0.01, medium="wind")
        assert nu_c_wind_4 == pytest.approx(2.0 * nu_c_wind_1, rel=1e-12)

    def test_nu_c_compton_y_suppression(self) -> None:
        nu_c_no_ic = synchrotron_nu_c_hz(E52_ERG, 1.0, 1.0, 0.01, medium="ism", compton_y=0.0)
        nu_c_y3 = synchrotron_nu_c_hz(E52_ERG, 1.0, 1.0, 0.01, medium="ism", compton_y=3.0)
        assert nu_c_y3 == pytest.approx(nu_c_no_ic / 16.0, rel=1e-12)

    def test_peak_flux_ism_constant_vs_wind_decay(self) -> None:
        # ISM: F_{nu,max} is independent of t_obs
        f_ism_1 = synchrotron_peak_flux_mjy(E52_ERG, 1.0, 0.01, D28_CM, t_obs_days=0.1, medium="ism")
        f_ism_10 = synchrotron_peak_flux_mjy(E52_ERG, 1.0, 0.01, D28_CM, t_obs_days=10.0, medium="ism")
        assert f_ism_1 == pytest.approx(f_ism_10, rel=1e-12)

        # Wind: F_{nu,max} ~ t^(-1/2)
        f_wind_1 = synchrotron_peak_flux_mjy(E52_ERG, 1.0, 0.01, D28_CM, t_obs_days=1.0, medium="wind")
        f_wind_4 = synchrotron_peak_flux_mjy(E52_ERG, 1.0, 0.01, D28_CM, t_obs_days=4.0, medium="wind")
        assert f_wind_4 == pytest.approx(0.5 * f_wind_1, rel=1e-12)

    def test_peak_flux_inverse_square_distance(self) -> None:
        f1 = synchrotron_peak_flux_mjy(E52_ERG, 1.0, 0.01, D28_CM, medium="ism")
        f2 = synchrotron_peak_flux_mjy(E52_ERG, 1.0, 0.01, 2.0 * D28_CM, medium="ism")
        assert f2 == pytest.approx(0.25 * f1, rel=1e-12)


class TestBrokenPowerLawSpectrum:
    """Tests for SPN98 fast-cooling and slow-cooling broken power-law spectra."""

    def test_slow_cooling_continuity_and_slopes(self) -> None:
        nu_m = 1.0e12
        nu_c = 1.0e15
        f_max = 10.0
        p = 2.4
        eps = 1.0e-7

        # Continuity at nu_m
        f_left_m = afterglow_flux_density_mjy(nu_m * (1.0 - eps), nu_m, nu_c, f_max, p=p)
        f_at_m = afterglow_flux_density_mjy(nu_m, nu_m, nu_c, f_max, p=p)
        f_right_m = afterglow_flux_density_mjy(nu_m * (1.0 + eps), nu_m, nu_c, f_max, p=p)
        assert f_at_m == pytest.approx(f_max, rel=1e-12)
        assert f_left_m == pytest.approx(f_at_m, rel=1e-6)
        assert f_right_m == pytest.approx(f_at_m, rel=1e-6)

        # Continuity at nu_c
        f_left_c = afterglow_flux_density_mjy(nu_c * (1.0 - eps), nu_m, nu_c, f_max, p=p)
        f_at_c = afterglow_flux_density_mjy(nu_c, nu_m, nu_c, f_max, p=p)
        f_right_c = afterglow_flux_density_mjy(nu_c * (1.0 + eps), nu_m, nu_c, f_max, p=p)
        assert f_left_c == pytest.approx(f_at_c, rel=1e-6)
        assert f_right_c == pytest.approx(f_at_c, rel=1e-6)

        # Exact power-law slopes in each segment
        slope_low = math.log(
            afterglow_flux_density_mjy(1.0e10, nu_m, nu_c, f_max, p=p)
            / afterglow_flux_density_mjy(1.0e9, nu_m, nu_c, f_max, p=p)
        ) / math.log(10.0)
        slope_mid = math.log(
            afterglow_flux_density_mjy(1.0e14, nu_m, nu_c, f_max, p=p)
            / afterglow_flux_density_mjy(1.0e13, nu_m, nu_c, f_max, p=p)
        ) / math.log(10.0)
        slope_high = math.log(
            afterglow_flux_density_mjy(1.0e17, nu_m, nu_c, f_max, p=p)
            / afterglow_flux_density_mjy(1.0e16, nu_m, nu_c, f_max, p=p)
        ) / math.log(10.0)

        assert slope_low == pytest.approx(1.0 / 3.0, rel=1e-12)
        assert slope_mid == pytest.approx(-0.5 * (p - 1.0), rel=1e-12)
        assert slope_high == pytest.approx(-0.5 * p, rel=1e-12)

    def test_fast_cooling_continuity_and_slopes(self) -> None:
        nu_c = 1.0e12
        nu_m = 1.0e15
        f_max = 25.0
        p = 2.6
        eps = 1.0e-7

        # Continuity at nu_c
        f_left_c = afterglow_flux_density_mjy(nu_c * (1.0 - eps), nu_m, nu_c, f_max, p=p)
        f_at_c = afterglow_flux_density_mjy(nu_c, nu_m, nu_c, f_max, p=p)
        f_right_c = afterglow_flux_density_mjy(nu_c * (1.0 + eps), nu_m, nu_c, f_max, p=p)
        assert f_at_c == pytest.approx(f_max, rel=1e-12)
        assert f_left_c == pytest.approx(f_at_c, rel=1e-6)
        assert f_right_c == pytest.approx(f_at_c, rel=1e-6)

        # Continuity at nu_m
        f_left_m = afterglow_flux_density_mjy(nu_m * (1.0 - eps), nu_m, nu_c, f_max, p=p)
        f_at_m = afterglow_flux_density_mjy(nu_m, nu_m, nu_c, f_max, p=p)
        f_right_m = afterglow_flux_density_mjy(nu_m * (1.0 + eps), nu_m, nu_c, f_max, p=p)
        assert f_left_m == pytest.approx(f_at_m, rel=1e-6)
        assert f_right_m == pytest.approx(f_at_m, rel=1e-6)

        # Exact power-law slopes in each segment
        slope_low = math.log(
            afterglow_flux_density_mjy(1.0e10, nu_m, nu_c, f_max, p=p)
            / afterglow_flux_density_mjy(1.0e9, nu_m, nu_c, f_max, p=p)
        ) / math.log(10.0)
        slope_mid = math.log(
            afterglow_flux_density_mjy(1.0e14, nu_m, nu_c, f_max, p=p)
            / afterglow_flux_density_mjy(1.0e13, nu_m, nu_c, f_max, p=p)
        ) / math.log(10.0)
        slope_high = math.log(
            afterglow_flux_density_mjy(1.0e17, nu_m, nu_c, f_max, p=p)
            / afterglow_flux_density_mjy(1.0e16, nu_m, nu_c, f_max, p=p)
        ) / math.log(10.0)

        assert slope_low == pytest.approx(1.0 / 3.0, rel=1e-12)
        assert slope_mid == pytest.approx(-0.5, rel=1e-12)
        assert slope_high == pytest.approx(-0.5 * p, rel=1e-12)

    def test_fast_to_slow_cooling_transition_continuity(self) -> None:
        nu_break = 1.0e14
        f_max = 5.0
        p = 2.3
        for nu in (1.0e11, 1.0e14, 1.0e17):
            f_fast = afterglow_flux_density_mjy(nu, nu_break * (1.0 + 1e-8), nu_break, f_max, p=p)
            f_eq = afterglow_flux_density_mjy(nu, nu_break, nu_break, f_max, p=p)
            f_slow = afterglow_flux_density_mjy(nu, nu_break * (1.0 - 1e-8), nu_break, f_max, p=p)
            assert f_fast == pytest.approx(f_eq, rel=1e-6)
            assert f_slow == pytest.approx(f_eq, rel=1e-6)

    def test_spectrum_snapshot_fast_and_slow_classification(self) -> None:
        # Early time in ISM with high eps_e -> fast cooling (nu_c < nu_m)
        snap_fast = afterglow_spectrum_snapshot(
            E52_ERG,
            1.0e-3,
            1.0,
            0.3,
            0.1,
            D28_CM,
            p=2.4,
            medium="ism",
        )
        assert isinstance(snap_fast, AfterglowSpectrumSnapshot)
        assert snap_fast.cooling_regime == "fast"
        assert snap_fast.nu_c_hz < snap_fast.nu_m_hz

        # Late time in ISM with moderate eps_b -> slow cooling (nu_m <= nu_c)
        snap_slow = afterglow_spectrum_snapshot(
            E52_ERG,
            5.0,
            1.0,
            0.1,
            0.01,
            D28_CM,
            p=2.4,
            medium="ism",
        )
        assert snap_slow.cooling_regime == "slow"
        assert snap_slow.nu_m_hz <= snap_slow.nu_c_hz


class TestClosureRelations:
    """Tests for analytical closure relations and numerical light-curve consistency."""

    @pytest.mark.parametrize("medium", ["ism", "wind"])
    @pytest.mark.parametrize("cooling", ["slow", "fast"])
    @pytest.mark.parametrize("segment", ["below_peak", "between_breaks", "above_breaks"])
    def test_pre_jet_break_closure_matches_numerical_derivatives(
        self,
        medium: str,
        cooling: str,
        segment: str,
    ) -> None:
        p = 2.4
        # Pick parameters cleanly deep inside slow or fast cooling
        if cooling == "slow":
            t0, eps_e, eps_b = 5.0, 0.05, 0.005
        else:
            t0, eps_e, eps_b = 1.0e-4, 0.3, 0.1

        snap0 = afterglow_spectrum_snapshot(
            E52_ERG,
            t0,
            1.0,
            eps_e,
            eps_b,
            D28_CM,
            p=p,
            medium=medium,  # type: ignore[arg-type]
        )
        assert snap0.cooling_regime == cooling

        nu_lo = min(snap0.nu_m_hz, snap0.nu_c_hz)
        nu_hi = max(snap0.nu_m_hz, snap0.nu_c_hz)
        if segment == "below_peak":
            nu0 = 1.0e-2 * nu_lo
        elif segment == "between_breaks":
            nu0 = math.sqrt(nu_lo * nu_hi)
        else:
            nu0 = 1.0e2 * nu_hi

        # Perturb time and frequency slightly to extract -d ln F / d ln t and -d ln F / d ln nu
        dt_factor = 1.001
        dnu_factor = 1.001
        snap1 = afterglow_spectrum_snapshot(
            E52_ERG,
            t0 * dt_factor,
            1.0,
            eps_e,
            eps_b,
            D28_CM,
            p=p,
            medium=medium,  # type: ignore[arg-type]
        )

        f0 = afterglow_flux_density_mjy(nu0, snap0.nu_m_hz, snap0.nu_c_hz, snap0.f_nu_max_mjy, p=p)
        f_t = afterglow_flux_density_mjy(nu0, snap1.nu_m_hz, snap1.nu_c_hz, snap1.f_nu_max_mjy, p=p)
        f_nu = afterglow_flux_density_mjy(nu0 * dnu_factor, snap0.nu_m_hz, snap0.nu_c_hz, snap0.f_nu_max_mjy, p=p)

        alpha_num = -math.log(f_t / f0) / math.log(dt_factor)
        beta_num = -math.log(f_nu / f0) / math.log(dnu_factor)

        rel = afterglow_closure_indices(
            p,
            medium=medium,  # type: ignore[arg-type]
            cooling=cooling,  # type: ignore[arg-type]
            segment=segment,  # type: ignore[arg-type]
            post_jet_break=False,
        )
        assert isinstance(rel, ClosureRelation)
        assert alpha_num == pytest.approx(rel.alpha, abs=1e-9)
        assert beta_num == pytest.approx(rel.beta, abs=1e-9)

    @pytest.mark.parametrize("medium", ["ism", "wind"])
    def test_post_jet_break_closure_relations(self, medium: str) -> None:
        p = 2.5
        # Post-jet-break SPH99 sideways expansion is medium-independent
        slow_mid = afterglow_closure_indices(
            p,
            medium=medium,  # type: ignore[arg-type]
            cooling="slow",
            segment="between_breaks",
            post_jet_break=True,
        )
        assert slow_mid.alpha == pytest.approx(p, rel=1e-12)
        assert slow_mid.beta == pytest.approx(0.5 * (p - 1.0), rel=1e-12)

        slow_high = afterglow_closure_indices(
            p,
            medium=medium,  # type: ignore[arg-type]
            cooling="slow",
            segment="above_breaks",
            post_jet_break=True,
        )
        assert slow_high.alpha == pytest.approx(p, rel=1e-12)
        assert slow_high.beta == pytest.approx(0.5 * p, rel=1e-12)

        slow_low = afterglow_closure_indices(
            p,
            medium=medium,  # type: ignore[arg-type]
            cooling="slow",
            segment="below_peak",
            post_jet_break=True,
        )
        assert slow_low.alpha == pytest.approx(1.0 / 3.0, rel=1e-12)
        assert slow_low.beta == pytest.approx(-1.0 / 3.0, rel=1e-12)

        fast_mid = afterglow_closure_indices(
            p,
            medium=medium,  # type: ignore[arg-type]
            cooling="fast",
            segment="between_breaks",
            post_jet_break=True,
        )
        assert fast_mid.alpha == pytest.approx(1.0, rel=1e-12)
        assert fast_mid.beta == pytest.approx(0.5, rel=1e-12)


class TestJetBreakAndBeaming:
    """Tests for jet break time and beaming-corrected kinetic energy."""

    @pytest.mark.parametrize("medium", ["ism", "wind"])
    @pytest.mark.parametrize("redshift", [0.0, 1.5])
    def test_jet_break_satisfies_gamma_equals_inv_theta(self, medium: str, redshift: float) -> None:
        theta_j = 0.08
        t_j = jet_break_time_days(
            5.0 * E52_ERG,
            0.5,
            theta_j,
            medium=medium,  # type: ignore[arg-type]
            redshift=redshift,
        )
        gamma_at_tj = blastwave_lorentz_factor(
            5.0 * E52_ERG,
            t_j,
            0.5,
            medium=medium,  # type: ignore[arg-type]
            redshift=redshift,
        )
        assert gamma_at_tj == pytest.approx(1.0 / theta_j, rel=1e-12)

    def test_jet_break_scaling_laws(self) -> None:
        # ISM: t_j ~ (1+z) * (E / n)^(1/3) * theta^(8/3)
        tj0 = jet_break_time_days(E52_ERG, 1.0, 0.1, medium="ism", redshift=0.0)
        assert jet_break_time_days(8.0 * E52_ERG, 1.0, 0.1, medium="ism") == pytest.approx(2.0 * tj0, rel=1e-12)
        assert jet_break_time_days(E52_ERG, 8.0, 0.1, medium="ism") == pytest.approx(0.5 * tj0, rel=1e-12)
        assert jet_break_time_days(E52_ERG, 1.0, 0.2, medium="ism") == pytest.approx(
            tj0 * math.pow(2.0, 8.0 / 3.0),
            rel=1e-12,
        )
        assert jet_break_time_days(E52_ERG, 1.0, 0.1, medium="ism", redshift=1.0) == pytest.approx(2.0 * tj0, rel=1e-12)

        # Wind: t_j ~ (1+z) * (E / A_*) * theta^4
        tjw0 = jet_break_time_days(E52_ERG, 1.0, 0.1, medium="wind", redshift=0.0)
        assert jet_break_time_days(2.0 * E52_ERG, 1.0, 0.1, medium="wind") == pytest.approx(2.0 * tjw0, rel=1e-12)
        assert jet_break_time_days(E52_ERG, 2.0, 0.1, medium="wind") == pytest.approx(0.5 * tjw0, rel=1e-12)
        assert jet_break_time_days(E52_ERG, 1.0, 0.2, medium="wind") == pytest.approx(16.0 * tjw0, rel=1e-12)

    def test_beaming_corrected_energy_limits_and_precision(self) -> None:
        # Hemisphere (isotropic bipolar jet): theta_j = pi/2 -> E_true = E_iso
        assert beaming_corrected_energy_erg(E52_ERG, 0.5 * math.pi) == pytest.approx(E52_ERG, rel=1e-12)

        # Small-angle limit: E_true ~ (1/2) theta_j^2 E_iso (no catastrophic cancellation at 1e-6 rad)
        theta_small = 1.0e-6
        e_true = beaming_corrected_energy_erg(E52_ERG, theta_small)
        assert e_true == pytest.approx(0.5 * theta_small * theta_small * E52_ERG, rel=1e-10)

    def test_jet_break_summary_consistency(self) -> None:
        summary = jet_break_summary(E52_ERG, 1.0, 0.1, medium="ism", redshift=0.5)
        assert isinstance(summary, JetBreakSummary)
        assert summary.e_true_erg == pytest.approx(beaming_corrected_energy_erg(E52_ERG, 0.1), rel=1e-12)
        assert summary.jet_break_time_days == pytest.approx(
            jet_break_time_days(E52_ERG, 1.0, 0.1, medium="ism", redshift=0.5),
            rel=1e-12,
        )
        assert summary.beaming_factor == pytest.approx(1.0 - math.cos(0.1), rel=1e-12)


class TestInputValidation:
    """Tests for strict finite-value and physical-bound input validation."""

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, -math.inf])
    def test_rejects_invalid_positive_parameters(self, bad_val: float) -> None:
        with pytest.raises(ValueError):
            blastwave_radius_cm(bad_val, 1.0, 1.0)
        with pytest.raises(ValueError):
            blastwave_lorentz_factor(E52_ERG, bad_val, 1.0)
        with pytest.raises(ValueError):
            blastwave_lorentz_factor(E52_ERG, 1.0, bad_val)
        with pytest.raises(ValueError):
            synchrotron_peak_flux_mjy(E52_ERG, 1.0, 0.01, bad_val)
        with pytest.raises(ValueError):
            afterglow_flux_density_mjy(bad_val, 1.0e12, 1.0e15, 10.0)

    @pytest.mark.parametrize("bad_p", [2.0, 1.5, 0.0, -2.5, math.nan, math.inf])
    def test_rejects_invalid_electron_index_p(self, bad_p: float) -> None:
        with pytest.raises(ValueError):
            synchrotron_nu_m_hz(E52_ERG, 1.0, 0.1, 0.01, p=bad_p)
        with pytest.raises(ValueError):
            afterglow_flux_density_mjy(1.0e14, 1.0e12, 1.0e15, 10.0, p=bad_p)
        with pytest.raises(ValueError):
            afterglow_closure_indices(bad_p)

    @pytest.mark.parametrize("bad_frac", [0.0, -0.1, 1.01, math.nan, math.inf])
    def test_rejects_invalid_microphysical_fractions(self, bad_frac: float) -> None:
        with pytest.raises(ValueError):
            synchrotron_nu_m_hz(E52_ERG, 1.0, bad_frac, 0.01)
        with pytest.raises(ValueError):
            synchrotron_nu_c_hz(E52_ERG, 1.0, 1.0, bad_frac)

    @pytest.mark.parametrize("bad_theta", [0.0, -0.1, 0.5 * math.pi + 1e-6, math.nan, math.inf])
    def test_rejects_invalid_theta_j(self, bad_theta: float) -> None:
        with pytest.raises(ValueError):
            jet_break_time_days(E52_ERG, 1.0, bad_theta)
        with pytest.raises(ValueError):
            beaming_corrected_energy_erg(E52_ERG, bad_theta)

    def test_rejects_negative_redshift_and_compton_y(self) -> None:
        with pytest.raises(ValueError):
            blastwave_lorentz_factor(E52_ERG, 1.0, 1.0, redshift=-0.01)
        with pytest.raises(ValueError):
            synchrotron_nu_c_hz(E52_ERG, 1.0, 1.0, 0.01, compton_y=-0.5)

    def test_rejects_invalid_enum_literals_and_booleans(self) -> None:
        with pytest.raises(ValueError):
            blastwave_radius_cm(E52_ERG, 1.0, 1.0, medium="cloud")  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            afterglow_closure_indices(2.5, cooling="warm")  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            afterglow_closure_indices(2.5, segment="peak")  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            afterglow_closure_indices(2.5, post_jet_break="yes")  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            beaming_corrected_energy_erg(True, 0.1)  # type: ignore[arg-type]
