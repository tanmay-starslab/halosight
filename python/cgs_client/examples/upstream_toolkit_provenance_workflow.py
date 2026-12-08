#!/usr/bin/env python3
"""Upstream toolkit availability & honest provenance inspection workflow.

Demonstrates:
  1. Querying live backend and per-toolkit status with cache-bypassing refresh
     (``backends_status(refresh=...)`` and ``toolkit_status(slug, refresh=...)``).
  2. Inspecting ``real_upstream`` vs ``analytical_preview`` provenance across
     HaloSight's 46 canonical dual-engine toolkits (35/46 real-upstream capable).
  3. Executing a toolkit workflow with ``prefer_upstream=True`` and inspecting
     honest execution provenance via ``extract_toolkit_provenance``.
  4. Exporting a reproducible JSON provenance report.

Usage:
    python3 python/cgs_client/examples/upstream_toolkit_provenance_workflow.py \\
        --url http://127.0.0.1:8790 \\
        --toolkits colossus pyigm cloudy \\
        --run-toolkit colossus \\
        --refresh \\
        --output-json provenance_report.json
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

# Allow running directly from a source checkout without `pip install -e`.
_SDK_ROOT = Path(__file__).resolve().parents[1]
if str(_SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(_SDK_ROOT))

from cgs_client import (  # noqa: E402
    CANONICAL_TOOLKIT_SLUGS,
    REAL_UPSTREAM_TOOLKIT_SLUGS,
    CgsClient,
    validate_toolkit_id,
)
from cgs_client.mcp import extract_toolkit_provenance  # noqa: E402

PROVENANCE_REPORT_SCHEMA = "halosight.provenance-report/1"
_REAL_UPSTREAM_SET = frozenset(REAL_UPSTREAM_TOOLKIT_SLUGS)


def _classify_toolkit_status(slug: str, status_payload: dict[str, Any]) -> dict[str, Any]:
    """Classify a toolkit status response into ``real_upstream`` vs ``analytical_preview``."""
    supported = slug in _REAL_UPSTREAM_SET
    slug_key = f"{slug.replace('-', '_')}_available"

    # Recognize readiness booleans emitted by HaloSight's toolkit status handlers
    # (e.g. colossus_available, external_bridge_ready, python_bridge_available,
    # upstream_available, available, installed, ready).
    readiness_keys = (
        "upstream_available",
        slug_key,
        "external_bridge_ready",
        "python_bridge_available",
        "available",
        "installed",
        "ready",
    )
    bool_signals = [
        status_payload[key]
        for key in readiness_keys
        if isinstance(status_payload.get(key), bool)
    ]
    explicit_avail: bool | None = None
    if bool_signals:
        explicit_avail = any(bool_signals)

    mode_raw = (
        status_payload.get("execution_mode")
        or status_payload.get("engine_mode")
        or status_payload.get("mode")
        or ""
    )
    execution_mode = str(mode_raw).strip()
    mode_is_upstream = execution_mode.lower() in (
        "upstream",
        "real_upstream",
        "upstream_ready",
        "native",
    )

    if not supported:
        upstream_available = False
    elif explicit_avail is True:
        upstream_available = True
    elif explicit_avail is False:
        upstream_available = False
    else:
        upstream_available = mode_is_upstream

    provenance_class = "real_upstream" if upstream_available else "analytical_preview"
    return {
        "toolkit_id": slug,
        "real_upstream_supported": supported,
        "upstream_available": upstream_available,
        "provenance_class": provenance_class,
        "execution_mode": execution_mode or provenance_class,
        "status_payload": dict(status_payload),
    }


def run_provenance_workflow(
    *,
    url: str = "http://127.0.0.1:8790",
    toolkits: Sequence[str] = ("colossus", "pyigm", "cloudy"),
    run_toolkit: str = "colossus",
    run_payload: dict[str, Any] | None = None,
    refresh: bool = True,
    compress: bool = True,
    timeout: float = 60.0,
) -> dict[str, Any]:
    """Inspect backend/toolkit provenance, run one toolkit, and build a JSON report."""
    if not toolkits:
        raise ValueError("toolkits must contain at least one canonical toolkit slug")

    validated_toolkits = [validate_toolkit_id(slug) for slug in toolkits]
    validated_run_slug = validate_toolkit_id(run_toolkit)
    if validated_run_slug not in validated_toolkits:
        validated_toolkits.append(validated_run_slug)

    with CgsClient(url, timeout=timeout, compress=compress) as client:
        health = client.health()
        backends = client.backends_status(refresh=refresh)

        toolkit_statuses: list[dict[str, Any]] = []
        for slug in validated_toolkits:
            status_resp = client.toolkit_status(slug, refresh=refresh)
            toolkit_statuses.append(_classify_toolkit_status(slug, status_resp))

        run_resp = client.toolkit_run(
            validated_run_slug,
            dict(run_payload) if run_payload is not None else {},
            prefer_upstream=True,
            engine_mode="upstream",
        )

    run_prov = extract_toolkit_provenance(validated_run_slug, run_resp)
    run_prov_class = "real_upstream" if run_prov["upstream_executed"] else "analytical_preview"

    real_ready = [
        item["toolkit_id"]
        for item in toolkit_statuses
        if item["provenance_class"] == "real_upstream"
    ]
    preview_only = [
        item["toolkit_id"]
        for item in toolkit_statuses
        if item["provenance_class"] != "real_upstream"
    ]

    return {
        "schema": PROVENANCE_REPORT_SCHEMA,
        "server_url": url,
        "compress": compress,
        "refresh_probes": refresh,
        "health": dict(health),
        "catalog_counts": {
            "canonical_toolkits": len(CANONICAL_TOOLKIT_SLUGS),
            "real_upstream_capable": len(REAL_UPSTREAM_TOOLKIT_SLUGS),
            "analytical_preview_only": len(CANONICAL_TOOLKIT_SLUGS) - len(REAL_UPSTREAM_TOOLKIT_SLUGS),
        },
        "backends_status": dict(backends),
        "toolkit_statuses": toolkit_statuses,
        "provenance_summary": {
            "inspected_count": len(toolkit_statuses),
            "real_upstream_ready": real_ready,
            "analytical_preview_only": preview_only,
        },
        "workflow_run": {
            "toolkit_id": validated_run_slug,
            "requested_prefer_upstream": True,
            "requested_engine_mode": "upstream",
            "provenance_class": run_prov_class,
            "provenance": run_prov,
            "ok": bool(run_resp.get("ok", True)),
            "result_keys": sorted(str(k) for k in run_resp.keys()),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Inspect HaloSight dual-engine toolkit provenance and export a JSON report."
    )
    parser.add_argument("--url", default="http://127.0.0.1:8790", help="HaloSight server URL")
    parser.add_argument(
        "--toolkits",
        nargs="+",
        default=["colossus", "pyigm", "cloudy"],
        help="Canonical toolkit slugs to probe (default: colossus pyigm cloudy)",
    )
    parser.add_argument(
        "--run-toolkit",
        default="colossus",
        help="Canonical toolkit slug to execute with prefer_upstream=True (default: colossus)",
    )
    parser.add_argument(
        "--refresh",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Bypass cached server probes via ?refresh=true (default: true)",
    )
    parser.add_argument(
        "--compress",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Enable automatic Accept-Encoding: gzip decompression on CgsClient",
    )
    parser.add_argument(
        "--output-json",
        default=None,
        help="Optional path to write the reproducible JSON provenance report",
    )
    args = parser.parse_args(argv)

    report = run_provenance_workflow(
        url=args.url,
        toolkits=args.toolkits,
        run_toolkit=args.run_toolkit,
        refresh=args.refresh,
        compress=args.compress,
    )
    rendered = json.dumps(report, indent=2, sort_keys=False) + "\n"
    if args.output_json:
        out_path = Path(args.output_json)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(rendered, encoding="utf-8")
    sys.stdout.write(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
