"""COLOSSUS lab adapter: cosmology, HMF, c(M,z), density profiles, and splashback via colossus.

`compute` is the whole science path and imports only stdlib, numpy, and colossus.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(inputs, opt, log=print, _plot_data=None):
    """Configure cosmology, evaluate P(k), HMF, c(M,z), NFW/Einasto/DK14, R_sp, and optional catalog."""
    import importlib.metadata as meta
    import math
    import os
    from pathlib import Path
    import tempfile
    import warnings
    import numpy as np

    # Ensure colossus storage cache dir has a writable home even in sandboxed environments
    try:
        home_dir = os.path.expanduser("~")
        if not home_dir or not os.access(home_dir, os.W_OK):
            os.environ["HOME"] = tempfile.gettempdir()
    except Exception:
        os.environ["HOME"] = tempfile.gettempdir()

    try:
        import colossus
        from colossus.cosmology import cosmology
        from colossus.lss import mass_function, peaks
        from colossus.halo import (
            concentration,
            mass_adv,
            mass_defs,
            profile_einasto,
            profile_nfw,
            splashback,
        )
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'colossus'. Install the 'cgm' managed environment "
            "(or run: pip install colossus)."
        ) from exc

    try:
        col_version = meta.version("colossus")
    except Exception:
        col_version = str(getattr(colossus, "__version__", "installed"))

    if isinstance(inputs, (str, Path)):
        inputs_map = {"halo_catalog": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    cosmo_preset = str(opt.get("cosmology", "planck18")).strip()
    if cosmo_preset not in ("planck18", "planck15", "WMAP9", "bolshoi", "custom"):
        raise ValueError(
            f"Unsupported cosmology preset {cosmo_preset!r}; expected planck18, planck15, WMAP9, bolshoi, or custom"
        )

    mdef = str(opt.get("mdef", "200m")).strip()
    if mdef not in ("200m", "200c", "vir"):
        raise ValueError(f"Unsupported mdef {mdef!r}; expected 200m, 200c, or vir")

    hmf_model = str(opt.get("hmf_model", "tinker08")).strip()
    if hmf_model not in ("tinker08", "despali16"):
        raise ValueError(f"Unsupported hmf_model {hmf_model!r}; expected tinker08 or despali16")

    conc_model = str(opt.get("conc_model", "diemer19")).strip()
    if conc_model not in ("diemer19", "dutton14", "ishiyama21"):
        raise ValueError(f"Unsupported conc_model {conc_model!r}; expected diemer19, dutton14, or ishiyama21")

    rsp_def = str(opt.get("rsp_definition", "sp-apr-mn")).strip()
    if rsp_def not in ("sp-apr-mn", "sp-apr-p75", "sp-apr-p87", "sp-apr-p90"):
        raise ValueError(
            f"Unsupported rsp_definition {rsp_def!r}; expected sp-apr-mn, sp-apr-p75, sp-apr-p87, or sp-apr-p90"
        )

    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    z = float(opt["redshift"])
    log_m = float(opt["log10_halo_mass"])
    gamma = float(opt["gamma_accretion"])
    include_bao = bool(opt.get("include_bao", True))
    n_pts = int(opt.get("grid_points", 72))

    if not math.isfinite(z) or z < 0.0 or z > 15.0:
        raise ValueError(f"redshift ({z}) must be finite and in [0, 15]")
    if not math.isfinite(log_m) or log_m < 6.0 or log_m > 18.0:
        raise ValueError(f"log10_halo_mass ({log_m}) must be finite and in [6, 18]")
    if not math.isfinite(gamma) or gamma <= 0.0:
        raise ValueError(f"gamma_accretion ({gamma}) must be finite and > 0")
    if n_pts < 8 or n_pts > 500:
        raise ValueError(f"grid_points ({n_pts}) must be in [8, 500]")

    if cosmo_preset == "custom":
        om0 = float(opt["omega_m"])
        ob0 = float(opt["omega_b"])
        h_val = float(opt["h"])
        sigma8 = float(opt["sigma8"])
        ns = float(opt["n_s"])
        if not (math.isfinite(om0) and 0.05 <= om0 <= 0.99):
            raise ValueError(f"omega_m ({om0}) must be finite and in [0.05, 0.99]")
        if not (math.isfinite(ob0) and 0.001 <= ob0 < om0):
            raise ValueError(f"omega_b ({ob0}) must be finite, >= 0.001, and strictly less than omega_m ({om0})")
        if not (math.isfinite(h_val) and 0.2 <= h_val <= 1.5):
            raise ValueError(f"h ({h_val}) must be finite and in [0.2, 1.5]")
        if not (math.isfinite(sigma8) and 0.1 <= sigma8 <= 2.5):
            raise ValueError(f"sigma8 ({sigma8}) must be finite and in [0.1, 2.5]")
        if not (math.isfinite(ns) and 0.5 <= ns <= 1.5):
            raise ValueError(f"n_s ({ns}) must be finite and in [0.5, 1.5]")
        cosmo_params = {
            "flat": True,
            "H0": h_val * 100.0,
            "Om0": om0,
            "Ob0": ob0,
            "sigma8": sigma8,
            "ns": ns,
        }
        cosmo = cosmology.setCosmology("custom_cosmo", cosmo_params, persistence="")
    else:
        cosmo = cosmology.setCosmology(cosmo_preset, persistence="")
        om0 = float(cosmo.Om0)
        ob0 = float(cosmo.Ob0)
        h_val = float(cosmo.H0) / 100.0
        sigma8 = float(cosmo.sigma8)
        ns = float(cosmo.ns)

    # Parse optional halo catalog table
    cat_raw = inputs_map.get("halo_catalog")
    catalog_inputs = []
    if cat_raw is not None and str(cat_raw).strip():
        cat_path = Path(str(cat_raw))
        if not cat_path.is_file():
            raise FileNotFoundError(f"Halo catalog table not found: {cat_path}")
        raw_lines = cat_path.read_text(encoding="utf-8").splitlines()
        delim_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = delim_map[delim_opt]

        header_cols = None
        for line_no, raw_line in enumerate(raw_lines, start=1):
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if delim_opt == "auto" and "," in line and len(line.split(",")) >= 1:
                parts = [c.strip() for c in line.split(",")]
            else:
                parts = [c.strip() for c in line.split(sep)] if sep is not None else line.split()
            parts = [p for p in parts if p != ""]
            if not parts:
                continue

            if not catalog_inputs and header_cols is None:
                try:
                    float(parts[0])
                    is_hdr = False
                except ValueError:
                    if len(parts) >= 2:
                        try:
                            float(parts[1])
                            is_hdr = False
                        except ValueError:
                            is_hdr = True
                    else:
                        is_hdr = True
                if is_hdr:
                    header_cols = [c.lower().replace("-", "_") for c in parts]
                    continue

            if header_cols is not None:
                if len(parts) != len(header_cols):
                    raise ValueError(
                        f"Catalog row {line_no} has {len(parts)} columns, expected {len(header_cols)}"
                    )
                rmap = dict(zip(header_cols, parts))
                hid = rmap.get("halo_id") or rmap.get("id") or rmap.get("name") or f"halo_{len(catalog_inputs) + 1:03d}"
                m_key = next(
                    (k for k in ("log10_mass", "log_m", "logm", "log10_m200m", "log10_m200c", "m_halo", "mass") if k in rmap),
                    None,
                )
                if m_key is None:
                    raise ValueError("Halo catalog header must include a mass column (e.g. log10_mass or mass)")
                z_key = next((k for k in ("z", "redshift") if k in rmap), None)
                try:
                    m_raw = float(rmap[m_key])
                    z_raw = float(rmap[z_key]) if z_key is not None else z
                except ValueError as exc:
                    raise ValueError(f"Non-numeric catalog row {line_no}: {line!r}") from exc
                is_linear_mass = m_key in ("m_halo", "mass") or m_raw > 30.0
            else:
                try:
                    float(parts[0])
                    has_id = False
                except ValueError:
                    has_id = True
                try:
                    if has_id:
                        if len(parts) < 2:
                            raise ValueError(f"Catalog row {line_no} needs halo_id and mass: {line!r}")
                        hid = parts[0]
                        m_raw = float(parts[1])
                        z_raw = float(parts[2]) if len(parts) >= 3 else z
                    else:
                        hid = f"halo_{len(catalog_inputs) + 1:03d}"
                        m_raw = float(parts[0])
                        z_raw = float(parts[1]) if len(parts) >= 2 else z
                except ValueError as exc:
                    raise ValueError(f"Non-numeric catalog row {line_no}: {line!r}") from exc
                is_linear_mass = m_raw > 30.0

            if not math.isfinite(m_raw) or not math.isfinite(z_raw):
                raise ValueError(f"Catalog row {line_no} contains NaN or non-finite values")
            if is_linear_mass:
                if m_raw <= 0.0:
                    raise ValueError(f"Catalog row {line_no} has non-positive mass {m_raw}")
                lm_val = math.log10(m_raw)
            else:
                lm_val = m_raw
            if lm_val < 6.0 or lm_val > 18.0:
                raise ValueError(f"Catalog row {line_no} log10(mass)={lm_val:.3f} is outside [6, 18]")
            if z_raw < 0.0 or z_raw > 15.0:
                raise ValueError(f"Catalog row {line_no} redshift={z_raw:.3f} is outside [0, 15]")
            catalog_inputs.append({"halo_id": str(hid), "log10_mass": lm_val, "z": z_raw})

        if not catalog_inputs:
            raise ValueError("Halo catalog contains zero numeric rows")

    log(f"colossus {col_version}: cosmology={cosmo_preset} (Om0={om0:.4f}, h={h_val:.4f}), z={z:.3f}, mdef={mdef}")

    m_target = 10.0 ** log_m
    d_z = float(cosmo.growthFactor(z))
    try:
        d_dz = float(cosmo.growthFactor(z, derivative=1))
        f_z = -(1.0 + z) * d_dz / max(d_z, 1.0e-12)
    except TypeError:
        dz = 1.0e-4
        z_hi = z + dz
        z_lo = max(0.0, z - dz)
        f_z = -(1.0 + z) * ((float(cosmo.growthFactor(z_hi)) - float(cosmo.growthFactor(z_lo))) / max(z_hi - z_lo, 1.0e-12)) / max(d_z, 1.0e-12)

    surfaced_warnings = []

    def _add_warning(msg):
        text = str(msg).strip()
        if text and text not in surfaced_warnings:
            surfaced_warnings.append(text)

    def _parse_splashback(rsp_res, nu_val, z_val, context_label):
        if isinstance(rsp_res, (tuple, list)):
            vals = np.asarray(rsp_res[0], dtype=float).ravel()
            mask = (
                np.asarray(rsp_res[1], dtype=bool).ravel()
                if len(rsp_res) > 1
                else np.ones(vals.shape, dtype=bool)
            )
        else:
            vals = np.asarray(rsp_res, dtype=float).ravel()
            mask = np.ones(vals.shape, dtype=bool)
        if vals.size == 0 or mask.size == 0 or not bool(mask[0]) or not math.isfinite(float(vals[0])):
            _add_warning(
                f"{context_label}: splashback model 'diemer20' is valid only for "
                f"0 <= nu200m <= 5.0 and 0 <= z <= 8.0 (got nu200m={nu_val:.3f}, z={z_val:.3f}); "
                "returning r_sp=None."
            )
            return None
        return float(vals[0])

    with warnings.catch_warnings(record=True) as caught_warnings:
        warnings.simplefilter("always")
        c_target = float(concentration.concentration(m_target, mdef, z, model=conc_model))
        if mdef == "200m":
            m200m_nu = m_target
        else:
            m200m_nu = float(mass_defs.changeMassDefinition(m_target, c_target, z, mdef, "200m")[0])
        nu200m = float(np.asarray(peaks.peakHeight(m200m_nu, z), dtype=float).item())
        rsp_res = splashback.splashbackModel(
            "RspR200m", Gamma=gamma, nu200m=nu200m, z=z, model="diemer20", statistic="median", rspdef=rsp_def
        )
        r_sp_over_r200m = _parse_splashback(rsp_res, nu200m, z, "target_halo")
        dn_dlnm_target = float(mass_function.massFunction(m_target, z, mdef=mdef, model=hmf_model, q_out="dndlnM"))

        if mdef == "200c":
            m200c = m_target
            c200c = c_target
        else:
            m200c_raw, _, c200c_raw = mass_adv.changeMassDefinitionCModel(m_target, z, mdef, "200c", c_model=conc_model)
            m200c = float(m200c_raw)
            c200c = float(c200c_raw)
        _, r200c_kpc, _ = mass_defs.changeMassDefinition(m200c, c200c, z, "200c", "200c")
        _, r200m_kpc, c200m = mass_defs.changeMassDefinition(m200c, c200c, z, "200c", "200m")
        r200c_kpc_f = float(r200c_kpc)
        r200m_kpc_f = float(r200m_kpc)
        c200m_f = float(c200m)
        r_sp_kpc_f = (r_sp_over_r200m * r200m_kpc_f) if r_sp_over_r200m is not None else None

        # Power spectrum P(k, z)
        k_grid = np.logspace(-3.0, 1.5, n_pts)
        ps_model = "eisenstein98" if include_bao else "eisenstein98_zb"
        pk_z = np.maximum(np.asarray(cosmo.matterPowerSpectrum(k_grid, model=ps_model), dtype=float) * (d_z ** 2), 1.0e-30)

        # HMF and concentration curves
        m_grid = np.logspace(10.0, 15.5, n_pts)
        logm_grid = np.linspace(10.0, 15.5, n_pts)
        nu_grid = np.asarray(peaks.peakHeight(m_grid, z), dtype=float)
        dn_grid = np.maximum(
            np.asarray(mass_function.massFunction(m_grid, z, mdef=mdef, model=hmf_model, q_out="dndlnM"), dtype=float),
            1.0e-30,
        )
        c_grid = np.asarray(concentration.concentration(m_grid, mdef, z, model=conc_model), dtype=float)

        # Radial halo profiles: NFW, Einasto, DK14
        p_nfw = profile_nfw.NFWProfile(M=m200c, c=c200c, z=z, mdef="200c")
        p_ein = profile_einasto.EinastoProfile(M=m200c, c=c200c, z=z, mdef="200c")
        p_dk14 = None
        try:
            try:
                from colossus.halo import profile_composite
                p_dk14 = profile_composite.compositeProfile(
                    "dk14", outer_names=["mean", "pl"], M=m200c, c=c200c, z=z, mdef="200c", norm=1.0, slope=1.5
                )
            except ImportError:
                from colossus.halo import profile_dk14
                p_dk14 = profile_dk14.getDK14ProfileWithOuterTerms(
                    M=m200c, c=c200c, z=z, mdef="200c", outer_terms=["mean", "pl"]
                )
        except Exception as exc:
            _add_warning(f"DK14 profile unavailable for nu200m={nu200m:.2f}, z={z:.2f}: {exc}")

        r_ratios = np.geomspace(0.02, 4.0, n_pts)
        r_kpc = r_ratios * r200m_kpc_f
        rho_nfw = np.maximum(np.asarray(p_nfw.density(r_kpc), dtype=float), 1.0e-30)
        rho_ein = np.maximum(np.asarray(p_ein.density(r_kpc), dtype=float), 1.0e-30)
        if p_dk14 is not None:
            rho_dk14 = np.maximum(np.asarray(p_dk14.density(r_kpc), dtype=float), 1.0e-30)
        else:
            rho_dk14 = None

        # Evaluate catalog rows (or single target halo if no catalog supplied)
        eval_rows = catalog_inputs if catalog_inputs else [{"halo_id": "target_halo", "log10_mass": log_m, "z": z}]
        catalog_results = []
        for entry in eval_rows:
            mz = 10.0 ** entry["log10_mass"]
            zz = entry["z"]
            c_row = float(concentration.concentration(mz, mdef, zz, model=conc_model))
            if mdef == "200m":
                m200m_row = mz
                _, r200m_row, _ = mass_defs.changeMassDefinition(m200m_row, c_row, zz, "200m", "200m")
            else:
                m200m_row, r200m_row, _ = mass_defs.changeMassDefinition(mz, c_row, zz, mdef, "200m")
            nu_row = float(np.asarray(peaks.peakHeight(m200m_row, zz), dtype=float).item())
            rsp_row = splashback.splashbackModel(
                "RspR200m", Gamma=gamma, nu200m=nu_row, z=zz, model="diemer20", statistic="median", rspdef=rsp_def
            )
            rsp_ratio_row = _parse_splashback(rsp_row, nu_row, zz, f"catalog[{entry['halo_id']}]")
            dn_row = float(mass_function.massFunction(mz, zz, mdef=mdef, model=hmf_model, q_out="dndlnM"))
            catalog_results.append({
                "halo_id": entry["halo_id"],
                "log10_mass": round(entry["log10_mass"], 4),
                "z": round(zz, 4),
                "nu": fin(round(nu_row, 4)),
                "concentration": fin(round(c_row, 4)),
                "r200m_kpc_h": fin(round(float(r200m_row), 2)),
                "r_sp_over_r200m": fin(round(rsp_ratio_row, 4)) if rsp_ratio_row is not None else None,
                "r_sp_kpc_h": fin(round(rsp_ratio_row * float(r200m_row), 2)) if rsp_ratio_row is not None else None,
                "dn_dlnm": fin(dn_row),
            })

    for w_rec in caught_warnings:
        msg = str(w_rec.message).strip()
        if "Found no input values within the limits of model diemer20" in msg:
            continue
        _add_warning(msg)
    for w_msg in surfaced_warnings:
        log(f"warning: {w_msg}")

    power_spectrum = [
        {"k_h_mpc": fin(k), "pk_z": fin(pk)}
        for k, pk in zip(k_grid, pk_z)
    ]
    hmf_curve = [
        {"log10_mass": fin(lm), "nu": fin(nu), "dn_dlnm": fin(dn), "concentration": fin(cv)}
        for lm, nu, dn, cv in zip(logm_grid, nu_grid, dn_grid, c_grid)
    ]
    profile_curve = [
        {
            "r_over_r200m": fin(rr),
            "r_kpc_h": fin(rk),
            "rho_nfw": fin(rn),
            "rho_einasto": fin(re),
            "rho_dk14": fin(rd) if rd is not None else None,
        }
        for rr, rk, rn, re, rd in zip(
            r_ratios, r_kpc, rho_nfw, rho_ein, rho_dk14 if rho_dk14 is not None else [None] * len(r_ratios)
        )
    ]

    if _plot_data is not None:
        _plot_data["hmf_curve"] = hmf_curve
        _plot_data["profile_curve"] = profile_curve
        _plot_data["r_sp_over_r200m"] = r_sp_over_r200m

    return {
        "colossus_version": col_version,
        "cosmology": cosmo_preset,
        "omega_m": fin(om0),
        "omega_b": fin(ob0),
        "h": fin(h_val),
        "sigma8": fin(sigma8),
        "n_s": fin(ns),
        "redshift": fin(z),
        "log10_halo_mass": fin(log_m),
        "mdef": mdef,
        "hmf_model": hmf_model,
        "conc_model": conc_model,
        "rsp_definition": rsp_def,
        "gamma_accretion": fin(gamma),
        "growth_factor_d": fin(d_z),
        "growth_rate_f": fin(f_z),
        "nu200m": fin(nu200m),
        "concentration": fin(c_target),
        "c200c": fin(c200c),
        "c200m": fin(c200m_f),
        "r200c_kpc_h": fin(r200c_kpc_f),
        "r200m_kpc_h": fin(r200m_kpc_f),
        "r_sp_over_r200m": fin(r_sp_over_r200m),
        "r_sp_kpc_h": fin(r_sp_kpc_f),
        "dn_dlnm": fin(dn_dlnm_target),
        "n_catalog": len(catalog_inputs),
        "warnings": surfaced_warnings,
        "catalog": catalog_results,
        "power_spectrum": power_spectrum,
        "hmf_curve": hmf_curve,
        "profile_curve": profile_curve,
    }


def _figure(res, png_path, plot_data=None):
    """Plot HMF dn/dlnM, c(M,z), and NFW/Einasto/DK14 radial density profiles."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    src = plot_data if plot_data is not None else res
    hmf = src.get("hmf_curve") or []
    prof = src.get("profile_curve") or []
    rsp_raw = src.get("r_sp_over_r200m")
    if rsp_raw is None:
        rsp_raw = res.get("r_sp_over_r200m")

    fig, axes = plt.subplots(1, 3, figsize=(11.2, 3.6), dpi=120)

    # Panel 1: Halo Mass Function
    ax0 = axes[0]
    if hmf:
        lm = np.array([p["log10_mass"] for p in hmf], dtype=float)
        dn = np.array([p["dn_dlnm"] for p in hmf], dtype=float)
        ax0.semilogy(lm, np.maximum(dn, 1e-30), color="#1f4e78", lw=1.7)
    ax0.axvline(float(res["log10_halo_mass"]), color="#d95f02", ls="--", lw=1.0, label="Target halo")
    ax0.set_xlabel(r"$\log_{10}(M / [h^{-1}M_\odot])$")
    ax0.set_ylabel(r"$dn / d\ln M$ ($h^3\mathrm{Mpc}^{-3}$)")
    ax0.set_title(f"HMF ({res['hmf_model']}, {res['mdef']})")
    ax0.legend(frameon=False, fontsize=8)

    # Panel 2: Concentration-Mass relation
    ax1 = axes[1]
    if hmf:
        lm = np.array([p["log10_mass"] for p in hmf], dtype=float)
        cc = np.array([p["concentration"] for p in hmf], dtype=float)
        ax1.plot(lm, cc, color="#2b8cbe", lw=1.7)
    ax1.axvline(float(res["log10_halo_mass"]), color="#d95f02", ls="--", lw=1.0)
    ax1.set_xlabel(r"$\log_{10}(M / [h^{-1}M_\odot])$")
    ax1.set_ylabel(f"c({res['mdef']})")
    ax1.set_title(f"c(M, z={res['redshift']:.2f}) [{res['conc_model']}]")

    # Panel 3: Halo density profiles + splashback radius
    ax2 = axes[2]
    if prof:
        rr = np.array([p["r_over_r200m"] for p in prof], dtype=float)
        ax2.loglog(rr, np.maximum([p["rho_nfw"] for p in prof], 1e-30), color="#1f4e78", lw=1.4, label="NFW")
        ax2.loglog(rr, np.maximum([p["rho_einasto"] for p in prof], 1e-30), color="#2ca25f", lw=1.4, ls="-.", label="Einasto")
        dk_vals = [p["rho_dk14"] for p in prof]
        if all(v is not None for v in dk_vals):
            ax2.loglog(rr, np.maximum(dk_vals, 1e-30), color="#d95f02", lw=1.7, label="DK14")
    ax2.axvline(1.0, color="#666666", ls=":", lw=1.0, label=r"$R_{200m}$")
    if rsp_raw is not None:
        rsp_ratio = float(rsp_raw)
        ax2.axvline(rsp_ratio, color="#756bb1", ls="--", lw=1.2, label=rf"$R_{{sp}}$ ({rsp_ratio:.2f}$R_{{200m}}$)")
    ax2.set_xlabel(r"$r / R_{200m}$")
    ax2.set_ylabel(r"$\rho(r)$ ($h^2 M_\odot\mathrm{kpc}^{-3}$)")
    ax2.set_title("Halo Density Profiles")
    ax2.legend(frameon=False, fontsize=7)

    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def analyze(ctx, inputs, options):
    ctx.progress(None, "running COLOSSUS cosmology, HMF, concentration & splashback")
    plot_data = {} if options["figure"] else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine("cosmology, HMF, c(M,z), profiles, R_sp", "colossus", res["colossus_version"], module="colossus")
    ctx.progress(0.7, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Cosmology", res["cosmology"], ""],
        ["Growth factor D(z)", res["growth_factor_d"], ""],
        ["Growth rate f(z)", res["growth_rate_f"], ""],
        ["Peak height nu_200m", res["nu200m"], ""],
        [f"Concentration c({res['mdef']})", res["concentration"], ""],
        ["R_200m", res["r200m_kpc_h"], "kpc/h"],
        ["R_sp / R_200m", res["r_sp_over_r200m"], ""],
        ["R_sp", res["r_sp_kpc_h"], "kpc/h"],
        [f"dn/dlnM ({res['hmf_model']})", res["dn_dlnm"], "(h/Mpc)^3"],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "COLOSSUS target halo & cosmology summary")

    cat_cols = [
        {"id": "halo_id", "label": "Halo"},
        {"id": "log10_mass", "label": "$\\log_{10} M$", "unit": "Msun/h"},
        {"id": "z", "label": "z"},
        {"id": "nu", "label": "$\\nu_{200m}$"},
        {"id": "concentration", "label": f"c({res['mdef']})"},
        {"id": "r200m_kpc_h", "label": "$R_{200m}$", "unit": "kpc/h"},
        {"id": "r_sp_over_r200m", "label": "$R_{\\rm sp}/R_{200m}$"},
        {"id": "r_sp_kpc_h", "label": "$R_{\\rm sp}$", "unit": "kpc/h"},
        {"id": "dn_dlnm", "label": "$dn/d\\ln M$", "unit": "(h/Mpc)^3"},
    ]
    rel = ctx.write_json(
        "catalog.json",
        _table(cat_cols, [[r[c["id"]] for c in cat_cols] for r in res["catalog"]]),
    )
    ctx.artifact("table", rel, "COLOSSUS halo catalog evaluation")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting HMF, c(M,z) and density profiles")
        try:
            _figure(res, ctx.out_dir / "diagnostics.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/diagnostics.png", "COLOSSUS HMF, c(M,z), and halo profiles")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "colossus_version": res["colossus_version"],
        "concentration": res["concentration"],
        "r_sp_over_r200m": res["r_sp_over_r200m"],
        "dn_dlnm": res["dn_dlnm"],
        "n_catalog": res["n_catalog"],
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with colossus directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight COLOSSUS lab run with colossus directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUTS = {dict(sorted(inputs.items()))!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUTS, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('c =', res['concentration'], 'Rsp/R200m =', res['r_sp_over_r200m'])\n"
    )
