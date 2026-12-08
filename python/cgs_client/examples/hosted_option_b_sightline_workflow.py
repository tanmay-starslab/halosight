#!/usr/bin/env python3
"""Hosted Option B multi-impact-parameter CGM sightline workflow.

Demonstrates:
  1. Connecting via ``CgsClient`` with automatic gzip compression enabled.
  2. Verifying server health via ``/api/health``.
  3. Tracing arbitrary 3D sightlines across multiple impact parameters ``b`` (kpc)
     using Hosted Option B (``CGS1``) custom raycasting (``hosted_raycast``).
  4. Handling ``HostedRayCastUnavailableError`` (HTTP 404/503) gracefully with an
     honest fallback to catalog/local spectra via ``cast_ray``, recording full
     provenance metadata for every sightline.
  5. Printing and optionally exporting a clean CSV summary table.

Usage:
    python3 python/cgs_client/examples/hosted_option_b_sightline_workflow.py \\
        --url http://127.0.0.1:8790 \\
        --object-id cgm-tng50_halo_342447 \\
        --impact-b-kpc 25 50 100 150 \\
        --output-csv sightlines_summary.csv
"""

from __future__ import annotations

import argparse
import csv
import io
import math
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

# Allow running directly from a source checkout without `pip install -e`.
_SDK_ROOT = Path(__file__).resolve().parents[1]
if str(_SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(_SDK_ROOT))

from cgs_client import (  # noqa: E402
    VALID_HI_MODELS,
    CgsClient,
    CgsError,
    HostedRayCastUnavailableError,
)

CSV_COLUMNS: tuple[str, ...] = (
    "object_id",
    "impact_b_kpc",
    "mode",
    "source",
    "fallback_used",
    "fallback_reason",
    "cache_status",
    "hi_source",
    "synthetic",
    "num_cells_intersected",
    "total_nh_cm2",
    "hi_log10_n_cm2",
    "hi_ew_angstrom",
    "ovi_log10_n_cm2",
    "ovi_ew_angstrom",
    "total_ms",
    "snapshot_source",
    "bundle_url",
)


def _norm_ion_name(name: str) -> str:
    return "".join(name.upper().split())


def _extract_ion_metrics(
    response: dict[str, Any],
    target_ion: str,
) -> tuple[float | None, float | None]:
    """Return ``(log10_n_cm2, ew_angstrom)`` for ``target_ion`` if present."""
    want = _norm_ion_name(target_ion)
    spectra = response.get("spectra")
    if isinstance(spectra, list):
        for spec in spectra:
            if not isinstance(spec, dict):
                continue
            spec_name = str(spec.get("name") or spec.get("ion") or "")
            if _norm_ion_name(spec_name) == want:
                raw_log_n = spec.get("log10_n_cm2")
                if raw_log_n is None:
                    raw_col = spec.get("column_density_cm2")
                    if isinstance(raw_col, (int, float)) and raw_col > 0:
                        raw_log_n = math.log10(float(raw_col))
                raw_ew = spec.get("ew_angstrom")
                log_n = float(raw_log_n) if isinstance(raw_log_n, (int, float)) else None
                ew = float(raw_ew) if isinstance(raw_ew, (int, float)) else None
                return log_n, ew

    if want == "HI":
        total_nh = response.get("total_nh_cm2")
        if isinstance(total_nh, (int, float)) and total_nh > 0:
            return math.log10(float(total_nh)), None
    return None, None


def _fmt_float(value: Any, precision: int = 4) -> str:
    if isinstance(value, (int, float)) and math.isfinite(float(value)):
        return f"{float(value):.{precision}g}"
    return ""


def _build_row(
    *,
    object_id: str,
    impact_b_kpc: float,
    mode: str,
    response: dict[str, Any],
    fallback_used: bool,
    fallback_reason: str,
    default_hi_model: str,
) -> dict[str, Any]:
    hi_log_n, hi_ew = _extract_ion_metrics(response, "H I")
    ovi_log_n, ovi_ew = _extract_ion_metrics(response, "O VI")
    return {
        "object_id": str(response.get("object_id") or object_id),
        "impact_b_kpc": _fmt_float(impact_b_kpc, 6),
        "mode": mode,
        "source": str(response.get("source") or mode),
        "fallback_used": "true" if fallback_used else "false",
        "fallback_reason": fallback_reason,
        "cache_status": str(response.get("cache_status") or ""),
        "hi_source": str(response.get("hi_source") or default_hi_model),
        "synthetic": "true" if bool(response.get("synthetic", fallback_used)) else "false",
        "num_cells_intersected": int(response.get("num_cells_intersected") or 0),
        "total_nh_cm2": _fmt_float(response.get("total_nh_cm2"), 6),
        "hi_log10_n_cm2": _fmt_float(hi_log_n, 4),
        "hi_ew_angstrom": _fmt_float(hi_ew, 4),
        "ovi_log10_n_cm2": _fmt_float(ovi_log_n, 4),
        "ovi_ew_angstrom": _fmt_float(ovi_ew, 4),
        "total_ms": _fmt_float(response.get("total_ms"), 4),
        "snapshot_source": str(response.get("snapshot_source") or ""),
        "bundle_url": str(response.get("bundle_url") or ""),
    }


def run_sightline_workflow(
    *,
    url: str = "http://127.0.0.1:8790",
    object_id: str = "cgm-tng50_halo_342447",
    impact_b_kpc: Sequence[float] = (25.0, 50.0, 100.0, 150.0),
    ions: Sequence[str] = ("H I", "O VI"),
    hi_model: str = "cloudy",
    instrument: str = "COS-G130M",
    snr: float = 30.0,
    half_length_kpc: float = 200.0,
    prefer_local: bool = True,
    salsa_compat: bool = True,
    compress: bool = True,
    timeout: float = 60.0,
) -> dict[str, Any]:
    """Run Hosted Option B raycasting across impact parameters with honest fallback."""
    if not impact_b_kpc:
        raise ValueError("impact_b_kpc must contain at least one impact parameter")
    if half_length_kpc <= 0 or not math.isfinite(half_length_kpc):
        raise ValueError(f"half_length_kpc must be finite and > 0, got {half_length_kpc!r}")

    rows: list[dict[str, Any]] = []
    with CgsClient(url, timeout=timeout, compress=compress) as client:
        health = client.health()

        for b_kpc in impact_b_kpc:
            if not math.isfinite(b_kpc) or b_kpc < 0.0:
                raise ValueError(f"impact_b_kpc entries must be finite and >= 0, got {b_kpc!r}")
            p0 = (-half_length_kpc, float(b_kpc), 0.0)
            p1 = (half_length_kpc, float(b_kpc), 0.0)
            try:
                ray_res = client.hosted_raycast(
                    object_id,
                    p0=p0,
                    p1=p1,
                    ions=list(ions),
                    instrument=instrument,
                    snr=snr,
                    hi_model=hi_model,
                    salsa_compat=salsa_compat,
                    prefer_local=prefer_local,
                )
                rows.append(
                    _build_row(
                        object_id=object_id,
                        impact_b_kpc=float(b_kpc),
                        mode="hosted_option_b",
                        response=ray_res,
                        fallback_used=False,
                        fallback_reason="",
                        default_hi_model=hi_model,
                    )
                )
            except HostedRayCastUnavailableError as exc:
                reason = exc.fallback_reason or exc.error or "hosted_option_b_unavailable"
                try:
                    fallback_res = client.cast_ray(
                        object_id=object_id,
                        origin_kpc=p0,
                        direction=(1.0, 0.0, 0.0),
                        length_kpc=2.0 * half_length_kpc,
                        snr=snr,
                        hi_model=hi_model,
                        include_absorbers=True,
                        salsa_compat=salsa_compat,
                    )
                    fallback_mode = "catalog_fallback"
                except CgsError as fallback_exc:
                    fallback_res = {
                        "object_id": object_id,
                        "source": "unavailable",
                        "synthetic": False,
                    }
                    reason = f"{reason}; fallback failed: {fallback_exc}"
                    fallback_mode = "unavailable"
                rows.append(
                    _build_row(
                        object_id=object_id,
                        impact_b_kpc=float(b_kpc),
                        mode=fallback_mode,
                        response=fallback_res,
                        fallback_used=True,
                        fallback_reason=reason,
                        default_hi_model=hi_model,
                    )
                )

    return {
        "server_url": url,
        "compress": compress,
        "health": dict(health),
        "rows": rows,
    }


def format_rows_csv(rows: Sequence[dict[str, Any]]) -> str:
    """Serialize sightline summary rows to RFC 4180 CSV text."""
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=list(CSV_COLUMNS), lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({col: row.get(col, "") for col in CSV_COLUMNS})
    return buf.getvalue()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Trace CGM sightlines across impact parameters via Hosted Option B with honest catalog fallback."
    )
    parser.add_argument("--url", default="http://127.0.0.1:8790", help="HaloSight server URL")
    parser.add_argument("--object-id", default="cgm-tng50_halo_342447", help="Target halo or galaxy ID")
    parser.add_argument(
        "--impact-b-kpc",
        nargs="+",
        type=float,
        default=[25.0, 50.0, 100.0, 150.0],
        help="Impact parameters b in kpc (default: 25 50 100 150)",
    )
    parser.add_argument(
        "--ions",
        nargs="+",
        default=["H I", "O VI"],
        help="Ion species to synthesize (default: 'H I' 'O VI')",
    )
    parser.add_argument(
        "--hi-model",
        default="cloudy",
        choices=list(VALID_HI_MODELS),
        help="H I neutral-fraction model ('snapshot' or 'cloudy')",
    )
    parser.add_argument("--instrument", default="COS-G130M", help="Spectrograph LSF preset")
    parser.add_argument("--snr", type=float, default=30.0, help="Target signal-to-noise ratio")
    parser.add_argument(
        "--half-length-kpc",
        type=float,
        default=200.0,
        help="Half-length of each sightline along x in kpc (default: 200)",
    )
    parser.add_argument(
        "--prefer-local",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Prefer local gas bundles before remote Hugging Face Option B",
    )
    parser.add_argument(
        "--salsa-compat",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Enable literal biboyd/SALSA SPICE absorber extraction",
    )
    parser.add_argument(
        "--compress",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Enable automatic Accept-Encoding: gzip decompression on CgsClient",
    )
    parser.add_argument(
        "--output-csv",
        default=None,
        help="Optional path to write the CSV summary table",
    )
    args = parser.parse_args(argv)

    result = run_sightline_workflow(
        url=args.url,
        object_id=args.object_id,
        impact_b_kpc=args.impact_b_kpc,
        ions=args.ions,
        hi_model=args.hi_model,
        instrument=args.instrument,
        snr=args.snr,
        half_length_kpc=args.half_length_kpc,
        prefer_local=args.prefer_local,
        salsa_compat=args.salsa_compat,
        compress=args.compress,
    )
    csv_text = format_rows_csv(result["rows"])
    if args.output_csv:
        out_path = Path(args.output_csv)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(csv_text, encoding="utf-8")
    sys.stdout.write(csv_text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
