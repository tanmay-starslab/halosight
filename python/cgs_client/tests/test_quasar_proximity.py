"""Unit tests for pure-Python quasar proximity-zone and IGM ionization physics."""

from __future__ import annotations

import math

import pytest

from cgs_client import quasar_proximity as qp


class _FakeNumpyBool:
    """Minimal stand-in for numpy.bool_ to verify bool-like rejection without numpy."""


_FakeNumpyBool.__name__ = "bool_"


class TestQuasarLocalGammaHI:
    def test_exact_formula_and_realistic_benchmark(self) -> None:
        l_912 = 1.0e31  # erg s^-1 Hz^-1
        d_mpc = 5.0
        alpha_uv = 1.7

        r_cm = d_mpc * qp.MPC_CM
        expected = (l_912 * qp.LYMAN_LIMIT_CROSS_SECTION_CM2) / (
            4.0 * math.pi * r_cm * r_cm * qp.H_ERG_S * (alpha_uv + 3.0)
        )
        got = qp.quasar_local_gamma_hi_s(l_912, d_mpc, alpha_uv=alpha_uv)
        assert got == pytest.approx(expected, rel=1e-14)
        # Typical luminous z ~ 6 quasar at 5 pMpc: ~7e-13 s^-1
        assert 5.0e-13 < got < 1.0e-12

    def test_linear_luminosity_scaling(self) -> None:
        g1 = qp.quasar_local_gamma_hi_s(1.0e30, 3.0)
        g2 = qp.quasar_local_gamma_hi_s(4.5e30, 3.0)
        assert g2 / g1 == pytest.approx(4.5, rel=1e-14)

    def test_exact_inverse_square_geometric_dilution(self) -> None:
        g_r = qp.quasar_local_gamma_hi_s(2.0e31, 2.0)
        g_2r = qp.quasar_local_gamma_hi_s(2.0e31, 4.0)
        g_half_r = qp.quasar_local_gamma_hi_s(2.0e31, 1.0)
        assert g_2r / g_r == pytest.approx(0.25, rel=1e-14)
        assert g_half_r / g_r == pytest.approx(4.0, rel=1e-14)

    def test_spectral_slope_scaling(self) -> None:
        g_a1 = qp.quasar_local_gamma_hi_s(1.0e31, 5.0, alpha_uv=1.0)
        g_a2 = qp.quasar_local_gamma_hi_s(1.0e31, 5.0, alpha_uv=2.0)
        # Ratio should equal (alpha2 + 3) / (alpha1 + 3) = 5 / 4
        assert g_a1 / g_a2 == pytest.approx(5.0 / 4.0, rel=1e-14)

    def test_zero_luminosity_returns_zero(self) -> None:
        assert qp.quasar_local_gamma_hi_s(0.0, 5.0) == 0.0

    @pytest.mark.parametrize("bad_l", [-1.0, math.nan, math.inf, -math.inf, True, False, "1e31", _FakeNumpyBool()])
    def test_rejects_invalid_luminosity(self, bad_l: object) -> None:
        with pytest.raises(ValueError):
            qp.quasar_local_gamma_hi_s(bad_l, 5.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_d", [0.0, -2.0, math.nan, math.inf, -math.inf, True, False, "5"])
    def test_rejects_invalid_distance(self, bad_d: object) -> None:
        with pytest.raises(ValueError):
            qp.quasar_local_gamma_hi_s(1.0e31, bad_d)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_alpha", [-3.0, -3.5, math.nan, math.inf, -math.inf, True, False])
    def test_rejects_invalid_alpha_uv(self, bad_alpha: object) -> None:
        with pytest.raises(ValueError):
            qp.quasar_local_gamma_hi_s(1.0e31, 5.0, alpha_uv=bad_alpha)  # type: ignore[arg-type]


class TestBDO88Proximity:
    def test_omega_ratio(self) -> None:
        assert qp.bdo88_proximity_omega(6.0e-12, 2.0e-12) == pytest.approx(3.0, rel=1e-15)
        assert qp.bdo88_proximity_omega(0.0, 1.0e-12) == 0.0

    def test_enhanced_neutral_fraction_limits(self) -> None:
        assert qp.bdo88_enhanced_neutral_fraction_ratio(0.0) == 1.0
        assert qp.bdo88_enhanced_neutral_fraction_ratio(1.0) == pytest.approx(0.5, rel=1e-15)
        assert qp.bdo88_enhanced_neutral_fraction_ratio(9.0) == pytest.approx(0.1, rel=1e-15)

        large_ratio = qp.bdo88_enhanced_neutral_fraction_ratio(1.0e6)
        assert 0.0 < large_ratio < 1.0e-5
        assert large_ratio == pytest.approx(1.0 / (1.0 + 1.0e6), rel=1e-15)

    def test_enhanced_neutral_fraction_monotonicity(self) -> None:
        omegas = [0.0, 0.1, 0.5, 1.0, 5.0, 50.0, 1000.0]
        ratios = [qp.bdo88_enhanced_neutral_fraction_ratio(w) for w in omegas]
        assert all(0.0 < r <= 1.0 for r in ratios)
        assert all(ratios[i] > ratios[i + 1] for i in range(len(ratios) - 1))

    @pytest.mark.parametrize("bad_qso", [-1.0e-12, math.nan, math.inf, True, False])
    def test_omega_rejects_invalid_gamma_qso(self, bad_qso: object) -> None:
        with pytest.raises(ValueError):
            qp.bdo88_proximity_omega(bad_qso, 1.0e-12)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_uvb", [0.0, -1.0e-12, math.nan, math.inf, True, False])
    def test_omega_rejects_invalid_gamma_uvb(self, bad_uvb: object) -> None:
        with pytest.raises(ValueError):
            qp.bdo88_proximity_omega(1.0e-12, bad_uvb)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_omega", [-0.1, math.nan, math.inf, -math.inf, True, False, _FakeNumpyBool()])
    def test_ratio_rejects_invalid_omega(self, bad_omega: object) -> None:
        with pytest.raises(ValueError):
            qp.bdo88_enhanced_neutral_fraction_ratio(bad_omega)  # type: ignore[arg-type]


class TestCenHaiman00StromgrenRadius:
    def test_exact_analytical_value_and_high_z_benchmarks(self) -> None:
        # Benchmark 1: N_dot = 1e57 s^-1, t_Q = 10 Myr, z = 6, x_HI = 1.0
        r_s = qp.cen_haiman00_stromgren_radius_pmpc(1.0e57, 10.0, 6.0)
        nh_z6 = (
            qp.X_H_DEFAULT * qp.OMEGA_B_H2_DEFAULT * qp.RHO_CRIT_H2_G_CM3 / qp.M_P_G
        ) * math.pow(7.0, 3.0)
        expected = math.pow((3.0 * 1.0e57 * 10.0 * qp.MYR_S) / (4.0 * math.pi * nh_z6), 1.0 / 3.0) / qp.MPC_CM
        assert r_s == pytest.approx(expected, rel=1e-14)
        assert 3.0 < r_s < 4.0

        # Benchmark 2: luminous / long-lived z = 6 quasar (N_dot = 1e58 s^-1 or t_Q = 100 Myr) -> ~7.3 pMpc
        r_s_bright = qp.cen_haiman00_stromgren_radius_pmpc(1.0e58, 10.0, 6.0)
        r_s_long = qp.cen_haiman00_stromgren_radius_pmpc(1.0e57, 100.0, 6.0)
        assert 5.0 < r_s_bright < 10.0
        assert r_s_bright == pytest.approx(r_s_long, rel=1e-14)

        # Benchmark 3: partially neutral IGM (x_HI = 0.25) with N_dot = 1e57 s^-1, t_Q = 10 Myr, z = 6 -> ~5.4 pMpc
        r_s_partial = qp.cen_haiman00_stromgren_radius_pmpc(1.0e57, 10.0, 6.0, x_hi_igm=0.25)
        assert 5.0 < r_s_partial < 10.0

    def test_scaling_laws(self) -> None:
        r0 = qp.cen_haiman00_stromgren_radius_pmpc(1.0e57, 10.0, 6.0)

        # R_S ~ N_dot^(1/3)
        r_ndot = qp.cen_haiman00_stromgren_radius_pmpc(8.0e57, 10.0, 6.0)
        assert r_ndot / r0 == pytest.approx(2.0, rel=1e-14)

        # R_S ~ t_Q^(1/3)
        r_tq = qp.cen_haiman00_stromgren_radius_pmpc(1.0e57, 270.0, 6.0)
        assert r_tq / r0 == pytest.approx(3.0, rel=1e-14)

        # R_S ~ (1 + z)^(-1): z = 13 has (1 + z) = 14 = 2 * (1 + 6)
        r_z = qp.cen_haiman00_stromgren_radius_pmpc(1.0e57, 10.0, 13.0)
        assert r_z / r0 == pytest.approx(0.5, rel=1e-14)

        # R_S ~ x_HI^(-1/3)
        r_xhi = qp.cen_haiman00_stromgren_radius_pmpc(1.0e57, 10.0, 6.0, x_hi_igm=0.125)
        assert r_xhi / r0 == pytest.approx(2.0, rel=1e-14)

        # R_S ~ (omega_b_h2 * x_h)^(-1/3)
        r_cosmo = qp.cen_haiman00_stromgren_radius_pmpc(
            1.0e57,
            10.0,
            6.0,
            omega_b_h2=qp.OMEGA_B_H2_DEFAULT * 8.0,
        )
        assert r_cosmo / r0 == pytest.approx(0.5, rel=1e-14)

    def test_zero_inputs_return_zero(self) -> None:
        assert qp.cen_haiman00_stromgren_radius_pmpc(0.0, 10.0, 6.0) == 0.0
        assert qp.cen_haiman00_stromgren_radius_pmpc(1.0e57, 0.0, 6.0) == 0.0

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"n_dot_ion_s": -1.0, "quasar_lifetime_myr": 10.0, "redshift": 6.0},
            {"n_dot_ion_s": math.nan, "quasar_lifetime_myr": 10.0, "redshift": 6.0},
            {"n_dot_ion_s": True, "quasar_lifetime_myr": 10.0, "redshift": 6.0},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": -1.0, "redshift": 6.0},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": math.inf, "redshift": 6.0},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": False, "redshift": 6.0},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": 10.0, "redshift": -0.1},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": 10.0, "redshift": 6.0, "x_hi_igm": 0.0},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": 10.0, "redshift": 6.0, "x_hi_igm": 1.01},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": 10.0, "redshift": 6.0, "x_hi_igm": -0.2},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": 10.0, "redshift": 6.0, "omega_b_h2": 0.0},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": 10.0, "redshift": 6.0, "omega_b_h2": -0.02},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": 10.0, "redshift": 6.0, "x_h": 0.0},
            {"n_dot_ion_s": 1.0e57, "quasar_lifetime_myr": 10.0, "redshift": 6.0, "x_h": 1.1},
        ],
    )
    def test_domain_guards(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            qp.cen_haiman00_stromgren_radius_pmpc(**kwargs)  # type: ignore[arg-type]


class TestEilers17ProximityZone:
    def test_exact_reference_value(self) -> None:
        r_p = qp.eilers17_scaled_proximity_zone_pmpc(-27.0, 6.0)
        assert r_p == pytest.approx(4.7, rel=1e-15)

    def test_luminosity_and_redshift_scaling(self) -> None:
        r_ref = qp.eilers17_scaled_proximity_zone_pmpc(-27.0, 6.0)

        # Brighter quasar (M1450 = -28) -> larger proximity zone
        r_bright = qp.eilers17_scaled_proximity_zone_pmpc(-28.0, 6.0)
        assert r_bright > r_ref
        assert r_bright / r_ref == pytest.approx(math.pow(10.0, 0.4 * 0.47), rel=1e-14)

        # Fainter quasar (M1450 = -26) -> smaller proximity zone
        r_faint = qp.eilers17_scaled_proximity_zone_pmpc(-26.0, 6.0)
        assert r_faint < r_ref
        assert r_faint / r_ref == pytest.approx(math.pow(10.0, -0.4 * 0.47), rel=1e-14)

        # Higher redshift (z = 7) -> smaller proximity zone (gamma_z = -1.44 < 0)
        r_z7 = qp.eilers17_scaled_proximity_zone_pmpc(-27.0, 7.0)
        assert r_z7 < r_ref
        assert r_z7 / r_ref == pytest.approx(math.pow(8.0 / 7.0, -1.44), rel=1e-14)

        # Lower redshift (z = 5) -> larger proximity zone
        r_z5 = qp.eilers17_scaled_proximity_zone_pmpc(-27.0, 5.0)
        assert r_z5 > r_ref
        assert r_z5 / r_ref == pytest.approx(math.pow(6.0 / 7.0, -1.44), rel=1e-14)

    def test_custom_reference_parameters(self) -> None:
        r_p = qp.eilers17_scaled_proximity_zone_pmpc(
            -27.0,
            6.0,
            r_p_ref_pmpc=5.2,
            alpha_lum=0.5,
            gamma_z=-1.5,
        )
        assert r_p == pytest.approx(5.2, rel=1e-15)

        # Eilers+17 Eq. 7 empirical luminosity fit (4.71 pMpc, alpha = 1/3.42) at M1450 = -28, z = 6
        r_eq7 = qp.eilers17_scaled_proximity_zone_pmpc(
            -28.0,
            6.0,
            r_p_ref_pmpc=4.71,
            alpha_lum=1.0 / 3.42,
            gamma_z=0.0,
        )
        assert r_eq7 == pytest.approx(4.71 * math.pow(10.0, 0.4 / 3.42), rel=1e-14)

        # Eilers+17 Eq. 8 redshift fit (4.87 pMpc, alpha = 1/2.35, gamma_z = -1.44) at M1450 = -27, z = 6.5
        r_eq8 = qp.eilers17_scaled_proximity_zone_pmpc(
            -27.0,
            6.5,
            r_p_ref_pmpc=4.87,
            alpha_lum=1.0 / 2.35,
            gamma_z=-1.44,
        )
        assert r_eq8 == pytest.approx(4.87 * math.pow(7.5 / 7.0, -1.44), rel=1e-14)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"m1450_ab": math.nan, "redshift": 6.0},
            {"m1450_ab": math.inf, "redshift": 6.0},
            {"m1450_ab": True, "redshift": 6.0},
            {"m1450_ab": -27.0, "redshift": -0.5},
            {"m1450_ab": -27.0, "redshift": False},
            {"m1450_ab": -27.0, "redshift": 6.0, "r_p_ref_pmpc": 0.0},
            {"m1450_ab": -27.0, "redshift": 6.0, "r_p_ref_pmpc": -4.7},
            {"m1450_ab": -27.0, "redshift": 6.0, "alpha_lum": math.nan},
            {"m1450_ab": -27.0, "redshift": 6.0, "gamma_z": math.inf},
        ],
    )
    def test_domain_guards(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            qp.eilers17_scaled_proximity_zone_pmpc(**kwargs)  # type: ignore[arg-type]


class TestLuminosity912FromM1450:
    def test_exact_ab_conversion_and_powerlaw_extrapolation(self) -> None:
        l_912 = qp.luminosity_912_from_m1450_erg_s_hz(-27.0, alpha_uv=1.7)
        l_1450_expected = qp.FOUR_PI_TEN_PC_CM2 * qp.AB_ZERO_POINT_CGS * math.pow(10.0, 0.4 * 27.0)
        expected = l_1450_expected * math.pow(912.0 / 1450.0, 1.7)
        assert l_912 == pytest.approx(expected, rel=1e-14)
        # Luminous z ~ 6 quasar at M1450 = -27: L_912 ~ 1.25e31 erg s^-1 Hz^-1
        assert 1.0e31 < l_912 < 1.5e31

    def test_magnitude_flux_decade_scaling(self) -> None:
        l_m25 = qp.luminosity_912_from_m1450_erg_s_hz(-25.0)
        l_m27_5 = qp.luminosity_912_from_m1450_erg_s_hz(-27.5)
        assert l_m27_5 / l_m25 == pytest.approx(10.0, rel=1e-14)

    def test_flat_spectrum_equals_l1450(self) -> None:
        l_flat = qp.luminosity_912_from_m1450_erg_s_hz(-26.0, alpha_uv=0.0)
        expected = qp.FOUR_PI_TEN_PC_CM2 * qp.AB_ZERO_POINT_CGS * math.pow(10.0, 0.4 * 26.0)
        assert l_flat == pytest.approx(expected, rel=1e-14)

    def test_steeper_alpha_uv_lowers_l912(self) -> None:
        l_hard = qp.luminosity_912_from_m1450_erg_s_hz(-27.0, alpha_uv=0.5)
        l_soft = qp.luminosity_912_from_m1450_erg_s_hz(-27.0, alpha_uv=2.0)
        assert l_soft < l_hard

    @pytest.mark.parametrize("bad_m", [math.nan, math.inf, -math.inf, True, False, "-27", _FakeNumpyBool()])
    def test_rejects_invalid_m1450(self, bad_m: object) -> None:
        with pytest.raises(ValueError):
            qp.luminosity_912_from_m1450_erg_s_hz(bad_m)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_alpha", [math.nan, math.inf, -math.inf, True, False])
    def test_rejects_invalid_alpha_uv(self, bad_alpha: object) -> None:
        with pytest.raises(ValueError):
            qp.luminosity_912_from_m1450_erg_s_hz(-27.0, alpha_uv=bad_alpha)  # type: ignore[arg-type]


class TestEndToEndAndExports:
    def test_end_to_end_proximity_workflow(self) -> None:
        l_912 = qp.luminosity_912_from_m1450_erg_s_hz(-27.0, alpha_uv=1.7)
        r_p = qp.eilers17_scaled_proximity_zone_pmpc(-27.0, 6.0)
        gamma_qso = qp.quasar_local_gamma_hi_s(l_912, r_p, alpha_uv=1.7)
        omega = qp.bdo88_proximity_omega(gamma_qso, gamma_uvb_s=3.0e-13)
        f_hi_ratio = qp.bdo88_enhanced_neutral_fraction_ratio(omega)

        assert gamma_qso > 0.0
        assert omega > 1.0  # Quasar dominates over z ~ 6 UVB at r = R_p
        assert 0.0 < f_hi_ratio < 0.5

    def test_all_exports_exist(self) -> None:
        for name in qp.__all__:
            assert hasattr(qp, name)
