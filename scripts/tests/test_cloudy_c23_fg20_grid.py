#!/usr/bin/env python3
"""Unit tests for scripts/cloudy_c23_fg20_grid.py (CLOUDY c23.01 / FG20 table generator)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import cloudy_c23_fg20_grid as g  # noqa: E402

# Lines copied verbatim from a CLOUDY c23.01 'save last ionization means' file (z=3, log nH=-6,
# [Z]=-3, log T=7), including run-together columns and the wrapped Iron continuation line.
ION_MEANS = """#Mean ionization distribution

 Hydrogen   -9.275  0.000-30.000 (H2)                 Log10 Mean Ionisation (over radius)
 Helium    -13.024 -6.046 -0.000
 Oxygen    -30.000-30.000-19.803-15.015-10.751 -7.037 -4.083 -2.060 -0.004
 Iron      -30.000-30.000-30.000-30.000-30.000-30.000-30.000-22.185-19.278-16.798-14.458-12.283-10.057 -8.079 -6.251 -4.678 -3.304
            -2.588 -2.035 -1.609 -1.280 -1.103 -0.893 -0.751 -0.398 -0.940 -1.954

               1      2      3      4      5      6      7      8      9     10     11     12     13     14     15     16     17
"""


def test_grid_matches_embedded_lut_axes():
    assert g.N_MODELS == 5 * 56 * 6 * 61 == 102_480
    assert (g.DENS[0], g.DENS[-1], g.DENS.size) == (-7.0, 4.0, 56)
    assert (g.METALS[0], g.METALS[-1], g.METALS.size) == (-3.0, 1.0, 6)
    assert (g.TEMPS[0], g.TEMPS[-1], g.TEMPS.size) == (3.0, 9.0, 61)
    assert [x[0] for x in g.IONS_16] == [
        "HI", "OI", "MgII", "FeII", "SiII", "CII", "SiIII", "CIII",
        "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII", "OVIII", "FeXVII",
    ]


def test_model_params_is_a_bijection_onto_the_grid():
    seen = {g.model_params(m) for m in range(g.N_MODELS)}
    assert len(seen) == g.N_MODELS
    assert g.model_params(0) == (0.0, -7.0, -3.0, 3.0)
    assert g.model_params(g.N_MODELS - 1) == (3.0, 4.0, 1.0, 9.0)
    assert g.model_params(1) == (0.0, -7.0, -3.0, 3.1)  # temperature varies fastest


def test_parse_ion_means_handles_run_together_and_wrapped_columns():
    ions = g.parse_ion_means(ION_MEANS)
    names = list(g.ELEMENTS)
    h, o, fe = names.index("Hydrogen"), names.index("Oxygen"), names.index("Iron")
    assert ions[h, 0] == np.float32(-9.275)
    assert ions[h, 2] == np.float32(-30.0)
    np.testing.assert_allclose(ions[o, :9], [-30.0, -30.0, -19.803, -15.015, -10.751, -7.037, -4.083, -2.060, -0.004])
    assert ions[fe, 16] == np.float32(-3.304)  # Fe XVII
    assert ions[fe, 26] == np.float32(-1.954)  # last stage, on the wrapped line
    assert ions[names.index("Carbon")].max() == -30.0  # absent rows stay at the floor


def test_hi_cross_section_matches_verner_1996_threshold():
    # Verner et al. (1996): sigma_HI(13.6 eV) = 6.30e-18 cm^2; zero below threshold.
    sigma = g.hi_cross_section(np.array([13.0, 13.6, 27.2]))
    assert sigma[0] == 0.0
    assert abs(sigma[1] / 6.30e-18 - 1.0) < 0.01
    assert sigma[2] < sigma[1] / 5.0


def test_rahmati13_attenuation_limits():
    atten = g.rahmati13_atten(np.array([-8.0, 2.0]), 4.0, 0.0)
    assert abs(atten[0] - 1.0) < 1e-3  # optically thin
    assert atten[1] < 1e-3  # self-shielded
