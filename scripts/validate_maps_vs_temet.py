#!/usr/bin/env python3
"""HaloSight 2D maps against temet (PyPI) on identical cells: the side-by-side table of docs/MAPS_API.md.

temet's deposit is called on raw arrays (`temet.util.sphMap.sphMap` and the `binned_statistic_2d` block of
`temet/vis/render.py`, method `histo`), so this checks the deposit, not temet's snapshot loading or its FoF
and subhalo selection. Without temet installed the script says so and exits 0.

  compare   a running server against temet on the cells of one CGS1 bundle (x right, y up, z line of sight)
              validate_maps_vs_temet.py compare --server http://127.0.0.1:8801 --bundle 488530.gas.cgs1 \
                  --object 488530 --out benchmarks/results/maps_vs_temet_tng50_488530.json
            With --object the server maps the hosted cells of that object; without it, the snapshot it loaded
            (start it with CGS_SNAPSHOT=<the same bundle>).
  cellsets  the FoF halo and subhalo cell sets on a real group-ordered snapshot (TNG `snapdir_NNN` with `groups_NNN`
            beside it): the map's mass against the catalogue's, and its pixels against temet's sphMap on the raw file
            rows that temet's `sphMap` and `sphMap_subhalo` read
              validate_maps_vs_temet.py cellsets --server http://127.0.0.1:8801 --snapshot output/snapdir_091 \
                  --subhalos 504,505 --out benchmarks/results/maps_cell_sets_tng50_4.json
  fixture   temet grids on the 2016-cell cloud of crates/cgs-core/tests/fixtures/temet_sphmap_2016.json, written
            to temet_maps_parity_2016.json beside it (read by the Rust tests `temet_parity_tests`; no server)

temet venv: python -m venv venv && venv/bin/pip install temet
"""

import argparse
import importlib.metadata
import json
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cold_phase_by_suite import server_temp  # noqa: E402
from validate_hires_maps import KPC_TO_CM, VOLC, Bundle, Srv  # noqa: E402

# A large finite box, never 0: with boxSizeSim=0 temet truncates negative pixel coordinates toward zero and
# folds the strip just outside the low-x and low-y edges into the first row and column.
BOX = 1.0e5
UNIT_MASS_MSUN = 1.989e43 / 1.988409870698051e33  # TNG code mass unit [g] over the server's solar mass [g]
FIXTURE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "crates", "cgs-core", "tests", "fixtures")


def temet_sph(pos, hsml, mass, quant, cen, width, depth, n, **kw):
    """(mass per area [iy, ix], mass-weighted quantity [iy, ix]) from temet's sphMap."""
    from temet.util.sphMap import sphMap

    f4 = lambda a: np.ascontiguousarray(a, dtype="f4")  # noqa: E731
    # colDens=False: with multi=True temet divides only the mass grid by the pixel area
    gd, gq = sphMap(
        pos=f4(pos), hsml=f4(hsml), mass=f4(mass), quant=None if quant is None else f4(quant), axes=[0, 1],
        ndims=3, boxSizeSim=[BOX, BOX, BOX], boxSizeImg=[width, width, depth], boxCen=list(cen), nPixels=[n, n],
        colDens=False, multi=True, **kw,
    )  # fmt: skip
    gd, gq = np.asarray(gd, "f8"), np.asarray(gq, "f8")
    out = np.full(gd.shape, np.nan)
    np.divide(gq, gd, out=out, where=gd > 0)
    return gd / (width / n) ** 2, out


def temet_histo(pos, mass, quant, cen, width, depth, n, stat="mean"):
    """temet `histo` (render.py): a cell counts in the pixel holding its centre when |z| <= depth/2.

    Returns (mass per area, quantity): the mass-weighted mean, or with stat `max` / `min` the extreme value.
    """
    from scipy.stats import binned_statistic_2d

    p = pos - np.asarray(cen)[None, :]
    w = np.abs(p[:, 2]) <= 0.5 * depth
    rng = [[-width / 2, width / 2]] * 2
    b = lambda v, s: binned_statistic_2d(p[w, 0], p[w, 1], v, s, bins=[n, n], range=rng)[0].T  # noqa: E731
    gd = b(mass[w], "sum")
    out = np.full(gd.shape, np.nan)
    if quant is not None and stat == "mean":
        np.divide(b(mass[w] * quant[w], "sum"), gd, out=out, where=gd > 0)
    elif quant is not None:
        out = b(quant[w], stat)
    return gd / (width / n) ** 2, out


def diff_stats(a, b):
    """HaloSight minus temet over the pixels both fill (dex for log maps)."""
    fa, fb = np.isfinite(a), np.isfinite(b)
    d = (a - b)[fa & fb]
    r = dict(both=int((fa & fb).sum()), only_halosight=int((fa & ~fb).sum()), only_temet=int((~fa & fb).sum()))
    if d.size:
        ad = np.abs(d)
        r.update(median=float(np.median(d)), abs_median=float(np.median(ad)), abs_p95=float(np.percentile(ad, 95)),
                 abs_p99=float(np.percentile(ad, 99)), abs_max=float(ad.max()),
                 over_1e_4=int((ad > 1e-4).sum()))  # fmt: skip
    return r


def log10(a):
    with np.errstate(all="ignore"):
        return np.where(np.isfinite(a) & (a > 0), np.log10(a), np.nan)


def compare(args):
    srv, B = Srv(args.server), Bundle(args.bundle)
    W, D, N = args.width, args.depth, args.npix
    cen = [0.0, 0.0, 0.0]  # bundle positions are relative to the halo centre
    pos, mass, T, H = B.pos, B.m, server_temp(args.bundle, args.object), B.h
    extra = dict(source="hosted_cells", object_id=args.object) if args.object else {}
    nhk = VOLC * KPC_TO_CM  # Msun kpc^-2 -> cm^-2 of hydrogen at a mass fraction of 0.76
    mass_h = B.nh * B.vol / VOLC  # the cells' own hydrogen, in units of 0.76 of their mass
    cgs = 1.988409870698051e33 / 3.085677581491367e21**2  # Msun kpc^-2 -> g cm^-2
    res = dict(server=args.server, bundle=os.path.basename(args.bundle), cells=int(B.n), fov_kpc=W, depth_kpc=D,
               n_pix=N, object_id=args.object, cases=[])  # fmt: skip
    res["temet"] = importlib.metadata.version("temet")
    st, health, _ = srv.call("GET", "/api/health")
    res["halosight"] = health.get("version") if isinstance(health, dict) else None

    def run(name, field, method, ref, log=True, depth=D, note="", **kw):
        body = dict(field=field, method=method, n_pix=N, half_extent_kpc=W / 2, right=[1, 0, 0], up=[0, 1, 0],
                    los=[0, 0, 1], **extra, **kw)  # fmt: skip
        if depth is not None:
            body["depth_kpc"] = depth
        r = srv.map(body)
        row = dict(case=name, request={k: v for k, v in body.items() if k not in extra}, note=note)
        if r["status"] != 200:
            row.update(status=r["status"], error=json.dumps(r.get("err"))[:300])
        else:
            t0 = time.time()
            b = ref()
            row.update(diff_stats(r["vals"].astype("f8"), log10(b) if log else b), unit=r["map"].get("unit"),
                       halosight_s=round(r["wall_s"], 3), temet_s=round(time.time() - t0, 3))  # fmt: skip
            if "^-2" in (row["unit"] or ""):
                row["total_ratio"] = float(np.nansum(10 ** r["vals"].astype("f8")) / np.nansum(b))
        res["cases"].append(row)
        print(json.dumps(row), flush=True)
        with open(args.out, "w") as f:
            json.dump(res, f, indent=1)
            f.write("\n")

    col = lambda fac, k=None, d=D: lambda: (  # noqa: E731
        temet_sph(pos, H * fac, mass if k else mass_h, None, cen, W, d, N)[0] * (k or nhk)
    )
    wq = lambda q, fac, **kw: lambda: temet_sph(pos, H * fac, mass, q, cen, W, D, N, **kw)[1]  # noqa: E731
    hist = lambda q, d, stat="mean", i=1: lambda: temet_histo(pos, mass, q, cen, W, d, N, stat)[i]  # noqa: E731
    hcol = lambda d: lambda: temet_histo(pos, mass_h, None, cen, W, d, N)[0] * nhk  # noqa: E731
    all_los = 1.0e4

    run("column N_H, same support", "nH", "column", col(1.0), note="headline: both tools on the stored support")
    run("column N_H, temet preset", "nH", "column", col(1.25), hsml_fac=1.25, note="hsml_fac 1.25 on both")
    run("column N_H, each at its default", "nH", "column", col(1.25), note="HaloSight 1.0 against temet 1.25")
    run("column N_H, exact cubic", "nH", "column", col(1.25), hsml_fac=1.25, deposition="exact_cubic")
    run("gas surface density [Msun kpc^-2]", "sigma_gas", "column", col(1.0, 1.0))
    run("gas surface density [g cm^-2]", "sigma_gas_cgs", "column", col(1.0, cgs))
    run("rho with method column", "rho", "column", col(1.0, 1.0), note="the request of the audit; 400 before")
    run("weighted T, same support", "T", "weighted", wq(T, 1.0), weight="mass")
    run("weighted T, temet preset", "T", "weighted", wq(T, 1.25), weight="mass", hsml_fac=1.25)
    run("histo N_H, whole line of sight", "nH", "histo", hcol(all_los), depth=None)
    run("histo N_H, depth cut", "nH", "histo", hcol(D), note="259 extra pixels and +0.87 percent before")
    run("histo T, depth cut", "T", "histo", hist(T, D), weight="mass")
    run("histo maximum T, depth cut", "T", "histo_maxip", hist(T, D, "max"))
    run("histo minimum T, depth cut", "T", "histo_minip", hist(T, D, "min"))
    run("maximum T", "T", "maxip", wq(T, 1.25, maxIntProj=True), hsml_fac=1.25,
        note="different definition: true extremum against the cell with the largest kernel x mass x value")  # fmt: skip
    run("minimum T", "T", "minip", wq(T, 1.25, minIntProj=True), hsml_fac=1.25, note="different definition")
    run("maximum T, temet rule", "T", "maxip_temet", wq(T, 1.25, maxIntProj=True), hsml_fac=1.25)
    run("minimum T, temet rule", "T", "minip_temet", wq(T, 1.25, minIntProj=True), hsml_fac=1.25)
    run("weighted v_z [km/s]", "vz", "weighted", wq(B.vz, 1.25), log=False, weight="mass", hsml_fac=1.25)
    print("wrote", args.out)


def _numbered(folder, prefix):
    import glob

    fs = glob.glob(os.path.join(folder, prefix + "*.hdf5"))
    return sorted(fs, key=lambda f: int(f.split(".")[-2]) if f.split(".")[-2].isdigit() else 0)


def cellsets(args):
    import h5py

    srv = Srv(args.server)
    snaps = _numbered(args.snapshot, "snap")
    nnn = os.path.basename(os.path.normpath(args.snapshot)).split("_")[-1]
    groups = _numbered(os.path.join(os.path.dirname(os.path.normpath(args.snapshot)), f"groups_{nnn}"), "fof_subhalo_tab")
    cat = {}
    for f in groups:
        with h5py.File(f) as h:
            for g, keys in (("Group", ("GroupLenType", "GroupMassType")),
                            ("Subhalo", ("SubhaloLenType", "SubhaloMassType", "SubhaloGrNr", "SubhaloPos"))):  # fmt: skip
                for k in keys:
                    if g in h and k in h[g]:
                        cat.setdefault(k, []).append(h[g][k][()])
    cat = {k: np.concatenate(v) for k, v in cat.items()}
    with h5py.File(snaps[0]) as h:
        hd = dict(h["Header"].attrs)
        first = np.cumsum([0] + [int(h5py.File(f)["PartType0/Masses"].shape[0]) for f in snaps])
    hh, a, box = float(hd["HubbleParam"]), 1.0 / (1.0 + float(hd["Redshift"])), float(hd["BoxSize"])
    glen, slen = cat["GroupLenType"][:, 0].astype(int), cat["SubhaloLenType"][:, 0].astype(int)

    def rows(key, r0, n):
        out = []
        for k, f in enumerate(snaps):
            lo, hi = max(r0, first[k]), min(r0 + n, first[k + 1])
            if lo < hi:
                with h5py.File(f) as h:
                    out.append(h["PartType0"][key][lo - first[k] : hi - first[k]])
        return np.concatenate(out)

    res = dict(snapshot=f"{args.name} snapshot {nnn}", temet=importlib.metadata.version("temet"), fov_kpc=args.width,
               n_pix=args.npix, cases=[])  # fmt: skip
    W, N = args.width, args.npix
    for s in (int(v) for v in args.subhalos.split(",")):
        g = int(cat["SubhaloGrNr"][s])
        cen = cat["SubhaloPos"][s].astype("f8")
        st, op, _ = srv.call("POST", "/api/simulation/open", dict(
            path=os.path.abspath(args.snapshot), center_kpc=[float(v) for v in cen * a / hh], radius_kpc=args.radius))  # fmt: skip
        assert st == 200, op
        R = np.array(op["meta"]["file_to_local_basis"])
        g0 = int(glen[:g].sum())
        s0 = g0 + int(slen[np.searchsorted(cat["SubhaloGrNr"], g) : s].sum())
        for name, r0, n, mcat, hid in (("fof", g0, int(glen[g]), cat["GroupMassType"][g, 0], g),
                                       ("subhalo", s0, int(slen[s]), cat["SubhaloMassType"][s, 0], s)):  # fmt: skip
            d = rows("Coordinates", r0, n).astype("f8") - cen
            pos = (d - box * np.round(d / box)) * a / hh @ R.T
            m = rows("Masses", r0, n).astype("f8") * UNIT_MASS_MSUN / hh
            rho = rows("Density", r0, n).astype("f8") * UNIT_MASS_MSUN / hh / (a / hh) ** 3
            H = 2.0 * np.cbrt(3.0 / (4.0 * np.pi) * m / rho)
            view = dict(right=[1, 0, 0], up=[0, 1, 0], los=[0, 0, 1], n_pix=N, field="sigma_gas", cell_set=name)
            whole = srv.map(dict(view, method="histo", half_extent_kpc=1.5 * args.radius))
            assert whole["status"] == 200, whole
            mmap = float(np.nansum(10 ** whole["vals"].astype("f8")) * whole["map"]["pixel_scale_kpc"] ** 2)
            zoom = srv.map(dict(view, method="column", half_extent_kpc=W / 2, hsml_fac=1.25))
            ref = temet_sph(pos, 1.25 * H, m, None, [0.0] * 3, W, BOX, N)[0]
            row = dict(case=f"{name} of subhalo {s}", halo_id=hid, label=whole["map"]["cell_set_label"],
                       cells_catalogue=n, cells_mapped=int(whole["map"]["cells_used"]),
                       mass_over_file=mmap / m.sum(), mass_over_catalogue=mmap / (float(mcat) * UNIT_MASS_MSUN / hh))  # fmt: skip
            row["sphMap"] = diff_stats(zoom["vals"].astype("f8"), log10(np.where(ref > 0, ref, np.nan)))
            res["cases"].append(row)
            print(json.dumps(row), flush=True)
            with open(args.out, "w") as f:
                json.dump(res, f, indent=1)
                f.write("\n")
    print("wrote", args.out)


def fixture(args):
    src = json.load(open(os.path.join(FIXTURE_DIR, "temet_sphmap_2016.json")))
    n, half = int(src["n"]), float(src["half_kpc"])
    # float32 first, as the snapshot stores them
    pos = np.array(src["pos"], "f4").astype("f8").reshape(-1, 3)
    mass, T, hsml = (np.array(src[k], "f4").astype("f8") for k in ("mass", "T", "hsml"))
    # support as the Rust test builds it: n_H = 1e-3 cm^-3 in every cell, H = max(2 r_cell, hsml)
    H = np.maximum(2.0 * np.cbrt(mass / 1e-3 * VOLC * 3.0 / (4.0 * np.pi)), hsml)
    W, D, cen, all_los = 2 * half, float(args.depth), [0.0, 0.0, 0.0], 1.0e4
    grid = lambda a: [None if not np.isfinite(v) else float(f"{v:.7g}") for v in np.asarray(a).ravel()]  # noqa: E731
    out = dict(
        n=n, half_kpc=half, depth_kpc=D, cells="temet_sphmap_2016.json", temet=importlib.metadata.version("temet"),
        rule="scripts/validate_maps_vs_temet.py fixture: sphMap(axes=[0,1], ndims=3, colDens=False, multi=True, "
        "boxSizeSim=1e5) with hsml = max(2 r_cell, hsml) and histo = binned_statistic_2d on centres with "
        "|z| <= depth/2; grids row-major [iy][ix], null where empty; sigma in Msun kpc^-2",
        sigma=grid(temet_sph(pos, H, mass, None, cen, W, all_los, n)[0]),
        sigma_hsml_fac_1p25=grid(temet_sph(pos, 1.25 * H, mass, None, cen, W, all_los, n)[0]),
        weighted_T=grid(temet_sph(pos, H, mass, T, cen, W, all_los, n)[1]),
        max_T=grid(temet_sph(pos, H, mass, T, cen, W, all_los, n, maxIntProj=True)[1]),
        min_T=grid(temet_sph(pos, H, mass, T, cen, W, all_los, n, minIntProj=True)[1]),
        # 16 pixels at half the support: some cells are narrower than a pixel and get kernel weight 1
        max_T_16_hsml_fac_0p5=grid(temet_sph(pos, 0.5 * H, mass, T, cen, W, all_los, 16, maxIntProj=True)[1]),
        # a 1 kpc view with supports of 4000 pixels: temet stops every one at 500, which decides the cell that wins
        max_T_16_width_1_hsml_fac_20=grid(temet_sph(pos, 20.0 * H, mass, T, cen, 1.0, all_los, 16, maxIntProj=True)[1]),
        histo_sigma_depth=grid(np.where((s := temet_histo(pos, mass, None, cen, W, D, n)[0]) > 0, s, np.nan)),
        histo_T_depth=grid(temet_histo(pos, mass, T, cen, W, D, n)[1]),
        histo_max_T_depth=grid(temet_histo(pos, mass, T, cen, W, D, n, "max")[1]),
        histo_min_T_depth=grid(temet_histo(pos, mass, T, cen, W, D, n, "min")[1]),
    )  # fmt: skip
    path = args.out or os.path.join(FIXTURE_DIR, "temet_maps_parity_2016.json")
    with open(path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
        f.write("\n")
    print("wrote", path)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("compare")
    c.add_argument("--server", required=True)
    c.add_argument("--bundle", required=True, help="CGS1 gas bundle holding the cells the server maps")
    c.add_argument("--object", help="hosted object id; omit to map the snapshot the server loaded")
    c.add_argument("--out", required=True)
    c.add_argument("--width", type=float, default=200.0, help="field of view [kpc]")
    c.add_argument("--depth", type=float, default=200.0, help="line-of-sight depth [kpc]")
    c.add_argument("--npix", type=int, default=256)
    g = sub.add_parser("cellsets")
    g.add_argument("--server", required=True)
    g.add_argument("--snapshot", required=True, help="snapdir_NNN with groups_NNN beside it")
    g.add_argument("--name", default="TNG50-4")
    g.add_argument("--subhalos", required=True, help="comma-separated subhalo ids")
    g.add_argument("--radius", type=float, default=4000.0, help="crop radius around the subhalo [kpc]")
    g.add_argument("--width", type=float, default=400.0, help="field of view of the pixel comparison [kpc]")
    g.add_argument("--npix", type=int, default=256)
    g.add_argument("--out", required=True)
    f = sub.add_parser("fixture")
    f.add_argument("--depth", type=float, default=30.0)
    f.add_argument("--out")
    args = ap.parse_args(argv)
    try:
        import scipy.stats  # noqa: F401
        import temet.util.sphMap  # noqa: F401
    except ImportError as e:
        print(f"validate_maps_vs_temet: temet is not installed ({e}); nothing compared")
        return 0
    {"compare": compare, "cellsets": cellsets, "fixture": fixture}[args.cmd](args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
