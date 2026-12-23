#!/usr/bin/env python3
"""Merge the per-bundle result jsons of validate_hires_maps.py into markdown tables (stdlib; optional numpy)."""

from __future__ import annotations

import argparse
import collections
import glob
import json
import math
import os
import sys
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence

try:
    import numpy as np  # type: ignore
except ImportError:  # pragma: no cover - optional speedup
    np = None

DEFAULT_BASE_DIR = "/scratch/tsingh65/cgm_work/hires_validation"
DEFAULT_TAG = "B"


def _is_real_number(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool)


def _finite_float(val: Any) -> float | None:
    if not _is_real_number(val):
        return None
    f = float(val)
    return f if math.isfinite(f) else None


def _finite_values(values: Iterable[Any]) -> list[float]:
    out: list[float] = []
    for v in values:
        f = _finite_float(v)
        if f is not None:
            out.append(f)
    return out


def _fmt_float(val: Any, spec: str, fallback: str = "-") -> str:
    f = _finite_float(val)
    if f is None:
        return fallback
    return format(f, spec)


def _fmt_int(val: Any, fallback: str = "-") -> str:
    f = _finite_float(val)
    if f is None:
        return fallback
    return str(int(f))


def _nested_get(obj: Any, *keys: str, default: Any = None) -> Any:
    cur = obj
    for key in keys:
        if not isinstance(cur, dict) or key not in cur:
            return default
        cur = cur[key]
    return cur


def _validate_tag(tag: str) -> str:
    if (
        not tag
        or tag in (".", "..")
        or "/" in tag
        or "\\" in tag
        or "\x00" in tag
        or ".." in tag
    ):
        raise ValueError(f"Invalid tag {tag!r}: must be a single safe path segment")
    return tag


def pct(values: Sequence[Any], p: float) -> float:
    """Return the p-th percentile of finite numeric values, or NaN when empty."""
    finite = _finite_values(values)
    if not finite:
        return float("nan")
    if not _is_real_number(p) or not (0.0 <= float(p) <= 100.0):
        raise ValueError(f"Percentile p must be in [0, 100], got {p!r}")
    if np is not None:
        return float(np.percentile(finite, float(p)))
    ordered = sorted(finite)
    if len(ordered) == 1:
        return ordered[0]
    rank = (len(ordered) - 1) * (float(p) / 100.0)
    lo = math.floor(rank)
    hi = math.ceil(rank)
    if lo == hi:
        return ordered[lo]
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (rank - lo)


def _load_json(path: str | os.PathLike[str]) -> Any:
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except OSError as exc:
        raise ValueError(f"Failed to read {path}: {exc}") from exc
    except json.JSONDecodeError as exc:
        raise ValueError(f"Malformed JSON in {path}: {exc}") from exc


def _load_json_dict(path: str | os.PathLike[str]) -> dict[str, Any]:
    data = _load_json(path)
    if not isinstance(data, dict):
        raise ValueError(f"Expected JSON object in {path}, got {type(data).__name__}")
    return data


def _load_sample(path: str | os.PathLike[str]) -> dict[str, dict[str, Any]]:
    data = _load_json(path)
    if isinstance(data, list):
        sample: dict[str, dict[str, Any]] = {}
        for idx, row in enumerate(data):
            if not isinstance(row, dict) or not isinstance(row.get("oid"), str) or not row["oid"]:
                raise ValueError(f"Invalid sample entry at index {idx} in {path}: expected dict with non-empty 'oid'")
            sample[row["oid"]] = row
        return sample
    raise ValueError(f"Expected JSON array in {path}, got {type(data).__name__}")


def _load_glob_dicts(pattern: str) -> list[tuple[str, dict[str, Any]]]:
    items: list[tuple[str, dict[str, Any]]] = []
    for fpath in sorted(glob.glob(pattern)):
        items.append((fpath, _load_json_dict(fpath)))
    return items


def _object_id(rec: dict[str, Any], fallback: str = "?") -> str:
    oid = rec.get("object_id")
    return str(oid) if oid is not None else fallback


def _is_truthy_ok(check: dict[str, Any]) -> bool:
    return bool(check.get("ok"))


BUCKETS = ("direct", "part coarse (1 to 50 percent)", "mostly coarse (over 50 percent)")


def _bucket_label_match(val: float, bucket: str) -> bool:
    if bucket == BUCKETS[0]:
        return val < 0.01
    if bucket == BUCKETS[1]:
        return 0.01 <= val < 0.5
    return val >= 0.5


def build_report(out_dir: str | os.PathLike[str], sample: dict[str, dict[str, Any]], tag: str = DEFAULT_TAG) -> str:
    """Build the markdown report tables from all validation JSON files in `out_dir`."""
    out_path = os.fspath(out_dir)
    if not os.path.isdir(out_path):
        raise ValueError(f"Output directory does not exist: {out_path}")

    raw_runs: dict[str, dict[str, Any]] = {}
    for fpath, data in _load_glob_dicts(os.path.join(out_path, "*.run.json")):
        oid = os.path.basename(fpath).split(".")[0]
        raw_runs[oid] = data
    runs = {o: r for o, r in raw_runs.items() if isinstance(r.get("bundle"), dict)}

    extras: dict[str, dict[str, Any]] = {}
    for fpath, data in _load_glob_dicts(os.path.join(out_path, "*.extra.json")):
        oid = os.path.basename(fpath).split(".")[0]
        extras[oid] = data

    def suite(oid: str) -> str:
        entry = sample.get(oid)
        if isinstance(entry, dict) and "suite" in entry:
            return str(entry["suite"])
        return "?"

    out: list[str] = []
    w = out.append

    def table(headers: Sequence[str], rows: Sequence[Sequence[Any]]) -> None:
        w("| " + " | ".join(headers) + " |")
        w("|" + "---|" * len(headers))
        for r in rows:
            w("| " + " | ".join(str(x) for x in r) + " |")
        w("")

    # --- verdict per invariant, per suite
    allchecks: list[tuple[str, str, dict[str, Any]]] = []
    for oid, r in runs.items():
        checks = r.get("checks")
        if not isinstance(checks, list):
            continue
        for c in checks:
            if isinstance(c, dict) and isinstance(c.get("name"), str):
                allchecks.append((oid, "run", c))
    for oid, r in extras.items():
        checks = r.get("checks")
        if not isinstance(checks, list):
            continue
        for c in checks:
            if not isinstance(c, dict) or not isinstance(c.get("name"), str):
                continue
            key = c.get("key")
            if (
                c["name"] == "zoom_cross_res"
                and isinstance(key, (list, tuple))
                and len(key) > 1
                and key[1] != "nH"
            ):
                # Unweighted block mean of T and Z: informational, not a verdict.
                c = dict(c, name="zoom_cross_res_TZ_informational")
            if (
                c["name"] == "zoom_same_grid"
                and isinstance(key, (list, tuple))
                and len(key) > 1
                and key[1] != "nH"
                and c.get("coarse_cells")
            ):
                # The coarse-grid error is documented for columns; no document bounds it for weighted T and Z.
                c = dict(c, name="zoom_same_grid_coarse_TZ_informational")
            allchecks.append((oid, "extra", c))

    names = sorted({c["name"] for _, _, c in allchecks})
    suites = sorted({suite(o) for o, _, _ in allchecks})
    w(f"## Pass counts per invariant and suite (server {tag})\n")
    rows = []
    for n in names:
        cells = []
        for s in suites:
            cs = [c for o, _, c in allchecks if c["name"] == n and suite(o) == s]
            cells.append(f"{sum(_is_truthy_ok(c) for c in cs)}/{len(cs)}" if cs else "-")
        tot = [c for _, _, c in allchecks if c["name"] == n]
        rows.append(
            [n]
            + cells
            + [
                f"{sum(_is_truthy_ok(c) for c in tot)}/{len(tot)}",
                "PASS" if all(_is_truthy_ok(c) for c in tot) else "FAIL",
            ]
        )
    table(["invariant"] + suites + ["all", "verdict"], rows)

    # --- worst cases
    w("## Worst cases\n")

    def worst(
        name: str,
        key: str,
        fmt: Callable[[float], str],
        n: int = 5,
        reverse: bool = True,
        flt: Callable[[dict[str, Any]], bool] = lambda c: True,
    ) -> None:
        cs: list[tuple[str, dict[str, Any], float]] = []
        for o, _, c in allchecks:
            if c["name"] != name or not flt(c):
                continue
            val = _finite_float(c.get(key))
            if val is not None:
                cs.append((o, c, val))
        cs.sort(key=lambda x: abs(x[2]), reverse=reverse)
        w(f"**{name}** by {key}")
        table(["object", "suite", "case", key], [[o, suite(o), c.get("key"), fmt(v)] for o, c, v in cs[:n]])

    def _mass_tight_neg(c: dict[str, Any]) -> bool:
        val = _finite_float(c.get("rel_hi"))
        return val is not None and val < 0 and bool(c.get("tight"))

    worst("mass", "rel_hi", lambda v: f"{v:+.2e}", flt=_mass_tight_neg)
    worst("mass", "rel_lo", lambda v: f"{v:+.2e}", flt=lambda c: not _is_truthy_ok(c))
    worst("convergence", "p50", lambda v: f"{v:.3f} dex")
    worst("zoom_cross_res", "p50", lambda v: f"{v:.3f} dex")
    for key in ("p99", "max", "p99_unexplained"):
        worst("pixel_bruteforce", key, lambda v: f"{v:.2e} dex")
    worst("kernel_truncation", "support_capped_cells", lambda v: f"{v:.0f}", flt=lambda c: not _is_truthy_ok(c))
    for name in ("zoom_same_grid", "zoom_same_grid_coarse_TZ_informational"):
        worst(name, "max_frac_of_peak", lambda v: f"{v:.1e}", flt=lambda c: bool(c.get("coarse_cells")))
    worst("zoom_same_grid_exact", "max_dex", lambda v: f"{v:.1e} dex")
    worst("orientation", "spread", lambda v: f"{v:.2e}")

    # --- performance
    w("## Performance\n")
    cold = []
    for o, r in runs.items():
        cold_entry = r.get("cold")
        bundle_bytes = _finite_float(_nested_get(r, "bundle", "bytes"))
        if isinstance(cold_entry, dict) and cold_entry.get("status") == 200 and bundle_bytes is not None:
            cold.append((o, cold_entry, bundle_bytes))
    rows = []
    for o, c, b in sorted(cold, key=lambda x: x[2]):
        dl = _finite_float(_nested_get(c, "prov", "elapsed_ms", "download"))
        parse_ms = _finite_float(_nested_get(c, "prov", "elapsed_ms", "parse"))
        mib = b / 2**20
        dl_s = f"{dl / 1000:.1f}" if dl is not None else "-"
        rate = f"{mib / (dl / 1000):.1f}" if dl is not None and dl > 200 else "-"
        parse_s = f"{parse_ms / 1000:.2f}" if parse_ms is not None else "-"
        rows.append([o, suite(o), f"{mib:.1f}", dl_s, rate, parse_s, _fmt_float(c.get("wall_s"), ".1f"), c.get("path")])
    w("Cold first request (512 px, 400 kpc): download and parse by bundle size\n")
    table(["object", "suite", "MiB", "download s", "MiB/s", "parse s", "wall s", "path"], rows)

    w("Warm map time (server wall, seconds), median and worst over all maps of the matrix\n")
    all_maps: list[tuple[str, dict[str, Any]]] = []
    for o, r in runs.items():
        maps = r.get("maps")
        if isinstance(maps, list):
            for m in maps:
                if isinstance(m, dict):
                    all_maps.append((o, m))

    px_values = sorted({m["n"] for _, m in all_maps if _is_real_number(m.get("n"))})
    rows = []
    for n in px_values:
        for fov in (400.0, 100.0, 20.0):
            matched = [m for _, m in all_maps if m.get("n") == n and m.get("fov") == fov and m.get("status") == 200]
            ws = _finite_values(m.get("wall_s") for m in matched)
            rm = [
                r_ms / 1000
                for r_ms in (_finite_float(_nested_get(m, "prov", "elapsed_ms", "render")) for m in matched)
                if r_ms is not None
            ]
            if ws:
                rows.append(
                    [
                        n,
                        int(fov),
                        len(ws),
                        f"{pct(ws, 50):.2f}",
                        f"{pct(ws, 90):.2f}",
                        f"{max(ws):.2f}",
                        f"{pct(rm, 50):.2f}" if rm else "-",
                        f"{max(rm):.2f}" if rm else "-",
                    ]
                )
    table(["px", "fov kpc", "maps", "wall p50", "wall p90", "wall max", "render p50", "render max"], rows)

    w("Peak server RSS (VmHWM) vs bundle size\n")
    rows = []
    for o, r in sorted(runs.items(), key=lambda x: _finite_float(_nested_get(x[1], "bundle", "bytes")) or 0.0):
        b_val = _finite_float(_nested_get(r, "bundle", "bytes"))
        n_val = _finite_float(_nested_get(r, "bundle", "n"))
        rss = _finite_float(_nested_get(r, "timings", "VmHWM", default=0))
        rows.append(
            [
                o,
                suite(o),
                f"{b_val / 2**20:.0f}" if b_val is not None else "-",
                f"{n_val / 1e6:.2f}" if n_val is not None else "-",
                f"{rss / 2**30:.2f}" if rss is not None else "-",
            ]
        )
    table(["object", "suite", "MiB", "Mcells", "peak RSS GiB"], rows)

    w("HTTP status codes of the matrix maps (anything but 200 is a refusal)\n")
    cnt: collections.Counter[tuple[Any, Any, Any, str]] = collections.Counter()
    for o, m in all_maps:
        if m.get("status") != 200:
            cnt[(m.get("status"), m.get("code"), m.get("n"), suite(o))] += 1
    table(["status", "code", "px", "suite", "count"], [[*k, v] for k, v in sorted(cnt.items(), key=str)])

    # --- convergence and zoom split by how much of the mass takes the coarse-grid path
    w("## Convergence and zoom, split by the coarse-grid path\n")
    w(
        "The Fast deposit samples a cell wider than 48 pixels on a coarse grid and upsamples it. A map is direct when "
        "under 1 percent of its gas mass sits in such cells at the finer of the two resolutions. Pass = median |delta| of the block-averaged fine map "
        "against the coarse map at most 0.02 dex and total mass within 0.2 percent.\n"
    )
    rows = []
    for bucket in BUCKETS:
        cs = []
        for _, _, c in allchecks:
            if c["name"] not in ("convergence", "convergence_floor"):
                continue
            cf = _finite_float(c.get("coarse_mass_frac_fine"))
            cc = _finite_float(c.get("coarse_mass_frac_coarse"))
            if cf is None or cc is None:
                continue
            if _bucket_label_match(max(cf, cc), bucket):
                cs.append(c)
        p50 = _finite_values(c.get("p50") for c in cs)
        rows.append(
            [
                "convergence",
                bucket,
                len(cs),
                f"{sum(_is_truthy_ok(c) for c in cs)}/{len(cs)}",
                f"{pct(p50, 50):.4f}" if p50 else "-",
                f"{pct(p50, 90):.3f}" if p50 else "-",
                f"{max(p50):.3f}" if p50 else "-",
            ]
        )

    zs = [c for _, _, c in allchecks if c["name"] == "zoom_cross_res"]
    for bucket in BUCKETS:
        cs = []
        for c in zs:
            cf = _finite_float(c.get("coarse_mass_frac_fine"))
            if cf is not None and _bucket_label_match(cf, bucket):
                cs.append(c)
        p50 = _finite_values(c.get("p50") for c in cs)
        rows.append(
            [
                "zoom 20 kpc at 4000 px vs 100 kpc at 2500 px",
                bucket,
                len(cs),
                f"{sum(_is_truthy_ok(c) for c in cs)}/{len(cs)}",
                f"{pct(p50, 50):.4f}" if p50 else "-",
                f"{pct(p50, 90):.3f}" if p50 else "-",
                f"{max(p50):.3f}" if p50 else "-",
            ]
        )
    table(["check", "bucket", "n", "pass", "median of p50 dex", "p90 of p50 dex", "worst p50 dex"], rows)

    w("Coarse-grid prevalence: share of maps with over 1 percent of the mass in cells wider than 48 pixels\n")
    rows = []
    kt_checks = [
        c
        for _, _, c in allchecks
        if c["name"] == "kernel_truncation" and isinstance(c.get("key"), (list, tuple)) and len(c["key"]) >= 4
    ]
    kt_px = sorted({c["key"][3] for c in kt_checks}, key=str)
    for n in kt_px:
        for fov in (400.0, 100.0, 20.0):
            cs = [c for c in kt_checks if c["key"][3] == n and c["key"][2] == fov]
            mf = _finite_values(c.get("coarse_mass_frac") for c in cs)
            rows.append(
                [
                    n,
                    int(fov),
                    len(cs),
                    f"{sum(1 for m in mf if m >= 0.01)}/{len(cs)}",
                    f"{pct(mf, 50):.3f}" if mf else "-",
                    f"{pct(mf, 90):.3f}" if mf else "-",
                ]
            )
    table(["px", "fov kpc", "maps", "coarse over 1 percent", "median coarse mass fraction", "p90"], rows)

    w("## Mass conservation, tight cases\n")
    mass_checks = [c for _, _, c in allchecks if c["name"] == "mass"]
    ts = [c for c in mass_checks if c.get("tight")]
    ex = [abs(v) for v in _finite_values(c.get("exact_rel") for c in ts)]
    w(
        f"{len(ts)} of {len(mass_checks)} maps have every reaching cell wholly inside the view, "
        f"so the sum is exactly predicted. Relative error against the brute-force cell sum: "
        f"median {pct(ex, 50):.2e}, p99 {pct(ex, 99):.2e}, max {max(ex) if ex else float('nan'):.2e}.\n"
    )

    w("## Exact deposition on real bundles (100 kpc view)\n")
    rows = []
    for o, r in sorted(extras.items(), key=lambda x: _finite_float(_nested_get(sample.get(x[0]), "bytes")) or 0.0):
        e = r.get("exact")
        if isinstance(e, dict) and e:
            row_cells = []
            for k in ("512", "2048"):
                ek = e.get(k)
                if isinstance(ek, dict):
                    row_cells.append(
                        f"{ek.get('status')} {ek.get('code') or ''} {ek.get('wall_s')}s "
                        f"mass {_fmt_float(ek.get('mass_rel'), '+.1e', 'nan')}"
                    )
                else:
                    row_cells.append("-")
            rows.append([o, suite(o)] + row_cells)
    shown_rows = rows if len(rows) <= 24 else rows[:12] + rows[-12:]
    table(["object", "suite", "512 px exact", "2048 px exact"], shown_rows)

    w("## Hosted cell map vs the 256 cube preview (488530, 100 kpc half width, voxel 0.78 kpc)\n")
    rows = []
    for _, _, c in allchecks:
        if c["name"] != "cube_vs_cells":
            continue
        bo = c.get("best_orientation")
        bo_str = str(bo[0]) if isinstance(bo, (list, tuple)) and bo else "-"
        rows.append(
            [
                c.get("key"),
                _fmt_float(c.get("rms_dex"), ".4f"),
                _fmt_float(c.get("bias_dex"), "+.4f"),
                _fmt_float(c.get("p99"), ".4f"),
                bo_str,
                c.get("n"),
            ]
        )
    table(["plane", "rms dex", "bias dex", "p99 dex", "best flip/transpose (0,0,0 = same frame)", "pixels"], rows)

    w("## Determinism\n")
    for d in sorted(glob.glob(os.path.join(out_path, "threads_*"))):
        if not os.path.isdir(d):
            continue
        fs = [data for _, data in _load_glob_dicts(os.path.join(d, "*.json"))]
        checks = [
            c
            for f in fs
            if isinstance(f.get("checks"), list)
            for c in f["checks"]
            if isinstance(c, dict)
        ]
        n = len(checks)
        ok = sum(_is_truthy_ok(c) for c in checks)
        diffs = _finite_values(c.get("max_abs_diff") or 0 for c in checks)
        max_diff = max(diffs) if diffs else 0.0
        w(f"- {os.path.basename(d)}: {len(fs)} bundles, {ok}/{n} requests bit-identical (max abs difference {max_diff:.1e})")
    w("")

    tm = [data for _, data in _load_glob_dicts(os.path.join(out_path, "*.temet.json"))]
    if tm:
        w("## temet sphMap on the real cells (40 kpc view, 512 px)\n")
        rows = []
        for t in sorted(tm, key=_object_id):
            oid = _object_id(t)
            t_rows = t.get("rows") if isinstance(t.get("rows"), list) else []
            for r_ in t_rows:
                if isinstance(r_, dict) and "p50" in r_:
                    rows.append(
                        [
                            oid,
                            suite(oid),
                            r_.get("view"),
                            r_.get("field"),
                            _fmt_float(r_.get("cell_pix_med"), ".1f"),
                            _fmt_float(r_.get("p50"), ".4f"),
                            _fmt_float(r_.get("p99"), ".3f"),
                            _fmt_float(r_.get("total_rel"), "+.1e", "nan") if "total_rel" in r_ else "-",
                        ]
                    )
        table(
            [
                "object",
                "suite",
                "view",
                "field",
                "median cell support (px)",
                "median abs dex",
                "p99 dex",
                "total mass diff",
            ],
            rows,
        )

    cp = [data for _, data in _load_glob_dicts(os.path.join(out_path, "*.cap.json"))]
    if cp:
        w("## Fast vs Exact vs temet where pixels are much finer than the cells\n")
        rows = []
        for t in sorted(cp, key=_object_id):
            oid = _object_id(t)
            t_rows = t.get("rows") if isinstance(t.get("rows"), list) else []
            for r_ in t_rows:
                if not isinstance(r_, dict):
                    continue
                fe = r_.get("fast_vs_exact") if isinstance(r_.get("fast_vs_exact"), dict) else {}
                ft = r_.get("fast_vs_temet") if isinstance(r_.get("fast_vs_temet"), dict) else {}
                et = r_.get("exact_vs_temet") if isinstance(r_.get("exact_vs_temet"), dict) else {}
                rows.append(
                    [
                        oid,
                        _fmt_int(r_.get("fov")),
                        r_.get("n"),
                        _fmt_float(r_.get("coarse_mass_frac"), ".2f"),
                        _fmt_float(fe.get("p50"), ".3f", "nan"),
                        _fmt_float(fe.get("p99"), ".2f", "nan"),
                        _fmt_float(r_.get("peak_dex_fast_minus_exact"), "+.2f", "nan"),
                        _fmt_float(ft.get("p50"), ".3f", "nan"),
                        _fmt_float(et.get("p50"), ".3f", "nan"),
                        _fmt_float(r_.get("fast_wall_s", 0), ".1f"),
                        _fmt_float(r_.get("exact_wall_s", 0), ".1f"),
                    ]
                )
        table(
            [
                "object",
                "fov",
                "px",
                "coarse mass",
                "fast-exact p50 dex",
                "p99",
                "peak fast-exact dex",
                "fast-temet p50",
                "exact-temet p50",
                "fast s",
                "exact s",
            ],
            rows,
        )

    cj = os.path.join(out_path, "concurrency.json")
    if os.path.exists(cj):
        c = _load_json_dict(cj)
        raw_parallel = c.get("parallel") if isinstance(c.get("parallel"), list) else []
        raw_jobs = c.get("parallel_jobs") if isinstance(c.get("parallel_jobs"), list) else []
        raw_stampede = c.get("stampede") if isinstance(c.get("stampede"), list) else []
        parallel = [p for p in raw_parallel if isinstance(p, dict)]
        parallel_jobs = [p for p in raw_jobs if isinstance(p, dict)]
        stampede = [p for p in raw_stampede if isinstance(p, dict)]
        rss_val = _finite_float(c.get("VmHWM", 0))
        w("## Concurrency (8 clients, 2048 px, default memory budget)\n")
        w(
            f"- peak server RSS {(rss_val or 0.0) / 2**30:.2f} GiB; "
            f"first-try statuses with no retry: {c.get('parallel_first_try_status')}"
        )
        p_lat = sorted(round(v, 1) for v in _finite_values(p.get("wall_s") for p in parallel))
        p_ret = sorted(int(v) for v in _finite_values(p.get("retries", 0) for p in parallel))
        w(
            f"- sync clients that retry on 503: all {len(parallel)} finished in "
            f"{_fmt_float(c.get('parallel_wall_s'), '.1f')} s, latencies {p_lat}, retries {p_ret}"
        )
        j_lat = sorted(round(v, 1) for v in _finite_values(p.get("wall_s") for p in parallel_jobs))
        w(
            f"- job clients (server queues): "
            f"{sum(p.get('status') == 200 for p in parallel_jobs)}/{len(parallel_jobs)} ok in "
            f"{_fmt_float(c.get('parallel_jobs_wall_s'), '.1f')} s, latencies {j_lat}"
        )
        dls = sorted({p.get("dl") for p in stampede}, key=str)
        w(
            f"- cold stampede, 8 clients one 315 MiB bundle: "
            f"{sum(p.get('status') == 200 for p in stampede)}/8 ok in "
            f"{_fmt_float(c.get('stampede_wall_s'), '.1f')} s, one download each? download_ms {dls}"
        )
        w("")

    cx = [data for _, data in _load_glob_dicts(os.path.join(out_path, "*.convx.json"))]
    if cx:
        w(
            "## Convergence, Fast vs Exact (2048 px block-averaged by 4 against the 512 px map, "
            "same deposition, face on, nH column)\n"
        )
        rows = []
        for t in sorted(cx, key=_object_id):
            oid = _object_id(t)
            t_rows = t.get("rows") if isinstance(t.get("rows"), list) else []
            for r_ in t_rows:
                if not isinstance(r_, dict):
                    continue
                rows.append(
                    [
                        oid,
                        _fmt_int(r_.get("fov")),
                        r_.get("deposition"),
                        _fmt_float(r_.get("coarse_mass_frac_2048"), ".2f"),
                        _fmt_float(r_.get("p50"), ".4f", "nan"),
                        _fmt_float(r_.get("p99"), ".3f", "nan"),
                        _fmt_float(r_.get("mass_rel"), "+.1e", "nan"),
                        _fmt_float(r_.get("nan_frac_2048"), ".3f", "nan") if "nan_frac_2048" in r_ else "-",
                    ]
                )
        table(
            [
                "object",
                "fov kpc",
                "deposition",
                "coarse mass at 2048",
                "median abs dex",
                "p99 dex",
                "mass change",
                "empty pixel fraction at 2048",
            ],
            rows,
        )

    w("## Bundle integrity\n")
    n_ok = 0
    n_star = 0
    n_invalid_total = 0
    n_invalid_bundles = 0
    for r in runs.values():
        b_sha = _nested_get(r, "bundle", "sha256")
        e_sha = _nested_get(r, "bundle", "expected_sha")
        p_sha = _nested_get(r, "cold", "prov", "bundle_sha256")
        if isinstance(b_sha, str) and b_sha and b_sha == e_sha == p_sha:
            n_ok += 1
        nstar = _finite_float(_nested_get(r, "bundle", "nstar"))
        if nstar is not None and nstar > 0:
            n_star += 1
        ninv = _finite_float(_nested_get(r, "bundle", "n_invalid_cells"))
        if ninv is not None and ninv > 0:
            n_invalid_total += int(ninv)
            n_invalid_bundles += 1
    w(
        f"{n_ok} of {len(runs)} bundles: sha256 of the cached file equals the upload manifest and the sha256 "
        f"in the provenance block; star blocks present in {n_star}; invalid-cell counts (nH or mass not positive): "
        f"{n_invalid_total} cells in {n_invalid_bundles} bundles.\n"
    )

    slow: list[tuple[str, float]] = []
    big: list[float] = []
    for o, c, b in cold:
        dl_ms = _finite_float(_nested_get(c, "prov", "elapsed_ms", "download"))
        b_bytes = _finite_float(_nested_get(c, "prov", "bundle_bytes"))
        if dl_ms is None or b_bytes is None:
            continue
        mib_s = (b_bytes / 2**20 / (dl_ms / 1000)) if dl_ms > 0 else None
        if b > 30e6 and mib_s is not None:
            big.append(mib_s)
        if dl_ms > 20000 or (b > 30e6 and mib_s is not None and mib_s < 10):
            if mib_s is not None:
                slow.append((o, mib_s))
    if big:
        w(
            f"Download throughput for bundles over 30 MiB: median {pct(big, 50):.1f} MiB/s, "
            f"slowest {min(big):.1f} MiB/s, fastest {max(big):.1f} MiB/s; "
            f"{len(slow)} of {len(big)} ran at under 10 MiB/s: {[(o, round(v, 1)) for o, v in slow]}\n"
        )
    else:
        w("Download throughput for bundles over 30 MiB: no bundles over 30 MiB with positive download time.\n")

    failed_cold_dir = os.path.join(out_path, "failed_cold_504")
    if os.path.isdir(failed_cold_dir):
        ff = [data for _, data in _load_glob_dicts(os.path.join(failed_cold_dir, "*.run.json"))]
        parts = []
        for r in ff:
            stages = _nested_get(r, "cold", "stages")
            first = stages[0] if isinstance(stages, list) and stages and isinstance(stages[0], dict) else {}
            done_val = _finite_float(first.get("bytes_done", 0)) or 0.0
            total_val = _finite_float(first.get("bytes_total", 0)) or 0.0
            parts.append(f"{_object_id(r)} at {done_val / 2**20:.0f} of {total_val / 2**20:.0f} MiB")
        w(
            "First attempts that ended in 504 bundle_download_timeout at 120 s (re-run later, passed): "
            + ", ".join(parts)
            + "\n"
        )

    w("Slowest warm maps\n")
    ms_candidates = []
    for o, r in runs.items():
        maps = r.get("maps")
        if not isinstance(maps, list):
            continue
        b_n = _finite_float(_nested_get(r, "bundle", "n"))
        for m in maps:
            if not isinstance(m, dict) or m.get("status") != 200:
                continue
            wall = _finite_float(m.get("wall_s"))
            if wall is None:
                continue
            ms_candidates.append(
                (wall, o, m.get("view"), m.get("field"), m.get("fov"), m.get("n"), b_n / 1e6 if b_n is not None else None)
            )
    ms_top = sorted(ms_candidates, key=lambda x: x[0], reverse=True)[:6]
    table(
        ["wall s", "object", "view", "field", "fov", "px", "Mcells"],
        [[f"{a:.1f}", b, c, d, _fmt_int(e), f, _fmt_float(g, ".2f")] for a, b, c, d, e, f, g in ms_top],
    )

    cu = [data for _, data in _load_glob_dicts(os.path.join(out_path, "*.cubes.json"))]
    if cu:
        w(
            "## Hosted cell map vs the hosted 256 cube of the same object "
            "(batch-built packs, nH column, depth equal to the cube box)\n"
        )
        rows = []
        for t in sorted(cu, key=_object_id):
            oid = _object_id(t)
            t_checks = t.get("checks") if isinstance(t.get("checks"), list) else []
            for c in t_checks:
                if not isinstance(c, dict):
                    continue
                key = c.get("key")
                k0 = key[0] if isinstance(key, (list, tuple)) and len(key) >= 1 else "-"
                k1 = key[1] if isinstance(key, (list, tuple)) and len(key) >= 2 else "-"
                rows.append(
                    [
                        oid,
                        suite(oid),
                        k0,
                        k1,
                        _fmt_float(c.get("voxel_kpc", 0), ".3f"),
                        _fmt_float(c.get("rms_dex"), ".3f", "nan"),
                        _fmt_float(c.get("bias_dex"), "+.3f", "nan"),
                        _fmt_float(c.get("p99"), ".3f", "nan"),
                        str(c.get("best_orientation")),
                        f"{_fmt_float(c.get('identity_rms'), '.3f', 'nan')} vs "
                        f"{_fmt_float(c.get('second_best_rms'), '.3f', 'nan')}",
                        "PASS" if _is_truthy_ok(c) else "FAIL",
                    ]
                )
        table(
            [
                "object",
                "suite",
                "level",
                "plane",
                "voxel kpc",
                "rms dex",
                "bias dex",
                "p99 dex",
                "best orientation (0,0,0 = same frame)",
                "identity rms vs next best",
                "verdict",
            ],
            rows,
        )

    hl = [data for _, data in _load_glob_dicts(os.path.join(out_path, "*.holes.json"))]
    if hl:
        w(
            "## Empty pixels, Fast vs Exact "
            "(nH column, face on; Exact has no support cap so its empty pixels are real voids)\n"
        )
        rows = []
        for fov, n in ((400.0, 512), (100.0, 512), (20.0, 512), (100.0, 2048), (20.0, 2048)):
            rs = [
                (_object_id(t), r_)
                for t in hl
                if isinstance(t.get("rows"), list)
                for r_ in t["rows"]
                if isinstance(r_, dict) and r_.get("fov") == fov and r_.get("n") == n
            ]
            fa = _finite_values(r_.get("fast_nan") for _, r_ in rs)
            ex_vals = [
                (o, v)
                for o, r_ in rs
                if (v := _finite_float(r_.get("exact_nan"))) is not None
            ]
            both = [
                (o, f_v - e_v)
                for o, r_ in rs
                if (f_v := _finite_float(r_.get("fast_nan"))) is not None
                and (e_v := _finite_float(r_.get("exact_nan"))) is not None
            ]
            refused = sum(1 for _, r_ in rs if r_.get("exact_status") != 200)
            worst_excess = max(both, key=lambda x: x[1]) if both else None
            rows.append(
                [
                    int(fov),
                    n,
                    len(rs),
                    f"{sum(1 for x in fa if x > 0.01)}/{len(fa)}",
                    f"{sum(1 for _, x in ex_vals if x > 0.01)}/{len(ex_vals)}",
                    f"{sum(1 for _, d in both if d > 0.01)}/{len(both)}",
                    f"{worst_excess[1]:.3f} ({worst_excess[0]})" if worst_excess is not None else "-",
                    refused,
                ]
            )
        table(
            [
                "fov kpc",
                "px",
                "bundles",
                "Fast with over 1 percent empty",
                "Exact with over 1 percent empty",
                "Fast empty beyond Exact by over 1 percent",
                "worst excess (bundle)",
                "Exact refused",
            ],
            rows,
        )

    return "\n".join(out)


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("tag", nargs="?", default=DEFAULT_TAG, help=f"Server run tag (default: {DEFAULT_TAG})")
    ap.add_argument("--base-dir", default=DEFAULT_BASE_DIR, help=f"Validation root directory (default: {DEFAULT_BASE_DIR})")
    ap.add_argument("--out", default="", help="Optional output markdown path (default: <base-dir>/out/<tag>/report_tables.md)")
    return ap.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    try:
        tag = _validate_tag(args.tag)
        base_dir = Path(args.base_dir)
        sample_path = base_dir / "sample40.json"
        out_dir = base_dir / "out" / tag
        sample = _load_sample(sample_path)
        report = build_report(out_dir, sample, tag=tag)
        dest = Path(args.out) if args.out else (out_dir / "report_tables.md")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(report, encoding="utf-8")
    except (ValueError, OSError) as exc:
        print(f"hires_report: {exc}", file=sys.stderr)
        return 1
    print(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
