"""Request/contract tests for upstream_bagpipes_prospector_worker.run_upstream_prospector.

The fakes mirror the two behaviours of astro-prospector 1.4 that broke the managed-env run
("SpecModel failed: 0"): TemplateLibrary has no __contains__, so `"nebular" in TemplateLibrary`
falls back to __getitem__(0) and raises KeyError(0); SpecModel needs $SPS_HOME to be a string.
"""

from __future__ import annotations

import copy
import os
import sys
import types
from pathlib import Path
from typing import Any

import numpy as np
import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


def _install_fake_prospect(monkeypatch: pytest.MonkeyPatch) -> None:
    entries = {
        "continuity_sfh": {
            "zred": {"init": 0.1, "isfree": False},
            "logmass": {"init": 10.0, "isfree": True},
            "logzsol": {"init": -0.5, "isfree": True},
            "dust2": {"init": 0.6, "isfree": True},
            "logsfr_ratios": {"N": 2, "init": [0.0, 0.0], "isfree": True},
            "agebins": {"init": [[0.0, 8.0], [8.0, 9.0], [9.0, 10.0]], "isfree": False},
        },
        "nebular": {"gas_logu": {"init": -2.0, "isfree": False}, "gas_logz": {"init": 0.0, "isfree": False}},
    }

    class _Library:
        def __getitem__(self, k: Any) -> Any:
            return copy.deepcopy(entries[k])  # KeyError(0) for the implicit `in` iteration protocol

    class _SpecModel:
        def __init__(self, params: dict[str, Any]) -> None:
            os.path.join(os.getenv("SPS_HOME"), "data", "emlines_info.dat")  # TypeError when unset
            self.params = {k: v.get("init") for k, v in params.items()}
            self.free_params = [k for k, v in params.items() if v.get("isfree")]
            self.theta = np.zeros(len(self.free_params) + 1)

        def prior_product(self, theta: Any) -> float:
            return -1.0

    prospect = types.ModuleType("prospect")
    models = types.ModuleType("prospect.models")
    models.SpecModel = _SpecModel  # type: ignore[attr-defined]
    templates = types.ModuleType("prospect.models.templates")
    templates.TemplateLibrary = _Library()  # type: ignore[attr-defined]
    transforms = types.ModuleType("prospect.models.transforms")
    models.transforms = transforms  # type: ignore[attr-defined]
    models.templates = templates  # type: ignore[attr-defined]
    for name, mod in (
        ("prospect", prospect),
        ("prospect.models", models),
        ("prospect.models.templates", templates),
        ("prospect.models.transforms", transforms),
    ):
        monkeypatch.setitem(sys.modules, name, mod)


def test_prospector_builds_model_with_nebular_and_no_sps_home(monkeypatch: pytest.MonkeyPatch) -> None:
    _install_fake_prospect(monkeypatch)
    monkeypatch.delenv("SPS_HOME", raising=False)
    import upstream_bagpipes_prospector_worker as w

    # body the Prospector modal produces: nebular emission on, continuity SFH
    res = w.run_upstream_prospector(
        {"redshift": 0.7, "log_mass": 10.5, "logzsol": -0.2, "sfh_model": "continuity_nonparametric",
         "dust2": 0.4, "add_neb_emission": True}
    )

    assert res["ok"] is True, res
    assert res["engine_mode"] == "upstream"
    assert res["template"] == "continuity_sfh"
    assert res["fsps_sps_executed"] is False
    assert "FSPS data not installed" in res["fsps_note"]  # honest: no spectra without FSPS data
    monkeypatch.delenv("SPS_HOME", raising=False)


def test_modal_sfh_names_select_the_continuity_template() -> None:
    import re

    ts = (Path(__file__).resolve().parents[2] / "ui/src/components/ProspectorToolkitModal.ts").read_text()
    modal = re.search(r"type ProspectorSfhModel = ([^;]+);", ts).group(1)
    names = re.findall(r"'(\w+)'", modal)
    assert "continuity_leja19" in names
    import upstream_bagpipes_prospector_worker as w

    for n in names:
        assert (n in w.CONTINUITY_SFH_NAMES) == n.startswith("continuity"), n
