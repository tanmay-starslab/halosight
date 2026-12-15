"""`cgs_client.survey` against a stub `cgs` executable: command line, token handling, errors, tables."""

from __future__ import annotations

import json
import stat
import sys
from pathlib import Path

import pytest

from cgs_client import SurveyError, run_survey

STUB = """#!{python}
import json, os, sys
argv = sys.argv[1:]
log = os.environ["STUB_LOG"]
open(log, "w").write(json.dumps({{"argv": argv, "token": os.environ.get("CGS_AUTH_TOKEN")}}))
mode = os.environ.get("STUB_MODE", "ok")
if mode == "gate":
    sys.stderr.write("error: refusing stand-in rays\\n")
    sys.exit(2)
out = argv[argv.index("--out") + 1]
os.makedirs(out, exist_ok=True)
open(os.path.join(out, "rays.csv"), "w").write("ray_key,validity\\nk1,real_cells\\nk2,real_cells\\n")
open(os.path.join(out, "provenance.json"), "w").write(json.dumps({{"software": {{"version": "x"}}}}))
print(json.dumps({{"out": out, "rays": 2, "real_cells": 2, "stand_in": 0}}))
"""


@pytest.fixture
def stub(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    exe = tmp_path / "cgs-stub"
    exe.write_text(STUB.format(python=sys.executable), encoding="utf-8")
    exe.chmod(exe.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("STUB_LOG", str(tmp_path / "call.json"))
    return exe


def test_command_line_and_tables(stub: Path, tmp_path: Path) -> None:
    res = run_survey("spec.toml", tmp_path / "out", workers=3, allow_standin=True, shard=(1, 4), cgs=str(stub))
    call = json.loads((tmp_path / "call.json").read_text())
    argv = call["argv"]
    assert argv[:3] == ["survey", "run", "spec.toml"]
    assert "--allow-standin" in argv and argv[argv.index("--shard") + 1] == "1/4"
    assert argv[argv.index("--workers") + 1] == "3"
    assert res.summary["rays"] == 2
    assert [r["ray_key"] for r in res.table("rays")] == ["k1", "k2"]
    assert res.provenance()["software"]["version"] == "x"
    with pytest.raises(ValueError):
        res.table("nope")


def test_token_goes_through_the_environment_not_argv(stub: Path, tmp_path: Path) -> None:
    run_survey("s.toml", tmp_path / "o", url="http://h:1", token="SECRET", cgs=str(stub))
    call = json.loads((tmp_path / "call.json").read_text())
    assert call["token"] == "SECRET"
    assert "SECRET" not in " ".join(call["argv"])


def test_gate_failure_raises_with_the_exit_code(stub: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("STUB_MODE", "gate")
    with pytest.raises(SurveyError) as err:
        run_survey("s.toml", tmp_path / "o", cgs=str(stub))
    assert err.value.returncode == 2 and "stand-in" in str(err.value)
