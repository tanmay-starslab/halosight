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


def test_emcee_repeats_for_a_seed_and_follows_the_chain_controls() -> None:
    """The lab runs emcee by default, so its seed, burn-in and stretch controls must reach emcee."""
    pytest.importorskip("emcee")
    base = {**_body("exoplanet_rv", "emcee"), "n_steps": 400, "seed": 7, "burn_in_frac": 0.3, "stretch_a": 2.0}

    def med(**over: object) -> list[float]:
        return [p["median"] for p in worker.run_upstream_sampler({**base, **over})["parameters"]]

    assert med() == med()
    assert med() != med(seed=8)
    assert med() != med(stretch_a=3.0)
    # Seeds above 32 bits are accepted, repeat, and are not folded onto the small ones.
    assert med(seed=2**32 + 7) == med(seed=2**32 + 7) != med()
    assert worker.run_upstream_sampler(base)["n_samples"] == 12 * 280  # 400 steps kept, 30 percent burned
    assert worker.run_upstream_sampler({**base, "burn_in_frac": 0.6})["n_samples"] == 12 * 160
    assert worker.run_upstream_sampler({**base, "burn_in_frac": "x"})["ok"] is False


def test_emcee_values_of_the_default_radial_velocity_run() -> None:
    """Seeded chain with the lab's default controls (emcee 3.1.6, the managed cgm env)."""
    pytest.importorskip("emcee")
    body = {**_body("exoplanet_rv", "emcee"), "n_walkers": 24, "n_steps": 360, "seed": 42, "burn_in_frac": 0.3, "stretch_a": 2.0}
    res = worker.run_upstream_sampler(body)
    assert [p["median"] for p in res["parameters"]] == pytest.approx([55.1598, 4.27276, 1.28637], rel=0.02)
    assert res["acceptance_fraction"] == pytest.approx(0.652, abs=0.03)
