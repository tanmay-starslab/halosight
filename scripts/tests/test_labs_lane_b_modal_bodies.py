"""Lane B: the bodies the lab modals send must run the upstream workers.

CI-safe part: the fixture holds the request bodies of the Colossus, Halotools and PyIGM modals
(`DEFAULT_COLOSSUS_PARAMS`, `defaultHalotoolsRequest`, `defaultPyigmRequest`); a test keeps the fixture in
step with the TypeScript sources, so the integration part below cannot drift from what the GUI sends.

Integration part (skipped unless CGS_TEST_ENVS_ROOT points at a managed-env root, run on Slurm):
runs each worker as the server does, with the env python, and requires a real upstream result.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import pytest

import sys as _sys

REPO = Path(__file__).resolve().parents[2]
_sys.path.insert(0, str(Path(__file__).parent))
BODIES = json.loads((Path(__file__).parent / "fixtures" / "lane_b_modal_bodies.json").read_text())


def _ts_literal_fields(src: str, anchor: str) -> dict[str, object]:
    block = src.split(anchor, 1)[1].split("};", 1)[0] if anchor else src.split("};", 1)[0]
    out: dict[str, object] = {}
    for key, val in re.findall(r"^\s*(\w+):\s*([^,\n]+),?\s*$", block, flags=re.M):
        val = val.strip()
        if val in ("true", "false"):
            out[key] = val == "true"
        elif re.fullmatch(r"-?\d+(\.\d+)?", val):
            out[key] = float(val)
        elif re.fullmatch(r"'[^']*'", val):
            out[key] = val[1:-1]
    return out


def _modal(name: str) -> str:
    return (REPO / "ui" / "src" / "components" / f"{name}ToolkitModal.ts").read_text()


def _assert_subset_equal(fixture: dict, ts: dict) -> None:
    for k, v in ts.items():
        if k in fixture:
            assert fixture[k] == pytest.approx(v) if isinstance(v, float) else fixture[k] == v, k


def test_fixture_matches_colossus_modal_defaults() -> None:
    ts = _ts_literal_fields(_modal("Colossus"), "export const DEFAULT_COLOSSUS_PARAMS: ColossusToolkitParams = {")
    assert set(ts) == set(BODIES["colossus"])
    _assert_subset_equal(BODIES["colossus"], ts)


def test_fixture_matches_pyigm_modal_defaults() -> None:
    ts = _ts_literal_fields(_modal("Pyigm"), "export function defaultPyigmRequest(): PyigmToolkitRequest {\n  return {")
    assert set(ts) == set(BODIES["pyigm"])
    _assert_subset_equal(BODIES["pyigm"], ts)


def test_fixture_matches_halotools_modal_defaults() -> None:
    src = _modal("Halotools")
    ts = _ts_literal_fields(src, "export function defaultHalotoolsRequest(presetId: HodSurveyPresetId = 'sdss_mr21'): HalotoolsRequestPayload {\n  const p = HOD_PRESETS.find((item) => item.id === presetId) ?? HOD_PRESETS[0];\n  return {")
    first = src.split("    id: 'sdss_mr21',", 1)[1].split("\n  },", 1)[0]  # first preset: p.* values
    preset = _ts_literal_fields(first + "\n};", "")
    for k, v in BODIES["halotools"].items():
        if k in ts:
            assert ts[k] == v or k == "preset", k
        else:
            assert preset.get(k) == v or k == "preset", k


def _env_python(group: str) -> Path | None:
    root = os.environ.get("CGS_TEST_ENVS_ROOT")
    if not root:
        return None
    group_dir = Path(root) / "envs" / group
    current = group_dir / "current"  # file naming the active <hash>/ directory
    if not current.is_file():
        return None
    py = group_dir / current.read_text().strip() / "venv" / "bin" / "python"
    return py if py.exists() else None


def _run_worker(py: Path, script: str, args: list[str], body: dict) -> dict:
    proc = subprocess.run(
        [str(py), str(REPO / "scripts" / script), *args],
        input=json.dumps(body), capture_output=True, text=True, timeout=900, env={**os.environ, "PYTHONNOUSERSITE": "1"},
    )
    assert proc.stdout.strip(), proc.stderr[-2000:]
    return json.loads(proc.stdout.strip().splitlines()[-1])


@pytest.mark.parametrize(
    ("toolkit", "group"),
    [("colossus", "cgm"), ("pyigm", "cgm"), ("halotools", "dyn")],
)
def test_modal_body_runs_real_upstream_in_managed_env(toolkit: str, group: str) -> None:
    py = _env_python(group)
    if py is None:
        pytest.skip("set CGS_TEST_ENVS_ROOT to a managed-env root with the group installed")
    res = _run_worker(py, "upstream_cosmo_igm_worker.py", ["--toolkit", toolkit], BODIES[toolkit])
    assert res["ok"] is True, res
    assert res["engine_mode"] == "upstream"


def test_prospector_modal_body_builds_upstream_model_in_managed_env() -> None:
    py = _env_python("sed")
    if py is None:
        pytest.skip("set CGS_TEST_ENVS_ROOT to a managed-env root with the sed group installed")
    res = _run_worker(py, "upstream_bagpipes_prospector_worker.py", ["--toolkit", "prospector"], BODIES["prospector"])
    assert res["ok"] is True, res
    assert res["engine_mode"] == "upstream"


@pytest.mark.parametrize("sampler", ["emcee", "dynesty"])
def test_emcee_dynesty_server_body_runs_real_upstream_in_managed_env(sampler: str) -> None:
    py = _env_python("cgm")
    if py is None:
        pytest.skip("set CGS_TEST_ENVS_ROOT to a managed-env root with the cgm group installed")
    from test_upstream_emcee_dynesty_worker import CASES, _body  # type: ignore[import-not-found]

    body = _body("schechter_lf", sampler)
    assert set(CASES["schechter_lf"]) >= {"x", "y_obs", "y_err", "prior", "truth"}
    res = _run_worker(py, "upstream_emcee_dynesty_worker.py", [], body)
    assert res["ok"] is True, res
    assert res["engine_mode"] == "upstream"
    assert res["sampler_used"] == sampler
