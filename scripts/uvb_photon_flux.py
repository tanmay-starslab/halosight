"""H-ionizing photon flux log10 Phi_H of the FG11 and FG20 UVB spectra at the CLOUDY grid redshifts.

Phi_H = int_{1 Ryd}^{inf} 4 pi J_nu / (h nu) dnu [cm^-2 s^-1], as in CLOUDY's U(1.0----).
Prints the rows pinned in crates/cgs-core/src/bayesian_absorber.rs (UVB_LOG10_PHI_H_FG11/FG20),
plus Gamma_HI from the same spectrum (Verner et al. 1996 cross-section) against each TREECOOL file
as an independent check of units and integration.

Sources: Faucher-Giguere et al. (2009, ApJ 703, 1416), Dec 2011 update (fg_uvb_dec11.zip);
Faucher-Giguere (2020, MNRAS 493, 1614) (fg20_spec_nu.dat).

Usage: python scripts/uvb_photon_flux.py [UVB_DIR]
"""

import hashlib
import sys
from pathlib import Path

import numpy as np

H_ERG_S = 6.62607015e-27  # CODATA 2018
RYD_EV = 13.605693122994  # CODATA 2018
Z_NODES = (0.0, 0.5, 1.0, 2.0, 3.0)
TRAPZ = getattr(np, "trapezoid", None) or np.trapz  # numpy < 2.0 has only trapz
FG11_SHA256 = {  # fg_uvb_dec11_z_{z}.dat from fg_uvb_dec11.zip
    0.0: "8049c6ea634edb9af50feffd0f9a98738040e8a5fd47f5524aec69f25c1bb710",
    0.5: "1873cca7d962e4df14d3d645ac3e67b2e72ecf2552709ddccc4e54a45ae9dbcb",
    1.0: "aa95b78a7f2f06fc4a3725d379d3169de318b9b52414c3f912763471fd440074",
    2.0: "a777d8c9da950d5f743233ec5b8950b6976f8c89bdfe4b3d4e0390a0882a79d0",
    3.0: "4a46796729e9accd346f08fb69008b3bbe5e77d6c55c04c8c5816048fd0c3bc6",
}
FG20_SHA256 = "d0c04468e1fe8543d682ac67da2534404b9a999ab92f302450ddaf86f0b2bafe"


def sigma_hi(nu_ryd: np.ndarray) -> np.ndarray:
    """Verner et al. (1996) H I photoionization cross-section [cm^2]."""
    nu_ryd = np.asarray(nu_ryd, dtype=np.float64)
    x = np.where(nu_ryd >= 1.0, nu_ryd * RYD_EV / 0.4298, 1.0)
    f = (x - 1.0) ** 2 * x ** (0.5 * 2.963 - 5.5) * (1.0 + np.sqrt(x / 32.88)) ** (-2.963)
    return np.where(nu_ryd >= 1.0, 5.475e4 * 1e-18 * f, 0.0)


def phi_gamma(nu_ryd: np.ndarray, j21: np.ndarray) -> tuple[float, float]:
    """(log10 Phi_H, Gamma_HI) for J_nu in 1e-21 erg s^-1 cm^-2 Hz^-1 sr^-1 on a log-spaced nu grid."""
    nu_ryd = np.asarray(nu_ryd, dtype=np.float64)
    j21 = np.asarray(j21, dtype=np.float64)
    if nu_ryd.ndim != 1 or j21.ndim != 1 or nu_ryd.size != j21.size or nu_ryd.size < 2:
        raise ValueError("nu_ryd and j21 must be 1-D arrays of equal length >= 2")
    if not (
        np.all(np.isfinite(nu_ryd))
        and np.all(np.isfinite(j21))
        and nu_ryd[0] > 0.0
        and np.all(np.diff(nu_ryd) > 0)
    ):
        raise ValueError("nu_ryd must be finite, positive, and strictly increasing, and j21 must be finite")
    if nu_ryd[0] > 1.0 or nu_ryd[-1] <= 1.0:
        raise ValueError("nu_ryd must cover 1.0 Ryd and extend above 1.0 Ryd")
    j = j21 * 1e-21
    k = int(np.searchsorted(nu_ryd, 1.0))
    if nu_ryd[k] == 1.0:
        j1 = float(j[k])
    else:
        if j[k - 1] <= 0 or j[k] <= 0:
            raise ValueError("j21 must be positive around 1.0 Ryd for log-log interpolation")
        j1 = float(np.exp(np.interp(0.0, np.log(nu_ryd[k - 1 : k + 1]), np.log(j[k - 1 : k + 1]))))
    x = np.concatenate([[1.0], nu_ryd[nu_ryd > 1.0]])
    y = np.concatenate([[j1], j[nu_ryd > 1.0]])
    integrand = 4.0 * np.pi * y / H_ERG_S  # 4 pi J / (h nu) dnu = 4 pi J / h dln(nu)
    lnx = np.log(x)
    phi = float(TRAPZ(integrand, lnx))
    if phi <= 0 or not np.isfinite(phi):
        raise ValueError(f"non-positive or non-finite Phi_H: {phi!r}")
    return float(np.log10(phi)), float(TRAPZ(integrand * sigma_hi(x), lnx))


def treecool_gamma(path: Path, z: float) -> float:
    tab = np.loadtxt(path, ndmin=2)
    if tab.size == 0 or tab.shape[1] < 2:
        raise ValueError(f"{path} must contain at least two columns and one row")
    good = tab[:, 1] > 0
    if not np.any(good):
        raise ValueError(f"{path} contains no positive Gamma_HI entries")
    return float(10 ** np.interp(np.log10(1 + z), tab[good, 0], np.log10(tab[good, 1])))


def main(uvb: Path) -> None:
    fg11 = uvb / "fg_uvb_dec11" / "fg_uvb_dec11"
    print("FG11  z  log10_Phi_H  Gamma_HI/TREECOOL")
    for z in Z_NODES:
        f = fg11 / f"fg_uvb_dec11_z_{z}.dat"
        if hashlib.sha256(f.read_bytes()).hexdigest() != FG11_SHA256[z]:
            sys.exit(f"{f} does not match the FG11 Dec 2011 file")
        d = np.loadtxt(f)
        lp, g = phi_gamma(d[:, 0], d[:, 1])
        print(f"      {z}  {lp:.4f}  {g / treecool_gamma(fg11 / 'TREECOOL_fg_dec11', z):.3f}")

    f20 = uvb / "fg20" / "fg20_spec_nu.dat"
    if hashlib.sha256(f20.read_bytes()).hexdigest() != FG20_SHA256:
        sys.exit(f"{f20} does not match the FG20 file that built the c23.01 table")
    lines = f20.read_text().splitlines()
    zs = np.array(lines[0].split(), float)
    rows = np.array([ln.split() for ln in lines[1:] if ln.strip()], float)
    print("FG20  z  log10_Phi_H  Gamma_HI/TREECOOL")
    for z in Z_NODES:
        i = int(np.argmin(np.abs(zs - z)))
        assert abs(zs[i] - z) < 1e-9, z
        lp, g = phi_gamma(rows[:, 0], rows[:, 1 + i])
        print(f"      {z}  {lp:.4f}  {g / treecool_gamma(uvb / 'fg20' / 'fg20_treecool_eff_default.dat', z):.3f}")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "/data/sborthak/tanmay_home/tools/cloudy/uvb"))
