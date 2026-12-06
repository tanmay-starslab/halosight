"""Tests for scripts/upstream_mesa_worker.py."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

WORKER = Path(__file__).resolve().parents[1] / "upstream_mesa_worker.py"

SAMPLE_HISTORY = textwrap.dedent(
    """\
             1          2
    version_number   compiler
    "r24.08.1"      "gfortran"

             1          2          3          4          5          6          7
    model_number star_age star_mass log_L log_Teff center_h1 conv_mx1_bot
             1  1.0e5   1.000  -0.14   3.758   0.715   0.975
            50  4.5e9   0.998   0.00   3.761   0.350   0.975
           100  1.0e10  0.990   0.30   3.740   0.000   0.920
    """
)


class TestUpstreamMesaWorker(unittest.TestCase):
    def test_exits_2_when_mesa_reader_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            # Shadow mesa_reader with a broken/missing hook via sitecustomize or empty PYTHONPATH
            blocker = Path(tmpdir) / "mesa_reader.py"
            blocker.write_text("raise ImportError('no mesa_reader')\n", encoding="utf-8")
            env = dict(os.environ)
            env["PYTHONPATH"] = tmpdir
            proc = subprocess.run(
                [sys.executable, str(WORKER)],
                input=json.dumps({"filename": "history.data", "content": SAMPLE_HISTORY}),
                text=True,
                capture_output=True,
                env=env,
                check=False,
            )
            self.assertEqual(proc.returncode, 2)
            payload = json.loads(proc.stdout)
            self.assertEqual(payload["error"], "mesa_reader_not_installed")

    def test_parses_history_data_with_mesa_reader_stub(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            stub = Path(tmpdir) / "mesa_reader.py"
            stub.write_text(
                textwrap.dedent(
                    """\
                    class MesaData:
                        def __init__(self, path):
                            with open(path, "r", encoding="utf-8") as fh:
                                lines = [ln.strip() for ln in fh if ln.strip()]
                            # Header block is first 3 non-empty lines; bulk starts at line 4
                            self.bulk_names = lines[4].split()
                            rows = [ln.split() for ln in lines[5:]]
                            self._cols = {
                                name: [float(r[i]) for r in rows]
                                for i, name in enumerate(self.bulk_names)
                            }

                        def data(self, name):
                            return self._cols[name]
                    """
                ),
                encoding="utf-8",
            )
            env = dict(os.environ)
            env["PYTHONPATH"] = tmpdir
            proc = subprocess.run(
                [sys.executable, str(WORKER)],
                input=json.dumps({"filename": "history.data", "content": SAMPLE_HISTORY}),
                text=True,
                capture_output=True,
                env=env,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            payload = json.loads(proc.stdout)
            self.assertEqual(payload["kind"], "mesa_history")
            self.assertEqual(payload["engine_mode"], "upstream_mesa_reader")
            self.assertEqual(len(payload["track"]), 3)
            self.assertAlmostEqual(payload["track"][0]["conv_env_bot_msun"], 0.975, places=3)
            self.assertEqual(payload["track"][0]["phase"], "zams")
            self.assertIn("tams", [m["id"] for m in payload["markers"]])

    def test_rejects_empty_content(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            stub = Path(tmpdir) / "mesa_reader.py"
            stub.write_text("class MesaData:\n    pass\n", encoding="utf-8")
            env = dict(os.environ)
            env["PYTHONPATH"] = tmpdir
            proc = subprocess.run(
                [sys.executable, str(WORKER)],
                input=json.dumps({"filename": "history.data", "content": "   "}),
                text=True,
                capture_output=True,
                env=env,
                check=False,
            )
            self.assertEqual(proc.returncode, 1)
            self.assertIn("Empty", proc.stderr)


if __name__ == "__main__":
    unittest.main()
