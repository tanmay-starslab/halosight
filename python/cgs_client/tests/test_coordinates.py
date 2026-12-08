"""Unit tests for pure-Python celestial coordinates and Vincenty separation."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.coordinates import (
    ARCSEC_PER_DEG,
    ARCSEC_PER_RAD,
    DEG_PER_HOUR,
    GALACTIC_NCP_L_DEG,
    GALACTIC_NGP_DEC_DEG,
    GALACTIC_NGP_RA_DEG,
    angular_separation_arcsec,
    dec_deg_to_dms,
    dms_to_dec_deg,
    hms_to_ra_deg,
    icrs_to_galactic_deg,
    position_angle_deg,
    ra_deg_to_hms,
)


def _angular_diff_deg(a: float, b: float) -> float:
    """Smallest signed difference (a - b) wrapped into [-180, 180]."""
    return ((a - b + 180.0) % 360.0) - 180.0


def test_constants() -> None:
    assert ARCSEC_PER_DEG == 3600.0
    assert DEG_PER_HOUR == 15.0
    assert ARCSEC_PER_RAD == pytest.approx(206_264.806_247_096_36, rel=1e-15)
    assert GALACTIC_NGP_RA_DEG == 192.85948
    assert GALACTIC_NGP_DEC_DEG == 27.12825
    assert GALACTIC_NCP_L_DEG == 122.93192


class TestAngularSeparationVincenty:
    def test_identical_points_zero(self) -> None:
        for ra, dec in [(0.0, 0.0), (180.0, 45.0), (359.5, -89.9), (42.0, 90.0), (42.0, -90.0)]:
            assert angular_separation_arcsec(ra, dec, ra, dec) == 0.0
        # Equivalent RA modulo 360 deg
        assert angular_separation_arcsec(0.0, 15.0, 360.0, 15.0) == pytest.approx(0.0, abs=1e-10)
        assert angular_separation_arcsec(-10.0, -20.0, 350.0, -20.0) == pytest.approx(0.0, abs=1e-10)

    @pytest.mark.parametrize("sep_arcsec", [1.0e-3, 1.0e-2, 0.1, 1.0, 10.0])
    def test_sub_arcsec_declination_accuracy(self, sep_arcsec: float) -> None:
        delta_deg = sep_arcsec / ARCSEC_PER_DEG
        dec1 = 12.345
        dec2 = dec1 + delta_deg
        got = angular_separation_arcsec(180.0, dec1, 180.0, dec2)
        # Machine-epsilon floor in radians is ~2.2e-16 rad (~4.6e-11 arcsec).
        assert got == pytest.approx(sep_arcsec, rel=1e-8, abs=1e-10)
        # At dec=0 there is no sin(d1)*cos(d2) subtraction or dec2 ULP loss.
        got_eq = angular_separation_arcsec(180.0, 0.0, 180.0, delta_deg)
        assert got_eq == pytest.approx(sep_arcsec, rel=1e-13, abs=1e-15)

    @pytest.mark.parametrize("sep_arcsec", [1.0e-3, 0.05, 1.0])
    def test_sub_arcsec_ra_cos_dec_accuracy(self, sep_arcsec: float) -> None:
        dec0 = 60.0
        # At dec = 60 deg, cos(dec) = 0.5, so dRA = 2 * sep_arcsec gives true sep = sep_arcsec
        delta_ra_deg = (sep_arcsec / math.cos(math.radians(dec0))) / ARCSEC_PER_DEG
        got = angular_separation_arcsec(123.456, dec0, 123.456 + delta_ra_deg, dec0)
        assert got == pytest.approx(sep_arcsec, rel=1e-8, abs=1e-12)

    @pytest.mark.parametrize(
        "ra1,dec1,ra2,dec2",
        [
            (0.0, 0.0, 180.0, 0.0),
            (0.0, 90.0, 0.0, -90.0),
            (37.5, 42.25, 217.5, -42.25),
            (315.0, -68.125, 135.0, 68.125),
        ],
    )
    def test_antipodal_180_deg(self, ra1: float, dec1: float, ra2: float, dec2: float) -> None:
        assert angular_separation_arcsec(ra1, dec1, ra2, dec2) == pytest.approx(
            648_000.0, rel=1e-14, abs=1e-9
        )

    def test_ra_wraparound_across_zero(self) -> None:
        # 0.02 deg along the celestial equator = 72.0 arcsec
        got = angular_separation_arcsec(359.99, 0.0, 0.01, 0.0)
        assert got == pytest.approx(72.0, rel=1e-12)

    def test_quarter_circle_symmetry_and_triangle_inequality(self) -> None:
        assert angular_separation_arcsec(0.0, 0.0, 90.0, 0.0) == pytest.approx(324_000.0, rel=1e-14)
        assert angular_separation_arcsec(15.0, 0.0, 15.0, 90.0) == pytest.approx(324_000.0, rel=1e-14)

        p1 = (150.12, 2.34)
        p2 = (150.25, 2.41)
        p3 = (150.31, 2.19)
        d12 = angular_separation_arcsec(*p1, *p2)
        d21 = angular_separation_arcsec(*p2, *p1)
        d23 = angular_separation_arcsec(*p2, *p3)
        d13 = angular_separation_arcsec(*p1, *p3)
        assert d12 == pytest.approx(d21, rel=1e-14)
        assert d13 <= d12 + d23 + 1e-12


class TestPositionAngle:
    @pytest.mark.parametrize("ra0,dec0", [(180.0, 0.0), (45.0, 30.0), (359.9, -45.0)])
    def test_cardinal_north_south(self, ra0: float, dec0: float) -> None:
        assert position_angle_deg(ra0, dec0, ra0, dec0 + 0.5) == pytest.approx(0.0, abs=1e-12)
        assert position_angle_deg(ra0, dec0, ra0, dec0 - 0.5) == pytest.approx(180.0, abs=1e-12)

    def test_cardinal_east_west_equator(self) -> None:
        assert position_angle_deg(180.0, 0.0, 181.0, 0.0) == pytest.approx(90.0, abs=1e-12)
        assert position_angle_deg(180.0, 0.0, 179.0, 0.0) == pytest.approx(270.0, abs=1e-12)
        # Wraparound across RA=0
        assert position_angle_deg(359.5, 0.0, 0.5, 0.0) == pytest.approx(90.0, abs=1e-12)
        assert position_angle_deg(0.5, 0.0, 359.5, 0.0) == pytest.approx(270.0, abs=1e-12)

    def test_small_offset_diagonals(self) -> None:
        dec0 = 30.0
        ddec = 0.001
        dra = ddec / math.cos(math.radians(dec0))
        assert position_angle_deg(120.0, dec0, 120.0 + dra, dec0 + ddec) == pytest.approx(45.0, abs=1e-3)
        assert position_angle_deg(120.0, dec0, 120.0 + dra, dec0 - ddec) == pytest.approx(135.0, abs=1e-3)
        assert position_angle_deg(120.0, dec0, 120.0 - dra, dec0 - ddec) == pytest.approx(225.0, abs=1e-3)
        assert position_angle_deg(120.0, dec0, 120.0 - dra, dec0 + ddec) == pytest.approx(315.0, abs=1e-3)

    def test_range_and_coincident_point(self) -> None:
        pa = position_angle_deg(10.0, 20.0, 10.0, 20.0)
        assert pa == 0.0
        assert math.copysign(1.0, pa) > 0.0


class TestSexagesimalHMSDMS:
    def test_ra_hms_known_values(self) -> None:
        assert ra_deg_to_hms(0.0) == (0, 0, 0.0)
        assert ra_deg_to_hms(180.0) == (12, 0, 0.0)
        assert ra_deg_to_hms(270.0) == (18, 0, 0.0)
        assert ra_deg_to_hms(360.0) == (0, 0, 0.0)
        assert ra_deg_to_hms(-15.0) == (23, 0, 0.0)

        h, m, s = ra_deg_to_hms(187.70593075)  # M87 ~ 12h 30m 49.42338s
        assert (h, m) == (12, 30)
        assert s == pytest.approx(49.42338, abs=1e-6)

    @pytest.mark.parametrize(
        "ra_deg",
        [0.0, 1.234567, 15.0, 90.5, 180.0, 266.405, 359.999999],
    )
    def test_ra_hms_roundtrip(self, ra_deg: float) -> None:
        h, m, s = ra_deg_to_hms(ra_deg)
        assert 0 <= h < 24
        assert 0 <= m < 60
        assert 0.0 <= s < 60.0
        assert hms_to_ra_deg(h, m, s) == pytest.approx(ra_deg, abs=1e-12)

    def test_southern_zero_degree_sign_preservation(self) -> None:
        # -00 deg 15' 30" = -(15/60 + 30/3600) deg = -0.25833333333333336 deg
        dec_deg = -(15.0 / 60.0 + 30.0 / 3600.0)
        sign, d, m, s = dec_deg_to_dms(dec_deg)
        assert sign == -1
        assert d == 0
        assert m == 15
        assert s == pytest.approx(30.0, abs=1e-11)
        assert dms_to_dec_deg(sign, d, m, s) == pytest.approx(dec_deg, abs=1e-14)

    def test_dec_dms_poles_and_zero(self) -> None:
        assert dec_deg_to_dms(90.0) == (1, 90, 0, 0.0)
        assert dec_deg_to_dms(-90.0) == (-1, 90, 0, 0.0)
        assert dec_deg_to_dms(0.0) == (1, 0, 0, 0.0)
        assert dec_deg_to_dms(-0.0) == (1, 0, 0, 0.0)

        assert dms_to_dec_deg(1, 90, 0, 0.0) == 90.0
        assert dms_to_dec_deg(-1, 90, 0, 0.0) == -90.0
        zero_from_neg = dms_to_dec_deg(-1, 0, 0, 0.0)
        assert zero_from_neg == 0.0
        assert math.copysign(1.0, zero_from_neg) > 0.0

    @pytest.mark.parametrize(
        "dec_deg",
        [-90.0, -68.123456, -28.936, -0.5, -0.0001, 0.0, 0.0001, 27.12825, 89.999999, 90.0],
    )
    def test_dec_dms_roundtrip(self, dec_deg: float) -> None:
        sign, d, m, s = dec_deg_to_dms(dec_deg)
        assert sign in (-1, 1)
        assert 0 <= d <= 90
        assert 0 <= m < 60
        assert 0.0 <= s < 60.0
        assert dms_to_dec_deg(sign, d, m, s) == pytest.approx(dec_deg, abs=1e-12)


class TestICRSToGalactic:
    def test_galactic_north_and_south_poles(self) -> None:
        l_ngp, b_ngp = icrs_to_galactic_deg(GALACTIC_NGP_RA_DEG, GALACTIC_NGP_DEC_DEG)
        assert 0.0 <= l_ngp < 360.0
        assert b_ngp == pytest.approx(90.0, abs=1e-12)

        l_sgp, b_sgp = icrs_to_galactic_deg(GALACTIC_NGP_RA_DEG - 180.0, -GALACTIC_NGP_DEC_DEG)
        assert 0.0 <= l_sgp < 360.0
        assert b_sgp == pytest.approx(-90.0, abs=1e-12)

    def test_celestial_poles(self) -> None:
        l_ncp, b_ncp = icrs_to_galactic_deg(0.0, 90.0)
        assert l_ncp == pytest.approx(GALACTIC_NCP_L_DEG, abs=1e-12)
        assert b_ncp == pytest.approx(GALACTIC_NGP_DEC_DEG, abs=1e-12)

        l_scp, b_scp = icrs_to_galactic_deg(0.0, -90.0)
        assert l_scp == pytest.approx((GALACTIC_NCP_L_DEG + 180.0) % 360.0, abs=1e-12)
        assert b_scp == pytest.approx(-GALACTIC_NGP_DEC_DEG, abs=1e-12)

    def test_galactic_center_and_anticenter(self) -> None:
        # IAU/Hipparcos Galactic Center (~266.405, -28.936) -> (l ~ 0 deg, b ~ 0 deg)
        l_gc, b_gc = icrs_to_galactic_deg(266.405, -28.936)
        assert abs(_angular_diff_deg(l_gc, 0.0)) < 0.01
        assert abs(b_gc) < 0.01

        # Galactic Anticenter -> (l ~ 180 deg, b ~ 0 deg)
        l_ac, b_ac = icrs_to_galactic_deg(86.405, 28.936)
        assert abs(_angular_diff_deg(l_ac, 180.0)) < 0.01
        assert abs(b_ac) < 0.01

    def test_spherical_rotation_preserves_separation(self) -> None:
        pairs = [
            ((10.6847, 41.2687), (187.7059, 12.3911)),  # M31 and M87
            ((266.405, -28.936), (192.85948, 27.12825)),  # GC and NGP (90 deg)
            ((83.6331, 22.0145), (83.6334, 22.0148)),  # Sub-arcsec-scale pair near Crab
        ]
        for (ra1, dec1), (ra2, dec2) in pairs:
            sep_icrs = angular_separation_arcsec(ra1, dec1, ra2, dec2)
            l1, b1 = icrs_to_galactic_deg(ra1, dec1)
            l2, b2 = icrs_to_galactic_deg(ra2, dec2)
            sep_gal = angular_separation_arcsec(l1, b1, l2, b2)
            assert sep_gal == pytest.approx(sep_icrs, rel=1e-11, abs=1e-9)


class TestValidationGuards:
    @pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), "12.0", None])
    def test_rejects_bool_nonfinite_and_nonreal_floats(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            angular_separation_arcsec(bad, 0.0, 0.0, 0.0)
        with pytest.raises(ValueError):
            angular_separation_arcsec(0.0, bad, 0.0, 0.0)
        with pytest.raises(ValueError):
            position_angle_deg(0.0, 0.0, bad, 0.0)
        with pytest.raises(ValueError):
            position_angle_deg(0.0, 0.0, 0.0, bad)
        with pytest.raises(ValueError):
            ra_deg_to_hms(bad)
        with pytest.raises(ValueError):
            dec_deg_to_dms(bad)
        with pytest.raises(ValueError):
            icrs_to_galactic_deg(bad, 0.0)
        with pytest.raises(ValueError):
            icrs_to_galactic_deg(0.0, bad)

    @pytest.mark.parametrize("bad_dec", [-90.0001, 90.0001, -180.0, 120.0])
    def test_rejects_declination_out_of_domain(self, bad_dec: float) -> None:
        with pytest.raises(ValueError, match="dec"):
            angular_separation_arcsec(0.0, bad_dec, 0.0, 0.0)
        with pytest.raises(ValueError, match="dec"):
            angular_separation_arcsec(0.0, 0.0, 0.0, bad_dec)
        with pytest.raises(ValueError, match="dec"):
            position_angle_deg(0.0, bad_dec, 0.0, 0.0)
        with pytest.raises(ValueError, match="dec"):
            dec_deg_to_dms(bad_dec)
        with pytest.raises(ValueError, match="dec"):
            icrs_to_galactic_deg(0.0, bad_dec)

    @pytest.mark.parametrize(
        "h,m,s",
        [
            (-1, 0, 0.0),
            (24, 0, 0.0),
            (0, -1, 0.0),
            (0, 60, 0.0),
            (0, 0, -0.001),
            (0, 0, 60.0),
            (True, 0, 0.0),
            (0, False, 0.0),
            (0, 0, True),
            (1.5, 0, 0.0),
            (0, 1.0, 0.0),
            (0, 0, float("nan")),
        ],
    )
    def test_hms_to_ra_deg_validation(self, h: Any, m: Any, s: Any) -> None:
        with pytest.raises(ValueError):
            hms_to_ra_deg(h, m, s)

    @pytest.mark.parametrize(
        "sign,d,m,s",
        [
            (0, 10, 0, 0.0),
            (2, 10, 0, 0.0),
            (-2, 10, 0, 0.0),
            (True, 10, 0, 0.0),
            (False, 10, 0, 0.0),
            (1, -1, 0, 0.0),
            (1, 91, 0, 0.0),
            (1, 0, -1, 0.0),
            (1, 0, 60, 0.0),
            (1, 0, 0, -0.1),
            (1, 0, 0, 60.0),
            (1, 90, 0, 0.001),
            (-1, 90, 1, 0.0),
            (1, 1.0, 0, 0.0),
            (1, 0, 1.0, 0.0),
            (1, 0, 0, float("inf")),
        ],
    )
    def test_dms_to_dec_deg_validation(self, sign: Any, d: Any, m: Any, s: Any) -> None:
        with pytest.raises(ValueError):
            dms_to_dec_deg(sign, d, m, s)
