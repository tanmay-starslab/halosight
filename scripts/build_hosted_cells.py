#!/usr/bin/env python3
"""Build the hosted CGS1 gas-cell bundle of a catalog object from its real cutout.

`POST /api/hosted/raycast` casts custom sightlines on `<hf_base_url>/gas.cgs1`. This script makes
that file from the object's cutout with `hdf5_mmap_bridge.py`, then puts the cells in the frame of
the object's hosted viz pack (`manifest_v2.json`: d = R (x_box - center)), because the 3D picker
sends ray endpoints in that frame. The bridge's own disk axis (inner-gas angular momentum) differs
from the viz pack's, so without this step a drawn ray would cross different gas.

    python scripts/build_hosted_cells.py CUTOUT.hdf5 MANIFEST_V2.json OUT/gas.cgs1

The cutout must carry GFM_Metals (per-cell C/N/O/Ne/Mg/Si/Fe and X_H), so the hosted ray uses
tracked abundances, not solar ratios times Z.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import os
import sys
import tempfile
from pathlib import Path

import numpy as np

BRIDGE = Path(__file__).resolve().parent / "hdf5_mmap_bridge.py"
CENTER_TOL_KPC = 0.5  # real offsets seen are ~6 pc/axis; beyond this the frames are genuinely different
VECTOR_KEYS = (("x_kpc", "y_kpc", "z_kpc"), ("vx_kms", "vy_kms", "vz_kms"), ("bx_ug", "by_ug", "bz_ug"))


def load_bridge():
    spec = importlib.util.spec_from_file_location("hdf5_mmap_bridge", BRIDGE)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"unable to load bridge module from {BRIDGE}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _check_positive_scalar(value: float, name: str, *, allow_zero: bool = False) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite number")
    out = float(value)
    if not math.isfinite(out) or (out < 0.0 if allow_zero else out <= 0.0):
        bound = "non-negative" if allow_zero else "positive"
        raise ValueError(f"{name} must be finite and {bound}")
    return out


def _check_path_arg(value: str | Path, name: str) -> Path:
    text = str(value)
    if not text.strip() or "\x00" in text:
        raise ValueError(f"{name} must be a valid non-empty path")
    return Path(text)


def to_viz_frame(
    meta: dict,
    arrays: dict,
    rows,
    center,
    r200c_kpc: float,
    half_kpc: float,
    stars: dict | None = None,
    subhalo_vel_kms=None,
) -> None:
    """Rotate bridge-frame cells (and stars, black holes, B field) into the viz frame `rows` in place.

    `rvir_kpc` becomes the catalog R200c (default ray length) and `box_size_kpc` the viz pack's L0
    width 2 * half_kpc (`impact_b` is a fraction of half of it), replacing the bridge's estimates.

    With `subhalo_vel_kms` (box frame) velocities become R (v_box - SubhaloVel), the convention of the
    library spectra; the bridge itself subtracts its own inner-gas systemic velocity."""
    rows = np.asarray(rows, dtype=np.float64)
    if rows.shape != (3, 3) or not np.all(np.isfinite(rows)) or not np.allclose(rows @ rows.T, np.eye(3), atol=1e-6):
        raise ValueError("viz frame rows are not orthonormal")
    r200c = _check_positive_scalar(r200c_kpc, "r200c_kpc", allow_zero=True)
    half = _check_positive_scalar(half_kpc, "half_kpc")
    meta_center = np.asarray(meta["center_kpc"], dtype=np.float64)
    viz_center = np.asarray(center, dtype=np.float64)
    if meta_center.shape != (3,) or viz_center.shape != (3,):
        raise ValueError("centre coordinates must have shape (3,)")
    if not np.all(np.isfinite(meta_center)) or not np.all(np.isfinite(viz_center)):
        raise ValueError("centre coordinates must be finite")
    off = meta_center - viz_center
    if not np.all(np.isfinite(off)) or np.linalg.norm(off) > CENTER_TOL_KPC:
        raise ValueError(f"bridge centre differs from the viz centre by {off} kpc")
    voff = np.zeros(3)
    if subhalo_vel_kms is not None:
        v_sys = np.asarray(meta["v_sys_box_kms"], dtype=np.float64)
        v_sub = np.asarray(subhalo_vel_kms, dtype=np.float64)
        if v_sys.shape != (3,) or v_sub.shape != (3,) or not np.all(np.isfinite(v_sys)) or not np.all(np.isfinite(v_sub)):
            raise ValueError("velocity vectors must be finite with shape (3,)")
        # v_local = B (v_box - v_sys) so R (v_box - SubhaloVel) = R B^T v_local + R (v_sys - SubhaloVel).
        with np.errstate(over="ignore", invalid="ignore"):
            voff = rows @ (v_sys - v_sub)
        if not np.all(np.isfinite(voff)):
            raise ValueError("velocity offset must be finite")
    # Bridge cells are local = B (x_box - c_b); viz wants R (x_box - c_v) = R B^T local + R (c_b - c_v).
    poff = rows @ off
    if not np.all(np.isfinite(poff)):
        raise ValueError("centre offset must be finite")
    basis = np.asarray(meta["file_to_local_basis"], dtype=np.float64)
    if basis.shape != (3, 3) or not np.all(np.isfinite(basis)):
        raise ValueError("file_to_local_basis must be finite with shape (3, 3)")
    m = rows @ basis.T
    if not np.all(np.isfinite(m)):
        raise ValueError("combined rotation matrix must be finite")
    # Validate and transform every block before mutating in place so errors leave inputs unchanged.
    f32_max = float(np.finfo(np.float32).max)
    updates: list[tuple[dict, tuple[str, ...], list[np.ndarray]]] = []
    for block in (arrays, stars, arrays.get("_black_holes")):
        if block is None:
            continue
        for keys in VECTOR_KEYS:
            if keys[0] not in block:
                continue
            missing_keys = [k for k in keys if k not in block]
            if missing_keys:
                raise ValueError(f"incomplete vector block {keys}: missing {missing_keys}")
            comps = [np.asarray(block[k], dtype=np.float64) for k in keys]
            if any(c.ndim != 1 for c in comps) or len({c.shape for c in comps}) != 1:
                raise ValueError(f"vector block {keys} components must be 1-D with matching length")
            v = np.stack(comps, axis=1) @ m.T
            if keys[0] == "vx_kms":
                v = v + voff
            elif keys[0] == "x_kpc":
                v = v + poff
            if not np.all(np.isfinite(v)):
                raise ValueError(f"non-finite values in rotated vector block {keys}")
            if v.size and float(np.max(np.abs(v))) > f32_max:
                raise ValueError(f"float32 overflow in rotated vector block {keys}")
            out_cols = [np.ascontiguousarray(v[:, i], dtype="<f4") for i in range(len(keys))]
            if not all(np.all(np.isfinite(col)) for col in out_cols):
                raise ValueError(f"float32 overflow in rotated vector block {keys}")
            updates.append((block, keys, out_cols))
    # The bridge rotated gas, B field, stars and black holes alike; all must move together.
    for block, keys, out_cols in updates:
        for k, col in zip(keys, out_cols):
            block[k] = col
    meta["file_to_local_basis"] = tuple(tuple(float(x) for x in r) for r in rows)
    meta["center_offset_kpc"] = tuple(float(x) for x in off)  # c_bridge - c_viz, box frame
    meta["rvir_kpc"] = r200c
    meta["box_size_kpc"] = 2.0 * half


# FIRE-2 copies in `fire2_server_gal` and on the HF `tng50-mwm31-cutouts/<fire id>` folders are
# 6,000,000-cell subsamples with the total mass kept (median cell mass 1.43 x native): not native
# cells. The hosted bundle must come from the native `fire2/<id>/cutout_slim_R400.hdf5`.
SUBSAMPLE_CELLS = 6_000_000


def refuse_subsample(cutout: str, num_cells: int | None = None) -> None:
    """Raise for a mass-rescaled FIRE-2 subsample (by path before loading, by cell count after)."""
    cutout_path = _check_path_arg(cutout, "cutout")
    if num_cells is None:
        if "fire2_server_gal" in cutout_path.resolve().parts:
            raise ValueError(f"{cutout} is a mass-rescaled FIRE-2 subsample; build from the native fire2/<id>/ cutout")
    elif num_cells == SUBSAMPLE_CELLS and "fire" in str(cutout).lower():
        raise ValueError(f"{cutout} has exactly {SUBSAMPLE_CELLS} cells: a mass-rescaled FIRE-2 subsample, not native")


def _write_cgs1_atomic(br, out_path: Path, meta: dict, arrays: dict, stars: dict | None) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if out_path.exists() and not out_path.is_file():
        with open(out_path, "wb") as f:
            br.write_cgs1(f, meta, arrays, stars)
        return
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=out_path.parent, prefix=f".{out_path.name}.", suffix=".tmp", delete=False
        ) as f:
            tmp_path = Path(f.name)
            br.write_cgs1(f, meta, arrays, stars)
        os.replace(tmp_path, out_path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def frame_from_galaxy(gal: dict, half_kpc: float = 400.0) -> dict:
    """The viz frame of a `galaxy.json`: rows (xhat, yhat, Lhat), centre, R200c, SubhaloVel."""
    return {
        "rows": [gal["xhat"], gal["yhat"], gal["Lhat"]],
        "center": gal["center_kpc"],
        "r200c": gal["R200c_kpc"],
        "half_kpc": half_kpc,
        "subhalo_vel": gal.get("SubhaloVel_kms"),
    }


def build_gas_only(cutout: str, galaxy_json: str, out: str, half_kpc: float = 400.0) -> dict:
    """Gas-only bundle in the frame of `galaxy.json` (cells centred on center_kpc, rotated by
    [xhat; yhat; Lhat], velocities relative to SubhaloVel). Stars and black holes are dropped:
    rays never read them."""
    half = _check_positive_scalar(half_kpc, "half_kpc")
    gal_path = _check_path_arg(galaxy_json, "galaxy_json")
    out_path = _check_path_arg(out, "out")
    refuse_subsample(cutout)
    br = load_bridge()
    meta, arrays, _stars, stats = br.load_parttype0_multifile(cutout)
    if not isinstance(meta, dict) or not isinstance(arrays, dict):
        raise ValueError(f"{cutout} returned invalid bridge payload")
    raw_n = meta["num_cells"]
    if isinstance(raw_n, bool) or int(raw_n) < 0:
        raise ValueError(f"{cutout} has invalid num_cells: {raw_n!r}")
    num_cells = int(raw_n)
    refuse_subsample(cutout, num_cells)
    missing = [k for k in (*br.CGS1_ELEMENT_KEYS, "elem_h_frac") if k not in arrays]
    if missing:
        raise ValueError(f"{cutout} lacks GFM_Metals-derived blocks {missing}; refusing a solar-scaled bundle")
    arrays.pop("_black_holes", None)
    gal = json.loads(gal_path.read_text(encoding="utf-8"))
    if not isinstance(gal, dict):
        raise ValueError(f"{galaxy_json} must contain a JSON object")
    fr = frame_from_galaxy(gal, half)
    if fr["subhalo_vel"] is None:
        raise ValueError(f"{galaxy_json} has no SubhaloVel_kms")
    to_viz_frame(meta, arrays, fr["rows"], fr["center"], fr["r200c"], half, subhalo_vel_kms=fr["subhalo_vel"])
    _write_cgs1_atomic(br, out_path, meta, arrays, None)
    return {
        "cells": num_cells,
        "v_sys_box_kms": meta["v_sys_box_kms"],
        "rvir_kpc": meta["rvir_kpc"],
        "box_size_kpc": meta["box_size_kpc"],
    }


def build(cutout: str, manifest: str, out: str) -> dict:
    man_path = _check_path_arg(manifest, "manifest")
    out_path = _check_path_arg(out, "out")
    refuse_subsample(cutout)
    br = load_bridge()
    meta, arrays, stars, stats = br.load_parttype0_multifile(cutout)
    if not isinstance(meta, dict) or not isinstance(arrays, dict):
        raise ValueError(f"{cutout} returned invalid bridge payload")
    raw_n = meta["num_cells"]
    if isinstance(raw_n, bool) or int(raw_n) < 0:
        raise ValueError(f"{cutout} has invalid num_cells: {raw_n!r}")
    num_cells = int(raw_n)
    refuse_subsample(cutout, num_cells)
    missing = [k for k in (*br.CGS1_ELEMENT_KEYS, "elem_h_frac") if k not in arrays]
    if missing:
        raise ValueError(f"{cutout} lacks GFM_Metals-derived blocks {missing}; refusing a solar-scaled bundle")
    man = json.loads(man_path.read_text(encoding="utf-8"))
    if not isinstance(man, dict):
        raise ValueError(f"{manifest} must contain a JSON object")
    gal = man["galaxy"]
    frame = man["frame"]
    levels = man["levels"]
    if not isinstance(gal, dict) or not isinstance(frame, dict) or not isinstance(levels, dict):
        raise ValueError(f"{manifest} galaxy, frame, and levels must be JSON objects")
    l0 = levels["L0"]
    if not isinstance(l0, dict):
        raise ValueError(f"{manifest} levels.L0 must be a JSON object")
    to_viz_frame(
        meta,
        arrays,
        frame["rows"],
        gal["center_kpc"],
        gal["R200c_kpc"],
        l0["half_kpc"],
        stars=stars,
    )
    _write_cgs1_atomic(br, out_path, meta, arrays, stars)
    return {
        "cells": num_cells,
        "has_sfr": "sfr_msun_yr" in arrays,
        "rvir_kpc": meta["rvir_kpc"],
        "box_size_kpc": meta["box_size_kpc"],
        "bridge_stats": stats,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("cutout")
    ap.add_argument("manifest", help="the object's viz-pack manifest_v2.json (frame + R200c)")
    ap.add_argument("out")
    args = ap.parse_args()
    try:
        print(json.dumps(build(args.cutout, args.manifest, args.out)), file=sys.stderr)
    except (OSError, ValueError, KeyError, RuntimeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
