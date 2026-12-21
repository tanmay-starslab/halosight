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


# Constants and forward models mirror crates/cgs-core/src/emcee_dynesty_toolkit.rs (evaluate_forward_model),
# so upstream emcee/dynesty sample the same likelihood as the built-in preview. All models have 3 parameters.
_LOG10_04_LN10 = -0.03572431997257432
_G_KPC_KMS2_MSUN = 4.30091727003628e-6
_RHO_CRIT_MSUN_KPC3 = 277.536627 * 0.6736**2
_HC_OVER_K_UM_K = 14387.76877
_N_PARAMS = 3


def _nfw_f(c: Any, np: Any) -> Any:
    return np.log1p(c) - c / (1.0 + c)


def _eval_model(model: str, x: Any, theta: Any) -> Any:
    import numpy as np  # type: ignore

    if model == "exoplanet_rv":
        k_amp, period, phase = theta[0], max(theta[1], 0.2), theta[2]
        return k_amp * np.sin(2.0 * math.pi * x / period + phase)
    if model == "galaxy_rotation":
        r_kpc = np.maximum(x, 0.2)
        m200 = 10.0 ** theta[0]
        c200 = max(theta[1], 1.0)
        v_disk = max(theta[2], 0.0)
        r200 = (3.0 * m200 / (4.0 * math.pi * 200.0 * _RHO_CRIT_MSUN_KPC3)) ** (1.0 / 3.0)
        cu = c200 * np.maximum(r_kpc / max(r200, 1.0), 1e-4)
        v_nfw_sq = (_G_KPC_KMS2_MSUN * m200 / r_kpc) * _nfw_f(cu, np) / max(float(_nfw_f(c200, np)), 1e-9)
        y = r_kpc / 3.2
        s_ = np.sqrt(1.0 + 0.55 * y * y)
        disk_shape = (y / (s_ * np.sqrt(s_))) * 1.48
        return np.sqrt(np.maximum(v_nfw_sq, 0.0) + (v_disk * disk_shape) ** 2)
    if model == "schechter_lf":
        dm = 0.4 * (theta[1] - x)
        l_ratio = 10.0 ** np.clip(dm, -6.0, 2.5)
        return _LOG10_04_LN10 + theta[0] + dm * (theta[2] + 1.0) - l_ratio / math.log(10.0)
    # powerlaw_sed: x = log10(lambda / um), y = log10(flux)
    lam_um = 10.0 ** x
    pl = 1.2 * lam_um ** theta[0]
    exponent = np.clip(_HC_OVER_K_UM_K / (lam_um * max(theta[1], 5.0)), 1e-3, 180.0)
    bb = (100.0 / lam_um) ** 4.8 / np.maximum(np.expm1(exponent), 1e-30)
    return np.log10(np.maximum(pl + 10.0 ** theta[2] * 0.85 * bb, 1e-12))


_VALID_MODELS = ("exoplanet_rv", "galaxy_rotation", "schechter_lf", "powerlaw_sed")
_VALID_SAMPLERS = ("emcee", "dynesty")


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _sanitize_json(obj: Any) -> Any:
    """Recursively replace non-finite floats so strict JSON serialization always succeeds."""
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


def _err(message: str) -> dict[str, Any]:
    return {
        "ok": False,
        "toolkit": "emcee-dynesty",
        "engine_mode": "analytical_preview",
        "error": message,
    }


def run_upstream_sampler(payload: dict[str, Any]) -> dict[str, Any]:
    """Run real upstream `emcee` and/or `dynesty` on the supplied dataset."""
    sampler_choice = str(payload.get("sampler", "emcee")).strip().lower()
    if sampler_choice not in _VALID_SAMPLERS:
        return _err(f"Unsupported sampler '{sampler_choice}'; expected one of: {', '.join(_VALID_SAMPLERS)}")
    model = str(payload.get("model", "powerlaw_sed")).strip().lower()
    if model not in _VALID_MODELS:
        return _err(f"Unsupported model '{model}'; expected one of: {', '.join(_VALID_MODELS)}")
    data = payload.get("data")
    params = payload.get("parameters")
    if not isinstance(data, list) or not isinstance(params, list) or len(data) < 3 or not params:
        return _err("Insufficient data points or parameter definitions for upstream sampling.")

    import numpy as np  # type: ignore

    expected_dim = _N_PARAMS
    used_params = params[:expected_dim]
    if len(used_params) < expected_dim:
        return _err(f"Model '{model}' requires {expected_dim} parameters, got {len(used_params)}.")

    try:
        x_vals, y_vals, ye_vals = [], [], []
        for idx, pt in enumerate(data):
            if not isinstance(pt, dict):
                raise ValueError(f"data[{idx}] must be a JSON object")
            if "x" not in pt or ("y" not in pt and "y_obs" not in pt):
                raise ValueError(f"data[{idx}] must contain 'x' and 'y' (or 'y_obs')")
            x_vals.append(float(pt["x"]))
            y_vals.append(float(pt["y"] if "y" in pt else pt["y_obs"]))  # the server sends y_obs
            ye_vals.append(float(pt.get("y_err", 0.1)))
        x = np.asarray(x_vals, dtype=np.float64)
        y = np.asarray(y_vals, dtype=np.float64)
        y_err_raw = np.asarray(ye_vals, dtype=np.float64)
        if not (np.all(np.isfinite(x)) and np.all(np.isfinite(y)) and np.all(np.isfinite(y_err_raw))):
            raise ValueError("Data arrays 'x', 'y', and 'y_err' must contain only finite numbers")
        y_err = np.maximum(y_err_raw, 1e-6)

        for idx, p in enumerate(used_params):
            if not isinstance(p, dict):
                raise ValueError(f"parameters[{idx}] must be a JSON object")
        centers = np.asarray(
            [float(p.get("mcmc_median", p.get("median", 1.0))) for p in used_params],
            dtype=np.float64,
        )
        scales_raw = np.asarray(
            [
                max(
                    abs(float(p.get("mcmc_err_plus", p.get("err_plus", 0.1)))),
                    abs(float(p.get("mcmc_err_minus", p.get("err_minus", 0.1)))),
                    0.05,
                )
                for p in used_params
            ],
            dtype=np.float64,
        )
        if not (np.all(np.isfinite(centers)) and np.all(np.isfinite(scales_raw))):
            raise ValueError("Parameter initial centers and scales must be finite")
        scales = np.maximum(scales_raw, 1e-3)
        # Uniform prior box exactly as in the preview (prior_min/prior_max); +-5 sigma around the guess if absent.
        lo = np.asarray(
            [
                float(p["prior_min"]) if "prior_min" in p else c - 5.0 * sc
                for p, c, sc in zip(used_params, centers, scales)
            ],
            dtype=np.float64,
        )
        hi = np.asarray(
            [
                float(p["prior_max"]) if "prior_max" in p else c + 5.0 * sc
                for p, c, sc in zip(used_params, centers, scales)
            ],
            dtype=np.float64,
        )
        if not (np.all(np.isfinite(lo)) and np.all(np.isfinite(hi))) or np.any(hi <= lo):
            raise ValueError("Parameter priors must be finite with prior_max > prior_min")
        seed = int(payload.get("seed", 42))
    except (TypeError, ValueError, KeyError) as exc:
        return _err(f"Invalid sampler payload: {exc}")

    def log_prob(theta: Any) -> float:
        if np.any(theta < lo) or np.any(theta > hi):
            return -np.inf
        pred = _eval_model(model, x, theta)
        chi2 = float(np.sum(((y - pred) / y_err) ** 2))
        if not math.isfinite(chi2):
            return -np.inf
        return -0.5 * chi2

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
    try:
        raw = sys.stdin.read().strip()
        payload = json.loads(raw, parse_constant=_reject_non_finite) if raw else {}
    except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError) as exc:
        print(json.dumps(_sanitize_json(_err(f"Invalid JSON payload: {exc}")), allow_nan=False))
        return 0
    if not isinstance(payload, dict):
        print(json.dumps(_sanitize_json(_err("Upstream request body must be a JSON object")), allow_nan=False))
        return 0
    try:
        out = run_upstream_sampler(payload)
    except Exception as exc:
        out = _err(f"Upstream emcee-dynesty worker failed: {exc}")
    print(json.dumps(_sanitize_json(out), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
