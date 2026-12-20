"""Write demo_swift_snap.hdf5: minimal authentic SWIFT snapshot written via swiftsimio.Writer."""

from pathlib import Path
import h5py
import numpy as np
import swiftsimio as sw
import unyt
from swiftsimio.objects import a, cosmo_factor


def main():
    out = Path(__file__).with_name("demo_swift_snap.hdf5")
    scale_factor = 0.8
    redshift = 0.25
    cf1 = cosmo_factor(a ** 1, scale_factor=scale_factor)
    cf0 = cosmo_factor(a ** 0, scale_factor=scale_factor)
    box = sw.cosmo_array([50.0, 50.0, 50.0], unyt.Mpc, comoving=True, cosmo_factor=cf1)
    w = sw.Writer(boxsize=box, scale_factor=scale_factor)
    rng = np.random.default_rng(42)
    n = 16
    w.gas.coordinates = sw.cosmo_array(rng.uniform(0.0, 50.0, (n, 3)), unyt.Mpc, comoving=True, cosmo_factor=cf1)
    w.gas.velocities = sw.cosmo_array(rng.normal(0.0, 100.0, (n, 3)), unyt.km / unyt.s, comoving=True, cosmo_factor=cf0)
    w.gas.masses = sw.cosmo_array(np.full(n, 1.0e9), unyt.Msun, comoving=True, cosmo_factor=cf0)
    w.gas.internal_energy = sw.cosmo_array(np.logspace(2.0, 5.0, n), (unyt.km / unyt.s) ** 2, comoving=True, cosmo_factor=cf0)
    w.gas.smoothing_lengths = sw.cosmo_array(np.full(n, 0.5), unyt.Mpc, comoving=True, cosmo_factor=cf1)
    w.dark_matter.coordinates = sw.cosmo_array(rng.uniform(0.0, 50.0, (n, 3)), unyt.Mpc, comoving=True, cosmo_factor=cf1)
    w.dark_matter.velocities = sw.cosmo_array(rng.normal(0.0, 100.0, (n, 3)), unyt.km / unyt.s, comoving=True, cosmo_factor=cf0)
    w.dark_matter.masses = sw.cosmo_array(np.full(n, 5.0e9), unyt.Msun, comoving=True, cosmo_factor=cf0)
    w.write(str(out))

    with h5py.File(out, "r+") as f:
        f["Header"].attrs["Redshift"] = np.array([redshift])
        u_t = float(f["Units"].attrs["Unit time in cgs (U_t)"][0])
        u_l = float(f["Units"].attrs["Unit length in cgs (U_L)"][0])
        u_m = float(f["Units"].attrs["Unit mass in cgs (U_M)"][0])
        h0_cgs = 67.74 * 1.0e5 / 3.08567758e24
        cos = f.create_group("Cosmology")
        cos.attrs["Cosmological run"] = np.array([1], dtype=np.int32)
        cos.attrs["h"] = np.array([0.6774])
        cos.attrs["H0 [internal units]"] = np.array([h0_cgs * u_t])
        cos.attrs["Redshift"] = np.array([redshift])
        cos.attrs["Scale-factor"] = np.array([scale_factor])
        cos.attrs["Omega_m"] = np.array([0.3089])
        cos.attrs["Omega_b"] = np.array([0.0486])
        cos.attrs["Omega_lambda"] = np.array([0.6911])
        cos.attrs["Omega_r"] = np.array([9.0e-5])
        cos.attrs["w_0"] = np.array([-1.0])
        cos.attrs["w_a"] = np.array([0.0])
        cos.attrs["T_CMB_0 [K]"] = np.array([2.7255])

        pt0 = f["PartType0"]
        dens = pt0.create_dataset("Densities", data=np.logspace(-2.0, 2.0, n, dtype=np.float32))
        d_cgs = u_m / (u_l ** 3)
        dens.attrs["Conversion factor to CGS (not including cosmological corrections)"] = np.array([d_cgs])
        dens.attrs["Conversion factor to physical CGS (including cosmological corrections)"] = np.array([d_cgs * (scale_factor ** -3)])
        dens.attrs["U_I exponent"] = np.array([0.0])
        dens.attrs["U_L exponent"] = np.array([-3.0])
        dens.attrs["U_M exponent"] = np.array([1.0])
        dens.attrs["U_T exponent"] = np.array([0.0])
        dens.attrs["U_t exponent"] = np.array([0.0])
        dens.attrs["a-scale exponent"] = np.array([-3.0])
        dens.attrs["h-scale exponent"] = np.array([0.0])

        temps = pt0.create_dataset("Temperatures", data=np.logspace(3.8, 6.8, n, dtype=np.float32))
        temps.attrs["Conversion factor to CGS (not including cosmological corrections)"] = np.array([1.0])
        temps.attrs["Conversion factor to physical CGS (including cosmological corrections)"] = np.array([1.0])
        temps.attrs["U_I exponent"] = np.array([0.0])
        temps.attrs["U_L exponent"] = np.array([0.0])
        temps.attrs["U_M exponent"] = np.array([0.0])
        temps.attrs["U_T exponent"] = np.array([1.0])
        temps.attrs["U_t exponent"] = np.array([0.0])
        temps.attrs["a-scale exponent"] = np.array([0.0])
        temps.attrs["h-scale exponent"] = np.array([0.0])

    print(f"wrote {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
