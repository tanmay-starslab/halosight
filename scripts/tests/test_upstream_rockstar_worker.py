"""Unit tests for scripts/upstream_rockstar_worker.py."""

from __future__ import annotations

import json
import stat
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import upstream_rockstar_worker as worker  # noqa: E402


def test_analyze_uploaded_rows_handles_export_csv_and_msub() -> None:
    export_rows = [
        {"id": 0, "parent_id": None, "is_subhalo": False, "m_vir_msun": 1.2e12, "spin_bullock": 0.036},
        {"id": 1, "parent_id": 0, "is_subhalo": True, "m_vir_msun": 9.0e10, "spin_bullock": 0.042},
        {"id": 2, "parent_id": 0, "is_subhalo": True, "m_vir_msun": 3.0e10, "spin_bullock": 0.031},
        {"id": 3, "parent_id": 0, "is_subhalo": True, "m_vir_msun": 1.2e10, "spin_bullock": 0.028},
    ]
    res = worker._analyze_uploaded_rows(export_rows, 1.2e12)
    assert res is not None
    assert res["uploaded_rows_evaluated"] == 4
    assert res["max_uploaded_mass_msun"] == pytest.approx(9.0e10)
    assert res["min_uploaded_mass_msun"] == pytest.approx(1.2e10)
    assert res["uploaded_shmf_alpha"] > 0.2

    msub_rows = [
        {"m_sub": 1.0e11},
        {"m_sub": 3.0e10},
        {"m_sub": 1.0e10},
    ]
    res2 = worker._analyze_uploaded_rows(msub_rows, 1.2e12)
    assert res2 is not None
    assert res2["uploaded_rows_evaluated"] == 3
    assert res2["uploaded_shmf_alpha"] > 0.2


def test_worker_reports_honest_analytical_preview_when_no_upstream_installed(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(worker, "_probe_pkg", lambda name, dist=None: {"name": name, "installed": False, "version": None})
    monkeypatch.setattr(worker, "_find_rockstar_binary", lambda: None)
    monkeypatch.setattr(sys, "stdin", __import__("io").StringIO(json.dumps({"params": {"log_host_mass": 12.08}})))

    rc = worker.main()
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is False
    assert out["engine_mode"] == "analytical_preview"
    assert out["upstream_available"] is False
    assert out["env_group"] == "cgm"


def test_try_run_rockstar_binary_executes_fake_rockstar_cli(tmp_path: Path) -> None:
    fake_bin = tmp_path / "rockstar"
    fake_bin.write_text(
        """#!/usr/bin/env python3
import sys
from pathlib import Path
cfg = Path(sys.argv[2]).read_text()
outbase = None
for line in cfg.splitlines():
    if line.startswith("OUTBASE"):
        outbase = line.split("=", 1)[1].strip().strip('"')
assert outbase
Path(outbase).mkdir(parents=True, exist_ok=True)
(Path(outbase) / "halos_0.0.ascii").write_text("# id num_p mvir\\n0 200 1.2e12\\n")
""",
        encoding="utf-8",
    )
    fake_bin.chmod(fake_bin.stat().st_mode | stat.S_IXUSR)
    res = worker._try_run_rockstar_binary(str(fake_bin), {"log_host_mass": 12.08})
    assert res == {"rockstar_binary_executed": True, "rockstar_halos_found": 1}


def test_worker_cli_subprocess_handles_empty_stdin() -> None:
    proc = subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / "upstream_rockstar_worker.py")],
        input="{}",
        capture_output=True,
        text=True,
        timeout=600,  # hang guard: the imports took 21 s with 4 busy processes per core
        check=True,
    )
    out = json.loads(proc.stdout)
    assert out["toolkit"] == "rockstar"
    assert out["engine_mode"] in {"upstream", "analytical_preview"}
    assert out["env_group"] == "cgm"
