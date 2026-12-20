"""Write demo_tng_subhalo.hdf5: minimal synthetic TNG-schema snapshot HDF5 for labs & CI."""

from pathlib import Path
import h5py
import numpy as np


def main():
    rng = np.random.default_rng(99)
    n_gas = 32
    n_star = 8
    out = Path(__file__).with_name("demo_tng_subhalo.hdf5")
    with h5py.File(out, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.5
        hdr.attrs["Time"] = 1.0 / 1.5
        hdr.attrs["BoxSize"] = 50000.0
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["Omega0"] = 0.3089
        hdr.attrs["OmegaLambda"] = 0.6911
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["NumPart_ThisFile"] = np.array([n_gas, 0, 0, 0, n_star, 0], dtype=np.int32)
        hdr.attrs["NumPart_Total"] = np.array([n_gas, 0, 0, 0, n_star, 0], dtype=np.uint32)
        hdr.attrs["NumPart_Total_HighWord"] = np.zeros(6, dtype=np.uint32)
        hdr.attrs["MassTable"] = np.zeros(6)
        hdr.attrs["UnitLength_in_cm"] = 3.08567758e21
        hdr.attrs["UnitMass_in_g"] = 1.98841e43
        hdr.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5

        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Coordinates", data=(25000.0 + rng.normal(0.0, 45.0, (n_gas, 3))).astype(np.float32))
        pt0.create_dataset("Masses", data=np.full(n_gas, 1.0e-4, dtype=np.float32))
        pt0.create_dataset("Density", data=rng.uniform(1e-5, 1e-2, n_gas).astype(np.float32))
        pt0.create_dataset("InternalEnergy", data=rng.uniform(50.0, 5000.0, n_gas).astype(np.float32))
        pt0.create_dataset("GFM_Metallicity", data=np.full(n_gas, 0.0127, dtype=np.float32))

        pt4 = f.create_group("PartType4")
        pt4.create_dataset("Coordinates", data=(25000.0 + rng.normal(0.0, 8.0, (n_star, 3))).astype(np.float32))
        pt4.create_dataset("Masses", data=np.full(n_star, 5.0e-5, dtype=np.float32))
    print(f"wrote {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
