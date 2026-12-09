"""Unit tests for ``cgs_client.astro_time``."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import astro_time
from cgs_client.astro_time import (
    DAYS_PER_JULIAN_CENTURY,
    DAYS_PER_JULIAN_YEAR,
    JD_J2000,
    JD_UNIX_EPOCH,
    MJD_OFFSET,
    SECONDS_PER_DAY,
    gmst_deg_from_jd,
    gregorian_to_jd,
    hour_angle_deg,
    jd_to_julian_epoch,
    jd_to_mjd,
    julian_epoch_to_jd,
    local_sidereal_time_deg,
    mjd_to_jd,
)


class TestConstantsAndExports:
    def test_public_constants(self) -> None:
        assert JD_J2000 == 2451545.0
        assert JD_UNIX_EPOCH == 2440587.5
        assert MJD_OFFSET == 2400000.5
        assert DAYS_PER_JULIAN_YEAR == 365.25
        assert DAYS_PER_JULIAN_CENTURY == 36525.0
        assert SECONDS_PER_DAY == 86400.0

    def test_all_exports_present(self) -> None:
        for name in astro_time.__all__:
            assert hasattr(astro_time, name)


class TestGregorianToJD:
    def test_j2000_exact(self) -> None:
        jd = gregorian_to_jd(2000, 1, 1, 12, 0, 0.0)
        assert jd == 2451545.0
        assert jd_to_mjd(jd) == 51544.5

    def test_unix_epoch_exact(self) -> None:
        jd = gregorian_to_jd(1970, 1, 1, 0, 0, 0.0)
        assert jd == 2440587.5
        assert jd_to_mjd(jd) == 40587.0

    def test_default_time_is_midnight(self) -> None:
        assert gregorian_to_jd(1970, 1, 1) == 2440587.5
        assert gregorian_to_jd(2000, 1, 1) == 2451544.5

    def test_mjd_zero_epoch_exact(self) -> None:
        # 1858-11-17 00:00:00 UTC defines MJD = 0.0 (JD = 2400000.5).
        jd = gregorian_to_jd(1858, 11, 17, 0, 0, 0.0)
        assert jd == 2400000.5
        assert jd_to_mjd(jd) == 0.0

    def test_dyadic_hours_exact(self) -> None:
        assert gregorian_to_jd(2000, 1, 1, 0, 0, 0.0) == 2451544.5
        assert gregorian_to_jd(2000, 1, 1, 6, 0, 0.0) == 2451544.75
        assert gregorian_to_jd(2000, 1, 1, 12, 0, 0.0) == 2451545.0
        assert gregorian_to_jd(2000, 1, 1, 18, 0, 0.0) == 2451545.25

    def test_meeus_1998_sputnik_example(self) -> None:
        # Meeus (1998), Example 7.a: 1957 Oct 4.81 UT -> JD 2436116.31
        # 0.81 day = 19h 26m 24s
        jd = gregorian_to_jd(1957, 10, 4, 19, 26, 24.0)
        assert jd == pytest.approx(2436116.31, abs=1e-12)

    def test_fractional_seconds(self) -> None:
        jd0 = gregorian_to_jd(2025, 6, 15, 12, 0, 0.0)
        jd1 = gregorian_to_jd(2025, 6, 15, 12, 0, 43.2)
        # 1 ULP of float64 JD (~2.46e6) is ~4.66e-10 days (~40 microseconds).
        assert (jd1 - jd0) * SECONDS_PER_DAY == pytest.approx(43.2, abs=1e-4)

    def test_leap_year_valid_and_non_leap_rejected(self) -> None:
        # 2024 is a leap year; 2000 is a 400-year leap year.
        jd_2024_feb28 = gregorian_to_jd(2024, 2, 28)
        jd_2024_feb29 = gregorian_to_jd(2024, 2, 29)
        jd_2024_mar01 = gregorian_to_jd(2024, 3, 1)
        assert jd_2024_feb29 - jd_2024_feb28 == 1.0
        assert jd_2024_mar01 - jd_2024_feb29 == 1.0
        assert gregorian_to_jd(2000, 2, 29) - gregorian_to_jd(2000, 2, 28) == 1.0

        # 2023 and 1900 are NOT leap years.
        with pytest.raises(ValueError):
            gregorian_to_jd(2023, 2, 29)
        with pytest.raises(ValueError):
            gregorian_to_jd(1900, 2, 29)
        with pytest.raises(ValueError):
            gregorian_to_jd(2100, 2, 29)

        assert gregorian_to_jd(2023, 3, 1) - gregorian_to_jd(2023, 2, 28) == 1.0

    @pytest.mark.parametrize(
        ("args",),
        [
            ((0, 1, 1),),
            ((10000, 1, 1),),
            ((2024, 0, 1),),
            ((2024, 13, 1),),
            ((2024, 4, 31),),
            ((2024, 1, 0),),
            ((2024, 1, 32),),
            ((2024, 1, 1, -1, 0, 0.0),),
            ((2024, 1, 1, 24, 0, 0.0),),
            ((2024, 1, 1, 0, -1, 0.0),),
            ((2024, 1, 1, 0, 60, 0.0),),
            ((2024, 1, 1, 0, 0, -0.001),),
            ((2024, 1, 1, 0, 0, 60.0),),
            ((2024, 1, 1, 0, 0, 61.0),),
        ],
    )
    def test_domain_errors(self, args: tuple[Any, ...]) -> None:
        with pytest.raises(ValueError):
            gregorian_to_jd(*args)


class TestMJDAndJulianEpoch:
    @pytest.mark.parametrize(
        ("jd", "expected_mjd"),
        [
            (2451545.0, 51544.5),
            (2440587.5, 40587.0),
            (2400000.5, 0.0),
            (2460000.0, 59999.5),
        ],
    )
    def test_jd_mjd_exact_round_trip(self, jd: float, expected_mjd: float) -> None:
        mjd = jd_to_mjd(jd)
        assert mjd == expected_mjd
        assert mjd_to_jd(mjd) == jd

    @pytest.mark.parametrize(
        ("jd", "expected_epoch"),
        [
            (2451545.0, 2000.0),
            (2433282.5, 1950.0),
            (2460676.25, 2025.0),
            (2451545.0 + 365.25, 2001.0),
        ],
    )
    def test_jd_julian_epoch_exact_round_trip(
        self, jd: float, expected_epoch: float
    ) -> None:
        epoch = jd_to_julian_epoch(jd)
        assert epoch == expected_epoch
        assert julian_epoch_to_jd(epoch) == jd

    def test_julian_epoch_arbitrary_round_trip(self) -> None:
        for jd in (2415020.0, 2445000.25, 2458849.75, 2461234.125):
            assert julian_epoch_to_jd(jd_to_julian_epoch(jd)) == pytest.approx(
                jd, abs=1e-9
            )


class TestSiderealTimeAndHourAngle:
    def test_gmst_at_j2000_exact(self) -> None:
        assert gmst_deg_from_jd(JD_J2000) == pytest.approx(280.46061837, abs=1e-12)

    def test_gmst_sidereal_day_advance(self) -> None:
        gmst0 = gmst_deg_from_jd(JD_J2000)
        gmst1 = gmst_deg_from_jd(JD_J2000 + 1.0)
        delta = (gmst1 - gmst0) % 360.0
        assert delta == pytest.approx(0.98564736629, abs=1e-9)

        # One mean sidereal day (~0.99726956633 solar days) returns to ~same GMST.
        # 1 ULP of float64 JD_J2000 (~4.66e-10 d) corresponds to ~1.7e-7 deg.
        sidereal_day_solar = 360.0 / 360.98564736629
        gmst_after_sidereal = gmst_deg_from_jd(JD_J2000 + sidereal_day_solar)
        diff = hour_angle_deg(gmst_after_sidereal, gmst0)
        assert abs(diff) < 1e-6

    def test_gmst_meeus_1998_examples(self) -> None:
        # Meeus (1998), Example 12.a: 1987-04-10 00:00:00 UT (JD = 2446895.5)
        # Expected GMST = 13h 10m 46.3668s = 197.693195 deg
        jd_a = gregorian_to_jd(1987, 4, 10, 0, 0, 0.0)
        assert jd_a == 2446895.5
        expected_a = (13.0 + 10.0 / 60.0 + 46.3668 / 3600.0) * 15.0
        assert gmst_deg_from_jd(jd_a) == pytest.approx(expected_a, abs=1e-5)

        # Meeus (1998), Example 12.b: 1987-04-10 19:21:00 UT (JD = 2446896.30625)
        # Expected GMST = 8h 34m 57.0896s = 128.737873 deg
        jd_b = gregorian_to_jd(1987, 4, 10, 19, 21, 0.0)
        assert jd_b == 2446896.30625
        expected_b = (8.0 + 34.0 / 60.0 + 57.0896 / 3600.0) * 15.0
        assert gmst_deg_from_jd(jd_b) == pytest.approx(expected_b, abs=1e-5)

    def test_gmst_range_and_zero_sign(self) -> None:
        for offset in (-100000.0, -365.25, -0.5, 0.0, 0.5, 10000.25, 100000.0):
            val = gmst_deg_from_jd(JD_J2000 + offset)
            assert 0.0 <= val < 360.0
            assert not (val == 0.0 and math.copysign(1.0, val) < 0.0)

    def test_local_sidereal_time_east_and_west(self) -> None:
        gmst = gmst_deg_from_jd(JD_J2000)
        assert local_sidereal_time_deg(JD_J2000, 0.0) == gmst

        # East longitude increases LST; West (negative) decreases LST.
        lst_east = local_sidereal_time_deg(JD_J2000, 30.0)
        assert lst_east == pytest.approx((gmst + 30.0) % 360.0, abs=1e-12)

        # Mauna Kea: -155.47 deg E == +204.53 deg E.
        lst_mk_neg = local_sidereal_time_deg(JD_J2000, -155.47)
        lst_mk_pos = local_sidereal_time_deg(JD_J2000, 204.53)
        assert lst_mk_neg == pytest.approx(lst_mk_pos, abs=1e-12)
        assert 0.0 <= lst_mk_neg < 360.0

        # Exact wrap to 0.0 has positive zero sign.
        lst_zero = local_sidereal_time_deg(JD_J2000, -gmst)
        assert lst_zero == 0.0
        assert math.copysign(1.0, lst_zero) > 0.0

    @pytest.mark.parametrize(
        ("lst", "ra", "expected"),
        [
            (100.0, 100.0, 0.0),
            (115.0, 100.0, 15.0),
            (85.0, 100.0, -15.0),
            (1.0, 359.0, 2.0),
            (359.0, 1.0, -2.0),
            (180.0, 0.0, -180.0),
            (0.0, 180.0, -180.0),
            (360.0, 0.0, 0.0),
            (540.0, 0.0, -180.0),
            (-180.0, 0.0, -180.0),
            (179.5, 0.0, 179.5),
            (-179.5, 0.0, -179.5),
        ],
    )
    def test_hour_angle_wrap(self, lst: float, ra: float, expected: float) -> None:
        ha = hour_angle_deg(lst, ra)
        assert -180.0 <= ha < 180.0
        assert ha == pytest.approx(expected, abs=1e-12)
        if expected == 0.0:
            assert math.copysign(1.0, ha) > 0.0

    def test_hour_angle_floating_boundary_never_reaches_plus_180(self) -> None:
        ha = hour_angle_deg(-180.0 - 1e-17, 0.0)
        assert ha == -180.0
        assert -180.0 <= ha < 180.0


class TestStrictGuards:
    @pytest.mark.parametrize("bad", [True, False, "2000", None, 2000.0])
    def test_gregorian_rejects_non_int_fields(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            gregorian_to_jd(bad, 1, 1)
        with pytest.raises(ValueError):
            gregorian_to_jd(2000, bad, 1)
        with pytest.raises(ValueError):
            gregorian_to_jd(2000, 1, bad)
        with pytest.raises(ValueError):
            gregorian_to_jd(2000, 1, 1, bad, 0, 0.0)
        with pytest.raises(ValueError):
            gregorian_to_jd(2000, 1, 1, 0, bad, 0.0)

    @pytest.mark.parametrize(
        "bad", [True, False, float("nan"), float("inf"), float("-inf"), "0", None]
    )
    def test_gregorian_rejects_bad_second(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            gregorian_to_jd(2000, 1, 1, 0, 0, bad)

    @pytest.mark.parametrize(
        "bad", [True, False, float("nan"), float("inf"), float("-inf"), "1.0", None]
    )
    def test_float_functions_reject_bool_non_finite_and_invalid_types(
        self, bad: Any
    ) -> None:
        with pytest.raises(ValueError):
            jd_to_mjd(bad)
        with pytest.raises(ValueError):
            mjd_to_jd(bad)
        with pytest.raises(ValueError):
            jd_to_julian_epoch(bad)
        with pytest.raises(ValueError):
            julian_epoch_to_jd(bad)
        with pytest.raises(ValueError):
            gmst_deg_from_jd(bad)
        with pytest.raises(ValueError):
            local_sidereal_time_deg(bad, 0.0)
        with pytest.raises(ValueError):
            local_sidereal_time_deg(JD_J2000, bad)
        with pytest.raises(ValueError):
            hour_angle_deg(bad, 0.0)
        with pytest.raises(ValueError):
            hour_angle_deg(0.0, bad)
