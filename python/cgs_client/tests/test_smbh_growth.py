"""Tests for cosmological SMBH growth, Sołtan (1982) argument & high-z seed mass module."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client import smbh_growth
from cgs_client.smbh_growth import (
    C_CM_S,
    DEFAULT_DUTY_CYCLE,
    DEFAULT_EDDINGTON_RATIO,
    DEFAULT_EFFICIENCY_ETA,
    DEFAULT_MU_E,
    G_CGS,
    MAX_GROWTH_EFOLDINGS,
    MPC_CM,
    MP_G,
    MSUN_G,
    MYR_S,
    SIGMA_T_CM2,
    T_EDD_PURE_H_MYR,
    SMBHSeedGrowthSummary,
    Soltan82Summary,
    eddington_grown_bh_mass_msun,
    growth_time_required_myr,
    required_seed_mass_msun,
    salpeter_efolding_time_myr,
    soltan82_bh_mass_density_msun_mpc3,
    soltan82_mean_radiative_efficiency,
    summarize_smbh_growth,
    summarize_soltan82,
)


class TestPhysicalConstantsAndSalpeterTime:
    """Verify CGS constants and Salpeter (1964) e-folding timescale."""

    def test_pure_hydrogen_eddington_time_benchmark(self) -> None:
        expected = (SIGMA_T_CM2 * C_CM_S) / (4.0 * math.pi * G_CGS * MP_G * MYR_S)
        assert math.isclose(T_EDD_PURE_H_MYR, expected, rel_tol=1e-12)
        assert 450.0 < T_EDD_PURE_H_MYR < 451.0

    def test_salpeter_time_canonical_benchmarks(self) -> None:
        # Pure hydrogen (mu_e = 1.0): t_e = (0.1 / 0.9) * 450.49 Myr ~ 50.05 Myr
        t_e_pure_h = salpeter_efolding_time_myr(0.1, eddington_ratio=1.0, duty_cycle=1.0, mu_e=1.0)
        assert 49.5 < t_e_pure_h < 50.5

        # Ionized cosmic H+He plasma (default mu_e = 1.17): t_e ~ 42.78 Myr
        t_e_default = salpeter_efolding_time_myr()
        assert math.isclose(t_e_default, t_e_pure_h / DEFAULT_MU_E, rel_tol=1e-12)
        assert 42.0 < t_e_default < 43.5

    def test_salpeter_time_parameter_scalings(self) -> None:
        t_base = salpeter_efolding_time_myr(0.1, eddington_ratio=1.0, duty_cycle=1.0, mu_e=1.17)

        # Inversely proportional to eddington_ratio
        t_super = salpeter_efolding_time_myr(0.1, eddington_ratio=2.0, duty_cycle=1.0, mu_e=1.17)
        assert math.isclose(t_super, 0.5 * t_base, rel_tol=1e-12)

        # Inversely proportional to duty_cycle
        t_half_duty = salpeter_efolding_time_myr(0.1, eddington_ratio=1.0, duty_cycle=0.5, mu_e=1.17)
        assert math.isclose(t_half_duty, 2.0 * t_base, rel_tol=1e-12)

        # Scales as eta / (1 - eta)
        t_spin = salpeter_efolding_time_myr(0.3, eddington_ratio=1.0, duty_cycle=1.0, mu_e=1.17)
        expected_ratio = (0.3 / 0.7) / (0.1 / 0.9)
        assert math.isclose(t_spin / t_base, expected_ratio, rel_tol=1e-12)


class TestEddingtonGrowthAndSeedMass:
    """Verify exponential growth, seed mass inversion, and growth time."""

    def test_zero_growth_time_preserves_mass(self) -> None:
        assert eddington_grown_bh_mass_msun(1.0e4, 0.0) == 1.0e4
        assert required_seed_mass_msun(1.0e9, 0.0) == 1.0e9
        assert growth_time_required_myr(1.0e6, 1.0e6) == 0.0

    def test_single_efolding_multiplies_by_e(self) -> None:
        t_e = salpeter_efolding_time_myr(0.1, eddington_ratio=1.0, duty_cycle=1.0, mu_e=1.17)
        m_grown = eddington_grown_bh_mass_msun(100.0, t_e)
        assert math.isclose(m_grown, 100.0 * math.e, rel_tol=1e-12)

    def test_high_z_quasar_seed_mass_benchmark(self) -> None:
        # 10^9 M_sun quasar at z ~ 7 after 600 Myr of continuous Eddington growth
        m_seed_pure_h = required_seed_mass_msun(1.0e9, 600.0, efficiency_eta=0.1, eddington_ratio=1.0, mu_e=1.0)
        assert 1.0e3 < m_seed_pure_h < 1.0e4

        m_seed_cosmic = required_seed_mass_msun(1.0e9, 600.0, efficiency_eta=0.1, eddington_ratio=1.0, mu_e=1.17)
        assert 5.0e2 < m_seed_cosmic < 2.0e3
        # Higher mu_e -> shorter t_e -> smaller required seed mass
        assert m_seed_cosmic < m_seed_pure_h

    @pytest.mark.parametrize(
        ("m_seed", "t_myr", "eta", "lam", "f_duty", "mu_e"),
        [
            (1.0e2, 500.0, 0.1, 1.0, 1.0, 1.17),
            (1.0e4, 650.0, 0.1, 1.0, 0.8, 1.0),
            (1.0e5, 300.0, 0.057, 1.5, 0.6, 1.15),
            (50.0, 800.0, 0.2, 2.0, 0.9, 1.17),
        ],
    )
    def test_exact_roundtrip_inversions(
        self,
        m_seed: float,
        t_myr: float,
        eta: float,
        lam: float,
        f_duty: float,
        mu_e: float,
    ) -> None:
        m_final = eddington_grown_bh_mass_msun(
            m_seed,
            t_myr,
            efficiency_eta=eta,
            eddington_ratio=lam,
            duty_cycle=f_duty,
            mu_e=mu_e,
        )
        m_seed_recovered = required_seed_mass_msun(
            m_final,
            t_myr,
            efficiency_eta=eta,
            eddington_ratio=lam,
            duty_cycle=f_duty,
            mu_e=mu_e,
        )
        t_recovered = growth_time_required_myr(
            m_seed,
            m_final,
            efficiency_eta=eta,
            eddington_ratio=lam,
            duty_cycle=f_duty,
            mu_e=mu_e,
        )
        assert math.isclose(m_seed_recovered, m_seed, rel_tol=1e-12)
        assert math.isclose(t_recovered, t_myr, rel_tol=1e-12)

    def test_overflow_guard_at_max_efoldings(self) -> None:
        t_e = salpeter_efolding_time_myr()
        # Just below boundary succeeds
        m_ok = eddington_grown_bh_mass_msun(1.0, t_e * (MAX_GROWTH_EFOLDINGS - 1.0))
        assert math.isfinite(m_ok) and m_ok > 0.0

        # Exceeding 500 e-foldings raises OverflowError
        with pytest.raises(OverflowError, match="overflow guard"):
            eddington_grown_bh_mass_msun(1.0, t_e * (MAX_GROWTH_EFOLDINGS + 1.0))

        # Huge seed mass overflowing float64 even under 500 e-foldings raises OverflowError
        with pytest.raises(OverflowError, match="overflowed"):
            eddington_grown_bh_mass_msun(1.0e250, t_e * 200.0)

    def test_required_seed_mass_extreme_efoldings_underflow_safe(self) -> None:
        t_e = salpeter_efolding_time_myr()
        # 600 e-foldings with large target mass remains positive via log-space evaluation
        m_seed_600 = required_seed_mass_msun(1.0e9, t_e * 600.0)
        assert m_seed_600 > 0.0
        assert math.isclose(math.log(m_seed_600), math.log(1.0e9) - 600.0, rel_tol=1e-12)

        # Extreme e-foldings underflows cleanly to 0.0
        assert required_seed_mass_msun(1.0e9, t_e * 2000.0) == 0.0

    def test_growth_time_rejects_target_less_than_seed(self) -> None:
        with pytest.raises(ValueError, match="m_target_msun"):
            growth_time_required_myr(1.0e6, 1.0e5)


class TestSoltan82Argument:
    """Verify Sołtan (1982) SMBH mass density and mean radiative efficiency."""

    def test_soltan82_canonical_mass_density_benchmark(self) -> None:
        # u_bol = 1e-15 erg cm^-3, eta = 0.1 -> rho_BH ~ 1.48e5 M_sun Mpc^-3
        rho_bh = soltan82_bh_mass_density_msun_mpc3(1.0e-15, efficiency_eta=0.1)
        expected = ((1.0 - 0.1) / 0.1) * (1.0e-15 / (C_CM_S**2)) * ((MPC_CM**3) / MSUN_G)
        assert math.isclose(rho_bh, expected, rel_tol=1e-12)
        assert 1.0e5 < rho_bh < 2.0e5

    def test_soltan82_yu_tremaine_2002_benchmark(self) -> None:
        # Yu & Tremaine (2002): u_bol ~ 2e-15 erg cm^-3, rho_BH ~ 2.9e5 M_sun Mpc^-3 -> eta ~ 0.1
        u_bol = 2.0e-15
        rho_bh = soltan82_bh_mass_density_msun_mpc3(u_bol, efficiency_eta=0.1)
        assert 2.5e5 < rho_bh < 3.5e5
        eta_inferred = soltan82_mean_radiative_efficiency(u_bol, rho_bh)
        assert math.isclose(eta_inferred, 0.1, rel_tol=1e-12)

    @pytest.mark.parametrize("eta", [0.01, 0.057, 0.1, 0.2, 0.42, 0.9])
    def test_soltan82_exact_roundtrip(self, eta: float) -> None:
        u_bol = 1.5e-15
        rho_bh = soltan82_bh_mass_density_msun_mpc3(u_bol, efficiency_eta=eta)
        eta_recovered = soltan82_mean_radiative_efficiency(u_bol, rho_bh)
        assert 0.0 < eta_recovered < 1.0
        assert math.isclose(eta_recovered, eta, rel_tol=1e-12)

    def test_soltan82_monotonicity_in_eta(self) -> None:
        # Higher radiative efficiency requires less BH mass growth per unit radiated energy
        rho_low_eta = soltan82_bh_mass_density_msun_mpc3(1.0e-15, efficiency_eta=0.05)
        rho_high_eta = soltan82_bh_mass_density_msun_mpc3(1.0e-15, efficiency_eta=0.30)
        assert rho_low_eta > rho_high_eta

    def test_soltan82_extreme_dynamic_range_rejected(self) -> None:
        # Extreme ratio causing float64 rounding to 1.0 or 0.0 raises ValueError
        with pytest.raises(ValueError, match="extreme dynamic range"):
            soltan82_mean_radiative_efficiency(1.0e10, 1.0e-30)
        with pytest.raises(ValueError, match="extreme dynamic range"):
            soltan82_mean_radiative_efficiency(1.0e-300, 1.0e300)


class TestSummaryDataclasses:
    """Verify frozen summary dataclasses and consistency."""

    def test_summarize_smbh_growth(self) -> None:
        summary = summarize_smbh_growth(1.0e3, 600.0, efficiency_eta=0.1, eddington_ratio=1.0)
        assert isinstance(summary, SMBHSeedGrowthSummary)
        assert summary.m_seed_msun == 1.0e3
        assert summary.growth_time_myr == 600.0
        assert summary.efficiency_eta == DEFAULT_EFFICIENCY_ETA
        assert summary.eddington_ratio == DEFAULT_EDDINGTON_RATIO
        assert summary.duty_cycle == DEFAULT_DUTY_CYCLE
        assert summary.mu_e == DEFAULT_MU_E
        assert math.isclose(
            summary.m_final_msun,
            summary.m_seed_msun * summary.mass_growth_factor,
            rel_tol=1e-12,
        )
        assert math.isclose(
            summary.n_efoldings,
            summary.growth_time_myr / summary.salpeter_efolding_time_myr,
            rel_tol=1e-12,
        )
        with pytest.raises(FrozenInstanceError):
            summary.m_final_msun = 0.0  # type: ignore[misc]

    def test_summarize_soltan82(self) -> None:
        summary = summarize_soltan82(1.0e-15, efficiency_eta=0.1)
        assert isinstance(summary, Soltan82Summary)
        assert math.isclose(
            summary.rho_bh_msun_mpc3,
            soltan82_bh_mass_density_msun_mpc3(1.0e-15, efficiency_eta=0.1),
            rel_tol=1e-12,
        )
        assert math.isclose(
            summary.rho_bh_msun_mpc3 + summary.radiative_mass_equivalent_msun_mpc3,
            summary.total_accreted_mass_density_msun_mpc3,
            rel_tol=1e-12,
        )
        assert math.isclose(
            summary.radiative_mass_equivalent_msun_mpc3 / summary.total_accreted_mass_density_msun_mpc3,
            0.1,
            rel_tol=1e-12,
        )
        with pytest.raises(FrozenInstanceError):
            summary.efficiency_eta = 0.2  # type: ignore[misc]


class TestInputValidation:
    """Verify strict domain validation and boolean/non-finite rejection."""

    @pytest.mark.parametrize("bad_eta", [0.0, -0.1, 1.0, 1.5, math.nan, math.inf, -math.inf, True, False, "0.1"])
    def test_invalid_efficiency_eta_rejected(self, bad_eta: object) -> None:
        with pytest.raises(ValueError):
            salpeter_efolding_time_myr(bad_eta)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            soltan82_bh_mass_density_msun_mpc3(1.0e-15, efficiency_eta=bad_eta)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_duty", [0.0, -0.5, 1.01, math.nan, math.inf, True, False])
    def test_invalid_duty_cycle_rejected(self, bad_duty: object) -> None:
        with pytest.raises(ValueError):
            salpeter_efolding_time_myr(0.1, duty_cycle=bad_duty)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_pos", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_positive_inputs_rejected(self, bad_pos: object) -> None:
        with pytest.raises(ValueError):
            salpeter_efolding_time_myr(0.1, eddington_ratio=bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            salpeter_efolding_time_myr(0.1, mu_e=bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            eddington_grown_bh_mass_msun(bad_pos, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            required_seed_mass_msun(bad_pos, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            growth_time_required_myr(bad_pos, 1.0e9)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            soltan82_bh_mass_density_msun_mpc3(bad_pos)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            soltan82_mean_radiative_efficiency(bad_pos, 1.0e5)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            soltan82_mean_radiative_efficiency(1.0e-15, bad_pos)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_time", [-1.0, -1e-9, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_growth_time_rejected(self, bad_time: object) -> None:
        with pytest.raises(ValueError):
            eddington_grown_bh_mass_msun(1.0e3, bad_time)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            required_seed_mass_msun(1.0e9, bad_time)  # type: ignore[arg-type]

    def test_module_all_exports_exist(self) -> None:
        for name in smbh_growth.__all__:
            assert hasattr(smbh_growth, name)
