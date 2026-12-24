#!/usr/bin/env python3
"""Validate HaloSight's ions and lines against yt/Trident on the cells of real sightlines.

Twenty lines of nine elements (`LINES`) on three rays through a real snapshot. For each ray the
running HaloSight server casts it once (`POST /api/ray/cast`, model `c23-fg20`, `lines`,
no LSF, no noise, no turbulent b) and returns the cells it crossed. Those same cells are written
as a Trident LightRay file (yt's own writer, the one `trident.LightRay` uses) and read back by
yt, so both codes integrate the same path lengths, densities, temperatures and velocities.

Arm A, the outside model. Trident computes the ion densities itself (`trident.add_ion_fields`,
its HM2012 table, its solar abundances, the cell's Z/Zsun) and its `SpectrumGenerator` deposits
each line with Trident's own atomic data. Differences are physical (FG20 against HM2012,
self-shielding, abundances, atomic data) and are reported, never asserted.

Arm B, the synthesis alone. The LightRay carries HaloSight's own density of each ion in every
cell, and Trident's `SpectrumGenerator` deposits the line with HaloSight's wavelength, f and
Gamma. Only the profile synthesis differs, so the equivalent widths must agree: asserted to
`SYNTH_TOL`. For the 16 engine ions the per-cell density is the one in the response. For any
other stage it is recomputed here from the shipped table file and the snapshot's element
fractions, and the line enters arm B only if that sum reproduces the server's column to
`CLOSURE_TOL_DEX` (the independent check of the table lookup).

Also measured, with no server: the interpolation error of the shipped table, by predicting each
grid node from its two neighbours along one axis (`leave_one_out`), and with `--cloudy-midpoints`
by direct CLOUDY c23.01 runs halfway between nodes (`cloudy_midpoints`).

Needs the `trident` conda environment (yt, trident, h5py, matplotlib). Example:

    cgs serve --port 8842 --snapshot cutout_slim_R400_sub488530.hdf5 &
    python scripts/validate_ions_lines.py --url http://127.0.0.1:8842 \
        --snapshot cutout_slim_R400_sub488530.hdf5 --trident-table ~/.trident/hm2012_ss_hr.h5
    ... the same with --solar-scaled for the lines of the ten elements scaled from the solar ratio
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[1]
DATA = REPO / "crates" / "cgs-core" / "data"
OUT = REPO / "benchmarks" / "results"
STEM = "ions_lines_validation"

# Every id is in halosight-v1 and has a counterpart in Trident 1.4.2's lines.txt. Fourteen are
# lines of the 16 engine ions, six need the all-stage table (N II, O IV, Ne VII, Mg X, S II, S VI).
# Helium is the table's tenth element; neither list has a helium line.
LINES = [
    "HI_1215", "HI_1025", "CII_1334", "CIII_977", "CIV_1548", "NII_1083", "NV_1238", "OI_1302",
    "OIV_787", "OVI_1031", "NeVII_465", "NeVIII_770", "MgII_2796", "MgX_609", "SiII_1260",
    "SiIII_1206", "SiIV_1402", "SII_1259", "SVI_933", "FeII_1608",
]
# The second set (`--solar-scaled`): one or two lines of each element scaled from the solar ratio,
# but nickel (Ni II is refused, `scripts/trace_ni2_ion_balance.py`).
# P II has no line in halosight-v1, so P V stands for phosphorus.
SOLAR_SCALED_LINES = [
    "NaI_5891", "AlII_1670", "AlIII_1854", "PV_1117", "ArI_1048", "CaII_3934", "CaII_3969",
    "TiII_3384", "CrII_2056", "MnII_2576", "ZnII_2026",
]
SOLAR_SCALED_STEM = "ions_lines_solar_scaled"
IMPACTS_KPC = (20.0, 100.0, 150.0)
RAY_LENGTH_KPC = 600.0
V_MAX_KMS = 600.0
PIXELS = 2401
CLOSURE_TOL_DEX = 0.01
# Largest |EW_HaloSight / EW_Trident - 1| allowed in arm B for lines above EW_FLOOR_MA.
SYNTH_TOL = 0.02
EW_FLOOR_MA = 1.0
# A line that is black across the whole velocity window has the window's width as its equivalent
# width in any code, so it cannot test the synthesis and is left out of arm B.
WINDOW_FILL_MAX = 0.99

# Off-node models for `--cloudy-midpoints`: halfway between nodes in log nH, [Z] and log T at
# z = 0, and the same points halfway between the z = 0 and z = 0.5 nodes.
MIDPOINTS = [(z, nh, -0.2, t) for z in (0.0, 0.25) for nh in (-4.9, -3.9, -2.9, -1.9)
             for t in (4.25, 5.05, 5.55)]

ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV",
         "XV", "XVI", "XVII", "XVIII", "XIX", "XX", "XXI", "XXII", "XXIII", "XXIV", "XXV", "XXVI",
         "XXVII"]
KPC_CM = 3.085677581491367e21
C_KMS = 299_792.458
M_H_AMU = 1.00794  # cgs_core::ionization::tracked_number_ratio
X_H_DEFAULT = 0.76
# Column of each tracked element in TNG's GFM_Metals (H, He, C, N, O, Ne, Mg, Si, Fe, other).
TNG_METAL_COLUMN = {"C": 2, "N": 3, "O": 4, "Ne": 5, "Mg": 6, "Si": 7, "Fe": 8}
# log10 (n_X / n_H), GASS10, of the metals without an engine ion: the table the engine reads.
LOG_ABUND_NO_ENGINE_ION = {
    el: float(log_a) for el, log_a, *_ in (
        row.split("\t") for row in (DATA / "solar_abundances_gass10.tsv").read_text().splitlines()
        if not row.startswith(("#", "element")))
    if el not in TNG_METAL_COLUMN}


class StageTable:
    """The shipped all-stage table, decoded and interpolated as `cgs_core::stage_table` does."""

    def __init__(self, data_dir: Path = DATA):
        self.meta = m = json.loads((data_dir / "cloudy_stages_c23_fg20_meta.json").read_text())
        raw = gzip.decompress((data_dir / m["file"]).read_bytes())
        if hashlib.sha256(raw).hexdigest() != m["raw_sha256"]:
            raise SystemExit("stage table bytes do not match the sha256 in its meta file")
        self.q = np.frombuffer(raw, dtype=np.uint8).reshape(m["shape"])
        self.rows, i = {}, 0
        for el in m["elements"]:
            for stage in range(1, el["stages"] + 1):
                self.rows[(el["symbol"], stage)] = i
                i += 1
        self.axes = {
            "redshift": np.array(m["redshifts"], dtype=float),
            "log nH": np.linspace(m["nH_min"], m["nH_max"], m["nH_len"]),
            "log Z": np.linspace(m["Z_min"], m["Z_max"], m["Z_len"]),
            "log T": np.linspace(m["T_min"], m["T_max"], m["T_len"]),
        }

    def logf(self, row: int) -> np.ndarray:
        m = self.meta
        return m["logf_min"] + self.q[row] * ((m["logf_max"] - m["logf_min"]) / 255.0)

    def fraction(self, element: str, stage: int, nh, temp, zsun, redshift: float) -> np.ndarray:
        """Stage fraction per cell: linear in log10 f along (z, log nH, log Z, log T)."""
        m, row = self.meta, self.rows[(element, stage)]
        q, logf = self.q[row], self.logf(row)

        def coord(x, lo, hi, n):
            u = (np.clip(x, lo, hi) - lo) * ((n - 1) / (hi - lo))
            i = np.minimum(np.floor(u).astype(int), n - 2)
            return i, u - i

        nh, temp, zsun = (np.asarray(a, dtype=float) for a in (nh, temp, zsun))
        zpos = np.where(np.isfinite(zsun) & (zsun > 0), zsun, 0.0)
        log_z = np.where(zpos > 0, np.log10(np.maximum(zpos, 1e-6)), m["Z_min"])
        i_n, f_n = coord(np.log10(np.maximum(nh, 1e-12)), m["nH_min"], m["nH_max"], m["nH_len"])
        i_z, f_z = coord(log_z, m["Z_min"], m["Z_max"], m["Z_len"])
        i_t, f_t = coord(np.log10(np.maximum(temp, 10.0)), m["T_min"], m["T_max"], m["T_len"])
        zs = self.axes["redshift"]
        zc = min(max(redshift, zs[0]), zs[-1])
        k = min(int(np.searchsorted(zs, zc, side="right")) - 1, len(zs) - 2)
        f_r = (zc - zs[k]) / (zs[k + 1] - zs[k])
        val, live = np.zeros_like(nh), np.zeros(nh.shape, dtype=bool)
        for dk, wk in ((0, 1.0 - f_r), (1, f_r)):
            if wk == 0.0:
                continue
            for dn in (0, 1):
                for dz in (0, 1):
                    for dt in (0, 1):
                        w = wk * np.where(dn, f_n, 1 - f_n) * np.where(dz, f_z, 1 - f_z) \
                            * np.where(dt, f_t, 1 - f_t)
                        idx = (k + dk, i_n + dn, i_z + dz, i_t + dt)
                        val += w * logf[idx]
                        live |= q[idx] > 0
        ok = live & (val > m["logf_min"] + 1e-12) & (nh > 0) & (temp > 0)
        return np.where(ok, 10.0 ** np.minimum(val, m["logf_max"]), 0.0)


def leave_one_out(values: np.ndarray, live: np.ndarray, coords: np.ndarray, axis: int,
                  min_logf: float = -3.0) -> np.ndarray:
    """Error [dex] of predicting each interior node from its two neighbours along `axis`.

    The neighbours are twice as far apart as the nodes the app interpolates between, and the
    error of linear interpolation grows as the spacing squared, so on a uniform axis this is
    about four times the worst error inside one shipped interval.
    """
    a, ok = np.moveaxis(values, axis, 0), np.moveaxis(live, axis, 0)
    w = ((coords[1:-1] - coords[:-2]) / (coords[2:] - coords[:-2])).reshape(-1, *[1] * (a.ndim - 1))
    err = a[:-2] + w * (a[2:] - a[:-2]) - a[1:-1]
    keep = ok[:-2] & ok[1:-1] & ok[2:] & (a[1:-1] > min_logf)
    return err[keep]


def grid_interpolation_error(table: StageTable) -> list[dict]:
    """Leave-one-out error per axis over every atomic stage (H2 left out), where f > 1e-3."""
    rows = [i for (el, _), i in table.rows.items() if el != "H2"]
    out = []
    for axis, (name, coords) in enumerate(table.axes.items()):
        err = np.abs(np.concatenate(
            [leave_one_out(table.logf(r), table.q[r] > 0, coords, axis) for r in rows]))
        out.append({
            "axis": name, "nodes": len(coords), "values": int(err.size),
            "median_dex": float(np.median(err)), "p95_dex": float(np.percentile(err, 95)),
            "p99_dex": float(np.percentile(err, 99)), "max_dex": float(err.max()),
        })
    return out


def cloudy_midpoints(table: StageTable, jobs: int) -> dict:
    """Direct CLOUDY c23.01 runs at `MIDPOINTS` (the grid's own deck) against the interpolated
    table, for every atomic stage of `grid.ELEMENTS` (ten elements) CLOUDY gives more than 0.1% of
    its element."""
    from concurrent.futures import ThreadPoolExecutor
    import importlib.util

    spec = importlib.util.spec_from_file_location("grid", REPO / "scripts" / "cloudy_c23_fg20_grid.py")
    grid = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(grid)

    def one(point):
        with tempfile.TemporaryDirectory(prefix="cloudy_mid_") as d:
            Path(d, "m.in").write_text(grid.make_deck(*point))
            rc = subprocess.run([str(grid.CLOUDY_EXE), "-r", "m"], cwd=d, capture_output=True,
                                timeout=1800)
            out = Path(d, "m.out").read_text(errors="replace")
            if rc.returncode != 0 or "Cloudy exited OK" not in out:
                raise SystemExit(f"CLOUDY failed at {point}: {out[-400:]}")
            return grid.parse_ion_means(Path(d, "ion.txt").read_text())

    with ThreadPoolExecutor(jobs) as pool:
        results = list(pool.map(one, MIDPOINTS))
    rows = []
    for (z, nh, met, t), ions in zip(MIDPOINTS, results):
        for k, name in enumerate(grid.ELEMENTS):
            sym = grid.SYMBOLS[name]
            for stage in range(1, ions.shape[1] + 1):
                direct = float(ions[k, stage - 1])
                if (sym, stage) not in table.rows or direct <= -3.0:
                    continue
                f = float(table.fraction(sym, stage, [10.0**nh], [10.0**t], [10.0**met], z)[0])
                rows.append({"redshift": z, "log_nh": nh, "log_z": met, "log_t": t,
                             "element": sym, "stage": stage, "direct": direct,
                             "table": log10(f)})

    def stats(sel):
        err = np.abs([r["table"] - r["direct"] for r in sel])
        return {"models": len({(r["redshift"], r["log_nh"], r["log_t"]) for r in sel}),
                "values": len(sel), "median_dex": float(np.median(err)),
                "p95_dex": float(np.percentile(err, 95)), "max_dex": float(err.max())}

    return {
        "cloudy": "c23.01", "deck": "scripts/cloudy_c23_fg20_grid.py make_deck",
        "points": [list(m) for m in MIDPOINTS], "rows": rows,
        "summary": {"z0": stats([r for r in rows if r["redshift"] == 0.0]),
                    "z0p25": stats([r for r in rows if r["redshift"] != 0.0])},
    }


def doppler_redshift(v_kms: np.ndarray) -> np.ndarray:
    beta = np.asarray(v_kms, dtype=float) / C_KMS
    return np.sqrt((1 + beta) / (1 - beta)) - 1


def ion_field(element: str, stage: int) -> str:
    return f"{element}_p{stage - 1}_number_density"


def tracked_number_ratios(snapshot: Path, cell_index: np.ndarray, masses: dict) -> dict:
    """n_X / n_H of the seven tracked elements in the given cells of a TNG snapshot or cutout."""
    import h5py

    uniq, inverse = np.unique(cell_index, return_inverse=True)
    with h5py.File(snapshot, "r") as f:
        metals = np.asarray(f["PartType0/GFM_Metals"][uniq], dtype=float)[inverse]
    x_h = np.where((metals[:, 0] > 0.1) & (metals[:, 0] <= 1.0), metals[:, 0], X_H_DEFAULT)
    return {el: np.where(metals[:, col] > 0, metals[:, col] / x_h * (M_H_AMU / masses[el]), np.nan)
            for el, col in TNG_METAL_COLUMN.items()}


def halosight_densities(spec, line, cells, engine, table, ratios, redshift):
    """HaloSight's density [cm^-3] of the line's ion in every cell, and how it was obtained."""
    if spec["density_source"] == "engine_ion":
        return cells["ions"][:, engine[spec["ion"]]["index"]], "response"
    el = line["element"]
    f = table.fraction(el, int(line["stage"]), cells["nh"], cells["temp"], cells["z"], redshift)
    solar = (10.0 ** LOG_ABUND_NO_ENGINE_ION[el] if el in LOG_ABUND_NO_ENGINE_ION
             else next(e["solar_abundance"] for e in engine.values() if e["element"] == el))
    scaled = cells["nh"] * solar * np.maximum(cells["z"], 0.0) * f
    if spec["abundance_source"] != "tracked":
        return scaled, "table file, GASS10 ratio times Z"
    r = ratios[el]
    use = np.isfinite(r) & (cells["z"] > 0)
    return np.where(use, cells["nh"] * np.where(use, r, 0.0) * f, scaled), \
        "table file, cell element fraction"


def abundance_offset(column, own, reference) -> float:
    """Part of a column offset [dex] that is abundance: the same ion fractions with the
    per-cell n_X / n_H changed from `reference` to `own`."""
    return math.log10(float(np.sum(column)) / float(np.sum(column * reference / own)))


def write_light_ray(path: Path, cells: dict, redshift: float, ion_fields: dict | None = None):
    """Write the cells as a Trident LightRay dataset and load it with yt."""
    import trident
    import yt
    from yt.frontends.ytdata.utilities import save_as_dataset

    # shortcut: the one-zone dataset only lends the writer its units and z = 0 header;
    # a snapshot at z > 0 needs a header with that redshift before this is used there.
    if redshift != 0.0:
        raise SystemExit("validate_ions_lines.py handles z = 0 snapshots only")
    carrier = trident.make_onezone_dataset()
    n = len(cells["nh"])
    z_dopp = doppler_redshift(cells["v"])
    data = {
        "H_nuclei_density": yt.YTArray(cells["nh"], "cm**-3"),
        "density": yt.YTArray(cells["nh"] * 1.6726219e-24 / X_H_DEFAULT, "g/cm**3"),
        "temperature": yt.YTArray(cells["temp"], "K"),
        "metallicity": yt.YTArray(cells["z"], "Zsun"),
        "dl": yt.YTArray(cells["dl_cm"], "cm"),
        "velocity_los": yt.YTArray(cells["v"], "km/s"),
        "redshift": yt.YTArray(np.full(n, redshift), ""),
        "redshift_dopp": yt.YTArray(z_dopp, ""),
        "redshift_eff": yt.YTArray((1 + redshift) * (1 + z_dopp) - 1, ""),
    }
    for ax in "xyz":
        data[ax] = carrier.arr(np.linspace(0.0, 1.0, n), "code_length")
    for name, dens in (ion_fields or {}).items():
        data[name] = yt.YTArray(dens, "cm**-3")
    data = {("gas", k): v for k, v in data.items()}
    save_as_dataset(carrier, str(path), data, field_types={k: "grid" for k in data},
                    extra_attrs={"data_type": "yt_light_ray", "dimensionality": 3})
    return yt.load(str(path))


def trident_ew_ma(ray, element: str, stage: int, lam: float, line_database: str) -> dict | None:
    """Rest equivalent width [mA] of one line from Trident's SpectrumGenerator, and the atomic
    data it used. `None` when `line_database` has no line of this ion within 0.05 A."""
    import trident

    # HaloSight's own window and pixel (0.5 km/s), so both spectra are sampled alike.
    dlam = lam * (2 * V_MAX_KMS / (PIXELS - 1)) / C_KMS
    lo = lam * (1 - V_MAX_KMS / C_KMS)
    sg = trident.SpectrumGenerator(lambda_min=lo, lambda_max=lo + (PIXELS - 1) * dlam,
                                   dlambda=dlam, line_database=line_database)
    near = [l for l in sg.line_database.lines_all
            if l.element == element and l.ion_state == ROMAN[stage - 1]
            and abs(float(l.wavelength) - lam) < 0.05]
    if not near:
        return None
    sg.make_spectrum(ray, lines=[near[0].identifier], ly_continuum=False, min_tau=1e-6)
    flux, wave = np.asarray(sg.flux_field), np.asarray(sg.lambda_field)
    return {"ew_mA": float(1e3 * np.sum(1.0 - flux) * (wave[1] - wave[0])),
            "lambda_a": float(near[0].wavelength), "f": float(near[0].f_value),
            "gamma": float(near[0].gamma)}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 24), b""):
            h.update(block)
    return h.hexdigest()


def log10(x: float) -> float:
    return math.log10(x) if x > 0 else float("-inf")


def run_ray(client, args, impact, catalog, engine, table, masses, workdir: Path) -> dict:
    import trident

    def cast(origin, **more):
        return client.cast_ray(
            origin_kpc=origin, direction=[0.0, 0.0, 1.0], length_kpc=RAY_LENGTH_KPC,
            redshift=args.redshift, resolving_power=None, snr=None, b_turb_kms=0.0,
            v_min_kms=-V_MAX_KMS, v_max_kms=V_MAX_KMS, num_pixels=PIXELS,
            **{"model": "c23-fg20", "lines": args.lines, "include_samples": True, **more})

    # Loaders either recentre the cells on the halo or keep box coordinates.
    centre = client._request_json("GET", "/api/catalogs")["active_snapshot"]["center_kpc"]
    for c in ([0.0, 0.0, 0.0], centre):
        origin = [c[0] + impact, c[1] + 0.25 * impact, c[2] - 0.5 * RAY_LENGTH_KPC]
        resp = cast(origin)
        if len(resp["samples"]) >= 10:
            break
    s = [x for x in resp["samples"] if x["nh_cm3"] > 0 and x["temp_k"] > 0]
    if len(s) < 10:
        raise SystemExit(f"the ray at b = {impact} kpc crosses only {len(s)} cells")
    cells = {
        "nh": np.array([x["nh_cm3"] for x in s]), "temp": np.array([x["temp_k"] for x in s]),
        "z": np.array([x["z_zsun"] for x in s]), "v": np.array([x["v_los_kms"] for x in s]),
        "dl_cm": np.array([x["dl_kpc"] for x in s]) * KPC_CM,
        "ions": np.array([x["ion_densities"] for x in s]),
    }
    ratios = tracked_number_ratios(args.snapshot, np.array([x["cell_index"] for x in s]), masses)

    rows, own = [], {}
    for spec in resp["line_spectra"]:
        line = catalog[spec["line_id"]]
        dens, how = halosight_densities(spec, line, cells, engine, table, ratios, args.redshift)
        closure = log10(float(np.sum(dens * cells["dl_cm"]))) - spec["log10_n_cm2"]
        row = {
            "line_id": spec["line_id"], "element": line["element"], "stage": int(line["stage"]),
            "lambda_a": line["lambda_a"], "f": line["f_osc"], "gamma": line["gamma_s"],
            "atomic_source": spec["atomic_source"], "density_source": spec["density_source"],
            "abundance_source": spec["abundance_source"], "notes": spec.get("notes", []),
            "logN_halosight": spec["log10_n_cm2"], "ew_mA_halosight": 1e3 * spec["ew_angstrom"],
            "cell_density_from": how, "closure_dex": closure,
        }
        if abs(closure) <= CLOSURE_TOL_DEX:
            own[ion_field(line["element"], row["stage"])] = dens
        rows.append(row)

    ions = sorted({f"{r['element']} {ROMAN[r['stage'] - 1]}" for r in rows})
    ray_a = write_light_ray(workdir / f"ray_b{impact:g}_trident.h5", cells, args.redshift)
    trident.add_ion_fields(ray_a, ions=ions, ionization_table=str(args.trident_table))
    ray_b = write_light_ray(workdir / f"ray_b{impact:g}_halosight.h5", cells, args.redshift, own)
    ad = ray_a.all_data()
    lines_b = workdir / "halosight_v1_subset.txt"
    lines_b.write_text("".join(
        f"{r['element']} {ROMAN[r['stage'] - 1]} {r['lambda_a']!r} {r['gamma']!r} {r['f']!r} "
        f"{r['line_id']}\n" for r in rows))
    for r in rows:
        field = ion_field(r["element"], r["stage"])
        n_tri = float((ad["gas", field] * ad["gas", "dl"]).sum().to("cm**-2"))
        r["logN_trident_hm2012"] = log10(n_tri)
        r["dlogN"] = r["logN_halosight"] - r["logN_trident_hm2012"]
        if r["element"] != "H":
            el, column = r["element"], own[field] * cells["dl_cm"]
            ours = ratios[el] if el in ratios else 10.0 ** LOG_ABUND_NO_ENGINE_ION[el] * cells["z"]
            theirs = float(trident.ion_balance.solar_abundance[el]) * cells["z"]
            on = column > 0
            r["dlogN_abundance"] = abundance_offset(column[on], ours[on], theirs[on])
        # Trident finds a custom list by its bare name in the working directory.
        cwd = os.getcwd()
        os.chdir(workdir)
        try:
            b = (trident_ew_ma(ray_b, r["element"], r["stage"], r["lambda_a"], lines_b.name)
                 if field in own else None)
            a = trident_ew_ma(ray_a, r["element"], r["stage"], r["lambda_a"], "lines.txt")
            if not a:  # not in Trident's list: its densities with HaloSight's atomic data
                a = trident_ew_ma(ray_a, r["element"], r["stage"], r["lambda_a"], lines_b.name)
                r["trident_line_missing"] = True
        finally:
            os.chdir(cwd)
        r["ew_mA_trident_hm2012"] = a["ew_mA"]
        if not r.get("trident_line_missing"):
            r.update(f_trident=a["f"], gamma_trident=a["gamma"], lambda_trident=a["lambda_a"])
        if b:
            r["ew_mA_trident_synthesis"] = b["ew_mA"]
            if b["ew_mA"] > 0:
                r["ew_synthesis_ratio"] = r["ew_mA_halosight"] / b["ew_mA"]
    result = {
        "impact_kpc": impact, "origin_kpc": origin, "direction": [0.0, 0.0, 1.0],
        "length_kpc": RAY_LENGTH_KPC, "num_cells": len(s),
        "log_total_nh": log10(resp["total_nh_cm2"]), "model": resp["model"],
        "hi_source": resp.get("hi_source"), "abundance_source": resp.get("abundance_source"),
        "rows": rows,
    }
    if "HI_1215" not in args.lines:
        return result
    # The same cells under the other selectable model, for the lines it can provide.
    old = cast(origin, model="c17-fg11", include_samples=False,
               lines=[r["line_id"] for r in rows if r["density_source"] == "engine_ion"])
    old_n = {x["line_id"]: x["log10_n_cm2"] for x in old["line_spectra"]}
    for r in rows:
        if r["line_id"] in old_n:
            r["logN_halosight_c17_fg11"] = old_n[r["line_id"]]
    # H I by default is the snapshot's own neutral fraction; this second cast takes it from the
    # FG20 table instead, which is the like-for-like partner of Trident's table value.
    table_hi = cast(origin, lines=["HI_1215"], include_samples=False, hi_model="cloudy")
    return {
        "logN_hi_halosight_table": table_hi["line_spectra"][0]["log10_n_cm2"],
        "logN_hi_halosight_snapshot": next(r for r in rows if r["line_id"] == "HI_1215")["logN_halosight"],
        "logN_hi_trident_hm2012": next(r for r in rows if r["line_id"] == "HI_1215")["logN_trident_hm2012"],
        **result,
    }


def window_ma(lam: float) -> float:
    """Equivalent width [mA] of a line that is black in every pixel of the window."""
    return 1e3 * lam * (2 * V_MAX_KMS * PIXELS / (PIXELS - 1)) / C_KMS


def tests_synthesis(r: dict) -> bool:
    """True where arm B compares two profiles: above the floor, not black across the window."""
    return ("ew_synthesis_ratio" in r and r["ew_mA_halosight"] >= EW_FLOOR_MA
            and r["ew_mA_halosight"] < WINDOW_FILL_MAX * window_ma(r["lambda_a"]))


def summarize(rays: list[dict]) -> dict:
    rows = [r for ray in rays for r in ray["rows"]]
    metal = [r for r in rows if r["element"] != "H" and r["logN_halosight"] > 11.0]
    synth = [r for r in rows if tests_synthesis(r)]
    stage = [r for r in rows if r["density_source"] == "stage_table"]
    d = np.array([r["dlogN"] for r in metal])
    e = np.array([abs(r["ew_synthesis_ratio"] - 1) for r in synth])
    c17 = np.array([abs(r["logN_halosight"] - r["logN_halosight_c17_fg11"]) for r in metal
                    if "logN_halosight_c17_fg11" in r])
    worst = max(synth, key=lambda r: abs(r["ew_synthesis_ratio"] - 1))
    summary = {
        "lines": len({r["line_id"] for r in rows}), "elements": len({r["element"] for r in rows}), "rays": len(rays),
        "comparisons": len(rows),
        "arm_a_metal_comparisons": len(metal),
        "arm_a_median_abs_dlogN": float(np.median(np.abs(d))),
        "arm_a_max_abs_dlogN": float(np.max(np.abs(d))),
        "arm_a_within_0p3_dex": int(np.sum(np.abs(d) <= 0.3)),
        "arm_b_comparisons": len(synth),
        "arm_b_median_abs_ew_diff": float(np.median(e)),
        "arm_b_max_abs_ew_diff": float(e.max()),
        "arm_b_worst_line": f"{worst['line_id']}",
        "closure_stage_table_comparisons": len(stage),
        "closure_stage_table_max_abs_dex": float(max(abs(r["closure_dex"]) for r in stage)),
        "closure_all_max_abs_dex": float(max(abs(r["closure_dex"]) for r in rows)),
        "arm_b_window_filled": [f"{r['line_id']} at {ray['impact_kpc']:g} kpc" for ray in rays
                                for r in ray["rows"]
                                if r["ew_mA_halosight"] >= WINDOW_FILL_MAX * window_ma(r["lambda_a"])],
        "arm_b_not_feasible": sorted({r["line_id"] for r in rows
                                      if "ew_mA_trident_synthesis" not in r}),
    }
    if len(c17):
        summary.update(c17_comparisons=len(c17), c17_median_abs_dlogN=float(np.median(c17)),
                       c17_max_abs_dlogN=float(np.max(c17)))
    return summary


def label(r: dict) -> str:
    return f"{r['element']} {ROMAN[r['stage'] - 1]} {int(r['lambda_a'])}"


def fmt(r: dict, key: str, spec: str) -> str:
    return format(r[key], spec) if key in r and math.isfinite(r[key]) else ""


def write_outputs(report: dict, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    stem = report["provenance"].get("stem", STEM)
    (out / f"{stem}.json").write_text(json.dumps(report, indent=1) + "\n")
    cols = ["impact_kpc", "line_id", "density_source", "abundance_source", "logN_halosight",
            "logN_trident_hm2012", "dlogN", "ew_mA_halosight", "ew_mA_trident_hm2012", "f",
            "f_trident", "closure_dex", "ew_mA_trident_synthesis", "ew_synthesis_ratio",
            "logN_halosight_c17_fg11"]
    tsv = ["\t".join(cols)]
    s, p = report["summary"], report["provenance"]
    solar_scaled = stem == SOLAR_SCALED_STEM
    md = [
        "# Ions and lines: HaloSight against yt/Trident on the same cells", "",
        f"Written by `scripts/validate_ions_lines.py` at commit `{p['commit'][:9]}`. "
        f"{s['lines']} lines of {s['elements']} elements on {s['rays']} rays through "
        f"`{p['snapshot']}`. Trident {p['trident']}, yt {p['yt']}, table `{p['trident_table']}`.",
        "",
        "Arm A is Trident's own model (HM2012 table, its abundances and atomic data): a physical "
        "difference, reported. Arm B is Trident's synthesis fed HaloSight's densities and atomic "
        f"data: asserted to {100 * SYNTH_TOL:g}% in equivalent width above {EW_FLOOR_MA:g} mA. "
        "Closure is this script's own sum of HaloSight's per-cell density against the server's "
        "column. " + (
            "Every line is scaled from the GASS10 solar ratio with the cell's metallicity, with no "
            "dust depletion. A line without `f Trident` is not in Trident's list: its arm A "
            "equivalent width uses Trident's densities with HaloSight's atomic data."
            if solar_scaled else "H I follows the snapshot's neutral fraction in HaloSight and the table in "
        "Trident, so its arm A rows compare two H I sources (open markers in the figure; "
        "the table-to-table H I columns are listed below).") + " A line that is black across the whole "
        "velocity window has no arm B entry: its equivalent width is the window's in any code.", "",
    ]
    for ray in report["rays"]:
        md += [
            f"## b = {ray['impact_kpc']:g} kpc: {ray['num_cells']} cells, "
            f"log N_H = {ray['log_total_nh']:.2f}", "",
            "| Line | Density | Abundance | log N HaloSight | log N Trident HM2012 | A: dex | "
            "EW HaloSight [mA] | EW Trident HM2012 [mA] | f HaloSight | f Trident | "
            "Closure [dex] | EW Trident synthesis [mA] | B: EW diff |",
            "| :-- | :-- | :-- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |",
        ]
        for r in ray["rows"]:
            diff = (f"{100 * (r['ew_synthesis_ratio'] - 1):+.2f}%"
                    if tests_synthesis(r) else "")
            md.append(
                f"| {label(r)} | {r['density_source']} | {r['abundance_source']} | "
                f"{r['logN_halosight']:.2f} | {fmt(r, 'logN_trident_hm2012', '.2f')} | "
                f"{fmt(r, 'dlogN', '+.2f')} | {r['ew_mA_halosight']:.2f} | "
                f"{fmt(r, 'ew_mA_trident_hm2012', '.2f')} | {r['f']:.4g} | "
                f"{fmt(r, 'f_trident', '.4g')} | {r['closure_dex']:+.4f} | "
                f"{fmt(r, 'ew_mA_trident_synthesis', '.2f')} | {diff} |")
            tsv.append("\t".join(
                [f"{ray['impact_kpc']:g}"] + [
                    (repr(r[c]) if isinstance(r[c], float) else str(r[c])) if c in r else ""
                    for c in cols[1:]]))
        md.append("")
    md += [
        "## Summary", "",
        f"- Arm A, metal lines with log N above 11 ({s['arm_a_metal_comparisons']} comparisons): "
        f"median |difference| {s['arm_a_median_abs_dlogN']:.2f} dex, largest "
        f"{s['arm_a_max_abs_dlogN']:.2f} dex, {s['arm_a_within_0p3_dex']} within 0.3 dex.",
        *([] if solar_scaled else [
            f"- The same columns under `c17-fg11` ({s['c17_comparisons']} comparisons, lines of the 16 "
            f"engine ions): median |difference| {s['c17_median_abs_dlogN']:.2f} dex, largest "
            f"{s['c17_max_abs_dlogN']:.2f} dex."]),
        f"- Arm B ({s['arm_b_comparisons']} comparisons above {EW_FLOOR_MA:g} mA): median "
        f"|EW difference| {100 * s['arm_b_median_abs_ew_diff']:.2f}%, largest "
        f"{100 * s['arm_b_max_abs_ew_diff']:.2f}% ({s['arm_b_worst_line']}).",
        f"- Closure of the {'eleven' if solar_scaled else 'six'} stage-table lines ({s['closure_stage_table_comparisons']} "
        f"comparisons): largest |difference| {s['closure_stage_table_max_abs_dex']:.4f} dex.",
    ]
    if not solar_scaled:  # the table itself is reported once, with the first set
        md += [
            "", "## H I column by source", "",
            "| b [kpc] | HaloSight, snapshot neutral fraction | HaloSight, FG20 table | "
            "Trident, HM2012 table |",
            "| --: | --: | --: | --: |",
            *[f"| {ray['impact_kpc']:g} | {ray['logN_hi_halosight_snapshot']:.2f} | "
              f"{ray['logN_hi_halosight_table']:.2f} | {ray['logN_hi_trident_hm2012']:.2f} |"
              for ray in report["rays"]],
            "", "## Interpolation error of the shipped table", "",
            "Each interior node predicted from its two neighbours along one axis, every atomic stage, "
            "where the stage holds more than 0.1% of its element. The neighbours are two intervals "
            "apart, so this bounds the error inside one shipped interval from above.", "",
            "| Axis | Nodes | Values | Median [dex] | 95% [dex] | 99% [dex] | Largest [dex] |",
            "| :-- | --: | --: | --: | --: | --: | --: |",
            *[f"| {g['axis']} | {g['nodes']} | {g['values']} | {g['median_dex']:.3f} | "
              f"{g['p95_dex']:.3f} | {g['p99_dex']:.3f} | {g['max_dex']:.3f} |"
              for g in report["grid_interpolation"]],
        ]
    mid = report.get("grid_midpoints")
    if mid:
        md += [
            "", "## Direct CLOUDY runs between nodes", "",
            f"{len(mid['points'])} CLOUDY {mid['cloudy']} models with the grid's deck, each halfway "
            "between nodes in log nH, [Z] and log T, against the interpolated table; stages of H, He, C, "
            "N, O, Ne, Mg, Si, S and Fe above 0.1% of their element.", "",
            "| Models | Values | Median [dex] | 95% [dex] | Largest [dex] |",
            "| :-- | --: | --: | --: | --: |",
        ]
        for name, key in (("z = 0 (a redshift node)", "z0"), ("z = 0.25 (between nodes)", "z0p25")):
            g = mid["summary"][key]
            md.append(f"| {g['models']} at {name} | {g['values']} | {g['median_dex']:.3f} | "
                      f"{g['p95_dex']:.3f} | {g['max_dex']:.3f} |")
    (out / f"{stem}.md").write_text("\n".join(md) + "\n")
    (out / f"{stem}.tsv").write_text("\n".join(tsv) + "\n")
    figure(report, out)


def figure(report: dict, out: Path) -> None:
    """Full-width (7.1 in) figure, PDF and 400 dpi PNG. Top: arm A. Bottom: arm B."""
    import shutil

    stem = report["provenance"].get("stem", STEM)

    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    def draw(usetex: bool) -> None:
        plt.rcParams.update({
            "text.usetex": usetex, "font.family": "serif", "mathtext.fontset": "cm",
            "font.serif": ["Computer Modern Roman", "CMU Serif", "DejaVu Serif"],
            "axes.labelsize": 9, "xtick.labelsize": 8, "ytick.labelsize": 8, "legend.fontsize": 8,
            "axes.linewidth": 0.6, "xtick.direction": "in", "ytick.direction": "in",
        })
        colors, marks = ["#0072B2", "#D55E00", "#009E73"], ["o", "s", "^"]  # Okabe-Ito
        names = [label(r) for r in report["rays"][0]["rows"]]
        fig, (top, low) = plt.subplots(2, 1, figsize=(7.1, 4.6), sharex=True)
        fig.subplots_adjust(left=0.085, right=0.99, top=0.985, bottom=0.17, hspace=0.06)
        for k, ray in enumerate(report["rays"]):
            dx = 0.22 * (k - 1)
            for hydrogen in (False, True):
                rs = [(i, r) for i, r in enumerate(ray["rows"])
                      if (r["element"] == "H") == hydrogen and r["logN_halosight"] > 11.0]
                top.plot([i + dx for i, _ in rs], [r["dlogN"] for _, r in rs], marks[k], ms=4,
                         color=colors[k], mfc="none" if hydrogen else colors[k], lw=0,
                         label=None if hydrogen else rf"$b = {ray['impact_kpc']:g}$ kpc")
            rs = [(i, r) for i, r in enumerate(ray["rows"])
                  if tests_synthesis(r)]
            low.plot([i + dx for i, _ in rs],
                     [100 * (r["ew_synthesis_ratio"] - 1) for _, r in rs], marks[k], ms=4,
                     color=colors[k], lw=0)
        for ax in (top, low):
            ax.axhline(0.0, color="0.4", lw=0.6)
            ax.yaxis.set_minor_locator(matplotlib.ticker.AutoMinorLocator())
            ax.tick_params(which="both", top=True, right=True)
        low.axhspan(-100 * SYNTH_TOL, 100 * SYNTH_TOL, color="0.9", zorder=0)
        low.set_ylim(-125 * SYNTH_TOL, 125 * SYNTH_TOL)
        lo, hi = top.get_ylim()
        top.set_ylim(lo, hi + 0.22 * (hi - lo))  # room for the legend above the points
        top.set_ylabel(r"$\Delta \log N$ [dex]")
        low.set_ylabel(r"$\Delta\,\mathrm{EW}$ [\%]" if usetex else r"$\Delta\,\mathrm{EW}$ [%]")
        low.set_xticks(range(len(names)))
        low.set_xticklabels(names, rotation=60, ha="right", rotation_mode="anchor")
        top.legend(frameon=False, ncol=3, loc="upper right", handletextpad=0.2, columnspacing=1.0)
        fig.savefig(out / f"{stem}.png", dpi=400, metadata={"Software": None})
        fig.savefig(out / f"{stem}.pdf", metadata={"CreationDate": None})
        plt.close(fig)

    with plt.rc_context():
        try:
            if not (shutil.which("latex") and shutil.which("dvipng")):
                raise RuntimeError("latex or dvipng not found")
            draw(True)
        except Exception as err:  # no working LaTeX: Computer Modern mathtext, and say so
            print(f"NOTE: figure drawn without LaTeX ({str(err)[:80]}); mathtext fallback",
                  file=sys.stderr)
            draw(False)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--url", help="running cgs server with the snapshot open")
    ap.add_argument("--snapshot", type=Path, help="the TNG snapshot or cutout the server has open")
    ap.add_argument("--trident-table", type=Path, default=Path.home() / ".trident/hm2012_ss_hr.h5")
    ap.add_argument("--redshift", type=float, default=0.0)
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--replot", action="store_true",
                    help="rewrite the tables and the figure from the saved JSON, no server")
    ap.add_argument("--cloudy-midpoints", action="store_true",
                    help="run CLOUDY c23.01 between grid nodes and save the comparison, no server")
    ap.add_argument("--jobs", type=int, default=8)
    ap.add_argument("--solar-scaled", action="store_true",
                    help="the lines of the ten elements scaled from the solar ratio, saved on their own")
    args = ap.parse_args()
    args.lines, stem = (SOLAR_SCALED_LINES, SOLAR_SCALED_STEM) if args.solar_scaled else (LINES, STEM)
    mid_file = args.out / f"{STEM}_grid_midpoints.json"
    if args.cloudy_midpoints:
        args.out.mkdir(parents=True, exist_ok=True)
        mid = cloudy_midpoints(StageTable(), args.jobs)
        mid_file.write_text(json.dumps(mid, indent=1) + "\n")
        print(json.dumps(mid["summary"], indent=1))
        return 0
    if args.replot:
        report = json.loads((args.out / f"{stem}.json").read_text())
        if mid_file.exists() and not args.solar_scaled:
            report["grid_midpoints"] = json.loads(mid_file.read_text())
            report["grid_midpoints"].pop("rows")
        write_outputs(report, args.out)
        return 0
    if not (args.url and args.snapshot):
        ap.error("--url and --snapshot are required")

    import trident
    import yt

    yt.set_log_level(40)
    sys.path.insert(0, str(REPO / "python" / "cgs_client"))
    from cgs_client import CgsClient

    client = CgsClient(args.url)
    catalog = {l["id"]: l for l in client.lines()["lines"]}
    missing = [i for i in args.lines if i not in catalog]
    if missing:
        raise SystemExit(f"not in the server's line list: {missing}")
    table = StageTable()
    engine, masses = {}, {}
    for i, ion in enumerate(client._request_json("GET", "/api/ions")["ions"]):
        element = re.fullmatch(r"([A-Z][a-z]?)[IVX]+", ion["name"]).group(1)
        engine[ion["name"]] = {"index": i, "element": element,
                               "solar_abundance": ion["solar_abundance"]}
        masses[element] = ion["mass_amu"]
    scaled = sorted({catalog[i]["element"] for i in args.lines} & set(LOG_ABUND_NO_ENGINE_ION))

    with tempfile.TemporaryDirectory(prefix="validate_ions_lines_") as tmp:
        rays = [run_ray(client, args, b, catalog, engine, table, masses, Path(tmp))
                for b in IMPACTS_KPC]
    commit = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True,
                            text=True).stdout.strip()
    report = {
        "provenance": {
            "script": "scripts/validate_ions_lines.py", "commit": commit,
            "snapshot": args.snapshot.name, "snapshot_sha256": sha256(args.snapshot),
            "trident_table": args.trident_table.name,
            "trident_table_sha256": sha256(args.trident_table),
            "stage_table_raw_sha256": table.meta["raw_sha256"],
            "trident_solar_abundance": {k: float(trident.ion_balance.solar_abundance[k])
                                        for k in dict.fromkeys(["N", "Ne", *scaled])},
            "trident": trident.__version__, "yt": yt.__version__, "numpy": np.__version__,
            "python": sys.version.split()[0],
            "settings": {"model": "c23-fg20", "b_turb_kms": 0.0, "resolving_power": None,
                         "snr": None, "v_window_kms": V_MAX_KMS, "pixels": PIXELS,
                         "closure_tol_dex": CLOSURE_TOL_DEX, "synth_tol": SYNTH_TOL,
                         "ew_floor_mA": EW_FLOOR_MA, "window_fill_max": WINDOW_FILL_MAX},
        },
        "rays": rays,
    }
    if args.solar_scaled:
        report["provenance"]["stem"] = stem
    else:
        report["grid_interpolation"] = grid_interpolation_error(table)
    report["summary"] = summarize(rays)
    if mid_file.exists() and not args.solar_scaled:  # the per-stage rows stay in their own file
        report["grid_midpoints"] = json.loads(mid_file.read_text())
        report["grid_midpoints"].pop("rows")
    write_outputs(report, args.out)
    s = report["summary"]
    print((args.out / f"{stem}.md").read_text())
    if s["arm_b_max_abs_ew_diff"] > SYNTH_TOL:
        print(f"FAIL: arm B differs by {100 * s['arm_b_max_abs_ew_diff']:.2f}% "
              f"({s['arm_b_worst_line']}), tolerance {100 * SYNTH_TOL:g}%", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
