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
import io
import math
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


def _as_real_float_array(values: object, name: str) -> np.ndarray:
    """Convert input to float64 while rejecting boolean and complex dtypes."""
    raw = np.asarray(values)
    if raw.dtype.kind in ("b", "c"):
        raise ValueError(f"{name} must contain real numeric values, not {raw.dtype}")
    try:
        return np.asarray(raw, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} must contain real numeric values: {exc}") from exc


def sigma_hi(nu_ryd: np.ndarray) -> np.ndarray:
    """Verner et al. (1996) H I photoionization cross-section [cm^2]."""
    nu_ryd = _as_real_float_array(nu_ryd, "nu_ryd")
    out = np.zeros(nu_ryd.shape, dtype=np.float64)
    active = np.isfinite(nu_ryd) & (nu_ryd >= 1.0) & (nu_ryd < 1.0e100)
    if np.any(active):
        x = nu_ryd[active] * RYD_EV / 0.4298
        f = (x - 1.0) ** 2 * x ** (0.5 * 2.963 - 5.5) * (1.0 + np.sqrt(x / 32.88)) ** (-2.963)
        out[active] = 5.475e4 * 1e-18 * f
    if np.any(np.isnan(nu_ryd)):
        out = np.where(np.isnan(nu_ryd), np.nan, out)
    return out


def phi_gamma(nu_ryd: np.ndarray, j21: np.ndarray) -> tuple[float, float]:
    """(log10 Phi_H, Gamma_HI) for J_nu in 1e-21 erg s^-1 cm^-2 Hz^-1 sr^-1 on a log-spaced nu grid."""
    nu_ryd = _as_real_float_array(nu_ryd, "nu_ryd")
    j21 = _as_real_float_array(j21, "j21")
    if nu_ryd.ndim != 1 or j21.ndim != 1 or nu_ryd.size != j21.size or nu_ryd.size < 2:
        raise ValueError("nu_ryd and j21 must be 1-D arrays of equal length >= 2")
    if not (
        np.all(np.isfinite(nu_ryd))
        and np.all(np.isfinite(j21))
        and nu_ryd[0] > 0.0
        and np.all(np.diff(nu_ryd) > 0)
    ):
        raise ValueError("nu_ryd must be finite, positive, and strictly increasing, and j21 must be finite")
    if np.any(j21 < 0.0):
        raise ValueError("j21 must be non-negative")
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
    with np.errstate(over="ignore"):
        integrand = 4.0 * np.pi * y / H_ERG_S  # 4 pi J / (h nu) dnu = 4 pi J / h dln(nu)
    if not np.all(np.isfinite(integrand)):
        raise ValueError("non-finite photon flux integrand")
    lnx = np.log(x)
    with np.errstate(over="ignore"):
        phi = float(TRAPZ(integrand, lnx))
        gamma = float(TRAPZ(integrand * sigma_hi(x), lnx))
    if phi <= 0 or not math.isfinite(phi):
        raise ValueError(f"non-positive or non-finite Phi_H: {phi!r}")
    if gamma < 0 or not math.isfinite(gamma):
        raise ValueError(f"negative or non-finite Gamma_HI: {gamma!r}")
    return float(np.log10(phi)), gamma


def _validate_redshift(z: float) -> float:
    if isinstance(z, (bool, np.bool_)) or not isinstance(z, (int, float, np.integer, np.floating)):
        raise ValueError(f"redshift z must be a real finite number >= 0, got {z!r}")
    zf = float(z)
    if not math.isfinite(zf) or zf < 0.0:
        raise ValueError(f"redshift z must be finite and >= 0, got {z!r}")
    return zf


def _has_data_lines(text: str) -> bool:
    for line in text.splitlines():
        stripped = line.split("#", 1)[0].strip()
        if stripped:
            return True
    return False


def treecool_gamma(path: Path, z: float) -> float:
    zf = _validate_redshift(z)
    raw_path = str(path)
    if not raw_path or "\x00" in raw_path:
        raise ValueError(f"invalid TREECOOL path: {path!r}")
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"{p} does not exist or is not a regular file")
    text = p.read_text(encoding="utf-8")
    if not _has_data_lines(text):
        raise ValueError(f"{p} must contain at least two columns and one row")
    tab = np.loadtxt(io.StringIO(text), ndmin=2)
    if tab.size == 0 or tab.shape[1] < 2:
        raise ValueError(f"{p} must contain at least two columns and one row")
    if not (np.all(np.isfinite(tab[:, 0])) and np.all(np.isfinite(tab[:, 1]))):
        raise ValueError(f"{p} contains non-finite values in redshift or Gamma_HI columns")
    good = tab[:, 1] > 0
    if not np.any(good):
        raise ValueError(f"{p} contains no positive Gamma_HI entries")
    log1p_z = tab[good, 0]
    if log1p_z.size > 1 and np.any(np.diff(log1p_z) <= 0):
        raise ValueError(f"{p} log10(1+z) column must be strictly increasing for positive Gamma_HI rows")
    gamma = float(10 ** np.interp(np.log10(1.0 + zf), log1p_z, np.log10(tab[good, 1])))
    if gamma <= 0.0 or not math.isfinite(gamma):
        raise ValueError(f"{p} produced non-positive or non-finite Gamma_HI: {gamma!r}")
    return gamma


def _read_verified_bytes(path: Path, expected_sha256: str, label: str) -> bytes:
    if "\x00" in str(path) or not path.is_file():
        sys.exit(f"missing or unreadable file: {path}")
    try:
        raw = path.read_bytes()
    except OSError as exc:
        sys.exit(f"failed to read {path}: {exc}")
    if hashlib.sha256(raw).hexdigest() != expected_sha256:
        sys.exit(f"{path} does not match the {label}")
    return raw


def main(uvb: Path) -> None:
    if "\x00" in str(uvb):
        sys.exit(f"invalid UVB directory path: {uvb!r}")
    uvb = Path(uvb)
    if not uvb.is_dir():
        sys.exit(f"{uvb} does not exist or is not a directory")
    fg11 = uvb / "fg_uvb_dec11" / "fg_uvb_dec11"
    fg11_treecool = fg11 / "TREECOOL_fg_dec11"
    print("FG11  z  log10_Phi_H  Gamma_HI/TREECOOL")
    for z in Z_NODES:
        f = fg11 / f"fg_uvb_dec11_z_{z}.dat"
        raw = _read_verified_bytes(f, FG11_SHA256[z], "FG11 Dec 2011 file")
        try:
            text = raw.decode("utf-8")
            if not _has_data_lines(text):
                raise ValueError(f"{f} contains no data rows")
            d = np.loadtxt(io.StringIO(text), ndmin=2)
            if d.size == 0 or d.shape[1] < 2:
                raise ValueError(f"{f} must contain at least two columns and one row")
            lp, g = phi_gamma(d[:, 0], d[:, 1])
            ref = treecool_gamma(fg11_treecool, z)
        except (OSError, UnicodeDecodeError, ValueError) as exc:
            sys.exit(f"failed to process {f}: {exc}")
        print(f"      {z}  {lp:.4f}  {g / ref:.3f}")

    f20 = uvb / "fg20" / "fg20_spec_nu.dat"
    f20_treecool = uvb / "fg20" / "fg20_treecool_eff_default.dat"
    raw20 = _read_verified_bytes(f20, FG20_SHA256, "FG20 file that built the c23.01 table")
    try:
        lines = raw20.decode("utf-8").splitlines()
        if len(lines) < 2:
            raise ValueError(f"{f20} must contain a redshift header and spectrum rows")
        zs = np.array(lines[0].split(), dtype=np.float64)
        if zs.size == 0 or not np.all(np.isfinite(zs)):
            raise ValueError(f"{f20} has an empty or non-finite redshift header")
        data_rows = [ln.split() for ln in lines[1:] if ln.strip()]
        if len(data_rows) < 2:
            raise ValueError(f"{f20} must contain at least two spectrum rows")
        expected_cols = 1 + zs.size
        if any(len(r) != expected_cols for r in data_rows):
            raise ValueError(f"{f20} spectrum rows do not match header width {expected_cols}")
        rows = np.array(data_rows, dtype=np.float64)
    except (UnicodeDecodeError, ValueError) as exc:
        sys.exit(f"failed to parse {f20}: {exc}")
    print("FG20  z  log10_Phi_H  Gamma_HI/TREECOOL")
    for z in Z_NODES:
        i = int(np.argmin(np.abs(zs - z)))
        if abs(zs[i] - z) >= 1e-9:
            sys.exit(f"{f20} is missing redshift z={z}")
        try:
            lp, g = phi_gamma(rows[:, 0], rows[:, 1 + i])
            ref = treecool_gamma(f20_treecool, z)
        except (OSError, UnicodeDecodeError, ValueError) as exc:
            sys.exit(f"failed to process {f20} at z={z}: {exc}")
        print(f"      {z}  {lp:.4f}  {g / ref:.3f}")


if __name__ == "__main__":
    if len(sys.argv) > 2:
        sys.exit("Usage: python scripts/uvb_photon_flux.py [UVB_DIR]")
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "/data/sborthak/tanmay_home/tools/cloudy/uvb"))
