#!/usr/bin/env python3
"""Real upstream execution worker for COLOSSUS, halotools/halomod, pyigm, CAMB/CLASS, and CIGALE.

ZERO TOY MODELS: every action imports and executes the real upstream package in the
configured Python interpreter (typically HaloSight's managed `uv` environment). If the
upstream package is not installed, exits non-zero with a structured JSON error reporting
`engine_mode: "analytical_preview"` so the caller never mistakes a fallback for upstream.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.metadata as md
import json
import math
import os
import subprocess
import sys
import tempfile
from typing import Any


def pkg_version(dist_name: str, fallback_module: Any = None) -> str:
    try:
        return md.version(dist_name)
    except Exception:
        ver = getattr(fallback_module, "__version__", None)
        return str(ver) if ver else "installed"


_REAL_STDOUT = sys.stdout


def _sanitize_json(obj: Any) -> Any:
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    return obj


def _finite_or_none(val: Any) -> float | None:
    if val is None:
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def fail(toolkit: str, error: str, code: int = 2) -> None:
    payload = {
        "ok": False,
        "toolkit": toolkit,
        "engine_mode": "analytical_preview",
        "error": error,
    }
    _REAL_STDOUT.write(json.dumps(_sanitize_json(payload), allow_nan=False) + "\n")
    _REAL_STDOUT.flush()
    sys.exit(code)


def run_colossus(req: dict[str, Any]) -> dict[str, Any]:
    try:
        import colossus
        from colossus.cosmology import cosmology
        from colossus.lss import mass_function
        from colossus.halo import concentration, splashback
    except Exception as exc:
        fail(
            "colossus",
            f"Upstream colossus is not available in this environment: {exc}",
        )

    om0 = float(req.get("omega_m", 0.3111))
    ob0 = float(req.get("omega_b", 0.04897))
    h = float(req.get("h", 0.6766))
    sigma8 = float(req.get("sigma8", 0.8102))
    ns = float(req.get("n_s", 0.9665))
    z = float(req.get("redshift", 0.0))
    log_m = float(req.get("log10_halo_mass", 14.0))
    gamma = float(req.get("gamma_accretion", 2.0))
    mdef = str(req.get("mdef", "200m"))
    hmf_model = str(req.get("hmf_model", "tinker08"))
    conc_model = str(req.get("conc_model", "diemer19"))

    cosmo_params = {
        "flat": True,
        "H0": h * 100.0,
        "Om0": om0,
        "Ob0": ob0,
        "sigma8": sigma8,
        "ns": ns,
    }
    cosmo = cosmology.setCosmology("halosight_custom", cosmo_params)
    m_target = 10.0**log_m
    d_z = float(cosmo.growthFactor(z))
    c_val = float(concentration.concentration(m_target, mdef, z, model=conc_model))
    r_sp_over_r200m, _ = splashback.splashbackRadius(
        z, mdef="200m", Gamma=gamma, model="diemer20"
    )
    dn_dlnm = float(
        mass_function.massFunction(
            m_target, z, mdef=mdef, model=hmf_model, q_out="dndlnM"
        )
    )

    uploaded_rows = req.get("uploaded_rows") or []
    uploaded_results: list[dict[str, Any]] = []
    if isinstance(uploaded_rows, list) and uploaded_rows:
        for row in uploaded_rows[:250]:
            if not isinstance(row, dict):
                continue
            raw_m = None
            for key in ("log10_mass", "log_m", "logM", "log10_m200m", "log10_m200c", "M_halo", "mass"):
                if key in row and isinstance(row[key], (int, float)) and math.isfinite(row[key]):
                    raw_m = float(row[key])
                    if raw_m > 30.0:
                        raw_m = math.log10(raw_m)
                    break
            if raw_m is None:
                continue
            row_z = float(row.get("z", row.get("redshift", z))) if isinstance(row.get("z", row.get("redshift", z)), (int, float)) else z
            m_val = 10.0**raw_m
            c_row = float(concentration.concentration(m_val, mdef, row_z, model=conc_model))
            hmf_row = float(
                mass_function.massFunction(
                    m_val, row_z, mdef=mdef, model=hmf_model, q_out="dndlnM"
                )
            )
            uploaded_results.append(
                {
                    "log10_mass": raw_m,
                    "z": row_z,
                    "concentration": c_row,
                    "dn_dlnm": hmf_row,
                    "r_sp_over_r200m": float(r_sp_over_r200m),
                }
            )

    return {
        "ok": True,
        "toolkit": "colossus",
        "engine_mode": "upstream",
        "package": "colossus",
        "version": pkg_version("colossus", colossus),
        "summary": {
            "growth_factor_d": d_z,
            "concentration": c_val,
            "r_sp_over_r200m": float(r_sp_over_r200m),
            "dn_dlnm": dn_dlnm,
            "uploaded_evaluated": len(uploaded_results),
        },
        "uploaded_results": uploaded_results,
    }


def run_halotools(req: dict[str, Any]) -> dict[str, Any]:
    halomod_mod = None
    halotools_mod = None
    try:
        import halomod as halomod_mod  # type: ignore[no-redef]
    except Exception:
        pass
    try:
        import halotools as halotools_mod  # type: ignore[no-redef]
    except Exception:
        pass
    if halomod_mod is None and halotools_mod is None:
        fail(
            "halotools",
            "Neither halotools nor halomod is installed in this environment.",
        )

    z = float(req.get("redshift", 0.1))
    log_m_min = float(req.get("log_m_min", 12.78))
    sigma_log_m = float(req.get("sigma_log_m", 0.68))
    log_m0 = float(req.get("log_m0", 12.71))
    log_m1 = float(req.get("log_m1", 13.76))
    alpha = float(req.get("alpha", 1.15))
    modulate = bool(req.get("modulate_with_cen", True))

    if halomod_mod is not None:
        from halomod import TracerHaloModel

        model = TracerHaloModel(
            z=z,
            hod_model="Zheng05",
            hod_params={
                "M_min": log_m_min,
                "sig_logm": sigma_log_m,
                "M_0": log_m0,
                "M_1": log_m1,
                "alpha": alpha,
                "central": modulate,
            },
        )
        return {
            "ok": True,
            "toolkit": "halotools",
            "engine_mode": "upstream",
            "package": "halomod",
            "version": pkg_version("halomod", halomod_mod),
            "summary": {
                "n_gal_h3_mpc3": float(model.mean_tracer_den),
                "f_sat": float(model.satellite_fraction),
                "b_gal": float(model.bias_effective_tracer),
                "redshift": z,
            },
        }

    # Upstream halotools PrebuiltHodModelFactory
    import numpy as np
    from halotools.empirical_models import PrebuiltHodModelFactory

    hod = PrebuiltHodModelFactory("zheng07", redshift=z, modulate_with_cenocc=modulate)
    hod.param_dict["logMmin"] = log_m_min
    hod.param_dict["sigma_logM"] = sigma_log_m
    hod.param_dict["logM0"] = log_m0
    hod.param_dict["logM1"] = log_m1
    hod.param_dict["alpha"] = alpha
    masses = np.logspace(11.0, 15.0, 25)
    ncen = hod.mean_occupation_centrals(prim_haloprop=masses)
    nsat = hod.mean_occupation_satellites(prim_haloprop=masses)
    return {
        "ok": True,
        "toolkit": "halotools",
        "engine_mode": "upstream",
        "package": "halotools",
        "version": pkg_version("halotools", halotools_mod),
        "summary": {
            "n_cen_at_m1": float(hod.mean_occupation_centrals(prim_haloprop=10.0**log_m1)),
            "n_sat_at_m1": float(hod.mean_occupation_satellites(prim_haloprop=10.0**log_m1)),
            "n_tot_max": float(np.max(ncen + nsat)),
            "redshift": z,
        },
    }


def run_pyigm(req: dict[str, Any]) -> dict[str, Any]:
    try:
        import numpy as np
        import pyigm
        from pyigm.fN.fnmodel import FNModel
    except Exception as exc:
        fail("pyigm", f"Upstream pyigm is not available in this environment: {exc}")

    z = float(req.get("redshift", 2.4))
    log_min = float(req.get("log_nhi_min", 12.0))
    log_max = float(req.get("log_nhi_max", 22.0))
    fn = FNModel.default_model()
    grid = np.linspace(log_min, log_max, 21)
    log_fnx = fn.evaluate(grid, z)
    lx_lls = float(fn.calculate_lox(z, 17.2, logNmax=22.0))
    lx_dla = float(fn.calculate_lox(z, 20.3, logNmax=22.0))
    return {
        "ok": True,
        "toolkit": "pyigm",
        "engine_mode": "upstream",
        "package": "pyigm",
        "version": pkg_version("pyigm", pyigm),
        "summary": {
            "redshift": z,
            "l_x_lls": lx_lls,
            "l_x_dla": lx_dla,
            "log_f_nx_at_17p2": float(fn.evaluate(17.2, z)),
            "log_f_nx_at_20p3": float(fn.evaluate(20.3, z)),
        },
        "cddf_sample": [
            {"log_nhi": float(x), "log_f_nx": float(y)}
            for x, y in zip(grid.tolist(), np.asarray(log_fnx).tolist())
        ],
    }


def run_camb_class(req: dict[str, Any]) -> dict[str, Any]:
    target = str(req.get("code_target", "camb")).strip().lower()
    h0 = float(req.get("h0", 67.36))
    ombh2 = float(req.get("omega_b_h2", 0.02237))
    omch2 = float(req.get("omega_c_h2", 0.12))
    tau = float(req.get("tau_reio", 0.0544))
    ln10_as = float(req.get("ln10_10_as", 3.044))
    a_s = math.exp(ln10_as) * 1e-10
    ns = float(req.get("n_s", 0.9649))
    mnu = float(req.get("sum_mnu_ev", 0.06))
    r_tensor = float(req.get("r_tensor", 0.0))
    z_pk = float(req.get("redshift_pk", 0.0))
    lmax = int(min(max(int(req.get("l_max", 2500)), 500), 4000))

    if target == "class":
        try:
            import classy
            from classy import Class
        except Exception as exc:
            fail("camb-class", f"Upstream classy (CLASS) is not available: {exc}")

        cosmo = Class()
        cosmo.set(
            {
                "h": h0 / 100.0,
                "omega_b": ombh2,
                "omega_cdm": omch2,
                "tau_reio": tau,
                "A_s": a_s,
                "n_s": ns,
                "output": "tCl,pCl,lCl,mPk",
                "lensing": "yes",
                "l_max_scalars": lmax,
                "P_k_max_h/Mpc": 2.0,
                "z_max_pk": max(z_pk, 0.5),
            }
        )
        cosmo.compute()
        sigma8 = float(cosmo.sigma8())
        r_d = float(cosmo.rs_drag())
        theta_100 = float(cosmo.theta_s_100())
        cosmo.struct_cleanup()
        cosmo.empty()
        return {
            "ok": True,
            "toolkit": "camb-class",
            "engine_mode": "upstream",
            "package": "classy",
            "version": pkg_version("classy", classy),
            "summary": {
                "sigma_8_z0": sigma8,
                "r_d_mpc": r_d,
                "theta_star_100": theta_100,
                "code_target": "class",
            },
        }

    try:
        import camb
    except Exception as exc:
        fail("camb-class", f"Upstream camb is not available: {exc}")

    pars = camb.CAMBparams()
    pars.set_cosmology(H0=h0, ombh2=ombh2, omch2=omch2, mnu=mnu, tau=tau)
    pars.InitPower.set_params(As=a_s, ns=ns, r=r_tensor)
    pars.set_for_lmax(lmax, lens_potential_accuracy=0)
    pars.set_matter_power(redshifts=[z_pk], kmax=2.0)
    results = camb.get_results(pars)
    derived = results.get_derived_params()
    sigma8 = float(results.get_sigma8_0())
    return {
        "ok": True,
        "toolkit": "camb-class",
        "engine_mode": "upstream",
        "package": "camb",
        "version": pkg_version("camb", camb),
        "summary": {
            "sigma_8_z0": _finite_or_none(sigma8),
            "r_d_mpc": _finite_or_none(derived.get("rdrag")),
            "theta_star_100": _finite_or_none(derived.get("thetastar")),
            "age_gyr": _finite_or_none(derived.get("age")),
            "code_target": "camb",
        },
    }


def _write_cigale_observations(
    obs_path: str,
    uploaded_rows: list[dict[str, Any]],
    redshift: float,
) -> tuple[bool, list[str]]:
    """Format uploaded photometry rows into a CIGALE observations.txt table.

    Supports either:
    1. Wide CIGALE tables containing `id`/`redshift` + band columns, or
    2. Long photometry rows containing (`band`, `f_nu_mjy` / `flux_mjy` / `flux`).
    Returns `(wrote_file, band_names)`.
    """
    valid_rows = [r for r in uploaded_rows if isinstance(r, dict)]
    if not valid_rows:
        return False, []

    first_keys = {str(k).strip().lower(): str(k).strip() for k in valid_rows[0].keys()}
    band_key = next(
        (first_keys[k] for k in ("band", "filter", "filter_name", "name") if k in first_keys),
        None,
    )
    flux_key = next(
        (
            first_keys[k]
            for k in ("f_nu_mjy", "flux_mjy", "fnu_mjy", "flux", "f_nu")
            if k in first_keys
        ),
        None,
    )
    err_key = next(
        (
            first_keys[k]
            for k in ("f_nu_err_mjy", "flux_err_mjy", "fnu_err_mjy", "flux_err", "err", "sigma")
            if k in first_keys
        ),
        None,
    )

    if band_key and flux_key:
        band_vals: list[tuple[str, float, float]] = []
        seen: set[str] = set()
        for row in valid_rows:
            b = str(row.get(band_key, "")).strip().replace(" ", "_")
            if not b or b in seen:
                continue
            try:
                f = float(row[flux_key])
            except (TypeError, ValueError, KeyError):
                continue
            if not math.isfinite(f) or f <= 0:
                continue
            err_val = abs(f) * 0.1
            if err_key and row.get(err_key) is not None:
                try:
                    ev = float(row[err_key])
                    if math.isfinite(ev) and ev > 0:
                        err_val = ev
                except (TypeError, ValueError):
                    pass
            seen.add(b)
            band_vals.append((b, f, err_val))
        if not band_vals:
            return False, []
        header_cols = ["id", "redshift"]
        row_cols = ["obj0", f"{redshift:.6f}"]
        for b, f, err_val in band_vals:
            header_cols.extend([b, f"{b}_err"])
            row_cols.extend([f"{f:.6g}", f"{err_val:.6g}"])
        with open(obs_path, "w", encoding="utf-8") as fh:
            fh.write("# " + " ".join(header_cols) + "\n")
            fh.write(" ".join(row_cols) + "\n")
        return True, [b for b, _, _ in band_vals]

    # Wide table fallback: preserve id/redshift and numeric columns.
    all_cols = [str(k).strip() for k in valid_rows[0].keys() if str(k).strip()]
    numeric_cols: list[str] = []
    for col in all_cols:
        if col.lower() in ("id", "redshift", "z"):
            continue
        try:
            v = float(valid_rows[0][col])
            if math.isfinite(v):
                numeric_cols.append(col)
        except (TypeError, ValueError):
            continue
    if not numeric_cols:
        return False, []
    header_cols = ["id", "redshift"] + numeric_cols
    lines = ["# " + " ".join(header_cols)]
    for idx, row in enumerate(valid_rows[:250]):
        obj_id = str(row.get("id", f"obj{idx}")).strip().replace(" ", "_") or f"obj{idx}"
        z_raw = row.get("redshift", row.get("z", redshift))
        try:
            z_val = float(z_raw)
            if not math.isfinite(z_val) or z_val < 0:
                z_val = redshift
        except (TypeError, ValueError):
            z_val = redshift
        vals = [obj_id, f"{z_val:.6f}"]
        for col in numeric_cols:
            try:
                v = float(row.get(col, -99.0))
                vals.append(f"{v:.6g}" if math.isfinite(v) else "-99")
            except (TypeError, ValueError):
                vals.append("-99")
        lines.append(" ".join(vals))
    with open(obs_path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    bands = [c for c in numeric_cols if not c.endswith("_err")]
    return True, bands


def _patch_cigale_ini(
    ini_text: str,
    *,
    has_observations: bool,
    obs_bands: list[str],
    redshift: float,
) -> tuple[str, str]:
    """Patch pcigale.ini for safe single-core execution in temp workspace.

    When user observations are provided, keeps `data_file = observations.txt` and
    `analysis_method = pdf_analysis`. When no observations are provided, switches to
    `analysis_method = savefluxes` with `data_file =` so `pcigale run` synthesizes
    the model SED and photometry without requiring an external catalog file.
    """
    analysis_method = "pdf_analysis" if has_observations else "savefluxes"
    lines = ini_text.splitlines()
    out_lines: list[str] = []
    has_analysis_params = False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("data_file") and "=" in stripped:
            out_lines.append(
                "data_file = observations.txt" if has_observations else "data_file ="
            )
        elif stripped.startswith("analysis_method") and "=" in stripped:
            out_lines.append(f"analysis_method = {analysis_method}")
        elif stripped.startswith("cores") and "=" in stripped:
            out_lines.append("cores = 1")
        elif stripped.startswith("bands") and "=" in stripped and has_observations and obs_bands:
            out_lines.append("bands = " + ", ".join(obs_bands))
        elif stripped.startswith("redshift") and "=" in stripped and not stripped.startswith("redshifting"):
            out_lines.append(f"    redshift = {redshift:.6f}")
        else:
            if stripped == "[analysis_params]":
                has_analysis_params = True
            out_lines.append(line)

    if not has_analysis_params:
        out_lines.append("")
        out_lines.append("[analysis_params]")
        if analysis_method == "savefluxes":
            out_lines.append("  variables = sfh.sfr, stellar.m_star, dust.luminosity, agn.fracAGN")
            out_lines.append("  save_sed = True")
            out_lines.append("  blocks = 1")
        else:
            out_lines.append("  variables = sfh.sfr, stellar.m_star, dust.luminosity, agn.fracAGN")
            out_lines.append("  save_best_sed = True")
            out_lines.append("  lim_flag = noscaling")
            out_lines.append("  mock_flag = False")
            out_lines.append("  redshift_decimals = 2")
            out_lines.append("  blocks = 1")
    return "\n".join(out_lines) + "\n", analysis_method


def _extract_cigale_outputs(out_dir: str) -> tuple[dict[str, Any], list[dict[str, float]], list[dict[str, Any]]]:
    """Read real upstream pcigale results from `out/results.fits` and `out/*_best_model.fits`."""
    metrics: dict[str, Any] = {}
    sed_points: list[dict[str, float]] = []
    photometry: list[dict[str, Any]] = []
    if not os.path.isdir(out_dir):
        return metrics, sed_points, photometry

    results_fits = os.path.join(out_dir, "results.fits")
    if os.path.isfile(results_fits):
        try:
            from astropy.table import Table

            tbl = Table.read(results_fits)
            if len(tbl) > 0:
                row = tbl[0]
                for col in tbl.colnames:
                    val = row[col]
                    if hasattr(val, "item"):
                        val = val.item()
                    if isinstance(val, (int, float)) and math.isfinite(float(val)):
                        fval = float(val)
                        if col.startswith("best.") or col.startswith("bayes."):
                            metrics[col] = fval
                        elif "." in col and not col.endswith("_err"):
                            photometry.append({"band": col, "f_nu_mjy": fval})
        except Exception:
            pass

    # Look for best-model SED FITS file (e.g. `0_best_model.fits` or `obj0_best_model.fits`).
    try:
        from astropy.table import Table

        sed_candidates = sorted(
            f for f in os.listdir(out_dir) if f.endswith("_best_model.fits")
        )
        if sed_candidates:
            sed_tbl = Table.read(os.path.join(out_dir, sed_candidates[0]))
            if "wavelength" in sed_tbl.colnames and "Fnu" in sed_tbl.colnames:
                step = max(1, len(sed_tbl) // 360)
                for idx in range(0, len(sed_tbl), step):
                    lam_nm = float(sed_tbl["wavelength"][idx])
                    fnu_mjy = float(sed_tbl["Fnu"][idx])
                    if not (math.isfinite(lam_nm) and lam_nm > 0 and math.isfinite(fnu_mjy)):
                        continue
                    pt: dict[str, float] = {
                        "lambda_obs_um": lam_nm * 1e-3,
                        "f_nu_mjy": fnu_mjy,
                    }
                    if "L_lambda_total" in sed_tbl.colnames:
                        l_lam = float(sed_tbl["L_lambda_total"][idx])
                        if math.isfinite(l_lam) and l_lam > 0:
                            # lambda * L_lambda [W] / L_sun [W]
                            pt["nu_l_nu_total_lsun"] = (lam_nm * l_lam) / 3.828e26
                    sed_points.append(pt)
    except Exception:
        pass

    return metrics, sed_points, photometry


def run_cigale(req: dict[str, Any]) -> dict[str, Any]:
    try:
        import pcigale
    except Exception as exc:
        fail("cigale", f"Upstream pcigale is not available in this environment: {exc}")

    ini_text = str(req.get("pcigale_ini", "")).strip()
    if not ini_text:
        fail("cigale", "pcigale_ini configuration is required to run upstream pcigale")

    try:
        redshift = float(req.get("redshift", 0.05))
    except (TypeError, ValueError):
        redshift = 0.05
    if not math.isfinite(redshift) or redshift < 0.0:
        fail("cigale", "redshift must be a finite non-negative number")

    raw_uploaded = req.get("uploaded_rows", [])
    uploaded_rows = raw_uploaded if isinstance(raw_uploaded, list) else []

    with tempfile.TemporaryDirectory(prefix="hs-cigale-") as tmpdir:
        obs_path = os.path.join(tmpdir, "observations.txt")
        has_obs, obs_bands = _write_cigale_observations(obs_path, uploaded_rows, redshift)
        patched_ini, analysis_method = _patch_cigale_ini(
            ini_text,
            has_observations=has_obs,
            obs_bands=obs_bands,
            redshift=redshift,
        )
        ini_path = os.path.join(tmpdir, "pcigale.ini")
        with open(ini_path, "w", encoding="utf-8") as fh:
            fh.write(patched_ini)

        check_proc = subprocess.run(
            [sys.executable, "-m", "pcigale", "check"],
            cwd=tmpdir,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        if check_proc.returncode != 0:
            detail = (
                check_proc.stderr.strip()
                or check_proc.stdout.strip()
                or f"pcigale check exited with status {check_proc.returncode}"
            )
            fail("cigale", f"Upstream pcigale check failed: {detail[:400]}")

        run_proc = subprocess.run(
            [sys.executable, "-m", "pcigale", "run"],
            cwd=tmpdir,
            capture_output=True,
            text=True,
            timeout=45,
            check=False,
        )
        if run_proc.returncode != 0:
            detail = (
                run_proc.stderr.strip()
                or run_proc.stdout.strip()
                or f"pcigale run exited with status {run_proc.returncode}"
            )
            fail("cigale", f"Upstream pcigale run failed: {detail[:400]}")

        out_dir = os.path.join(tmpdir, "out")
        metrics, sed_points, photometry = _extract_cigale_outputs(out_dir)

    summary: dict[str, Any] = {
        "pcigale_check": "pcigale check passed",
        "pcigale_run": "pcigale run completed",
        "analysis_method": analysis_method,
        "redshift": redshift,
        "uploaded_row_count": len(uploaded_rows),
        "observations_written": has_obs,
        "sed_point_count": len(sed_points),
        "photometry_band_count": len(photometry),
    }
    summary.update(metrics)

    return {
        "ok": True,
        "toolkit": "cigale",
        "engine_mode": "upstream",
        "package": "pcigale",
        "version": pkg_version("pcigale", pcigale),
        "summary": summary,
        "sed": sed_points,
        "photometry": photometry,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="HaloSight real upstream worker")
    parser.add_argument(
        "--toolkit",
        required=True,
        choices=["colossus", "halotools", "pyigm", "camb-class", "cigale"],
    )
    args = parser.parse_args()

    raw = sys.stdin.read().strip()
    req = json.loads(raw) if raw else {}
    if not isinstance(req, dict):
        fail(args.toolkit, "Request payload must be a JSON object")

    dispatch = {
        "colossus": run_colossus,
        "halotools": run_halotools,
        "pyigm": run_pyigm,
        "camb-class": run_camb_class,
        "cigale": run_cigale,
    }
    with contextlib.redirect_stdout(sys.stderr):
        result = dispatch[args.toolkit](req)
    _REAL_STDOUT.write(json.dumps(_sanitize_json(result), allow_nan=False) + "\n")
    _REAL_STDOUT.flush()


if __name__ == "__main__":
    main()
