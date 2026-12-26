"""Tests for cgs_client.voigt_profiles (pure-Python Voigt/Hjerting physics)."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.voigt_profiles import (
    ANGSTROM_TO_CM,
    C_CM_S,
    C_KMS,
    E_ESU,
    INV_SQRT_PI,
    M_E_G,
    PI_E2_OVER_MEC2,
    SQRT_PI_E2_OVER_MEC,
    VoigtComponent,
    VoigtProfileResult,
    hjerting_h,
    line_center_optical_depth,
    synthesize_voigt_profile,
    voigt_damping_parameter,
    voigt_equivalent_width_angstrom,
    voigt_flux_profile,
    voigt_optical_depth,
)

# Canonical H I Ly-alpha (Morton 2003)
LYA_LAMBDA_A = 1215.6701
LYA_F_OSC = 0.4164
LYA_GAMMA_S = 6.265e8

# Canonical Mg II 2796 (Morton 2003)
MGII_LAMBDA_A = 2796.3543
MGII_F_OSC = 0.6155
MGII_GAMMA_S = 2.625e8


class TestHjertingH:
    """Accuracy, symmetry, normalization, and asymptotic tests for H(a, u)."""

    @pytest.mark.parametrize("u", [0.0, 0.25, 1.0, 2.5, 5.0, 10.0, 25.0])
    def test_exact_gaussian_when_a_is_zero(self, u: float) -> None:
        assert hjerting_h(0.0, u) == pytest.approx(math.exp(-u * u), rel=1e-15, abs=0.0)
        assert hjerting_h(0.0, -u) == pytest.approx(math.exp(-u * u), rel=1e-15, abs=0.0)

    @pytest.mark.parametrize("u", [30.0, 100.0, 1e80, 1e200, -1e200])
    def test_zero_damping_large_u_underflows_cleanly(self, u: float) -> None:
        assert hjerting_h(0.0, u) == 0.0

    @pytest.mark.parametrize(
        "a",
        [0.0, 1e-4, 1e-2, 0.05, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 15.0, 20.0, 25.0],
    )
    def test_line_center_matches_erfcx(self, a: float) -> None:
        expected = math.exp(a * a) * math.erfc(a)
        got = hjerting_h(a, 0.0)
        assert got == pytest.approx(expected, rel=1e-4)

    @pytest.mark.parametrize(
        ("a", "u"),
        [
            (1e-4, 0.5),
            (1e-3, 3.5),
            (0.05, 4.8),
            (0.5, 2.2),
            (1.0, 6.0),
            (3.0, 10.0),
            (10.0, 20.0),
            (0.01, 1e80),
        ],
    )
    def test_even_symmetry(self, a: float, u: float) -> None:
        assert hjerting_h(a, -u) == hjerting_h(a, u)

    @pytest.mark.parametrize("a", [0.0, 0.01, 0.1, 1.0, 5.0])
    def test_integral_normalization_equals_sqrt_pi(self, a: float) -> None:
        # Integrate 2 * int_0^inf H(a, u) du via u = u0 * tan(theta) midpoint rule
        u0 = max(1.0, a)
        n_steps = 4000
        half_pi = 0.5 * math.pi
        dtheta = half_pi / n_steps
        total = 0.0
        for i in range(n_steps):
            th = (i + 0.5) * dtheta
            cos_th = math.cos(th)
            u = u0 * math.tan(th)
            total += hjerting_h(a, u) * (u0 / (cos_th * cos_th))
        integral = 2.0 * dtheta * total
        assert integral == pytest.approx(math.sqrt(math.pi), rel=2e-4)

    @pytest.mark.parametrize(
        ("a", "u"),
        [
            (1e-4, 500.0),
            (0.01, 1000.0),
            (1.0, 2000.0),
            (10.0, 5000.0),
        ],
    )
    def test_lorentzian_wing_asymptote(self, a: float, u: float) -> None:
        expected = a / (math.sqrt(math.pi) * u * u)
        got = hjerting_h(a, u)
        assert got == pytest.approx(expected, rel=1e-3)

    def test_huge_u_overflow_safety(self) -> None:
        a = 0.1
        u = 1.0e100
        got = hjerting_h(a, u)
        expected = a / (math.sqrt(math.pi) * 1.0e200)
        assert math.isfinite(got)
        assert got == pytest.approx(expected, rel=1e-12)

        # Extreme u where a/u^2 underflows float64 cleanly to 0.0 without OverflowError
        got_extreme = hjerting_h(1.0, 1.0e200)
        assert got_extreme == 0.0

    def test_huge_a_overflow_safety(self) -> None:
        a = 1.0e100
        got = hjerting_h(a, 0.0)
        expected = INV_SQRT_PI / a
        assert math.isfinite(got)
        assert got == pytest.approx(expected, rel=1e-12)

        got_diag = hjerting_h(a, a)
        expected_diag = INV_SQRT_PI / (2.0 * a)
        assert got_diag == pytest.approx(expected_diag, rel=1e-12)

    def test_monotonic_decrease_in_abs_u(self) -> None:
        for a in (0.0, 0.01, 0.5, 2.0):
            us = [0.0, 0.5, 1.0, 2.0, 5.0, 10.0, 50.0]
            vals = [hjerting_h(a, u) for u in us]
            for prev, nxt in zip(vals, vals[1:]):
                assert prev >= nxt >= 0.0


class TestOpticalDepthAndFlux:
    """Tests for damping parameter, tau0, optical depth, and flux profiles."""

    def test_damping_parameter_lya_cgs(self) -> None:
        b_kms = 20.0
        a = voigt_damping_parameter(LYA_LAMBDA_A, LYA_GAMMA_S, b_kms)
        expected = (LYA_GAMMA_S * (LYA_LAMBDA_A * ANGSTROM_TO_CM)) / (4.0 * math.pi * (b_kms * 1.0e5))
        assert a == pytest.approx(expected, rel=1e-14)
        # Canonical Ly-alpha at b = 20 km/s has a ~ 3.03e-4
        assert a == pytest.approx(3.0303e-4, rel=1e-3)

    def test_damping_parameter_zero_gamma(self) -> None:
        assert voigt_damping_parameter(LYA_LAMBDA_A, 0.0, 20.0) == 0.0

    def test_line_center_optical_depth_cgs(self) -> None:
        n_cm2 = 1.0e13
        b_kms = 20.0
        tau0 = line_center_optical_depth(n_cm2, LYA_LAMBDA_A, LYA_F_OSC, b_kms)
        expected = SQRT_PI_E2_OVER_MEC * n_cm2 * LYA_F_OSC * (LYA_LAMBDA_A * ANGSTROM_TO_CM) / (b_kms * 1.0e5)
        assert tau0 == pytest.approx(expected, rel=1e-14)
        assert tau0 == pytest.approx(0.37896, rel=1e-4)

    def test_voigt_optical_depth_center_and_symmetry(self) -> None:
        n_cm2 = 1.0e14
        b_kms = 25.0
        tau0 = line_center_optical_depth(n_cm2, LYA_LAMBDA_A, LYA_F_OSC, b_kms)
        a = voigt_damping_parameter(LYA_LAMBDA_A, LYA_GAMMA_S, b_kms)

        tau_center = voigt_optical_depth(0.0, n_cm2, b_kms, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        assert tau_center == pytest.approx(tau0 * hjerting_h(a, 0.0), rel=1e-14)

        for v in (5.0, 25.0, 100.0, 500.0):
            tau_pos = voigt_optical_depth(v, n_cm2, b_kms, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
            # the pixel at the same distance in frequency on the other side
            mirror = -v / (1.0 + 2.0 * v / C_KMS)
            tau_neg = voigt_optical_depth(mirror, n_cm2, b_kms, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
            assert tau_pos == pytest.approx(tau_neg, rel=1e-11)
            assert 0.0 <= tau_pos < tau_center

    def test_flux_profile_bounds_symmetry_and_continuum(self) -> None:
        red = [10.0, 50.0, 500.0]
        # each blue pixel lies as far from the line in frequency as its red one
        grid = [-v / (1.0 + 2.0 * v / C_KMS) for v in reversed(red)] + [0.0] + red
        flux = voigt_flux_profile(grid, 1.0e14, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        assert len(flux) == len(grid)
        assert all(0.0 <= f <= 1.0 for f in flux)
        assert flux == pytest.approx(flux[::-1], rel=1e-11)
        # Deepest absorption at line center, continuum in far wings
        assert flux[3] < flux[2] < flux[1] < flux[0]
        assert flux[0] > 0.999

    def test_flux_profile_empty_grid(self) -> None:
        assert voigt_flux_profile([], 1.0e14, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S) == []

    def test_flux_profile_dla_saturated_core(self) -> None:
        grid = [-2000.0, -500.0, 0.0, 500.0, 2000.0]
        flux = voigt_flux_profile(grid, 10.0**20.3, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        assert flux[2] == 0.0
        # Broad Lorentzian damping wings still absorb significantly at +/- 500 km/s
        assert 0.0 < flux[1] < 0.5
        assert flux[0] > flux[1]


class TestEquivalentWidth:
    """Curve-of-growth verification across thin, flat, and DLA wing regimes."""

    @pytest.mark.parametrize(
        ("lam_a", "f_osc", "gamma_s"),
        [
            (LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S),
            (MGII_LAMBDA_A, MGII_F_OSC, MGII_GAMMA_S),
        ],
    )
    def test_optically_thin_linear_limit(self, lam_a: float, f_osc: float, gamma_s: float) -> None:
        # W_r = (pi e^2 / (m_e c^2)) * N * f * lambda_0^2
        n_cm2 = 1.0e9
        ew_got = voigt_equivalent_width_angstrom(n_cm2, 20.0, lam_a, f_osc, gamma_s)
        lam_cm = lam_a * ANGSTROM_TO_CM
        ew_thin_a = (PI_E2_OVER_MEC2 * n_cm2 * f_osc * lam_cm * lam_cm) / ANGSTROM_TO_CM
        assert ew_got == pytest.approx(ew_thin_a, rel=1e-4)

        # In the thin limit, EW is independent of b
        ew_b50 = voigt_equivalent_width_angstrom(n_cm2, 50.0, lam_a, f_osc, gamma_s)
        assert ew_got == pytest.approx(ew_b50, rel=1e-4)

    def test_dla_square_root_damping_wing_limit(self) -> None:
        # Canonical DLA threshold: N_HI = 10^20.3 cm^-2 -> W_r ~ 10.34 A
        n_dla = 10.0**20.3
        ew_got = voigt_equivalent_width_angstrom(n_dla, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        lam_cm = LYA_LAMBDA_A * ANGSTROM_TO_CM
        ew_dla_a = (
            (lam_cm * lam_cm / C_CM_S)
            * math.sqrt((E_ESU * E_ESU * LYA_F_OSC * LYA_GAMMA_S * n_dla) / (M_E_G * C_CM_S))
            / ANGSTROM_TO_CM
        )
        assert ew_got == pytest.approx(ew_dla_a, rel=2e-3)
        assert ew_got == pytest.approx(10.34, rel=5e-3)

        # Damping wing EW scales as sqrt(N) and is independent of b
        ew_4n = voigt_equivalent_width_angstrom(4.0 * n_dla, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        assert ew_4n == pytest.approx(2.0 * ew_got, rel=1e-3)

        ew_b50 = voigt_equivalent_width_angstrom(n_dla, 50.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        assert ew_b50 == pytest.approx(ew_got, rel=2e-3)

    def test_flat_saturated_regime_depends_on_b(self) -> None:
        # At log N = 15.5 for Ly-alpha, line is on the flat part of the CoG
        n_sat = 10.0**15.5
        ew_b10 = voigt_equivalent_width_angstrom(n_sat, 10.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        ew_b40 = voigt_equivalent_width_angstrom(n_sat, 40.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        assert ew_b40 > 3.0 * ew_b10

    def test_pure_gaussian_ew_gamma_zero(self) -> None:
        n_thin = 1.0e10
        ew_got = voigt_equivalent_width_angstrom(n_thin, 20.0, LYA_LAMBDA_A, LYA_F_OSC, 0.0)
        lam_cm = LYA_LAMBDA_A * ANGSTROM_TO_CM
        ew_thin_a = PI_E2_OVER_MEC2 * n_thin * LYA_F_OSC * lam_cm * lam_cm / ANGSTROM_TO_CM
        assert ew_got == pytest.approx(ew_thin_a, rel=1e-3)

    @pytest.mark.parametrize("gamma_s", [1.0e13, 1.0e16, 1.0e18])
    def test_broad_lorentzian_optically_thin_ew(self, gamma_s: float) -> None:
        # Regression test: large damping parameter a >> 1 in the optically-thin
        # regime must preserve the exact linear curve-of-growth normalization.
        n_cm2 = 1.0e8
        b_kms = 1.0
        lam_a = 1000.0
        f_osc = 1.0
        ew_got = voigt_equivalent_width_angstrom(n_cm2, b_kms, lam_a, f_osc, gamma_s)
        lam_cm = lam_a * ANGSTROM_TO_CM
        ew_thin_a = (PI_E2_OVER_MEC2 * n_cm2 * f_osc * lam_cm * lam_cm) / ANGSTROM_TO_CM
        assert ew_got == pytest.approx(ew_thin_a, rel=1e-4)

    def test_ew_matches_direct_flux_profile_integration(self) -> None:
        n_cm2 = 1.0e14
        b_kms = 20.0
        dv = 0.25
        n_half = 1200  # +/- 300 km/s
        grid = [i * dv for i in range(-n_half, n_half + 1)]
        flux = voigt_flux_profile(grid, n_cm2, b_kms, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        trap_v = dv * (0.5 * ((1.0 - flux[0]) + (1.0 - flux[-1])) + sum(1.0 - f for f in flux[1:-1]))
        ew_trap = (LYA_LAMBDA_A / C_KMS) * trap_v
        ew_quad = voigt_equivalent_width_angstrom(n_cm2, b_kms, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        assert ew_quad == pytest.approx(ew_trap, rel=1e-3)


class TestDataclasses:
    """Tests for VoigtComponent, VoigtProfileResult, and synthesize_voigt_profile."""

    def test_component_is_frozen_and_consistent(self) -> None:
        comp = VoigtComponent(
            n_cm2=1.0e14,
            b_kms=20.0,
            lambda0_angstrom=LYA_LAMBDA_A,
            f_osc=LYA_F_OSC,
            gamma_s=LYA_GAMMA_S,
            v_center_kms=35.0,
        )
        with pytest.raises(FrozenInstanceError):
            comp.b_kms = 10.0  # type: ignore[misc]

        assert comp.damping_a == voigt_damping_parameter(LYA_LAMBDA_A, LYA_GAMMA_S, 20.0)
        assert comp.tau0 == line_center_optical_depth(1.0e14, LYA_LAMBDA_A, LYA_F_OSC, 20.0)
        assert comp.optical_depth(35.0) == voigt_optical_depth(0.0, 1.0e14, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        assert comp.equivalent_width_angstrom() == voigt_equivalent_width_angstrom(
            1.0e14, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S
        )

    def test_synthesize_voigt_profile(self) -> None:
        comp = VoigtComponent(
            n_cm2=1.0e14,
            b_kms=20.0,
            lambda0_angstrom=LYA_LAMBDA_A,
            f_osc=LYA_F_OSC,
            gamma_s=LYA_GAMMA_S,
            v_center_kms=-15.0,
        )
        q = 50.0 / (1.0 + 35.0 / C_KMS)  # the first pixel lies as far from the line in frequency as the last
        grid = ((-15.0 - q) / (1.0 + q / C_KMS), -15.0, 35.0)
        res = synthesize_voigt_profile(grid, comp)
        assert isinstance(res, VoigtProfileResult)
        assert res.vel_kms == grid
        # Minimum flux / maximum tau occurs at v = v_center_kms = -15 km/s
        assert res.tau[1] > res.tau[0]
        assert res.tau[0] == pytest.approx(res.tau[2], rel=1e-11)
        assert res.flux[1] < res.flux[0]
        assert res.flux[0] == pytest.approx(res.flux[2], rel=1e-11)
        assert res.damping_a == comp.damping_a
        assert res.tau0 == comp.tau0
        assert res.equivalent_width_angstrom == comp.equivalent_width_angstrom()

        with pytest.raises(FrozenInstanceError):
            res.tau0 = 0.0  # type: ignore[misc]


class TestInputValidation:
    """Strict validation: reject booleans, non-finite, and out-of-domain inputs."""

    @pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), -float("inf"), "1.0", None])
    def test_hjerting_rejects_bad_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            hjerting_h(bad, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hjerting_h(0.1, bad)  # type: ignore[arg-type]

    def test_hjerting_rejects_negative_a(self) -> None:
        with pytest.raises(ValueError, match="non-negative"):
            hjerting_h(-1e-6, 0.0)

    def test_damping_parameter_validation(self) -> None:
        with pytest.raises(ValueError):
            voigt_damping_parameter(0.0, LYA_GAMMA_S, 20.0)
        with pytest.raises(ValueError):
            voigt_damping_parameter(LYA_LAMBDA_A, -1.0, 20.0)
        with pytest.raises(ValueError):
            voigt_damping_parameter(LYA_LAMBDA_A, LYA_GAMMA_S, 0.0)
        with pytest.raises(ValueError):
            voigt_damping_parameter(True, LYA_GAMMA_S, 20.0)  # type: ignore[arg-type]

    def test_line_center_tau0_validation(self) -> None:
        with pytest.raises(ValueError):
            line_center_optical_depth(0.0, LYA_LAMBDA_A, LYA_F_OSC, 20.0)
        with pytest.raises(ValueError):
            line_center_optical_depth(1e14, -1215.0, LYA_F_OSC, 20.0)
        with pytest.raises(ValueError):
            line_center_optical_depth(1e14, LYA_LAMBDA_A, 0.0, 20.0)
        with pytest.raises(ValueError):
            line_center_optical_depth(1e14, LYA_LAMBDA_A, LYA_F_OSC, -5.0)
        with pytest.raises(ValueError):
            line_center_optical_depth(False, LYA_LAMBDA_A, LYA_F_OSC, 20.0)  # type: ignore[arg-type]

    def test_flux_profile_rejects_bad_grids(self) -> None:
        with pytest.raises(ValueError):
            voigt_flux_profile("0.0", 1e14, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            voigt_flux_profile([0.0, True], 1e14, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        with pytest.raises(ValueError):
            voigt_flux_profile([0.0, float("nan")], 1e14, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)

    def test_component_and_synthesize_validation(self) -> None:
        with pytest.raises(ValueError):
            VoigtComponent(-1.0, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S)
        with pytest.raises(ValueError):
            VoigtComponent(1e14, 20.0, LYA_LAMBDA_A, LYA_F_OSC, -1.0)
        with pytest.raises(ValueError):
            VoigtComponent(1e14, 20.0, LYA_LAMBDA_A, LYA_F_OSC, LYA_GAMMA_S, float("inf"))
        with pytest.raises(ValueError):
            synthesize_voigt_profile([0.0], "not-a-component")  # type: ignore[arg-type]


def test_damping_wing_follows_frequency_as_in_trident() -> None:
    """Flux of a line with log N(H I) = 21.5, b = 20 km/s from Trident 1.4.2; the form H(a, v/b) is off by 0.008."""
    v = [-6000.0, -4000.0, -3000.0, 3000.0, 4000.0, 6000.0]
    trident = [0.8036025, 0.6073229, 0.4095899, 0.3949264, 0.5909429, 0.7890882]
    got = voigt_flux_profile(v, 10**21.5, 20.0, 1215.6701, 0.4164, 6.265e8)
    assert max(abs(a - b) for a, b in zip(got, trident)) < 1e-5
    one = voigt_optical_depth(4000.0, 10**21.5, 20.0, 1215.6701, 0.4164, 6.265e8)
    assert abs(math.exp(-one) - trident[4]) < 1e-5


def test_a_moving_component_is_wider_by_its_doppler_shift() -> None:
    """C IV 1548 at +500 km/s, log N = 14, b = 10 km/s, integrated in frequency with scipy's wofz; H(a, (v - v0)/b) is off by 0.002."""
    v = [480.0, 485.0, 490.0, 495.0, 500.0, 505.0, 510.0, 515.0, 520.0]
    want = [0.9212708, 0.6263522, 0.1969256, 0.0323735, 0.0122688, 0.0323717, 0.1968831, 0.626221, 0.9211907]
    got = synthesize_voigt_profile(v, VoigtComponent(1e14, 10.0, 1548.204, 0.1899, 2.643e8, 500.0)).flux
    assert max(abs(a - b) for a, b in zip(got, want)) < 1e-5
