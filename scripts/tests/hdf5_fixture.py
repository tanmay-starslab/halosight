#!/usr/bin/env python3
"""Write a tiny synthetic simulation gas cutout for bridge tests.

Usage: python3 hdf5_fixture.py OUT.hdf5 [tng|fire|simba|eagle|swift|ramses|gadget4] [N_STARS]

Cell i (0..63) sits on a 4x4x4 grid. Every field is a closed-form function of i so the Python
and Rust tests can recompute the expected physical values by hand:

  Coordinates      = 500 + 10 * (i % 4, i // 4 % 4, i // 16)   [ckpc/h; SWIFT: ckpc]
  Density          = 5e-7 * (1 + i)   [code mass / length^3; max n_H < 0.1, below eEOS]
  InternalEnergy   = 100 * (1 + i)                             [(km/s)^2]
  ElectronAbundance= 1.0 + 0.01 * i
  Metallicity      = 0.0127 * (1 + i) / 64                     [mass fraction]
  Masses           = 1e-5                                      [1e10 Msun/h; SWIFT: 1e10 Msun]
  FIRE only: Metallicity[:, 1] (helium) = 0.25, SmoothingLength = 5 ckpc/h
  SIMBA: real snap_m50n512_143.hdf5 PartType0 + Header metadata (AGS-Softening = 0.5,
         SmoothingLength = 5, StarFormationRate = 0, 2-D Metallicity & Dust_Metallicity,
         GrackleHI..HeIII, DelayTime, FractionH2, NWindLaunches, HaloID, ID_Generations,
         ParticleIDs, Potential, Sigma, NeutralHydrogenAbundance = 0.01 * (1 + i),
         Dust_Masses = 1e-7, and NO Unit* header attributes so GIZMO defaults apply).
  EAGLE: Header + /Units group, singular Coordinates/Mass/Density/SmoothingLength/Temperature/
         InternalEnergy/Metallicity/SmoothedMetallicity/StarFormationRate with CGSConversionFactor
         and aexp/h-scale-exponent attributes, plus SmoothedElementAbundance & ElementAbundance.
  SWIFT: /Code, /Units (U_L, U_M, U_t), /Cosmology, /HydroScheme (M4 cubic spline gamma),
         pluralized Coordinates/Densities/Masses/InternalEnergies/SmoothingLengths/
         MetalMassFractions/ElementMassFractions, and no Unit* or HubbleParam on /Header.
  RAMSES: converted HDF5 layout with /hydro group metadata and PartType0 cell arrays
          (Coordinates, Density, InternalEnergy, Masses, Metallicity; no ElectronAbundance
          or SmoothingLength).

Header: Redshift = 1, HubbleParam = 0.7, BoxSize = 1000 ckpc/h. UnitMass_in_g and
UnitVelocity_in_cm_per_s are deliberately 2x the Gadget defaults, so a bridge that ignored the
header units would fail the density and temperature checks.
No Velocities, so the bridge's disk-frame rotation is the identity.
N_STARS > 0 adds that many PartType4 stars (seeded Gaussian around the gas, no StellarHsml, so
the bridge computes 16-NN smoothing lengths).
"""

from __future__ import annotations

import math
import sys

N_CELLS = 64
REDSHIFT = 1.0
HUBBLE = 0.7
BOX_CKPC_H = 1000.0
UNIT_LENGTH_CM = 3.0856775814913673e21
UNIT_MASS_G = 2.0 * 1.988409870698051e43
UNIT_VEL_CMS = 2.0e5
FIRE_HELIUM = 0.25  # Metallicity[:, 1]; differs from 1 - 0.76 so per-cell X_H is exercised
X_H_DEFAULT = 0.76  # bridge fallback when a code stores no per-cell hydrogen fraction (TNG/RAMSES here)
# SIMBA Metallicity columns 2..10: C, N, O, Ne, Mg, Si, S, Ca, Fe mass fractions.
SIMBA_ELEMENTS = (2e-3, 6e-4, 5e-3, 1.2e-3, 6e-4, 6.5e-4, 3e-4, 6e-5, 1.2e-3)
EAGLE_ELEMENTS = (
    ("Carbon", SIMBA_ELEMENTS[0]),
    ("Nitrogen", SIMBA_ELEMENTS[1]),
    ("Oxygen", SIMBA_ELEMENTS[2]),
    ("Neon", SIMBA_ELEMENTS[3]),
    ("Magnesium", SIMBA_ELEMENTS[4]),
    ("Silicon", SIMBA_ELEMENTS[5]),
    ("Iron", SIMBA_ELEMENTS[8]),
)
SIMBA_DUST_CODE = 1e-7
GIZMO_DEFAULT_UNITS = (3.0856775814913673e21, 1.988409870698051e43, 1.0e5)  # cm, g, cm/s
SWIFT_KERNEL_GAMMA_M4 = math.sqrt(10.0 / 3.0)  # SWIFT src/kernel_hydro.h Cubic spline (M4)
FLAVORS = ("tng", "fire", "simba", "eagle", "swift", "ramses", "gadget4")
_M_P_G = 1.67262192369e-24
_K_B_ERG = 1.380649e-16
_MSUN_G = 1.98847e33
_YR_TO_S = 3.15576e7


def units(flavor: str):
    """(UnitLength_in_cm, UnitMass_in_g, UnitVelocity_in_cm_per_s) the bridge should apply."""
    if flavor == "simba":
        return GIZMO_DEFAULT_UNITS
    return (UNIT_LENGTH_CM, UNIT_MASS_G, UNIT_VEL_CMS)


def x_h(flavor: str):
    """Hydrogen mass fraction the bridge should use for each fixture cell."""
    if flavor in ("fire", "simba", "eagle", "swift"):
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


def _eagle_ds(grp, name, data, cgs: float, aexp: float, hexp: float):
    import numpy as np

    ds = grp.create_dataset(name, data=np.asarray(data, dtype=np.float32))
    ds.attrs["CGSConversionFactor"] = cgs
    ds.attrs["aexp-scale-exponent"] = aexp
    ds.attrs["h-scale-exponent"] = hexp
    return ds


def write_fixture(path: str, flavor: str = "tng", n_stars: int = 0) -> None:
    import h5py
    import numpy as np

    if flavor not in FLAVORS:
        raise ValueError(f"unknown flavor {flavor!r}")
    fields = fixture_fields()
    a_exp = 1.0 / (1.0 + REDSHIFT)
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = REDSHIFT
        hdr.attrs["Time"] = a_exp
        hdr.attrs["BoxSize"] = BOX_CKPC_H
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["NumPart_ThisFile"] = np.array([N_CELLS, 0, 0, 0, 0, 0], dtype=np.int32)
        hdr.attrs["NumPart_Total"] = np.array([N_CELLS, 0, 0, 0, 0, 0], dtype=np.uint32)
        hdr.attrs["NumPart_Total_HighWord"] = np.zeros(6, dtype=np.uint32)
        hdr.attrs["MassTable"] = np.zeros(6)

        if flavor != "swift":
            hdr.attrs["HubbleParam"] = HUBBLE
            hdr.attrs["Omega0"] = 0.3089
            hdr.attrs["OmegaLambda"] = 0.6911
        if flavor in ("tng", "fire", "ramses"):
            hdr.attrs["UnitLength_in_cm"] = UNIT_LENGTH_CM
            hdr.attrs["UnitMass_in_g"] = UNIT_MASS_G
            hdr.attrs["UnitVelocity_in_cm_per_s"] = UNIT_VEL_CMS

        pt0 = f.create_group("PartType0")
        if flavor == "tng":
            for key in ("Coordinates", "Density", "InternalEnergy", "ElectronAbundance", "Masses"):
                pt0.create_dataset(key, data=fields[key].astype(np.float32))
            pt0.create_dataset("GFM_Metallicity", data=fields["Metallicity"].astype(np.float32))
        elif flavor in ("fire", "simba"):
            if flavor == "fire":
                hdr.attrs["Compactify_Version"] = 1
            else:
                # Real snap_m50n512_143.hdf5 header flags (and no Unit* attributes).
                hdr.attrs["Flag_Cooling"] = 1
                hdr.attrs["Flag_DoublePrecision"] = 0
                hdr.attrs["Flag_Feedback"] = 1
                hdr.attrs["Flag_IC_Info"] = 3
                hdr.attrs["Flag_Metals"] = 11
                hdr.attrs["Flag_Sfr"] = 1
                hdr.attrs["Flag_StellarAge"] = 1
            for key in ("Coordinates", "Density", "InternalEnergy", "ElectronAbundance", "Masses"):
                pt0.create_dataset(key, data=fields[key].astype(np.float32))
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
                pt0.create_dataset("DelayTime", data=np.zeros(N_CELLS, dtype=np.float32))
                pt0.create_dataset("Dust_Masses", data=np.full(N_CELLS, SIMBA_DUST_CODE, dtype=np.float32))
                pt0.create_dataset("Dust_Metallicity", data=np.zeros((N_CELLS, 11), dtype=np.float32))
                pt0.create_dataset("FractionH2", data=np.zeros(N_CELLS, dtype=np.float32))
                pt0.create_dataset("GrackleHI", data=np.full(N_CELLS, 0.5, dtype=np.float32))
                for grackle in ("GrackleHII", "GrackleHM", "GrackleHeI", "GrackleHeII", "GrackleHeIII"):
                    pt0.create_dataset(grackle, data=np.zeros(N_CELLS, dtype=np.float32))
                pt0.create_dataset("HaloID", data=np.zeros(N_CELLS, dtype=np.uint32))
                pt0.create_dataset("ID_Generations", data=np.zeros(N_CELLS, dtype=np.uint16))
                pt0.create_dataset("NWindLaunches", data=np.zeros(N_CELLS, dtype=np.uint32))
                pt0.create_dataset("NeutralHydrogenAbundance", data=0.01 * (1.0 + i))
                pt0.create_dataset("ParticleIDs", data=np.arange(1, N_CELLS + 1, dtype=np.uint32))
                pt0.create_dataset("Potential", data=np.zeros(N_CELLS, dtype=np.float32))
                pt0.create_dataset("Sigma", data=np.zeros(N_CELLS, dtype=np.float32))
                pt0.create_dataset("StarFormationRate", data=np.zeros(N_CELLS, dtype=np.float32))
        elif flavor == "eagle":
            # Real EAGLE header/units layout (arXiv:1706.09899): RunLabel does not name "eagle";
            # units live on /Units and per-dataset CGSConversionFactor + aexp/h exponents.
            hdr.attrs["ExpansionFactor"] = a_exp
            hdr.attrs["OmegaBaryon"] = 0.04825
            hdr.attrs["RunLabel"] = "RefL0012N0188"
            u_grp = f.create_group("Units")
            u_grp.attrs["UnitLength_in_cm"] = UNIT_LENGTH_CM
            u_grp.attrs["UnitMass_in_g"] = UNIT_MASS_G
            u_grp.attrs["UnitVelocity_in_cm_per_s"] = UNIT_VEL_CMS

            _eagle_ds(pt0, "Coordinates", fields["Coordinates"], UNIT_LENGTH_CM, 1.0, -1.0)
            _eagle_ds(pt0, "Mass", fields["Masses"], UNIT_MASS_G, 0.0, -1.0)
            _eagle_ds(pt0, "Density", fields["Density"], UNIT_MASS_G / (UNIT_LENGTH_CM**3), -3.0, 2.0)
            _eagle_ds(pt0, "InternalEnergy", fields["InternalEnergy"], UNIT_VEL_CMS**2, 0.0, 0.0)
            _eagle_ds(pt0, "SmoothingLength", np.full(N_CELLS, 5.0), UNIT_LENGTH_CM, 1.0, -1.0)
            xh_vals = 1.0 - fields["Metallicity"] - FIRE_HELIUM
            mu = 4.0 / (1.0 + 3.0 * xh_vals + 4.0 * xh_vals * fields["ElectronAbundance"])
            temp = (2.0 / 3.0) * fields["InternalEnergy"] * (UNIT_VEL_CMS**2) * mu * _M_P_G / _K_B_ERG
            _eagle_ds(pt0, "Temperature", temp, 1.0, 0.0, 0.0)
            _eagle_ds(pt0, "Metallicity", fields["Metallicity"], 1.0, 0.0, 0.0)
            _eagle_ds(pt0, "SmoothedMetallicity", fields["Metallicity"], 1.0, 0.0, 0.0)
            _eagle_ds(pt0, "StarFormationRate", np.zeros(N_CELLS), _MSUN_G / _YR_TO_S, 0.0, 0.0)
            for grp_name in ("SmoothedElementAbundance", "ElementAbundance"):
                eg = pt0.create_group(grp_name)
                _eagle_ds(eg, "Hydrogen", xh_vals, 1.0, 0.0, 0.0)
                _eagle_ds(eg, "Helium", np.full(N_CELLS, FIRE_HELIUM), 1.0, 0.0, 0.0)
                for el_name, el_val in EAGLE_ELEMENTS:
                    _eagle_ds(eg, el_name, np.full(N_CELLS, el_val), 1.0, 0.0, 0.0)
        elif flavor == "swift":
            # Real SWIFT header/group layout: /Code, /Units (U_L, U_M, U_t), /Cosmology, /HydroScheme,
            # pluralized PartType0 dataset names, and no Unit* or HubbleParam on /Header.
            hdr.attrs["Dimension"] = 3
            code_grp = f.create_group("Code")
            code_grp.attrs["Code"] = "SWIFT"
            code_grp.attrs["Code Version"] = "0.9.0"
            u_grp = f.create_group("Units")
            u_grp.attrs["Unit length in cgs (U_L)"] = UNIT_LENGTH_CM
            u_grp.attrs["Unit mass in cgs (U_M)"] = UNIT_MASS_G
            u_grp.attrs["Unit time in cgs (U_t)"] = UNIT_LENGTH_CM / UNIT_VEL_CMS
            u_grp.attrs["Unit current in cgs (U_I)"] = 1.0
            u_grp.attrs["Unit temperature in cgs (U_T)"] = 1.0
            cosmo_grp = f.create_group("Cosmology")
            cosmo_grp.attrs["Cosmological run"] = 1
            cosmo_grp.attrs["h"] = HUBBLE
            cosmo_grp.attrs["Redshift"] = REDSHIFT
            cosmo_grp.attrs["Scale-factor"] = a_exp
            cosmo_grp.attrs["Omega_m"] = 0.3089
            cosmo_grp.attrs["Omega_lambda"] = 0.6911
            hs_grp = f.create_group("HydroScheme")
            hs_grp.attrs["Kernel function"] = "Cubic spline (M4)"
            hs_grp.attrs["Kernel gamma"] = SWIFT_KERNEL_GAMMA_M4

            pt0.create_dataset("Coordinates", data=fields["Coordinates"].astype(np.float32))
            # SWIFT has no h^2 factor in Densities; 0.5x keeps max n_H < 0.1 cm^-3 (below eEOS).
            pt0.create_dataset("Densities", data=(0.5 * fields["Density"]).astype(np.float32))
            pt0.create_dataset("Masses", data=fields["Masses"].astype(np.float32))
            pt0.create_dataset("InternalEnergies", data=fields["InternalEnergy"].astype(np.float32))
            pt0.create_dataset("SmoothingLengths", data=np.full(N_CELLS, 5.0, dtype=np.float32))
            pt0.create_dataset("MetalMassFractions", data=fields["Metallicity"].astype(np.float32))
            emf = np.zeros((N_CELLS, 9), dtype=np.float32)
            emf[:, 0] = 1.0 - fields["Metallicity"] - FIRE_HELIUM
            emf[:, 1] = FIRE_HELIUM
            pt0.create_dataset("ElementMassFractions", data=emf)
        elif flavor == "ramses":
            # Converted RAMSES HDF5 cell layout: /hydro group carries RAMSES info_*.txt metadata,
            # PartType0 holds gas cells without ElectronAbundance or SPH SmoothingLength.
            hydro = f.create_group("hydro")
            hydro.attrs["ncpu"] = 1
            hydro.attrs["ndim"] = 3
            hydro.attrs["levelmin"] = 7
            hydro.attrs["levelmax"] = 12
            hydro.attrs["boxlen"] = BOX_CKPC_H
            hydro.attrs["time"] = a_exp
            hydro.attrs["aexp"] = a_exp
            hydro.attrs["H0"] = 100.0 * HUBBLE
            hydro.attrs["omega_m"] = 0.3089
            hydro.attrs["omega_l"] = 0.6911
            hydro.attrs["gamma"] = 5.0 / 3.0
            hydro.attrs["unit_l"] = UNIT_LENGTH_CM
            hydro.attrs["unit_d"] = UNIT_MASS_G / (UNIT_LENGTH_CM**3)
            hydro.attrs["unit_t"] = UNIT_LENGTH_CM / UNIT_VEL_CMS
            for key in ("Coordinates", "Density", "InternalEnergy", "Masses", "Metallicity"):
                pt0.create_dataset(key, data=fields[key].astype(np.float32))
        elif flavor == "gadget4":
            # Gadget-4 HDF5 layout: /Parameters + /Config groups, Git_commit + Flag_Sfr on /Header,
            # SmoothingLength + 1D Metallicity + ElectronAbundance + comoving code-unit MagneticField.
            hdr.attrs["Git_commit"] = b"deadbeef-gadget4"
            hdr.attrs["Flag_Sfr"] = 1
            hdr.attrs["Flag_Metals"] = 1
            params = f.create_group("Parameters")
            params.attrs["ComovingIntegrationOn"] = 1
            params.attrs["UnitLength_in_cm"] = UNIT_LENGTH_CM
            params.attrs["UnitMass_in_g"] = UNIT_MASS_G
            params.attrs["UnitVelocity_in_cm_per_s"] = UNIT_VEL_CMS
            cfg = f.create_group("Config")
            cfg.attrs["GADGET4_VERSION"] = b"4.0"
            for key in ("Coordinates", "Density", "InternalEnergy", "ElectronAbundance", "Masses", "Metallicity"):
                pt0.create_dataset(key, data=fields[key].astype(np.float32))
            pt0.create_dataset("SmoothingLength", data=np.full(N_CELLS, 5.0, dtype=np.float32))
            b_code = np.tile(np.array([3.0e-6, 4.0e-6, 0.0], dtype=np.float32), (N_CELLS, 1))
            pt0.create_dataset("MagneticField", data=b_code)

        if n_stars > 0:
            rng = np.random.default_rng(7)
            centre = fields["Coordinates"].mean(axis=0)
            pt4 = f.create_group("PartType4")
            pt4.create_dataset("Coordinates", data=(centre + rng.normal(0.0, 20.0, (n_stars, 3))).astype(np.float32))
            pt4.create_dataset("Velocities", data=rng.normal(0.0, 50.0, (n_stars, 3)).astype(np.float32))
            pt4.create_dataset("Masses", data=np.full(n_stars, 1e-5, dtype=np.float32))
            pt4.create_dataset("GFM_StellarFormationTime", data=rng.uniform(0.2, 0.9, n_stars).astype(np.float32))
            pt4.create_dataset("GFM_Metallicity", data=np.full(n_stars, 0.0127, dtype=np.float32))


def write_fire2_extended_fixture(path: str, mode: str, n_stars: int = 0) -> None:
    """Write extended GIZMO/FIRE-2/FIRE-3/STARFORGE fixtures for e2e and server inspect tests."""
    import os
    import h5py
    import numpy as np

    fields = fixture_fields()
    a_exp = 1.0 / (1.0 + REDSHIFT)

    if mode == "fire_snapdir":
        # Multi-file snapdir_600: shard 0 has header + 0 gas (or half), shard 1 has gas + stars
        os.makedirs(path, exist_ok=True)
        n0 = N_CELLS // 2
        for s_idx, (lo, hi, has_stars) in enumerate([(0, n0, False), (n0, N_CELLS, n_stars > 0)]):
            sp = os.path.join(path, f"snapshot_600.{s_idx}.hdf5")
            ns = n_stars if has_stars else 0
            with h5py.File(sp, "w") as f:
                hdr = f.create_group("Header")
                hdr.attrs["Redshift"] = REDSHIFT
                hdr.attrs["Time"] = a_exp
                hdr.attrs["BoxSize"] = BOX_CKPC_H
                hdr.attrs["HubbleParam"] = HUBBLE
                hdr.attrs["Omega0"] = 0.3089
                hdr.attrs["OmegaLambda"] = 0.6911
                hdr.attrs["Compactify_Version"] = 1
                hdr.attrs["NumFilesPerSnapshot"] = 2
                hdr.attrs["NumPart_ThisFile"] = np.array([hi - lo, 0, 0, 0, ns, 0], dtype=np.int32)
                hdr.attrs["NumPart_Total"] = np.array([N_CELLS, 0, 0, 0, n_stars, 0], dtype=np.uint32)
                hdr.attrs["NumPart_Total_HighWord"] = np.zeros(6, dtype=np.uint32)
                hdr.attrs["MassTable"] = np.zeros(6)
                hdr.attrs["UnitLength_in_cm"] = UNIT_LENGTH_CM
                hdr.attrs["UnitMass_in_g"] = UNIT_MASS_G
                hdr.attrs["UnitVelocity_in_cm_per_s"] = UNIT_VEL_CMS
                pt0 = f.create_group("PartType0")
                for key in ("Coordinates", "Density", "InternalEnergy", "ElectronAbundance", "Masses"):
                    pt0.create_dataset(key, data=fields[key][lo:hi].astype(np.float32))
                met = np.zeros((hi - lo, 11), dtype=np.float32)
                met[:, 0] = fields["Metallicity"][lo:hi]
                met[:, 1] = FIRE_HELIUM
                pt0.create_dataset("Metallicity", data=met)
                pt0.create_dataset("SmoothingLength", data=np.full(hi - lo, 5.0, dtype=np.float32))
                if ns > 0:
                    rng = np.random.default_rng(7)
                    centre = fields["Coordinates"].mean(axis=0)
                    pt4 = f.create_group("PartType4")
                    pt4.create_dataset("Coordinates", data=(centre + rng.normal(0.0, 10.0, (ns, 3))).astype(np.float32))
                    pt4.create_dataset("Velocities", data=rng.normal(0.0, 20.0, (ns, 3)).astype(np.float32))
                    pt4.create_dataset("Masses", data=np.full(ns, 1e-5, dtype=np.float32))
                    pt4.create_dataset("StellarFormationTime", data=np.linspace(0.2, 0.45, ns, dtype=np.float32))
                    met_s = np.zeros((ns, 11), dtype=np.float32)
                    met_s[:, 0] = 0.0127
                    met_s[:, 1] = FIRE_HELIUM
                    pt4.create_dataset("Metallicity", data=met_s)
        return

    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = BOX_CKPC_H
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["NumPart_ThisFile"] = np.array([N_CELLS, 0, 0, 0, n_stars, 0], dtype=np.int32)
        hdr.attrs["NumPart_Total"] = np.array([N_CELLS, 0, 0, 0, n_stars, 0], dtype=np.uint32)
        hdr.attrs["NumPart_Total_HighWord"] = np.zeros(6, dtype=np.uint32)
        hdr.attrs["MassTable"] = np.zeros(6)
        hdr.attrs["HubbleParam"] = HUBBLE
        hdr.attrs["UnitLength_in_cm"] = UNIT_LENGTH_CM
        hdr.attrs["UnitMass_in_g"] = UNIT_MASS_G
        hdr.attrs["UnitVelocity_in_cm_per_s"] = UNIT_VEL_CMS

        if mode == "fire_isolated":
            hdr.attrs["Redshift"] = 0.0
            hdr.attrs["Time"] = 0.5
            hdr.attrs["ComovingIntegrationOn"] = 0
            hdr.attrs["Compactify_Version"] = 1
        else:
            hdr.attrs["Redshift"] = REDSHIFT
            hdr.attrs["Time"] = a_exp
            hdr.attrs["Omega0"] = 0.3089
            hdr.attrs["OmegaLambda"] = 0.6911
            hdr.attrs["ComovingIntegrationOn"] = 1
            if mode == "fire_nonmetal":
                hdr.attrs["Flag_Sfr"] = 1
            elif mode != "starforge":
                hdr.attrs["Compactify_Version"] = 1

        pt0 = f.create_group("PartType0")
        for key in ("Coordinates", "InternalEnergy", "ElectronAbundance", "Masses"):
            pt0.create_dataset(key, data=fields[key].astype(np.float32))
        if mode in ("fire_dense", "fire_nonmetal"):
            # Dense star-forming cold gas: n_H >= 0.5 cm^-3, T ~ 120 K, SFR > 0
            rho_target_cgs = 1.0 * _M_P_G / (1.0 - 0.0127 - FIRE_HELIUM)
            rho_code = rho_target_cgs / (UNIT_MASS_G / (UNIT_LENGTH_CM**3) * (HUBBLE**2) / (a_exp**3))
            pt0.create_dataset("Density", data=np.full(N_CELLS, rho_code, dtype=np.float32))
            pt0.create_dataset("Temperature", data=np.full(N_CELLS, 120.0, dtype=np.float32))
            pt0.create_dataset("StarFormationRate", data=np.full(N_CELLS, 1.0, dtype=np.float32))
        else:
            pt0.create_dataset("Density", data=fields["Density"].astype(np.float32))
        pt0.create_dataset("SmoothingLength", data=np.full(N_CELLS, 5.0, dtype=np.float32))
        if mode == "fire3":
            met = np.zeros((N_CELLS, 15), dtype=np.float32)
            met[:, 0] = fields["Metallicity"]
            met[:, 1] = FIRE_HELIUM
            met[:, 2:11] = SIMBA_ELEMENTS
            met[:, 11:15] = 1e-5
            pt0.create_dataset("Metallicity", data=met)
        elif mode != "fire_nonmetal":
            met = np.zeros((N_CELLS, 11), dtype=np.float32)
            met[:, 0] = fields["Metallicity"]
            met[:, 1] = FIRE_HELIUM
            met[:, 2:11] = SIMBA_ELEMENTS
            pt0.create_dataset("Metallicity", data=met)
        if mode == "starforge":
            pt5 = f.create_group("PartType5")
            pt5.create_dataset("Coordinates", data=np.zeros((2, 3), dtype=np.float32))
            pt5.create_dataset("ProtoStellarStage", data=np.array([1, 2], dtype=np.int32))
        if n_stars > 0:
            rng = np.random.default_rng(7)
            centre = fields["Coordinates"].mean(axis=0)
            pt4 = f.create_group("PartType4")
            pt4.create_dataset("Coordinates", data=(centre + rng.normal(0.0, 10.0, (n_stars, 3))).astype(np.float32))
            pt4.create_dataset("Velocities", data=rng.normal(0.0, 20.0, (n_stars, 3)).astype(np.float32))
            pt4.create_dataset("Masses", data=np.full(n_stars, 1e-5, dtype=np.float32))
            pt4.create_dataset("StellarFormationTime", data=np.linspace(0.1, 0.3, n_stars, dtype=np.float32))
            met_s = np.zeros((n_stars, 11), dtype=np.float32)
            met_s[:, 0] = 0.0127
            met_s[:, 1] = FIRE_HELIUM
            pt4.create_dataset("Metallicity", data=met_s)


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3, 4):
        sys.exit(__doc__)
    flavor = sys.argv[2] if len(sys.argv) >= 3 else "tng"
    n_stars = int(sys.argv[3]) if len(sys.argv) == 4 else 0
    if flavor in ("fire_snapdir", "fire_dense", "fire_nonmetal", "fire_isolated", "fire3", "starforge"):
        write_fire2_extended_fixture(sys.argv[1], flavor, n_stars)
    else:
        write_fixture(sys.argv[1], flavor, n_stars)
