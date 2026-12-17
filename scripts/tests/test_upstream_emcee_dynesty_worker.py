"""The upstream emcee/dynesty worker must sample the same model the server sends it.

Fixture `emcee_dynesty_forward_models.json` is the preview response of POST /api/toolkits/emcee-dynesty/run for
the four presets (truth parameters, x, y_true). Before this fix the worker read `pt["y"]` (the server sends
`y_obs`) and used a different 4-parameter model, so every upstream request failed and the app silently
showed the built-in result.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))
import upstream_emcee_dynesty_worker as worker  # noqa: E402

CASES = json.loads((Path(__file__).parent / "fixtures" / "emcee_dynesty_forward_models.json").read_text())


@pytest.mark.parametrize("model", sorted(CASES))
def test_forward_model_matches_the_server_preview(model: str) -> None:
    c = CASES[model]
    pred = worker._eval_model(model, np.asarray(c["x"]), np.asarray(c["truth"]))
    assert np.allclose(pred, c["y_true"], rtol=1e-9, atol=1e-9)


def _body(model: str, sampler: str) -> dict:
    c = CASES[model]
    return {
        "sampler": sampler,
        "model": model,
        "n_walkers": 12,
        "n_steps": 60,
        "n_live": 40,
        "data": [{"x": x, "y_obs": yo, "y_err": e, "y_true": yt} for x, yo, e, yt in zip(c["x"], c["y_obs"], c["y_err"], c["y_true"])],
        "parameters": [
            {"name": f"p{i}", "truth": t, "prior_min": lo, "prior_max": hi, "mcmc_median": t, "mcmc_err_plus": 0.1, "mcmc_err_minus": 0.1}
            for i, (t, (lo, hi)) in enumerate(zip(c["truth"], c["prior"]))
        ],
    }


@pytest.mark.parametrize("model", sorted(CASES))
def test_emcee_accepts_the_server_body_and_recovers_the_truth(model: str) -> None:
    pytest.importorskip("emcee")
    res = worker.run_upstream_sampler(_body(model, "emcee"))
    assert res["ok"] is True, res
    assert res["engine_mode"] == "upstream"
    truth = CASES[model]["truth"]
    lo_hi = CASES[model]["prior"]
    for q, t, (lo, hi) in zip(res["parameters"], truth, lo_hi):
        assert abs(q["median"] - t) < 0.5 * (hi - lo)  # short chain: inside the prior and near the truth


def test_dynesty_accepts_the_server_body() -> None:
    pytest.importorskip("dynesty")
    res = worker.run_upstream_sampler(_body("exoplanet_rv", "dynesty"))
    assert res["ok"] is True, res
    assert res["sampler_used"] == "dynesty"
