"""Offline unit tests for scripts/verify_live_upstream_matrix.py."""

from __future__ import annotations

import gzip
import http.server
import json
import socketserver
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from pathlib import Path
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import toolkit_upstream_matrix  # noqa: E402
import verify_live_upstream_matrix as mod  # noqa: E402


class _MockCgsHandler(http.server.BaseHTTPRequestHandler):
    """Minimal mocked HaloSight HTTP server supporting gzip compression and #2201 TTL cache."""

    fail_health: bool = False
    allow_ssrf_bug: bool = False
    hosted_raycast_available: bool = False
    fail_hosted_catalog: bool = False
    fail_upstream_exec: bool = False
    emit_status_cache_headers: bool = True
    break_warm_cache: bool = False
    break_refresh_bypass: bool = False
    cold_delay_s: float = 0.0
    cache_lock: threading.Lock
    warm_cache_keys: set[str]

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _resolve_status_cache_header(self, cache_key: str, query_string: str) -> dict[str, str] | None:
        if not self.emit_status_cache_headers:
            return None
        params = urllib.parse.parse_qs(query_string)
        refresh = any(v.lower() in {"1", "true", "yes"} for v in params.get("refresh", []))
        with self.cache_lock:
            is_warm = cache_key in self.warm_cache_keys
            if refresh:
                if self.break_refresh_bypass and is_warm:
                    return {"x-cgs-cache": "HIT"}
                self.warm_cache_keys.add(cache_key)
                if self.cold_delay_s > 0.0:
                    time.sleep(self.cold_delay_s)
                return {"x-cgs-cache": "MISS"}
            if is_warm and not self.break_warm_cache:
                return {"x-cgs-cache": "HIT"}
            self.warm_cache_keys.add(cache_key)
            if self.cold_delay_s > 0.0:
                time.sleep(self.cold_delay_s)
            return {"x-cgs-cache": "MISS"}

    def _send_json(
        self,
        status: int,
        payload: dict[str, Any],
        *,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        raw = json.dumps(payload).encode("utf-8")
        accept_enc = self.headers.get("Accept-Encoding", "")
        use_gzip = "gzip" in accept_enc.lower()
        body = gzip.compress(raw) if use_gzip else raw

        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        path, _, query_string = self.path.partition("?")
        if path == "/api/health":
            if self.fail_health:
                self._send_json(503, {"status": "error"})
            else:
                self._send_json(200, {"status": "ok", "engine": "cgs-core-rust", "version": "0.8.2"})
            return

        if path == "/api/backends/status":
            cache_headers = self._resolve_status_cache_header("backends_status", query_string)
            packages = [
                {"id": "yt", "toolkit_id": "trident-yt", "kind": "python", "installed": True, "version": "4.4.0"},
                {"id": "trident", "toolkit_id": "trident-yt", "kind": "python", "installed": True, "version": "1.4.2"},
                {
                    "id": "arepo-sublink",
                    "toolkit_id": "arepo-sublink",
                    "kind": "python",
                    "installed": True,
                    "version": "1.1.1",
                },
            ]
            for b in sorted(mod.COMPILED_BINARY_TOOLKITS):
                packages.append(
                    {"id": b, "toolkit_id": b, "kind": "binary", "installed": False, "version": None, "binary_path": None}
                )
            self._send_json(
                200,
                {
                    "ok": True,
                    "python_version": "3.12.9",
                    "env_type": "mamba",
                    "total_packages": 56,
                    "installed_packages": 3,
                    "toolkit_count": 46,
                    "packages": packages,
                },
                extra_headers=cache_headers,
            )
            return

        if path == "/api/envs":
            self._send_json(
                200,
                {
                    "free_bytes": 10_000_000_000,
                    "groups": [
                        {"id": "cgm", "locked_packages": 143, "installed_lock": None},
                        {"id": "sed", "locked_packages": 45, "installed_lock": None},
                    ],
                },
            )
            return

        if path == "/api/hosted/catalog":
            if self.fail_hosted_catalog:
                self._send_json(503, {"error": "Upstream HF outage"})
                return
            # Make payload large enough so gzip compression ratio is clearly positive.
            self._send_json(
                200,
                {"version": 2, "entries": [{"sid": f"s{i}", "impact_b": 0.25} for i in range(40)]},
                extra_headers={"x-cgs-cache": "HIT"},
            )
            return

        if path == "/api/hosted/spectrum":
            self._send_json(
                200,
                {"sid": "s0", "lines": [{"ion": "H I 1215", "flux": [1.0] * 120}]},
                extra_headers={"x-cgs-cache": "HIT"},
            )
            return

        if path.startswith("/api/toolkits/") and path.endswith("/status"):
            tid = path.split("/")[3]
            cache_headers = self._resolve_status_cache_header(f"toolkit:{tid}", query_string)
            if tid in {"trident-yt", "ramses", "arepo-sublink"}:
                self._send_json(
                    200,
                    {
                        "toolkit": tid,
                        "native_available": True,
                        "external_bridge_ready": True,
                        "env_group": "cgm",
                    },
                    extra_headers=cache_headers,
                )
            else:
                self._send_json(
                    200,
                    {
                        "toolkit": tid,
                        "native_available": True,
                        "external_available": False,
                        "env_group": "dyn" if tid in mod.UV_MANAGED_TOOLKITS else None,
                    },
                    extra_headers=cache_headers,
                )
            return

        self._send_json(404, {"error": f"Unknown path {path}"})

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length) if length > 0 else b"{}"
        req_json = json.loads(body.decode("utf-8"))
        path = self.path.split("?", 1)[0]

        if path == "/api/hosted/raycast":
            bundle_url = req_json.get("bundle_url")
            if bundle_url and not str(bundle_url).startswith(
                "https://huggingface.co/datasets/tanmay-starslab/"
            ):
                if self.allow_ssrf_bug:
                    self._send_json(200, {"available": True})
                else:
                    self._send_json(
                        400,
                        {"error": "Invalid bundle_url: must be under HF_ALLOWED_PREFIX"},
                    )
                return

            if req_json.get("prefer_local"):
                self._send_json(
                    404,
                    {
                        "available": False,
                        "source": "hosted_option_b_unavailable",
                        "object_id": req_json.get("object_id", ""),
                        "fallback_reason": "Not cached locally",
                        "checked_urls": [],
                    },
                )
                return

            if self.hosted_raycast_available:
                self._send_json(
                    200,
                    {
                        "available": True,
                        "source": "hosted_option_b_cgs1",
                        "object_id": req_json.get("object_id", ""),
                        "raycast_ms": 12.4,
                    },
                )
            else:
                self._send_json(
                    404,
                    {
                        "available": False,
                        "source": "hosted_option_b_unavailable",
                        "object_id": req_json.get("object_id", ""),
                        "fallback_reason": "No Option B CGS1 gas bundle published yet",
                        "checked_urls": ["https://huggingface.co/datasets/tanmay-starslab/test/gas.cgs1"],
                    },
                )
            return

        if path == "/api/toolkits/trident-yt/upstream":
            if self.fail_upstream_exec:
                self._send_json(503, {"error": "Upstream worker failed"})
                return
            self._send_json(
                200,
                {
                    "engine_used": "upstream_yt+trident (yt 4.4.0, trident 1.4.2)",
                    "engine_mode": "upstream",
                    "yt_version": "4.4.0",
                    "trident_version": "1.4.2",
                    "flux": [0.95] * 80,
                },
            )
            return

        if path.startswith("/api/toolkits/") and path.endswith("/run"):
            tid = path.split("/")[3]
            self._send_json(
                200,
                {
                    "toolkit": tid,
                    "engine_used": "builtin_rust",
                    "engine_mode": "analytical_preview",
                    "upstream_executed": False,
                    "samples": [1.0] * 60,
                },
            )
            return

        self._send_json(404, {"error": f"Unknown POST path {path}"})


class _ReusableTCPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class VerifyLiveUpstreamMatrixTests(unittest.TestCase):
    def _start_server(
        self,
        *,
        fail_health: bool = False,
        allow_ssrf_bug: bool = False,
        hosted_raycast_available: bool = False,
        fail_hosted_catalog: bool = False,
        fail_upstream_exec: bool = False,
        emit_status_cache_headers: bool = True,
        break_warm_cache: bool = False,
        break_refresh_bypass: bool = False,
        cold_delay_s: float = 0.0,
    ) -> tuple[_ReusableTCPServer, str]:
        handler_cls = type(
            "BoundMockHandler",
            (_MockCgsHandler,),
            {
                "fail_health": fail_health,
                "allow_ssrf_bug": allow_ssrf_bug,
                "hosted_raycast_available": hosted_raycast_available,
                "fail_hosted_catalog": fail_hosted_catalog,
                "fail_upstream_exec": fail_upstream_exec,
                "emit_status_cache_headers": emit_status_cache_headers,
                "break_warm_cache": break_warm_cache,
                "break_refresh_bypass": break_refresh_bypass,
                "cold_delay_s": cold_delay_s,
                "cache_lock": threading.Lock(),
                "warm_cache_keys": set(),
            },
        )
        server = _ReusableTCPServer(("127.0.0.1", 0), handler_cls)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        return server, f"http://127.0.0.1:{port}"

    def test_canonical_toolkit_sets_match_repo_contract(self) -> None:
        self.assertEqual(len(mod.CANONICAL_TOOLKITS), 46)
        self.assertEqual(len(mod.UV_MANAGED_TOOLKITS), 35)
        self.assertEqual(len(mod.COMPILED_BINARY_TOOLKITS), 8)
        self.assertTrue(mod.UV_MANAGED_TOOLKITS.issubset(set(mod.CANONICAL_TOOLKITS)))
        self.assertTrue(mod.COMPILED_BINARY_TOOLKITS.issubset(set(mod.CANONICAL_TOOLKITS)))
        self.assertEqual(set(toolkit_upstream_matrix.ENDPOINT_UPSTREAM.keys()), mod.UV_MANAGED_TOOLKITS)

    def test_gzip_savings_and_provenance_helpers(self) -> None:
        self.assertEqual(mod.compute_gzip_savings_pct(200, 1000), 80.0)
        self.assertEqual(mod.compute_gzip_savings_pct(0, 1000), 0.0)
        self.assertEqual(mod.compute_gzip_savings_pct(100, 0), 0.0)
        self.assertEqual(mod.compute_speedup_ratio(120.0, 0.5), 240.0)
        self.assertIsNone(mod.compute_speedup_ratio(0.0, 1.0))
        self.assertIsNone(mod.compute_speedup_ratio(10.0, 0.0))

        self.assertEqual(
            mod.classify_status_provenance({"native_available": True, "external_available": False}),
            "analytical_preview",
        )
        self.assertEqual(
            mod.classify_status_provenance(
                {"native_available": True, "python_available": True, "scipy_available": True, "external_bridge_ready": False}
            ),
            "analytical_preview",
        )
        self.assertEqual(
            mod.classify_status_provenance(
                {"native_available": True, "python_galapy_available": False, "python_astropy_available": True}
            ),
            "analytical_preview",
        )
        self.assertEqual(
            mod.classify_status_provenance(
                {
                    "native_available": True,
                    "powderday_available": False,
                    "firefly_available": False,
                    "fsps_available": True,
                    "bridge_mode": "native_rust_fallback",
                }
            ),
            "analytical_preview",
        )
        self.assertEqual(
            mod.classify_status_provenance({"native_available": True, "yt_available": True}),
            "real_upstream",
        )
        self.assertEqual(
            mod.classify_status_provenance({"vpfit": {"available": True}}),
            "real_upstream",
        )

        self.assertEqual(
            mod.classify_run_provenance({"engine_used": "builtin_rust", "upstream_executed": False}),
            "analytical_preview",
        )
        self.assertEqual(
            mod.classify_run_provenance({"engine_used": "upstream_yt+trident", "engine_mode": "upstream"}),
            "real_upstream",
        )
        self.assertEqual(
            mod.classify_run_provenance({"upstream_executed": True}),
            "real_upstream",
        )

    def test_full_mocked_matrix_and_cli_outputs(self) -> None:
        _, base_url = self._start_server(hosted_raycast_available=False)
        with tempfile.TemporaryDirectory() as tmpdir:
            json_out = Path(tmpdir) / "report.json"
            md_out = Path(tmpdir) / "report.md"
            rc = mod.main(
                [
                    "--base-url",
                    base_url,
                    "--json-out",
                    str(json_out),
                    "--markdown-out",
                    str(md_out),
                ]
            )
            self.assertEqual(rc, 0)
            report = json.loads(json_out.read_text(encoding="utf-8"))
            md_text = md_out.read_text(encoding="utf-8")

        self.assertTrue(report["overall_ok"])
        summary = report["summary"]
        self.assertEqual(summary["toolkits_probed"], 46)
        self.assertEqual(summary["toolkits_status_200"], 46)
        self.assertEqual(summary["toolkits_status_warm_200"], 46)
        self.assertEqual(summary["toolkits_status_cold_miss"], 46)
        self.assertEqual(summary["toolkits_status_warm_hit"], 46)
        self.assertEqual(summary["toolkits_status_gzip"], 46)
        self.assertEqual(summary["toolkits_status_real_upstream"], 3)
        self.assertEqual(summary["uv_managed_probed"], 35)
        self.assertEqual(summary["uv_managed_200"], 35)
        self.assertEqual(summary["compiled_binaries_probed"], 8)
        self.assertEqual(summary["compiled_binaries_200"], 8)
        self.assertEqual(summary["run_probes_200"], len(mod.DEFAULT_RUN_SAMPLE_TOOLKITS))

        # Status-probe TTL cache (#2201) assertions
        bcache = report["core"]["backends_status_cache"]
        self.assertEqual(bcache["cold_cache_status"], "MISS")
        self.assertEqual(bcache["warm_cache_status"], "HIT")
        self.assertEqual(bcache["refresh_cache_status"], "MISS")
        self.assertTrue(bcache["warm_hit_verified"])
        self.assertTrue(bcache["refresh_bypass_verified"])
        self.assertIsNotNone(bcache["speedup_ratio"])
        self.assertEqual(report["toolkit_status_matrix"][0]["cache_status"], "MISS")
        self.assertEqual(report["toolkit_status_matrix"][0]["warm_cache_status"], "HIT")
        self.assertIsNotNone(summary["status_cache_speedup"]["median_speedup"])

        # Hosted checks & gzip compression
        self.assertEqual(report["hosted"]["catalog"]["status_code"], 200)
        self.assertTrue(report["hosted"]["catalog"]["gzip_enabled"])
        self.assertGreater(report["hosted"]["catalog"]["gzip_savings_pct"], 0.0)
        self.assertEqual(report["hosted"]["raycast_live"]["status_code"], 404)
        self.assertEqual(report["hosted"]["raycast_live"]["provenance"], "analytical_preview")
        self.assertTrue(report["hosted"]["raycast_ssrf_reject"]["rejected_400"])

        # Upstream execution check
        self.assertEqual(len(report["upstream_exec_probes"]), 1)
        self.assertEqual(report["upstream_exec_probes"][0]["provenance"], "real_upstream")

        # Markdown sanity
        self.assertIn("`46/46`", md_text)
        self.assertIn("`35/35`", md_text)
        self.assertIn("`8/8`", md_text)
        self.assertIn("`real_upstream`", md_text)

    def test_hosted_raycast_200_classified_real_upstream(self) -> None:
        _, base_url = self._start_server(hosted_raycast_available=True)
        report = mod.run_verification(
            base_url,
            toolkits=("trident-yt", "cloudy"),
            run_sample_toolkits=("cloudy",),
            skip_upstream_exec=True,
        )
        self.assertTrue(report["overall_ok"])
        self.assertEqual(report["hosted"]["raycast_live"]["status_code"], 200)
        self.assertEqual(report["hosted"]["raycast_live"]["provenance"], "real_upstream")

    def test_cli_returns_nonzero_on_health_or_ssrf_failure(self) -> None:
        _, bad_health_url = self._start_server(fail_health=True)
        rc_health = mod.main(
            ["--base-url", bad_health_url, "--toolkits", "cloudy", "--skip-upstream-exec"]
        )
        self.assertEqual(rc_health, 1)

        _, bad_ssrf_url = self._start_server(allow_ssrf_bug=True)
        rc_ssrf = mod.main(
            ["--base-url", bad_ssrf_url, "--toolkits", "cloudy", "--skip-upstream-exec"]
        )
        self.assertEqual(rc_ssrf, 1)

        _, bad_hosted_url = self._start_server(fail_hosted_catalog=True)
        rc_hosted = mod.main(
            ["--base-url", bad_hosted_url, "--toolkits", "cloudy", "--skip-upstream-exec"]
        )
        self.assertEqual(rc_hosted, 1)

        _, bad_upstream_url = self._start_server(fail_upstream_exec=True)
        rc_up_fail = mod.main(["--base-url", bad_upstream_url, "--toolkits", "trident-yt"])
        self.assertEqual(rc_up_fail, 1)
        rc_up_skip = mod.main(
            ["--base-url", bad_upstream_url, "--toolkits", "trident-yt", "--skip-upstream-exec"]
        )
        self.assertEqual(rc_up_skip, 0)

    def test_status_cache_miss_hit_speedup_and_refresh_bypass(self) -> None:
        # Cold delay ensures measurable speedup ratio (> 1.0x) on warm HIT pass.
        _, base_url = self._start_server(cold_delay_s=0.015)
        report = mod.run_verification(
            base_url,
            toolkits=("trident-yt", "cloudy", "agama"),
            run_sample_toolkits=("cloudy",),
            skip_upstream_exec=True,
        )
        self.assertTrue(report["overall_ok"])
        bcache = report["core"]["backends_status_cache"]
        self.assertEqual(bcache["cold_cache_status"], "MISS")
        self.assertEqual(bcache["warm_cache_status"], "HIT")
        self.assertEqual(bcache["refresh_cache_status"], "MISS")
        self.assertTrue(bcache["warm_hit_verified"])
        self.assertTrue(bcache["refresh_bypass_verified"])
        self.assertGreater(bcache["speedup_ratio"], 2.0)

        s = report["summary"]
        self.assertEqual(s["toolkits_status_cold_miss"], 3)
        self.assertEqual(s["toolkits_status_warm_hit"], 3)
        self.assertGreater(s["status_cache_speedup"]["median_speedup"], 2.0)
        self.assertGreater(s["status_cache_speedup"]["total_speedup"], 2.0)

    def test_status_cache_regression_failures_and_legacy_no_header_compat(self) -> None:
        # ?refresh=true returning HIT must fail overall_ok.
        _, broken_refresh_url = self._start_server(break_refresh_bypass=True)
        rc_refresh = mod.main(
            ["--base-url", broken_refresh_url, "--toolkits", "cloudy", "--skip-upstream-exec"]
        )
        self.assertEqual(rc_refresh, 1)

        # Warm second-pass returning MISS when x-cgs-cache is enabled must fail overall_ok.
        _, broken_warm_url = self._start_server(break_warm_cache=True)
        rc_warm = mod.main(
            ["--base-url", broken_warm_url, "--toolkits", "cloudy", "--skip-upstream-exec"]
        )
        self.assertEqual(rc_warm, 1)

        # Pre-#2201 servers without x-cgs-cache headers still pass gracefully.
        _, legacy_url = self._start_server(emit_status_cache_headers=False)
        legacy_report = mod.run_verification(
            legacy_url,
            toolkits=("cloudy",),
            run_sample_toolkits=("cloudy",),
            skip_upstream_exec=True,
        )
        self.assertTrue(legacy_report["overall_ok"])
        self.assertFalse(legacy_report["core"]["backends_status_cache"]["cache_header_present"])
        self.assertEqual(legacy_report["summary"]["toolkits_status_warm_hit"], 0)


if __name__ == "__main__":
    unittest.main()
