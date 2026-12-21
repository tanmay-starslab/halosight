#!/usr/bin/env python3
"""Check staged bundles end to end: POST /api/hosted/raycast on each against its library sightlines.

    verify_hosted_cells_raycast.py ROOT CACHE_DIR PORT [--rays 8] [--out report.json]

Start `cgs-server` yourself with CGS_BIND=127.0.0.1:PORT CGS_CACHE_DIR=CACHE_DIR (own port, own PID).
This script links every ROOT/hf/<repo>/... file into CACHE_DIR/hf/<repo>/resolve/main/..., where the
server looks for `<catalog baseUrl>gas.cgs1`, and posts with prefer_local so nothing is downloaded.

For every bundle it takes library sightlines of the same object (<cutout dir>/library/sightlines),
re-expresses their box-frame endpoints in the viewer frame (p = R (x - center_kpc), R = [xhat; yhat;
Lhat] of galaxy.json), clips the two-point ray to the 395 kpc the picker allows, casts it, and
compares log N per ion with the library's. Only rays the library does not extend beyond 395 kpc
(half_kpc <= 395) are unclipped; the others are compared too but reported separately, since gas
beyond the 400 kpc cutout is missing from the bundle. Fails if a response is not hosted_option_b,
synthetic, or without tracked element fractions.
"""

from __future__ import annotations

import argparse
import http.client
import json
import math
import os
import re
import shutil
import sys
import urllib.parse
from pathlib import Path
from typing import Any

import numpy as np

ORDER = ["HI", "OI", "MgII", "FeII", "SiII", "CII", "SiIII", "CIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII", "OVIII", "FeXVII"]
IONS = ["HI", "MgII", "SiII", "CII", "SiIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII"]
LIMIT_KPC = 395.0
DEFAULT_TIMEOUT_SECONDS = 600.0
MAX_RESPONSE_BYTES = 64 * 1024 * 1024  # 64 MiB
_MAX_ERROR_BODY_PREVIEW = 2048
_SENSITIVE_QUERY_KEYS = frozenset(
    {"token", "auth", "auth_token", "live_token", "api_key", "apikey", "key", "secret", "password"}
)
_SECRET_TOKEN_RE = re.compile(r"(?i)(Bearer\s+)[^\s\"',;]+|(\bhf_[A-Za-z0-9]{8,})")
_URL_IN_TEXT_RE = re.compile(r"(?:https?|wss?)://[^\s\"'<>]+")


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token!r}")


def _validate_port(port: int) -> int:
    if isinstance(port, bool) or not isinstance(port, int) or not (1 <= port <= 65535):
        raise ValueError(f"Invalid port {port!r}: must be an integer in 1..=65535")
    return port


def _validate_timeout(timeout: float) -> float:
    if isinstance(timeout, bool):
        raise ValueError(f"timeout must be a finite positive number, got {timeout!r}")
    try:
        val = float(timeout)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"timeout must be a finite positive number, got {timeout!r}") from exc
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"timeout must be a finite positive number, got {timeout!r}")
    return val


def _validate_path_component(value: str, field_name: str, *, allow_slash: bool = True) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"Invalid {field_name}: must be a non-empty string")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value):
        raise ValueError(f"Invalid {field_name}: control characters are not allowed")
    if "\\" in value or "?" in value or "#" in value:
        raise ValueError(f"Invalid {field_name}: unsafe URL characters are not allowed")
    if not allow_slash and "/" in value:
        raise ValueError(f"Invalid {field_name}: '/' is not allowed")
    if allow_slash and (value.startswith("/") or "//" in value):
        raise ValueError(f"Invalid {field_name}: leading or repeated '/' is not allowed")
    if ".." in value.split("/"):
        raise ValueError(f"Invalid {field_name}: path traversal segment '..' is not allowed")
    return value


def _redact_url(url: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError:
        return "<invalid-url>"
    netloc = parsed.netloc
    if "@" in netloc:
        netloc = "***@" + netloc.rsplit("@", 1)[1]
    query = parsed.query
    if query:
        pairs = urllib.parse.parse_qsl(query, keep_blank_values=True)
        query = urllib.parse.urlencode(
            [(k, "***" if k.lower() in _SENSITIVE_QUERY_KEYS else v) for k, v in pairs]
        )
    return urllib.parse.urlunsplit((parsed.scheme, netloc, parsed.path, query, ""))


def _redact_secrets(text: str) -> str:
    out = _URL_IN_TEXT_RE.sub(lambda m: _redact_url(m.group(0)), text)
    return _SECRET_TOKEN_RE.sub(lambda m: f"{m.group(1)}***" if m.group(1) else "hf_***", out)


def link_cache(root: Path, cache: Path) -> None:
    same_root = root.resolve() == cache.resolve()
    hf_root = root / "hf"
    for gas in sorted(hf_root.glob("*/**/gas.cgs1")):
        rel = gas.relative_to(hf_root)
        if len(rel.parts) < 2:
            continue
        if same_root and rel.parts[1:3] == ("resolve", "main"):
            continue
        dst = cache / "hf" / rel.parts[0] / "resolve" / "main" / Path(*rel.parts[1:])
        if gas.resolve() == dst.resolve():
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.unlink(missing_ok=True)
        try:
            os.link(gas, dst)
        except OSError:
            shutil.copyfile(gas, dst)


def clip(p0: np.ndarray, p1: np.ndarray, rad: float):
    """Part of segment p0-p1 inside the sphere of radius rad about the origin, or None."""
    if isinstance(rad, bool):
        return None
    try:
        rad_f = float(rad)
        p0 = np.asarray(p0, dtype=np.float64)
        p1 = np.asarray(p1, dtype=np.float64)
    except (TypeError, ValueError):
        return None
    if p0.shape != (3,) or p1.shape != (3,):
        return None
    if not (math.isfinite(rad_f) and rad_f > 0.0 and np.all(np.isfinite(p0)) and np.all(np.isfinite(p1))):
        return None
    d = p1 - p0
    a, b, c = float(d @ d), float(2 * p0 @ d), float(p0 @ p0 - rad_f**2)
    disc = b * b - 4 * a * c
    if a <= 0 or not np.isfinite(disc) or disc <= 0:
        return None
    t0, t1 = max(0.0, (-b - disc**0.5) / (2 * a)), min(1.0, (-b + disc**0.5) / (2 * a))
    return (p0 + t0 * d, p0 + t1 * d) if t1 > t0 else None


def post(port: int, body: dict, *, timeout: float = DEFAULT_TIMEOUT_SECONDS) -> dict:
    port_i = _validate_port(port)
    timeout_s = _validate_timeout(timeout)
    payload = json.dumps(body, allow_nan=False).encode("utf-8")
    target_url = f"http://127.0.0.1:{port_i}/api/hosted/raycast"
    parsed = urllib.parse.urlsplit(target_url)
    if parsed.scheme != "http" or parsed.hostname != "127.0.0.1":
        raise ValueError(f"Refusing non-loopback raycast URL: {_redact_url(target_url)!r}")
    conn = http.client.HTTPConnection("127.0.0.1", port_i, timeout=timeout_s)
    try:
        conn.request(
            "POST",
            "/api/hosted/raycast",
            body=payload,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
        )
        resp = conn.getresponse()
        raw = resp.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            raise ValueError(f"POST /api/hosted/raycast response exceeds {MAX_RESPONSE_BYTES} bytes limit")
        if resp.status >= 400:
            preview = _redact_secrets(raw[:_MAX_ERROR_BODY_PREVIEW].decode("utf-8", "replace"))
            raise RuntimeError(f"POST /api/hosted/raycast returned HTTP {resp.status}: {preview}")
        try:
            parsed_body = json.loads(raw.decode("utf-8"), parse_constant=_reject_json_constant)
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            raise RuntimeError(
                f"POST /api/hosted/raycast returned invalid JSON (HTTP {resp.status}): {_redact_secrets(str(exc))}"
            ) from exc
        if not isinstance(parsed_body, dict):
            raise RuntimeError("POST /api/hosted/raycast expected a JSON object response")
        return parsed_body
    finally:
        conn.close()


def check_object(
    rec: dict,
    port: int,
    nrays: int,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
) -> dict:
    if isinstance(nrays, bool) or not isinstance(nrays, int) or nrays < 0:
        raise ValueError(f"nrays must be a non-negative integer, got {nrays!r}")
    repo = _validate_path_component(rec["repo"], "repo", allow_slash=False)
    rec_path = _validate_path_component(rec["path"], "path")
    subpath = rec_path.rsplit("gas.cgs1", 1)[0]
    gal = json.loads(Path(rec["galaxy"]).read_text(encoding="utf-8"), parse_constant=_reject_json_constant)
    rot, cen = np.array([gal["xhat"], gal["yhat"], gal["Lhat"]]), np.array(gal["center_kpc"])
    sl = sorted((Path(rec["galaxy"]).parent / "library" / "sightlines").glob("*.npz"))
    cands = []
    for f in sl:
        with np.load(f, allow_pickle=False) as d:
            g = json.loads(str(d["geom"]), parse_constant=_reject_json_constant)
            seg = clip(rot @ (np.array(g["start_kpc"]) - cen), rot @ (np.array(g["end_kpc"]) - cen), LIMIT_KPC)
            if seg is None or np.linalg.norm(seg[1] - seg[0]) < 20:
                continue
            logn = {k: float(d[f"logN_{k}"]) for k in IONS if f"logN_{k}" in d}
        cands.append((g["half_kpc"] > LIMIT_KPC, g["half_kpc"], f, seg, logn))
    cands.sort(key=lambda c: (c[0], c[1]))
    rows = []
    for clipped, half, f, (p0, p1), lib in cands[:nrays]:
        body = {"object_id": "cgm-" + rec["id"], "base_url": f"https://huggingface.co/datasets/tanmay-starslab/{repo}/resolve/main/{subpath}",
                "p0": p0.tolist(), "p1": p1.tolist(), "num_samples": 2048, "ions": ["HI"], "hi_model": "cloudy",
                "include_flux_true": False, "include_flux_lsf": False, "include_absorbers": False, "prefer_local": True}
        r = post(port, body) if timeout == DEFAULT_TIMEOUT_SECONDS else post(port, body, timeout=timeout)
        if not isinstance(r, dict):
            raise ValueError(f"Expected dict raycast response for {rec['id']}, got {type(r).__name__}")
        if r.get("source") != "hosted_option_b" or r.get("synthetic") is not False:
            raise AssertionError((rec["id"], r.get("source"), r.get("synthetic")))
        if r.get("abundance_source") != "tracked_element_fractions":
            raise AssertionError(r.get("abundance_source"))
        cols = r.get("column_densities_cm2")
        if not isinstance(cols, list) or len(cols) != len(ORDER):
            raise ValueError(
                f"Expected {len(ORDER)} column_densities_cm2 entries for {rec['id']}, got {type(cols).__name__}"
            )
        hs = {}
        for k, v in zip(ORDER, cols):
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(float(v)):
                raise ValueError(f"Invalid column density for {k} in {rec['id']}: {v!r}")
            hs[k] = float(np.log10(max(float(v), 1e-30)))
        rows.append({"file": f.name, "clipped": bool(clipped), "half_kpc": half, "halosight": hs, "library": lib,
                     "cells": r.get("num_cells_intersected"), "hi_source": r.get("hi_source"), "cache": r.get("cache_status")})
    out = {"id": rec["id"], "suite": rec["suite"], "n_rays": len(rows), "ions": {}}
    for k in IONS:
        for tag, sel in (("unclipped", [r for r in rows if not r["clipped"]]), ("clipped", [r for r in rows if r["clipped"]])):
            dd = np.array([r["halosight"][k] - r["library"][k] for r in sel if r["library"].get(k, 0) > 12])
            if dd.size:
                out["ions"].setdefault(k, {})[tag] = {"n": int(dd.size), "median_dex": float(np.median(dd)), "max_abs_dex": float(np.abs(dd).max())}
    out["rows"] = rows
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("root")
    ap.add_argument("cache")
    ap.add_argument("port", type=int)
    ap.add_argument("--rays", type=int, default=8)
    ap.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_SECONDS)
    ap.add_argument("--out", default=None)
    a = ap.parse_args(argv)
    try:
        port = _validate_port(a.port)
        timeout = _validate_timeout(a.timeout)
        if a.rays < 0:
            raise ValueError(f"--rays must be non-negative, got {a.rays}")
        root = Path(a.root)
        if not root.is_dir():
            raise ValueError(f"root directory does not exist: {root}")
        out_path = Path(a.out) if a.out else root / "raycast_report.json"
        if out_path.is_symlink():
            raise ValueError(f"Refusing to write report through symlink: {out_path}")
    except ValueError as exc:
        print(f"ERROR: {_redact_secrets(str(exc))}", file=sys.stderr)
        return 2

    try:
        link_cache(root, Path(a.cache))
        reports = []
        for rec_path in sorted((root / "hf").glob("*/**/gas.cgs1.json")):
            rec = json.loads(rec_path.read_text(encoding="utf-8"), parse_constant=_reject_json_constant)
            rep = check_object(rec, port, a.rays, timeout=timeout)
            reports.append(rep)
            summ = {k: v.get("unclipped") or v.get("clipped") for k, v in rep["ions"].items()}
            print(rep["id"], rep["n_rays"], "rays;", {k: (v["n"], round(v["median_dex"], 2)) for k, v in summ.items() if v}, flush=True)
        if out_path.is_symlink():
            raise ValueError(f"Refusing to write report through symlink: {out_path}")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(reports, indent=1, allow_nan=False), encoding="utf-8")
        return 0
    except (
        OSError,
        json.JSONDecodeError,
        ValueError,
        RuntimeError,
        AssertionError,
        KeyError,
        TimeoutError,
        http.client.HTTPException,
    ) as exc:
        print(f"ERROR: {_redact_secrets(str(exc))}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
