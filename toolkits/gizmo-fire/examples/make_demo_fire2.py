"""Write demo_fire2_snap.hdf5: minimal synthetic FIRE-2/GIZMO snapshot for labs & CI."""

from pathlib import Path
import h5py
import numpy as np


def main():
    out = Path(__file__).with_name("demo_fire2_snap.hdf5")
    n_gas = 24
    n_star = 6
    rng = np.random.default_rng(2023)

    # Radial gas particles around (0,0,0), with half landing in the 0.20-0.30 R_vir (40-60 kpc physical) outflow shell
    radii = np.concatenate([rng.uniform(5.0, 20.0, n_gas // 2), rng.uniform(30.0, 40.0, n_gas - n_gas // 2)])
    dirs = rng.normal(size=(n_gas, 3))
    dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
    g_pos = dirs * radii[:, None]
    g_vel = dirs * np.concatenate([rng.uniform(-40.0, 120.0, n_gas // 2), rng.uniform(180.0, 360.0, n_gas - n_gas // 2)])[:, None]

    with h5py.File(out, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.5
        hdr.attrs["Time"] = 1.0 / 1.5
        hdr.attrs["BoxSize"] = 60000.0
        hdr.attrs["HubbleParam"] = 0.702
        hdr.attrs["Omega0"] = 0.272
        hdr.attrs["OmegaLambda"] = 0.728
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["NumPart_ThisFile"] = np.array([n_gas, 0, 0, 0, n_star, 0], dtype=np.int32)
        hdr.attrs["NumPart_Total"] = np.array([n_gas, 0, 0, 0, n_star, 0], dtype=np.uint32)
        hdr.attrs["NumPart_Total_HighWord"] = np.zeros(6, dtype=np.uint32)
        hdr.attrs["MassTable"] = np.zeros(6)
        hdr.attrs["UnitLength_in_cm"] = 3.08567758e21
        hdr.attrs["UnitMass_in_g"] = 1.98841e43
        hdr.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5
        hdr.attrs["Compactify_Version"] = 1
        hdr.attrs["ComovingIntegrationOn"] = 1
        hdr.attrs["Flag_Cooling"] = 1
        hdr.attrs["Flag_DoublePrecision"] = 0
        hdr.attrs["Flag_Feedback"] = 1
        hdr.attrs["Flag_Metals"] = 11
        hdr.attrs["Flag_Sfr"] = 1
        hdr.attrs["Flag_StellarAge"] = 1

        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Coordinates", data=g_pos.astype(np.float32))
        pt0.create_dataset("Velocities", data=g_vel.astype(np.float32))
        pt0.create_dataset("Masses", data=np.full(n_gas, 1.0e-4, dtype=np.float32))
        pt0.create_dataset("Density", data=np.full(n_gas, 1.0e-2, dtype=np.float32))
        pt0.create_dataset("InternalEnergy", data=np.full(n_gas, 100.0, dtype=np.float32))
        pt0.create_dataset("ElectronAbundance", data=np.full(n_gas, 1.0, dtype=np.float32))
        pt0.create_dataset("SmoothingLength", data=np.full(n_gas, 1.0, dtype=np.float32))
        pt0.create_dataset("Metallicity", data=np.full((n_gas, 11), 0.02, dtype=np.float32))

        pt4 = f.create_group("PartType4")
        pt4.create_dataset("Coordinates", data=rng.normal(0.0, 1.5, (n_star, 3)).astype(np.float32))
        pt4.create_dataset("Velocities", data=rng.normal(0.0, 20.0, (n_star, 3)).astype(np.float32))
        pt4.create_dataset("Masses", data=np.full(n_star, 5.0e-4, dtype=np.float32))
        pt4.create_dataset("StellarFormationTime", data=np.linspace(0.6656, 0.6666, n_star, dtype=np.float32))
        pt4.create_dataset("Metallicity", data=np.full((n_star, 11), 0.02, dtype=np.float32))
    print(f"wrote {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
