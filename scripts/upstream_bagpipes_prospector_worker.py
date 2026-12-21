#!/usr/bin/env python3
"""Real upstream BAGPIPES & Prospector worker for HaloSight.

Supports:
  - `POST /api/toolkits/bagpipes/run` (with `prefer_upstream=true`, `engine_mode="upstream"`,
    or backend mode `Upstream`) and `POST /api/toolkits/bagpipes/upstream`
  - `POST /api/toolkits/prospector/run` (with `prefer_upstream=true`, `engine_mode="upstream"`,
    or backend mode `Upstream`) and `POST /api/toolkits/prospector/upstream`

Reads a JSON payload from stdin, executes real upstream `bagpipes` (BC03 + Cloudy SPS via
`bagpipes.model_galaxy`) or `astro-prospector` (`prospect.models.SpecModel` +
`TemplateLibrary` + `transforms` + `sedpy` + optional FSPS `CSPSpecBasis`), and writes a
single JSON object to stdout with honest provenance (`engine_mode: "upstream"` or
`"analytical_preview"`).
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.metadata
import io
import json
import math
import numbers
import os
import re
import sys
import tempfile
from typing import Any

_MAX_STDIN_CHARS = 16 * 1024 * 1024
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
    """Reject non-finite floats (including overflowed literals like 1e500) in parsed JSON."""
    if isinstance(obj, bool):
        return
    if isinstance(obj, float):
        if not math.isfinite(obj):
            raise ValueError("Non-finite JSON number not allowed")
        return
    if isinstance(obj, dict):
        for v in obj.values():
            _assert_finite_json(v)
    elif isinstance(obj, list):
        for item in obj:
            _assert_finite_json(item)

# Standard broadband filter grid (band_id, lambda_eff_um, fwhm_um, sedpy_name)
_STANDARD_FILTERS: tuple[tuple[str, float, float, str], ...] = (
    ("galex_FUV", 0.153, 0.025, "galex_FUV"),
    ("galex_NUV", 0.231, 0.075, "galex_NUV"),
    ("sdss_u0", 0.355, 0.056, "sdss_u0"),
    ("sdss_g0", 0.477, 0.138, "sdss_g0"),
    ("sdss_r0", 0.623, 0.137, "sdss_r0"),
    ("sdss_i0", 0.762, 0.153, "sdss_i0"),
    ("sdss_z0", 0.913, 0.137, "sdss_z0"),
    ("twomass_J", 1.235, 0.162, "twomass_J"),
    ("twomass_H", 1.662, 0.251, "twomass_H"),
    ("twomass_Ks", 2.159, 0.262, "twomass_Ks"),
    ("jwst_f090w", 0.902, 0.194, "jwst_f090w"),
    ("jwst_f150w", 1.501, 0.318, "jwst_f150w"),
    ("jwst_f200w", 1.989, 0.457, "jwst_f200w"),
    ("jwst_f277w", 2.762, 0.683, "jwst_f277w"),
    ("jwst_f356w", 3.568, 0.781, "jwst_f356w"),
    ("jwst_f444w", 4.421, 1.029, "jwst_f444w"),
)

_C_ANGSTROM_PER_S = 2.99792458e18
_MAGGIES_TO_UJY = 3.631e9


def _safe_finite_float(val: Any, default: float) -> float:
    if isinstance(val, bool):
        return default
    try:
        x = float(val)
    except (TypeError, ValueError, OverflowError):
        return default
    return x if math.isfinite(x) else default


def _clamp(val: Any, lo: float, hi: float, default: float) -> float:
    if isinstance(val, bool):
        return default
    try:
        x = float(val)
    except (TypeError, ValueError, OverflowError):
        return default
    if not math.isfinite(x):
        return default
    return max(lo, min(hi, x))


def _parse_clamped_float(
    payload: dict[str, Any],
    key: str,
    lo: float,
    hi: float,
    default: float,
    *,
    null_default: float | None = None,
) -> float:
    if key not in payload:
        return max(lo, min(hi, default))
    raw = payload[key]
    if raw is None:
        return max(lo, min(hi, default)) if null_default is None else null_default
    if isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be a finite number")
    try:
        x = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Parameter '{key}' must be a finite number") from exc
    if not math.isfinite(x):
        raise ValueError(f"Parameter '{key}' must be finite")
    return max(lo, min(hi, x))


def _parse_bool(payload: dict[str, Any], key: str, default: bool) -> bool:
    if key not in payload or payload[key] is None:
        return default
    raw = payload[key]
    if not isinstance(raw, bool):
        raise ValueError(f"Parameter '{key}' must be a boolean")
    return raw


def _parse_str(payload: dict[str, Any], key: str, default: str) -> str:
    if key not in payload or payload[key] is None:
        return default
    raw = payload[key]
    if not isinstance(raw, str):
        raise ValueError(f"Parameter '{key}' must be a string")
    return raw


def _dist_version(dist_name: str, module: Any) -> str:
    try:
        return str(importlib.metadata.version(dist_name))
    except Exception:
        return str(getattr(module, "__version__", "installed"))


def _planck18_age_gyr(z: float) -> float:
    """Flat LCDM cosmic age t(z) in Gyr (Planck18: H0=67.4, Om=0.315) for safe age clamping."""
    om = 0.315
    ol = 1.0 - om
    h0_inv_gyr = 977.79222168 / 67.4
    n = 128
    a_max = 1.0 / (1.0 + max(0.0, z))
    da = a_max / n
    total = 0.0
    for i in range(n):
        a = (i + 0.5) * da
        ez = math.sqrt(om / (a**3) + ol)
        total += da / (a * ez)
    return max(0.05, h0_inv_gyr * total)


def _write_tophat_filter_curves(tmpdir: str) -> tuple[list[str], list[tuple[str, float]]]:
    """Write simple top-hat filter transmission curves (Angstrom) for BAGPIPES model_galaxy."""
    paths: list[str] = []
    meta: list[tuple[str, float]] = []
    for band_id, lam_um, fwhm_um, _ in _STANDARD_FILTERS:
        lam_a = lam_um * 1e4
        half_w = 0.5 * fwhm_um * 1e4
        lo = max(100.0, lam_a - half_w)
        hi = lam_a + half_w
        margin = max(25.0, 0.05 * half_w)
        path = os.path.join(tmpdir, f"{band_id}.txt")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(f"{max(50.0, lo - margin):.2f} 0.0\n")
            fh.write(f"{lo:.2f} 1.0\n")
            fh.write(f"{lam_a:.2f} 1.0\n")
            fh.write(f"{hi:.2f} 1.0\n")
            fh.write(f"{hi + margin:.2f} 0.0\n")
        paths.append(path)
        meta.append((band_id, lam_um))
    return paths, meta


def run_upstream_bagpipes(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute real upstream BAGPIPES (`bagpipes.model_galaxy` BC03 + Cloudy SPS)."""
    try:
        redshift = _parse_clamped_float(payload, "redshift", 0.005, 14.0, 1.0)
        t_univ = _planck18_age_gyr(redshift)
        log10_mass_formed = _parse_clamped_float(payload, "log10_mass_formed", 6.0, 13.0, 10.8)
        metallicity_zsun = _parse_clamped_float(payload, "metallicity_zsun", 0.01, 2.5, 1.0)
        sfh_raw = _parse_str(payload, "sfh_kind", "dblplaw").strip().lower()
        sfh_key = "delayed" if sfh_raw in ("delayed", "delayed_tau", "delayedtau") else "dblplaw"

        tau_gyr = _parse_clamped_float(
            payload, "tau_gyr", 0.05, max(0.1, t_univ * 0.95), 2.5, null_default=min(2.5, t_univ * 0.5)
        )
        alpha = _parse_clamped_float(payload, "alpha", 0.1, 100.0, 3.0)
        beta = _parse_clamped_float(payload, "beta", 0.1, 100.0, 2.0)
        age_gyr = _parse_clamped_float(
            payload, "age_gyr", 0.05, max(0.1, t_univ * 0.95), 3.5, null_default=min(3.5, t_univ * 0.5)
        )

        include_nebular = _parse_bool(payload, "include_nebular", True)
        log_u = _parse_clamped_float(payload, "log_u", -4.0, -1.0, -2.5)

        dust_raw = _parse_str(payload, "dust_law", "Salim").strip().lower()
        dust_type = "Calzetti" if dust_raw == "calzetti" else "Salim"
        av_mag = _parse_clamped_float(payload, "av_mag", 0.0, 6.0, 0.4)
        salim_delta = _parse_clamped_float(payload, "salim_delta", -1.0, 0.5, -0.1)
        salim_bump = _parse_clamped_float(payload, "salim_bump", 0.0, 5.0, 1.0)
        dust_eta = _parse_clamped_float(payload, "dust_eta", 1.0, 5.0, 2.0)
        veldisp = _parse_clamped_float(payload, "velocity_dispersion_kms", 0.0, 1000.0, 200.0)
    except ValueError as exc:
        return {
            "ok": False,
            "toolkit": "bagpipes",
            "engine_mode": "analytical_preview",
            "error": _redact_secrets(f"Invalid parameter for bagpipes: {exc}"),
        }

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import bagpipes as pipes  # type: ignore[import-not-found]
            import numpy as np
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "bagpipes",
            "engine_mode": "analytical_preview",
            "error": _redact_secrets(f"Upstream bagpipes is not installed: {exc}"),
        }

    ver = _dist_version("bagpipes", pipes)

    model_components: dict[str, Any] = {
        "redshift": redshift,
    }
    if veldisp > 0.0:
        model_components["veldisp"] = veldisp

    if sfh_key == "delayed":
        model_components["delayed"] = {
            "age": age_gyr,
            "tau": tau_gyr,
            "massformed": log10_mass_formed,
            "metallicity": metallicity_zsun,
        }
    else:
        model_components["dblplaw"] = {
            "tau": tau_gyr,
            "alpha": alpha,
            "beta": beta,
            "massformed": log10_mass_formed,
            "metallicity": metallicity_zsun,
        }

    dust_dict: dict[str, Any] = {
        "type": dust_type,
        "Av": av_mag,
        "eta": dust_eta,
    }
    if dust_type == "Salim":
        dust_dict["delta"] = salim_delta
        dust_dict["B"] = salim_bump
    model_components["dust"] = dust_dict

    if include_nebular:
        model_components["nebular"] = {"logU": log_u}

    # Log-spaced observed-frame wavelength grid (rest 1200 A .. 40000 A)
    rest_wavs_a = np.geomspace(1200.0, 40000.0, 180)
    spec_wavs_a = rest_wavs_a * (1.0 + redshift)

    try:
        with tempfile.TemporaryDirectory(prefix="cgs-bagpipes-up-") as tmp:
            filt_list, filt_meta = _write_tophat_filter_curves(tmp)
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                mod = pipes.model_galaxy(
                    model_components,
                    filt_list=filt_list,
                    spec_wavs=spec_wavs_a,
                    phot_units="mujy",
                )
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "bagpipes",
            "engine_mode": "analytical_preview",
            "error": _redact_secrets(f"Upstream bagpipes.model_galaxy failed: {exc}"),
        }

    sfh_obj = getattr(mod, "sfh", None)
    stellar_mass = _safe_finite_float(getattr(sfh_obj, "stellar_mass", log10_mass_formed), log10_mass_formed)
    formed_mass = _safe_finite_float(getattr(sfh_obj, "formed_mass", log10_mass_formed), log10_mass_formed)
    sfr = _safe_finite_float(getattr(sfh_obj, "sfr", 0.0), 0.0)
    mw_age = _safe_finite_float(getattr(sfh_obj, "mass_weighted_age", age_gyr), age_gyr)

    raw_phot = getattr(mod, "photometry", None)
    phot_arr = np.asarray([] if raw_phot is None else raw_phot, dtype=float).ravel()
    photometry = []
    for (band_id, lam_um), f_ujy in zip(filt_meta, phot_arr):
        f_val = float(f_ujy) if math.isfinite(float(f_ujy)) else 0.0
        ab_mag = round(-2.5 * math.log10(f_val) + 23.9, 4) if f_val > 1e-12 else None
        photometry.append(
            {
                "band": band_id,
                "lambda_eff_um": round(lam_um, 4),
                "flux_ujy": round(f_val, 6),
                "ab_mag": ab_mag,
            }
        )

    raw_spec = getattr(mod, "spectrum", None)
    spec_arr = np.asarray([] if raw_spec is None else raw_spec, dtype=float)
    spectrum = []
    if spec_arr.ndim == 2 and spec_arr.shape[1] >= 2:
        for row in spec_arr:
            w_a = float(row[0])
            flam = float(row[1])
            if not (math.isfinite(w_a) and math.isfinite(flam)):
                continue
            # F_nu [erg/s/cm^2/Hz] = F_lambda * lambda^2 / c; 1 uJy = 1e-29 erg/s/cm^2/Hz
            f_ujy = max(0.0, flam * (w_a**2) / _C_ANGSTROM_PER_S * 1e29)
            if not math.isfinite(f_ujy):
                continue
            spectrum.append(
                {
                    "wave_obs_a": round(w_a, 2),
                    "wave_obs_um": round(w_a * 1e-4, 5),
                    "flux_ujy": round(f_ujy, 6),
                }
            )

    return {
        "ok": True,
        "toolkit": "bagpipes",
        "engine_mode": "upstream",
        "engine_used": f"upstream_bagpipes ({ver})",
        "version": ver,
        "summary": {
            "redshift": redshift,
            "sfh_kind": sfh_key,
            "dust_law": dust_type,
            "log10_mstar_msun": round(stellar_mass, 5) if math.isfinite(stellar_mass) else log10_mass_formed,
            "log10_mass_formed_msun": round(formed_mass, 5) if math.isfinite(formed_mass) else log10_mass_formed,
            "sfr_msun_yr": round(max(0.0, sfr), 6) if math.isfinite(sfr) else 0.0,
            "mass_weighted_age_gyr": round(max(0.0, mw_age), 5) if math.isfinite(mw_age) else age_gyr,
        },
        "photometry": photometry,
        "spectrum": spectrum,
        "provenance_note": (
            f"Executed real upstream bagpipes {ver} "
            f"(bagpipes.model_galaxy BC03+Cloudy SPS, SFH={sfh_key}, dust={dust_type})"
        ),
    }


# The modal sends "continuity_leja19"; before this it fell through to the parametric template unnoticed.
CONTINUITY_SFH_NAMES = ("continuity_leja19", "continuity_nonparametric", "continuity", "nonparametric")


def run_upstream_prospector(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute real upstream astro-prospector (`prospect.models.SpecModel` + `sedpy` + optional FSPS)."""
    try:
        redshift = _parse_clamped_float(payload, "redshift", 0.005, 14.0, 0.7)
        t_univ = _planck18_age_gyr(redshift)
        log_mass = _parse_clamped_float(payload, "log_mass", 6.0, 13.0, 10.5)
        logzsol = _parse_clamped_float(payload, "logzsol", -2.0, 0.3, -0.2)
        sfh_raw = _parse_str(payload, "sfh_model", "continuity_nonparametric").strip().lower()
        is_continuity = sfh_raw in CONTINUITY_SFH_NAMES
        tage_gyr = _parse_clamped_float(
            payload, "tage_gyr", 0.05, t_univ, 5.0, null_default=min(5.0, t_univ * 0.6)
        )
        tau_gyr = _parse_clamped_float(payload, "tau_gyr", 0.05, 20.0, 1.5)
        dust2 = _parse_clamped_float(payload, "dust2", 0.0, 4.0, 0.4)
        add_neb = _parse_bool(payload, "add_neb_emission", True)
        gas_logu = _parse_clamped_float(payload, "gas_logu", -4.0, -1.0, -2.5)
        gas_logz = _parse_clamped_float(payload, "gas_logz", -2.0, 0.5, logzsol)

        raw_ratios = payload.get("logsfr_ratios")
        if raw_ratios is None:
            logsfr_ratios = [0.0, 0.0, 0.0, 0.0, 0.0]
        elif isinstance(raw_ratios, list):
            logsfr_ratios = []
            for idx, item in enumerate(raw_ratios[:6]):
                if isinstance(item, bool):
                    raise ValueError(f"Parameter 'logsfr_ratios[{idx}]' must be a finite number")
                try:
                    rv = float(item)
                except (TypeError, ValueError, OverflowError) as exc:
                    raise ValueError(f"Parameter 'logsfr_ratios[{idx}]' must be a finite number") from exc
                if not math.isfinite(rv):
                    raise ValueError(f"Parameter 'logsfr_ratios[{idx}]' must be finite")
                logsfr_ratios.append(max(-2.5, min(2.5, rv)))
            if not logsfr_ratios:
                logsfr_ratios = [0.0, 0.0, 0.0, 0.0, 0.0]
        else:
            raise ValueError("Parameter 'logsfr_ratios' must be a list of numbers")
    except ValueError as exc:
        return {
            "ok": False,
            "toolkit": "prospector",
            "engine_mode": "analytical_preview",
            "error": _redact_secrets(f"Invalid parameter for prospector: {exc}"),
        }

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import numpy as np
            import prospect  # type: ignore[import-not-found]
            from prospect.models import SpecModel  # type: ignore[import-not-found]
            from prospect.models import transforms as ptransforms  # type: ignore[import-not-found]
            from prospect.models.templates import TemplateLibrary  # type: ignore[import-not-found]
    except Exception as exc:
        return {
            "ok": False,
            "toolkit": "prospector",
            "engine_mode": "analytical_preview",
            "error": _redact_secrets(f"Upstream astro-prospector (prospect) is not installed: {exc}"),
        }

    ver = _dist_version("astro-prospector", prospect)

    # SpecModel reads $SPS_HOME/data/emlines_info.dat and only tolerates a missing file, not an unset
    # variable (TypeError). Without FSPS data, point it at a scoped temporary empty dir so the model
    # builds cleanly without leaking directories or mutating process environment persistently.
    prev_sps_home = os.environ.get("SPS_HOME")
    with contextlib.ExitStack() as stack:
        if not prev_sps_home:
            no_fsps_dir = stack.enter_context(tempfile.TemporaryDirectory(prefix="halosight-no-fsps-"))
            os.environ["SPS_HOME"] = no_fsps_dir

        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                template_key = "continuity_sfh" if is_continuity else "parametric_sfh"
                model_params = TemplateLibrary[template_key]
                if add_neb:  # TemplateLibrary has no __contains__: `in` falls back to __getitem__(0) and raises KeyError(0)
                    model_params.update(TemplateLibrary["nebular"])
                    if "gas_logu" in model_params:
                        model_params["gas_logu"]["init"] = gas_logu
                    if "gas_logz" in model_params:
                        model_params["gas_logz"]["init"] = gas_logz

                if "zred" in model_params:
                    model_params["zred"]["init"] = redshift
                if "logmass" in model_params:
                    model_params["logmass"]["init"] = log_mass
                if "mass" in model_params:
                    model_params["mass"]["init"] = 10.0**log_mass
                if "logzsol" in model_params:
                    model_params["logzsol"]["init"] = logzsol
                if "dust2" in model_params:
                    model_params["dust2"]["init"] = dust2
                if not is_continuity:
                    if "tage" in model_params:
                        model_params["tage"]["init"] = tage_gyr
                    if "tau" in model_params:
                        model_params["tau"]["init"] = tau_gyr
                elif "logsfr_ratios" in model_params:
                    n_ratios = int(model_params["logsfr_ratios"].get("N", len(logsfr_ratios)))
                    padded = (logsfr_ratios + [0.0] * n_ratios)[:n_ratios]
                    model_params["logsfr_ratios"]["init"] = np.asarray(padded, dtype=float)

                model = SpecModel(model_params)
                free_params = list(model.free_params)
                theta = [float(x) for x in np.asarray(model.theta, dtype=float).ravel()]
                ln_prior = _safe_finite_float(model.prior_product(model.theta), float("nan"))
        except Exception as exc:
            return {
                "ok": False,
                "toolkit": "prospector",
                "engine_mode": "analytical_preview",
                "error": _redact_secrets(f"Upstream prospect.models.SpecModel failed: {exc}"),
            }
        finally:
            if not prev_sps_home:
                if prev_sps_home is None:
                    os.environ.pop("SPS_HOME", None)
                else:
                    os.environ["SPS_HOME"] = prev_sps_home

        # Evaluate Prospector continuity SFH bin masses when using continuity_sfh
        bin_masses_msun: list[float] = []
        if is_continuity and hasattr(ptransforms, "logsfr_ratios_to_masses"):
            try:
                with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                    agebins = model.params.get("agebins")
                    ratios = model.params.get("logsfr_ratios")
                    if agebins is not None and ratios is not None:
                        masses = ptransforms.logsfr_ratios_to_masses(
                            logmass=log_mass,
                            logsfr_ratios=np.asarray(ratios, dtype=float),
                            agebins=np.asarray(agebins, dtype=float),
                        )
                        bin_masses_msun = [
                            round(float(m), 2)
                            for m in np.asarray(masses, dtype=float).ravel()
                            if math.isfinite(float(m))
                        ]
            except Exception:
                bin_masses_msun = []

        # Load real sedpy filters if available
        sedpy_filters: list[Any] = []
        sedpy_loaded_names: list[str] = []
        try:
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                import sedpy.observate as sedpy_obs  # type: ignore[import-not-found]

                for band_id, lam_um, fwhm_um, sedpy_name in _STANDARD_FILTERS:
                    flt = None
                    try:
                        flt = sedpy_obs.load_filters([sedpy_name])[0]
                    except Exception:
                        lam_a = lam_um * 1e4
                        half_w = 0.5 * fwhm_um * 1e4
                        w_grid = np.linspace(max(100.0, lam_a - half_w), lam_a + half_w, 32)
                        tr = np.ones_like(w_grid)
                        flt = sedpy_obs.Filter(data=(w_grid, tr), nick=band_id)
                    sedpy_filters.append(flt)
                    sedpy_loaded_names.append(band_id)
        except Exception:
            sedpy_filters = []
            sedpy_loaded_names = []

        # Optionally run full FSPS CSPSpecBasis + model.predict when SPS_HOME data files are present
        fsps_sps_executed = False
        fsps_note: str | None = None
        photometry: list[dict[str, Any]] = []
        mfrac: float | None = None
        try:
            if not prev_sps_home:
                raise FileNotFoundError("SPS_HOME not configured")
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                from prospect.sources import CSPSpecBasis  # type: ignore[import-not-found]

                sps = CSPSpecBasis(zcontinuous=1)
                obs = {
                    "filters": sedpy_filters if sedpy_filters else None,
                    "wavelength": None,
                    "maggies": np.ones(len(sedpy_filters)) if sedpy_filters else None,
                    "maggies_unc": np.ones(len(sedpy_filters)) * 0.1 if sedpy_filters else None,
                    "phot_mask": np.ones(len(sedpy_filters), dtype=bool) if sedpy_filters else None,
                }
                _, phot_maggies, mfrac_val = model.predict(model.theta, obs=obs, sps=sps)
                fsps_sps_executed = True
                if mfrac_val is not None:
                    mf_f = _safe_finite_float(mfrac_val, float("nan"))
                    if math.isfinite(mf_f):
                        mfrac = round(mf_f, 6)
                if phot_maggies is not None and sedpy_filters:
                    for (band_id, lam_um, _, _), maggie in zip(
                        _STANDARD_FILTERS, np.asarray(phot_maggies, dtype=float).ravel()
                    ):
                        f_ujy = float(maggie) * _MAGGIES_TO_UJY
                        if not math.isfinite(f_ujy):
                            f_ujy = 0.0
                        ab_mag = round(-2.5 * math.log10(f_ujy) + 23.9, 4) if f_ujy > 1e-12 else None
                        photometry.append(
                            {
                                "band": band_id,
                                "lambda_eff_um": round(lam_um, 4),
                                "flux_ujy": round(f_ujy, 6),
                                "ab_mag": ab_mag,
                            }
                        )
        except Exception as exc:
            fsps_sps_executed = False
            clean_exc = _redact_secrets(str(exc))
            fsps_note = clean_exc.splitlines()[-1][:200] if clean_exc else "FSPS SPS_HOME data unavailable"
            emlines_exists = False
            if prev_sps_home and "\x00" not in prev_sps_home:
                try:
                    emlines_exists = os.path.exists(os.path.join(prev_sps_home, "data", "emlines_info.dat"))
                except (OSError, ValueError):
                    emlines_exists = False
            if not emlines_exists:
                fsps_note = (
                    "FSPS data not installed; set SPS_HOME to a checkout of github.com/cconroy20/fsps "
                    "to compute spectra and photometry"
                )

    if fsps_sps_executed:
        provenance_note = (
            f"Executed real upstream astro-prospector {ver} "
            f"(SpecModel + TemplateLibrary[{template_key}] + CSPSpecBasis FSPS + sedpy)"
        )
    else:
        provenance_note = (
            f"Executed real upstream astro-prospector {ver} "
            f"(SpecModel + TemplateLibrary[{template_key}] + transforms + sedpy; "
            f"FSPS CSPSpecBasis skipped: {fsps_note})"
        )

    return {
        "ok": True,
        "toolkit": "prospector",
        "engine_mode": "upstream",
        "engine_used": f"upstream_prospector ({ver})",
        "version": ver,
        "template": template_key,
        "free_params": free_params,
        "theta": [round(x, 6) for x in theta],
        "ln_prior": round(ln_prior, 6) if math.isfinite(ln_prior) else None,
        "fsps_sps_executed": fsps_sps_executed,
        "fsps_note": fsps_note,
        "mfrac": mfrac,
        "bin_masses_msun": bin_masses_msun,
        "sedpy_filters_loaded": len(sedpy_loaded_names),
        "photometry": photometry,
        "provenance_note": provenance_note,
    }


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _sanitize_json(obj: Any) -> Any:
    """Recursively replace non-finite floats so strict JSON serialization always succeeds."""
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, numbers.Real) and not isinstance(obj, int):
        try:
            fval = float(obj)
        except (TypeError, ValueError, OverflowError):
            return None
        return fval if math.isfinite(fval) else None
    if isinstance(obj, dict):
        return {str(k): _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> Any:
        clean = _redact_secrets(message)
        err = {
            "ok": False,
            "toolkit": "bagpipes",
            "engine_mode": "analytical_preview",
            "error": clean,
            "error_code": "ArgumentError",
        }
        sys.stdout.write(json.dumps(_sanitize_json(err), allow_nan=False) + "\n")
        sys.stdout.flush()
        sys.stderr.write(f"{self.prog}: error: {clean}\n")
        raise SystemExit(2)


def main(argv: list[str] | None = None) -> int:
    parser = _JsonArgumentParser(description="HaloSight upstream BAGPIPES & Prospector worker")
    parser.add_argument("--toolkit", choices=("bagpipes", "prospector"), default=None)
    args = parser.parse_args(argv)

    fallback_toolkit = args.toolkit or "bagpipes"
    try:
        raw_full = sys.stdin.read(_MAX_STDIN_CHARS + 1)
        if len(raw_full) > _MAX_STDIN_CHARS:
            raise ValueError(f"JSON payload exceeds {_MAX_STDIN_CHARS} character limit")
        raw = raw_full.strip()
        payload = json.loads(raw, parse_constant=_reject_non_finite) if raw else {}
        _assert_finite_json(payload)
    except (json.JSONDecodeError, ValueError, OverflowError, RecursionError, UnicodeDecodeError) as exc:
        print(
            json.dumps(
                _sanitize_json(
                    {
                        "ok": False,
                        "toolkit": fallback_toolkit,
                        "engine_mode": "analytical_preview",
                        "error": _redact_secrets(f"Invalid JSON payload: {exc}"),
                    }
                ),
                allow_nan=False,
            )
        )
        return 0

    if not isinstance(payload, dict):
        print(
            json.dumps(
                _sanitize_json(
                    {
                        "ok": False,
                        "toolkit": fallback_toolkit,
                        "engine_mode": "analytical_preview",
                        "error": "Upstream request body must be a JSON object",
                    }
                ),
                allow_nan=False,
            )
        )
        return 0

    if args.toolkit is not None:
        toolkit = args.toolkit.strip().lower()
    else:
        raw_tk = payload.get("toolkit")
        if raw_tk is None:
            toolkit = "bagpipes"
        elif isinstance(raw_tk, str):
            toolkit = raw_tk.strip().lower() or "bagpipes"
        else:
            print(
                json.dumps(
                    _sanitize_json(
                        {
                            "ok": False,
                            "toolkit": fallback_toolkit,
                            "engine_mode": "analytical_preview",
                            "error": "Parameter 'toolkit' must be a string",
                        }
                    ),
                    allow_nan=False,
                )
            )
            return 0

    try:
        with contextlib.redirect_stdout(io.StringIO()):
            if toolkit == "bagpipes":
                out = run_upstream_bagpipes(payload)
            elif toolkit == "prospector":
                out = run_upstream_prospector(payload)
            else:
                out = {
                    "ok": False,
                    "toolkit": toolkit,
                    "engine_mode": "analytical_preview",
                    "error": f"Unsupported toolkit '{toolkit}'; expected 'bagpipes' or 'prospector'",
                }
    except Exception as exc:
        out = {
            "ok": False,
            "toolkit": toolkit or fallback_toolkit,
            "engine_mode": "analytical_preview",
            "error": _redact_secrets(f"Upstream {toolkit or fallback_toolkit} worker failed: {exc}"),
        }

    print(json.dumps(_sanitize_json(out), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
