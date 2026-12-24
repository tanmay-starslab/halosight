#!/usr/bin/env python3
"""Real upstream emcee / dynesty worker for HaloSight (`POST /api/toolkits/emcee-dynesty/run`).

Reads the model name, data points `(x, y, y_err)`, and initial parameter guesses
from stdin, runs real upstream `emcee.EnsembleSampler` and/or
`dynesty.NestedSampler`, and emits JSON posterior summaries with honest
provenance (`engine_mode: "upstream"` or `"analytical_preview"`).
"""

from __future__ import annotations

import contextlib
import io
import json
import math
import os
import re
import sys
from typing import Any

_MAX_STDIN_CHARS = 16 * 1024 * 1024
_MAX_DATA_POINTS = 50_000
_MAX_SEED = 2**63 - 1
_SECRET_ENV_KEY_RE = re.compile(
    r"(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL|AUTH|COOKIE|SESSION_KEY)",
    re.IGNORECASE,
)
_SECRET_VALUE_RE = re.compile(
    r"(?i)\b(?:bearer|basic)\s+[^\s,;]+"
    r"|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{12,}\b"
    r"|\bgithub_pat_[A-Za-z0-9_]{16,}\b"
    r"|\bsk-[A-Za-z0-9_-]{16,}\b"
    r"|\bAKIA[0-9A-Z]{16}\b"
)
_SECRET_KV_RE = re.compile(
    r"(?i)\b(token|secret|password|passwd|api_key|access_key)(\s*[=:]\s*)[^\s&;\"']+"
)


def _redact_secrets(text: str) -> str:
    """Strip secret-like tokens and sensitive environment variable values from diagnostics."""
    out = _SECRET_VALUE_RE.sub("[REDACTED]", str(text))
    out = _SECRET_KV_RE.sub(r"\1\2[REDACTED]", out)
    for key, val in os.environ.items():
        if val and len(val) >= 8 and _SECRET_ENV_KEY_RE.search(key):
            out = out.replace(val, "[REDACTED]")
    return out


def _assert_finite_json(obj: Any) -> None:
    """Iteratively reject non-finite floats (including overflowed literals like 1e500)."""
    stack: list[Any] = [obj]
    while stack:
        cur = stack.pop()
        if isinstance(cur, bool):
            continue
        if isinstance(cur, float):
            if not math.isfinite(cur):
                raise ValueError("Non-finite JSON number not allowed")
        elif isinstance(cur, dict):
            stack.extend(cur.values())
        elif isinstance(cur, list):
            stack.extend(cur)


def _round_finite(val: float, ndigits: int) -> float | None:
    return round(val, ndigits) if math.isfinite(val) else None


def _sanitize_version(raw: Any, fallback: str = "installed") -> str:
    ver = str(raw) if raw is not None else fallback
    ver = ver.strip()
    if not ver or len(ver) > 64 or "/" in ver or "\\" in ver:
        return fallback
    return ver


def _parse_finite_float(raw: Any, label: str) -> float:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError(f"{label} must be a finite number")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"{label} must be a finite number") from exc
    if not math.isfinite(val):
        raise ValueError(f"{label} must be finite")
    return val


def _parse_int_param(
    payload: dict[str, Any],
    key: str,
    default: int,
    *,
    lo: int,
    hi: int,
    clamp: bool = True,
) -> int:
    raw = payload[key] if key in payload else default
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError(f"Parameter '{key}' must be an integer")
    if isinstance(raw, float):
        if not math.isfinite(raw) or not raw.is_integer():
            raise ValueError(f"Parameter '{key}' must be a finite integer")
        try:
            val = int(raw)
        except (ValueError, OverflowError) as exc:
            raise ValueError(f"Parameter '{key}' must be a finite integer") from exc
    else:
        val = raw
    if clamp:
        return max(lo, min(val, hi))
    if val < lo or val > hi:
        raise ValueError(f"Parameter '{key}' must be in [{lo}, {hi}]")
    return val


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
        "error": _redact_secrets(message),
    }


def run_upstream_sampler(payload: dict[str, Any]) -> dict[str, Any]:
    """Run real upstream `emcee` and/or `dynesty` on the supplied dataset."""
    raw_sampler = payload["sampler"] if "sampler" in payload else "emcee"
    if not isinstance(raw_sampler, str):
        return _err("Parameter 'sampler' must be a string")
    sampler_choice = raw_sampler.strip().lower()
    if sampler_choice not in _VALID_SAMPLERS:
        return _err(f"Unsupported sampler '{sampler_choice}'; expected one of: {', '.join(_VALID_SAMPLERS)}")
    raw_model = payload["model"] if "model" in payload else "powerlaw_sed"
    if not isinstance(raw_model, str):
        return _err("Parameter 'model' must be a string")
    model = raw_model.strip().lower()
    if model not in _VALID_MODELS:
        return _err(f"Unsupported model '{model}'; expected one of: {', '.join(_VALID_MODELS)}")
    data = payload.get("data")
    params = payload.get("parameters")
    if not isinstance(data, list) or not isinstance(params, list) or len(data) < 3 or not params:
        return _err("Insufficient data points or parameter definitions for upstream sampling.")
    if len(data) > _MAX_DATA_POINTS:
        return _err(f"Dataset exceeds maximum supported length ({_MAX_DATA_POINTS} points).")

    expected_dim = _N_PARAMS
    used_params = params[:expected_dim]
    if len(used_params) < expected_dim:
        return _err(f"Model '{model}' requires {expected_dim} parameters, got {len(used_params)}.")

    try:
        seed = _parse_int_param(payload, "seed", 42, lo=0, hi=_MAX_SEED, clamp=False)
        nlive = _parse_int_param(payload, "n_live", 64, lo=24, hi=160, clamp=True)
        nwalkers = _parse_int_param(payload, "n_walkers", 16, lo=2 * expected_dim + 4, hi=64, clamp=True)
        nsteps = _parse_int_param(payload, "n_steps", 120, lo=40, hi=1200, clamp=True)
        # Same ranges as run_emcee_dynesty_toolkit, so a slider means the same thing in both engines.
        burn_in_frac = min(0.6, max(0.1, _parse_finite_float(payload.get("burn_in_frac", 1.0 / 3.0), "burn_in_frac")))
        stretch_a = min(4.0, max(1.2, _parse_finite_float(payload.get("stretch_a", 2.0), "stretch_a")))
    except (TypeError, ValueError, OverflowError) as exc:
        return _err(f"Invalid sampler payload: {exc}")

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import numpy as np  # type: ignore
    except Exception as exc:
        return _err(f"Upstream numpy not available: {exc}")

    try:
        x_vals, y_vals, ye_vals = [], [], []
        for idx, pt in enumerate(data):
            if not isinstance(pt, dict):
                raise ValueError(f"data[{idx}] must be a JSON object")
            if "x" not in pt or ("y" not in pt and "y_obs" not in pt):
                raise ValueError(f"data[{idx}] must contain 'x' and 'y' (or 'y_obs')")
            x_vals.append(_parse_finite_float(pt["x"], f"data[{idx}].x"))
            y_key = "y" if "y" in pt else "y_obs"
            y_vals.append(_parse_finite_float(pt[y_key], f"data[{idx}].{y_key}"))  # the server sends y_obs
            ye_val = _parse_finite_float(pt["y_err"], f"data[{idx}].y_err") if "y_err" in pt else 0.1
            if ye_val < 0.0:
                raise ValueError(f"data[{idx}].y_err must be non-negative")
            ye_vals.append(ye_val)
        x = np.asarray(x_vals, dtype=np.float64)
        y = np.asarray(y_vals, dtype=np.float64)
        y_err_raw = np.asarray(ye_vals, dtype=np.float64)
        if not (np.all(np.isfinite(x)) and np.all(np.isfinite(y)) and np.all(np.isfinite(y_err_raw))):
            raise ValueError("Data arrays 'x', 'y', and 'y_err' must contain only finite numbers")
        y_err = np.maximum(y_err_raw, 1e-6)

        param_names: list[str] = []
        center_vals: list[float] = []
        scale_vals: list[float] = []
        for idx, p in enumerate(used_params):
            if not isinstance(p, dict):
                raise ValueError(f"parameters[{idx}] must be a JSON object")
            raw_name = p["name"] if "name" in p else f"p{idx}"
            if not isinstance(raw_name, str):
                raise ValueError(f"parameters[{idx}].name must be a string")
            param_names.append(raw_name)
            c_raw = p["mcmc_median"] if "mcmc_median" in p else p.get("median", 1.0)
            center_vals.append(_parse_finite_float(c_raw, f"parameters[{idx}].median"))
            ep_raw = p["mcmc_err_plus"] if "mcmc_err_plus" in p else p.get("err_plus", 0.1)
            em_raw = p["mcmc_err_minus"] if "mcmc_err_minus" in p else p.get("err_minus", 0.1)
            ep_val = _parse_finite_float(ep_raw, f"parameters[{idx}].err_plus")
            em_val = _parse_finite_float(em_raw, f"parameters[{idx}].err_minus")
            scale_vals.append(max(abs(ep_val), abs(em_val), 0.05))
        centers = np.asarray(center_vals, dtype=np.float64)
        scales_raw = np.asarray(scale_vals, dtype=np.float64)
        if not (np.all(np.isfinite(centers)) and np.all(np.isfinite(scales_raw))):
            raise ValueError("Parameter initial centers and scales must be finite")
        scales = np.maximum(scales_raw, 1e-3)
        # Uniform prior box exactly as in the preview (prior_min/prior_max); +-5 sigma around the guess if absent.
        lo = np.asarray(
            [
                _parse_finite_float(p["prior_min"], f"parameters[{idx}].prior_min")
                if "prior_min" in p
                else c - 5.0 * sc
                for idx, (p, c, sc) in enumerate(zip(used_params, centers, scales))
            ],
            dtype=np.float64,
        )
        hi = np.asarray(
            [
                _parse_finite_float(p["prior_max"], f"parameters[{idx}].prior_max")
                if "prior_max" in p
                else c + 5.0 * sc
                for idx, (p, c, sc) in enumerate(zip(used_params, centers, scales))
            ],
            dtype=np.float64,
        )
        if not (np.all(np.isfinite(lo)) and np.all(np.isfinite(hi))) or np.any(hi <= lo):
            raise ValueError("Parameter priors must be finite with prior_max > prior_min")
    except (TypeError, ValueError, KeyError, OverflowError) as exc:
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

    # Try dynesty if explicitly requested; otherwise run emcee
    if sampler_choice == "dynesty":
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                import dynesty  # type: ignore

                def prior_transform(u: Any) -> Any:
                    return lo + u * (hi - lo)

                def log_like(theta: Any) -> float:
                    pred = _eval_model(model, x, theta)
                    chi2 = float(np.sum(((y - pred) / y_err) ** 2))
                    if not math.isfinite(chi2):
                        return -np.inf
                    return -0.5 * chi2

                dsampler = dynesty.NestedSampler(
                    log_like,
                    prior_transform,
                    expected_dim,
                    nlive=nlive,
                    rstate=rng,
                )
                dsampler.run_nested(dlogz=0.5, maxiter=400, print_progress=False)
            res = dsampler.results
            samples = np.asarray(res.samples, dtype=np.float64)
            if samples.ndim != 2 or samples.shape[0] == 0 or samples.shape[1] < expected_dim:
                raise ValueError("dynesty returned empty or malformed posterior samples")
            logz_last = float(res.logz[-1])
            logzerr_last = float(res.logzerr[-1])
            weights = np.exp(np.asarray(res.logwt, dtype=np.float64) - logz_last)
            weights = np.where(np.isfinite(weights) & (weights > 0.0), weights, 0.0)
            w_sum = float(np.sum(weights))
            if not math.isfinite(w_sum) or w_sum <= 0.0:
                raise ValueError("dynesty returned degenerate posterior weights")
            weights = weights / w_sum
            idx_draw = rng.choice(len(samples), size=min(1000, len(samples)), p=weights)
            drawn = samples[idx_draw]
            ver = _sanitize_version(getattr(dynesty, "__version__", "installed"))
            post = []
            for j, name in enumerate(param_names):
                q16, q50, q84 = np.percentile(drawn[:, j], [16, 50, 84])
                post.append(
                    {
                        "name": name,
                        "median": _round_finite(float(q50), 6),
                        "err_minus": _round_finite(float(q50 - q16), 6),
                        "err_plus": _round_finite(float(q84 - q50), 6),
                    }
                )
            return {
                "ok": True,
                "toolkit": "emcee-dynesty",
                "engine_mode": "upstream",
                "engine_used": f"upstream_dynesty ({ver})",
                "sampler_used": "dynesty",
                "version": ver,
                "log_evidence": _round_finite(logz_last, 4),
                "log_evidence_err": _round_finite(logzerr_last, 4),
                "parameters": post,
                "provenance_note": f"Executed upstream dynesty {ver} NestedSampler ({nlive} live points).",
            }
        except ImportError as exc:
            return _err(f"Upstream dynesty package is not installed: {exc}")
        except Exception as exc:
            return _err(f"Upstream dynesty failed: {exc}")

    # Default upstream path: emcee EnsembleSampler
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import emcee  # type: ignore

            eps = np.minimum(1e-5, 0.01 * (hi - lo))
            p0 = centers + 0.1 * scales * rng.standard_normal((nwalkers, expected_dim))
            p0 = np.clip(p0, lo + eps, hi - eps)

            sampler = emcee.EnsembleSampler(
                nwalkers, expected_dim, log_prob, moves=emcee.moves.StretchMove(a=stretch_a)
            )
            # emcee draws from its own RandomState, so without this the same seed gave another posterior.
            # RandomState takes 32-bit words; a larger seed is passed as two.
            words = seed if seed < 2**32 else [seed % 2**32, seed // 2**32]
            sampler.random_state = np.random.RandomState(words).get_state()
            sampler.run_mcmc(p0, nsteps, progress=False)
        burn = round(nsteps * burn_in_frac)
        chain = np.asarray(sampler.get_chain(discard=burn, flat=True), dtype=np.float64)
        if chain.ndim != 2 or chain.shape[0] == 0 or chain.shape[1] < expected_dim:
            raise ValueError("emcee returned empty or malformed chain")
        acc = float(np.mean(sampler.acceptance_fraction))
        ver = _sanitize_version(getattr(emcee, "__version__", "installed"))

        post = []
        for j, name in enumerate(param_names):
            q16, q50, q84 = np.percentile(chain[:, j], [16, 50, 84])
            post.append(
                {
                    "name": name,
                    "median": _round_finite(float(q50), 6),
                    "err_minus": _round_finite(float(q50 - q16), 6),
                    "err_plus": _round_finite(float(q84 - q50), 6),
                }
            )
        acc_note = f"{acc:.2f}" if math.isfinite(acc) else "n/a"
        return {
            "ok": True,
            "toolkit": "emcee-dynesty",
            "engine_mode": "upstream",
            "engine_used": f"upstream_emcee ({ver})",
            "sampler_used": "emcee",
            "version": ver,
            "acceptance_fraction": _round_finite(acc, 4),
            "n_samples": int(chain.shape[0]),
            "parameters": post,
            "provenance_note": (
                f"Executed upstream emcee {ver} EnsembleSampler "
                f"({nwalkers} walkers x {nsteps} steps, acc={acc_note})."
            ),
        }
    except ImportError as exc:
        return _err(f"Upstream emcee package is not installed: {exc}")
    except Exception as exc:
        return _err(f"Upstream emcee failed: {exc}")


def main() -> int:
    try:
        raw = sys.stdin.read(_MAX_STDIN_CHARS + 1)
        if len(raw) > _MAX_STDIN_CHARS:
            raise ValueError(f"Input payload exceeds {_MAX_STDIN_CHARS} character limit")
        raw_stripped = raw.strip()
        payload = json.loads(raw_stripped, parse_constant=_reject_non_finite) if raw_stripped else {}
        _assert_finite_json(payload)
    except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError, OSError) as exc:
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
