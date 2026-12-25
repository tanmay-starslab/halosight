#!/usr/bin/env python3
"""2D maps of grid data against yt projections and against a direct overlap sum over every cell.

    validate_grid_maps.py yt SNAPSHOT --new URL [--old URL] [--centre X Y Z] --out OUT.json
    validate_grid_maps.py bundle RAW_ID/gas.cgs1 --new URL [--old URL] --out OUT.json

`--new` and `--old` are `cgs serve` of the code under test and of the code to compare with; both open the
same file. `bundle` first writes a copy of a hosted grid bundle with the record of its suite, as the hosted
route attaches it.

Every view is a hydrogen column map. References, neither of which shares code with the server:
- `sum`: each leaf cell's rectangle against each pixel, added up in numpy from the file's own cells;
- `yt`: `ds.proj(...).to_frb(...)`, yt's area-weighted pixels (whole depth only).
Bound, fixed before the first run: 1e-5 relative in every pixel (replies hold log10 as f32, about 2e-6).
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import tempfile
from pathlib import Path

import numpy as np
from validate_grid_cells import KPC_CM, M_P, cast, post, with_record

AXES = {"xy": (0, 1, 2), "xz": (0, 2, 1), "yz": (1, 2, 0)}


def overlap_map(lo, size, value, half, n, centre, axes, depth=None, period=None):
    """Mean of `value` times path [kpc] in every pixel of an `n x n` map of half width `half`. In a box of
    side `period` every cell counts with its images."""
    if period:
        steps = [(i, j, k) for i in (-1, 0, 1) for j in (-1, 0, 1) for k in ((-1, 0, 1) if depth else (0,))]
        near = lo - np.asarray(centre)
        near -= period * np.floor((near + 0.5 * size[:, None]) / period + 0.5)
        out = np.zeros(n * n)
        for step in steps:
            shift = np.zeros(3)
            shift[list(axes)] = np.array(step) * period
            out += overlap_map(near + shift, size, value, half, n, np.zeros(3), axes, depth)
        return out
    u, v, w = axes
    path = size.copy()
    if depth is not None:
        d0 = lo[:, w] - centre[w]
        path = np.clip(np.minimum(d0 + size, 0.5 * depth) - np.maximum(d0, -0.5 * depth), 0.0, None)
    pix = 2.0 * half / n
    x0, y0 = (lo[:, u] - centre[u] + half) / pix, (lo[:, v] - centre[v] + half) / pix
    wide = size / pix
    keep = (path > 0) & (x0 < n) & (y0 < n) & (x0 + wide > 0) & (y0 + wide > 0)
    out = np.zeros(n * n)
    for s in np.unique(wide[keep]):
        c = keep & (wide == s)
        a, b, q = x0[c], y0[c], (value * path)[c]
        ia, ib = np.floor(a).astype(int), np.floor(b).astype(int)
        for i in range(math.ceil(s) + 1):
            ox = np.clip(np.minimum(a + s, ia + i + 1) - np.maximum(a, ia + i), 0.0, None)
            for j in range(math.ceil(s) + 1):
                oy = np.clip(np.minimum(b + s, ib + j + 1) - np.maximum(b, ib + j), 0.0, None)
                ok = (ox * oy > 0) & (ia + i >= 0) & (ia + i < n) & (ib + j >= 0) & (ib + j < n)
                out += np.bincount((ib + j)[ok] * n + (ia + i)[ok], (q * ox * oy)[ok], n * n)
    return out


def dex(got, want):
    """Largest and median |log10 ratio| over the pixels both fill, and how many only one fills."""
    ok = np.isfinite(got) & (want > 0)
    d = np.abs(got[ok] - np.log10(want[ok]))
    return {"max_dex": float(d.max()), "p99_dex": float(np.percentile(d, 99)), "median_dex": float(np.median(d)),
            "only_one": int((np.isfinite(got) != (want > 0)).sum()), "over_1e-5": int((d > 1e-5).sum()), "pixels": int(ok.sum())}


def camera(incl, azim):
    """The face view turned by `azim` about the line of sight, then tilted by `incl` about its right axis."""
    a, i = math.radians(azim), math.radians(incl)
    right, up = np.array([math.cos(a), math.sin(a), 0.0]), np.array([-math.sin(a), math.cos(a), 0.0])
    los = np.array([0.0, 0.0, 1.0])
    return right, up * math.cos(i) + np.cross(right, up) * math.sin(i), los * math.cos(i) + np.cross(right, los) * math.sin(i)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("kind", choices=("yt", "bundle"))
    ap.add_argument("path", type=Path)
    ap.add_argument("--new", required=True)
    ap.add_argument("--old")
    ap.add_argument("--centre", type=float, nargs=3, help="zoom centre from the box centre [kpc]; default the densest cell")
    ap.add_argument("--rounds", type=int, default=5)
    ap.add_argument("--timing-pix", type=int, nargs="*", default=[512, 2048, 4096])
    ap.add_argument("--dump", type=Path, help="folder for the maps as .npz")
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    ds, opened, period = None, str(a.path), None
    if a.kind == "yt":
        import yt

        yt.set_log_level(40)
        ds = yt.load(str(a.path))
        ad = ds.all_data()
        dle, dw = ds.domain_left_edge.to("kpc").d, ds.domain_width.to("kpc").d
        mid = ds.domain_center.to("kpc").d
        pos = np.stack([ad["index", x].to("kpc").d for x in "xyz"], 1)
        root = float((dw / ds.domain_dimensions)[0])
        size = root / np.rint(root / ad["index", "dx"].to("kpc").d)
        lo = dle + np.rint((pos - dle) / size[:, None] - 0.5) * size[:, None] - mid
        nh = np.maximum(ad["gas", "density"].to("g/cm**3").d * 0.76 / M_P, 1e-12)
        half = 0.5 * float(dw.min())
        ds.add_field(("gas", "nh_map"), function=lambda field, data: data["gas", "density"] * (0.76 / M_P / yt.units.g), units="cm**-3", sampling_type="cell")
        out = {"code": type(ds).__name__, "yt": yt.__version__}
    else:
        copy = Path(tempfile.gettempdir()) / f"{a.path.parent.name}.cgs1"
        info = with_record(a.path, copy, maps=True)
        n, opened = info["cells"], str(copy)
        raw = np.memmap(copy, "<f4", "r", 72, (10, n))
        x, half = np.asarray(raw[:3], float).T, 0.5 * info["box_kpc"]
        m = np.rint(2 * half / np.asarray(raw[9], float))
        size = 2 * half / m
        if info["record"].get("lattice") == "centres_to_faces":
            k = np.rint((x + half) / (2 * half / (m - 1))[:, None])
        else:
            k = np.rint((x + half) / size[:, None] - 0.5)
        lo, nh, mid = k * size[:, None] - half, np.asarray(raw[6], float), np.zeros(3)
        out = {"record": info["record"]}
    out.update(input=opened, cells=len(size), sides_kpc=sorted({float(f"{s:.6g}") for s in size}))
    urls = {"new": a.new, **({"old": a.old} if a.old else {})}
    for name, url in urls.items():
        reply = post(f"{url}/api/simulation/open", {"path": opened if name == "new" else str(a.path)})
    if ds is not None:
        # Maps are centred where the reader puts the file's centre.
        c0 = np.array(reply["meta"]["center_kpc"])
        lo, mid = lo + mid - c0, c0
        period = float(dw[0]) if all(ds.periodicity) and reply["meta"]["periodic"] else None
        out["centre_kpc"] = c0.tolist()

    def render(name, half_kpc, n, centre, view="xy", **more):
        shift = [float(centre[k]) for k in AXES[view]]
        # the third direction of the xz view points along -y
        shift[2] *= -1.0 if view == "xz" else 1.0
        r = post(f"{urls[name]}/api/maps/render", {"field": "nH", "method": "column", "view": view, "n_pix": n, "half_extent_kpc": half_kpc,
                                                   "center_shift_kpc": shift, **more})
        return np.array([np.nan if v is None else v for v in r["values"]], float), r

    peak = lo[nh.argmax()] + 0.5 * size[nh.argmax()]
    zoom = np.array(a.centre) if a.centre else peak
    if period:
        zoom = zoom - period * np.round(zoom / period)
    coarse = float(size.max())
    # the corner of a coarsest cell nearest the centre
    corner = lo[size.argmax()] - coarse * np.round(lo[size.argmax()] / coarse)
    views = [("whole box, pixels are root cells", half, round(2 * half / coarse), corner, "xy", {}),
             ("whole box", half, 256, np.zeros(3), "xy", {}), ("whole box, off the cell edges", half, 333, np.zeros(3), "xy", {}),
             ("zoom", 0.1 * half, 256, zoom, "xy", {}), ("zoom", 0.1 * half, 512, zoom, "yz", {}), ("deep zoom", 0.01 * half, 300, zoom, "xz", {}),
             ("whole box, Exact cubic", half, 256, np.zeros(3), "xy", {"deposition": "exact_cubic"}),
             ("slab through the centre", 0.4 * half, 400, zoom, "xy", {"depth_kpc": 0.13 * half})]
    rows, maps = [], {}
    for label, h, n, c, view, more in views:
        if n < 16:
            continue
        if not period:
            c = np.clip(c, -half + h, half - h)
        want = overlap_map(lo, size, nh, h, n, c, AXES[view], more.get("depth_kpc"), period) * KPC_CM
        row = {"view": label, "axes": view, "half_kpc": h, "pixels": n, "cell_sides_per_pixel": [float(f"{2 * h / n / s:.4g}") for s in (coarse, size.min())]}
        for name in urls:
            got, r = render(name, h, n, c, view, **more)
            row[name] = {"deposition": r["deposition"], "against_sum": dex(got, want)}
            maps[f"{len(rows)}_{name}"] = got.reshape(n, n)
        if ds is not None and "depth_kpc" not in more:
            u, v, w = AXES[view]
            p = ds.proj(("gas", "nh_map"), "xyz"[w])
            # yt's image axes: z -> (x, y), x -> (y, z), y -> (z, x)
            wide = (2 * h, "kpc")
            frb = p.to_frb(wide, (n, n), center=ds.arr(c + mid, "kpc"), height=wide)
            img = frb["gas", "nh_map"].to("cm**-2").d
            img = img.T if view == "xz" else img
            for name in urls:
                row[name]["against_yt"] = dex(maps[f"{len(rows)}_{name}"].ravel(), img.ravel())
            row["sum_against_yt"] = dex(np.log10(want), img.ravel())
            maps[f"{len(rows)}_yt"] = np.log10(img)
        rows.append(row)
        print(json.dumps(row), flush=True)
    out["views"] = rows

    # A map pixel far smaller than any cell against the sightline through its centre.
    rng, worst = np.random.default_rng(20261224), {"grid_cells_exact": 0.0, "grid_cells_tilted": 0.0}
    for k in range(24):
        incl, azim = (0.0, 0.0) if k % 3 == 0 else rng.uniform((5, 0), (85, 360))
        right, up, los = camera(incl, azim)
        p = zoom * 0.5 + rng.uniform(-0.3, 0.3, 3) * half
        # A ray does not take periodic images and a tilted map does: stay inside the box with a depth window.
        length, depth = (0.3 * half, {"depth_kpc": 0.3 * half}) if incl else (4.0 * half, {})
        ray = cast(a.new, (p - 0.5 * length * los, los, length), samples=False)
        r = post(f"{a.new}/api/maps/render", {"field": "nH", "method": "column", "view": "xy", "n_pix": 17, "half_extent_kpc": 17e-6 * float(size.min()),
                                              "center_shift_kpc": [float(p @ right), float(p @ up), float(p @ los)], "inclination_deg": incl, "azimuth_deg": azim, **depth})
        if ray["total_nh_cm2"] > 0 and r["deposition"] in worst and ray["estimator"]["id"] == "grid_cell_intersection":
            worst[r["deposition"]] = max(worst[r["deposition"]], abs(r["values"][8 * 17 + 8] - math.log10(ray["total_nh_cm2"])))
    out["pixel_against_sightline_max_dex"] = worst

    times = {}
    for n in a.timing_pix:
        for kind, more in (("column", {}), ("tilted", {"inclination_deg": 33.0, "azimuth_deg": 20.0})):
            t = {name: [] for name in urls}
            for r in range(a.rounds):
                for name in list(urls) if r % 2 else list(urls)[::-1]:
                    t[name].append(render(name, half, n, np.zeros(3), **more)[1]["elapsed_ms"])
            times[f"{kind} {n}"] = {k: round(statistics.median(v), 1) for k, v in t.items()}
    out["render_ms"] = times
    # yt's own pixels can differ from the sum where cells end exactly on pixel edges: count those apart
    worst_pixel = max(r["new"][k]["max_dex"] for r in rows for k in ("against_sum", "against_yt")
                      if k == "against_sum" or r.get("sum_against_yt", {"max_dex": 1})["max_dex"] < 1e-6)
    out["max_dex"] = worst_pixel
    out["pass"] = worst_pixel < math.log10(1 + 1e-5) and all(r["new"]["against_sum"]["only_one"] == 0 for r in rows) and max(worst.values()) < 1e-5
    if a.dump:
        a.dump.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(a.dump / f"{a.path.parent.name}.npz", **maps)
    a.out.write_text(json.dumps(out, indent=1) + "\n")
    print(json.dumps({k: v for k, v in out.items() if k != "views"}, indent=1))


if __name__ == "__main__":
    main()
