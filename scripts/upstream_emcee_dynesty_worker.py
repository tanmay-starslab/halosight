#!/usr/bin/env python3
"""Real upstream emcee / dynesty worker for HaloSight (`POST /api/toolkits/emcee-dynesty/run`).

Reads the model name, data points `(x, y, y_err)`, and initial parameter guesses
from stdin, runs real upstream `emcee.EnsembleSampler` and/or
`dynesty.NestedSampler`, and emits JSON posterior summaries with honest
provenance (`engine_mode: "upstream"` or `"analytical_preview"`).
"""

from __future__ import annotations

import json
import math
import sys
from typing import Any


def _eval_model(model: str, x: Any, theta: Any) -> Any:
    import numpy as np  # type: ignore

    if model == "exoplanet_rv":
        # K * sin(2*pi*x / P + phi) + gamma
        k_amp, period, phase, gamma = theta[0], theta[1], theta[2], theta[3]
        return k_amp * np.sin(2.0 * math.pi * x / np.maximum(period, 1e-3) + phase) + gamma
    if model == "galaxy_rotation":
        # v_max * sqrt(1 - exp(-x / r_s)) + v_off
        v_max, r_s, v_off = theta[0], theta[1], theta[2]
        return v_max * np.sqrt(np.maximum(1.0 - np.exp(-x / np.maximum(r_s, 1e-3)), 0.0)) + v_off
    if model == "schechter_lf":
        # log10(phi*) + (alpha + 1)*(x - m_star) - (10^(x - m_star))/ln(10)
        log_phi, m_star, alpha = theta[0], theta[1], theta[2]
        dx = np.clip(x - m_star, -10.0, 2.0)
        return log_phi + (alpha + 1.0) * dx - np.power(10.0, dx) / math.log(10.0)
    # powerlaw_sed or generic linear/powerlaw: a * x + b
    a, b = theta[0], theta[1]
    return a * x + b


def run_upstream_sampler(payload: dict[str, Any]) -> dict[str, Any]:
    """Run real upstream `emcee` and/or `dynesty` on the supplied dataset."""
    import numpy as np  # type: ignore

    sampler_choice = str(payload.get("sampler", "emcee")).strip().lower()
    model = str(payload.get("model", "powerlaw_sed")).strip().lower()
    data = payload.get("data") or []
    params = payload.get("parameters") or []

    if len(data) < 3 or not params:
        return {
            "ok": False,
            "toolkit": "emcee-dynesty",
            "engine_mode": "analytical_preview",
            "error": "Insufficient data points or parameter definitions for upstream sampling.",
        }

    x = np.asarray([float(pt["x"]) for pt in data], dtype=np.float64)
    y = np.asarray([float(pt["y"]) for pt in data], dtype=np.float64)
    y_err = np.maximum(
        np.asarray([float(pt.get("y_err", 0.1)) for pt in data], dtype=np.float64),
        1e-6,
    )

    # Match parameter vector dimension to the model
    expected_dim = {
        "exoplanet_rv": 4,
        "galaxy_rotation": 3,
        "schechter_lf": 3,
        "powerlaw_sed": 2,
    }.get(model, 2)
    used_params = params[:expected_dim]
    if len(used_params) < expected_dim:
        return {
            "ok": False,
            "toolkit": "emcee-dynesty",
            "engine_mode": "analytical_preview",
            "error": f"Model '{model}' requires {expected_dim} parameters, got {len(used_params)}.",
        }

    centers = np.asarray(
        [float(p.get("mcmc_median", p.get("median", 1.0))) for p in used_params],
        dtype=np.float64,
    )
    scales = np.maximum(
        np.asarray(
            [
                max(
                    abs(float(p.get("mcmc_err_plus", p.get("err_plus", 0.1)))),
                    abs(float(p.get("mcmc_err_minus", p.get("err_minus", 0.1)))),
                    0.05,
                )
                for p in used_params
            ],
            dtype=np.float64,
        ),
        1e-3,
    )
    lo = centers - 5.0 * scales
    hi = centers + 5.0 * scales
    if model == "exoplanet_rv":
        lo[1] = max(lo[1], 0.05)
    elif model == "galaxy_rotation":
        lo[1] = max(lo[1], 0.05)

    def log_prob(theta: Any) -> float:
        if np.any(theta < lo) or np.any(theta > hi):
            return -np.inf
        pred = _eval_model(model, x, theta)
        chi2 = float(np.sum(((y - pred) / y_err) ** 2))
        if not math.isfinite(chi2):
            return -np.inf
        return -0.5 * chi2

    seed = int(payload.get("seed", 42))
    rng = np.random.default_rng(seed)

    # Try dynesty if explicitly requested; otherwise run emcee (with dynesty fallback)
    if sampler_choice == "dynesty":
        try:
            import dynesty  # type: ignore

            def prior_transform(u: Any) -> Any:
                return lo + u * (hi - lo)

            def log_like(theta: Any) -> float:
                pred = _eval_model(model, x, theta)
                return float(-0.5 * np.sum(((y - pred) / y_err) ** 2))

            nlive = max(32, min(int(payload.get("n_live", 64)), 128))
            dsampler = dynesty.NestedSampler(
                log_like,
                prior_transform,
                expected_dim,
                nlive=nlive,
                rstate=rng,
            )
            dsampler.run_nested(dlogz=0.5, maxiter=400, print_progress=False)
            res = dsampler.results
            weights = np.exp(res.logwt - res.logz[-1])
            weights = weights / np.sum(weights)
            samples = res.samples
            idx_draw = rng.choice(len(samples), size=min(1000, len(samples)), p=weights)
            drawn = samples[idx_draw]
            ver = str(getattr(dynesty, "__version__", "installed"))
            post = []
            for j, p in enumerate(used_params):
                q16, q50, q84 = np.percentile(drawn[:, j], [16, 50, 84])
                post.append(
                    {
                        "name": p.get("name", f"p{j}"),
                        "median": round(float(q50), 6),
                        "err_minus": round(float(q50 - q16), 6),
                        "err_plus": round(float(q84 - q50), 6),
                    }
                )
            return {
                "ok": True,
                "toolkit": "emcee-dynesty",
                "engine_mode": "upstream",
                "engine_used": f"upstream_dynesty ({ver})",
                "sampler_used": "dynesty",
                "version": ver,
                "log_evidence": round(float(res.logz[-1]), 4),
                "log_evidence_err": round(float(res.logzerr[-1]), 4),
                "parameters": post,
                "provenance_note": f"Executed upstream dynesty {ver} NestedSampler ({nlive} live points).",
            }
        except Exception as exc:
            return {
                "ok": False,
                "toolkit": "emcee-dynesty",
                "engine_mode": "analytical_preview",
                "error": f"Upstream dynesty failed: {exc}",
            }

    # Default upstream path: emcee EnsembleSampler
    try:
        import emcee  # type: ignore

        nwalkers = max(2 * expected_dim + 4, min(int(payload.get("n_walkers", 16)), 32))
        nsteps = max(40, min(int(payload.get("n_steps", 120)), 250))
        p0 = centers + 0.1 * scales * rng.standard_normal((nwalkers, expected_dim))
        p0 = np.clip(p0, lo + 1e-5, hi - 1e-5)

        sampler = emcee.EnsembleSampler(nwalkers, expected_dim, log_prob)
        sampler.run_mcmc(p0, nsteps, progress=False)
        burn = nsteps // 3
        chain = sampler.get_chain(discard=burn, flat=True)
        acc = float(np.mean(sampler.acceptance_fraction))
        ver = str(getattr(emcee, "__version__", "installed"))

        post = []
        for j, p in enumerate(used_params):
            q16, q50, q84 = np.percentile(chain[:, j], [16, 50, 84])
            post.append(
                {
                    "name": p.get("name", f"p{j}"),
                    "median": round(float(q50), 6),
                    "err_minus": round(float(q50 - q16), 6),
                    "err_plus": round(float(q84 - q50), 6),
                }
            )
        return {
            "ok": True,
            "toolkit": "emcee-dynesty",
            "engine_mode": "upstream",
            "engine_used": f"upstream_emcee ({ver})",
            "sampler_used": "emcee",
            "version": ver,
            "acceptance_fraction": round(acc, 4),
            "n_samples": int(chain.shape[0]),
            "parameters": post,
            "provenance_note": (
                f"Executed upstream emcee {ver} EnsembleSampler "
                f"({nwalkers} walkers x {nsteps} steps, acc={acc:.2f})."
            ),
        }
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "emcee-dynesty",
            "engine_mode": "analytical_preview",
            "error": f"Upstream emcee failed: {exc}",
        }


def main() -> int:
    raw = sys.stdin.read().strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError as exc:
        print(
            json.dumps(
                {
                    "ok": False,
                    "toolkit": "emcee-dynesty",
                    "engine_mode": "analytical_preview",
                    "error": f"Invalid JSON payload: {exc}",
                }
            )
        )
        return 0
    if not isinstance(payload, dict):
        payload = {}
    print(json.dumps(run_upstream_sampler(payload)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
