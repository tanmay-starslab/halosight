"""Unit tests for cgs_client.spectral_indices."""

from __future__ import annotations

import math

import pytest

from cgs_client import spectral_indices as si
from cgs_client.spectral_indices import (
    D4000_BLUE_BAND_A,
    D4000_RED_BAND_A,
    DN4000_BLUE_BAND_A,
    DN4000_RED_BAND_A,
    d4000_bruzual83_from_spectrum,
    delta_mag_to_flux_ratio,
    dn4000_balogh99_from_spectrum,
    flux_ratio_to_delta_mag,
    powerlaw_uv_beta_from_flam,
    radio_spectral_index_alpha,
    uv_beta_from_ab_mags,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ type name without importing numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_public_exports_and_band_constants() -> None:
    assert DN4000_BLUE_BAND_A == (3850.0, 3950.0)
    assert DN4000_RED_BAND_A == (4000.0, 4100.0)
    assert D4000_BLUE_BAND_A == (3750.0, 3950.0)
    assert D4000_RED_BAND_A == (4050.0, 4250.0)
    for name in si.__all__:
        assert hasattr(si, name)


class TestUvBeta:
    def test_flat_fnu_yields_exact_minus_two_both_formulas(self) -> None:
        lam1 = 1500.0
        lam2 = 2500.0
        # Flat f_nu => f_lambda proportional to lambda^-2
        flam1 = 1.0 / (lam1 * lam1)
        flam2 = 1.0 / (lam2 * lam2)

        beta_flam = powerlaw_uv_beta_from_flam(lam1, flam1, lam2, flam2)
        beta_ab = uv_beta_from_ab_mags(lam1, 25.0, lam2, 25.0)

        assert beta_flam == pytest.approx(-2.0, abs=1e-14)
        assert beta_ab == pytest.approx(-2.0, abs=1e-14)
        assert beta_flam == pytest.approx(beta_ab, abs=1e-14)

    @pytest.mark.parametrize("true_beta", [-3.0, -2.5, -2.0, -1.25, 0.0, 1.5])
    def test_flam_and_ab_mag_formulas_agree_for_any_powerlaw(self, true_beta: float) -> None:
        lam1 = 1600.0
        lam2 = 2800.0
        # f_lam = (lam / 1600)^beta  =>  f_nu proportional to lam^(beta + 2)
        flam1 = 3.7e-18 * math.pow(lam1 / 1600.0, true_beta)
        flam2 = 3.7e-18 * math.pow(lam2 / 1600.0, true_beta)

        fnu1 = flam1 * lam1 * lam1
        fnu2 = flam2 * lam2 * lam2
        m_ab1 = -2.5 * math.log10(fnu1)
        m_ab2 = -2.5 * math.log10(fnu2)

        beta_from_flam = powerlaw_uv_beta_from_flam(lam1, flam1, lam2, flam2)
        beta_from_ab = uv_beta_from_ab_mags(lam1, m_ab1, lam2, m_ab2)

        assert beta_from_flam == pytest.approx(true_beta, abs=1e-12)
        assert beta_from_ab == pytest.approx(true_beta, abs=1e-12)
        assert beta_from_flam == pytest.approx(beta_from_ab, abs=1e-12)

    def test_order_and_scale_invariance(self) -> None:
        b1 = powerlaw_uv_beta_from_flam(1500.0, 4.0e-18, 2200.0, 1.8e-18)
        b2 = powerlaw_uv_beta_from_flam(2200.0, 1.8e-18, 1500.0, 4.0e-18)
        b3 = powerlaw_uv_beta_from_flam(1500.0, 4.0e-15, 2200.0, 1.8e-15)
        assert b1 == pytest.approx(b2, abs=1e-14)
        assert b1 == pytest.approx(b3, abs=1e-14)

        ab1 = uv_beta_from_ab_mags(1500.0, 26.2, 2200.0, 25.9)
        ab2 = uv_beta_from_ab_mags(2200.0, 25.9, 1500.0, 26.2)
        ab3 = uv_beta_from_ab_mags(1500.0, -0.5, 2200.0, -0.8)
        assert ab1 == pytest.approx(ab2, abs=1e-14)
        assert ab1 == pytest.approx(ab3, abs=1e-14)
        assert ab1 > -2.0  # Redder in AB (brighter at longer wavelength) => shallower/redder beta

    @pytest.mark.parametrize(
        "args",
        [
            (1500.0, 1.0, 1500.0, 2.0),  # equal wavelengths
            (0.0, 1.0, 2000.0, 2.0),
            (-1500.0, 1.0, 2000.0, 2.0),
            (1500.0, 0.0, 2000.0, 2.0),
            (1500.0, -1.0, 2000.0, 2.0),
            (1500.0, 1.0, 2000.0, -2.0),
            (math.nan, 1.0, 2000.0, 2.0),
            (1500.0, math.inf, 2000.0, 2.0),
            (True, 1.0, 2000.0, 2.0),
            (1500.0, False, 2000.0, 2.0),
            (1500.0, 1.0, _FakeNumpyBool(1), 2.0),
            ("1500", 1.0, 2000.0, 2.0),
        ],
    )
    def test_powerlaw_uv_beta_validation_errors(self, args: tuple[object, ...]) -> None:
        with pytest.raises(ValueError):
            powerlaw_uv_beta_from_flam(*args)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "args",
        [
            (1500.0, 25.0, 1500.0, 24.5),  # equal wavelengths
            (0.0, 25.0, 2000.0, 24.5),
            (-1500.0, 25.0, 2000.0, 24.5),
            (1500.0, math.nan, 2000.0, 24.5),
            (1500.0, 25.0, 2000.0, math.inf),
            (1500.0, 25.0, 2000.0, -math.inf),
            (True, 25.0, 2000.0, 24.5),
            (1500.0, True, 2000.0, 24.5),
            (1500.0, 25.0, 2000.0, _FakeNumpyBool(0)),
            (1500.0, "25.0", 2000.0, 24.5),
        ],
    )
    def test_uv_beta_ab_mags_validation_errors(self, args: tuple[object, ...]) -> None:
        with pytest.raises(ValueError):
            uv_beta_from_ab_mags(*args)  # type: ignore[arg-type]


class TestBreak4000:
    def test_flat_fnu_returns_exact_one(self) -> None:
        lam = [3700.0 + 13.0 * i for i in range(50)]  # does not land on exact band edges
        fnu = [4.2e-29] * len(lam)

        assert dn4000_balogh99_from_spectrum(lam, fnu) == pytest.approx(1.0, abs=1e-14)
        assert d4000_bruzual83_from_spectrum(lam, fnu) == pytest.approx(1.0, abs=1e-14)

    def test_step_function_2_to_1_at_4000a_returns_exact_two(self) -> None:
        # 2:1 step at 4000 A: f_nu = 1.0 for lambda < 4000 A, f_nu = 2.0 for lambda >= 4000 A
        lam = [3700.0, 3750.0, 3850.0, 3950.0, 3999.0, 4000.0, 4050.0, 4100.0, 4250.0, 4300.0]
        fnu = [1.0 if x < 4000.0 else 2.0 for x in lam]

        dn = dn4000_balogh99_from_spectrum(lam, fnu)
        d4 = d4000_bruzual83_from_spectrum(lam, fnu)

        assert dn == pytest.approx(2.0, abs=1e-14)
        assert d4 == pytest.approx(2.0, abs=1e-14)
        assert dn > 1.5  # Passive old stellar population regime

    def test_linear_continuum_exact_trapezoidal_midpoint_ratio(self) -> None:
        # f_nu(lam) = 1.0 + 0.002 * (lam - 3700)
        # Non-uniform grid that does NOT include band endpoints explicitly
        lam = [3700.0, 3777.0, 3891.0, 3973.0, 4017.0, 4129.0, 4299.0]
        fnu = [1.0 + 0.002 * (x - 3700.0) for x in lam]

        expected_dn = (1.0 + 0.002 * (4050.0 - 3700.0)) / (1.0 + 0.002 * (3900.0 - 3700.0))
        expected_d4 = (1.0 + 0.002 * (4150.0 - 3700.0)) / (1.0 + 0.002 * (3850.0 - 3700.0))

        assert dn4000_balogh99_from_spectrum(lam, fnu) == pytest.approx(expected_dn, rel=1e-13)
        assert d4000_bruzual83_from_spectrum(lam, fnu) == pytest.approx(expected_d4, rel=1e-13)

    def test_exact_boundary_coverage_and_scale_invariance(self) -> None:
        dn_val = dn4000_balogh99_from_spectrum([3850.0, 3950.0, 4000.0, 4100.0], [2.0, 2.0, 3.5, 3.5])
        dn_scaled = dn4000_balogh99_from_spectrum([3850.0, 3950.0, 4000.0, 4100.0], [20.0, 20.0, 35.0, 35.0])
        assert dn_val == pytest.approx(1.75, abs=1e-14)
        assert dn_scaled == pytest.approx(dn_val, abs=1e-14)

        d4_val = d4000_bruzual83_from_spectrum([3750.0, 3950.0, 4050.0, 4250.0], [4.0, 4.0, 6.0, 6.0])
        assert d4_val == pytest.approx(1.5, abs=1e-14)

    def test_coverage_guards(self) -> None:
        # Insufficient coverage for Dn4000 ([3850, 4100])
        with pytest.raises(ValueError, match="cover"):
            dn4000_balogh99_from_spectrum([3851.0, 3950.0, 4100.0], [1.0, 1.0, 1.0])
        with pytest.raises(ValueError, match="cover"):
            dn4000_balogh99_from_spectrum([3850.0, 3950.0, 4099.0], [1.0, 1.0, 1.0])

        # Spectrum covering Dn4000 [3850, 4100] is NOT enough for D4000 [3750, 4250]
        with pytest.raises(ValueError, match="cover"):
            d4000_bruzual83_from_spectrum([3850.0, 3950.0, 4000.0, 4100.0], [1.0, 1.0, 2.0, 2.0])
        with pytest.raises(ValueError, match="cover"):
            d4000_bruzual83_from_spectrum([3750.0, 4000.0, 4249.5], [1.0, 1.5, 2.0])

    def test_spectrum_validation_guards(self) -> None:
        # Length mismatch
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum([3800.0, 4150.0], [1.0])
        # Too few points
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum([4000.0], [1.0])
        # Non-increasing or duplicate wavelengths
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum([3800.0, 4000.0, 4000.0, 4200.0], [1.0, 1.0, 1.0, 1.0])
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum([4200.0, 4000.0, 3800.0], [1.0, 1.0, 1.0])
        # Non-positive wavelength
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum([-100.0, 3850.0, 4100.0], [1.0, 1.0, 1.0])
        # Non-finite values
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum([3800.0, math.nan, 4200.0], [1.0, 1.0, 1.0])
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum([3800.0, 4000.0, 4200.0], [1.0, math.inf, 1.0])
        # Booleans rejected
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum([3800.0, 4000.0, 4200.0], [True, 1.0, 1.0])  # type: ignore[list-item]
        with pytest.raises(ValueError):
            d4000_bruzual83_from_spectrum(
                [3700.0, 4000.0, 4300.0], [1.0, _FakeNumpyBool(1), 1.0]  # type: ignore[list-item]
            )
        # Non-sequence inputs
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum("3850,4100", [1.0, 1.0])  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dn4000_balogh99_from_spectrum([3800.0, 4200.0], b"12")  # type: ignore[arg-type]
        # Non-positive blue-band mean
        with pytest.raises(ValueError, match="blue-band"):
            dn4000_balogh99_from_spectrum([3800.0, 3950.0, 4000.0, 4150.0], [0.0, 0.0, 2.0, 2.0])
        with pytest.raises(ValueError, match="blue-band"):
            d4000_bruzual83_from_spectrum([3750.0, 3950.0, 4050.0, 4250.0], [-1.0, -1.0, 2.0, 2.0])


class TestRadioSpectralIndex:
    @pytest.mark.parametrize(
        "true_alpha",
        [-1.2, -0.7, -0.1, 0.0, 2.0, 2.5],
    )
    def test_powerlaw_recovery(self, true_alpha: float) -> None:
        nu1 = 1.4
        nu2 = 4.86
        s1 = 0.25
        s2 = s1 * math.pow(nu2 / nu1, true_alpha)

        alpha = radio_spectral_index_alpha(nu1, s1, nu2, s2)
        assert alpha == pytest.approx(true_alpha, abs=1e-13)
        # Order invariance
        assert radio_spectral_index_alpha(nu2, s2, nu1, s1) == pytest.approx(true_alpha, abs=1e-13)

    @pytest.mark.parametrize(
        "args",
        [
            (1.4, 1.0, 1.4, 2.0),  # equal frequencies
            (0.0, 1.0, 5.0, 2.0),
            (-1.4, 1.0, 5.0, 2.0),
            (1.4, 0.0, 5.0, 2.0),
            (1.4, -0.5, 5.0, 2.0),
            (1.4, 1.0, 5.0, -0.2),
            (1.4, math.nan, 5.0, 2.0),
            (1.4, 1.0, math.inf, 2.0),
            (True, 1.0, 5.0, 2.0),
            (1.4, 1.0, 5.0, _FakeNumpyBool(1)),
        ],
    )
    def test_radio_alpha_validation_errors(self, args: tuple[object, ...]) -> None:
        with pytest.raises(ValueError):
            radio_spectral_index_alpha(*args)  # type: ignore[arg-type]


class TestFluxRatioDeltaMag:
    def test_pogson_anchor_points(self) -> None:
        assert flux_ratio_to_delta_mag(100.0, 1.0) == pytest.approx(-5.0, abs=1e-14)
        assert flux_ratio_to_delta_mag(1.0, 1.0) == pytest.approx(0.0, abs=1e-14)
        assert flux_ratio_to_delta_mag(1.0, 100.0) == pytest.approx(5.0, abs=1e-14)
        assert flux_ratio_to_delta_mag(10.0, 1.0) == pytest.approx(-2.5, abs=1e-14)

        assert delta_mag_to_flux_ratio(-5.0) == pytest.approx(100.0, rel=1e-14)
        assert delta_mag_to_flux_ratio(0.0) == pytest.approx(1.0, rel=1e-14)
        assert delta_mag_to_flux_ratio(5.0) == pytest.approx(0.01, rel=1e-14)

    @pytest.mark.parametrize("ratio", [1e-8, 1e-3, 0.25, 1.0, 2.51188643150958, 100.0, 1e6])
    def test_exact_round_trip(self, ratio: float) -> None:
        dm = flux_ratio_to_delta_mag(ratio, 1.0)
        recovered_ratio = delta_mag_to_flux_ratio(dm)
        assert recovered_ratio == pytest.approx(ratio, rel=1e-13)

        recovered_dm = flux_ratio_to_delta_mag(recovered_ratio, 1.0)
        assert recovered_dm == pytest.approx(dm, abs=1e-13)

    @pytest.mark.parametrize("delta_mag", [-20.0, -5.0, -1.25, 0.0, 0.75, 5.0, 20.0])
    def test_delta_mag_round_trip(self, delta_mag: float) -> None:
        ratio = delta_mag_to_flux_ratio(delta_mag)
        assert flux_ratio_to_delta_mag(ratio, 1.0) == pytest.approx(delta_mag, abs=1e-13)

    @pytest.mark.parametrize(
        "args",
        [
            (0.0, 1.0),
            (1.0, 0.0),
            (-1.0, 1.0),
            (1.0, -1.0),
            (math.nan, 1.0),
            (1.0, math.inf),
            (True, 1.0),
            (1.0, _FakeNumpyBool(1)),
            ("1.0", 1.0),
        ],
    )
    def test_flux_ratio_validation_errors(self, args: tuple[object, ...]) -> None:
        with pytest.raises(ValueError):
            flux_ratio_to_delta_mag(*args)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_dm", [math.nan, math.inf, -math.inf, True, False, _FakeNumpyBool(0), "1.0", -1000.0])
    def test_delta_mag_validation_errors(self, bad_dm: object) -> None:
        with pytest.raises(ValueError):
            delta_mag_to_flux_ratio(bad_dm)  # type: ignore[arg-type]
