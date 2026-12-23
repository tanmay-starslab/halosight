#!/usr/bin/env python3
"""Generate the CLOUDY c23.01 / FG20 ionization table embedded in cgs-core.

The deck follows Dylan Nelson's temet ``cosmo/cloudyGrid.py`` (MIT licence, commit
47cd5aa3ee9b6b19aee7bd1b96373ae09a0681f8) with ``uvb="FG20"``: the embedded c17.03 / FG11
table carries the same temet-deck provenance string, axes and u8 encoding. In hot dense (CIE)
gas (log nH >= 1, log T >= 5), where the UVB is irrelevant, the shipped c23.01 and c17.03 LUTs
agree to within one u8 step for 15 of the 16 ions wherever both are above the floor; O VIII
differs by up to 9 steps (0.42 dex) in 46 cells at log T 5.6-5.7. Cells where only one table
is at q = 0 (O VIII 708, Ne VIII 462, O VI 6) are trim edges, not physics.

* single zone (``stop zone 1``, ``set dr 0``), ``iterate to convergence``,
  ``no induced processes``, ``abundances GASS10``, ``metals <[Z]> log``,
  ``constant temperature <logT> log``, ``hden <log nH> log``;
* ``set trim -20`` (not in the temet deck): CLOUDY otherwise drops ion stages below
  ``trimhi = 1e-6`` / ``trimlo = 1e-10`` (c23.01 ``ionbal.cpp``) and reports them as -30, so
  upper stages fall off a cliff from about log f = -6 straight to the -12 LUT floor. The
  shipped ``cloudy_ions_16_c23_fg20.bin`` was rebuilt with this line (#1540); the previous table,
  built with CLOUDY's default trim, held q = 0 next to a T or nH neighbour with log f >= -10 in
  876 (Si IV) to 2,388 (Fe XVII) of 102,480 cells per ion (recounted for the old table, T and nH neighbours at f >= -10; 12 to 474
  remain in the rebuilt one, so q = 0 in high ions can still be a residual trim edge);
* UVB attenuated above 1 Ryd by the Rahmati et al. (2013, MNRAS 430, 2427,
  doi:10.1093/mnras/stt066) self-shielding fit (frequency dependence through the Verner et al.
  1996 H I cross-section). Two coefficient modes are supported via ``--shielding``:
  - ``temet-fg09`` (default, used for the currently shipped table): fixed FG09 Gamma_UVB and
    gray opacity from temet ``cosmo/hydrogen.py`` (``uvbPhotoionAtten`` at the pinned commit),
    which keeps FG09 coefficients for any UVB. Relative to FG20-derived coefficients, this
    offsets ``n_H,ssh`` by +0.06 dex at z = 0 and -0.20 to -0.07 dex at z = 0.5-3.
  - ``fg20-derived`` (opt-in): integrates Gamma_HI(z) and gray cross-section sigma_bar_HI(z)
    directly from ``fg20_spec_nu.dat`` using Verner et al. (1996) sigma_HI(nu).
* Redshift-grid interpolation error: linear interpolation of the 4D LUT between the 5 redshift
  nodes ``[0, 0.5, 1, 2, 3]`` underestimates ``log10 Gamma_HI^FG20(z)`` by up to 0.080 dex
  (at z = 1.46; up to 0.056 dex at z = 0.22, 0.039 dex at z = 0.74, and 0.012 dex at z = 2.44)
  because ``log10 Gamma_HI^FG20(z)`` is concave between nodes;
* ``save last ionization means`` and ``save last lines, emissivity`` (4 pi j, erg s^-1 cm^-3).
  The HDF5 keeps both; ``pack`` embeds the 16-ion fractions (``cloudy_ions_16_c23_fg20.bin``) and
  O II, O III, N II and H II (``cloudy_ions_extra_c23_fg20.bin``), not the emissivities.

Grid (identical to the embedded c17.03 LUT so both share one decoder):
log nH = -7.0..4.0 step 0.2 (56), [Z/Zsun] = -3.0..1.0 step 0.8 (6),
log T = 3.0..9.0 step 0.1 (61), z = 0, 0.5, 1, 2, 3 (5) -> 102,480 single-zone models.

The full grid ran as a 256-task SLURM array (one ``run --shard $SLURM_ARRAY_TASK_ID --nshards 256``
per task); ``run`` resumes from its shard file, so failed tasks can simply be resubmitted.

Sub-commands::

    deck   --z 0 --lognh -3 --logz 0 --logt 5.5          print one deck
    run    --shard i --nshards N --out DIR               run one shard (SLURM array task)
    gather --out DIR --h5 grid.hdf5                      assemble shards into HDF5
    pack   --h5 grid.hdf5 --dest crates/cgs-core/data     write the embedded u8 ion LUT + meta JSON
    pack-stages --h5 grid.hdf5 --dest crates/cgs-core/data  write every stored stage (u8, gzip) + meta JSON
    spot   --ids 1 2 3 --keep DIR --tsv FILE              direct single-model runs for the table tests

``run`` and ``gather`` take ``--elements 10`` (default: the ten elements ``pack`` needs) or
``--elements 30`` (every element CLOUDY solves, H to Zn: the shipped all-stage table). The deck is
the same for both: it has no ``element off`` line, so CLOUDY always solves all 30 and
``--elements`` only chooses which rows of ``ion.txt`` are kept.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

import numpy as np

CLOUDY_ROOT = Path(os.environ.get("CLOUDY_C23_ROOT", "/data/sborthak/tanmay_home/tools/cloudy/c23.01"))
CLOUDY_EXE = CLOUDY_ROOT / "source" / "cloudy.exe"
FG20_FILE = Path(
    os.environ.get("FG20_SPEC_NU", "/data/sborthak/tanmay_home/tools/cloudy/uvb/fg20/fg20_spec_nu.dat")
)
FG20_SHA256 = "d0c04468e1fe8543d682ac67da2534404b9a999ab92f302450ddaf86f0b2bafe"
TEMET_COMMIT = "47cd5aa3ee9b6b19aee7bd1b96373ae09a0681f8"

EPS = 1e-4
DENS = np.round(np.arange(-7.0, 4.0 + EPS, 0.2), 4)
METALS = np.round(np.arange(-3.0, 1.0 + EPS, 0.8), 4)
TEMPS = np.round(np.arange(3.0, 9.0 + EPS, 0.1), 4)
REDSHIFTS = np.array([0.0, 0.5, 1.0, 2.0, 3.0])
DENS[np.abs(DENS) < EPS] = 0.0
METALS[np.abs(METALS) < EPS] = 0.0
N_MODELS = REDSHIFTS.size * DENS.size * METALS.size * TEMPS.size

# Elements kept from 'save last ionization means' (CLOUDY row label -> max stages kept).
ELEMENTS = {
    "Hydrogen": 3, "Helium": 3, "Carbon": 7, "Nitrogen": 8, "Oxygen": 9, "Neon": 11,
    "Magnesium": 13, "Silicon": 15, "Sulphur": 17, "Iron": 27,
}
MAX_STAGES = 27

# Every element CLOUDY solves, in order of atomic number: row label of 'save ionization means'
# (c23.01 elementnames.h) -> symbol. Stages kept per element: Z + 1; hydrogen has a third column, H2.
SYMBOLS = {
    "Hydrogen": "H", "Helium": "He", "Lithium": "Li", "Beryllium": "Be", "Boron": "B", "Carbon": "C",
    "Nitrogen": "N", "Oxygen": "O", "Fluorine": "F", "Neon": "Ne", "Sodium": "Na", "Magnesium": "Mg",
    "Aluminium": "Al", "Silicon": "Si", "Phosphorus": "P", "Sulphur": "S", "Chlorine": "Cl", "Argon": "Ar",
    "Potassium": "K", "Calcium": "Ca", "Scandium": "Sc", "Titanium": "Ti", "Vanadium": "V", "Chromium": "Cr",
    "Manganese": "Mn", "Iron": "Fe", "Cobalt": "Co", "Nickel": "Ni", "Copper": "Cu", "Zinc": "Zn",
}
ELEMENTS_30 = {name: max(z + 1, 3) for z, name in enumerate(SYMBOLS, start=1)}
ELEMENT_SETS = {"10": ELEMENTS, "30": ELEMENTS_30}

# The 16 canonical cgs-core IonId rows (order = IonId::index()): (name, element, 0-based stage).
IONS_16 = [
    ("HI", "Hydrogen", 0), ("OI", "Oxygen", 0), ("MgII", "Magnesium", 1), ("FeII", "Iron", 1),
    ("SiII", "Silicon", 1), ("CII", "Carbon", 1), ("SiIII", "Silicon", 2), ("CIII", "Carbon", 2),
    ("SiIV", "Silicon", 3), ("CIV", "Carbon", 3), ("NV", "Nitrogen", 4), ("OVI", "Oxygen", 5),
    ("NeVIII", "Neon", 7), ("OVII", "Oxygen", 6), ("OVIII", "Oxygen", 7), ("FeXVII", "Iron", 16),
]

# Extra stages outside the 16 IonId rows, packed to their own LUT with the same layout
# (cloudy_ions_extra_c23_fg20.bin): exact CLOUDY fractions for the [O II] 3727, [O III] 5007
# and [N II] 6583 emitters, which the 16-ion table does not carry, plus H II. H II is stored
# directly because 1 - f(H I) is ill-conditioned: u8 steps are 0.047 dex, so f(H I) >= 0.977
# quantizes to 1 and n_e collapses to its neutral floor (#2783).
IONS_EXTRA = [("OII", "Oxygen", 1), ("OIII", "Oxygen", 2), ("NII", "Nitrogen", 1), ("HII", "Hydrogen", 1)]

# Fifth extra row "NE": CLOUDY's own electron density, n_e / (NE_NORM n_H), rebuilt from the saved
# ion fractions of all ten elements (sum over elements of A_X * sum_k k f_k). The (1.16 f(H II) +
# 1e-4 f(H I)) closure omits the electrons from C, Mg, Si, S, Fe in cool dense gas, where the
# floor undershoots CLOUDY by 0.4-0.5 dex at n_H >= 100 and T ~ 6300 K, and so the [O II]
# emissivity by 0.3-0.6 dex (#2783). NE_NORM keeps the ratio <= 1 inside the u8 range
# (fully ionized H + He + metals at [Z] = 1 gives n_e/n_H ~ 1.3).
NE_NORM = 1.5
# log10 A_X / A_H, Grevesse, Asplund, Sauval & Scott 2010 (Ap&SS 328, 179) = CLOUDY "abundances GASS10".
LOG_ABUND_GASS10 = {
    "Helium": -1.07, "Carbon": -3.57, "Nitrogen": -4.17, "Oxygen": -3.31, "Neon": -4.07,
    "Magnesium": -4.40, "Silicon": -4.49, "Sulphur": -4.88, "Iron": -4.50,
}

# CLOUDY c23.01 line labels saved per model (exact c23 labels, so CLOUDY never substitutes a
# "best match"; O  8 18.9689A is the c23 Lyman-alpha doublet blend).
EMISSION_LABELS = [
    "H  1 6562.80A", "H  1 1215.67A", "H  1 4861.32A", "O  2 3726.03A", "O  2 3728.81A",
    "O  3 5006.84A", "N  2 6583.45A", "Blnd 2798.00A", "C  3 977.020A", "C  4 1548.19A",
    "C  4 1550.77A", "O  6 1031.91A", "O  6 1037.61A", "O  7 21.6020A", "O  8 18.9689A",
    "Fe25 1.85040A", "He 2 1640.41A", "Si 3 1206.50A", "N  5 1238.82A", "N  5 1242.80A",
]

LOGF_MIN, LOGF_MAX = -12.0, 0.0
HIGH_FREQ_JNU = -35.0
H_PLANCK_ERG_S = 6.62607015e-27
SHIELDING_MODES = ("temet-fg09", "fg20-derived")
DEFAULT_SHIELDING = "temet-fg09"
# Keep every ion stage down to 1e-20, well below the LUT floor (see module docstring).
TRIM = "set trim -20"
# Recorded in the meta JSON when the HDF5 predates the TRIM line (no 'cloudy_trim' attribute).
TRIM_DEFAULT_NOTE = (
    "CLOUDY default (trimhi 1e-6, trimlo 1e-10): trimmed stages are stored as q = 0, so q = 0 in an "
    "upper ion stage can mean anything below about 1e-6"
)


def _require_finite_scalar(value: float, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float, np.integer, np.floating)):
        raise ValueError(f"{name} must be a finite real number, got {value!r}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _target_file_mode(path: Path) -> int:
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        return 0o666 & ~umask


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    target_mode = _target_file_mode(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=path.parent, prefix=f".{path.name}.", suffix=".tmp", delete=False
        ) as fh:
            tmp_path = Path(fh.name)
            fh.write(data)
            fh.flush()
        os.chmod(tmp_path, target_mode)
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def model_params(mid: int) -> tuple[float, float, float, float]:
    """Model id -> (z, log nH, [Z], log T); order z, density, metal, temperature (temet order)."""
    if isinstance(mid, bool) or not isinstance(mid, (int, np.integer)):
        raise ValueError(f"model id must be an integer, got {mid!r}")
    mid_i = int(mid)
    if mid_i < 0 or mid_i >= N_MODELS:
        raise ValueError(f"model id out of range [0, {N_MODELS}): {mid_i}")
    it = mid_i % TEMPS.size
    rest = mid_i // TEMPS.size
    iZ = rest % METALS.size
    rest //= METALS.size
    inh = rest % DENS.size
    iz = rest // DENS.size
    return float(REDSHIFTS[iz]), float(DENS[inh]), float(METALS[iZ]), float(TEMPS[it])


# ---------------------------------------------------------------- UVB + shielding (temet port)
_FG20_CACHE: dict = {}


def load_fg20(redshift: float) -> tuple[np.ndarray, np.ndarray]:
    """FG20 J_nu at the tabulated redshift closest to ``redshift`` in CLOUDY units log10(4 pi J_nu)."""
    z = _require_finite_scalar(redshift, "redshift")
    if "tab" not in _FG20_CACHE:
        lines = [ln.strip() for ln in FG20_FILE.read_text(encoding="utf-8").splitlines() if ln.strip()]
        if len(lines) < 2:
            raise ValueError(f"FG20 table {FG20_FILE} is empty or missing data rows")
        zs = np.array([float(v) for v in lines[0].split()], dtype=np.float64)
        if zs.size == 0 or not np.all(np.isfinite(zs)):
            raise ValueError(f"FG20 table {FG20_FILE} has invalid redshift header")
        parsed_rows: list[list[float]] = []
        expected_cols = zs.size + 1
        for idx, ln in enumerate(lines[1:], start=2):
            vals = [float(v) for v in ln.split()]
            if len(vals) != expected_cols:
                raise ValueError(
                    f"FG20 table {FG20_FILE} row {idx}: expected {expected_cols} columns, got {len(vals)}"
                )
            parsed_rows.append(vals)
        rows = np.array(parsed_rows, dtype=np.float64)
        if not np.all(np.isfinite(rows)):
            raise ValueError(f"FG20 table {FG20_FILE} contains non-finite values")
        if np.any(rows[:, 0] <= 0.0):
            raise ValueError(f"FG20 table {FG20_FILE} contains non-positive frequencies")
        _FG20_CACHE["tab"] = (zs, rows[:, 0], rows[:, 1:])
    zs, freq, jnu = _FG20_CACHE["tab"]
    if zs.size == 0 or freq.size == 0 or jnu.shape != (freq.size, zs.size):
        raise ValueError("FG20 table cache is malformed or empty")
    iz = int(np.argmin(np.abs(zs - z)))
    j = jnu[:, iz].astype(np.float64)
    if not np.all(np.isfinite(j)):
        raise ValueError("FG20 table contains non-finite J_nu values")
    out = np.full_like(j, HIGH_FREQ_JNU)
    pos = j > 0
    out[pos] = np.log10(4.0 * np.pi) + np.log10(j[pos]) - 21.0
    return freq.astype(np.float64), out


def hi_cross_section(e_ev: np.ndarray) -> np.ndarray:
    """Verner et al. (1996) H I photoionization cross-section [cm^2] (temet photoCrossSec)."""
    nuthr, nu0, sigma0, ya, pp = 13.6, 0.4298, 5.475e4 * 1e-18, 32.88, 2.963
    e_arr = np.asarray(e_ev, dtype=np.float64)
    out = np.zeros_like(e_arr, dtype=np.float64)
    mask = np.isfinite(e_arr) & (e_arr >= nuthr)
    if np.any(mask):
        x = e_arr[mask] / nu0
        y = np.abs(x)
        ff = (x - 1.0) ** 2 * y ** (0.5 * pp - 5.5) * (1.0 + np.sqrt(y / ya)) ** (-pp)
        out[mask] = sigma0 * ff
    return out


def _trapz(y: np.ndarray, x: np.ndarray) -> float:
    fn = getattr(np, "trapezoid", None) or np.trapz
    return float(fn(y, x))


def fg20_photoion_params(redshift: float) -> tuple[float, float]:
    """Derive (Gamma_HI [s^-1], sigma_bar_HI [cm^2]) at ``redshift`` from ``fg20_spec_nu.dat``.

    Integrates over nu >= 1 Ryd using ``hi_cross_section`` (Verner et al. 1996) and
    ``dnu / nu = d(ln nu)``.
    """
    z = _require_finite_scalar(redshift, "redshift")
    load_fg20(z)
    zs, freq, jnu = _FG20_CACHE["tab"]
    iz = int(np.argmin(np.abs(zs - z)))
    mask = freq >= 1.0
    if int(np.count_nonzero(mask)) < 2:
        return 0.0, 0.0
    f_m = freq[mask].astype(np.float64)
    j_raw = jnu[mask, iz].astype(np.float64)
    if not (np.all(np.isfinite(f_m)) and np.all(f_m > 0.0) and np.all(np.isfinite(j_raw))):
        raise ValueError("FG20 table contains non-finite values or non-positive frequencies")
    j_cgs = np.maximum(j_raw, 0.0) * 1e-21
    sig_m = hi_cross_section(13.6 * f_m)
    ln_f = np.log(f_m)
    flux_per_ln_nu = 4.0 * np.pi * (j_cgs / H_PLANCK_ERG_S)
    gamma = _trapz(flux_per_ln_nu * sig_m, ln_f)
    photon_flux = _trapz(flux_per_ln_nu, ln_f)
    sigma_bar = gamma / photon_flux if photon_flux > 0.0 else 0.0
    return gamma, sigma_bar


def rahmati13_atten(
    log_nh: np.ndarray, log_t: float, redshift: float, shielding: str = DEFAULT_SHIELDING
) -> np.ndarray:
    """Rahmati+13 Gamma/Gamma_UVB with ``temet-fg09`` (default) or ``fg20-derived`` coefficients."""
    lt = _require_finite_scalar(log_t, "log_t")
    z = _require_finite_scalar(redshift, "redshift")
    log_nh_arr = np.asarray(log_nh, dtype=np.float64)
    if not np.all(np.isfinite(log_nh_arr)):
        raise ValueError("log_nh must contain only finite values")
    if shielding == "temet-fg09":
        zz = [0, 1, 2, 3, 4, 5, 6, 7, 8, 22]
        gray = [2.59e-18, 2.37e-18, 2.27e-18, 2.15e-18, 2.02e-18, 1.94e-18, 1.82e-18, 1.71e-18, 1.60e-18, 2.8e-20]
        gam = [3.99e-14, 3.03e-13, 6e-13, 5.53e-13, 4.31e-13, 3.52e-13, 2.678e-13, 1.81e-13, 9.43e-14, 1e-20]
        g_z = float(np.interp(z, zz, gam))
        s_z = float(np.interp(z, zz, gray))
    elif shielding == "fg20-derived":
        g_z, s_z = fg20_photoion_params(z)
    else:
        raise ValueError(f"unknown shielding mode {shielding!r}; expected one of {SHIELDING_MODES}")
    if not (math.isfinite(g_z) and math.isfinite(s_z) and g_z > 0.0 and s_z > 0.0):
        raise ValueError(f"invalid photoionization parameters for shielding={shielding!r}: g_z={g_z!r}, s_z={s_z!r}")
    f_bar = 0.167
    log_n_ssh = (
        math.log10(6.73e-3)
        - (2.0 / 3.0) * math.log10(s_z / 2.49e-18)
        + 0.17 * (lt - 4.0)
        + (2.0 / 3.0) * math.log10(g_z / 1e-12)
        - (1.0 / 3.0) * math.log10(f_bar / 0.17)
    )
    if not math.isfinite(log_n_ssh):
        raise ValueError("computed self-shielding density is non-finite")
    log_r = log_nh_arr - log_n_ssh
    out = np.zeros_like(log_r, dtype=np.float64)
    small = log_r < -300.0
    mid = (~small) & (log_r <= 300.0)
    out[small] = 1.0
    if np.any(mid):
        with np.errstate(over="ignore", under="ignore"):
            r = 10.0 ** log_r[mid]
            out[mid] = 0.98 * (1.0 + r**1.64) ** (-2.28) + 0.02 * (1.0 + r) ** (-0.84)
    return out


def uvb_lines(
    redshift: float, log_nh: float, log_t: float, shielding: str = DEFAULT_SHIELDING
) -> list[str]:
    z = _require_finite_scalar(redshift, "redshift")
    nh = _require_finite_scalar(log_nh, "log_nh")
    lt = _require_finite_scalar(log_t, "log_t")
    freq, jnu = load_fg20(z)
    if freq.size == 0 or jnu.size == 0 or freq.size != jnu.size:
        raise ValueError("FG20 spectrum arrays must be non-empty and equal length")
    if not (np.all(np.isfinite(freq)) and np.all(np.isfinite(jnu)) and np.all(freq > 0.0)):
        raise ValueError("FG20 spectrum contains non-finite values or non-positive frequencies")
    cs = hi_cross_section(13.6 * freq) / hi_cross_section(np.array([13.6]))[0]
    ind = cs > 0
    jnu = jnu.copy()
    if np.any(ind):
        atten = rahmati13_atten(nh + np.log10(cs[ind]), lt, z, shielding=shielding)
        jnu[ind] += np.log10(np.maximum(atten, 1e-300))
    # Python floats: under numpy >= 2, repr(np.float64) is "np.float64(...)", which CLOUDY rejects.
    freq, jnu = freq.tolist(), jnu.tolist()
    out = [f"interpolate (0.0 , {HIGH_FREQ_JNU})", f"continue ({freq[0] * 0.99999!r} , {HIGH_FREQ_JNU})"]
    out += [f"continue ({f!r} , {j!r})" for f, j in zip(freq, jnu)]
    out.append(f"continue ({freq[-1] * 1.0001!r} , {HIGH_FREQ_JNU})")
    out.append(f"continue (7354000.0 , {HIGH_FREQ_JNU})")
    out.append(f"f(nu)={jnu[0]!r} at {freq[0]!r} Ryd")
    return out


def make_deck(
    redshift: float, log_nh: float, metal: float, log_t: float, shielding: str = DEFAULT_SHIELDING
) -> str:
    z = _require_finite_scalar(redshift, "redshift")
    nh = _require_finite_scalar(log_nh, "log_nh")
    met = _require_finite_scalar(metal, "metal")
    lt = _require_finite_scalar(log_t, "log_t")
    lines = ["no induced processes", "abundances GASS10", "iterate to convergence", "stop zone 1", "set dr 0", TRIM]
    lines += uvb_lines(z, nh, lt, shielding=shielding)
    lines += [f"hden {nh} log", f"metals {met} log", f"constant temperature {lt} log"]
    lines.append('save last ionization means "ion.txt"')
    lines.append('save last lines, emissivity, "em.txt"')
    lines += EMISSION_LABELS
    lines.append("end of lines")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- parsing
_NUM = re.compile(r"-?\d+\.\d+")
_LABEL = re.compile(r"[A-Za-z]+")


def parse_ion_means(text: str, elements: dict[str, int] = ELEMENTS, strict: bool = False) -> np.ndarray:
    """'save last ionization means' -> (len(elements), max stages) log10 fractions (-30 = absent).

    CLOUDY does not print the upper stages it trimmed, so a short row is normal and its missing
    stages stay at -30. ``strict`` raises when a whole row of ``elements`` is missing, so a grid
    run cannot store a silent -30 for an element CLOUDY did print.
    """
    out = np.full((len(elements), max(elements.values())), -30.0, dtype=np.float32)
    text = text.replace("\r\n", "\n").replace("\n    ", "")
    names = list(elements)
    seen = set()
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        # CLOUDY prints the label as "%10.10s" and no space before a 7-character value such as
        # -30.000, so "Phosphorus-30.000" has no whitespace to split on: take the leading letters.
        label = _LABEL.match(line)
        tok = label.group() if label else ""
        if tok not in elements:
            continue
        vals = [float(v) for v in _NUM.findall(line[len(tok):])]
        k = names.index(tok)
        n = min(len(vals), elements[tok])
        if not all(math.isfinite(v) for v in vals[:n]):
            raise ValueError(f"non-finite ionization fraction for {tok}")
        out[k, :n] = vals[:n]
        if n:
            seen.add(tok)
    if strict and len(seen) != len(elements):
        raise ValueError(f"elements missing in the ionization output: {sorted(set(elements) - seen)}")
    return out


def parse_emissivity(text: str) -> np.ndarray:
    rows = [r for r in text.replace("e -", "e-").splitlines() if r.strip()]
    if len(rows) < 2:
        raise ValueError("emissivity output must contain a header row and a data row")
    header = rows[0].lstrip("#").split("\t")[1:]
    raw_vals = rows[1].split("\t")[1:]
    if not header or len(header) != len(raw_vals):
        raise ValueError(
            f"emissivity header/value column mismatch: {len(header)} headers vs {len(raw_vals)} values"
        )
    vals = np.array(raw_vals, dtype=np.float64)
    if not np.all(np.isfinite(vals)):
        raise ValueError("emissivity output contains non-finite values")
    lookup = {h.strip(): v for h, v in zip(header, vals)}
    out = np.zeros(len(EMISSION_LABELS))
    for i, lab in enumerate(EMISSION_LABELS):
        key = next((h for h in lookup if h.startswith(lab.strip())), None)
        if key is None:
            raise KeyError(f"line {lab!r} missing in emissivity output; header={header[:6]}")
        out[i] = lookup[key]
    return out


def run_model(
    mid: int, workdir: Path, shielding: str = DEFAULT_SHIELDING, elements: dict[str, int] = ELEMENTS,
    keep: Path | None = None,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Run one model. ``keep``: directory that receives the deck, ``ion.txt`` and the main output."""
    if shielding not in SHIELDING_MODES:
        raise ValueError(f"unknown shielding mode {shielding!r}; expected one of {SHIELDING_MODES}")
    z, nh, metal, t = model_params(mid)
    d = workdir / f"m{int(mid)}"
    d.mkdir(parents=True, exist_ok=True)
    try:
        (d / "m.in").write_text(make_deck(z, nh, metal, t, shielding=shielding), encoding="utf-8")
        t0 = time.time()
        rc = subprocess.run([str(CLOUDY_EXE), "-r", "m"], cwd=d, capture_output=True, timeout=1800)
        dt = time.time() - t0
        out_txt = (d / "m.out").read_text(encoding="utf-8", errors="replace") if (d / "m.out").exists() else ""
        if rc.returncode != 0 or "Cloudy exited OK" not in out_txt:
            tail = out_txt[-1500:]
            raise RuntimeError(f"model {mid} failed rc={rc.returncode}: {tail}")
        if keep is not None:
            keep.mkdir(parents=True, exist_ok=True)
            for name in ("m.in", "ion.txt", "m.out"):
                shutil.copyfile(d / name, keep / f"m{int(mid)}_{name}")
        # Strict for the 30-element set only: the 10-element path stays as the shipped table was built.
        ions = parse_ion_means((d / "ion.txt").read_text(encoding="utf-8"), elements, strict=elements is not ELEMENTS)
        em = parse_emissivity((d / "em.txt").read_text(encoding="utf-8"))
        return ions, em, dt
    finally:
        shutil.rmtree(d, ignore_errors=True)


def _validate_shard_arrays(
    name: str, ids: np.ndarray, ions: np.ndarray, em: np.ndarray, cpu: np.ndarray,
    elements: dict[str, int] = ELEMENTS,
) -> None:
    if ids.ndim != 1 or not np.issubdtype(ids.dtype, np.integer):
        raise ValueError(f"{name}: 'ids' must be a 1-D integer array")
    n = int(ids.size)
    if n and (int(ids.min()) < 0 or int(ids.max()) >= N_MODELS):
        raise ValueError(f"{name}: 'ids' out of range [0, {N_MODELS})")
    if ions.shape != (n, len(elements), max(elements.values())):
        raise ValueError(f"{name}: unexpected 'ions' shape {ions.shape} for {len(elements)} elements")
    if em.shape != (n, len(EMISSION_LABELS)):
        raise ValueError(f"{name}: unexpected 'em' shape {em.shape}")
    if cpu.shape != (n,):
        raise ValueError(f"{name}: unexpected 'cpu' shape {cpu.shape}")
    for arr_name, arr in (("ions", ions), ("em", em), ("cpu", cpu)):
        if not (np.issubdtype(arr.dtype, np.floating) or np.issubdtype(arr.dtype, np.integer)):
            raise ValueError(f"{name}: '{arr_name}' must have a real numeric dtype, got {arr.dtype}")
    if np.isinf(ions).any() or np.isinf(em).any() or np.isinf(cpu).any():
        raise ValueError(f"{name}: shard contains infinite values")


def _load_shard(path: Path, elements: dict[str, int] = ELEMENTS) -> dict[str, np.ndarray]:
    try:
        with np.load(path, allow_pickle=False) as d:
            data = {k: d[k] for k in d.files}
    except (OSError, ValueError, EOFError, zipfile.BadZipFile) as exc:
        raise SystemExit(f"corrupt shard file {path.name}: {exc}")
    for key in ("ids", "ions", "em", "cpu"):
        if key not in data:
            raise SystemExit(f"malformed shard file {path.name}: missing key {key!r}")
    try:
        _validate_shard_arrays(path.name, data["ids"], data["ions"], data["em"], data["cpu"], elements)
    except ValueError as exc:
        raise SystemExit(str(exc))
    return data


def cmd_run(a: argparse.Namespace) -> None:
    if isinstance(a.nshards, bool) or a.nshards < 1:
        sys.exit(f"--nshards must be >= 1, got {a.nshards!r}")
    if isinstance(a.shard, bool) or a.shard < 0:
        sys.exit(f"--shard must be >= 0, got {a.shard!r}")
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    shielding = getattr(a, "shielding", DEFAULT_SHIELDING)
    if shielding not in SHIELDING_MODES:
        sys.exit(f"unknown shielding mode {shielding!r}; expected one of {SHIELDING_MODES}")
    elements = ELEMENT_SETS[getattr(a, "elements", "10")]
    ids = np.arange(a.shard, N_MODELS, a.nshards) if a.ids is None else np.array(a.ids, dtype=np.int64)
    for mid in ids:
        try:
            model_params(mid)
        except ValueError as exc:
            sys.exit(str(exc))
    path = out / f"shard_{a.shard:04d}.npz"
    done: dict[int, tuple] = {}
    prev = _load_shard(path, elements) if path.exists() else None
    if prev is not None and str(prev.get("trim", "")) != TRIM:
        print(f"shard {a.shard}: discarding models run without {TRIM!r}", flush=True)
        prev = None
    if prev is not None and str(prev.get("shielding", DEFAULT_SHIELDING)) != shielding:
        print(f"shard {a.shard}: discarding models run with different shielding mode", flush=True)
        prev = None
    if prev is not None:
        for i, m in enumerate(prev["ids"]):
            done[int(m)] = (prev["ions"][i], prev["em"][i], float(prev["cpu"][i]))
    tmp = Path(tempfile.mkdtemp(prefix="c23fg20_", dir=os.environ.get("TMPDIR", "/tmp")))
    failures = []

    def flush() -> None:
        ks = sorted(done)
        tmp_npz = Path(str(path) + ".tmp.npz")
        try:
            np.savez_compressed(
                tmp_npz, ids=np.array(ks, dtype=np.int64),
                ions=np.array([done[k][0] for k in ks], dtype=np.float32).reshape(
                    len(ks), len(elements), max(elements.values())
                ),
                em=np.array([done[k][1] for k in ks], dtype=np.float64).reshape(len(ks), len(EMISSION_LABELS)),
                cpu=np.array([done[k][2] for k in ks], dtype=np.float32), trim=np.array(TRIM),
                shielding=np.array(shielding),
            )
            os.replace(tmp_npz, path)
        except Exception:
            tmp_npz.unlink(missing_ok=True)
            raise

    try:
        for n, mid in enumerate(ids):
            if int(mid) in done:
                continue
            try:
                if elements is not ELEMENTS:
                    done[int(mid)] = run_model(int(mid), tmp, shielding=shielding, elements=elements)
                elif shielding == DEFAULT_SHIELDING:
                    done[int(mid)] = run_model(int(mid), tmp)
                else:
                    done[int(mid)] = run_model(int(mid), tmp, shielding=shielding)
            except Exception as exc:  # noqa: BLE001 - record and continue, re-run later
                failures.append(int(mid))
                print(f"FAIL {exc}", file=sys.stderr, flush=True)
            if n % 50 == 0:
                flush()
                print(f"shard {a.shard}: {len(done)}/{len(ids)}", flush=True)
        flush()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    _atomic_write_bytes(out / f"shard_{a.shard:04d}.failed.json", json.dumps(failures).encode("utf-8"))
    print(f"shard {a.shard} done: {len(done)} ok, {len(failures)} failed", flush=True)


def cmd_gather(a: argparse.Namespace) -> None:
    import h5py

    shielding = getattr(a, "shielding", DEFAULT_SHIELDING)
    if shielding not in SHIELDING_MODES:
        sys.exit(f"unknown shielding mode {shielding!r}; expected one of {SHIELDING_MODES}")
    elements = ELEMENT_SETS[getattr(a, "elements", "10")]
    ions = np.full((N_MODELS, len(elements), max(elements.values())), np.nan, dtype=np.float32)
    em = np.full((N_MODELS, len(EMISSION_LABELS)), np.nan, dtype=np.float64)
    cpu = np.zeros(N_MODELS, dtype=np.float32)
    for p in sorted(Path(a.out).glob("shard_*.npz")):
        d = _load_shard(p, elements)
        if str(d.get("trim", "")) != TRIM:
            sys.exit(f"{p.name} was run without {TRIM!r}; re-run that shard")
        shard_shielding = str(d.get("shielding", DEFAULT_SHIELDING))
        if shard_shielding != shielding:
            sys.exit(f"{p.name} used shielding={shard_shielding!r}, expected {shielding!r}; re-run that shard")
        if d["ids"].size:
            ions[d["ids"]] = d["ions"]
            em[d["ids"]] = d["em"]
            cpu[d["ids"]] = d["cpu"]
    missing = int(np.isnan(ions[:, 0, 0]).sum())
    print(f"models: {N_MODELS}, missing: {missing}, cpu hours: {cpu.sum() / 3600:.1f}")
    if missing and not a.allow_missing:
        sys.exit(f"{missing} models missing; re-run failed shards first")
    shape = (REDSHIFTS.size, DENS.size, METALS.size, TEMPS.size)
    with h5py.File(a.h5, "w") as f:
        for k, (el, nst) in enumerate(elements.items()):
            arr = ions[:, k, :nst].T.reshape((nst,) + shape)
            f.create_dataset(el, data=arr, compression="gzip")
            f[el].attrs["NumIons"] = nst
        g = f.create_group("emissivity")
        for i, lab in enumerate(EMISSION_LABELS):
            with np.errstate(divide="ignore", invalid="ignore"):
                v = np.where(em[:, i] > 0, np.log10(np.maximum(em[:, i], 1e-300)), -60.0)
            g.create_dataset(lab, data=v.reshape(shape).astype(np.float32), compression="gzip")
        f.attrs["redshift"] = REDSHIFTS
        f.attrs["dens"] = DENS
        f.attrs["metal"] = METALS
        f.attrs["temp"] = TEMPS
        f.attrs["cloudy_version"] = "c23.01"
        f.attrs["cloudy_exe_sha256"] = sha256(CLOUDY_EXE)
        f.attrs["uvb"] = "FG20 (fg20_spec_nu.dat)"
        f.attrs["uvb_sha256"] = FG20_SHA256
        f.attrs["deck_reference"] = f"temet cosmo/cloudyGrid.py @ {TEMET_COMMIT}"
        f.attrs["cloudy_trim"] = TRIM
        f.attrs["self_shielding"] = shielding
        f.attrs["cpu_hours"] = float(cpu.sum() / 3600)
    print(f"wrote {a.h5}")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def q8(logf: np.ndarray) -> np.ndarray:
    norm = np.clip((logf - LOGF_MIN) / (LOGF_MAX - LOGF_MIN), 0.0, 1.0)
    return np.round(norm * 255.0).astype(np.uint8)


def _h5_provenance(f) -> tuple[str, dict]:
    """(``source`` string, ``provenance`` dict) of the meta JSON, from the HDF5 attributes."""
    cpu_h = float(f.attrs.get("cpu_hours", 0.0))
    if not math.isfinite(cpu_h):
        sys.exit(f"non-finite cpu_hours attribute: {cpu_h!r}")
    shielding = str(f.attrs.get("self_shielding", DEFAULT_SHIELDING))
    if shielding not in SHIELDING_MODES:
        sys.exit(f"unknown self_shielding attribute {shielding!r}; expected one of {SHIELDING_MODES}")
    shielding_label = (
        "Rahmati+13 self-shielding (FG20-derived Gamma_HI and sigma_bar_HI)"
        if shielding == "fg20-derived"
        else "temet hydrogen.uvbPhotoionAtten self-shielding"
    )
    return f"CLOUDY c23.01 (FG20 UVB, GASS10 solar abundances, {shielding_label})", {
        "cloudy_version": "c23.01", "cloudy_exe_sha256": str(f.attrs.get("cloudy_exe_sha256", "")),
        "uvb_file": "fg20_spec_nu.dat (Faucher-Giguere 2020, MNRAS 493, 1614)", "uvb_sha256": FG20_SHA256,
        "deck_reference": f"temet cosmo/cloudyGrid.py @ {TEMET_COMMIT}", "model_wall_hours": round(cpu_h, 2),
        "cloudy_trim": str(f.attrs.get("cloudy_trim", TRIM_DEFAULT_NOTE)),
        "self_shielding": shielding,
        "generator": "scripts/cloudy_c23_fg20_grid.py",
    }


def _axes_meta() -> dict:
    return {
        "redshifts": REDSHIFTS.tolist(),
        "nH_min": float(DENS[0]), "nH_max": float(DENS[-1]), "nH_len": int(DENS.size),
        "Z_min": float(METALS[0]), "Z_max": float(METALS[-1]), "Z_len": int(METALS.size),
        "T_min": float(TEMPS[0]), "T_max": float(TEMPS[-1]), "T_len": int(TEMPS.size),
    }


U8_ENCODING = "u8, q = round(255 * (log10 f - logf_min) / (logf_max - logf_min)), q = 0 at or below the floor"


def cmd_pack(a: argparse.Namespace) -> None:
    """Quantize the 16 cgs-core ions to the embedded u8 LUT layout of ``cloudy_ions_16.bin``."""
    import h5py

    dest = Path(a.dest)

    def quantize(f, rows):
        ion_q = []
        for _, el, st in rows:
            if el not in f:
                sys.exit(f"missing HDF5 dataset {el!r}")
            if st >= f[el].shape[0]:
                sys.exit(f"{el} stage {st + 1}: out of bounds for shape {f[el].shape}")
            logf = f[el][st].astype(np.float64)  # (z, nH, Z, T)
            if np.isnan(logf).any():
                sys.exit(f"{el} stage {st + 1}: {int(np.isnan(logf).sum())} missing models; re-run them first")
            if np.isinf(logf).any():
                sys.exit(f"{el} stage {st + 1}: {int(np.isinf(logf).sum())} non-finite models; re-run them first")
            ion_q.append(q8(logf))
        return np.stack(ion_q, axis=0)

    def electron_row(f):
        """log10(n_e / (NE_NORM n_H)) on the (z, nH, Z, T) grid; metals scale with 10**[Z]."""
        if "Hydrogen" not in f or f["Hydrogen"].ndim != 5 or f["Hydrogen"].shape[0] < 2:
            sys.exit("electron row: HDF5 'Hydrogen' dataset missing or malformed")
        n_z = f["Hydrogen"].shape[3]
        if n_z > METALS.size:
            sys.exit(f"electron row: metallicity axis {n_z} exceeds {METALS.size}")
        zscale = 10.0 ** METALS[None, None, :n_z, None]  # full grid: all 6 [Z]
        with np.errstate(over="ignore", under="ignore", divide="ignore"):
            ne = 10.0 ** f["Hydrogen"][1].astype(np.float64)
            for el, la in LOG_ABUND_GASS10.items():
                if el not in f:
                    sys.exit(f"electron row: missing HDF5 dataset {el!r}")
                fr = 10.0 ** f[el][:].astype(np.float64)  # (stage, z, nH, Z, T), log10 -> linear
                charge = np.arange(fr.shape[0]).reshape(-1, 1, 1, 1, 1)
                ne = ne + 10.0 ** la * (1.0 if el == "Helium" else zscale) * (charge * fr).sum(axis=0)
            if np.isnan(ne).any():
                sys.exit("electron row: missing models; re-run them first")
            if np.isinf(ne).any():
                sys.exit("electron row: non-finite models; re-run them first")
            return q8(np.log10(np.maximum(ne, 1e-300) / NE_NORM))[None]

    with h5py.File(a.h5, "r") as f:
        ion_lut = quantize(f, IONS_16)  # (16, 5, 56, 6, 61), same order as IonId::index()
        extra_lut = np.concatenate([quantize(f, IONS_EXTRA), electron_row(f)])  # (5, 5, 56, 6, 61)
        source, provenance = _h5_provenance(f)
    ion_bytes = ion_lut.tobytes()
    extra_bytes = extra_lut.tobytes()
    meta = {
        "source": source,
        "units": "log10(ion_fraction)",
        "encoding": U8_ENCODING,
        "logf_min": LOGF_MIN, "logf_max": LOGF_MAX, "shape": list(ion_lut.shape),
        **_axes_meta(),
        "ions": [x[0] for x in IONS_16],
        "raw_sha256": hashlib.sha256(ion_bytes).hexdigest(),
        "extra": {
            "file": "cloudy_ions_extra_c23_fg20.bin",
            "shape": list(extra_lut.shape),
            "ions": [x[0] for x in IONS_EXTRA] + ["NE"],
            "ne_norm": NE_NORM,
            "ne_abundances": "GASS10 (Grevesse et al. 2010, Ap&SS 328, 179), metals scaled by 10^[Z]",
            "raw_sha256": hashlib.sha256(extra_bytes).hexdigest(),
        },
        "provenance": provenance,
    }
    meta_bytes = (json.dumps(meta, indent=2, allow_nan=False) + "\n").encode("utf-8")
    _atomic_write_bytes(dest / "cloudy_ions_16_c23_fg20.bin", ion_bytes)
    _atomic_write_bytes(dest / "cloudy_ions_extra_c23_fg20.bin", extra_bytes)
    _atomic_write_bytes(dest / "cloudy_ions_c23_fg20_meta.json", meta_bytes)
    print("packed", dest / "cloudy_ions_16_c23_fg20.bin", len(ion_bytes), "bytes")
    print("packed", dest / "cloudy_ions_extra_c23_fg20.bin", len(extra_bytes), "bytes")


STAGES_BIN = "cloudy_stages_c23_fg20.bin.gz"
STAGES_META = "cloudy_stages_c23_fg20_meta.json"


def cmd_pack_stages(a: argparse.Namespace) -> None:
    """Quantize every stage stored in the HDF5 to the u8 layout of ``cloudy_ions_16.bin`` and gzip it.

    Rows run element by element in order of atomic number, stages in order of charge, so a
    10-element and a 30-element HDF5 pack the same way. The meta JSON lists the elements with
    their stage counts; ``crates/cgs-core/src/stage_table.rs`` reads the row layout from it.
    """
    import gzip

    import h5py

    elements, luts = [], []
    with h5py.File(a.h5, "r") as f:
        for el, sym in SYMBOLS.items():
            if el not in f:
                continue
            logf = f[el][:].astype(np.float64)  # (stage, z, nH, Z, T)
            if logf.ndim != 5 or logf.shape[0] != ELEMENTS_30[el] or (luts and logf.shape[1:] != luts[0].shape[1:]):
                sys.exit(f"{el}: unexpected shape {logf.shape}")
            if not np.isfinite(logf).all():
                sys.exit(f"{el}: {int((~np.isfinite(logf)).sum())} missing or non-finite values; re-run them first")
            luts.append(q8(logf))
            if el == "Hydrogen":  # CLOUDY's third hydrogen column is H2, not an ion stage
                elements += [{"symbol": "H", "stages": 2}, {"symbol": "H2", "stages": 1}]
            else:
                elements.append({"symbol": sym, "stages": int(logf.shape[0])})
        source, provenance = _h5_provenance(f)
    if not luts:
        sys.exit("no element datasets in the HDF5")
    lut = np.concatenate(luts)
    raw = lut.tobytes()
    meta = {
        "source": source,
        "units": "log10(stage fraction of the element); H2: fraction of hydrogen nuclei in H2",
        "encoding": U8_ENCODING,
        "file": STAGES_BIN,
        "compression": "gzip of the row-major u8 array (row, z, nH, Z, T); raw_sha256 is of the decompressed bytes",
        "logf_min": LOGF_MIN, "logf_max": LOGF_MAX, "shape": list(lut.shape),
        **_axes_meta(),
        "stage_numbering": "spectroscopic: stage 1 is the neutral atom, charge = stage - 1",
        "elements": elements,
        "raw_sha256": hashlib.sha256(raw).hexdigest(),
        "provenance": provenance,
    }
    # mtime=0: the same input gives the same file (for one zlib build; raw_sha256 is the stable pin).
    gz = gzip.compress(raw, compresslevel=9, mtime=0)
    dest = Path(a.dest)
    _atomic_write_bytes(dest / STAGES_BIN, gz)
    _atomic_write_bytes(dest / STAGES_META, (json.dumps(meta, indent=2, allow_nan=False) + "\n").encode("utf-8"))
    print("packed", dest / STAGES_BIN, lut.shape[0], "rows,", len(raw), "bytes,", len(gz), "gzipped")


def read_ion_columns(text: str) -> dict[str, list[float]]:
    """``ion.txt`` by CLOUDY's print layout (label ``" %10.10s"``, values ``"%7.3f"``, 17 per line).

    Independent of ``parse_ion_means`` on purpose: ``spot`` uses it to check the table that
    ``parse_ion_means`` built.
    """
    out: dict[str, list[float]] = {}
    last = None
    for line in text.splitlines():
        label = line[1:11].strip()
        if label in SYMBOLS:
            last = label
            out[last] = []
        elif not (last and line.startswith(" " * 11) and len(out[last]) == 17):
            last = None
            continue
        for i in range(11, len(line), 7):
            try:
                out[last].append(float(line[i:i + 7]))
            except ValueError:  # the "(H2) Log10 Mean Ionisation" tail of the hydrogen row
                break
    return out


def cmd_spot(a: argparse.Namespace) -> None:
    """Run single models and write one TSV row per stage: the reference of ``tests/stage_table.rs``."""
    keep = Path(a.keep)
    kept = ELEMENT_SETS[a.elements]
    tmp = Path(tempfile.mkdtemp(prefix="c23spot_", dir=os.environ.get("TMPDIR", "/tmp")))
    rows = [
        "# Direct single-model CLOUDY c23.01 runs: scripts/cloudy_c23_fg20_grid.py spot "
        f"--elements {a.elements} --ids "
        + " ".join(str(m) for m in a.ids),
        f"# cloudy.exe sha256 {sha256(CLOUDY_EXE)}; deck of the grid ({TRIM}, shielding {DEFAULT_SHIELDING});",
        "# ion.txt read by fixed 7-character columns. Stage 1 is the neutral atom; H2 is CLOUDY's third",
        "# hydrogen column; -30.000 is a stage CLOUDY trimmed and did not print.",
        "z\tlog_nh\tlog_z\tlog_t\telement\tstage\tlog10_f",
    ]
    try:
        for mid in a.ids:
            run_model(mid, tmp, elements=ELEMENTS_30, keep=keep)
            z, nh, met, t = model_params(mid)
            cols = read_ion_columns((keep / f"m{mid}_ion.txt").read_text(encoding="utf-8"))
            for el in kept:
                if not 1 <= len(cols.get(el, [])) <= ELEMENTS_30[el]:
                    sys.exit(f"model {mid}: {el} has {len(cols.get(el, []))} columns, expected 1 to {ELEMENTS_30[el]}")
                for st, v in enumerate(cols[el] + [-30.0] * (ELEMENTS_30[el] - len(cols[el]))):
                    h2 = el == "Hydrogen" and st == 2
                    rows.append(f"{z}\t{nh}\t{met}\t{t}\t{'H2' if h2 else SYMBOLS[el]}\t{1 if h2 else st + 1}\t{v:.3f}")
            print(f"model {mid}: ok", flush=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    _atomic_write_bytes(Path(a.tsv), ("\n".join(rows) + "\n").encode("utf-8"))
    print("wrote", a.tsv)


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("deck")
    d.add_argument("--z", type=float, default=0.0)
    d.add_argument("--lognh", type=float, default=-3.0)
    d.add_argument("--logz", type=float, default=0.0)
    d.add_argument("--logt", type=float, default=5.5)
    d.add_argument("--shielding", choices=SHIELDING_MODES, default=DEFAULT_SHIELDING)
    r = sub.add_parser("run")
    r.add_argument("--shard", type=int, default=0)
    r.add_argument("--nshards", type=int, default=1)
    r.add_argument("--ids", type=int, nargs="*")
    r.add_argument("--out", required=True)
    r.add_argument("--shielding", choices=SHIELDING_MODES, default=DEFAULT_SHIELDING)
    r.add_argument("--elements", choices=list(ELEMENT_SETS), default="10")
    g = sub.add_parser("gather")
    g.add_argument("--out", required=True)
    g.add_argument("--h5", required=True)
    g.add_argument("--allow-missing", action="store_true")
    g.add_argument("--shielding", choices=SHIELDING_MODES, default=DEFAULT_SHIELDING)
    g.add_argument("--elements", choices=list(ELEMENT_SETS), default="10")
    for name in ("pack", "pack-stages"):
        p = sub.add_parser(name)
        p.add_argument("--h5", required=True)
        p.add_argument("--dest", required=True)
    sp = sub.add_parser("spot")
    sp.add_argument("--ids", type=int, nargs="+", required=True)
    sp.add_argument("--keep", required=True)
    sp.add_argument("--tsv", required=True)
    sp.add_argument("--elements", choices=list(ELEMENT_SETS), default="10")
    a = ap.parse_args(argv)
    if a.cmd == "deck":
        try:
            sys.stdout.write(make_deck(a.z, a.lognh, a.logz, a.logt, shielding=a.shielding))
        except ValueError as exc:
            sys.exit(str(exc))
    elif a.cmd == "run":
        cmd_run(a)
    elif a.cmd == "gather":
        cmd_gather(a)
    elif a.cmd == "pack-stages":
        cmd_pack_stages(a)
    elif a.cmd == "spot":
        cmd_spot(a)
    else:
        cmd_pack(a)


if __name__ == "__main__":
    main()
