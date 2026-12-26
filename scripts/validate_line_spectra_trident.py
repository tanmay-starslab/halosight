#!/usr/bin/env python3
"""Compare `line_spectra` of a real ray with Trident's HM2012 ion table as an outside reference.

For every line asked for, the running HaloSight server casts a ray (`POST /api/ray/cast` with
`lines`, model `c23-fg20`) and returns the per-cell samples it used. On those same samples this
script computes an independent column density and equivalent width:

- ion fraction from Trident's `hm2012_ss_hr.h5` (Haardt & Madau 2012 background), interpolated
  linearly in (log nH, redshift, log T) as `trident/ion_balance.py` does;
- abundance by Trident's solar-scaled rule, `solar_abundance[X] * Z/Zsun * n_H`, with the solar
  table read from the Trident source file (never typed in here);
- atomic data (wavelength, f, gamma) from Trident's `lines.txt`;
- the Voigt profile from `scipy.special.wofz`, with the request's turbulent b.

The two models differ in the UV background (FG20 against HM2012), the self-shielding recipe, the
solar abundances, the metallicity axis (Trident's table has none) and, for C, N, O, Ne, Mg, Si
and Fe, in HaloSight using the cell's own element fraction. The differences are the result:
this script reports them and asserts nothing about their size.

Needs numpy, scipy and h5py (the `trident` conda environment has them); Trident itself is not
imported. Example:

    cgs serve --port 8841 --snapshot cutout_slim_R400_sub488530.hdf5 &
    python scripts/validate_line_spectra_trident.py --url http://127.0.0.1:8841 \
        --trident-table ~/.trident/hm2012_ss_hr.h5 --trident-source /path/to/trident --out report
"""

from __future__ import annotations

import argparse
import ast
import json
import math
import re
import sys
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "python" / "cgs_client"))

KPC_CM = 3.085677581491367e21
C_KMS = 299_792.458
K_B = 1.380649e-16
AMU = 1.66053906660e-24
SQRT_PI_E2_OVER_MEC = 0.014973641512  # same constant as cgs_core::voigt

# Lines of ion stages outside the 16 engine ions that Trident 1.4.2 also lists, plus two
# doublet partners and Ly-beta as controls.
DEFAULT_LINES = [
    "NII_1083", "NIII_989", "OII_834", "OIII_832", "OIV_787", "OV_629", "NeVII_465", "MgX_609",
    "MgX_624", "SiXII_499", "SII_1259", "SIII_1012", "SIV_748", "SV_786", "SVI_933", "SVI_944",
    "OVI_1037", "CIV_1550", "HI_1025",
]
ELEMENT_NAMES = {
    "H": "Hydrogen", "C": "Carbon", "N": "Nitrogen", "O": "Oxygen", "Ne": "Neon",
    "Mg": "Magnesium", "Si": "Silicon", "S": "Sulfur", "Fe": "Iron",
}
ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV",
         "XV", "XVI", "XVII", "XVIII", "XIX", "XX"]


def trident_solar_abundances(source_dir: Path) -> dict[str, float]:
    """The `solar_abundance` dictionary of `trident/ion_balance.py`, parsed, not copied."""
    text = (source_dir / "trident" / "ion_balance.py").read_text()
    match = re.search(r"^solar_abundance\s*=\s*(\{.*?\})", text, re.S | re.M)
    if not match:
        raise SystemExit("solar_abundance not found in trident/ion_balance.py")
    return {k: float(v) for k, v in ast.literal_eval(match.group(1)).items()}


def trident_lines(path: Path) -> list[tuple[str, float, float, float]]:
    """(ion like 'O VI', wavelength, gamma, f) rows of Trident's lines.txt."""
    rows = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        if raw.startswith("#") or not raw.strip():
            continue
        tok = raw.replace("\u00a0", " ").split()
        rows.append((f"{tok[0]} {tok[1]}", float(tok[2]), float(tok[3]), float(tok[4])))
    return rows


class TridentTable:
    """Linear interpolation of log10 f in (log nH, z, log T), as trident.ion_balance."""

    def __init__(self, path: Path):
        import h5py

        self.h5 = h5py.File(path, "r")
        self.cache: dict[str, tuple] = {}

    def log_fraction(self, element: str, stage: int, log_nh, redshift: float, log_t):
        if element not in self.cache:
            ds = self.h5[element]
            self.cache[element] = (
                np.asarray(ds[...], dtype=np.float64),
                np.asarray(ds.attrs["Parameter1"], dtype=np.float64),
                np.asarray(ds.attrs["Parameter2"], dtype=np.float64),
                np.asarray(ds.attrs["Temperature"], dtype=np.float64),
            )
        data, ax_n, ax_z, ax_t = self.cache[element]
        from scipy.interpolate import RegularGridInterpolator

        interp = RegularGridInterpolator((ax_n, ax_z, ax_t), data[stage - 1], method="linear")
        pts = np.stack(
            [
                np.clip(log_nh, ax_n[0], ax_n[-1]),
                np.full_like(log_nh, min(max(redshift, ax_z[0]), ax_z[-1])),
                np.clip(log_t, ax_t[0], ax_t[-1]),
            ],
            axis=-1,
        )
        return interp(pts)


def voigt_ew(n_col, b_kms, v_kms, lam_a, f_osc, gamma, v_grid):
    """Equivalent width [Angstrom] of the summed Voigt profiles on `v_grid` [km/s]."""
    from scipy.special import wofz

    lam_cm = lam_a * 1e-8
    tau = np.zeros_like(v_grid)
    for n, b, v0 in zip(n_col, b_kms, v_kms):
        if not (n > 0 and b > 0):
            continue
        a = gamma * lam_cm / (4 * math.pi * b * 1e5)
        tau0 = SQRT_PI_E2_OVER_MEC * f_osc * lam_cm * n / (b * 1e5)
        tau += tau0 * wofz((v_grid - v0) / (b * (1.0 + v_grid / C_KMS)) + 1j * a).real
    dv = v_grid[1] - v_grid[0]
    return float(np.sum(1.0 - np.exp(-tau)) * dv * lam_a / C_KMS)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--url", required=True, help="running cgs server with the snapshot open")
    ap.add_argument("--trident-table", required=True, type=Path)
    ap.add_argument("--trident-source", required=True, type=Path, help="Trident source checkout")
    ap.add_argument("--trident-lines", type=Path,
                    default=REPO / "crates/cgs-core/tests/data/line_catalog/trident_lines_v1.4.2.txt")
    ap.add_argument("--origin", help="ray origin x,y,z [kpc] in the server's frame")
    ap.add_argument("--impact", type=float, default=30.0,
                    help="without --origin: impact parameter [kpc] of a ray along z past the "
                         "open snapshot's center")
    ap.add_argument("--direction", default="0,0,1")
    ap.add_argument("--length", type=float, default=600.0)
    ap.add_argument("--redshift", type=float, default=0.0)
    ap.add_argument("--b-turb", type=float, default=0.0)
    ap.add_argument("--lines", default=",".join(DEFAULT_LINES))
    ap.add_argument("--label", default="ray")
    ap.add_argument("--out", required=True, type=Path)
    args = ap.parse_args()

    from cgs_client import CgsClient

    client = CgsClient(args.url)
    catalog = {l["id"]: l for l in client.lines()["lines"]}
    ids = [i.strip() for i in args.lines.split(",") if i.strip()]
    def cast(origin: list[float], direction: list[float]) -> dict:
        return client.cast_ray(
            origin_kpc=origin,
            direction=direction,
            length_kpc=args.length,
            redshift=args.redshift,
            resolving_power=None,
            snr=None,
            b_turb_kms=args.b_turb,
            v_min_kms=-600.0,
            v_max_kms=600.0,
            num_pixels=2401,
            model="c23-fg20",
            lines=ids,
            include_samples=True,
        )

    if args.origin is not None:
        resp = cast([float(x) for x in args.origin.split(",")],
                    [float(x) for x in args.direction.split(",")])
    else:
        # Loaders either recentre the cells on the halo or keep box coordinates.
        meta_center = client._request_json("GET", "/api/catalogs")["active_snapshot"]["center_kpc"]
        for center in ([0.0, 0.0, 0.0], meta_center):
            origin = [center[0] + args.impact, center[1] + 0.25 * args.impact,
                      center[2] - 0.5 * args.length]
            args.origin, args.direction = ",".join(f"{x:.6f}" for x in origin), "0,0,1"
            resp = cast(origin, [0.0, 0.0, 1.0])
            if len(resp["samples"]) >= 10:
                break
    samples = resp["samples"]
    if len(samples) < 10:
        raise SystemExit(f"the ray crosses only {len(samples)} cells")
    nh = np.array([s["nh_cm3"] for s in samples])
    temp = np.array([s["temp_k"] for s in samples])
    zmet = np.array([s["z_zsun"] for s in samples])
    dl = np.array([s["dl_kpc"] for s in samples]) * KPC_CM
    vlos = np.array([s["v_los_kms"] for s in samples])
    ok = (nh > 0) & (temp > 0) & np.isfinite(vlos)

    solar = trident_solar_abundances(args.trident_source)
    tri_lines = trident_lines(args.trident_lines)
    table = TridentTable(args.trident_table)
    v_grid = np.linspace(-600.0, 600.0, 24001)

    rows = []
    for spec in resp["line_spectra"]:
        line = catalog[spec["line_id"]]
        el, stage = line["element"], int(line["stage"])
        ion = f"{el} {ROMAN[stage - 1]}"
        near = [t for t in tri_lines if t[0] == ion and abs(t[1] - line["lambda_a"]) < 0.05]
        logf = table.log_fraction(el, stage, np.log10(nh[ok]), args.redshift, np.log10(temp[ok]))
        abundance = 1.0 if el == "H" else solar[el] * zmet[ok]
        n_col = nh[ok] * abundance * 10.0**logf * dl[ok]
        row = {
            "line_id": spec["line_id"],
            "ion": ion,
            "density_source": spec["density_source"],
            "abundance_source": spec["abundance_source"],
            "logN_halosight_c23_fg20": spec["log10_n_cm2"],
            "logN_trident_hm2012": float(np.log10(max(n_col.sum(), 1e-30))),
            "ew_mA_halosight": 1e3 * spec["ew_angstrom"],
            "f_halosight": line["f_osc"],
            "notes": spec.get("notes", []),
        }
        row["dlogN"] = row["logN_halosight_c23_fg20"] - row["logN_trident_hm2012"]
        if near:
            _, lam_t, gamma_t, f_t = near[0]
            b = np.sqrt(2 * K_B * temp[ok] / (line["mass_amu"] * AMU)) / 1e5
            b = np.sqrt(b * b + args.b_turb**2)
            row["f_trident"] = f_t
            row["ew_mA_trident"] = 1e3 * voigt_ew(n_col, b, vlos[ok], lam_t, f_t, gamma_t, v_grid)
        rows.append(row)

    report = {
        "label": args.label,
        "ray": {"origin_kpc": args.origin, "direction": args.direction, "length_kpc": args.length},
        "server_model": resp["model"],
        "hi_source": resp.get("hi_source"),
        "snapshot_abundance_source": resp.get("abundance_source"),
        "num_cells": len(samples),
        "log_total_nh": math.log10(max(resp["total_nh_cm2"], 1e-30)),
        "trident_table": args.trident_table.name,
        "rows": rows,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.with_suffix(".json").write_text(json.dumps(report, indent=1))
    md = [
        f"### {args.label}: {len(samples)} cells, log N_H = {report['log_total_nh']:.2f}",
        "",
        "| Line | Density | Abundance | log N HaloSight (FG20) | log N Trident table (HM2012) | "
        "difference [dex] | EW HaloSight [mA] | EW reference [mA] | f HaloSight | f Trident |",
        "| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: |",
    ]
    for r in rows:
        ew_t = f"{r['ew_mA_trident']:.2f}" if "ew_mA_trident" in r else "not in Trident's list"
        f_t = f"{r['f_trident']:.4g}" if "f_trident" in r else ""
        md.append(
            f"| {r['line_id']} | {r['density_source']} | {r['abundance_source']} | "
            f"{r['logN_halosight_c23_fg20']:.2f} | {r['logN_trident_hm2012']:.2f} | "
            f"{r['dlogN']:+.2f} | {r['ew_mA_halosight']:.2f} | {ew_t} | {r['f_halosight']:.4g} | {f_t} |"
        )
    args.out.with_suffix(".md").write_text("\n".join(md) + "\n")
    print("\n".join(md))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
