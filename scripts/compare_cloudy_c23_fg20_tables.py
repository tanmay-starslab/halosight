#!/usr/bin/env python3
"""Cell-by-cell comparison of two packed c23/FG20 ion LUTs (Issue #1540).

usage: compare_cloudy_c23_fg20_tables.py OLD_DIR NEW_DIR [--json out.json]
Each dir holds cloudy_ions_16_c23_fg20.bin, cloudy_ions_extra_c23_fg20.bin, cloudy_ions_c23_fg20_meta.json.
Delta = new - old in dex after dequantizing (u8, 12/255 = 0.047 dex per step). Cells where the old table is at
the floor (q = 0, the CLOUDY default trim) are reported separately: there the new table is expected to differ.
Verdict "clean": on cells with old q > 0, <= 0.1 % of cells differ by more than 0.1 dex and the median delta is 0.
"""
import argparse
import json
from pathlib import Path
import numpy as np

STEP = 12.0 / 255.0


def load(d):
    d = Path(d)
    meta = json.loads((d / "cloudy_ions_c23_fg20_meta.json").read_text())
    a = np.fromfile(d / "cloudy_ions_16_c23_fg20.bin", np.uint8).reshape(meta["shape"])
    b = np.fromfile(d / "cloudy_ions_extra_c23_fg20.bin", np.uint8).reshape(meta["extra"]["shape"])
    return np.concatenate([a, b]), meta["ions"] + meta["extra"]["ions"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("old")
    ap.add_argument("new")
    ap.add_argument("--json")
    a = ap.parse_args()
    (o, names), (n, names2) = load(a.old), load(a.new)
    assert names == names2 and o.shape == n.shape
    rows, clean = [], True
    for i, nm in enumerate(names):
        q0, q1 = o[i].astype(np.int16), n[i].astype(np.int16)
        live = q0 > 0
        d = np.abs(q1 - q0)[live] * STEP
        fl = ~live
        r = dict(ion=nm, cells=int(q0.size), old_floor=int(fl.sum()), floor_now_live=int((fl & (q1 > 0)).sum()),
                 live_cells=int(live.sum()), median=float(np.median(d)), p99=float(np.percentile(d, 99)),
                 max=float(d.max()), frac_gt_0p1=float((d > 0.1).mean()), live_now_floor=int((live & (q1 == 0)).sum()))
        r["clean"] = r["median"] == 0 and r["frac_gt_0p1"] <= 1e-3
        clean &= r["clean"]
        rows.append(r)
    print(f"{'ion':8} {'floor_old':>9} {'revived':>8} {'->floor':>8} {'median':>7} {'p99':>6} {'max':>6} {'f>0.1':>8}")
    for r in rows:
        print(f"{r['ion']:8} {r['old_floor']:9d} {r['floor_now_live']:8d} {r['live_now_floor']:8d} {r['median']:7.3f} "
              f"{r['p99']:6.3f} {r['max']:6.3f} {r['frac_gt_0p1']:8.1e}{'' if r['clean'] else '  *'}")
    print("VERDICT:", "CLEAN" if clean else "NOT CLEAN")
    if a.json:
        Path(a.json).write_text(json.dumps(dict(clean=clean, ions=rows), indent=1))


if __name__ == "__main__":
    main()
