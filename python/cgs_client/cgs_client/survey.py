"""Run `cgs survey run` from Python and read the tables it writes.

The runner is the Rust command; this module only builds the command line, runs it and reads CSV back. The
grammar of the spec file is in docs/BATCH_SURVEY.md. A bearer token is passed through the environment
(`CGS_AUTH_TOKEN`), never on the command line.
"""

from __future__ import annotations

import csv
import json
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

TABLES = ("rays", "components", "covering_fraction")


class SurveyError(RuntimeError):
    """`cgs survey run` failed; `returncode` 2 means a spec or validity-gate error, 1 an incomplete run."""

    def __init__(self, returncode: int, message: str) -> None:
        super().__init__(message)
        self.returncode = returncode


@dataclass(frozen=True)
class SurveyResult:
    """Where a survey wrote its files and the summary the command printed."""

    out: Path
    summary: dict[str, Any]

    def table(self, name: str) -> list[dict[str, str]]:
        """Rows of `rays`, `components` or `covering_fraction` as strings (empty field means null)."""
        if name not in TABLES:
            raise ValueError(f"unknown table {name!r}; expected one of {TABLES}")
        with (self.out / f"{name}.csv").open(newline="", encoding="utf-8") as fh:
            return list(csv.DictReader(fh))

    def provenance(self) -> dict[str, Any]:
        loaded = json.loads((self.out / "provenance.json").read_text(encoding="utf-8"))
        if not isinstance(loaded, dict):
            raise SurveyError(1, "provenance.json is not an object")
        return loaded


def run_survey(
    spec: str | os.PathLike[str],
    out: str | os.PathLike[str] | None = None,
    *,
    workers: int = 1,
    url: str | None = None,
    token: str | None = None,
    allow_standin: bool = False,
    shard: tuple[int, int] | None = None,
    aggregate_only: bool = False,
    cgs: str = "cgs",
    timeout: float | None = None,
) -> SurveyResult:
    """Run a batch survey from a spec file; an existing `out` folder is resumed.

    Stand-in rays (procedural demo halos) are refused unless `allow_standin` is true.
    """
    cmd = [cgs, "survey", "run", os.fspath(spec), "--workers", str(workers), "--json"]
    if out is not None:
        cmd += ["--out", os.fspath(out)]
    if url is not None:
        cmd += ["--url", url]
    if allow_standin:
        cmd.append("--allow-standin")
    if shard is not None:
        cmd += ["--shard", f"{shard[0]}/{shard[1]}"]
    if aggregate_only:
        cmd.append("--aggregate-only")
    env = dict(os.environ)
    if token is not None:
        env["CGS_AUTH_TOKEN"] = token
    proc = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=timeout, check=False)
    if proc.returncode != 0:
        raise SurveyError(proc.returncode, (proc.stderr or proc.stdout).strip())
    try:
        summary = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise SurveyError(1, f"unreadable survey summary: {exc}") from exc
    if not isinstance(summary, dict):
        raise SurveyError(1, "unreadable survey summary")
    folder = summary.get("out") or (os.fspath(out) if out is not None else "")
    return SurveyResult(out=Path(str(folder)), summary=summary)
