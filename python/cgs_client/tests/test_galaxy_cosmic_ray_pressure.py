"""Unit tests for cgs_client.galaxy_cosmic_ray_pressure."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError
from typing import Any

import pytest

from cgs_client import galaxy_cosmic_ray_pressure as crp
from cgs_client.galaxy_cosmic_ray_pressure import (
    EV_CM3_TO_DYN_CM2,
    GAMMA_COSMIC_RAY_RELATIVISTIC,
    GAMMA_THERMAL_MONATOMIC,
    K_B_ERG_K,
    KM_TO_CM,
    PC_CM,
    MultiphasePressureBudget,
    composite_cr_thermal_sound_speed_kms,
    cr_to_thermal_pressure_ratio,
    magnetic_pressure_cgs,
    multiphase_pressure_budget,
    pressure_cgs_to_k_cm3,
    thermal_pressure_cgs,
    turbulent_pressure_cgs,
    vertical_disk_scale_height_pc,
)


def test_constants_and_exports() -> None:
    assert K_B_ERG_K == pytest.approx(1.380_649e-16, rel=1e-15)
    assert PC_CM == pytest.approx(3.085_677_581_491_367e18, rel=1e-12)
    assert GAMMA_THERMAL_MONATOMIC == pytest.approx(5.0 / 3.0, rel=1e-15)
    assert GAMMA_COSMIC_RAY_RELATIVISTIC == pytest.approx(4.0 / 3.0, rel=1e-15)
    for symbol in crp.__all__:
        assert hasattr(crp, symbol)


def test_thermal_pressure_and_k_cm3_roundtrip() -> None:
    # Warm neutral/ionized ISM: n = 0.5 cm^-3, T = 8000 K => P/k_B = 4000 K cm^-3
    p_th = thermal_pressure_cgs(0.5, 8000.0)
    assert p_th == pytest.approx(0.5 * K_B_ERG_K * 8000.0, rel=1e-15)
    assert pressure_cgs_to_k_cm3(p_th) == pytest.approx(4000.0, rel=1e-15)

    # Hot virialized CGM: n = 1e-4 cm^-3, T = 2e6 K => P/k_B = 200 K cm^-3
    p_hot = thermal_pressure_cgs(1.0e-4, 2.0e6)
    assert pressure_cgs_to_k_cm3(p_hot) == pytest.approx(200.0, rel=1e-15)

    # Zero pressure conversion is allowed
    assert pressure_cgs_to_k_cm3(0.0) == 0.0


def test_turbulent_pressure_cgs() -> None:
    rho = 2.0e-24  # g cm^-3 (~1.2 m_p cm^-3)
    sigma_1d = 7.0  # km s^-1
    p_turb = turbulent_pressure_cgs(rho, sigma_1d)
    expected = rho * (sigma_1d * KM_TO_CM) ** 2
    assert p_turb == pytest.approx(expected, rel=1e-15)
    assert p_turb == pytest.approx(9.8e-13, rel=1e-12)

    # Quadratic scaling with velocity dispersion
    assert turbulent_pressure_cgs(rho, 2.0 * sigma_1d) == pytest.approx(4.0 * p_turb, rel=1e-15)

    # Zero turbulence yields zero pressure
    assert turbulent_pressure_cgs(rho, 0.0) == 0.0


def test_magnetic_pressure_cgs() -> None:
    # Boulares & Cox (1990) solar-neighborhood B ~ 5 uG => P_mag ~ 9.95e-13 dyn cm^-2
    p_mag = magnetic_pressure_cgs(5.0)
    assert p_mag == pytest.approx((5.0e-6) ** 2 / (8.0 * math.pi), rel=1e-15)
    assert pressure_cgs_to_k_cm3(p_mag) == pytest.approx(7204.7, rel=1e-3)
    assert magnetic_pressure_cgs(0.0) == 0.0


def test_composite_cr_thermal_sound_speed_limits_and_scaling() -> None:
    rho = 1.672_621_923_69e-24  # ~1 proton cm^-3
    p_th = thermal_pressure_cgs(1.0, 1.0e4)
    p_cr = 1.0e-12

    # Exact reduction to pure thermal adiabatic sound speed when p_cr == 0
    cs_th = composite_cr_thermal_sound_speed_kms(p_th, 0.0, rho)
    expected_th = math.sqrt((5.0 / 3.0) * p_th / rho) / KM_TO_CM
    assert cs_th == pytest.approx(expected_th, rel=1e-15)

    # Exact reduction to pure CR sound speed when p_th == 0
    cs_cr = composite_cr_thermal_sound_speed_kms(0.0, p_cr, rho)
    expected_cr = math.sqrt((4.0 / 3.0) * p_cr / rho) / KM_TO_CM
    assert cs_cr == pytest.approx(expected_cr, rel=1e-15)

    # Both pressures zero => zero sound speed
    assert composite_cr_thermal_sound_speed_kms(0.0, 0.0, rho) == 0.0

    # Equal thermal and CR pressures: gamma_th + gamma_cr = 5/3 + 4/3 = 3
    cs_eq = composite_cr_thermal_sound_speed_kms(p_cr, p_cr, rho)
    assert cs_eq == pytest.approx(math.sqrt(3.0 * p_cr / rho) / KM_TO_CM, rel=1e-15)

    # Adding CR pressure strictly increases composite sound speed (Salem & Bryan 2014)
    cs_both = composite_cr_thermal_sound_speed_kms(p_th, p_cr, rho)
    assert cs_both > cs_th
    assert cs_both == pytest.approx(
        math.sqrt(((5.0 / 3.0) * p_th + (4.0 / 3.0) * p_cr) / rho) / KM_TO_CM,
        rel=1e-15,
    )

    # Custom adiabatic indices
    cs_custom = composite_cr_thermal_sound_speed_kms(p_th, p_cr, rho, gamma_th=1.4, gamma_cr=1.5)
    assert cs_custom == pytest.approx(
        math.sqrt((1.4 * p_th + 1.5 * p_cr) / rho) / KM_TO_CM,
        rel=1e-15,
    )


def test_cr_to_thermal_pressure_ratio() -> None:
    # Zero CR pressure
    assert cr_to_thermal_pressure_ratio(0.0, 1.0e-12) == 0.0

    # Equipartition
    assert cr_to_thermal_pressure_ratio(1.0e-12, 1.0e-12) == pytest.approx(1.0, rel=1e-15)

    # Ji et al. (2020) CR-dominated CGM halo: X_CR >> 1
    p_th_cool_cgm = thermal_pressure_cgs(1.0e-3, 1.0e4)  # P/k_B = 10 K cm^-3
    p_cr_halo = 5.0e-14  # P/k_B ~ 362 K cm^-3
    x_cr = cr_to_thermal_pressure_ratio(p_cr_halo, p_th_cool_cgm)
    assert x_cr > 10.0
    assert x_cr == pytest.approx(p_cr_halo / p_th_cool_cgm, rel=1e-15)


def test_multiphase_pressure_budget_solar_neighborhood_boulares_cox() -> None:
    # Boulares & Cox (1990) solar-neighborhood midplane approximate equipartition:
    # P_th/k_B ~ 3600 K cm^-3, P_turb/k_B ~ 7100 K cm^-3,
    # P_mag/k_B ~ 7200 K cm^-3 (B ~ 5 uG), P_CR/k_B ~ 7000 K cm^-3 (~0.6 eV cm^-3)
    p_th = thermal_pressure_cgs(0.45, 8000.0)
    p_turb = turbulent_pressure_cgs(2.0e-24, 7.0)
    p_mag = magnetic_pressure_cgs(5.0)
    p_cr = 0.6 * EV_CM3_TO_DYN_CM2

    budget = multiphase_pressure_budget(p_th, p_turb, p_mag, p_cr)
    assert isinstance(budget, MultiphasePressureBudget)

    # Frozen dataclass check
    with pytest.raises(FrozenInstanceError):
        budget.f_th = 0.5  # type: ignore[misc]

    # Total midplane pressure P_tot / k_B ~ 2.4e4 - 2.6e4 K cm^-3 (Boulares & Cox 1990)
    assert 2.0e4 < budget.p_total_k_cm3 < 3.0e4
    assert budget.p_total_cgs == pytest.approx(p_th + p_turb + p_mag + p_cr, rel=1e-15)
    assert budget.p_total_k_cm3 == pytest.approx(pressure_cgs_to_k_cm3(budget.p_total_cgs), rel=1e-15)

    # Fractional shares sum to 1.0 and show approximate equipartition
    assert budget.f_th + budget.f_turb + budget.f_mag + budget.f_cr == pytest.approx(1.0, rel=1e-15)
    assert 0.10 < budget.f_th < 0.25
    assert 0.20 < budget.f_turb < 0.35
    assert 0.20 < budget.f_mag < 0.35
    assert 0.20 < budget.f_cr < 0.35
    assert budget.nonthermal_fraction == pytest.approx(1.0 - budget.f_th, rel=1e-15)
    assert 0.75 < budget.nonthermal_fraction < 0.90
    assert budget.dominant_component == "magnetic"


def test_multiphase_pressure_budget_equipartition_and_dominance() -> None:
    # Exact four-way equipartition
    eq = multiphase_pressure_budget(1.0e-12, 1.0e-12, 1.0e-12, 1.0e-12)
    assert eq.f_th == 0.25
    assert eq.f_turb == 0.25
    assert eq.f_mag == 0.25
    assert eq.f_cr == 0.25
    assert eq.f_th + eq.f_turb + eq.f_mag + eq.f_cr == 1.0
    assert eq.nonthermal_fraction == 0.75
    # Deterministic tie-breaking: thermal -> turbulent -> magnetic -> cosmic_ray
    assert eq.dominant_component == "thermal"

    # Each component dominating
    assert multiphase_pressure_budget(4.0, 1.0, 1.0, 1.0).dominant_component == "thermal"
    assert multiphase_pressure_budget(1.0, 4.0, 1.0, 1.0).dominant_component == "turbulent"
    assert multiphase_pressure_budget(1.0, 1.0, 4.0, 1.0).dominant_component == "magnetic"
    assert multiphase_pressure_budget(1.0, 1.0, 1.0, 4.0).dominant_component == "cosmic_ray"

    # Pure thermal => nonthermal_fraction == 0.0
    pure_th = multiphase_pressure_budget(2.0e-12, 0.0, 0.0, 0.0)
    assert pure_th.f_th == 1.0
    assert pure_th.nonthermal_fraction == 0.0

    # Ji et al. (2020) CR-dominated CGM halo
    cr_cgm = multiphase_pressure_budget(1.0e-15, 2.0e-15, 1.0e-15, 5.0e-14)
    assert cr_cgm.dominant_component == "cosmic_ray"
    assert cr_cgm.f_cr > 0.9
    assert cr_cgm.nonthermal_fraction > 0.95


def test_vertical_disk_scale_height_pc() -> None:
    # Milky Way solar neighborhood: P_tot ~ 3.4e-12 dyn cm^-2, rho_0 ~ 2e-24 g cm^-3,
    # g_z ~ 3e-9 cm s^-2 => H_z ~ 184 pc
    p_th = thermal_pressure_cgs(0.45, 8000.0)
    p_turb = turbulent_pressure_cgs(2.0e-24, 7.0)
    p_mag = magnetic_pressure_cgs(5.0)
    p_cr = 0.6 * EV_CM3_TO_DYN_CM2
    budget = multiphase_pressure_budget(p_th, p_turb, p_mag, p_cr)

    rho_0 = 2.0e-24
    g_z = 3.0e-9
    h_tot = vertical_disk_scale_height_pc(budget.p_total_cgs, rho_0, g_z)
    expected_pc = (budget.p_total_cgs / (rho_0 * g_z)) / PC_CM
    assert h_tot == pytest.approx(expected_pc, rel=1e-15)
    assert 100.0 < h_tot < 250.0

    # Adding non-thermal pressure thickens the disk proportionally
    h_th_only = vertical_disk_scale_height_pc(p_th, rho_0, g_z)
    assert h_tot / h_th_only == pytest.approx(1.0 / budget.f_th, rel=1e-14)


@pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), "1.0", None])
def test_rejects_booleans_non_finite_and_non_numeric(bad: Any) -> None:
    with pytest.raises(ValueError):
        thermal_pressure_cgs(bad, 1.0e4)
    with pytest.raises(ValueError):
        thermal_pressure_cgs(1.0, bad)
    with pytest.raises(ValueError):
        pressure_cgs_to_k_cm3(bad)
    with pytest.raises(ValueError):
        turbulent_pressure_cgs(bad, 10.0)
    with pytest.raises(ValueError):
        turbulent_pressure_cgs(1.0e-24, bad)
    with pytest.raises(ValueError):
        magnetic_pressure_cgs(bad)
    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(bad, 1.0e-12, 1.0e-24)
    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(1.0e-12, bad, 1.0e-24)
    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(1.0e-12, 1.0e-12, bad)
    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(1.0e-12, 1.0e-12, 1.0e-24, gamma_th=bad)
    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(1.0e-12, 1.0e-12, 1.0e-24, gamma_cr=bad)
    with pytest.raises(ValueError):
        cr_to_thermal_pressure_ratio(bad, 1.0e-12)
    with pytest.raises(ValueError):
        cr_to_thermal_pressure_ratio(1.0e-12, bad)
    with pytest.raises(ValueError):
        multiphase_pressure_budget(bad, 1.0, 1.0, 1.0)
    with pytest.raises(ValueError):
        vertical_disk_scale_height_pc(bad, 1.0e-24, 3.0e-9)
    with pytest.raises(ValueError):
        vertical_disk_scale_height_pc(1.0e-12, bad, 3.0e-9)
    with pytest.raises(ValueError):
        vertical_disk_scale_height_pc(1.0e-12, 1.0e-24, bad)


def test_domain_validation_errors() -> None:
    # Strictly positive densities, temperatures, accelerations, gammas, denominators
    with pytest.raises(ValueError):
        thermal_pressure_cgs(0.0, 1.0e4)
    with pytest.raises(ValueError):
        thermal_pressure_cgs(-1.0, 1.0e4)
    with pytest.raises(ValueError):
        thermal_pressure_cgs(1.0, 0.0)
    with pytest.raises(ValueError):
        thermal_pressure_cgs(1.0, -100.0)

    with pytest.raises(ValueError):
        pressure_cgs_to_k_cm3(-1.0e-15)

    with pytest.raises(ValueError):
        turbulent_pressure_cgs(0.0, 10.0)
    with pytest.raises(ValueError):
        turbulent_pressure_cgs(-1.0e-24, 10.0)
    with pytest.raises(ValueError):
        turbulent_pressure_cgs(1.0e-24, -5.0)

    with pytest.raises(ValueError):
        magnetic_pressure_cgs(-1.0)

    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(-1.0e-12, 1.0e-12, 1.0e-24)
    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(1.0e-12, -1.0e-12, 1.0e-24)
    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(1.0e-12, 1.0e-12, 0.0)
    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(1.0e-12, 1.0e-12, 1.0e-24, gamma_th=0.0)
    with pytest.raises(ValueError):
        composite_cr_thermal_sound_speed_kms(1.0e-12, 1.0e-12, 1.0e-24, gamma_cr=-1.0)

    with pytest.raises(ValueError):
        cr_to_thermal_pressure_ratio(-1.0e-12, 1.0e-12)
    with pytest.raises(ValueError):
        cr_to_thermal_pressure_ratio(1.0e-12, 0.0)
    with pytest.raises(ValueError):
        cr_to_thermal_pressure_ratio(1.0e-12, -1.0e-12)

    # Zero total pressure or negative component or overflow in budget
    with pytest.raises(ValueError):
        multiphase_pressure_budget(0.0, 0.0, 0.0, 0.0)
    with pytest.raises(ValueError):
        multiphase_pressure_budget(-1.0, 2.0, 2.0, 2.0)
    with pytest.raises(ValueError):
        multiphase_pressure_budget(1.0, -1.0, 2.0, 2.0)
    with pytest.raises(ValueError):
        multiphase_pressure_budget(1.0, 2.0, -1.0, 2.0)
    with pytest.raises(ValueError):
        multiphase_pressure_budget(1.0, 2.0, 2.0, -1.0)
    with pytest.raises(ValueError):
        multiphase_pressure_budget(1.0e308, 1.0e308, 0.0, 0.0)

    # Hydrostatic scale height requires strictly positive pressure, density, gravity
    with pytest.raises(ValueError):
        vertical_disk_scale_height_pc(0.0, 1.0e-24, 3.0e-9)
    with pytest.raises(ValueError):
        vertical_disk_scale_height_pc(-1.0e-12, 1.0e-24, 3.0e-9)
    with pytest.raises(ValueError):
        vertical_disk_scale_height_pc(1.0e-12, 0.0, 3.0e-9)
    with pytest.raises(ValueError):
        vertical_disk_scale_height_pc(1.0e-12, 1.0e-24, 0.0)
