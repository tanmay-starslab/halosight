"""Tests for cgs_client.xray_absorption."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.xray_absorption import (
    CLASSICAL_ELECTRON_RADIUS_CM,
    HC_KEV_ANGSTROM,
    MM83_E_MAX_KEV,
    MM83_E_MIN_KEV,
    MM83_TABLE2,
    NH_PER_AV_GUVER09_CM2,
    NH_PER_EBV_BOHLIN78_CM2,
    WHIM_XRAY_LINES,
    morrison_mccammon83_cross_section_cm2,
    nh_from_av_cm2,
    nh_from_optical_ebv_cm2,
    wavelength_angstrom_to_xray_energy_kev,
    xray_energy_kev_to_wavelength_angstrom,
    xray_line_thin_column_cm2,
    xray_line_thin_ew_milliangstrom,
    xray_photoelectric_transmission,
)


class TestEnergyWavelengthConversion:
    """Exact SI 2019 / CODATA keV <-> Angstrom conversions."""

    def test_hc_constant_value(self) -> None:
        assert HC_KEV_ANGSTROM == pytest.approx(12.398419843320026, rel=1e-12)

    @pytest.mark.parametrize("energy_kev", [0.03, 0.25, 0.574, 1.0, 6.4, 10.0, 100.0])
    def test_round_trip_energy_to_wavelength(self, energy_kev: float) -> None:
        lam = xray_energy_kev_to_wavelength_angstrom(energy_kev)
        recovered = wavelength_angstrom_to_xray_energy_kev(lam)
        assert recovered == pytest.approx(energy_kev, rel=1e-14)

    def test_canonical_xray_lines(self) -> None:
        # O VII He-alpha at 21.602 A -> ~0.57395 keV
        assert wavelength_angstrom_to_xray_energy_kev(21.602) == pytest.approx(0.573947775, rel=1e-6)
        # 1 keV -> ~12.3984 A
        assert xray_energy_kev_to_wavelength_angstrom(1.0) == pytest.approx(12.398419843320026, rel=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1.0"])
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            xray_energy_kev_to_wavelength_angstrom(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            wavelength_angstrom_to_xray_energy_kev(bad)  # type: ignore[arg-type]


class TestMorrisonMcCammon83:
    """Morrison & McCammon (1983, ApJ 270, 119, Table 2) cross-section fit."""

    def test_table2_structure_and_contiguity(self) -> None:
        assert len(MM83_TABLE2) == 14
        assert MM83_TABLE2[0].e_min_kev == MM83_E_MIN_KEV
        assert MM83_TABLE2[-1].e_max_kev == MM83_E_MAX_KEV
        for prev, nxt in zip(MM83_TABLE2, MM83_TABLE2[1:]):
            assert prev.e_max_kev == nxt.e_min_kev
            assert prev.e_min_kev < prev.e_max_kev

    def test_interval_dataclass_is_frozen(self) -> None:
        with pytest.raises(FrozenInstanceError):
            MM83_TABLE2[0].c0 = 0.0  # type: ignore[misc]

    def test_positive_across_entire_domain(self) -> None:
        # Dense grid across [0.03, 10.0] keV including all interval boundaries
        energies = [MM83_E_MIN_KEV + i * (MM83_E_MAX_KEV - MM83_E_MIN_KEV) / 500 for i in range(501)]
        energies.extend(interval.e_min_kev for interval in MM83_TABLE2)
        energies.append(MM83_E_MAX_KEV)
        for e in energies:
            sigma = morrison_mccammon83_cross_section_cm2(e)
            assert math.isfinite(sigma)
            assert sigma > 0.0

    def test_benchmark_1kev_cross_section(self) -> None:
        # Table 2 interval [0.867, 1.303]: (120.6 + 169.3 - 47.7) * 1e-24 = 2.422e-22 cm^2
        sigma_1kev = morrison_mccammon83_cross_section_cm2(1.0)
        assert sigma_1kev == pytest.approx(2.422e-22, rel=1e-12)
        assert 2.0e-22 < sigma_1kev < 2.6e-22

    def test_continuity_at_0100_kev_knot(self) -> None:
        eps = 1e-9
        below = morrison_mccammon83_cross_section_cm2(0.100 - eps)
        at_knot = morrison_mccammon83_cross_section_cm2(0.100)
        assert at_knot == pytest.approx(below, rel=1e-3)

    @pytest.mark.parametrize(
        ("edge_kev", "min_jump_ratio"),
        [
            (0.284, 1.10),  # C K-edge
            (0.400, 1.03),  # N K-edge
            (0.532, 1.60),  # O K-edge (~1.69x)
            (0.707, 1.08),  # Fe L-edge
            (0.867, 1.12),  # Ne K-edge
            (1.303, 1.05),  # Mg K-edge
            (1.840, 1.08),  # Si K-edge
            (2.471, 1.07),  # S K-edge
            (3.210, 1.02),  # Ar K-edge
            (4.038, 1.01),  # Ca K-edge
            (7.111, 1.80),  # Fe K-edge (~1.87x)
            (8.331, 1.02),  # Ni K-edge
        ],
    )
    def test_physical_absorption_edge_jumps(self, edge_kev: float, min_jump_ratio: float) -> None:
        eps = 1e-7
        below = morrison_mccammon83_cross_section_cm2(edge_kev - eps)
        at_edge = morrison_mccammon83_cross_section_cm2(edge_kev)
        above = morrison_mccammon83_cross_section_cm2(edge_kev + eps)
        assert at_edge / below > min_jump_ratio
        assert above == pytest.approx(at_edge, rel=1e-4)

    def test_smooth_decrease_within_interval(self) -> None:
        # Between Ca K (4.038) and Fe K (7.111), cross section decreases with energy
        s1 = morrison_mccammon83_cross_section_cm2(4.5)
        s2 = morrison_mccammon83_cross_section_cm2(5.5)
        s3 = morrison_mccammon83_cross_section_cm2(7.0)
        assert s1 > s2 > s3 > 0.0

    @pytest.mark.parametrize("bad", [0.0299, 10.0001, 0.0, -1.0, math.nan, math.inf, True, False])
    def test_rejects_out_of_range_and_invalid(self, bad: object) -> None:
        with pytest.raises(ValueError):
            morrison_mccammon83_cross_section_cm2(bad)  # type: ignore[arg-type]


class TestPhotoelectricTransmission:
    """Soft X-ray photoelectric transmission T(E_obs) = exp(-N_H * sigma(E_obs*(1+z)))."""

    def test_zero_column_exact_unity(self) -> None:
        assert xray_photoelectric_transmission(1.0, 0.0) == 1.0
        assert xray_photoelectric_transmission(0.5, 0.0, redshift=1.5) == 1.0

    def test_monotonic_with_column_density(self) -> None:
        t0 = xray_photoelectric_transmission(1.0, 0.0)
        t1 = xray_photoelectric_transmission(1.0, 1e21)
        t2 = xray_photoelectric_transmission(1.0, 1e22)
        t3 = xray_photoelectric_transmission(1.0, 1e23)
        assert t0 == 1.0
        assert 0.0 < t3 < t2 < t1 < t0
        assert t1 == pytest.approx(math.exp(-1e21 * 2.422e-22), rel=1e-12)

    def test_redshift_rest_frame_equivalence(self) -> None:
        z = 0.5
        e_obs = 1.0
        nh = 5e21
        t_redshifted = xray_photoelectric_transmission(e_obs, nh, redshift=z)
        t_rest = xray_photoelectric_transmission(e_obs * (1.0 + z), nh, redshift=0.0)
        assert t_redshifted == pytest.approx(t_rest, rel=1e-15)
        # Higher rest-frame energy (1.5 keV vs 1.0 keV) has smaller sigma -> higher transmission
        assert t_redshifted > xray_photoelectric_transmission(e_obs, nh, redshift=0.0)

    def test_extreme_optical_depth_underflows_cleanly(self) -> None:
        assert xray_photoelectric_transmission(0.5, 1e26) == 0.0

    def test_rest_frame_energy_bounds_enforced(self) -> None:
        # E_obs = 6.0 keV at z = 1.0 -> E_rest = 12.0 keV > 10.0 keV
        with pytest.raises(ValueError):
            xray_photoelectric_transmission(6.0, 1e21, redshift=1.0)
        # E_obs = 0.02 keV at z = 0.0 -> E_rest = 0.02 keV < 0.03 keV
        with pytest.raises(ValueError):
            xray_photoelectric_transmission(0.02, 1e21, redshift=0.0)
        # E_obs = 0.02 keV at z = 1.0 -> E_rest = 0.04 keV (valid!)
        assert 0.0 < xray_photoelectric_transmission(0.02, 1e19, redshift=1.0) < 1.0

    def test_rejects_invalid_inputs(self) -> None:
        with pytest.raises(ValueError):
            xray_photoelectric_transmission(1.0, -1e20)
        with pytest.raises(ValueError):
            xray_photoelectric_transmission(1.0, 1e20, redshift=-0.1)
        with pytest.raises(ValueError):
            xray_photoelectric_transmission(True, 1e20)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            xray_photoelectric_transmission(1.0, False)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            xray_photoelectric_transmission(1.0, 1e20, redshift=True)  # type: ignore[arg-type]


class TestWHIMXRayLineDiagnostics:
    """Optically-thin WHIM/CGM X-ray absorption line diagnostics."""

    def test_whim_catalog_contents_and_immutability(self) -> None:
        assert set(WHIM_XRAY_LINES.keys()) == {"O VII", "O VIII", "C VI", "Ne IX"}
        ovii = WHIM_XRAY_LINES["O VII"]
        assert ovii.lambda_rest_angstrom == 21.602
        assert ovii.f_osc == 0.696
        assert ovii.energy_rest_kev == pytest.approx(wavelength_angstrom_to_xray_energy_kev(21.602), rel=1e-14)
        assert WHIM_XRAY_LINES["O VIII"].lambda_rest_angstrom == 18.969
        assert WHIM_XRAY_LINES["O VIII"].f_osc == 0.416
        assert WHIM_XRAY_LINES["C VI"].lambda_rest_angstrom == 33.736
        assert WHIM_XRAY_LINES["C VI"].f_osc == 0.416
        assert WHIM_XRAY_LINES["Ne IX"].lambda_rest_angstrom == 13.447
        assert WHIM_XRAY_LINES["Ne IX"].f_osc == 0.724

        with pytest.raises(TypeError):
            WHIM_XRAY_LINES["Fe XVII"] = ovii  # type: ignore[index]
        with pytest.raises(FrozenInstanceError):
            ovii.f_osc = 1.0  # type: ignore[misc]

    def test_ovii_benchmark_ew_per_1e15(self) -> None:
        # Standard Bregman (2007) / Nicastro+18 benchmark:
        # W_lambda(O VII He-alpha) ~ 2.88 mA per 10^15 cm^-2
        ovii = WHIM_XRAY_LINES["O VII"]
        ew = xray_line_thin_ew_milliangstrom(1e15, ovii.lambda_rest_angstrom, ovii.f_osc)
        expected = math.pi * CLASSICAL_ELECTRON_RADIUS_CM * 1e-5 * 1e15 * 0.696 * (21.602**2)
        assert ew == pytest.approx(expected, rel=1e-14)
        assert ew == pytest.approx(2.875, rel=1e-3)

    @pytest.mark.parametrize("ion", ["O VII", "O VIII", "C VI", "Ne IX"])
    @pytest.mark.parametrize("n_ion", [1e14, 1e15, 3.5e16])
    def test_exact_round_trip_all_whim_lines(self, ion: str, n_ion: float) -> None:
        spec = WHIM_XRAY_LINES[ion]
        ew = xray_line_thin_ew_milliangstrom(n_ion, spec.lambda_rest_angstrom, spec.f_osc)
        n_back = xray_line_thin_column_cm2(ew, spec.lambda_rest_angstrom, spec.f_osc)
        assert n_back == pytest.approx(n_ion, rel=1e-14)

    def test_zero_column_and_zero_ew(self) -> None:
        assert xray_line_thin_column_cm2(0.0, 21.602, 0.696) == 0.0
        assert xray_line_thin_ew_milliangstrom(0.0, 21.602, 0.696) == 0.0

    def test_rejects_invalid_inputs(self) -> None:
        with pytest.raises(ValueError):
            xray_line_thin_column_cm2(-1.0, 21.602, 0.696)
        with pytest.raises(ValueError):
            xray_line_thin_column_cm2(2.0, 0.0, 0.696)
        with pytest.raises(ValueError):
            xray_line_thin_column_cm2(2.0, 21.602, 0.0)
        with pytest.raises(ValueError):
            xray_line_thin_ew_milliangstrom(-1e15, 21.602, 0.696)
        with pytest.raises(ValueError):
            xray_line_thin_ew_milliangstrom(True, 21.602, 0.696)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            xray_line_thin_column_cm2(2.0, 21.602, False)  # type: ignore[arg-type]


class TestOpticalExtinctionToNH:
    """Bohlin, Savage & Drake (1978) and Güver & Özel (2009) N_H conversions."""

    def test_ebv_default_and_custom_ratio(self) -> None:
        assert nh_from_optical_ebv_cm2(0.0) == 0.0
        assert nh_from_optical_ebv_cm2(1.0) == pytest.approx(NH_PER_EBV_BOHLIN78_CM2, rel=1e-14)
        assert nh_from_optical_ebv_cm2(0.1) == pytest.approx(5.8e20, rel=1e-14)
        assert nh_from_optical_ebv_cm2(0.5, ratio_cm2_per_mag=6.8e21) == pytest.approx(3.4e21, rel=1e-14)

    def test_av_default_and_custom_ratio(self) -> None:
        assert nh_from_av_cm2(0.0) == 0.0
        assert nh_from_av_cm2(1.0) == pytest.approx(NH_PER_AV_GUVER09_CM2, rel=1e-14)
        assert nh_from_av_cm2(2.0) == pytest.approx(4.42e21, rel=1e-14)
        assert nh_from_av_cm2(1.0, ratio_cm2_per_mag=1.8e21) == pytest.approx(1.8e21, rel=1e-14)

    def test_rejects_invalid_inputs(self) -> None:
        with pytest.raises(ValueError):
            nh_from_optical_ebv_cm2(-0.1)
        with pytest.raises(ValueError):
            nh_from_optical_ebv_cm2(0.1, ratio_cm2_per_mag=0.0)
        with pytest.raises(ValueError):
            nh_from_optical_ebv_cm2(True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nh_from_av_cm2(-0.5)
        with pytest.raises(ValueError):
            nh_from_av_cm2(0.5, ratio_cm2_per_mag=-1.0)
        with pytest.raises(ValueError):
            nh_from_av_cm2(False)  # type: ignore[arg-type]
