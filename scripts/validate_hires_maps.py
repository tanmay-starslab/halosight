#!/usr/bin/env python3
"""Independent validation of hosted-cell 2D maps through the server HTTP API (stdlib + numpy; temet only for `temet` and `cap`).

Nothing here imports product code. The reference is the CGS1 bundle on disk, read with numpy, and a numpy
re-implementation of the Fast deposition (projected cubic spline, pixel-centre sampling, renormalised) used only on small views.

  run       one bundle: face/edge x nH,T,Z x 512,2048,4096 px x 400,100,20 kpc; mass bounds, provenance vs brute force,
            resolution convergence, no kernel cut by the server, NaN and inf
  extra     one bundle: same-grid and cross-resolution zoom, orientation, edge cases and error codes, Exact deposition,
            determinism, brute-force pixels, hosted map vs the 256 cube (--cube)
  cmp       the same requests on two servers (thread counts): bit equality
  conc      concurrency: 8 clients, sync with retries, jobs, cold stampede
  temet     temet sphMap on the real cells vs the server
  cap       Fast vs Exact vs temet where pixels are much finer than the cells
  convx     convergence of Fast vs Exact
  holes     empty-pixel share of Fast vs Exact maps
  cubes     hosted cell map vs the hosted 256 cube (UI preview) of the same object, levels L1 and L2
  prov      re-check provenance of an existing run.json
  selftest  checks of the reference code, no server

Slurm drivers live in scripts/hires_validation (array_run.sbatch is one task per bundle of the sample from scripts/hires_sample.py;
scripts/hires_report.py merges the json into tables). Example for one bundle against a local server:
  validate_hires_maps.py run --server http://127.0.0.1:8801 --cache $CGS_CACHE_DIR --object 488530 --out out/
"""

import argparse
import glob
import hashlib
import json
import math
import os
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import numpy as np

KPC_CM = 3.08567758e21  # volume.rs
KPC_TO_CM = 3.085677581491367e21  # maps.rs column unit
MSUN_G, PROTON_G, XH = 1.988409870698051e33, 1.67262192369e-24, 0.76
VOLC = MSUN_G * XH / (PROTON_G * KPC_CM**3)  # kpc^3 per (Msun / (cm^-3))
HGV = 3.0 / (4.0 * math.pi)
DIRECT_SUPPORT_PIX = 48  # wider cells go through a coarse grid (docs/SPH_DEPOSITION.md, "Wide cells")
COARSE_PEAK_ERR = 0.0041  # documented upsampling error of those cells, as a fraction of each cell's peak (same section)
COARSE_P99_MAX = 5e-3  # dex; the summed per-cell bound can reach 0.1 dex, the worst of the 12 validated bundles is 4.4e-3


def _parse_sizes(raw):
    sizes = []
    for part in raw.split(","):
        val = int(part.strip())
        if val <= 0:
            raise ValueError(f"HV_SIZES entries must be positive integers, got {val!r}")
        sizes.append(val)
    if not sizes:
        raise ValueError("HV_SIZES must contain at least one positive integer")
    return tuple(sizes)


SIZES = _parse_sizes(os.environ.get("HV_SIZES", "512,2048,4096"))
FOVS = (400.0, 100.0, 20.0)  # full width in kpc
FIELDS = (("nH", "column"), ("T", "weighted"), ("Z", "weighted"))
VIEWS = ("face", "edge")


def _require_safe_id(value, label="object_id"):
    if (
        not isinstance(value, str)
        or not value.strip()
        or value in (".", "..")
        or "\x00" in value
        or "/" in value
        or "\\" in value
        or ".." in value
    ):
        raise ValueError(f"unsafe {label}: {value!r}")
    return value


def _safe_output_path(out_dir, filename):
    _require_safe_id(filename, "output filename")
    out_real = os.path.realpath(out_dir)
    target = os.path.join(out_real, filename)
    target_real = os.path.realpath(target)
    if os.path.commonpath([out_real, target_real]) != out_real:
        raise ValueError(f"output path escapes directory {out_dir!r}: {filename!r}")
    return target


def _write_json(path, payload):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=1, default=lambda o: o.tolist() if hasattr(o, "tolist") else str(o))


def _read_proc_mem(pid, dest):
    if pid is None or isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return
    try:
        with open(f"/proc/{pid}/status", encoding="utf-8") as fh:
            for ln in fh:
                if ln.startswith(("VmHWM", "VmRSS")):
                    parts = ln.split()
                    if len(parts) >= 2:
                        dest[parts[0].rstrip(":")] = int(parts[1]) * 1024
    except (OSError, ValueError):
        pass


def _validate_http_url(url, allowed_schemes=("http", "https"), allowed_hosts=None):
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in allowed_schemes or not parsed.netloc:
        raise ValueError(f"unsupported URL {url!r}")
    if allowed_hosts is not None and parsed.netloc not in allowed_hosts:
        raise ValueError(f"disallowed host in URL {url!r}")
    return url


def _require_positive_box(half, n):
    if isinstance(half, (bool, np.bool_)) or not isinstance(half, (int, float, np.integer, np.floating)):
        raise ValueError(f"half must be a finite positive number, got {half!r}")
    hf = float(half)
    if not math.isfinite(hf) or hf <= 0.0:
        raise ValueError(f"half must be a finite positive number, got {half!r}")
    if isinstance(n, (bool, np.bool_)) or not isinstance(n, (int, np.integer)) or int(n) <= 0:
        raise ValueError(f"n must be a positive integer, got {n!r}")
    return hf, int(n)


def _reject_json_constant(token):
    raise ValueError(f"non-finite JSON constant {token!r} is not allowed")


# ---------------------------------------------------------------- HTTP


class Srv:
    def __init__(self, base):
        if not isinstance(base, str) or not base.strip():
            raise ValueError(f"server URL must be a non-empty string, got {base!r}")
        cleaned = base.rstrip("/")
        _validate_http_url(cleaned)
        self.base = cleaned

    def call(self, method, path, body=None, binary=False, timeout=900):
        if not isinstance(path, str) or not path.startswith("/"):
            raise ValueError(f"request path must start with '/': {path!r}")
        url = _validate_http_url(self.base + path)
        h = {"content-type": "application/json"}
        if binary:
            h["accept"] = "application/x-cgs-bin"
        req = urllib.request.Request(
            url, None if body is None else json.dumps(body).encode(), h, method=method
        )
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:  # nosec B310
                raw, st = r.read(), r.status
        except urllib.error.HTTPError as e:
            with e:
                raw, st = e.read(), e.code
        dt = time.time() - t0
        try:
            return st, (decode_bin(raw) if raw[:8] == b"CGSBIN01" else json.loads(raw)), dt
        except Exception:
            return st, {"raw": raw[:300].decode("latin1")}, dt

    def map(self, body, poll=0.3, timeout=1800):
        """Render sync when possible, else through a job. Returns dict(status, map, prov, wall_s, code, path)."""
        t0 = time.time()
        st, r, _ = self.call("POST", "/api/maps/render", body, binary=True)
        path = "render"
        if st == 409 and isinstance(r, dict) and r.get("code") == "use_jobs":
            path = "job"
            st, j, _ = self.call("POST", "/api/maps/jobs", body)
            if st != 202 or not isinstance(j, dict) or not j.get("id"):
                return dict(
                    status=st,
                    err=j,
                    code=j.get("code") if isinstance(j, dict) else "invalid_response",
                    wall_s=time.time() - t0,
                    path=path,
                )
            jid = urllib.parse.quote(str(j["id"]), safe="")
            g = {}
            while time.time() - t0 < timeout:
                s2, g_resp, _ = self.call("GET", f"/api/maps/jobs/{jid}?result=false")
                if not isinstance(g_resp, dict):
                    g = {"state": "failed", "error_status": s2, "error_code": "invalid_response", "raw": g_resp}
                    break
                g = g_resp
                if s2 != 200:
                    g = dict(g, state="failed", error_status=g.get("error_status", s2))
                    break
                if g.get("state") in ("done", "failed", "cancelled"):
                    break
                time.sleep(poll)
            if g.get("state") != "done":
                return dict(
                    status=g.get("error_status", 0),
                    err=g,
                    code=g.get("error_code"),
                    wall_s=time.time() - t0,
                    path=path,
                    stages=g.get("stages"),
                )
            st, full, _ = self.call("GET", f"/api/maps/jobs/{jid}", binary=True)
            r = full.get("result", {}) if isinstance(full, dict) else {}
            stages = g.get("stages")
        else:
            stages = None
        wall = time.time() - t0
        if st != 200:
            return dict(status=st, err=r, code=r.get("code") if isinstance(r, dict) else None, wall_s=wall, path=path)
        if not isinstance(r, dict) or "values" not in r or "height" not in r or "width" not in r:
            return dict(status=st, err=r, code="invalid_response", wall_s=wall, path=path, stages=stages)
        h_dim, w_dim = r["height"], r["width"]
        if (
            isinstance(h_dim, bool)
            or isinstance(w_dim, bool)
            or not isinstance(h_dim, int)
            or not isinstance(w_dim, int)
            or h_dim <= 0
            or w_dim <= 0
        ):
            return dict(status=st, err=r, code="invalid_response", wall_s=wall, path=path, stages=stages)
        v = np.asarray(r["values"], dtype=np.float32) if not isinstance(r["values"], np.ndarray) else r["values"]
        if v.size != h_dim * w_dim:
            return dict(status=st, err=r, code="invalid_response", wall_s=wall, path=path, stages=stages)
        v = np.where(np.isnan(v), np.nan, v).astype(np.float32)
        return dict(
            status=200,
            map=r,
            vals=v.reshape(h_dim, w_dim),
            prov=r.get("provenance"),
            wall_s=wall,
            path=path,
            stages=stages,
        )


def decode_bin(raw):
    """CGSBIN01: header json with {"$cgsbin": [dtype, byte_offset, len]} placeholders into the data section."""
    if not isinstance(raw, (bytes, bytearray, memoryview)):
        raise ValueError("CGSBIN01 payload must be bytes-like")
    if len(raw) < 12 or bytes(raw[:8]) != b"CGSBIN01":
        raise ValueError("not a CGSBIN01 payload")
    hl = struct.unpack("<I", raw[8:12])[0]
    if 12 + hl > len(raw):
        raise ValueError("CGSBIN01 header overruns the payload")
    hdr = json.loads(bytes(raw[12 : 12 + hl]), parse_constant=_reject_json_constant)
    data = memoryview(raw)[(12 + hl + 7) // 8 * 8 :]
    widths = {"f32": ("<f4", 4), "f64": ("<f8", 8)}

    def walk(o):
        if isinstance(o, dict):
            if "$cgsbin" in o:
                ref = o["$cgsbin"]
                if not (isinstance(ref, list) and len(ref) == 3 and ref[0] in widths):
                    raise ValueError(f"invalid $cgsbin descriptor: {ref!r}")
                dt, off, n = ref
                if not all(isinstance(x, int) and not isinstance(x, bool) and x >= 0 for x in (off, n)):
                    raise ValueError(f"invalid $cgsbin bounds: {ref!r}")
                np_dt, width = widths[dt]
                if off + n * width > len(data):
                    raise ValueError("CGSBIN01 block overruns the payload")
                return np.frombuffer(data, dtype=np_dt, count=n, offset=off).copy()
            return {k: walk(v) for k, v in o.items()}
        if isinstance(o, list):
            return [walk(v) for v in o]
        return o

    return walk(hdr)


# ---------------------------------------------------------------- bundle reference


class Bundle:
    """CGS1 gas bundle read straight from disk (format: snapshot.rs write_cgs1)."""

    def __init__(self, path, object_id=None):
        raw_path = str(path)
        if not raw_path or "\x00" in raw_path:
            raise ValueError(f"invalid CGS1 path: {path!r}")
        self.path = path
        self.bytes = os.path.getsize(path)
        with open(path, "rb") as f:
            hdr = f.read(72)
            if len(hdr) < 72:
                raise ValueError(f"truncated CGS1 header ({len(hdr)} < 72 B)")
            self.magic, self.ver, self.n = struct.unpack("<4sIQ", hdr[:16])
            self.flags = struct.unpack("<I", hdr[68:72])[0]
            if self.magic != b"CGS1":
                raise ValueError(f"invalid CGS1 magic: {self.magic!r}")
            n = self.n
            skip = 0
            fl = self.flags
            if fl & 1:
                skip += 3
            for b in (1, 2, 3):
                if fl & (1 << b):
                    skip += 1
            if fl & (1 << 6):
                skip += 7 + (1 if fl & (1 << 7) else 0)
            min_bytes = 72 + (12 + skip) * 4 * n + 72 + 8
            if self.bytes < min_bytes:
                raise ValueError(f"truncated CGS1 bundle ({self.bytes} < {min_bytes} B)")
            cols = np.fromfile(f, "<f4", 12 * n)
            if cols.size != 12 * n:
                raise ValueError(f"truncated CGS1 columns ({cols.size} < {12 * n})")
            cols = cols.reshape(12, n)
            # the cells' own hydrogen fraction is the last optional column
            f.seek((skip - bool(fl & (1 << 6) and fl & (1 << 7))) * 4 * n, 1)
            x_h = np.fromfile(f, "<f4", n).astype(np.float64) if fl & (1 << 6) and fl & (1 << 7) else np.full(n, XH)
            fr_raw = f.read(72)
            if len(fr_raw) < 72:
                raise ValueError("truncated CGS1 frame trailer")
            fr = struct.unpack("<9d", fr_raw)
            nstar_raw = f.read(8)
            if len(nstar_raw) < 8:
                raise ValueError("truncated CGS1 star count")
            nstar = struct.unpack("<Q", nstar_raw)[0]
        self.xhat, self.yhat, self.lhat = (np.array(fr[i : i + 3]) for i in (0, 3, 6))
        if not all(np.all(np.isfinite(vec)) for vec in (self.xhat, self.yhat, self.lhat)):
            raise ValueError("non-finite CGS1 frame basis vectors")
        self.nstar = nstar
        c = cols.astype(np.float64)
        self.x, self.y, self.z, self.vx, self.vy, self.vz, self.nh, self.T, self.Z, self.hsml, self.m, self.xhi = c
        if object_id is not None:
            # hosted maps give star-forming gas its suite's cold-phase temperature
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            from cold_phase_by_suite import server_temp

            self.T = server_temp(path, object_id)
        self.pos = c[:3].T.copy()
        # cell volume and support of the `halosight` smoothing preset (two cell radii), as maps_support.rs
        x_h = np.where(np.isfinite(x_h) & (x_h > 0.1) & (x_h <= 1.0), x_h, XH)
        ok = (self.m > 0) & np.isfinite(self.m) & (self.nh > 0) & np.isfinite(self.nh)
        vol = np.where(ok, (self.m / np.where(ok, self.nh, 1.0)) * VOLC * (x_h / XH), 0.0)
        hgas = np.where(ok, 2.0 * np.cbrt(vol * HGV), 0.0)
        hs = np.where(np.isfinite(self.hsml) & (self.hsml > 0), self.hsml, 0.0)
        self.h = np.where(ok, np.where(hs > 0, np.maximum(hgas, hs), hgas), hs)
        r = np.maximum(self.h * 0.5, 1e-4)
        self.vol = np.where(ok, vol, 4.0 / 3.0 * math.pi * r**3)
        self.ok = ok

    def cam(self, view):
        if view == "face":
            return self.xhat, self.yhat, self.lhat
        if view == "edge":
            return self.xhat, self.lhat, -self.yhat
        raise ValueError(view)

    def uvw(self, view, shift=(0, 0, 0)):
        r, u, l = self.cam(view)
        p = self.pos - (shift[0] * r + shift[1] * u + shift[2] * l)
        return p @ r, p @ u, p @ l


def find_bundle(cache, oid):
    _require_safe_id(oid, "object_id")
    if not cache or not isinstance(cache, (str, os.PathLike)) or "\x00" in str(cache):
        return None
    cache_real = os.path.realpath(cache)
    if not os.path.isdir(cache_real):
        return None
    escaped_oid = glob.escape(oid)
    g = glob.glob(os.path.join(cache_real, "hf", "**", escaped_oid, "gas.cgs1"), recursive=True)
    if not g and oid in (
        "488530",
        "cgm-488530",
    ):  # pilot repo keeps it at <repo>/resolve/main/gas.cgs1, no object directory
        g = glob.glob(
            os.path.join(cache_real, "hf", "**", "tng50-sub488530-viz", "resolve", "main", "gas.cgs1"),
            recursive=True,
        )
    safe = sorted(
        cand for cand in g if os.path.commonpath([cache_real, os.path.realpath(cand)]) == cache_real
    )
    return safe[0] if safe else None


# ---------------------------------------------------------------- reference quantities


def ref_mass_bounds(B, view, half, n):
    """Hydrogen over 0.76 [Msun] (the gas mass of cells with the default fraction) the map must hold: cells wholly inside the
    view box (lower) and every cell whose support reaches it (upper). Support is never cut, only floored."""
    half, n = _require_positive_box(half, n)
    pix = 2 * half / n
    u, v, _ = B.uvw(view)
    r = np.maximum(B.h, 1.35 * pix)
    inside = (np.abs(u) + r <= half) & (np.abs(v) + r <= half)
    reach = (np.abs(u) - r < half) & (np.abs(v) - r < half)
    fallback_ok = np.isfinite(B.nh) & np.isfinite(B.vol) & (B.nh > 0) & (B.vol > 0)
    fallback = np.where(fallback_ok, B.nh * B.vol / VOLC, 0.0)
    w = fallback
    return float(w[inside].sum()), float(w[reach].sum())


def coarse_mass_frac(B, view, half, n):
    """Mass fraction in cells wide enough for the coarse-grid path of the Fast deposit (their profile is upsampled)."""
    half, n = _require_positive_box(half, n)
    pix = 2 * half / n
    u, v, _ = B.uvw(view)
    inview = (np.abs(u) - B.h < half) & (np.abs(v) - B.h < half)
    w = np.where(B.ok, B.m, 0.0)
    tot = w[inview].sum()
    return float(w[inview & (B.h > DIRECT_SUPPORT_PIX * pix)].sum() / tot) if tot > 0 else 0.0


def map_mass(vals, half, n):
    half, n = _require_positive_box(half, n)
    pix = 2 * half / n
    arr = np.asarray(vals, dtype=np.float64)
    lin = np.where(np.isfinite(arr), 10.0 ** arr, 0.0)
    return float(lin.sum() * pix * pix / KPC_TO_CM / VOLC)


def ref_prov(B, view, half, n, depth=None):
    half, n = _require_positive_box(half, n)
    if depth is not None:
        if isinstance(depth, (bool, np.bool_)) or not isinstance(depth, (int, float, np.integer, np.floating)):
            raise ValueError(f"depth must be a finite positive number or None, got {depth!r}")
        depth = float(depth)
        if not math.isfinite(depth) or depth <= 0.0:
            raise ValueError(f"depth must be a finite positive number or None, got {depth!r}")
    u, v, w = B.uvw(view)
    h = B.h
    keep = (np.abs(u) + h >= -half) & (np.abs(u) - h <= half) & (np.abs(v) - h <= half) & (np.abs(v) + h >= -half)
    if depth is not None:
        keep &= np.abs(w) - h <= depth / 2
    hs = np.sort(h[keep])
    k = len(hs)
    if k == 0:
        return k, None

    def at(p):
        return hs[int(math.floor(p / 100 * (k - 1) + 0.5))]  # Rust f64::round: half away from zero

    return k, [at(10), at(50), at(90)]


def m4_projected_table(nb=512):
    """Projected (line-of-sight integrated) M4 cubic spline, normalised to 1 at the centre, 512 bins."""
    if isinstance(nb, (bool, np.bool_)) or not isinstance(nb, (int, np.integer)) or int(nb) < 1:
        raise ValueError(f"nb must be a positive integer, got {nb!r}")
    nb = int(nb)

    def W(q):
        return np.where(q < 0.5, 1 - 6 * q * q + 6 * q**3, np.where(q < 1, 2 * (1 - q) ** 3, 0.0))

    rs = np.arange(nb + 1) / nb
    out = np.zeros(nb + 1)
    for i, b in enumerate(rs[:-1]):
        zmax = math.sqrt(1 - b * b)
        zs = (np.arange(4001) + 0.5) / 4001 * zmax
        out[i] = 2 * (W(np.sqrt(b * b + zs * zs)).sum() * zmax / 4001)
    out /= out[0]
    out[0] = 1.0
    out[-1] = 0.0
    return out


_TAB = None


def kern(q):
    global _TAB
    if _TAB is None:
        _TAB = m4_projected_table()
    q_arr = np.abs(np.asarray(q, dtype=np.float64))
    q_safe = np.where(np.isfinite(q_arr), q_arr, 1.0)
    u = np.minimum(q_safe * 512, 511.9999999)
    i = u.astype(int)
    t = u - i
    out = _TAB[i] + t * (_TAB[i + 1] - _TAB[i])
    res = np.where(q_arr < 1.0, np.where(q_arr == 0.0, 1.0, out), 0.0)
    return np.where(np.isnan(q_arr), np.nan, res)


_AREA = None


def _kern_area():
    """Integral of `kern` over the unit disk."""
    global _AREA
    if _AREA is None:
        q = (np.arange(200_000) + 0.5) / 200_000
        _AREA = float(2 * math.pi * (kern(q) * q).mean())
    return _AREA


def brute_fast(B, view, half, n, fields, shift=(0, 0), allowance=False):
    """Independent numpy Fast deposition for views with a modest number of cells. Returns {field: log10 map}.
    nH column in cm^-2 and mass-weighted T, Z; follows the documented rules (support floor 1.35 px, no upper limit,
    pixel-centre sampling, renormalise by the full stencil weight). With `allowance`, returns (maps, {field: dex}):
    how far a coarse-grid server map may be off in each pixel, from the documented error of every wide cell on it."""
    half, n = _require_positive_box(half, n)
    if (
        not isinstance(shift, (tuple, list, np.ndarray))
        or len(shift) != 2
        or any(
            isinstance(x, (bool, np.bool_))
            or not isinstance(x, (int, float, np.integer, np.floating))
            or not math.isfinite(float(x))
            for x in shift
        )
    ):
        raise ValueError(f"shift must be a 2-element sequence of finite numbers, got {shift!r}")
    field_list = list(fields)
    unknown = [f for f in field_list if f not in ("nH", "T", "Z")]
    if unknown:
        raise ValueError(f"unsupported field(s): {unknown!r}")
    pix = 2 * half / n
    u, v, _ = B.uvw(view, (float(shift[0]), float(shift[1]), 0.0))
    r = np.maximum(B.h, 1.35 * pix)
    sel = (u + r >= -half) & (u - r <= half) & (v + r >= -half) & (v - r <= half) & B.ok
    u, v, r = u[sel], v[sel], r[sel]
    px, py = (u + half) / pix - 0.5, (v + half) / pix - 0.5
    rp = r / pix
    num = np.stack([B.nh[sel] * B.vol[sel] / (pix * pix), B.m[sel], B.m[sel] * B.T[sel], B.m[sel] * B.Z[sel]])
    acc = np.zeros((4, n, n))
    err = np.zeros((4, n, n))
    for i in range(len(rp)):
        # every pixel centre the kernel covers, whether or not it is in the view: the weights must sum to one
        x = np.arange(math.ceil(px[i] - rp[i]), math.floor(px[i] + rp[i]) + 1)
        y = np.arange(math.ceil(py[i] - rp[i]), math.floor(py[i] + rp[i]) + 1)
        in_x, in_y = (x >= 0) & (x < n), (y >= 0) & (y < n)
        if rp[i] > DIRECT_SUPPORT_PIX:
            wsum = _kern_area() * rp[i] ** 2  # the pixel sum has converged to the integral
            x, y = x[in_x], y[in_y]
            q = np.hypot(x[None, :] - px[i], y[:, None] - py[i]) / rp[i]
            k = kern(q)
            if allowance and x.size and y.size:
                err[:, y[0] : y[-1] + 1, x[0] : x[-1] + 1] += num[:, i, None, None] * (q < 1) * (COARSE_PEAK_ERR / wsum)
        else:
            k = kern(np.hypot(x[None, :] - px[i], y[:, None] - py[i]) / rp[i])
            wsum = k.sum()
            x, y, k = x[in_x], y[in_y], k[in_y][:, in_x]
        if x.size and y.size and wsum > 1e-18:
            acc[:, y[0] : y[-1] + 1, x[0] : x[-1] + 1] += num[:, i, None, None] * (k / wsum)
    acc = dict(zip(("nH", "m", "T", "Z"), acc))
    out = {}
    for f in field_list:
        if f == "nH":
            lin = acc["nH"] * KPC_TO_CM
        else:
            lin = np.where(acc["m"] > 0, acc[f] / np.maximum(acc["m"], 1e-300), np.nan)
        with np.errstate(divide="ignore", invalid="ignore"):
            out[f] = np.where(lin > 0, np.log10(lin), np.nan).reshape(n, n)
    if not allowance:
        return out
    with np.errstate(divide="ignore", invalid="ignore"):
        rel = {k: np.nan_to_num(e / a) for k, e, a in zip(acc, err, acc.values())}
    # T and Z are a ratio of two upsampled sums, so both errors count
    return out, {f: np.log10(1.0 + rel[f] + (0.0 if f == "nH" else rel["m"])) for f in field_list}


def blockmean(a, f):
    """Linear block mean of a log map by integer factor, ignoring NaN as zero emission (column)"""
    if isinstance(f, (bool, np.bool_)) or not isinstance(f, (int, np.integer)) or int(f) <= 0:
        raise ValueError(f"blockmean factor must be a positive integer, got {f!r}")
    f = int(f)
    arr = np.asarray(a, dtype=np.float64)
    if arr.ndim != 2 or arr.shape[0] != arr.shape[1] or arr.shape[0] == 0 or arr.shape[0] % f != 0:
        raise ValueError(f"blockmean requires a non-empty square 2D array divisible by {f}, got shape {arr.shape}")
    n = arr.shape[0] // f
    lin = np.where(np.isfinite(arr), 10.0 ** arr, 0.0)
    return lin.reshape(n, f, n, f).mean(axis=(1, 3))


def dex_stats(a, b, mask):
    a_arr = np.asarray(a, dtype=np.float64)
    b_arr = np.asarray(b, dtype=np.float64)
    m_arr = np.asarray(mask, dtype=bool)
    if not (a_arr.shape == b_arr.shape == m_arr.shape):
        raise ValueError(
            f"dex_stats shape mismatch: a={a_arr.shape}, b={b_arr.shape}, mask={m_arr.shape}"
        )
    valid = m_arr & np.isfinite(a_arr) & np.isfinite(b_arr)
    d = np.abs(a_arr[valid] - b_arr[valid])
    if d.size == 0:
        return dict(n=0)
    return dict(
        n=int(d.size),
        p50=float(np.percentile(d, 50)),
        p99=float(np.percentile(d, 99)),
        max=float(d.max()),
        rms=float(np.sqrt((d**2).mean())),
    )


def same_grid(wide, tight):
    """Verdict for a 100 kpc, 2500 px map against a 20 kpc, 500 px map of its centre: same pixels, other framing.

    Equal to float rounding when neither map used coarse grids. Those are anchored to the view, so with them the maps
    differ by the documented upsampling error, judged as a fraction of the peak, with no common offset (median)."""
    a, b = wide["vals"][1000:1500, 1000:1500].astype(np.float64), tight["vals"].astype(np.float64)
    both = np.isfinite(a) & np.isfinite(b)
    same_nan = bool((np.isnan(a) == np.isnan(b)).all())
    coarse = wide["map"]["coarse_cells"] + tight["map"]["coarse_cells"]
    if not both.any():
        return dict(ok=False, n=0, coarse_cells=coarse, nan_pattern_equal=same_nan)
    p50, max_dex = (float(x) for x in np.percentile(np.abs(a - b)[both], [50, 100]))
    max_peak = float(np.abs(10.0 ** a[both] - 10.0 ** b[both]).max() / 10.0 ** np.nanmax(wide["vals"]))
    ok = (max_peak <= COARSE_PEAK_ERR and p50 < 1e-3) if coarse else max_dex <= 1e-4
    return dict(
        ok=ok and same_nan,
        n=int(both.sum()),
        p50=p50,
        max_dex=max_dex,
        max_frac_of_peak=max_peak,
        coarse_cells=coarse,
        nan_pattern_equal=same_nan,
    )


def brute_verdict(vals, ref, allowed, mask):
    """dex_stats of map against reference, and the verdict: median under 1e-3 dex (no offset), and 99th percentile
    under 1e-3 dex after the documented coarse-grid error and under COARSE_P99_MAX before it. Without wide cells
    `allowed` is zero."""
    s = dex_stats(vals, ref, mask)
    over = np.maximum(np.abs(vals.astype(np.float64) - ref) - allowed, 0.0)
    u = dex_stats(over, np.zeros_like(over), mask)
    ok = s["n"] > 0 and s["p50"] < 1e-3 and u["p99"] < 1e-3 and s["p99"] < COARSE_P99_MAX
    return ok, dict(s, p99_unexplained=u.get("p99"), max_unexplained=u.get("max"), max_allowed=float(allowed[mask].max(initial=0.0)))


def coverage_mismatch(vals, ref):
    """(painted, holes): pixels with real signal in one map (over 1e-3 of the reference peak) and nothing in the other.

    The rim of a kernel is left out: there the column is negligible and a coarse grid moves the edge by a pixel."""
    floor = np.nanmax(ref) - 3.0
    painted = int((np.isnan(ref) & (np.nan_to_num(vals, nan=-np.inf) > floor)).sum())
    holes = int((np.isnan(vals) & (np.nan_to_num(ref, nan=-np.inf) > floor)).sum())
    return painted, holes


# ---------------------------------------------------------------- run: the main matrix


def body(oid, view, field, method, n, fov, **kw):
    b = dict(
        source="hosted_cells",
        object_id=oid,
        view=view,
        field=field,
        method=method,
        n_pix=n,
        fov_width=fov,
        fov_unit="kpc",
        weight="mass",
        smoothing_preset="halosight",
    )
    if method == "column":
        b.pop("weight")
    b.update(kw)
    return b


def cmd_run(a):
    S = Srv(a.server)
    oid = a.object
    os.makedirs(a.out, exist_ok=True)
    t0 = time.time()
    res = dict(object_id=oid, started=time.strftime("%F %T"), maps=[], checks=[], timings={})
    # cold first call: download + parse timing through a small map
    pf = S.call("GET", f"/api/maps/hosted/preflight?object_id={oid}")
    res["preflight_cold"] = pf[1]
    first = S.map(body(oid, "face", "nH", "column", 512, 400.0))
    res["cold"] = dict(
        status=first["status"],
        wall_s=first["wall_s"],
        path=first["path"],
        prov=first.get("prov"),
        stages=first.get("stages"),
        err=first.get("err") if first["status"] != 200 else None,
    )
    if first["status"] != 200:
        res["fatal"] = "cold render failed"
        _write_json(_safe_output_path(a.out, f"{oid}.run.json"), res)
        return
    path = find_bundle(a.cache, oid)
    if path is None:
        raise FileNotFoundError(f"bundle not found for object {oid!r} under {a.cache!r}")
    B = Bundle(path, oid)
    with open(path, "rb") as fh:
        bundle_sha = hashlib.sha256(fh.read()).hexdigest()
    res["bundle"] = dict(
        bytes=B.bytes,
        n=int(B.n),
        sha256=bundle_sha,
        nstar=int(B.nstar),
        flags=int(B.flags),
        n_invalid_cells=int((~B.ok).sum()),
        expected_sha=a.sha,
        expected_bytes=a.expected_bytes,
    )
    maps = {}
    for view in VIEWS:
        for field, method in FIELDS:
            for fov in FOVS:
                for n in SIZES:
                    key = (view, field, fov, n)
                    r = S.map(body(oid, view, field, method, n, fov))
                    rec = dict(
                        view=view,
                        field=field,
                        fov=fov,
                        n=n,
                        status=r["status"],
                        wall_s=round(r["wall_s"], 3),
                        path=r["path"],
                        code=r.get("code"),
                    )
                    if r["status"] == 200:
                        rec["prov"] = r["prov"]
                        rec["coarse_cells"] = r["map"]["coarse_cells"]
                        rec["nan_frac"] = float(np.isnan(r["vals"]).mean())
                        rec["has_inf"] = bool(np.isinf(r["vals"]).any())
                        rec["vmin"] = float(np.nanmin(r["vals"])) if np.isfinite(r["vals"]).any() else None
                        rec["vmax"] = float(np.nanmax(r["vals"])) if np.isfinite(r["vals"]).any() else None
                        maps[key] = r["vals"]
                    else:
                        rec["err"] = str(r.get("err"))[:300]
                    res["maps"].append(rec)
    # ---- invariants
    chk = res["checks"]

    def add(name, ok, **kw):
        chk.append(dict(name=name, ok=bool(ok), **kw))

    rec_by = {(m["view"], m["field"], m["fov"], m["n"]): m for m in res["maps"]}
    # 1 mass conservation (nH column)
    for view in VIEWS:
        for fov in FOVS:
            for n in SIZES:
                k = (view, "nH", fov, n)
                if k not in maps:
                    add("mass", False, key=k, why="no map")
                    continue
                half = fov / 2
                lo, hi = ref_mass_bounds(B, view, half, n)
                M = map_mass(maps[k], half, n)
                tol = 1e-4
                ok = lo * (1 - tol) <= M <= hi * (1 + tol)
                tight = (hi - lo) / max(hi, 1e-300) < 1e-3
                add(
                    "mass",
                    ok,
                    key=k,
                    M=M,
                    lo=lo,
                    hi=hi,
                    rel_lo=M / lo - 1 if lo > 0 else None,
                    rel_hi=M / hi - 1 if hi > 0 else None,
                    tight=tight,
                    exact_rel=(M / hi - 1) if tight else None,
                    cover=(M / hi if hi > 0 else None),
                )
    # the server cuts no kernel of a column or weighted map (docs/MAPS_API.md, "Wide cells")
    for k, m in rec_by.items():
        if m["status"] == 200:
            view, _, fov, n = k
            add(
                "kernel_truncation",
                m["prov"]["support_capped_cells"] == 0,
                key=k,
                support_capped_cells=m["prov"]["support_capped_cells"],
                coarse_cells=m["coarse_cells"],
                coarse_mass_frac=coarse_mass_frac(B, view, fov / 2, n),
            )
    # 2 provenance vs brute force on the bundle
    for k, m in rec_by.items():
        if m["status"] != 200:
            continue
        view, field, fov, n = k
        half = fov / 2
        p = m["prov"]
        cnt, st = ref_prov(B, view, half, n)
        okc = p["n_cells_in_view"] == cnt
        oks = (st is None and p["cell_support_kpc"] is None) or (
            st is not None
            and p["cell_support_kpc"] is not None
            and all(abs(p["cell_support_kpc"][q] / s - 1) < 1e-6 for q, s in zip(("p10", "p50", "p90"), st))
        )
        okp = abs(p["pixel_kpc"] - 2 * half / n) < 1e-9 * max(1, 2 * half / n)
        okf = (
            (p["finer_than_cells"] == (p["pixel_kpc"] < p["cell_support_kpc"]["p50"]))
            if p["cell_support_kpc"]
            else True
        )
        okt = p["n_cells_total"] == int(B.n) and p["bundle_bytes"] == B.bytes
        add(
            "provenance",
            okc and oks and okp and okf and okt,
            key=k,
            n_in_view=(p["n_cells_in_view"], cnt),
            support=(p["cell_support_kpc"], st),
            ok_parts=[okc, oks, okp, okf, okt],
        )
    # 3 resolution convergence
    for view in VIEWS:
        for field, _ in FIELDS:
            for fov in FOVS:
                lo_k = (view, field, fov, 512)
                for big in [x for x in SIZES if x > 512]:
                    kb = (view, field, fov, big)
                    if lo_k not in maps or kb not in maps:
                        continue
                    f = big // 512
                    a512 = maps[lo_k]
                    if field == "nH":
                        # nH column is a surface density: block mean of the fine map is the coarse map
                        bm = blockmean(maps[kb], f)
                        with np.errstate(divide="ignore"):
                            bl = np.where(bm > 0, np.log10(bm), np.nan)
                        w = bm
                    else:
                        wt = blockmean(maps[(view, "nH", fov, big)], f)
                        blockmean(maps[kb], f)  # unweighted, for reference only
                        num = np.where(np.isfinite(maps[kb]), 10.0 ** maps[kb].astype(np.float64), 0) * np.where(
                            np.isfinite(maps[(view, "nH", fov, big)]),
                            10.0 ** maps[(view, "nH", fov, big)].astype(np.float64),
                            0,
                        )
                        nn = num.reshape(512, f, 512, f).sum(axis=(1, 3))
                        dd = (
                            (
                                np.where(
                                    np.isfinite(maps[(view, "nH", fov, big)]),
                                    10.0 ** maps[(view, "nH", fov, big)].astype(np.float64),
                                    0,
                                )
                            )
                            .reshape(512, f, 512, f)
                            .sum(axis=(1, 3))
                        )
                        with np.errstate(divide="ignore", invalid="ignore"):
                            bl = np.where((dd > 0) & (nn > 0), np.log10(nn / dd), np.nan)
                        w = wt
                    blockmean(maps[(view, "nH", fov, 512)], 1) if field != "nH" else blockmean(a512, 1)
                    mask = w > 1e-2 * w.max() if np.isfinite(w).any() and w.max() > 0 else np.zeros_like(w, bool)
                    s = dex_stats(a512, bl, mask)
                    entry = dict(key=(view, field, fov, big), **s)
                    if field == "nH":
                        half = fov / 2
                        entry["mass_rel"] = map_mass(maps[kb], half, big) / max(map_mass(a512, half, 512), 1e-300) - 1
                    pv = rec_by[lo_k].get("prov") or {}
                    sup = (pv.get("cell_support_kpc") or {}).get("p50")
                    # the deposit floors every kernel at 1.35 pixels, so a map whose cells are smaller than a few
                    # coarse pixels is set by the pixel size, not the data: judged on mass only, per-pixel is informational
                    resolved = bool(sup and sup / (fov / 512) >= 3.0)
                    entry.update(
                        resolved=resolved,
                        support_pix=(sup / (fov / 512) if sup else None),
                        coarse_mass_frac_coarse=coarse_mass_frac(B, view, fov / 2, 512),
                        coarse_mass_frac_fine=coarse_mass_frac(B, view, fov / 2, big),
                    )
                    ok_pix = s.get("n", 0) > 0 and s["p50"] <= 0.02
                    ok_mass = field != "nH" or abs(entry["mass_rel"]) < 2e-3
                    add(
                        "convergence" if resolved else "convergence_floor",
                        ok_mass and (ok_pix or not resolved),
                        **entry,
                    )
    # 4 zoom consistency on the matrix: 20 kpc map vs same-pixel-size crop of the 100 kpc map at matching pixel (n20 = 4096, n100 with pix 5x) -> done in `extra`
    # 5 NaN and empty handling
    for k, m in rec_by.items():
        if m["status"] == 200:
            add(
                "nan_inf",
                not m["has_inf"] and (m["nan_frac"] < 1.0),
                key=k,
                nan_frac=m["nan_frac"],
                has_inf=m["has_inf"],
            )
    # status summary
    res["status_counts"] = {
        str(s): sum(1 for m in res["maps"] if m["status"] == s) for s in sorted({m["status"] for m in res["maps"]})
    }
    res["timings"]["total_s"] = time.time() - t0
    _read_proc_mem(a.pid, res["timings"])
    _write_json(_safe_output_path(a.out, f"{oid}.run.json"), res)
    bad = [c for c in chk if not c["ok"]]
    print(f"{oid}: {len(res['maps'])} maps, {len(chk)} checks, {len(bad)} failed, {res['timings']['total_s']:.0f}s")
    for c in bad[:8]:
        print("  FAIL", c["name"], c.get("key"), {k: v for k, v in c.items() if k not in ("name", "ok", "key")})


# ---------------------------------------------------------------- extra: zoom, orientation, edge cases, determinism, brute force


def cmd_extra(a):
    S = Srv(a.server)
    oid = a.object
    os.makedirs(a.out, exist_ok=True)
    res = dict(object_id=oid, checks=[], notes=[])

    def add(name, ok, **kw):
        res["checks"].append(dict(name=name, ok=bool(ok), **kw))
        return ok

    r0 = S.map(body(oid, "face", "nH", "column", 64, 400.0))
    if r0["status"] != 200:
        res["fatal"] = str(r0.get("err"))
        _write_json(_safe_output_path(a.out, f"{oid}.extra.json"), res)
        return
    bpath = find_bundle(a.cache, oid)
    if bpath is None:
        raise FileNotFoundError(f"bundle not found for object {oid!r} under {a.cache!r}")
    B = Bundle(bpath, oid)
    # zoom. (a) same pixel grid: 100 kpc at 2500 px and 20 kpc at 500 px both have 0.04 kpc pixels, so the 20 kpc map must
    # equal the central 500 x 500 crop of the 100 kpc map. (b) different pixels: 20 kpc at 4000 px block-averaged by 8
    # (0.039 kpc) against the same crop resampled by area overlap (conservative), the case a user sees when zooming.
    for view in VIEWS:
        for field, method in (("nH", "column"), ("T", "weighted"), ("Z", "weighted")):
            A = S.map(body(oid, view, field, method, 2500, 100.0))
            Z1 = S.map(body(oid, view, field, method, 500, 20.0))
            Z4 = S.map(body(oid, view, field, method, 4000, 20.0))
            if not all(x["status"] == 200 for x in (A, Z4, Z1)):
                add(
                    "zoom_same_grid",
                    False,
                    key=(view, field),
                    why=[x["status"] for x in (A, Z4, Z1)],
                    err=str([x.get("err") for x in (A, Z4, Z1) if x["status"] != 200])[:200],
                )
                continue
            crop = A["vals"][1000:1500, 1000:1500]
            add("zoom_same_grid", **same_grid(A, Z1), key=(view, field))
            # Exact has no coarse grids, so there the two framings must agree whatever the cells
            ex = [
                S.map(body(oid, view, field, method, n, fov, deposition="exact_cubic"))
                for n, fov in ((2500, 100.0), (500, 20.0))
            ]
            if all(x["status"] == 200 for x in ex):
                add("zoom_same_grid_exact", **same_grid(*ex), key=(view, field))
            elif any(x.get("code") == "exact_budget_exceeded" for x in ex):
                res["notes"].append(f"zoom_same_grid_exact {view} {field}: not run, over the server's Exact budget")
            else:
                add("zoom_same_grid_exact", False, key=(view, field), why=[x["status"] for x in ex])
            pc = np.where(np.isfinite(crop), 10.0 ** crop.astype(np.float64), 0.0)
            if field == "nH":
                bz = blockmean(Z4["vals"], 8)  # 500 x 500 at 0.04 kpc (4000/8)
                cmp_ = np.where(bz > 0, np.log10(np.maximum(bz, 1e-300)), np.nan)
                m = pc > 1e-2 * pc.max()
            else:
                bz = blockmean(Z4["vals"], 8)
                cmp_ = np.where(bz > 0, np.log10(np.maximum(bz, 1e-300)), np.nan)
                m = np.isfinite(crop) & np.isfinite(cmp_)
            s_ = dex_stats(crop, cmp_, m)
            pu = coarse_mass_frac(B, view, 10.0, 4000)
            add(
                "zoom_cross_res",
                s_.get("n", 0) > 0 and s_["p50"] <= 0.03,
                key=(view, field),
                coarse_mass_frac_fine=pu,
                **s_,
            )
    # orientation: a view that contains every cell holds the same mass whatever the angle
    reach = 0.0
    for v in VIEWS:
        u, w, _ = B.uvw(v)
        reach = max(reach, float((np.abs(u) + B.h).max()), float((np.abs(w) + B.h).max()))
    fov = math.ceil(2.02 * reach)
    for n in (512, 2048):
        tot = {}
        for view in VIEWS + ("xy", "xz"):
            r = S.map(body(oid, view, "nH", "column", n, float(fov)))
            if r["status"] != 200:
                add("orientation", False, key=(view, n), status=r["status"], err=str(r.get("err"))[:200])
                continue
            tot[view] = map_mass(r["vals"], fov / 2, n)
        if len(tot) >= 2:
            vals = np.array(list(tot.values()))
            spread = float(vals.max() / vals.min() - 1)
            totref = float((B.nh * B.vol / VOLC).sum())
            add(
                "orientation",
                spread < 1e-3 and abs(vals.mean() / totref - 1) < 2e-3,
                key=(n, fov),
                spread=spread,
                totals=tot,
                ref_total=totref,
                vs_ref=float(vals.mean() / totref - 1),
            )
    # edge cases
    far = S.map(body(oid, "face", "nH", "column", 64, 100.0, center_shift_kpc=[900.0, 0.0]))
    add(
        "edge_out_of_region",
        far["status"] == 422 and far.get("code") == "out_of_region",
        status=far["status"],
        code=far.get("code"),
    )
    # a view partly outside the cutout holds exactly what the cells inside it paint; a wide cell may cover all of it
    part = S.map(body(oid, "face", "nH", "column", 256, 200.0, center_shift_kpc=[330.0, 0.0]))
    if part["status"] == 200:
        ref, allowed = (d["nH"] for d in brute_fast(B, "face", 100.0, 256, ["nH"], (330.0, 0.0), allowance=True))
        painted, holes = coverage_mismatch(part["vals"], ref)
        ok_, s_ = brute_verdict(part["vals"], ref, allowed, ref > np.nanmax(ref) - 3.0)
        add(
            "edge_partial",
            part["prov"]["region"]["outside_bundle"] is True
            and not np.isinf(part["vals"]).any()
            and painted == holes == 0
            and ok_,
            painted=painted,
            holes=holes,
            ref_nan_frac=float(np.isnan(ref).mean()),
            **s_,
            nan_frac=float(np.isnan(part["vals"]).mean()),
            prov_region=part["prov"]["region"],
        )
    else:
        add("edge_partial", False, status=part["status"], err=str(part.get("err"))[:200])
    inside = S.map(body(oid, "face", "nH", "column", 64, 100.0))
    add(
        "edge_inside_flag",
        inside["status"] == 200 and inside["prov"]["region"]["outside_bundle"] is False,
        region=inside.get("prov", {}).get("region"),
    )
    for name, kw, code in (
        ("star", dict(particle="star", field="mass"), 422),
        ("dm", dict(particle="dm"), 422),
        ("stellar_field", dict(field="age", particle="star"), 422),
    ):
        b = body(oid, "face", "nH", "column", 64, 100.0)
        b.update(kw)
        r = S.map(b)
        add(
            "edge_" + name,
            r["status"] == code and r.get("code") == "particle_type_unavailable",
            status=r["status"],
            code=r.get("code"),
        )
    r = S.map(body("nonexistent_obj_zz", "face", "nH", "column", 64, 100.0))
    add(
        "edge_unknown_id",
        r["status"] == 404 and r.get("code") == "bundle_not_found",
        status=r["status"],
        code=r.get("code"),
    )
    r = S.map(body(oid, "face", "nH", "column", 8192, 100.0))
    add("edge_too_big", r["status"] == 413, status=r["status"], code=r.get("code"))
    r = S.map(body(oid, "face", "nH", "column", 8, 100.0))
    add("edge_too_small", r["status"] in (400, 422), status=r["status"])
    r = S.map(body(oid, "face", "nH", "column", 64, 100.0, source="bogus"))
    add(
        "edge_bad_source",
        r["status"] == 400 and r.get("code") == "invalid_source",
        status=r["status"],
        code=r.get("code"),
    )
    r = S.map(body(oid, "face", "nH", "column", 64, 100.0, source="cube", object_id=oid))
    add(
        "edge_cube_source_unchanged",
        r["status"] == 200 and r["prov"] == {"source": "server_snapshot"},
        prov=r.get("prov"),
    )
    r = S.map(body(oid, "face", "T", "column", 64, 100.0))
    add("edge_column_of_T_refused", r["status"] in (400, 422), status=r["status"])
    # exact deposition: budget behaviour at hi-res
    ex = {}
    for n in (512, 2048):
        r = S.map(body(oid, "face", "nH", "column", n, 100.0, deposition="exact_cubic"))
        ex[n] = dict(status=r["status"], code=r.get("code"), wall_s=round(r["wall_s"], 2))
        if r["status"] == 200:
            f = S.map(body(oid, "face", "nH", "column", n, 100.0))
            half = 50.0
            ex[n].update(mass_exact=map_mass(r["vals"], half, n), mass_fast=map_mass(f["vals"], half, n))
            ex[n]["mass_rel"] = ex[n]["mass_exact"] / ex[n]["mass_fast"] - 1
            ex[n]["dex"] = dex_stats(
                r["vals"],
                f["vals"],
                (10.0 ** np.where(np.isfinite(f["vals"]), f["vals"], -99)) > 1e-2 * (10.0 ** np.nanmax(f["vals"])),
            )
    res["exact"] = ex
    # determinism: same request three times, bit equal
    ref = None
    same = True
    walls = []
    for i in range(3):
        r = S.map(body(oid, "face", "T", "weighted", 1024, 100.0))
        walls.append(r["wall_s"])
        if r["status"] != 200:
            same = False
            break
        if ref is None:
            ref = r["vals"]
        else:
            same &= bool(np.array_equal(ref, r["vals"], equal_nan=True))
    add("determinism_repeat", same, walls=walls)
    # brute-force pixel comparison through the whole hosted path (small view so numpy stays cheap)
    for view in VIEWS:
        uu, vv, _ = B.uvw(view)
        for fov, n in ((20.0, 256), (60.0, 256)):
            while fov > 2.0 and int(((np.abs(uu) - B.h < fov / 2) & (np.abs(vv) - B.h < fov / 2)).sum()) > 120000:
                fov /= 2  # keep numpy cost bounded
            half = fov / 2
            fields = ["nH", "T", "Z"]
            ref, allowed = brute_fast(B, view, half, n, fields, allowance=True)
            for f, meth in FIELDS:
                r = S.map(body(oid, view, f, meth, n, fov))
                if r["status"] != 200:
                    add("pixel_bruteforce", False, key=(view, f, fov), status=r["status"])
                    continue
                lin = 10.0 ** np.where(np.isfinite(ref["nH"]), ref["nH"], -99)
                mask = lin > 1e-3 * lin.max()
                if f != "nH":
                    mask &= np.isfinite(ref[f]) & np.isfinite(r["vals"])
                # NaN pattern: server NaN where reference has no weight
                nan_mismatch = int((np.isnan(r["vals"]) != np.isnan(ref[f])).sum())
                ok_, s = brute_verdict(r["vals"], ref[f], allowed[f], mask)
                add(
                    "pixel_bruteforce",
                    ok_ and nan_mismatch <= max(5, 0.001 * n * n),
                    key=(view, f, fov, n),
                    nan_mismatch=nan_mismatch,
                    coarse_cells=r["map"]["coarse_cells"],
                    **s,
                )
    # hosted vs 256 cube (UI preview): local cube pack only exists for 488530
    if a.cube and os.path.exists(a.cube):
        cube = np.load(a.cube).astype(np.float64)
        n = 256
        half = a.cube_half
        vox = 2 * half / n
        nh = np.where(cube == 0, 0.0, 10 ** (-6.0 + (cube - 1) * 6.7 / 254.0))
        dict(face=("xy", 0), edge=("xz", 1))
        cols = {
            "xy": np.log10(np.maximum(nh.sum(axis=0) * vox * KPC_CM, 1e-30)),
            "xz": np.log10(np.maximum(nh.sum(axis=1) * vox * KPC_CM, 1e-30)),
            "yz": np.log10(np.maximum(nh.sum(axis=2) * vox * KPC_CM, 1e-30)),
        }
        yy, xx = np.mgrid[0:n, 0:n]
        rr = np.hypot(xx - 127.5, yy - 127.5) * vox
        for view in ("xy", "xz", "yz"):
            r = S.map(body(oid, view, "nH", "column", 256, 2 * half, depth_kpc=2 * half))
            if r["status"] != 200:
                add("cube_vs_cells", False, key=view, status=r["status"])
                continue
            h = r["vals"].astype(np.float64)
            c = cols[view]
            good = np.isfinite(h) & (rr < 0.8 * half) & (c > 16.0) & (h > 16.0)
            d = (h - c)[good]
            import itertools

            rows = []
            for fu, fv, tr in itertools.product([0, 1], [0, 1], [0, 1]):
                t = c.T if tr else c
                t = t[:, ::-1] if fu else t
                t = t[::-1, :] if fv else t
                rows.append(((fu, fv, tr), float(np.sqrt(((h - t)[good] ** 2).mean()))))
            rows.sort(key=lambda x: x[1])
            add(
                "cube_vs_cells",
                rows[0][0] == (0, 0, 0) and float(np.sqrt((d**2).mean())) < 0.1,
                key=view,
                rms_dex=float(np.sqrt((d**2).mean())),
                bias_dex=float(d.mean()),
                p99=float(np.percentile(np.abs(d), 99)),
                best_orientation=rows[0],
                identity_rms=[r_[1] for r_ in rows if r_[0] == (0, 0, 0)][0],
                n=int(good.sum()),
            )
    _write_json(_safe_output_path(a.out, f"{oid}.extra.json"), res)
    bad = [c for c in res["checks"] if not c["ok"]]
    print(f"{oid}: extra {len(res['checks'])} checks, {len(bad)} failed")
    for c in bad[:8]:
        print("  FAIL", c["name"], {k: v for k, v in c.items() if k not in ("name", "ok")})


def cmd_prov(a):
    """Recompute only the provenance checks of an existing run.json against the bundle (after a harness fix)."""
    S = Srv(a.server)
    oid = a.object
    f = _safe_output_path(a.out, f"{oid}.run.json")
    with open(f, encoding="utf-8") as fh:
        res = json.load(fh)
    r0 = S.map(body(oid, "face", "nH", "column", 64, 400.0))
    print(oid, "warm status", r0["status"], r0.get("code"))
    bpath = find_bundle(a.cache, oid)
    if bpath is None:
        raise FileNotFoundError(f"bundle not found for object {oid!r} under {a.cache!r}")
    B = Bundle(bpath, oid)
    res["checks"] = [c for c in res["checks"] if c["name"] != "provenance"]
    bad = 0
    for m in res["maps"]:
        if m["status"] != 200:
            continue
        view, fov, n, p = m["view"], m["fov"], m["n"], m["prov"]
        half = fov / 2
        cnt, st = ref_prov(B, view, half, n)
        okc = p["n_cells_in_view"] == cnt
        oks = (st is None and p["cell_support_kpc"] is None) or (
            st is not None
            and p["cell_support_kpc"] is not None
            and all(abs(p["cell_support_kpc"][q] / s_ - 1) < 1e-6 for q, s_ in zip(("p10", "p50", "p90"), st))
        )
        okp = abs(p["pixel_kpc"] - 2 * half / n) < 1e-9 * max(1, 2 * half / n)
        okf = (
            (p["finer_than_cells"] == (p["pixel_kpc"] < p["cell_support_kpc"]["p50"]))
            if p["cell_support_kpc"]
            else True
        )
        okt = p["n_cells_total"] == int(B.n) and p["bundle_bytes"] == B.bytes
        ok = okc and oks and okp and okf and okt
        bad += not ok
        res["checks"].append(
            dict(
                name="provenance",
                ok=bool(ok),
                key=[view, m["field"], fov, n],
                n_in_view=[p["n_cells_in_view"], cnt],
                support=[p["cell_support_kpc"], st],
                ok_parts=[okc, oks, okp, okf, okt],
            )
        )
    _write_json(f, res)
    print(oid, "provenance recheck, failed:", bad)


def cmd_cap(a):
    """Fast deposit on real cells: Fast vs Exact (no cap) and vs temet,
    for the views where pixels are much finer than the cells. Writes <obj>.cap.json."""
    S = Srv(a.server)
    oid = a.object
    res = dict(object_id=oid, rows=[])
    S.map(body(oid, "face", "nH", "column", 64, 400.0))
    bpath = find_bundle(a.cache, oid)
    if bpath is None:
        raise FileNotFoundError(f"bundle not found for object {oid!r} under {a.cache!r}")
    B = Bundle(bpath, oid)
    try:
        from temet.util.sphMap import sphMap
    except Exception:
        sphMap = None
    for view in ("face",):
        u, v, w = B.uvw(view)
        for fov, n in ((100.0, 2048), (20.0, 2048), (20.0, 4096)):
            half = fov / 2
            pix = fov / n
            f = S.map(body(oid, view, "nH", "column", n, fov))
            e = S.map(body(oid, view, "nH", "column", n, fov, deposition="exact_cubic"))
            row = dict(
                view=view,
                fov=fov,
                n=n,
                pix_kpc=pix,
                coarse_mass_frac=coarse_mass_frac(B, view, half, n),
                coarse_cells=f["map"]["coarse_cells"] if f["status"] == 200 else None,
                fast_status=f["status"],
                exact_status=e["status"],
                exact_code=e.get("code"),
                fast_wall_s=f["wall_s"],
                exact_wall_s=e["wall_s"],
                prov=(f.get("prov") or {}).get("cell_support_kpc"),
            )
            if f["status"] == 200 and e["status"] == 200:
                lin = 10.0 ** np.where(np.isfinite(e["vals"]), e["vals"], -99)
                mask = lin > 1e-2 * lin.max()
                row["fast_vs_exact"] = dex_stats(f["vals"], e["vals"], mask)
                row["mass_rel_fast_vs_exact"] = map_mass(f["vals"], half, n) / map_mass(e["vals"], half, n) - 1
                row["peak_dex_fast_minus_exact"] = float(np.nanmax(f["vals"]) - np.nanmax(e["vals"]))
            if sphMap is not None and f["status"] == 200:
                sel = (np.abs(u) - B.h < half) & (np.abs(v) - B.h < half) & B.ok
                pos = np.stack([u[sel], v[sel], w[sel]], 1)
                L = max(4 * half, 2 * np.abs(pos).max() + 10)
                col = np.asarray(
                    sphMap(
                        pos,
                        B.h[sel],
                        (B.nh * B.vol / VOLC)[sel],
                        None,
                        [0, 1],
                        [fov, fov, L],
                        [L, L, L],
                        [0, 0, 0],
                        [n, n],
                        3,
                        colDens=False,
                        nThreads=4,
                    )
                ).reshape(n, n)
                t = np.where(col > 0, np.log10(np.maximum(col * VOLC / (pix * pix) * KPC_TO_CM, 1e-300)), np.nan)
                lin = 10.0 ** np.where(np.isfinite(t), t, -99)
                mask = lin > 1e-2 * lin.max()
                row["fast_vs_temet"] = dex_stats(f["vals"], t, mask)
                if e["status"] == 200:
                    row["exact_vs_temet"] = dex_stats(e["vals"], t, mask)
            res["rows"].append(row)
            print(
                oid,
                json.dumps({k: (round(x, 4) if isinstance(x, float) else x) for k, x in row.items() if k != "prov"})[
                    :400
                ],
                flush=True,
            )
    _write_json(_safe_output_path(a.out, f"{oid}.cap.json"), res)


def _check(cond, msg=""):
    if not cond:
        raise AssertionError(msg)


def cmd_selftest(a):
    """Harness self-checks that need no server: they guard the reference code the verdicts depend on."""
    import tempfile

    # 1 the projected kernel table: unit centre, zero at the edge, monotone, integrates to the analytic 2D normalisation
    k = kern(np.linspace(0, 1, 513))
    _check(k[0] == 1.0 and k[-1] == 0.0 and (np.diff(k) <= 1e-12).all(), "kernel monotonicity failed")

    # 2 brute_fast on one isolated cell conserves its column mass and is symmetric
    class One(Bundle):
        def __init__(self):
            self.n = 1
            self.ok = np.array([True])
            self.pos = np.zeros((1, 3))
            self.h = np.array([3.0])
            self.vol = np.array([2.0])
            self.nh = np.array([1.0])
            self.m = np.array([2.0 / VOLC])
            self.T = np.array([1e5])
            self.Z = np.array([0.3])
            self.xhat, self.yhat, self.lhat = np.eye(3)

    o = One()
    n, half = 64, 8.0
    pix = 2 * half / n
    out = brute_fast(o, "face", half, n, ["nH", "T", "Z"])
    lin = 10.0 ** out["nH"]
    tot = np.nansum(lin) * pix * pix / KPC_TO_CM
    _check(abs(tot / (o.nh[0] * o.vol[0]) - 1) < 1e-9, str(tot))  # column mass = nH V
    _check(
        np.allclose(np.nanmax(np.abs(out["T"] - 5.0)), 0, atol=1e-9)
        and np.allclose(np.nanmax(np.abs(out["Z"] - math.log10(0.3))), 0, atol=1e-9),
        "weighted T/Z mismatch",
    )
    _check(np.allclose(out["nH"], out["nH"][::-1, ::-1], equal_nan=True), "asymmetric nH kernel")
    # 3 mass bounds bracket the truth for a cell inside / straddling the edge
    lo, hi = ref_mass_bounds(o, "face", half, n)
    _check(lo == hi == o.m[0], "inside mass bounds mismatch")
    o.pos[0] = [half - 0.5, 0, 0]
    lo, hi = ref_mass_bounds(o, "face", half, n)
    _check(lo == 0 and hi == o.m[0], "straddling mass bounds mismatch")
    # 4 blockmean and the cgsbin decoder
    a_ = np.log10(np.arange(1, 17, dtype=np.float32).reshape(4, 4))
    _check(abs(blockmean(a_, 2)[0, 0] - np.mean([1, 2, 5, 6])) < 1e-6, "blockmean mismatch")
    hdr = json.dumps({"width": 4, "values": {"$cgsbin": ["f32", 0, 4]}}).encode()
    hdr += b" " * ((-(12 + len(hdr))) % 8)
    raw = b"CGSBIN01" + struct.pack("<I", len(hdr)) + hdr + np.array([1, 2, 3, np.nan], "<f4").tobytes()
    d = decode_bin(raw)
    _check(d["width"] == 4 and d["values"][2] == 3.0 and np.isnan(d["values"][3]), "decode_bin mismatch")
    # 5 CGS1 reader on a file we write ourselves (header, 12 columns, element block, frame trailer)
    n_ = 5
    cols = np.arange(12 * n_, dtype="<f4").reshape(12, n_) + 1
    cols[10] = 1.0
    cols[6] = 1.0
    flags = (1 << 6) | (1 << 7)
    tmp_name = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".cgs1", delete=False) as f:
            tmp_name = f.name
            f.write(
                struct.pack("<4sIQ", b"CGS1", 4, n_)
                + struct.pack("<6d", 0, 0, 0, 0, 0, 100.0)
                + struct.pack("<II", 0, flags)
            )
            f.write(cols.tobytes())
            f.write(np.zeros((8, n_), "<f4").tobytes())
            f.write(struct.pack("<9d", 1, 0, 0, 0, 1, 0, 0, 0, 1))
            f.write(struct.pack("<Q", 0))
        b = Bundle(tmp_name)
    finally:
        if tmp_name and os.path.exists(tmp_name):
            os.unlink(tmp_name)
    _check(b.n == n_ and np.allclose(b.x, cols[0]) and np.allclose(b.xhat, [1, 0, 0]) and b.nstar == 0, "CGS1 mismatch")
    print("selftest ok")


def cmd_convx(a):
    """Convergence of Fast vs Exact: block-average the 2048 map to 512 and compare with the 512 map, same deposition."""
    S = Srv(a.server)
    oid = a.object
    res = dict(object_id=oid, rows=[])
    S.map(body(oid, "face", "nH", "column", 64, 400.0))
    bpath = find_bundle(a.cache, oid)
    if bpath is None:
        raise FileNotFoundError(f"bundle not found for object {oid!r} under {a.cache!r}")
    B = Bundle(bpath, oid)
    for fov in (100.0, 40.0):
        for dep in ("fast", "exact_cubic"):
            lo = S.map(body(oid, "face", "nH", "column", 512, fov, deposition=dep))
            hi = S.map(body(oid, "face", "nH", "column", 2048, fov, deposition=dep))
            row = dict(
                fov=fov,
                deposition=dep,
                lo_status=lo["status"],
                hi_status=hi["status"],
                hi_code=hi.get("code"),
                hi_wall_s=hi["wall_s"],
                coarse_mass_frac_2048=coarse_mass_frac(B, "face", fov / 2, 2048),
            )
            if hi["status"] == 200:
                row["nan_frac_2048"] = float(np.isnan(hi["vals"]).mean())
            if lo["status"] == 200 and hi["status"] == 200:
                bm = blockmean(hi["vals"], 4)
                bl = np.where(bm > 0, np.log10(np.maximum(bm, 1e-300)), np.nan)
                m = bm > 1e-2 * bm.max()
                row.update(dex_stats(lo["vals"], bl, m))
                row["mass_rel"] = map_mass(hi["vals"], fov / 2, 2048) / map_mass(lo["vals"], fov / 2, 512) - 1
            res["rows"].append(row)
            print(
                oid, json.dumps({k: (round(v, 4) if isinstance(v, float) else v) for k, v in row.items()}), flush=True
            )
    _write_json(_safe_output_path(a.out, f"{oid}.convx.json"), res)


def _decode_nh_cube(repo, oid, level):
    """Hosted viz pack nH cube (log10-u8, WebP atlas of 16 x 4 slices, R = q) as float cm^-3 [k, j, i]; needs Pillow."""
    import io
    from PIL import Image

    _require_safe_id(repo, "repo")
    _require_safe_id(oid, "object_id")
    base = f"https://huggingface.co/datasets/tanmay-starslab/{repo}/resolve/main/{oid}/viz/"
    man_url = _validate_http_url(
        base + "manifest_v2.json", allowed_schemes=("https",), allowed_hosts=("huggingface.co",)
    )
    with urllib.request.urlopen(man_url, timeout=60) as resp:  # nosec B310
        man = json.loads(resp.read())
    lv = man["levels"][level]
    n = lv["n"]
    if isinstance(n, bool) or not isinstance(n, int) or n <= 0:
        raise ValueError(f"invalid cube dimension n={n!r}")
    spec = man["gas"]["fields"]["nH"]["cubes"][level]
    paths = spec["webp"]["paths"]
    if not isinstance(paths, list) or not paths:
        raise ValueError("cube manifest has empty webp paths")
    q = np.zeros((n, n, n), np.uint8)
    for pi, path in enumerate(paths):
        if not isinstance(path, str) or not path or "\x00" in path or path.startswith("/") or "\\" in path:
            raise ValueError(f"unsafe cube webp path: {path!r}")
        if ".." in path.split("/"):
            raise ValueError(f"cube webp path escapes base URL: {path!r}")
        img_url = _validate_http_url(base + path, allowed_schemes=("https",), allowed_hosts=("huggingface.co",))
        with urllib.request.urlopen(img_url, timeout=120) as resp:  # nosec B310
            im = np.asarray(Image.open(io.BytesIO(resp.read())).convert("RGBA"))[..., 0]
        for s_ in range(64):
            k = 64 * pi + s_
            if k >= n:
                break
            x0, y0 = (s_ % 16) * n, (s_ // 16) * n
            q[k] = im[y0 : y0 + n, x0 : x0 + n]
    nh = np.where(
        q == 0, 0.0, 10.0 ** (spec["vmin"] + (q.astype(np.float64) - 1) * (spec["vmax"] - spec["vmin"]) / 254.0)
    )
    return nh, lv["half_kpc"], lv["voxel_kpc"], man


def cmd_cubes(a):
    """Hosted cell map vs the hosted 256^3 nH cube (the UI preview) of the same object, levels L1 and L2, planes xy, xz, yz."""
    import itertools

    S = Srv(a.server)
    oid = a.object
    with open(a.catalog, encoding="utf-8") as fh:
        cat = {r["oid"]: r for r in json.load(fh)}
    S.map(body(oid, "face", "nH", "column", 64, 400.0))
    res = dict(object_id=oid, checks=[])
    for level in ("L1", "L2"):
        nh, half, vox, man = _decode_nh_cube(cat[oid]["repo"], oid, level)
        n = nh.shape[0]
        cols = {
            "xy": np.log10(np.maximum(nh.sum(axis=0) * vox * KPC_CM, 1e-30)),
            "xz": np.log10(np.maximum(nh.sum(axis=1) * vox * KPC_CM, 1e-30)),
            "yz": np.log10(np.maximum(nh.sum(axis=2) * vox * KPC_CM, 1e-30)),
        }
        yy, xx = np.mgrid[0:n, 0:n]
        rr = np.hypot(xx - (n - 1) / 2, yy - (n - 1) / 2) * vox
        for view in ("xy", "xz", "yz"):
            r = S.map(body(oid, view, "nH", "column", n, 2 * half, depth_kpc=2 * half))
            if r["status"] != 200:
                res["checks"].append(dict(name="cube_vs_cells", ok=False, key=[level, view], status=r["status"]))
                continue
            h = r["vals"].astype(np.float64)
            c = cols[view]
            good = np.isfinite(h) & (rr < 0.8 * half) & (c > 16.0) & (h > 16.0)
            d = (h - c)[good]
            rows = []
            for fu, fv, tr in itertools.product([0, 1], [0, 1], [0, 1]):
                t = c.T if tr else c
                t = t[:, ::-1] if fu else t
                t = t[::-1, :] if fv else t
                rows.append(((fu, fv, tr), float(np.sqrt(((h - t)[good] ** 2).mean()))))
            rows.sort(key=lambda x: x[1])
            ident = [x[1] for x in rows if x[0] == (0, 0, 0)][0]
            rms = float(np.sqrt((d**2).mean()))
            res["checks"].append(
                dict(
                    name="cube_vs_cells",
                    ok=bool(rows[0][0] == (0, 0, 0) and rms < 0.15 and good.sum() > 1000),
                    key=[level, view],
                    voxel_kpc=vox,
                    half_kpc=half,
                    rms_dex=rms,
                    bias_dex=float(d.mean()),
                    p99=float(np.percentile(np.abs(d), 99)),
                    best_orientation=rows[0][0],
                    identity_rms=ident,
                    second_best_rms=rows[1][1],
                    n=int(good.sum()),
                )
            )
    _write_json(_safe_output_path(a.out, f"{oid}.cubes.json"), res)
    for c in res["checks"]:
        print(oid, json.dumps({k: (round(v, 4) if isinstance(v, float) else v) for k, v in c.items()}))


def cmd_holes(a):
    """Empty-pixel share of Fast vs Exact nH column, maxip, and minip maps (Exact has no support cap, so its empty pixels are the real voids)."""
    S = Srv(a.server)
    oid = a.object
    res = dict(object_id=oid, rows=[])
    S.map(body(oid, "face", "nH", "column", 64, 400.0))
    for fov, n in ((400.0, 512), (100.0, 512), (20.0, 512), (100.0, 2048), (20.0, 2048)):
        f = S.map(body(oid, "face", "nH", "column", n, fov))
        e = S.map(body(oid, "face", "nH", "column", n, fov, deposition="exact_cubic"))
        mx = S.map(body(oid, "face", "nH", "maxip", n, fov))
        mn = S.map(body(oid, "face", "nH", "minip", n, fov))
        row = dict(
            fov=fov,
            n=n,
            fast_status=f["status"],
            exact_status=e["status"],
            exact_code=e.get("code"),
            maxip_status=mx["status"],
            minip_status=mn["status"],
        )
        if f["status"] == 200:
            row["fast_nan"] = float(np.isnan(f["vals"]).mean())
        if e["status"] == 200:
            row["exact_nan"] = float(np.isnan(e["vals"]).mean())
        for tag, m in (("maxip", mx), ("minip", mn)):
            if m["status"] == 200:
                row[f"{tag}_nan"] = float(np.isnan(m["vals"]).mean())
                prov = m.get("prov") or {}
                row[f"{tag}_support_capped_cells"] = prov.get("support_capped_cells", m["map"].get("support_capped_cells"))
                row[f"{tag}_coarse_cells"] = m["map"].get("coarse_cells")
        res["rows"].append(row)
    _write_json(_safe_output_path(a.out, f"{oid}.holes.json"), res)
    print(
        oid,
        [
            (
                r["fov"],
                r["n"],
                round(r.get("fast_nan", -1), 3),
                round(r.get("exact_nan", -1), 3),
                round(r.get("maxip_nan", -1), 3),
                round(r.get("minip_nan", -1), 3),
            )
            for r in res["rows"]
        ],
    )


# ---------------------------------------------------------------- determinism across servers


def cmd_cmp(a):
    """Compare the same request on two servers (different thread counts): bit equality."""
    A, Bsrv = Srv(a.server), Srv(a.server2)
    out = []
    for view, f, m, n, fov in (
        ("face", "nH", "column", 1024, 100.0),
        ("face", "T", "weighted", 1024, 400.0),
        ("edge", "Z", "weighted", 512, 20.0),
    ):
        ra, rb = A.map(body(a.object, view, f, m, n, fov)), Bsrv.map(body(a.object, view, f, m, n, fov))
        if ra["status"] != 200 or rb["status"] != 200:
            out.append(dict(key=(view, f, n, fov), ok=False, status=(ra["status"], rb["status"])))
            continue
        eq = bool(np.array_equal(ra["vals"], rb["vals"], equal_nan=True))
        if eq:
            d = 0.0
        else:
            diff = np.abs(ra["vals"] - rb["vals"])
            d = float(np.nanmax(diff)) if np.any(~np.isnan(diff)) else float("nan")
        out.append(
            dict(
                key=(view, f, n, fov),
                ok=eq,
                max_abs_diff=float(d),
                n_diff=int((ra["vals"] != rb["vals"]).sum()) - int((np.isnan(ra["vals"]) & np.isnan(rb["vals"])).sum()),
                wall=(ra["wall_s"], rb["wall_s"]),
            )
        )
    _write_json(
        _safe_output_path(a.out, f"{a.object}.threads.json"),
        dict(object_id=a.object, checks=out, server=a.server, server2=a.server2),
    )
    print(a.object, [(o["key"], o["ok"]) for o in out])


# ---------------------------------------------------------------- concurrency


def cmd_conc(a):
    import concurrent.futures as cf

    S = Srv(a.server)
    ids = a.objects.split(",")
    res = dict(clients=a.clients)
    t0 = time.time()
    # warm every object once
    for i in ids:
        S.map(body(i, "face", "nH", "column", 64, 400.0))
    res["warm_s"] = time.time() - t0

    def one(k, mode="sync"):
        oid = ids[k % len(ids)]
        t = time.time()
        retries = 0
        b = body(oid, "face", "T" if k % 2 else "nH", "weighted" if k % 2 else "column", a.n, 100.0)
        while True:
            if mode == "sync":
                st, r, _ = S.call("POST", "/api/maps/render", b, binary=True)
                if st in (503, 429) and time.time() - t < 300:
                    retries += 1
                    time.sleep(1.0)
                    continue
                return dict(
                    client=k,
                    oid=oid,
                    status=st,
                    code=r.get("code") if isinstance(r, dict) else None,
                    wall_s=time.time() - t,
                    retries=retries,
                    render_ms=((r.get("provenance") or {}).get("elapsed_ms") or {}).get("render")
                    if isinstance(r, dict)
                    else None,
                )
            st, j, _ = S.call("POST", "/api/maps/jobs", b)  # what the UI does: jobs only, the server queues them
            if st != 202:
                return dict(
                    client=k,
                    oid=oid,
                    status=st,
                    code=j.get("code") if isinstance(j, dict) else None,
                    wall_s=time.time() - t,
                    retries=0,
                    render_ms=None,
                )
            jid = urllib.parse.quote(str(j["id"]), safe="") if isinstance(j, dict) and j.get("id") else None
            if jid is None:
                return dict(
                    client=k,
                    oid=oid,
                    status=st,
                    code="invalid_response",
                    wall_s=time.time() - t,
                    retries=0,
                    render_ms=None,
                )
            g = {}
            while time.time() - t < 1800:
                s2, g_resp, _ = S.call("GET", f"/api/maps/jobs/{jid}?result=false")
                if not isinstance(g_resp, dict):
                    g = {"state": "failed", "error_status": s2, "error_code": "invalid_response"}
                    break
                g = g_resp
                if s2 != 200:
                    g = dict(g, state="failed", error_status=g.get("error_status", s2))
                    break
                if g.get("state") in ("done", "failed", "cancelled"):
                    break
                time.sleep(0.2)
            return dict(
                client=k,
                oid=oid,
                status=200 if g.get("state") == "done" else g.get("error_status", 0),
                code=g.get("error_code"),
                wall_s=time.time() - t,
                retries=0,
                render_ms=None,
                state=g.get("state"),
            )

    # serial baseline
    res["serial"] = [one(k, "sync") for k in range(min(len(ids), 4))]
    t = time.time()
    with cf.ThreadPoolExecutor(a.clients) as ex:
        par = list(ex.map(lambda k: one(k, "sync"), range(a.clients)))
    res["parallel"] = par
    res["parallel_wall_s"] = time.time() - t
    t = time.time()
    with cf.ThreadPoolExecutor(a.clients) as ex:
        res["parallel_jobs"] = list(ex.map(lambda k: one(k, "job"), range(a.clients)))
    res["parallel_jobs_wall_s"] = time.time() - t

    # first-try refusals when the 8 clients do not retry (what a naive client sees)
    def raw(k):
        oid = ids[k % len(ids)]
        st, r, _ = S.call("POST", "/api/maps/render", body(oid, "face", "nH", "column", a.n, 100.0), binary=True)
        return st

    with cf.ThreadPoolExecutor(a.clients) as ex:
        res["parallel_first_try_status"] = list(ex.map(raw, range(a.clients)))
    # cold stampede: one object, empty cache, 8 clients at once (needs a fresh object id argument)
    if a.cold:
        t = time.time()

        def cold(k):
            tt = time.time()
            r = S.map(body(a.cold, "face", "nH", "column", 512, 400.0))
            return dict(
                client=k,
                status=r["status"],
                code=r.get("code"),
                wall_s=time.time() - tt,
                prov=(r.get("prov") or {}).get("cache"),
                dl=(r.get("prov") or {}).get("elapsed_ms", {}).get("download"),
            )

        with cf.ThreadPoolExecutor(a.clients) as ex:
            res["stampede"] = list(ex.map(cold, range(a.clients)))
        res["stampede_wall_s"] = time.time() - t
    _read_proc_mem(a.pid, res)
    _write_json(_safe_output_path(a.out, "concurrency.json"), res)
    ok = sum(1 for p in par if p["status"] == 200)
    print(
        f"concurrency: {ok}/{len(par)} ok, wall {res['parallel_wall_s']:.1f}s, serial first {res['serial'][0]['wall_s']:.1f}s"
    )


# ---------------------------------------------------------------- temet reference


def cmd_temet(a):
    from temet.util.sphMap import sphMap

    S = Srv(a.server)
    oid = a.object
    S.map(body(oid, "face", "nH", "column", 64, 400.0))
    res = dict(object_id=oid, rows=[])
    bpath = find_bundle(a.cache, oid)
    if bpath is None:
        raise FileNotFoundError(f"bundle not found for object {oid!r} under {a.cache!r}")
    B = Bundle(bpath, oid)
    for view in VIEWS:
        for fov in (a.fov,):
            half = fov / 2
            n = a.n
            pix = fov / n
            u, v, w = B.uvw(view)
            sel = (np.abs(u) - B.h < half) & (np.abs(v) - B.h < half) & B.ok
            # temet frame: positions (u, v, w) with axes [0,1], box centre 0; hsml = kernel support (same as the server)
            pos = np.stack([u[sel], v[sel], w[sel]], 1)
            h = B.h[sel]
            L = max(4 * half, 2 * np.abs(pos).max() + 10)
            for fld, meth in FIELDS:
                r = S.map(body(oid, view, fld, meth, n, fov))
                if r["status"] != 200:
                    res["rows"].append(dict(view=view, field=fld, status=r["status"]))
                    continue
                mass = (B.nh * B.vol / VOLC)[sel] if fld == "nH" else B.m[sel]
                col = np.asarray(
                    sphMap(
                        pos,
                        h,
                        mass,
                        None,
                        [0, 1],
                        [fov, fov, L],
                        [L, L, L],
                        [0, 0, 0],
                        [n, n],
                        3,
                        colDens=False,
                        nThreads=2,
                    )
                ).reshape(n, n)  # Msun per pixel; temet normalises each cell to its mass
                if fld == "nH":
                    # mass per pixel -> H column: x VOLC (nh V = m VOLC) / pix^2 * KPC_TO_CM
                    t_lin = col * VOLC / (pix * pix) * KPC_TO_CM
                    t = np.where(t_lin > 0, np.log10(np.maximum(t_lin, 1e-300)), np.nan)
                    mask = (10 ** np.where(np.isfinite(t), t, -99)) > 1e-3 * np.nanmax(10**t)
                    # mass: sum comparison
                    srv = map_mass(r["vals"], half, n)
                    trf = float((t_lin.sum()) * pix * pix / KPC_TO_CM / VOLC)
                    row = dict(view=view, field=fld, total_rel=srv / trf - 1, **dex_stats(r["vals"], t, mask))
                else:
                    q = B.T[sel] if fld == "T" else B.Z[sel]
                    num = np.asarray(
                        sphMap(
                            pos,
                            h,
                            mass * q,
                            None,
                            [0, 1],
                            [fov, fov, L],
                            [L, L, L],
                            [0, 0, 0],
                            [n, n],
                            3,
                            colDens=False,
                            nThreads=2,
                        )
                    ).reshape(n, n)
                    with np.errstate(divide="ignore", invalid="ignore"):
                        t_lin = num / col
                    t = np.where(t_lin > 0, np.log10(t_lin), np.nan)
                    mask = np.isfinite(t) & np.isfinite(r["vals"])
                    row = dict(view=view, field=fld, **dex_stats(r["vals"], t, mask))
                row.update(fov=fov, n=n, cells=int(sel.sum()), cell_pix_med=float(np.median(h) / pix))
                res["rows"].append(row)
    _write_json(_safe_output_path(a.out, f"{oid}.temet.json"), res)
    for r in res["rows"]:
        print(oid, {k: (round(v, 5) if isinstance(v, float) else v) for k, v in r.items()})


# ---------------------------------------------------------------- main


def main():
    p = argparse.ArgumentParser()
    sp = p.add_subparsers(dest="cmd", required=True)
    for name in ("run", "extra", "cmp", "temet", "conc", "prov", "cap", "selftest", "convx", "cubes", "holes"):
        q = sp.add_parser(name)
        q.add_argument("--server", required=(name != "selftest"))
        q.add_argument("--out", required=(name != "selftest"))
        q.add_argument("--cache")
        q.add_argument("--object")
        q.add_argument("--pid", type=int)
        q.add_argument("--sha")
        q.add_argument("--expected-bytes", type=int)
        q.add_argument("--cube")
        q.add_argument("--cube-half", type=float, default=100.0)
        q.add_argument("--server2")
        q.add_argument("--objects")
        q.add_argument("--clients", type=int, default=8)
        q.add_argument("--n", type=int, default=2048)
        q.add_argument("--cold")
        q.add_argument("--fov", type=float, default=40.0)
        q.add_argument("--catalog")
    a = p.parse_args()
    if a.n <= 0:
        p.error("--n must be a positive integer")
    if a.clients <= 0:
        p.error("--clients must be a positive integer")
    if not math.isfinite(a.fov) or a.fov <= 0.0:
        p.error("--fov must be a finite positive number")
    if not math.isfinite(a.cube_half) or a.cube_half <= 0.0:
        p.error("--cube-half must be a finite positive number")
    if a.pid is not None and a.pid <= 0:
        p.error("--pid must be a positive integer")
    if a.object is not None:
        try:
            _require_safe_id(a.object, "--object")
        except ValueError as exc:
            p.error(str(exc))
    if a.cold is not None:
        try:
            _require_safe_id(a.cold, "--cold")
        except ValueError as exc:
            p.error(str(exc))
    if a.cmd != "selftest":
        try:
            _validate_http_url(a.server)
            if a.server2 is not None:
                _validate_http_url(a.server2)
        except ValueError as exc:
            p.error(str(exc))
        os.makedirs(a.out, exist_ok=True)
    dict(
        run=cmd_run,
        extra=cmd_extra,
        cmp=cmd_cmp,
        temet=cmd_temet,
        conc=cmd_conc,
        prov=cmd_prov,
        cap=cmd_cap,
        selftest=cmd_selftest,
        convx=cmd_convx,
        cubes=cmd_cubes,
        holes=cmd_holes,
    )[a.cmd](a)


if __name__ == "__main__":
    main()
