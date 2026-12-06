#!/usr/bin/env python3
"""Unit tests for scripts/upstream_rebound_worker.py."""

from __future__ import annotations

import importlib.util
import math
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKER_PATH = ROOT / "scripts" / "upstream_rebound_worker.py"
SPEC = importlib.util.spec_from_file_location("upstream_rebound_worker", WORKER_PATH)
assert SPEC is not None and SPEC.loader is not None
worker = importlib.util.module_from_spec(SPEC)
sys.modules["upstream_rebound_worker"] = worker
SPEC.loader.exec_module(worker)

HAS_REBOUND = importlib.util.find_spec("rebound") is not None


class UpstreamReboundWorkerTests(unittest.TestCase):
    def test_helpers_handle_non_finite_and_angles(self) -> None:
        self.assertEqual(worker._safe_float(float("nan"), 1.5), 1.5)
        self.assertEqual(worker._safe_float(float("inf"), 2.0), 2.0)
        self.assertAlmostEqual(worker._wrap_deg(-math.pi / 2.0), 270.0, places=9)
        self.assertAlmostEqual(worker._kozai_integral(0.0, 0.0), 1.0, places=9)
        self.assertAlmostEqual(worker._kozai_integral(0.6, math.radians(60.0)), 0.4, places=9)

    def test_validation_rejects_bad_payloads(self) -> None:
        if not HAS_REBOUND:
            with self.assertRaises(RuntimeError):
                worker.run_upstream_rebound({"bodies": []})
            return
        with self.assertRaises(ValueError):
            worker.run_upstream_rebound({"bodies": [{"mass": 1.0}]})
        with self.assertRaises(ValueError):
            worker.run_upstream_rebound(
                {
                    "bodies": [{"mass": 1.0}, {"mass": 1e-3, "x": 1.0, "vy": 1.0}],
                    "integrator": "unsupported_integrator",
                    "t_end_code": 10.0,
                    "dt_code": 0.05,
                }
            )

    @unittest.skipUnless(HAS_REBOUND, "upstream rebound package not installed in test Python")
    def test_upstream_rebound_two_body_whfast_conserves_energy_and_elements(self) -> None:
        payload = {
            "bodies": [
                {"name": "Star", "color": "#fde047", "mass": 1.0, "x": 0.0, "y": 0.0, "z": 0.0, "vx": 0.0, "vy": 0.0, "vz": 0.0},
                {"name": "Planet", "color": "#38bdf8", "mass": 1.0e-3, "x": 1.0, "y": 0.0, "z": 0.0, "vx": 0.0, "vy": math.sqrt(1.001), "vz": 0.0},
            ],
            "integrator": "whfast",
            "t_end_code": 2.0 * math.pi * 5.0,
            "dt_code": 0.05,
            "time_scale": 1.0 / (2.0 * math.pi),
            "n_samples": 40,
            "softening": 0.0,
            "enable_megno": True,
            "tracked_body_index": 1,
        }
        res = worker.run_upstream_rebound(payload)
        self.assertEqual(len(res["times"]), 40)
        self.assertLess(res["diagnostics"]["max_rel_energy_error"], 1.0e-7)
        self.assertLess(res["diagnostics"]["max_rel_angmom_error"], 1.0e-10)
        self.assertEqual(res["diagnostics"]["tracked_body_name"], "Planet")
        elems = res["bodies"][1]["final_elements"]
        self.assertAlmostEqual(elems["a"], 1.0, places=3)
        self.assertLess(elems["e"], 1.0e-3)


if __name__ == "__main__":
    unittest.main()
