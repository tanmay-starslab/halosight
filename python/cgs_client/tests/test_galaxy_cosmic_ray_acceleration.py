"""Unit tests for SNR cosmic-ray acceleration physics (Bohm, LC83, Bell 2004, ZA07)."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client import galaxy_cosmic_ray_acceleration as cra
from cgs_client.galaxy_cosmic_ray_acceleration import (
    CM_PER_KM,
    C_CM_S,
    GAUSS_PER_UG,
    GEV_PER_TEV,
    JULIAN_YEAR_S,
    M_PROTON_G,
    ElectronCoolingBalance,
    SNRAccelerationRegime,
    bell04_amplified_bfield_ug,
    bohm_diffusion_coeff_cm2_s,
    dsa_acceleration_time_yr,
    dsa_power_law_index,
    electron_cooling_balance,
    electron_synchrotron_cooling_time_yr,
    lagage_cesarsky83_max_energy_tev,
    snr_acceleration_regime,
    synchrotron_characteristic_photon_energy_kev,
    synchrotron_cutoff_photon_energy_kev,
    synchrotron_loss_limited_electron_emax_tev,
)


class TestBohmDiffusion:
    """Tests for Bohm spatial diffusion coefficient."""

    def test_canonical_1gev_1ug_value(self) -> None:
        # In Gaussian CGS, e_esu = 10^-1 * c * e_C and erg/eV = 10^7 * e_C,
        # so D_B(1 GeV, 1 uG, Z=1, eta=1) == 1e23 / 3 cm^2/s identically.
        d_b = bohm_diffusion_coeff_cm2_s(1.0, 1.0)
        assert d_b == pytest.approx(1.0e23 / 3.0, rel=1e-13)

    def test_linear_energy_and_eta_scaling(self) -> None:
        d_base = bohm_diffusion_coeff_cm2_s(10.0, 5.0)
        d_e = bohm_diffusion_coeff_cm2_s(35.0, 5.0)
        d_eta = bohm_diffusion_coeff_cm2_s(10.0, 5.0, eta_bohm=4.2)
        assert d_e / d_base == pytest.approx(3.5, rel=1e-14)
        assert d_eta / d_base == pytest.approx(4.2, rel=1e-14)

    def test_inverse_bfield_and_charge_scaling(self) -> None:
        d_base = bohm_diffusion_coeff_cm2_s(1000.0, 10.0)
        d_b = bohm_diffusion_coeff_cm2_s(1000.0, 100.0)
        d_z = bohm_diffusion_coeff_cm2_s(1000.0, 10.0, charge_z=26.0)
        assert d_b / d_base == pytest.approx(0.1, rel=1e-14)
        assert d_z / d_base == pytest.approx(1.0 / 26.0, rel=1e-14)


class TestDSAAccelerationAndLagageCesarsky83:
    """Tests for Lagage & Cesarsky (1983) DSA acceleration time and E_max."""

    def test_strong_shock_prefactor_is_20(self) -> None:
        e_gev = 1_000.0
        b_ug = 100.0
        v_kms = 5_000.0
        d_b = bohm_diffusion_coeff_cm2_s(e_gev, b_ug)
        v_cm_s = v_kms * CM_PER_KM
        expected_yr = (20.0 * d_b / (v_cm_s * v_cm_s)) / JULIAN_YEAR_S
        assert dsa_acceleration_time_yr(e_gev, b_ug, v_kms) == pytest.approx(
            expected_yr, rel=1e-14
        )

    @pytest.mark.parametrize("compression_r", [1.5, 2.5, 4.0, 6.0, 7.0])
    def test_general_compression_ratio_prefactor(self, compression_r: float) -> None:
        d_b = bohm_diffusion_coeff_cm2_s(500.0, 20.0, charge_z=2.0, eta_bohm=1.5)
        v_cm_s = 3_000.0 * CM_PER_KM
        prefactor = 3.0 * compression_r * (compression_r + 1.0) / (compression_r - 1.0)
        expected_yr = (prefactor * d_b / (v_cm_s * v_cm_s)) / JULIAN_YEAR_S
        actual = dsa_acceleration_time_yr(
            500.0,
            20.0,
            3_000.0,
            charge_z=2.0,
            eta_bohm=1.5,
            compression_r=compression_r,
        )
        assert actual == pytest.approx(expected_yr, rel=1e-14)

    @pytest.mark.parametrize(
        ("b_ug", "v_kms", "age_yr", "charge_z", "eta_bohm", "compression_r"),
        [
            (3.0, 5_000.0, 1_000.0, 1.0, 1.0, 4.0),
            (100.0, 5_000.0, 1_000.0, 1.0, 1.0, 4.0),
            (250.0, 8_000.0, 350.0, 26.0, 2.0, 4.0),
            (15.0, 2_000.0, 5_000.0, 2.0, 0.5, 7.0),
            (50.0, 3_500.0, 200.0, 6.0, 3.0, 2.5),
        ],
    )
    def test_exact_round_trip_with_dsa_time(
        self,
        b_ug: float,
        v_kms: float,
        age_yr: float,
        charge_z: float,
        eta_bohm: float,
        compression_r: float,
    ) -> None:
        e_max_tev = lagage_cesarsky83_max_energy_tev(
            b_ug,
            v_kms,
            age_yr,
            charge_z=charge_z,
            eta_bohm=eta_bohm,
            compression_r=compression_r,
        )
        t_roundtrip_yr = dsa_acceleration_time_yr(
            e_max_tev * GEV_PER_TEV,
            b_ug,
            v_kms,
            charge_z=charge_z,
            eta_bohm=eta_bohm,
            compression_r=compression_r,
        )
        assert t_roundtrip_yr == pytest.approx(age_yr, rel=1e-13)

    def test_classic_ism_vs_amplified_snr_benchmarks(self) -> None:
        # Unamplified ISM field (~3 uG): Lagage & Cesarsky (1983) limit ~35 TeV
        e_ism = lagage_cesarsky83_max_energy_tev(3.0, 5_000.0, 1_000.0)
        assert 30.0 < e_ism < 40.0

        # Amplified field (~100 uG): reaches ~1 PeV (1000 TeV)
        e_amp = lagage_cesarsky83_max_energy_tev(100.0, 5_000.0, 1_000.0)
        assert 1_000.0 < e_amp < 1_500.0
        assert e_amp / e_ism == pytest.approx(100.0 / 3.0, rel=1e-14)

    def test_emax_scaling_relations(self) -> None:
        e0 = lagage_cesarsky83_max_energy_tev(10.0, 2_000.0, 500.0)
        assert lagage_cesarsky83_max_energy_tev(20.0, 2_000.0, 500.0) / e0 == pytest.approx(
            2.0, rel=1e-14
        )
        assert lagage_cesarsky83_max_energy_tev(10.0, 4_000.0, 500.0) / e0 == pytest.approx(
            4.0, rel=1e-14
        )
        assert lagage_cesarsky83_max_energy_tev(10.0, 2_000.0, 1_500.0) / e0 == pytest.approx(
            3.0, rel=1e-14
        )
        assert lagage_cesarsky83_max_energy_tev(
            10.0, 2_000.0, 500.0, charge_z=26.0
        ) / e0 == pytest.approx(26.0, rel=1e-14)
        assert lagage_cesarsky83_max_energy_tev(
            10.0, 2_000.0, 500.0, eta_bohm=5.0
        ) / e0 == pytest.approx(0.2, rel=1e-14)


class TestBell04MagneticFieldAmplification:
    """Tests for Bell (2004) non-resonant cosmic-ray-current B-field saturation."""

    def test_young_snr_benchmark_100_to_500_ug(self) -> None:
        b_young = bell04_amplified_bfield_ug(1.0, 5_000.0, xi_cr=0.1)
        assert 100.0 <= b_young <= 500.0
        assert b_young == pytest.approx(110.766, rel=1e-3)

        b_fast = bell04_amplified_bfield_ug(1.0, 10_000.0, xi_cr=0.1)
        assert 100.0 <= b_fast <= 500.0

    def test_exact_energy_density_saturation_identity(self) -> None:
        n_h = 2.5
        v_kms = 6_000.0
        xi_cr = 0.15
        mu_h = 1.4
        b_ug = bell04_amplified_bfield_ug(n_h, v_kms, xi_cr=xi_cr, mu_h=mu_h)
        b_gauss = b_ug * GAUSS_PER_UG
        lhs = (b_gauss * b_gauss) / (4.0 * math.pi)
        rho_0 = mu_h * M_PROTON_G * n_h
        v_cm_s = v_kms * CM_PER_KM
        rhs = xi_cr * rho_0 * (v_cm_s**3) / C_CM_S
        assert lhs == pytest.approx(rhs, rel=1e-13)

    def test_scaling_exponents(self) -> None:
        b0 = bell04_amplified_bfield_ug(1.0, 2_000.0, xi_cr=0.1, mu_h=1.4)
        # B ~ n_H^(1/2)
        assert bell04_amplified_bfield_ug(4.0, 2_000.0, xi_cr=0.1, mu_h=1.4) / b0 == pytest.approx(
            2.0, rel=1e-14
        )
        # B ~ v_s^(3/2)
        assert bell04_amplified_bfield_ug(1.0, 8_000.0, xi_cr=0.1, mu_h=1.4) / b0 == pytest.approx(
            8.0, rel=1e-14
        )
        # B ~ xi_cr^(1/2)
        assert bell04_amplified_bfield_ug(1.0, 2_000.0, xi_cr=0.4, mu_h=1.4) / b0 == pytest.approx(
            2.0, rel=1e-14
        )
        # B ~ mu_h^(1/2)
        assert bell04_amplified_bfield_ug(1.0, 2_000.0, xi_cr=0.1, mu_h=5.6) / b0 == pytest.approx(
            2.0, rel=1e-14
        )


class TestSynchrotronElectronLimitsAndCutoff:
    """Tests for Zirakashvili & Aharonian (2007) electron E_max and X-ray cutoff."""

    def test_synchrotron_cooling_time_benchmark(self) -> None:
        # At E = 1 TeV, B = 100 uG: t_syn ~ 1253 yr
        t_syn = electron_synchrotron_cooling_time_yr(1_000.0, 100.0)
        assert 1_240.0 < t_syn < 1_265.0
        # t_syn ~ B^-2 E^-1
        assert electron_synchrotron_cooling_time_yr(2_000.0, 100.0) / t_syn == pytest.approx(
            0.5, rel=1e-14
        )
        assert electron_synchrotron_cooling_time_yr(1_000.0, 200.0) / t_syn == pytest.approx(
            0.25, rel=1e-14
        )

    @pytest.mark.parametrize(
        ("v_kms", "b_ug", "eta_bohm"),
        [
            (3_000.0, 100.0, 1.0),
            (5_000.0, 250.0, 1.5),
            (1_500.0, 10.0, 0.8),
            (8_000.0, 500.0, 2.5),
        ],
    )
    def test_electron_emax_exact_timescale_balance(
        self, v_kms: float, b_ug: float, eta_bohm: float
    ) -> None:
        emax_tev = synchrotron_loss_limited_electron_emax_tev(
            v_kms, b_ug, eta_bohm=eta_bohm
        )
        t_acc = dsa_acceleration_time_yr(
            emax_tev * GEV_PER_TEV, b_ug, v_kms, eta_bohm=eta_bohm, compression_r=4.0
        )
        t_syn = electron_synchrotron_cooling_time_yr(emax_tev * GEV_PER_TEV, b_ug)
        assert t_acc == pytest.approx(t_syn, rel=1e-13)

    def test_electron_emax_vs_over_sqrt_b_scaling(self) -> None:
        e0 = synchrotron_loss_limited_electron_emax_tev(3_000.0, 100.0, eta_bohm=1.0)
        # Linear in v_s
        assert synchrotron_loss_limited_electron_emax_tev(
            6_000.0, 100.0, eta_bohm=1.0
        ) / e0 == pytest.approx(2.0, rel=1e-14)
        # Inverse square root in B
        assert synchrotron_loss_limited_electron_emax_tev(
            3_000.0, 400.0, eta_bohm=1.0
        ) / e0 == pytest.approx(0.5, rel=1e-14)
        # Inverse square root in eta_B
        assert synchrotron_loss_limited_electron_emax_tev(
            3_000.0, 100.0, eta_bohm=4.0
        ) / e0 == pytest.approx(0.5, rel=1e-14)

    def test_characteristic_photon_energy_is_b_independent_and_scales_as_v2(self) -> None:
        v_kms = 4_000.0
        hnu_values = [
            synchrotron_characteristic_photon_energy_kev(
                synchrotron_loss_limited_electron_emax_tev(v_kms, b_ug),
                b_ug,
            )
            for b_ug in (1.0, 10.0, 100.0, 1_000.0, 10_000.0)
        ]
        for hnu in hnu_values[1:]:
            assert hnu == pytest.approx(hnu_values[0], rel=1e-13)

        hnu_double_v = synchrotron_characteristic_photon_energy_kev(
            synchrotron_loss_limited_electron_emax_tev(2.0 * v_kms, 100.0),
            100.0,
        )
        assert hnu_double_v / hnu_values[0] == pytest.approx(4.0, rel=1e-13)

    def test_za07_cutoff_reference_and_scaling(self) -> None:
        assert synchrotron_cutoff_photon_energy_kev(3_000.0, eta_bohm=1.0) == pytest.approx(
            0.55, rel=1e-15
        )
        assert synchrotron_cutoff_photon_energy_kev(6_000.0, eta_bohm=1.0) == pytest.approx(
            2.20, rel=1e-15
        )
        assert synchrotron_cutoff_photon_energy_kev(3_000.0, eta_bohm=2.0) == pytest.approx(
            0.275, rel=1e-15
        )


class TestPowerLawAndDataclasses:
    """Tests for DSA spectral index and frozen dataclass summaries."""

    def test_dsa_power_law_index(self) -> None:
        assert dsa_power_law_index(4.0) == pytest.approx(2.0, rel=1e-15)
        assert dsa_power_law_index(2.0) == pytest.approx(4.0, rel=1e-15)
        assert dsa_power_law_index(7.0) == pytest.approx(1.5, rel=1e-15)

    def test_electron_cooling_balance_dataclass(self) -> None:
        bal = electron_cooling_balance(3_000.0, 100.0, eta_bohm=1.0)
        assert isinstance(bal, ElectronCoolingBalance)
        assert bal.za07_cutoff_kev == pytest.approx(0.55, rel=1e-15)
        t_acc = dsa_acceleration_time_yr(bal.emax_tev * GEV_PER_TEV, 100.0, 3_000.0)
        assert bal.balance_time_yr == pytest.approx(t_acc, rel=1e-13)
        with pytest.raises(FrozenInstanceError):
            bal.emax_tev = 0.0  # type: ignore[misc]

    def test_snr_acceleration_regime_bell_default_and_override(self) -> None:
        # Young SNR: Bell-amplified field makes electrons synchrotron-limited
        reg = snr_acceleration_regime(1.0, 5_000.0, 1_000.0)
        assert isinstance(reg, SNRAccelerationRegime)
        assert reg.b_ug == pytest.approx(reg.b_bell_ug, rel=1e-15)
        assert reg.is_electron_synchrotron_limited is True
        assert reg.electron_emax_eff_tev == pytest.approx(
            reg.electron_emax_syn_tev, rel=1e-15
        )
        assert reg.dsa_spectral_index == pytest.approx(2.0, rel=1e-15)
        with pytest.raises(FrozenInstanceError):
            reg.b_ug = 1.0  # type: ignore[misc]

        # Override with weak field and very young age: age-limited electrons
        reg_age = snr_acceleration_regime(1.0, 5_000.0, 5.0, b_ug=3.0)
        assert reg_age.b_ug == pytest.approx(3.0, rel=1e-15)
        assert reg_age.b_bell_ug > 100.0
        assert reg_age.is_electron_synchrotron_limited is False
        assert reg_age.electron_emax_eff_tev < reg_age.electron_emax_syn_tev

    def test_snr_regime_heavy_ion_charge_does_not_scale_electrons(self) -> None:
        reg_p = snr_acceleration_regime(1.0, 5_000.0, 5.0, b_ug=3.0, charge_z=1.0)
        reg_fe = snr_acceleration_regime(1.0, 5_000.0, 5.0, b_ug=3.0, charge_z=26.0)
        assert reg_fe.proton_emax_tev / reg_p.proton_emax_tev == pytest.approx(
            26.0, rel=1e-14
        )
        assert reg_fe.electron_emax_eff_tev == pytest.approx(
            reg_p.electron_emax_eff_tev, rel=1e-14
        )


class TestValidationAndExports:
    """Strict input validation and module contract checks."""

    @pytest.mark.parametrize(
        "bad_val", [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "10"]
    )
    def test_rejects_invalid_positive_inputs(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            bohm_diffusion_coeff_cm2_s(bad_val, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            bohm_diffusion_coeff_cm2_s(10.0, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            bohm_diffusion_coeff_cm2_s(10.0, 10.0, charge_z=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            bohm_diffusion_coeff_cm2_s(10.0, 10.0, eta_bohm=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            dsa_acceleration_time_yr(10.0, 10.0, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            lagage_cesarsky83_max_energy_tev(10.0, 5_000.0, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            bell04_amplified_bfield_ug(bad_val, 5_000.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            bell04_amplified_bfield_ug(1.0, 5_000.0, mu_h=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            synchrotron_loss_limited_electron_emax_tev(bad_val, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            synchrotron_cutoff_photon_energy_kev(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            electron_synchrotron_cooling_time_yr(bad_val, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            synchrotron_characteristic_photon_energy_kev(bad_val, 100.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_r", [1.0, 0.99, 0.0, -4.0, float("nan"), float("inf"), True])
    def test_rejects_invalid_compression_ratio(self, bad_r: object) -> None:
        with pytest.raises(ValueError):
            dsa_acceleration_time_yr(
                100.0, 10.0, 5_000.0, compression_r=bad_r  # type: ignore[arg-type]
            )
        with pytest.raises(ValueError):
            lagage_cesarsky83_max_energy_tev(
                10.0, 5_000.0, 1_000.0, compression_r=bad_r  # type: ignore[arg-type]
            )
        with pytest.raises(ValueError):
            dsa_power_law_index(bad_r)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_xi", [0.0, -0.1, 1.0001, 2.0, float("nan"), float("inf"), True])
    def test_rejects_invalid_xi_cr(self, bad_xi: object) -> None:
        with pytest.raises(ValueError):
            bell04_amplified_bfield_ug(1.0, 5_000.0, xi_cr=bad_xi)  # type: ignore[arg-type]

    def test_xi_cr_upper_boundary_allowed(self) -> None:
        b_full = bell04_amplified_bfield_ug(1.0, 5_000.0, xi_cr=1.0)
        b_tenth = bell04_amplified_bfield_ug(1.0, 5_000.0, xi_cr=0.1)
        assert b_full / b_tenth == pytest.approx(math.sqrt(10.0), rel=1e-14)

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError):
            bohm_diffusion_coeff_cm2_s(1e300, 1e-300)
        with pytest.raises(ValueError):
            synchrotron_cutoff_photon_energy_kev(1e200)

    def test_all_exports_exist(self) -> None:
        for name in cra.__all__:
            assert hasattr(cra, name), f"Missing export: {name}"
