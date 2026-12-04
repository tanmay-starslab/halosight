#!/usr/bin/env python3
"""Write a tiny synthetic TNG (Arepo), FIRE (GIZMO) or SIMBA (GIZMO) gas cutout for bridge tests.

Usage: python3 hdf5_fixture.py OUT.hdf5 [tng|fire|simba] [N_STARS]

Cell i (0..63) sits on a 4x4x4 grid. Every field is a closed-form function of i so the Python
and Rust tests can recompute the expected physical values by hand:

  Coordinates      = 500 + 10 * (i % 4, i // 4 % 4, i // 16)   [ckpc/h]
  Density          = 5e-7 * (1 + i)   [code mass / (ckpc/h)^3; max n_H < 0.1, below eEOS]
  InternalEnergy   = 100 * (1 + i)                             [(km/s)^2]
  ElectronAbundance= 1.0 + 0.01 * i
  Metallicity      = 0.0127 * (1 + i) / 64                     [mass fraction]
  Masses           = 1e-5                                      [1e10 Msun/h]
  FIRE only: Metallicity[:, 1] (helium) = 0.25, SmoothingLength = 5 ckpc/h
  SIMBA: the FIRE layout plus Metallicity[:, 2:11] = SIMBA_ELEMENTS, AGS-Softening = 0.5,
         NeutralHydrogenAbundance = 0.01 * (1 + i), GrackleHI = 0.5 (must not be used),
         Dust_Masses = 1e-7 [1e10 Msun/h], and NO Unit* header attributes (real SIMBA
         snapshots omit them, so the GIZMO defaults kpc/h, 1e10 Msun/h, km/s apply).

Header: Redshift = 1, HubbleParam = 0.7, BoxSize = 1000 ckpc/h. UnitMass_in_g and
UnitVelocity_in_cm_per_s are deliberately 2x the Gadget defaults, so a bridge that ignored the
header units would fail the density and temperature checks.
No Velocities, so the bridge's disk-frame rotation is the identity.
N_STARS > 0 adds that many PartType4 stars (seeded Gaussian around the gas, no StellarHsml, so
the bridge computes 16-NN smoothing lengths).
"""

from __future__ import annotations

import sys

N_CELLS = 64
REDSHIFT = 1.0
HUBBLE = 0.7
BOX_CKPC_H = 1000.0
UNIT_LENGTH_CM = 3.085678e21
UNIT_MASS_G = 2.0 * 1.989e43
UNIT_VEL_CMS = 2.0e5
FIRE_HELIUM = 0.25  # Metallicity[:, 1]; differs from 1 - 0.76 so per-cell X_H is exercised
X_H_DEFAULT = 0.76  # bridge fallback when a code stores no per-cell hydrogen fraction (TNG here)
# SIMBA Metallicity columns 2..10: C, N, O, Ne, Mg, Si, S, Ca, Fe mass fractions.
SIMBA_ELEMENTS = (2e-3, 6e-4, 5e-3, 1.2e-3, 6e-4, 6.5e-4, 3e-4, 6e-5, 1.2e-3)
SIMBA_DUST_CODE = 1e-7
GIZMO_DEFAULT_UNITS = (3.085678e21, 1.989e43, 1.0e5)  # cm, g, cm/s


def units(flavor: str):
    """(UnitLength_in_cm, UnitMass_in_g, UnitVelocity_in_cm_per_s) the bridge should apply."""
    if flavor == "simba":
        return GIZMO_DEFAULT_UNITS
    return (UNIT_LENGTH_CM, UNIT_MASS_G, UNIT_VEL_CMS)


def x_h(flavor: str):
    """Hydrogen mass fraction the bridge should use for each fixture cell."""
    if flavor in ("fire", "simba"):
        return 1.0 - fixture_fields()["Metallicity"] - FIRE_HELIUM
    return X_H_DEFAULT


def fixture_fields():
    import numpy as np

    i = np.arange(N_CELLS, dtype=np.float64)
    coords = 500.0 + 10.0 * np.stack([i % 4, (i // 4) % 4, i // 16], axis=1)
    return {
        "Coordinates": coords,
        "Density": 5e-7 * (1.0 + i),
        "InternalEnergy": 100.0 * (1.0 + i),
        "ElectronAbundance": 1.0 + 0.01 * i,
        "Metallicity": 0.0127 * (1.0 + i) / N_CELLS,
        "Masses": np.full(N_CELLS, 1e-5),
    }


def write_fixture(path: str, flavor: str = "tng", n_stars: int = 0) -> None:
    import h5py
    import numpy as np

    if flavor not in ("tng", "fire", "simba"):
        raise ValueError(f"unknown flavor {flavor!r}")
    fields = fixture_fields()
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = REDSHIFT
        hdr.attrs["Time"] = 1.0 / (1.0 + REDSHIFT)
        hdr.attrs["HubbleParam"] = HUBBLE
        hdr.attrs["BoxSize"] = BOX_CKPC_H
        hdr.attrs["Omega0"] = 0.3089
        hdr.attrs["OmegaLambda"] = 0.6911
        if flavor != "simba":
            hdr.attrs["UnitLength_in_cm"] = UNIT_LENGTH_CM
            hdr.attrs["UnitMass_in_g"] = UNIT_MASS_G
            hdr.attrs["UnitVelocity_in_cm_per_s"] = UNIT_VEL_CMS
        hdr.attrs["NumPart_ThisFile"] = np.array([N_CELLS, 0, 0, 0, 0, 0], dtype=np.int32)
        hdr.attrs["NumPart_Total"] = np.array([N_CELLS, 0, 0, 0, 0, 0], dtype=np.uint32)
        hdr.attrs["MassTable"] = np.zeros(6)
        if flavor == "fire":
            hdr.attrs["Compactify_Version"] = 1
        pt0 = f.create_group("PartType0")
        for key in ("Coordinates", "Density", "InternalEnergy", "ElectronAbundance", "Masses"):
            pt0.create_dataset(key, data=fields[key].astype(np.float32))
        if flavor == "tng":
            pt0.create_dataset("GFM_Metallicity", data=fields["Metallicity"].astype(np.float32))
        else:
            # GIZMO stores 11 species: column 0 is total metals Z, column 1 is helium Y,
            # so the bridge uses a per-cell X_H = 1 - Z - Y (see fire_x_h).
            met = np.zeros((N_CELLS, 11), dtype=np.float32)
            met[:, 0] = fields["Metallicity"]
            met[:, 1] = FIRE_HELIUM
            if flavor == "simba":
                met[:, 2:11] = SIMBA_ELEMENTS
            pt0.create_dataset("Metallicity", data=met)
            pt0.create_dataset("SmoothingLength", data=np.full(N_CELLS, 5.0, dtype=np.float32))
        if flavor == "simba":
            i = np.arange(N_CELLS, dtype=np.float32)
            pt0.create_dataset("AGS-Softening", data=np.full(N_CELLS, 0.5, dtype=np.float32))
            pt0.create_dataset("NeutralHydrogenAbundance", data=0.01 * (1.0 + i))
            pt0.create_dataset("GrackleHI", data=np.full(N_CELLS, 0.5, dtype=np.float32))
            pt0.create_dataset("Dust_Masses", data=np.full(N_CELLS, SIMBA_DUST_CODE, dtype=np.float32))
        if n_stars > 0:
            rng = np.random.default_rng(7)
            centre = fields["Coordinates"].mean(axis=0)
            pt4 = f.create_group("PartType4")
            pt4.create_dataset("Coordinates", data=(centre + rng.normal(0.0, 20.0, (n_stars, 3))).astype(np.float32))
            pt4.create_dataset("Velocities", data=rng.normal(0.0, 50.0, (n_stars, 3)).astype(np.float32))
            pt4.create_dataset("Masses", data=np.full(n_stars, 1e-5, dtype=np.float32))
            pt4.create_dataset("GFM_StellarFormationTime", data=rng.uniform(0.2, 0.9, n_stars).astype(np.float32))
            pt4.create_dataset("GFM_Metallicity", data=np.full(n_stars, 0.0127, dtype=np.float32))


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3, 4):
        sys.exit(__doc__)
    write_fixture(
        sys.argv[1],
        sys.argv[2] if len(sys.argv) >= 3 else "tng",
        int(sys.argv[3]) if len(sys.argv) == 4 else 0,
    )
