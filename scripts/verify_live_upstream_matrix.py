#!/usr/bin/env python3
"""Live-server verification & latency benchmark harness for HaloSight.

Probes a running HaloSight ``cgs-server`` instance (default ``http://127.0.0.1:8790``)
using only the Python standard library and records:

1. Core health, ``/api/backends/status`` (cold ``?refresh=true``, warm ``HIT``,
   and explicit ``?refresh=true`` cache-bypass verification), and ``/api/envs``
   telemetry.
2. End-to-end verification of ``#2172`` ``POST /api/hosted/raycast`` (Option B CGS1
   bundle lookup, ``prefer_local`` cache-only check, SSRF prefix confinement) and
   hosted catalog/spectrum endpoints with gzip payload-savings measurements.
3. All 46 canonical ``/api/toolkits/<id>/status`` endpoints across both a cold
   (``?refresh=true``, ``x-cgs-cache: MISS``) pass and a warm second-pass
   (``x-cgs-cache: HIT``) to measure TTL cache speedup, tracking the 35/46
   ``uv``-managed upstream toolkits and 8/8 compiled binary probes.
4. Representative ``POST /api/toolkits/<id>/run`` and ``/upstream`` execution probes
   with measured latency (ms), HTTP status, gzip compression ratio, and honest
   provenance (``real_upstream`` vs ``analytical_preview``).

Usage::

    python3 scripts/verify_live_upstream_matrix.py \\
        --base-url http://127.0.0.1:8790 \\
        --json-out /tmp/cgs/live_upstream_matrix.json
"""

from __future__ import annotations

import argparse
import gzip
import io
import json
import math
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_BASE_URL = "http://127.0.0.1:8790"
DEFAULT_HOSTED_BASE_URL = (
    "https://huggingface.co/datasets/tanmay-starslab/"
    "tng50-mwm31-web-3/resolve/main/342447"
)
DEFAULT_HOSTED_OBJECT_ID = "cgm-342447"

# Canonical 46 toolkit IDs mounted under /api/toolkits/<id>/status.
CANONICAL_TOOLKITS: tuple[str, ...] = (
    "agama",
    "arepo-sublink",
    "athena",
    "bagpipes",
    "camb-class",
    "cigale",
    "cloudy",
    "colossus",
    "dsps",
    "eazy-sextractor",
    "emcee-dynesty",
    "enzo-grackle",
    "galapy",
    "galax",
    "galfit",
    "galpy-gala",
    "gizmo-fire",
    "grizli",
    "halotools",
    "halox",
    "lenstronomy",
    "linetools",
    "mesa",
    "msaexp",
    "phoebe",
    "pianistpy",
    "powderday",
    "ppxf",
    "prospector",
    "pyigm",
    "pynbody-tangos",
    "pyneb",
    "radex",
    "ramses",
    "rascas",
    "rbcodes",
    "rebound",
    "rockstar",
    "skirt",
    "smart",
    "swift",
    "thor",
    "trident-yt",
    "voigtfit",
    "vpfit",
    "xspec",
)

# Canonical 35/46 direct uv-managed upstream toolkits (matches toolkit_upstream_matrix.ENDPOINT_UPSTREAM).
UV_MANAGED_TOOLKITS: frozenset[str] = frozenset(
    {
        "agama",
        "arepo-sublink",
        "bagpipes",
        "camb-class",
        "cigale",
        "colossus",
        "dsps",
        "eazy-sextractor",
        "emcee-dynesty",
        "galapy",
        "galax",
        "galfit",
        "galpy-gala",
        "gizmo-fire",
        "grizli",
        "halotools",
        "halox",
        "lenstronomy",
        "linetools",
        "msaexp",
        "phoebe",
        "pianistpy",
        "ppxf",
        "prospector",
        "pyigm",
        "pynbody-tangos",
        "pyneb",
        "radex",
        "ramses",
        "rbcodes",
        "rebound",
        "rockstar",
        "swift",
        "trident-yt",
        "voigtfit",
    }
)

# Canonical 8/8 compiled binary toolkits probed by /api/backends/status.
COMPILED_BINARY_TOOLKITS: frozenset[str] = frozenset(
    {
        "cloudy",
        "galfit",
        "rascas",
        "rockstar",
        "skirt",
        "thor",
        "vpfit",
        "xspec",
    }
)

# Representative cross-section for POST /api/toolkits/<id>/run latency + provenance probes
# (all 8 compiled binary toolkits + 10 uv-managed upstream toolkits across all science domains).
DEFAULT_RUN_SAMPLE_TOOLKITS: tuple[str, ...] = (
    "trident-yt",
    "ramses",
    "arepo-sublink",
    "cloudy",
    "vpfit",
    "skirt",
    "galfit",
    "rascas",
    "rockstar",
    "thor",
    "xspec",
    "camb-class",
    "cigale",
    "colossus",
    "emcee-dynesty",
    "linetools",
    "pyigm",
    "radex",
)


MAX_DECODED_BYTES = 64 * 1024 * 1024


def _validate_http_url(url: str, *, allow_query_fragment: bool = False) -> str:
    """Validate that a URL uses http:// or https:// with a clean host and valid port."""
    if not isinstance(url, str):
        raise ValueError(f"Invalid URL {url!r}: expected a string")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        raise ValueError("Invalid URL: control characters are not allowed")
    cleaned = url.strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError(f"Invalid URL {url!r}: only http:// and https:// URLs with a host are allowed")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise ValueError("Invalid URL: embedded credentials (userinfo) are not allowed")
    if "\\" in parsed.netloc:
        raise ValueError("Invalid URL: backslash is not allowed in host authority")
    if not allow_query_fragment and (parsed.query or parsed.fragment):
        raise ValueError("Invalid URL: query strings and fragments are not allowed in base_url")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid port in URL {url!r}: {exc}") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError(f"Invalid port {port} in URL {url!r}: must be in 1..=65535")
    return cleaned


def _validate_timeout(timeout: float) -> float:
    if isinstance(timeout, bool):
        raise ValueError(f"timeout must be a finite positive number, got {timeout!r}")
    val = float(timeout)
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"timeout must be a finite positive number, got {timeout!r}")
    return val


def compute_gzip_savings_pct(wire_bytes: int, decoded_bytes: int) -> float:
    """Return gzip compression savings percentage (0.0 when uncompressed or empty)."""
    if (
        isinstance(wire_bytes, bool)
        or isinstance(decoded_bytes, bool)
        or not math.isfinite(wire_bytes)
        or not math.isfinite(decoded_bytes)
        or decoded_bytes <= 0
        or wire_bytes <= 0
    ):
        return 0.0
    return round((1.0 - (wire_bytes / decoded_bytes)) * 100.0, 2)


def compute_speedup_ratio(cold_ms: float, warm_ms: float) -> float | None:
    """Return ``cold_ms / warm_ms`` rounded to 2 decimals, or ``None`` if non-positive/non-finite."""
    if (
        isinstance(cold_ms, bool)
        or isinstance(warm_ms, bool)
        or not math.isfinite(cold_ms)
        or not math.isfinite(warm_ms)
        or cold_ms <= 0.0
        or warm_ms <= 0.0
    ):
        return None
    return round(cold_ms / warm_ms, 2)


def _decode_body(raw: bytes, content_encoding: str, *, max_bytes: int = MAX_DECODED_BYTES) -> bytes:
    if "gzip" in content_encoding.lower() and raw.startswith(b"\x1f\x8b"):
        with gzip.GzipFile(fileobj=io.BytesIO(raw)) as gz:
            decoded = gz.read(max_bytes + 1)
        if len(decoded) > max_bytes:
            raise ValueError(f"Decompressed gzip body exceeds {max_bytes} bytes")
        return decoded
    return raw


def probe_http(
    base_url: str,
    path: str,
    *,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    timeout: float = 30.0,
) -> dict[str, Any]:
    """Execute a single HTTP request with ``Accept-Encoding: gzip`` and return metrics."""
    clean_base = _validate_http_url(base_url, allow_query_fragment=False).rstrip("/")
    if not isinstance(path, str) or not path.startswith("/") or path.startswith("//"):
        raise ValueError(f"Invalid request path {path!r}: must start with a single '/'")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in path):
        raise ValueError("Invalid request path: control characters are not allowed")
    valid_timeout = _validate_timeout(timeout)
    url = _validate_http_url(clean_base + path, allow_query_fragment=True)
    headers: dict[str, str] = {"Accept-Encoding": "gzip"}
    body_bytes: bytes | None = None
    if payload is not None:
        body_bytes = json.dumps(payload, allow_nan=False).encode("utf-8")
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=body_bytes, headers=headers, method=method)
    t0 = time.perf_counter()
    status_code = 0
    resp_headers: dict[str, str] = {}
    raw_bytes = b""
    error_msg: str | None = None

    try:
        # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
        with urllib.request.urlopen(req, timeout=valid_timeout) as resp:  # nosec B310
            status_code = int(resp.status)
            resp_headers = {k.lower(): v for k, v in resp.headers.items()} if resp.headers else {}
            raw_bytes = resp.read()
    except urllib.error.HTTPError as exc:
        try:
            status_code = int(exc.code)
            resp_headers = {k.lower(): v for k, v in exc.headers.items()} if exc.headers else {}
            raw_bytes = exc.read()
        finally:
            exc.close()
    except Exception as exc:  # noqa: BLE001
        error_msg = f"{type(exc).__name__}: {exc}"

    latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    content_encoding = resp_headers.get("content-encoding", "")
    decoded_bytes = b""
    if raw_bytes:
        try:
            decoded_bytes = _decode_body(raw_bytes, content_encoding)
        except (OSError, EOFError, zlib.error, ValueError) as exc:
            error_msg = error_msg or f"{type(exc).__name__}: {exc}"
            decoded_bytes = b""

    parsed_json: Any = None
    if decoded_bytes:
        try:
            parsed_json = json.loads(decoded_bytes.decode("utf-8"))
        except Exception:  # noqa: BLE001
            parsed_json = None

    wire_len = len(raw_bytes)
    dec_len = len(decoded_bytes)
    gzip_enabled = "gzip" in content_encoding.lower()

    return {
        "method": method,
        "path": path,
        "status_code": status_code,
        "latency_ms": latency_ms,
        "gzip_enabled": gzip_enabled,
        "content_encoding": content_encoding or "identity",
        "wire_bytes": wire_len,
        "decoded_bytes": dec_len,
        "gzip_savings_pct": compute_gzip_savings_pct(wire_len, dec_len) if gzip_enabled else 0.0,
        "cache_status": resp_headers.get("x-cgs-cache"),
        "error": error_msg,
        "json": parsed_json,
    }


_GENERIC_AVAILABLE_KEYS: frozenset[str] = frozenset(
    {
        "native_available",
        "python_available",
        "numpy_available",
        "scipy_available",
        "astropy_available",
        "python_astropy_available",
        "h5py_available",
        "jax_available",
    }
)


_PREVIEW_MODE_VALUES: frozenset[str] = frozenset(
    {
        "analytical_preview",
        "analytical preview",
        "native_rust",
        "native_rust_only",
        "native_rust_fallback",
    }
)


def classify_status_provenance(payload: Any) -> str:
    """Classify a toolkit ``/status`` response as ``real_upstream`` or ``analytical_preview``."""
    if not isinstance(payload, dict):
        return "analytical_preview"

    # Authoritative bridge readiness keys take precedence when explicitly present.
    authoritative_keys = (
        "external_bridge_ready",
        "external_available",
        "python_bridge_available",
    )
    present_auth = [payload[k] for k in authoritative_keys if k in payload and isinstance(payload[k], bool)]
    if present_auth:
        return "real_upstream" if any(present_auth) else "analytical_preview"

    # Explicit fallback/preview mode strings override auxiliary dependency flags
    # (e.g., powderday with fsps_available=True but bridge_mode="native_rust_fallback").
    for mode_key in ("bridge_mode", "engine_mode", "active_mode", "mode"):
        mode_val = payload.get(mode_key)
        if isinstance(mode_val, str) and mode_val.strip().lower() in _PREVIEW_MODE_VALUES:
            return "analytical_preview"

    # Explicit binary/CLI availability flags.
    for key in (
        "upstream_executed",
        "available",
        "skirt_cli_detected",
        "radmc3d_cli_detected",
    ):
        if payload.get(key) is True:
            return "real_upstream"

    # Nested binary dicts (e.g. vpfit: {"vpfit": {"available": ...}, "voigtfit": {...}}).
    for val in payload.values():
        if isinstance(val, dict) and val.get("available") is True:
            return "real_upstream"

    # Toolkit-specific *_available flags (excluding generic runtime/shared libs).
    for key, val in payload.items():
        if key.endswith("_available") and key not in _GENERIC_AVAILABLE_KEYS and val is True:
            return "real_upstream"

    return "analytical_preview"


def classify_run_provenance(payload: Any) -> str:
    """Classify a toolkit ``/run`` or ``/upstream`` response as ``real_upstream`` or ``analytical_preview``."""
    if not isinstance(payload, dict):
        return "analytical_preview"

    if payload.get("upstream_executed") is True:
        return "real_upstream"

    engine_mode = str(payload.get("engine_mode") or "").lower()
    if engine_mode in {"upstream", "real_upstream", "external"}:
        return "real_upstream"

    engine_used = str(payload.get("engine_used") or payload.get("engine") or "").lower()
    if engine_used.startswith("upstream_") or "real_upstream" in engine_used:
        return "real_upstream"

    return "analytical_preview"


def _strip_json_payload(record: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in record.items() if k != "json"}


def _summarize_latencies(values: list[float]) -> dict[str, float]:
    clean = [
        float(v)
        for v in values
        if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))
    ]
    if not clean:
        return {"min_ms": 0.0, "median_ms": 0.0, "p95_ms": 0.0, "max_ms": 0.0}
    ordered = sorted(clean)
    p95_idx = min(len(ordered) - 1, int(round(0.95 * (len(ordered) - 1))))
    return {
        "min_ms": round(ordered[0], 2),
        "median_ms": round(statistics.median(ordered), 2),
        "p95_ms": round(ordered[p95_idx], 2),
        "max_ms": round(ordered[-1], 2),
    }


def run_verification(
    base_url: str,
    *,
    hosted_base_url: str = DEFAULT_HOSTED_BASE_URL,
    hosted_object_id: str = DEFAULT_HOSTED_OBJECT_ID,
    toolkits: tuple[str, ...] = CANONICAL_TOOLKITS,
    run_sample_toolkits: tuple[str, ...] = DEFAULT_RUN_SAMPLE_TOOLKITS,
    skip_upstream_exec: bool = False,
    timeout: float = 30.0,
) -> dict[str, Any]:
    """Run the full live verification and benchmark matrix against ``base_url``."""
    base_url = _validate_http_url(base_url, allow_query_fragment=False).rstrip("/")
    hosted_base_url = _validate_http_url(hosted_base_url, allow_query_fragment=False)
    timeout = _validate_timeout(timeout)
    started_at = datetime.now(timezone.utc).isoformat()

    # 1. Core endpoints (including #2201 cold/warm/refresh TTL cache verification)
    health_res = probe_http(base_url, "/api/health", timeout=timeout)
    backends_res = probe_http(base_url, "/api/backends/status?refresh=true", timeout=timeout)
    backends_warm_res = probe_http(base_url, "/api/backends/status", timeout=timeout)
    backends_refresh_res = probe_http(base_url, "/api/backends/status?refresh=true", timeout=timeout)
    envs_res = probe_http(base_url, "/api/envs", timeout=timeout)

    backends_cache_header_present = any(
        r["cache_status"] is not None
        for r in (backends_res, backends_warm_res, backends_refresh_res)
    )
    backends_cache_summary = {
        "cold_cache_status": backends_res["cache_status"],
        "cold_latency_ms": backends_res["latency_ms"],
        "warm_cache_status": backends_warm_res["cache_status"],
        "warm_latency_ms": backends_warm_res["latency_ms"],
        "refresh_cache_status": backends_refresh_res["cache_status"],
        "refresh_latency_ms": backends_refresh_res["latency_ms"],
        "speedup_ratio": compute_speedup_ratio(
            backends_res["latency_ms"], backends_warm_res["latency_ms"]
        ),
        "cache_header_present": backends_cache_header_present,
        "warm_hit_verified": backends_warm_res["cache_status"] == "HIT",
        "refresh_bypass_verified": backends_refresh_res["cache_status"] == "MISS",
    }

    backends_json = backends_res["json"] if isinstance(backends_res["json"], dict) else {}
    envs_json = envs_res["json"] if isinstance(envs_res["json"], dict) else {}

    installed_python_pkgs = [
        {"id": p.get("id"), "toolkit_id": p.get("toolkit_id"), "version": p.get("version")}
        for p in backends_json.get("packages", [])
        if isinstance(p, dict) and p.get("kind") == "python" and p.get("installed")
    ]
    binary_probes = [
        {
            "id": p.get("id"),
            "toolkit_id": p.get("toolkit_id"),
            "installed": bool(p.get("installed")),
            "version": p.get("version"),
            "binary_path": p.get("binary_path"),
        }
        for p in backends_json.get("packages", [])
        if isinstance(p, dict) and p.get("kind") == "binary"
    ]
    env_groups = [
        {
            "id": g.get("id"),
            "locked_packages": g.get("locked_packages"),
            "installed_lock": g.get("installed_lock"),
        }
        for g in envs_json.get("groups", [])
        if isinstance(g, dict)
    ]

    # 2. Hosted catalog, spectrum, and #2172 POST /api/hosted/raycast
    encoded_hosted = urllib.parse.quote(hosted_base_url, safe="")
    hosted_catalog_res = probe_http(
        base_url, f"/api/hosted/catalog?base_url={encoded_hosted}", timeout=timeout
    )
    hosted_spectrum_res = probe_http(
        base_url,
        f"/api/hosted/spectrum?base_url={encoded_hosted}&impact_b=0.25&azimuth_deg=45&inclination_deg=30",
        timeout=timeout,
    )
    hosted_raycast_live_res = probe_http(
        base_url,
        "/api/hosted/raycast",
        method="POST",
        payload={
            "object_id": hosted_object_id,
            "base_url": hosted_base_url,
            "impact_b": 0.25,
            "azimuth_deg": 45.0,
            "inclination_deg": 30.0,
        },
        timeout=timeout,
    )
    hosted_raycast_local_res = probe_http(
        base_url,
        "/api/hosted/raycast",
        method="POST",
        payload={
            "object_id": hosted_object_id,
            "base_url": hosted_base_url,
            "prefer_local": True,
            "impact_b": 0.25,
        },
        timeout=timeout,
    )
    hosted_raycast_ssrf_res = probe_http(
        base_url,
        "/api/hosted/raycast",
        method="POST",
        payload={
            "object_id": hosted_object_id,
            "bundle_url": "https://evil.example.com/gas.cgs1",
        },
        timeout=timeout,
    )

    live_rc_json = hosted_raycast_live_res["json"] if isinstance(hosted_raycast_live_res["json"], dict) else {}
    hosted_raycast_provenance = (
        "real_upstream"
        if hosted_raycast_live_res["status_code"] == 200 and live_rc_json.get("available") is True
        else "analytical_preview"
    )

    hosted_section = {
        "hosted_base_url": hosted_base_url,
        "hosted_object_id": hosted_object_id,
        "catalog": _strip_json_payload(hosted_catalog_res),
        "spectrum": _strip_json_payload(hosted_spectrum_res),
        "raycast_live": {
            **_strip_json_payload(hosted_raycast_live_res),
            "available": live_rc_json.get("available"),
            "source": live_rc_json.get("source"),
            "fallback_reason": live_rc_json.get("fallback_reason"),
            "checked_urls_count": len(live_rc_json.get("checked_urls", []))
            if isinstance(live_rc_json.get("checked_urls"), list)
            else 0,
            "provenance": hosted_raycast_provenance,
        },
        "raycast_prefer_local": {
            **_strip_json_payload(hosted_raycast_local_res),
            "source": (
                hosted_raycast_local_res["json"].get("source")
                if isinstance(hosted_raycast_local_res["json"], dict)
                else None
            ),
        },
        "raycast_ssrf_reject": {
            **_strip_json_payload(hosted_raycast_ssrf_res),
            "rejected_400": (
                hosted_raycast_ssrf_res["status_code"] == 400
                and hosted_raycast_ssrf_res["error"] is None
            ),
        },
    }

    # 3. All canonical /api/toolkits/<id>/status probes:
    #    Probe cold (?refresh=true -> x-cgs-cache: MISS) immediately followed by
    #    warm (x-cgs-cache: HIT) per toolkit so primed entries cannot expire
    #    against the 60s StatusProbeCache TTL on slow hosts.
    toolkit_status_rows: list[dict[str, Any]] = []
    for tid in toolkits:
        res = probe_http(base_url, f"/api/toolkits/{tid}/status?refresh=true", timeout=timeout)
        warm_res = probe_http(base_url, f"/api/toolkits/{tid}/status", timeout=timeout)
        payload = res["json"] if isinstance(res["json"], dict) else {}
        prov = classify_status_provenance(payload)
        toolkit_status_rows.append(
            {
                "toolkit_id": tid,
                "uv_managed": tid in UV_MANAGED_TOOLKITS,
                "compiled_binary": tid in COMPILED_BINARY_TOOLKITS,
                "env_group": payload.get("env_group"),
                "provenance": prov,
                "status_code": res["status_code"],
                "error": res["error"],
                "latency_ms": res["latency_ms"],
                "cache_status": res["cache_status"],
                "gzip_enabled": res["gzip_enabled"],
                "wire_bytes": res["wire_bytes"],
                "decoded_bytes": res["decoded_bytes"],
                "gzip_savings_pct": res["gzip_savings_pct"],
                "warm_status_code": warm_res["status_code"],
                "warm_error": warm_res["error"],
                "warm_latency_ms": warm_res["latency_ms"],
                "warm_cache_status": warm_res["cache_status"],
                "warm_gzip_enabled": warm_res["gzip_enabled"],
                "warm_wire_bytes": warm_res["wire_bytes"],
                "warm_decoded_bytes": warm_res["decoded_bytes"],
                "warm_gzip_savings_pct": warm_res["gzip_savings_pct"],
                "cache_speedup_ratio": compute_speedup_ratio(
                    res["latency_ms"], warm_res["latency_ms"]
                ),
            }
        )

    # 4. Representative POST /api/toolkits/<id>/run probes
    toolkit_run_rows: list[dict[str, Any]] = []
    for tid in run_sample_toolkits:
        if tid not in toolkits:
            continue
        res = probe_http(base_url, f"/api/toolkits/{tid}/run", method="POST", payload={}, timeout=timeout)
        payload = res["json"] if isinstance(res["json"], dict) else {}
        prov = classify_run_provenance(payload)
        toolkit_run_rows.append(
            {
                "toolkit_id": tid,
                "uv_managed": tid in UV_MANAGED_TOOLKITS,
                "compiled_binary": tid in COMPILED_BINARY_TOOLKITS,
                "engine_used": payload.get("engine_used") or payload.get("engine"),
                "engine_mode": payload.get("engine_mode") or payload.get("mode"),
                "provenance": prov,
                "status_code": res["status_code"],
                "error": res["error"],
                "latency_ms": res["latency_ms"],
                "gzip_enabled": res["gzip_enabled"],
                "wire_bytes": res["wire_bytes"],
                "decoded_bytes": res["decoded_bytes"],
                "gzip_savings_pct": res["gzip_savings_pct"],
            }
        )

    # 5. Live real-upstream execution probe (/api/toolkits/trident-yt/upstream)
    upstream_exec_rows: list[dict[str, Any]] = []
    if not skip_upstream_exec and "trident-yt" in toolkits:
        up_res = probe_http(
            base_url,
            "/api/toolkits/trident-yt/upstream",
            method="POST",
            payload={},
            timeout=max(timeout, 45.0),
        )
        up_json = up_res["json"] if isinstance(up_res["json"], dict) else {}
        upstream_exec_rows.append(
            {
                "toolkit_id": "trident-yt",
                "path": "/api/toolkits/trident-yt/upstream",
                "engine_used": up_json.get("engine_used"),
                "engine_mode": up_json.get("engine_mode"),
                "provenance": classify_run_provenance(up_json),
                "status_code": up_res["status_code"],
                "error": up_res["error"],
                "latency_ms": up_res["latency_ms"],
                "gzip_enabled": up_res["gzip_enabled"],
                "wire_bytes": up_res["wire_bytes"],
                "decoded_bytes": up_res["decoded_bytes"],
                "gzip_savings_pct": up_res["gzip_savings_pct"],
            }
        )

    # Aggregate summary
    status_ok = sum(
        1 for r in toolkit_status_rows if r["status_code"] == 200 and r["error"] is None
    )
    status_warm_ok = sum(
        1 for r in toolkit_status_rows if r["warm_status_code"] == 200 and r["warm_error"] is None
    )
    status_cold_miss = sum(1 for r in toolkit_status_rows if r["cache_status"] == "MISS")
    status_warm_hit = sum(1 for r in toolkit_status_rows if r["warm_cache_status"] == "HIT")
    status_cache_header_present = any(
        r["cache_status"] is not None or r["warm_cache_status"] is not None
        for r in toolkit_status_rows
    )
    status_gzip = sum(1 for r in toolkit_status_rows if r["gzip_enabled"])
    status_real_upstream = sum(1 for r in toolkit_status_rows if r["provenance"] == "real_upstream")
    uv_status_rows = [r for r in toolkit_status_rows if r["uv_managed"]]
    bin_status_rows = [r for r in toolkit_status_rows if r["compiled_binary"]]
    run_ok = sum(
        1 for r in toolkit_run_rows if r["status_code"] == 200 and r["error"] is None
    )

    status_cold_summary = _summarize_latencies([r["latency_ms"] for r in toolkit_status_rows])
    status_warm_summary = _summarize_latencies([r["warm_latency_ms"] for r in toolkit_status_rows])
    total_cold_ms = round(sum(r["latency_ms"] for r in toolkit_status_rows), 2)
    total_warm_ms = round(sum(r["warm_latency_ms"] for r in toolkit_status_rows), 2)
    status_cache_speedup = {
        "median_speedup": compute_speedup_ratio(
            status_cold_summary["median_ms"], status_warm_summary["median_ms"]
        ),
        "p95_speedup": compute_speedup_ratio(
            status_cold_summary["p95_ms"], status_warm_summary["p95_ms"]
        ),
        "max_speedup": compute_speedup_ratio(
            status_cold_summary["max_ms"], status_warm_summary["max_ms"]
        ),
        "total_cold_ms": total_cold_ms,
        "total_warm_ms": total_warm_ms,
        "total_speedup": compute_speedup_ratio(total_cold_ms, total_warm_ms),
    }

    backends_cache_ok = (
        not backends_cache_header_present
        or (
            backends_res["cache_status"] == "MISS"
            and backends_warm_res["cache_status"] == "HIT"
            and backends_refresh_res["cache_status"] == "MISS"
        )
    )
    status_cache_ok = (
        not status_cache_header_present
        or (
            status_cold_miss == len(toolkit_status_rows)
            and status_warm_hit == len(toolkit_status_rows)
        )
    )

    hosted_live_ok = hosted_raycast_live_res["error"] is None and (
        (
            hosted_raycast_live_res["status_code"] == 200
            and live_rc_json.get("available") is True
        )
        or (
            hosted_raycast_live_res["status_code"] == 404
            and live_rc_json.get("source") == "hosted_option_b_unavailable"
        )
    )
    local_rc_json = (
        hosted_raycast_local_res["json"]
        if isinstance(hosted_raycast_local_res["json"], dict)
        else {}
    )
    hosted_local_ok = hosted_raycast_local_res["error"] is None and (
        hosted_raycast_local_res["status_code"] == 200
        or (
            hosted_raycast_local_res["status_code"] == 404
            and local_rc_json.get("source") == "hosted_option_b_unavailable"
        )
    )
    upstream_exec_ok = all(
        r["status_code"] == 200 and r["error"] is None for r in upstream_exec_rows
    )

    overall_ok = (
        health_res["status_code"] == 200
        and health_res["error"] is None
        and backends_res["status_code"] == 200
        and backends_res["error"] is None
        and backends_warm_res["status_code"] == 200
        and backends_warm_res["error"] is None
        and backends_refresh_res["status_code"] == 200
        and backends_refresh_res["error"] is None
        and backends_cache_ok
        and envs_res["status_code"] == 200
        and envs_res["error"] is None
        and hosted_catalog_res["status_code"] == 200
        and hosted_catalog_res["error"] is None
        and hosted_spectrum_res["status_code"] == 200
        and hosted_spectrum_res["error"] is None
        and hosted_live_ok
        and hosted_local_ok
        and hosted_section["raycast_ssrf_reject"]["rejected_400"]
        and status_ok == len(toolkit_status_rows)
        and status_warm_ok == len(toolkit_status_rows)
        and status_cache_ok
        and run_ok == len(toolkit_run_rows)
        and upstream_exec_ok
    )

    return {
        "schema_version": "1.1",
        "timestamp_utc": started_at,
        "base_url": base_url,
        "overall_ok": overall_ok,
        "core": {
            "health": {
                **_strip_json_payload(health_res),
                "engine": health_res["json"].get("engine") if isinstance(health_res["json"], dict) else None,
                "version": health_res["json"].get("version") if isinstance(health_res["json"], dict) else None,
            },
            "backends_status": {
                **_strip_json_payload(backends_res),
                "python_version": backends_json.get("python_version"),
                "env_type": backends_json.get("env_type"),
                "total_packages": backends_json.get("total_packages"),
                "installed_packages": backends_json.get("installed_packages"),
                "toolkit_count": backends_json.get("toolkit_count"),
                "installed_python_packages": installed_python_pkgs,
                "compiled_binary_probes": binary_probes,
            },
            "backends_status_warm": _strip_json_payload(backends_warm_res),
            "backends_status_refresh": _strip_json_payload(backends_refresh_res),
            "backends_status_cache": backends_cache_summary,
            "envs": {
                **_strip_json_payload(envs_res),
                "groups": env_groups,
                "free_bytes": envs_json.get("free_bytes"),
            },
        },
        "hosted": hosted_section,
        "toolkit_status_matrix": toolkit_status_rows,
        "toolkit_run_matrix": toolkit_run_rows,
        "upstream_exec_probes": upstream_exec_rows,
        "summary": {
            "toolkits_probed": len(toolkit_status_rows),
            "toolkits_status_200": status_ok,
            "toolkits_status_warm_200": status_warm_ok,
            "toolkits_status_cold_miss": status_cold_miss,
            "toolkits_status_warm_hit": status_warm_hit,
            "toolkits_status_gzip": status_gzip,
            "toolkits_status_real_upstream": status_real_upstream,
            "toolkits_status_analytical_preview": len(toolkit_status_rows) - status_real_upstream,
            "uv_managed_probed": len(uv_status_rows),
            "uv_managed_200": sum(1 for r in uv_status_rows if r["status_code"] == 200),
            "compiled_binaries_probed": len(bin_status_rows),
            "compiled_binaries_200": sum(1 for r in bin_status_rows if r["status_code"] == 200),
            "run_probes_total": len(toolkit_run_rows),
            "run_probes_200": run_ok,
            "status_latency": status_cold_summary,
            "status_warm_latency": status_warm_summary,
            "status_cache_speedup": status_cache_speedup,
            "backends_status_cache": backends_cache_summary,
            "run_latency": _summarize_latencies([r["latency_ms"] for r in toolkit_run_rows]),
        },
    }


def render_markdown(report: dict[str, Any]) -> str:
    """Render a concise Markdown benchmark report from ``run_verification`` output."""
    s = report["summary"]
    core = report["core"]
    hosted = report["hosted"]
    bcache = s.get("backends_status_cache", {})
    scache = s.get("status_cache_speedup", {})
    warm_lat = s.get("status_warm_latency", {})
    b_speedup = f"{bcache['speedup_ratio']}x" if bcache.get("speedup_ratio") is not None else "n/a"
    med_speedup = f"{scache['median_speedup']}x" if scache.get("median_speedup") is not None else "n/a"
    p95_speedup = f"{scache['p95_speedup']}x" if scache.get("p95_speedup") is not None else "n/a"
    max_speedup = f"{scache['max_speedup']}x" if scache.get("max_speedup") is not None else "n/a"
    lines: list[str] = [
        "# Live Upstream Toolkit & Hosted Raycast Verification Matrix",
        "",
        f"- **Timestamp (UTC):** `{report['timestamp_utc']}`",
        f"- **Target Server:** `{report['base_url']}` "
        f"(`{core['health'].get('engine')}` v`{core['health'].get('version')}`)",
        f"- **Overall Pass:** `{'PASS' if report['overall_ok'] else 'FAIL'}`",
        "",
        "## Summary",
        "",
        "| Metric | Measured Value |",
        "| --- | --- |",
        f"| Canonical `/api/toolkits/<id>/status` 200 OK | `{s['toolkits_status_200']}/{s['toolkits_probed']}` |",
        f"| Canonical `/api/toolkits/<id>/status` warm `HIT` | `{s.get('toolkits_status_warm_hit', 0)}/{s['toolkits_probed']}` |",
        f"| `uv`-managed upstream toolkits status 200 OK | `{s['uv_managed_200']}/{s['uv_managed_probed']}` |",
        f"| Compiled binary probes status 200 OK | `{s['compiled_binaries_200']}/{s['compiled_binaries_probed']}` |",
        f"| Representative `/api/toolkits/<id>/run` 200 OK | `{s['run_probes_200']}/{s['run_probes_total']}` |",
        f"| `/api/backends/status` cold (`{bcache.get('cold_cache_status')}`) vs warm (`{bcache.get('warm_cache_status')}`) | "
        f"`{bcache.get('cold_latency_ms', 0.0)} ms` -> `{bcache.get('warm_latency_ms', 0.0)} ms` (`{b_speedup}`) |",
        f"| `/api/backends/status?refresh=true` bypass | `{bcache.get('refresh_cache_status')}` (`{bcache.get('refresh_latency_ms', 0.0)} ms`) |",
        f"| Status cold (`MISS`) latency (median / p95 / max) | `{s['status_latency']['median_ms']} ms` / "
        f"`{s['status_latency']['p95_ms']} ms` / `{s['status_latency']['max_ms']} ms` |",
        f"| Status warm (`HIT`) latency (median / p95 / max) | `{warm_lat.get('median_ms', 0.0)} ms` / "
        f"`{warm_lat.get('p95_ms', 0.0)} ms` / `{warm_lat.get('max_ms', 0.0)} ms` |",
        f"| Status warm-cache speedup (median / p95 / max) | `{med_speedup}` / `{p95_speedup}` / `{max_speedup}` |",
        f"| Run latency (median / p95 / max) | `{s['run_latency']['median_ms']} ms` / "
        f"`{s['run_latency']['p95_ms']} ms` / `{s['run_latency']['max_ms']} ms` |",
        f"| Hosted raycast SSRF confinement (`400`) | `{'PASS' if hosted['raycast_ssrf_reject']['rejected_400'] else 'FAIL'}` |",
        "",
        "## Hosted & `#2172` Raycast Probes",
        "",
        "| Probe | HTTP | Latency (ms) | Gzip | Wire / Decoded (B) | Savings (%) | Notes |",
        "| --- | ---: | ---: | --- | --- | ---: | --- |",
    ]
    for label, row, note in (
        ("GET /api/hosted/catalog", hosted["catalog"], f"cache={hosted['catalog'].get('cache_status')}"),
        ("GET /api/hosted/spectrum", hosted["spectrum"], f"cache={hosted['spectrum'].get('cache_status')}"),
        (
            "POST /api/hosted/raycast (live)",
            hosted["raycast_live"],
            f"source={hosted['raycast_live'].get('source')}, prov={hosted['raycast_live'].get('provenance')}",
        ),
        (
            "POST /api/hosted/raycast (prefer_local)",
            hosted["raycast_prefer_local"],
            f"source={hosted['raycast_prefer_local'].get('source')}",
        ),
        (
            "POST /api/hosted/raycast (SSRF reject)",
            hosted["raycast_ssrf_reject"],
            f"rejected_400={hosted['raycast_ssrf_reject'].get('rejected_400')}",
        ),
    ):
        lines.append(
            f"| `{label}` | {row['status_code']} | {row['latency_ms']:.1f} | "
            f"{row['content_encoding']} | {row['wire_bytes']} / {row['decoded_bytes']} | "
            f"{row['gzip_savings_pct']:.1f}% | {note} |"
        )

    lines.extend(
        [
            "",
            "## Toolkit `/run` & `/upstream` Execution Probes",
            "",
            "| Toolkit | HTTP | Latency (ms) | Wire / Decoded (B) | Gzip Savings | Provenance | Engine |",
            "| --- | ---: | ---: | --- | ---: | --- | --- |",
        ]
    )
    for row in report["toolkit_run_matrix"] + report["upstream_exec_probes"]:
        label = row.get("path") or f"/api/toolkits/{row['toolkit_id']}/run"
        lines.append(
            f"| `{label}` | {row['status_code']} | {row['latency_ms']:.1f} | "
            f"{row['wire_bytes']} / {row['decoded_bytes']} | {row['gzip_savings_pct']:.1f}% | "
            f"`{row['provenance']}` | `{row.get('engine_used') or ''}` |"
        )

    return "\n".join(lines) + "\n"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Verify live HaloSight upstream toolkits, binary probes, and hosted raycast endpoints."
    )
    parser.add_argument(
        "--base-url",
        default=DEFAULT_BASE_URL,
        help=f"Base URL of running cgs-server (default: {DEFAULT_BASE_URL})",
    )
    parser.add_argument(
        "--hosted-base-url",
        default=DEFAULT_HOSTED_BASE_URL,
        help="Hugging Face hosted dataset base URL under HF_ALLOWED_PREFIX",
    )
    parser.add_argument(
        "--hosted-object-id",
        default=DEFAULT_HOSTED_OBJECT_ID,
        help=f"Object ID for POST /api/hosted/raycast (default: {DEFAULT_HOSTED_OBJECT_ID})",
    )
    parser.add_argument(
        "--toolkits",
        default="",
        help="Optional comma-separated subset of toolkit IDs to probe (default: all 46 canonical toolkits)",
    )
    parser.add_argument(
        "--skip-upstream-exec",
        action="store_true",
        help="Skip slow real-upstream POST /api/toolkits/trident-yt/upstream execution probe",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=30.0,
        help="Per-request HTTP timeout in seconds (default: 30.0)",
    )
    parser.add_argument(
        "--json-out",
        type=Path,
        default=None,
        help="Optional output path for the structured JSON benchmark report",
    )
    parser.add_argument(
        "--markdown-out",
        type=Path,
        default=None,
        help="Optional output path for a Markdown benchmark report",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    toolkits = (
        tuple(t.strip() for t in args.toolkits.split(",") if t.strip())
        if args.toolkits.strip()
        else CANONICAL_TOOLKITS
    )
    try:
        report = run_verification(
            args.base_url,
            hosted_base_url=args.hosted_base_url,
            hosted_object_id=args.hosted_object_id,
            toolkits=toolkits,
            skip_upstream_exec=args.skip_upstream_exec,
            timeout=args.timeout,
        )
    except ValueError as exc:
        print(f"[verify_live_upstream_matrix] ERROR: {exc}", file=sys.stderr)
        return 2

    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    if args.markdown_out is not None:
        args.markdown_out.parent.mkdir(parents=True, exist_ok=True)
        args.markdown_out.write_text(render_markdown(report), encoding="utf-8")

    summary = report["summary"]
    bcache = summary["backends_status_cache"]
    print(
        f"[verify_live_upstream_matrix] base_url={report['base_url']} "
        f"overall_ok={report['overall_ok']} "
        f"status_200={summary['toolkits_status_200']}/{summary['toolkits_probed']} "
        f"warm_hit={summary['toolkits_status_warm_hit']}/{summary['toolkits_probed']} "
        f"backends_cache={bcache['cold_cache_status']}->{bcache['warm_cache_status']}->{bcache['refresh_cache_status']} "
        f"uv_managed={summary['uv_managed_200']}/{summary['uv_managed_probed']} "
        f"binaries={summary['compiled_binaries_200']}/{summary['compiled_binaries_probed']} "
        f"run_200={summary['run_probes_200']}/{summary['run_probes_total']}"
    )
    return 0 if report["overall_ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
