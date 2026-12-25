#!/usr/bin/env python3
"""Sightlines through grid data against yt's own rays and against a direct sum over every cell box.

    validate_grid_cells.py yt SNAPSHOT --new URL [--old URL] [--rays FILE] [--rounds 9] --out OUT.json
    validate_grid_cells.py bundle gas.cgs1 --new URL [--old URL] [--rounds 9] --out OUT.json

`--new` is a `cgs serve` of the code under test, `--old` one of the code to compare with (nearest cell
centre). Both open the same file. `bundle` first writes a copy of a hosted grid bundle that carries the
record of its suite in `data/dataset_registry.json`, as the hosted route attaches it.

Bounds, fixed before the first run: path in every cell within 1e-5 of the cell's side, column within 1e-5
(relative), path elements summing to the ray within the data to 1e-5 (relative).
Speed: `--rounds` interleaved passes over all rays, median server time per ray, both servers on one node.
"""

from __future__ import annotations

import argparse
import itertools
import json
import math
import shutil
import statistics
import struct
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np

KPC_CM = 3.0856775814913673e21
M_P = 1.67262192369e-24
REPO = Path(__file__).resolve().parents[1]


def post(url: str, body: dict) -> dict:
    req = urllib.request.Request(url, json.dumps(body).encode(), {"content-type": "application/json"})
    try:
        # The caller's own local server. nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
        with urllib.request.urlopen(req, timeout=3000) as r:  # nosec B310
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{url}: {e.code} {e.read()[:500]!r}") from e


def cast(url: str, ray, samples=True, estimator=None) -> dict:
    o, d, length = ray
    body = {"ray": {"origin_kpc": list(o), "direction": list(d), "length_kpc": length}, "lines": ["HI_1215"],
            "include_samples": samples,
            "synthesis": {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 1200, "b_turb_kms": 0.0, "resolving_power": None,
                          "snr": None, "noise_seed": 1, "run_voigt_fit": False}}
    if estimator:
        body["estimator"] = estimator
    return post(f"{url}/api/ray/cast", body)


def chords(lo, hi, ray):
    """`(cells, entry, path)` of every box the ray crosses; a box owns its lower faces."""
    o, d, length = (np.asarray(v, float) for v in ray)
    s0, s1 = np.zeros(len(lo)), np.full(len(lo), float(length))
    for a in range(3):
        if d[a] == 0.0:
            s1[(o[a] < lo[:, a]) | (o[a] >= hi[:, a])] = -1.0
            continue
        t0, t1 = (lo[:, a] - o[a]) / d[a], (hi[:, a] - o[a]) / d[a]
        s0, s1 = np.maximum(s0, np.minimum(t0, t1)), np.minimum(s1, np.maximum(t0, t1))
    i = np.flatnonzero(s1 > s0)
    i = i[np.argsort(s0[i])]
    return i, s0[i], s1[i] - s0[i]


def random_rays(half: float, n: int, seed: int):
    """Rays past the origin at up to half the half width, long enough to cross the box."""
    rng, out = np.random.default_rng(seed), []
    for _ in range(n):
        d = rng.normal(size=3)
        d /= np.linalg.norm(d)
        p = rng.uniform(-0.5, 0.5, 3) * half
        out.append((p - 1.8 * half * d, d, 3.6 * half))
    return out


def same_cells(s_a, dl_a, s_b, dl_b, side_b):
    """Largest path difference per cell in units of its side, matching elements by path midpoint.
    An element without a partner counts with its whole length."""
    worst, used = 0.0, np.zeros(len(s_a), bool)
    order = np.argsort(s_a)
    s_sorted = s_a[order]
    for s, dl, side in zip(s_b, dl_b, side_b):
        j = np.searchsorted(s_sorted, s)
        near = [order[k] for k in (j - 1, j) if 0 <= k < len(order)]
        k = min(near, key=lambda q: abs(s_a[q] - s), default=None)
        if k is None or used[k] or abs(s_a[k] - s) > 0.5 * max(dl, dl_a[k]) + 1e-9:
            worst = max(worst, dl / side)
            continue
        used[k] = True
        worst = max(worst, abs(dl_a[k] - dl) / side)
    if (~used).any():
        worst = max(worst, float(dl_a[~used].max() / np.min(side_b)))
    return worst


def with_record(src: Path, dst: Path, maps: bool = False) -> dict:
    """Copy a hosted CGS1 bundle and append the record of its suite (flag bit 14, last trailer). `maps`:
    a record that only 2D maps can use will do."""
    raw_id = src.parent.name
    objects = json.loads((REPO / "ui/src/data/catalog_901.json").read_text())
    obj = next(o for o in objects if o["rawId"] == raw_id)
    registry = json.loads((REPO / "data/dataset_registry.json").read_text())["datasets"]
    data = next(d for d in registry if (d["scale"], d["suite"]) == (obj["scale"], obj["suite"]))
    record = data.get("object_overrides", {}).get(obj["id"], {}).get("gas_kernel") or data["gas_kernel"]
    if record["radius"] == "unknown" and not (maps and "lattice" in record):
        raise SystemExit(f"{raw_id} uses the nearest cell: {record['source']}")
    shutil.copyfile(src, dst)
    head = struct.Struct("<4sIQddddddII")
    with dst.open("r+b") as f:
        h = list(head.unpack(f.read(head.size)))
        assert not h[10] >> 14 & 1
        h[10] |= 1 << 14
        f.seek(0)
        f.write(head.pack(*h))
        f.seek(0, 2)
        text = json.dumps(record).encode()
        f.write(struct.pack("<I", len(text)) + text)
    return {"cells": h[2], "box_kpc": h[4], "record": record}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("kind", choices=("yt", "bundle"))
    ap.add_argument("path", type=Path)
    ap.add_argument("--new", required=True)
    ap.add_argument("--old")
    ap.add_argument("--rays", type=Path, help="folder of ray_NNN.json with origin_sim_kpc, direction_sim, length_kpc")
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--half-kpc", type=float, help="half width of the region random rays cross")
    ap.add_argument("--rounds", type=int, default=9)
    ap.add_argument("--scratch", type=Path, default=Path(tempfile.gettempdir()))
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    out: dict = {"input": str(a.path), "kind": a.kind}
    ds = None
    if a.kind == "yt":
        import yt

        yt.set_log_level(40)
        ds = yt.load(str(a.path))
        ad = ds.all_data()
        dle, dw = ds.domain_left_edge.to("kpc").d, ds.domain_width.to("kpc").d
        centre = ds.domain_center.to("kpc").d
        pos = np.stack([ad["index", x].to("kpc").d for x in "xyz"], 1)
        side = ad["index", "dx"].to("kpc").d
        # Cell faces on the lattice of the root grid, not from rounded centres.
        root = dw / ds.domain_dimensions
        size = (root[0] / np.rint(root[0] / side))[:, None]
        k = np.rint((pos - dle) / size - 0.5)
        lo, hi = dle + k * size - centre, dle + (k + 1) * size - centre
        out["yt_cells_off_lattice_sides"] = float((np.abs(0.5 * (lo + hi) + centre - pos) / size).max())
        nh = np.maximum(ad["gas", "density"].to("g/cm**3").d * 0.76 / M_P, 1e-12)
        opened = str(a.path)
        half = a.half_kpc or 0.5 * float(dw.min())
        out.update(code=type(ds).__name__, yt=yt.__version__, cells=len(side), sides_kpc=sorted({float(f"{v:.6g}") for v in side}))
    else:
        copy = a.scratch / f"{a.path.parent.name}.cgs1"
        info = with_record(a.path, copy)
        n, head = info["cells"], struct.calcsize("<4sIQddddddII")
        raw = np.memmap(copy, "<f4", "r", head, (10, n))
        x, h = np.asarray(raw[:3], float).T, np.asarray(raw[9], float)
        half = 0.5 * info["box_kpc"]
        m = np.rint(2 * half / h)
        size = (2 * half / m)[:, None]
        k = np.rint((x + half) / size - 0.5)
        lo, hi = -half + k * size, -half + (k + 1) * size
        nh, side, opened, centre = np.asarray(raw[6], float), size[:, 0], str(copy), np.zeros(3)
        out.update(record=info["record"], cells=int(n), sides_kpc=sorted({float(f"{v:.6g}") for v in side}))
    if a.rays:
        rays = []
        for p in sorted(a.rays.glob("ray_*.json")):
            r = json.loads(p.read_text())
            rays.append((np.array(r["origin_sim_kpc"]) - centre, np.array(r["direction_sim"]), r["length_kpc"]))
    else:
        rays = random_rays(half, a.n, 20261224)
    # Along a face, an edge, and through corners of the box centre.
    special = [((-1.5 * half, 0.0, 0.0), (1.0, 0.0, 0.0), 3.0 * half), ((0.0, -1.5 * half, 0.3 * half), (0.0, 1.0, 0.0), 3.0 * half),
               ((-1.5 * half,) * 3, (1 / math.sqrt(3),) * 3, 5.2 * half)]
    urls = {"new": a.new, **({"old": a.old} if a.old else {})}
    for name, url in urls.items():
        t = time.perf_counter()
        # Code from before the record cannot read it, and does not need it.
        post(f"{url}/api/simulation/open", {"path": opened if name == "new" else str(a.path)})
        out[f"open_s_{name}"] = round(time.perf_counter() - t, 2)
    rows = []
    for j, ray in enumerate(rays + special):
        o, d, length = ray
        new = cast(a.new, ray)
        s = np.array([[c["s_kpc"], c["dl_kpc"], c["nh_cm3"]] for c in new["samples"]]).reshape(-1, 3)
        # A ray exactly on a face belongs to either neighbour, as the last bit of the face falls: try both sides.
        shifts = itertools.product(*[(0.0, 1e-9, -1e-9) if j >= len(rays) and d[c] == 0.0 else (0.0,) for c in range(3)])
        i, s0, dl = min((chords(lo, hi, (np.add(o, t), d, length)) for t in shifts),
                        key=lambda q: same_cells(s[:, 0], s[:, 1], q[1] + 0.5 * q[2], q[2], side[q[0]]))
        near = cast(a.old or a.new, ray, estimator=None if a.old else "nearest_cell")
        near_s = np.array([[c["dl_kpc"], c["nh_cm3"], c["s_kpc"]] for c in near["samples"]]).reshape(-1, 3)
        n_ref, n_new, n_old = (nh[i] * dl).sum(), s[:, 1] @ s[:, 2], near_s[:, 0] @ near_s[:, 1]
        inside = float(dl.sum())
        # The former path without what it booked before the first and after the last box.
        ends = (s0.min(), (s0 + dl).max()) if len(i) else (0.0, 0.0)
        cut = np.clip(np.minimum(near_s[:, 2] + 0.5 * near_s[:, 0], ends[1]) - np.maximum(near_s[:, 2] - 0.5 * near_s[:, 0], ends[0]), 0, None)
        row = {"ray": j, "special": j >= len(rays), "estimator": new["estimator"]["id"], "old_estimator": near["estimator"]["id"],
               "cells": int(len(i)), "path_kpc": inside, "sum_dl_rel": abs(s[:, 1].sum() / inside - 1) if inside else 0.0,
               "cell_path_err_sides": same_cells(s[:, 0], s[:, 1], s0 + 0.5 * dl, dl, side[i]),
               "column_rel": abs(n_new / n_ref - 1) if n_ref else 0.0,
               "old_path_kpc": float(near_s[:, 0].sum()),
               "old_minus_box_dex": math.log10(n_old / n_ref) if n_ref and n_old else 0.0,
               "old_between_ends_minus_box_dex": math.log10((cut @ near_s[:, 1]) / n_ref) if n_ref and cut.any() else 0.0,
               "logNH_new": math.log10(n_new * KPC_CM) if n_new else None}
        if ds is not None and not row["special"]:
            start, end = (ds.arr(np.asarray(o) + centre + t * np.asarray(d), "kpc") for t in (0.0, length))
            r = ds.ray(start, end)
            r_t, y_dl = r["t"].d * length, r["dts"].d * length  # in this order: octrees fill dts with t
            keep = y_dl > 0
            y_s = (r_t + 0.5 * y_dl)[keep]
            y_nh = np.maximum(r["gas", "density"].to("g/cm**3").d * 0.76 / M_P, 1e-12)[keep]
            y_dl = y_dl[keep]
            # yt places cells where the file says; FLASH stores block edges as f32, off the lattice.
            q, q0, q1 = chords(pos - centre - 0.5 * side[:, None], pos - centre + 0.5 * side[:, None], ray)
            row["yt_vs_its_own_boxes_err_sides"] = same_cells(q0 + 0.5 * q1, q1, y_s, y_dl, r["index", "dx"].to("kpc").d[keep])
            row.update(yt_cells=int(keep.sum()), yt_cell_path_err_sides=same_cells(s[:, 0], s[:, 1], y_s, y_dl, r["index", "dx"].to("kpc").d[keep]),
                       yt_column_rel=abs(n_new / (y_dl @ y_nh) - 1), box_vs_yt_column_rel=abs(n_ref / (y_dl @ y_nh) - 1))
        rows.append(row)
    if a.old:
        times = {k: [] for k in urls}  # the server's own time: transport and JSON are left out
        for r in range(a.rounds + 1):
            for name in (list(urls) if r % 2 else list(urls)[::-1]):
                q = [cast(urls[name], ray, samples=False) for ray in rays]
                times[name].append([sum(x[k] for x in q) / len(q) for k in ("raycast_ms", "total_ms")])
        # The first pass warms up.
        out["ms_per_ray"] = {k: dict(zip(("raycast", "total"), (round(statistics.median(x), 3) for x in zip(*v[1:])))) for k, v in times.items()}
    keys = [k for k in ("cell_path_err_sides", "column_rel", "sum_dl_rel", "yt_cell_path_err_sides", "yt_column_rel", "box_vs_yt_column_rel", "yt_vs_its_own_boxes_err_sides") if k in rows[0]]
    out["max"] = {k: max(r[k] for r in rows if k in r) for k in keys}
    for name, key in (("nearest_centre_error_dex", "old_minus_box_dex"), ("nearest_centre_error_between_ends_dex", "old_between_ends_minus_box_dex")):
        dex = np.abs([r[key] for r in rows if not r["special"]])
        out[name] = {"median": float(np.median(dex)), "p95": float(np.percentile(dex, 95)), "max": float(dex.max())}
    same = out.get("yt_cells_off_lattice_sides", 0.0) < 1e-9
    out["pass"] = all(v < 1e-5 for k, v in out["max"].items() if same or k != "yt_cell_path_err_sides")
    out["rays"] = rows
    a.out.write_text(json.dumps(out, indent=1) + "\n")
    print(json.dumps({k: v for k, v in out.items() if k != "rays"}, indent=1))


if __name__ == "__main__":
    main()
