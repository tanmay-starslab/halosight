#!/usr/bin/env python3
"""Measure the sightline estimators of HaloSight on real particle data (docs/SIGHTLINE_ESTIMATORS.md).

Every number comes from a running cgs-server and from an independent numpy sum over the same particles
(no HaloSight code in it), or from yt. Subcommands, each writing one JSON file:

  hosted   25 rays per hosted FIRE-2 / STARFORGE bundle: columns against the numpy kernel integral,
           the Shepard-normalised estimator, equivalent widths with both estimators
  volume   hosted FIRE-2 and SIMBA galaxies, whose support radius follows from the cell volume
  suites   the same for any hosted suite with its own kernel, 25 random directions per object
  sizes    whether the stored size of those bundles really is volume-equivalent, every hosted object
  yt       rays through public yt sample snapshots against yt's SPH ray, particle by particle
  map      a small map pixel against the ray through its centre
  mesh     moving-mesh and grid snapshots: this server against a server built before the change, at 5 km/s
  density  which kernel and neighbour number reproduce the stored densities, by object id or snapshot file
  radius   (4 pi / 3) H^3 rho / m in raw GIZMO snapshots, the relation behind `from_volume`

`tables` takes no server: it writes the equivalent-width tables of docs/SIGHTLINE_ESTIMATORS.md from the
JSON files of `hosted`, `volume` and `suites` given to it.

Equivalent widths cover -600 to 600 km/s. H I through a disc patch absorbs all of that window, so its width there
is a lower limit; use the galaxies of `volume` for H I.
The turbulent broadening is sent explicitly and written to the JSON, so a change of its default does not move the widths.
"""

from __future__ import annotations

import argparse
import json
import re
import struct
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np

KPC, MSUN, M_P = 3.0856775814913673e21, 1.988409870698051e33, 1.67262192369e-24
IONS = {"HI": 0, "CIV": None, "OVI": None}
B_TURB = 0.0  # the default, DEFAULT_B_TURB_KMS in crates/cgs-core/src/voigt.rs
SYNTHESIS = {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 1201, "b_turb_kms": B_TURB, "resolving_power": 20000.0,
             "snr": 30.0, "noise_seed": 1, "run_voigt_fit": False}


def post(url: str, body: dict, timeout: float = 900.0) -> dict:
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{url}: HTTP {e.code}: {e.read()[:400]!r}") from e


# ---------------------------------------------------------------- independent kernel integral
def cubic(q):
    return 8 / np.pi * np.where(q < 0.5, 1 - 6 * q**2 + 6 * q**3, 2 * np.clip(1 - q, 0, None) ** 3)


def _p(q, edge, n):
    return np.clip(edge - q, 0, None) ** n


KERNELS = {
    "cubic_spline": lambda q: 16 / np.pi * (_p(q, 1, 3) - 4 * _p(q, 0.5, 3)),
    "quartic_spline": lambda q: 15625 / (512 * np.pi) * (_p(q, 1, 4) - 5 * _p(q, 0.6, 4) + 10 * _p(q, 0.2, 4)),
    "quintic_spline": lambda q: 2187 / (40 * np.pi) * (_p(q, 1, 5) - 6 * _p(q, 2 / 3, 5) + 15 * _p(q, 1 / 3, 5)),
    "wendland_c2": lambda q: 21 / (2 * np.pi) * _p(q, 1, 4) * (1 + 4 * q),
    "wendland_c4": lambda q: 495 / (32 * np.pi) * _p(q, 1, 6) * (1 + 6 * q + 35 / 3 * q**2),
    "wendland_c6": lambda q: 1365 / (64 * np.pi) * _p(q, 1, 8) * (1 + 8 * q + 25 * q**2 + 32 * q**3),
}


def column_table(w=cubic, n=4001):
    """F(b): integral of the unit-support 3-D kernel along a chord at impact parameter b."""
    b = np.linspace(0, 1, n)
    x, gw = np.polynomial.legendre.leggauss(64)
    f = np.zeros(n)
    for i, bi in enumerate(b[:-1]):
        zmax = np.sqrt(1 - bi**2)
        knot = np.sqrt(max(0.25 - bi**2, 0.0))
        for lo, hi in ((0.0, knot), (knot, zmax)):
            z = 0.5 * (hi - lo) * x + 0.5 * (hi + lo)
            f[i] += (hi - lo) * np.sum(gw * w(np.sqrt(bi**2 + z**2)))
    return b, f


TAB = column_table()


def crossing(pos, h, o, d):
    """Particles whose kernel the infinite line crosses: index, position along it, impact parameter / H."""
    r = pos - o
    s = r @ d
    b = np.sqrt(np.maximum((r * r).sum(1) - s**2, 0.0))
    i = np.flatnonzero(b < h)
    return i, s[i], b[i] / h[i]


def kernel_column(pos, h, mass_h_g, o, d, length=np.inf, w3=cubic, tab=TAB):
    """Column from `o` to `o + length d`; kernels cut by an end are integrated step by step."""
    i, s, q = crossing(pos, h, o, d)
    f = np.interp(q, *tab)
    half = h[i] * np.sqrt(1 - q**2)
    for j in np.flatnonzero((s - half < 0) | (s + half > length)):
        z = np.linspace(max(-s[j], -half[j]), min(length - s[j], half[j]), 4001) / h[i[j]]
        w = w3(np.sqrt(q[j] ** 2 + z**2))
        f[j] = max(np.sum(0.5 * (w[1:] + w[:-1]) * np.diff(z)), 0.0) if z[-1] > z[0] else 0.0
    return float(np.sum(mass_h_g[i] * f / (h[i] * KPC) ** 2) / M_P)


def shepard_column(pos, h, vol, nh, o, d, length, n=6000):
    """Column with the kernel weights divided by their sum at every point of the ray."""
    i, s, q = crossing(pos, h, o, d)
    if i.size == 0:
        return 0.0
    half = h[i] * np.sqrt(1 - q**2)
    t = np.linspace(max((s - half).min(), 0.0), min((s + half).max(), length), n)
    num, den = np.zeros(n), np.zeros(n)
    for j, sj, qj in zip(i, s, q):
        w = vol[j] / h[j] ** 3 * cubic(np.sqrt(qj**2 + ((t - sj) / h[j]) ** 2))
        num += nh[j] * w
        den += w
    mean = np.divide(num, den, out=np.zeros(n), where=den > 0)
    return float(np.sum(0.5 * (mean[1:] + mean[:-1]) * np.diff(t)) * KPC)


# ---------------------------------------------------------------- hosted bundles
def read_bundle(folder: Path):
    man = json.loads((folder / "manifest.json").read_text())
    head = struct.Struct("<4sIQddddddII")
    path = folder / "gas.cgs1"
    n = head.unpack(path.read_bytes()[: head.size])[2]
    c = np.memmap(path, "<f4", "r", head.size, (12, n))
    col = {k: np.asarray(c[i], float) for i, k in enumerate("x y z vx vy vz nh temp met h mass xhi".split())}
    return man, col


def stats(ratio):
    r = np.asarray([v for v in ratio if np.isfinite(v)])
    return {"n": int(r.size), "median": float(np.median(r)), "p16": float(np.percentile(r, 16)),
            "p84": float(np.percentile(r, 84)), "min": float(r.min()), "max": float(r.max())}


def ew(reply, ion):
    sp = next(s for s in reply["spectra"] if str(s.get("ion", "")).upper().replace(" ", "").startswith(ion))
    return float(sp["kinematics"]["ew_ma"])


def column(reply, name):
    sp = next(s for s in reply["spectra"] if str(s.get("ion", "")).upper().startswith(name))
    return float(sp["log10_n_cm2"])


def ew_change(rows):
    out = {"b_turb_kms": B_TURB}
    for k in IONS:
        old, new = (np.array([r[f][k] for r in rows]) for f in ("ew_ma_nearest", "ew_ma_kernel"))
        use = old > 1.0
        out[f"ew_{k}"] = {"rays_above_1mA": int(use.sum()), "median_before_ma": float(np.median(old)), "median_after_ma": float(np.median(new)),
                          **({"after_over_before": stats(new[use] / old[use])} if use.any() else {})}
    return out


def hosted(a):
    out = {}
    for folder in a.bundles:
        folder = Path(folder)
        man, c = read_bundle(folder)
        pos = np.stack([c["x"], c["y"], c["z"]], 1)
        # The hydrogen fraction is not in the bundle; the manifest has the mass-weighted mean.
        x_h = man["physics_and_units"]["hydrogen_mass_fraction_mass_weighted"]
        mass_h = c["mass"] * MSUN * x_h
        vol = mass_h / (c["nh"] * M_P) / KPC**3
        half = float(man["galaxy_compat"]["R200c_kpc"])  # half side of the patch
        rows = []
        for y in np.linspace(-0.4, 0.4, 5) * half:
            for z in np.linspace(-0.4, 0.4, 5) * half:
                # From face to face of the patch: outside it the nearest cell still owns the ray.
                o, d, length = np.array([-half, y, z]), np.array([1.0, 0.0, 0.0]), 2.0 * half
                body = {"object_id": f"ism-{folder.name}", "scale": "ISM", "include_samples": False,
                        "ray": {"origin_kpc": o.tolist(), "direction": d.tolist(), "length_kpc": length},
                        "synthesis": SYNTHESIS}
                new = post(f"{a.server}/api/hosted/raycast", body)
                old = post(f"{a.server}/api/hosted/raycast", body | {"estimator": "nearest_cell"})
                assert new["estimator"]["id"] == "kernel_integral" and old["estimator"]["id"] == "nearest_cell"
                rows.append({
                    "y_kpc": y, "z_kpc": z, "N_H_kernel": new["total_nh_cm2"], "N_H_nearest": old["total_nh_cm2"],
                    "N_H_numpy": kernel_column(pos, c["h"], mass_h, o, d, length),
                    "N_H_shepard": shepard_column(pos, c["h"], vol, c["nh"], o, d, length),
                    "ew_ma_kernel": {k: ew(new, k) for k in IONS}, "ew_ma_nearest": {k: ew(old, k) for k in IONS},
                    "particles": new["num_cells_intersected"], "cells": old["num_cells_intersected"],
                    "raycast_ms_kernel": new["raycast_ms"], "raycast_ms_nearest": old["raycast_ms"]})
        col = lambda k: np.array([r[k] for r in rows])  # noqa: E731
        rec = {"particles": len(pos), "record": new["estimator"]["gas_kernel"], "rays": rows,
               "kernel_over_numpy": stats(col("N_H_kernel") / col("N_H_numpy")),
               "nearest_over_numpy": stats(col("N_H_nearest") / col("N_H_numpy")),
               "shepard_over_numpy": stats(col("N_H_shepard") / col("N_H_numpy")),
               "sum_nearest_over_sum_numpy": float(col("N_H_nearest").sum() / col("N_H_numpy").sum()),
               "sum_shepard_over_sum_numpy": float(col("N_H_shepard").sum() / col("N_H_numpy").sum())}
        rec |= ew_change(rows)
        out[folder.name] = rec
        print(folder.name, {k: rec[k]["median"] for k in ("kernel_over_numpy", "nearest_over_numpy", "shepard_over_numpy")}, flush=True)
    return out


def sizes(a):
    """(4 pi / 3)(hsml / 2)^3 n_H m_p / (X_H m) of every hosted object with a `from_volume` record, on about 24,000 cells
    each (range reads, slow on purpose: the host limits the request rate). It is 1 where hsml is the volume-equivalent size."""
    repo = Path(__file__).resolve().parents[1]
    records = {(d["scale"], d["suite"]): d.get("gas_kernel") or {} for d in json.loads((repo / "data/dataset_registry.json").read_text())["datasets"]}
    head = struct.Struct("<4sIQddddddII")

    def rng(url, lo, hi):
        return np.frombuffer(urllib.request.urlopen(urllib.request.Request(url, headers={"Range": f"bytes={lo}-{hi - 1}"}), timeout=90).read(), np.uint8)

    def bundle(base):
        url = base + "/gas.cgs1"
        h = head.unpack(rng(url, 0, head.size).tobytes())
        n, flags = h[2], h[-1]
        n_opt = 3 * (flags & 1) + (flags >> 1 & 1) + (flags >> 2 & 1) + (flags >> 3 & 1)
        k = min(4000, n)
        at = [int(f * (n - k)) for f in np.linspace(0, 1, 6)]

        def col(c):
            return np.concatenate([rng(url, head.size + 4 * (c * n + i), head.size + 4 * (c * n + i + k)).view("<f4").astype(float) for i in at])

        return "bundle", col(9), col(6), col(10), col(12 + n_opt + 7) if flags >> 7 & 1 else 0.76

    def pack(base):
        meta = json.loads(urllib.request.urlopen(base + "/gas.cgsb.json", timeout=60).read())
        cols, n, size = meta["columns"], meta["n_cells"], meta["record_bytes"]
        k = min(4000, n)
        rows = [rng(base + "/gas.cgsb", i * size, (i + k) * size).view("<f4").reshape(-1, len(cols)) for i in (int(f * (n - k)) for f in np.linspace(0, 1, 6))]
        c = dict(zip(cols, np.concatenate(rows).astype(float).T))
        return "pack", c["hsml"], c["nh"], c["mass"], c.get("h", 0.76)

    out = {}
    for o in json.loads((repo / "ui/src/data/catalog_901.json").read_text()):
        if records.get((o["scale"], o["suite"]), {}).get("radius") != "from_volume":
            continue
        bases = [(o.get(k) or "").rstrip("/") for k in ("cellsUrl", "baseUrl")] + [f"https://huggingface.co/datasets/tanmay-starslab/icm-cells-0/resolve/main/{o['rawId']}"]
        for base in (b for b in bases if b.startswith("http")):
            for read in (bundle, pack):
                time.sleep(1)
                try:
                    kind, hsml, nh, mass, x_h = read(base)
                except (urllib.error.HTTPError, KeyError, struct.error):
                    continue
                q = np.percentile(4 / 3 * np.pi * (hsml / 2 * KPC) ** 3 * nh * M_P / (x_h * mass * MSUN), [0, 50, 100])
                out[o["id"]] = {"suite": o["suite"], "file": kind, "min_median_max": [round(float(v), 6) for v in q]}
                break
            if o["id"] in out:
                break
        out.setdefault(o["id"], {"suite": o["suite"], "file": None})
        print(o["id"], out[o["id"]], flush=True)
    return out


def map_minus_ray(a, oid, base_url, samples, y, z):
    """Column of a small map pixel minus the ray through it [dex]: with the map's default support radius, and with two cell radii."""
    ray = np.log10(sum(s["nh_cm3"] * s["dl_kpc"] for s in samples) * KPC)
    body = {"source": "hosted_cells", "object_id": oid, "base_url": base_url, "field": "nH", "method": "column",
            "n_pix": 65, "half_extent_kpc": 65 * 0.01 / 2, "view": "yz", "center_shift_kpc": [y, z]}
    out = {}
    for name, preset in (("map_default_minus_ray", None), ("map_two_cell_radii_minus_ray", "halosight")):
        m = post(f"{a.server}/api/maps/render", body | {"smoothing_preset": preset})
        out[name] = float(m["values"][65 * 32 + 32] - ray)
    return out


def mapchange(a):
    """Default maps of a server (--server) against one built before a change (--before): every pixel, and the total."""
    repo = Path(__file__).resolve().parents[1]
    catalog = {o["id"]: o for o in json.loads((repo / "ui/src/data/catalog_901.json").read_text())}
    out = {}
    for what in a.paths:
        if what in catalog:
            where = {"source": "hosted_cells", "object_id": what, "base_url": catalog[what]["baseUrl"]}
            ray = {"origin_kpc": [-1.0, 0.0, 0.0], "direction": [1.0, 0.0, 0.0], "length_kpc": 2.0}
            for server in (a.server, a.before):  # a ray downloads the bundle; the map then renders at once
                body = {"object_id": what, "scale": catalog[what]["scale"], "suite": catalog[what]["suite"], "base_url": catalog[what]["baseUrl"], "ray": ray, "synthesis": SYNTHESIS}
                post(f"{server}/api/hosted/raycast", body)
        else:
            where = {}
            for server in (a.server, a.before):
                post(f"{server}/api/simulation/open", {"path": what})
        row = {}
        for field, method in (("nH", "column"), ("HI", "column"), ("sigma_gas", "column"), ("T", "weighted")):
            body = where | {"field": field, "method": method, "n_pix": 256, "view": "xy", "width_rvir": 2.0}
            new, old = (post(f"{server}/api/maps/render", body) for server in (a.server, a.before))
            n, o = (np.array([np.nan if v is None else v for v in m["values"]], float) for m in (new, old))
            both = np.isfinite(n) & np.isfinite(o)
            d = np.abs(n - o)[both]
            row[f"{field} {method}"] = {
                "smoothing": [old.get("smoothing_preset"), new.get("smoothing_preset")],
                "abs_change_dex": dict(zip(("median", "p84", "p99", "max"), np.percentile(d, [50, 84, 99, 100]).round(4).tolist())) if d.size else None,
                "pixels_filled": [int(np.isfinite(o).sum()), int(np.isfinite(n).sum())],
                "total_ratio": float(np.nansum(10**n) / np.nansum(10**o)) if method == "column" else None,
            }
        out[Path(what).name] = row
        print(Path(what).name, json.dumps(row), flush=True)
    return out


def volume(a):
    """Hosted bundles that store a volume-equivalent size: H and V rebuilt here from the registry record."""
    repo = Path(__file__).resolve().parents[1]
    records = {(d["scale"], d["suite"]): d.get("gas_kernel") for d in json.loads((repo / "data/dataset_registry.json").read_text())["datasets"]}
    catalog = {o["id"]: o for o in json.loads((repo / "ui/src/data/catalog_901.json").read_text())}
    head = struct.Struct("<4sIQddddddII")
    out = {}
    for oid in a.paths:
        o_ = catalog[oid]
        raw = urllib.request.urlopen(o_["baseUrl"].rstrip("/") + "/gas.cgs1", timeout=600).read()
        n = head.unpack_from(raw)[2]
        c = np.frombuffer(raw, "<f4", 12 * n, head.size).reshape(12, n).astype(float)
        rec = records[(o_["scale"], o_["suite"])]
        h = 0.5 * c[9] * rec["neighbour_number"] ** (1 / 3)
        mass_h = c[6] * M_P * 4 / 3 * np.pi * (0.5 * c[9] * KPC) ** 3
        flags = head.unpack_from(raw)[-1]
        n_opt = 3 * (flags & 1) + (flags >> 1 & 1) + (flags >> 2 & 1) + (flags >> 3 & 1)  # B, n_e, SFR, dust
        x_h = np.frombuffer(raw, "<f4", n, head.size + 4 * n * (12 + n_opt + 7)).astype(float) if flags >> 7 & 1 else np.full(n, 0.76)
        volume_ratio = 4 / 3 * np.pi * (0.5 * c[9] * KPC) ** 3 * c[6] * M_P / (x_h * c[10] * MSUN)
        pos, rows = c[:3].T, []
        r50 = float(np.median(np.linalg.norm(pos, axis=1)))
        reach = float(np.abs(pos).max())
        far = reach + float(h.max())  # past every kernel: a map counts them whole
        for y, z in np.random.default_rng(4).uniform(-r50, r50, (25, 2)):
            o, d = np.array([-reach, y, z]), np.array([1.0, 0.0, 0.0])
            body = {"object_id": oid, "scale": o_["scale"], "base_url": o_["baseUrl"], "ray": {"origin_kpc": o.tolist(), "direction": d.tolist(), "length_kpc": 2 * reach}, "synthesis": SYNTHESIS, "include_samples": True}
            new, old = (post(f"{a.server}/api/hosted/raycast", body | e) for e in ({}, {"estimator": "nearest_cell"}))
            whole = post(f"{a.server}/api/hosted/raycast", body | {"ray": {"origin_kpc": [-far, y, z], "direction": d.tolist(), "length_kpc": 2 * far}})
            rows.append({"y_kpc": y, "z_kpc": z, "N_H_kernel": new["total_nh_cm2"], "N_H_nearest": old["total_nh_cm2"], "N_H_numpy": kernel_column(pos, h, mass_h, o, d, 2 * reach),
                         **map_minus_ray(a, oid, o_["baseUrl"], whole["samples"], float(y), float(z)),
                         "ew_ma_kernel": {k: ew(new, k) for k in IONS}, "ew_ma_nearest": {k: ew(old, k) for k in IONS}})
        k, near, ref = (np.array([r[f] for r in rows]) for f in ("N_H_kernel", "N_H_nearest", "N_H_numpy"))
        out[oid] = {"particles": n, "record": new["estimator"]["gas_kernel"], "kernel_over_numpy": stats(k / ref), "nearest_over_numpy": stats(near / ref),
                    "volume_over_mass_over_density": dict(zip(("p1", "median", "p99"), np.percentile(volume_ratio, [1, 50, 99]).tolist())),
                    **{k: {"median_dex": float(np.median([r[k] for r in rows])), "max_abs_dex": float(np.max(np.abs([r[k] for r in rows])))} for k in ("map_default_minus_ray", "map_two_cell_radii_minus_ray")},
                    "rays": rows} | ew_change(rows)
        print(oid, {k: out[oid][k] for k in ("volume_over_mass_over_density", "map_default_minus_ray", "map_two_cell_radii_minus_ray")}, out[oid]["kernel_over_numpy"], out[oid]["nearest_over_numpy"], flush=True)
    return out


# ---------------------------------------------------------------- native snapshots
def open_native(a, path, server=None):
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import hdf5_mmap_bridge as bridge

    post(f"{server or a.server}/api/simulation/open", {"path": path})
    try:
        meta, arr, *_ = bridge.load_parttype0_multifile(path)
    except Exception:
        meta, arr, *_ = bridge.load_amr_via_yt(path)
    return meta, arr


def ray_set(arr, k=5):
    """k rays along x, y and z through mass-weighted percentiles of the gas, from outside the data."""
    pos = np.stack([arr[c] for c in ("x_kpc", "y_kpc", "z_kpc")], 1).astype(float)
    rng = np.random.default_rng(12)
    r50 = float(np.median(np.linalg.norm(pos - np.median(pos, 0), axis=1)))
    reach = float(np.abs(pos).max()) * 2.2
    out = []
    for ax in range(3):
        d = np.eye(3)[ax]
        for j in range(k):
            p = np.median(pos, 0) + (0 if j == 0 else 1) * rng.normal(0, 0.6 * r50, 3)
            p[ax] = -reach
            out.append((p, d, 2 * reach))
    return out


def yt_rays(a):
    import yt
    from yt.utilities.lib.pixelization_routines import SPHKernelInterpolationTable

    yt.set_log_level(40)
    out = {}
    for path in a.snapshots:
        meta, arr = open_native(a, path)
        ds = yt.load(path)
        _ = ds.index  # Tipsy sets its domain here
        center, rot = np.array(meta["center_kpc"]), np.array(meta["file_to_local_basis"])
        table = SPHKernelInterpolationTable("cubic")
        h = arr["hsml_kpc"].astype(float)
        x_h = arr["elem_h_frac"].astype(float) if "elem_h_frac" in arr else np.full(len(h), 0.76)
        vol = arr["mass_msun"].astype(float) * MSUN * x_h / (arr["nh_cm3"].astype(float) * M_P) / KPC**3
        pos = np.stack([arr[c] for c in ("x_kpc", "y_kpc", "z_kpc")], 1).astype(float)
        rows = []
        lo, hi = (np.asarray(v.to("kpc")) for v in (ds.domain_left_edge, ds.domain_right_edge))
        for o, d, length in ray_set(arr):
            body = {"ray": {"origin_kpc": o.tolist(), "direction": d.tolist(), "length_kpc": length}, "synthesis": SYNTHESIS}
            new = post(f"{a.server}/api/ray/cast", body)
            old = post(f"{a.server}/api/ray/cast", body | {"estimator": "nearest_cell"})
            # yt's formula with yt's own table on the bridge's particles: same particles, yt's kernel integral.
            i, _, q = crossing(pos, h, o, d)
            ours_dl = {s["cell_index"]: s["dl_kpc"] for s in new["samples"]}
            yt_dl = table.interpolate_array(q**2) * vol[i] / h[i] ** 2
            row = {"origin_kpc": o.tolist(), "axis": int(np.argmax(d)), "log_N_H_kernel": float(np.log10(new["total_nh_cm2"])) if new["total_nh_cm2"] > 0 else None,
                   "log_N_H_nearest": float(np.log10(old["total_nh_cm2"])) if old["total_nh_cm2"] > 0 else None,
                   "log_N_H_yt_table": float(np.log10(np.sum(yt_dl * arr["nh_cm3"][i]) * KPC)) if i.size else None,
                   "particles": len(new["samples"]), "particles_yt_table": int(i.size),
                   "same_particles": sorted(ours_dl) == sorted(int(k) for k in i[yt_dl > 0])}
            # and yt's ray object itself, on its own reading of the file (rays inside its domain)
            p0, p1 = (center + (o + t * d) @ rot for t in (0.0, length))
            u = (p1 - p0) / length
            with np.errstate(divide="ignore", invalid="ignore"):
                t = np.stack([(lo - p0) / u, (hi - p0) / u])
            t0, t1 = np.nanmax(np.min(t, 0)), np.nanmin(np.max(t, 0))
            if a.yt_ray and t1 > t0:
                eps = 1e-6 * (t1 - t0)
                ray = ds.ray(ds.arr(p0 + (t0 + eps) * u, "kpc"), ds.arr(p0 + (t1 - eps) * u, "kpc"))
                g = ds._sph_ptypes[0]
                dl = (ray["dts"] * (t1 - t0 - 2 * eps)).astype(float)
                n_yt = float(np.sum(np.asarray(ray[g, "density"].to("g/cm**3")) * np.asarray(dl)) * KPC / M_P)
                rho = arr["nh_cm3"].astype(float) * M_P / x_h
                n_us = float(sum(rho[s["cell_index"]] * s["dl_kpc"] for s in new["samples"]) * KPC / M_P)
                row["log_mass_column_kernel_minus_yt_ray"] = float(np.log10(n_us / n_yt)) if n_yt > 0 and n_us > 0 else None
            rows.append(row)
        def diff(k, m):
            v = [r[k] - r[m] for r in rows if r[k] is not None and r[m] is not None]
            return {"rays": len(v), "median_dex": float(np.median(v)), "max_abs_dex": float(np.max(np.abs(v)))} if v else {"rays": 0}
        ytray = [r["log_mass_column_kernel_minus_yt_ray"] for r in rows if r.get("log_mass_column_kernel_minus_yt_ray") is not None]
        out[Path(path).name] = {"particles": len(h), "record": meta["gas_kernel"], "rays": rows,
                                "kernel_minus_yt_table": diff("log_N_H_kernel", "log_N_H_yt_table"),
                                "nearest_minus_yt_table": diff("log_N_H_nearest", "log_N_H_yt_table"),
                                "same_particles_on_every_ray": all(r["same_particles"] for r in rows),
                                "kernel_minus_yt_ray_object": {"rays": len(ytray), "median_dex": float(np.median(ytray)), "max_abs_dex": float(np.max(np.abs(ytray)))} if ytray else {"rays": 0}}
        print(Path(path).name, {k: v for k, v in out[Path(path).name].items() if k.endswith(("table", "object", "ray"))}, flush=True)
    return out


def map_pixel(a):
    out = {}
    for path in a.snapshots:
        meta, arr = open_native(a, path)
        x_h = arr.get("elem_h_frac")
        rows = []
        r = np.quantile(np.abs(arr["x_kpc"]), 0.5)
        for y, z in [(0, 0), (0.3, 0.1), (-0.2, 0.4), (0.5, -0.5), (-0.7, -0.1)]:
            y, z = float(y * r), float(z * r)
            reach = float(np.abs(arr["x_kpc"]).max() * 2.5)
            ray = post(f"{a.server}/api/ray/cast", {"ray": {"origin_kpc": [-reach, y, z], "direction": [1, 0, 0], "length_kpc": 2 * reach}, "synthesis": SYNTHESIS})
            row = {"y_kpc": y, "z_kpc": z, "log_N_H_ray": float(np.log10(ray["total_nh_cm2"]))}
            # The map takes X_H = 0.76 for every cell volume, the ray the cell's own X_H: compare like with like.
            for pix in a.pixels_pc:
                m = post(f"{a.server}/api/maps/render", {"field": "nH", "method": "column", "deposition": "exact_cubic", "n_pix": 65, "half_extent_kpc": 65 * pix / 2000.0,
                                                       "view": "yz", "center_shift_kpc": [y, z]})
                row[f"map_{pix:g}pc"] = m["values"][65 * 32 + 32]
                row["map_view"] = m.get("view")
            rows.append(row)
        out[Path(path).name] = {"x_h_recorded": x_h is not None, "rays": rows}
        print(Path(path).name, json.dumps(rows), flush=True)
    return out


def mesh(a):
    out = {}
    for path in a.snapshots:
        _, arr = open_native(a, path)
        post(f"{a.before}/api/simulation/open", {"path": path})
        same, n, rec = True, 0, None
        for o, d, length in ray_set(arr, 8):
            # At 5 km/s, the default of servers built before it became 0.
            body = {"ray": {"origin_kpc": o.tolist(), "direction": d.tolist(), "length_kpc": length}, "synthesis": SYNTHESIS | {"b_turb_kms": 5.0}}
            new, old = post(f"{a.server}/api/ray/cast", body), post(f"{a.before}/api/ray/cast", body)
            rec = new["estimator"]
            if "b_turb_kms" not in old["spectra"][0]:  # an older server does not record it
                assert {sp.pop("b_turb_kms") for sp in new["spectra"]} == {5.0}
            keys = ("total_nh_cm2", "column_densities_cm2", "samples", "los_profile", "multi_messenger", "spectra")
            same &= all(new[k] == old[k] for k in keys)
            n += len(new["samples"])
        out[Path(path).name] = {"rays": 24, "path_elements": n, "identical": bool(same), "estimator": rec}
        print(Path(path).name, out[Path(path).name], flush=True)
    return out


def radius(a):
    import h5py

    out = {}
    for path in a.snapshots:
        with h5py.File(path) as f:
            g, s = f["PartType0"], slice(0, 2_000_000)
            n = 4 * np.pi / 3 * g["SmoothingLength"][s].astype(float) ** 3 * g["Density"][s] / g["Masses"][s]
        n = n[np.isfinite(n)]
        out["/".join(Path(path).parts[-5:])] = {"particles": int(n.size), "p1_p16_p50_p84_p99": [round(float(v), 3) for v in np.percentile(n, [1, 16, 50, 84, 99])]}
    print(json.dumps(out, indent=1))
    return out


def suites(a):
    """Columns against the numpy integral of the suite's own recorded kernel, and equivalent widths."""
    repo = Path(__file__).resolve().parents[1]
    records = {(d["scale"], d["suite"]): d.get("gas_kernel") for d in json.loads((repo / "data/dataset_registry.json").read_text())["datasets"]}
    catalog = {o["id"]: o for o in json.loads((repo / "ui/src/data/catalog_901.json").read_text())}
    head = struct.Struct("<4sIQddddddII")
    rng, out = np.random.default_rng(6), {}
    for oid in a.paths:
        o_ = catalog[oid]
        raw = urllib.request.urlopen(o_["baseUrl"].rstrip("/") + "/gas.cgs1", timeout=600).read()
        n = head.unpack_from(raw)[2]
        c = np.frombuffer(raw, "<f4", 12 * n, head.size).reshape(12, n).astype(float)
        rec = records[(o_["scale"], o_["suite"])]
        w3 = KERNELS[rec["kernel"]]
        tab = column_table(w3)
        pos, h = c[:3].T, 0.5 * c[9] * rec["neighbour_number"] ** (1 / 3)
        mass_h = c[6] * M_P * 4 / 3 * np.pi * (0.5 * c[9] * KPC) ** 3
        r50, length, rows = float(np.median(np.linalg.norm(pos, axis=1))), 4 * float(np.abs(pos).max()), []
        for _ in range(25):
            d = rng.normal(size=3)
            d /= np.linalg.norm(d)
            o = rng.normal(0, 0.6 * r50, 3) - d * length / 2
            body = {"object_id": oid, "scale": o_["scale"], "ray": {"origin_kpc": o.tolist(), "direction": d.tolist(), "length_kpc": length}, "synthesis": SYNTHESIS}
            try:
                new = post(f"{a.server}/api/hosted/raycast", body)
            except RuntimeError as e:
                if "out_of_coverage" in str(e):
                    continue
                raise
            old = post(f"{a.server}/api/hosted/raycast", body | {"estimator": "nearest_cell"})
            assert new["estimator"]["id"] == "kernel_integral" and old["estimator"]["id"] == "nearest_cell"
            rows.append({"origin_kpc": o.tolist(), "direction": d.tolist(), "N_H_kernel": new["total_nh_cm2"], "N_H_nearest": old["total_nh_cm2"],
                         "N_H_numpy": kernel_column(pos, h, mass_h, o, d, length, w3, tab),
                         "ew_ma_kernel": {k: ew(new, k) for k in IONS}, "ew_ma_nearest": {k: ew(old, k) for k in IONS}})
        k, near, ref = (np.array([r[f] for r in rows]) for f in ("N_H_kernel", "N_H_nearest", "N_H_numpy"))
        out[oid] = {"particles": n, "record": new["estimator"]["gas_kernel"], "kernel_over_numpy": stats(k / ref), "nearest_over_numpy": stats(near / ref),
                    "rays": rows} | ew_change(rows)
        print(oid, len(rows), out[oid]["kernel_over_numpy"], out[oid]["nearest_over_numpy"], {k: out[oid][f"ew_{k}"] for k in IONS}, flush=True)
    return out


def tables(paths):
    """Replace the two equivalent-width tables of docs/SIGHTLINE_ESTIMATORS.md with what the JSON files hold."""
    doc = Path(__file__).resolve().parents[1] / "docs/SIGHTLINE_ESTIMATORS.md"
    text = doc.read_text()

    def replace(header, rows):
        nonlocal text
        text, n = re.subn(re.escape(header) + r"\n(\|[-| ]+\|)\n(?:\|.*\n)+", lambda m: "\n".join([header, m[1], *rows]) + "\n", text)
        assert n == 1, header

    def change(e):
        if e["median_before_ma"] > 1000:
            return "window filled"
        ratio = f"x{e['after_over_before']['median']:.2f}, " if e["rays_above_1mA"] else ""
        return f"{e['median_before_ma']:.1f} to {e['median_after_ma']:.1f} ({ratio}{e['rays_above_1mA']} rays)"

    data = {}
    for path in paths:
        data |= json.loads(Path(path).read_text())
    assert {v["b_turb_kms"] for v in data.values()} == {B_TURB}, "every file must hold widths at the same turbulence"
    random_rays = {k: v for k, v in data.items() if "direction" in v["rays"][0]}
    grid = {k: v for k, v in data.items() if k not in random_rays and not k.startswith("starforge")}
    grid = dict(sorted(grid.items(), key=lambda kv: kv[0].startswith("fire2")))  # galaxies first
    replace("| Object | H I 1216 | C IV 1548 | O VI 1032 |", [f"| `{k}` | " + " | ".join(change(v[f"ew_{i}"]) for i in IONS) + " |" for k, v in grid.items()])
    rows = []
    for k, v in random_rays.items():
        near = v["nearest_over_numpy"]
        pairs = [[v[f"ew_{i}"][m] for m in ("median_before_ma", "median_after_ma")] for i in IONS]
        cells = [", ".join(f"{x:.0f}" if min(p) >= 20 else f"{x:.1f}" for x in p) for p in pairs]
        rows.append(f"| `{k}` | {near['median']:.2f} ({near['p16']:.2f} to {near['p84']:.2f}) | " + " | ".join(cells) + " |")
    replace("| Object | nearest cell | H I 1216 | C IV 1548 | O VI 1032 |", rows)
    doc.write_text(text)


def density(a):
    """The kernel behind the data, measured: rho_i = sum_j m_j W(r_ij, H_i) (SPH) or m_i sum_j W(r_ij, H_i) (MFM).
    Only the right kernel with the right H gives the stored density of every particle."""
    from scipy.spatial import cKDTree

    repo = Path(__file__).resolve().parents[1]
    records = {(d["scale"], d["suite"]): d.get("gas_kernel") for d in json.loads((repo / "data/dataset_registry.json").read_text())["datasets"]}
    catalog = {o["id"]: o for o in json.loads((repo / "ui/src/data/catalog_901.json").read_text())}
    head = struct.Struct("<4sIQddddddII")
    out = {}
    for name in a.paths:
        if name in catalog:
            o = catalog[name]
            raw = urllib.request.urlopen(o["baseUrl"].rstrip("/") + "/gas.cgs1", timeout=600).read()
            n, flags = head.unpack_from(raw)[2], head.unpack_from(raw)[-1]
            c = np.frombuffer(raw, "<f4", 12 * n, head.size).reshape(12, n).astype(float)
            n_opt = 3 * (flags & 1) + (flags >> 1 & 1) + (flags >> 2 & 1) + (flags >> 3 & 1)
            x_h = np.frombuffer(raw, "<f4", n, head.size + 4 * n * (12 + n_opt + 7)).astype(float) if flags >> 7 & 1 else 0.76
            pos, nh, size, mass, rec = c[:3].T, c[6], c[9], c[10], records[(o["scale"], o["suite"])]
        else:
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            import hdf5_mmap_bridge as bridge

            meta, arr, *_ = bridge.load_parttype0_multifile(name)
            pos = np.stack([arr[k] for k in ("x_kpc", "y_kpc", "z_kpc")], 1).astype(float)
            nh, size, mass = (arr[k].astype(float) for k in ("nh_cm3", "hsml_kpc", "mass_msun"))
            x_h, rec = arr.get("elem_h_frac", 0.76), meta["gas_kernel"]
        rho = nh * M_P / x_h * KPC**3 / MSUN
        stored = rec["radius"] == "stored"
        tree, r = cKDTree(pos), np.linalg.norm(pos - np.median(pos, 0), axis=1)
        fits = []
        for n_ngb in [None] if stored else sorted({32.0, 48.0, 57.27, 64.0, 90.0, 113.1, 120.0, 150.0, rec["neighbour_number"]}):
            h = size if stored else 0.5 * size * n_ngb ** (1 / 3)
            # Particles whose whole kernel lies inside the data.
            ok = np.flatnonzero((r < np.percentile(r, 60)) & (pos - pos.min(0) > h[:, None]).all(1) & (pos.max(0) - pos > h[:, None]).all(1))
            use = np.random.default_rng(2).choice(ok, min(500, len(ok)), replace=False)
            near = tree.query_ball_point(pos[use], h[use])
            for kernel, w in KERNELS.items():
                ww = [w(np.linalg.norm(pos[b] - pos[i], axis=1) / h[i]) / h[i] ** 3 for i, b in zip(use, near)]
                for form, est in (("SPH", [(mass[b] * k).sum() for b, k in zip(near, ww)]), ("MFM", [mass[i] * k.sum() for i, k in zip(use, ww)])):
                    q = np.array(est) / rho[use]
                    mid = float(np.median(q))  # a constant offset is a hydrogen-fraction convention, not a kernel
                    fits.append({"kernel": kernel, "neighbour_number": n_ngb, "form": form, "median_ratio": round(mid, 5),
                                 "scatter": round(float(np.median(np.abs(q / mid - 1))), 5), "median_abs_dev": round(float(np.median(np.abs(q - 1))), 5)})
        fits.sort(key=lambda f: f["scatter"] if stored else f["median_abs_dev"])
        same = [f for f in fits if f["kernel"] == rec["kernel"] and f["neighbour_number"] in (None, rec.get("neighbour_number"))]
        out[name if name in catalog else Path(name).name] = {"particles": len(pos), "record": rec, "best": fits[:3], "recorded_kernel": same[0]}
        print(name, "best", fits[0], "recorded", same[0], flush=True)
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("what", choices=["hosted", "volume", "suites", "tables", "sizes", "yt", "map", "mapchange", "mesh", "density", "radius"])
    p.add_argument("paths", nargs="*", help="(sizes takes none) bundle folders (hosted), catalogue ids (volume, suites, mapchange), JSON files (tables) or snapshot files")
    p.add_argument("--server", default="http://127.0.0.1:8811")
    p.add_argument("--before", default="http://127.0.0.1:8812", help="server built before the change (mesh, mapchange)")
    p.add_argument("--yt-ray", action="store_true", help="also build yt's own ray object (slow on large files)")
    p.add_argument("--pixels-pc", type=float, nargs="+", default=[1000, 100, 10])
    p.add_argument("--out", help="JSON file to write (all but tables)")
    a = p.parse_args()
    if a.what == "tables":
        return tables(a.paths)
    if not a.out:
        p.error("--out is required")
    a.bundles = a.snapshots = a.paths
    run = {"hosted": hosted, "volume": volume, "suites": suites, "sizes": sizes, "yt": yt_rays, "map": map_pixel, "mapchange": mapchange, "mesh": mesh, "density": density, "radius": radius}[a.what]
    Path(a.out).write_text(json.dumps(run(a), indent=1) + "\n")


if __name__ == "__main__":
    main()
