#!/usr/bin/env python3
"""Cell-by-cell comparison of two packed c23/FG20 ion LUTs (Issue #1540).

usage: compare_cloudy_c23_fg20_tables.py OLD_DIR NEW_DIR [--json out.json]
Each dir holds cloudy_ions_16_c23_fg20.bin, cloudy_ions_extra_c23_fg20.bin, cloudy_ions_c23_fg20_meta.json.
Delta = new - old in dex after dequantizing (u8, 12/255 = 0.047 dex per step). Cells where the old table is at
the floor (q = 0, the CLOUDY default trim) are reported separately: there the new table is expected to differ.
Verdict "clean": on cells with old q > 0, <= 0.1 % of cells differ by more than 0.1 dex and the median delta is 0.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
from pathlib import Path
import numpy as np

STEP = 12.0 / 255.0


def _reject_nonfinite_json_constant(token: str) -> None:
    raise ValueError(f"Non-finite JSON constant {token!r} is not allowed in metadata")


def _validate_path_arg(raw_path: str | Path, label: str) -> Path:
    text = os.fspath(raw_path)
    if not isinstance(text, str):
        raise ValueError(f"{label} path must be a string path, got {type(text).__name__}")
    if not text or not text.strip():
        raise ValueError(f"{label} path must be non-empty")
    if "\x00" in text:
        raise ValueError(f"{label} path contains NUL byte")
    return Path(text)


def _read_table(bin_path: Path, shape: object, ions: object) -> tuple[np.ndarray, list[str]]:
    valid_dims = (
        isinstance(shape, list)
        and bool(shape)
        and all(isinstance(s, int) and not isinstance(s, bool) and s >= 0 for s in shape)
    )
    if not valid_dims:
        raise ValueError(f"Invalid table shape for {bin_path}: {shape!r}")
    if not isinstance(ions, list) or not all(isinstance(nm, str) for nm in ions):
        raise ValueError(f"Invalid ion list for {bin_path}: {ions!r}")
    if shape[0] != len(ions):
        raise ValueError(f"Shape/ion count mismatch for {bin_path}: shape[0]={shape[0]}, len(ions)={len(ions)}")
    if not bin_path.exists():
        raise FileNotFoundError(f"Table binary not found: {bin_path}")
    if not bin_path.is_file():
        raise ValueError(f"Table binary must be a regular file: {bin_path}")
    expected = math.prod(shape)
    actual_size = bin_path.stat().st_size
    if actual_size != expected:
        raise ValueError(f"Binary size mismatch for {bin_path}: expected {expected} bytes, got {actual_size}")
    raw = np.fromfile(bin_path, np.uint8)
    if raw.size != expected:
        raise ValueError(f"Binary size mismatch for {bin_path}: expected {expected} bytes, got {raw.size}")
    return raw.reshape(shape), ions


def load(d):
    d = _validate_path_arg(d, "Table directory")
    if not d.is_dir():
        raise NotADirectoryError(f"Table directory not found: {d}")
    meta_path = d / "cloudy_ions_c23_fg20_meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"Metadata file not found: {meta_path}")
    if not meta_path.is_file():
        raise ValueError(f"Metadata path must be a regular file: {meta_path}")
    try:
        meta = json.loads(
            meta_path.read_text(encoding="utf-8"),
            parse_constant=_reject_nonfinite_json_constant,
        )
    except RecursionError as exc:
        raise ValueError(f"Malformed metadata JSON in {meta_path}: {exc}") from None
    if not isinstance(meta, dict) or not isinstance(meta.get("extra"), dict):
        raise ValueError(f"Invalid metadata schema in {meta_path}")
    a, names_a = _read_table(d / "cloudy_ions_16_c23_fg20.bin", meta["shape"], meta["ions"])
    b, names_b = _read_table(d / "cloudy_ions_extra_c23_fg20.bin", meta["extra"]["shape"], meta["extra"]["ions"])
    return np.concatenate([a, b]), names_a + names_b


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("old")
    ap.add_argument("new")
    ap.add_argument("--json")
    a = ap.parse_args(argv)
    out_json: Path | None = None
    try:
        if a.json is not None:
            out_json = _validate_path_arg(a.json, "--json")
        (o, names), (n, names2) = load(a.old), load(a.new)
        if names != names2 or o.shape != n.shape:
            raise ValueError(f"Table mismatch: old=({o.shape}, {names}) vs new=({n.shape}, {names2})")
    except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    rows, clean = [], True
    for i, nm in enumerate(names):
        q0 = np.atleast_1d(o[i].astype(np.int16))
        q1 = np.atleast_1d(n[i].astype(np.int16))
        live = q0 > 0
        fl = ~live
        if live.any():
            d = np.abs(q1 - q0)[live] * STEP
            median = float(np.median(d))
            p99 = float(np.percentile(d, 99))
            max_d = float(d.max())
            frac_gt_0p1 = float((d > 0.1).mean())
        else:
            median = 0.0
            p99 = 0.0
            max_d = 0.0
            frac_gt_0p1 = 0.0
        r = dict(ion=nm, cells=int(q0.size), old_floor=int(fl.sum()), floor_now_live=int((fl & (q1 > 0)).sum()),
                 live_cells=int(live.sum()), median=median, p99=p99,
                 max=max_d, frac_gt_0p1=frac_gt_0p1, live_now_floor=int((live & (q1 == 0)).sum()))
        r["clean"] = r["median"] == 0 and r["frac_gt_0p1"] <= 1e-3
        clean &= r["clean"]
        rows.append(r)
    print(f"{'ion':8} {'floor_old':>9} {'revived':>8} {'->floor':>8} {'median':>7} {'p99':>6} {'max':>6} {'f>0.1':>8}")
    for r in rows:
        print(f"{r['ion']:8} {r['old_floor']:9d} {r['floor_now_live']:8d} {r['live_now_floor']:8d} {r['median']:7.3f} "
              f"{r['p99']:6.3f} {r['max']:6.3f} {r['frac_gt_0p1']:8.1e}{'' if r['clean'] else '  *'}")
    print("VERDICT:", "CLEAN" if clean else "NOT CLEAN")
    if out_json is not None:
        try:
            out_json.write_text(
                json.dumps(dict(clean=clean, ions=rows), indent=1, allow_nan=False),
                encoding="utf-8",
            )
        except (OSError, ValueError) as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
