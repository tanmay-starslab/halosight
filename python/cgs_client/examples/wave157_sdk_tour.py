#!/usr/bin/env python3
"""Runnable HaloSight Python SDK walkthrough covering Wave 151-157 features.

Demonstrates:
  1. `tng50-viz/2` dynamic local-HDF5 volume manifest (`local_viz_manifest`)
  2. Explicit H I neutral-fraction model selection (`hi_model="snapshot"` vs `"cloudy"`)
  3. Opt-in literal SALSA (`5fa2162`) SPICE absorber extraction (`salsa_compat=True`)
  4. Real uv-managed upstream toolkit dispatch (`prefer_upstream=True`) across
     the 35/46 toolkits in `REAL_UPSTREAM_TOOLKIT_SLUGS`

Usage:
    # Offline schema & request dry-run (no running server required):
    python3 python/cgs_client/examples/wave157_sdk_tour.py --dry-run

    # Live execution against a running HaloSight server:
    python3 python/cgs_client/examples/wave157_sdk_tour.py --url http://127.0.0.1:8790
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

# Allow running directly from a source checkout without pip install -e.
_SDK_ROOT = Path(__file__).resolve().parents[1]
if str(_SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(_SDK_ROOT))

from cgs_client import (  # noqa: E402
    CANONICAL_TOOLKIT_SLUGS,
    REAL_UPSTREAM_TOOLKIT_SLUGS,
    VALID_HI_MODELS,
    CgsClient,
)


def _install_dry_run_transport(client: CgsClient) -> list[dict[str, Any]]:
    """Replace `client._request_json` with an offline recorder for `--dry-run`."""
    recorded: list[dict[str, Any]] = []

    def _fake_request_json(
        method: str,
        path: str,
        body: Any = None,
        query: dict[str, Any] | None = None,
        *,
        binary: bool = False,
    ) -> dict[str, Any]:
        recorded.append(
            {
                "method": method,
                "path": path,
                "query": query,
                "body": body,
                "binary": binary,
            }
        )
        if path == "/api/health":
            return {"status": "ok", "dry_run": True}
        if path == "/api/local-viz/manifest_v2.json":
            return {
                "schema": "tng50-viz/2",
                "levels": ["L0", "L1", "L2", "L3", "L4"],
                "n": (query or {}).get("n", 128),
                "dry_run": True,
            }
        if path in ("/api/ray/cast", "/api/raycast"):
            hi_model = (body or {}).get("hi_model", "snapshot")
            return {
                "hi_source": "cloudy_table" if hi_model == "cloudy" else "snapshot_x_HI",
                "spectra": [{"name": "HI", "log10_n_cm2": 15.2, "ew_angstrom": 0.42}],
                "absorbers": [],
                "dry_run": True,
            }
        if path == "/api/survey/absorber-catalog":
            spice = (body or {}).get("spice") or {}
            return {
                "spice": {"salsa_compat": bool(spice.get("salsa_compat", False))},
                "absorbers": [],
                "dry_run": True,
            }
        if path.startswith("/api/toolkits/") and path.endswith("/run"):
            return {
                "ok": True,
                "prefer_upstream": bool((body or {}).get("prefer_upstream", False)),
                "dry_run": True,
            }
        return {"ok": True, "dry_run": True}

    client._request_json = _fake_request_json  # type: ignore[method-assign]
    return recorded


def run_tour(
    *,
    url: str = "http://127.0.0.1:8790",
    hi_model: str = "cloudy",
    salsa_compat: bool = True,
    toolkit: str = "colossus",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Execute the Wave 151-157 SDK tour and return a summary dictionary."""
    if toolkit not in REAL_UPSTREAM_TOOLKIT_SLUGS:
        raise ValueError(
            f"Toolkit {toolkit!r} is not in REAL_UPSTREAM_TOOLKIT_SLUGS "
            f"({len(REAL_UPSTREAM_TOOLKIT_SLUGS)}/{len(CANONICAL_TOOLKIT_SLUGS)} real-upstream toolkits)"
        )

    with CgsClient(url) as client:
        recorded = _install_dry_run_transport(client) if dry_run else None

        health = client.health()
        manifest = client.local_viz_manifest(n=64, model="c23-fg20")
        ray = client.cast_ray(
            origin_kpc=(-200.0, 45.0, 0.0),
            direction=(1.0, 0.0, 0.0),
            length_kpc=400.0,
            hi_model=hi_model,
            include_absorbers=True,
            salsa_compat=salsa_compat,
        )
        survey = client.survey_absorber_catalog(
            num_rays=4,
            b_min_kpc=20.0,
            b_max_kpc=150.0,
            salsa_compat=salsa_compat,
        )
        toolkit_res = client.toolkit_run(
            toolkit,
            {},
            prefer_upstream=True,
            engine_mode="upstream",
        )

    summary: dict[str, Any] = {
        "dry_run": dry_run,
        "canonical_toolkits": len(CANONICAL_TOOLKIT_SLUGS),
        "real_upstream_toolkits": len(REAL_UPSTREAM_TOOLKIT_SLUGS),
        "health_ok": bool(health.get("status") == "ok" or health.get("ok") is True),
        "local_viz_schema": manifest.get("schema"),
        "hi_model": hi_model,
        "hi_source": ray.get("hi_source"),
        "salsa_compat": salsa_compat,
        "survey_salsa_compat": (survey.get("spice") or {}).get("salsa_compat"),
        "toolkit": toolkit,
        "toolkit_ok": bool(toolkit_res.get("ok", True)),
    }
    if recorded is not None:
        summary["recorded_requests"] = recorded
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="HaloSight Wave 151-157 Python SDK tour")
    parser.add_argument("--url", default="http://127.0.0.1:8790", help="HaloSight server URL")
    parser.add_argument(
        "--hi-model",
        default="cloudy",
        choices=list(VALID_HI_MODELS),
        help="H I neutral-fraction model ('snapshot', 'cloudy' or 'eeos')",
    )
    parser.add_argument(
        "--salsa-compat",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Opt into literal biboyd/SALSA (5fa2162) SPICE extraction",
    )
    parser.add_argument(
        "--toolkit",
        default="colossus",
        help="Real-upstream toolkit slug to invoke with prefer_upstream=True",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Run offline against an in-process recorder (no live server required)",
    )
    args = parser.parse_args(argv)
    summary = run_tour(
        url=args.url,
        hi_model=args.hi_model,
        salsa_compat=args.salsa_compat,
        toolkit=args.toolkit,
        dry_run=args.dry_run,
    )
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
