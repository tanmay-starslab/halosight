#!/usr/bin/env python3
"""What the cold-phase rule does to each hosted suite (docs/IONS_AND_LINES.md, section 3).

    python scripts/cold_phase_by_suite.py OUT.json BUNDLE.cgs1 [BUNDLE.cgs1 ...]
    python scripts/cold_phase_by_suite.py --against-sfr OUT.json CUTOUT.hdf5 [CUTOUT.hdf5 ...]
    python scripts/cold_phase_by_suite.py --below-cut OUT.json BUNDLE.cgs1 [BUNDLE.cgs1 ...]

Each BUNDLE is a hosted `gas.cgs1` whose file name is the object's id (`<rawId>.cgs1`), so that its suite and that
suite's `sf_gas` record can be looked up. Reads the cells with numpy only and evaluates the shipped CLOUDY c23.01 /
FG20 table at z = 0. "before" is what hosted objects gave up to 0.9.4: star-forming gas at its stored temperature.

The second form checks the density cut used without a star formation rate against TNG cutouts that record one.
The third form gives the share of gas at n_H = 0.03 to 0.08 cm^-3 that is warmer than 10^4.3 K (and below the hot limit):
near 0 where the cut fits a run, near 100 where the run puts gas on its equation of state at a lower density.
"""

from __future__ import annotations

import collections
import itertools
import json
import sys
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[1]
SH03_NH, SIMBA_NH, HOT_K, X_H = 0.10, 0.13, 5.0e5, 0.76
# model of a file without a suite record, by its format number
BY_CODE = {0: "SpringelHernquist03", 1: "SpringelHernquist03", 3: "SimbaPressurizedIsm", 4: "EaglePolytrope", 13: "EaglePolytrope"}
MG = 5  # position of Mg among the element columns C N O Ne Mg Si Fe X_H, counted from 1


def read_cells(path):
    """nh, temp, metallicity, mass, x_hi, sfr (or None), Mg mass fraction (or None), X_H of a CGS1 file."""
    with open(path, "rb") as f:
        head = f.read(72)
    if head[:4] != b"CGS1":
        raise ValueError(f"{path}: not a CGS1 file")
    version, n = int.from_bytes(head[4:8], "little"), int.from_bytes(head[8:16], "little")
    code, flags = int.from_bytes(head[64:68], "little"), int.from_bytes(head[68:72], "little")
    if version < 3:
        raise ValueError(f"{path}: CGS1 version {version} has no flags")

    def col(k):
        return np.fromfile(path, "<f4", n, offset=72 + 4 * n * k).astype("f8")

    k = 12 + 3 * (flags & 1) + (flags >> 1 & 1)
    sfr = col(k) if flags >> 2 & 1 else None
    k += (flags >> 2 & 1) + (flags >> 3 & 1)
    mg = col(k + MG - 1) if flags >> 6 & 1 else None
    x_h = col(k + 7) if flags >> 6 & 1 and flags >> 7 & 1 else np.full(n, X_H)
    x_h = np.where((x_h > 0.1) & (x_h <= 1.0), x_h, X_H)
    return dict(code=code, nh=col(6), temp=col(7), met=col(8), mass=col(10), x_hi=col(11), sfr=sfr, mg=mg, x_h=x_h)


def on_eos(c, model, nh_threshold=None):
    """(cells on the effective equation of state, their cold temperature), as `GasSnapshot::is_eeos_star_forming`."""
    nh, temp = c["nh"], c["temp"]
    if model in (None, "None"):
        return np.zeros(nh.size, bool), 1.0e3
    if model == "SimbaPressurizedIsm":
        floor = 1.0e4 * np.maximum(nh / SIMBA_NH, 1.0) ** (1 / 3)
        return (nh >= SIMBA_NH) & ((c["sfr"] > 0) if c["sfr"] is not None else (temp <= floor * 10**0.5)), 1.0e4
    if c["sfr"] is not None:
        return (c["sfr"] > 0) & (nh >= 0.085), 1.0e3
    sel = (nh >= SH03_NH) & (temp <= HOT_K)
    return (sel & (nh * X_H / c["x_h"] >= nh_threshold) if nh_threshold else sel), 1.0e3


def suites_and_records():
    """(scale, suite) by object id, what the registry states about each suite's star-forming gas, and about single objects."""
    objects = json.loads((REPO / "ui/src/data/catalog_901.json").read_text())
    suites = {o[k]: (o["scale"], o["suite"]) for o in objects for k in ("id", "rawId")}
    datasets = json.loads((REPO / "data/dataset_registry.json").read_text())["datasets"]
    stated = {i: v["sf_gas"] for d in datasets for i, v in d.get("object_overrides", {}).items() if "sf_gas" in v}
    own = {o[k]: stated[o["id"]] for o in objects if o["id"] in stated for k in ("id", "rawId")}
    return suites, {(d["scale"], d["suite"]): d.get("sf_gas") for d in datasets}, own


def server_temp(path, object_id=None):
    """Cell temperatures the server uses: the suite's rule for a hosted object, else the rule of the file's format."""
    c = read_cells(path)
    if object_id is None:
        rec = {"model": BY_CODE.get(c["code"])}
    else:
        suites, records, own = suites_and_records()
        rec = own.get(object_id) or records[suites[object_id]] or {}
    sel, cold = on_eos(c, rec.get("model"), rec.get("nh_threshold_cm3"))
    return np.where(sel, np.minimum(c["temp"], cold), c["temp"])


class Table:
    """The shipped c23.01 / FG20 fractions at z = 0, linear in log f."""

    def __init__(self):
        d = REPO / "crates/cgs-core/data"
        m = json.loads((d / "cloudy_ions_c23_fg20_meta.json").read_text())
        self.ions, self.lo, self.hi = m["ions"], m["logf_min"], m["logf_max"]
        self.q = np.fromfile(d / "cloudy_ions_16_c23_fg20.bin", np.uint8).reshape(m["shape"])[:, 0]
        self.ax = [(m[f"{k}_min"], m[f"{k}_max"], m[f"{k}_len"]) for k in ("nH", "Z", "T")]

    def frac(self, ion, *state):
        q, xs = self.q[self.ions.index(ion)], []
        for v, (lo, hi, n) in zip(state, self.ax):
            x = (np.clip(np.log10(np.maximum(v, 1e-30)), lo, hi) - lo) * (n - 1) / (hi - lo)
            i = np.minimum(x.astype(int), n - 2)
            xs.append((i, x - i))
        logf = sum(
            np.prod([f if up else 1 - f for (_, f), up in zip(xs, c)], axis=0)
            * (self.lo + q[tuple(i + up for (i, _), up in zip(xs, c))] / 255.0 * (self.hi - self.lo))
            for c in itertools.product((0, 1), repeat=3)
        )
        return 10.0**logf


def ion_mass(c, table, sel, temp):
    """H I and Mg II content per cell (up to one constant): recorded x_HI outside `sel`, the table inside it."""
    hyd = c["mass"] * c["x_h"]
    x = np.where((c["x_hi"] > 0) & ~sel, np.minimum(c["x_hi"], 1.0), table.frac("HI", c["nh"], c["met"], temp))
    mg = None if c["mg"] is None else c["mass"] * c["mg"] * table.frac("MgII", c["nh"], c["met"], temp)
    return hyd * x, mg


def against_sfr(argv):
    """Star-forming mass the density cut misses or adds in TNG cutouts (z = 0) that record the star formation rate."""
    import h5py

    res = {}
    for path in argv[1:]:
        with h5py.File(path) as f:
            g, h = f["PartType0"], float(f["Header"].attrs["HubbleParam"])
            x_h = g["GFM_Metals"][:, 0].astype("f8") if "GFM_Metals" in g else X_H
            nh = g["Density"][:].astype("f8") * 1e10 * h**2 * 1.98841e33 / 3.0856776e21**3 * x_h / 1.67262e-24
            mu = 4 / (1 + 3 * X_H + 4 * X_H * g["ElectronAbundance"][:].astype("f8"))
            temp = 2 / 3 * g["InternalEnergy"][:].astype("f8") * 1e10 * mu * 1.6726e-24 / 1.380649e-16
            mass, sf = g["Masses"][:].astype("f8"), g["StarFormationRate"][:] > 0
        cut = nh >= SH03_NH
        hot = (nh >= 0.11) & (temp > HOT_K)
        res[Path(path).stem] = {
            "star_forming_cells": int(sf.sum()),
            "missed_percent_of_star_forming_mass": round(100 * mass[sf & ~cut].sum() / mass[sf].sum(), 2),
            "added_percent_of_selected_mass": round(100 * mass[cut & ~sf].sum() / mass[cut].sum(), 2),
            "dense_cells_hotter_than_limit": int(hot.sum()),
            "of_them_star_forming": int((hot & sf).sum()),
            "hottest_star_forming_log_t": round(float(np.log10(temp[sf].max())), 2),
        }
    Path(argv[0]).write_text(json.dumps(res, indent=1) + "\n")
    print(json.dumps(res, indent=1))


def below_cut(argv):
    """Whether the density cut fits a run: gas just below it is near 10^4 K unless the run's own threshold is lower."""
    res = {}
    for path in argv[1:]:
        c = read_cells(path)
        near = (c["nh"] >= 0.03) & (c["nh"] < 0.08) & (c["temp"] <= HOT_K)
        warm = near & (c["temp"] > 10**4.3)
        res[Path(path).stem] = {"cells": int(near.sum()), "warm_percent": round(100 * warm.sum() / near.sum(), 1)}
    Path(argv[0]).write_text(json.dumps(res, indent=1) + "\n")
    print(json.dumps(res, indent=1))


def main(argv):
    if argv[0] == "--against-sfr":
        return against_sfr(argv[1:])
    if argv[0] == "--below-cut":
        return below_cut(argv[1:])
    out, files = Path(argv[0]), argv[1:]
    suites, records, own = suites_and_records()
    table, tot = Table(), collections.defaultdict(collections.Counter)
    for f in sorted(files):
        if Path(f).stem in own:
            raise SystemExit(f"{f}: has a record of its own, so it does not belong in its suite's row")
        suite, c = suites[Path(f).stem], read_cells(f)
        rec = records[suite] or {}
        sel, cold = on_eos(c, rec.get("model"), rec.get("nh_threshold_cm3"))
        # before: the model came from the format number alone, only to set the recorded H I aside
        was, _ = on_eos(dict(c, temp=np.minimum(c["temp"], 1.0e4)), BY_CODE.get(c["code"]))
        new = ion_mass(c, table, sel, np.where(sel, np.minimum(c["temp"], cold), c["temp"]))
        old = ion_mass(c, table, was, c["temp"])
        t = tot[" ".join(suite)]
        if rec.get("model") in ("SpringelHernquist03", "EaglePolytrope") and c["sfr"] is None:
            hot = (c["nh"] >= SH03_NH) & (c["temp"] > HOT_K)
            unlimited = ion_mass(c, table, sel | hot, np.where(sel | hot, np.minimum(c["temp"], cold), c["temp"]))
            t.update(dense=int((c["nh"] >= SH03_NH).sum()), hot=int(hot.sum()), hi_unlimited=float(unlimited[0].sum()))
        t.update(objects=1, cells=sel.size, cooled=int((sel & (c["temp"] > cold)).sum()))
        t.update(hi=float(new[0].sum()), hi_cooled=float(new[0][sel].sum()), hi_before=float(old[0].sum()))
        if new[1] is not None:
            t.update(mg2=float(new[1].sum()), mg2_before=float(old[1].sum()))
    res = {
        s: {
            "model": (records[tuple(s.split(" ", 1))] or {}).get("model"),
            "objects": t["objects"],
            "cells_cooled_percent": round(100 * t["cooled"] / t["cells"], 3),
            "hi_in_cooled_percent": round(100 * t["hi_cooled"] / t["hi"], 1),
            "hi_before_over_after": round(t["hi_before"] / t["hi"], 3),
            "mg2_before_over_after": round(t["mg2_before"] / t["mg2"], 3) if t["mg2"] else None,
            # dense gas above the temperature limit, and total H I if it were cooled too
            "dense_cells_above_limit_percent": round(100 * t["hot"] / t["dense"], 1) if t["dense"] else None,
            "hi_without_limit_over_with": round(t["hi_unlimited"] / t["hi"], 3) if t["dense"] else None,
        }
        for s, t in sorted(tot.items())
    }
    out.write_text(json.dumps(res, indent=1) + "\n")
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
