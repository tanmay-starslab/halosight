#!/usr/bin/env python3
"""Build, verify and stage the hosted CGS1 gas bundles of every object of a suite, on Slurm.

    build_hosted_cells_batch.py plan  SUITE [--ids a,b,c | --limit N] --plan PLAN.json [--submit]
    build_hosted_cells_batch.py build JOBS.json INDEX      (one array task)
    build_hosted_cells_batch.py verify GAS.cgs1 GALAXY.json

SUITE is a suite key of real-cells-plan.json (fnmatch allowed, e.g. 'CAMELS*'). `plan` reads the CGM
objects of ui/src/data/catalog_901.json, finds each cutout and galaxy.json from the plan's source
template, skips objects whose bundle would exceed the server's 512 MiB cap, and writes JOBS.json plus
one sbatch array per memory tier (public partition, no node pinning). Each task builds the bundle
with build_hosted_cells.build_gas_only straight into the folder layout the catalog baseUrl expects,

    <root>/hf/<repo>/<raw_id>/gas.cgs1      (+ gas.cgs1.json: sha256, size, checks)

and verifies it: CGS1 header and trailers parse, cells non-empty and finite, code is not Synthetic,
no star or black-hole blocks, tracked element fractions + X_H present, header centre = galaxy.json
centre, file_to_local_basis = [xhat; yhat; Lhat], all cells inside the 400 kpc cutout, sha256.
upload_hosted_cells.py then uploads <root>/hf/<repo>/ to the dataset <repo>.
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import importlib.util
import json
import math
import re
import shutil
import struct
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np

HERE = Path(__file__).resolve().parent
CATALOG = HERE.parent / "ui" / "src" / "data" / "catalog_901.json"
PLAN = Path("/scratch/tsingh65/.agy/audits/takeover-2026-12-08/real-cells-plan.json")
WORK = Path("/scratch/tsingh65/cgm_work/data")
PY = "/scratch/tsingh65/cgm_work/envs/tng311/bin/python"
HF_BASE = re.compile(r"datasets/tanmay-starslab/([^/]+)/resolve/main/(.*)$")
SOURCE_ROOT_RE = re.compile(r"(/\S*?)/<id>")
SAFE_REPO_RE = re.compile(r"^[A-Za-z0-9._-]+$")
MAX_BYTES = 512 * 1024 * 1024  # MAX_HF_BODY_BYTES in cgs-server
BYTES_PER_CELL = 84  # measured, gas + element fractions + ne
CENTER_TOL_KPC = 0.01
SYNTHETIC_CODE = 9
HEADER = struct.Struct("<4sIQddddddII")
FLAG = dict(
    bfield=1 << 0, ne=1 << 1, sfr=1 << 2, dust=1 << 3, star_kin=1 << 4, bh=1 << 5, elem=1 << 6, hfrac=1 << 7,
    periodic=1 << 8, cosmo=1 << 9, vsys=1 << 10, basis=1 << 11, porigin=1 << 12, crop=1 << 13,
)


def load_builder():
    spec = importlib.util.spec_from_file_location("build_hosted_cells", HERE / "build_hosted_cells.py")
    if spec is None or spec.loader is None:
        raise RuntimeError(f"unable to load build_hosted_cells from {HERE}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 24), b""):
            h.update(chunk)
    return h.hexdigest()


def verify(gas: str, galaxy_json: str, half_kpc: float = 400.0) -> dict:
    """Raise AssertionError on any failed check; return the facts that passed."""
    if isinstance(half_kpc, bool):
        raise AssertionError("half_kpc must be finite and positive")
    try:
        half = float(half_kpc)
    except (TypeError, ValueError) as exc:
        raise AssertionError(f"invalid half_kpc: {exc}") from exc
    assert math.isfinite(half) and half > 0.0, "half_kpc must be finite and positive"
    try:
        gal = json.loads(Path(galaxy_json).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        raise AssertionError(f"invalid galaxy.json: {exc}") from exc
    if not isinstance(gal, dict):
        raise AssertionError("galaxy.json must be a JSON object")
    for req_key in ("center_kpc", "xhat", "yhat", "Lhat"):
        if req_key not in gal:
            raise AssertionError(f"galaxy.json missing required key {req_key!r}")
    try:
        center = np.asarray(gal["center_kpc"], dtype=float)
        want = np.asarray([gal["xhat"], gal["yhat"], gal["Lhat"]], dtype=float)
    except (TypeError, ValueError) as exc:
        raise AssertionError(f"invalid galaxy.json frame/centre: {exc}") from exc
    assert center.shape == (3,) and np.all(np.isfinite(center)), "invalid galaxy.json center_kpc"
    assert want.shape == (3, 3) and np.all(np.isfinite(want)), "invalid galaxy.json frame"
    assert np.allclose(want @ want.T, np.eye(3), atol=1e-5), "galaxy.json frame is not orthonormal"
    gas_path = Path(gas)
    try:
        if not gas_path.is_file():
            raise AssertionError(f"bundle is not a regular file: {gas}")
        size = gas_path.stat().st_size
    except OSError as exc:
        raise AssertionError(f"cannot stat bundle {gas}: {exc}") from exc
    try:
        fh = open(gas_path, "rb")
    except OSError as exc:
        raise AssertionError(f"cannot open bundle {gas}: {exc}") from exc
    with fh as f:
        hdr_bytes = f.read(HEADER.size)
        assert len(hdr_bytes) == HEADER.size, f"truncated CGS1 header ({len(hdr_bytes)} < {HEADER.size} B)"
        magic, ver, n, z, box_sz, cx, cy, cz, rvir, code, flags = HEADER.unpack(hdr_bytes)
        assert magic == b"CGS1" and 1 <= ver <= 4, f"bad magic/version {magic} {ver}"
        assert n > 0, "empty bundle"
        assert math.isfinite(z) and math.isfinite(box_sz) and math.isfinite(rvir), "non-finite CGS1 header scalar"
        assert code != SYNTHETIC_CODE, "Synthetic bundle"
        assert flags & FLAG["elem"] and flags & FLAG["hfrac"], "no tracked element fractions / X_H"
        assert not flags & (FLAG["bh"] | FLAG["star_kin"]), "stars or black holes present"
        assert size <= MAX_BYTES, f"{size} B exceeds the server cap"
        assert np.allclose([cx, cy, cz], center, atol=CENTER_TOL_KPC), "header centre != galaxy.json"
        # Trailers sit at the end in the order cosmology, vsys, basis, periodic origin, crop radius.
        tail = (8 if flags & FLAG["crop"] else 0) + (24 if flags & FLAG["porigin"] else 0)
        assert flags & FLAG["basis"], "no file_to_local_basis trailer"
        extra_cols = (
            (3 if flags & FLAG["bfield"] else 0)
            + (1 if flags & FLAG["ne"] else 0)
            + (1 if flags & FLAG["sfr"] else 0)
            + (1 if flags & FLAG["dust"] else 0)
            + 7
            + 1
        )
        cosmo_bytes = 24 if flags & FLAG["cosmo"] else 0
        vsys_bytes = 24 if flags & FLAG["vsys"] else 0
        min_size = HEADER.size + (12 + extra_cols) * n * 4 + 80 + cosmo_bytes + vsys_bytes + 72 + tail
        assert size >= min_size, f"truncated CGS1 bundle ({size} < {min_size} B)"
        f.seek(size - tail - 72)
        basis = np.array(struct.unpack("<9d", f.read(72))).reshape(3, 3)
        assert np.allclose(basis, want, atol=1e-6), "file_to_local_basis != [xhat; yhat; Lhat]"
        vsys = np.zeros(3)
        if flags & FLAG["vsys"]:
            f.seek(size - tail - 72 - 24)
            vsys = np.array(struct.unpack("<3d", f.read(24)))
        assert np.all(np.isfinite(vsys)) and not vsys.any(), (
            f"trailer vsys {vsys} != 0 (cells are already relative to SubhaloVel)"
        )
        f.seek(HEADER.size)
        raw_cols = np.fromfile(f, dtype="<f4", count=12 * n)
        assert raw_cols.size == 12 * n, f"truncated CGS1 columns ({raw_cols.size} < {12 * n})"
        cols = raw_cols.reshape(12, n)
    assert np.isfinite(cols).all(), "non-finite values in the first 12 columns"
    assert (cols[9] >= 0).all(), "negative hsml_kpc"
    pos = cols[:3].astype(np.float64)
    r = np.sqrt(pos[0] ** 2 + pos[1] ** 2 + pos[2] ** 2)
    assert np.isfinite(r).all(), "non-finite cell radius"
    # Cutouts keep every cell reaching into a cube (or sphere) of half-width 400 kpc about center_kpc in
    # box axes, so cell centres sit up to ~1.15 half (large TNG300 cells). Rotated back with the
    # galaxy.json frame they must stay within 1.25 half, and the extent must be centred on the origin;
    # a frame wrong by 46 degrees spreads them to 1.4 half.
    box = want.T @ pos
    hi, lo = box.max(axis=1), box.min(axis=1)
    # Slim sphere cutouts keep every cell with r - hsml < 400 kpc, so one coarse cell (Illustris-1
    # 347255: centre 539 kpc, hsml 140 kpc) can sit far outside 1.25 half yet still be legitimate.
    in_box = (hi <= 1.25 * half).all() and (lo >= -1.25 * half).all()
    in_sphere = (r - cols[9].astype(np.float64)).max() <= 1.01 * half
    assert in_box or in_sphere, f"cells outside the cutout: {lo} {hi}"
    assert (np.abs(hi + lo) / 2 < 0.25 * half).all(), f"extent not centred on center_kpc: {lo} {hi}"
    mass_sum = float(cols[10].astype(np.float64).sum())
    assert math.isfinite(mass_sum) and mass_sum > 0 and (cols[7] > 0).all(), "zero mass or non-positive T"
    mean_v = cols[3:6].astype(np.float64).mean(axis=1)
    assert np.all(np.isfinite(mean_v)), "non-finite mean velocity"
    return {
        "cells": int(n), "bytes": size, "code_id": int(code), "flags": int(flags), "rvir_kpc": rvir,
        "max_r_kpc": float(r.max()), "median_r_kpc": float(np.median(r)),
        "mean_v_kms": [float(x) for x in mean_v], "sha256": sha256(gas_path),
    }


def objects(suite_pat: str, plan: dict) -> list[dict]:
    if not isinstance(plan, dict) or not isinstance(plan.get("suites"), list):
        raise ValueError("plan must be a JSON object with a 'suites' list")
    suites = [s for s in plan["suites"] if s["scale"] == "CGM" and fnmatch.fnmatch(s["suite"], suite_pat)]
    if not suites:
        raise SystemExit(f"no CGM suite matches {suite_pat!r}")
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    out = []
    for s in suites:
        source = s.get("source")
        rm = SOURCE_ROOT_RE.match(source) if isinstance(source, str) else None
        if rm is None:
            raise ValueError(f"invalid suite source template: {source!r}")
        root = rm.group(1)
        for o in catalog:
            if o["scale"] != "CGM" or o["suite"] != s["suite"]:
                continue
            base_url = o.get("baseUrl")
            if not isinstance(base_url, str):
                raise ValueError(f"invalid baseUrl for object {o.get('rawId')!r}")
            parsed = urlsplit(base_url)
            m = HF_BASE.search(parsed.path)
            if not m:
                continue  # 488530 (baseUrl data/gal/): built and uploaded by hand to tng50-sub488530-viz
            if parsed.scheme and (parsed.scheme.lower() not in ("http", "https") or not parsed.netloc):
                raise ValueError(f"unsupported baseUrl for object {o.get('rawId')!r}: {base_url!r}")
            raw_id = o.get("rawId")
            if (
                not isinstance(raw_id, str)
                or not raw_id
                or raw_id in (".", "..")
                or "/" in raw_id
                or "\\" in raw_id
                or "\x00" in raw_id
            ):
                raise ValueError(f"invalid rawId: {raw_id!r}")
            repo, rel_path = m.group(1), m.group(2)
            if not SAFE_REPO_RE.fullmatch(repo) or repo in (".", "..") or ".." in repo:
                raise ValueError(f"invalid HF repo name: {repo!r}")
            if (
                "\\" in rel_path
                or "\x00" in rel_path
                or ".." in Path(rel_path).parts
                or (rel_path and not rel_path.endswith("/"))
            ):
                raise ValueError(f"invalid HF object path: {rel_path!r}")
            d = Path(root) / raw_id
            out.append({
                "id": raw_id, "suite": s["suite"], "repo": repo, "path": rel_path + "gas.cgs1",
                "cutout": str(d / "cutout_slim_R400.hdf5"), "galaxy": str(d / "galaxy.json"),
            })
    return out


def cell_count(cutout: str) -> int:
    import h5py

    with h5py.File(cutout, "r") as f:
        if "PartType0/Coordinates" not in f:
            raise ValueError(f"{cutout} missing PartType0/Coordinates")
        shape = f["PartType0/Coordinates"].shape
        if not shape or int(shape[0]) < 0:
            raise ValueError(f"{cutout} has invalid PartType0/Coordinates shape {shape}")
        return int(shape[0])


SBATCH = """#!/bin/bash
#SBATCH --job-name=cgs1-{tag}-{tier}
#SBATCH --partition=public
#SBATCH --qos=public
#SBATCH --cpus-per-task=2
#SBATCH --mem={mem}G
#SBATCH --time={time}
#SBATCH --array={array}%{conc}
#SBATCH --output={root}/logs/{tag}-{tier}-%A_%a.log
{py} {script} build {jobs} $SLURM_ARRAY_TASK_ID
"""


def plan(args) -> int:
    if args.limit is not None and args.limit <= 0:
        raise ValueError("--limit must be positive")
    plan_json = json.loads(Path(args.plan).read_text(encoding="utf-8"))
    objs = objects(args.suite, plan_json)
    if args.ids:
        want = {x.strip() for x in args.ids.split(",") if x.strip()}
        objs = [o for o in objs if o["id"] in want]
    skipped = []
    keep = []
    for o in objs:
        if not Path(o["cutout"]).is_file() or not Path(o["galaxy"]).is_file():
            skipped.append({**o, "why": "missing cutout or galaxy.json"})
            continue
        o["cells"] = cell_count(o["cutout"])
        if o["cells"] * BYTES_PER_CELL > 0.97 * MAX_BYTES:
            skipped.append({**o, "why": f"{o['cells'] * BYTES_PER_CELL / 2**20:.0f} MiB > server cap"})
            continue
        keep.append(o)
    if args.limit is not None:
        # Spread over the cell-count range instead of taking the first N.
        keep.sort(key=lambda o: o["cells"])
        keep = [keep[int(i * (len(keep) - 1) / max(args.limit - 1, 1))] for i in range(min(args.limit, len(keep)))]
    root = Path(args.root)
    (root / "logs").mkdir(parents=True, exist_ok=True)
    tag = re.sub(r"\W+", "", args.suite) or "suite"
    jobs = root / f"jobs_{tag}.json"
    jobs.write_text(json.dumps({"root": str(root), "jobs": keep, "skipped": skipped}, indent=1), encoding="utf-8")
    # Compute nodes do not see this clone (/tmp is node-local): run a snapshot of the three scripts.
    code = root / "code" / "scripts"
    code.mkdir(parents=True, exist_ok=True)
    for name in ("build_hosted_cells_batch.py", "build_hosted_cells.py", "hdf5_mmap_bridge.py"):
        shutil.copyfile(HERE / name, code / name)
    scripts = []
    for tier, sel, mem, time in (
        ("s", [i for i, o in enumerate(keep) if o["cells"] <= 1_000_000], 6, "00:30:00"),
        ("l", [i for i, o in enumerate(keep) if o["cells"] > 1_000_000], 14, "01:00:00"),
    ):
        if not sel:
            continue
        sb = root / f"build_{tag}_{tier}.sbatch"
        sb.write_text(
            SBATCH.format(
                tag=tag, tier=tier, mem=mem, time=time, array=",".join(map(str, sel)), conc=8, root=root, py=PY,
                script=code / "build_hosted_cells_batch.py", jobs=jobs,
            ),
            encoding="utf-8",
        )
        scripts.append(sb)
        if args.submit:
            print(subprocess.run(["sbatch", str(sb)], capture_output=True, text=True, check=True).stdout.strip())
    print(f"{len(keep)} jobs, {len(skipped)} skipped; {jobs}; sbatch: {[str(s) for s in scripts]}")
    for s in skipped:
        print("  skipped", s["id"], s["why"])
    return 0


def build(args) -> int:
    spec = json.loads(Path(args.jobs).read_text(encoding="utf-8"))
    if not isinstance(spec, dict) or not isinstance(spec.get("jobs"), list) or "root" not in spec:
        raise ValueError("jobs file must be a JSON object with 'root' and 'jobs'")
    idx = int(args.index)
    if idx < 0 or idx >= len(spec["jobs"]):
        raise ValueError(f"job index {idx} out of range (0..{len(spec['jobs']) - 1})")
    o = spec["jobs"][idx]
    hf_root = (Path(spec["root"]) / "hf").resolve()
    repo = o["repo"]
    if not isinstance(repo, str) or not SAFE_REPO_RE.fullmatch(repo) or repo in (".", "..") or ".." in repo:
        raise ValueError(f"invalid HF repo name: {repo!r}")
    out = (hf_root / repo / o["path"]).resolve()
    if not out.is_relative_to(hf_root):
        raise ValueError(f"job output path escapes staging root: {out}")
    out.unlink(missing_ok=True)
    info = load_builder().build_gas_only(o["cutout"], o["galaxy"], str(out))
    res = {**o, **verify(str(out), o["galaxy"]), "build": info}
    Path(str(out) + ".json").write_text(json.dumps(res, indent=1), encoding="utf-8")
    Path(str(out) + ".sha256").write_text(f"{res['sha256']}  gas.cgs1\n", encoding="utf-8")
    print(json.dumps({k: res[k] for k in ("id", "cells", "bytes", "sha256", "max_r_kpc")}))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan")
    p.add_argument("suite")
    p.add_argument("--plan", default=str(PLAN))
    p.add_argument("--ids")
    p.add_argument("--limit", type=int)
    p.add_argument("--root", help="default: <cgm_work>/data/cgs1_<suite>")
    p.add_argument("--submit", action="store_true")
    b = sub.add_parser("build")
    b.add_argument("jobs")
    b.add_argument("index")
    v = sub.add_parser("verify")
    v.add_argument("gas")
    v.add_argument("galaxy")
    a = ap.parse_args()
    try:
        if a.cmd == "plan":
            slug = re.sub(r"\W+", "_", a.suite.rstrip("*")).lower() or "suite"
            a.root = a.root or str(WORK / f"cgs1_{slug}")
            return plan(a)
        if a.cmd == "build":
            return build(a)
        print(json.dumps(verify(a.gas, a.galaxy), indent=1))
    except (OSError, ValueError, KeyError, RuntimeError, AssertionError, subprocess.SubprocessError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
