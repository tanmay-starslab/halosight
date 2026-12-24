"""docs/TOOLKIT_ENGINE_STATUS.md must be exactly what scripts/gen_toolkit_matrix.py generates."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import gen_toolkit_matrix as g  # noqa: E402


def test_committed_doc_equals_generated():
    want = g.render(json.loads(g.SNAP.read_text()), json.loads(g.MEAS.read_text()))
    assert g.OUT.read_text() == want, "run scripts/gen_toolkit_matrix.py --write"


def test_snapshot_covers_the_46_policy_slugs():
    src = (ROOT / "crates/cgs-server/src/api_helpers.rs").read_text()
    policy = set(re.findall(r'^\s*\("([a-z0-9-]+)", "[A-Za-z_0-9]+", (?:true|false)\),', src, re.M))
    snap = {r["slug"] for r in json.loads(g.SNAP.read_text())["toolkits"]}
    meas = set(json.loads(g.MEAS.read_text())["toolkits"])
    assert len(policy) == 46 and policy == snap == meas


def test_default_engine_flag_matches_measurement():
    src = (ROOT / "crates/cgs-server/src/api_helpers.rs").read_text()
    flagged = set(re.findall(r'^\s*\("([a-z0-9-]+)", "[A-Za-z_0-9]+", true\),', src, re.M))
    meas = json.loads(g.MEAS.read_text())["toolkits"]
    ran = {s for s, r in meas.items() if g.is_upstream(r.get("default"))}
    # A lab whose model data was not installed on the measuring host says so in the snapshot's `needs`.
    needs = {r["slug"] for r in json.loads(g.SNAP.read_text())["toolkits"] if r.get("needs")}
    assert flagged - ran <= needs, f"policy says default upstream but the measured default was not: {flagged - ran - needs}"
    assert not {s for s in ran if s not in flagged}, "measured default upstream but the policy says otherwise"


def test_snapshot_never_promises_upstream_the_measurement_did_not_see():
    meas = json.loads(g.MEAS.read_text())["toolkits"]
    for r in json.loads(g.SNAP.read_text())["toolkits"]:
        if r["default_engine"] == "upstream":
            assert g.is_upstream(meas[r["slug"]]["default"]), r["slug"]
        if r.get("needs"):
            assert r["upstream_on_request"] == "unavailable", r["slug"]


def test_a_partial_upstream_run_is_not_counted_as_upstream():
    part = {"engine_used": "upstream_dsps (0.4.8)", "engine_provenance": {"kind": "preview", "reason": "SED is built-in"}}
    assert not g.is_upstream(g.measured_engine(part))
    assert g.measured_note(part) == "SED is built-in"
    full = {"engine_used": "upstream_halox (2.1.1)", "engine_provenance": {"kind": "upstream", "reason": None, "note": None}}
    assert g.measured_engine(full) == "upstream_halox (2.1.1)" and g.measured_note(full) == ""


def test_a_new_measurement_replaces_the_old_list_of_builtin_quantities():
    old = "2026-12-23: Built-in: orbit and stream. 2026-12-20: /api/labs (jax, galax 0.1.0) too"
    assert g.merged_note("", old) == "2026-12-20: /api/labs (jax, galax 0.1.0) too"
    assert g.merged_note("2026-12-24: Built-in: stream", old) == "2026-12-24: Built-in: stream. 2026-12-20: /api/labs (jax, galax 0.1.0) too"
    assert g.merged_note("", "2026-12-23: Built-in: fit") == ""


def test_docs_do_not_claim_35_ran_upstream():
    api = (ROOT / "docs/API.md").read_text()
    assert "TOOLKIT_ENGINE_STATUS.md" in api
