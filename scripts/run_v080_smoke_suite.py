#!/usr/bin/env python3
"""Wave 104A Deterministic v0.8.0 Release Verification Smoke Suite for HaloSight.

Runs deterministic offline release verification checks and optional live HTTP
server probes against a running HaloSight instance, emitting a structured JSON
report and exiting 0 if and only if every executed check passes.

Offline checks (always run):
  1. ui_invariants: executes `scripts/audit_ui_invariants.py --root <root>` and
     verifies exit code 0.
  2. cgssplt1_moment_conservation: runs a fast deterministic synthetic
     Astro-3DGS `CGSSPLT1` benchmark via `scripts/benchmark_astro_3dgs.py` and
     verifies exact float64 0th/1st/2nd moment conservation (<= 1e-12) and
     `CGSSPLT1` 64-byte round-trip mass conservation (<= 1e-12 f64).
  3. release_docs_and_paper: verifies `CHANGELOG.md` presence and Keep-a-Changelog
     structure, and validates `paper/ac_astro3dgs/` manuscript assets when present.
  4. astro_3dgs_scientific_boundary: statically verifies HaloSight's strict
     Astro-3DGS scientific boundary (training-free 3D & 2D rendering ONLY;
     1D QSO absorption spectroscopy never routed through splat modules/endpoints).

Optional live checks (ONLY when `--base-url <url>` is explicitly passed):
  5. live_api_health: `GET /api/health` (HTTP 200 + JSON object)
  6. live_docs: `GET /docs/` (HTTP 200 + non-empty body)
  7. live_splats_status: `GET /api/splats/status` (HTTP 200 + JSON object)

Usage:
  python3 scripts/run_v080_smoke_suite.py --offline
  python3 scripts/run_v080_smoke_suite.py --offline --json-out /tmp/v080-smoke.json
  python3 scripts/run_v080_smoke_suite.py --base-url http://127.0.0.1:8790

Exit codes:
  0  All executed checks passed.
  1  One or more checks failed.
  2  Invalid CLI arguments or configuration.
"""

from __future__ import annotations

import argparse
import dataclasses
import http.client
import importlib.util
import io
import json
import math
import os
import re
import subprocess
import sys
import time
import tokenize
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

DEFAULT_WORKSPACE_VERSION = "0.9.4"


def _read_workspace_version(root: Path) -> Optional[str]:
    cargo_toml = root / "Cargo.toml"
    if not cargo_toml.is_file():
        return None
    text = cargo_toml.read_text(encoding="utf-8", errors="replace")
    match = re.search(r'(?m)^version\s*=\s*"([^"]+)"', text)
    return match.group(1) if match else None


def resolve_release_metadata(root: Path) -> Tuple[str, str]:
    ws_version = _read_workspace_version(root) or DEFAULT_WORKSPACE_VERSION
    release_tag = f"v{ws_version}"
    return release_tag, f"{release_tag}-smoke-v1"


RELEASE_TAG, SCHEMA_VERSION = resolve_release_metadata(Path(__file__).resolve().parents[1])

DEFAULT_TIMEOUT_SECONDS = 5.0
# Hang guard only: the audit takes 36 s of one free core and over 60 s on a busy host.
AUDIT_TIMEOUT_SECONDS = 600.0
MAX_RESPONSE_BYTES = 4 * 1024 * 1024  # 4 MiB safety cap
MOMENT_CONSERVATION_F64_TOL = 1.0e-12
_HF_TOKEN_RE = re.compile(r"\bhf_[A-Za-z0-9]{8,}\b")
_BEARER_RE = re.compile(r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)


def _has_ctrl_or_space(text: str) -> bool:
    return any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in text)


def _redact_secrets(text: str, auth_token: Optional[str] = None) -> str:
    out = str(text)
    if isinstance(auth_token, str) and auth_token:
        for candidate in (auth_token, auth_token.strip()):
            if len(candidate) >= 4:
                out = out.replace(candidate, "***REDACTED***")
    out = _HF_TOKEN_RE.sub("hf_***REDACTED***", out)
    out = _BEARER_RE.sub(r"\1***REDACTED***", out)
    return out


def _reject_non_finite_json(token: str) -> Any:
    raise ValueError(f"non-finite JSON constant: {token!r}")


def _finite_or_none(value: float) -> Optional[float]:
    return value if math.isfinite(value) else None


def validate_timeout(value: float) -> float:
    """Validate that timeout is a finite positive number (rejecting booleans)."""
    if isinstance(value, bool):
        raise ValueError(f"--timeout must be a positive finite number, got {value!r}")
    try:
        parsed = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"--timeout must be a positive finite number, got {value!r}") from exc
    if not math.isfinite(parsed) or parsed <= 0.0:
        raise ValueError(f"--timeout must be a positive finite number, got {value!r}")
    return parsed


def _validate_auth_token(token: Optional[str]) -> Optional[str]:
    if token is None:
        return None
    if not isinstance(token, str):
        raise ValueError("Invalid auth token: expected string")
    if "\r" in token or "\n" in token:
        raise ValueError("Invalid auth token: CR/LF characters are not allowed")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in token):
        raise ValueError("Invalid auth token: control characters are not allowed")
    stripped = token.strip()
    return stripped or None


def _validate_probe_path(path: str) -> str:
    if not isinstance(path, str) or not path.startswith("/") or path.startswith("//"):
        raise ValueError(f"Invalid probe path {path!r}: must start with a single '/'")
    if "\\" in path or _has_ctrl_or_space(path):
        raise ValueError(f"Invalid probe path {path!r}: contains disallowed characters")
    path_only = urllib.parse.urlsplit(path).path
    if any(seg == ".." for seg in path_only.split("/")):
        raise ValueError(f"Invalid probe path {path!r}: path traversal is not allowed")
    return path


def _origin_tuple(url: str) -> Tuple[str, str, int]:
    parsed = urllib.parse.urlsplit(url)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    try:
        port = parsed.port
    except ValueError:
        port = None
    if port is None:
        port = 443 if scheme == "https" else 80
    return (scheme, host, port)


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Redirect handler allowing only http/https targets and stripping auth cross-origin."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> Optional[urllib.request.Request]:
        new_req = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new_req is None:
            return None
        if "\\" in new_req.full_url or _has_ctrl_or_space(new_req.full_url):
            raise urllib.error.HTTPError(
                req.full_url, code, "disallowed redirect URL characters", headers, fp
            )
        parsed_new = urllib.parse.urlsplit(new_req.full_url)
        if parsed_new.username is not None or parsed_new.password is not None:
            raise urllib.error.HTTPError(
                req.full_url, code, "disallowed redirect URL credentials", headers, fp
            )
        if parsed_new.scheme.lower() not in ("http", "https") or not parsed_new.hostname:
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                f"disallowed redirect scheme {parsed_new.scheme!r}",
                headers,
                fp,
            )
        try:
            _ = parsed_new.port
        except ValueError as exc:
            raise urllib.error.HTTPError(
                req.full_url, code, f"invalid redirect port: {exc}", headers, fp
            ) from exc
        if _origin_tuple(req.full_url) != _origin_tuple(new_req.full_url):
            sensitive = {"authorization", "proxy-authorization", "cookie"}
            for key in list(new_req.headers.keys()):
                if key.lower() in sensitive:
                    del new_req.headers[key]
            for key in list(new_req.unredirected_hdrs.keys()):
                if key.lower() in sensitive:
                    del new_req.unredirected_hdrs[key]
        return new_req

QUICK_BENCH_COUNTS: Tuple[int, ...] = (512,)
QUICK_BENCH_RATIOS: Tuple[float, ...] = (1.0, 4.0, 16.0)
QUICK_BENCH_GRID_SIZE = 32
QUICK_BENCH_SEED = 42

# 1D absorption spectroscopy & QSO sightline modules that MUST remain 100% on
# native simulation particles / Voronoi cells (never routed through Astro-3DGS).
SPECTROSCOPY_1D_FILES: Tuple[str, ...] = (
    "crates/cgs-core/src/raycast.rs",
    "crates/cgs-core/src/absorbers.rs",
    "crates/cgs-core/src/voigt.rs",
    "crates/cgs-core/src/voigt_fit.rs",
    "crates/cgs-core/src/bayesian_absorber.rs",
    "crates/cgs-server/src/routes_spectra.rs",
    "crates/cgs-server/src/tng_spectra.rs",
    "crates/cgs-server/src/upstream_spec_api.rs",
    "crates/cgs-server/src/voigt_api.rs",
    "crates/cgs-server/src/voigtfit_toolkit_api.rs",
    "scripts/tng_spectra_bridge.py",
    "scripts/upstream_spec_worker.py",
)

# Astro-3DGS modules that MUST stay strictly scoped to 3D/2D rendering & streaming.
SPLAT_MODULE_FILES: Tuple[str, ...] = (
    "crates/cgs-core/src/gaussian_splat.rs",
    "crates/cgs-server/src/splats_api.rs",
    "scripts/build_astro_splat_pack.py",
)

FORBIDDEN_SPLAT_IN_1D_RE = re.compile(
    r"(?:\b(?:gaussian_splat|splats_api|CGSSPLT1|AstroGaussianSplat|"
    r"read_splat_pack|write_splat_pack|SplatHierarchy|"
    r"build_astro_splat_pack|extract_analytical_1d_sightline)\b|/api/splats\b)"
)

FORBIDDEN_1D_IN_SPLAT_RE = re.compile(
    r"(?:\b(?:routes_spectra|voigt_api|tng_spectra|upstream_spec_api|"
    r"synthesize_spectrum|raycast|extract_analytical_1d_sightline)\b|/api/(?:spectrum|spectra|sightline)\b)"
)

ROUTE_HEAD_RE = re.compile(r"""\.route\(\s*"([^"]+)"\s*,\s*""")


def _iter_route_declarations(code: str) -> List[Tuple[str, str]]:
    """Extract (route_path, full_handler_expr) from Axum .route(...) calls without truncating on nested parens."""
    routes: List[Tuple[str, str]] = []
    n = len(code)
    for match in ROUTE_HEAD_RE.finditer(code):
        route_path = match.group(1)
        i = match.end()
        depth = 1
        in_str = False
        while i < n and depth > 0:
            ch = code[i]
            if in_str:
                if ch == "\\" and i + 1 < n:
                    i += 2
                    continue
                if ch == '"':
                    in_str = False
                i += 1
                continue
            if ch == '"':
                in_str = True
            elif ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    break
            i += 1
        handler_expr = code[match.end() : i].strip()
        routes.append((route_path, handler_expr))
    return routes

PAPER_AC_EXPECTED_FILES: Tuple[str, ...] = (
    "manuscript.tex",
    "references.bib",
    "README.md",
)

LIVE_ENDPOINTS: Tuple[Tuple[str, str, bool], ...] = (
    # (check_name, path, expect_json_object)
    ("live_api_health", "/api/health", True),
    ("live_check_update", "/api/check-update", True),
    ("live_cloudy_models", "/api/cloudy/models", True),
    ("live_cloudy_emissivities", "/api/cloudy/emissivities", True),
    ("live_docs", "/docs/", False),
    ("live_splats_status", "/api/splats/status", True),
)


@dataclasses.dataclass(frozen=True)
class SmokeCheckResult:
    """Structured result for one verification check."""

    name: str
    category: str
    ok: bool
    duration_ms: float
    detail: str
    data: Dict[str, Any] = dataclasses.field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "category": self.category,
            "ok": self.ok,
            "duration_ms": round(self.duration_ms, 3),
            "detail": self.detail,
            "data": self.data,
        }


def validate_base_url(raw_url: str) -> str:
    """Validate an explicit `--base-url` (http:// or https:// with a host)."""
    if not isinstance(raw_url, str):
        raise ValueError(f"Invalid --base-url {raw_url!r}: expected string")
    cleaned = raw_url.strip()
    if not cleaned:
        raise ValueError("Invalid --base-url: URL must not be empty")
    if "\\" in cleaned or _has_ctrl_or_space(cleaned):
        raise ValueError(
            "Invalid --base-url: whitespace, control characters, and backslashes are not allowed"
        )
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Invalid --base-url: embedded credentials are not allowed")
    if (
        parsed.scheme.lower() not in ("http", "https")
        or not parsed.netloc
        or not parsed.hostname
    ):
        raise ValueError(
            _redact_secrets(f"Invalid --base-url {raw_url!r}: expected http(s)://host[:port]")
        )
    if parsed.query or parsed.fragment or "?" in cleaned or "#" in cleaned:
        raise ValueError(
            _redact_secrets(
                f"Invalid --base-url {raw_url!r}: query and fragment components are not allowed"
            )
        )
    if any(seg == ".." for seg in parsed.path.split("/")):
        raise ValueError(
            _redact_secrets(f"Invalid --base-url {raw_url!r}: path traversal is not allowed")
        )
    try:
        _ = parsed.port
    except ValueError as exc:
        raise ValueError(_redact_secrets(f"Invalid --base-url {raw_url!r}: {exc}")) from exc
    return cleaned.rstrip("/")


def _strip_rust_comments_keep_strings(text: str) -> str:
    """Strip Rust // and nested /* ... */ comments while preserving string literals."""
    out: List[str] = []
    i = 0
    n = len(text)
    block_depth = 0
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if block_depth > 0:
            if ch == "/" and nxt == "*":
                block_depth += 1
                i += 2
            elif ch == "*" and nxt == "/":
                block_depth -= 1
                i += 2
            elif ch == "\n":
                out.append("\n")
                i += 1
            else:
                i += 1
            continue
        if ch == "/" and nxt == "/":
            while i < n and text[i] != "\n":
                i += 1
            continue
        if ch == "/" and nxt == "*":
            block_depth += 1
            i += 2
            continue
        if ch == "'":
            # Handle Rust char literals such as '"' or '\'' without entering string mode.
            if i + 2 < n and text[i + 1] != "\\" and text[i + 2] == "'":
                out.append(text[i : i + 3])
                i += 3
                continue
            if i + 3 < n and text[i + 1] == "\\" and text[i + 3] == "'":
                out.append(text[i : i + 4])
                i += 4
                continue
        if ch == '"':
            out.append(ch)
            i += 1
            while i < n:
                c = text[i]
                out.append(c)
                if c == "\\" and i + 1 < n:
                    out.append(text[i + 1])
                    i += 2
                    continue
                i += 1
                if c == '"':
                    break
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def _strip_python_comments_keep_strings(text: str) -> str:
    """Strip Python # comments while preserving strings and line numbers."""
    try:
        lines = text.splitlines(keepends=True)
        comment_spans: List[Tuple[int, int, int]] = []
        for tok in tokenize.generate_tokens(io.StringIO(text).readline):
            if tok.type == tokenize.COMMENT:
                comment_spans.append((tok.start[0], tok.start[1], tok.end[1]))
        for lineno, start_col, end_col in comment_spans:
            idx = lineno - 1
            if 0 <= idx < len(lines):
                line = lines[idx]
                lines[idx] = line[:start_col] + (" " * (end_col - start_col)) + line[end_col:]
        return "".join(lines)
    except (tokenize.TokenError, IndentationError):
        lines_out: List[str] = []
        for line in text.splitlines():
            out: List[str] = []
            i = 0
            n = len(line)
            in_quote: Optional[str] = None
            while i < n:
                ch = line[i]
                if in_quote is not None:
                    out.append(ch)
                    if ch == "\\" and i + 1 < n:
                        out.append(line[i + 1])
                        i += 2
                        continue
                    if ch == in_quote:
                        in_quote = None
                    i += 1
                    continue
                if ch in ("'", '"'):
                    in_quote = ch
                    out.append(ch)
                    i += 1
                    continue
                if ch == "#":
                    break
                out.append(ch)
                i += 1
            lines_out.append("".join(out))
        return "\n".join(lines_out)


def check_ui_invariants(root: Path, timeout_s: float = AUDIT_TIMEOUT_SECONDS) -> SmokeCheckResult:
    """Run `scripts/audit_ui_invariants.py --root <root>` and verify exit 0."""
    t0 = time.perf_counter()
    try:
        valid_timeout = validate_timeout(timeout_s)
    except ValueError as exc:
        return SmokeCheckResult(
            name="ui_invariants",
            category="offline",
            ok=False,
            duration_ms=(time.perf_counter() - t0) * 1000.0,
            detail=f"Invalid timeout for audit_ui_invariants.py: {exc}",
            data={"script": "scripts/audit_ui_invariants.py", "returncode": None},
        )
    script_path = root / "scripts" / "audit_ui_invariants.py"
    if not script_path.is_file():
        return SmokeCheckResult(
            name="ui_invariants",
            category="offline",
            ok=False,
            duration_ms=(time.perf_counter() - t0) * 1000.0,
            detail=f"Missing audit script: {script_path}",
            data={"script": str(script_path), "returncode": None},
        )
    try:
        proc = subprocess.run(
            [sys.executable, str(script_path), "--root", str(root)],
            cwd=str(root),
            capture_output=True,
            text=True,
            timeout=valid_timeout,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return SmokeCheckResult(
            name="ui_invariants",
            category="offline",
            ok=False,
            duration_ms=(time.perf_counter() - t0) * 1000.0,
            detail=f"Failed executing audit_ui_invariants.py: {exc}",
            data={"script": str(script_path), "returncode": None},
        )

    ok = proc.returncode == 0
    summary_line = ""
    for line in reversed(proc.stdout.splitlines()):
        stripped = line.strip()
        if stripped:
            summary_line = stripped
            break
    if not summary_line and proc.stderr.strip():
        summary_line = proc.stderr.strip().splitlines()[-1]
    detail = (
        summary_line
        if summary_line
        else f"audit_ui_invariants.py exited with code {proc.returncode}"
    )
    return SmokeCheckResult(
        name="ui_invariants",
        category="offline",
        ok=ok,
        duration_ms=(time.perf_counter() - t0) * 1000.0,
        detail=detail,
        data={
            "script": "scripts/audit_ui_invariants.py",
            "returncode": proc.returncode,
        },
    )


def _load_python_script_module(script_path: Path, prefix: str) -> Any:
    """Dynamically load a Python script module from `script_path`."""
    if not script_path.is_file():
        raise FileNotFoundError(f"Missing script: {script_path}")
    module_name = f"_{prefix}_{abs(hash(str(script_path.resolve())))}"
    spec = importlib.util.spec_from_file_location(module_name, str(script_path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not create module spec for {script_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(module_name, None)
    return module


def _load_benchmark_module(root: Path) -> Any:
    """Dynamically load `scripts/benchmark_astro_3dgs.py` from `root`."""
    return _load_python_script_module(
        root / "scripts" / "benchmark_astro_3dgs.py",
        "v080_smoke_bench",
    )


def _verify_cgssplt1_wire_roundtrip(
    root: Path,
    *,
    n_splats: int = 32,
    f64_tol: float = MOMENT_CONSERVATION_F64_TOL,
    f32_tol: float = 1.0e-5,
) -> Dict[str, Any]:
    """Exercise the real 40-byte header + 64-byte LE CGSSPLT1 wire encoder/decoder."""
    pack_script = root / "scripts" / "build_astro_splat_pack.py"
    if not pack_script.is_file():
        raise FileNotFoundError(f"Missing CGSSPLT1 pack builder: {pack_script}")
    pack_mod = _load_python_script_module(pack_script, "v080_smoke_pack")

    positions = [
        (float(i - n_splats / 2) * 1.25, float((i % 7) - 3) * 2.5, float((i % 5) - 2) * 1.75)
        for i in range(n_splats)
    ]
    hsml = [0.5 + 0.1 * (i % 5) for i in range(n_splats)]
    masses = [1.0e5 * (1.0 + 0.125 * i) for i in range(n_splats)]
    temps = [1.0e4 * (1.0 + 0.5 * (i % 4)) for i in range(n_splats)]
    metals = [0.1 + 0.05 * (i % 6) for i in range(n_splats)]

    splats = pack_mod.splats_from_particles(
        positions,
        hsml,
        masses,
        temps,
        metals,
    )
    input_total_mass = sum(masses)
    if not math.isfinite(input_total_mass) or input_total_mass <= 0.0:
        raise ValueError(f"Expected finite positive input_total_mass, got {input_total_mass!r}")
    header, raw = pack_mod.write_splat_pack_bytes(splats)
    expected_bytes = pack_mod.SPLAT_PACK_HEADER_SIZE + n_splats * pack_mod.SPLAT_RECORD_BYTES
    if len(raw) != expected_bytes or raw[:8] != pack_mod.SPLAT_PACK_MAGIC:
        raise ValueError(
            f"Unexpected CGSSPLT1 wire payload: len={len(raw)} (expected {expected_bytes}), magic={raw[:8]!r}"
        )

    decoded_header, decoded_splats = pack_mod.read_splat_pack(raw)
    if (
        decoded_header.splat_count != n_splats
        or decoded_header.record_bytes != pack_mod.SPLAT_RECORD_BYTES
        or len(decoded_splats) != n_splats
        or decoded_header.payload_crc32 != header.payload_crc32
        or decoded_header.header_crc32 != header.header_crc32
    ):
        raise ValueError("Decoded CGSSPLT1 header/record metadata mismatch")

    header_mass_rel_err = abs(decoded_header.total_weight - input_total_mass) / input_total_mass
    decoded_f32_mass = sum(float(s.weight) for s in decoded_splats)
    record_f32_mass_rel_err = abs(decoded_f32_mass - input_total_mass) / input_total_mass
    wire_ok = (
        math.isfinite(header_mass_rel_err)
        and math.isfinite(record_f32_mass_rel_err)
        and header_mass_rel_err <= f64_tol
        and record_f32_mass_rel_err <= f32_tol
    )
    return {
        "wire_roundtrip_passed": wire_ok,
        "wire_splat_count": n_splats,
        "wire_bytes": len(raw),
        "wire_header_f64_mass_rel_err": _finite_or_none(header_mass_rel_err),
        "wire_records_f32_mass_rel_err": _finite_or_none(record_f32_mass_rel_err),
    }


def check_cgssplt1_moment_conservation(
    root: Path,
    counts: Sequence[int] = QUICK_BENCH_COUNTS,
    ratios: Sequence[float] = QUICK_BENCH_RATIOS,
    grid_size: int = QUICK_BENCH_GRID_SIZE,
    seed: int = QUICK_BENCH_SEED,
    f64_tol: float = MOMENT_CONSERVATION_F64_TOL,
) -> SmokeCheckResult:
    """Validate synthetic quick CGSSPLT1 moment conservation (<= 1e-12 f64) & binary wire round-trip."""
    t0 = time.perf_counter()
    parsed_tol: Optional[float] = None
    if isinstance(f64_tol, (int, float)) and not isinstance(f64_tol, bool):
        try:
            parsed_tol = float(f64_tol)
        except OverflowError:
            parsed_tol = None
    if parsed_tol is None or not math.isfinite(parsed_tol) or parsed_tol <= 0.0:
        return SmokeCheckResult(
            name="cgssplt1_moment_conservation",
            category="offline",
            ok=False,
            duration_ms=(time.perf_counter() - t0) * 1000.0,
            detail=f"Invalid f64_tol: {f64_tol!r}",
            data={"tolerance_f64": _finite_or_none(parsed_tol) if parsed_tol is not None else None},
        )
    try:
        bench = _load_benchmark_module(root)
        report = bench.run_benchmark(
            counts=counts,
            ratios=ratios,
            grid_size=grid_size,
            seed=seed,
        )
        wire = _verify_cgssplt1_wire_roundtrip(root, f64_tol=f64_tol)
    except Exception as exc:
        return SmokeCheckResult(
            name="cgssplt1_moment_conservation",
            category="offline",
            ok=False,
            duration_ms=(time.perf_counter() - t0) * 1000.0,
            detail=f"Benchmark/wire verification failed: {exc}",
            data={"tolerance_f64": f64_tol},
        )

    summary = report.get("summary") if isinstance(report, dict) else None
    if not isinstance(summary, dict):
        return SmokeCheckResult(
            name="cgssplt1_moment_conservation",
            category="offline",
            ok=False,
            duration_ms=(time.perf_counter() - t0) * 1000.0,
            detail="Benchmark report missing 'summary' object",
            data={"tolerance_f64": f64_tol},
        )

    def _safe_float(raw: Any) -> float:
        if isinstance(raw, bool):
            return math.inf
        try:
            return float(raw)
        except (TypeError, ValueError):
            return math.inf

    max_moment_rel_err = _safe_float(summary.get("max_moment_rel_err", math.inf))
    cgssplt1_max_mass_rel_err = _safe_float(
        summary.get("cgssplt1_max_mass_rel_err", math.inf)
    )
    cgssplt1_max_f32_err = _safe_float(
        summary.get("cgssplt1_max_f32_moment_rel_err", math.inf)
    )
    moment_passed = bool(summary.get("moment_conservation_passed", False))
    roundtrip_passed = bool(summary.get("cgssplt1_roundtrip_passed", False))
    wire_passed = bool(wire.get("wire_roundtrip_passed", False))

    ok = (
        math.isfinite(max_moment_rel_err)
        and math.isfinite(cgssplt1_max_mass_rel_err)
        and max_moment_rel_err <= f64_tol
        and cgssplt1_max_mass_rel_err <= f64_tol
        and moment_passed
        and roundtrip_passed
        and wire_passed
    )
    detail = (
        f"f64 max_moment_rel_err={max_moment_rel_err:.2e}, "
        f"cgssplt1_f64_mass_err={cgssplt1_max_mass_rel_err:.2e} "
        f"(tol <= {f64_tol:.0e}), "
        f"cgssplt1_f32_err={cgssplt1_max_f32_err:.2e}, "
        f"wire_64B_roundtrip={'ok' if wire_passed else 'fail'} ({wire['wire_bytes']} B)"
    )
    return SmokeCheckResult(
        name="cgssplt1_moment_conservation",
        category="offline",
        ok=ok,
        duration_ms=(time.perf_counter() - t0) * 1000.0,
        detail=detail,
        data={
            "schema_version": report.get("schema_version"),
            "counts": list(counts),
            "ratios": list(ratios),
            "grid_size": grid_size,
            "seed": seed,
            "tolerance_f64": f64_tol,
            "max_moment_rel_err": _finite_or_none(max_moment_rel_err),
            "cgssplt1_max_mass_rel_err": _finite_or_none(cgssplt1_max_mass_rel_err),
            "cgssplt1_max_f32_moment_rel_err": _finite_or_none(cgssplt1_max_f32_err),
            "moment_conservation_passed": moment_passed,
            "cgssplt1_roundtrip_passed": roundtrip_passed,
            **wire,
        },
    )


def check_release_docs_and_paper(root: Path) -> SmokeCheckResult:
    """Validate CHANGELOG.md and optional paper/ac_astro3dgs/ presence & integrity."""
    t0 = time.perf_counter()
    issues: List[str] = []

    ws_version = _read_workspace_version(root)
    changelog_path = root / "CHANGELOG.md"
    changelog_ok = False
    changelog_bytes = 0
    if not changelog_path.is_file():
        issues.append("CHANGELOG.md is missing")
    else:
        text = changelog_path.read_text(encoding="utf-8", errors="replace")
        changelog_bytes = len(text.encode("utf-8"))
        if not text.strip():
            issues.append("CHANGELOG.md is empty")
        elif "# Changelog" not in text or "## [" not in text:
            issues.append(
                "CHANGELOG.md missing expected Keep-a-Changelog headings ('# Changelog' and '## [')"
            )
        elif ws_version is not None and not re.search(
            rf"(?m)^##\s+\[{re.escape(ws_version)}\](?:\s+-\s+\d{{4}}-\d{{2}}-\d{{2}})?\s*$",
            text,
        ):
            issues.append(
                f"CHANGELOG.md missing section heading for current workspace version [{ws_version}]"
            )
        else:
            changelog_ok = True

    paper_dir = root / "paper" / "ac_astro3dgs"
    paper_present = paper_dir.is_dir()
    paper_files: Dict[str, int] = {}
    if paper_present:
        for fname in PAPER_AC_EXPECTED_FILES:
            fpath = paper_dir / fname
            if not fpath.is_file():
                issues.append(f"paper/ac_astro3dgs/{fname} is missing")
            else:
                size = fpath.stat().st_size
                paper_files[fname] = size
                if size == 0:
                    issues.append(f"paper/ac_astro3dgs/{fname} is empty")

    ok = len(issues) == 0
    if ok:
        if paper_present:
            detail = (
                f"CHANGELOG.md valid ({changelog_bytes} B); "
                f"paper/ac_astro3dgs/ present ({len(paper_files)} files validated)"
            )
        else:
            detail = (
                f"CHANGELOG.md valid ({changelog_bytes} B); "
                "paper/ac_astro3dgs/ not present (optional)"
            )
    else:
        detail = "; ".join(issues)

    return SmokeCheckResult(
        name="release_docs_and_paper",
        category="offline",
        ok=ok,
        duration_ms=(time.perf_counter() - t0) * 1000.0,
        detail=detail,
        data={
            "changelog_ok": changelog_ok,
            "changelog_bytes": changelog_bytes,
            "paper_ac_astro3dgs_present": paper_present,
            "paper_ac_astro3dgs_files": paper_files,
            "issues": issues,
        },
    )


def check_astro_3dgs_scientific_boundary(root: Path) -> SmokeCheckResult:
    """Verify strict Astro-3DGS scientific boundary (no 1D spectroscopy via splats)."""
    t0 = time.perf_counter()
    violations: List[str] = []
    checked_1d_files = 0
    checked_splat_files = 0

    for rel in SPECTROSCOPY_1D_FILES:
        path = root / rel
        if not path.is_file():
            continue
        checked_1d_files += 1
        raw = path.read_text(encoding="utf-8", errors="replace")
        code = (
            _strip_rust_comments_keep_strings(raw)
            if path.suffix == ".rs"
            else _strip_python_comments_keep_strings(raw)
        )
        for lineno, line in enumerate(code.splitlines(), 1):
            match = FORBIDDEN_SPLAT_IN_1D_RE.search(line)
            if match:
                violations.append(
                    f"{rel}:{lineno}: 1D spectroscopy file references splat symbol/route '{match.group(0)}'"
                )

    for rel in SPLAT_MODULE_FILES:
        path = root / rel
        if not path.is_file():
            continue
        checked_splat_files += 1
        raw = path.read_text(encoding="utf-8", errors="replace")
        code = (
            _strip_rust_comments_keep_strings(raw)
            if path.suffix == ".rs"
            else _strip_python_comments_keep_strings(raw)
        )
        for lineno, line in enumerate(code.splitlines(), 1):
            match = FORBIDDEN_1D_IN_SPLAT_RE.search(line)
            if match:
                violations.append(
                    f"{rel}:{lineno}: Astro-3DGS splat module references 1D spectroscopy '{match.group(0)}'"
                )

    server_lib = root / "crates" / "cgs-server" / "src" / "lib.rs"
    splat_routes_found: List[str] = []
    if server_lib.is_file():
        code = _strip_rust_comments_keep_strings(
            server_lib.read_text(encoding="utf-8", errors="replace")
        )
        for route_path, handler_expr in _iter_route_declarations(code):
            if route_path.startswith("/api/splats"):
                splat_routes_found.append(route_path)
                if "splats_api::" not in handler_expr:
                    violations.append(
                        f"crates/cgs-server/src/lib.rs: route '{route_path}' does not dispatch to splats_api"
                    )
            if (
                route_path.startswith("/api/spectrum")
                or route_path.startswith("/api/spectra")
                or route_path.startswith("/api/sightline")
            ) and "splats_api" in handler_expr:
                violations.append(
                    f"crates/cgs-server/src/lib.rs: 1D spectroscopy route '{route_path}' routed through splats_api"
                )

    if checked_1d_files == 0 and checked_splat_files == 0:
        violations.append(
            "No Rust/Python spectroscopy or Astro-3DGS source files found under repository root"
        )

    ok = len(violations) == 0
    detail = (
        f"Boundary intact (checked {checked_1d_files} 1D spectroscopy files, "
        f"{checked_splat_files} Astro-3DGS files, {len(splat_routes_found)} splat routes)"
        if ok
        else f"{len(violations)} boundary violation(s): {violations[0]}"
    )
    return SmokeCheckResult(
        name="astro_3dgs_scientific_boundary",
        category="offline",
        ok=ok,
        duration_ms=(time.perf_counter() - t0) * 1000.0,
        detail=detail,
        data={
            "checked_1d_files": checked_1d_files,
            "checked_splat_files": checked_splat_files,
            "splat_routes": splat_routes_found,
            "violations": violations,
        },
    )


def _is_loopback_host(hostname: Optional[str]) -> bool:
    if not hostname:
        return False
    lowered = hostname.lower()
    return lowered in ("localhost", "127.0.0.1", "::1") or lowered.startswith("127.")


def probe_live_endpoint(
    base_url: str,
    check_name: str,
    path: str,
    expect_json_object: bool,
    timeout_s: float = DEFAULT_TIMEOUT_SECONDS,
    auth_token: Optional[str] = None,
) -> SmokeCheckResult:
    """Probe a single live HTTP endpoint with a short timeout and clean status reporting."""
    try:
        clean_base = validate_base_url(base_url)
        safe_path = _validate_probe_path(path)
        valid_timeout = validate_timeout(timeout_s)
        cleaned_token = _validate_auth_token(auth_token)
    except ValueError as exc:
        return SmokeCheckResult(
            name=check_name,
            category="live",
            ok=False,
            duration_ms=0.0,
            detail=_redact_secrets(str(exc), auth_token if isinstance(auth_token, str) else None),
            data={
                "url": "",
                "path": path,
                "status_code": None,
                "content_type": "",
                "bytes": 0,
            },
        )
    url = f"{clean_base}{safe_path}"
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
        return SmokeCheckResult(
            name=check_name,
            category="live",
            ok=False,
            duration_ms=0.0,
            detail=f"Disallowed URL scheme {parsed.scheme!r}: only http:// and https:// are allowed",
            data={
                "url": "",
                "path": safe_path,
                "status_code": None,
                "content_type": "",
                "bytes": 0,
            },
        )
    headers = {
        "Accept": "application/json" if expect_json_object else "text/html, */*",
        "User-Agent": "HaloSight-v080-SmokeSuite/1.0",
    }
    if cleaned_token and safe_path.startswith("/api/"):
        headers["Authorization"] = f"Bearer {cleaned_token}"
    req = urllib.request.Request(url, headers=headers, method="GET")
    handlers: List[urllib.request.BaseHandler] = [_SafeRedirectHandler()]
    if _is_loopback_host(parsed.hostname):
        handlers.append(urllib.request.ProxyHandler({}))
    opener = urllib.request.build_opener(*handlers)

    t0 = time.perf_counter()
    status_code: Optional[int] = None
    content_type = ""
    body = b""
    error_msg: Optional[str] = None

    try:
        with opener.open(req, timeout=valid_timeout) as resp:
            raw_code = resp.getcode()
            status_code = int(raw_code) if raw_code is not None else None
            content_type = str(resp.headers.get("Content-Type", "")) if resp.headers else ""
            body = resp.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as exc:
        status_code = int(exc.code)
        content_type = str(exc.headers.get("Content-Type", "")) if exc.headers else ""
        try:
            body = exc.read(4096)
        except (OSError, http.client.HTTPException):
            body = b""
        error_msg = _redact_secrets(f"HTTP {status_code}: {exc.reason}", cleaned_token)
    except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as exc:
        error_msg = _redact_secrets(str(exc), cleaned_token)

    duration_ms = (time.perf_counter() - t0) * 1000.0
    if len(body) > MAX_RESPONSE_BYTES:
        return SmokeCheckResult(
            name=check_name,
            category="live",
            ok=False,
            duration_ms=duration_ms,
            detail=f"Response exceeded {MAX_RESPONSE_BYTES} byte limit",
            data={
                "url": url,
                "path": safe_path,
                "status_code": status_code,
                "content_type": content_type,
                "bytes": len(body),
            },
        )

    if error_msg is not None:
        return SmokeCheckResult(
            name=check_name,
            category="live",
            ok=False,
            duration_ms=duration_ms,
            detail=error_msg,
            data={
                "url": url,
                "path": safe_path,
                "status_code": status_code,
                "content_type": content_type,
                "bytes": len(body),
            },
        )

    if status_code != 200:
        return SmokeCheckResult(
            name=check_name,
            category="live",
            ok=False,
            duration_ms=duration_ms,
            detail=f"Expected HTTP 200, got HTTP {status_code}",
            data={
                "url": url,
                "path": safe_path,
                "status_code": status_code,
                "content_type": content_type,
                "bytes": len(body),
            },
        )

    if expect_json_object:
        try:
            payload = json.loads(
                body.decode("utf-8"),
                parse_constant=_reject_non_finite_json,
            )
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            return SmokeCheckResult(
                name=check_name,
                category="live",
                ok=False,
                duration_ms=duration_ms,
                detail=f"HTTP 200 but invalid JSON body: {exc}",
                data={
                    "url": url,
                    "path": safe_path,
                    "status_code": status_code,
                    "content_type": content_type,
                    "bytes": len(body),
                },
            )
        if not isinstance(payload, dict):
            return SmokeCheckResult(
                name=check_name,
                category="live",
                ok=False,
                duration_ms=duration_ms,
                detail=f"HTTP 200 but expected JSON object, got {type(payload).__name__}",
                data={
                    "url": url,
                    "path": safe_path,
                    "status_code": status_code,
                    "content_type": content_type,
                    "bytes": len(body),
                },
            )
    elif not body.strip():
        return SmokeCheckResult(
            name=check_name,
            category="live",
            ok=False,
            duration_ms=duration_ms,
            detail="HTTP 200 but empty response body",
            data={
                "url": url,
                "path": safe_path,
                "status_code": status_code,
                "content_type": content_type,
                "bytes": len(body),
            },
        )

    return SmokeCheckResult(
        name=check_name,
        category="live",
        ok=True,
        duration_ms=duration_ms,
        detail=f"HTTP {status_code} ({len(body)} B)",
        data={
            "url": url,
            "path": safe_path,
            "status_code": status_code,
            "content_type": content_type,
            "bytes": len(body),
        },
    )


def run_smoke_suite(
    root: Path,
    base_url: Optional[str] = None,
    timeout_s: float = DEFAULT_TIMEOUT_SECONDS,
    auth_token: Optional[str] = None,
) -> Dict[str, Any]:
    """Execute offline checks and optional live server probes, returning a JSON-ready report."""
    resolved_root = root.resolve()
    normalized_url = validate_base_url(base_url) if base_url is not None else None
    valid_timeout = validate_timeout(timeout_s)
    clean_token = _validate_auth_token(auth_token)

    checks: List[SmokeCheckResult] = [
        check_ui_invariants(resolved_root),
        check_cgssplt1_moment_conservation(resolved_root),
        check_release_docs_and_paper(resolved_root),
        check_astro_3dgs_scientific_boundary(resolved_root),
    ]

    if normalized_url is not None:
        for name, path, expect_json in LIVE_ENDPOINTS:
            checks.append(
                probe_live_endpoint(
                    base_url=normalized_url,
                    check_name=name,
                    path=path,
                    expect_json_object=expect_json,
                    timeout_s=valid_timeout,
                    auth_token=clean_token,
                )
            )

    passed_count = sum(1 for item in checks if item.ok)
    failed_count = len(checks) - passed_count

    release_tag, schema_version = resolve_release_metadata(resolved_root)

    return {
        "schema_version": schema_version,
        "release": release_tag,
        "mode": "live" if normalized_url is not None else "offline",
        "root": str(resolved_root),
        "base_url": normalized_url,
        "passed": failed_count == 0,
        "total_checks": len(checks),
        "passed_checks": passed_count,
        "failed_checks": failed_count,
        "checks": [item.to_dict() for item in checks],
    }


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Deterministic v0.8.0 release verification smoke suite for HaloSight."
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory (defaults to parent of scripts/)",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Run offline release verification checks only (default when --base-url is omitted)",
    )
    parser.add_argument(
        "--base-url",
        type=str,
        default=None,
        help="Optional live HaloSight server base URL (e.g. http://127.0.0.1:8790) to probe /api/health, /docs/, /api/splats/status",
    )
    parser.add_argument(
        "--auth-token",
        type=str,
        default=os.environ.get("CGS_AUTH_TOKEN"),
        help="Optional Bearer auth token for /api/* live probes (defaults to CGS_AUTH_TOKEN env var)",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SECONDS,
        help=f"Per-endpoint HTTP timeout in seconds for --base-url probes (default: {DEFAULT_TIMEOUT_SECONDS})",
    )
    parser.add_argument(
        "--json-out",
        type=Path,
        default=None,
        help="Optional output path to write the structured JSON report",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Suppress printing the JSON report to stdout (useful with --json-out)",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.offline and args.base_url is not None:
        print(
            "Error: --offline cannot be combined with --base-url",
            file=sys.stderr,
        )
        return 2

    try:
        valid_timeout = validate_timeout(args.timeout)
        clean_token = _validate_auth_token(args.auth_token)
        if args.base_url is not None:
            validate_base_url(args.base_url)
        report = run_smoke_suite(
            root=args.root,
            base_url=None if args.offline else args.base_url,
            timeout_s=valid_timeout,
            auth_token=clean_token,
        )
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    rendered = json.dumps(report, indent=2, allow_nan=False) + "\n"

    if args.json_out is not None:
        try:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(rendered, encoding="utf-8")
        except OSError as exc:
            print(f"Error: failed to write report to {args.json_out}: {exc}", file=sys.stderr)
            return 1

    if not args.quiet:
        sys.stdout.write(rendered)

    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
