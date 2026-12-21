#!/usr/bin/env python3
"""Pick the stratified validation sample of hosted CGM bundles (stdlib only, deterministic).

Input: a catalog json (list of {repo, oid, bytes, sha}) built from the upload manifests.
Rule: bundles at or below the in-memory cap only; the 3 smallest and 3 largest overall are always in;
every suite gets its quota, spread over size quantiles; 488530 is always in."""

from __future__ import annotations

import argparse
import json
import math
import os
import stat
import sys
import tempfile
from collections import Counter
from pathlib import Path

CAP = 512 * 2**20
QUOTA = {
    "TNG50-1": 8,
    "Auriga": 5,
    "FIRE-2": 5,
    "SIMBA": 5,
    "TNG100-1": 3,
    "TNG300-1": 3,
    "Illustris-1": 3,
    "CAMELS": 6,
    "AGORA": 1,
}


def _is_valid_bytes(value: object, index: int) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"catalog entry {index} has invalid bytes: {value!r}")
    if isinstance(value, int):
        return 0 <= value <= CAP
    return math.isfinite(value) and 0 <= value <= CAP


def suite(r: dict) -> str:
    if not isinstance(r, dict):
        raise ValueError("catalog entry must be an object")
    o, p = r.get("oid"), r.get("repo")
    if not isinstance(o, str) or not isinstance(p, str):
        raise ValueError("catalog entry must contain string 'oid' and 'repo' fields")
    if p.startswith("tng50"):
        return "TNG50-1"
    if p.startswith("auriga"):
        return "Auriga"
    if p.startswith("fire2"):
        return "FIRE-2"
    if p.startswith("simba"):
        return "SIMBA"
    if p.startswith("tng-ill"):
        return "TNG100-1" if o.startswith("tng100") else "TNG300-1" if o.startswith("tng300") else "Illustris-1"
    if o.startswith("camels"):
        return "CAMELS"
    return "AGORA"


def pick(cat, total: int = 40) -> list[dict]:
    if isinstance(total, bool) or not isinstance(total, int) or total < 0:
        raise ValueError(f"total must be a non-negative integer, got {total!r}")
    if cat is None or isinstance(cat, (str, bytes, dict)):
        raise ValueError("catalog must be a list of objects")
    filtered = []
    for idx, r in enumerate(cat):
        if not isinstance(r, dict):
            raise ValueError(f"catalog entry {idx} must be an object")
        if not _is_valid_bytes(r.get("bytes"), idx):
            continue
        filtered.append(dict(r, suite=suite(r)))
    if not filtered:
        return []
    filtered.sort(key=lambda r: (r["bytes"], r["oid"]))
    chosen = {r["oid"]: r for r in filtered[:3] + filtered[-3:]}
    for r in filtered:
        if r["oid"] == "488530":
            chosen[r["oid"]] = r
    for s, q in QUOTA.items():
        L = [r for r in filtered if r["suite"] == s]
        if not L:
            continue
        have = sum(1 for r in chosen.values() if r["suite"] == s)
        available = sum(1 for r in {x["oid"]: x for x in L}.values() if r["oid"] not in chosen)
        k = min(q - have, available)
        # evenly spaced size quantiles, skipping bundles already chosen
        for j in range(max(k, 0)):
            idx = round((j + 0.5) / k * (len(L) - 1)) if k > 1 else len(L) // 2
            while L[idx]["oid"] in chosen:
                idx = (idx + 1) % len(L)
            chosen[L[idx]["oid"]] = L[idx]
    out = sorted(chosen.values(), key=lambda r: (r["bytes"], r["oid"]))
    # trim or pad to `total` deterministically (pad with more unique TNG50 bundles, the dominant suite)
    seen_tng: set[str] = set()
    L = []
    for r in filtered:
        oid = r["oid"]
        if r["suite"] == "TNG50-1" and oid not in chosen and oid not in seen_tng:
            seen_tng.add(oid)
            L.append(r)
    while len(out) < total and L:
        r = L.pop(len(L) // 2)
        out.append(r)
    return sorted(out, key=lambda r: (r["bytes"], r["oid"]))[: max(total, len(out))]


def _target_file_mode(path: Path) -> int:
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        return 0o666 & ~umask


def _write_json_atomic(path: Path, data: list[dict]) -> None:
    target_mode = _target_file_mode(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, prefix=f".{path.name}.", suffix=".tmp", delete=False
        ) as f:
            tmp_path = Path(f.name)
            json.dump(data, f, indent=1, allow_nan=False)
            f.flush()
        os.chmod(tmp_path, target_mode)
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("catalog", help="input catalog JSON path")
    ap.add_argument("out", help="output sample JSON path")
    ap.add_argument("total", nargs="?", type=int, default=40, help="target sample size (default: 40)")
    a = ap.parse_args(argv)
    if a.total < 0:
        ap.error("total must be a non-negative integer")
    try:
        cat = json.loads(Path(a.catalog).read_text(encoding="utf-8"))
        s = pick(cat, a.total)
        _write_json_atomic(Path(a.out), s)
    except (OSError, json.JSONDecodeError, ValueError, TypeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    if s:
        print(len(s), dict(Counter(r["suite"] for r in s)), "bytes", s[0]["bytes"], "..", s[-1]["bytes"])
    else:
        print(0, {}, "bytes", None)
    return 0


if __name__ == "__main__":
    sys.exit(main())
