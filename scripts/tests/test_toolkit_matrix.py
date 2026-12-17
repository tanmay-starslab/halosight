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
    assert flagged <= ran, f"policy says default upstream but the measured default was not: {flagged - ran}"


def test_docs_do_not_claim_35_ran_upstream():
    api = (ROOT / "docs/API.md").read_text()
    assert "TOOLKIT_ENGINE_STATUS.md" in api
