"""Write demo_cgm_halo.hdf5: minimal yt-loadable Arepo/TNG-schema CGM halo HDF5 for labs & CI."""

from pathlib import Path
import h5py
import numpy as np


def main() -> None:
    rng = np.random.default_rng(42)
    n_gas = 64
    out = Path(__file__).with_name("demo_cgm_halo.hdf5")
    x = np.linspace(15.0, 285.0, n_gas)
    coords = np.column_stack(
        [
            x,
            np.full(n_gas, 150.0) + rng.normal(0.0, 2.0, n_gas),
            np.full(n_gas, 150.0) + rng.normal(0.0, 2.0, n_gas),
        ]
    ).astype(np.float32)
    r_kpc = np.abs(x - 150.0) + 15.0
    dens = (1.5e-4 * (30.0 / r_kpc) ** 1.4).astype(np.float32)
    u_int = np.full(n_gas, 2800.0, dtype=np.float32)

    with h5py.File(out, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.2
        hdr.attrs["Time"] = 1.0 / 1.2
        hdr.attrs["BoxSize"] = 300.0
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["Omega0"] = 0.3089
        hdr.attrs["OmegaLambda"] = 0.6911
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["NumPart_ThisFile"] = np.array([n_gas, 0, 0, 0, 0, 0], dtype=np.int32)
        hdr.attrs["NumPart_Total"] = np.array([n_gas, 0, 0, 0, 0, 0], dtype=np.uint32)
        hdr.attrs["NumPart_Total_HighWord"] = np.zeros(6, dtype=np.uint32)
        hdr.attrs["MassTable"] = np.zeros(6)
        hdr.attrs["UnitLength_in_cm"] = 3.08567758e21
        hdr.attrs["UnitMass_in_g"] = 1.98841e43
        hdr.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5

        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Coordinates", data=coords)
        pt0.create_dataset("Velocities", data=rng.normal(0.0, 35.0, (n_gas, 3)).astype(np.float32))
        pt0.create_dataset("Masses", data=np.full(n_gas, 1.0e-4, dtype=np.float32))
        pt0.create_dataset("Density", data=dens)
        pt0.create_dataset("InternalEnergy", data=u_int)
        pt0.create_dataset("ElectronAbundance", data=np.full(n_gas, 1.15, dtype=np.float32))
        pt0.create_dataset("GFM_Metallicity", data=np.full(n_gas, 0.004, dtype=np.float32))
        pt0.create_dataset("SmoothingLength", data=np.full(n_gas, 20.0, dtype=np.float32))
        pt0.create_dataset("ParticleIDs", data=np.arange(1, n_gas + 1, dtype=np.uint64))
    print(f"wrote {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
