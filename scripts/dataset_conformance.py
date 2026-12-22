#!/usr/bin/env python3
"""One conformance gate for every hosted dataset (scale x suite): nothing is lost when a dataset is added.

    python scripts/dataset_conformance.py --all                 # offline: registry vs catalog + committed fixtures (CI gate)
    python scripts/dataset_conformance.py cgm-tng50-1 --live --sample 3   # real Hugging Face data, 3 objects
    python scripts/dataset_conformance.py --all --live --sample 2 --report out.json
    python scripts/dataset_conformance.py --local DIR [--dataset ID]      # one staged object dir (upload gate)

data/dataset_registry.json declares, per dataset, each capability as `yes`, `no: reason` or `n/a: reason`. A capability
declared `yes` that fails, a capability missing from a record, a catalog suite without a record, or a record that is
incomplete exits 1. A `no` that turns out to be present is a WARN (update the registry). SKIP means the check needs a
running server (`--server URL`) or a flag; it is never counted as a pass. docs/ADDING_A_DATASET.md is the checklist.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / "data" / "dataset_registry.json"
CATALOG = ROOT / "ui" / "src" / "data" / "catalog_901.json"
FIXTURES = ROOT / "scripts" / "tests" / "fixtures" / "conformance"
CAPS = ["viz_cubes_gas", "viz_cubes_stars", "star_gzip_fallback", "dust_alpha", "cell_bundles", "bricked", "native_pack",
        "maps_hosted_cells", "sightlines_hosted_raycast", "star_dm_particles"]
RECORD_KEYS = ["id", "scale", "suite", "hf_repos", "object_count", "capabilities", "licence_key", "atlas_parity", "decisions"]
NEEDS_SERVER = {"maps_hosted_cells", "sightlines_hosted_raycast", "star_dm_particles", "native_pack"}   # no offline fixture can run these
SIZE_CLASSES = [(10e6, "small"), (200e6, "medium"), (1e9, "large")]   # bytes: one in-memory CGS1 bundle up to large; above that needs bricks

sys.path.insert(0, str(Path(__file__).resolve().parent))


# ---------------------------------------------------------------- sources: an http base URL or a local directory
class Src:
    def __init__(self, base: str | Path):
        self.local = not str(base).startswith("http")
        self.base = Path(base) if self.local else str(base).rstrip("/") + "/"

    def head(self, rel: str) -> tuple[int, int | None, str | None]:
        """(status, bytes, sha256 attested by the host or None). Status 200 means present."""
        if self.local:
            p = self.base / rel
            return (200, p.stat().st_size, None) if p.is_file() else (404, None, None)
        s, h = _http(self.base + rel, "HEAD")
        size = h.get("x-linked-size") or h.get("content-length")
        etag = (h.get("x-linked-etag") or "").strip('"')
        return (200 if s in (200, 302) else s), int(size) if size else None, etag if len(etag) == 64 else None

    def get(self, rel: str) -> bytes | None:
        if self.local:
            p = self.base / rel
            return p.read_bytes() if p.is_file() else None
        s, _, body = _http_get(self.base + rel)
        return body if s == 200 else None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def _http(url: str, method: str) -> tuple[int, dict]:
    opener = urllib.request.build_opener(_NoRedirect)
    for attempt in range(4):
        try:
            with opener.open(urllib.request.Request(url, method=method, headers={"User-Agent": "halosight-conformance"}), timeout=40) as r:
                return r.status, {k.lower(): v for k, v in r.headers.items()}
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 307, 308):
                return 302, {k.lower(): v for k, v in e.headers.items()}
            if e.code in (429, 500, 502, 503):
                time.sleep(2 * (attempt + 1))
                continue
            return e.code, {}
        except Exception:  # noqa: BLE001 network hiccup: retry, then report as status 0
            time.sleep(2 * (attempt + 1))
    return 0, {}


def _http_get(url: str) -> tuple[int, dict, bytes]:
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "halosight-conformance"}), timeout=120) as r:
                return r.status, {}, r.read()
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503):
                time.sleep(2 * (attempt + 1))
                continue
            return e.code, {}, b""
        except Exception:  # noqa: BLE001
            time.sleep(2 * (attempt + 1))
    return 0, {}, b""


# ---------------------------------------------------------------- registry and catalog
def parse_cap(v) -> tuple[str, str]:
    """'yes' | 'no: reason' | 'n/a: reason' -> (kind, reason); kind 'bad' when malformed."""
    if v == "yes":
        return "yes", ""
    if isinstance(v, str):
        for kind, pre in (("no", "no:"), ("na", "n/a:")):
            if v.startswith(pre) and v[len(pre):].strip():
                return kind, v[len(pre):].strip()
    return "bad", str(v)


def load_registry(path: Path = REGISTRY) -> dict:
    return json.loads(path.read_text())


def all_records(reg: dict) -> list[dict]:
    return list(reg.get("datasets", [])) + list(reg.get("standalone_datasets", []))


def find_record(reg: dict, dataset_id: str) -> dict | None:
    return next((r for r in all_records(reg) if r.get("id") == dataset_id), None)


def catalog_groups() -> dict[tuple[str, str], list[dict]]:
    g: dict[tuple[str, str], list[dict]] = {}
    for o in json.loads(CATALOG.read_text()):
        g.setdefault((o["scale"], o["suite"]), []).append(o)
    return g


def registry_problems(reg: dict, catalog: dict | None = None, licence_text: str | None = None) -> list[str]:
    """Every record complete, every catalog suite recorded, declared capabilities self-consistent."""
    errs: list[str] = []
    catalog = catalog_groups() if catalog is None else catalog
    lic = (ROOT / "USEOFDATA.md").read_text().lower() if licence_text is None else licence_text.lower()
    lic = lic[lic.find("## 7. data-use terms"):] if "## 7. data-use terms" in lic else lic  # the sourced terms, not the citation tables
    live_ids = {g["dataset"] for g in json.loads((FIXTURES.parent / "atlas_parity_live" / "galaxies.json").read_text())["galaxies"]}
    seen_ids: set[str] = set()
    seen_keys: set[tuple] = set()
    seen_catalog: set[tuple] = set()
    for section, is_catalog in (("datasets", True), ("standalone_datasets", False)):
        for r in reg.get(section, []):
            rid = r.get("id", "?")
            if rid in seen_ids:
                errs.append(f"{rid}: duplicate record id")
            seen_ids.add(rid)
            for k in RECORD_KEYS:
                if k not in r:
                    errs.append(f"{rid}: record lacks '{k}'")
            if "hf_repos" in r and (not isinstance(r["hf_repos"], list) or not r["hf_repos"]):
                errs.append(f"{rid}: hf_repos must be a non-empty list")
            caps = r.get("capabilities", {})
            for c in CAPS:
                if c not in caps:
                    errs.append(f"{rid}: capability '{c}' missing from the record")
                elif parse_cap(caps[c])[0] == "bad":
                    errs.append(f"{rid}: capability '{c}' must be 'yes', 'no: reason' or 'n/a: reason', got {caps[c]!r}")
            for c in caps:
                if c not in CAPS:
                    errs.append(f"{rid}: unknown capability '{c}'")
            yes = {c for c in CAPS if parse_cap(caps.get(c))[0] == "yes"}
            for c, need in (("star_gzip_fallback", {"viz_cubes_stars"}), ("dust_alpha", {"viz_cubes_stars"}),
                            ("maps_hosted_cells", {"cell_bundles", "bricked"}), ("sightlines_hosted_raycast", {"cell_bundles", "bricked"})):
                if c in yes and not (need & yes):
                    errs.append(f"{rid}: '{c}' is yes but none of {sorted(need)} is")
            if r.get("licence_key") and r["licence_key"].lower() not in lic:
                errs.append(f"{rid}: licence_key '{r['licence_key']}' has no entry in USEOFDATA.md Section 7")
            ap = r.get("atlas_parity", "")
            if not ((ap.startswith("none:") and ap[5:].strip()) or (ap.startswith("fixture:") and (ROOT / "scripts" / "tests" / "fixtures" / ap[8:]).is_dir())
                    or (ap == "live:atlas_parity_live" and rid in live_ids)):
                errs.append(f"{rid}: atlas_parity must be 'fixture:<dir under scripts/tests/fixtures>', 'live:atlas_parity_live' (the dataset has a galaxy in "
                            f"scripts/tests/fixtures/atlas_parity_live/galaxies.json) or 'none: reason', got {ap!r}")
            if not r.get("decisions"):
                errs.append(f"{rid}: decisions is empty (link the owner decision or write 'none: reason')")
            key = (r.get("scale"), r.get("suite"))
            if key in seen_keys:
                errs.append(f"{rid}: duplicate record for {key}")
            seen_keys.add(key)
            if is_catalog:
                seen_catalog.add(key)
                if key in catalog and r.get("object_count") != len(catalog[key]):
                    errs.append(f"{rid}: object_count {r.get('object_count')} but the catalog has {len(catalog[key])}")
                if key in catalog and "bundles" in r:   # a catalog record that lists bundles lists exactly its catalog objects
                    want, have = sorted(c.get("rawId", "") for c in catalog[key]), sorted(b.get("object_id", "") for b in r["bundles"])
                    if want != have:
                        errs.append(f"{rid}: bundles {have} do not match the catalog objects {want}")
                if key not in catalog:
                    errs.append(f"{rid}: no catalog objects for {key} (stale record?)")
            else:
                if key in catalog:
                    errs.append(f"{rid}: standalone record has catalog objects for {key} (move to 'datasets')")
                if "bundles" in r:
                    bundles = r["bundles"]
                    if not isinstance(bundles, list) or r.get("object_count") != len(bundles):
                        n_b = len(bundles) if isinstance(bundles, list) else "not a list"
                        errs.append(f"{rid}: object_count {r.get('object_count')} does not match bundles ({n_b})")
                    if isinstance(bundles, list):
                        for b in bundles:
                            if not b.get("object_id") or not b.get("gas_cgs1_path"):
                                errs.append(f"{rid}: standalone bundle lacks object_id or gas_cgs1_path")
    # Retired records (removed from the app, data kept on the host): no catalog objects, no id shared with a live record.
    for r in reg.get("retired_datasets", []):
        rid = r.get("id", "?")
        for k in ("id", "scale", "suite", "hf_repos", "retired", "reason", "decisions"):
            if not r.get(k):
                errs.append(f"{rid}: retired record lacks '{k}'")
        if rid in seen_ids:
            errs.append(f"{rid}: retired record shares its id with a live record")
        if (r.get("scale"), r.get("suite")) in catalog:
            errs.append(f"{rid}: retired record still has catalog objects (remove them or un-retire the record)")
    for key, objs in catalog.items():
        if key not in seen_catalog:
            errs.append(f"catalog suite {key} ({len(objs)} objects) has no registry record")
    return errs


# ---------------------------------------------------------------- checks (the single list)
def validate_manifest(man_text: str) -> tuple[bool, str]:
    node = shutil.which("node")
    if not node:
        return False, "node not found (the viewer validator runs in node)"
    p = subprocess.run([node, str(ROOT / "scripts" / "_validate_manifest.mjs")], input=man_text, capture_output=True, text=True)
    warn = " ".join(p.stderr.split())[:160]
    return p.returncode == 0, (p.stdout.strip() or p.stderr.strip())[:300] + (f" [{warn}]" if warn and p.returncode == 0 else "")


def size_class(n: int | None) -> str:
    if n is None:
        return "unknown size"
    for lim, name in SIZE_CLASSES:
        if n <= lim:
            return name
    return "oversize (needs bricks)"


def atlas_to_raw_exact(parts_bytes: list[bytes], n: int) -> bytes:
    import numpy as np
    from PIL import Image

    from make_star_gz import atlas_to_raw
    parts = [np.array(Image.open(io.BytesIO(b)).convert("RGBA")) for b in parts_bytes]
    return atlas_to_raw(parts, n).tobytes()


def smallest_star_level(man: dict) -> str:
    cubes = man["stars"]["cubes"]
    return min(cubes, key=lambda lv: man["levels"][lv]["n"])


class Obj:
    """One object: its viz folder (manifest, cubes) and its cells folder (gas.cgs1, bricks)."""

    def __init__(self, name: str, viz: Src | None, cells: Src | None, manifest_name: str = "manifest_v2.json",
                 cells_base_url: str | None = None, bundle_bytes: int | None = None, bundle_sha256: str | None = None):
        self.name, self.viz, self.cells, self.manifest_name, self.cells_base_url = name, viz, cells, manifest_name, cells_base_url
        self.bundle_bytes, self.bundle_sha256 = bundle_bytes, bundle_sha256
        self.man_text = viz.get(manifest_name) if viz is not None else None
        self.man = json.loads(self.man_text) if self.man_text else None
        self._decoded: dict = {}

    def star_raw(self, how: str) -> tuple[bytes | None, str]:
        """Decoded raw star bytes of the smallest level via 'gz' or 'webp' (cached) and the level key."""
        lv = smallest_star_level(self.man)
        if (lv, how) not in self._decoded:
            c, n = self.man["stars"]["cubes"][lv], self.man["levels"][lv]["n"]
            if how == "gz":
                b = self.viz.get(c["gz"]["path"]) if c.get("gz") else None
                self._decoded[(lv, how)] = gzip.decompress(b) if b else None
            else:
                parts = [self.viz.get(p) for p in c["webp"]["paths"]]
                self._decoded[(lv, how)] = None if any(p is None for p in parts) else atlas_to_raw_exact(parts, n)
        return self._decoded[(lv, how)], lv


def _present(viz: Src, paths: list[str]) -> list[str]:
    return [p for p in paths if viz.head(p)[0] != 200]   # returns the MISSING ones


def chk_viz_cubes_gas(o: Obj, ctx) -> tuple[str, str]:
    g, miss, nogz = o.man["gas"], [], []
    for fk, f in g["fields"].items():
        for lk in (g["levels"] if fk == "nH" else g["levels"][:1]):
            c = f["cubes"][lk]
            miss += _present(o.viz, (c.get("webp") or {}).get("paths", []))
            nogz += _present(o.viz, [c["gz"]["path"]] if c.get("gz") else [])
    if miss:
        return "FAIL", f"{len(miss)} gas WebP parts missing, first {miss[0]}"
    return ("WARN", f"WebP parts present, {len(nogz)} gas .u8.gz fallbacks missing") if nogz else ("PASS", "nH all levels, every field at L0")


def chk_viz_cubes_stars(o: Obj, ctx) -> tuple[str, str]:
    miss = []
    for c in o.man["stars"]["cubes"].values():
        miss += _present(o.viz, (c.get("webp") or {}).get("paths", []))
    if miss:
        return "FAIL", f"{len(miss)} star WebP parts missing, first {miss[0]}"
    raw, lv = o.star_raw("webp")                          # per object: each object's own bytes must decode to its raw_sha256
    c = o.man["stars"]["cubes"][lv]
    if raw is None or hashlib.sha256(raw).hexdigest() != c["raw_sha256"]:
        return "FAIL", f"lossless WebP decode of {lv} does not match raw_sha256"
    return "PASS", f"parts present, {lv} WebP decode exact"


def chk_star_gzip_fallback(o: Obj, ctx) -> tuple[str, str]:
    cubes = o.man["stars"]["cubes"]
    miss = _present(o.viz, [c["gz"]["path"] for c in cubes.values() if c.get("gz")])
    if len(cubes) and (miss or any(not c.get("gz") for c in cubes.values())):
        return "FAIL", f"{len(miss) or len(cubes)} of {len(cubes)} star .rgba.gz files missing or unlisted"
    raw, lv = o.star_raw("gz")
    c = cubes[lv]
    if raw is None or len(raw) != c["raw_bytes"] or hashlib.sha256(raw).hexdigest() != c["raw_sha256"]:
        return "FAIL", f"{lv} gzip decode does not match raw_sha256"
    return "PASS", f"{len(cubes)} files, {lv} decode exact"


def chk_dust_alpha(o: Obj, ctx) -> tuple[str, str]:
    for how in ("gz", "webp"):
        raw, lv = o.star_raw(how)
        if raw is not None:
            break
    else:
        return "FAIL", "no star bytes to read alpha from"
    import numpy as np
    a = np.frombuffer(raw, np.uint8)[3::4]
    frac = float(((a > 0) & (a < 255)).mean())
    return ("PASS", f"{lv}: {100 * frac:.2f}% of voxels carry dust alpha") if frac > 0 else ("FAIL", f"{lv}: alpha only 0 or 255, no dust")


def chk_cell_bundles(o: Obj, ctx) -> tuple[str, str]:
    if o.cells is None:
        return "FAIL", "no cells location for this object"
    s, size, etag = o.cells.head("gas.cgs1")
    if s != 200 or not size:
        return "FAIL", f"gas.cgs1 HTTP {s}"
    if o.bundle_bytes is not None and size != o.bundle_bytes:
        return "FAIL", f"gas.cgs1 bytes {size} != expected {o.bundle_bytes}"
    if o.bundle_sha256 and etag and etag != o.bundle_sha256:
        return "FAIL", f"gas.cgs1 sha256 {etag[:12]} != expected {o.bundle_sha256[:12]}"
    if o.cells.local:
        rec = o.cells.get("gas.cgs1.json")
        if rec:
            rec = json.loads(rec)
            h = hashlib.sha256(o.cells.get("gas.cgs1")).hexdigest()
            if h != rec["sha256"] or size != rec["bytes"]:
                return "FAIL", "gas.cgs1 does not match its gas.cgs1.json record (sha256 or bytes)"
    key = re.sub(r"^.*?/datasets/[^/]+/", "", o.cells.base).replace("/resolve/main/", "/") + "gas.cgs1" if not o.cells.local else ""
    um = ctx.get("upload_manifest", {}).get(key)
    if um and etag and um["sha256"] != etag:
        return "FAIL", "host sha256 differs from the upload manifest"
    return "PASS", f"{size / 1e6:.1f} MB {size_class(size)}" + (", sha256 " + etag[:12] if etag else "")


def chk_bricked(o: Obj, ctx) -> tuple[str, str]:
    if o.cells is None:
        return "FAIL", "no cells location for this object"
    miss = _present(o.cells, ["gas.cgsb.json", "gas.cgsb", "gas.cgsb-idx"])
    if miss:
        return "FAIL", f"missing {', '.join(miss)}"
    meta = json.loads(o.cells.get("gas.cgsb.json") or b"{}")
    return ("PASS", "gas.cgsb + idx + json") if str(meta.get("schema", "")).startswith("cgs-bricked/") else ("FAIL", "gas.cgsb.json has no cgs-bricked schema")


def chk_native_pack(o: Obj, ctx) -> tuple[str, str]:
    if o.cells is None:
        return "FAIL", "no cells location for this object"
    miss = _present(o.cells, ["gas.cgsn", "gas.cgs-idx", "pack.json"])
    return ("FAIL", f"missing {', '.join(miss)}") if miss else ("PASS", "native pack files present")


def _post(server: str, path: str, body: dict | None):
    req = urllib.request.Request(server.rstrip("/") + path, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, {}


def chk_sightlines_hosted_raycast(o: Obj, ctx) -> tuple[str, str]:
    if not ctx.get("server"):
        return "SKIP", "needs --server URL"
    s, r = _post(ctx["server"], "/api/hosted/raycast", {"object_id": o.name, "base_url": o.cells_base_url, "p0": [-150, 0, 0], "p1": [150, 0, 0],
                                                       "num_samples": 512, "ions": ["HI"], "hi_model": "cloudy", "include_flux_true": False,
                                                       "include_flux_lsf": False, "include_absorbers": False})
    if s != 200 or r.get("source") != "hosted_option_b" or r.get("synthetic") is not False:
        return "FAIL", f"HTTP {s}, source {r.get('source')}, synthetic {r.get('synthetic')}"
    return "PASS", f"hosted_option_b, {r.get('num_cells_intersected')} cells, {r.get('cache_status')}"


def chk_maps_hosted_cells(o: Obj, ctx) -> tuple[str, str]:
    if not ctx.get("server"):
        return "SKIP", "needs --server URL"
    try:
        with urllib.request.urlopen(ctx["server"].rstrip("/") + "/api/maps/limits", timeout=60) as r:
            lim = json.loads(r.read())
    except Exception as e:  # noqa: BLE001
        return "FAIL", f"/api/maps/limits: {e}"
    if "hosted_cells" not in lim:
        return "SKIP", "hires-maps API not present on this server (no 'hosted_cells' in /api/maps/limits)"
    return "SKIP", "hosted_cells API present but no per-object smoke is defined yet; extend this check with the hires-maps contract"


def chk_star_dm_particles(o: Obj, ctx) -> tuple[str, str]:
    return "SKIP", "no hosted star or dark-matter particle tables exist to check"


CHECKS = {   # capability -> check; manifest_valid always runs first
    "viz_cubes_gas": chk_viz_cubes_gas, "viz_cubes_stars": chk_viz_cubes_stars, "star_gzip_fallback": chk_star_gzip_fallback,
    "dust_alpha": chk_dust_alpha, "cell_bundles": chk_cell_bundles, "bricked": chk_bricked, "native_pack": chk_native_pack,
    "maps_hosted_cells": chk_maps_hosted_cells, "sightlines_hosted_raycast": chk_sightlines_hosted_raycast, "star_dm_particles": chk_star_dm_particles,
}
assert list(CHECKS) == CAPS


def run_object(o: Obj, caps: dict, ctx: dict) -> dict[str, tuple[str, str]]:
    """capability -> (PASS|FAIL|WARN|SKIP|DECL, detail). DECL: declared no or n/a and absent, as declared."""
    out: dict[str, tuple[str, str]] = {}
    viz_caps = ("viz_cubes_gas", "viz_cubes_stars", "star_gzip_fallback", "dust_alpha")
    needs_manifest = any(parse_cap(caps[c])[0] == "yes" for c in viz_caps)
    if o.man is None and needs_manifest:
        return {"manifest": ("FAIL", f"{o.manifest_name} not found")} | {c: ("FAIL", "no manifest") for c in CAPS if parse_cap(caps[c])[0] == "yes"}
    if o.man is not None:
        ok, msg = validate_manifest(o.man_text.decode() if isinstance(o.man_text, bytes) else o.man_text)
        out["manifest"] = ("PASS" if ok else "FAIL", msg)
    else:
        ok = False
        out["manifest"] = ("DECL", "no viz cubes")
    for cap, fn in CHECKS.items():
        kind, reason = parse_cap(caps[cap])
        if kind == "yes":
            try:
                out[cap] = fn(o, ctx) if ok or cap not in viz_caps else ("FAIL", "manifest invalid")
            except Exception as e:  # noqa: BLE001 a check that cannot run is a failure, not a pass
                out[cap] = ("FAIL", f"{type(e).__name__}: {e}")
        elif cap == "star_gzip_fallback" and ok:   # the one declared-absent gap that must be re-checked: a present fallback means the registry is stale
            listed = [c["gz"]["path"] for c in o.man["stars"]["cubes"].values() if c.get("gz")]
            miss = _present(o.viz, listed)   # a gas-only object lists no star cube at all: nothing to be stale about
            out[cap] = ("DECL", f"declared absent: {reason}") if miss or not listed else ("WARN", "gzip copies are present but declared 'no': update the registry")
        else:
            out[cap] = ("DECL", f"{kind}: {reason}")
    return out


# ---------------------------------------------------------------- objects of a dataset
def catalog_object(rec: dict, o: dict) -> Obj:
    ov = rec.get("object_overrides", {}).get(o["id"], {})
    viz = ov.get("viz_base") or (o["vizUrl"].replace("{id}", o["rawId"]) if o.get("vizUrl") else None)
    if viz is None and o["baseUrl"].startswith("http"):
        viz = o["baseUrl"] + "viz/"
    if viz is None:
        raise SystemExit(f"{o['id']}: no hosted viz URL; add object_overrides.{o['id']}.viz_base to the registry record")
    cells = ov.get("cells_base") or (o["baseUrl"] if o["baseUrl"].startswith("http") else None)
    # A record that lists its bundles (the ISM real-cell families) pins the size and sha256 of each object's gas.cgs1.
    b = next((b for b in rec.get("bundles", []) if b.get("object_id") == o.get("rawId")), {})
    return Obj(o["id"], Src(viz), Src(cells) if cells else None, cells_base_url=cells,
               bundle_bytes=b.get("gas_cgs1_bytes"), bundle_sha256=b.get("gas_cgs1_sha256"))


def standalone_object(rec: dict, b: dict) -> Obj:
    oid = b["object_id"]
    ov = rec.get("object_overrides", {}).get(oid, {})
    hf_base = f"https://huggingface.co/datasets/{rec['hf_repos'][0]}/resolve/main/"
    gas_path = b.get("gas_cgs1_path", f"{oid}/gas.cgs1")
    rel_dir = gas_path.rsplit("/", 1)[0] + "/" if "/" in gas_path else ""
    cells = ov.get("cells_base") or (hf_base + rel_dir)
    viz = ov.get("viz_base")
    return Obj(
        oid,
        Src(viz) if viz else None,
        Src(cells),
        cells_base_url=cells,
        bundle_bytes=b.get("gas_cgs1_bytes"),
        bundle_sha256=b.get("gas_cgs1_sha256"),
    )


def pick(objs: list[dict], n: int) -> list[dict]:
    if n >= len(objs):
        return objs
    idx = sorted({round(i * (len(objs) - 1) / max(n - 1, 1)) for i in range(n)})
    return [objs[i] for i in idx]


def fixture_obj(d: Path) -> Obj:
    cells = d / "cells" if (d / "cells").is_dir() or not (d / "gas.cgs1").is_file() else d
    return Obj(d.name, Src(d / "viz"), Src(cells))


def offline(reg: dict, ctx: dict) -> tuple[list[str], dict]:
    """Registry vs catalog, then every committed fixture against its own declared capabilities. A capability some dataset
    declares yes must be exercised (PASS) by at least one fixture, so a 'yes' can never rest on a check nobody has run."""
    errs = registry_problems(reg)
    results: dict = {}
    covered: set[str] = set()
    for fx in reg.get("fixtures", []):
        d = FIXTURES / fx["dir"]
        if not d.is_dir():
            errs.append(f"fixture {fx['id']}: directory {d.relative_to(ROOT)} not found")
            continue
        if [c for c in CAPS if c not in fx["capabilities"]]:
            errs.append(f"fixture {fx['id']}: capabilities incomplete")
            continue
        res = run_object(fixture_obj(d), fx["capabilities"], ctx)
        results[f"fixture:{fx['id']}"] = {d.name: res}
        covered |= {c for c, (s, _) in res.items() if s == "PASS"}
        errs += [f"fixture {fx['id']}: {c} {s} {m}" for c, (s, m) in res.items() if s == "FAIL"]
    declared = {c for r in all_records(reg) for c in CAPS if parse_cap(r["capabilities"].get(c))[0] == "yes"}
    for c in sorted(declared - covered - NEEDS_SERVER):
        errs.append(f"capability '{c}' is declared yes by a dataset but no committed fixture exercises it")
    return errs, results


def live(reg: dict, ids: list[str], sample: int, ctx: dict) -> tuple[list[str], dict]:
    errs: list[str] = []
    results: dict = {}
    groups = catalog_groups()
    for rec in reg.get("datasets", []):
        if ids and rec["id"] not in ids:
            continue
        objs = pick([o for o in groups[(rec["scale"], rec["suite"])] if o["id"] not in rec.get("exclude_objects", {})], sample)
        results[rec["id"]] = {}
        for o in objs:
            res = run_object(catalog_object(rec, o), rec["capabilities"], ctx)
            results[rec["id"]][o["id"]] = res
            errs += [f"{rec['id']} {o['id']}: {c} {m}" for c, (s, m) in res.items() if s == "FAIL"]
    for rec in reg.get("standalone_datasets", []):
        if ids and rec["id"] not in ids:
            continue
        bundles = pick(rec.get("bundles", []), sample)
        results[rec["id"]] = {}
        for b in bundles:
            oid = b["object_id"]
            res = run_object(standalone_object(rec, b), rec["capabilities"], ctx)
            results[rec["id"]][oid] = res
            errs += [f"{rec['id']} {oid}: {c} {m}" for c, (s, m) in res.items() if s == "FAIL"]
    return errs, results


def local_object(d: Path, rec: dict | None) -> tuple[list[str], dict]:
    """Upload gate: the staged object dir (viz/ + optional cells/) against its registry record (or all-yes for viz when no record)."""
    caps = rec["capabilities"] if rec else {c: ("yes" if c in ("viz_cubes_gas", "viz_cubes_stars", "star_gzip_fallback") else "n/a: no registry record") for c in CAPS}
    res = run_object(fixture_obj(d), caps, {})
    return [f"{c} {m}" for c, (s, m) in res.items() if s == "FAIL"], res


def require_conformance(staged: Path, dataset_id: str | None, skip: bool) -> None:
    """Called by the upload scripts before any manifest goes out. Exits unless the staged object passes (or --skip-conformance, loudly)."""
    if skip:
        print("WARNING: --skip-conformance: the staged object was NOT checked. A bad manifest can break the viewer for every user of this dataset.", file=sys.stderr)
        return
    rec = find_record(load_registry(), dataset_id) if dataset_id else None
    if dataset_id and rec is None:
        raise SystemExit(f"dataset '{dataset_id}' has no record in data/dataset_registry.json: add one first (docs/ADDING_A_DATASET.md)")
    errs, res = local_object(staged, rec)
    print_matrix({dataset_id or "staged": {str(staged): res}})
    if errs:
        raise SystemExit("conformance failed, nothing uploaded:\n  " + "\n  ".join(errs))


def require_registered_repo(repo: str, skip: bool) -> None:
    """Upload gate for scripts that have no manifest to validate (bundles, packs): the target repo must belong to a registry record."""
    if skip:
        print("WARNING: --skip-conformance: the target repo was NOT checked against data/dataset_registry.json.", file=sys.stderr)
        return
    full = repo if "/" in repo else f"tanmay-starslab/{repo}"
    if not any(full in r["hf_repos"] for r in all_records(load_registry())):
        raise SystemExit(f"{full} is in no record's hf_repos in data/dataset_registry.json: register the dataset first (docs/ADDING_A_DATASET.md)")


# ---------------------------------------------------------------- output
def print_matrix(results: dict) -> None:
    cols = ["manifest"] + CAPS
    print(f"{'dataset / object':44s} " + " ".join(f"{c[:9]:>9s}" for c in cols))
    for ds, objs in results.items():
        for ob, res in objs.items():
            print(f"{(ds + ' ' + ob)[:44]:44s} " + " ".join(f"{res.get(c, ('-', ''))[0]:>9s}" for c in cols))
            for c, (s, m) in res.items():
                if s in ("FAIL", "WARN"):
                    print(f"    {s} {c}: {m}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("dataset", nargs="?")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--live", action="store_true", help="check real Hugging Face data instead of the committed fixtures")
    ap.add_argument("--sample", type=int, default=2, help="objects per dataset in --live mode")
    ap.add_argument("--local", type=Path, help="check one staged object dir (viz/ and optional cells/)")
    ap.add_argument("--server", help="running cgs-server URL for the raycast and maps checks")
    ap.add_argument("--upload-manifest", type=Path, help="upload_hosted_cells.py upload_manifest.json to compare bundle sha256 against")
    ap.add_argument("--report", type=Path, help="write the results as JSON")
    a = ap.parse_args(argv)
    reg = load_registry()
    ctx: dict = {"server": a.server}
    if a.upload_manifest:
        ctx["upload_manifest"] = json.loads(a.upload_manifest.read_text())
    if a.local:
        rec = find_record(reg, a.dataset) if a.dataset else None
        errs, res = local_object(a.local, rec)
        results = {a.dataset or "staged": {str(a.local): res}}
    elif a.live:
        if not (a.all or a.dataset):
            ap.error("--live needs a dataset id or --all")
        errs = registry_problems(reg)
        e2, results = live(reg, [a.dataset] if a.dataset else [], a.sample, ctx)
        errs += e2
    else:
        errs, results = offline(reg, ctx)
        if a.dataset:
            errs = [e for e in errs if e.startswith(a.dataset) or e.startswith("capability")]
    print_matrix(results)
    if a.report:
        a.report.write_text(json.dumps({"errors": errs, "results": results}, indent=1))
    n = sum(len(o) for o in results.values())
    n_standalone = len(reg.get("standalone_datasets", []))
    standalone_note = f" (+{n_standalone} standalone)" if n_standalone else ""
    print(f"\n{len(reg['datasets'])} datasets{standalone_note} in the registry, {n} object checks, {len(errs)} undeclared gaps")
    for e in errs:
        print("  FAIL", e)
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
